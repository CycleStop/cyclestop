import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import WebSocket from 'ws'
import {
  ALPINE_LAKESIDE_ROUTE_IDENTITY,
  SQUAD_PROTOCOL_VERSION,
  type SquadStatePayload
} from '../shared/squadContracts'
import {
  resolveSquadWsUrl,
  SQUAD_MAX_BUFFERED_BYTES,
  SQUAD_MAX_PAYLOAD_BYTES,
  SquadChannel,
  SquadProtocolError,
  type SquadSocketLike
} from './squadChannel'

class FakeSocket extends EventEmitter implements SquadSocketLike {
  readyState: number = WebSocket.CONNECTING
  bufferedAmount = 0
  sent: string[] = []
  closedWith: { code?: number; reason?: string } | null = null
  terminated = false

  send(data: string): void {
    this.sent.push(data)
  }

  close(code?: number, reason?: string): void {
    this.closedWith = { code, reason }
    this.readyState = WebSocket.CLOSED
  }

  terminate(): void {
    this.terminated = true
    this.readyState = WebSocket.CLOSED
  }

  openNow(): void {
    this.readyState = WebSocket.OPEN
    this.emit('open')
  }

  receiveJson(payload: unknown): void {
    this.emit('message', Buffer.from(JSON.stringify(payload), 'utf8'), false)
  }
}

const sampleState: SquadStatePayload = {
  seq: 1,
  rideKind: 'segment_sim',
  activeSegmentId: 'csp-synth-short-climb',
  sMeters: 350.5,
  speedMps: 6.2,
  powerWatts: 240,
  wkg: 3.43,
  cadenceRpm: 88,
  isCoasting: false,
  phase: 'in_segment',
  activityState: 'running',
  segmentElapsedSec: 45.2,
  completed: false,
  finalSegmentSec: null,
  cleanEffort: true
}

afterEach(() => {
  vi.useRealTimers()
})

describe('SquadChannel', () => {
  it('validates squad WebSocket URLs and loopback allowance', () => {
    expect(resolveSquadWsUrl('https://example.invalid')).toBe('wss://example.invalid/squad/ws')
    expect(resolveSquadWsUrl('http://127.0.0.1:8787', true)).toBe('ws://127.0.0.1:8787/squad/ws')
    expect(() => resolveSquadWsUrl('http://127.0.0.1:8787', false)).toThrow(SquadProtocolError)
    expect(() => resolveSquadWsUrl('http://example.com', true)).toThrow(SquadProtocolError)
    expect(() => resolveSquadWsUrl('https://example.invalid/?token=leak')).toThrow(SquadProtocolError)
  })

  it('passes Bearer Authorization and X-CS-Session-Source headers with 4096 maxPayload', async () => {
    const socket = new FakeSocket()
    let capturedUrl = ''
    let capturedOpts: { headers: Record<string, string>; maxPayload: number; perMessageDeflate: false } | null = null

    const channel = new SquadChannel({
      origin: 'https://example.invalid',
      authorize: async () => 'Bearer test-access-token',
      createSocket: (url, opts) => {
        capturedUrl = url
        capturedOpts = opts
        queueMicrotask(() => socket.openNow())
        return socket
      }
    })

    await channel.connect()
    expect(capturedUrl).toBe('wss://example.invalid/squad/ws')
    expect(capturedOpts).toEqual({
      headers: {
        Authorization: 'Bearer test-access-token',
        'X-CS-Session-Source': 'cyclekit'
      },
      maxPayload: SQUAD_MAX_PAYLOAD_BYTES,
      perMessageDeflate: false
    })
  })

  it('correlates create/inspect/join/updateAuth requests by reqId and handles squad.error', async () => {
    const socket = new FakeSocket()
    const channel = new SquadChannel({
      origin: 'http://127.0.0.1:8787',
      allowLoopback: true,
      authorize: async () => 'Bearer dev-token',
      createSocket: () => {
        queueMicrotask(() => socket.openNow())
        return socket
      }
    })
    await channel.connect()

    const createPromise = channel.create(ALPINE_LAKESIDE_ROUTE_IDENTITY)
    const createSent = JSON.parse(socket.sent[0])
    expect(createSent.type).toBe('squad.create')
    expect(createSent.protocolVersion).toBe(SQUAD_PROTOCOL_VERSION)
    socket.receiveJson({
      type: 'squad.joined',
      reqId: createSent.reqId,
      protocolVersion: 1,
      roomCode: '849201',
      selfSlot: 0,
      selfUserId: '1001',
      maxMembers: 6,
      routeId: ALPINE_LAKESIDE_ROUTE_IDENTITY.routeId,
      routeRevision: 1,
      contentHash: ALPINE_LAKESIDE_ROUTE_IDENTITY.contentHash,
      serverTsMs: 1700000000000,
      members: []
    })
    const joined = await createPromise
    expect(joined.roomCode).toBe('849201')
    expect(joined.selfSlot).toBe(0)

    const inspectPromise = channel.inspect('999999')
    const inspectSent = JSON.parse(socket.sent[1])
    socket.receiveJson({
      type: 'squad.error',
      reqId: inspectSent.reqId,
      code: 'RATE_LIMITED',
      message: 'Too many attempts',
      retryAfterSec: 30
    })
    await expect(inspectPromise).rejects.toMatchObject({
      code: 'RATE_LIMITED',
      retryAfterSec: 30
    })

    const authPromise = channel.updateAuth('Bearer renewed-token')
    const authSent = JSON.parse(socket.sent[2])
    expect(authSent.type).toBe('auth.update')
    socket.receiveJson({ type: 'auth.updated', reqId: authSent.reqId, ok: true })
    await expect(authPromise).resolves.toBeUndefined()
  })

  it('rejects timed-out requests with REQUEST_TIMEOUT', async () => {
    vi.useFakeTimers()
    const socket = new FakeSocket()
    const channel = new SquadChannel({
      origin: 'http://127.0.0.1:8787',
      allowLoopback: true,
      requestTimeoutMs: 500,
      authorize: async () => 'Bearer dev-token',
      createSocket: () => {
        queueMicrotask(() => socket.openNow())
        return socket
      }
    })
    await channel.connect()

    const pending = channel.inspect('849201')
    const assertion = expect(pending).rejects.toMatchObject({ code: 'REQUEST_TIMEOUT' })
    await vi.advanceTimersByTimeAsync(500)
    await assertion
  })

  it('drops outbound squad.state under backpressure and dispatches tick/notice/leave', async () => {
    const socket = new FakeSocket()
    const ticks: unknown[] = []
    const notices: unknown[] = []
    const channel = new SquadChannel({
      origin: 'http://127.0.0.1:8787',
      allowLoopback: true,
      authorize: async () => 'Bearer dev-token',
      onTick: tick => ticks.push(tick),
      onNotice: notice => notices.push(notice),
      createSocket: () => {
        queueMicrotask(() => socket.openNow())
        return socket
      }
    })
    await channel.connect()

    expect(channel.sendState(sampleState)).toBe(true)
    expect(socket.sent).toHaveLength(1)

    socket.bufferedAmount = SQUAD_MAX_BUFFERED_BYTES + 1
    expect(channel.sendState(sampleState)).toBe(false)
    expect(socket.sent).toHaveLength(1)

    socket.bufferedAmount = 0
    socket.receiveJson({ type: 'squad.tick', roomCode: '849201', serverTsMs: 12345, members: [] })
    socket.receiveJson({ type: 'squad.notice', code: 'SERVER_RESTARTING', reconnectAfterMs: 1500 })
    expect(ticks).toHaveLength(1)
    expect(notices).toEqual([{ code: 'SERVER_RESTARTING', reconnectAfterMs: 1500 }])

    channel.sendLeaveBestEffort({ finalSegmentSec: 1334.6, cleanEffort: true })
    const leaveFrame = JSON.parse(socket.sent[1])
    expect(leaveFrame).toEqual({ type: 'squad.leave', finalSegmentSec: 1334.6, cleanEffort: true })
    expect(socket.closedWith).not.toBeNull()
  })

  it('sends staging frames (set_ready, pacer_upsert, kick, start_ride, host_scene_ready) and dispatches new server events & errors', async () => {
    const socket = new FakeSocket()
    const rideStarted: unknown[] = []
    const countdowns: unknown[] = []
    const kicked: unknown[] = []
    const ticks: unknown[] = []

    const channel = new SquadChannel({
      origin: 'http://127.0.0.1:8787',
      allowLoopback: true,
      authorize: async () => 'Bearer dev-token',
      onTick: tick => ticks.push(tick),
      onRideStarted: ev => rideStarted.push(ev),
      onCountdown: ev => countdowns.push(ev),
      onKicked: ev => kicked.push(ev),
      createSocket: () => {
        queueMicrotask(() => socket.openNow())
        return socket
      }
    })
    await channel.connect()

    const createP = channel.create({ ...ALPINE_LAKESIDE_ROUTE_IDENTITY, trainerReady: true, rideKind: 'workout' })
    const createSent = JSON.parse(socket.sent[0])
    expect(createSent).toMatchObject({
      type: 'squad.create',
      trainerReady: true,
      rideKind: 'workout'
    })
    socket.receiveJson({
      type: 'squad.joined',
      reqId: createSent.reqId,
      protocolVersion: 1,
      roomCode: '849201',
      selfSlot: 0,
      selfUserId: '1001',
      maxMembers: 6,
      routeId: ALPINE_LAKESIDE_ROUTE_IDENTITY.routeId,
      routeRevision: 1,
      contentHash: ALPINE_LAKESIDE_ROUTE_IDENTITY.contentHash,
      roomPhase: 'staging',
      hostUserId: '1001',
      goAtServerMs: null,
      pacers: [],
      serverTsMs: 1700000000000,
      members: []
    })
    await expect(createP).resolves.toMatchObject({ roomPhase: 'staging', hostUserId: '1001' })

    const setReadyP = channel.setReady({ ready: true, trainerReady: true, rideKind: 'segment_sim' })
    const setReadySent = JSON.parse(socket.sent[1])
    expect(setReadySent).toMatchObject({ type: 'squad.set_ready', ready: true, trainerReady: true, rideKind: 'segment_sim' })
    socket.receiveJson({ type: 'squad.ack', reqId: setReadySent.reqId, ok: true })
    await expect(setReadyP).resolves.toBeUndefined()

    const pacerP = channel.upsertPacer({ slot: 2, targetWkg: 3.5 })
    const pacerSent = JSON.parse(socket.sent[2])
    expect(pacerSent).toMatchObject({ type: 'squad.pacer_upsert', slot: 2, targetWkg: 3.5 })
    socket.receiveJson({ type: 'squad.ack', reqId: pacerSent.reqId, ok: true })
    await expect(pacerP).resolves.toBeUndefined()

    const kickP = channel.kick({ targetKind: 'member', targetId: '1002' })
    const kickSent = JSON.parse(socket.sent[3])
    expect(kickSent).toMatchObject({ type: 'squad.kick', targetKind: 'member', targetId: '1002' })
    socket.receiveJson({ type: 'squad.error', reqId: kickSent.reqId, code: 'NOT_HOST', message: 'Host only' })
    await expect(kickP).rejects.toMatchObject({ code: 'NOT_HOST' })

    const startP = channel.startRide()
    const startSent = JSON.parse(socket.sent[4])
    expect(startSent.type).toBe('squad.start_ride')
    socket.receiveJson({ type: 'squad.error', reqId: startSent.reqId, code: 'NOT_ALL_READY', message: 'Wait for all' })
    await expect(startP).rejects.toMatchObject({ code: 'NOT_ALL_READY' })

    const sceneReadyP = channel.hostSceneReady()
    const sceneReadySent = JSON.parse(socket.sent[5])
    expect(sceneReadySent.type).toBe('squad.host_scene_ready')
    socket.receiveJson({ type: 'squad.ack', reqId: sceneReadySent.reqId, ok: true })
    await expect(sceneReadyP).resolves.toBeUndefined()

    socket.receiveJson({ type: 'squad.ride_started', roomCode: '849201', serverTsMs: 1700000010000 })
    socket.receiveJson({ type: 'squad.countdown', roomCode: '849201', goAtServerMs: 1700000019000, durationSec: 8, serverTsMs: 1700000011000 })
    // Fallback when server omits durationSec -> defaults to 8s
    socket.receiveJson({ type: 'squad.countdown', roomCode: '849201', goAtServerMs: 1700000020000, serverTsMs: 1700000012000 })
    socket.receiveJson({ type: 'squad.kicked', roomCode: '849201', reason: 'KICKED_BY_HOST' })
    socket.receiveJson({
      type: 'squad.tick',
      roomCode: '849201',
      serverTsMs: 1700000012000,
      roomPhase: 'riding',
      hostUserId: '1001',
      goAtServerMs: 1700000019000,
      pacers: [{ id: 'pacer-1', slot: 2, targetWkg: 3.5 }],
      members: []
    })

    expect(rideStarted).toEqual([{ roomCode: '849201', serverTsMs: 1700000010000 }])
    expect(countdowns).toEqual([
      { roomCode: '849201', goAtServerMs: 1700000019000, durationSec: 8, serverTsMs: 1700000011000 },
      { roomCode: '849201', goAtServerMs: 1700000020000, durationSec: 8, serverTsMs: 1700000012000 }
    ])
    expect(kicked).toEqual([{ roomCode: '849201', reason: 'KICKED_BY_HOST' }])
    expect(ticks[0]).toMatchObject({
      roomPhase: 'riding',
      hostUserId: '1001',
      goAtServerMs: 1700000019000,
      pacers: [{ id: 'pacer-1', slot: 2, targetWkg: 3.5 }]
    })
  })

  it('fails fast on un-correlated squad.error frames (without reqId), preserves PROTOCOL_MISMATCH/TIMEOUT, and classifies HTTP upgrade / WS 1008 errors accurately', async () => {
    expect(() => resolveSquadWsUrl('not a valid url')).toThrow(SquadProtocolError)

    // 1. Un-correlated squad.error (missing reqId, e.g. old DEV v002 strict Zod rejecting new create fields)
    const socket1 = new FakeSocket()
    const channel1 = new SquadChannel({
      origin: 'http://127.0.0.1:8787',
      allowLoopback: true,
      requestTimeoutMs: 10_000,
      authorize: async () => 'Bearer dev-token',
      createSocket: () => {
        queueMicrotask(() => socket1.openNow())
        return socket1
      }
    })
    await channel1.connect()
    const createP = channel1.create({ ...ALPINE_LAKESIDE_ROUTE_IDENTITY, trainerReady: false, rideKind: 'segment_sim' })
    socket1.receiveJson({
      type: 'squad.error',
      code: 'INVALID_FRAME',
      message: "Unrecognized key(s) in object: 'trainerReady', 'rideKind'"
    })
    await expect(createP).rejects.toMatchObject({
      code: 'INVALID_FRAME',
      message: "Unrecognized key(s) in object: 'trainerReady', 'rideKind'"
    })

    // 2. PROTOCOL_MISMATCH and TIMEOUT error codes preserved distinctly
    const inspectMismatch = channel1.inspect('849201')
    const sent1 = JSON.parse(socket1.sent[1])
    socket1.receiveJson({ type: 'squad.error', reqId: sent1.reqId, code: 'PROTOCOL_MISMATCH', message: 'v3 required' })
    await expect(inspectMismatch).rejects.toMatchObject({ code: 'PROTOCOL_MISMATCH' })

    const inspectTimeout = channel1.inspect('849202')
    const sent2 = JSON.parse(socket1.sent[2])
    socket1.receiveJson({ type: 'squad.error', reqId: sent2.reqId, code: 'TIMEOUT', message: 'upstream timeout' })
    await expect(inspectTimeout).rejects.toMatchObject({ code: 'REQUEST_TIMEOUT' })

    // 3. WS 1008 close during in-flight request rejects with AUTH_EXPIRED (not DISCONNECTED)
    const pendingJoin = channel1.join({ roomCode: '849201', contentHash: ALPINE_LAKESIDE_ROUTE_IDENTITY.contentHash })
    socket1.emit('close', 1008, Buffer.from('token_expired'))
    await expect(pendingJoin).rejects.toMatchObject({ code: 'AUTH_EXPIRED' })

    // 4. WebSocket HTTP upgrade 401/403/429/503 vs real network ECONNREFUSED
    for (const [err, expectedCode] of [
      [new Error('Unexpected server response: 401'), 'AUTH_EXPIRED'],
      [new Error('Unexpected server response: 403'), 'AUTH_REQUIRED'],
      [new Error('Unexpected server response: 429'), 'RATE_LIMITED'],
      [new Error('Unexpected server response: 503'), 'SQUAD_UNAVAILABLE'],
      [Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:8787'), { code: 'ECONNREFUSED' }), 'CONNECTION_FAILED']
    ] as const) {
      const sock = new FakeSocket()
      const ch = new SquadChannel({
        origin: 'http://127.0.0.1:8787',
        allowLoopback: true,
        authorize: async () => 'Bearer dev-token',
        createSocket: () => {
          queueMicrotask(() => sock.emit('error', err))
          return sock
        }
      })
      await expect(ch.connect()).rejects.toMatchObject({ code: expectedCode })
    }
  })

  it('aborts connect without opening a socket when close() is called while authorize() is pending', async () => {
    let resolveAuth: ((token: string) => void) | null = null
    const createSocket = vi.fn(() => new FakeSocket())
    const channel = new SquadChannel({
      origin: 'http://127.0.0.1:8787',
      allowLoopback: true,
      requestTimeoutMs: 5000,
      authorize: () =>
        new Promise<string>(resolve => {
          resolveAuth = resolve
        }),
      createSocket
    })

    const connectP = channel.connect()
    expect(resolveAuth).toBeTruthy()
    channel.close()
    resolveAuth!('Bearer late-token')

    await expect(connectP).rejects.toMatchObject({ code: 'DISCONNECTED' })
    expect(createSocket).not.toHaveBeenCalled()
    expect(channel.isOpen).toBe(false)
  })

  it('sends squad.ping on keepalive interval, handles squad.pong, and resets dead-socket watchdog on any inbound frame', async () => {
    vi.useFakeTimers()
    const socket = new FakeSocket()
    const errors: SquadProtocolError[] = []
    const closes: Array<{ code: number; reason: string }> = []

    const channel = new SquadChannel({
      origin: 'http://127.0.0.1:8787',
      allowLoopback: true,
      keepaliveIntervalMs: 1000,
      staleSocketTimeoutMs: 2500,
      authorize: async () => 'Bearer dev-token',
      onError: err => errors.push(err),
      onClose: ev => closes.push(ev),
      createSocket: () => {
        queueMicrotask(() => socket.openNow())
        return socket
      }
    })
    await channel.connect()

    // Keepalive fires at 1000 ms with squad.ping
    await vi.advanceTimersByTimeAsync(1000)
    expect(socket.sent).toHaveLength(1)
    expect(JSON.parse(socket.sent[0])).toMatchObject({ type: 'squad.ping' })
    expect(typeof JSON.parse(socket.sent[0]).tsMs).toBe('number')

    // Server responds with squad.pong at 1200 ms -> updates lastInboundAtMs and emits no error
    await vi.advanceTimersByTimeAsync(200)
    socket.receiveJson({ type: 'squad.pong', tsMs: JSON.parse(socket.sent[0]).tsMs, serverTsMs: Date.now() })
    expect(errors).toHaveLength(0)

    // At t = 2500 ms (1300 ms since pong < 2500 ms timeout), socket is still alive!
    await vi.advanceTimersByTimeAsync(1300)
    expect(socket.terminated).toBe(false)
    expect(closes).toHaveLength(0)

    // A regular squad.tick at t = 3400 ms also refreshes the watchdog
    await vi.advanceTimersByTimeAsync(900)
    socket.receiveJson({ type: 'squad.tick', roomCode: '849201', serverTsMs: Date.now(), members: [] })

    // 2000 ms later (t = 5400 ms < 3400 + 2500): still alive
    await vi.advanceTimersByTimeAsync(2000)
    expect(socket.terminated).toBe(false)
    expect(closes).toHaveLength(0)

    // Clean close clears keepalive and watchdog timers so no more pings or terminates fire
    const sentBeforeClose = socket.sent.length
    channel.close()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(socket.sent.length).toBe(sentBeforeClose)
    expect(socket.terminated).toBe(false)
    expect(closes).toHaveLength(0)
  })

  it('terminates zombie socket after staleSocketTimeoutMs and notifies onClose with stale_socket_timeout', async () => {
    vi.useFakeTimers()
    const socket = new FakeSocket()
    const closes: Array<{ code: number; reason: string }> = []

    const channel = new SquadChannel({
      origin: 'http://127.0.0.1:8787',
      allowLoopback: true,
      keepaliveIntervalMs: 1000,
      staleSocketTimeoutMs: 2500,
      requestTimeoutMs: 10_000,
      authorize: async () => 'Bearer dev-token',
      onClose: ev => closes.push(ev),
      createSocket: () => {
        queueMicrotask(() => socket.openNow())
        return socket
      }
    })
    await channel.connect()

    const pendingInspect = channel.inspect('849201')
    const inspectAssertion = expect(pendingInspect).rejects.toMatchObject({ code: 'DISCONNECTED' })

    // No inbound frames arrive for 2499 ms -> still alive
    await vi.advanceTimersByTimeAsync(2499)
    expect(socket.terminated).toBe(false)
    expect(closes).toHaveLength(0)

    // At 2500 ms -> watchdog terminates zombie socket and invokes onClose once
    await vi.advanceTimersByTimeAsync(1)
    await inspectAssertion
    expect(socket.terminated).toBe(true)
    expect(channel.isOpen).toBe(false)
    expect(closes).toEqual([{ code: 1006, reason: 'stale_socket_timeout' }])

    // Even if underlying ws later emits 'close', onClose must NOT fire twice
    socket.emit('close', 1006, Buffer.alloc(0))
    expect(closes).toHaveLength(1)
  })

  it('quietly disables squad.ping if an older server rejects squad.ping with uncorrelated INVALID_FRAME', async () => {
    vi.useFakeTimers()
    const socket = new FakeSocket()
    const errors: SquadProtocolError[] = []

    const channel = new SquadChannel({
      origin: 'http://127.0.0.1:8787',
      allowLoopback: true,
      keepaliveIntervalMs: 1000,
      staleSocketTimeoutMs: 10_000,
      authorize: async () => 'Bearer dev-token',
      onError: err => errors.push(err),
      createSocket: () => {
        queueMicrotask(() => socket.openNow())
        return socket
      }
    })
    await channel.connect()

    await vi.advanceTimersByTimeAsync(1000)
    expect(socket.sent).toHaveLength(1)

    socket.receiveJson({
      type: 'squad.error',
      code: 'INVALID_FRAME',
      message: "Invalid literal value, expected known type for 'squad.ping'"
    })
    expect(errors).toHaveLength(0)

    // Subsequent keepalive intervals do not spam squad.ping
    await vi.advanceTimersByTimeAsync(3000)
    expect(socket.sent).toHaveLength(1)
    channel.close()
  })
})
