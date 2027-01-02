import type { CatalogSegment } from '../../shared/segmentContracts'
import type { DiagnosticEvent, RuntimeDevice, RuntimeDeviceProjection, RuntimeStatus, Snapshot } from './api'
import type { CatalogWorkout } from './workoutCatalog'

export type EndIntent = { sessionId: string | null; requestId: string }

export function shouldAutoFallback(status: RuntimeStatus, intent: EndIntent | null): boolean {
  return Boolean(intent && (status.state === 'failed' || status.state === 'lost'))
}

function sameRuntimeDevices(a: readonly RuntimeDevice[], b: readonly RuntimeDevice[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const left = a[i]
    const right = b[i]
    if (left === right) continue
    if (left.id !== right.id || left.kind !== right.kind || left.label !== right.label) return false
  }
  return true
}

function sameScanState(
  a: Snapshot['devices']['scan'] | undefined,
  b: Snapshot['devices']['scan'] | undefined
): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return a.generation === b.generation &&
    a.status === b.status &&
    a.started_at === b.started_at &&
    a.deadline === b.deadline &&
    sameRuntimeDevices(a.devices, b.devices)
}

function sameDeviceOperation(
  a: RuntimeDeviceProjection['operation'] | undefined,
  b: RuntimeDeviceProjection['operation'] | undefined
): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return a.generation === b.generation &&
    a.status === b.status &&
    a.device_id === b.device_id &&
    a.error === b.error &&
    a.label === b.label &&
    a.capability_error === b.capability_error
}

// Raw activity telemetry never changes the shell projection. Device discovery
// and terminal transitions still update the shell independently of the HUD.
export function shellChanged(previous: Snapshot | null, next: Snapshot | null): boolean {
  if (previous === next) return false
  if (!previous || !next) return true
  return previous.runtime.ready !== next.runtime.ready ||
    previous.diagnostics?.session_id !== next.diagnostics?.session_id ||
    previous.segment_session?.segment_id !== next.segment_session?.segment_id ||
    previous.devices?.capabilities?.supports_simulation !== next.devices?.capabilities?.supports_simulation ||
    previous.activity?.state !== next.activity?.state ||
    previous.activity?.end_operation?.id !== next.activity?.end_operation?.id ||
    previous.activity?.end_operation?.request_id !== next.activity?.end_operation?.request_id ||
    previous.activity?.end_operation?.status !== next.activity?.end_operation?.status ||
    previous.result?.state !== next.result?.state || previous.result?.activityId !== next.result?.activityId ||
    previous.fit_recording?.state !== next.fit_recording?.state ||
    previous.fit_recording?.wal_status !== next.fit_recording?.wal_status ||
    previous.fit_recording?.fit_available !== next.fit_recording?.fit_available ||
    previous.fit_recording?.error_code !== next.fit_recording?.error_code ||
    previous.in_flight_command?.id !== next.in_flight_command?.id ||
    previous.last_error?.at !== next.last_error?.at ||
    previous.devices?.trainer_connection !== next.devices?.trainer_connection ||
    previous.devices?.hr_connection !== next.devices?.hr_connection ||
    previous.devices?.trainer?.connection_generation !== next.devices?.trainer?.connection_generation ||
    previous.devices?.heart_rate?.connection_generation !== next.devices?.heart_rate?.connection_generation ||
    !sameScanState(previous.devices?.scan, next.devices?.scan) ||
    !sameDeviceOperation(previous.devices?.trainer?.operation, next.devices?.trainer?.operation) ||
    !sameDeviceOperation(previous.devices?.heart_rate?.operation, next.devices?.heart_rate?.operation)
}

export function fallbackFailedEnd(snapshot: Snapshot | null, intent: EndIntent | null,
  fallback: (reason: string) => Promise<void>): Promise<void> | undefined {
  const activity = snapshot?.activity
  if (intent?.sessionId && intent.sessionId === snapshot?.diagnostics?.session_id &&
      activity?.state === 'ending' && activity.end_operation?.status === 'failed' &&
      activity.end_operation.request_id === intent.requestId) {
    return fallback('end_operation_failed')
  }
}

export function resolveEndIntent(raw: string | null, sessionId: string | null, createId: () => string): EndIntent {
  if (raw) {
    try {
      const intent = JSON.parse(raw) as EndIntent
      if (intent.sessionId === sessionId && typeof intent.requestId === 'string' && intent.requestId) return intent
    } catch { /* replace malformed private state */ }
  }
  return { sessionId, requestId: createId() }
}

export function dedupeDiagnosticEvents(events: DiagnosticEvent[]): DiagnosticEvent[] {
  return [...new Map(events.map((event) => [event.event_id, event])).values()]
}

export function shouldEnterDiagnostics(dashboardEnabled: boolean): boolean {
  return dashboardEnabled
}

export function shouldRestoreActivity(state: string, sessionId: string | null, dismissedEndedSessionId: string | null): boolean {
  return state !== 'ended' || sessionId === null || sessionId !== dismissedEndedSessionId
}

export function findPairedSegment(segment: CatalogSegment, catalog: readonly CatalogSegment[]) {
  const binding = segment.worldBinding
  if (!binding) return null
  return catalog.find(row => row.worldBinding?.worldId === binding.worldId &&
    row.worldBinding.direction === -binding.direction) ?? null
}

export function restoreActivitySession(workout: CatalogWorkout | null, activity: { state: string; setup: { baseline_ftp_watts: number; intensity_percent: number; global_control_mode: string } | null } | null, segmentFacts?: { segment: CatalogSegment | null; id: string; ftp: number; pairedSegment?: CatalogSegment | null }) {
  if (!activity || !['created', 'waiting_for_motion', 'running', 'paused', 'error', 'ending', 'ended'].includes(activity.state)) return null
  if (segmentFacts) return segmentFacts.segment?.id === segmentFacts.id
    ? { kind: 'segment_sim' as const, segment: segmentFacts.segment, ftp: segmentFacts.ftp, ...(segmentFacts.pairedSegment ? { pairedSegment: segmentFacts.pairedSegment } : {}) } : null
  if (!workout || !activity.setup) return null
  return { workout, ftp: activity.setup.baseline_ftp_watts, intensity: activity.setup.intensity_percent, controlMode: activity.setup.global_control_mode === 'free_ride' ? 'FREE_RIDE' as const : 'ERG' as const }
}
