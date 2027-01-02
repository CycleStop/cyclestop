import Foundation

// MARK: - 20Hz Rust TelemetryDelta Models & Parser

public struct ParsedTelemetryDelta: Sendable, Equatable {
    public let seq: Int64
    public let powerW: Int
    public let targetWatts: Int
    public let cadenceRpm: Int
    public let heartRateBpm: Int
    public let speedMps: Double
    public let gradePct: Double
    public let distanceM: Double
    public let totalAscentM: Double
    public let routeSMeters: Double
    public let elapsedS: Double
    public let loadPoints: Double
    public let activityState: String
    public let activeRouteId: String?
    public let activeWorkoutId: String?
    public let stepElapsedS: Double?
    public let stepRemainingS: Double?
    public let timelineS: Double
    public let remainingS: Double?
    public let altitudeM: Double?
    public let activeSectorIndex: Int?

    // Full Desktop/Android aligned lap, segment, sector, mode, and sensor freshness fields
    public let lapPhase: String
    public let lapIndex: Int
    public let lapLabel: String
    public let lapTimerS: Double
    public let lapDistanceM: Double
    public let lapAscentM: Double
    public let lapAvgPowerW: Double?
    public let lapAvgHrBpm: Double?
    public let lapAvgSpeedKmh: Double?
    public let segmentTimerS: Double
    public let segmentCoveredM: Double
    public let segmentRemainingM: Double?
    public let distanceToStartM: Double?
    public let distanceToTurnaroundM: Double?
    public let turnaroundProgress: Double?
    public let segmentAvgPowerW: Double?
    public let segmentAvgHrBpm: Double?
    public let vamMPerH: Double
    public let activeSectorTimerS: Double
    public let activeSectorVam: Double
    public let activeSectorAvgPowerW: Double?
    public let activeSectorAvgHrBpm: Double?
    public let activeSectorAvgCadenceRpm: Double?
    public let cleanEffort: Bool
    public let activeStepIndex: Int?
    public let globalMode: String?
    public let powerReceivedAgeS: Double?
    public let cadenceReceivedAgeS: Double?
    public let hrReceivedAgeS: Double?
    public let powerIsFresh: Bool
    public let cadenceIsFresh: Bool
    public let hrIsFresh: Bool

    public var speedKmh: Double { speedMps * 3.6 }

    /// D2 Data Honesty: returns `nil` when power sensor is stale (`>2.5s`) or disconnected so HUD displays `—`.
    public var livePowerW: Int? { powerIsFresh ? powerW : nil }

    /// D2 Data Honesty: returns `nil` when cadence sensor is stale (`>2.5s`) or disconnected so HUD displays `—`.
    public var liveCadenceRpm: Int? { cadenceIsFresh ? cadenceRpm : nil }

    /// D2 Data Honesty: returns `nil` when HR sensor is stale (`>5s`), 0, or disconnected so HUD displays `—`.
    public var liveHeartRateBpm: Int? { (hrIsFresh && heartRateBpm > 0) ? heartRateBpm : nil }

    /// D2 Data Honesty: returns `nil` when power/trainer telemetry is stale (`>2.5s`) or disconnected so HUD displays `—`.
    public var liveSpeedKmh: Double? { powerIsFresh ? speedKmh : nil }

    public init(
        seq: Int64 = 0,
        powerW: Int = 0,
        targetWatts: Int = 0,
        cadenceRpm: Int = 0,
        heartRateBpm: Int = 0,
        speedMps: Double = 0,
        gradePct: Double = 0,
        distanceM: Double = 0,
        totalAscentM: Double = 0,
        routeSMeters: Double = 0,
        elapsedS: Double = 0,
        loadPoints: Double = 0,
        activityState: String = "idle",
        activeRouteId: String? = nil,
        activeWorkoutId: String? = nil,
        stepElapsedS: Double? = nil,
        stepRemainingS: Double? = nil,
        timelineS: Double = 0,
        remainingS: Double? = nil,
        altitudeM: Double? = nil,
        activeSectorIndex: Int? = nil,
        lapPhase: String = "",
        lapIndex: Int = 1,
        lapLabel: String = "",
        lapTimerS: Double = 0,
        lapDistanceM: Double = 0,
        lapAscentM: Double = 0,
        lapAvgPowerW: Double? = nil,
        lapAvgHrBpm: Double? = nil,
        lapAvgSpeedKmh: Double? = nil,
        segmentTimerS: Double = 0,
        segmentCoveredM: Double = 0,
        segmentRemainingM: Double? = nil,
        distanceToStartM: Double? = nil,
        distanceToTurnaroundM: Double? = nil,
        turnaroundProgress: Double? = nil,
        segmentAvgPowerW: Double? = nil,
        segmentAvgHrBpm: Double? = nil,
        vamMPerH: Double = 0,
        activeSectorTimerS: Double = 0,
        activeSectorVam: Double = 0,
        activeSectorAvgPowerW: Double? = nil,
        activeSectorAvgHrBpm: Double? = nil,
        activeSectorAvgCadenceRpm: Double? = nil,
        cleanEffort: Bool = true,
        activeStepIndex: Int? = nil,
        globalMode: String? = nil,
        powerReceivedAgeS: Double? = nil,
        cadenceReceivedAgeS: Double? = nil,
        hrReceivedAgeS: Double? = nil,
        powerIsFresh: Bool = false,
        cadenceIsFresh: Bool = false,
        hrIsFresh: Bool = false
    ) {
        self.seq = seq
        self.powerW = powerW
        self.targetWatts = targetWatts
        self.cadenceRpm = cadenceRpm
        self.heartRateBpm = heartRateBpm
        self.speedMps = speedMps
        self.gradePct = gradePct
        self.distanceM = distanceM
        self.totalAscentM = totalAscentM
        self.routeSMeters = routeSMeters
        self.elapsedS = elapsedS
        self.loadPoints = loadPoints
        self.activityState = activityState
        self.activeRouteId = activeRouteId
        self.activeWorkoutId = activeWorkoutId
        self.stepElapsedS = stepElapsedS
        self.stepRemainingS = stepRemainingS
        self.timelineS = timelineS
        self.remainingS = remainingS
        self.altitudeM = altitudeM
        self.activeSectorIndex = activeSectorIndex
        self.lapPhase = lapPhase
        self.lapIndex = lapIndex
        self.lapLabel = lapLabel
        self.lapTimerS = lapTimerS
        self.lapDistanceM = lapDistanceM
        self.lapAscentM = lapAscentM
        self.lapAvgPowerW = lapAvgPowerW
        self.lapAvgHrBpm = lapAvgHrBpm
        self.lapAvgSpeedKmh = lapAvgSpeedKmh
        self.segmentTimerS = segmentTimerS
        self.segmentCoveredM = segmentCoveredM
        self.segmentRemainingM = segmentRemainingM
        self.distanceToStartM = distanceToStartM
        self.distanceToTurnaroundM = distanceToTurnaroundM
        self.turnaroundProgress = turnaroundProgress
        self.segmentAvgPowerW = segmentAvgPowerW
        self.segmentAvgHrBpm = segmentAvgHrBpm
        self.vamMPerH = vamMPerH
        self.activeSectorTimerS = activeSectorTimerS
        self.activeSectorVam = activeSectorVam
        self.activeSectorAvgPowerW = activeSectorAvgPowerW
        self.activeSectorAvgHrBpm = activeSectorAvgHrBpm
        self.activeSectorAvgCadenceRpm = activeSectorAvgCadenceRpm
        self.cleanEffort = cleanEffort
        self.activeStepIndex = activeStepIndex
        self.globalMode = globalMode
        self.powerReceivedAgeS = powerReceivedAgeS
        self.cadenceReceivedAgeS = cadenceReceivedAgeS
        self.hrReceivedAgeS = hrReceivedAgeS
        self.powerIsFresh = powerIsFresh
        self.cadenceIsFresh = cadenceIsFresh
        self.hrIsFresh = hrIsFresh
    }
}

/// 1:1 Swift mirror of Desktop `telemetryStore.ts`, Android `TelemetryDeltaParser.kt`,
/// and Rust `native/cyclekit-core/src/domain.rs`.
public enum TelemetryDeltaParser {
    public static let powerFreshnessThresholdS: Double = 2.5
    public static let cadenceFreshnessThresholdS: Double = 2.5
    public static let hrFreshnessThresholdS: Double = 5.0

    public static func parse(
        deltaJson: String,
        previous: ParsedTelemetryDelta = ParsedTelemetryDelta()
    ) -> ParsedTelemetryDelta {
        guard let data = deltaJson.data(using: .utf8),
              let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
            return previous
        }

        let seq = optInt64(obj["seq"]) ?? previous.seq
        let telemetry = obj["telemetry"] as? [String: Any]
        let vk = obj["virtual_kinematics"] as? [String: Any]
        let clock = obj["activity_clock"] as? [String: Any]
        let segClock = obj["segment_clock"] as? [String: Any]
        let currentLap = obj["current_lap"] as? [String: Any]
        let activity = obj["activity"] as? [String: Any]
        let segSession = obj["segment_session"] as? [String: Any]

        // Power + freshness (2.5s window)
        let powerSnap = parseMetricSnapshot(
            telemetry: telemetry,
            key: "power",
            flatValue: optDouble(obj["powerW"]),
            previousValue: previous.powerW,
            previousAge: previous.powerReceivedAgeS,
            previousFresh: previous.powerIsFresh,
            maxAgeSeconds: powerFreshnessThresholdS
        )

        // Cadence + freshness (2.5s window)
        let cadenceSnap = parseMetricSnapshot(
            telemetry: telemetry,
            key: "cadence",
            flatValue: optDouble(obj["cadenceRpm"]),
            previousValue: previous.cadenceRpm,
            previousAge: previous.cadenceReceivedAgeS,
            previousFresh: previous.cadenceIsFresh,
            maxAgeSeconds: cadenceFreshnessThresholdS
        )

        // Heart rate + freshness (5.0s window)
        let hrSnap = parseMetricSnapshot(
            telemetry: telemetry,
            key: "heart_rate",
            flatValue: optDouble(obj["heartRateBpm"]),
            previousValue: previous.heartRateBpm,
            previousAge: previous.hrReceivedAgeS,
            previousFresh: previous.hrIsFresh,
            maxAgeSeconds: hrFreshnessThresholdS,
            requirePositiveForFresh: true
        )

        let speedMps = optDouble(vk?["speed_mps"])
            ?? optDouble(vk?["speed_kmh"]).map { $0 / 3.6 }
            ?? extractMetricValue(telemetry, "speed").map { $0 / 3.6 }
            ?? extractMetricValue(telemetry, "raw_trainer_speed").map { $0 / 3.6 }
            ?? optDouble(obj["speedMps"])
            ?? previous.speedMps

        let gradePct = optDouble(vk?["grade_percent"])
            ?? optDouble(obj["gradePct"])
            ?? previous.gradePct

        let distanceM = optDouble(vk?["distance_meters"])
            ?? optDouble(currentLap?["distance_meters"])
            ?? optDouble(obj["distanceM"])
            ?? previous.distanceM

        let elapsedS = optDouble(clock?["elapsed_seconds"])
            ?? optDouble(currentLap?["timer_seconds"])
            ?? optDouble(obj["elapsedS"])
            ?? previous.elapsedS

        let targetWatts = optInt(clock?["resolved_intent_target_watts"])
            ?? optInt(activity?["resolved_intent_target_watts"])
            ?? optInt(obj["targetWatts"])
            ?? previous.targetWatts

        let loadPoints = optDouble(currentLap?["load_points"])
            ?? optDouble(obj["load_points"])
            ?? optDouble(obj["loadPoints"])
            ?? previous.loadPoints

        let totalAscentM = optDouble(vk?["total_ascent_meters"])
            ?? optDouble(currentLap?["ascent_meters"])
            ?? optDouble(obj["totalAscentM"])
            ?? previous.totalAscentM

        let routeSMeters = optDouble(segClock?["route_s_meters"])
            ?? optDouble(vk?["route_s_meters"])
            ?? optDouble(obj["routeSMeters"])
            ?? previous.routeSMeters

        let activityState = optString(activity?["state"])
            ?? optString(obj["activity_state"])
            ?? optString(obj["activityState"])
            ?? previous.activityState

        let activeRouteId = optString(vk?["route_id"])
            ?? optString(obj["active_route_id"])
            ?? previous.activeRouteId

        let activeWorkoutId = optString(activity?["workout_id"])
            ?? optString(obj["active_workout_id"])
            ?? previous.activeWorkoutId

        let stepElapsedS: Double? = {
            if let clock, clock.keys.contains("step_elapsed_seconds") {
                return optDouble(clock["step_elapsed_seconds"])
            }
            return previous.stepElapsedS
        }()
        let stepRemainingS: Double? = {
            if let clock, clock.keys.contains("step_remaining_seconds") {
                return optDouble(clock["step_remaining_seconds"])
            }
            return previous.stepRemainingS
        }()
        let timelineS = optDouble(clock?["timeline_seconds"]) ?? elapsedS
        let remainingS: Double? = {
            if let clock, clock.keys.contains("remaining_seconds") {
                return optDouble(clock["remaining_seconds"])
            }
            return previous.remainingS
        }()
        let altitudeM: Double? = {
            if let vk, vk.keys.contains("altitude_meters") {
                return optDouble(vk["altitude_meters"])
            }
            return previous.altitudeM
        }()

        // Lap fields
        let lapPhase = optString(currentLap?["phase"])
            ?? optString(segSession?["phase"])
            ?? optString(obj["lap_phase"])
            ?? optString(obj["lapPhase"])
            ?? previous.lapPhase
        let lapIndex = optInt(currentLap?["lap_index"]) ?? previous.lapIndex
        let lapLabel = optString(currentLap?["label"]) ?? previous.lapLabel
        let lapTimerS = optDouble(currentLap?["timer_seconds"]) ?? previous.lapTimerS
        let lapDistanceM = optDouble(currentLap?["distance_meters"]) ?? previous.lapDistanceM
        let lapAscentM = optDouble(currentLap?["ascent_meters"]) ?? previous.lapAscentM
        let lapAvgPowerW: Double? = {
            if let currentLap, currentLap.keys.contains("avg_power_watts") {
                return optDouble(currentLap["avg_power_watts"])
            }
            return previous.lapAvgPowerW
        }()
        let lapAvgHrBpm: Double? = {
            if let currentLap, currentLap.keys.contains("avg_heart_rate_bpm") {
                return optDouble(currentLap["avg_heart_rate_bpm"])
            }
            return previous.lapAvgHrBpm
        }()
        let lapAvgSpeedKmh: Double? = {
            if let currentLap, currentLap.keys.contains("avg_speed_kmh") {
                return optDouble(currentLap["avg_speed_kmh"])
            }
            return previous.lapAvgSpeedKmh
        }()

        // Segment clock fields
        let segmentTimerS = optDouble(segClock?["segment_timer_seconds"]) ?? previous.segmentTimerS
        let segmentCoveredM = optDouble(segClock?["segment_distance_covered_meters"]) ?? previous.segmentCoveredM
        let segmentRemainingM: Double? = {
            if let segClock, segClock.keys.contains("segment_distance_remaining_meters") {
                return optDouble(segClock["segment_distance_remaining_meters"])
            }
            return previous.segmentRemainingM
        }()
        let distanceToStartM: Double? = {
            if let segClock, segClock.keys.contains("distance_to_start_meters") {
                return optDouble(segClock["distance_to_start_meters"])
            }
            return previous.distanceToStartM
        }()
        let distanceToTurnaroundM: Double? = {
            if let segClock, segClock.keys.contains("distance_to_turnaround_meters") {
                return optDouble(segClock["distance_to_turnaround_meters"])
            }
            return previous.distanceToTurnaroundM
        }()
        let turnaroundProgress: Double? = {
            if let segClock, segClock.keys.contains("turnaround_progress") {
                return optDouble(segClock["turnaround_progress"])
            }
            return previous.turnaroundProgress
        }()
        let segmentAvgPowerW: Double? = {
            if let segClock, segClock.keys.contains("segment_avg_power_watts") {
                return optDouble(segClock["segment_avg_power_watts"])
            }
            return previous.segmentAvgPowerW
        }()
        let segmentAvgHrBpm: Double? = {
            if let segClock, segClock.keys.contains("segment_avg_heart_rate_bpm") {
                return optDouble(segClock["segment_avg_heart_rate_bpm"])
            }
            return previous.segmentAvgHrBpm
        }()
        let vamMPerH = optDouble(segClock?["vam_rolling_10s_m_per_h"]) ?? previous.vamMPerH

        // Active sector nested object (or legacy flat index)
        let activeSectorObj = segClock?["active_sector"] as? [String: Any]
        let hasActiveSectorKey = segClock?.keys.contains("active_sector") ?? false
        let activeSectorIndex: Int? = {
            if let activeSectorObj { return optInt(activeSectorObj["index"]) }
            if hasActiveSectorKey, segClock?["active_sector"] is NSNull { return nil }
            return optInt(segClock?["active_sector_index"]) ?? previous.activeSectorIndex
        }()
        let activeSectorTimerS: Double = {
            if let activeSectorObj { return optDouble(activeSectorObj["timer_seconds"]) ?? previous.activeSectorTimerS }
            if hasActiveSectorKey, segClock?["active_sector"] is NSNull { return 0 }
            return previous.activeSectorTimerS
        }()
        let activeSectorVam: Double = {
            if let activeSectorObj { return optDouble(activeSectorObj["vam_m_per_h"]) ?? previous.activeSectorVam }
            if hasActiveSectorKey, segClock?["active_sector"] is NSNull { return 0 }
            return previous.activeSectorVam
        }()
        let activeSectorAvgPowerW: Double? = {
            if let activeSectorObj { return optDouble(activeSectorObj["avg_power_watts"]) }
            if hasActiveSectorKey, segClock?["active_sector"] is NSNull { return nil }
            return previous.activeSectorAvgPowerW
        }()
        let activeSectorAvgHrBpm: Double? = {
            if let activeSectorObj { return optDouble(activeSectorObj["avg_heart_rate_bpm"]) }
            if hasActiveSectorKey, segClock?["active_sector"] is NSNull { return nil }
            return previous.activeSectorAvgHrBpm
        }()
        let activeSectorAvgCadenceRpm: Double? = {
            if let activeSectorObj { return optDouble(activeSectorObj["avg_cadence_rpm"]) }
            if hasActiveSectorKey, segClock?["active_sector"] is NSNull { return nil }
            return previous.activeSectorAvgCadenceRpm
        }()

        let cleanEffort: Bool = {
            if let b = optBool(segSession?["clean_effort"]) { return b }
            if let b = optBool(segClock?["clean_effort"]) { return b }
            if let b = optBool(obj["clean_effort"]) { return b }
            return previous.cleanEffort
        }()

        let stepDict = activity?["step"] as? [String: Any]
        let activeStepIndex = optInt(stepDict?["index"])
            ?? optInt(clock?["step_index"])
            ?? previous.activeStepIndex

        let globalMode = optString(activity?["global_mode"])
            ?? optString(obj["global_mode"])
            ?? previous.globalMode

        return ParsedTelemetryDelta(
            seq: seq,
            powerW: max(0, powerSnap.value),
            targetWatts: max(0, targetWatts),
            cadenceRpm: max(0, cadenceSnap.value),
            heartRateBpm: max(0, hrSnap.value),
            speedMps: max(0, speedMps),
            gradePct: gradePct,
            distanceM: max(0, distanceM),
            totalAscentM: max(0, totalAscentM),
            routeSMeters: max(0, routeSMeters),
            elapsedS: max(0, elapsedS),
            loadPoints: max(0, loadPoints),
            activityState: activityState,
            activeRouteId: activeRouteId,
            activeWorkoutId: activeWorkoutId,
            stepElapsedS: stepElapsedS,
            stepRemainingS: stepRemainingS,
            timelineS: max(0, timelineS),
            remainingS: remainingS,
            altitudeM: altitudeM,
            activeSectorIndex: activeSectorIndex,
            lapPhase: lapPhase,
            lapIndex: max(1, lapIndex),
            lapLabel: lapLabel,
            lapTimerS: max(0, lapTimerS),
            lapDistanceM: max(0, lapDistanceM),
            lapAscentM: max(0, lapAscentM),
            lapAvgPowerW: lapAvgPowerW,
            lapAvgHrBpm: lapAvgHrBpm,
            lapAvgSpeedKmh: lapAvgSpeedKmh,
            segmentTimerS: max(0, segmentTimerS),
            segmentCoveredM: max(0, segmentCoveredM),
            segmentRemainingM: segmentRemainingM,
            distanceToStartM: distanceToStartM,
            distanceToTurnaroundM: distanceToTurnaroundM,
            turnaroundProgress: turnaroundProgress,
            segmentAvgPowerW: segmentAvgPowerW,
            segmentAvgHrBpm: segmentAvgHrBpm,
            vamMPerH: max(0, vamMPerH),
            activeSectorTimerS: max(0, activeSectorTimerS),
            activeSectorVam: max(0, activeSectorVam),
            activeSectorAvgPowerW: activeSectorAvgPowerW,
            activeSectorAvgHrBpm: activeSectorAvgHrBpm,
            activeSectorAvgCadenceRpm: activeSectorAvgCadenceRpm,
            cleanEffort: cleanEffort,
            activeStepIndex: activeStepIndex,
            globalMode: globalMode,
            powerReceivedAgeS: powerSnap.ageS,
            cadenceReceivedAgeS: cadenceSnap.ageS,
            hrReceivedAgeS: hrSnap.ageS,
            powerIsFresh: powerSnap.isFresh,
            cadenceIsFresh: cadenceSnap.isFresh,
            hrIsFresh: hrSnap.isFresh
        )
    }

    private struct MetricParseResult {
        let value: Int
        let ageS: Double?
        let isFresh: Bool
    }

    private static func parseMetricSnapshot(
        telemetry: [String: Any]?,
        key: String,
        flatValue: Double?,
        previousValue: Int,
        previousAge: Double?,
        previousFresh: Bool,
        maxAgeSeconds: Double,
        requirePositiveForFresh: Bool = false
    ) -> MetricParseResult {
        if let raw = telemetry?[key] {
            if let dict = raw as? [String: Any] {
                let val = optDouble(dict["value"])
                let age = optDouble(dict["received_age_seconds"])
                let currentFlag = optBool(dict["current"])
                let withinAge = age.map { $0 <= maxAgeSeconds } ?? true
                let hasValidVal = val != nil && (!requirePositiveForFresh || (val ?? 0) > 0)
                let fresh: Bool
                if !hasValidVal {
                    fresh = false
                } else if let currentFlag {
                    fresh = currentFlag && withinAge
                } else {
                    fresh = withinAge
                }
                let rounded = val.map { Int($0.rounded()) } ?? 0
                return MetricParseResult(value: rounded, ageS: age, isFresh: fresh)
            }
            if let direct = optDouble(raw) {
                let fresh = !requirePositiveForFresh || direct > 0
                return MetricParseResult(value: Int(direct.rounded()), ageS: 0, isFresh: fresh)
            }
            // Explicit null in telemetry[key] -> disconnected / stale
            return MetricParseResult(value: 0, ageS: nil, isFresh: false)
        }
        if let flatValue {
            let fresh = !requirePositiveForFresh || flatValue > 0
            return MetricParseResult(value: Int(flatValue.rounded()), ageS: 0, isFresh: fresh)
        }
        return MetricParseResult(value: previousValue, ageS: previousAge, isFresh: previousFresh)
    }

    private static func extractMetricValue(_ telemetry: [String: Any]?, _ key: String) -> Double? {
        guard let raw = telemetry?[key] else { return nil }
        if let dict = raw as? [String: Any] {
            return optDouble(dict["value"])
        }
        return optDouble(raw)
    }

    private static func optDouble(_ raw: Any?) -> Double? {
        guard let raw, !(raw is NSNull) else { return nil }
        if let n = raw as? NSNumber {
            if CFGetTypeID(n) == CFBooleanGetTypeID() { return nil }
            let d = n.doubleValue
            return d.isFinite ? d : nil
        }
        if let s = raw as? String, let d = Double(s.trimmingCharacters(in: .whitespacesAndNewlines)), d.isFinite {
            return d
        }
        return nil
    }

    private static func optBool(_ raw: Any?) -> Bool? {
        guard let raw, !(raw is NSNull) else { return nil }
        if let b = raw as? Bool { return b }
        if let n = raw as? NSNumber, CFGetTypeID(n) == CFBooleanGetTypeID() {
            return n.boolValue
        }
        return nil
    }

    private static func optInt(_ raw: Any?) -> Int? {
        optDouble(raw).map { Int($0.rounded()) }
    }

    private static func optInt64(_ raw: Any?) -> Int64? {
        optDouble(raw).map { Int64($0.rounded()) }
    }

    private static func optString(_ raw: Any?) -> String? {
        guard let s = raw as? String else { return nil }
        let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
        return (t.isEmpty || t.caseInsensitiveCompare("null") == .orderedSame) ? nil : t
    }
}

// MARK: - Cockpit Shared Policies & Scales (Camera, ClimbPro 6-Tier, Split-Screen)

public struct CameraModeOption: Sendable, Equatable, Identifiable {
    public let id: String
    public let labelZh: String

    public init(id: String, labelZh: String) {
        self.id = id
        self.labelZh = labelZh
    }
}

/// Aligns 1:1 with Desktop `cameraModes.ts`: only Laoshan forward includes `"auto"`.
public enum CameraModeCatalog {
    public static let standardModes: [CameraModeOption] = [
        CameraModeOption(id: "chase", labelZh: "跟拍视角"),
        CameraModeOption(id: "cockpit", labelZh: "车把视角"),
        CameraModeOption(id: "scenic", labelZh: "远景视角")
    ]

    public static let laoshanForwardModes: [CameraModeOption] = [
        CameraModeOption(id: "auto", labelZh: "自动跟拍"),
        CameraModeOption(id: "chase", labelZh: "跟拍视角"),
        CameraModeOption(id: "cockpit", labelZh: "车把视角"),
        CameraModeOption(id: "scenic", labelZh: "远景视角")
    ]

    public static func modes(forWorldId worldId: String, segmentId: String? = nil) -> [CameraModeOption] {
        let w = worldId.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let seg = (segmentId ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let isLaoshan = SceneDefaults.usesForwardCamera(w)
        let isReverse = seg.contains("reverse") || seg.contains("rev") || seg.contains("back") || seg.contains("down")
        return (isLaoshan && !isReverse) ? laoshanForwardModes : standardModes
    }

    public static func label(forModeId id: String) -> String {
        switch id.lowercased() {
        case "auto": return "自动跟拍"
        case "cockpit": return "车把视角"
        case "scenic": return "远景视角"
        default: return "跟拍视角"
        }
    }
}

/// Unified 6-tier ClimbPro grade color hex scale across Desktop, Android, and iPadOS.
public enum ClimbProGradeScale {
    public static let hexes: [UInt32] = [
        0x38BDF8, // < 0%
        0x22C55E, // 0–3%
        0xEAB308, // 3–6%
        0xF97316, // 6–9%
        0xEF4444, // 9–12%
        0xC026D3  // >= 12%
    ]

    public static func bandIndex(forGradePercent grade: Double) -> Int {
        if grade < 0 { return 0 }
        if grade < 3 { return 1 }
        if grade < 6 { return 2 }
        if grade < 9 { return 3 }
        if grade < 12 { return 4 }
        return 5
    }

    public static func colorHex(forGradePercent grade: Double) -> UInt32 {
        hexes[bandIndex(forGradePercent: grade)]
    }
}

/// Unified 3-platform ride cockpit view modes (Diana 2026-12-23 Delta Spec v2):
/// Retires legacy 2D computer mode in favor of Standard (full 5-zone HUD) and Minimal (clean 3D focus).
public enum CockpitViewMode: String, Sendable, Equatable, CaseIterable {
    case standard
    case minimal

    public var labelZh: String {
        switch self {
        case .standard: return "标准视图"
        case .minimal: return "极简视图"
        }
    }
}

/// Responsive layout breakpoints for iPadOS Split View / Stage Manager and iPad mini vs 11"/13" iPad.
public enum SplitScreenCockpitPolicy {
    public static let autoDowngradeMinimalMaxWidthPt: Double = 500.0
    public static let autoDowngrade2dMaxWidthPt: Double = autoDowngradeMinimalMaxWidthPt
    public static let railDefaultExpandMinWidthPt: Double = 1080.0

    public static func shouldAutoDowngradeToMinimal(widthPt: Double) -> Bool {
        widthPt > 0 && widthPt < autoDowngradeMinimalMaxWidthPt
    }

    public static func shouldAutoDowngradeTo2d(widthPt: Double) -> Bool {
        shouldAutoDowngradeToMinimal(widthPt: widthPt)
    }

    public static func shouldDefaultExpandRail(widthPt: Double) -> Bool {
        widthPt >= railDefaultExpandMinWidthPt
    }

    public static func shouldDefaultExpandRail(widthPt: Double, heightPt: Double) -> Bool {
        widthPt >= railDefaultExpandMinWidthPt && heightPt >= 780.0
    }

    /// Maps raw FTMS status alerts (e.g. `FTMS_STOPPED_BY_USER ... 0x2ADA: 0x02`) to rider-friendly Chinese copy.
    public static func mapFriendlyCockpitAlert(_ rawMessage: String?) -> String? {
        guard let trimmed = rawMessage?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else {
            return nil
        }
        let upper = trimmed.uppercased()
        if upper.contains("FTMS_STOPPED_BY_USER") || upper.contains("0X2ADA") {
            return "骑行台已停止或暂停控阻，请恢复踩踏或点右侧紧急卸阻"
        }
        return trimmed
    }
}

// MARK: - Live Squad Ranking Entry & 3D Protocol Builder

public struct SquadLiveRankEntry: Sendable, Equatable, Identifiable {
    public let id: String
    public let displayName: String
    public let slot: Int
    public let isSelf: Bool
    public let isPacer: Bool
    public let powerWatts: Int
    public let wkg: Double
    public let speedMps: Double
    public let sMeters: Double
    public let gapMeters: Double
    public let colorHex: UInt32
    public let isOnline: Bool
    public let isStale: Bool
    public let isCompleted: Bool
    public let finishTimerSeconds: Double?
    public let isTurnaround: Bool
    public let rideKindLabel: String?
    public let gapSeconds: Double?

    public init(
        id: String,
        displayName: String,
        slot: Int,
        isSelf: Bool,
        isPacer: Bool,
        powerWatts: Int,
        wkg: Double,
        speedMps: Double,
        sMeters: Double,
        gapMeters: Double,
        colorHex: UInt32,
        isOnline: Bool = true,
        isStale: Bool = false,
        isCompleted: Bool = false,
        finishTimerSeconds: Double? = nil,
        isTurnaround: Bool = false,
        rideKindLabel: String? = nil,
        gapSeconds: Double? = nil
    ) {
        self.id = id
        self.displayName = displayName
        self.slot = slot
        self.isSelf = isSelf
        self.isPacer = isPacer
        self.powerWatts = powerWatts
        self.wkg = wkg
        self.speedMps = speedMps
        self.sMeters = sMeters
        self.gapMeters = gapMeters
        self.colorHex = colorHex
        self.isOnline = isOnline
        self.isStale = isStale
        self.isCompleted = isCompleted
        self.finishTimerSeconds = finishTimerSeconds
        self.isTurnaround = isTurnaround
        self.rideKindLabel = rideKindLabel
        self.gapSeconds = gapSeconds
    }
}

public enum CycleKit3dProtocolBuilder {
    public static func canonicalWorldId(for raw: String?) -> String {
        let norm = raw?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
        if let direct = SceneDefaults.canonicalWorldMap[norm] { return direct }
        if norm.hasPrefix("csp-synth-") || norm.hasPrefix("synthetic-") || norm == "short-climb" || norm == "hairpins" {
            return norm
        }
        let resolvedScene = SceneCatalogMetadata.resolveSceneId(norm)
        if let mapped = SceneDefaults.canonicalWorldMap[resolvedScene] { return mapped }
        if !resolvedScene.isEmpty && resolvedScene != "default-loop" {
            return resolvedScene
        }
        return SceneDefaults.fallback
    }

    public static func sanitizeAssetPath(_ rawPath: String) -> String? {
        let trimmed = rawPath.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        if trimmed.isEmpty { return "index.html" }
        guard !trimmed.contains(".."), !trimmed.contains("\\"), !trimmed.contains("\0") else {
            return nil
        }
        return trimmed
    }

    public static func resolveMimeType(forPath path: String) -> String {
        let ext = (path as NSString).pathExtension.lowercased()
        switch ext {
        case "html", "htm": return "text/html"
        case "js", "mjs": return "application/javascript"
        case "css": return "text/css"
        case "json": return "application/json"
        case "glb": return "model/gltf-binary"
        case "gltf": return "model/gltf+json"
        case "hdr": return "application/octet-stream"
        case "ktx2": return "image/ktx2"
        case "webp": return "image/webp"
        case "png": return "image/png"
        case "jpg", "jpeg": return "image/jpeg"
        case "svg": return "image/svg+xml"
        case "wasm": return "application/wasm"
        default: return "application/octet-stream"
        }
    }

    public static func cacheControlHeader(forAssetPath safeRelPath: String) -> String {
        let lower = safeRelPath.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if lower == "index.html" || lower.hasSuffix("/index.html") || lower.hasSuffix(".html") || lower.hasSuffix(".htm") {
            return "no-cache"
        }
        return "public, max-age=31536000, immutable"
    }

    public static func buildRiderAppearanceQuerySuffix(appearance: RiderAppearanceState) -> String {
        let fields: [(String, String)] = [
            ("raBody", appearance.bodyProfileId),
            ("raKit", appearance.kitId),
            ("raHelmet", appearance.helmetId),
            ("raShoe", appearance.shoeId),
            ("raLens", appearance.lensId),
            ("raSock", appearance.sockTone),
            ("raBike", appearance.bikeModelId)
        ]
        var suffix = ""
        for (key, value) in fields {
            let encoded = value.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? value
            suffix += "&\(key)=\(encoded)"
        }
        return suffix
    }

    // 赛段 ID 会进入直接调用的 JS 字符串，只接受内置目录的 ASCII 标识符。
    private static func viewportSegment(_ id: String?) -> String? {
        guard let id, !id.isEmpty, id.utf8.count <= 96, id.utf8.allSatisfy({
            (97...122).contains($0) || (48...57).contains($0) || $0 == 45
        }) else { return nil }
        return id
    }

    public static func buildPoseMessageJson(
        seq: Int64,
        speedMps: Double,
        powerW: Int,
        cadenceRpm: Int,
        gradePct: Double,
        distanceM: Double,
        routeSMeters: Double?,
        elapsedS: Double,
        tsMs: Int64,
        segmentId: String? = nil,
        turnaroundProgress: Double? = nil
    ) -> String {
        var obj: [String: Any] = [
            "type": "pose",
            "seq": seq,
            "speedMps": speedMps,
            "powerW": powerW,
            "cadenceRpm": cadenceRpm,
            "gradePct": gradePct,
            "distanceM": distanceM,
            "elapsedS": elapsedS,
            "tsMs": tsMs
        ]
        if let routeSMeters, routeSMeters.isFinite, routeSMeters > 0 || (routeSMeters == 0 && viewportSegment(segmentId) != nil) {
            obj["routeSMeters"] = routeSMeters
        }
        if let segment = viewportSegment(segmentId) {
            obj["segmentId"] = segment
            if let progress = turnaroundProgress, progress.isFinite {
                obj["turnaroundProgress"] = min(1, max(0, progress))
            }
        }
        return serializeJson(obj)
    }

    public static let tier1MaxPixels: Int = 960_000
    public static let tier2MaxPixels: Int = 1_650_000
    public static let tier3MaxPixels: Int = 2_400_000

    public static func maxPixels(forQualityTier tier: Int) -> Int {
        switch min(max(tier, 1), 3) {
        case 1: return tier1MaxPixels
        case 2: return tier2MaxPixels
        default: return tier3MaxPixels
        }
    }

    /// Maps `ProcessInfo.ThermalState` raw value (0=nominal, 1=fair, 2=serious, 3=critical)
    /// to dynamic 3D frame rate cap (`60` when cool/warm, `30` under thermal throttling).
    public static func thermalFpsCap(forThermalStateRaw rawValue: Int) -> Int {
        rawValue >= 2 ? 30 : 60
    }

    public static func buildFastPoseJsCall(
        seq: Int64,
        speedMps: Double,
        powerW: Int,
        cadenceRpm: Int,
        gradePct: Double,
        distanceM: Double,
        routeSMeters: Double?,
        elapsedS: Double,
        tsMs: Int64,
        segmentId: String? = nil,
        turnaroundProgress: Double? = nil
    ) -> String {
        let safeSpeed = speedMps.isFinite ? max(0, speedMps) : 0
        let safeGrade = gradePct.isFinite ? gradePct : 0
        let safeDist = distanceM.isFinite ? max(0, distanceM) : 0
        let safeRouteS: String = {
            if let r = routeSMeters, r.isFinite, r > 0 || (r == 0 && viewportSegment(segmentId) != nil) {
                return String(format: "%.3f", r)
            }
            return "null"
        }()
        let safeElapsed = elapsedS.isFinite ? max(0, elapsedS) : 0
        let safePower = max(0, powerW)
        let safeCad = max(0, cadenceRpm)
        var suffix = ""
        if let segment = viewportSegment(segmentId) {
            suffix = ",'\(segment)'"
            if let progress = turnaroundProgress, progress.isFinite {
                suffix += String(format: ",%.4f", min(1, max(0, progress)))
            }
        }
        return String(
            format: "window.__p3dPose && window.__p3dPose(%lld,%.4f,%d,%d,%.3f,%.3f,%@,%.3f,%lld%@);",
            seq,
            safeSpeed,
            safePower,
            safeCad,
            safeGrade,
            safeDist,
            safeRouteS,
            safeElapsed,
            tsMs,
            suffix
        )
    }

    public static func buildConfigMessageJson(
        worldId: String,
        qualityTier: Int,
        cameraMode: String,
        appearance: RiderAppearanceState,
        fpsCapOverride: Int? = nil,
        graphics: GraphicsPreferences? = nil,
        resolvedPlan: ResolvedMobileGraphicsPlan? = nil,
        appVersion: String? = nil,
        buildNumber: String? = nil,
        laoshanSummer: String? = nil,
        longjingSpring: String? = nil,
        sayramSeason: String? = nil,
        riderPack: RiderPackRuntimeBinding? = nil
    ) -> String {
        let clampedTier = min(max(resolvedPlan?.qualityTier ?? qualityTier, 1), 3)
        let dpr: Double = resolvedPlan?.dprCap ?? (clampedTier == 1 ? 1.0 : (clampedTier == 2 ? 1.25 : 1.42))
        let shadow: Int = resolvedPlan?.shadowMapCap ?? (clampedTier == 1 ? 0 : (clampedTier == 2 ? 1024 : 1536))
        let maxPix: Int = resolvedPlan?.maxPixels ?? maxPixels(forQualityTier: clampedTier)
        let resolvedFpsCap = max(15, min(120, fpsCapOverride ?? resolvedPlan?.effectiveFpsCap ?? 60))
        var obj: [String: Any] = [
            "type": "config",
            "worldId": canonicalWorldId(for: worldId),
            "qualityTier": clampedTier,
            "fpsCap": resolvedFpsCap,
            "dprCap": dpr,
            "maxPixels": maxPix,
            "shadowMapCap": shadow,
            "cameraMode": ["chase", "cockpit", "scenic", "auto"].contains(cameraMode) ? cameraMode : "chase",
            "platform": "ipados",
            "riderAppearance": [
                "bodyProfileId": appearance.bodyProfileId,
                "kitId": appearance.kitId,
                "helmetId": appearance.helmetId,
                "shoeId": appearance.shoeId,
                "lensId": appearance.lensId,
                "sockTone": appearance.sockTone,
                "bikeModelId": appearance.bikeModelId
            ]
        ]
        if let graphics {
            obj["preset"] = graphics.preset.rawValue
            obj["basePreset"] = resolvedPlan?.basePreset.rawValue ?? graphics.basePreset.rawValue
            obj["resolutionPreset"] = graphics.resolutionPreset.rawValue
            obj["dynamicResolution"] = resolvedPlan?.dynamicResolution ?? graphics.dynamicResolution
            obj["sceneDetail"] = resolvedPlan?.effectiveSceneDetail.rawValue ?? graphics.sceneDetail.rawValue
            obj["renderEngine"] = resolvedPlan?.requestedEngine.rawValue ?? graphics.renderEngine.rawValue
        }
        if let plan = resolvedPlan {
            obj["shadows"] = plan.effectiveEffects.shadows
            obj["windParticles"] = plan.effectiveEffects.windParticles
            obj["waterReflections"] = plan.effectiveEffects.waterReflections
            obj["msaa"] = plan.effectiveEffects.msaa
            obj["deviceMaxPixels"] = plan.maxPixels
            obj["restrictionReasons"] = plan.restrictionReasons
        }
        if let laoshanSummer, laoshanSummer == "sunny" || laoshanSummer == "shower" {
            obj["laoshanSummer"] = laoshanSummer
        }
        if let longjingSpring, longjingSpring == "clear" || longjingSpring == "after" {
            obj["longjingSpring"] = longjingSpring
        }
        if let sayramSeason, sayramSeason == "spring" || sayramSeason == "winter" {
            obj["sayramSeason"] = sayramSeason
        }
        if let appVersion, !appVersion.isEmpty { obj["appVersion"] = appVersion }
        if let buildNumber, !buildNumber.isEmpty { obj["buildNumber"] = buildNumber }
        if let riderPack, riderPack.isViewportAssemblySupported {
            obj["riderPack"] = riderPack.toWireDictionary()
        }
        return serializeJson(obj)
    }

    public static func buildFlushRenderSummaryJson() -> String {
        serializeJson(["type": "control", "action": "flushRenderSummary"])
    }

    public static func buildSetCameraJson(cameraMode: String) -> String {
        let valid = ["chase", "cockpit", "scenic", "auto"].contains(cameraMode) ? cameraMode : "chase"
        return serializeJson(["type": "control", "action": "setCamera", "cameraMode": valid])
    }

    public static func buildControlJson(action: String) -> String {
        serializeJson(["type": "control", "action": action])
    }

    public static func buildSquadPeersJson(
        selfSlot: Int?,
        active: Bool,
        peers: [SquadLiveRankEntry],
        localSegmentId: String?
    ) -> String {
        let activeSegmentId: String = localSegmentId ?? ""
        let peerArr: [[String: Any]] = peers.prefix(5).map { p in
            [
                "peerId": p.id,
                "userId": p.id,
                "displayName": p.displayName,
                "slot": p.slot,
                "online": p.isOnline,
                "stale": p.isStale,
                "ready": true,
                "trainerReady": true,
                "rideKind": "segment_sim",
                "activeSegmentId": activeSegmentId,
                "sMeters": p.sMeters,
                "speedMps": p.speedMps,
                "powerWatts": p.powerWatts,
                "wkg": p.wkg,
                "cadenceRpm": 85,
                "isCoasting": false,
                "phase": p.isTurnaround ? "turnaround" : "riding",
                "activityState": "running",
                "segmentElapsedSec": p.finishTimerSeconds ?? 0,
                "completed": p.isCompleted,
                "cleanEffort": true,
                "seq": 1,
                "lastStateAtMs": Int64(Date().timeIntervalSince1970 * 1000),
                "isSelf": p.isSelf,
                "isLocalPacer": p.isPacer,
                "color": String(format: "#%06X", p.colorHex)
            ]
        }
        let obj: [String: Any] = [
            "type": "squad_peers",
            "selfSlot": selfSlot as Any,
            "active": active,
            "localSegmentId": localSegmentId ?? NSNull(),
            "peers": peerArr
        ]
        return serializeJson(obj)
    }

    private static func serializeJson(_ obj: [String: Any]) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: obj, options: []),
              let str = String(data: data, encoding: .utf8) else {
            return "{}"
        }
        return str
    }
}

// MARK: - O(1) Incremental Ride Session Metrics Accumulator (1Hz Downsampled Settlement Arrays)

public struct StepAverageMetrics: Sendable, Equatable {
    public let avgPowerW: Int?
    public let avgHrBpm: Int?
    public let avgCadenceRpm: Int?

    public init(avgPowerW: Int?, avgHrBpm: Int?, avgCadenceRpm: Int?) {
        self.avgPowerW = avgPowerW
        self.avgHrBpm = avgHrBpm
        self.avgCadenceRpm = avgCadenceRpm
    }
}

/// Replaces 20Hz unbounded `@State` SwiftUI arrays with O(1) running sums/counts and
/// 1Hz downsampled sample buffers (<= 3,600 samples/hr instead of 72,000) for FIT settlement & SP.
public struct RideSessionAccumulator: Sendable, Equatable {
    public private(set) var peakPowerW: Int = 0
    public private(set) var peakCadenceRpm: Int = 0

    public private(set) var powerSum: Int64 = 0
    public private(set) var powerCount: Int = 0
    public private(set) var hrSum: Int64 = 0
    public private(set) var hrCount: Int = 0
    public private(set) var cadenceSum: Int64 = 0
    public private(set) var cadenceCount: Int = 0

    public private(set) var powerSamples1Hz: [Int] = []
    public private(set) var hrSamples1Hz: [Int] = []
    public private(set) var cadenceSamples1Hz: [Int] = []

    private var activeStepPowerSum: Int64 = 0
    private var activeStepPowerCount: Int = 0
    private var activeStepHrSum: Int64 = 0
    private var activeStepHrCount: Int = 0
    private var activeStepCadenceSum: Int64 = 0
    private var activeStepCadenceCount: Int = 0

    private var lastSampledSecondBucket: Int? = nil

    public init() {}

    public var averagePowerWatts: Double? {
        guard powerCount > 0 else { return nil }
        return Double(powerSum) / Double(powerCount)
    }

    public var averageHeartRateBpm: Double? {
        guard hrCount > 0 else { return nil }
        return Double(hrSum) / Double(hrCount)
    }

    public var averageCadenceRpm: Double? {
        guard cadenceCount > 0 else { return nil }
        return Double(cadenceSum) / Double(cadenceCount)
    }

    /// Records a telemetry tick (safe to call at 20Hz).
    /// Peak values update immediately; running sums & settlement arrays downsample cleanly to 1Hz by `secondBucket`.
    public mutating func ingest(
        secondBucket: Int,
        livePowerW: Int?,
        liveHeartRateBpm: Int?,
        liveCadenceRpm: Int?
    ) {
        if let p = livePowerW, p > peakPowerW {
            peakPowerW = p
        }
        if let cad = liveCadenceRpm, cad > peakCadenceRpm {
            peakCadenceRpm = cad
        }

        guard lastSampledSecondBucket != secondBucket else { return }
        lastSampledSecondBucket = secondBucket

        if let p = livePowerW, p > 0 {
            powerSum += Int64(p)
            powerCount += 1
            activeStepPowerSum += Int64(p)
            activeStepPowerCount += 1
            powerSamples1Hz.append(p)
        }
        if let hr = liveHeartRateBpm, hr > 0 {
            hrSum += Int64(hr)
            hrCount += 1
            activeStepHrSum += Int64(hr)
            activeStepHrCount += 1
            hrSamples1Hz.append(hr)
        }
        if let cad = liveCadenceRpm, cad > 0 {
            cadenceSum += Int64(cad)
            cadenceCount += 1
            activeStepCadenceSum += Int64(cad)
            activeStepCadenceCount += 1
            cadenceSamples1Hz.append(cad)
        }
    }

    /// Snapshots the active step's O(1) averages and resets per-step counters for the next step.
    public mutating func finalizeActiveStepAverages() -> StepAverageMetrics {
        let avgP = activeStepPowerCount > 0
            ? Int((Double(activeStepPowerSum) / Double(activeStepPowerCount)).rounded())
            : nil
        let avgH = activeStepHrCount > 0
            ? Int((Double(activeStepHrSum) / Double(activeStepHrCount)).rounded())
            : nil
        let avgC = activeStepCadenceCount > 0
            ? Int((Double(activeStepCadenceSum) / Double(activeStepCadenceCount)).rounded())
            : nil
        resetActiveStepCounters()
        return StepAverageMetrics(avgPowerW: avgP, avgHrBpm: avgH, avgCadenceRpm: avgC)
    }

    public mutating func resetActiveStepCounters() {
        activeStepPowerSum = 0
        activeStepPowerCount = 0
        activeStepHrSum = 0
        activeStepHrCount = 0
        activeStepCadenceSum = 0
        activeStepCadenceCount = 0
    }
}

// MARK: - Ride Result Settlement & Pending FIT Upload Models

public enum FitUploadStatus: String, Sendable, Equatable, Codable {
    case pendingLocal
    case uploading
    case uploaded
    case failed
}

/// Completed climb effort breakdown entry for D6 segment multi-effort settlement card.
public struct SegmentCompletedEffortSummary: Sendable, Equatable, Codable, Identifiable {
    public let id: String
    public let effortIndex: Int
    public let segmentName: String
    public let timerSeconds: Double
    public let avgPowerWatts: Int?
    public let avgHeartRateBpm: Int?
    public let avgCadenceRpm: Int?
    public let vamMPerH: Double
    public let cleanEffort: Bool

    public init(
        id: String? = nil,
        effortIndex: Int,
        segmentName: String,
        timerSeconds: Double,
        avgPowerWatts: Int? = nil,
        avgHeartRateBpm: Int? = nil,
        avgCadenceRpm: Int? = nil,
        vamMPerH: Double = 0,
        cleanEffort: Bool = true
    ) {
        self.id = id ?? "effort-\(effortIndex)-\(segmentName)"
        self.effortIndex = effortIndex
        self.segmentName = segmentName
        self.timerSeconds = max(0, timerSeconds)
        self.avgPowerWatts = avgPowerWatts
        self.avgHeartRateBpm = avgHeartRateBpm
        self.avgCadenceRpm = avgCadenceRpm
        self.vamMPerH = max(0, vamMPerH)
        self.cleanEffort = cleanEffort
    }
}

public struct RideResultSummary: Sendable, Equatable, Codable, Identifiable {
    public let id: String
    public let activityId: String
    public let title: String
    public let sceneId: String
    public let isSegmentRide: Bool
    public let segmentCompleted: Bool
    public let medalUnlocked: Bool
    public let durationSeconds: Int
    public let distanceMeters: Double
    public let totalAscentMeters: Double
    public let avgPowerWatts: Int
    public let normalizedPowerWatts: Int
    public let peakPowerWatts: Int
    public let estimatedLoad: Int
    public let avgHeartRateBpm: Int
    public let fitFilePath: String
    public let fitByteSize: Int
    public let endedAtIso: String
    public let trainerSafelyReleased: Bool
    public let avgCadenceRpm: Int
    public let peakCadenceRpm: Int
    public let completedEfforts: [SegmentCompletedEffortSummary]
    public let cleanEffort: Bool

    public init(
        id: String,
        activityId: String,
        title: String,
        sceneId: String,
        isSegmentRide: Bool,
        segmentCompleted: Bool,
        medalUnlocked: Bool,
        durationSeconds: Int,
        distanceMeters: Double,
        totalAscentMeters: Double,
        avgPowerWatts: Int,
        normalizedPowerWatts: Int,
        peakPowerWatts: Int,
        estimatedLoad: Int,
        avgHeartRateBpm: Int,
        fitFilePath: String,
        fitByteSize: Int,
        endedAtIso: String,
        trainerSafelyReleased: Bool,
        avgCadenceRpm: Int = 0,
        peakCadenceRpm: Int = 0,
        completedEfforts: [SegmentCompletedEffortSummary] = [],
        cleanEffort: Bool = true
    ) {
        self.id = id
        self.activityId = activityId
        self.title = title
        self.sceneId = sceneId
        self.isSegmentRide = isSegmentRide
        self.segmentCompleted = segmentCompleted
        self.medalUnlocked = medalUnlocked
        self.durationSeconds = durationSeconds
        self.distanceMeters = distanceMeters
        self.totalAscentMeters = totalAscentMeters
        self.avgPowerWatts = avgPowerWatts
        self.normalizedPowerWatts = normalizedPowerWatts
        self.peakPowerWatts = peakPowerWatts
        self.estimatedLoad = estimatedLoad
        self.avgHeartRateBpm = avgHeartRateBpm
        self.fitFilePath = fitFilePath
        self.fitByteSize = fitByteSize
        self.endedAtIso = endedAtIso
        self.trainerSafelyReleased = trainerSafelyReleased
        self.avgCadenceRpm = avgCadenceRpm
        self.peakCadenceRpm = peakCadenceRpm
        self.completedEfforts = completedEfforts
        self.cleanEffort = cleanEffort
    }

    private enum CodingKeys: String, CodingKey {
        case id, activityId, title, sceneId, isSegmentRide, segmentCompleted, medalUnlocked
        case durationSeconds, distanceMeters, totalAscentMeters
        case avgPowerWatts, normalizedPowerWatts, peakPowerWatts, estimatedLoad, avgHeartRateBpm
        case fitFilePath, fitByteSize, endedAtIso, trainerSafelyReleased
        case avgCadenceRpm, peakCadenceRpm, completedEfforts, cleanEffort
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        activityId = try c.decode(String.self, forKey: .activityId)
        title = try c.decode(String.self, forKey: .title)
        sceneId = try c.decode(String.self, forKey: .sceneId)
        isSegmentRide = try c.decode(Bool.self, forKey: .isSegmentRide)
        segmentCompleted = try c.decode(Bool.self, forKey: .segmentCompleted)
        medalUnlocked = try c.decode(Bool.self, forKey: .medalUnlocked)
        durationSeconds = try c.decode(Int.self, forKey: .durationSeconds)
        distanceMeters = try c.decode(Double.self, forKey: .distanceMeters)
        totalAscentMeters = try c.decode(Double.self, forKey: .totalAscentMeters)
        avgPowerWatts = try c.decode(Int.self, forKey: .avgPowerWatts)
        normalizedPowerWatts = try c.decode(Int.self, forKey: .normalizedPowerWatts)
        peakPowerWatts = try c.decode(Int.self, forKey: .peakPowerWatts)
        estimatedLoad = try c.decode(Int.self, forKey: .estimatedLoad)
        avgHeartRateBpm = try c.decode(Int.self, forKey: .avgHeartRateBpm)
        fitFilePath = try c.decode(String.self, forKey: .fitFilePath)
        fitByteSize = try c.decode(Int.self, forKey: .fitByteSize)
        endedAtIso = try c.decode(String.self, forKey: .endedAtIso)
        trainerSafelyReleased = try c.decode(Bool.self, forKey: .trainerSafelyReleased)
        avgCadenceRpm = try c.decodeIfPresent(Int.self, forKey: .avgCadenceRpm) ?? 0
        peakCadenceRpm = try c.decodeIfPresent(Int.self, forKey: .peakCadenceRpm) ?? 0
        completedEfforts = try c.decodeIfPresent([SegmentCompletedEffortSummary].self, forKey: .completedEfforts) ?? []
        cleanEffort = try c.decodeIfPresent(Bool.self, forKey: .cleanEffort) ?? true
    }
}

public struct PendingFitUploadItem: Sendable, Equatable, Codable, Identifiable {
    public let id: String
    public let activityId: String
    public let title: String
    public let fitFilePath: String
    public let fitByteSize: Int
    public let endedAtIso: String
    public var status: FitUploadStatus
    public var statusMessage: String?
    public var cloudActivityId: String?
    public var uploadOwner: String?

    public init(
        id: String,
        activityId: String,
        title: String,
        fitFilePath: String,
        fitByteSize: Int,
        endedAtIso: String,
        status: FitUploadStatus = .pendingLocal,
        statusMessage: String? = nil,
        cloudActivityId: String? = nil
    ) {
        self.id = id
        self.activityId = activityId
        self.title = title
        self.fitFilePath = fitFilePath
        self.fitByteSize = fitByteSize
        self.endedAtIso = endedAtIso
        self.status = status
        self.statusMessage = statusMessage
        self.cloudActivityId = cloudActivityId
    }

    private enum CodingKeys: String, CodingKey {
        case id, activityId, title, fitFilePath, fitByteSize, endedAtIso, status, statusMessage, cloudActivityId, uploadOwner
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        activityId = try c.decode(String.self, forKey: .activityId)
        title = try c.decode(String.self, forKey: .title)
        fitFilePath = try c.decode(String.self, forKey: .fitFilePath)
        fitByteSize = try c.decode(Int.self, forKey: .fitByteSize)
        endedAtIso = try c.decode(String.self, forKey: .endedAtIso)
        status = try c.decode(FitUploadStatus.self, forKey: .status)
        statusMessage = try c.decodeIfPresent(String.self, forKey: .statusMessage)
        cloudActivityId = try c.decodeIfPresent(String.self, forKey: .cloudActivityId)
        uploadOwner = try c.decodeIfPresent(String.self, forKey: .uploadOwner)
    }
}

/// Pure FIT upload wire contract aligned with `services/tcb-run-core/src/http/fit-upload-body.ts`,
/// Desktop `fitUploadService.ts`, and Android `ExplicitFitUploadQueue.kt`.
public enum PendingFitUploadContract {
    public static let uploadPath = "/platform/api/v1/main/activity-fit-uploads"
    public static let uploadSourceValue = CycleKitAuthConstants.uploadSource
    public static let wireFitFilename = "activity.fit"
    public static let maxTitleLength = 120

    private static let uuidRegex = try! NSRegularExpression(
        pattern: #"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"#
    )
    private static let cloudActivityIdRegex = try! NSRegularExpression(
        pattern: #"^[1-9][0-9]{0,19}$"#
    )

    public static func intervalsPushPath(cloudActivityId: String) -> String {
        "/platform/api/v1/main/activities/\(cloudActivityId)/push/intervals"
    }

    public static func isValidUuid(_ value: String?) -> Bool {
        guard let raw = value?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else {
            return false
        }
        let range = NSRange(raw.startIndex..<raw.endIndex, in: raw)
        guard let match = uuidRegex.firstMatch(in: raw, options: [], range: range) else { return false }
        return match.range.location == 0 && match.range.length == range.length
    }

    public static func isValidCloudActivityId(_ value: String?) -> Bool {
        guard let raw = value?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else {
            return false
        }
        let range = NSRange(raw.startIndex..<raw.endIndex, in: raw)
        guard let match = cloudActivityIdRegex.firstMatch(in: raw, options: [], range: range) else { return false }
        return match.range.location == 0 && match.range.length == range.length
    }

    public static func sanitizeUploadTitle(_ raw: String?) -> String? {
        guard let raw else { return nil }
        let scalars = raw.unicodeScalars.map { scalar -> Character in
            if scalar.value <= 0x1F || scalar.value == 0x7F {
                return " "
            }
            return Character(scalar)
        }
        let cleaned = String(scalars)
            .split(whereSeparator: \.isWhitespace)
            .joined(separator: " ")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleaned.isEmpty else { return nil }
        return String(cleaned.prefix(maxTitleLength))
    }

    /// Parses positive int64 `activityId` from `POST /platform/api/v1/main/activity-fit-uploads` JSON response
    /// (supports top-level `{ activityId }` and wrapped `{ ok: true, data: { activityId } }` shapes).
    public static func parseCloudActivityId(from responseData: Data) -> String? {
        guard !responseData.isEmpty,
              let root = (try? JSONSerialization.jsonObject(with: responseData)) as? [String: Any] else {
            return nil
        }
        let candidates: [Any?] = [
            root["activityId"],
            (root["data"] as? [String: Any])?["activityId"]
        ]
        for raw in candidates {
            if let str = raw as? String {
                let trimmed = str.trimmingCharacters(in: .whitespacesAndNewlines)
                if isValidCloudActivityId(trimmed) {
                    return trimmed
                }
            } else if let num = raw as? NSNumber, CFGetTypeID(num) != CFBooleanGetTypeID() {
                let val = num.int64Value
                if val > 0 && Double(val) == num.doubleValue {
                    let str = String(val)
                    if isValidCloudActivityId(str) {
                        return str
                    }
                }
            }
        }
        return nil
    }

    /// Builds a strict whitelisted multipart/form-data payload (`file`, `uploadSource`, optional `title`,
    /// optional UUID `clientActivityId`, and optional zero-PII normalized `ui_skin_id` / `cockpit_hud_id`).
    /// Never emits non-whitelisted fields such as `syncToIntervalsIcu`.
    public static func buildMultipartBody(
        boundary: String,
        fitData: Data,
        title: String?,
        clientActivityId: String?,
        packSelection: PackTelemetryAnalytics.SelectionPayload? = nil
    ) -> Data {
        var body = Data()

        func appendTextField(name: String, value: String) {
            body.append(Data("--\(boundary)\r\n".utf8))
            body.append(Data("Content-Disposition: form-data; name=\"\(name)\"\r\n\r\n".utf8))
            body.append(Data("\(value)\r\n".utf8))
        }

        appendTextField(name: "uploadSource", value: uploadSourceValue)
        if let rawId = clientActivityId?.trimmingCharacters(in: .whitespacesAndNewlines),
           isValidUuid(rawId) {
            appendTextField(name: "clientActivityId", value: rawId.lowercased())
        }
        if let cleanTitle = sanitizeUploadTitle(title) {
            appendTextField(name: "title", value: cleanTitle)
        }
        if let packSelection {
            let safeSkin = PackTelemetryAnalytics.normalizeUiSkinId(packSelection.uiSkinId)
            let safeHud = PackTelemetryAnalytics.normalizeCockpitHudId(packSelection.cockpitHudId)
            appendTextField(name: "ui_skin_id", value: safeSkin)
            appendTextField(name: "cockpit_hud_id", value: safeHud)
        }

        body.append(Data("--\(boundary)\r\n".utf8))
        body.append(Data("Content-Disposition: form-data; name=\"file\"; filename=\"\(wireFitFilename)\"\r\n".utf8))
        body.append(Data("Content-Type: application/octet-stream\r\n\r\n".utf8))
        body.append(fitData)
        body.append(Data("\r\n--\(boundary)--\r\n".utf8))
        return body
    }
}

public struct ExtractedFitReceipt: Sendable, Equatable {
    public let activityId: String
    public let fitFilePath: String
    public let durationSec: Int
    public let distanceM: Double
    public let ascentM: Double
    public let avgPowerW: Int
    public let peakPowerW: Int
    public let normalizedPowerW: Int
    public let load: Int
    public let avgHr: Int
    public let avgCadenceRpm: Int
    public let peakCadenceRpm: Int
    public let completedEfforts: [SegmentCompletedEffortSummary]
    public let cleanEffort: Bool

    public init(
        activityId: String,
        fitFilePath: String,
        durationSec: Int,
        distanceM: Double,
        ascentM: Double,
        avgPowerW: Int,
        peakPowerW: Int,
        normalizedPowerW: Int,
        load: Int,
        avgHr: Int,
        avgCadenceRpm: Int,
        peakCadenceRpm: Int,
        completedEfforts: [SegmentCompletedEffortSummary],
        cleanEffort: Bool
    ) {
        self.activityId = activityId
        self.fitFilePath = fitFilePath
        self.durationSec = durationSec
        self.distanceM = distanceM
        self.ascentM = ascentM
        self.avgPowerW = avgPowerW
        self.peakPowerW = peakPowerW
        self.normalizedPowerW = normalizedPowerW
        self.load = load
        self.avgHr = avgHr
        self.avgCadenceRpm = avgCadenceRpm
        self.peakCadenceRpm = peakCadenceRpm
        self.completedEfforts = completedEfforts
        self.cleanEffort = cleanEffort
    }
}

public enum RideWorkoutSourceKind: String, Sendable, Equatable {
    case bundled
    case officialCache = "official_cache"
    case plannedInline = "planned_inline"
    case bundledSegment = "bundled_segment"
    case freeRide = "free_ride"
    case unresolved
}

public struct RideStartResolution: Sendable, Equatable {
    public let ok: Bool
    public let launchKind: String
    public let source: RideWorkoutSourceKind
    public let controlMode: String
    public let createParamsJson: String?
    public let errorCode: String?
    public let errorDetail: String?

    public init(
        ok: Bool,
        launchKind: String,
        source: RideWorkoutSourceKind,
        controlMode: String,
        createParamsJson: String? = nil,
        errorCode: String? = nil,
        errorDetail: String? = nil
    ) {
        self.ok = ok
        self.launchKind = launchKind
        self.source = source
        self.controlMode = controlMode
        self.createParamsJson = createParamsJson
        self.errorCode = errorCode
        self.errorDetail = errorDetail
    }
}

public struct RideStartOutcome: Sendable, Equatable {
    public let ok: Bool
    public let launchKind: String
    public let source: RideWorkoutSourceKind
    public let controlMode: String
    public let stage: String
    public let errorCode: String?
    public let errorDetail: String?
    public let rolledBack: Bool
    public let userFacingMessageZh: String?

    public init(
        ok: Bool,
        launchKind: String,
        source: RideWorkoutSourceKind,
        controlMode: String,
        stage: String,
        errorCode: String? = nil,
        errorDetail: String? = nil,
        rolledBack: Bool = false,
        userFacingMessageZh: String? = nil
    ) {
        self.ok = ok
        self.launchKind = launchKind
        self.source = source
        self.controlMode = controlMode
        self.stage = stage
        self.errorCode = errorCode
        self.errorDetail = errorDetail
        self.rolledBack = rolledBack
        self.userFacingMessageZh = userFacingMessageZh
    }
}

public enum RideEngineLaunchState: Sendable, Equatable {
    case idle
    case starting
    case running
    case failed(code: String, messageZh: String)

    public var isRunning: Bool {
        if case .running = self { return true }
        return false
    }

    public var isStarting: Bool {
        if case .starting = self { return true }
        return false
    }

    public var isFailed: Bool {
        if case .failed = self { return true }
        return false
    }

    public var failureMessageZh: String? {
        if case .failed(_, let msg) = self { return msg }
        return nil
    }
}

public enum TrainerReleaseOutcomeKind: String, Sendable, Equatable {
    case confirmed
    case shallowStop = "shallow_stop"
    case unconfirmed
    case skippedNoActivity = "skipped_no_activity"
}

public struct TrainerCapabilityState: Sendable, Equatable {
    public let deviceId: String
    public let connectionEpoch: UInt64
    public let connectionGeneration: UInt64?
    public let protocolName: String
    public let ergSupported: Bool?
    public let simSupported: Bool?
    public let manualSupported: Bool?
    public let powerMinWatts: Int?
    public let powerMaxWatts: Int?
    public let powerIncrementWatts: Int?
    public let brand: String

    public init(
        deviceId: String,
        connectionEpoch: UInt64,
        connectionGeneration: UInt64? = nil,
        protocolName: String = "ftms",
        ergSupported: Bool? = nil,
        simSupported: Bool? = nil,
        manualSupported: Bool? = nil,
        powerMinWatts: Int? = nil,
        powerMaxWatts: Int? = nil,
        powerIncrementWatts: Int? = nil,
        brand: String = "Standard"
    ) {
        self.deviceId = deviceId
        self.connectionEpoch = connectionEpoch
        self.connectionGeneration = connectionGeneration
        self.protocolName = protocolName
        self.ergSupported = ergSupported
        self.simSupported = simSupported
        self.manualSupported = manualSupported
        self.powerMinWatts = powerMinWatts
        self.powerMaxWatts = powerMaxWatts
        self.powerIncrementWatts = powerIncrementWatts
        self.brand = brand
    }
}

public struct BleTrainerHandshakeOutcome: Sendable, Equatable {
    public let ok: Bool
    public let deviceId: String
    public let connectionEpoch: UInt64
    public let connectionGeneration: UInt64?
    public let protocolName: String
    public let supportsErg: Bool?
    public let supportsSim: Bool?
    public let supportsManual: Bool?
    public let powerMinWatts: Int?
    public let powerMaxWatts: Int?
    public let powerIncrementWatts: Int?
    public let brand: String
    public let errorCode: String?
    public let errorDetail: String?

    public init(
        ok: Bool,
        deviceId: String,
        connectionEpoch: UInt64 = 0,
        connectionGeneration: UInt64? = nil,
        protocolName: String = "unknown",
        supportsErg: Bool? = nil,
        supportsSim: Bool? = nil,
        supportsManual: Bool? = nil,
        powerMinWatts: Int? = nil,
        powerMaxWatts: Int? = nil,
        powerIncrementWatts: Int? = nil,
        brand: String = "Standard",
        errorCode: String? = nil,
        errorDetail: String? = nil
    ) {
        self.ok = ok
        self.deviceId = deviceId
        self.connectionEpoch = connectionEpoch
        self.connectionGeneration = connectionGeneration
        self.protocolName = protocolName
        self.supportsErg = supportsErg
        self.supportsSim = supportsSim
        self.supportsManual = supportsManual
        self.powerMinWatts = powerMinWatts
        self.powerMaxWatts = powerMaxWatts
        self.powerIncrementWatts = powerIncrementWatts
        self.brand = brand
        self.errorCode = errorCode
        self.errorDetail = errorDetail
    }

    public var capabilityState: TrainerCapabilityState? {
        guard ok else { return nil }
        return TrainerCapabilityState(
            deviceId: deviceId,
            connectionEpoch: connectionEpoch,
            connectionGeneration: connectionGeneration,
            protocolName: protocolName,
            ergSupported: supportsErg,
            simSupported: supportsSim,
            manualSupported: supportsManual,
            powerMinWatts: powerMinWatts,
            powerMaxWatts: powerMaxWatts,
            powerIncrementWatts: powerIncrementWatts,
            brand: brand
        )
    }

    public var diagnosticDetail: String {
        if ok {
            let ergLabel = supportsErg.map { $0 ? "1" : "0" } ?? "unknown"
            let simLabel = supportsSim.map { $0 ? "1" : "0" } ?? "unknown"
            let rangePart: String
            if let lo = powerMinWatts, let hi = powerMaxWatts, let inc = powerIncrementWatts {
                rangePart = " range=\(lo)..\(hi)/\(inc)"
            } else {
                rangePart = ""
            }
            return "ok=1 proto=\(protocolName) erg=\(ergLabel) sim=\(simLabel)\(rangePart) brand=\(brand)"
        }
        let code = (errorCode?.isEmpty == false) ? errorCode! : "HANDSHAKE_FAILED"
        return "ok=0 proto=\(protocolName) err=\(code)"
    }
}

/// Assembles Rust `CycleKitCoreEngine` activity commands & extracts sealed `.fit` settlement payloads.
public enum RideSessionCommandBuilder {
    private static let requiredEngineMetricKeys: Set<String> = [
        "durationSeconds", "stepCount", "trainingLoad", "intensityFactor"
    ]

    public static func buildWorkoutCreateParamsJson(
        ownerScope: String,
        workoutJsonObject: [String: Any],
        workoutId: String,
        ftpWatts: Int,
        intensityPercent: Int,
        globalControlMode: String,
        riderWeightKg: Double
    ) -> String {
        let safeMode = globalControlMode.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "free_ride"
            ? "free_ride"
            : "erg"
        let resolvedWorkoutId = (workoutJsonObject["id"] as? String)?
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .nonEmpty ?? workoutId.trimmingCharacters(in: .whitespacesAndNewlines)
        let params: [String: Any] = [
            "owner_scope": ownerScope,
            "workout": workoutJsonObject,
            "setup": [
                "workout_id": resolvedWorkoutId,
                "baseline_ftp_watts": LaunchPreparationMath.clampFtpWatts(ftpWatts),
                "intensity_percent": LaunchPreparationMath.clampIntensityPercent(intensityPercent),
                "global_control_mode": safeMode,
                "rider_weight_kg": min(max(riderWeightKg, 35.0), 150.0),
                "virtual_route_id": "alpine-lakeside"
            ]
        ]
        return serialize(params)
    }

    /// 3-state lookup result for `official-workouts.json` / bundled catalog files (P1-B):
    /// strictly distinguishes "entry not present" from "entry present but corrupt/invalid" so a corrupt
    /// cloud/bundled override NEVER falls back to a same-ID alternative or lossy display model.
    public enum CatalogAssetLookupResult {
        case notFound
        case valid([String: Any])
        case corrupt(reason: String)
    }

    /// Searches cloud-cached `Application Support/cyclekit-data/catalog/official-workouts.json`
    /// returning a strict 3-state result (`.notFound` | `.valid` | `.corrupt`).
    public static func lookupWorkoutInOfficialCache(
        workoutId: String,
        cacheData: Data?
    ) -> CatalogAssetLookupResult {
        let targetId = workoutId.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !targetId.isEmpty,
              let cacheData,
              !cacheData.isEmpty,
              let parsed = try? JSONSerialization.jsonObject(with: cacheData) else {
            return .notFound
        }

        if let rootObj = parsed as? [String: Any] {
            if let entries = rootObj["entries"] as? [[String: Any]] {
                for entry in entries {
                    let itemObj = entry["item"] as? [String: Any]
                    let payloadObj = WorkoutWire.verified(entry["canonicalPayload"] as? String ?? "",
                                                          hash: itemObj?["contentHash"] as? String ?? "")
                    let candidateId = (payloadObj?["id"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty
                        ?? (payloadObj?["workoutId"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty
                        ?? (itemObj?["workoutId"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty
                        ?? (itemObj?["id"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty
                    if candidateId == targetId {
                        guard let payloadObj,
                              let normalized = normalizeCatalogWorkoutObjectForEngine(
                                  payloadObj,
                                  fallbackId: targetId,
                                  fallbackTitle: (itemObj?["name"] as? String) ?? (itemObj?["title"] as? String)
                              ) else {
                            return .corrupt(reason: "云端官方课程数据校验未通过（\(targetId)），骑行台控阻未开启")
                        }
                        return .valid(normalized)
                    }
                }
            }

        }
        return .notFound
    }

    /// Searches cloud-cached `Application Support/cyclekit-data/catalog/official-workouts.json`
    /// matching Android `RideSessionCommandAssembler.kt:264-295`.
    public static func findWorkoutJsonInOfficialCache(
        workoutId: String,
        cacheData: Data?
    ) -> [String: Any]? {
        if case .valid(let obj) = lookupWorkoutInOfficialCache(workoutId: workoutId, cacheData: cacheData) {
            return obj
        }
        return nil
    }

    /// Serializes any in-memory `CatalogWorkout` (including cloud planned workouts `planned:*` and custom plans)
    /// into a strict `schemaVersion: 1` JSON object accepted by Rust `CycleKitCoreEngine::workout_from_catalog_dict`
    /// (`native/cyclekit-core/src/domain.rs:1201-1370`), faithfully preserving both `STEADY` and `RAMP` step targets.
    ///
    /// Strict safety invariants (P0 / P0-1 / P1-3 / P1-4):
    /// - Rejects `.displayPlaceholderOnly` workouts and any workout carrying `executionValidationError`.
    /// - Rejects empty steps or `steps.count > 128`.
    /// - Rejects any step with `durationSeconds <= 0` or `> 43_200`, or cumulative duration overflow.
    /// - Rejects half-RAMPs, invalid `modePreset`, or non-positive ERG targets (NEVER rewrites 0W ERG to `FREE_RIDE`).
    /// - When a step preserves absolute `W` (`targetPowerWatts` / `rampStartWatts` / `rampEndWatts`), converts
    ///   using `launchFtpWatts` so editing FTP in `LaunchPreparationSheet` preserves the exact watt target!
    /// - Validates `intensityFactor` (finite `0.0...5.0`) and `loadPoints` (`0...100_000`) without unsafe `Double -> Int` traps,
    ///   and preserves valid `0` load / `0.0` IF verbatim.
    public static func buildInlineCatalogWorkoutObject(
        from workout: CatalogWorkout,
        launchFtpWatts: Int? = nil
    ) -> [String: Any]? {
        guard workout.executionSource != .displayPlaceholderOnly,
              workout.executionValidationError == nil else {
            return nil
        }
        let resolvedId = workout.id.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !resolvedId.isEmpty,
              !workout.steps.isEmpty,
              workout.steps.count <= 128 else {
            return nil
        }
        guard workout.intensityFactor.isFinite,
              workout.intensityFactor >= 0.0,
              workout.intensityFactor <= 5.0,
              workout.loadPoints >= 0,
              workout.loadPoints <= 100_000 else {
            return nil
        }
        let resolvedName = workout.title.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty ?? resolvedId
        let effectiveLaunchFtp = Double(LaunchPreparationMath.clampFtpWatts(launchFtpWatts ?? 250))

        let maxTotalDurationSeconds = 86_400 * 7
        var builtSteps: [[String: Any]] = []
        builtSteps.reserveCapacity(workout.steps.count)
        var totalDuration = 0

        for (index, step) in workout.steps.enumerated() {
            let durationSec = step.durationSeconds
            guard durationSec > 0, durationSec <= 43_200 else { return nil }
            let (nextTotal, overflow) = totalDuration.addingReportingOverflow(durationSec)
            guard !overflow, nextTotal <= maxTotalDurationSeconds else { return nil }
            totalDuration = nextTotal

            let stepId = step.id.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty ?? "\(resolvedId)-step-\(index + 1)"
            let stepName = step.name.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty ?? "阶段 \(index + 1)"
            let phase = step.phase.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty ?? "WORK"

            let normMode = step.modePreset?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
            guard normMode.isEmpty || normMode == "erg" || normMode == "free_ride" else {
                return nil
            }
            let explicitFreeRide = (normMode == "free_ride")
            let explicitErg = (normMode == "erg")

            let hasRampStart = (step.rampStartFraction != nil)
            let hasRampEnd = (step.rampEndFraction != nil)
            let hasRampWattsStart = (step.rampStartWatts != nil)
            let hasRampWattsEnd = (step.rampEndWatts != nil)
            if (hasRampStart != hasRampEnd) || (hasRampWattsStart != hasRampWattsEnd) {
                // Reject half-RAMP definitions rather than silently converting to STEADY/FREE_RIDE.
                return nil
            }

            var stepDict: [String: Any] = [
                "id": stepId,
                "name": stepName,
                "phase": phase,
                "durationSeconds": durationSec,
                "cues": [Any]()
            ]

            if let rsW = step.rampStartWatts, let reW = step.rampEndWatts {
                guard rsW.isFinite, reW.isFinite,
                      (20.0...2000.0).contains(rsW),
                      (20.0...2000.0).contains(reW) else {
                    return nil
                }
                let rs = ((rsW / effectiveLaunchFtp) * 1_000_000.0).rounded() / 1_000_000.0
                let re = ((reW / effectiveLaunchFtp) * 1_000_000.0).rounded() / 1_000_000.0
                guard rs.isFinite, re.isFinite, rs > 0, rs <= 5.0, re > 0, re <= 5.0 else {
                    return nil
                }
                stepDict["powerTarget"] = [
                    "basis": "FTP_RATIO",
                    "shape": "RAMP",
                    "start": rs,
                    "end": re
                ]
                if explicitFreeRide {
                    stepDict["controlModePreset"] = "FREE_RIDE"
                } else if explicitErg {
                    stepDict["controlModePreset"] = "ERG"
                } else {
                    stepDict["controlModePreset"] = NSNull()
                }
            } else if let rs = step.rampStartFraction, let re = step.rampEndFraction {
                guard rs.isFinite, re.isFinite, rs > 0, rs <= 5.0, re > 0, re <= 5.0 else {
                    return nil
                }
                stepDict["powerTarget"] = [
                    "basis": "FTP_RATIO",
                    "shape": "RAMP",
                    "start": rs,
                    "end": re
                ]
                if explicitFreeRide {
                    stepDict["controlModePreset"] = "FREE_RIDE"
                } else if explicitErg {
                    stepDict["controlModePreset"] = "ERG"
                } else {
                    stepDict["controlModePreset"] = NSNull()
                }
            } else if explicitFreeRide {
                stepDict["powerTarget"] = NSNull()
                stepDict["controlModePreset"] = "FREE_RIDE"
            } else if let targetW = step.targetPowerWatts {
                guard targetW.isFinite, (20.0...2000.0).contains(targetW) else {
                    return nil
                }
                let ratio = ((targetW / effectiveLaunchFtp) * 1_000_000.0).rounded() / 1_000_000.0
                guard ratio.isFinite, ratio > 0, ratio <= 5.0 else { return nil }
                stepDict["powerTarget"] = [
                    "basis": "FTP_RATIO",
                    "shape": "STEADY",
                    "value": ratio
                ]
                if explicitErg {
                    stepDict["controlModePreset"] = "ERG"
                } else {
                    stepDict["controlModePreset"] = NSNull()
                }
            } else {
                guard step.targetPowerFraction.isFinite,
                      step.targetPowerFraction > 0,
                      step.targetPowerFraction <= 5.0 else {
                    // NEVER silently rewrite invalid/zero ERG power target into FREE_RIDE!
                    return nil
                }
                stepDict["powerTarget"] = [
                    "basis": "FTP_RATIO",
                    "shape": "STEADY",
                    "value": step.targetPowerFraction
                ]
                if explicitErg {
                    stepDict["controlModePreset"] = "ERG"
                } else {
                    stepDict["controlModePreset"] = NSNull()
                }
            }

            if let minCad = step.cadenceMinRpm, let maxCad = step.cadenceMaxRpm, minCad > 0, maxCad >= minCad {
                stepDict["cadenceTarget"] = ["minRpm": minCad, "maxRpm": maxCad]
            } else {
                stepDict["cadenceTarget"] = NSNull()
            }

            builtSteps.append(stepDict)
        }

        guard !builtSteps.isEmpty, totalDuration > 0 else { return nil }

        let roundedIf = (workout.intensityFactor * 1000.0).rounded() / 1000.0
        guard roundedIf.isFinite, roundedIf >= 0.0, roundedIf <= 5.0 else { return nil }

        // Preserve valid 0 loadPoints and 0.0 intensityFactor verbatim (Rust accepts >= 0).
        // `metrics.trainingLoad` is the public schemaVersion=1 wire contract key aligned across Desktop, Android, iPadOS, and Rust.
        return [
            "schemaVersion": 1,
            "id": resolvedId,
            "revision": 1,
            "name": resolvedName,
            "metrics": [
                "durationSeconds": totalDuration,
                "stepCount": builtSteps.count,
                "trainingLoad": workout.loadPoints,
                "intensityFactor": roundedIf
            ],
            "steps": builtSteps
        ]
    }

    /// Strictly validates a decoded catalog JSON object against Rust `workout_from_catalog_dict` invariants.
    /// Rejects malformed/corrupt payloads instead of falling back to lossy display parsers.
    public static func normalizeCatalogWorkoutObjectForEngine(
        _ rawObject: [String: Any],
        fallbackId: String,
        fallbackTitle: String? = nil
    ) -> [String: Any]? {
        guard let rawObject = WorkoutWire.normalized(rawObject), isEngineReadyCatalogWorkoutObject(rawObject) else {
            return nil
        }
        return rawObject
    }

    /// Resolves `activity.create` params with strict source fidelity and zero silent FreeRide downgrade:
    /// - Segment mode: bundled `cyclekit-catalog/segments/<segmentId>.json` (explicit failure if missing).
    /// - Structured workout mode:
    ///   - `.displayPlaceholderOnly` -> ALWAYS rejected (`WORKOUT_STEPS_MISSING`, 0 activity, 0 writes).
    ///   - `executionValidationError != nil` -> ALWAYS rejected (`INVALID_WORKOUT_STEPS`).
    ///   - `.plannedCustomSteps` -> strictly inline `buildInlineCatalogWorkoutObject` (never overridden by same-ID bundled/cache).
    ///   - `.cloudOfficialCache` -> `official-workouts.json` FIRST -> ID-verified bundled -> manifest scan -> inline.
    ///   - `.bundledOfficial` (or raw `workoutId` without `CatalogWorkout`) -> ID-verified bundled -> manifest scan -> `official-workouts.json` -> inline.
    /// - Explicit FreeRide mode (`.explicitFreeRide` or `workout == nil && workoutId == nil && controlMode == "free_ride"`):
    ///   valid `schemaVersion: 1` FreeRide payload.
    /// - Missing workout in ERG mode (`workout == nil && workoutId == nil && controlMode != "free_ride"`):
    ///   ALWAYS rejected (`WORKOUT_ASSET_NOT_FOUND`), never silently downgraded to FreeRide.
    public static func resolveCreateParams(
        ownerScope: String = "guest",
        isSegmentSim: Bool,
        workout: CatalogWorkout?,
        workoutId: String?,
        segmentId: String?,
        routePackSource: OpenPackSource? = nil,
        title: String,
        ftpWatts: Int,
        intensityPercent: Int,
        trainerDifficultyPercent: Int,
        controlMode: String,
        riderWeightKg: Double,
        loadBundledJson: (String) -> [String: Any]?,
        loadManifestWorkoutFiles: () -> [String],
        loadOfficialCacheData: () -> Data?
    ) -> RideStartResolution {
        let normalizedMode = controlMode.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()

        if isSegmentSim {
            let safeMode = normalizedMode == "free_ride" ? "free_ride" : "sim"
            guard let rawSegId = segmentId?.trimmingCharacters(in: .whitespacesAndNewlines),
                  !rawSegId.isEmpty,
                  !rawSegId.contains("/"),
                  !rawSegId.contains("\\"),
                  !rawSegId.contains("..") else {
                return RideStartResolution(
                    ok: false,
                    launchKind: "segment",
                    source: .unresolved,
                    controlMode: safeMode,
                    errorCode: "INVALID_SEGMENT_ID",
                    errorDetail: "缺少有效的赛段标识"
                )
            }
            if routePackSource == .local {
                return RideStartResolution(
                    ok: false,
                    launchKind: "segment",
                    source: .unresolved,
                    controlMode: safeMode,
                    errorCode: "LOCAL_SCENE_V2_SEGMENT_UNAVAILABLE",
                    errorDetail: "本地沙盒场景包尚未提供独立校验的 v2 路谱数据，已阻断发车并禁止按同名借用内置或官方赛段（\(rawSegId)）"
                )
            }
            let segObj: [String: Any]?
            switch routePackSource {
            case .demo:
                segObj = loadBundledJson("open-packs/segments/\(rawSegId).json")
            case .official:
                segObj = loadBundledJson("cyclekit-catalog/segments/\(rawSegId).json")
            case .local:
                segObj = nil
            case nil:
                segObj = loadBundledJson("cyclekit-catalog/segments/\(rawSegId).json")
                    ?? loadBundledJson("open-packs/segments/\(rawSegId).json")
            }
            guard let segObj else {
                return RideStartResolution(
                    ok: false,
                    launchKind: "segment",
                    source: .unresolved,
                    controlMode: safeMode,
                    errorCode: "SEGMENT_ASSET_NOT_FOUND",
                    errorDetail: "未找到离线赛段数据（\(rawSegId)）"
                )
            }
            if let embeddedId = (segObj["id"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
               !embeddedId.isEmpty,
               embeddedId != rawSegId {
                return RideStartResolution(
                    ok: false,
                    launchKind: "segment",
                    source: .unresolved,
                    controlMode: safeMode,
                    errorCode: "SEGMENT_ID_MISMATCH",
                    errorDetail: "离线赛段数据标识与目标不一致（期望 \(rawSegId)，实际 \(embeddedId)）"
                )
            }
            let json = buildSegmentCreateParamsJson(
                ownerScope: ownerScope,
                segmentJsonObject: segObj,
                segmentId: rawSegId,
                ftpWatts: ftpWatts,
                trainerDifficultyPercent: trainerDifficultyPercent,
                riderWeightKg: riderWeightKg,
                globalControlMode: safeMode
            )
            return RideStartResolution(
                ok: true,
                launchKind: "segment",
                source: .bundledSegment,
                controlMode: safeMode,
                createParamsJson: json
            )
        }

        if workout?.executionSource == .explicitFreeRide {
            let json = buildFreeRideCreateParamsJson(
                ownerScope: ownerScope,
                title: workout?.title ?? title,
                ftpWatts: ftpWatts,
                riderWeightKg: riderWeightKg
            )
            return RideStartResolution(
                ok: true,
                launchKind: "free_ride",
                source: .freeRide,
                controlMode: "free_ride",
                createParamsJson: json
            )
        }

        let trimmedWorkoutId = (workoutId ?? workout?.id)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let isStructuredWorkoutLaunch = (workout != nil) || !trimmedWorkoutId.isEmpty

        if isStructuredWorkoutLaunch {
            let safeMode = normalizedMode == "free_ride" ? "free_ride" : "erg"

            if let workout {
                if let validationErr = workout.executionValidationError, !validationErr.isEmpty {
                    return RideStartResolution(
                        ok: false,
                        launchKind: "workout",
                        source: .unresolved,
                        controlMode: safeMode,
                        errorCode: "INVALID_WORKOUT_STEPS",
                        errorDetail: validationErr
                    )
                }
                if workout.executionSource == .displayPlaceholderOnly {
                    return RideStartResolution(
                        ok: false,
                        launchKind: "workout",
                        source: .unresolved,
                        controlMode: safeMode,
                        errorCode: "WORKOUT_STEPS_MISSING",
                        errorDetail: "当前排期课程尚未包含可执行训练步骤，暂不支持开启控阻，请在日程中补充课程结构后再试"
                    )
                }
            }

            func resolveFromBundledVerified(_ wid: String) -> RideStartResolution? {
                guard !wid.isEmpty else { return nil }
                if let directBundled = loadBundledJson("cyclekit-catalog/workouts/\(wid).json"),
                   (directBundled["id"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) == wid {
                    guard let normalized = normalizeCatalogWorkoutObjectForEngine(
                        directBundled,
                        fallbackId: wid,
                        fallbackTitle: workout?.title ?? title
                    ) else {
                        return RideStartResolution(
                            ok: false,
                            launchKind: "workout",
                            source: .unresolved,
                            controlMode: safeMode,
                            errorCode: "INVALID_WORKOUT_STEPS",
                            errorDetail: "离线课程数据校验未通过（\(wid)），骑行台控阻未开启"
                        )
                    }
                    let json = buildWorkoutCreateParamsJson(
                        ownerScope: ownerScope,
                        workoutJsonObject: normalized,
                        workoutId: wid,
                        ftpWatts: ftpWatts,
                        intensityPercent: intensityPercent,
                        globalControlMode: safeMode,
                        riderWeightKg: riderWeightKg
                    )
                    return RideStartResolution(
                        ok: true,
                        launchKind: "workout",
                        source: .bundled,
                        controlMode: safeMode,
                        createParamsJson: json
                    )
                }

                for fileName in loadManifestWorkoutFiles() {
                    let cleanName = fileName.trimmingCharacters(in: .whitespacesAndNewlines)
                    guard !cleanName.isEmpty,
                          let candidate = loadBundledJson("cyclekit-catalog/workouts/\(cleanName)"),
                          (candidate["id"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) == wid else {
                        continue
                    }
                    guard let normalized = normalizeCatalogWorkoutObjectForEngine(
                        candidate,
                        fallbackId: wid,
                        fallbackTitle: workout?.title ?? title
                    ) else {
                        return RideStartResolution(
                            ok: false,
                            launchKind: "workout",
                            source: .unresolved,
                            controlMode: safeMode,
                            errorCode: "INVALID_WORKOUT_STEPS",
                            errorDetail: "离线课程数据校验未通过（\(wid)），骑行台控阻未开启"
                        )
                    }
                    let json = buildWorkoutCreateParamsJson(
                        ownerScope: ownerScope,
                        workoutJsonObject: normalized,
                        workoutId: wid,
                        ftpWatts: ftpWatts,
                        intensityPercent: intensityPercent,
                        globalControlMode: safeMode,
                        riderWeightKg: riderWeightKg
                    )
                    return RideStartResolution(
                        ok: true,
                        launchKind: "workout",
                        source: .bundled,
                        controlMode: safeMode,
                        createParamsJson: json
                    )
                }
                return nil
            }

            func resolveFromOfficialCache(_ wid: String) -> RideStartResolution? {
                guard !wid.isEmpty else { return nil }
                switch lookupWorkoutInOfficialCache(workoutId: wid, cacheData: loadOfficialCacheData()) {
                case .notFound:
                    return nil
                case .corrupt(let reason):
                    // P1-B: Fail-closed immediately when an official cache entry exists for `wid`
                    // but its canonical payload is corrupt — NEVER fall back to bundled or lossy inline!
                    return RideStartResolution(
                        ok: false,
                        launchKind: "workout",
                        source: .unresolved,
                        controlMode: safeMode,
                        errorCode: "INVALID_WORKOUT_STEPS",
                        errorDetail: reason
                    )
                case .valid(let officialObj):
                    let json = buildWorkoutCreateParamsJson(
                        ownerScope: ownerScope,
                        workoutJsonObject: officialObj,
                        workoutId: wid,
                        ftpWatts: ftpWatts,
                        intensityPercent: intensityPercent,
                        globalControlMode: safeMode,
                        riderWeightKg: riderWeightKg
                    )
                    return RideStartResolution(
                        ok: true,
                        launchKind: "workout",
                        source: .officialCache,
                        controlMode: safeMode,
                        createParamsJson: json
                    )
                }
            }

            func resolveFromInline(_ wk: CatalogWorkout) -> RideStartResolution? {
                guard let inlineObj = buildInlineCatalogWorkoutObject(from: wk, launchFtpWatts: ftpWatts) else {
                    return nil
                }
                let effectiveId = trimmedWorkoutId.nonEmpty ?? wk.id
                let json = buildWorkoutCreateParamsJson(
                    ownerScope: ownerScope,
                    workoutJsonObject: inlineObj,
                    workoutId: effectiveId,
                    ftpWatts: ftpWatts,
                    intensityPercent: intensityPercent,
                    globalControlMode: safeMode,
                    riderWeightKg: riderWeightKg
                )
                return RideStartResolution(
                    ok: true,
                    launchKind: "workout",
                    source: .plannedInline,
                    controlMode: safeMode,
                    createParamsJson: json
                )
            }

            let execSource = workout?.executionSource ?? .bundledOfficial
            switch execSource {
            case .plannedCustomSteps:
                // Execute the exact custom planned steps shown to the user; NEVER override with same-ID bundled/cache files.
                if let workout, let inlineRes = resolveFromInline(workout) {
                    return inlineRes
                }
                return RideStartResolution(
                    ok: false,
                    launchKind: "workout",
                    source: .unresolved,
                    controlMode: safeMode,
                    errorCode: "INVALID_WORKOUT_STEPS",
                    errorDetail: "排期课程训练步骤校验未通过，骑行台控阻未开启，请检查课程结构后重试"
                )

            case .cloudOfficialCache:
                // Match OfflineCatalogRepository merge order: cloud official cache overrides bundled files of the same ID.
                // P1-B: If the cache entry is corrupt, `resolveFromOfficialCache` returns explicit failure (fail-closed)
                // and NEVER falls back to bundled or lossy inline display steps!
                if let res = resolveFromOfficialCache(trimmedWorkoutId) { return res }
                if let res = resolveFromBundledVerified(trimmedWorkoutId) { return res }

            case .bundledOfficial:
                // If an official cache entry exists and is corrupt, fail-closed instead of borrowing bundled file!
                if case .corrupt(let reason) = lookupWorkoutInOfficialCache(
                    workoutId: trimmedWorkoutId,
                    cacheData: loadOfficialCacheData()
                ) {
                    return RideStartResolution(
                        ok: false,
                        launchKind: "workout",
                        source: .unresolved,
                        controlMode: safeMode,
                        errorCode: "INVALID_WORKOUT_STEPS",
                        errorDetail: reason
                    )
                }
                if let res = resolveFromBundledVerified(trimmedWorkoutId) { return res }
                if let res = resolveFromOfficialCache(trimmedWorkoutId) { return res }
                if let workout, let res = resolveFromInline(workout) { return res }

            case .displayPlaceholderOnly, .explicitFreeRide:
                break
            }

            // Never silently degrade a structured ERG workout into FreeRide!
            return RideStartResolution(
                ok: false,
                launchKind: "workout",
                source: .unresolved,
                controlMode: safeMode,
                errorCode: "WORKOUT_ASSET_NOT_FOUND",
                errorDetail: "未能加载课程训练结构（\(trimmedWorkoutId.isEmpty ? "unknown" : trimmedWorkoutId)），请重新同步课程后再试"
            )
        }

        // Level 4: Explicit FreeRide launch ONLY when controlMode is explicitly `free_ride`.
        // If ERG/SIM mode was requested without a workout or segment, fail explicitly instead of silently downgrading.
        guard normalizedMode == "free_ride" else {
            return RideStartResolution(
                ok: false,
                launchKind: "workout",
                source: .unresolved,
                controlMode: normalizedMode.isEmpty ? "erg" : normalizedMode,
                errorCode: "WORKOUT_ASSET_NOT_FOUND",
                errorDetail: "未指定可执行课程，骑行台控阻未开启，请选择课程或切换为自由骑模式"
            )
        }

        let json = buildFreeRideCreateParamsJson(
            ownerScope: ownerScope,
            title: title,
            ftpWatts: ftpWatts,
            riderWeightKg: riderWeightKg
        )
        return RideStartResolution(
            ok: true,
            launchKind: "free_ride",
            source: .freeRide,
            controlMode: "free_ride",
            createParamsJson: json
        )
    }

    public static func buildSegmentCreateParamsJson(
        ownerScope: String,
        segmentJsonObject: [String: Any],
        segmentId: String,
        ftpWatts: Int,
        trainerDifficultyPercent: Int,
        riderWeightKg: Double,
        globalControlMode: String = "sim"
    ) -> String {
        let safeMode = globalControlMode.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "free_ride"
            ? "free_ride"
            : "sim"
        let params: [String: Any] = [
            "session_kind": "segment_sim",
            "owner_scope": ownerScope,
            "segment": segmentJsonObject,
            "segment_setup": [
                "segment_id": segmentId,
                "rider_weight_kg": min(max(riderWeightKg, 35.0), 150.0),
                "trainer_difficulty_percent": LaunchPreparationMath.clampDifficultyPercent(trainerDifficultyPercent),
                "warmup_enabled": false,
                "baseline_ftp_watts": LaunchPreparationMath.clampFtpWatts(ftpWatts),
                "global_control_mode": safeMode
            ]
        ]
        return serialize(params)
    }

    /// Parses Rust `release_trainer_control_graceful` JSON receipt (`native/cyclekit-mobile/src/lib.rs`).
    /// Returns `true` ONLY when `confirmation == "confirmed"` or `status == "confirmed"`.
    public static func isTrainerReleaseConfirmed(responseJson: String?) -> Bool {
        releaseConfirmationLabel(responseJson: responseJson) == "confirmed"
    }

    /// Extracts canonical confirmation string (`confirmed` | `shallow_stop` | `unconfirmed`) from release JSON.
    public static func releaseConfirmationLabel(responseJson: String?) -> String {
        guard let raw = responseJson?.trimmingCharacters(in: .whitespacesAndNewlines),
              !raw.isEmpty,
              let data = raw.data(using: .utf8),
              let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
            return "unconfirmed"
        }
        let confirmation = (obj["confirmation"] as? String)?
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .lowercased()
        if let confirmation, !confirmation.isEmpty {
            return confirmation
        }
        let status = (obj["status"] as? String)?
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .lowercased()
        if let status, !status.isEmpty {
            return status
        }
        return "unconfirmed"
    }

    /// Extracts the newly created `session_id` / `activity_id` from a Rust `activity.create` JSON snapshot
    /// (`diagnostics.session_id` in `native/cyclekit-core/src/engine.rs:3784`, falling back to `result.activityId` / `id`).
    public static func extractCreatedActivityId(from createResponseJson: String?) -> String? {
        guard let raw = createResponseJson?.trimmingCharacters(in: .whitespacesAndNewlines),
              !raw.isEmpty,
              let data = raw.data(using: .utf8),
              let root = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
            return nil
        }
        // Authoritative Rust `CycleKitCoreEngine::snapshot()` path: `diagnostics.session_id`
        if let diagnostics = root["diagnostics"] as? [String: Any],
           let sid = (diagnostics["session_id"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
           !sid.isEmpty, sid.caseInsensitiveCompare("null") != .orderedSame {
            return sid
        }
        if let result = root["result"] as? [String: Any],
           let nestedDiag = result["diagnostics"] as? [String: Any],
           let sid = (nestedDiag["session_id"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
           !sid.isEmpty, sid.caseInsensitiveCompare("null") != .orderedSame {
            return sid
        }
        var candidates: [[String: Any]] = [root]
        if let result = root["result"] as? [String: Any] { candidates.append(result) }
        if let dataObj = root["data"] as? [String: Any] { candidates.append(dataObj) }
        if let activity = root["activity"] as? [String: Any] { candidates.append(activity) }
        for obj in candidates {
            for key in ["session_id", "sessionId", "activity_id", "activityId", "id"] {
                if let s = obj[key] as? String {
                    let trimmed = s.trimmingCharacters(in: .whitespacesAndNewlines)
                    if !trimmed.isEmpty && trimmed.caseInsensitiveCompare("null") != .orderedSame {
                        return trimmed
                    }
                }
            }
        }
        return nil
    }

    /// Verifies whether an engine snapshot JSON confirms that the current session (matching `expectedSessionId`)
    /// has already naturally reached `ended` / `report_ready` / `result.state == "available"`, so `activity.result`
    /// can be safely collected even when a duplicate `activity.end` returns `INVALID_STATE` (P1-A).
    public static func isEngineSessionEndedAndMatches(
        snapshotJson: String?,
        expectedSessionId: String?
    ) -> Bool {
        guard let raw = snapshotJson?.trimmingCharacters(in: .whitespacesAndNewlines),
              !raw.isEmpty,
              let data = raw.data(using: .utf8),
              let root = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
            return false
        }
        let diagnostics = root["diagnostics"] as? [String: Any]
        let snapSessionId = (diagnostics?["session_id"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
        let resultObj = root["result"] as? [String: Any]
        let resultActivityId = (resultObj?["activityId"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)

        if let expected = expectedSessionId?.trimmingCharacters(in: .whitespacesAndNewlines), !expected.isEmpty {
            let matchesDiag = (snapSessionId == expected)
            let matchesRes = (resultActivityId == expected)
            guard matchesDiag || matchesRes else { return false }
        }

        let activityObj = root["activity"] as? [String: Any]
        let activityState = (activityObj?["state"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let resultState = (resultObj?["state"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let reportReady = (diagnostics?["report_ready"] as? Bool) ?? false

        return activityState == "ended"
            || activityState == "completed"
            || resultState == "available"
            || reportReady
    }

    /// Parses Rust `CycleKitMobileSession.connectFtmsTrainer` JSON reply into real GATT capabilities & quirk metadata.
    /// Strictly requires a `capabilities` object with explicit boolean `erg` — NEVER assumes `erg=true` on empty/malformed replies.
    public static func parseTrainerConnectReplyJson(
        _ responseJson: String?,
        fallbackDeviceId: String,
        connectionEpoch: UInt64 = 0
    ) -> BleTrainerHandshakeOutcome? {
        guard let raw = responseJson?.trimmingCharacters(in: .whitespacesAndNewlines),
              !raw.isEmpty,
              let data = raw.data(using: .utf8),
              let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
            return nil
        }
        func strictBool(_ dict: [String: Any], key: String) -> Bool? {
            guard let num = dict[key] as? NSNumber,
                  CFGetTypeID(num) == CFBooleanGetTypeID() else {
                return nil
            }
            return num.boolValue
        }
        guard let caps = obj["capabilities"] as? [String: Any],
              let supportsErg = strictBool(caps, key: "erg") else {
            return nil
        }
        let deviceId = (obj["device_id"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty
            ?? fallbackDeviceId
        let proto = (obj["protocol"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased().nonEmpty
            ?? "ftms"
        let supportsSim = strictBool(caps, key: "supports_simulation") ?? strictBool(caps, key: "sim")
        let supportsManual = strictBool(caps, key: "manual")
        let generation: UInt64? = {
            if let num = obj["connection_generation"] as? NSNumber,
               CFGetTypeID(num) != CFBooleanGetTypeID(),
               num.doubleValue.isFinite, num.doubleValue >= 0 {
                return num.uint64Value
            }
            return nil
        }()
        let pr = caps["power_range"] as? [String: Any]
        func strictOptInt(_ dict: [String: Any]?, key: String) -> Int? {
            guard let num = dict?[key] as? NSNumber,
                  CFGetTypeID(num) != CFBooleanGetTypeID(),
                  num.doubleValue.isFinite else {
                return nil
            }
            let rounded = num.doubleValue.rounded()
            guard rounded >= 0, rounded <= 10_000 else { return nil }
            return Int(exactly: rounded)
        }
        let minW = strictOptInt(pr, key: "minimum")
        let maxW = strictOptInt(pr, key: "maximum")
        let incW = strictOptInt(pr, key: "increment")
        let quirk = obj["trainer_quirk"] as? [String: Any]
        let brand = (quirk?["brand"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty ?? "Standard"

        return BleTrainerHandshakeOutcome(
            ok: true,
            deviceId: deviceId,
            connectionEpoch: connectionEpoch,
            connectionGeneration: generation,
            protocolName: proto,
            supportsErg: supportsErg,
            supportsSim: supportsSim,
            supportsManual: supportsManual,
            powerMinWatts: minW,
            powerMaxWatts: maxW,
            powerIncrementWatts: incW,
            brand: brand
        )
    }

    /// Builds a strict `schemaVersion: 1` FreeRide `activity.create` payload accepted by Rust
    /// `CycleKitCoreEngine::workout_from_catalog_dict` while preserving `"setup"` (so `alpine-lakeside`
    /// virtual kinematics and FIT rider/FTP metadata stay intact).
    public static func buildFreeRideCreateParamsJson(
        ownerScope: String,
        title: String,
        ftpWatts: Int,
        riderWeightKg: Double
    ) -> String {
        let resolvedTitle = title.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty ?? "自由骑行"
        let params: [String: Any] = [
            "owner_scope": ownerScope,
            "workout": [
                "schemaVersion": 1,
                "id": "free-ride",
                "revision": 1,
                "name": resolvedTitle,
                "metrics": [
                    "durationSeconds": 3600,
                    "stepCount": 1,
                    "trainingLoad": 0,
                    "intensityFactor": 0.0
                ],
                "steps": [
                    [
                        "id": "free-ride-1",
                        "name": "自由骑行",
                        "phase": "WORK",
                        "durationSeconds": 3600,
                        "controlModePreset": "FREE_RIDE",
                        "powerTarget": NSNull(),
                        "cadenceTarget": NSNull(),
                        "cues": [Any]()
                    ]
                ]
            ],
            "setup": [
                "workout_id": "free-ride",
                "baseline_ftp_watts": LaunchPreparationMath.clampFtpWatts(ftpWatts),
                "intensity_percent": 100,
                "global_control_mode": "free_ride",
                "rider_weight_kg": min(max(riderWeightKg, 35.0), 150.0),
                "virtual_route_id": "alpine-lakeside"
            ]
        ]
        return serialize(params)
    }

    static func isEngineReadyCatalogWorkoutObject(_ root: [String: Any]) -> Bool {
        func nonBoolFiniteNumber(_ raw: Any?) -> Double? {
            guard let num = raw as? NSNumber,
                  CFGetTypeID(num) != CFBooleanGetTypeID(),
                  num.doubleValue.isFinite else {
                return nil
            }
            return num.doubleValue
        }
        guard let schemaVal = nonBoolFiniteNumber(root["schemaVersion"]),
              schemaVal == 1.0 else {
            return false
        }
        guard (root["id"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty != nil,
              (root["name"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty != nil,
              let metrics = root["metrics"] as? [String: Any],
              Set(metrics.keys) == requiredEngineMetricKeys,
              let steps = root["steps"] as? [[String: Any]],
              !steps.isEmpty,
              steps.count <= 128 else {
            return false
        }
        let maxTotalDurationSeconds = 86_400 * 7
        var sumDuration = 0
        for step in steps {
            guard (step["id"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty != nil,
                  let durVal = nonBoolFiniteNumber(step["durationSeconds"]),
                  durVal > 0, durVal <= 43_200,
                  let durInt = Int(exactly: durVal),
                  durInt > 0 else {
                return false
            }
            let (nextSum, overflow) = sumDuration.addingReportingOverflow(durInt)
            guard !overflow, nextSum <= maxTotalDurationSeconds else { return false }
            sumDuration = nextSum

            if let rawPt = step["powerTarget"], !(rawPt is NSNull) {
                guard let pt = rawPt as? [String: Any], !pt.isEmpty,
                      (pt["basis"] as? String) == "FTP_RATIO",
                      let shape = (pt["shape"] as? String)?.lowercased() else {
                    return false
                }
                if shape == "steady" {
                    guard let v = nonBoolFiniteNumber(pt["value"]), v > 0, v <= 5.0 else { return false }
                } else if shape == "ramp" {
                    guard let s = nonBoolFiniteNumber(pt["start"]),
                          let e = nonBoolFiniteNumber(pt["end"]),
                          s > 0, s <= 5.0, e > 0, e <= 5.0 else {
                        return false
                    }
                } else {
                    return false
                }
            } else {
                let mode = (step["controlModePreset"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
                guard mode == "free_ride" else { return false }
            }
        }
        guard let expectedDur = nonBoolFiniteNumber(metrics["durationSeconds"]),
              let expectedCount = nonBoolFiniteNumber(metrics["stepCount"]),
              let loadVal = nonBoolFiniteNumber(metrics["trainingLoad"]),
              let ifVal = nonBoolFiniteNumber(metrics["intensityFactor"]) else {
            return false
        }
        return expectedDur == Double(sumDuration)
            && expectedCount == Double(steps.count)
            && loadVal >= 0 && loadVal <= 100_000
            && ifVal >= 0 && ifVal <= 5.0
    }

    public static func extractFitReceipt(
        endResponseJson: String?,
        resultResponseJson: String?
    ) -> ExtractedFitReceipt {
        let roots: [[String: Any]] = [resultResponseJson, endResponseJson].compactMap { raw in
            guard let data = raw?.data(using: .utf8),
                  let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
                return nil
            }
            return obj
        }

        var candidates: [[String: Any]] = []
        for root in roots {
            if let r = root["result"] as? [String: Any] { candidates.append(r) }
            if let d = root["data"] as? [String: Any] { candidates.append(d) }
            if let ar = root["activity_result"] as? [String: Any] { candidates.append(ar) }
            candidates.append(root)
        }

        func firstString(_ keys: [String]) -> String {
            for obj in candidates {
                for sub in [obj, obj["fit"] as? [String: Any], obj["summary"] as? [String: Any]].compactMap({ $0 }) {
                    for k in keys {
                        if let s = sub[k] as? String {
                            let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
                            if !t.isEmpty && t.caseInsensitiveCompare("null") != .orderedSame { return t }
                        }
                    }
                }
            }
            return ""
        }

        func finiteDouble(_ raw: Any?) -> Double? {
            guard let n = raw as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(), n.doubleValue.isFinite else {
                return nil
            }
            return n.doubleValue
        }

        func firstNumber(_ keys: [String]) -> Double? {
            for obj in candidates {
                for sub in [obj, obj["summary"] as? [String: Any], obj["metrics"] as? [String: Any], obj["timing"] as? [String: Any]].compactMap({ $0 }) {
                    for k in keys {
                        if let v = finiteDouble(sub[k]) {
                            return v
                        }
                    }
                }
            }
            return nil
        }

        func telemetryMetric(_ metricKey: String, field: String) -> Double? {
            for obj in candidates {
                if let tel = obj["telemetry"] as? [String: Any],
                   let metric = tel[metricKey] as? [String: Any],
                   let v = finiteDouble(metric[field]) {
                    return v
                }
            }
            return nil
        }

        // Parse segmentSummary.completedEfforts / lockedFinish when available
        var efforts: [SegmentCompletedEffortSummary] = []
        var cleanEffort = true
        for obj in candidates {
            guard let segSum = (obj["segmentSummary"] as? [String: Any]) ?? (obj["segment_summary"] as? [String: Any]) else {
                continue
            }
            let segName = (segSum["segmentName"] as? String) ?? (segSum["segment_name"] as? String) ?? "赛段"
            if let rawEfforts = (segSum["completedEfforts"] as? [[String: Any]]) ?? (segSum["completed_efforts"] as? [[String: Any]]),
               !rawEfforts.isEmpty {
                for (i, item) in rawEfforts.enumerated() {
                    let lf = (item["lockedFinish"] as? [String: Any]) ?? (item["locked_finish"] as? [String: Any]) ?? item
                    let timerS = finiteDouble(lf["timer_seconds"]) ?? finiteDouble(lf["timerSeconds"]) ?? 0
                    let avgP = (finiteDouble(lf["avg_power_watts"]) ?? finiteDouble(lf["avgPowerWatts"])).map { Int($0.rounded()) }
                    let avgH = (finiteDouble(lf["avg_heart_rate_bpm"]) ?? finiteDouble(lf["avgHeartRateBpm"])).map { Int($0.rounded()) }
                    let vam = finiteDouble(lf["vam_m_per_h"]) ?? finiteDouble(lf["vamMPerH"]) ?? 0
                    let clean = (lf["clean_effort"] as? Bool) ?? (lf["cleanEffort"] as? Bool) ?? true
                    let idx = Int((finiteDouble(item["effortIndex"]) ?? finiteDouble(item["effort_index"]) ?? Double(i + 1)).rounded())
                    let name = (item["segmentName"] as? String) ?? (item["segment_name"] as? String) ?? segName
                    efforts.append(
                        SegmentCompletedEffortSummary(
                            effortIndex: idx,
                            segmentName: name,
                            timerSeconds: timerS,
                            avgPowerWatts: avgP,
                            avgHeartRateBpm: avgH,
                            vamMPerH: vam,
                            cleanEffort: clean
                        )
                    )
                }
                cleanEffort = efforts.allSatisfy(\.cleanEffort)
                break
            } else if let lf = (segSum["lockedFinish"] as? [String: Any]) ?? (segSum["locked_finish"] as? [String: Any]) {
                let timerS = finiteDouble(lf["timer_seconds"]) ?? finiteDouble(lf["timerSeconds"]) ?? 0
                let avgP = (finiteDouble(lf["avg_power_watts"]) ?? finiteDouble(lf["avgPowerWatts"])).map { Int($0.rounded()) }
                let avgH = (finiteDouble(lf["avg_heart_rate_bpm"]) ?? finiteDouble(lf["avgHeartRateBpm"])).map { Int($0.rounded()) }
                let vam = finiteDouble(lf["vam_m_per_h"]) ?? finiteDouble(lf["vamMPerH"]) ?? 0
                let clean = (lf["clean_effort"] as? Bool) ?? (lf["cleanEffort"] as? Bool) ?? true
                if timerS > 0 {
                    efforts = [
                        SegmentCompletedEffortSummary(
                            effortIndex: 1,
                            segmentName: segName,
                            timerSeconds: timerS,
                            avgPowerWatts: avgP,
                            avgHeartRateBpm: avgH,
                            vamMPerH: vam,
                            cleanEffort: clean
                        )
                    ]
                    cleanEffort = clean
                }
                break
            }
        }

        let activityId = firstString(["activityId", "activity_id", "id"])
        let fitPath = firstString(["fitFilePath", "fit_file_path", "fitPath", "fit_path", "path"])
        let dur = Int((firstNumber(["effectiveDurationSeconds", "durationSeconds", "duration_seconds", "elapsed_seconds", "timer_seconds"]) ?? 0).rounded())
        let dist = firstNumber(["distanceMeters", "distance_meters"]) ?? 0
        let asc = firstNumber(["totalAscentMeters", "total_ascent_meters", "ascent_meters"]) ?? 0
        let avgP = Int((telemetryMetric("power", field: "average") ?? firstNumber(["avgPowerWatts", "avg_power_watts", "avgPowerW"]) ?? 0).rounded())
        let peakP = Int((telemetryMetric("power", field: "maximum") ?? firstNumber(["peakPowerWatts", "peak_power_watts", "maxPowerW"]) ?? 0).rounded())
        let sp = Int((firstNumber(["standardPowerWatts", "standard_power_watts", "normalizedPowerWatts", "normalized_power_watts"]) ?? Double(avgP)).rounded())
        let load = Int((firstNumber(["trainingLoad", "training_load", "loadPoints", "load_points", "estimatedLoadPoints"]) ?? 0).rounded())
        let hr = Int((telemetryMetric("heart_rate", field: "average") ?? firstNumber(["avgHeartRateBpm", "avg_heart_rate_bpm", "avgHrBpm"]) ?? 0).rounded())
        let avgCad = Int((telemetryMetric("cadence", field: "average") ?? firstNumber(["avgCadenceRpm", "avg_cadence_rpm"]) ?? 0).rounded())
        let peakCad = Int((telemetryMetric("cadence", field: "maximum") ?? firstNumber(["peakCadenceRpm", "peak_cadence_rpm", "maxCadenceRpm"]) ?? 0).rounded())

        return ExtractedFitReceipt(
            activityId: activityId,
            fitFilePath: fitPath,
            durationSec: max(0, dur),
            distanceM: max(0, dist),
            ascentM: max(0, asc),
            avgPowerW: max(0, avgP),
            peakPowerW: max(0, peakP),
            normalizedPowerW: max(0, sp),
            load: max(0, load),
            avgHr: max(0, hr),
            avgCadenceRpm: max(0, avgCad),
            peakCadenceRpm: max(0, peakCad),
            completedEfforts: efforts,
            cleanEffort: cleanEffort
        )
    }

    public static func computeNormalizedPower(powerSamples: [Int]) -> Int {
        let valid = powerSamples.filter { $0 > 0 }
        guard !valid.isEmpty else { return 0 }
        let meanPow4 = valid.reduce(0.0) { $0 + pow(Double($1), 4.0) } / Double(valid.count)
        return Int(pow(meanPow4, 0.25).rounded())
    }

    public static func computeRideLoad(durationSeconds: Int, normalizedPowerW: Int, ftpWatts: Int) -> Int {
        guard durationSeconds > 0, normalizedPowerW > 0, ftpWatts >= 80 else { return 0 }
        let intensityFactor = Double(normalizedPowerW) / Double(ftpWatts)
        return max(1, Int(((Double(durationSeconds) / 3600.0) * intensityFactor * intensityFactor * 100.0).rounded()))
    }

    private static func serialize(_ obj: [String: Any]) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: obj, options: []),
              let str = String(data: data, encoding: .utf8) else {
            return "{}"
        }
        return str
    }
}

private extension String {
    var nonEmpty: String? { isEmpty ? nil : self }
}
