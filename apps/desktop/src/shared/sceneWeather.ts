/**
 * Scene atmosphere & weather registry for public CycleStop CycleKit builds.
 * Demo scenes are single-atmosphere by default; community scene packs or official
 * overlays register multi-atmosphere specs declaratively without hardcoding world IDs here.
 */
export type LaoshanWeatherId = 'sunny' | 'shower'
export type LongjingWeatherId = 'clear' | 'after'
export type SayramSeason = 'spring' | 'winter'
export type SceneWeatherId = LaoshanWeatherId | LongjingWeatherId
export type SceneChoiceId = SceneWeatherId | SayramSeason

export type AtmosphereKind = 'weather' | 'season' | 'time_of_day' | 'composite'

export type AtmosphereIconId =
  | 'sun'
  | 'sun_cloud_rain'
  | 'rain_shower'
  | 'sprout'
  | 'snowflake'
  | 'sunrise'
  | 'sunset'
  | 'moon_stars'
  | 'fog_mist'

export type AtmosphereAccentTone = 'amber' | 'jade' | 'sky' | 'slate'

export type AtmosphereQualityRecommendation = 'any' | 'standard_or_high' | 'high_recommended'

export interface SceneAtmospherePreset {
  readonly id: string
  readonly kind: AtmosphereKind
  readonly label: string
  readonly shortLabel: string
  readonly caption: string
  readonly iconId: AtmosphereIconId
  readonly accentTone: AtmosphereAccentTone
  readonly coverAssetKey?: string
  readonly moodVeilCss?: string
  readonly moodFilterCss?: string
  readonly highlightTag?: string
  readonly qualityRecommendation?: AtmosphereQualityRecommendation
  readonly lowQualityHint?: string
  readonly wireKey: 'longjingSpring' | 'laoshanSummer' | 'sayramSeason' | string
  readonly wireValue: string
}

export interface WorldAtmosphereSpec {
  readonly worldId: string
  readonly kind: AtmosphereKind
  readonly dimensionTitle: string
  readonly defaultId: string
  readonly l1BadgeSummary: string
  readonly highlightPresetId?: string
  readonly presets: readonly SceneAtmospherePreset[]
}

export type SceneAtmospherePreferences = Record<string, string>

export const SCENE_ATMOSPHERE_STORAGE_KEY = 'cyclestop.sceneAtmospheres.v1'

export type SceneWeatherOption<T extends SceneChoiceId = SceneWeatherId> = Readonly<{
  id: T
  label: string
}>

export type WorldWeatherSpec = Readonly<{
  worldId: string
  wireKey: 'laoshanSummer' | 'longjingSpring'
  defaultId: SceneWeatherId
  options: readonly SceneWeatherOption[]
}>

export type SceneChoiceSpec = Readonly<{
  worldId?: string
  wireKey: 'laoshanSummer' | 'longjingSpring' | 'sayramSeason'
  defaultId: SceneChoiceId
  options: readonly SceneWeatherOption<SceneChoiceId>[]
}>

export type SceneWeatherWireParams = Readonly<{
  laoshanSummer?: LaoshanWeatherId
  longjingSpring?: LongjingWeatherId
}>

export type SceneChoiceWireParams = SceneWeatherWireParams & Readonly<{
  sayramSeason?: SayramSeason
}>

export const WORLD_WEATHER_SPECS: Readonly<Record<string, WorldWeatherSpec>> = Object.freeze({})
export const WORLD_ATMOSPHERE_SPECS: Readonly<Record<string, WorldAtmosphereSpec>> = Object.freeze({})

export function resolveWeatherWorldKey(_worldOrSegmentId?: string | null): string | null {
  return null
}

export function resolveAtmosphereWorldKey(worldOrSegmentId?: string | null): string | null {
  return resolveWeatherWorldKey(worldOrSegmentId)
}

export function getWorldAtmosphereSpec(_worldOrSegmentId?: string | null): WorldAtmosphereSpec | null {
  return null
}

export function getWorldWeatherSpec(_worldOrSegmentId?: string | null): WorldWeatherSpec | null {
  return null
}

export function getDefaultWeatherForWorld(_worldOrSegmentId?: string | null): SceneWeatherId | null {
  return null
}

export function resolveWorldAtmospherePreset(
  worldOrSegmentId?: string | null,
  preferredOrOverrideId?: string | null,
  prefs?: Readonly<SceneAtmospherePreferences> | null
): SceneAtmospherePreset | null {
  const spec = getWorldAtmosphereSpec(worldOrSegmentId)
  if (!spec || spec.presets.length === 0) return null
  const override = typeof preferredOrOverrideId === 'string' ? preferredOrOverrideId.trim().toLowerCase() : null
  if (override) {
    const matched = spec.presets.find(p => p.id === override)
    if (matched) return matched
  }
  const saved = prefs?.[spec.worldId]?.trim().toLowerCase()
  if (saved) {
    const matched = spec.presets.find(p => p.id === saved)
    if (matched) return matched
  }
  return spec.presets.find(p => p.id === spec.defaultId) ?? spec.presets[0] ?? null
}

export function resolveSceneWeatherWireParams(
  _worldOrSegmentId?: string | null,
  _selectedWeather?: SceneWeatherId | string | null
): SceneWeatherWireParams {
  return {}
}

export function getSceneChoiceSpec(worldOrSegmentId?: string | null): SceneChoiceSpec | null {
  return getWorldWeatherSpec(worldOrSegmentId)
}

export function resolveSceneChoiceWireParams(
  worldOrSegmentId?: string | null,
  choice?: SceneChoiceId | string | null
): SceneChoiceWireParams {
  return resolveSceneWeatherWireParams(worldOrSegmentId, choice)
}

export function resolveAtmosphereWireParams(
  worldOrSegmentId?: string | null,
  presetId?: string | null,
  prefs?: Readonly<SceneAtmospherePreferences> | null
): SceneChoiceWireParams {
  const preset = resolveWorldAtmospherePreset(worldOrSegmentId, presetId, prefs)
  if (!preset) return {}
  return resolveSceneChoiceWireParams(worldOrSegmentId, preset.wireValue)
}

export function getAtmosphereQualityHint(
  preset: SceneAtmospherePreset | null | undefined,
  qualityPreset: 'low' | 'standard' | 'high' | null | undefined,
  isConstrainedRuntime = false
): string | null {
  if (!preset) return null
  const rec = preset.qualityRecommendation ?? 'any'
  if (rec === 'any') return null
  const isLow = qualityPreset === 'low' || isConstrainedRuntime
  if (!isLow) return null
  if (preset.lowQualityHint) return preset.lowQualityHint
  return '当前为「流畅」画质，在「设置 › 画面与渲染」调高画质可呈现更细腻的天气与光影层次'
}

export const coastalWorld: string = 'csp-synth-alpine-hairpins'
export const defaultWorld: string = 'csp-synth-short-climb'
export const CONTINUOUS_LOOP_WORLD_IDS: ReadonlySet<string> = new Set()
export const PORTAL_LOOP_BY_WORLD_ID: ReadonlyMap<string, import('./workoutSceneryProjection').WorkoutPortalLoopSpec> = new Map()
export function validateProfile(_world: import('./worldContracts').CanonicalWorldDefinition): void {}
