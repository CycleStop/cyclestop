package cn.cyclestop.cyclekit.auth

import cn.cyclestop.cyclekit.Distribution

import android.content.Context
import android.content.SharedPreferences
import cn.cyclestop.cyclekit.ui.theme.CycleKitPreferencesState
import cn.cyclestop.cyclekit.ui.theme.CycleKitPreferencesStore
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.math.BigDecimal
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.nio.charset.StandardCharsets
import java.text.Normalizer
import java.time.Instant
import java.time.OffsetDateTime
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.util.concurrent.TimeUnit
import kotlin.math.ceil
import kotlin.math.floor

/**
 * Cloud account identity profile returned by Platform `/session/bootstrap` and `/main/account/profile`.
 */
data class AccountProfileInfo(
    val userId: String,
    val nickname: String?,
    val username: String?,
    val version: Long?,
    val wireVersion: String? = version?.toString(),
    val athleteId: String? = null,
)

/**
 * Allowlisted cloud athlete physiological profile returned by Platform `GET /platform/api/v1/main/athlete`,
 * mirroring Desktop `AthleteProfileService.ts`.
 */
data class AthleteProfileInfo(
    val ftpWatts: Int?,
    val ftpOutOfRange: Boolean = false,
    val ftpSource: String? = null,
    val weightKg: Double? = null,
    val version: Long? = null,
    val updatedAt: String? = null,
)

enum class AthleteProfileSource {
    CLOUD,
    CLOUD_OFFLINE_CACHE,
}

enum class EffectiveFtpSource(val labelZh: String) {
    SESSION_OVERRIDE("本次调整"),
    CLOUD("云端同步"),
    CLOUD_OFFLINE_CACHE("云端离线缓存"),
    LOCAL_PREFERENCE("本地设置"),
}

data class EffectiveFtpResolution(
    val watts: Int,
    val source: EffectiveFtpSource,
)

data class EffectiveRiderWeightResolution(
    val weightKg: Double,
    val source: EffectiveFtpSource,
)

/**
 * 1:1 Desktop `resolveEffectiveFtp` (`apps/desktop/src/shared/effectiveFtp.ts`) and effective
 * rider weight resolution:
 * 1. Explicit ride session override (`sessionOverrideWatts` in 100..500)
 * 2. Authenticated cloud athlete FTP (`cloudFtpWatts` in 100..500, live or offline cache)
 * 3. Local manual preference (`CycleKitPreferencesState`)
 */
object AthleteProfileResolver {
    const val MIN_CLOUD_FTP_WATTS = 100
    const val MAX_CLOUD_FTP_WATTS = 500
    const val MIN_CLOUD_WEIGHT_KG = 30.0
    const val MAX_CLOUD_WEIGHT_KG = 200.0

    fun isValidCloudFtp(watts: Int?): Boolean =
        watts != null && watts in MIN_CLOUD_FTP_WATTS..MAX_CLOUD_FTP_WATTS

    fun isValidCloudWeight(weightKg: Double?): Boolean =
        weightKg != null && weightKg.isFinite() && weightKg in MIN_CLOUD_WEIGHT_KG..MAX_CLOUD_WEIGHT_KG

    fun resolveEffectiveFtp(
        accountState: AccountSessionState,
        preferencesState: CycleKitPreferencesState,
        sessionOverrideWatts: Int? = null,
    ): EffectiveFtpResolution {
        if (isValidCloudFtp(sessionOverrideWatts)) {
            return EffectiveFtpResolution(sessionOverrideWatts!!, EffectiveFtpSource.SESSION_OVERRIDE)
        }
        if (accountState.isAuthenticated && isValidCloudFtp(accountState.cloudFtpWatts)) {
            val source = if (accountState.athleteProfileSource == AthleteProfileSource.CLOUD_OFFLINE_CACHE) {
                EffectiveFtpSource.CLOUD_OFFLINE_CACHE
            } else {
                EffectiveFtpSource.CLOUD
            }
            return EffectiveFtpResolution(accountState.cloudFtpWatts!!, source)
        }
        return EffectiveFtpResolution(
            watts = CycleKitPreferencesStore.clampFtpWatts(preferencesState.ftpWatts),
            source = EffectiveFtpSource.LOCAL_PREFERENCE,
        )
    }

    fun resolveEffectiveWeightKg(
        accountState: AccountSessionState,
        preferencesState: CycleKitPreferencesState,
    ): EffectiveRiderWeightResolution {
        if (accountState.isAuthenticated && isValidCloudWeight(accountState.cloudWeightKg)) {
            val source = if (accountState.athleteProfileSource == AthleteProfileSource.CLOUD_OFFLINE_CACHE) {
                EffectiveFtpSource.CLOUD_OFFLINE_CACHE
            } else {
                EffectiveFtpSource.CLOUD
            }
            return EffectiveRiderWeightResolution(accountState.cloudWeightKg!!, source)
        }
        return EffectiveRiderWeightResolution(
            weightKg = CycleKitPreferencesStore.clampRiderWeightKg(preferencesState.riderWeightKg),
            source = EffectiveFtpSource.LOCAL_PREFERENCE,
        )
    }
}

/**
 * Non-secret local profile cache for offline cold-start hydration.
 * Security invariant: MUST NEVER store access tokens, refresh tokens, or session credentials.
 */
data class AccountProfileHint(
    val userId: String = "",
    val nickname: String? = null,
    val username: String? = null,
    val version: Long? = null,
    val updatedAtMs: Long = 0L,
    val ownerScope: String = "",
    val cloudFtpWatts: Int? = null,
    val cloudWeightKg: Double? = null,
    val ftpOutOfRange: Boolean = false,
    val athleteUpdatedAt: String? = null,
    val athleteSyncedAtMs: Long? = null,
)

interface AccountProfileHintStore {
    fun read(): AccountProfileHint?
    fun write(hint: AccountProfileHint)
    fun clear()
}

class InMemoryAccountProfileHintStore(
    initial: AccountProfileHint? = null,
) : AccountProfileHintStore {
    private val lock = Any()
    private var current: AccountProfileHint? = initial

    override fun read(): AccountProfileHint? = synchronized(lock) { current }

    override fun write(hint: AccountProfileHint) {
        synchronized(lock) {
            current = hint
        }
    }

    override fun clear() {
        synchronized(lock) {
            current = null
        }
    }
}

class SharedPreferencesAccountProfileHintStore(
    private val prefs: SharedPreferences,
) : AccountProfileHintStore {

    override fun read(): AccountProfileHint? {
        val userId = prefs.getString(KEY_USER_ID, null)?.trim().orEmpty()
        val athleteSyncedAtMs = if (prefs.contains(KEY_ATHLETE_SYNCED_AT_MS)) {
            prefs.getLong(KEY_ATHLETE_SYNCED_AT_MS, -1L).takeIf { it >= 0L }
        } else {
            null
        }
        if (userId.isEmpty() && athleteSyncedAtMs == null) return null

        val nickname = prefs.getString(KEY_NICKNAME, null)?.trim()?.takeIf { it.isNotEmpty() }
        val username = prefs.getString(KEY_USERNAME, null)?.trim()?.takeIf { it.isNotEmpty() }
        val version = if (prefs.contains(KEY_VERSION)) {
            prefs.getLong(KEY_VERSION, -1L).takeIf { it >= 0L }
        } else {
            null
        }
        val updatedAtMs = prefs.getLong(KEY_UPDATED_AT_MS, 0L)
        val ownerScope = prefs.getString(KEY_OWNER_SCOPE, "")?.trim().orEmpty()
        val cloudFtpWatts = if (prefs.contains(KEY_CLOUD_FTP_WATTS)) {
            prefs.getInt(KEY_CLOUD_FTP_WATTS, -1).takeIf { AthleteProfileResolver.isValidCloudFtp(it) }
        } else {
            null
        }
        val cloudWeightKg = if (prefs.contains(KEY_CLOUD_WEIGHT_KG_BITS)) {
            java.lang.Double.longBitsToDouble(prefs.getLong(KEY_CLOUD_WEIGHT_KG_BITS, 0L))
                .takeIf { AthleteProfileResolver.isValidCloudWeight(it) }
        } else {
            null
        }
        val ftpOutOfRange = prefs.getBoolean(KEY_FTP_OUT_OF_RANGE, false)
        val athleteUpdatedAt = prefs.getString(KEY_ATHLETE_UPDATED_AT, null)?.trim()?.takeIf { it.isNotEmpty() }
        return AccountProfileHint(
            userId = userId,
            nickname = nickname,
            username = username,
            version = version,
            updatedAtMs = updatedAtMs,
            ownerScope = ownerScope,
            cloudFtpWatts = cloudFtpWatts,
            cloudWeightKg = cloudWeightKg,
            ftpOutOfRange = ftpOutOfRange,
            athleteUpdatedAt = athleteUpdatedAt,
            athleteSyncedAtMs = athleteSyncedAtMs,
        )
    }

    override fun write(hint: AccountProfileHint) {
        val editor = prefs.edit()
            .putLong(KEY_UPDATED_AT_MS, hint.updatedAtMs)
            .putString(KEY_OWNER_SCOPE, hint.ownerScope.trim())
            .putBoolean(KEY_FTP_OUT_OF_RANGE, hint.ftpOutOfRange)
        if (hint.userId.isNotBlank()) {
            editor.putString(KEY_USER_ID, hint.userId.trim())
        } else {
            editor.remove(KEY_USER_ID)
        }
        if (!hint.nickname.isNullOrBlank()) {
            editor.putString(KEY_NICKNAME, hint.nickname.trim())
        } else {
            editor.remove(KEY_NICKNAME)
        }
        if (!hint.username.isNullOrBlank()) {
            editor.putString(KEY_USERNAME, hint.username.trim())
        } else {
            editor.remove(KEY_USERNAME)
        }
        if (hint.version != null && hint.version >= 0L) {
            editor.putLong(KEY_VERSION, hint.version)
        } else {
            editor.remove(KEY_VERSION)
        }
        if (AthleteProfileResolver.isValidCloudFtp(hint.cloudFtpWatts)) {
            editor.putInt(KEY_CLOUD_FTP_WATTS, hint.cloudFtpWatts!!)
        } else {
            editor.remove(KEY_CLOUD_FTP_WATTS)
        }
        if (AthleteProfileResolver.isValidCloudWeight(hint.cloudWeightKg)) {
            editor.putLong(KEY_CLOUD_WEIGHT_KG_BITS, java.lang.Double.doubleToRawLongBits(hint.cloudWeightKg!!))
        } else {
            editor.remove(KEY_CLOUD_WEIGHT_KG_BITS)
        }
        if (!hint.athleteUpdatedAt.isNullOrBlank()) {
            editor.putString(KEY_ATHLETE_UPDATED_AT, hint.athleteUpdatedAt.trim())
        } else {
            editor.remove(KEY_ATHLETE_UPDATED_AT)
        }
        if (hint.athleteSyncedAtMs != null && hint.athleteSyncedAtMs >= 0L) {
            editor.putLong(KEY_ATHLETE_SYNCED_AT_MS, hint.athleteSyncedAtMs)
        } else {
            editor.remove(KEY_ATHLETE_SYNCED_AT_MS)
        }
        editor.apply()
    }

    override fun clear() {
        prefs.edit().clear().apply()
    }

    companion object {
        const val PREFS_NAME = Distribution.PROFILE
        private const val KEY_USER_ID = "user_id"
        private const val KEY_NICKNAME = "nickname"
        private const val KEY_USERNAME = "username"
        private const val KEY_VERSION = "version"
        private const val KEY_UPDATED_AT_MS = "updated_at_ms"
        private const val KEY_OWNER_SCOPE = "owner_scope"
        private const val KEY_CLOUD_FTP_WATTS = "cloud_ftp_watts"
        private const val KEY_CLOUD_WEIGHT_KG_BITS = "cloud_weight_kg_bits"
        private const val KEY_FTP_OUT_OF_RANGE = "ftp_out_of_range"
        private const val KEY_ATHLETE_UPDATED_AT = "athlete_updated_at"
        private const val KEY_ATHLETE_SYNCED_AT_MS = "athlete_synced_at_ms"

        fun create(context: Context): SharedPreferencesAccountProfileHintStore {
            val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            return SharedPreferencesAccountProfileHintStore(prefs)
        }
    }
}

class AccountProfileException(
    val code: String,
    message: String,
    val retryAfterSec: Int? = null,
    cause: Throwable? = null,
) : Exception(TokenRedactor.redactLogText(message), cause)

data class NicknameValidationResult(
    val isValid: Boolean,
    val normalized: String,
    val codePoints: Int,
    val utf8Bytes: Int,
    val errorMessage: String? = null,
)

/**
 * Shared client-side nickname normalization & validation rules aligned with Desktop
 * `accountProfile.ts` and Android 2–24 character requirements.
 */
object AccountNicknameValidator {
    const val MIN_CODE_POINTS = 2
    const val MAX_CODE_POINTS = 24
    const val MAX_UTF8_BYTES = 96

    private val COLLAPSE_WHITESPACE_RE = Regex("""\s+""")
    private val CONTROL_CHAR_RE = Regex("""[\u0000-\u001F\u007F-\u009F\u2028\u2029]""")
    private val INVISIBLE_OR_BIDI_RE = Regex("""[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\u061C]""")
    private val ANGLE_BRACKET_RE = Regex("""[<>]""")

    fun normalize(raw: String): String {
        val nfc = Normalizer.normalize(raw, Normalizer.Form.NFC)
        return COLLAPSE_WHITESPACE_RE.replace(nfc.trim(), " ")
    }

    fun countCodePoints(text: String): Int =
        if (text.isEmpty()) 0 else text.codePointCount(0, text.length)

    fun countUtf8Bytes(text: String): Int =
        text.toByteArray(StandardCharsets.UTF_8).size

    fun validate(raw: String): NicknameValidationResult {
        val nfc = Normalizer.normalize(raw, Normalizer.Form.NFC)
        val normalized = COLLAPSE_WHITESPACE_RE.replace(nfc.trim(), " ")
        val codePoints = countCodePoints(normalized)
        val utf8Bytes = countUtf8Bytes(normalized)

        if (CONTROL_CHAR_RE.containsMatchIn(nfc) ||
            INVISIBLE_OR_BIDI_RE.containsMatchIn(nfc) ||
            ANGLE_BRACKET_RE.containsMatchIn(nfc)
        ) {
            return NicknameValidationResult(
                isValid = false,
                normalized = normalized,
                codePoints = codePoints,
                utf8Bytes = utf8Bytes,
                errorMessage = "昵称不能包含尖括号（< >）、控制字符或不可见字符",
            )
        }

        if (codePoints == 0) {
            return NicknameValidationResult(
                isValid = false,
                normalized = normalized,
                codePoints = codePoints,
                utf8Bytes = utf8Bytes,
                errorMessage = "昵称不能为空",
            )
        }

        if (codePoints < MIN_CODE_POINTS) {
            return NicknameValidationResult(
                isValid = false,
                normalized = normalized,
                codePoints = codePoints,
                utf8Bytes = utf8Bytes,
                errorMessage = "昵称至少需要 $MIN_CODE_POINTS 个字符",
            )
        }

        if (codePoints > MAX_CODE_POINTS || utf8Bytes > MAX_UTF8_BYTES) {
            return NicknameValidationResult(
                isValid = false,
                normalized = normalized,
                codePoints = codePoints,
                utf8Bytes = utf8Bytes,
                errorMessage = "昵称最多 $MAX_CODE_POINTS 个字符（且不超过 $MAX_UTF8_BYTES 字节）",
            )
        }

        return NicknameValidationResult(
            isValid = true,
            normalized = normalized,
            codePoints = codePoints,
            utf8Bytes = utf8Bytes,
            errorMessage = null,
        )
    }
}

/**
 * Cloud account profile client matching Desktop `oauthIdentityPort.ts`:
 * - `POST /platform/api/v1/session/bootstrap` (empty body)
 * - `PATCH /platform/api/v1/main/account/profile` (nickname update)
 *
 * Security invariants:
 * - Validates `platformOrigin` against `allowedOrigins` allowlist (default: `https://auth.example.invalid`).
 * - Strictly disables HTTP/HTTPS redirects (`followRedirects(false)` + `followSslRedirects(false)`).
 * - Automatically retries once on HTTP 401 via `SingleFlightTokenRefresher.refreshAfterUnauthorized(staleToken)`.
 * - Enforces a strict 64KB bounded JSON response limit.
 * - Redacts all tokens via `TokenRedactor.redactLogText` before surfacing errors.
 */
class AccountProfileClient(
    private val tokenRefresher: SingleFlightTokenRefresher,
    httpClient: OkHttpClient = MobileOAuthClient.defaultNoRedirectHttpClient(),
    platformOrigin: String = CycleKitAuthConstants.DEFAULT_OAUTH_PLATFORM_ORIGIN,
    private val clockMs: () -> Long = System::currentTimeMillis,
    private val community: Boolean = false,
    allowedOrigins: Set<String> = setOf(CycleKitAuthConstants.DEFAULT_OAUTH_PLATFORM_ORIGIN),
) {
    private val normalizedAllowedOrigins: Set<String> = allowedOrigins
        .mapNotNull(EmbeddedFetchAllowlist::normalizeAllowedOrigin)
        .toSet()

    private val normalizedOrigin: String = EmbeddedFetchAllowlist.normalizeAllowedOrigin(platformOrigin)
        ?: throw IllegalArgumentException("platformOrigin must be a valid HTTPS origin")

    init {
        require(normalizedAllowedOrigins.isNotEmpty() && normalizedOrigin in normalizedAllowedOrigins) {
            "platformOrigin is not in allowedOrigins"
        }
    }

    private val client: OkHttpClient = httpClient.newBuilder()
        .followRedirects(false)
        .followSslRedirects(false)
        .connectTimeout(REQUEST_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        .readTimeout(REQUEST_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        .writeTimeout(REQUEST_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        .callTimeout(REQUEST_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        .build()

    private val bootstrapUrl: String = "$normalizedOrigin$SESSION_BOOTSTRAP_PATH"
    private val accountProfileUrl: String = "$normalizedOrigin$ACCOUNT_PROFILE_PATH"
    private val athleteProfileUrl: String = "$normalizedOrigin$ATHLETE_PROFILE_PATH"

    /**
     * The community profile identifies an athlete. Account identity belongs to admission only.
     */
    suspend fun fetchSessionBootstrap(): Result<AccountProfileInfo> = withContext(Dispatchers.IO) {
        val principal = if (community) tokenRefresher.admittedPrincipal()
            ?: return@withContext Result.failure(AccountProfileException("UNAUTHENTICATED", "缺少已验证的登录身份"))
        else null
        val initialToken = acquireAccessToken(forceRefresh = false)
            .getOrElse { return@withContext Result.failure(it) }

        var httpResult = executeBootstrapCall(initialToken)
            .getOrElse { return@withContext Result.failure(it) }

        if (httpResult.statusCode == 401) {
            val refreshedToken = acquireAccessToken(staleAccessToken = initialToken)
                .getOrElse { return@withContext Result.failure(it) }
            if (community && principal != tokenRefresher.admittedPrincipal()) {
                return@withContext Result.failure(AccountProfileException("SESSION_CHANGED", "账号已切换"))
            }
            httpResult = executeBootstrapCall(refreshedToken)
                .getOrElse { return@withContext Result.failure(it) }
        }

        if (httpResult.statusCode == 403 && httpResult.jsonBody != null) {
            val errorObj = httpResult.jsonBody.optJSONObject("error") ?: httpResult.jsonBody
            val code = errorObj.optString("code", "").trim()
            if (code == "ACCESS_DENIED" || code == "PLATFORM_ACCESS_DENIED") {
                return@withContext Result.failure(
                    AccountProfileException("PLATFORM_ACCESS_DENIED", "当前账号暂无平台访问权限"),
                )
            }
        }

        if (httpResult.statusCode == 401) {
            return@withContext Result.failure(
                AccountProfileException("UNAUTHENTICATED", "登录状态已过期，请重新登录"),
            )
        }

        if (httpResult.statusCode !in 200..299 || httpResult.jsonBody == null) {
            return@withContext Result.failure(
                AccountProfileException(
                    "IDENTITY_UNAVAILABLE",
                    "暂时无法获取云端账号信息（HTTP ${httpResult.statusCode}）",
                ),
            )
        }

        if (community && principal != tokenRefresher.admittedPrincipal()) {
            return@withContext Result.failure(AccountProfileException("SESSION_CHANGED", "账号已切换"))
        }
        val profile = (if (community) CommunityAdmission.profile(httpResult.jsonBody, principal?.first)
            else parseProfileFromPayload(httpResult.jsonBody))
            ?: return@withContext Result.failure(
                AccountProfileException("INVALID_RESPONSE", "云端账号响应格式无效"),
            )
        Result.success(profile)
    }

    /**
     * Fetches the authenticated user's physiological athlete profile (`ftpWatts`, `weightKg`)
     * via `GET /platform/api/v1/main/athlete`, mirroring Desktop `AthleteProfileService.ts`.
     */
    suspend fun fetchAthleteProfile(): Result<AthleteProfileInfo> = withContext(Dispatchers.IO) {
        val initialToken = acquireAccessToken(forceRefresh = false)
            .getOrElse { return@withContext Result.failure(it) }

        var httpResult = executeAthleteProfileCall(initialToken)
            .getOrElse { return@withContext Result.failure(it) }

        if (httpResult.statusCode == 401) {
            val refreshedToken = acquireAccessToken(staleAccessToken = initialToken)
                .getOrElse { return@withContext Result.failure(it) }
            httpResult = executeAthleteProfileCall(refreshedToken)
                .getOrElse { return@withContext Result.failure(it) }
        }

        if (httpResult.statusCode == 403) {
            return@withContext Result.failure(
                AccountProfileException("PLATFORM_ACCESS_DENIED", "当前账号暂无平台运动员档案访问权限"),
            )
        }

        if (httpResult.statusCode == 401) {
            return@withContext Result.failure(
                AccountProfileException("UNAUTHENTICATED", "登录状态已过期，请重新登录"),
            )
        }

        if (httpResult.statusCode !in 200..299 || httpResult.jsonBody == null) {
            return@withContext Result.failure(
                AccountProfileException(
                    "PROFILE_UNAVAILABLE",
                    "暂时无法获取云端运动员档案（HTTP ${httpResult.statusCode}）",
                ),
            )
        }

        val athlete = parseAthleteProfileFromPayload(httpResult.jsonBody)
            ?: return@withContext Result.failure(
                AccountProfileException("INVALID_ATHLETE_PROFILE", "云端运动员档案格式无效"),
            )
        Result.success(athlete)
    }

    /**
     * Updates the authenticated user's nickname via `PATCH /platform/api/v1/main/account/profile`.
     */
    suspend fun updateNickname(
        nickname: String,
        expectedVersion: Long? = null,
    ): Result<AccountProfileInfo> = withContext(Dispatchers.IO) {
        val validation = AccountNicknameValidator.validate(nickname)
        if (!validation.isValid) {
            return@withContext Result.failure(
                AccountProfileException(
                    code = "INVALID_REQUEST",
                    message = validation.errorMessage ?: "昵称格式不符合要求",
                ),
            )
        }

        val payload = JSONObject().apply {
            put("nickname", validation.normalized)
            if (expectedVersion != null && expectedVersion >= 0L) {
                put("expectedVersion", expectedVersion)
            }
        }
        val serialized = payload.toString()
        if (serialized.toByteArray(StandardCharsets.UTF_8).size > MAX_REQUEST_BYTES) {
            return@withContext Result.failure(
                AccountProfileException(
                    code = "INVALID_REQUEST",
                    message = "昵称请求体超出允许大小",
                ),
            )
        }

        val initialToken = acquireAccessToken(forceRefresh = false)
            .getOrElse { return@withContext Result.failure(it) }

        var httpResult = executePatchProfileCall(initialToken, serialized)
            .getOrElse { return@withContext Result.failure(it) }

        if (httpResult.statusCode == 401) {
            val refreshedToken = acquireAccessToken(staleAccessToken = initialToken)
                .getOrElse { return@withContext Result.failure(it) }
            httpResult = executePatchProfileCall(refreshedToken, serialized)
                .getOrElse { return@withContext Result.failure(it) }
        }

        val root = httpResult.jsonBody
        val errObj = root?.optJSONObject("error") ?: root
        val details = errObj?.optJSONObject("details")
        val rawServerMsg = errObj?.optString("message", "")?.trim()?.takeIf { it.isNotEmpty() }

        when (httpResult.statusCode) {
            200 -> {
                val parsed = root?.let(::parseProfileFromPayload)
                if (parsed == null) {
                    Result.failure(
                        AccountProfileException("UNAVAILABLE", "修改昵称响应解析失败，请稍后重试"),
                    )
                } else {
                    Result.success(parsed)
                }
            }

            400 -> {
                val reason = details?.optString("reason", "")?.trim()?.takeIf { it.isNotEmpty() }
                    ?: errObj?.optString("reason", "")?.trim()?.takeIf { it.isNotEmpty() }
                val message = when (reason) {
                    "NICKNAME_EMPTY" -> "昵称不能为空"
                    "NICKNAME_TOO_LONG" -> "昵称最多 ${AccountNicknameValidator.MAX_CODE_POINTS} 个字符（且不超过 ${AccountNicknameValidator.MAX_UTF8_BYTES} 字节）"
                    "NICKNAME_FORBIDDEN_CHARS" -> "昵称不能包含尖括号（< >）、控制字符或不可见字符"
                    "NICKNAME_RESERVED" -> "该昵称包含平台保留词，请更换其他昵称"
                    else -> rawServerMsg?.let(TokenRedactor::redactLogText)
                        ?: "昵称格式不符合要求，请调整后重试"
                }
                Result.failure(AccountProfileException("INVALID_REQUEST", message))
            }

            401 -> Result.failure(
                AccountProfileException("UNAUTHENTICATED", "登录状态已过期，请重新登录后再修改昵称"),
            )

            403 -> Result.failure(
                AccountProfileException("ACCESS_DENIED", "当前账号暂不支持修改昵称，请确认账号状态"),
            )

            409 -> Result.failure(
                AccountProfileException("CONFLICT", "账号信息已在其他设备更新，请刷新后重新保存"),
            )

            429 -> {
                val retrySec = parseRetryAfterSeconds(httpResult.retryAfterHeader)
                    ?: details?.optDouble("retryAfterSec", Double.NaN)
                        ?.takeIf { it.isFinite() && it > 0.0 }
                        ?.let { ceil(it).toInt() }
                val message = if (retrySec != null && retrySec > 0) {
                    "修改过于频繁，请在 $retrySec 秒后重试"
                } else {
                    "修改过于频繁，请稍后再试"
                }
                Result.failure(
                    AccountProfileException("RATE_LIMITED", message, retryAfterSec = retrySec),
                )
            }

            else -> Result.failure(
                AccountProfileException("UNAVAILABLE", "暂时无法连接云端服务，请检查网络后重试"),
            )
        }
    }

    private suspend fun acquireAccessToken(
        forceRefresh: Boolean = false,
        staleAccessToken: String? = null,
    ): Result<String> {
        return try {
            val token = if (staleAccessToken != null) {
                tokenRefresher.refreshAfterUnauthorized(staleAccessToken)
            } else {
                tokenRefresher.getValidAccessToken(forceRefresh = forceRefresh)
            }
            if (token.isNullOrBlank()) {
                Result.failure(
                    AccountProfileException("UNAUTHENTICATED", "当前未登录 CycleStop 账号"),
                )
            } else {
                Result.success(token)
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: OAuthException) {
            if (e.code == OAuthErrorCode.OAUTH_SESSION_REVOKED) {
                Result.failure(
                    AccountProfileException(
                        code = "UNAUTHENTICATED",
                        message = "登录状态已过期，请重新登录",
                        cause = e,
                    ),
                )
            } else {
                Result.failure(
                    AccountProfileException(
                        code = "UNAVAILABLE",
                        message = TokenRedactor.redactLogText("暂时无法刷新登录状态，请检查网络后重试"),
                        cause = e,
                    ),
                )
            }
        } catch (e: Exception) {
            Result.failure(
                AccountProfileException(
                    code = "UNAVAILABLE",
                    message = TokenRedactor.redactLogText("暂时无法获取登录凭据，请稍后重试"),
                    cause = e,
                ),
            )
        }
    }

    private data class BoundedHttpResult(
        val statusCode: Int,
        val jsonBody: JSONObject?,
        val retryAfterHeader: String?,
    )

    private fun executeBootstrapCall(token: String): Result<BoundedHttpResult> {
        val request = Request.Builder()
            .url(if (community) "$normalizedOrigin/v1/me/profile" else bootstrapUrl)
            .apply { if (community) get() else post(ByteArray(0).toRequestBody(null)) }
            .header("Authorization", "Bearer $token")
            .header("Accept", "application/json")
            .build()
        return executeJsonRequest(request)
    }

    private fun executePatchProfileCall(token: String, jsonPayload: String): Result<BoundedHttpResult> {
        val request = Request.Builder()
            .url(accountProfileUrl)
            .patch(jsonPayload.toRequestBody(JSON_MEDIA_TYPE))
            .header("Authorization", "Bearer $token")
            .header("Accept", "application/json")
            .header("Content-Type", "application/json")
            .build()
        return executeJsonRequest(request)
    }

    private fun executeAthleteProfileCall(token: String): Result<BoundedHttpResult> {
        val request = Request.Builder()
            .url(athleteProfileUrl)
            .get()
            .header("Authorization", "Bearer $token")
            .header("Accept", "application/json")
            .build()
        return executeJsonRequest(request)
    }

    private fun executeJsonRequest(request: Request): Result<BoundedHttpResult> {
        val response: Response = try {
            client.newCall(request).execute()
        } catch (e: CancellationException) {
            throw e
        } catch (e: IOException) {
            return Result.failure(
                AccountProfileException(
                    code = "UNAVAILABLE",
                    message = "暂时无法连接云端服务，请检查网络后重试",
                    cause = e,
                ),
            )
        } catch (e: Exception) {
            return Result.failure(
                AccountProfileException(
                    code = "UNAVAILABLE",
                    message = TokenRedactor.redactLogText(e.message ?: "请求云端服务失败"),
                    cause = e,
                ),
            )
        }

        return response.use { res ->
            if (res.isRedirect || res.code in 300..399) {
                return@use Result.failure(
                    AccountProfileException("REDIRECT_REFUSED", "已拒绝云端服务的重定向响应"),
                )
            }
            val retryAfter = res.header("Retry-After")
            val bodyText = readBoundedUtf8(res, MAX_RESPONSE_BYTES)
                .getOrElse { return@use Result.failure(it) }
            val json = bodyText?.takeIf { it.isNotBlank() }?.let { raw ->
                runCatching { JSONObject(raw) }.getOrNull()
            }
            Result.success(
                BoundedHttpResult(
                    statusCode = res.code,
                    jsonBody = json,
                    retryAfterHeader = retryAfter,
                ),
            )
        }
    }

    private fun readBoundedUtf8(response: Response, maxBytes: Int): Result<String?> {
        val contentLengthHeader = response.header("Content-Length")?.trim()?.toLongOrNull()
        if (contentLengthHeader != null && contentLengthHeader > maxBytes.toLong()) {
            return Result.failure(
                AccountProfileException("RESPONSE_TOO_LARGE", "云端响应体积超过安全上限"),
            )
        }
        val body = response.body ?: return Result.success(null)
        val out = ByteArrayOutputStream()
        val buffer = ByteArray(4096)
        var total = 0
        try {
            body.byteStream().use { input ->
                while (true) {
                    val read = input.read(buffer)
                    if (read <= 0) break
                    total += read
                    if (total > maxBytes) {
                        return Result.failure(
                            AccountProfileException("RESPONSE_TOO_LARGE", "云端响应体积超过安全上限"),
                        )
                    }
                    out.write(buffer, 0, read)
                }
            }
        } catch (e: IOException) {
            return Result.failure(
                AccountProfileException("UNAVAILABLE", "读取云端响应失败，请稍后重试", cause = e),
            )
        }
        return try {
            val decoder = StandardCharsets.UTF_8.newDecoder()
                .onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT)
            val decoded = decoder.decode(ByteBuffer.wrap(out.toByteArray())).toString()
            Result.success(decoded)
        } catch (e: Exception) {
            Result.failure(
                AccountProfileException("INVALID_RESPONSE", "云端响应编码无效", cause = e),
            )
        }
    }

    private fun parseRetryAfterSeconds(headerValue: String?): Int? {
        val trimmed = headerValue?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        trimmed.toLongOrNull()?.let { sec ->
            if (sec > 0L) return sec.coerceAtMost(Int.MAX_VALUE.toLong()).toInt()
        }
        return runCatching {
            val targetMs = ZonedDateTime.parse(trimmed, DateTimeFormatter.RFC_1123_DATE_TIME)
                .toInstant()
                .toEpochMilli()
            val diffSec = ceil((targetMs - clockMs()) / 1000.0).toInt()
            diffSec.takeIf { it > 0 }
        }.getOrNull() ?: runCatching {
            val targetMs = Instant.parse(trimmed).toEpochMilli()
            val diffSec = ceil((targetMs - clockMs()) / 1000.0).toInt()
            diffSec.takeIf { it > 0 }
        }.getOrNull()
    }

    companion object {
        const val SESSION_BOOTSTRAP_PATH = "/platform/api/v1/session/bootstrap"
        const val ACCOUNT_PROFILE_PATH = "/platform/api/v1/main/account/profile"
        const val ATHLETE_PROFILE_PATH = "/platform/api/v1/main/athlete"
        const val MAX_RESPONSE_BYTES = 65_536
        const val MAX_REQUEST_BYTES = 32_768
        private const val REQUEST_TIMEOUT_SECONDS = 10L
        private val JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()
        private val SAFE_LABEL_RE = Regex("^[A-Za-z][A-Za-z0-9_-]{0,63}$")

        /**
         * Parses both enveloped (`{ ok: true, data: { athlete: ... } }`) and direct (`{ athlete: ... }`)
         * Platform athlete profile responses, enforcing strict Desktop `AthleteProfileService.ts`
         * allowlist & range guards (FTP integer 100..500, weight 30..200 kg).
         */
        internal fun parseAthleteProfileFromPayload(root: JSONObject): AthleteProfileInfo? {
            val dataObj = if (root.optBoolean("ok", false) && root.optJSONObject("data") != null) {
                root.optJSONObject("data")
            } else {
                root
            } ?: return null

            if (!dataObj.has("athlete")) return null
            if (dataObj.isNull("athlete")) {
                return AthleteProfileInfo(
                    ftpWatts = null,
                    ftpOutOfRange = false,
                    ftpSource = null,
                    weightKg = null,
                    version = null,
                    updatedAt = null,
                )
            }

            val athleteObj = dataObj.optJSONObject("athlete") ?: return null
            val powerObj = athleteObj.optJSONObject("powerState") ?: return null
            if (!powerObj.has("ftpWatts")) return null

            val rawFtp = powerObj.opt("ftpWatts")
            val isFtpExplicitlyNull = rawFtp == null || rawFtp === JSONObject.NULL
            val parsedFtp = if (isFtpExplicitlyNull) null else parseStrictValidFtpWatts(rawFtp)
            val ftpOutOfRange = !isFtpExplicitlyNull && parsedFtp == null

            val ftpSource = readOptionalTrimmedString(powerObj, "ftpSource")
                ?.takeIf { SAFE_LABEL_RE.matches(it) }
            val basicObj = athleteObj.optJSONObject("basicState")
            val weightKg = basicObj?.let { parseStrictValidWeightKg(it.opt("weightKg")) }
            val version = readOptionalNonNegativeLong(athleteObj, "version")
            val updatedAt = readOptionalTrimmedString(athleteObj, "updatedAt")
                ?.takeIf {
                    runCatching { OffsetDateTime.parse(it) }.isSuccess ||
                        runCatching { Instant.parse(it) }.isSuccess
                }

            return AthleteProfileInfo(
                ftpWatts = parsedFtp,
                ftpOutOfRange = ftpOutOfRange,
                ftpSource = ftpSource,
                weightKg = weightKg,
                version = version,
                updatedAt = updatedAt,
            )
        }

        internal fun parseStrictValidFtpWatts(raw: Any?): Int? {
            if (raw == null || raw === JSONObject.NULL || raw is Boolean || raw is String) return null
            val asInt = when (raw) {
                is Int -> raw
                is Long -> if (raw in Int.MIN_VALUE..Int.MAX_VALUE) raw.toInt() else return null
                is Number -> {
                    val d = raw.toDouble()
                    if (!d.isFinite() || d != floor(d)) return null
                    if (d < Int.MIN_VALUE.toDouble() || d > Int.MAX_VALUE.toDouble()) return null
                    d.toInt()
                }
                else -> return null
            }
            return asInt.takeIf { AthleteProfileResolver.isValidCloudFtp(it) }
        }

        internal fun parseStrictValidWeightKg(raw: Any?): Double? {
            if (raw == null || raw === JSONObject.NULL || raw is Boolean || raw is String) return null
            val value = when (raw) {
                is Number -> raw.toDouble()
                else -> return null
            }
            return value.takeIf { AthleteProfileResolver.isValidCloudWeight(it) }
        }

        /**
         * Parses both enveloped (`{ ok: true, data: { user: ... } }`) and direct (`{ user: ... }`)
         * Platform user responses.
         */
        internal fun parseProfileFromPayload(root: JSONObject): AccountProfileInfo? {
            val dataObj = if (root.optBoolean("ok", false) && root.optJSONObject("data") != null) {
                root.optJSONObject("data")
            } else {
                root
            } ?: return null

            val userObj = dataObj.optJSONObject("user") ?: dataObj.optJSONObject("profile") ?: dataObj
            val userId = parseCanonicalUserId(userObj.opt("userId"))
                ?: parseCanonicalUserId(userObj.opt("id"))
                ?: return null
            val nickname = readOptionalTrimmedString(userObj, "nickname") ?: readOptionalTrimmedString(userObj, "displayName")
            val username = readOptionalTrimmedString(userObj, "username")
            val version = readOptionalNonNegativeLong(userObj, "version")

            return AccountProfileInfo(
                userId = userId,
                nickname = nickname,
                username = username,
                version = version,
            )
        }

        private fun parseCanonicalUserId(raw: Any?): String? {
            if (raw == null || raw === JSONObject.NULL) return null
            return when (raw) {
                is String -> raw.trim().takeIf { it.isNotEmpty() && !it.equals("null", ignoreCase = true) }
                is Int -> raw.toString()
                is Long -> raw.toString()
                is Number -> {
                    val bd = runCatching { BigDecimal(raw.toString()) }.getOrNull() ?: return null
                    val stripped = bd.stripTrailingZeros()
                    if (stripped.scale() <= 0) stripped.toPlainString() else raw.toString()
                }
                else -> null
            }
        }

        private fun readOptionalTrimmedString(obj: JSONObject, key: String): String? {
            if (!obj.has(key) || obj.isNull(key)) return null
            val value = obj.opt(key) as? String ?: return null
            return value.trim().takeIf { it.isNotEmpty() }
        }

        private fun readOptionalNonNegativeLong(obj: JSONObject, key: String): Long? {
            if (!obj.has(key) || obj.isNull(key)) return null
            val raw = obj.opt(key)
            val parsed = when (raw) {
                is Int -> raw.toLong()
                is Long -> raw
                is Number -> {
                    val d = raw.toDouble()
                    if (d.isFinite() && d >= 0.0 && d == d.toLong().toDouble()) d.toLong() else null
                }
                is String -> raw.trim().toLongOrNull()
                else -> null
            }
            return parsed?.takeIf { it >= 0L }
        }
    }
}
