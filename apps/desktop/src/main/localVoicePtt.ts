import { randomUUID } from 'node:crypto'

import { VOICE_LIMITS } from '../shared/agentVoice'
import type { AssistantDeviceState } from '../shared/assistant'
import {
  decodedBase64ByteLength,
  isValidPcmBase64Chunk,
  VOICE_CAPTURE_FORMAT,
  VOICE_CAPTURE_MAX_BASE64_BYTES,
  VOICE_CAPTURE_MAX_RAW_PCM_BYTES,
  VoiceCaptureError,
  type Capture,
  type CaptureEvent,
  type VoiceCapturePttState,
  type VoiceCaptureRuntime,
  type VoiceCaptureStatus,
  type VoicePttCaptureSubmission
} from '../shared/voiceCapture'

export type LocalVoicePttOptions = {
  isAgentReady?: () => boolean
  isMicAuthorized?: () => boolean
  deviceId?: string
  deviceLabel?: string
  onStatus?: (status: AssistantDeviceState) => void
  onCapture?: (event: CaptureEvent) => void
  generateId?: () => string
}

type ActiveCaptureSession = {
  identity: Capture
  nextSequence: number
  ended: boolean
}

const DEFAULT_DEVICE_ID = 'local-mic-ptt'
const DEFAULT_DEVICE_LABEL = '本机麦克风 (空格键按住说话)'

/**
 * Local desktop Push-to-Talk microphone capture runtime (`WP-M2-05`).
 *
 * Replaces the legacy VOICE BLE voice process with local 16kHz mono
 * s16le PCM submissions gated by Agent readiness and microphone authorization,
 * feeding existing `SiteVoice` / `DesktopVoice` / `CloudVoice` consumers via the
 * shared `VoiceCaptureRuntime` contract without ever touching trainer control.
 */
export class LocalVoicePttRuntime implements VoiceCaptureRuntime {
  private readonly deviceId: string
  private readonly deviceLabel: string
  private readonly generateId: () => string
  private readonly isAgentReadyCallback?: () => boolean
  private readonly isMicAuthorizedCallback?: () => boolean

  private readonly statusListeners = new Set<(status: AssistantDeviceState) => void>()
  private readonly captureListeners = new Set<(event: CaptureEvent) => void>()

  private agentReadyFlag = true
  private micAuthorizedFlag = true
  private stopping = false
  private connectionId: string | null = null
  private activeSubscriptionId: string | null = null
  private activeCapture: ActiveCaptureSession | null = null
  private readonly failedCaptureErrors = new Map<string, string>()
  private pttState: VoiceCapturePttState = 'idle'
  private lastError: string | undefined
  private status: AssistantDeviceState = { state: 'disconnected' }

  constructor(options: LocalVoicePttOptions = {}) {
    this.deviceId = options.deviceId ?? DEFAULT_DEVICE_ID
    this.deviceLabel = options.deviceLabel ?? DEFAULT_DEVICE_LABEL
    this.generateId = options.generateId ?? randomUUID
    this.isAgentReadyCallback = options.isAgentReady
    this.isMicAuthorizedCallback = options.isMicAuthorized

    if (options.onStatus) this.statusListeners.add(options.onStatus)
    if (options.onCapture) this.captureListeners.add(options.onCapture)

    this.refreshConnectionState(false)
  }

  start(): void {
    this.stopping = false
    this.lastError = undefined
    this.refreshConnectionState(true)
  }

  stop(): void {
    this.stopping = true
    if (this.activeCapture) {
      const active = this.activeCapture.identity
      this.activeCapture = null
      this.emitCapture({ event: 'capture-revoked', ...active })
    }
    this.activeSubscriptionId = null
    this.connectionId = null
    this.pttState = 'unavailable'
    this.setStatus({ state: 'disconnected' })
  }

  setAgentReady(ready: boolean): void {
    this.agentReadyFlag = ready
    if (!ready && this.activeCapture) {
      const active = this.activeCapture.identity
      this.activeCapture = null
      this.emitCapture({ event: 'capture-revoked', ...active })
    }
    if (!ready && this.activeSubscriptionId) {
      this.pttState = 'revoked'
    } else if (ready && this.activeSubscriptionId && this.isMicAuthorized()) {
      this.pttState = 'idle'
    }
  }

  setMicAuthorized(authorized: boolean): void {
    this.micAuthorizedFlag = authorized
    if (!authorized) {
      this.lastError = 'MIC_PERMISSION_DENIED'
      if (this.activeCapture) {
        const active = this.activeCapture.identity
        this.activeCapture = null
        this.emitCapture({ event: 'capture-failed', ...active, error: 'MIC_PERMISSION_DENIED' })
      }
      this.activeSubscriptionId = null
      this.connectionId = null
      this.pttState = 'unavailable'
      this.setStatus({
        state: 'disconnected',
        error: 'MIC_PERMISSION_DENIED'
      })
      return
    }
    this.lastError = undefined
    this.refreshConnectionState(true)
  }

  isAgentReady(): boolean {
    return this.isAgentReadyCallback ? this.isAgentReadyCallback() : this.agentReadyFlag
  }

  isMicAuthorized(): boolean {
    return this.isMicAuthorizedCallback ? this.isMicAuthorizedCallback() : this.micAuthorizedFlag
  }

  getStatus(): AssistantDeviceState {
    return { ...this.status }
  }

  getCaptureStatus(): VoiceCaptureStatus {
    return {
      pttState: this.pttState,
      deviceState: this.getStatus(),
      activeSubscriptionId: this.activeSubscriptionId,
      activeCaptureId: this.activeCapture?.identity.captureId ?? null,
      micAuthorized: this.isMicAuthorized(),
      agentReady: this.isAgentReady(),
      ...(this.lastError ? { lastError: this.lastError } : {})
    }
  }

  onStatus(listener: (status: AssistantDeviceState) => void): () => void {
    this.statusListeners.add(listener)
    return () => this.statusListeners.delete(listener)
  }

  onCapture(listener: (event: CaptureEvent) => void): () => void {
    this.captureListeners.add(listener)
    return () => this.captureListeners.delete(listener)
  }

  async probe(
    subscriptionId: string,
    isCurrent: () => boolean,
    accepted: (connectionId: string) => boolean
  ): Promise<void> {
    if (this.stopping) {
      throw new VoiceCaptureError('runtime', '语音 Runtime 正在退出', 'VOICE_RUNTIME_STOPPING')
    }
    if (!this.isMicAuthorized()) {
      this.pttState = 'unavailable'
      this.lastError = 'MIC_PERMISSION_DENIED'
      throw new VoiceCaptureError('device', '请先授权本机麦克风权限', 'MIC_PERMISSION_DENIED')
    }
    if (!this.isAgentReady()) {
      this.lastError = 'AGENT_NOT_READY'
      throw new VoiceCaptureError('runtime', '助手会话未就绪', 'AGENT_NOT_READY')
    }
    if (!isCurrent()) return

    if (!this.connectionId || this.status.state !== 'connected') {
      this.connectionId = this.generateId()
      this.setStatus({
        state: 'connected',
        id: this.deviceId,
        label: this.deviceLabel,
        connectionId: this.connectionId,
        voiceActive: false
      })
    }

    const connectionId = this.connectionId
    if (!isCurrent()) return
    if (!accepted(connectionId)) return

    this.activeSubscriptionId = subscriptionId
    this.lastError = undefined
    this.pttState = 'idle'
    this.setStatus({
      state: 'connected',
      id: this.deviceId,
      label: this.deviceLabel,
      connectionId,
      voiceActive: true
    })
  }

  revokeVoice(subscriptionId: string): void {
    if (this.activeCapture?.identity.subscriptionId === subscriptionId) {
      const active = this.activeCapture.identity
      this.activeCapture = null
      this.emitCapture({ event: 'capture-revoked', ...active })
    }
    if (this.activeSubscriptionId === subscriptionId) {
      this.activeSubscriptionId = null
      this.pttState = this.isMicAuthorized() && !this.stopping ? 'revoked' : 'unavailable'
      if (this.status.state === 'connected') {
        this.setStatus({ ...this.status, voiceActive: false })
      }
    }
  }

  acknowledgeCapture(capture: Capture, result: { text: string } | { error: string }): void {
    const active = this.activeCapture
    if (!active || active.identity.captureId !== capture.captureId) {
      // Stale acknowledgement from an already settled or superseded capture must not revoke the next PTT.
      return
    }
    this.activeCapture = null
    if ('text' in result) {
      this.lastError = undefined
      this.failedCaptureErrors.delete(capture.captureId)
      this.emitCapture({ event: 'capture-completed', ...capture })
    } else {
      this.lastError = result.error
      this.recordFailedCapture(capture.captureId, result.error)
      this.emitCapture({ event: 'capture-failed', ...capture, error: result.error })
    }
    if (this.stopping || !this.isMicAuthorized()) {
      this.pttState = 'unavailable'
    } else if (this.activeSubscriptionId) {
      this.pttState = 'idle'
    } else {
      this.pttState = 'revoked'
    }
  }

  beginPttListening(): void {
    this.assertReadyForCapture()
    if (this.activeCapture && !this.activeCapture.ended) {
      throw new VoiceCaptureError('device', '当前已有进行中的语音采集', 'VOICE_CAPTURE_BUSY')
    }
    this.pttState = 'listening'
  }

  cancelActivePtt(): void {
    if (this.activeCapture) {
      const active = this.activeCapture.identity
      this.activeCapture = null
      this.emitCapture({ event: 'capture-revoked', ...active })
    }
    if (this.activeSubscriptionId && this.isMicAuthorized() && !this.stopping) {
      this.pttState = 'idle'
    }
  }

  /**
   * Validates and ingests a 16kHz mono s16le PCM base64 submission from the Renderer
   * Spacebar PTT controller, emitting ordered `CaptureEvent` frames to `SiteVoice`/`DesktopVoice`.
   */
  submitPttCapture(submission: VoicePttCaptureSubmission): Capture {
    const { subscriptionId, connectionId } = this.assertReadyForCapture()

    if (!submission || typeof submission !== 'object') {
      throw new VoiceCaptureError('device', '无效的语音采集负载', 'INVALID_PCM_PAYLOAD')
    }
    if (submission.sampleRateHz !== VOICE_CAPTURE_FORMAT.sampleRateHz) {
      throw new VoiceCaptureError(
        'device',
        `采样率必须为 ${VOICE_CAPTURE_FORMAT.sampleRateHz}Hz`,
        'INVALID_SAMPLE_RATE'
      )
    }
    if (submission.channels !== VOICE_CAPTURE_FORMAT.channels) {
      throw new VoiceCaptureError(
        'device',
        `声道数必须为 ${VOICE_CAPTURE_FORMAT.channels}（单声道）`,
        'INVALID_CHANNELS'
      )
    }
    if (typeof submission.pcmBase64 !== 'string' || submission.pcmBase64.length === 0) {
      throw new VoiceCaptureError('device', '语音音频负载为空', 'EMPTY_PCM_PAYLOAD')
    }
    if (submission.pcmBase64.length > VOICE_CAPTURE_MAX_BASE64_BYTES) {
      throw new VoiceCaptureError(
        'device',
        `单次语音音频切片超出上限 (${VOICE_CAPTURE_MAX_BASE64_BYTES} 字节 base64)`,
        'PCM_CHUNK_TOO_LARGE'
      )
    }
    if (!isValidPcmBase64Chunk(submission.pcmBase64, VOICE_CAPTURE_MAX_BASE64_BYTES, VOICE_CAPTURE_MAX_RAW_PCM_BYTES)) {
      const decodedBytes = decodedBase64ByteLength(submission.pcmBase64)
      if (
        Number.isFinite(decodedBytes) &&
        decodedBytes + VOICE_LIMITS.pcmHeaderBytes > VOICE_LIMITS.pcmFrameBytes
      ) {
        throw new VoiceCaptureError(
          'device',
          `单次语音音频帧超出协议上限 (${VOICE_CAPTURE_MAX_RAW_PCM_BYTES} 字节 PCM)`,
          'PCM_CHUNK_TOO_LARGE'
        )
      }
      throw new VoiceCaptureError('device', '语音音频 base64 编码或 16-bit 对齐无效', 'INVALID_PCM_BASE64')
    }

    const isFinal = submission.isFinal !== false
    const captureId = submission.requestId?.trim() || this.activeCapture?.identity.captureId || this.generateId()

    let session = this.activeCapture
    if (session && session.identity.captureId !== captureId) {
      if (!session.ended) {
        throw new VoiceCaptureError('device', '当前已有进行中的语音采集', 'VOICE_CAPTURE_BUSY')
      }
      // Previous utterance already finished input and is awaiting cloud ASR settlement; reject concurrent overlap.
      throw new VoiceCaptureError('device', '上一轮语音识别尚未结算，请稍后再试', 'VOICE_CAPTURE_BUSY')
    }

    if (!session) {
      const priorFailure = this.failedCaptureErrors.get(captureId)
      if (priorFailure) {
        throw new VoiceCaptureError('runtime', `语音采集已失败 (${priorFailure})`, priorFailure)
      }
      if (submission.sequence !== undefined && submission.sequence !== 0) {
        const failureCode = this.lastError ?? 'AUDIO_SEQUENCE_INVALID'
        throw new VoiceCaptureError('device', '语音切片序号不连续', failureCode)
      }
      const identity: Capture = { captureId, connectionId, subscriptionId }
      session = { identity, nextSequence: 0, ended: false }
      this.activeCapture = session
      this.pttState = 'listening'
      this.emitCapture({ event: 'capture-started', ...identity })
      this.emitCapture({ event: 'capture.audio-first', ...identity })
      if (this.activeCapture !== session) {
        const failureCode = this.failedCaptureErrors.get(captureId) ?? this.lastError ?? 'VOICE_CHANNEL_UNAVAILABLE'
        throw new VoiceCaptureError('runtime', `语音采集未就绪 (${failureCode})`, failureCode)
      }
    }

    if (session.ended) {
      throw new VoiceCaptureError('device', '该轮语音采集已结束', 'CAPTURE_ALREADY_ENDED')
    }

    const sequence = submission.sequence ?? session.nextSequence
    if (!Number.isInteger(sequence) || sequence !== session.nextSequence) {
      throw new VoiceCaptureError('device', '语音切片序号不连续', 'AUDIO_SEQUENCE_INVALID')
    }
    session.nextSequence += 1

    this.emitCapture({
      event: 'capture.pcm',
      ...session.identity,
      pcm: submission.pcmBase64,
      sequence
    })

    if (this.activeCapture !== session) {
      const failureCode = this.failedCaptureErrors.get(captureId) ?? this.lastError ?? 'AUDIO_UPLOAD_FAILED'
      throw new VoiceCaptureError('runtime', `语音上传失败 (${failureCode})`, failureCode)
    }

    if (isFinal) {
      session.ended = true
      this.pttState = 'processing'
      this.emitCapture({ event: 'capture.input-ended', ...session.identity })
    }

    return { ...session.identity }
  }

  private recordFailedCapture(captureId: string, error: string): void {
    this.failedCaptureErrors.set(captureId, error)
    if (this.failedCaptureErrors.size > 32) {
      const oldest = this.failedCaptureErrors.keys().next().value
      if (oldest !== undefined) this.failedCaptureErrors.delete(oldest)
    }
  }

  private assertReadyForCapture(): { subscriptionId: string; connectionId: string } {
    if (this.stopping) {
      throw new VoiceCaptureError('runtime', '语音 Runtime 正在退出', 'VOICE_RUNTIME_STOPPING')
    }
    if (!this.isMicAuthorized()) {
      this.pttState = 'unavailable'
      this.lastError = 'MIC_PERMISSION_DENIED'
      throw new VoiceCaptureError('device', '本机麦克风未授权', 'MIC_PERMISSION_DENIED')
    }
    if (!this.isAgentReady()) {
      this.lastError = 'AGENT_NOT_READY'
      throw new VoiceCaptureError('runtime', '助手会话未就绪，无法提交语音输入', 'AGENT_NOT_READY')
    }
    if (!this.activeSubscriptionId || !this.connectionId) {
      this.pttState = 'revoked'
      throw new VoiceCaptureError('device', '语音输入未激活或已撤销', 'VOICE_INPUT_REVOKED')
    }
    return {
      subscriptionId: this.activeSubscriptionId,
      connectionId: this.connectionId
    }
  }

  private refreshConnectionState(emit: boolean): void {
    if (this.stopping || !this.isMicAuthorized()) {
      this.connectionId = null
      this.pttState = 'unavailable'
      const next: AssistantDeviceState = {
        state: 'disconnected',
        ...(this.lastError ? { error: this.lastError } : {})
      }
      this.status = next
      if (emit) this.notifyStatus(next)
      return
    }
    if (!this.connectionId) {
      this.connectionId = this.generateId()
    }
    this.pttState = this.activeSubscriptionId ? 'idle' : 'revoked'
    const next: AssistantDeviceState = {
      state: 'connected',
      id: this.deviceId,
      label: this.deviceLabel,
      connectionId: this.connectionId,
      voiceActive: Boolean(this.activeSubscriptionId)
    }
    this.status = next
    if (emit) this.notifyStatus(next)
  }

  private setStatus(status: AssistantDeviceState): void {
    this.status = status
    this.notifyStatus(status)
  }

  private notifyStatus(status: AssistantDeviceState): void {
    for (const listener of this.statusListeners) {
      listener({ ...status })
    }
  }

  private emitCapture(event: CaptureEvent): void {
    for (const listener of this.captureListeners) {
      listener(event)
    }
  }
}
