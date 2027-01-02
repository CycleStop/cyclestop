package cn.cyclestop.cyclekit.catalog

import cn.cyclestop.cyclekit.Distribution

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import cn.cyclestop.cyclekit.auth.AccountSessionState
import cn.cyclestop.cyclekit.auth.MobileOAuthClient
import cn.cyclestop.cyclekit.auth.OAuthErrorCode
import cn.cyclestop.cyclekit.auth.OAuthException
import cn.cyclestop.cyclekit.auth.SingleFlightTokenRefresher
import cn.cyclestop.cyclekit.auth.TokenRedactor
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.asRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.nio.charset.StandardCharsets
import java.util.UUID
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

enum class FitUploadStatus {
    QUEUED,
    UPLOADING,
    WAITING_NETWORK,
    UPLOADED,
    FAILED,
}

data class FitUploadTask(
    val id: String,
    val fitFilePath: String,
    val rideTitle: String,
    val status: FitUploadStatus,
    val attemptCount: Int = 0,
    val createdAtEpochMs: Long,
    val updatedAtEpochMs: Long,
    val nextRetryAtEpochMs: Long? = null,
    val lastError: String? = null,
    val remoteActivityId: String? = null,
    val ownerScope: String = AccountSessionState.DEFAULT_GUEST_OWNER_SCOPE,
)

sealed interface FitUploadOutcome {
    data class Uploaded(val remoteActivityId: String? = null) : FitUploadOutcome
    data class RetryableError(val reason: String) : FitUploadOutcome
    data class PermanentFailure(val reason: String) : FitUploadOutcome
}

fun interface FitUploadTransport {
    suspend fun upload(fitFile: File, rideTitle: String): FitUploadOutcome
}

interface NetworkConnectivityMonitor {
    fun start(onNetworkAvailable: () -> Unit)
    fun stop()
}

object NoOpNetworkConnectivityMonitor : NetworkConnectivityMonitor {
    override fun start(onNetworkAvailable: () -> Unit) = Unit
    override fun stop() = Unit
}

class AndroidNetworkConnectivityMonitor(
    context: Context,
) : NetworkConnectivityMonitor {
    private val connectivityManager =
        context.applicationContext.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
    private var callback: ConnectivityManager.NetworkCallback? = null

    override fun start(onNetworkAvailable: () -> Unit) {
        val cm = connectivityManager ?: return
        if (callback != null) return
        val cb = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                onNetworkAvailable()
            }
        }
        runCatching {
            cm.registerDefaultNetworkCallback(cb)
            callback = cb
        }
    }

    override fun stop() {
        val cm = connectivityManager ?: return
        val cb = callback ?: return
        runCatching { cm.unregisterNetworkCallback(cb) }
        callback = null
    }
}

/**
 * OkHttp multipart `.fit` upload transport with single-flight 401 token refresh retry (max 1 retry).
 */
class OkHttpFitUploadTransport(
    private val httpClient: OkHttpClient,
    private val tokenRefresher: SingleFlightTokenRefresher,
    private val session: (() -> Pair<String, Long>)? = null,
    private val dataRoot: File? = null,
    private val uploadUrl: String = ExplicitFitUploadQueue.DEFAULT_UPLOAD_URL,
    private val packSelectionProvider: (() -> cn.cyclestop.cyclekit.packs.PackTelemetryAnalytics.SelectionPayload?)? = null,
) : FitUploadTransport {

    override suspend fun upload(fitFile: File, rideTitle: String): FitUploadOutcome {
        val expected = session?.invoke()
        if (expected != null) {
            val scope = expected.first
            if (!scope.startsWith("user:") || !cn.cyclestop.cyclekit.auth.MobileAccountController.isValidOwnerScope(scope) ||
                fitFile.canonicalFile.parentFile != File(dataRoot, "users/${scope.substringAfter(':')}/activity-results").canonicalFile
            ) return FitUploadOutcome.PermanentFailure("账号与文件不匹配")
        }
        if (!fitFile.exists() || !fitFile.isFile || fitFile.length() <= 0L) {
            return FitUploadOutcome.PermanentFailure("本地 .fit 文件不存在或为空")
        }

        val initialToken = try {
            tokenRefresher.getValidAccessToken(forceRefresh = false)
        } catch (e: OAuthException) {
            return mapOAuthException(e, phase = "token_fetch")
        } catch (e: IOException) {
            return FitUploadOutcome.RetryableError(
                TokenRedactor.redactLogText("网络不可用，刷新登录令牌失败，等待联网重试: ${e.message ?: "IOException"}"),
            )
        }
        if (initialToken.isNullOrBlank()) {
            return FitUploadOutcome.PermanentFailure("未登录 CycleStop 账号，请先登录后再上传")
        }

        if (expected != session?.invoke()) return FitUploadOutcome.PermanentFailure("账号已切换")
        val firstAttempt = executeMultipartPost(fitFile, rideTitle, initialToken)
        if (firstAttempt !is RawUploadResult.Unauthorized) {
            return firstAttempt.toOutcome()
        }

        val refreshedToken = try {
            tokenRefresher.refreshAfterUnauthorized(initialToken)
        } catch (e: OAuthException) {
            return mapOAuthException(e, phase = "401_refresh")
        } catch (e: IOException) {
            return FitUploadOutcome.RetryableError(
                TokenRedactor.redactLogText("网络不可用，401 刷新登录令牌失败，等待联网重试: ${e.message ?: "IOException"}"),
            )
        }
        if (refreshedToken.isNullOrBlank()) {
            return FitUploadOutcome.PermanentFailure("登录会话已过期，请重新登录")
        }

        if (expected != session?.invoke()) return FitUploadOutcome.PermanentFailure("账号已切换")
        return executeMultipartPost(fitFile, rideTitle, refreshedToken).toOutcome()
    }

    private fun mapOAuthException(e: OAuthException, phase: String): FitUploadOutcome = when (e.code) {
        OAuthErrorCode.OAUTH_REFRESH_UNAVAILABLE -> FitUploadOutcome.RetryableError(
            TokenRedactor.redactLogText("网络不可用，刷新登录令牌失败，等待恢复后重试 ($phase: ${e.code.name})"),
        )
        OAuthErrorCode.OAUTH_SESSION_REVOKED,
        OAuthErrorCode.OAUTH_REDIRECT_REFUSED -> FitUploadOutcome.PermanentFailure(
            TokenRedactor.redactLogText("登录会话已过期，请重新登录 (${e.code.name})"),
        )
        else -> FitUploadOutcome.PermanentFailure(
            TokenRedactor.redactLogText("认证状态异常: ${e.code.name}"),
        )
    }

    private suspend fun executeMultipartPost(
        fitFile: File,
        rideTitle: String,
        accessToken: String,
    ): RawUploadResult = withContext(Dispatchers.IO) {
        val sanitizedTitle = sanitizeTitle(rideTitle)
        val clientActivityId = extractValidClientActivityId(fitFile)
        val packSelection = packSelectionProvider?.invoke()
        val multipartBody = buildMultipartBody(
            fitFile = fitFile,
            clientActivityId = clientActivityId,
            sanitizedTitle = sanitizedTitle,
            packSelection = packSelection,
        )

        val request = Request.Builder()
            .url(uploadUrl)
            .post(multipartBody)
            .header("Authorization", "Bearer $accessToken")
            .header("Accept", "application/json")
            .build()

        val response = try {
            httpClient.newCall(request).execute()
        } catch (e: IOException) {
            return@withContext RawUploadResult.Retryable(
                TokenRedactor.redactLogText("网络不可用，等待恢复后重试: ${e.message ?: "IOException"}"),
            )
        }

        response.use { res ->
            val rawBody = runCatching { res.body?.string().orEmpty() }.getOrDefault("")
            when {
                res.isSuccessful -> {
                    val activityId = runCatching {
                        val obj = JSONObject(rawBody)
                        obj.optString("activityId", "")
                            .ifBlank { obj.optString("id", "") }
                            .takeIf { it.isNotBlank() }
                    }.getOrNull()
                    RawUploadResult.Success(activityId)
                }
                res.code == 401 -> RawUploadResult.Unauthorized
                res.code in 500..599 || res.code == 429 || res.code == 408 -> {
                    RawUploadResult.Retryable("云端服务暂不可用 (HTTP ${res.code})")
                }
                res.code in 300..399 -> {
                    RawUploadResult.Permanent("拒绝上传重定向 (HTTP ${res.code})")
                }
                else -> {
                    val serverDetail = extractErrorDetail(rawBody)
                    val reason = if (serverDetail != null) {
                        "上传失败 (HTTP ${res.code}: $serverDetail)"
                    } else {
                        "上传失败 (HTTP ${res.code})"
                    }
                    RawUploadResult.Permanent(TokenRedactor.redactLogText(reason))
                }
            }
        }
    }

    private sealed interface RawUploadResult {
        data class Success(val activityId: String?) : RawUploadResult
        data object Unauthorized : RawUploadResult
        data class Retryable(val reason: String) : RawUploadResult
        data class Permanent(val reason: String) : RawUploadResult

        fun toOutcome(): FitUploadOutcome = when (this) {
            is Success -> FitUploadOutcome.Uploaded(activityId)
            Unauthorized -> FitUploadOutcome.PermanentFailure("认证失败 (HTTP 401)")
            is Retryable -> FitUploadOutcome.RetryableError(reason)
            is Permanent -> FitUploadOutcome.PermanentFailure(reason)
        }
    }

    companion object {
        private val FIT_MEDIA_TYPE = "application/octet-stream".toMediaType()
        private const val SANITIZED_WIRE_FILENAME = "activity.fit"
        private const val UPLOAD_SOURCE_CYCLEKIT = Distribution.SOURCE
        private const val MAX_TITLE_LENGTH = 120
        private val UUID_REGEX = Regex(
            "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"
        )
        private val CONTROL_CHARS_REGEX = Regex("[\\u0000-\\u001F\\u007F]")

        internal fun sanitizeTitle(raw: String): String? {
            val cleaned = CONTROL_CHARS_REGEX.replace(raw, " ").trim()
            if (cleaned.isEmpty()) return null
            return cleaned.take(MAX_TITLE_LENGTH)
        }

        internal fun extractValidClientActivityId(fitFile: File): String? {
            val stem = fitFile.nameWithoutExtension.trim()
            return stem.takeIf { UUID_REGEX.matches(it) }
        }

        /**
         * Builds strict whitelisted multipart/form-data body including optional zero-PII normalized
         * `ui_skin_id` and `cockpit_hud_id` fields aligned with `/platform/api/v1/main/activity-fit-uploads`.
         */
        internal fun buildMultipartBody(
            fitFile: File,
            clientActivityId: String?,
            sanitizedTitle: String?,
            packSelection: cn.cyclestop.cyclekit.packs.PackTelemetryAnalytics.SelectionPayload? = null,
        ): MultipartBody {
            val bodyBuilder = MultipartBody.Builder()
                .setType(MultipartBody.FORM)
                .addFormDataPart(
                    name = "file",
                    filename = SANITIZED_WIRE_FILENAME,
                    body = fitFile.asRequestBody(FIT_MEDIA_TYPE),
                )
                .addFormDataPart("uploadSource", UPLOAD_SOURCE_CYCLEKIT)
            if (clientActivityId != null) {
                bodyBuilder.addFormDataPart("clientActivityId", clientActivityId)
            }
            if (sanitizedTitle != null) {
                bodyBuilder.addFormDataPart("title", sanitizedTitle)
            }
            if (packSelection != null) {
                val safeSkin = cn.cyclestop.cyclekit.packs.PackTelemetryAnalytics.normalizeUiSkinId(packSelection.uiSkinId)
                val safeHud = cn.cyclestop.cyclekit.packs.PackTelemetryAnalytics.normalizeCockpitHudId(packSelection.cockpitHudId)
                bodyBuilder.addFormDataPart("ui_skin_id", safeSkin)
                bodyBuilder.addFormDataPart("cockpit_hud_id", safeHud)
            }
            return bodyBuilder.build()
        }

        internal fun extractErrorDetail(rawBody: String): String? {
            if (rawBody.isBlank()) return null
            return runCatching {
                val obj = JSONObject(rawBody)
                val errObj = obj.optJSONObject("error")
                val code = errObj?.optString("code")?.takeIf { it.isNotBlank() && it != "null" }
                    ?: obj.optString("code").takeIf { it.isNotBlank() && it != "null" }
                val msg = errObj?.optString("message")?.takeIf { it.isNotBlank() && it != "null" }
                    ?: obj.optString("message").takeIf { it.isNotBlank() && it != "null" }
                when {
                    code != null && msg != null && code != msg -> "$code ($msg)"
                    code != null -> code
                    msg != null -> msg
                    else -> null
                }?.take(120)
            }.getOrNull()
        }
    }
}

/**
 * Explicit-only `.fit` upload queue with atomic JSON persistence and weak-network retry.
 *
 * STRICT PRIVACY / PRODUCT INVARIANT:
 * - NEVER silently auto-enqueues or auto-uploads `.fit` files.
 * - Only tasks explicitly submitted via `enqueueExplicitUpload(fitFilePath, rideTitle)`
 *   enter the queue and are eligible for weak-network exponential-backoff retries.
 */
class ExplicitFitUploadQueue(
    private val queueFile: File,
    private val transport: FitUploadTransport,
    private val connectivityMonitor: NetworkConnectivityMonitor = NoOpNetworkConnectivityMonitor,
    dispatcher: CoroutineDispatcher = Dispatchers.IO,
    private val clockMs: () -> Long = System::currentTimeMillis,
    private val backoffDelaysMs: List<Long> = BACKOFF_DELAYS_MS,
    initialOwnerScope: String = AccountSessionState.DEFAULT_GUEST_OWNER_SCOPE,
    persistenceDispatcher: CoroutineDispatcher? = null,
) {
    private val ownedPersistenceExecutor: ExecutorService? =
        if (persistenceDispatcher == null && dispatcher !== Dispatchers.Unconfined) {
            Executors.newSingleThreadExecutor { runnable ->
                Thread(runnable, "cyclekit-upload-queue-io").apply { isDaemon = true }
            }
        } else {
            null
        }
    private val ioPersistenceDispatcher: CoroutineDispatcher =
        persistenceDispatcher
            ?: ownedPersistenceExecutor?.asCoroutineDispatcher()
            ?: dispatcher

    private val scope = CoroutineScope(SupervisorJob() + dispatcher)
    private val persistenceScope = CoroutineScope(SupervisorJob() + ioPersistenceDispatcher)
    private val stateMutex = Mutex()
    private val tasksByPath = LinkedHashMap<String, FitUploadTask>()
    private val _tasks = MutableStateFlow<Map<String, FitUploadTask>>(emptyMap())
    val tasks: StateFlow<Map<String, FitUploadTask>> = _tasks.asStateFlow()

    @Volatile
    private var activeOwnerScope: String = normalizeOwnerScope(initialOwnerScope)
    @Volatile
    private var pausedForAccountSwitch: Boolean = false
    private var retryTimerJob: Job? = null
    @Volatile
    private var closed = false
    private val initLoadJob: Job

    init {
        initLoadJob = persistenceScope.launch {
            loadPersistedQueue()
        }
        connectivityMonitor.start {
            if (!closed && !pausedForAccountSwitch) {
                processQueueNow(ignoreBackoff = true)
            }
        }
    }

    /**
     * Switches the active account scope for upload draining. Only tasks whose persisted
     * `ownerScope == activeOwnerScope` will ever be uploaded, preventing cross-account `.fit` leakage.
     */
    fun setActiveOwnerScope(scope: String) {
        val normalized = normalizeOwnerScope(scope)
        activeOwnerScope = normalized
        pausedForAccountSwitch = false
        retryTimerJob?.cancel()
        val hasPendingForScope = synchronized(tasksByPath) {
            tasksByPath.values.any {
                it.ownerScope == normalized &&
                    (it.status == FitUploadStatus.QUEUED || it.status == FitUploadStatus.WAITING_NETWORK)
            }
        }
        if (hasPendingForScope) {
            processQueueNow()
        }
    }

    /**
     * Pauses upload draining and cancels retry timers while an account logout or switch is in progress.
     */
    fun pauseForAccountSwitch() {
        pausedForAccountSwitch = true
        retryTimerJob?.cancel()
        retryTimerJob = null
    }

    /**
     * Explicitly enqueues a `.fit` file for upload upon user action.
     * This is the ONLY entry point that adds work to the upload queue.
     */
    fun enqueueExplicitUpload(
        fitFilePath: String,
        rideTitle: String,
        ownerScope: String = activeOwnerScope,
    ): FitUploadTask {
        val now = clockMs()
        val normalizedScope = normalizeOwnerScope(ownerScope)
        val task = synchronized(tasksByPath) {
            val existing = tasksByPath[fitFilePath]
            if (
                existing != null &&
                existing.ownerScope == normalizedScope &&
                (existing.status == FitUploadStatus.QUEUED || existing.status == FitUploadStatus.UPLOADING)
            ) {
                return@synchronized existing
            }
            val created = FitUploadTask(
                id = existing?.id ?: UUID.randomUUID().toString(),
                fitFilePath = fitFilePath,
                rideTitle = rideTitle.ifBlank { File(fitFilePath).nameWithoutExtension },
                status = FitUploadStatus.QUEUED,
                attemptCount = 0,
                createdAtEpochMs = existing?.createdAtEpochMs ?: now,
                updatedAtEpochMs = now,
                nextRetryAtEpochMs = null,
                lastError = null,
                remoteActivityId = null,
                ownerScope = normalizedScope,
            )
            tasksByPath[fitFilePath] = created
            persistAndEmitLocked()
            created
        }
        if (!pausedForAccountSwitch && normalizedScope == activeOwnerScope) {
            processQueueNow()
        }
        return task
    }

    fun retryTask(fitFilePath: String) {
        val shouldProcess = synchronized(tasksByPath) {
            val existing = tasksByPath[fitFilePath] ?: return@synchronized false
            if (existing.status == FitUploadStatus.UPLOADED || existing.status == FitUploadStatus.UPLOADING) {
                return@synchronized false
            }
            tasksByPath[fitFilePath] = existing.copy(
                status = FitUploadStatus.QUEUED,
                updatedAtEpochMs = clockMs(),
                nextRetryAtEpochMs = null,
                lastError = null,
            )
            persistAndEmitLocked()
            existing.ownerScope == activeOwnerScope && !pausedForAccountSwitch
        }
        if (shouldProcess) {
            processQueueNow()
        }
    }

    fun removeTask(fitFilePath: String) {
        synchronized(tasksByPath) {
            val keys = matchingTaskKeysLocked(fitFilePath)
            var removed = false
            for (key in keys) {
                if (tasksByPath.remove(key) != null) removed = true
            }
            if (removed) {
                persistAndEmitLocked()
            }
        }
    }

    /**
     * Returns true when a task for [fitFilePath] (matched by raw or canonical path)
     * is currently `QUEUED` or `UPLOADING`.
     */
    fun isUploadInProgress(fitFilePath: String): Boolean = synchronized(tasksByPath) {
        matchingTaskKeysLocked(fitFilePath).any { key ->
            val st = tasksByPath[key]?.status
            st == FitUploadStatus.UPLOADING || st == FitUploadStatus.QUEUED
        }
    }

    /**
     * Atomically checks that [fitFilePath] is not currently uploading/queued and removes
     * any tracked upload task for that file. Returns `false` if an upload is in progress.
     */
    fun removeTaskIfNotUploading(fitFilePath: String): Boolean = synchronized(tasksByPath) {
        val keys = matchingTaskKeysLocked(fitFilePath)
        val inProgress = keys.any { key ->
            val st = tasksByPath[key]?.status
            st == FitUploadStatus.UPLOADING || st == FitUploadStatus.QUEUED
        }
        if (inProgress) return@synchronized false
        var removed = false
        for (key in keys) {
            if (tasksByPath.remove(key) != null) removed = true
        }
        if (removed) {
            persistAndEmitLocked()
        }
        true
    }

    private fun matchingTaskKeysLocked(fitFilePath: String): List<String> {
        val targetCanonical = runCatching { File(fitFilePath).canonicalPath }.getOrNull()
        return tasksByPath.keys.filter { key ->
            key == fitFilePath ||
                (targetCanonical != null && runCatching { File(key).canonicalPath }.getOrNull() == targetCanonical)
        }
    }

    /**
     * Triggers processing of explicitly enqueued tasks that belong to `activeOwnerScope`
     * and are `QUEUED` or due for retry.
     */
    fun processQueueNow(ignoreBackoff: Boolean = false) {
        if (closed || pausedForAccountSwitch) return
        scope.launch {
            drainPendingTasks(ignoreBackoff = ignoreBackoff)
        }
    }

    /**
     * Suspend helper primarily useful for deterministic unit testing and explicit draining.
     */
    suspend fun drainPendingTasks(ignoreBackoff: Boolean = false) {
        if (closed || pausedForAccountSwitch) return
        initLoadJob.join()
        stateMutex.withLock {
            val attemptedInThisDrain = HashSet<String>()
            while (!closed && !pausedForAccountSwitch) {
                val currentScope = activeOwnerScope
                val now = clockMs()
                val nextTask = synchronized(tasksByPath) {
                    tasksByPath.values.firstOrNull { task ->
                        task.ownerScope == currentScope &&
                            task.fitFilePath !in attemptedInThisDrain &&
                            isEligibleForDrain(task, now = now, ignoreBackoff = ignoreBackoff)
                    }
                } ?: break

                attemptedInThisDrain.add(nextTask.fitFilePath)
                val uploading = nextTask.copy(
                    status = FitUploadStatus.UPLOADING,
                    updatedAtEpochMs = now,
                    nextRetryAtEpochMs = null,
                )
                val claimed = synchronized(tasksByPath) {
                    if (tasksByPath[nextTask.fitFilePath] != nextTask || pausedForAccountSwitch ||
                        activeOwnerScope != currentScope) return@synchronized false
                    tasksByPath[nextTask.fitFilePath] = uploading
                    persistAndEmitLocked()
                    true
                }
                if (!claimed) continue

                val outcome = try {
                    transport.upload(File(uploading.fitFilePath), uploading.rideTitle)
                } catch (e: IOException) {
                    FitUploadOutcome.RetryableError(
                        TokenRedactor.redactLogText(e.message ?: "Network error"),
                    )
                } catch (e: Exception) {
                    FitUploadOutcome.PermanentFailure(
                        TokenRedactor.redactLogText(e.message ?: e.javaClass.simpleName),
                    )
                }

                val finishedNow = clockMs()
                synchronized(tasksByPath) {
                    val current = tasksByPath[uploading.fitFilePath] ?: return@synchronized
                    if (current != uploading) return@synchronized
                    if (currentScope != activeOwnerScope || pausedForAccountSwitch) {
                        tasksByPath[uploading.fitFilePath] = current.copy(
                            status = FitUploadStatus.FAILED, lastError = "账号已切换，请确认后重试")
                        persistAndEmitLocked()
                        return@synchronized
                    }
                    val updated = when (outcome) {
                        is FitUploadOutcome.Uploaded -> current.copy(
                            status = FitUploadStatus.UPLOADED,
                            attemptCount = current.attemptCount + 1,
                            updatedAtEpochMs = finishedNow,
                            nextRetryAtEpochMs = null,
                            lastError = null,
                            remoteActivityId = outcome.remoteActivityId,
                        )
                        is FitUploadOutcome.RetryableError -> {
                            val nextAttempt = current.attemptCount + 1
                            val delayMs = backoffDelayForAttempt(nextAttempt)
                            current.copy(
                                status = FitUploadStatus.WAITING_NETWORK,
                                attemptCount = nextAttempt,
                                updatedAtEpochMs = finishedNow,
                                nextRetryAtEpochMs = finishedNow + delayMs,
                                lastError = outcome.reason,
                            )
                        }
                        is FitUploadOutcome.PermanentFailure -> current.copy(
                            status = FitUploadStatus.FAILED,
                            attemptCount = current.attemptCount + 1,
                            updatedAtEpochMs = finishedNow,
                            nextRetryAtEpochMs = null,
                            lastError = outcome.reason,
                        )
                    }
                    tasksByPath[uploading.fitFilePath] = updated
                    persistAndEmitLocked()
                }
            }

            if (!closed && !pausedForAccountSwitch) {
                val currentScope = activeOwnerScope
                val now = clockMs()
                val earliestNextRetryMs = synchronized(tasksByPath) {
                    tasksByPath.values
                        .filter { it.ownerScope == currentScope && it.status == FitUploadStatus.WAITING_NETWORK }
                        .mapNotNull { it.nextRetryAtEpochMs }
                        .minOrNull()
                }
                if (earliestNextRetryMs != null) {
                    val delayMs = (earliestNextRetryMs - now).coerceAtLeast(1L)
                    scheduleRetryTimer(delayMs)
                }
            }
        }
    }

    /**
     * Suspends until all previously scheduled disk persistence operations on the dedicated
     * single-thread I/O dispatcher have completed.
     */
    suspend fun awaitPersistenceIdle() {
        val marker = CompletableDeferred<Unit>()
        persistenceScope.launch {
            marker.complete(Unit)
        }
        marker.await()
    }

    fun close() {
        closed = true
        connectivityMonitor.stop()
        retryTimerJob?.cancel()
        scope.cancel()
        persistenceScope.cancel()
        ownedPersistenceExecutor?.shutdown()
    }

    private fun isEligibleForDrain(
        task: FitUploadTask,
        now: Long,
        ignoreBackoff: Boolean,
    ): Boolean = when (task.status) {
        FitUploadStatus.QUEUED -> true
        FitUploadStatus.WAITING_NETWORK ->
            ignoreBackoff || task.nextRetryAtEpochMs == null || task.nextRetryAtEpochMs <= now
        else -> false
    }

    private fun normalizeOwnerScope(scope: String): String =
        scope.trim().ifEmpty { AccountSessionState.DEFAULT_GUEST_OWNER_SCOPE }

    private fun backoffDelayForAttempt(attemptNumber: Int): Long {
        if (backoffDelaysMs.isEmpty()) return 2_000L
        val idx = (attemptNumber - 1).coerceIn(0, backoffDelaysMs.lastIndex)
        return backoffDelaysMs[idx]
    }

    private fun scheduleRetryTimer(delayMs: Long) {
        if (closed || pausedForAccountSwitch) return
        retryTimerJob?.cancel()
        retryTimerJob = scope.launch {
            delay(delayMs)
            if (!closed && !pausedForAccountSwitch) {
                drainPendingTasks()
            }
        }
    }

    private fun loadPersistedQueue() {
        if (!queueFile.exists() || !queueFile.isFile) return
        val raw = runCatching { queueFile.readText(StandardCharsets.UTF_8) }.getOrNull() ?: return
        runCatching {
            val doc = JSONObject(raw)
            val arr = doc.optJSONArray("tasks") ?: return@runCatching
            synchronized(tasksByPath) {
                for (i in 0 until arr.length()) {
                    val obj = arr.optJSONObject(i) ?: continue
                    val id = obj.optString("id", "").trim()
                    val fitFilePath = obj.optString("fitFilePath", "").trim()
                    val rideTitle = obj.optString("rideTitle", "").trim()
                    val statusName = obj.optString("status", "").trim()
                    if (id.isEmpty() || fitFilePath.isEmpty()) continue
                    if (tasksByPath.containsKey(fitFilePath)) continue
                    val parsedStatus = runCatching { FitUploadStatus.valueOf(statusName) }
                        .getOrDefault(FitUploadStatus.QUEUED)
                    // Recover interrupted UPLOADING tasks back to QUEUED
                    val recoveredStatus = if (parsedStatus == FitUploadStatus.UPLOADING) {
                        FitUploadStatus.QUEUED
                    } else {
                        parsedStatus
                    }
                    val ownerScope = obj.optString("ownerScope", "").trim()
                        .ifEmpty { AccountSessionState.DEFAULT_GUEST_OWNER_SCOPE }
                    tasksByPath[fitFilePath] = FitUploadTask(
                        id = id,
                        fitFilePath = fitFilePath,
                        rideTitle = rideTitle,
                        status = recoveredStatus,
                        attemptCount = obj.optInt("attemptCount", 0),
                        createdAtEpochMs = obj.optLong("createdAtEpochMs", 0L),
                        updatedAtEpochMs = obj.optLong("updatedAtEpochMs", 0L),
                        nextRetryAtEpochMs = obj.optLong("nextRetryAtEpochMs", -1L).takeIf { it > 0L },
                        lastError = obj.optString("lastError", "").takeIf { it.isNotBlank() },
                        remoteActivityId = obj.optString("remoteActivityId", "").takeIf { it.isNotBlank() },
                        ownerScope = ownerScope,
                    )
                }
                _tasks.value = LinkedHashMap(tasksByPath)
            }
        }
    }

    private fun persistAndEmitLocked() {
        val snapshot = LinkedHashMap(tasksByPath)
        _tasks.value = snapshot
        val tasksSnapshot = snapshot.values.toList()
        persistenceScope.launch {
            runCatching { writeQueueAtomically(tasksSnapshot) }
        }
    }

    private fun writeQueueAtomically(tasks: List<FitUploadTask>) {
        val parent = queueFile.parentFile
        if (parent != null && !parent.exists()) {
            parent.mkdirs()
        }
        val arr = JSONArray()
        for (task in tasks) {
            arr.put(
                JSONObject().apply {
                    put("id", task.id)
                    put("fitFilePath", task.fitFilePath)
                    put("rideTitle", task.rideTitle)
                    put("status", task.status.name)
                    put("attemptCount", task.attemptCount)
                    put("createdAtEpochMs", task.createdAtEpochMs)
                    put("updatedAtEpochMs", task.updatedAtEpochMs)
                    put("ownerScope", task.ownerScope)
                    if (task.nextRetryAtEpochMs != null) {
                        put("nextRetryAtEpochMs", task.nextRetryAtEpochMs)
                    }
                    if (task.lastError != null) {
                        put("lastError", task.lastError)
                    }
                    if (task.remoteActivityId != null) {
                        put("remoteActivityId", task.remoteActivityId)
                    }
                },
            )
        }
        val doc = JSONObject().apply {
            put("version", QUEUE_SCHEMA_VERSION)
            put("updatedAtEpochMs", clockMs())
            put("tasks", arr)
        }
        val bytes = doc.toString(2).toByteArray(StandardCharsets.UTF_8)
        val tmpFile = File(queueFile.parentFile, "${queueFile.name}.tmp")
        FileOutputStream(tmpFile).use { fos ->
            fos.write(bytes)
            fos.flush()
            fos.fd.sync()
        }
        if (!tmpFile.renameTo(queueFile)) {
            FileOutputStream(queueFile).use { fos ->
                fos.write(bytes)
                fos.flush()
                fos.fd.sync()
            }
            tmpFile.delete()
        }
    }

    companion object {
        const val QUEUE_SCHEMA_VERSION = 1
        const val QUEUE_RELATIVE_PATH = "${Distribution.DATA}/upload-queue.json"
        val DEFAULT_UPLOAD_URL = "${Distribution.API}/platform/api/v1/main/activity-fit-uploads"
        val BACKOFF_DELAYS_MS: List<Long> = listOf(2_000L, 5_000L, 15_000L, 60_000L)

        fun defaultUploadHttpClient(): OkHttpClient = MobileOAuthClient.defaultNoRedirectHttpClient()
            .newBuilder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .writeTimeout(60, TimeUnit.SECONDS)
            .readTimeout(90, TimeUnit.SECONDS)
            .build()

        fun create(
            context: Context,
            tokenRefresher: SingleFlightTokenRefresher,
            httpClient: OkHttpClient = defaultUploadHttpClient(),
            session: () -> Pair<String, Long>,
            packSelectionProvider: (() -> cn.cyclestop.cyclekit.packs.PackTelemetryAnalytics.SelectionPayload?)? = null,
        ): ExplicitFitUploadQueue {
            val appContext = context.applicationContext
            val queueFile = File(appContext.filesDir, QUEUE_RELATIVE_PATH)
            val transport = OkHttpFitUploadTransport(
                httpClient = httpClient,
                tokenRefresher = tokenRefresher,
                uploadUrl = DEFAULT_UPLOAD_URL,
                session = session,
                dataRoot = File(appContext.filesDir, Distribution.DATA),
                packSelectionProvider = packSelectionProvider,
            )
            return ExplicitFitUploadQueue(
                queueFile = queueFile,
                transport = transport,
                connectivityMonitor = AndroidNetworkConnectivityMonitor(appContext),
            )
        }
    }
}
