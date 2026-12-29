package cn.cyclestop.cyclekit.auth

import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap

/** Only API requests reach OkHttp. Authorization is opened by the browser. */
internal class CommunityTransport(private val now: () -> Long = System::currentTimeMillis) : Interceptor {
    private val retryAt = ConcurrentHashMap<String, Long>()

    override fun intercept(chain: Interceptor.Chain): Response {
        val request = chain.request()
        val url = request.url
        val path = url.encodedPath
        val allowed = when (request.method) {
            "POST" -> path in setOf("/oauth/token", "/oauth/revoke", "/v1/me/admission",
                "/platform/api/v1/main/activity-fit-uploads")
            "GET" -> path in setOf("/v1/me/profile", "/platform/api/v1/main/athlete",
                "/platform/api/v1/main/day-training", "/platform/api/v1/main/planned-workouts",
                "/platform/api/v1/main/entitlements") ||
                Regex("^/(platform/api/)?v1/workouts/official(/[A-Za-z0-9._-]+)*$").matches(path)
            else -> false
        }
        if (!allowed || !url.toString().startsWith(CommunityOAuthConfig.API + "/")) {
            throw IOException("Community endpoint denied")
        }
        if ((retryAt[path] ?: 0L) > now()) throw IOException("RATE_LIMITED")
        return chain.proceed(request).also { response ->
            if (response.code == 429) {
                val header = response.header("Retry-After")
                val delay = header?.toLongOrNull()?.coerceIn(1, 86400)?.times(1000)
                    ?: runCatching { java.time.ZonedDateTime.parse(header, java.time.format.DateTimeFormatter.RFC_1123_DATE_TIME)
                        .toInstant().toEpochMilli() - now() }.getOrDefault(60_000L)
                retryAt[path] = now() + delay.coerceAtLeast(1000L)
            }
        }
    }
}

internal object CommunityAdmission {
    fun businessId(value: Any?): String? = (value as? String)?.takeIf {
        it.matches(Regex("[1-9][0-9]{0,19}")) && it.toULongOrNull() != null
    }

    fun profile(body: JSONObject, admittedSubject: String?): AccountProfileInfo? {
        val userId = businessId(admittedSubject) ?: return null
        if (body.has("userId") || body.has("displayName")) return null
        val athleteId = businessId(body.opt("athleteId")) ?: return null
        val version = businessId(body.opt("version")) ?: return null
        return AccountProfileInfo(userId, null, null, version.toLongOrNull(), version, athleteId)
    }

    fun subject(body: JSONObject): String? {
        val id = businessId(body.opt("userId")) ?: return null
        if (body.opt("status") != "ACTIVE" ||
            body.opt("mainAccess") != true || body.opt("authKind") != "community_oauth" ||
            body.opt("clientCategory") != "community" || body.opt("clientId") != CommunityOAuthConfig.CLIENT
        ) return null
        return id
    }

    fun check(client: OkHttpClient, token: String): String {
        val req = Request.Builder().url(CommunityOAuthConfig.API + "/v1/me/admission")
            .header("Authorization", "Bearer $token")
            .post("{}".toRequestBody("application/json".toMediaType())).build()
        client.newCall(req).execute().use { response ->
            if (response.code == 401) throw OAuthException(OAuthErrorCode.OAUTH_SESSION_REVOKED)
            val id = if (response.isSuccessful) runCatching {
                subject(JSONObject(response.peekBody(65536).string()))
            }.getOrNull() else null
            return id ?: throw OAuthException(OAuthErrorCode.OAUTH_TOKEN_EXCHANGE_FAILED,
                if (response.code == 429) "RATE_LIMITED" else "ACCESS_DENIED")
        }
    }
}
