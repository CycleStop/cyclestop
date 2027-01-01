import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PerspectiveCamera, WebGPURenderer } from 'three/webgpu'
import { watchSize } from './viewport'

describe('webgpu watchSize smooth coalesced resize and ultrawide pixel budgets', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('coalesces rapid ResizeObserver bursts into one rAF update and tracks 21:9 ultrawide dimensions cleanly', () => {
    const observerHolder: { cb: ((entries: ResizeObserverEntry[]) => void) | null } = { cb: null }
    const rafQueue: Array<() => void> = []
    let nextRafId = 1
    const cancelledRafs = new Set<number>()

    vi.stubGlobal('window', {
      devicePixelRatio: 1,
      matchMedia: vi.fn(() => ({
        addEventListener: vi.fn(),
        removeEventListener: vi.fn()
      }))
    })
    vi.stubGlobal('requestAnimationFrame', (cb: () => void) => {
      const id = nextRafId++
      rafQueue.push(() => {
        if (!cancelledRafs.has(id)) cb()
      })
      return id
    })
    vi.stubGlobal('cancelAnimationFrame', (id: number) => {
      cancelledRafs.add(id)
    })
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: (entries: ResizeObserverEntry[]) => void) {
          observerHolder.cb = cb
        }
        observe = vi.fn()
        disconnect = vi.fn()
      }
    )

    const canvas = {
      clientWidth: 1360,
      clientHeight: 860,
      width: 0,
      height: 0,
      dataset: {} as DOMStringMap
    } as unknown as HTMLCanvasElement

    let currentDpr = 1
    const renderer = {
      setPixelRatio: vi.fn((dpr: number) => {
        currentDpr = dpr
      }),
      setSize: vi.fn((w: number, h: number) => {
        canvas.width = Math.floor(w * currentDpr)
        canvas.height = Math.floor(h * currentDpr)
      }),
      setDrawingBufferSize: vi.fn((w: number, h: number, dpr: number) => {
        currentDpr = dpr
        canvas.width = Math.floor(w * dpr)
        canvas.height = Math.floor(h * dpr)
      })
    } as unknown as WebGPURenderer

    const camera = {
      aspect: 1,
      updateProjectionMatrix: vi.fn()
    } as unknown as PerspectiveCamera

    const abort = new AbortController()
    const handle = watchSize(
      canvas,
      renderer,
      camera,
      {
        signal: abort.signal,
        quality: 'high',
        maxDpr: 2,
        maxPixels: 8_294_400,
        adaptive: true,
        dynamicResolution: true,
        targetFps: 60
      },
      false
    )

    // Initial mount sizes synchronously
    expect(canvas.width).toBe(1360)
    expect(canvas.height).toBe(860)
    expect(camera.aspect).toBeCloseTo(1360 / 860, 5)
    expect(renderer.setSize).toHaveBeenCalledTimes(1)

    // Simulate a burst of continuous border drag resize events ending at 34" 21:9 3440x1440
    for (const [w, h] of [
      [1720, 920],
      [2560, 1080],
      [3440, 1440]
    ] as const) {
      Object.assign(canvas, { clientWidth: w, clientHeight: h })
      observerHolder.cb?.([
        {
          devicePixelContentBoxSize: [{ inlineSize: w, blockSize: h }]
        } as unknown as ResizeObserverEntry
      ])
    }

    // Still only 1 setSize call until the animation frame flushes
    expect(renderer.setSize).toHaveBeenCalledTimes(1)
    expect(rafQueue).toHaveLength(1)

    rafQueue.shift()?.()
    expect(renderer.setSize).toHaveBeenCalledTimes(2)
    expect(canvas.width).toBe(3440)
    expect(canvas.height).toBe(1440)
    expect(camera.aspect).toBeCloseTo(3440 / 1440, 5)
    expect(handle.getMetrics()).toEqual({
      targetWidth: 3440,
      targetHeight: 1440,
      actualWidth: 3440,
      actualHeight: 1440,
      dynamicScaleActive: false
    })

    // Duplicate ResizeObserver event with identical dimensions does not rebuild swapchain
    observerHolder.cb?.([
      {
        devicePixelContentBoxSize: [{ inlineSize: 3440, blockSize: 1440 }]
      } as unknown as ResizeObserverEntry
    ])
    rafQueue.shift()?.()
    expect(renderer.setSize).toHaveBeenCalledTimes(2)

    // Pending resize is cancelled cleanly on dispose
    Object.assign(canvas, { clientWidth: 1120, clientHeight: 700 })
    observerHolder.cb?.([
      {
        devicePixelContentBoxSize: [{ inlineSize: 1120, blockSize: 700 }]
      } as unknown as ResizeObserverEntry
    ])
    handle.dispose()
    rafQueue.shift()?.()
    expect(renderer.setSize).toHaveBeenCalledTimes(2)
  })
})
