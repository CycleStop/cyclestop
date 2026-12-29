import {
  DT,
  createPacerState,
  sampleAlpineLakeside,
  sampleSegmentProfile,
  stepPacerKinematics,
  wrapAlpineLakesideDistance,
  type PacerKinematicsState,
  type PacerSampleFn,
  type SegmentProfileSource
} from '../../../shared/pacerPhysics'
import {
  MAX_ROOM_MEMBERS,
  type SquadActivityState,
  type SquadPhase
} from '../../../shared/squadContracts'
import type { ActivityTelemetryStore } from './telemetryStore'
import type { LocalPacerPeerInput, SquadPeerStore } from './squadPeerStore'

export const PACER_MIN_WKG = 1.5
export const PACER_MAX_WKG = 6.0
export const PACER_DEFAULT_WEIGHT_KG = 70

export type LocalPacerSpec = {
  readonly id: string
  readonly targetWkg: number
  readonly slot?: number
}

const MAX_STEPS_PER_TICK = 10
const TICK_INTERVAL_MS = 50

export type LocalPacerRouteTarget =
  | {
      readonly kind: 'alpine-lakeside'
    }
  | {
      readonly kind: 'segment'
      readonly segmentId: string
      readonly segment: SegmentProfileSource
      readonly segmentStartMeters: number
      readonly segmentEndMeters: number
      readonly periodicLoop?: boolean
    }

export type LocalPacerControllerOptions = {
  readonly telemetryStore: Pick<ActivityTelemetryStore, 'readLatest'>
  readonly peerStore: Pick<SquadPeerStore, 'setLocalPacers' | 'clearLocalPacers'>
  readonly route: LocalPacerRouteTarget
  readonly getRiderWeightKg: () => number
  /** Explicit pacer definitions (up to 5 pacers, optionally slot-aligned for squad rooms). */
  readonly pacers?: readonly LocalPacerSpec[]
  /** Single pacer W/kg target (1.5–6.0). Ignored if `pacers` or `targetWkgs` is non-empty. */
  readonly targetWkg?: number
  /** Multi-pacer W/kg list (up to 5 pacers). Ignored if `pacers` is provided. */
  readonly targetWkgs?: readonly number[]
  /** Optional monotonic clock in ms (defaults to `performance.now`). */
  readonly nowMs?: () => number
}

type PacerInstance = {
  readonly peerId: string
  targetWkg: number
  displayName: string
  slot?: number
  kinematics: PacerKinematicsState
  segmentElapsedSec: number
  inSegment: boolean
  completed: boolean
  finalSegmentSec: number | null
  seq: number
}

function clampWkg(value: number): number {
  if (!Number.isFinite(value)) return 3.0
  return Math.round(Math.min(PACER_MAX_WKG, Math.max(PACER_MIN_WKG, value)) * 10) / 10
}

function resolveEffectiveWeightKg(rawWeight: number): number {
  return Number.isFinite(rawWeight) && rawWeight >= 30 && rawWeight <= 200
    ? rawWeight
    : PACER_DEFAULT_WEIGHT_KG
}

function resolvePacerCadenceRpm(targetWkg: number, isTucked: boolean): number {
  if (isTucked) return 0
  return Math.round(Math.min(100, Math.max(78, 84 + (targetWkg - 2.0) * 3.5)))
}

function resolvePacerSpecs(opts: LocalPacerControllerOptions): LocalPacerSpec[] {
  if (opts.pacers !== undefined) {
    return opts.pacers.slice(0, MAX_ROOM_MEMBERS - 1).map((spec, idx) => ({
      id: spec.id || `local-pacer-${idx + 1}`,
      targetWkg: clampWkg(spec.targetWkg),
      ...(spec.slot !== undefined ? { slot: spec.slot } : {})
    }))
  }
  if (opts.targetWkgs && opts.targetWkgs.length > 0) {
    const sliced = opts.targetWkgs.slice(0, MAX_ROOM_MEMBERS - 1).map(clampWkg)
    return sliced.map((wkg, idx) => ({
      id: sliced.length === 1 ? 'local-pacer' : `local-pacer-${idx + 1}`,
      targetWkg: wkg
    }))
  }
  if (opts.targetWkg !== undefined) {
    return [{ id: 'local-pacer', targetWkg: clampWkg(opts.targetWkg) }]
  }
  return []
}

/**
 * Pure client-side W/kg pacer controller powered by `pacerPhysics.ts` (20 Hz RK2).
 * Observes `ActivityTelemetryStore.readLatest()` in strictly read-only mode and
 * never issues any runtime, BLE, or FIT command.
 */
export class LocalPacerController {
  private readonly telemetryStore: Pick<ActivityTelemetryStore, 'readLatest'>
  private readonly peerStore: Pick<SquadPeerStore, 'setLocalPacers' | 'clearLocalPacers'>
  private readonly route: LocalPacerRouteTarget
  private readonly getRiderWeightKg: () => number
  private readonly nowMs: () => number
  private readonly sampleFn: PacerSampleFn
  private readonly initialAltitudeMeters: number
  private readonly distanceLimit: number | null

  private instances: PacerInstance[] = []
  private timer: ReturnType<typeof setInterval> | null = null
  private lastTickMs: number | null = null
  private accumulatorSec = 0
  private lastSessionId: string | null | undefined = undefined
  private running = false

  constructor(options: LocalPacerControllerOptions) {
    this.telemetryStore = options.telemetryStore
    this.peerStore = options.peerStore
    this.route = options.route
    this.getRiderWeightKg = options.getRiderWeightKg
    this.nowMs = options.nowMs ?? (() => performance.now())

    if (options.route.kind === 'alpine-lakeside') {
      this.sampleFn = sampleAlpineLakeside
      this.initialAltitudeMeters = sampleAlpineLakeside(0).altitudeMeters
      this.distanceLimit = null
    } else {
      const seg = options.route.segment
      this.sampleFn = s => sampleSegmentProfile(seg, s)
      this.initialAltitudeMeters = sampleSegmentProfile(seg, 0).altitudeMeters
      this.distanceLimit = options.route.periodicLoop ? null : seg.trackBounds.totalTrackMeters
    }

    this.initInstances(resolvePacerSpecs(options))
  }

  private initInstances(specs: readonly LocalPacerSpec[]): void {
    const weightKg = resolveEffectiveWeightKg(this.getRiderWeightKg())
    this.instances = specs.slice(0, MAX_ROOM_MEMBERS - 1).map((spec, idx) => {
      const wkg = clampWkg(spec.targetWkg)
      return {
        peerId: spec.id || (specs.length === 1 ? 'local-pacer' : `local-pacer-${idx + 1}`),
        targetWkg: wkg,
        displayName: `${wkg.toFixed(1)} W/kg 兔子`,
        ...(spec.slot !== undefined ? { slot: spec.slot } : {}),
        kinematics: createPacerState(this.initialAltitudeMeters, weightKg),
        segmentElapsedSec: 0,
        inSegment: false,
        completed: false,
        finalSegmentSec: null,
        seq: 1
      }
    })
    this.accumulatorSec = 0
  }

  /**
   * Synchronizes active pacer specs (e.g. room pacer eviction or W/kg update)
   * without resetting kinematics of surviving pacers.
   */
  syncPacers(specs: readonly LocalPacerSpec[]): void {
    const weightKg = resolveEffectiveWeightKg(this.getRiderWeightKg())
    const existingById = new Map(this.instances.map(inst => [inst.peerId, inst]))
    this.instances = specs.slice(0, MAX_ROOM_MEMBERS - 1).map((spec, idx) => {
      const id = spec.id || `local-pacer-${idx + 1}`
      const wkg = clampWkg(spec.targetWkg)
      const prev = existingById.get(id)
      if (prev) {
        prev.targetWkg = wkg
        prev.displayName = `${wkg.toFixed(1)} W/kg 兔子`
        prev.slot = spec.slot
        return prev
      }
      return {
        peerId: id,
        targetWkg: wkg,
        displayName: `${wkg.toFixed(1)} W/kg 兔子`,
        ...(spec.slot !== undefined ? { slot: spec.slot } : {}),
        kinematics: createPacerState(this.initialAltitudeMeters, weightKg),
        segmentElapsedSec: 0,
        inSegment: false,
        completed: false,
        finalSegmentSec: null,
        seq: 1
      }
    })
    if (this.running) {
      if (this.instances.length > 0 && this.timer === null) {
        this.timer = setInterval(() => this.tick(), TICK_INTERVAL_MS)
      } else if (this.instances.length === 0 && this.timer !== null) {
        clearInterval(this.timer)
        this.timer = null
      }
      if (this.instances.length === 0) {
        this.peerStore.clearLocalPacers()
      } else {
        const frame = this.telemetryStore.readLatest()
        const raw = frame?.snapshot?.activity?.state
        const actState: SquadActivityState = raw === 'running' ? 'running' : raw === 'paused' ? 'paused' : 'waiting'
        const defaultPhase: SquadPhase =
          this.route.kind === 'segment' ? (frame?.snapshot?.segment_session?.phase ?? 'lead_in') : 'workout'
        this.publishSnapshot(actState, defaultPhase, this.nowMs(), false)
      }
    }
  }

  start(): void {
    if (this.running) return
    this.running = true
    this.lastTickMs = this.nowMs()
    this.publishSnapshot('waiting', 'warmup', this.lastTickMs, false)
    if (this.instances.length > 0) {
      this.timer = setInterval(() => this.tick(), TICK_INTERVAL_MS)
    }
  }

  stop(): void {
    this.running = false
    if (this.timer !== null) {
      clearInterval(this.timer)
      this.timer = null
    }
    this.lastTickMs = null
    this.accumulatorSec = 0
    this.peerStore.clearLocalPacers()
  }

  reset(): void {
    const specs: LocalPacerSpec[] = this.instances.map(inst => ({
      id: inst.peerId,
      targetWkg: inst.targetWkg,
      ...(inst.slot !== undefined ? { slot: inst.slot } : {})
    }))
    this.initInstances(specs)
    this.lastTickMs = this.running ? this.nowMs() : null
    if (this.running) {
      this.publishSnapshot('waiting', 'warmup', this.nowMs(), false)
    }
  }

  getInstances(): ReadonlyArray<{
    readonly peerId: string
    readonly targetWkg: number
    readonly slot?: number
    readonly distanceMeters: number
    readonly speedMps: number
    readonly completed: boolean
    readonly finalSegmentSec: number | null
  }> {
    return this.instances.map(inst => ({
      peerId: inst.peerId,
      targetWkg: inst.targetWkg,
      ...(inst.slot !== undefined ? { slot: inst.slot } : {}),
      distanceMeters: inst.kinematics.distanceMeters,
      speedMps: inst.kinematics.speedMps,
      completed: inst.completed,
      finalSegmentSec: inst.finalSegmentSec
    }))
  }

  /**
   * Advances pacer physics based on current `ActivityTelemetryStore` state.
   * May be called automatically by the 20 Hz timer or directly in tests with a custom `nowMs`.
   */
  tick(explicitNowMs?: number): void {
    if (this.instances.length === 0) return

    const now = explicitNowMs ?? this.nowMs()
    const dtSec = this.lastTickMs !== null ? Math.max(0, (now - this.lastTickMs) / 1000) : 0
    this.lastTickMs = now

    const frame = this.telemetryStore.readLatest()
    const sessionId = frame?.sessionId ?? null
    if (this.lastSessionId !== undefined && sessionId !== this.lastSessionId) {
      this.initInstances(
        this.instances.map(inst => ({
          id: inst.peerId,
          targetWkg: inst.targetWkg,
          ...(inst.slot !== undefined ? { slot: inst.slot } : {})
        }))
      )
    }
    this.lastSessionId = sessionId

    const snapshot = frame?.snapshot
    const activityStateRaw = snapshot?.activity?.state
    const segSession = snapshot?.segment_session

    // Determine whether we should hold at s = 0, freeze (paused), or advance.
    const isSegmentMode = this.route.kind === 'segment' && Boolean(segSession)
    const isWarmupOrWaiting =
      !activityStateRaw ||
      activityStateRaw === 'created' ||
      activityStateRaw === 'waiting_for_motion' ||
      (isSegmentMode && segSession?.phase === 'warmup')

    if (isWarmupOrWaiting) {
      this.accumulatorSec = 0
      const phase: SquadPhase = this.route.kind === 'segment' ? (segSession?.phase ?? 'warmup') : 'workout'
      this.publishSnapshot('waiting', phase, now, false)
      return
    }

    if (activityStateRaw === 'paused') {
      this.accumulatorSec = 0
      const phase: SquadPhase = this.route.kind === 'segment' ? (segSession?.phase ?? 'in_segment') : 'workout'
      this.publishSnapshot('paused', phase, now, false)
      return
    }

    if (activityStateRaw !== 'running') {
      this.accumulatorSec = 0
      const phase: SquadPhase = this.route.kind === 'segment' ? (segSession?.phase ?? 'cooldown') : 'workout'
      this.publishSnapshot('paused', phase, now, false)
      return
    }

    // Active running state: integrate fixed 20 Hz (DT = 0.05 s) RK2 steps.
    this.accumulatorSec += dtSec
    let steps = 0
    const weightKg = resolveEffectiveWeightKg(this.getRiderWeightKg())

    while (this.accumulatorSec >= DT - 1e-9 && steps < MAX_STEPS_PER_TICK) {
      this.accumulatorSec = Math.max(0, this.accumulatorSec - DT)
      steps += 1
      this.stepAllInstances(weightKg)
    }
    // Cap leftover accumulator if tab was backgrounded.
    if (steps === MAX_STEPS_PER_TICK && this.accumulatorSec > DT) {
      this.accumulatorSec = 0
    }

    const phase: SquadPhase = this.route.kind === 'segment' ? (segSession?.phase ?? 'in_segment') : 'workout'
    this.publishSnapshot('running', phase, now, steps > 0)
  }

  private stepAllInstances(weightKg: number): void {
    for (const inst of this.instances) {
      // Refresh kinematics mass if athlete weight changed before moving.
      if (inst.kinematics.distanceMeters === 0 && inst.kinematics.riderWeightKg !== weightKg) {
        inst.kinematics = createPacerState(this.initialAltitudeMeters, weightKg)
      }

      const powerWatts = inst.targetWkg * inst.kinematics.riderWeightKg
      const cadenceRpm = resolvePacerCadenceRpm(inst.targetWkg, inst.kinematics.tucked)
      const prevDistance = inst.kinematics.distanceMeters
      inst.kinematics = stepPacerKinematics(
        inst.kinematics,
        powerWatts,
        cadenceRpm,
        this.sampleFn,
        this.distanceLimit
      )
      const nextDistance = inst.kinematics.distanceMeters

      if (this.route.kind === 'segment') {
        const startM = this.route.segmentStartMeters
        const endM = this.route.segmentEndMeters
        const ds = nextDistance - prevDistance

        if (!inst.inSegment && nextDistance >= startM) {
          inst.inSegment = true
          // Sub-step fraction spent after crossing startM.
          const frac = ds > 1e-6 ? Math.max(0, Math.min(1, (nextDistance - startM) / ds)) : 1
          inst.segmentElapsedSec = DT * frac
        } else if (inst.inSegment && !inst.completed) {
          inst.segmentElapsedSec += DT
        }

        if (!inst.completed && nextDistance >= endM && endM > startM) {
          const overshoot = nextDistance - endM
          const overshootFrac = ds > 1e-6 ? Math.max(0, Math.min(1, overshoot / ds)) : 0
          inst.completed = true
          inst.finalSegmentSec = Math.round(Math.max(0.1, inst.segmentElapsedSec - DT * overshootFrac) * 10) / 10
        }
      } else {
        inst.segmentElapsedSec += DT
      }
    }
  }

  private publishSnapshot(
    activityState: SquadActivityState,
    defaultPhase: SquadPhase,
    nowMs: number,
    stepped: boolean
  ): void {
    const activeSegmentId =
      this.route.kind === 'segment' ? this.route.segmentId : 'alpine-lakeside'

    const payload: LocalPacerPeerInput[] = this.instances.map(inst => {
      if (stepped) inst.seq += 1
      const isRunning = activityState === 'running'
      const rawDistance = inst.kinematics.distanceMeters
      const sMeters =
        this.route.kind === 'alpine-lakeside'
          ? wrapAlpineLakesideDistance(rawDistance)
          : rawDistance
      const speedMps = isRunning ? inst.kinematics.speedMps : 0
      const powerWatts = isRunning ? Math.round(inst.targetWkg * inst.kinematics.riderWeightKg) : 0
      const wkg = isRunning ? inst.targetWkg : 0
      const cadenceRpm = isRunning ? resolvePacerCadenceRpm(inst.targetWkg, inst.kinematics.tucked) : 0
      const isCoasting = !isRunning || inst.kinematics.tucked || cadenceRpm < 2

      let phase: SquadPhase = defaultPhase
      if (this.route.kind === 'segment') {
        if (activityState === 'waiting') {
          phase = defaultPhase === 'warmup' ? 'warmup' : 'lead_in'
        } else if (inst.completed) {
          phase = 'cooldown'
        } else if (inst.inSegment) {
          phase = 'in_segment'
        } else {
          phase = 'lead_in'
        }
      } else {
        phase = 'workout'
      }

      return {
        peerId: inst.peerId,
        displayName: inst.displayName,
        targetWkg: inst.targetWkg,
        ...(inst.slot !== undefined ? { slot: inst.slot } : {}),
        activeSegmentId,
        sMeters: Math.round(sMeters * 100) / 100,
        speedMps: Math.round(speedMps * 100) / 100,
        powerWatts,
        wkg,
        cadenceRpm,
        isCoasting,
        phase,
        activityState,
        segmentElapsedSec: Math.round(inst.segmentElapsedSec * 10) / 10,
        completed: inst.completed,
        finalSegmentSec: inst.finalSegmentSec,
        seq: inst.seq,
        lastStateAtMs: Math.round(nowMs)
      }
    })

    this.peerStore.setLocalPacers(payload)
  }
}

export function createLocalPacerController(options: LocalPacerControllerOptions): LocalPacerController {
  return new LocalPacerController(options)
}
