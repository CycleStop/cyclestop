package cn.cyclestop.cyclekit.auth

import kotlinx.coroutines.runBlocking
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import java.nio.charset.StandardCharsets
import java.util.Base64

class MobileAccountControllerTest {

    private class InMemoryVault(
        private var record: OAuthSessionRecord? = null,
    ) : TokenVault {
        override fun read(): OAuthSessionRecord? = record
        override fun write(record: OAuthSessionRecord) {
            this.record = record
        }

        override fun clear() {
            record = null
        }
    }

    @Test
    fun unauthenticatedGuestStateWorksOfflineWithZeroNetworkCalls() {
        val vault = InMemoryVault()
        val client = MobileOAuthClient(vault = vault)
        val refresher = SingleFlightTokenRefresher(vault = vault, refreshTransport = client.createRefreshTransport())
        val controller = MobileAccountController(
            vault = vault,
            oauthClient = client,
            tokenRefresher = refresher,
        )

        val state = controller.state.value
        assertFalse(state.isAuthenticated)
        assertEquals(AccountSessionState.DEFAULT_GUEST_DISPLAY_NAME, state.displayName)
        assertEquals("guest", AccountSessionState.DEFAULT_GUEST_OWNER_SCOPE)
        assertEquals("guest", state.ownerScope)
        assertTrue(MobileAccountController.isValidOwnerScope(state.ownerScope))
        assertNull(state.tokenMaskedPreview)
        assertFalse(state.isBusy)
        assertNull(state.lastError)
    }

    @Test
    fun loginCallbackRefreshAndLogoutRevokeWithOfflineClearSafety() = runBlocking {
        val vault = InMemoryVault()
        var revokeRequestBody: String? = null
        var revokeEndpointUrl: String? = null
        var failRevokeWithNetworkError = false

        val http = OkHttpClient.Builder()
            .addInterceptor(
                Interceptor { chain ->
                    val req = chain.request()
                    val url = req.url.toString()
                    val bodyBuffer = Buffer()
                    req.body?.writeTo(bodyBuffer)
                    val bodyStr = bodyBuffer.readUtf8()

                    when {
                        url.endsWith("/oauth/token") && bodyStr.contains("grant_type=authorization_code") -> {
                            Response.Builder()
                                .request(req)
                                .protocol(Protocol.HTTP_1_1)
                                .code(200)
                                .message("OK")
                                .body(
                                    """{"access_token":"cs_oat_secret_abc123","refresh_token":"cs_ort_secret_xyz789","expires_in":3600}"""
                                        .toResponseBody("application/json".toMediaType()),
                                )
                                .build()
                        }
                        url.endsWith("/oauth/token") && bodyStr.contains("grant_type=refresh_token") -> {
                            Response.Builder()
                                .request(req)
                                .protocol(Protocol.HTTP_1_1)
                                .code(200)
                                .message("OK")
                                .body(
                                    """{"access_token":"cs_oat_refreshed_999","refresh_token":"cs_ort_refreshed_888","expires_in":3600}"""
                                        .toResponseBody("application/json".toMediaType()),
                                )
                                .build()
                        }
                        url.endsWith("/v1/me/admission") -> Response.Builder()
                            .request(req).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                            .body("""{"userId":"1001","status":"ACTIVE","mainAccess":true,"authKind":"community_oauth","clientCategory":"community","clientId":"${CommunityOAuthConfig.CLIENT}"}""".toResponseBody())
                            .build()
                        url.endsWith("/oauth/revoke") -> {
                            revokeEndpointUrl = url
                            revokeRequestBody = bodyStr
                            if (failRevokeWithNetworkError) {
                                throw IOException("Simulated offline network during logout")
                            }
                            Response.Builder()
                                .request(req)
                                .protocol(Protocol.HTTP_1_1)
                                .code(200)
                                .message("OK")
                                .body("{}".toResponseBody("application/json".toMediaType()))
                                .build()
                        }
                        else -> error("Unexpected request URL: $url")
                    }
                },
            )
            .build()

        val client = MobileOAuthClient(vault = vault, httpClient = http)
        val refresher = SingleFlightTokenRefresher(vault = vault, refreshTransport = client.createRefreshTransport())
        val controller = MobileAccountController(
            vault = vault,
            oauthClient = client,
            tokenRefresher = refresher,
        )

        // 1. Login via callback
        val pending = client.beginLogin(useFallbackRedirect = false)
        val loginResult = controller.handleCallbackUri(
            "${CycleKitAuthConstants.PRIMARY_REDIRECT_URI}?code=auth_code_1&state=${pending.state}",
        )
        assertTrue(loginResult.isSuccess)
        val authed = controller.state.value
        assertTrue(authed.isAuthenticated)
        assertTrue(authed.ownerScope.startsWith("user:"))
        assertTrue(MobileAccountController.isValidOwnerScope(authed.ownerScope))
        assertEquals(69, authed.ownerScope.length)
        assertEquals("cs_oat_•••• (redacted)", authed.tokenMaskedPreview)
        assertFalse(authed.toString().contains("secret_abc123"))

        // 2. Refresh now (ownerScope must stay stable across token rotation)
        val refreshResult = controller.refreshNow()
        assertTrue(refreshResult.isSuccess)
        assertEquals("cs_oat_refreshed_999", vault.read()?.accessToken)
        assertEquals(authed.ownerScope, controller.state.value.ownerScope)

        // 3. Logout sends /oauth/revoke with token + client_id=${CycleKitAuthConstants.ANDROID_STATIC_CLIENT_ID} and clears vault
        controller.logout()
        assertNull(vault.read())
        assertFalse(controller.state.value.isAuthenticated)
        assertEquals(AccountSessionState.DEFAULT_GUEST_OWNER_SCOPE, controller.state.value.ownerScope)
        assertNotNull(revokeEndpointUrl)
        assertTrue(revokeEndpointUrl!!.endsWith("/oauth/revoke"))
        assertTrue(revokeRequestBody!!.contains("token=cs_ort_refreshed_888"))
        assertTrue(revokeRequestBody!!.contains("client_id=${CycleKitAuthConstants.ANDROID_STATIC_CLIENT_ID}"))

        // 4. Logout STILL clears local vault even if /oauth/revoke fails with IOException
        val pending2 = client.beginLogin(useFallbackRedirect = false)
        assertTrue(
            controller.handleCallbackUri(
                "${CycleKitAuthConstants.PRIMARY_REDIRECT_URI}?code=auth_code_2&state=${pending2.state}",
            ).isSuccess,
        )
        assertNotNull(vault.read())
        failRevokeWithNetworkError = true
        controller.logout()
        assertNull(vault.read())
        assertFalse(controller.state.value.isAuthenticated)
    }

    @Test
    fun ownerScopeValidationAndUniquePerUserJwtDerivationMatchCycleKitCore() {
        assertTrue(MobileAccountController.isValidOwnerScope("guest"))
        assertTrue(
            MobileAccountController.isValidOwnerScope(
                "user:" + "0123456789abcdef".repeat(4),
            ),
        )
        assertFalse(MobileAccountController.isValidOwnerScope("guest-local"))
        assertFalse(MobileAccountController.isValidOwnerScope("acct-1234567890ab"))
        assertFalse(MobileAccountController.isValidOwnerScope("user:short"))
        assertFalse(MobileAccountController.isValidOwnerScope("user:" + "ABCDEF0123456789".repeat(4)))
        assertFalse(MobileAccountController.isValidOwnerScope("../guest"))

        fun fakeJwt(sub: String): String {
            val header = Base64.getUrlEncoder().withoutPadding()
                .encodeToString("""{"alg":"RS256","typ":"JWT"}""".toByteArray(StandardCharsets.UTF_8))
            val payload = Base64.getUrlEncoder().withoutPadding()
                .encodeToString("""{"sub":"$sub"}""".toByteArray(StandardCharsets.UTF_8))
            return "$header.$payload.sig"
        }

        val vaultA = InMemoryVault(
            OAuthSessionRecord(
                clientId = CycleKitAuthConstants.ANDROID_STATIC_CLIENT_ID,
                redirectUri = CycleKitAuthConstants.PRIMARY_REDIRECT_URI,
                accessToken = fakeJwt("rider-alice-001"),
                refreshToken = "cs_ort_alice",
                expiresAtEpochMs = 2_000_000_000_000L,
                scopes = CycleKitAuthConstants.DEFAULT_OAUTH_SCOPES,
                issuer = CycleKitAuthConstants.DEFAULT_OAUTH_API_ORIGIN,
            ),
        )
        val vaultB = InMemoryVault(
            OAuthSessionRecord(
                clientId = CycleKitAuthConstants.ANDROID_STATIC_CLIENT_ID,
                redirectUri = CycleKitAuthConstants.PRIMARY_REDIRECT_URI,
                accessToken = fakeJwt("rider-bob-002"),
                refreshToken = "cs_ort_bob",
                expiresAtEpochMs = 2_000_000_000_000L,
                scopes = CycleKitAuthConstants.DEFAULT_OAUTH_SCOPES,
                issuer = CycleKitAuthConstants.DEFAULT_OAUTH_API_ORIGIN,
            ),
        )

        val clientA = MobileOAuthClient(vault = vaultA)
        val controllerA = MobileAccountController(
            vault = vaultA,
            oauthClient = clientA,
            tokenRefresher = SingleFlightTokenRefresher(vaultA, clientA.createRefreshTransport()),
        )
        val clientB = MobileOAuthClient(vault = vaultB)
        val controllerB = MobileAccountController(
            vault = vaultB,
            oauthClient = clientB,
            tokenRefresher = SingleFlightTokenRefresher(vaultB, clientB.createRefreshTransport()),
        )

        val scopeA = controllerA.state.value.ownerScope
        val scopeB = controllerB.state.value.ownerScope
        assertTrue(MobileAccountController.isValidOwnerScope(scopeA))
        assertTrue(MobileAccountController.isValidOwnerScope(scopeB))
        assertEquals("user:${MobileAccountController.sha256Hex64("rider-alice-001")}", scopeA)
        assertEquals("user:${MobileAccountController.sha256Hex64("rider-bob-002")}", scopeB)
        assertNotEquals("Distinct users must NEVER collide to the same ownerScope", scopeA, scopeB)
    }
}
