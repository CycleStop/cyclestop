package cn.cyclestop.cyclekit.packs

import org.json.JSONObject

/**
 * Authoritative host-assigned source of an asset pack.
 * Never trusted from manifest self-declarations.
 */
enum class PackSource(val wireValue: String, val badgeLabelZh: String) {
    DEMO("demo", "内置示范"),
    LOCAL("local", "社区本地"),
    OFFICIAL("official", "官方精选");

    companion object {
        fun fromWireValue(raw: String?): PackSource? = when (raw?.trim()?.lowercase()) {
            "demo" -> DEMO
            "local" -> LOCAL
            "official" -> OFFICIAL
            else -> null
        }
    }
}

/**
 * Single-domain asset pack type (one pack declares exactly one type).
 */
enum class PackType(
    val wireValue: String,
    val entryFileName: String,
    val displayLabelZh: String,
) {
    SCENE("scene", "scene.json", "场景"),
    RIDER("rider", "rider.json", "车手"),
    SKIN("skin", "skin.json", "主题皮肤"),
    HUD("hud", "hud.json", "座舱 HUD");

    companion object {
        fun fromWireValue(raw: String?): PackType? = when (raw?.trim()?.lowercase()) {
            "scene" -> SCENE
            "rider" -> RIDER
            "skin" -> SKIN
            "hud" -> HUD
            else -> null
        }
    }
}

/**
 * Persistent selection identity bound by `(source, type, id, version, digest)`.
 */
data class PackSelectionKey(
    val source: PackSource,
    val type: PackType,
    val id: String,
    val version: String,
    val digest: String,
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("source", source.wireValue)
        put("type", type.wireValue)
        put("id", id)
        put("version", version)
        put("digest", digest)
    }

    companion object {
        fun fromJson(obj: JSONObject?): PackSelectionKey? {
            if (obj == null) return null
            val source = PackSource.fromWireValue(obj.optString("source", "")) ?: return null
            val type = PackType.fromWireValue(obj.optString("type", "")) ?: return null
            val id = obj.optString("id", "").trim()
            val version = obj.optString("version", "").trim()
            val digest = obj.optString("digest", "").trim()
            if (id.isEmpty() || version.isEmpty() || digest.isEmpty()) return null
            return PackSelectionKey(
                source = source,
                type = type,
                id = id,
                version = version,
                digest = digest,
            )
        }
    }
}

data class LocalizedPackText(
    val zhCn: String? = null,
    val en: String? = null,
) {
    fun resolve(preferZh: Boolean = true): String = if (preferZh) {
        zhCn?.takeIf { it.isNotBlank() } ?: en?.takeIf { it.isNotBlank() }.orEmpty()
    } else {
        en?.takeIf { it.isNotBlank() } ?: zhCn?.takeIf { it.isNotBlank() }.orEmpty()
    }
}

data class PackAuthor(
    val name: String,
    val id: String? = null,
    val role: String? = null,
    val homepage: String? = null,
    val repository: String? = null,
)

data class PackContributor(
    val name: String,
    val role: String,
    val id: String? = null,
    val homepage: String? = null,
    val repository: String? = null,
    val contributionNote: String? = null,
)

data class PackRightsRecord(
    val id: String,
    val source: String,
    val holder: String,
    val license: String,
    val redistributionScope: String,
    val sourceVersion: String? = null,
    val sourceUrl: String? = null,
    val licenseTextPath: String? = null,
    val proofRef: String? = null,
    val modifications: String? = null,
    val attributionText: String? = null,
)

data class PackFileEntry(
    val path: String,
    val mediaType: String,
    val bytes: Long,
    val sha256: String,
    val rights: String,
)

/**
 * Full verbatim manifest metadata parsed from `manifest.json`.
 * Attribution fields are never stripped or replaced with official branding.
 */
data class PackManifest(
    val schemaVersion: String,
    val type: PackType,
    val id: String,
    val version: String,
    val engineApi: String,
    val name: LocalizedPackText,
    val description: LocalizedPackText? = null,
    val entry: String,
    val targetZone: String? = null,
    val capabilities: List<String>,
    val license: String,
    val author: PackAuthor,
    val contributors: List<PackContributor>,
    val homepage: String? = null,
    val repository: String? = null,
    val contributionNote: String? = null,
    val files: List<PackFileEntry>,
    val rights: List<PackRightsRecord>,
) {
    fun displayName(preferZh: Boolean = true): String =
        name.resolve(preferZh).ifBlank { id }

    fun displayDescription(preferZh: Boolean = true): String =
        description?.resolve(preferZh).orEmpty()

    /**
     * Spec §2.2 card author line: verbatim `author.name`, appending `+{N}` when contributors exist.
     */
    fun formatCardAuthorLine(): String = if (contributors.isEmpty()) {
        author.name
    } else {
        "${author.name} +${contributors.size}"
    }
}

// --- Scene Domain Models ---

data class SceneRouteSample(
    val distanceMm: Long,
    val elevationMm: Long,
    val headingUrad: Int,
    val gradeBps: Int,
)

data class SceneSegmentSection(
    val id: String,
    val startDistanceMm: Long,
    val endDistanceMm: Long,
    val surface: String,
)

data class SceneSegmentDescriptor(
    val id: String,
    val name: LocalizedPackText,
    val topology: String,
    val startDistanceMm: Long,
    val endDistanceMm: Long,
    val totalAscentMm: Long,
    val maxGradeBps: Int,
    val interpolation: String,
    val allowReverse: Boolean,
    val sections: List<SceneSegmentSection>,
    val samples: List<SceneRouteSample>,
)

data class SceneWeatherVariant(
    val id: String,
    val preset: String,
    val modifiesPhysics: Boolean,
    val sunElevationDeg: Double? = null,
    val fogDensity: Double? = null,
)

data class ScenePackEntry(
    val schemaVersion: String,
    val worldId: String,
    val worldName: LocalizedPackText,
    val defaultWeatherId: String,
    val syntheticDemoOnly: Boolean,
    val segments: List<SceneSegmentDescriptor>,
    val weatherVariants: List<SceneWeatherVariant>,
    val previewThumbnailPath: String,
    val budgetTier: String,
    val maxTextureEdgePx: Int,
    val mobileVisibleDrawCalls: Int,
    val decodedVramMiB: Double,
    val mobileVisibleTriangles: Int,
)

// --- Rider Domain Models ---

data class RiderBoneDescriptor(
    val id: String,
    val parentIndex: Int,
)

data class RiderBodyProfileDescriptor(
    val id: String,
    val heightRangeM: Pair<Double, Double>,
    val shoulderWidthRangeM: Pair<Double, Double>,
)

data class RiderGearSlotDescriptor(
    val slot: String,
    val anchor: String,
    val compatibleBodyProfiles: List<String>,
    val allowColorTint: Boolean,
)

data class RiderPackEntry(
    val schemaVersion: String,
    val skeletonVersion: String,
    val skeletonTier: String,
    val restPose: String,
    val bones: List<RiderBoneDescriptor>,
    val bodyProfiles: List<RiderBodyProfileDescriptor>,
    val visualWheelRadiusM: Double,
    val drivetrainOwnedByHost: Boolean,
    val meshCount: Int,
    val lodCount: Int,
    val allowHostNonSelfDowngrade: Boolean,
    val slots: List<RiderGearSlotDescriptor>,
    val singleRiderDrawCalls: Int,
    val maxTextureEdgePx: Int,
    val previewThumbnailPath: String,
)

// --- Skin / Theme Domain Models ---

data class SkinTypographySpec(
    val systemFontRole: String,
    val bodyFontSizePx: Double,
    val headingFontSizePx: Double,
    val captionFontSizePx: Double,
    val supportsTextScale: Boolean,
)

data class SkinMetricsSpec(
    val radiusSmPx: Double,
    val radiusMdPx: Double,
    val radiusLgPx: Double,
    val spacingUnitPx: Double,
)

data class SkinTouchTargetsSpec(
    val desktopMinPx: Double,
    val ipadosMinPt: Double,
    val androidMinDp: Double,
    val pauseEndSpacingDp: Double,
)

data class SkinScrimStopSpec(
    val position: Double,
    val color: String,
)

data class SkinScrimStopsSpec(
    val angleDeg: Double,
    val stops: List<SkinScrimStopSpec>,
)

data class SkinPackEntry(
    val schemaVersion: String,
    val lightTokens: Map<String, String>?,
    val darkTokens: Map<String, String>?,
    val typography: SkinTypographySpec,
    val metrics: SkinMetricsSpec,
    val touchTargets: SkinTouchTargetsSpec,
    val heroArtworkRef: String? = null,
    val scrimStops: SkinScrimStopsSpec? = null,
) {
    fun tokensForMode(darkTheme: Boolean): Map<String, String> =
        if (darkTheme) {
            darkTokens ?: lightTokens.orEmpty()
        } else {
            lightTokens ?: darkTokens.orEmpty()
        }
}

// --- HUD Domain Models ---

data class HudWidgetGrid(
    val col: Int,
    val row: Int,
    val colSpan: Int,
    val rowSpan: Int,
)

data class HudWidgetDescriptor(
    val id: String,
    val kind: String,
    val bind: String?,
    val text: String?,
    val hostTruncate: Boolean,
    val emptyFallback: String?,
    val slot: String,
    val grid: HudWidgetGrid,
    val foregroundColor: String?,
    val fallbackKind: String? = null,
    val face: String? = null,
    val fontRole: String? = null,
    val size: String? = null,
    val zoneEdge: String? = null,
    val headerFillMode: String? = null,
    val powerCardStyle: String? = null,
    val keylinePx: Double? = null,
    val startAngleDeg: Double? = null,
    val sweepDeg: Int? = null,
    val ticksStep: Double? = null,
    val tickCount: Int? = null,
    val tickStyle: String? = null,
    val zoneSegmented: Boolean? = null,
    val targetBracket: Boolean? = null,
    val needleStyle: String? = null,
    val skewDeg: Double? = null,
    val segments: Int? = null,
    val scaleMax: Double? = null,
    val colorRamp: String? = null,
    val minGrade: Double? = null,
    val maxGrade: Double? = null,
    val colorScale: String? = null,
    val inclinometerStyle: String? = null,
    val showHorizonBike: Boolean? = null,
    val scrimMode: String? = null,
    val samples: Int? = null,
    val windowSec: Double? = null,
    val strokeWidthPx: Double? = null,
    val fillAlpha: Double? = null,
    val zoneColored: Boolean? = null,
)

data class HudScrimSpec(
    val enabled: Boolean,
    val color: String,
    val opacity: Double,
    val blurPx: Double,
)

data class HudTypographySpec(
    val tabularNums: Boolean,
    val textColor: String,
    val accentColor: String,
    val trackColor: String,
)

data class HudViewportCoordinationSpec(
    val inputPassthrough: Boolean,
    val respectsTopRightToolbar: Boolean,
    val settingsDrawerMode: String,
    val respectsFpsCapsule: Boolean,
    val fpsCapsuleBlurPx: Double,
    val safetyTopLayerReserved: Boolean,
    val safetyAllowHide: Boolean,
    val safetyAllowRebind: Boolean,
    val safetyAllowOverlap: Boolean,
)

data class HudPackEntry(
    val schemaVersion: String,
    val layoutName: String,
    val columns: Int,
    val rows: Int,
    val requiredFields: List<String>,
    val optionalFields: List<String>,
    val staleValuePolicy: String,
    val zeroValueDisplay: String,
    val typography: HudTypographySpec,
    val scrim: HudScrimSpec,
    val refreshHz: Double,
    val estimatedMainThreadP95Ms: Double,
    val viewportCoordination: HudViewportCoordinationSpec,
    val widgets: List<HudWidgetDescriptor>,
)

// --- Loaded Pack Envelope & Diagnostics ---

data class LoadedPack<T>(
    val source: PackSource,
    val relativePath: String,
    val digest: String,
    val manifest: PackManifest,
    val entry: T,
    val segmentId: String? = null,
    val segmentJsonText: String? = null,
    val assetBasePath: String = "",
    val isLocalFilesystem: Boolean = false,
) {
    val selectionKey: PackSelectionKey
        get() = PackSelectionKey(
            source = source,
            type = manifest.type,
            id = manifest.id,
            version = manifest.version,
            digest = digest,
        )

    fun resolvePackAssetPath(packRelativeFile: String): String {
        val clean = packRelativeFile.trimStart('/')
        return if (assetBasePath.isBlank()) clean else "$assetBasePath/$clean"
    }
}

data class PackDiagnostic(
    val source: PackSource,
    val type: PackType?,
    val packId: String?,
    val path: String,
    val code: String,
    val message: String,
    val quarantined: Boolean = true,
)

data class OfficialTrustWhitelistEntry(
    val type: PackType,
    val id: String,
    val version: String,
    val digest: String,
)

data class PackCatalogSnapshot(
    val scenes: List<LoadedPack<ScenePackEntry>> = emptyList(),
    val riders: List<LoadedPack<RiderPackEntry>> = emptyList(),
    val skins: List<LoadedPack<SkinPackEntry>> = emptyList(),
    val huds: List<LoadedPack<HudPackEntry>> = emptyList(),
    val diagnostics: List<PackDiagnostic> = emptyList(),
    val quarantinedSegmentIds: Set<String> = emptySet(),
    val thirdPartyNoticesText: String = "",
    val indexLoaded: Boolean = false,
    val demoMode: Boolean = false,
) {
    fun allLoadedPacks(): List<LoadedPack<*>> = scenes + riders + skins + huds
}
