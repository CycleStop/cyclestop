/** Universal voice wire contract v1 for CycleStop CycleKit (no credentials or provider SDKs). */
export const VOICE_PROTOCOL_VERSION = 1 as const
export const VOICE_WS_PATH = '/agent/voice/ws'
export const VOICE_LIMITS = {
  pcmHeaderBytes: 21,
  pcmFrameBytes: 64 * 1024,
  wsPayloadBytes: 576 * 1024,
  turnInputBytes: 512 * 1024,
  pendingSendBytes: 2 * 1024 * 1024,
  playbackBytes: 16 * 1024 * 1024,
  readyBufferBytes: 16000 * 2 * 10,
  readyTimeoutMs: 10_000,
  recordingTimeoutMs: 120_000,
  recognitionTimeoutMs: 18_000,
  pingIntervalMs: 10_000
} as const
export const ASR_FORMAT = { encoding: 'pcm_s16le', sampleRate: 16000, channels: 1 } as const
export const TTS_FORMAT = { encoding: 'pcm_s16le', sampleRate: 24000, channels: 1 } as const
export interface ProviderSelection { provider?: string; model?: string }
export interface TtsSelection extends ProviderSelection { enabled: boolean; voice?: string }
export interface CsVoiceOptions { channelId?: string; tts: TtsSelection }
export type AudioFormat = typeof ASR_FORMAT | typeof TTS_FORMAT
export type AudioStart = { v: 1; type: 'audio.start'; requestId: string; utteranceId: string; format: typeof ASR_FORMAT; asr?: ProviderSelection }
export type TurnSubmit<Input = unknown> = { v: 1; type: 'turn.submit'; requestId: string; utteranceId: string; historyRevision: string; input: Input }
export type VoiceClientMessage<Input = unknown> =
  | AudioStart
  | TurnSubmit<Input>
  | { v: 1; type: 'audio.commit' | 'audio.cancel'; utteranceId: string }
  | { v: 1; type: 'turn.cancel' | 'tts.stop'; runId: string }
type ServerBase = { v: 1; sessionId: string }
export type VoiceServerEvent<AguiEvent = unknown> = ServerBase & (
  | { type: 'voice.ready'; channelId: string }
  | { type: 'audio.ready'; utteranceId: string; provider: string; model: string }
  | { type: 'asr.partial' | 'asr.final'; utteranceId: string; text: string }
  | { type: 'asr.error'; utteranceId: string; code: string }
  | { type: 'agent.event'; runId: string; event: AguiEvent }
  | { type: 'turn.rejected'; requestId: string; runId: string; code: string; httpStatus: number }
  | { type: 'tts.started'; runId: string; audioStreamId: string; format: typeof TTS_FORMAT; provider: string; model: string; voice: string }
  | { type: 'tts.ended'; runId: string; audioStreamId: string }
  | { type: 'tts.error'; runId: string; audioStreamId?: string; code: string }
  | { type: 'tts.stopped'; runId: string; audioStreamId?: string }
  | { type: 'request.error'; requestId?: string; code: string }
)

export type VoiceConnectRequest = { subscriptionId: string; sessionId: string; authorization: string; asr?: ProviderSelection }
export type VoiceConnectResult = { ok: true; channelId: string } | { ok: false; stage: 'host' | 'runtime' | 'device' | 'cloud'; code?: string }
export type VoiceSubmitRequest<Input = unknown> = Omit<TurnSubmit<Input>, 'v' | 'type'> & { subscriptionId: string }
export type VoiceRunRequest = { subscriptionId: string; runId: string }
type CaptureIdentity = { subscriptionId: string; captureId: string; connectionId: string; utteranceId: string }
export type VoiceBridgeEvent<AguiEvent = unknown> =
  | (VoiceServerEvent<AguiEvent> & { subscriptionId: string; captureId?: string; connectionId?: string })
  | (CaptureIdentity & { type: 'capture.audio-first' | 'capture.input-ended' })
  | (CaptureIdentity & { type: 'capture.failed'; code: string })
  | { type: 'audio.pcm'; subscriptionId: string; sessionId: string; audioStreamId: string; sequence: number; pcm: ArrayBuffer }
  | { type: 'disabled' | 'input.disabled'; subscriptionId: string; code?: string }
export interface VoiceBridge<Input = unknown, AguiEvent = unknown> {
  connectVoice(request: VoiceConnectRequest): Promise<VoiceConnectResult>
  submitVoiceTurn(request: VoiceSubmitRequest<Input>): Promise<void>
  cancelVoiceTurn(request: VoiceRunRequest): Promise<void>
  stopSpeech(request: VoiceRunRequest): Promise<void>
  disconnectVoice(subscriptionId: string): Promise<void>
  onVoiceEvent(listener: (event: VoiceBridgeEvent<AguiEvent>) => void): () => void
  enable(subscriptionId: string): Promise<{ ok: true } | { ok: false; stage: 'host' | 'runtime' | 'device'; message?: string }>
  disable(subscriptionId: string): Promise<void>
}
type RuntimeCapture = { captureId: string; subscriptionId: string; connectionId: string }
export type VoiceCaptureEvent = RuntimeCapture & (
  | { type: 'capture.audio-first'; format: typeof ASR_FORMAT }
  | { type: 'capture.pcm'; sequence: number; pcm: string }
  | { type: 'capture.input-ended' }
  | { type: 'capture.failed'; code: string }
)
export type VoiceCaptureReceipt = RuntimeCapture & ({ ok: true; text: string } | { ok: false; code: string })

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export function isVoiceId(value: unknown): value is string { return typeof value === 'string' && uuid.test(value) }
export function encodePcmFrame(streamId: string, sequence: number, pcm: Uint8Array): Uint8Array {
  if (!isVoiceId(streamId) || !Number.isInteger(sequence) || sequence < 0 || sequence > 0xffffffff || !pcm.byteLength || pcm.byteLength % 2 || pcm.byteLength + 21 > VOICE_LIMITS.pcmFrameBytes) throw new Error('INVALID_AUDIO_FRAME')
  const result = new Uint8Array(21 + pcm.byteLength); result[0] = 1
  const hex = streamId.replaceAll('-', '')
  for (let i = 0; i < 16; i++) result[1 + i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  new DataView(result.buffer).setUint32(17, sequence, false); result.set(pcm, 21); return result
}
export function decodePcmFrame(frame: Uint8Array): { streamId: string; sequence: number; pcm: Uint8Array } {
  if (frame.byteLength <= 21 || frame.byteLength > VOICE_LIMITS.pcmFrameBytes || frame[0] !== 1 || (frame.byteLength - 21) % 2) throw new Error('INVALID_AUDIO_FRAME')
  const hex = Array.from(frame.subarray(1, 17), byte => byte.toString(16).padStart(2, '0')).join('')
  const streamId = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
  return { streamId, sequence: new DataView(frame.buffer, frame.byteOffset, frame.byteLength).getUint32(17, false), pcm: frame.subarray(21) }
}
export function pcm16ToFloat32(pcm: Uint8Array): Float32Array {
  if (pcm.byteLength % 2) throw new Error('INVALID_AUDIO_FRAME')
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength), samples = new Float32Array(pcm.byteLength / 2)
  for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(i * 2, true) / 32768
  return samples
}
