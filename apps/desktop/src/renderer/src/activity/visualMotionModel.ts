import type { WorkoutDefinition } from '../../../shared/contracts'
import { liveMetric, type ActivityTelemetryFrame } from './telemetryStore'
import { getFtpZone, type FtpZone } from '../workoutZones'
import { wrap, type RouteSample } from './routeModel'

type Route = { totalLengthMeters: number; closedLoop?: boolean; sample(s: number): { curvature: number; visualGrade: number } }
// null is a known final step; undefined means the workout is not available.
export type NextStage = { targetRatio: number | null } | null | undefined
export function workoutNextStage(workout: WorkoutDefinition | null, index: number): NextStage {
  if (!workout?.steps[index]) return undefined
  const next = workout.steps[index + 1]
  if (!next) return null
  const target = next.powerTarget
  return { targetRatio: next.controlModePreset === 'FREE_RIDE' || !target
    ? null : target.shape === 'RAMP' ? target.start : target.value }
}
export type Arch = { kind: 'zone' | 'free' | 'finish'; zone?: FtpZone; distance: number; routeS: number }
export type Motion = {
  s: number; v: number; rpm: number; crank: number; wheel: number; lean: number
  scenic?: { reversed: boolean; turnElapsed?: number; portalWarped?: boolean };
  virtualDistance?: number; anchorAge?: number; routeOffset?: number
  anchorDistance?: number; anchorSpeedMps?: number
  phaseCorrectionMps?: number
  frameSeq?: number; frameSessionId?: string | null
  arch: Arch | null; stepKey: string; frame: ActivityTelemetryFrame | null; frameAge: number
}
const tau = 2 * Math.PI
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n))
const ease = (from: number, to: number, dt: number, k: number) => from + (to - from) * -Math.expm1(-dt / k)
const predictionHorizon = .2
const maxCorrectionMps = .4
const maxCorrectionAcceleration = .6

export const TURNAROUND_SECONDS = 1.6
export const TURNAROUND_MARGIN_METERS = 60
export const RIDER_LANE_METERS = 1.45
export const TURNAROUND_EXIT_KMH = 3.6 * 3.6

export function turnaroundPose(center: RouteSample, progress: number): RouteSample & { turnLean: number } {
  const p = clamp(progress, 0, 1)
  const theta = Math.PI * p * p * (3 - 2 * p)
  const [tx, ty, tz] = center.tangent
  const h = Math.hypot(tx, tz), fx = tx / h, fz = tz / h
  const forward = 3.6 * (p === 1 ? 0 : Math.sin(theta))
  const side = RIDER_LANE_METERS * Math.cos(theta)
  const [cx, cy, cz] = center.position
  const along = 3.6 * Math.cos(theta), across = -RIDER_LANE_METERS * Math.sin(theta)
  const x = along * fx - across * fz, y = along * ty / h, z = along * fz + across * fx
  const horizontal = Math.hypot(x, z), length = Math.hypot(horizontal, y)
  return { ...center, position: [cx + forward * fx - side * fz, cy + forward * ty / h, cz + forward * fz + side * fx],
    tangent: [x / length, y / length, z / length],
    up: [-y * x / (length * horizontal), horizontal / length, -y * z / (length * horizontal)],
    turnLean: -.16 * Math.sin(theta) }
}

export function initialMotion(s = 0): Motion {
  return { s, v: 0, rpm: 0, crank: 0, wheel: 0, lean: 0, arch: null, stepKey: '', frame: null, frameAge: 0 }
}
export function estimateVisualSpeed(power: number, weight: number | undefined, grade: number): number {
  if (!Number.isFinite(power) || power <= 0) return 0
  const mass = (weight !== undefined && weight >= 30 && weight <= 200 ? weight : 70) + 8
  const resistance = mass * 9.81 * (.0045 + clamp(grade, -.065, .1))
  let lo = 0, hi = 32
  for (let i = 0; i < 17; i++) {
    const v = (lo + hi) / 2
    if (.195 * v ** 3 + resistance * v > power * .96) hi = v
    else lo = v
  }
  return (lo + hi) / 2
}

export function advanceMotion(before: Motion, frame: ActivityTelemetryFrame | null, dt: number,
  route: Route, next: NextStage, weightKg?: number, resync = false): Motion {
  const elapsed = Number.isFinite(dt) ? Math.max(dt, 0) : 0
  dt = Math.min(elapsed, .1)
  const frameSeq = frame?.snapshot.runtime?.sequence
  const frameSessionId = frame?.sessionId ?? null
  const sameFrame =
    before.frame === frame &&
    (frame === null || before.frameSeq === undefined || before.frameSeq === frameSeq)
  const frameAge = sameFrame ? before.frameAge + elapsed : 0
  const activity = frame?.snapshot.activity
  const running = activity?.state === 'running'
  const sensors = frame?.snapshot.telemetry
  const cadence = frameAge <= 2.5 && sensors?.cadence?.current === true ? liveMetric(sensors.cadence) : null
  const { visualGrade, curvature } = route.sample(before.s)
  let v: number, s: number
  let virtualDistance: number | undefined, anchorAge: number | undefined, routeOffset: number | undefined
  let anchorDistance: number | undefined, anchorSpeedMps: number | undefined
  let phaseCorrectionMps: number | undefined
  const segment = frame?.snapshot.segment_session
  const open = route.closedLoop === false
  const virtual = frame?.snapshot.virtual_kinematics
  if (virtual?.enabled) {
    const anchor = virtual.distance_meters
    anchorDistance = anchor
    anchorSpeedMps = virtual.speed_mps
    const prior = before.frame?.snapshot.virtual_kinematics
    const prevSessionId = before.frameSessionId !== undefined ? before.frameSessionId : (before.frame?.sessionId ?? null)
    const sameSession = before.frame !== null && frame !== null && prevSessionId === frameSessionId
    const prevAnchorDist = before.anchorDistance !== undefined ? before.anchorDistance : prior?.distance_meters
    const prevAnchorSpeed = before.anchorSpeedMps !== undefined ? before.anchorSpeedMps : prior?.speed_mps
    const previousAge = before.anchorAge ?? 0
    const sameAnchor = sameSession && prevAnchorDist === anchor && prevAnchorSpeed === virtual.speed_mps
    const age = sameAnchor ? previousAge + elapsed : 0
    anchorAge = age
    const moving = running && virtual.speed_mps > 0 && virtual.motion_state !== 'sensor_dropout_braking' &&
      virtual.motion_state !== 'stopped' && segment?.phase !== 'turnaround'
    if (open) routeOffset = virtual.route_s_meters - anchor
    const phaseJump = routeOffset !== undefined &&
      (before.routeOffset === undefined || Math.abs(routeOffset - before.routeOffset) > 1)
    v = running ? virtual.speed_mps : 0
    // The cumulative distance never wraps on a normal lap. A seek or route
    // change must not spend seconds converging at the correction speed.
    const seek = prevAnchorDist !== undefined && (prevAnchorDist - anchor > 1 ||
      anchor - prevAnchorDist > Math.max(2, Math.max(v, prevAnchorSpeed ?? 0) * (previousAge + elapsed + .15)))
    const snap = resync || elapsed > .25 || !sameSession || before.virtualDistance === undefined ||
      phaseJump || seek || before.phaseCorrectionMps === undefined
    if (!moving || snap) {
      virtualDistance = anchor
      s = virtual.route_s_meters
      if (moving) phaseCorrectionMps = 0
      if (snap) anchorAge = 0
    } else {
      const previous = before.virtualDistance ?? anchor
      if (!sameAnchor && previousAge + elapsed >= predictionHorizon) {
        // A delayed sample can still trail the last displayed prediction.
        virtualDistance = Math.max(previous, anchor)
        phaseCorrectionMps = 0
      } else {
        const step = sameAnchor ? Math.min(elapsed, Math.max(0, predictionHorizon - previousAge)) : elapsed
        const base = previous + v * step
        // Compare at the same display time. Exact cruise ticks need zero
        // correction. Filter only phase error, never the rider's speed.
        const error = anchor + v * Math.min(age, predictionHorizon) - base
        const target = clamp(error / 1.2, -maxCorrectionMps, maxCorrectionMps)
        const priorCorrection = before.phaseCorrectionMps ?? 0
        const limit = maxCorrectionAcceleration * step
        phaseCorrectionMps = clamp(ease(priorCorrection, target, step, .18),
          priorCorrection - limit, priorCorrection + limit)
        virtualDistance = clamp(base + phaseCorrectionMps * step, previous,
          Math.max(previous, anchor + v * predictionHorizon))
      }
      s = routeOffset === undefined ? wrap(virtualDistance, route.totalLengthMeters) : virtualDistance + routeOffset
    }
  } else {
    const speed = frameAge <= 2.5 ? liveMetric(sensors?.raw_trainer_speed ?? sensors?.speed) : null
    const power = frameAge <= 2.5 ? liveMetric(sensors?.power) : null
    const target = !running ? 0 : speed !== null && speed >= 0 ? speed / 3.6
      : power !== null ? estimateVisualSpeed(power, weightKg, visualGrade) : 0
    const smoothed = ease(before.v, target, dt, target > 0 ? .65 : 1.4)
    v = target === 0 && smoothed < .025 ? 0 : smoothed
    const distance = before.s + (before.v + v) * .5 * dt
    s = open ? distance : wrap(distance, route.totalLengthMeters)
  }
  if (segment?.turnaround_meters != null && (segment.phase === 'descent' || segment.phase === 'turnaround')) {
    // Prediction must not run past the entry point before Runtime starts the arc.
    s = Math.min(s, segment.turnaround_meters)
  }
  const allowPedalAnimation = running || !activity
  const smoothRpm = ease(before.rpm, allowPedalAnimation && cadence !== null && cadence >= 5 ? cadence : 0, dt, .34)
  const rpm = smoothRpm < .05 ? 0 : smoothRpm
  const step = activity?.step
  const stepKey = sameFrame ? before.stepKey
    : step ? JSON.stringify([frame?.sessionId, activity?.workout_id, step.id, step.index]) : ''
  const remaining = step ? Math.max(0, Math.min(step.remaining_seconds, step.duration_seconds) - frameAge) : Infinity
  let arch: Arch | null = null
  if (!open && activity?.state === 'paused' && before.stepKey === stepKey) arch = before.arch
  else if (!open && running && next !== undefined && remaining <= 15) {
    const distance = clamp(Math.max(v, 2.5) * remaining, 1.8 * clamp(remaining, 0, 1), 145)
    const style = next === null ? { kind: 'finish' as const } : next.targetRatio === null ? { kind: 'free' as const }
      : { kind: 'zone' as const, zone: getFtpZone(next.targetRatio) }
    arch = { ...style, distance, routeS: wrap(s + distance, route.totalLengthMeters) }
  }
  return { s, v, rpm, crank: wrap(before.crank + rpm / 60 * tau * dt, tau),
    wheel: wrap(before.wheel + (virtual?.enabled ? v / .34 : rpm / 60 * 2.8 * tau) * dt, tau),
    lean: ease(before.lean, clamp(Math.atan2(curvature * v * v, 9.81), -.19, .19), dt, .35),
    arch, stepKey, frame, frameAge, virtualDistance, anchorAge, phaseCorrectionMps,
    ...(frameSeq !== undefined ? { frameSeq } : {}),
    frameSessionId,
    ...(anchorDistance !== undefined ? { anchorDistance } : {}),
    ...(anchorSpeedMps !== undefined ? { anchorSpeedMps } : {}),
    ...(open ? { routeOffset } : {}) }
}
