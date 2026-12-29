import { voiceTrace } from './voiceTrace'
import { randomUUID } from 'node:crypto'
import WebSocket, { type RawData } from 'ws'

import {
  ASR_FORMAT, TTS_FORMAT, VOICE_LIMITS, VOICE_WS_PATH, decodePcmFrame, encodePcmFrame, isVoiceId,
  type VoiceBridgeEvent, type VoiceClientMessage, type VoiceConnectRequest, type VoiceConnectResult,
  type VoiceRunRequest, type VoiceServerEvent, type VoiceSubmitRequest
} from '../shared/agentVoice'
import type { Capture, CaptureEvent } from '../shared/voiceCapture'

type CaptureUpload = {
  identity: Capture
  utteranceId: string
  requestId: string
  sequence: number
  ready: boolean
  ended: boolean
  pending: Uint8Array[]
  pendingBytes: number
  timer: ReturnType<typeof setTimeout>
}
type Connection = {
  subscriptionId: string
  sessionId: string
  asr: VoiceConnectRequest['asr']
  socket?: WebSocket
  media?: DesktopMediaPort
  unsubscribe?: () => void
  ready: Promise<VoiceConnectResult>
  resolve(result: VoiceConnectResult): void
  channelId?: string
  timer: ReturnType<typeof setTimeout>
  ping?: ReturnType<typeof setInterval>
  captures: Map<string, CaptureUpload>
  recentCaptures: Set<string>
  streams: Map<string, { runId: string; sequence: number; bytes: number }>
  stoppedRuns: Set<string>
  stoppedStreams: Set<string>
}
/** Borrowed media lane. This adapter never creates, authenticates, or closes its socket. */
export interface DesktopMediaPort {
  sendMedia(data: Record<string, unknown> | Uint8Array): void
  onMedia(listener: (event: Record<string, unknown> | Buffer) => void): () => void
  getVoiceChannelId(): string | null
}
type Options = {
  url: string | undefined
  send(event: VoiceBridgeEvent): void
  acknowledge(capture: Capture, result: { text: string } | { error: string }): void
  createSocket?: (url: string, options: WebSocket.ClientOptions) => WebSocket
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}
function id(value: unknown): value is string { return typeof value === 'string' && value.length > 0 && value.length <= 256 }
function provider(value: unknown): value is VoiceConnectRequest['asr'] {
  const item = record(value)
  return value === undefined || !!item && Object.keys(item).every(key => ['provider', 'model'].includes(key))
    && (item.provider === undefined || item.provider === 'aliyun')
    && (item.model === undefined || item.model === 'paraformer-realtime-v2')
}
export function parseVoiceUrl(value: string | undefined): URL | null {
  try {
    const url = new URL(value ?? '')
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    return (url.protocol === 'wss:' || url.protocol === 'ws:' && local)
      && !url.username && !url.password && !url.search && !url.hash && url.pathname === VOICE_WS_PATH ? url : null
  } catch { return null }
}
function serverEvent(value: unknown, sessionId: string): VoiceServerEvent | null {
  const e = record(value)
  if (!e || e.v !== 1 || e.sessionId !== sessionId) return null
  const strings = (...fields: string[]) => fields.every(field => typeof e[field] === 'string')
  switch (e.type) {
    case 'voice.ready': if (!isVoiceId(e.channelId)) return null; break
    case 'audio.ready': if (!isVoiceId(e.utteranceId) || !strings('provider', 'model')) return null; break
    case 'asr.partial': case 'asr.final': if (!isVoiceId(e.utteranceId) || !strings('text')) return null; break
    case 'asr.error': if (!isVoiceId(e.utteranceId) || !strings('code')) return null; break
    case 'agent.event': if (!isVoiceId(e.runId) || !record(e.event) || !id(record(e.event)?.type)) return null; break
    case 'turn.rejected': if (!isVoiceId(e.runId) || !isVoiceId(e.requestId) || !strings('code') || !Number.isInteger(e.httpStatus)) return null; break
    case 'tts.started': {
      const format = record(e.format)
      if (!isVoiceId(e.runId) || !isVoiceId(e.audioStreamId) || !strings('provider', 'model', 'voice')
        || format?.encoding !== TTS_FORMAT.encoding || format.sampleRate !== 24000 || format.channels !== 1) return null
      break
    }
    case 'tts.ended': if (!isVoiceId(e.runId) || !isVoiceId(e.audioStreamId)) return null; break
    case 'tts.error': case 'tts.stopped':
      if (!isVoiceId(e.runId) || e.audioStreamId !== undefined && !isVoiceId(e.audioStreamId)
        || e.type === 'tts.error' && !strings('code')) return null
      break
    case 'request.error': if (!strings('code') || e.requestId !== undefined && !isVoiceId(e.requestId)) return null; break
    default: return null
  }
  return e as VoiceServerEvent
}

/** One authenticated media channel. No token persistence, retry, audio replay, or Agent ownership here. */
export class CloudVoice {
  private connection: Connection | null = null
  constructor(private readonly options: Options) {}

  isReady(subscriptionId: string): boolean {
    return this.connection?.subscriptionId === subscriptionId && !!this.connection.channelId
  }

  async connect(request: VoiceConnectRequest): Promise<VoiceConnectResult> {
    const url = parseVoiceUrl(this.options.url)
    if (!url || !record(request) || !id(request.subscriptionId) || !isVoiceId(request.sessionId)
      || typeof request.authorization !== 'string' || !/^Bearer [^\s\r\n]+$/.test(request.authorization)
      || request.authorization.length > 16_384 || !provider(request.asr)) {
      return { ok: false, stage: 'cloud', code: 'VOICE_CONFIGURATION_INVALID' }
    }
    const old = this.connection
    if (old?.subscriptionId === request.subscriptionId && old.sessionId === request.sessionId) return old.ready
    this.disconnect()
    url.searchParams.set('sessionId', request.sessionId)
    let socket: WebSocket
    try {
      socket = (this.options.createSocket ?? ((address, options) => new WebSocket(address, options)))(url.href, {
        headers: { Authorization: request.authorization }, maxPayload: VOICE_LIMITS.wsPayloadBytes,
        handshakeTimeout: VOICE_LIMITS.readyTimeoutMs, followRedirects: false
      })
    } catch { return { ok: false, stage: 'cloud', code: 'VOICE_CONNECTION_FAILED' } }
    let resolve!: Connection['resolve']
    const ready = new Promise<VoiceConnectResult>(success => { resolve = success })
    const connection: Connection = {
      subscriptionId: request.subscriptionId, sessionId: request.sessionId, asr: request.asr,
      socket, ready, resolve, captures: new Map(), recentCaptures: new Set(), streams: new Map(), stoppedRuns: new Set(), stoppedStreams: new Set(),
      timer: setTimeout(() => this.close(connection, 'VOICE_READY_TIMEOUT'), VOICE_LIMITS.readyTimeoutMs)
    }
    this.connection = connection
    socket.on('open', () => {
      if (this.connection !== connection) return
      connection.ping = setInterval(() => {
        if (socket.readyState === WebSocket.OPEN) socket.ping()
      }, VOICE_LIMITS.pingIntervalMs)
      connection.ping.unref()
    })
    socket.on('message', (data, binary) => {
      if (this.connection !== connection) return
      try { this.receive(connection, data, binary) } catch { this.close(connection, 'VOICE_PROTOCOL_ERROR') }
    })
    socket.on('error', () => this.close(connection, 'VOICE_CONNECTION_FAILED'))
    socket.on('close', () => this.close(connection, 'VOICE_DISCONNECTED'))
    return ready
  }

  async attach(request: { subscriptionId: string; sessionId: string; media: DesktopMediaPort; asr?: VoiceConnectRequest['asr'] }): Promise<VoiceConnectResult> {
    if (!id(request.subscriptionId) || !isVoiceId(request.sessionId) || !provider(request.asr)) {
      return { ok: false, stage: 'cloud', code: 'VOICE_CONFIGURATION_INVALID' }
    }
    this.disconnect()
    let resolve!: Connection['resolve']
    const ready = new Promise<VoiceConnectResult>(done => { resolve = done })
    const connection: Connection = {
      ...request, asr: request.asr, ready, resolve, captures: new Map(), recentCaptures: new Set(), streams: new Map(),
      stoppedRuns: new Set(), stoppedStreams: new Set(),
      timer: setTimeout(() => this.close(connection, 'VOICE_READY_TIMEOUT'), VOICE_LIMITS.readyTimeoutMs)
    }
    this.connection = connection
    connection.unsubscribe = request.media.onMedia(event => {
      if (this.connection !== connection) return
      if (!Buffer.isBuffer(event) && event.type === 'voice.disconnected') { this.close(connection, 'VOICE_DISCONNECTED'); return }
      try {
        this.receive(connection, Buffer.isBuffer(event) ? event : Buffer.from(JSON.stringify({ v: 1, sessionId: connection.sessionId, ...event })), Buffer.isBuffer(event))
      } catch { this.close(connection, 'VOICE_PROTOCOL_ERROR') }
    })
    const channelId = request.media.getVoiceChannelId()
    if (channelId) this.receive(connection, Buffer.from(JSON.stringify({ v: 1, type: 'voice.ready', sessionId: request.sessionId, channelId })), false)
    return ready
  }

  disconnect(subscriptionId?: string): void {
    const connection = this.connection
    if (connection && (!subscriptionId || subscriptionId === connection.subscriptionId)) this.close(connection)
  }

  cancelCapture(subscriptionId: string): void {
    const connection = this.connection
    if (!connection || connection.subscriptionId !== subscriptionId) return
    for (const capture of [...connection.captures.values()]) this.failCapture(connection, capture, 'VOICE_INPUT_DISABLED')
  }

  handleCapture(event: CaptureEvent, subscriptionId: string): void {
    const connection = this.connection
    if (!connection || connection.subscriptionId !== subscriptionId || !connection.channelId) {
      if (event.event === 'capture.audio-first') this.options.acknowledge(event, { error: 'VOICE_CHANNEL_UNAVAILABLE' })
      return
    }
    if (event.event === 'capture.audio-first') {
      this.rememberCapture(connection, event.captureId)
      if (connection.captures.size) {
        this.options.acknowledge(event, { error: 'VOICE_CAPTURE_BUSY' })
        return
      }
      const utteranceId = randomUUID(), requestId = randomUUID()
      const capture: CaptureUpload = {
        identity: { captureId: event.captureId, subscriptionId: event.subscriptionId, connectionId: event.connectionId },
        utteranceId, requestId, sequence: 0, ready: false, ended: false, pending: [], pendingBytes: 0,
        timer: setTimeout(() => this.failCapture(connection, capture, 'AUDIO_READY_TIMEOUT'), VOICE_LIMITS.readyTimeoutMs)
      }
      connection.captures.set(utteranceId, capture)
      this.local(connection, capture, 'capture.audio-first')
      try { this.write(connection, { v: 1, type: 'audio.start', utteranceId, requestId, format: ASR_FORMAT, asr: connection.asr }) }
      catch { this.failCapture(connection, capture, 'VOICE_SEND_OVERFLOW') }
      return
    }
    const capture = [...connection.captures.values()].find(item => item.identity.captureId === event.captureId
      && item.identity.connectionId === event.connectionId && item.identity.subscriptionId === event.subscriptionId)
    if (!capture) {
      if (event.event === 'capture-failed' && !connection.recentCaptures.has(event.captureId)) {
        this.rememberCapture(connection, event.captureId)
        this.options.send({ type: 'capture.failed', subscriptionId, captureId: event.captureId,
          connectionId: event.connectionId, utteranceId: randomUUID(), code: event.error ?? 'CAPTURE_FAILED' })
      }
      return
    }
    try {
      if (event.event === 'capture.pcm') {
        if (capture.ended || event.sequence !== capture.sequence) throw new Error('AUDIO_SEQUENCE_INVALID')
        const pcm = Buffer.from(event.pcm, 'base64')
        const frame = encodePcmFrame(capture.utteranceId, capture.sequence++, pcm)
        if (!capture.ready) {
          capture.pendingBytes += pcm.byteLength
          if (capture.pendingBytes > VOICE_LIMITS.readyBufferBytes) throw new Error('AUDIO_READY_BUFFER_OVERFLOW')
          capture.pending.push(frame)
        } else this.write(connection, frame)
      } else if (event.event === 'capture.input-ended') {
        if (capture.ended) return
        capture.ended = true
        this.local(connection, capture, 'capture.input-ended')
        if (capture.ready) this.commit(connection, capture)
      } else if (event.event === 'capture-failed' || event.event === 'capture-revoked') {
        this.failCapture(connection, capture, event.event === 'capture-failed' ? event.error ?? 'CAPTURE_FAILED' : 'CAPTURE_REVOKED', false)
      }
    } catch (error) { this.failCapture(connection, capture, error instanceof Error ? error.message : 'AUDIO_UPLOAD_FAILED') }
  }

  submit(request: VoiceSubmitRequest): void {
    const connection = this.require(request?.subscriptionId)
    if (connection.media) throw new Error('DESKTOP_HOST_OWNS_TURNS')
    if (!isVoiceId(request.requestId) || !isVoiceId(request.utteranceId) || typeof request.historyRevision !== 'string'
      || !request.historyRevision || !record(request.input) || Buffer.byteLength(JSON.stringify(request.input)) > VOICE_LIMITS.turnInputBytes) {
      throw new Error('VOICE_TURN_INVALID')
    }
    this.write(connection, { v: 1, type: 'turn.submit', requestId: request.requestId,
      utteranceId: request.utteranceId, historyRevision: request.historyRevision, input: request.input })
  }
  cancel(request: VoiceRunRequest): void { this.runControl(request, 'turn.cancel') }
  stopSpeech(request: VoiceRunRequest): void { this.runControl(request, 'tts.stop') }
  private runControl(request: VoiceRunRequest, type: 'turn.cancel' | 'tts.stop'): void {
    const connection = this.require(request?.subscriptionId)
    if (connection.media && type === 'turn.cancel') throw new Error('DESKTOP_HOST_OWNS_TURNS')
    if (!isVoiceId(request.runId)) throw new Error('VOICE_RUN_INVALID')
    if (type === 'tts.stop') {
      connection.stoppedRuns.add(request.runId)
      for (const [streamId, stream] of connection.streams) if (stream.runId === request.runId) {
        connection.stoppedStreams.add(streamId)
        connection.streams.delete(streamId)
      }
    }
    this.write(connection, { v: 1, type, runId: request.runId })
  }
  private require(subscriptionId: string): Connection {
    if (!this.isReady(subscriptionId)) throw new Error('VOICE_CHANNEL_UNAVAILABLE')
    return this.connection!
  }
  private write(connection: Connection, message: VoiceClientMessage | Uint8Array): void {
    if (connection.media) {
      if (connection !== this.connection) throw new Error('VOICE_DISCONNECTED')
      connection.media.sendMedia(message)
      return
    }
    const socket = connection.socket!
    const payload = message instanceof Uint8Array ? message : JSON.stringify(message)
    if (connection !== this.connection || socket.readyState !== WebSocket.OPEN) throw new Error('VOICE_DISCONNECTED')
    if (socket.bufferedAmount + Buffer.byteLength(payload) > VOICE_LIMITS.pendingSendBytes) {
      this.close(connection, 'VOICE_SEND_OVERFLOW')
      throw new Error('VOICE_SEND_OVERFLOW')
    }
    socket.send(payload, error => { if (error) this.close(connection, 'VOICE_SEND_FAILED') })
  }
  private local(connection: Connection, capture: CaptureUpload, type: 'capture.audio-first' | 'capture.input-ended'): void {
    this.options.send({ type, subscriptionId: connection.subscriptionId, captureId: capture.identity.captureId,
      connectionId: capture.identity.connectionId, utteranceId: capture.utteranceId })
  }
  private rememberCapture(connection: Connection, captureId: string): void {
    connection.recentCaptures.add(captureId)
    if (connection.recentCaptures.size > 128) connection.recentCaptures.delete(connection.recentCaptures.values().next().value!)
  }
  private commit(connection: Connection, capture: CaptureUpload): void {
    this.write(connection, { v: 1, type: 'audio.commit', utteranceId: capture.utteranceId })
  }
  private failCapture(connection: Connection, capture: CaptureUpload, code: string, acknowledge = true): void {
    if (!connection.captures.delete(capture.utteranceId)) return
    clearTimeout(capture.timer)
    capture.pending = []
    // Runtime-origin failure already settled its Host waiter. Echoing a receipt
    // here would be stale and could revoke the device after a recoverable PTT.
    if (acknowledge) this.options.acknowledge(capture.identity, { error: code })
    this.options.send({ type: 'capture.failed', code, subscriptionId: connection.subscriptionId,
      captureId: capture.identity.captureId, connectionId: capture.identity.connectionId, utteranceId: capture.utteranceId })
    try { this.write(connection, { v: 1, type: 'audio.cancel', utteranceId: capture.utteranceId }) } catch { /* already disconnected */ }
  }
  private receive(connection: Connection, raw: RawData, binary: boolean): void {
    const bytes = Array.isArray(raw) ? Buffer.concat(raw) : Buffer.from(raw instanceof ArrayBuffer ? new Uint8Array(raw) : raw)
    if (binary) {
      if (!connection.channelId) throw new Error('VOICE_NOT_READY')
      const { streamId, sequence, pcm } = decodePcmFrame(bytes)
      const stream = connection.streams.get(streamId)
      if (!stream) {
        if (connection.stoppedStreams.has(streamId)) return // canceled PCM may already be in flight
        throw new Error('AUDIO_STREAM_INVALID')
      }
      if (stream.sequence !== sequence) {
        connection.streams.delete(streamId)
        connection.stoppedStreams.add(streamId)
        connection.stoppedRuns.add(stream.runId)
        this.write(connection, { v: 1, type: 'tts.stop', runId: stream.runId })
        this.options.send({ v: 1, type: 'tts.error', sessionId: connection.sessionId,
          subscriptionId: connection.subscriptionId, runId: stream.runId, audioStreamId: streamId, code: 'AUDIO_SEQUENCE_INVALID' })
        return
      }
      stream.sequence++; stream.bytes += pcm.byteLength
      if (stream.sequence === 1) voiceTrace('media.first-pcm', { runId: stream.runId, streamId, frames: 1, bytes: pcm.byteLength })
      this.options.send({ type: 'audio.pcm', subscriptionId: connection.subscriptionId, sessionId: connection.sessionId,
        audioStreamId: streamId, sequence, pcm: Uint8Array.from(pcm).buffer })
      return
    }
    const event = serverEvent(JSON.parse(bytes.toString('utf8')), connection.sessionId)
    if (!event) throw new Error('VOICE_EVENT_INVALID')
    if (['voice.ready', 'audio.ready', 'asr.error', 'tts.started', 'tts.ended', 'tts.error', 'tts.stopped', 'request.error'].includes(event.type)) {
      voiceTrace('media.event', { type: event.type, ...('runId' in event ? {runId:event.runId}:{}), ...('audioStreamId' in event ? {streamId:event.audioStreamId}:{}), ...('provider' in event ? {provider:event.provider}:{}), ...('code' in event ? {code:event.code}:{}) })
    }
    let capture: CaptureUpload | undefined
    if ('utteranceId' in event) {
      capture = connection.captures.get(event.utteranceId)
      if (!capture) return
    }
    if (event.type === 'voice.ready') {
      if (connection.channelId) throw new Error('VOICE_READY_DUPLICATE')
      clearTimeout(connection.timer)
      connection.channelId = event.channelId
      connection.resolve({ ok: true, channelId: event.channelId })
    } else if (!connection.channelId) throw new Error('VOICE_NOT_READY')
    if (event.type === 'audio.ready' && capture) {
      if (capture.ready) throw new Error('AUDIO_READY_DUPLICATE')
      clearTimeout(capture.timer)
      capture.ready = true
      for (const frame of capture.pending) this.write(connection, frame)
      capture.pending = []
      capture.pendingBytes = 0
      if (capture.ended) this.commit(connection, capture)
    } else if ((event.type === 'asr.final' || event.type === 'asr.error') && capture) {
      if (event.type === 'asr.final' && !capture.ended) throw new Error('ASR_FINAL_BEFORE_COMMIT')
      if ('text' in event && !event.text.trim()) {
        this.failCapture(connection, capture, 'ASR_EMPTY_TRANSCRIPT')
        return
      }
      clearTimeout(capture.timer)
      connection.captures.delete(capture.utteranceId)
      this.options.acknowledge(capture.identity, 'text' in event ? { text: event.text } : { error: event.code })
    } else if (event.type === 'request.error') {
      const failed = [...connection.captures.values()].find(item => item.requestId === event.requestId)
      if (failed) this.failCapture(connection, failed, event.code)
    } else if (event.type === 'tts.started') {
      if (connection.stoppedRuns.has(event.runId)) {
        connection.stoppedStreams.add(event.audioStreamId)
        return
      }
      if (connection.streams.has(event.audioStreamId)) throw new Error('AUDIO_STREAM_DUPLICATE')
      connection.streams.set(event.audioStreamId, { runId: event.runId, sequence: 0, bytes: 0 })
    } else if (event.type === 'tts.ended') {
      const stream = connection.streams.get(event.audioStreamId)
      if (stream) voiceTrace('media.stream-ended', {runId:stream.runId,streamId:event.audioStreamId,frames:stream.sequence,bytes:stream.bytes})
      connection.streams.delete(event.audioStreamId)
      connection.stoppedStreams.delete(event.audioStreamId)
      connection.stoppedRuns.delete(event.runId)
    }
    else if (event.type === 'tts.error' || event.type === 'tts.stopped') {
      connection.stoppedRuns.add(event.runId)
      for (const [streamId, stream] of connection.streams) if (stream.runId === event.runId) {
        connection.streams.delete(streamId)
        connection.stoppedStreams.add(streamId)
      }
    }
    this.options.send({ ...event, subscriptionId: connection.subscriptionId,
      ...(capture && { captureId: capture.identity.captureId, connectionId: capture.identity.connectionId }) })
  }
  private close(connection: Connection, code?: string): void {
    if (this.connection !== connection) return
    this.connection = null
    for (const capture of [...connection.captures.values()]) this.failCapture(connection, capture, code ?? 'VOICE_DISCONNECTED')
    clearTimeout(connection.timer)
    if (connection.ping) clearInterval(connection.ping)
    for (const [streamId, stream] of connection.streams) voiceTrace('media.stream-closed', {runId:stream.runId,streamId,frames:stream.sequence,bytes:stream.bytes})
    connection.streams.clear()
    connection.resolve({ ok: false, stage: 'cloud', code: code ?? 'VOICE_DISCONNECTED' })
    this.options.send({ type: 'disabled', subscriptionId: connection.subscriptionId, ...(code && { code }) })
    connection.unsubscribe?.()
    connection.socket?.terminate()
  }
}
