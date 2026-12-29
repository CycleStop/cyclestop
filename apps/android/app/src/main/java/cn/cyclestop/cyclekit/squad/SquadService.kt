package cn.cyclestop.cyclekit.squad

import cn.cyclestop.cyclekit.auth.OAuthErrorCode
import cn.cyclestop.cyclekit.auth.OAuthException
import cn.cyclestop.cyclekit.auth.TokenRedactor
import cn.cyclestop.cyclekit.ride.RideUiSnapshot
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import java.util.Locale
import java.util.concurrent.atomic.AtomicInteger
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.roundToLong

const val SQUAD_BROADCAST_INTERVAL_MS: Long = 250L
const val SQUAD_AUTH_RENEW_INTERVAL_MS: Long = 30L * 60L * 1000L
val SQUAD_RECONNECT_BACKOFF_MS: List<Long> = listOf(300L, 800L, 2000L, 5000L)
const val SQUAD_RESTART_RECONNECT_MS: Long = 1500L

private val NON_RETRYABLE_RECONNECT_CODES: Set<SquadErrorCode> = setOf(
    SquadErrorCode.AUTH_REQUIRED,
    SquadErrorCode.AUTH_EXPIRED,
    SquadErrorCode.PROTOCOL_UNSUPPORTED,
    SquadErrorCode.PROTOCOL_MISMATCH,
    SquadErrorCode.ROOM_NOT_FOUND,
    SquadErrorCode.ROOM_FULL,
    SquadErrorCode.ROUTE_MISMATCH
)

private fun clampFinite(value: Double, minVal: Double, maxVal: Double, fallback: Double): Double {
    if (!value.isFinite()) return fallback
    return min(maxVal, max(minVal, value))
}

private fun roundTo(value: Double, decimals: Int): Double {
    val factor = 10.0.pow(decimals)
    return (value * factor).roundToLong() / factor
}

/**
 * Pure read-only projection from [RideUiSnapshot] into wire [SquadStatePayload].
 * Never mutates ride state or touches any hardware/BLE control channel.
 */
fun extractSquadStateFromRideSnapshot(
    snapshot: RideUiSnapshot,
    seq: Int,
    roomRouteId: String,
    riderWeightKg: Double,
    activeSegmentIdOverride: String? = null,
    defaultRideKind: SquadRideKind = SquadRideKind.SEGMENT_SIM
): SquadStatePayload {
    val rawState = snapshot.activityState.trim().lowercase(Locale.ROOT)
    val hasLiveActivity = rawState != "idle" && rawState != "ended" && rawState.isNotEmpty()
    val activityState = when {
        !hasLiveActivity -> SquadActivityState.WAITING
        rawState == "running" -> SquadActivityState.RUNNING
        rawState == "paused" -> SquadActivityState.PAUSED
        else -> SquadActivityState.WAITING
    }
    val isRunning = activityState == SquadActivityState.RUNNING

    val effectiveRideKind = when {
        roomRouteId == ALPINE_LAKESIDE_ROUTE_IDENTITY.routeId -> SquadRideKind.WORKOUT
        !snapshot.activeWorkoutId.isNullOrBlank() -> SquadRideKind.WORKOUT
        !snapshot.activeRouteId.isNullOrBlank() -> SquadRideKind.SEGMENT_SIM
        else -> defaultRideKind
    }

    val activeSegmentId = activeSegmentIdOverride?.takeIf { it.isNotBlank() }
        ?: snapshot.activeRouteId?.takeIf { it.isNotBlank() }
        ?: roomRouteId

    val rawSMeters = when {
        !hasLiveActivity -> 0.0
        effectiveRideKind == SquadRideKind.SEGMENT_SIM && snapshot.routeSMeters.isFinite() && snapshot.routeSMeters != 0.0 ->
            clampFinite(snapshot.routeSMeters, -500.0, 200_000.0, 0.0)
        snapshot.routeSMeters.isFinite() && snapshot.routeSMeters > 0.0 ->
            clampFinite(snapshot.routeSMeters, -500.0, 200_000.0, 0.0)
        else -> clampFinite(snapshot.distanceM, -500.0, 200_000.0, 0.0)
    }

    val speedMps = if (isRunning) roundTo(clampFinite(snapshot.speedMps, 0.0, 35.0, 0.0), 2) else 0.0
    val powerWatts = snapshot.powerW.coerceIn(0, 2500)
    val effectiveWeightKg = resolveEffectivePacerWeightKg(riderWeightKg)
    val wkg = roundTo(clampFinite(powerWatts.toDouble() / effectiveWeightKg, 0.0, 35.0, 0.0), 2)
    val cadenceRpm = snapshot.cadenceRpm.coerceIn(0, 250)
    val isCoasting = cadenceRpm < 2

    val phase = when {
        effectiveRideKind == SquadRideKind.WORKOUT -> SquadPhase.WORKOUT
        !hasLiveActivity -> SquadPhase.LEAD_IN
        else -> when (snapshot.lapPhase.trim().lowercase(Locale.ROOT)) {
            "warmup" -> SquadPhase.WARMUP
            "lead_in", "lead-in", "leadin" -> SquadPhase.LEAD_IN
            "in_segment", "segment", "active" -> SquadPhase.IN_SEGMENT
            "descent" -> SquadPhase.DESCENT
            "turnaround" -> SquadPhase.TURNAROUND
            "cooldown" -> SquadPhase.COOLDOWN
            else -> if (snapshot.turnaroundState.isNotBlank() && snapshot.turnaroundState != "none") {
                SquadPhase.TURNAROUND
            } else {
                SquadPhase.IN_SEGMENT
            }
        }
    }

    val rawElapsed = when {
        !hasLiveActivity -> 0.0
        effectiveRideKind == SquadRideKind.SEGMENT_SIM && snapshot.segmentTimerS > 0.0 -> snapshot.segmentTimerS
        snapshot.elapsedSeconds > 0.0 -> snapshot.elapsedSeconds
        else -> snapshot.elapsedS
    }
    val segmentElapsedSec = roundTo(clampFinite(rawElapsed, 0.0, 86_400.0, 0.0), 1)

    return SquadStatePayload(
        seq = seq,
        rideKind = effectiveRideKind,
        activeSegmentId = activeSegmentId,
        sMeters = roundTo(rawSMeters, 2),
        speedMps = speedMps,
        powerWatts = powerWatts,
        wkg = wkg,
        cadenceRpm = cadenceRpm,
        isCoasting = isCoasting,
        phase = phase,
        activityState = activityState,
        segmentElapsedSec = segmentElapsedSec,
        completed = false,
        finalSegmentSec = null,
        cleanEffort = true
    )
}

/**
 * Multiplayer Squad service (1:1 port of desktop `SquadService`).
 *
 * Security & Hardware Isolation Invariant:
 * - Strictly observes telemetry via read-only [readRideSnapshot] lambda.
 * - Zero dependency on BLE, FTMS, or `RideForegroundService` resistance control channels.
 * - Never prints or exposes `Authorization` tokens in logs, errors, or UI state.
 */
class SquadService(
    private val origin: String = DEFAULT_SQUAD_ORIGIN,
    private val allowLoopback: Boolean = false,
    private val allowedOrigins: Set<String> = setOf(DEFAULT_SQUAD_ORIGIN),
    private val authorize: suspend () -> String,
    /** Strictly read-only telemetry snapshot getter. Never receives hardware control handles. */
    private val readRideSnapshot: () -> RideUiSnapshot,
    private val getRiderWeightKg: () -> Double = { SQUAD_PACER_DEFAULT_WEIGHT_KG },
    private val getActiveSegmentId: () -> String? = { null },
    private val getActiveRideKind: () -> SquadRideKind = { SquadRideKind.SEGMENT_SIM },
    private val webSocketFactory: SquadWebSocketFactory = OkHttpSquadWebSocketFactory(),
    private val scope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.IO),
    private val ownsScope: Boolean = false,
    private val nowMs: () -> Long = { System.currentTimeMillis() },
    private val requestTimeoutMs: Long = SQUAD_REQUEST_TIMEOUT_MS,
    private val keepaliveIntervalMs: Long = SQUAD_KEEPALIVE_INTERVAL_MS,
    private val staleSocketTimeoutMs: Long = SQUAD_STALE_SOCKET_TIMEOUT_MS,
    private val broadcastIntervalMs: Long = SQUAD_BROADCAST_INTERVAL_MS,
    private val authRenewIntervalMs: Long = SQUAD_AUTH_RENEW_INTERVAL_MS,
    private val reconnectBackoffMs: List<Long> = SQUAD_RECONNECT_BACKOFF_MS
) {

    private data class ActiveRoomMeta(
        val roomCode: String,
        val routeId: String,
        val routeRevision: Int,
        val contentHash: String,
        @Volatile var trainerReady: Boolean,
        @Volatile var rideKind: SquadRideKind
    )

    private val _state = MutableStateFlow(SquadViewSnapshot.IDLE)
    val state: StateFlow<SquadViewSnapshot> = _state.asStateFlow()

    private val _rideStartedEvents = MutableSharedFlow<SquadRideStartedPayload>(extraBufferCapacity = 16)
    val rideStartedEvents: SharedFlow<SquadRideStartedPayload> = _rideStartedEvents.asSharedFlow()

    private val _kickedEvents = MutableSharedFlow<SquadKickedPayload>(extraBufferCapacity = 16)
    val kickedEvents: SharedFlow<SquadKickedPayload> = _kickedEvents.asSharedFlow()

    private val _countdownEvents = MutableSharedFlow<SquadCountdownPayload>(extraBufferCapacity = 16)
    val countdownEvents: SharedFlow<SquadCountdownPayload> = _countdownEvents.asSharedFlow()

    private val stateLock = Any()
    @Volatile
    private var channel: SquadChannelLike? = null
    @Volatile
    private var activeRoom: ActiveRoomMeta? = null
    @Volatile
    private var clockOffsetMs: Long = 0L
    @Volatile
    private var hasClockSample: Boolean = false
    @Volatile
    private var pendingRestartDelayMs: Long? = null
    @Volatile
    private var reconnectAttempt: Int = 0
    @Volatile
    private var disposed: Boolean = false

    private val seqCounter = AtomicInteger(0)
    private val generation = AtomicInteger(0)

    @Volatile
    private var broadcastJob: Job? = null
    @Volatile
    private var authRenewJob: Job? = null
    @Volatile
    private var reconnectJob: Job? = null

    suspend fun createRoom(req: SquadCreateRequest): SquadViewSnapshot {
        if (
            !SQUAD_ROUTE_ID_PATTERN.matches(req.routeId) ||
            !SQUAD_HASH_PATTERN.matches(req.contentHash) ||
            req.routeRevision < 1
        ) {
            throw SquadProtocolError(SquadErrorCode.INVALID_FRAME, "Invalid squad room route identity")
        }
        leaveBestEffort()
        val gen = synchronized(stateLock) {
            val nextGen = generation.incrementAndGet()
            updateStateLocked(
                SquadViewSnapshot.IDLE.copy(
                    connectionState = SquadConnectionState.CONNECTING,
                    routeId = req.routeId,
                    routeRevision = req.routeRevision,
                    contentHash = req.contentHash
                )
            )
            nextGen
        }

        return try {
            val ch = ensureChannel(gen)
            ch.connect()
            if (gen != generation.get()) {
                ch.close()
                return _state.value
            }
            val joined = ch.create(req)
            val entered = synchronized(stateLock) {
                if (gen != generation.get() || disposed) {
                    false
                } else {
                    enterJoinedStateLocked(joined, trainerReady = req.trainerReady, rideKind = req.rideKind, gen = gen)
                    true
                }
            }
            if (!entered) {
                ch.close()
                return _state.value
            }
            _state.value
        } catch (err: CancellationException) {
            throw err
        } catch (err: Throwable) {
            handleActionFailure(err, gen)
            throw err
        }
    }

    suspend fun inspectRoom(roomCode: String): SquadInspectResult {
        val normalized = normalizeSquadRoomCode(roomCode)
        if (!isValidSquadRoomCode(normalized)) {
            throw SquadProtocolError(SquadErrorCode.INVALID_FRAME, "Room code must be 6 digits")
        }
        val existing = channel
        if (existing != null && existing.isOpen) {
            return existing.inspect(normalized)
        }
        val tempChannel = buildChannel(attachEvents = false, gen = generation.get())
        return try {
            tempChannel.connect()
            tempChannel.inspect(normalized)
        } finally {
            tempChannel.close()
        }
    }

    suspend fun joinRoom(req: SquadJoinRequest): SquadViewSnapshot {
        val normalized = normalizeSquadRoomCode(req.roomCode)
        if (!isValidSquadRoomCode(normalized) || !SQUAD_HASH_PATTERN.matches(req.contentHash)) {
            throw SquadProtocolError(SquadErrorCode.INVALID_FRAME, "Invalid room code or route hash")
        }
        leaveBestEffort()
        val gen = synchronized(stateLock) {
            val nextGen = generation.incrementAndGet()
            updateStateLocked(
                SquadViewSnapshot.IDLE.copy(
                    connectionState = SquadConnectionState.CONNECTING,
                    roomCode = normalized,
                    contentHash = req.contentHash
                )
            )
            nextGen
        }

        return try {
            val ch = ensureChannel(gen)
            ch.connect()
            if (gen != generation.get()) {
                ch.close()
                return _state.value
            }
            val joined = ch.join(req.copy(roomCode = normalized))
            val entered = synchronized(stateLock) {
                if (gen != generation.get() || disposed) {
                    false
                } else {
                    enterJoinedStateLocked(joined, trainerReady = req.trainerReady, rideKind = req.rideKind, gen = gen)
                    true
                }
            }
            if (!entered) {
                ch.close()
                return _state.value
            }
            _state.value
        } catch (err: CancellationException) {
            throw err
        } catch (err: Throwable) {
            handleActionFailure(err, gen)
            throw err
        }
    }

    suspend fun setReady(req: SquadSetReadyRequest): SquadViewSnapshot {
        val ch = requireActiveChannel()
        if (req.ready && !req.trainerReady) {
            throw SquadProtocolError(SquadErrorCode.INVALID_FRAME, "Trainer must be ready before marking ready")
        }
        synchronized(stateLock) {
            activeRoom?.let {
                it.trainerReady = req.trainerReady
                it.rideKind = req.rideKind
            }
        }
        ch.setReady(req)
        return _state.value
    }

    suspend fun upsertPacer(req: SquadPacerUpsertRequest): SquadViewSnapshot {
        val ch = requireActiveChannel()
        if (!req.targetWkg.isFinite() || req.targetWkg < SQUAD_PACER_MIN_WKG || req.targetWkg > SQUAD_PACER_MAX_WKG) {
            throw SquadProtocolError(SquadErrorCode.INVALID_FRAME, "Pacer targetWkg out of range")
        }
        if (req.slot != null && req.slot !in 0 until MAX_ROOM_MEMBERS) {
            throw SquadProtocolError(SquadErrorCode.INVALID_FRAME, "Invalid pacer slot")
        }
        if (req.id != null && !SQUAD_TARGET_ID_PATTERN.matches(req.id)) {
            throw SquadProtocolError(SquadErrorCode.INVALID_FRAME, "Invalid pacer id")
        }
        ch.upsertPacer(req.copy(targetWkg = roundTo(req.targetWkg, 1)))
        return _state.value
    }

    suspend fun kick(req: SquadKickRequest): SquadViewSnapshot {
        val ch = requireActiveChannel()
        if (!SQUAD_TARGET_ID_PATTERN.matches(req.targetId)) {
            throw SquadProtocolError(SquadErrorCode.INVALID_FRAME, "Invalid squad kick target")
        }
        ch.kick(req)
        return _state.value
    }

    suspend fun startRide(): SquadViewSnapshot {
        val ch = requireActiveChannel()
        ch.startRide()
        return _state.value
    }

    suspend fun hostSceneReady(): SquadViewSnapshot {
        val ch = requireActiveChannel()
        ch.hostSceneReady()
        return _state.value
    }

    suspend fun leaveRoom(): SquadViewSnapshot {
        leaveBestEffort()
        return _state.value
    }

    /**
     * Synchronous 0ms fire-and-forget teardown. Safe to invoke on ride closeout or logout
     * without ever delaying hardware release or blocking the UI thread.
     *
     * P1-3: State transition & generation bump execute atomically under [stateLock];
     * network `sendLeaveBestEffort()` runs strictly outside the lock.
     */
    fun leaveBestEffort() {
        val ch = synchronized(stateLock) {
            generation.incrementAndGet()
            stopTimersLocked()
            val prev = channel
            channel = null
            activeRoom = null
            reconnectAttempt = 0
            pendingRestartDelayMs = null
            seqCounter.set(0)
            clockOffsetMs = 0L
            hasClockSample = false
            if (_state.value != SquadViewSnapshot.IDLE) {
                updateStateLocked(SquadViewSnapshot.IDLE)
            }
            prev
        }
        ch?.sendLeaveBestEffort()
    }

    fun notifyProfileUpdated() {
        val gen = synchronized(stateLock) {
            if (disposed || activeRoom == null) return
            generation.get()
        }
        scope.launch { renewAuthorization(gen) }
    }

    fun dispose() {
        disposed = true
        leaveBestEffort()
        if (ownsScope) {
            scope.cancel()
        }
    }

    /**
     * Projects remote non-self squad members and active room pacers into [SquadPeer3d]
     * entries suitable for the 3D WebView `squad_peers` channel.
     */
    fun buildPeer3dList(
        view: SquadViewSnapshot = _state.value,
        selfSMeters: Double? = null,
        activeSegmentId: String? = null,
        riderWeightKg: Double = getRiderWeightKg()
    ): List<SquadPeer3d> {
        return projectSquadPeers3d(
            view = view,
            includeSelf = false,
            selfSMeters = selfSMeters,
            activeSegmentId = activeSegmentId ?: getActiveSegmentId(),
            riderWeightKg = riderWeightKg,
            nowMs = nowMs()
        )
    }

    fun buildAllRidersList(
        view: SquadViewSnapshot = _state.value,
        selfSMeters: Double? = null,
        activeSegmentId: String? = null,
        riderWeightKg: Double = getRiderWeightKg()
    ): List<SquadPeer3d> {
        return projectSquadPeers3d(
            view = view,
            includeSelf = true,
            selfSMeters = selfSMeters,
            activeSegmentId = activeSegmentId ?: getActiveSegmentId(),
            riderWeightKg = riderWeightKg,
            nowMs = nowMs()
        )
    }

    private fun ensureChannel(gen: Int): SquadChannelLike {
        val created = buildChannel(attachEvents = true, gen = gen)
        val prev = synchronized(stateLock) {
            if (gen != generation.get() || disposed) {
                null
            } else {
                val old = channel
                channel = created
                old
            }
        }
        prev?.close()
        return created
    }

    private fun requireActiveChannel(): SquadChannelLike {
        val ch = synchronized(stateLock) {
            val current = channel
            if (current == null || !current.isOpen || activeRoom == null) null else current
        }
        return ch ?: throw SquadProtocolError(SquadErrorCode.DISCONNECTED, "Not connected to an active squad room")
    }

    private fun buildChannel(attachEvents: Boolean, gen: Int): SquadChannelLike {
        val callbacks = if (attachEvents) {
            SquadChannelCallbacks(
                onTick = { tick -> handleTick(tick, gen) },
                onRideStarted = { event -> handleRideStarted(event, gen) },
                onCountdown = { event -> handleCountdown(event, gen) },
                onKicked = { event -> handleKicked(event, gen) },
                onNotice = { notice -> handleNotice(notice, gen) },
                onError = { error -> handleAsyncProtocolError(error, gen) },
                onClose = { code, reason -> handleUnexpectedClose(code, reason, gen) }
            )
        } else {
            SquadChannelCallbacks()
        }
        return SquadChannel(
            origin = origin,
            allowLoopback = allowLoopback,
            allowedOrigins = allowedOrigins,
            authorize = authorize,
            callbacks = callbacks,
            webSocketFactory = webSocketFactory,
            scope = scope,
            nowMs = nowMs,
            requestTimeoutMs = requestTimeoutMs,
            keepaliveIntervalMs = keepaliveIntervalMs,
            staleSocketTimeoutMs = staleSocketTimeoutMs
        )
    }

    private fun updateClockOffsetLocked(serverTsMs: Long) {
        if (serverTsMs <= 0L) return
        val sample = serverTsMs - nowMs()
        if (!hasClockSample || abs(sample - clockOffsetMs) > 2000L) {
            clockOffsetMs = sample
            hasClockSample = true
        } else {
            clockOffsetMs = (clockOffsetMs * 0.7 + sample * 0.3).roundToLong()
        }
    }

    private fun enterJoinedStateLocked(
        joined: SquadJoinedState,
        trainerReady: Boolean,
        rideKind: SquadRideKind,
        gen: Int
    ) {
        reconnectAttempt = 0
        pendingRestartDelayMs = null
        updateClockOffsetLocked(joined.serverTsMs)

        activeRoom = ActiveRoomMeta(
            roomCode = joined.roomCode,
            routeId = joined.routeId,
            routeRevision = joined.routeRevision,
            contentHash = joined.contentHash,
            trainerReady = trainerReady,
            rideKind = rideKind
        )

        updateStateLocked(
            SquadViewSnapshot(
                connectionState = SquadConnectionState.CONNECTED,
                roomCode = joined.roomCode,
                selfSlot = joined.selfSlot,
                selfUserId = joined.selfUserId,
                maxMembers = joined.maxMembers.coerceAtLeast(1),
                routeId = joined.routeId,
                routeRevision = joined.routeRevision,
                contentHash = joined.contentHash,
                roomPhase = joined.roomPhase,
                hostUserId = joined.hostUserId.ifBlank { joined.selfUserId },
                goAtServerMs = joined.goAtServerMs,
                pacers = joined.pacers.toList(),
                members = joined.members.toList(),
                lastServerTsMs = joined.serverTsMs,
                clockOffsetMs = clockOffsetMs,
                errorCode = null,
                errorMessage = null,
                retryAfterSec = null
            )
        )
        startAuthRenewJobLocked(gen)
        syncBroadcastJobForPhaseLocked(joined.roomPhase, gen)
    }

    private fun handleTick(tick: SquadTickPayload, gen: Int) {
        synchronized(stateLock) {
            if (gen != generation.get() || disposed) return
            val room = activeRoom ?: return
            if (tick.roomCode != room.roomCode) return
            updateClockOffsetLocked(tick.serverTsMs)
            val current = _state.value
            val hostUserId = tick.hostUserId.ifBlank { current.hostUserId.orEmpty() }
            updateStateLocked(
                current.copy(
                    roomPhase = tick.roomPhase,
                    hostUserId = hostUserId.ifBlank { null },
                    goAtServerMs = tick.goAtServerMs,
                    pacers = tick.pacers.toList(),
                    members = tick.members.toList(),
                    lastServerTsMs = tick.serverTsMs,
                    clockOffsetMs = clockOffsetMs
                )
            )
            syncBroadcastJobForPhaseLocked(tick.roomPhase, gen)
        }
    }

    private fun handleRideStarted(event: SquadRideStartedPayload, gen: Int) {
        val accepted = synchronized(stateLock) {
            if (gen != generation.get() || disposed) return@synchronized false
            val room = activeRoom ?: return@synchronized false
            if (event.roomCode != room.roomCode) return@synchronized false
            updateClockOffsetLocked(event.serverTsMs)
            syncBroadcastJobForPhaseLocked(SquadRoomPhase.LAUNCHING, gen)
            updateStateLocked(
                _state.value.copy(
                    roomPhase = SquadRoomPhase.LAUNCHING,
                    lastServerTsMs = event.serverTsMs,
                    clockOffsetMs = clockOffsetMs
                )
            )
            true
        }
        if (accepted) {
            _rideStartedEvents.tryEmit(event)
        }
    }

    private fun handleCountdown(event: SquadCountdownPayload, gen: Int) {
        val accepted = synchronized(stateLock) {
            if (gen != generation.get() || disposed) return@synchronized false
            val room = activeRoom ?: return@synchronized false
            if (event.roomCode != room.roomCode) return@synchronized false
            updateClockOffsetLocked(event.serverTsMs)
            updateStateLocked(
                _state.value.copy(
                    roomPhase = SquadRoomPhase.RIDING,
                    goAtServerMs = event.goAtServerMs,
                    lastServerTsMs = event.serverTsMs,
                    clockOffsetMs = clockOffsetMs
                )
            )
            syncBroadcastJobForPhaseLocked(SquadRoomPhase.RIDING, gen)
            true
        }
        if (accepted) {
            _countdownEvents.tryEmit(event)
        }
    }

    private fun handleKicked(event: SquadKickedPayload, gen: Int) {
        val chToClose = synchronized(stateLock) {
            if (gen != generation.get() || disposed) return
            val room = activeRoom ?: return
            if (event.roomCode != room.roomCode) return
            generation.incrementAndGet()
            stopTimersLocked()
            val prev = channel
            channel = null
            activeRoom = null
            reconnectAttempt = 0
            pendingRestartDelayMs = null
            seqCounter.set(0)
            clockOffsetMs = 0L
            hasClockSample = false
            updateStateLocked(SquadViewSnapshot.IDLE)
            prev
        }
        chToClose?.close()
        _kickedEvents.tryEmit(event)
    }

    private fun handleNotice(notice: SquadNotice, gen: Int) {
        val triggerRenew = synchronized(stateLock) {
            if (gen != generation.get() || disposed) return@synchronized false
            if (notice.code == "SERVER_RESTARTING") {
                pendingRestartDelayMs = notice.reconnectAfterMs ?: SQUAD_RESTART_RECONNECT_MS
                false
            } else {
                notice.code == "AUTH_EXPIRING"
            }
        }
        if (triggerRenew) {
            scope.launch { renewAuthorization(gen) }
        }
    }

    private fun handleAsyncProtocolError(error: SquadProtocolError, gen: Int) {
        if (error.code != SquadErrorCode.AUTH_EXPIRED && error.code != SquadErrorCode.AUTH_REQUIRED) return
        val chToClose = synchronized(stateLock) {
            if (gen != generation.get() || disposed) return
            generation.incrementAndGet()
            stopTimersLocked()
            val prev = channel
            channel = null
            activeRoom = null
            reconnectAttempt = 0
            pendingRestartDelayMs = null
            seqCounter.set(0)
            clockOffsetMs = 0L
            hasClockSample = false
            updateStateLocked(
                SquadViewSnapshot.IDLE.copy(
                    connectionState = SquadConnectionState.ERROR,
                    errorCode = error.code,
                    errorMessage = TokenRedactor.redactLogText(error.message),
                    retryAfterSec = error.retryAfterSec
                )
            )
            prev
        }
        chToClose?.close()
    }

    private fun handleActionFailure(error: Throwable, gen: Int) {
        val proto = error as? SquadProtocolError ?: SquadProtocolError(
            SquadErrorCode.CONNECTION_FAILED,
            TokenRedactor.redactLogText(error.message ?: "Squad request failed")
        )
        val chToClose = synchronized(stateLock) {
            if (gen != generation.get()) return
            stopTimersLocked()
            val prev = channel
            channel = null
            activeRoom = null
            reconnectAttempt = 0
            pendingRestartDelayMs = null
            updateStateLocked(
                SquadViewSnapshot.IDLE.copy(
                    connectionState = SquadConnectionState.ERROR,
                    errorCode = proto.code,
                    errorMessage = TokenRedactor.redactLogText(proto.message),
                    retryAfterSec = proto.retryAfterSec
                )
            )
            prev
        }
        chToClose?.close()
    }

    private fun handleUnexpectedClose(code: Int, @Suppress("UNUSED_PARAMETER") reason: String, gen: Int) {
        synchronized(stateLock) {
            if (gen != generation.get() || disposed) return
            stopBroadcastAndAuthJobsLocked()
            channel = null
            if (activeRoom == null) return

            if (code == 1008) {
                generation.incrementAndGet()
                activeRoom = null
                reconnectAttempt = 0
                pendingRestartDelayMs = null
                seqCounter.set(0)
                clockOffsetMs = 0L
                hasClockSample = false
                updateStateLocked(
                    SquadViewSnapshot.IDLE.copy(
                        connectionState = SquadConnectionState.ERROR,
                        errorCode = SquadErrorCode.AUTH_EXPIRED,
                        errorMessage = "Squad authorization expired",
                        retryAfterSec = null
                    )
                )
                return
            }

            val delayMs = if (code == 1012) {
                pendingRestartDelayMs ?: SQUAD_RESTART_RECONNECT_MS
            } else {
                nextBackoffDelayMsLocked()
            }
            pendingRestartDelayMs = null

            updateStateLocked(
                _state.value.copy(
                    connectionState = SquadConnectionState.RECONNECTING,
                    errorCode = null,
                    errorMessage = null,
                    retryAfterSec = null
                )
            )
            scheduleReconnectLocked(delayMs, gen)
        }
    }

    private fun nextBackoffDelayMsLocked(): Long {
        if (reconnectBackoffMs.isEmpty()) return 1000L
        val idx = reconnectAttempt.coerceAtMost(reconnectBackoffMs.lastIndex)
        reconnectAttempt += 1
        return reconnectBackoffMs[idx]
    }

    private fun scheduleReconnectLocked(delayMs: Long, gen: Int) {
        reconnectJob?.cancel()
        reconnectJob = scope.launch {
            delay(delayMs)
            val stillValid = synchronized(stateLock) {
                isActive && !disposed && gen == generation.get() && activeRoom != null
            }
            if (!stillValid) return@launch
            attemptReconnect(gen)
        }
    }

    private suspend fun attemptReconnect(gen: Int) {
        val room = synchronized(stateLock) {
            if (gen != generation.get() || disposed) null else activeRoom
        } ?: return
        try {
            val ch = ensureChannel(gen)
            ch.connect()
            if (gen != generation.get()) {
                ch.close()
                return
            }
            val joined = ch.join(
                SquadJoinRequest(
                    roomCode = room.roomCode,
                    contentHash = room.contentHash,
                    trainerReady = room.trainerReady,
                    rideKind = room.rideKind
                )
            )
            var emitSyntheticRideStarted = false
            val entered = synchronized(stateLock) {
                if (gen != generation.get() || disposed || activeRoom == null) {
                    false
                } else {
                    val prevPhase = _state.value.roomPhase
                    // P0-4: If reconnect jumped across STAGING/LAUNCHING -> RIDING,
                    // notify UI so the cockpit mounts automatically instead of stalling in staging.
                    emitSyntheticRideStarted =
                        prevPhase != SquadRoomPhase.RIDING && joined.roomPhase == SquadRoomPhase.RIDING
                    enterJoinedStateLocked(
                        joined = joined,
                        trainerReady = room.trainerReady,
                        rideKind = room.rideKind,
                        gen = gen
                    )
                    true
                }
            }
            if (!entered) {
                ch.close()
                return
            }
            if (emitSyntheticRideStarted) {
                _rideStartedEvents.tryEmit(
                    SquadRideStartedPayload(
                        roomCode = joined.roomCode,
                        serverTsMs = joined.serverTsMs
                    )
                )
            }
        } catch (err: CancellationException) {
            throw err
        } catch (err: Throwable) {
            val chToClose = synchronized(stateLock) {
                if (gen != generation.get() || activeRoom == null || disposed) return
                val prev = channel
                channel = null
                val code = (err as? SquadProtocolError)?.code ?: SquadErrorCode.CONNECTION_FAILED
                if (code in NON_RETRYABLE_RECONNECT_CODES) {
                    generation.incrementAndGet()
                    stopTimersLocked()
                    activeRoom = null
                    reconnectAttempt = 0
                    pendingRestartDelayMs = null
                    seqCounter.set(0)
                    clockOffsetMs = 0L
                    hasClockSample = false
                    updateStateLocked(
                        SquadViewSnapshot.IDLE.copy(
                            connectionState = SquadConnectionState.ERROR,
                            errorCode = code,
                            errorMessage = TokenRedactor.redactLogText(err.message ?: code.wireValue),
                            retryAfterSec = (err as? SquadProtocolError)?.retryAfterSec
                        )
                    )
                } else {
                    scheduleReconnectLocked(nextBackoffDelayMsLocked(), gen)
                }
                prev
            }
            chToClose?.close()
        }
    }

    private fun syncBroadcastJobForPhaseLocked(phase: SquadRoomPhase?, gen: Int) {
        if (phase == SquadRoomPhase.RIDING) {
            if (broadcastJob?.isActive != true) {
                startBroadcastJobLocked(gen)
            }
        } else {
            broadcastJob?.cancel()
            broadcastJob = null
        }
    }

    private fun startBroadcastJobLocked(gen: Int) {
        broadcastJob?.cancel()
        if (broadcastIntervalMs <= 0L) return
        broadcastJob = scope.launch {
            broadcastOnce(gen)
            while (isActive && !disposed && gen == generation.get()) {
                delay(broadcastIntervalMs)
                if (!isActive || disposed || gen != generation.get()) break
                broadcastOnce(gen)
            }
        }
    }

    internal fun broadcastOnce(expectedGen: Int = generation.get()): Boolean {
        val (ch, room) = synchronized(stateLock) {
            if (disposed || expectedGen != generation.get()) return false
            val currentCh = channel ?: return false
            val currentRoom = activeRoom ?: return false
            currentCh to currentRoom
        }
        if (!ch.isOpen) return false
        return runCatching {
            val snapshot = readRideSnapshot()
            val weightKg = getRiderWeightKg()
            val seq = seqCounter.incrementAndGet()
            val payload = extractSquadStateFromRideSnapshot(
                snapshot = snapshot,
                seq = seq,
                roomRouteId = room.routeId,
                riderWeightKg = weightKg,
                activeSegmentIdOverride = getActiveSegmentId(),
                defaultRideKind = getActiveRideKind()
            )
            ch.sendState(payload)
        }.getOrDefault(false)
    }

    private fun startAuthRenewJobLocked(gen: Int) {
        authRenewJob?.cancel()
        if (authRenewIntervalMs <= 0L) return
        authRenewJob = scope.launch {
            while (isActive && !disposed && gen == generation.get()) {
                delay(authRenewIntervalMs)
                if (!isActive || disposed || gen != generation.get()) break
                renewAuthorization(gen)
            }
        }
    }

    private suspend fun renewAuthorization(gen: Int) {
        val ch = synchronized(stateLock) {
            if (disposed || gen != generation.get() || activeRoom == null) null else channel
        } ?: return
        if (!ch.isOpen) return
        try {
            val freshAuth = authorize()
            if (gen != generation.get() || !ch.isOpen) return
            ch.updateAuth(freshAuth)
        } catch (err: CancellationException) {
            throw err
        } catch (err: OAuthException) {
            if (gen != generation.get()) return
            if (err.code == OAuthErrorCode.OAUTH_SESSION_REVOKED) {
                handleAsyncProtocolError(
                    SquadProtocolError(SquadErrorCode.AUTH_EXPIRED, "Squad authorization revoked"),
                    gen
                )
            }
        } catch (err: Throwable) {
            if (gen != generation.get()) return
            if (
                err is SquadProtocolError &&
                (err.code == SquadErrorCode.AUTH_EXPIRED || err.code == SquadErrorCode.AUTH_REQUIRED)
            ) {
                handleAsyncProtocolError(err, gen)
            }
        }
    }

    private fun stopBroadcastAndAuthJobsLocked() {
        broadcastJob?.cancel()
        broadcastJob = null
        authRenewJob?.cancel()
        authRenewJob = null
    }

    private fun stopTimersLocked() {
        stopBroadcastAndAuthJobsLocked()
        reconnectJob?.cancel()
        reconnectJob = null
    }

    private fun updateStateLocked(next: SquadViewSnapshot) {
        _state.value = next
    }
}

/**
 * Pure projection helper converting a [SquadViewSnapshot] into [SquadPeer3d] entries
 * for both the 3D WebView peer channel (`includeSelf = false`) and in-ride `SquadCard`
 * (`includeSelf = true`).
 */
fun projectSquadPeers3d(
    view: SquadViewSnapshot,
    includeSelf: Boolean,
    selfSMeters: Double? = null,
    activeSegmentId: String? = null,
    riderWeightKg: Double = SQUAD_PACER_DEFAULT_WEIGHT_KG,
    nowMs: Long = System.currentTimeMillis()
): List<SquadPeer3d> {
    if (!view.isInRoom) return emptyList()
    val selfSlot = view.selfSlot ?: return emptyList()
    val occupiedSlots = HashSet<Int>(MAX_ROOM_MEMBERS).apply { add(selfSlot) }
    val result = ArrayList<SquadPeer3d>(MAX_ROOM_MEMBERS)

    var selfMemberRef: SquadMemberWire? = null
    for (member in view.members) {
        occupiedSlots.add(member.slot)
        val isSelf = (!view.selfUserId.isNullOrBlank() && member.userId == view.selfUserId) ||
            member.slot == selfSlot
        if (isSelf) selfMemberRef = member
        if (!includeSelf && isSelf) continue
        result.add(
            SquadPeer3d(
                peerId = member.userId,
                userId = member.userId,
                displayName = member.displayName,
                slot = member.slot.coerceIn(0, MAX_ROOM_MEMBERS - 1),
                online = member.online,
                stale = member.stale,
                ready = member.ready,
                trainerReady = member.trainerReady,
                rideKind = member.rideKind,
                activeSegmentId = member.activeSegmentId,
                sMeters = member.sMeters,
                speedMps = member.speedMps,
                powerWatts = member.powerWatts,
                wkg = member.wkg,
                cadenceRpm = member.cadenceRpm,
                isCoasting = member.isCoasting,
                phase = member.phase,
                activityState = member.activityState,
                segmentElapsedSec = member.segmentElapsedSec,
                completed = member.completed,
                finalSegmentSec = member.finalSegmentSec,
                cleanEffort = member.cleanEffort,
                seq = member.seq,
                lastStateAtMs = member.lastStateAtMs,
                isSelf = isSelf,
                isLocalPacer = false,
                color = resolveSquadSlotColor(member.slot, isLocalPacer = false)
            )
        )
    }

    // Room pacers fill remaining slots (auto-suppressed if real members reach MAX_ROOM_MEMBERS).
    val realMemberCount = max(view.members.size, occupiedSlots.size)
    if (view.pacers.isNotEmpty() && realMemberCount < MAX_ROOM_MEMBERS) {
        val effectiveWeight = resolveEffectivePacerWeightKg(riderWeightKg)
        val elapsedSec = selfMemberRef?.segmentElapsedSec ?: 0.0
        val baseSegmentId = activeSegmentId?.takeIf { it.isNotBlank() }
            ?: selfMemberRef?.activeSegmentId?.takeIf { it.isNotBlank() }
            ?: view.routeId.orEmpty()
        var remaining = MAX_ROOM_MEMBERS - realMemberCount
        for (pacer in view.pacers) {
            if (remaining <= 0) break
            if (pacer.slot !in 0 until MAX_ROOM_MEMBERS || occupiedSlots.contains(pacer.slot)) continue
            occupiedSlots.add(pacer.slot)
            remaining -= 1
            val wkg = clampSquadPacerWkg(pacer.targetWkg)
            val watts = (wkg * effectiveWeight).roundToInt()
            // Approximate steady pacer speed (m/s) for 3D visual pace when server only broadcasts pacer config
            val estSpeedMps = (5.0 + wkg * 1.45).coerceIn(5.0, 14.0)
            val estSMeters = if (view.roomPhase == SquadRoomPhase.RIDING && elapsedSec > 0.0) {
                roundTo(estSpeedMps * elapsedSec, 2)
            } else {
                selfSMeters ?: 0.0
            }
            result.add(
                SquadPeer3d(
                    peerId = pacer.id,
                    userId = pacer.id,
                    displayName = "配速兔 %.1f".format(Locale.US, wkg),
                    slot = pacer.slot,
                    online = true,
                    stale = false,
                    ready = true,
                    trainerReady = true,
                    rideKind = SquadRideKind.SEGMENT_SIM,
                    activeSegmentId = baseSegmentId,
                    sMeters = estSMeters,
                    speedMps = if (view.roomPhase == SquadRoomPhase.RIDING) roundTo(estSpeedMps, 2) else 0.0,
                    powerWatts = watts,
                    wkg = wkg,
                    cadenceRpm = if (view.roomPhase == SquadRoomPhase.RIDING) 88 else 0,
                    isCoasting = view.roomPhase != SquadRoomPhase.RIDING,
                    phase = SquadPhase.IN_SEGMENT,
                    activityState = if (view.roomPhase == SquadRoomPhase.RIDING) {
                        SquadActivityState.RUNNING
                    } else {
                        SquadActivityState.WAITING
                    },
                    segmentElapsedSec = elapsedSec,
                    completed = false,
                    finalSegmentSec = null,
                    cleanEffort = true,
                    seq = 0,
                    lastStateAtMs = nowMs,
                    isSelf = false,
                    isLocalPacer = true,
                    color = LOCAL_PACER_COLOR,
                    targetWkg = wkg
                )
            )
        }
    }

    return result
}
