import { BrowserWindow, ipcMain, type IpcMainEvent } from 'electron'
import { voiceTrace } from './voiceTrace'
import type { VoiceBridgeEvent } from '../shared/agentVoice'

export type HostPlaybackState = { state: 'idle' | 'preparing' | 'playing' | 'completed'; contextState?: string }

/** Host-owned background PCM output; survives assistant renderer hide/unmount. */
export class HostAudioSink {
  private window: BrowserWindow | null = null
  private opening: Promise<void> | null = null
  private ready = false
  constructor(private readonly preload: string, private readonly onError: (runId: string, code: string) => void = () => {}, private readonly onPlayback: (value: HostPlaybackState) => void = () => {}) {}
  start(): Promise<void> {
    if (this.opening) return this.opening
    const window = new BrowserWindow({ show: false, webPreferences: {
      preload: this.preload, sandbox: true, contextIsolation: true, nodeIntegration: false,
      backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required'
    } })
    this.window = window
    const trusted = (event: IpcMainEvent) => event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.webContents.on('will-navigate', event => event.preventDefault())
    const onError = (event: IpcMainEvent, value: unknown) => {
      if (!trusted(event) || !value || typeof value !== 'object') return
      const data = value as Record<string, unknown>
      if (typeof data.runId === 'string' && typeof data.code === 'string') { voiceTrace('sink.error', { runId: data.runId, code: data.code }); this.onError(data.runId, data.code) }
    }
    const onState = (event: IpcMainEvent, value: unknown) => {
      if (!trusted(event) || !value || typeof value !== 'object') return
      const data = value as Record<string, unknown>
      if (!['idle', 'preparing', 'playing', 'completed'].includes(String(data.state))) return
      const contextState = ['running', 'suspended', 'closed', 'uninitialized'].includes(String(data.contextState)) ? String(data.contextState) : undefined
      const state = data.state as HostPlaybackState['state']
      voiceTrace('sink.playback', { state, contextState })
      this.onPlayback({ state, contextState })
    }
    ipcMain.on('audio-sink:state', onState)
    ipcMain.on('audio-sink:error', onError)
    this.opening = new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => { cleanup(); reject(new Error('AUDIO_SINK_TIMEOUT')); window.destroy() }, 10000)
      const cleanup = () => { clearTimeout(timeout); ipcMain.off('audio-sink:ready', onReady) }
      const onReady = (event: IpcMainEvent) => { if (trusted(event)) { cleanup(); this.ready = true; voiceTrace('sink.ready'); resolve() } }
      ipcMain.on('audio-sink:ready', onReady)
      window.once('closed', () => { cleanup(); ipcMain.off('audio-sink:error', onError); ipcMain.off('audio-sink:state', onState); this.onPlayback({state:'idle',contextState:'closed'}); this.ready = false; this.opening = null; this.window = null; reject(new Error('AUDIO_SINK_CLOSED')) })
      void window.loadURL('data:text/html,<meta http-equiv="Content-Security-Policy" content="default-src %27none%27"><title>CycleStop audio output</title>').catch(() => { cleanup(); reject(new Error('AUDIO_SINK_LOAD_FAILED')); window.destroy() })
    })
    return this.opening
  }
  send(event: VoiceBridgeEvent): void {
    if (event.type === 'tts.started' || event.type === 'tts.ended' || event.type === 'tts.error' || event.type === 'tts.stopped') {
      voiceTrace('sink.receive', { type: event.type, runId: event.runId, streamId: event.audioStreamId, ...('provider' in event ? {provider:event.provider}:{}), ...('code' in event ? {code:event.code}:{}) })
    }
    if (this.ready && this.window && !this.window.isDestroyed()) this.window.webContents.send('audio-sink:event', event)
  }
  stop(): void { voiceTrace('sink.stop'); if (this.ready) this.window?.webContents.send('audio-sink:stop') }
  dispose(): void { this.stop(); this.window?.destroy() }
}
