package cn.cyclestop.cyclekit.auth

import cn.cyclestop.cyclekit.Distribution

import java.net.URI
import java.net.URLDecoder
import java.net.URLEncoder
import java.nio.charset.StandardCharsets

/**
 * Pure JVM origin & path allowlist for M-Auth-B native fetch proxy and WebView navigation.
 *
 * 1:1 security parity with desktop `apps/desktop/src/main/embeddedWebSession.ts` plus the
 * M-Auth-B same-origin Platform web paths verified in `apps/main`:
 * - Allowed origin: `https://auth.example.invalid` (exact HTTPS origin, no userinfo, no custom port)
 * - Allowed paths:
 *   1. `/platform/api/v1` or `/platform/api/v1/...`
 *   2. `/agent` or `/agent/...`
 *   3. `/platform/auth/v1` or `/platform/auth/v1/...`
 *   4. `/dashboard/api/v1/snapshot` (exact path, optional query string)
 *
 * Debug-only USB `adb reverse` support:
 * - When `allowLoopbackHttp = true` is explicitly supplied by Debug builds, `http://127.0.0.1[:port]`
 *   and `http://localhost[:port]` are permitted exclusively as the WebView document/message origin,
 *   while all proxied API requests still resolve to the HTTPS `baseOrigin` (`https://auth.example.invalid`).
 * - In Release builds `allowLoopbackHttp` is always `false`.
 *
 * Rejects path traversal (`..`, `.`, encoded `%2e`/`%2f`/`%5c`), protocol-relative URLs (`//evil`),
 * non-HTTPS protocols (outside explicit Debug loopback), foreign domains/subdomains,
 * credentials-in-URL, and control characters.
 */
object EmbeddedFetchAllowlist {
    private const val MAX_URL_LENGTH = 4096
    private const val MAX_EXTERNAL_URL_LENGTH = 2048
    private const val MAX_SUBROUTE_LENGTH = 512

    private val DEFAULT_WEB_ORIGINS: Set<String> = setOf(CycleKitAuthConstants.DEFAULT_OAUTH_PLATFORM_ORIGIN)
    private val LOOPBACK_HOSTS: Set<String> = setOf("127.0.0.1", "localhost")
    private val INTERVALS_OAUTH_ORIGINS = Distribution.syncOrigins
    private val ALLOWED_THEMES: Set<String> = setOf("light", "dark")
    private val ALLOWED_EMBED_MODES: Set<String> = setOf("ipad", "desktop", "mobile")

    private val CONTROL_CHAR_RE = Regex("""[\u0000-\u001F\u007F]""")
    private val PROTOCOL_PREFIX_RE = Regex("""^[A-Za-z][A-Za-z0-9+.-]*:""")
    private val RAW_DOT_SEGMENT_RE = Regex("""(?:^|/)\.{1,2}(?:/|$)""")
    private val MATRIX_PARAM_TRAVERSAL_RE = Regex("""(?:^|/)(?:\.{1,2};|;\.{1,2})|;""")
    private val ENCODED_TRAVERSAL_RE = Regex("""(?i)%(?:2e|2f|5c|3b)""")

    /**
     * Exact same-origin paths allowed to be proxied through `NativeFetchProxyBridge`.
     */
    private val WEB_API_PATH_RE = Regex(
        """^/(?:platform/api/v1(?:/.*)?|agent(?:/.*)?|platform/auth/v1(?:/.*)?|dashboard/api/v1/snapshot)$"""
    )

    /**
     * Narrower Bearer token injection allowlist matching desktop `apps/desktop/src/main/embeddedWebSession.ts`
     * (`WEB_API_PATH_RE = /^\/(?:platform\/api\/v1|agent)(?:\/|$)/`).
     * Prevents leaking `Bearer cs_oat_*` to non-API endpoints such as `/platform/auth/v1/...` or
     * `/dashboard/api/v1/snapshot`.
     */
    private val BEARER_INJECTION_PATH_RE = Regex(
        """^/(?:platform/api/v1(?:/.*)?|agent(?:/.*)?)$"""
    )

    /**
     * Safe SPA sub-route allowlist for Bridge v2 `navigateChannel` (`subRoute` field).
     */
    private val SAFE_SUBROUTE_PATH_RE = Regex(
        """^/(?:me(?:/[A-Za-z0-9_-]+)*|performance(?:/[A-Za-z0-9_-]+)*)$"""
    )

    /**
     * Validates and normalizes an allowed origin string (strictly HTTPS unless [allowLoopbackHttp]
     * is explicitly enabled for Debug USB `adb reverse` on `127.0.0.1` / `localhost`).
     * Returns `null` if the origin contains credentials, path, query, fragment, or disallowed scheme.
     */
    fun normalizeAllowedOrigin(
        raw: String,
        allowLoopbackHttp: Boolean = false,
    ): String? {
        if (raw.isEmpty() || raw.length > MAX_EXTERNAL_URL_LENGTH) return null
        if (CONTROL_CHAR_RE.containsMatchIn(raw) || raw.contains('\\') || raw.contains('#')) return null
        val uri = parseUriOrNull(raw) ?: return null
        val scheme = uri.scheme?.lowercase() ?: return null
        val host = uri.host?.lowercase()?.takeIf { it.isNotEmpty() } ?: return null
        val isHttps = scheme == "https"
        val isAllowedLoopback = allowLoopbackHttp && scheme == "http" && host in LOOPBACK_HOSTS
        if (!isHttps && !isAllowedLoopback) return null
        if (!uri.rawUserInfo.isNullOrEmpty()) return null
        val path = uri.rawPath.orEmpty()
        if (path.isNotEmpty() && path != "/") return null
        if (!uri.rawQuery.isNullOrEmpty() || !uri.rawFragment.isNullOrEmpty()) return null
        val portPart = when {
            isHttps && (uri.port == -1 || uri.port == 443) -> ""
            !isHttps && (uri.port == -1 || uri.port == 80) -> ""
            else -> ":${uri.port}"
        }
        return "$scheme://$host$portPart"
    }

    /**
     * Strict WebMessage origin check (defense-in-depth alongside WebViewCompat allowedOriginRules).
     */
    fun isAllowedWebMessageOrigin(
        sourceOrigin: String?,
        allowedOrigins: Set<String> = DEFAULT_WEB_ORIGINS,
        allowLoopbackHttp: Boolean = false,
    ): Boolean {
        if (sourceOrigin.isNullOrEmpty()) return false
        val normalized = normalizeAllowedOrigin(sourceOrigin, allowLoopbackHttp = allowLoopbackHttp) ?: return false
        val normalizedAllowed = allowedOrigins.mapNotNull {
            normalizeAllowedOrigin(it, allowLoopbackHttp = allowLoopbackHttp)
        }.toSet()
        return normalized in normalizedAllowed
    }

    /**
     * Resolves a relative or absolute fetch target URL against `baseOrigin` and enforces the
     * exact M-Auth-B origin + path allowlist.
     *
     * When [allowLoopbackHttp] is `true` (Debug USB `adb reverse` split-origin mode), requests
     * targeting either a relative path or an allowed loopback document origin are mapped onto the
     * canonical HTTPS [baseOrigin] so `/platform/api/v1/...` upstream still authenticates against
     * `https://auth.example.invalid` with real `Bearer cs_oat_*`.
     *
     * Returns the canonical HTTPS URL string to pass to OkHttp, or `null` if forbidden.
     */
    fun resolveAllowedFetchUrl(
        rawUrl: String?,
        baseOrigin: String = CycleKitAuthConstants.DEFAULT_OAUTH_PLATFORM_ORIGIN,
        allowedOrigins: Set<String> = DEFAULT_WEB_ORIGINS,
        allowLoopbackHttp: Boolean = false,
    ): String? {
        if (rawUrl.isNullOrEmpty() || rawUrl.length > MAX_URL_LENGTH) return null
        if (CONTROL_CHAR_RE.containsMatchIn(rawUrl)) return null
        if (rawUrl.contains('\\') || rawUrl.contains('#')) return null
        // Reject protocol-relative URLs (e.g. //evil.com/platform/api/v1/x)
        if (rawUrl.startsWith("//")) return null

        // API upstream baseOrigin is ALWAYS strictly HTTPS.
        val normalizedBase = normalizeAllowedOrigin(baseOrigin, allowLoopbackHttp = false) ?: return null
        val normalizedAllowed = allowedOrigins.mapNotNull {
            normalizeAllowedOrigin(it, allowLoopbackHttp = allowLoopbackHttp)
        }.toSet()
        if (normalizedBase !in normalizedAllowed && !allowLoopbackHttp) return null

        val candidateRaw: String = when {
            rawUrl.startsWith("/") -> "$normalizedBase$rawUrl"
            PROTOCOL_PREFIX_RE.containsMatchIn(rawUrl) -> rawUrl
            else -> return null // Reject bare relative paths without leading '/'
        }

        val uri = parseUriOrNull(candidateRaw) ?: return null
        val scheme = uri.scheme?.lowercase() ?: return null
        val host = uri.host?.lowercase()?.takeIf { it.isNotEmpty() } ?: return null
        val isHttps = scheme == "https"
        val isAllowedLoopback = allowLoopbackHttp && scheme == "http" && host in LOOPBACK_HOSTS
        if (!isHttps && !isAllowedLoopback) return null
        if (!uri.rawUserInfo.isNullOrEmpty()) return null
        if (!uri.rawFragment.isNullOrEmpty()) return null

        val portPart = when {
            isHttps && (uri.port == -1 || uri.port == 443) -> ""
            !isHttps && (uri.port == -1 || uri.port == 80) -> ""
            else -> ":${uri.port}"
        }
        val requestOrigin = "$scheme://$host$portPart"
        val originPermitted = requestOrigin in normalizedAllowed ||
            (allowLoopbackHttp && requestOrigin == normalizedBase)
        if (!originPermitted) return null

        val rawPath = uri.rawPath ?: return null
        if (rawPath.isEmpty() || !rawPath.startsWith("/")) return null
        // Reject double slashes, raw dot-segments, matrix parameters (..; / ;.. / ;), and percent-encoded traversal characters in path
        if (rawPath.contains("//")) return null
        if (RAW_DOT_SEGMENT_RE.containsMatchIn(rawPath)) return null
        if (MATRIX_PARAM_TRAVERSAL_RE.containsMatchIn(rawPath)) return null
        if (ENCODED_TRAVERSAL_RE.containsMatchIn(rawPath)) return null
        if (!WEB_API_PATH_RE.matches(rawPath)) return null

        // Route loopback-origin API fetches onto the HTTPS upstream baseOrigin (real account auth).
        val upstreamOrigin = if (isAllowedLoopback) normalizedBase else requestOrigin
        val queryPart = uri.rawQuery?.let { "?$it" }.orEmpty()
        return "$upstreamOrigin$rawPath$queryPart"
    }

    /**
     * Returns `true` iff `rawUrl` resolves to an allowed origin AND a path eligible for automatic
     * native `Authorization: Bearer cs_oat_*` injection (strictly `/platform/api/v1/...` and `/agent/...`,
     * matching desktop `embeddedWebSession.ts`).
     */
    fun shouldInjectBearerToken(
        rawUrl: String?,
        baseOrigin: String = CycleKitAuthConstants.DEFAULT_OAUTH_PLATFORM_ORIGIN,
        allowedOrigins: Set<String> = DEFAULT_WEB_ORIGINS,
        allowLoopbackHttp: Boolean = false,
    ): Boolean {
        val resolved = resolveAllowedFetchUrl(
            rawUrl = rawUrl,
            baseOrigin = baseOrigin,
            allowedOrigins = allowedOrigins,
            allowLoopbackHttp = allowLoopbackHttp,
        ) ?: return false
        val uri = parseUriOrNull(resolved) ?: return false
        if (uri.scheme?.lowercase() != "https") return false
        val rawPath = uri.rawPath ?: return false
        return BEARER_INJECTION_PATH_RE.matches(rawPath)
    }

    fun isAllowedFetchTarget(
        rawUrl: String?,
        baseOrigin: String = CycleKitAuthConstants.DEFAULT_OAUTH_PLATFORM_ORIGIN,
        allowedOrigins: Set<String> = DEFAULT_WEB_ORIGINS,
        allowLoopbackHttp: Boolean = false,
    ): Boolean = resolveAllowedFetchUrl(rawUrl, baseOrigin, allowedOrigins, allowLoopbackHttp) != null

    fun isSamePlatformOrigin(
        candidateUrl: String?,
        platformOrigin: String = CycleKitAuthConstants.DEFAULT_OAUTH_PLATFORM_ORIGIN,
        allowLoopbackHttp: Boolean = false,
    ): Boolean {
        if (candidateUrl.isNullOrEmpty() || candidateUrl.length > MAX_URL_LENGTH) return false
        if (CONTROL_CHAR_RE.containsMatchIn(candidateUrl) || candidateUrl.contains('\\')) return false
        val base = normalizeAllowedOrigin(platformOrigin, allowLoopbackHttp = allowLoopbackHttp) ?: return false
        val uri = parseUriOrNull(candidateUrl) ?: return false
        val scheme = uri.scheme?.lowercase() ?: return false
        val host = uri.host?.lowercase()?.takeIf { it.isNotEmpty() } ?: return false
        val isHttps = scheme == "https"
        val isAllowedLoopback = allowLoopbackHttp && scheme == "http" && host in LOOPBACK_HOSTS
        if (!isHttps && !isAllowedLoopback) return false
        if (!uri.rawUserInfo.isNullOrEmpty()) return false
        val portPart = when {
            isHttps && (uri.port == -1 || uri.port == 443) -> ""
            !isHttps && (uri.port == -1 || uri.port == 80) -> ""
            else -> ":${uri.port}"
        }
        return "$scheme://$host$portPart" == base
    }

    /**
     * Validates a relative SPA sub-route path passed via Bridge v2 `navigateChannel(subRoute)`.
     */
    fun isSafeEmbeddedSubRoute(subRoute: String?): Boolean {
        if (subRoute.isNullOrEmpty() || subRoute.length > MAX_SUBROUTE_LENGTH) return false
        if (CONTROL_CHAR_RE.containsMatchIn(subRoute)) return false
        if (subRoute.contains('\\') || subRoute.contains('#') || subRoute.contains("//")) return false
        if (subRoute.startsWith("//") || PROTOCOL_PREFIX_RE.containsMatchIn(subRoute)) return false
        val pathPart = subRoute.substringBefore('?')
        if (RAW_DOT_SEGMENT_RE.containsMatchIn(pathPart)) return false
        if (MATRIX_PARAM_TRAVERSAL_RE.containsMatchIn(pathPart)) return false
        if (ENCODED_TRAVERSAL_RE.containsMatchIn(pathPart)) return false
        return SAFE_SUBROUTE_PATH_RE.matches(pathPart)
    }

    fun isAllowedHttpsExternalUrl(candidateUrl: String?): Boolean {
        if (candidateUrl.isNullOrEmpty() || candidateUrl.length > MAX_EXTERNAL_URL_LENGTH) return false
        if (CONTROL_CHAR_RE.containsMatchIn(candidateUrl) || candidateUrl.contains('\\')) return false
        val uri = parseUriOrNull(candidateUrl) ?: return false
        return uri.scheme?.lowercase() == "https" &&
            !uri.host.isNullOrEmpty() &&
            uri.rawUserInfo.isNullOrEmpty()
    }

    /**
     * Navigation interception check for Intervals.icu OAuth consent pages.
     * These origins must open in Custom Tabs / external browser, never inside the privileged WebView.
     */
    fun isIntervalsAuthorizeUrl(candidateUrl: String?): Boolean {
        if (!isAllowedHttpsExternalUrl(candidateUrl)) return false
        val uri = parseUriOrNull(candidateUrl!!) ?: return false
        val host = uri.host?.lowercase() ?: return false
        val portPart = when (uri.port) {
            -1, 443 -> ""
            else -> ":${uri.port}"
        }
        return "https://$host$portPart" in INTERVALS_OAUTH_ORIGINS
    }

    /**
     * Matches Platform's Intervals.icu OAuth App Link callback URL:
     * `https://auth.example.invalid/me/data-sources/intervals/callback[/?...]`
     */
    fun isIntervalsCallbackUrl(
        candidateUrl: String?,
        platformOrigin: String = CycleKitAuthConstants.DEFAULT_OAUTH_PLATFORM_ORIGIN,
    ): Boolean {
        if (!isSamePlatformOrigin(candidateUrl, platformOrigin, allowLoopbackHttp = false)) return false
        val uri = parseUriOrNull(candidateUrl!!) ?: return false
        val rawPath = uri.rawPath.orEmpty()
        if (
            RAW_DOT_SEGMENT_RE.containsMatchIn(rawPath) ||
            MATRIX_PARAM_TRAVERSAL_RE.containsMatchIn(rawPath) ||
            ENCODED_TRAVERSAL_RE.containsMatchIn(rawPath)
        ) {
            return false
        }
        return rawPath == CycleKitAuthConstants.INTERVALS_CALLBACK_PATH ||
            rawPath == "${CycleKitAuthConstants.INTERVALS_CALLBACK_PATH}/"
    }

    /**
     * Builds the authenticated embedded WebView handoff URL for an Intervals.icu callback,
     * preserving `code`, `state`, and `error` query parameters while applying `embed` & `theme`.
     */
    fun buildIntervalsCallbackHandoffUrl(
        callbackUrl: String,
        platformOrigin: String = CycleKitAuthConstants.DEFAULT_OAUTH_PLATFORM_ORIGIN,
        embedMode: String = "ipad",
        theme: String = "dark",
    ): String {
        if (!isIntervalsCallbackUrl(callbackUrl, platformOrigin)) {
            throw OAuthException(OAuthErrorCode.OAUTH_INVALID_URI, "Invalid Intervals callback URL")
        }
        val normalizedOrigin = normalizeAllowedOrigin(platformOrigin, allowLoopbackHttp = false)
            ?: throw OAuthException(OAuthErrorCode.OAUTH_INVALID_URI, "Invalid platform origin")
        val resolvedEmbed = if (embedMode in ALLOWED_EMBED_MODES) embedMode else "ipad"
        val resolvedTheme = if (theme in ALLOWED_THEMES) theme else "dark"

        val uri = URI(callbackUrl)
        val params = LinkedHashMap<String, String>()
        parseQueryParams(uri.rawQuery).forEach { (k, v) -> params[k] = v }
        params["embed"] = resolvedEmbed
        params["theme"] = resolvedTheme

        val encodedQuery = params.entries.joinToString("&") { (k, v) ->
            "${urlEncode(k)}=${urlEncode(v)}"
        }
        return "$normalizedOrigin${CycleKitAuthConstants.INTERVALS_CALLBACK_PATH}?$encodedQuery"
    }

    internal fun parseQueryParams(rawQuery: String?): Map<String, String> {
        if (rawQuery.isNullOrEmpty()) return emptyMap()
        val result = LinkedHashMap<String, String>()
        for (pair in rawQuery.split("&")) {
            if (pair.isEmpty()) continue
            val idx = pair.indexOf('=')
            val key = if (idx >= 0) pair.substring(0, idx) else pair
            val value = if (idx >= 0) pair.substring(idx + 1) else ""
            val decodedKey = URLDecoder.decode(key, StandardCharsets.UTF_8.name())
            val decodedValue = URLDecoder.decode(value, StandardCharsets.UTF_8.name())
            result[decodedKey] = decodedValue
        }
        return result
    }

    internal fun urlEncode(value: String): String =
        URLEncoder.encode(value, StandardCharsets.UTF_8.name()).replace("+", "%20")

    private fun parseUriOrNull(raw: String): URI? = try {
        URI(raw)
    } catch (_: Exception) {
        null
    }
}
