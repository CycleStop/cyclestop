import { describe, expect, it } from 'vitest'
import {
  clampSquadPacerWkg,
  createIdleSquadViewSnapshot,
  deserializeSquadIpcError,
  isSquadErrorCode,
  isSquadKickTargetKind,
  isSquadRideKind,
  isSquadRoomPhase,
  MAX_ROOM_MEMBERS,
  resolveSquadLateralMeters,
  serializeSquadIpcError,
  SQUAD_PACER_MAX_WKG,
  SQUAD_PACER_MIN_WKG,
  SQUAD_SLOT_COLORS
} from './squadContracts'

describe('squadContracts', () => {
  it('validates room phases, ride kinds, and kick target kinds', () => {
    expect(isSquadRoomPhase('staging')).toBe(true)
    expect(isSquadRoomPhase('launching')).toBe(true)
    expect(isSquadRoomPhase('riding')).toBe(true)
    expect(isSquadRoomPhase('lobby')).toBe(false)

    expect(isSquadRideKind('segment_sim')).toBe(true)
    expect(isSquadRideKind('workout')).toBe(true)
    expect(isSquadRideKind('free')).toBe(false)

    expect(isSquadKickTargetKind('member')).toBe(true)
    expect(isSquadKickTargetKind('pacer')).toBe(true)
    expect(isSquadKickTargetKind('host')).toBe(false)
  })

  it('clamps pacer targetWkg to [1.5, 6.0] at 0.1 precision', () => {
    expect(clampSquadPacerWkg(0.5)).toBe(SQUAD_PACER_MIN_WKG)
    expect(clampSquadPacerWkg(9.9)).toBe(SQUAD_PACER_MAX_WKG)
    expect(clampSquadPacerWkg(3.46)).toBe(3.5)
    expect(clampSquadPacerWkg(Number.NaN)).toBe(3.0)
  })

  it('creates a clean idle SquadViewSnapshot with staging/countdown defaults', () => {
    const snap = createIdleSquadViewSnapshot()
    expect(snap).toEqual({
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
    })
    expect(SQUAD_SLOT_COLORS).toHaveLength(MAX_ROOM_MEMBERS)
    expect(resolveSquadLateralMeters(0, 3.5)).toBeCloseTo(-0.45, 6)
    expect(resolveSquadLateralMeters(5, 3.5)).toBeCloseTo(2.25, 6)
  })

  it('round-trips structured squad IPC errors through Electron error message wrapping', () => {
    expect(isSquadErrorCode('INVALID_FRAME')).toBe(true)
    expect(isSquadErrorCode('PROTOCOL_MISMATCH')).toBe(true)
    expect(isSquadErrorCode('UNKNOWN_CODE')).toBe(false)

    const encoded = serializeSquadIpcError({
      code: 'RATE_LIMITED',
      message: 'Too many requests',
      retryAfterSec: 29.2
    })
    const wrappedByElectron = `Error invoking remote method 'squad:create': SquadProtocolError: ${encoded}`
    expect(deserializeSquadIpcError(wrappedByElectron)).toEqual({
      code: 'RATE_LIMITED',
      message: 'Too many requests',
      retryAfterSec: 30
    })
    expect(deserializeSquadIpcError('plain network error')).toBeNull()
  })
})
