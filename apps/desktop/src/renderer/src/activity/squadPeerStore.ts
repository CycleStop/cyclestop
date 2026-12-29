import {
  createIdleSquadViewSnapshot,
  MAX_ROOM_MEMBERS,
  SQUAD_SLOT_COLORS,
  type SquadActivityState,
  type SquadMemberWire,
  type SquadPhase,
  type SquadTickPayload,
  type SquadViewSnapshot
} from '../../../shared/squadContracts'

/** Bright cyan-white accent color reserved for local W/kg pacer bots. */
export const LOCAL_PACER_COLOR = '#53f2ff'

export type SquadPeer = SquadMemberWire & {
  readonly peerId: string
  readonly isSelf: boolean
  readonly isLocalPacer: boolean
  readonly color: string
  readonly targetWkg?: number
}

export type LocalPacerPeerInput = {
  readonly peerId: string
  readonly displayName: string
  readonly targetWkg: number
  readonly slot?: number
  readonly activeSegmentId: string
  readonly sMeters: number
  readonly speedMps: number
  readonly powerWatts: number
  readonly wkg: number
  readonly cadenceRpm: number
  readonly isCoasting: boolean
  readonly phase: SquadPhase
  readonly activityState: SquadActivityState
  readonly segmentElapsedSec: number
  readonly completed: boolean
  readonly finalSegmentSec: number | null
  readonly seq: number
  readonly lastStateAtMs: number
}

type Subscriber = {
  notify(): void
  interval: number
  last: number
  timer?: ReturnType<typeof setTimeout>
}

function emptySquadView(): SquadViewSnapshot {
  return createIdleSquadViewSnapshot()
}

export function resolveSquadSlotColor(slot: number, isLocalPacer = false): string {
  if (isLocalPacer) return LOCAL_PACER_COLOR
  return SQUAD_SLOT_COLORS[slot] ?? SQUAD_SLOT_COLORS[0]
}

/**
 * Non-reactive peer store isomorphic to `ActivityTelemetryStore`.
 * - `ThreeSceneEngine` reads `readPeers()` and `readSelfSlot()` at 60 fps with zero allocations.
 * - Batch 4 HUD (`SquadCard`, `SegmentElevationDock`) subscribes via `subscribeThrottled(cb, 250)`.
 */
export class SquadPeerStore {
  private view: SquadViewSnapshot = emptySquadView()
  private localPacers: readonly LocalPacerPeerInput[] = []
  private cachedSelfSlot: number | null = null
  private cachedPeers: readonly SquadPeer[] = []
  private cachedAllRiders: readonly SquadPeer[] = []
  private clockOffsetMs = 0
  private hasClockSample = false
  private subscribers = new Set<Subscriber>()

  applySquadState(snapshot: SquadViewSnapshot): void {
    const prevRoom = this.view.roomCode
    const prevConn = this.view.connectionState
    const prevSelfSlot = this.view.selfSlot
    const prevError = this.view.errorCode
    const prevPhase = this.view.roomPhase
    const prevHost = this.view.hostUserId
    const prevGoAt = this.view.goAtServerMs
    const prevPacerCount = this.view.pacers.length
    if (typeof snapshot.clockOffsetMs === 'number' && Number.isFinite(snapshot.clockOffsetMs) && snapshot.lastServerTsMs !== null) {
      this.clockOffsetMs = snapshot.clockOffsetMs
      this.hasClockSample = true
    } else if (snapshot.lastServerTsMs !== null) {
      this.updateClockOffset(snapshot.lastServerTsMs)
    } else if (snapshot.roomCode === null) {
      this.clockOffsetMs = 0
      this.hasClockSample = false
    }
    this.view = {
      ...snapshot,
      pacers: Array.isArray(snapshot.pacers) ? snapshot.pacers.map(p => ({ ...p })) : [],
      members: snapshot.members.slice(),
      clockOffsetMs: this.clockOffsetMs
    }
    this.rebuildCache()
    const immediate =
      prevRoom !== this.view.roomCode ||
      prevConn !== this.view.connectionState ||
      prevSelfSlot !== this.view.selfSlot ||
      prevError !== this.view.errorCode ||
      prevPhase !== this.view.roomPhase ||
      prevHost !== this.view.hostUserId ||
      prevGoAt !== this.view.goAtServerMs ||
      prevPacerCount !== this.view.pacers.length
    this.publish(immediate)
  }

  applySquadTick(tick: SquadTickPayload): void {
    if (this.view.roomCode === null || tick.roomCode !== this.view.roomCode) {
      return
    }
    const prevCount = this.view.members.length
    const prevPhase = this.view.roomPhase
    const prevHost = this.view.hostUserId
    const prevGoAt = this.view.goAtServerMs
    const prevPacers = this.view.pacers
    const nextPacers = Array.isArray(tick.pacers) ? tick.pacers.map(p => ({ ...p })) : this.view.pacers
    this.updateClockOffset(tick.serverTsMs)

    const stagingStateChanged =
      (tick.roomPhase ?? this.view.roomPhase) === 'staging' ||
      prevPhase !== tick.roomPhase ||
      prevHost !== tick.hostUserId ||
      prevGoAt !== tick.goAtServerMs ||
      prevPacers.length !== nextPacers.length

    this.view = {
      ...this.view,
      roomCode: this.view.roomCode,
      roomPhase: tick.roomPhase ?? this.view.roomPhase,
      hostUserId: tick.hostUserId || this.view.hostUserId,
      goAtServerMs: tick.goAtServerMs !== undefined ? tick.goAtServerMs : this.view.goAtServerMs,
      pacers: nextPacers,
      lastServerTsMs: tick.serverTsMs,
      clockOffsetMs: this.clockOffsetMs,
      members: tick.members.slice()
    }
    this.rebuildCache()
    this.publish(prevCount !== this.view.members.length || stagingStateChanged)
  }

  applyServerTimestamp(serverTsMs: number): void {
    this.updateClockOffset(serverTsMs)
    this.view = {
      ...this.view,
      lastServerTsMs: serverTsMs,
      clockOffsetMs: this.clockOffsetMs
    }
  }

  readClockOffsetMs = (): number => this.clockOffsetMs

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

  setLocalPacers(pacers: readonly LocalPacerPeerInput[]): void {
    const prevCount = this.localPacers.length
    this.localPacers = pacers.slice(0, MAX_ROOM_MEMBERS - 1)
    this.rebuildCache()
    this.publish(prevCount !== this.localPacers.length)
  }

  clearLocalPacers(): void {
    if (this.localPacers.length === 0) return
    this.localPacers = []
    this.rebuildCache()
    this.publish(true)
  }

  clear(): void {
    this.view = emptySquadView()
    this.localPacers = []
    this.clockOffsetMs = 0
    this.hasClockSample = false
    this.rebuildCache()
    this.publish(true)
  }

  /** Zero-allocation read of non-self peers (remote squad + active local pacers, max 5) for 60 fps 3D loop. */
  readPeers = (): readonly SquadPeer[] => this.cachedPeers

  /** Zero-allocation read of all riders (including self when in a squad room) for HUD views. */
  readAllRiders = (): readonly SquadPeer[] => this.cachedAllRiders

  /**
   * Zero-allocation read of the local rider's lane slot (`0..5`), or `null` in pure solo mode.
   * - Pure solo (no room, no local pacers): `null` (local rider stays at `+1.45 m` / `0 m` closed loop).
   * - Solo + local pacer(s): `0` (`-0.45 m`), pacer(s) take lowest free slots `1..5`.
   * - Active squad room: server-assigned `selfSlot`.
   */
  readSelfSlot = (): number | null => this.cachedSelfSlot

  /** Returns true when either a squad room or at least one local pacer is active. */
  isSquadActive = (): boolean => this.cachedSelfSlot !== null

  /** Returns the latest remote squad view snapshot. */
  readSquadView = (): SquadViewSnapshot => this.view

  subscribeThrottled = (listener: () => void, intervalMs = 250): (() => void) => {
    const subscriber: Subscriber = { notify: listener, interval: intervalMs, last: -Infinity }
    this.subscribers.add(subscriber)
    return () => {
      clearTimeout(subscriber.timer)
      this.subscribers.delete(subscriber)
    }
  }

  private rebuildCache(): void {
    const inRoom =
      this.view.roomCode !== null &&
      this.view.selfSlot !== null &&
      this.view.connectionState !== 'idle' &&
      this.view.connectionState !== 'error'
    const hasPacers = this.localPacers.length > 0

    if (!inRoom && !hasPacers) {
      this.cachedSelfSlot = null
      this.cachedPeers = []
      this.cachedAllRiders = []
      return
    }

    const selfSlot = inRoom ? this.view.selfSlot! : 0
    this.cachedSelfSlot = selfSlot

    const occupiedSlots = new Set<number>([selfSlot])
    const allRiders: SquadPeer[] = []
    const nonSelfPeers: SquadPeer[] = []

    if (inRoom) {
      for (const member of this.view.members) {
        occupiedSlots.add(member.slot)
        const isSelf =
          (this.view.selfUserId !== null && member.userId === this.view.selfUserId) ||
          member.slot === selfSlot
        const peer: SquadPeer = {
          ...member,
          peerId: member.userId,
          isSelf,
          isLocalPacer: false,
          color: resolveSquadSlotColor(member.slot, false)
        }
        allRiders.push(peer)
        if (!isSelf) nonSelfPeers.push(peer)
      }
    }

    // Count real riders in the room (at least 1 for self when in solo+pacer or in room).
    const realRiderCount = inRoom ? Math.max(this.view.members.length, occupiedSlots.size) : 1

    // Local pacers are automatically suppressed once real squad members reach MAX_ROOM_MEMBERS (6).
    if (hasPacers && realRiderCount < MAX_ROOM_MEMBERS) {
      let remainingCapacity = MAX_ROOM_MEMBERS - realRiderCount
      for (const pacer of this.localPacers) {
        if (remainingCapacity <= 0) break
        let slot: number | null = null
        if (
          pacer.slot !== undefined &&
          Number.isInteger(pacer.slot) &&
          pacer.slot >= 0 &&
          pacer.slot < MAX_ROOM_MEMBERS
        ) {
          if (occupiedSlots.has(pacer.slot)) {
            // A real squad member occupies this server-assigned slot (e.g. pending eviction tick).
            continue
          }
          slot = pacer.slot
        } else {
          slot = findLowestFreeSlot(occupiedSlots)
        }
        if (slot === null) break
        occupiedSlots.add(slot)
        remainingCapacity -= 1
        const peer: SquadPeer = {
          userId: pacer.peerId,
          peerId: pacer.peerId,
          displayName: pacer.displayName,
          slot,
          online: true,
          stale: false,
          ready: true,
          trainerReady: true,
          rideKind: pacer.phase === 'workout' ? 'workout' : 'segment_sim',
          activeSegmentId: pacer.activeSegmentId,
          sMeters: pacer.sMeters,
          speedMps: pacer.speedMps,
          powerWatts: pacer.powerWatts,
          wkg: pacer.wkg,
          cadenceRpm: pacer.cadenceRpm,
          isCoasting: pacer.isCoasting,
          phase: pacer.phase,
          activityState: pacer.activityState,
          segmentElapsedSec: pacer.segmentElapsedSec,
          completed: pacer.completed,
          finalSegmentSec: pacer.finalSegmentSec,
          cleanEffort: true,
          seq: pacer.seq,
          lastStateAtMs: pacer.lastStateAtMs,
          isSelf: false,
          isLocalPacer: true,
          color: LOCAL_PACER_COLOR,
          targetWkg: pacer.targetWkg
        }
        allRiders.push(peer)
        nonSelfPeers.push(peer)
      }
    }

    this.cachedPeers = nonSelfPeers
    this.cachedAllRiders = allRiders
  }

  private emit(subscriber: Subscriber): void {
    clearTimeout(subscriber.timer)
    subscriber.timer = undefined
    subscriber.last = Date.now()
    subscriber.notify()
  }

  private publish(immediate: boolean): void {
    for (const subscriber of this.subscribers) {
      const remaining = subscriber.interval - (Date.now() - subscriber.last)
      if (immediate || remaining <= 0) this.emit(subscriber)
      else subscriber.timer ??= setTimeout(() => this.emit(subscriber), remaining)
    }
  }
}

function findLowestFreeSlot(occupied: ReadonlySet<number>): number | null {
  for (let slot = 0; slot < MAX_ROOM_MEMBERS; slot += 1) {
    if (!occupied.has(slot)) return slot
  }
  return null
}

export function createSquadPeerStore(): SquadPeerStore {
  return new SquadPeerStore()
}
