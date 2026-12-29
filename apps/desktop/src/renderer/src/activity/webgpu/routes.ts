import openPacksIndex from 'virtual:cyclestop-open-packs'
import type { SceneRoute } from '../routeModel'
import { resolveWorldSceneProfile } from '../worldSceneRegistry'

const demoSceneIds = new Set<string>(
  openPacksIndex.packs
    .filter(pack => pack.manifest?.type === 'scene')
    .flatMap(pack => {
      const ids: string[] = [pack.manifest.id]
      if (pack.segmentId) ids.push(pack.segmentId)
      const worldId = (pack.entry?.world as { id?: string } | undefined)?.id
      if (worldId) ids.push(worldId)
      return ids
    })
)

/** Demo-mode WebGPU route eligibility: only closed loop or scene packs present in open-packs index. */
export function supportsGpuRide(route: SceneRoute): boolean {
  if (route.closedLoop) return route.routeId === 'alpine-lakeside'
  if (demoSceneIds.has(route.routeId)) return true
  if (route.world && demoSceneIds.has(route.world.route.routeId)) return true
  const profile = resolveWorldSceneProfile(route)
  return profile.rideRenderer === 'world-webgpu' && demoSceneIds.has(profile.id)
}
