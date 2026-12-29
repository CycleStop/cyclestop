import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  MAX_ROOM_MEMBERS,
  type SquadMemberWire,
  type SquadViewSnapshot
} from '../../../shared/squadContracts'
import {
  createSquadPeerStore,
  LOCAL_PACER_COLOR,
  type LocalPacerPeerInput
} from './squadPeerStore'

function makeMember(slot: number, userId = `u-${slot}`): SquadMemberWire {
  return {
    userId,
    displayName: `Rider ${slot}`,
    slot,
    online: true,
    stale: false,
    ready: true,
    trainerReady: true,
    rideKind: 'segment_sim',
    activeSegmentId: 'csp-synth-short-climb',
    sMeters: 100 + slot * 10,
    speedMps: 9.5,
    powerWatts: 250,
    wkg: 3.5,
    cadenceRpm: 88,
    isCoasting: false,
    phase: 'in_segment',
    activityState: 'running',
    segmentElapsedSec: 15,
    completed: false,
    finalSegmentSec: null,
    cleanEffort: true,
    seq: 1,
    lastStateAtMs: 1000
  }
}

function makePacer(id = 'local-pacer', wkg = 3.0): LocalPacerPeerInput {
  return {
    peerId: id,
    displayName: `${wkg.toFixed(1)} W/kg 兔子`,
    targetWkg: wkg,
    activeSegmentId: 'csp-synth-short-climb',
    sMeters: 120,
    speedMps: 8.5,
    powerWatts: Math.round(wkg * 70),
    wkg,
    cadenceRpm: 88,
    isCoasting: false,
    phase: 'in_segment',
    activityState: 'running',
    segmentElapsedSec: 14,
    completed: false,
    finalSegmentSec: null,
    seq: 2,
    lastStateAtMs: 1000
  }
}

function makeView(overrides: Partial<SquadViewSnapshot> = {}): SquadViewSnapshot {
  return {
    connectionState: 'connected',
    roomCode: '849201',
    selfSlot: 0,
    selfUserId: 'u-0',
    maxMembers: MAX_ROOM_MEMBERS,
    routeId: 'csp-synth-short-climb',
    routeRevision: 1,
    contentHash: 'sha256:' + 'a'.repeat(64),
    roomPhase: 'riding',
    hostUserId: 'u-0',
    goAtServerMs: null,
    pacers: [],
    members: [makeMember(0)],
    lastServerTsMs: 1000,
    clockOffsetMs: 0,
    errorCode: null,
    errorMessage: null,
    retryAfterSec: null,
    ...overrides
  }
}

describe('SquadPeerStore', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(10_000)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('starts in pure solo mode with null selfSlot and returns stable zero-allocation peer arrays', () => {
    const store = createSquadPeerStore()
    expect(store.isSquadActive()).toBe(false)
    expect(store.readSelfSlot()).toBeNull()
    const firstRead = store.readPeers()
    const secondRead = store.readPeers()
    expect(firstRead).toBe(secondRead)
    expect(firstRead).toHaveLength(0)
  })

  it('assigns self to slot 0 and local pacer to slot 1 in solo + pacer mode', () => {
    const store = createSquadPeerStore()
    store.setLocalPacers([makePacer('local-pacer', 3.2)])

    expect(store.isSquadActive()).toBe(true)
    expect(store.readSelfSlot()).toBe(0)
    const peers = store.readPeers()
    expect(peers).toHaveLength(1)
    expect(peers[0].peerId).toBe('local-pacer')
    expect(peers[0].slot).toBe(1)
    expect(peers[0].isLocalPacer).toBe(true)
    expect(peers[0].color).toBe(LOCAL_PACER_COLOR)
    // Repeated 60fps reads return the exact cached reference.
    expect(store.readPeers()).toBe(peers)
  })

  it('assigns local pacer to the lowest free slot in a non-full squad room', () => {
    const store = createSquadPeerStore()
    // Self is slot 2, remote peers occupy slots 0 and 1 -> lowest free slot is 3.
    store.applySquadState(
      makeView({
        selfSlot: 2,
        selfUserId: 'u-2',
        members: [makeMember(0), makeMember(1), makeMember(2)]
      })
    )
    store.setLocalPacers([makePacer('local-pacer', 3.5)])

    expect(store.readSelfSlot()).toBe(2)
    const peers = store.readPeers()
    expect(peers.map(p => [p.peerId, p.slot, p.isLocalPacer])).toEqual([
      ['u-0', 0, false],
      ['u-1', 1, false],
      ['local-pacer', 3, true]
    ])
  })

  it('automatically suppresses local pacers when real squad reaches 6 members', () => {
    const store = createSquadPeerStore()
    store.setLocalPacers([makePacer('local-pacer', 3.0)])
    expect(store.readPeers()).toHaveLength(1)

    // Full 6-rider room (slots 0..5)
    store.applySquadState(
      makeView({
        selfSlot: 0,
        selfUserId: 'u-0',
        members: [0, 1, 2, 3, 4, 5].map(slot => makeMember(slot))
      })
    )

    const peers = store.readPeers()
    expect(peers).toHaveLength(5)
    expect(peers.every(p => !p.isLocalPacer)).toBe(true)
    expect(store.readAllRiders()).toHaveLength(6)
  })

  it('throttles HUD subscribers at intervalMs without dropping the trailing update', () => {
    const store = createSquadPeerStore()
    const listener = vi.fn()
    const unsub = store.subscribeThrottled(listener, 250)

    // Initial room join fires immediately.
    store.applySquadState(makeView({ members: [makeMember(0), makeMember(1)] }))
    expect(listener).toHaveBeenCalledTimes(1)

    // Rapid ticks within 250 ms coalesce into a single trailing notification.
    vi.advanceTimersByTime(50)
    store.applySquadTick({
      roomCode: '849201',
      serverTsMs: 1050,
      roomPhase: 'riding',
      hostUserId: 'u-0',
      goAtServerMs: null,
      pacers: [],
      members: [makeMember(0), { ...makeMember(1), sMeters: 112, seq: 2 }]
    })
    vi.advanceTimersByTime(50)
    store.applySquadTick({
      roomCode: '849201',
      serverTsMs: 1100,
      roomPhase: 'riding',
      hostUserId: 'u-0',
      goAtServerMs: null,
      pacers: [],
      members: [makeMember(0), { ...makeMember(1), sMeters: 115, seq: 3 }]
    })
    expect(listener).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(150)
    expect(listener).toHaveBeenCalledTimes(2)
    expect(store.readPeers()[0].sMeters).toBe(115)

    unsub()
  })

  it('places room-synced pacers on their exact server-assigned slots and drops conflicting slots when real riders take them', () => {
    const store = createSquadPeerStore()
    store.applySquadState(
      makeView({
        selfSlot: 0,
        selfUserId: 'u-0',
        pacers: [
          { id: 'pacer-1', slot: 3, targetWkg: 3.5 },
          { id: 'pacer-2', slot: 5, targetWkg: 4.0 }
        ],
        members: [makeMember(0), makeMember(1)]
      })
    )
    store.setLocalPacers([
      { ...makePacer('pacer-1', 3.5), slot: 3 },
      { ...makePacer('pacer-2', 4.0), slot: 5 }
    ])

    expect(store.readPeers().map(p => [p.peerId, p.slot, p.isLocalPacer])).toEqual([
      ['u-1', 1, false],
      ['pacer-1', 3, true],
      ['pacer-2', 5, true]
    ])

    // If a real rider takes slot 5 (tail pacer evicted), slot 5 belongs strictly to the real rider.
    store.applySquadTick({
      roomCode: '849201',
      serverTsMs: 12_000,
      roomPhase: 'riding',
      hostUserId: 'u-0',
      goAtServerMs: null,
      pacers: [{ id: 'pacer-1', slot: 3, targetWkg: 3.5 }],
      members: [makeMember(0), makeMember(1), makeMember(5)]
    })
    expect(store.readPeers().map(p => [p.peerId, p.slot, p.isLocalPacer])).toEqual([
      ['u-1', 1, false],
      ['u-5', 5, false],
      ['pacer-1', 3, true]
    ])
    // EWMA smoothing from initial 0 -> sample 2000 => 0.7*0 + 0.3*2000 = 600
    expect(store.readClockOffsetMs()).toBe(600)
  })

  it('rejects stray squad ticks while idle and clears active state on terminal error snapshot', () => {
    const store = createSquadPeerStore()
    const listener = vi.fn()
    const unsub = store.subscribeThrottled(listener, 250)

    // Store is idle (roomCode === null): stray tick from a recently left room MUST NOT resurrect it.
    store.applySquadTick({
      roomCode: '849201',
      serverTsMs: 12_000,
      roomPhase: 'launching',
      hostUserId: 'u-0',
      goAtServerMs: 20_000,
      pacers: [{ id: 'pacer-1', slot: 1, targetWkg: 3.5 }],
      members: [makeMember(0), makeMember(1)]
    })
    expect(store.readSquadView().roomCode).toBeNull()
    expect(store.readSquadView().roomPhase).toBeNull()
    expect(store.readSquadView().members).toHaveLength(0)
    expect(store.isSquadActive()).toBe(false)
    expect(listener).not.toHaveBeenCalled()

    // Join then clear -> subsequent stray tick is still rejected.
    store.applySquadState(makeView())
    expect(store.isSquadActive()).toBe(true)
    store.clear()
    expect(store.isSquadActive()).toBe(false)
    store.applySquadTick({
      roomCode: '849201',
      serverTsMs: 13_000,
      roomPhase: 'riding',
      hostUserId: 'u-0',
      goAtServerMs: null,
      pacers: [],
      members: [makeMember(0)]
    })
    expect(store.readSquadView().roomCode).toBeNull()
    expect(store.isSquadActive()).toBe(false)

    // Terminal error snapshot with residual roomCode must not keep isSquadActive() true.
    store.applySquadState(makeView({ connectionState: 'error', errorCode: 'ROOM_NOT_FOUND' }))
    expect(store.isSquadActive()).toBe(false)
    expect(store.readPeers()).toHaveLength(0)

    unsub()
  })
})
