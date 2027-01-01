import { describe, expect, it, vi } from 'vitest'
import {
  clampBoundsToWorkArea,
  FULLSCREEN_EXIT_FALLBACK_MS,
  MinimalWindowController,
  minimalWindowSize,
  NORMAL_WINDOW_MIN_SIZE,
  parseMinimalWindowMode,
  type MinimalWindowHost,
  type WindowBounds
} from './minimalWindow'
import { WINDOWS_MINIMAL_CHROME_HEIGHT, windowsTitleBarOverlay } from './windowChrome'

function createMockHost(platform: 'darwin' | 'win32', initialBounds: WindowBounds, workArea: WindowBounds) {
  let bounds: WindowBounds = { ...initialBounds }
  let normalBounds: WindowBounds = { ...initialBounds }
  let maximized = false
  let fullScreen = false
  let resizable = true
  const callLog: Array<{ op: string; resizable: boolean }> = []
  const opSequence: string[] = []
  const leaveFullScreenListeners = new Set<() => void>()

  const host: MinimalWindowHost = {
    platform,
    getBounds: vi.fn(() => ({ ...bounds })),
    getNormalBounds: vi.fn(() => ({ ...normalBounds })),
    getWorkArea: vi.fn(() => ({ ...workArea })),
    isMaximized: vi.fn(() => maximized),
    isFullScreen: vi.fn(() => fullScreen),
    setFullScreen: vi.fn((flag: boolean) => {
      opSequence.push(`setFullScreen(${flag})`)
      if (platform !== 'darwin') {
        fullScreen = flag
      }
    }),
    unmaximize: vi.fn(() => {
      maximized = false
      bounds = { ...normalBounds }
    }),
    maximize: vi.fn(() => {
      maximized = true
      bounds = { ...workArea }
    }),
    setResizable: vi.fn((flag: boolean) => {
      resizable = flag
      callLog.push({ op: `setResizable(${flag})`, resizable })
      opSequence.push(`setResizable(${flag})`)
    }),
    setMinimumSize: vi.fn(() => {
      callLog.push({ op: 'setMinimumSize', resizable })
    }),
    setContentSize: vi.fn((width: number, height: number) => {
      callLog.push({ op: 'setContentSize', resizable })
      bounds = { ...bounds, width, height }
    }),
    setPosition: vi.fn((x: number, y: number) => {
      callLog.push({ op: 'setPosition', resizable })
      bounds = { ...bounds, x, y }
    }),
    setBounds: vi.fn((next: WindowBounds) => {
      bounds = { ...next }
      if (!maximized) normalBounds = { ...next }
    }),
    setAlwaysOnTop: vi.fn((flag: boolean, level?: 'floating', relativeLevel?: number) => {
      opSequence.push(`setAlwaysOnTop(${flag},${level ?? ''},${relativeLevel ?? ''})`)
    }),
    setVisibleOnAllWorkspaces: vi.fn((visible: boolean, options?: { visibleOnFullScreen?: boolean; skipTransformProcessType?: boolean }) => {
      opSequence.push(
        `setVisibleOnAllWorkspaces(${visible},fs=${options?.visibleOnFullScreen},skip=${options?.skipTransformProcessType})`
      )
    }),
    setFullScreenable: vi.fn((flag: boolean) => {
      opSequence.push(`setFullScreenable(${flag})`)
    }),
    setWindowButtonVisibility: vi.fn(),
    alignWindowButtons: vi.fn(),
    setTitleBarOverlay: vi.fn(),
    moveTop: vi.fn(() => {
      opSequence.push('moveTop')
    }),
    show: vi.fn(() => {
      opSequence.push('show')
    }),
    focus: vi.fn(() => {
      opSequence.push('focus')
    }),
    onceLeaveFullScreen: vi.fn((cb: () => void) => {
      leaveFullScreenListeners.add(cb)
      return () => {
        leaveFullScreenListeners.delete(cb)
      }
    }),
    onModeChanged: vi.fn((active: boolean) => {
      opSequence.push(`onModeChanged(${active})`)
    })
  }

  return {
    host,
    callLog,
    opSequence,
    isResizable: () => resizable,
    getBounds: () => ({ ...bounds }),
    dragTo: (x: number, y: number) => { bounds = { ...bounds, x, y } },
    setMaximized: (flag: boolean) => { maximized = flag; if (flag) bounds = { ...workArea } },
    setFullScreenFlag: (flag: boolean) => {
      fullScreen = flag
      if (flag) bounds = { ...workArea }
    },
    emitLeaveFullScreen: () => {
      fullScreen = false
      bounds = { ...normalBounds }
      const listeners = [...leaveFullScreenListeners]
      leaveFullScreenListeners.clear()
      for (const listener of listeners) listener()
    },
    leaveFullScreenListenerCount: () => leaveFullScreenListeners.size
  }
}

describe('minimalWindow helpers', () => {
  it('validates minimal window IPC payloads strictly', () => {
    expect(parseMinimalWindowMode({ active: false })).toEqual({ active: false })
    expect(parseMinimalWindowMode({ active: true, layout: 'portrait', alwaysOnTop: true })).toEqual({
      active: true, layout: 'portrait', alwaysOnTop: true
    })
    expect(parseMinimalWindowMode({ active: true, layout: 'compact', alwaysOnTop: false })).toEqual({
      active: true, layout: 'compact', alwaysOnTop: false
    })
    for (const invalid of [
      null,
      undefined,
      [],
      'portrait',
      {},
      { active: 'true' },
      { active: true, layout: 'bar', alwaysOnTop: true },
      { active: true, layout: 'portrait', alwaysOnTop: 'yes' }
    ]) {
      expect(() => parseMinimalWindowMode(invalid)).toThrow(TypeError)
    }
  })

  it('adds Windows caption overlay clearance to minimal heights only on win32', () => {
    const macPortrait = minimalWindowSize('portrait', 'darwin')
    const winPortrait = minimalWindowSize('portrait', 'win32')
    expect(winPortrait.width).toBe(macPortrait.width)
    expect(winPortrait.height).toBe(macPortrait.height + WINDOWS_MINIMAL_CHROME_HEIGHT)

    const macCompact = minimalWindowSize('compact', 'darwin')
    const winCompact = minimalWindowSize('compact', 'win32')
    expect(winCompact.width).toBe(macCompact.width)
    expect(winCompact.height).toBe(macCompact.height + WINDOWS_MINIMAL_CHROME_HEIGHT)
  })

  it('clamps bounds within secondary-display work areas', () => {
    const workArea = { x: 1920, y: 40, width: 1440, height: 860 }
    expect(clampBoundsToWorkArea({ x: 3500, y: 1200, width: 262, height: 392 }, workArea)).toEqual({
      x: 1920 + 1440 - 262,
      y: 40 + 860 - 392,
      width: 262,
      height: 392
    })
    expect(clampBoundsToWorkArea({ x: 1800, y: 0, width: 262, height: 392 }, workArea)).toEqual({
      x: 1920,
      y: 40,
      width: 262,
      height: 392
    })
  })
})

describe('MinimalWindowController', () => {
  it('enters minimal mode on macOS, hot-switches portrait <-> compact while anchored, and restores bounds', () => {
    const workArea = { x: 0, y: 25, width: 1512, height: 920 }
    const initial = { x: 76, y: 60, width: 1360, height: 850 }
    const mock = createMockHost('darwin', initial, workArea)
    const controller = new MinimalWindowController(mock.host)

    controller.setImmersiveChrome(true)
    expect(mock.host.setWindowButtonVisibility).toHaveBeenCalledWith(false)

    // Enter portrait minimal mode
    mock.opSequence.length = 0
    controller.applyMode({ active: true, layout: 'portrait', alwaysOnTop: true })
    expect(controller.isActive()).toBe(true)
    const portraitSize = minimalWindowSize('portrait', 'darwin')
    expect(mock.host.setResizable).toHaveBeenCalledWith(false)
    expect(mock.host.setMinimumSize).toHaveBeenCalledWith(portraitSize.width, portraitSize.height)
    expect(mock.host.setFullScreenable).toHaveBeenCalledWith(false)
    expect(mock.host.setVisibleOnAllWorkspaces).toHaveBeenCalledWith(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true
    })
    expect(mock.host.setAlwaysOnTop).toHaveBeenCalledWith(true, 'floating', 1)
    expect(mock.host.moveTop).toHaveBeenCalledTimes(1)
    expect(mock.opSequence).toEqual([
      'setResizable(false)',
      'setFullScreenable(false)',
      'setVisibleOnAllWorkspaces(true,fs=true,skip=true)',
      'setAlwaysOnTop(true,floating,1)',
      'moveTop',
      'onModeChanged(true)'
    ])
    expect(mock.getBounds()).toEqual({
      x: workArea.width - portraitSize.width - 24,
      y: workArea.y + workArea.height - portraitSize.height - 24,
      width: portraitSize.width,
      height: portraitSize.height
    })

    // User drags headunit to a custom spot, then hot-switches to compact layout (bottom-right anchored)
    // and re-asserts pinned window level on macOS after toggling resizable
    mock.dragTo(900, 420)
    const anchorRight = 900 + portraitSize.width
    const anchorBottom = 420 + portraitSize.height
    mock.opSequence.length = 0
    controller.applyMode({ active: true, layout: 'compact', alwaysOnTop: true })
    const compactSize = minimalWindowSize('compact', 'darwin')
    expect(mock.getBounds()).toEqual({
      x: anchorRight - compactSize.width,
      y: anchorBottom - compactSize.height,
      width: compactSize.width,
      height: compactSize.height
    })
    expect(mock.opSequence).toEqual([
      'setResizable(true)',
      'setResizable(false)',
      'setFullScreenable(false)',
      'setVisibleOnAllWorkspaces(true,fs=true,skip=true)',
      'setAlwaysOnTop(true,floating,1)',
      'moveTop'
    ])

    // Toggle pin off while in minimal mode: lowers level to 0 while keeping skipTransformProcessType=true & visibleOnFullScreen=false
    mock.opSequence.length = 0
    controller.applyMode({ active: true, layout: 'compact', alwaysOnTop: false })
    expect(mock.host.setVisibleOnAllWorkspaces).toHaveBeenLastCalledWith(false, {
      visibleOnFullScreen: false,
      skipTransformProcessType: true
    })
    expect(mock.host.setAlwaysOnTop).toHaveBeenLastCalledWith(false, 'floating', 0)
    expect(mock.opSequence).toEqual([
      'setFullScreenable(false)',
      'setVisibleOnAllWorkspaces(false,fs=false,skip=true)',
      'setAlwaysOnTop(false,floating,0)'
    ])

    // Simulate training end switching immersiveChrome -> false before minimal exits
    controller.setImmersiveChrome(false)
    expect(mock.host.alignWindowButtons).not.toHaveBeenCalled()

    // Exit minimal mode: restores normal bounds, resizable, min size, fullscreenable, Dock-safe workspace, show/focus, and lobby traffic lights
    mock.opSequence.length = 0
    controller.applyMode({ active: false })
    expect(controller.isActive()).toBe(false)
    expect(mock.host.setResizable).toHaveBeenLastCalledWith(true)
    expect(mock.host.setMinimumSize).toHaveBeenLastCalledWith(NORMAL_WINDOW_MIN_SIZE.width, NORMAL_WINDOW_MIN_SIZE.height)
    expect(mock.host.setAlwaysOnTop).toHaveBeenLastCalledWith(false)
    expect(mock.host.setVisibleOnAllWorkspaces).toHaveBeenLastCalledWith(false, {
      visibleOnFullScreen: false,
      skipTransformProcessType: true
    })
    expect(mock.host.setFullScreenable).toHaveBeenLastCalledWith(true)
    expect(mock.host.show).toHaveBeenCalledTimes(1)
    expect(mock.host.focus).toHaveBeenCalledTimes(1)
    expect(mock.opSequence).toEqual([
      'setAlwaysOnTop(false,,)',
      'setVisibleOnAllWorkspaces(false,fs=false,skip=true)',
      'setFullScreenable(true)',
      'setResizable(true)',
      'show',
      'focus',
      'onModeChanged(false)'
    ])
    expect(mock.getBounds()).toEqual(initial)
    expect(mock.host.setWindowButtonVisibility).toHaveBeenLastCalledWith(true)
    expect(mock.host.alignWindowButtons).toHaveBeenCalledTimes(1)

    // Re-entering minimal mode remembers the last dragged bottom-right anchor
    controller.applyMode({ active: true, layout: 'portrait', alwaysOnTop: true })
    expect(mock.getBounds()).toEqual({
      x: anchorRight - portraitSize.width,
      y: anchorBottom - portraitSize.height,
      width: portraitSize.width,
      height: portraitSize.height
    })
  })

  it('defers macOS minimal entry until leave-full-screen completes and preserves pre-fullscreen normal bounds', () => {
    vi.useFakeTimers()
    try {
      const workArea = { x: 0, y: 25, width: 1512, height: 920 }
      const initial = { x: 80, y: 64, width: 1360, height: 850 }
      const mock = createMockHost('darwin', initial, workArea)
      mock.setFullScreenFlag(true)
      const controller = new MinimalWindowController(mock.host)

      controller.applyMode({ active: true, layout: 'portrait', alwaysOnTop: true })
      expect(mock.host.setFullScreen).toHaveBeenCalledWith(false)
      expect(controller.isActive()).toBe(false)
      expect(mock.host.setContentSize).not.toHaveBeenCalled()
      expect(mock.leaveFullScreenListenerCount()).toBe(1)

      // Update desired layout while still waiting for fullscreen exit
      controller.applyMode({ active: true, layout: 'compact', alwaysOnTop: true })
      expect(mock.host.setFullScreen).toHaveBeenCalledTimes(1)

      // Native fullscreen finishes exiting -> applies latest pending compact layout & pins cleanly
      mock.emitLeaveFullScreen()
      expect(controller.isActive()).toBe(true)
      expect(mock.leaveFullScreenListenerCount()).toBe(0)
      const compactSize = minimalWindowSize('compact', 'darwin')
      expect(mock.getBounds().width).toBe(compactSize.width)
      expect(mock.getBounds().height).toBe(compactSize.height)
      expect(mock.host.setAlwaysOnTop).toHaveBeenLastCalledWith(true, 'floating', 1)

      // Exiting minimal restores original pre-fullscreen normal bounds (not fullscreen workArea)
      controller.applyMode({ active: false })
      expect(mock.getBounds()).toEqual(initial)
    } finally {
      vi.useRealTimers()
    }
  })

  it('falls back after FULLSCREEN_EXIT_FALLBACK_MS and cancels pending fullscreen entry when exited or disposed early', () => {
    vi.useFakeTimers()
    try {
      const workArea = { x: 0, y: 25, width: 1512, height: 920 }
      const initial = { x: 80, y: 64, width: 1360, height: 850 }

      // 1. Early cancel before leave-full-screen fires must prevent stale enter
      const mockCancel = createMockHost('darwin', initial, workArea)
      mockCancel.setFullScreenFlag(true)
      const cancelController = new MinimalWindowController(mockCancel.host)
      cancelController.applyMode({ active: true, layout: 'portrait', alwaysOnTop: true })
      expect(mockCancel.leaveFullScreenListenerCount()).toBe(1)
      cancelController.applyMode({ active: false })
      expect(mockCancel.leaveFullScreenListenerCount()).toBe(0)
      mockCancel.emitLeaveFullScreen()
      vi.advanceTimersByTime(FULLSCREEN_EXIT_FALLBACK_MS + 100)
      expect(cancelController.isActive()).toBe(false)
      expect(mockCancel.host.setContentSize).not.toHaveBeenCalled()

      // 2. Fallback timer triggers minimal entry if leave-full-screen never fires
      const mockFallback = createMockHost('darwin', initial, workArea)
      mockFallback.setFullScreenFlag(true)
      const fallbackController = new MinimalWindowController(mockFallback.host)
      fallbackController.applyMode({ active: true, layout: 'portrait', alwaysOnTop: true })
      vi.advanceTimersByTime(FULLSCREEN_EXIT_FALLBACK_MS - 1)
      expect(fallbackController.isActive()).toBe(false)
      vi.advanceTimersByTime(1)
      expect(fallbackController.isActive()).toBe(true)
      expect(mockFallback.leaveFullScreenListenerCount()).toBe(0)
      expect(mockFallback.host.setAlwaysOnTop).toHaveBeenLastCalledWith(true, 'floating', 1)

      // 3. dispose() cancels pending fullscreen timer and listener
      const mockDispose = createMockHost('darwin', initial, workArea)
      mockDispose.setFullScreenFlag(true)
      const disposeController = new MinimalWindowController(mockDispose.host)
      disposeController.applyMode({ active: true, layout: 'portrait', alwaysOnTop: true })
      disposeController.dispose()
      expect(mockDispose.leaveFullScreenListenerCount()).toBe(0)
      vi.advanceTimersByTime(FULLSCREEN_EXIT_FALLBACK_MS + 100)
      expect(disposeController.isActive()).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('handles Windows titleBarOverlay and maximized/fullscreen restoration cleanly', () => {
    const workArea = { x: 0, y: 0, width: 1920, height: 1040 }
    const initial = { x: 100, y: 80, width: 1360, height: 850 }
    const mock = createMockHost('win32', initial, workArea)
    mock.setMaximized(true)
    mock.setFullScreenFlag(true)
    const controller = new MinimalWindowController(mock.host)

    controller.setImmersiveChrome(true)
    expect(mock.host.setTitleBarOverlay).toHaveBeenCalledWith(windowsTitleBarOverlay(true))

    controller.applyMode({ active: true, layout: 'portrait', alwaysOnTop: true })
    expect(mock.host.setFullScreen).toHaveBeenCalledWith(false)
    expect(mock.host.unmaximize).toHaveBeenCalledTimes(1)
    expect(mock.host.setTitleBarOverlay).toHaveBeenLastCalledWith(windowsTitleBarOverlay('minimal'))
    expect(mock.host.setAlwaysOnTop).toHaveBeenLastCalledWith(true, 'floating')
    expect(mock.host.setVisibleOnAllWorkspaces).not.toHaveBeenCalled()
    expect(mock.host.setFullScreenable).not.toHaveBeenCalled()
    expect(mock.host.onceLeaveFullScreen).not.toHaveBeenCalled()

    controller.applyMode({ active: false })
    expect(mock.host.setBounds).toHaveBeenCalledWith(initial)
    expect(mock.host.maximize).toHaveBeenCalledTimes(1)
    expect(mock.host.setTitleBarOverlay).toHaveBeenLastCalledWith(windowsTitleBarOverlay(true))
  })

  it.each(['win32', 'darwin'] as const)('keeps window resizable during setContentSize on enter and A<->B switch (%s), then re-locks resizable=false', (platform) => {
    const workArea = { x: 0, y: 0, width: 1920, height: 1040 }
    const initial = { x: 100, y: 80, width: 1360, height: 850 }
    const mock = createMockHost(platform, initial, workArea)
    const controller = new MinimalWindowController(mock.host)

    // 1. Initial enter minimal (portrait)
    controller.applyMode({ active: true, layout: 'portrait', alwaysOnTop: true })
    expect(mock.callLog).toEqual([
      { op: 'setMinimumSize', resizable: true },
      { op: 'setContentSize', resizable: true },
      { op: 'setPosition', resizable: true },
      { op: 'setResizable(false)', resizable: false }
    ])
    expect(mock.isResizable()).toBe(false)

    // 2. Hot-switch A (portrait) -> B (compact)
    mock.callLog.length = 0
    controller.applyMode({ active: true, layout: 'compact', alwaysOnTop: true })
    expect(mock.callLog).toEqual([
      { op: 'setResizable(true)', resizable: true },
      { op: 'setMinimumSize', resizable: true },
      { op: 'setContentSize', resizable: true },
      { op: 'setPosition', resizable: true },
      { op: 'setResizable(false)', resizable: false }
    ])
    expect(mock.isResizable()).toBe(false)

    // 3. Hot-switch B (compact) -> A (portrait)
    mock.callLog.length = 0
    controller.applyMode({ active: true, layout: 'portrait', alwaysOnTop: true })
    expect(mock.callLog).toEqual([
      { op: 'setResizable(true)', resizable: true },
      { op: 'setMinimumSize', resizable: true },
      { op: 'setContentSize', resizable: true },
      { op: 'setPosition', resizable: true },
      { op: 'setResizable(false)', resizable: false }
    ])
    expect(mock.isResizable()).toBe(false)
  })

  it('restores custom 34-inch 21:9 resized window bounds losslessly after minimal mode and marks transitioning before synthetic resizes', () => {
    const ultrawideWorkArea = { x: 0, y: 25, width: 3440, height: 1415 }
    const customUltrawideBounds = { x: 240, y: 110, width: 2560, height: 1080 }
    const mock = createMockHost('darwin', customUltrawideBounds, ultrawideWorkArea)
    const transitioningSnapshots: boolean[] = []
    const origSetContentSize = mock.host.setContentSize
    mock.host.setContentSize = vi.fn((w: number, h: number) => {
      transitioningSnapshots.push(controller.isMinimalOrTransitioning())
      origSetContentSize(w, h)
    })

    const controller = new MinimalWindowController(mock.host)
    expect(controller.isMinimalOrTransitioning()).toBe(false)

    controller.applyMode({ active: true, layout: 'compact', alwaysOnTop: true })
    expect(transitioningSnapshots).toEqual([true])
    expect(controller.isMinimalOrTransitioning()).toBe(true)

    controller.applyMode({ active: false })
    expect(controller.isMinimalOrTransitioning()).toBe(false)
    expect(mock.getBounds()).toEqual(customUltrawideBounds)
    expect(mock.host.setResizable).toHaveBeenLastCalledWith(true)
    expect(mock.host.setMinimumSize).toHaveBeenLastCalledWith(
      NORMAL_WINDOW_MIN_SIZE.width,
      NORMAL_WINDOW_MIN_SIZE.height
    )
  })
})
