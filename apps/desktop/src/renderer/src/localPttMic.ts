import {
  DEFAULT_PTT_CHUNK_BASE64_BYTES,
  VOICE_CAPTURE_FORMAT,
  VOICE_CAPTURE_MAX_BASE64_BYTES,
  VoiceCaptureError,
  type VoicePttCaptureSubmission
} from '../../shared/voiceCapture'

export const TARGET_SAMPLE_RATE_HZ = VOICE_CAPTURE_FORMAT.sampleRateHz
export const TARGET_CHANNELS = VOICE_CAPTURE_FORMAT.channels

/**
 * Maximum number of 16-bit PCM samples whose base64 encoding stays strictly `<= maxBase64Bytes`.
 * Each int16 sample is 2 bytes; base64 expands 3 raw bytes into 4 chars.
 */
export function maxPcmSamplesForBase64Cap(
  maxBase64Bytes: number = DEFAULT_PTT_CHUNK_BASE64_BYTES
): number {
  const maxRawBytes = Math.floor(maxBase64Bytes / 4) * 3
  return Math.floor(maxRawBytes / 2)
}

/**
 * Pure resampler converting mono Float32 microphone samples at `inputSampleRate`
 * into 16,000 Hz mono signed 16-bit PCM (`Int16Array`).
 *
 * Uses box-averaging when downsampling (`inputSampleRate > 16000`) to avoid aliasing,
 * and linear interpolation when upsampling (`inputSampleRate < 16000`).
 */
export function downsampleTo16kS16lePcm(
  input: Float32Array,
  inputSampleRate: number,
  targetSampleRate: number = TARGET_SAMPLE_RATE_HZ
): Int16Array {
  if (!Number.isFinite(inputSampleRate) || inputSampleRate <= 0) {
    throw new RangeError(`Invalid input sample rate: ${inputSampleRate}`)
  }
  if (!Number.isFinite(targetSampleRate) || targetSampleRate <= 0) {
    throw new RangeError(`Invalid target sample rate: ${targetSampleRate}`)
  }
  if (input.length === 0) {
    return new Int16Array(0)
  }

  const floatToInt16 = (sample: number): number => {
    if (!Number.isFinite(sample)) return 0
    const clamped = Math.max(-1, Math.min(1, sample))
    return clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff)
  }

  if (Math.abs(inputSampleRate - targetSampleRate) < 1e-6) {
    const out = new Int16Array(input.length)
    for (let i = 0; i < input.length; i += 1) {
      out[i] = floatToInt16(input[i])
    }
    return out
  }

  const ratio = inputSampleRate / targetSampleRate
  const outputLength = Math.max(1, Math.floor(input.length / ratio))
  const out = new Int16Array(outputLength)

  if (ratio > 1) {
    for (let i = 0; i < outputLength; i += 1) {
      const start = Math.floor(i * ratio)
      const end = Math.min(input.length, Math.max(start + 1, Math.floor((i + 1) * ratio)))
      let sum = 0
      for (let j = start; j < end; j += 1) {
        sum += input[j]
      }
      out[i] = floatToInt16(sum / (end - start))
    }
  } else {
    for (let i = 0; i < outputLength; i += 1) {
      const pos = i * ratio
      const idx = Math.floor(pos)
      const frac = pos - idx
      const a = input[Math.min(idx, input.length - 1)]
      const b = input[Math.min(idx + 1, input.length - 1)]
      out[i] = floatToInt16(a + (b - a) * frac)
    }
  }

  return out
}

/**
 * Encodes an `Int16Array` explicitly as little-endian (`s16le`) standard base64.
 * Works identically in Electron Renderer (Web) and Node.js test environments.
 */
export function encodePcmBase64(pcm: Int16Array): string {
  if (pcm.length === 0) return ''
  const bytes = new Uint8Array(pcm.length * 2)
  const view = new DataView(bytes.buffer)
  for (let i = 0; i < pcm.length; i += 1) {
    view.setInt16(i * 2, pcm[i], true)
  }
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')
  }
  let binary = ''
  const chunkSize = 0x8000
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const slice = bytes.subarray(offset, offset + chunkSize)
    binary += String.fromCharCode(...slice)
  }
  return btoa(binary)
}

/**
 * Splits a 16kHz s16le `Int16Array` into ordered base64 chunks, guaranteeing
 * every chunk has `chunk.length <= maxBase64Bytes` (default `42_668` base64 chars =
 * `32_000` raw PCM bytes = 1.0s, strictly within CloudVoice's `65_536 - 21` frame cap).
 */
export function splitPcmToBase64Chunks(
  pcm: Int16Array,
  maxBase64Bytes: number = DEFAULT_PTT_CHUNK_BASE64_BYTES
): string[] {
  if (pcm.length === 0) return []
  const maxSamples = maxPcmSamplesForBase64Cap(maxBase64Bytes)
  if (maxSamples < 1) {
    throw new RangeError(`maxBase64Bytes too small for 16-bit PCM: ${maxBase64Bytes}`)
  }
  const chunks: string[] = []
  for (let offset = 0; offset < pcm.length; offset += maxSamples) {
    const slice = pcm.subarray(offset, Math.min(pcm.length, offset + maxSamples))
    chunks.push(encodePcmBase64(slice))
  }
  return chunks
}

/**
 * Returns true when focus is inside an editable form field so `Space` and `P`
 * shortcuts are suppressed while the user is typing.
 */
export function shouldSuppressPttShortcut(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false
  const element = target as {
    closest?: (selector: string) => unknown
    tagName?: string
    isContentEditable?: boolean
  }
  if (typeof element.closest === 'function') {
    if (element.closest('input, textarea, select, [contenteditable]')) return true
  }
  const tag = element.tagName?.toUpperCase()
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  return element.isContentEditable === true
}

export type LocalPttMicState = 'idle' | 'listening' | 'error'

export type LocalPttMicOptions = {
  onSubmit: (submission: VoicePttCaptureSubmission) => Promise<void> | void
  onCancel?: () => Promise<void> | void
  onStateChange?: (state: LocalPttMicState, error?: VoiceCaptureError) => void
  maxCaptureDurationMs?: number
  maxBase64Bytes?: number
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>
  createAudioContext?: () => AudioContext
  generateId?: () => string
}

const WORKLET_PROCESSOR_NAME = 'cyclestop-local-ptt-processor'
const WORKLET_PROCESSOR_SOURCE = `
class CycleStopPttProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0]
    if (input && input[0] && input[0].length > 0) {
      this.port.postMessage(new Float32Array(input[0]))
    }
    return true
  }
}
registerProcessor('${WORKLET_PROCESSOR_NAME}', CycleStopPttProcessor)
`

const DEFAULT_MAX_CAPTURE_DURATION_MS = 15_000

function concatFloat32(chunks: Float32Array[]): Float32Array {
  let total = 0
  for (const chunk of chunks) total += chunk.length
  const merged = new Float32Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.length
  }
  return merged
}

type LocalPttAudioSession = {
  epoch: number
  requestId: string
  stream: MediaStream
  audioContext: AudioContext | null
  sourceNode: MediaStreamAudioSourceNode | null
  processorNode: AudioNode | null
  workletObjectUrl: string | null
  maxDurationTimer: ReturnType<typeof setTimeout> | null
  samples: Float32Array[]
  inputSampleRate: number
  startedAt: number
  tornDown: boolean
}

/**
 * Renderer-side local microphone controller for Spacebar Push-to-Talk (`WP-M2-05`).
 *
 * Uses `AudioWorklet` when available (with `ScriptProcessorNode` fallback),
 * downsamples to 16kHz mono s16le PCM, enforces the `<= 90_000` base64 chunk cap,
 * isolates all audio resources per session epoch (`AUD-06`), and cleans up
 * microphone tracks on stop, cancel, blur, visibilitychange, or dispose.
 */
export class LocalPttMicController {
  private readonly onSubmit: LocalPttMicOptions['onSubmit']
  private readonly onCancel?: LocalPttMicOptions['onCancel']
  private readonly onStateChange?: LocalPttMicOptions['onStateChange']
  private readonly maxCaptureDurationMs: number
  private readonly maxBase64Bytes: number
  private readonly getUserMediaFn: (constraints: MediaStreamConstraints) => Promise<MediaStream>
  private readonly createAudioContextFn: () => AudioContext
  private readonly generateId: () => string

  private state: LocalPttMicState = 'idle'
  private activeSession: LocalPttAudioSession | null = null
  private readonly pendingSessions = new Set<LocalPttAudioSession>()
  private sessionEpoch = 0
  private disposed = false

  constructor(options: LocalPttMicOptions) {
    this.onSubmit = options.onSubmit
    this.onCancel = options.onCancel
    this.onStateChange = options.onStateChange
    this.maxCaptureDurationMs = options.maxCaptureDurationMs ?? DEFAULT_MAX_CAPTURE_DURATION_MS
    this.maxBase64Bytes = Math.min(
      options.maxBase64Bytes ?? DEFAULT_PTT_CHUNK_BASE64_BYTES,
      VOICE_CAPTURE_MAX_BASE64_BYTES
    )
    this.getUserMediaFn =
      options.getUserMedia ??
      ((constraints) => {
        if (!navigator?.mediaDevices?.getUserMedia) {
          throw new VoiceCaptureError('device', '当前环境不支持本机麦克风采集', 'MIC_UNAVAILABLE')
        }
        return navigator.mediaDevices.getUserMedia(constraints)
      })
    this.createAudioContextFn =
      options.createAudioContext ??
      (() => new AudioContext({ sampleRate: TARGET_SAMPLE_RATE_HZ }))
    this.generateId = options.generateId ?? (() => crypto.randomUUID())
  }

  getState(): LocalPttMicState {
    return this.state
  }

  async start(): Promise<void> {
    if (this.disposed || this.state === 'listening') return
    const epoch = ++this.sessionEpoch
    const requestId = this.generateId()
    if (this.pendingSessions.size > 0) {
      await this.teardownPendingAndActiveSessions(null)
      if (this.disposed || this.sessionEpoch !== epoch) {
        return
      }
    }

    let stream: MediaStream
    try {
      stream = await this.getUserMediaFn({
        audio: {
          channelCount: TARGET_CHANNELS,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        }
      })
    } catch (error) {
      if (this.disposed || this.sessionEpoch !== epoch) {
        return
      }
      const captureError =
        error instanceof VoiceCaptureError
          ? error
          : new VoiceCaptureError(
              'device',
              '无法获取本机麦克风权限，请检查系统麦克风授权设置',
              'MIC_PERMISSION_DENIED'
            )
      this.setState('error', captureError)
      throw captureError
    }

    if (this.disposed || this.sessionEpoch !== epoch) {
      this.stopMediaTracks(stream)
      return
    }

    const session: LocalPttAudioSession = {
      epoch,
      requestId,
      stream,
      audioContext: null,
      sourceNode: null,
      processorNode: null,
      workletObjectUrl: null,
      maxDurationTimer: null,
      samples: [],
      inputSampleRate: 48_000,
      startedAt: Date.now(),
      tornDown: false
    }
    this.pendingSessions.add(session)

    try {
      const ctx = this.createAudioContextFn()
      session.audioContext = ctx
      session.inputSampleRate = ctx.sampleRate || 48_000
      session.startedAt = Date.now()

      const source = ctx.createMediaStreamSource(stream)
      session.sourceNode = source

      const attachedWorklet = await this.tryAttachWorklet(session)
      if (this.disposed || this.sessionEpoch !== epoch || session.tornDown) {
        await this.teardownSession(session)
        return
      }
      if (!attachedWorklet) {
        this.attachScriptProcessorFallback(session)
      }

      if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
        await ctx.resume()
        if (this.disposed || this.sessionEpoch !== epoch || session.tornDown) {
          await this.teardownSession(session)
          return
        }
      }

      if (this.disposed || this.sessionEpoch !== epoch || session.tornDown) {
        await this.teardownSession(session)
        return
      }

      this.pendingSessions.delete(session)
      this.activeSession = session
      this.setState('listening')
      session.maxDurationTimer = setTimeout(() => {
        if (this.activeSession === session) {
          void this.stop()
        }
      }, this.maxCaptureDurationMs)
    } catch (error) {
      if (this.activeSession === session) {
        this.activeSession = null
      }
      await this.teardownSession(session)
      if (this.disposed || this.sessionEpoch !== epoch) {
        return
      }
      const captureError =
        error instanceof VoiceCaptureError
          ? error
          : new VoiceCaptureError(
              'runtime',
              error instanceof Error ? error.message : '无法启动本地音频采集',
              'AUDIO_CAPTURE_INIT_FAILED'
            )
      this.setState('error', captureError)
      throw captureError
    }
  }

  async stop(): Promise<boolean> {
    // Advance epoch immediately so any in-flight `start()` (awaiting getUserMedia/worklet/resume)
    // aborts and tears down ONLY its own local session resources without touching any later session.
    this.sessionEpoch += 1
    const session = this.activeSession
    this.activeSession = null
    if (this.state !== 'listening' || !session) {
      await this.teardownPendingAndActiveSessions(session)
      await this.onCancel?.()
      return false
    }
    const capturedSamples = session.samples
    const sampleRate = session.inputSampleRate
    const requestId = session.requestId
    const durationMs = Math.max(0, Date.now() - session.startedAt)

    await this.teardownPendingAndActiveSessions(session)
    this.setState('idle')

    const merged = concatFloat32(capturedSamples)
    if (merged.length === 0) {
      await this.onCancel?.()
      return false
    }

    const pcm16 = downsampleTo16kS16lePcm(merged, sampleRate, TARGET_SAMPLE_RATE_HZ)
    const chunks = splitPcmToBase64Chunks(pcm16, this.maxBase64Bytes)
    if (chunks.length === 0) {
      await this.onCancel?.()
      return false
    }
    for (let i = 0; i < chunks.length; i += 1) {
      await this.onSubmit({
        pcmBase64: chunks[i],
        sampleRateHz: TARGET_SAMPLE_RATE_HZ,
        channels: TARGET_CHANNELS,
        durationMs,
        requestId,
        sequence: i,
        isFinal: i === chunks.length - 1
      })
    }
    return true
  }

  async cancel(): Promise<void> {
    this.sessionEpoch += 1
    const session = this.activeSession
    this.activeSession = null
    await this.teardownPendingAndActiveSessions(session)
    if (this.state !== 'idle') {
      this.setState('idle')
    }
    await this.onCancel?.()
  }

  dispose(): void {
    this.disposed = true
    this.sessionEpoch += 1
    void this.cancel()
  }

  /**
   * Attaches window-level Spacebar hold-to-talk listeners (ignoring key repeat,
   * modifiers, and editable input focus) plus automatic cancel on `blur` / `visibilitychange`.
   */
  attachSpacebarPtt(
    targetWindow: Pick<Window, 'addEventListener' | 'removeEventListener'>,
    isEnabled: () => boolean,
    targetDocument?: Pick<Document, 'addEventListener' | 'removeEventListener' | 'hidden'>
  ): () => void {
    let holdingSpace = false
    const doc = targetDocument ?? (typeof document !== 'undefined' ? document : undefined)

    const onKeyDown = (event: Event) => {
      const keyEvent = event as KeyboardEvent
      if (
        !isEnabled() ||
        keyEvent.defaultPrevented ||
        keyEvent.metaKey ||
        keyEvent.ctrlKey ||
        keyEvent.altKey
      ) {
        return
      }
      const isSpace = keyEvent.code === 'Space' || keyEvent.key === ' '
      if (!isSpace || shouldSuppressPttShortcut(keyEvent.target)) return
      keyEvent.preventDefault()
      if (keyEvent.repeat || holdingSpace) return
      holdingSpace = true
      void this.start().catch(() => {
        holdingSpace = false
      })
    }

    const onKeyUp = (event: Event) => {
      const keyEvent = event as KeyboardEvent
      const isSpace = keyEvent.code === 'Space' || keyEvent.key === ' '
      if (!isSpace) return
      if (!shouldSuppressPttShortcut(keyEvent.target)) {
        keyEvent.preventDefault()
      }
      if (!holdingSpace) return
      holdingSpace = false
      void this.stop()
    }

    const onBlurOrHidden = () => {
      if (!holdingSpace && this.state !== 'listening' && this.pendingSessions.size === 0) return
      holdingSpace = false
      void this.cancel()
    }

    const onVisibilityChange = () => {
      if (doc?.hidden) onBlurOrHidden()
    }

    targetWindow.addEventListener('keydown', onKeyDown)
    targetWindow.addEventListener('keyup', onKeyUp)
    targetWindow.addEventListener('blur', onBlurOrHidden)
    doc?.addEventListener('visibilitychange', onVisibilityChange)

    return () => {
      targetWindow.removeEventListener('keydown', onKeyDown)
      targetWindow.removeEventListener('keyup', onKeyUp)
      targetWindow.removeEventListener('blur', onBlurOrHidden)
      doc?.removeEventListener('visibilitychange', onVisibilityChange)
      if (holdingSpace || this.state === 'listening' || this.pendingSessions.size > 0) {
        holdingSpace = false
        void this.cancel()
      }
    }
  }

  private async tryAttachWorklet(session: LocalPttAudioSession): Promise<boolean> {
    const ctx = session.audioContext
    const source = session.sourceNode
    if (
      !ctx ||
      !source ||
      typeof AudioWorkletNode === 'undefined' ||
      !ctx.audioWorklet ||
      typeof ctx.audioWorklet.addModule !== 'function' ||
      typeof Blob === 'undefined' ||
      typeof URL?.createObjectURL !== 'function'
    ) {
      return false
    }
    let url: string | null = null
    try {
      const blob = new Blob([WORKLET_PROCESSOR_SOURCE], { type: 'application/javascript' })
      url = URL.createObjectURL(blob)
      session.workletObjectUrl = url
      await ctx.audioWorklet.addModule(url)
      if (this.disposed || this.sessionEpoch !== session.epoch || session.tornDown) {
        return false
      }
      const worklet = new AudioWorkletNode(ctx, WORKLET_PROCESSOR_NAME)
      worklet.port.onmessage = (event: MessageEvent) => {
        if (
          event.data instanceof Float32Array &&
          this.state === 'listening' &&
          this.activeSession === session &&
          this.sessionEpoch === session.epoch
        ) {
          session.samples.push(event.data)
        }
      }
      source.connect(worklet)
      worklet.connect(ctx.destination)
      session.processorNode = worklet
      return true
    } catch {
      if (url && session.workletObjectUrl === url && typeof URL?.revokeObjectURL === 'function') {
        try {
          URL.revokeObjectURL(url)
        } catch {}
        session.workletObjectUrl = null
      }
      return false
    }
  }

  private attachScriptProcessorFallback(session: LocalPttAudioSession): void {
    const ctx = session.audioContext
    const source = session.sourceNode
    if (!ctx || !source) return
    const createScript = (
      ctx as AudioContext & {
        createScriptProcessor?: (
          bufferSize: number,
          numberOfInputChannels: number,
          numberOfOutputChannels: number
        ) => ScriptProcessorNode
      }
    ).createScriptProcessor
    if (typeof createScript !== 'function') return
    const scriptNode = createScript.call(ctx, 2048, 1, 1)
    scriptNode.onaudioprocess = (event: AudioProcessingEvent) => {
      if (
        this.state !== 'listening' ||
        this.activeSession !== session ||
        this.sessionEpoch !== session.epoch
      ) {
        return
      }
      const channelData = event.inputBuffer.getChannelData(0)
      if (channelData.length > 0) {
        session.samples.push(new Float32Array(channelData))
      }
    }
    source.connect(scriptNode)
    scriptNode.connect(ctx.destination)
    session.processorNode = scriptNode
  }

  private async teardownPendingAndActiveSessions(
    active: LocalPttAudioSession | null
  ): Promise<void> {
    const sessions: LocalPttAudioSession[] = []
    if (active) sessions.push(active)
    for (const pending of this.pendingSessions) {
      if (pending !== active) {
        sessions.push(pending)
      }
    }
    this.pendingSessions.clear()
    await Promise.all(sessions.map((session) => this.teardownSession(session)))
  }

  private async teardownSession(session: LocalPttAudioSession): Promise<void> {
    this.pendingSessions.delete(session)
    if (session.tornDown) {
      return
    }
    session.tornDown = true
    if (session.maxDurationTimer) {
      clearTimeout(session.maxDurationTimer)
      session.maxDurationTimer = null
    }
    try {
      session.sourceNode?.disconnect()
    } catch {}
    try {
      session.processorNode?.disconnect()
    } catch {}
    session.sourceNode = null
    session.processorNode = null

    if (session.workletObjectUrl && typeof URL?.revokeObjectURL === 'function') {
      try {
        URL.revokeObjectURL(session.workletObjectUrl)
      } catch {}
      session.workletObjectUrl = null
    }

    this.stopMediaTracks(session.stream)

    if (session.audioContext) {
      const ctx = session.audioContext
      session.audioContext = null
      try {
        await ctx.close()
      } catch {}
    }
  }

  private stopMediaTracks(stream: MediaStream): void {
    try {
      for (const track of stream.getTracks()) {
        track.stop()
      }
    } catch {}
  }

  private setState(next: LocalPttMicState, error?: VoiceCaptureError): void {
    this.state = next
    this.onStateChange?.(next, error)
  }
}
