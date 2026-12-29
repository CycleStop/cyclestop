package cn.cyclestop.cyclekit.auth

import cn.cyclestop.cyclekit.BuildConfig
import cn.cyclestop.cyclekit.catalog.*
import cn.cyclestop.cyclekit.cloud.*
import cn.cyclestop.cyclekit.ui.theme.CycleKitPreferencesStore
import kotlinx.coroutines.runBlocking
import okhttp3.*
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import java.io.File
import java.io.IOException
import java.nio.file.Files

class CommunityContractTest {
    private val cfg = CommunityOAuthConfig
    private val admission = """{"userId":"1001","displayName":"Rider","status":"ACTIVE","mainAccess":true,"authKind":"community_oauth","clientId":"${cfg.CLIENT}","clientCategory":"community","effectivePlanKey":"free","features":{"mcp.personal_data.read":true}}"""
    private val profile = """{"athleteId":"2002","version":"18446744073709551615","timezone":"Asia/Shanghai","birthDate":null,"heightCm":null,"weightKg":70,"sex":null,"ftp":180,"ftpSource":"manual","restingHr":null,"maxHr":null,"lthr":null,"powerZoneModel":null,"powerZones":[],"heartRateZoneModel":null,"heartRateZones":[],"createdAt":"2026-01-02T00:00:00Z","updatedAt":"2026-01-02T00:00:00Z"}"""

    private class Vault : TokenVault {
        var record: OAuthSessionRecord? = null
        override fun read() = record
        override fun write(record: OAuthSessionRecord) { this.record = record }
        override fun clear() { record = null }
    }

    private fun fake(handler: (Request) -> Pair<Int, String>) =
        MobileOAuthClient.defaultNoRedirectHttpClient().newBuilder().addInterceptor(CommunityTransport())
            .addInterceptor { chain ->
                val req = chain.request()
                val (status, data) = handler(req)
                Response.Builder().request(req).code(status).protocol(Protocol.HTTP_1_1)
                    .message("fixture").header("Retry-After", "60").body(data.toResponseBody()).build()
            }.build()

    @Test fun strictAdmissionAndProfile() {
        assertEquals("1001", CommunityAdmission.subject(JSONObject(admission)))
        val result = CommunityAdmission.profile(JSONObject(profile), "1001")!!
        assertEquals("2002", result.athleteId)
        assertNull(CommunityAdmission.profile(JSONObject(profile), null))
        assertNull(CommunityAdmission.profile(JSONObject(profile).put("userId", "3003"), "1001"))
        assertEquals("1001", result.userId)
        assertEquals("18446744073709551615", result.wireVersion)
        for (bad in listOf(1, "01", "0", "abc", "-1", "18446744073709551616")) {
            assertNull(CommunityAdmission.subject(JSONObject(admission).put("userId", bad)))
            for (key in listOf("userId", "athleteId", "version")) {
                assertNull(CommunityAdmission.profile(JSONObject(profile).put(key, bad), "1001"))
            }
        }
        for (key in listOf("mainAccess", "authKind", "clientCategory", "status", "clientId")) {
            assertNull(CommunityAdmission.subject(JSONObject(admission).put(key, "wrong")))
        }
    }

    @Test fun exactAuthorizationOneTimeStateAndRotation() = runBlocking {
        assumeTrue(BuildConfig.IS_DEMO_PACK_MODE)
        val vault = Vault()
        var exchanges = 0
        var admissions = 0
        var revoke = false
        val http = fake { req ->
            assertEquals(cfg.API, req.url.toString().substringBefore(req.url.encodedPath))
            when (req.url.encodedPath) {
                "/oauth/token" -> {
                    val form = req.body as FormBody
                    val fields = (0 until form.size).associate { form.name(it) to form.value(it) }
                    assertEquals(cfg.CLIENT, fields["client_id"])
                    assertEquals(cfg.API + "/community", fields["resource"])
                    assertNull(fields["client_secret"])
                    exchanges++
                    200 to """{"access_token":"a$exchanges","refresh_token":"r$exchanges","expires_in":3600}"""
                }
                "/v1/me/admission" -> {
                    assertEquals("POST", req.method)
                    assertEquals("{}", Buffer().also { req.body!!.writeTo(it) }.readUtf8())
                    if (++admissions == 1) 401 to "{}" else 200 to admission
                }
                "/v1/me/profile" -> {
                    assertEquals("GET", req.method)
                    200 to profile
                }
                "/oauth/revoke" -> {
                    assertNull(vault.read())
                    revoke = true
                    200 to "{}"
                }
                else -> error("unexpected route")
            }
        }
        val oauth = MobileOAuthClient(vault, http)
        val first = oauth.beginLogin()
        val pending = oauth.beginLogin()
        assertNotEquals(first.state, pending.state)
        assertNotEquals(first.pkce.codeVerifier, pending.pkce.codeVerifier)
        val url = pending.authorizeUrl.toHttpUrl()
        assertEquals(cfg.WEB + "/oauth/authorize", pending.authorizeUrl.substringBefore('?'))
        assertEquals(setOf("client_id", "redirect_uri", "response_type", "code_challenge",
            "code_challenge_method", "state", "scope", "resource"), url.queryParameterNames)
        assertEquals("cn.cyclestop.cyclekit://oauth/callback", url.queryParameter("redirect_uri"))
        assertEquals("code", url.queryParameter("response_type"))
        assertEquals("S256", url.queryParameter("code_challenge_method"))
        assertTrue(MobileOAuthClient.verifyPkceS256(pending.pkce.codeVerifier, url.queryParameter("code_challenge")!!))
        assertEquals(cfg.API + "/community", url.queryParameter("resource"))
        assertEquals(cfg.scopes, url.queryParameter("scope")!!.split(" "))
        val callback = "${cfg.REDIRECT}?state=${pending.state}&code=fixture"
        for (invalid in listOf(callback.replace("callback", "callback/"), callback + "#fragment",
            callback.replace(pending.state, first.state), callback + "&state=other")) {
            assertTrue(runCatching { oauth.handleCallbackUri(invalid) }.isFailure)
        }
        assertEquals(0, exchanges)
        val record = oauth.handleCallbackUri(callback)
        assertEquals(cfg.API + "/oauth", record.issuer)
        assertEquals("1001", record.userSubject)
        assertEquals("r2", record.refreshToken)
        assertTrue(runCatching { oauth.handleCallbackUri(callback) }.isFailure)
        val refresher = SingleFlightTokenRefresher(vault, oauth.createRefreshTransport())
        val client = AccountProfileClient(refresher, http, cfg.API, community = true, allowedOrigins = setOf(cfg.API))
        assertEquals("1001", client.fetchSessionBootstrap().getOrThrow().userId)
        assertEquals("a3", refresher.getValidAccessToken(true))
        assertEquals("r3", vault.read()!!.refreshToken)
        oauth.logoutWithOutcome()
        assertTrue(revoke)
        assertNull(vault.read())
    }

    @Test fun deniesWrongEndpointsAndRespectsBackoff() {
        var count = 0
        val http = fake { count++; 429 to "{}" }
        fun request(url: String) = http.newCall(Request.Builder().url(url).build()).execute().use { it.code }
        for (url in listOf(cfg.WEB + "/v1/me/profile", cfg.API + "/platform/api/v1/session/bootstrap",
            cfg.API + "/platform/api/v1/main/account/profile", cfg.API + "/billing")) {
            assertThrows(IOException::class.java) { request(url) }
        }
        assertEquals(429, request(cfg.API + "/v1/me/profile"))
        assertThrows(IOException::class.java) { request(cfg.API + "/v1/me/profile") }
        assertEquals(1, count)
    }

    @Test fun ownerGuards() = runBlocking {
        val a = "user:" + "a".repeat(64)
        val b = "user:" + "b".repeat(64)
        assertNotEquals(CycleKitPreferencesStore.storageName(a), CycleKitPreferencesStore.storageName(b))
        val root = Files.createTempDirectory("scope").toFile()
        try {
            val file = File(root, "users/${a.substringAfter(':')}/activity-results/ride.fit")
            file.parentFile!!.mkdirs()
            file.writeText("fixture")
            val vault = Vault()
            val http = fake { error("unexpected network") }
            val refresher = SingleFlightTokenRefresher(vault, MobileOAuthClient(vault, http).createRefreshTransport())
            val transport = OkHttpFitUploadTransport(http, refresher, session = { b to 2L }, dataRoot = root)
            assertTrue(transport.upload(file, "fixture") is FitUploadOutcome.PermanentFailure)
            val today = TodayStatusAndScheduleClient(refresher, File(root, "cache"), session = { b to 2L })
            assertTrue(today.refresh(a).isFailure)
            assertNull(today.state.value)
        } finally {
            root.deleteRecursively()
        }
    }

    @Test fun deniedAdmissionAndCancelledExchangeNeverPublishCredentials() = runBlocking {
        assumeTrue(BuildConfig.IS_DEMO_PACK_MODE)
        for (scenario in listOf("forbidden", "cancel", "wrong-client", "changed-user")) {
            val vault = Vault()
            var exchanges = 0
            lateinit var client: MobileOAuthClient
            val http = fake { req ->
                when (req.url.encodedPath) {
                    "/oauth/token" -> {
                        exchanges++
                        200 to """{"access_token":"a$exchanges","refresh_token":"r$exchanges","expires_in":3600}"""
                    }
                    "/v1/me/admission" -> when (scenario) {
                        "forbidden" -> 403 to """{"code":"DEV_ADMISSION_DENIED"}"""
                        "wrong-client" -> 200 to JSONObject(admission).put("clientId", "other").toString()
                        "cancel" -> {
                            client.cancelPendingLogin()
                            200 to admission
                        }
                        else -> 200 to JSONObject(admission).put("userId", if (exchanges == 1) "1001" else "1002").toString()
                    }
                    else -> error("no fallback allowed")
                }
            }
            client = MobileOAuthClient(vault, http)
            val pending = client.beginLogin()
            val result = runCatching { client.handleCallbackUri("${cfg.REDIRECT}?state=${pending.state}&code=fixture") }
            if (scenario == "changed-user") {
                assertTrue(result.isSuccess)
                val refresher = SingleFlightTokenRefresher(vault, client.createRefreshTransport())
                assertTrue(runCatching { refresher.getValidAccessToken(true) }.isFailure)
                assertEquals(2, exchanges)
            } else {
                assertTrue(result.isFailure)
                assertEquals(1, exchanges)
            }
            assertNull(vault.read())
        }
    }

    @Test fun explicitUploadAndScheduleUseApiAndFenceLateCompletion() = runBlocking {
        assumeTrue(BuildConfig.IS_DEMO_PACK_MODE)
        val root = Files.createTempDirectory("owner").toFile()
        try {
            val vault = Vault()
            vault.write(OAuthSessionRecord(cfg.CLIENT, cfg.REDIRECT, "fixture", "refresh", Long.MAX_VALUE,
                cfg.scopes, cfg.ISSUER, "1001"))
            val hash = MobileAccountController.sha256Hex64("1001")
            val owner = "user:$hash"
            var active = owner to 1L
            var uploads = 0
            val paths = mutableListOf<String>()
            val http = fake { req ->
                assertTrue(req.url.toString().startsWith(cfg.API + "/"))
                paths.add(req.url.encodedPath)
                when (req.url.encodedPath) {
                    "/platform/api/v1/main/activity-fit-uploads" -> {
                        assertEquals("POST", req.method)
                        val parts = (req.body as MultipartBody).parts
                        val source = parts.single { it.headers?.get("Content-Disposition")?.contains("uploadSource") == true }
                        assertEquals("community", Buffer().also { source.body.writeTo(it) }.readUtf8())
                        uploads++
                        200 to """{"activityId":"123"}"""
                    }
                    "/platform/api/v1/main/day-training" -> 200 to "{}"
                    "/platform/api/v1/main/planned-workouts" -> {
                        active = "guest" to 2L
                        200 to """{"items":[]}"""
                    }
                    else -> error("unexpected path")
                }
            }
            val refresher = SingleFlightTokenRefresher(vault, MobileOAuthClient(vault, http).createRefreshTransport())
            val file = File(root, "users/$hash/activity-results/ride.fit")
            file.parentFile!!.mkdirs()
            file.writeText("fixture")
            val upload = OkHttpFitUploadTransport(http, refresher, session = { active }, dataRoot = root)
            assertEquals(0, uploads)
            assertTrue(upload.upload(file, "fixture") is FitUploadOutcome.Uploaded)
            assertEquals(1, uploads)
            val cache = File(root, "today")
            val today = TodayStatusAndScheduleClient(refresher, cache, session = { active }, httpClient = http, platformOrigin = cfg.API)
            assertTrue(today.refresh(owner).isFailure)
            assertEquals(3, paths.size)
            assertFalse(cache.exists())
            assertNull(today.state.value)
        } finally {
            root.deleteRecursively()
        }
    }

    @Test fun missingOrChangedAdmissionRejectsProfile() = runBlocking {
        val vault = Vault()
        var requests = 0
        val http = fake {
            requests++
            vault.write(vault.read()!!.copy(userSubject = "3003"))
            200 to profile
        }
        val refresher = SingleFlightTokenRefresher(vault, TokenRefreshTransport { error("unexpected rotation") })
        val client = AccountProfileClient(refresher, http, cfg.API, community = true, allowedOrigins = setOf(cfg.API))
        val input = OAuthSessionRecord(cfg.CLIENT, cfg.REDIRECT, "fixture", "refresh", Long.MAX_VALUE, cfg.scopes, cfg.ISSUER)
        vault.write(input)
        assertTrue(client.fetchSessionBootstrap().isFailure)
        assertEquals(0, requests)
        vault.write(input.copy(userSubject = "1001"))
        assertTrue(client.fetchSessionBootstrap().isFailure)
        assertEquals(1, requests)
    }
}
