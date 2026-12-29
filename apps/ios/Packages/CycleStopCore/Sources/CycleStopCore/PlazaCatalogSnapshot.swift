import Foundation

public enum PlazaDeckKind: String, Sendable, Equatable {
    case themes
    case collections
}

public enum PlazaThemeGroup: String, Sendable, Equatable {
    case core
    case special
}

public enum PlazaViewMode: String, Sendable, Equatable {
    case spatial
    case list
}

public struct PlazaSectionMembership: Sendable, Equatable, Codable {
    public let sectionId: String
    public let isPrimary: Bool
    public let sortOrder: Int?

    public init(sectionId: String, isPrimary: Bool = true, sortOrder: Int? = nil) {
        self.sectionId = sectionId
        self.isPrimary = isPrimary
        self.sortOrder = sortOrder
    }
}

public enum WorkoutExecutionSource: String, Sendable, Equatable, Codable {
    case bundledOfficial = "bundled_official"
    case cloudOfficialCache = "cloud_official_cache"
    case plannedCustomSteps = "planned_custom_steps"
    case displayPlaceholderOnly = "display_placeholder_only"
    case explicitFreeRide = "explicit_free_ride"
}

public struct CatalogWorkout: Sendable, Equatable, Codable, Identifiable {
    public let id: String
    public let title: String
    public let category: String
    public let description: String
    public let durationSeconds: Int
    public let loadPoints: Int
    public let intensityFactor: Double
    public let primaryZone: Int
    public let primarySectionId: String?
    public let sections: [PlazaSectionMembership]
    public let goldenTier: String?
    public let groupLabel: String?
    public let recommendedTrainerMode: String?
    public let difficultyLevel: Int
    public let keyStructure: String?
    public let collections: [String]
    public let catalogRank: Int
    public let steps: [CatalogWorkoutStep]
    public let executionSource: WorkoutExecutionSource
    public let executionValidationError: String?

    public init(
        id: String,
        title: String,
        category: String = "",
        description: String = "",
        durationSeconds: Int,
        loadPoints: Int,
        intensityFactor: Double = 0.70,
        primaryZone: Int = 2,
        primarySectionId: String? = nil,
        sections: [PlazaSectionMembership] = [],
        goldenTier: String? = nil,
        groupLabel: String? = nil,
        recommendedTrainerMode: String? = nil,
        difficultyLevel: Int = 2,
        keyStructure: String? = nil,
        collections: [String] = [],
        catalogRank: Int = 999,
        steps: [CatalogWorkoutStep] = [],
        executionSource: WorkoutExecutionSource = .bundledOfficial,
        executionValidationError: String? = nil
    ) {
        self.id = id
        self.title = title
        self.category = category
        self.description = description
        self.durationSeconds = durationSeconds
        self.loadPoints = loadPoints
        self.intensityFactor = intensityFactor
        self.primaryZone = primaryZone
        self.primarySectionId = primarySectionId
        self.sections = sections
        self.goldenTier = goldenTier
        self.groupLabel = groupLabel
        self.recommendedTrainerMode = recommendedTrainerMode
        self.difficultyLevel = difficultyLevel
        self.keyStructure = keyStructure
        self.collections = collections
        self.catalogRank = catalogRank
        self.steps = steps
        self.executionSource = executionSource
        self.executionValidationError = executionValidationError
    }

    private enum CodingKeys: String, CodingKey {
        case id, title, category, description, durationSeconds, loadPoints, intensityFactor
        case primaryZone, primarySectionId, sections, goldenTier, groupLabel
        case recommendedTrainerMode, difficultyLevel, keyStructure, collections, catalogRank
        case steps, executionSource, executionValidationError
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        title = try c.decode(String.self, forKey: .title)
        category = try c.decodeIfPresent(String.self, forKey: .category) ?? ""
        description = try c.decodeIfPresent(String.self, forKey: .description) ?? ""
        durationSeconds = try c.decode(Int.self, forKey: .durationSeconds)
        loadPoints = try c.decode(Int.self, forKey: .loadPoints)
        intensityFactor = try c.decodeIfPresent(Double.self, forKey: .intensityFactor) ?? 0.70
        primaryZone = try c.decodeIfPresent(Int.self, forKey: .primaryZone) ?? 2
        primarySectionId = try c.decodeIfPresent(String.self, forKey: .primarySectionId)
        sections = try c.decodeIfPresent([PlazaSectionMembership].self, forKey: .sections) ?? []
        goldenTier = try c.decodeIfPresent(String.self, forKey: .goldenTier)
        groupLabel = try c.decodeIfPresent(String.self, forKey: .groupLabel)
        recommendedTrainerMode = try c.decodeIfPresent(String.self, forKey: .recommendedTrainerMode)
        difficultyLevel = try c.decodeIfPresent(Int.self, forKey: .difficultyLevel) ?? 2
        keyStructure = try c.decodeIfPresent(String.self, forKey: .keyStructure)
        collections = try c.decodeIfPresent([String].self, forKey: .collections) ?? []
        catalogRank = try c.decodeIfPresent(Int.self, forKey: .catalogRank) ?? 999
        steps = try c.decodeIfPresent([CatalogWorkoutStep].self, forKey: .steps) ?? []
        executionSource = try c.decodeIfPresent(WorkoutExecutionSource.self, forKey: .executionSource) ?? .bundledOfficial
        executionValidationError = try c.decodeIfPresent(String.self, forKey: .executionValidationError)
    }
}

public struct PlazaProfileStep: Sendable, Equatable {
    public let name: String
    public let phase: String
    public let durationSeconds: Int
    public let startRatio: Double?
    public let endRatio: Double?
    public let cadenceMin: Int?
    public let cadenceMax: Int?

    public init(
        name: String,
        phase: String,
        durationSeconds: Int,
        startRatio: Double?,
        endRatio: Double? = nil,
        cadenceMin: Int? = nil,
        cadenceMax: Int? = nil
    ) {
        self.name = name
        self.phase = phase
        self.durationSeconds = durationSeconds
        self.startRatio = startRatio
        self.endRatio = endRatio ?? startRatio
        self.cadenceMin = cadenceMin
        self.cadenceMax = cadenceMax
    }

    public var isFreeRide: Bool { startRatio == nil && endRatio == nil }
}

public struct PlazaWorkout: Sendable, Equatable, Identifiable {
    public let id: String
    public let raw: CatalogWorkout
    public let displayName: String
    public let keyStructure: String
    public let durationSeconds: Int
    public let loadPoints: Int
    public let intensityFactor: Double
    public let primarySectionId: String
    public let sections: [PlazaSectionMembership]
    public let goldenTier: String?
    public let groupLabel: String
    public let recommendedTrainerMode: String // "erg" | "free_ride" | "either"
    public let difficultyLevel: Int
    public let collections: [String]
    public let steps: [PlazaProfileStep]
}

public struct PlazaThemeConfig: Sendable, Equatable, Identifiable {
    public let id: String
    public let name: String
    public let seriesName: String
    public let num: String
    public let accentHex: UInt32
    public let group: PlazaThemeGroup
    public let hasLadder: Bool
}

public struct PlazaCollectionConfig: Sendable, Equatable, Identifiable {
    public let id: String
    public let name: String
    public let shortName: String
    public let num: String
    public let accentHex: UInt32
}

public struct PlazaThemeItem: Sendable, Equatable, Identifiable {
    public let id: String
    public let name: String
    public let seriesName: String
    public let num: String
    public let accentHex: UInt32
    public let group: PlazaThemeGroup
    public let hasLadder: Bool
    public let count: Int
    public let repSteps: [PlazaProfileStep]
}

public struct PlazaCollectionItem: Sendable, Equatable, Identifiable {
    public let id: String
    public let name: String
    public let shortName: String
    public let num: String
    public let accentHex: UInt32
    public let count: Int
    public let repSteps: [PlazaProfileStep]
}

public struct PlazaLadderResult: Sendable, Equatable {
    public let ladder: [PlazaWorkout]
    public let isRealLadder: Bool
}

/// Immutable, pre-indexed Course Plaza snapshot built off the main thread so switching to the
/// 「课程」 channel renders in 0ms with zero per-frame regex compilation or sorting jank.
public struct PlazaCatalogSnapshot: Sendable, Equatable {
    public let workoutCount: Int
    public let plazaWorkouts: [PlazaWorkout]
    public let modeById: [String: String]
    public let themeItems: [PlazaThemeItem]
    public let collectionItems: [PlazaCollectionItem]
    public let themeById: [String: PlazaThemeItem]
    public let collectionById: [String: PlazaCollectionItem]
    public let coreItems: [PlazaThemeItem]
    public let leftBounceItems: [PlazaThemeItem]
    public let rightBounceItems: [PlazaCollectionItem]
    public let deckWorkoutsByThemeId: [String: [PlazaWorkout]]
    public let ladderByThemeId: [String: PlazaLadderResult]
    public let categories: [String]

    public static let empty = PlazaCatalogSnapshot(
        workoutCount: 0,
        plazaWorkouts: [],
        modeById: [:],
        themeItems: [],
        collectionItems: [],
        themeById: [:],
        collectionById: [:],
        coreItems: [],
        leftBounceItems: [],
        rightBounceItems: [],
        deckWorkoutsByThemeId: [:],
        ladderByThemeId: [:],
        categories: ["全部"]
    )
}

public enum CoursePlazaModel {
    // Precompiled once statically to eliminate main-thread regex overhead across 245+ courses.
    private static let leadingIndexRegex = try! NSRegularExpression(pattern: #"^(?:[A-Za-z]{1,4}\d{1,3}|#\d+|\d{2,3})\s*[-·.:：]\s*"#)
    private static let multiSpaceRegex = try! NSRegularExpression(pattern: #"\s{2,}"#)
    private static let sprintKeywordRegex = try! NSRegularExpression(pattern: #"(?i)(sprint|冲刺|神经肌肉|全油门|爆发|max\s*effort|ramp\s*test)"#)
    private static let proKeywordRegex = try! NSRegularExpression(pattern: #"(?i)(pro|grand\s*tour|环法|古典赛|职业|世巡|tour\s*de)"#)
    private static let raceKeywordRegex = try! NSRegularExpression(pattern: #"(?i)(race|团骑|拉扯|突围|绕圈|比赛|竞速|crit)"#)
    private static let climbKeywordRegex = try! NSRegularExpression(pattern: #"(?i)(climb|爬坡|山顶|垭口|hc|低踏频)"#)

    public static let coreThemeIds: [String] = [
        "aerobic_base", "tempo", "sweet_spot", "threshold", "vo2max", "anaerobic_sprint"
    ]

    public static let leftBounceThemeIds: [String] = [
        "climbing", "technique", "recovery_prerace", "baseline"
    ]

    public static let rightBounceCollectionIds: [String] = [
        "express_under_35m", "pure_z2_aerobic", "climbing_focus", "race_and_group_ride", "pro_and_grand_tour"
    ]

    public static let themes: [PlazaThemeConfig] = [
        PlazaThemeConfig(id: "aerobic_base", name: "有氧基础", seriesName: "有氧基础", num: "01", accentHex: 0x2B90D9, group: .core, hasLadder: true),
        PlazaThemeConfig(id: "tempo", name: "节奏", seriesName: "节奏巡航", num: "02", accentHex: 0x22A86B, group: .core, hasLadder: true),
        PlazaThemeConfig(id: "sweet_spot", name: "甜区", seriesName: "甜区持续", num: "03", accentHex: 0x84B81A, group: .core, hasLadder: true),
        PlazaThemeConfig(id: "threshold", name: "阈值", seriesName: "乳酸阈值", num: "04", accentHex: 0xE5B217, group: .core, hasLadder: true),
        PlazaThemeConfig(id: "vo2max", name: "最大摄氧", seriesName: "最大摄氧", num: "05", accentHex: 0xF06D2F, group: .core, hasLadder: true),
        PlazaThemeConfig(id: "anaerobic_sprint", name: "无氧与冲刺", seriesName: "无氧能力", num: "06", accentHex: 0xDC3545, group: .core, hasLadder: true),
        PlazaThemeConfig(id: "climbing", name: "爬坡", seriesName: "坡道爬坡", num: "07", accentHex: 0xF59E0B, group: .special, hasLadder: false),
        PlazaThemeConfig(id: "technique", name: "踏频技巧", seriesName: "踏频与技巧", num: "08", accentHex: 0x06B6D4, group: .special, hasLadder: false),
        PlazaThemeConfig(id: "recovery_prerace", name: "恢复赛前", seriesName: "恢复与赛前", num: "09", accentHex: 0x8C98A4, group: .special, hasLadder: false),
        PlazaThemeConfig(id: "baseline", name: "基线测试", seriesName: "基线测试", num: "10", accentHex: 0x8A56C2, group: .special, hasLadder: false)
    ]

    public static let collections: [PlazaCollectionConfig] = [
        PlazaCollectionConfig(id: "express_under_35m", name: "35分钟高效快训", shortName: "高效快训", num: "C1", accentHex: 0x22A86B),
        PlazaCollectionConfig(id: "pure_z2_aerobic", name: "纯粹 Z2 有氧巡航", shortName: "纯粹Z2", num: "C2", accentHex: 0x2B90D9),
        PlazaCollectionConfig(id: "climbing_focus", name: "爬坡专项突破", shortName: "爬坡专项", num: "C3", accentHex: 0xF59E0B),
        PlazaCollectionConfig(id: "race_and_group_ride", name: "竞速与团骑模拟", shortName: "竞速团骑", num: "C4", accentHex: 0xF06D2F),
        PlazaCollectionConfig(id: "pro_and_grand_tour", name: "职业与大环赛经典", shortName: "职业经典", num: "C5", accentHex: 0xDC3545)
    ]

    public static func sanitizePlazaText(_ raw: String) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return "" }
        let r1 = NSRange(trimmed.startIndex..<trimmed.endIndex, in: trimmed)
        let stripped = leadingIndexRegex.stringByReplacingMatches(in: trimmed, range: r1, withTemplate: "")
        let r2 = NSRange(stripped.startIndex..<stripped.endIndex, in: stripped)
        return multiSpaceRegex.stringByReplacingMatches(in: stripped, range: r2, withTemplate: " ")
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }

    public static func trainerModeDisplayLabel(_ mode: String) -> String {
        switch mode.lowercased() {
        case "erg": return "ERG"
        case "free_ride", "freeride", "resistance": return "FreeRide"
        default: return "ERG | FreeRide"
        }
    }

    public static func enrichWorkout(_ raw: CatalogWorkout) -> PlazaWorkout {
        let displayName = sanitizePlazaText(raw.title).isEmpty ? raw.title : sanitizePlazaText(raw.title)
        let primarySection = raw.primarySectionId?.trimmingCharacters(in: .whitespacesAndNewlines)
            .isEmpty == false ? raw.primarySectionId! : inferPrimarySectionId(raw)
        let sections: [PlazaSectionMembership] = raw.sections.isEmpty
            ? [PlazaSectionMembership(sectionId: primarySection, isPrimary: true, sortOrder: nil)]
            : raw.sections

        let steps = raw.steps.map { st in
            let isFree = st.modePreset == "free_ride" && st.targetPowerFraction <= 0
            return PlazaProfileStep(
                name: st.name,
                phase: st.phase,
                durationSeconds: st.durationSeconds,
                startRatio: isFree ? nil : (st.rampStartFraction ?? st.targetPowerFraction),
                endRatio: isFree ? nil : (st.rampEndFraction ?? st.targetPowerFraction),
                cadenceMin: st.cadenceMinRpm,
                cadenceMax: st.cadenceMaxRpm
            )
        }

        let mode: String
        if let explicit = raw.recommendedTrainerMode?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
           !explicit.isEmpty {
            mode = (explicit == "resistance" || explicit == "freeride") ? "free_ride" : explicit
        } else {
            let hasFreeStep = steps.contains { $0.isFreeRide }
            let isSprintLike = primarySection == "anaerobic_sprint" || matches(sprintKeywordRegex, in: displayName)
            mode = (hasFreeStep || isSprintLike) ? "free_ride" : "erg"
        }

        var cols: [String] = raw.collections
        if raw.durationSeconds > 0 && raw.durationSeconds <= 35 * 60 && !cols.contains("express_under_35m") {
            cols.append("express_under_35m")
        }
        if primarySection == "aerobic_base" && raw.intensityFactor <= 0.76 && !cols.contains("pure_z2_aerobic") {
            cols.append("pure_z2_aerobic")
        }
        if (primarySection == "climbing" || matches(climbKeywordRegex, in: displayName)) && !cols.contains("climbing_focus") {
            cols.append("climbing_focus")
        }
        if matches(raceKeywordRegex, in: displayName) && !cols.contains("race_and_group_ride") {
            cols.append("race_and_group_ride")
        }
        if matches(proKeywordRegex, in: displayName) && !cols.contains("pro_and_grand_tour") {
            cols.append("pro_and_grand_tour")
        }

        return PlazaWorkout(
            id: raw.id,
            raw: raw,
            displayName: displayName,
            keyStructure: raw.keyStructure ?? "",
            durationSeconds: raw.durationSeconds,
            loadPoints: raw.loadPoints,
            intensityFactor: raw.intensityFactor,
            primarySectionId: primarySection,
            sections: sections,
            goldenTier: raw.goldenTier,
            groupLabel: raw.groupLabel ?? "精选课程",
            recommendedTrainerMode: mode,
            difficultyLevel: raw.difficultyLevel,
            collections: cols,
            steps: steps
        )
    }

    public static func buildCatalogSnapshot(_ workouts: [CatalogWorkout]) -> PlazaCatalogSnapshot {
        guard !workouts.isEmpty else { return .empty }
        var plazaWorkouts: [PlazaWorkout] = []
        plazaWorkouts.reserveCapacity(workouts.count)
        var modeById: [String: String] = [:]
        modeById.reserveCapacity(workouts.count)
        var categories: [String] = ["全部"]
        var seenCategories: Set<String> = ["全部"]

        for wk in workouts {
            let enriched = enrichWorkout(wk)
            plazaWorkouts.append(enriched)
            modeById[wk.id] = enriched.recommendedTrainerMode
            if !wk.category.isEmpty && !seenCategories.contains(wk.category) {
                seenCategories.insert(wk.category)
                categories.append(wk.category)
            }
        }

        var deckWorkoutsByThemeId: [String: [PlazaWorkout]] = [:]
        var themeItems: [PlazaThemeItem] = []
        var ladderByThemeId: [String: PlazaLadderResult] = [:]

        for theme in themes {
            let list = plazaWorkouts
                .filter { w in w.sections.contains { $0.sectionId == theme.id } }
                .sorted { a, b in
                    let sa = a.sections.first { $0.sectionId == theme.id }
                    let sb = b.sections.first { $0.sectionId == theme.id }
                    let pa = (sa?.isPrimary == true) ? 0 : 1
                    let pb = (sb?.isPrimary == true) ? 0 : 1
                    if pa != pb { return pa < pb }
                    let oa = sa?.sortOrder ?? Int.max
                    let ob = sb?.sortOrder ?? Int.max
                    if oa != ob { return oa < ob }
                    return a.id < b.id
                }
            deckWorkoutsByThemeId[theme.id] = list
            let rep = list.first { $0.goldenTier == "V3" }
                ?? list.first { $0.goldenTier == "V2" }
                ?? list.first
            let item = PlazaThemeItem(
                id: theme.id,
                name: theme.name,
                seriesName: theme.seriesName,
                num: theme.num,
                accentHex: theme.accentHex,
                group: theme.group,
                hasLadder: theme.hasLadder,
                count: list.count,
                repSteps: rep?.steps ?? []
            )
            themeItems.append(item)

            if theme.hasLadder {
                let tiered = list
                    .filter { $0.primarySectionId == theme.id && !($0.goldenTier ?? "").isEmpty }
                    .sorted { ($0.goldenTier ?? "") < ($1.goldenTier ?? "") }
                if !tiered.isEmpty {
                    ladderByThemeId[theme.id] = PlazaLadderResult(ladder: Array(tiered.prefix(5)), isRealLadder: true)
                } else {
                    ladderByThemeId[theme.id] = PlazaLadderResult(ladder: Array(list.prefix(5)), isRealLadder: false)
                }
            } else {
                ladderByThemeId[theme.id] = PlazaLadderResult(ladder: Array(list.prefix(5)), isRealLadder: false)
            }
        }

        let collectionItems: [PlazaCollectionItem] = collections.map { col in
            let list = plazaWorkouts.filter { $0.collections.contains(col.id) }
            return PlazaCollectionItem(
                id: col.id,
                name: col.name,
                shortName: col.shortName,
                num: col.num,
                accentHex: col.accentHex,
                count: list.count,
                repSteps: list.first?.steps ?? []
            )
        }

        let themeById = Dictionary(uniqueKeysWithValues: themeItems.map { ($0.id, $0) })
        let collectionById = Dictionary(uniqueKeysWithValues: collectionItems.map { ($0.id, $0) })

        return PlazaCatalogSnapshot(
            workoutCount: workouts.count,
            plazaWorkouts: plazaWorkouts,
            modeById: modeById,
            themeItems: themeItems,
            collectionItems: collectionItems,
            themeById: themeById,
            collectionById: collectionById,
            coreItems: coreThemeIds.compactMap { themeById[$0] },
            leftBounceItems: leftBounceThemeIds.compactMap { themeById[$0] },
            rightBounceItems: rightBounceCollectionIds.compactMap { collectionById[$0] },
            deckWorkoutsByThemeId: deckWorkoutsByThemeId,
            ladderByThemeId: ladderByThemeId,
            categories: categories
        )
    }

    private static func inferPrimarySectionId(_ raw: CatalogWorkout) -> String {
        switch raw.category.trimmingCharacters(in: .whitespacesAndNewlines).uppercased() {
        case "RECOVERY": return "recovery_prerace"
        case "ENDURANCE": return "aerobic_base"
        case "TEMPO": return "tempo"
        case "SWEET_SPOT", "SWEETSPOT": return "sweet_spot"
        case "THRESHOLD": return "threshold"
        case "VO2_MAX", "VO2MAX": return "vo2max"
        case "ANAEROBIC", "SPRINT": return "anaerobic_sprint"
        case "CLIMBING": return "climbing"
        default: return "aerobic_base"
        }
    }

    private static func matches(_ regex: NSRegularExpression, in text: String) -> Bool {
        let range = NSRange(text.startIndex..<text.endIndex, in: text)
        return regex.firstMatch(in: text, options: [], range: range) != nil
    }
}
