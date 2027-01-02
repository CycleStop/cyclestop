import { defaultWorld } from '../shared/sceneWeather'
import type { CameraMode } from '../renderer/src/activity/cameraModes'
import type { QualityPreset } from '../renderer/src/activity/sceneLandscape'
import type { RiderPackSelection } from '../renderer/src/activity/cyclist/proceduralRiderAssembler'
import {
  normalizeBaseGraphicsPreset,
  normalizeGraphicsPreset,
  normalizeRenderEngine,
  normalizeResolutionPreset,
  normalizeSceneDetail,
  type BaseGraphicsPreset,
  type EffectiveRenderEngine,
  type EffectiveSceneDetail,
  type EngineCapabilities,
  type GraphicsPreset,
  type KnownRenderEngine,
  type RenderEnginePreference,
  type ResolutionPreset,
  type RestrictionReason,
  type RideRenderSummary,
  type SceneDetailPreference
} from '../shared/graphicsPreferences'
import {
  DEFAULT_RIDER_APPEARANCE,
  resolveRiderAppearancePreference,
  type RiderAppearancePreference
} from '../shared/riderAppearance'
import type {
  LoadingStageId,
  LoadingStatusMessage,
  StageTimingMap
} from '../shared/loadingProtocol'
import type {
  GateNextKind,
  GatePhase,
  GatePlanMessage,
  GateStepMessage,
  GateTransitionCause
} from '../renderer/src/activity/gateScheduler'

export type {
  GateNextKind,
  GatePhase,
  GatePlanMessage,
  GateStepMessage,
  GateTransitionCause,
  LoadingStageId,
  LoadingStatusMessage,
  StageTimingMap
}

export const CYCLEKIT_3D_PORT_INIT = 'cyclekit-3d-port-init' as const
export const DEFAULT_MOBILE_WORLD_ID =
  defaultWorld

export type MobileQualityTier = 1 | 2 | 3

export type MobileTierProfile = Readonly<{
  tier: MobileQualityTier
  quality: QualityPreset
  fpsCap: number
  dprCap: number
  maxPixels: number
  shadowMapCap: number
  disableWaterReflection: boolean
}>

export const MOBILE_TIER_PROFILES: Readonly<Record<MobileQualityTier, MobileTierProfile>> = Object.freeze({
  1: Object.freeze({
    tier: 1,
    quality: 'low',
    fpsCap: 60,
    dprCap: 1.0,
    maxPixels: 960_000,
    shadowMapCap: 0,
    disableWaterReflection: true
  }),
  2: Object.freeze({
    tier: 2,
    quality: 'standard',
    fpsCap: 60,
    dprCap: 1.25,
    maxPixels: 1_650_000,
    shadowMapCap: 1024,
    // C2: standard preset defaults waterReflections to false
    disableWaterReflection: true
  }),
  3: Object.freeze({
    tier: 3,
    quality: 'high',
    fpsCap: 60,
    dprCap: 1.42,
    maxPixels: 2_400_000,
    shadowMapCap: 1536,
    disableWaterReflection: false
  })
})

export type MobileWorldSummary = Readonly<{
  worldId: string
  name: string
  biomeTheme: 'alpine' | 'pine' | 'shore'
  role: 'benchmark' | 'stress' | 'smoke'
}>

export type PoseMessage = {
  type: 'pose'
  seq: number
  speedMps: number
  powerW: number
  cadenceRpm: number
  gradePct: number
  distanceM: number
  routeSMeters?: number
  segmentId?: string
  turnaroundProgress?: number
  elapsedS: number
  tsMs: number
}

export type GraphicsWireFields = {
  preset?: GraphicsPreset
  basePreset?: BaseGraphicsPreset
  resolutionPreset?: ResolutionPreset
  dynamicResolution?: boolean
  sceneDetail?: SceneDetailPreference
  shadows?: boolean
  windParticles?: boolean
  waterReflections?: boolean
  msaa?: boolean
  renderEngine?: RenderEnginePreference
  laoshanCoastRestore?: boolean
  laoshanSummer?: 'sunny' | 'shower' | false
  longjingSpring?: 'clear' | 'after' | false
  sayramSeason?: 'spring' | 'winter'
  deviceMaxPixels?: number
  restrictionReasons?: RestrictionReason[]
  platform?: 'ipados' | 'android'
  appVersion?: string
  buildNumber?: string
}

export type ConfigMessage = GraphicsWireFields & {
  type: 'config'
  worldId?: string
  qualityTier?: MobileQualityTier
  fpsCap?: number
  dprCap?: number
  maxPixels?: number
  shadowMapCap?: number
  cameraMode?: CameraMode
  riderAppearance?: RiderAppearancePreference
  riderPack?: RiderPackSelection | null
}

export type InitMessage = GraphicsWireFields & {
  type: 'init'
  worldId?: string
  qualityTier?: MobileQualityTier
  fpsCap?: number
  dprCap?: number
  maxPixels?: number
  shadowMapCap?: number
  cameraMode?: CameraMode
  riderAppearance?: RiderAppearancePreference
  riderPack?: RiderPackSelection | null
}

export type ControlAction =
  | 'pause'
  | 'resume'
  | 'rebuild'
  | 'simulateContextLoss'
  | 'setCamera'
  | 'flushRenderSummary'

export type ControlMessage = {
  type: 'control'
  action: ControlAction
  cameraMode?: CameraMode
}

export type SquadPeerWireLike = {
  peerId: string
  userId: string
  displayName: string
  slot: number
  online: boolean
  stale: boolean
  ready?: boolean
  trainerReady?: boolean
  rideKind?: 'segment_sim' | 'workout'
  activeSegmentId: string
  sMeters: number
  speedMps: number
  powerWatts: number
  wkg: number
  cadenceRpm: number
  isCoasting: boolean
  phase?: 'warmup' | 'lead_in' | 'in_segment' | 'descent' | 'turnaround' | 'cooldown' | 'workout'
  activityState?: 'waiting' | 'running' | 'paused'
  segmentElapsedSec?: number
  completed?: boolean
  finalSegmentSec?: number | null
  cleanEffort?: boolean
  seq: number
  lastStateAtMs: number
  isSelf?: boolean
  isLocalPacer: boolean
  color: string
  targetWkg?: number
}

export type SquadPeersMessage = {
  type: 'squad_peers'
  selfSlot: number | null
  active: boolean
  localSegmentId?: string | null
  peers: readonly SquadPeerWireLike[]
}

export type InboundMessage =
  | PoseMessage
  | ConfigMessage
  | InitMessage
  | ControlMessage
  | SquadPeersMessage
  | GatePlanMessage
  | GateStepMessage

export type BootReadyMessage = {
  type: 'boot_ready'
  gatesV1?: boolean
}

export type ReadyMessage = {
  type: 'ready'
  generation?: number
  gatesV1?: boolean
  worldId: string
  tier: MobileQualityTier
  renderer: string
  availableWorlds: readonly MobileWorldSummary[]
  requestedEngine?: KnownRenderEngine
  effectiveEngine?: EffectiveRenderEngine
  engineFallbackTriggered?: boolean
  engineCapabilities?: EngineCapabilities
  fallbackReason?: string | null
  gpuTier?: string
  targetBufferWidth?: number
  targetBufferHeight?: number
  actualBufferWidth?: number
  actualBufferHeight?: number
  effectiveFpsCap?: number
  restrictionReasons?: RestrictionReason[]
  startupMs?: number
  stageTimingsMs?: StageTimingMap
}

export type RebuildingMessage = {
  type: 'rebuilding'
  generation: number
  reason: string
}

export type StatsMessage = {
  type: 'stats'
  generation?: number
  fps: number
  frameTimeMs: number
  drawCalls: number
  triangles: number
  worldId: string
  tier: MobileQualityTier
  rebuildCount: number
  glslErrors: number
  lastGlslError?: string
  requestedEngine?: KnownRenderEngine
  effectiveEngine?: EffectiveRenderEngine
  engineFallbackTriggered?: boolean
  engineCapabilities?: EngineCapabilities
  fallbackReason?: string | null
  gpuTier?: string
  targetBufferWidth?: number
  targetBufferHeight?: number
  actualBufferWidth?: number
  actualBufferHeight?: number
  effectiveFpsCap?: number
  p95FrameMs?: number
  longFrameCountOver100ms?: number
  dynamicScaleActive?: boolean
  restrictionReasons?: RestrictionReason[]
}

export type RenderSummaryMessage = {
  type: 'render_summary'
  generation?: number
  summary: RideRenderSummary
}

export type ContextLostMessage = {
  type: 'context_lost'
  generation?: number
  rebuildAttempt: number
  terminal?: boolean
}

export type ContextRebuiltMessage = {
  type: 'context_rebuilt'
  generation?: number
  rebuildCount: number
  elapsedMs: number
}

export type ErrorMessage = {
  type: 'error'
  generation?: number
  code: string
  message: string
  terminal?: boolean
  worldId?: string
  tier?: MobileQualityTier
}

export type OutboundMessage =
  | BootReadyMessage
  | ReadyMessage
  | LoadingStatusMessage
  | RebuildingMessage
  | StatsMessage
  | RenderSummaryMessage
  | ContextLostMessage
  | ContextRebuiltMessage
  | ErrorMessage

export type ResolvedViewportConfig = Readonly<{
  worldId: string
  tier: MobileQualityTier
  quality: QualityPreset
  fpsCap: number
  dprCap: number
  maxPixels: number
  deviceMaxPixels: number
  shadowMapCap: number
  disableWaterReflection: boolean
  cameraMode: CameraMode
  riderAppearance: RiderAppearancePreference
  riderPack: RiderPackSelection | null
  preset: GraphicsPreset
  basePreset: BaseGraphicsPreset
  resolutionPreset: ResolutionPreset
  dynamicResolution: boolean
  sceneDetail: EffectiveSceneDetail
  shadows: boolean
  windParticles: boolean
  waterReflections: boolean
  msaa: boolean
  renderEngine: KnownRenderEngine
  laoshanCoastRestore?: boolean
  laoshanSummer?: 'sunny' | 'shower' | false
  longjingSpring?: 'clear' | 'after' | false
  sayramSeason?: 'spring' | 'winter'
  hostRestrictionReasons: readonly RestrictionReason[]
  platform: 'ipados' | 'android'
  appVersion: string
  buildNumber: string
}>

const VALID_CAMERA_MODES: ReadonlySet<string> = new Set(['auto', 'chase', 'scenic', 'cockpit'])
const VALID_SQUAD_RIDE_KINDS: ReadonlySet<string> = new Set(['segment_sim', 'workout'])
const VALID_SQUAD_PHASES: ReadonlySet<string> = new Set([
  'warmup',
  'lead_in',
  'in_segment',
  'descent',
  'turnaround',
  'cooldown',
  'workout'
])
const VALID_SQUAD_ACTIVITY_STATES: ReadonlySet<string> = new Set(['waiting', 'running', 'paused'])
const VALID_GATE_NEXT_KINDS: ReadonlySet<string> = new Set(['target', 'free', 'end', 'unknown'])
const VALID_GATE_PHASES: ReadonlySet<string> = new Set([
  'warmup',
  'work',
  'recovery',
  'free',
  'cooldown',
  'complete',
  'unknown'
])
const VALID_GATE_TRANSITION_CAUSES: ReadonlySet<string> = new Set(['advance', 'skip', 'restore', 'cancel'])
declare const __CYCLEKIT_MOBILE_3D_PREVIEW__: boolean | undefined
const PREVIEW_BUILD_ENABLED =
  typeof __CYCLEKIT_MOBILE_3D_PREVIEW__ === 'boolean'
    ? __CYCLEKIT_MOBILE_3D_PREVIEW__
    : Boolean(import.meta.env?.DEV)

const VALID_CONTROL_ACTIONS: ReadonlySet<string> = new Set(
  PREVIEW_BUILD_ENABLED
    ? ['pause', 'resume', 'rebuild', 'simulateContextLoss', 'setCamera', 'flushRenderSummary']
    : ['pause', 'resume', 'rebuild', 'setCamera', 'flushRenderSummary']
)

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

export function normalizeQualityTier(value: unknown): MobileQualityTier | undefined {
  if (value === 1 || value === '1' || value === 'low' || value === 'tier1') return 1
  if (value === 2 || value === '2' || value === 'standard' || value === 'medium' || value === 'tier2') return 2
  if (value === 3 || value === '3' || value === 'high' || value === 'tier3') return 3
  return undefined
}

export function normalizeLaoshanSummer(value: unknown): 'sunny' | 'shower' | false | undefined {
  if (value === false) return false
  if (typeof value !== 'string') return undefined
  const candidate = value.trim().toLowerCase()
  if (candidate === 'sunny' || candidate === 'shower') return candidate
  return undefined
}

export function normalizeSayramSeason(value: unknown): 'spring' | 'winter' | undefined {
  return value === 'spring' || value === 'winter' ? value : undefined
}

export function normalizeLongjingSpring(value: unknown): 'clear' | 'after' | false | undefined {
  if (value === false) return false
  if (typeof value !== 'string') return undefined
  const candidate = value.trim().toLowerCase()
  if (candidate === 'clear' || candidate === 'after') return candidate
  return undefined
}

export function normalizeCameraMode(value: unknown): CameraMode | undefined {
  if (typeof value !== 'string') return undefined
  const candidate = value.trim().toLowerCase()
  return VALID_CAMERA_MODES.has(candidate) ? (candidate as CameraMode) : undefined
}

function parseRiderAppearanceField(raw: unknown): RiderAppearancePreference | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const rec = raw as Record<string, unknown>
  const hasKnownKey =
    typeof rec.bodyProfileId === 'string' ||
    typeof rec.kitId === 'string' ||
    typeof rec.helmetId === 'string' ||
    typeof rec.shoeId === 'string' ||
    typeof rec.lensId === 'string' ||
    typeof rec.sockTone === 'string' ||
    typeof rec.bikeModelId === 'string'
  if (!hasKnownKey) return undefined
  return resolveRiderAppearancePreference(rec as Partial<RiderAppearancePreference>)
}

const SAFE_PACK_ID_PATTERN = /^[a-z0-9._/-]{1,256}$/i

function parseRiderPackField(raw: unknown): RiderPackSelection | null | undefined {
  if (raw === undefined) return undefined
  if (raw === null) return null
  if (typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const rec = raw as Record<string, unknown>
  const id = typeof rec.id === 'string' ? rec.id.trim() : ''
  if (!id || !SAFE_PACK_ID_PATTERN.test(id) || id.includes('..')) return undefined
  const source =
    rec.source === 'demo' || rec.source === 'local' || rec.source === 'official'
      ? rec.source
      : undefined
  const version = typeof rec.version === 'string' && rec.version.trim() ? rec.version.trim() : undefined
  const digest = typeof rec.digest === 'string' && rec.digest.trim() ? rec.digest.trim() : undefined
  const path =
    typeof rec.path === 'string' && rec.path.trim() && !rec.path.includes('..')
      ? rec.path.trim()
      : undefined
  const skeletonVersion =
    typeof rec.skeletonVersion === 'string' && rec.skeletonVersion.trim()
      ? rec.skeletonVersion.trim()
      : undefined
  const skeletonTier =
    typeof rec.skeletonTier === 'string' && rec.skeletonTier.trim()
      ? rec.skeletonTier.trim()
      : undefined
  const visualWheelRadiusM = finiteNumber(rec.visualWheelRadiusM)
  return Object.freeze({
    id,
    ...(source ? { source } : {}),
    ...(version ? { version } : {}),
    ...(digest ? { digest } : {}),
    ...(path ? { path } : {}),
    ...(skeletonVersion ? { skeletonVersion } : {}),
    ...(skeletonTier ? { skeletonTier } : {}),
    ...(visualWheelRadiusM !== undefined ? { visualWheelRadiusM } : {})
  })
}

export function resolveViewportConfig(
  current: ResolvedViewportConfig,
  patch: Partial<Omit<ConfigMessage, 'type'>>
): ResolvedViewportConfig {
  const tier = patch.qualityTier ?? current.tier
  const tierChanged = patch.qualityTier !== undefined && patch.qualityTier !== current.tier
  const presetProfile = MOBILE_TIER_PROFILES[tier]
  const fpsCapRaw = patch.fpsCap !== undefined ? patch.fpsCap : tierChanged ? presetProfile.fpsCap : current.fpsCap
  const dprCapRaw = patch.dprCap !== undefined ? patch.dprCap : tierChanged ? presetProfile.dprCap : current.dprCap
  const maxPixelsRaw =
    patch.maxPixels !== undefined ? patch.maxPixels : tierChanged ? presetProfile.maxPixels : current.maxPixels
  const shadowCapRaw =
    patch.shadowMapCap !== undefined ? patch.shadowMapCap : tierChanged ? presetProfile.shadowMapCap : current.shadowMapCap

  const sceneDetailPref = patch.sceneDetail !== undefined ? normalizeSceneDetail(patch.sceneDetail) : undefined
  const effectiveSceneDetail: EffectiveSceneDetail =
    sceneDetailPref && sceneDetailPref !== 'follow_preset'
      ? sceneDetailPref
      : tierChanged
        ? (presetProfile.quality === 'low' ? 'low' : presetProfile.quality === 'high' ? 'high' : 'medium')
        : current.sceneDetail

  const effectiveQuality: QualityPreset =
    effectiveSceneDetail === 'low' ? 'low' : effectiveSceneDetail === 'high' ? 'high' : 'standard'

  const shadows =
    typeof patch.shadows === 'boolean'
      ? patch.shadows
      : patch.shadowMapCap !== undefined
        ? patch.shadowMapCap > 0
        : tierChanged
          ? presetProfile.shadowMapCap > 0
          : current.shadows

  const windParticles =
    typeof patch.windParticles === 'boolean'
      ? patch.windParticles
      : tierChanged
        ? presetProfile.quality !== 'low'
        : current.windParticles

  const waterReflections =
    typeof patch.waterReflections === 'boolean'
      ? patch.waterReflections
      : tierChanged
        ? !presetProfile.disableWaterReflection
        : current.waterReflections

  const msaa =
    typeof patch.msaa === 'boolean'
      ? patch.msaa
      : tierChanged
        ? presetProfile.quality !== 'low'
        : current.msaa

  const effectiveShadowCap = shadows ? Math.max(0, Math.min(2048, Math.floor(shadowCapRaw || (effectiveQuality === 'high' ? 1536 : effectiveQuality === 'standard' ? 1024 : 512)))) : 0
  // P1-07 polish: Persist deviceMaxPixels ceiling inside resolved config so partial updates never loosen hardware cap.
  const nextDeviceMaxPixels =
    typeof patch.deviceMaxPixels === 'number' && Number.isFinite(patch.deviceMaxPixels) && patch.deviceMaxPixels > 0
      ? Math.max(100_000, Math.min(2_400_000, Math.round(patch.deviceMaxPixels)))
      : current.deviceMaxPixels
  const boundedMaxPixels = Math.max(100_000, Math.min(nextDeviceMaxPixels, Math.round(maxPixelsRaw)))

  return Object.freeze({
    worldId: patch.worldId && patch.worldId.trim() ? patch.worldId.trim() : current.worldId,
    tier,
    quality: effectiveQuality,
    fpsCap: Math.max(15, Math.min(120, Math.round(fpsCapRaw))),
    dprCap: Math.max(0.1, Math.min(2.5, dprCapRaw)),
    maxPixels: boundedMaxPixels,
    deviceMaxPixels: nextDeviceMaxPixels,
    shadowMapCap: effectiveShadowCap,
    disableWaterReflection: !waterReflections,
    cameraMode: patch.cameraMode ?? current.cameraMode,
    riderAppearance: patch.riderAppearance ?? current.riderAppearance,
    riderPack: patch.riderPack !== undefined ? patch.riderPack : current.riderPack,
    preset: patch.preset !== undefined ? normalizeGraphicsPreset(patch.preset, current.preset) : current.preset,
    basePreset: patch.basePreset !== undefined ? normalizeBaseGraphicsPreset(patch.basePreset, current.basePreset) : current.basePreset,
    resolutionPreset:
      patch.resolutionPreset !== undefined ? normalizeResolutionPreset(patch.resolutionPreset) : current.resolutionPreset,
    dynamicResolution:
      typeof patch.dynamicResolution === 'boolean' ? patch.dynamicResolution : current.dynamicResolution,
    sceneDetail: effectiveSceneDetail,
    shadows,
    windParticles,
    waterReflections,
    msaa,
    renderEngine: patch.renderEngine !== undefined ? normalizeRenderEngine(patch.renderEngine) : current.renderEngine,
    laoshanCoastRestore:
      patch.laoshanCoastRestore !== undefined ? patch.laoshanCoastRestore : current.laoshanCoastRestore,
    laoshanSummer:
      patch.laoshanSummer !== undefined ? patch.laoshanSummer : current.laoshanSummer,
    sayramSeason: patch.sayramSeason ?? (patch.worldId && patch.worldId !== current.worldId
      ? undefined : current.sayramSeason),
    longjingSpring:
      patch.longjingSpring !== undefined ? patch.longjingSpring : current.longjingSpring,
    hostRestrictionReasons: Array.isArray(patch.restrictionReasons)
      ? Object.freeze(patch.restrictionReasons.filter((x): x is string => typeof x === 'string' && x.length > 0))
      : current.hostRestrictionReasons,
    platform: patch.platform ?? current.platform,
    appVersion: patch.appVersion ?? current.appVersion,
    buildNumber: patch.buildNumber ?? current.buildNumber
  })
}

export function defaultViewportConfig(
  worldId: string = DEFAULT_MOBILE_WORLD_ID,
  tier: MobileQualityTier = 3,
  cameraMode: CameraMode = 'chase',
  riderAppearance: RiderAppearancePreference = DEFAULT_RIDER_APPEARANCE,
  riderPack: RiderPackSelection | null = null
): ResolvedViewportConfig {
  const preset = MOBILE_TIER_PROFILES[tier]
  return Object.freeze({
    worldId,
    tier,
    quality: preset.quality,
    fpsCap: preset.fpsCap,
    dprCap: preset.dprCap,
    maxPixels: preset.maxPixels,
    deviceMaxPixels: 2_400_000,
    shadowMapCap: preset.shadowMapCap,
    disableWaterReflection: preset.disableWaterReflection,
    cameraMode,
    riderAppearance,
    riderPack,
    preset: preset.quality,
    basePreset: preset.quality,
    resolutionPreset: 'auto',
    dynamicResolution: true,
    sceneDetail: preset.quality === 'low' ? 'low' : preset.quality === 'high' ? 'high' : 'medium',
    shadows: preset.shadowMapCap > 0,
    windParticles: preset.quality !== 'low',
    waterReflections: !preset.disableWaterReflection,
    msaa: preset.quality !== 'low',
    renderEngine: 'auto',
    hostRestrictionReasons: Object.freeze([]),
    platform: 'ipados',
    appVersion: '0.9.0',
    buildNumber: '0'
  })
}

export function parseInboundMessage(raw: unknown): InboundMessage | null {
  let payload: unknown = raw
  if (typeof raw === 'string') {
    try {
      payload = JSON.parse(raw)
    } catch {
      return null
    }
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null
  const record = payload as Record<string, unknown>

  if (record.type === 'pose') {
    const seq = finiteNumber(record.seq)
    const speedMps = finiteNumber(record.speedMps)
    const powerW = finiteNumber(record.powerW)
    const cadenceRpm = finiteNumber(record.cadenceRpm)
    const gradePct = finiteNumber(record.gradePct)
    const distanceM = finiteNumber(record.distanceM)
    const routeSMeters = finiteNumber(record.routeSMeters)
    const segmentId = typeof record.segmentId === 'string' && /^[a-z0-9-]{1,96}$/.test(record.segmentId) ? record.segmentId : undefined
    const progress = finiteNumber(record.turnaroundProgress)
    const elapsedS = finiteNumber(record.elapsedS)
    const tsMs = finiteNumber(record.tsMs)
    if (
      seq === undefined ||
      speedMps === undefined ||
      powerW === undefined ||
      cadenceRpm === undefined ||
      gradePct === undefined ||
      distanceM === undefined ||
      elapsedS === undefined ||
      tsMs === undefined
    ) {
      return null
    }
    return {
      type: 'pose',
      seq,
      speedMps: Math.max(0, speedMps),
      powerW: Math.max(0, powerW),
      cadenceRpm: Math.max(0, cadenceRpm),
      gradePct,
      distanceM: Math.max(0, distanceM),
      ...(segmentId ? { segmentId } : {}),
      ...(progress !== undefined ? { turnaroundProgress: Math.min(1, Math.max(0, progress)) } : {}),
      ...(routeSMeters !== undefined && routeSMeters >= 0 ? { routeSMeters } : {}),
      elapsedS: Math.max(0, elapsedS),
      tsMs
    }
  }

  if (record.type === 'config' || record.type === 'init') {
    const qualityTier = normalizeQualityTier(record.qualityTier)
    const worldId = typeof record.worldId === 'string' && record.worldId.trim() ? record.worldId.trim() : undefined
    const fpsCap = finiteNumber(record.fpsCap)
    const dprCap = finiteNumber(record.dprCap)
    const maxPixels = finiteNumber(record.maxPixels)
    const shadowMapCap = finiteNumber(record.shadowMapCap)
    const cameraMode =
      typeof record.cameraMode === 'string' && VALID_CAMERA_MODES.has(record.cameraMode)
        ? (record.cameraMode as CameraMode)
        : undefined
    const riderAppearance = parseRiderAppearanceField(record.riderAppearance)
    const riderPack = parseRiderPackField(record.riderPack)
    const rawPreset = record.preset !== undefined ? record.preset : record.graphicsPreset
    const preset = rawPreset !== undefined ? normalizeGraphicsPreset(rawPreset) : undefined
    const basePreset = record.basePreset !== undefined ? normalizeBaseGraphicsPreset(record.basePreset) : undefined
    const deviceMaxPixels = finiteNumber(record.deviceMaxPixels)
    const resolutionPreset =
      record.resolutionPreset !== undefined ? normalizeResolutionPreset(record.resolutionPreset) : undefined
    const dynamicResolution =
      typeof record.dynamicResolution === 'boolean' ? record.dynamicResolution : undefined
    const sceneDetail = record.sceneDetail !== undefined ? normalizeSceneDetail(record.sceneDetail) : undefined
    const shadows = typeof record.shadows === 'boolean' ? record.shadows : undefined
    const windParticles = typeof record.windParticles === 'boolean' ? record.windParticles : undefined
    const waterReflections = typeof record.waterReflections === 'boolean' ? record.waterReflections : undefined
    const msaa = typeof record.msaa === 'boolean' ? record.msaa : undefined
    const renderEngine =
      typeof record.renderEngine === 'string' ? normalizeRenderEngine(record.renderEngine) : undefined
    const laoshanCoastRestore =
      typeof record.laoshanCoastRestore === 'boolean' ? record.laoshanCoastRestore : undefined
    const laoshanSummer = normalizeLaoshanSummer(record.laoshanSummer)
    const longjingSpring = normalizeLongjingSpring(record.longjingSpring)
    const sayramSeason = normalizeSayramSeason(record.sayramSeason)
    const restrictionReasons = Array.isArray(record.restrictionReasons)
      ? record.restrictionReasons.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
      : undefined
    const platform = record.platform === 'ipados' || record.platform === 'android' ? record.platform : undefined
    const appVersion = typeof record.appVersion === 'string' && record.appVersion.trim() ? record.appVersion.trim() : undefined
    const buildNumber = typeof record.buildNumber === 'string' && record.buildNumber.trim() ? record.buildNumber.trim() : undefined
    return {
      type: record.type,
      ...(worldId !== undefined ? { worldId } : {}),
      ...(qualityTier !== undefined ? { qualityTier } : {}),
      ...(fpsCap !== undefined ? { fpsCap } : {}),
      ...(dprCap !== undefined ? { dprCap } : {}),
      ...(maxPixels !== undefined ? { maxPixels } : {}),
      ...(shadowMapCap !== undefined ? { shadowMapCap } : {}),
      ...(cameraMode !== undefined ? { cameraMode } : {}),
      ...(riderAppearance !== undefined ? { riderAppearance } : {}),
      ...(riderPack !== undefined ? { riderPack } : {}),
      ...(preset !== undefined ? { preset } : {}),
      ...(basePreset !== undefined ? { basePreset } : {}),
      ...(resolutionPreset !== undefined ? { resolutionPreset } : {}),
      ...(dynamicResolution !== undefined ? { dynamicResolution } : {}),
      ...(sceneDetail !== undefined ? { sceneDetail } : {}),
      ...(shadows !== undefined ? { shadows } : {}),
      ...(windParticles !== undefined ? { windParticles } : {}),
      ...(waterReflections !== undefined ? { waterReflections } : {}),
      ...(msaa !== undefined ? { msaa } : {}),
      ...(renderEngine !== undefined ? { renderEngine } : {}),
      ...(laoshanCoastRestore !== undefined ? { laoshanCoastRestore } : {}),
      ...(laoshanSummer !== undefined ? { laoshanSummer } : {}),
      ...(longjingSpring !== undefined ? { longjingSpring } : {}),
      ...(sayramSeason ? { sayramSeason } : {}),
      ...(deviceMaxPixels !== undefined ? { deviceMaxPixels } : {}),
      ...(restrictionReasons !== undefined ? { restrictionReasons } : {}),
      ...(platform !== undefined ? { platform } : {}),
      ...(appVersion !== undefined ? { appVersion } : {}),
      ...(buildNumber !== undefined ? { buildNumber } : {})
    }
  }

  if (record.type === 'control') {
    if (typeof record.action === 'string' && VALID_CONTROL_ACTIONS.has(record.action)) {
      if (record.action === 'setCamera') {
        if (typeof record.cameraMode === 'string' && VALID_CAMERA_MODES.has(record.cameraMode)) {
          return {
            type: 'control',
            action: 'setCamera',
            cameraMode: record.cameraMode as CameraMode
          }
        }
        return null
      }
      return {
        type: 'control',
        action: record.action as ControlAction
      }
    }
    return null
  }

  if (record.type === 'squad_peers') {
    const rawSlot = record.selfSlot
    let selfSlot: number | null = null
    if (rawSlot === null || rawSlot === undefined) {
      selfSlot = null
    } else if (typeof rawSlot === 'number' && Number.isInteger(rawSlot) && rawSlot >= 0 && rawSlot <= 5) {
      selfSlot = rawSlot
    } else {
      return null
    }
    const active = typeof record.active === 'boolean' ? record.active : selfSlot !== null
    let localSegmentId: string | null | undefined = undefined
    if (record.localSegmentId === null) {
      localSegmentId = null
    } else if (typeof record.localSegmentId === 'string') {
      const trimmed = record.localSegmentId.trim()
      localSegmentId = trimmed.length > 0 ? trimmed : null
    } else if (record.localSegmentId !== undefined) {
      return null
    }
    if (!Array.isArray(record.peers)) return null

    const peers: SquadPeerWireLike[] = []
    for (const item of record.peers) {
      if (peers.length >= 5) break
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue
      const p = item as Record<string, unknown>
      const peerId = typeof p.peerId === 'string' && p.peerId.trim() ? p.peerId.trim() : null
      const userId = typeof p.userId === 'string' && p.userId.trim() ? p.userId.trim() : peerId
      const slot = finiteNumber(p.slot)
      const sMeters = finiteNumber(p.sMeters)
      const speedMps = finiteNumber(p.speedMps)
      if (!peerId || !userId || slot === undefined || !Number.isInteger(slot) || slot < 0 || slot > 5) continue
      if (sMeters === undefined || speedMps === undefined) continue

      const rideKind =
        typeof p.rideKind === 'string' && VALID_SQUAD_RIDE_KINDS.has(p.rideKind)
          ? (p.rideKind as SquadPeerWireLike['rideKind'])
          : 'segment_sim'
      const phase =
        typeof p.phase === 'string' && VALID_SQUAD_PHASES.has(p.phase)
          ? (p.phase as SquadPeerWireLike['phase'])
          : rideKind === 'workout'
            ? 'workout'
            : 'in_segment'
      const activityState =
        typeof p.activityState === 'string' && VALID_SQUAD_ACTIVITY_STATES.has(p.activityState)
          ? (p.activityState as SquadPeerWireLike['activityState'])
          : 'running'
      const finalSegmentSec =
        p.finalSegmentSec === null || p.finalSegmentSec === undefined
          ? null
          : finiteNumber(p.finalSegmentSec) ?? null
      const targetWkg = finiteNumber(p.targetWkg)

      peers.push({
        peerId,
        userId,
        displayName: typeof p.displayName === 'string' && p.displayName ? p.displayName : '队友',
        slot,
        online: typeof p.online === 'boolean' ? p.online : true,
        stale: typeof p.stale === 'boolean' ? p.stale : false,
        ready: typeof p.ready === 'boolean' ? p.ready : true,
        trainerReady: typeof p.trainerReady === 'boolean' ? p.trainerReady : true,
        rideKind,
        activeSegmentId: typeof p.activeSegmentId === 'string' ? p.activeSegmentId : '',
        sMeters,
        speedMps: Math.max(0, speedMps),
        powerWatts: Math.max(0, finiteNumber(p.powerWatts) ?? 0),
        wkg: Math.max(0, finiteNumber(p.wkg) ?? 0),
        cadenceRpm: Math.max(0, finiteNumber(p.cadenceRpm) ?? 0),
        isCoasting: typeof p.isCoasting === 'boolean' ? p.isCoasting : false,
        phase,
        activityState,
        segmentElapsedSec: Math.max(0, finiteNumber(p.segmentElapsedSec) ?? 0),
        completed: typeof p.completed === 'boolean' ? p.completed : false,
        finalSegmentSec,
        cleanEffort: typeof p.cleanEffort === 'boolean' ? p.cleanEffort : true,
        seq: finiteNumber(p.seq) ?? 0,
        lastStateAtMs: finiteNumber(p.lastStateAtMs) ?? Date.now(),
        isSelf: typeof p.isSelf === 'boolean' ? p.isSelf : false,
        isLocalPacer: typeof p.isLocalPacer === 'boolean' ? p.isLocalPacer : false,
        color: typeof p.color === 'string' && p.color ? p.color : '#18a8d3',
        ...(targetWkg !== undefined ? { targetWkg } : {})
      })
    }

    return {
      type: 'squad_peers',
      selfSlot,
      active,
      ...(localSegmentId !== undefined ? { localSegmentId } : {}),
      peers
    }
  }

  if (record.type === 'gatePlan') {
    const v = finiteNumber(record.v)
    const sessionEpoch = typeof record.sessionEpoch === 'string' && record.sessionEpoch.trim() ? record.sessionEpoch.trim() : null
    const seq = finiteNumber(record.seq)
    const routeId = typeof record.routeId === 'string' && record.routeId.trim() ? record.routeId.trim() : null
    const routeRevision = typeof record.routeRevision === 'string' && record.routeRevision.trim() ? record.routeRevision.trim() : null
    const leg = finiteNumber(record.leg)
    const effort = finiteNumber(record.effort)
    const startM = finiteNumber(record.startM)
    const endM = finiteNumber(record.endM)
    if (
      v !== 1 ||
      !sessionEpoch ||
      seq === undefined || !Number.isInteger(seq) || seq < 0 ||
      !routeId ||
      !routeRevision ||
      leg === undefined || !Number.isInteger(leg) || leg < 0 ||
      effort === undefined || !Number.isInteger(effort) || effort < 1 ||
      startM === undefined || startM < 0 ||
      endM === undefined || endM <= startM ||
      !Array.isArray(record.sectorEndsM)
    ) {
      return null
    }
    const sectorEndsM: number[] = []
    let prev = startM
    for (const rawEnd of record.sectorEndsM) {
      const n = finiteNumber(rawEnd)
      if (n === undefined || n <= prev || n > endM + 0.5) return null
      sectorEndsM.push(n)
      prev = n
    }
    return {
      v: 1,
      type: 'gatePlan',
      sessionEpoch,
      seq,
      routeId,
      routeRevision,
      leg,
      effort,
      startM,
      endM,
      sectorEndsM
    }
  }

  if (record.type === 'gateStep') {
    const v = finiteNumber(record.v)
    const sessionEpoch = typeof record.sessionEpoch === 'string' && record.sessionEpoch.trim() ? record.sessionEpoch.trim() : null
    const seq = finiteNumber(record.seq)
    const poseSeq = finiteNumber(record.poseSeq)
    const ageMs = finiteNumber(record.ageMs)
    const workoutRevision = typeof record.workoutRevision === 'string' && record.workoutRevision.trim() ? record.workoutRevision.trim() : null
    const stepOrdinal = finiteNumber(record.stepOrdinal)
    const occurrence = finiteNumber(record.occurrence)
    const durationMs = finiteNumber(record.durationMs)
    const remainingMs = finiteNumber(record.remainingMs)
    const running = typeof record.running === 'boolean' ? record.running : null
    const nextKind = typeof record.nextKind === 'string' && VALID_GATE_NEXT_KINDS.has(record.nextKind)
      ? (record.nextKind as GateNextKind)
      : null
    const phase = typeof record.phase === 'string' && VALID_GATE_PHASES.has(record.phase)
      ? (record.phase as GatePhase)
      : null
    const rawTarget = record.targetRatio
    const targetRatio =
      rawTarget === null || rawTarget === undefined
        ? null
        : finiteNumber(rawTarget)
    if (
      v !== 1 ||
      !sessionEpoch ||
      seq === undefined || !Number.isInteger(seq) || seq < 0 ||
      poseSeq === undefined || !Number.isInteger(poseSeq) || poseSeq < 0 ||
      ageMs === undefined || ageMs < 0 ||
      !workoutRevision ||
      stepOrdinal === undefined || !Number.isInteger(stepOrdinal) || stepOrdinal < 0 ||
      occurrence === undefined || !Number.isInteger(occurrence) || occurrence < 0 ||
      durationMs === undefined || durationMs < 0 ||
      remainingMs === undefined || remainingMs < 0 ||
      running === null ||
      !nextKind ||
      !phase ||
      targetRatio === undefined ||
      (targetRatio !== null && targetRatio < 0)
    ) {
      return null
    }
    const rampEndRatio = record.rampEndRatio === undefined || record.rampEndRatio === null
      ? undefined
      : finiteNumber(record.rampEndRatio)
    if (record.rampEndRatio !== undefined && record.rampEndRatio !== null && (rampEndRatio === undefined || rampEndRatio < 0)) {
      return null
    }
    const transitionId = typeof record.transitionId === 'string' && record.transitionId.trim()
      ? record.transitionId.trim()
      : undefined
    const transitionRideM = record.transitionRideM === undefined || record.transitionRideM === null
      ? undefined
      : finiteNumber(record.transitionRideM)
    if (record.transitionRideM !== undefined && record.transitionRideM !== null && (transitionRideM === undefined || transitionRideM < 0)) {
      return null
    }
    const cause = record.cause === undefined || record.cause === null
      ? undefined
      : typeof record.cause === 'string' && VALID_GATE_TRANSITION_CAUSES.has(record.cause)
        ? (record.cause as GateTransitionCause)
        : null
    if (cause === null) return null

    return {
      v: 1,
      type: 'gateStep',
      sessionEpoch,
      seq,
      poseSeq,
      ageMs,
      workoutRevision,
      stepOrdinal,
      occurrence,
      durationMs,
      remainingMs,
      running,
      nextKind,
      phase,
      targetRatio,
      ...(rampEndRatio !== undefined ? { rampEndRatio } : {}),
      ...(transitionId !== undefined ? { transitionId } : {}),
      ...(transitionRideM !== undefined ? { transitionRideM } : {}),
      ...(cause !== undefined ? { cause } : {})
    }
  }

  return null
}

export function encodeRiderAppearanceQueryParams(appearance: RiderAppearancePreference): Record<string, string> {
  const resolved = resolveRiderAppearancePreference(appearance)
  return {
    raBody: resolved.bodyProfileId,
    raKit: resolved.kitId,
    raHelmet: resolved.helmetId,
    raShoe: resolved.shoeId,
    raLens: resolved.lensId,
    raSock: resolved.sockTone,
    raBike: resolved.bikeModelId
  }
}

export function parseRiderAppearanceFromSearchParams(params: URLSearchParams): RiderAppearancePreference | undefined {
  const compact: Record<string, unknown> = {}
  const body = params.get('raBody')?.trim()
  const kit = params.get('raKit')?.trim()
  const helmet = params.get('raHelmet')?.trim()
  const shoe = params.get('raShoe')?.trim()
  const lens = params.get('raLens')?.trim()
  const sock = params.get('raSock')?.trim()
  const bike = params.get('raBike')?.trim()
  if (body) compact.bodyProfileId = body
  if (kit) compact.kitId = kit
  if (helmet) compact.helmetId = helmet
  if (shoe) compact.shoeId = shoe
  if (lens) compact.lensId = lens
  if (sock) compact.sockTone = sock
  if (bike) compact.bikeModelId = bike
  if (Object.keys(compact).length > 0) {
    return parseRiderAppearanceField(compact)
  }
  const rawJson = params.get('riderAppearance')?.trim()
  if (rawJson) {
    try {
      return parseRiderAppearanceField(JSON.parse(rawJson))
    } catch {
      return undefined
    }
  }
  return undefined
}

export function serializeOutboundMessage(message: OutboundMessage): string {
  return JSON.stringify(message)
}
