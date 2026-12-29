import Foundation

public struct CatalogSegmentSector: Sendable, Equatable, Codable, Identifiable {
    public let id: String
    public let index: Int
    public let name: String
    public let startMeters: Double
    public let endMeters: Double
    public let distanceMeters: Double
    public let elevationGainMeters: Double
    public let avgGradePercent: Double
    public let maxGradePercent: Double

    public init(
        id: String,
        index: Int,
        name: String,
        startMeters: Double,
        endMeters: Double,
        distanceMeters: Double,
        elevationGainMeters: Double,
        avgGradePercent: Double,
        maxGradePercent: Double
    ) {
        self.id = id
        self.index = index
        self.name = name
        self.startMeters = startMeters
        self.endMeters = endMeters
        self.distanceMeters = distanceMeters
        self.elevationGainMeters = elevationGainMeters
        self.avgGradePercent = avgGradePercent
        self.maxGradePercent = maxGradePercent
    }
}

public struct CatalogRoute: Sendable, Equatable, Identifiable {
    public let id: String
    public let worldId: String
    public let segmentId: String
    public let title: String
    public let region: String
    public let distanceMeters: Double
    public let elevationGainMeters: Double
    public let avgGradePct: Double
    public let maxGradePct: Double
    public let hasTurnaround: Bool
    public let featured: Bool
    public let description: String
    public let climbCategory: String
    public let segmentStartMeters: Double
    public let segmentEndMeters: Double
    public let totalTrackMeters: Double
    public let stepMeters: Double
    public let profileElevation: [Double]
    public let profileGrade: [Double]
    public let trackX: [Double]
    public let trackZ: [Double]
    public let trackElevation: [Double]
    public let trackGrade: [Double]
    public let sectors: [CatalogSegmentSector]
    public let revision: Int
    public let contentHash: String
    public let packSource: OpenPackSource?
    public let attribution: OpenPackAttributionSummary?
    public let packSelectionKey: OpenPackSelectionKey?

    public init(
        id: String,
        worldId: String,
        segmentId: String,
        title: String,
        region: String,
        distanceMeters: Double,
        elevationGainMeters: Double,
        avgGradePct: Double,
        maxGradePct: Double,
        hasTurnaround: Bool = false,
        featured: Bool = false,
        description: String = "",
        climbCategory: String = "UNCATEGORIZED",
        segmentStartMeters: Double = 0,
        segmentEndMeters: Double? = nil,
        totalTrackMeters: Double? = nil,
        stepMeters: Double = 5.0,
        profileElevation: [Double] = [],
        profileGrade: [Double] = [],
        trackX: [Double] = [],
        trackZ: [Double] = [],
        trackElevation: [Double] = [],
        trackGrade: [Double] = [],
        sectors: [CatalogSegmentSector] = [],
        revision: Int = 1,
        contentHash: String = "",
        packSource: OpenPackSource? = nil,
        attribution: OpenPackAttributionSummary? = nil,
        packSelectionKey: OpenPackSelectionKey? = nil
    ) {
        self.id = id
        self.worldId = worldId
        self.segmentId = segmentId
        self.title = title
        self.region = region
        self.distanceMeters = distanceMeters
        self.elevationGainMeters = elevationGainMeters
        self.avgGradePct = avgGradePct
        self.maxGradePct = maxGradePct
        self.hasTurnaround = hasTurnaround
        self.featured = featured
        self.description = description
        self.climbCategory = climbCategory
        self.segmentStartMeters = segmentStartMeters
        self.segmentEndMeters = segmentEndMeters ?? distanceMeters
        self.totalTrackMeters = totalTrackMeters ?? distanceMeters
        self.stepMeters = stepMeters
        self.profileElevation = profileElevation
        self.profileGrade = profileGrade
        self.trackX = trackX
        self.trackZ = trackZ
        self.trackElevation = trackElevation
        self.trackGrade = trackGrade
        self.sectors = sectors
        self.revision = revision
        self.contentHash = contentHash
        self.packSource = packSource
        self.attribution = attribution
        self.packSelectionKey = packSelectionKey
    }

    public var climbCategoryLabel: String {
        Self.formatClimbCategoryLabel(climbCategory)
    }

    public var estimatedLoad: Int {
        SegmentsCatalogModel.estimateRouteLoad(self)
    }

    public static func formatClimbCategoryLabel(_ category: String) -> String {
        switch category.trimmingCharacters(in: .whitespacesAndNewlines).uppercased() {
        case "HC": return "HC 级"
        case "CAT_1": return "1 级坡"
        case "CAT_2": return "2 级坡"
        case "CAT_3": return "3 级坡"
        case "CAT_4": return "4 级坡"
        default: return "起伏"
        }
    }
}

public struct SceneGroup: Sendable, Equatable, Identifiable {
    public let sceneId: String
    public let fullName: String
    public let region: String
    public let biome: String
    public let tagline: String
    public let isFree: Bool
    public let isLoop: Bool
    public let terrain: String
    public let climbCategory: String
    public let segments: [CatalogRoute]
    public let defaultSegment: CatalogRoute
    public let description: String
    public let keyClimbHighlight: String
    public let accentHex: UInt32
    public let packSource: OpenPackSource?
    public let attribution: OpenPackAttributionSummary?
    public let packSelectionKey: OpenPackSelectionKey?
    public let previewImageURL: URL?

    public var id: String { sceneId }

    public var climbCategoryLabel: String {
        CatalogRoute.formatClimbCategoryLabel(climbCategory)
    }

    public init(
        sceneId: String,
        fullName: String,
        region: String,
        biome: String,
        tagline: String,
        isFree: Bool,
        isLoop: Bool,
        terrain: String,
        climbCategory: String,
        segments: [CatalogRoute],
        defaultSegment: CatalogRoute,
        description: String,
        keyClimbHighlight: String,
        accentHex: UInt32,
        packSource: OpenPackSource? = nil,
        attribution: OpenPackAttributionSummary? = nil,
        packSelectionKey: OpenPackSelectionKey? = nil,
        previewImageURL: URL? = nil
    ) {
        self.sceneId = sceneId
        self.fullName = fullName
        self.region = region
        self.biome = biome
        self.tagline = tagline
        self.isFree = isFree
        self.isLoop = isLoop
        self.terrain = terrain
        self.climbCategory = climbCategory
        self.segments = segments
        self.defaultSegment = defaultSegment
        self.description = description
        self.keyClimbHighlight = keyClimbHighlight
        self.accentHex = accentHex
        self.packSource = packSource
        self.attribution = attribution
        self.packSelectionKey = packSelectionKey
        self.previewImageURL = previewImageURL
    }
}

public struct LocalRideRecord: Sendable, Equatable, Codable, Identifiable {
    public let id: String
    public let title: String
    public let startedAtIso: String
    public let durationSeconds: Int
    public let distanceMeters: Double
    public let avgPowerW: Int
    public let maxPowerW: Int
    public let avgHrBpm: Int
    public let loadPoints: Int
    public let workoutId: String
    public let worldId: String

    public init(
        id: String,
        title: String,
        startedAtIso: String,
        durationSeconds: Int,
        distanceMeters: Double,
        avgPowerW: Int,
        maxPowerW: Int,
        avgHrBpm: Int,
        loadPoints: Int,
        workoutId: String = "",
        worldId: String = ""
    ) {
        self.id = id
        self.title = title
        self.startedAtIso = startedAtIso
        self.durationSeconds = durationSeconds
        self.distanceMeters = distanceMeters
        self.avgPowerW = avgPowerW
        self.maxPowerW = maxPowerW
        self.avgHrBpm = avgHrBpm
        self.loadPoints = loadPoints
        self.workoutId = workoutId
        self.worldId = worldId
    }
}

public struct PlannedScheduleItem: Sendable, Equatable, Codable {
    public let dateIso: String
    public let workoutId: String
    public let title: String
    public let durationSeconds: Int
    public let estimatedLoadPoints: Int
    public let completed: Bool

    public init(
        dateIso: String,
        workoutId: String,
        title: String,
        durationSeconds: Int,
        estimatedLoadPoints: Int,
        completed: Bool = false
    ) {
        self.dateIso = dateIso
        self.workoutId = workoutId
        self.title = title
        self.durationSeconds = durationSeconds
        self.estimatedLoadPoints = estimatedLoadPoints
        self.completed = completed
    }
}

public struct WorkoutFilter: Sendable, Equatable {
    public var query: String
    public var sectionId: String?
    public var durationBucket: DurationBucket
    public var intensityZone: Int?
    public var trainerMode: String? // nil | "erg" | "free_ride"

    public enum DurationBucket: String, Sendable, Equatable, CaseIterable {
        case all
        case short // <= 35 min
        case medium // 35..60 min
        case long // > 60 min

        public var labelZh: String {
            switch self {
            case .all: return "全部时长"
            case .short: return "≤35 分"
            case .medium: return "35–60 分"
            case .long: return ">60 分"
            }
        }
    }

    public init(
        query: String = "",
        sectionId: String? = nil,
        durationBucket: DurationBucket = .all,
        intensityZone: Int? = nil,
        trainerMode: String? = nil
    ) {
        self.query = query
        self.sectionId = sectionId
        self.durationBucket = durationBucket
        self.intensityZone = intensityZone
        self.trainerMode = trainerMode
    }

    public func matches(_ workout: PlazaWorkout) -> Bool {
        if let sec = sectionId, !sec.isEmpty, sec != "all" {
            let inSec = workout.primarySectionId == sec || workout.sections.contains { $0.sectionId == sec }
            if !inSec { return false }
        }
        let mins = workout.durationSeconds / 60
        switch durationBucket {
        case .all: break
        case .short: if mins > 35 { return false }
        case .medium: if mins <= 35 || mins > 60 { return false }
        case .long: if mins <= 60 { return false }
        }
        if let zone = intensityZone, zone >= 1, zone <= 7 {
            if workout.raw.primaryZone != zone { return false }
        }
        if let mode = trainerMode, !mode.isEmpty {
            if workout.recommendedTrainerMode != mode && workout.recommendedTrainerMode != "either" {
                return false
            }
        }
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if !q.isEmpty {
            let haystack = "\(workout.displayName) \(workout.keyStructure) \(workout.groupLabel) \(workout.raw.category) \(workout.id)".lowercased()
            if !haystack.contains(q) { return false }
        }
        return true
    }
}

public enum SegmentExploreMode: String, Sendable, Equatable, CaseIterable {
    case spatial
    case list

    public var labelZh: String {
        switch self {
        case .spatial: return "空间探索"
        case .list: return "列表筛选"
        }
    }
}

public enum SegmentTerrainCategory: String, Sendable, Equatable, CaseIterable {
    case all
    case climb
    case rolling

    public var labelZh: String {
        switch self {
        case .all: return "全部"
        case .climb: return "爬坡"
        case .rolling: return "起伏"
        }
    }
}

public enum SegmentDistanceFilter: String, Sendable, Equatable, CaseIterable {
    case all
    case short // < 10 km
    case medium // 10..25 km
    case epic // >= 25 km

    public var labelZh: String {
        switch self {
        case .all: return "全部距离"
        case .short: return "<10 km"
        case .medium: return "10–25 km"
        case .epic: return "≥25 km"
        }
    }
}

public struct PerspectiveArcTransform: Sendable, Equatable {
    public let rotationYDeg: Double
    public let scale: Double
    public let translationY: Double
    public let opacity: Double
}

public enum SegmentsCatalogModel {
    public struct GradeLegendTier: Sendable, Equatable, Identifiable {
        public let label: String
        public let colorHex: UInt32
        public var id: String { label }
    }

    public static let fiveTierGradeLegend: [GradeLegendTier] = [
        GradeLegendTier(label: "<1.5%", colorHex: 0x2B90D9),
        GradeLegendTier(label: "1.5–4%", colorHex: 0x22A86B),
        GradeLegendTier(label: "4–6.5%", colorHex: 0xE5B217),
        GradeLegendTier(label: "6.5–9%", colorHex: 0xF06D2F),
        GradeLegendTier(label: "≥9%", colorHex: 0xDC3545)
    ]

    public static func filterGroups(
        sceneGroups: [SceneGroup],
        terrain: SegmentTerrainCategory,
        distanceFilter: SegmentDistanceFilter = .all,
        minAvgGradePct: Double? = nil,
        query: String = ""
    ) -> [SceneGroup] {
        var result = sceneGroups
        switch terrain {
        case .all: break
        case .climb:
            result = result.filter { $0.terrain.caseInsensitiveCompare("climb") == .orderedSame }
        case .rolling:
            result = result.filter { $0.terrain.caseInsensitiveCompare("rolling") == .orderedSame }
        }

        switch distanceFilter {
        case .all: break
        case .short:
            result = result.filter { $0.defaultSegment.distanceMeters < 10_000 }
        case .medium:
            result = result.filter { $0.defaultSegment.distanceMeters >= 10_000 && $0.defaultSegment.distanceMeters < 25_000 }
        case .epic:
            result = result.filter { $0.defaultSegment.distanceMeters >= 25_000 }
        }

        if let minGrade = minAvgGradePct, minGrade > 0 {
            result = result.filter { $0.defaultSegment.avgGradePct >= minGrade }
        }

        let q = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if !q.isEmpty {
            result = result.filter { g in
                g.fullName.lowercased().contains(q)
                    || g.region.lowercased().contains(q)
                    || g.biome.lowercased().contains(q)
                    || g.tagline.lowercased().contains(q)
                    || g.description.lowercased().contains(q)
                    || g.segments.contains { $0.title.lowercased().contains(q) }
            }
        }
        return result
    }

    public static func estimateRouteLoad(_ route: CatalogRoute) -> Int {
        let distKm = max(0, route.distanceMeters / 1000.0)
        let gainM = max(0, route.elevationGainMeters)
        let raw = distKm * 1.45 + (gainM / 100.0) * 8.5
        return min(max(Int(raw.rounded()), 18), 260)
    }

    public static func formatEstimatedLoad(_ load: Int) -> String {
        "负荷 \(max(0, load))"
    }

    public static func resolveBestTimeLabel(route: CatalogRoute, localRecords: [LocalRideRecord]) -> String {
        let segLower = route.segmentId.lowercased()
        let titleLower = route.title.lowercased()
        let best = localRecords
            .filter { rec in
                rec.durationSeconds >= 60 && (
                    rec.id.lowercased().contains(segLower)
                        || rec.title.lowercased().contains(titleLower)
                )
            }
            .map(\.durationSeconds)
            .min()
        guard let best else { return "—" }
        return formatDurationClock(best)
    }

    public static func formatDurationClock(_ totalSeconds: Int) -> String {
        let safe = max(0, totalSeconds)
        let h = safe / 3600
        let m = (safe % 3600) / 60
        let s = safe % 60
        if h > 0 {
            return String(format: "%d:%02d:%02d", h, m, s)
        }
        return String(format: "%02d:%02d", m, s)
    }

    public static func computePerspectiveArc(signedOffset: Double) -> PerspectiveArcTransform {
        let clamped = min(max(signedOffset, -2.0), 2.0)
        let norm = min(abs(clamped), 1.0)
        return PerspectiveArcTransform(
            rotationYDeg: min(max(-clamped * 14.0, -24.0), 24.0),
            scale: 1.0 - 0.13 * norm,
            translationY: 18.0 * norm * norm,
            opacity: 1.0 - 0.28 * norm
        )
    }

    public static func groupRoutesByScene(
        _ routes: [CatalogRoute],
        scenePacks: [ValidatedOpenPack] = [],
        allowDemoSceneEntryFallback: Bool = true
    ) -> [SceneGroup] {
        var buckets: [String: [CatalogRoute]] = [:]
        for sceneId in SceneCatalogMetadata.sceneOrder {
            buckets[sceneId] = []
        }
        var openPackRoutesBySelectionKey: [OpenPackSelectionKey: [CatalogRoute]] = [:]
        var nonLocalPackByKey: [String: ValidatedOpenPack] = [:]
        for pack in scenePacks where pack.source != .local {
            if let segId = pack.segmentId, !segId.isEmpty {
                nonLocalPackByKey[segId.lowercased()] = pack
            }
            if let worldId = pack.sceneEntry?.world.id, !worldId.isEmpty {
                nonLocalPackByKey[worldId.lowercased()] = pack
            }
            nonLocalPackByKey[pack.packId.lowercased()] = pack
        }

        for route in routes {
            // Exact (source, type, id, version, digest) match isolates local / demo / official packs with zero ID collision.
            if let selKey = route.packSelectionKey,
               let exactPack = scenePacks.first(where: { $0.selectionKey == selKey }) {
                openPackRoutesBySelectionKey[exactPack.selectionKey, default: []].append(route)
                continue
            }
            // Local sandbox routes must NEVER enter official buckets or hijack built-in demo packs by colliding ID.
            if route.packSource == .local {
                if let localPack = scenePacks.first(where: {
                    $0.source == .local && (
                        $0.sceneEntry?.world.id.caseInsensitiveCompare(route.worldId) == .orderedSame
                        || $0.sceneEntry?.segments.contains(where: { $0.id.caseInsensitiveCompare(route.segmentId) == .orderedSame }) == true
                    )
                }) {
                    openPackRoutesBySelectionKey[localPack.selectionKey, default: []].append(route)
                }
                continue
            }
            let byWorld = SceneCatalogMetadata.resolveSceneId(route.worldId)
            let resolved = (byWorld != "default-loop" && !byWorld.isEmpty)
                ? byWorld
                : SceneCatalogMetadata.resolveSceneId(route.segmentId)
            if buckets[resolved] != nil {
                buckets[resolved]?.append(route)
            } else if let pack = nonLocalPackByKey[route.segmentId.lowercased()]
                        ?? nonLocalPackByKey[route.worldId.lowercased()]
                        ?? nonLocalPackByKey[route.id.lowercased()] {
                openPackRoutesBySelectionKey[pack.selectionKey, default: []].append(route)
            }
        }

        var groups: [SceneGroup] = []
        var usedSceneIds: Set<String> = []
        for sceneId in SceneCatalogMetadata.sceneOrder {
            guard let rawList = buckets[sceneId], !rawList.isEmpty,
                  let meta = SceneCatalogMetadata.metadataBySceneId[sceneId] else {
                continue
            }
            let sorted = rawList.sorted { a, b in
                let pa = (a.segmentId.contains("loop-full") || a.segmentId.contains("classic") || a.segmentId == SceneDefaults.primary) ? 1 : 0
                let pb = (b.segmentId.contains("loop-full") || b.segmentId.contains("classic") || b.segmentId == SceneDefaults.primary) ? 1 : 0
                if pa != pb { return pa > pb }
                return a.distanceMeters > b.distanceMeters
            }
            let defaultSeg = sorted[0]
            usedSceneIds.insert(sceneId.lowercased())
            groups.append(
                SceneGroup(
                    sceneId: sceneId,
                    fullName: meta.fullName,
                    region: defaultSeg.region.isEmpty ? meta.region : defaultSeg.region,
                    biome: meta.biome,
                    tagline: meta.tagline,
                    isFree: meta.isFree,
                    isLoop: meta.isLoop || sorted.contains { $0.segmentId.contains("loop") },
                    terrain: meta.terrain,
                    climbCategory: defaultSeg.climbCategory,
                    segments: sorted,
                    defaultSegment: defaultSeg,
                    description: meta.description,
                    keyClimbHighlight: meta.keyClimbHighlight,
                    accentHex: meta.accentHex,
                    packSource: defaultSeg.packSource ?? .official,
                    attribution: defaultSeg.attribution,
                    packSelectionKey: defaultSeg.packSelectionKey
                )
            )
        }

        // Manifest-driven open scene packs (built-in demo / official first, then local community packs so local never shadows built-ins)
        let orderedPacks = scenePacks.filter { $0.source != .local } + scenePacks.filter { $0.source == .local }
        for pack in orderedPacks {
            guard let sceneEntry = pack.sceneEntry else { continue }
            let packRoutes: [CatalogRoute]
            if let matched = openPackRoutesBySelectionKey[pack.selectionKey], !matched.isEmpty {
                packRoutes = matched
            } else if pack.source == .demo && pack.segmentId != nil && !allowDemoSceneEntryFallback {
                // Demo scene pack requires a verified generated segments/<segmentId>.json; never silently downgrade.
                continue
            } else {
                packRoutes = CatalogJsonParser.buildRoutesFromScenePack(pack)
            }
            guard let defaultSeg = packRoutes.first else { continue }
            let rawSceneKey = (pack.source == .local) ? sceneEntry.world.id : (pack.segmentId ?? sceneEntry.world.id)
            let sceneKey: String
            if pack.source == .local && (usedSceneIds.contains(rawSceneKey.lowercased()) || SceneCatalogMetadata.metadataBySceneId[rawSceneKey] != nil) {
                sceneKey = "local:\(pack.packId):\(rawSceneKey)"
            } else {
                sceneKey = rawSceneKey
            }
            usedSceneIds.insert(sceneKey.lowercased())
            let isClimb = defaultSeg.avgGradePct >= 3.5 || defaultSeg.elevationGainMeters >= 60
            let accent: UInt32 = sceneKey.contains("hairpin") ? 0xE06B2D : (pack.source == .local ? 0x0F766E : 0x2B90D9)
            groups.append(
                SceneGroup(
                    sceneId: sceneKey,
                    fullName: pack.manifest.name.preferredZh.isEmpty ? sceneEntry.world.name.preferredZh : pack.manifest.name.preferredZh,
                    region: pack.source.hostZoneBadgeZh,
                    biome: "相对坐标示范",
                    tagline: pack.manifest.description?.preferredZh ?? "开放资产包 · \(pack.manifest.author.name)",
                    isFree: true,
                    isLoop: sceneEntry.segments.first?.topology == "loop",
                    terrain: isClimb ? "climb" : "rolling",
                    climbCategory: defaultSeg.climbCategory,
                    segments: packRoutes,
                    defaultSegment: defaultSeg,
                    description: pack.manifest.description?.preferredZh ?? pack.manifest.contributionNote ?? defaultSeg.description,
                    keyClimbHighlight: String(format: "最大坡度 %.1f%%", defaultSeg.maxGradePct),
                    accentHex: accent,
                    packSource: pack.source,
                    attribution: pack.attribution,
                    packSelectionKey: pack.selectionKey,
                    previewImageURL: pack.previewImageURL
                )
            )
        }
        return groups
    }
}

/// Pure Swift JSON parser for CycleStop built-in & cloud-synced workouts and segment routes.
public enum CatalogJsonParser {
    public static func parseWorkout(jsonData: Data) -> CatalogWorkout? {
        guard let obj = (try? JSONSerialization.jsonObject(with: jsonData)) as? [String: Any] else {
            return nil
        }
        guard let normalized = WorkoutWire.normalized(obj) else { return nil }
        return parseWorkoutObject(normalized, overrideProjection: nil, executionSource: .bundledOfficial)
    }

    public static func parseOfficialWorkoutsCache(jsonData: Data) -> [CatalogWorkout] {
        guard let root = try? JSONSerialization.jsonObject(with: jsonData) else { return [] }
        let entries: [[String: Any]]
        if let arr = root as? [[String: Any]] {
            entries = arr
        } else if let obj = root as? [String: Any] {
            entries = (obj["entries"] as? [[String: Any]])
                ?? (obj["workouts"] as? [[String: Any]])
                ?? (obj["items"] as? [[String: Any]])
                ?? []
        } else {
            return []
        }

        var out: [CatalogWorkout] = []
        out.reserveCapacity(entries.count)
        for entry in entries {
            let itemObj = entry["item"] as? [String: Any]
            let outerProj = (entry["plazaProjection"] as? [String: Any])
                ?? (itemObj?["plazaProjection"] as? [String: Any])
                ?? itemObj
            guard let canonical = entry["canonicalPayload"] as? String,
                  let hash = itemObj?["contentHash"] as? String,
                  let payload = WorkoutWire.verified(canonical, hash: hash),
                  let parsed = parseWorkoutObject(payload, overrideProjection: outerProj, executionSource: .cloudOfficialCache)
            else { continue }
            out.append(parsed)
        }
        return out
    }

    /// Manifest-driven segment parser: no longer suppresses `csp-synth-*` by prefix.
    /// Visibility is governed strictly by the active catalog manifest / `SceneRegistry`.
    public static func parseSegmentRoute(
        jsonData: Data,
        includeSynthetic: Bool = true,
        packSource: OpenPackSource? = nil,
        attribution: OpenPackAttributionSummary? = nil,
        packSelectionKey: OpenPackSelectionKey? = nil
    ) -> CatalogRoute? {
        guard let obj = (try? JSONSerialization.jsonObject(with: jsonData)) as? [String: Any] else {
            return nil
        }
        let id = cleanString(obj["id"]) ?? cleanString(obj["segmentId"]) ?? ""
        guard !id.isEmpty else { return nil }
        _ = includeSynthetic // Kept for API source compatibility; visibility is manifest-driven.

        let title = cleanString(obj["name"]) ?? cleanString(obj["title"]) ?? id
        let region = cleanString(obj["region"]) ?? ""
        let description = cleanString(obj["description"]) ?? ""

        let worldBinding = obj["worldBinding"] as? [String: Any]
        let worldId = cleanString(worldBinding?["worldId"]) ?? cleanString(obj["worldId"]) ?? id

        let metrics = obj["metrics"] as? [String: Any]
        let distanceMeters = optDouble(metrics?["distanceMeters"]) ?? optDouble(obj["distanceMeters"]) ?? 0
        let ascentMeters = optDouble(metrics?["totalAscentMeters"]) ?? optDouble(obj["elevationGainMeters"]) ?? 0
        let avgGrade = optDouble(metrics?["avgGradePercent"]) ?? optDouble(obj["avgGradePct"]) ?? 0
        let maxGrade = optDouble(metrics?["maxGradePercent"]) ?? optDouble(obj["maxGradePct"]) ?? 0
        let climbCategory = cleanString(metrics?["climbCategory"]) ?? cleanString(obj["climbCategory"]) ?? "UNCATEGORIZED"
        let catalogRank = optInt(metrics?["catalogRank"]) ?? 999

        let bounds = obj["trackBounds"] as? [String: Any]
        let segStart = optDouble(bounds?["segmentStartMeters"]) ?? 0
        let segEnd = optDouble(bounds?["segmentEndMeters"]) ?? distanceMeters
        let totalTrack = optDouble(bounds?["totalTrackMeters"]) ?? distanceMeters

        // Downsample dense 5m profileGrid to <= 220 points for crisp, fast SwiftUI Canvas rendering
        let profileGrid = obj["profileGrid"] as? [String: Any]
        let rawX = parseDoubleArray(profileGrid?["xMeters"] ?? profileGrid?["x"])
        let rawZ = parseDoubleArray(profileGrid?["zMeters"] ?? profileGrid?["z"])
        let rawY = parseDoubleArray(
            profileGrid?["yAltitudeMeters"] ?? profileGrid?["y"] ?? profileGrid?["elevation"]
        )
        let rawGrade = parseDoubleArray(
            profileGrid?["gradePercent"] ?? profileGrid?["grade"]
        )
        let stepMeters = optDouble(profileGrid?["stepMeters"]) ?? 5.0

        // Slice to active segment bounds if track includes lead-in / cool-down
        let safeStep = max(1.0, stepMeters)
        let startIdx = safeRoundedInt(segStart / safeStep, in: 0...max(0, rawY.count)) ?? 0
        let endIdx = max(startIdx, safeRoundedInt(segEnd / safeStep, in: 0...max(0, rawY.count)) ?? rawY.count)
        let activeY: [Double] = (endIdx - startIdx >= 8) ? Array(rawY[startIdx..<endIdx]) : rawY
        let activeGrade: [Double] = (endIdx <= rawGrade.count && endIdx - startIdx >= 8)
            ? Array(rawGrade[startIdx..<endIdx])
            : rawGrade
        let (sampledY, sampledGrade) = downsampleProfile(elevation: activeY, grade: activeGrade, maxPoints: 220)

        var sectors: [CatalogSegmentSector] = []
        if let rawSectors = obj["sectors"] as? [[String: Any]] {
            for (i, s) in rawSectors.enumerated() {
                let sid = cleanString(s["id"]) ?? "sector-\(i + 1)"
                let sname = cleanString(s["name"]) ?? "赛段分区 \(i + 1)"
                sectors.append(
                    CatalogSegmentSector(
                        id: sid,
                        index: optInt(s["index"]) ?? i,
                        name: sname,
                        startMeters: optDouble(s["startMeters"]) ?? 0,
                        endMeters: optDouble(s["endMeters"]) ?? 0,
                        distanceMeters: optDouble(s["distanceMeters"]) ?? 0,
                        elevationGainMeters: optDouble(s["elevationGainMeters"]) ?? 0,
                        avgGradePercent: optDouble(s["avgGradePercent"]) ?? 0,
                        maxGradePercent: optDouble(s["maxGradePercent"]) ?? 0
                    )
                )
            }
        }

        let featured = (SceneDefaults.featured.contains(id) || catalogRank == 0)
        return CatalogRoute(
            id: id,
            worldId: worldId,
            segmentId: id,
            title: title,
            region: region,
            distanceMeters: distanceMeters,
            elevationGainMeters: ascentMeters,
            avgGradePct: avgGrade,
            maxGradePct: maxGrade,
            hasTurnaround: worldId == SceneDefaults.turnaround,
            featured: featured,
            description: description,
            climbCategory: climbCategory,
            segmentStartMeters: segStart,
            segmentEndMeters: segEnd,
            totalTrackMeters: totalTrack,
            stepMeters: stepMeters,
            profileElevation: sampledY,
            profileGrade: sampledGrade,
            trackX: rawX,
            trackZ: rawZ,
            trackElevation: rawY,
            trackGrade: rawGrade,
            sectors: sectors,
            revision: optInt(obj["revision"]) ?? 1,
            contentHash: cleanString(obj["contentHash"]) ?? "",
            packSource: packSource,
            attribution: attribution,
            packSelectionKey: packSelectionKey
        )
    }

    /// Synthesizes `CatalogRoute` descriptors directly from a validated open `ScenePackEntry`
    /// when a separate Rust/TS v2 segment JSON is not supplied alongside the pack.
    public static func buildRoutesFromScenePack(_ pack: ValidatedOpenPack) -> [CatalogRoute] {
        guard let scene = pack.sceneEntry else { return [] }
        return scene.segments.enumerated().map { idx, seg in
            let segId = (idx == 0 ? pack.segmentId : nil) ?? seg.id
            let distM = Double(max(0, seg.endDistanceMm - seg.startDistanceMm)) / 1000.0
            let ascentM = Double(max(0, seg.totalAscentMm)) / 1000.0
            let avgGrade = distM > 1.0 ? (ascentM / distM) * 100.0 : 0.0
            let maxGrade = Double(seg.maxGradeBps) / 100.0
            let elevations = seg.samples.map { Double($0.elevationMm) / 1000.0 }
            let grades = seg.samples.map { Double($0.gradeBps) / 100.0 }
            let (sampledY, sampledGrade) = downsampleProfile(elevation: elevations, grade: grades, maxPoints: 220)
            let climbCat: String = {
                if ascentM >= 600 || maxGrade >= 10.0 { return "CAT_1" }
                if ascentM >= 300 || avgGrade >= 6.5 { return "CAT_2" }
                if ascentM >= 150 || avgGrade >= 5.0 { return "CAT_3" }
                if ascentM >= 60 || avgGrade >= 3.5 { return "CAT_4" }
                return "UNCATEGORIZED"
            }()
            return CatalogRoute(
                id: segId,
                worldId: scene.world.id,
                segmentId: segId,
                title: seg.name.preferredZh.isEmpty ? pack.displayName : seg.name.preferredZh,
                region: pack.source.hostZoneBadgeZh,
                distanceMeters: distM,
                elevationGainMeters: ascentM,
                avgGradePct: avgGrade,
                maxGradePct: maxGrade,
                hasTurnaround: seg.allowReverse ?? false,
                featured: idx == 0,
                description: pack.manifest.description?.preferredZh ?? pack.manifest.contributionNote ?? "",
                climbCategory: climbCat,
                segmentStartMeters: 0,
                segmentEndMeters: distM,
                totalTrackMeters: distM,
                stepMeters: max(1.0, distM / Double(max(1, seg.samples.count - 1))),
                profileElevation: sampledY,
                profileGrade: sampledGrade,
                trackElevation: elevations,
                trackGrade: grades,
                revision: 1,
                contentHash: pack.digest,
                packSource: pack.source,
                attribution: pack.attribution,
                packSelectionKey: pack.selectionKey
            )
        }
    }

    // MARK: - Private helpers

    private static func parseWorkoutObject(
        _ obj: [String: Any],
        overrideProjection: [String: Any]?,
        executionSource: WorkoutExecutionSource = .bundledOfficial
    ) -> CatalogWorkout? {
        let id = cleanString(obj["id"]) ?? cleanString(obj["workoutId"]) ?? ""
        guard !id.isEmpty else { return nil }
        let title = cleanString(obj["title"]) ?? cleanString(obj["name"]) ?? id
        let description = cleanString(obj["description"]) ?? ""
        let keyStructure = cleanString(obj["keyStructure"]) ?? cleanString(overrideProjection?["coreStructure"])

        let classification = obj["classification"] as? [String: Any]
        let focus = (classification?["workoutFocus"] as? [String]) ?? (obj["workoutFocus"] as? [String]) ?? []
        let category = cleanString(obj["category"]) ?? focus.first?.uppercased() ?? "ENDURANCE"
        let catalogRank = optInt(classification?["catalogRank"]) ?? optInt(obj["catalogRank"]) ?? 999

        let steps = parseSteps(obj["steps"] as? [[String: Any]])
        let metrics = obj["metrics"] as? [String: Any]
        let stepsDurationSum: Int = {
            var total = 0
            for st in steps {
                let (next, overflow) = total.addingReportingOverflow(max(0, st.durationSeconds))
                if overflow { return 604_800 }
                total = min(next, 604_800)
            }
            return total
        }()
        let durationSec = optInt(metrics?["durationSeconds"])
            ?? optInt(obj["durationSeconds"])
            ?? stepsDurationSum

        let rawIf = optDouble(metrics?["intensityFactor"])
            ?? optDouble(obj["intensityFactor"])
            ?? estimateIF(steps)
        let safeDisplayIf = (rawIf.isFinite && (0.0...5.0).contains(rawIf)) ? rawIf : 0.0

        // P1-C: Preserve legitimate 0 loadPoints verbatim (never fall through to unsafe IF^2 Int(...) trap!)
        let loadPoints: Int = {
            if let explicit = readLoadMetric(metrics) ?? readLoadMetric(obj) {
                return explicit
            }
            let derived = (Double(max(60, min(durationSec, 604_800))) / 3600.0) * safeDisplayIf * safeDisplayIf * 100.0
            return safeRoundedInt(derived, in: 0...100_000) ?? 0
        }()

        let primaryZone = optInt(obj["primaryZone"]) ?? zoneForIF(safeDisplayIf)
        let executionError: String? = RideSessionCommandBuilder.isEngineReadyCatalogWorkoutObject(obj)
            ? nil
            : "课程训练结构校验未通过，骑行台控阻未开启，请重新同步课程后再试"

        let proj = (overrideProjection?["plazaProjection"] as? [String: Any])
            ?? overrideProjection
            ?? (obj["plazaProjection"] as? [String: Any])

        let primarySectionId = cleanString(proj?["primarySectionId"])
        let goldenTier: String? = {
            if let s = cleanString(proj?["goldenTier"]) { return s.uppercased() }
            if let n = optInt(proj?["goldenTier"]), (1...5).contains(n) { return "V\(n)" }
            return nil
        }()
        let groupLabel = cleanString(proj?["groupLabel"])
        let recommendedMode = cleanString(proj?["recommendedTrainerMode"])
        let difficultyLevel = optInt(proj?["difficultyLevel"]) ?? 2
        let collections = (proj?["collections"] as? [String]) ?? []

        var sections: [PlazaSectionMembership] = []
        if let rawSections = proj?["sections"] as? [Any] {
            for item in rawSections {
                if let secStr = item as? String, !secStr.isEmpty {
                    sections.append(PlazaSectionMembership(sectionId: secStr, isPrimary: secStr == primarySectionId))
                } else if let secObj = item as? [String: Any],
                          let secId = cleanString(secObj["sectionId"]) ?? cleanString(secObj["s"]) {
                    let isPrim = (secObj["isPrimary"] as? Bool) ?? (secObj["p"] as? Bool) ?? (secId == primarySectionId)
                    let order = optInt(secObj["sortOrder"]) ?? optInt(secObj["o"])
                    sections.append(PlazaSectionMembership(sectionId: secId, isPrimary: isPrim, sortOrder: order))
                }
            }
        }

        return CatalogWorkout(
            id: id,
            title: title,
            category: category,
            description: description,
            durationSeconds: max(60, min(durationSec, 604_800)),
            loadPoints: max(0, loadPoints),
            intensityFactor: safeDisplayIf,
            primaryZone: primaryZone,
            primarySectionId: primarySectionId,
            sections: sections,
            goldenTier: goldenTier,
            groupLabel: groupLabel,
            recommendedTrainerMode: recommendedMode,
            difficultyLevel: difficultyLevel,
            keyStructure: keyStructure,
            collections: collections,
            catalogRank: catalogRank,
            steps: steps,
            executionSource: executionSource,
            executionValidationError: executionError
        )
    }

    private static func parseSteps(_ raw: [[String: Any]]?) -> [CatalogWorkoutStep] {
        guard let raw else { return [] }
        var out: [CatalogWorkoutStep] = []
        out.reserveCapacity(raw.count)
        for (idx, s) in raw.enumerated() {
            guard let dur = optInt(s["durationSeconds"]), dur > 0 else { continue }
            let id = cleanString(s["id"]) ?? "step-\(idx + 1)"
            let phase = (cleanString(s["phase"]) ?? "WORK").uppercased()
            let name = cleanString(s["name"]) ?? "阶段 \(idx + 1)"
            let modePreset = cleanString(s["controlModePreset"])?.lowercased()
            let cadObj = s["cadenceTarget"] as? [String: Any]
            let cadMin = optInt(cadObj?["minRpm"])
            let cadMax = optInt(cadObj?["maxRpm"])

            var targetPower = 0.65
            var rampStart: Double?
            var rampEnd: Double?
            var effectiveMode = modePreset ?? "erg"

            if let pt = s["powerTarget"] as? [String: Any] {
                let shape = (cleanString(pt["shape"]) ?? "STEADY").uppercased()
                if shape == "FREE_RIDE" || shape == "FREE" {
                    targetPower = 0.0
                    effectiveMode = "free_ride"
                } else if shape == "RAMP" {
                    let st = optDouble(pt["start"]) ?? 0.55
                    let en = optDouble(pt["end"]) ?? st
                    rampStart = st
                    rampEnd = en
                    targetPower = (st + en) / 2.0
                } else {
                    targetPower = optDouble(pt["value"]) ?? 0.65
                }
            } else if let direct = optDouble(s["targetPowerFraction"]) {
                targetPower = direct
            }

            out.append(
                CatalogWorkoutStep(
                    id: id,
                    name: name,
                    durationSeconds: dur,
                    targetPowerFraction: targetPower,
                    rampStartFraction: rampStart,
                    rampEndFraction: rampEnd,
                    modePreset: effectiveMode,
                    phase: phase,
                    cadenceMinRpm: cadMin,
                    cadenceMaxRpm: cadMax
                )
            )
        }
        return out
    }

    private static func readLoadMetric(_ obj: [String: Any]?) -> Int? {
        guard let obj else { return nil }
        for key in ["trainingLoad", "training_load", "estimatedLoadPoints", "loadPoints"] {
            if let v = optInt(obj[key]), (0...100_000).contains(v) { return v }
        }
        return nil
    }

    private static func estimateIF(_ steps: [CatalogWorkoutStep]) -> Double {
        guard !steps.isEmpty else { return 0.72 }
        var total = 0.0
        var pow4 = 0.0
        for st in steps {
            let d = Double(max(1, st.durationSeconds))
            let r: Double = {
                if let rs = st.rampStartFraction, let re = st.rampEndFraction { return (rs + re) / 2.0 }
                return st.targetPowerFraction > 0 ? st.targetPowerFraction : 0.55
            }()
            total += d
            pow4 += d * pow(r, 4.0)
        }
        guard total > 0 else { return 0.72 }
        return (pow(pow4 / total, 0.25) * 100.0).rounded() / 100.0
    }

    private static func zoneForIF(_ ratio: Double) -> Int {
        if ratio < 0.56 { return 1 }
        if ratio < 0.76 { return 2 }
        if ratio < 0.90 { return 3 }
        if ratio < 1.05 { return 4 }
        if ratio < 1.20 { return 5 }
        if ratio < 1.50 { return 6 }
        return 7
    }

    private static func downsampleProfile(
        elevation: [Double],
        grade: [Double],
        maxPoints: Int
    ) -> ([Double], [Double]) {
        let count = min(elevation.count, grade.count)
        guard count > 0 else { return ([], []) }
        if count <= maxPoints {
            return (Array(elevation.prefix(count)), Array(grade.prefix(count)))
        }
        var outY: [Double] = []
        var outG: [Double] = []
        outY.reserveCapacity(maxPoints)
        outG.reserveCapacity(maxPoints)
        for i in 0..<maxPoints {
            let frac = Double(i) / Double(maxPoints - 1)
            let idx = min(count - 1, Int((frac * Double(count - 1)).rounded()))
            outY.append(elevation[idx])
            outG.append(grade[idx])
        }
        return (outY, outG)
    }

    private static func parseDoubleArray(_ raw: Any?) -> [Double] {
        guard let arr = raw as? [Any] else { return [] }
        var out: [Double] = []
        out.reserveCapacity(arr.count)
        for v in arr {
            if let d = optDouble(v) { out.append(d) }
        }
        return out
    }

    private static func cleanString(_ raw: Any?) -> String? {
        guard let s = raw as? String else { return nil }
        let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
        return (t.isEmpty || t.caseInsensitiveCompare("null") == .orderedSame) ? nil : t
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

    private static func safeRoundedInt(_ raw: Double, in range: ClosedRange<Int>) -> Int? {
        guard raw.isFinite else { return nil }
        let rounded = raw.rounded()
        guard rounded >= Double(range.lowerBound), rounded <= Double(range.upperBound) else {
            return nil
        }
        return Int(exactly: rounded)
    }

    private static func optInt(_ raw: Any?) -> Int? {
        guard let d = optDouble(raw), d.isFinite else { return nil }
        let limit = Double(Int.max / 2)
        let rounded = d.rounded()
        guard rounded >= -limit, rounded <= limit else { return nil }
        return Int(exactly: rounded)
    }
}
