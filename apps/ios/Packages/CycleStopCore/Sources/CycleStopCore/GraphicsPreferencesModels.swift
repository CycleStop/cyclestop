import Foundation

// MARK: - Cross-Platform Graphics Preferences Schema v1.1.1 (1:1 Diana Spec)

public enum BaseGraphicsPreset: String, Codable, Sendable, Equatable, CaseIterable {
    case low
    case standard
    case high

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        let raw = (try? container.decode(String.self))?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? "standard"
        switch raw {
        case "low", "smooth": self = .low
        case "high": self = .high
        default: self = .standard
        }
    }

    public var labelZh: String {
        switch self {
        case .low: return "流畅"
        case .standard: return "标准"
        case .high: return "高画质"
        }
    }

    public var qualityTierNumber: Int {
        switch self {
        case .low: return 1
        case .standard: return 2
        case .high: return 3
        }
    }
}

public enum GraphicsPreset: String, Codable, Sendable, Equatable, CaseIterable {
    case auto
    case low
    case standard
    case high
    case custom

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        let raw = (try? container.decode(String.self))?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? "auto"
        switch raw {
        case "low", "smooth": self = .low
        case "standard", "medium": self = .standard
        case "high": self = .high
        case "custom": self = .custom
        default: self = .auto
        }
    }

    public var labelZh: String {
        switch self {
        case .auto: return "自动"
        case .low: return "流畅"
        case .standard: return "标准"
        case .high: return "高画质"
        case .custom: return "自定义"
        }
    }
}

public enum SceneDetailPreference: String, Codable, Sendable, Equatable, CaseIterable {
    case followPreset = "follow_preset"
    case low
    case medium
    case high

    public var labelZh: String {
        switch self {
        case .followPreset: return "跟随预设"
        case .low: return "低"
        case .medium: return "中"
        case .high: return "高"
        }
    }
}

public enum EffectiveSceneDetail: String, Codable, Sendable, Equatable {
    case low
    case medium
    case high
}

public enum ResolutionPreset: String, Codable, Sendable, Equatable, CaseIterable {
    case auto
    case powerSaver = "power_saver"
    case balanced
    case crisp

    public var labelZh: String {
        switch self {
        case .auto: return "自动"
        case .powerSaver: return "省电"
        case .balanced: return "均衡"
        case .crisp: return "清晰"
        }
    }
}

public enum TargetFpsPreference: Sendable, Equatable, Hashable, Codable {
    case auto
    case fps30
    case fps60
    case fps90
    case fps120

    /// Strictly exposed UI options (90/120 reserved in protocol only, never exposed in UI).
    public static let uiOptions: [TargetFpsPreference] = [.auto, .fps30, .fps60]

    public var numericFps: Int? {
        switch self {
        case .auto: return nil
        case .fps30: return 30
        case .fps60: return 60
        case .fps90: return 90
        case .fps120: return 120
        }
    }

    public var labelZh: String {
        switch self {
        case .auto: return "自动 · 优先 60"
        case .fps30: return "30 FPS"
        case .fps60: return "60 FPS"
        case .fps90: return "90 FPS"
        case .fps120: return "120 FPS"
        }
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if let intVal = try? container.decode(Int.self) {
            self = Self.fromInt(intVal)
            return
        }
        if let strVal = try? container.decode(String.self) {
            let trimmed = strVal.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            if trimmed == "auto" {
                self = .auto
                return
            }
            if let parsed = Int(trimmed) {
                self = Self.fromInt(parsed)
                return
            }
        }
        self = .auto
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        if let num = numericFps {
            try container.encode(num)
        } else {
            try container.encode("auto")
        }
    }

    public static func fromInt(_ value: Int) -> TargetFpsPreference {
        switch value {
        case 30: return .fps30
        case 60: return .fps60
        case 90: return .fps90
        case 120: return .fps120
        default: return .auto
        }
    }
}

public struct RenderEnginePreference: RawRepresentable, Codable, Sendable, Equatable, Hashable {
    public let rawValue: String

    public static let auto = RenderEnginePreference(rawValue: "auto")
    public static let webgpuCompat = RenderEnginePreference(rawValue: "webgpu_compat")
    public static let webgl2 = RenderEnginePreference(rawValue: "webgl2")

    public static let knownOptions: [RenderEnginePreference] = [.auto, .webgpuCompat, .webgl2]

    public init(rawValue: String) {
        self.rawValue = Self.normalizeRaw(rawValue)
    }

    public static func normalizeRaw(_ raw: String) -> String {
        let lower = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        switch lower {
        case "webgpu_compat", "webgpu-compat", "compatibility":
            return "webgpu_compat"
        case "webgl2":
            return "webgl2"
        default:
            return "auto"
        }
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        let raw = (try? container.decode(String.self)) ?? "auto"
        self.rawValue = Self.normalizeRaw(raw)
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }

    public var summaryLabelZh: String {
        switch rawValue {
        case "webgpu_compat": return "WebGPU 兼容"
        case "webgl2": return "WebGL2"
        default: return "自动"
        }
    }
}

public struct EngineCapabilities: Codable, Sendable, Equatable {
    public var shadowsSupported: Bool
    public var windParticlesSupported: Bool
    public var waterReflectionsSupported: Bool
    public var msaaSupported: Bool

    public static let full = EngineCapabilities(
        shadowsSupported: true,
        windParticlesSupported: true,
        waterReflectionsSupported: true,
        msaaSupported: true
    )

    public static let compat = EngineCapabilities(
        shadowsSupported: false,
        windParticlesSupported: true,
        waterReflectionsSupported: false,
        msaaSupported: false
    )

    public init(
        shadowsSupported: Bool = true,
        windParticlesSupported: Bool = true,
        waterReflectionsSupported: Bool = true,
        msaaSupported: Bool = true
    ) {
        self.shadowsSupported = shadowsSupported
        self.windParticlesSupported = windParticlesSupported
        self.waterReflectionsSupported = waterReflectionsSupported
        self.msaaSupported = msaaSupported
    }
}

public struct GraphicsEffects: Codable, Sendable, Equatable {
    public var shadows: Bool
    public var windParticles: Bool
    public var waterReflections: Bool
    public var msaa: Bool

    public init(shadows: Bool, windParticles: Bool, waterReflections: Bool, msaa: Bool) {
        self.shadows = shadows
        self.windParticles = windParticles
        self.waterReflections = waterReflections
        self.msaa = msaa
    }
}

public enum GraphicsEffectKey: Sendable, Equatable {
    case shadows
    case windParticles
    case waterReflections
    case msaa
}

public struct GraphicsPreferences: Codable, Sendable, Equatable {
    public var preset: GraphicsPreset
    public var basePreset: BaseGraphicsPreset
    public var targetFps: TargetFpsPreference
    public var resolutionPreset: ResolutionPreset
    public var dynamicResolution: Bool
    public var sceneDetail: SceneDetailPreference
    public var shadows: Bool
    public var windParticles: Bool
    public var waterReflections: Bool
    public var msaa: Bool
    public var showFps: Bool
    public var renderEngine: RenderEnginePreference

    public init(
        preset: GraphicsPreset = .auto,
        basePreset: BaseGraphicsPreset = .standard,
        targetFps: TargetFpsPreference = .auto,
        resolutionPreset: ResolutionPreset = .auto,
        dynamicResolution: Bool = true,
        sceneDetail: SceneDetailPreference = .followPreset,
        shadows: Bool = true,
        windParticles: Bool = true,
        waterReflections: Bool = false,
        msaa: Bool = true,
        showFps: Bool = false,
        renderEngine: RenderEnginePreference = .auto
    ) {
        self.preset = preset
        self.basePreset = basePreset
        self.targetFps = targetFps
        self.resolutionPreset = resolutionPreset
        self.dynamicResolution = dynamicResolution
        self.sceneDetail = sceneDetail
        self.shadows = shadows
        self.windParticles = windParticles
        self.waterReflections = waterReflections
        self.msaa = msaa
        self.showFps = showFps
        self.renderEngine = renderEngine
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let decodedPreset = (try? c.decode(GraphicsPreset.self, forKey: .preset)) ?? .auto
        let inferredBase: BaseGraphicsPreset = {
            switch decodedPreset {
            case .low: return .low
            case .high: return .high
            default: return .standard
            }
        }()
        let decodedBase = (try? c.decode(BaseGraphicsPreset.self, forKey: .basePreset)) ?? inferredBase
        let defaults = GraphicsSettingsResolver.effectDefaults(for: decodedBase)
        self.preset = decodedPreset
        self.basePreset = decodedBase
        self.targetFps = (try? c.decode(TargetFpsPreference.self, forKey: .targetFps)) ?? .auto
        self.resolutionPreset = (try? c.decode(ResolutionPreset.self, forKey: .resolutionPreset)) ?? .auto
        self.dynamicResolution = (try? c.decode(Bool.self, forKey: .dynamicResolution)) ?? true
        self.sceneDetail = (try? c.decode(SceneDetailPreference.self, forKey: .sceneDetail)) ?? .followPreset
        self.shadows = (try? c.decode(Bool.self, forKey: .shadows)) ?? defaults.shadows
        self.windParticles = (try? c.decode(Bool.self, forKey: .windParticles)) ?? defaults.windParticles
        self.waterReflections = (try? c.decode(Bool.self, forKey: .waterReflections)) ?? defaults.waterReflections
        self.msaa = (try? c.decode(Bool.self, forKey: .msaa)) ?? defaults.msaa
        self.showFps = (try? c.decode(Bool.self, forKey: .showFps)) ?? false
        self.renderEngine = (try? c.decode(RenderEnginePreference.self, forKey: .renderEngine)) ?? .auto
    }
}

public enum GraphicsSnapshotType: String, Codable, Sendable, Equatable {
    case live
    case lastTrial = "last_trial"
    case none
}

public struct GraphicsRuntimeSnapshot: Codable, Sendable, Equatable {
    public var sessionActive: Bool
    public var snapshotType: GraphicsSnapshotType
    public var sampledAt: String?
    public var resolvedAutoPreset: BaseGraphicsPreset
    public var requestedEngine: RenderEnginePreference
    public var effectiveEngine: String?
    public var engineFallbackTriggered: Bool
    public var engineCapabilities: EngineCapabilities
    public var targetBufferWidth: Int?
    public var targetBufferHeight: Int?
    public var actualBufferWidth: Int?
    public var actualBufferHeight: Int?
    public var effectiveFpsCap: Int?
    public var measuredFps: Double?
    public var p95FrameMs: Int?
    public var longFrameCountOver100ms: Int
    public var restrictionReasons: [String]
    public var dynamicScaleActive: Bool

    public init(
        sessionActive: Bool = false,
        snapshotType: GraphicsSnapshotType = .none,
        sampledAt: String? = nil,
        resolvedAutoPreset: BaseGraphicsPreset = .standard,
        requestedEngine: RenderEnginePreference = .auto,
        effectiveEngine: String? = nil,
        engineFallbackTriggered: Bool = false,
        engineCapabilities: EngineCapabilities = .full,
        targetBufferWidth: Int? = nil,
        targetBufferHeight: Int? = nil,
        actualBufferWidth: Int? = nil,
        actualBufferHeight: Int? = nil,
        effectiveFpsCap: Int? = nil,
        measuredFps: Double? = nil,
        p95FrameMs: Int? = nil,
        longFrameCountOver100ms: Int = 0,
        restrictionReasons: [String] = [],
        dynamicScaleActive: Bool = false
    ) {
        self.sessionActive = sessionActive
        self.snapshotType = snapshotType
        self.sampledAt = sampledAt
        self.resolvedAutoPreset = resolvedAutoPreset
        self.requestedEngine = requestedEngine
        self.effectiveEngine = effectiveEngine
        self.engineFallbackTriggered = engineFallbackTriggered
        self.engineCapabilities = engineCapabilities
        self.targetBufferWidth = targetBufferWidth
        self.targetBufferHeight = targetBufferHeight
        self.actualBufferWidth = actualBufferWidth
        self.actualBufferHeight = actualBufferHeight
        self.effectiveFpsCap = effectiveFpsCap
        self.measuredFps = measuredFps
        self.p95FrameMs = p95FrameMs
        self.longFrameCountOver100ms = longFrameCountOver100ms
        self.restrictionReasons = restrictionReasons
        self.dynamicScaleActive = dynamicScaleActive
    }
}

public struct LongFrameSample: Codable, Sendable, Equatable {
    public let distM: Double
    public let dtMs: Double
    public let telemetryGapMs: Int

    public init(distM: Double, dtMs: Double, telemetryGapMs: Int) {
        self.distM = distM
        self.dtMs = dtMs
        self.telemetryGapMs = telemetryGapMs
    }
}

public struct RideRenderSummary: Codable, Sendable, Equatable {
    public let schemaVersion: Int
    public let eventName: String
    public let recordedAtIso: String
    public let requestedEngine: String
    public let actualEngine: String
    public let fallbackReason: String?
    public let qualityPreset: String
    public let basePreset: String
    public let sceneDetail: String
    public let resolutionPreset: String
    public let dynamicResolution: Bool
    public let effects: GraphicsEffects
    public let worldId: String
    public let platform: String
    public let appVersion: String
    public let buildNumber: String
    public let gpuTier: String
    public let totalFrames: Int
    public let fpsP50: Double
    public let fpsP10: Double
    public let p95FrameMs: Double
    public let below30FpsRatio: Double
    public let longFrameCountOver100ms: Int
    public let longFrameCountOver250ms: Int
    public let maxFrameMs: Double
    public let worstLongFrameRouteSMeters: Double?
    public let worstLongFrameMs: Double?
    public let topLongFrames: [LongFrameSample]
    public let targetBufferWidth: Int?
    public let targetBufferHeight: Int?
    public let actualBufferWidth: Int?
    public let actualBufferHeight: Int?
    public let effectiveFpsCap: Int?
    public let dynamicScaleActive: Bool
    public let restrictionReasons: [String]

    public init(
        schemaVersion: Int = 1,
        eventName: String = "ride_render_summary",
        recordedAtIso: String,
        requestedEngine: String,
        actualEngine: String,
        fallbackReason: String? = nil,
        qualityPreset: String,
        basePreset: String,
        sceneDetail: String,
        resolutionPreset: String,
        dynamicResolution: Bool,
        effects: GraphicsEffects,
        worldId: String,
        platform: String = "ipados",
        appVersion: String = "0.9.0",
        buildNumber: String = "0",
        gpuTier: String = "unknown",
        totalFrames: Int,
        fpsP50: Double,
        fpsP10: Double,
        p95FrameMs: Double,
        below30FpsRatio: Double,
        longFrameCountOver100ms: Int,
        longFrameCountOver250ms: Int,
        maxFrameMs: Double,
        worstLongFrameRouteSMeters: Double? = nil,
        worstLongFrameMs: Double? = nil,
        topLongFrames: [LongFrameSample] = [],
        targetBufferWidth: Int? = nil,
        targetBufferHeight: Int? = nil,
        actualBufferWidth: Int? = nil,
        actualBufferHeight: Int? = nil,
        effectiveFpsCap: Int? = nil,
        dynamicScaleActive: Bool = false,
        restrictionReasons: [String] = []
    ) {
        self.schemaVersion = schemaVersion
        self.eventName = eventName
        self.recordedAtIso = recordedAtIso
        self.requestedEngine = requestedEngine
        self.actualEngine = actualEngine
        self.fallbackReason = fallbackReason
        self.qualityPreset = qualityPreset
        self.basePreset = basePreset
        self.sceneDetail = sceneDetail
        self.resolutionPreset = resolutionPreset
        self.dynamicResolution = dynamicResolution
        self.effects = effects
        self.worldId = worldId
        self.platform = platform
        self.appVersion = appVersion
        self.buildNumber = buildNumber
        self.gpuTier = gpuTier
        self.totalFrames = totalFrames
        self.fpsP50 = fpsP50
        self.fpsP10 = fpsP10
        self.p95FrameMs = p95FrameMs
        self.below30FpsRatio = below30FpsRatio
        self.longFrameCountOver100ms = longFrameCountOver100ms
        self.longFrameCountOver250ms = longFrameCountOver250ms
        self.maxFrameMs = maxFrameMs
        self.worstLongFrameRouteSMeters = worstLongFrameRouteSMeters
        self.worstLongFrameMs = worstLongFrameMs
        self.topLongFrames = topLongFrames
        self.targetBufferWidth = targetBufferWidth
        self.targetBufferHeight = targetBufferHeight
        self.actualBufferWidth = actualBufferWidth
        self.actualBufferHeight = actualBufferHeight
        self.effectiveFpsCap = effectiveFpsCap
        self.dynamicScaleActive = dynamicScaleActive
        self.restrictionReasons = restrictionReasons
    }
}

public enum EffectBlockReason: Sendable, Equatable {
    case compatOrEngine
    case presetLow
}

public struct EffectInterlockState: Sendable, Equatable {
    public let capabilities: EngineCapabilities
    public let compatRestricted: Bool
    public let shadowsBlocked: Bool
    public let windParticlesBlocked: Bool
    public let waterReflectionsBlocked: Bool
    public let msaaBlocked: Bool
    public let msaaBlockReason: EffectBlockReason?
    public let effectiveEffects: GraphicsEffects
}

public struct ResolutionTierEstimate: Sendable, Equatable {
    public let preset: ResolutionPreset
    public let width: Int
    public let height: Int
    public let maxPixels: Int
    public let dprCap: Double
    public let cappedByBudget: Bool
    public let disabled: Bool
    public let duplicateOf: ResolutionPreset?
}

public struct ResolvedMobileGraphicsPlan: Sendable, Equatable {
    public let basePreset: BaseGraphicsPreset
    public let qualityTier: Int
    public let effectiveSceneDetail: EffectiveSceneDetail
    public let requestedEngine: RenderEnginePreference
    public let effectiveFpsCap: Int
    public let targetBufferWidth: Int
    public let targetBufferHeight: Int
    public let maxPixels: Int
    public let dprCap: Double
    public let dynamicResolution: Bool
    public let effectiveEffects: GraphicsEffects
    public let shadowMapCap: Int
    public let restrictionReasons: [String]
}

public enum FpsPillTone: Sendable, Equatable {
    case steady
    case warn
    case low
}

public enum GraphicsSettingsResolver {
    public static let mobilePowerSaverMaxPixels = 960_000
    public static let mobileBalancedMaxPixels = 1_650_000
    public static let mobileCrispMaxPixels = 2_400_000

    public static func defaultAutoPreset(physicalMemoryBytes: UInt64) -> BaseGraphicsPreset {
        physicalMemoryBytes <= 4_500_000_000 ? .low : .standard
    }

    public static func deviceMaxPixels(physicalMemoryBytes: UInt64) -> Int {
        physicalMemoryBytes <= 4_500_000_000 ? mobilePowerSaverMaxPixels : mobileCrispMaxPixels
    }

    public static func effectDefaults(for base: BaseGraphicsPreset) -> GraphicsEffects {
        switch base {
        case .low:
            return GraphicsEffects(shadows: false, windParticles: false, waterReflections: false, msaa: false)
        case .standard:
            // C2: standard defaults waterReflections to false
            return GraphicsEffects(shadows: true, windParticles: true, waterReflections: false, msaa: true)
        case .high:
            return GraphicsEffects(shadows: true, windParticles: true, waterReflections: true, msaa: true)
        }
    }

    public static func defaultSceneDetail(for base: BaseGraphicsPreset) -> EffectiveSceneDetail {
        switch base {
        case .low: return .low
        case .standard: return .medium
        case .high: return .high
        }
    }

    public static func recommendedResolution(for base: BaseGraphicsPreset) -> ResolutionPreset {
        switch base {
        case .low: return .powerSaver
        case .standard: return .balanced
        case .high: return .crisp
        }
    }

    public static func defaultPreferences(resolvedAutoPreset: BaseGraphicsPreset = .standard) -> GraphicsPreferences {
        let defaults = effectDefaults(for: resolvedAutoPreset)
        return GraphicsPreferences(
            preset: .auto,
            basePreset: resolvedAutoPreset,
            targetFps: .auto,
            resolutionPreset: .auto,
            dynamicResolution: true,
            sceneDetail: .followPreset,
            shadows: defaults.shadows,
            windParticles: defaults.windParticles,
            waterReflections: defaults.waterReflections,
            msaa: defaults.msaa,
            showFps: false,
            renderEngine: .auto
        )
    }

    public static func activeBasePreset(
        for graphics: GraphicsPreferences,
        resolvedAutoPreset: BaseGraphicsPreset
    ) -> BaseGraphicsPreset {
        switch graphics.preset {
        case .auto: return resolvedAutoPreset
        case .custom: return graphics.basePreset
        case .low: return .low
        case .standard: return .standard
        case .high: return .high
        }
    }

    public static func applyPresetSelection(
        _ current: GraphicsPreferences,
        next: GraphicsPreset,
        resolvedAutoPreset: BaseGraphicsPreset
    ) -> GraphicsPreferences {
        guard next != .custom else { return current }
        let nextBase: BaseGraphicsPreset = {
            switch next {
            case .auto: return resolvedAutoPreset
            case .low: return .low
            case .standard: return .standard
            case .high: return .high
            case .custom: return current.basePreset
            }
        }()
        let defaults = effectDefaults(for: nextBase)
        var copy = current
        copy.preset = next
        copy.basePreset = nextBase
        copy.sceneDetail = .followPreset
        copy.shadows = defaults.shadows
        copy.windParticles = defaults.windParticles
        copy.waterReflections = defaults.waterReflections
        copy.msaa = defaults.msaa
        // Independent fields preserved: targetFps, resolutionPreset, dynamicResolution, showFps, renderEngine
        return copy
    }

    public static func applySceneDetail(
        _ current: GraphicsPreferences,
        detail: SceneDetailPreference,
        resolvedAutoPreset: BaseGraphicsPreset
    ) -> GraphicsPreferences {
        var copy = current
        if detail == .followPreset {
            copy.sceneDetail = .followPreset
            return copy
        }
        copy.basePreset = activeBasePreset(for: current, resolvedAutoPreset: resolvedAutoPreset)
        copy.preset = .custom
        copy.sceneDetail = detail
        return copy
    }

    public static func applyEffectToggle(
        _ current: GraphicsPreferences,
        key: GraphicsEffectKey,
        enabled: Bool,
        resolvedAutoPreset: BaseGraphicsPreset
    ) -> GraphicsPreferences {
        var copy = current
        copy.basePreset = activeBasePreset(for: current, resolvedAutoPreset: resolvedAutoPreset)
        copy.preset = .custom
        switch key {
        case .shadows: copy.shadows = enabled
        case .windParticles: copy.windParticles = enabled
        case .waterReflections: copy.waterReflections = enabled
        case .msaa: copy.msaa = enabled
        }
        return copy
    }

    public static func resetPresetGroupToAuto(
        _ current: GraphicsPreferences,
        resolvedAutoPreset: BaseGraphicsPreset
    ) -> GraphicsPreferences {
        applyPresetSelection(current, next: .auto, resolvedAutoPreset: resolvedAutoPreset)
    }

    public static func resetEffectsToBasePreset(
        _ current: GraphicsPreferences,
        resolvedAutoPreset: BaseGraphicsPreset
    ) -> GraphicsPreferences {
        let base = activeBasePreset(for: current, resolvedAutoPreset: resolvedAutoPreset)
        let defaults = effectDefaults(for: base)
        var copy = current
        copy.shadows = defaults.shadows
        copy.windParticles = defaults.windParticles
        copy.waterReflections = defaults.waterReflections
        copy.msaa = defaults.msaa
        return copy
    }

    public static func decodePreferences(
        from data: Data,
        resolvedAutoPreset: BaseGraphicsPreset,
        legacyQualityPreset: BaseGraphicsPreset? = nil
    ) -> GraphicsPreferences {
        guard let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
            if let legacy = legacyQualityPreset {
                let defs = effectDefaults(for: legacy)
                return GraphicsPreferences(
                    preset: GraphicsPreset(rawValue: legacy.rawValue) ?? .standard,
                    basePreset: legacy,
                    shadows: defs.shadows,
                    windParticles: defs.windParticles,
                    waterReflections: defs.waterReflections,
                    msaa: defs.msaa
                )
            }
            return defaultPreferences(resolvedAutoPreset: resolvedAutoPreset)
        }
        let rawPreset = (obj["preset"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let preset: GraphicsPreset = {
            if let rawPreset {
                if rawPreset == "smooth" { return .low }
                if let p = GraphicsPreset(rawValue: rawPreset) { return p }
            }
            if let legacy = legacyQualityPreset {
                return GraphicsPreset(rawValue: legacy.rawValue) ?? .auto
            }
            return .auto
        }()
        let inferredBase: BaseGraphicsPreset = {
            switch preset {
            case .low: return .low
            case .standard: return .standard
            case .high: return .high
            case .auto, .custom:
                return legacyQualityPreset ?? resolvedAutoPreset
            }
        }()
        let rawBase = (obj["basePreset"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let basePreset: BaseGraphicsPreset = {
            if let rawBase {
                if rawBase == "smooth" { return .low }
                if let b = BaseGraphicsPreset(rawValue: rawBase) { return b }
            }
            return inferredBase
        }()
        let defs = effectDefaults(for: preset == .auto ? resolvedAutoPreset : basePreset)

        let targetFps: TargetFpsPreference = {
            if let num = obj["targetFps"] as? NSNumber {
                switch num.intValue {
                case 30: return .fps30
                case 60: return .fps60
                case 90: return .fps90
                case 120: return .fps120
                default: return .auto
                }
            }
            if let str = obj["targetFps"] as? String {
                switch str.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
                case "30": return .fps30
                case "60": return .fps60
                case "90": return .fps90
                case "120": return .fps120
                default: return .auto
                }
            }
            return .auto
        }()

        let resPreset = (obj["resolutionPreset"] as? String).flatMap(ResolutionPreset.init(rawValue:)) ?? .auto
        let dynRes = (obj["dynamicResolution"] as? Bool) ?? true
        let sceneDetail = (obj["sceneDetail"] as? String).flatMap(SceneDetailPreference.init(rawValue:)) ?? .followPreset
        let shadows = (obj["shadows"] as? Bool) ?? defs.shadows
        let wind = (obj["windParticles"] as? Bool) ?? defs.windParticles
        let water = (obj["waterReflections"] as? Bool) ?? defs.waterReflections
        let msaa = (obj["msaa"] as? Bool) ?? defs.msaa
        let showFps = (obj["showFps"] as? Bool) ?? false
        let renderEngine = RenderEnginePreference(rawValue: (obj["renderEngine"] as? String) ?? "auto")

        return GraphicsPreferences(
            preset: preset,
            basePreset: basePreset,
            targetFps: targetFps,
            resolutionPreset: resPreset,
            dynamicResolution: dynRes,
            sceneDetail: sceneDetail,
            shadows: shadows,
            windParticles: wind,
            waterReflections: water,
            msaa: msaa,
            showFps: showFps,
            renderEngine: renderEngine
        )
    }

    public static func resetAllToAuto(resolvedAutoPreset: BaseGraphicsPreset = .standard) -> GraphicsPreferences {
        defaultPreferences(resolvedAutoPreset: resolvedAutoPreset)
    }

    public static func inferNextRideCapabilities(
        requestedEngine: RenderEnginePreference
    ) -> EngineCapabilities {
        if requestedEngine == .webgpuCompat {
            return .compat
        }
        return .full
    }

    public static func inferCapabilities(
        requestedEngine: RenderEnginePreference,
        effectiveEngine: String?,
        reported: EngineCapabilities? = nil,
        sessionActive: Bool = true
    ) -> EngineCapabilities {
        // P1-01: When idle (no live ride session), settings C1 interlock depends ONLY on requestedEngine,
        // never locked or unlocked by a historical last_trial snapshot!
        if !sessionActive {
            return inferNextRideCapabilities(requestedEngine: requestedEngine)
        }
        if requestedEngine == .webgpuCompat || effectiveEngine?.lowercased() == "webgpu_compat" {
            return .compat
        }
        return reported ?? .full
    }

    public static func resolveEffectInterlock(
        graphics: GraphicsPreferences,
        runtime: GraphicsRuntimeSnapshot
    ) -> EffectInterlockState {
        let isLiveSession = runtime.sessionActive && runtime.snapshotType != .lastTrial
        let caps = isLiveSession
            ? inferCapabilities(
                requestedEngine: graphics.renderEngine,
                effectiveEngine: runtime.effectiveEngine,
                reported: runtime.engineCapabilities,
                sessionActive: true
            )
            : inferNextRideCapabilities(requestedEngine: graphics.renderEngine)
        let presetLowBlock = graphics.preset == .low || (graphics.preset == .auto && runtime.resolvedAutoPreset == .low)
        let shadowsBlocked = !caps.shadowsSupported
        let windBlocked = !caps.windParticlesSupported
        let waterBlocked = !caps.waterReflectionsSupported
        let msaaBlockedByEngine = !caps.msaaSupported
        let msaaBlocked = msaaBlockedByEngine || presetLowBlock
        let msaaReason: EffectBlockReason? = msaaBlockedByEngine ? .compatOrEngine : (presetLowBlock ? .presetLow : nil)
        let compatRestricted = shadowsBlocked || waterBlocked || msaaBlockedByEngine

        return EffectInterlockState(
            capabilities: caps,
            compatRestricted: compatRestricted,
            shadowsBlocked: shadowsBlocked,
            windParticlesBlocked: windBlocked,
            waterReflectionsBlocked: waterBlocked,
            msaaBlocked: msaaBlocked,
            msaaBlockReason: msaaReason,
            effectiveEffects: GraphicsEffects(
                shadows: graphics.shadows && !shadowsBlocked,
                windParticles: graphics.windParticles && !windBlocked,
                waterReflections: graphics.waterReflections && !waterBlocked,
                msaa: graphics.msaa && !msaaBlocked
            )
        )
    }

    public static func computeResolutionEstimates(
        viewportWidth: Double,
        viewportHeight: Double,
        scale: Double,
        deviceMaxPixels: Int,
        activeBasePreset: BaseGraphicsPreset
    ) -> [ResolutionPreset: ResolutionTierEstimate] {
        let cssW = max(1.0, viewportWidth.rounded())
        let cssH = max(1.0, viewportHeight.rounded())
        let nativeDpr = max(1.0, scale.isFinite ? scale : 2.0)
        let area = cssW * cssH
        let nativePixels = Int((cssW * nativeDpr).rounded()) * Int((cssH * nativeDpr).rounded())
        let ceiling = max(mobilePowerSaverMaxPixels, min(deviceMaxPixels, mobileCrispMaxPixels))

        func calc(_ preset: ResolutionPreset, budget: Int, dprCap: Double) -> ResolutionTierEstimate {
            let tierMax = min(budget, ceiling)
            let dprBudget = sqrt(Double(tierMax) / area)
            let rawCap = min(nativeDpr, dprCap)
            let effDpr = max(0.2, min(rawCap, dprBudget))
            var w = max(1, Int((cssW * effDpr).rounded()))
            var h = max(1, Int((cssH * effDpr).rounded()))
            if w * h > tierMax {
                let shrink = sqrt(Double(tierMax) / Double(w * h))
                w = max(1, Int(floor(Double(w) * shrink)))
                h = max(1, Int(floor(Double(h) * shrink)))
            }
            let capped = (w * h < nativePixels && dprBudget < rawCap - 0.005) || budget > ceiling
            return ResolutionTierEstimate(
                preset: preset,
                width: w,
                height: h,
                maxPixels: tierMax,
                dprCap: dprCap,
                cappedByBudget: capped,
                disabled: false,
                duplicateOf: nil
            )
        }

        let ps = calc(.powerSaver, budget: mobilePowerSaverMaxPixels, dprCap: 1.25)
        var bal = calc(.balanced, budget: mobileBalancedMaxPixels, dprCap: 1.6)
        var cr = calc(.crisp, budget: mobileCrispMaxPixels, dprCap: 2.0)

        if bal.width == ps.width && bal.height == ps.height {
            bal = ResolutionTierEstimate(
                preset: .balanced, width: bal.width, height: bal.height, maxPixels: bal.maxPixels,
                dprCap: bal.dprCap, cappedByBudget: bal.cappedByBudget, disabled: true, duplicateOf: .powerSaver
            )
        }
        if cr.width == bal.width && cr.height == bal.height {
            cr = ResolutionTierEstimate(
                preset: .crisp, width: cr.width, height: cr.height, maxPixels: cr.maxPixels,
                dprCap: cr.dprCap, cappedByBudget: cr.cappedByBudget, disabled: true, duplicateOf: bal.duplicateOf ?? .balanced
            )
        }

        let recPreset = recommendedResolution(for: activeBasePreset)
        let rec: ResolutionTierEstimate = recPreset == .powerSaver ? ps : (recPreset == .crisp ? cr : bal)
        let autoEst = ResolutionTierEstimate(
            preset: .auto, width: rec.width, height: rec.height, maxPixels: rec.maxPixels,
            dprCap: rec.dprCap, cappedByBudget: rec.cappedByBudget, disabled: false, duplicateOf: nil
        )

        return [.auto: autoEst, .powerSaver: ps, .balanced: bal, .crisp: cr]
    }

    public static func resolveEffectivePlan(
        graphics: GraphicsPreferences,
        runtime: GraphicsRuntimeSnapshot,
        viewportWidth: Double,
        viewportHeight: Double,
        scale: Double,
        deviceMaxPixels: Int,
        thermalStateRaw: Int,
        memoryPressureActive: Bool = false
    ) -> ResolvedMobileGraphicsPlan {
        let base = activeBasePreset(for: graphics, resolvedAutoPreset: runtime.resolvedAutoPreset)
        let sceneDetail: EffectiveSceneDetail = {
            switch graphics.sceneDetail {
            case .followPreset: return defaultSceneDetail(for: base)
            case .low: return .low
            case .medium: return .medium
            case .high: return .high
            }
        }()
        let interlock = resolveEffectInterlock(graphics: graphics, runtime: runtime)
        var reasons: [String] = []
        if interlock.compatRestricted {
            reasons.append("COMPAT_FEATURE_CAP")
        }

        var ceiling = deviceMaxPixels
        if memoryPressureActive {
            ceiling = min(ceiling, mobilePowerSaverMaxPixels)
            reasons.append("MEMORY_PRESSURE")
        }
        if graphics.renderEngine == .webgpuCompat {
            ceiling = min(ceiling, mobilePowerSaverMaxPixels)
        }

        let estimates = computeResolutionEstimates(
            viewportWidth: viewportWidth,
            viewportHeight: viewportHeight,
            scale: scale,
            deviceMaxPixels: ceiling,
            activeBasePreset: base
        )
        let chosen = estimates[graphics.resolutionPreset] ?? estimates[.auto]!
        if chosen.cappedByBudget {
            reasons.append("PIXEL_BUDGET_CAP")
        }

        let userRequestedFps = min(60, graphics.targetFps.numericFps ?? 60)
        let thermalCap = CycleKit3dProtocolBuilder.thermalFpsCap(forThermalStateRaw: thermalStateRaw)
        let effectiveFpsCap = min(userRequestedFps, thermalCap)
        if thermalCap < userRequestedFps {
            reasons.append("THERMAL_THROTTLE")
        }

        let shadowCap: Int = {
            guard interlock.effectiveEffects.shadows else { return 0 }
            switch sceneDetail {
            case .high: return 1536
            case .medium: return 1024
            case .low: return 512
            }
        }()

        let tier: Int = {
            if chosen.maxPixels <= mobilePowerSaverMaxPixels { return 1 }
            if chosen.maxPixels <= mobileBalancedMaxPixels { return 2 }
            return 3
        }()

        return ResolvedMobileGraphicsPlan(
            basePreset: base,
            qualityTier: tier,
            effectiveSceneDetail: sceneDetail,
            requestedEngine: graphics.renderEngine,
            effectiveFpsCap: effectiveFpsCap,
            targetBufferWidth: chosen.width,
            targetBufferHeight: chosen.height,
            maxPixels: chosen.maxPixels,
            dprCap: chosen.dprCap,
            dynamicResolution: graphics.dynamicResolution,
            effectiveEffects: interlock.effectiveEffects,
            shadowMapCap: shadowCap,
            restrictionReasons: Array(NSOrderedSet(array: reasons)) as? [String] ?? reasons
        )
    }

    public static func formatEngineHudTag(_ effectiveEngine: String?) -> String {
        guard let raw = effectiveEngine?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else {
            return "--"
        }
        let lower = raw.lowercased()
        if lower == "webgpu" { return "WGPU" }
        if lower == "webgpu_compat" || lower == "webgpu-compat" || lower == "webgpu compatibility" { return "WGPU-C" }
        if lower == "webgl2" || lower.hasPrefix("webgl") { return "GL2" }
        let cleaned = raw.uppercased().filter { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-") }
        return (2...6).contains(cleaned.count) ? cleaned : "--"
    }

    public static func formatEngineLabelZh(_ effectiveEngine: String?, fallbackTriggered: Bool = false) -> String {
        guard let raw = effectiveEngine?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else {
            return "首次进入骑行后自动检测"
        }
        let lower = raw.lowercased()
        if lower == "webgpu" { return "WebGPU" }
        if lower == "webgpu_compat" || lower == "webgpu-compat" {
            return fallbackTriggered ? "WebGPU 兼容（已自动回退）" : "WebGPU 兼容"
        }
        if lower == "webgl2" {
            return fallbackTriggered ? "WebGL2（已自动回退）" : "WebGL2"
        }
        return raw
    }

    public static func formatRestrictionReasonZh(_ code: String) -> String {
        switch code {
        case "NO_HW_ADAPTER": return "无硬件 WebGPU 适配器，已自动回退 WebGL2"
        case "ADAPTER_FALLBACK": return "图形驱动兼容受限，已自动回退保底引擎"
        case "THERMAL_THROTTLE": return "设备温控保护生效，已自动限制帧率或画布"
        case "MEMORY_PRESSURE": return "内存安全保护生效，已限制绘制像素上限"
        case "PIXEL_BUDGET_CAP": return "受本机像素安全上限约束"
        case "DYNAMIC_RES_DOWNSCALE": return "动态分辨率稳帧生效，已临时微调 3D 画布"
        case "HOST_REFRESH_CAP": return "受当前屏幕/窗口可用刷新率上限约束"
        case "COMPAT_FEATURE_CAP": return "兼容模式限制，已暂停阴影、水面反射与抗锯齿"
        default: return "受设备安全策略限制"
        }
    }

    public static func resolveFpsPillTone(measuredFps: Double?, effectiveFpsCap: Int?) -> FpsPillTone {
        guard let fps = measuredFps, fps.isFinite else { return .steady }
        let cap = (effectiveFpsCap ?? 60) > 0 ? (effectiveFpsCap ?? 60) : 60
        if cap <= 35 {
            if fps >= 28.0 { return .steady }
            if fps >= 22.0 { return .warn }
            return .low
        }
        if fps >= 50.0 { return .steady }
        if fps >= 30.0 { return .warn }
        return .low
    }
}

// MARK: - In-Ride Settings Drawer & DualRingGauge Coexistence Layout (Diana v1.1.1 §1.5.2)

public enum InRideSettingsDrawerPlacement: String, Sendable, Equatable {
    case rightAboveGauge = "right_above_gauge"
    case leftOfGauge = "left_of_gauge"
    case narrowRightAboveGauge = "narrow_right_above_gauge"
    case narrowOverlayTopRight = "narrow_overlay_top_right"
}

public struct InRideSettingsDrawerLayout: Sendable, Equatable {
    public let placement: InRideSettingsDrawerPlacement
    public let width: Double
    public let topOffset: Double
    public let trailingOffset: Double
    public let maxHeight: Double
    public let availableAboveGauge: Double
    public let hidesGauge: Bool
    public let overlaysGauge: Bool
    public let hidesSquadCard: Bool

    public init(
        placement: InRideSettingsDrawerPlacement,
        width: Double,
        topOffset: Double,
        trailingOffset: Double,
        maxHeight: Double,
        availableAboveGauge: Double,
        hidesGauge: Bool,
        overlaysGauge: Bool,
        hidesSquadCard: Bool
    ) {
        self.placement = placement
        self.width = width
        self.topOffset = topOffset
        self.trailingOffset = trailingOffset
        self.maxHeight = maxHeight
        self.availableAboveGauge = availableAboveGauge
        self.hidesGauge = hidesGauge
        self.overlaysGauge = overlaysGauge
        self.hidesSquadCard = hidesSquadCard
    }
}

extension CockpitHudLayoutMath {
    public static let courseTier1MinAboveGaugePt: Double = 380.0
    public static let wideSideBySideMinWidthPt: Double = 960.0
    public static let compactSideBySideMaxWidthPt: Double = 1023.0
    public static let compactDrawerWidthPt: Double = 276.0
    public static let defaultDrawerWidthPt: Double = 296.0
    public static let gaugeToDrawerGapPt: Double = 12.0
    public static let drawerVerticalGapPt: Double = 8.0

    public static func resolveInRideSettingsDrawerLayout(
        viewportWidth: Double,
        viewportHeight: Double,
        topToolbarBottom: Double,
        topToolbarHeight: Double,
        middleBandHeight: Double,
        gaugeWidth: Double,
        gaugeTotalHeight: Double,
        sideInset: Double,
        isSegmentMode: Bool,
        isMinimalMode: Bool,
        bottomDockReservedHeight: Double = 164.0,
        unifiedTopRightHud: Bool = false
    ) -> InRideSettingsDrawerLayout {
        let vw = max(320.0, viewportWidth)
        let vh = max(320.0, viewportHeight)
        if unifiedTopRightHud {
            let b904Width: Double = vw >= 1280 ? 320.0 : (vw >= 1080 ? 312.0 : 284.0)
            let gap: Double = vw <= 1079 ? 10.0 : gaugeToDrawerGapPt
            let top = topToolbarBottom + drawerVerticalGapPt
            let sideTrailing = sideInset + gaugeWidth + gap
            let maxH = max(0.0, vh - top - (bottomDockReservedHeight + drawerVerticalGapPt))
            let availAbove = max(0.0, middleBandHeight - topToolbarHeight - drawerVerticalGapPt - gaugeTotalHeight - drawerVerticalGapPt)
            let leftSpaceAvailable = vw - sideInset * 2.0 - gaugeWidth - gap
            if vw >= wideSideBySideMinWidthPt || leftSpaceAvailable >= 240.0 {
                let fittedW: Double
                if vw >= 1080 {
                    fittedW = min(b904Width, max(248.0, floor(vw / 2.0 - sideTrailing)))
                } else {
                    fittedW = min(compactDrawerWidthPt, max(240.0, floor(leftSpaceAvailable)))
                }
                return InRideSettingsDrawerLayout(
                    placement: .leftOfGauge,
                    width: fittedW,
                    topOffset: top,
                    trailingOffset: sideTrailing,
                    maxHeight: maxH,
                    availableAboveGauge: availAbove,
                    hidesGauge: false,
                    overlaysGauge: false,
                    hidesSquadCard: true
                )
            }
            return InRideSettingsDrawerLayout(
                placement: .narrowOverlayTopRight,
                width: min(b904Width, max(240.0, vw - sideInset * 2.0)),
                topOffset: top,
                trailingOffset: sideInset,
                maxHeight: maxH,
                availableAboveGauge: availAbove,
                hidesGauge: false,
                overlaysGauge: true,
                hidesSquadCard: true
            )
        }
        let drawerWidth = (vw >= wideSideBySideMinWidthPt && vw <= compactSideBySideMaxWidthPt)
            ? compactDrawerWidthPt
            : defaultDrawerWidthPt
        let topOffset = topToolbarBottom + drawerVerticalGapPt
        let availableAboveGauge = max(
            0.0,
            middleBandHeight - topToolbarHeight - drawerVerticalGapPt - gaugeTotalHeight - drawerVerticalGapPt
        )

        if isSegmentMode || isMinimalMode {
            let maxHeight = max(180.0, vh - topOffset - bottomDockReservedHeight - drawerVerticalGapPt)
            if vw >= wideSideBySideMinWidthPt {
                return InRideSettingsDrawerLayout(
                    placement: .leftOfGauge,
                    width: drawerWidth,
                    topOffset: topOffset,
                    trailingOffset: sideInset + gaugeWidth + gaugeToDrawerGapPt,
                    maxHeight: maxHeight,
                    availableAboveGauge: availableAboveGauge,
                    hidesGauge: false,
                    overlaysGauge: false,
                    hidesSquadCard: true
                )
            }
            return InRideSettingsDrawerLayout(
                placement: .narrowOverlayTopRight,
                width: min(drawerWidth, max(240.0, vw - sideInset * 2.0)),
                topOffset: topOffset,
                trailingOffset: sideInset,
                maxHeight: maxHeight,
                availableAboveGauge: availableAboveGauge,
                hidesGauge: false,
                overlaysGauge: true,
                hidesSquadCard: true
            )
        }

        // Course standard mode (DualRingGauge permanently anchored bottom-right)
        if availableAboveGauge >= courseTier1MinAboveGaugePt {
            return InRideSettingsDrawerLayout(
                placement: .rightAboveGauge,
                width: drawerWidth,
                topOffset: topOffset,
                trailingOffset: sideInset,
                maxHeight: availableAboveGauge,
                availableAboveGauge: availableAboveGauge,
                hidesGauge: false,
                overlaysGauge: false,
                hidesSquadCard: true
            )
        }

        let leftSpaceAvailable = vw - sideInset * 2.0 - gaugeWidth - gaugeToDrawerGapPt
        let sideMaxHeight = max(0.0, middleBandHeight - topToolbarHeight - drawerVerticalGapPt * 2.0)
        if vw >= wideSideBySideMinWidthPt || (availableAboveGauge < 180.0 && leftSpaceAvailable >= 240.0) {
            let fittedWidth = vw >= wideSideBySideMinWidthPt
                ? drawerWidth
                : min(compactDrawerWidthPt, floor(leftSpaceAvailable))
            return InRideSettingsDrawerLayout(
                placement: .leftOfGauge,
                width: fittedWidth,
                topOffset: topOffset,
                trailingOffset: sideInset + gaugeWidth + gaugeToDrawerGapPt,
                maxHeight: sideMaxHeight,
                availableAboveGauge: availableAboveGauge,
                hidesGauge: false,
                overlaysGauge: false,
                hidesSquadCard: true
            )
        }

        // P1-08: Never impose a minHeight that exceeds availableAboveGauge (0 overlap with DualRingGauge).
        return InRideSettingsDrawerLayout(
            placement: .narrowRightAboveGauge,
            width: min(drawerWidth, max(240.0, vw - sideInset * 2.0)),
            topOffset: topOffset,
            trailingOffset: sideInset,
            maxHeight: max(0.0, availableAboveGauge),
            availableAboveGauge: availableAboveGauge,
            hidesGauge: false,
            overlaysGauge: false,
            hidesSquadCard: true
        )
    }
}

public extension GraphicsSettingsResolver {
    private static let allowedRestrictionReasons: Set<String> = [
        "NO_HW_ADAPTER",
        "ADAPTER_FALLBACK",
        "THERMAL_THROTTLE",
        "MEMORY_PRESSURE",
        "PIXEL_BUDGET_CAP",
        "DYNAMIC_RES_DOWNSCALE",
        "HOST_REFRESH_CAP",
        "COMPAT_FEATURE_CAP"
    ]

    private static let allowedActualEngines: Set<String> = [
        "webgpu", "webgpu_compat", "webgl2"
    ]

    private static let allowedPlatforms: Set<String> = [
        "macos", "windows", "ipados", "android"
    ]

    private static let allowedGpuTierBuckets: Set<String> = [
        "apple-m-series", "apple-m-series-compat",
        "apple-a-series", "apple-a-series-compat",
        "apple-gpu", "apple-gpu-compat",
        "qualcomm-adreno", "qualcomm-adreno-compat",
        "arm-mali", "arm-mali-compat",
        "img-powervr", "img-powervr-compat",
        "nvidia-desktop", "nvidia-desktop-compat",
        "amd-desktop", "amd-desktop-compat",
        "intel-igpu", "intel-igpu-compat",
        "software-fallback",
        "unknown", "unknown-compat"
    ]

    private static func matchesRegex(_ value: String, pattern: String) -> Bool {
        value.range(of: pattern, options: .regularExpression) != nil
    }

    private static func clampDouble(_ value: Double, min lo: Double, max hi: Double) -> Double {
        guard value.isFinite else { return lo }
        return Swift.min(hi, Swift.max(lo, value))
    }

    /// P1-10: Strict whitelist reconstructor for `RideRenderSummary` so forged paths, tokens,
    /// or arbitrary strings in worldId / gpuTier / fallbackReason can never reach feedback snapshots.
    static func sanitizeRenderSummary(_ raw: RideRenderSummary) -> RideRenderSummary {
        let trimmedWorld = raw.worldId.trimmingCharacters(in: .whitespacesAndNewlines)
        let safeWorldId = (matchesRegex(trimmedWorld, pattern: "^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$")
            && !trimmedWorld.contains(".."))
            ? trimmedWorld
            : "unknown-world"

        let lowerGpu = raw.gpuTier.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let safeGpuTier = allowedGpuTierBuckets.contains(lowerGpu) ? lowerGpu : "unknown"

        let lowerEngine = raw.actualEngine.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let safeActualEngine = allowedActualEngines.contains(lowerEngine) ? lowerEngine : "webgl2"

        let safeFallback: String? = {
            guard let f = raw.fallbackReason?.trimmingCharacters(in: .whitespacesAndNewlines).uppercased(),
                  matchesRegex(f, pattern: "^[A-Z0-9_]{2,48}$") else {
                return nil
            }
            return f
        }()

        let lowerPlatform = raw.platform.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let safePlatform = allowedPlatforms.contains(lowerPlatform) ? lowerPlatform : "ipados"

        let trimmedVer = raw.appVersion.trimmingCharacters(in: .whitespacesAndNewlines)
        let safeAppVersion = matchesRegex(trimmedVer, pattern: "^[A-Za-z0-9._-]{1,32}$") ? trimmedVer : "unknown"

        let trimmedBuild = raw.buildNumber.trimmingCharacters(in: .whitespacesAndNewlines)
        let safeBuild = matchesRegex(trimmedBuild, pattern: "^[A-Za-z0-9._-]{1,32}$") ? trimmedBuild : "0"

        let trimmedIso = raw.recordedAtIso.trimmingCharacters(in: .whitespacesAndNewlines)
        let safeIso = matchesRegex(trimmedIso, pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d{1,6})?(?:Z|[+-]\\d{2}:\\d{2})$")
            ? trimmedIso
            : ISO8601DateFormatter().string(from: Date())

        let safeSceneDetail: String = {
            let d = raw.sceneDetail.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            return (d == "low" || d == "medium" || d == "high") ? d : "medium"
        }()

        let safePreset = GraphicsPreset(rawValue: raw.qualityPreset.lowercased())?.rawValue ?? "standard"
        let safeBase = BaseGraphicsPreset(rawValue: raw.basePreset.lowercased())?.rawValue ?? "standard"
        let safeResPreset = ResolutionPreset(rawValue: raw.resolutionPreset.lowercased())?.rawValue ?? "auto"
        let safeReqEngine = RenderEnginePreference(rawValue: raw.requestedEngine).rawValue

        var seenReasons = Set<String>()
        var safeReasons: [String] = []
        for r in raw.restrictionReasons {
            let code = r.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
            if allowedRestrictionReasons.contains(code) && !seenReasons.contains(code) {
                seenReasons.insert(code)
                safeReasons.append(code)
            }
        }

        let safeTopFrames: [LongFrameSample] = raw.topLongFrames.prefix(3).map { sample in
            LongFrameSample(
                distM: clampDouble(sample.distM, min: 0, max: 1_000_000),
                dtMs: clampDouble(sample.dtMs, min: 0, max: 60_000),
                telemetryGapMs: min(60_000, max(0, sample.telemetryGapMs))
            )
        }

        return RideRenderSummary(
            schemaVersion: 1,
            eventName: "ride_render_summary",
            recordedAtIso: safeIso,
            requestedEngine: safeReqEngine,
            actualEngine: safeActualEngine,
            fallbackReason: safeFallback,
            qualityPreset: safePreset,
            basePreset: safeBase,
            sceneDetail: safeSceneDetail,
            resolutionPreset: safeResPreset,
            dynamicResolution: raw.dynamicResolution,
            effects: raw.effects,
            worldId: safeWorldId,
            platform: safePlatform,
            appVersion: safeAppVersion,
            buildNumber: safeBuild,
            gpuTier: safeGpuTier,
            totalFrames: min(10_000_000, max(0, raw.totalFrames)),
            fpsP50: clampDouble(raw.fpsP50, min: 0, max: 300),
            fpsP10: clampDouble(raw.fpsP10, min: 0, max: 300),
            p95FrameMs: clampDouble(raw.p95FrameMs, min: 0, max: 60_000),
            below30FpsRatio: clampDouble(raw.below30FpsRatio, min: 0, max: 1),
            longFrameCountOver100ms: min(1_000_000, max(0, raw.longFrameCountOver100ms)),
            longFrameCountOver250ms: min(1_000_000, max(0, raw.longFrameCountOver250ms)),
            maxFrameMs: clampDouble(raw.maxFrameMs, min: 0, max: 60_000),
            worstLongFrameRouteSMeters: raw.worstLongFrameRouteSMeters.map { clampDouble($0, min: 0, max: 1_000_000) },
            worstLongFrameMs: raw.worstLongFrameMs.map { clampDouble($0, min: 0, max: 60_000) },
            topLongFrames: safeTopFrames,
            targetBufferWidth: raw.targetBufferWidth.map { min(16_384, max(0, $0)) },
            targetBufferHeight: raw.targetBufferHeight.map { min(16_384, max(0, $0)) },
            actualBufferWidth: raw.actualBufferWidth.map { min(16_384, max(0, $0)) },
            actualBufferHeight: raw.actualBufferHeight.map { min(16_384, max(0, $0)) },
            effectiveFpsCap: raw.effectiveFpsCap.map { min(240, max(15, $0)) },
            dynamicScaleActive: raw.dynamicScaleActive,
            restrictionReasons: safeReasons
        )
    }
}
