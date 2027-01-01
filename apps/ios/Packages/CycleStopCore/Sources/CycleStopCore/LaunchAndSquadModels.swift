import Foundation

// MARK: - Launch Preparation Math

public enum LaunchPreparationMath {
    public static let minFtpWatts = 80
    public static let maxFtpWatts = 500
    public static let minIntensityPercent = 50
    public static let maxIntensityPercent = 150
    public static let minDifficultyPercent = 0
    public static let maxDifficultyPercent = 100

    public static func clampFtpWatts(_ raw: Int) -> Int {
        min(max(raw, minFtpWatts), maxFtpWatts)
    }

    public static func clampIntensityPercent(_ raw: Int) -> Int {
        min(max(raw, minIntensityPercent), maxIntensityPercent)
    }

    public static func clampDifficultyPercent(_ raw: Int) -> Int {
        min(max(raw, minDifficultyPercent), maxDifficultyPercent)
    }

    public static func computeScaledLoad(baseEstimatedLoad: Int, intensityPercent: Int) -> Int {
        let scale = Double(clampIntensityPercent(intensityPercent)) / 100.0
        return max(0, Int((Double(max(0, baseEstimatedLoad)) * pow(scale, 2.0)).rounded()))
    }

    public static func computeTargetAvgWatts(
        workout: CatalogWorkout,
        ftpWatts: Int,
        intensityPercent: Int
    ) -> Int {
        let ftp = Double(clampFtpWatts(ftpWatts))
        let scale = Double(clampIntensityPercent(intensityPercent)) / 100.0
        var weightedSum = 0.0
        var totalDur = 0
        for step in workout.steps {
            let dur = max(1, step.durationSeconds)
            let ratio: Double
            if let rs = step.rampStartFraction, let re = step.rampEndFraction {
                ratio = (rs + re) / 2.0
            } else {
                ratio = step.targetPowerFraction
            }
            if ratio > 0 {
                weightedSum += ratio * ftp * scale * Double(dur)
                totalDur += dur
            }
        }
        guard totalDur > 0 else {
            return Int((max(0.5, workout.intensityFactor) * ftp * scale).rounded())
        }
        return Int((weightedSum / Double(totalDur)).rounded())
    }
}

// MARK: - Extensible World Scene Atmosphere & Weather Catalog

public enum AtmosphereKind: String, Codable, Sendable, Equatable {
    case weather
    case season
    case timeOfDay = "time_of_day"
    case composite
}

public enum AtmosphereIconId: String, Codable, Sendable, Equatable {
    case sun
    case sunCloudRain = "sun_cloud_rain"
    case rainShower = "rain_shower"
    case sprout
    case snowflake
    case sunrise
    case sunset
    case moonStars = "moon_stars"
    case fogMist = "fog_mist"
}

public enum AtmosphereAccentTone: String, Codable, Sendable, Equatable {
    case amber
    case jade
    case sky
    case slate
}

public enum AtmosphereQualityRecommendation: String, Codable, Sendable, Equatable {
    case any
    case standardOrHigh = "standard_or_high"
    case highRecommended = "high_recommended"
}

public struct SceneWeatherOption: Sendable, Equatable, Identifiable, Hashable {
    public let id: String
    public let labelZh: String
    public let shortLabelZh: String
    public let captionZh: String
    public let iconId: AtmosphereIconId
    public let accentTone: AtmosphereAccentTone
    public let highlightTagZh: String?
    public let qualityRecommendation: AtmosphereQualityRecommendation
    public let lowQualityHintZh: String?

    public init(
        id: String,
        labelZh: String,
        shortLabelZh: String? = nil,
        captionZh: String = "",
        iconId: AtmosphereIconId = .sun,
        accentTone: AtmosphereAccentTone = .sky,
        highlightTagZh: String? = nil,
        qualityRecommendation: AtmosphereQualityRecommendation = .any,
        lowQualityHintZh: String? = nil
    ) {
        self.id = id
        self.labelZh = labelZh
        self.shortLabelZh = shortLabelZh ?? labelZh
        self.captionZh = captionZh
        self.iconId = iconId
        self.accentTone = accentTone
        self.highlightTagZh = highlightTagZh
        self.qualityRecommendation = qualityRecommendation
        self.lowQualityHintZh = lowQualityHintZh
    }
}

public struct WorldWeatherSpec: Sendable, Equatable {
    public let worldId: String
    public let wireKey: String
    public let defaultOptionId: String
    public let kind: AtmosphereKind
    public let dimensionTitleZh: String
    public let l1BadgeSummaryZh: String
    public let highlightOptionId: String?
    public let options: [SceneWeatherOption]

    public init(
        worldId: String,
        wireKey: String,
        defaultOptionId: String,
        kind: AtmosphereKind = .weather,
        dimensionTitleZh: String? = nil,
        l1BadgeSummaryZh: String? = nil,
        highlightOptionId: String? = nil,
        options: [SceneWeatherOption]
    ) {
        self.worldId = worldId
        self.wireKey = wireKey
        self.defaultOptionId = defaultOptionId
        self.kind = kind
        self.dimensionTitleZh = dimensionTitleZh ?? (kind == .season ? "场景季节" : kind == .timeOfDay ? "昼夜时段" : kind == .composite ? "场景氛围" : "场景天气")
        self.l1BadgeSummaryZh = l1BadgeSummaryZh ?? options.map(\.shortLabelZh).joined(separator: " · ")
        self.highlightOptionId = highlightOptionId
        self.options = options
    }
}

public struct SceneWeatherWireParams: Sendable, Equatable {
    public let laoshanSummer: String?
    public let longjingSpring: String?
    public let sayramSeason: String?

    public static let empty = SceneWeatherWireParams(laoshanSummer: nil, longjingSpring: nil, sayramSeason: nil)

    public init(laoshanSummer: String?, longjingSpring: String?, sayramSeason: String? = nil) {
        self.laoshanSummer = laoshanSummer
        self.longjingSpring = longjingSpring
        self.sayramSeason = sayramSeason
    }
}

/// Authoritative world-driven weather table aligned 1:1 with `worldSceneRegistry.ts`.
/// Single-weather worlds return `nil` / empty options so the launch sheet hides the weather row cleanly.
public enum SceneWeatherCatalog {
    public static let preferencesStorageKey = "cyclestop.sceneAtmospheres.v1"

    public static let laoshanSpec = WorldWeatherSpec(
        worldId: SceneDefaults.summer,
        wireKey: "laoshanSummer",
        defaultOptionId: "sunny",
        kind: .weather,
        dimensionTitleZh: "场景天气",
        l1BadgeSummaryZh: "晴空 · 阵雨",
        options: [
            SceneWeatherOption(
                id: "sunny",
                labelZh: "晴空",
                shortLabelZh: "晴空",
                captionZh: "海天澄澈，山海盘山道视野开阔",
                iconId: .sun,
                accentTone: .sky,
                qualityRecommendation: .any
            ),
            SceneWeatherOption(
                id: "shower",
                labelZh: "阵雨",
                shortLabelZh: "阵雨",
                captionZh: "轻雨拂海面，微凉海风与湿润路面",
                iconId: .rainShower,
                accentTone: .slate,
                qualityRecommendation: .standardOrHigh
            )
        ]
    )

    public static let longjingSpec = WorldWeatherSpec(
        worldId: SceneDefaults.spring,
        wireKey: "longjingSpring",
        defaultOptionId: "clear",
        kind: .weather,
        dimensionTitleZh: "场景天气",
        l1BadgeSummaryZh: "晴晨 · 雨后",
        options: [
            SceneWeatherOption(
                id: "clear",
                labelZh: "晴晨",
                shortLabelZh: "晴晨",
                captionZh: "晨光漫过茶垄与林荫弯道",
                iconId: .sun,
                accentTone: .amber,
                qualityRecommendation: .any
            ),
            SceneWeatherOption(
                id: "after",
                labelZh: "雨后初晴",
                shortLabelZh: "雨后",
                captionZh: "山岚微散，青翠茶园水光清新",
                iconId: .sunCloudRain,
                accentTone: .jade,
                qualityRecommendation: .standardOrHigh
            )
        ]
    )

    public static let specsByWorldId: [String: WorldWeatherSpec] = {
        var specs: [String: WorldWeatherSpec] = [
            laoshanSpec.worldId: laoshanSpec,
            longjingSpec.worldId: longjingSpec
        ]
        for (worldId, spec) in SceneDefaults.extraWeatherSpecs {
            specs[worldId] = spec
        }
        return specs
    }()

    public static func canonicalWorldKey(forWorldId raw: String?) -> String? {
        guard let raw else { return nil }
        let normalized = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !normalized.isEmpty else { return nil }
        return SceneDefaults.worldAliases[normalized]
    }

    public static func spec(forWorldId raw: String?) -> WorldWeatherSpec? {
        guard let canonical = canonicalWorldKey(forWorldId: raw) else { return nil }
        return specsByWorldId[canonical]
    }

    public static func resolvedOption(
        forWorldId raw: String?,
        selectedWeatherId: String? = nil,
        preferences: [String: String] = [:]
    ) -> SceneWeatherOption? {
        guard let spec = spec(forWorldId: raw), !spec.options.isEmpty else { return nil }
        if let candidate = selectedWeatherId?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
           let found = spec.options.first(where: { $0.id == candidate }) {
            return found
        }
        if let saved = preferences[spec.worldId]?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
           let found = spec.options.first(where: { $0.id == saved }) {
            return found
        }
        return spec.options.first(where: { $0.id == spec.defaultOptionId }) ?? spec.options.first
    }

    public static func qualityHint(
        for option: SceneWeatherOption?,
        isLowQuality: Bool
    ) -> String? {
        guard let option, isLowQuality, option.qualityRecommendation != .any else { return nil }
        if let custom = option.lowQualityHintZh, !custom.isEmpty {
            return custom
        }
        return "当前为「流畅」画质，在「设置 › 画面与渲染」调高画质可呈现更细腻的天气与光影层次"
    }

    public static func availableWeatherOptions(forWorldId raw: String?) -> [SceneWeatherOption] {
        spec(forWorldId: raw)?.options ?? []
    }

    public static func defaultWeatherId(forWorldId raw: String?) -> String? {
        spec(forWorldId: raw)?.defaultOptionId
    }

    public static func resolvedWeatherId(forWorldId raw: String?, selectedWeatherId: String?) -> String? {
        guard let spec = spec(forWorldId: raw) else { return nil }
        let candidate = selectedWeatherId?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if let candidate, spec.options.contains(where: { $0.id == candidate }) {
            return candidate
        }
        return spec.defaultOptionId
    }

    public static func resolveWireParams(forWorldId raw: String?, selectedWeatherId: String?) -> SceneWeatherWireParams {
        guard let spec = spec(forWorldId: raw),
              let weatherId = resolvedWeatherId(forWorldId: raw, selectedWeatherId: selectedWeatherId) else {
            return .empty
        }
        switch spec.wireKey {
        case "laoshanSummer":
            return SceneWeatherWireParams(laoshanSummer: weatherId, longjingSpring: nil, sayramSeason: nil)
        case "longjingSpring":
            return SceneWeatherWireParams(laoshanSummer: nil, longjingSpring: weatherId, sayramSeason: nil)
        case "sayramSeason":
            return SceneWeatherWireParams(laoshanSummer: nil, longjingSpring: nil, sayramSeason: weatherId)
        default:
            return .empty
        }
    }

    public static func querySuffix(forWorldId raw: String?, selectedWeatherId: String?) -> String {
        let wire = resolveWireParams(forWorldId: raw, selectedWeatherId: selectedWeatherId)
        if let laoshanSummer = wire.laoshanSummer {
            return "&laoshanSummer=\(laoshanSummer)"
        }
        if let longjingSpring = wire.longjingSpring {
            return "&longjingSpring=\(longjingSpring)"
        }
        if let sayramSeason = wire.sayramSeason {
            return "&sayramSeason=\(sayramSeason)"
        }
        return ""
    }
}

// MARK: - 6-Seat Squad Staging Models & Math

public enum SquadRoomPhase: String, Sendable, Equatable {
    case idle
    case staging
    case countdown
    case riding
}

public enum SquadRideKind: String, Sendable, Equatable, CaseIterable {
    case workout
    case segmentSim

    public var labelZh: String {
        switch self {
        case .workout: return "结构化课程"
        case .segmentSim: return "赛段挑战"
        }
    }
}

public struct SquadMemberSpec: Sendable, Equatable, Identifiable {
    public let userId: String
    public let displayName: String
    public let slot: Int
    public let isHost: Bool
    public let isReady: Bool
    public let trainerReady: Bool
    public let rideKind: SquadRideKind
    public let colorHex: UInt32

    public var id: String { userId }

    public init(
        userId: String,
        displayName: String,
        slot: Int,
        isHost: Bool = false,
        isReady: Bool = false,
        trainerReady: Bool = false,
        rideKind: SquadRideKind = .workout,
        colorHex: UInt32 = 0xE03A2D
    ) {
        self.userId = userId
        self.displayName = displayName
        self.slot = slot
        self.isHost = isHost
        self.isReady = isReady
        self.trainerReady = trainerReady
        self.rideKind = rideKind
        self.colorHex = colorHex
    }
}

public struct SquadPacerSpec: Sendable, Equatable, Identifiable {
    public let id: String
    public let name: String
    public let slot: Int
    public let targetWkg: Double

    public init(id: String, name: String, slot: Int, targetWkg: Double) {
        self.id = id
        self.name = name
        self.slot = slot
        self.targetWkg = SquadStagingMath.clampPacerWkg(targetWkg)
    }
}

public enum SquadSlotEntry: Sendable, Equatable, Identifiable {
    case member(slot: Int, SquadMemberSpec)
    case pacer(slot: Int, SquadPacerSpec)
    case empty(slot: Int)

    public var id: Int {
        switch self {
        case .member(let slot, _), .pacer(let slot, _), .empty(let slot):
            return slot
        }
    }

    public var slotIndex: Int { id }
}

public struct SquadViewSnapshot: Sendable, Equatable {
    public var phase: SquadRoomPhase
    public var roomCode: String
    public var routeId: String
    public var routeLabel: String
    public var selfUserId: String
    public var hostUserId: String
    public var members: [SquadMemberSpec]
    public var pacers: [SquadPacerSpec]
    public var sceneAtmosphereId: String?

    public var isInStagingOrLaunching: Bool {
        phase == .staging || phase == .countdown
    }

    public var isSelfHost: Bool {
        !selfUserId.isEmpty && selfUserId == hostUserId
    }

    public static let idle = SquadViewSnapshot(
        phase: .idle,
        roomCode: "",
        routeId: SceneDefaults.primary,
        routeLabel: "杭州 · 西湖龙井",
        selfUserId: "local-rider",
        hostUserId: "local-rider",
        members: [],
        pacers: [],
        sceneAtmosphereId: nil
    )

    public init(
        phase: SquadRoomPhase,
        roomCode: String,
        routeId: String,
        routeLabel: String,
        selfUserId: String,
        hostUserId: String,
        members: [SquadMemberSpec],
        pacers: [SquadPacerSpec],
        sceneAtmosphereId: String? = nil
    ) {
        self.phase = phase
        self.roomCode = roomCode
        self.routeId = routeId
        self.routeLabel = routeLabel
        self.selfUserId = selfUserId
        self.hostUserId = hostUserId
        self.members = members
        self.pacers = pacers
        self.sceneAtmosphereId = sceneAtmosphereId
    }
}

public enum SquadStagingMath {
    public static let maxSlots = 6
    public static let minPacerWkg = 1.5
    public static let maxPacerWkg = 6.0
    public static let slotColorHexes: [UInt32] = [
        0xE03A2D, 0x2B90D9, 0x22A86B, 0xE5B217, 0xF06D2F, 0x8A56C2
    ]

    public static func normalizeRoomCode(_ raw: String) -> String {
        String(raw.filter(\.isNumber).prefix(6))
    }

    public static func isValidRoomCode(_ raw: String) -> Bool {
        normalizeRoomCode(raw).count == 6
    }

    public static func formatRoomCode(_ raw: String) -> String {
        let digits = normalizeRoomCode(raw)
        guard digits.count == 6 else { return digits }
        let mid = digits.index(digits.startIndex, offsetBy: 3)
        return "\(digits[..<mid]) \(digits[mid...])"
    }

    public static func clampPacerWkg(_ raw: Double) -> Double {
        let clamped = min(max(raw, minPacerWkg), maxPacerWkg)
        return (clamped * 10.0).rounded() / 10.0
    }

    public static func computePacerWatts(targetWkg: Double, riderWeightKg: Double) -> Int {
        let safeWeight = min(max(riderWeightKg, 35.0), 150.0)
        return Int((clampPacerWkg(targetWkg) * safeWeight).rounded())
    }

    public static func buildSixSlotView(
        members: [SquadMemberSpec],
        pacers: [SquadPacerSpec]
    ) -> [SquadSlotEntry] {
        var result: [SquadSlotEntry] = []
        result.reserveCapacity(maxSlots)
        for slot in 0..<maxSlots {
            if let m = members.first(where: { $0.slot == slot }) {
                result.append(.member(slot: slot, m))
            } else if let p = pacers.first(where: { $0.slot == slot }) {
                result.append(.pacer(slot: slot, p))
            } else {
                result.append(.empty(slot: slot))
            }
        }
        return result
    }
}

// MARK: - Rider Garage Appearance Models

public struct RiderAppearanceState: Sendable, Equatable, Codable {
    public var bodyProfileId: String
    public var kitId: String
    public var helmetId: String
    public var shoeId: String
    public var lensId: String
    public var sockTone: String
    public var bikeModelId: String

    public static let `default` = RiderAppearanceState(
        bodyProfileId: "m2-standard",
        kitId: "c2-white",
        helmetId: "white",
        shoeId: "white",
        lensId: "dark-smoke",
        sockTone: "white",
        bikeModelId: "aero-ssr-lite"
    )

    public init(
        bodyProfileId: String,
        kitId: String,
        helmetId: String,
        shoeId: String,
        lensId: String,
        sockTone: String,
        bikeModelId: String
    ) {
        self.bodyProfileId = bodyProfileId
        self.kitId = kitId
        self.helmetId = helmetId
        self.shoeId = shoeId
        self.lensId = lensId
        self.sockTone = sockTone
        self.bikeModelId = bikeModelId
    }
}

public struct RiderKitSwatchSpec: Sendable, Equatable, Identifiable {
    public let id: String
    public let label: String
    public let primaryHex: UInt32
    public let accentHex: UInt32
}

public struct RiderBikeFrameSpec: Sendable, Equatable, Identifiable {
    public let id: String
    public let label: String
    public let tag: String
    public let frameHex: UInt32
}

public enum RiderGarageCatalogSpec {
    public static let kits: [RiderKitSwatchSpec] = [
        RiderKitSwatchSpec(id: "c2-white", label: "流云极白", primaryHex: 0xF3F2ED, accentHex: 0xE03A2D),
        RiderKitSwatchSpec(id: "pacer-cyan", label: "曜石电光青", primaryHex: 0x141B24, accentHex: 0x38D9E8),
        RiderKitSwatchSpec(id: "team-navy", label: "深海午夜蓝", primaryHex: 0x182A4A, accentHex: 0x60A5FA),
        RiderKitSwatchSpec(id: "terracotta-red", label: "赤陶勃艮第红", primaryHex: 0xB3382C, accentHex: 0xF6D5B0),
        RiderKitSwatchSpec(id: "pine-green", label: "松林墨绿", primaryHex: 0x1C4532, accentHex: 0x6EE7B7),
        RiderKitSwatchSpec(id: "sunset-orange", label: "落日琥珀橙", primaryHex: 0xD95B26, accentHex: 0xFDE68A)
    ]

    public static let bikes: [RiderBikeFrameSpec] = [
        RiderBikeFrameSpec(id: "aero-ssr-lite", label: "CycleStop 破风", tag: "气动竞赛", frameHex: 0x1F2735),
        RiderBikeFrameSpec(id: "climbing-feather-sl", label: "CycleStop 轻羽", tag: "轻量爬坡", frameHex: 0xD8D5CC),
        RiderBikeFrameSpec(id: "endurance-roubaix-gt", label: "CycleStop 远行", tag: "长距耐力", frameHex: 0x28415C),
        RiderBikeFrameSpec(id: "pacer-cyan-aero", label: "CycleStop 领骑", tag: "电光青涂装", frameHex: 0x188C9E)
    ]

    public static let bodyProfiles: [(id: String, label: String)] = [
        ("m1-climber", "男 · 爬坡"),
        ("m2-standard", "男 · 标准"),
        ("m3-sprinter", "男 · 冲刺"),
        ("f1-climber", "女 · 纤细"),
        ("f2-athletic", "女 · 运动"),
        ("f3-tall", "女 · 高挑")
    ]

    public static let helmets: [(id: String, label: String)] = [
        ("white", "极白头盔"),
        ("black", "炭黑头盔"),
        ("pacer-cyan", "电光青头盔")
    ]

    public static let lenses: [(id: String, label: String)] = [
        ("dark-smoke", "深烟镜片"),
        ("iridium-cyan", "电光青镜片"),
        ("amber-gold", "琥珀金镜片")
    ]

    public static let shoes: [(id: String, label: String)] = [
        ("white", "白色锁鞋"),
        ("black", "黑色锁鞋")
    ]

    public static let demoKits: [RiderKitSwatchSpec] = [
        RiderKitSwatchSpec(id: "c2-white", label: "极简白红", primaryHex: 0xF3F2ED, accentHex: 0xE03A2D),
        RiderKitSwatchSpec(id: "pacer-cyan", label: "深岩青", primaryHex: 0x141B24, accentHex: 0x38D9E8),
        RiderKitSwatchSpec(id: "team-navy", label: "午夜蓝", primaryHex: 0x182A4A, accentHex: 0x60A5FA),
        RiderKitSwatchSpec(id: "terracotta-red", label: "砖红米白", primaryHex: 0xB3382C, accentHex: 0xF6D5B0),
        RiderKitSwatchSpec(id: "pine-green", label: "松绿薄荷", primaryHex: 0x1C4532, accentHex: 0x6EE7B7),
        RiderKitSwatchSpec(id: "sunset-orange", label: "暖橙琥珀", primaryHex: 0xD95B26, accentHex: 0xFDE68A)
    ]

    public static let demoBikes: [RiderBikeFrameSpec] = [
        RiderBikeFrameSpec(id: "aero-ssr-lite", label: "几何气动车架", tag: "标准公路", frameHex: 0x1F2735),
        RiderBikeFrameSpec(id: "climbing-feather-sl", label: "轻量化车架", tag: "爬坡几何", frameHex: 0xD8D5CC),
        RiderBikeFrameSpec(id: "endurance-roubaix-gt", label: "耐力几何车架", tag: "长距几何", frameHex: 0x28415C),
        RiderBikeFrameSpec(id: "pacer-cyan-aero", label: "领骑示范车架", tag: "高可见涂装", frameHex: 0x188C9E)
    ]

    public static let demoHelmets: [(id: String, label: String)] = [
        ("white", "白色头盔"),
        ("black", "炭黑头盔"),
        ("pacer-cyan", "青色头盔")
    ]

    public static func kits(for buildMode: PackBuildMode) -> [RiderKitSwatchSpec] {
        buildMode == .demo ? demoKits : kits
    }

    public static func bikes(for buildMode: PackBuildMode) -> [RiderBikeFrameSpec] {
        buildMode == .demo ? demoBikes : bikes
    }

    public static func helmets(for buildMode: PackBuildMode) -> [(id: String, label: String)] {
        buildMode == .demo ? demoHelmets : helmets
    }

    public static func kit(for id: String) -> RiderKitSwatchSpec {
        kits.first { $0.id == id } ?? kits[0]
    }

    public static func kit(for id: String, buildMode: PackBuildMode) -> RiderKitSwatchSpec {
        let list = kits(for: buildMode)
        return list.first { $0.id == id } ?? list[0]
    }

    public static func bike(for id: String) -> RiderBikeFrameSpec {
        bikes.first { $0.id == id } ?? bikes[0]
    }

    public static func bike(for id: String, buildMode: PackBuildMode) -> RiderBikeFrameSpec {
        let list = bikes(for: buildMode)
        return list.first { $0.id == id } ?? list[0]
    }

    public static func formatSummary(_ appearance: RiderAppearanceState) -> String {
        "\(kit(for: appearance.kitId).label) · \(bike(for: appearance.bikeModelId).label)"
    }

    public static func formatSummary(_ appearance: RiderAppearanceState, buildMode: PackBuildMode) -> String {
        "\(kit(for: appearance.kitId, buildMode: buildMode).label) · \(bike(for: appearance.bikeModelId, buildMode: buildMode).label)"
    }
}

// MARK: - BLE Device Role Detection

public enum BleDeviceRole: String, Sendable, Equatable, CaseIterable {
    case trainer
    case heartRate
    case powerMeter
    case speedCadence

    public var labelZh: String {
        switch self {
        case .trainer: return "智能骑行台"
        case .heartRate: return "心率带"
        case .powerMeter: return "功率计"
        case .speedCadence: return "速踏传感器"
        }
    }

    public var badgeZh: String {
        switch self {
        case .trainer: return "骑行台"
        case .heartRate: return "心率"
        case .powerMeter: return "功率计"
        case .speedCadence: return "速踏"
        }
    }
}

public enum BleRoleDetector {
    private static let ftmsCanonical = "00001826-0000-1000-8000-00805f9b34fb"
    private static let fecCanonical = "6e40fec1-b5a3-f393-e0a9-e50e24dcca9e"
    private static let hrCanonical = "0000180d-0000-1000-8000-00805f9b34fb"
    private static let cpsCanonical = "00001818-0000-1000-8000-00805f9b34fb"
    private static let cscCanonical = "00001816-0000-1000-8000-00805f9b34fb"

    private static let knownTrainerKeywords = [
        "kickr", "rollr", "tacx", "magene t", "gravat",
        "thinkrider", "cycplus t", "cycplus r", "direto", "suito", "justo",
        "saris", "hammer", "jetblack", "zwift hub", "xplova", "noza", "ftms",
        "trainer", "virtual-ftms"
    ]

    /// Strict anchored matcher for Magene T-series trainer advertisements (`T600_42862`, `T300-Sim`, `T500`, `T300 Plus`, `T110_10021`)
    /// so unrelated peripherals (`BT600_Headset`, `T500_Watch`, `T600BT`, `T1100`, `Magene P505`) are never misclassified as trainers.
    private static let mageneTrainerNameRegex: NSRegularExpression = {
        try! NSRegularExpression(
            pattern: #"^t(?:600|500|300|200|110|100)(?:(?:[_-](?:\d+|sim|plus|pro))|(?:\s+(?:sim|plus|pro)))?$"#,
            options: [.caseInsensitive]
        )
    }()

    public static func detectRoles(serviceUuids: [String], deviceName: String = "") -> [BleDeviceRole] {
        var hasTrainer = false
        var hasHr = false
        var hasPower = false
        var hasCsc = false

        for raw in serviceUuids {
            switch canonicalize(raw) {
            case ftmsCanonical, fecCanonical: hasTrainer = true
            case hrCanonical: hasHr = true
            case cpsCanonical: hasPower = true
            case cscCanonical: hasCsc = true
            default: break
            }
        }

        let isPureHrOrCsc = (hasHr || hasCsc) && !hasPower && !hasTrainer
        if !hasTrainer && !isPureHrOrCsc {
            let trimmed = deviceName.trimmingCharacters(in: .whitespacesAndNewlines)
            let lower = trimmed.lowercased()
            let range = NSRange(trimmed.startIndex..<trimmed.endIndex, in: trimmed)
            let matchesMageneSeries = mageneTrainerNameRegex.firstMatch(in: trimmed, options: [], range: range) != nil
            if matchesMageneSeries || knownTrainerKeywords.contains(where: { lower.contains($0) }) {
                hasTrainer = true
            }
        }

        var roles: [BleDeviceRole] = []
        if hasTrainer { roles.append(.trainer) }
        if hasHr { roles.append(.heartRate) }
        if hasPower { roles.append(.powerMeter) }
        if hasCsc { roles.append(.speedCadence) }
        return roles
    }

    private static func canonicalize(_ raw: String) -> String {
        let lower = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            .lowercased()
            .replacingOccurrences(of: "0x", with: "")
        if lower.count == 4, lower.allSatisfy(\.isHexDigit) {
            return "0000\(lower)-0000-1000-8000-00805f9b34fb"
        }
        return lower
    }
}
