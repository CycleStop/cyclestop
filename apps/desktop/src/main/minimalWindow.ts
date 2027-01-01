import type { EmbeddedWebTheme, MinimalLayout, MinimalWindowMode } from '../shared/contracts'
import { WINDOWS_MINIMAL_CHROME_HEIGHT, windowsTitleBarOverlay } from './windowChrome'

export type WindowBounds = {
  x: number
  y: number
  width: number
  height: number
}

export const NORMAL_WINDOW_MIN_SIZE = { width: 1080, height: 700 } as const
export const FULLSCREEN_EXIT_FALLBACK_MS = 1200
const MINIMAL_EDGE_MARGIN = 24

const MINIMAL_BASE_SIZES: Record<MinimalLayout, { width: number; height: number }> = {
  portrait: { width: 262, height: 392 },
  compact: { width: 344, height: 248 }
}

export function minimalWindowSize(layout: MinimalLayout, platform: string): { width: number; height: number } {
  const base = MINIMAL_BASE_SIZES[layout]
  return {
    width: base.width,
    height: base.height + (platform === 'win32' ? WINDOWS_MINIMAL_CHROME_HEIGHT : 0)
  }
}

export function parseMinimalWindowMode(value: unknown): MinimalWindowMode {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('极简窗口模式参数无效')
  }
  const input = value as Record<string, unknown>
  if (typeof input.active !== 'boolean') {
    throw new TypeError('极简窗口激活状态必须为布尔值')
  }
  if (!input.active) return { active: false }
  if (input.layout !== 'portrait' && input.layout !== 'compact') {
    throw new TypeError('极简窗口布局必须为 portrait 或 compact')
  }
  if (typeof input.alwaysOnTop !== 'boolean') {
    throw new TypeError('极简窗口置顶状态必须为布尔值')
  }
  return { active: true, layout: input.layout, alwaysOnTop: input.alwaysOnTop }
}

export function clampBoundsToWorkArea(bounds: WindowBounds, workArea: WindowBounds): WindowBounds {
  const width = Math.min(bounds.width, Math.max(1, workArea.width))
  const height = Math.min(bounds.height, Math.max(1, workArea.height))
  const maxX = workArea.x + Math.max(0, workArea.width - width)
  const maxY = workArea.y + Math.max(0, workArea.height - height)
  return {
    x: Math.round(Math.max(workArea.x, Math.min(maxX, bounds.x))),
    y: Math.round(Math.max(workArea.y, Math.min(maxY, bounds.y))),
    width: Math.round(width),
    height: Math.round(height)
  }
}

export type MinimalWindowHost = {
  platform: string
  getBounds(): WindowBounds
  getNormalBounds(): WindowBounds
  getWorkArea(bounds: WindowBounds): WindowBounds
  isMaximized(): boolean
  isFullScreen(): boolean
  setFullScreen(flag: boolean): void
  unmaximize(): void
  maximize(): void
  setResizable(resizable: boolean): void
  setMinimumSize(width: number, height: number): void
  setContentSize(width: number, height: number): void
  setPosition(x: number, y: number): void
  setBounds(bounds: WindowBounds): void
  setAlwaysOnTop(flag: boolean, level?: 'floating', relativeLevel?: number): void
  setVisibleOnAllWorkspaces?(
    visible: boolean,
    options?: { visibleOnFullScreen?: boolean; skipTransformProcessType?: boolean }
  ): void
  setFullScreenable?(fullscreenable: boolean): void
  setWindowButtonVisibility?(visible: boolean): void
  alignWindowButtons?(): void
  setTitleBarOverlay?(overlay: { color: string; symbolColor: string; height: number }): void
  moveTop?(): void
  show?(): void
  focus?(): void
  onceLeaveFullScreen?(cb: () => void): (() => void) | void
  onModeChanged?(active: boolean): void
}

type SavedNormalWindow = {
  bounds: WindowBounds
  maximized: boolean
}

type PendingFullScreenEnter = {
  generation: number
  layout: MinimalLayout
  alwaysOnTop: boolean
  savedNormal: SavedNormalWindow
  cleanup: () => void
}

export class MinimalWindowController {
  private active = false
  private transitioning = false
  private layout: MinimalLayout | null = null
  private alwaysOnTop = false
  private immersiveChrome = false
  private theme: EmbeddedWebTheme = 'dark'
  private savedNormal: SavedNormalWindow | null = null
  private lastMinimalAnchor: { right: number; bottom: number } | null = null
  private enterGeneration = 0
  private pendingFullScreenEnter: PendingFullScreenEnter | null = null

  constructor(private readonly host: MinimalWindowHost) {}

  isActive(): boolean {
    return this.active
  }

  isMinimalOrTransitioning(): boolean {
    return this.active || this.transitioning || this.pendingFullScreenEnter !== null
  }

  dispose(): void {
    this.enterGeneration += 1
    this.clearPendingFullScreenEnter()
  }

  setImmersiveChrome(immersive: boolean): void {
    this.immersiveChrome = immersive
    if (this.active) return
    this.applyStandardChrome(immersive)
  }

  setTheme(theme: EmbeddedWebTheme): void {
    this.theme = theme
    if (this.active || this.immersiveChrome) return
    this.applyStandardChrome(false)
  }

  applyMode(mode: MinimalWindowMode): void {
    if (!mode.active) {
      this.exitMinimal()
      return
    }
    this.enterOrUpdateMinimal(mode.layout, mode.alwaysOnTop)
  }

  private clearPendingFullScreenEnter(): void {
    const pending = this.pendingFullScreenEnter
    this.pendingFullScreenEnter = null
    pending?.cleanup()
  }

  private applyStandardChrome(immersive: boolean): void {
    if (this.host.platform === 'darwin') {
      this.host.setWindowButtonVisibility?.(!immersive)
      if (!immersive) this.host.alignWindowButtons?.()
    } else if (this.host.platform === 'win32') {
      this.host.setTitleBarOverlay?.(windowsTitleBarOverlay(immersive, this.theme))
    }
  }

  private applyPinned(pinned: boolean): void {
    if (this.host.platform === 'darwin') {
      this.host.setFullScreenable?.(!this.active)
      this.host.setVisibleOnAllWorkspaces?.(pinned, {
        visibleOnFullScreen: pinned,
        skipTransformProcessType: true
      })
      this.host.setAlwaysOnTop(pinned, 'floating', pinned ? 1 : 0)
      if (pinned) this.host.moveTop?.()
    } else {
      this.host.setAlwaysOnTop(pinned, 'floating')
    }
  }

  private completeEnterMinimal(layout: MinimalLayout, alwaysOnTop: boolean, savedNormal: SavedNormalWindow): void {
    const size = minimalWindowSize(layout, this.host.platform)
    this.savedNormal = savedNormal

    const workArea = this.host.getWorkArea(savedNormal.bounds)
    const rawX = this.lastMinimalAnchor
      ? this.lastMinimalAnchor.right - size.width
      : workArea.x + workArea.width - size.width - MINIMAL_EDGE_MARGIN
    const rawY = this.lastMinimalAnchor
      ? this.lastMinimalAnchor.bottom - size.height
      : workArea.y + workArea.height - size.height - MINIMAL_EDGE_MARGIN
    const next = clampBoundsToWorkArea({ x: rawX, y: rawY, width: size.width, height: size.height }, workArea)

    this.transitioning = true
    try {
      if (this.host.platform === 'darwin') {
        this.host.setWindowButtonVisibility?.(false)
      } else if (this.host.platform === 'win32') {
        this.host.setTitleBarOverlay?.(windowsTitleBarOverlay('minimal'))
      }

      this.host.setMinimumSize(size.width, size.height)
      this.host.setContentSize(size.width, size.height)
      this.host.setPosition(next.x, next.y)
      this.host.setResizable(false)

      this.active = true
      this.layout = layout
      this.alwaysOnTop = alwaysOnTop
      this.applyPinned(alwaysOnTop)
      this.host.onModeChanged?.(true)
    } finally {
      this.transitioning = false
    }
  }

  private enterOrUpdateMinimal(layout: MinimalLayout, alwaysOnTop: boolean): void {
    const size = minimalWindowSize(layout, this.host.platform)
    if (!this.active) {
      if (
        this.host.platform === 'darwin' &&
        this.host.isFullScreen() &&
        typeof this.host.onceLeaveFullScreen === 'function'
      ) {
        if (this.pendingFullScreenEnter) {
          this.pendingFullScreenEnter.layout = layout
          this.pendingFullScreenEnter.alwaysOnTop = alwaysOnTop
          return
        }
        const generation = ++this.enterGeneration
        const normalBounds = this.host.getNormalBounds()
        const savedBounds =
          normalBounds.width > 0 && normalBounds.height > 0 ? normalBounds : this.host.getBounds()
        const savedNormal: SavedNormalWindow = { bounds: savedBounds, maximized: false }
        let settled = false
        const settle = () => {
          if (settled) return
          settled = true
          const pending = this.pendingFullScreenEnter
          if (!pending || pending.generation !== generation) return
          this.clearPendingFullScreenEnter()
          this.completeEnterMinimal(pending.layout, pending.alwaysOnTop, pending.savedNormal)
        }
        const offLeave = this.host.onceLeaveFullScreen(settle)
        const timer = setTimeout(settle, FULLSCREEN_EXIT_FALLBACK_MS)
        timer.unref?.()
        this.pendingFullScreenEnter = {
          generation,
          layout,
          alwaysOnTop,
          savedNormal,
          cleanup: () => {
            clearTimeout(timer)
            offLeave?.()
          }
        }
        this.host.setFullScreen(false)
        return
      }

      if (this.host.isFullScreen()) this.host.setFullScreen(false)
      const maximized = this.host.isMaximized()
      const rawNormal = maximized ? this.host.getNormalBounds() : null
      const savedBounds =
        rawNormal && rawNormal.width > 0 && rawNormal.height > 0
          ? rawNormal
          : this.host.getBounds()
      this.transitioning = true
      try {
        if (maximized) this.host.unmaximize()
      } finally {
        this.transitioning = false
      }
      this.completeEnterMinimal(layout, alwaysOnTop, { bounds: savedBounds, maximized })
      return
    }

    const current = this.host.getBounds()
    this.lastMinimalAnchor = { right: current.x + current.width, bottom: current.y + current.height }

    let layoutChanged = false
    if (this.layout !== layout) {
      const workArea = this.host.getWorkArea(current)
      const next = clampBoundsToWorkArea({
        x: this.lastMinimalAnchor.right - size.width,
        y: this.lastMinimalAnchor.bottom - size.height,
        width: size.width,
        height: size.height
      }, workArea)
      this.transitioning = true
      try {
        this.host.setResizable(true)
        this.host.setMinimumSize(size.width, size.height)
        this.host.setContentSize(size.width, size.height)
        this.host.setPosition(next.x, next.y)
        this.host.setResizable(false)
        this.layout = layout
        layoutChanged = true
      } finally {
        this.transitioning = false
      }
    }

    const pinnedChanged = this.alwaysOnTop !== alwaysOnTop
    if (pinnedChanged) {
      this.alwaysOnTop = alwaysOnTop
    }
    if (pinnedChanged || (layoutChanged && this.host.platform === 'darwin')) {
      this.applyPinned(this.alwaysOnTop)
    }
  }

  private exitMinimal(): void {
    this.enterGeneration += 1
    this.clearPendingFullScreenEnter()
    if (!this.active) return
    const current = this.host.getBounds()
    this.lastMinimalAnchor = { right: current.x + current.width, bottom: current.y + current.height }

    this.transitioning = true
    try {
      this.host.setAlwaysOnTop(false)
      if (this.host.platform === 'darwin') {
        this.host.setVisibleOnAllWorkspaces?.(false, {
          visibleOnFullScreen: false,
          skipTransformProcessType: true
        })
        this.host.setFullScreenable?.(true)
      }
      this.host.setResizable(true)
      this.host.setMinimumSize(NORMAL_WINDOW_MIN_SIZE.width, NORMAL_WINDOW_MIN_SIZE.height)

      const saved = this.savedNormal
      if (saved) {
        const workArea = this.host.getWorkArea(saved.bounds)
        const restored = clampBoundsToWorkArea(saved.bounds, workArea)
        this.host.setBounds(restored)
        if (saved.maximized) this.host.maximize()
      }

      this.active = false
      this.layout = null
      this.alwaysOnTop = false
      this.savedNormal = null
      this.applyStandardChrome(this.immersiveChrome)
      this.host.show?.()
      this.host.focus?.()
      this.host.onModeChanged?.(false)
    } finally {
      this.transitioning = false
    }
  }
}
