import { platformOriginDefault, buildIdentity } from '../shared/buildIdentity'
import * as electron from 'electron'
import { BrowserWindow, WebContentsView, type BrowserWindowConstructorOptions } from 'electron'
import type {
  EmbeddedShellContextSnapshot,
  EmbeddedWebShowRequest,
  EmbeddedWebStatus,
  EmbeddedWebTab,
  EmbeddedWebTheme
} from '../shared/contracts'
import { EMBEDDED_WEB_PARTITION } from './embeddedWebSession'
import { ASSISTANT_CLIENT_ENABLED } from '../shared/featureFlags'

export const EMBEDDED_WEB_LEFT_RAIL_WIDTH = 54
export const EMBEDDED_WEB_TOP_CHROME_HEIGHT = 32
export const EMBEDDED_WEB_TOPBAR_HEIGHT = EMBEDDED_WEB_TOP_CHROME_HEIGHT
export const EMBEDDED_WEB_MAX_RIGHT_INSET = 720
export const CAPTURE_PAGE_TIMEOUT_MS = 30
export const DEFAULT_EMBEDDED_PLATFORM_ORIGIN = platformOriginDefault

export const EMBEDDED_OAUTH_POPUP_BOUNDS = {
  width: 420,
  height: 640,
  minWidth: 380,
  minHeight: 500
} as const

export const EMBEDDED_OAUTH_POPUP_BACKGROUND_COLOR = '#1f2030'

// Purely cosmetic, zero-script CSS for Intervals.icu OAuth login/consent pages
// so the outer Vuetify viewport matches the #1f2030 card without black gutters.
export const EMBEDDED_OAUTH_POPUP_COSMETIC_CSS = `
html,
body,
.v-application,
.v-application--wrap,
.v-main,
.v-main__wrap {
  background: #1f2030 !important;
  background-color: #1f2030 !important;
}
html,
body {
  margin: 0 !important;
  padding: 0 !important;
  overflow-x: hidden !important;
  overflow-y: auto !important;
}
.v-application--wrap {
  min-height: 100vh !important;
}
.v-main {
  width: 100% !important;
  padding: 0 !important;
}
.v-main__wrap {
  display: flex !important;
  flex-direction: column !important;
  justify-content: safe center !important;
  align-items: center !important;
  min-height: 100vh !important;
  box-sizing: border-box !important;
}
.v-main__wrap > .container {
  width: 100% !important;
  max-width: 420px !important;
  margin-left: auto !important;
  margin-right: auto !important;
  padding: 8px 12px !important;
  box-sizing: border-box !important;
}
.v-main__wrap .v-card {
  margin-left: auto !important;
  margin-right: auto !important;
  box-shadow: none !important;
}
`.trim()

export const EMBEDDED_LEGAL_PREVIEW_BOUNDS = {
  width: 780,
  height: 720,
  minWidth: 520,
  minHeight: 520
} as const

const ALLOWED_EMBEDDED_OAUTH_ORIGINS = new Set<string>(buildIdentity?.externalOrigins ?? ['https://example.invalid'])

export const EMBEDDED_WEB_DEFAULT_ROUTES: Readonly<Record<EmbeddedWebTab, string>> = {
  calendar: '/performance/calendar',
  activities: '/performance/activitys',
  performance: '/performance/athlete-profile',
  me: '/me/data-sources',
  training: '/performance/calendar',
  assistant: '/assistant'
}

const ALLOWED_TABS = new Set<string>(
  ASSISTANT_CLIENT_ENABLED
    ? ['calendar', 'activities', 'performance', 'me', 'training', 'assistant']
    : ['calendar', 'activities', 'performance', 'me', 'training']
)
const ALLOWED_THEMES = new Set<string>(['light', 'dark'])
const HEX_BACKGROUND_RE = /^#[0-9a-fA-F]{6}$/
export const EMBEDDED_WEB_DEFAULT_LIGHT_BG = '#F6F5F0'
export const EMBEDDED_WEB_DEFAULT_DARK_BG = '#0F1218'

export function resolveEmbeddedWebBackgroundColor(
  theme: EmbeddedWebTheme,
  backgroundColor?: string | null
): string {
  if (typeof backgroundColor === 'string' && HEX_BACKGROUND_RE.test(backgroundColor)) {
    return backgroundColor
  }
  return theme === 'dark' ? EMBEDDED_WEB_DEFAULT_DARK_BG : EMBEDDED_WEB_DEFAULT_LIGHT_BG
}
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/
const PROTOCOL_PREFIX_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/
const MAX_SUB_PATH_LENGTH = 1024
const MAX_EXTERNAL_URL_LENGTH = 2048

// Chromium net_error_list.h offline / connectivity error codes.
const OFFLINE_NET_ERROR_CODES = new Set<number>([
  -7,   // ERR_TIMED_OUT
  -21,  // ERR_NETWORK_CHANGED
  -100, // ERR_CONNECTION_CLOSED
  -101, // ERR_CONNECTION_RESET
  -102, // ERR_CONNECTION_REFUSED
  -103, // ERR_CONNECTION_ABORTED
  -104, // ERR_CONNECTION_FAILED
  -105, // ERR_NAME_NOT_RESOLVED
  -106, // ERR_INTERNET_DISCONNECTED
  -109, // ERR_ADDRESS_UNREACHABLE
  -118, // ERR_CONNECTION_TIMED_OUT
  -137, // ERR_NAME_RESOLUTION_FAILED
  -138  // ERR_NETWORK_ACCESS_DENIED
])

export type EmbeddedWebBounds = {
  x: number
  y: number
  width: number
  height: number
}

export interface EmbeddedWebViewFactoryOptions {
  webPreferences: {
    partition: string
    preload: string
    contextIsolation: true
    sandbox: true
    nodeIntegration: false
  }
}

export interface EmbeddedWebContentsLike {
  loadURL(url: string): Promise<void>
  reload(): void
  getURL(): string
  isDestroyed(): boolean
  executeJavaScript(code: string): Promise<unknown>
  capturePage?(): Promise<{ toDataURL(): string }>
  setWindowOpenHandler(handler: (details: { url: string }) => { action: 'deny' | 'allow' }): void
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  on(event: string, listener: (...args: any[]) => void): void
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  removeListener?(event: string, listener: (...args: any[]) => void): void
  mainFrame?: unknown
  destroy?(): void
}

export interface EmbeddedWebViewLike {
  webContents: EmbeddedWebContentsLike
  setBounds(bounds: EmbeddedWebBounds): void
  setVisible(visible: boolean): void
  setBackgroundColor?(color: string): void
}

export type EmbeddedWebHostWindowEvent = 'resize' | 'maximize' | 'unmaximize'

export interface EmbeddedWebHostWindowLike {
  getContentSize(): number[]
  isDestroyed(): boolean
  on(event: EmbeddedWebHostWindowEvent, listener: () => void): void
  removeListener?(event: EmbeddedWebHostWindowEvent, listener: () => void): void
  once(event: 'closed', listener: () => void): void
  contentView: {
    addChildView(view: EmbeddedWebViewLike): void
    removeChildView(view: EmbeddedWebViewLike): void
  }
}

export interface EmbeddedWebScreenLike {
  on(event: 'display-metrics-changed', listener: (...args: unknown[]) => void): void
  removeListener?(event: 'display-metrics-changed', listener: (...args: unknown[]) => void): void
}

export interface EmbeddedChildWebContentsLike {
  getURL(): string
  isDestroyed(): boolean
  setWindowOpenHandler(handler: (details: { url: string }) => { action: 'deny' | 'allow' }): void
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  on(event: string, listener: (...args: any[]) => void): void
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  removeListener?(event: string, listener: (...args: any[]) => void): void
  insertCSS?(css: string): Promise<string>
  canGoBack?(): boolean
  goBack?(): void
}

export interface EmbeddedChildWindowLike {
  webContents: EmbeddedChildWebContentsLike
  loadURL(url: string): Promise<void>
  show(): void
  focus(): void
  isDestroyed(): boolean
  destroy(): void
  close?(): void
  isMinimized?(): boolean
  restore?(): void
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  once(event: string, listener: (...args: any[]) => void): void
}

export interface EmbeddedChildWindowFactoryOptions {
  width: number
  height: number
  minWidth: number
  minHeight: number
  useContentSize?: boolean
  center: boolean
  parent?: EmbeddedWebHostWindowLike
  modal: boolean
  show: boolean
  backgroundColor: string
  autoHideMenuBar: boolean
  title: string
  resizable: boolean
  minimizable?: boolean
  maximizable?: boolean
  webPreferences: {
    partition: string
    contextIsolation: true
    sandbox: true
    nodeIntegration: false
  }
}

export interface EmbeddedWebViewManagerOptions {
  platformOrigin?: string
  preloadPath: string
  openExternal: (url: string) => Promise<void> | void
  hostWindow?: EmbeddedWebHostWindowLike | null
  initialTheme?: EmbeddedWebTheme
  initialBackgroundColor?: string | null
  createView?: (options: EmbeddedWebViewFactoryOptions) => EmbeddedWebViewLike
  createOAuthPopupWindow?: (options: EmbeddedChildWindowFactoryOptions) => EmbeddedChildWindowLike
  createLegalPreviewWindow?: (options: EmbeddedChildWindowFactoryOptions) => EmbeddedChildWindowLike
  screen?: EmbeddedWebScreenLike | null
  onStatusChange?: (status: EmbeddedWebStatus) => void
}

export function isAllowedHttpsUrl(url: string): boolean {
  if (typeof url !== 'string' || url.length === 0 || url.length > MAX_EXTERNAL_URL_LENGTH) {
    return false
  }
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  return parsed.protocol === 'https:' && !parsed.username && !parsed.password
}

// Navigation only. These origins must never gain platform IPC or session credentials.
export function isAllowedEmbeddedOAuthNavigation(url: string): boolean {
  if (!isAllowedHttpsUrl(url)) return false
  return ALLOWED_EMBEDDED_OAUTH_ORIGINS.has(new URL(url).origin)
}

export function isSamePlatformOrigin(candidateUrl: string, platformOrigin: string): boolean {
  try {
    const candidate = new URL(candidateUrl)
    const base = new URL(platformOrigin)
    if (candidate.username || candidate.password) return false
    return candidate.protocol === base.protocol && candidate.origin === base.origin
  } catch {
    return false
  }
}

export function isAllowedInAppLegalUrl(candidateUrl: string, platformOrigin: string): boolean {
  if (typeof candidateUrl !== 'string' || candidateUrl.length === 0 || candidateUrl.length > MAX_EXTERNAL_URL_LENGTH) {
    return false
  }
  if (!isSamePlatformOrigin(candidateUrl, platformOrigin)) {
    return false
  }
  const { pathname } = new URL(candidateUrl)
  return pathname === '/legal' || pathname.startsWith('/legal/')
}

export function buildInAppLegalPreviewUrl(candidateUrl: string, platformOrigin: string): string {
  if (!isAllowedInAppLegalUrl(candidateUrl, platformOrigin)) {
    throw new Error('INVALID_IN_APP_LEGAL_URL')
  }
  const target = new URL(candidateUrl)
  target.searchParams.set('embed', 'desktop')
  return target.href
}

export function isIntervalsOAuthCallbackUrl(candidateUrl: string, platformOrigin: string): boolean {
  if (!isSamePlatformOrigin(candidateUrl, platformOrigin)) return false
  const { pathname } = new URL(candidateUrl)
  return (
    pathname === '/me/data-sources/intervals/callback' ||
    pathname === '/me/data-sources/intervals/callback/'
  )
}

export function buildIntervalsOAuthCallbackHandoffUrl(
  candidateUrl: string,
  platformOrigin: string,
  theme: EmbeddedWebTheme = 'dark'
): string {
  if (!isIntervalsOAuthCallbackUrl(candidateUrl, platformOrigin)) {
    throw new Error('INVALID_OAUTH_CALLBACK_URL')
  }
  const resolvedTheme: EmbeddedWebTheme = ALLOWED_THEMES.has(theme) ? theme : 'dark'
  const target = new URL(candidateUrl)
  target.searchParams.set('embed', 'desktop')
  target.searchParams.set('theme', resolvedTheme)
  return target.href
}

function isPlatformAuthUrl(candidateUrl: string, platformOrigin: string): boolean {
  if (!isSamePlatformOrigin(candidateUrl, platformOrigin)) return false
  const { pathname } = new URL(candidateUrl)
  return pathname === '/auth' || pathname.startsWith('/auth/')
}

function isDataSourcesReturnUrl(candidateUrl: string, platformOrigin: string): boolean {
  if (!isSamePlatformOrigin(candidateUrl, platformOrigin)) return false
  const { pathname } = new URL(candidateUrl)
  return pathname === '/me/data-sources' || pathname === '/me/data-sources/'
}

function defaultCreateChildWindow(factoryOptions: EmbeddedChildWindowFactoryOptions): EmbeddedChildWindowLike {
  return new BrowserWindow(
    factoryOptions as unknown as BrowserWindowConstructorOptions
  ) as unknown as EmbeddedChildWindowLike
}

export function validateEmbeddedSubPath(subPath: string): string {
  if (
    typeof subPath !== 'string' ||
    subPath.length === 0 ||
    subPath.length > MAX_SUB_PATH_LENGTH ||
    !subPath.startsWith('/') ||
    subPath.includes('//') ||
    subPath.includes('\\') ||
    CONTROL_CHAR_RE.test(subPath) ||
    PROTOCOL_PREFIX_RE.test(subPath) ||
    subPath.includes('://')
  ) {
    throw new Error('INVALID_EMBEDDED_SUBPATH')
  }
  return subPath
}

export function buildEmbeddedWebUrl(options: {
  platformOrigin?: string
  tab: EmbeddedWebTab
  subPath?: string
  theme?: EmbeddedWebTheme
}): string {
  if (!ALLOWED_TABS.has(options.tab)) {
    throw new Error('INVALID_EMBEDDED_TAB')
  }
  const theme: EmbeddedWebTheme = options.theme ?? 'dark'
  if (!ALLOWED_THEMES.has(theme)) {
    throw new Error('INVALID_THEME')
  }
  const baseOrigin = options.platformOrigin ?? DEFAULT_EMBEDDED_PLATFORM_ORIGIN
  let base: URL
  try {
    base = new URL(baseOrigin)
  } catch {
    throw new Error('INVALID_PLATFORM_ORIGIN')
  }
  if ((base.protocol !== 'https:' && base.protocol !== 'http:') || base.username || base.password) {
    throw new Error('INVALID_PLATFORM_ORIGIN')
  }
  const resolvedPath = options.subPath !== undefined
    ? validateEmbeddedSubPath(options.subPath)
    : EMBEDDED_WEB_DEFAULT_ROUTES[options.tab]

  const target = new URL(resolvedPath, base.origin)
  if (target.origin !== base.origin) {
    throw new Error('INVALID_EMBEDDED_SUBPATH')
  }
  target.searchParams.set('embed', 'desktop')
  target.searchParams.set('theme', theme)
  return target.href
}

export function clampEmbeddedRightInset(px: number): number {
  if (typeof px !== 'number' || !Number.isFinite(px)) {
    throw new Error('INVALID_RIGHT_INSET')
  }
  return Math.max(0, Math.min(EMBEDDED_WEB_MAX_RIGHT_INSET, Math.round(px)))
}

function resolveDefaultElectronScreen(): EmbeddedWebScreenLike | null {
  try {
    const candidate = (electron as { screen?: EmbeddedWebScreenLike }).screen
    return candidate && typeof candidate.on === 'function' ? candidate : null
  } catch {
    return null
  }
}

export class EmbeddedWebViewManager {
  private readonly platformOrigin: string
  private readonly preloadPath: string
  private readonly openExternal: (url: string) => Promise<void> | void
  private readonly createViewFactory: (options: EmbeddedWebViewFactoryOptions) => EmbeddedWebViewLike
  private readonly createOAuthPopupWindowFactory: (
    options: EmbeddedChildWindowFactoryOptions
  ) => EmbeddedChildWindowLike
  private readonly createLegalPreviewWindowFactory: (
    options: EmbeddedChildWindowFactoryOptions
  ) => EmbeddedChildWindowLike
  private readonly screenSource: EmbeddedWebScreenLike | null
  private readonly statusListeners = new Set<(status: EmbeddedWebStatus) => void>()

  private hostWindow: EmbeddedWebHostWindowLike | null = null
  private screenListenerAttached = false
  private view: EmbeddedWebViewLike | null = null
  private attachedToWindow = false
  private oauthPopupState: {
    window: EmbeddedChildWindowLike
    suppressReload: boolean
    reloadTriggered: boolean
    callbackHandedOff: boolean
  } | null = null
  private legalPreviewWindow: EmbeddedChildWindowLike | null = null
  private lastLegalPreviewUrl: string | null = null

  private visible = false
  private overlayOccluded = false
  private rightInsetPx = 0
  private currentTheme: EmbeddedWebTheme = 'dark'
  private currentBackgroundColor: string = EMBEDDED_WEB_DEFAULT_DARK_BG
  private currentUrl: string | null = null
  private lastLoadFailed = false
  private lastShellContext: EmbeddedShellContextSnapshot | null = null
  private disposed = false

  private status: EmbeddedWebStatus = {
    state: 'idle',
    tab: null
  }

  private readonly handleWindowResize = (): void => {
    this.recomputeBounds()
  }

  private readonly handleDisplayMetricsChanged = (): void => {
    this.recomputeBounds()
  }

  private readonly handleWindowClosed = (): void => {
    this.dispose()
  }

  constructor(options: EmbeddedWebViewManagerOptions) {
    this.platformOrigin = new URL(options.platformOrigin ?? DEFAULT_EMBEDDED_PLATFORM_ORIGIN).origin
    this.preloadPath = options.preloadPath
    this.openExternal = options.openExternal
    this.createViewFactory = options.createView ?? ((factoryOptions) => new WebContentsView(factoryOptions) as unknown as EmbeddedWebViewLike)
    this.createOAuthPopupWindowFactory = options.createOAuthPopupWindow ?? defaultCreateChildWindow
    this.createLegalPreviewWindowFactory = options.createLegalPreviewWindow ?? defaultCreateChildWindow
    this.screenSource =
      options.screen !== undefined
        ? options.screen
        : resolveDefaultElectronScreen()
    if (options.initialTheme && ALLOWED_THEMES.has(options.initialTheme)) {
      this.currentTheme = options.initialTheme
    }
    this.currentBackgroundColor = resolveEmbeddedWebBackgroundColor(
      this.currentTheme,
      options.initialBackgroundColor
    )
    if (options.onStatusChange) {
      this.statusListeners.add(options.onStatusChange)
    }
    if (options.hostWindow) {
      this.attachHostWindow(options.hostWindow)
    }
  }

  attachHostWindow(window: EmbeddedWebHostWindowLike): void {
    if (this.disposed) {
      throw new Error('EMBEDDED_WEBVIEW_MANAGER_DISPOSED')
    }
    if (this.hostWindow === window) return
    if (this.hostWindow) {
      this.detachHostWindow()
    }
    this.hostWindow = window
    this.hostWindow.on('resize', this.handleWindowResize)
    this.hostWindow.on('maximize', this.handleWindowResize)
    this.hostWindow.on('unmaximize', this.handleWindowResize)
    this.hostWindow.once('closed', this.handleWindowClosed)
    this.attachDisplayMetricsListener()
    if (this.view && !this.attachedToWindow && !this.hostWindow.isDestroyed()) {
      this.hostWindow.contentView.addChildView(this.view)
      this.attachedToWindow = true
      this.recomputeBounds()
    }
  }

  getStatus(): EmbeddedWebStatus {
    return { ...this.status }
  }

  onStatus(listener: (status: EmbeddedWebStatus) => void): () => void {
    this.statusListeners.add(listener)
    return () => {
      this.statusListeners.delete(listener)
    }
  }

  isEmbeddedWebSender(event: { sender: unknown; senderFrame?: unknown }): boolean {
    if (!this.view || this.view.webContents.isDestroyed()) return false
    if (event.sender !== this.view.webContents) return false
    const mainFrame = this.view.webContents.mainFrame
    if (mainFrame !== undefined) {
      if (!event.senderFrame || event.senderFrame !== mainFrame) return false
    } else if (!event.senderFrame) {
      return false
    }
    const frameUrl = (event.senderFrame as { url?: unknown }).url
    const candidateUrl = typeof frameUrl === 'string' && frameUrl.length > 0
      ? frameUrl
      : this.view.webContents.getURL()
    return isSamePlatformOrigin(candidateUrl, this.platformOrigin)
  }

  async show(req: EmbeddedWebShowRequest): Promise<EmbeddedWebStatus> {
    if (this.disposed) {
      throw new Error('EMBEDDED_WEBVIEW_MANAGER_DISPOSED')
    }
    if (!ASSISTANT_CLIENT_ENABLED && req.tab === 'assistant') {
      this.hide()
      return this.getStatus()
    }
    if (req.theme !== undefined) {
      if (!ALLOWED_THEMES.has(req.theme)) {
        throw new Error('INVALID_THEME')
      }
      this.currentTheme = req.theme
    }
    const targetPath = req.subPath !== undefined
      ? validateEmbeddedSubPath(req.subPath)
      : EMBEDDED_WEB_DEFAULT_ROUTES[req.tab]
    const targetUrl = buildEmbeddedWebUrl({
      platformOrigin: this.platformOrigin,
      tab: req.tab,
      subPath: req.subPath,
      theme: this.currentTheme
    })

    const view = this.ensureView()
    this.visible = true

    const needsNavigation =
      this.currentUrl !== targetUrl ||
      this.status.state === 'idle' ||
      this.status.state === 'offline' ||
      this.status.state === 'error'

    if (needsNavigation) {
      const canSpaNavigate =
        this.status.state === 'ready' &&
        !this.lastLoadFailed &&
        isSamePlatformOrigin(view.webContents.getURL(), this.platformOrigin)

      if (canSpaNavigate) {
        const spaHandled = await this.trySpaNavigate(view, targetPath)
        if (spaHandled) {
          this.currentUrl = targetUrl
          this.lastLoadFailed = false
          this.updateStatus({
            state: 'ready',
            tab: req.tab,
            url: targetUrl
          })
          this.recomputeBounds()
          if (req.theme !== undefined) {
            void this.syncTheme(this.currentTheme).catch(() => {})
          }
          if (this.lastShellContext) {
            void this.dispatchShellContextToView(view, this.lastShellContext).catch(() => {})
          }
          return this.getStatus()
        }
      }

      this.currentUrl = targetUrl
      this.lastLoadFailed = false
      this.updateStatus({
        state: 'loading',
        tab: req.tab,
        url: targetUrl
      })
      this.recomputeBounds()
      await this.loadTargetUrl(view, targetUrl)
    } else {
      if (this.status.tab !== req.tab) {
        this.updateStatus({
          ...this.status,
          tab: req.tab,
          url: this.currentUrl ?? targetUrl
        })
      }
      this.recomputeBounds()
    }

    return this.getStatus()
  }

  hide(): void {
    this.visible = false
    this.recomputeBounds()
  }

  /**
   * Tears down the current WebContentsView and clears cached navigation state on logout
   * so no previous user's in-memory DOM or React Query state can ever survive across accounts.
   * Returns the embedded tab that was visible right before reset (if any) so the caller can
   * recreate and reload it cleanly after clearing partition storage.
   */
  resetSession(): EmbeddedWebTab | null {
    if (this.disposed) return null
    const visibleTab = this.visible ? this.status.tab : null
    this.visible = false
    this.currentUrl = null
    this.lastLoadFailed = false
    this.closeOAuthPopupWindow(true)
    this.closeLegalPreviewWindow()
    const oldView = this.view
    this.view = null
    if (oldView && this.hostWindow && this.attachedToWindow && !this.hostWindow.isDestroyed()) {
      try {
        this.hostWindow.contentView.removeChildView(oldView)
      } catch {
        // Ignore teardown races if window is closing.
      }
    }
    this.attachedToWindow = false
    if (oldView && !oldView.webContents.isDestroyed()) {
      oldView.setVisible(false)
      oldView.webContents.destroy?.()
    }
    this.lastShellContext = null
    this.updateStatus({ state: 'idle', tab: null })
    return visibleTab
  }

  setRightInset(px: number): void {
    this.rightInsetPx = clampEmbeddedRightInset(px)
    this.recomputeBounds()
  }

  setOverlayOccluded(occluded: boolean): void {
    if (typeof occluded !== 'boolean') {
      throw new Error('INVALID_OVERLAY_OCCLUDED')
    }
    this.overlayOccluded = occluded
    this.recomputeBounds()
  }

  async captureAndOcclude(occluded: boolean, timeoutMs = CAPTURE_PAGE_TIMEOUT_MS): Promise<string | null> {
    if (typeof occluded !== 'boolean') {
      throw new Error('INVALID_OVERLAY_OCCLUDED')
    }
    if (!occluded) {
      this.overlayOccluded = false
      this.recomputeBounds()
      return null
    }
    let snapshotDataUrl: string | null = null
    const view = this.view
    if (
      !this.disposed &&
      view &&
      !view.webContents.isDestroyed() &&
      this.visible &&
      !this.overlayOccluded &&
      this.status.state === 'ready' &&
      typeof view.webContents.capturePage === 'function'
    ) {
      let timer: ReturnType<typeof setTimeout> | null = null
      try {
        const captured = await Promise.race([
          view.webContents.capturePage().then(image => image?.toDataURL?.() ?? null),
          new Promise<null>(resolve => {
            timer = setTimeout(() => resolve(null), Math.max(1, timeoutMs))
          })
        ])
        if (typeof captured === 'string' && captured.startsWith('data:image/')) {
          snapshotDataUrl = captured
        }
      } catch {
        snapshotDataUrl = null
      } finally {
        if (timer) clearTimeout(timer)
      }
    }
    this.overlayOccluded = true
    this.recomputeBounds()
    return snapshotDataUrl
  }

  async pushShellContext(snapshot: EmbeddedShellContextSnapshot): Promise<void> {
    this.lastShellContext = snapshot
    if (this.disposed || !this.view || this.view.webContents.isDestroyed()) return
    await this.dispatchShellContextToView(this.view, snapshot)
  }

  async removePendingLocalRideAndPush(activityId: string): Promise<boolean> {
    if (!this.lastShellContext) return false
    const filtered = this.lastShellContext.localPendingRides.filter(
      ride => ride.activityId !== activityId
    )
    const changed = filtered.length !== this.lastShellContext.localPendingRides.length
    const nextSnapshot: EmbeddedShellContextSnapshot = changed
      ? { ...this.lastShellContext, localPendingRides: filtered }
      : this.lastShellContext
    await this.pushShellContext(nextSnapshot)
    return changed
  }

  async reload(forceNavigate = false): Promise<void> {
    if (this.disposed || !this.view || this.view.webContents.isDestroyed()) return
    const targetUrl = this.currentUrl
    if (!targetUrl) return
    const recoveringFromFailure = this.status.state === 'offline' || this.status.state === 'error'
    this.lastLoadFailed = false
    this.updateStatus({
      state: 'loading',
      tab: this.status.tab,
      url: targetUrl
    })
    this.recomputeBounds()
    if (recoveringFromFailure || forceNavigate) {
      await this.loadTargetUrl(this.view, targetUrl)
    } else {
      this.view.webContents.reload()
    }
  }

  setThemeState(theme: EmbeddedWebTheme, backgroundColor?: string | null): void {
    if (!ALLOWED_THEMES.has(theme)) {
      throw new Error('INVALID_THEME')
    }
    this.currentTheme = theme
    this.currentBackgroundColor = resolveEmbeddedWebBackgroundColor(theme, backgroundColor)
    if (this.view && !this.view.webContents.isDestroyed()) {
      this.view.setBackgroundColor?.(this.currentBackgroundColor)
    }
    if (this.currentUrl) {
      try {
        const parsed = new URL(this.currentUrl)
        parsed.searchParams.set('theme', theme)
        this.currentUrl = parsed.href
      } catch {
        // Ignore malformed cached URL.
      }
    }
  }

  async syncTheme(theme: EmbeddedWebTheme, backgroundColor?: string | null): Promise<void> {
    this.setThemeState(theme, backgroundColor)
    if (this.disposed || !this.view || this.view.webContents.isDestroyed()) return
    const loadedUrl = this.view.webContents.getURL()
    if (!loadedUrl || !isSamePlatformOrigin(loadedUrl, this.platformOrigin)) return
    const safeThemeLiteral = theme === 'light' ? 'light' : 'dark'
    await this.view.webContents.executeJavaScript(
      `(() => { document.documentElement.dataset.csTheme = '${safeThemeLiteral}'; try { localStorage.setItem('cyclestop.theme', '${safeThemeLiteral}'); } catch {} })()`
    )
  }

  recomputeBounds(): void {
    if (!this.view || this.view.webContents.isDestroyed()) return
    const effectiveVisible =
      this.visible &&
      !this.overlayOccluded &&
      this.status.state !== 'offline' &&
      this.status.state !== 'error'

    if (this.hostWindow && !this.hostWindow.isDestroyed()) {
      const [contentWidth = 0, contentHeight = 0] = this.hostWindow.getContentSize()
      this.view.setBounds({
        x: EMBEDDED_WEB_LEFT_RAIL_WIDTH,
        y: EMBEDDED_WEB_TOP_CHROME_HEIGHT,
        width: Math.max(0, contentWidth - EMBEDDED_WEB_LEFT_RAIL_WIDTH - this.rightInsetPx),
        height: Math.max(0, contentHeight - EMBEDDED_WEB_TOP_CHROME_HEIGHT)
      })
    }

    // Never zero bounds on hide/occlusion: keep real dimensions intact to prevent
    // Chromium ResizeObserver churn and SVG reflow flicker when overlays open/close.
    this.view.setVisible(effectiveVisible && Boolean(this.hostWindow && !this.hostWindow.isDestroyed()))
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.visible = false
    this.closeOAuthPopupWindow(true)
    this.closeLegalPreviewWindow()
    this.detachHostWindow()
    this.detachDisplayMetricsListener()
    if (this.view && !this.view.webContents.isDestroyed()) {
      this.view.setVisible(false)
      this.view.webContents.destroy?.()
    }
    this.view = null
    this.currentUrl = null
    this.lastShellContext = null
    this.statusListeners.clear()
  }

  private attachDisplayMetricsListener(): void {
    if (this.screenListenerAttached || !this.screenSource) return
    this.screenSource.on('display-metrics-changed', this.handleDisplayMetricsChanged)
    this.screenListenerAttached = true
  }

  private detachDisplayMetricsListener(): void {
    if (!this.screenListenerAttached || !this.screenSource) return
    this.screenSource.removeListener?.('display-metrics-changed', this.handleDisplayMetricsChanged)
    this.screenListenerAttached = false
  }

  private detachHostWindow(): void {
    if (!this.hostWindow) return
    this.hostWindow.removeListener?.('resize', this.handleWindowResize)
    this.hostWindow.removeListener?.('maximize', this.handleWindowResize)
    this.hostWindow.removeListener?.('unmaximize', this.handleWindowResize)
    this.detachDisplayMetricsListener()
    if (this.view && this.attachedToWindow && !this.hostWindow.isDestroyed()) {
      try {
        this.hostWindow.contentView.removeChildView(this.view)
      } catch {
        // Ignore teardown races if window is already closing.
      }
    }
    this.attachedToWindow = false
    this.hostWindow = null
  }

  private ensureView(): EmbeddedWebViewLike {
    if (this.view && !this.view.webContents.isDestroyed()) {
      if (this.hostWindow && !this.attachedToWindow && !this.hostWindow.isDestroyed()) {
        this.hostWindow.contentView.addChildView(this.view)
        this.attachedToWindow = true
      }
      return this.view
    }

    const view = this.createViewFactory({
      webPreferences: {
        partition: EMBEDDED_WEB_PARTITION,
        preload: this.preloadPath,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false
      }
    })
    this.view = view
    this.attachedToWindow = false
    view.setBackgroundColor?.(this.currentBackgroundColor)
    this.attachWebContentsGuards(view.webContents)

    if (this.hostWindow && !this.hostWindow.isDestroyed()) {
      this.hostWindow.contentView.addChildView(view)
      this.attachedToWindow = true
    }

    view.setVisible(false)
    this.recomputeBounds()
    return view
  }

  private async trySpaNavigate(view: EmbeddedWebViewLike, targetPath: string): Promise<boolean> {
    if (this.disposed || view.webContents.isDestroyed()) return false
    const loadedUrl = view.webContents.getURL()
    if (!loadedUrl || !isSamePlatformOrigin(loadedUrl, this.platformOrigin)) return false
    try {
      const pathLiteral = JSON.stringify(targetPath)
      const result = await view.webContents.executeJavaScript(
        `(async () => {
          const path = ${pathLiteral};
          const ev = new CustomEvent('cyclestop:host-navigate', { detail: { path, replace: false }, cancelable: true });
          window.dispatchEvent(ev);
          await Promise.resolve();
          const expected = new URL(path, window.location.origin);
          const current = new URL(window.location.href);
          const paramsMatch = Array.from(expected.searchParams.entries()).every(([k, v]) => current.searchParams.get(k) === v);
          return ev.defaultPrevented || (current.pathname === expected.pathname && paramsMatch);
        })()`
      )
      return result === true
    } catch {
      return false
    }
  }

  private async dispatchShellContextToView(
    view: EmbeddedWebViewLike,
    snapshot: EmbeddedShellContextSnapshot
  ): Promise<void> {
    if (this.disposed || view.webContents.isDestroyed()) return
    const loadedUrl = view.webContents.getURL()
    if (!loadedUrl || !isSamePlatformOrigin(loadedUrl, this.platformOrigin)) return
    const serialized = JSON.stringify(snapshot)
    try {
      await view.webContents.executeJavaScript(
        `(() => { const ctx = ${serialized}; window.__cyclestopShellContext = ctx; window.dispatchEvent(new CustomEvent('cyclestop:shell-context', { detail: ctx })); })()`
      )
    } catch {
      // Best-effort push; never break host flow if embedded page is transitioning.
    }
  }

  private attachWebContentsGuards(webContents: EmbeddedWebContentsLike): void {
    webContents.setWindowOpenHandler(({ url }) => {
      if (this.disposed || this.view?.webContents !== webContents) {
        return { action: 'deny' }
      }
      if (isAllowedInAppLegalUrl(url, this.platformOrigin)) {
        this.openLegalPreviewWindow(url)
        return { action: 'deny' }
      }
      if (isAllowedHttpsUrl(url)) {
        void Promise.resolve(this.openExternal(url)).catch(() => {})
      }
      return { action: 'deny' }
    })

    const guardNavigation = (
      event: { preventDefault: () => void; url?: string; isMainFrame?: boolean },
      url = event.url ?? '',
      _isInPlace?: boolean,
      isMainFrame = event.isMainFrame
    ): void => {
      // will-redirect also fires for subframes. Never launch popups or the browser for those.
      if (isMainFrame === false) return
      if (this.disposed || this.view?.webContents !== webContents) {
        event.preventDefault()
        return
      }
      if (isSamePlatformOrigin(url, this.platformOrigin)) return
      if (isAllowedEmbeddedOAuthNavigation(url)) {
        event.preventDefault()
        this.openOAuthPopupWindow(url)
        return
      }
      event.preventDefault()
      if (isAllowedHttpsUrl(url)) {
        void Promise.resolve(this.openExternal(url)).catch(() => {})
      }
    }
    webContents.on('will-navigate', guardNavigation)
    webContents.on('will-redirect', guardNavigation)

    webContents.on('did-start-loading', () => {
      if (this.disposed || this.view?.webContents !== webContents) return
      this.lastLoadFailed = false
      this.updateStatus({
        state: 'loading',
        tab: this.status.tab,
        url: this.currentUrl ?? (webContents.getURL() || undefined)
      })
      this.recomputeBounds()
    })

    webContents.on('dom-ready', () => {
      if (this.disposed || this.view?.webContents !== webContents || this.lastLoadFailed) return
      const loadedUrl = webContents.getURL()
      if (!loadedUrl || loadedUrl.startsWith('chrome-error://')) return
      if (this.lastShellContext && this.view) {
        void this.dispatchShellContextToView(this.view, this.lastShellContext).catch(() => {})
      }
    })

    webContents.on('did-finish-load', () => {
      if (this.disposed || this.view?.webContents !== webContents || this.lastLoadFailed) return
      const loadedUrl = webContents.getURL()
      if (loadedUrl.startsWith('chrome-error://')) return
      this.updateStatus({
        state: 'ready',
        tab: this.status.tab,
        url: loadedUrl || this.currentUrl || undefined
      })
      this.recomputeBounds()
      if (this.lastShellContext && this.view) {
        void this.dispatchShellContextToView(this.view, this.lastShellContext).catch(() => {})
      }
    })

    webContents.on(
      'did-fail-load',
      (
        _event: unknown,
        errorCode: number,
        errorDescription: string,
        validatedURL?: string,
        isMainFrame?: boolean
      ) => {
        if (this.disposed || this.view?.webContents !== webContents) return
        if (isMainFrame === false) return
        // Ignore ERR_ABORTED (-3), typically caused by a superseded navigation.
        if (errorCode === -3) return
        this.lastLoadFailed = true
        const nextState = OFFLINE_NET_ERROR_CODES.has(errorCode) ? 'offline' : 'error'
        this.updateStatus({
          state: nextState,
          tab: this.status.tab,
          url: validatedURL || this.currentUrl || undefined,
          errorDescription: errorDescription || `ERR_${errorCode}`
        })
        this.recomputeBounds()
      }
    )
  }

  private openOAuthPopupWindow(url: string): void {
    if (this.disposed || !isAllowedEmbeddedOAuthNavigation(url)) return
    if (this.oauthPopupState && !this.oauthPopupState.window.isDestroyed()) {
      const existing = this.oauthPopupState.window
      if (existing.isMinimized?.()) {
        existing.restore?.()
      }
      existing.show()
      existing.focus()
      void existing.loadURL(url).catch(() => {})
      return
    }

    const parent = this.hostWindow && !this.hostWindow.isDestroyed() ? this.hostWindow : undefined
    const win = this.createOAuthPopupWindowFactory({
      ...EMBEDDED_OAUTH_POPUP_BOUNDS,
      useContentSize: true,
      center: true,
      ...(parent ? { parent } : {}),
      modal: false,
      show: true,
      backgroundColor: EMBEDDED_OAUTH_POPUP_BACKGROUND_COLOR,
      autoHideMenuBar: true,
      title: '连接第三方数据源 — CycleStop',
      resizable: true,
      minimizable: false,
      maximizable: false,
      webPreferences: {
        partition: EMBEDDED_WEB_PARTITION,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false
      }
    })

    const state = {
      window: win,
      suppressReload: false,
      reloadTriggered: false,
      callbackHandedOff: false
    }
    this.oauthPopupState = state

    const reloadMainViewOnce = (): void => {
      if (state.reloadTriggered || state.suppressReload) return
      state.reloadTriggered = true
      this.reloadEmbeddedViewAfterOAuth()
    }

    const finishOAuthPopup = (): void => {
      if (this.oauthPopupState === state) {
        this.oauthPopupState = null
      }
      reloadMainViewOnce()
      if (!win.isDestroyed()) {
        win.destroy()
      }
    }

    const handoffOAuthCallback = (targetUrl: string): void => {
      if (state.callbackHandedOff) return
      state.callbackHandedOff = true
      state.suppressReload = true
      if (this.oauthPopupState === state) {
        this.oauthPopupState = null
      }
      if (!win.isDestroyed()) {
        win.destroy()
      }
      if (this.disposed || !this.view || this.view.webContents.isDestroyed()) return
      const handoffUrl = buildIntervalsOAuthCallbackHandoffUrl(targetUrl, this.platformOrigin, this.currentTheme)
      this.currentUrl = handoffUrl
      this.lastLoadFailed = false
      this.updateStatus({
        state: 'loading',
        tab: this.status.tab ?? 'me',
        url: handoffUrl
      })
      this.recomputeBounds()
      void this.loadTargetUrl(this.view, handoffUrl)
    }

    let lastStyledOAuthUrl: string | null = null
    const applyOAuthPopupCosmeticCss = (): void => {
      if (this.disposed || this.oauthPopupState !== state || win.isDestroyed() || win.webContents.isDestroyed()) {
        return
      }
      const loadedUrl = win.webContents.getURL()
      if (!isAllowedEmbeddedOAuthNavigation(loadedUrl)) return
      if (lastStyledOAuthUrl === loadedUrl) return
      lastStyledOAuthUrl = loadedUrl
      try {
        void Promise.resolve(win.webContents.insertCSS?.(EMBEDDED_OAUTH_POPUP_COSMETIC_CSS)).catch(() => {})
      } catch {
        // Cosmetic CSS injection is strictly best-effort and must never fail OAuth flow.
      }
    }

    win.webContents.on('did-start-loading', () => {
      if (this.oauthPopupState === state) {
        lastStyledOAuthUrl = null
      }
    })
    win.webContents.on('dom-ready', applyOAuthPopupCosmeticCss)
    win.webContents.on('did-finish-load', applyOAuthPopupCosmeticCss)

    win.webContents.setWindowOpenHandler(({ url: targetUrl }) => {
      if (this.disposed || this.oauthPopupState !== state) {
        return { action: 'deny' }
      }
      if (isAllowedInAppLegalUrl(targetUrl, this.platformOrigin)) {
        this.openLegalPreviewWindow(targetUrl)
        return { action: 'deny' }
      }
      if (isAllowedHttpsUrl(targetUrl)) {
        void Promise.resolve(this.openExternal(targetUrl)).catch(() => {})
      }
      return { action: 'deny' }
    })

    const guardPopupNavigation = (
      event: { preventDefault?: () => void; url?: string; isMainFrame?: boolean },
      targetUrl = event.url ?? '',
      _isInPlace?: boolean,
      isMainFrame = event.isMainFrame
    ): void => {
      if (isMainFrame === false) return
      if (this.disposed || this.oauthPopupState !== state) {
        event.preventDefault?.()
        return
      }
      if (isAllowedEmbeddedOAuthNavigation(targetUrl)) return
      if (isAllowedInAppLegalUrl(targetUrl, this.platformOrigin)) {
        event.preventDefault?.()
        this.openLegalPreviewWindow(targetUrl)
        return
      }
      if (isIntervalsOAuthCallbackUrl(targetUrl, this.platformOrigin)) {
        event.preventDefault?.()
        handoffOAuthCallback(targetUrl)
        return
      }
      if (isDataSourcesReturnUrl(targetUrl, this.platformOrigin)) {
        event.preventDefault?.()
        finishOAuthPopup()
        return
      }
      event.preventDefault?.()
      if (isAllowedHttpsUrl(targetUrl)) {
        void Promise.resolve(this.openExternal(targetUrl)).catch(() => {})
      }
    }
    win.webContents.on('will-navigate', guardPopupNavigation)
    win.webContents.on('will-redirect', guardPopupNavigation)

    win.webContents.on(
      'did-navigate',
      (event: { url?: string } | undefined, targetUrl = event?.url ?? '') => {
        if (this.disposed || this.oauthPopupState !== state) return
        if (isIntervalsOAuthCallbackUrl(targetUrl, this.platformOrigin)) {
          handoffOAuthCallback(targetUrl)
          return
        }
        if (isDataSourcesReturnUrl(targetUrl, this.platformOrigin)) {
          finishOAuthPopup()
        }
      }
    )

    win.webContents.on(
      'did-navigate-in-page',
      (
        event: { url?: string; isMainFrame?: boolean } | undefined,
        targetUrl = event?.url ?? '',
        isMainFrame = event?.isMainFrame
      ) => {
        if (isMainFrame === false) return
        if (this.disposed || this.oauthPopupState !== state) return
        if (isDataSourcesReturnUrl(targetUrl, this.platformOrigin)) {
          finishOAuthPopup()
        }
      }
    )

    win.once('ready-to-show', () => {
      if (this.oauthPopupState === state && !win.isDestroyed()) {
        win.focus()
      }
    })

    win.once('closed', () => {
      if (this.oauthPopupState === state) {
        this.oauthPopupState = null
      }
      reloadMainViewOnce()
    })

    void win.loadURL(url).catch(() => {})
  }

  private closeOAuthPopupWindow(suppressReload = true): void {
    const state = this.oauthPopupState
    this.oauthPopupState = null
    if (!state) return
    if (suppressReload) {
      state.suppressReload = true
    }
    if (!state.window.isDestroyed()) {
      state.window.destroy()
    }
  }

  private reloadEmbeddedViewAfterOAuth(): void {
    if (this.disposed || !this.view || this.view.webContents.isDestroyed()) return
    const loadedUrl = this.view.webContents.getURL()
    if (!loadedUrl || !isSamePlatformOrigin(loadedUrl, this.platformOrigin)) return
    void this.reload().catch(() => {})
  }

  private openLegalPreviewWindow(url: string): void {
    if (this.disposed || !isAllowedInAppLegalUrl(url, this.platformOrigin)) return
    const targetUrl = buildInAppLegalPreviewUrl(url, this.platformOrigin)
    if (this.legalPreviewWindow && !this.legalPreviewWindow.isDestroyed()) {
      if (this.legalPreviewWindow.isMinimized?.()) {
        this.legalPreviewWindow.restore?.()
      }
      this.legalPreviewWindow.show()
      this.legalPreviewWindow.focus()
      this.lastLegalPreviewUrl = targetUrl
      void this.legalPreviewWindow.loadURL(targetUrl).catch(() => {})
      return
    }

    const parent = this.hostWindow && !this.hostWindow.isDestroyed() ? this.hostWindow : undefined
    const win = this.createLegalPreviewWindowFactory({
      ...EMBEDDED_LEGAL_PREVIEW_BOUNDS,
      center: true,
      ...(parent ? { parent } : {}),
      modal: false,
      show: true,
      backgroundColor: '#F6F5F0',
      autoHideMenuBar: true,
      title: '隐私政策与法律条款 — CycleStop',
      resizable: true,
      webPreferences: {
        partition: EMBEDDED_WEB_PARTITION,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false
      }
    })

    this.legalPreviewWindow = win
    this.lastLegalPreviewUrl = targetUrl

    win.webContents.setWindowOpenHandler(({ url: nextUrl }) => {
      if (this.disposed || this.legalPreviewWindow !== win) {
        return { action: 'deny' }
      }
      if (isAllowedInAppLegalUrl(nextUrl, this.platformOrigin)) {
        this.openLegalPreviewWindow(nextUrl)
        return { action: 'deny' }
      }
      if (isAllowedHttpsUrl(nextUrl)) {
        void Promise.resolve(this.openExternal(nextUrl)).catch(() => {})
      }
      return { action: 'deny' }
    })

    const guardLegalNavigation = (
      event: { preventDefault: () => void; url?: string; isMainFrame?: boolean },
      nextUrl = event.url ?? '',
      _isInPlace?: boolean,
      isMainFrame = event.isMainFrame
    ): void => {
      if (isMainFrame === false) return
      if (this.disposed || this.legalPreviewWindow !== win) {
        event.preventDefault()
        return
      }
      if (isAllowedInAppLegalUrl(nextUrl, this.platformOrigin)) {
        this.lastLegalPreviewUrl = buildInAppLegalPreviewUrl(nextUrl, this.platformOrigin)
        return
      }
      event.preventDefault()
      if (isPlatformAuthUrl(nextUrl, this.platformOrigin)) {
        this.closeLegalPreviewWindow()
        return
      }
      if (isAllowedHttpsUrl(nextUrl)) {
        void Promise.resolve(this.openExternal(nextUrl)).catch(() => {})
      }
    }
    win.webContents.on('will-navigate', guardLegalNavigation)
    win.webContents.on('will-redirect', guardLegalNavigation)

    win.webContents.on(
      'did-navigate-in-page',
      (
        event: { url?: string; isMainFrame?: boolean } | undefined,
        nextUrl = event?.url ?? '',
        isMainFrame = event?.isMainFrame
      ) => {
        if (isMainFrame === false) return
        if (this.disposed || this.legalPreviewWindow !== win) return
        if (isAllowedInAppLegalUrl(nextUrl, this.platformOrigin)) {
          this.lastLegalPreviewUrl = buildInAppLegalPreviewUrl(nextUrl, this.platformOrigin)
          return
        }
        if (isPlatformAuthUrl(nextUrl, this.platformOrigin)) {
          this.closeLegalPreviewWindow()
          return
        }
        if (win.webContents.canGoBack?.()) {
          win.webContents.goBack?.()
        } else if (this.lastLegalPreviewUrl) {
          void win.loadURL(this.lastLegalPreviewUrl).catch(() => {})
        }
      }
    )

    win.once('ready-to-show', () => {
      if (this.legalPreviewWindow === win && !win.isDestroyed()) {
        win.focus()
      }
    })

    win.once('closed', () => {
      if (this.legalPreviewWindow === win) {
        this.legalPreviewWindow = null
        this.lastLegalPreviewUrl = null
      }
    })

    void win.loadURL(targetUrl).catch(() => {})
  }

  private closeLegalPreviewWindow(): void {
    const win = this.legalPreviewWindow
    this.legalPreviewWindow = null
    this.lastLegalPreviewUrl = null
    if (win && !win.isDestroyed()) {
      win.destroy()
    }
  }

  private async loadTargetUrl(view: EmbeddedWebViewLike, url: string): Promise<void> {
    try {
      await view.webContents.loadURL(url)
    } catch (error) {
      const code = typeof (error as { errno?: unknown })?.errno === 'number'
        ? (error as { errno: number }).errno
        : undefined
      if (code === -3) return
      if (this.status.state !== 'offline' && this.status.state !== 'error') {
        this.lastLoadFailed = true
        const nextState = code !== undefined && OFFLINE_NET_ERROR_CODES.has(code) ? 'offline' : 'error'
        this.updateStatus({
          state: nextState,
          tab: this.status.tab,
          url,
          errorDescription: error instanceof Error ? error.message : String(error)
        })
        this.recomputeBounds()
      }
    }
  }

  private updateStatus(next: EmbeddedWebStatus): void {
    this.status = next
    const snapshot: EmbeddedWebStatus = { ...next }
    for (const listener of this.statusListeners) {
      try {
        listener(snapshot)
      } catch {
        // Isolate subscriber failures.
      }
    }
  }
}
