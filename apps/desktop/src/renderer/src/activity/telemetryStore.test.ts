import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { TelemetryDelta } from '../../../shared/runtimeBridge'
import type { Snapshot } from '../api'
import { ActivityTelemetryStore } from './telemetryStore'

function frame(sequence: number, id = 'session-a'): Snapshot {
  return {
    runtime: { ready: true, sequence, active_alerts: [] },
    diagnostics: { session_id: id, anomaly_count: 0, report_ready: false },
    activity: { state: 'running', elapsed_seconds: sequence / 15, step: { index: 0 },
      global_mode: 'erg', resolved_intent_mode: 'erg', resolved_intent_target_watts: 140, intensity_percent: 100 },
    devices: { trainer_connection: 'connected', hr_connection: 'connected', applied_control: { status: 'confirmed' } },
    telemetry: { power: { value: sequence, current: true }, cadence: { value: 86, current: true },
      heart_rate: { value: 120, current: false } },
    result: { state: 'none' }
  } as unknown as Snapshot
}

describe('ActivityTelemetryStore', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(0) })
  afterEach(() => vi.useRealTimers())

  test('15 Hz writes coalesce into 5 Hz HUD delivery, without hiding the freshest frame', () => {
    const store = new ActivityTelemetryStore()
    const notify = vi.fn()
    const stop = store.subscribeThrottled(notify)
    for (let i = 0; i < 15; i++) {
      vi.advanceTimersByTime(i === 0 ? 0 : 66)
      const snapshot = frame(i)
      store.push(snapshot)
      const latest = store.readLatest()
      const count = notify.mock.calls.length
      expect(latest?.snapshot).toBe(snapshot)
      expect(store.readLatest()).toBe(latest)
      expect(latest?.sample?.power).toBe(i)
      expect(notify).toHaveBeenCalledTimes(count)
    }
    expect(notify).toHaveBeenCalledTimes(5)
    vi.advanceTimersByTime(76)
    expect(notify).toHaveBeenCalledTimes(6)
    store.push(frame(15))
    stop()
    vi.advanceTimersByTime(250)
    expect(notify).toHaveBeenCalledTimes(6)
  })

  test('60 Hz scene reads see optional speed immediately without extra HUD notifications', () => {
    const store = new ActivityTelemetryStore()
    const notify = vi.fn()
    store.subscribeThrottled(notify)
    const speed = { value: 38.5, source: 'trainer', current: true,
      received_at: '2026-12-01T00:00:00Z', received_age_seconds: 0 }
    store.push(frame(0)) // Older runtime.
    expect(store.readLatest()?.snapshot.telemetry.speed).toBeUndefined()

    for (let i = 1; i <= 60; i++) {
      vi.advanceTimersByTime(i % 3 === 0 ? 16 : 17)
      if (i % 4 === 1) {
        const next = frame(i)
        next.telemetry.speed = {
          ...speed, value: 38.5 + i, current: i < 9, received_age_seconds: i < 9 ? 0 : 2.501
        }
        const notified = notify.mock.calls.length
        store.push(next)
        expect(store.readLatest()?.snapshot.telemetry.speed).toEqual(next.telemetry.speed)
        expect(store.readLatest()?.sample?.fresh).toMatchObject({ power: true, cadence: true })
        // Speed's arrival and staleness do not bypass the HUD throttle.
        expect(notify).toHaveBeenCalledTimes(notified)
      }
      const notified = notify.mock.calls.length
      expect(store.readLatest()?.snapshot.telemetry.speed?.received_at).toBe(speed.received_at)
      expect(notify).toHaveBeenCalledTimes(notified)
    }
    expect(store.readLatest()?.snapshot.telemetry.speed?.current).toBe(false)
    expect(notify).toHaveBeenCalledTimes(6)

    const staleCore = frame(61)
    staleCore.telemetry.speed = speed
    staleCore.telemetry.power.current = false
    staleCore.telemetry.cadence.current = false
    store.push(staleCore)
    expect(store.readLatest()?.sample?.fresh).toMatchObject({ power: false, cadence: false })
    expect(notify).toHaveBeenCalledTimes(7) // Only the core change bypasses.
  })

  test('speed leaf batches live changes, emits freshness edges immediately and never reaches 2D', () => {
    const store = new ActivityTelemetryStore()
    const baseline = frame(1)
    const speed = { value: 42, source: 'trainer', current: true, received_at: null, received_age_seconds: 0 }
    let sequence = 1
    const pushSpeed = (value: number, current = true) => store.push({
      ...baseline, runtime: { ...baseline.runtime, sequence: ++sequence },
      telemetry: { ...baseline.telemetry, speed: { ...speed, value, current } }
    })
    store.push(baseline)
    const hud = vi.fn()
    store.subscribeThrottled(hud)
    const history = store.readHistory()
    const leaf = vi.fn(() => store.readSpeedDisplay())
    const stop = store.subscribeSpeedDisplay(leaf)
    pushSpeed(42)
    expect(leaf).toHaveReturnedWith('42.0')
    pushSpeed(42.03)
    vi.advanceTimersByTime(200)
    expect(leaf).toHaveBeenCalledTimes(1)
    pushSpeed(43)
    pushSpeed(44)
    pushSpeed(45)
    vi.advanceTimersByTime(199)
    expect(leaf).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(1)
    expect(leaf).toHaveLastReturnedWith('45.0')
    pushSpeed(46)
    pushSpeed(46, false)
    expect(leaf).toHaveLastReturnedWith('—')
    pushSpeed(0)
    expect(leaf).toHaveLastReturnedWith('0.0')
    vi.advanceTimersByTime(200)
    expect(leaf).toHaveBeenCalledTimes(5)
    expect(hud).not.toHaveBeenCalled()
    expect(store.readHistory()).toEqual(history)
    pushSpeed(49)
    expect(leaf).toHaveBeenCalledTimes(6)
    pushSpeed(50)
    stop()
    vi.advanceTimersByTime(250)
    expect(leaf).toHaveBeenCalledTimes(6)
  })

  test('speed-only arrival, change and expiry never notify 2D or append history', () => {
    const store = new ActivityTelemetryStore()
    const notify = vi.fn()
    store.subscribeThrottled(notify)
    const initial = frame(0)
    store.push(initial)
    const speed = { value: 31, source: 'trainer', current: true,
      received_at: '2026-12-01T00:00:00Z', received_age_seconds: 0 }
    const updates = [undefined, speed, { ...speed, value: 33 },
      { ...speed, value: 33, current: false, received_age_seconds: 2.501 }]
    for (const [i, observation] of updates.entries()) {
      vi.advanceTimersByTime(i === 2 ? 250 : 50)
      const next = structuredClone(initial)
      next.runtime.sequence = i + 1
      if (observation) next.telemetry.speed = observation
      store.push(next)
      expect(store.readLatest()?.snapshot.telemetry.speed).toEqual(observation)
      expect(notify).toHaveBeenCalledTimes(1)
    }
    vi.runAllTimers()
    expect(notify).toHaveBeenCalledTimes(1)
    expect(store.readHistory()).toHaveLength(1)
  })

  test('speed-only snapshots ignore sub-display age drift but notify on a visible age change', () => {
    const store = new ActivityTelemetryStore()
    const notify = vi.fn()
    store.subscribeThrottled(notify)
    const baseline = frame(0)
    const receivedAt = '2026-12-01T00:00:00Z'
    for (const metric of ['power', 'cadence'] as const) {
      Object.assign(baseline.telemetry[metric], { source: 'trainer', received_at: receivedAt, received_age_seconds: 0 })
    }
    store.push(baseline)

    vi.advanceTimersByTime(20)
    const speedOnly = structuredClone(baseline)
    speedOnly.runtime.sequence++
    speedOnly.telemetry.speed = {
      value: 38.5, source: 'trainer', current: true,
      received_at: '2026-12-01T00:00:00.020Z', received_age_seconds: 0
    }
    speedOnly.telemetry.power.received_age_seconds = 0.02
    speedOnly.telemetry.cadence.received_age_seconds = 0.02
    store.push(speedOnly)
    const latest = store.readLatest()?.snapshot.telemetry
    expect(latest?.speed?.value).toBe(38.5)
    expect(latest?.power.received_age_seconds).toBe(0.02)
    expect(latest?.cadence.received_age_seconds).toBe(0.02)
    expect(store.readHistory()).toHaveLength(1)
    expect(notify).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)

    vi.advanceTimersByTime(100)
    const visibleAge = structuredClone(speedOnly)
    visibleAge.runtime.sequence++
    visibleAge.telemetry.speed!.received_age_seconds = 0.1
    visibleAge.telemetry.power.received_age_seconds = 0.12
    visibleAge.telemetry.cadence.received_age_seconds = 0.12
    store.push(visibleAge)
    expect(store.readHistory()).toHaveLength(1)
    expect(notify).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(80)
    expect(notify).toHaveBeenCalledTimes(2)
    expect(store.readLatest()?.snapshot.telemetry.power.received_age_seconds).toBe(0.12)
  })

  test.each([
    ['pause', (s: Snapshot) => { s.activity!.state = 'paused' }],
    ['end', (s: Snapshot) => { s.activity!.state = 'ended' }],
    ['error', (s: Snapshot) => { s.activity!.state = 'error' }],
    ['step', (s: Snapshot) => { s.activity!.step.index++ }],
    ['mode', (s: Snapshot) => { s.activity!.global_mode = 'free_ride' }],
    ['target', (s: Snapshot) => { s.activity!.resolved_intent_target_watts = 150 }],
    ['intensity', (s: Snapshot) => { s.activity!.intensity_percent++ }],
    ['telemetry expires', (s: Snapshot) => { s.telemetry.power.current = false }],
    ['disconnect', (s: Snapshot) => { s.devices.trainer_connection = 'disconnected' }],
    ['control pending', (s: Snapshot) => { s.devices.applied_control.status = 'pending' }],
    ['alert', (s: Snapshot) => { s.runtime.active_alerts!.push({ id: 'a', code: 'release', priority: 1, message_key: 'release' }) }]
  ] as const)('%s immediately bypasses a pending throttle', (_label, change) => {
    const store = new ActivityTelemetryStore()
    const notify = vi.fn()
    store.subscribeThrottled(notify)
    store.push(frame(0))
    store.push(frame(1))
    expect(notify).toHaveBeenCalledTimes(1)
    const semantic = frame(2)
    change(semantic)
    store.push(semantic)
    expect(store.readLatest()?.snapshot).toBe(semantic)
    expect(notify).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(200)
    expect(notify).toHaveBeenCalledTimes(2)
  })

  test('ring wraps chronologically, keeps gaps and clears immediately for another session', () => {
    const store = new ActivityTelemetryStore(3)
    for (let i = 0; i < 5; i++) store.push(frame(i))
    const old = store.readHistory()
    expect(old.map(sample => sample.power)).toEqual([2, 3, 4])
    expect(old[0]).toMatchObject({ heart_rate: null, targetPower: 140, fresh: { heart_rate: false } })
    store.push(frame(5, 'session-b'))
    expect(store.readHistory().map(sample => sample.power)).toEqual([5])
    store.push(frame(5, 'session-b'))
    expect(store.readHistory()).toHaveLength(1)
    expect(old).toHaveLength(3)
    store.clear()
    expect(store.readLatest()).toBeNull()
    expect(store.readHistory()).toEqual([])
  })
})

test('virtual gauge distinguishes pre-start, coasting, stalled dropout and raw fallback', () => {
  const store = new ActivityTelemetryStore()
  const base = frame(1)
  const raw = { ...base.telemetry.power, value: 0 }
  const snapshot: Snapshot = { ...base, telemetry: { ...base.telemetry, speed: { ...raw, value: 45 }, raw_trainer_speed: raw },
    virtual_kinematics: {
      enabled: true, route_id: 'alpine-lakeside', motion_state: 'coasting',
      distance_meters: 50, route_s_meters: 50, speed_mps: 8, speed_kmh: 28.8,
      altitude_meters: 9, grade_ratio: 0, grade_percent: 0, total_ascent_meters: 0, total_descent_meters: 0
    }
  }
  store.push({ ...snapshot, activity: { ...snapshot.activity!, state: 'waiting_for_motion' } })
  expect(store.readSpeedDisplay()).toBe('—')
  store.push(snapshot)
  expect(store.readSpeedDisplay()).toBe('28.8')
  expect(store.readSpeedLabel()).toBe('虚拟速度')
  const stopped = { ...snapshot.virtual_kinematics!, speed_mps: 0, speed_kmh: 0 }
  store.push({ ...snapshot, virtual_kinematics: { ...stopped, motion_state: 'sensor_dropout_braking' } })
  expect(store.readSpeedDisplay()).toBe('—')
  store.push({ ...snapshot, virtual_kinematics: { ...stopped, motion_state: 'stopped' } })
  expect(store.readSpeedDisplay()).toBe('0.0')
  store.push({ ...snapshot, virtual_kinematics: { ...stopped, enabled: false } })
  expect(store.readSpeedDisplay()).toBe('0.0')
  expect(store.readSpeedLabel()).toBe('骑行台速度')
})

test('keeps running step averages after history eviction and ignores stale, duplicate and paused frames', () => {
  const store = new ActivityTelemetryStore(1)
  const push = (sequence: number, value: number, index = 0, state: 'running' | 'paused' = 'running', session = 'session-a') => {
    const next = frame(sequence, session)
    next.activity!.step.index = index
    next.activity!.state = state
    next.telemetry.heart_rate = { ...next.telemetry.heart_rate, value, current: sequence !== 2 }
    store.push(next)
  }
  push(1, 130)
  push(1, 200)
  push(2, 200)
  push(3, 250, 0, 'paused')
  push(4, 138)
  push(5, 150, 1)
  expect(store.readHistory()).toHaveLength(1)
  expect(store.readStepAverage(0, 'power')).toBeCloseTo(7 / 3)
  expect(store.readStepAverage(0, 'heart_rate')).toBe(134)
  expect(store.readStepAverage(0, 'cadence')).toBe(86)
  expect(store.readStepAverage(1, 'heart_rate')).toBe(150)
  push(6, 151, 1, 'running', 'session-b')
  expect(store.readStepAverage(0, 'heart_rate')).toBeNull()
  expect(store.readStepAverage(1, 'heart_rate')).toBe(151)
  store.clear()
  expect(store.readStepAverage(1, 'heart_rate')).toBeNull()
})

describe('ActivityTelemetryStore 20Hz TelemetryDelta merging', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(0) })
  afterEach(() => vi.useRealTimers())

  test('merges 20Hz TelemetryDelta stream immutably with zero full snapshot pulls and preserves untouched subtrees', () => {
    const store = new ActivityTelemetryStore()
    const base = frame(10)
    const operationLog = [{ event_id: 'e1', occurred_at: 1, code: 'boot', kind: null, message: 'ok' }]
    base.operation_log = operationLog
    store.push(base)

    const hudNotify = vi.fn()
    store.subscribeThrottled(hudNotify)

    for (let i = 1; i <= 40; i++) {
      vi.advanceTimersByTime(50) // 20Hz
      const delta: TelemetryDelta = {
        kind: 'telemetry_delta',
        seq: 10 + i,
        baseStateSeq: 10,
        monotonicMs: 1000 + i * 50,
        telemetry: {
          power: { value: 200 + i, source: 'trainer', received_at: null, received_age_seconds: 0.05, current: true },
          cadence: { value: 90, source: 'trainer', received_at: null, received_age_seconds: 0.05, current: true }
        },
        virtual_kinematics: {
          enabled: true,
          route_id: 'alpine-lakeside',
          motion_state: 'pedaling',
          speed_mps: 9.0,
          speed_kmh: 32.4,
          distance_meters: i * 0.45,
          route_s_meters: i * 0.45,
          altitude_meters: 10,
          grade_ratio: 0.02,
          grade_percent: 2.0,
          total_ascent_meters: 1,
          total_descent_meters: 0
        },
        activity_clock: {
          elapsed_seconds: 10 / 15 + i * 0.05,
          timeline_seconds: 10 / 15 + i * 0.05,
          remaining_seconds: 500 - i * 0.05,
          step_elapsed_seconds: i * 0.05,
          step_remaining_seconds: 300 - i * 0.05,
          ramp_progress: null,
          resolved_intent_target_watts: 140
        }
      }
      const res = store.applyDelta(delta)
      expect(res).toEqual({ applied: true, dropped: false, needsResync: false })
    }

    const latest = store.readLatest()
    expect(latest?.snapshot.runtime.sequence).toBe(50)
    expect(latest?.sample?.power).toBe(240)
    expect(latest?.snapshot.virtual_kinematics?.speed_kmh).toBe(32.4)
    // Immutable reference preservation: untouched heavy trees keep exact object identity.
    expect(latest?.snapshot).not.toBe(base)
    expect(latest?.snapshot.devices).toBe(base.devices)
    expect(latest?.snapshot.operation_log).toBe(operationLog)
    expect(base.runtime.sequence).toBe(10)
    // 20Hz writes (2000ms) coalesce cleanly into 5Hz HUD updates instead of 40 rerenders.
    expect(hudNotify.mock.calls.length).toBeLessThanOrEqual(11)
  })

  test('drops stale deltas and requests resync on baseStateSeq gap or missing base snapshot', () => {
    const store = new ActivityTelemetryStore()
    const gapBeforeBase: TelemetryDelta = {
      kind: 'telemetry_delta',
      seq: 5,
      baseStateSeq: 4,
      monotonicMs: 500,
      telemetry: {}
    }
    expect(store.applyDelta(gapBeforeBase)).toEqual({ applied: false, dropped: true, needsResync: true })

    store.push(frame(10))
    expect(
      store.applyDelta({
        kind: 'telemetry_delta',
        seq: 10,
        baseStateSeq: 9,
        monotonicMs: 1_000,
        telemetry: {}
      })
    ).toEqual({ applied: false, dropped: true, needsResync: false })

    expect(
      store.applyDelta({
        kind: 'telemetry_delta',
        seq: 15,
        baseStateSeq: 12,
        monotonicMs: 1_500,
        telemetry: {}
      })
    ).toEqual({ applied: false, dropped: true, needsResync: true })
    expect(store.readLatest()?.snapshot.runtime.sequence).toBe(10)
  })

  test('virtual_kinematics-only and speed-only TelemetryDelta frames never wake 2D HUD subscribers', () => {
    const store = new ActivityTelemetryStore()
    store.push(frame(10))
    const hud = vi.fn()
    const speedLeaf = vi.fn(() => store.readSpeedDisplay())
    store.subscribeThrottled(hud)
    store.subscribeSpeedDisplay(speedLeaf)

    for (let i = 1; i <= 10; i++) {
      vi.advanceTimersByTime(50)
      const res = store.applyDelta({
        kind: 'telemetry_delta',
        seq: 10 + i,
        baseStateSeq: 10,
        monotonicMs: 1_000 + i * 50,
        telemetry: {
          speed: { value: 30 + i, source: 'trainer', received_at: null, received_age_seconds: 0.05, current: true }
        },
        virtual_kinematics: {
          enabled: true,
          route_id: 'alpine-lakeside',
          motion_state: 'pedaling',
          speed_mps: (30 + i) / 3.6,
          speed_kmh: 30 + i,
          distance_meters: i * 10,
          route_s_meters: i * 10,
          altitude_meters: 10,
          grade_ratio: 0,
          grade_percent: 0,
          total_ascent_meters: 0,
          total_descent_meters: 0
        }
      })
      expect(res.applied).toBe(true)
    }
    vi.advanceTimersByTime(250)
    expect(hud).not.toHaveBeenCalled()
    expect(speedLeaf).toHaveBeenCalled()
    expect(store.readSpeedDisplay()).toBe('40.0')
  })

  test('setSceneLoading(true) suppresses non-semantic 20Hz HUD notifications while keeping latest fresh and flushing on ready', () => {
    const store = new ActivityTelemetryStore()
    store.push(frame(1))
    const hud = vi.fn()
    store.subscribeThrottled(hud)
    store.setSceneLoading(true)

    for (let i = 2; i <= 12; i++) {
      vi.advanceTimersByTime(50)
      store.push(frame(i))
    }
    expect(store.readLatest()?.snapshot.runtime.sequence).toBe(12)
    expect(hud).not.toHaveBeenCalled()

    // Semantic transition (e.g. trainer disconnect) still notifies immediately during loading.
    const disconnected = frame(13)
    disconnected.devices.trainer_connection = 'disconnected'
    store.push(disconnected)
    expect(hud).toHaveBeenCalledTimes(1)

    // Non-semantic push while loading defers until setSceneLoading(false) flushes once.
    vi.advanceTimersByTime(50)
    const afterReconnect = frame(14)
    afterReconnect.devices.trainer_connection = 'disconnected'
    store.push(afterReconnect)
    expect(hud).toHaveBeenCalledTimes(1)

    store.setSceneLoading(false)
    expect(hud).toHaveBeenCalledTimes(2)
  })
})
