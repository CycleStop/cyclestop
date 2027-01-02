import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import {
  AUTH_MODAL_OPEN_EXTERNAL_CHANNEL,
  clearOAuthLoginSession,
  isAllowedAuthWindowNavigation,
  OAUTH_LOGIN_PARTITION,
  OAuthLoginWindowController,
  renderOAuthLoginErrorHtml,
  shouldOpenAuthExternalLink,
  type OAuthLoginWindowFactoryOptions,
  type OAuthLoginWindowLike
} from './oauthLoginWindow'
import {
  createAuthModalBridge,
  isAllowedAuthModalOrigin,
  resolveAllowedAuthModalOrigin
} from '../preload/authModal'

vi.mock('electron', () => ({
  BrowserWindow: vi.fn(),
  ipcMain: { handle: vi.fn(), removeHandler: vi.fn() },
  contextBridge: { exposeInMainWorld: vi.fn() },
  ipcRenderer: { invoke: vi.fn() }
}))

function createFakeWindow() {
  const winEvents = new EventEmitter()
  const wcEvents = new EventEmitter()
  let destroyed = false
  let currentUrl = ''
  let windowOpenHandler: ((details: { url: string }) => { action: 'deny' | 'allow' }) | null = null
  const mainFrame = { url: 'https://example.invalid/auth' }

  const webContents = {
    on: (event: string, listener: (...args: unknown[]) => void) => { wcEvents.on(event, listener) },
    setWindowOpenHandler: (handler: (details: { url: string }) => { action: 'deny' | 'allow' }) => {
      windowOpenHandler = handler
    },
    getURL: () => currentUrl,
    isDestroyed: () => destroyed,
    mainFrame
  }

  const win: OAuthLoginWindowLike = {
    webContents,
    loadURL: vi.fn(async (url: string) => {
      currentUrl = url
      mainFrame.url = url
    }),
    show: vi.fn(),
    focus: vi.fn(),
    isDestroyed: () => destroyed,
    destroy: vi.fn(() => {
      if (destroyed) return
      destroyed = true
      winEvents.emit('closed')
    }),
    once: (event: string, listener: (...args: unknown[]) => void) => { winEvents.once(event, listener) }
  }

  return {
    win,
    winEvents,
    wcEvents,
    mainFrame,
    triggerWindowOpen: (url: string) => windowOpenHandler?.({ url })
  }
}

describe('oauthLoginWindow security & lifecycle', () => {
  it('allows only platformOrigin, WeChat QR origin, and exact loopback callback URL', () => {
    const opts = {
      platformOrigin: 'https://example.invalid',
      callbackUrl: 'http://127.0.0.1:41234/oauth/callback'
    }
    expect(isAllowedAuthWindowNavigation('https://example.invalid/oauth/authorize?x=1', opts)).toBe(true)
    expect(isAllowedAuthWindowNavigation('https://example.invalid/connect/qrconnect?appid=1', opts)).toBe(true)
    expect(isAllowedAuthWindowNavigation('http://127.0.0.1:41234/oauth/callback?code=1&state=2', opts)).toBe(true)

    // Disallowed: different loopback port, different path, arbitrary third-party, credentials, non-http(s)
    expect(isAllowedAuthWindowNavigation('http://127.0.0.1:59999/oauth/callback?code=1', opts)).toBe(false)
    expect(isAllowedAuthWindowNavigation('http://127.0.0.1:41234/other', opts)).toBe(false)
    expect(isAllowedAuthWindowNavigation('https://example.org/phish', opts)).toBe(false)
    expect(isAllowedAuthWindowNavigation('https://example.org:pass@example.invalid/auth', opts)).toBe(false)
    expect(isAllowedAuthWindowNavigation('javascript:alert(1)', opts)).toBe(false)

    expect(shouldOpenAuthExternalLink('https://example.invalid/legal/privacy')).toBe(true)
    expect(shouldOpenAuthExternalLink('http://example.org')).toBe(false)
    expect(shouldOpenAuthExternalLink('file:///etc/passwd')).toBe(false)
  })

  it('creates sandboxed modal window with persist:cyclestop-auth, opens external links safely, and cancels on user close', async () => {
    const fake = createFakeWindow()
    let capturedOptions: OAuthLoginWindowFactoryOptions | undefined
    const openExternal = vi.fn(async () => {})
    const onUserCancel = vi.fn()
    const ipcHandlers = new Map<string, (...args: unknown[]) => unknown>()

    const controller = new OAuthLoginWindowController({
      platformOrigin: 'https://example.invalid',
      preloadPath: '/app/out/preload/authModal.cjs',
      openExternal,
      createWindow: (opts) => {
        capturedOptions = opts
        return fake.win
      },
      ipc: {
        handle: (ch, fn) => { ipcHandlers.set(ch, fn as (...args: unknown[]) => unknown) },
        removeHandler: (ch) => { ipcHandlers.delete(ch) }
      },
      useExternalBrowser: () => false
    })

    await controller.open('https://example.invalid/oauth/authorize?client_id=c1', {
      callbackUrl: 'http://127.0.0.1:45123/oauth/callback',
      onUserCancel
    })

    expect(capturedOptions).toBeDefined()
    expect(capturedOptions).toMatchObject({
      width: 500,
      height: 700,
      center: true,
      modal: false,
      show: true,
      backgroundColor: '#F6F5F0'
    })
    expect((capturedOptions as OAuthLoginWindowFactoryOptions).webPreferences).toMatchObject({
      partition: OAUTH_LOGIN_PARTITION,
      preload: '/app/out/preload/authModal.cjs',
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false
    })

    // External navigation is blocked and routed to shell.openExternal
    const preventDefault = vi.fn()
    fake.wcEvents.emit('will-navigate', { preventDefault }, 'https://example.org/terms')
    expect(preventDefault).toHaveBeenCalledOnce()
    expect(openExternal).toHaveBeenCalledWith('https://example.org/terms')

    // User manually closes modal -> onUserCancel fires & IPC handler removed
    fake.winEvents.emit('closed')
    expect(onUserCancel).toHaveBeenCalledOnce()
    expect(ipcHandlers.has(AUTH_MODAL_OPEN_EXTERNAL_CHANNEL)).toBe(false)
  })

  it('handles auth-modal:open-external IPC by closing modal without cancelling loopback and opening system browser', async () => {
    const fake = createFakeWindow()
    const openExternal = vi.fn(async () => {})
    const onUserCancel = vi.fn()
    const ipcHandlers = new Map<string, (event: unknown) => Promise<void>>()

    const controller = new OAuthLoginWindowController({
      platformOrigin: 'https://example.invalid',
      preloadPath: '/app/out/preload/authModal.cjs',
      openExternal,
      createWindow: () => fake.win,
      ipc: {
        handle: (ch, fn) => { ipcHandlers.set(ch, fn as (event: unknown) => Promise<void>) },
        removeHandler: (ch) => { ipcHandlers.delete(ch) }
      },
      useExternalBrowser: () => false
    })

    const authUrl = 'https://example.invalid/oauth/authorize?client_id=c2'
    await controller.open(authUrl, {
      callbackUrl: 'http://127.0.0.1:45124/oauth/callback',
      onUserCancel
    })

    const handler = ipcHandlers.get(AUTH_MODAL_OPEN_EXTERNAL_CHANNEL)!
    // Untrusted sender rejected
    await expect(handler({ sender: {}, senderFrame: { url: 'https://example.org' } })).rejects.toThrow('UNTRUSTED_AUTH_MODAL_SENDER')

    // Trusted sender switches to system browser without cancelling loopback
    await handler({ sender: fake.win.webContents, senderFrame: fake.mainFrame })
    expect(fake.win.destroy).toHaveBeenCalledOnce()
    expect(onUserCancel).not.toHaveBeenCalled()
    expect(openExternal).toHaveBeenCalledWith(authUrl)
  })

  it('bypasses modal and uses external browser when CYCLESTOP_CYCLEKIT_AUTH_EXTERNAL=1', async () => {
    const openExternal = vi.fn(async () => {})
    const createWindow = vi.fn()
    const controller = new OAuthLoginWindowController({
      platformOrigin: 'https://example.invalid',
      preloadPath: '/app/out/preload/authModal.cjs',
      openExternal,
      createWindow,
      useExternalBrowser: () => true
    })

    await controller.open('https://example.invalid/oauth/authorize?client_id=c3', {
      callbackUrl: 'http://127.0.0.1:45125/oauth/callback',
      onUserCancel: vi.fn()
    })

    expect(createWindow).not.toHaveBeenCalled()
    expect(openExternal).toHaveBeenCalledWith('https://example.invalid/oauth/authorize?client_id=c3')
  })

  it('clears persist:cyclestop-auth storage and auth cache on logout', async () => {
    const clearStorageData = vi.fn(async () => {})
    const clearAuthCache = vi.fn(async () => {})
    await clearOAuthLoginSession({ clearStorageData, clearAuthCache })
    expect(clearStorageData).toHaveBeenCalledOnce()
    expect(clearAuthCache).toHaveBeenCalledOnce()
  })

  it('preload authModal helper resolves origin and exposes frozen bridge only for matching origin', async () => {
    expect(resolveAllowedAuthModalOrigin(['electron', '--cyclestop-auth-origin=https://example.invalid/extra'])).toBe('https://example.invalid')
    expect(resolveAllowedAuthModalOrigin(['electron'])).toBe('https://example.invalid')
    expect(isAllowedAuthModalOrigin('https://example.invalid', 'https://example.invalid')).toBe(true)
    expect(isAllowedAuthModalOrigin('https://example.org', 'https://example.invalid')).toBe(false)

    const invoke = vi.fn(async () => {})
    const bridge = createAuthModalBridge(invoke)
    expect(Object.isFrozen(bridge)).toBe(true)
    expect(bridge.isFirstPartyDesktopLogin).toBe(true)
    await bridge.openInSystemBrowser()
    expect(invoke).toHaveBeenCalledWith(AUTH_MODAL_OPEN_EXTERNAL_CHANNEL)
  })

  it('syncs dark skin backgroundColor and renders themed Chinese retry error page on ERR_FAILED / HTTP 503 instead of blank white screen', async () => {
    const fake = createFakeWindow()
    let capturedOptions: OAuthLoginWindowFactoryOptions | undefined
    const loadedUrls: string[] = []
    let failFirst = true
    fake.win.loadURL = vi.fn(async (url: string) => {
      loadedUrls.push(url)
      if (failFirst && url.startsWith('https://')) {
        failFirst = false
        throw Object.assign(new Error('ERR_FAILED (-2) loading'), { code: 'ERR_FAILED', errno: -2 })
      }
      fake.mainFrame.url = url
    })
    const openExternal = vi.fn(async () => {})
    const onUserCancel = vi.fn()

    const controller = new OAuthLoginWindowController({
      platformOrigin: 'https://web.example.invalid',
      allowedOrigins: ['https://web.example.invalid', 'https://api.example.invalid'],
      preloadPath: '/app/out/preload/authModal.cjs',
      openExternal,
      getWindowAppearance: () => ({ theme: 'dark', backgroundColor: '#0B0F16' }),
      createWindow: (opts) => {
        capturedOptions = opts
        return fake.win
      },
      ipc: { handle: vi.fn(), removeHandler: vi.fn() },
      useExternalBrowser: () => false
    })

    const authUrl = 'https://web.example.invalid/oauth/authorize?client_id=c-dark'
    await controller.open(authUrl, {
      callbackUrl: 'http://127.0.0.1:45129/oauth/callback',
      onUserCancel
    })

    // Dark skin background color applied to native BrowserWindow (zero white flash)
    expect(capturedOptions?.backgroundColor).toBe('#0B0F16')
    // Failed initial load rendered dark Chinese error & retry page via data:text/html
    expect(loadedUrls).toHaveLength(2)
    expect(loadedUrls[0]).toBe(authUrl)
    expect(loadedUrls[1]).toMatch(/^data:text\/html;charset=utf-8,/)
    const decodedHtml = decodeURIComponent(loadedUrls[1]!.slice('data:text/html;charset=utf-8,'.length))
    expect(decodedHtml).toContain('登录页面暂时无法加载')
    expect(decodedHtml).toContain('重试登录')
    expect(decodedHtml).toContain('ERR_FAILED (-2)')
    expect(decodedHtml).toContain('#0B0F16')
    expect(decodedHtml).toContain('color-scheme: dark')
    expect(onUserCancel).not.toHaveBeenCalled()

    // Clicking Retry reloads authorizeUrl cleanly
    const preventRetry = vi.fn()
    fake.wcEvents.emit('will-navigate', { preventDefault: preventRetry }, authUrl)
    expect(preventRetry).toHaveBeenCalledOnce()
    await vi.waitFor(() => expect(loadedUrls[2]).toBe(authUrl))

    // HTTP 503 navigation also transitions to themed retry error page instead of blank screen
    fake.wcEvents.emit('did-navigate', {}, authUrl, 503)
    await vi.waitFor(() => expect(loadedUrls).toHaveLength(4))
    expect(decodeURIComponent(loadedUrls[3]!)).toContain('HTTP 503')

    // Clicking Close button on error page destroys window and cancels cleanly
    const preventClose = vi.fn()
    fake.wcEvents.emit('will-navigate', { preventDefault: preventClose }, 'about:blank#close-auth-modal')
    expect(preventClose).toHaveBeenCalledOnce()
    expect(fake.win.destroy).toHaveBeenCalledOnce()
    expect(onUserCancel).toHaveBeenCalledOnce()

    // Direct helper check for light theme
    const lightHtml = renderOAuthLoginErrorHtml({
      theme: 'light',
      backgroundColor: '#F6F5F0',
      authorizeUrl: authUrl,
      detail: 'ERR_TIMED_OUT (-7)'
    })
    expect(lightHtml).toContain('color-scheme: light')
    expect(lightHtml).toContain('#F6F5F0')
    expect(lightHtml).toContain('ERR_TIMED_OUT (-7)')
  })
})
