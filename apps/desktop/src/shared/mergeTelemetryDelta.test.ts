import { describe, expect, it } from 'vitest'

import type { RuntimeSnapshot } from './contracts'
import { mergeTelemetryDelta } from './mergeTelemetryDelta'
import {
  BEFORE_QUIT_BUDGET_MS,
  isValidWorkerPushMessage,
  parseNativeError,
  type TelemetryDelta
} from './runtimeBridge'

function makeBaseSnapshot(): RuntimeSnapshot {
  return {
    runtime: { ready: true, sequence: 10 },
    telemetry: {
      power: { value: 180, source: 'trainer', received_at: '2026-12-11T00:00:10Z', received_age_seconds: 0.2, current: true },
      cadence: { value: 85, source: 'trainer', received_at: '2026-12-11T00:00:10Z', received_age_seconds: 0.2, current: true }
    },
    activity: {
      state: 'running',
      elapsed_seconds: 10,
      timeline_seconds: 10,
      remaining_seconds: 590,
      resolved_intent_target_watts: 180,
      step: {
        index: 0,
        id: 'step-1',
        elapsed_seconds: 10,
        remaining_seconds: 290,
        duration_seconds: 300,
        ramp_progress: 0.03
      }
    },
    segment_session: {
      loop_enabled: false,
      next_segment_id: null,
      next_segment_name: null,
      turnaround_meters: null,
      distance_to_turnaround_meters: null,
      turnaround_progress: null,
      turnaround_count: 0,
      active_effort_number: 1,
      completed_efforts: [],
      segment_id: 'seg-1',
      segment_name: 'Alpe',
      phase: 'in_segment',
      warmup_enabled: false,
      trainer_difficulty_percent: 100,
      min_trainer_difficulty_percent: 100,
      route_s_meters: 100,
      segment_start_meters: 0,
      segment_end_meters: 2000,
      total_track_meters: 2000,
      distance_to_start_meters: null,
      segment_distance_covered_meters: 100,
      segment_distance_remaining_meters: 1900,
      segment_timer_seconds: 10,
      segment_elapsed_seconds: 10,
      segment_avg_power_watts: 180,
      segment_avg_heart_rate_bpm: 140,
      vam_rolling_10s_m_per_h: 800,
      clean_effort: true,
      current_sector_index: 0,
      sectors: [
        {
          id: 's0', index: 0, name: 'S1', start_meters: 0, end_meters: 1000,
          distance_meters: 1000, avg_grade_percent: 6, status: 'active',
          timer_seconds: 10, elapsed_seconds: 10, avg_power_watts: 180,
          avg_heart_rate_bpm: 140, avg_speed_kmh: 20, vam_m_per_h: 800
        },
        {
          id: 's1', index: 1, name: 'S2', start_meters: 1000, end_meters: 2000,
          distance_meters: 1000, avg_grade_percent: 8, status: 'upcoming',
          timer_seconds: null, elapsed_seconds: null, avg_power_watts: null,
          avg_heart_rate_bpm: null, avg_speed_kmh: null, vam_m_per_h: null
        }
      ],
      locked_finish: null
    },
    operation_log: [{ event_id: 'e1', occurred_at: 1, code: 'ok', kind: null, message: 'boot' }]
  }
}

describe('mergeTelemetryDelta', () => {
  it('merges hot fields immutably while preserving untouched reference identity', () => {
    const base = makeBaseSnapshot()
    const delta: TelemetryDelta = {
      kind: 'telemetry_delta',
      seq: 11,
      baseStateSeq: 10,
      monotonicMs: 11_050,
      telemetry: {
        power: { value: 220, source: 'trainer', received_at: '2026-12-11T00:00:11Z', received_age_seconds: 0.05, current: true },
        raw_trainer_speed: { value: 31.5, source: 'trainer', received_at: null, received_age_seconds: 0.05, current: true }
      },
      activity_clock: {
        elapsed_seconds: 11,
        timeline_seconds: 11,
        remaining_seconds: 589,
        step_elapsed_seconds: 11,
        step_remaining_seconds: 289,
        ramp_progress: 0.04,
        resolved_intent_target_watts: 220
      },
      segment_clock: {
        route_s_meters: 120,
        distance_to_start_meters: null,
        segment_distance_covered_meters: 120,
        segment_distance_remaining_meters: 1880,
        segment_timer_seconds: 11,
        segment_elapsed_seconds: 11,
        segment_avg_power_watts: 200,
        segment_avg_heart_rate_bpm: 145,
        vam_rolling_10s_m_per_h: 920,
        distance_to_turnaround_meters: null,
        turnaround_progress: null,
        active_sector: {
          index: 0,
          timer_seconds: 11,
          elapsed_seconds: 11,
          avg_power_watts: 200,
          avg_heart_rate_bpm: 145,
          avg_speed_kmh: 22.5,
          vam_m_per_h: 920
        }
      }
    }

    const result = mergeTelemetryDelta(base, delta)
    expect(result.applied).toBe(true)
    expect(result.dropped).toBe(false)
    expect(result.needsResync).toBe(false)
    expect(result.snapshot).not.toBe(base)
    expect(result.snapshot.runtime.sequence).toBe(11)
    expect(result.snapshot.telemetry.power?.value).toBe(220)
    expect(result.snapshot.telemetry.cadence?.value).toBe(85)
    expect(result.snapshot.telemetry.raw_trainer_speed?.value).toBe(31.5)
    expect(result.snapshot.activity?.elapsed_seconds).toBe(11)
    expect((result.snapshot.activity?.step as { elapsed_seconds?: number } | undefined)?.elapsed_seconds).toBe(11)
    expect(result.snapshot.segment_session?.route_s_meters).toBe(120)
    expect(result.snapshot.segment_session?.sectors[0].avg_power_watts).toBe(200)
    // Untouched sectors and heavy static trees keep referential identity.
    expect(result.snapshot.segment_session?.sectors[1]).toBe(base.segment_session?.sectors[1])
    expect(result.snapshot.operation_log).toBe(base.operation_log)
    // Original base remains completely unmutated.
    expect(base.runtime.sequence).toBe(10)
    expect(base.telemetry.power?.value).toBe(180)
    expect(base.segment_session?.sectors[0].avg_power_watts).toBe(180)
  })

  it('drops stale deltas and requests resync when baseStateSeq jumps ahead', () => {
    const base = makeBaseSnapshot()
    const stale = mergeTelemetryDelta(base, {
      kind: 'telemetry_delta',
      seq: 10,
      baseStateSeq: 9,
      monotonicMs: 10_000,
      telemetry: {}
    })
    expect(stale).toEqual({ snapshot: base, applied: false, dropped: true, needsResync: false })

    const gap = mergeTelemetryDelta(base, {
      kind: 'telemetry_delta',
      seq: 15,
      baseStateSeq: 12,
      monotonicMs: 15_000,
      telemetry: {}
    })
    expect(gap).toEqual({ snapshot: base, applied: false, dropped: true, needsResync: true })
  })
})

describe('runtimeBridge error & push validation', () => {
  it('parses structured cyclekit-napi JSON errors and keeps before-quit budget within 5s', () => {
    expect(
      BEFORE_QUIT_BUDGET_MS.runtimeShutdown +
        BEFORE_QUIT_BUDGET_MS.workerExitWait +
        BEFORE_QUIT_BUDGET_MS.hardKill
    ).toBe(BEFORE_QUIT_BUDGET_MS.total)

    const parsed = parseNativeError(
      new Error(JSON.stringify({ code: 'BLE_ADAPTER_NOT_IMPLEMENTED', stage: 'device', message: 'stub' }))
    )
    expect(parsed).toEqual({
      code: 'BLE_ADAPTER_NOT_IMPLEMENTED',
      stage: 'device',
      message: 'stub'
    })
  })

  it('rejects nested delta wrapper and validates flat telemetry_delta & command_settled', () => {
    expect(
      isValidWorkerPushMessage({
        kind: 'telemetry_delta',
        delta: { seq: 1 }
      })
    ).toBe(false)

    expect(
      isValidWorkerPushMessage({
        kind: 'telemetry_delta',
        seq: 11,
        baseStateSeq: 10,
        monotonicMs: 123,
        telemetry: {}
      })
    ).toBe(true)

    expect(
      isValidWorkerPushMessage({
        kind: 'command_settled',
        settlement: { request_id: 'r1', outcome: 'confirmed' }
      })
    ).toBe(true)
  })
})
