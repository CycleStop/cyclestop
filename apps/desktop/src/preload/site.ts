import { contextBridge, ipcRenderer } from 'electron'

import type { SiteVoiceEvent, VoiceEnableResult } from '../shared/assistant'
import { assistantChannels } from '../shared/assistant'
import type { VoiceBridge, VoiceBridgeEvent } from '../shared/agentVoice'

contextBridge.exposeInMainWorld('cycleStopSite', {
  voice: {
    enable: (subscriptionId: string): Promise<VoiceEnableResult> => ipcRenderer.invoke('site:voice-enable', subscriptionId),
    disable: (subscriptionId: string): Promise<void> => ipcRenderer.invoke('site:voice-disable', subscriptionId),
    connectVoice: (request) => ipcRenderer.invoke(assistantChannels.connectVoice, request),
    submitVoiceTurn: (request) => ipcRenderer.invoke(assistantChannels.submitVoiceTurn, request),
    cancelVoiceTurn: (request) => ipcRenderer.invoke(assistantChannels.cancelVoiceTurn, request),
    stopSpeech: (request) => ipcRenderer.invoke(assistantChannels.stopCloudSpeech, request),
    disconnectVoice: (subscriptionId) => ipcRenderer.invoke(assistantChannels.disconnectVoice, subscriptionId),
    onVoiceEvent: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, event: VoiceBridgeEvent) => listener(event)
      ipcRenderer.on(assistantChannels.cloudVoiceEvent, handler)
      return () => ipcRenderer.removeListener(assistantChannels.cloudVoiceEvent, handler)
    },
    subscribe: (listener: (event: SiteVoiceEvent) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, event: SiteVoiceEvent) => listener(event)
      ipcRenderer.on('site:voice-event', handler)
      return () => ipcRenderer.removeListener('site:voice-event', handler)
    }
  } satisfies VoiceBridge & { subscribe(listener: (event: SiteVoiceEvent) => void): () => void },
  ...(process.platform === 'darwin' ? {
    speech: {
      play: (playbackId: string, text: string): Promise<boolean> => ipcRenderer.invoke('site:speech-play', playbackId, text),
      stop: (playbackId: string): Promise<void> => ipcRenderer.invoke('site:speech-stop', playbackId)
    }
  } : {})
})
