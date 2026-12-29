import type { WebGpuRideOptions } from './options'
import { runLongjingRideModule, supportsLongjingRide } from './demoRideLoader'
import { supportsGpuRide } from './routes'
import { requestRideAdapter } from './adapter'

export async function runWebGpuRide(canvas: HTMLCanvasElement, options: WebGpuRideOptions) {
  const { route, signal } = options
  signal.throwIfAborted()
  if (!supportsGpuRide(route)) throw new Error('当前路线尚未适配 WebGPU')
  const startedAt = performance.now()
  const adapter = await requestRideAdapter(signal)
  signal.throwIfAborted()
  const prepared = { ...options, adapter, startedAt }
  if (supportsLongjingRide(route)) {
    return runLongjingRideModule(canvas, prepared)
  }
  const { runWorld } = await import('./worldPass')
  signal.throwIfAborted()
  return runWorld(canvas, prepared)
}
