import type { SegmentPhase } from './segmentContracts'

export const SQUAD_PROTOCOL_VERSION = 1 as const
export const MAX_ROOM_MEMBERS = 6 as const
export const SQUAD_START_COUNTDOWN_SECONDS = 8 as const
export const SQUAD_START_COUNTDOWN_MS = SQUAD_START_COUNTDOWN_SECONDS * 1000

export const SQUAD_SLOT_COLORS = [
  '#18a8d3',
  '#08b97a',
  '#dcaf2b',
  '#e37430',
  '#9575cd',
  '#e05297'
] as const

export const SQUAD_SLOT_LATERAL_METERS = [
  -0.45,
  +0.45,
  -1.35,
  +1.35,
  -2.25,
  +2.25
] as const

export function resolveSquadLateralMeters(slot: number, roadHalfWidthMeters = 3.5): number {
  const raw = SQUAD_SLOT_LATERAL_METERS[slot] ?? -0.45
  const maxOuter = Math.max(0.8, roadHalfWidthMeters - 1.15)
  const scale = maxOuter < 2.25 ? maxOuter / 2.25 : 1.0
  return raw * scale
}

export type SquadRouteIdentity = {
  readonly routeId: string
  readonly routeRevision: number
  readonly contentHash: string
}

/**
 * Deterministic canonical identity for the built-in closed-loop `alpine-lakeside` route.
 * `contentHash` is the SHA-256 of the RFC 8785 JCS JSON of
 * `{ divisions: 4096, routeId: 'alpine-lakeside', routeRevision: 1, shape: ALPINE_LAKESIDE_SHAPE }`.
 */
export const ALPINE_LAKESIDE_ROUTE_IDENTITY: SquadRouteIdentity = {
  routeId: 'alpine-lakeside',
  routeRevision: 1,
  contentHash: 'sha256:c9e36f2da93c7cb096830cc19daef5479ef4b43c35daa0fd1502390db59ea7b4'
} as const

export const SQUAD_ROOM_CODE_PATTERN = /^[0-9]{6}$/
export const SQUAD_ROUTE_ID_PATTERN = /^[a-z0-9-]{1,256}$/
export const SQUAD_HASH_PATTERN = /^sha256:[a-f0-9]{64}$/
export const SQUAD_TARGET_ID_PATTERN = /^[A-Za-z0-9_.:-]{1,128}$/
export const SQUAD_ATMOSPHERE_ID_PATTERN = /^[a-z0-9_-]{1,64}$/
export const SQUAD_PACER_MIN_WKG = 1.5
export const SQUAD_PACER_MAX_WKG = 6.0

export type SquadRideKind = 'segment_sim' | 'workout'
export type SquadPhase = SegmentPhase | 'workout'
export type SquadActivityState = 'waiting' | 'running' | 'paused'
export type SquadRoomPhase = 'staging' | 'launching' | 'riding'
export type SquadKickTargetKind = 'member' | 'pacer'

export type SquadPacerWire = {
  id: string
  slot: number
  targetWkg: number
}

export type SquadStatePayload = {
  seq: number
  rideKind: SquadRideKind
  activeSegmentId: string
  sMeters: number
  speedMps: number
  powerWatts: number
  wkg: number
  cadenceRpm: number
  isCoasting: boolean
  phase: SquadPhase
  activityState: SquadActivityState
  segmentElapsedSec: number
  completed: boolean
  finalSegmentSec: number | null
  cleanEffort: boolean
}

export type SquadMemberWire = {
  userId: string
  displayName: string
  slot: number
  online: boolean
  stale: boolean
  ready: boolean
  trainerReady: boolean
  rideKind: SquadRideKind
  activeSegmentId: string
  sMeters: number
  speedMps: number
  powerWatts: number
  wkg: number
  cadenceRpm: number
  isCoasting: boolean
  phase: SquadPhase
  activityState: SquadActivityState
  segmentElapsedSec: number
  completed: boolean
  finalSegmentSec: number | null
  cleanEffort: boolean
  seq: number
  lastStateAtMs: number
}

export type SquadInspectResult = {
  roomCode: string
  routeId: string
  routeRevision: number
  contentHash: string
  memberCount: number
  maxMembers: number
  alreadyJoined: boolean
  roomPhase: SquadRoomPhase
  hostDisplayName: string
  pacerCount: number
  sceneAtmosphereId?: string | null
}

export type SquadJoinedState = {
  roomCode: string
  selfSlot: number
  selfUserId: string
  maxMembers: number
  routeId: string
  routeRevision: number
  contentHash: string
  serverTsMs: number
  roomPhase: SquadRoomPhase
  hostUserId: string
  goAtServerMs: number | null
  sceneAtmosphereId?: string | null
  pacers: SquadPacerWire[]
  members: SquadMemberWire[]
}

export type SquadTickPayload = {
  roomCode: string
  serverTsMs: number
  roomPhase: SquadRoomPhase
  hostUserId: string
  goAtServerMs: number | null
  sceneAtmosphereId?: string | null
  pacers: SquadPacerWire[]
  members: SquadMemberWire[]
}

export type SquadRideStartedPayload = {
  roomCode: string
  serverTsMs: number
  launchSeq?: number
}

export type SquadCountdownPayload = {
  roomCode: string
  goAtServerMs: number
  durationSec: number
  serverTsMs: number
}

export type SquadKickedPayload = {
  roomCode: string
  reason: 'KICKED_BY_HOST' | string
}

export type SquadConnectionState = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'error'

export const SQUAD_ERROR_CODES = [
  'AUTH_REQUIRED',
  'AUTH_EXPIRED',
  'PROTOCOL_UNSUPPORTED',
  'PROTOCOL_MISMATCH',
  'ROOM_NOT_FOUND',
  'ROOM_FULL',
  'ROUTE_MISMATCH',
  'RATE_LIMITED',
  'ROOM_LIMIT_REACHED',
  'INVALID_FRAME',
  'NOT_HOST',
  'NOT_ALL_READY',
  'PACER_NOT_ALLOWED',
  'CONNECTION_FAILED',
  'REQUEST_TIMEOUT',
  'DISCONNECTED',
  'SQUAD_UNAVAILABLE'
] as const

export type SquadErrorCode = (typeof SQUAD_ERROR_CODES)[number]

const SQUAD_ERROR_CODE_SET = new Set<string>(SQUAD_ERROR_CODES)

export function isSquadErrorCode(value: unknown): value is SquadErrorCode {
  return typeof value === 'string' && SQUAD_ERROR_CODE_SET.has(value)
}

export const SQUAD_IPC_ERROR_PREFIX = 'SQUAD_ERROR:'

export type SerializedSquadErrorPayload = {
  code: SquadErrorCode
  message: string
  retryAfterSec: number | null
}

export function serializeSquadIpcError(payload: SerializedSquadErrorPayload): string {
  const retryAfterSec =
    typeof payload.retryAfterSec === 'number' && Number.isFinite(payload.retryAfterSec) && payload.retryAfterSec > 0
      ? Math.ceil(payload.retryAfterSec)
      : null
  return `${SQUAD_IPC_ERROR_PREFIX}${JSON.stringify({
    code: payload.code,
    message: payload.message,
    retryAfterSec
  })}`
}

export function deserializeSquadIpcError(rawMessage: string): SerializedSquadErrorPayload | null {
  if (typeof rawMessage !== 'string') return null
  const idx = rawMessage.indexOf(SQUAD_IPC_ERROR_PREFIX)
  if (idx === -1) return null
  const rest = rawMessage.slice(idx + SQUAD_IPC_ERROR_PREFIX.length).trim()
  const candidates = [rest, rest.split(/\r?\n/, 1)[0]?.trim() ?? '']
  for (const candidate of candidates) {
    if (!candidate) continue
    try {
      const parsed: unknown = JSON.parse(candidate)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue
      const rec = parsed as Record<string, unknown>
      if (!isSquadErrorCode(rec.code)) continue
      const message = typeof rec.message === 'string' && rec.message.length > 0 ? rec.message : rec.code
      const retryAfterSec =
        typeof rec.retryAfterSec === 'number' && Number.isFinite(rec.retryAfterSec) && rec.retryAfterSec > 0
          ? Math.ceil(rec.retryAfterSec)
          : null
      return { code: rec.code, message, retryAfterSec }
    } catch {
      // Try single-line candidate if Electron appended trailing diagnostics.
    }
  }
  return null
}

export type SquadViewSnapshot = {
  connectionState: SquadConnectionState
  roomCode: string | null
  selfSlot: number | null
  selfUserId: string | null
  maxMembers: number
  routeId: string | null
  routeRevision: number | null
  contentHash: string | null
  roomPhase: SquadRoomPhase | null
  hostUserId: string | null
  goAtServerMs: number | null
  sceneAtmosphereId?: string | null
  pacers: SquadPacerWire[]
  members: SquadMemberWire[]
  lastServerTsMs: number | null
  clockOffsetMs: number
  errorCode: SquadErrorCode | null
  errorMessage: string | null
  retryAfterSec: number | null
}

export type SquadCreateRequest = {
  routeId: string
  routeRevision: number
  contentHash: string
  trainerReady?: boolean
  rideKind?: SquadRideKind
  sceneAtmosphereId?: string | null
}

export type SquadSetAtmosphereRequest = {
  sceneAtmosphereId: string | null
}

export type SquadJoinRequest = {
  roomCode: string
  contentHash: string
  trainerReady?: boolean
  rideKind?: SquadRideKind
}

export type SquadSetReadyRequest = {
  ready: boolean
  trainerReady: boolean
  rideKind: SquadRideKind
}

export type SquadPacerUpsertRequest = {
  id?: string
  slot?: number
  targetWkg: number
}

export type SquadKickRequest = {
  targetKind: SquadKickTargetKind
  targetId: string
}

export type LocalPacerConfig = {
  enabled: boolean
  targetWkg: number
}

export function isSquadRoomPhase(value: unknown): value is SquadRoomPhase {
  return value === 'staging' || value === 'launching' || value === 'riding'
}

export function isSquadRideKind(value: unknown): value is SquadRideKind {
  return value === 'segment_sim' || value === 'workout'
}

export function isSquadKickTargetKind(value: unknown): value is SquadKickTargetKind {
  return value === 'member' || value === 'pacer'
}

export function clampSquadPacerWkg(value: number): number {
  if (!Number.isFinite(value)) return 3.0
  return Math.round(Math.min(SQUAD_PACER_MAX_WKG, Math.max(SQUAD_PACER_MIN_WKG, value)) * 10) / 10
}

export function createIdleSquadViewSnapshot(): SquadViewSnapshot {
  return {
    connectionState: 'idle',
    roomCode: null,
    selfSlot: null,
    selfUserId: null,
    maxMembers: MAX_ROOM_MEMBERS,
    routeId: null,
    routeRevision: null,
    contentHash: null,
    roomPhase: null,
    hostUserId: null,
    goAtServerMs: null,
    pacers: [],
    members: [],
    lastServerTsMs: null,
    clockOffsetMs: 0,
    errorCode: null,
    errorMessage: null,
    retryAfterSec: null
  }
}
