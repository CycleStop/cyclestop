import type { RuntimeSnapshot } from './contracts'
import type { TelemetryDelta } from './runtimeBridge'

export type MergeTelemetryDeltaResult<T extends RuntimeSnapshot = RuntimeSnapshot> = {
  snapshot: T
  applied: boolean
  dropped: boolean
  needsResync: boolean
}

const TELEMETRY_KEYS = [
  'power',
  'cadence',
  'heart_rate',
  'speed',
  'raw_trainer_speed'
] as const

/**
 * Pure, immutable merger for high-frequency `TelemetryDelta` frames (`P1-5`).
 *
 * Guarantees:
 * - Never mutates `base` or any nested branch in place (preserving `Object.is` / `sameJson` / React memo);
 * - Drops stale/duplicate deltas (`delta.seq <= base.runtime.sequence`);
 * - Flags `needsResync = true` when a semantic `state_snapshot` was missed (`delta.baseStateSeq > base.runtime.sequence`);
 * - Clones only changed hot leaf branches, leaving `operation_log`, `devices`, and untouched sectors shared by reference.
 */
export function mergeTelemetryDelta<T extends RuntimeSnapshot>(
  base: T,
  delta: TelemetryDelta
): MergeTelemetryDeltaResult<T> {
  const currentSeq = base.runtime.sequence
  if (delta.seq <= currentSeq) {
    return { snapshot: base, applied: false, dropped: true, needsResync: false }
  }
  if (delta.baseStateSeq > currentSeq) {
    return { snapshot: base, applied: false, dropped: true, needsResync: true }
  }

  let nextTelemetry = base.telemetry
  for (const key of TELEMETRY_KEYS) {
    const incoming = delta.telemetry[key]
    if (incoming !== undefined) {
      if (nextTelemetry === base.telemetry) {
        nextTelemetry = { ...base.telemetry }
      }
      nextTelemetry[key] = incoming
    }
  }

  let nextActivity = base.activity
  if (delta.activity_clock && base.activity !== null) {
    const clock = delta.activity_clock
    const rawStep = base.activity.step
    let nextStep = rawStep
    if (rawStep && typeof rawStep === 'object' && !Array.isArray(rawStep)) {
      const stepRecord = rawStep as Record<string, unknown>
      nextStep = {
        ...stepRecord,
        ...(clock.step_elapsed_seconds !== null ? { elapsed_seconds: clock.step_elapsed_seconds } : {}),
        ...(clock.step_remaining_seconds !== null ? { remaining_seconds: clock.step_remaining_seconds } : {}),
        ramp_progress: clock.ramp_progress
      }
    }
    nextActivity = {
      ...base.activity,
      elapsed_seconds: clock.elapsed_seconds,
      timeline_seconds: clock.timeline_seconds,
      ...(clock.remaining_seconds !== null ? { remaining_seconds: clock.remaining_seconds } : {}),
      resolved_intent_target_watts: clock.resolved_intent_target_watts,
      ...(nextStep !== rawStep ? { step: nextStep } : {})
    }
  }

  let nextSegmentSession = base.segment_session
  if (delta.segment_clock && base.segment_session != null) {
    const segClock = delta.segment_clock
    let nextSectors = base.segment_session.sectors
    if (segClock.active_sector && Array.isArray(base.segment_session.sectors)) {
      const active = segClock.active_sector
      const idx = base.segment_session.sectors.findIndex((sector) => sector.index === active.index)
      if (idx !== -1) {
        nextSectors = base.segment_session.sectors.slice()
        nextSectors[idx] = {
          ...base.segment_session.sectors[idx],
          timer_seconds: active.timer_seconds,
          elapsed_seconds: active.elapsed_seconds,
          avg_power_watts: active.avg_power_watts,
          avg_heart_rate_bpm: active.avg_heart_rate_bpm,
          avg_speed_kmh: active.avg_speed_kmh,
          vam_m_per_h: active.vam_m_per_h
        }
      }
    }
    nextSegmentSession = {
      ...base.segment_session,
      route_s_meters: segClock.route_s_meters,
      distance_to_start_meters: segClock.distance_to_start_meters,
      segment_distance_covered_meters: segClock.segment_distance_covered_meters,
      segment_distance_remaining_meters: segClock.segment_distance_remaining_meters,
      segment_timer_seconds: segClock.segment_timer_seconds,
      segment_elapsed_seconds: segClock.segment_elapsed_seconds,
      segment_avg_power_watts: segClock.segment_avg_power_watts,
      segment_avg_heart_rate_bpm: segClock.segment_avg_heart_rate_bpm,
      vam_rolling_10s_m_per_h: segClock.vam_rolling_10s_m_per_h,
      distance_to_turnaround_meters: segClock.distance_to_turnaround_meters,
      turnaround_progress: segClock.turnaround_progress,
      sectors: nextSectors
    }
  }

  const nextSnapshot = {
    ...base,
    runtime: {
      ...base.runtime,
      sequence: delta.seq
    },
    telemetry: nextTelemetry,
    ...(delta.virtual_kinematics !== undefined ? { virtual_kinematics: delta.virtual_kinematics } : {}),
    ...(delta.current_lap !== undefined ? { current_lap: delta.current_lap } : {}),
    ...(nextActivity !== base.activity ? { activity: nextActivity } : {}),
    ...(nextSegmentSession !== base.segment_session ? { segment_session: nextSegmentSession } : {})
  } as T

  return {
    snapshot: nextSnapshot,
    applied: true,
    dropped: false,
    needsResync: false
  }
}
