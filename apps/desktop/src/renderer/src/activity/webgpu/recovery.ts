// 与 Three 的依赖分开，缺少 WebGPU 的宿主也能使用恢复逻辑。
// 仅设备报告的绘制错误值得切换到更小的特性集。接口缺失、超时、设备丢失不重新申请同一设备。
export class WebGpuDrawError extends Error {}
export type RideRecovery = 'compatibility' | 'webgl2-low' | 'webgl2'

export function recoverRide(error: unknown, canvas: HTMLCanvasElement, alreadyRestricted: boolean): RideRecovery {
  if (alreadyRestricted || canvas.dataset?.restrictedProfile === 'true' ||
      canvas.dataset?.featureLevel === 'compatibility') return 'webgl2-low'
  if (error instanceof WebGpuDrawError) {
    return canvas.dataset?.featureLevel === 'core' && canvas.dataset.quality !== 'low' ? 'compatibility' : 'webgl2-low'
  }
  return 'webgl2'
}
