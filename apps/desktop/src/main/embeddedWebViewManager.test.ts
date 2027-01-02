import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import {
  EMBEDDED_WEB_DEFAULT_DARK_BG,
  EMBEDDED_WEB_DEFAULT_LIGHT_BG,
  EmbeddedWebViewManager,
  resolveEmbeddedWebBackgroundColor,
  type EmbeddedWebContentsLike,
  type EmbeddedWebHostWindowLike,
  type EmbeddedWebViewLike
} from './embeddedWebViewManager'

vi.mock('electron', () => ({
  BrowserWindow: vi.fn(),
  WebContentsView: vi.fn(),
  screen: { on: vi.fn(), removeListener: vi.fn() }
}))

function createFakeEmbeddedHost() {
  const winEvents = new EventEmitter()
  const wcEvents = new EventEmitter()
  let currentUrl = ''
  const setBackgroundColor = vi.fn()
  const executeJavaScript = vi.fn(async (_code: string) => undefined)

  const webContents: EmbeddedWebContentsLike = {
    loadURL: vi.fn(async (url: string) => {
      currentUrl = url
    }),
    reload: vi.fn(),
    getURL: () => currentUrl,
    isDestroyed: () => false,
    executeJavaScript,
    setWindowOpenHandler: vi.fn(),
    on: (event: string, listener: (...args: unknown[]) => void) => {
      wcEvents.on(event, listener)
    },
    destroy: vi.fn()
  }

  const view: EmbeddedWebViewLike = {
    webContents,
    setBounds: vi.fn(),
    setVisible: vi.fn(),
    setBackgroundColor
  }

  const hostWindow: EmbeddedWebHostWindowLike = {
    getContentSize: () => [1440, 900],
    isDestroyed: () => false,
    on: (event, listener) => {
      winEvents.on(event, listener)
    },
    removeListener: (event, listener) => {
      winEvents.removeListener(event, listener)
    },
    once: (event, listener) => {
      winEvents.once(event, listener)
    },
    contentView: {
      addChildView: vi.fn(),
      removeChildView: vi.fn()
    }
  }

  return { view, hostWindow, setBackgroundColor, executeJavaScript }
}

describe('EmbeddedWebViewManager native surface background synchronization', () => {
  it('resolves skin hex colors safely and falls back to theme defaults for invalid inputs', () => {
    expect(resolveEmbeddedWebBackgroundColor('dark', '#0B0F16')).toBe('#0B0F16')
    expect(resolveEmbeddedWebBackgroundColor('light', '#EFF6ED')).toBe('#EFF6ED')
    expect(resolveEmbeddedWebBackgroundColor('dark', 'not-a-hex')).toBe(EMBEDDED_WEB_DEFAULT_DARK_BG)
    expect(resolveEmbeddedWebBackgroundColor('light', null)).toBe(EMBEDDED_WEB_DEFAULT_LIGHT_BG)
  })

  it('calls view.setBackgroundColor on WebContentsView creation and on every theme/skin update', async () => {
    const { view, hostWindow, setBackgroundColor, executeJavaScript } = createFakeEmbeddedHost()
    const manager = new EmbeddedWebViewManager({
      platformOrigin: 'https://web.example.invalid',
      preloadPath: '/app/out/preload/embeddedWeb.cjs',
      openExternal: vi.fn(),
      hostWindow,
      initialTheme: 'dark',
      initialBackgroundColor: '#0B0F16',
      createView: () => view,
      screen: null
    })

    // First show creates WebContentsView and immediately paints dark skin backgroundColor
    await manager.show({ tab: 'calendar', theme: 'dark' })
    expect(setBackgroundColor).toHaveBeenCalledWith('#0B0F16')

    // Switching dark skin updates native WebContentsView backgroundColor immediately
    manager.setThemeState('dark', '#0E141F')
    expect(setBackgroundColor).toHaveBeenLastCalledWith('#0E141F')

    // Switching to light skin via syncTheme updates both native backgroundColor and DOM dataset
    await manager.syncTheme('light', '#EFF6ED')
    expect(setBackgroundColor).toHaveBeenLastCalledWith('#EFF6ED')
    expect(executeJavaScript).toHaveBeenCalledTimes(1)
    expect(String(executeJavaScript.mock.calls[0]?.[0] ?? '')).toContain("dataset.csTheme = 'light'")

    // Switching back to dark without explicit hex falls back cleanly to dark default (never white)
    await manager.syncTheme('dark')
    expect(setBackgroundColor).toHaveBeenLastCalledWith(EMBEDDED_WEB_DEFAULT_DARK_BG)

    manager.dispose()
  })
})
