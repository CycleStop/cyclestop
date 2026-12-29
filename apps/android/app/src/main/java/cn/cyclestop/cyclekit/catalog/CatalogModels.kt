package cn.cyclestop.cyclekit.catalog

import cn.cyclestop.cyclekit.packs.PackManifest
import cn.cyclestop.cyclekit.packs.PackSource

/**
 * Immutable data models for offline workout catalog, real-world routes,
 * 7-day planned schedule, local `.fit` ride history, and crash-recovery WAL records.
 *
 * Load terminology invariant:
 * - Always use "负荷" / "负荷" / `estimatedLoadPoints` / `loadPoints`.
 */
data class CatalogWorkoutStep(
    val id: String,
    val name: String,
    val durationSeconds: Int,
    val targetPowerFraction: Double,
    val rampStartFraction: Double? = null,
    val rampEndFraction: Double? = null,
    val modePreset: String? = null,
    val phase: String = "WORK",
    val cadenceMinRpm: Int? = null,
    val cadenceMaxRpm: Int? = null,
)

data class PlazaSectionMembership(
    val sectionId: String,
    val isPrimary: Boolean = false,
    val sortOrder: Int? = null,
)

data class CatalogPlazaProjection(
    val primarySectionId: String? = null,
    val sections: List<PlazaSectionMembership> = emptyList(),
    val goldenTier: String? = null,
    val groupLabel: String? = null,
    val recommendedTrainerMode: String? = null,
    val difficultyLevel: Int? = null,
    val structureProfile: String? = null,
    val collections: List<String> = emptyList(),
    val coreStructure: String? = null,
)

data class CatalogWorkout(
    val id: String,
    val title: String,
    val category: String,
    val description: String,
    val durationSeconds: Int,
    val estimatedLoadPoints: Int,
    val primaryZone: Int,
    val intensityFactor: Double,
    val steps: List<CatalogWorkoutStep>,
    val rawJson: String,
    val keyStructure: String = "",
    val workoutFocus: List<String> = emptyList(),
    val workoutKind: String = "",
    val catalogRank: Int = 0,
    val plazaProjection: CatalogPlazaProjection? = null,
)

data class CatalogSegmentSector(
    val id: String,
    val index: Int,
    val name: String,
    val startMeters: Double,
    val endMeters: Double,
    val distanceMeters: Double,
    val elevationGainMeters: Double,
    val avgGradePercent: Double,
    val maxGradePercent: Double,
)

data class CatalogRoute(
    val id: String,
    val worldId: String,
    val segmentId: String,
    val title: String,
    val region: String,
    val distanceMeters: Double,
    val elevationGainMeters: Double,
    val avgGradePct: Double,
    val maxGradePct: Double,
    val hasTurnaround: Boolean,
    val featured: Boolean,
    val description: String,
    val climbCategory: String = "UNCATEGORIZED",
    val segmentStartMeters: Double = 0.0,
    val segmentEndMeters: Double = distanceMeters,
    val totalTrackMeters: Double = distanceMeters,
    val stepMeters: Double = 5.0,
    val profileX: FloatArray = FloatArray(0),
    val profileY: FloatArray = FloatArray(0),
    val profileZ: FloatArray = FloatArray(0),
    val profileGrade: FloatArray = FloatArray(0),
    val sectors: List<CatalogSegmentSector> = emptyList(),
    val revision: Int = 1,
    val contentHash: String = "",
    val packSource: PackSource? = null,
    val packId: String? = null,
    val packVersion: String? = null,
    val packDigest: String? = null,
    val packManifest: PackManifest? = null,
    val hasVerifiedEngineSegment: Boolean = true,
) {
    val profilePointCount: Int
        get() = minOf(profileX.size, profileY.size, profileZ.size, profileGrade.size)

    val climbCategoryLabel: String
        get() = formatClimbCategoryLabel(climbCategory)

    override fun equals(other: Any?): Boolean {
        if (this === other) return true
        if (other !is CatalogRoute) return false
        return id == other.id &&
            worldId == other.worldId &&
            segmentId == other.segmentId &&
            title == other.title &&
            region == other.region &&
            distanceMeters == other.distanceMeters &&
            elevationGainMeters == other.elevationGainMeters &&
            avgGradePct == other.avgGradePct &&
            maxGradePct == other.maxGradePct &&
            hasTurnaround == other.hasTurnaround &&
            featured == other.featured &&
            description == other.description &&
            climbCategory == other.climbCategory &&
            segmentStartMeters == other.segmentStartMeters &&
            segmentEndMeters == other.segmentEndMeters &&
            totalTrackMeters == other.totalTrackMeters &&
            stepMeters == other.stepMeters &&
            profileX.contentEquals(other.profileX) &&
            profileY.contentEquals(other.profileY) &&
            profileZ.contentEquals(other.profileZ) &&
            profileGrade.contentEquals(other.profileGrade) &&
            sectors == other.sectors &&
            revision == other.revision &&
            contentHash == other.contentHash &&
            packSource == other.packSource &&
            packId == other.packId &&
            packVersion == other.packVersion &&
            packDigest == other.packDigest &&
            packManifest == other.packManifest &&
            hasVerifiedEngineSegment == other.hasVerifiedEngineSegment
    }

    override fun hashCode(): Int {
        var result = id.hashCode()
        result = 31 * result + worldId.hashCode()
        result = 31 * result + segmentId.hashCode()
        result = 31 * result + title.hashCode()
        result = 31 * result + region.hashCode()
        result = 31 * result + distanceMeters.hashCode()
        result = 31 * result + elevationGainMeters.hashCode()
        result = 31 * result + avgGradePct.hashCode()
        result = 31 * result + maxGradePct.hashCode()
        result = 31 * result + hasTurnaround.hashCode()
        result = 31 * result + featured.hashCode()
        result = 31 * result + description.hashCode()
        result = 31 * result + climbCategory.hashCode()
        result = 31 * result + segmentStartMeters.hashCode()
        result = 31 * result + segmentEndMeters.hashCode()
        result = 31 * result + totalTrackMeters.hashCode()
        result = 31 * result + stepMeters.hashCode()
        result = 31 * result + profileX.contentHashCode()
        result = 31 * result + profileY.contentHashCode()
        result = 31 * result + profileZ.contentHashCode()
        result = 31 * result + profileGrade.contentHashCode()
        result = 31 * result + sectors.hashCode()
        result = 31 * result + revision
        result = 31 * result + contentHash.hashCode()
        result = 31 * result + (packSource?.hashCode() ?: 0)
        result = 31 * result + (packId?.hashCode() ?: 0)
        result = 31 * result + (packVersion?.hashCode() ?: 0)
        result = 31 * result + (packDigest?.hashCode() ?: 0)
        result = 31 * result + (packManifest?.hashCode() ?: 0)
        result = 31 * result + hasVerifiedEngineSegment.hashCode()
        return result
    }

    companion object {
        fun formatClimbCategoryLabel(category: String): String = when (category.trim().uppercase()) {
            "HC" -> "HC 级"
            "CAT_1" -> "1 级坡"
            "CAT_2" -> "2 级坡"
            "CAT_3" -> "3 级坡"
            "CAT_4" -> "4 级坡"
            else -> "起伏"
        }
    }
}

data class SceneMetadataSpec(
    val sceneId: String,
    val fullName: String,
    val region: String,
    val biome: String,
    val tagline: String,
    val isFree: Boolean,
    val isLoop: Boolean,
    val terrain: String,
    val description: String = tagline,
    val keyClimbHighlight: String = "",
    val accentHex: Long = 0xFFDC3545L,
)

data class SceneGroup(
    val sceneId: String,
    val fullName: String,
    val region: String,
    val biome: String,
    val tagline: String,
    val isFree: Boolean,
    val isLoop: Boolean,
    val terrain: String,
    val climbCategory: String,
    val segments: List<CatalogRoute>,
    val defaultSegment: CatalogRoute,
    val description: String = tagline,
    val keyClimbHighlight: String = "",
    val accentHex: Long = 0xFFDC3545L,
    val packSource: PackSource? = null,
    val packId: String? = null,
    val packVersion: String? = null,
    val packDigest: String? = null,
    val packManifest: PackManifest? = null,
    val previewAssetPath: String? = null,
    val previewIsLocalFile: Boolean = false,
) {
    val climbCategoryLabel: String
        get() = CatalogRoute.formatClimbCategoryLabel(climbCategory)
}

data class PlannedScheduleItem(
    val dateIso: String,
    val workoutId: String,
    val title: String,
    val durationSeconds: Int,
    val estimatedLoadPoints: Int,
    val completed: Boolean = false,
)

data class LocalRideRecord(
    val id: String,
    val title: String,
    val startedAtIso: String,
    val durationSeconds: Int,
    val distanceMeters: Double,
    val avgPowerW: Int,
    val maxPowerW: Int,
    val avgHrBpm: Int,
    val loadPoints: Int,
    val fitFilePath: String,
    val fitSha256: String,
    val hasReadyMarker: Boolean,
    val workoutId: String = "",
)

data class PendingWalRecord(
    val filePath: String,
    val fileName: String,
    val ownerScope: String,
    val sizeBytes: Long,
    val lastModifiedMs: Long,
)

data class WorkoutFilter(
    val category: String? = null,
    val minDurationSeconds: Int? = null,
    val maxDurationSeconds: Int? = null,
    val minIntensityFactor: Double? = null,
    val maxIntensityFactor: Double? = null,
    val minLoadPoints: Int? = null,
    val maxLoadPoints: Int? = null,
    val query: String? = null,
)
