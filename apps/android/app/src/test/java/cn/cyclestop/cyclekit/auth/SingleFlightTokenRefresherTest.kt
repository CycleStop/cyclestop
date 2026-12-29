package cn.cyclestop.cyclekit.auth

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

class SingleFlightTokenRefresherTest {

    private class InMemoryTokenVault(initial: OAuthSessionRecord? = null) : TokenVault {
        private var record: OAuthSessionRecord? = initial
        override fun read(): OAuthSessionRecord? = synchronized(this) { record }
        override fun write(record: OAuthSessionRecord) = synchronized(this) { this.record = record }
        override fun clear() = synchronized(this) { record = null }
    }

    private fun sampleSession(
        accessToken: String = "cs_oat_initial_fixture",
        refreshToken: String = "cs_ort_initial_fixture",
        expiresAtEpochMs: Long,
    ) = OAuthSessionRecord(
        clientId = CycleKitAuthConstants.ANDROID_STATIC_CLIENT_ID,
        redirectUri = CycleKitAuthConstants.PRIMARY_REDIRECT_URI,
        accessToken = accessToken,
        refreshToken = refreshToken,
        expiresAtEpochMs = expiresAtEpochMs,
        scopes = CycleKitAuthConstants.DEFAULT_OAUTH_SCOPES,
        issuer = CycleKitAuthConstants.DEFAULT_OAUTH_API_ORIGIN,
    )

    @Test
    fun returnsCachedTokenWithoutNetworkCallWhenOutside120sSkewWindow() = runBlocking {
        val now = 1_700_000_000_000L
        val vault = InMemoryTokenVault(sampleSession(expiresAtEpochMs = now + 180_000L))
        val refreshCalls = AtomicInteger(0)
        val refresher = SingleFlightTokenRefresher(
            vault = vault,
            refreshTransport = {
                refreshCalls.incrementAndGet()
                RefreshTokenResult.Success("cs_oat_unexpected", "cs_ort_unexpected", 3600L, null)
            },
            clockMs = { now },
            refreshSkewMs = 120_000L,
        )

        val token = refresher.getValidAccessToken()
        assertEquals("cs_oat_initial_fixture", token)
        assertEquals(0, refreshCalls.get())
    }

    @Test
    fun concurrentCallersWithin120sWindowShareSingleRefreshFlight() = runBlocking {
        val clock = AtomicLong(1_700_000_000_000L)
        // Expires in 90s -> inside 120s proactive pre-refresh skew
        val vault = InMemoryTokenVault(sampleSession(expiresAtEpochMs = clock.get() + 90_000L))
        val refreshCalls = AtomicInteger(0)

        val refresher = SingleFlightTokenRefresher(
            vault = vault,
            refreshTransport = { session ->
                val callIndex = refreshCalls.incrementAndGet()
                delay(120L)
                RefreshTokenResult.Success(
                    accessToken = "cs_oat_rotated_$callIndex",
                    refreshToken = "cs_ort_rotated_$callIndex",
                    expiresInSeconds = 3600L,
                    scopes = session.scopes,
                )
            },
            clockMs = { clock.get() },
            refreshSkewMs = 120_000L,
        )

        // Fire 16 concurrent callers across IO threads simultaneously
        val results = (1..16).map {
            async(Dispatchers.IO) {
                refresher.getValidAccessToken()
            }
        }.awaitAll()

        assertEquals("Exactly ONE network refresh must execute across 16 concurrent callers", 1, refreshCalls.get())
        assertTrue(results.all { it == "cs_oat_rotated_1" })

        val persisted = vault.read()
        assertNotNull(persisted)
        assertEquals("cs_oat_rotated_1", persisted!!.accessToken)
        assertEquals("cs_ort_rotated_1", persisted.refreshToken)
        assertEquals(clock.get() + 3_600_000L, persisted.expiresAtEpochMs)
    }

    @Test
    fun sessionRevokedClearsVaultWhileTransientFailurePreservesVault() = runBlocking {
        val now = 1_700_000_000_000L
        val vault1 = InMemoryTokenVault(sampleSession(expiresAtEpochMs = now + 30_000L))
        val transientRefresher = SingleFlightTokenRefresher(
            vault = vault1,
            refreshTransport = { RefreshTokenResult.TransientFailure("offline") },
            clockMs = { now },
        )

        try {
            transientRefresher.getValidAccessToken()
            fail("Expected OAUTH_REFRESH_UNAVAILABLE")
        } catch (e: OAuthException) {
            assertEquals(OAuthErrorCode.OAUTH_REFRESH_UNAVAILABLE, e.code)
        }
        assertNotNull("Vault must be preserved on transient network error", vault1.read())

        val vault2 = InMemoryTokenVault(sampleSession(expiresAtEpochMs = now + 30_000L))
        val revokedRefresher = SingleFlightTokenRefresher(
            vault = vault2,
            refreshTransport = { RefreshTokenResult.SessionRevoked },
            clockMs = { now },
        )

        try {
            revokedRefresher.getValidAccessToken()
            fail("Expected OAUTH_SESSION_REVOKED")
        } catch (e: OAuthException) {
            assertEquals(OAuthErrorCode.OAUTH_SESSION_REVOKED, e.code)
        }
        assertNull("Vault must be atomically cleared when refresh token is revoked", vault2.read())
    }

    @Test
    fun refreshAfterUnauthorizedSkipsRedundantRefreshWhenPeerAlreadyRotated() = runBlocking {
        val now = 1_700_000_000_000L
        val vault = InMemoryTokenVault(
            sampleSession(
                accessToken = "cs_oat_already_rotated",
                expiresAtEpochMs = now + 3_600_000L,
            ),
        )
        val calls = AtomicInteger(0)
        val refresher = SingleFlightTokenRefresher(
            vault = vault,
            refreshTransport = {
                calls.incrementAndGet()
                RefreshTokenResult.Success("cs_oat_second", null, 3600L, null)
            },
            clockMs = { now },
        )

        val token = refresher.refreshAfterUnauthorized(failedAccessToken = "cs_oat_old_expired")
        assertEquals("cs_oat_already_rotated", token)
        assertEquals(0, calls.get())
    }

    @Test
    fun cancelledLeaderClearsInFlightSoConcurrentAndSubsequentCallersRecover() = runBlocking {
        val now = 1_700_000_000_000L
        val vault = InMemoryTokenVault(sampleSession(expiresAtEpochMs = now + 30_000L))
        val refreshCalls = AtomicInteger(0)
        val firstLeaderEntered = CompletableDeferred<Unit>()
        val firstLeaderBlock = CompletableDeferred<Unit>()

        val refresher = SingleFlightTokenRefresher(
            vault = vault,
            refreshTransport = { session ->
                val callNum = refreshCalls.incrementAndGet()
                if (callNum == 1) {
                    firstLeaderEntered.complete(Unit)
                    firstLeaderBlock.await()
                }
                RefreshTokenResult.Success(
                    accessToken = "cs_oat_recovered_$callNum",
                    refreshToken = "cs_ort_recovered_$callNum",
                    expiresInSeconds = 3600L,
                    scopes = session.scopes,
                )
            },
            clockMs = { now },
            refreshSkewMs = 120_000L,
        )

        // Start leader coroutine and wait until it is mid-flight inside refreshTransport
        val leaderJob = launch(Dispatchers.IO) {
            refresher.getValidAccessToken()
        }
        withTimeout(3_000L) { firstLeaderEntered.await() }

        // Start a concurrent follower while leader is in-flight
        val followerDeferred = async(Dispatchers.IO) {
            refresher.getValidAccessToken()
        }
        delay(50L)

        // Cancel the leader mid-flight (simulating bridge.dispose() / scope.cancel())
        leaderJob.cancel()
        leaderJob.join()

        // Concurrent follower must NOT permanently fail; it must start a new flight and get the rotated token
        val followerToken = withTimeout(3_000L) { followerDeferred.await() }
        assertEquals("cs_oat_recovered_2", followerToken)
        assertEquals(2, refreshCalls.get())

        // Subsequent caller after recovery must also succeed cleanly
        val subsequentToken = withTimeout(3_000L) { refresher.getValidAccessToken() }
        assertEquals("cs_oat_recovered_2", subsequentToken)
    }

    @Test
    fun cancelledLoneLeaderDoesNotWedgeSubsequentCaller() = runBlocking {
        val now = 1_700_000_000_000L
        val vault = InMemoryTokenVault(sampleSession(expiresAtEpochMs = now + 30_000L))
        val refreshCalls = AtomicInteger(0)
        val firstLeaderEntered = CompletableDeferred<Unit>()

        val refresher = SingleFlightTokenRefresher(
            vault = vault,
            refreshTransport = { session ->
                val callNum = refreshCalls.incrementAndGet()
                if (callNum == 1) {
                    firstLeaderEntered.complete(Unit)
                    delay(10_000L)
                }
                RefreshTokenResult.Success(
                    accessToken = "cs_oat_after_cancel_$callNum",
                    refreshToken = "cs_ort_after_cancel_$callNum",
                    expiresInSeconds = 3600L,
                    scopes = session.scopes,
                )
            },
            clockMs = { now },
            refreshSkewMs = 120_000L,
        )

        val leaderJob = launch(Dispatchers.IO) {
            refresher.getValidAccessToken()
        }
        withTimeout(3_000L) { firstLeaderEntered.await() }
        leaderJob.cancel()
        leaderJob.join()

        val nextToken = withTimeout(3_000L) { refresher.getValidAccessToken() }
        assertEquals("cs_oat_after_cancel_2", nextToken)
        assertEquals(2, refreshCalls.get())
    }

    @Test
    fun concurrentLogoutDuringInFlightRefreshPreventsTokenResurrection() = runBlocking {
        val now = 1_700_000_000_000L
        val vault = InMemoryTokenVault(sampleSession(expiresAtEpochMs = now + 30_000L))
        val refreshStarted = CompletableDeferred<Unit>()
        val allowRefreshReturn = CompletableDeferred<Unit>()

        val refresher = SingleFlightTokenRefresher(
            vault = vault,
            refreshTransport = { session ->
                refreshStarted.complete(Unit)
                // Simulate a blocking HTTP I/O call that finishes AFTER logout has cleared the vault.
                kotlinx.coroutines.withContext(kotlinx.coroutines.NonCancellable) {
                    allowRefreshReturn.await()
                }
                RefreshTokenResult.Success(
                    accessToken = "cs_oat_zombie_resurrected",
                    refreshToken = "cs_ort_zombie_resurrected",
                    expiresInSeconds = 3600L,
                    scopes = session.scopes,
                )
            },
            clockMs = { now },
            refreshSkewMs = 120_000L,
        )

        val refreshOutcome = async(Dispatchers.IO) {
            runCatching { refresher.getValidAccessToken() }
        }
        withTimeout(3_000L) { refreshStarted.await() }

        // Logout invalidates session generation and clears vault while refresh is still in flight.
        refresher.invalidateSession()
        vault.clear()

        // Release the in-flight refresh response.
        allowRefreshReturn.complete(Unit)
        val result = withTimeout(3_000L) { refreshOutcome.await() }

        assertTrue("In-flight refresh after logout must fail", result.isFailure)
        val err = result.exceptionOrNull()
        assertTrue(
            "Expected OAuthException(OAUTH_SESSION_REVOKED), got $err",
            err is OAuthException && err.code == OAuthErrorCode.OAUTH_SESSION_REVOKED,
        )
        assertNull("Logged-out vault must remain null (zero token resurrection)", vault.read())
    }

    @Test
    fun staleInFlightRefreshCannotOverwriteNewlyLoggedInUserSession() = runBlocking {
        val now = 1_700_000_000_000L
        val userASession = sampleSession(
            accessToken = "cs_oat_user_a_old",
            refreshToken = "cs_ort_user_a_old",
            expiresAtEpochMs = now + 30_000L,
        ).copy(userSubject = "user-a")
        val userBSession = sampleSession(
            accessToken = "cs_oat_user_b_active",
            refreshToken = "cs_ort_user_b_active",
            expiresAtEpochMs = now + 3_600_000L,
        ).copy(userSubject = "user-b")
        val vault = InMemoryTokenVault(userASession)
        val refreshStarted = CompletableDeferred<Unit>()
        val allowRefreshReturn = CompletableDeferred<Unit>()

        val refresher = SingleFlightTokenRefresher(
            vault = vault,
            refreshTransport = { session ->
                refreshStarted.complete(Unit)
                kotlinx.coroutines.withContext(kotlinx.coroutines.NonCancellable) {
                    allowRefreshReturn.await()
                }
                RefreshTokenResult.Success(
                    accessToken = "cs_oat_user_a_rotated",
                    refreshToken = "cs_ort_user_a_rotated",
                    expiresInSeconds = 3600L,
                    scopes = session.scopes,
                )
            },
            clockMs = { now },
            refreshSkewMs = 120_000L,
        )

        val staleRefresh = async(Dispatchers.IO) {
            runCatching { refresher.getValidAccessToken() }
        }
        withTimeout(3_000L) { refreshStarted.await() }

        // User A logs out, then User B logs in before User A's HTTP refresh returns.
        refresher.invalidateSession()
        vault.clear()
        vault.write(userBSession)

        allowRefreshReturn.complete(Unit)
        val result = withTimeout(3_000L) { staleRefresh.await() }

        assertTrue(result.isFailure)
        val err = result.exceptionOrNull()
        assertTrue(
            "Expected OAuthException(OAUTH_SESSION_REVOKED), got $err",
            err is OAuthException && err.code == OAuthErrorCode.OAUTH_SESSION_REVOKED,
        )
        assertEquals(userBSession, vault.read())
    }
}
