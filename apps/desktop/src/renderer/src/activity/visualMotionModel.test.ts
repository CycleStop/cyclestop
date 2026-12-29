import { expect, test } from 'vitest'
import type { BuiltInWorkout } from '../../../shared/contracts'
import type { Snapshot } from '../api'
import { FTP_ZONES } from '../workoutZones'
import { ActivityTelemetryStore } from './telemetryStore'
import { advanceMotion, estimateVisualSpeed, initialMotion, workoutNextStage, type Motion, type NextStage } from './visualMotionModel'

const route = { totalLengthMeters: 100, sample: () => ({ curvature: .1, visualGrade: .02 }) }
const reading = (value: number, current = true) => ({
  value, current, source: 'trainer', received_at: null, received_age_seconds: current ? 0 : 3
})
function fixture({
  state = 'running', speed, power = reading(250), remaining = 30, duration = 60, index = 0
}: {
  state?: string; speed?: ReturnType<typeof reading>; power?: ReturnType<typeof reading>
  remaining?: number; duration?: number; index?: number
} = {}) {
  const store = new ActivityTelemetryStore()
  store.push({
    runtime: { ready: true, sequence: 1 },
    activity: { state, workout_id: 'test-workout', elapsed_seconds: 0, resolved_intent_target_watts: 250,
      step: { id: 'step-' + index, index, remaining_seconds: remaining, duration_seconds: duration } },
    diagnostics: { session_id: 'test-session' },
    devices: { trainer_connection: 'connected' }, result: { state: 'none' },
    telemetry: { power, cadence: reading(90), ...(speed ? { speed } : {}) }
  } as unknown as Snapshot)
  return store.readLatest()!
}
function settle(frame: ReturnType<typeof fixture>, weight = 70, before = initialMotion()) {
  let motion = before
  for (let i = 0; i < 180; i++) motion = advanceMotion(motion, { ...frame }, .1, route, undefined, weight)
  return motion
}

test('uses FTMS km/h first, damps the response, and treats valid zero as authoritative', () => {
  const frame = fixture({ speed: reading(36), power: reading(1, false) })
  const before = initialMotion(99.99)
  const first = advanceMotion(before, frame, .1, route, null)
  expect(first.v).toBeGreaterThan(0)
  expect(first.v).toBeLessThan(10)
  expect(first.s).toBeLessThan(1)
  const moving = settle(frame)
  expect(moving.v).toBeCloseTo(10, 5)
  expect(moving.rpm).toBeCloseTo(90)
  expect(moving.lean).toBeGreaterThan(0)
  expect(settle(fixture({ speed: reading(0) }), 70, moving).v).toBe(0)
})

test.each([undefined, reading(99, false), reading(-1), reading(NaN), reading(Infinity)])(
  'uses power fallback for missing, stale or invalid speed %j', speed => {
    expect(settle(fixture({ speed }), 83).v).toBeCloseTo(estimateVisualSpeed(250, 83, .02), 5)
  }
)
test('weight range is inclusive and invalid weight falls back to 70 kg', () => {
  const baseline = estimateVisualSpeed(250, 70, .02)
  for (const bad of [undefined, 29.9, 200.1, NaN, Infinity]) {
    expect(estimateVisualSpeed(250, bad, .02)).toBe(baseline)
  }
  expect(estimateVisualSpeed(250, 30, .02)).toBeGreaterThan(baseline)
  expect(estimateVisualSpeed(250, 200, .02)).toBeLessThan(baseline)
  expect(estimateVisualSpeed(250, 70, .05)).toBeLessThan(baseline)
})

test.each(['paused', 'waiting_for_motion', 'ended', 'running'])(
  'coasts to zero in %s when required', state => {
    const moving = settle(fixture({ speed: reading(36) }))
    const active = state === 'running'
    const frame = fixture({ state, speed: reading(36, !active), power: reading(250, !active) })
    const first = advanceMotion(moving, frame, .1, route, null)
    expect(first.v).toBeGreaterThan(0)
    expect(first.v).toBeLessThan(moving.v)
    expect(settle(frame, 70, first).v).toBe(0)
  }
)
test('stops advancing on telemetry that is no longer being delivered', () => {
  const frame = fixture({ speed: reading(36) })
  let moving = settle(frame)
  for (let i = 0; i < 180; i++) moving = advanceMotion(moving, frame, .1, route, null)
  expect(moving.v).toBe(0)
  expect(moving.rpm).toBe(0)
})

const arch = (remaining: number, next: NextStage, before: Motion = initialMotion(), duration = 60) =>
  advanceMotion(before, fixture({ remaining, duration, speed: reading(0) }), 0, route, next).arch
test('arch previews at 15 seconds including short steps, with bounded and continuous convergence', () => {
  expect(arch(15.001, null)).toBeNull()
  expect(arch(15, null)?.distance).toBe(37.5)
  expect(arch(12, null, initialMotion(), 12)?.distance).toBe(30)
  expect(arch(15, null, { ...initialMotion(), v: 30 })?.distance).toBe(145)
  expect(arch(.8, null)?.distance).toBe(2)
  expect(arch(.1, null)?.distance).toBe(.25)
  expect(arch(0, null)?.distance).toBe(0)
  expect(arch(4, null, initialMotion(97))?.routeS).toBe(7)
})

test('arch freezes on pause, recalculates on resume, and resets immediately on skip', () => {
  const before = advanceMotion(initialMotion(95), fixture({ remaining: 8 }), 0, route, { targetRatio: 1.1 })
  const paused = advanceMotion({ ...before, v: 8 }, fixture({ state: 'paused', remaining: 7 }), .1, route, null)
  expect(paused.s).not.toBe(before.s)
  expect(paused.arch).toBe(before.arch)
  const resumed = advanceMotion(paused, fixture({ remaining: 5 }), .1, route, { targetRatio: 1.1 })
  expect(resumed.arch?.routeS).not.toBe(before.arch?.routeS)
  expect(advanceMotion(resumed, fixture({ index: 1, remaining: 30 }), 0, route, null).arch).toBeNull()
  expect(advanceMotion(resumed, fixture({ index: 1, remaining: 9 }), 0, route, null).arch?.kind).toBe('finish')
  expect(advanceMotion(paused, fixture({ state: 'paused', index: 1 }), 0, route, null).arch).toBeNull()
})

test('uses frozen Z1–Z7 colors; free, finish and unknown workout are distinct', () => {
  for (const [i, targetRatio] of [.5, .7, .85, 1, 1.15, 1.35, 1.6].entries()) {
    expect(arch(5, { targetRatio })).toMatchObject({ kind: 'zone', zone: FTP_ZONES[i] })
  }
  expect(arch(5, { targetRatio: null })?.kind).toBe('free')
  expect(arch(5, null)?.kind).toBe('finish')
  expect(arch(5, undefined)).toBeNull()
})

test('classifies the next workout step by entry target, including ramps and free ride', () => {
  const workout = { steps: [
    {}, { powerTarget: { shape: 'RAMP', start: .8, end: 1.6 } },
    { powerTarget: null }, { controlModePreset: 'FREE_RIDE', powerTarget: { shape: 'STEADY', value: 1 } }
  ] } as BuiltInWorkout
  expect(workoutNextStage(workout, 0)).toEqual({ targetRatio: .8 })
  expect(workoutNextStage(workout, 1)).toEqual({ targetRatio: null })
  expect(workoutNextStage(workout, 2)).toEqual({ targetRatio: null })
  expect(workoutNextStage(workout, 3)).toBeNull()
  expect(workoutNextStage(workout, -1)).toBeUndefined()
  expect(workoutNextStage(null, 0)).toBeUndefined()
})

function virtualFrame(distance: number, speed: number, state = 'running',
  motionState: NonNullable<Snapshot['virtual_kinematics']>['motion_state'] = 'coasting') {
  const frame = fixture({ state, speed: reading(0), power: reading(0, motionState !== 'sensor_dropout_braking') })
  return { ...frame, snapshot: { ...frame.snapshot, virtual_kinematics: {
    enabled: true, route_id: 'alpine-lakeside' as const, motion_state: motionState,
    distance_meters: distance, route_s_meters: distance % 100, speed_mps: speed,
    speed_kmh: speed * 3.6, altitude_meters: 10, grade_ratio: -.03, grade_percent: -3,
    total_ascent_meters: 0, total_descent_meters: 0
  } } }
}

test('coasts despite raw zero and stays bounded over many laps with delayed or duplicate snapshots', () => {
  let motion = initialMotion()
  let frame = virtualFrame(98, 10)
  motion = advanceMotion(motion, frame, 0, route, null)
  expect(motion).toMatchObject({ s: 98, v: 10 })
  for (let i = 1; i <= 2400; i++) {
    if (i % 6 === 0) frame = virtualFrame(98 + i / 6, 10)
    else frame = { ...frame } // Same physics anchor, unrelated telemetry refresh.
    const previous = motion.virtualDistance!
    motion = advanceMotion(motion, frame, 1 / 60, route, null)
    expect(motion.v).toBe(10)
    expect(motion.virtualDistance!).toBeGreaterThanOrEqual(previous)
    expect(Math.abs(motion.virtualDistance! - frame.snapshot.virtual_kinematics.distance_meters)).toBeLessThanOrEqual(2)
  }
  const anchor = frame.snapshot.virtual_kinematics
  expect(advanceMotion(motion, frame, 0, route, null, 70, true).s).toBe(anchor.route_s_meters)
  expect(advanceMotion(motion, frame, 2, route, null).s).toBe(anchor.route_s_meters)
})

test.each([30, 60])('17.6 Hz updates with 50 ms physics steps stay smooth at %i fps over many laps', fps => {
  const speed = 6
  let sample = virtualFrame(0, speed)
  let motion = advanceMotion(initialMotion(), sample, 0, route, null)
  let steps = 0, doubles = 0, startupError = 0, steadyError = 0, maxJump = 0, lastSpeed = speed
  for (let i = 1; i <= fps * 120; i++) {
    // A push is visible on the first render after arrival. Once every ~0.4 s
    // the accumulated physics remainder supplies two steps in a single push.
    const pushes = Math.floor(i * 88 / (5 * fps))
    const next = Math.floor(pushes * 25 / 22)
    if (next === steps + 2) doubles++
    if (next !== steps) sample = virtualFrame(next * .05 * speed, speed)
    steps = next
    const previous = motion.virtualDistance!
    motion = advanceMotion(motion, sample, 1 / fps, route, null)
    const velocity = (motion.virtualDistance! - previous) * fps
    maxJump = Math.max(maxJump, Math.abs(velocity - lastSpeed))
    const error = Math.abs(motion.virtualDistance! - steps * .05 * speed)
    if (i <= 3 * fps) startupError = Math.max(startupError, error)
    else steadyError = Math.max(steadyError, error)
    lastSpeed = velocity
  }
  expect(doubles).toBe(288)
  expect(maxJump).toBeLessThan(.025)
  // Starting at full speed from an exact anchor, allow one double step
  // during the same three-second warmup as the visible-window measurements.
  expect(startupError).toBeLessThan(speed * .1)
  expect(steadyError).toBeLessThan(.5)
  expect(motion.s).toBeCloseTo(motion.virtualDistance! % 100)
})

test('a persistent phase offset converges with bounded correction speed and acceleration', () => {
  let motion = advanceMotion(initialMotion(), virtualFrame(0, 5), 0, route, null)
  let correction = 0
  for (let i = 1; i <= 600; i++) {
    const previous = motion.virtualDistance!
    motion = advanceMotion(motion, virtualFrame(1 + i / 12, 5), 1 / 60, route, null)
    const next = (motion.virtualDistance! - previous) * 60 - 5
    expect(Math.abs(next)).toBeLessThanOrEqual(.400001)
    expect(Math.abs(next - correction)).toBeLessThanOrEqual(.010001)
    correction = next
  }
  expect(motion.virtualDistance).toBeCloseTo(51, 2)
})

test('the 200 ms prediction budget is shared by duplicate samples and renewed by fresh distance', () => {
  const sample = virtualFrame(30, 5)
  let motion = advanceMotion(initialMotion(), sample, 0, route, null)
  for (const dt of [.07, .08, .05]) motion = advanceMotion(motion, { ...sample }, dt, route, null)
  const frozen = motion.virtualDistance!
  expect(frozen).toBeGreaterThan(30.98)
  expect(frozen).toBeLessThanOrEqual(31)
  for (let i = 0; i < 30; i++) motion = advanceMotion(motion, { ...sample }, .05, route, null)
  expect(motion.virtualDistance).toBe(frozen)
  expect(advanceMotion(motion, virtualFrame(30.8, 5), .02, route, null).virtualDistance).toBe(frozen)
  const resumed = advanceMotion(motion, virtualFrame(32, 5), .02, route, null)
  expect(resumed).toMatchObject({ s: 32, anchorAge: 0, phaseCorrectionMps: 0 })
  expect(advanceMotion(resumed, resumed.frame, .02, route, null).s).toBeCloseTo(32.1, 3)
})

test('start, acceleration, stop, resume, seek and session changes preserve Runtime authority', () => {
  const step = (before: Motion, frame: ReturnType<typeof virtualFrame>) =>
    advanceMotion(before, frame, .05, route, null)
  const stopped = step(initialMotion(), virtualFrame(10, 0, 'running', 'stopped'))
  const start = step(stopped, virtualFrame(10.1, 2))
  expect(start).toMatchObject({ s: 10.1, v: 2 })
  const fast = step(start, virtualFrame(10.4, 6))
  expect(fast.s).toBeCloseTo(10.4, 2)
  const brake = step(fast, virtualFrame(10.35, 0, 'running', 'stopped'))
  expect(brake).toMatchObject({ s: 10.35, v: 0 })
  const pause = step(fast, virtualFrame(10.35, 6, 'paused'))
  expect(step(pause, virtualFrame(10.5, 6))).toMatchObject({ s: 10.5, v: 6 })
  expect(step(fast, virtualFrame(150, 6))).toMatchObject({ s: 50, virtualDistance: 150 })
  expect(step(fast, virtualFrame(1, 6))).toMatchObject({ s: 1, virtualDistance: 1 })
  expect(step(fast, virtualFrame(10.3, 6)).s).toBeGreaterThanOrEqual(fast.s)
  expect(step(fast, { ...virtualFrame(11, 6), sessionId: 'other' }).s).toBe(11)
})

test('dropout and pause reconcile immediately and never extrapolate authoritative distance', () => {
  let motion = advanceMotion(initialMotion(), virtualFrame(101, 8), 0, route, null)
  motion = advanceMotion(motion, virtualFrame(101, 8), .08, route, null)
  const dropout = virtualFrame(101.3, 7, 'running', 'sensor_dropout_braking')
  for (let i = 0; i < 60; i++) motion = advanceMotion(motion, dropout, 1 / 60, route, null)
  expect(motion).toMatchObject({ s: 101.3 % 100, virtualDistance: 101.3 })
  const pause = virtualFrame(101.3, 0, 'paused', 'stopped')
  motion = advanceMotion(motion, pause, .09, route, null)
  expect(motion).toMatchObject({ v: 0, virtualDistance: 101.3 })
})

test('open routes retain negative warmup and positive cooldown, and snap on a phase offset change', () => {
  const open = { ...route, closedLoop: false }
  const at = (distance: number, routeS: number, speed = 10) => {
    const frame = virtualFrame(distance, speed)
    frame.snapshot.virtual_kinematics.route_s_meters = routeS
    frame.snapshot.activity!.step!.remaining_seconds = 5
    return frame
  }
  const warmup = at(200, -99_800)
  let motion = advanceMotion(initialMotion(), warmup, 0, open, null)
  expect(motion).toMatchObject({ s: -99_800, routeOffset: -100_000, arch: null })
  for (let i = 0; i < 50; i++) {
    const previous = motion.s
    motion = advanceMotion(motion, warmup, .016, open, null)
    expect(motion.s).toBeGreaterThanOrEqual(previous)
    expect(motion.s).toBeLessThanOrEqual(-99_798)
  }
  expect(motion.s).toBeGreaterThan(-99_800)
  const leadIn = at(201, 0)
  motion = advanceMotion(motion, leadIn, .016, open, null)
  expect(motion).toMatchObject({ s: 0, virtualDistance: 201, routeOffset: -201, anchorAge: 0, arch: null })
  const cooldown = at(5301, 5100)
  // A long gap in displayed frames re-anchors before testing normal cooldown.
  motion = advanceMotion(motion, cooldown, 2, open, null)
  motion = advanceMotion(motion, cooldown, .016, open, null)
  expect(motion.s).toBeGreaterThan(5100)
  expect(motion.s).toBeLessThanOrEqual(5102)
  expect(motion.arch).toBeNull()
  expect(advanceMotion(initialMotion(110), fixture(), .1, open, null).s).toBeGreaterThan(110)
})

test('downhill zero-power coasting keeps wheel speed while the crank settles and resumes at 5 rpm', () => {
  const frame = fixture({ power: reading(0) })
  const downhill = { ...route, closedLoop: false, sample: () => ({ curvature: 0, visualGrade: -.08 }) }
  const coast: typeof frame = { ...frame, snapshot: { ...frame.snapshot, telemetry: { power: reading(0), cadence: reading(0) },
    virtual_kinematics: { enabled: true, route_s_meters: 3000, distance_meters: 3310, speed_mps: 13 } as Snapshot['virtual_kinematics'] } }
  let motion = { ...initialMotion(3000), rpm: 90, crank: .3 }
  for (let n=0; n<20; n++) motion = advanceMotion(motion, { ...coast }, .1, downhill, undefined)
  expect(motion.v).toBe(13)
  expect(motion.rpm).toBeLessThan(2)
  const rolling = advanceMotion(motion, coast, .1, downhill, undefined)
  expect(rolling.wheel).toBeCloseTo((motion.wheel + 13 / .34 * .1) % (2*Math.PI))
  const pedaling = { ...coast, snapshot: { ...coast.snapshot, telemetry: { power: reading(100), cadence: reading(5) } } }
  const resumed = advanceMotion(rolling, pedaling, .1, downhill, undefined)
  expect(resumed.rpm).toBeGreaterThan(rolling.rpm)
  expect(resumed.rpm).toBeLessThan(5)
})

test('animates crank pedaling while staying locked at s = 0 during pre-start gate (activity === null)', () => {
  const store = new ActivityTelemetryStore()
  store.push({
    runtime: { ready: true, sequence: 1 },
    activity: null,
    devices: { trainer_connection: 'connected' },
    result: { state: 'none' },
    telemetry: { power: reading(220), cadence: reading(90) }
  } as unknown as Snapshot)
  const frame = store.readLatest()!
  let motion = initialMotion(0)
  for (let i = 0; i < 30; i += 1) {
    motion = advanceMotion(motion, { ...frame }, 0.05, route, undefined, 70)
  }
  expect(motion.s).toBe(0)
  expect(motion.v).toBe(0)
  expect(motion.rpm).toBeGreaterThan(60)
  expect(motion.crank).toBeGreaterThan(0)
})
