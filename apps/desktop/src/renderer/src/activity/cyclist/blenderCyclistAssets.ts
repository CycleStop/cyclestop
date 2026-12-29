import type * as T from 'three'
import type { RiderBodyProfileId, RiderHairStyle } from './cyclistBodyMesh'

export const BLENDER_CHARACTER_ASSET_URLS = {
  maleBody: '',
  femaleBody: '',
  gearPack: ''
} as const

export type BlenderGearGeometries = {
  readonly helmetShell: T.BufferGeometry
  readonly helmetHardware: T.BufferGeometry
  readonly sunglassLens: T.BufferGeometry
  readonly hairByStyle: Readonly<Record<RiderHairStyle, T.BufferGeometry>>
  readonly shoeUpperL: T.BufferGeometry
  readonly shoeUpperR: T.BufferGeometry
  readonly shoeDetailL: T.BufferGeometry
  readonly shoeDetailR: T.BufferGeometry
  readonly gloveL: T.BufferGeometry
  readonly gloveR: T.BufferGeometry
}

export type RiderBodyGender = 'male' | 'female'

export function bodyGenderForProfile(profileId: RiderBodyProfileId): RiderBodyGender {
  return profileId.startsWith('f') ? 'female' : 'male'
}

export type BlenderCyclistAssetCache = {
  readonly bodyGeometries: Readonly<Partial<Record<RiderBodyProfileId, T.BufferGeometry>>>
  readonly gear: BlenderGearGeometries
  hasBodyGeometry(profileId: RiderBodyProfileId): boolean
  getBodyGeometry(profileId: RiderBodyProfileId): T.BufferGeometry
}

export function getLoadedBlenderCyclistAssets(): BlenderCyclistAssetCache | null {
  return null
}

export function resetBlenderCyclistAssetCacheForTesting(): void {}

/** Demo mode always uses the shared procedural rider geometry assembler (zero GLB assets). */
export function loadBlenderCyclistAssets(
  _profileId: RiderBodyProfileId = 'm2-standard'
): Promise<BlenderCyclistAssetCache | null> {
  return Promise.resolve(null)
}
