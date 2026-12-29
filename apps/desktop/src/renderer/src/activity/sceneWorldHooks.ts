import type * as T from 'three'
import type { CameraMode } from './cameraModes'
import type { QualityPreset } from './sceneLandscape'
import type { SceneRoute } from './routeModel'

export type SummerMode = 'sunny' | 'shower'

export function prepareBay(_scene: T.Scene): void {}

export function bayNear(_mode: CameraMode, _orbit: boolean, _s: number): number {
  return 0.5
}

export function makeSummer(_mode: SummerMode, _windEnabled: boolean): ((camera: T.PerspectiveCamera) => void) | undefined {
  return undefined
}

export function sampleSummer(_summer: unknown, _s: number, _dt: number): void {}

export function summerRide(
  _scene: T.Scene,
  _route: SceneRoute,
  _quality: QualityPreset,
  _sunlight: T.DirectionalLight,
  _rider: T.Object3D,
  _summer: unknown,
  _isGpu: boolean
): ((camera: T.PerspectiveCamera) => void) | undefined {
  return undefined
}

export function lightBay(
  _scene: T.Scene,
  _renderer: unknown,
  _sunlight: T.DirectionalLight,
  _mode: string
): { dispose(): void; sun?: T.Vector3 } | null {
  return null
}

export function lightJietaisi(
  _scene: T.Scene,
  _renderer: unknown,
  _sunlight: T.DirectionalLight
): { dispose(): void; sun?: T.Vector3 } | null {
  return null
}

export function applyJietaisiShadowFade(_scene: T.Scene): void {}

export function batchRider(_root: T.Object3D): void {}

export function clipBay(_scene: T.Scene, _enabled: boolean): void {}

export function clipStrip(_mesh: T.Mesh, _stride?: number): void {}

export function lookout(_route: SceneRoute, _s: number, _desired: T.Vector3, _look: T.Vector3): boolean {
  return false
}

export async function prepareWorldOptionalAssets(_worldId: string | undefined): Promise<void> {}
