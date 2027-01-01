package cn.cyclestop.cyclekit.squad

import cn.cyclestop.cyclekit.Distribution

import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.roundToLong

const val SQUAD_PROTOCOL_VERSION: Int = 1
const val MAX_ROOM_MEMBERS: Int = 6
const val SQUAD_START_COUNTDOWN_SECONDS: Int = 8
const val SQUAD_START_COUNTDOWN_MS: Long = SQUAD_START_COUNTDOWN_SECONDS * 1000L
const val SQUAD_PACER_MIN_WKG: Double = 1.5
const val SQUAD_PACER_MAX_WKG: Double = 6.0
const val SQUAD_PACER_DEFAULT_WEIGHT_KG: Double = 70.0
const val LOCAL_PACER_COLOR: String = "#53f2ff"
val DEFAULT_SQUAD_ORIGIN: String = Distribution.ISSUER

val SQUAD_SLOT_COLORS: List<String> = listOf(
    "#18a8d3",
    "#08b97a",
    "#dcaf2b",
    "#e37430",
    "#9575cd",
    "#e05297"
)

val SQUAD_SLOT_LATERAL_METERS: List<Double> = listOf(
    -0.45,
    +0.45,
    -1.35,
    +1.35,
    -2.25,
    +2.25
)

val SQUAD_ROOM_CODE_PATTERN: Regex = Regex("^[0-9]{6}$")
val SQUAD_ROUTE_ID_PATTERN: Regex = Regex("^[a-z0-9-]{1,256}$")
val SQUAD_HASH_PATTERN: Regex = Regex("^sha256:[a-f0-9]{64}$")
val SQUAD_TARGET_ID_PATTERN: Regex = Regex("^[A-Za-z0-9_.:-]{1,128}$")

fun resolveSquadLateralMeters(slot: Int, roadHalfWidthMeters: Double = 3.5): Double {
    val raw = SQUAD_SLOT_LATERAL_METERS.getOrElse(slot) { -0.45 }
    val maxOuter = max(0.8, roadHalfWidthMeters - 1.15)
    val scale = if (maxOuter < 2.25) maxOuter / 2.25 else 1.0
    return raw * scale
}

fun resolveSquadSlotColor(slot: Int, isLocalPacer: Boolean = false): String {
    if (isLocalPacer) return LOCAL_PACER_COLOR
    return SQUAD_SLOT_COLORS.getOrElse(slot) { SQUAD_SLOT_COLORS.first() }
}

fun clampSquadPacerWkg(value: Double): Double {
    if (!value.isFinite()) return 3.0
    val clamped = min(SQUAD_PACER_MAX_WKG, max(SQUAD_PACER_MIN_WKG, value))
    return (clamped * 10.0).roundToInt() / 10.0
}

fun resolveEffectivePacerWeightKg(weightKg: Double?): Double {
    return if (weightKg != null && weightKg.isFinite() && weightKg in 30.0..200.0) {
        weightKg
    } else {
        SQUAD_PACER_DEFAULT_WEIGHT_KG
    }
}

fun nextDefaultPacerWkg(existing: List<SquadPacerWire>): Double {
    if (existing.isEmpty()) return 3.0
    return clampSquadPacerWkg(existing.last().targetWkg + 0.5)
}

fun computePacerWatts(targetWkg: Double, weightKg: Double?): Int {
    return (clampSquadPacerWkg(targetWkg) * resolveEffectivePacerWeightKg(weightKg)).roundToInt()
}

fun normalizeSquadRoomCode(raw: String): String {
    return raw.filter { it.isDigit() }.take(6)
}

fun isValidSquadRoomCode(code: String): Boolean {
    return SQUAD_ROOM_CODE_PATTERN.matches(code)
}

fun formatSquadRoomCode(code: String): String {
    val clean = normalizeSquadRoomCode(code)
    return if (clean.length <= 3) clean else "${clean.substring(0, 3)} ${clean.substring(3)}"
}

data class SquadRouteIdentity(
    val routeId: String,
    val routeRevision: Int,
    val contentHash: String
)

/**
 * Deterministic canonical identity for the built-in closed-loop `alpine-lakeside` route.
 * Exact mirror of `ALPINE_LAKESIDE_ROUTE_IDENTITY` in desktop `squadContracts.ts`.
 */
val ALPINE_LAKESIDE_ROUTE_IDENTITY: SquadRouteIdentity = SquadRouteIdentity(
    routeId = "alpine-lakeside",
    routeRevision = 1,
    contentHash = "sha256:c9e36f2da93c7cb096830cc19daef5479ef4b43c35daa0fd1502390db59ea7b4"
)

/**
 * Resolves a valid wire [SquadRouteIdentity] without coupling to Track B's `CatalogRoute` fields.
 * If `routeId` and `contentHash` satisfy the wire contract patterns, returns the real segment
 * identity; otherwise falls back to [ALPINE_LAKESIDE_ROUTE_IDENTITY].
 */
fun resolveRouteIdentity(
    routeId: String?,
    revision: Int = 1,
    contentHash: String? = null
): SquadRouteIdentity {
    val safeId = routeId?.trim().orEmpty()
    val safeHash = contentHash?.trim().orEmpty()
    if (
        SQUAD_ROUTE_ID_PATTERN.matches(safeId) &&
        SQUAD_HASH_PATTERN.matches(safeHash) &&
        revision >= 1
    ) {
        return SquadRouteIdentity(
            routeId = safeId,
            routeRevision = revision,
            contentHash = safeHash
        )
    }
    return ALPINE_LAKESIDE_ROUTE_IDENTITY
}

enum class SquadRideKind(val wireValue: String) {
    SEGMENT_SIM("segment_sim"),
    WORKOUT("workout");

    companion object {
        fun fromWire(value: String?): SquadRideKind? = entries.firstOrNull { it.wireValue == value }
    }
}

enum class SquadPhase(val wireValue: String) {
    WARMUP("warmup"),
    LEAD_IN("lead_in"),
    IN_SEGMENT("in_segment"),
    DESCENT("descent"),
    TURNAROUND("turnaround"),
    COOLDOWN("cooldown"),
    WORKOUT("workout");

    companion object {
        fun fromWire(value: String?): SquadPhase? = entries.firstOrNull { it.wireValue == value }
    }
}

enum class SquadActivityState(val wireValue: String) {
    WAITING("waiting"),
    RUNNING("running"),
    PAUSED("paused");

    companion object {
        fun fromWire(value: String?): SquadActivityState = entries.firstOrNull { it.wireValue == value } ?: WAITING
    }
}

enum class SquadRoomPhase(val wireValue: String) {
    STAGING("staging"),
    LAUNCHING("launching"),
    RIDING("riding");

    companion object {
        fun fromWire(value: String?): SquadRoomPhase? = entries.firstOrNull { it.wireValue == value }
    }
}

enum class SquadKickTargetKind(val wireValue: String) {
    MEMBER("member"),
    PACER("pacer");

    companion object {
        fun fromWire(value: String?): SquadKickTargetKind? = entries.firstOrNull { it.wireValue == value }
    }
}

enum class SquadConnectionState(val wireValue: String) {
    IDLE("idle"),
    CONNECTING("connecting"),
    CONNECTED("connected"),
    RECONNECTING("reconnecting"),
    ERROR("error")
}

enum class SquadErrorCode(val wireValue: String) {
    AUTH_REQUIRED("AUTH_REQUIRED"),
    AUTH_EXPIRED("AUTH_EXPIRED"),
    PROTOCOL_UNSUPPORTED("PROTOCOL_UNSUPPORTED"),
    PROTOCOL_MISMATCH("PROTOCOL_MISMATCH"),
    ROOM_NOT_FOUND("ROOM_NOT_FOUND"),
    ROOM_FULL("ROOM_FULL"),
    ROUTE_MISMATCH("ROUTE_MISMATCH"),
    RATE_LIMITED("RATE_LIMITED"),
    ROOM_LIMIT_REACHED("ROOM_LIMIT_REACHED"),
    INVALID_FRAME("INVALID_FRAME"),
    NOT_HOST("NOT_HOST"),
    NOT_ALL_READY("NOT_ALL_READY"),
    PACER_NOT_ALLOWED("PACER_NOT_ALLOWED"),
    CONNECTION_FAILED("CONNECTION_FAILED"),
    REQUEST_TIMEOUT("REQUEST_TIMEOUT"),
    DISCONNECTED("DISCONNECTED"),
    SQUAD_UNAVAILABLE("SQUAD_UNAVAILABLE");

    companion object {
        fun fromWire(value: String?, fallback: SquadErrorCode = INVALID_FRAME): SquadErrorCode {
            if (value == "TIMEOUT") return REQUEST_TIMEOUT
            return entries.firstOrNull { it.wireValue == value } ?: fallback
        }
    }
}

class SquadProtocolError(
    val code: SquadErrorCode,
    override val message: String,
    val retryAfterSec: Int? = null
) : Exception(message)

fun formatSquadErrorMessage(code: SquadErrorCode, retryAfterSec: Int? = null): String {
    return when (code) {
        SquadErrorCode.ROOM_NOT_FOUND -> "房间不存在或已结束，请核对 6 位口令。"
        SquadErrorCode.ROOM_FULL -> "小队已满（6/6），暂时无法加入。"
        SquadErrorCode.ROUTE_MISMATCH -> "本地路线版本与房间不一致，请更新客户端后重试。"
        SquadErrorCode.RATE_LIMITED -> {
            if (retryAfterSec != null && retryAfterSec > 0) {
                "操作过于频繁，请在 $retryAfterSec 秒后重试。"
            } else {
                "操作过于频繁，请稍后再试。"
            }
        }
        SquadErrorCode.AUTH_REQUIRED -> "请先登录 CycleStop 账号后再使用小队伴骑。"
        SquadErrorCode.AUTH_EXPIRED -> "登录状态已过期，请重新登录后再使用小队伴骑。"
        SquadErrorCode.PROTOCOL_UNSUPPORTED -> "当前客户端版本与小队服务端协议不兼容，请升级 CycleStop。"
        SquadErrorCode.PROTOCOL_MISMATCH -> "客户端与小队服务端协议版本不匹配，请更新客户端或等待服务端升级后重试。"
        SquadErrorCode.INVALID_FRAME -> "小队服务端无法识别当前请求格式（服务端版本可能正在升级），请稍后重试或更新客户端。"
        SquadErrorCode.ROOM_LIMIT_REACHED -> "当前小队服务器满载，可改为单人开骑或稍后重试。"
        SquadErrorCode.NOT_HOST -> "仅房主可执行此操作。"
        SquadErrorCode.NOT_ALL_READY -> "仍有队友未就位，无法发车。"
        SquadErrorCode.PACER_NOT_ALLOWED -> "当前路线暂不支持配速兔子。"
        SquadErrorCode.SQUAD_UNAVAILABLE -> "小队伴骑服务暂不可用，可先单人开骑。"
        SquadErrorCode.REQUEST_TIMEOUT -> "小队服务响应超时，请稍后重试。"
        SquadErrorCode.DISCONNECTED -> "与小队服务器的连接已断开，请重试。"
        SquadErrorCode.CONNECTION_FAILED -> "网络连接失败，请检查网络后重试。"
    }
}

data class SquadPacerWire(
    val id: String,
    val slot: Int,
    val targetWkg: Double
)

data class SquadStatePayload(
    val seq: Int,
    val rideKind: SquadRideKind,
    val activeSegmentId: String,
    val sMeters: Double,
    val speedMps: Double,
    val powerWatts: Int,
    val wkg: Double,
    val cadenceRpm: Int,
    val isCoasting: Boolean,
    val phase: SquadPhase,
    val activityState: SquadActivityState,
    val segmentElapsedSec: Double,
    val completed: Boolean,
    val finalSegmentSec: Double?,
    val cleanEffort: Boolean
)

data class SquadMemberWire(
    val userId: String,
    val displayName: String,
    val slot: Int,
    val online: Boolean,
    val stale: Boolean,
    val ready: Boolean,
    val trainerReady: Boolean,
    val rideKind: SquadRideKind,
    val activeSegmentId: String,
    val sMeters: Double,
    val speedMps: Double,
    val powerWatts: Int,
    val wkg: Double,
    val cadenceRpm: Int,
    val isCoasting: Boolean,
    val phase: SquadPhase,
    val activityState: SquadActivityState,
    val segmentElapsedSec: Double,
    val completed: Boolean,
    val finalSegmentSec: Double?,
    val cleanEffort: Boolean,
    val seq: Int,
    val lastStateAtMs: Long
)

data class SquadInspectResult(
    val roomCode: String,
    val routeId: String,
    val routeRevision: Int,
    val contentHash: String,
    val memberCount: Int,
    val maxMembers: Int,
    val alreadyJoined: Boolean,
    val roomPhase: SquadRoomPhase,
    val hostDisplayName: String,
    val pacerCount: Int
)

data class SquadJoinedState(
    val roomCode: String,
    val selfSlot: Int,
    val selfUserId: String,
    val maxMembers: Int,
    val routeId: String,
    val routeRevision: Int,
    val contentHash: String,
    val serverTsMs: Long,
    val roomPhase: SquadRoomPhase,
    val hostUserId: String,
    val goAtServerMs: Long?,
    val pacers: List<SquadPacerWire>,
    val members: List<SquadMemberWire>
)

data class SquadTickPayload(
    val roomCode: String,
    val serverTsMs: Long,
    val roomPhase: SquadRoomPhase,
    val hostUserId: String,
    val goAtServerMs: Long?,
    val pacers: List<SquadPacerWire>,
    val members: List<SquadMemberWire>
)

data class SquadRideStartedPayload(
    val roomCode: String,
    val serverTsMs: Long,
    val launchSeq: Int? = null
)

data class SquadCountdownPayload(
    val roomCode: String,
    val goAtServerMs: Long,
    val durationSec: Int,
    val serverTsMs: Long
)

data class SquadKickedPayload(
    val roomCode: String,
    val reason: String
)

data class SquadNotice(
    val code: String,
    val reconnectAfterMs: Long? = null
)

data class SquadCreateRequest(
    val routeId: String,
    val routeRevision: Int,
    val contentHash: String,
    val trainerReady: Boolean = false,
    val rideKind: SquadRideKind = SquadRideKind.SEGMENT_SIM,
    val sceneAtmosphereId: String? = null,
)

data class SquadJoinRequest(
    val roomCode: String,
    val contentHash: String,
    val trainerReady: Boolean = false,
    val rideKind: SquadRideKind = SquadRideKind.SEGMENT_SIM
)

data class SquadSetReadyRequest(
    val ready: Boolean,
    val trainerReady: Boolean,
    val rideKind: SquadRideKind
)

data class SquadPacerUpsertRequest(
    val id: String? = null,
    val slot: Int? = null,
    val targetWkg: Double
)

data class SquadKickRequest(
    val targetKind: SquadKickTargetKind,
    val targetId: String
)

data class SquadPeer3d(
    val peerId: String,
    val userId: String,
    val displayName: String,
    val slot: Int,
    val online: Boolean,
    val stale: Boolean,
    val ready: Boolean = true,
    val trainerReady: Boolean = true,
    val rideKind: SquadRideKind = SquadRideKind.SEGMENT_SIM,
    val activeSegmentId: String = "",
    val sMeters: Double = 0.0,
    val speedMps: Double = 0.0,
    val powerWatts: Int = 0,
    val wkg: Double = 0.0,
    val cadenceRpm: Int = 0,
    val isCoasting: Boolean = false,
    val phase: SquadPhase = SquadPhase.IN_SEGMENT,
    val activityState: SquadActivityState = SquadActivityState.RUNNING,
    val segmentElapsedSec: Double = 0.0,
    val completed: Boolean = false,
    val finalSegmentSec: Double? = null,
    val cleanEffort: Boolean = true,
    val seq: Int = 0,
    val lastStateAtMs: Long = 0L,
    val isSelf: Boolean = false,
    val isLocalPacer: Boolean = false,
    val color: String = resolveSquadSlotColor(slot, isLocalPacer),
    val targetWkg: Double? = null
)

data class SquadViewSnapshot(
    val connectionState: SquadConnectionState = SquadConnectionState.IDLE,
    val roomCode: String? = null,
    val selfSlot: Int? = null,
    val selfUserId: String? = null,
    val maxMembers: Int = MAX_ROOM_MEMBERS,
    val routeId: String? = null,
    val routeRevision: Int? = null,
    val contentHash: String? = null,
    val roomPhase: SquadRoomPhase? = null,
    val hostUserId: String? = null,
    val goAtServerMs: Long? = null,
    val sceneAtmosphereId: String? = null,
    val pacers: List<SquadPacerWire> = emptyList(),
    val members: List<SquadMemberWire> = emptyList(),
    val lastServerTsMs: Long? = null,
    val clockOffsetMs: Long = 0L,
    val errorCode: SquadErrorCode? = null,
    val errorMessage: String? = null,
    val retryAfterSec: Int? = null
) {
    val isInRoom: Boolean
        get() = roomCode != null &&
            selfSlot != null &&
            connectionState != SquadConnectionState.IDLE &&
            connectionState != SquadConnectionState.ERROR

    val isInStagingOrLaunching: Boolean
        get() = roomCode != null &&
            (roomPhase == SquadRoomPhase.STAGING || roomPhase == SquadRoomPhase.LAUNCHING) &&
            (connectionState == SquadConnectionState.CONNECTED || connectionState == SquadConnectionState.RECONNECTING)

    val isSelfHost: Boolean
        get() = !hostUserId.isNullOrBlank() && !selfUserId.isNullOrBlank() && hostUserId == selfUserId

    companion object {
        val IDLE: SquadViewSnapshot = SquadViewSnapshot()
    }
}

sealed class SquadSlotEntry(open val slot: Int) {
    data class Member(override val slot: Int, val member: SquadMemberWire) : SquadSlotEntry(slot)
    data class Pacer(override val slot: Int, val pacer: SquadPacerWire) : SquadSlotEntry(slot)
    data class Empty(override val slot: Int) : SquadSlotEntry(slot)
}

fun buildSixSlotView(
    members: List<SquadMemberWire>,
    pacers: List<SquadPacerWire>
): List<SquadSlotEntry> {
    val memberBySlot = HashMap<Int, SquadMemberWire>(MAX_ROOM_MEMBERS)
    for (m in members) {
        if (m.slot in 0 until MAX_ROOM_MEMBERS) {
            memberBySlot[m.slot] = m
        }
    }
    val pacerBySlot = HashMap<Int, SquadPacerWire>(MAX_ROOM_MEMBERS)
    for (p in pacers) {
        if (p.slot in 0 until MAX_ROOM_MEMBERS && !memberBySlot.containsKey(p.slot)) {
            pacerBySlot[p.slot] = p
        }
    }
    return (0 until MAX_ROOM_MEMBERS).map { slot ->
        val member = memberBySlot[slot]
        if (member != null) {
            SquadSlotEntry.Member(slot, member)
        } else {
            val pacer = pacerBySlot[slot]
            if (pacer != null) {
                SquadSlotEntry.Pacer(slot, pacer)
            } else {
                SquadSlotEntry.Empty(slot)
            }
        }
    }
}

data class SquadLaunchReadiness(
    val isSelfHost: Boolean,
    val canStart: Boolean,
    val onlineMembers: List<SquadMemberWire>,
    val nonHostOnlineMembers: List<SquadMemberWire>,
    val readyNonHostCount: Int,
    val unreadyNonHostCount: Int,
    val disabledReason: String?
)

fun evaluateSquadLaunchReadiness(
    view: SquadViewSnapshot,
    localTrainerReady: Boolean,
    trainerConnected: Boolean,
    simSupported: Boolean,
    rideKind: SquadRideKind,
    actionBusy: Boolean,
    workoutInvalid: Boolean = false
): SquadLaunchReadiness {
    val isSelfHost = !view.hostUserId.isNullOrBlank() &&
        !view.selfUserId.isNullOrBlank() &&
        view.hostUserId == view.selfUserId
    val onlineMembers = view.members.filter { it.online }
    val nonHostOnlineMembers = onlineMembers.filter { it.userId != view.hostUserId }
    val readyNonHostCount = nonHostOnlineMembers.count { it.ready && it.trainerReady }
    val unreadyNonHostCount = nonHostOnlineMembers.size - readyNonHostCount

    val disabledReason: String? = when {
        !isSelfHost -> "仅房主可发车"
        view.connectionState != SquadConnectionState.CONNECTED -> "正在连接小队服务器…"
        view.roomPhase != SquadRoomPhase.STAGING -> "发车进行中…"
        !trainerConnected -> "请先连接骑行台"
        rideKind == SquadRideKind.SEGMENT_SIM && !simSupported -> "当前骑行台不支持 SIM 变坡"
        !localTrainerReady -> "请先连接骑行台"
        workoutInvalid -> "请先选择有效训练课与 FTP"
        unreadyNonHostCount > 0 -> "等待全员就位（$readyNonHostCount/${nonHostOnlineMembers.size}）"
        actionBusy -> "正在发车…"
        else -> null
    }

    return SquadLaunchReadiness(
        isSelfHost = isSelfHost,
        canStart = disabledReason == null,
        onlineMembers = onlineMembers,
        nonHostOnlineMembers = nonHostOnlineMembers,
        readyNonHostCount = readyNonHostCount,
        unreadyNonHostCount = unreadyNonHostCount,
        disabledReason = disabledReason
    )
}

fun formatFinishTime(seconds: Double): String {
    val safe = if (seconds.isFinite() && seconds > 0.0) seconds else 0.0
    val totalTenths = (safe * 10.0).roundToLong()
    val tenths = totalTenths % 10L
    val totalSecs = totalTenths / 10L
    val mins = totalSecs / 60L
    val secs = totalSecs % 60L
    return "%02d:%02d.%d".format(mins, secs, tenths)
}

fun signedLoopDelta(peerS: Double, selfS: Double, loopLengthMeters: Double? = null): Double {
    val raw = peerS - selfS
    if (loopLengthMeters == null || !loopLengthMeters.isFinite() || loopLengthMeters <= 0.0) return raw
    val half = loopLengthMeters / 2.0
    var wrapped = (((raw + half) % loopLengthMeters) + loopLengthMeters) % loopLengthMeters - half
    if (wrapped < -half) wrapped += loopLengthMeters
    return wrapped
}

fun formatRelativeGap(
    peer: SquadPeer3d,
    selfSMeters: Double,
    selfSpeedMps: Double,
    loopLengthMeters: Double? = null
): String {
    val deltaMeters = signedLoopDelta(peer.sMeters, selfSMeters, loopLengthMeters)
    val absMeters = abs(deltaMeters)
    if (absMeters < 3.0) return "并排"
    val sign = if (deltaMeters > 0.0) "+" else "-"

    // Workout companions always display calm distance delta without race time pressure.
    if (peer.rideKind == SquadRideKind.WORKOUT && !peer.isLocalPacer) {
        return "$sign${absMeters.roundToInt()}m"
    }

    val refSpeed = max(peer.speedMps, selfSpeedMps)
    if (refSpeed >= 2.5 && absMeters >= 15.0) {
        val gapSec = (absMeters / refSpeed).roundToInt()
        if (gapSec in 1..599) {
            return "$sign${gapSec}s"
        }
    }
    return "$sign${absMeters.roundToInt()}m"
}

fun sortSquadCardRiders(
    riders: List<SquadPeer3d>,
    selfSMeters: Double,
    loopLengthMeters: Double? = null
): List<SquadPeer3d> {
    return riders.sortedWith(Comparator { a, b ->
        val aFinisher = a.rideKind == SquadRideKind.SEGMENT_SIM && !a.isLocalPacer && a.completed && a.finalSegmentSec != null
        val bFinisher = b.rideKind == SquadRideKind.SEGMENT_SIM && !b.isLocalPacer && b.completed && b.finalSegmentSec != null
        if (aFinisher && bFinisher) {
            return@Comparator compareValues(a.finalSegmentSec, b.finalSegmentSec)
        }
        if (aFinisher) return@Comparator -1
        if (bFinisher) return@Comparator 1

        if (loopLengthMeters != null && loopLengthMeters > 0.0) {
            val da = signedLoopDelta(a.sMeters, selfSMeters, loopLengthMeters)
            val db = signedLoopDelta(b.sMeters, selfSMeters, loopLengthMeters)
            if (abs(db - da) > 0.01) return@Comparator db.compareTo(da)
        } else if (abs(b.sMeters - a.sMeters) > 0.01) {
            return@Comparator b.sMeters.compareTo(a.sMeters)
        }
        a.slot.compareTo(b.slot)
    }).take(MAX_ROOM_MEMBERS)
}

fun computeCountdownRemainingMs(
    goAtServerMs: Long,
    clockOffsetMs: Long,
    nowMs: Long = System.currentTimeMillis()
): Long = goAtServerMs - (nowMs + clockOffsetMs)

/** Returns remaining integer seconds (`1..8`), or `0` when ready to display `GO!`. */
fun resolveCountdownDisplayStep(remainingMs: Long): Int {
    if (remainingMs <= 0L) return 0
    return ceil(remainingMs / 1000.0).toInt().coerceAtLeast(1)
}
