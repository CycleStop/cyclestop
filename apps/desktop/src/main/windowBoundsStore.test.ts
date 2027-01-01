import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NORMAL_WINDOW_MIN_SIZE, type WindowBounds } from './minimalWindow'
import {
  DEFAULT_TRAINING_WINDOW_SIZE,
  parsePersistedWindowState,
  readWindowBoundsState,
  resolveInitialWindowBounds,
  WindowBoundsPersistenceController,
  writeWindowBoundsState,
  type PersistedWindowState,
  type WindowBoundsHost
} from './windowBoundsStore'

describe('windowBoundsStore', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('parses valid persisted window state and rejects corrupt payloads', () => {
    expect(
      parsePersistedWindowState({
        version: 1,
        bounds: { x: 120.4, y: 80.6, width: 2560, height: 1080 },
        isMaximized: false
      })
    ).toEqual({
      version: 1,
      bounds: { x: 120, y: 81, width: 2560, height: 1080 },
      isMaximized: false
    })

    for (const invalid of [
      null,
      undefined,
      'bad',
      {},
      { version: 2, bounds: { x: 0, y: 0, width: 1360, height: 860 }, isMaximized: false },
      { version: 1, bounds: { x: 0, y: 0, width: 0, height: 860 }, isMaximized: false },
      { version: 1, bounds: { x: NaN, y: 0, width: 1360, height: 860 }, isMaximized: false }
    ]) {
      expect(parsePersistedWindowState(invalid)).toBeNull()
    }
  })

  it('roundtrips persisted bounds to disk atomically', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'window-bounds-test-'))
    const file = join(dir, 'window-bounds.json')
    try {
      expect(await readWindowBoundsState(file)).toBeNull()
      const state: PersistedWindowState = {
        version: 1,
        bounds: { x: 160, y: 60, width: 2560, height: 1080 },
        isMaximized: true
      }
      await writeWindowBoundsState(file, state)
      expect(await readWindowBoundsState(file)).toEqual(state)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('restores custom 34-inch 21:9 ultrawide bounds verbatim when the display is connected', () => {
    const laptop = { workArea: { x: 0, y: 25, width: 1512, height: 920 } }
    const ultrawide = { workArea: { x: 1512, y: 25, width: 3440, height: 1415 } }
    const saved: PersistedWindowState = {
      version: 1,
      bounds: { x: 1700, y: 90, width: 2880, height: 1200 },
      isMaximized: false
    }

    const resolved = resolveInitialWindowBounds({
      saved,
      displays: [laptop, ultrawide],
      primaryWorkArea: laptop.workArea
    })

    expect(resolved).toEqual({
      bounds: { x: 1700, y: 90, width: 2880, height: 1200 },
      hasExplicitPosition: true,
      isMaximized: false,
      restoredFromSaved: true
    })
  })

  it('clamps and centers safely on primary display when an external 34-inch ultrawide is unplugged', () => {
    const primary = { workArea: { x: 0, y: 25, width: 1512, height: 920 } }
    const savedOnUnpluggedUltrawide: PersistedWindowState = {
      version: 1,
      bounds: { x: 1800, y: 80, width: 3200, height: 1320 },
      isMaximized: false
    }

    const resolved = resolveInitialWindowBounds({
      saved: savedOnUnpluggedUltrawide,
      displays: [primary],
      primaryWorkArea: primary.workArea
    })

    expect(resolved.restoredFromSaved).toBe(true)
    expect(resolved.bounds.width).toBe(1512)
    expect(resolved.bounds.height).toBe(920)
    expect(resolved.bounds.x).toBe(0)
    expect(resolved.bounds.y).toBe(25)
  })

  it('clamps partially overhanging coordinates and enforces minimum dimensions on a connected display', () => {
    const primary = { workArea: { x: 0, y: 25, width: 1920, height: 1055 } }
    const saved: PersistedWindowState = {
      version: 1,
      bounds: { x: 1400, y: 400, width: 900, height: 600 },
      isMaximized: false
    }

    const resolved = resolveInitialWindowBounds({
      saved,
      displays: [primary],
      primaryWorkArea: primary.workArea
    })

    expect(resolved.bounds.width).toBe(NORMAL_WINDOW_MIN_SIZE.width)
    expect(resolved.bounds.height).toBe(NORMAL_WINDOW_MIN_SIZE.height)
    expect(resolved.bounds.x + resolved.bounds.width).toBeLessThanOrEqual(primary.workArea.x + primary.workArea.width)
    expect(resolved.bounds.y + resolved.bounds.height).toBeLessThanOrEqual(primary.workArea.y + primary.workArea.height)
  })

  it('uses default size when no saved state exists and fits smaller screens safely', () => {
    const smallPrimary = { x: 0, y: 25, width: 1280, height: 760 }
    const resolved = resolveInitialWindowBounds({
      saved: null,
      displays: [{ workArea: smallPrimary }],
      primaryWorkArea: smallPrimary,
      defaultSize: DEFAULT_TRAINING_WINDOW_SIZE
    })

    expect(resolved.restoredFromSaved).toBe(false)
    expect(resolved.hasExplicitPosition).toBe(false)
    expect(resolved.isMaximized).toBe(false)
    expect(resolved.bounds.width).toBe(1280)
    expect(resolved.bounds.height).toBe(760)
  })

  it('debounces normal resizes, ignores minimal/minimized/fullscreen states, preserves normalBounds on maximize, and flushes on close', async () => {
    vi.useFakeTimers()
    const emitter = new EventEmitter()
    let bounds: WindowBounds = { x: 80, y: 60, width: 1360, height: 860 }
    let normalBounds: WindowBounds = { ...bounds }
    let maximized = false
    let minimized = false
    let fullScreen = false
    let minimalOrTransitioning = false

    const host: WindowBoundsHost = Object.assign(emitter, {
      isDestroyed: () => false,
      isMinimized: () => minimized,
      isMaximized: () => maximized,
      isFullScreen: () => fullScreen,
      getBounds: () => ({ ...bounds }),
      getNormalBounds: () => ({ ...normalBounds })
    })

    const writes: PersistedWindowState[] = []
    const controller = new WindowBoundsPersistenceController({
      host,
      shouldIgnore: () => minimalOrTransitioning,
      writeState: async state => {
        writes.push(state)
      },
      debounceMs: 300
    })

    // Rapid drag resize burst -> debounced into 1 write
    bounds = { x: 100, y: 70, width: 1800, height: 900 }
    normalBounds = { ...bounds }
    emitter.emit('resize')
    vi.advanceTimersByTime(150)

    bounds = { x: 100, y: 70, width: 2560, height: 1080 }
    normalBounds = { ...bounds }
    emitter.emit('resize')
    vi.advanceTimersByTime(299)
    expect(writes).toHaveLength(0)

    vi.advanceTimersByTime(1)
    await Promise.resolve()
    expect(writes).toEqual([
      { version: 1, bounds: { x: 100, y: 70, width: 2560, height: 1080 }, isMaximized: false }
    ])

    // Enter minimal mode: synthetic tiny resize must be completely ignored
    minimalOrTransitioning = true
    bounds = { x: 1200, y: 500, width: 262, height: 392 }
    emitter.emit('resize')
    emitter.emit('move')
    vi.advanceTimersByTime(400)
    await Promise.resolve()
    expect(writes).toHaveLength(1)

    // Minimized window on Windows (-32000, -32000) must be ignored
    minimalOrTransitioning = false
    minimized = true
    bounds = { x: -32000, y: -32000, width: 160, height: 28 }
    emitter.emit('resize')
    vi.advanceTimersByTime(400)
    await Promise.resolve()
    expect(writes).toHaveLength(1)

    // Fullscreen must not overwrite normal bounds
    minimized = false
    fullScreen = true
    bounds = { x: 0, y: 0, width: 3440, height: 1440 }
    emitter.emit('resize')
    vi.advanceTimersByTime(400)
    await Promise.resolve()
    expect(writes).toHaveLength(1)

    // Maximize preserves getNormalBounds() + sets isMaximized=true
    fullScreen = false
    maximized = true
    bounds = { x: 0, y: 25, width: 3440, height: 1415 }
    normalBounds = { x: 100, y: 70, width: 2560, height: 1080 }
    emitter.emit('maximize')
    vi.advanceTimersByTime(300)
    await Promise.resolve()
    expect(writes).toHaveLength(2)
    expect(writes[1]).toEqual({
      version: 1,
      bounds: { x: 100, y: 70, width: 2560, height: 1080 },
      isMaximized: true
    })

    // Unmaximize and close immediately flushes without waiting for debounce timer
    maximized = false
    bounds = { x: 140, y: 90, width: 2200, height: 960 }
    normalBounds = { ...bounds }
    emitter.emit('close')
    await Promise.resolve()
    expect(writes).toHaveLength(3)
    expect(writes[2]).toEqual({
      version: 1,
      bounds: { x: 140, y: 90, width: 2200, height: 960 },
      isMaximized: false
    })

    controller.dispose()
  })
})
