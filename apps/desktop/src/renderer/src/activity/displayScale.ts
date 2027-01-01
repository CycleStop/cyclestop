export const STANDARD_MAX_PIXEL_BUDGET = 2560 * 1440
export const HIGH_MAX_PIXEL_BUDGET = 3840 * 2160

export type DevicePixelBoxSize = {
  inlineSize: number
  blockSize: number
}

export type CanvasBackingSize = {
  cssWidth: number
  cssHeight: number
  pixelWidth: number
  pixelHeight: number
  effectiveDpr: number
}

export function resolveQualityPixelBudget(quality: 'low' | 'standard' | 'high'): number | undefined {
  if (quality === 'standard') return STANDARD_MAX_PIXEL_BUDGET
  if (quality === 'high') return HIGH_MAX_PIXEL_BUDGET
  return undefined
}

export function computeEffectiveDpr(params: {
  devicePixelRatio: number
  dprCap: number
  cssWidth?: number
  cssHeight?: number
  maxPixels?: number
}): number {
  const rawDpr =
    Number.isFinite(params.devicePixelRatio) && params.devicePixelRatio > 0
      ? params.devicePixelRatio
      : 1
  const cap = Number.isFinite(params.dprCap) && params.dprCap > 0 ? params.dprCap : 1
  const clampedDpr = Math.min(rawDpr, cap)
  const cssWidth = params.cssWidth ?? 0
  const cssHeight = params.cssHeight ?? 0
  const maxPixels = params.maxPixels
  if (maxPixels && maxPixels > 0 && cssWidth > 0 && cssHeight > 0) {
    const projectedPixels = cssWidth * clampedDpr * cssHeight * clampedDpr
    if (projectedPixels > maxPixels) {
      const budgetDpr = Math.sqrt(maxPixels / (cssWidth * cssHeight))
      // P1-07: Never clamp above budgetDpr (removing 0.5 floor prevents 4K viewports from exceeding mobile pixel caps).
      return Math.max(0.1, Math.min(clampedDpr, budgetDpr))
    }
  }
  return clampedDpr
}

export function extractDevicePixelBox(
  entry?: ResizeObserverEntry | null
): DevicePixelBoxSize | null {
  const boxes = entry?.devicePixelContentBoxSize
  if (!boxes || boxes.length === 0) return null
  const first = boxes[0]
  if (
    !first ||
    !Number.isFinite(first.inlineSize) ||
    !Number.isFinite(first.blockSize) ||
    first.inlineSize <= 0 ||
    first.blockSize <= 0
  ) {
    return null
  }
  return { inlineSize: first.inlineSize, blockSize: first.blockSize }
}

export function resolveCanvasBackingSize(params: {
  cssWidth: number
  cssHeight: number
  devicePixelRatio: number
  dprCap: number
  maxPixels?: number
  devicePixelBox?: DevicePixelBoxSize | null
}): CanvasBackingSize | null {
  const { cssWidth, cssHeight } = params
  if (!(cssWidth > 0) || !(cssHeight > 0)) return null
  const rawDpr =
    Number.isFinite(params.devicePixelRatio) && params.devicePixelRatio > 0
      ? params.devicePixelRatio
      : 1
  const effectiveDpr = computeEffectiveDpr(params)
  const box = params.devicePixelBox
  const hasDeviceBox = Boolean(
    box &&
      Number.isFinite(box.inlineSize) &&
      box.inlineSize > 0 &&
      Number.isFinite(box.blockSize) &&
      box.blockSize > 0
  )

  let pixelWidth: number
  let pixelHeight: number
  if (hasDeviceBox && box) {
    const ratio = rawDpr > 0 ? effectiveDpr / rawDpr : 1
    if (Math.abs(ratio - 1) < 1e-4) {
      pixelWidth = Math.max(1, Math.round(box.inlineSize))
      pixelHeight = Math.max(1, Math.round(box.blockSize))
    } else {
      pixelWidth = Math.max(1, Math.round(box.inlineSize * ratio))
      pixelHeight = Math.max(1, Math.round(box.blockSize * ratio))
    }
    if (params.maxPixels && params.maxPixels > 0 && pixelWidth * pixelHeight > params.maxPixels) {
      pixelWidth = Math.max(1, Math.floor(box.inlineSize * ratio))
      pixelHeight = Math.max(1, Math.floor(box.blockSize * ratio))
    }
  } else {
    pixelWidth = Math.max(1, Math.round(cssWidth * effectiveDpr))
    pixelHeight = Math.max(1, Math.round(cssHeight * effectiveDpr))
    if (params.maxPixels && params.maxPixels > 0 && pixelWidth * pixelHeight > params.maxPixels) {
      pixelWidth = Math.max(1, Math.floor(cssWidth * effectiveDpr))
      pixelHeight = Math.max(1, Math.floor(cssHeight * effectiveDpr))
    }
  }

  if (params.maxPixels && params.maxPixels > 0 && pixelWidth * pixelHeight > params.maxPixels) {
    const hardLimit = Math.max(1, Math.floor(params.maxPixels))
    const shrink = Math.sqrt(hardLimit / (pixelWidth * pixelHeight))
    pixelWidth = Math.max(1, Math.floor(pixelWidth * shrink))
    pixelHeight = Math.max(1, Math.floor(pixelHeight * shrink))
    while (pixelWidth * pixelHeight > hardLimit && (pixelWidth > 1 || pixelHeight > 1)) {
      if (pixelWidth >= pixelHeight && pixelWidth > 1) pixelWidth -= 1
      else if (pixelHeight > 1) pixelHeight -= 1
    }
  }

  return {
    cssWidth,
    cssHeight,
    pixelWidth,
    pixelHeight,
    effectiveDpr: cssWidth > 0 ? pixelWidth / cssWidth : effectiveDpr
  }
}

export function applyRendererBackingSize(
  renderer: {
    setPixelRatio(ratio: number): void
    setSize(width: number, height: number, updateStyle?: boolean): void
  },
  camera: {
    aspect: number
    updateProjectionMatrix(): void
  },
  backing: CanvasBackingSize
): void {
  camera.aspect = backing.pixelWidth / backing.pixelHeight
  camera.updateProjectionMatrix()
  renderer.setPixelRatio(backing.effectiveDpr)
  // Three.js WebGLRenderer computes Math.floor(width * pixelRatio). Adding a tiny epsilon
  // guarantees exact integer physical pixel dimensions with zero ±1px fractional-DPI rounding drift.
  renderer.setSize(
    (backing.pixelWidth + 0.01) / backing.effectiveDpr,
    (backing.pixelHeight + 0.01) / backing.effectiveDpr,
    false
  )
}

export function observeElementWithDevicePixels(
  observer: ResizeObserver,
  target: Element
): void {
  try {
    observer.observe(target, { box: 'device-pixel-content-box' })
  } catch {
    observer.observe(target)
  }
}

export function observeDevicePixelRatioChanges(onChange: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return () => {}
  }
  let disposed = false
  let cleanup: (() => void) | null = null

  const bind = () => {
    if (disposed) return
    cleanup?.()
    cleanup = null
    const dpr = window.devicePixelRatio || 1
    let mql: MediaQueryList | null = null
    try {
      mql = window.matchMedia(`(resolution: ${dpr}dppx)`)
    } catch {
      return
    }
    if (!mql) return
    const handleChange = () => {
      if (disposed) return
      bind()
      onChange()
    }
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', handleChange, { once: true })
      cleanup = () => mql?.removeEventListener('change', handleChange)
    } else if (typeof mql.addListener === 'function') {
      mql.addListener(handleChange)
      cleanup = () => mql?.removeListener(handleChange)
    }
  }

  bind()
  return () => {
    disposed = true
    cleanup?.()
    cleanup = null
  }
}

export type CoalescedResizeScheduler = {
  schedule(): void
  runNow(): void
  cancel(): void
}

/**
 * Coalesces rapid ResizeObserver / DPR bursts (e.g. live window border drags across ultrawide displays)
 * into at most one backing-buffer resize per animation frame while preserving synchronous initial setup.
 */
export function createCoalescedResizeScheduler(onResize: () => void): CoalescedResizeScheduler {
  let rafId: number | null = null
  let cancelled = false

  const cancelPending = () => {
    if (rafId !== null) {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId)
      }
      rafId = null
    }
  }

  return {
    schedule() {
      if (cancelled) return
      if (typeof requestAnimationFrame !== 'function') {
        onResize()
        return
      }
      if (rafId !== null) return
      rafId = requestAnimationFrame(() => {
        rafId = null
        if (!cancelled) onResize()
      })
    },
    runNow() {
      if (cancelled) return
      cancelPending()
      onResize()
    },
    cancel() {
      cancelled = true
      cancelPending()
    }
  }
}
