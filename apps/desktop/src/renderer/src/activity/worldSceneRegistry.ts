import openPacksIndex from 'virtual:cyclestop-open-packs'
import type { CanonicalSegmentDefinition } from '../../../shared/segmentContracts'
import { inferGenericSceneComplexity, type SceneComplexityTier } from '../../../shared/loadingProtocol'
import type { SceneRoute } from './routeModel'

export type WalkthroughLandmark = { s: number; label: string; turnaroundPreview?: true; portalExitPreview?: true }

export type PortalLoopSpec = {
  readonly entryArchMeters: number
  readonly warpFromMeters: number
  readonly warpToMeters: number
  readonly exitArchMeters: number
}

export type LaoshanSummerMode = 'sunny' | 'shower'

export type LaoshanSeasonProfile = {
  readonly coastRestore: boolean
  readonly defaultSummerMode: LaoshanSummerMode
  readonly supportedSummerModes: readonly LaoshanSummerMode[]
}

export type LongjingSpringMode = 'clear' | 'after'

export type LongjingSeasonProfile = {
  readonly defaultSpringMode: LongjingSpringMode
  readonly supportedSpringModes: readonly LongjingSpringMode[]
}

export type WorldSceneProfile = {
  readonly rideRenderer?: 'longjing-webgpu' | 'world-webgpu'
  readonly id: string
  readonly scenery:
    | 'default'
    | 'longjing'
    | 'dalusi'
    | 'alpe-dhuez'
    | 'sayram-lake'
    | 'sayram-loop'
    | 'wuzhishan'
    | 'miaofengshan'
    | 'jietaisi'
    | 'tianhuangping'
    | 'qiandaohu'
    | 'laoshan'
  readonly outdoorIntro?: boolean
  readonly turnaroundLoop?: boolean
  readonly continuousLoop?: boolean
  readonly portalLoop?: PortalLoopSpec
  readonly laoshanSeason?: LaoshanSeasonProfile
  readonly longjingSeason?: LongjingSeasonProfile
  readonly loadingComplexity?: SceneComplexityTier
  readonly walkthroughLandmarks?: (direction: 1 | -1) => WalkthroughLandmark[]
}

const defaultProfile: WorldSceneProfile = { id: 'default', scenery: 'default' }

function buildDemoSceneProfiles(): ReadonlyMap<string, WorldSceneProfile> {
  const map = new Map<string, WorldSceneProfile>()
  for (const pack of openPacksIndex.packs) {
    if (pack.manifest?.type !== 'scene') continue
    const segmentId = pack.segmentId
    const entryWorld = pack.entry?.world as { id?: string } | undefined
    const profileId = segmentId || entryWorld?.id || pack.manifest.id
    const profile: WorldSceneProfile = {
      id: profileId,
      scenery: 'default',
      rideRenderer: 'world-webgpu',
      outdoorIntro: false,
      turnaroundLoop: false
    }
    if (segmentId) map.set(segmentId, profile)
    if (entryWorld?.id) map.set(entryWorld.id, profile)
    map.set(pack.manifest.id, profile)
  }
  return map
}

const demoSceneProfiles = buildDemoSceneProfiles()

export function resolveWorldSceneProfile(route: SceneRoute): WorldSceneProfile {
  if (route.closedLoop) return defaultProfile
  return demoSceneProfiles.get(route.world?.route.routeId ?? route.routeId) ?? defaultProfile
}

export function resolveWorldLoadingComplexity(
  worldOrSegmentId?: string | null,
  options?: { totalTrackMeters?: number | null; hasHeavyVisuals?: boolean }
): SceneComplexityTier {
  const key = worldOrSegmentId?.trim()
  const profile = key ? demoSceneProfiles.get(key) : undefined
  if (profile?.loadingComplexity) return profile.loadingComplexity
  return inferGenericSceneComplexity({
    totalTrackMeters: options?.totalTrackMeters,
    hasHeavyVisuals: options?.hasHeavyVisuals
  })
}

export function resolveLaoshanSeasonConfig(
  _route: SceneRoute,
  _override?: { coastRestore?: boolean; summerMode?: LaoshanSummerMode | false }
): { coastRestore: boolean; summerMode: LaoshanSummerMode | undefined } {
  return { coastRestore: false, summerMode: undefined }
}

export function resolveLongjingSpringMode(
  _route: SceneRoute,
  _override?: LongjingSpringMode | false
): LongjingSpringMode | undefined {
  return undefined
}

export function hasOutdoorIntroProfile(_segmentId: string): boolean {
  return false
}

type SegmentTrack = Pick<CanonicalSegmentDefinition, 'worldBinding' | 'trackBounds'>

export function hasWorldTurnaround(_segment: SegmentTrack): boolean {
  return false
}

export function hasContinuousLoop(_segment: Pick<CanonicalSegmentDefinition, 'id' | 'worldBinding'>): boolean {
  return false
}

export function resolveRoutePortalLoop(_route: SceneRoute): PortalLoopSpec | null {
  return null
}

export function resolveSegmentPortalLoop(
  _segment: Pick<CanonicalSegmentDefinition, 'id' | 'worldBinding' | 'trackBounds'>
): PortalLoopSpec | null {
  return null
}

export function getWorldWalkthroughLandmarks(segment: CanonicalSegmentDefinition): WalkthroughLandmark[] {
  const { segmentStartMeters: start, segmentEndMeters: end, totalTrackMeters: total } = segment.trackBounds
  const landmarks: WalkthroughLandmark[] = [
    { s: -250, label: '热身段 (-250m)' },
    { s: 0, label: '引道起点 (0m)' },
    { s: start - 18, label: '起点门 START' },
    ...segment.sectors.map(sector => ({ s: sector.startMeters, label: `S${sector.index + 1} · ${sector.name}` })),
    { s: end - 20, label: '终点门 FINISH' },
    { s: total + 450, label: '赛后冷身 (+450m)' }
  ]
  return landmarks.sort((a, b) => a.s - b.s)
}
