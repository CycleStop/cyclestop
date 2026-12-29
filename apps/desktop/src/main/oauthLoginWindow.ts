import { buildIdentity } from '../shared/buildIdentity'
import { BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron'

export const OAUTH_LOGIN_PARTITION = 'persist:cyclestop-auth'
export const AUTH_MODAL_OPEN_EXTERNAL_CHANNEL = 'auth-modal:open-external'
export const AUTH_MODAL_ORIGIN_ARG_PREFIX = '--cyclestop-auth-origin='
export const WECHAT_AUTH_ORIGIN = buildIdentity?.loginOrigin ?? 'https://example.invalid'

export interface OAuthLoginWebContentsLike {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  on(event: string, listener: (...args: any[]) => void): void
  setWindowOpenHandler(handler: (details: { url: string }) => { action: 'deny' | 'allow' }): void
  getURL(): string
  isDestroyed(): boolean
  mainFrame?: unknown
}

export interface OAuthLoginWindowLike {
  webContents: OAuthLoginWebContentsLike
  loadURL(url: string): Promise<void>
  show(): void
  focus(): void
  isDestroyed(): boolean
  destroy(): void
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  once(event: string, listener: (...args: any[]) => void): void
}

export interface OAuthLoginWindowFactoryOptions {
  width: number
  height: number
  center: boolean
  parent?: BrowserWindow
  modal: boolean
  show: boolean
  backgroundColor: string
  autoHideMenuBar: boolean
  title: string
  resizable: boolean
  minimizable: boolean
  maximizable: boolean
  webPreferences: {
    partition: string
    preload: string
    contextIsolation: true
    sandbox: true
    nodeIntegration: false
    additionalArguments: string[]
  }
}

export interface OAuthLoginIpcLike {
  handle(channel: string, listener: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown): void
  removeHandler(channel: string): void
}

export interface OAuthLoginSessionLike {
  clearStorageData(): Promise<void>
  clearAuthCache(): Promise<void>
}

export interface OAuthLoginWindowControllerOptions {
  platformOrigin: string
  preloadPath: string
  openExternal: (url: string) => Promise<void>
  getParentWindow?: () => BrowserWindow | null
  createWindow?: (options: OAuthLoginWindowFactoryOptions) => OAuthLoginWindowLike
  ipc?: OAuthLoginIpcLike
  useExternalBrowser?: () => boolean
}

export function isAllowedAuthWindowNavigation(
  candidateUrl: string,
  options: { platformOrigin: string; callbackUrl: string }
): boolean {
  if (typeof candidateUrl !== 'string' || candidateUrl.length === 0) return false
  let candidate: URL
  let platform: URL
  try {
    candidate = new URL(candidateUrl)
    platform = new URL(options.platformOrigin)
  } catch {
    return false
  }
  if (candidate.username || candidate.password) return false
  if (candidate.protocol !== 'https:' && candidate.protocol !== 'http:') return false

  if (candidate.origin === platform.origin) {
    return true
  }
  if (candidate.origin === WECHAT_AUTH_ORIGIN) {
    return true
  }
  if (options.callbackUrl) {
    try {
      const callback = new URL(options.callbackUrl)
      if (
        callback.protocol === 'http:' &&
        callback.hostname === '127.0.0.1' &&
        candidate.origin === callback.origin &&
        candidate.pathname === callback.pathname
      ) {
        return true
      }
    } catch {
      // Ignore malformed callback URL.
    }
  }
  return false
}

export function shouldOpenAuthExternalLink(candidateUrl: string): boolean {
  if (typeof candidateUrl !== 'string' || candidateUrl.length === 0 || candidateUrl.length > 2048) {
    return false
  }
  try {
    const parsed = new URL(candidateUrl)
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password
  } catch {
    return false
  }
}

export async function clearOAuthLoginSession(targetSession: OAuthLoginSessionLike): Promise<void> {
  await Promise.all([
    targetSession.clearStorageData(),
    targetSession.clearAuthCache()
  ])
}

export class OAuthLoginWindowController {
  private readonly platformOrigin: string
  private readonly createWindowFactory: (options: OAuthLoginWindowFactoryOptions) => OAuthLoginWindowLike
  private readonly ipc: OAuthLoginIpcLike
  private readonly useExternalBrowser: () => boolean

  private activeWindow: OAuthLoginWindowLike | null = null
  private suppressCancel = false
  private ipcRegistered = false

  constructor(private readonly options: OAuthLoginWindowControllerOptions) {
    this.platformOrigin = new URL(options.platformOrigin).origin
    this.createWindowFactory =
      options.createWindow ??
      ((factoryOptions) => new BrowserWindow(factoryOptions) as unknown as OAuthLoginWindowLike)
    this.ipc = options.ipc ?? ipcMain
    this.useExternalBrowser =
      options.useExternalBrowser ?? (() => process.env[buildIdentity?.authExternalVariable ?? 'CYCLESTOP_CYCLEKIT_AUTH_EXTERNAL'] === '1')
  }

  private removeIpcHandler(): void {
    if (!this.ipcRegistered) return
    this.ipcRegistered = false
    try {
      this.ipc.removeHandler(AUTH_MODAL_OPEN_EXTERNAL_CHANNEL)
    } catch {
      // Ignore cleanup errors during shutdown.
    }
  }

  private isTrustedSender(event: { sender: unknown; senderFrame?: unknown }, win: OAuthLoginWindowLike): boolean {
    if (win.isDestroyed()) return false
    if (event.sender !== win.webContents) return false
    const mainFrame = win.webContents.mainFrame
    if (mainFrame !== undefined) {
      if (!event.senderFrame || event.senderFrame !== mainFrame) return false
    } else if (!event.senderFrame) {
      return false
    }
    const frameUrl = (event.senderFrame as { url?: unknown }).url
    const candidateUrl = typeof frameUrl === 'string' && frameUrl.length > 0
      ? frameUrl
      : win.webContents.getURL()
    try {
      return new URL(candidateUrl).origin === this.platformOrigin
    } catch {
      return false
    }
  }

  close(): void {
    this.suppressCancel = true
    this.removeIpcHandler()
    const win = this.activeWindow
    this.activeWindow = null
    if (win && !win.isDestroyed()) {
      win.destroy()
    }
  }

  async open(
    authorizeUrl: string,
    context: { callbackUrl: string; onUserCancel: () => void }
  ): Promise<void> {
    if (this.useExternalBrowser()) {
      await this.options.openExternal(authorizeUrl)
      return
    }

    this.close()
    this.suppressCancel = false

    const parent = this.options.getParentWindow?.() ?? null
    const win = this.createWindowFactory({
      width: 500,
      height: 700,
      center: true,
      ...(parent && !parent.isDestroyed() ? { parent } : {}),
      modal: false,
      show: true,
      backgroundColor: '#F6F5F0',
      autoHideMenuBar: true,
      title: '登录 CycleStop',
      resizable: true,
      minimizable: false,
      maximizable: false,
      webPreferences: {
        partition: OAUTH_LOGIN_PARTITION,
        preload: this.options.preloadPath,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        additionalArguments: [`${AUTH_MODAL_ORIGIN_ARG_PREFIX}${this.platformOrigin}`]
      }
    })

    this.activeWindow = win

    this.removeIpcHandler()
    this.ipc.handle(AUTH_MODAL_OPEN_EXTERNAL_CHANNEL, async (event) => {
      if (this.activeWindow !== win || !this.isTrustedSender(event, win)) {
        throw new Error('UNTRUSTED_AUTH_MODAL_SENDER')
      }
      // Switch to system browser while keeping the same loopback listener alive.
      this.close()
      await this.options.openExternal(authorizeUrl)
    })
    this.ipcRegistered = true

    const handleBlockedUrl = (url: string) => {
      if (shouldOpenAuthExternalLink(url)) {
        void this.options.openExternal(url).catch(() => {})
      }
    }

    const navOptions = {
      platformOrigin: this.platformOrigin,
      callbackUrl: context.callbackUrl
    }

    win.webContents.on('will-navigate', (event: { preventDefault(): void }, url: string) => {
      if (!isAllowedAuthWindowNavigation(url, navOptions)) {
        event.preventDefault()
        handleBlockedUrl(url)
      }
    })

    win.webContents.on('will-redirect', (event: { preventDefault(): void }, url: string) => {
      if (!isAllowedAuthWindowNavigation(url, navOptions)) {
        event.preventDefault()
        handleBlockedUrl(url)
      }
    })

    win.webContents.setWindowOpenHandler(({ url }) => {
      if (isAllowedAuthWindowNavigation(url, navOptions)) {
        void win.loadURL(url).catch(() => {})
      } else {
        handleBlockedUrl(url)
      }
      return { action: 'deny' }
    })

    win.once('ready-to-show', () => {
      if (this.activeWindow === win && !win.isDestroyed()) {
        win.focus()
      }
    })

    win.once('closed', () => {
      const wasActive = this.activeWindow === win
      if (wasActive) {
        this.activeWindow = null
        this.removeIpcHandler()
      }
      if (wasActive && !this.suppressCancel) {
        context.onUserCancel()
      }
    })

    try {
      await win.loadURL(authorizeUrl)
    } catch (error) {
      // Ignore abort errors caused by loopback redirect completing or modal closing.
      if (this.activeWindow === win && !win.isDestroyed() && !this.suppressCancel) {
        this.close()
        throw error
      }
    }
  }
}
