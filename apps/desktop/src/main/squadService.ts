import type { IdentityState, RuntimeSnapshot } from '../shared/contracts'
import type { CatalogSegment } from '../shared/segmentContracts'
import {
  ALPINE_LAKESIDE_ROUTE_IDENTITY,
  createIdleSquadViewSnapshot,
  deserializeSquadIpcError,
  isSquadErrorCode,
  isSquadKickTargetKind,
  isSquadRideKind,
  isSquadRoomPhase,
  MAX_ROOM_MEMBERS,
  serializeSquadIpcError,
  SQUAD_ATMOSPHERE_ID_PATTERN,
  SQUAD_HASH_PATTERN,
  SQUAD_PACER_MAX_WKG,
  SQUAD_PACER_MIN_WKG,
  SQUAD_ROOM_CODE_PATTERN,
  SQUAD_ROUTE_ID_PATTERN,
  SQUAD_TARGET_ID_PATTERN,
  type SquadActivityState,
  type SquadCountdownPayload,
  type SquadCreateRequest,
  type SquadErrorCode,
  type SquadInspectResult,
  type SquadJoinedState,
  type SquadJoinRequest,
  type SquadKickedPayload,
  type SquadKickRequest,
  type SquadPacerUpsertRequest,
  type SquadPhase,
  type SquadRideKind,
  type SquadRideStartedPayload,
  type SquadRoomPhase,
  type SquadSetAtmosphereRequest,
  type SquadSetReadyRequest,
  type SquadStatePayload,
  type SquadTickPayload,
  type SquadViewSnapshot
} from '../shared/squadContracts'
import { projectWorkoutSceneryDistance } from '../shared/workoutSceneryProjection'
import {
  SquadChannel,
  SquadProtocolError,
  type SquadChannelLike,
  type SquadChannelOptions,
  type SquadNotice
} from './squadChannel'

export const SQUAD_BROADCAST_INTERVAL_MS = 250
export const SQUAD_AUTH_RENEW_INTERVAL_MS = 30 * 60 * 1000
export const SQUAD_RECONNECT_BACKOFF_MS = [300, 800, 2000, 5000] as const
export const SQUAD_RESTART_RECONNECT_MS = 1500

function sanitizeCloseReason(reason: string): string {
  const cleaned = reason
    .replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/[\r\n]+/g, ' ')
    .trim()
  return cleaned.length > 120 ? cleaned.slice(0, 120) : cleaned
}

const NON_RETRYABLE_RECONNECT_CODES = new Set<SquadErrorCode>([
  'AUTH_REQUIRED',
  'AUTH_EXPIRED',
  'PROTOCOL_UNSUPPORTED',
  'PROTOCOL_MISMATCH',
  'ROOM_NOT_FOUND',
  'ROOM_FULL',
  'ROUTE_MISMATCH'
])

/**
 * Electron's `ipcMain.handle` strips custom properties (`.code`, `.retryAfterSec`) on
 * rejected Errors when crossing the IPC boundary. Encode the structured error payload into
 * `Error.message` so the renderer reliably recovers the exact `SquadErrorCode` and cooldown.
 */
export function toSquadIpcError(
  error: unknown
): Error & { code: SquadErrorCode; retryAfterSec: number | null } {
  if (error instanceof Error) {
    const already = deserializeSquadIpcError(error.message)
    if (already) {
      return Object.assign(error, {
        code: already.code,
        retryAfterSec: already.retryAfterSec
      })
    }
  }

  let code: SquadErrorCode
  let message: string
  let retryAfterSec: number | null = null

  if (error instanceof SquadProtocolError) {
    code = error.code
    message = error.message || error.code
    retryAfterSec = error.retryAfterSec
  } else if (error && typeof error === 'object') {
    const rec = error as { code?: unknown; message?: unknown; retryAfterSec?: unknown }
    const rawMsg = typeof rec.message === 'string' && rec.message.length > 0 ? rec.message : String(error)
    if (isSquadErrorCode(rec.code)) {
      code = rec.code
    } else if (/^(?:INVALID_SQUAD_|invalid_ipc_payload:)/.test(rawMsg)) {
      code = 'INVALID_FRAME'
    } else if (/IDENTITY_UNAVAILABLE|AUTH_REQUIRED|AUTH_EXPIRED/i.test(rawMsg)) {
      code = 'AUTH_REQUIRED'
    } else if (/timeout|timed out/i.test(rawMsg)) {
      code = 'REQUEST_TIMEOUT'
    } else {
      code = 'CONNECTION_FAILED'
    }
    message = rawMsg
    if (typeof rec.retryAfterSec === 'number' && Number.isFinite(rec.retryAfterSec) && rec.retryAfterSec > 0) {
      retryAfterSec = Math.ceil(rec.retryAfterSec)
    }
  } else {
    code = 'CONNECTION_FAILED'
    message = typeof error === 'string' && error.length > 0 ? error : 'Squad request failed'
  }

  const wrapped = new Error(
    serializeSquadIpcError({ code, message, retryAfterSec })
  ) as Error & { code: SquadErrorCode; retryAfterSec: number | null }
  wrapped.name = 'SquadProtocolError'
  wrapped.code = code
  wrapped.retryAfterSec = retryAfterSec
  return wrapped
}

export type SquadIdentityPort = {
  snapshot(): IdentityState
  withAuthorization<T>(
    operation: (authorization: string, identity: Pick<IdentityState, 'user' | 'epoch' | 'status'>) => Promise<T>
  ): Promise<T>
  subscribe(listener: (state: IdentityState) => void): () => void
}

export type SquadLogger = {
  info?(event: string, data?: Record<string, unknown>): void
  warn?(event: string, data?: Record<string, unknown>): void
}

export type SquadServiceOptions = {
  /** Strictly read-only runtime snapshot getter. Never receives control handles. */
  readLatestSnapshot: () => RuntimeSnapshot | null
  getRiderWeightKg: () => number
  resolveRoute: (routeId: string) => CatalogSegment | null
  findPairedSegment: (segment: CatalogSegment) => CatalogSegment | null
  publish: (channel: string, payload: unknown) => void
  logger?: SquadLogger
  createChannel?: (options: SquadChannelOptions) => SquadChannelLike
  broadcastIntervalMs?: number
  authRenewIntervalMs?: number
  reconnectBackoffMs?: readonly number[]
}

function clampFinite(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, value))
}

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals
  return Math.round(value * factor) / factor
}

function mapActivityState(state: unknown): SquadActivityState {
  if (state === 'running') return 'running'
  if (state === 'paused') return 'paused'
  return 'waiting'
}

export function extractSquadStateFromSnapshot(params: {
  snapshot: RuntimeSnapshot | null
  seq: number
  roomRouteId: string
  riderWeightKg: number
  resolveRoute: (routeId: string) => CatalogSegment | null
  findPairedSegment: (segment: CatalogSegment) => CatalogSegment | null
  defaultRideKind?: SquadRideKind
}): SquadStatePayload {
  const { snapshot, seq, roomRouteId, riderWeightKg, resolveRoute, findPairedSegment, defaultRideKind } = params
  const activity = snapshot?.activity ?? null
  const hasLiveActivity = Boolean(activity && activity.state !== 'ended')
  const seg = hasLiveActivity ? (snapshot?.segment_session ?? null) : null
  const vk = hasLiveActivity ? snapshot?.virtual_kinematics : undefined
  const activityState = hasLiveActivity ? mapActivityState(activity?.state) : 'waiting'
  const isRunning = activityState === 'running'
  const rideKind: SquadRideKind = seg ? 'segment_sim' : !hasLiveActivity ? (defaultRideKind ?? 'workout') : 'workout'

  let activeSegmentId = roomRouteId
  let rawSMeters = 0

  if (!hasLiveActivity) {
    activeSegmentId = roomRouteId
    rawSMeters = 0
  } else if (seg) {
    activeSegmentId = typeof seg.segment_id === 'string' && seg.segment_id ? seg.segment_id : roomRouteId
    rawSMeters = clampFinite(seg.route_s_meters, -500, 200_000, 0)
  } else if (roomRouteId === ALPINE_LAKESIDE_ROUTE_IDENTITY.routeId) {
    activeSegmentId = ALPINE_LAKESIDE_ROUTE_IDENTITY.routeId
    rawSMeters = clampFinite(vk?.route_s_meters, -500, 200_000, 0)
  } else {
    const primary = resolveRoute(roomRouteId)
    if (primary) {
      const paired = findPairedSegment(primary)
      const projected = projectWorkoutSceneryDistance(primary, paired, clampFinite(vk?.distance_meters, 0, 10_000_000, 0))
      activeSegmentId = projected.activeSegmentId
      rawSMeters = clampFinite(projected.sMeters, -500, 200_000, 0)
    } else {
      rawSMeters = clampFinite(vk?.route_s_meters, -500, 200_000, 0)
    }
  }

  const speedMps = isRunning ? roundTo(clampFinite(vk?.speed_mps, 0, 35, 0), 2) : 0

  const powerMetric = snapshot?.telemetry?.power
  const powerWatts =
    powerMetric?.current === true && typeof powerMetric.value === 'number' && Number.isFinite(powerMetric.value) && powerMetric.value >= 0
      ? Math.round(clampFinite(powerMetric.value, 0, 2500, 0))
      : 0

  const effectiveWeightKg =
    Number.isFinite(riderWeightKg) && riderWeightKg >= 30 && riderWeightKg <= 200 ? riderWeightKg : 70
  const wkg = roundTo(clampFinite(powerWatts / effectiveWeightKg, 0, 35, 0), 2)

  const cadenceMetric = snapshot?.telemetry?.cadence
  const cadenceRpm =
    cadenceMetric?.current === true && typeof cadenceMetric.value === 'number' && Number.isFinite(cadenceMetric.value) && cadenceMetric.value >= 0
      ? Math.round(clampFinite(cadenceMetric.value, 0, 250, 0))
      : 0

  const isCoasting = vk?.motion_state === 'coasting' || cadenceRpm < 2

  const phase: SquadPhase = seg ? seg.phase : (!hasLiveActivity && rideKind === 'segment_sim' ? 'lead_in' : 'workout')

  const rawElapsed = !hasLiveActivity
    ? 0
    : seg
      ? seg.segment_timer_seconds
      : (activity as { elapsed_seconds?: unknown } | null)?.elapsed_seconds
  const segmentElapsedSec = roundTo(clampFinite(rawElapsed, 0, 86_400, 0), 1)

  let completed = false
  let finalSegmentSec: number | null = null
  let cleanEffort = false

  if (seg) {
    const firstCompleted = Array.isArray(seg.completed_efforts) && seg.completed_efforts.length > 0
      ? seg.completed_efforts[0]
      : null
    completed = Boolean(seg.locked_finish || firstCompleted)
    const rawFinal = firstCompleted?.locked_finish?.timer_seconds ?? seg.locked_finish?.timer_seconds ?? null
    if (typeof rawFinal === 'number' && Number.isFinite(rawFinal) && rawFinal >= 1) {
      finalSegmentSec = roundTo(Math.min(86_400, rawFinal), 1)
    }
    cleanEffort = Boolean(
      firstCompleted?.locked_finish?.clean_effort ??
      seg.locked_finish?.clean_effort ??
      seg.clean_effort
    )
  }

  return {
    seq,
    rideKind,
    activeSegmentId,
    sMeters: roundTo(rawSMeters, 2),
    speedMps,
    powerWatts,
    wkg,
    cadenceRpm,
    isCoasting,
    phase,
    activityState,
    segmentElapsedSec,
    completed,
    finalSegmentSec,
    cleanEffort
  }
}

function createIdleSnapshot(): SquadViewSnapshot {
  return createIdleSquadViewSnapshot()
}

export class SquadService {
  private identity: SquadIdentityPort | null = null
  private unsubscribeIdentity: (() => void) | null = null
  private lastReadyUserId: string | null = null
  private lastReadyNickname: string | null = null
  private squadOrigin: string | null = null
  private allowLoopback = false

  private channel: SquadChannelLike | null = null
  private state: SquadViewSnapshot = createIdleSnapshot()
  private activeRoom: {
    roomCode: string
    routeId: string
    routeRevision: number
    contentHash: string
    trainerReady: boolean
    rideKind: SquadRideKind
  } | null = null
  private seq = 0
  private clockOffsetMs = 0
  private hasClockSample = false

  private broadcastTimer: ReturnType<typeof setInterval> | null = null
  private authRenewTimer: ReturnType<typeof setInterval> | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private reconnectAttempt = 0
  private reconnectStartedAtMs: number | null = null
  private pendingRestartDelayMs: number | null = null
  private generation = 0

  private readonly broadcastIntervalMs: number
  private readonly authRenewIntervalMs: number
  private readonly reconnectBackoffMs: readonly number[]

  constructor(private readonly options: SquadServiceOptions) {
    this.broadcastIntervalMs = options.broadcastIntervalMs ?? SQUAD_BROADCAST_INTERVAL_MS
    this.authRenewIntervalMs = options.authRenewIntervalMs ?? SQUAD_AUTH_RENEW_INTERVAL_MS
    this.reconnectBackoffMs = options.reconnectBackoffMs ?? SQUAD_RECONNECT_BACKOFF_MS
  }

  connect(identity: SquadIdentityPort, squadOrigin: string, allowLoopback = false): void {
    this.unsubscribeIdentity?.()
    this.identity = identity
    this.squadOrigin = squadOrigin
    this.allowLoopback = allowLoopback
    const initial = identity.snapshot()
    this.lastReadyUserId = initial.status === 'ready' && initial.user ? initial.user.id : null
    this.lastReadyNickname = initial.status === 'ready' && initial.user ? initial.user.nickname : null
    this.unsubscribeIdentity = identity.subscribe((identityState) => {
      if (identityState.status === 'signed-out') {
        this.lastReadyUserId = null
        this.lastReadyNickname = null
        this.disconnectOnLogout()
        return
      }
      if (identityState.status === 'ready' && identityState.user) {
        const sameUser = this.lastReadyUserId === identityState.user.id
        const nicknameChanged = sameUser && this.lastReadyNickname !== identityState.user.nickname
        this.lastReadyUserId = identityState.user.id
        this.lastReadyNickname = identityState.user.nickname
        if (nicknameChanged && this.activeRoom && this.channel?.isOpen) {
          this.options.logger?.info?.('squad.nickname_changed_auth_renew')
          void this.renewAuthorization()
        }
      }
    })
  }

  getState(): SquadViewSnapshot {
    return {
      ...this.state,
      pacers: this.state.pacers.map(pacer => ({ ...pacer })),
      members: this.state.members.map(member => ({ ...member }))
    }
  }

  async createRoom(req: SquadCreateRequest): Promise<SquadViewSnapshot> {
    if (!SQUAD_ROUTE_ID_PATTERN.test(req.routeId) || !SQUAD_HASH_PATTERN.test(req.contentHash) ||
        !Number.isInteger(req.routeRevision) || req.routeRevision < 1) {
      throw new SquadProtocolError('INVALID_FRAME', 'Invalid squad room route identity')
    }
    const trainerReady = Boolean(req.trainerReady)
    const rideKind: SquadRideKind = isSquadRideKind(req.rideKind) ? req.rideKind : 'segment_sim'
    this.leaveBestEffort()
    const gen = ++this.generation
    this.updateState({
      ...createIdleSnapshot(),
      connectionState: 'connecting',
      routeId: req.routeId,
      routeRevision: req.routeRevision,
      contentHash: req.contentHash
    })

    try {
      const channel = this.ensureChannel()
      await channel.connect()
      if (gen !== this.generation) {
        channel.close()
        return this.getState()
      }
      const joined = await channel.create({
        routeId: req.routeId,
        routeRevision: req.routeRevision,
        contentHash: req.contentHash,
        trainerReady,
        rideKind,
        ...(req.sceneAtmosphereId ? { sceneAtmosphereId: req.sceneAtmosphereId } : {})
      })
      if (gen !== this.generation) {
        channel.close()
        return this.getState()
      }
      this.enterJoinedState(
        {
          ...joined,
          sceneAtmosphereId: joined.sceneAtmosphereId ?? req.sceneAtmosphereId ?? null
        },
        { trainerReady, rideKind }
      )
      return this.getState()
    } catch (error) {
      this.handleActionFailure(error, gen)
      throw error
    }
  }

  async inspectRoom(roomCode: string): Promise<SquadInspectResult> {
    const normalized = roomCode.replace(/\s+/g, '')
    if (!SQUAD_ROOM_CODE_PATTERN.test(normalized)) {
      throw new SquadProtocolError('INVALID_FRAME', 'Room code must be 6 digits')
    }
    const existingChannel = this.channel
    if (existingChannel?.isOpen) {
      return existingChannel.inspect(normalized)
    }

    // Use a temporary channel when inspecting before joining so we do not disturb active state.
    const tempChannel = this.buildChannel(false)
    try {
      await tempChannel.connect()
      return await tempChannel.inspect(normalized)
    } finally {
      tempChannel.close()
    }
  }

  async joinRoom(req: SquadJoinRequest): Promise<SquadViewSnapshot> {
    const normalized = req.roomCode.replace(/\s+/g, '')
    if (!SQUAD_ROOM_CODE_PATTERN.test(normalized) || !SQUAD_HASH_PATTERN.test(req.contentHash)) {
      throw new SquadProtocolError('INVALID_FRAME', 'Invalid room code or route hash')
    }
    const trainerReady = Boolean(req.trainerReady)
    const rideKind: SquadRideKind = isSquadRideKind(req.rideKind) ? req.rideKind : 'segment_sim'
    this.leaveBestEffort()
    const gen = ++this.generation
    this.updateState({
      ...createIdleSnapshot(),
      connectionState: 'connecting',
      roomCode: normalized,
      contentHash: req.contentHash
    })

    try {
      const channel = this.ensureChannel()
      await channel.connect()
      if (gen !== this.generation) {
        channel.close()
        return this.getState()
      }
      const joined = await channel.join({
        roomCode: normalized,
        contentHash: req.contentHash,
        trainerReady,
        rideKind
      })
      if (gen !== this.generation) {
        channel.close()
        return this.getState()
      }
      this.enterJoinedState(joined, { trainerReady, rideKind })
      return this.getState()
    } catch (error) {
      this.handleActionFailure(error, gen)
      throw error
    }
  }

  async setReady(req: SquadSetReadyRequest): Promise<SquadViewSnapshot> {
    const channel = this.requireActiveChannel()
    if (!isSquadRideKind(req.rideKind)) {
      throw new SquadProtocolError('INVALID_FRAME', 'Invalid squad rideKind')
    }
    if (req.ready && !req.trainerReady) {
      throw new SquadProtocolError('INVALID_FRAME', 'Trainer must be ready before marking ready')
    }
    if (this.activeRoom) {
      this.activeRoom.trainerReady = Boolean(req.trainerReady)
      this.activeRoom.rideKind = req.rideKind
    }
    await channel.setReady({
      ready: Boolean(req.ready),
      trainerReady: Boolean(req.trainerReady),
      rideKind: req.rideKind
    })
    return this.getState()
  }

  async setAtmosphere(req: SquadSetAtmosphereRequest): Promise<SquadViewSnapshot> {
    const channel = this.requireActiveChannel()
    if (
      req.sceneAtmosphereId !== null &&
      (typeof req.sceneAtmosphereId !== 'string' || !SQUAD_ATMOSPHERE_ID_PATTERN.test(req.sceneAtmosphereId))
    ) {
      throw new SquadProtocolError('INVALID_FRAME', 'Invalid sceneAtmosphereId')
    }
    this.updateState({
      ...this.state,
      sceneAtmosphereId: req.sceneAtmosphereId
    })
    if (channel.setAtmosphere) {
      try {
        await channel.setAtmosphere({ sceneAtmosphereId: req.sceneAtmosphereId })
      } catch (error) {
        // Backward compatibility: older servers without `squad.set_atmosphere` return INVALID_FRAME;
        // retain the host's local selection without breaking staging.
        if (!(error instanceof SquadProtocolError && error.code === 'INVALID_FRAME')) {
          throw error
        }
      }
    }
    return this.getState()
  }

  async upsertPacer(req: SquadPacerUpsertRequest): Promise<SquadViewSnapshot> {
    const channel = this.requireActiveChannel()
    if (typeof req.targetWkg !== 'number' || !Number.isFinite(req.targetWkg) ||
        req.targetWkg < SQUAD_PACER_MIN_WKG || req.targetWkg > SQUAD_PACER_MAX_WKG) {
      throw new SquadProtocolError('INVALID_FRAME', 'Pacer targetWkg out of range')
    }
    if (req.slot !== undefined && (!Number.isInteger(req.slot) || req.slot < 0 || req.slot >= MAX_ROOM_MEMBERS)) {
      throw new SquadProtocolError('INVALID_FRAME', 'Invalid pacer slot')
    }
    if (req.id !== undefined && (typeof req.id !== 'string' || !SQUAD_TARGET_ID_PATTERN.test(req.id))) {
      throw new SquadProtocolError('INVALID_FRAME', 'Invalid pacer id')
    }
    const normalized: SquadPacerUpsertRequest = {
      targetWkg: roundTo(req.targetWkg, 1),
      ...(req.id !== undefined ? { id: req.id } : {}),
      ...(req.slot !== undefined ? { slot: req.slot } : {})
    }
    await channel.upsertPacer(normalized)
    return this.getState()
  }

  async kick(req: SquadKickRequest): Promise<SquadViewSnapshot> {
    const channel = this.requireActiveChannel()
    if (!isSquadKickTargetKind(req.targetKind) || typeof req.targetId !== 'string' || !SQUAD_TARGET_ID_PATTERN.test(req.targetId)) {
      throw new SquadProtocolError('INVALID_FRAME', 'Invalid squad kick target')
    }
    await channel.kick({ targetKind: req.targetKind, targetId: req.targetId })
    return this.getState()
  }

  async startRide(): Promise<SquadViewSnapshot> {
    const channel = this.requireActiveChannel()
    await channel.startRide()
    return this.getState()
  }

  async hostSceneReady(): Promise<SquadViewSnapshot> {
    const channel = this.requireActiveChannel()
    await channel.hostSceneReady()
    return this.getState()
  }

  async leaveRoom(): Promise<SquadViewSnapshot> {
    this.leaveBestEffort()
    return this.getState()
  }

  /**
   * Synchronous fire-and-forget teardown (0 ms network wait).
   * Safe to invoke from `before-quit` and activity end without ever delaying Rust closeout.
   */
  leaveBestEffort(): void {
    this.generation += 1
    this.stopTimers()
    const channel = this.channel
    this.channel = null

    let finalSegmentSec: number | null | undefined
    let cleanEffort: boolean | undefined
    if (this.activeRoom) {
      try {
        const snapshot = this.options.readLatestSnapshot()
        const seg = snapshot?.segment_session
        if (seg) {
          const firstCompleted = Array.isArray(seg.completed_efforts) && seg.completed_efforts.length > 0
            ? seg.completed_efforts[0]
            : null
          const rawFinal = firstCompleted?.locked_finish?.timer_seconds ?? seg.locked_finish?.timer_seconds ?? null
          if (typeof rawFinal === 'number' && Number.isFinite(rawFinal) && rawFinal >= 1) {
            finalSegmentSec = roundTo(Math.min(86_400, rawFinal), 1)
          }
          cleanEffort = Boolean(
            firstCompleted?.locked_finish?.clean_effort ??
            seg.locked_finish?.clean_effort ??
            seg.clean_effort
          )
        }
      } catch {
        // Never allow snapshot read errors to break 0 ms leave.
      }
    }

    this.activeRoom = null
    this.reconnectAttempt = 0
    this.reconnectStartedAtMs = null
    this.pendingRestartDelayMs = null
    this.seq = 0
    this.clockOffsetMs = 0
    this.hasClockSample = false

    if (channel) {
      channel.sendLeaveBestEffort({ finalSegmentSec, cleanEffort })
    }

    if (
      this.state.connectionState !== 'idle' ||
      this.state.roomCode !== null ||
      this.state.roomPhase !== null ||
      this.state.goAtServerMs !== null ||
      this.state.routeId !== null ||
      this.state.errorCode !== null ||
      this.state.members.length > 0 ||
      this.state.pacers.length > 0
    ) {
      this.updateState(createIdleSnapshot())
    }
  }

  disconnect(): void {
    this.unsubscribeIdentity?.()
    this.unsubscribeIdentity = null
    this.lastReadyUserId = null
    this.lastReadyNickname = null
    this.leaveBestEffort()
  }

  private disconnectOnLogout(): void {
    if (!this.channel && !this.activeRoom && this.state.connectionState === 'idle') return
    this.options.logger?.info?.('squad.logout_cleanup')
    this.leaveBestEffort()
  }

  private ensureChannel(): SquadChannelLike {
    this.channel?.close()
    const channel = this.buildChannel(true)
    this.channel = channel
    return channel
  }

  private requireActiveChannel(): SquadChannelLike {
    const channel = this.channel
    if (!channel || !channel.isOpen || !this.activeRoom) {
      throw new SquadProtocolError('DISCONNECTED', 'Not connected to an active squad room')
    }
    return channel
  }

  private updateClockOffset(serverTsMs: number): void {
    if (typeof serverTsMs !== 'number' || !Number.isFinite(serverTsMs)) return
    const sample = serverTsMs - Date.now()
    if (!this.hasClockSample || Math.abs(sample - this.clockOffsetMs) > 2000) {
      this.clockOffsetMs = Math.round(sample)
      this.hasClockSample = true
      return
    }
    this.clockOffsetMs = Math.round(this.clockOffsetMs * 0.7 + sample * 0.3)
  }

  private buildChannel(attachEvents: boolean): SquadChannelLike {
    if (!this.identity || !this.squadOrigin) {
      throw new SquadProtocolError('SQUAD_UNAVAILABLE', 'Squad service is not connected to identity')
    }
    const identity = this.identity
    const gen = this.generation
    const channelOptions: SquadChannelOptions = {
      origin: this.squadOrigin,
      allowLoopback: this.allowLoopback,
      authorize: () => this.resolveAuthorization(identity),
      ...(attachEvents
        ? {
            onTick: (tick: SquadTickPayload) => {
              if (gen !== this.generation) return
              this.handleTick(tick)
            },
            onRideStarted: (event: SquadRideStartedPayload) => {
              if (gen !== this.generation) return
              this.handleRideStarted(event)
            },
            onCountdown: (event: SquadCountdownPayload) => {
              if (gen !== this.generation) return
              this.handleCountdown(event)
            },
            onKicked: (event: SquadKickedPayload) => {
              if (gen !== this.generation) return
              this.handleKicked(event)
            },
            onNotice: (notice: SquadNotice) => {
              if (gen !== this.generation) return
              this.handleNotice(notice)
            },
            onError: (error: SquadProtocolError) => {
              if (gen !== this.generation) return
              this.handleAsyncProtocolError(error)
            },
            onClose: (event: { code: number; reason: string }) => {
              if (gen !== this.generation) return
              this.handleUnexpectedClose(event)
            }
          }
        : {})
    }
    return this.options.createChannel ? this.options.createChannel(channelOptions) : new SquadChannel(channelOptions)
  }

  private async resolveAuthorization(identity: SquadIdentityPort): Promise<string> {
    const snap = identity.snapshot()
    if (snap.status !== 'ready' || !snap.user) {
      throw new SquadProtocolError('AUTH_REQUIRED', 'Sign in required to use squad mode')
    }
    try {
      return await identity.withAuthorization(async (authorization) => authorization)
    } catch {
      throw new SquadProtocolError('AUTH_REQUIRED', 'Unable to acquire authorization token')
    }
  }

  private enterJoinedState(
    joined: SquadJoinedState,
    localMeta: { trainerReady: boolean; rideKind: SquadRideKind }
  ): void {
    this.reconnectAttempt = 0
    this.reconnectStartedAtMs = null
    this.pendingRestartDelayMs = null
    this.updateClockOffset(joined.serverTsMs)
    const roomPhase: SquadRoomPhase = isSquadRoomPhase(joined.roomPhase) ? joined.roomPhase : 'staging'
    const hostUserId = typeof joined.hostUserId === 'string' && joined.hostUserId.length > 0
      ? joined.hostUserId
      : joined.selfUserId
    const goAtServerMs =
      typeof joined.goAtServerMs === 'number' && Number.isFinite(joined.goAtServerMs)
        ? joined.goAtServerMs
        : null
    const sceneAtmosphereId =
      typeof joined.sceneAtmosphereId === 'string' && joined.sceneAtmosphereId.length > 0
        ? joined.sceneAtmosphereId
        : null
    const pacers = Array.isArray(joined.pacers) ? joined.pacers.map(pacer => ({ ...pacer })) : []

    this.activeRoom = {
      roomCode: joined.roomCode,
      routeId: joined.routeId,
      routeRevision: joined.routeRevision,
      contentHash: joined.contentHash,
      trainerReady: localMeta.trainerReady,
      rideKind: localMeta.rideKind
    }
    this.updateState({
      connectionState: 'connected',
      roomCode: joined.roomCode,
      selfSlot: joined.selfSlot,
      selfUserId: joined.selfUserId,
      maxMembers: joined.maxMembers || MAX_ROOM_MEMBERS,
      routeId: joined.routeId,
      routeRevision: joined.routeRevision,
      contentHash: joined.contentHash,
      roomPhase,
      hostUserId,
      goAtServerMs,
      sceneAtmosphereId,
      pacers,
      members: joined.members.map(member => ({ ...member })),
      lastServerTsMs: joined.serverTsMs,
      clockOffsetMs: this.clockOffsetMs,
      errorCode: null,
      errorMessage: null,
      retryAfterSec: null
    })
    this.startAuthRenewTimer()
    this.syncBroadcastTimerForPhase(roomPhase)
  }

  private handleTick(tick: SquadTickPayload): void {
    if (!this.activeRoom || tick.roomCode !== this.activeRoom.roomCode) return
    this.updateClockOffset(tick.serverTsMs)
    const roomPhase: SquadRoomPhase = isSquadRoomPhase(tick.roomPhase)
      ? tick.roomPhase
      : (this.state.roomPhase ?? 'riding')
    const hostUserId = typeof tick.hostUserId === 'string' && tick.hostUserId.length > 0
      ? tick.hostUserId
      : this.state.hostUserId
    const goAtServerMs =
      typeof tick.goAtServerMs === 'number' && Number.isFinite(tick.goAtServerMs)
        ? tick.goAtServerMs
        : tick.goAtServerMs === null
          ? null
          : this.state.goAtServerMs
    const pacers = Array.isArray(tick.pacers) ? tick.pacers.map(pacer => ({ ...pacer })) : this.state.pacers
    const sceneAtmosphereId =
      tick.sceneAtmosphereId !== undefined ? tick.sceneAtmosphereId : (this.state.sceneAtmosphereId ?? null)

    this.state = {
      ...this.state,
      roomPhase,
      hostUserId,
      goAtServerMs,
      sceneAtmosphereId,
      pacers,
      members: tick.members.map(member => ({ ...member })),
      lastServerTsMs: tick.serverTsMs,
      clockOffsetMs: this.clockOffsetMs
    }
    this.syncBroadcastTimerForPhase(roomPhase)
    this.options.publish('squad:tick', {
      ...tick,
      roomPhase,
      hostUserId: hostUserId ?? '',
      goAtServerMs,
      sceneAtmosphereId,
      pacers: pacers.map(pacer => ({ ...pacer }))
    })
  }

  private handleRideStarted(event: SquadRideStartedPayload): void {
    if (!this.activeRoom || event.roomCode !== this.activeRoom.roomCode) return
    this.updateClockOffset(event.serverTsMs)
    this.syncBroadcastTimerForPhase('launching')
    this.updateState({
      ...this.state,
      roomPhase: 'launching',
      lastServerTsMs: event.serverTsMs,
      clockOffsetMs: this.clockOffsetMs
    })
    this.options.publish('squad:ride_started', { ...event })
  }

  private handleCountdown(event: SquadCountdownPayload): void {
    if (!this.activeRoom || event.roomCode !== this.activeRoom.roomCode) return
    this.updateClockOffset(event.serverTsMs)
    this.updateState({
      ...this.state,
      roomPhase: 'riding',
      goAtServerMs: event.goAtServerMs,
      lastServerTsMs: event.serverTsMs,
      clockOffsetMs: this.clockOffsetMs
    })
    this.syncBroadcastTimerForPhase('riding')
    this.options.publish('squad:countdown', { ...event })
  }

  private handleKicked(event: SquadKickedPayload): void {
    if (!this.activeRoom || event.roomCode !== this.activeRoom.roomCode) return
    this.generation += 1
    this.stopTimers()
    const channel = this.channel
    this.channel = null
    this.activeRoom = null
    this.reconnectAttempt = 0
    this.reconnectStartedAtMs = null
    this.pendingRestartDelayMs = null
    this.seq = 0
    this.clockOffsetMs = 0
    this.hasClockSample = false
    channel?.close()
    this.updateState(createIdleSnapshot())
    this.options.publish('squad:kicked', { ...event })
  }

  private handleNotice(notice: SquadNotice): void {
    if (notice.code === 'SERVER_RESTARTING') {
      this.pendingRestartDelayMs = notice.reconnectAfterMs ?? SQUAD_RESTART_RECONNECT_MS
      this.options.logger?.info?.('squad.server_restarting', { reconnectAfterMs: this.pendingRestartDelayMs })
    } else if (notice.code === 'AUTH_EXPIRING') {
      void this.renewAuthorization()
    }
  }

  private handleAsyncProtocolError(error: SquadProtocolError): void {
    this.options.logger?.warn?.('squad.protocol_error', { code: error.code })
    if (error.code === 'AUTH_EXPIRED') {
      this.stopTimers()
      this.channel?.close()
      this.channel = null
      this.activeRoom = null
      this.reconnectAttempt = 0
      this.reconnectStartedAtMs = null
      this.pendingRestartDelayMs = null
      this.seq = 0
      this.clockOffsetMs = 0
      this.hasClockSample = false
      this.updateState({
        ...createIdleSnapshot(),
        connectionState: 'error',
        errorCode: error.code,
        errorMessage: error.message,
        retryAfterSec: error.retryAfterSec
      })
    }
  }

  private handleActionFailure(error: unknown, gen: number): void {
    if (gen !== this.generation) return
    this.stopTimers()
    this.channel?.close()
    this.channel = null
    this.activeRoom = null
    this.reconnectAttempt = 0
    this.reconnectStartedAtMs = null
    this.pendingRestartDelayMs = null
    const proto = error instanceof SquadProtocolError
      ? error
      : new SquadProtocolError('CONNECTION_FAILED', error instanceof Error ? error.message : String(error))
    this.options.logger?.warn?.('squad.action_failed', {
      code: proto.code,
      message: proto.message
    })
    this.updateState({
      ...createIdleSnapshot(),
      connectionState: 'error',
      errorCode: proto.code,
      errorMessage: proto.message,
      retryAfterSec: proto.retryAfterSec
    })
  }

  private handleUnexpectedClose(event: { code: number; reason: string }): void {
    this.stopBroadcastAndAuthTimers()
    this.channel = null
    if (!this.activeRoom) return

    const roomPhase = this.state.roomPhase
    const sanitizedReason = sanitizeCloseReason(event.reason)

    if (event.code === 1008) {
      // Policy / auth violation: do not spin-reconnect.
      this.options.logger?.warn?.('squad.ws_closed', {
        code: event.code,
        reason: sanitizedReason,
        willReconnect: false,
        delayMs: null,
        roomPhase
      })
      this.activeRoom = null
      this.reconnectAttempt = 0
      this.reconnectStartedAtMs = null
      this.pendingRestartDelayMs = null
      this.seq = 0
      this.clockOffsetMs = 0
      this.hasClockSample = false
      this.updateState({
        ...createIdleSnapshot(),
        connectionState: 'error',
        errorCode: 'AUTH_EXPIRED',
        errorMessage: 'Squad authorization expired',
        retryAfterSec: null
      })
      return
    }

    const delayMs = event.code === 1012
      ? (this.pendingRestartDelayMs ?? SQUAD_RESTART_RECONNECT_MS)
      : this.nextBackoffDelayMs()
    this.pendingRestartDelayMs = null
    this.reconnectStartedAtMs ??= Date.now()

    this.options.logger?.warn?.('squad.ws_closed', {
      code: event.code,
      reason: sanitizedReason,
      willReconnect: true,
      delayMs,
      roomPhase
    })

    this.updateState({
      ...this.state,
      connectionState: 'reconnecting',
      errorCode: null,
      errorMessage: null,
      retryAfterSec: null
    })
    this.scheduleReconnect(delayMs)
  }

  private nextBackoffDelayMs(): number {
    const idx = Math.min(this.reconnectAttempt, this.reconnectBackoffMs.length - 1)
    this.reconnectAttempt += 1
    return this.reconnectBackoffMs[idx]
  }

  private scheduleReconnect(delayMs: number): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    const gen = this.generation
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      if (gen !== this.generation || !this.activeRoom) return
      void this.attemptReconnect(gen)
    }, delayMs)
    this.reconnectTimer.unref?.()
  }

  private async attemptReconnect(gen: number): Promise<void> {
    const room = this.activeRoom
    if (!room || gen !== this.generation) return

    try {
      const channel = this.ensureChannel()
      await channel.connect()
      if (gen !== this.generation) {
        channel.close()
        return
      }
      const joined = await channel.join({
        roomCode: room.roomCode,
        contentHash: room.contentHash,
        trainerReady: room.trainerReady,
        rideKind: room.rideKind
      })
      if (gen !== this.generation) {
        channel.close()
        return
      }
      const attempt = Math.max(1, this.reconnectAttempt)
      const elapsedMs = this.reconnectStartedAtMs !== null ? Math.max(0, Date.now() - this.reconnectStartedAtMs) : 0
      this.options.logger?.info?.('squad.reconnected', { attempt, elapsedMs })
      this.enterJoinedState(joined, { trainerReady: room.trainerReady, rideKind: room.rideKind })
    } catch (error) {
      if (gen !== this.generation || !this.activeRoom) return
      this.channel?.close()
      this.channel = null
      const code = error instanceof SquadProtocolError ? error.code : 'CONNECTION_FAILED'
      if (NON_RETRYABLE_RECONNECT_CODES.has(code)) {
        this.activeRoom = null
        this.reconnectAttempt = 0
        this.reconnectStartedAtMs = null
        this.pendingRestartDelayMs = null
        this.seq = 0
        this.clockOffsetMs = 0
        this.hasClockSample = false
        this.updateState({
          ...createIdleSnapshot(),
          connectionState: 'error',
          errorCode: code,
          errorMessage: error instanceof Error ? error.message : code,
          retryAfterSec: error instanceof SquadProtocolError ? error.retryAfterSec : null
        })
        return
      }
      const delayMs = this.nextBackoffDelayMs()
      this.scheduleReconnect(delayMs)
    }
  }

  private syncBroadcastTimerForPhase(phase: SquadRoomPhase | null): void {
    if (phase === 'riding') {
      if (!this.broadcastTimer) {
        this.startBroadcastTimer()
        this.broadcastOnce()
      }
      return
    }
    if (this.broadcastTimer) {
      clearInterval(this.broadcastTimer)
      this.broadcastTimer = null
    }
  }

  private startBroadcastTimer(): void {
    if (this.broadcastTimer) clearInterval(this.broadcastTimer)
    this.broadcastTimer = setInterval(() => {
      this.broadcastOnce()
    }, this.broadcastIntervalMs)
    this.broadcastTimer.unref?.()
  }

  private broadcastOnce(): void {
    const channel = this.channel
    const room = this.activeRoom
    if (!channel || !channel.isOpen || !room) return
    try {
      const snapshot = this.options.readLatestSnapshot()
      const weightKg = this.options.getRiderWeightKg()
      this.seq += 1
      const payload = extractSquadStateFromSnapshot({
        snapshot,
        seq: this.seq,
        roomRouteId: room.routeId,
        riderWeightKg: weightKg,
        resolveRoute: this.options.resolveRoute,
        findPairedSegment: this.options.findPairedSegment,
        defaultRideKind: room.rideKind
      })
      channel.sendState(payload)
    } catch {
      // Strictly isolated: never propagate telemetry/serialization errors.
    }
  }

  private startAuthRenewTimer(): void {
    if (this.authRenewTimer) clearInterval(this.authRenewTimer)
    this.authRenewTimer = setInterval(() => {
      void this.renewAuthorization()
    }, this.authRenewIntervalMs)
    this.authRenewTimer.unref?.()
  }

  private async renewAuthorization(): Promise<void> {
    const channel = this.channel
    const identity = this.identity
    const gen = this.generation
    if (!channel || !channel.isOpen || !identity || !this.activeRoom) return
    try {
      const authorization = await this.resolveAuthorization(identity)
      if (gen !== this.generation || !channel.isOpen) return
      await channel.updateAuth(authorization)
    } catch (error) {
      if (gen !== this.generation) return
      this.options.logger?.warn?.('squad.auth_renew_failed', {
        code: error instanceof SquadProtocolError ? error.code : 'AUTH_EXPIRED'
      })
      if (error instanceof SquadProtocolError && (error.code === 'AUTH_EXPIRED' || error.code === 'AUTH_REQUIRED')) {
        this.handleAsyncProtocolError(error)
      }
    }
  }

  private stopBroadcastAndAuthTimers(): void {
    if (this.broadcastTimer) {
      clearInterval(this.broadcastTimer)
      this.broadcastTimer = null
    }
    if (this.authRenewTimer) {
      clearInterval(this.authRenewTimer)
      this.authRenewTimer = null
    }
  }

  private stopTimers(): void {
    this.stopBroadcastAndAuthTimers()
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
  }

  private updateState(next: SquadViewSnapshot): void {
    this.state = next
    this.options.publish('squad:state', this.getState())
  }
}
