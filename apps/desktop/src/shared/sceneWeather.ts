/**
 * Scene weather registry for public CycleStop CycleKit builds.
 * Demo scenes are single-weather by default; community scene packs can register
 * additional weather specs through the open-packs host.
 */
export type LaoshanWeatherId = 'sunny' | 'shower'
export type LongjingWeatherId = 'clear' | 'after'
export type SceneWeatherId = LaoshanWeatherId | LongjingWeatherId

export type SceneWeatherOption<T extends SceneWeatherId = SceneWeatherId> = Readonly<{
  id: T
  label: string
}>

export type WorldWeatherSpec = Readonly<{
  worldId: string
  wireKey: 'laoshanSummer' | 'longjingSpring'
  defaultId: SceneWeatherId
  options: readonly SceneWeatherOption[]
}>

export type SceneWeatherWireParams = Readonly<{
  laoshanSummer?: LaoshanWeatherId
  longjingSpring?: LongjingWeatherId
}>

export const WORLD_WEATHER_SPECS: Readonly<Record<string, WorldWeatherSpec>> = Object.freeze({})

export function resolveWeatherWorldKey(_worldOrSegmentId?: string | null): string | null {
  return null
}

export function getWorldWeatherSpec(_worldOrSegmentId?: string | null): WorldWeatherSpec | null {
  return null
}

export function getDefaultWeatherForWorld(_worldOrSegmentId?: string | null): SceneWeatherId | null {
  return null
}

export function resolveSceneWeatherWireParams(
  _worldOrSegmentId?: string | null,
  _selectedWeather?: SceneWeatherId | string | null
): SceneWeatherWireParams {
  return {}
}

export const coastalWorld: string = 'csp-synth-alpine-hairpins'
export const defaultWorld: string = 'csp-synth-short-climb'
export const CONTINUOUS_LOOP_WORLD_IDS: ReadonlySet<string> = new Set()
export const PORTAL_LOOP_BY_WORLD_ID: ReadonlyMap<string, import('./workoutSceneryProjection').WorkoutPortalLoopSpec> = new Map()
export function validateProfile(_world: import('./worldContracts').CanonicalWorldDefinition): void {}
