import { isVoiceId } from '../shared/agentVoice'

const mediaTypes = new Set(['tts.started', 'tts.ended', 'tts.stopped', 'tts.error', 'asr.error'])
const providers = new Set(['aliyun', 'tencent', 'mock', 'openai'])
const errorCodes = new Set([
  'AUTH_REVOKED', 'BIND_TIMEOUT', 'REDACTED_REMOTE_REASON', 'NO_REASON', 'MEDIA_UNAVAILABLE',
  'ASR_UPSTREAM_ERROR', 'TTS_UPSTREAM_ERROR', 'ASR_UNAVAILABLE', 'TTS_UNAVAILABLE',
  'AUDIO_SEQUENCE_INVALID', 'AUDIO_RESUME_FAILED', 'AUDIO_OUTPUT_FAILED', 'OUTPUT_FAILED'
])

/** Metadata allowlist only. Never pass protocol objects, text, PCM, URLs or authorization. */
export function voiceTrace(event: string, details: {
  type?: string; provider?: string; code?: string; runId?: string; streamId?: string;
  connectionId?: string; stage?: string; closeCode?: number;
  frames?: number; bytes?: number; contextState?: string; state?: string
} = {}): void {
  if (process.env.CYCLESTOP_ASSISTANT_TRACE !== '1') return
  const safe: Record<string, string | number> = { event, timestamp: new Date().toISOString() }
  for (const key of ['connectionId', 'stage', 'closeCode', 'type', 'provider', 'code', 'runId', 'streamId', 'frames', 'bytes', 'contextState', 'state'] as const) {
    const value = details[key]
    if (['connectionId', 'runId', 'streamId'].includes(key) && !isVoiceId(value)) continue
    if (key === 'type' && (typeof value !== 'string' || !mediaTypes.has(value))) continue
    if (key === 'provider' && (typeof value !== 'string' || !providers.has(value))) continue
    if (key === 'code' && (typeof value !== 'string' || !errorCodes.has(value))) continue
    if (typeof value === 'string' && value.length <= 128 || typeof value === 'number' && Number.isFinite(value)) safe[key] = value
  }
  console.info('[voice]', JSON.stringify(safe))
}
