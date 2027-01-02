package cn.cyclestop.cyclekit.ride

import org.json.JSONObject
import kotlin.math.roundToInt

/**
 * Parsed summary fields from a Rust `TelemetryDelta` JSON frame (`native/cyclekit-core/src/domain.rs`).
 */
data class ParsedTelemetryDelta(
    val seq: Long = 0L,
    val powerW: Int = 0,
    val targetWatts: Int = 0,
    val cadenceRpm: Int = 0,
    val heartRateBpm: Int = 0,
    val speedMps: Double = 0.0,
    val gradePct: Double = 0.0,
    val distanceM: Double = 0.0,
    val totalAscentM: Double = 0.0,
    val routeSMeters: Double = 0.0,
    val turnaroundState: String = "",
    val lapPhase: String = "",
    val distanceToStartM: Double? = null,
    val segmentRemainingM: Double? = null,
    val elapsedS: Double = 0.0,
    val loadPoints: Double = 0.0,
    val activityState: String = "idle",
    val activeRouteId: String? = null,
    val activeWorkoutId: String? = null,
    val lapIndex: Int = 0,
    val lapLabel: String = "",
    val lapTimerS: Double = 0.0,
    val lapDistanceM: Double = 0.0,
    val lapAscentM: Double = 0.0,
    val lapAvgPowerW: Double? = null,
    val lapAvgHrBpm: Double? = null,
    val lapAvgSpeedKmh: Double? = null,
    val segmentTimerS: Double = 0.0,
    val segmentCoveredM: Double = 0.0,
    val segmentAvgPowerW: Double? = null,
    val segmentAvgHrBpm: Double? = null,
    val vamMPerH: Double = 0.0,
    val distanceToTurnaroundM: Double? = null,
    val turnaroundProgress: Double? = null,
    val activeSectorIndex: Int? = null,
    val activeSectorTimerS: Double = 0.0,
    val activeSectorVam: Double = 0.0,
    val activeSectorAvgPowerW: Double? = null,
    val activeSectorAvgHrBpm: Double? = null,
    val activeSectorAvgCadenceRpm: Double? = null,
    val stepElapsedS: Double? = null,
    val stepRemainingS: Double? = null,
    val timelineS: Double = 0.0,
    val remainingS: Double? = null,
    val altitudeM: Double? = null,
    val powerCurrent: Boolean = false,
    val cadenceCurrent: Boolean = false,
    val hrCurrent: Boolean = false,
    val speedCurrent: Boolean = false,
    val powerAgeSec: Double? = null,
    val cadenceAgeSec: Double? = null,
    val hrAgeSec: Double? = null,
    val cleanEffort: Boolean = true,
    val segmentLoopEnabled: Boolean = false,
    val activeEffortNumber: Int = 1,
    val nextSegmentName: String? = null,
    val lastFinishTimerS: Double? = null,
    val lastFinishAvgPowerW: Double? = null,
    val lastFinishAvgHrBpm: Double? = null,
    val lastFinishAvgCadenceRpm: Double? = null,
    val lastFinishVamMPerH: Double? = null,
    val lastFinishCleanEffort: Boolean? = null,
    val lastFinishEffortIndex: Int? = null
)

/**
 * Parsed settlement outcome returned by Rust `CycleKitMobileSession.set_erg_target_watts`.
 */
data class ErgSettlementResult(
    val ok: Boolean,
    val targetWatts: Int,
    val outcome: String,
    val resultCode: Int?,
    val error: String?
)

/**
 * Aligns Android UI and foreground notification parsing with the authoritative Rust
 * `TelemetryDelta` schema in `native/cyclekit-core/src/domain.rs` (P1-4).
 */
object TelemetryDeltaParser {

    fun parse(deltaJson: String, previous: ParsedTelemetryDelta = ParsedTelemetryDelta()): ParsedTelemetryDelta {
        val obj = runCatching { JSONObject(deltaJson) }.getOrNull() ?: return previous

        val seq = obj.optLong("seq", previous.seq)
        val telemetry = obj.optJSONObject("telemetry")
        val virtualKinematics = obj.optJSONObject("virtual_kinematics")
        val activityClock = obj.optJSONObject("activity_clock")
        val segmentClock = obj.optJSONObject("segment_clock")
        val currentLap = obj.optJSONObject("current_lap")
        val activity = obj.optJSONObject("activity")

        val powerW = extractMetricValue(telemetry, "power")?.roundToInt()
            ?: optFiniteDouble(obj, "powerW")?.roundToInt()
            ?: previous.powerW

        val cadenceRpm = extractMetricValue(telemetry, "cadence")?.roundToInt()
            ?: optFiniteDouble(obj, "cadenceRpm")?.roundToInt()
            ?: previous.cadenceRpm

        val heartRateBpm = extractMetricValue(telemetry, "heart_rate")?.roundToInt()
            ?: optFiniteDouble(obj, "heartRateBpm")?.roundToInt()
            ?: previous.heartRateBpm

        // Prefer virtual_kinematics.speed_mps (explicit m/s), then telemetry.speed (km/h -> m/s if needed),
        // then legacy flat speedMps.
        val speedMps = optFiniteDouble(virtualKinematics, "speed_mps")
            ?: optFiniteDouble(virtualKinematics, "speed_kmh")?.div(3.6)
            ?: extractMetricValue(telemetry, "speed")?.div(3.6)
            ?: extractMetricValue(telemetry, "raw_trainer_speed")?.div(3.6)
            ?: optFiniteDouble(obj, "speedMps")
            ?: previous.speedMps

        val gradePct = optFiniteDouble(virtualKinematics, "grade_percent")
            ?: optFiniteDouble(obj, "gradePct")
            ?: previous.gradePct

        val distanceM = optFiniteDouble(virtualKinematics, "distance_meters")
            ?: optFiniteDouble(currentLap, "distance_meters")
            ?: optFiniteDouble(obj, "distanceM")
            ?: previous.distanceM

        val elapsedS = optFiniteDouble(activityClock, "elapsed_seconds")
            ?: optFiniteDouble(currentLap, "timer_seconds")
            ?: optFiniteDouble(obj, "elapsedS")
            ?: previous.elapsedS

        val targetWatts = optIntOrNull(activityClock, "resolved_intent_target_watts")
            ?: optIntOrNull(obj, "targetWatts")
            ?: previous.targetWatts

        val loadPoints = optFiniteDouble(currentLap, "load_points")
            ?: optFiniteDouble(obj, "load_points")
            ?: optFiniteDouble(obj, "loadPoints")
            ?: previous.loadPoints

        val totalAscentM = optFiniteDouble(virtualKinematics, "total_ascent_meters")
            ?: optFiniteDouble(currentLap, "ascent_meters")
            ?: optFiniteDouble(obj, "totalAscentM")
            ?: previous.totalAscentM

        val routeSMeters = optFiniteDouble(segmentClock, "route_s_meters")
            ?: optFiniteDouble(virtualKinematics, "route_s_meters")
            ?: optFiniteDouble(obj, "routeSMeters")
            ?: previous.routeSMeters

        val lapPhase = optNonBlankString(currentLap, "phase")
            ?: optNonBlankString(obj, "lap_phase")
            ?: optNonBlankString(obj, "lapPhase")
            ?: previous.lapPhase

        val distanceToStartM = when {
            segmentClock != null && segmentClock.has("distance_to_start_meters") -> {
                optFiniteDouble(segmentClock, "distance_to_start_meters")
            }
            else -> previous.distanceToStartM
        }

        val segmentRemainingM = when {
            segmentClock != null && segmentClock.has("segment_distance_remaining_meters") -> {
                optFiniteDouble(segmentClock, "segment_distance_remaining_meters")
            }
            else -> previous.segmentRemainingM
        }

        val turnaroundProgress = optFiniteDouble(segmentClock, "turnaround_progress")
        val turnaroundState = optNonBlankString(obj, "turnaround_state")
            ?: optNonBlankString(obj, "turnaroundState")
            ?: when {
                turnaroundProgress != null && turnaroundProgress > 0.0 -> "turning"
                lapPhase == "turnaround" -> "turning"
                lapPhase == "descent" -> "descent"
                lapPhase == "lead_in" || lapPhase == "in_segment" || lapPhase == "warmup" || lapPhase == "cooldown" -> ""
                else -> previous.turnaroundState
            }

        val activityState = optNonBlankString(activity, "state")
            ?: optNonBlankString(obj, "activity_state")
            ?: optNonBlankString(obj, "activityState")
            ?: previous.activityState

        val activeRouteId = optNonBlankString(virtualKinematics, "route_id")
            ?: optNonBlankString(obj, "active_route_id")
            ?: optNonBlankString(obj, "activeRouteId")
            ?: previous.activeRouteId

        val activeWorkoutId = optNonBlankString(activity, "workout_id")
            ?: optNonBlankString(obj, "active_workout_id")
            ?: optNonBlankString(obj, "activeWorkoutId")
            ?: previous.activeWorkoutId

        val powerMetric = telemetry?.optJSONObject("power")
        val cadenceMetric = telemetry?.optJSONObject("cadence")
        val hrMetric = telemetry?.optJSONObject("heart_rate")
        val speedMetric = telemetry?.optJSONObject("speed") ?: telemetry?.optJSONObject("raw_trainer_speed")

        val powerAgeSec = optFiniteDouble(powerMetric, "received_age_seconds") ?: previous.powerAgeSec
        val cadenceAgeSec = optFiniteDouble(cadenceMetric, "received_age_seconds") ?: previous.cadenceAgeSec
        val hrAgeSec = optFiniteDouble(hrMetric, "received_age_seconds") ?: previous.hrAgeSec

        val powerCurrent = extractMetricFresh(powerMetric, maxAgeSec = 2.5)
            ?: if (optFiniteDouble(obj, "powerW") != null) true else previous.powerCurrent
        val cadenceCurrent = extractMetricFresh(cadenceMetric, maxAgeSec = 2.5)
            ?: if (optFiniteDouble(obj, "cadenceRpm") != null) true else previous.cadenceCurrent
        val hrCurrent = extractMetricFresh(hrMetric, maxAgeSec = 5.0)
            ?: if (optFiniteDouble(obj, "heartRateBpm") != null) true else previous.hrCurrent
        val speedCurrent = when {
            optFiniteDouble(virtualKinematics, "speed_mps") != null || optFiniteDouble(virtualKinematics, "speed_kmh") != null -> {
                val motion = optNonBlankString(virtualKinematics, "motion_state")
                !(motion == "sensor_dropout_braking" && speedMps <= 0.0)
            }
            speedMetric != null -> extractMetricFresh(speedMetric, maxAgeSec = 2.5) ?: false
            optFiniteDouble(obj, "speedMps") != null -> true
            else -> previous.speedCurrent
        }

        val lapIndex = optIntOrNull(currentLap, "lap_index") ?: previous.lapIndex
        val lapLabel = optNonBlankString(currentLap, "label") ?: previous.lapLabel
        val lapTimerS = optFiniteDouble(currentLap, "timer_seconds") ?: previous.lapTimerS
        val lapDistanceM = optFiniteDouble(currentLap, "distance_meters") ?: previous.lapDistanceM
        val lapAscentM = optFiniteDouble(currentLap, "ascent_meters") ?: previous.lapAscentM
        val lapAvgPowerW = when {
            currentLap != null && currentLap.has("avg_power_watts") -> optFiniteDouble(currentLap, "avg_power_watts")
            else -> previous.lapAvgPowerW
        }
        val lapAvgHrBpm = when {
            currentLap != null && currentLap.has("avg_heart_rate_bpm") -> optFiniteDouble(currentLap, "avg_heart_rate_bpm")
            else -> previous.lapAvgHrBpm
        }
        val lapAvgSpeedKmh = when {
            currentLap != null && currentLap.has("avg_speed_kmh") -> optFiniteDouble(currentLap, "avg_speed_kmh")
            else -> previous.lapAvgSpeedKmh
        }

        val segmentTimerS = optFiniteDouble(segmentClock, "segment_timer_seconds") ?: previous.segmentTimerS
        val segmentCoveredM = optFiniteDouble(segmentClock, "segment_distance_covered_meters") ?: previous.segmentCoveredM
        val segmentAvgPowerW = when {
            segmentClock != null && segmentClock.has("segment_avg_power_watts") -> optFiniteDouble(segmentClock, "segment_avg_power_watts")
            else -> previous.segmentAvgPowerW
        }
        val segmentAvgHrBpm = when {
            segmentClock != null && segmentClock.has("segment_avg_heart_rate_bpm") -> optFiniteDouble(segmentClock, "segment_avg_heart_rate_bpm")
            else -> previous.segmentAvgHrBpm
        }
        val vamMPerH = optFiniteDouble(segmentClock, "vam_rolling_10s_m_per_h") ?: previous.vamMPerH
        val distanceToTurnaroundM = when {
            segmentClock != null && segmentClock.has("distance_to_turnaround_meters") -> optFiniteDouble(segmentClock, "distance_to_turnaround_meters")
            else -> previous.distanceToTurnaroundM
        }
        val parsedTurnaroundProgress = when {
            segmentClock != null && segmentClock.has("turnaround_progress") -> optFiniteDouble(segmentClock, "turnaround_progress")
            else -> previous.turnaroundProgress
        }

        val cleanEffort = when {
            segmentClock != null && segmentClock.has("clean_effort") && !segmentClock.isNull("clean_effort") ->
                segmentClock.optBoolean("clean_effort", previous.cleanEffort)
            else -> previous.cleanEffort
        }
        val segmentLoopEnabled = when {
            segmentClock != null && segmentClock.has("loop_enabled") && !segmentClock.isNull("loop_enabled") ->
                segmentClock.optBoolean("loop_enabled", previous.segmentLoopEnabled)
            else -> previous.segmentLoopEnabled
        }
        val activeEffortNumber = optIntOrNull(segmentClock, "active_effort_number") ?: previous.activeEffortNumber
        val nextSegmentName = optNonBlankString(segmentClock, "next_segment_name") ?: previous.nextSegmentName

        val lockedFinishObj = segmentClock?.optJSONObject("locked_finish")
        val completedEffortsArr = segmentClock?.optJSONArray("completed_efforts")
        val lastEffortObj = if (completedEffortsArr != null && completedEffortsArr.length() > 0) {
            completedEffortsArr.optJSONObject(completedEffortsArr.length() - 1)
        } else {
            null
        }
        val finishSource = lastEffortObj?.optJSONObject("locked_finish") ?: lockedFinishObj
        val lastFinishTimerS = optFiniteDouble(finishSource, "timer_seconds") ?: previous.lastFinishTimerS
        val lastFinishAvgPowerW = optFiniteDouble(finishSource, "avg_power_watts") ?: previous.lastFinishAvgPowerW
        val lastFinishAvgHrBpm = optFiniteDouble(finishSource, "avg_heart_rate_bpm") ?: previous.lastFinishAvgHrBpm
        val lastFinishAvgCadenceRpm = optFiniteDouble(finishSource, "avg_cadence_rpm") ?: previous.lastFinishAvgCadenceRpm
        val lastFinishVamMPerH = optFiniteDouble(finishSource, "vam_m_per_h") ?: previous.lastFinishVamMPerH
        val lastFinishCleanEffort = when {
            finishSource != null && finishSource.has("clean_effort") && !finishSource.isNull("clean_effort") ->
                finishSource.optBoolean("clean_effort", true)
            else -> previous.lastFinishCleanEffort
        }
        val lastFinishEffortIndex = optIntOrNull(lastEffortObj, "effort_index") ?: previous.lastFinishEffortIndex

        val activeSector = segmentClock?.optJSONObject("active_sector")
        val hasActiveSectorField = segmentClock != null && segmentClock.has("active_sector")
        val activeSectorIndex = when {
            activeSector != null -> optIntOrNull(activeSector, "index")
            hasActiveSectorField && segmentClock.isNull("active_sector") -> null
            else -> previous.activeSectorIndex
        }
        val activeSectorTimerS = when {
            activeSector != null -> optFiniteDouble(activeSector, "timer_seconds") ?: previous.activeSectorTimerS
            hasActiveSectorField && segmentClock.isNull("active_sector") -> 0.0
            else -> previous.activeSectorTimerS
        }
        val activeSectorVam = when {
            activeSector != null -> optFiniteDouble(activeSector, "vam_m_per_h") ?: previous.activeSectorVam
            hasActiveSectorField && segmentClock.isNull("active_sector") -> 0.0
            else -> previous.activeSectorVam
        }
        val activeSectorAvgPowerW = when {
            activeSector != null -> optFiniteDouble(activeSector, "avg_power_watts") ?: previous.activeSectorAvgPowerW
            hasActiveSectorField && segmentClock.isNull("active_sector") -> null
            else -> previous.activeSectorAvgPowerW
        }
        val activeSectorAvgHrBpm = when {
            activeSector != null -> optFiniteDouble(activeSector, "avg_heart_rate_bpm") ?: previous.activeSectorAvgHrBpm
            hasActiveSectorField && segmentClock.isNull("active_sector") -> null
            else -> previous.activeSectorAvgHrBpm
        }
        val activeSectorAvgCadenceRpm = when {
            activeSector != null -> optFiniteDouble(activeSector, "avg_cadence_rpm") ?: previous.activeSectorAvgCadenceRpm
            hasActiveSectorField && segmentClock.isNull("active_sector") -> null
            else -> previous.activeSectorAvgCadenceRpm
        }

        val stepElapsedS = when {
            activityClock != null && activityClock.has("step_elapsed_seconds") -> optFiniteDouble(activityClock, "step_elapsed_seconds")
            else -> previous.stepElapsedS
        }
        val stepRemainingS = when {
            activityClock != null && activityClock.has("step_remaining_seconds") -> optFiniteDouble(activityClock, "step_remaining_seconds")
            else -> previous.stepRemainingS
        }
        val timelineS = optFiniteDouble(activityClock, "timeline_seconds") ?: previous.timelineS
        val remainingS = when {
            activityClock != null && activityClock.has("remaining_seconds") -> optFiniteDouble(activityClock, "remaining_seconds")
            else -> previous.remainingS
        }

        val altitudeM = when {
            virtualKinematics != null && virtualKinematics.has("altitude_meters") -> optFiniteDouble(virtualKinematics, "altitude_meters")
            else -> previous.altitudeM
        }

        return ParsedTelemetryDelta(
            seq = seq,
            powerW = powerW,
            targetWatts = targetWatts,
            cadenceRpm = cadenceRpm,
            heartRateBpm = heartRateBpm,
            speedMps = speedMps,
            gradePct = gradePct,
            distanceM = distanceM,
            totalAscentM = totalAscentM,
            routeSMeters = routeSMeters,
            turnaroundState = turnaroundState,
            lapPhase = lapPhase,
            distanceToStartM = distanceToStartM,
            segmentRemainingM = segmentRemainingM,
            elapsedS = elapsedS,
            loadPoints = loadPoints,
            activityState = activityState,
            activeRouteId = activeRouteId,
            activeWorkoutId = activeWorkoutId,
            lapIndex = lapIndex,
            lapLabel = lapLabel,
            lapTimerS = lapTimerS,
            lapDistanceM = lapDistanceM,
            lapAscentM = lapAscentM,
            lapAvgPowerW = lapAvgPowerW,
            lapAvgHrBpm = lapAvgHrBpm,
            lapAvgSpeedKmh = lapAvgSpeedKmh,
            segmentTimerS = segmentTimerS,
            segmentCoveredM = segmentCoveredM,
            segmentAvgPowerW = segmentAvgPowerW,
            segmentAvgHrBpm = segmentAvgHrBpm,
            vamMPerH = vamMPerH,
            distanceToTurnaroundM = distanceToTurnaroundM,
            turnaroundProgress = parsedTurnaroundProgress,
            activeSectorIndex = activeSectorIndex,
            activeSectorTimerS = activeSectorTimerS,
            activeSectorVam = activeSectorVam,
            activeSectorAvgPowerW = activeSectorAvgPowerW,
            activeSectorAvgHrBpm = activeSectorAvgHrBpm,
            activeSectorAvgCadenceRpm = activeSectorAvgCadenceRpm,
            stepElapsedS = stepElapsedS,
            stepRemainingS = stepRemainingS,
            timelineS = timelineS,
            remainingS = remainingS,
            altitudeM = altitudeM,
            powerCurrent = powerCurrent,
            cadenceCurrent = cadenceCurrent,
            hrCurrent = hrCurrent,
            speedCurrent = speedCurrent,
            powerAgeSec = powerAgeSec,
            cadenceAgeSec = cadenceAgeSec,
            hrAgeSec = hrAgeSec,
            cleanEffort = cleanEffort,
            segmentLoopEnabled = segmentLoopEnabled,
            activeEffortNumber = activeEffortNumber,
            nextSegmentName = nextSegmentName,
            lastFinishTimerS = lastFinishTimerS,
            lastFinishAvgPowerW = lastFinishAvgPowerW,
            lastFinishAvgHrBpm = lastFinishAvgHrBpm,
            lastFinishAvgCadenceRpm = lastFinishAvgCadenceRpm,
            lastFinishVamMPerH = lastFinishVamMPerH,
            lastFinishCleanEffort = lastFinishCleanEffort,
            lastFinishEffortIndex = lastFinishEffortIndex
        )
    }

    fun parseErgSettlement(rawJson: String, requestedWatts: Int): ErgSettlementResult {
        val obj = runCatching { JSONObject(rawJson) }.getOrNull()
            ?: return ErgSettlementResult(
                ok = false,
                targetWatts = requestedWatts,
                outcome = "invalid_response",
                resultCode = null,
                error = "Invalid settlement JSON"
            )

        val outcome = obj.optString("outcome", "").ifBlank {
            if (obj.optBoolean("ok", false)) "confirmed" else "failed"
        }
        val resultCode = when {
            obj.has("result_code") && !obj.isNull("result_code") -> obj.optInt("result_code")
            obj.has("resultCode") && !obj.isNull("resultCode") -> obj.optInt("resultCode")
            else -> null
        }
        val error = obj.optString("error", "").takeIf { it.isNotBlank() && it != "null" }
            ?: obj.optString("detail", "").takeIf { it.isNotBlank() && it != "null" }
        val targetWatts = when {
            obj.has("target_watts") && !obj.isNull("target_watts") -> obj.optInt("target_watts", requestedWatts)
            obj.has("targetWatts") && !obj.isNull("targetWatts") -> obj.optInt("targetWatts", requestedWatts)
            else -> requestedWatts
        }

        val confirmed = (outcome == "confirmed" || outcome == "accepted") && error == null
        return ErgSettlementResult(
            ok = confirmed,
            targetWatts = targetWatts,
            outcome = outcome,
            resultCode = resultCode,
            error = error
        )
    }

    private fun extractMetricValue(telemetry: JSONObject?, key: String): Double? {
        val metric = telemetry?.optJSONObject(key) ?: return null
        return optFiniteDouble(metric, "value")
    }

    private fun extractMetricFresh(metric: JSONObject?, maxAgeSec: Double): Boolean? {
        if (metric == null) return null
        val value = optFiniteDouble(metric, "value") ?: return false
        if (!value.isFinite()) return false
        val age = optFiniteDouble(metric, "received_age_seconds")
        if (age != null && age > maxAgeSec) return false
        if (metric.has("current") && !metric.isNull("current")) {
            return metric.optBoolean("current", true)
        }
        return true
    }

    private fun optFiniteDouble(obj: JSONObject?, key: String): Double? {
        if (obj == null || !obj.has(key) || obj.isNull(key)) return null
        val v = obj.optDouble(key, Double.NaN)
        return if (v.isFinite()) v else null
    }

    private fun optIntOrNull(obj: JSONObject?, key: String): Int? {
        if (obj == null || !obj.has(key) || obj.isNull(key)) return null
        val v = obj.optDouble(key, Double.NaN)
        return if (v.isFinite()) v.roundToInt() else null
    }

    private fun optNonBlankString(obj: JSONObject?, key: String): String? {
        if (obj == null || !obj.has(key) || obj.isNull(key)) return null
        return obj.optString(key, "").takeIf { it.isNotBlank() && it != "null" }
    }
}
