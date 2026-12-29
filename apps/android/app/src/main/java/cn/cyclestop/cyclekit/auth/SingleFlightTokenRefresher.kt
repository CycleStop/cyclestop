package cn.cyclestop.cyclekit.auth

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.isActive
import kotlinx.coroutines.withContext
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

sealed interface RefreshTokenResult {
    data class Success(
        val accessToken: String,
        val refreshToken: String?,
        val expiresInSeconds: Long,
        val scopes: List<String>?,
        val userSubject: String? = null,
    ) : RefreshTokenResult {
        override fun toString(): String =
            "RefreshTokenResult.Success(accessToken=[REDACTED], hasRotatedRefresh=${refreshToken != null}, expiresInSeconds=$expiresInSeconds)"
    }

    data object SessionRevoked : RefreshTokenResult
    data object RedirectRefused : RefreshTokenResult
    data class TransientFailure(val reason: String) : RefreshTokenResult
}

/** Internal signal: the refresh leader was cancelled; followers must retry rather than fail. */
internal class RefreshLeaderAbortedException(cause: Throwable?) : RuntimeException("Refresh leader aborted", cause)

fun interface TokenRefreshTransport {
    suspend fun refresh(session: OAuthSessionRecord): RefreshTokenResult
}

/**
 * Single-flight OAuth 2.1 access token provider with proactive 120s pre-refresh.
 *
 * Concurrency guarantee:
 * When N callers concurrently request a valid access token within `refreshSkewMs` (120s)
 * of expiry (or on forced 401 retry), only ONE network refresh request is issued. All
 * concurrent callers await the same in-flight `CompletableDeferred` and receive the newly
 * rotated access token once persisted atomically to `TokenVault`.
 */
class SingleFlightTokenRefresher(
    private val vault: TokenVault,
    private val refreshTransport: TokenRefreshTransport,
    private val clockMs: () -> Long = System::currentTimeMillis,
    private val refreshSkewMs: Long = CycleKitAuthConstants.DEFAULT_REFRESH_SKEW_MS,
) {
    private val mutex = Mutex()
    private var inFlight: CompletableDeferred<String>? = null
    private var inFlightJob: Job? = null
    @Volatile private var sessionGeneration: Long = 0L

    internal fun admittedPrincipal(): Pair<String, Long>? {
        val generation = sessionGeneration
        val record = vault.read() ?: return null
        if (record.clientId != CommunityOAuthConfig.CLIENT || record.issuer != CommunityOAuthConfig.ISSUER ||
            record.redirectUri != CommunityOAuthConfig.REDIRECT || generation != sessionGeneration) return null
        return (CommunityAdmission.businessId(record.userSubject) ?: return null) to generation
    }

    /**
     * Returns a valid access token, triggering a single-flight refresh if the current
     * token is within `refreshSkewMs` of expiration or if `forceRefresh` is true.
     * Returns `null` if no session is stored.
     */
    suspend fun getValidAccessToken(forceRefresh: Boolean = false): String? {
        return getValidAccessTokenInternal(forceRefresh = forceRefresh, staleAccessToken = null)
    }

    /**
     * Used after an HTTP 401 response: triggers a single-flight refresh only if the vault
     * still holds `failedAccessToken` (avoiding redundant refreshes if another caller
     * already rotated the token).
     */
    suspend fun refreshAfterUnauthorized(failedAccessToken: String): String? {
        return getValidAccessTokenInternal(forceRefresh = true, staleAccessToken = failedAccessToken)
    }

    private suspend fun getValidAccessTokenInternal(
        forceRefresh: Boolean,
        staleAccessToken: String?,
    ): String? {
        while (true) {
            val leaderDeferred: CompletableDeferred<String>
            val isLeader: Boolean
            var sessionSnapshot: OAuthSessionRecord? = null
            var capturedGeneration = 0L
            var leaderRefreshJob: Job? = null

            mutex.withLock {
                val existingFlight = inFlight
                if (existingFlight != null) {
                    leaderDeferred = existingFlight
                    isLeader = false
                } else {
                    val current = vault.read() ?: return null
                    val now = clockMs()
                    val alreadyRotatedByPeer =
                        staleAccessToken != null && current.accessToken != staleAccessToken
                    val withinFreshWindow = current.expiresAtEpochMs - now > refreshSkewMs

                    if ((!forceRefresh || alreadyRotatedByPeer) && withinFreshWindow) {
                        return current.accessToken
                    }

                    val deferred = CompletableDeferred<String>()
                    val refreshJob = Job(currentCoroutineContext()[Job])
                    inFlight = deferred
                    inFlightJob = refreshJob
                    leaderRefreshJob = refreshJob
                    capturedGeneration = sessionGeneration
                    leaderDeferred = deferred
                    isLeader = true
                    sessionSnapshot = current
                }
            }

            if (!isLeader) {
                try {
                    return leaderDeferred.await()
                } catch (_: RefreshLeaderAbortedException) {
                    // Leader was cancelled mid-flight (P1-6): this follower is still active,
                    // so loop and elect a new leader instead of failing permanently.
                    continue
                } catch (e: CancellationException) {
                    // Distinguish "our own coroutine was cancelled" from "the shared flight
                    // was cancelled underneath us".
                    if (!currentCoroutineContext().isActive) throw e
                    continue
                }
            }

            var outcome: Result<String>? = null
            val activeRefreshJob = checkNotNull(leaderRefreshJob)
            try {
                val rotatedToken = withContext(activeRefreshJob) {
                    executeRefresh(checkNotNull(sessionSnapshot), capturedGeneration)
                }
                outcome = Result.success(rotatedToken)
                return rotatedToken
            } catch (e: CancellationException) {
                if (!currentCoroutineContext().isActive) {
                    // Caller coroutine itself was cancelled: followers must NOT inherit this cancellation.
                    outcome = Result.failure(RefreshLeaderAbortedException(e))
                    throw e
                }
                // Internal refreshJob was cancelled by invalidateSession() (logout/account switch):
                // surface a structured OAuthException without cancelling the caller's coroutine scope.
                val revoked = OAuthException(
                    OAuthErrorCode.OAUTH_SESSION_REVOKED,
                    "Session invalidated while token refresh was in flight",
                    e,
                )
                outcome = Result.failure(revoked)
                throw revoked
            } catch (t: Throwable) {
                outcome = Result.failure(t)
                throw t
            } finally {
                // Must survive leader cancellation (dispose()/scope.cancel()): clear `inFlight`
                // BEFORE completing `leaderDeferred` so retrying followers never observe the stale flight.
                withContext(NonCancellable) {
                    activeRefreshJob.cancel()
                    mutex.withLock {
                        if (inFlight === leaderDeferred) {
                            inFlight = null
                            inFlightJob = null
                        }
                    }
                    val finalOutcome = outcome
                    if (finalOutcome != null && finalOutcome.isSuccess) {
                        leaderDeferred.complete(finalOutcome.getOrThrow())
                    } else {
                        leaderDeferred.completeExceptionally(
                            finalOutcome?.exceptionOrNull() ?: RefreshLeaderAbortedException(null),
                        )
                    }
                }
            }
        }
    }

    private suspend fun executeRefresh(
        session: OAuthSessionRecord,
        expectedGeneration: Long,
    ): String {
        return when (val result = refreshTransport.refresh(session)) {
            is RefreshTokenResult.Success -> {
                if (!TokenRedactor.isSafeHeaderToken(result.accessToken)) {
                    throw OAuthException(
                        OAuthErrorCode.OAUTH_REFRESH_UNAVAILABLE,
                        "Invalid access token in refresh response",
                    )
                }
                val rotatedRefresh = result.refreshToken?.takeIf { TokenRedactor.isSafeHeaderToken(it) }
                    ?: session.refreshToken
                val ttlSeconds = if (result.expiresInSeconds > 0L) {
                    result.expiresInSeconds
                } else {
                    CycleKitAuthConstants.DEFAULT_ACCESS_TOKEN_TTL_SECONDS
                }
                val rotatedRecord = session.copy(
                    accessToken = result.accessToken,
                    refreshToken = rotatedRefresh,
                    expiresAtEpochMs = clockMs() + ttlSeconds * 1000L,
                    scopes = result.scopes?.takeIf { it.isNotEmpty() } ?: session.scopes,
                    userSubject = result.userSubject?.takeIf { it.isNotBlank() } ?: session.userSubject,
                )
                withContext(NonCancellable) {
                    mutex.withLock {
                        if (expectedGeneration != sessionGeneration || vault.read() != session) {
                            throw OAuthException(
                                OAuthErrorCode.OAUTH_SESSION_REVOKED,
                                "Session invalidated while token refresh was in flight",
                            )
                        }
                        vault.write(rotatedRecord)
                    }
                }
                rotatedRecord.accessToken
            }

            RefreshTokenResult.SessionRevoked -> {
                withContext(NonCancellable) {
                    mutex.withLock {
                        if (expectedGeneration == sessionGeneration && vault.read() == session) {
                            runCatching { vault.clear() }
                        }
                    }
                }
                throw OAuthException(
                    OAuthErrorCode.OAUTH_SESSION_REVOKED,
                    "OAuth session revoked or refresh token rejected",
                )
            }

            RefreshTokenResult.RedirectRefused -> {
                throw OAuthException(
                    OAuthErrorCode.OAUTH_REDIRECT_REFUSED,
                    "Token endpoint returned unexpected redirect",
                )
            }

            is RefreshTokenResult.TransientFailure -> {
                // Preserve local encrypted vault on transient offline / 5xx failures.
                throw OAuthException(
                    OAuthErrorCode.OAUTH_REFRESH_UNAVAILABLE,
                    TokenRedactor.redactLogText(result.reason),
                )
            }
        }
    }

    /**
     * Atomically increments `sessionGeneration`, aborts any waiting followers, and cancels the
     * active leader coroutine so an in-flight refresh can NEVER resurrect a logged-out session.
     */
    suspend fun invalidateSession() {
        withContext(NonCancellable) {
            val jobToCancel: Job?
            mutex.withLock {
                sessionGeneration += 1L
                inFlight?.completeExceptionally(RefreshLeaderAbortedException(null))
                inFlight = null
                jobToCancel = inFlightJob
                inFlightJob = null
            }
            jobToCancel?.cancel(CancellationException("OAuth session invalidated"))
        }
    }

    suspend fun cancelInFlight() {
        invalidateSession()
    }
}
