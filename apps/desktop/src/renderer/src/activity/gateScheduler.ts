import type { SceneRoute, Vec3 } from './routeModel'
import { wrap } from './routeModel'
import type { WorkoutDefinition } from '../../../shared/contracts'

// ---------------------------------------------------------------------------
// 1. Versioned gatesV1 Protocol Contracts (Folded Peak spec §3)
// ---------------------------------------------------------------------------

export type GateEnvelope = Readonly<{
  v: 1
  sessionEpoch: string
  seq: number
}>

export type GatePlanMessage = GateEnvelope & Readonly<{
  type: 'gatePlan'
  routeId: string
  routeRevision: string
  leg: number
  effort: number
  startM: number
  endM: number
  sectorEndsM: readonly number[]
}>

export type GateNextKind = 'target' | 'free' | 'end' | 'unknown'
export type GatePhase = 'warmup' | 'work' | 'recovery' | 'free' | 'cooldown' | 'complete' | 'unknown'
export type GateTransitionCause = 'advance' | 'skip' | 'restore' | 'cancel'

export type GateStepMessage = GateEnvelope & Readonly<{
  type: 'gateStep'
  poseSeq: number
  ageMs: number
  workoutRevision: string
  stepOrdinal: number
  occurrence: number
  durationMs: number
  remainingMs: number
  running: boolean
  nextKind: GateNextKind
  phase: GatePhase
  targetRatio: number | null
  rampEndRatio?: number
  transitionId?: string
  transitionRideM?: number
  cause?: GateTransitionCause
}>

export type GateQualityTier = 'high' | 'standard' | 'low' | 'webgpu_compat'

// ---------------------------------------------------------------------------
// 2. Exact Zone Colors, Phase Symbols & Typography (Folded Peak spec §3)
// ---------------------------------------------------------------------------

export type GateZoneId = 'Z1' | 'Z2' | 'Z3' | 'Z4' | 'Z5' | 'Z6' | 'Z7' | 'FREE' | 'END'

export type GateZoneSpec = Readonly<{
  id: GateZoneId
  color: string
  tag: string
  labelZh: string
}>

export const FOLDED_PEAK_ZONE_SPECS: Readonly<Record<GateZoneId, GateZoneSpec>> = Object.freeze({
  Z1: Object.freeze({ id: 'Z1', color: '#8C98A4', tag: 'RECOVERY', labelZh: '恢复' }),
  Z2: Object.freeze({ id: 'Z2', color: '#2B90D9', tag: 'ENDURANCE', labelZh: '耐力' }),
  Z3: Object.freeze({ id: 'Z3', color: '#22A86B', tag: 'TEMPO', labelZh: '节奏' }),
  Z4: Object.freeze({ id: 'Z4', color: '#E5B217', tag: 'THRESHOLD', labelZh: '阈值' }),
  Z5: Object.freeze({ id: 'Z5', color: '#F06D2F', tag: 'VO₂Max', labelZh: 'VO₂Max' }),
  Z6: Object.freeze({ id: 'Z6', color: '#DC3545', tag: 'ANAEROBIC', labelZh: '无氧' }),
  Z7: Object.freeze({ id: 'Z7', color: '#8A56C2', tag: 'SPRINT', labelZh: '爆发' }),
  FREE: Object.freeze({ id: 'FREE', color: '#65E9E1', tag: 'FREE', labelZh: '自由骑' }),
  END: Object.freeze({ id: 'END', color: '#FFE39A', tag: 'END', labelZh: '完成' })
})

/**
 * Upper-inclusive FTP zone classification (Folded Peak spec §3):
 * Z1 <= 55%, Z2 <= 75%, Z3 <= 90%, Z4 <= 105%, Z5 <= 120%, Z6 <= 150%, Z7 > 150%.
 */
export function classifyGatePowerZone(ratio: number): GateZoneSpec {
  if (!Number.isFinite(ratio) || ratio <= 0.55) return FOLDED_PEAK_ZONE_SPECS.Z1
  if (ratio <= 0.75) return FOLDED_PEAK_ZONE_SPECS.Z2
  if (ratio <= 0.90) return FOLDED_PEAK_ZONE_SPECS.Z3
  if (ratio <= 1.05) return FOLDED_PEAK_ZONE_SPECS.Z4
  if (ratio <= 1.20) return FOLDED_PEAK_ZONE_SPECS.Z5
  if (ratio <= 1.50) return FOLDED_PEAK_ZONE_SPECS.Z6
  return FOLDED_PEAK_ZONE_SPECS.Z7
}

export type ResolvedWorkoutGateVisual = Readonly<{
  zoneId: GateZoneId
  color: string
  endColor: string
  isRamp: boolean
  phase: GatePhase
  label: string
}>

export function resolveWorkoutGateVisual(input: {
  nextKind: GateNextKind
  phase: GatePhase
  targetRatio: number | null
  rampEndRatio?: number
}): ResolvedWorkoutGateVisual | null {
  if (input.nextKind === 'unknown') return null
  if (input.nextKind === 'end' || input.phase === 'complete') {
    return {
      zoneId: 'END',
      color: FOLDED_PEAK_ZONE_SPECS.END.color,
      endColor: FOLDED_PEAK_ZONE_SPECS.END.color,
      isRamp: false,
      phase: 'complete',
      label: 'END'
    }
  }
  if (input.nextKind === 'free' || input.phase === 'free') {
    return {
      zoneId: 'FREE',
      color: FOLDED_PEAK_ZONE_SPECS.FREE.color,
      endColor: FOLDED_PEAK_ZONE_SPECS.FREE.color,
      isRamp: false,
      phase: 'free',
      label: 'FREE'
    }
  }
  if (input.targetRatio === null || !Number.isFinite(input.targetRatio) || input.targetRatio < 0) {
    return null
  }
  const startZone = classifyGatePowerZone(input.targetRatio)
  const hasRamp =
    typeof input.rampEndRatio === 'number' &&
    Number.isFinite(input.rampEndRatio) &&
    input.rampEndRatio >= 0 &&
    Math.abs(input.rampEndRatio - input.targetRatio) > 0.005
  const endZone = hasRamp ? classifyGatePowerZone(input.rampEndRatio!) : startZone
  const label =
    input.phase === 'warmup'
      ? 'WARMUP'
      : input.phase === 'cooldown'
        ? 'COOL DOWN'
        : input.phase === 'unknown'
          ? startZone.id
          : `${startZone.id} ${startZone.tag}`
  return {
    zoneId: startZone.id,
    color: startZone.color,
    endColor: endZone.color,
    isRamp: hasRamp && endZone.color !== startZone.color,
    phase: input.phase,
    label
  }
}

export function resolveDesktopWorkoutGateStep(
  workout: WorkoutDefinition | null | undefined,
  stepIndex: number,
  stepDurationS: number,
  remainingS: number,
  intensityPercent = 100
): Omit<GateStepMessage, 'v' | 'type' | 'sessionEpoch' | 'seq' | 'poseSeq' | 'ageMs' | 'workoutRevision' | 'running'> | null {
  if (!workout || !Array.isArray(workout.steps) || workout.steps.length === 0) return null
  if (!Number.isInteger(stepIndex) || stepIndex < 0 || stepIndex >= workout.steps.length) return null
  if (!Number.isFinite(stepDurationS) || stepDurationS <= 0 || !Number.isFinite(remainingS) || remainingS < 0) {
    return null
  }
  const scale = Number.isFinite(intensityPercent) && intensityPercent > 0 ? intensityPercent / 100 : 1
  const next = workout.steps[stepIndex + 1]
  if (!next) {
    return {
      stepOrdinal: stepIndex,
      occurrence: 0,
      durationMs: Math.round(stepDurationS * 1000),
      remainingMs: Math.round(Math.min(remainingS, stepDurationS) * 1000),
      nextKind: 'end',
      phase: 'complete',
      targetRatio: null
    }
  }
  const power = next.powerTarget
  const isFree = next.controlModePreset === 'FREE_RIDE' || !power
  if (isFree) {
    return {
      stepOrdinal: stepIndex,
      occurrence: 0,
      durationMs: Math.round(stepDurationS * 1000),
      remainingMs: Math.round(Math.min(remainingS, stepDurationS) * 1000),
      nextKind: 'free',
      phase: 'free',
      targetRatio: null
    }
  }
  const startRaw = power.shape === 'RAMP' ? power.start : power.value
  const endRaw = power.shape === 'RAMP' ? power.end : power.value
  const startRatio = Math.max(0, startRaw * scale)
  const endRatio = Math.max(0, endRaw * scale)
  const phase = inferWorkoutStepPhase(next.phase, next.name, stepIndex + 1, workout.steps.length, startRatio, endRatio)
  return {
    stepOrdinal: stepIndex,
    occurrence: 0,
    durationMs: Math.round(stepDurationS * 1000),
    remainingMs: Math.round(Math.min(remainingS, stepDurationS) * 1000),
    nextKind: 'target',
    phase,
    targetRatio: startRatio,
    ...(Math.abs(endRatio - startRatio) > 0.005 ? { rampEndRatio: endRatio } : {})
  }
}

export function inferWorkoutStepPhase(
  kind: string | undefined,
  name: string | undefined,
  index: number,
  total: number,
  startRatio: number,
  endRatio: number
): GatePhase {
  const k = (kind ?? '').trim().toLowerCase()
  const n = (name ?? '').trim().toLowerCase()
  if (k.includes('warm') || n.includes('warm') || n.includes('热身')) return 'warmup'
  if (k.includes('cool') || n.includes('cool') || n.includes('冷身') || n.includes('放松')) return 'cooldown'
  if (k.includes('free') || n.includes('free') || n.includes('自由')) return 'free'
  if (k.includes('recover') || k.includes('rest') || n.includes('recover') || n.includes('rest') || n.includes('恢复')) {
    return 'recovery'
  }
  if (k.includes('work') || k.includes('interval') || k.includes('steady') || k.includes('ramp')) {
    if (index === 0 && endRatio > startRatio + 0.05) return 'warmup'
    if (index === total - 1 && endRatio < startRatio - 0.05) return 'cooldown'
    return startRatio <= 0.62 && endRatio <= 0.62 ? 'recovery' : 'work'
  }
  if (index === 0 && endRatio > startRatio + 0.05) return 'warmup'
  if (index === total - 1 && endRatio < startRatio - 0.05) return 'cooldown'
  return startRatio <= 0.62 && endRatio <= 0.62 ? 'recovery' : 'work'
}

// ---------------------------------------------------------------------------
// 3. Segment Gate Placement, Chord Orientation & Visibility (§2)
// ---------------------------------------------------------------------------

export type SegmentGateKind = 'start' | 'split' | 'finish'

export type ScheduledSegmentGate = Readonly<{
  key: string
  kind: SegmentGateKind
  index: number
  label: string
  sMeters: number
  worldMeters: number
}>

export type GateFrameBasis = Readonly<{
  position: Vec3
  forward: Vec3   // horizontal unit forward F
  right: Vec3     // F x worldUp (rider right)
  up: Vec3        // strictly (0, 1, 0) gravity vertical
  grade: number
  widthMeters: number
}>

const MAX_CHORD_DEVIATION_COS = Math.cos((5 * Math.PI) / 180)

/**
 * Computes exact gravity-vertical gate basis using symmetric horizontal chord (§2):
 * delta = clamp(0.10 / max(|curvature|, 0.001), 0.5, 2.0); falls back to horizontal
 * tangent if degenerate or chord deviates > 5 deg from station tangent.
 */
export function computeGateBasis(route: SceneRoute, sMeters: number): GateFrameBasis {
  const sample = route.sample(sMeters)
  const [tx, , tz] = sample.tangent
  const th = Math.hypot(tx, tz)
  const tanFx = th > 1e-6 ? tx / th : 0
  const tanFz = th > 1e-6 ? tz / th : 1

  const k = Math.max(Math.abs(sample.curvature || 0), 0.001)
  const delta = Math.max(0.5, Math.min(2.0, 0.10 / k))
  const sA = route.closedLoop ? wrap(sMeters - delta, route.totalLengthMeters) : Math.max(0, sMeters - delta)
  const sB = route.closedLoop
    ? wrap(sMeters + delta, route.totalLengthMeters)
    : Math.min(route.totalLengthMeters, sMeters + delta)

  let fx = tanFx
  let fz = tanFz
  if (Math.abs(sB - sA) >= 0.25) {
    const pA = route.sample(sA).position
    const pB = route.sample(sB).position
    const cx = pB[0] - pA[0]
    const cz = pB[2] - pA[2]
    const ch = Math.hypot(cx, cz)
    if (ch > 1e-4) {
      const cfx = cx / ch
      const cfz = cz / ch
      const dot = cfx * tanFx + cfz * tanFz
      if (dot >= MAX_CHORD_DEVIATION_COS) {
        fx = cfx
        fz = cfz
      }
    }
  }

  // R = F x (0, 1, 0) = (-fz, 0, fx) -> rider right in Three.js RH coordinates
  const rx = -fz
  const rz = fx
  return {
    position: sample.position,
    forward: [fx, 0, fz],
    right: [rx, 0, rz],
    up: [0, 1, 0],
    grade: sample.visualGrade,
    widthMeters: Math.max(6.4, sample.widthMeters || 7.0)
  }
}

const emptyPlan: readonly ScheduledSegmentGate[] = Object.freeze([])
// 路线和协议计划均按快照发布。只缓存静态门位，里程与掉头裁剪仍逐帧计算。
const segmentPlans = new WeakMap<SceneRoute, {
  plan: GatePlanMessage | null
  gates: readonly ScheduledSegmentGate[]
}>()

export function buildSegmentGatePlan(
  route: SceneRoute,
  plan?: GatePlanMessage | null
): readonly ScheduledSegmentGate[] {
  if (route.closedLoop) return emptyPlan
  const cached = segmentPlans.get(route)
  if (cached && cached.plan === (plan ?? null)) return cached.gates
  const sessionEpoch = plan?.sessionEpoch ?? 'local'
  const routeRevision = plan?.routeRevision ?? route.routeId
  const leg = plan?.leg ?? 0
  const effort = plan?.effort ?? 1
  const toWorld = (s: number) => (route.world ? route.world.toWorld(s) : s)

  const planMatchesRoute =
    plan &&
    Number.isFinite(plan.startM) &&
    Number.isFinite(plan.endM) &&
    plan.startM >= 0 &&
    plan.endM > plan.startM &&
    plan.endM <= route.totalLengthMeters + 1.0

  const startM = planMatchesRoute ? plan.startM : route.segmentStartMeters
  const endM = planMatchesRoute ? plan.endM : route.segmentEndMeters

  const out: ScheduledSegmentGate[] = [
    {
      key: `${sessionEpoch}:${routeRevision}:${leg}:${effort}:start:0`,
      kind: 'start',
      index: 0,
      label: 'START',
      sMeters: startM,
      worldMeters: toWorld(startM)
    },
    {
      key: `${sessionEpoch}:${routeRevision}:${leg}:${effort}:finish:0`,
      kind: 'finish',
      index: 0,
      label: 'FINISH',
      sMeters: endM,
      worldMeters: toWorld(endM)
    }
  ]

  // Split gates: strictly monotonic intermediate sector boundaries (entering S2, S3, ...), never duplicating FINISH.
  const splitStations: number[] = []
  if (planMatchesRoute && plan.sectorEndsM.length > 1) {
    let prev = startM
    for (let i = 0; i < plan.sectorEndsM.length - 1; i++) {
      const s = plan.sectorEndsM[i]
      if (Number.isFinite(s) && s > prev + 1 && s < endM - 1) {
        splitStations.push(s)
        prev = s
      }
    }
  } else if (route.sectors.length > 1) {
    let prev = startM
    for (const sector of route.sectors) {
      if (!sector.index || sector.index <= 0) continue
      const s = sector.startMeters
      if (Number.isFinite(s) && s > prev + 1 && s < endM - 1) {
        splitStations.push(s)
        prev = s
      }
    }
  }

  for (let i = 0; i < splitStations.length; i++) {
    const s = splitStations[i]
    const splitNumber = i + 2
    out.push({
      key: `${sessionEpoch}:${routeRevision}:${leg}:${effort}:split:${splitNumber}`,
      kind: 'split',
      index: splitNumber,
      label: `S${splitNumber}`,
      sMeters: s,
      worldMeters: toWorld(s)
    })
  }

  for (const gate of out) Object.freeze(gate)
  const gates = Object.freeze(out)
  segmentPlans.set(route, { plan: plan ?? null, gates })
  return gates
}

export const SEGMENT_GATE_LOOKAHEAD_M = 150
export const SEGMENT_GATE_BEHIND_M = 12
export const TURNAROUND_CLEARANCE_M = 18

export function isSegmentGateVisible(
  gateS: number,
  riderS: number,
  turnaroundMeters?: number | null,
  kind: SegmentGateKind = 'split',
  periodicLoopSpanM?: number | null
): boolean {
  if (
    kind === 'split' &&
    typeof turnaroundMeters === 'number' &&
    Number.isFinite(turnaroundMeters) &&
    Math.abs(gateS - turnaroundMeters) <= TURNAROUND_CLEARANCE_M
  ) {
    return false
  }
  const delta = gateS - riderS
  if (delta <= SEGMENT_GATE_LOOKAHEAD_M && delta >= -SEGMENT_GATE_BEHIND_M) {
    return true
  }
  if (typeof periodicLoopSpanM === 'number' && Number.isFinite(periodicLoopSpanM) && periodicLoopSpanM > 300) {
    const wrapped = ((delta % periodicLoopSpanM) + periodicLoopSpanM) % periodicLoopSpanM
    if (wrapped <= SEGMENT_GATE_LOOKAHEAD_M || wrapped >= periodicLoopSpanM - SEGMENT_GATE_BEHIND_M) {
      return true
    }
  }
  return false
}

export function nearestSegmentGateDistanceM(
  riderS: number,
  segmentGates: readonly ScheduledSegmentGate[]
): number {
  let nearest = Infinity
  for (const gate of segmentGates) {
    const dist = Math.abs(gate.sMeters - riderS)
    if (dist < nearest) nearest = dist
  }
  return nearest
}

// ---------------------------------------------------------------------------
// 4. Two-Stage Relative Lock-Distance Workout Gate Solver (§3)
// ---------------------------------------------------------------------------

export const WORKOUT_CONFLICT_DEMOTE_M = 35
export const WORKOUT_CONFLICT_RECOVER_M = 40
export const WORKOUT_CONFLICT_RECOVER_SEC = 0.5
export const WORKOUT_PULSE_DURATION_SEC = 0.22
export const WORKOUT_PULSE_AMPLITUDE = 0.12

export type WorkoutGateRenderMode = 'hidden' | 'full' | 'road'

export type WorkoutGateSolverInput = Readonly<{
  dt: number
  nowSec: number
  speedMps: number
  unwrappedRideM: number
  riderS: number
  routeLengthM: number
  closedLoop: boolean
  paused: boolean
  step: GateStepMessage | null
  sampleAgeSec: number
  nearestSegmentGateDistM: number
  reducedMotionOrLow: boolean
}>

export type WorkoutGateOutput = Readonly<{
  visible: boolean
  mode: WorkoutGateRenderMode
  distanceM: number
  routeS: number
  remainingSec: number
  locked: boolean
  pulseGain: number
  visual: ResolvedWorkoutGateVisual | null
}>

export class WorkoutGateLockSolver {
  private activeKey = ''
  private vf = 0
  private hasVf = false
  private dPrev: number | null = null
  private rPrev: number | null = null
  private rClock: number | null = null
  private lastReportedRemSec: number | null = null
  private gateUnwrappedS: number | null = null
  private gateDriftVel = 0
  private dLock: number | null = null
  private rLock: number | null = null
  private forcedRoadOnly = false
  private zeroHoldSec = 0
  private resumeHoldSec = 0
  private frozenAtZero = false
  private frozenRouteS: number | null = null
  private zeroHoldAtZeroSec = 0
  private lastExitTimeSec = -Infinity
  private lastExitRideM = -Infinity
  private conflictRoadOnly = false
  private conflictClearSec = 0
  private lastUnwrappedRideM: number | null = null
  private lastTransitionId = ''
  private pulseElapsedSec: number | null = null
  private pausedState: { routeS: number; distanceM: number; mode: WorkoutGateRenderMode; visual: ResolvedWorkoutGateVisual | null } | null = null

  reset(): void {
    this.activeKey = ''
    this.vf = 0
    this.hasVf = false
    this.dPrev = null
    this.rPrev = null
    this.rClock = null
    this.lastReportedRemSec = null
    this.gateUnwrappedS = null
    this.gateDriftVel = 0
    this.dLock = null
    this.rLock = null
    this.forcedRoadOnly = false
    this.zeroHoldSec = 0
    this.resumeHoldSec = 0
    this.frozenAtZero = false
    this.frozenRouteS = null
    this.zeroHoldAtZeroSec = 0
    this.lastExitTimeSec = -Infinity
    this.lastExitRideM = -Infinity
    this.conflictRoadOnly = false
    this.conflictClearSec = 0
    this.lastUnwrappedRideM = null
    this.lastTransitionId = ''
    this.pulseElapsedSec = null
    this.pausedState = null
  }

  private clearActiveGate(nowSec: number, unwrappedRideM: number, recordExit: boolean): void {
    if (recordExit && this.dPrev !== null) {
      this.lastExitTimeSec = nowSec
      this.lastExitRideM = unwrappedRideM
    }
    this.dPrev = null
    this.rPrev = null
    this.rClock = null
    this.lastReportedRemSec = null
    this.gateUnwrappedS = null
    this.gateDriftVel = 0
    this.dLock = null
    this.rLock = null
    this.forcedRoadOnly = false
    this.frozenRouteS = null
    this.zeroHoldAtZeroSec = 0
    this.pausedState = null
  }

  private stepPulse(dt: number, step: GateStepMessage | null, reducedMotionOrLow: boolean): number {
    if (
      step?.transitionId &&
      step.transitionId !== this.lastTransitionId
    ) {
      this.lastTransitionId = step.transitionId
      if (step.cause === 'advance' && !reducedMotionOrLow && !this.frozenAtZero) {
        this.pulseElapsedSec = 0
      } else {
        this.pulseElapsedSec = null
      }
    }
    if (this.pulseElapsedSec === null || reducedMotionOrLow) {
      this.pulseElapsedSec = null
      return 1
    }
    const t = this.pulseElapsedSec
    this.pulseElapsedSec += Math.max(0, dt)
    if (t >= WORKOUT_PULSE_DURATION_SEC) {
      this.pulseElapsedSec = null
      return 1
    }
    const s = Math.sin((Math.PI * t) / WORKOUT_PULSE_DURATION_SEC)
    return 1 + WORKOUT_PULSE_AMPLITUDE * s * s
  }

  update(input: WorkoutGateSolverInput): WorkoutGateOutput {
    const dt = Math.max(0, Math.min(input.dt, 1.0))
    const v = Math.max(0, Math.min(32, Number.isFinite(input.speedMps) ? input.speedMps : 0))
    const deltaRideM =
      this.lastUnwrappedRideM === null ? 0 : Math.max(0, input.unwrappedRideM - this.lastUnwrappedRideM)
    this.lastUnwrappedRideM = input.unwrappedRideM

    const step = input.step
    const pulseGain = this.stepPulse(dt, step, input.reducedMotionOrLow)

    if (!step) {
      this.clearActiveGate(input.nowSec, input.unwrappedRideM, false)
      return {
        visible: false, mode: 'hidden', distanceM: 0, routeS: input.riderS,
        remainingSec: 0, locked: false, pulseGain: 1, visual: null
      }
    }

    const visual = resolveWorkoutGateVisual({
      nextKind: step.nextKind,
      phase: step.phase,
      targetRatio: step.targetRatio,
      rampEndRatio: step.rampEndRatio
    })
    const key = `${step.sessionEpoch}:${step.workoutRevision}:${step.stepOrdinal}:${step.occurrence}`

    // Step changed: consume previous anchor silently without replaying
    if (key !== this.activeKey) {
      const hadGate = this.dPrev !== null
      this.activeKey = key
      this.clearActiveGate(input.nowSec, input.unwrappedRideM, hadGate)
    }

    // Paused / waiting: keep world position and clock frozen
    if (input.paused || !step.running) {
      if (this.pausedState && visual) {
        return {
          visible: true,
          mode: this.pausedState.mode,
          distanceM: this.pausedState.distanceM,
          routeS: this.pausedState.routeS,
          remainingSec: this.rPrev ?? 0,
          locked: this.dLock !== null,
          pulseGain: 1,
          visual
        }
      }
      if (this.dPrev !== null && visual) {
        const routeS = this.projectAhead(input.riderS, this.dPrev, input.routeLengthM, input.closedLoop)
        const mode: WorkoutGateRenderMode = this.forcedRoadOnly || this.conflictRoadOnly ? 'road' : 'full'
        this.pausedState = { routeS, distanceM: this.dPrev, mode, visual }
        return {
          visible: true, mode, distanceM: this.dPrev, routeS,
          remainingSec: this.rPrev ?? 0, locked: this.dLock !== null, pulseGain: 1, visual
        }
      }
      return {
        visible: false, mode: 'hidden', distanceM: 0, routeS: input.riderS,
        remainingSec: 0, locked: false, pulseGain: 1, visual: null
      }
    }
    this.pausedState = null

    // Sample expired > 500ms: withdraw prediction
    if (!Number.isFinite(input.sampleAgeSec) || input.sampleAgeSec > 0.5) {
      this.clearActiveGate(input.nowSec, input.unwrappedRideM, false)
      return {
        visible: false, mode: 'hidden', distanceM: 0, routeS: input.riderS,
        remainingSec: 0, locked: false, pulseGain: 1, visual: null
      }
    }

    const durationSec = step.durationMs / 1000
    const rawR = Math.max(0, step.remainingMs / 1000 - Math.max(0, input.sampleAgeSec))
    const preview = Math.min(12, durationSec * 0.45)

    // Unknown visual, short interval (<6s), or outside preview window
    if (!visual || durationSec < 6 || rawR > preview) {
      this.clearActiveGate(input.nowSec, input.unwrappedRideM, false)
      return {
        visible: false, mode: 'hidden', distanceM: 0, routeS: input.riderS,
        remainingSec: rawR, locked: false, pulseGain: 1, visual: null
      }
    }

    // Zero-speed freeze & recovery hysteresis (<=0.05 for 250ms freeze, 500ms road-only, >=0.30 for 200ms resume)
    if (v <= 0.05) {
      this.zeroHoldSec += dt
      this.resumeHoldSec = 0
      if (this.zeroHoldSec >= 0.25) {
        this.frozenAtZero = true
      }
      if (this.frozenAtZero) {
        const mode: WorkoutGateRenderMode = this.zeroHoldSec >= 0.5 ? 'road' : (this.forcedRoadOnly ? 'road' : 'full')
        const dist = this.dPrev ?? 0
        const routeS = this.frozenRouteS ?? this.projectAhead(input.riderS, dist, input.routeLengthM, input.closedLoop)
        this.frozenRouteS = routeS
        return {
          visible: this.dPrev !== null,
          mode: this.dPrev !== null ? mode : 'hidden',
          distanceM: dist,
          routeS,
          remainingSec: this.rPrev ?? rawR,
          locked: this.dLock !== null,
          pulseGain: 1,
          visual
        }
      }
    } else {
      this.zeroHoldSec = 0
      if (this.frozenAtZero) {
        if (v >= 0.30) {
          this.resumeHoldSec += dt
          if (this.resumeHoldSec >= 0.20) {
            this.frozenAtZero = false
            this.frozenRouteS = null
            // Re-sample as road-only if < 3s remaining
            if (rawR < 3) this.forcedRoadOnly = true
            this.dLock = null
            this.rLock = null
          }
        } else {
          this.resumeHoldSec = 0
        }
        if (this.frozenAtZero) {
          const dist = this.dPrev ?? 0
          const routeS = this.frozenRouteS ?? this.projectAhead(input.riderS, dist, input.routeLengthM, input.closedLoop)
          return {
            visible: this.dPrev !== null,
            mode: this.dPrev !== null ? 'road' : 'hidden',
            distanceM: dist,
            routeS,
            remainingSec: this.rPrev ?? rawR,
            locked: this.dLock !== null,
            pulseGain: 1,
            visual
          }
        }
      }
    }

    // Continuous sub-second monotonic countdown clock: eliminates 1Hz/20Hz stair-step jitter.
    // Drop frame (>250ms) or large rollback (>0.35s) collapses to ground strip and re-samples.
    const reportedRemSec = Math.max(0, step.remainingMs / 1000)
    const reportedChanged =
      this.lastReportedRemSec === null || Math.abs(reportedRemSec - this.lastReportedRemSec) > 1e-4
    let r: number
    if (this.rClock === null) {
      r = rawR
      this.rClock = r
    } else if (dt > 0.25 || (reportedChanged && rawR - this.rClock > 0.35)) {
      this.forcedRoadOnly = true
      this.dLock = null
      this.rLock = null
      this.dPrev = null
      this.gateUnwrappedS = null
      this.gateDriftVel = 0
      r = rawR
      this.rClock = r
    } else {
      // Advance internal clock smoothly every frame by dt
      let nextClock = Math.max(0, this.rClock - dt)
      if (rawR <= 1e-6) {
        nextClock = 0
      } else if (reportedChanged) {
        // Fresh authoritative tick: softly steer internal clock only downward or within tiny skew
        // without reversing monotonically or re-introducing 1Hz quantization sawtooth.
        const err = rawR - nextClock
        if (err < -0.02) {
          // Authoritative remaining time is ahead (smaller) -> smoothly catch up
          const catchUp = Math.min(-err, Math.max(0.02, 0.5 * dt + Math.abs(err) * 0.25))
          nextClock = Math.max(rawR, nextClock - catchUp)
        } else if (err > 0.08 && err <= 0.35) {
          // Authoritative tick is slightly larger than our predicted clock (e.g. slight host lag):
          // slow down our tick rate slightly rather than jumping backward.
          nextClock = Math.min(this.rClock, nextClock + Math.min(err * 0.15, 0.3 * dt))
        }
      }
      r = Math.min(this.rPrev ?? nextClock, nextClock)
      this.rClock = r
    }
    this.lastReportedRemSec = reportedRemSec
    this.rPrev = r

    // Cooldown between consecutive workout gates: 1.2s AND 8m forward
    const cooldownActive =
      input.nowSec - this.lastExitTimeSec < 1.2 ||
      input.unwrappedRideM - this.lastExitRideM < 8.0
    if (cooldownActive && this.dPrev === null) {
      this.forcedRoadOnly = true
    }

    // Segment gate conflict check: <35m -> road only; recover >40m for 0.5s (never re-elevate during lock!)
    if (input.nearestSegmentGateDistM < WORKOUT_CONFLICT_DEMOTE_M) {
      this.conflictRoadOnly = true
      this.conflictClearSec = 0
    } else if (this.conflictRoadOnly) {
      if (input.nearestSegmentGateDistM > WORKOUT_CONFLICT_RECOVER_M && this.dLock === null) {
        this.conflictClearSec += dt
        if (this.conflictClearSec >= WORKOUT_CONFLICT_RECOVER_SEC) {
          this.conflictRoadOnly = false
        }
      } else {
        this.conflictClearSec = 0
      }
    }

    // Zero remaining time: hold at 0m for at most 100ms awaiting authoritative transition
    if (r <= 1e-6) {
      this.zeroHoldAtZeroSec += dt
      if (this.zeroHoldAtZeroSec > 0.10) {
        return {
          visible: false, mode: 'hidden', distanceM: 0, routeS: input.riderS,
          remainingSec: 0, locked: this.dLock !== null, pulseGain, visual
        }
      }
      this.dPrev = 0
      return {
        visible: true,
        mode: this.forcedRoadOnly || this.conflictRoadOnly ? 'road' : 'full',
        distanceM: 0,
        routeS: input.riderS,
        remainingSec: 0,
        locked: this.dLock !== null,
        pulseGain,
        visual
      }
    }
    this.zeroHoldAtZeroSec = 0

    // Strong low-pass speed filter: vf = v on first frame, then 2.5s time constant to suppress trainer power/speed ripple
    if (!this.hasVf) {
      this.vf = v
      this.hasVf = true
    } else if (dt > 0) {
      this.vf += (v - this.vf) * (1 - Math.exp(-dt / 2.5))
    }

    // World-coordinate critically damped anchor: keeps gate bolted to asphalt under steady/noisy pace
    // and smoothly drifts without high-frequency reversal when pace genuinely changes.
    let d: number
    if (this.dPrev === null || this.gateUnwrappedS === null) {
      d = Math.min(96, this.vf * r)
      this.gateUnwrappedS = input.unwrappedRideM + d
      this.gateDriftVel = 0
    } else if (this.dLock === null) {
      const targetWorldS = input.unwrappedRideM + Math.min(96, this.vf * r)
      const worldErr = targetWorldS - this.gateUnwrappedS
      const deadbandM = 0.35
      const effErr =
        Math.abs(worldErr) <= deadbandM
          ? 0
          : Math.sign(worldErr) * (Math.abs(worldErr) - deadbandM)

      if (dt > 0) {
        const omega = 0.9
        const maxAccel = 1.8
        const maxVel = 1.4
        const rawAccel = omega * omega * effErr - 2 * omega * this.gateDriftVel
        const accel = Math.max(-maxAccel, Math.min(maxAccel, rawAccel))
        this.gateDriftVel = Math.max(-maxVel, Math.min(maxVel, this.gateDriftVel + accel * dt))
        if (effErr === 0 && Math.abs(this.gateDriftVel) < 0.015) {
          this.gateDriftVel = 0
        }
        this.gateUnwrappedS += this.gateDriftVel * dt
      }

      const rawD = this.gateUnwrappedS - input.unwrappedRideM
      const minD = Math.min(this.dPrev, 0.6 * r)
      const maxD = Math.min(96, this.dPrev)
      d = Math.max(minD, Math.min(maxD, rawD))
      this.gateUnwrappedS = input.unwrappedRideM + d
    } else {
      // Stage 2 Lock (r <= 3s): smooth world-space convergence onto locked arrival curve
      // driven by continuous sub-second rClock, landing accurately at 0.00m when r = 0.
      const lockedD = (this.dLock * r) / this.rLock!
      const targetWorldS = input.unwrappedRideM + lockedD
      if (dt > 0 && r > 0.25) {
        const worldErr = targetWorldS - this.gateUnwrappedS
        const blend = 1 - Math.exp(-dt / 0.35)
        const maxStep = 1.2 * dt
        const step = Math.max(-maxStep, Math.min(maxStep, worldErr * blend))
        this.gateUnwrappedS += step
      } else {
        this.gateUnwrappedS = targetWorldS
      }
      const rawD = this.gateUnwrappedS - input.unwrappedRideM
      // Ensure non-increasing distance and exact arrival as r -> 0
      d = Math.max(0, Math.min(this.dPrev, r <= 0.25 ? lockedD : rawD))
      this.gateUnwrappedS = input.unwrappedRideM + d
      this.gateDriftVel = 0
    }

    // Lock relative distance curve at r <= 3s
    if (this.dLock === null && r <= 3.0) {
      this.dLock = d
      this.rLock = r
      this.gateDriftVel = 0
    }

    // Speed mismatch guard during lock
    let speedGuardDemoted = false
    if (this.dLock !== null && this.rLock !== null && this.rLock > 1e-4) {
      const lockSpeed = this.dLock / this.rLock
      if (lockSpeed > 16 || Math.abs(lockSpeed - v) > 6) {
        speedGuardDemoted = true
      }
    }

    this.dPrev = d
    const mode: WorkoutGateRenderMode =
      this.forcedRoadOnly || this.conflictRoadOnly || speedGuardDemoted ? 'road' : 'full'
    const routeS = this.projectAhead(input.riderS, d, input.routeLengthM, input.closedLoop)
    return {
      visible: true,
      mode,
      distanceM: d,
      routeS,
      remainingSec: r,
      locked: this.dLock !== null,
      pulseGain,
      visual
    }
  }

  private projectAhead(riderS: number, d: number, lengthM: number, closedLoop: boolean): number {
    if (closedLoop) return wrap(riderS + d, lengthM)
    return Math.max(0, Math.min(lengthM, riderS + d))
  }
}

// ---------------------------------------------------------------------------
// 5. Top HUD Safe-Zone Projection Math (§4)
// ---------------------------------------------------------------------------

export type HudProjectionCameraParams = Readonly<{
  heightPx: number
  fovYDeg: number
  eyeY: number
  backOffset: number
  pitchRad: number
  bottomFraction: number
  isCockpit: boolean
}>

export function projectGatePointTopPx(
  pointY: number,
  pointZ: number,
  distanceM: number,
  cam: HudProjectionCameraParams
): number {
  const offset = cam.isCockpit
    ? 0
    : Math.round(cam.heightPx * Math.max(0, Math.min(0.36, cam.bottomFraction)) * 0.8)
  const denom = Math.max(0.25, distanceM + cam.backOffset + pointZ)
  const angle = Math.atan2(pointY - cam.eyeY, denom) - cam.pitchRad
  const tanHalfFov = Math.tan(((cam.fovYDeg * Math.PI) / 180) / 2)
  return cam.heightPx / 2 - offset - (cam.heightPx * Math.tan(angle)) / (2 * tanHalfFov)
}
