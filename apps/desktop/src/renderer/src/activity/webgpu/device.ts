import { WebGPURenderer } from 'three/webgpu'
import {
  COMPAT_ENGINE_CAPABILITIES,
  FULL_ENGINE_CAPABILITIES,
  sanitizeGpuTier
} from '../../../../shared/graphicsPreferences'
import type { QualityPreset } from '../sceneLandscape'
import { WebGpuDrawError } from './recovery'
import { requestRideAdapter } from './adapter'

const coreFeature = 'core-features-and-limits' as GPUFeatureName

// 请求的 featureLevel 是能力下限。支持 Core 的适配器也可满足 compatibility 请求。
// 每个适配器只能申请一次设备。显式把最终设备交给 Three，避免二次选择或隐式切到 WebGL。
async function selectDevice(signal: AbortSignal, restricted: boolean, supplied?: GPUAdapter) {
  signal.throwIfAborted()
  const adapter = supplied ?? await requestRideAdapter(signal)
  signal.throwIfAborted()
  const core = !restricted && adapter.features.has(coreFeature)
  let device: GPUDevice
  try {
    device = await adapter.requestDevice({ requiredFeatures: core ? [coreFeature] : [] })
  } catch (error) {
    if (!core) throw error
    return selectDevice(signal, true)
  }
  if (signal.aborted) {
    device.destroy()
    signal.throwIfAborted()
  }
  return { device, requestedMinimum: !core }
}

type WebGpuOptions = {
  signal: AbortSignal
  adapter?: GPUAdapter
  quality: QualityPreset
  // 指定兼容策略时，即使运行时返回 Core 设备，也沿用低档预算。
  featureLevel?: 'auto' | 'compatibility'
  antialias?: boolean
  fail(error: unknown): void
}

export async function openWebGpu(canvas: HTMLCanvasElement, options: WebGpuOptions) {
  const { signal } = options
  const { device, requestedMinimum } = await selectDevice(signal, options.featureLevel === 'compatibility', options.adapter)
  const compatibility = !device.features.has(coreFeature)
  // WebKit 实测会为最小特性请求返回完整的 Core 设备。设备类型如实上报，
  // 但不因能力更高而撤销宿主要求、或因 Core 申请失败而触发的降档。
  const restricted = requestedMinimum || compatibility
  const quality = restricted ? 'low' : options.quality
  let renderer: WebGPURenderer | undefined
  let closing = false, failed = false
  function notify(error: Error) {
    if (closing || failed || signal.aborted) return
    failed = true
    options.fail(error)
  }
  async function dispose() {
    if (closing) return
    closing = true
    try {
      if (renderer) {
        renderer.onDeviceLost = () => {}
        await renderer.dispose()
      }
    } finally {
      // r187 不销毁外部提供的 GPUDevice。
      device.destroy()
    }
  }
  try {
    const antialias = restricted ? false : (options.antialias ?? quality !== 'low')
    renderer = new WebGPURenderer({ canvas, device, antialias })
    // 宿主负责用新画布恢复 WebGL2 / 2D，不能让 Three 悄悄复用这里的上下文。
    if ('_getFallback' in renderer) renderer._getFallback = null
    await renderer.init()
    signal.throwIfAborted()
    const backend = renderer.backend as { isWebGPUBackend?: boolean; compatibilityMode?: boolean; device?: GPUDevice }
    if (!backend.isWebGPUBackend || backend.device !== device || device.adapterInfo?.isFallbackAdapter ||
        backend.compatibilityMode !== compatibility) {
      throw new Error('渲染器没有使用硬件 WebGPU')
    }
    // Three 忽略显式 destroy。若不是本实例主动销毁，宿主仍应恢复当前骑行。
    const lost = (info: { message: string }) => notify(new Error('WebGPU 设备丢失 · ' + info.message))
    renderer.onDeviceLost = lost
    void device.lost.then(lost)
    device.addEventListener('uncapturederror', event => {
      notify(new WebGpuDrawError('WebGPU 绘制失败 · ' + event.error.message))
    }, { signal })
    renderer.info.autoReset = false
    // 某些较早的 WebView 没有分阶段的 limit 字段，未知不能记成 0。
    const limits = device.limits as GPUSupportedLimits & { maxStorageBuffersInVertexStage?: number }
    Object.assign(canvas.dataset, {
      backend: 'webgpu', isWebGPUBackend: 'true', compatibilityMode: String(compatibility),
      featureLevel: compatibility ? 'compatibility' : 'core', restrictedProfile: String(restricted),
      vertexStorageBuffers: String(limits?.maxStorageBuffersInVertexStage ?? 'unknown'),
      colorAttachments: String(limits?.maxColorAttachments ?? 'unknown'),
      requestedQuality: options.quality, quality, resolutionTier: quality, msaaSamples: String(renderer.samples),
      vendor: device.adapterInfo?.vendor ?? '', architecture: device.adapterInfo?.architecture ?? '',
      renderedFrames: '0'
    })
    const gpuTier = sanitizeGpuTier({
      vendor: device.adapterInfo?.vendor,
      architecture: device.adapterInfo?.architecture,
      compatibilityMode: restricted
    })
    const capabilities = restricted ? { ...COMPAT_ENGINE_CAPABILITIES } : { ...FULL_ENGINE_CAPABILITIES }
    const effectiveEngine = restricted ? 'webgpu_compat' as const : 'webgpu' as const
    return { renderer, device, quality, restricted, compatibility, effectiveEngine, capabilities, gpuTier, dispose }
  } catch (error) {
    await dispose()
    throw error
  }
}
