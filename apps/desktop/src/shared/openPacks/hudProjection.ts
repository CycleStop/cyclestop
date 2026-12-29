import type { RuntimeSnapshot, TelemetryMetricSnapshot } from '../contracts'
import type { HudTelemetryField } from './types'

export type HudFieldStatus = 'live' | 'zero' | 'missing' | 'stale' | 'disconnected'

export interface HudProjectedMetric {
  readonly field: HudTelemetryField
  readonly value: number | null
  readonly formatted: string
  readonly unit: string
  readonly status: HudFieldStatus
}

export interface HudTelemetryFrame {
  readonly sequence: number
  readonly projectedAtMs: number
  readonly fields: Readonly<Record<HudTelemetryField, HudProjectedMetric>>
  readonly droppedRegression: boolean
}

export const HUD_MISSING_PLACEHOLDER = '—'

function formatElapsedSec(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds))
  const h = Math.floor(safe / 3600)
  const m = Math.floor((safe % 3600) / 60)
  const s = safe % 60
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

function projectSensorMetric(
  field: HudTelemetryField,
  observation: TelemetryMetricSnapshot | undefined,
  disconnected: boolean,
  unit: string,
  decimals: number,
  staleAgeSec = 4.0
): HudProjectedMetric {
  if (disconnected) {
    return { field, value: null, formatted: HUD_MISSING_PLACEHOLDER, unit, status: 'disconnected' }
  }
  if (!observation) {
    return { field, value: null, formatted: HUD_MISSING_PLACEHOLDER, unit, status: 'missing' }
  }
  const ageStale =
    observation.received_age_seconds !== null &&
    Number.isFinite(observation.received_age_seconds) &&
    observation.received_age_seconds > staleAgeSec
  if (observation.current === false || ageStale) {
    return { field, value: null, formatted: HUD_MISSING_PLACEHOLDER, unit, status: 'stale' }
  }
  if (observation.value === null || !Number.isFinite(observation.value)) {
    return { field, value: null, formatted: HUD_MISSING_PLACEHOLDER, unit, status: 'missing' }
  }
  const val = observation.value
  const status: HudFieldStatus = val === 0 ? 'zero' : 'live'
  const formatted = decimals > 0 ? val.toFixed(decimals) : String(Math.round(val))
  return { field, value: val, formatted, unit, status }
}

/**
 * Pure immutable read-only projection from a RuntimeSnapshot into the 7 whitelisted
 * HUD fields (`elapsedSec`, `powerW`, `heartRateBpm`, `cadenceRpm`, `gradePct`,
 * `progress01`, optional `speedKmh`).
 *
 * Never mutates the input snapshot and has zero access to BLE/control write paths.
 */
export function projectHudTelemetry(
  snapshot: RuntimeSnapshot | null,
  projectedAtMs: number
): HudTelemetryFrame {
  const devices = (snapshot?.devices ?? {}) as {
    trainer_connection?: string
    hr_connection?: string
  }
  const trainerDisconnected = !snapshot || snapshot.runtime?.ready === false || devices.trainer_connection === 'disconnected'
  const hrDisconnected = !snapshot || snapshot.runtime?.ready === false || devices.hr_connection === 'disconnected'

  const activity = snapshot?.activity as
    | {
        state?: string
        elapsed_seconds?: number
        duration_seconds?: number
        timeline_seconds?: number
      }
    | null
    | undefined

  // 1. elapsedSec (mandatory)
  let elapsedField: HudProjectedMetric
  if (!snapshot || !activity || typeof activity.elapsed_seconds !== 'number' || !Number.isFinite(activity.elapsed_seconds)) {
    elapsedField = {
      field: 'elapsedSec',
      value: null,
      formatted: HUD_MISSING_PLACEHOLDER,
      unit: '',
      status: snapshot ? 'missing' : 'disconnected'
    }
  } else {
    const sec = Math.max(0, activity.elapsed_seconds)
    elapsedField = {
      field: 'elapsedSec',
      value: sec,
      formatted: formatElapsedSec(sec),
      unit: '',
      status: sec === 0 ? 'zero' : 'live'
    }
  }

  // 2. powerW, 3. heartRateBpm, 4. cadenceRpm
  const powerField = projectSensorMetric('powerW', snapshot?.telemetry?.power, trainerDisconnected, 'W', 0)
  const hrField = projectSensorMetric('heartRateBpm', snapshot?.telemetry?.heart_rate, hrDisconnected, 'bpm', 0)
  const cadenceField = projectSensorMetric('cadenceRpm', snapshot?.telemetry?.cadence, trainerDisconnected, 'rpm', 0)

  // 5. gradePct
  const vk = snapshot?.virtual_kinematics
  let gradeField: HudProjectedMetric
  if (trainerDisconnected) {
    gradeField = { field: 'gradePct', value: null, formatted: HUD_MISSING_PLACEHOLDER, unit: '%', status: 'disconnected' }
  } else if (vk && typeof vk.grade_percent === 'number' && Number.isFinite(vk.grade_percent)) {
    const g = vk.grade_percent
    gradeField = {
      field: 'gradePct',
      value: g,
      formatted: `${g > 0 ? '+' : ''}${g.toFixed(1)}`,
      unit: '%',
      status: g === 0 ? 'zero' : 'live'
    }
  } else {
    gradeField = { field: 'gradePct', value: null, formatted: HUD_MISSING_PLACEHOLDER, unit: '%', status: 'missing' }
  }

  // 6. progress01
  let progress01: number | null = null
  const segSession = snapshot?.segment_session
  const segSpan =
    segSession &&
    typeof segSession.segment_end_meters === 'number' &&
    typeof segSession.segment_start_meters === 'number'
      ? segSession.segment_end_meters - segSession.segment_start_meters
      : 0
  if (segSession && segSpan > 0) {
    const done = typeof segSession.segment_distance_covered_meters === 'number'
      ? segSession.segment_distance_covered_meters
      : 0
    progress01 = Math.max(0, Math.min(1, done / segSpan))
  } else if (activity && typeof activity.duration_seconds === 'number' && activity.duration_seconds > 0) {
    const t = typeof activity.timeline_seconds === 'number' ? activity.timeline_seconds : (activity.elapsed_seconds ?? 0)
    progress01 = Math.max(0, Math.min(1, t / activity.duration_seconds))
  }
  const progressField: HudProjectedMetric =
    progress01 === null
      ? {
          field: 'progress01',
          value: null,
          formatted: HUD_MISSING_PLACEHOLDER,
          unit: '%',
          status: snapshot ? 'missing' : 'disconnected'
        }
      : {
          field: 'progress01',
          value: progress01,
          formatted: `${Math.round(progress01 * 100)}`,
          unit: '%',
          status: progress01 === 0 ? 'zero' : 'live'
        }

  // 7. speedKmh (optional)
  let speedField: HudProjectedMetric
  if (trainerDisconnected) {
    speedField = { field: 'speedKmh', value: null, formatted: HUD_MISSING_PLACEHOLDER, unit: 'km/h', status: 'disconnected' }
  } else if (vk?.enabled) {
    if (
      activity?.state === 'created' ||
      activity?.state === 'waiting_for_motion' ||
      (vk.motion_state === 'sensor_dropout_braking' && vk.speed_mps <= 0)
    ) {
      speedField = { field: 'speedKmh', value: null, formatted: HUD_MISSING_PLACEHOLDER, unit: 'km/h', status: 'missing' }
    } else if (Number.isFinite(vk.speed_kmh)) {
      const s = Math.max(0, vk.speed_kmh)
      speedField = {
        field: 'speedKmh',
        value: s,
        formatted: s.toFixed(1),
        unit: 'km/h',
        status: s === 0 ? 'zero' : 'live'
      }
    } else {
      speedField = { field: 'speedKmh', value: null, formatted: HUD_MISSING_PLACEHOLDER, unit: 'km/h', status: 'missing' }
    }
  } else {
    speedField = projectSensorMetric(
      'speedKmh',
      snapshot?.telemetry?.raw_trainer_speed ?? snapshot?.telemetry?.speed,
      trainerDisconnected,
      'km/h',
      1
    )
  }

  return Object.freeze({
    sequence: snapshot?.runtime?.sequence ?? -1,
    projectedAtMs,
    droppedRegression: false,
    fields: Object.freeze({
      elapsedSec: Object.freeze(elapsedField),
      powerW: Object.freeze(powerField),
      heartRateBpm: Object.freeze(hrField),
      cadenceRpm: Object.freeze(cadenceField),
      gradePct: Object.freeze(gradeField),
      progress01: Object.freeze(progressField),
      speedKmh: Object.freeze(speedField)
    })
  })
}

export interface HudTelemetryProjector {
  ingest(snapshot: RuntimeSnapshot | null, nowMs: number, sessionId?: string | null): HudTelemetryFrame
  latest(): HudTelemetryFrame | null
  reset(): void
}

/**
 * Throttled (<= 10 Hz) and monotonic HUD projector.
 * Drops out-of-order / regressive sequence or elapsedSec frames within the same session.
 */
export function createHudTelemetryProjector(refreshHz = 10): HudTelemetryProjector {
  const clampedHz = Math.max(1, Math.min(10, refreshHz))
  const minIntervalMs = Math.ceil(1000 / clampedHz)
  let lastFrame: HudTelemetryFrame | null = null
  let lastSessionId: string | null = null
  let lastSequence = -1
  let lastElapsedSec = -1
  let lastEmitMs = -Infinity

  return {
    ingest(snapshot, nowMs, sessionId = null) {
      if (sessionId !== lastSessionId) {
        lastSessionId = sessionId
        lastSequence = -1
        lastElapsedSec = -1
        lastEmitMs = -Infinity
        lastFrame = null
      }

      const seq = snapshot?.runtime?.sequence ?? -1
      const activity = snapshot?.activity as { elapsed_seconds?: number } | null | undefined
      const elapsed = typeof activity?.elapsed_seconds === 'number' && Number.isFinite(activity.elapsed_seconds)
        ? activity.elapsed_seconds
        : null

      // Drop monotonic regressions within the same session without affecting raw store
      if (
        lastFrame &&
        ((seq >= 0 && lastSequence >= 0 && seq < lastSequence) ||
          (elapsed !== null && lastElapsedSec >= 0 && elapsed < lastElapsedSec))
      ) {
        return Object.freeze({ ...lastFrame, droppedRegression: true })
      }

      // Enforce <= 10 Hz throttle
      if (lastFrame && nowMs - lastEmitMs < minIntervalMs) {
        return lastFrame
      }

      const next = projectHudTelemetry(snapshot, nowMs)
      lastFrame = next
      if (seq >= 0) lastSequence = seq
      if (elapsed !== null) lastElapsedSec = elapsed
      lastEmitMs = nowMs
      return next
    },
    latest() {
      return lastFrame
    },
    reset() {
      lastFrame = null
      lastSessionId = null
      lastSequence = -1
      lastElapsedSec = -1
      lastEmitMs = -Infinity
    }
  }
}
