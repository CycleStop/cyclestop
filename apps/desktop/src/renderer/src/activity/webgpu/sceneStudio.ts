import type { Node } from 'three/webgpu'
import { SRGBColorSpace, TextureLoader, Vector3, type PerspectiveCamera, type Scene, type Texture } from 'three'
import type { SceneRoute } from '../routeModel'
import type { createOpenClimbTerrainModel } from '../sceneLandscape'
import type { SurfaceMaps } from '../sceneSurfaces'
import type { WorldSceneProfile } from '../worldSceneRegistry'
export { studioLoader, winterSun } from './sceneStudioProvider'

type Region = WorldSceneProfile['scenery']
export type StudioContext = {
  scene: Scene
  camera: PerspectiveCamera
  route: SceneRoute
  region: Region
  maps: SurfaceMaps
  terrain?: ReturnType<typeof createOpenClimbTerrainModel>
  sunDirection?: Vector3
  iceReflection?: Node<'vec3'>
  wind: boolean
  reflections: boolean
  tablet: boolean
  signal: AbortSignal
  texture(url: string): Promise<Texture>
}

export type StudioEffect = {
  update?(camera: PerspectiveCamera, seconds: number, s: number): void
  dispose?(): void
}

export type StudioInstall = (context: StudioContext) => StudioEffect | void | Promise<StudioEffect | void>
export type StudioModule = { install: StudioInstall }

// Node graphs may reference textures without `material.map`; tie disposal to the mounted scene lifecycle.
export async function mountStudio(
  load: () => Promise<StudioModule>,
  context: Omit<StudioContext, 'texture'>
): Promise<StudioEffect> {
  const { signal } = context
  signal.throwIfAborted()
  const { install } = await load()
  signal.throwIfAborted()
  const loader = new TextureLoader()
  const owned = new Set<Texture>()
  let effect: StudioEffect | void
  let closed = false
  async function texture(url: string) {
    signal.throwIfAborted()
    const map = await loader.loadAsync(url)
    if (closed || signal.aborted) {
      map.dispose()
      throw new DOMException('Scene closed', 'AbortError')
    }
    map.colorSpace = SRGBColorSpace
    owned.add(map)
    return map
  }
  function dispose() {
    if (closed) return
    closed = true
    try {
      effect?.dispose?.()
    } finally {
      for (const map of owned) map.dispose()
      owned.clear()
    }
  }
  try {
    effect = await install({ ...context, texture })
    signal.throwIfAborted()
    return { update: effect?.update, dispose }
  } catch (error) {
    dispose()
    throw error
  }
}
