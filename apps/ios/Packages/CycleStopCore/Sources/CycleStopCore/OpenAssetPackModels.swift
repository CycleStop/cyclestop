import Foundation

// MARK: - Build Mode & Asset Pack Domain Taxonomy

public enum PackBuildMode: String, Sendable, Equatable, Codable, CaseIterable {
    case official
    case demo

    public static func parse(_ raw: String?) -> PackBuildMode {
        let norm = raw?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
        return norm == "official" ? .official : .demo
    }

    public var labelZh: String {
        switch self {
        case .official: return "官方完整模式"
        case .demo: return "公开示范模式"
        }
    }
}

public enum OpenPackType: String, Sendable, Equatable, Hashable, Codable, CaseIterable {
    case scene
    case rider
    case skin
    case hud

    public var labelZh: String {
        switch self {
        case .scene: return "场景"
        case .rider: return "车手"
        case .skin: return "皮肤"
        case .hud: return "HUD 仪表"
        }
    }

    public var expectedEntryFilename: String {
        "\(rawValue).json"
    }

    public var allowedCapabilities: Set<String> {
        switch self {
        case .scene: return ["scene.render.v1", "scene.route.v1"]
        case .rider: return ["rider.render.v1", "rider.avatar.v1"]
        case .skin: return ["skin.tokens.v1", "skin.artwork.v2"]
        case .hud: return ["hud.read.v1", "hud.primitives.v2"]
        }
    }
}

public enum OpenPackSource: String, Sendable, Equatable, Hashable, Codable, CaseIterable {
    case demo
    case local
    case official

    /// Host-assigned zone label (never self-attested by pack manifest).
    public var hostZoneBadgeZh: String {
        switch self {
        case .demo: return "示范内置"
        case .local: return "本地社区"
        case .official: return "官方精选"
        }
    }
}

/// Canonical persistence key for an active pack selection:
/// `(source, type, id, version, digest)`.
public struct OpenPackSelectionKey: Sendable, Equatable, Hashable, Codable {
    public let source: OpenPackSource
    public let type: OpenPackType
    public let id: String
    public let version: String
    public let digest: String

    public init(
        source: OpenPackSource,
        type: OpenPackType,
        id: String,
        version: String,
        digest: String
    ) {
        self.source = source
        self.type = type
        self.id = id
        self.version = version
        self.digest = digest
    }
}

/// Trusted official pack whitelist record (host-owned, out-of-band from manifests).
public struct OfficialPackWhitelistEntry: Sendable, Equatable, Hashable, Codable {
    public let type: OpenPackType
    public let id: String
    public let version: String
    public let digest: String

    public init(type: OpenPackType, id: String, version: String, digest: String) {
        self.type = type
        self.id = id
        self.version = version
        self.digest = digest
    }
}

// MARK: - Verbatim Manifest & Attribution Models

public struct LocalizedPackText: Sendable, Equatable, Hashable, Codable {
    public let zhCN: String?
    public let en: String?

    enum CodingKeys: String, CodingKey {
        case zhCN = "zh-CN"
        case en
    }

    public init(zhCN: String? = nil, en: String? = nil) {
        self.zhCN = zhCN
        self.en = en
    }

    public var preferredZh: String {
        if let zh = zhCN?.trimmingCharacters(in: .whitespacesAndNewlines), !zh.isEmpty {
            return zh
        }
        if let en = en?.trimmingCharacters(in: .whitespacesAndNewlines), !en.isEmpty {
            return en
        }
        return ""
    }

    public var isNonEmpty: Bool {
        !preferredZh.isEmpty
    }
}

public struct PackAuthorRecord: Sendable, Equatable, Hashable, Codable {
    public let name: String
    public let id: String?
    public let role: String?
    public let homepage: String?
    public let repository: String?

    public init(
        name: String,
        id: String? = nil,
        role: String? = nil,
        homepage: String? = nil,
        repository: String? = nil
    ) {
        self.name = name
        self.id = id
        self.role = role
        self.homepage = homepage
        self.repository = repository
    }
}

public struct PackContributorRecord: Sendable, Equatable, Hashable, Codable {
    public let name: String
    public let role: String
    public let id: String?
    public let homepage: String?
    public let repository: String?
    public let contributionNote: String?

    public var stableId: String {
        id ?? "\(name):\(role)"
    }

    public init(
        name: String,
        role: String,
        id: String? = nil,
        homepage: String? = nil,
        repository: String? = nil,
        contributionNote: String? = nil
    ) {
        self.name = name
        self.role = role
        self.id = id
        self.homepage = homepage
        self.repository = repository
        self.contributionNote = contributionNote
    }
}

public struct PackFileRecord: Sendable, Equatable, Hashable, Codable {
    public let path: String
    public let mediaType: String
    public let bytes: Int
    public let sha256: String
    public let rights: String

    public init(
        path: String,
        mediaType: String,
        bytes: Int,
        sha256: String,
        rights: String
    ) {
        self.path = path
        self.mediaType = mediaType
        self.bytes = bytes
        self.sha256 = sha256
        self.rights = rights
    }
}

public struct PackRightsRecord: Sendable, Equatable, Hashable, Codable, Identifiable {
    public let id: String
    public let source: String
    public let holder: String
    public let license: String
    public let redistributionScope: String
    public let sourceVersion: String?
    public let sourceUrl: String?
    public let licenseTextPath: String?
    public let proofRef: String?
    public let modifications: String?
    public let attributionText: String?

    public init(
        id: String,
        source: String,
        holder: String,
        license: String,
        redistributionScope: String,
        sourceVersion: String? = nil,
        sourceUrl: String? = nil,
        licenseTextPath: String? = nil,
        proofRef: String? = nil,
        modifications: String? = nil,
        attributionText: String? = nil
    ) {
        self.id = id
        self.source = source
        self.holder = holder
        self.license = license
        self.redistributionScope = redistributionScope
        self.sourceVersion = sourceVersion
        self.sourceUrl = sourceUrl
        self.licenseTextPath = licenseTextPath
        self.proofRef = proofRef
        self.modifications = modifications
        self.attributionText = attributionText
    }
}

public struct OpenPackManifest: Sendable, Equatable, Hashable, Codable {
    public let schemaVersion: String
    public let type: OpenPackType
    public let id: String
    public let version: String
    public let engineApi: String
    public let name: LocalizedPackText
    public let description: LocalizedPackText?
    public let entry: String
    public let targetZone: String?
    public let capabilities: [String]
    public let license: String
    public let author: PackAuthorRecord
    public let contributors: [PackContributorRecord]
    public let homepage: String?
    public let repository: String?
    public let contributionNote: String?
    public let files: [PackFileRecord]
    public let rights: [PackRightsRecord]

    public init(
        schemaVersion: String,
        type: OpenPackType,
        id: String,
        version: String,
        engineApi: String,
        name: LocalizedPackText,
        description: LocalizedPackText? = nil,
        entry: String,
        targetZone: String? = nil,
        capabilities: [String],
        license: String,
        author: PackAuthorRecord,
        contributors: [PackContributorRecord],
        homepage: String? = nil,
        repository: String? = nil,
        contributionNote: String? = nil,
        files: [PackFileRecord],
        rights: [PackRightsRecord]
    ) {
        self.schemaVersion = schemaVersion
        self.type = type
        self.id = id
        self.version = version
        self.engineApi = engineApi
        self.name = name
        self.description = description
        self.entry = entry
        self.targetZone = targetZone
        self.capabilities = capabilities
        self.license = license
        self.author = author
        self.contributors = contributors
        self.homepage = homepage
        self.repository = repository
        self.contributionNote = contributionNote
        self.files = files
        self.rights = rights
    }
}

/// Verbatim attribution projection carried onto scene cards, detail screens,
/// selection cards, and the standalone About / Acknowledgements view.
public struct OpenPackAttributionSummary: Sendable, Equatable, Hashable {
    public let packName: String
    public let source: OpenPackSource
    public let author: PackAuthorRecord
    public let contributors: [PackContributorRecord]
    public let homepage: String?
    public let repository: String?
    public let contributionNote: String?
    public let license: String
    public let rights: [PackRightsRecord]

    public init(manifest: OpenPackManifest, source: OpenPackSource) {
        self.packName = manifest.name.preferredZh
        self.source = source
        self.author = manifest.author
        self.contributors = manifest.contributors
        self.homepage = manifest.homepage ?? manifest.author.homepage
        self.repository = manifest.repository ?? manifest.author.repository
        self.contributionNote = manifest.contributionNote
        self.license = manifest.license
        self.rights = manifest.rights
    }

    /// Card-level author line preserving primary author verbatim + contributor count if > 0.
    public var cardAuthorLine: String {
        if contributors.isEmpty {
            return author.name
        }
        return "\(author.name) +\(contributors.count)"
    }
}

// MARK: - Domain Entry Models (Scene / Rider / Skin / HUD)

public struct SceneCoordinateSystemSpec: Sendable, Equatable, Codable {
    public let mode: String
    public let handedness: String
    public let upAxis: String
    public let originZeroed: Bool
    public let distanceUnit: String
    public let elevationUnit: String
    public let headingUnit: String
    public let gradeUnit: String
}

public struct SceneGeoComplianceSpec: Sendable, Equatable, Codable {
    public let relativeCoordinatesOnly: Bool
    public let containsNoBordersOrAdminDivisions: Bool
    public let containsNoSensitiveLocations: Bool
    public let containsNoUnredactedAerialImagery: Bool
    public let fitPositionlessOutput: Bool
}

public struct SceneWorldBoundsSpec: Sendable, Equatable, Codable {
    public let width: Double
    public let length: Double
    public let height: Double
}

public struct SceneWorldDescriptor: Sendable, Equatable, Codable {
    public let id: String
    public let name: LocalizedPackText
    public let boundsMeters: SceneWorldBoundsSpec
    public let defaultWeatherId: String
    public let syntheticDemoOnly: Bool?
}

public struct SceneRouteSampleSpec: Sendable, Equatable, Codable {
    public let distanceMm: Int64
    public let elevationMm: Int64
    public let headingUrad: Int64
    public let gradeBps: Int
}

public struct SceneRouteSectionSpec: Sendable, Equatable, Codable {
    public let id: String
    public let startDistanceMm: Int64
    public let endDistanceMm: Int64
    public let surface: String
}

public struct SceneSegmentDescriptor: Sendable, Equatable, Codable {
    public let id: String
    public let name: LocalizedPackText
    public let topology: String
    public let startDistanceMm: Int64
    public let endDistanceMm: Int64
    public let totalAscentMm: Int64
    public let maxGradeBps: Int
    public let interpolation: String
    public let allowReverse: Bool?
    public let reverseGateOrder: [String]?
    public let sections: [SceneRouteSectionSpec]?
    public let samples: [SceneRouteSampleSpec]
}

public struct SceneWeatherVariantSpec: Sendable, Equatable, Codable {
    public let id: String
    public let preset: String
    public let modifiesPhysics: Bool
    public let sunElevationDeg: Double?
    public let fogDensity: Double?
}

public struct ScenePreviewSpec: Sendable, Equatable, Codable {
    public let thumbnailPath: String?
    public let cameraPositionM: [Double]?
    public let cameraLookAtM: [Double]?
}

public struct ScenePackEntry: Sendable, Equatable, Codable {
    public let schemaVersion: String
    public let coordinateSystem: SceneCoordinateSystemSpec
    public let geoCompliance: SceneGeoComplianceSpec
    public let world: SceneWorldDescriptor
    public let segments: [SceneSegmentDescriptor]
    public let weatherVariants: [SceneWeatherVariantSpec]
    public let preview: ScenePreviewSpec?
}

public struct RiderUnitsSpec: Sendable, Equatable, Codable {
    public let lengthUnit: String
    public let upAxis: String
    public let forwardAxis: String
}

public struct RiderBoneSpec: Sendable, Equatable, Codable {
    public let id: String
    public let parentIndex: Int
    public let localPositionM: [Double]
    public let localRotationQuat: [Double]
    public let maxInfluenceWeight: Double
}

public struct RiderBodyProfileSpec: Sendable, Equatable, Codable {
    public let id: String
    public let heightRangeM: [Double]
    public let shoulderWidthRangeM: [Double]
}

public struct RiderFrameAnchorsSpec: Sendable, Equatable, Codable {
    public let saddle: [Double]
    public let stem: [Double]
    public let frontAxle: [Double]
    public let rearAxle: [Double]
    public let crank: [Double]
    public let leftPedal: [Double]
    public let rightPedal: [Double]
    public let visualWheelRadiusM: Double
    public let drivetrainOwnedByHost: Bool
}

public struct RiderMeshSpec: Sendable, Equatable, Codable {
    public let id: String
    public let meshPath: String
    public let slot: String
    public let triangles: Int
    public let drawCalls: Int
}

public struct RiderLodSpec: Sendable, Equatable, Codable {
    public let level: Int
    public let meshPath: String
    public let maxTriangles: Int
    public let maxDrawCalls: Int
    public let switchDistanceM: Double
}

public struct RiderSlotSpec: Sendable, Equatable, Codable {
    public let slot: String
    public let anchor: String
    public let compatibleBodyProfiles: [String]
    public let allowColorTint: Bool?
}

public struct RiderConcurrencySpec: Sendable, Equatable, Codable {
    public let sixRiderSupported: Bool
    public let lodCount: Int
    public let allowHostNonSelfDowngrade: Bool
}

public struct RiderBudgetSpec: Sendable, Equatable, Codable {
    public let singleRiderDrawCalls: Int
    public let boneCount: Int
    public let maxTextureEdgePx: Int
}

public struct RiderPackEntry: Sendable, Equatable, Codable {
    public let schemaVersion: String
    public let units: RiderUnitsSpec
    public let skeletonVersion: String
    public let skeletonTier: String
    public let restPose: String
    public let bones: [RiderBoneSpec]
    public let bodyProfiles: [RiderBodyProfileSpec]
    public let frameAnchors: RiderFrameAnchorsSpec
    public let meshes: [RiderMeshSpec]
    public let lods: [RiderLodSpec]?
    public let slots: [RiderSlotSpec]
    public let concurrency: RiderConcurrencySpec
    public let budget: RiderBudgetSpec
    public let preview: ScenePreviewSpec?
}

public struct SkinDesignReferenceSpec: Sendable, Equatable, Codable {
    public let followsOfficialWorkbenchLightDark: Bool?
    public let followsOfficialCockpitDarkBase: Bool?
    public let followsOfficialZoneSemantics: Bool?
}

public struct SkinTypographySpec: Sendable, Equatable, Codable {
    public let systemFontRole: String
    public let bodyFontSizePx: Double
    public let headingFontSizePx: Double
    public let captionFontSizePx: Double
    public let supportsTextScale: Bool
}

public struct SkinMetricsSpec: Sendable, Equatable, Codable {
    public let radiusSmPx: Double
    public let radiusMdPx: Double
    public let radiusLgPx: Double
    public let spacingUnitPx: Double
}

public struct SkinTouchTargetsSpec: Sendable, Equatable, Codable {
    public let desktopMinPx: Double
    public let ipadosMinPt: Double
    public let androidMinDp: Double
    public let pauseEndSpacingDp: Double
}

public struct SkinProtectedSurfacesSpec: Sendable, Equatable, Codable {
    public let respectEmergencyUnloadZone: Bool
    public let respectLegalAndConsentZones: Bool
    public let respectBrandAndSystemAlerts: Bool
    public let respectRidingHudIsolation: Bool
}

public struct SkinScrimStopSpec: Sendable, Equatable, Codable {
    public let position: Double
    public let color: String

    public init(position: Double, color: String) {
        self.position = position
        self.color = color
    }
}

public struct SkinScrimStopsSpec: Sendable, Equatable, Codable {
    public let angleDeg: Double
    public let stops: [SkinScrimStopSpec]

    public init(angleDeg: Double, stops: [SkinScrimStopSpec]) {
        self.angleDeg = angleDeg
        self.stops = stops
    }
}

public struct SkinPackEntry: Sendable, Equatable, Codable {
    public let schemaVersion: String
    public let designReference: SkinDesignReferenceSpec?
    public let heroArtworkRef: String?
    public let scrimStops: SkinScrimStopsSpec?
    public let modes: [String: [String: String]]
    public let typography: SkinTypographySpec
    public let metrics: SkinMetricsSpec
    public let touchTargets: SkinTouchTargetsSpec
    public let protectedSurfaces: SkinProtectedSurfacesSpec

    public func tokens(forDarkMode isDark: Bool) -> [String: String] {
        if isDark {
            return modes["dark"] ?? modes["light"] ?? [:]
        }
        return modes["light"] ?? modes["dark"] ?? [:]
    }
}

public struct HudLayoutSpec: Sendable, Equatable, Codable {
    public let name: String
    public let columns: Int
    public let rows: Int
}

public struct HudTelemetryContractSpec: Sendable, Equatable, Codable {
    public let readOnly: Bool
    public let requiredFields: [String]
    public let optionalFields: [String]
    public let staleValuePolicy: String
    public let zeroValueDisplay: String
}

public struct HudTypographySpec: Sendable, Equatable, Codable {
    public let tabularNums: Bool
    public let textColor: String
    public let accentColor: String
    public let trackColor: String
}

public struct HudScrimSpec: Sendable, Equatable, Codable {
    public let enabled: Bool
    public let color: String
    public let opacity: Double
    public let blurPx: Double
}

public struct HudEffectsSpec: Sendable, Equatable, Codable {
    public let blurPx: Double
    public let backdropFilter: String
    public let shadowBlurPx: Double
    public let offscreenFilter: String
}

public struct HudPerformanceSpec: Sendable, Equatable, Codable {
    public let refreshHz: Double
    public let estimatedMainThreadP95Ms: Double
}

public struct HudSafetyTopLayerSpec: Sendable, Equatable, Codable {
    public let reserved: Bool
    public let allowHide: Bool
    public let allowRebind: Bool
    public let allowOverlap: Bool
}

public struct HudViewportCoordinationSpec: Sendable, Equatable, Codable {
    public let inputPassthrough: Bool
    public let respectsTopRightToolbar: Bool
    public let settingsDrawerMode: String
    public let respectsFpsCapsule: Bool
    public let fpsCapsuleBlurPx: Double
    public let safetyTopLayer: HudSafetyTopLayerSpec
}

public struct HudWidgetGridSpec: Sendable, Equatable, Codable {
    public let col: Int
    public let row: Int
    public let colSpan: Int
    public let rowSpan: Int
}

public struct HudWidgetSpec: Sendable, Equatable, Codable, Identifiable {
    public let id: String
    public let kind: String // v0.1: "number" | "ring" | "bar" | "label"; v0.2: "display-number" | "arc-gauge" | "diagonal-bar" | "inclinometer" | "sparkline"
    public let bind: String?
    public let fallbackKind: String?
    public let text: String?
    public let hostTruncate: Bool?
    public let emptyFallback: String?
    public let slot: String
    public let grid: HudWidgetGridSpec
    public let foregroundColor: String?
    // v0.2 display-number
    public let face: String?
    public let fontRole: String?
    public let size: String?
    public let zoneEdge: String?
    public let headerFillMode: String?
    public let powerCardStyle: String?
    public let keylinePx: Double?
    // v0.2 arc-gauge
    public let startAngleDeg: Double?
    public let sweepDeg: Int?
    public let ticksStep: Double?
    public let tickCount: Int?
    public let tickStyle: String?
    public let zoneSegmented: Bool?
    public let targetBracket: Bool?
    public let needleStyle: String?
    // v0.2 diagonal-bar
    public let skewDeg: Double?
    public let segments: Int?
    public let scaleMax: Double?
    public let colorRamp: String?
    // v0.2 inclinometer
    public let minGrade: Double?
    public let maxGrade: Double?
    public let colorScale: String?
    public let inclinometerStyle: String?
    public let showHorizonBike: Bool?
    public let scrimMode: String?
    // v0.2 sparkline
    public let samples: Int?
    public let windowSec: Double?
    public let strokeWidthPx: Double?
    public let fillAlpha: Double?
    public let zoneColored: Bool?

    public init(
        id: String,
        kind: String,
        bind: String? = nil,
        fallbackKind: String? = nil,
        text: String? = nil,
        hostTruncate: Bool? = nil,
        emptyFallback: String? = nil,
        slot: String,
        grid: HudWidgetGridSpec,
        foregroundColor: String? = nil,
        face: String? = nil,
        fontRole: String? = nil,
        size: String? = nil,
        zoneEdge: String? = nil,
        headerFillMode: String? = nil,
        powerCardStyle: String? = nil,
        keylinePx: Double? = nil,
        startAngleDeg: Double? = nil,
        sweepDeg: Int? = nil,
        ticksStep: Double? = nil,
        tickCount: Int? = nil,
        tickStyle: String? = nil,
        zoneSegmented: Bool? = nil,
        targetBracket: Bool? = nil,
        needleStyle: String? = nil,
        skewDeg: Double? = nil,
        segments: Int? = nil,
        scaleMax: Double? = nil,
        colorRamp: String? = nil,
        minGrade: Double? = nil,
        maxGrade: Double? = nil,
        colorScale: String? = nil,
        inclinometerStyle: String? = nil,
        showHorizonBike: Bool? = nil,
        scrimMode: String? = nil,
        samples: Int? = nil,
        windowSec: Double? = nil,
        strokeWidthPx: Double? = nil,
        fillAlpha: Double? = nil,
        zoneColored: Bool? = nil
    ) {
        self.id = id
        self.kind = kind
        self.bind = bind
        self.fallbackKind = fallbackKind
        self.text = text
        self.hostTruncate = hostTruncate
        self.emptyFallback = emptyFallback
        self.slot = slot
        self.grid = grid
        self.foregroundColor = foregroundColor
        self.face = face
        self.fontRole = fontRole
        self.size = size
        self.zoneEdge = zoneEdge
        self.headerFillMode = headerFillMode
        self.powerCardStyle = powerCardStyle
        self.keylinePx = keylinePx
        self.startAngleDeg = startAngleDeg
        self.sweepDeg = sweepDeg
        self.ticksStep = ticksStep
        self.tickCount = tickCount
        self.tickStyle = tickStyle
        self.zoneSegmented = zoneSegmented
        self.targetBracket = targetBracket
        self.needleStyle = needleStyle
        self.skewDeg = skewDeg
        self.segments = segments
        self.scaleMax = scaleMax
        self.colorRamp = colorRamp
        self.minGrade = minGrade
        self.maxGrade = maxGrade
        self.colorScale = colorScale
        self.inclinometerStyle = inclinometerStyle
        self.showHorizonBike = showHorizonBike
        self.scrimMode = scrimMode
        self.samples = samples
        self.windowSec = windowSec
        self.strokeWidthPx = strokeWidthPx
        self.fillAlpha = fillAlpha
        self.zoneColored = zoneColored
    }
}

public struct HudPackEntry: Sendable, Equatable, Codable {
    public let schemaVersion: String
    public let layout: HudLayoutSpec
    public let telemetryContract: HudTelemetryContractSpec
    public let typography: HudTypographySpec
    public let scrim: HudScrimSpec
    public let effects: HudEffectsSpec
    public let performance: HudPerformanceSpec
    public let viewportCoordination: HudViewportCoordinationSpec
    public let widgets: [HudWidgetSpec]
}

public enum OpenPackDomainEntry: Sendable, Equatable {
    case scene(ScenePackEntry)
    case rider(RiderPackEntry)
    case skin(SkinPackEntry)
    case hud(HudPackEntry)
}

// MARK: - Validated Pack & Diagnostics

public struct ValidatedOpenPack: Sendable, Equatable, Identifiable {
    public let selectionKey: OpenPackSelectionKey
    public let relativePath: String
    public let manifest: OpenPackManifest
    public let entry: OpenPackDomainEntry
    public let segmentId: String?
    public let rootDirectoryURL: URL?

    public var id: String {
        "\(selectionKey.source.rawValue):\(selectionKey.type.rawValue):\(selectionKey.id)@\(selectionKey.version):\(selectionKey.digest)"
    }

    public var source: OpenPackSource { selectionKey.source }
    public var type: OpenPackType { selectionKey.type }
    public var packId: String { selectionKey.id }
    public var version: String { selectionKey.version }
    public var digest: String { selectionKey.digest }
    public var displayName: String { manifest.name.preferredZh }
    public var attribution: OpenPackAttributionSummary {
        OpenPackAttributionSummary(manifest: manifest, source: source)
    }

    public var sceneEntry: ScenePackEntry? {
        if case .scene(let s) = entry { return s }
        return nil
    }

    public var riderEntry: RiderPackEntry? {
        if case .rider(let r) = entry { return r }
        return nil
    }

    public var skinEntry: SkinPackEntry? {
        if case .skin(let s) = entry { return s }
        return nil
    }

    public var hudEntry: HudPackEntry? {
        if case .hud(let h) = entry { return h }
        return nil
    }

    /// Safe local file URL to a Skin v0.2 pack's validated `heroArtworkRef`, if declared and present.
    public var heroArtworkURL: URL? {
        guard let root = rootDirectoryURL,
              case .skin(let skin) = entry,
              let rel = skin.heroArtworkRef,
              OpenAssetPackLoader.isSafeRelativePackPath(rel),
              manifest.files.contains(where: { $0.path == rel && ($0.mediaType == "image/webp" || $0.mediaType == "image/jpeg") }) else {
            return nil
        }
        let url = root.appendingPathComponent(rel).standardizedFileURL
        guard url.path.hasPrefix(root.standardizedFileURL.path + "/"),
              FileManager.default.fileExists(atPath: url.path) else {
            return nil
        }
        return url
    }

    /// Safe local file URL to the pack's own declared `preview.thumbnailPath` (e.g. `assets/preview.png`), if present.
    public var previewImageURL: URL? {
        guard let root = rootDirectoryURL else { return nil }
        let rel: String?
        switch entry {
        case .scene(let s): rel = s.preview?.thumbnailPath
        case .rider(let r): rel = r.preview?.thumbnailPath
        case .skin, .hud: rel = nil
        }
        guard let rel, OpenAssetPackLoader.isSafeRelativePackPath(rel) else { return nil }
        let url = root.appendingPathComponent(rel).standardizedFileURL
        guard url.path.hasPrefix(root.standardizedFileURL.path + "/"),
              FileManager.default.fileExists(atPath: url.path) else {
            return nil
        }
        return url
    }

    public init(
        selectionKey: OpenPackSelectionKey,
        relativePath: String,
        manifest: OpenPackManifest,
        entry: OpenPackDomainEntry,
        segmentId: String? = nil,
        rootDirectoryURL: URL? = nil
    ) {
        self.selectionKey = selectionKey
        self.relativePath = relativePath
        self.manifest = manifest
        self.entry = entry
        self.segmentId = segmentId
        self.rootDirectoryURL = rootDirectoryURL
    }
}

public struct OpenPackDiagnostic: Sendable, Equatable, Identifiable, Error {
    public enum Severity: String, Sendable, Equatable {
        case info
        case warning
        case error
    }

    public let id: String
    public let domain: OpenPackType?
    public let source: OpenPackSource?
    public let packRef: String
    public let code: String
    public let messageZh: String
    public let severity: Severity

    public var localizedCategoryLabelZh: String {
        switch code {
        case "SELECTION_FROZEN_DURING_RIDE": return "骑行冻结"
        case "SELECTION_FALLBACK": return "单域回退"
        case "BUILTIN_DEMO_OVERRIDE_BLOCKED": return "内置保护"
        case "OFFICIAL_WHITELIST_REJECTED", "SELF_ATTESTATION_FORBIDDEN": return "信任拦截"
        case "OFFICIAL_EXCLUDED_IN_DEMO": return "示范模式"
        default:
            return severity == .error ? "校验隔离" : (severity == .warning ? "运行提示" : "状态说明")
        }
    }

    public init(
        domain: OpenPackType? = nil,
        source: OpenPackSource? = nil,
        packRef: String,
        code: String,
        messageZh: String,
        severity: Severity
    ) {
        self.id = "\(code):\(packRef):\(domain?.rawValue ?? "all")"
        self.domain = domain
        self.source = source
        self.packRef = packRef
        self.code = code
        self.messageZh = messageZh
        self.severity = severity
    }
}

// MARK: - RGBA / WCAG 2.1 Color Utilities

public struct PackRgbaColor: Sendable, Equatable, Hashable {
    public let r: Double // 0...1
    public let g: Double // 0...1
    public let b: Double // 0...1
    public let a: Double // 0...1

    public init(r: Double, g: Double, b: Double, a: Double = 1.0) {
        self.r = min(max(r, 0), 1)
        self.g = min(max(g, 0), 1)
        self.b = min(max(b, 0), 1)
        self.a = min(max(a, 0), 1)
    }

    public static func parse(_ raw: String) -> PackRgbaColor? {
        let s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if s.hasPrefix("#") {
            let hex = String(s.dropFirst())
            guard hex.count == 6 || hex.count == 8,
                  hex.allSatisfy(\.isHexDigit),
                  let val = UInt64(hex, radix: 16) else {
                return nil
            }
            if hex.count == 6 {
                let r = Double((val >> 16) & 0xFF) / 255.0
                let g = Double((val >> 8) & 0xFF) / 255.0
                let b = Double(val & 0xFF) / 255.0
                return PackRgbaColor(r: r, g: g, b: b, a: 1.0)
            } else {
                let r = Double((val >> 24) & 0xFF) / 255.0
                let g = Double((val >> 16) & 0xFF) / 255.0
                let b = Double((val >> 8) & 0xFF) / 255.0
                let a = Double(val & 0xFF) / 255.0
                return PackRgbaColor(r: r, g: g, b: b, a: a)
            }
        }
        if s.hasPrefix("rgba(") && s.hasSuffix(")") {
            let inner = s.dropFirst(5).dropLast(1)
            let parts = inner.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }
            guard parts.count == 4,
                  let r = Double(parts[0]), (0...255).contains(r),
                  let g = Double(parts[1]), (0...255).contains(g),
                  let b = Double(parts[2]), (0...255).contains(b),
                  let a = Double(parts[3]), (0...1).contains(a) else {
                return nil
            }
            return PackRgbaColor(r: r / 255.0, g: g / 255.0, b: b / 255.0, a: a)
        }
        return nil
    }

    public func composited(over background: PackRgbaColor) -> PackRgbaColor {
        let outA = a + background.a * (1.0 - a)
        guard outA > 0 else { return PackRgbaColor(r: 0, g: 0, b: 0, a: 0) }
        return PackRgbaColor(
            r: (r * a + background.r * background.a * (1.0 - a)) / outA,
            g: (g * a + background.g * background.a * (1.0 - a)) / outA,
            b: (b * a + background.b * background.a * (1.0 - a)) / outA,
            a: outA
        )
    }

    public var relativeLuminance: Double {
        func linearize(_ c: Double) -> Double {
            c <= 0.03928 ? (c / 12.92) : pow((c + 0.055) / 1.055, 2.4)
        }
        return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b)
    }

    public static func contrastRatio(_ fg: PackRgbaColor, against bg: PackRgbaColor) -> Double {
        let opaqueBg = bg.a < 1.0 ? bg.composited(over: PackRgbaColor(r: 0, g: 0, b: 0, a: 1)) : bg
        let effectiveFg = fg.a < 1.0 ? fg.composited(over: opaqueBg) : fg
        let l1 = max(effectiveFg.relativeLuminance, opaqueBg.relativeLuminance)
        let l2 = min(effectiveFg.relativeLuminance, opaqueBg.relativeLuminance)
        return (l1 + 0.05) / (l2 + 0.05)
    }
}
