import { sessionSource } from '../shared/buildIdentity'
import { randomUUID } from 'node:crypto'
import WebSocket, { type RawData } from 'ws'
import {
  isSquadErrorCode,
  isSquadRoomPhase,
  SQUAD_PROTOCOL_VERSION,
  SQUAD_START_COUNTDOWN_SECONDS,
  type SquadCountdownPayload,
  type SquadCreateRequest,
  type SquadErrorCode,
  type SquadInspectResult,
  type SquadJoinedState,
  type SquadJoinRequest,
  type SquadKickedPayload,
  type SquadKickRequest,
  type SquadMemberWire,
  type SquadPacerUpsertRequest,
  type SquadPacerWire,
  type SquadRideStartedPayload,
  type SquadSetAtmosphereRequest,
  type SquadSetReadyRequest,
  type SquadStatePayload,
  type SquadTickPayload
} from '../shared/squadContracts'

export const SQUAD_WS_PATH = '/squad/ws'
export const SQUAD_MAX_PAYLOAD_BYTES = 4096
export const SQUAD_REQUEST_TIMEOUT_MS = 10_000
export const SQUAD_MAX_BUFFERED_BYTES = 8192
export const SQUAD_KEEPALIVE_INTERVAL_MS = 10_000
export const SQUAD_STALE_SOCKET_TIMEOUT_MS = 25_000

export type SquadNotice = {
  code: 'SERVER_RESTARTING' | 'AUTH_EXPIRING'
  reconnectAfterMs?: number
}

export class SquadProtocolError extends Error {
  constructor(
    readonly code: SquadErrorCode,
    message: string,
    readonly retryAfterSec: number | null = null
  ) {
    super(message)
    this.name = 'SquadProtocolError'
  }
}

export type SquadSocketLike = {
  readonly readyState: number
  readonly bufferedAmount: number
  send(data: string): void
  close(code?: number, reason?: string): void
  terminate(): void
  on(event: 'open', listener: () => void): unknown
  on(event: 'message', listener: (data: RawData, isBinary: boolean) => void): unknown
  on(event: 'close', listener: (code: number, reason: Buffer) => void): unknown
  on(event: 'error', listener: (error: Error) => void): unknown
  once(event: 'open', listener: () => void): unknown
  once(event: 'close', listener: (code: number, reason: Buffer) => void): unknown
  once(event: 'error', listener: (error: Error) => void): unknown
}

export type SquadSocketFactory = (
  url: string,
  options: { headers: Record<string, string>; maxPayload: number; perMessageDeflate: false }
) => SquadSocketLike

export type SquadChannelOptions = {
  origin: string
  allowLoopback?: boolean
  authorize: () => Promise<string>
  onTick?: (tick: SquadTickPayload) => void
  onRideStarted?: (event: SquadRideStartedPayload) => void
  onCountdown?: (event: SquadCountdownPayload) => void
  onKicked?: (event: SquadKickedPayload) => void
  onNotice?: (notice: SquadNotice) => void
  onError?: (error: SquadProtocolError) => void
  onClose?: (event: { code: number; reason: string }) => void
  createSocket?: SquadSocketFactory
  requestTimeoutMs?: number
  keepaliveIntervalMs?: number
  staleSocketTimeoutMs?: number
}

export interface SquadChannelLike {
  readonly isOpen: boolean
  connect(): Promise<void>
  create(req: SquadCreateRequest): Promise<SquadJoinedState>
  inspect(roomCode: string): Promise<SquadInspectResult>
  join(req: SquadJoinRequest): Promise<SquadJoinedState>
  setReady(req: SquadSetReadyRequest): Promise<void>
  setAtmosphere?(req: SquadSetAtmosphereRequest): Promise<void>
  upsertPacer(req: SquadPacerUpsertRequest): Promise<void>
  kick(req: SquadKickRequest): Promise<void>
  startRide(): Promise<void>
  hostSceneReady(): Promise<void>
  updateAuth(authorization: string): Promise<void>
  sendState(state: SquadStatePayload): boolean
  sendLeaveBestEffort(options?: { finalSegmentSec?: number | null; cleanEffort?: boolean }): void
  close(): void
}

type PendingRequest = {
  expectedType: string
  resolve: (value: unknown) => void
  reject: (error: SquadProtocolError) => void
  timer: ReturnType<typeof setTimeout>
}

function normalizePacers(raw: unknown): SquadPacerWire[] {
  if (!Array.isArray(raw)) return []
  const result: SquadPacerWire[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    if (
      typeof rec.id === 'string' &&
      rec.id.length > 0 &&
      typeof rec.slot === 'number' &&
      Number.isInteger(rec.slot) &&
      rec.slot >= 0 &&
      rec.slot <= 5 &&
      typeof rec.targetWkg === 'number' &&
      Number.isFinite(rec.targetWkg)
    ) {
      result.push({ id: rec.id, slot: rec.slot, targetWkg: rec.targetWkg })
    }
  }
  return result
}

function toSquadErrorCode(value: unknown, fallback: SquadErrorCode = 'INVALID_FRAME'): SquadErrorCode {
  if (value === 'TIMEOUT') return 'REQUEST_TIMEOUT'
  return isSquadErrorCode(value) ? value : fallback
}

function classifyConnectSocketError(error: unknown): SquadProtocolError {
  const rawMessage = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  const httpMatch = rawMessage.match(/Unexpected server response:\s*(\d{3})\b/i)
  if (httpMatch) {
    const status = Number(httpMatch[1])
    if (status === 401) {
      return new SquadProtocolError('AUTH_EXPIRED', 'Squad WebSocket rejected authorization (HTTP 401)')
    }
    if (status === 403) {
      return new SquadProtocolError('AUTH_REQUIRED', 'Squad WebSocket denied access (HTTP 403)')
    }
    if (status === 429) {
      return new SquadProtocolError('RATE_LIMITED', 'Squad WebSocket rate limited (HTTP 429)')
    }
    if (status === 404 || status === 503) {
      return new SquadProtocolError('SQUAD_UNAVAILABLE', `Squad WebSocket unavailable (HTTP ${status})`)
    }
    return new SquadProtocolError('CONNECTION_FAILED', `Squad WebSocket handshake failed (HTTP ${status})`)
  }
  const errCode =
    error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string'
      ? (error as { code: string }).code
      : null
  const detail = errCode ? ` (${errCode})` : ''
  return new SquadProtocolError('CONNECTION_FAILED', `Squad WebSocket connection failed${detail}`)
}

export function resolveSquadWsUrl(origin: string, allowLoopback = false): string {
  let parsed: URL
  try {
    parsed = new URL(origin)
  } catch {
    throw new SquadProtocolError('CONNECTION_FAILED', 'Invalid squad origin URL')
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new SquadProtocolError('CONNECTION_FAILED', 'Invalid squad origin URL')
  }
  const isLoopbackHost = ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(parsed.hostname)
  if (parsed.protocol === 'https:' || parsed.protocol === 'wss:') {
    parsed.protocol = 'wss:'
  } else if ((parsed.protocol === 'http:' || parsed.protocol === 'ws:') && allowLoopback && isLoopbackHost) {
    parsed.protocol = 'ws:'
  } else {
    throw new SquadProtocolError('CONNECTION_FAILED', 'Squad origin must use HTTPS/WSS')
  }
  parsed.pathname = SQUAD_WS_PATH
  return parsed.toString()
}

export class SquadChannel implements SquadChannelLike {
  private readonly wsUrl: string
  private readonly requestTimeoutMs: number
  private readonly keepaliveIntervalMs: number
  private readonly staleSocketTimeoutMs: number
  private readonly createSocket: SquadSocketFactory
  private socket: SquadSocketLike | null = null
  private pending = new Map<string, PendingRequest>()
  private keepaliveTimer: ReturnType<typeof setInterval> | null = null
  private watchdogTimer: ReturnType<typeof setTimeout> | null = null
  private lastInboundAtMs = 0
  private pingSupported = true
  private closed = false
  private connectSeq = 0

  constructor(private readonly options: SquadChannelOptions) {
    this.wsUrl = resolveSquadWsUrl(options.origin, options.allowLoopback)
    this.requestTimeoutMs = options.requestTimeoutMs ?? SQUAD_REQUEST_TIMEOUT_MS
    this.keepaliveIntervalMs = options.keepaliveIntervalMs ?? SQUAD_KEEPALIVE_INTERVAL_MS
    this.staleSocketTimeoutMs = options.staleSocketTimeoutMs ?? SQUAD_STALE_SOCKET_TIMEOUT_MS
    this.createSocket = options.createSocket ?? ((url, opts) => new WebSocket(url, opts))
  }

  get isOpen(): boolean {
    return this.socket !== null && this.socket.readyState === WebSocket.OPEN
  }

  async connect(): Promise<void> {
    if (this.isOpen) return
    this.close()
    this.closed = false
    const seq = ++this.connectSeq

    const authorization = await this.options.authorize()
    if (this.closed || seq !== this.connectSeq) {
      throw new SquadProtocolError('DISCONNECTED', 'Channel closed')
    }
    if (!authorization || !/^Bearer [^\r\n]+$/.test(authorization)) {
      throw new SquadProtocolError('AUTH_REQUIRED', 'Missing or invalid authorization token')
    }

    const socket = this.createSocket(this.wsUrl, {
      headers: {
        Authorization: authorization,
        'X-CS-Session-Source': sessionSource
      },
      maxPayload: SQUAD_MAX_PAYLOAD_BYTES,
      perMessageDeflate: false
    })
    this.socket = socket
    this.pingSupported = true

    await new Promise<void>((resolve, reject) => {
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        this.stopConnectionTimers()
        try {
          socket.terminate()
        } catch {
          // Ignore socket terminate errors on timeout.
        }
        if (this.socket === socket) this.socket = null
        reject(new SquadProtocolError('CONNECTION_FAILED', 'Squad WebSocket connection timed out'))
      }, this.requestTimeoutMs)
      timer.unref?.()

      const clearTimer = () => clearTimeout(timer)

      socket.once('open', () => {
        clearTimer()
        if (settled) return
        settled = true
        if (this.socket === socket && !this.closed) {
          this.lastInboundAtMs = Date.now()
          this.startConnectionTimers(socket)
        }
        resolve()
      })

      socket.on('message', (raw: RawData, isBinary: boolean) => {
        if (this.socket !== socket) return
        if (isBinary) return
        this.handleMessage(raw)
      })

      socket.on('error', (error: Error) => {
        clearTimer()
        if (!settled) {
          settled = true
          if (this.socket === socket) {
            this.stopConnectionTimers()
            this.socket = null
          }
          reject(classifyConnectSocketError(error))
        }
      })

      socket.once('close', (code: number, reasonBuf: Buffer) => {
        clearTimer()
        const reason = typeof reasonBuf === 'string' ? reasonBuf : reasonBuf?.toString('utf8') ?? ''
        if (!settled) {
          settled = true
          if (this.socket === socket) {
            this.stopConnectionTimers()
            this.socket = null
          }
          reject(
            new SquadProtocolError(
              code === 1008 ? 'AUTH_REQUIRED' : 'CONNECTION_FAILED',
              `Squad WebSocket closed before open (${code})`
            )
          )
          return
        }
        if (this.socket === socket) {
          this.stopConnectionTimers()
          this.socket = null
          this.rejectAllPending(
            code === 1008
              ? new SquadProtocolError('AUTH_EXPIRED', `Squad authorization rejected (${code})`)
              : new SquadProtocolError('DISCONNECTED', `Connection closed (${code})`)
          )
          this.options.onClose?.({ code, reason })
        }
      })
    })
  }

  async create(req: SquadCreateRequest): Promise<SquadJoinedState> {
    const response = await this.sendRequest<SquadJoinedState>('squad.joined', {
      type: 'squad.create',
      protocolVersion: SQUAD_PROTOCOL_VERSION,
      routeId: req.routeId,
      routeRevision: req.routeRevision,
      contentHash: req.contentHash,
      trainerReady: Boolean(req.trainerReady),
      rideKind: req.rideKind ?? 'segment_sim',
      ...(req.sceneAtmosphereId ? { sceneAtmosphereId: req.sceneAtmosphereId } : {})
    })
    return response
  }

  async inspect(roomCode: string): Promise<SquadInspectResult> {
    return this.sendRequest<SquadInspectResult>('squad.inspected', {
      type: 'squad.inspect',
      protocolVersion: SQUAD_PROTOCOL_VERSION,
      roomCode
    })
  }

  async join(req: SquadJoinRequest): Promise<SquadJoinedState> {
    return this.sendRequest<SquadJoinedState>('squad.joined', {
      type: 'squad.join',
      protocolVersion: SQUAD_PROTOCOL_VERSION,
      roomCode: req.roomCode,
      contentHash: req.contentHash,
      trainerReady: Boolean(req.trainerReady),
      rideKind: req.rideKind ?? 'segment_sim'
    })
  }

  async setReady(req: SquadSetReadyRequest): Promise<void> {
    await this.sendRequest('squad.ack', {
      type: 'squad.set_ready',
      ready: req.ready,
      trainerReady: req.trainerReady,
      rideKind: req.rideKind
    })
  }

  async setAtmosphere(req: SquadSetAtmosphereRequest): Promise<void> {
    await this.sendRequest('squad.ack', {
      type: 'squad.set_atmosphere',
      sceneAtmosphereId: req.sceneAtmosphereId
    })
  }

  async upsertPacer(req: SquadPacerUpsertRequest): Promise<void> {
    const frame: Record<string, unknown> = {
      type: 'squad.pacer_upsert',
      targetWkg: req.targetWkg
    }
    if (req.id !== undefined) frame.id = req.id
    if (req.slot !== undefined) frame.slot = req.slot
    await this.sendRequest('squad.ack', frame)
  }

  async kick(req: SquadKickRequest): Promise<void> {
    await this.sendRequest('squad.ack', {
      type: 'squad.kick',
      targetKind: req.targetKind,
      targetId: req.targetId
    })
  }

  async startRide(): Promise<void> {
    await this.sendRequest('squad.ack', {
      type: 'squad.start_ride'
    })
  }

  async hostSceneReady(): Promise<void> {
    await this.sendRequest('squad.ack', {
      type: 'squad.host_scene_ready'
    })
  }

  async updateAuth(authorization: string): Promise<void> {
    await this.sendRequest('auth.updated', {
      type: 'auth.update',
      authorization
    })
  }

  sendState(state: SquadStatePayload): boolean {
    const socket = this.socket
    if (!socket || socket.readyState !== WebSocket.OPEN) return false
    if (socket.bufferedAmount > SQUAD_MAX_BUFFERED_BYTES) return false
    try {
      socket.send(JSON.stringify({ type: 'squad.state', ...state }))
      return true
    } catch {
      return false
    }
  }

  sendLeaveBestEffort(options?: { finalSegmentSec?: number | null; cleanEffort?: boolean }): void {
    const socket = this.socket
    if (socket && socket.readyState === WebSocket.OPEN) {
      try {
        const frame: Record<string, unknown> = { type: 'squad.leave' }
        if (options?.finalSegmentSec !== undefined && options.finalSegmentSec !== null && Number.isFinite(options.finalSegmentSec)) {
          frame.finalSegmentSec = options.finalSegmentSec
        }
        if (options?.cleanEffort !== undefined) {
          frame.cleanEffort = Boolean(options.cleanEffort)
        }
        socket.send(JSON.stringify(frame))
      } catch {
        // Fire-and-forget: never throw on leave.
      }
    }
    this.close()
  }

  close(): void {
    this.closed = true
    this.connectSeq += 1
    this.stopConnectionTimers()
    const socket = this.socket
    this.socket = null
    this.rejectAllPending(new SquadProtocolError('DISCONNECTED', 'Channel closed'))
    if (socket) {
      try {
        socket.close(1000, 'client_close')
      } catch {
        try {
          socket.terminate()
        } catch {
          // Ignore teardown errors.
        }
      }
    }
  }

  private startConnectionTimers(socket: SquadSocketLike): void {
    this.stopConnectionTimers()
    if (this.keepaliveIntervalMs > 0) {
      this.keepaliveTimer = setInterval(() => {
        this.sendPing(socket)
      }, this.keepaliveIntervalMs)
      this.keepaliveTimer.unref?.()
    }
    this.scheduleWatchdog(socket)
  }

  private clearWatchdogTimer(): void {
    if (this.watchdogTimer) {
      clearTimeout(this.watchdogTimer)
      this.watchdogTimer = null
    }
  }

  private stopConnectionTimers(): void {
    if (this.keepaliveTimer) {
      clearInterval(this.keepaliveTimer)
      this.keepaliveTimer = null
    }
    this.clearWatchdogTimer()
  }

  private sendPing(socket: SquadSocketLike): void {
    if (!this.pingSupported || this.closed || this.socket !== socket || socket.readyState !== WebSocket.OPEN) {
      return
    }
    if (socket.bufferedAmount > SQUAD_MAX_BUFFERED_BYTES) return
    try {
      socket.send(JSON.stringify({ type: 'squad.ping', tsMs: Date.now() }))
    } catch {
      // Ignore transient send errors; dead-link watchdog or socket close will trigger reconnect.
    }
  }

  private scheduleWatchdog(socket: SquadSocketLike): void {
    this.clearWatchdogTimer()
    if (this.staleSocketTimeoutMs <= 0 || this.closed || this.socket !== socket) return
    const elapsed = Math.max(0, Date.now() - this.lastInboundAtMs)
    const remaining = this.staleSocketTimeoutMs - elapsed
    if (remaining <= 0) {
      this.terminateStaleSocket(socket)
      return
    }
    this.watchdogTimer = setTimeout(() => {
      this.watchdogTimer = null
      if (this.closed || this.socket !== socket) return
      const sinceLast = Date.now() - this.lastInboundAtMs
      if (sinceLast >= this.staleSocketTimeoutMs) {
        this.terminateStaleSocket(socket)
      } else {
        this.scheduleWatchdog(socket)
      }
    }, remaining)
    this.watchdogTimer.unref?.()
  }

  private terminateStaleSocket(socket: SquadSocketLike): void {
    if (this.socket !== socket) return
    this.stopConnectionTimers()
    this.socket = null
    try {
      socket.terminate()
    } catch {
      // Ignore socket terminate errors on stale link teardown.
    }
    this.rejectAllPending(new SquadProtocolError('DISCONNECTED', 'Connection timed out (stale socket)'))
    this.options.onClose?.({ code: 1006, reason: 'stale_socket_timeout' })
  }

  private sendRequest<T>(expectedType: string, body: Record<string, unknown>): Promise<T> {
    const socket = this.socket
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(new SquadProtocolError('DISCONNECTED', 'Squad WebSocket is not connected'))
    }
    const reqId = randomUUID()
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(reqId)
        reject(new SquadProtocolError('REQUEST_TIMEOUT', `Squad request timed out (${String(body.type)})`))
      }, this.requestTimeoutMs)
      timer.unref?.()

      this.pending.set(reqId, {
        expectedType,
        resolve: value => resolve(value as T),
        reject,
        timer
      })

      try {
        socket.send(JSON.stringify({ ...body, reqId }))
      } catch {
        clearTimeout(timer)
        this.pending.delete(reqId)
        reject(new SquadProtocolError('DISCONNECTED', 'Failed to send squad request'))
      }
    })
  }

  private rejectAllPending(error: SquadProtocolError): void {
    for (const [reqId, entry] of this.pending.entries()) {
      clearTimeout(entry.timer)
      this.pending.delete(reqId)
      entry.reject(error)
    }
  }

  private handleMessage(raw: RawData): void {
    let parsed: Record<string, unknown>
    try {
      const text = typeof raw === 'string' ? raw : raw.toString('utf8')
      const value: unknown = JSON.parse(text)
      if (!value || typeof value !== 'object' || Array.isArray(value)) return
      parsed = value as Record<string, unknown>
    } catch {
      return
    }

    const type = typeof parsed.type === 'string' ? parsed.type : ''
    const reqId = typeof parsed.reqId === 'string' ? parsed.reqId : null
    if (type.length > 0) {
      this.lastInboundAtMs = Date.now()
    }

    if (type === 'squad.pong') {
      return
    }

    if (type === 'squad.error') {
      const code = toSquadErrorCode(parsed.code)
      const message = typeof parsed.message === 'string' ? parsed.message : code
      if (!reqId && code === 'INVALID_FRAME' && this.pending.size === 0 && /squad\.ping/i.test(message)) {
        // Older server without squad.ping support: stop sending app-level pings quietly.
        this.pingSupported = false
        return
      }
      const retryAfterSec =
        typeof parsed.retryAfterSec === 'number' && Number.isFinite(parsed.retryAfterSec)
          ? parsed.retryAfterSec
          : null
      const err = new SquadProtocolError(code, message, retryAfterSec)
      if (reqId && this.pending.has(reqId)) {
        const entry = this.pending.get(reqId)!
        clearTimeout(entry.timer)
        this.pending.delete(reqId)
        entry.reject(err)
      } else if (!reqId && this.pending.size === 1) {
        // Un-correlated server error frame while a single request is in flight (e.g. strict
        // schema rejection before reqId extraction): fail fast with the server's error code.
        this.rejectAllPending(err)
      } else if (
        !reqId &&
        this.pending.size > 0 &&
        (code === 'AUTH_REQUIRED' ||
          code === 'AUTH_EXPIRED' ||
          code === 'PROTOCOL_UNSUPPORTED' ||
          code === 'PROTOCOL_MISMATCH')
      ) {
        this.rejectAllPending(err)
        this.options.onError?.(err)
      } else {
        this.options.onError?.(err)
      }
      return
    }

    if (type === 'squad.notice') {
      const code = parsed.code
      if (code === 'SERVER_RESTARTING' || code === 'AUTH_EXPIRING') {
        const reconnectAfterMs =
          typeof parsed.reconnectAfterMs === 'number' && Number.isFinite(parsed.reconnectAfterMs)
            ? parsed.reconnectAfterMs
            : undefined
        this.options.onNotice?.({ code, reconnectAfterMs })
      }
      return
    }

    if (type === 'squad.tick') {
      if (
        typeof parsed.roomCode === 'string' &&
        typeof parsed.serverTsMs === 'number' &&
        Number.isFinite(parsed.serverTsMs) &&
        Array.isArray(parsed.members)
      ) {
        this.options.onTick?.({
          roomCode: parsed.roomCode,
          serverTsMs: parsed.serverTsMs,
          roomPhase: isSquadRoomPhase(parsed.roomPhase) ? parsed.roomPhase : 'riding',
          hostUserId: typeof parsed.hostUserId === 'string' ? parsed.hostUserId : '',
          goAtServerMs:
            typeof parsed.goAtServerMs === 'number' && Number.isFinite(parsed.goAtServerMs)
              ? parsed.goAtServerMs
              : null,
          ...(typeof parsed.sceneAtmosphereId === 'string' && parsed.sceneAtmosphereId.length > 0
            ? { sceneAtmosphereId: parsed.sceneAtmosphereId }
            : parsed.sceneAtmosphereId === null
              ? { sceneAtmosphereId: null }
              : {}),
          pacers: normalizePacers(parsed.pacers),
          members: parsed.members as SquadMemberWire[]
        })
      }
      return
    }

    if (type === 'squad.ride_started') {
      if (
        typeof parsed.roomCode === 'string' &&
        typeof parsed.serverTsMs === 'number' &&
        Number.isFinite(parsed.serverTsMs)
      ) {
        const launchSeq =
          typeof parsed.launchSeq === 'number' && Number.isFinite(parsed.launchSeq)
            ? parsed.launchSeq
            : undefined
        this.options.onRideStarted?.({
          roomCode: parsed.roomCode,
          serverTsMs: parsed.serverTsMs,
          ...(launchSeq !== undefined ? { launchSeq } : {})
        })
      }
      return
    }

    if (type === 'squad.countdown') {
      if (
        typeof parsed.roomCode === 'string' &&
        typeof parsed.goAtServerMs === 'number' &&
        Number.isFinite(parsed.goAtServerMs) &&
        typeof parsed.serverTsMs === 'number' &&
        Number.isFinite(parsed.serverTsMs)
      ) {
        const durationSec =
          typeof parsed.durationSec === 'number' && Number.isFinite(parsed.durationSec) && parsed.durationSec > 0
            ? parsed.durationSec
            : SQUAD_START_COUNTDOWN_SECONDS
        this.options.onCountdown?.({
          roomCode: parsed.roomCode,
          goAtServerMs: parsed.goAtServerMs,
          durationSec,
          serverTsMs: parsed.serverTsMs
        })
      }
      return
    }

    if (type === 'squad.kicked') {
      if (typeof parsed.roomCode === 'string') {
        const reason = typeof parsed.reason === 'string' && parsed.reason.length > 0 ? parsed.reason : 'KICKED_BY_HOST'
        this.options.onKicked?.({
          roomCode: parsed.roomCode,
          reason
        })
      }
      return
    }

    if (reqId && this.pending.has(reqId)) {
      const entry = this.pending.get(reqId)!
      if (type !== entry.expectedType) {
        clearTimeout(entry.timer)
        this.pending.delete(reqId)
        entry.reject(new SquadProtocolError('INVALID_FRAME', `Unexpected response type: ${type}`))
        return
      }
      clearTimeout(entry.timer)
      this.pending.delete(reqId)
      entry.resolve(parsed)
    }
  }
}
