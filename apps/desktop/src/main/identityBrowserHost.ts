import { BrowserWindow, ipcMain, type IpcMainEvent } from 'electron'
import { randomUUID } from 'node:crypto'
import { validatePlatformOrigin } from './externalLinks'
import type { IdentityBrowserPort } from './identityService'

const requestChannel = 'identity:request'
const responseChannel = 'identity:response'
export type IdentityRequest = { id: string; method: 'restore' | 'bootstrap' | 'authorization' | 'logout'; refresh?: boolean }

/** Dedicated same-origin SDK host. It is NOT the assistant view and has no tool/voice bridge. */
export class IdentityBrowserHost implements IdentityBrowserPort {
  private host: BrowserWindow | null = null
  private loading: Promise<void> | null = null
  private pending = new Map<string, { resolve(value: unknown): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }>()
  private disposed = false
  private readonly url: string
  constructor(private readonly options: { platformOrigin: string; allowLoopback?: boolean; preload: string; partition: string; onUnavailable(): void }) {
    const origin = validatePlatformOrigin(options.platformOrigin, options.allowLoopback)
    this.url = new URL('/desktop-auth/', origin).href
    ipcMain.on(responseChannel, this.response)
  }
  private response = (event: IpcMainEvent, value: unknown) => {
    const host = this.host
    if (!host || host.isDestroyed() || event.sender !== host.webContents || event.senderFrame !== host.webContents.mainFrame || event.senderFrame.url !== this.url) return
    if (!value || typeof value !== 'object') return
    const result = value as { id?: unknown; ok?: unknown; value?: unknown }
    if (typeof result.id !== 'string') return
    const pending = this.pending.get(result.id)
    if (!pending) return
    clearTimeout(pending.timer); this.pending.delete(result.id)
    if (result.ok === true) pending.resolve(result.value)
    else pending.reject(new Error('IDENTITY_HOST_REQUEST_FAILED'))
  }
  private unavailable() {
    for (const work of this.pending.values()) { clearTimeout(work.timer); work.reject(new Error('IDENTITY_HOST_UNAVAILABLE')) }
    this.pending.clear()
    if (!this.disposed) this.options.onUnavailable()
  }
  async start(): Promise<void> {
    if (this.disposed) throw new Error('IDENTITY_HOST_DISPOSED')
    if (this.loading) return this.loading
    if (this.host && !this.host.isDestroyed()) return
    const host = new BrowserWindow({ show: false, webPreferences: { preload: this.options.preload, partition: this.options.partition, nodeIntegration: false, contextIsolation: true, sandbox: true, backgroundThrottling: false } })
    this.host = host
    host.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    host.webContents.on('will-navigate', (event, url) => { if (url !== this.url) event.preventDefault() })
    host.webContents.on('will-redirect', (event, url) => { if (url !== this.url) event.preventDefault() })
    host.webContents.on('render-process-gone', () => { this.unavailable(); if (!host.isDestroyed()) host.destroy() })
    host.on('closed', () => { if (this.host === host) { this.host = null; this.unavailable() } })
    this.loading = new Promise<void>((resolve, reject) => {
      const finish = (error?: Error) => { clearTimeout(timer); ipcMain.removeListener('identity:ready', ready); error ? reject(error) : resolve() }
      const ready = (event: IpcMainEvent) => {
        if (event.sender === host.webContents && event.senderFrame === host.webContents.mainFrame && event.senderFrame.url === this.url) finish()
      }
      const timer = setTimeout(() => finish(new Error('IDENTITY_HOST_READY_TIMEOUT')), 20000)
      ipcMain.on('identity:ready', ready)
      void host.loadURL(this.url).catch(() => finish(new Error('IDENTITY_HOST_LOAD_FAILED')))
    }).catch(error => { if (!host.isDestroyed()) host.destroy(); throw error }).finally(() => { this.loading = null })
    await this.loading
  }
  private async request(method: IdentityRequest['method'], refresh?: boolean, signal?: AbortSignal): Promise<unknown> {
    if (!signal) await this.start()
    signal?.throwIfAborted()
    const host = this.host
    if (!host || host.isDestroyed() || host.webContents.getURL() !== this.url) throw new Error('IDENTITY_HOST_UNAVAILABLE')
    const id = randomUUID()
    return new Promise((resolve, reject) => {
      const abort = () => fail(new Error('IDENTITY_HOST_TIMEOUT'))
      const cleanup = () => {
        clearTimeout(timer)
        this.pending.delete(id)
        signal?.removeEventListener('abort', abort)
      }
      const fail = (error: Error) => { cleanup(); reject(error) }
      const timer = setTimeout(abort, 20000)
      this.pending.set(id, { resolve: value => { cleanup(); resolve(value) }, reject: fail, timer })
      signal?.addEventListener('abort', abort, { once: true })
      try { host.webContents.send(requestChannel, { id, method, ...(refresh === undefined ? {} : { refresh }) }) }
      catch { fail(new Error('IDENTITY_HOST_UNAVAILABLE')) }
    })
  }
  async restore(refresh: boolean) { return await this.request('restore', refresh) === true }
  bootstrap() { return this.request('bootstrap') }
  async authorization(signal?: AbortSignal) {
    const value = await this.request('authorization', undefined, signal)
    if (typeof value !== 'string' || !/^Bearer [^\r\n]+$/.test(value)) throw new Error('IDENTITY_HOST_AUTHORIZATION_INVALID')
    return value
  }
  async logout() { await this.request('logout') }
  dispose() {
    this.disposed = true; ipcMain.removeListener(responseChannel, this.response)
    this.unavailable()
    if (this.host && !this.host.isDestroyed()) this.host.destroy()
    this.host = null
  }
}
