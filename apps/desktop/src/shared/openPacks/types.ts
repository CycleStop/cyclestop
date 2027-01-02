import type { CatalogSegment } from '../segmentContracts'

export const OPEN_PACK_TYPES = ['scene', 'rider', 'skin', 'hud'] as const
export type PackType = (typeof OPEN_PACK_TYPES)[number]

export const OPEN_PACK_SOURCES = ['demo', 'local', 'official'] as const
export type PackSource = (typeof OPEN_PACK_SOURCES)[number]

export type PackMode = 'demo' | 'official'

export const HOST_ENGINE_API = '1.0.0'
export const SUPPORTED_SPEC_SERIES_MAJOR = 0
export const SUPPORTED_SPEC_SERIES_MINOR = 1
export const SUPPORTED_SPEC_MAX_PATCH = 0
export const SUPPORTED_SPEC_MINOR_PATCH_MAP: Readonly<Record<number, number>> = {
  1: 0,
  2: 0
}

export const PACK_CAPABILITY_ALLOWLIST: Readonly<Record<PackType, ReadonlySet<string>>> = {
  scene: new Set(['scene.render.v1', 'scene.route.v1']),
  rider: new Set(['rider.render.v1', 'rider.avatar.v1']),
  skin: new Set(['skin.tokens.v1', 'skin.artwork.v2']),
  hud: new Set(['hud.read.v1', 'hud.primitives.v2'])
}

export const SKIN_V2_HERO_MAX_BYTES = 1_572_864 // 1.5 MiB
export const SKIN_V2_HERO_MAX_EDGE_PX = 2048
export const SKIN_V2_HERO_MEDIA_TYPES: ReadonlySet<string> = new Set(['image/webp', 'image/jpeg'])

export const HUD_TELEMETRY_WHITELIST = [
  'elapsedSec',
  'powerW',
  'heartRateBpm',
  'cadenceRpm',
  'gradePct',
  'progress01',
  'speedKmh'
] as const
export type HudTelemetryField = (typeof HUD_TELEMETRY_WHITELIST)[number]

export interface LocalizedText {
  readonly 'zh-CN': string
  readonly en?: string
  readonly [locale: string]: string | undefined
}

export interface PackAuthor {
  readonly name: string
  readonly id?: string
  readonly role?: string
  readonly homepage?: string
  readonly repository?: string
}

export interface PackContributor {
  readonly name: string
  readonly role: string
  readonly id?: string
  readonly homepage?: string
  readonly repository?: string
  readonly contributionNote?: string
}

export interface PackFileRecord {
  readonly path: string
  readonly mediaType: string
  readonly bytes: number
  readonly sha256: string
  readonly rights: string
}

export interface PackRightsRecord {
  readonly id: string
  readonly source: string
  readonly holder: string
  readonly license: string
  readonly redistributionScope: string
  readonly sourceVersion?: string
  readonly sourceUrl?: string
  readonly licenseTextPath?: string
  readonly proofRef?: string
  readonly modifications?: string
  readonly attributionText?: string
}

export interface PackManifest {
  readonly schemaVersion: string
  readonly type: PackType
  readonly id: string
  readonly version: string
  readonly engineApi: string
  readonly name: LocalizedText
  readonly entry: string
  readonly targetZone?: 'community' | 'official-candidate'
  readonly capabilities: readonly string[]
  readonly license: string
  readonly author: PackAuthor
  readonly contributors: readonly PackContributor[]
  readonly homepage?: string
  readonly repository?: string
  readonly contributionNote?: string
  readonly files: readonly PackFileRecord[]
  readonly rights: readonly PackRightsRecord[]
}

export interface SceneSegmentSample {
  readonly distanceMm: number
  readonly elevationMm: number
  readonly headingUrad: number
  readonly gradeBps: number
}

export interface SceneSegmentSpec {
  readonly id: string
  readonly name: LocalizedText
  readonly topology: 'one-way' | 'loop' | 'out-and-back'
  readonly startDistanceMm: number
  readonly endDistanceMm: number
  readonly totalAscentMm: number
  readonly maxGradeBps: number
  readonly interpolation?: string
  readonly allowReverse?: boolean
  readonly reverseGateOrder?: readonly string[]
  readonly sections?: ReadonlyArray<{
    readonly id: string
    readonly startDistanceMm: number
    readonly endDistanceMm: number
    readonly surface: string
  }>
  readonly samples: readonly SceneSegmentSample[]
}

export interface ScenePackEntry {
  readonly schemaVersion: string
  readonly coordinateSystem: {
    readonly mode: string
    readonly handedness: string
    readonly upAxis: string
    readonly originZeroed: boolean
    readonly distanceUnit: string
    readonly elevationUnit: string
    readonly headingUnit: string
    readonly gradeUnit: string
  }
  readonly geoCompliance: {
    readonly relativeCoordinatesOnly: boolean
    readonly containsNoBordersOrAdminDivisions: boolean
    readonly containsNoSensitiveLocations: boolean
    readonly containsNoUnredactedAerialImagery: boolean
    readonly fitPositionlessOutput: boolean
  }
  readonly world: {
    readonly id: string
    readonly name: LocalizedText
    readonly boundsMeters?: { readonly width: number; readonly length: number; readonly height: number }
    readonly defaultWeatherId: string
    readonly syntheticDemoOnly?: boolean
  }
  readonly segments: readonly SceneSegmentSpec[]
  readonly weatherVariants: ReadonlyArray<{
    readonly id: string
    readonly preset: string
    readonly modifiesPhysics: boolean
    readonly sunElevationDeg?: number
    readonly fogDensity?: number
  }>
  readonly landmarks?: ReadonlyArray<{
    readonly id: string
    readonly segmentId: string
    readonly distanceMm: number
    readonly lateralOffsetMm: number
    readonly kind: string
  }>
  readonly materials?: ReadonlyArray<Record<string, unknown>>
  readonly instances?: ReadonlyArray<Record<string, unknown>>
  readonly budget?: Record<string, unknown>
  readonly preview?: {
    readonly thumbnailPath?: string
    readonly cameraPositionM?: readonly [number, number, number]
    readonly cameraLookAtM?: readonly [number, number, number]
  }
}

export interface RiderBoneSpec {
  readonly id: string
  readonly parentIndex: number
  readonly localPositionM: readonly [number, number, number]
  readonly localRotationQuat: readonly [number, number, number, number]
  readonly maxInfluenceWeight: number
}

export interface RiderPackEntry {
  readonly schemaVersion: string
  readonly units: {
    readonly lengthUnit: string
    readonly upAxis: string
    readonly forwardAxis: string
  }
  readonly skeletonVersion: string
  readonly skeletonTier: 'standard' | 'high'
  readonly restPose: string
  readonly bones: readonly RiderBoneSpec[]
  readonly bodyProfiles: ReadonlyArray<{
    readonly id: string
    readonly heightRangeM: readonly [number, number]
    readonly shoulderWidthRangeM: readonly [number, number]
  }>
  readonly frameAnchors: {
    readonly saddle: readonly [number, number, number]
    readonly stem: readonly [number, number, number]
    readonly frontAxle: readonly [number, number, number]
    readonly rearAxle: readonly [number, number, number]
    readonly crank: readonly [number, number, number]
    readonly leftPedal: readonly [number, number, number]
    readonly rightPedal: readonly [number, number, number]
    readonly visualWheelRadiusM: number
    readonly drivetrainOwnedByHost: boolean
  }
  readonly meshes: ReadonlyArray<{
    readonly id: string
    readonly meshPath: string
    readonly slot: string
    readonly triangles: number
    readonly drawCalls: number
  }>
  readonly lods: ReadonlyArray<{
    readonly level: number
    readonly meshPath: string
    readonly maxTriangles: number
    readonly maxDrawCalls: number
    readonly switchDistanceM: number
  }>
  readonly materials?: ReadonlyArray<{
    readonly id: string
    readonly baseColorTexture?: string
    readonly tintable?: boolean
  }>
  readonly slots: ReadonlyArray<{
    readonly slot: string
    readonly anchor: string
    readonly compatibleBodyProfiles: readonly string[]
    readonly allowColorTint?: boolean
  }>
  readonly concurrency: {
    readonly sixRiderSupported: boolean
    readonly lodCount: number
    readonly allowHostNonSelfDowngrade: boolean
  }
  readonly budget?: {
    readonly singleRiderDrawCalls?: number
    readonly boneCount?: number
    readonly maxTextureEdgePx?: number
  }
  readonly preview?: {
    readonly thumbnailPath?: string
    readonly cameraPositionM?: readonly [number, number, number]
    readonly cameraLookAtM?: readonly [number, number, number]
  }
}

export interface SkinScrimStop {
  readonly position: number
  readonly color: string
}

export interface SkinScrimStopsSpec {
  readonly angleDeg: number
  readonly stops: readonly SkinScrimStop[]
}

export interface SkinPackEntry {
  readonly schemaVersion: string
  readonly designReference?: {
    readonly followsOfficialWorkbenchLightDark?: boolean
    readonly followsOfficialCockpitDarkBase?: boolean
    readonly followsOfficialZoneSemantics?: boolean
  }
  /** Spec v0.2 optional pack-local image/webp or image/jpeg relative path declared in manifest.files[]. */
  readonly heroArtworkRef?: string
  /** Spec v0.2 optional directional gradient scrim for safe workbench typography legibility. */
  readonly scrimStops?: SkinScrimStopsSpec
  readonly modes: {
    readonly light: Readonly<Record<string, string>>
    readonly dark: Readonly<Record<string, string>>
  }
  readonly typography: {
    readonly systemFontRole: string
    readonly bodyFontSizePx: number
    readonly headingFontSizePx: number
    readonly captionFontSizePx: number
    readonly supportsTextScale: boolean
  }
  readonly metrics: {
    readonly radiusSmPx: number
    readonly radiusMdPx: number
    readonly radiusLgPx: number
    readonly spacingUnitPx: number
  }
  readonly touchTargets: {
    readonly desktopMinPx: number
    readonly ipadosMinPt: number
    readonly androidMinDp: number
    readonly pauseEndSpacingDp: number
  }
  readonly protectedSurfaces: {
    readonly respectEmergencyUnloadZone: boolean
    readonly respectLegalAndConsentZones: boolean
    readonly respectBrandAndSystemAlerts: boolean
    readonly respectRidingHudIsolation: boolean
  }
}

export interface HudWidgetGrid {
  readonly col: number
  readonly row: number
  readonly colSpan: number
  readonly rowSpan: number
}

export const HUD_V1_WIDGET_KINDS = ['number', 'ring', 'bar', 'label'] as const
export type HudV1WidgetKind = (typeof HUD_V1_WIDGET_KINDS)[number]

export const HUD_V2_WIDGET_KINDS = [
  'display-number',
  'arc-gauge',
  'diagonal-bar',
  'inclinometer',
  'sparkline'
] as const
export type HudV2WidgetKind = (typeof HUD_V2_WIDGET_KINDS)[number]
export type HudWidgetKind = HudV1WidgetKind | HudV2WidgetKind

export const HUD_V2_ARC_SWEEP_ALLOWLIST = [180, 224, 243, 270] as const
export type HudV2ArcSweepDeg = (typeof HUD_V2_ARC_SWEEP_ALLOWLIST)[number]

export interface HudWidgetSpec {
  readonly id: string
  readonly kind: HudWidgetKind
  readonly bind?: HudTelemetryField
  readonly fallbackKind?: HudV1WidgetKind
  readonly text?: string
  readonly hostTruncate?: boolean
  readonly emptyFallback?: string
  readonly slot?: string
  readonly label?: string
  readonly unit?: string
  readonly foregroundColor?: string
  readonly grid: HudWidgetGrid
  // display-number v0.2 parameters
  readonly face?: 'upright' | 'race'
  readonly fontRole?: 'condensed-italic' | 'metric-bold' | 'upright' | 'race'
  readonly size?: 'S' | 'M' | 'L'
  readonly zoneEdge?: 'left' | 'top' | 'none'
  readonly headerFillMode?: 'none' | 'solid-gold' | 'zone-band' | 'dark-tint'
  readonly powerCardStyle?: 'minimal-dark' | 'zone-fill-block' | 'frameless-keyline' | 'standard'
  readonly keylinePx?: number
  // arc-gauge v0.2 parameters
  readonly startAngleDeg?: number
  readonly sweepDeg?: HudV2ArcSweepDeg
  readonly ticksStep?: number
  readonly tickCount?: number
  readonly tickStyle?: 'precision-fine' | 'zone-radial' | 'wing-blades' | 'minimal'
  readonly zoneSegmented?: boolean
  readonly targetBracket?: boolean
  readonly needleStyle?: 'pointer' | 'wedge' | 'wing' | 'dot' | 'none'
  // diagonal-bar v0.2 parameters
  readonly skewDeg?: number
  readonly segments?: number
  readonly scaleMax?: number
  readonly colorRamp?: 'speed-spectrum' | 'power-zone' | 'cadence-cyan' | 'warm-gold' | 'monochrome'
  // inclinometer v0.2 parameters
  readonly minGrade?: number
  readonly maxGrade?: number
  readonly colorScale?: 'climbpro6'
  readonly inclinometerStyle?: 'road-bike' | 'aero-horizon' | 'minimal-bar'
  readonly showHorizonBike?: boolean
  readonly scrimMode?: 'radial' | 'linear' | 'none'
  // sparkline v0.2 parameters
  readonly samples?: number
  readonly windowSec?: number
  readonly strokeWidthPx?: number
  readonly fillAlpha?: number
  readonly zoneColored?: boolean
}

export interface HudPackEntry {
  readonly schemaVersion: string
  readonly layout: {
    readonly name: string
    readonly columns: number
    readonly rows: number
  }
  readonly telemetryContract: {
    readonly readOnly: boolean
    readonly requiredFields: readonly HudTelemetryField[]
    readonly optionalFields?: readonly HudTelemetryField[]
    readonly staleValuePolicy: string
    readonly zeroValueDisplay: string
  }
  readonly typography: {
    readonly tabularNums: boolean
    readonly textColor: string
    readonly accentColor: string
    readonly trackColor: string
  }
  readonly scrim: {
    readonly enabled: boolean
    readonly color: string
    readonly opacity: number
    readonly blurPx: number
  }
  readonly effects: {
    readonly blurPx: number
    readonly backdropFilter: string
    readonly shadowBlurPx: number
    readonly offscreenFilter: string
  }
  readonly performance: {
    readonly refreshHz: number
    readonly estimatedMainThreadP95Ms: number
  }
  readonly viewportCoordination: {
    readonly inputPassthrough: boolean
    readonly respectsTopRightToolbar: boolean
    readonly settingsDrawerMode: string
    readonly respectsFpsCapsule: boolean
    readonly fpsCapsuleBlurPx: number
    readonly safetyTopLayer: {
      readonly reserved: boolean
      readonly allowHide: boolean
      readonly allowRebind: boolean
      readonly allowOverlap: boolean
    }
  }
  readonly widgets: readonly HudWidgetSpec[]
}

export type PackEntryByType = {
  scene: ScenePackEntry
  rider: RiderPackEntry
  skin: SkinPackEntry
  hud: HudPackEntry
}

export interface OpenPackIndexEntry<T extends PackType = PackType> {
  readonly source: PackSource
  readonly path: string
  readonly digest: string
  readonly manifest: PackManifest
  readonly entry: PackEntryByType[T]
  readonly segmentId?: string
  readonly segment?: CatalogSegment
  readonly thumbnailUrl?: string
}

export interface OpenPackIndex {
  readonly schemaVersion: string
  readonly packs: readonly OpenPackIndexEntry[]
  readonly thirdPartyNotices?: string
}

export interface PackSelectionKey {
  readonly source: PackSource
  readonly type: PackType
  readonly id: string
  readonly version: string
  readonly digest: string
}

export type OpenPackSelectionState = Partial<Record<PackType, PackSelectionKey | null>> & {
  lightSkin?: PackSelectionKey | null
  darkSkin?: PackSelectionKey | null
}

export interface PackDiagnostic {
  readonly code: string
  readonly severity: 'error' | 'warning'
  readonly type?: PackType
  readonly packId?: string
  readonly path?: string
  readonly message: string
}

export interface VerifiedPack<T extends PackType = PackType> {
  readonly key: PackSelectionKey
  readonly source: PackSource
  readonly type: T
  readonly path: string
  readonly digest: string
  readonly manifest: PackManifest
  readonly entry: PackEntryByType[T]
  readonly segmentId?: string
  readonly segment?: CatalogSegment
  readonly thumbnailUrl?: string
  /** True only when host trust anchor verified an official pack; NEVER derived from manifest self-claims. */
  readonly hostTrustedOfficial: boolean
}

export interface OpenPacksHostSnapshot {
  readonly mode: PackMode
  readonly schemaVersion: string
  readonly packs: readonly OpenPackIndexEntry[]
  readonly diagnostics: readonly PackDiagnostic[]
  readonly thirdPartyNoticesText: string
  readonly thirdPartyNoticesSource: string | null
  readonly trustedOfficialDigests: readonly string[]
}

export interface RideStartSafetyResult {
  readonly allowed: boolean
  readonly code: string | null
  readonly reasons: readonly string[]
  readonly diagnostics: readonly PackDiagnostic[]
}
