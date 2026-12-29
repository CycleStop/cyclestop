package cn.cyclestop.cyclekit.auth

import cn.cyclestop.cyclekit.Distribution

import cn.cyclestop.cyclekit.BuildConfig

/**
 * Shared constants, immutable data models, and safe redaction utilities for
 * CycleStop mobile OAuth 2.1 PKCE and M-Auth-B embedded WebView auth.
 *
 * Security invariants:
 * - Static first-party client_id only, never open DCR.
 * - Raw `cs_oat_*` access tokens and `cs_ort_*` refresh tokens MUST NEVER appear in
 *   `toString()`, logs, WebView JavaScript, DOM storage, or cookies.
 */
object CycleKitAuthConstants {
    val DEFAULT_OAUTH_PLATFORM_ORIGIN = Distribution.ISSUER
    val DEFAULT_OAUTH_API_ORIGIN = Distribution.API
    val DEFAULT_OAUTH_RESOURCE = if (BuildConfig.IS_DEMO_PACK_MODE) CommunityOAuthConfig.RESOURCE else "${Distribution.API}/mcp"

    /** Static first-party OAuth 2.1 public client_id provisioned on Platform. */
    const val ANDROID_STATIC_CLIENT_ID = Distribution.CLIENT

    /** Primary App Links callback URI (verified via .well-known/assetlinks.json). */
    const val PRIMARY_REDIRECT_URI = Distribution.REDIRECT

    /** Fallback custom scheme callback URI (bound strictly to ANDROID_STATIC_CLIENT_ID). */
    const val FALLBACK_REDIRECT_URI = "${Distribution.PACKAGE}://oauth/callback"

    /** Intervals.icu OAuth callback path handled via App Links handoff into embedded WebView. */
    const val INTERVALS_CALLBACK_PATH = "/me/data-sources/intervals/callback"

    /** Embedded Platform default entry URL for M0/tablet prototype. */
    val DEFAULT_EMBEDDED_PLATFORM_URL = "${Distribution.ISSUER}/?embed=ipad"

    /** Proactive single-flight token refresh lead time (120 seconds). */
    const val DEFAULT_REFRESH_SKEW_MS = 120_000L

    /** Default access token TTL fallback if server omits expires_in (24h). */
    const val DEFAULT_ACCESS_TOKEN_TTL_SECONDS = 24L * 60L * 60L

    /** WebMessageListener JavaScript object name injected on https://auth.example.invalid only. */
    const val WEB_MESSAGE_BRIDGE_NAME = Distribution.BRIDGE

    val DEFAULT_OAUTH_SCOPES = Distribution.scopes
}

enum class OAuthErrorCode {
    OAUTH_STATE_MISMATCH,
    OAUTH_CALLBACK_ERROR,
    OAUTH_CALLBACK_MISSING_CODE,
    OAUTH_NO_PENDING_LOGIN,
    OAUTH_REDIRECT_REFUSED,
    OAUTH_TOKEN_EXCHANGE_FAILED,
    OAUTH_SESSION_REVOKED,
    OAUTH_REFRESH_UNAVAILABLE,
    OAUTH_INVALID_URI,
}

class OAuthException(
    val code: OAuthErrorCode,
    message: String? = null,
    cause: Throwable? = null,
) : Exception(message ?: code.name, cause)

data class PkcePair(
    val codeVerifier: String,
    val codeChallenge: String,
    val codeChallengeMethod: String = "S256",
) {
    override fun toString(): String =
        "PkcePair(codeVerifier=[REDACTED], codeChallenge=$codeChallenge, method=$codeChallengeMethod)"
}

data class PendingOAuthRequest(
    val state: String,
    val pkce: PkcePair,
    val redirectUri: String,
    val authorizeUrl: String,
    val createdAtEpochMs: Long,
) {
    override fun toString(): String =
        "PendingOAuthRequest(redirectUri=$redirectUri, stateLen=${state.length}, createdAt=$createdAtEpochMs)"
}

data class OAuthSessionRecord(
    val clientId: String,
    val redirectUri: String,
    val accessToken: String,
    val refreshToken: String,
    val expiresAtEpochMs: Long,
    val scopes: List<String>,
    val issuer: String,
    val userSubject: String? = null,
) {
    fun toSanitizedStatus(
        nowEpochMs: Long = System.currentTimeMillis(),
        refreshSkewMs: Long = CycleKitAuthConstants.DEFAULT_REFRESH_SKEW_MS,
    ): SanitizedTokenStatus {
        val remainingMs = expiresAtEpochMs - nowEpochMs
        val remainingSeconds = remainingMs / 1000L
        return SanitizedTokenStatus(
            hasSession = true,
            clientId = clientId,
            tokenFormatHint = TokenRedactor.formatTokenHint(accessToken),
            expiresAtEpochMs = expiresAtEpochMs,
            remainingSeconds = remainingSeconds,
            isExpired = remainingMs <= 0L,
            needsPreRefresh = remainingMs <= refreshSkewMs,
            scopes = scopes,
            issuer = issuer,
        )
    }

    override fun toString(): String =
        "OAuthSessionRecord(clientId=$clientId, issuer=$issuer, accessToken=[REDACTED], " +
            "refreshToken=[REDACTED], expiresAt=$expiresAtEpochMs, scopes=${scopes.size})"
}

data class SanitizedTokenStatus(
    val hasSession: Boolean,
    val clientId: String? = null,
    val tokenFormatHint: String? = null,
    val expiresAtEpochMs: Long? = null,
    val remainingSeconds: Long? = null,
    val isExpired: Boolean = false,
    val needsPreRefresh: Boolean = false,
    val scopes: List<String> = emptyList(),
    val issuer: String? = null,
)

enum class BrowserLaunchMode {
    CUSTOM_TABS,
    SYSTEM_BROWSER_FALLBACK,
}

object TokenRedactor {
    private val SENSITIVE_TOKEN_RE = Regex(
        """(?i)(Bearer\s+[^\s"']+|cs_(?:oat|ort|pat|oac|ocs)_[A-Za-z0-9._-]+)"""
    )
    private val CONTROL_CHAR_RE = Regex("""[\r\n\u0000]""")

    fun isSafeHeaderToken(token: String?): Boolean =
        !token.isNullOrEmpty() && !CONTROL_CHAR_RE.containsMatchIn(token)

    /**
     * Produces a non-secret format indicator (e.g. "cs_oat_•••• (redacted)") without
     * ever exposing any random entropy bytes from the token.
     */
    fun formatTokenHint(token: String): String = when {
        token.startsWith("cs_oat_") -> "cs_oat_•••• (redacted)"
        token.startsWith("cs_ort_") -> "cs_ort_•••• (redacted)"
        else -> "token_•••• (redacted)"
    }

    /** Scrubs any accidental token patterns from diagnostic log strings. */
    fun redactLogText(input: String): String =
        SENSITIVE_TOKEN_RE.replace(input, "[REDACTED_TOKEN]")
}
