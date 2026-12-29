package cn.cyclestop.cyclekit.auth

import android.app.Activity
import android.content.Context
import android.net.Uri
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import org.json.JSONObject
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.util.Base64
import java.util.concurrent.atomic.AtomicLong

/**
 * UI-facing account session state for CycleStop Android.
 *
 * Unauthenticated guest state (`isAuthenticated = false`, `ownerScope = "guest"`)
 * supports 100% offline riding and local `.fit` saving without any network dependency.
 */
data class AccountSessionState(
    val isAuthenticated: Boolean = false,
    val displayName: String = DEFAULT_GUEST_DISPLAY_NAME,
    val ownerScope: String = DEFAULT_GUEST_OWNER_SCOPE,
    val tokenMaskedPreview: String? = null,
    val isBusy: Boolean = false,
    val lastError: String? = null,
    val userId: String? = null,
    val username: String? = null,
    val userVersion: Long? = null,
    val profileLoaded: Boolean = false,
    val cloudFtpWatts: Int? = null,
    val cloudWeightKg: Double? = null,
    val athleteFtpOutOfRange: Boolean = false,
    val athleteProfileLoaded: Boolean = false,
    val athleteProfileSource: AthleteProfileSource? = null,
    val athleteProfileStale: Boolean = false,
    val athleteUpdatedAt: String? = null,
) {
    companion object {
        const val DEFAULT_GUEST_DISPLAY_NAME = "离线游客"
        const val DEFAULT_GUEST_OWNER_SCOPE = "guest"
        const val DEFAULT_AUTHENTICATED_DISPLAY_NAME = "CycleStop 骑手"
    }
}

/**
 * Formal OAuth 2.1 PKCE account controller wrapping `MobileOAuthClient`,
 * `SingleFlightTokenRefresher`, `AccountProfileClient`, `AccountProfileHintStore`, and `TokenVault`.
 */
class MobileAccountController(
    private val vault: TokenVault,
    private val oauthClient: MobileOAuthClient,
    val tokenRefresher: SingleFlightTokenRefresher,
    private val browserLauncher: (Activity, String) -> BrowserAuthLauncher.LaunchResult = { activity, url ->
        BrowserAuthLauncher.launch(activity, url)
    },
    private val profileClient: AccountProfileClient? = null,
    private val profileHintStore: AccountProfileHintStore = InMemoryAccountProfileHintStore(),
    private val clockMs: () -> Long = System::currentTimeMillis,
) {
    private data class ScopedProfile(
        val ownerScope: String,
        val profile: AccountProfileInfo,
    )

    private data class ScopedAthleteProfile(
        val ownerScope: String,
        val athlete: AthleteProfileInfo,
        val stale: Boolean = false,
    )

    private data class InFlightProfileRefresh(
        val generation: Long,
        val ownerScope: String,
        val deferred: CompletableDeferred<Result<AccountSessionState>?>,
    )

    val generation: Long get() = sessionGeneration.get()

    private val stateCommitLock = Any()
    private val sessionGeneration = AtomicLong(0L)
    private val profileRefreshMutex = Mutex()
    private var inFlightProfileRefresh: InFlightProfileRefresh? = null
    private val athleteRefreshMutex = Mutex()
    private var inFlightAthleteRefresh: InFlightProfileRefresh? = null

    @Volatile
    private var loadedProfile: ScopedProfile? = null

    @Volatile
    private var loadedAthleteProfile: ScopedAthleteProfile? = null

    private val _state = MutableStateFlow(buildStateFromRecord(readVaultSafe()))
    val state: StateFlow<AccountSessionState> = _state.asStateFlow()

    /**
     * Re-reads the encrypted vault and reconciles `state` (safe for offline startup).
     */
    fun syncFromVault(): AccountSessionState = synchronized(stateCommitLock) {
        val record = readVaultSafe()
        if (record == null) {
            clearProfileStateAndBumpGeneration()
            val guest = buildStateFromRecord(null)
            _state.value = guest
            return guest
        }
        val currentScope = deriveOwnerScope(record)
        if (loadedProfile?.ownerScope != currentScope) {
            loadedProfile = null
        }
        if (loadedAthleteProfile?.ownerScope != currentScope) {
            loadedAthleteProfile = null
        }
        val next = buildStateFromRecord(record)
        _state.value = next
        next
    }

    /**
     * Starts an OAuth 2.1 PKCE login flow via Chrome Custom Tabs (or system browser fallback).
     */
    fun cancelLogin() {
        oauthClient.cancelPendingLogin()
        _state.value = _state.value.copy(isBusy = false)
    }

    fun hasPendingLogin() = oauthClient.getCurrentPendingRequest() != null

    fun startLogin(
        activity: Activity,
        useFallbackRedirect: Boolean = false,
    ): BrowserAuthLauncher.LaunchResult {
        val pending = oauthClient.beginLogin(useFallbackRedirect = useFallbackRedirect)
        val result = browserLauncher(activity, pending.authorizeUrl)
        if (result is BrowserAuthLauncher.LaunchResult.Failed) {
            oauthClient.cancelPendingLogin()
            _state.value = _state.value.copy(
                isBusy = false,
                lastError = TokenRedactor.redactLogText(result.reason),
            )
        } else {
            _state.value = _state.value.copy(
                isBusy = true,
                lastError = null,
            )
        }
        return result
    }

    /**
     * Completes an incoming App Link or custom-scheme OAuth callback `Uri`.
     */
    suspend fun handleCallbackUri(uri: Uri): Result<AccountSessionState> =
        handleCallbackUri(uri.toString())

    /**
     * Pure-string overload for deterministic JVM unit testing and intent string routing.
     */
    suspend fun handleCallbackUri(uriString: String): Result<AccountSessionState> {
        if (oauthClient.getCurrentPendingRequest() == null || (cn.cyclestop.cyclekit.BuildConfig.IS_DEMO_PACK_MODE && state.value.isAuthenticated)) {
            return Result.failure(OAuthException(OAuthErrorCode.OAUTH_NO_PENDING_LOGIN))
        }
        _state.value = _state.value.copy(isBusy = true, lastError = null)
        // Bump generation and clear previous account hint BEFORE writing the new vault so any
        // in-flight refresh/update from a prior session is invalidated and cannot bleed across accounts.
        val loginGeneration = clearProfileStateAndBumpGeneration()
        return try {
            val record = oauthClient.handleCallbackUri(uriString)
            val currentRecord = readVaultSafe()
            if (currentRecord == null || sessionGeneration.get() != loginGeneration) {
                if (currentRecord == null) {
                    clearProfileStateAndBumpGeneration()
                    _state.value = buildStateFromRecord(null)
                }
                return Result.failure(
                    AccountProfileException("UNAUTHENTICATED", "登录过程中会话已退出或切换"),
                )
            }
            val expectedScope = deriveOwnerScope(currentRecord)
            if (deriveOwnerScope(record) != expectedScope) {
                return Result.failure(
                    AccountProfileException("SESSION_CHANGED", "登录过程中账号已切换"),
                )
            }

            val authenticatedBase = buildStateFromRecord(currentRecord)
            _state.value = authenticatedBase

            if (profileClient != null) {
                val synced = refreshProfile()
                val postSyncRecord = readVaultSafe()
                if (postSyncRecord == null || sessionGeneration.get() != loginGeneration) {
                    if (postSyncRecord == null) {
                        clearProfileStateAndBumpGeneration()
                        _state.value = buildStateFromRecord(null)
                    }
                    return Result.failure(
                        AccountProfileException("UNAUTHENTICATED", "登录过程中会话已退出或切换"),
                    )
                }
                if (synced.isSuccess) {
                    return synced
                }
                // Profile sync failure (e.g., transient 503/offline) MUST NOT block an already-succeeded
                // OAuth login as long as the same session is still present in the vault.
                val fallbackState = buildStateFromRecord(postSyncRecord)
                _state.value = fallbackState
                return Result.success(fallbackState)
            }
            Result.success(authenticatedBase)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            val latest = readVaultSafe()
            if (latest == null) {
                clearProfileStateAndBumpGeneration()
            }
            val message = TokenRedactor.redactLogText(e.message ?: "OAuth 登录回调处理失败")
            val current = buildStateFromRecord(latest).copy(
                isBusy = false,
                lastError = message,
            )
            _state.value = current
            Result.failure(e)
        }
    }

    /**
     * Fetches the live account profile via `POST /platform/api/v1/session/bootstrap`,
     * updates `_state`, and persists the non-secret `AccountProfileHint` for offline cold starts.
     *
     * Protected by single-flight coalescing per `(sessionGeneration, ownerScope)` and generation
     * fencing so concurrent callers share one network call and stale responses after logout/switch
     * are discarded.
     */
    suspend fun refreshProfile(): Result<AccountSessionState> {
        while (true) {
            var followerDeferred: CompletableDeferred<Result<AccountSessionState>?>? = null
            var leaderFlight: InFlightProfileRefresh? = null
            var activeClient: AccountProfileClient? = null

            profileRefreshMutex.withLock {
                val record = readVaultSafe()
                if (record == null) {
                    clearProfileStateAndBumpGeneration()
                    val guest = buildStateFromRecord(null)
                    _state.value = guest
                    return Result.success(guest)
                }
                val client = profileClient
                if (client == null) {
                    val current = buildStateFromRecord(record)
                    _state.value = current
                    return Result.success(current)
                }
                val expectedGen = sessionGeneration.get()
                val expectedScope = deriveOwnerScope(record)
                val existing = inFlightProfileRefresh
                if (existing != null &&
                    existing.generation == expectedGen &&
                    existing.ownerScope == expectedScope
                ) {
                    followerDeferred = existing.deferred
                } else {
                    val created = InFlightProfileRefresh(
                        generation = expectedGen,
                        ownerScope = expectedScope,
                        deferred = CompletableDeferred(),
                    )
                    inFlightProfileRefresh = created
                    leaderFlight = created
                    activeClient = client
                }
            }

            if (followerDeferred != null) {
                val sharedResult = followerDeferred!!.await()
                if (sharedResult != null) {
                    return sharedResult
                }
                // Leader was cancelled mid-flight; loop to re-check state or become the new leader.
                continue
            }

            val flight = checkNotNull(leaderFlight)
            val client = checkNotNull(activeClient)
            var outcome: Result<AccountSessionState>? = null
            try {
                val result = client.fetchSessionBootstrap()
                outcome = result.fold(
                    onSuccess = { profile ->
                        synchronized(stateCommitLock) {
                            val latestRecord = readVaultSafe()
                            if (latestRecord == null) {
                                clearProfileStateAndBumpGeneration()
                                _state.value = buildStateFromRecord(null)
                                Result.failure(
                                    AccountProfileException("UNAUTHENTICATED", "当前会话已退出"),
                                )
                            } else if (sessionGeneration.get() != flight.generation ||
                                deriveOwnerScope(latestRecord) != flight.ownerScope ||
                                (latestRecord.issuer == CommunityOAuthConfig.ISSUER && latestRecord.userSubject != profile.userId)
                            ) {
                                // Session logged out or switched while bootstrap was in flight: discard stale response.
                                Result.failure(
                                    AccountProfileException("SESSION_CHANGED", "账号会话已切换，已丢弃过期资料响应"),
                                )
                            } else {
                                val scoped = ScopedProfile(flight.ownerScope, profile)
                                loadedProfile = scoped
                                writeMergedProfileHintLocked(
                                    ownerScope = flight.ownerScope,
                                    identity = profile,
                                    athlete = loadedAthleteProfile?.takeIf { it.ownerScope == flight.ownerScope }?.athlete,
                                    updateAthlete = false,
                                )
                                val updated = buildStateFromRecord(latestRecord, liveProfile = scoped)
                                _state.value = updated
                                Result.success(updated)
                            }
                        }
                    },
                    onFailure = { error ->
                        if (error is CancellationException) throw error
                        synchronized(stateCommitLock) {
                            val latestRecord = readVaultSafe()
                            if (latestRecord == null) {
                                clearProfileStateAndBumpGeneration()
                                _state.value = buildStateFromRecord(null)
                            }
                        }
                        Result.failure(error)
                    },
                )
                return outcome
            } catch (e: CancellationException) {
                throw e
            } finally {
                withContext(NonCancellable) {
                    profileRefreshMutex.withLock {
                        if (inFlightProfileRefresh === flight) {
                            inFlightProfileRefresh = null
                        }
                    }
                    flight.deferred.complete(outcome)
                }
            }
        }
    }

    /**
     * Fetches the live physiological athlete profile (`ftpWatts`, `weightKg`) via
     * `GET /platform/api/v1/main/athlete`, updates `_state`, and merges allowlisted fields into
     * `AccountProfileHintStore` for offline cold starts.
     *
     * Protected by independent single-flight coalescing per `(sessionGeneration, ownerScope)` and
     * atomic `stateCommitLock` fencing so parallel identity & athlete refreshes never clobber each
     * other and stale responses after logout/account switch are discarded.
     */
    suspend fun refreshAthleteProfile(): Result<AccountSessionState> {
        while (true) {
            var followerDeferred: CompletableDeferred<Result<AccountSessionState>?>? = null
            var leaderFlight: InFlightProfileRefresh? = null
            var activeClient: AccountProfileClient? = null

            athleteRefreshMutex.withLock {
                val record = readVaultSafe()
                if (record == null) {
                    synchronized(stateCommitLock) {
                        clearProfileStateAndBumpGeneration()
                        val guest = buildStateFromRecord(null)
                        _state.value = guest
                        return Result.success(guest)
                    }
                }
                val client = profileClient
                if (client == null) {
                    val current = buildStateFromRecord(record)
                    _state.value = current
                    return Result.success(current)
                }
                val expectedGen = sessionGeneration.get()
                val expectedScope = deriveOwnerScope(record)
                val existing = inFlightAthleteRefresh
                if (existing != null &&
                    existing.generation == expectedGen &&
                    existing.ownerScope == expectedScope
                ) {
                    followerDeferred = existing.deferred
                } else {
                    val created = InFlightProfileRefresh(
                        generation = expectedGen,
                        ownerScope = expectedScope,
                        deferred = CompletableDeferred(),
                    )
                    inFlightAthleteRefresh = created
                    leaderFlight = created
                    activeClient = client
                }
            }

            if (followerDeferred != null) {
                val sharedResult = followerDeferred!!.await()
                if (sharedResult != null) {
                    return sharedResult
                }
                continue
            }

            val flight = checkNotNull(leaderFlight)
            val client = checkNotNull(activeClient)
            var outcome: Result<AccountSessionState>? = null
            try {
                val result = client.fetchAthleteProfile()
                outcome = result.fold(
                    onSuccess = { athlete ->
                        synchronized(stateCommitLock) {
                            val latestRecord = readVaultSafe()
                            if (latestRecord == null) {
                                clearProfileStateAndBumpGeneration()
                                _state.value = buildStateFromRecord(null)
                                Result.failure(
                                    AccountProfileException("UNAUTHENTICATED", "当前会话已退出"),
                                )
                            } else if (sessionGeneration.get() != flight.generation ||
                                deriveOwnerScope(latestRecord) != flight.ownerScope
                            ) {
                                Result.failure(
                                    AccountProfileException("SESSION_CHANGED", "账号会话已切换，已丢弃过期运动员档案响应"),
                                )
                            } else {
                                val scopedAthlete = ScopedAthleteProfile(
                                    ownerScope = flight.ownerScope,
                                    athlete = athlete,
                                    stale = false,
                                )
                                loadedAthleteProfile = scopedAthlete
                                writeMergedProfileHintLocked(
                                    ownerScope = flight.ownerScope,
                                    identity = loadedProfile?.takeIf { it.ownerScope == flight.ownerScope }?.profile,
                                    athlete = athlete,
                                    updateAthlete = true,
                                )
                                val updated = buildStateFromRecord(
                                    latestRecord,
                                    liveAthlete = scopedAthlete,
                                )
                                _state.value = updated
                                Result.success(updated)
                            }
                        }
                    },
                    onFailure = { error ->
                        if (error is CancellationException) throw error
                        synchronized(stateCommitLock) {
                            val latestRecord = readVaultSafe()
                            if (latestRecord == null) {
                                clearProfileStateAndBumpGeneration()
                                _state.value = buildStateFromRecord(null)
                            } else if (sessionGeneration.get() == flight.generation &&
                                deriveOwnerScope(latestRecord) == flight.ownerScope
                            ) {
                                // Preserve existing live or cached athlete profile on transient error, marking stale.
                                val currentLive = loadedAthleteProfile?.takeIf { it.ownerScope == flight.ownerScope }
                                if (currentLive != null) {
                                    val staleLive = currentLive.copy(stale = true)
                                    loadedAthleteProfile = staleLive
                                    _state.value = buildStateFromRecord(latestRecord, liveAthlete = staleLive)
                                }
                            }
                        }
                        Result.failure(error)
                    },
                )
                return outcome
            } catch (e: CancellationException) {
                throw e
            } finally {
                withContext(NonCancellable) {
                    athleteRefreshMutex.withLock {
                        if (inFlightAthleteRefresh === flight) {
                            inFlightAthleteRefresh = null
                        }
                    }
                    flight.deferred.complete(outcome)
                }
            }
        }
    }

    /**
     * Updates the authenticated user's nickname via `PATCH /platform/api/v1/main/account/profile`
     * and immediately reflects the new nickname in `_state` and local `AccountProfileHintStore`.
     *
     * On HTTP 409 (`CONFLICT`), automatically refreshes the latest profile version so the user
     * can save again immediately without restarting or re-logging in.
     */
    suspend fun updateNickname(newNickname: String): Result<AccountSessionState> {
        val record = readVaultSafe()
        if (record == null) {
            clearProfileStateAndBumpGeneration()
            _state.value = buildStateFromRecord(null)
            return Result.failure(
                AccountProfileException("UNAUTHENTICATED", "当前未登录 CycleStop 账号，请先登录后再修改昵称"),
            )
        }
        val client = profileClient
            ?: return Result.failure(
                AccountProfileException("UNAVAILABLE", "云端资料服务未初始化，请稍后重试"),
            )

        val expectedGen = sessionGeneration.get()
        val expectedScope = deriveOwnerScope(record)
        val currentState = _state.value
        val matchingHint = readMatchingProfileHintSafe(expectedScope)
        val expectedVersion = currentState.takeIf { it.ownerScope == expectedScope }?.userVersion
            ?: matchingHint?.version

        val result = client.updateNickname(
            nickname = newNickname,
            expectedVersion = expectedVersion,
        )
        return result.fold(
            onSuccess = { updated ->
                synchronized(stateCommitLock) {
                    val latestRecord = readVaultSafe()
                    if (latestRecord == null) {
                        clearProfileStateAndBumpGeneration()
                        _state.value = buildStateFromRecord(null)
                        return@fold Result.failure(
                            AccountProfileException("UNAUTHENTICATED", "当前会话已退出"),
                        )
                    }
                    if (sessionGeneration.get() != expectedGen ||
                        deriveOwnerScope(latestRecord) != expectedScope
                    ) {
                        return@fold Result.failure(
                            AccountProfileException("SESSION_CHANGED", "账号会话已切换，已丢弃过期修改响应"),
                        )
                    }
                    val mergedProfile = AccountProfileInfo(
                        userId = updated.userId,
                        nickname = updated.nickname,
                        username = updated.username
                            ?: currentState.takeIf { it.ownerScope == expectedScope }?.username
                            ?: matchingHint?.username,
                        version = updated.version
                            ?: currentState.takeIf { it.ownerScope == expectedScope }?.userVersion,
                    )
                    val scoped = ScopedProfile(expectedScope, mergedProfile)
                    loadedProfile = scoped
                    writeMergedProfileHintLocked(
                        ownerScope = expectedScope,
                        identity = mergedProfile,
                        athlete = loadedAthleteProfile?.takeIf { it.ownerScope == expectedScope }?.athlete,
                        updateAthlete = false,
                    )
                    val next = buildStateFromRecord(latestRecord, liveProfile = scoped)
                    _state.value = next
                    Result.success(next)
                }
            },
            onFailure = { error ->
                if (error is CancellationException) throw error
                val latestRecord = readVaultSafe()
                if (latestRecord == null) {
                    clearProfileStateAndBumpGeneration()
                    _state.value = buildStateFromRecord(null)
                    return@fold Result.failure(error)
                }
                if (error is AccountProfileException &&
                    error.code == "CONFLICT" &&
                    sessionGeneration.get() == expectedGen &&
                    deriveOwnerScope(latestRecord) == expectedScope
                ) {
                    // Auto-refresh latest server version so the user can retry saving immediately.
                    try {
                        refreshProfile()
                    } catch (e: CancellationException) {
                        throw e
                    } catch (_: Exception) {
                        // Best-effort refresh; still surface original conflict message to UI.
                    }
                }
                Result.failure(error)
            },
        )
    }

    /**
     * Logs out cleanly: increments `sessionGeneration`, clears cached profile hints immediately,
     * revokes token via `/oauth/revoke` (best-effort), and ALWAYS clears local encrypted credentials,
     * returning immediately to offline guest mode.
     */
    suspend fun logout() {
        _state.value = _state.value.copy(isBusy = true, lastError = null)
        clearProfileStateAndBumpGeneration()
        tokenRefresher.invalidateSession()
        oauthClient.logoutWithOutcome()
        clearProfileStateAndBumpGeneration()
        _state.value = AccountSessionState(
            isAuthenticated = false,
            displayName = AccountSessionState.DEFAULT_GUEST_DISPLAY_NAME,
            ownerScope = AccountSessionState.DEFAULT_GUEST_OWNER_SCOPE,
            tokenMaskedPreview = null,
            isBusy = false,
            lastError = null,
            userId = null,
            username = null,
            userVersion = null,
            profileLoaded = false,
        )
    }

    /**
     * Forces a single-flight access token refresh now (e.g., manual retry or before cloud action).
     */
    suspend fun refreshNow(): Result<AccountSessionState> {
        val currentRecord = readVaultSafe()
        if (currentRecord == null) {
            clearProfileStateAndBumpGeneration()
            val guest = buildStateFromRecord(null)
            _state.value = guest
            return Result.success(guest)
        }
        _state.value = _state.value.copy(isBusy = true, lastError = null)
        return try {
            tokenRefresher.getValidAccessToken(forceRefresh = true)
            val latest = readVaultSafe()
            if (latest == null) {
                clearProfileStateAndBumpGeneration()
            }
            val refreshed = buildStateFromRecord(latest)
            _state.value = refreshed
            Result.success(refreshed)
        } catch (e: CancellationException) {
            throw e
        } catch (e: OAuthException) {
            val latest = readVaultSafe()
            if (latest == null) {
                clearProfileStateAndBumpGeneration()
            }
            val refreshed = buildStateFromRecord(latest).copy(
                isBusy = false,
                lastError = TokenRedactor.redactLogText(e.message ?: e.code.name),
            )
            _state.value = refreshed
            Result.failure(e)
        } catch (e: Exception) {
            val latest = readVaultSafe()
            if (latest == null) {
                clearProfileStateAndBumpGeneration()
            }
            val refreshed = buildStateFromRecord(latest).copy(
                isBusy = false,
                lastError = TokenRedactor.redactLogText(e.message ?: "刷新会话失败"),
            )
            _state.value = refreshed
            Result.failure(e)
        }
    }

    fun clearError() {
        _state.value = _state.value.copy(lastError = null)
    }

    private fun clearProfileStateAndBumpGeneration(): Long = synchronized(stateCommitLock) {
        val nextGen = sessionGeneration.incrementAndGet()
        loadedProfile = null
        loadedAthleteProfile = null
        runCatching { profileHintStore.clear() }
        nextGen
    }

    private fun writeMergedProfileHintLocked(
        ownerScope: String,
        identity: AccountProfileInfo?,
        athlete: AthleteProfileInfo?,
        updateAthlete: Boolean,
    ) {
        val existing = readMatchingProfileHintSafe(ownerScope)
        val nowMs = clockMs()
        val resolvedUserId = identity?.userId ?: existing?.userId.orEmpty()
        val resolvedNickname = if (identity != null) identity.nickname else existing?.nickname
        val resolvedUsername = if (identity != null) identity.username else existing?.username
        val resolvedVersion = if (identity != null) identity.version else existing?.version
        val resolvedIdentityUpdatedMs = if (identity != null) nowMs else (existing?.updatedAtMs ?: 0L)

        val resolvedCloudFtp = if (updateAthlete) {
            athlete?.ftpWatts?.takeIf { AthleteProfileResolver.isValidCloudFtp(it) }
        } else {
            athlete?.ftpWatts?.takeIf { AthleteProfileResolver.isValidCloudFtp(it) }
                ?: existing?.cloudFtpWatts?.takeIf { AthleteProfileResolver.isValidCloudFtp(it) }
        }
        val resolvedCloudWeight = if (updateAthlete) {
            athlete?.weightKg?.takeIf { AthleteProfileResolver.isValidCloudWeight(it) }
        } else {
            athlete?.weightKg?.takeIf { AthleteProfileResolver.isValidCloudWeight(it) }
                ?: existing?.cloudWeightKg?.takeIf { AthleteProfileResolver.isValidCloudWeight(it) }
        }
        val resolvedFtpOutOfRange = if (updateAthlete) {
            athlete?.ftpOutOfRange == true
        } else {
            athlete?.ftpOutOfRange ?: (existing?.ftpOutOfRange == true)
        }
        val resolvedAthleteUpdatedAt = if (updateAthlete) {
            athlete?.updatedAt
        } else {
            athlete?.updatedAt ?: existing?.athleteUpdatedAt
        }
        val resolvedAthleteSyncedAtMs = if (updateAthlete) {
            nowMs
        } else {
            existing?.athleteSyncedAtMs
        }

        runCatching {
            profileHintStore.write(
                AccountProfileHint(
                    userId = resolvedUserId,
                    nickname = resolvedNickname,
                    username = resolvedUsername,
                    version = resolvedVersion,
                    updatedAtMs = resolvedIdentityUpdatedMs,
                    ownerScope = ownerScope,
                    cloudFtpWatts = resolvedCloudFtp,
                    cloudWeightKg = resolvedCloudWeight,
                    ftpOutOfRange = resolvedFtpOutOfRange,
                    athleteUpdatedAt = resolvedAthleteUpdatedAt,
                    athleteSyncedAtMs = resolvedAthleteSyncedAtMs,
                ),
            )
        }
    }

    private fun readVaultSafe(): OAuthSessionRecord? =
        runCatching { vault.read() }.getOrNull()

    private fun readMatchingProfileHintSafe(expectedOwnerScope: String): AccountProfileHint? {
        if (expectedOwnerScope.isBlank()) return null
        val hint = runCatching { profileHintStore.read() }.getOrNull() ?: return null
        val hintScope = hint.ownerScope.trim()
        if (hintScope.isEmpty() || hintScope != expectedOwnerScope) return null
        return hint
    }

    private fun buildStateFromRecord(
        record: OAuthSessionRecord?,
        liveProfile: ScopedProfile? = loadedProfile,
        liveAthlete: ScopedAthleteProfile? = loadedAthleteProfile,
    ): AccountSessionState {
        if (record == null) {
            return AccountSessionState(
                isAuthenticated = false,
                displayName = AccountSessionState.DEFAULT_GUEST_DISPLAY_NAME,
                ownerScope = AccountSessionState.DEFAULT_GUEST_OWNER_SCOPE,
                tokenMaskedPreview = null,
                isBusy = false,
                lastError = null,
                userId = null,
                username = null,
                userVersion = null,
                profileLoaded = false,
                cloudFtpWatts = null,
                cloudWeightKg = null,
                athleteFtpOutOfRange = false,
                athleteProfileLoaded = false,
                athleteProfileSource = null,
                athleteProfileStale = false,
                athleteUpdatedAt = null,
            )
        }
        val currentScope = deriveOwnerScope(record)
        val matchedLive = liveProfile?.takeIf { it.ownerScope == currentScope }?.profile
        val matchedAthlete = liveAthlete?.takeIf { it.ownerScope == currentScope }
        val hint = if (matchedLive == null || matchedAthlete == null) {
            readMatchingProfileHintSafe(currentScope)
        } else {
            null
        }
        val resolvedNickname = matchedLive?.nickname ?: hint?.nickname
        val resolvedUsername = matchedLive?.username ?: hint?.username
        val resolvedUserId = matchedLive?.userId ?: hint?.userId?.takeIf { it.isNotEmpty() }
        val resolvedVersion = matchedLive?.version ?: hint?.version

        val hasCachedAthlete = hint?.athleteSyncedAtMs != null ||
            hint?.cloudFtpWatts != null ||
            hint?.cloudWeightKg != null ||
            hint?.ftpOutOfRange == true
        val resolvedCloudFtp = when {
            matchedAthlete != null -> matchedAthlete.athlete.ftpWatts?.takeIf { AthleteProfileResolver.isValidCloudFtp(it) }
            hasCachedAthlete -> hint?.cloudFtpWatts?.takeIf { AthleteProfileResolver.isValidCloudFtp(it) }
            else -> null
        }
        val resolvedCloudWeight = when {
            matchedAthlete != null -> matchedAthlete.athlete.weightKg?.takeIf { AthleteProfileResolver.isValidCloudWeight(it) }
            hasCachedAthlete -> hint?.cloudWeightKg?.takeIf { AthleteProfileResolver.isValidCloudWeight(it) }
            else -> null
        }
        val resolvedFtpOutOfRange = when {
            matchedAthlete != null -> matchedAthlete.athlete.ftpOutOfRange
            hasCachedAthlete -> hint?.ftpOutOfRange == true
            else -> false
        }
        val resolvedAthleteSource = when {
            matchedAthlete != null -> AthleteProfileSource.CLOUD
            hasCachedAthlete -> AthleteProfileSource.CLOUD_OFFLINE_CACHE
            else -> null
        }
        val resolvedAthleteStale = when {
            matchedAthlete != null -> matchedAthlete.stale
            hasCachedAthlete -> true
            else -> false
        }
        val resolvedAthleteUpdatedAt = when {
            matchedAthlete != null -> matchedAthlete.athlete.updatedAt
            hasCachedAthlete -> hint?.athleteUpdatedAt
            else -> null
        }
        return AccountSessionState(
            isAuthenticated = true,
            displayName = resolveDisplayName(resolvedNickname, resolvedUsername),
            ownerScope = currentScope,
            tokenMaskedPreview = TokenRedactor.formatTokenHint(record.accessToken),
            isBusy = false,
            lastError = null,
            userId = resolvedUserId,
            username = resolvedUsername,
            userVersion = resolvedVersion,
            profileLoaded = matchedLive != null,
            cloudFtpWatts = resolvedCloudFtp,
            cloudWeightKg = resolvedCloudWeight,
            athleteFtpOutOfRange = resolvedFtpOutOfRange,
            athleteProfileLoaded = matchedAthlete != null,
            athleteProfileSource = resolvedAthleteSource,
            athleteProfileStale = resolvedAthleteStale,
            athleteUpdatedAt = resolvedAthleteUpdatedAt,
        )
    }

    private fun resolveDisplayName(nickname: String?, username: String?): String =
        nickname?.trim()?.takeIf { it.isNotEmpty() }
            ?: username?.trim()?.takeIf { it.isNotEmpty() }
            ?: AccountSessionState.DEFAULT_AUTHENTICATED_DISPLAY_NAME

    private fun deriveOwnerScope(record: OAuthSessionRecord): String {
        val userSubject = record.userSubject?.trim()?.takeIf { it.isNotEmpty() }
            ?: extractUserSubjectFromJwt(record.accessToken)
            ?: "${record.issuer}|${record.clientId}|${record.refreshToken.ifBlank { record.accessToken }}"
        return "user:${sha256Hex64(userSubject)}"
    }

    companion object {
        private val LOWERCASE_HEX_64_RE = Regex("^[0-9a-f]{64}$")

        /**
         * Validates `owner_scope` against authoritative `cyclekit-core` rules
         * (`native/cyclekit-core/src/domain.rs:is_valid_owner_scope`):
         * strictly `"guest"` or `"user:<64 lowercase hex>"`.
         */
        fun isValidOwnerScope(scope: String): Boolean {
            if (scope == AccountSessionState.DEFAULT_GUEST_OWNER_SCOPE) return true
            if (!scope.startsWith("user:")) return false
            return LOWERCASE_HEX_64_RE.matches(scope.substring(5))
        }

        fun sha256Hex64(input: String): String {
            val digest = MessageDigest.getInstance("SHA-256")
                .digest(input.toByteArray(StandardCharsets.UTF_8))
            return digest.joinToString("") { "%02x".format(it) }
        }

        /**
         * Extracts a stable user subject (`sub` / `user_id` / `userId` / `uid`) from a JWT payload
         * if `token` is a three-segment base64url JWT; returns `null` for opaque tokens.
         */
        fun extractUserSubjectFromJwt(token: String): String? {
            val parts = token.split('.')
            if (parts.size != 3 || parts[1].isBlank()) return null
            return runCatching {
                val payloadBytes = Base64.getUrlDecoder().decode(parts[1])
                val payload = JSONObject(String(payloadBytes, StandardCharsets.UTF_8))
                for (key in listOf("sub", "user_id", "userId", "uid")) {
                    val value = payload.optString(key, "").trim()
                    if (value.isNotEmpty() && value != "null") return@runCatching value
                }
                null
            }.getOrNull()
        }

        fun create(
            context: Context,
            httpClient: OkHttpClient = MobileOAuthClient.defaultNoRedirectHttpClient(),
        ): MobileAccountController {
            val appContext = context.applicationContext
            val storage = KeystoreTokenVault.createAndroidDefault(appContext)
            val community = cn.cyclestop.cyclekit.BuildConfig.IS_DEMO_PACK_MODE
            val vault = object : TokenVault by storage {
                override fun read(): OAuthSessionRecord? = storage.read()?.takeIf {
                    if (community) it.clientId == CommunityOAuthConfig.CLIENT &&
                        it.issuer == CommunityOAuthConfig.ISSUER && it.redirectUri == CommunityOAuthConfig.REDIRECT &&
                        CommunityAdmission.businessId(it.userSubject) != null && it.scopes.all { scope -> scope in CommunityOAuthConfig.scopes }
                    else it.clientId == CycleKitAuthConstants.ANDROID_STATIC_CLIENT_ID && cn.cyclestop.cyclekit.BuildConfig.CLOUD_MODE != "offline"
                }
            }
            val oauthClient = MobileOAuthClient(vault = vault, httpClient = httpClient)
            val refresher = SingleFlightTokenRefresher(
                vault = vault,
                refreshTransport = oauthClient.createRefreshTransport(),
            )
            val profileClient = AccountProfileClient(
                community = community,
                platformOrigin = CycleKitAuthConstants.DEFAULT_OAUTH_API_ORIGIN,
                allowedOrigins = setOf(CycleKitAuthConstants.DEFAULT_OAUTH_API_ORIGIN),
                tokenRefresher = refresher,
                httpClient = httpClient,
            )
            val profileHintStore = SharedPreferencesAccountProfileHintStore.create(appContext)
            return MobileAccountController(
                vault = vault,
                oauthClient = oauthClient,
                tokenRefresher = refresher,
                profileClient = profileClient,
                profileHintStore = profileHintStore,
            )
        }
    }
}
