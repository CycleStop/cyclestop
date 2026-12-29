import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  ALPINE_LAKESIDE_DIVISIONS,
  ALPINE_LAKESIDE_SHAPE,
  createPacerState,
  CRR,
  DT,
  getAlpineLakesideLengthMeters,
  GRAVITY,
  HOODS,
  MAX_SPEED_MPS,
  sampleAlpineLakeside,
  sampleSegmentProfile,
  stepPacerKinematics,
  TUCK,
  wrapAlpineLakesideDistance,
  type SegmentProfileSource
} from './pacerPhysics'
import {
  ALPINE_LAKESIDE_ROUTE_IDENTITY,
  resolveSquadLateralMeters,
  SQUAD_SLOT_LATERAL_METERS
} from './squadContracts'

describe('pacerPhysics (Rust cyclekit-core RK2 parity)', () => {
  it('initializes mass, effectiveMass, and tractionLimit identically to cyclekit-core', () => {
    const state = createPacerState(120, 70)
    expect(state.totalMass).toBeCloseTo(78.5, 10)
    expect(state.effectiveMass).toBeCloseTo(79.5, 10)
    expect(state.tractionLimit).toBeCloseTo(Math.min(850, 1.1 * 78.5 * GRAVITY), 10)
    expect(state.cda).toBe(HOODS)
    expect(state.tucked).toBe(false)
    expect(state.tuckSteps).toBe(0)

    // Out-of-range weight falls back to 70 kg.
    expect(createPacerState(0, Number.NaN).riderWeightKg).toBe(70)
    expect(createPacerState(0, 15).riderWeightKg).toBe(70)
    expect(createPacerState(0, 250).riderWeightKg).toBe(70)
  })

  it('converges to expected steady-state speed on a 6% climb at 250 W / 70 kg', () => {
    let state = createPacerState(500, 70)
    const sampleClimb = (s: number) => ({ altitudeMeters: 500 + s * 0.06, gradeRatio: 0.06 })

    // 60 seconds at 20 Hz = 1200 steps
    for (let i = 0; i < 1200; i += 1) {
      state = stepPacerKinematics(state, 250, 85, sampleClimb)
    }

    // Verify equilibrium residual acceleration is near zero.
    const hyp = Math.hypot(1, 0.06)
    const alt = sampleClimb(state.distanceMeters).altitudeMeters
    const drive = (0.97 * 250) / Math.max(state.speedMps, 1.0)
    const slopeRoll = state.totalMass * GRAVITY * (0.06 / hyp + CRR / hyp)
    const drag = 0.5 * 1.225 * Math.exp(-alt / 8500) * HOODS * state.speedMps * state.speedMps
    const netAccel = (drive - slopeRoll - drag - 0.1 * state.speedMps) / state.effectiveMass

    expect(state.speedMps).toBeGreaterThan(4.0)
    expect(state.speedMps).toBeLessThan(5.5)
    expect(Math.abs(netAccel)).toBeLessThan(0.01)
    expect(state.totalAscentMeters).toBeGreaterThan(15)
    expect(state.totalDescentMeters).toBe(0)
  })

  it('caps flat/downhill sprint speed at MAX_SPEED_MPS (27.78 m/s)', () => {
    let state = createPacerState(0, 70)
    const steepDown = (s: number) => ({ altitudeMeters: Math.max(0, 2000 - s * 0.18), gradeRatio: -0.18 })

    for (let i = 0; i < 600; i += 1) {
      state = stepPacerKinematics(state, 1200, 110, steepDown)
    }
    expect(state.speedMps).toBe(MAX_SPEED_MPS)
    expect(state.distanceMeters).toBeGreaterThan(500)
  })

  it('enforces 30-step steep-descent tuck hysteresis and exits tuck on pedaling or shallow grade', () => {
    let state = createPacerState(1000, 70)
    const steepDown = (s: number) => ({ altitudeMeters: 1000 - s * 0.08, gradeRatio: -0.08 })

    // Accelerate above 13.89 m/s first.
    for (let i = 0; i < 400; i += 1) {
      state = stepPacerKinematics(state, 500, 95, steepDown)
    }
    expect(state.speedMps).toBeGreaterThan(13.89)
    expect(state.tucked).toBe(false)

    // Coast for 30 steps: tuck_steps reaches 30 on step 30, tucked flips true on step 31.
    for (let i = 0; i < 30; i += 1) {
      state = stepPacerKinematics(state, 0, 0, steepDown)
      expect(state.tucked).toBe(false)
    }
    expect(state.tuckSteps).toBe(30)

    state = stepPacerKinematics(state, 0, 0, steepDown)
    expect(state.tucked).toBe(true)
    expect(state.cda).toBeLessThan(HOODS)

    // Keep coasting to let CdA exponentially ease toward TUCK.
    for (let i = 0; i < 80; i += 1) {
      state = stepPacerKinematics(state, 0, 0, steepDown)
    }
    expect(state.cda).toBeCloseTo(TUCK, 2)

    // Pedaling (cadence >= 5 rpm) immediately cancels tuck.
    state = stepPacerKinematics(state, 0, 10, steepDown)
    expect(state.tucked).toBe(false)
    expect(state.tuckSteps).toBe(0)
  })

  it('ratchets at rest and clips displacement when rolling to a stop', () => {
    const flat = () => ({ altitudeMeters: 10, gradeRatio: 0.0 })
    const uphill = () => ({ altitudeMeters: 10, gradeRatio: 0.08 })

    // At rest with 0 W uphill: must not roll backwards.
    let rest = createPacerState(10, 70)
    rest = stepPacerKinematics(rest, 0, 0, uphill)
    expect(rest.speedMps).toBe(0)
    expect(rest.distanceMeters).toBe(0)

    // Moving slowly uphill with 0 W: clips displacement at stop event and snaps speed to 0.
    let moving = stepPacerKinematics(createPacerState(10, 70), 300, 80, flat)
    expect(moving.speedMps).toBeGreaterThan(0.15)
    for (let i = 0; i < 200; i += 1) {
      moving = stepPacerKinematics(moving, 0, 0, uphill)
    }
    expect(moving.speedMps).toBe(0)
    expect(moving.distanceMeters).toBeGreaterThan(0)
  })

  it('respects distanceLimit clamp', () => {
    const flat = () => ({ altitudeMeters: 0, gradeRatio: 0 })
    let state = createPacerState(0, 70)
    for (let i = 0; i < 200; i += 1) {
      state = stepPacerKinematics(state, 350, 90, flat, 50)
    }
    expect(state.distanceMeters).toBe(50)
  })

  it('samples alpine-lakeside LUT smoothly and matches canonical contentHash', () => {
    const length = getAlpineLakesideLengthMeters()
    expect(length).toBeGreaterThan(5500)
    expect(length).toBeLessThan(7000)

    expect(wrapAlpineLakesideDistance(length + 12.5)).toBeCloseTo(12.5, 6)
    expect(wrapAlpineLakesideDistance(-10)).toBeCloseTo(length - 10, 6)

    const s0 = sampleAlpineLakeside(0)
    const sLoop = sampleAlpineLakeside(length)
    expect(s0.altitudeMeters).toBeCloseTo(sLoop.altitudeMeters, 6)
    expect(s0.gradeRatio).toBeCloseTo(sLoop.gradeRatio, 6)

    const expectedHash = 'sha256:' + createHash('sha256')
      .update(JSON.stringify({
        divisions: ALPINE_LAKESIDE_DIVISIONS,
        routeId: ALPINE_LAKESIDE_ROUTE_IDENTITY.routeId,
        routeRevision: ALPINE_LAKESIDE_ROUTE_IDENTITY.routeRevision,
        shape: ALPINE_LAKESIDE_SHAPE
      }), 'utf8')
      .digest('hex')
    expect(ALPINE_LAKESIDE_ROUTE_IDENTITY.contentHash).toBe(expectedHash)
  })

  it('interpolates segment profileGrid and flattens grade outside trackBounds', () => {
    const segment: SegmentProfileSource = {
      trackBounds: { totalTrackMeters: 10, segmentStartMeters: 0, segmentEndMeters: 10 },
      profileGrid: {
        stepMeters: 5,
        pointCount: 3,
        xMeters: [0, 5, 10],
        yAltitudeMeters: [100, 102, 106],
        zMeters: [0, 0, 0],
        gradePercent: [4, 8, 10],
        curvature: [0, 0, 0]
      }
    }
    const mid = sampleSegmentProfile(segment, 2.5)
    expect(mid.altitudeMeters).toBeCloseTo(101, 6)
    expect(mid.gradeRatio).toBeCloseTo(0.06, 6)

    const before = sampleSegmentProfile(segment, -5)
    expect(before.altitudeMeters).toBe(100)
    expect(before.gradeRatio).toBe(0)

    const after = sampleSegmentProfile(segment, 15)
    expect(after.altitudeMeters).toBe(106)
    expect(after.gradeRatio).toBe(0)
  })

  it('resolves 6-lane lateral offsets with adaptive narrowing', () => {
    // Standard 7.0 m road (halfWidth = 3.5): unscaled
    for (let slot = 0; slot < 6; slot += 1) {
      expect(resolveSquadLateralMeters(slot, 3.5)).toBeCloseTo(SQUAD_SLOT_LATERAL_METERS[slot], 6)
    }
    // Narrow 5.0 m road (halfWidth = 2.5): maxOuter = 1.35 -> outer slots compressed to +-1.35 m
    expect(resolveSquadLateralMeters(4, 2.5)).toBeCloseTo(-1.35, 6)
    expect(resolveSquadLateralMeters(5, 2.5)).toBeCloseTo(1.35, 6)
    expect(DT).toBe(0.05)
  })
})
