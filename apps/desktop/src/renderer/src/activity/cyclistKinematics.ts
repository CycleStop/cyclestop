import * as T from 'three'

const X = new T.Vector3(1, 0, 0)
const Y = new T.Vector3(0, 1, 0)
const Z = new T.Vector3(0, 0, 1)
const TAU = Math.PI * 2

/** Authentic 54 cm aero road-bike geometry (metres, +Z forward, +Y up, +X rider-left, -X drive-side). */
export const wheelRadius = 0.340
export const rearAxle = new T.Vector3(0, wheelRadius, -0.495)
export const frontAxle = new T.Vector3(0, wheelRadius, 0.510)
export const bottomBracket = new T.Vector3(0, 0.275, -0.055)
export const seatCluster = new T.Vector3(0, 0.750, -0.197)
export const saddleTop = new T.Vector3(0, 0.976, -0.264)
export const headTubeTop = new T.Vector3(0, 0.816, 0.330)
export const headTubeBottom = new T.Vector3(0, 0.678, 0.374)
export const barClamp = new T.Vector3(0, 0.850, 0.425)

/** Cyclist anatomical fit landmarks (176 cm lean pro road cyclist, firmly seated aero tuck). */
export const hipCenter = new T.Vector3(0, 1.016, -0.258)
export const hipHalfWidth = 0.090
export const pedalHalfWidth = 0.104
export const pedalRadius = 0.170
export const legLength = 0.438
export const thighLength = legLength
export const shinLength = legLength
export const upperArmLength = 0.302
export const forearmLength = 0.292

/** Rigid cleat-to-ankle offset in foot local frame (cleat at origin under ball of foot). */
export const ankleFromCleat = new T.Vector3(0, 0.072, -0.088)

/** Left (+1) and right (-1) palm grip points on ergonomic STI brake hoods. */
export const hoodGrip = (sign: number, out = new T.Vector3()): T.Vector3 =>
  out.set(sign * 0.196, 0.908, 0.506)

/** Bike contact-point fit profile allowing any bundled bicycle GLB to pair with the live IK rider. */
export type BikeFitProfile = {
  readonly bottomBracket: T.Vector3
  readonly saddleDeltaY: number
  readonly pedalRadius: number
  readonly pedalHalfWidth: number
  readonly cleatLiftY: number
  readonly hoodGrip: (sign: number, out?: T.Vector3) => T.Vector3
}

export const proceduralBikeFit: BikeFitProfile = {
  bottomBracket,
  saddleDeltaY: 0,
  pedalRadius,
  pedalHalfWidth,
  cleatLiftY: 0,
  hoodGrip
}

/** Exact contact-point fit profile shared by all 4 CycleKit lightweight road bike GLBs. */
export const cyclekitLibraryBikeFit: BikeFitProfile = proceduralBikeFit

export type LimbLengthSpec = {
  readonly thighLength: number
  readonly shinLength: number
  readonly upperArmLength: number
  readonly forearmLength: number
}

export const defaultLimbLengths: LimbLengthSpec = {
  thighLength,
  shinLength,
  upperArmLength,
  forearmLength
}

/** Measured INCOLOR SSR 'Mo' 56 STS contact points in CycleKit coords (+Z fwd, +Y up, +X left, Y=0 tires). */
export const incolorSsr56BikeFit: BikeFitProfile = {
  bottomBracket: new T.Vector3(0, 0.2655, -0.055),
  saddleDeltaY: -0.025,
  pedalRadius: 0.165,
  pedalHalfWidth: 0.1114,
  cleatLiftY: 0.015,
  hoodGrip: (sign: number, out = new T.Vector3()): T.Vector3 =>
    out.set(sign * 0.181, 0.894, 0.514)
}

export type LegSolution = {
  hip: T.Vector3
  knee: T.Vector3
  ankle: T.Vector3
  pedal: T.Vector3
  axis: T.Vector3
  bend: T.Vector3
  flex: number
}

export type ArmSolution = {
  shoulder: T.Vector3
  elbow: T.Vector3
  hand: T.Vector3
  axis: T.Vector3
  bend: T.Vector3
}

// Relative X rotations in the seated hood position. Flex the thoracic spine
// and neck, then lift the chin back toward the road (net pitch 0.11 rad).
// Apply before arm IK so the hands stay on the hoods as the shoulders lower.
export const ridingPitch = { upperBack: .055, neck: .145, head: -.09 } as const

export type PostureDynamics = {
  pelvisRoll: number
  pelvisYaw: number
  spineLowerRoll: number
  spineUpperRoll: number
  spineUpperPitch: number
  shoulderSurge: number
  headRoll: number
  headYaw: number
}

const _pole = new T.Vector3()
const _tmp = new T.Vector3()
const _xAxis = new T.Vector3()
const _zAxis = new T.Vector3()
const _basisMat = new T.Matrix4()

/** Shortest signed angle from `from` to `to` in [-PI, PI]. */
export function shortestAngleDelta(from: number, to: number): number {
  let d = ((to - from) % TAU + TAU) % TAU
  if (d > Math.PI) d -= TAU
  return d
}

/** Nearest level 3/9 o'clock coasting crank angle (PI/2 or 3*PI/2). */
export function nearestCoastPhase(phase: number): number {
  const norm = ((phase % TAU) + TAU) % TAU
  const d1 = Math.abs(shortestAngleDelta(norm, Math.PI * 0.5))
  const d2 = Math.abs(shortestAngleDelta(norm, Math.PI * 1.5))
  return d1 <= d2 ? Math.PI * 0.5 : Math.PI * 1.5
}

/** Subtle pelvic lateral rock (±1.6°–2.0°) synced to left/right downstroke. */
export function pelvisRock(phase: number, effortScale = 1): number {
  const clampedEffort = Math.min(1.35, Math.max(0, effortScale))
  // Left leg (sign=+1) drives down around phase=PI/2, dropping left hip slightly (-Z roll raises +X, +Z roll lowers +X?
  // Wait: +Z rotation sends (+1, 0, 0) to (cos, +sin, 0) => raises +X (left hip).
  // So at phase=PI/2 (left power stroke), negative Z roll lowers left hip slightly.
  return -0.029 * clampedEffort * Math.sin(phase - 0.15)
}

/**
 * Dynamic cycling ankling angle (radians around +X; negative = heel drop, positive = plantar flexion / toe down).
 * Across 360° pedal stroke: ~6–8° heel drop during 2–5 o'clock power phase,
 * smoothly transitioning to ~13–14° plantar flexion through 8–10 o'clock recovery.
 */
export function dynamicAnkling(sign: number, phase: number, coastBlend = 0): number {
  const legPhase = sign > 0 ? phase : phase + Math.PI
  const active =
    0.070 -
    0.184 * Math.sin(legPhase - 0.20) +
    0.016 * Math.cos(2 * legPhase - 0.25)
  const coast = 0.025
  return T.MathUtils.lerp(active, coast, Math.min(1, Math.max(0, coastBlend)))
}

export function createLegSolution(): LegSolution {
  return {
    hip: new T.Vector3(),
    knee: new T.Vector3(),
    ankle: new T.Vector3(),
    pedal: new T.Vector3(),
    axis: new T.Vector3(),
    bend: new T.Vector3(),
    flex: 0
  }
}

export function solveLegFromHip(
  hipWorld: T.Vector3,
  sign: number,
  phase: number,
  out: LegSolution = createLegSolution(),
  coastBlend = 0,
  fit: BikeFitProfile = proceduralBikeFit,
  limbs: Pick<LimbLengthSpec, 'thighLength' | 'shinLength'> = defaultLimbLengths
): LegSolution {
  out.hip.copy(hipWorld)

  // Crank rotation: +X rotation moves top pedal (+Y) forward (+Z).
  out.pedal.set(sign * fit.pedalHalfWidth, sign * fit.pedalRadius, 0)
    .applyAxisAngle(X, phase)
    .add(fit.bottomBracket)
  out.pedal.y += fit.cleatLiftY

  out.flex = dynamicAnkling(sign, phase, coastBlend)
  out.ankle.copy(ankleFromCleat).applyAxisAngle(X, out.flex).add(out.pedal)

  const tLen = limbs.thighLength
  const sLen = limbs.shinLength
  const rawDist = out.axis.subVectors(out.ankle, out.hip).length()
  const maxReach = tLen + sLen - 0.0005
  const d = Math.min(maxReach, Math.max(0.08, rawDist))
  if (rawDist > 1e-6) out.axis.multiplyScalar(1 / rawDist)
  else out.axis.set(0, -1, 0)

  // Strict forward-bending (+Z) knee pole with subtle narrow Q-factor medial alignment.
  const legPhase = sign > 0 ? phase : phase + Math.PI
  const medialBias = -sign * (0.042 + 0.012 * Math.sin(legPhase)) * (1 - 0.5 * coastBlend)
  _pole.set(medialBias, 0, 1).normalize()
  const proj = _pole.dot(out.axis)
  out.bend.copy(_pole).addScaledVector(out.axis, -proj)
  if (out.bend.lengthSq() < 1e-6) out.bend.crossVectors(out.axis, X)
  out.bend.normalize()
  // Guarantee strictly forward +Z knee direction even under extreme numerical inputs.
  if (out.bend.z < 0) out.bend.negate()

  const a = (tLen * tLen - sLen * sLen + d * d) / (2 * d)
  const h = Math.sqrt(Math.max(0, tLen * tLen - a * a))
  out.knee.copy(out.hip).addScaledVector(out.axis, a).addScaledVector(out.bend, h)
  return out
}

export function solvePedalLeg(
  sign: number,
  phase: number,
  out: LegSolution = createLegSolution(),
  effortScale = 1,
  coastBlend = 0
): LegSolution {
  const rock = pelvisRock(phase, effortScale * (1 - coastBlend))
  out.hip.set(sign * hipHalfWidth, 0, 0).applyAxisAngle(Z, rock).add(hipCenter)
  return solveLegFromHip(out.hip, sign, phase, out, coastBlend)
}

export function createArmSolution(): ArmSolution {
  return {
    shoulder: new T.Vector3(),
    elbow: new T.Vector3(),
    hand: new T.Vector3(),
    axis: new T.Vector3(),
    bend: new T.Vector3()
  }
}

export function solveArmIK(
  sign: number,
  shoulder: T.Vector3,
  hand: T.Vector3,
  out: ArmSolution = createArmSolution(),
  limbs: Pick<LimbLengthSpec, 'upperArmLength' | 'forearmLength'> = defaultLimbLengths
): ArmSolution {
  out.shoulder.copy(shoulder)
  out.hand.copy(hand)
  const uLen = limbs.upperArmLength
  const fLen = limbs.forearmLength
  const rawDist = out.axis.subVectors(hand, shoulder).length()
  const maxReach = uLen + fLen - 0.001
  const d = Math.min(maxReach, Math.max(0.08, rawDist))
  if (rawDist > 1e-6) out.axis.multiplyScalar(1 / rawDist)
  else out.axis.set(0, -0.7, 0.7).normalize()

  // Elbows bend downward, rearward, and gently tucked inward for aero road posture.
  _pole.set(-sign * 0.22, -0.68, -0.70).normalize()
  const proj = _pole.dot(out.axis)
  out.bend.copy(_pole).addScaledVector(out.axis, -proj).normalize()

  const a = (uLen * uLen - fLen * fLen + d * d) / (2 * d)
  const h = Math.sqrt(Math.max(0, uLen * uLen - a * a))
  out.elbow.copy(shoulder).addScaledVector(out.axis, a).addScaledVector(out.bend, h)
  return out
}

export function posturePower(powerWatts: number | undefined): number {
  // Preserve the neutral pose effort when live power is unavailable.
  return powerWatts !== undefined && Number.isFinite(powerWatts) && powerWatts >= 0
    ? Math.min(powerWatts, 2500) : 230
}

export function postureCadence(cadenceRpm: number | undefined): number {
  return cadenceRpm !== undefined && Number.isFinite(cadenceRpm)
    ? T.MathUtils.clamp(cadenceRpm, 0, 220) : 90
}

export function solvePostureDynamics(
  phase: number,
  breathTime: number,
  cadenceRpm: number,
  powerWatts: number,
  coastBlend: number,
  leanAngle: number,
  out: PostureDynamics = {
    pelvisRoll: 0, pelvisYaw: 0, spineLowerRoll: 0, spineUpperRoll: 0,
    spineUpperPitch: 0, shoulderSurge: 0, headRoll: 0, headYaw: 0
  }
): PostureDynamics {
  cadenceRpm = postureCadence(cadenceRpm)
  powerWatts = posturePower(powerWatts)
  const active = 1 - Math.min(1, Math.max(0, coastBlend))
  const cadenceFactor = Math.min(1.2, Math.max(0.35, cadenceRpm / 90))
  const powerFactor = Math.min(1.35, Math.max(0.55, powerWatts / 230))
  const effort = active * (0.55 * cadenceFactor + 0.45 * powerFactor)

  const pelvisRoll = pelvisRock(phase, effort)
  const pelvisYaw = 0.013 * effort * Math.cos(phase)

  // Counter-phase thoracic stabilization keeps shoulders calm and head locked down the road.
  const spineLowerRoll = -pelvisRoll * 0.56
  const spineUpperRoll = -pelvisRoll * 0.46 + 0.011 * effort * Math.sin(phase + 0.35)

  // Effort-scaled subtle respiratory cycle + subtle high-power pedal-surge pitch.
  const breathFreq = 0.38 + 0.18 * T.MathUtils.clamp(powerWatts / 250, 0, 1.4)
  const breathWave = Math.sin(breathTime * TAU * breathFreq)
  const breathAmp = 0.008 + 0.007 * T.MathUtils.clamp(powerWatts / 260, 0, 1.2)
  const cadencePulse = active * 0.005 * powerFactor * Math.cos(2 * phase)
  const spineUpperPitch = breathWave * breathAmp + cadencePulse

  const shoulderSurge = 0.003 * effort * Math.sin(2 * phase - 0.5)
  // Head counter-rolls against bike lean and upper-body rock to keep eyes level with horizon.
  const headRoll = -(pelvisRoll + spineLowerRoll + spineUpperRoll) * 0.85 - leanAngle * 0.35
  const headYaw = -leanAngle * 0.28

  out.pelvisRoll = pelvisRoll
  out.pelvisYaw = pelvisYaw
  out.spineLowerRoll = spineLowerRoll
  out.spineUpperRoll = spineUpperRoll
  out.spineUpperPitch = spineUpperPitch
  out.shoulderSurge = shoulderSurge
  out.headRoll = headRoll
  out.headYaw = headYaw
  return out
}

/**
 * Aligns a bone/segment whose rest axis is +Y from `start` toward `end`,
 * with its local +Z oriented as closely as possible to `forwardHint` (twist-free).
 */
export function alignSegmentFrame(
  out: T.Quaternion,
  start: T.Vector3,
  end: T.Vector3,
  forwardHint: T.Vector3
): T.Quaternion {
  const yAxis = _tmp.subVectors(end, start)
  if (yAxis.lengthSq() < 1e-10) return out.identity()
  yAxis.normalize()
  // Right-handed basis: x = y × z, z = x × y
  _xAxis.crossVectors(yAxis, forwardHint)
  if (_xAxis.lengthSq() < 1e-8) _xAxis.crossVectors(yAxis, X)
  _xAxis.normalize()
  _zAxis.crossVectors(_xAxis, yAxis).normalize()
  _basisMat.makeBasis(_xAxis, yAxis, _zAxis)
  return out.setFromRotationMatrix(_basisMat)
}

export function alignLowerLeg(
  out: T.Quaternion,
  knee: T.Vector3,
  ankle: T.Vector3,
  axis = new T.Vector3()
): T.Quaternion {
  // The downwards leg reverses its local +Z, keeping the calf bulge on the rear (-Z).
  return out.setFromUnitVectors(Y, axis.subVectors(ankle, knee).normalize())
}
