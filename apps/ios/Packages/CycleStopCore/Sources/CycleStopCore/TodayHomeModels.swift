import Foundation

public enum TodayScenarioState: String, Sendable, Equatable {
    case scheduledPlans
    case restDay
    case unscheduledFree
    case postRideCompleted
    case offlineOrGuest
}

public struct TodaySessionCardItem: Sendable, Equatable, Identifiable {
    public let id: String
    public let title: String
    public let durationSeconds: Int
    public let estimatedLoad: Int
    public let workoutId: String?
    public let completed: Bool
    public let isRestDay: Bool
    public let sourceLabel: String
    public let intensityFactor: Double?
    public let primaryZone: Int?
    public let steps: [CatalogWorkoutStep]
    public let rawStepExecutionError: String?

    public init(
        id: String,
        title: String,
        durationSeconds: Int,
        estimatedLoad: Int,
        workoutId: String? = nil,
        completed: Bool = false,
        isRestDay: Bool = false,
        sourceLabel: String = "今日已排期",
        intensityFactor: Double? = nil,
        primaryZone: Int? = nil,
        steps: [CatalogWorkoutStep] = [],
        rawStepExecutionError: String? = nil
    ) {
        self.id = id
        self.title = title
        self.durationSeconds = durationSeconds
        self.estimatedLoad = estimatedLoad
        self.workoutId = workoutId
        self.completed = completed
        self.isRestDay = isRestDay
        self.sourceLabel = sourceLabel
        self.intensityFactor = intensityFactor
        self.primaryZone = primaryZone
        self.steps = steps
        self.rawStepExecutionError = rawStepExecutionError
    }
}

public struct SevenDayAnchorItem: Sendable, Equatable, Identifiable {
    public let dayIso: String
    public let month: Int
    public let dayOfMonth: Int
    public let weekdayLabelZh: String
    public let isToday: Bool
    public let totalLoad: Int
    public let plannedCount: Int
    public let isRestDay: Bool
    public let allCompleted: Bool
    public let primaryTitle: String?
    public let primaryDurationMinutes: Int

    public var id: String { dayIso }
}

public struct TodayStatusSnapshot: Sendable, Equatable, Codable {
    public static let currentCacheSchemaVersion = 2

    public let cacheSchemaVersion: Int
    public let fetchedAtEpochMs: Int64
    public let fromOfflineCache: Bool
    public let ctl: Double?
    public let atl: Double?
    public let tsb: Double?
    public let tsbPercent: Double?
    public let statusLabel: String
    public let statusTone: String
    public let recoveryAdvice: String
    public let todayRiddenLoad: Int
    public let todayPlannedRemainingLoad: Int
    public let hrv: WellnessBaselineMetric
    public let rhr: WellnessBaselineMetric
    public let sleepTodaySeconds: Int?
    public let sleep7dAvgSeconds: Int?
    public let latestWeightKg: Double?
    public let schedule14d: [CloudPlannedWorkoutSummary]

    public init(
        cacheSchemaVersion: Int = TodayStatusSnapshot.currentCacheSchemaVersion,
        fetchedAtEpochMs: Int64 = 0,
        fromOfflineCache: Bool = false,
        ctl: Double? = nil,
        atl: Double? = nil,
        tsb: Double? = nil,
        tsbPercent: Double? = nil,
        statusLabel: String = "积累基线",
        statusTone: String = "neutral",
        recoveryAdvice: String = "完成更多训练与恢复记录后，系统将自动生成个人体能状态与恢复区间。",
        todayRiddenLoad: Int = 0,
        todayPlannedRemainingLoad: Int = 0,
        hrv: WellnessBaselineMetric = WellnessBaselineMetric(),
        rhr: WellnessBaselineMetric = WellnessBaselineMetric(),
        sleepTodaySeconds: Int? = nil,
        sleep7dAvgSeconds: Int? = nil,
        latestWeightKg: Double? = nil,
        schedule14d: [CloudPlannedWorkoutSummary] = []
    ) {
        self.cacheSchemaVersion = cacheSchemaVersion
        self.fetchedAtEpochMs = fetchedAtEpochMs
        self.fromOfflineCache = fromOfflineCache
        self.ctl = ctl
        self.atl = atl
        self.tsb = tsb
        self.tsbPercent = tsbPercent
        self.statusLabel = statusLabel
        self.statusTone = statusTone
        self.recoveryAdvice = recoveryAdvice
        self.todayRiddenLoad = todayRiddenLoad
        self.todayPlannedRemainingLoad = todayPlannedRemainingLoad
        self.hrv = hrv
        self.rhr = rhr
        self.sleepTodaySeconds = sleepTodaySeconds
        self.sleep7dAvgSeconds = sleep7dAvgSeconds
        self.latestWeightKg = latestWeightKg
        self.schedule14d = schedule14d
    }

    private enum CodingKeys: String, CodingKey {
        case cacheSchemaVersion, fetchedAtEpochMs, fromOfflineCache, ctl, atl, tsb, tsbPercent
        case statusLabel, statusTone, recoveryAdvice, todayRiddenLoad, todayPlannedRemainingLoad
        case hrv, rhr, sleepTodaySeconds, sleep7dAvgSeconds, latestWeightKg, schedule14d
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        cacheSchemaVersion = try c.decodeIfPresent(Int.self, forKey: .cacheSchemaVersion) ?? 1
        fetchedAtEpochMs = try c.decodeIfPresent(Int64.self, forKey: .fetchedAtEpochMs) ?? 0
        fromOfflineCache = try c.decodeIfPresent(Bool.self, forKey: .fromOfflineCache) ?? false
        ctl = try c.decodeIfPresent(Double.self, forKey: .ctl)
        atl = try c.decodeIfPresent(Double.self, forKey: .atl)
        tsb = try c.decodeIfPresent(Double.self, forKey: .tsb)
        tsbPercent = try c.decodeIfPresent(Double.self, forKey: .tsbPercent)
        statusLabel = try c.decodeIfPresent(String.self, forKey: .statusLabel) ?? "积累基线"
        statusTone = try c.decodeIfPresent(String.self, forKey: .statusTone) ?? "neutral"
        recoveryAdvice = try c.decodeIfPresent(String.self, forKey: .recoveryAdvice)
            ?? "完成更多训练与恢复记录后，系统将自动生成个人体能状态与恢复区间。"
        todayRiddenLoad = try c.decodeIfPresent(Int.self, forKey: .todayRiddenLoad) ?? 0
        todayPlannedRemainingLoad = try c.decodeIfPresent(Int.self, forKey: .todayPlannedRemainingLoad) ?? 0
        hrv = try c.decodeIfPresent(WellnessBaselineMetric.self, forKey: .hrv) ?? WellnessBaselineMetric()
        rhr = try c.decodeIfPresent(WellnessBaselineMetric.self, forKey: .rhr) ?? WellnessBaselineMetric()
        sleepTodaySeconds = try c.decodeIfPresent(Int.self, forKey: .sleepTodaySeconds)
        sleep7dAvgSeconds = try c.decodeIfPresent(Int.self, forKey: .sleep7dAvgSeconds)
        latestWeightKg = try c.decodeIfPresent(Double.self, forKey: .latestWeightKg)
        schedule14d = try c.decodeIfPresent([CloudPlannedWorkoutSummary].self, forKey: .schedule14d) ?? []
    }

    /// Strictly decodes `today-status-cache.json` and rejects any legacy 805/pre-v2 cache snapshot
    /// (`cacheSchemaVersion != 2` or containing any pre-v2 planned workout summary) so stale amplified
    /// `%FTP` / pre-baked `W` ratios can NEVER be loaded into `scheduledPlans`.
    public static func decodeValidatedCacheSnapshot(from data: Data) -> TodayStatusSnapshot? {
        guard let snap = try? JSONDecoder().decode(TodayStatusSnapshot.self, from: data),
              snap.cacheSchemaVersion == currentCacheSchemaVersion,
              snap.schedule14d.allSatisfy({ $0.executionSchemaVersion == CloudPlannedWorkoutSummary.currentExecutionSchemaVersion }) else {
            return nil
        }
        return TodayStatusSnapshot(
            cacheSchemaVersion: snap.cacheSchemaVersion,
            fetchedAtEpochMs: snap.fetchedAtEpochMs,
            fromOfflineCache: true,
            ctl: snap.ctl,
            atl: snap.atl,
            tsb: snap.tsb,
            tsbPercent: snap.tsbPercent,
            statusLabel: snap.statusLabel,
            statusTone: snap.statusTone,
            recoveryAdvice: snap.recoveryAdvice,
            todayRiddenLoad: snap.todayRiddenLoad,
            todayPlannedRemainingLoad: snap.todayPlannedRemainingLoad,
            hrv: snap.hrv,
            rhr: snap.rhr,
            sleepTodaySeconds: snap.sleepTodaySeconds,
            sleep7dAvgSeconds: snap.sleep7dAvgSeconds,
            latestWeightKg: snap.latestWeightKg,
            schedule14d: snap.schedule14d
        )
    }

    public func formatTsbValue(asPercent: Bool = false) -> String {
        if asPercent, let pct = tsbPercent, pct.isFinite, abs(pct) <= 10_000 {
            let rounded = Int(pct.rounded())
            return rounded > 0 ? "+\(rounded)%" : "\(rounded)%"
        }
        guard let tsb, tsb.isFinite, abs(tsb) <= 10_000 else { return "—" }
        let rounded = Int(tsb.rounded())
        return rounded > 0 ? "+\(rounded)" : "\(rounded)"
    }
}

public enum TodayHomeModel {
    public static func formatHomeEyebrowDate(date: Date = Date(), calendar: Calendar = .current) -> String {
        let month = calendar.component(.month, from: date)
        let day = calendar.component(.day, from: date)
        let weekday = calendar.component(.weekday, from: date)
        let isoWeek = Calendar(identifier: .iso8601).component(.weekOfYear, from: date)
        let weekZh: String
        switch weekday {
        case 2: weekZh = "周一"
        case 3: weekZh = "周二"
        case 4: weekZh = "周三"
        case 5: weekZh = "周四"
        case 6: weekZh = "周五"
        case 7: weekZh = "周六"
        default: weekZh = "周日"
        }
        return "\(month)月\(day)日 · \(weekZh) · 第 \(isoWeek) 周"
    }

    public static func isoDateString(from date: Date = Date(), calendar: Calendar = .current) -> String {
        let comps = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", comps.year ?? 2026, comps.month ?? 1, comps.day ?? 1)
    }

    public static func buildTodaySessions(
        todaySnapshot: TodayStatusSnapshot?,
        todayIso: String
    ) -> [TodaySessionCardItem] {
        guard let cloudToday = todaySnapshot?.schedule14d.filter({ $0.dayIso == todayIso }),
              !cloudToday.isEmpty else {
            return []
        }
        return cloudToday.map { item in
            let source = item.planLabel
                ?? (todaySnapshot?.fromOfflineCache == true ? "离线缓存排期" : "今日已排期")
            return TodaySessionCardItem(
                id: item.id,
                title: item.title,
                durationSeconds: item.durationSeconds,
                estimatedLoad: item.estimatedLoad,
                workoutId: item.workoutId,
                completed: item.completed,
                isRestDay: item.isRestDay,
                sourceLabel: source,
                intensityFactor: item.intensityFactor,
                primaryZone: item.primaryZone,
                steps: item.steps,
                rawStepExecutionError: item.executionSchemaVersion < CloudPlannedWorkoutSummary.currentExecutionSchemaVersion
                    ? (item.rawStepExecutionError ?? "检测到旧版离线排期缓存，请联网刷新今日日程后再开启控阻")
                    : item.rawStepExecutionError
            )
        }
    }

    public static func resolveScenario(
        todaySessions: [TodaySessionCardItem],
        hasPendingUploadRide: Bool,
        isOnline: Bool,
        isAuthenticated: Bool
    ) -> TodayScenarioState {
        if hasPendingUploadRide { return .postRideCompleted }
        if !todaySessions.isEmpty {
            if todaySessions.allSatisfy(\.isRestDay) { return .restDay }
            let workouts = todaySessions.filter { !$0.isRestDay }
            if !workouts.isEmpty && workouts.allSatisfy(\.completed) { return .postRideCompleted }
            return .scheduledPlans
        }
        if !isOnline || !isAuthenticated { return .offlineOrGuest }
        return .unscheduledFree
    }

    /// Resolves a cloud planned session into a full `CatalogWorkout` so the Today waveform
    /// and Launch sheet always render real power steps, duration, and load (never `1 分钟 · 负荷 0`),
    /// while tagging `executionSource` honestly so display-only placeholders can NEVER drive ERG control
    /// and custom planned steps are NEVER silently overridden by a same-ID bundled workout.
    public static func resolveDisplayWorkout(
        session: TodaySessionCardItem,
        catalogWorkouts: [CatalogWorkout]
    ) -> CatalogWorkout {
        if let wid = session.workoutId,
           let matched = catalogWorkouts.first(where: { $0.id == wid }) {
            let hasPlannedCustomSteps = !session.steps.isEmpty || session.rawStepExecutionError != nil
            let steps = session.steps.isEmpty ? matched.steps : session.steps
            let dur = session.durationSeconds > 0 ? session.durationSeconds : matched.durationSeconds
            let load = session.estimatedLoad > 0 ? session.estimatedLoad : matched.loadPoints
            let execSource: WorkoutExecutionSource = hasPlannedCustomSteps
                ? .plannedCustomSteps
                : matched.executionSource
            let execError: String? = hasPlannedCustomSteps
                ? session.rawStepExecutionError
                : matched.executionValidationError
            return CatalogWorkout(
                id: matched.id,
                title: session.title.isEmpty ? matched.title : session.title,
                category: matched.category,
                description: matched.description,
                durationSeconds: max(60, dur),
                loadPoints: max(0, load),
                intensityFactor: session.intensityFactor ?? matched.intensityFactor,
                primaryZone: session.primaryZone ?? matched.primaryZone,
                primarySectionId: matched.primarySectionId,
                sections: matched.sections,
                goldenTier: matched.goldenTier,
                groupLabel: matched.groupLabel,
                recommendedTrainerMode: matched.recommendedTrainerMode,
                difficultyLevel: matched.difficultyLevel,
                keyStructure: matched.keyStructure,
                collections: matched.collections,
                steps: steps,
                executionSource: execSource,
                executionValidationError: execError
            )
        }

        let resolvedSteps: [CatalogWorkoutStep]
        let execSource: WorkoutExecutionSource
        let execError: String?
        if !session.steps.isEmpty {
            resolvedSteps = session.steps
            execSource = .plannedCustomSteps
            execError = session.rawStepExecutionError
        } else {
            let totalSec = min(max(900, session.durationSeconds), 604_800)
            let warm = max(180, Int(Double(totalSec) * 0.15))
            let cool = max(180, Int(Double(totalSec) * 0.15))
            let work = max(300, totalSec - warm - cool)
            let targetRatio = (session.intensityFactor.flatMap { $0.isFinite && (0.2...2.5).contains($0) ? $0 : nil }) ?? 0.78
            resolvedSteps = [
                CatalogWorkoutStep(id: "s-warm", name: "热身", durationSeconds: warm, targetPowerFraction: 0.55, rampStartFraction: 0.45, rampEndFraction: 0.65, phase: "WARMUP"),
                CatalogWorkoutStep(id: "s-work", name: "主训练段", durationSeconds: work, targetPowerFraction: targetRatio, phase: "WORK"),
                CatalogWorkoutStep(id: "s-cool", name: "冷身", durationSeconds: cool, targetPowerFraction: 0.50, rampStartFraction: 0.60, rampEndFraction: 0.42, phase: "COOLDOWN")
            ]
            // Empty planned workout (`body.steps == []`) uses synthetic preview steps for card display ONLY;
            // NEVER permit `.displayPlaceholderOnly` to dispatch ERG/SIM hardware control!
            execSource = .displayPlaceholderOnly
            execError = session.rawStepExecutionError
        }

        let resolvedDur = min(
            session.durationSeconds > 0
                ? session.durationSeconds
                : resolvedSteps.reduce(0) { $0 + $1.durationSeconds },
            604_800
        )
        let resolvedIf = (session.intensityFactor.flatMap { $0.isFinite && (0.0...5.0).contains($0) ? $0 : nil }) ?? 0.78
        let rawDerivedLoad = (Double(resolvedDur) / 3600.0) * resolvedIf * resolvedIf * 100.0
        let safeDerivedLoad = (rawDerivedLoad.isFinite && rawDerivedLoad >= 0 && rawDerivedLoad <= 100_000)
            ? max(1, Int(rawDerivedLoad.rounded()))
            : 1
        let resolvedLoad = session.estimatedLoad > 0 ? session.estimatedLoad : safeDerivedLoad

        return CatalogWorkout(
            id: session.workoutId ?? session.id,
            title: session.title,
            category: "PLANNED",
            durationSeconds: max(60, resolvedDur),
            loadPoints: resolvedLoad,
            intensityFactor: resolvedIf,
            primaryZone: session.primaryZone ?? 3,
            steps: resolvedSteps,
            executionSource: execSource,
            executionValidationError: execError
        )
    }

    public static func buildSevenDayStrip(
        todaySnapshot: TodayStatusSnapshot?,
        todayDate: Date = Date(),
        calendar: Calendar = .current
    ) -> [SevenDayAnchorItem] {
        let cloudByDay = Dictionary(grouping: todaySnapshot?.schedule14d ?? [], by: \.dayIso)
        return (0..<7).map { offset in
            let date = calendar.date(byAdding: .day, value: offset, to: todayDate) ?? todayDate
            let iso = isoDateString(from: date, calendar: calendar)
            let month = calendar.component(.month, from: date)
            let dayOfMonth = calendar.component(.day, from: date)
            let weekday = calendar.component(.weekday, from: date)
            let weekdayLabel = offset == 0 ? "今天" : shortWeekdayZh(weekday)

            let items = cloudByDay[iso] ?? []
            let active = items.filter { !$0.isRestDay }
            let lead = active.first ?? items.first
            let leadTitle: String? = {
                guard let lead else { return nil }
                return active.count > 1 ? "\(lead.title) 等\(active.count)节" : lead.title
            }()
            let durMin = active.reduce(0) { $0 + max(0, $1.durationSeconds) } / 60

            return SevenDayAnchorItem(
                dayIso: iso,
                month: month,
                dayOfMonth: dayOfMonth,
                weekdayLabelZh: weekdayLabel,
                isToday: offset == 0,
                totalLoad: active.reduce(0) { $0 + max(0, $1.estimatedLoad) },
                plannedCount: active.count,
                isRestDay: active.isEmpty && items.contains(where: \.isRestDay),
                allCompleted: !active.isEmpty && active.allSatisfy(\.completed),
                primaryTitle: leadTitle,
                primaryDurationMinutes: durMin
            )
        }
    }

    private static func shortWeekdayZh(_ weekday: Int) -> String {
        switch weekday {
        case 2: return "周一"
        case 3: return "周二"
        case 4: return "周三"
        case 5: return "周四"
        case 6: return "周五"
        case 7: return "周六"
        default: return "周日"
        }
    }
}
