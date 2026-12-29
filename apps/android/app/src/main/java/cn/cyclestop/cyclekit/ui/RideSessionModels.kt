package cn.cyclestop.cyclekit.ui

import cn.cyclestop.cyclekit.catalog.CatalogRoute
import cn.cyclestop.cyclekit.packs.PackSource
import cn.cyclestop.cyclekit.catalog.CatalogWorkout
import cn.cyclestop.cyclekit.catalog.CatalogWorkoutStep
import cn.cyclestop.cyclekit.catalog.SceneGroup
import cn.cyclestop.cyclekit.ride.RideUiSnapshot
import cn.cyclestop.cyclekit.ui.components.WorkoutProfileStep
import cn.cyclestop.cyclekit.viewport.CycleKit3dProtocol
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.max
import kotlin.math.roundToInt

enum class CycleKitMainTab(val label: String, val shortLabel: String) {
    HOME("首页", "首页"),
    CATALOG("课程路线", "课程"),
    DEVICES("设备", "设备"),
    HISTORY("训练记录", "记录")
}

enum class RideViewportMode(val label: String) {
    THREE_D("3D 视图"),
    TWO_D_HUD("2D 码表")
}

enum class RideLaunchKind {
    WORKOUT_ERG,
    ROUTE_SIM,
    FREE_RIDE
}

data class ActiveRideConfig(
    val title: String,
    val kind: RideLaunchKind,
    val worldId: String = CycleKit3dProtocol.DEFAULT_WORLD_ID,
    val segmentId: String? = null,
    val pairedSegmentId: String? = null,
    val workout: CatalogWorkout? = null,
    val route: CatalogRoute? = null,
    val initialViewportMode: RideViewportMode = RideViewportMode.THREE_D,
    val ftpWatts: Int = 250,
    val intensityPercent: Int = 100,
    val riderWeightKg: Double = 70.0,
    val trainerDifficultyPercent: Int = 100,
    val warmupEnabled: Boolean = false,
    val controlMode: String = "erg",
    val localPacers: List<LocalPacerSpec> = emptyList(),
    val sceneWeatherId: String? = null,
)

sealed class LaunchTarget {
    data class Workout(
        val workout: CatalogWorkout,
        val plannedWorkoutId: String? = null,
        val initialSceneId: String? = null
    ) : LaunchTarget()

    data class Segment(
        val sceneGroup: SceneGroup,
        val initialSegmentId: String? = null
    ) : LaunchTarget()
}

data class PendingLaunchRequest(
    val kind: RideLaunchKind,
    val title: String,
    val sceneLabel: String,
    val config: ActiveRideConfig
)

data class RideSegmentEffortSummary(
    val effortIndex: Int,
    val segmentName: String,
    val timerSeconds: Double,
    val avgPowerW: Int?,
    val maxPowerW: Int? = null,
    val avgHrBpm: Int?,
    val avgSpeedKmh: Double? = null,
    val vamMPerH: Double = 0.0,
    val ascentM: Double = 0.0,
    val cleanEffort: Boolean = true
)

data class RideResultSummary(
    val title: String,
    val durationSeconds: Int,
    val avgPowerW: Int,
    val maxPowerW: Int,
    val avgHrBpm: Int,
    val distanceMeters: Double,
    val totalAscentM: Double,
    val loadPoints: Int,
    val fitFilePath: String,
    val fitSha256: String,
    val activityId: String = "",
    val avgCadenceRpm: Int = 0,
    val maxCadenceRpm: Int = 0,
    val normalizedPowerW: Int = 0,
    val isSegmentSim: Boolean = false,
    val segmentEfforts: List<RideSegmentEffortSummary> = emptyList()
)

/**
 * Pure policy for split-screen 3D -> 2D cockpit graceful downgrade.
 */
object SplitScreenPolicy {
    const val MIN_3D_WIDTH_DP: Int = 500
    const val GRACE_MIN_SECONDS: Int = 30
    const val GRACE_MAX_SECONDS: Int = 60

    fun shouldAutoDowngradeTo2d(screenWidthDp: Int): Boolean =
        screenWidthDp > 0 && screenWidthDp < MIN_3D_WIDTH_DP
}

fun CatalogWorkoutStep.toProfileStep(): WorkoutProfileStep {
    val isFree = modePreset.equals("free_ride", ignoreCase = true) ||
        (rampStartFraction == null && rampEndFraction == null && targetPowerFraction <= 0.0)
    if (isFree) {
        return WorkoutProfileStep(
            id = id,
            durationSeconds = durationSeconds.coerceAtLeast(1),
            startFtpRatio = null,
            endFtpRatio = null,
            isRamp = false,
            name = name,
            cadenceMinRpm = cadenceMinRpm,
            cadenceMaxRpm = cadenceMaxRpm
        )
    }
    val start = rampStartFraction ?: targetPowerFraction
    val end = rampEndFraction ?: targetPowerFraction
    return WorkoutProfileStep(
        id = id,
        durationSeconds = durationSeconds.coerceAtLeast(1),
        startFtpRatio = start,
        endFtpRatio = end,
        isRamp = rampStartFraction != null && rampEndFraction != null && start != end,
        name = name,
        cadenceMinRpm = cadenceMinRpm,
        cadenceMaxRpm = cadenceMaxRpm
    )
}

/**
 * Builds the lightweight (few-hundred-byte) launch config JSON sent over AIDL to
 * `IRideService.startRideSessionJson`. The `:ride` process loads full workout / >1 MB
 * segment JSONs directly from `assets/cyclekit-catalog/` to stay well under Binder's 1 MB limit.
 */
fun buildLightweightRideLaunchConfigJson(
    config: ActiveRideConfig,
    ownerScope: String,
    ftpWatts: Int = config.ftpWatts,
    intensityPercent: Int = config.intensityPercent,
    riderWeightKg: Double = config.riderWeightKg,
    trainerDifficultyPercent: Int = config.trainerDifficultyPercent,
    warmupEnabled: Boolean = config.warmupEnabled,
    controlMode: String = config.controlMode
): String {
    val safeScope = ownerScope.trim().ifBlank { "guest" }
    val resolvedSegmentId = config.segmentId?.takeIf { it.isNotBlank() }
        ?: config.route?.segmentId?.takeIf { it.isNotBlank() }
    val routePackSource = config.route?.packSource
    val resolvedPairedSegmentId = config.pairedSegmentId?.takeIf { it.isNotBlank() }
        ?: if (routePackSource != null) {
            null
        } else {
            resolvedSegmentId?.let { cn.cyclestop.cyclekit.Distribution.pairedSegments[it] }
        }
    return JSONObject().apply {
        put("launchKind", config.kind.name)
        put("title", config.title)
        put("worldId", config.worldId)
        put("ownerScope", safeScope)
        put("ftpWatts", ftpWatts)
        put("intensityPercent", intensityPercent)
        put("riderWeightKg", riderWeightKg)
        put("trainerDifficultyPercent", trainerDifficultyPercent)
        put("warmupEnabled", warmupEnabled)
        put("globalControlMode", controlMode)
        config.workout?.id?.takeIf { it.isNotBlank() }?.let { wkId ->
            put("workoutId", wkId)
            if (wkId.startsWith("planned:") && config.workout.rawJson.isNotBlank()) {
                put("inlineWorkoutJson", config.workout.rawJson)
            }
        }
        resolvedSegmentId?.let { put("segmentId", it) }
        resolvedPairedSegmentId?.let { put("pairedSegmentId", it) }
        val route = config.route
        if (route != null) {
            if (route.packSource != null) {
                put(
                    "segmentSource",
                    if (route.packSource == PackSource.LOCAL && !route.hasVerifiedEngineSegment) {
                        "local-unverified"
                    } else {
                        "open-pack"
                    }
                )
                put("packSource", route.packSource.wireValue)
                route.packId?.takeIf { it.isNotBlank() }?.let { put("packId", it) }
                route.packVersion?.takeIf { it.isNotBlank() }?.let { put("packVersion", it) }
                route.packDigest?.takeIf { it.isNotBlank() }?.let { put("packDigest", it) }
            } else {
                put("segmentSource", "official-catalog")
            }
        }
    }.toString()
}

fun buildActivityModeCommand(freeRide: Boolean, isSimMode: Boolean = false): String {
    val mode = when {
        freeRide -> "free_ride"
        isSimMode -> "sim"
        else -> "erg"
    }
    return JSONObject().apply {
        put("method", "activity.mode")
        put("params", JSONObject().put("mode", mode))
    }.toString()
}

fun buildSegmentEnterCommand(): String {
    return JSONObject().apply {
        put("method", "activity.segment_enter")
        put("params", JSONObject())
    }.toString()
}

fun buildActivityStartCommands(
    config: ActiveRideConfig,
    ownerScope: String
): List<String> {
    val safeScope = ownerScope.trim().ifBlank { "guest" }
    val createParams = when {
        config.workout != null -> {
            val workoutObj = runCatching { JSONObject(config.workout.rawJson) }.getOrElse {
                JSONObject().apply {
                    put("id", config.workout.id)
                    put("name", config.workout.title)
                }
            }
            JSONObject().apply {
                put("owner_scope", safeScope)
                put("workout", workoutObj)
                put(
                    "setup",
                    JSONObject().apply {
                        put("workout_id", config.workout.id)
                        put("baseline_ftp_watts", config.ftpWatts)
                        put("intensity_percent", config.intensityPercent)
                        put("global_control_mode", if (config.controlMode.equals("free_ride", ignoreCase = true)) "free_ride" else "erg")
                        put("rider_weight_kg", config.riderWeightKg)
                        put("virtual_route_id", "alpine-lakeside")
                    }
                )
            }
        }

        else -> {
            JSONObject().apply {
                put("owner_scope", safeScope)
                put(
                    "workout",
                    JSONObject().apply {
                        put("id", "free-ride")
                        put("name", config.title.ifBlank { "自由骑行" })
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
    }

    val createCmd = JSONObject().apply {
        put("method", "activity.create")
        put("params", createParams)
    }.toString()

    val startCmd = JSONObject().apply {
        put("method", "activity.start")
        put("params", JSONObject())
    }.toString()

    return listOf(createCmd, startCmd)
}

fun buildActivityEndCommand(reason: String = "user_end"): String {
    val reqId = "cyclekit-end-${System.currentTimeMillis()}"
    return JSONObject().apply {
        put("method", "activity.end")
        put("requestId", reqId)
        put(
            "params",
            JSONObject().apply {
                put("request_id", reqId)
                put("reason", reason)
            }
        )
    }.toString()
}

fun parseRideResultSummary(
    config: ActiveRideConfig?,
    rideState: RideUiSnapshot,
    peakPowerW: Int,
    avgPowerSamplesW: Int,
    avgHrSamplesBpm: Int,
    finishResultJson: String? = null,
    avgCadenceSamplesRpm: Int = 0,
    maxCadenceSamplesRpm: Int = 0,
    normalizedPowerSamplesW: Int = 0,
    recordedEfforts: List<RideSegmentEffortSummary> = emptyList()
): RideResultSummary {
    val rawJson = finishResultJson?.takeIf { it.isNotBlank() }
        ?: rideState.lastFinishedRideJson
    val json = rawJson?.let { raw ->
        runCatching { JSONObject(raw) }.getOrNull()
    }
    val resolvedFitPath = json?.optString("fitFilePath", "")?.takeIf { it.isNotBlank() && it != "null" }
        ?: json?.optString("fitPath", "")?.takeIf { it.isNotBlank() && it != "null" }
        ?: json?.optString("fit_path", "")?.takeIf { it.isNotBlank() && it != "null" }
        ?: ""
    val resolvedActivityId = json?.optString("activityId", "")?.takeIf { it.isNotBlank() && it != "null" }
        ?: json?.optString("activity_id", "")?.takeIf { it.isNotBlank() && it != "null" }
        ?: ""
    val fallbackDuration = max(rideState.elapsedSeconds, rideState.elapsedS).roundToInt().coerceAtLeast(0)
    val parsedEfforts = buildList<RideSegmentEffortSummary> {
        val segSummary = json?.optJSONObject("segmentSummary") ?: json?.optJSONObject("segment_summary")
        val effortsArr = segSummary?.optJSONArray("completedEfforts")
            ?: segSummary?.optJSONArray("completed_efforts")
        if (effortsArr != null) {
            for (i in 0 until effortsArr.length()) {
                val item = effortsArr.optJSONObject(i) ?: continue
                val lf = item.optJSONObject("lockedFinish") ?: item.optJSONObject("locked_finish") ?: continue
                val timer = lf.optDouble("timer_seconds", Double.NaN)
                if (!timer.isFinite() || timer <= 0.0) continue
                add(
                    RideSegmentEffortSummary(
                        effortIndex = item.optInt("effortIndex", item.optInt("effort_index", i + 1)),
                        segmentName = item.optString("segmentName", item.optString("segment_name", config?.route?.title ?: config?.title.orEmpty())),
                        timerSeconds = timer,
                        avgPowerW = lf.optDouble("avg_power_watts", Double.NaN).takeIf { it.isFinite() }?.roundToInt(),
                        maxPowerW = lf.optDouble("max_power_watts", Double.NaN).takeIf { it.isFinite() }?.roundToInt(),
                        avgHrBpm = lf.optDouble("avg_heart_rate_bpm", Double.NaN).takeIf { it.isFinite() }?.roundToInt(),
                        avgSpeedKmh = lf.optDouble("avg_speed_kmh", Double.NaN).takeIf { it.isFinite() },
                        vamMPerH = lf.optDouble("vam_m_per_h", 0.0).takeIf { it.isFinite() } ?: 0.0,
                        ascentM = lf.optDouble("total_ascent_meters", 0.0).takeIf { it.isFinite() } ?: 0.0,
                        cleanEffort = lf.optBoolean("clean_effort", true)
                    )
                )
            }
        }
        if (isEmpty() && segSummary != null) {
            val lf = segSummary.optJSONObject("lockedFinish") ?: segSummary.optJSONObject("locked_finish")
            val timer = lf?.optDouble("timer_seconds", Double.NaN) ?: Double.NaN
            if (lf != null && timer.isFinite() && timer > 0.0) {
                add(
                    RideSegmentEffortSummary(
                        effortIndex = 1,
                        segmentName = segSummary.optString("segmentName", segSummary.optString("segment_name", config?.route?.title ?: config?.title.orEmpty())),
                        timerSeconds = timer,
                        avgPowerW = lf.optDouble("avg_power_watts", Double.NaN).takeIf { it.isFinite() }?.roundToInt(),
                        maxPowerW = lf.optDouble("max_power_watts", Double.NaN).takeIf { it.isFinite() }?.roundToInt(),
                        avgHrBpm = lf.optDouble("avg_heart_rate_bpm", Double.NaN).takeIf { it.isFinite() }?.roundToInt(),
                        avgSpeedKmh = lf.optDouble("avg_speed_kmh", Double.NaN).takeIf { it.isFinite() },
                        vamMPerH = lf.optDouble("vam_m_per_h", 0.0).takeIf { it.isFinite() } ?: 0.0,
                        ascentM = lf.optDouble("total_ascent_meters", 0.0).takeIf { it.isFinite() } ?: 0.0,
                        cleanEffort = lf.optBoolean("clean_effort", true)
                    )
                )
            }
        }
        if (isEmpty() && recordedEfforts.isNotEmpty()) {
            addAll(recordedEfforts)
        } else if (isEmpty() && rideState.lastFinishTimerS != null && rideState.lastFinishTimerS > 0.0) {
            add(
                RideSegmentEffortSummary(
                    effortIndex = rideState.lastFinishEffortIndex ?: 1,
                    segmentName = config?.route?.title ?: config?.title.orEmpty(),
                    timerSeconds = rideState.lastFinishTimerS,
                    avgPowerW = rideState.lastFinishAvgPowerW?.roundToInt(),
                    avgHrBpm = rideState.lastFinishAvgHrBpm?.roundToInt(),
                    vamMPerH = rideState.lastFinishVamMPerH ?: 0.0,
                    ascentM = rideState.totalAscentM,
                    cleanEffort = rideState.lastFinishCleanEffort ?: rideState.cleanEffort
                )
            )
        }
    }

    val resolvedAvgCadence = json?.optInt("avgCadenceRpm", avgCadenceSamplesRpm)
        ?.takeIf { it > 0 } ?: avgCadenceSamplesRpm.coerceAtLeast(if (rideState.cadenceCurrent) rideState.cadenceRpm else 0)
    val resolvedMaxCadence = json?.optInt("maxCadenceRpm", maxCadenceSamplesRpm)
        ?.takeIf { it > 0 } ?: max(maxCadenceSamplesRpm, resolvedAvgCadence)
    val resolvedNp = json?.optInt("normalizedPowerW", normalizedPowerSamplesW)
        ?.takeIf { it > 0 } ?: normalizedPowerSamplesW

    return RideResultSummary(
        title = json?.optString("title")?.takeIf { it.isNotBlank() && it != "null" }
            ?: config?.title
            ?: "CycleStop 骑行记录",
        durationSeconds = json?.optInt("durationSeconds", fallbackDuration)
            ?.takeIf { it > 0 } ?: fallbackDuration,
        avgPowerW = json?.optInt("avgPowerW", avgPowerSamplesW)
            ?.takeIf { it > 0 } ?: avgPowerSamplesW.coerceAtLeast(rideState.powerW),
        maxPowerW = json?.optInt("maxPowerW", peakPowerW)
            ?.takeIf { it > 0 } ?: max(peakPowerW, rideState.powerW),
        avgHrBpm = json?.optInt("avgHrBpm", avgHrSamplesBpm)
            ?.takeIf { it > 0 } ?: avgHrSamplesBpm.coerceAtLeast(rideState.heartRateBpm),
        distanceMeters = json?.optDouble("distanceMeters", rideState.distanceM)
            ?.takeIf { it.isFinite() && it >= 0.0 } ?: rideState.distanceM,
        totalAscentM = json?.optDouble("totalAscentM", rideState.totalAscentM)
            ?.takeIf { it.isFinite() && it >= 0.0 } ?: rideState.totalAscentM,
        loadPoints = json?.optInt("loadPoints", rideState.loadPoints.roundToInt())
            ?.takeIf { it >= 0 } ?: rideState.loadPoints.roundToInt(),
        fitFilePath = resolvedFitPath,
        fitSha256 = json?.optString("fitSha256", "")?.takeIf { it.isNotBlank() && it != "null" }.orEmpty(),
        activityId = resolvedActivityId,
        avgCadenceRpm = resolvedAvgCadence,
        maxCadenceRpm = resolvedMaxCadence,
        normalizedPowerW = resolvedNp,
        isSegmentSim = config?.kind == RideLaunchKind.ROUTE_SIM || parsedEfforts.isNotEmpty(),
        segmentEfforts = parsedEfforts
    )
}
