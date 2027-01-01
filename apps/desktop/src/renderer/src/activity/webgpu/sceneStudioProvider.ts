import type { Vector3 } from 'three'
import type { SurfaceQuality } from '../sceneSurfaces'
import type { WorldSceneProfile } from '../worldSceneRegistry'
import type { StudioModule } from './sceneStudio'

type Region = WorldSceneProfile['scenery']

/**
 * Public-first studio provider hook.
 * Community builds return `undefined` (zero private world studios or assets).
 * Official builds override this module via `overlay/graphics/entries.json`.
 */
export function winterSun(_region: Region, _season?: 'spring' | 'winter'): Vector3 | undefined {
  return undefined
}

export function studioLoader(
  _region: Region,
  _quality: SurfaceQuality,
  _restricted: boolean,
  _enabled: boolean,
  _summer: boolean
): (() => Promise<StudioModule>) | undefined {
  return undefined
}
