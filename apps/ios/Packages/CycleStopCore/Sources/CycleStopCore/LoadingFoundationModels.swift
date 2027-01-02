import Foundation

public enum CycleKit3dLoadingStageId: String, Sendable, Equatable, CaseIterable, Codable {
    case boot = "boot"
    case gpuInit = "gpu_init"
    case worldAndRider = "world_and_rider"
    case materialsAndBatch = "materials_and_batch"
    case pipelineCompile = "pipeline_compile"
    case shadowReflection = "shadow_reflection"
    case firstFrame = "first_frame"

    public var progressRange: (Double, Double) {
        switch self {
        case .boot: return (0.00, 0.10)
        case .gpuInit: return (0.10, 0.15)
        case .worldAndRider: return (0.15, 0.38)
        case .materialsAndBatch: return (0.38, 0.52)
        case .pipelineCompile: return (0.52, 0.84)
        case .shadowReflection: return (0.84, 0.94)
        case .firstFrame: return (0.94, 1.00)
        }
    }

    public var defaultLabelZh: String {
        switch self {
        case .boot: return "正在准备 3D 视口…"
        case .gpuInit: return "正在初始化图形设备…"
        case .worldAndRider: return "正在加载赛道地形与车手…"
        case .materialsAndBatch: return "正在构建材质与沿途景物…"
        case .pipelineCompile: return "正在预编译沿途光影…"
        case .shadowReflection: return "正在预热阴影与反射通道…"
        case .firstFrame: return "正在提交首帧画面…"
        }
    }
}

public struct CycleKit3dLoadingStatus: Sendable, Equatable {
    public let generation: Int
    public let stage: CycleKit3dLoadingStageId
    public let stageProgress: Double
    public let overallProgress: Double
    public let labelZh: String
    public let elapsedMs: Int

    public init(
        generation: Int,
        stage: CycleKit3dLoadingStageId,
        stageProgress: Double,
        overallProgress: Double,
        labelZh: String,
        elapsedMs: Int
    ) {
        self.generation = generation
        self.stage = stage
        self.stageProgress = min(max(stageProgress.isFinite ? stageProgress : 0, 0), 1)
        self.overallProgress = min(max(overallProgress.isFinite ? overallProgress : 0, 0), 1)
        let trimmed = labelZh.trimmingCharacters(in: .whitespacesAndNewlines)
        self.labelZh = trimmed.isEmpty ? stage.defaultLabelZh : trimmed
        self.elapsedMs = max(0, elapsedMs)
    }

    public static func parse(from obj: [String: Any]) -> CycleKit3dLoadingStatus? {
        guard (obj["type"] as? String) == "loading_status",
              let rawStage = obj["stage"] as? String,
              let stage = CycleKit3dLoadingStageId(rawValue: rawStage) else {
            return nil
        }
        let gen = (obj["generation"] as? NSNumber)?.intValue ?? 1
        let stageProg = (obj["stageProgress"] as? NSNumber)?.doubleValue ?? 0
        let overall = (obj["overallProgress"] as? NSNumber)?.doubleValue
            ?? (stage.progressRange.0 + (stage.progressRange.1 - stage.progressRange.0) * min(max(stageProg, 0), 1))
        let label = (obj["labelZh"] as? String) ?? stage.defaultLabelZh
        let elapsed = (obj["elapsedMs"] as? NSNumber)?.intValue ?? 0
        return CycleKit3dLoadingStatus(
            generation: gen,
            stage: stage,
            stageProgress: stageProg,
            overallProgress: overall,
            labelZh: label,
            elapsedMs: elapsed
        )
    }

    /// Enforces strictly non-decreasing `overallProgress` within the same generation.
    public func mergedMonotonically(withPrevious previous: CycleKit3dLoadingStatus?) -> CycleKit3dLoadingStatus {
        guard let previous, previous.generation == generation else {
            return self
        }
        if overallProgress >= previous.overallProgress {
            return self
        }
        return CycleKit3dLoadingStatus(
            generation: generation,
            stage: stage,
            stageProgress: stageProgress,
            overallProgress: previous.overallProgress,
            labelZh: labelZh,
            elapsedMs: max(elapsedMs, previous.elapsedMs)
        )
    }
}

public enum CycleKit3dExpectedLoadTier: String, Sendable, Equatable, Codable {
    case fast = "fast"
    case standard = "standard"
    case coldHeavy = "cold_heavy"
}

public enum CycleKit3dCacheWarmth: String, Sendable, Equatable, Codable {
    case cold = "cold"
    case warm = "warm"
}

public enum CycleKit3dSceneComplexity: String, Sendable, Equatable, Codable {
    case light = "light"
    case medium = "medium"
    case heavy = "heavy"
}

public struct CycleKit3dLoadExpectationSignal: Sendable, Equatable {
    public let expectedLoadTier: CycleKit3dExpectedLoadTier
    public let estimatedMinMs: Int
    public let estimatedMaxMs: Int
    public let cacheWarmth: CycleKit3dCacheWarmth
    public let sceneComplexity: CycleKit3dSceneComplexity
    public let reasons: [String]

    public init(
        expectedLoadTier: CycleKit3dExpectedLoadTier,
        estimatedMinMs: Int,
        estimatedMaxMs: Int,
        cacheWarmth: CycleKit3dCacheWarmth,
        sceneComplexity: CycleKit3dSceneComplexity,
        reasons: [String]
    ) {
        self.expectedLoadTier = expectedLoadTier
        self.estimatedMinMs = estimatedMinMs
        self.estimatedMaxMs = estimatedMaxMs
        self.cacheWarmth = cacheWarmth
        self.sceneComplexity = sceneComplexity
        self.reasons = reasons
    }
}

public enum CycleKit3dLoadingPhase: String, Sendable, Equatable {
    case phase1Intro = "phase1_intro"
    case phase2Progress = "phase2_progress"
    case phase3Briefing = "phase3_briefing"
}

public struct CycleKit3dLoadingStateMachineSnapshot: Sendable, Equatable {
    public let phase: CycleKit3dLoadingPhase
    public let showProgressBar: Bool
    public let showRouteBriefing: Bool
    public let showMinimalEscape: Bool
    public let canRevealNow: Bool
}

public struct CycleKit3dLoadingHistorySnapshot: Sendable, Equatable, Codable {
    public var warmKeys: [String]
    public var emaBySceneKey: [String: Int]
    public var samplesBySceneKey: [String: [Int]]

    public init(
        warmKeys: [String] = [],
        emaBySceneKey: [String: Int] = [:],
        samplesBySceneKey: [String: [Int]] = [:]
    ) {
        self.warmKeys = warmKeys
        self.emaBySceneKey = emaBySceneKey
        self.samplesBySceneKey = samplesBySceneKey
    }
}

public enum CycleKit3dLoadingFoundation {
    public static let fastMinHoldMs: Int = 600
    public static let phase1EndMs: Int = 2_000
    public static let phase3DefaultStartMs: Int = 8_000
    public static let phase3ColdHeavyStartMs: Int = 3_500
    public static let escapeHatchStartMs: Int = 15_000
    public static let hardBudgetMs: Int = 20_000

    public static func buildShaderWarmKey(
        appBuild: String,
        osVersion: String,
        gpuTier: String,
        worldId: String,
        qualityKey: String
    ) -> String {
        func clean(_ raw: String) -> String {
            let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            if trimmed.isEmpty { return "unknown" }
            return trimmed.replacingOccurrences(of: ":", with: "_").replacingOccurrences(of: " ", with: "_")
        }
        return [appBuild, osVersion, gpuTier, worldId, qualityKey].map(clean).joined(separator: ":")
    }

    public static func buildSceneQualityKey(worldId: String, qualityKey: String) -> String {
        "\(worldId.trimmingCharacters(in: .whitespacesAndNewlines)):\(qualityKey.trimmingCharacters(in: .whitespacesAndNewlines))"
    }

    public static func inferSceneComplexity(
        totalTrackMeters: Double?,
        hasHeavyVisuals: Bool
    ) -> CycleKit3dSceneComplexity {
        let track = totalTrackMeters ?? 0
        if hasHeavyVisuals || track >= 30_000 { return .heavy }
        if track >= 12_000 { return .medium }
        return .light
    }

    public static func predictExpectation(
        sceneComplexity: CycleKit3dSceneComplexity,
        cacheWarmth: CycleKit3dCacheWarmth,
        isLowRamDevice: Bool = false,
        isMobile: Bool = true,
        hasHeavyVisuals: Bool = false,
        effectiveEngine: String = "webgpu",
        emaStartupMs: Int? = nil
    ) -> CycleKit3dLoadExpectationSignal {
        var reasons: [String] = []
        if cacheWarmth == .cold { reasons.append("COLD_SHADER_CACHE") }
        if sceneComplexity == .heavy { reasons.append("HEAVY_SCENE") }
        if hasHeavyVisuals { reasons.append("HEAVY_VISUAL_EFFECTS") }
        if isLowRamDevice { reasons.append("LOW_RAM_DEVICE") }
        if effectiveEngine != "webgpu" { reasons.append("ENGINE_\(effectiveEngine.uppercased())") }
        if let ema = emaStartupMs {
            if ema > 7_500 { reasons.append("HIGH_EMA_STARTUP") }
            else if ema <= 3_500 { reasons.append("FAST_EMA_STARTUP") }
        }

        let isColdHeavy =
            (cacheWarmth == .cold && sceneComplexity == .heavy && (isMobile || hasHeavyVisuals)) ||
            (isLowRamDevice && sceneComplexity == .heavy) ||
            ((emaStartupMs ?? 0) > 7_500) ||
            (isMobile && cacheWarmth == .cold && hasHeavyVisuals)

        if isColdHeavy {
            return CycleKit3dLoadExpectationSignal(
                expectedLoadTier: .coldHeavy,
                estimatedMinMs: 8_000,
                estimatedMaxMs: 14_000,
                cacheWarmth: cacheWarmth,
                sceneComplexity: sceneComplexity,
                reasons: reasons
            )
        }

        let isFast =
            (cacheWarmth == .warm && !isLowRamDevice && sceneComplexity == .light) ||
            (emaStartupMs != nil && emaStartupMs! <= 3_500 && !hasHeavyVisuals)

        if isFast {
            return CycleKit3dLoadExpectationSignal(
                expectedLoadTier: .fast,
                estimatedMinMs: 1_000,
                estimatedMaxMs: 3_500,
                cacheWarmth: cacheWarmth,
                sceneComplexity: sceneComplexity,
                reasons: reasons
            )
        }

        return CycleKit3dLoadExpectationSignal(
            expectedLoadTier: .standard,
            estimatedMinMs: 3_500,
            estimatedMaxMs: 8_000,
            cacheWarmth: cacheWarmth,
            sceneComplexity: sceneComplexity,
            reasons: reasons
        )
    }

    public static func resolveStateMachine(
        elapsedMs: Int,
        expectedLoadTier: CycleKit3dExpectedLoadTier,
        isReady: Bool
    ) -> CycleKit3dLoadingStateMachineSnapshot {
        let elapsed = max(0, elapsedMs)
        let phase3Start = expectedLoadTier == .coldHeavy ? phase3ColdHeavyStartMs : phase3DefaultStartMs
        let phase: CycleKit3dLoadingPhase
        if elapsed >= phase3Start {
            phase = .phase3Briefing
        } else if elapsed >= phase1EndMs {
            phase = .phase2Progress
        } else {
            phase = .phase1Intro
        }
        return CycleKit3dLoadingStateMachineSnapshot(
            phase: phase,
            showProgressBar: phase != .phase1Intro,
            showRouteBriefing: phase == .phase3Briefing,
            showMinimalEscape: elapsed >= escapeHatchStartMs,
            canRevealNow: isReady && elapsed >= fastMinHoldMs
        )
    }

    public static func stepAsymptoticDisplayProgress(
        currentDisplay: Double,
        realStatus: CycleKit3dLoadingStatus?,
        isReady: Bool
    ) -> Double {
        let current = min(max(currentDisplay.isFinite ? currentDisplay : 0, 0), 1)
        if isReady { return 1.0 }
        guard let realStatus else {
            let ceiling = CycleKit3dLoadingStageId.boot.progressRange.1 - 0.02
            let next = current + (ceiling - current) * 0.03
            return max(current, min(ceiling, next))
        }
        let realOverall = min(max(realStatus.overallProgress, 0), 1)
        let ceiling = max(realOverall, min(0.98, realStatus.stage.progressRange.1 - 0.02))
        let baseline = max(current, realOverall)
        if baseline >= ceiling { return baseline }
        return max(baseline, min(ceiling, baseline + (ceiling - baseline) * 0.03))
    }

    public static func updateHistory(
        _ history: CycleKit3dLoadingHistorySnapshot,
        warmKey: String,
        sceneQualityKey: String,
        startupMs: Int
    ) -> CycleKit3dLoadingHistorySnapshot {
        let safeMs = max(100, min(120_000, startupMs))
        var next = history
        if !warmKey.isEmpty && !next.warmKeys.contains(warmKey) {
            next.warmKeys.append(warmKey)
            if next.warmKeys.count > 64 {
                next.warmKeys.removeFirst(next.warmKeys.count - 64)
            }
        }
        var samples = next.samplesBySceneKey[sceneQualityKey] ?? []
        samples.append(safeMs)
        if samples.count > 3 {
            samples.removeFirst(samples.count - 3)
        }
        next.samplesBySceneKey[sceneQualityKey] = samples
        if let prevEma = next.emaBySceneKey[sceneQualityKey], samples.count > 1 {
            next.emaBySceneKey[sceneQualityKey] = Int((Double(prevEma) * 0.5 + Double(safeMs) * 0.5).rounded())
        } else {
            next.emaBySceneKey[sceneQualityKey] = safeMs
        }
        return next
    }
}

public final class CycleKit3dLoadingHistoryStore: @unchecked Sendable {
    public static let shared = CycleKit3dLoadingHistoryStore()
    private static let storageKey = "cyclestop.loadingPerfHistory.v1"

    private let defaults: UserDefaults
    private let lock = NSLock()

    public init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    public func read() -> CycleKit3dLoadingHistorySnapshot {
        lock.lock()
        defer { lock.unlock() }
        guard let data = defaults.data(forKey: Self.storageKey),
              let decoded = try? JSONDecoder().decode(CycleKit3dLoadingHistorySnapshot.self, from: data) else {
            return CycleKit3dLoadingHistorySnapshot()
        }
        return decoded
    }

    public func record(warmKey: String, sceneQualityKey: String, startupMs: Int) {
        lock.lock()
        defer { lock.unlock() }
        let current: CycleKit3dLoadingHistorySnapshot
        if let data = defaults.data(forKey: Self.storageKey),
           let decoded = try? JSONDecoder().decode(CycleKit3dLoadingHistorySnapshot.self, from: data) {
            current = decoded
        } else {
            current = CycleKit3dLoadingHistorySnapshot()
        }
        let updated = CycleKit3dLoadingFoundation.updateHistory(
            current,
            warmKey: warmKey,
            sceneQualityKey: sceneQualityKey,
            startupMs: startupMs
        )
        if let encoded = try? JSONEncoder().encode(updated) {
            defaults.set(encoded, forKey: Self.storageKey)
        }
    }
}
