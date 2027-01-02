import Foundation

// MARK: - HUD v0.2 Pure-Swift Authoritative Color Scales, Geometry & Skin v0.2 Resolver

public struct HudV2PowerZoneInfo: Sendable, Equatable {
    public let id: Int
    public let code: String
    public let nameZh: String
    public let colorHex: UInt32

    public init(id: Int, code: String, nameZh: String, colorHex: UInt32) {
        self.id = id
        self.code = code
        self.nameZh = nameZh
        self.colorHex = colorHex
    }
}

public struct HudV2HrZoneInfo: Sendable, Equatable {
    public let id: Int
    public let code: String
    public let nameZh: String
    public let colorHex: UInt32

    public init(id: Int, code: String, nameZh: String, colorHex: UInt32) {
        self.id = id
        self.code = code
        self.nameZh = nameZh
        self.colorHex = colorHex
    }
}

public enum HudV2ColorScales {
    public static let warmGoldHex: UInt32 = 0xFFE39A
    public static let disconnectedInkHex: UInt32 = 0x98A4B8
    public static let missingPlaceholder = "—"

    public static let powerZones: [HudV2PowerZoneInfo] = [
        .init(id: 1, code: "Z1", nameZh: "恢复", colorHex: 0x8C98A4),
        .init(id: 2, code: "Z2", nameZh: "耐力", colorHex: 0x2B90D9),
        .init(id: 3, code: "Z3", nameZh: "节奏", colorHex: 0x22A86B),
        .init(id: 4, code: "Z4", nameZh: "阈值", colorHex: 0xE5B217),
        .init(id: 5, code: "Z5", nameZh: "VO2", colorHex: 0xF06D2F),
        .init(id: 6, code: "Z6", nameZh: "无氧", colorHex: 0xDC3545),
        .init(id: 7, code: "Z7", nameZh: "冲刺", colorHex: 0x8A56C2)
    ]

    public static let hrZones: [HudV2HrZoneInfo] = [
        .init(id: 0, code: "HR0", nameZh: "基础", colorHex: 0x9AA5B1),
        .init(id: 1, code: "HR1", nameZh: "恢复", colorHex: 0x629CD1),
        .init(id: 2, code: "HR2", nameZh: "有氧", colorHex: 0x22A86B),
        .init(id: 3, code: "HR3", nameZh: "节奏", colorHex: 0xE5B217),
        .init(id: 4, code: "HR4", nameZh: "阈值", colorHex: 0xF06D2F),
        .init(id: 5, code: "HR5", nameZh: "极限", colorHex: 0xE03A2D)
    ]

    public static let climbPro6Hexes: [UInt32] = [
        0x38BDF8, 0x22C55E, 0xEAB308, 0xF97316, 0xEF4444, 0xC026D3
    ]

    public static func powerZone(for powerW: Double, ftpW: Double = 260) -> HudV2PowerZoneInfo {
        let safeFtp = (ftpW.isFinite && ftpW > 0) ? ftpW : 260
        let ratio = max(0, powerW) / safeFtp
        if ratio <= 0.55 { return powerZones[0] }
        if ratio <= 0.75 { return powerZones[1] }
        if ratio <= 0.90 { return powerZones[2] }
        if ratio <= 1.05 { return powerZones[3] }
        if ratio <= 1.20 { return powerZones[4] }
        if ratio <= 1.50 { return powerZones[5] }
        return powerZones[6]
    }

    public static func hrZone(for bpm: Double, maxHrBpm: Double = 190) -> HudV2HrZoneInfo {
        let safeMax = (maxHrBpm.isFinite && maxHrBpm > 0) ? maxHrBpm : 190
        let ratio = max(0, bpm) / safeMax
        if ratio <= 0.55 { return hrZones[0] }
        if ratio <= 0.65 { return hrZones[1] }
        if ratio <= 0.75 { return hrZones[2] }
        if ratio <= 0.85 { return hrZones[3] }
        if ratio <= 0.93 { return hrZones[4] }
        return hrZones[5]
    }

    public static func climbProColorHex(for gradePct: Double) -> UInt32 {
        if gradePct < 0 { return climbPro6Hexes[0] }
        if gradePct < 3 { return climbPro6Hexes[1] }
        if gradePct < 6 { return climbPro6Hexes[2] }
        if gradePct < 9 { return climbPro6Hexes[3] }
        if gradePct < 12 { return climbPro6Hexes[4] }
        return climbPro6Hexes[5]
    }

    /// Computes horizon rotation angle via `atan(gradePct / 100)`, saturated to `±20°`.
    public static func inclinometerAngleDeg(for gradePct: Double) -> Double {
        let deg = atan(gradePct / 100.0) * 180.0 / .pi
        return min(max(deg, -20.0), 20.0)
    }

    /// Computes number of lit segments in `[0, segments]` for `diagonal-bar`.
    /// Always returns `0` when state is disconnected/stale/missing.
    public static func litDiagonalSegments(
        state: HudFieldValueState,
        scaleMax: Double,
        segments: Int
    ) -> Int {
        guard case .value(let raw) = state, raw.isFinite, scaleMax > 0 else {
            return 0
        }
        let clampedSegments = min(max(segments, 8), 32)
        let ratio = min(max(raw / scaleMax, 0.0), 1.0)
        return Int((ratio * Double(clampedSegments)).rounded())
    }

    /// Normalizes sparkline samples into `(x, y)` coordinates in `[0, 1] x [0, 1]`.
    /// Returns empty array when state is disconnected/stale/missing.
    public static func normalizedSparklinePoints(
        state: HudFieldValueState,
        history: [Double],
        maxSamples: Int
    ) -> [(x: Double, y: Double)] {
        guard case .value = state else { return [] }
        let cap = min(max(maxSamples, 8), 32)
        let finite = history.filter(\.isFinite)
        let window = Array(finite.suffix(cap))
        guard window.count >= 2,
              let lo = window.min(),
              let hi = window.max() else {
            return []
        }
        let span = max(1.0, hi - lo)
        let denom = Double(window.count - 1)
        return window.enumerated().map { idx, val in
            (x: Double(idx) / denom, y: (val - lo) / span)
        }
    }
}

public struct HudV2RenderContext: Sendable, Equatable {
    public let ftpW: Double
    public let maxHrBpm: Double
    public let weightKg: Double
    public let targetWatts: Double?
    public let targetRange: ClosedRange<Double>?
    public let cadenceTarget: ClosedRange<Double>?
    public let isFreeRide: Bool
    public let isCourseMode: Bool
    public let altitudeMeters: Double?
    public let totalAscentMeters: Double?
    public let difficultyPercent: Int
    public let intensityPercent: Int
    public let historyByField: [String: [Double]]

    public init(
        ftpW: Double = 260,
        maxHrBpm: Double = 190,
        weightKg: Double = 70,
        targetWatts: Double? = nil,
        targetRange: ClosedRange<Double>? = nil,
        cadenceTarget: ClosedRange<Double>? = nil,
        isFreeRide: Bool = false,
        isCourseMode: Bool = false,
        altitudeMeters: Double? = nil,
        totalAscentMeters: Double? = nil,
        difficultyPercent: Int = 100,
        intensityPercent: Int = 100,
        historyByField: [String: [Double]] = [:]
    ) {
        self.ftpW = ftpW
        self.maxHrBpm = maxHrBpm
        self.weightKg = weightKg
        self.targetWatts = targetWatts
        self.targetRange = targetRange
        self.cadenceTarget = cadenceTarget
        self.isFreeRide = isFreeRide
        self.isCourseMode = isCourseMode
        self.altitudeMeters = altitudeMeters
        self.totalAscentMeters = totalAscentMeters
        self.difficultyPercent = difficultyPercent
        self.intensityPercent = intensityPercent
        self.historyByField = historyByField
    }
}

/// Pure-declarative Spec v0.2 HUD composition mode (1:1 parity with Desktop & Android;
/// driven strictly by widget primitive tokens, zero hardcoded pack IDs or private names).
public enum HudV2CompositionMode: String, Sendable, Equatable, CaseIterable {
    case watchmakerDualRing = "watchmaker-dual-ring"
    case chronoDualRing = "chrono-dual-ring"
    case digitsStealth = "digits-stealth"
    case digitsProblock = "digits-problock"
    case actionWing = "action-wing"
    case actionAero = "action-aero"
    case genericGrid = "generic-grid"

    public var isMultiCornerFrameless: Bool {
        self == .actionWing || self == .actionAero
    }

    public static func resolve(for hud: HudPackEntry) -> HudV2CompositionMode {
        guard hud.schemaVersion.hasPrefix("0.2") else { return .genericGrid }
        let widgets = hud.widgets
        let powerArc = widgets.first { $0.kind == "arc-gauge" && $0.bind == "powerW" }
        let cadenceArc = widgets.first { $0.kind == "arc-gauge" && $0.bind == "cadenceRpm" }
        let powerDisplay = widgets.first { $0.kind == "display-number" && $0.bind == "powerW" }
        let inclinometer = widgets.first { $0.kind == "inclinometer" && $0.bind == "gradePct" }

        if let inc = inclinometer, powerArc != nil {
            return inc.inclinometerStyle == "aero-horizon" ? .actionAero : .actionWing
        }
        if let pArc = powerArc, cadenceArc != nil {
            return pArc.tickStyle == "zone-radial" ? .chronoDualRing : .watchmakerDualRing
        }
        if let pDisp = powerDisplay, powerArc == nil, inclinometer == nil {
            return pDisp.powerCardStyle == "zone-fill-block" ? .digitsProblock : .digitsStealth
        }
        return .genericGrid
    }
}

/// Pure-declarative skin polarity inferred from scrim/window background luminance (zero hardcoded IDs).
public enum SkinPackPolarity: String, Sendable, Equatable, CaseIterable {
    case light
    case dark
    case dual

    public var supportsLight: Bool { self == .light || self == .dual }
    public var supportsDark: Bool { self == .dark || self == .dual }

    public static func infer(for pack: ValidatedOpenPack) -> SkinPackPolarity {
        guard let skin = pack.skinEntry else { return .dual }
        if let firstStop = skin.scrimStops?.stops.first?.color,
           let parsed = PackRgbaColor.parse(firstStop) {
            let luma = 0.2126 * parsed.r + 0.7152 * parsed.g + 0.0722 * parsed.b
            return luma < 0.35 ? .dark : .light
        }
        if skin.heroArtworkRef != nil,
           let bgRaw = skin.modes["light"]?["window.background"],
           let parsed = PackRgbaColor.parse(bgRaw) {
            let luma = 0.2126 * parsed.r + 0.7152 * parsed.g + 0.0722 * parsed.b
            return luma < 0.35 ? .dark : .light
        }
        if let lightRaw = skin.modes["light"]?["window.background"],
           let darkRaw = skin.modes["dark"]?["window.background"],
           let lightParsed = PackRgbaColor.parse(lightRaw),
           let darkParsed = PackRgbaColor.parse(darkRaw) {
            let lightLuma = 0.2126 * lightParsed.r + 0.7152 * lightParsed.g + 0.0722 * lightParsed.b
            let darkLuma = 0.2126 * darkParsed.r + 0.7152 * darkParsed.g + 0.0722 * darkParsed.b
            if lightLuma < 0.35 && darkLuma < 0.35 { return .dark }
            if lightLuma >= 0.35 && darkLuma >= 0.35 { return .light }
        }
        return .dual
    }
}

/// 3-way appearance mode shared across Desktop, iPadOS, and Android.
public enum AppThemeMode: String, Sendable, Equatable, CaseIterable, Codable {
    case system
    case light
    case dark

    public var labelZh: String {
        switch self {
        case .system: return "跟随系统"
        case .light: return "亮色"
        case .dark: return "暗色"
        }
    }

    public func resolveIsDark(systemIsDark: Bool) -> Bool {
        switch self {
        case .system: return systemIsDark
        case .light: return false
        case .dark: return true
        }
    }
}

/// Pure-Swift Skin v0.2 `heroArtworkRef` + `scrimStops` resolver for ThemeRegistry consumers.
public struct ResolvedSkinV2Presentation: Sendable, Equatable {
    public let heroArtworkRelativeRef: String?
    public let heroArtworkURL: URL?
    public let heroArtworkMediaType: String?
    public let scrimAngleDeg: Double?
    public let scrimStops: [(position: Double, color: PackRgbaColor)]

    public static func == (lhs: ResolvedSkinV2Presentation, rhs: ResolvedSkinV2Presentation) -> Bool {
        lhs.heroArtworkRelativeRef == rhs.heroArtworkRelativeRef
            && lhs.heroArtworkURL == rhs.heroArtworkURL
            && lhs.heroArtworkMediaType == rhs.heroArtworkMediaType
            && lhs.scrimAngleDeg == rhs.scrimAngleDeg
            && lhs.scrimStops.count == rhs.scrimStops.count
            && zip(lhs.scrimStops, rhs.scrimStops).allSatisfy { $0.position == $1.position && $0.color == $1.color }
    }

    public static func resolve(from pack: ValidatedOpenPack) -> ResolvedSkinV2Presentation? {
        guard let skin = pack.skinEntry else { return nil }
        let fileRec = skin.heroArtworkRef.flatMap { ref in
            pack.manifest.files.first(where: { $0.path == ref && OpenAssetPackLoader.skinV2HeroMediaTypes.contains($0.mediaType) })
        }
        var parsedStops: [(position: Double, color: PackRgbaColor)] = []
        var validAngle: Double? = nil
        if let scrim = skin.scrimStops,
           scrim.angleDeg.isFinite,
           (0.0...360.0).contains(scrim.angleDeg),
           (2...6).contains(scrim.stops.count) {
            var prev = -1.0
            var allOk = true
            for stop in scrim.stops {
                guard stop.position.isFinite,
                      (0.0...1.0).contains(stop.position),
                      stop.position >= prev,
                      let col = PackRgbaColor.parse(stop.color) else {
                    allOk = false
                    break
                }
                prev = stop.position
                parsedStops.append((position: stop.position, color: col))
            }
            if allOk {
                validAngle = scrim.angleDeg
            } else {
                parsedStops = []
            }
        }
        return ResolvedSkinV2Presentation(
            heroArtworkRelativeRef: fileRec?.path,
            heroArtworkURL: fileRec != nil ? pack.heroArtworkURL : nil,
            heroArtworkMediaType: fileRec?.mediaType,
            scrimAngleDeg: validAngle,
            scrimStops: parsedStops
        )
    }
}

// MARK: - Build 904 Shared Right-Dock HUD Grid Projection (1:1 Parity with Desktop & Android)

public struct CockpitHudProjectedRow: Sendable, Equatable, Identifiable {
    public let id: String
    public let widgets: [HudWidgetSpec]

    public init(rowIndex: Int, widgets: [HudWidgetSpec]) {
        self.id = "row-\(rowIndex)-\(widgets.map(\.id).joined(separator: "-"))"
        self.widgets = widgets
    }
}

public enum CockpitHudGridProjection {
    private static func richnessScore(_ w: HudWidgetSpec) -> Int {
        switch w.kind {
        case "arc-gauge": return 100
        case "inclinometer": return 95
        case "sparkline": return 90
        case "display-number":
            let styled = (w.zoneEdge != nil && w.zoneEdge != "none")
                || (w.headerFillMode != nil && w.headerFillMode != "none")
                || (w.powerCardStyle != nil && w.powerCardStyle != "standard")
            return styled ? 88 : 50
        case "diagonal-bar": return 80
        case "ring": return 60
        case "bar": return 45
        case "number": return 40
        default: return 10
        }
    }

    private static func deduplicateByField(_ widgets: [HudWidgetSpec]) -> [HudWidgetSpec] {
        var bestByField: [String: HudWidgetSpec] = [:]
        for w in widgets {
            guard let field = w.bind else { continue }
            if let existing = bestByField[field] {
                if richnessScore(w) > richnessScore(existing) {
                    bestByField[field] = w
                }
            } else {
                bestByField[field] = w
            }
        }
        let chosenIds = Set(bestByField.values.map(\.id))
        return widgets.filter { $0.bind == nil || chosenIds.contains($0.id) }
    }

    /// Projects any Spec v0.2 HUD pack into clean, non-overlapping right-dock rows:
    /// - Strips purely descriptive top-strip `label` widgets & sparse full-canvas top-bar duplicates (`elapsedSec`/`progress01`).
    /// - Deduplicates repeated telemetry fields within one card (preferring signature v0.2 primitives).
    /// - Preserves v0.1 packs (e.g. `demo/hud/minimal`) untouched.
    public static func resolveRows(for hud: HudPackEntry) -> [CockpitHudProjectedRow] {
        let isV2 = hud.schemaVersion.hasPrefix("0.2")
        let widgets = hud.widgets
        if !isV2 {
            let sorted = widgets.sorted {
                if $0.grid.row != $1.grid.row { return $0.grid.row < $1.grid.row }
                return $0.grid.col < $1.grid.col
            }
            var grouped: [Int: [HudWidgetSpec]] = [:]
            for w in sorted { grouped[w.grid.row, default: []].append(w) }
            return grouped.keys.sorted().enumerated().map { idx, rowKey in
                CockpitHudProjectedRow(rowIndex: idx, widgets: grouped[rowKey] ?? [])
            }
        }

        let cols = hud.layout.columns
        let rows = hud.layout.rows
        let hasRightFlank = widgets.contains { $0.grid.row >= 1 && $0.grid.col >= max(8, cols - 4) }
        let hasCenterLower = widgets.contains {
            $0.grid.row >= 2 && $0.grid.col < max(8, cols - 4) && ($0.grid.col + $0.grid.colSpan) > 3
        }
        let isSparseFullCanvas = cols >= 12 && rows >= 8 && hasRightFlank && !hasCenterLower

        let stripped = widgets.filter { w in
            if w.kind == "label" { return false }
            if isSparseFullCanvas {
                if w.grid.row == 0 && (w.bind == "elapsedSec" || w.slot == "upper" || w.slot == "aux") {
                    return false
                }
                if w.grid.row == 1 && w.bind == "progress01" && w.grid.col >= 2 && (w.grid.col + w.grid.colSpan) <= cols - 2 {
                    return false
                }
            }
            return true
        }

        let unique = deduplicateByField(stripped)

        let arcs = unique.filter { $0.kind == "arc-gauge" }
        let heroPower = unique.filter { w in
            w.kind == "display-number" && w.bind == "powerW" && !arcs.contains { $0.bind == "powerW" }
        }
        let visualAux = unique.filter { $0.kind == "inclinometer" || $0.kind == "sparkline" }
        let diagBars = unique.filter { $0.kind == "diagonal-bar" && $0.bind != "progress01" }
        let completionBars = unique.filter { $0.bind == "progress01" }
        let usedIds = Set((arcs + heroPower + visualAux + diagBars + completionBars).map(\.id))
        let scalarMetrics = unique
            .filter { !usedIds.contains($0.id) }
            .sorted {
                if $0.grid.row != $1.grid.row { return $0.grid.row < $1.grid.row }
                return $0.grid.col < $1.grid.col
            }

        var out: [CockpitHudProjectedRow] = []
        func appendChunked(_ items: [HudWidgetSpec], perRow: Int = 2) {
            var i = 0
            while i < items.count {
                let end = min(i + perRow, items.count)
                out.append(CockpitHudProjectedRow(rowIndex: out.count, widgets: Array(items[i..<end])))
                i = end
            }
        }

        appendChunked(arcs, perRow: 2)
        for hp in heroPower {
            out.append(CockpitHudProjectedRow(rowIndex: out.count, widgets: [hp]))
        }
        appendChunked(visualAux, perRow: 2)
        appendChunked(scalarMetrics, perRow: 2)
        appendChunked(diagBars, perRow: 2)
        for cb in completionBars {
            out.append(CockpitHudProjectedRow(rowIndex: out.count, widgets: [cb]))
        }
        return out
    }
}
