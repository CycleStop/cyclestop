import { randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'

import { decodePcmFrame, VOICE_LIMITS, type VoiceBridgeEvent } from '../shared/agentVoice'
import type { AssistantDeviceState } from '../shared/assistant'
import {
  DEFAULT_PTT_CHUNK_BASE64_BYTES,
  isValidPcmBase64Chunk,
  VOICE_CAPTURE_MAX_BASE64_BYTES,
  VOICE_CAPTURE_MAX_RAW_PCM_BYTES,
  VoiceCaptureError,
  type CaptureEvent
} from '../shared/voiceCapture'
import { LocalPttMicController } from '../renderer/src/localPttMic'
import { CloudVoice, type DesktopMediaPort } from './cloudVoice'
import { LocalVoicePttRuntime } from './localVoicePtt'
import { SiteVoice } from './siteVoice'

function makePcmBase64(sampleCount: number): string {
  const buf = Buffer.alloc(sampleCount * 2)
  for (let i = 0; i < sampleCount; i += 1) {
    buf.writeInt16LE((i % 200) - 100, i * 2)
  }
  return buf.toString('base64')
}

describe('shared/voiceCapture isValidPcmBase64Chunk', () => {
  it('accepts valid 16-bit aligned base64 up to 90_000 bytes and rejects oversized/invalid payloads', () => {
    const exactMaxSamples = (VOICE_CAPTURE_MAX_BASE64_BYTES / 4) * 3 / 2 // 33,750 samples -> 67,500 bytes -> 90,000 base64 chars
    const exactMax = makePcmBase64(exactMaxSamples)
    expect(exactMax.length).toBe(VOICE_CAPTURE_MAX_BASE64_BYTES)
    expect(isValidPcmBase64Chunk(exactMax)).toBe(true)

    const tooLarge = makePcmBase64(exactMaxSamples + 2)
    expect(tooLarge.length).toBeGreaterThan(VOICE_CAPTURE_MAX_BASE64_BYTES)
    expect(isValidPcmBase64Chunk(tooLarge)).toBe(false)

    // Odd raw byte count is invalid for 16-bit s16le PCM
    const oddByteBase64 = Buffer.from([0x01, 0x02, 0x03]).toString('base64')
    expect(isValidPcmBase64Chunk(oddByteBase64)).toBe(false)

    // Empty and non-base64 strings rejected
    expect(isValidPcmBase64Chunk('')).toBe(false)
    expect(isValidPcmBase64Chunk('not!valid@base64')).toBe(false)
    expect(isValidPcmBase64Chunk(null)).toBe(false)
  })
})

describe('LocalVoicePttRuntime', () => {
  it('supports probe, submitPttCapture, acknowledgeCapture, and revokeVoice with ordered CaptureEvents', async () => {
    const statuses: AssistantDeviceState[] = []
    const events: CaptureEvent[] = []
    let idSeq = 0
    const runtime = new LocalVoicePttRuntime({
      onStatus: (s) => statuses.push(s),
      onCapture: (e) => events.push(e),
      generateId: () => `ptt-id-${++idSeq}`
    })

    let acceptedConnId: string | null = null
    await runtime.probe('sub-1', () => true, (connId) => {
      acceptedConnId = connId
      return true
    })

    expect(acceptedConnId).toBe('ptt-id-1')
    expect(runtime.getStatus()).toMatchObject({
      state: 'connected',
      id: 'local-mic-ptt',
      connectionId: 'ptt-id-1',
      voiceActive: true
    })
    expect(runtime.getCaptureStatus()).toMatchObject({
      pttState: 'idle',
      activeSubscriptionId: 'sub-1',
      activeCaptureId: null,
      micAuthorized: true,
      agentReady: true
    })

    const pcm = makePcmBase64(1024)
    const capture = runtime.submitPttCapture({
      pcmBase64: pcm,
      sampleRateHz: 16_000,
      channels: 1,
      durationMs: 64,
      requestId: 'cap-1'
    })

    expect(capture).toEqual({
      captureId: 'cap-1',
      connectionId: 'ptt-id-1',
      subscriptionId: 'sub-1'
    })
    expect(runtime.getCaptureStatus().pttState).toBe('processing')
    expect(events).toEqual([
      { event: 'capture-started', captureId: 'cap-1', connectionId: 'ptt-id-1', subscriptionId: 'sub-1' },
      { event: 'capture.audio-first', captureId: 'cap-1', connectionId: 'ptt-id-1', subscriptionId: 'sub-1' },
      { event: 'capture.pcm', captureId: 'cap-1', connectionId: 'ptt-id-1', subscriptionId: 'sub-1', pcm, sequence: 0 },
      { event: 'capture.input-ended', captureId: 'cap-1', connectionId: 'ptt-id-1', subscriptionId: 'sub-1' }
    ])

    // Acknowledge ASR completion returns PTT to idle
    runtime.acknowledgeCapture(capture, { text: '提高十瓦' })
    expect(events.at(-1)).toEqual({
      event: 'capture-completed',
      captureId: 'cap-1',
      connectionId: 'ptt-id-1',
      subscriptionId: 'sub-1'
    })
    expect(runtime.getCaptureStatus().pttState).toBe('idle')

    // Stale acknowledgement must NOT disrupt active state or emit spurious events
    const countBeforeStale = events.length
    runtime.acknowledgeCapture(capture, { error: 'stale_asr_result' })
    expect(events.length).toBe(countBeforeStale)
    expect(runtime.getCaptureStatus().pttState).toBe('idle')

    // Revoking voice disables voiceActive and transitions to revoked
    runtime.revokeVoice('sub-1')
    expect(runtime.getStatus().voiceActive).toBe(false)
    expect(runtime.getCaptureStatus().pttState).toBe('revoked')
    expect(statuses.some((s) => s.voiceActive === true)).toBe(true)
    expect(statuses.at(-1)?.voiceActive).toBe(false)
  })

  it('enforces Agent ready gate and microphone authorization gate on probe and capture submission', async () => {
    let agentReady = false
    let micAuthorized = true
    const runtime = new LocalVoicePttRuntime({
      isAgentReady: () => agentReady,
      isMicAuthorized: () => micAuthorized
    })

    // Probe blocked when Agent is not ready
    await expect(runtime.probe('sub-1', () => true, () => true)).rejects.toMatchObject({
      name: 'VoiceCaptureError',
      stage: 'runtime',
      code: 'AGENT_NOT_READY'
    })

    // Enable Agent ready -> probe succeeds
    agentReady = true
    await runtime.probe('sub-1', () => true, () => true)

    // Drop Agent ready mid-session -> submitPttCapture must reject cleanly
    agentReady = false
    expect(() =>
      runtime.submitPttCapture({
        pcmBase64: makePcmBase64(512),
        sampleRateHz: 16_000,
        channels: 1
      })
    ).toThrow(VoiceCaptureError)
    try {
      runtime.submitPttCapture({
        pcmBase64: makePcmBase64(512),
        sampleRateHz: 16_000,
        channels: 1
      })
    } catch (err) {
      expect(err).toMatchObject({ code: 'AGENT_NOT_READY', stage: 'runtime' })
    }

    // Revoke mic permission -> probe & capture both reject with MIC_PERMISSION_DENIED
    agentReady = true
    micAuthorized = false
    await expect(runtime.probe('sub-2', () => true, () => true)).rejects.toMatchObject({
      code: 'MIC_PERMISSION_DENIED',
      stage: 'device'
    })
  })

  it('strictly validates 16kHz mono s16le format and enforces <= 90_000 base64 byte cap', async () => {
    const onCapture = vi.fn()
    const runtime = new LocalVoicePttRuntime({ onCapture })
    await runtime.probe('sub-1', () => true, () => true)

    const validPcm = makePcmBase64(256)

    // Wrong sample rate
    expect(() =>
      runtime.submitPttCapture({ pcmBase64: validPcm, sampleRateHz: 48_000, channels: 1 })
    ).toThrow(/16000Hz/)

    // Wrong channel count
    expect(() =>
      runtime.submitPttCapture({ pcmBase64: validPcm, sampleRateHz: 16_000, channels: 2 })
    ).toThrow(/单声道/)

    // Empty PCM
    expect(() =>
      runtime.submitPttCapture({ pcmBase64: '', sampleRateHz: 16_000, channels: 1 })
    ).toThrow(/为空/)

    // Oversized (> 90_000 base64 bytes)
    const oversized = makePcmBase64(34_000)
    expect(oversized.length).toBeGreaterThan(VOICE_CAPTURE_MAX_BASE64_BYTES)
    try {
      runtime.submitPttCapture({ pcmBase64: oversized, sampleRateHz: 16_000, channels: 1 })
      expect.unreachable('should reject oversized PCM base64')
    } catch (err) {
      expect(err).toMatchObject({ name: 'VoiceCaptureError', code: 'PCM_CHUNK_TOO_LARGE', stage: 'device' })
    }

    // Non-base64 payload
    try {
      runtime.submitPttCapture({ pcmBase64: '!!!invalid!!!', sampleRateHz: 16_000, channels: 1 })
      expect.unreachable('should reject invalid base64')
    } catch (err) {
      expect(err).toMatchObject({ name: 'VoiceCaptureError', code: 'INVALID_PCM_BASE64', stage: 'device' })
    }

    // None of the rejected submissions emitted any CaptureEvent
    expect(onCapture).not.toHaveBeenCalled()
  })

  it('supports multi-chunk streaming capture and revokes in-flight capture cleanly on revokeVoice or stop', async () => {
    const events: CaptureEvent[] = []
    const runtime = new LocalVoicePttRuntime({ onCapture: (e) => events.push(e) })
    await runtime.probe('sub-stream', () => true, () => true)

    const chunk0 = makePcmBase64(512)
    const chunk1 = makePcmBase64(512)

    runtime.submitPttCapture({
      pcmBase64: chunk0,
      sampleRateHz: 16_000,
      channels: 1,
      requestId: 'stream-1',
      sequence: 0,
      isFinal: false
    })
    expect(runtime.getCaptureStatus().pttState).toBe('listening')

    runtime.submitPttCapture({
      pcmBase64: chunk1,
      sampleRateHz: 16_000,
      channels: 1,
      requestId: 'stream-1',
      sequence: 1,
      isFinal: false
    })

    // Revoking mid-stream emits capture-revoked and prevents further submissions
    runtime.revokeVoice('sub-stream')
    expect(events.map((e) => e.event)).toEqual([
      'capture-started',
      'capture.audio-first',
      'capture.pcm',
      'capture.pcm',
      'capture-revoked'
    ])
    expect(() =>
      runtime.submitPttCapture({
        pcmBase64: chunk0,
        sampleRateHz: 16_000,
        channels: 1
      })
    ).toThrow(VoiceCaptureError)

    runtime.stop()
    expect(runtime.getCaptureStatus().pttState).toBe('unavailable')
  })

  it('#146: 3.5s multi-chunk LocalPttMicController -> LocalVoicePttRuntime -> SiteVoice -> CloudVoice passes encodePcmFrame with zero INVALID_AUDIO_FRAME / AUDIO_SEQUENCE_INVALID', async () => {
    const legacy90kChunk = makePcmBase64(33_750) // 67,500 raw bytes -> 90,000 base64 chars (> 65,514 frame limit!)
    expect(legacy90kChunk.length).toBe(90_000)
    expect(isValidPcmBase64Chunk(legacy90kChunk)).toBe(false)

    const sessionId = randomUUID()
    const channelId = randomUUID()
    const subscriptionId = 'sub-e2e-3500ms'
    const sentMessages: Array<Record<string, unknown>> = []
    const sentFrames: Uint8Array[] = []
    const bridgeEvents: VoiceBridgeEvent[] = []
    let mediaListener: ((event: Record<string, unknown> | Buffer) => void) | null = null

    const media: DesktopMediaPort = {
      getVoiceChannelId: () => channelId,
      onMedia(listener) {
        mediaListener = listener
        return () => {
          if (mediaListener === listener) mediaListener = null
        }
      },
      sendMedia(data) {
        if (data instanceof Uint8Array) {
          sentFrames.push(data)
          return
        }
        sentMessages.push(data)
        if (data.type === 'audio.start' && typeof data.utteranceId === 'string') {
          mediaListener?.({
            type: 'audio.ready',
            utteranceId: data.utteranceId,
            provider: 'aliyun',
            model: 'paraformer-realtime-v2'
          })
        }
      }
    }

    let runtime!: LocalVoicePttRuntime
    const cloudVoice = new CloudVoice({
      url: undefined,
      send: (event) => bridgeEvents.push(event),
      acknowledge: (capture, result) => runtime.acknowledgeCapture(capture, result)
    })
    const siteVoice = new SiteVoice(
      () => {},
      (runtimeId, subId) => {
        runtime.revokeVoice(runtimeId)
        cloudVoice.cancelCapture(subId)
      },
      (event, subId) => cloudVoice.handleCapture(event, subId)
    )
    runtime = new LocalVoicePttRuntime({
      onStatus: (status) => siteVoice.handleStatus(status),
      onCapture: (event) => siteVoice.handleCapture(event)
    })

    const attached = await cloudVoice.attach({ subscriptionId, sessionId, media })
    expect(attached).toEqual({ ok: true, channelId })
    const enabled = await siteVoice.enable(
      subscriptionId,
      (runtimeId, isCurrent, accepted) => runtime.probe(runtimeId, isCurrent, accepted),
      () => true
    )
    expect(enabled).toEqual({ ok: true })

    // Record 3.5s at 48kHz (168,000 samples -> 56,000 samples @ 16kHz = 112,000 raw bytes -> 4 chunks <= 42,668 base64 chars)
    let audioProcessCb: ((e: { inputBuffer: { getChannelData: (ch: number) => Float32Array } }) => void) | null = null
    const submittedChunks: number[] = []
    const mic = new LocalPttMicController({
      generateId: () => 'cap-3500ms',
      onSubmit: async (submission) => {
        expect(submission.pcmBase64.length).toBeLessThanOrEqual(DEFAULT_PTT_CHUNK_BASE64_BYTES)
        expect(submission.pcmBase64.length).toBeLessThanOrEqual(VOICE_CAPTURE_MAX_BASE64_BYTES)
        submittedChunks.push(submission.sequence ?? -1)
        runtime.submitPttCapture(submission)
      },
      onCancel: () => runtime.cancelActivePtt(),
      getUserMedia: async () => ({ getTracks: () => [{ stop: vi.fn() }] }) as unknown as MediaStream,
      createAudioContext: () => ({
        sampleRate: 48_000,
        destination: {},
        createMediaStreamSource: () => ({ connect: vi.fn(), disconnect: vi.fn() }),
        createScriptProcessor: () => ({
          connect: vi.fn(),
          disconnect: vi.fn(),
          set onaudioprocess(fn: typeof audioProcessCb) { audioProcessCb = fn }
        }),
        close: async () => {}
      }) as unknown as AudioContext
    })

    runtime.beginPttListening()
    await mic.start()
    const frame48k = new Float32Array(48_000 * 3.5)
    for (let i = 0; i < frame48k.length; i += 1) {
      frame48k[i] = Math.sin(i / 40) * 0.4
    }
    audioProcessCb!({ inputBuffer: { getChannelData: () => frame48k } })

    const submitted = await mic.stop()
    expect(submitted).toBe(true)
    expect(submittedChunks).toEqual([0, 1, 2, 3])
    expect(bridgeEvents.some((e) => e.type === 'capture.failed')).toBe(false)
    expect(sentMessages.map((m) => m.type)).toEqual(['audio.start', 'audio.commit'])
    expect(sentFrames).toHaveLength(4)

    let totalDecodedBytes = 0
    sentFrames.forEach((frame, idx) => {
      expect(frame.byteLength).toBeLessThanOrEqual(VOICE_LIMITS.pcmFrameBytes)
      const decoded = decodePcmFrame(frame)
      expect(decoded.sequence).toBe(idx)
      expect(decoded.pcm.byteLength).toBeLessThanOrEqual(VOICE_CAPTURE_MAX_RAW_PCM_BYTES)
      totalDecodedBytes += decoded.pcm.byteLength
    })
    expect(totalDecodedBytes).toBe(56_000 * 2)

    // Simulate cloud asr.final settlement -> runtime cleanly returns to idle
    const utteranceId = sentMessages[0]!.utteranceId as string
    mediaListener!({ type: 'asr.final', utteranceId, text: '帮我加十瓦' })
    expect(runtime.getCaptureStatus().pttState).toBe('idle')
    expect(bridgeEvents.some((e) => e.type === 'asr.final')).toBe(true)

    cloudVoice.disconnect()
    runtime.stop()
  })

  it('#146: surfaces real cloud capture failure instead of masking with AUDIO_SEQUENCE_INVALID on subsequent chunks', async () => {
    let runtime!: LocalVoicePttRuntime
    const emitted: CaptureEvent[] = []
    runtime = new LocalVoicePttRuntime({
      onCapture: (event) => {
        emitted.push(event)
        // Simulate CloudVoice synchronously failing & acknowledging Chunk 0
        if (event.event === 'capture.pcm' && event.sequence === 0) {
          runtime.acknowledgeCapture(event, { error: 'VOICE_SEND_OVERFLOW' })
        }
      }
    })
    await runtime.probe('sub-fail', () => true, () => true)

    const chunk = makePcmBase64(512)
    try {
      runtime.submitPttCapture({
        pcmBase64: chunk,
        sampleRateHz: 16_000,
        channels: 1,
        requestId: 'cap-overflow',
        sequence: 0,
        isFinal: false
      })
      expect.unreachable('should surface synchronous cloud failure on chunk 0')
    } catch (error) {
      expect(error).toMatchObject({ name: 'VoiceCaptureError', code: 'VOICE_SEND_OVERFLOW' })
    }

    // Even if a caller attempts to submit sequence 1 for the same captureId, it MUST surface
    // the original VOICE_SEND_OVERFLOW rather than starting a fresh session and throwing AUDIO_SEQUENCE_INVALID.
    try {
      runtime.submitPttCapture({
        pcmBase64: chunk,
        sampleRateHz: 16_000,
        channels: 1,
        requestId: 'cap-overflow',
        sequence: 1,
        isFinal: true
      })
      expect.unreachable('should surface original failure code on chunk 1')
    } catch (error) {
      expect(error).toMatchObject({ name: 'VoiceCaptureError', code: 'VOICE_SEND_OVERFLOW' })
    }

    expect(emitted.filter((e) => e.event === 'capture-started')).toHaveLength(1)
    expect(emitted.some((e) => e.event === 'capture.input-ended')).toBe(false)
  })
})
