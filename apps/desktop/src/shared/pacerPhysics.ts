import type { CanonicalSegmentDefinition } from './segmentContracts'

/** Fixed physics step duration (20 Hz). Mirrors `native/cyclekit-core/src/kinematics.rs`. */
export const DT = 0.05
/** Maximum virtual cycling speed cap (100 km/h). */
export const MAX_SPEED_MPS = 27.78
/** Default rolling resistance coefficient. */
export const CRR = 0.0040
/** Standard gravitational acceleration (m/s^2). */
export const GRAVITY = 9.80665
/** Upright / hoods aerodynamic drag area (m^2). */
export const HOODS = 0.32
/** Steep-descent supertuck aerodynamic drag area (m^2). */
export const TUCK = 0.24
/** Arc-length lookup table divisions for `alpine-lakeside`. */
export const ALPINE_LAKESIDE_DIVISIONS = 4096

/** Control points mirroring `SHAPE` in `native/cyclekit-core/src/kinematics.rs`. */
export const ALPINE_LAKESIDE_SHAPE: ReadonlyArray<readonly [number, number, number]> = [
  [724.0, 9.0, 680.0],
  [749.0, 10.0, 413.0],
  [836.0, 19.0, 165.0],
  [767.0, 33.0, -108.0],
  [430.0, 52.0, -395.0],
  [100.0, 86.0, -590.0],
  [-240.0, 93.0, -637.0],
  [-542.0, 72.0, -500.0],
  [-741.0, 43.0, -206.0],
  [-783.0, 31.0, 161.0],
  [-695.0, 25.0, 472.0],
  [-503.0, 20.0, 696.0],
  [-207.0, 19.0, 837.0],
  [168.0, 12.0, 874.0],
  [495.0, 10.0, 854.0],
  [663.0, 9.0, 795.0]
]

export type PacerProfileSample = {
  altitudeMeters: number
  gradeRatio: number
}

export type PacerSampleFn = (sMeters: number) => PacerProfileSample

export type SegmentProfileSource = Pick<CanonicalSegmentDefinition, 'trackBounds' | 'profileGrid'>

export type PacerKinematicsState = {
  readonly riderWeightKg: number
  readonly totalMass: number
  readonly effectiveMass: number
  readonly tractionLimit: number
  readonly speedMps: number
  readonly distanceMeters: number
  readonly cda: number
  readonly tuckSteps: number
  readonly tucked: boolean
  readonly totalAscentMeters: number
  readonly totalDescentMeters: number
  readonly elevationExtreme: number
  readonly elevationDirection: -1 | 0 | 1
}

function remEuclid(value: number, modulus: number): number {
  return ((value % modulus) + modulus) % modulus
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function alpineKnot(index: number): [number, number, number] {
  const idx = remEuclid(index, ALPINE_LAKESIDE_SHAPE.length)
  const [x, y, z] = ALPINE_LAKESIDE_SHAPE[idx]
  return [x * 1.21, y, z * 1.21]
}

function evalAxis(ak: number, bk: number, ck: number, dk: number, u: number): number {
  const p = -ak + ck
  const q = 2.0 * ak - 5.0 * bk + 4.0 * ck - dk
  const r = -ak + 3.0 * bk - 3.0 * ck + dk
  return bk + (p * u + q * u * u + r * u * u * u) / 2.0
}

function evaluateAlpineSpline(t: number): [number, number, number] {
  const i = Math.floor(t)
  const u = t - i
  const a = alpineKnot(i - 1)
  const b = alpineKnot(i)
  const c = alpineKnot(i + 1)
  const d = alpineKnot(i + 2)
  return [
    evalAxis(a[0], b[0], c[0], d[0], u),
    evalAxis(a[1], b[1], c[1], d[1], u),
    evalAxis(a[2], b[2], c[2], d[2], u)
  ]
}

function dist3(a: [number, number, number], b: [number, number, number]): number {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const dz = b[2] - a[2]
  return Math.hypot(Math.hypot(dx, dy), dz)
}

type AlpineLut = {
  readonly arc: Float64Array
  readonly totalLengthMeters: number
}

let cachedAlpineLut: AlpineLut | null = null

function getAlpineLut(): AlpineLut {
  if (cachedAlpineLut) return cachedAlpineLut
  const arc = new Float64Array(ALPINE_LAKESIDE_DIVISIONS + 1)
  arc[0] = 0.0
  let previous = evaluateAlpineSpline(0.0)
  const knotCount = ALPINE_LAKESIDE_SHAPE.length
  for (let i = 1; i <= ALPINE_LAKESIDE_DIVISIONS; i += 1) {
    const point = evaluateAlpineSpline((i * knotCount) / ALPINE_LAKESIDE_DIVISIONS)
    arc[i] = arc[i - 1] + dist3(previous, point)
    previous = point
  }
  cachedAlpineLut = {
    arc,
    totalLengthMeters: arc[ALPINE_LAKESIDE_DIVISIONS]
  }
  return cachedAlpineLut
}

export function getAlpineLakesideLengthMeters(): number {
  return getAlpineLut().totalLengthMeters
}

export function wrapAlpineLakesideDistance(distanceMeters: number): number {
  const { totalLengthMeters } = getAlpineLut()
  const s = remEuclid(distanceMeters, totalLengthMeters)
  return s >= totalLengthMeters ? 0.0 : s
}

function alpinePosition(distanceMeters: number): [number, number, number] {
  const { arc } = getAlpineLut()
  const s = wrapAlpineLakesideDistance(distanceMeters)
  // Upper-bound binary search matching Rust `arc.partition_point(|&v| v <= s)`.
  let lo = 0
  let hi = arc.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (arc[mid] <= s) lo = mid + 1
    else hi = mid
  }
  const idx = Math.min(ALPINE_LAKESIDE_DIVISIONS - 1, Math.max(0, lo - 1))
  const u = (s - arc[idx]) / (arc[idx + 1] - arc[idx])
  return evaluateAlpineSpline(((idx + u) * ALPINE_LAKESIDE_SHAPE.length) / ALPINE_LAKESIDE_DIVISIONS)
}

/**
 * Samples `(altitudeMeters, gradeRatio)` on the built-in `alpine-lakeside` closed loop
 * using the same 4096-division LUT and centered 5 m finite difference as `cyclekit-core`.
 */
export function sampleAlpineLakeside(sMeters: number): PacerProfileSample {
  const altitudeMeters = alpinePosition(sMeters)[1]
  const gradeRatio = (alpinePosition(sMeters + 2.5)[1] - alpinePosition(sMeters - 2.5)[1]) / 5.0
  return { altitudeMeters, gradeRatio }
}

function interpolateGrid(values: readonly number[], stepMeters: number, totalMeters: number, sMeters: number): number {
  if (values.length === 0) return 0
  if (values.length === 1) return values[0]
  const clamped = clamp(sMeters, 0.0, totalMeters)
  const u = clamped / stepMeters
  const i = Math.min(Math.floor(u), values.length - 2)
  return values[i] + (values[i + 1] - values[i]) * (u - i)
}

/**
 * Samples `(altitudeMeters, gradeRatio)` from a canonical segment `profileGrid`,
 * flattening grade to `0.0` outside `[0, totalTrackMeters]` (matching `cyclekit-core/src/segment.rs`).
 */
export function sampleSegmentProfile(segment: SegmentProfileSource, sMeters: number): PacerProfileSample {
  const total = segment.trackBounds.totalTrackMeters
  const step = segment.profileGrid.stepMeters || 5
  const altitudeMeters = interpolateGrid(segment.profileGrid.yAltitudeMeters, step, total, sMeters)
  const gradeRatio = sMeters >= 0.0 && sMeters <= total
    ? interpolateGrid(segment.profileGrid.gradePercent, step, total, sMeters) / 100.0
    : 0.0
  return { altitudeMeters, gradeRatio }
}

export function createPacerState(initialAltitudeMeters: number, riderWeightKg: number): PacerKinematicsState {
  const weight = Number.isFinite(riderWeightKg) && riderWeightKg >= 30.0 && riderWeightKg <= 200.0
    ? riderWeightKg
    : 70.0
  const totalMass = weight + 8.5
  const effectiveMass = totalMass + 1.0
  const tractionLimit = Math.min(850.0, 1.1 * totalMass * GRAVITY)
  const altitude = Number.isFinite(initialAltitudeMeters) ? initialAltitudeMeters : 0.0
  return {
    riderWeightKg: weight,
    totalMass,
    effectiveMass,
    tractionLimit,
    speedMps: 0.0,
    distanceMeters: 0.0,
    cda: HOODS,
    tuckSteps: 0,
    tucked: false,
    totalAscentMeters: 0.0,
    totalDescentMeters: 0.0,
    elevationExtreme: altitude,
    elevationDirection: 0
  }
}

/**
 * Pure 20 Hz RK2 kinematics step ported verbatim from `native/cyclekit-core/src/kinematics.rs`.
 */
export function stepPacerKinematics(
  state: PacerKinematicsState,
  powerWatts: number,
  cadenceRpm: number | null,
  sampleFn: PacerSampleFn,
  distanceLimit?: number | null
): PacerKinematicsState {
  const power = Number.isFinite(powerWatts) && powerWatts > 0.0 ? powerWatts : 0.0
  const cadence = cadenceRpm !== null && Number.isFinite(cadenceRpm) ? cadenceRpm : null

  const v = state.speedMps
  const s = state.distanceMeters
  const { altitudeMeters: h, gradeRatio: grade } = sampleFn(s)

  const pedaling = power > 0.0 || (cadence !== null && cadence >= 5.0)
  const canTuck = power === 0.0 && !pedaling && grade <= -0.05 && v >= 13.89

  let tucked = state.tucked
  if (pedaling || grade > -0.03) {
    tucked = false
  } else if (canTuck && state.tuckSteps >= 30) {
    tucked = true
  }
  const tuckSteps = canTuck ? state.tuckSteps + 1 : 0

  const targetCda = tucked ? TUCK : HOODS
  const cdaMid = targetCda + (state.cda - targetCda) * Math.exp(-DT / 1.6)
  const nextCda = targetCda + (state.cda - targetCda) * Math.exp(-DT / 0.8)

  const acceleration = (speed: number, elevation: number, g: number): number => {
    const hyp = Math.hypot(1.0, g)
    const drive = power > 0.0
      ? Math.min((0.97 * power) / Math.max(speed, 1.0), state.tractionLimit)
      : 0.0
    const slopeRoll = state.totalMass * GRAVITY * (g / hyp + CRR / hyp)
    const drag = 0.5 * 1.225 * Math.exp(-elevation / 8500.0) * cdaMid * speed * speed
    return (drive - slopeRoll - drag - 0.10 * speed) / state.effectiveMass
  }

  if (power === 0.0 && grade >= -CRR && v < 0.15) {
    return {
      ...state,
      speedMps: 0.0,
      cda: nextCda,
      tuckSteps,
      tucked
    }
  }

  const a = acceleration(v, h, grade)
  if (v <= 0.0 && a <= 0.0) {
    // Ratchet at rest.
    return {
      ...state,
      cda: nextCda,
      tuckSteps,
      tucked
    }
  }

  const vm = clamp(v + (DT * a) / 2.0, 0.0, MAX_SPEED_MPS)
  const { altitudeMeters: hm, gradeRatio: gm } = sampleFn(s + (DT * v) / 2.0)
  const am = acceleration(vm, hm, gm)
  const nextV = clamp(v + DT * am, 0.0, MAX_SPEED_MPS)

  // Clip displacement at the stop event, not merely the speed.
  const ds = am < 0.0 && nextV === 0.0
    ? (v * v) / (-2.0 * am)
    : DT * vm

  let nextDistance = s + Math.max(0.0, ds)
  if (distanceLimit !== undefined && distanceLimit !== null && Number.isFinite(distanceLimit)) {
    nextDistance = Math.min(nextDistance, distanceLimit)
  }

  const finalSpeed = power === 0.0 && gm >= -CRR && nextV < 0.15 ? 0.0 : nextV
  const finalAltitude = sampleFn(nextDistance).altitudeMeters

  let totalAscentMeters = state.totalAscentMeters
  let totalDescentMeters = state.totalDescentMeters
  let elevationExtreme = state.elevationExtreme
  let elevationDirection = state.elevationDirection

  const delta = finalAltitude - elevationExtreme
  if (!((elevationDirection === 0 || delta * elevationDirection < 0.0) && Math.abs(delta) < 1.5)) {
    if (delta > 0.0) {
      totalAscentMeters += delta
      elevationDirection = 1
    } else if (delta < 0.0) {
      totalDescentMeters -= delta
      elevationDirection = -1
    }
    elevationExtreme = finalAltitude
  }

  return {
    ...state,
    speedMps: finalSpeed,
    distanceMeters: nextDistance,
    cda: nextCda,
    tuckSteps,
    tucked,
    totalAscentMeters,
    totalDescentMeters,
    elevationExtreme,
    elevationDirection
  }
}

export const advancePacerKinematics = stepPacerKinematics
