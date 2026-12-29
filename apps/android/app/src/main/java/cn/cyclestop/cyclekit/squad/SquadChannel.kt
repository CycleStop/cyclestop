package cn.cyclestop.cyclekit.squad

import cn.cyclestop.cyclekit.Distribution

import cn.cyclestop.cyclekit.auth.TokenRedactor
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeout
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONArray
import org.json.JSONObject
import java.net.URI
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.ceil

const val SQUAD_WS_PATH: String = "/squad/ws"
const val SQUAD_MAX_PAYLOAD_BYTES: Int = 4096
const val SQUAD_MAX_INBOUND_FRAME_BYTES: Int = 16 * 1024
const val SQUAD_REQUEST_TIMEOUT_MS: Long = 10_000L
const val SQUAD_MAX_BUFFERED_BYTES: Long = 8192L
const val SQUAD_KEEPALIVE_INTERVAL_MS: Long = 10_000L
const val SQUAD_STALE_SOCKET_TIMEOUT_MS: Long = 25_000L

interface SquadSocket {
    val isOpen: Boolean
    val queueSizeBytes: Long
    fun send(text: String): Boolean
    fun close(code: Int, reason: String? = null): Boolean
    fun cancel()
}

interface SquadSocketListener {
    fun onOpen(socket: SquadSocket)
    fun onMessage(socket: SquadSocket, text: String)
    fun onClosing(socket: SquadSocket, code: Int, reason: String) {}
    fun onClosed(socket: SquadSocket, code: Int, reason: String)
    fun onFailure(socket: SquadSocket, throwable: Throwable, responseCode: Int?)
}

fun interface SquadWebSocketFactory {
    fun connect(
        url: String,
        headers: Map<String, String>,
        listener: SquadSocketListener
    ): SquadSocket
}

class OkHttpSquadWebSocketFactory(
    client: OkHttpClient = defaultSquadOkHttpClient()
) : SquadWebSocketFactory {

    // P0-1: Always disable HTTP/HTTPS redirects so Authorization Bearer headers can never be
    // forwarded to a redirect target even if a caller passes a custom OkHttpClient.
    internal val hardenedClient: OkHttpClient = client.newBuilder()
        .followRedirects(false)
        .followSslRedirects(false)
        .build()

    override fun connect(
        url: String,
        headers: Map<String, String>,
        listener: SquadSocketListener
    ): SquadSocket {
        val reqBuilder = Request.Builder().url(url)
        for ((k, v) in headers) {
            reqBuilder.header(k, v)
        }
        val wrapper = OkHttpSquadSocket()
        val ws = hardenedClient.newWebSocket(
            reqBuilder.build(),
            object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    // P1-2: Idempotently attach delegate before invoking listener in case
                    // OkHttp dispatches onOpen before newWebSocket returns on the calling thread.
                    wrapper.attach(webSocket)
                    wrapper.markOpen(true)
                    listener.onOpen(wrapper)
                }

                override fun onMessage(webSocket: WebSocket, text: String) {
                    listener.onMessage(wrapper, text)
                }

                override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                    wrapper.markOpen(false)
                    listener.onClosing(wrapper, code, TokenRedactor.redactLogText(reason))
                }

                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                    wrapper.markOpen(false)
                    listener.onClosed(wrapper, code, TokenRedactor.redactLogText(reason))
                }

                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                    wrapper.markOpen(false)
                    listener.onFailure(wrapper, t, response?.code)
                }
            }
        )
        wrapper.attach(ws)
        return wrapper
    }

    private class OkHttpSquadSocket : SquadSocket {
        @Volatile
        private var delegate: WebSocket? = null
        @Volatile
        private var open: Boolean = false

        fun attach(ws: WebSocket) {
            if (delegate == null) {
                delegate = ws
            }
        }

        fun markOpen(value: Boolean) {
            open = value
        }

        override val isOpen: Boolean
            get() = open && delegate != null

        override val queueSizeBytes: Long
            get() = delegate?.queueSize() ?: 0L

        override fun send(text: String): Boolean {
            val ws = delegate ?: return false
            if (!open) return false
            return ws.send(text)
        }

        override fun close(code: Int, reason: String?): Boolean {
            open = false
            return delegate?.close(code, reason) ?: false
        }

        override fun cancel() {
            open = false
            delegate?.cancel()
        }
    }

    companion object {
        fun defaultSquadOkHttpClient(): OkHttpClient = OkHttpClient.Builder()
            .connectTimeout(10, TimeUnit.SECONDS)
            .readTimeout(0, TimeUnit.MILLISECONDS)
            .writeTimeout(10, TimeUnit.SECONDS)
            .followRedirects(false)
            .followSslRedirects(false)
            .retryOnConnectionFailure(false)
            .build()
    }
}

private val LOOPBACK_HOSTS = setOf("127.0.0.1", "localhost", "::1", "[::1]")
private val BEARER_HEADER_PATTERN = Regex("^Bearer [^\\r\\n]+$")

private fun normalizeAuthorityKey(origin: String): String? {
    val parsed = runCatching { URI(origin.trim()) }.getOrNull() ?: return null
    val host = parsed.host?.lowercase()?.takeIf { it.isNotBlank() } ?: return null
    val scheme = parsed.scheme?.lowercase().orEmpty()
    val effectivePort = when {
        parsed.port in 1..65535 -> parsed.port
        scheme == "https" || scheme == "wss" -> 443
        scheme == "http" || scheme == "ws" -> 80
        else -> return null
    }
    val formattedHost = if (host.contains(':') && !host.startsWith('[')) "[$host]" else host
    return "$formattedHost:$effectivePort"
}

fun resolveSquadWsUrl(
    origin: String,
    allowLoopback: Boolean = false,
    allowedOrigins: Set<String> = setOf(DEFAULT_SQUAD_ORIGIN)
): String {
    val parsed = try {
        URI(origin.trim())
    } catch (_: Throwable) {
        throw SquadProtocolError(SquadErrorCode.CONNECTION_FAILED, "Invalid squad origin URL")
    }
    if (
        parsed.host.isNullOrBlank() ||
        parsed.rawUserInfo != null ||
        parsed.rawQuery != null ||
        parsed.rawFragment != null
    ) {
        throw SquadProtocolError(SquadErrorCode.CONNECTION_FAILED, "Invalid squad origin URL")
    }
    val scheme = parsed.scheme?.lowercase().orEmpty()
    val host = parsed.host.lowercase()
    val isLoopback = host in LOOPBACK_HOSTS
    val wsScheme = when {
        scheme == "https" || scheme == "wss" -> "wss"
        (scheme == "http" || scheme == "ws") && allowLoopback && isLoopback -> "ws"
        else -> throw SquadProtocolError(SquadErrorCode.CONNECTION_FAILED, "Squad origin must use HTTPS/WSS")
    }
    // P1-4: Enforce explicit origin allowlist for all non-loopback targets (and for loopback when
    // allowLoopback is false) so Bearer tokens can never be sent to arbitrary third-party hosts.
    if (!(allowLoopback && isLoopback)) {
        val targetAuthority = normalizeAuthorityKey(origin)
        val allowedAuthorities = allowedOrigins.mapNotNull { normalizeAuthorityKey(it) }.toSet()
        if (targetAuthority == null || targetAuthority !in allowedAuthorities) {
            throw SquadProtocolError(SquadErrorCode.CONNECTION_FAILED, "Squad origin is not in allowed origins")
        }
    }
    val portPart = if (parsed.port in 1..65535) ":${parsed.port}" else ""
    val formattedHost = if (host.contains(':') && !host.startsWith('[')) "[$host]" else host
    return "$wsScheme://$formattedHost$portPart$SQUAD_WS_PATH"
}

fun normalizeBearerAuthorization(rawTokenOrHeader: String): String {
    val trimmed = rawTokenOrHeader.trim()
    val header = if (trimmed.startsWith("Bearer ", ignoreCase = false)) {
        trimmed
    } else if (trimmed.startsWith("bearer ", ignoreCase = true)) {
        "Bearer ${trimmed.substring(7).trim()}"
    } else {
        "Bearer $trimmed"
    }
    val tokenPart = header.removePrefix("Bearer ")
    if (!TokenRedactor.isSafeHeaderToken(tokenPart) || !BEARER_HEADER_PATTERN.matches(header)) {
        throw SquadProtocolError(SquadErrorCode.AUTH_REQUIRED, "Missing or invalid authorization token")
    }
    return header
}

data class SquadChannelCallbacks(
    val onTick: ((SquadTickPayload) -> Unit)? = null,
    val onRideStarted: ((SquadRideStartedPayload) -> Unit)? = null,
    val onCountdown: ((SquadCountdownPayload) -> Unit)? = null,
    val onKicked: ((SquadKickedPayload) -> Unit)? = null,
    val onNotice: ((SquadNotice) -> Unit)? = null,
    val onError: ((SquadProtocolError) -> Unit)? = null,
    val onClose: ((code: Int, reason: String) -> Unit)? = null
)

interface SquadChannelLike {
    val isOpen: Boolean
    suspend fun connect()
    suspend fun create(req: SquadCreateRequest): SquadJoinedState
    suspend fun inspect(roomCode: String): SquadInspectResult
    suspend fun join(req: SquadJoinRequest): SquadJoinedState
    suspend fun setReady(req: SquadSetReadyRequest)
    suspend fun upsertPacer(req: SquadPacerUpsertRequest)
    suspend fun kick(req: SquadKickRequest)
    suspend fun startRide()
    suspend fun hostSceneReady()
    suspend fun updateAuth(authorization: String)
    fun sendState(state: SquadStatePayload): Boolean
    fun sendLeaveBestEffort(finalSegmentSec: Double? = null, cleanEffort: Boolean? = null)
    fun close()
}

class SquadChannel(
    origin: String,
    allowLoopback: Boolean = false,
    allowedOrigins: Set<String> = setOf(DEFAULT_SQUAD_ORIGIN),
    private val authorize: suspend () -> String,
    private val callbacks: SquadChannelCallbacks = SquadChannelCallbacks(),
    private val webSocketFactory: SquadWebSocketFactory = OkHttpSquadWebSocketFactory(),
    private val scope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.IO),
    private val nowMs: () -> Long = { System.currentTimeMillis() },
    private val requestTimeoutMs: Long = SQUAD_REQUEST_TIMEOUT_MS,
    private val keepaliveIntervalMs: Long = SQUAD_KEEPALIVE_INTERVAL_MS,
    private val staleSocketTimeoutMs: Long = SQUAD_STALE_SOCKET_TIMEOUT_MS
) : SquadChannelLike {

    private data class PendingRequest(
        val expectedType: String,
        val deferred: CompletableDeferred<JSONObject>
    )

    private val wsUrl: String = resolveSquadWsUrl(origin, allowLoopback, allowedOrigins)
    private val socketLock = Any()
    @Volatile
    private var socket: SquadSocket? = null
    @Volatile
    private var closed: Boolean = false
    @Volatile
    private var pingSupported: Boolean = true
    private val connectSeq = AtomicInteger(0)
    private val lastInboundAtMs = AtomicLong(0L)
    private val pending = ConcurrentHashMap<String, PendingRequest>()

    @Volatile
    private var keepaliveJob: Job? = null
    @Volatile
    private var watchdogJob: Job? = null

    override val isOpen: Boolean
        get() = socket?.isOpen == true

    override suspend fun connect() {
        if (isOpen) return
        close()
        val seq = synchronized(socketLock) {
            closed = false
            connectSeq.incrementAndGet()
        }

        val rawAuth = try {
            authorize()
        } catch (err: SquadProtocolError) {
            throw err
        } catch (err: CancellationException) {
            throw err
        } catch (_: Throwable) {
            throw SquadProtocolError(SquadErrorCode.AUTH_REQUIRED, "Unable to acquire authorization token")
        }
        if (closed || seq != connectSeq.get()) {
            throw SquadProtocolError(SquadErrorCode.DISCONNECTED, "Channel closed")
        }
        val authorization = normalizeBearerAuthorization(rawAuth)

        val openDeferred = CompletableDeferred<Unit>()
        pingSupported = true

        val listener = object : SquadSocketListener {
            override fun onOpen(socket: SquadSocket) {
                val accepted = synchronized(socketLock) {
                    if (closed || seq != connectSeq.get()) {
                        false
                    } else {
                        // P1-2: Bind socket here if callback fired synchronously before
                        // webSocketFactory.connect() returned.
                        if ((this@SquadChannel).socket == null) {
                            (this@SquadChannel).socket = socket
                        }
                        if ((this@SquadChannel).socket !== socket) {
                            false
                        } else {
                            lastInboundAtMs.set(nowMs())
                            startConnectionJobs(socket)
                            true
                        }
                    }
                }
                if (accepted) {
                    openDeferred.complete(Unit)
                } else {
                    openDeferred.completeExceptionally(
                        SquadProtocolError(SquadErrorCode.DISCONNECTED, "Channel closed")
                    )
                }
            }

            override fun onMessage(socket: SquadSocket, text: String) {
                val isCurrent = synchronized(socketLock) {
                    if (!closed && seq == connectSeq.get() && (this@SquadChannel).socket == null) {
                        (this@SquadChannel).socket = socket
                    }
                    (this@SquadChannel).socket === socket
                }
                if (!isCurrent) return
                handleMessage(text)
            }

            override fun onClosed(socket: SquadSocket, code: Int, reason: String) {
                val safeReason = TokenRedactor.redactLogText(reason)
                val wasCurrent = synchronized(socketLock) {
                    if ((this@SquadChannel).socket === socket) {
                        stopConnectionJobs()
                        (this@SquadChannel).socket = null
                        true
                    } else {
                        !openDeferred.isCompleted && seq == connectSeq.get()
                    }
                }
                if (!openDeferred.isCompleted) {
                    openDeferred.completeExceptionally(
                        SquadProtocolError(
                            if (code == 1008) SquadErrorCode.AUTH_REQUIRED else SquadErrorCode.CONNECTION_FAILED,
                            "Squad WebSocket closed before open ($code)"
                        )
                    )
                    return
                }
                if (wasCurrent) {
                    rejectAllPending(
                        if (code == 1008) {
                            SquadProtocolError(SquadErrorCode.AUTH_EXPIRED, "Squad authorization rejected ($code)")
                        } else {
                            SquadProtocolError(SquadErrorCode.DISCONNECTED, "Connection closed ($code)")
                        }
                    )
                    callbacks.onClose?.invoke(code, safeReason)
                }
            }

            override fun onFailure(socket: SquadSocket, throwable: Throwable, responseCode: Int?) {
                val classified = classifyConnectError(throwable, responseCode)
                val wasCurrent = synchronized(socketLock) {
                    if ((this@SquadChannel).socket === socket) {
                        stopConnectionJobs()
                        (this@SquadChannel).socket = null
                        true
                    } else {
                        !openDeferred.isCompleted && seq == connectSeq.get()
                    }
                }
                if (!openDeferred.isCompleted) {
                    openDeferred.completeExceptionally(classified)
                    return
                }
                if (wasCurrent) {
                    rejectAllPending(
                        SquadProtocolError(SquadErrorCode.DISCONNECTED, classified.message)
                    )
                    callbacks.onClose?.invoke(1006, TokenRedactor.redactLogText(classified.message))
                }
            }
        }

        // Security invariant: Authorization header is ONLY passed directly to the WS handshake
        // and never logged, serialized to state, or included in thrown exception messages.
        val headers = mapOf(
            "Authorization" to authorization,
            "X-CS-Session-Source" to Distribution.SOURCE
        )
        val createdSocket = webSocketFactory.connect(wsUrl, headers, listener)
        val shouldCancelImmediately = synchronized(socketLock) {
            if (closed || seq != connectSeq.get()) {
                true
            } else {
                if (!openDeferred.isCompleted && (this@SquadChannel).socket == null) {
                    (this@SquadChannel).socket = createdSocket
                }
                false
            }
        }
        if (shouldCancelImmediately) {
            runCatching { createdSocket.cancel() }
            throw SquadProtocolError(SquadErrorCode.DISCONNECTED, "Channel closed")
        }

        try {
            withTimeout(requestTimeoutMs) {
                openDeferred.await()
            }
        } catch (err: SquadProtocolError) {
            synchronized(socketLock) {
                if (socket === createdSocket) {
                    stopConnectionJobs()
                    socket = null
                }
            }
            runCatching { createdSocket.cancel() }
            throw err
        } catch (_: TimeoutCancellationException) {
            synchronized(socketLock) {
                if (socket === createdSocket) {
                    stopConnectionJobs()
                    socket = null
                }
            }
            runCatching { createdSocket.cancel() }
            throw SquadProtocolError(SquadErrorCode.CONNECTION_FAILED, "Squad WebSocket connection timed out")
        } catch (err: CancellationException) {
            synchronized(socketLock) {
                if (socket === createdSocket) {
                    stopConnectionJobs()
                    socket = null
                }
            }
            runCatching { createdSocket.cancel() }
            throw err
        } catch (_: Throwable) {
            synchronized(socketLock) {
                if (socket === createdSocket) {
                    stopConnectionJobs()
                    socket = null
                }
            }
            runCatching { createdSocket.cancel() }
            throw SquadProtocolError(SquadErrorCode.CONNECTION_FAILED, "Squad WebSocket connection failed")
        }
    }

    override suspend fun create(req: SquadCreateRequest): SquadJoinedState {
        val body = JSONObject().apply {
            put("type", "squad.create")
            put("protocolVersion", SQUAD_PROTOCOL_VERSION)
            put("routeId", req.routeId)
            put("routeRevision", req.routeRevision)
            put("contentHash", req.contentHash)
            put("trainerReady", req.trainerReady)
            put("rideKind", req.rideKind.wireValue)
        }
        val response = sendRequest("squad.joined", body)
        return SquadWireCodec.parseJoinedState(response)
    }

    override suspend fun inspect(roomCode: String): SquadInspectResult {
        val body = JSONObject().apply {
            put("type", "squad.inspect")
            put("protocolVersion", SQUAD_PROTOCOL_VERSION)
            put("roomCode", roomCode)
        }
        val response = sendRequest("squad.inspected", body)
        return SquadWireCodec.parseInspectResult(response)
    }

    override suspend fun join(req: SquadJoinRequest): SquadJoinedState {
        val body = JSONObject().apply {
            put("type", "squad.join")
            put("protocolVersion", SQUAD_PROTOCOL_VERSION)
            put("roomCode", req.roomCode)
            put("contentHash", req.contentHash)
            put("trainerReady", req.trainerReady)
            put("rideKind", req.rideKind.wireValue)
        }
        val response = sendRequest("squad.joined", body)
        return SquadWireCodec.parseJoinedState(response)
    }

    override suspend fun setReady(req: SquadSetReadyRequest) {
        val body = JSONObject().apply {
            put("type", "squad.set_ready")
            put("ready", req.ready)
            put("trainerReady", req.trainerReady)
            put("rideKind", req.rideKind.wireValue)
        }
        sendRequest("squad.ack", body)
    }

    override suspend fun upsertPacer(req: SquadPacerUpsertRequest) {
        val body = JSONObject().apply {
            put("type", "squad.pacer_upsert")
            put("targetWkg", req.targetWkg)
            if (req.id != null) put("id", req.id)
            if (req.slot != null) put("slot", req.slot)
        }
        sendRequest("squad.ack", body)
    }

    override suspend fun kick(req: SquadKickRequest) {
        val body = JSONObject().apply {
            put("type", "squad.kick")
            put("targetKind", req.targetKind.wireValue)
            put("targetId", req.targetId)
        }
        sendRequest("squad.ack", body)
    }

    override suspend fun startRide() {
        val body = JSONObject().apply {
            put("type", "squad.start_ride")
        }
        sendRequest("squad.ack", body)
    }

    override suspend fun hostSceneReady() {
        val body = JSONObject().apply {
            put("type", "squad.host_scene_ready")
        }
        sendRequest("squad.ack", body)
    }

    override suspend fun updateAuth(authorization: String) {
        val normalized = normalizeBearerAuthorization(authorization)
        val body = JSONObject().apply {
            put("type", "auth.update")
            put("authorization", normalized)
        }
        sendRequest("auth.updated", body)
    }

    override fun sendState(state: SquadStatePayload): Boolean {
        val activeSocket = socket ?: return false
        if (!activeSocket.isOpen) return false
        if (activeSocket.queueSizeBytes > SQUAD_MAX_BUFFERED_BYTES) return false
        return runCatching {
            activeSocket.send(SquadWireCodec.encodeStateFrame(state).toString())
        }.getOrDefault(false)
    }

    override fun sendLeaveBestEffort(finalSegmentSec: Double?, cleanEffort: Boolean?) {
        val activeSocket = socket
        if (activeSocket != null && activeSocket.isOpen) {
            runCatching {
                val frame = JSONObject().apply {
                    put("type", "squad.leave")
                    if (finalSegmentSec != null && finalSegmentSec.isFinite()) {
                        put("finalSegmentSec", finalSegmentSec)
                    }
                    if (cleanEffort != null) {
                        put("cleanEffort", cleanEffort)
                    }
                }
                activeSocket.send(frame.toString())
            }
        }
        close()
    }

    override fun close() {
        val activeSocket = synchronized(socketLock) {
            closed = true
            connectSeq.incrementAndGet()
            stopConnectionJobs()
            val prev = socket
            socket = null
            prev
        }
        rejectAllPending(SquadProtocolError(SquadErrorCode.DISCONNECTED, "Channel closed"))
        if (activeSocket != null) {
            val closedGracefully = runCatching { activeSocket.close(1000, "client_close") }.getOrDefault(false)
            if (!closedGracefully) {
                runCatching { activeSocket.cancel() }
            }
        }
    }

    private suspend fun sendRequest(expectedType: String, body: JSONObject): JSONObject {
        val activeSocket = socket
        if (activeSocket == null || !activeSocket.isOpen) {
            throw SquadProtocolError(SquadErrorCode.DISCONNECTED, "Squad WebSocket is not connected")
        }
        val reqId = UUID.randomUUID().toString()
        val deferred = CompletableDeferred<JSONObject>()
        pending[reqId] = PendingRequest(expectedType = expectedType, deferred = deferred)

        val frameText = JSONObject(body.toString()).apply { put("reqId", reqId) }.toString()
        val sent = runCatching { activeSocket.send(frameText) }.getOrDefault(false)
        if (!sent) {
            pending.remove(reqId)
            throw SquadProtocolError(SquadErrorCode.DISCONNECTED, "Failed to send squad request")
        }

        val frameType = body.optString("type", "unknown")
        return try {
            withTimeout(requestTimeoutMs) {
                deferred.await()
            }
        } catch (err: SquadProtocolError) {
            pending.remove(reqId)
            throw err
        } catch (_: TimeoutCancellationException) {
            pending.remove(reqId)
            throw SquadProtocolError(SquadErrorCode.REQUEST_TIMEOUT, "Squad request timed out ($frameType)")
        } catch (err: CancellationException) {
            pending.remove(reqId)
            throw err
        } catch (_: Throwable) {
            pending.remove(reqId)
            throw SquadProtocolError(SquadErrorCode.DISCONNECTED, "Squad request failed ($frameType)")
        }
    }

    private fun startConnectionJobs(targetSocket: SquadSocket) {
        stopConnectionJobs()
        if (keepaliveIntervalMs > 0L) {
            keepaliveJob = scope.launch {
                while (isActive && !closed && socket === targetSocket) {
                    delay(keepaliveIntervalMs)
                    sendPing(targetSocket)
                }
            }
        }
        if (staleSocketTimeoutMs > 0L) {
            watchdogJob = scope.launch {
                while (isActive && !closed && socket === targetSocket) {
                    val elapsed = (nowMs() - lastInboundAtMs.get()).coerceAtLeast(0L)
                    val remaining = staleSocketTimeoutMs - elapsed
                    if (remaining <= 0L) {
                        terminateStaleSocket(targetSocket)
                        return@launch
                    }
                    delay(remaining.coerceAtLeast(10L))
                }
            }
        }
    }

    private fun stopConnectionJobs() {
        keepaliveJob?.cancel()
        keepaliveJob = null
        watchdogJob?.cancel()
        watchdogJob = null
    }

    private fun sendPing(targetSocket: SquadSocket) {
        if (!pingSupported || closed || socket !== targetSocket || !targetSocket.isOpen) return
        if (targetSocket.queueSizeBytes > SQUAD_MAX_BUFFERED_BYTES) return
        runCatching {
            val frame = JSONObject().apply {
                put("type", "squad.ping")
                put("tsMs", nowMs())
            }
            targetSocket.send(frame.toString())
        }
    }

    private fun terminateStaleSocket(targetSocket: SquadSocket) {
        if (socket !== targetSocket) return
        stopConnectionJobs()
        socket = null
        runCatching { targetSocket.cancel() }
        rejectAllPending(SquadProtocolError(SquadErrorCode.DISCONNECTED, "Connection timed out (stale socket)"))
        callbacks.onClose?.invoke(1006, "stale_socket_timeout")
    }

    private fun rejectAllPending(error: SquadProtocolError) {
        val entries = pending.entries.toList()
        for ((reqId, entry) in entries) {
            pending.remove(reqId)
            entry.deferred.completeExceptionally(error)
        }
    }

    internal fun handleMessage(text: String) {
        // P2-2: Reject oversized inbound frames before JSON allocation/parsing.
        if (text.length > SQUAD_MAX_INBOUND_FRAME_BYTES || text.toByteArray(Charsets.UTF_8).size > SQUAD_MAX_INBOUND_FRAME_BYTES) {
            return
        }
        val parsed = runCatching { JSONObject(text) }.getOrNull() ?: return
        val type = parsed.optString("type", "")
        val reqId = parsed.optString("reqId", "").takeIf { it.isNotEmpty() }
        if (type.isNotEmpty()) {
            lastInboundAtMs.set(nowMs())
        }

        if (type == "squad.pong") return

        if (type == "squad.error") {
            val code = SquadErrorCode.fromWire(parsed.optString("code", ""))
            val rawMessage = parsed.optString("message", "").ifBlank { code.wireValue }
            val safeMessage = TokenRedactor.redactLogText(rawMessage)
            if (
                reqId == null &&
                code == SquadErrorCode.INVALID_FRAME &&
                pending.isEmpty() &&
                safeMessage.contains("squad.ping", ignoreCase = true)
            ) {
                pingSupported = false
                return
            }
            val retryAfterSec = if (parsed.has("retryAfterSec") && !parsed.isNull("retryAfterSec")) {
                val rawRetry = parsed.optDouble("retryAfterSec", Double.NaN)
                if (rawRetry.isFinite() && rawRetry > 0.0) ceil(rawRetry).toInt() else null
            } else {
                null
            }
            val err = SquadProtocolError(code, safeMessage, retryAfterSec)
            val correlated = reqId?.let { pending.remove(it) }
            when {
                correlated != null -> correlated.deferred.completeExceptionally(err)
                reqId == null && pending.size == 1 -> rejectAllPending(err)
                reqId == null && pending.isNotEmpty() && (
                    code == SquadErrorCode.AUTH_REQUIRED ||
                        code == SquadErrorCode.AUTH_EXPIRED ||
                        code == SquadErrorCode.PROTOCOL_UNSUPPORTED ||
                        code == SquadErrorCode.PROTOCOL_MISMATCH
                    ) -> {
                    rejectAllPending(err)
                    callbacks.onError?.invoke(err)
                }
                else -> callbacks.onError?.invoke(err)
            }
            return
        }

        if (type == "squad.notice") {
            val code = parsed.optString("code", "")
            if (code == "SERVER_RESTARTING" || code == "AUTH_EXPIRING") {
                val reconnectAfterMs = if (parsed.has("reconnectAfterMs") && !parsed.isNull("reconnectAfterMs")) {
                    val v = parsed.optLong("reconnectAfterMs", -1L)
                    if (v > 0L) v else null
                } else {
                    null
                }
                callbacks.onNotice?.invoke(SquadNotice(code = code, reconnectAfterMs = reconnectAfterMs))
            }
            return
        }

        if (type == "squad.tick") {
            val tick = SquadWireCodec.parseTickPayload(parsed) ?: return
            callbacks.onTick?.invoke(tick)
            return
        }

        if (type == "squad.ride_started") {
            val roomCode = parsed.optString("roomCode", "")
            val serverTsMs = parsed.optLong("serverTsMs", -1L)
            if (roomCode.isNotEmpty() && serverTsMs > 0L) {
                val launchSeq = if (parsed.has("launchSeq") && !parsed.isNull("launchSeq")) {
                    parsed.optInt("launchSeq")
                } else {
                    null
                }
                callbacks.onRideStarted?.invoke(
                    SquadRideStartedPayload(
                        roomCode = roomCode,
                        serverTsMs = serverTsMs,
                        launchSeq = launchSeq
                    )
                )
            }
            return
        }

        if (type == "squad.countdown") {
            val roomCode = parsed.optString("roomCode", "")
            val goAtServerMs = parsed.optLong("goAtServerMs", -1L)
            val serverTsMs = parsed.optLong("serverTsMs", -1L)
            if (roomCode.isNotEmpty() && goAtServerMs > 0L && serverTsMs > 0L) {
                val rawDur = parsed.optInt("durationSec", SQUAD_START_COUNTDOWN_SECONDS)
                val durationSec = if (rawDur > 0) rawDur else SQUAD_START_COUNTDOWN_SECONDS
                callbacks.onCountdown?.invoke(
                    SquadCountdownPayload(
                        roomCode = roomCode,
                        goAtServerMs = goAtServerMs,
                        durationSec = durationSec,
                        serverTsMs = serverTsMs
                    )
                )
            }
            return
        }

        if (type == "squad.kicked") {
            val roomCode = parsed.optString("roomCode", "")
            if (roomCode.isNotEmpty()) {
                val reason = parsed.optString("reason", "").ifBlank { "KICKED_BY_HOST" }
                callbacks.onKicked?.invoke(
                    SquadKickedPayload(
                        roomCode = roomCode,
                        reason = TokenRedactor.redactLogText(reason)
                    )
                )
            }
            return
        }

        if (reqId != null) {
            val entry = pending.remove(reqId) ?: return
            if (type != entry.expectedType) {
                entry.deferred.completeExceptionally(
                    SquadProtocolError(SquadErrorCode.INVALID_FRAME, "Unexpected response type: $type")
                )
                return
            }
            entry.deferred.complete(parsed)
        }
    }

    private fun classifyConnectError(throwable: Throwable, responseCode: Int?): SquadProtocolError {
        if (responseCode != null) {
            return when (responseCode) {
                in 300..399 -> SquadProtocolError(
                    SquadErrorCode.CONNECTION_FAILED,
                    "Squad WebSocket redirect refused (HTTP $responseCode)"
                )
                401 -> SquadProtocolError(
                    SquadErrorCode.AUTH_EXPIRED,
                    "Squad WebSocket rejected authorization (HTTP 401)"
                )
                403 -> SquadProtocolError(
                    SquadErrorCode.AUTH_REQUIRED,
                    "Squad WebSocket denied access (HTTP 403)"
                )
                429 -> SquadProtocolError(
                    SquadErrorCode.RATE_LIMITED,
                    "Squad WebSocket rate limited (HTTP 429)"
                )
                404, 503 -> SquadProtocolError(
                    SquadErrorCode.SQUAD_UNAVAILABLE,
                    "Squad WebSocket unavailable (HTTP $responseCode)"
                )
                else -> SquadProtocolError(
                    SquadErrorCode.CONNECTION_FAILED,
                    "Squad WebSocket handshake failed (HTTP $responseCode)"
                )
            }
        }
        val safeDetail = TokenRedactor.redactLogText(throwable.javaClass.simpleName)
        return SquadProtocolError(
            SquadErrorCode.CONNECTION_FAILED,
            "Squad WebSocket connection failed ($safeDetail)"
        )
    }
}

object SquadWireCodec {

    fun encodeStateFrame(state: SquadStatePayload): JSONObject = JSONObject().apply {
        put("type", "squad.state")
        put("seq", state.seq)
        put("rideKind", state.rideKind.wireValue)
        put("activeSegmentId", state.activeSegmentId)
        put("sMeters", state.sMeters)
        put("speedMps", state.speedMps)
        put("powerWatts", state.powerWatts)
        put("wkg", state.wkg)
        put("cadenceRpm", state.cadenceRpm)
        put("isCoasting", state.isCoasting)
        put("phase", state.phase.wireValue)
        put("activityState", state.activityState.wireValue)
        put("segmentElapsedSec", state.segmentElapsedSec)
        put("completed", state.completed)
        put("finalSegmentSec", state.finalSegmentSec ?: JSONObject.NULL)
        put("cleanEffort", state.cleanEffort)
    }

    fun parsePacers(raw: JSONArray?): List<SquadPacerWire> {
        if (raw == null) return emptyList()
        val result = ArrayList<SquadPacerWire>(raw.length())
        for (i in 0 until raw.length()) {
            val item = raw.optJSONObject(i) ?: continue
            val id = item.optString("id", "")
            val slot = item.optInt("slot", -1)
            val targetWkg = item.optDouble("targetWkg", Double.NaN)
            if (id.isNotEmpty() && slot in 0 until MAX_ROOM_MEMBERS && targetWkg.isFinite()) {
                result.add(SquadPacerWire(id = id, slot = slot, targetWkg = targetWkg))
            }
        }
        return result
    }

    fun parseMember(obj: JSONObject): SquadMemberWire? {
        val userId = obj.optString("userId", "")
        if (userId.isEmpty()) return null
        val slot = obj.optInt("slot", 0).coerceIn(0, MAX_ROOM_MEMBERS - 1)
        val rideKind = SquadRideKind.fromWire(obj.optString("rideKind", "")) ?: SquadRideKind.SEGMENT_SIM
        val phase = SquadPhase.fromWire(obj.optString("phase", ""))
            ?: if (rideKind == SquadRideKind.WORKOUT) SquadPhase.WORKOUT else SquadPhase.IN_SEGMENT
        val finalSegmentSec = if (obj.has("finalSegmentSec") && !obj.isNull("finalSegmentSec")) {
            val v = obj.optDouble("finalSegmentSec", Double.NaN)
            if (v.isFinite()) v else null
        } else {
            null
        }
        return SquadMemberWire(
            userId = userId,
            displayName = obj.optString("displayName", "车友").ifBlank { "车友" },
            slot = slot,
            online = obj.optBoolean("online", true),
            stale = obj.optBoolean("stale", false),
            ready = obj.optBoolean("ready", false),
            trainerReady = obj.optBoolean("trainerReady", false),
            rideKind = rideKind,
            activeSegmentId = obj.optString("activeSegmentId", ""),
            sMeters = obj.optDouble("sMeters", 0.0).takeIf { it.isFinite() } ?: 0.0,
            speedMps = obj.optDouble("speedMps", 0.0).takeIf { it.isFinite() } ?: 0.0,
            powerWatts = obj.optInt("powerWatts", 0),
            wkg = obj.optDouble("wkg", 0.0).takeIf { it.isFinite() } ?: 0.0,
            cadenceRpm = obj.optInt("cadenceRpm", 0),
            isCoasting = obj.optBoolean("isCoasting", false),
            phase = phase,
            activityState = SquadActivityState.fromWire(obj.optString("activityState", "")),
            segmentElapsedSec = obj.optDouble("segmentElapsedSec", 0.0).takeIf { it.isFinite() } ?: 0.0,
            completed = obj.optBoolean("completed", false),
            finalSegmentSec = finalSegmentSec,
            cleanEffort = obj.optBoolean("cleanEffort", false),
            seq = obj.optInt("seq", 0),
            lastStateAtMs = obj.optLong("lastStateAtMs", 0L)
        )
    }

    fun parseMembers(raw: JSONArray?): List<SquadMemberWire> {
        if (raw == null) return emptyList()
        val result = ArrayList<SquadMemberWire>(raw.length())
        for (i in 0 until raw.length()) {
            val item = raw.optJSONObject(i) ?: continue
            parseMember(item)?.let { result.add(it) }
        }
        return result
    }

    fun parseInspectResult(obj: JSONObject): SquadInspectResult {
        val roomCode = obj.optString("roomCode", "")
        val routeId = obj.optString("routeId", "")
        val contentHash = obj.optString("contentHash", "")
        if (roomCode.isEmpty() || routeId.isEmpty() || contentHash.isEmpty()) {
            throw SquadProtocolError(SquadErrorCode.INVALID_FRAME, "Malformed squad.inspected frame")
        }
        return SquadInspectResult(
            roomCode = roomCode,
            routeId = routeId,
            routeRevision = obj.optInt("routeRevision", 1).coerceAtLeast(1),
            contentHash = contentHash,
            memberCount = obj.optInt("memberCount", 0).coerceAtLeast(0),
            maxMembers = obj.optInt("maxMembers", MAX_ROOM_MEMBERS).coerceAtLeast(1),
            alreadyJoined = obj.optBoolean("alreadyJoined", false),
            roomPhase = SquadRoomPhase.fromWire(obj.optString("roomPhase", "")) ?: SquadRoomPhase.STAGING,
            hostDisplayName = obj.optString("hostDisplayName", "房主").ifBlank { "房主" },
            pacerCount = obj.optInt("pacerCount", 0).coerceAtLeast(0)
        )
    }

    fun parseJoinedState(obj: JSONObject): SquadJoinedState {
        val roomCode = obj.optString("roomCode", "")
        val selfUserId = obj.optString("selfUserId", "")
        val routeId = obj.optString("routeId", "")
        val contentHash = obj.optString("contentHash", "")
        if (roomCode.isEmpty() || selfUserId.isEmpty() || routeId.isEmpty()) {
            throw SquadProtocolError(SquadErrorCode.INVALID_FRAME, "Malformed squad.joined frame")
        }
        val goAtServerMs = if (obj.has("goAtServerMs") && !obj.isNull("goAtServerMs")) {
            obj.optLong("goAtServerMs", -1L).takeIf { it > 0L }
        } else {
            null
        }
        return SquadJoinedState(
            roomCode = roomCode,
            selfSlot = obj.optInt("selfSlot", 0).coerceIn(0, MAX_ROOM_MEMBERS - 1),
            selfUserId = selfUserId,
            maxMembers = obj.optInt("maxMembers", MAX_ROOM_MEMBERS).coerceAtLeast(1),
            routeId = routeId,
            routeRevision = obj.optInt("routeRevision", 1).coerceAtLeast(1),
            contentHash = contentHash,
            serverTsMs = obj.optLong("serverTsMs", System.currentTimeMillis()),
            roomPhase = SquadRoomPhase.fromWire(obj.optString("roomPhase", "")) ?: SquadRoomPhase.STAGING,
            hostUserId = obj.optString("hostUserId", "").ifBlank { selfUserId },
            goAtServerMs = goAtServerMs,
            pacers = parsePacers(obj.optJSONArray("pacers")),
            members = parseMembers(obj.optJSONArray("members"))
        )
    }

    fun parseTickPayload(obj: JSONObject): SquadTickPayload? {
        val roomCode = obj.optString("roomCode", "")
        val serverTsMs = obj.optLong("serverTsMs", -1L)
        val membersArr = obj.optJSONArray("members") ?: return null
        if (roomCode.isEmpty() || serverTsMs <= 0L) return null
        val goAtServerMs = if (obj.has("goAtServerMs") && !obj.isNull("goAtServerMs")) {
            obj.optLong("goAtServerMs", -1L).takeIf { it > 0L }
        } else {
            null
        }
        return SquadTickPayload(
            roomCode = roomCode,
            serverTsMs = serverTsMs,
            roomPhase = SquadRoomPhase.fromWire(obj.optString("roomPhase", "")) ?: SquadRoomPhase.RIDING,
            hostUserId = obj.optString("hostUserId", ""),
            goAtServerMs = goAtServerMs,
            pacers = parsePacers(obj.optJSONArray("pacers")),
            members = parseMembers(membersArr)
        )
    }
}
