import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  applyRendererBackingSize,
  computeEffectiveDpr,
  extractDevicePixelBox,
  HIGH_MAX_PIXEL_BUDGET,
  observeDevicePixelRatioChanges,
  resolveCanvasBackingSize,
  resolveQualityPixelBudget,
  STANDARD_MAX_PIXEL_BUDGET
} from './displayScale'
import { qualityPresets } from './sceneLandscape'

describe('3D displayScale DPR presets, pixel budget, and physical pixel alignment', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('sets desktop qualityPresets DPR caps so 125%/150% standard and 200% high hit native 1:1', () => {
    expect(qualityPresets.standard.dpr).toBe(1.5)
    expect(qualityPresets.high.dpr).toBe(2)
    expect(qualityPresets.low.dpr).toBe(0.8)
    expect(resolveQualityPixelBudget('standard')).toBe(STANDARD_MAX_PIXEL_BUDGET)
    expect(resolveQualityPixelBudget('high')).toBe(HIGH_MAX_PIXEL_BUDGET)
    expect(resolveQualityPixelBudget('low')).toBeUndefined()
  })

  it('hits exact 1:1 native physical pixels on Windows 1080p@125%, 1080p@150%, and 2.5K@150% under standard', () => {
    const win1080At125 = resolveCanvasBackingSize({
      cssWidth: 1536,
      cssHeight: 864,
      devicePixelRatio: 1.25,
      dprCap: qualityPresets.standard.dpr,
      maxPixels: STANDARD_MAX_PIXEL_BUDGET
    })
    expect(win1080At125).toEqual({
      cssWidth: 1536,
      cssHeight: 864,
      pixelWidth: 1920,
      pixelHeight: 1080,
      effectiveDpr: 1.25
    })

    const win1080At150 = resolveCanvasBackingSize({
      cssWidth: 1280,
      cssHeight: 720,
      devicePixelRatio: 1.5,
      dprCap: qualityPresets.standard.dpr,
      maxPixels: STANDARD_MAX_PIXEL_BUDGET
    })
    expect(win1080At150).toEqual({
      cssWidth: 1280,
      cssHeight: 720,
      pixelWidth: 1920,
      pixelHeight: 1080,
      effectiveDpr: 1.5
    })

    // 2560x1440 at 150% has CSS width 1706.67 (clientWidth rounds to 1707), exact devicePixelContentBoxSize prevents ±1px drift
    const win2kAt150 = resolveCanvasBackingSize({
      cssWidth: 1707,
      cssHeight: 960,
      devicePixelRatio: 1.5,
      dprCap: qualityPresets.standard.dpr,
      maxPixels: STANDARD_MAX_PIXEL_BUDGET,
      devicePixelBox: { inlineSize: 2560, blockSize: 1440 }
    })
    expect(win2kAt150?.pixelWidth).toBe(2560)
    expect(win2kAt150?.pixelHeight).toBe(1440)
    expect(win2kAt150?.effectiveDpr).toBeCloseTo(1.5, 2)
  })

  it('enforces the 2560x1440 pixel budget on 4K displays under standard while allowing full 4K@200% under high', () => {
    const win4kAt150Standard = resolveCanvasBackingSize({
      cssWidth: 2560,
      cssHeight: 1440,
      devicePixelRatio: 1.5,
      dprCap: qualityPresets.standard.dpr,
      maxPixels: STANDARD_MAX_PIXEL_BUDGET
    })
    expect(win4kAt150Standard).not.toBeNull()
    expect(win4kAt150Standard!.effectiveDpr).toBeCloseTo(1.0, 5)
    expect(win4kAt150Standard!.pixelWidth * win4kAt150Standard!.pixelHeight).toBeLessThanOrEqual(
      STANDARD_MAX_PIXEL_BUDGET
    )

    const win4kAt200High = resolveCanvasBackingSize({
      cssWidth: 1920,
      cssHeight: 1080,
      devicePixelRatio: 2,
      dprCap: qualityPresets.high.dpr,
      maxPixels: HIGH_MAX_PIXEL_BUDGET
    })
    expect(win4kAt200High).toEqual({
      cssWidth: 1920,
      cssHeight: 1080,
      pixelWidth: 3840,
      pixelHeight: 2160,
      effectiveDpr: 2
    })
  })

  it('applies exact integer physical pixels through Three.js Math.floor(w * dpr) without off-by-one drift', () => {
    const calls: { dpr: number; width: number; height: number } = { dpr: 0, width: 0, height: 0 }
    const renderer = {
      setPixelRatio: vi.fn((r: number) => { calls.dpr = r }),
      setSize: vi.fn((w: number, h: number) => {
        calls.width = Math.floor(w * calls.dpr)
        calls.height = Math.floor(h * calls.dpr)
      })
    }
    const camera = { aspect: 1, updateProjectionMatrix: vi.fn() }

    for (const [pixelWidth, pixelHeight, dpr] of [
      [1920, 1080, 1.25],
      [2560, 1440, 1.5],
      [1919, 1079, 1.75],
      [3840, 2160, 2]
    ] as const) {
      applyRendererBackingSize(renderer, camera, {
        cssWidth: pixelWidth / dpr,
        cssHeight: pixelHeight / dpr,
        pixelWidth,
        pixelHeight,
        effectiveDpr: dpr
      })
      expect(calls.width).toBe(pixelWidth)
      expect(calls.height).toBe(pixelHeight)
      expect(camera.aspect).toBeCloseTo(pixelWidth / pixelHeight, 6)
    }
  })

  it('extracts devicePixelContentBoxSize safely and handles missing entries', () => {
    expect(extractDevicePixelBox(undefined)).toBeNull()
    expect(extractDevicePixelBox({} as ResizeObserverEntry)).toBeNull()
    expect(
      extractDevicePixelBox({
        devicePixelContentBoxSize: [{ inlineSize: 2560, blockSize: 1440 }]
      } as unknown as ResizeObserverEntry)
    ).toEqual({ inlineSize: 2560, blockSize: 1440 })
  })

  it('re-subscribes matchMedia on DPR change and cleans up cleanly on stop', () => {
    let currentDpr = 1.5
    const listeners = new Map<string, Set<() => void>>()
    const removedQueries: string[] = []
    vi.stubGlobal('window', {
      get devicePixelRatio() {
        return currentDpr
      },
      matchMedia: vi.fn((query: string) => ({
        media: query,
        addEventListener: (_event: string, fn: () => void) => {
          if (!listeners.has(query)) listeners.set(query, new Set())
          listeners.get(query)!.add(fn)
        },
        removeEventListener: (_event: string, fn: () => void) => {
          listeners.get(query)?.delete(fn)
          removedQueries.push(query)
        }
      }))
    })

    const onChange = vi.fn()
    const stop = observeDevicePixelRatioChanges(onChange)
    expect(listeners.get('(resolution: 1.5dppx)')?.size).toBe(1)

    // Simulate dragging window from 150% monitor to 100% monitor
    currentDpr = 1
    for (const fn of [...(listeners.get('(resolution: 1.5dppx)') ?? [])]) fn()
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(listeners.get('(resolution: 1dppx)')?.size).toBe(1)

    // Dispose unbinds active media query listener
    stop()
    expect(listeners.get('(resolution: 1dppx)')?.size).toBe(0)
    expect(removedQueries).toContain('(resolution: 1dppx)')

    // Sanity check computeEffectiveDpr with explicit mobile cap
    expect(computeEffectiveDpr({ devicePixelRatio: 2, dprCap: 1.25 })).toBe(1.25)
  })
})
