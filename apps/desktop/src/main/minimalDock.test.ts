import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, test, vi } from 'vitest'
import type { DesktopLocalApi } from '../shared/contracts'

test('Dock restore exits minimal mode via the training preload and reveals the same window', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'dock-test-'))
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  const renderer = new EventEmitter()
  const frame = { url: '' }
  const webContents = {
    mainFrame: frame,
    getURL: () => frame.url,
    send: (channel: string, value: unknown) => renderer.emit(channel, {}, value)
  }
  const bounds = { x: 30, y: 40, width: 1300, height: 800 }
  const win = Object.assign(new EventEmitter(), {
    webContents, isDestroyed: () => false, isFullScreen: () => false,
    isMaximized: () => false, isMinimized: () => true,
    getNormalBounds: () => bounds, getBounds: () => bounds, setBounds: vi.fn(),
    setWindowButtonPosition: vi.fn(), setWindowButtonVisibility: vi.fn(),
    setVisibleOnAllWorkspaces: vi.fn(), setAlwaysOnTop: vi.fn(),
    setFullScreenable: vi.fn(), setContentSize: vi.fn(), setMinimumSize: vi.fn(),
    setPosition: vi.fn(), setResizable: vi.fn(),
    restore: vi.fn(), show: vi.fn(), moveTop: vi.fn(), focus: vi.fn(),
    // Stop at navigation: never start a native runtime or touch a real trainer.
    loadFile: (file: string) => {
      frame.url = pathToFileURL(file).href
      return new Promise<void>(() => {})
    }
  })
  let menu: { label: string; click(): void }[] = []
  let api: DesktopLocalApi | undefined
  const handlers = new Map<string, (event: unknown, value: unknown) => unknown>()
  let start!: () => void
  const ready = new Promise<void>(resolve => { start = resolve })
  const app = Object.assign(new EventEmitter(), {
    isPackaged: false, getAppPath: () => process.cwd(), getPath: () => profile,
    whenReady: () => ready, exit: vi.fn(),
    dock: { setMenu: (items: typeof menu) => { menu = items } }
  })
  vi.doMock('electron', () => ({
    app, nativeTheme: {}, screen: { getDisplayMatching: () => ({ workArea: bounds }) },
    session: {}, systemPreferences: {}, dialog: {}, shell: {},
    Menu: { buildFromTemplate: (items: typeof menu) => items },
    BrowserWindow: class { constructor() { return win } },
    ipcMain: { handle: (name: string, fn: (event: unknown, value: unknown) => unknown) => handlers.set(name, fn) },
    ipcRenderer: Object.assign(renderer, {
      invoke: async (name: string, value: unknown) =>
        handlers.get(name)!({ sender: webContents, senderFrame: frame }, value)
    }),
    contextBridge: { exposeInMainWorld: (name: string, bridge: DesktopLocalApi) => {
      if (name === 'cycleStopDesktop') api = bridge
    } }
  }))
  vi.doMock('./openPacksHost', () => ({
    resolvePackMode: () => 'demo', resolveOpenPacksDirectory: () => profile,
    resolveLocalPacksRoot: () => profile,
    OpenPacksHostService: { create: async () => ({ getSegments: () => [] }) }
  }))
  vi.doMock('./segmentCatalogService', () => ({
    resolveSegmentDirectory: () => profile, loadSegmentCatalogWithOpenPacks: async () => ({})
  }))
  vi.stubEnv('ELECTRON_RENDERER_URL', '')
  vi.stubEnv('CYCLESTOP_RUNTIME_MODE', 'offline')
  try {
    await import('../preload/index')
    await import('./index')
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    start()
    await vi.waitFor(() => expect(frame.url).toMatch(/^file:/))
    expect(app.exit).not.toHaveBeenCalled()
    const restored = vi.fn()
    const unsubscribe = api!.onExitMinimalMode!(restored)
    const enter = () => api!.setMinimalWindowMode!({ active: true, layout: 'portrait', alwaysOnTop: true })
    await enter()
    expect(win.setAlwaysOnTop).toHaveBeenCalledWith(true, 'floating', 1)
    expect(menu.map(item => item.label)).toEqual(['还原主窗口', '显示窗口'])
    menu[1].click()
    expect(restored).not.toHaveBeenCalled()
    expect(win.restore).toHaveBeenCalledTimes(1)
    for (const fn of [win.restore, win.show, win.moveTop, win.focus]) fn.mockClear()
    menu[0].click()
    expect(restored).toHaveBeenCalledTimes(1)
    expect(menu.map(item => item.label)).toEqual(['显示窗口'])
    expect(win.setBounds).toHaveBeenCalledWith(bounds)
    expect(win.restore).toHaveBeenCalledTimes(1)
    expect(win.moveTop).toHaveBeenCalledTimes(1)
    // Both the controller and the Dock handler can request visibility and focus.
    for (const fn of [win.show, win.focus]) {
      expect(fn.mock.invocationCallOrder.at(-1)).toBeGreaterThan(win.restore.mock.invocationCallOrder[0])
    }
    unsubscribe()
    await enter()
    menu[0].click()
    expect(restored).toHaveBeenCalledTimes(1)
    win.restore.mockClear()
    app.emit('activate')
    expect(win.restore).toHaveBeenCalledTimes(1)
    // A frame with the right URL but the wrong identity cannot drive the window.
    expect(() => handlers.get('window:set-minimal-mode')!(
      { sender: webContents, senderFrame: { ...frame } }, { active: false }
    )).toThrow()
  } finally {
    Object.defineProperty(process, 'platform', platform)
    vi.unstubAllEnvs()
    vi.doUnmock('electron')
    vi.doUnmock('./openPacksHost')
    vi.doUnmock('./segmentCatalogService')
    rmSync(profile, { recursive: true, force: true })
  }
})
