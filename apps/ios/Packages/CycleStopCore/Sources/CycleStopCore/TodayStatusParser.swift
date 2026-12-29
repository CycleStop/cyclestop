import Foundation

public struct CatalogWorkoutStep: Sendable, Equatable, Codable, Identifiable {
    public let id: String
    public let name: String
    public let durationSeconds: Int
    public let targetPowerFraction: Double
    public let rampStartFraction: Double?
    public let rampEndFraction: Double?
    /// Preserved absolute target watts when a cloud planned step explicitly declares `unit = "W"`,
    /// converted against final launch FTP at ride start so editing FTP never drifts an absolute watt target.
    public let targetPowerWatts: Double?
    public let rampStartWatts: Double?
    public let rampEndWatts: Double?
    public let modePreset: String?
    public let phase: String
    public let cadenceMinRpm: Int?
    public let cadenceMaxRpm: Int?

    public init(
        id: String,
        name: String,
        durationSeconds: Int,
        targetPowerFraction: Double,
        rampStartFraction: Double? = nil,
        rampEndFraction: Double? = nil,
        targetPowerWatts: Double? = nil,
        rampStartWatts: Double? = nil,
        rampEndWatts: Double? = nil,
        modePreset: String? = "erg",
        phase: String = "WORK",
        cadenceMinRpm: Int? = nil,
        cadenceMaxRpm: Int? = nil
    ) {
        self.id = id
        self.name = name
        self.durationSeconds = durationSeconds
        self.targetPowerFraction = targetPowerFraction
        self.rampStartFraction = rampStartFraction
        self.rampEndFraction = rampEndFraction
        self.targetPowerWatts = targetPowerWatts
        self.rampStartWatts = rampStartWatts
        self.rampEndWatts = rampEndWatts
        self.modePreset = modePreset
        self.phase = phase
        self.cadenceMinRpm = cadenceMinRpm
        self.cadenceMaxRpm = cadenceMaxRpm
    }

    private enum CodingKeys: String, CodingKey {
        case id, name, durationSeconds, targetPowerFraction, rampStartFraction, rampEndFraction
        case targetPowerWatts, rampStartWatts, rampEndWatts, modePreset, phase, cadenceMinRpm, cadenceMaxRpm
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decode(String.self, forKey: .name)
        durationSeconds = try c.decode(Int.self, forKey: .durationSeconds)
        targetPowerFraction = try c.decode(Double.self, forKey: .targetPowerFraction)
        rampStartFraction = try c.decodeIfPresent(Double.self, forKey: .rampStartFraction)
        rampEndFraction = try c.decodeIfPresent(Double.self, forKey: .rampEndFraction)
        targetPowerWatts = try c.decodeIfPresent(Double.self, forKey: .targetPowerWatts)
        rampStartWatts = try c.decodeIfPresent(Double.self, forKey: .rampStartWatts)
        rampEndWatts = try c.decodeIfPresent(Double.self, forKey: .rampEndWatts)
        modePreset = try c.decodeIfPresent(String.self, forKey: .modePreset)
        phase = try c.decodeIfPresent(String.self, forKey: .phase) ?? "WORK"
        cadenceMinRpm = try c.decodeIfPresent(Int.self, forKey: .cadenceMinRpm)
        cadenceMaxRpm = try c.decodeIfPresent(Int.self, forKey: .cadenceMaxRpm)
    }
}

public struct CloudPlannedWorkoutSummary: Sendable, Equatable, Codable, Identifiable {
    public static let currentExecutionSchemaVersion = 2

    public let id: String
    public let dayIso: String
    public let title: String
    public let workoutId: String?
    public let estimatedLoad: Int
    public let durationSeconds: Int
    public let completed: Bool
    public let isRestDay: Bool
    public let planLabel: String?
    public let intensityFactor: Double?
    public let primaryZone: Int?
    public let steps: [CatalogWorkoutStep]
    public let rawStepExecutionError: String?
    public let executionSchemaVersion: Int

    public init(
        id: String,
        dayIso: String,
        title: String,
        workoutId: String? = nil,
        estimatedLoad: Int = 0,
        durationSeconds: Int = 0,
        completed: Bool = false,
        isRestDay: Bool = false,
        planLabel: String? = nil,
        intensityFactor: Double? = nil,
        primaryZone: Int? = nil,
        steps: [CatalogWorkoutStep] = [],
        rawStepExecutionError: String? = nil,
        executionSchemaVersion: Int = CloudPlannedWorkoutSummary.currentExecutionSchemaVersion
    ) {
        self.id = id
        self.dayIso = dayIso
        self.title = title
        self.workoutId = workoutId
        self.estimatedLoad = estimatedLoad
        self.durationSeconds = durationSeconds
        self.completed = completed
        self.isRestDay = isRestDay
        self.planLabel = planLabel
        self.intensityFactor = intensityFactor
        self.primaryZone = primaryZone
        self.steps = steps
        self.rawStepExecutionError = rawStepExecutionError
        self.executionSchemaVersion = executionSchemaVersion
    }

    private enum CodingKeys: String, CodingKey {
        case id, dayIso, title, workoutId, estimatedLoad, durationSeconds, completed
        case isRestDay, planLabel, intensityFactor, primaryZone, steps, rawStepExecutionError
        case executionSchemaVersion
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        dayIso = try c.decode(String.self, forKey: .dayIso)
        title = try c.decode(String.self, forKey: .title)
        workoutId = try c.decodeIfPresent(String.self, forKey: .workoutId)
        estimatedLoad = try c.decodeIfPresent(Int.self, forKey: .estimatedLoad) ?? 0
        durationSeconds = try c.decodeIfPresent(Int.self, forKey: .durationSeconds) ?? 0
        completed = try c.decodeIfPresent(Bool.self, forKey: .completed) ?? false
        isRestDay = try c.decodeIfPresent(Bool.self, forKey: .isRestDay) ?? false
        planLabel = try c.decodeIfPresent(String.self, forKey: .planLabel)
        intensityFactor = try c.decodeIfPresent(Double.self, forKey: .intensityFactor)
        primaryZone = try c.decodeIfPresent(Int.self, forKey: .primaryZone)
        steps = try c.decodeIfPresent([CatalogWorkoutStep].self, forKey: .steps) ?? []
        let decodedVersion = try c.decodeIfPresent(Int.self, forKey: .executionSchemaVersion) ?? 1
        executionSchemaVersion = decodedVersion
        let decodedErr = try c.decodeIfPresent(String.self, forKey: .rawStepExecutionError)
        // Defense-in-depth (R3 P0): legacy 805 cached planned summaries lack `executionSchemaVersion >= 2`
        // and may contain pre-fix amplified %FTP or pre-baked W ratios; block execution until refreshed.
        if decodedVersion < Self.currentExecutionSchemaVersion {
            rawStepExecutionError = decodedErr ?? "检测到旧版离线排期缓存，请联网刷新今日日程后再开启控阻"
        } else {
            rawStepExecutionError = decodedErr
        }
    }
}

public struct WellnessBaselineMetric: Sendable, Equatable, Codable {
    public let todayValue: Double?
    public let avg7d: Double?
    public let normalLow60d: Double?
    public let normalHigh60d: Double?
    public let sampleCount60d: Int

    public init(
        todayValue: Double? = nil,
        avg7d: Double? = nil,
        normalLow60d: Double? = nil,
        normalHigh60d: Double? = nil,
        sampleCount60d: Int = 0
    ) {
        self.todayValue = todayValue
        self.avg7d = avg7d
        self.normalLow60d = normalLow60d
        self.normalHigh60d = normalHigh60d
        self.sampleCount60d = sampleCount60d
    }

    public var hasAnyData: Bool {
        todayValue != nil || avg7d != nil || (normalLow60d != nil && normalHigh60d != nil)
    }
}

public struct DayTrainingParsed: Sendable, Equatable {
    public let ctl: Double?
    public let atl: Double?
    public let tsb: Double?
    public let tsbPercent: Double?
    public let todayRiddenLoad: Int

    public init(ctl: Double?, atl: Double?, tsb: Double?, tsbPercent: Double?, todayRiddenLoad: Int) {
        self.ctl = ctl
        self.atl = atl
        self.tsb = tsb
        self.tsbPercent = tsbPercent
        self.todayRiddenLoad = todayRiddenLoad
    }
}

public struct WellnessParsed: Sendable, Equatable {
    public let hrv: WellnessBaselineMetric
    public let rhr: WellnessBaselineMetric
    public let sleepTodaySeconds: Int?
    public let sleep7dAvgSeconds: Int?
    public let latestWeightKg: Double?

    public init(
        hrv: WellnessBaselineMetric,
        rhr: WellnessBaselineMetric,
        sleepTodaySeconds: Int?,
        sleep7dAvgSeconds: Int?,
        latestWeightKg: Double?
    ) {
        self.hrv = hrv
        self.rhr = rhr
        self.sleepTodaySeconds = sleepTodaySeconds
        self.sleep7dAvgSeconds = sleep7dAvgSeconds
        self.latestWeightKg = latestWeightKg
    }
}

public struct PlannedWorkoutsParsed: Sendable, Equatable {
    public let schedule14d: [CloudPlannedWorkoutSummary]
    public let todayPlannedRemainingLoad: Int

    public init(schedule14d: [CloudPlannedWorkoutSummary], todayPlannedRemainingLoad: Int) {
        self.schedule14d = schedule14d
        self.todayPlannedRemainingLoad = todayPlannedRemainingLoad
    }
}

public struct TrainingStatusClassification: Sendable, Equatable {
    public let statusLabel: String
    public let statusTone: String // "ok" | "warn" | "neutral"
    public let recoveryAdvice: String
}

/// Pure Swift parsers & 60-day wellness baseline calculators aligned 1:1 with Platform endpoints:
/// - `GET /platform/api/v1/main/day-training`
/// - `GET /platform/api/v1/main/athlete/wellness`
/// - `GET /platform/api/v1/main/planned-workouts`
public enum TodayStatusParser {
    private static let zoneFtpMidpoints: [Int: Double] = [
        1: 0.50, 2: 0.65, 3: 0.83, 4: 0.98, 5: 1.13, 6: 1.35, 7: 1.60
    ]

    private struct ComputedStepMetrics {
        let durationSeconds: Int
        let intensityFactor: Double
        let estimatedLoad: Int
        let primaryZone: Int
    }

    public static func parseDayTraining(jsonData: Data, todayIso: String) -> DayTrainingParsed {
        guard let root = (try? JSONSerialization.jsonObject(with: jsonData)) as? [String: Any] else {
            return DayTrainingParsed(ctl: nil, atl: nil, tsb: nil, tsbPercent: nil, todayRiddenLoad: 0)
        }
        return parseDayTraining(root: root, todayIso: todayIso)
    }

    public static func parseDayTraining(root: [String: Any], todayIso: String) -> DayTrainingParsed {
        let days = root["days"] as? [[String: Any]] ?? []
        var matchedDay: [String: Any]?
        for entry in days {
            if let dayStr = (entry["day"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
               dayStr == todayIso {
                matchedDay = entry
                break
            }
        }
        if matchedDay == nil {
            matchedDay = days.last
        }
        let ts = matchedDay?["trainingState"] as? [String: Any]
        let act = matchedDay?["activitySummary"] as? [String: Any]
        let ctl = ts.flatMap { optFiniteDouble($0, "ctl") }
        let atl = ts.flatMap { optFiniteDouble($0, "atl") }
        let rawTsb = ts.flatMap { optFiniteDouble($0, "tsb") } ?? ((ctl != nil && atl != nil) ? (ctl! - atl!) : nil)
        let rawTsbPct = ts.flatMap { optFiniteDouble($0, "tsbPercent") }
            ?? ((rawTsb != nil && ctl != nil && abs(ctl!) > 0.01) ? ((rawTsb! / ctl!) * 100.0) : nil)
        let ridden = act.flatMap { optFiniteDouble($0, "trainingLoad") ?? optFiniteDouble($0, "training_load") ?? optFiniteDouble($0, "loadPoints") ?? optFiniteDouble($0, "load") }.flatMap { safeRoundedInt($0, in: 0...100_000) } ?? 0
        return DayTrainingParsed(
            ctl: ctl,
            atl: atl,
            tsb: rawTsb,
            tsbPercent: rawTsbPct,
            todayRiddenLoad: ridden
        )
    }

    public static func parseWellness60d(jsonData: Data, todayIso: String) -> WellnessParsed {
        guard let root = (try? JSONSerialization.jsonObject(with: jsonData)) as? [String: Any] else {
            return WellnessParsed(
                hrv: WellnessBaselineMetric(),
                rhr: WellnessBaselineMetric(),
                sleepTodaySeconds: nil,
                sleep7dAvgSeconds: nil,
                latestWeightKg: nil
            )
        }
        return parseWellness60d(root: root, todayIso: todayIso)
    }

    public static func parseWellness60d(root: [String: Any], todayIso: String) -> WellnessParsed {
        let items = root["items"] as? [[String: Any]] ?? []
        let todayDayNum = isoDayNumber(todayIso)
        let sevenDaysStart = todayDayNum.map { $0 - 6 }

        var hrvToday: Double?
        var rhrToday: Double?
        var sleepToday: Int?
        var latestWeight: Double?
        var latestWeightDay = ""

        var hrvAll: [Double] = []
        var hrv7d: [Double] = []
        var rhrAll: [Double] = []
        var rhr7d: [Double] = []
        var sleep7d: [Int] = []

        for row in items {
            guard let dayStr = (row["day"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
                  let rowDayNum = isoDayNumber(dayStr) else {
                continue
            }
            let inLast7d: Bool
            if let start = sevenDaysStart, let end = todayDayNum {
                inLast7d = rowDayNum >= start && rowDayNum <= end
            } else {
                inLast7d = false
            }

            if let hrvVal = optFiniteDouble(row, "hrvRmssd"), (5.0...300.0).contains(hrvVal) {
                hrvAll.append(hrvVal)
                if inLast7d { hrv7d.append(hrvVal) }
                if dayStr == todayIso { hrvToday = hrvVal }
            }
            if let rhrVal = optFiniteDouble(row, "restingHr"), (25.0...140.0).contains(rhrVal) {
                rhrAll.append(rhrVal)
                if inLast7d { rhr7d.append(rhrVal) }
                if dayStr == todayIso { rhrToday = rhrVal }
            }
            if let sleepRaw = optFiniteDouble(row, "sleepSeconds"),
               let sleepVal = safeRoundedInt(sleepRaw, in: 600...86_400) {
                if inLast7d { sleep7d.append(sleepVal) }
                if dayStr == todayIso { sleepToday = sleepVal }
            }
            if let weightVal = optFiniteDouble(row, "weightKg"), (30.0...200.0).contains(weightVal),
               dayStr >= latestWeightDay {
                latestWeightDay = dayStr
                latestWeight = weightVal
            }
        }

        let avgSleep7d: Int? = sleep7d.isEmpty ? nil : Int((Double(sleep7d.reduce(0, +)) / Double(sleep7d.count)).rounded())
        return WellnessParsed(
            hrv: buildBaseline(todayValue: hrvToday, last7d: hrv7d, all60d: hrvAll),
            rhr: buildBaseline(todayValue: rhrToday, last7d: rhr7d, all60d: rhrAll),
            sleepTodaySeconds: sleepToday,
            sleep7dAvgSeconds: avgSleep7d,
            latestWeightKg: latestWeight
        )
    }

    public static func parsePlannedWorkouts14d(
        jsonData: Data,
        todayIso: String,
        baselineFtpWatts: Int = 250
    ) -> PlannedWorkoutsParsed {
        guard let root = (try? JSONSerialization.jsonObject(with: jsonData)) as? [String: Any] else {
            return PlannedWorkoutsParsed(schedule14d: [], todayPlannedRemainingLoad: 0)
        }
        return parsePlannedWorkouts14d(root: root, todayIso: todayIso, baselineFtpWatts: baselineFtpWatts)
    }

    public static func parsePlannedWorkouts14d(
        root: [String: Any],
        todayIso: String,
        baselineFtpWatts: Int = 250
    ) -> PlannedWorkoutsParsed {
        let items = (root["items"] as? [[String: Any]])
            ?? (root["plannedWorkouts"] as? [[String: Any]])
            ?? (root["data"] as? [[String: Any]])
            ?? []

        var list: [CloudPlannedWorkoutSummary] = []
        var todayRemainingLoad = 0

        for row in items {
            if optCleanString(row, keys: ["cancelledAt", "cancelled_at"]) != nil { continue }
            let status = (row["status"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
            if ["cancelled", "canceled", "deleted", "skipped"].contains(status) { continue }

            let tpObj = (row["trainingPlan"] as? [String: Any]) ?? (row["training_plan"] as? [String: Any])
            if let slotStatus = (tpObj?["slotStatus"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
               slotStatus.caseInsensitiveCompare("SKIPPED") == .orderedSame {
                continue
            }

            guard let id = optCleanString(row, keys: ["planId", "plan_id", "id"]),
                  let dayIso = optCleanString(row, keys: ["scheduledDay", "scheduled_day", "scheduledDate", "scheduled_date", "day", "date"]) else {
                continue
            }

            let bodyObj = row["body"] as? [String: Any]
            let title = optCleanString(bodyObj, keys: ["title", "name"])
                ?? optCleanString(row, keys: ["title", "name"])
                ?? "今日训练课程"

            let workoutId = optCleanString(
                row,
                keys: ["sourceWorkoutId", "source_workout_id", "workoutId", "workout_id", "officialWorkoutId"]
            )

            // P1-B: Strictly distinguish missing `body.steps` (pure catalog reference) from explicit empty
            // `body.steps = []` or malformed arrays (e.g. `[validRamp, null]`), so broken planned payloads
            // NEVER silently borrow a same-ID bundled workout!
            let rawStepsField: Any? = bodyObj?["steps"]
            let hasExplicitStepsField = (rawStepsField != nil && !(rawStepsField is NSNull))
            let rawBodySteps: [[String: Any]]?
            let explicitStepsStructureError: String?
            if hasExplicitStepsField {
                if let anyArr = rawStepsField as? [Any] {
                    if anyArr.isEmpty {
                        rawBodySteps = []
                        explicitStepsStructureError = "排期课程未包含可执行训练步骤，无法开启控阻"
                    } else {
                        var typed: [[String: Any]] = []
                        typed.reserveCapacity(anyArr.count)
                        var hasMalformedElement = false
                        for elem in anyArr {
                            if let dict = elem as? [String: Any] {
                                typed.append(dict)
                            } else {
                                hasMalformedElement = true
                            }
                        }
                        if hasMalformedElement {
                            rawBodySteps = nil
                            explicitStepsStructureError = "排期课程包含格式损坏的步骤项，无法安全执行控阻"
                        } else {
                            rawBodySteps = typed
                            explicitStepsStructureError = nil
                        }
                    }
                } else {
                    rawBodySteps = nil
                    explicitStepsStructureError = "排期课程步骤列表格式无效，无法安全执行控阻"
                }
            } else {
                rawBodySteps = nil
                explicitStepsStructureError = nil
            }

            let steps = parsePlannedBodySteps(rawBodySteps, baselineFtpWatts: baselineFtpWatts)
            let stepValidationError = explicitStepsStructureError ?? validatePlannedBodyStepsForExecution(
                rawBodySteps,
                baselineFtpWatts: baselineFtpWatts
            )
            let stepMetrics = computeStepMetrics(steps)

            // P1-C: Bounds-checked Double -> Int conversion so extreme values (e.g. durationSeconds=1e25)
            // never trap with SIGTRAP 133 and instead surface an explicit validation error.
            var topLevelDurationError: String? = nil
            let durationSec: Int = {
                if let ms = optFiniteDouble(row, "durationMs") ?? optFiniteDouble(row, "duration_ms") {
                    if let secs = safeRoundedInt(ms / 1000.0, in: 0...604_800) {
                        return secs
                    }
                    topLevelDurationError = "排期课程时长超出安全范围，无法开启控阻"
                    return 0
                }
                if let sec = optFiniteDouble(row, "durationSeconds")
                    ?? optFiniteDouble(row, "duration_seconds")
                    ?? optFiniteDouble(row, "durationSec") {
                    if let secs = safeRoundedInt(sec, in: 0...604_800) {
                        return secs
                    }
                    topLevelDurationError = "排期课程时长超出安全范围，无法开启控阻"
                    return 0
                }
                if let mins = optFiniteDouble(row, "durationMin") {
                    if let secs = safeRoundedInt(mins * 60.0, in: 0...604_800) {
                        return secs
                    }
                    topLevelDurationError = "排期课程时长超出安全范围，无法开启控阻"
                    return 0
                }
                return stepMetrics?.durationSeconds ?? 0
            }()

            let rawStepExecutionError = stepValidationError ?? topLevelDurationError

            let kind = (row["kind"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
            let slotRole = (tpObj?["slotRole"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
            let isRestDay = kind == "rest" || slotRole == "rest" || title.contains("休息")

            let explicitLoad = optFiniteDouble(row, "trainingLoad")
                ?? optFiniteDouble(row, "training_load")
                ?? optFiniteDouble(row, "plannedLoad")
                ?? optFiniteDouble(row, "targetLoad")
                ?? optFiniteDouble(row, "estimatedLoad")
                ?? optFiniteDouble(row, "load")
            let estLoad = isRestDay ? 0 : (explicitLoad.flatMap { safeRoundedInt($0, in: 0...100_000) } ?? stepMetrics?.estimatedLoad ?? 0)

            let activityObj = row["activity"] as? [String: Any]
            let linkedActivityId = optCleanString(activityObj, keys: ["activityId", "activity_id"])
                ?? optCleanString(row, keys: ["linkedActivityId", "completedActivityId", "completed_activity_id"])
            let completed = status == "completed" || linkedActivityId != nil

            let planLabel: String? = tpObj.flatMap { tp in
                guard let planTitle = optCleanString(tp, keys: ["planTitle", "plan_title"]) else { return nil }
                let weekIndex = optPositiveInt(tp, "weekIndex") ?? 0
                let totalWeeks = optPositiveInt(tp, "totalWeeks") ?? 0
                if weekIndex > 0 && totalWeeks > 0 {
                    return "\(planTitle) · 第 \(weekIndex)/\(totalWeeks) 周"
                }
                return planTitle
            }

            let summary = CloudPlannedWorkoutSummary(
                id: id,
                dayIso: dayIso,
                title: title,
                workoutId: workoutId,
                estimatedLoad: estLoad,
                durationSeconds: max(0, durationSec),
                completed: completed,
                isRestDay: isRestDay,
                planLabel: planLabel,
                intensityFactor: stepMetrics?.intensityFactor,
                primaryZone: stepMetrics?.primaryZone,
                steps: steps,
                rawStepExecutionError: rawStepExecutionError
            )
            list.append(summary)
            if dayIso == todayIso && !completed && !isRestDay {
                todayRemainingLoad += estLoad
            }
        }

        list.sort { $0.dayIso < $1.dayIso }
        return PlannedWorkoutsParsed(schedule14d: list, todayPlannedRemainingLoad: todayRemainingLoad)
    }

    public static func classifyTrainingStatus(
        tsb: Double?,
        hrv: WellnessBaselineMetric
    ) -> TrainingStatusClassification {
        guard let tsb, tsb.isFinite else {
            return TrainingStatusClassification(
                statusLabel: "积累基线",
                statusTone: "neutral",
                recoveryAdvice: "完成更多训练与恢复记录后，系统将自动生成个人体能状态与恢复区间。"
            )
        }
        let hrvLowFlag = (hrv.todayValue != nil && hrv.normalLow60d != nil && hrv.todayValue! < hrv.normalLow60d!)
        if tsb >= 10.0 && !hrvLowFlag {
            return TrainingStatusClassification(
                statusLabel: "精力充沛",
                statusTone: "ok",
                recoveryAdvice: "体能储备充足、疲劳已充分消退，适合安排高质量阈值或赛段突破测试。"
            )
        }
        if tsb >= 0.0 {
            return TrainingStatusClassification(
                statusLabel: "状态上佳",
                statusTone: "ok",
                recoveryAdvice: hrvLowFlag
                    ? "体能平衡良好，但今日 HRV 略低于个人常态区间，建议热身后根据体感微调强度。"
                    : "体能与恢复处于理想平衡区，可按今日计划稳步推进节奏或甜区训练。"
            )
        }
        if tsb >= -10.0 {
            return TrainingStatusClassification(
                statusLabel: "稳态进阶",
                statusTone: "ok",
                recoveryAdvice: "处于有效刺激区间，保持碳水补给与充足睡眠以稳固近期适应成果。"
            )
        }
        if tsb >= -25.0 {
            return TrainingStatusClassification(
                statusLabel: "轻度疲劳",
                statusTone: "warn",
                recoveryAdvice: "近期训练负荷累积较明显，建议控制强度在有氧恢复区间并优先保证睡眠质量。"
            )
        }
        return TrainingStatusClassification(
            statusLabel: "深度疲劳",
            statusTone: "warn",
            recoveryAdvice: "当前疲劳度较高，建议安排轻松恢复骑或完整休息日，避免过度训练风险。"
        )
    }

    // MARK: - Private helpers

    private static func safeRoundedInt(_ raw: Double, in range: ClosedRange<Int>) -> Int? {
        guard raw.isFinite else { return nil }
        let rounded = raw.rounded()
        guard rounded >= Double(range.lowerBound), rounded <= Double(range.upperBound) else {
            return nil
        }
        return Int(exactly: rounded)
    }

    private static func clampRatio(_ raw: Double) -> Double {
        guard raw.isFinite, raw > 0 else { return 0.55 }
        let clamped = min(max(raw, 0.2), 2.5)
        return (clamped * 10_000.0).rounded() / 10_000.0
    }

    /// Parses a target numeric field strictly by its declared unit (P0):
    /// - `W` / `WATTS`: converts watts using `baselineFtpWatts` (for preview only; raw watts are also preserved).
    /// - `FTP_RATIO`: already a ratio (e.g. `0.75`).
    /// - `%FTP` / `FTP` / default: ALWAYS divides by `100.0` (NEVER treats `1.5%` or `2%` as 1.5x / 2.0x FTP!).
    private static func toFtpRatio(_ obj: [String: Any], key: String, unit: String, baselineFtpWatts: Int) -> Double? {
        guard let num = optFiniteDouble(obj, key), num > 0 else { return nil }
        let upperUnit = unit.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        let ratio: Double
        switch upperUnit {
        case "W", "WATTS":
            ratio = num / Double(min(max(baselineFtpWatts, 80), 500))
        case "FTP_RATIO":
            ratio = num
        default:
            ratio = num / 100.0
        }
        return clampRatio(ratio)
    }

    private static func parsePlannedBodySteps(
        _ rawSteps: [[String: Any]]?,
        baselineFtpWatts: Int
    ) -> [CatalogWorkoutStep] {
        guard let rawSteps, !rawSteps.isEmpty else { return [] }
        var out: [CatalogWorkoutStep] = []
        let limit = min(rawSteps.count, 128)
        for idx in 0..<limit {
            let s = rawSteps[idx]
            guard let durRaw = optFiniteDouble(s, "durationSeconds") ?? optFiniteDouble(s, "duration_seconds"),
                  let dur = safeRoundedInt(durRaw, in: 1...43_200) else {
                continue
            }
            let id = optCleanString(s, keys: ["id"]) ?? "step-\(idx + 1)"
            let rawPhase = (s["phase"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).uppercased() ?? "WORK"
            let phase = ["WARMUP", "WORK", "RECOVERY", "COOLDOWN"].contains(rawPhase) ? rawPhase : "WORK"
            let name = optCleanString(s, keys: ["name"]) ?? {
                switch phase {
                case "WARMUP": return "热身阶段"
                case "RECOVERY": return "恢复阶段"
                case "COOLDOWN": return "冷身阶段"
                default: return "主训练段"
                }
            }()

            let cadObj = (s["cadenceTarget"] as? [String: Any]) ?? (s["cadence_target"] as? [String: Any])
            let cadMin = cadObj.flatMap { optPositiveInt($0, "minRpm") ?? optPositiveInt($0, "min_rpm") }
            let cadMax = cadObj.flatMap { optPositiveInt($0, "maxRpm") ?? optPositiveInt($0, "max_rpm") }

            let targetObj = s["target"] as? [String: Any]
            let targetType = (targetObj?["type"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).uppercased() ?? ""
            let unit = (targetObj?["unit"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty ?? "%FTP"
            let upperUnit = unit.uppercased()
            let isAbsoluteWatts = (upperUnit == "W" || upperUnit == "WATTS")

            var targetPower = 0.0
            var rampStart: Double?
            var rampEnd: Double?
            var targetWatts: Double?
            var rampStartW: Double?
            var rampEndW: Double?
            var modePreset: String? = "erg"

            switch targetType {
            case "FREE":
                targetPower = 0.0
                modePreset = "free_ride"
            case "FIXED":
                if isAbsoluteWatts, let w = targetObj.flatMap({ optFiniteDouble($0, "value") }), w > 0 {
                    targetWatts = w
                }
                targetPower = targetObj.flatMap { toFtpRatio($0, key: "value", unit: unit, baselineFtpWatts: baselineFtpWatts) } ?? 0.65
            case "RAMP":
                if isAbsoluteWatts,
                   let stW = targetObj.flatMap({ optFiniteDouble($0, "start") }),
                   let enW = targetObj.flatMap({ optFiniteDouble($0, "end") }),
                   stW > 0, enW > 0 {
                    rampStartW = stW
                    rampEndW = enW
                    targetWatts = (stW + enW) / 2.0
                }
                let st = targetObj.flatMap { toFtpRatio($0, key: "start", unit: unit, baselineFtpWatts: baselineFtpWatts) } ?? 0.55
                let en = targetObj.flatMap { toFtpRatio($0, key: "end", unit: unit, baselineFtpWatts: baselineFtpWatts) } ?? st
                rampStart = st
                rampEnd = en
                targetPower = (st + en) / 2.0
            case "RANGE":
                if isAbsoluteWatts,
                   let mnW = targetObj.flatMap({ optFiniteDouble($0, "min") }),
                   let mxW = targetObj.flatMap({ optFiniteDouble($0, "max") }),
                   mnW > 0, mxW >= mnW {
                    targetWatts = (mnW + mxW) / 2.0
                }
                let mn = targetObj.flatMap { toFtpRatio($0, key: "min", unit: unit, baselineFtpWatts: baselineFtpWatts) } ?? 0.65
                let mx = targetObj.flatMap { toFtpRatio($0, key: "max", unit: unit, baselineFtpWatts: baselineFtpWatts) } ?? mn
                targetPower = clampRatio((mn + mx) / 2.0)
            case "ZONE":
                let fromZ = min(max(optPositiveInt(targetObj ?? [:], "from") ?? 2, 1), 7)
                let toZ = min(max(optPositiveInt(targetObj ?? [:], "to") ?? fromZ, 1), 7)
                let fromR = zoneFtpMidpoints[fromZ] ?? 0.65
                let toR = zoneFtpMidpoints[toZ] ?? fromR
                targetPower = clampRatio((fromR + toR) / 2.0)
            default:
                if let direct = optFiniteDouble(s, "targetPowerFraction"), direct > 0 {
                    targetPower = clampRatio(direct)
                } else {
                    targetPower = 0.0
                    modePreset = "free_ride"
                }
            }

            out.append(
                CatalogWorkoutStep(
                    id: id,
                    name: name,
                    durationSeconds: dur,
                    targetPowerFraction: targetPower,
                    rampStartFraction: rampStart,
                    rampEndFraction: rampEnd,
                    targetPowerWatts: targetWatts,
                    rampStartWatts: rampStartW,
                    rampEndWatts: rampEndW,
                    modePreset: modePreset,
                    phase: phase,
                    cadenceMinRpm: cadMin,
                    cadenceMaxRpm: cadMax
                )
            )
        }
        return out
    }

    /// Strict execution validator for cloud planned `body.steps` (independent from lenient preview parser).
    /// Rejects >128 steps, non-positive/extreme durations, unsupported units/target types, half-RAMPs,
    /// `%FTP` values outside safe bounds (`20%...250%`, ALWAYS dividing by 100 — never amplifying `1.5%`/`2%`),
    /// and absolute `W` values outside `20...2000 W`.
    private static func validatePlannedBodyStepsForExecution(
        _ rawSteps: [[String: Any]]?,
        baselineFtpWatts: Int
    ) -> String? {
        guard let rawSteps, !rawSteps.isEmpty else { return nil }
        if rawSteps.count > 128 {
            return "排期课程步骤超过 128 段上限，无法安全执行控阻"
        }
        func strictTargetValue(_ obj: [String: Any], key: String, unit: String) -> Double? {
            guard let num = optFiniteDouble(obj, key), num > 0 else { return nil }
            let upperUnit = unit.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
            switch upperUnit {
            case "W", "WATTS":
                guard (20.0...2000.0).contains(num) else { return nil }
                return num
            case "%FTP", "FTP", "":
                let ratio = num / 100.0
                guard ratio.isFinite, (0.20...2.50).contains(ratio) else { return nil }
                return ratio
            case "FTP_RATIO":
                guard (0.20...2.50).contains(num) else { return nil }
                return num
            default:
                return nil
            }
        }

        for (idx, s) in rawSteps.enumerated() {
            guard let durRaw = optFiniteDouble(s, "durationSeconds") ?? optFiniteDouble(s, "duration_seconds"),
                  safeRoundedInt(durRaw, in: 1...43_200) != nil else {
                return "排期课程第 \(idx + 1) 段时长无效，无法安全执行控阻"
            }

            if let targetObj = s["target"] as? [String: Any] {
                let targetType = (targetObj["type"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).uppercased() ?? ""
                let unit = (targetObj["unit"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "%FTP"
                switch targetType {
                case "FREE":
                    continue
                case "FIXED":
                    guard strictTargetValue(targetObj, key: "value", unit: unit) != nil else {
                        return "排期课程第 \(idx + 1) 段目标功率超出安全范围，无法开启控阻"
                    }
                case "RAMP":
                    guard strictTargetValue(targetObj, key: "start", unit: unit) != nil,
                          strictTargetValue(targetObj, key: "end", unit: unit) != nil else {
                        return "排期课程第 \(idx + 1) 段渐进功率目标不完整或超出安全范围，无法开启控阻"
                    }
                case "RANGE":
                    guard let lo = strictTargetValue(targetObj, key: "min", unit: unit),
                          let hi = strictTargetValue(targetObj, key: "max", unit: unit),
                          lo <= hi else {
                        return "排期课程第 \(idx + 1) 段区间目标无效，无法安全执行控阻"
                    }
                case "ZONE":
                    guard let fromZ = optPositiveInt(targetObj, "from"), (1...7).contains(fromZ) else {
                        return "排期课程第 \(idx + 1) 段区间编号无效，无法安全执行控阻"
                    }
                    if let toZ = optPositiveInt(targetObj, "to"), !(fromZ...7).contains(toZ) {
                        return "排期课程第 \(idx + 1) 段区间编号无效，无法安全执行控阻"
                    }
                default:
                    return "排期课程第 \(idx + 1) 段目标类型不受支持，无法安全执行控阻"
                }
            } else if let direct = optFiniteDouble(s, "targetPowerFraction"), (0.20...2.50).contains(direct) {
                continue
            } else {
                return "排期课程第 \(idx + 1) 段缺少有效功率目标，无法安全执行控阻"
            }
        }
        return nil
    }

    private static func computeStepMetrics(_ steps: [CatalogWorkoutStep]) -> ComputedStepMetrics? {
        guard !steps.isEmpty else { return nil }
        var totalSeconds = 0
        var weightedPow4 = 0.0
        var zoneSeconds = Array(repeating: 0, count: 8)
        let hasWorkPhase = steps.contains { $0.phase == "WORK" }

        for st in steps {
            let dur = max(1, st.durationSeconds)
            let meanRatio: Double
            if st.modePreset == "free_ride" && st.targetPowerFraction <= 0 {
                meanRatio = 0.55
            } else if let rs = st.rampStartFraction, let re = st.rampEndFraction {
                meanRatio = (rs + re) / 2.0
            } else if st.targetPowerFraction > 0 {
                meanRatio = st.targetPowerFraction
            } else {
                meanRatio = 0.55
            }
            totalSeconds += dur
            weightedPow4 += Double(dur) * pow(meanRatio, 4.0)
            let z = zoneForRatio(meanRatio)
            if st.phase == "WORK" || !hasWorkPhase {
                zoneSeconds[z] += dur
            }
        }
        guard totalSeconds > 0 else { return nil }
        let intensityFactor = (pow(weightedPow4 / Double(totalSeconds), 0.25) * 100.0).rounded() / 100.0
        let rawLoad = (Double(totalSeconds) / 3600.0) * intensityFactor * intensityFactor * 100.0
        let estimatedLoad = max(1, safeRoundedInt(rawLoad, in: 0...100_000) ?? 1)
        var bestZone = zoneForRatio(intensityFactor)
        var bestDur = -1
        for z in 1...7 where zoneSeconds[z] > bestDur {
            bestDur = zoneSeconds[z]
            bestZone = z
        }
        return ComputedStepMetrics(
            durationSeconds: totalSeconds,
            intensityFactor: intensityFactor,
            estimatedLoad: estimatedLoad,
            primaryZone: bestZone
        )
    }

    private static func zoneForRatio(_ ratio: Double) -> Int {
        if ratio < 0.56 { return 1 }
        if ratio < 0.76 { return 2 }
        if ratio < 0.90 { return 3 }
        if ratio < 1.05 { return 4 }
        if ratio < 1.20 { return 5 }
        if ratio < 1.50 { return 6 }
        return 7
    }

    private static func buildBaseline(todayValue: Double?, last7d: [Double], all60d: [Double]) -> WellnessBaselineMetric {
        let avg7 = last7d.isEmpty ? nil : round1(last7d.reduce(0, +) / Double(last7d.count))
        let sorted = all60d.sorted()
        let low: Double?
        let high: Double?
        if sorted.count >= 5 {
            low = round1(percentile(sorted, q: 0.10))
            high = round1(percentile(sorted, q: 0.90))
        } else if sorted.count >= 2 {
            low = round1(sorted.first!)
            high = round1(sorted.last!)
        } else {
            low = nil
            high = nil
        }
        return WellnessBaselineMetric(
            todayValue: todayValue.map(round1),
            avg7d: avg7,
            normalLow60d: low,
            normalHigh60d: high,
            sampleCount60d: sorted.count
        )
    }

    private static func percentile(_ sorted: [Double], q: Double) -> Double {
        guard !sorted.isEmpty else { return 0 }
        let idx = Double(sorted.count - 1) * min(max(q, 0.0), 1.0)
        let lo = min(max(Int(floor(idx)), 0), sorted.count - 1)
        let hi = min(max(lo + 1, 0), sorted.count - 1)
        let frac = idx - Double(lo)
        return sorted[lo] + (sorted[hi] - sorted[lo]) * frac
    }

    private static func round1(_ v: Double) -> Double {
        (v * 10.0).rounded() / 10.0
    }

    private static func optFiniteDouble(_ obj: [String: Any], _ key: String) -> Double? {
        guard let raw = obj[key], !(raw is NSNull) else { return nil }
        if let n = raw as? NSNumber {
            // Avoid accidentally converting JSON booleans to 0.0 / 1.0
            if CFGetTypeID(n) == CFBooleanGetTypeID() { return nil }
            let d = n.doubleValue
            return d.isFinite ? d : nil
        }
        if let s = raw as? String, let d = Double(s.trimmingCharacters(in: .whitespacesAndNewlines)), d.isFinite {
            return d
        }
        return nil
    }

    private static func optPositiveInt(_ obj: [String: Any], _ key: String) -> Int? {
        guard let d = optFiniteDouble(obj, key) else { return nil }
        return safeRoundedInt(d, in: 1...1_000_000)
    }

    private static func optCleanString(_ obj: [String: Any]?, keys: [String]) -> String? {
        guard let obj else { return nil }
        for k in keys {
            guard let raw = obj[k] as? String else { continue }
            let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty && trimmed.caseInsensitiveCompare("null") != .orderedSame {
                return trimmed
            }
        }
        return nil
    }

    private static func isoDayNumber(_ iso: String) -> Int? {
        let parts = iso.split(separator: "-")
        guard parts.count == 3,
              let y = Int(parts[0]),
              let m = Int(parts[1]),
              let d = Int(parts[2]) else {
            return nil
        }
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(secondsFromGMT: 0)!
        guard let date = cal.date(from: DateComponents(year: y, month: m, day: d)) else { return nil }
        return Int(floor(date.timeIntervalSince1970 / 86_400.0))
    }
}

private extension String {
    var nilIfEmpty: String? { isEmpty ? nil : self }
}
