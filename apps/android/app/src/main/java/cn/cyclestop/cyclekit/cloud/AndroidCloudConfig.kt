package cn.cyclestop.cyclekit.cloud

import okhttp3.Interceptor
import okhttp3.OkHttpClient
import okhttp3.Response
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.net.URI
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

/**
 * Authoritative Android runtime cloud mode:
 * - [OFFICIAL]: private official build default (`packMode == "official"`).
 * - [OFFLINE]: public/demo default (`NoCloud`: zero outbound network, zero OAuth, zero sync/upload/assistant/update).
 * - [CUSTOM]: explicit opt-in external cloud adapter (standard OAuth 2.1 PKCE S256, sync, explicit FIT upload).
 */
enum class AndroidCloudMode(val wireValue: String) {
    OFFICIAL("official"),
    OFFLINE("offline"),
    CUSTOM("custom");

    companion object {
        fun fromWireValue(raw: String?): AndroidCloudMode? = when (raw?.trim()?.lowercase()) {
            "official" -> OFFICIAL
            "offline" -> OFFLINE
            "custom" -> CUSTOM
            else -> null
        }
    }
}

/**
 * Authoritative Android BLE/RigSim runtime adapter selection:
 * - [BLE]: physical Android BLE GATT transport (private official default; NEVER auto-selects rigsim).
 * - [RIGSIM]: Rust in-process `tools/rigsim/core` virtual FTMS + HR transport (demo/public default; NEVER falls back to physical BLE).
 */
enum class AndroidRuntimeAdapter(val wireValue: String) {
    BLE("ble"),
    RIGSIM("rigsim");

    companion object {
        fun fromWireValue(raw: String?): AndroidRuntimeAdapter? = when (raw?.trim()?.lowercase()) {
            "ble" -> BLE
            "rigsim" -> RIGSIM
            else -> null
        }
    }
}

/**
 * Externally configured custom cloud contract (explicit opt-in only).
 * Retains standard OAuth 2.1 PKCE S256, planned workout sync, and explicit `.fit` upload
 * without hardcoding any private official tenant, client ID, or domain.
 */
data class CustomCloudConfig(
    val issuerOrigin: String,
    val apiOrigin: String,
    val clientId: String,
    val redirectUri: String,
    val scopes: List<String>,
    val fitUploadEnabled: Boolean,
    val plannedWorkoutsSyncEnabled: Boolean,
    val resource: String? = null,
) {
    val authorizeEndpoint: String get() = "$issuerOrigin/oauth/authorize"
    val tokenEndpoint: String get() = "$apiOrigin/oauth/token"
    val revokeEndpoint: String get() = "$apiOrigin/oauth/revoke"
    val profileEndpoint: String get() = "$apiOrigin/platform/api/v1/main/me"
    val fitUploadEndpoint: String get() = "$apiOrigin/platform/api/v1/main/activity-fit-uploads"
    val plannedWorkoutsEndpoint: String get() = "$apiOrigin/platform/api/v1/main/planned-workouts"
}

data class AndroidCloudCapabilities(
    val oauthLogin: Boolean,
    val fitUpload: Boolean,
    val plannedWorkoutsSync: Boolean,
    val embeddedWeb: Boolean,
    val updateCheck: Boolean,
    val squad: Boolean,
    val voiceAssistant: Boolean,
    val rigsimAutoConnect: Boolean,
)

data class ResolvedAndroidCloudConfig(
    val packMode: String,
    val cloudMode: AndroidCloudMode,
    val adapter: AndroidRuntimeAdapter,
    val customCloud: CustomCloudConfig?,
    val capabilities: AndroidCloudCapabilities,
) {
    val isOfflineNoCloud: Boolean get() = cloudMode == AndroidCloudMode.OFFLINE
    val isRigSimActive: Boolean get() = adapter == AndroidRuntimeAdapter.RIGSIM

    fun effectiveApiOrigin(): String = when (cloudMode) {
        AndroidCloudMode.CUSTOM -> customCloud?.apiOrigin.orEmpty()
        AndroidCloudMode.OFFLINE -> ""
        AndroidCloudMode.OFFICIAL -> "" // Official mode uses PlatformOriginResolver
    }

    fun effectiveIssuerOrigin(): String = when (cloudMode) {
        AndroidCloudMode.CUSTOM -> customCloud?.issuerOrigin.orEmpty()
        AndroidCloudMode.OFFLINE -> ""
        AndroidCloudMode.OFFICIAL -> ""
    }
}

/**
 * Observable network call guard & counter:
 * - In [AndroidCloudMode.OFFLINE], deterministically blocks 100% of outbound HTTP/HTTPS/WS calls
 *   BEFORE any DNS or socket call occurs, keeping [outboundRequestCount] strictly at `0` while
 *   recording any attempted call in [blockedOfflineAttemptCount].
 * - In [AndroidCloudMode.CUSTOM] / [AndroidCloudMode.OFFICIAL], counts allowed outbound calls
 *   so tests can verify zero calls in offline mode and exact contract calls in opt-in custom mode.
 */
class ObservableOfflineNetworkGuard(
    private val cloudModeProvider: () -> AndroidCloudMode,
) : Interceptor {
    private val outboundCount = AtomicInteger(0)
    private val blockedCount = AtomicInteger(0)
    private val lastBlockedUrlRef = AtomicReference<String?>(null)
    private val lastAllowedUrlRef = AtomicReference<String?>(null)

    val outboundRequestCount: Int get() = outboundCount.get()
    val blockedOfflineAttemptCount: Int get() = blockedCount.get()
    val lastBlockedUrl: String? get() = lastBlockedUrlRef.get()
    val lastAllowedUrl: String? get() = lastAllowedUrlRef.get()

    fun resetCounters() {
        outboundCount.set(0)
        blockedCount.set(0)
        lastBlockedUrlRef.set(null)
        lastAllowedUrlRef.set(null)
    }

    override fun intercept(chain: Interceptor.Chain): Response {
        val req = chain.request()
        val urlStr = req.url.toString()
        if (cloudModeProvider() == AndroidCloudMode.OFFLINE) {
            blockedCount.incrementAndGet()
            lastBlockedUrlRef.set(urlStr)
            throw IOException("CLOUD_OFFLINE_MODE: outbound network request blocked in offline guest mode")
        }
        outboundCount.incrementAndGet()
        lastAllowedUrlRef.set(urlStr)
        return chain.proceed(req)
    }

    fun wrapHttpClient(baseClient: OkHttpClient? = null): OkHttpClient {
        val builder = (baseClient?.newBuilder() ?: OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(20, TimeUnit.SECONDS)
            .writeTimeout(20, TimeUnit.SECONDS)
            .followRedirects(false)
            .followSslRedirects(false))
        return builder
            .addInterceptor(this)
            .build()
    }
}

object AndroidCloudConfigResolver {
    private val VALID_CLIENT_ID_REGEX = Regex("^[a-zA-Z0-9._-]{3,128}$")
    private val VALID_CUSTOM_SCOPES = setOf(
        "read:profile",
        "read:training_load",
        "read:activities",
        "write:profile",
        "write:activities",
        "read:workouts",
        "write:workouts",
    )

    private fun isLoopbackHost(host: String?): Boolean {
        val h = host?.lowercase() ?: return false
        return h == "127.0.0.1" || h == "localhost" || h == "::1" || h == "[::1]"
    }

    private fun parseOriginStrict(raw: String?, allowLoopback: Boolean): String? {
        val trimmed = raw?.trim().orEmpty()
        if (trimmed.isEmpty()) return null
        val uri = runCatching { URI(trimmed) }.getOrNull() ?: return null
        val scheme = uri.scheme?.lowercase() ?: return null
        val host = uri.host?.takeIf { it.isNotBlank() } ?: return null
        if (!uri.userInfo.isNullOrEmpty() || !uri.query.isNullOrEmpty() || !uri.fragment.isNullOrEmpty()) return null
        if (!uri.path.isNullOrEmpty() && uri.path != "/") return null
        val allowed = scheme == "https" || (allowLoopback && scheme == "http" && isLoopbackHost(host))
        if (!allowed) return null
        val portSuffix = if (uri.port > 0) ":${uri.port}" else ""
        return "$scheme://$host$portSuffix"
    }

    private fun parseRedirectUriStrict(raw: String?, allowLoopback: Boolean): String? {
        val trimmed = raw?.trim().orEmpty()
        if (trimmed.isEmpty()) return null
        val uri = runCatching { URI(trimmed) }.getOrNull() ?: return null
        val scheme = uri.scheme?.lowercase() ?: return null
        if (!uri.userInfo.isNullOrEmpty() || !uri.fragment.isNullOrEmpty() || !uri.query.isNullOrEmpty()) return null
        // Allow HTTPS App Links, RFC 8252 custom app schemes (reverse-DNS), or loopback HTTP when enabled
        val isHttps = scheme == "https" && !uri.host.isNullOrBlank()
        val isLoopback = allowLoopback && scheme == "http" && isLoopbackHost(uri.host)
        val isReverseDnsCustom = scheme.contains('.') && scheme.all { it.isLetterOrDigit() || it == '.' || it == '-' }
        if (!isHttps && !isLoopback && !isReverseDnsCustom) return null
        return trimmed
    }

    /**
     * Parses and validates an externally-injected custom cloud JSON payload.
     * Fails closed (`null`) on any missing/invalid field and NEVER falls back to private official endpoints.
     */
    fun parseCustomCloudConfig(
        rawJson: String?,
        allowLoopback: Boolean = false,
    ): CustomCloudConfig? {
        val trimmed = rawJson?.trim().orEmpty()
        if (trimmed.isEmpty()) return null
        val obj = runCatching { JSONObject(trimmed) }.getOrNull() ?: return null
        val issuerOrigin = parseOriginStrict(obj.optString("issuerOrigin", ""), allowLoopback) ?: return null
        val apiOrigin = parseOriginStrict(obj.optString("apiOrigin", ""), allowLoopback) ?: return null
        val redirectUri = parseRedirectUriStrict(obj.optString("redirectUri", ""), allowLoopback) ?: return null
        val clientId = obj.optString("clientId", "").trim()
        if (!VALID_CLIENT_ID_REGEX.matches(clientId)) return null

        val rawResource = obj.optString("resource", "").trim().takeIf { it.isNotEmpty() && it != "null" }
        val validatedResource = if (rawResource != null) {
            val resUri = runCatching { URI(rawResource) }.getOrNull() ?: return null
            val resScheme = resUri.scheme?.lowercase() ?: return null
            if (!resUri.userInfo.isNullOrEmpty() || !resUri.fragment.isNullOrEmpty()) return null
            val ok = resScheme == "https" || (allowLoopback && resScheme == "http" && isLoopbackHost(resUri.host))
            if (!ok) return null
            rawResource
        } else {
            null
        }

        val rawScopes: JSONArray = obj.optJSONArray("scopes") ?: return null
        val scopes = mutableListOf<String>()
        val seen = HashSet<String>()
        for (i in 0 until rawScopes.length()) {
            val s = rawScopes.optString(i, "").trim()
            if (s !in VALID_CUSTOM_SCOPES || !seen.add(s)) return null
            scopes.add(s)
        }
        if (scopes.isEmpty()) return null

        return CustomCloudConfig(
            issuerOrigin = issuerOrigin,
            apiOrigin = apiOrigin,
            clientId = clientId,
            redirectUri = redirectUri,
            scopes = scopes,
            fitUploadEnabled = obj.optBoolean("fitUploadEnabled", false) && "write:activities" in seen,
            plannedWorkoutsSyncEnabled = obj.optBoolean("plannedWorkoutsSyncEnabled", false) && "read:workouts" in seen,
            resource = validatedResource,
        )
    }

    /**
     * Resolves Android cloud + runtime adapter policy:
     * - `packMode == "official"` (private default): `cloudMode = OFFICIAL`, `adapter = BLE` (NEVER auto-selects rigsim).
     * - `packMode == "demo"` (public/demo default): `cloudMode = OFFLINE` (NoCloud), `adapter = RIGSIM` (zero BLE fallback).
     *   If valid external `customCloudJson` is explicitly provided (and not forced offline), switches to `CUSTOM`.
     */
    fun resolve(
        packMode: String,
        customCloudJson: String? = null,
        cloudModeOverride: String? = null,
        adapterOverride: String? = null,
        allowLoopback: Boolean = false,
    ): ResolvedAndroidCloudConfig {
        val normPack = packMode.trim().lowercase()
        val parsedAdapterOverride = AndroidRuntimeAdapter.fromWireValue(adapterOverride)
        val parsedCloudOverride = AndroidCloudMode.fromWireValue(cloudModeOverride)

        if (normPack == "official") {
            val adapter = parsedAdapterOverride ?: AndroidRuntimeAdapter.BLE
            val cloudMode = if (parsedCloudOverride == AndroidCloudMode.OFFLINE) {
                AndroidCloudMode.OFFLINE
            } else {
                AndroidCloudMode.OFFICIAL
            }
            val officialOnline = cloudMode == AndroidCloudMode.OFFICIAL
            return ResolvedAndroidCloudConfig(
                packMode = "official",
                cloudMode = cloudMode,
                adapter = adapter,
                customCloud = null,
                capabilities = AndroidCloudCapabilities(
                    oauthLogin = officialOnline,
                    fitUpload = officialOnline,
                    plannedWorkoutsSync = officialOnline,
                    embeddedWeb = officialOnline,
                    updateCheck = officialOnline,
                    squad = officialOnline,
                    voiceAssistant = officialOnline,
                    rigsimAutoConnect = adapter == AndroidRuntimeAdapter.RIGSIM,
                ),
            )
        }

        // Demo / Public Open-Source mode: default `demo + offline + rigsim`
        val adapter = parsedAdapterOverride ?: AndroidRuntimeAdapter.RIGSIM
        val customCloud = if (parsedCloudOverride == AndroidCloudMode.OFFLINE) {
            null
        } else {
            parseCustomCloudConfig(customCloudJson, allowLoopback = allowLoopback)
        }
        val cloudMode = if (customCloud != null) AndroidCloudMode.CUSTOM else AndroidCloudMode.OFFLINE

        return ResolvedAndroidCloudConfig(
            packMode = "demo",
            cloudMode = cloudMode,
            adapter = adapter,
            customCloud = customCloud,
            capabilities = AndroidCloudCapabilities(
                oauthLogin = customCloud != null,
                fitUpload = customCloud?.fitUploadEnabled == true,
                plannedWorkoutsSync = customCloud?.plannedWorkoutsSyncEnabled == true,
                embeddedWeb = false,
                updateCheck = false,
                squad = false,
                voiceAssistant = false,
                rigsimAutoConnect = adapter == AndroidRuntimeAdapter.RIGSIM,
            ),
        )
    }
}
