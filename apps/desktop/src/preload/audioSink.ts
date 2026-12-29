import { ipcRenderer } from 'electron'
import { createPcmPlayer } from '../renderer/src/pcmPlayer'
import type { VoiceBridgeEvent } from '../shared/agentVoice'

// Dedicated Host window, never an assistant panel. No tokens, network, or generic IPC.
let lastState = ''
const report = (state: string) => {
  const contextState = player.contextState()
  const key = `${state}:${contextState}`
  if (key === lastState) return
  lastState = key; ipcRenderer.send('audio-sink:state', { state, contextState })
}
const player = createPcmPlayer({ onState: report, onError: (runId, code) => ipcRenderer.send('audio-sink:error', { runId, code }) })
ipcRenderer.on('audio-sink:event', (_event, event: VoiceBridgeEvent) => {
  switch (event.type) {
    case 'tts.started': player.start(event); void player.resume().catch(() => {
      player.stop(event.runId); ipcRenderer.send('audio-sink:error', { runId: event.runId, code: 'AUDIO_RESUME_FAILED' })
    }); break
    case 'audio.pcm': player.push({ ...event, pcm: new Uint8Array(event.pcm) }); break
    case 'tts.ended': player.end(event.audioStreamId); break
    case 'tts.stopped': case 'tts.error': player.stop(event.runId); break
    case 'disabled': player.stop(); break
  }
})
ipcRenderer.on('audio-sink:stop', () => player.stop())
window.addEventListener('unload', () => player.dispose())
ipcRenderer.send('audio-sink:ready')
