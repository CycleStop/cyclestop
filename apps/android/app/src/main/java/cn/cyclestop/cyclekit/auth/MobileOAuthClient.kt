package cn.cyclestop.cyclekit.auth

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.browser.customtabs.CustomTabsClient
import androidx.browser.customtabs.CustomTabsIntent
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.FormBody
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.io.IOException
import java.net.URI
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import java.util.concurrent.TimeUnit

/**
 * Static first-party OAuth 2.1 PKCE client for CycleStop Android.
 *
 * Security invariants:
 * - Uses the static client registered for this distribution.
 * - Community callbacks use only the registered custom scheme.
 * - Enforces S256 PKCE + constant-time `state` CSRF verification.
 * - Refuses HTTP redirects on `/oauth/token` and `/oauth/revoke` to prevent token leakage.
 */
class MobileOAuthClient(
    private val vault: TokenVault,
    private val httpClient: OkHttpClient = defaultNoRedirectHttpClient(),
    private val platformOrigin: String = CycleKitAuthConstants.DEFAULT_OAUTH_PLATFORM_ORIGIN,
    private val apiOrigin: String = CycleKitAuthConstants.DEFAULT_OAUTH_API_ORIGIN,
    private val clientId: String = CycleKitAuthConstants.ANDROID_STATIC_CLIENT_ID,
    private val resource: String = CycleKitAuthConstants.DEFAULT_OAUTH_RESOURCE,
    private val scopes: List<String> = CycleKitAuthConstants.DEFAULT_OAUTH_SCOPES,
    private val clockMs: () -> Long = System::currentTimeMillis,
    private val secureRandom: SecureRandom = SecureRandom(),
) {
    private val stateLock = Any()
    private var generation = 0L
    private val community = clientId == CommunityOAuthConfig.CLIENT
    private var pendingRequest: PendingOAuthRequest? = null

    init {
        require(EmbeddedFetchAllowlist.normalizeAllowedOrigin(platformOrigin) != null) {
            "platformOrigin must be a valid HTTPS origin"
        }
        require(EmbeddedFetchAllowlist.normalizeAllowedOrigin(apiOrigin) != null) {
            "apiOrigin must be a valid HTTPS origin"
        }
        require(clientId == CycleKitAuthConstants.ANDROID_STATIC_CLIENT_ID)
        if (community) {
            require(platformOrigin == CommunityOAuthConfig.WEB && apiOrigin == CommunityOAuthConfig.API)
            require(resource == CommunityOAuthConfig.RESOURCE && scopes == CommunityOAuthConfig.scopes)
        }
    }

    fun getCurrentPendingRequest(): PendingOAuthRequest? = synchronized(stateLock) { pendingRequest }

    fun cancelPendingLogin() = synchronized(stateLock) {
        generation++
        pendingRequest = null
    }

    /**
     * Generates a fresh PKCE S256 pair and CSRF state, records the pending login, and
     * returns the full Platform `/oauth/authorize` URL to open in Custom Tabs / browser.
     */
    fun beginLogin(useFallbackRedirect: Boolean = false): PendingOAuthRequest {
        val pkce = generatePkcePair(secureRandom)
        val state = generateOAuthState(secureRandom)
        val redirectUri = if (useFallbackRedirect) {
            CycleKitAuthConstants.FALLBACK_REDIRECT_URI
        } else {
            CycleKitAuthConstants.PRIMARY_REDIRECT_URI
        }

        val queryParams = linkedMapOf(
            "response_type" to "code",
            "client_id" to clientId,
            "redirect_uri" to redirectUri,
            "scope" to scopes.joinToString(" "),
            "state" to state,
            "code_challenge" to pkce.codeChallenge,
            "code_challenge_method" to pkce.codeChallengeMethod,
            "resource" to resource,
        )
        val encodedQuery = queryParams.entries.joinToString("&") { (k, v) ->
            "${EmbeddedFetchAllowlist.urlEncode(k)}=${EmbeddedFetchAllowlist.urlEncode(v)}"
        }
        val normalizedPlatform = EmbeddedFetchAllowlist.normalizeAllowedOrigin(platformOrigin)!!
        val authorizeUrl = "$normalizedPlatform/oauth/authorize?$encodedQuery"

        val pending = PendingOAuthRequest(
            state = state,
            pkce = pkce,
            redirectUri = redirectUri,
            authorizeUrl = authorizeUrl,
            createdAtEpochMs = clockMs(),
        )
        synchronized(stateLock) {
            generation++
            pendingRequest = pending
        }
        return pending
    }

    /**
     * Validates an incoming App Link or custom scheme callback URI against the active
     * pending login request (exact redirect URI match + constant-time `state` check) and
     * exchanges the authorization code for tokens via `POST /oauth/token`.
     */
    suspend fun handleCallbackUri(callbackUriString: String): OAuthSessionRecord {
        val (pending, code, epoch) = synchronized(stateLock) {
            val current = pendingRequest ?: throw OAuthException(OAuthErrorCode.OAUTH_NO_PENDING_LOGIN)
            if (clockMs() - current.createdAtEpochMs !in 0L..600_000L) {
                pendingRequest = null
                throw OAuthException(OAuthErrorCode.OAUTH_NO_PENDING_LOGIN)
            }
            val parsed = parseCallbackUri(callbackUriString, current)
            pendingRequest = null
            Triple(current, parsed.code, generation)
        }
        val record = exchangeAuthorizationCode(code, pending.redirectUri, pending.pkce.codeVerifier)
        synchronized(stateLock) {
            if (generation != epoch) throw OAuthException(OAuthErrorCode.OAUTH_SESSION_REVOKED)
            vault.write(record)
        }
        return record
    }

    /**
     * Pure validation step for an incoming OAuth callback URI (verifies redirect base,
     * error parameter, constant-time `state`, and presence of `code`).
     */
    internal fun parseCallbackUri(
        callbackUriString: String,
        pending: PendingOAuthRequest,
    ): ValidatedCallback {
        if (!isAllowedCallbackUri(callbackUriString, pending.redirectUri)) {
            throw OAuthException(
                OAuthErrorCode.OAUTH_INVALID_URI,
                "Callback URI does not match expected redirect_uri",
            )
        }
        val uri = try {
            URI(callbackUriString)
        } catch (e: Exception) {
            throw OAuthException(OAuthErrorCode.OAUTH_INVALID_URI, "Malformed callback URI", e)
        }
        val params = EmbeddedFetchAllowlist.parseQueryParams(uri.rawQuery)
        if (uri.rawQuery.orEmpty().split('&').size != params.size) {
            throw OAuthException(OAuthErrorCode.OAUTH_INVALID_URI)
        }
        val returnedState = params["state"]
        if (returnedState.isNullOrEmpty() || !constantTimeEquals(returnedState, pending.state)) {
            throw OAuthException(OAuthErrorCode.OAUTH_STATE_MISMATCH, "OAuth state verification failed")
        }
        if ("error" in params) {
            cancelPendingLogin()
            throw OAuthException(OAuthErrorCode.OAUTH_CALLBACK_ERROR, "授权已取消")
        }
        val code = params["code"]?.trim()
        if (code.isNullOrEmpty()) {
            throw OAuthException(OAuthErrorCode.OAUTH_CALLBACK_MISSING_CODE, "Missing authorization code")
        }
        return ValidatedCallback(code = code, state = returnedState)
    }

    private suspend fun exchangeAuthorizationCode(
        code: String,
        redirectUri: String,
        codeVerifier: String,
    ): OAuthSessionRecord = withContext(Dispatchers.IO) {
        val normalizedApi = EmbeddedFetchAllowlist.normalizeAllowedOrigin(apiOrigin)!!
        val tokenUrl = "$normalizedApi/oauth/token"
        val formBody = FormBody.Builder()
            .add("grant_type", "authorization_code")
            .add("code", code)
            .add("redirect_uri", redirectUri)
            .add("client_id", clientId)
            .add("code_verifier", codeVerifier)
            .add("resource", resource)
            .build()

        val request = Request.Builder()
            .url(tokenUrl)
            .post(formBody)
            .header("Accept", "application/json")
            .build()

        val response = try {
            httpClient.newCall(request).execute()
        } catch (e: IOException) {
            throw OAuthException(
                OAuthErrorCode.OAUTH_TOKEN_EXCHANGE_FAILED,
                "Network error during token exchange",
                e,
            )
        }

        response.use { res ->
            if (res.code in 300..399) {
                throw OAuthException(OAuthErrorCode.OAUTH_REDIRECT_REFUSED, "Token endpoint redirected")
            }
            if (!res.isSuccessful) {
                throw OAuthException(
                    OAuthErrorCode.OAUTH_TOKEN_EXCHANGE_FAILED,
                    "Token exchange failed with HTTP ${res.code}",
                )
            }
            val rawBody = res.body?.string().orEmpty()
            val parsed = parseTokenResponse(rawBody)
                ?: throw OAuthException(
                    OAuthErrorCode.OAUTH_TOKEN_EXCHANGE_FAILED,
                    "Invalid token exchange response payload",
                )
            val refreshToken = parsed.refreshToken
                ?: throw OAuthException(
                    OAuthErrorCode.OAUTH_TOKEN_EXCHANGE_FAILED,
                    "Missing refresh_token in authorization_code exchange response",
                )
            if (community && parsed.scopes?.any { it !in scopes } == true) {
                throw OAuthException(OAuthErrorCode.OAUTH_TOKEN_EXCHANGE_FAILED)
            }
            val stableUserSubject = parsed.userSubject
                ?: MobileAccountController.extractUserSubjectFromJwt(parsed.accessToken)
                ?: "opaque:${MobileAccountController.sha256Hex64("$normalizedApi|$clientId|$refreshToken")}"
            val record = OAuthSessionRecord(
                clientId = clientId,
                redirectUri = redirectUri,
                accessToken = parsed.accessToken,
                refreshToken = refreshToken,
                expiresAtEpochMs = clockMs() + parsed.expiresInSeconds * 1000L,
                scopes = parsed.scopes ?: scopes,
                issuer = if (community) CommunityOAuthConfig.ISSUER else normalizedApi,
                userSubject = stableUserSubject,
            )
            if (!community) return@withContext record
            try {
                record.copy(userSubject = CommunityAdmission.check(httpClient, record.accessToken))
            } catch (e: OAuthException) {
                if (e.code != OAuthErrorCode.OAUTH_SESSION_REVOKED) throw e
                val next = createRefreshTransport().refresh(record.copy(userSubject = null)) as? RefreshTokenResult.Success
                    ?: throw OAuthException(OAuthErrorCode.OAUTH_SESSION_REVOKED)
                record.copy(accessToken = next.accessToken, refreshToken = requireNotNull(next.refreshToken),
                    userSubject = next.userSubject, expiresAtEpochMs = clockMs() + next.expiresInSeconds * 1000L,
                    scopes = next.scopes ?: record.scopes)
            }
        }
    }

    /**
     * Returns a `TokenRefreshTransport` backed by `POST /oauth/token` (`grant_type=refresh_token`)
     * for use with `SingleFlightTokenRefresher`.
     */
    fun createRefreshTransport(): TokenRefreshTransport = TokenRefreshTransport { session ->
        withContext(Dispatchers.IO) {
            val normalizedApi = EmbeddedFetchAllowlist.normalizeAllowedOrigin(apiOrigin)!!
            val tokenUrl = "$normalizedApi/oauth/token"
            val formBody = FormBody.Builder()
                .add("grant_type", "refresh_token")
                .add("refresh_token", session.refreshToken)
                .add("client_id", session.clientId)
                .add("resource", resource)
                .build()

            val request = Request.Builder()
                .url(tokenUrl)
                .post(formBody)
                .header("Accept", "application/json")
                .build()

            val response = try {
                httpClient.newCall(request).execute()
            } catch (e: IOException) {
                return@withContext RefreshTokenResult.TransientFailure("Network error during token refresh")
            }

            response.use { res ->
                when {
                    res.code in 300..399 -> RefreshTokenResult.RedirectRefused
                    res.code == 400 || res.code == 401 -> RefreshTokenResult.SessionRevoked
                    !res.isSuccessful -> RefreshTokenResult.TransientFailure("HTTP ${res.code}")
                    else -> {
                        val rawBody = res.body?.string().orEmpty()
                        val parsed = parseTokenResponse(rawBody)
                        if (parsed == null) {
                            RefreshTokenResult.TransientFailure("Invalid token refresh response")
                        } else {
                            val subject = if (community) {
                                if (parsed.refreshToken == null || parsed.refreshToken == session.refreshToken ||
                                    parsed.scopes?.any { it !in scopes } == true) return@withContext RefreshTokenResult.SessionRevoked
                                val admitted = try {
                                    CommunityAdmission.check(httpClient, parsed.accessToken)
                                } catch (_: OAuthException) {
                                    return@withContext RefreshTokenResult.SessionRevoked
                                }
                                if (session.userSubject != null && session.userSubject != admitted) {
                                    return@withContext RefreshTokenResult.SessionRevoked
                                }
                                admitted
                            } else parsed.userSubject
                            RefreshTokenResult.Success(
                                accessToken = parsed.accessToken,
                                refreshToken = parsed.refreshToken,
                                expiresInSeconds = parsed.expiresInSeconds,
                                scopes = parsed.scopes,
                                userSubject = subject,
                            )
                        }
                    }
                }
            }
        }
    }

    sealed interface RevokeOutcome {
        data object NoActiveSession : RevokeOutcome
        data object RevokedRemotely : RevokeOutcome
        data class LocalClearedOnly(val reason: String) : RevokeOutcome
    }

    /**
     * Atomically clears the encrypted Keystore vault and performs best-effort refresh token revocation.
     */
    suspend fun logout() {
        logoutWithOutcome()
    }

    /**
     * Atomically clears the encrypted Keystore vault first (guaranteeing privacy even when offline),
     * then sends `POST /oauth/revoke` with `token` + `client_id`.
     */
    suspend fun logoutWithOutcome(): RevokeOutcome {
        cancelPendingLogin()
        val existing = runCatching { vault.read() }.getOrNull()
        vault.clear()
        if (existing == null) return RevokeOutcome.NoActiveSession

        return withContext(Dispatchers.IO) {
            val normalizedApi = EmbeddedFetchAllowlist.normalizeAllowedOrigin(apiOrigin)
                ?: return@withContext RevokeOutcome.LocalClearedOnly("Invalid API origin")
            val revokeUrl = "$normalizedApi/oauth/revoke"
            val effectiveClientId = existing.clientId.ifBlank { CycleKitAuthConstants.ANDROID_STATIC_CLIENT_ID }
            val formBody = FormBody.Builder()
                .add("token", existing.refreshToken)
                .add("token_type_hint", "refresh_token")
                .add("client_id", effectiveClientId)
                .build()
            val request = Request.Builder()
                .url(revokeUrl)
                .post(formBody)
                .header("Accept", "application/json")
                .build()
            val revokeClient = httpClient.newBuilder()
                .callTimeout(REVOKE_TIMEOUT_SECONDS, TimeUnit.SECONDS)
                .build()
            try {
                revokeClient.newCall(request).execute().use { res ->
                    when {
                        res.code in 300..399 -> RevokeOutcome.LocalClearedOnly("Redirect refused (HTTP ${res.code})")
                        res.isSuccessful -> RevokeOutcome.RevokedRemotely
                        else -> RevokeOutcome.LocalClearedOnly("HTTP ${res.code}")
                    }
                }
            } catch (e: IOException) {
                RevokeOutcome.LocalClearedOnly("Network error during revoke")
            }
        }
    }

    internal data class ValidatedCallback(
        val code: String,
        val state: String,
    )

    private data class ParsedTokenResponse(
        val accessToken: String,
        val refreshToken: String?,
        val expiresInSeconds: Long,
        val scopes: List<String>?,
        val userSubject: String?,
    )

    private fun parseTokenResponse(rawJson: String): ParsedTokenResponse? {
        val obj = try {
            JSONObject(rawJson)
        } catch (_: Exception) {
            return null
        }
        val accessToken = obj.optString("access_token", "")
        if (!TokenRedactor.isSafeHeaderToken(accessToken)) return null

        val rawRefresh = obj.optString("refresh_token", "")
        val refreshToken = rawRefresh.takeIf { TokenRedactor.isSafeHeaderToken(it) }

        val rawExpires = obj.optLong("expires_in", -1L)
        val expiresInSeconds = if (rawExpires > 0L) {
            rawExpires
        } else {
            CycleKitAuthConstants.DEFAULT_ACCESS_TOKEN_TTL_SECONDS
        }

        val rawScope = obj.optString("scope", "").trim()
        val scopes = if (rawScope.isNotEmpty()) {
            rawScope.split(Regex("""\s+""")).filter { it.isNotEmpty() }
        } else {
            null
        }
        val userSubject = extractUserSubjectFromTokenPayload(obj, accessToken)
        return ParsedTokenResponse(
            accessToken = accessToken,
            refreshToken = refreshToken,
            expiresInSeconds = expiresInSeconds,
            scopes = scopes,
            userSubject = userSubject,
        )
    }

    private fun extractUserSubjectFromTokenPayload(
        obj: JSONObject,
        accessToken: String,
    ): String? {
        val directKeys = listOf("sub", "user_id", "userId", "account_id", "accountId")
        for (key in directKeys) {
            val value = obj.optString(key, "").trim()
            if (value.isNotEmpty() && value != "null") return value
        }
        val userObj = obj.optJSONObject("user")
        if (userObj != null) {
            for (key in listOf("sub", "id", "user_id", "userId")) {
                val value = userObj.optString(key, "").trim()
                if (value.isNotEmpty() && value != "null") return value
            }
        }
        val idToken = obj.optString("id_token", "").trim()
        if (idToken.isNotEmpty()) {
            MobileAccountController.extractUserSubjectFromJwt(idToken)?.let { return it }
        }
        return MobileAccountController.extractUserSubjectFromJwt(accessToken)
    }

    companion object {
        private const val HTTP_TIMEOUT_SECONDS = 15L
        private const val REVOKE_TIMEOUT_SECONDS = 5L
        private val SUPPORTED_REDIRECT_URIS = setOf(
            CycleKitAuthConstants.PRIMARY_REDIRECT_URI,
            CycleKitAuthConstants.FALLBACK_REDIRECT_URI,
        )

        fun defaultNoRedirectHttpClient(): OkHttpClient = OkHttpClient.Builder()
            .followRedirects(false)
            .followSslRedirects(false)
            .connectTimeout(HTTP_TIMEOUT_SECONDS, TimeUnit.SECONDS)
            .readTimeout(HTTP_TIMEOUT_SECONDS, TimeUnit.SECONDS)
            .writeTimeout(HTTP_TIMEOUT_SECONDS, TimeUnit.SECONDS)
            .callTimeout(HTTP_TIMEOUT_SECONDS, TimeUnit.SECONDS)
            .build()

        /**
         * Generates RFC 7636 PKCE S256 verifier (32 random bytes -> 43-char base64url)
         * and SHA-256 base64url challenge without padding.
         */
        fun generatePkcePair(random: SecureRandom = SecureRandom()): PkcePair {
            val verifierBytes = ByteArray(32)
            random.nextBytes(verifierBytes)
            val codeVerifier = base64UrlNoPadding(verifierBytes)
            val digest = MessageDigest.getInstance("SHA-256")
                .digest(codeVerifier.toByteArray(StandardCharsets.US_ASCII))
            val codeChallenge = base64UrlNoPadding(digest)
            return PkcePair(
                codeVerifier = codeVerifier,
                codeChallenge = codeChallenge,
                codeChallengeMethod = "S256",
            )
        }

        /**
         * Verifies a PKCE S256 verifier against a challenge in constant time.
         */
        fun verifyPkceS256(codeVerifier: String, expectedCodeChallenge: String): Boolean {
            if (codeVerifier.length !in 43..128) return false
            val digest = MessageDigest.getInstance("SHA-256")
                .digest(codeVerifier.toByteArray(StandardCharsets.US_ASCII))
            val computed = base64UrlNoPadding(digest)
            return constantTimeEquals(computed, expectedCodeChallenge)
        }

        fun generateOAuthState(random: SecureRandom = SecureRandom()): String {
            val stateBytes = ByteArray(32)
            random.nextBytes(stateBytes)
            return base64UrlNoPadding(stateBytes)
        }

        fun constantTimeEquals(a: String, b: String): Boolean {
            val bytesA = a.toByteArray(StandardCharsets.UTF_8)
            val bytesB = b.toByteArray(StandardCharsets.UTF_8)
            if (bytesA.size != bytesB.size) return false
            return MessageDigest.isEqual(bytesA, bytesB)
        }

        fun isCycleKitOAuthCallbackUri(candidate: String?): Boolean {
            if (candidate.isNullOrEmpty()) return false
            if ('#' in candidate || candidate.substringBefore('?') !in SUPPORTED_REDIRECT_URIS) return false
            val base = stripQueryAndFragment(candidate) ?: return false
            return base in SUPPORTED_REDIRECT_URIS
        }

        internal fun isAllowedCallbackUri(candidate: String, expectedRedirectUri: String): Boolean {
            if (expectedRedirectUri !in SUPPORTED_REDIRECT_URIS) return false
            if ('#' in candidate || candidate.substringBefore('?') !in SUPPORTED_REDIRECT_URIS) return false
            val base = stripQueryAndFragment(candidate) ?: return false
            if (base == expectedRedirectUri) return true
            // When App Links verification is not active (e.g. domestic ROMs such as ColorOS),
            // `https://auth.example.invalid/oauth/mobile/callback` renders a fallback page whose
            // "返回 CycleStop" button hands off `code` + `state` via our static first-party
            // custom scheme `cn.cyclestop.cyclekit://oauth/callback`. Token exchange still submits
            // the original `expectedRedirectUri` (PRIMARY_REDIRECT_URI) alongside PKCE `code_verifier`.
            return expectedRedirectUri == CycleKitAuthConstants.PRIMARY_REDIRECT_URI &&
                base == CycleKitAuthConstants.FALLBACK_REDIRECT_URI
        }

        private fun stripQueryAndFragment(raw: String): String? {
            val uri = try {
                URI(raw)
            } catch (_: Exception) {
                return null
            }
            if (!uri.rawUserInfo.isNullOrEmpty() || !uri.rawFragment.isNullOrEmpty()) return null
            val scheme = uri.scheme?.lowercase() ?: return null
            val host = uri.host?.lowercase() ?: return null
            val path = uri.rawPath.orEmpty()
            val portPart = when (uri.port) {
                -1 -> ""
                443 -> if (scheme == "https") "" else ":443"
                else -> ":${uri.port}"
            }
            return "$scheme://$host$portPart$path"
        }

        private fun base64UrlNoPadding(bytes: ByteArray): String =
            Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
    }
}

/**
 * Dynamic Custom Tabs launcher with automatic fallback to `Intent.ACTION_VIEW` for
 * domestic Android tablets (ColorOS / HarmonyOS / HyperOS) that do not ship Chrome.
 */
object BrowserAuthLauncher {
    data class DetectionResult(
        val customTabsPackage: String?,
        val mode: BrowserLaunchMode,
    )

    sealed interface LaunchResult {
        data class Launched(val mode: BrowserLaunchMode) : LaunchResult
        data class Failed(val reason: String, val cause: Throwable? = null) : LaunchResult
    }

    fun detect(context: Context): DetectionResult {
        val pkg = runCatching {
            CustomTabsClient.getPackageName(context, null)
        }.getOrNull()
        return if (!pkg.isNullOrBlank()) {
            DetectionResult(customTabsPackage = pkg, mode = BrowserLaunchMode.CUSTOM_TABS)
        } else {
            DetectionResult(customTabsPackage = null, mode = BrowserLaunchMode.SYSTEM_BROWSER_FALLBACK)
        }
    }

    /**
     * Launches an HTTPS URL in Chrome Custom Tabs when available, or falls back to
     * `Intent.ACTION_VIEW` system browser otherwise.
     *
     * Never crashes if no browser is installed or able to handle the intent; returns
     * `LaunchResult.Failed` instead.
     */
    fun launch(context: Context, url: String): LaunchResult {
        val detection = detect(context)
        return launchWithInvoker(
            url = url,
            customTabsPackage = detection.customTabsPackage,
            launchCustomTabs = { pkg ->
                val uri = Uri.parse(url)
                val customTabsIntent = CustomTabsIntent.Builder()
                    .setShowTitle(true)
                    .build()
                customTabsIntent.intent.setPackage(pkg)
                if (context !is android.app.Activity) {
                    customTabsIntent.intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                customTabsIntent.launchUrl(context, uri)
            },
            launchSystemBrowser = {
                val uri = Uri.parse(url)
                val fallbackIntent = Intent(Intent.ACTION_VIEW, uri).apply {
                    addCategory(Intent.CATEGORY_BROWSABLE)
                    if (context !is android.app.Activity) {
                        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    }
                }
                context.startActivity(fallbackIntent)
            },
        )
    }

    internal fun launchWithInvoker(
        url: String,
        customTabsPackage: String?,
        launchCustomTabs: (String) -> Unit,
        launchSystemBrowser: () -> Unit,
    ): LaunchResult {
        if (!EmbeddedFetchAllowlist.isAllowedHttpsExternalUrl(url)) {
            return LaunchResult.Failed("Refusing to launch non-HTTPS external URL")
        }
        if (!customTabsPackage.isNullOrBlank()) {
            try {
                launchCustomTabs(customTabsPackage)
                return LaunchResult.Launched(BrowserLaunchMode.CUSTOM_TABS)
            } catch (_: ActivityNotFoundException) {
                // Fall through to system browser fallback below.
            } catch (_: SecurityException) {
                // Fall through to system browser fallback below.
            }
        }

        return try {
            launchSystemBrowser()
            LaunchResult.Launched(BrowserLaunchMode.SYSTEM_BROWSER_FALLBACK)
        } catch (e: ActivityNotFoundException) {
            LaunchResult.Failed("No browser application available to open external URL", e)
        } catch (e: SecurityException) {
            LaunchResult.Failed("System refused browser intent launch", e)
        }
    }
}
