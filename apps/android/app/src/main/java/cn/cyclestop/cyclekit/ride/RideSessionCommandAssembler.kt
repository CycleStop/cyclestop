package cn.cyclestop.cyclekit.ride

import android.content.res.AssetManager
import cn.cyclestop.cyclekit.packs.PackSelectionKey
import cn.cyclestop.cyclekit.packs.PackSource
import cn.cyclestop.cyclekit.packs.PackType
import cn.cyclestop.cyclekit.packs.SceneRegistry
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.nio.charset.StandardCharsets

/**
 * Pure asset reader abstraction for `:ride`-process local catalog loading
 * (avoids passing >1 MB segment JSON over Android Binder).
 */
fun interface RideCatalogAssetReader {
    fun readText(relativePath: String): String?
}

class AndroidRideCatalogAssetReader(
    private val assetManager: AssetManager,
    private val rootPath: String = "cyclekit-catalog",
    private val fallbackRoots: List<String> = listOf("open-packs"),
) : RideCatalogAssetReader {
    override fun readText(relativePath: String): String? {
        val normalized = relativePath.trimStart('/')
        if (normalized.isEmpty() || normalized.contains("..") || normalized.contains('\\')) return null
        val roots = buildList {
            if (rootPath.isNotBlank()) add(rootPath)
            addAll(fallbackRoots.filter { it.isNotBlank() && it != rootPath })
        }
        for (root in roots) {
            val fullPath = "$root/$normalized"
            val text = runCatching {
                assetManager.open(fullPath).bufferedReader(StandardCharsets.UTF_8).use { it.readText() }
            }.getOrNull()
            if (text != null) return text
        }
        return null
    }
}

sealed class RideStartAssemblyResult {
    data class Success(
        val launchKind: String,
        val createCommandJson: String,
        val startCommandJson: String,
        val activeWorkoutId: String?,
        val activeRouteId: String?
    ) : RideStartAssemblyResult()

    data class Failure(
        val code: String,
        val detail: String
    ) : RideStartAssemblyResult()
}

data class EngineCommandCheckResult(
    val ok: Boolean,
    val errorCode: String? = null,
    val errorMessage: String? = null,
    val payload: JSONObject? = null
)

/**
 * Assembles `CycleKitCoreEngine`-authoritative JSON commands (`activity.create` + `activity.start`)
 * inside the `:ride` process from a lightweight launch config JSON (a few hundred bytes over AIDL).
 *
 * Strictly enforces:
 * - `owner_scope`: `"guest"` or `"user:<64 lowercase hex>"`
 * - `WORKOUT_ERG`: full catalog workout JSON + `"setup"`
 * - `ROUTE_SIM`: `"session_kind": "segment_sim"` + full `"segment"` + `"segment_setup"` + optional `"paired_segment"`
 * - `FREE_RIDE`: `"workout"` with `mode_preset: "free_ride"`
 */
class RideSessionCommandAssembler(
    private val assetReader: RideCatalogAssetReader,
    private val cyclekitDataDir: File? = null,
    private val openPackSceneRegistry: SceneRegistry? = null,
) {

    fun assembleStartCommands(launchConfigJson: String): RideStartAssemblyResult {
        val cfg = runCatching { JSONObject(launchConfigJson) }.getOrNull()
            ?: return RideStartAssemblyResult.Failure("INVALID_LAUNCH_CONFIG", "launchConfigJson 不是合法 JSON")

        val rawScope = cfg.optString("ownerScope", "").trim()
        val ownerScope = when {
            rawScope.isEmpty() -> "guest"
            isValidOwnerScope(rawScope) -> rawScope
            else -> return RideStartAssemblyResult.Failure(
                "INVALID_OWNER_SCOPE",
                "非法的 ownerScope='$rawScope'（仅允许 \"guest\" 或 \"user:<64位小写hex>\"）"
            )
        }

        val launchKind = cfg.optString("launchKind", "FREE_RIDE").trim().uppercase()
        val title = cfg.optString("title", "").trim()
        val worldId = cfg.optString("worldId", "").trim()
        val ftpWatts = cfg.optInt("ftpWatts", DEFAULT_FTP_WATTS).coerceIn(50, 600)
        val intensityPercent = cfg.optInt("intensityPercent", 100).coerceIn(50, 150)
        val riderWeightKg = cfg.optDouble("riderWeightKg", DEFAULT_RIDER_WEIGHT_KG)
            .let { if (it.isFinite()) it.coerceIn(30.0, 200.0) else DEFAULT_RIDER_WEIGHT_KG }
        val trainerDifficultyPercent = cfg.optInt("trainerDifficultyPercent", 100).coerceIn(0, 100)
        val warmupEnabled = cfg.optBoolean("warmupEnabled", false)

        val createParams = when (launchKind) {
            "WORKOUT_ERG" -> {
                val workoutId = cfg.optString("workoutId", "").trim()
                val inlineRaw = cfg.optString("inlineWorkoutJson", "").trim()
                val workoutObj = if (workoutId.startsWith("planned:") && inlineRaw.isNotEmpty()) {
                    runCatching { JSONObject(inlineRaw) }.getOrNull()
                        ?: return RideStartAssemblyResult.Failure(
                            "INVALID_INLINE_WORKOUT",
                            "云端排期课程 JSON 解析失败: $workoutId"
                        )
                } else {
                    if (!isSafeAssetId(workoutId)) {
                        return RideStartAssemblyResult.Failure("INVALID_WORKOUT_ID", "非法的 workoutId='$workoutId'")
                    }
                    loadWorkoutJsonObject(workoutId)
                        ?: return RideStartAssemblyResult.Failure(
                            "WORKOUT_ASSET_NOT_FOUND",
                            "未在离线目录找到课程 JSON: $workoutId"
                        )
                }
                val resolvedWorkoutId = workoutObj.optString("id", workoutId).ifBlank { workoutId }
                // CycleKitCoreEngine ActivitySetup only accepts "alpine-lakeside" for workout kinematics;
                // the selected 3D scenic worldId (e.g., "synthetic-short-climb") is rendered by the 3D viewport layer.
                val virtualRouteId = DEFAULT_VIRTUAL_ROUTE_ID
                val rawControlMode = cfg.optString("globalControlMode", "")
                    .ifBlank { cfg.optString("controlMode", "") }
                    .trim()
                    .lowercase()
                val globalControlMode = if (rawControlMode == "free_ride") "free_ride" else "erg"
                JSONObject().apply {
                    put("owner_scope", ownerScope)
                    put("workout", workoutObj)
                    put(
                        "setup",
                        JSONObject().apply {
                            put("workout_id", resolvedWorkoutId)
                            put("baseline_ftp_watts", ftpWatts)
                            put("intensity_percent", intensityPercent)
                            put("global_control_mode", globalControlMode)
                            put("rider_weight_kg", riderWeightKg)
                            put("virtual_route_id", virtualRouteId)
                        }
                    )
                }
            }

            "ROUTE_SIM" -> {
                val segmentId = cfg.optString("segmentId", "").trim()
                if (!isSafeAssetId(segmentId)) {
                    return RideStartAssemblyResult.Failure("INVALID_SEGMENT_ID", "非法的 segmentId='$segmentId'")
                }
                val segmentSource = cfg.optString("segmentSource", "").trim().lowercase()
                val packSourceWire = cfg.optString("packSource", "").trim().lowercase()
                val packId = cfg.optString("packId", "").trim().takeIf { it.isNotEmpty() }
                val packVersion = cfg.optString("packVersion", "").trim().takeIf { it.isNotEmpty() }
                val packDigest = cfg.optString("packDigest", "").trim().takeIf { it.isNotEmpty() }

                val segmentObj = when {
                    segmentSource == "local-unverified" || packSourceWire == "local" -> {
                        resolveExactVerifiedOpenPackSegment(
                            source = PackSource.LOCAL,
                            packId = packId,
                            packVersion = packVersion,
                            packDigest = packDigest,
                            segmentId = segmentId,
                        ) ?: return RideStartAssemblyResult.Failure(
                            "UNVERIFIED_LOCAL_SCENE_PAYLOAD",
                            "本地场景包缺少独立校验的物理引擎 v2 路线数据，禁止借用同名内置或官方路线发车: $segmentId"
                        )
                    }
                    segmentSource == "open-pack" -> {
                        val registry = openPackSceneRegistry
                        if (registry != null) {
                            if (registry.isSegmentQuarantined(segmentId)) {
                                return RideStartAssemblyResult.Failure(
                                    "QUARANTINED_OPEN_PACK_SEGMENT",
                                    "开放资产场景包路线校验未通过，已阻断回退到旧目录: $segmentId"
                                )
                            }
                            val parsedSource = PackSource.fromWireValue(packSourceWire)
                            val raw = if (parsedSource != null && packId != null && packVersion != null && packDigest != null) {
                                val exact = registry.findBySelection(
                                    PackSelectionKey(parsedSource, PackType.SCENE, packId, packVersion, packDigest)
                                )
                                if (exact != null && registry.hasVerifiedEngineSegment(exact) && exact.segmentId == segmentId) {
                                    exact.segmentJsonText
                                } else {
                                    null
                                }
                            } else {
                                registry.loadSegmentJson(segmentId)
                            }
                            raw?.let { runCatching { JSONObject(it) }.getOrNull() }
                                ?: return RideStartAssemblyResult.Failure(
                                    "OPEN_PACK_SEGMENT_NOT_FOUND",
                                    "未找到已校验的开放资产场景包路线 JSON（禁止回退旧目录）: $segmentId"
                                )
                        } else {
                            loadSegmentJsonObject(segmentId)
                                ?: return RideStartAssemblyResult.Failure(
                                    "SEGMENT_ASSET_NOT_FOUND",
                                    "未在离线目录找到路段 JSON: $segmentId"
                                )
                        }
                    }
                    segmentSource == "official-catalog" -> {
                        if (openPackSceneRegistry?.isSegmentQuarantined(segmentId) == true) {
                            return RideStartAssemblyResult.Failure(
                                "QUARANTINED_OPEN_PACK_SEGMENT",
                                "路段已被隔离，已阻断发车: $segmentId"
                            )
                        }
                        loadSegmentJsonObject(segmentId)
                            ?: return RideStartAssemblyResult.Failure(
                                "SEGMENT_ASSET_NOT_FOUND",
                                "未在离线目录找到路段 JSON: $segmentId"
                            )
                    }
                    else -> {
                        // Unspecified source: strictly follow open-pack validation order FIRST,
                        // NEVER fall back to legacy cyclekit-catalog for quarantined open-pack segmentIds.
                        val registry = openPackSceneRegistry
                        if (registry != null) {
                            if (registry.isSegmentQuarantined(segmentId)) {
                                return RideStartAssemblyResult.Failure(
                                    "QUARANTINED_OPEN_PACK_SEGMENT",
                                    "开放资产场景包路线校验未通过，已阻断回退到旧目录: $segmentId"
                                )
                            }
                            registry.loadSegmentJson(segmentId)
                                ?.let { runCatching { JSONObject(it) }.getOrNull() }
                                ?: loadSegmentJsonObject(segmentId)
                                ?: return RideStartAssemblyResult.Failure(
                                    "SEGMENT_ASSET_NOT_FOUND",
                                    "未在离线目录找到路段 JSON: $segmentId"
                                )
                        } else {
                            loadSegmentJsonObject(segmentId)
                                ?: return RideStartAssemblyResult.Failure(
                                    "SEGMENT_ASSET_NOT_FOUND",
                                    "未在离线目录找到路段 JSON: $segmentId"
                                )
                        }
                    }
                }
                val requestedPairedId = cfg.optString("pairedSegmentId", "").trim()
                val resolvedPairedId = requestedPairedId.ifBlank {
                    if (segmentSource == "open-pack" || segmentSource == "local-unverified") {
                        ""
                    } else {
                        resolveDefaultPairedSegmentId(segmentId).orEmpty()
                    }
                }
                val pairedSegmentObj = if (resolvedPairedId.isNotBlank()) {
                    if (!isSafeAssetId(resolvedPairedId)) {
                        return RideStartAssemblyResult.Failure(
                            "INVALID_PAIRED_SEGMENT_ID",
                            "非法的 pairedSegmentId='$resolvedPairedId'"
                        )
                    }
                    loadSegmentJsonObject(resolvedPairedId)
                } else {
                    null
                }
                JSONObject().apply {
                    put("session_kind", "segment_sim")
                    put("owner_scope", ownerScope)
                    put("segment", segmentObj)
                    if (pairedSegmentObj != null) {
                        put("paired_segment", pairedSegmentObj)
                    }
                    put(
                        "segment_setup",
                        JSONObject().apply {
                            put("segment_id", segmentObj.optString("id", segmentId).ifBlank { segmentId })
                            put("rider_weight_kg", riderWeightKg)
                            put("trainer_difficulty_percent", trainerDifficultyPercent)
                            put("warmup_enabled", warmupEnabled)
                            put("baseline_ftp_watts", ftpWatts)
                            put("global_control_mode", "sim")
                        }
                    )
                }
            }

            "FREE_RIDE" -> {
                JSONObject().apply {
                    put("owner_scope", ownerScope)
                    put(
                        "workout",
                        JSONObject().apply {
                            put("id", "free-ride")
                            put("name", title.ifBlank { "自由骑行" })
                            put("global_mode_preset", "free_ride")
                            put(
                                "steps",
                                JSONArray().put(
                                    JSONObject().apply {
                                        put("id", "free-ride-1")
                                        put("duration_seconds", 3600)
                                        put("mode_preset", "free_ride")
                                    }
                                )
                            )
                        }
                    )
                }
            }

            else -> {
                return RideStartAssemblyResult.Failure("UNSUPPORTED_LAUNCH_KIND", "不支持的开骑模式: $launchKind")
            }
        }

        val createCommandJson = JSONObject().apply {
            put("method", "activity.create")
            put("params", createParams)
        }.toString()

        val startCommandJson = JSONObject().apply {
            put("method", "activity.start")
            put("params", JSONObject())
        }.toString()

        val activeWorkoutId = when (launchKind) {
            "WORKOUT_ERG" -> cfg.optString("workoutId", "").takeIf { it.isNotBlank() }
            "FREE_RIDE" -> "free-ride"
            else -> null
        }
        val activeRouteId = when (launchKind) {
            "ROUTE_SIM" -> cfg.optString("segmentId", "").takeIf { it.isNotBlank() }
                ?: worldId.takeIf { it.isNotBlank() }
            else -> worldId.takeIf { it.isNotBlank() }
        }

        return RideStartAssemblyResult.Success(
            launchKind = launchKind,
            createCommandJson = createCommandJson,
            startCommandJson = startCommandJson,
            activeWorkoutId = activeWorkoutId,
            activeRouteId = activeRouteId
        )
    }

    private fun loadWorkoutJsonObject(workoutId: String): JSONObject? {
        // 1. Direct asset match: workouts/<workoutId>.json
        assetReader.readText("workouts/$workoutId.json")?.let { raw ->
            runCatching { JSONObject(raw) }.getOrNull()?.let { return it }
        }
        // 2. Scan manifest.json workouts in case filename differs from id
        val manifestRaw = assetReader.readText("manifest.json")
        if (manifestRaw != null) {
            val manifest = runCatching { JSONObject(manifestRaw) }.getOrNull()
            val arr = manifest?.optJSONArray("workouts")
            if (arr != null) {
                for (i in 0 until arr.length()) {
                    val fileName = arr.optString(i, "").trim()
                    if (fileName.isBlank()) continue
                    val raw = assetReader.readText("workouts/$fileName") ?: continue
                    val obj = runCatching { JSONObject(raw) }.getOrNull() ?: continue
                    if (obj.optString("id", "").trim() == workoutId) {
                        return obj
                    }
                }
            }
        }
        // 3. Check cloud-cached official-workouts.json in cyclekitDataDir
        //    Supports both OfficialCatalogSyncClient format (`{ entries: [{ item, canonicalPayload, plazaProjection }] }`)
        //    and legacy array / `{ workouts: [...] }` / `{ items: [...] }` formats.
        val cacheFile = cyclekitDataDir?.let { File(File(it, "catalog"), "official-workouts.json") }
        if (cacheFile != null && cacheFile.exists() && cacheFile.isFile) {
            val raw = runCatching { cacheFile.readText(StandardCharsets.UTF_8) }.getOrNull()
            if (raw != null) {
                val rootObj = runCatching { JSONObject(raw) }.getOrNull()
                val entries = rootObj?.optJSONArray("entries")
                if (entries != null) {
                    for (i in 0 until entries.length()) {
                        val entry = entries.optJSONObject(i) ?: continue
                        val canonicalRaw = entry.optString("canonicalPayload", "").trim()
                        val payloadObj = if (canonicalRaw.isNotEmpty()) {
                            runCatching { JSONObject(canonicalRaw) }.getOrNull()
                        } else {
                            entry.optJSONObject("canonicalPayload")
                        }
                        val itemObj = entry.optJSONObject("item")
                        val candidateId = payloadObj?.optString("id", "").orEmpty()
                            .ifBlank { payloadObj?.optString("workoutId", "").orEmpty() }
                            .ifBlank { itemObj?.optString("workoutId", "").orEmpty() }
                            .ifBlank { itemObj?.optString("id", "").orEmpty() }
                            .trim()
                        if (candidateId == workoutId && payloadObj != null) {
                            return payloadObj
                        }
                    }
                }
                val arr = runCatching { JSONArray(raw) }.getOrNull()
                    ?: rootObj?.optJSONArray("workouts")
                    ?: rootObj?.optJSONArray("items")
                if (arr != null) {
                    for (i in 0 until arr.length()) {
                        val obj = arr.optJSONObject(i) ?: continue
                        val candidateId = obj.optString("id", "")
                            .ifBlank { obj.optString("workoutId", "") }
                            .trim()
                        if (candidateId == workoutId) {
                            return obj
                        }
                    }
                }
            }
        }
        return null
    }

    private fun resolveExactVerifiedOpenPackSegment(
        source: PackSource,
        packId: String?,
        packVersion: String?,
        packDigest: String?,
        segmentId: String,
    ): JSONObject? {
        val registry = openPackSceneRegistry ?: return null
        if (packId.isNullOrBlank() || packVersion.isNullOrBlank() || packDigest.isNullOrBlank()) return null
        val pack = registry.findBySelection(
            PackSelectionKey(source, PackType.SCENE, packId, packVersion, packDigest)
        ) ?: return null
        if (!registry.hasVerifiedEngineSegment(pack) || pack.segmentId != segmentId) return null
        return pack.segmentJsonText?.let { runCatching { JSONObject(it) }.getOrNull() }
    }

    private fun loadSegmentJsonObject(segmentId: String): JSONObject? {
        val raw = assetReader.readText("segments/$segmentId.json") ?: return null
        return runCatching { JSONObject(raw) }.getOrNull()
    }

    companion object {
        const val DEFAULT_FTP_WATTS: Int = 250
        const val DEFAULT_RIDER_WEIGHT_KG: Double = 70.0
        const val DEFAULT_VIRTUAL_ROUTE_ID: String = "alpine-lakeside"

        private val OWNER_SCOPE_USER_REGEX = Regex("^user:[0-9a-f]{64}$")
        private val SAFE_ASSET_ID_REGEX = Regex("^[A-Za-z0-9._:-]+$")

        fun isValidOwnerScope(scope: String): Boolean {
            return scope == "guest" || OWNER_SCOPE_USER_REGEX.matches(scope)
        }

        fun isSafeAssetId(id: String): Boolean {
            return id.isNotBlank() && !id.contains("..") && SAFE_ASSET_ID_REGEX.matches(id)
        }

        fun resolveDefaultPairedSegmentId(segmentId: String): String? =
            cn.cyclestop.cyclekit.Distribution.pairedSegments[segmentId]

        fun parseEngineCommandResponse(rawResponse: String): EngineCommandCheckResult {
            val trimmed = rawResponse.trim()
            if (trimmed.isEmpty()) {
                return EngineCommandCheckResult(
                    ok = false,
                    errorCode = "EMPTY_ENGINE_RESPONSE",
                    errorMessage = "引擎返回空响应"
                )
            }
            val obj = runCatching { JSONObject(trimmed) }.getOrNull()
                ?: return EngineCommandCheckResult(
                    ok = false,
                    errorCode = "MALFORMED_ENGINE_RESPONSE",
                    errorMessage = "引擎响应 JSON 解析失败: ${trimmed.take(120)}"
                )
            if (obj.has("ok") && !obj.optBoolean("ok", true)) {
                val errObj = obj.optJSONObject("error")
                val code = errObj?.optString("code")?.takeIf { it.isNotBlank() }
                    ?: obj.optString("code").takeIf { it.isNotBlank() }
                    ?: "ENGINE_COMMAND_REJECTED"
                val message = errObj?.optString("message")?.takeIf { it.isNotBlank() }
                    ?: obj.optString("error").takeIf { it.isNotBlank() && it != "null" }
                    ?: obj.optString("message").takeIf { it.isNotBlank() }
                    ?: trimmed.take(200)
                return EngineCommandCheckResult(
                    ok = false,
                    errorCode = code,
                    errorMessage = message,
                    payload = obj
                )
            }
            val errObj = obj.optJSONObject("error")
            if (errObj != null) {
                val code = errObj.optString("code", "ENGINE_COMMAND_REJECTED").ifBlank { "ENGINE_COMMAND_REJECTED" }
                val message = errObj.optString("message", errObj.toString())
                return EngineCommandCheckResult(
                    ok = false,
                    errorCode = code,
                    errorMessage = message,
                    payload = obj
                )
            }
            val errStr = obj.optString("error", "").takeIf { it.isNotBlank() && it != "null" }
            if (errStr != null && !obj.optBoolean("ok", false)) {
                return EngineCommandCheckResult(
                    ok = false,
                    errorCode = "ENGINE_COMMAND_REJECTED",
                    errorMessage = errStr,
                    payload = obj
                )
            }
            return EngineCommandCheckResult(ok = true, payload = obj)
        }

        /**
         * Extracts `activityId`, `fitFilePath`, and summary metrics from the JSON returned by
         * `activity.end` and/or `activity.result`.
         */
        fun extractFinishedRidePayload(
            endResponseJson: String?,
            resultResponseJson: String?
        ): JSONObject {
            val endRoot = endResponseJson?.let { runCatching { JSONObject(it) }.getOrNull() }
            val resultRoot = resultResponseJson?.let { runCatching { JSONObject(it) }.getOrNull() }

            val candidates = listOfNotNull(
                resultRoot?.optJSONObject("result"),
                resultRoot?.optJSONObject("data"),
                resultRoot?.optJSONObject("activity_result"),
                resultRoot,
                endRoot?.optJSONObject("result"),
                endRoot?.optJSONObject("data"),
                endRoot?.optJSONObject("activity_result"),
                endRoot
            )

            fun firstNonBlankString(vararg keys: String): String {
                for (obj in candidates) {
                    for (k in keys) {
                        val v = obj.optString(k, "").trim()
                        if (v.isNotBlank() && v != "null") return v
                    }
                    // Also check nested "fit" or "summary" objects
                    val fitObj = obj.optJSONObject("fit")
                    if (fitObj != null) {
                        for (k in keys) {
                            val v = fitObj.optString(k, "").trim()
                            if (v.isNotBlank() && v != "null") return v
                        }
                    }
                    val summaryObj = obj.optJSONObject("summary")
                    if (summaryObj != null) {
                        for (k in keys) {
                            val v = summaryObj.optString(k, "").trim()
                            if (v.isNotBlank() && v != "null") return v
                        }
                    }
                }
                return ""
            }

            fun firstPositiveInt(vararg keys: String): Int {
                for (obj in candidates) {
                    for (k in keys) {
                        if (obj.has(k) && !obj.isNull(k)) {
                            val v = obj.optDouble(k, Double.NaN)
                            if (v.isFinite() && v > 0.0) return v.toInt()
                        }
                    }
                    val summaryObj = obj.optJSONObject("summary")
                    if (summaryObj != null) {
                        for (k in keys) {
                            if (summaryObj.has(k) && !summaryObj.isNull(k)) {
                                val v = summaryObj.optDouble(k, Double.NaN)
                                if (v.isFinite() && v > 0.0) return v.toInt()
                            }
                        }
                    }
                }
                return 0
            }

            fun firstNonNegativeDouble(vararg keys: String): Double {
                for (obj in candidates) {
                    for (k in keys) {
                        if (obj.has(k) && !obj.isNull(k)) {
                            val v = obj.optDouble(k, Double.NaN)
                            if (v.isFinite() && v >= 0.0) return v
                        }
                    }
                    val summaryObj = obj.optJSONObject("summary")
                    if (summaryObj != null) {
                        for (k in keys) {
                            if (summaryObj.has(k) && !summaryObj.isNull(k)) {
                                val v = summaryObj.optDouble(k, Double.NaN)
                                if (v.isFinite() && v >= 0.0) return v
                            }
                        }
                    }
                }
                return -1.0
            }

            val activityId = firstNonBlankString("activity_id", "activityId", "id")
            val fitPath = firstNonBlankString("fit_path", "fitFilePath", "fitPath", "path")
            val fitSha256 = firstNonBlankString("fit_sha256", "fitSha256", "sha256")
            val title = firstNonBlankString("title", "name", "workout_name", "segment_name")

            return JSONObject().apply {
                put("activityId", activityId)
                put("fitFilePath", fitPath)
                put("fitPath", fitPath)
                if (fitSha256.isNotBlank()) put("fitSha256", fitSha256)
                if (title.isNotBlank()) put("title", title)
                val dur = firstPositiveInt("duration_seconds", "durationSeconds", "elapsed_s", "elapsedSeconds")
                if (dur > 0) put("durationSeconds", dur)
                val avgP = firstPositiveInt("avg_power_w", "avgPowerW", "average_power_watts", "avg_power")
                if (avgP > 0) put("avgPowerW", avgP)
                val maxP = firstPositiveInt("max_power_w", "maxPowerW", "max_power_watts", "max_power")
                if (maxP > 0) put("maxPowerW", maxP)
                val avgHr = firstPositiveInt("avg_hr_bpm", "avgHrBpm", "average_heart_rate_bpm", "avg_heart_rate")
                if (avgHr > 0) put("avgHrBpm", avgHr)
                val dist = firstNonNegativeDouble("distance_meters", "distanceMeters", "distance_m")
                if (dist >= 0.0) put("distanceMeters", dist)
                val ascent = firstNonNegativeDouble("total_ascent_m", "totalAscentM", "elevation_gain_m")
                if (ascent >= 0.0) put("totalAscentM", ascent)
                val loadPts = firstNonNegativeDouble("load_points", "loadPoints", "training_load", "trainingLoad")
                if (loadPts >= 0.0) put("loadPoints", loadPts.toInt())
            }
        }
    }
}
