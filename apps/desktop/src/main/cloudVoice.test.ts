import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, test, vi } from 'vitest'
import WebSocket from 'ws'

import { ASR_FORMAT, TTS_FORMAT, VOICE_LIMITS, decodePcmFrame, encodePcmFrame, type VoiceBridgeEvent } from '../shared/agentVoice'
import type { Capture, CaptureEvent } from '../shared/voiceCapture'
import { CloudVoice, parseVoiceUrl } from './cloudVoice'

class Socket extends EventEmitter {
  readyState: number = WebSocket.OPEN
  bufferedAmount = 0
  sent: Array<string | Uint8Array> = []
  ping = vi.fn()
  terminate = vi.fn(() => { this.readyState = WebSocket.CLOSED })
  send(payload: string | Uint8Array, callback: (error?: Error) => void) { this.sent.push(payload); callback() }
  json(event: object) { this.emit('message', Buffer.from(JSON.stringify(event)), false) }
  binary(frame: Uint8Array) { this.emit('message', Buffer.from(frame), true) }
  controls() { return this.sent.filter((item): item is string => typeof item === 'string').map(item => JSON.parse(item)) }
}
function fixture() {
  const socket = new Socket(), events: VoiceBridgeEvent[] = []
  const sessionId = randomUUID(), subscriptionId = randomUUID(), channelId = randomUUID()
  const receipts: Array<{ capture: Capture; result: { text: string } | { error: string } }> = []
  const create = vi.fn((_url: string, _options: WebSocket.ClientOptions) => socket as unknown as WebSocket)
  const voice = new CloudVoice({ url: 'wss://example.invalid/agent/voice/ws', send: event => events.push(event),
    acknowledge: (capture, result) => receipts.push({ capture, result }), createSocket: create })
  const capture = { captureId: randomUUID(), connectionId: randomUUID(), subscriptionId: randomUUID() }
  const server = (event: object) => socket.json({ v: 1, sessionId, ...event })
  const audio = (event: Omit<CaptureEvent, keyof Capture> | object) => voice.handleCapture({ ...capture, ...event } as CaptureEvent, subscriptionId)
  const connect = async () => {
    const promise = voice.connect({ sessionId, subscriptionId, authorization: 'Bearer private-test-token' })
    socket.emit('open')
    server({ type: 'voice.ready', channelId })
    await expect(promise).resolves.toEqual({ ok: true, channelId })
  }
  const first = () => {
    audio({ event: 'capture.audio-first' })
    const start = socket.controls().findLast(item => item.type === 'audio.start')
    return start.utteranceId as string
  }
  return { voice, socket, events, receipts, create, sessionId, subscriptionId, channelId, capture, connect, server, audio, first }
}

afterEach(() => vi.useRealTimers())

describe('cloud voice Main owner', () => {
  test('uses only header bearer and a session URL, supports TTS without a device and protocol ping', async () => {
    vi.useFakeTimers()
    const f = fixture()
    await f.connect()
    const [url, options] = f.create.mock.calls[0]
    expect(url).toBe(`wss://example.invalid/agent/voice/ws?sessionId=${f.sessionId}`)
    expect(options.headers).toEqual({ Authorization: 'Bearer private-test-token' })
    expect(options.maxPayload).toBe(VOICE_LIMITS.wsPayloadBytes)
    expect(JSON.stringify(f.events)).not.toContain('private-test-token')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(f.socket.ping).toHaveBeenCalledOnce()
    f.voice.disconnect('stale-subscription')
    expect(f.voice.isReady(f.subscriptionId)).toBe(true)
    f.voice.disconnect(f.subscriptionId)
    expect(f.socket.terminate).toHaveBeenCalledOnce()
  })

  test('reports actual first PCM before ready, drains short recording in order before commit, ACKs final once', async () => {
    const f = fixture()
    await f.connect()
    f.audio({ event: 'capture-started' })
    expect(f.events.filter(event => event.type === 'capture.audio-first')).toHaveLength(0)
    const utteranceId = f.first()
    expect(f.events.at(-1)).toMatchObject({ type: 'capture.audio-first', captureId: f.capture.captureId, utteranceId })
    expect(f.socket.controls()[0]).toMatchObject({ type: 'audio.start', utteranceId, format: ASR_FORMAT })
    f.audio({ event: 'capture.pcm', pcm: Buffer.from([1, 0, 2, 0]).toString('base64'), sequence: 0 })
    f.audio({ event: 'capture.pcm', pcm: Buffer.from([3, 0]).toString('base64'), sequence: 1 })
    f.audio({ event: 'capture.input-ended' })
    expect(f.socket.sent).toHaveLength(1)
    f.server({ type: 'audio.ready', utteranceId, provider: 'aliyun', model: 'paraformer-realtime-v2' })
    expect(f.socket.sent).toHaveLength(4)
    const frames = f.socket.sent.filter((item): item is Uint8Array => typeof item !== 'string').map(decodePcmFrame)
    expect(frames.map(frame => [frame.streamId, frame.sequence, [...frame.pcm]])).toEqual([
      [utteranceId, 0, [1, 0, 2, 0]], [utteranceId, 1, [3, 0]]
    ])
    expect(JSON.parse(f.socket.sent.at(-1) as string)).toEqual({ v: 1, type: 'audio.commit', utteranceId })
    f.server({ type: 'asr.partial', utteranceId, text: '整轮' })
    f.server({ type: 'asr.final', utteranceId, text: '整轮修订' })
    f.server({ type: 'asr.final', utteranceId, text: '重复结果' })
    expect(f.receipts).toEqual([{ capture: f.capture, result: { text: '整轮修订' } }])
    expect(f.events.filter(event => event.type === 'asr.final')).toHaveLength(1)
    // Reuse the same socket for the next utterance; no auto-submit or transcript.
    f.first()
    expect(f.create).toHaveBeenCalledOnce()
    expect(f.socket.controls().filter(item => item.type === 'turn.submit')).toHaveLength(0)
    f.voice.disconnect()
  })

  test('bounds pre-ready PCM at 10 seconds and fails rather than replaying or truncating', async () => {
    const f = fixture()
    await f.connect()
    f.first()
    const pcm = Buffer.alloc(32_000).toString('base64')
    for (let sequence = 0; sequence <= 10; sequence++) f.audio({ event: 'capture.pcm', pcm, sequence })
    expect(f.receipts).toHaveLength(1)
    expect(f.receipts[0].result).toEqual({ error: 'AUDIO_READY_BUFFER_OVERFLOW' })
    expect(f.events.at(-1)).toMatchObject({ type: 'capture.failed', code: 'AUDIO_READY_BUFFER_OVERFLOW' })
    expect(f.socket.controls().at(-1).type).toBe('audio.cancel')
    f.voice.disconnect()
  })

  test('does not attach stale device/subscription blocks, validates PCM order, and cancels only input', async () => {
    const f = fixture()
    await f.connect()
    const utteranceId = f.first()
    f.voice.handleCapture({ ...f.capture, event: 'capture.pcm', pcm: 'AAA=', sequence: 0 }, 'stale')
    f.audio({ event: 'capture.pcm', pcm: 'AAAA', sequence: 1 })
    expect(f.receipts[0].result).toEqual({ error: 'AUDIO_SEQUENCE_INVALID' })
    expect(f.socket.controls().at(-1)).toMatchObject({ type: 'audio.cancel', utteranceId })
    expect(f.voice.isReady(f.subscriptionId)).toBe(true)
    f.voice.disconnect()
  })

  test('reports failure before first PCM without claiming recording and suppresses duplicate host failure echoes', async () => {
    const f = fixture()
    await f.connect()
    f.audio({ event: 'capture-failed', error: 'empty_recording' })
    expect(f.events.at(-1)).toMatchObject({ type: 'capture.failed', code: 'empty_recording' })
    expect(f.events.some(event => event.type === 'capture.audio-first')).toBe(false)
    const count = f.events.length
    f.audio({ event: 'capture-failed', error: 'empty_recording' })
    expect(f.events).toHaveLength(count)
    expect(f.socket.controls()).toHaveLength(0)
    f.voice.disconnect()
  })

  test('runtime-origin failure cancels upload without a stale Host receipt and the next PTT works', async () => {
    const f = fixture()
    await f.connect()
    const failedUtterance = f.first()
    f.audio({ event: 'capture-failed', error: 'capture_timeout' })
    expect(f.receipts).toEqual([])
    expect(f.socket.controls().at(-1)).toEqual({ v: 1, type: 'audio.cancel', utteranceId: failedUtterance })
    expect(f.events.filter(event => event.type === 'capture.failed')).toHaveLength(1)
    const next = { ...f.capture, captureId: randomUUID() }
    f.voice.handleCapture({ ...next, event: 'capture.audio-first' }, f.subscriptionId)
    const utteranceId = f.socket.controls().at(-1).utteranceId
    f.server({ type: 'audio.ready', utteranceId, provider: 'aliyun', model: 'paraformer-realtime-v2' })
    f.voice.handleCapture({ ...next, event: 'capture.pcm', pcm: 'AAA=', sequence: 0 }, f.subscriptionId)
    f.voice.handleCapture({ ...next, event: 'capture.input-ended' }, f.subscriptionId)
    f.server({ type: 'asr.final', utteranceId, text: '下一轮' })
    expect(f.receipts).toEqual([{ capture: next, result: { text: '下一轮' } }])
    f.voice.disconnect()
  })

  test('forwards AG-UI unchanged, PCM after RUN_FINISHED, and media end without closing WS', async () => {
    const f = fixture()
    await f.connect()
    const runId = randomUUID(), audioStreamId = randomUUID()
    const event = { type: 'RUN_FINISHED', runId, threadId: f.sessionId }
    f.server({ type: 'tts.started', runId, audioStreamId, format: TTS_FORMAT, provider: 'aliyun', model: 'qwen3-tts-flash-realtime', voice: 'Cherry' })
    f.server({ type: 'agent.event', runId, event })
    f.socket.binary(encodePcmFrame(audioStreamId, 0, new Uint8Array([1, 0, 2, 0])))
    f.server({ type: 'tts.ended', runId, audioStreamId })
    expect(f.events.find(item => item.type === 'agent.event')).toMatchObject({ event, runId })
    const pcm = f.events.find(item => item.type === 'audio.pcm')
    expect(pcm?.type === 'audio.pcm' && [...new Uint8Array(pcm.pcm)]).toEqual([1, 0, 2, 0])
    expect(f.voice.isReady(f.subscriptionId)).toBe(true)
    expect(f.socket.terminate).not.toHaveBeenCalled()
    f.voice.disconnect()
  })

  test('stop affects TTS alone and stays stopped across late starts and buffered audio', async () => {
    const f = fixture()
    await f.connect()
    const runId = randomUUID(), audioStreamId = randomUUID()
    const start = { type: 'tts.started', runId, audioStreamId, format: TTS_FORMAT, provider: 'aliyun', model: 'qwen3-tts-flash-realtime', voice: 'Cherry' }
    f.server(start)
    f.voice.stopSpeech({ subscriptionId: f.subscriptionId, runId })
    f.socket.binary(encodePcmFrame(audioStreamId, 0, new Uint8Array([1, 0])))
    f.server(start)
    f.server({ type: 'agent.event', runId, event: { type: 'TEXT_MESSAGE_CONTENT', delta: '文字继续' } })
    expect(f.events.filter(item => item.type === 'audio.pcm')).toHaveLength(0)
    expect(f.events.filter(item => item.type === 'tts.started')).toHaveLength(1)
    expect(f.socket.controls()).toEqual([{ v: 1, type: 'tts.stop', runId }])
    expect(f.events.at(-1)?.type).toBe('agent.event')
    f.voice.disconnect()
  })

  test('rejects media gaps and send overflow, ignores late data after disconnect and does not reconnect', async () => {
    const f = fixture()
    await f.connect()
    const runId = randomUUID(), audioStreamId = randomUUID()
    f.server({ type: 'tts.started', runId, audioStreamId, format: TTS_FORMAT, provider: 'aliyun', model: 'qwen3-tts-flash-realtime', voice: 'Cherry' })
    f.socket.binary(encodePcmFrame(audioStreamId, 1, new Uint8Array([0, 0])))
    expect(f.events.at(-1)).toMatchObject({ type: 'tts.error', code: 'AUDIO_SEQUENCE_INVALID' })
    f.socket.bufferedAmount = VOICE_LIMITS.pendingSendBytes
    expect(() => f.voice.cancel({ subscriptionId: f.subscriptionId, runId })).toThrow('VOICE_SEND_OVERFLOW')
    f.socket.emit('close')
    const count = f.events.length
    f.server({ type: 'agent.event', runId, event: { type: 'RUN_FINISHED' } })
    expect(f.events).toHaveLength(count)
    expect(f.create).toHaveBeenCalledOnce()
  })

  test('clears pending capture and reports disconnect, retaining original IDs for host ACK', async () => {
    const f = fixture()
    await f.connect()
    f.first()
    f.socket.emit('error', new Error('no credential leakage'))
    expect(f.receipts).toEqual([{ capture: f.capture, result: { error: 'VOICE_CONNECTION_FAILED' } }])
    expect(f.events.at(-1)).toEqual({ type: 'disabled', subscriptionId: f.subscriptionId, code: 'VOICE_CONNECTION_FAILED' })
    expect(f.create).toHaveBeenCalledOnce()
  })

  test('allows only controlled WS endpoints, header credentials and supported ASR choices', async () => {
    for (const url of ['wss://user:pass@example.com/agent/voice/ws', 'ws://example.com/agent/voice/ws', 'wss://example.com/agent/voice/ws?token=x', 'wss://example.com/agent/voice/ws#x']) expect(parseVoiceUrl(url)).toBeNull()
    expect(parseVoiceUrl('ws://127.0.0.1:3000/agent/voice/ws')).not.toBeNull()
    const f = fixture()
    await expect(f.voice.connect({ subscriptionId: f.subscriptionId, sessionId: f.sessionId, authorization: 'Bearer bad\nvalue' })).resolves.toMatchObject({ ok: false })
    await expect(f.voice.connect({ subscriptionId: f.subscriptionId, sessionId: f.sessionId, authorization: 'Bearer x', asr: { provider: 'unknown' } })).resolves.toMatchObject({ ok: false })
    expect(f.create).not.toHaveBeenCalled()
  })

  test('a replaced connection cannot resolve or emit into the newer session, and no automatic retry occurs', async () => {
    const sockets: Socket[] = [], events: VoiceBridgeEvent[] = []
    const voice = new CloudVoice({ url: 'ws://127.0.0.1:3000/agent/voice/ws', send: event => events.push(event), acknowledge: () => {},
      createSocket: () => { const socket = new Socket(); sockets.push(socket); return socket as unknown as WebSocket } })
    const old = { subscriptionId: randomUUID(), sessionId: randomUUID(), authorization: 'Bearer one' }
    const next = { subscriptionId: randomUUID(), sessionId: randomUUID(), authorization: 'Bearer two' }
    const pendingOld = voice.connect(old)
    const pendingNext = voice.connect(next)
    sockets[0].json({ v: 1, type: 'voice.ready', sessionId: old.sessionId, channelId: randomUUID() })
    await expect(pendingOld).resolves.toMatchObject({ ok: false })
    sockets[1].json({ v: 1, type: 'voice.ready', sessionId: next.sessionId, channelId: randomUUID() })
    await expect(pendingNext).resolves.toMatchObject({ ok: true })
    expect(events.filter(event => event.type === 'voice.ready')).toHaveLength(1)
    voice.disconnect(old.subscriptionId)
    expect(voice.isReady(next.subscriptionId)).toBe(true)
    sockets[0].emit('error', new Error('late error'))
    expect(voice.isReady(next.subscriptionId)).toBe(true)
    expect(sockets).toHaveLength(2)
    voice.disconnect()
  })

  test('ready timeout releases capture exactly once and long recording does not inherit a 35-second WS deadline', async () => {
    vi.useFakeTimers()
    const f = fixture()
    await f.connect()
    f.first()
    await vi.advanceTimersByTimeAsync(VOICE_LIMITS.readyTimeoutMs)
    expect(f.receipts[0].result).toEqual({ error: 'AUDIO_READY_TIMEOUT' })
    expect(f.receipts).toHaveLength(1)
    const utteranceId = f.first()
    f.server({ type: 'audio.ready', utteranceId, provider: 'aliyun', model: 'paraformer-realtime-v2' })
    await vi.advanceTimersByTimeAsync(40_000)
    expect(f.voice.isReady(f.subscriptionId)).toBe(true)
    f.audio({ event: 'capture.pcm', pcm: 'AAA=', sequence: 0 })
    f.audio({ event: 'capture.input-ended' })
    f.server({ type: 'asr.final', utteranceId, text: '长录音' })
    expect(f.receipts.at(-1)?.result).toEqual({ text: '长录音' })
    f.voice.disconnect()
  })
})

describe('borrowed DesktopChannel media', () => {
  test('queues capture PCM, accepts ASR and TTS, detaches without closing channel or owning turns', async () => {
    const sessionId = randomUUID(), subscriptionId = randomUUID(), channelId = randomUUID()
    let listener: ((event: Record<string, unknown> | Buffer) => void) | undefined
    const unsubscribe = vi.fn(), sendMedia = vi.fn(), events: VoiceBridgeEvent[] = [], acknowledge = vi.fn()
    const media = { sendMedia, getVoiceChannelId: () => channelId, onMedia: (fn: typeof listener) => { listener = fn; return unsubscribe } }
    const voice = new CloudVoice({ url: undefined, send: e => events.push(e), acknowledge })
    await expect(voice.attach({ sessionId, subscriptionId, media })).resolves.toEqual({ ok: true, channelId })
    const capture = { captureId: randomUUID(), connectionId: randomUUID(), subscriptionId }
    voice.handleCapture({ ...capture, event: 'capture.audio-first' }, subscriptionId)
    const utteranceId = sendMedia.mock.calls[0][0].utteranceId
    voice.handleCapture({ ...capture, event: 'capture.pcm', sequence: 0, pcm: Buffer.from([0, 0]).toString('base64') }, subscriptionId)
    voice.handleCapture({ ...capture, event: 'capture.input-ended' }, subscriptionId)
    expect(sendMedia).toHaveBeenCalledTimes(1)
    listener!({ type: 'audio.ready', utteranceId, provider: 'aliyun', model: 'paraformer-realtime-v2' })
    expect(sendMedia.mock.calls[1][0]).toBeInstanceOf(Uint8Array)
    expect(sendMedia.mock.calls[2][0].type).toBe('audio.commit')
    listener!({ type: 'asr.final', utteranceId, text: '测试训练' })
    expect(acknowledge).toHaveBeenCalledWith(capture, { text: '测试训练' })
    const runId = randomUUID(), audioStreamId = randomUUID()
    listener!({ type: 'tts.started', runId, audioStreamId, format: TTS_FORMAT, provider: 'tencent', model: 'tts', voice: 'test' })
    listener!(Buffer.from(encodePcmFrame(audioStreamId, 0, Buffer.from([0, 0]))))
    expect(events.some(e => e.type === 'audio.pcm')).toBe(true)
    expect(() => voice.cancel({ subscriptionId, runId })).toThrow('DESKTOP_HOST_OWNS_TURNS')
    voice.disconnect()
    expect(unsubscribe).toHaveBeenCalledOnce()
    expect(voice.isReady(subscriptionId)).toBe(false)
  })
  test('waits for voice.ready and invalidates on shared channel disconnect', async () => {
    let listener!: (event: Record<string, unknown> | Buffer) => void
    const voice = new CloudVoice({ url: undefined, send: vi.fn(), acknowledge: vi.fn() })
    const subscriptionId = randomUUID()
    const ready = voice.attach({ subscriptionId, sessionId: randomUUID(), media: {
      sendMedia: vi.fn(), getVoiceChannelId: () => null, onMedia: fn => { listener = fn; return vi.fn() }
    } })
    listener({ type: 'voice.ready', channelId: randomUUID() })
    expect((await ready).ok).toBe(true)
    listener({ type: 'voice.disconnected' })
    expect(voice.isReady(subscriptionId)).toBe(false)
  })
})
