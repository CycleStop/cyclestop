import { VOICE_LIMITS } from './agentVoice'
import type { AssistantDeviceState } from './assistant'
import { LOCAL_VOICE_PTT_DEFAULTS } from './runtimeBridge'

/**
 * Shared neutral voice capture contract (`WP-M2-05` / `P1-9`).
 *
 * Extracted from `assistantRuntime.ts` so `siteVoice.ts`, `cloudVoice.ts`,
 * `desktopVoice.ts`, `desktopIntegration.ts`, and `localVoicePtt.ts` share a
 * single VOICE-free voice capture interface before M3 removes `assistantRuntime.ts`.
 */

/**
 * Maximum 16-bit (`s16le`) aligned raw PCM bytes that fit inside a single CloudVoice
 * binary frame: `VOICE_LIMITS.pcmFrameBytes (65_536) - VOICE_LIMITS.pcmHeaderBytes (21) = 65_515`,
 * rounded down to an even 2-byte boundary -> `65_514` bytes.
 */
export const VOICE_CAPTURE_MAX_RAW_PCM_BYTES =
  Math.floor((VOICE_LIMITS.pcmFrameBytes - VOICE_LIMITS.pcmHeaderBytes) / 2) * 2

/**
 * Maximum base64 character length that decodes within `VOICE_CAPTURE_MAX_RAW_PCM_BYTES`
 * (`65_514` raw bytes -> `87_352` base64 chars), guaranteeing every validated chunk
 * fits `encodePcmFrame` without throwing `INVALID_AUDIO_FRAME`.
 */
export const VOICE_CAPTURE_MAX_BASE64_BYTES =
  Math.ceil(VOICE_CAPTURE_MAX_RAW_PCM_BYTES / 3) * 4

/**
 * Safe default renderer PTT chunk cap: 1.0s of 16kHz mono s16le PCM
 * (`16_000` samples = `32_000` raw bytes = `42_668` base64 chars), leaving
 * >33 KB headroom below `VOICE_LIMITS.pcmFrameBytes - VOICE_LIMITS.pcmHeaderBytes`.
 */
export const DEFAULT_PTT_CHUNK_BASE64_BYTES = 42_668 as const

export const VOICE_CAPTURE_FORMAT = LOCAL_VOICE_PTT_DEFAULTS

export type Capture = {
  captureId: string
  connectionId: string
  subscriptionId: string
}

export type CaptureEvent = Capture & (
  | {
      event:
        | 'capture-started'
        | 'capture-revoked'
        | 'capture-completed'
        | 'capture.audio-first'
        | 'capture.input-ended'
    }
  | { event: 'capture-failed'; error?: string }
  | { event: 'capture.pcm'; pcm: string; sequence: number }
  | { event: 'transcript'; text: string }
)

export type VoiceCaptureEvent = CaptureEvent

export class VoiceCaptureError extends Error {
  constructor(
    readonly stage: 'runtime' | 'device',
    message: string,
    readonly code?: string
  ) {
    super(message)
    this.name = 'VoiceCaptureError'
  }
}

export type VoiceCapturePttState = 'idle' | 'listening' | 'processing' | 'revoked' | 'unavailable'

export type VoiceCaptureStatus = {
  pttState: VoiceCapturePttState
  deviceState: AssistantDeviceState
  activeSubscriptionId: string | null
  activeCaptureId: string | null
  micAuthorized: boolean
  agentReady: boolean
  lastError?: string
}

export type VoicePttCaptureSubmission = {
  pcmBase64: string
  sampleRateHz: number
  channels: number
  durationMs?: number
  requestId?: string
  sequence?: number
  isFinal?: boolean
}

export type VoiceCaptureProbe = (
  subscriptionId: string,
  isCurrent: () => boolean,
  accepted: (connectionId: string) => boolean
) => Promise<void>

export interface VoiceCaptureRuntime {
  getStatus(): AssistantDeviceState
  getCaptureStatus?(): VoiceCaptureStatus
  probe: VoiceCaptureProbe
  revokeVoice(subscriptionId: string): void
  acknowledgeCapture(capture: Capture, result: { text: string } | { error: string }): void
  onCapture?(listener: (event: CaptureEvent) => void): () => void
  onStatus?(listener: (status: AssistantDeviceState) => void): () => void
  start?(): Promise<void> | void
  stop(): Promise<void> | void
}

const STRICT_BASE64_PATTERN =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/

export function decodedBase64ByteLength(pcm: string): number {
  const padding = pcm.endsWith('==') ? 2 : pcm.endsWith('=') ? 1 : 0
  return (pcm.length / 4) * 3 - padding
}

/**
 * Validates that a base64 PCM payload is strictly non-empty, valid base64,
 * within the single CloudVoice binary frame budget (`decodedBytes + 21 <= 65_536`),
 * and aligned to 16-bit (`s16le`) sample boundaries.
 */
export function isValidPcmBase64Chunk(
  pcm: unknown,
  maxBase64Bytes: number = VOICE_CAPTURE_MAX_BASE64_BYTES,
  maxRawBytes: number = VOICE_CAPTURE_MAX_RAW_PCM_BYTES
): pcm is string {
  if (typeof pcm !== 'string' || pcm.length === 0 || pcm.length > maxBase64Bytes) {
    return false
  }
  if (!STRICT_BASE64_PATTERN.test(pcm)) {
    return false
  }
  const decodedBytes = decodedBase64ByteLength(pcm)
  return decodedBytes > 0 && decodedBytes % 2 === 0 && decodedBytes <= maxRawBytes
}
