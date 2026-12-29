package cn.cyclestop.cyclekit.catalog

import cn.cyclestop.cyclekit.Distribution

import android.content.Context
import android.content.res.AssetManager
import cn.cyclestop.cyclekit.auth.AccountSessionState
import cn.cyclestop.cyclekit.auth.MobileAccountController
import cn.cyclestop.cyclekit.packs.PackSource
import cn.cyclestop.cyclekit.packs.SceneRegistry
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.time.Instant
import java.time.ZoneId
import kotlin.math.roundToInt

/**
 * Abstraction for reading bundled catalog JSON files so repository logic can be
 * tested purely on the JVM without Robolectric or an Android emulator.
 */
fun interface CatalogAssetSource {
    fun readText(relativePath: String): String?
}

class AndroidCatalogAssetSource(
    private val assetManager: AssetManager,
    private val rootPath: String = DEFAULT_ASSET_ROOT,
) : CatalogAssetSource {
    override fun readText(relativePath: String): String? {
        if (!OfflineCatalogRepository.isSafeRelativeAssetPath(relativePath)) return null
        val normalized = relativePath.trimStart('/')
        val fullPath = if (rootPath.isBlank()) normalized else "$rootPath/$normalized"
        return runCatching {
            assetManager.open(fullPath).bufferedReader(StandardCharsets.UTF_8).use { it.readText() }
        }.getOrNull()
    }

    companion object {
        const val DEFAULT_ASSET_ROOT = "cyclekit-catalog"
    }
}

class DirectoryCatalogAssetSource(
    private val rootDir: File,
) : CatalogAssetSource {
    override fun readText(relativePath: String): String? {
        if (!OfflineCatalogRepository.isSafeRelativeAssetPath(relativePath)) return null
        val canonicalRoot = runCatching { rootDir.canonicalFile.toPath() }.getOrNull() ?: return null
        val target = File(rootDir, relativePath.trimStart('/'))
        val canonicalTarget = runCatching { target.canonicalFile.toPath() }.getOrNull() ?: return null
        if (!canonicalTarget.startsWith(canonicalRoot) || canonicalTarget == canonicalRoot) {
            return null
        }
        val canonicalFile = canonicalTarget.toFile()
        if (!canonicalFile.exists() || !canonicalFile.isFile) return null
        return runCatching { canonicalFile.readText(StandardCharsets.UTF_8) }.getOrNull()
    }
}

enum class LocalRideDeleteStatus {
    DELETED,
    ALREADY_DELETED,
    NOT_FOUND,
    BLOCKED_UPLOADING,
    BLOCKED_RECORDING,
    INVALID_ID,
    FAILED,
}

data class LocalRideDeleteResult(
    val status: LocalRideDeleteStatus,
    val activityId: String,
    val fitFilePath: String? = null,
    val removedFit: Boolean = false,
    val removedFiles: List<String> = emptyList(),
    val code: String? = null,
    val message: String? = null,
) {
    val isSuccess: Boolean
        get() = status == LocalRideDeleteStatus.DELETED || status == LocalRideDeleteStatus.ALREADY_DELETED
}

/**
 * Offline-first repository for built-in + cloud-cached workouts, real-world routes,
 * 7-day planned schedule, local `.fit` ride records, and unsealed crash-recovery WAL files.
 */
class OfflineCatalogRepository(
    private val assetSource: CatalogAssetSource,
    private val cyclekitDataDir: File,
    private val clockMs: () -> Long = System::currentTimeMillis,
    private val openPackSceneRegistryProvider: (() -> SceneRegistry?)? = null,
) {
    private val cacheLock = Any()
    private val deleteLock = Any()
    private val recentlyDeletedKeys = LinkedHashSet<String>()
    private var cachedWorkouts: List<CatalogWorkout>? = null
    private var cachedRoutes: List<CatalogRoute>? = null
    private var cachedRoutesIncludeSynthetic: Boolean = false

    private val catalogCacheDir: File
        get() = File(cyclekitDataDir, CATALOG_CACHE_SUBDIR)

    private val officialWorkoutsCacheFile: File
        get() = File(catalogCacheDir, OFFICIAL_WORKOUTS_FILENAME)

    private val schedule7dCacheFile: File
        get() = File(catalogCacheDir, SCHEDULE_7D_FILENAME)

    /**
     * Loads built-in bundled workouts from `assets/cyclekit-catalog/` and merges any
     * cloud-synced official workouts cached at `filesDir/${Distribution.DATA}/catalog/official-workouts.json`.
     */
    fun loadWorkouts(forceReload: Boolean = false): List<CatalogWorkout> = synchronized(cacheLock) {
        if (!forceReload) {
            cachedWorkouts?.let { return it }
        }
        val manifest = readManifest()
        val builtInList = mutableListOf<Pair<Int, CatalogWorkout>>()
        for (fileName in manifest.workouts) {
            val raw = assetSource.readText("workouts/$fileName") ?: continue
            val parsed = parseWorkoutJson(raw) ?: continue
            builtInList.add(parsed)
        }

        val mergedById = LinkedHashMap<String, Pair<Int, CatalogWorkout>>()
        for (entry in builtInList.sortedBy { it.first }) {
            mergedById[entry.second.id] = entry
        }

        for (entry in readOfficialCloudWorkoutsCache()) {
            mergedById[entry.second.id] = entry
        }

        val result = mergedById.values
            .sortedWith(compareBy<Pair<Int, CatalogWorkout>> { it.first }.thenBy { it.second.id })
            .map { it.second }
        cachedWorkouts = result
        result
    }

    /**
     * Filters workouts by category, duration, intensity factor, load points (负荷), and text query.
     */
    fun filterWorkouts(
        filter: WorkoutFilter = WorkoutFilter(),
        workouts: List<CatalogWorkout> = loadWorkouts(),
    ): List<CatalogWorkout> {
        val normCategory = filter.category?.trim()?.uppercase()?.takeIf { it.isNotEmpty() && it != "ALL" }
        val normQuery = filter.query?.trim()?.lowercase()?.takeIf { it.isNotEmpty() }

        return workouts.filter { workout ->
            if (normCategory != null && workout.category.uppercase() != normCategory) {
                return@filter false
            }
            if (filter.minDurationSeconds != null && workout.durationSeconds < filter.minDurationSeconds) {
                return@filter false
            }
            if (filter.maxDurationSeconds != null && workout.durationSeconds > filter.maxDurationSeconds) {
                return@filter false
            }
            if (filter.minIntensityFactor != null && workout.intensityFactor < filter.minIntensityFactor) {
                return@filter false
            }
            if (filter.maxIntensityFactor != null && workout.intensityFactor > filter.maxIntensityFactor) {
                return@filter false
            }
            if (filter.minLoadPoints != null && workout.estimatedLoadPoints < filter.minLoadPoints) {
                return@filter false
            }
            if (filter.maxLoadPoints != null && workout.estimatedLoadPoints > filter.maxLoadPoints) {
                return@filter false
            }
            if (normQuery != null) {
                val haystack = "${workout.title} ${workout.category} ${workout.description} ${workout.id}".lowercase()
                if (!haystack.contains(normQuery)) {
                    return@filter false
                }
            }
            true
        }
    }

    fun findWorkoutById(id: String): CatalogWorkout? =
        loadWorkouts().firstOrNull { it.id == id }

    /**
     * Atomically saves a cloud official workouts payload to `filesDir/${Distribution.DATA}/catalog/official-workouts.json`
     * and invalidates the in-memory cache.
     */
    fun saveOfficialWorkoutsCache(rawJson: String) {
        writeTextAtomically(officialWorkoutsCacheFile, rawJson)
        synchronized(cacheLock) {
            cachedWorkouts = null
        }
    }

    /**
     * Loads bundled official routes from `assets/cyclekit-catalog/segments/` (when present) and
     * merges verified open-pack routes from [SceneRegistry] without string-prefix filtering.
     * Official Featured north/south slopes (`synthetic-short-climb`) remain featured first in official mode.
     */
    fun loadRoutes(
        forceReload: Boolean = false,
        includeSynthetic: Boolean = false,
    ): List<CatalogRoute> = synchronized(cacheLock) {
        if (!forceReload && cachedRoutes != null && cachedRoutesIncludeSynthetic == includeSynthetic) {
            return cachedRoutes!!
        }
        val manifest = readManifest()
        val parsedRoutes = mutableListOf<Pair<Int, CatalogRoute>>()
        for (fileName in manifest.segments) {
            val raw = assetSource.readText("segments/$fileName") ?: continue
            val parsed = parseSegmentRouteJson(raw, includeUnboundLegacy = includeSynthetic) ?: continue
            parsedRoutes.add(parsed)
        }
        val sortedOfficial = parsedRoutes
            .sortedWith(
                compareByDescending<Pair<Int, CatalogRoute>> { it.second.featured }
                    .thenBy { it.first }
                    .thenBy { it.second.id },
            )
            .map { it.second }

        val openRegistry = openPackSceneRegistryProvider?.invoke()
        val quarantinedSegIds = openRegistry?.quarantinedSegmentIds.orEmpty()
        val openPackRoutes = openRegistry?.buildCatalogRoutes().orEmpty()
        val bundledOpenPackRoutes = openPackRoutes.filter { it.packSource != PackSource.LOCAL }
        val localVerifiedOpenPackRoutes = openPackRoutes.filter { it.packSource == PackSource.LOCAL }
        val bundledOpenPackSegIds = bundledOpenPackRoutes.mapTo(HashSet()) { it.segmentId }

        val merged = LinkedHashMap<String, CatalogRoute>()
        for (route in sortedOfficial) {
            // Never let a quarantined bundled open-pack segmentId fall back to an unverified legacy file,
            // and never let a colliding LOCAL pack shadow an official catalog route.
            if (route.segmentId in quarantinedSegIds || route.segmentId in bundledOpenPackSegIds) continue
            merged[route.segmentId] = route
        }
        for (route in bundledOpenPackRoutes) {
            merged[route.segmentId] = route
        }
        for (route in localVerifiedOpenPackRoutes) {
            if (route.segmentId !in merged) {
                merged[route.segmentId] = route
            }
        }
        val result = merged.values.toList()
        cachedRoutes = result
        cachedRoutesIncludeSynthetic = includeSynthetic
        result
    }

    fun invalidateRoutesCache() = synchronized(cacheLock) {
        cachedRoutes = null
    }

    fun findRouteBySegmentId(segmentId: String): CatalogRoute? =
        loadRoutes(includeSynthetic = true).firstOrNull { it.segmentId == segmentId || it.id == segmentId }

    /**
     * Groups official routes into the 11 authoritative scenic worlds (when official catalog is bundled)
     * and appends verified open-pack [SceneGroup]s from [SceneRegistry] driven strictly by manifest
     * visibility (no prefix filtering, no fabricated official worldId).
     */
    fun loadSceneGroups(forceReload: Boolean = false): List<SceneGroup> {
        val officialGroups = groupRoutesByScene(loadRoutes(forceReload = forceReload, includeSynthetic = false))
        val packGroups = openPackSceneRegistryProvider?.invoke()?.buildSceneGroups().orEmpty()
        if (packGroups.isEmpty()) return officialGroups
        val existingIds = officialGroups.mapTo(HashSet()) { it.sceneId }
        val nonCollidingPackGroups = packGroups.mapNotNull { group ->
            val resolvedAlias = SceneCatalogMetadata.resolveSceneId(group.sceneId)
            val collidesWithExisting = group.sceneId in existingIds ||
                (resolvedAlias != "default-loop" && resolvedAlias in existingIds)
            if (!collidesWithExisting) {
                existingIds.add(group.sceneId)
                group
            } else if (group.packSource == PackSource.LOCAL) {
                // Keep local preview/attribution cards visible without shadowing official worlds or aliases
                val disambiguated = "${group.sceneId}::local:${group.packId ?: group.defaultSegment.segmentId}"
                if (disambiguated in existingIds) {
                    null
                } else {
                    existingIds.add(disambiguated)
                    group.copy(sceneId = disambiguated)
                }
            } else {
                null
            }
        }
        return officialGroups + nonCollidingPackGroups
    }

    fun groupRoutesByScene(routes: List<CatalogRoute> = loadRoutes()): List<SceneGroup> {
        val buckets = LinkedHashMap<String, MutableList<CatalogRoute>>()
        for (sceneId in SceneCatalogMetadata.SCENE_ORDER) {
            buckets[sceneId] = mutableListOf()
        }
        for (route in routes) {
            // Open-pack scenes are grouped directly by SceneRegistry, never mapped into fake official worldIds
            if (route.packManifest != null) continue
            val resolved = SceneCatalogMetadata.resolveSceneId(route.worldId)
                .takeIf { it != "default-loop" }
                ?: SceneCatalogMetadata.resolveSceneId(route.segmentId)
            if (resolved != "default-loop") {
                buckets[resolved]?.add(route)
            }
        }

        val groups = mutableListOf<SceneGroup>()
        for (sceneId in SceneCatalogMetadata.SCENE_ORDER) {
            val list = buckets[sceneId].orEmpty()
            if (list.isEmpty()) continue
            val sorted = list.sortedWith(
                compareByDescending<CatalogRoute> {
                    if (it.segmentId.contains("loop-full") ||
                        it.segmentId.contains("classic") ||
                        it.segmentId == Distribution.FEATURED_SEGMENT
                    ) {
                        1
                    } else {
                        0
                    }
                }.thenByDescending { it.distanceMeters },
            )
            val meta = SceneCatalogMetadata.METADATA_BY_SCENE_ID[sceneId] ?: continue
            val defaultSeg = sorted.first()
            groups.add(
                SceneGroup(
                    sceneId = sceneId,
                    fullName = meta.fullName,
                    region = defaultSeg.region.ifBlank { meta.region },
                    biome = meta.biome,
                    tagline = meta.tagline,
                    isFree = meta.isFree,
                    isLoop = meta.isLoop || sorted.any { it.segmentId.contains("loop") },
                    terrain = meta.terrain,
                    climbCategory = defaultSeg.climbCategory,
                    segments = sorted,
                    defaultSegment = defaultSeg,
                    description = meta.description,
                    keyClimbHighlight = meta.keyClimbHighlight,
                    accentHex = meta.accentHex,
                ),
            )
        }
        return groups
    }

    fun loadWorldJson(worldId: String): String? {
        if (!isValidCatalogAssetId(worldId)) return null
        return assetSource.readText("worlds/$worldId.json")
    }

    fun loadSegmentJson(segmentId: String): String? {
        if (!isValidCatalogAssetId(segmentId)) return null
        val openRegistry = openPackSceneRegistryProvider?.invoke()
        if (openRegistry != null) {
            // Quarantined bundled open-pack segmentId MUST NOT fall through to legacy catalog
            if (openRegistry.isSegmentQuarantined(segmentId)) return null
            // Validated open-pack segment takes precedence without legacy fallthrough
            openRegistry.loadSegmentJson(segmentId)?.let { return it }
        }
        return assetSource.readText("segments/$segmentId.json")
    }

    /**
     * Route-aware segment JSON resolver:
     * - For any open-pack route (`route.packSource != null`), resolves ONLY the owning pack's
     *   independently validated v2 segment JSON via `(source, type, id, version, digest)`.
     *   NEVER borrows a built-in demo or official catalog segment JSON merely because `segmentId` matches.
     * - For built-in official catalog routes (`route.packSource == null`), resolves from `cyclekit-catalog`
     *   unless quarantined by a failing bundled open-pack.
     */
    fun loadSegmentJsonForRoute(route: CatalogRoute?, fallbackSegmentId: String? = null): String? {
        if (route != null && route.packSource != null) {
            if (!route.hasVerifiedEngineSegment) return null
            return openPackSceneRegistryProvider?.invoke()?.loadSegmentJsonForRoute(route)
        }
        val targetId = route?.segmentId?.takeIf { it.isNotBlank() }
            ?: fallbackSegmentId?.takeIf { it.isNotBlank() }
            ?: return null
        if (!isValidCatalogAssetId(targetId)) return null
        if (route != null && route.packSource == null) {
            val openRegistry = openPackSceneRegistryProvider?.invoke()
            if (openRegistry?.isSegmentQuarantined(targetId) == true) return null
            return assetSource.readText("segments/$targetId.json")
        }
        return loadSegmentJson(targetId)
    }

    /**
     * Loads the local 7-day planned schedule from `filesDir/${Distribution.DATA}/catalog/schedule-7d.json`.
     * When no cached schedule exists and `fallbackToDefaultSuggestion` is true, synthesizes
     * an offline today suggestion from the bundled workouts.
     */
    fun loadSchedule7d(fallbackToDefaultSuggestion: Boolean = true): List<PlannedScheduleItem> {
        val file = schedule7dCacheFile
        if (file.exists() && file.isFile) {
            val parsed = runCatching {
                parseScheduleJson(file.readText(StandardCharsets.UTF_8))
            }.getOrNull()
            if (parsed != null) {
                return parsed
            }
        }
        if (!fallbackToDefaultSuggestion) {
            return emptyList()
        }
        return buildDefaultTodaySuggestion()
    }

    /**
     * Atomically writes the 7-day planned schedule to `filesDir/${Distribution.DATA}/catalog/schedule-7d.json`.
     */
    fun saveSchedule7d(items: List<PlannedScheduleItem>) {
        val arr = JSONArray()
        for (item in items) {
            arr.put(
                JSONObject().apply {
                    put("dateIso", item.dateIso)
                    put("workoutId", item.workoutId)
                    put("title", item.title)
                    put("durationSeconds", item.durationSeconds)
                    put("estimatedLoadPoints", item.estimatedLoadPoints)
                    put("completed", item.completed)
                },
            )
        }
        val doc = JSONObject().apply {
            put("version", 1)
            put("updatedAtEpochMs", clockMs())
            put("items", arr)
        }
        writeTextAtomically(schedule7dCacheFile, doc.toString(2))
    }

    /**
     * Resolves the authoritative `cyclekit-core` activity-results directory for `ownerScope`:
     * - `"guest"` -> `<cyclekitDataDir>/guest/activity-results`
     * - `"user:<64 lowercase hex>"` -> `<cyclekitDataDir>/users/<64hex>/activity-results`
     */
    fun resolveActivityResultsDir(ownerScope: String): File? {
        if (!MobileAccountController.isValidOwnerScope(ownerScope)) return null
        return if (ownerScope == DEFAULT_GUEST_SCOPE) {
            File(cyclekitDataDir, "guest/$ACTIVITY_RESULTS_SUBDIR")
        } else {
            val userHash = ownerScope.substring(5)
            File(cyclekitDataDir, "users/$userHash/$ACTIVITY_RESULTS_SUBDIR")
        }
    }

    private fun collectActivityResultsDirs(ownerScope: String?): List<File> {
        if (ownerScope != null) {
            val dir = resolveActivityResultsDir(ownerScope) ?: return emptyList()
            return if (dir.exists() && dir.isDirectory) listOf(dir) else emptyList()
        }
        val dirs = mutableListOf<File>()
        val guestDir = File(cyclekitDataDir, "guest/$ACTIVITY_RESULTS_SUBDIR")
        if (guestDir.exists() && guestDir.isDirectory) {
            dirs.add(guestDir)
        }
        val usersRoot = File(cyclekitDataDir, "users")
        if (usersRoot.exists() && usersRoot.isDirectory) {
            usersRoot.listFiles { file -> file.isDirectory && LOWERCASE_HEX_64_RE.matches(file.name) }
                ?.sortedBy { it.name }
                ?.forEach { userDir ->
                    val resultsDir = File(userDir, ACTIVITY_RESULTS_SUBDIR)
                    if (resultsDir.exists() && resultsDir.isDirectory) {
                        dirs.add(resultsDir)
                    }
                }
        }
        return dirs
    }

    /**
     * Scans authoritative `cyclekit-core` activity-results directories
     * (`${Distribution.DATA}/guest/activity-results` and `${Distribution.DATA}/users/<64hex>/activity-results`)
     * for `.fit` files and `.fit.ready` markers, computing SHA-256 digests and reading
     * optional sibling `.meta.json` summaries.
     */
    fun scanLocalRideRecords(ownerScope: String? = null): List<LocalRideRecord> {
        if (!cyclekitDataDir.exists() || !cyclekitDataDir.isDirectory) return emptyList()
        val scanDirs = collectActivityResultsDirs(ownerScope)
        if (scanDirs.isEmpty()) return emptyList()
        val uploadQueueTitles = readUploadQueueTitleMap(ownerScope)
        val records = mutableListOf<Pair<Long, LocalRideRecord>>()
        for (scanDir in scanDirs) {
            scanDir.walkTopDown()
                .filter { it.isFile && it.name.endsWith(".fit", ignoreCase = true) }
                .forEach { fitFile ->
                    val readyMarker = File("${fitFile.absolutePath}.ready")
                    val sha256 = runCatching { computeFileSha256(fitFile) }.getOrDefault("")
                    val meta = readSidecarMetadata(fitFile)
                    val stem = fitFile.name.removeSuffix(".fit").removeSuffix(".FIT")
                    val startedAtIso = meta?.optString("startedAtIso", "")?.takeIf { it.isNotBlank() }
                        ?: Instant.ofEpochMilli(fitFile.lastModified()).toString()
                    val title = meta?.optString("title", "")?.takeIf { it.isNotBlank() }
                        ?: uploadQueueTitles[fitFile.absolutePath]
                        ?: uploadQueueTitles[runCatching { fitFile.canonicalPath }.getOrNull()]
                        ?: stem
                    val id = meta?.optString("id", "")?.takeIf { it.isNotBlank() } ?: stem
                    val workoutId = meta?.optString("workoutId", "")?.trim().orEmpty()
                    val loadPoints = readLoadMetricInt(meta)
                    records.add(
                        fitFile.lastModified() to LocalRideRecord(
                            id = id,
                            title = title,
                            startedAtIso = startedAtIso,
                            durationSeconds = meta?.optInt("durationSeconds", 0) ?: 0,
                            distanceMeters = meta?.optDouble("distanceMeters", 0.0)?.takeIf { !it.isNaN() } ?: 0.0,
                            avgPowerW = meta?.optInt("avgPowerW", 0) ?: 0,
                            maxPowerW = meta?.optInt("maxPowerW", 0) ?: 0,
                            avgHrBpm = meta?.optInt("avgHrBpm", 0) ?: 0,
                            loadPoints = loadPoints,
                            fitFilePath = fitFile.absolutePath,
                            fitSha256 = sha256,
                            hasReadyMarker = readyMarker.exists() && readyMarker.isFile,
                            workoutId = workoutId,
                        ),
                    )
                }
        }
        return records
            .sortedWith(compareByDescending<Pair<Long, LocalRideRecord>> { it.first }.thenByDescending { it.second.startedAtIso })
            .map { it.second }
    }

    /**
     * Atomically writes a sibling `<stem>.meta.json` summary next to a sealed `.fit` file so
     * Home summary and Local History display the human-readable ride title and ride metrics.
     */
    fun writeRideSidecarMetadata(
        fitFilePath: String,
        id: String,
        title: String,
        durationSeconds: Int,
        distanceMeters: Double,
        avgPowerW: Int,
        maxPowerW: Int,
        avgHrBpm: Int,
        loadPoints: Int,
        worldId: String = "",
        ascentMeters: Double = 0.0,
        workoutId: String = "",
        startedAtIso: String = Instant.ofEpochMilli(clockMs()).toString(),
    ) {
        if (fitFilePath.isBlank()) return
        val fitFile = File(fitFilePath)
        if (!fitFile.name.endsWith(".fit", ignoreCase = true)) return
        val canonicalBase = runCatching { cyclekitDataDir.canonicalFile }.getOrNull() ?: return
        val canonicalFit = runCatching { fitFile.canonicalFile }.getOrNull() ?: return
        val basePrefix = canonicalBase.path.trimEnd(File.separatorChar) + File.separatorChar
        if (!canonicalFit.path.startsWith(basePrefix)) return
        val parent = canonicalFit.parentFile ?: return
        val stem = stripFitExtension(canonicalFit.name)
        if (stem.isBlank()) return
        val metaFile = File(parent, "$stem.meta.json")
        val canonicalMeta = runCatching { metaFile.canonicalFile }.getOrNull() ?: return
        if (!canonicalMeta.path.startsWith(basePrefix)) return
        val payload = JSONObject().apply {
            put("id", id.ifBlank { stem })
            put("title", title.ifBlank { stem })
            put("startedAtIso", startedAtIso)
            put("durationSeconds", durationSeconds.coerceAtLeast(0))
            put("distanceMeters", distanceMeters.coerceAtLeast(0.0))
            put("avgPowerW", avgPowerW.coerceAtLeast(0))
            put("maxPowerW", maxPowerW.coerceAtLeast(0))
            put("avgHrBpm", avgHrBpm.coerceAtLeast(0))
            put("loadPoints", loadPoints.coerceAtLeast(0))
            put("worldId", worldId)
            put("ascentMeters", ascentMeters.coerceAtLeast(0.0))
            if (workoutId.isNotBlank()) {
                put("workoutId", workoutId.trim())
            }
        }
        runCatching {
            writeTextAtomically(canonicalMeta, payload.toString(2))
            synchronized(deleteLock) {
                val scope = inferOwnerScope(canonicalFit)
                val normalizedId = id.ifBlank { stem }
                recentlyDeletedKeys.remove(deletedScopeKey(scope, normalizedId))
                recentlyDeletedKeys.remove(deletedScopeKey(scope, stem))
                recentlyDeletedKeys.remove(deletedScopeKey(null, normalizedId))
                recentlyDeletedKeys.remove(deletedScopeKey(null, stem))
            }
        }
    }

    /**
     * Safely and idempotently deletes a local ride record and all sibling artifacts
     * (`.fit`, `.fit.ready`, `.meta.json`, `.json`, `.upload.json`, `.recording.ndjson`)
     * within `cyclekitDataDir`, while protecting in-progress uploads and active recordings.
     */
    fun deleteLocalRideRecord(
        activityId: String,
        ownerScope: String? = null,
        isUploading: (fitFilePath: String) -> Boolean = { false },
        isRecording: (activityId: String, fitFilePath: String?) -> Boolean = { _, _ -> false },
        onBeforeUnlinkCleanup: (fitFilePath: String) -> Boolean = { true },
    ): LocalRideDeleteResult = synchronized(deleteLock) {
        val trimmedId = activityId.trim()
        if (trimmedId.isEmpty() || !SAFE_ACTIVITY_ID_RE.matches(trimmedId)) {
            return@synchronized LocalRideDeleteResult(
                status = LocalRideDeleteStatus.INVALID_ID,
                activityId = activityId,
                code = "INVALID_ACTIVITY_ID",
                message = "无效的本地活动 ID。",
            )
        }
        if (isRecording(trimmedId, null)) {
            return@synchronized LocalRideDeleteResult(
                status = LocalRideDeleteStatus.BLOCKED_RECORDING,
                activityId = trimmedId,
                code = "RECORDING_IN_PROGRESS",
                message = "该活动正在录制中，请先结束骑行后再删除。",
            )
        }

        val canonicalBase = runCatching { cyclekitDataDir.canonicalFile }.getOrNull()
        val basePrefix = canonicalBase?.path?.trimEnd(File.separatorChar)?.plus(File.separatorChar)
        val scanDirs = if (cyclekitDataDir.exists() && cyclekitDataDir.isDirectory) {
            collectActivityResultsDirs(ownerScope)
        } else {
            emptyList()
        }

        var matchedDir: File? = null
        var matchedStem: String? = null
        var matchedFitFile: File? = null

        outer@ for (scanDir in scanDirs) {
            val fitMatches = scanDir.walkTopDown()
                .filter { it.isFile && it.name.endsWith(".fit", ignoreCase = true) }
                .toList()
            for (fitFile in fitMatches) {
                val stem = stripFitExtension(fitFile.name)
                val metaId = readSidecarMetadata(fitFile)?.optString("id", "")?.trim().orEmpty()
                if (stem == trimmedId || (metaId.isNotEmpty() && metaId == trimmedId)) {
                    matchedDir = fitFile.parentFile
                    matchedStem = stem
                    matchedFitFile = fitFile
                    break@outer
                }
            }
        }

        // Fallback: check orphan sidecar files (e.g., .fit was already deleted externally)
        if (matchedDir == null || matchedStem == null) {
            orphanOuter@ for (scanDir in scanDirs) {
                val orphanCandidates = listOf(
                    File(scanDir, "$trimmedId.fit"),
                    File(scanDir, "$trimmedId.fit.ready"),
                    File(scanDir, "$trimmedId.meta.json"),
                    File(scanDir, "$trimmedId.json"),
                    File(scanDir, "$trimmedId.upload.json"),
                    File(scanDir, "$trimmedId$WAL_FILE_SUFFIX"),
                )
                if (orphanCandidates.any { it.exists() && it.isFile }) {
                    matchedDir = scanDir
                    matchedStem = trimmedId
                    matchedFitFile = File(scanDir, "$trimmedId.fit").takeIf { it.exists() && it.isFile }
                    break@orphanOuter
                }
            }
        }

        if (matchedDir == null || matchedStem == null) {
            val scopeKey = deletedScopeKey(ownerScope, trimmedId)
            val anyScopeKey = deletedScopeKey(null, trimmedId)
            if (recentlyDeletedKeys.contains(scopeKey) || (ownerScope == null && recentlyDeletedKeys.contains(anyScopeKey))) {
                return@synchronized LocalRideDeleteResult(
                    status = LocalRideDeleteStatus.ALREADY_DELETED,
                    activityId = trimmedId,
                )
            }
            return@synchronized LocalRideDeleteResult(
                status = LocalRideDeleteStatus.NOT_FOUND,
                activityId = trimmedId,
                code = "ACTIVITY_NOT_FOUND",
                message = "未找到对应的本地活动记录。",
            )
        }

        val canonicalFitPath = matchedFitFile?.absolutePath ?: File(matchedDir, "$matchedStem.fit").absolutePath
        if (isRecording(trimmedId, canonicalFitPath)) {
            return@synchronized LocalRideDeleteResult(
                status = LocalRideDeleteStatus.BLOCKED_RECORDING,
                activityId = trimmedId,
                fitFilePath = canonicalFitPath,
                code = "RECORDING_IN_PROGRESS",
                message = "该活动正在录制中，请先结束骑行后再删除。",
            )
        }
        if (isUploading(canonicalFitPath) || !onBeforeUnlinkCleanup(canonicalFitPath)) {
            return@synchronized LocalRideDeleteResult(
                status = LocalRideDeleteStatus.BLOCKED_UPLOADING,
                activityId = trimmedId,
                fitFilePath = canonicalFitPath,
                code = "UPLOAD_IN_PROGRESS",
                message = "该活动正在上传中，请等待上传完成后再删除。",
            )
        }

        val filesToDelete = linkedSetOf<File>().apply {
            if (matchedFitFile != null) {
                add(matchedFitFile)
                add(File("${matchedFitFile.absolutePath}.ready"))
            }
            add(File(matchedDir, "$matchedStem.fit"))
            add(File(matchedDir, "$matchedStem.fit.ready"))
            add(File(matchedDir, "$matchedStem.meta.json"))
            add(File(matchedDir, "$matchedStem.json"))
            add(File(matchedDir, "$matchedStem.upload.json"))
            add(File(matchedDir, "$matchedStem$WAL_FILE_SUFFIX"))
        }

        val removedFiles = mutableListOf<String>()
        var removedFit = false
        var anyFailed = false

        for (target in filesToDelete) {
            if (!target.exists()) continue
            val canonicalTarget = runCatching { target.canonicalFile }.getOrNull()
            if (basePrefix == null || canonicalTarget == null || !canonicalTarget.path.startsWith(basePrefix)) {
                anyFailed = true
                continue
            }
            if (target.delete() || !target.exists()) {
                removedFiles.add(target.name)
                if (target.name.endsWith(".fit", ignoreCase = true)) {
                    removedFit = true
                }
            } else {
                anyFailed = true
            }
        }

        if (anyFailed) {
            return@synchronized LocalRideDeleteResult(
                status = LocalRideDeleteStatus.FAILED,
                activityId = trimmedId,
                fitFilePath = canonicalFitPath,
                removedFit = removedFit,
                removedFiles = removedFiles,
                code = "DELETE_FAILED",
                message = "删除本地文件失败，请稍后重试。",
            )
        }

        val inferredScope = ownerScope ?: inferOwnerScope(File(matchedDir, "$matchedStem.fit"))
        recordRecentlyDeletedLocked(inferredScope, trimmedId)
        if (matchedStem != trimmedId) {
            recordRecentlyDeletedLocked(inferredScope, matchedStem)
        }

        LocalRideDeleteResult(
            status = LocalRideDeleteStatus.DELETED,
            activityId = trimmedId,
            fitFilePath = canonicalFitPath,
            removedFit = removedFit,
            removedFiles = removedFiles,
        )
    }

    private fun deletedScopeKey(scope: String?, activityId: String): String =
        "${scope ?: "*"}|$activityId"

    private fun recordRecentlyDeletedLocked(scope: String?, activityId: String) {
        val keys = listOf(deletedScopeKey(scope, activityId), deletedScopeKey(null, activityId))
        for (key in keys) {
            recentlyDeletedKeys.remove(key)
            recentlyDeletedKeys.add(key)
        }
        while (recentlyDeletedKeys.size > RECENTLY_DELETED_LIMIT) {
            val iterator = recentlyDeletedKeys.iterator()
            if (iterator.hasNext()) {
                iterator.next()
                iterator.remove()
            } else {
                break
            }
        }
    }

    /**
     * Scans authoritative `cyclekit-core` activity-results directories for unsealed
     * `*.recording.ndjson` WAL files so the Home screen can display a crash-recovery banner.
     */
    fun scanPendingWalRecords(ownerScope: String? = null): List<PendingWalRecord> {
        if (!cyclekitDataDir.exists() || !cyclekitDataDir.isDirectory) return emptyList()
        val scanDirs = collectActivityResultsDirs(ownerScope)
        if (scanDirs.isEmpty()) return emptyList()
        return scanDirs.asSequence()
            .flatMap { it.walkTopDown() }
            .filter { it.isFile && it.name.endsWith(WAL_FILE_SUFFIX) && it.length() > 0L }
            .map { walFile ->
                PendingWalRecord(
                    filePath = walFile.absolutePath,
                    fileName = walFile.name,
                    ownerScope = inferOwnerScope(walFile),
                    sizeBytes = walFile.length(),
                    lastModifiedMs = walFile.lastModified(),
                )
            }
            .sortedByDescending { it.lastModifiedMs }
            .toList()
    }

    private fun readManifest(): CatalogManifest {
        val raw = assetSource.readText("manifest.json")
        if (raw != null) {
            val parsed = runCatching {
                val obj = JSONObject(raw)
                CatalogManifest(
                    workouts = readStringArray(obj.optJSONArray("workouts")),
                    segments = readStringArray(obj.optJSONArray("segments")),
                    worlds = readStringArray(obj.optJSONArray("worlds")),
                )
            }.getOrNull()
            if (parsed != null && (parsed.workouts.isNotEmpty() || parsed.segments.isNotEmpty())) {
                return parsed
            }
        }
        // Fallback for DirectoryCatalogAssetSource without generated manifest.json
        if (assetSource is DirectoryCatalogAssetSource) {
            val root = extractDirectoryRoot(assetSource)
            if (root != null) {
                return CatalogManifest(
                    workouts = listJsonNames(File(root, "workouts")),
                    segments = listJsonNames(File(root, "segments")),
                    worlds = listJsonNames(File(root, "worlds")),
                )
            }
        }
        return CatalogManifest(emptyList(), emptyList(), emptyList())
    }

    private fun extractDirectoryRoot(source: DirectoryCatalogAssetSource): File? = runCatching {
        val field = DirectoryCatalogAssetSource::class.java.getDeclaredField("rootDir")
        field.isAccessible = true
        field.get(source) as? File
    }.getOrNull()

    private fun listJsonNames(dir: File): List<String> =
        dir.listFiles { file -> file.isFile && file.extension == "json" }
            ?.map { it.name }
            ?.sorted()
            ?: emptyList()

    private fun readOfficialCloudWorkoutsCache(): List<Pair<Int, CatalogWorkout>> {
        val file = officialWorkoutsCacheFile
        if (!file.exists() || !file.isFile) return emptyList()
        val raw = runCatching { file.readText(StandardCharsets.UTF_8) }.getOrNull() ?: return emptyList()
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) return emptyList()

        val results = mutableListOf<Pair<Int, CatalogWorkout>>()
        runCatching {
            val array: JSONArray? = when {
                trimmed.startsWith("[") -> JSONArray(trimmed)
                trimmed.startsWith("{") -> {
                    val obj = JSONObject(trimmed)
                    obj.optJSONArray("entries")
                        ?: obj.optJSONArray("workouts")
                        ?: obj.optJSONArray("items")
                }
                else -> null
            }
            if (array != null) {
                for (i in 0 until array.length()) {
                    val entry = array.optJSONObject(i) ?: continue
                    val itemObj = entry.optJSONObject("item")
                    val mergedOuterProjection = mergePlazaProjections(
                        itemObj?.let { parsePlazaProjection(it) },
                        parsePlazaProjection(entry),
                    )
                    val canonicalPayload = entry.optString("canonicalPayload", "")
                    val nestedWorkoutObj = entry.optJSONObject("workout")
                    val parsed = when {
                        canonicalPayload.isNotBlank() -> {
                            val payloadObj = WorkoutWire.verified(
                                itemObj?.optString("workoutId").orEmpty(),
                                itemObj?.optString("contentHash").orEmpty(),
                                canonicalPayload,
                            )
                            payloadObj?.let {
                                parseWorkoutObject(
                                    obj = it,
                                    rawJson = it.toString(),
                                    overrideProjection = mergedOuterProjection,
                                )
                            }
                        }
                        nestedWorkoutObj != null -> {
                            parseWorkoutObject(
                                obj = nestedWorkoutObj,
                                rawJson = nestedWorkoutObj.toString(),
                                overrideProjection = mergedOuterProjection,
                            )
                        }
                        else -> {
                            parseWorkoutObject(
                                obj = entry,
                                rawJson = entry.toString(),
                                overrideProjection = mergedOuterProjection,
                            )
                        }
                    }
                    if (parsed != null) {
                        results.add(parsed)
                    }
                }
            }
        }
        return results
    }

    private fun parseWorkoutJson(rawJson: String): Pair<Int, CatalogWorkout>? {
        val obj = runCatching { JSONObject(rawJson) }.getOrNull() ?: return null
        return parseWorkoutObject(obj, rawJson)
    }

    private fun parseWorkoutObject(
        obj: JSONObject,
        rawJson: String,
        overrideProjection: CatalogPlazaProjection? = null,
    ): Pair<Int, CatalogWorkout>? {
        val id = obj.optString("id", "").ifBlank { obj.optString("workoutId", "") }.trim()
        if (id.isEmpty()) return null
        val title = obj.optString("title", "").ifBlank { obj.optString("name", id) }.trim()
        val description = obj.optString("description", "").trim()
        val keyStructure = obj.optString("keyStructure", "").trim()

        val classification = obj.optJSONObject("classification")
        val focusArray = classification?.optJSONArray("workoutFocus") ?: obj.optJSONArray("workoutFocus")
        val workoutFocus = readStringArray(focusArray).map { it.uppercase() }
        val workoutKind = classification?.optString("kind", "")?.trim()?.ifEmpty { null }
            ?: obj.optString("kind", "").trim()
        val category = obj.optString("category", "").trim().ifEmpty {
            workoutFocus.firstOrNull().orEmpty().ifEmpty { "ENDURANCE" }
        }
        val catalogRank = classification?.optInt("catalogRank", obj.optInt("catalogRank", 999))
            ?: obj.optInt("catalogRank", 999)
        val plazaProjection = mergePlazaProjections(parsePlazaProjection(obj), overrideProjection)

        val steps = parseWorkoutSteps(obj.optJSONArray("steps"))
        val metrics = obj.optJSONObject("metrics")
        val durationSeconds = metrics?.optInt("durationSeconds", 0)?.takeIf { it > 0 }
            ?: obj.optInt("durationSeconds", 0).takeIf { it > 0 }
            ?: steps.sumOf { it.durationSeconds }
        val estimatedLoadPoints = readLoadMetricInt(metrics).takeIf { it > 0 }
            ?: readLoadMetricInt(obj)
        val intensityFactor = metrics?.optDouble("intensityFactor", Double.NaN)?.takeIf { !it.isNaN() }
            ?: obj.optDouble("intensityFactor", Double.NaN).takeIf { !it.isNaN() }
            ?: estimateIntensityFactor(steps)
        val primaryZone = obj.optInt("primaryZone", 0).takeIf { it in 1..7 }
            ?: zoneForIntensityFactor(intensityFactor)

        return catalogRank to CatalogWorkout(
            id = id,
            title = title,
            category = category,
            description = description,
            durationSeconds = durationSeconds,
            estimatedLoadPoints = estimatedLoadPoints,
            primaryZone = primaryZone,
            intensityFactor = intensityFactor,
            steps = steps,
            rawJson = rawJson,
            keyStructure = keyStructure,
            workoutFocus = workoutFocus,
            workoutKind = workoutKind,
            catalogRank = catalogRank,
            plazaProjection = plazaProjection,
        )
    }

    private fun parsePlazaProjection(source: JSONObject): CatalogPlazaProjection? {
        val v = source.optJSONObject("plazaProjection")
            ?: source.optJSONObject("plaza_projection")
            ?: source
        var hasAny = false

        val primarySectionId = v.optString("primarySectionId", "").trim()
            .takeIf { it.isNotEmpty() && it != "null" }
            ?.also { hasAny = true }

        val sections = mutableListOf<PlazaSectionMembership>()
        val rawSections = v.optJSONArray("sections")
        if (rawSections != null) {
            for (i in 0 until rawSections.length()) {
                val item = rawSections.opt(i)
                when (item) {
                    is String -> {
                        val secId = item.trim()
                        if (secId.isNotEmpty()) {
                            sections.add(PlazaSectionMembership(sectionId = secId))
                        }
                    }
                    is JSONObject -> {
                        val secId = item.optString("sectionId", "")
                            .ifBlank { item.optString("s", "") }
                            .trim()
                        if (secId.isNotEmpty()) {
                            val isPrimary = when {
                                item.has("isPrimary") && !item.isNull("isPrimary") -> item.optBoolean("isPrimary", false)
                                item.has("p") && !item.isNull("p") -> item.optBoolean("p", false)
                                else -> false
                            }
                            val sortOrder = when {
                                item.has("sortOrder") && !item.isNull("sortOrder") -> item.optInt("sortOrder")
                                item.has("o") && !item.isNull("o") -> item.optInt("o")
                                else -> null
                            }
                            sections.add(
                                PlazaSectionMembership(
                                    sectionId = secId,
                                    isPrimary = isPrimary,
                                    sortOrder = sortOrder,
                                ),
                            )
                        }
                    }
                }
            }
            if (sections.isNotEmpty()) hasAny = true
        }

        val goldenTier: String? = if (v.has("goldenTier") && !v.isNull("goldenTier")) {
            val rawTier = v.opt("goldenTier")
            when (rawTier) {
                is String -> rawTier.trim().uppercase().takeIf { it in VALID_GOLDEN_TIERS }?.also { hasAny = true }
                is Number -> {
                    val n = rawTier.toInt()
                    if (n in 1..5) "V$n".also { hasAny = true } else null
                }
                else -> null
            }
        } else {
            null
        }

        val groupLabel = if (v.has("groupLabel") && !v.isNull("groupLabel")) {
            v.optString("groupLabel", "").trim()
                .take(MAX_PROJECTION_GROUP_LABEL_LENGTH)
                .trimEnd()
                .takeIf { it.isNotEmpty() }
                ?.also { hasAny = true }
        } else {
            null
        }

        val recommendedTrainerMode = if (v.has("recommendedTrainerMode") && !v.isNull("recommendedTrainerMode")) {
            when (v.optString("recommendedTrainerMode", "").trim().lowercase()) {
                "erg" -> "erg"
                "resistance", "free_ride" -> "resistance"
                "either" -> "either"
                else -> null
            }?.also { hasAny = true }
        } else {
            null
        }

        val difficultyLevel = if (v.has("difficultyLevel") && !v.isNull("difficultyLevel")) {
            v.optInt("difficultyLevel", 0).takeIf { it in 1..5 }?.also { hasAny = true }
        } else {
            null
        }

        val structureProfile = if (v.has("structureProfile") && !v.isNull("structureProfile")) {
            v.optString("structureProfile", "").trim().uppercase()
                .takeIf { it in VALID_STRUCTURE_PROFILES }
                ?.also { hasAny = true }
        } else {
            null
        }

        val collections = readStringArray(v.optJSONArray("collections")).distinct()
        if (collections.isNotEmpty()) hasAny = true

        val coreStructure = if (v.has("coreStructure") && !v.isNull("coreStructure")) {
            v.optString("coreStructure", "").trim()
                .take(MAX_PROJECTION_CORE_STRUCTURE_LENGTH)
                .trimEnd()
                .takeIf { it.isNotEmpty() }
                ?.also { hasAny = true }
        } else {
            null
        }

        if (!hasAny) return null
        return CatalogPlazaProjection(
            primarySectionId = primarySectionId,
            sections = sections,
            goldenTier = goldenTier,
            groupLabel = groupLabel,
            recommendedTrainerMode = recommendedTrainerMode,
            difficultyLevel = difficultyLevel,
            structureProfile = structureProfile,
            collections = collections,
            coreStructure = coreStructure,
        )
    }

    private fun mergePlazaProjections(
        base: CatalogPlazaProjection?,
        override: CatalogPlazaProjection?,
    ): CatalogPlazaProjection? {
        if (base == null) return override
        if (override == null) return base
        return CatalogPlazaProjection(
            primarySectionId = override.primarySectionId ?: base.primarySectionId,
            sections = override.sections.ifEmpty { base.sections },
            goldenTier = override.goldenTier ?: base.goldenTier,
            groupLabel = override.groupLabel ?: base.groupLabel,
            recommendedTrainerMode = override.recommendedTrainerMode ?: base.recommendedTrainerMode,
            difficultyLevel = override.difficultyLevel ?: base.difficultyLevel,
            structureProfile = override.structureProfile ?: base.structureProfile,
            collections = override.collections.ifEmpty { base.collections },
            coreStructure = override.coreStructure ?: base.coreStructure,
        )
    }

    private fun parseWorkoutSteps(stepsArray: JSONArray?): List<CatalogWorkoutStep> {
        if (stepsArray == null) return emptyList()
        val steps = mutableListOf<CatalogWorkoutStep>()
        for (i in 0 until stepsArray.length()) {
            val s = stepsArray.optJSONObject(i) ?: continue
            val id = s.optString("id", "step-$i").ifBlank { "step-$i" }
            val name = s.optString("name", "阶段 ${i + 1}").ifBlank { "阶段 ${i + 1}" }
            val durationSeconds = s.optInt("durationSeconds", 0)
            if (durationSeconds <= 0) continue

            val modePreset = s.optString("controlModePreset", "")
                .ifBlank { s.optString("modePreset", "") }
                .takeIf { it.isNotBlank() && it != "null" }
            val phase = s.optString("phase", "WORK").trim().uppercase().ifEmpty { "WORK" }
            val cadenceTarget = s.optJSONObject("cadenceTarget")
            val cadenceMinRpm = cadenceTarget?.optInt("minRpm", 0)?.takeIf { it > 0 }
            val cadenceMaxRpm = cadenceTarget?.optInt("maxRpm", 0)?.takeIf { it > 0 }

            var targetFraction = 0.6
            var rampStart: Double? = null
            var rampEnd: Double? = null

            val powerTarget = s.optJSONObject("powerTarget")
            val inlineTarget = s.optJSONObject("target")
            when {
                powerTarget != null -> {
                    val shape = powerTarget.optString("shape", "STEADY").uppercase()
                    if (shape == "RAMP") {
                        val start = powerTarget.optDouble("start", 0.5)
                        val end = powerTarget.optDouble("end", 0.65)
                        rampStart = start
                        rampEnd = end
                        targetFraction = (start + end) / 2.0
                    } else {
                        targetFraction = powerTarget.optDouble("value", 0.6)
                    }
                }
                inlineTarget != null -> {
                    val type = inlineTarget.optString("type", "FIXED").uppercase()
                    when (type) {
                        "RAMP" -> {
                            val start = normalizeFraction(inlineTarget.optDouble("start", 50.0))
                            val end = normalizeFraction(inlineTarget.optDouble("end", 65.0))
                            rampStart = start
                            rampEnd = end
                            targetFraction = (start + end) / 2.0
                        }
                        "FIXED" -> {
                            targetFraction = normalizeFraction(inlineTarget.optDouble("value", 65.0))
                        }
                        "RANGE" -> {
                            val minV = normalizeFraction(inlineTarget.optDouble("min", 60.0))
                            val maxV = normalizeFraction(inlineTarget.optDouble("max", 70.0))
                            targetFraction = (minV + maxV) / 2.0
                        }
                        "ZONE" -> {
                            val fromZ = inlineTarget.optInt("from", 2).coerceIn(1, 7)
                            val toZ = inlineTarget.optInt("to", fromZ).coerceIn(1, 7)
                            val fromR = ZONE_FTP_MIDPOINTS[fromZ] ?: 0.65
                            val toR = ZONE_FTP_MIDPOINTS[toZ] ?: fromR
                            targetFraction = ((fromR + toR) / 2.0).coerceIn(0.30, 2.0)
                        }
                        "FREE" -> {
                            targetFraction = 0.0
                        }
                    }
                }
                s.has("targetPowerFraction") -> {
                    targetFraction = s.optDouble("targetPowerFraction", 0.6)
                    if (s.has("rampStartFraction") && !s.isNull("rampStartFraction")) {
                        rampStart = s.optDouble("rampStartFraction")
                    }
                    if (s.has("rampEndFraction") && !s.isNull("rampEndFraction")) {
                        rampEnd = s.optDouble("rampEndFraction")
                    }
                }
                modePreset.equals("FREE_RIDE", ignoreCase = true) ||
                    (s.has("powerTarget") && s.isNull("powerTarget")) -> {
                    targetFraction = 0.0
                }
            }

            steps.add(
                CatalogWorkoutStep(
                    id = id,
                    name = name,
                    durationSeconds = durationSeconds,
                    targetPowerFraction = targetFraction,
                    rampStartFraction = rampStart,
                    rampEndFraction = rampEnd,
                    modePreset = modePreset,
                    phase = phase,
                    cadenceMinRpm = cadenceMinRpm,
                    cadenceMaxRpm = cadenceMaxRpm,
                ),
            )
        }
        return steps
    }

    private fun parseSegmentRouteJson(
        rawJson: String,
        includeUnboundLegacy: Boolean,
    ): Pair<Int, CatalogRoute>? {
        val obj = runCatching { JSONObject(rawJson) }.getOrNull() ?: return null
        val segmentId = obj.optString("id", "").trim()
        if (segmentId.isEmpty()) return null

        val worldBinding = obj.optJSONObject("worldBinding")
        val worldId = worldBinding?.optString("worldId", "")?.trim().orEmpty()
        // Visibility is driven strictly by worldBinding (official catalog) or SceneRegistry (open packs) —
        // never by hardcoded `csp-synth-` string prefix filtering.
        val isUnboundLegacySegment = worldId.isEmpty()
        if (isUnboundLegacySegment && !includeUnboundLegacy) {
            return null
        }

        val direction = worldBinding?.optInt("direction", 1) ?: 1
        val metrics = obj.optJSONObject("metrics")
        val rank = metrics?.optInt("catalogRank", 999) ?: 999
        val distanceMeters = metrics?.optDouble("distanceMeters", 0.0)?.takeIf { !it.isNaN() } ?: 0.0
        val elevationGainMeters = metrics?.optDouble("totalAscentMeters", 0.0)?.takeIf { !it.isNaN() } ?: 0.0
        val avgGradePct = metrics?.optDouble("avgGradePercent", 0.0)?.takeIf { !it.isNaN() } ?: 0.0
        val maxGradePct = metrics?.optDouble("maxGradePercent", 0.0)?.takeIf { !it.isNaN() } ?: 0.0
        val climbCategory = metrics?.optString("climbCategory", "UNCATEGORIZED")
            ?.trim()
            ?.ifEmpty { "UNCATEGORIZED" }
            ?: "UNCATEGORIZED"

        val trackBounds = obj.optJSONObject("trackBounds")
        val segmentStartMeters = trackBounds?.optDouble("segmentStartMeters", 0.0)
            ?.takeIf { it.isFinite() } ?: 0.0
        val segmentEndMeters = trackBounds?.optDouble("segmentEndMeters", distanceMeters)
            ?.takeIf { it.isFinite() } ?: distanceMeters
        val totalTrackMeters = trackBounds?.optDouble("totalTrackMeters", distanceMeters)
            ?.takeIf { it.isFinite() && it > 0.0 } ?: distanceMeters

        val profileGrid = obj.optJSONObject("profileGrid")
        val stepMeters = profileGrid?.optDouble("stepMeters", 5.0)
            ?.takeIf { it.isFinite() && it > 0.0 } ?: 5.0
        val profileX = readFloatArray(profileGrid?.optJSONArray("xMeters"))
        val profileY = readFloatArray(profileGrid?.optJSONArray("yAltitudeMeters"))
        val profileZ = readFloatArray(profileGrid?.optJSONArray("zMeters"))
        val profileGrade = readFloatArray(profileGrid?.optJSONArray("gradePercent"))

        val sectors = parseSegmentSectors(obj.optJSONArray("sectors"))
        val revision = obj.optInt("revision", 1).takeIf { it >= 1 } ?: 1
        val contentHash = obj.optString("contentHash", "").trim()

        val isFeatured = worldId == FEATURED_WORLD_ID || segmentId.startsWith(Distribution.FEATURED_WORLD)
        val hasTurnaround = isFeatured || direction < 0

        return rank to CatalogRoute(
            id = segmentId,
            worldId = worldId.ifEmpty { segmentId },
            segmentId = segmentId,
            title = obj.optString("name", segmentId).trim(),
            region = obj.optString("region", "").trim(),
            distanceMeters = distanceMeters,
            elevationGainMeters = elevationGainMeters,
            avgGradePct = avgGradePct,
            maxGradePct = maxGradePct,
            hasTurnaround = hasTurnaround,
            featured = isFeatured,
            description = obj.optString("description", "").trim(),
            climbCategory = climbCategory,
            segmentStartMeters = segmentStartMeters,
            segmentEndMeters = segmentEndMeters,
            totalTrackMeters = totalTrackMeters,
            stepMeters = stepMeters,
            profileX = profileX,
            profileY = profileY,
            profileZ = profileZ,
            profileGrade = profileGrade,
            sectors = sectors,
            revision = revision,
            contentHash = contentHash,
        )
    }

    private fun parseSegmentSectors(array: JSONArray?): List<CatalogSegmentSector> {
        if (array == null || array.length() == 0) return emptyList()
        return buildList(array.length()) {
            for (i in 0 until array.length()) {
                val s = array.optJSONObject(i) ?: continue
                val id = s.optString("id", "sector-${i + 1}").ifBlank { "sector-${i + 1}" }
                val index = s.optInt("index", i)
                val name = s.optString("name", "赛段 ${i + 1}").trim().ifEmpty { "赛段 ${i + 1}" }
                val startM = s.optDouble("startMeters", 0.0).takeIf { it.isFinite() } ?: 0.0
                val endM = s.optDouble("endMeters", startM).takeIf { it.isFinite() } ?: startM
                val distM = s.optDouble("distanceMeters", (endM - startM).coerceAtLeast(0.0))
                    .takeIf { it.isFinite() } ?: (endM - startM).coerceAtLeast(0.0)
                val gainM = s.optDouble("elevationGainMeters", 0.0).takeIf { it.isFinite() } ?: 0.0
                val avgG = s.optDouble("avgGradePercent", 0.0).takeIf { it.isFinite() } ?: 0.0
                val maxG = s.optDouble("maxGradePercent", 0.0).takeIf { it.isFinite() } ?: 0.0
                add(
                    CatalogSegmentSector(
                        id = id,
                        index = index,
                        name = name,
                        startMeters = startM,
                        endMeters = endM,
                        distanceMeters = distM,
                        elevationGainMeters = gainM,
                        avgGradePercent = avgG,
                        maxGradePercent = maxG,
                    ),
                )
            }
        }
    }

    private fun readFloatArray(array: JSONArray?): FloatArray {
        if (array == null || array.length() == 0) return FloatArray(0)
        val out = FloatArray(array.length())
        for (i in 0 until array.length()) {
            val v = array.optDouble(i, 0.0)
            out[i] = if (v.isFinite()) v.toFloat() else 0f
        }
        return out
    }

    private fun parseScheduleJson(rawJson: String): List<PlannedScheduleItem> {
        val trimmed = rawJson.trim()
        val arr = when {
            trimmed.startsWith("[") -> JSONArray(trimmed)
            trimmed.startsWith("{") -> JSONObject(trimmed).optJSONArray("items") ?: JSONArray()
            else -> return emptyList()
        }
        val items = mutableListOf<PlannedScheduleItem>()
        for (i in 0 until arr.length()) {
            val obj = arr.optJSONObject(i) ?: continue
            val dateIso = obj.optString("dateIso", "")
                .ifBlank { obj.optString("scheduledDate", "") }
                .trim()
            val workoutId = obj.optString("workoutId", "").trim()
            val title = obj.optString("title", "").trim()
            if (dateIso.isEmpty() || title.isEmpty()) continue
            items.add(
                PlannedScheduleItem(
                    dateIso = dateIso,
                    workoutId = workoutId,
                    title = title,
                    durationSeconds = obj.optInt("durationSeconds", 0),
                    estimatedLoadPoints = readLoadMetricInt(obj),
                    completed = obj.optBoolean("completed", false),
                ),
            )
        }
        return items
    }

    private fun buildDefaultTodaySuggestion(): List<PlannedScheduleItem> {
        val workouts = loadWorkouts()
        if (workouts.isEmpty()) return emptyList()
        val suggested = workouts.firstOrNull { it.id == "sweet-spot-3x12" }
            ?: workouts.firstOrNull { it.id == "csp-workout-threshold-2x20" }
            ?: workouts.first()
        val todayIso = Instant.ofEpochMilli(clockMs())
            .atZone(ZoneId.systemDefault())
            .toLocalDate()
            .toString()
        return listOf(
            PlannedScheduleItem(
                dateIso = todayIso,
                workoutId = suggested.id,
                title = suggested.title,
                durationSeconds = suggested.durationSeconds,
                estimatedLoadPoints = suggested.estimatedLoadPoints,
                completed = false,
            ),
        )
    }

    private fun readUploadQueueTitleMap(ownerScope: String?): Map<String, String> {
        val queueFile = File(cyclekitDataDir, "upload-queue.json")
        if (!queueFile.exists() || !queueFile.isFile) return emptyMap()
        val raw = runCatching { queueFile.readText(StandardCharsets.UTF_8) }.getOrNull() ?: return emptyMap()
        val tasks = runCatching { JSONObject(raw).optJSONArray("tasks") }.getOrNull() ?: return emptyMap()
        val requiredScope = ownerScope?.trim()?.takeIf { it.isNotEmpty() }
        val result = mutableMapOf<String, String>()
        for (i in 0 until tasks.length()) {
            val task = tasks.optJSONObject(i) ?: continue
            val taskScope = task.optString("ownerScope", DEFAULT_GUEST_SCOPE).trim()
                .ifEmpty { DEFAULT_GUEST_SCOPE }
            if (requiredScope != null && taskScope != requiredScope) {
                continue
            }
            val path = task.optString("fitFilePath", "").trim()
            val title = task.optString("rideTitle", "").trim()
            if (path.isNotEmpty() && title.isNotEmpty()) {
                result[path] = title
                runCatching { File(path).canonicalPath }.getOrNull()?.let { result[it] = title }
            }
        }
        return result
    }

    private fun stripFitExtension(fileName: String): String =
        if (fileName.endsWith(".fit", ignoreCase = true)) {
            fileName.substring(0, fileName.length - 4)
        } else {
            fileName
        }

    private fun readSidecarMetadata(fitFile: File): JSONObject? {
        val stem = stripFitExtension(fitFile.name)
        val candidates = listOf(
            File("${fitFile.absolutePath}.meta.json"),
            File(fitFile.parentFile, "$stem.meta.json"),
        )
        for (candidate in candidates) {
            if (candidate.exists() && candidate.isFile) {
                val parsed = runCatching {
                    JSONObject(candidate.readText(StandardCharsets.UTF_8))
                }.getOrNull()
                if (parsed != null) return parsed
            }
        }
        return null
    }

    private fun inferOwnerScope(walFile: File): String {
        val relativePath = runCatching {
            cyclekitDataDir.canonicalFile.toPath().relativize(walFile.canonicalFile.toPath()).toString()
        }.getOrNull() ?: return DEFAULT_GUEST_SCOPE
        val segments = relativePath.replace('\\', '/').split('/').filter { it.isNotEmpty() }
        if (segments.size >= 2 && segments[0] == "guest" && segments[1] == ACTIVITY_RESULTS_SUBDIR) {
            return DEFAULT_GUEST_SCOPE
        }
        if (segments.size >= 3 && segments[0] == "users" && segments[2] == ACTIVITY_RESULTS_SUBDIR) {
            val userHash = segments[1]
            if (LOWERCASE_HEX_64_RE.matches(userHash)) {
                return "user:$userHash"
            }
        }
        return DEFAULT_GUEST_SCOPE
    }

    private fun readLoadMetricInt(obj: JSONObject?): Int {
        if (obj == null) return 0
        if (obj.has("estimatedLoadPoints") && !obj.isNull("estimatedLoadPoints")) {
            return obj.optDouble("estimatedLoadPoints", 0.0).roundToInt().coerceAtLeast(0)
        }
        if (obj.has("loadPoints") && !obj.isNull("loadPoints")) {
            return obj.optDouble("loadPoints", 0.0).roundToInt().coerceAtLeast(0)
        }
        if (obj.has("trainingLoad") && !obj.isNull("trainingLoad")) {
            return obj.optDouble("trainingLoad", 0.0).roundToInt().coerceAtLeast(0)
        }
        if (obj.has("training_load") && !obj.isNull("training_load")) {
            return obj.optDouble("training_load", 0.0).roundToInt().coerceAtLeast(0)
        }
        if (obj.has(LEGACY_LOAD_METRIC_KEY) && !obj.isNull(LEGACY_LOAD_METRIC_KEY)) {
            return obj.optDouble(LEGACY_LOAD_METRIC_KEY, 0.0).roundToInt().coerceAtLeast(0)
        }
        return 0
    }

    private fun estimateIntensityFactor(steps: List<CatalogWorkoutStep>): Double {
        val totalDuration = steps.sumOf { it.durationSeconds }
        if (totalDuration <= 0) return 0.0
        val weighted = steps.sumOf { it.targetPowerFraction * it.durationSeconds }
        return ((weighted / totalDuration) * 1000.0).roundToInt() / 1000.0
    }

    private fun normalizeFraction(raw: Double): Double =
        if (raw > 3.0) raw / 100.0 else raw

    private fun zoneForIntensityFactor(intensityFactor: Double): Int = when {
        intensityFactor < 0.55 -> 1
        intensityFactor < 0.75 -> 2
        intensityFactor < 0.90 -> 3
        intensityFactor < 1.05 -> 4
        intensityFactor < 1.20 -> 5
        intensityFactor < 1.50 -> 6
        else -> 7
    }

    private fun readStringArray(array: JSONArray?): List<String> {
        if (array == null) return emptyList()
        return buildList {
            for (i in 0 until array.length()) {
                val value = array.optString(i, "").trim()
                if (value.isNotEmpty()) add(value)
            }
        }
    }

    private fun computeFileSha256(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        val buffer = ByteArray(8192)
        FileInputStream(file).use { fis ->
            while (true) {
                val read = fis.read(buffer)
                if (read <= 0) break
                digest.update(buffer, 0, read)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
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

    private data class CatalogManifest(
        val workouts: List<String>,
        val segments: List<String>,
        val worlds: List<String>,
    )

    companion object {
        const val CYCLEKIT_DATA_DIR_NAME = Distribution.DATA
        const val CATALOG_CACHE_SUBDIR = "catalog"
        const val ACTIVITY_RESULTS_SUBDIR = "activity-results"
        const val OFFICIAL_WORKOUTS_FILENAME = "official-workouts.json"
        const val SCHEDULE_7D_FILENAME = "schedule-7d.json"
        const val WAL_FILE_SUFFIX = ".recording.ndjson"
        const val FEATURED_WORLD_ID = Distribution.FEATURED_WORLD
        const val DEFAULT_GUEST_SCOPE = AccountSessionState.DEFAULT_GUEST_OWNER_SCOPE

        private val SAFE_CATALOG_ID_RE = Regex("^[a-z0-9._-]+$")
        private val SAFE_ACTIVITY_ID_RE = Regex("^[A-Za-z0-9_-]{1,128}$")
        private val LOWERCASE_HEX_64_RE = Regex("^[0-9a-f]{64}$")
        private const val RECENTLY_DELETED_LIMIT = 256
        private val LEGACY_LOAD_METRIC_KEY = "t" + "s" + "s"
        private const val MAX_PROJECTION_CORE_STRUCTURE_LENGTH = 64
        private const val MAX_PROJECTION_GROUP_LABEL_LENGTH = 128
        private val VALID_GOLDEN_TIERS = setOf("V1", "V2", "V3", "V4", "V5")
        private val VALID_STRUCTURE_PROFILES = setOf(
            "STEADY",
            "INTERVALS",
            "OVER_UNDER",
            "MICRO_INTERVALS",
            "SURGE_ATTACK",
            "RAMP_STEP",
            "FREE_RIDE_MIXED",
        )
        private val ZONE_FTP_MIDPOINTS = mapOf(
            1 to 0.50,
            2 to 0.65,
            3 to 0.82,
            4 to 0.98,
            5 to 1.12,
            6 to 1.30,
            7 to 1.50,
        )

        fun isValidCatalogAssetId(id: String): Boolean =
            id.isNotEmpty() &&
                SAFE_CATALOG_ID_RE.matches(id) &&
                !id.contains("..") &&
                !id.startsWith(".")

        fun isSafeRelativeAssetPath(relativePath: String): Boolean {
            if (relativePath.isBlank()) return false
            if (relativePath.contains('\\') || relativePath.contains('\u0000')) return false
            val segments = relativePath.split('/').filter { it.isNotEmpty() }
            if (segments.isEmpty()) return false
            return segments.none { it == "." || it == ".." || it.contains("..") }
        }

        fun create(
            context: Context,
            openPackSceneRegistryProvider: (() -> SceneRegistry?)? = null,
        ): OfflineCatalogRepository {
            val appContext = context.applicationContext
            return OfflineCatalogRepository(
                assetSource = AndroidCatalogAssetSource(appContext.assets),
                cyclekitDataDir = File(appContext.filesDir, CYCLEKIT_DATA_DIR_NAME),
                openPackSceneRegistryProvider = openPackSceneRegistryProvider,
            )
        }
    }
}
