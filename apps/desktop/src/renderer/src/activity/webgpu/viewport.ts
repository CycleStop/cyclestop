import type { PerspectiveCamera, WebGPURenderer } from 'three/webgpu'
import type { QualityPreset } from '../sceneLandscape'
import { createDynamicResolutionController, viewportLimits } from './resolution'
import {
  applyRendererBackingSize,
  createCoalescedResizeScheduler,
  extractDevicePixelBox,
  observeDevicePixelRatioChanges,
  observeElementWithDevicePixels,
  resolveCanvasBackingSize
} from '../displayScale'

type Sizing = {
  signal: AbortSignal
  quality: QualityPreset
  mobile?: { maxDpr: number; maxPixels: number }
  maxDpr?: number
  maxPixels?: number
  adaptive: boolean
  dynamicResolution?: boolean
  targetFps?: number
}

export type ViewportBufferMetrics = {
  targetWidth: number
  targetHeight: number
  actualWidth: number
  actualHeight: number
  dynamicScaleActive: boolean
}

export function watchSize(
  canvas: HTMLCanvasElement,
  renderer: WebGPURenderer,
  camera: PerspectiveCamera,
  opts: Sizing,
  restricted: boolean
) {
  const { mobile } = opts
  // P1-05: Enable dynamic resolution controller on webgpu_compat too (still honoring 960k ceiling).
  const dynamicEnabled = opts.dynamicResolution ?? (opts.adaptive && !mobile)
  const controller = opts.adaptive
    ? createDynamicResolutionController({
        enabled: dynamicEnabled,
        targetFps: opts.targetFps ?? 60,
        scaleSteps: opts.maxPixels === undefined && opts.quality === 'high' && !restricted
          ? [1.0, viewportLimits.standard.dprCap / viewportLimits.high.dprCap, viewportLimits.low.dprCap / viewportLimits.high.dprCap]
          : undefined
      })
    : null
  let appliedDpr: number | undefined
  let appliedWidth = 0
  let appliedHeight = 0
  let lastDevicePixelBox: ReturnType<typeof extractDevicePixelBox> = null
  let lastTargetWidth = Math.max(1, canvas.width || canvas.clientWidth || 1)
  let lastTargetHeight = Math.max(1, canvas.height || canvas.clientHeight || 1)

  function computeTargetCaps() {
    const baseLimit = viewportLimits[opts.quality]
    const baseDpr = opts.maxDpr ?? mobile?.maxDpr ?? baseLimit.dprCap
    const baseMaxPixels = opts.maxPixels ?? mobile?.maxPixels ?? baseLimit.maxPixels
    const dprCap = Math.min(restricted ? 1 : Infinity, baseDpr)
    const maxPixels = Math.min(restricted ? viewportLimits.low.maxPixels : Infinity, baseMaxPixels)
    return { dprCap, maxPixels }
  }

  function applyResize() {
    if (opts.signal.aborted) return
    const { dprCap, maxPixels } = computeTargetCaps()
    const targetSize = resolveCanvasBackingSize({
      cssWidth: canvas.clientWidth,
      cssHeight: canvas.clientHeight,
      devicePixelRatio: window.devicePixelRatio,
      dprCap,
      maxPixels,
      devicePixelBox: lastDevicePixelBox
    })
    if (!targetSize) return
    lastTargetWidth = targetSize.pixelWidth
    lastTargetHeight = targetSize.pixelHeight

    const scale = controller?.scale ?? 1.0
    const scaledMaxPixels = Math.max(100_000, Math.round(maxPixels * scale * scale))
    const scaledDprCap = Math.max(0.1, dprCap * scale)
    const size = scale < 0.999
      ? resolveCanvasBackingSize({
          cssWidth: canvas.clientWidth,
          cssHeight: canvas.clientHeight,
          devicePixelRatio: window.devicePixelRatio,
          dprCap: scaledDprCap,
          maxPixels: scaledMaxPixels,
          devicePixelBox: null
        }) ?? targetSize
      : targetSize

    if (mobile || restricted || scale < 0.999) {
      let { effectiveDpr, pixelWidth, pixelHeight } = size
      const hardCeiling = scale < 0.999 ? scaledMaxPixels : maxPixels
      if (pixelWidth * pixelHeight > hardCeiling) {
        effectiveDpr = Math.min(scaledDprCap, Math.sqrt(hardCeiling / (size.cssWidth * size.cssHeight)))
        pixelWidth = Math.min(Math.floor(hardCeiling), Math.max(1, Math.floor(size.cssWidth * effectiveDpr)))
        pixelHeight = Math.min(Math.floor(hardCeiling / pixelWidth), Math.max(1, Math.floor(size.cssHeight * effectiveDpr)))
      }
      const nextAspect = pixelWidth / pixelHeight
      if (
        pixelWidth === canvas.width &&
        pixelHeight === canvas.height &&
        appliedWidth === pixelWidth &&
        appliedHeight === pixelHeight &&
        appliedDpr !== undefined &&
        Math.abs(appliedDpr - effectiveDpr) < 1e-4 &&
        Math.abs(camera.aspect - nextAspect) < 1e-4
      ) {
        return
      }
      camera.aspect = nextAspect
      camera.updateProjectionMatrix()
      renderer.setDrawingBufferSize((pixelWidth + 0.01) / effectiveDpr, (pixelHeight + 0.01) / effectiveDpr, effectiveDpr)
      appliedWidth = pixelWidth
      appliedHeight = pixelHeight
      appliedDpr = effectiveDpr
      Object.assign(canvas.dataset, {
        effectiveDpr: String(effectiveDpr),
        maxDpr: String(dprCap),
        maxPixels: String(maxPixels),
        dynamicScaleActive: String(controller?.isDownscaled ?? false)
      })
    } else {
      const nextAspect = size.pixelWidth / size.pixelHeight
      if (
        size.pixelWidth === canvas.width &&
        size.pixelHeight === canvas.height &&
        appliedWidth === size.pixelWidth &&
        appliedHeight === size.pixelHeight &&
        appliedDpr !== undefined &&
        Math.abs(appliedDpr - size.effectiveDpr) < 1e-4 &&
        Math.abs(camera.aspect - nextAspect) < 1e-4
      ) {
        return
      }
      applyRendererBackingSize(renderer, camera, size)
      appliedWidth = size.pixelWidth
      appliedHeight = size.pixelHeight
      appliedDpr = size.effectiveDpr
      Object.assign(canvas.dataset, {
        effectiveDpr: String(size.effectiveDpr),
        maxDpr: String(dprCap),
        maxPixels: String(maxPixels),
        dynamicScaleActive: 'false'
      })
    }
  }
  const scheduler = createCoalescedResizeScheduler(applyResize)
  scheduler.runNow()
  const observer = new ResizeObserver(entries => {
    const entry = entries?.[0]
    lastDevicePixelBox = entry ? extractDevicePixelBox(entry) : null
    if (mobile) scheduler.runNow()
    else scheduler.schedule()
  })
  observeElementWithDevicePixels(observer, canvas)
  const unbind = observeDevicePixelRatioChanges(() => {
    lastDevicePixelBox = null
    if (mobile) scheduler.runNow()
    else scheduler.schedule()
  })
  const onAbort = () => scheduler.cancel()
  opts.signal.addEventListener('abort', onAbort, { once: true })
  return {
    dispose() {
      opts.signal.removeEventListener('abort', onAbort)
      scheduler.cancel()
      observer.disconnect()
      unbind()
    },
    setTargetFps(fps: number) {
      controller?.setTargetFps(fps)
    },
    setDynamicResolution(enabled: boolean) {
      const wasDownscaled = controller?.isDownscaled ?? false
      controller?.setEnabled(enabled)
      if (wasDownscaled && !enabled) scheduler.runNow()
    },
    resetDynamicTimers() {
      controller?.resetTimers()
    },
    sample(fps: number, uninterrupted: boolean, dtMs = 1000) {
      if (!controller) return
      const result = controller.sample(fps, uninterrupted, dtMs)
      if (!result.changed) return
      canvas.dataset.dynamicScaleActive = String(result.isDownscaled)
      const stepIdx = controller.stepIndex
      canvas.dataset.resolutionTier = stepIdx === 0
        ? opts.quality
        : opts.quality === 'high' && stepIdx === 1
          ? 'standard'
          : 'low'
      scheduler.runNow()
    },
    getMetrics(): ViewportBufferMetrics {
      return {
        targetWidth: lastTargetWidth,
        targetHeight: lastTargetHeight,
        actualWidth: canvas.width || lastTargetWidth,
        actualHeight: canvas.height || lastTargetHeight,
        dynamicScaleActive: controller?.isDownscaled ?? false
      }
    }
  }
}
