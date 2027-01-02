import {
  buildPackSelectionAnalyticsPayload,
  type NormalizedCockpitHudId,
  type NormalizedUiSkinId
} from './openPacks/packTelemetryAnalytics'

export const KNOWN_RENDER_ENGINES = ['auto', 'webgpu_compat', 'webgl2'] as const
export type KnownRenderEngine = (typeof KNOWN_RENDER_ENGINES)[number]
export type RenderEnginePreference = KnownRenderEngine | (string & {})

export const BASE_GRAPHICS_PRESETS = ['low', 'standard', 'high'] as const
export type BaseGraphicsPreset = (typeof BASE_GRAPHICS_PRESETS)[number]

export const GRAPHICS_PRESETS = ['auto', 'low', 'standard', 'high', 'custom'] as const
export type GraphicsPreset = (typeof GRAPHICS_PRESETS)[number]

export const SCENE_DETAIL_LEVELS = ['follow_preset', 'low', 'medium', 'high'] as const
export type SceneDetailPreference = (typeof SCENE_DETAIL_LEVELS)[number]
export type EffectiveSceneDetail = 'low' | 'medium' | 'high'

export const RESOLUTION_PRESETS = ['auto', 'power_saver', 'balanced', 'crisp'] as const
export type ResolutionPreset = (typeof RESOLUTION_PRESETS)[number]

export const UI_TARGET_FPS_OPTIONS = ['auto', 30, 60] as const
export type TargetFpsPreference = 'auto' | 30 | 60 | 90 | 120

export type EffectiveRenderEngine = 'webgpu' | 'webgpu_compat' | 'webgl2' | (string & {})

export const KNOWN_RESTRICTION_REASONS = [
  'NO_HW_ADAPTER',
  'ADAPTER_FALLBACK',
  'THERMAL_THROTTLE',
  'MEMORY_PRESSURE',
  'PIXEL_BUDGET_CAP',
  'DYNAMIC_RES_DOWNSCALE',
  'HOST_REFRESH_CAP',
  'COMPAT_FEATURE_CAP'
] as const
export type KnownRestrictionReason = (typeof KNOWN_RESTRICTION_REASONS)[number]
export type RestrictionReason = KnownRestrictionReason | (string & {})

export type GraphicsSnapshotType = 'live' | 'last_trial' | 'none'

export type EngineCapabilities = {
  shadowsSupported: boolean
  windParticlesSupported: boolean
  waterReflectionsSupported: boolean
  msaaSupported: boolean
}

export type GraphicsEffects = {
  shadows: boolean
  windParticles: boolean
  waterReflections: boolean
  msaa: boolean
}

export type GraphicsPreferences = {
  preset: GraphicsPreset
  basePreset: BaseGraphicsPreset
  targetFps: TargetFpsPreference
  resolutionPreset: ResolutionPreset
  dynamicResolution: boolean
  sceneDetail: SceneDetailPreference
  shadows: boolean
  windParticles: boolean
  waterReflections: boolean
  msaa: boolean
  showFps: boolean
  renderEngine: RenderEnginePreference
}

export type GraphicsRuntimeSnapshot = {
  sessionActive: boolean
  snapshotType: GraphicsSnapshotType
  sampledAt: string | null
  resolvedAutoPreset: BaseGraphicsPreset
  requestedEngine: RenderEnginePreference
  effectiveEngine: EffectiveRenderEngine | null
  engineFallbackTriggered: boolean
  engineCapabilities: EngineCapabilities
  targetBufferWidth: number | null
  targetBufferHeight: number | null
  actualBufferWidth: number | null
  actualBufferHeight: number | null
  effectiveFpsCap: number | null
  measuredFps: number | null
  p95FrameMs: number | null
  longFrameCountOver100ms: number
  restrictionReasons: RestrictionReason[]
  dynamicScaleActive: boolean
}

export type LongFrameSample = {
  distM: number
  dtMs: number
  telemetryGapMs: number
}

export type RideRenderSummary = {
  schemaVersion: 1
  eventName: 'ride_render_summary'
  recordedAtIso: string
  requestedEngine: string
  actualEngine: string
  fallbackReason: string | null
  qualityPreset: GraphicsPreset
  basePreset: BaseGraphicsPreset
  sceneDetail: EffectiveSceneDetail
  resolutionPreset: ResolutionPreset
  dynamicResolution: boolean
  effects: GraphicsEffects
  worldId: string
  platform: 'macos' | 'windows' | 'ipados' | 'android'
  appVersion: string
  buildNumber: string
  gpuTier: string
  totalFrames: number
  fpsP50: number
  fpsP10: number
  p95FrameMs: number
  below30FpsRatio: number
  longFrameCountOver100ms: number
  longFrameCountOver250ms: number
  maxFrameMs: number
  worstLongFrameRouteSMeters: number | null
  worstLongFrameMs: number | null
  topLongFrames: LongFrameSample[]
  targetBufferWidth: number | null
  targetBufferHeight: number | null
  actualBufferWidth: number | null
  actualBufferHeight: number | null
  effectiveFpsCap: number | null
  dynamicScaleActive: boolean
  restrictionReasons: RestrictionReason[]
  ui_skin_id?: NormalizedUiSkinId
  cockpit_hud_id?: NormalizedCockpitHudId
}

export const MOBILE_PIXEL_BUDGETS = Object.freeze({
  power_saver: 960_000,
  balanced: 1_650_000,
  crisp: 2_400_000
})

export const DESKTOP_PIXEL_BUDGETS = Object.freeze({
  power_saver: 960_000,
  balanced: 2_304_000,
  crisp: 8_294_400
})

export const DESKTOP_DPR_CAPS = Object.freeze({
  power_saver: 1.0,
  balanced: 1.5,
  crisp: 2.0
})

export const MOBILE_DPR_CAPS = Object.freeze({
  power_saver: 1.25,
  balanced: 1.6,
  crisp: 2.0
})

export const FULL_ENGINE_CAPABILITIES: Readonly<EngineCapabilities> = Object.freeze({
  shadowsSupported: true,
  windParticlesSupported: true,
  waterReflectionsSupported: true,
  msaaSupported: true
})

export const COMPAT_ENGINE_CAPABILITIES: Readonly<EngineCapabilities> = Object.freeze({
  shadowsSupported: false,
  windParticlesSupported: true,
  waterReflectionsSupported: false,
  msaaSupported: false
})

export function presetEffectDefaults(base: BaseGraphicsPreset): GraphicsEffects {
  if (base === 'low') {
    return {
      shadows: false,
      windParticles: false,
      waterReflections: false,
      msaa: false
    }
  }
  if (base === 'high') {
    return {
      shadows: true,
      windParticles: true,
      waterReflections: true,
      msaa: true
    }
  }
  // C2: standard preset defaults waterReflections to false
  return {
    shadows: true,
    windParticles: true,
    waterReflections: false,
    msaa: true
  }
}

export function presetDefaultSceneDetail(base: BaseGraphicsPreset): EffectiveSceneDetail {
  if (base === 'low') return 'low'
  if (base === 'high') return 'high'
  return 'medium'
}

export function presetRecommendedResolution(base: BaseGraphicsPreset): Exclude<ResolutionPreset, 'auto'> {
  if (base === 'low') return 'power_saver'
  if (base === 'high') return 'crisp'
  return 'balanced'
}

export function normalizeBaseGraphicsPreset(raw: unknown, fallback: BaseGraphicsPreset = 'standard'): BaseGraphicsPreset {
  if (typeof raw !== 'string') return fallback
  const value = raw.trim().toLowerCase()
  if (value === 'low' || value === 'smooth') return 'low'
  if (value === 'standard' || value === 'medium') return 'standard'
  if (value === 'high') return 'high'
  return fallback
}

export function normalizeGraphicsPreset(raw: unknown, fallback: GraphicsPreset = 'auto'): GraphicsPreset {
  if (typeof raw !== 'string') return fallback
  const value = raw.trim().toLowerCase()
  if (value === 'auto') return 'auto'
  if (value === 'low' || value === 'smooth') return 'low'
  if (value === 'standard' || value === 'medium') return 'standard'
  if (value === 'high') return 'high'
  if (value === 'custom') return 'custom'
  return fallback
}

export function normalizeTargetFps(raw: unknown): TargetFpsPreference {
  if (raw === 'auto') return 'auto'
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const rounded = Math.round(raw)
    if (rounded === 30 || rounded === 60 || rounded === 90 || rounded === 120) return rounded
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim().toLowerCase()
    if (trimmed === 'auto') return 'auto'
    const parsed = Number(trimmed)
    if (parsed === 30 || parsed === 60 || parsed === 90 || parsed === 120) return parsed
  }
  return 'auto'
}

export function normalizeResolutionPreset(raw: unknown): ResolutionPreset {
  if (typeof raw !== 'string') return 'auto'
  const value = raw.trim().toLowerCase()
  if (value === 'power_saver' || value === 'balanced' || value === 'crisp' || value === 'auto') return value
  return 'auto'
}

export function normalizeSceneDetail(raw: unknown): SceneDetailPreference {
  if (typeof raw !== 'string') return 'follow_preset'
  const value = raw.trim().toLowerCase()
  if (value === 'follow_preset' || value === 'low' || value === 'medium' || value === 'high') return value
  return 'follow_preset'
}

export function normalizeRenderEngine(raw: unknown): KnownRenderEngine {
  if (typeof raw !== 'string') return 'auto'
  const value = raw.trim().toLowerCase()
  if (value === 'webgpu_compat' || value === 'webgpu-compat' || value === 'compatibility') return 'webgpu_compat'
  if (value === 'webgl2') return 'webgl2'
  return 'auto'
}

export function defaultGraphicsPreferences(resolvedAutoPreset: BaseGraphicsPreset = 'standard'): GraphicsPreferences {
  const effects = presetEffectDefaults(resolvedAutoPreset)
  return {
    preset: 'auto',
    basePreset: resolvedAutoPreset,
    targetFps: 'auto',
    resolutionPreset: 'auto',
    dynamicResolution: true,
    sceneDetail: 'follow_preset',
    ...effects,
    showFps: false,
    renderEngine: 'auto'
  }
}

export function defaultGraphicsRuntimeSnapshot(resolvedAutoPreset: BaseGraphicsPreset = 'standard'): GraphicsRuntimeSnapshot {
  return {
    sessionActive: false,
    snapshotType: 'none',
    sampledAt: null,
    resolvedAutoPreset,
    requestedEngine: 'auto',
    effectiveEngine: null,
    engineFallbackTriggered: false,
    engineCapabilities: { ...FULL_ENGINE_CAPABILITIES },
    targetBufferWidth: null,
    targetBufferHeight: null,
    actualBufferWidth: null,
    actualBufferHeight: null,
    effectiveFpsCap: null,
    measuredFps: null,
    p95FrameMs: null,
    longFrameCountOver100ms: 0,
    restrictionReasons: [],
    dynamicScaleActive: false
  }
}

export function normalizeGraphicsPreferences(
  raw: unknown,
  legacyQualityPreset?: unknown,
  resolvedAutoPreset: BaseGraphicsPreset = 'standard'
): GraphicsPreferences {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    if (legacyQualityPreset === 'low' || legacyQualityPreset === 'standard' || legacyQualityPreset === 'high') {
      const defaults = presetEffectDefaults(legacyQualityPreset)
      return {
        preset: legacyQualityPreset,
        basePreset: legacyQualityPreset,
        targetFps: 'auto',
        resolutionPreset: 'auto',
        dynamicResolution: true,
        sceneDetail: 'follow_preset',
        ...defaults,
        showFps: false,
        renderEngine: 'auto'
      }
    }
    return defaultGraphicsPreferences(resolvedAutoPreset)
  }

  const record = raw as Record<string, unknown>
  const validLegacy: BaseGraphicsPreset | null =
    legacyQualityPreset === 'low' || legacyQualityPreset === 'standard' || legacyQualityPreset === 'high'
      ? legacyQualityPreset
      : null
  const preset =
    record.preset !== undefined
      ? normalizeGraphicsPreset(record.preset, validLegacy ?? 'auto')
      : (validLegacy ?? 'auto')
  const inferredBase =
    preset === 'low' || preset === 'standard' || preset === 'high'
      ? preset
      : (validLegacy ?? resolvedAutoPreset)
  const basePreset = normalizeBaseGraphicsPreset(record.basePreset, inferredBase)
  const effectDefaults = presetEffectDefaults(preset === 'auto' ? resolvedAutoPreset : basePreset)

  return {
    preset,
    basePreset,
    targetFps: normalizeTargetFps(record.targetFps),
    resolutionPreset: normalizeResolutionPreset(record.resolutionPreset),
    dynamicResolution: typeof record.dynamicResolution === 'boolean' ? record.dynamicResolution : true,
    sceneDetail: normalizeSceneDetail(record.sceneDetail),
    shadows: typeof record.shadows === 'boolean' ? record.shadows : effectDefaults.shadows,
    windParticles: typeof record.windParticles === 'boolean' ? record.windParticles : effectDefaults.windParticles,
    waterReflections:
      typeof record.waterReflections === 'boolean' ? record.waterReflections : effectDefaults.waterReflections,
    msaa: typeof record.msaa === 'boolean' ? record.msaa : effectDefaults.msaa,
    showFps: typeof record.showFps === 'boolean' ? record.showFps : false,
    renderEngine: normalizeRenderEngine(record.renderEngine)
  }
}

export function normalizeGraphicsRuntimeSnapshot(
  raw: unknown,
  resolvedAutoPreset: BaseGraphicsPreset = 'standard'
): GraphicsRuntimeSnapshot {
  const base = defaultGraphicsRuntimeSnapshot(resolvedAutoPreset)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base
  const rec = raw as Record<string, unknown>
  const capsRaw = rec.engineCapabilities && typeof rec.engineCapabilities === 'object'
    ? (rec.engineCapabilities as Record<string, unknown>)
    : null
  const finiteInt = (v: unknown): number | null =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : null
  const finiteNum = (v: unknown): number | null =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v * 10) / 10 : null

  const snapshotType: GraphicsSnapshotType =
    rec.snapshotType === 'live' || rec.snapshotType === 'last_trial' || rec.snapshotType === 'none'
      ? rec.snapshotType
      : base.snapshotType

  return {
    sessionActive: Boolean(rec.sessionActive),
    snapshotType,
    sampledAt: typeof rec.sampledAt === 'string' && rec.sampledAt.trim() ? rec.sampledAt : null,
    resolvedAutoPreset: normalizeBaseGraphicsPreset(rec.resolvedAutoPreset, resolvedAutoPreset),
    requestedEngine: normalizeRenderEngine(rec.requestedEngine),
    effectiveEngine:
      typeof rec.effectiveEngine === 'string' && rec.effectiveEngine.trim()
        ? rec.effectiveEngine.trim()
        : null,
    engineFallbackTriggered: Boolean(rec.engineFallbackTriggered),
    engineCapabilities: capsRaw
      ? {
          shadowsSupported: typeof capsRaw.shadowsSupported === 'boolean' ? capsRaw.shadowsSupported : true,
          windParticlesSupported:
            typeof capsRaw.windParticlesSupported === 'boolean' ? capsRaw.windParticlesSupported : true,
          waterReflectionsSupported:
            typeof capsRaw.waterReflectionsSupported === 'boolean' ? capsRaw.waterReflectionsSupported : true,
          msaaSupported: typeof capsRaw.msaaSupported === 'boolean' ? capsRaw.msaaSupported : true
        }
      : { ...FULL_ENGINE_CAPABILITIES },
    targetBufferWidth: finiteInt(rec.targetBufferWidth),
    targetBufferHeight: finiteInt(rec.targetBufferHeight),
    actualBufferWidth: finiteInt(rec.actualBufferWidth),
    actualBufferHeight: finiteInt(rec.actualBufferHeight),
    effectiveFpsCap: finiteInt(rec.effectiveFpsCap),
    measuredFps: finiteNum(rec.measuredFps),
    p95FrameMs: finiteInt(rec.p95FrameMs),
    longFrameCountOver100ms: finiteInt(rec.longFrameCountOver100ms) ?? 0,
    restrictionReasons: Array.isArray(rec.restrictionReasons)
      ? rec.restrictionReasons.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
      : [],
    dynamicScaleActive: Boolean(rec.dynamicScaleActive)
  }
}

export function resolveActiveBasePreset(
  graphics: GraphicsPreferences,
  resolvedAutoPreset: BaseGraphicsPreset
): BaseGraphicsPreset {
  if (graphics.preset === 'auto') return resolvedAutoPreset
  if (graphics.preset === 'custom') return graphics.basePreset
  return graphics.preset
}

export function applyPresetSelection(
  current: GraphicsPreferences,
  nextPreset: Exclude<GraphicsPreset, 'custom'>,
  resolvedAutoPreset: BaseGraphicsPreset
): GraphicsPreferences {
  const nextBase: BaseGraphicsPreset = nextPreset === 'auto' ? resolvedAutoPreset : nextPreset
  const effects = presetEffectDefaults(nextBase)
  return {
    ...current,
    preset: nextPreset,
    basePreset: nextBase,
    sceneDetail: 'follow_preset',
    ...effects
  }
}

export function applySceneDetailChange(
  current: GraphicsPreferences,
  nextDetail: SceneDetailPreference,
  resolvedAutoPreset: BaseGraphicsPreset
): GraphicsPreferences {
  if (nextDetail === 'follow_preset') {
    return {
      ...current,
      sceneDetail: 'follow_preset'
    }
  }
  const lockedBase = resolveActiveBasePreset(current, resolvedAutoPreset)
  return {
    ...current,
    preset: 'custom',
    basePreset: lockedBase,
    sceneDetail: nextDetail
  }
}

export function applyEffectToggle(
  current: GraphicsPreferences,
  effectKey: keyof GraphicsEffects,
  enabled: boolean,
  resolvedAutoPreset: BaseGraphicsPreset
): GraphicsPreferences {
  const lockedBase = resolveActiveBasePreset(current, resolvedAutoPreset)
  return {
    ...current,
    preset: 'custom',
    basePreset: lockedBase,
    [effectKey]: enabled
  }
}

export function resetPresetGroupToAuto(
  current: GraphicsPreferences,
  resolvedAutoPreset: BaseGraphicsPreset
): GraphicsPreferences {
  return applyPresetSelection(current, 'auto', resolvedAutoPreset)
}

export function resetEffectsToBasePreset(
  current: GraphicsPreferences,
  resolvedAutoPreset: BaseGraphicsPreset
): GraphicsPreferences {
  const base = resolveActiveBasePreset(current, resolvedAutoPreset)
  return {
    ...current,
    ...presetEffectDefaults(base)
  }
}

export function resetAllGraphicsToAuto(resolvedAutoPreset: BaseGraphicsPreset = 'standard'): GraphicsPreferences {
  return defaultGraphicsPreferences(resolvedAutoPreset)
}

export function inferNextRideEngineCapabilities(
  requestedEngine: RenderEnginePreference
): EngineCapabilities {
  const normalizedRequested = normalizeRenderEngine(requestedEngine)
  if (normalizedRequested === 'webgpu_compat') {
    return { ...COMPAT_ENGINE_CAPABILITIES }
  }
  return { ...FULL_ENGINE_CAPABILITIES }
}

export function inferEngineCapabilities(
  requestedEngine: RenderEnginePreference,
  effectiveEngine: EffectiveRenderEngine | null,
  reported?: Partial<EngineCapabilities> | null,
  sessionActive = true
): EngineCapabilities {
  const normalizedRequested = normalizeRenderEngine(requestedEngine)
  // P1-01: When idle (no active ride session), settings C1 interlock depends ONLY on the user's
  // requested next-ride engine, never locked or unlocked by a historical last_trial snapshot!
  if (!sessionActive) {
    return inferNextRideEngineCapabilities(normalizedRequested)
  }
  if (normalizedRequested === 'webgpu_compat' || effectiveEngine === 'webgpu_compat') {
    return { ...COMPAT_ENGINE_CAPABILITIES }
  }
  // C1: Active WebGL2 fallback (including webgl2-low) reports actual instance capabilities
  // while keeping effectiveEngine = 'webgl2' (GL2 tag, never mislabeled as WGPU-C).
  return {
    shadowsSupported: reported?.shadowsSupported ?? true,
    windParticlesSupported: reported?.windParticlesSupported ?? true,
    waterReflectionsSupported: reported?.waterReflectionsSupported ?? true,
    msaaSupported: reported?.msaaSupported ?? true
  }
}

export type EffectBlockReason = 'compat_or_engine' | 'preset_low' | null

export type EffectInterlockState = {
  capabilities: EngineCapabilities
  compatRestricted: boolean
  shadowsBlocked: boolean
  windParticlesBlocked: boolean
  waterReflectionsBlocked: boolean
  msaaBlocked: boolean
  msaaBlockReason: EffectBlockReason
  effectiveEffects: GraphicsEffects
}

export function resolveEffectInterlock(
  graphics: GraphicsPreferences,
  runtime: Pick<GraphicsRuntimeSnapshot, 'resolvedAutoPreset' | 'effectiveEngine' | 'engineCapabilities'> & {
    sessionActive?: boolean
    snapshotType?: GraphicsSnapshotType
  }
): EffectInterlockState {
  const isLiveSession = runtime.sessionActive === true && runtime.snapshotType !== 'last_trial'
  const capabilities = isLiveSession
    ? inferEngineCapabilities(
        graphics.renderEngine,
        runtime.effectiveEngine,
        runtime.engineCapabilities,
        true
      )
    : inferNextRideEngineCapabilities(graphics.renderEngine)
  const presetLowMsaaBlock =
    graphics.preset === 'low' || (graphics.preset === 'auto' && runtime.resolvedAutoPreset === 'low')

  const shadowsBlocked = !capabilities.shadowsSupported
  const windParticlesBlocked = !capabilities.windParticlesSupported
  const waterReflectionsBlocked = !capabilities.waterReflectionsSupported
  const msaaBlockedByEngine = !capabilities.msaaSupported
  const msaaBlocked = msaaBlockedByEngine || presetLowMsaaBlock
  const msaaBlockReason: EffectBlockReason = msaaBlockedByEngine
    ? 'compat_or_engine'
    : presetLowMsaaBlock
      ? 'preset_low'
      : null

  const compatRestricted = shadowsBlocked || waterReflectionsBlocked || msaaBlockedByEngine

  return {
    capabilities,
    compatRestricted,
    shadowsBlocked,
    windParticlesBlocked,
    waterReflectionsBlocked,
    msaaBlocked,
    msaaBlockReason,
    effectiveEffects: {
      shadows: graphics.shadows && !shadowsBlocked,
      windParticles: graphics.windParticles && !windParticlesBlocked,
      waterReflections: graphics.waterReflections && !waterReflectionsBlocked,
      msaa: graphics.msaa && !msaaBlocked
    }
  }
}

export type ResolutionEstimate = {
  preset: ResolutionPreset
  width: number
  height: number
  maxPixels: number
  dprCap: number
  cappedByBudget: boolean
  disabled: boolean
  duplicateOf: Exclude<ResolutionPreset, 'auto'> | null
}

export function computeSingleBufferSize(params: {
  viewportWidth: number
  viewportHeight: number
  devicePixelRatio: number
  dprCap: number
  maxPixels: number
}): { width: number; height: number; effectiveDpr: number; cappedByBudget: boolean } {
  const cssW = Math.max(1, Math.round(params.viewportWidth))
  const cssH = Math.max(1, Math.round(params.viewportHeight))
  const nativeDpr = Math.max(0.5, Number.isFinite(params.devicePixelRatio) ? params.devicePixelRatio : 1)
  const area = cssW * cssH
  const dprFromBudget = Math.sqrt(Math.max(1, params.maxPixels) / area)
  const rawCapped = Math.min(nativeDpr, params.dprCap)
  const effectiveDpr = Math.max(0.1, Math.min(rawCapped, dprFromBudget))
  let width = Math.max(1, Math.round(cssW * effectiveDpr))
  let height = Math.max(1, Math.round(cssH * effectiveDpr))
  if (width * height > params.maxPixels) {
    const shrink = Math.sqrt(params.maxPixels / (width * height))
    width = Math.max(1, Math.floor(width * shrink))
    height = Math.max(1, Math.floor(height * shrink))
  }
  const nativePixels = Math.round(cssW * nativeDpr) * Math.round(cssH * nativeDpr)
  const cappedByBudget = width * height < nativePixels && dprFromBudget < rawCapped - 0.005
  return { width, height, effectiveDpr, cappedByBudget }
}

export function computeResolutionTierEstimates(params: {
  viewportWidth: number
  viewportHeight: number
  devicePixelRatio: number
  platform: 'desktop' | 'mobile'
  deviceMaxPixels?: number
  activeBasePreset: BaseGraphicsPreset
}): Record<ResolutionPreset, ResolutionEstimate> {
  const budgets = params.platform === 'mobile' ? MOBILE_PIXEL_BUDGETS : DESKTOP_PIXEL_BUDGETS
  const dprCaps = params.platform === 'mobile' ? MOBILE_DPR_CAPS : DESKTOP_DPR_CAPS
  const ceiling = params.deviceMaxPixels ?? (params.platform === 'mobile' ? MOBILE_PIXEL_BUDGETS.crisp : DESKTOP_PIXEL_BUDGETS.crisp)

  const calc = (tier: Exclude<ResolutionPreset, 'auto'>) => {
    const tierMaxPixels = Math.min(budgets[tier], ceiling)
    const size = computeSingleBufferSize({
      viewportWidth: params.viewportWidth,
      viewportHeight: params.viewportHeight,
      devicePixelRatio: params.devicePixelRatio,
      dprCap: dprCaps[tier],
      maxPixels: tierMaxPixels
    })
    return {
      preset: tier as ResolutionPreset,
      width: size.width,
      height: size.height,
      maxPixels: tierMaxPixels,
      dprCap: dprCaps[tier],
      cappedByBudget: size.cappedByBudget || budgets[tier] > ceiling,
      disabled: false,
      duplicateOf: null as Exclude<ResolutionPreset, 'auto'> | null
    }
  }

  const powerSaver = calc('power_saver')
  const balanced = calc('balanced')
  const crisp = calc('crisp')

  if (balanced.width === powerSaver.width && balanced.height === powerSaver.height) {
    balanced.disabled = true
    balanced.duplicateOf = 'power_saver'
  }
  if (crisp.width === balanced.width && crisp.height === balanced.height) {
    crisp.disabled = true
    crisp.duplicateOf = balanced.duplicateOf ?? 'balanced'
  }

  const recommendedTier = presetRecommendedResolution(params.activeBasePreset)
  const rec = recommendedTier === 'power_saver' ? powerSaver : recommendedTier === 'crisp' ? crisp : balanced
  const autoEstimate: ResolutionEstimate = {
    preset: 'auto',
    width: rec.width,
    height: rec.height,
    maxPixels: rec.maxPixels,
    dprCap: rec.dprCap,
    cappedByBudget: rec.cappedByBudget,
    disabled: false,
    duplicateOf: null
  }

  return {
    auto: autoEstimate,
    power_saver: powerSaver,
    balanced,
    crisp
  }
}

export type ResolvedRideGraphicsPlan = {
  basePreset: BaseGraphicsPreset
  effectiveSceneDetail: EffectiveSceneDetail
  effectiveQuality: BaseGraphicsPreset
  requestedEngine: KnownRenderEngine
  effectiveFpsCap: number
  targetBufferWidth: number
  targetBufferHeight: number
  maxPixels: number
  dprCap: number
  dynamicResolution: boolean
  effectiveEffects: GraphicsEffects
  shadowMapSize: number
  restrictionReasons: RestrictionReason[]
}

export function resolveEffectiveGraphicsForRide(params: {
  graphics: GraphicsPreferences
  runtime: Pick<GraphicsRuntimeSnapshot, 'resolvedAutoPreset' | 'effectiveEngine' | 'engineCapabilities'> & {
    sessionActive?: boolean
    snapshotType?: GraphicsSnapshotType
  }
  viewportWidth: number
  viewportHeight: number
  devicePixelRatio: number
  platform: 'desktop' | 'mobile'
  deviceMaxPixels?: number
  hostMaxRefreshHz?: number
  thermalFpsCap?: number | null
  memoryPressureActive?: boolean
}): ResolvedRideGraphicsPlan {
  const { graphics, runtime } = params
  const basePreset = resolveActiveBasePreset(graphics, runtime.resolvedAutoPreset)
  const effectiveSceneDetail: EffectiveSceneDetail =
    graphics.sceneDetail === 'follow_preset' ? presetDefaultSceneDetail(basePreset) : graphics.sceneDetail
  const effectiveQuality: BaseGraphicsPreset =
    effectiveSceneDetail === 'low' ? 'low' : effectiveSceneDetail === 'high' ? 'high' : 'standard'

  const interlock = resolveEffectInterlock(graphics, runtime)
  const requestedEngine = normalizeRenderEngine(graphics.renderEngine)
  const restrictionReasons: RestrictionReason[] = []

  if (interlock.compatRestricted) {
    restrictionReasons.push('COMPAT_FEATURE_CAP')
  }

  const memoryCap = params.memoryPressureActive ? MOBILE_PIXEL_BUDGETS.power_saver : undefined
  const effectiveDeviceMaxPixels = Math.min(
    params.deviceMaxPixels ?? (params.platform === 'mobile' ? MOBILE_PIXEL_BUDGETS.crisp : DESKTOP_PIXEL_BUDGETS.crisp),
    memoryCap ?? Infinity,
    requestedEngine === 'webgpu_compat' ? MOBILE_PIXEL_BUDGETS.power_saver : Infinity
  )

  if (params.memoryPressureActive) {
    restrictionReasons.push('MEMORY_PRESSURE')
  }

  const estimates = computeResolutionTierEstimates({
    viewportWidth: params.viewportWidth,
    viewportHeight: params.viewportHeight,
    devicePixelRatio: params.devicePixelRatio,
    platform: params.platform,
    deviceMaxPixels: effectiveDeviceMaxPixels,
    activeBasePreset: basePreset
  })

  const chosenEstimate = estimates[graphics.resolutionPreset] ?? estimates.auto
  if (chosenEstimate.cappedByBudget) {
    restrictionReasons.push('PIXEL_BUDGET_CAP')
  }

  // FPS resolution: Layer 1 (user intent) -> Layer 2 (host refresh) -> Layer 3 (thermal)
  const requestedFps = graphics.targetFps === 'auto' ? 60 : Math.min(60, graphics.targetFps)
  const hostCap =
    params.hostMaxRefreshHz && Number.isFinite(params.hostMaxRefreshHz) && params.hostMaxRefreshHz >= 15
      ? Math.round(params.hostMaxRefreshHz)
      : 60
  let effectiveFpsCap = Math.min(requestedFps, hostCap)
  if (hostCap < requestedFps) {
    restrictionReasons.push('HOST_REFRESH_CAP')
  }
  if (params.thermalFpsCap && Number.isFinite(params.thermalFpsCap) && params.thermalFpsCap < effectiveFpsCap) {
    effectiveFpsCap = Math.max(15, Math.round(params.thermalFpsCap))
    restrictionReasons.push('THERMAL_THROTTLE')
  }

  let shadowMapSize = 0
  if (interlock.effectiveEffects.shadows) {
    if (effectiveQuality === 'high') shadowMapSize = params.platform === 'mobile' ? 1536 : 2048
    else if (effectiveQuality === 'standard') shadowMapSize = 1024
    else shadowMapSize = 512
  }

  return {
    basePreset,
    effectiveSceneDetail,
    effectiveQuality,
    requestedEngine,
    effectiveFpsCap,
    targetBufferWidth: chosenEstimate.width,
    targetBufferHeight: chosenEstimate.height,
    maxPixels: chosenEstimate.maxPixels,
    dprCap: chosenEstimate.dprCap,
    dynamicResolution: graphics.dynamicResolution,
    effectiveEffects: interlock.effectiveEffects,
    shadowMapSize,
    restrictionReasons: Array.from(new Set(restrictionReasons))
  }
}

export function formatEngineHudTag(effectiveEngine: EffectiveRenderEngine | null | undefined): string {
  if (!effectiveEngine) return '--'
  const lower = effectiveEngine.trim().toLowerCase()
  if (lower === 'webgpu') return 'WGPU'
  if (lower === 'webgpu_compat' || lower === 'webgpu-compat' || lower === 'webgpu compatibility') return 'WGPU-C'
  if (lower === 'webgl2' || lower.startsWith('webgl')) return 'GL2'
  const cleaned = effectiveEngine.replace(/[^A-Za-z0-9-]/g, '').toUpperCase()
  return cleaned.length >= 2 && cleaned.length <= 6 ? cleaned : '--'
}

export function formatEngineLabelZh(
  effectiveEngine: EffectiveRenderEngine | null | undefined,
  fallbackTriggered = false
): string {
  if (!effectiveEngine) return '首次进入骑行后自动检测'
  const lower = effectiveEngine.trim().toLowerCase()
  if (lower === 'webgpu') return 'WebGPU'
  if (lower === 'webgpu_compat' || lower === 'webgpu-compat') {
    return fallbackTriggered ? 'WebGPU 兼容（已自动回退）' : 'WebGPU 兼容'
  }
  if (lower === 'webgl2') {
    return fallbackTriggered ? 'WebGL2（已自动回退）' : 'WebGL2'
  }
  return effectiveEngine
}

export function formatRestrictionReasonZh(code: RestrictionReason): string {
  switch (code) {
    case 'NO_HW_ADAPTER':
      return '无硬件 WebGPU 适配器，已自动回退 WebGL2'
    case 'ADAPTER_FALLBACK':
      return '图形驱动兼容受限，已自动回退保底引擎'
    case 'THERMAL_THROTTLE':
      return '设备温控保护生效，已自动限制帧率或画布'
    case 'MEMORY_PRESSURE':
      return '内存安全保护生效，已限制绘制像素上限'
    case 'PIXEL_BUDGET_CAP':
      return '受本机像素安全上限约束'
    case 'DYNAMIC_RES_DOWNSCALE':
      return '动态分辨率稳帧生效，已临时微调 3D 画布'
    case 'HOST_REFRESH_CAP':
      return '受当前屏幕/窗口可用刷新率上限约束'
    case 'COMPAT_FEATURE_CAP':
      return '兼容模式限制，已暂停阴影、水面反射与抗锯齿'
    default:
      return '受设备安全策略限制'
  }
}

export function presetLabelZh(preset: GraphicsPreset): string {
  switch (preset) {
    case 'auto':
      return '自动'
    case 'low':
      return '流畅'
    case 'standard':
      return '标准'
    case 'high':
      return '高画质'
    case 'custom':
      return '自定义'
  }
}

export function resolutionPresetLabelZh(preset: ResolutionPreset): string {
  switch (preset) {
    case 'auto':
      return '自动'
    case 'power_saver':
      return '省电'
    case 'balanced':
      return '均衡'
    case 'crisp':
      return '清晰'
  }
}

export function sanitizeGpuTier(params: {
  vendor?: string | null
  architecture?: string | null
  renderer?: string | null
  compatibilityMode?: boolean
}): string {
  const combined = `${params.vendor ?? ''} ${params.architecture ?? ''} ${params.renderer ?? ''}`.toLowerCase()
  const suffix = params.compatibilityMode ? '-compat' : ''
  if (/swiftshader|llvmpipe|software|warp|basic render/.test(combined)) return 'software-fallback'
  if (/apple/.test(combined)) {
    if (/\bm[1-9]\b|metal.*m[1-9]/.test(combined)) return `apple-m-series${suffix}`
    if (/\ba1[0-9]\b/.test(combined)) return `apple-a-series${suffix}`
    return `apple-gpu${suffix}`
  }
  if (/adreno|qualcomm/.test(combined)) return `qualcomm-adreno${suffix}`
  if (/mali|immortalis|arm/.test(combined)) return `arm-mali${suffix}`
  if (/powervr|imagination/.test(combined)) return `img-powervr${suffix}`
  if (/nvidia|geforce|rtx|gtx|quadro/.test(combined)) return `nvidia-desktop${suffix}`
  if (/amd|radeon|rx\s?\d/.test(combined)) return `amd-desktop${suffix}`
  if (/intel|iris|uhd|arc/.test(combined)) return `intel-igpu${suffix}`
  return `unknown${suffix}`
}

export function resolveFpsPillTone(measuredFps: number | null, effectiveFpsCap: number | null): 'steady' | 'warn' | 'low' {
  if (measuredFps === null || !Number.isFinite(measuredFps)) return 'steady'
  const cap = effectiveFpsCap && effectiveFpsCap > 0 ? effectiveFpsCap : 60
  if (cap <= 35) {
    if (measuredFps >= 28) return 'steady'
    if (measuredFps >= 22) return 'warn'
    return 'low'
  }
  if (measuredFps >= 50) return 'steady'
  if (measuredFps >= 30) return 'warn'
  return 'low'
}

export function toLegacyQualityPreset(
  graphics: GraphicsPreferences,
  resolvedAutoPreset: BaseGraphicsPreset
): BaseGraphicsPreset {
  return resolveActiveBasePreset(graphics, resolvedAutoPreset)
}

const ALLOWED_RESTRICTION_REASONS = new Set<string>([
  'NO_HW_ADAPTER',
  'ADAPTER_FALLBACK',
  'THERMAL_THROTTLE',
  'MEMORY_PRESSURE',
  'PIXEL_BUDGET_CAP',
  'DYNAMIC_RES_DOWNSCALE',
  'HOST_REFRESH_CAP',
  'COMPAT_FEATURE_CAP'
])

const ALLOWED_GPU_TIER_PATTERN =
  /^(?:apple-m-series|apple-a-series|apple-gpu|qualcomm-adreno|arm-mali|img-powervr|nvidia-desktop|amd-desktop|intel-igpu|software-fallback|unknown)(?:-compat)?$/

const SAFE_WORLD_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,95}$/i
const SAFE_VERSION_PATTERN = /^[A-Za-z0-9._-]{1,32}$/
const SAFE_CODE_PATTERN = /^[A-Z0-9_]{2,48}$/
const SAFE_ISO_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/
const ALLOWED_PLATFORMS = new Set(['macos', 'windows', 'ipados', 'android'])
const ALLOWED_ACTUAL_ENGINES = new Set(['webgpu', 'webgpu_compat', 'webgl2'])

function clampFinite(value: unknown, min: number, max: number, fallback: number, decimals = 2): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  const clamped = Math.min(max, Math.max(min, value))
  const scale = 10 ** decimals
  return Math.round(clamped * scale) / scale
}

function clampNullableFinite(value: unknown, min: number, max: number, decimals = 2): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  const clamped = Math.min(max, Math.max(min, value))
  const scale = 10 ** decimals
  return Math.round(clamped * scale) / scale
}

/**
 * P1-10: Strict whitelist reconstructor for `ride_render_summary`.
 * Drops all unknown keys, rejects file paths / arbitrary strings in worldId/gpuTier/fallbackReason,
 * validates restrictionReasons against the 8-member enum, and clamps every numeric field.
 */
export function sanitizeRideRenderSummary(raw: unknown): RideRenderSummary | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>

  const worldIdRaw = typeof rec.worldId === 'string' ? rec.worldId.trim() : ''
  const worldId =
    SAFE_WORLD_ID_PATTERN.test(worldIdRaw) && !/[\\/]/.test(worldIdRaw) && !worldIdRaw.includes('..')
      ? worldIdRaw
      : 'unknown-world'

  const gpuTierRaw = typeof rec.gpuTier === 'string' ? rec.gpuTier.trim().toLowerCase() : ''
  const gpuTier = ALLOWED_GPU_TIER_PATTERN.test(gpuTierRaw)
    ? gpuTierRaw
    : sanitizeGpuTier({ renderer: gpuTierRaw })

  const actualEngineRaw = typeof rec.actualEngine === 'string' ? rec.actualEngine.trim().toLowerCase() : ''
  const actualEngine: EffectiveRenderEngine = ALLOWED_ACTUAL_ENGINES.has(actualEngineRaw)
    ? (actualEngineRaw as EffectiveRenderEngine)
    : 'webgl2'

  const fallbackRaw = typeof rec.fallbackReason === 'string' ? rec.fallbackReason.trim().toUpperCase() : ''
  const fallbackReason = SAFE_CODE_PATTERN.test(fallbackRaw) ? fallbackRaw : null

  const platformRaw = typeof rec.platform === 'string' ? rec.platform.trim().toLowerCase() : ''
  const platform = ALLOWED_PLATFORMS.has(platformRaw)
    ? (platformRaw as RideRenderSummary['platform'])
    : 'macos'

  const appVersionRaw = typeof rec.appVersion === 'string' ? rec.appVersion.trim() : ''
  const appVersion = SAFE_VERSION_PATTERN.test(appVersionRaw) ? appVersionRaw : 'unknown'

  const buildRaw = typeof rec.buildNumber === 'string' ? rec.buildNumber.trim() : ''
  const buildNumber = SAFE_VERSION_PATTERN.test(buildRaw) ? buildRaw : '0'

  const recordedAtRaw = typeof rec.recordedAtIso === 'string' ? rec.recordedAtIso.trim() : ''
  const recordedAtIso = SAFE_ISO_PATTERN.test(recordedAtRaw) ? recordedAtRaw : new Date().toISOString()

  const effectsRaw = rec.effects && typeof rec.effects === 'object' && !Array.isArray(rec.effects)
    ? (rec.effects as Record<string, unknown>)
    : {}

  const topLongFramesRaw = Array.isArray(rec.topLongFrames) ? rec.topLongFrames : []
  const topLongFrames: RideRenderSummary['topLongFrames'] = []
  for (const item of topLongFramesRaw) {
    if (topLongFrames.length >= 3) break
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const entry = item as Record<string, unknown>
    const dtMs = clampNullableFinite(entry.dtMs, 0, 60_000, 1)
    if (dtMs === null) continue
    topLongFrames.push({
      distM: clampFinite(entry.distM, 0, 1_000_000, 0, 1),
      dtMs,
      telemetryGapMs: clampFinite(entry.telemetryGapMs, 0, 60_000, 0, 1)
    })
  }

  const reasonsRaw = Array.isArray(rec.restrictionReasons) ? rec.restrictionReasons : []
  const restrictionReasons = Array.from(
    new Set(
      reasonsRaw
        .filter((r): r is string => typeof r === 'string')
        .map(r => r.trim().toUpperCase())
        .filter(r => ALLOWED_RESTRICTION_REASONS.has(r))
    )
  ) as RestrictionReason[]

  const detailRaw = typeof rec.sceneDetail === 'string' ? rec.sceneDetail.trim().toLowerCase() : ''
  const sceneDetail: EffectiveSceneDetail =
    detailRaw === 'low' || detailRaw === 'medium' || detailRaw === 'high' ? detailRaw : 'medium'

  const packSelectionRaw =
    typeof rec.ui_skin_id === 'string' || typeof rec.cockpit_hud_id === 'string'
      ? buildPackSelectionAnalyticsPayload({
          skinId: typeof rec.ui_skin_id === 'string' ? rec.ui_skin_id : null,
          hudId: typeof rec.cockpit_hud_id === 'string' ? rec.cockpit_hud_id : null
        })
      : null

  return {
    schemaVersion: 1,
    eventName: 'ride_render_summary',
    recordedAtIso,
    requestedEngine: normalizeRenderEngine(rec.requestedEngine),
    actualEngine,
    fallbackReason,
    qualityPreset: normalizeGraphicsPreset(rec.qualityPreset, 'standard'),
    basePreset: normalizeBaseGraphicsPreset(rec.basePreset, 'standard'),
    sceneDetail,
    resolutionPreset: normalizeResolutionPreset(rec.resolutionPreset),
    dynamicResolution: Boolean(rec.dynamicResolution),
    effects: {
      shadows: Boolean(effectsRaw.shadows),
      windParticles: Boolean(effectsRaw.windParticles),
      waterReflections: Boolean(effectsRaw.waterReflections),
      msaa: Boolean(effectsRaw.msaa)
    },
    worldId,
    platform,
    appVersion,
    buildNumber,
    gpuTier,
    totalFrames: Math.round(clampFinite(rec.totalFrames, 0, 10_000_000, 0, 0)),
    fpsP50: clampFinite(rec.fpsP50, 0, 300, 0, 1),
    fpsP10: clampFinite(rec.fpsP10, 0, 300, 0, 1),
    p95FrameMs: clampFinite(rec.p95FrameMs, 0, 60_000, 0, 1),
    below30FpsRatio: clampFinite(rec.below30FpsRatio, 0, 1, 0, 4),
    longFrameCountOver100ms: Math.round(clampFinite(rec.longFrameCountOver100ms, 0, 1_000_000, 0, 0)),
    longFrameCountOver250ms: Math.round(clampFinite(rec.longFrameCountOver250ms, 0, 1_000_000, 0, 0)),
    maxFrameMs: clampFinite(rec.maxFrameMs, 0, 60_000, 0, 1),
    worstLongFrameRouteSMeters: clampNullableFinite(rec.worstLongFrameRouteSMeters, 0, 1_000_000, 1),
    worstLongFrameMs: clampNullableFinite(rec.worstLongFrameMs, 0, 60_000, 1),
    topLongFrames,
    targetBufferWidth: Math.round(clampFinite(rec.targetBufferWidth, 0, 16_384, 0, 0)),
    targetBufferHeight: Math.round(clampFinite(rec.targetBufferHeight, 0, 16_384, 0, 0)),
    actualBufferWidth: Math.round(clampFinite(rec.actualBufferWidth, 0, 16_384, 0, 0)),
    actualBufferHeight: Math.round(clampFinite(rec.actualBufferHeight, 0, 16_384, 0, 0)),
    effectiveFpsCap: Math.round(clampFinite(rec.effectiveFpsCap, 15, 240, 60, 0)),
    dynamicScaleActive: Boolean(rec.dynamicScaleActive),
    restrictionReasons,
    ...(packSelectionRaw ? packSelectionRaw : {})
  }
}
