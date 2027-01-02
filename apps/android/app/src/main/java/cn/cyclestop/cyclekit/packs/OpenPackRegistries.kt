package cn.cyclestop.cyclekit.packs

import cn.cyclestop.cyclekit.catalog.CatalogRoute
import cn.cyclestop.cyclekit.catalog.CatalogSegmentSector
import cn.cyclestop.cyclekit.catalog.SceneGroup
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import org.json.JSONObject
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.roundToInt
import kotlin.math.sin

data class DomainSelectionResolution<T>(
    val active: LoadedPack<T>?,
    val fellBack: Boolean,
    val fallbackReason: String? = null,
)

/**
 * Result of pre-ride basic safety data check.
 * Blocks ride launch with actionable diagnostics when mandatory route/safety data is missing or invalid.
 */
data class RideLaunchSafetyGateResult(
    val allowed: Boolean,
    val code: String? = null,
    val message: String? = null,
)

/**
 * Persistence contract for 4-domain `(source, type, id, version, digest)` selections.
 */
interface PackSelectionStore {
    fun getSelection(type: PackType): PackSelectionKey?
    fun setSelection(type: PackType, key: PackSelectionKey?)
    fun getSkinSlotSelection(isDarkSlot: Boolean): PackSelectionKey? = null
    fun setSkinSlotSelection(isDarkSlot: Boolean, key: PackSelectionKey?) {}
}

class InMemoryPackSelectionStore : PackSelectionStore {
    private val map = LinkedHashMap<PackType, PackSelectionKey?>()
    private var lightSkinSlot: PackSelectionKey? = null
    private var darkSkinSlot: PackSelectionKey? = null

    override fun getSelection(type: PackType): PackSelectionKey? = map[type]
    override fun setSelection(type: PackType, key: PackSelectionKey?) {
        if (key == null) map.remove(type) else map[type] = key
    }

    override fun getSkinSlotSelection(isDarkSlot: Boolean): PackSelectionKey? =
        if (isDarkSlot) darkSkinSlot else lightSkinSlot

    override fun setSkinSlotSelection(isDarkSlot: Boolean, key: PackSelectionKey?) {
        if (isDarkSlot) darkSkinSlot = key else lightSkinSlot = key
    }
}

/**
 * Runtime binding describing how the selected rider pack is assembled in the 3D viewport.
 * Explicitly reports [isViewportAssemblySupported] so unsupported local disk GLB models
 * NEVER masquerade as active in 3D rendering.
 */
data class RiderPackRuntimeBinding(
    val source: PackSource,
    val id: String,
    val version: String,
    val digest: String,
    val relativePath: String,
    val skeletonVersion: String,
    val skeletonTier: String,
    val assetBaseUrl: String?,
    val isViewportAssemblySupported: Boolean,
    val unsupportedReason: String? = null,
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("source", source.wireValue)
        put("id", id)
        put("version", version)
        put("digest", digest)
        put("path", relativePath)
        put("skeletonVersion", skeletonVersion)
        put("skeletonTier", skeletonTier)
        if (!assetBaseUrl.isNullOrBlank()) {
            put("assetBaseUrl", assetBaseUrl)
        }
    }
}

/**
 * Registry for validated `scene` packs (demo / local / trusted official).
 * Translates validated [ScenePackEntry] + optional v2 segment JSON into host [CatalogRoute] and [SceneGroup]
 * without prefix filtering or fake official world bindings.
 */
class SceneRegistry(
    val packs: List<LoadedPack<ScenePackEntry>>,
    val quarantinedSegmentIds: Set<String> = emptySet(),
) {
    fun listPacks(): List<LoadedPack<ScenePackEntry>> = packs

    fun isSegmentQuarantined(segmentId: String): Boolean = segmentId in quarantinedSegmentIds

    fun findBySelection(key: PackSelectionKey?): LoadedPack<ScenePackEntry>? =
        key?.let { k -> packs.firstOrNull { it.selectionKey == k } }

    fun hasVerifiedEngineSegment(pack: LoadedPack<ScenePackEntry>): Boolean =
        !pack.segmentJsonText.isNullOrBlank() && !pack.segmentId.isNullOrBlank()

    fun findLaunchableBySegmentId(segmentId: String): LoadedPack<ScenePackEntry>? =
        packs.firstOrNull { pack ->
            hasVerifiedEngineSegment(pack) &&
                pack.source != PackSource.LOCAL &&
                (pack.segmentId == segmentId || pack.entry.segments.any { it.id == segmentId })
        } ?: packs.firstOrNull { pack ->
            hasVerifiedEngineSegment(pack) &&
                (pack.segmentId == segmentId || pack.entry.segments.any { it.id == segmentId })
        }

    fun findBySegmentId(segmentId: String): LoadedPack<ScenePackEntry>? =
        findLaunchableBySegmentId(segmentId)

    fun findByWorldOrSceneId(sceneId: String): LoadedPack<ScenePackEntry>? =
        packs.firstOrNull { pack ->
            pack.source != PackSource.LOCAL && (
                pack.entry.worldId == sceneId ||
                    pack.manifest.id == sceneId ||
                    pack.segmentId == sceneId
                )
        } ?: packs.firstOrNull { pack ->
            pack.entry.worldId == sceneId ||
                pack.manifest.id == sceneId ||
                pack.segmentId == sceneId ||
                "${pack.entry.worldId}::local:${pack.manifest.id}" == sceneId
        }

    fun defaultPack(): LoadedPack<ScenePackEntry>? =
        packs.firstOrNull { it.source == PackSource.DEMO && it.relativePath == "scene/short-climb" }
            ?: packs.firstOrNull { it.source == PackSource.DEMO }
            ?: packs.firstOrNull()

    fun resolveSelection(persisted: PackSelectionKey?): DomainSelectionResolution<ScenePackEntry> {
        if (persisted == null) {
            return DomainSelectionResolution(active = defaultPack(), fellBack = false)
        }
        val matched = findBySelection(persisted)
        if (matched != null) {
            return DomainSelectionResolution(active = matched, fellBack = false)
        }
        return DomainSelectionResolution(
            active = defaultPack(),
            fellBack = true,
            fallbackReason = "已选场景包 ${persisted.id}@${persisted.version} 已失效或校验未通过，已回退到可用默认场景",
        )
    }

    /**
     * Emits ONLY routes backed by an independently validated v2 segment payload.
     * Local scene packs without a validated v2 payload are preview/attribution-only and
     * MUST NOT generate launchable catalog routes or shadow built-in/official routes by segmentId.
     */
    fun buildCatalogRoutes(): List<CatalogRoute> =
        packs
            .sortedBy { if (it.source == PackSource.LOCAL) 1 else 0 }
            .filter { hasVerifiedEngineSegment(it) }
            .flatMap { pack -> buildVerifiedV2RoutesForPack(pack) }

    fun buildSceneGroups(): List<SceneGroup> {
        val orderedPacks = packs.sortedBy { if (it.source == PackSource.LOCAL) 1 else 0 }
        val usedSceneIds = HashSet<String>()
        return orderedPacks.mapNotNull { pack ->
            val routes = if (hasVerifiedEngineSegment(pack)) {
                buildVerifiedV2RoutesForPack(pack)
            } else {
                buildPreviewOnlyRoutesForPack(pack)
            }
            val defaultSeg = routes.firstOrNull() ?: return@mapNotNull null
            val baseSceneId = pack.entry.worldId
            val effectiveSceneId = if (baseSceneId in usedSceneIds && pack.source == PackSource.LOCAL) {
                "$baseSceneId::local:${pack.manifest.id}"
            } else {
                baseSceneId
            }
            usedSceneIds.add(effectiveSceneId)
            val worldTitle = pack.entry.worldName.resolve(preferZh = true)
                .ifBlank { pack.manifest.displayName(preferZh = true) }
            val isLoop = pack.entry.segments.any { it.topology == "loop" }
            val maxGrade = routes.maxOfOrNull { it.maxGradePct } ?: 0.0
            val terrain = if (maxGrade >= 4.0) "climb" else "rolling"
            val thumbPath = pack.resolvePackAssetPath(pack.entry.previewThumbnailPath)
            SceneGroup(
                sceneId = effectiveSceneId,
                fullName = worldTitle,
                region = pack.source.badgeLabelZh,
                biome = when {
                    !hasVerifiedEngineSegment(pack) -> "本地预览场景（未含引擎路线）"
                    pack.entry.syntheticDemoOnly -> "合成示范路线"
                    else -> "开放资产场景"
                },
                tagline = pack.manifest.displayDescription(preferZh = true)
                    .ifBlank { "作者：${pack.manifest.formatCardAuthorLine()} · ${pack.manifest.license}" },
                isFree = true,
                isLoop = isLoop,
                terrain = terrain,
                climbCategory = defaultSeg.climbCategory,
                segments = routes,
                defaultSegment = defaultSeg,
                description = pack.manifest.displayDescription(preferZh = true)
                    .ifBlank { pack.manifest.contributionNote.orEmpty() },
                keyClimbHighlight = if (maxGrade > 0.0) {
                    String.format(java.util.Locale.US, "最大坡度 %.1f%%", maxGrade)
                } else "",
                accentHex = if (pack.source == PackSource.DEMO) 0xFF0E7490L else 0xFF22A86BL,
                packSource = pack.source,
                packId = pack.manifest.id,
                packVersion = pack.manifest.version,
                packDigest = pack.digest,
                packManifest = pack.manifest,
                previewAssetPath = thumbPath,
                previewIsLocalFile = pack.isLocalFilesystem,
            )
        }
    }

    fun loadSegmentJson(segmentId: String): String? {
        val pack = findLaunchableBySegmentId(segmentId) ?: return null
        return pack.segmentJsonText
    }

    /**
     * Resolves the independently validated v2 segment JSON strictly for [route]'s owning pack
     * coordinates `(source, type=SCENE, id, version, digest)`.
     * Never borrows a different pack's or official catalog's segment JSON merely because `segmentId` matches.
     */
    fun loadSegmentJsonForRoute(route: CatalogRoute): String? {
        val src = route.packSource ?: return null
        if (!route.hasVerifiedEngineSegment) return null
        val packId = route.packId?.takeIf { it.isNotBlank() } ?: return null
        val packVersion = route.packVersion?.takeIf { it.isNotBlank() } ?: return null
        val packDigest = route.packDigest?.takeIf { it.isNotBlank() } ?: return null
        val key = PackSelectionKey(
            source = src,
            type = PackType.SCENE,
            id = packId,
            version = packVersion,
            digest = packDigest,
        )
        val pack = findBySelection(key) ?: return null
        if (!hasVerifiedEngineSegment(pack)) return null
        if (pack.segmentId != route.segmentId) return null
        return pack.segmentJsonText
    }

    private fun buildVerifiedV2RoutesForPack(pack: LoadedPack<ScenePackEntry>): List<CatalogRoute> {
        val v2Obj = pack.segmentJsonText?.let { runCatching { JSONObject(it) }.getOrNull() }
            ?: return emptyList()
        if (v2Obj.optString("id", "").isBlank()) return emptyList()
        val segId = v2Obj.optString("id").trim()
        val metrics = v2Obj.optJSONObject("metrics")
        val distM = metrics?.optDouble("distanceMeters", 0.0)?.takeIf { it.isFinite() && it > 0.0 }
            ?: (pack.entry.segments.firstOrNull()?.endDistanceMm?.toDouble()?.div(1000.0) ?: 0.0)
        val ascentM = metrics?.optDouble("totalAscentMeters", 0.0)?.takeIf { it.isFinite() }
            ?: (pack.entry.segments.firstOrNull()?.totalAscentMm?.toDouble()?.div(1000.0) ?: 0.0)
        val avgGrade = metrics?.optDouble("avgGradePercent", 0.0)?.takeIf { it.isFinite() } ?: 0.0
        val maxGrade = metrics?.optDouble("maxGradePercent", 0.0)?.takeIf { it.isFinite() } ?: 0.0
        val climbCat = metrics?.optString("climbCategory", "CAT_4")?.ifBlank { "CAT_4" } ?: "CAT_4"
        val bounds = v2Obj.optJSONObject("trackBounds")
        val segStart = bounds?.optDouble("segmentStartMeters", 0.0)?.takeIf { it.isFinite() } ?: 0.0
        val segEnd = bounds?.optDouble("segmentEndMeters", distM)?.takeIf { it.isFinite() } ?: distM
        val totalTrack = bounds?.optDouble("totalTrackMeters", distM)?.takeIf { it.isFinite() && it > 0.0 } ?: distM
        val grid = v2Obj.optJSONObject("profileGrid")
        val stepM = grid?.optDouble("stepMeters", 5.0)?.takeIf { it.isFinite() && it > 0.0 } ?: 5.0
        val px = readFloatArray(grid?.optJSONArray("xMeters"))
        val py = readFloatArray(grid?.optJSONArray("yAltitudeMeters"))
        val pz = readFloatArray(grid?.optJSONArray("zMeters"))
        val pg = readFloatArray(grid?.optJSONArray("gradePercent"))
        val sectors = parseSectors(v2Obj.optJSONArray("sectors"))
        return listOf(
            CatalogRoute(
                id = segId,
                worldId = pack.entry.worldId,
                segmentId = segId,
                title = v2Obj.optString("name", pack.manifest.displayName(preferZh = true)).trim(),
                region = pack.source.badgeLabelZh,
                distanceMeters = distM,
                elevationGainMeters = ascentM,
                avgGradePct = avgGrade,
                maxGradePct = maxGrade,
                hasTurnaround = pack.entry.segments.firstOrNull()?.allowReverse == true,
                featured = pack.source == PackSource.DEMO,
                description = pack.manifest.displayDescription(preferZh = true),
                climbCategory = climbCat,
                segmentStartMeters = segStart,
                segmentEndMeters = segEnd,
                totalTrackMeters = totalTrack,
                stepMeters = stepM,
                profileX = px,
                profileY = py,
                profileZ = pz,
                profileGrade = pg,
                sectors = sectors,
                revision = v2Obj.optInt("revision", 1).coerceAtLeast(1),
                contentHash = v2Obj.optString("contentHash", pack.digest),
                packSource = pack.source,
                packId = pack.manifest.id,
                packVersion = pack.manifest.version,
                packDigest = pack.digest,
                packManifest = pack.manifest,
                hasVerifiedEngineSegment = true,
            )
        )
    }

    /**
     * Synthesizes preview-only route summaries purely for card/detail display and attribution
     * on local scene packs that lack an independently validated v2 engine payload.
     * Always marked `hasVerifiedEngineSegment = false` and blocked from ROUTE_SIM launch.
     */
    private fun buildPreviewOnlyRoutesForPack(pack: LoadedPack<ScenePackEntry>): List<CatalogRoute> {
        return pack.entry.segments.map { seg ->
            val distM = (seg.endDistanceMm - seg.startDistanceMm).coerceAtLeast(0L) / 1000.0
            val ascentM = seg.totalAscentMm / 1000.0
            val avgGrade = if (distM > 0.0) (ascentM / distM) * 100.0 else 0.0
            val maxGrade = seg.maxGradeBps / 100.0
            val count = seg.samples.size
            val px = FloatArray(count)
            val py = FloatArray(count)
            val pz = FloatArray(count)
            val pg = FloatArray(count)
            var curX = 0.0
            var curZ = 0.0
            var prevDistM = 0.0
            seg.samples.forEachIndexed { idx, sample ->
                val dM = sample.distanceMm / 1000.0
                val ds = max(0.0, dM - prevDistM)
                val headingRad = sample.headingUrad / 1_000_000.0
                if (idx > 0) {
                    curX += ds * sin(headingRad)
                    curZ += ds * cos(headingRad)
                }
                px[idx] = curX.toFloat()
                py[idx] = (sample.elevationMm / 1000.0).toFloat()
                pz[idx] = curZ.toFloat()
                pg[idx] = (sample.gradeBps / 100.0).toFloat()
                prevDistM = dM
            }
            val effectiveId = pack.segmentId?.takeIf { pack.entry.segments.size == 1 } ?: seg.id
            CatalogRoute(
                id = "${pack.manifest.id}:$effectiveId",
                worldId = pack.entry.worldId,
                segmentId = effectiveId,
                title = seg.name.resolve(preferZh = true).ifBlank { pack.manifest.displayName(preferZh = true) },
                region = pack.source.badgeLabelZh,
                distanceMeters = distM,
                elevationGainMeters = ascentM,
                avgGradePct = avgGrade,
                maxGradePct = maxGrade,
                hasTurnaround = seg.allowReverse,
                featured = false,
                description = pack.manifest.displayDescription(preferZh = true),
                climbCategory = inferClimbCategory(ascentM, avgGrade),
                segmentStartMeters = 0.0,
                segmentEndMeters = distM,
                totalTrackMeters = distM,
                stepMeters = if (count > 1) (distM / (count - 1)).coerceAtLeast(1.0) else 5.0,
                profileX = px,
                profileY = py,
                profileZ = pz,
                profileGrade = pg,
                sectors = emptyList(),
                revision = 1,
                contentHash = pack.digest,
                packSource = pack.source,
                packId = pack.manifest.id,
                packVersion = pack.manifest.version,
                packDigest = pack.digest,
                packManifest = pack.manifest,
                hasVerifiedEngineSegment = false,
            )
        }
    }

    private fun inferClimbCategory(ascentM: Double, avgGradePct: Double): String = when {
        ascentM >= 900.0 -> "HC"
        ascentM >= 600.0 -> "CAT_1"
        ascentM >= 350.0 -> "CAT_2"
        ascentM >= 180.0 -> "CAT_3"
        ascentM >= 60.0 || avgGradePct >= 3.5 -> "CAT_4"
        else -> "UNCATEGORIZED"
    }

    private fun readFloatArray(arr: org.json.JSONArray?): FloatArray {
        if (arr == null || arr.length() == 0) return FloatArray(0)
        return FloatArray(arr.length()) { i ->
            val v = arr.optDouble(i, 0.0)
            if (v.isFinite()) v.toFloat() else 0f
        }
    }

    private fun parseSectors(arr: org.json.JSONArray?): List<CatalogSegmentSector> {
        if (arr == null || arr.length() == 0) return emptyList()
        return buildList {
            for (i in 0 until arr.length()) {
                val s = arr.optJSONObject(i) ?: continue
                add(
                    CatalogSegmentSector(
                        id = s.optString("id", "sector-${i + 1}"),
                        index = s.optInt("index", i),
                        name = s.optString("name", "赛段 ${i + 1}"),
                        startMeters = s.optDouble("startMeters", 0.0),
                        endMeters = s.optDouble("endMeters", 0.0),
                        distanceMeters = s.optDouble("distanceMeters", 0.0),
                        elevationGainMeters = s.optDouble("elevationGainMeters", 0.0),
                        avgGradePercent = s.optDouble("avgGradePercent", 0.0),
                        maxGradePercent = s.optDouble("maxGradePercent", 0.0),
                    )
                )
            }
        }
    }
}

/**
 * Registry for validated `rider` packs (`demo/rider/basic`, local riders, trusted official riders).
 */
class RiderRegistry(
    val packs: List<LoadedPack<RiderPackEntry>>,
) {
    fun listPacks(): List<LoadedPack<RiderPackEntry>> = packs

    fun defaultPack(): LoadedPack<RiderPackEntry>? =
        packs.firstOrNull { it.source == PackSource.DEMO && it.relativePath == "rider/basic" }
            ?: packs.firstOrNull { it.source == PackSource.DEMO }
            ?: packs.firstOrNull()

    fun resolveRuntimeBinding(pack: LoadedPack<RiderPackEntry>?): RiderPackRuntimeBinding? {
        if (pack == null) return null
        val supported = !pack.isLocalFilesystem && pack.assetBasePath.startsWith("open-packs/")
        val baseUrl = if (supported) {
            "https://appassets.androidplatform.net/assets/${pack.assetBasePath.trimEnd('/')}/"
        } else {
            null
        }
        return RiderPackRuntimeBinding(
            source = pack.source,
            id = pack.manifest.id,
            version = pack.manifest.version,
            digest = pack.digest,
            relativePath = pack.relativePath,
            skeletonVersion = pack.entry.skeletonVersion,
            skeletonTier = pack.entry.skeletonTier,
            assetBaseUrl = baseUrl,
            isViewportAssemblySupported = supported,
            unsupportedReason = if (supported) {
                null
            } else {
                "本地沙盒车手 3D 模型暂不支持直接注入 WebView 座舱装配，3D 渲染已保持安全默认车手，未伪装生效"
            },
        )
    }

    fun resolveSelection(persisted: PackSelectionKey?): DomainSelectionResolution<RiderPackEntry> {
        if (persisted == null) {
            return DomainSelectionResolution(active = defaultPack(), fellBack = false)
        }
        val matched = packs.firstOrNull { it.selectionKey == persisted }
        if (matched != null) {
            return DomainSelectionResolution(active = matched, fellBack = false)
        }
        return DomainSelectionResolution(
            active = defaultPack(),
            fellBack = true,
            fallbackReason = "已选车手包 ${persisted.id}@${persisted.version} 失效，已回退到默认车手",
        )
    }
}

/**
 * Registry for validated `skin` packs (`demo/skin/slate`, local community skins, trusted official skins).
 */
class ThemeRegistry(
    val packs: List<LoadedPack<SkinPackEntry>>,
) {
    fun listPacks(): List<LoadedPack<SkinPackEntry>> = packs

    fun defaultPack(): LoadedPack<SkinPackEntry>? =
        packs.firstOrNull { it.source == PackSource.OFFICIAL && it.manifest.id == "official.skin.daylight-studio" }
            ?: packs.firstOrNull { it.source == PackSource.DEMO && it.relativePath == "skin/slate" }
            ?: packs.firstOrNull { it.source == PackSource.DEMO }
            ?: packs.firstOrNull { it.source == PackSource.OFFICIAL }
            ?: packs.firstOrNull()

    fun defaultPackForPolarity(darkMode: Boolean): LoadedPack<SkinPackEntry>? {
        val matchesPolarity: (LoadedPack<SkinPackEntry>) -> Boolean = { pack ->
            val p = cn.cyclestop.cyclekit.hudv2.SkinPackPolarity.infer(pack)
            if (darkMode) p == cn.cyclestop.cyclekit.hudv2.SkinPackPolarity.DARK
            else p == cn.cyclestop.cyclekit.hudv2.SkinPackPolarity.LIGHT
        }
        val baseDefault = defaultPack()
        if (baseDefault != null && matchesPolarity(baseDefault)) return baseDefault
        return packs.firstOrNull { it.source == PackSource.OFFICIAL && matchesPolarity(it) }
            ?: packs.firstOrNull { matchesPolarity(it) }
            ?: packs.firstOrNull { cn.cyclestop.cyclekit.hudv2.SkinPackPolarity.infer(it) == cn.cyclestop.cyclekit.hudv2.SkinPackPolarity.DUAL }
            ?: baseDefault
    }

    fun resolveSkinSlot(
        persistedSlot: PackSelectionKey?,
        legacyPersisted: PackSelectionKey?,
        darkMode: Boolean,
        preferBuiltInOfficialWhenNull: Boolean = false,
    ): DomainSelectionResolution<SkinPackEntry> {
        if (persistedSlot != null) {
            val matched = packs.firstOrNull { it.selectionKey == persistedSlot }
            if (matched != null) {
                return DomainSelectionResolution(active = matched, fellBack = false)
            }
            val fallback = if (preferBuiltInOfficialWhenNull) null else defaultPackForPolarity(darkMode)
            return DomainSelectionResolution(
                active = fallback,
                fellBack = true,
                fallbackReason = "已选主题皮肤包 ${persistedSlot.id}@${persistedSlot.version} 失效，已回退到安全默认主题",
            )
        }
        if (legacyPersisted != null) {
            val legacyPack = packs.firstOrNull { it.selectionKey == legacyPersisted }
            if (legacyPack != null) {
                val p = cn.cyclestop.cyclekit.hudv2.SkinPackPolarity.infer(legacyPack)
                val matches = if (darkMode) p.supportsDark else p.supportsLight
                if (matches) {
                    return DomainSelectionResolution(active = legacyPack, fellBack = false)
                }
            }
        }
        val fallback = if (preferBuiltInOfficialWhenNull) null else defaultPackForPolarity(darkMode)
        return DomainSelectionResolution(active = fallback, fellBack = false)
    }

    fun resolveSelection(persisted: PackSelectionKey?, preferBuiltInOfficialWhenNull: Boolean = false): DomainSelectionResolution<SkinPackEntry> {
        if (persisted == null) {
            val active = if (preferBuiltInOfficialWhenNull) null else defaultPack()
            return DomainSelectionResolution(active = active, fellBack = false)
        }
        val matched = packs.firstOrNull { it.selectionKey == persisted }
        if (matched != null) {
            return DomainSelectionResolution(active = matched, fellBack = false)
        }
        val fallback = if (preferBuiltInOfficialWhenNull) null else defaultPack()
        return DomainSelectionResolution(
            active = fallback,
            fellBack = true,
            fallbackReason = "已选主题皮肤包 ${persisted.id}@${persisted.version} 失效，已回退到安全默认主题",
        )
    }
}

/**
 * Registry for validated `hud` packs (`demo/hud/minimal`, local community HUDs, trusted official HUDs).
 */
class HudRegistry(
    val packs: List<LoadedPack<HudPackEntry>>,
) {
    fun listPacks(): List<LoadedPack<HudPackEntry>> = packs

    fun defaultPack(): LoadedPack<HudPackEntry>? =
        packs.firstOrNull { it.source == PackSource.OFFICIAL && it.manifest.id == "official.hud.sport-precision" }
            ?: packs.firstOrNull { it.source == PackSource.DEMO && it.relativePath == "hud/minimal" }
            ?: packs.firstOrNull { it.source == PackSource.DEMO }
            ?: packs.firstOrNull { it.source == PackSource.OFFICIAL }
            ?: packs.firstOrNull()

    fun resolveSelection(persisted: PackSelectionKey?, preferBuiltInOfficialWhenNull: Boolean = false): DomainSelectionResolution<HudPackEntry> {
        if (persisted == null) {
            val active = if (preferBuiltInOfficialWhenNull) null else defaultPack()
            return DomainSelectionResolution(active = active, fellBack = false)
        }
        val matched = packs.firstOrNull { it.selectionKey == persisted }
        if (matched != null) {
            return DomainSelectionResolution(active = matched, fellBack = false)
        }
        val fallback = if (preferBuiltInOfficialWhenNull) null else defaultPack()
        return DomainSelectionResolution(
            active = fallback,
            fellBack = true,
            fallbackReason = "已选座舱 HUD 包 ${persisted.id}@${persisted.version} 失效，已回退到默认座舱仪表",
        )
    }
}

data class OpenPackHostState(
    val snapshot: PackCatalogSnapshot = PackCatalogSnapshot(),
    val activeScene: LoadedPack<ScenePackEntry>? = null,
    val activeRider: LoadedPack<RiderPackEntry>? = null,
    val activeRiderBinding: RiderPackRuntimeBinding? = null,
    val activeSkin: LoadedPack<SkinPackEntry>? = null,
    val lightSkin: LoadedPack<SkinPackEntry>? = null,
    val darkSkin: LoadedPack<SkinPackEntry>? = null,
    val resolvedDarkTheme: Boolean = false,
    val activeHud: LoadedPack<HudPackEntry>? = null,
    val rideFrozen: Boolean = false,
    val fallbackNotices: Map<PackType, String> = emptyMap(),
) {
    fun boundSkinForPolarity(darkMode: Boolean): LoadedPack<SkinPackEntry>? =
        if (darkMode) (darkSkin ?: activeSkin) else (lightSkin ?: activeSkin)
}

/**
 * Host coordinator unifying [PackLoader], the 4 registries, `(source, type, id, version, digest)`
 * selection persistence, domain-isolated fallback, ride-time selection freeze, and pre-ride safety gate.
 */
class OpenPackHostManager(
    private val loader: PackLoader,
    private val selectionStore: PackSelectionStore,
    private val isDemoMode: Boolean = false,
) {
    @Volatile
    var sceneRegistry: SceneRegistry = SceneRegistry(emptyList())
        private set

    @Volatile
    var riderRegistry: RiderRegistry = RiderRegistry(emptyList())
        private set

    @Volatile
    var themeRegistry: ThemeRegistry = ThemeRegistry(emptyList())
        private set

    @Volatile
    var hudRegistry: HudRegistry = HudRegistry(emptyList())
        private set

    private val _state = MutableStateFlow(OpenPackHostState())
    val state: StateFlow<OpenPackHostState> = _state.asStateFlow()

    fun reload(): OpenPackHostState {
        val snap = loader.loadAll()
        sceneRegistry = SceneRegistry(snap.scenes, snap.quarantinedSegmentIds)
        riderRegistry = RiderRegistry(snap.riders)
        themeRegistry = ThemeRegistry(snap.skins)
        hudRegistry = HudRegistry(snap.huds)

        // Ride-freeze invariant: never reselect or mutate active domain selections mid-ride!
        val prev = _state.value
        if (prev.rideFrozen) {
            val frozenNext = prev.copy(snapshot = snap)
            _state.value = frozenNext
            return frozenNext
        }

        val sceneRes = sceneRegistry.resolveSelection(selectionStore.getSelection(PackType.SCENE))
        val riderRes = riderRegistry.resolveSelection(selectionStore.getSelection(PackType.RIDER))
        val hasOfficialSkins = snap.skins.any { it.source == PackSource.OFFICIAL }
        val hasOfficialHuds = snap.huds.any { it.source == PackSource.OFFICIAL }
        val preferBuiltInSkin = !isDemoMode && !hasOfficialSkins
        val legacySkinKey = selectionStore.getSelection(PackType.SKIN)
        val lightSkinRes = themeRegistry.resolveSkinSlot(
            persistedSlot = selectionStore.getSkinSlotSelection(isDarkSlot = false),
            legacyPersisted = legacySkinKey,
            darkMode = false,
            preferBuiltInOfficialWhenNull = preferBuiltInSkin,
        )
        val darkSkinRes = themeRegistry.resolveSkinSlot(
            persistedSlot = selectionStore.getSkinSlotSelection(isDarkSlot = true),
            legacyPersisted = legacySkinKey,
            darkMode = true,
            preferBuiltInOfficialWhenNull = preferBuiltInSkin,
        )
        val resolvedDark = prev.resolvedDarkTheme
        val activeSkinPack = if (resolvedDark) darkSkinRes.active else lightSkinRes.active
        val hudRes = hudRegistry.resolveSelection(
            persisted = selectionStore.getSelection(PackType.HUD),
            preferBuiltInOfficialWhenNull = !isDemoMode && !hasOfficialHuds,
        )

        val fallbacks = LinkedHashMap<PackType, String>()
        if (sceneRes.fellBack) {
            fallbacks[PackType.SCENE] = sceneRes.fallbackReason.orEmpty()
            selectionStore.setSelection(PackType.SCENE, sceneRes.active?.selectionKey)
        }
        if (riderRes.fellBack) {
            fallbacks[PackType.RIDER] = riderRes.fallbackReason.orEmpty()
            selectionStore.setSelection(PackType.RIDER, riderRes.active?.selectionKey)
        }
        val riderBinding = riderRegistry.resolveRuntimeBinding(riderRes.active)
        if (riderBinding != null && !riderBinding.isViewportAssemblySupported && !riderBinding.unsupportedReason.isNullOrBlank()) {
            fallbacks[PackType.RIDER] = riderBinding.unsupportedReason
        }
        val legacyCorrupted = legacySkinKey != null && themeRegistry.packs.none { it.selectionKey == legacySkinKey }
        if (lightSkinRes.fellBack || darkSkinRes.fellBack || legacyCorrupted) {
            fallbacks[PackType.SKIN] = (lightSkinRes.fallbackReason
                ?: darkSkinRes.fallbackReason
                ?: "已选主题皮肤包 ${legacySkinKey?.id}@${legacySkinKey?.version} 失效，已回退到安全默认主题")
            selectionStore.setSkinSlotSelection(false, lightSkinRes.active?.selectionKey)
            selectionStore.setSkinSlotSelection(true, darkSkinRes.active?.selectionKey)
            selectionStore.setSelection(PackType.SKIN, activeSkinPack?.selectionKey)
        }
        if (hudRes.fellBack) {
            fallbacks[PackType.HUD] = hudRes.fallbackReason.orEmpty()
            selectionStore.setSelection(PackType.HUD, hudRes.active?.selectionKey)
        }

        val next = OpenPackHostState(
            snapshot = snap,
            activeScene = sceneRes.active,
            activeRider = riderRes.active,
            activeRiderBinding = riderBinding,
            activeSkin = activeSkinPack,
            lightSkin = lightSkinRes.active,
            darkSkin = darkSkinRes.active,
            resolvedDarkTheme = resolvedDark,
            activeHud = hudRes.active,
            rideFrozen = false,
            fallbackNotices = fallbacks,
        )
        _state.value = next
        return next
    }

    fun setResolvedDarkTheme(darkMode: Boolean) {
        val cur = _state.value
        val nextActive = if (darkMode) (cur.darkSkin ?: cur.activeSkin) else (cur.lightSkin ?: cur.activeSkin)
        if (cur.resolvedDarkTheme == darkMode && cur.activeSkin == nextActive) return
        _state.value = cur.copy(
            resolvedDarkTheme = darkMode,
            activeSkin = nextActive,
        )
    }

    fun selectSkinForSlot(isDarkSlot: Boolean, key: PackSelectionKey?): Boolean {
        if (_state.value.rideFrozen) return false
        val target = if (key == null) {
            if (isDemoMode) themeRegistry.defaultPackForPolarity(isDarkSlot) else null
        } else {
            themeRegistry.listPacks().firstOrNull { it.selectionKey == key }
        }
        if (key != null && target == null) return false
        selectionStore.setSkinSlotSelection(isDarkSlot, target?.selectionKey)
        val cur = _state.value
        val nextLight = if (isDarkSlot) cur.lightSkin else target
        val nextDark = if (isDarkSlot) target else cur.darkSkin
        val nextActive = if (cur.resolvedDarkTheme) nextDark else nextLight
        selectionStore.setSelection(PackType.SKIN, nextActive?.selectionKey)
        _state.value = cur.copy(
            lightSkin = nextLight,
            darkSkin = nextDark,
            activeSkin = nextActive,
            fallbackNotices = cur.fallbackNotices - PackType.SKIN,
        )
        return true
    }

    /**
     * Freezes active 4-domain pack selections during an active ride so mid-ride changes cannot mutate
     * the live ride scene/rider/theme/HUD.
     */
    fun setRideFrozen(frozen: Boolean) {
        _state.value = _state.value.copy(rideFrozen = frozen)
    }

    fun selectPack(type: PackType, key: PackSelectionKey?): Boolean {
        // Build 904: allow live in-ride 6-HUD hot-switching without restarting 3D or interrupting BLE control;
        // scene / rider / skin remain strictly frozen during an active ride.
        if (_state.value.rideFrozen && type != PackType.HUD) {
            return false
        }
        when (type) {
            PackType.SCENE -> {
                val target = if (key == null) sceneRegistry.defaultPack() else sceneRegistry.findBySelection(key)
                if (key != null && target == null) return false
                selectionStore.setSelection(PackType.SCENE, target?.selectionKey)
                _state.value = _state.value.copy(
                    activeScene = target,
                    fallbackNotices = _state.value.fallbackNotices - PackType.SCENE,
                )
            }
            PackType.RIDER -> {
                val target = if (key == null) riderRegistry.defaultPack() else riderRegistry.listPacks().firstOrNull { it.selectionKey == key }
                if (key != null && target == null) return false
                val binding = riderRegistry.resolveRuntimeBinding(target)
                // Do NOT persist or masquerade an unsupported local 3D rider model as active in 3D assembly
                if (binding != null && !binding.isViewportAssemblySupported) {
                    val notice = binding.unsupportedReason ?: "该本地车手模型暂不支持 3D 座舱装配，已保持当前有效车手"
                    _state.value = _state.value.copy(
                        fallbackNotices = _state.value.fallbackNotices + (PackType.RIDER to notice),
                    )
                    return false
                }
                selectionStore.setSelection(PackType.RIDER, target?.selectionKey)
                _state.value = _state.value.copy(
                    activeRider = target,
                    activeRiderBinding = binding,
                    fallbackNotices = _state.value.fallbackNotices - PackType.RIDER,
                )
            }
            PackType.SKIN -> {
                val target = if (key == null) {
                    if (isDemoMode) themeRegistry.defaultPack() else null
                } else {
                    themeRegistry.listPacks().firstOrNull { it.selectionKey == key }
                }
                if (key != null && target == null) return false
                val targetDarkSlot = when (target?.let { cn.cyclestop.cyclekit.hudv2.SkinPackPolarity.infer(it) }) {
                    cn.cyclestop.cyclekit.hudv2.SkinPackPolarity.DARK -> true
                    cn.cyclestop.cyclekit.hudv2.SkinPackPolarity.LIGHT -> false
                    else -> _state.value.resolvedDarkTheme
                }
                return selectSkinForSlot(targetDarkSlot, target?.selectionKey)
            }
            PackType.HUD -> {
                val target = if (key == null) {
                    if (isDemoMode) hudRegistry.defaultPack() else null
                } else {
                    hudRegistry.listPacks().firstOrNull { it.selectionKey == key }
                }
                if (key != null && target == null) return false
                selectionStore.setSelection(PackType.HUD, target?.selectionKey)
                _state.value = _state.value.copy(
                    activeHud = target,
                    fallbackNotices = _state.value.fallbackNotices - PackType.HUD,
                )
            }
        }
        return true
    }

    /**
     * Pre-ride basic safety data check:
     * If a route simulation ride lacks valid finite route geometry/elevation/grade safety data
     * (or its scene pack was quarantined), block launch with structured diagnostics.
     */
    fun evaluateLaunchSafetyGate(
        launchKindName: String,
        route: CatalogRoute?,
        segmentJsonPresent: Boolean,
    ): RideLaunchSafetyGateResult {
        if (!launchKindName.equals("ROUTE_SIM", ignoreCase = true)) {
            return RideLaunchSafetyGateResult(allowed = true)
        }
        if (route == null) {
            return RideLaunchSafetyGateResult(
                allowed = false,
                code = "MISSING_SAFETY_ROUTE_DATA",
                message = "缺少基础安全路线数据，已阻断发车。请检查场景资产包完整性或切换至有效示范场景。",
            )
        }
        if (route.packSource != null) {
            if (!route.hasVerifiedEngineSegment) {
                return RideLaunchSafetyGateResult(
                    allowed = false,
                    code = "UNVERIFIED_LOCAL_SCENE_PAYLOAD",
                    message = "场景包「${route.title}」(${route.packId ?: route.segmentId})缺少独立校验的物理引擎 v2 路线数据，仅支持预览与署名展示，已阻断发车。",
                )
            }
            if (!route.packId.isNullOrBlank() &&
                !route.packVersion.isNullOrBlank() &&
                !route.packDigest.isNullOrBlank() &&
                sceneRegistry.loadSegmentJsonForRoute(route) == null
            ) {
                return RideLaunchSafetyGateResult(
                    allowed = false,
                    code = "UNVERIFIED_PACK_SEGMENT_PAYLOAD",
                    message = "未找到属于场景包 ${route.packId}@${route.packVersion} 的独立校验 v2 路线数据，禁止借用同名内置或官方路线发车。",
                )
            }
        }
        if (!route.distanceMeters.isFinite() || route.distanceMeters < 10.0) {
            val distText = if (route.distanceMeters.isFinite()) {
                "${route.distanceMeters.roundToInt()} m"
            } else {
                "非有限数值 (${route.distanceMeters})"
            }
            return RideLaunchSafetyGateResult(
                allowed = false,
                code = "INVALID_SAFETY_ROUTE_DISTANCE",
                message = "路线里程数据异常（$distText），已阻断发车以保障控阻安全。",
            )
        }
        if (route.profilePointCount < 2 ||
            route.profileGrade.any { !it.isFinite() || it < -35f || it > 35f } ||
            route.profileY.any { !it.isFinite() }
        ) {
            return RideLaunchSafetyGateResult(
                allowed = false,
                code = "INVALID_SAFETY_GRADE_PROFILE",
                message = "路线高程或坡度采样缺失/越界，已阻断发车以防止异常阻力输出。",
            )
        }
        if (!segmentJsonPresent) {
            return RideLaunchSafetyGateResult(
                allowed = false,
                code = "MISSING_ENGINE_SEGMENT_PAYLOAD",
                message = "未找到可供物理引擎校验的路线数据文件 (${route.segmentId})，已阻断发车。",
            )
        }
        return RideLaunchSafetyGateResult(allowed = true)
    }
}
