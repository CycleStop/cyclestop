package cn.cyclestop.cyclekit.auth

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import okhttp3.Call
import okhttp3.Callback
import okhttp3.Headers
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.ResponseBody
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.nio.charset.StandardCharsets
import java.util.Base64
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Semaphore
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

fun interface BridgeMessageSender {
    fun send(messageJson: String)
}

data class LocalRideActionBridgeOutcome(
    val ok: Boolean,
    val status: String? = null,
    val errorCode: String? = null,
    val message: String? = null,
)

interface EmbeddedBridgeActionHandler {
    fun onLaunchWorkout(payloadJson: JSONObject) {}
    fun onOpenActivityReview(activityId: String) {}
    fun onSyncTheme(theme: String) {}
    fun onNotifyDataChanged(kind: String) {}
    fun onOpenTopSheet(tab: String) {}
    fun onNotifyOverlayState(channel: String, open: Boolean) {}
    fun onNavigateChannel(channel: String, subRoute: String?, params: Map<String, String>) {}
    fun onLocalRideAction(action: String, activityId: String) {}
    fun onLocalRideActionAsync(
        action: String,
        activityId: String,
        onComplete: (LocalRideActionBridgeOutcome) -> Unit,
    ) {
        onLocalRideAction(action, activityId)
        onComplete(LocalRideActionBridgeOutcome(ok = true))
    }
    fun onOpenExternal(url: String) {}
    fun onRequestReauth() {}
    fun onRequestLogout() {}
}

/**
 * M-Auth-B controlled native `fetch` proxy bridge.
 *
 * Security invariants:
 * - Validates `sourceOrigin` (must be `https://auth.example.invalid`) and `isMainFrame == true`
 *   on every incoming message (defense-in-depth alongside WebViewCompat allowedOriginRules).
 * - Enforces exact path allowlist via `EmbeddedFetchAllowlist` (`/platform/api/v1/...`,
 *   `/agent/...`, `/platform/auth/v1/...`, `/dashboard/api/v1/snapshot`).
 * - Strips untrusted JS headers (`Authorization`, `Cookie`, `Host`, `Origin`, etc.) and
 *   injects `Bearer cs_oat_*` from `SingleFlightTokenRefresher` exclusively in native code.
 * - Never exposes access/refresh tokens back to JavaScript; strips `Set-Cookie` / `Authorization`
 *   from responses.
 * - Disables HTTP redirects (`3xx` except `304` -> `REDIRECT_REFUSED`).
 * - Supports JSON, `FormData` multipart uploads (`.fit` files), `AbortSignal` cancellation
 *   (mapping requestId -> OkHttp `Call.cancel()`), and ETag / `If-None-Match` / `304` passthrough.
 */
class NativeFetchProxyBridge(
    private val tokenProvider: suspend (forceRefresh: Boolean, failedToken: String?) -> String?,
    private val hasSessionProvider: () -> Boolean = { false },
    private val httpClient: OkHttpClient = defaultBridgeHttpClient(),
    private val allowedOrigins: Set<String> = setOf(CycleKitAuthConstants.DEFAULT_OAUTH_PLATFORM_ORIGIN),
    private val baseOrigin: String = CycleKitAuthConstants.DEFAULT_OAUTH_PLATFORM_ORIGIN,
    private val allowLoopbackDocumentOrigin: Boolean = false,
    private val actionHandler: EmbeddedBridgeActionHandler = object : EmbeddedBridgeActionHandler {},
    private val scope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.IO),
    private val onDiagnosticEvent: (String) -> Unit = {},
    private val maxResponseBodyBytes: Int = MAX_RESPONSE_BODY_BYTES,
    private val maxConcurrentMultipartUploads: Int = MAX_CONCURRENT_MULTIPART_UPLOADS,
) {
    private val inFlightCalls = ConcurrentHashMap<String, Call>()
    private val abortedRequestIds = ConcurrentHashMap.newKeySet<String>()
    private val multipartUploadSemaphore = Semaphore(maxConcurrentMultipartUploads.coerceAtLeast(1), true)

    constructor(
        tokenRefresher: SingleFlightTokenRefresher,
        vault: TokenVault,
        httpClient: OkHttpClient = defaultBridgeHttpClient(),
        allowedOrigins: Set<String> = setOf(CycleKitAuthConstants.DEFAULT_OAUTH_PLATFORM_ORIGIN),
        baseOrigin: String = CycleKitAuthConstants.DEFAULT_OAUTH_PLATFORM_ORIGIN,
        allowLoopbackDocumentOrigin: Boolean = false,
        actionHandler: EmbeddedBridgeActionHandler = object : EmbeddedBridgeActionHandler {},
        scope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.IO),
        onDiagnosticEvent: (String) -> Unit = {},
    ) : this(
        tokenProvider = { forceRefresh, failedToken ->
            if (forceRefresh && failedToken != null) {
                tokenRefresher.refreshAfterUnauthorized(failedToken)
            } else {
                tokenRefresher.getValidAccessToken(forceRefresh)
            }
        },
        hasSessionProvider = { vault.read() != null },
        httpClient = httpClient,
        allowedOrigins = allowedOrigins,
        baseOrigin = baseOrigin,
        allowLoopbackDocumentOrigin = allowLoopbackDocumentOrigin,
        actionHandler = actionHandler,
        scope = scope,
        onDiagnosticEvent = onDiagnosticEvent,
    )

    /**
     * Entry point called by `WebViewCompat.WebMessageListener.onPostMessage` (or JVM tests).
     */
    fun onWebMessage(
        rawMessage: String,
        sourceOrigin: String,
        isMainFrame: Boolean,
        replySender: BridgeMessageSender,
    ) {
        val json = try {
            JSONObject(rawMessage)
        } catch (_: Exception) {
            return
        }
        val requestId = json.optString("id", "").trim()
        val type = json.optString("type", "").trim()

        if (!isMainFrame || !EmbeddedFetchAllowlist.isAllowedWebMessageOrigin(
                sourceOrigin = sourceOrigin,
                allowedOrigins = allowedOrigins,
                allowLoopbackHttp = allowLoopbackDocumentOrigin,
            )
        ) {
            onDiagnosticEvent("Bridge rejected untrusted origin/frame (isMainFrame=$isMainFrame)")
            if (requestId.isNotEmpty()) {
                replySender.send(buildErrorMessage(requestId, "FORBIDDEN_ORIGIN", "Untrusted message origin or frame"))
            }
            return
        }

        when (type) {
            "ping" -> handlePing(requestId, replySender)
            "abort" -> handleAbort(requestId)
            "fetch" -> handleFetchAsync(requestId, json, replySender)
            "bridge_action" -> handleBridgeAction(requestId, json, replySender)
            else -> {
                if (requestId.isNotEmpty()) {
                    replySender.send(buildErrorMessage(requestId, "INVALID_REQUEST", "Unsupported message type"))
                }
            }
        }
    }

    /**
     * Cancels all active OkHttp calls (e.g. on WebView teardown, render crash, or logout).
     */
    fun cancelAll() {
        for ((id, call) in inFlightCalls.entries) {
            abortedRequestIds.add(id)
            runCatching { call.cancel() }
            inFlightCalls.remove(id)
        }
    }

    fun dispose() {
        cancelAll()
        scope.cancel()
    }

    internal fun activeCallCount(): Int = inFlightCalls.size

    private fun handlePing(requestId: String, replySender: BridgeMessageSender) {
        val pong = JSONObject().apply {
            put("type", "pong")
            put("id", requestId)
            put("bridgeVersion", BRIDGE_VERSION)
            put("authMode", "M-Auth-B")
            put("platform", "android")
            put("hasSession", runCatching { hasSessionProvider() }.getOrDefault(false))
        }
        replySender.send(pong.toString())
    }

    private fun handleAbort(requestId: String) {
        if (requestId.isEmpty()) return
        abortedRequestIds.add(requestId)
        val activeCall = inFlightCalls.remove(requestId)
        if (activeCall != null) {
            runCatching { activeCall.cancel() }
            onDiagnosticEvent("Bridge aborted in-flight request id=$requestId")
        }
    }

    private fun handleFetchAsync(
        requestId: String,
        payload: JSONObject,
        replySender: BridgeMessageSender,
    ) {
        if (requestId.isEmpty() || requestId.length > MAX_REQUEST_ID_LENGTH) {
            return
        }
        val rawUrl = payload.optString("url", "")
        val resolvedUrl = EmbeddedFetchAllowlist.resolveAllowedFetchUrl(
            rawUrl = rawUrl,
            baseOrigin = baseOrigin,
            allowedOrigins = allowedOrigins,
            allowLoopbackHttp = allowLoopbackDocumentOrigin,
        )
        if (resolvedUrl == null) {
            onDiagnosticEvent("Bridge blocked forbidden fetch target")
            replySender.send(
                buildErrorMessage(requestId, "FORBIDDEN_TARGET", "Target URL is outside M-Auth-B allowlist"),
            )
            return
        }

        val method = payload.optString("method", "GET").trim().uppercase()
        if (method !in ALLOWED_HTTP_METHODS) {
            replySender.send(buildErrorMessage(requestId, "INVALID_REQUEST", "HTTP method not allowed: $method"))
            return
        }

        val timeoutMs = payload.optLong("timeoutMs", DEFAULT_TIMEOUT_MS)
            .coerceIn(MIN_TIMEOUT_MS, MAX_TIMEOUT_MS)

        val safeHeaders = sanitizeRequestHeaders(payload.optJSONObject("headers"))
        val isMultipart = method != "GET" &&
            method != "HEAD" &&
            payload.optString("bodyType", "none").trim().lowercase() == "multipart"

        var acquiredMultipartPermit = false
        if (isMultipart) {
            if (!multipartUploadSemaphore.tryAcquire()) {
                onDiagnosticEvent(
                    "Bridge rejected multipart upload: concurrency limit ($maxConcurrentMultipartUploads) reached",
                )
                replySender.send(
                    buildErrorMessage(
                        requestId,
                        "UPLOAD_CONCURRENCY_LIMIT",
                        "Too many concurrent multipart uploads; please retry later",
                    ),
                )
                return
            }
            acquiredMultipartPermit = true
        }

        val requestBody = try {
            buildRequestBody(method, payload, safeHeaders)
        } catch (e: IllegalArgumentException) {
            if (acquiredMultipartPermit) multipartUploadSemaphore.release()
            replySender.send(buildErrorMessage(requestId, "INVALID_REQUEST", e.message ?: "Invalid request body"))
            return
        } catch (t: Throwable) {
            if (acquiredMultipartPermit) multipartUploadSemaphore.release()
            throw t
        }

        val permitReleased = AtomicBoolean(!acquiredMultipartPermit)
        fun releasePermitOnce() {
            if (permitReleased.compareAndSet(false, true)) {
                multipartUploadSemaphore.release()
            }
        }

        try {
            val job = scope.launch {
                try {
                    executeFetchPipeline(
                        requestId = requestId,
                        resolvedUrl = resolvedUrl,
                        method = method,
                        headers = safeHeaders,
                        requestBody = requestBody,
                        timeoutMs = timeoutMs,
                        replySender = replySender,
                    )
                } finally {
                    releasePermitOnce()
                }
            }
            if (acquiredMultipartPermit) {
                job.invokeOnCompletion { releasePermitOnce() }
            }
        } catch (t: Throwable) {
            releasePermitOnce()
            throw t
        }
    }

    private suspend fun executeFetchPipeline(
        requestId: String,
        resolvedUrl: String,
        method: String,
        headers: Map<String, String>,
        requestBody: RequestBody?,
        timeoutMs: Long,
        replySender: BridgeMessageSender,
    ) {
        try {
            if (abortedRequestIds.remove(requestId)) {
                replySender.send(buildErrorMessage(requestId, "ABORTED", "Request aborted before dispatch"))
                return
            }

            val shouldInjectBearer = EmbeddedFetchAllowlist.shouldInjectBearerToken(
                rawUrl = resolvedUrl,
                baseOrigin = baseOrigin,
                allowedOrigins = allowedOrigins,
                allowLoopbackHttp = allowLoopbackDocumentOrigin,
            )

            val accessToken = if (shouldInjectBearer) {
                try {
                    tokenProvider(false, null)
                } catch (e: OAuthException) {
                    if (e.code == OAuthErrorCode.OAUTH_SESSION_REVOKED) {
                        actionHandler.onRequestReauth()
                        replySender.send(buildErrorMessage(requestId, "UNAUTHENTICATED", "OAuth session revoked"))
                        return
                    }
                    null
                } catch (_: Exception) {
                    null
                }
            } else {
                null
            }

            if (abortedRequestIds.remove(requestId)) {
                replySender.send(buildErrorMessage(requestId, "ABORTED", "Request aborted"))
                return
            }

            var response = executeSingleOkHttpCall(
                requestId = requestId,
                resolvedUrl = resolvedUrl,
                method = method,
                headers = headers,
                requestBody = requestBody,
                accessToken = accessToken,
                timeoutMs = timeoutMs,
            )

            // Single-flight transparent retry on HTTP 401 if we injected a token and refresh yields a rotated token.
            if (shouldInjectBearer && response.code == 401 && accessToken != null && !abortedRequestIds.contains(requestId)) {
                val refreshedToken = try {
                    tokenProvider(true, accessToken)
                } catch (e: OAuthException) {
                    if (e.code == OAuthErrorCode.OAUTH_SESSION_REVOKED) {
                        actionHandler.onRequestReauth()
                    }
                    null
                } catch (_: Exception) {
                    null
                }
                if (refreshedToken != null && refreshedToken != accessToken && !abortedRequestIds.contains(requestId)) {
                    response.close()
                    response = executeSingleOkHttpCall(
                        requestId = requestId,
                        resolvedUrl = resolvedUrl,
                        method = method,
                        headers = headers,
                        requestBody = requestBody,
                        accessToken = refreshedToken,
                        timeoutMs = timeoutMs,
                    )
                }
            }

            response.use { res ->
                // 304 Not Modified is valid for ETag caching; all other 3xx redirects are strictly refused.
                if (res.code in 300..399 && res.code != 304) {
                    replySender.send(buildErrorMessage(requestId, "REDIRECT_REFUSED", "Redirects are not permitted"))
                    return
                }
                val replyJson = serializeOkHttpResponse(requestId, res)
                replySender.send(replyJson)
            }
        } catch (e: AbortedRequestException) {
            replySender.send(buildErrorMessage(requestId, "ABORTED", "The operation was aborted"))
        } catch (e: ResponseTooLargeException) {
            replySender.send(
                buildErrorMessage(
                    requestId,
                    "RESPONSE_TOO_LARGE",
                    TokenRedactor.redactLogText(e.message ?: "Response body exceeds bridge limit"),
                ),
            )
        } catch (e: IOException) {
            val isAborted = abortedRequestIds.remove(requestId) ||
                e.message?.contains("Canceled", ignoreCase = true) == true
            if (isAborted) {
                replySender.send(buildErrorMessage(requestId, "ABORTED", "The operation was aborted"))
            } else {
                val isTimeout = e is java.net.SocketTimeoutException || e is java.io.InterruptedIOException
                val code = if (isTimeout) "TIMEOUT" else "NETWORK_ERROR"
                replySender.send(
                    buildErrorMessage(requestId, code, TokenRedactor.redactLogText(e.message ?: "Network error")),
                )
            }
        } catch (_: Exception) {
            replySender.send(buildErrorMessage(requestId, "NETWORK_ERROR", "Unexpected bridge error"))
        } finally {
            inFlightCalls.remove(requestId)
            abortedRequestIds.remove(requestId)
        }
    }

    private suspend fun executeSingleOkHttpCall(
        requestId: String,
        resolvedUrl: String,
        method: String,
        headers: Map<String, String>,
        requestBody: RequestBody?,
        accessToken: String?,
        timeoutMs: Long,
    ): Response {
        val builder = Request.Builder()
            .url(resolvedUrl)
            .method(method, requestBody)

        for ((k, v) in headers) {
            // Let OkHttp set Content-Type with multipart boundary for MultipartBody.
            if (requestBody is MultipartBody && k.equals("content-type", ignoreCase = true)) {
                continue
            }
            builder.header(k, v)
        }

        if (TokenRedactor.isSafeHeaderToken(accessToken)) {
            builder.header("Authorization", "Bearer $accessToken")
        }

        val callClient = httpClient.newBuilder()
            .followRedirects(false)
            .followSslRedirects(false)
            .callTimeout(timeoutMs, TimeUnit.MILLISECONDS)
            .build()

        val call = callClient.newCall(builder.build())
        inFlightCalls[requestId] = call
        if (abortedRequestIds.contains(requestId)) {
            inFlightCalls.remove(requestId)
            call.cancel()
            throw AbortedRequestException()
        }

        return suspendCancellableCoroutine { cont ->
            cont.invokeOnCancellation {
                inFlightCalls.remove(requestId)
                call.cancel()
            }
            call.enqueue(object : Callback {
                override fun onFailure(call: Call, e: IOException) {
                    inFlightCalls.remove(requestId)
                    if (cont.isActive) {
                        if (call.isCanceled() || abortedRequestIds.contains(requestId)) {
                            cont.resumeWithException(AbortedRequestException())
                        } else {
                            cont.resumeWithException(e)
                        }
                    }
                }

                override fun onResponse(call: Call, response: Response) {
                    inFlightCalls.remove(requestId)
                    if (cont.isActive) {
                        cont.resume(response)
                    } else {
                        response.close()
                    }
                }
            })
        }
    }

    private fun serializeOkHttpResponse(requestId: String, response: Response): String {
        val status = response.code
        val headersObj = JSONObject()
        val responseHeaders: Headers = response.headers
        for (i in 0 until responseHeaders.size) {
            val name = responseHeaders.name(i)
            val lower = name.lowercase()
            if (lower in STRIPPED_RESPONSE_HEADERS) continue
            val value = responseHeaders.value(i)
            if (headersObj.has(lower)) {
                headersObj.put(lower, "${headersObj.getString(lower)}, $value")
            } else {
                headersObj.put(lower, value)
            }
        }

        val noBodyStatus = status == 204 || status == 205 || status == 304
        val bodyBytes = if (noBodyStatus) {
            ByteArray(0)
        } else {
            readResponseBodyBounded(response.body, maxResponseBodyBytes)
        }

        val contentType = response.header("Content-Type").orEmpty().lowercase()
        val isTextual = contentType.isEmpty() ||
            contentType.startsWith("text/") ||
            contentType.contains("json") ||
            contentType.contains("xml") ||
            contentType.contains("javascript")

        return JSONObject().apply {
            put("type", "fetch_response")
            put("id", requestId)
            put("ok", status in 200..299)
            put("status", status)
            put("statusText", response.message)
            put("headers", headersObj)
            if (noBodyStatus) {
                put("isBinary", false)
                put("bodyText", "")
            } else if (isTextual) {
                put("isBinary", false)
                put("bodyText", String(bodyBytes, StandardCharsets.UTF_8))
            } else {
                put("isBinary", true)
                put("bodyBase64", Base64.getEncoder().encodeToString(bodyBytes))
            }
        }.toString()
    }

    /**
     * Streams the response body with an incremental byte counter and aborts immediately
     * once `maxBytes` is exceeded, avoiding buffering oversized bodies into memory first.
     */
    private fun readResponseBodyBounded(body: ResponseBody?, maxBytes: Int): ByteArray {
        if (body == null) return ByteArray(0)
        val declaredLength = body.contentLength()
        if (declaredLength > maxBytes.toLong()) {
            throw ResponseTooLargeException("Response Content-Length exceeds bridge limit ($maxBytes bytes)")
        }
        val initialCapacity = if (declaredLength in 1L..maxBytes.toLong()) {
            declaredLength.toInt().coerceAtMost(STREAM_INITIAL_CAPACITY_BYTES)
        } else {
            STREAM_INITIAL_CAPACITY_BYTES
        }
        val out = ByteArrayOutputStream(initialCapacity)
        val chunk = ByteArray(STREAM_CHUNK_BYTES)
        var totalRead = 0L
        body.byteStream().use { input ->
            while (true) {
                val read = input.read(chunk)
                if (read == -1) break
                totalRead += read.toLong()
                if (totalRead > maxBytes.toLong()) {
                    throw ResponseTooLargeException("Response body exceeds bridge limit ($maxBytes bytes)")
                }
                out.write(chunk, 0, read)
            }
        }
        return out.toByteArray()
    }

    /**
     * Strict request header allowlist (P2-1):
     * Only permits `accept`, `content-type`, `if-none-match`, `if-match`, and `x-cs-*` prefix.
     * Drops all other headers including `x-cloudbase-*`, `x-forwarded-*`, `sec-*`, `proxy-*`,
     * `authorization`, `cookie`, `host`, and `origin`.
     */
    private fun sanitizeRequestHeaders(headersJson: JSONObject?): Map<String, String> {
        if (headersJson == null) return emptyMap()
        val result = LinkedHashMap<String, String>()
        val keys = headersJson.keys()
        while (keys.hasNext()) {
            val rawName = keys.next()
            val name = rawName.trim()
            val lower = name.lowercase()
            if (name.isEmpty()) continue
            if (!isAllowedRequestHeader(lower)) continue
            if (!HEADER_NAME_RE.matches(name)) continue
            val value = headersJson.optString(rawName, "")
            if (HEADER_VALUE_FORBIDDEN_RE.containsMatchIn(value)) continue
            result[name] = value
        }
        return result
    }

    private fun isAllowedRequestHeader(lowerName: String): Boolean =
        lowerName in ALLOWED_REQUEST_HEADERS ||
            (lowerName.startsWith(ALLOWED_REQUEST_HEADER_PREFIX) && lowerName.length > ALLOWED_REQUEST_HEADER_PREFIX.length)

    private fun buildRequestBody(
        method: String,
        payload: JSONObject,
        headers: Map<String, String>,
    ): RequestBody? {
        if (method == "GET" || method == "HEAD") {
            return null
        }
        val bodyType = payload.optString("bodyType", "none").trim().lowercase()
        val explicitContentType = headers.entries
            .firstOrNull { it.key.equals("content-type", ignoreCase = true) }
            ?.value

        return when (bodyType) {
            "none", "" -> {
                if (method == "POST" || method == "PUT" || method == "PATCH") {
                    ByteArray(0).toRequestBody(null)
                } else {
                    null
                }
            }

            "text" -> {
                val text = payload.optString("body", "")
                val bytes = text.toByteArray(StandardCharsets.UTF_8)
                require(bytes.size <= MAX_REQUEST_BODY_BYTES) { "Text body exceeds limit" }
                val mediaType = (explicitContentType ?: "application/json; charset=utf-8").toMediaType()
                bytes.toRequestBody(mediaType)
            }

            "base64" -> {
                val encoded = payload.optString("body", "")
                val bytes = decodeBase64Strict(encoded)
                require(bytes.size <= MAX_REQUEST_BODY_BYTES) { "Binary body exceeds limit" }
                val mediaType = (explicitContentType ?: "application/octet-stream").toMediaType()
                bytes.toRequestBody(mediaType)
            }

            "multipart" -> buildMultipartBody(payload.optJSONArray("multipart"))
            else -> throw IllegalArgumentException("Unsupported bodyType: $bodyType")
        }
    }

    private fun buildMultipartBody(partsArray: JSONArray?): MultipartBody {
        require(partsArray != null && partsArray.length() > 0) { "Multipart payload requires at least one part" }
        val builder = MultipartBody.Builder().setType(MultipartBody.FORM)
        var totalBytes = 0

        for (i in 0 until partsArray.length()) {
            val part = partsArray.optJSONObject(i)
                ?: throw IllegalArgumentException("Invalid multipart entry at index $i")
            val fieldName = part.optString("name", "").trim()
            require(fieldName.isNotEmpty() && !HEADER_VALUE_FORBIDDEN_RE.containsMatchIn(fieldName)) {
                "Invalid multipart field name"
            }
            val kind = part.optString("kind", "text").trim().lowercase()
            when (kind) {
                "text" -> {
                    val value = part.optString("value", "")
                    totalBytes += value.toByteArray(StandardCharsets.UTF_8).size
                    require(totalBytes <= MAX_REQUEST_BODY_BYTES) { "Multipart payload exceeds limit" }
                    builder.addFormDataPart(fieldName, value)
                }

                "file" -> {
                    val filename = sanitizeFilename(part.optString("filename", "upload.bin"))
                    val contentTypeStr = part.optString("contentType", "application/octet-stream")
                        .takeIf { it.isNotBlank() && !HEADER_VALUE_FORBIDDEN_RE.containsMatchIn(it) }
                        ?: "application/octet-stream"
                    val bytes = decodeFileBytes(part)
                    totalBytes += bytes.size
                    require(totalBytes <= MAX_REQUEST_BODY_BYTES) { "Multipart payload exceeds limit" }
                    builder.addFormDataPart(
                        name = fieldName,
                        filename = filename,
                        body = bytes.toRequestBody(contentTypeStr.toMediaType()),
                    )
                }

                else -> throw IllegalArgumentException("Unsupported multipart kind: $kind")
            }
        }
        return builder.build()
    }

    private fun decodeFileBytes(part: JSONObject): ByteArray {
        val chunks = part.optJSONArray("chunks")
        if (chunks != null) {
            val decodedChunks = ArrayList<ByteArray>(chunks.length())
            var total = 0
            for (i in 0 until chunks.length()) {
                val chunkBytes = decodeBase64Strict(chunks.optString(i, ""))
                total += chunkBytes.size
                require(total <= MAX_REQUEST_BODY_BYTES) { "Multipart file exceeds limit" }
                decodedChunks.add(chunkBytes)
            }
            val combined = ByteArray(total)
            var offset = 0
            for (chunk in decodedChunks) {
                System.arraycopy(chunk, 0, combined, offset, chunk.size)
                offset += chunk.size
            }
            return combined
        }
        return decodeBase64Strict(part.optString("base64", ""))
    }

    private fun decodeBase64Strict(encoded: String): ByteArray = try {
        Base64.getDecoder().decode(encoded)
    } catch (e: IllegalArgumentException) {
        throw IllegalArgumentException("Invalid base64 payload", e)
    }

    private fun sanitizeFilename(raw: String): String {
        val cleaned = raw.replace(Regex("""[\r\n\u0000"\\/]"""), "_").trim()
        return cleaned.ifEmpty { "upload.bin" }.take(180)
    }

    private fun handleBridgeAction(
        requestId: String,
        json: JSONObject,
        replySender: BridgeMessageSender,
    ) {
        val action = json.optString("action", "").trim()
        val payload = json.optJSONObject("payload")
        try {
            when (action) {
                "launchWorkout" -> {
                    require(payload != null) { "INVALID_LAUNCH_WORKOUT_PAYLOAD" }
                    actionHandler.onLaunchWorkout(payload)
                }

                "openActivityReview" -> {
                    val activityId = payload?.optString("activityId", "").orEmpty()
                    require(SAFE_ID_RE.matches(activityId)) { "INVALID_ACTIVITY_ID" }
                    actionHandler.onOpenActivityReview(activityId)
                }

                "syncTheme" -> {
                    val theme = payload?.optString("theme", "").orEmpty()
                    require(theme == "light" || theme == "dark") { "INVALID_THEME" }
                    actionHandler.onSyncTheme(theme)
                }

                "notifyDataChanged" -> {
                    val kind = payload?.optString("kind", "").orEmpty()
                    require(kind in ALLOWED_DATA_CHANGE_KINDS) { "INVALID_DATA_CHANGE_KIND" }
                    actionHandler.onNotifyDataChanged(kind)
                }

                "openTopSheet" -> {
                    val tab = payload?.optString("tab", "").orEmpty().trim().lowercase()
                    require(tab in ALLOWED_TOP_SHEET_TABS) { "INVALID_TOP_SHEET_TAB" }
                    actionHandler.onOpenTopSheet(tab)
                }

                "notifyOverlayState" -> {
                    require(payload != null && payload.has("open")) { "INVALID_OVERLAY_STATE_PAYLOAD" }
                    val channel = payload.optString("channel", "").trim().lowercase()
                    require(channel in ALLOWED_OVERLAY_CHANNELS) { "INVALID_OVERLAY_CHANNEL" }
                    val open = payload.optBoolean("open", false)
                    actionHandler.onNotifyOverlayState(channel, open)
                }

                "navigateChannel" -> {
                    require(payload != null) { "INVALID_NAVIGATE_CHANNEL_PAYLOAD" }
                    val channel = payload.optString("channel", "").trim().lowercase()
                    require(channel in ALLOWED_NAVIGATE_CHANNELS) { "INVALID_NAVIGATE_CHANNEL" }
                    val rawSubRoute = payload.optString("subRoute", "").trim().takeIf { it.isNotEmpty() }
                    if (rawSubRoute != null) {
                        require(EmbeddedFetchAllowlist.isSafeEmbeddedSubRoute(rawSubRoute)) {
                            "INVALID_NAVIGATE_SUBROUTE"
                        }
                    }
                    val params = sanitizeNavigateParams(payload.optJSONObject("params"))
                    actionHandler.onNavigateChannel(channel, rawSubRoute, params)
                }

                "localRideAction" -> {
                    require(payload != null) { "INVALID_LOCAL_RIDE_ACTION_PAYLOAD" }
                    val rideAction = payload.optString("action", "").trim().lowercase()
                    require(rideAction in ALLOWED_LOCAL_RIDE_ACTIONS) { "INVALID_LOCAL_RIDE_ACTION" }
                    val activityId = payload.optString("activityId", "").trim()
                    require(SAFE_ID_RE.matches(activityId)) { "INVALID_ACTIVITY_ID" }
                    val replied = AtomicBoolean(false)
                    actionHandler.onLocalRideActionAsync(rideAction, activityId) { outcome ->
                        if (requestId.isNotEmpty() && replied.compareAndSet(false, true)) {
                            replySender.send(
                                JSONObject().apply {
                                    put("type", "bridge_action_result")
                                    put("id", requestId)
                                    put("ok", outcome.ok)
                                    if (outcome.ok) {
                                        if (outcome.status != null) {
                                            put(
                                                "result",
                                                JSONObject().apply {
                                                    put("ok", true)
                                                    put("status", outcome.status)
                                                    put("activityId", activityId)
                                                },
                                            )
                                        }
                                    } else {
                                        put("error", outcome.errorCode ?: "LOCAL_RIDE_ACTION_FAILED")
                                        if (!outcome.message.isNullOrBlank()) {
                                            put("message", outcome.message)
                                        }
                                    }
                                }.toString(),
                            )
                        }
                    }
                    return
                }

                "openExternal" -> {
                    val url = payload?.optString("url", "").orEmpty()
                    require(EmbeddedFetchAllowlist.isAllowedHttpsExternalUrl(url)) { "INVALID_EXTERNAL_URL" }
                    actionHandler.onOpenExternal(url)
                }

                "requestReauth" -> actionHandler.onRequestReauth()
                "requestLogout" -> actionHandler.onRequestLogout()
                else -> throw IllegalArgumentException("UNKNOWN_BRIDGE_ACTION")
            }
            if (requestId.isNotEmpty()) {
                replySender.send(
                    JSONObject().apply {
                        put("type", "bridge_action_result")
                        put("id", requestId)
                        put("ok", true)
                    }.toString(),
                )
            }
        } catch (e: IllegalArgumentException) {
            if (requestId.isNotEmpty()) {
                replySender.send(
                    JSONObject().apply {
                        put("type", "bridge_action_result")
                        put("id", requestId)
                        put("ok", false)
                        put("error", e.message ?: "INVALID_BRIDGE_ACTION")
                    }.toString(),
                )
            }
        }
    }

    private fun sanitizeNavigateParams(paramsObj: JSONObject?): Map<String, String> {
        if (paramsObj == null) return emptyMap()
        val out = LinkedHashMap<String, String>()
        val keys = paramsObj.keys()
        while (keys.hasNext() && out.size < MAX_NAVIGATE_PARAMS) {
            val key = keys.next().trim()
            if (key.isEmpty() || key.length > 64 || !SAFE_ID_RE.matches(key)) continue
            val value = paramsObj.optString(key, "").trim()
            if (value.length > 256 || HEADER_VALUE_FORBIDDEN_RE.containsMatchIn(value)) continue
            out[key] = value
        }
        return out
    }

    private fun buildErrorMessage(requestId: String, code: String, message: String): String =
        JSONObject().apply {
            put("type", "fetch_error")
            put("id", requestId)
            put("code", code)
            put("message", TokenRedactor.redactLogText(message))
        }.toString()

    private class AbortedRequestException : IOException("Request aborted")
    private class ResponseTooLargeException(message: String) : IOException(message)

    companion object {
        const val BRIDGE_VERSION = 2
        private const val MAX_REQUEST_ID_LENGTH = 128
        private const val MAX_NAVIGATE_PARAMS = 16
        private const val DEFAULT_TIMEOUT_MS = 15_000L
        private const val MIN_TIMEOUT_MS = 1_000L
        private const val MAX_TIMEOUT_MS = 95_000L
        private const val MAX_REQUEST_BODY_BYTES = 25 * 1024 * 1024 // 25 MiB (FIT uploads)
        private const val MAX_RESPONSE_BODY_BYTES = 25 * 1024 * 1024
        private const val MAX_CONCURRENT_MULTIPART_UPLOADS = 2
        private const val STREAM_CHUNK_BYTES = 8 * 1024
        private const val STREAM_INITIAL_CAPACITY_BYTES = 8 * 1024

        private val ALLOWED_HTTP_METHODS = setOf("GET", "POST", "PUT", "PATCH", "DELETE", "HEAD")
        private val ALLOWED_DATA_CHANGE_KINDS = setOf(
            "activity_uploaded",
            "profile_updated",
            "plan_changed",
            "wellness_updated",
            "account",
        )
        private val ALLOWED_TOP_SHEET_TABS = setOf("pulse", "devices")
        private val ALLOWED_OVERLAY_CHANNELS = setOf("calendar", "activities", "performance", "me")
        private val ALLOWED_NAVIGATE_CHANNELS = setOf(
            "today",
            "courses",
            "segments",
            "calendar",
            "activities",
            "performance",
            "me",
        )
        private val ALLOWED_LOCAL_RIDE_ACTIONS = setOf("upload", "export", "delete")
        private val ALLOWED_REQUEST_HEADERS = setOf(
            "accept",
            "content-type",
            "if-none-match",
            "if-match",
        )
        private const val ALLOWED_REQUEST_HEADER_PREFIX = "x-cs-"
        private val STRIPPED_RESPONSE_HEADERS = setOf(
            "set-cookie",
            "authorization",
            "proxy-authenticate",
        )
        private val HEADER_NAME_RE = Regex("""^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,128}$""")
        private val HEADER_VALUE_FORBIDDEN_RE = Regex("""[\r\n\u0000]""")
        private val SAFE_ID_RE = Regex("""^[A-Za-z0-9_-]{1,128}$""")

        fun defaultBridgeHttpClient(): OkHttpClient = OkHttpClient.Builder()
            .followRedirects(false)
            .followSslRedirects(false)
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(90, TimeUnit.SECONDS)
            .writeTimeout(90, TimeUnit.SECONDS)
            .build()
    }
}

/**
 * Generates the document-start JavaScript injected via `WebViewCompat.addDocumentStartJavaScript`
 * exclusively on `https://auth.example.invalid`.
 *
 * Exposes:
 * - `window.cyclestopDesktop` (frozen, matches Platform `apps/main/src/shell/desktop-bridge.ts`
 *   plus M-Auth-B capability flags and `nativeFetch`)
 * - `window.__cyclekitNativeFetch` (standard Fetch-compatible function supporting JSON, `FormData`
 *   multipart file upload, `AbortSignal`, and ETag / `If-None-Match` / `304`)
 *
 * Security guarantee: zero tokens are injected, stored, or readable in JS.
 */
object DocumentStartBridgeScript {
    fun build(bridgeObjectName: String = CycleKitAuthConstants.WEB_MESSAGE_BRIDGE_NAME): String = """
(function() {
  'use strict';
  if (window.__cyclekitAuthBridgeInitialized) return;
  var channel = window['$bridgeObjectName'];
  if (!channel || typeof channel.postMessage !== 'function') return;
  window.__cyclekitAuthBridgeInitialized = true;

  var nextSeq = 1;
  var pending = new Map();

  function makeAbortError() {
    try { return new DOMException('The operation was aborted.', 'AbortError'); }
    catch (_) {
      var err = new Error('The operation was aborted.');
      err.name = 'AbortError';
      return err;
    }
  }

  function arrayBufferToBase64Chunks(buffer) {
    var bytes = new Uint8Array(buffer);
    var chunkSize = 24576; // multiple of 3 for clean base64 chunk boundaries
    var chunks = [];
    for (var offset = 0; offset < bytes.length; offset += chunkSize) {
      var slice = bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length));
      var binary = '';
      for (var i = 0; i < slice.length; i++) {
        binary += String.fromCharCode(slice[i]);
      }
      chunks.push(btoa(binary));
    }
    return chunks;
  }

  function base64ToUint8Array(base64) {
    if (!base64) return new Uint8Array(0);
    var binary = atob(base64);
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }

  function normalizeHeaders(inputHeaders) {
    var out = {};
    if (!inputHeaders) return out;
    if (typeof Headers !== 'undefined' && inputHeaders instanceof Headers) {
      inputHeaders.forEach(function(v, k) { out[k] = String(v); });
    } else if (Array.isArray(inputHeaders)) {
      for (var i = 0; i < inputHeaders.length; i++) {
        var pair = inputHeaders[i];
        if (pair && pair.length >= 2) out[String(pair[0])] = String(pair[1]);
      }
    } else if (typeof inputHeaders === 'object') {
      var keys = Object.keys(inputHeaders);
      for (var j = 0; j < keys.length; j++) {
        var key = keys[j];
        if (inputHeaders[key] !== undefined && inputHeaders[key] !== null) {
          out[key] = String(inputHeaders[key]);
        }
      }
    }
    return out;
  }

  function serializeBody(body) {
    if (body === undefined || body === null) {
      return Promise.resolve({ bodyType: 'none' });
    }
    if (typeof body === 'string') {
      return Promise.resolve({ bodyType: 'text', body: body });
    }
    if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) {
      return Promise.resolve({ bodyType: 'text', body: body.toString() });
    }
    if (typeof FormData !== 'undefined' && body instanceof FormData) {
      var tasks = [];
      body.forEach(function(value, name) {
        if (typeof Blob !== 'undefined' && value instanceof Blob) {
          tasks.push(
            value.arrayBuffer().then(function(buf) {
              return {
                name: String(name),
                kind: 'file',
                filename: typeof value.name === 'string' && value.name ? value.name : 'upload.bin',
                contentType: value.type || 'application/octet-stream',
                chunks: arrayBufferToBase64Chunks(buf)
              };
            })
          );
        } else {
          tasks.push(Promise.resolve({
            name: String(name),
            kind: 'text',
            value: String(value)
          }));
        }
      });
      return Promise.all(tasks).then(function(parts) {
        return { bodyType: 'multipart', multipart: parts };
      });
    }
    if (typeof Blob !== 'undefined' && body instanceof Blob) {
      return body.arrayBuffer().then(function(buf) {
        return { bodyType: 'base64', body: arrayBufferToBase64Chunks(buf).join('') };
      });
    }
    if (body instanceof ArrayBuffer) {
      return Promise.resolve({ bodyType: 'base64', body: arrayBufferToBase64Chunks(body).join('') });
    }
    if (ArrayBuffer.isView(body)) {
      var view = new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
      return Promise.resolve({ bodyType: 'base64', body: arrayBufferToBase64Chunks(view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength)).join('') });
    }
    return Promise.resolve({ bodyType: 'text', body: String(body) });
  }

  channel.onmessage = function(event) {
    var msg;
    try { msg = JSON.parse(event.data); } catch (_) { return; }
    if (!msg || !msg.id) return;
    var entry = pending.get(msg.id);
    if (!entry) return;
    pending.delete(msg.id);
    if (entry.cleanup) entry.cleanup();

    if (msg.type === 'fetch_response') {
      var status = typeof msg.status === 'number' ? msg.status : 200;
      var headers = new Headers(msg.headers || {});
      var noBody = status === 204 || status === 205 || status === 304;
      var responseBody = noBody
        ? null
        : msg.isBinary
          ? base64ToUint8Array(msg.bodyBase64 || '')
          : (typeof msg.bodyText === 'string' ? msg.bodyText : '');
      entry.resolve(new Response(responseBody, {
        status: status,
        statusText: typeof msg.statusText === 'string' ? msg.statusText : '',
        headers: headers
      }));
      return;
    }

    if (msg.type === 'fetch_error') {
      if (msg.code === 'ABORTED') {
        entry.reject(makeAbortError());
      } else {
        var err = new TypeError(msg.message || msg.code || 'Native fetch failed');
        err.code = msg.code || 'NETWORK_ERROR';
        entry.reject(err);
      }
      return;
    }

    if (msg.type === 'pong') {
      entry.resolve(msg);
      return;
    }

    if (msg.type === 'bridge_action_result') {
      if (msg.ok) entry.resolve(msg.result !== undefined ? msg.result : undefined);
      else {
        var bridgeErr = new Error(msg.error || 'BRIDGE_ACTION_FAILED');
        bridgeErr.code = msg.error || 'BRIDGE_ACTION_FAILED';
        if (typeof msg.message === 'string' && msg.message) bridgeErr.detail = msg.message;
        entry.reject(bridgeErr);
      }
    }
  };

  function postBridgeRequest(payload, signal) {
    var id = 'req_' + (nextSeq++) + '_' + Date.now();
    payload.id = id;
    return new Promise(function(resolve, reject) {
      if (signal && signal.aborted) {
        reject(makeAbortError());
        return;
      }
      var onAbort = null;
      var cleanup = function() {
        if (signal && onAbort) {
          signal.removeEventListener('abort', onAbort);
        }
      };
      if (signal) {
        onAbort = function() {
          if (pending.has(id)) {
            pending.delete(id);
            cleanup();
            try { channel.postMessage(JSON.stringify({ type: 'abort', id: id })); } catch (_) {}
            reject(makeAbortError());
          }
        };
        signal.addEventListener('abort', onAbort, { once: true });
      }
      pending.set(id, { resolve: resolve, reject: reject, cleanup: cleanup });
      try {
        channel.postMessage(JSON.stringify(payload));
      } catch (e) {
        pending.delete(id);
        cleanup();
        reject(e);
      }
    });
  }

  function nativeFetch(input, init) {
    var url = '';
    var method = 'GET';
    var headersObj = {};
    var body = undefined;
    var signal = init && init.signal ? init.signal : undefined;

    if (typeof Request !== 'undefined' && input instanceof Request) {
      url = input.url;
      method = input.method || 'GET';
      headersObj = normalizeHeaders(input.headers);
      if (!signal && input.signal) signal = input.signal;
    } else if (typeof URL !== 'undefined' && input instanceof URL) {
      url = input.href;
    } else {
      url = String(input);
    }

    if (init) {
      if (init.method) method = String(init.method);
      if (init.headers) {
        var overrideHeaders = normalizeHeaders(init.headers);
        var keys = Object.keys(overrideHeaders);
        for (var i = 0; i < keys.length; i++) {
          headersObj[keys[i]] = overrideHeaders[keys[i]];
        }
      }
      if (init.body !== undefined) body = init.body;
    }

    if (signal && signal.aborted) {
      return Promise.reject(makeAbortError());
    }

    return serializeBody(body).then(function(serialized) {
      var req = {
        type: 'fetch',
        url: url,
        method: method.toUpperCase(),
        headers: headersObj,
        bodyType: serialized.bodyType
      };
      if (serialized.body !== undefined) req.body = serialized.body;
      if (serialized.multipart !== undefined) req.multipart = serialized.multipart;
      return postBridgeRequest(req, signal);
    });
  }

  function callBridgeAction(action, payload) {
    return postBridgeRequest({ type: 'bridge_action', action: action, payload: payload || {} });
  }

  var capabilities = Object.freeze({
    nativeFetch: true,
    formDataUpload: true,
    abortSignal: true,
    etag: true,
    intervalsAppLinkHandoff: true,
    topSheetHandoff: true,
    overlayStateSync: true,
    channelNavigation: true,
    localRideBridge: true,
    shellContextEvents: true
  });

  var desktopBridge = Object.freeze({
    platform: 'android',
    authMode: 'M-Auth-B',
    bridgeVersion: ${NativeFetchProxyBridge.BRIDGE_VERSION},
    capabilities: capabilities,
    nativeFetch: nativeFetch,
    pingBridge: function() { return postBridgeRequest({ type: 'ping' }); },
    launchWorkout: function(payload) { return callBridgeAction('launchWorkout', payload); },
    openActivityReview: function(activityId) { return callBridgeAction('openActivityReview', { activityId: activityId }); },
    syncTheme: function(theme) { return callBridgeAction('syncTheme', { theme: theme }); },
    notifyDataChanged: function(kind) { return callBridgeAction('notifyDataChanged', { kind: kind }); },
    openTopSheet: function(tab) {
      var payload = (typeof tab === 'string') ? { tab: tab } : (tab || {});
      return callBridgeAction('openTopSheet', payload);
    },
    notifyOverlayState: function(payload) { return callBridgeAction('notifyOverlayState', payload || {}); },
    navigateChannel: function(payload) { return callBridgeAction('navigateChannel', payload || {}); },
    localRideAction: function(payload) { return callBridgeAction('localRideAction', payload || {}); },
    openExternal: function(url) { return callBridgeAction('openExternal', { url: url }); },
    requestReauth: function() { return callBridgeAction('requestReauth', {}); },
    requestLogout: function() { return callBridgeAction('requestLogout', {}); }
  });

  try {
    Object.defineProperty(window, 'cyclestopDesktop', {
      value: desktopBridge,
      writable: false,
      configurable: false,
      enumerable: true
    });
    Object.defineProperty(window, '__cyclekitNativeFetch', {
      value: nativeFetch,
      writable: false,
      configurable: false,
      enumerable: false
    });
  } catch (_) {}
})();
""".trimIndent()
}
