export type VoiceDevice = { id: string; label: string }

export type AssistantDeviceState = {
  state: 'connecting' | 'connected' | 'disconnected' | 'error'
  id?: string
  label?: string
  connectionId?: string
  voiceActive?: boolean
  error?: string
}

export type AssistantConnection = VoiceDevice & { connectionId: string }

export type VoiceEnableResult = { ok: true } | { ok: false; stage: 'host' | 'runtime' | 'device'; message?: string }

export type SiteVoiceEvent =
  | { type: 'transcript'; subscriptionId: string; captureId: string; text: string }
  | { type: 'disabled'; subscriptionId: string; message?: string }

export const assistantChannels = {
  discover: 'assistant:discover',
  connect: 'assistant:connect',
  disconnect: 'assistant:disconnect',
  status: 'assistant:status',
  discovery: 'assistant:discovery',
  open: 'assistant:open',
  enableVoice: 'site:voice-enable',
  disableVoice: 'site:voice-disable',
  voiceEvent: 'site:voice-event',
  connectVoice: 'site:cloud-voice-connect',
  submitVoiceTurn: 'site:cloud-voice-submit',
  cancelVoiceTurn: 'site:cloud-voice-cancel',
  stopCloudSpeech: 'site:cloud-speech-stop',
  disconnectVoice: 'site:cloud-voice-disconnect',
  cloudVoiceEvent: 'site:cloud-voice-event',
  playSpeech: 'site:speech-play',
  stopSpeech: 'site:speech-stop'
} as const
