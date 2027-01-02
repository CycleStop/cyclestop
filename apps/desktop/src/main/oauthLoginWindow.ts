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

export interface OAuthLoginWindowAppearance {
  readonly theme: 'light' | 'dark'
  readonly backgroundColor?: string | null
}

export interface OAuthLoginWindowControllerOptions {
  platformOrigin: string
  allowedOrigins?: readonly string[]
  preloadPath: string
  openExternal: (url: string) => Promise<void>
  getParentWindow?: () => BrowserWindow | null
  getWindowAppearance?: () => OAuthLoginWindowAppearance
  createWindow?: (options: OAuthLoginWindowFactoryOptions) => OAuthLoginWindowLike
  ipc?: OAuthLoginIpcLike
  useExternalBrowser?: () => boolean
}

const HEX_BG_RE = /^#[0-9a-fA-F]{6}$/
const AUTH_ERROR_CLOSE_URL = 'about:blank#close-auth-modal'
const AUTH_ERROR_EXTERNAL_URL = 'about:blank#open-external-auth'

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * Renders an opaque, theme-matched, zero-JS Chinese error & retry page inside the login BrowserWindow
 * so cold-start 503 / ERR_FAILED never leaves a stuck blank white screen.
 */
export function renderOAuthLoginErrorHtml(options: {
  readonly theme: 'light' | 'dark'
  readonly backgroundColor: string
  readonly authorizeUrl: string
  readonly detail: string
}): string {
  const isDark = options.theme === 'dark'
  const bg = HEX_BG_RE.test(options.backgroundColor)
    ? options.backgroundColor
    : isDark
      ? '#0F1218'
      : '#F6F5F0'
  const cardBg = isDark ? '#171C25' : '#FFFFFF'
  const border = isDark ? '#2A3242' : '#E5E2D9'
  const ink = isDark ? '#F3F2ED' : '#12151B'
  const muted = isDark ? '#98A4B8' : '#5A6270'
  const subtleBg = isDark ? '#1E2430' : '#EFECE4'
  const accent = isDark ? '#E84538' : '#E03A2D'
  const safeAuthUrl = escapeHtmlAttr(options.authorizeUrl)
  const safeDetail = escapeHtmlAttr(options.detail)

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'" />
<title>登录页面暂时无法加载</title>
<style>
  :root { color-scheme: ${isDark ? 'dark' : 'light'}; }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    min-height: 100vh;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 28px 20px;
    background: ${bg};
    color: ${ink};
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", "Microsoft YaHei UI", sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  main {
    width: 100%;
    max-width: 420px;
    background: ${cardBg};
    border: 1px solid ${border};
    border-radius: 14px;
    padding: 28px 24px;
  }
  .badge {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.08em;
    color: ${accent};
    margin-bottom: 12px;
  }
  .dot { width: 7px; height: 7px; border-radius: 999px; background: ${accent}; }
  h1 { margin: 0 0 10px; font-size: 20px; line-height: 1.3; font-weight: 650; }
  p { margin: 0 0 14px; font-size: 14px; line-height: 1.6; color: ${muted}; }
  .detail {
    margin: 0 0 20px;
    padding: 8px 10px;
    border-radius: 8px;
    background: ${subtleBg};
    color: ${muted};
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 12px;
    word-break: break-all;
  }
  .actions { display: grid; gap: 10px; }
  a.btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-height: 40px;
    padding: 0 16px;
    border-radius: 10px;
    font-size: 14px;
    font-weight: 600;
    text-decoration: none;
    border: 1px solid ${border};
    background: ${subtleBg};
    color: ${ink};
  }
  a.btn.primary {
    border-color: ${accent};
    background: ${accent};
    color: #FFFFFF;
  }
  a.btn.ghost {
    background: transparent;
    color: ${muted};
  }
</style>
</head>
<body>
  <main>
    <div class="badge"><span class="dot"></span>连接暂未就绪</div>
    <h1>登录页面暂时无法加载</h1>
    <p>认证服务可能正在冷启动或当前网络短暂波动，请点击下方按钮重试。</p>
    <div class="detail">${safeDetail}</div>
    <div class="actions">
      <a class="btn primary" href="${safeAuthUrl}" data-testid="auth-error-retry">重试登录</a>
      <a class="btn" href="${AUTH_ERROR_EXTERNAL_URL}" data-testid="auth-error-external">改用系统浏览器登录</a>
      <a class="btn ghost" href="${AUTH_ERROR_CLOSE_URL}" data-testid="auth-error-close">关闭窗口</a>
    </div>
  </main>
</body>
</html>`
}

export function isAllowedAuthWindowNavigation(
  candidateUrl: string,
  options: { platformOrigin: string; allowedOrigins?: readonly string[]; callbackUrl: string }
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
  if (options.allowedOrigins) {
    for (const allowed of options.allowedOrigins) {
      try {
        if (candidate.origin === new URL(allowed).origin) return true
      } catch {
        // Ignore invalid origin entries.
      }
    }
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
  private readonly allowedOrigins: readonly string[]
  private readonly createWindowFactory: (options: OAuthLoginWindowFactoryOptions) => OAuthLoginWindowLike
  private readonly ipc: OAuthLoginIpcLike
  private readonly useExternalBrowser: () => boolean

  private activeWindow: OAuthLoginWindowLike | null = null
  private suppressCancel = false
  private ipcRegistered = false

  constructor(private readonly options: OAuthLoginWindowControllerOptions) {
    this.platformOrigin = new URL(options.platformOrigin).origin
    const originSet = new Set<string>([this.platformOrigin])
    for (const raw of options.allowedOrigins ?? []) {
      try {
        originSet.add(new URL(raw).origin)
      } catch {
        // Ignore malformed optional origins.
      }
    }
    this.allowedOrigins = [...originSet]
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
    const appearance = this.options.getWindowAppearance?.()
    const windowTheme: 'light' | 'dark' = appearance?.theme === 'dark' ? 'dark' : 'light'
    const windowBg =
      appearance?.backgroundColor && HEX_BG_RE.test(appearance.backgroundColor)
        ? appearance.backgroundColor
        : windowTheme === 'dark'
          ? '#0F1218'
          : '#F6F5F0'

    const win = this.createWindowFactory({
      width: 500,
      height: 700,
      center: true,
      ...(parent && !parent.isDestroyed() ? { parent } : {}),
      modal: false,
      show: true,
      backgroundColor: windowBg,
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
    let showingErrorPage = false

    const showErrorPage = (detail: string) => {
      if (this.activeWindow !== win || win.isDestroyed() || this.suppressCancel) return
      showingErrorPage = true
      const html = renderOAuthLoginErrorHtml({
        theme: windowTheme,
        backgroundColor: windowBg,
        authorizeUrl,
        detail
      })
      void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`).catch(() => {})
    }

    const loadAuthorizeUrl = async () => {
      showingErrorPage = false
      try {
        await win.loadURL(authorizeUrl)
      } catch (error) {
        if (this.activeWindow !== win || win.isDestroyed() || this.suppressCancel) return
        const code = (error as { code?: unknown } | null)?.code
        const errno = (error as { errno?: unknown } | null)?.errno
        // Ignore benign ERR_ABORTED (-3) caused by redirect or loopback completion.
        if (code === 'ERR_ABORTED' || errno === -3) return
        const detail =
          typeof code === 'string' && typeof errno === 'number'
            ? `${code} (${errno})`
            : error instanceof Error
              ? error.message
              : '网络加载失败'
        showErrorPage(detail)
      }
    }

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
      allowedOrigins: this.allowedOrigins,
      callbackUrl: context.callbackUrl
    }

    win.webContents.on('will-navigate', (event: { preventDefault(): void }, url: string) => {
      if (showingErrorPage) {
        if (url === AUTH_ERROR_CLOSE_URL) {
          event.preventDefault()
          if (this.activeWindow === win && !win.isDestroyed()) {
            win.destroy()
          }
          return
        }
        if (url === AUTH_ERROR_EXTERNAL_URL) {
          event.preventDefault()
          this.close()
          void this.options.openExternal(authorizeUrl).catch(() => {})
          return
        }
        if (url === authorizeUrl) {
          event.preventDefault()
          void loadAuthorizeUrl()
          return
        }
      }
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

    win.webContents.on(
      'did-fail-load',
      (_event: unknown, errorCode: number, errorDescription: string, validatedURL: string, isMainFrame = true) => {
        if (!isMainFrame || errorCode === -3 || showingErrorPage) return
        if (typeof validatedURL === 'string' && validatedURL.startsWith('data:')) return
        showErrorPage(`${errorDescription || 'ERR_FAILED'} (${errorCode})`)
      }
    )

    win.webContents.on('did-navigate', (_event: unknown, url: string, httpResponseCode?: number) => {
      if (typeof url === 'string' && url.startsWith('data:')) return
      if (httpResponseCode === 502 || httpResponseCode === 503 || httpResponseCode === 504) {
        showErrorPage(`HTTP ${httpResponseCode} · 认证服务正在启动或暂时不可用`)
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

    await loadAuthorizeUrl()
  }
}
