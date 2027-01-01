import { readFileSync } from 'node:fs'
import { NORMAL_WINDOW_MIN_SIZE, clampBoundsToWorkArea, type WindowBounds } from './minimalWindow'
import { object, readLocalJson, writeLocalJson } from './localJson'

export const DEFAULT_TRAINING_WINDOW_SIZE = { width: 1360, height: 860 } as const
export const WINDOW_BOUNDS_DEBOUNCE_MS = 350

export type PersistedWindowState = {
  version: 1
  bounds: WindowBounds
  isMaximized: boolean
}

export type DisplayWorkAreaLike = {
  workArea: WindowBounds
}

export type ResolvedInitialWindowBounds = {
  bounds: WindowBounds
  hasExplicitPosition: boolean
  isMaximized: boolean
  restoredFromSaved: boolean
}

function isFinitePositive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

export function isValidWindowBounds(value: unknown): value is WindowBounds {
  const input = object(value)
  if (!input) return false
  return (
    isFiniteNumber(input.x) &&
    isFiniteNumber(input.y) &&
    isFinitePositive(input.width) &&
    isFinitePositive(input.height)
  )
}

export function parsePersistedWindowState(raw: unknown): PersistedWindowState | null {
  const input = object(raw)
  if (!input) return null
  if (input.version !== undefined && input.version !== 1) return null
  if (!isValidWindowBounds(input.bounds)) return null
  const isMaximized = typeof input.isMaximized === 'boolean' ? input.isMaximized : false
  return {
    version: 1,
    bounds: {
      x: Math.round(input.bounds.x),
      y: Math.round(input.bounds.y),
      width: Math.round(input.bounds.width),
      height: Math.round(input.bounds.height)
    },
    isMaximized
  }
}

export async function readWindowBoundsState(filePath: string): Promise<PersistedWindowState | null> {
  return parsePersistedWindowState(await readLocalJson(filePath))
}

export function readWindowBoundsStateSync(filePath: string): PersistedWindowState | null {
  try {
    return parsePersistedWindowState(JSON.parse(readFileSync(filePath, 'utf8')))
  } catch {
    return null
  }
}

export async function writeWindowBoundsState(filePath: string, state: PersistedWindowState): Promise<void> {
  await writeLocalJson(filePath, state)
}

function intersectionRect(a: WindowBounds, b: WindowBounds): { width: number; height: number; area: number } {
  const left = Math.max(a.x, b.x)
  const top = Math.max(a.y, b.y)
  const right = Math.min(a.x + a.width, b.x + b.width)
  const bottom = Math.min(a.y + a.height, b.y + b.height)
  const width = Math.max(0, right - left)
  const height = Math.max(0, bottom - top)
  return { width, height, area: width * height }
}

function findBestVisibleWorkArea(
  savedBounds: WindowBounds,
  displays: readonly DisplayWorkAreaLike[]
): WindowBounds | null {
  const minVisibleWidth = Math.min(200, Math.max(64, savedBounds.width * 0.35))
  const minVisibleHeight = Math.min(120, Math.max(48, savedBounds.height * 0.35))
  let bestArea = 0
  let bestWorkArea: WindowBounds | null = null

  for (const display of displays) {
    const wa = display?.workArea
    if (!isValidWindowBounds(wa)) continue
    const overlap = intersectionRect(savedBounds, wa)
    if (overlap.width < minVisibleWidth || overlap.height < minVisibleHeight) continue
    // Ensure the top chrome strip stays reachable on this display rather than buried above it.
    const topBarVisible = savedBounds.y >= wa.y - 24 && savedBounds.y < wa.y + wa.height - 40
    if (!topBarVisible) continue
    if (overlap.area > bestArea) {
      bestArea = overlap.area
      bestWorkArea = wa
    }
  }

  return bestWorkArea
}

function centerSizeInWorkArea(
  size: { width: number; height: number },
  workArea: WindowBounds
): WindowBounds {
  const width = Math.round(Math.min(size.width, Math.max(1, workArea.width)))
  const height = Math.round(Math.min(size.height, Math.max(1, workArea.height)))
  const x = Math.round(workArea.x + Math.max(0, (workArea.width - width) / 2))
  const y = Math.round(workArea.y + Math.max(0, (workArea.height - height) / 2))
  return { x, y, width, height }
}

export function resolveInitialWindowBounds(params: {
  saved: PersistedWindowState | null
  displays: readonly DisplayWorkAreaLike[]
  primaryWorkArea: WindowBounds
  defaultSize?: { width: number; height: number }
  minSize?: { width: number; height: number }
}): ResolvedInitialWindowBounds {
  const defaultSize = params.defaultSize ?? DEFAULT_TRAINING_WINDOW_SIZE
  const minSize = params.minSize ?? NORMAL_WINDOW_MIN_SIZE
  const fallbackWorkArea: WindowBounds = isValidWindowBounds(params.primaryWorkArea)
    ? params.primaryWorkArea
    : { x: 0, y: 0, width: defaultSize.width, height: defaultSize.height }

  if (!params.saved) {
    const fitted = centerSizeInWorkArea(defaultSize, fallbackWorkArea)
    return {
      bounds: fitted,
      hasExplicitPosition: false,
      isMaximized: false,
      restoredFromSaved: false
    }
  }

  const savedBounds = params.saved.bounds
  const matchedWorkArea = findBestVisibleWorkArea(savedBounds, params.displays)
  const targetWorkArea = matchedWorkArea ?? fallbackWorkArea

  const effectiveMinW = Math.min(minSize.width, Math.max(1, targetWorkArea.width))
  const effectiveMinH = Math.min(minSize.height, Math.max(1, targetWorkArea.height))
  const clampedWidth = Math.round(
    Math.min(targetWorkArea.width, Math.max(effectiveMinW, savedBounds.width))
  )
  const clampedHeight = Math.round(
    Math.min(targetWorkArea.height, Math.max(effectiveMinH, savedBounds.height))
  )

  const resolvedBounds = matchedWorkArea
    ? clampBoundsToWorkArea(
        { x: savedBounds.x, y: savedBounds.y, width: clampedWidth, height: clampedHeight },
        targetWorkArea
      )
    : centerSizeInWorkArea({ width: clampedWidth, height: clampedHeight }, targetWorkArea)

  return {
    bounds: resolvedBounds,
    hasExplicitPosition: true,
    isMaximized: params.saved.isMaximized,
    restoredFromSaved: true
  }
}

export type WindowBoundsHost = {
  isDestroyed(): boolean
  isMinimized(): boolean
  isMaximized(): boolean
  isFullScreen(): boolean
  getBounds(): WindowBounds
  getNormalBounds(): WindowBounds
  on(event: 'resize' | 'move' | 'maximize' | 'unmaximize' | 'close', listener: () => void): unknown
  removeListener?(event: 'resize' | 'move' | 'maximize' | 'unmaximize' | 'close', listener: () => void): unknown
}

export class WindowBoundsPersistenceController {
  private timer: ReturnType<typeof setTimeout> | null = null
  private lastState: PersistedWindowState | null = null
  private dirty = false
  private disposed = false
  private readonly minSize: { width: number; height: number }
  private readonly debounceMs: number
  private readonly writeState: (state: PersistedWindowState) => Promise<void>

  private readonly onGeometryChange = (): void => {
    this.captureAndSchedule()
  }

  private readonly onClose = (): void => {
    this.captureState()
    void this.flush()
  }

  constructor(private readonly options: {
    host: WindowBoundsHost
    initialState?: PersistedWindowState | null
    shouldIgnore: () => boolean
    writeState: (state: PersistedWindowState) => Promise<void>
    minSize?: { width: number; height: number }
    debounceMs?: number
  }) {
    this.lastState = options.initialState ?? null
    this.minSize = options.minSize ?? NORMAL_WINDOW_MIN_SIZE
    this.debounceMs = options.debounceMs ?? WINDOW_BOUNDS_DEBOUNCE_MS
    this.writeState = options.writeState

    options.host.on('resize', this.onGeometryChange)
    options.host.on('move', this.onGeometryChange)
    options.host.on('maximize', this.onGeometryChange)
    options.host.on('unmaximize', this.onGeometryChange)
    options.host.on('close', this.onClose)
  }

  getLastCapturedState(): PersistedWindowState | null {
    return this.lastState
      ? {
          version: 1,
          bounds: { ...this.lastState.bounds },
          isMaximized: this.lastState.isMaximized
        }
      : null
  }

  private captureState(): boolean {
    if (this.disposed) return false
    const { host, shouldIgnore } = this.options
    if (host.isDestroyed() || shouldIgnore()) return false
    if (host.isMinimized() || host.isFullScreen()) return false

    const maximized = host.isMaximized()
    const rawCandidate = maximized ? host.getNormalBounds() : host.getBounds()
    const validCandidate =
      isValidWindowBounds(rawCandidate) &&
      rawCandidate.width >= this.minSize.width &&
      rawCandidate.height >= this.minSize.height
        ? {
            x: Math.round(rawCandidate.x),
            y: Math.round(rawCandidate.y),
            width: Math.round(rawCandidate.width),
            height: Math.round(rawCandidate.height)
          }
        : null

    const bounds = validCandidate ?? (maximized ? this.lastState?.bounds ?? null : null)
    if (!bounds) return false

    const next: PersistedWindowState = {
      version: 1,
      bounds,
      isMaximized: maximized
    }
    const prev = this.lastState
    if (
      prev &&
      prev.isMaximized === next.isMaximized &&
      prev.bounds.x === next.bounds.x &&
      prev.bounds.y === next.bounds.y &&
      prev.bounds.width === next.bounds.width &&
      prev.bounds.height === next.bounds.height
    ) {
      return false
    }
    this.lastState = next
    this.dirty = true
    return true
  }

  private captureAndSchedule(): void {
    if (!this.captureState()) return
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = null
      void this.flush()
    }, this.debounceMs)
    this.timer.unref?.()
  }

  async flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    if (!this.dirty || !this.lastState) return
    this.dirty = false
    const snapshot: PersistedWindowState = {
      version: 1,
      bounds: { ...this.lastState.bounds },
      isMaximized: this.lastState.isMaximized
    }
    try {
      await this.writeState(snapshot)
    } catch {
      // Best-effort persistence: never disrupt window lifecycle on disk failure.
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    const { host } = this.options
    host.removeListener?.('resize', this.onGeometryChange)
    host.removeListener?.('move', this.onGeometryChange)
    host.removeListener?.('maximize', this.onGeometryChange)
    host.removeListener?.('unmaximize', this.onGeometryChange)
    host.removeListener?.('close', this.onClose)
  }
}
