import type { SceneRoute } from '../routeModel'
import type { WebGpuRideOptions } from './options'

export function supportsLongjingRide(_route: SceneRoute): boolean {
  return false
}

export async function runLongjingRideModule(
  _canvas: HTMLCanvasElement,
  _prepared: WebGpuRideOptions & { adapter: GPUAdapter; startedAt: number }
): Promise<never> {
  throw new Error('Official Longjing WebGPU renderer is not included in demo mode')
}
