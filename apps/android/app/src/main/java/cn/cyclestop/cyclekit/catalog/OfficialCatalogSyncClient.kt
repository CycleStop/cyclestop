package cn.cyclestop.cyclekit.catalog

import cn.cyclestop.cyclekit.Distribution

import android.content.Context
import cn.cyclestop.cyclekit.auth.EmbeddedFetchAllowlist
import cn.cyclestop.cyclekit.auth.MobileOAuthClient
import cn.cyclestop.cyclekit.auth.OAuthErrorCode
import cn.cyclestop.cyclekit.auth.OAuthException
import cn.cyclestop.cyclekit.auth.CycleKitAuthConstants
import cn.cyclestop.cyclekit.auth.SingleFlightTokenRefresher
import cn.cyclestop.cyclekit.auth.TokenRedactor
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.net.URLEncoder
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.time.Instant
import java.util.concurrent.TimeUnit

enum class OfficialCatalogSyncStatus {
    UPDATED,
    NOT_MODIFIED,
    UNAUTHENTICATED,
    FAILED,
}

data class OfficialCatalogSyncResult(
    val status: OfficialCatalogSyncStatus,
    val catalogVersion: String? = null,
    val etag: String? = null,
    val entryCount: Int = 0,
    val fetchedDetailCount: Int = 0,
    val reusedCacheCount: Int = 0,
    val syncedAt: String? = null,
    val errorCode: String? = null,
    val errorMessage: String? = null,
) {
    val isSuccess: Boolean
        get() = status == OfficialCatalogSyncStatus.UPDATED || status == OfficialCatalogSyncStatus.NOT_MODIFIED
}

/**
 * Cloud official workout catalog sync client mirroring Desktop `officialCatalogSync.ts`.
 *
 * - Fetches `GET /platform/api/v1/workouts/official` with `If-None-Match` ETag support.
 * - Incrementally fetches changed/missing details via `GET /platform/api/v1/workouts/official/{workoutId}`
 *   (bounded to 128KB per detail, 2MB for index).
 * - Verifies `"sha256:" + sha256(canonicalPayload) == item.contentHash` before accepting any entry.
 * - Atomically persists verified cache to `${Distribution.DATA}/catalog/official-workouts.json` retaining
 *   `catalogVersion`, `etag`, `syncedAt`, and `entries: [{ item, canonicalPayload, plazaProjection }]`
 *   so `OfflineCatalogRepository.readOfficialCloudWorkoutsCache()` reads it seamlessly offline.
 */
class OfficialCatalogSyncClient(
    private val tokenRefresher: SingleFlightTokenRefresher,
    private val cyclekitDataDir: File,
    httpClient: OkHttpClient = MobileOAuthClient.defaultNoRedirectHttpClient(),
    platformOrigin: String = CycleKitAuthConstants.DEFAULT_OAUTH_PLATFORM_ORIGIN,
    private val clockMs: () -> Long = System::currentTimeMillis,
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

    private val syncMutex = Mutex()

    private val client: OkHttpClient = httpClient.newBuilder()
        .followRedirects(false)
        .followSslRedirects(false)
        .connectTimeout(REQUEST_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        .readTimeout(REQUEST_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        .writeTimeout(REQUEST_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        .callTimeout(REQUEST_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        .build()

    private val officialWorkoutsCacheFile: File
        get() = File(
            File(cyclekitDataDir, OfflineCatalogRepository.CATALOG_CACHE_SUBDIR),
            OfflineCatalogRepository.OFFICIAL_WORKOUTS_FILENAME,
        )

    private class SyncFailure(
        val status: OfficialCatalogSyncStatus,
        val errorCode: String,
        val errorMessage: String,
    ) : Exception(TokenRedactor.redactLogText(errorMessage))

    private data class CachedEntry(
        val workoutId: String,
        val revision: Long,
        val contentHash: String,
        val item: JSONObject,
        val canonicalPayload: String,
        val plazaProjection: JSONObject?,
    )

    private data class LocalCatalogSnapshot(
        val catalogVersion: String,
        val etag: String?,
        val origin: String?,
        val syncedAt: String,
        val entriesById: Map<String, CachedEntry>,
    )

    private data class IndexItem(
        val workoutId: String,
        val revision: Long,
        val contentHash: String,
        val rawItem: JSONObject,
        val plazaProjection: JSONObject?,
    )

    private data class HttpJsonResponse(
        val statusCode: Int,
        val etag: String?,
        val jsonBody: JSONObject?,
    )

    /**
     * Synchronizes official cloud workouts into `${Distribution.DATA}/catalog/official-workouts.json`.
     * When [force] is false and a valid cached ETag exists for the same origin, sends `If-None-Match`
     * and returns [OfficialCatalogSyncStatus.NOT_MODIFIED] on HTTP 304 without rewriting entries.
     */
    suspend fun syncOfficialWorkouts(force: Boolean = false): OfficialCatalogSyncResult =
        syncMutex.withLock {
            withContext(Dispatchers.IO) {
                try {
                    syncInternal(force = force)
                } catch (e: CancellationException) {
                    throw e
                } catch (failure: SyncFailure) {
                    OfficialCatalogSyncResult(
                        status = failure.status,
                        errorCode = failure.errorCode,
                        errorMessage = TokenRedactor.redactLogText(failure.errorMessage),
                    )
                } catch (e: Exception) {
                    OfficialCatalogSyncResult(
                        status = OfficialCatalogSyncStatus.FAILED,
                        errorCode = "CATALOG_UNAVAILABLE",
                        errorMessage = TokenRedactor.redactLogText(e.message ?: "官方课程同步失败，请稍后重试"),
                    )
                }
            }
        }

    private suspend fun syncInternal(force: Boolean): OfficialCatalogSyncResult {
        val prior = readLocalSnapshot()
        val conditionalEtag = if (!force && prior != null && (prior.origin == null || prior.origin == normalizedOrigin)) {
            prior.etag
        } else {
            null
        }

        val indexUrl = "$normalizedOrigin$OFFICIAL_WORKOUTS_PATH"
        val indexResponse = executeAuthenticatedGet(
            url = indexUrl,
            maxBytes = INDEX_MAX_BYTES,
            ifNoneMatch = conditionalEtag,
        )

        val checkedAtIso = Instant.ofEpochMilli(clockMs()).toString()
        if (indexResponse.statusCode == 304) {
            if (prior == null || conditionalEtag == null) {
                throw SyncFailure(
                    status = OfficialCatalogSyncStatus.FAILED,
                    errorCode = "INVALID_CATALOG_RESPONSE",
                    errorMessage = "云端返回 304 但本地缺少有效官方课程缓存",
                )
            }
            // Refresh lastCheckedAt while preserving verified cached entries.
            writeSnapshotAtomically(
                catalogVersion = prior.catalogVersion,
                etag = prior.etag,
                syncedAt = prior.syncedAt,
                lastCheckedAt = checkedAtIso,
                entries = prior.entriesById.values.toList(),
            )
            return OfficialCatalogSyncResult(
                status = OfficialCatalogSyncStatus.NOT_MODIFIED,
                catalogVersion = prior.catalogVersion,
                etag = prior.etag,
                entryCount = prior.entriesById.size,
                fetchedDetailCount = 0,
                reusedCacheCount = prior.entriesById.size,
                syncedAt = prior.syncedAt,
            )
        }

        if (indexResponse.statusCode != 200 || indexResponse.jsonBody == null) {
            throw SyncFailure(
                status = OfficialCatalogSyncStatus.FAILED,
                errorCode = "CATALOG_UNAVAILABLE",
                errorMessage = "获取官方课程索引失败（HTTP ${indexResponse.statusCode}）",
            )
        }

        val payload = unwrapEnvelope(indexResponse.jsonBody)
        val rawItems = payload.optJSONArray("items") ?: payload.optJSONArray("entries")
            ?: throw SyncFailure(
                status = OfficialCatalogSyncStatus.FAILED,
                errorCode = "INVALID_CATALOG_INDEX",
                errorMessage = "官方课程索引响应缺少课程列表",
            )

        if (rawItems.length() == 0) {
            throw SyncFailure(
                status = OfficialCatalogSyncStatus.FAILED,
                errorCode = "EMPTY_OFFICIAL_CATALOG",
                errorMessage = "云端官方课程索引为空",
            )
        }
        if (rawItems.length() > MAX_INDEX_ENTRIES) {
            throw SyncFailure(
                status = OfficialCatalogSyncStatus.FAILED,
                errorCode = "CATALOG_INDEX_TOO_LARGE",
                errorMessage = "云端官方课程索引条目数超过安全上限（$MAX_INDEX_ENTRIES）",
            )
        }

        val catalogVersion = payload.optString("catalogVersion", "").trim().takeIf {
            it.isNotEmpty() && it.length <= 256
        } ?: prior?.catalogVersion ?: checkedAtIso

        val parsedItems = ArrayList<IndexItem>(rawItems.length())
        val seenIds = HashSet<String>(rawItems.length())
        for (i in 0 until rawItems.length()) {
            val rawObj = rawItems.optJSONObject(i)
                ?: throw SyncFailure(
                    status = OfficialCatalogSyncStatus.FAILED,
                    errorCode = "INVALID_CATALOG_INDEX",
                    errorMessage = "官方课程索引条目格式无效",
                )
            val parsed = parseIndexItem(rawObj)
            if (!seenIds.add(parsed.workoutId)) {
                throw SyncFailure(
                    status = OfficialCatalogSyncStatus.FAILED,
                    errorCode = "DUPLICATE_WORKOUT_ID",
                    errorMessage = "官方课程索引包含重复课程 ID",
                )
            }
            parsedItems.add(parsed)
        }

        val priorById = prior?.entriesById.orEmpty()
        val verifiedEntries = ArrayList<CachedEntry>(parsedItems.size)
        var fetchedDetailCount = 0
        var reusedCacheCount = 0

        for (item in parsedItems) {
            val cached = priorById[item.workoutId]
            if (cached != null) {
                if (item.revision < cached.revision ||
                    (item.revision == cached.revision && item.contentHash != cached.contentHash)
                ) {
                    throw SyncFailure(
                        status = OfficialCatalogSyncStatus.FAILED,
                        errorCode = "CATALOG_NON_MONOTONIC_REVISION",
                        errorMessage = "官方课程版本回退或哈希冲突：${item.workoutId}",
                    )
                }
            }

            if (cached != null &&
                cached.revision == item.revision &&
                cached.contentHash == item.contentHash &&
                verifyCanonicalPayload(item.workoutId, item.contentHash, cached.canonicalPayload)
            ) {
                verifiedEntries.add(
                    CachedEntry(
                        workoutId = item.workoutId,
                        revision = item.revision,
                        contentHash = item.contentHash,
                        item = item.rawItem,
                        canonicalPayload = cached.canonicalPayload,
                        plazaProjection = item.plazaProjection ?: cached.plazaProjection,
                    ),
                )
                reusedCacheCount += 1
                continue
            }

            val encodedId = URLEncoder.encode(item.workoutId, StandardCharsets.UTF_8.name())
            val detailUrl = "$normalizedOrigin$OFFICIAL_WORKOUTS_PATH/$encodedId"
            val detailResponse = executeAuthenticatedGet(
                url = detailUrl,
                maxBytes = DETAIL_MAX_BYTES,
                ifNoneMatch = null,
            )
            if (detailResponse.statusCode != 200 || detailResponse.jsonBody == null) {
                throw SyncFailure(
                    status = OfficialCatalogSyncStatus.FAILED,
                    errorCode = "CATALOG_UNAVAILABLE",
                    errorMessage = "拉取官方课程详情失败（HTTP ${detailResponse.statusCode}）",
                )
            }

            val detailPayload = unwrapEnvelope(detailResponse.jsonBody)
            val detailWorkoutId = detailPayload.optString("workoutId", "").trim()
            if (detailWorkoutId.isNotEmpty() && detailWorkoutId != item.workoutId) {
                throw SyncFailure(
                    status = OfficialCatalogSyncStatus.FAILED,
                    errorCode = "INVALID_CATALOG_DETAIL",
                    errorMessage = "官方课程详情 ID 与索引不一致",
                )
            }
            if (detailPayload.has("revision") && !detailPayload.isNull("revision")) {
                val detailRev = detailPayload.optLong("revision", -1L)
                if (detailRev != item.revision) {
                    throw SyncFailure(
                        status = OfficialCatalogSyncStatus.FAILED,
                        errorCode = "INVALID_CATALOG_DETAIL",
                        errorMessage = "官方课程详情版本号与索引不一致",
                    )
                }
            }
            val detailHash = detailPayload.optString("contentHash", "").trim()
            if (detailHash.isNotEmpty() && detailHash != item.contentHash) {
                throw SyncFailure(
                    status = OfficialCatalogSyncStatus.FAILED,
                    errorCode = "CATALOG_HASH_MISMATCH",
                    errorMessage = "官方课程详情哈希声明与索引不一致",
                )
            }

            val canonicalPayload = if (detailPayload.has("canonicalPayload") && !detailPayload.isNull("canonicalPayload")) {
                detailPayload.opt("canonicalPayload") as? String
            } else {
                null
            }
            if (canonicalPayload.isNullOrBlank()) {
                throw SyncFailure(
                    status = OfficialCatalogSyncStatus.FAILED,
                    errorCode = "INVALID_CATALOG_DETAIL",
                    errorMessage = "官方课程详情缺少 canonicalPayload",
                )
            }
            if (canonicalPayload.toByteArray(StandardCharsets.UTF_8).size > DETAIL_MAX_BYTES) {
                throw SyncFailure(
                    status = OfficialCatalogSyncStatus.FAILED,
                    errorCode = "CATALOG_RESPONSE_TOO_LARGE",
                    errorMessage = "官方课程详情超出 128KB 安全上限",
                )
            }
            if (!verifyCanonicalPayload(item.workoutId, item.contentHash, canonicalPayload)) {
                throw SyncFailure(
                    status = OfficialCatalogSyncStatus.FAILED,
                    errorCode = "CATALOG_HASH_MISMATCH",
                    errorMessage = "官方课程 SHA-256 校验失败：${item.workoutId}",
                )
            }

            val detailProjection = detailPayload.optJSONObject("plazaProjection")
            verifiedEntries.add(
                CachedEntry(
                    workoutId = item.workoutId,
                    revision = item.revision,
                    contentHash = item.contentHash,
                    item = item.rawItem,
                    canonicalPayload = canonicalPayload,
                    plazaProjection = item.plazaProjection ?: detailProjection,
                ),
            )
            fetchedDetailCount += 1
        }

        val syncedAtIso = Instant.ofEpochMilli(clockMs()).toString()
        val effectiveEtag = indexResponse.etag
        writeSnapshotAtomically(
            catalogVersion = catalogVersion,
            etag = effectiveEtag,
            syncedAt = syncedAtIso,
            lastCheckedAt = checkedAtIso,
            entries = verifiedEntries,
        )

        return OfficialCatalogSyncResult(
            status = OfficialCatalogSyncStatus.UPDATED,
            catalogVersion = catalogVersion,
            etag = effectiveEtag,
            entryCount = verifiedEntries.size,
            fetchedDetailCount = fetchedDetailCount,
            reusedCacheCount = reusedCacheCount,
            syncedAt = syncedAtIso,
        )
    }

    private suspend fun executeAuthenticatedGet(
        url: String,
        maxBytes: Int,
        ifNoneMatch: String?,
    ): HttpJsonResponse {
        val token = acquireAccessToken(forceRefresh = false)
        var response = executeRawGet(url, token, maxBytes, ifNoneMatch)
        if (response.statusCode == 401) {
            val refreshed = acquireAccessToken(staleAccessToken = token)
            response = executeRawGet(url, refreshed, maxBytes, ifNoneMatch)
        }
        if (response.statusCode == 401) {
            throw SyncFailure(
                status = OfficialCatalogSyncStatus.UNAUTHENTICATED,
                errorCode = "CATALOG_UNAUTHORIZED",
                errorMessage = "登录状态已过期，请重新登录后再同步官方课程",
            )
        }
        if (response.statusCode == 403) {
            throw SyncFailure(
                status = OfficialCatalogSyncStatus.FAILED,
                errorCode = "PLATFORM_ACCESS_DENIED",
                errorMessage = "当前账号暂无云端官方课程访问权限",
            )
        }
        return response
    }

    private suspend fun acquireAccessToken(
        forceRefresh: Boolean = false,
        staleAccessToken: String? = null,
    ): String {
        return try {
            val token = if (staleAccessToken != null) {
                tokenRefresher.refreshAfterUnauthorized(staleAccessToken)
            } else {
                tokenRefresher.getValidAccessToken(forceRefresh = forceRefresh)
            }
            if (token.isNullOrBlank()) {
                throw SyncFailure(
                    status = OfficialCatalogSyncStatus.UNAUTHENTICATED,
                    errorCode = "UNAUTHENTICATED",
                    errorMessage = "当前未登录，使用本地课程库",
                )
            }
            token
        } catch (e: CancellationException) {
            throw e
        } catch (e: SyncFailure) {
            throw e
        } catch (e: OAuthException) {
            if (e.code == OAuthErrorCode.OAUTH_SESSION_REVOKED) {
                throw SyncFailure(
                    status = OfficialCatalogSyncStatus.UNAUTHENTICATED,
                    errorCode = "OAUTH_SESSION_REVOKED",
                    errorMessage = "登录状态已过期，请重新登录",
                )
            }
            throw SyncFailure(
                status = OfficialCatalogSyncStatus.FAILED,
                errorCode = "CATALOG_UNAVAILABLE",
                errorMessage = "刷新登录凭据失败，暂无法同步官方课程",
            )
        }
    }

    private fun executeRawGet(
        url: String,
        token: String,
        maxBytes: Int,
        ifNoneMatch: String?,
    ): HttpJsonResponse {
        val builder = Request.Builder()
            .url(url)
            .get()
            .header("Authorization", "Bearer $token")
            .header("Accept", "application/json")
        if (!ifNoneMatch.isNullOrBlank()) {
            builder.header("If-None-Match", ifNoneMatch)
        }

        val response: Response = try {
            client.newCall(builder.build()).execute()
        } catch (e: IOException) {
            throw SyncFailure(
                status = OfficialCatalogSyncStatus.FAILED,
                errorCode = "CATALOG_UNAVAILABLE",
                errorMessage = "网络不可用，暂无法同步云端官方课程",
            )
        }

        return response.use { res ->
            if (res.code == 304) {
                return@use HttpJsonResponse(
                    statusCode = 304,
                    etag = sanitizeEtag(res.header("ETag")),
                    jsonBody = null,
                )
            }
            if (res.isRedirect || res.code in 300..399) {
                throw SyncFailure(
                    status = OfficialCatalogSyncStatus.FAILED,
                    errorCode = "PLATFORM_REDIRECT_REFUSED",
                    errorMessage = "已拒绝官方课程接口的重定向响应",
                )
            }
            val parsedEtag = sanitizeEtag(res.header("ETag"))
            if (res.code != 200) {
                return@use HttpJsonResponse(
                    statusCode = res.code,
                    etag = parsedEtag,
                    jsonBody = null,
                )
            }
            val rawText = readBoundedUtf8(res, maxBytes)
            val json = try {
                JSONObject(rawText)
            } catch (_: Exception) {
                throw SyncFailure(
                    status = OfficialCatalogSyncStatus.FAILED,
                    errorCode = "INVALID_CATALOG_RESPONSE",
                    errorMessage = "官方课程接口返回了无效的 JSON",
                )
            }
            HttpJsonResponse(
                statusCode = res.code,
                etag = parsedEtag,
                jsonBody = json,
            )
        }
    }

    private fun readBoundedUtf8(response: Response, maxBytes: Int): String {
        val contentLength = response.header("Content-Length")?.trim()?.toLongOrNull()
        if (contentLength != null && contentLength > maxBytes.toLong()) {
            throw SyncFailure(
                status = OfficialCatalogSyncStatus.FAILED,
                errorCode = "CATALOG_RESPONSE_TOO_LARGE",
                errorMessage = "官方课程响应超出允许大小",
            )
        }
        val body = response.body ?: throw SyncFailure(
            status = OfficialCatalogSyncStatus.FAILED,
            errorCode = "INVALID_CATALOG_RESPONSE",
            errorMessage = "官方课程响应体为空",
        )
        val out = ByteArrayOutputStream()
        val buffer = ByteArray(8192)
        var total = 0
        try {
            body.byteStream().use { input ->
                while (true) {
                    val read = input.read(buffer)
                    if (read <= 0) break
                    total += read
                    if (total > maxBytes) {
                        throw SyncFailure(
                            status = OfficialCatalogSyncStatus.FAILED,
                            errorCode = "CATALOG_RESPONSE_TOO_LARGE",
                            errorMessage = "官方课程响应超出允许大小",
                        )
                    }
                    out.write(buffer, 0, read)
                }
            }
        } catch (e: SyncFailure) {
            throw e
        } catch (_: IOException) {
            throw SyncFailure(
                status = OfficialCatalogSyncStatus.FAILED,
                errorCode = "CATALOG_UNAVAILABLE",
                errorMessage = "读取官方课程响应失败",
            )
        }
        return try {
            val decoder = StandardCharsets.UTF_8.newDecoder()
                .onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT)
            decoder.decode(ByteBuffer.wrap(out.toByteArray())).toString()
        } catch (_: Exception) {
            throw SyncFailure(
                status = OfficialCatalogSyncStatus.FAILED,
                errorCode = "INVALID_CATALOG_RESPONSE",
                errorMessage = "官方课程响应编码无效",
            )
        }
    }

    private fun parseIndexItem(rawObj: JSONObject): IndexItem {
        val itemObj = rawObj.optJSONObject("item") ?: rawObj
        val workoutId = itemObj.optString("workoutId", "")
            .ifBlank { itemObj.optString("id", "") }
            .trim()
        if (!WORKOUT_ID_RE.matches(workoutId)) {
            throw SyncFailure(
                status = OfficialCatalogSyncStatus.FAILED,
                errorCode = "INVALID_CATALOG_INDEX",
                errorMessage = "官方课程索引包含非法的 workoutId",
            )
        }
        val contentHash = itemObj.optString("contentHash", "").trim()
        if (!CONTENT_HASH_RE.matches(contentHash)) {
            throw SyncFailure(
                status = OfficialCatalogSyncStatus.FAILED,
                errorCode = "INVALID_CATALOG_INDEX",
                errorMessage = "官方课程索引包含非法的 contentHash：$workoutId",
            )
        }
        val revision = if (itemObj.has("revision") && !itemObj.isNull("revision")) {
            itemObj.optLong("revision", -1L)
        } else {
            1L
        }
        if (revision < 1L) {
            throw SyncFailure(
                status = OfficialCatalogSyncStatus.FAILED,
                errorCode = "INVALID_CATALOG_INDEX",
                errorMessage = "官方课程索引版本号无效：$workoutId",
            )
        }
        val plazaProjection = itemObj.optJSONObject("plazaProjection")
            ?: rawObj.optJSONObject("plazaProjection")

        return IndexItem(
            workoutId = workoutId,
            revision = revision,
            contentHash = contentHash,
            rawItem = itemObj,
            plazaProjection = plazaProjection,
        )
    }

    private fun readLocalSnapshot(): LocalCatalogSnapshot? {
        val file = officialWorkoutsCacheFile
        if (!file.exists() || !file.isFile) return null
        return runCatching {
            val raw = file.readText(StandardCharsets.UTF_8)
            val root = JSONObject(raw)
            val entriesArray = root.optJSONArray("entries") ?: return@runCatching null
            val entriesById = LinkedHashMap<String, CachedEntry>()
            for (i in 0 until entriesArray.length()) {
                val row = entriesArray.optJSONObject(i) ?: continue
                val itemObj = row.optJSONObject("item") ?: continue
                val workoutId = itemObj.optString("workoutId", "")
                    .ifBlank { itemObj.optString("id", "") }
                    .trim()
                val contentHash = itemObj.optString("contentHash", "").trim()
                val revision = itemObj.optLong("revision", 1L)
                val canonicalPayload = row.optString("canonicalPayload", "")
                if (!WORKOUT_ID_RE.matches(workoutId) ||
                    !CONTENT_HASH_RE.matches(contentHash) ||
                    revision < 1L ||
                    canonicalPayload.isBlank()
                ) {
                    continue
                }
                if (!verifyCanonicalPayload(workoutId, contentHash, canonicalPayload)) {
                    continue
                }
                entriesById[workoutId] = CachedEntry(
                    workoutId = workoutId,
                    revision = revision,
                    contentHash = contentHash,
                    item = itemObj,
                    canonicalPayload = canonicalPayload,
                    plazaProjection = row.optJSONObject("plazaProjection")
                        ?: itemObj.optJSONObject("plazaProjection"),
                )
            }
            if (entriesById.isEmpty()) return@runCatching null
            val catalogVersion = root.optString("catalogVersion", "").trim()
                .ifEmpty { "cached" }
            val syncedAt = root.optString("syncedAt", "").trim()
                .ifEmpty { Instant.ofEpochMilli(file.lastModified()).toString() }
            LocalCatalogSnapshot(
                catalogVersion = catalogVersion,
                etag = sanitizeEtag(root.optString("etag", "")),
                origin = root.optString("origin", "").trim().takeIf { it.isNotEmpty() },
                syncedAt = syncedAt,
                entriesById = entriesById,
            )
        }.getOrNull()
    }

    private fun writeSnapshotAtomically(
        catalogVersion: String,
        etag: String?,
        syncedAt: String,
        lastCheckedAt: String,
        entries: List<CachedEntry>,
    ) {
        val entriesJson = JSONArray()
        for (entry in entries) {
            val row = JSONObject().apply {
                put("item", entry.item)
                put("canonicalPayload", entry.canonicalPayload)
                if (entry.plazaProjection != null) {
                    put("plazaProjection", entry.plazaProjection)
                }
            }
            entriesJson.put(row)
        }
        val doc = JSONObject().apply {
            put("version", 1)
            put("catalogVersion", catalogVersion)
            put("etag", etag ?: JSONObject.NULL)
            put("origin", normalizedOrigin)
            put("syncedAt", syncedAt)
            put("lastCheckedAt", lastCheckedAt)
            put("entries", entriesJson)
        }
        writeTextAtomically(officialWorkoutsCacheFile, doc.toString())
    }

    private fun writeTextAtomically(targetFile: File, content: String) {
        val parent = targetFile.parentFile
        if (parent != null && !parent.exists()) {
            parent.mkdirs()
        }
        val bytes = content.toByteArray(StandardCharsets.UTF_8)
        val tmpFile = File(targetFile.parentFile, "${targetFile.name}.tmp")
        FileOutputStream(tmpFile).use { fos ->
            fos.write(bytes)
            fos.flush()
            fos.fd.sync()
        }
        if (!tmpFile.renameTo(targetFile)) {
            FileOutputStream(targetFile).use { fos ->
                fos.write(bytes)
                fos.flush()
                fos.fd.sync()
            }
            tmpFile.delete()
        }
    }

    companion object {
        const val OFFICIAL_WORKOUTS_PATH = "/platform/api/v1/workouts/official"
        const val INDEX_MAX_BYTES = 2 * 1024 * 1024
        const val DETAIL_MAX_BYTES = 128 * 1024
        const val MAX_INDEX_ENTRIES = 500
        private const val REQUEST_TIMEOUT_SECONDS = 10L

        private val WORKOUT_ID_RE = Regex("^[A-Za-z0-9_-]{1,256}$")
        private val CONTENT_HASH_RE = Regex("^sha256:[a-f0-9]{64}$")
        private val ETAG_RE = Regex("""^(?:W/)?"[\x21\x23-\x7e]{1,256}"$""")

        internal fun sanitizeEtag(raw: String?): String? {
            val trimmed = raw?.trim() ?: return null
            return trimmed.takeIf { ETAG_RE.matches(it) }
        }

        internal fun unwrapEnvelope(root: JSONObject): JSONObject {
            if (root.optBoolean("ok", false)) {
                val data = root.optJSONObject("data")
                if (data != null) return data
            }
            return root
        }

        internal fun computeContentHash(canonicalPayload: String): String {
            val digest = MessageDigest.getInstance("SHA-256")
                .digest(canonicalPayload.toByteArray(StandardCharsets.UTF_8))
            return "sha256:" + digest.joinToString("") { "%02x".format(it) }
        }

        internal fun verifyCanonicalPayload(expectedWorkoutId: String, expectedContentHash: String, canonicalPayload: String) =
            WorkoutWire.verified(expectedWorkoutId, expectedContentHash, canonicalPayload) != null

        internal fun verifyCanonicalIdentity(
            expectedWorkoutId: String,
            expectedContentHash: String,
            canonicalPayload: String,
        ): Boolean {
            if (!CONTENT_HASH_RE.matches(expectedContentHash)) return false
            if (canonicalPayload.isBlank()) return false
            if (canonicalPayload.toByteArray(StandardCharsets.UTF_8).size > DETAIL_MAX_BYTES) return false
            if (computeContentHash(canonicalPayload) != expectedContentHash) return false
            val parsed = runCatching { JSONObject(canonicalPayload) }.getOrNull() ?: return false
            val payloadId = parsed.optString("id", "")
                .ifBlank { parsed.optString("workoutId", "") }
                .trim()
            if (payloadId.isEmpty() || payloadId != expectedWorkoutId) return false
            return true
        }

        fun create(
            context: Context,
            tokenRefresher: SingleFlightTokenRefresher,
            httpClient: OkHttpClient = MobileOAuthClient.defaultNoRedirectHttpClient(),
            platformOrigin: String = CycleKitAuthConstants.DEFAULT_OAUTH_PLATFORM_ORIGIN,
            allowedOrigins: Set<String> = setOf(CycleKitAuthConstants.DEFAULT_OAUTH_PLATFORM_ORIGIN),
        ): OfficialCatalogSyncClient {
            val cyclekitDataDir = File(context.applicationContext.filesDir, OfflineCatalogRepository.CYCLEKIT_DATA_DIR_NAME)
            return OfficialCatalogSyncClient(
                tokenRefresher = tokenRefresher,
                cyclekitDataDir = cyclekitDataDir,
                httpClient = httpClient,
                platformOrigin = platformOrigin,
                allowedOrigins = allowedOrigins,
            )
        }
    }
}
