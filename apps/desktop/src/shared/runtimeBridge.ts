import type {
  CurrentLapSnapshot,
  RuntimeSnapshot,
  TelemetryMetricSnapshot,
  VirtualKinematicsSnapshot
} from './contracts'

/**
 * Frozen Electron Main <-> UtilityProcess (`MessagePort`) contract (`WP-M0-01`).
 *
 * Replaces legacy loopback HTTP+SSE with structured MessagePort RPC + low-frequency
 * `state_snapshot` + high-frequency 20Hz/10Hz `telemetry_delta`.
 * VOICE voice BLE is intentionally excluded per Owner's 2026-12-11 decision and
 * replaced by local desktop Spacebar Push-to-Talk microphone capture.
 */

export type WorkerMethod =
  | 'runtime.init'
  | 'runtime.ping'
  | 'runtime.health'
  | 'runtime.snapshot'
  | 'runtime.shutdown'
  | 'devices.scan'
  | 'devices.discover'
  | 'devices.connect'
  | 'devices.disconnect'
  | 'devices.reconnect'
  | 'devices.recover_control'
  | 'rigsim.auto_connect'
  | 'rigsim.status'
  | 'rigsim.inject_fault'
  | 'rigsim.set_rider'
  | 'rigsim.advance_clock'
  | 'activity.create'
  | 'activity.create_segment'
  | 'activity.start'
  | 'activity.intensity'
  | 'activity.mode'
  | 'activity.segment_enter'
  | 'activity.trainer_difficulty'
  | 'activity.pause'
  | 'activity.resume'
  | 'activity.skip'
  | 'activity.recover_control'
  | 'activity.diagnostic_apply'
  | 'activity.end'
  | 'activity.result'
  | 'activity.diagnostics'
  | 'activity.recover_recordings'
  | 'agent.read_training_state'
  | 'agent.read_workout_details'

export type RigSimInitOptions = {
  autoConnect?: boolean
  seed?: number
  clockScale?: number
  tickIntervalMs?: number
  isPedaling?: boolean
  cadenceRpm?: number
  basePowerWatts?: number
  heartRateBpm?: number
}

export type WorkerInitParams = {
  configPath: string
  fixtureDir?: string
  logPath?: string
  trainingStatePath?: string
  userDataDir?: string
  adapter: 'ble' | 'fake' | 'rigsim'
  rigsimOptions?: RigSimInitOptions
  fakeFailures?: string
  fakeDelays?: string
}

export type WorkerAddonInfo = {
  runtimeVersion: string
  apiSchemaVersion: number
  configSchemaVersion: number
  platform: string
  arch: string
  antPlusSupported: boolean
}

export type WorkerCommandSettlement = {
  request_id: string
  outcome: 'confirmed' | 'noop' | 'rejected' | 'stale' | 'cancelled' | 'error'
  error_code?: string
  detail?: string
}

export type WorkerRequest = {
  kind: 'request'
  id: string
  method: WorkerMethod
  params?: Record<string, unknown>
  timingId?: string
  timeoutMs?: number
}

export type WorkerErrorPayload = {
  code: string
  message: string
  stage?: 'runtime' | 'device'
  settlement?: WorkerCommandSettlement
}

export type WorkerResponse =
  | { kind: 'response'; id: string; ok: true; result: unknown }
  | { kind: 'response'; id: string; ok: false; error: WorkerErrorPayload }

export type TelemetryDeltaActivityClock = {
  elapsed_seconds: number
  timeline_seconds: number
  remaining_seconds: number | null
  step_elapsed_seconds: number | null
  step_remaining_seconds: number | null
  ramp_progress: number | null
  resolved_intent_target_watts: number | null
}

export type TelemetryDeltaActiveSector = {
  index: number
  timer_seconds: number
  elapsed_seconds: number
  avg_power_watts: number | null
  avg_heart_rate_bpm: number | null
  avg_speed_kmh: number | null
  vam_m_per_h: number
}

export type TelemetryDeltaSegmentClock = {
  route_s_meters: number
  distance_to_start_meters: number | null
  segment_distance_covered_meters: number
  segment_distance_remaining_meters: number
  segment_timer_seconds: number
  segment_elapsed_seconds: number
  segment_avg_power_watts: number | null
  segment_avg_heart_rate_bpm: number | null
  vam_rolling_10s_m_per_h: number
  distance_to_turnaround_meters: number | null
  turnaround_progress: number | null
  active_sector?: TelemetryDeltaActiveSector | null
}

/**
 * Compact high-frequency telemetry frame (20Hz Segment / 10Hz Workout).
 *
 * Typical single-mode payload is ~0.9–1.2 KB (upper bound <= 1.6 KB when every optional
 * branch is simultaneously populated in contract tests).
 * Omitted optional fields mean unchanged; resetting `current_lap` or `segment_session`
 * to `null` is delivered exclusively by semantic `state_snapshot` transitions.
 */
export type TelemetryDelta = {
  kind: 'telemetry_delta'
  seq: number
  baseStateSeq: number
  monotonicMs: number
  telemetry: {
    power?: TelemetryMetricSnapshot
    cadence?: TelemetryMetricSnapshot
    heart_rate?: TelemetryMetricSnapshot
    speed?: TelemetryMetricSnapshot
    raw_trainer_speed?: TelemetryMetricSnapshot
  }
  virtual_kinematics?: VirtualKinematicsSnapshot
  current_lap?: CurrentLapSnapshot | null
  activity_clock?: TelemetryDeltaActivityClock
  segment_clock?: TelemetryDeltaSegmentClock
}

export type StateSnapshotPush = {
  kind: 'state_snapshot'
  snapshot: RuntimeSnapshot
}

export type CommandSettledPush = {
  kind: 'command_settled'
  settlement: WorkerCommandSettlement
  snapshot?: RuntimeSnapshot
}

export type WorkerReadyPush = {
  kind: 'ready'
  addon: WorkerAddonInfo
}

export type WorkerPushMessage =
  | WorkerReadyPush
  | StateSnapshotPush
  | TelemetryDelta
  | CommandSettledPush

export type WorkerOutboundMessage = WorkerResponse | WorkerPushMessage

/**
 * Electron `before-quit` budget split (`P1-7`):
 * 3,800ms async Rust release/disconnect/WAL flush + 700ms worker exit wait + 500ms hard kill = 5,000ms.
 */
export const BEFORE_QUIT_BUDGET_MS = {
  total: 5_000 as const,
  runtimeShutdown: 3_800 as const,
  workerExitWait: 700 as const,
  hardKill: 500 as const
}

/** Local desktop Push-to-Talk voice trigger contract (replaces VOICE BLE sidecar, Option A). */
export const LOCAL_VOICE_PTT_DEFAULTS = {
  triggerKey: ' ' as const,
  fallbackPauseKey: 'p' as const,
  sampleRateHz: 16_000 as const,
  channels: 1 as const,
  encoding: 'pcm_s16le' as const
}

/** Parses structured JSON errors thrown across N-API by `cyclekit-napi` (`P1-3`). */
export function parseNativeError(error: unknown): WorkerErrorPayload {
  const rawMessage = error instanceof Error ? error.message : String(error)
  try {
    const parsed = JSON.parse(rawMessage) as Partial<WorkerErrorPayload>
    if (
      parsed &&
      typeof parsed === 'object' &&
      typeof parsed.code === 'string' &&
      typeof parsed.message === 'string'
    ) {
      return {
        code: parsed.code,
        message: parsed.message,
        ...(parsed.stage === 'runtime' || parsed.stage === 'device' ? { stage: parsed.stage } : {}),
        ...(parsed.settlement ? { settlement: parsed.settlement } : {})
      }
    }
  } catch {
    // Non-JSON native error string falls through to generic runtime envelope.
  }
  return {
    code: 'NATIVE_ERROR',
    stage: 'runtime',
    message: rawMessage
  }
}

const VALID_SETTLEMENT_OUTCOMES = new Set([
  'confirmed',
  'noop',
  'rejected',
  'stale',
  'cancelled',
  'error'
])

/** Runtime wire-contract guard shared by worker shim and cross-boundary Rust<->TS tests (`P0-1`). */
export function isValidWorkerPushMessage(value: unknown): value is WorkerPushMessage {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const frame = value as Record<string, unknown>
  switch (frame.kind) {
    case 'ready':
      return Boolean(frame.addon && typeof frame.addon === 'object' && !Array.isArray(frame.addon))
    case 'state_snapshot':
      return Boolean(frame.snapshot && typeof frame.snapshot === 'object' && !Array.isArray(frame.snapshot))
    case 'telemetry_delta':
      return (
        typeof frame.seq === 'number' &&
        Number.isSafeInteger(frame.seq) &&
        typeof frame.baseStateSeq === 'number' &&
        Number.isSafeInteger(frame.baseStateSeq) &&
        typeof frame.monotonicMs === 'number' &&
        Number.isFinite(frame.monotonicMs) &&
        Boolean(frame.telemetry && typeof frame.telemetry === 'object' && !Array.isArray(frame.telemetry)) &&
        !('delta' in frame)
      )
    case 'command_settled': {
      const settlement = frame.settlement as Record<string, unknown> | undefined
      return Boolean(
        settlement &&
          typeof settlement === 'object' &&
          !Array.isArray(settlement) &&
          typeof settlement.request_id === 'string' &&
          typeof settlement.outcome === 'string' &&
          VALID_SETTLEMENT_OUTCOMES.has(settlement.outcome)
      )
    }
    default:
      return false
  }
}
