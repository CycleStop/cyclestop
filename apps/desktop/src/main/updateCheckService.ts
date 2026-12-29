import { sessionSource } from '../shared/buildIdentity'
import {
  compareSemver,
  DEFAULT_DESKTOP_DIST_ORIGIN,
  DEFAULT_DESKTOP_RELEASE_CHANNEL,
  isCleanHttpsDistributionUrl,
  isDesktopReleaseChannel,
  isValidSemver,
  parseDesktopReleaseManifest,
  type DesktopReleaseChannel,
  type DesktopTargetKey,
  type UpdateCheckErrorCode,
  type UpdateCheckState,
  type UpdateDownloadMode
} from '../shared/desktopReleaseContract'
import { validatePlatformOrigin } from './externalLinks'

export const UPDATE_STARTUP_DELAY_MS = 10_000
export const UPDATE_MANUAL_DEBOUNCE_MS = 3_000
export const UPDATE_REQUEST_TIMEOUT_MS = 5_000

export type UpdateCheckLogger = {
  info(event: string, fields?: Record<string, unknown>): void
  warn(event: string, fields?: Record<string, unknown>): void
}

export type UpdateCheckServiceOptions = {
  currentVersion: string
  platformTarget?: string
  distOrigin?: string
  channel?: string
  allowLoopback?: boolean
  startupDelayMs?: number
  manualDebounceMs?: number
  requestTimeoutMs?: number
  fetchImpl?: typeof fetch
  readDismissedVersion?: () => Promise<string | null>
  writeDismissedVersion?: (version: string | null) => Promise<void>
  openDownloadPage: () => Promise<void>
  openExternalUrl: (url: string) => Promise<void>
  publish?: (state: UpdateCheckState) => void
  logger?: UpdateCheckLogger
  nowMs?: () => number
}

export function resolveDesktopReleaseChannel(raw?: string): DesktopReleaseChannel {
  const trimmed = raw?.trim()
  if (trimmed && isDesktopReleaseChannel(trimmed)) return trimmed
  return DEFAULT_DESKTOP_RELEASE_CHANNEL
}

export function resolveDesktopDistOrigin(
  raw: string | undefined,
  allowLoopback = false,
  logger?: UpdateCheckLogger
): URL {
  const candidate = raw?.trim()
  if (!candidate) return new URL(DEFAULT_DESKTOP_DIST_ORIGIN)
  try {
    return validatePlatformOrigin(candidate, allowLoopback)
  } catch {
    logger?.warn('update.invalid_dist_origin', { fallback: DEFAULT_DESKTOP_DIST_ORIGIN })
    return new URL(DEFAULT_DESKTOP_DIST_ORIGIN)
  }
}

export function isTrustedDirectDownloadUrl(
  value: unknown,
  trustedDistOrigin: URL,
  allowLoopback = false
): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 1024) return false
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    return false
  }
  if (parsed.username !== '' || parsed.password !== '' || parsed.hash !== '') return false
  if (parsed.origin !== trustedDistOrigin.origin) return false
  if (parsed.protocol === 'https:') return isCleanHttpsDistributionUrl(value)
  return allowLoopback && parsed.protocol === 'http:' && trustedDistOrigin.protocol === 'http:'
}

function classifyFetchError(error: unknown, timedOut: boolean): UpdateCheckErrorCode {
  if (timedOut) return 'TIMEOUT'
  if (error && typeof error === 'object') {
    const name = 'name' in error ? String(error.name) : ''
    const code = 'code' in error ? String(error.code) : ''
    if (name === 'TimeoutError' || name === 'AbortError' || code === 'ETIMEDOUT') {
      return 'TIMEOUT'
    }
  }
  return 'OFFLINE'
}

function cloneState(state: UpdateCheckState): UpdateCheckState {
  return {
    ...state,
    available: state.available
      ? { ...state.available, releaseNotes: [...state.available.releaseNotes] }
      : null
  }
}

export class UpdateCheckService {
  private readonly currentVersion: string
  private readonly platformTarget: string
  private readonly trustedDistOrigin: URL
  private readonly channel: DesktopReleaseChannel
  private readonly allowLoopback: boolean
  private readonly startupDelayMs: number
  private readonly manualDebounceMs: number
  private readonly requestTimeoutMs: number
  private readonly fetchImpl: typeof fetch
  private readonly readDismissedVersion?: () => Promise<string | null>
  private readonly writeDismissedVersion?: (version: string | null) => Promise<void>
  private readonly openDownloadPage: () => Promise<void>
  private readonly openExternalUrl: (url: string) => Promise<void>
  private readonly publish?: (state: UpdateCheckState) => void
  private readonly logger?: UpdateCheckLogger
  private readonly nowMs: () => number

  private state: UpdateCheckState
  private verifiedDownloadUrl: string | null = null
  private startupTimer: ReturnType<typeof setTimeout> | null = null
  private inFlight: Promise<UpdateCheckState> | null = null
  private activeAbort: AbortController | null = null
  private lastManualCompletedAt: number | null = null
  private stopped = false

  constructor(options: UpdateCheckServiceOptions) {
    this.currentVersion = isValidSemver(options.currentVersion) ? options.currentVersion : '0.0.0'
    this.platformTarget = options.platformTarget ?? `${process.platform}-${process.arch}`
    this.allowLoopback = options.allowLoopback ?? false
    this.logger = options.logger
    this.trustedDistOrigin = resolveDesktopDistOrigin(options.distOrigin, this.allowLoopback, this.logger)
    this.channel = resolveDesktopReleaseChannel(options.channel)
    this.startupDelayMs = options.startupDelayMs ?? UPDATE_STARTUP_DELAY_MS
    this.manualDebounceMs = options.manualDebounceMs ?? UPDATE_MANUAL_DEBOUNCE_MS
    this.requestTimeoutMs = options.requestTimeoutMs ?? UPDATE_REQUEST_TIMEOUT_MS
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch
    this.readDismissedVersion = options.readDismissedVersion
    this.writeDismissedVersion = options.writeDismissedVersion
    this.openDownloadPage = options.openDownloadPage
    this.openExternalUrl = options.openExternalUrl
    this.publish = options.publish
    this.nowMs = options.nowMs ?? (() => Date.now())

    this.state = {
      currentVersion: this.currentVersion,
      platformTarget: this.platformTarget,
      channel: this.channel,
      status: 'idle',
      lastCheckedAt: null,
      dismissedVersion: null,
      available: null
    }
  }

  private emit(): void {
    this.publish?.(cloneState(this.state))
  }

  private async syncDismissedFromStore(): Promise<string | null> {
    if (!this.readDismissedVersion) return this.state.dismissedVersion
    try {
      const stored = await this.readDismissedVersion()
      const normalized = stored && isValidSemver(stored) ? stored : null
      this.state.dismissedVersion = normalized
      return normalized
    } catch {
      return this.state.dismissedVersion
    }
  }

  scheduleStartupCheck(): void {
    if (this.stopped || this.startupTimer) return
    this.startupTimer = setTimeout(() => {
      this.startupTimer = null
      if (!this.stopped) {
        void this.runCheck('auto').catch(() => undefined)
      }
    }, this.startupDelayMs)
    this.startupTimer.unref?.()
  }

  stop(): void {
    this.stopped = true
    if (this.startupTimer) {
      clearTimeout(this.startupTimer)
      this.startupTimer = null
    }
    if (this.activeAbort) {
      this.activeAbort.abort()
      this.activeAbort = null
    }
  }

  async getState(): Promise<UpdateCheckState> {
    await this.syncDismissedFromStore()
    return cloneState(this.state)
  }

  async refreshDismissedVersion(): Promise<UpdateCheckState> {
    const prev = this.state.dismissedVersion
    const next = await this.syncDismissedFromStore()
    if (next !== prev) {
      this.emit()
    }
    return cloneState(this.state)
  }

  async checkNow(): Promise<UpdateCheckState> {
    if (this.stopped) return cloneState(this.state)
    if (this.inFlight) return this.inFlight
    const now = this.nowMs()
    if (
      this.lastManualCompletedAt !== null &&
      now - this.lastManualCompletedAt < this.manualDebounceMs
    ) {
      await this.syncDismissedFromStore()
      return cloneState(this.state)
    }
    return this.runCheck('manual')
  }

  async dismissVersion(version: string): Promise<UpdateCheckState> {
    if (!isValidSemver(version)) {
      throw new Error('INVALID_UPDATE_VERSION')
    }
    if (this.writeDismissedVersion) {
      await this.writeDismissedVersion(version)
    }
    this.state = {
      ...this.state,
      dismissedVersion: version
    }
    this.emit()
    return cloneState(this.state)
  }

  async openDownload(mode: UpdateDownloadMode): Promise<void> {
    if (mode === 'page') {
      await this.openDownloadPage()
      return
    }
    if (mode === 'direct') {
      const targetUrl = this.verifiedDownloadUrl
      if (!targetUrl || !isTrustedDirectDownloadUrl(targetUrl, this.trustedDistOrigin, this.allowLoopback)) {
        throw new Error('UPDATE_DOWNLOAD_UNAVAILABLE')
      }
      await this.openExternalUrl(targetUrl)
      return
    }
    throw new Error('INVALID_UPDATE_DOWNLOAD_MODE')
  }

  private async runCheck(trigger: 'auto' | 'manual'): Promise<UpdateCheckState> {
    if (this.inFlight) return this.inFlight
    const task = this.executeCheck(trigger)
    this.inFlight = task
    try {
      return await task
    } finally {
      if (this.inFlight === task) {
        this.inFlight = null
      }
      if (trigger === 'manual') {
        this.lastManualCompletedAt = this.nowMs()
      }
    }
  }

  private async executeCheck(trigger: 'auto' | 'manual'): Promise<UpdateCheckState> {
    await this.syncDismissedFromStore()
    if (this.stopped) return cloneState(this.state)

    const previousState = cloneState(this.state)
    if (trigger === 'manual') {
      this.state = {
        ...this.state,
        status: 'checking',
        errorCode: undefined
      }
      this.emit()
    }

    const latestUrl = new URL(`/${sessionSource}/channels/${this.channel}/latest.json`, this.trustedDistOrigin).href
    const controller = new AbortController()
    this.activeAbort = controller
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort(new DOMException('Update check timed out', 'TimeoutError'))
    }, this.requestTimeoutMs)
    timer.unref?.()

    const signal =
      typeof AbortSignal.any === 'function' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.any([controller.signal, AbortSignal.timeout(this.requestTimeoutMs)])
        : controller.signal

    const handleFailure = (errorCode: UpdateCheckErrorCode, detail?: string): UpdateCheckState => {
      if (trigger === 'auto') {
        this.logger?.info('update.check_skipped', {
          reason: errorCode,
          channel: this.channel,
          platformTarget: this.platformTarget,
          ...(detail ? { detail } : {})
        })
        // Never surface alarming errors or popups on silent background check
        this.state = {
          ...previousState,
          dismissedVersion: this.state.dismissedVersion
        }
        return cloneState(this.state)
      }

      this.logger?.info('update.check_failed', {
        reason: errorCode,
        channel: this.channel,
        platformTarget: this.platformTarget,
        ...(detail ? { detail } : {})
      })
      this.state = {
        ...this.state,
        status: 'error',
        lastCheckedAt: new Date(this.nowMs()).toISOString(),
        errorCode
      }
      this.emit()
      return cloneState(this.state)
    }

    let response: Response
    try {
      response = await this.fetchImpl(latestUrl, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        cache: 'no-store',
        signal
      })
    } catch (error) {
      if (this.stopped) return cloneState(this.state)
      return handleFailure(classifyFetchError(error, timedOut))
    } finally {
      clearTimeout(timer)
      if (this.activeAbort === controller) {
        this.activeAbort = null
      }
    }

    if (this.stopped) return cloneState(this.state)
    if (!response.ok) {
      return handleFailure('UNAVAILABLE', `http_${response.status}`)
    }

    let rawJson: unknown
    try {
      rawJson = await response.json()
    } catch {
      return handleFailure('INVALID_MANIFEST', 'invalid_json')
    }

    const manifest = parseDesktopReleaseManifest(rawJson)
    if (!manifest || manifest.channel !== this.channel) {
      return handleFailure('INVALID_MANIFEST', 'schema_or_channel_mismatch')
    }

    const checkedAt = new Date(this.nowMs()).toISOString()
    const targetEntry = manifest.artifacts[this.platformTarget as DesktopTargetKey]

    if (!targetEntry || targetEntry.status !== 'available') {
      this.verifiedDownloadUrl = null
      this.state = {
        ...this.state,
        status: 'up_to_date',
        lastCheckedAt: checkedAt,
        available: null,
        errorCode: undefined
      }
      this.emit()
      return cloneState(this.state)
    }

    if (!isTrustedDirectDownloadUrl(targetEntry.url, this.trustedDistOrigin, this.allowLoopback)) {
      this.verifiedDownloadUrl = null
      return handleFailure('INVALID_MANIFEST', 'untrusted_download_origin')
    }

    const hasUpdate = compareSemver(targetEntry.version, this.currentVersion) > 0
    if (!hasUpdate) {
      this.verifiedDownloadUrl = null
      this.state = {
        ...this.state,
        status: 'up_to_date',
        lastCheckedAt: checkedAt,
        available: null,
        errorCode: undefined
      }
      this.emit()
      return cloneState(this.state)
    }

    const recommended = Boolean(
      manifest.minSupportedVersion && compareSemver(this.currentVersion, manifest.minSupportedVersion) < 0
    )
    this.verifiedDownloadUrl = targetEntry.url
    this.state = {
      ...this.state,
      status: 'update_available',
      lastCheckedAt: checkedAt,
      available: {
        version: targetEntry.version,
        publishedAt: targetEntry.publishedAt,
        sizeBytes: targetEntry.sizeBytes,
        sha256: targetEntry.sha256,
        signingState: targetEntry.signingState,
        releaseNotes: [...manifest.releaseNotes],
        fileName: targetEntry.fileName,
        recommended
      },
      errorCode: undefined
    }
    this.logger?.info('update.available', {
      currentVersion: this.currentVersion,
      availableVersion: targetEntry.version,
      channel: this.channel,
      platformTarget: this.platformTarget,
      signingState: targetEntry.signingState,
      recommended
    })
    this.emit()
    return cloneState(this.state)
  }
}
