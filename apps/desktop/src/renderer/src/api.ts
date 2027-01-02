import type { SegmentSessionSnapshot, SegmentSetupSnapshot, SegmentSummary } from '../../shared/segmentContracts'
import type { CatalogRevisionConflict, CurrentLapSnapshot, FitRecordingSnapshot, RuntimeTelemetrySnapshot, VirtualKinematicsSnapshot } from '../../shared/contracts'
export type { CatalogStatus } from '../../shared/contracts'
export type CreateActivityResponse = Snapshot | CatalogRevisionConflict

export class CatalogRevisionConflictError extends Error {
  constructor() { super('catalog_revision_conflict') }
}

export type Snapshot = {
  runtime: { ready: boolean; sequence: number; active_alerts?: RuntimeAlert[] }
  activity: null | {
    state: string
    activity_revision?: number
    end_operation?: { id: string; request_id?: string | null; status: 'pending' | 'completed' | 'failed'; error_code: string | null } | null
    workout_id: string
    diagnostic: boolean
    session_kind?: 'workout' | 'segment_sim'
    segment_setup?: SegmentSetupSnapshot
    elapsed_seconds: number
    timeline_seconds: number
    duration_seconds: number
    remaining_seconds: number
    step: {
      index: number
      id: string
      elapsed_seconds: number
      remaining_seconds: number
      duration_seconds: number
      raw_target_watts: number | null
      raw_target_ratio: number | null
      target_shape: 'steady' | 'ramp' | 'none'
      ramp_progress: number | null
    }
    setup: null | {
      workout_id: string
      baseline_ftp_watts: number
      intensity_percent: number
      global_control_mode: string
    }
    intensity_percent: number
    global_mode: string
    resolved_intent_mode: string
    intent_source: string
    resolved_intent_target_watts: number | null
  }
  devices: {
    trainer_connection: string
    hr_connection: string
    trainer: RuntimeDeviceProjection
    heart_rate: RuntimeDeviceProjection
    scan: {
      generation: number
      status: 'idle' | 'scanning' | 'completed' | 'failed' | 'cancelled'
      started_at: number | null
      deadline: number | null
      devices: RuntimeDevice[]
    }
    control_acquired: boolean
    control_uncertain: boolean
    recovery_required: boolean
    control_blocked?: boolean
    capabilities: Record<string, unknown>
    applied_control: {
      mode: string | null
      target_watts: number | null
      parameters: Record<string, unknown>
      status: string
      applied_at: number | null
      previous_confirmed: {
        mode: string | null
        target_watts: number | null
        parameters: Record<string, unknown>
        confirmed_at: number | null
      }
    }
  }
  telemetry: RuntimeTelemetrySnapshot
  virtual_kinematics?: VirtualKinematicsSnapshot
  segment_session?: SegmentSessionSnapshot | null
  current_lap?: CurrentLapSnapshot | null
  in_flight_command: Command | null
  last_command: Command | null
  last_release: Command | null
  last_error: { event: string; error: string; at: number } | null
  last_end: {
    reason: string
    safe: boolean
    release: Command | null
    closeout: {
      release_required: boolean
      release_confirmed: boolean
      control_safe: boolean
      connections_retained: boolean
    }
    connections: { trainer: string; heart_rate: string }
  } | null
  result: { state: 'none'; activityId?: never } | { state: 'available'; activityId: string } | { state: 'unavailable'; activityId: string; code: string }
  fit_recording?: FitRecordingSnapshot | null
  operation_log?: Array<{ event_id: string; occurred_at: number; code: string; kind: string | null; message: string }>
  diagnostics?: { session_id: string | null; anomaly_count: number; report_ready: boolean }
}

export type MetricSummary = {
  sampleCount: number
  minimum: number | null
  maximum: number | null
  average: number | null
  unit: string
  dataStatus: 'observed' | 'partial' | 'missing'
}

export type ActivityResult = {
  schemaVersion: 1
  activityId: string
  finalActivityRevision: number
  sessionKind?: 'segment_sim' | 'workout'
  segmentSummary?: SegmentSummary
  workout: { id: string; revision: number; contentHash: string; name: string }
  timing: {
    createdAt: string
    startedAt: string | null
    endedAt: string
    endReason: string
    effectiveDurationSeconds: number
    plannedDurationSeconds: number | null
  }
  initialSetup: { baselineFtpWatts: number; intensityPercent: number; globalControlMode: string }
  steps: Array<{ id: string; index: number; plannedDurationSeconds: number; effectiveDurationSeconds: number; status: string }>
  adjustments: Array<Record<string, unknown>>
  telemetry: { power: MetricSummary; cadence: MetricSummary; heart_rate: MetricSummary }
  dataGaps: Array<{ metric: string; reason: string; startedAtActivitySeconds: number; endedAtActivitySeconds: number | null }>
  closeout: {
    releaseRequired: boolean
    releaseConfirmed: boolean
    controlSafe: boolean
    connectionsRetained: boolean
    trainerConnection: string
    heartRateConnection: string
  }
}

export type RuntimeAlert = { id: string; code: string; priority: number; message_key: string; blocks_control?: boolean }
export type RuntimeHealth = {
  adapter?: 'fake' | 'ble' | 'rigsim'
  dashboard_enabled: boolean
  config_hash: string
  config_schema_version: number
  runtime_version: string
  api_schema_version: number
  scan_window_seconds: number
}
export type DiagnosticReport = { session_id: string; summary: Record<string, unknown>; events: DiagnosticEvent[]; cleanup: unknown; partial: boolean }
export type DiagnosticEvent = {
  event_id: string
  code: string
  message: string
  occurred_at: number
  subsystem?: string
  activity_elapsed_seconds?: number | null
  step_id?: string | null
  resolved_at?: number | null
}
export type DesktopDiagnosticEnvelope = {
  event_id: string
  runtimeGenerationId: string
  sessionId: string | null
  events: DiagnosticEvent[]
  runtimeStatus: RuntimeStatus
}
export type DesktopEndResult = {
  status: 'safe' | 'unconfirmed'
  requestId: string
  runtimeGenerationId: string
  sessionId: string | null
  endOperationId: string | null
  runtimeReachable: boolean
  processExited: boolean
  releaseRequired: boolean | null
  releaseConfirmed: boolean
  trainerDisconnectConfirmed: boolean
  heartRateDisconnectConfirmed: boolean
  diagnostics: DesktopDiagnosticEnvelope
}
export type RuntimeStatus = {
  state: 'starting' | 'ready' | 'incompatible' | 'failed' | 'lost' | 'stopped'
  detail?: string
  code?: string
  runtimeVersion?: string
  apiSchemaVersion?: number
  runtimeGenerationId?: string
}
export type RuntimeDevice = { id: string; kind: string; label: string; rssi?: number | null }
export const DEVICE_SCAN_TIMEOUT_SECONDS = 15

export type DeviceKind = 'trainer' | 'heart_rate'
export type DeviceBindingKind = DeviceKind | 'voice'
export type DeviceBinding = { kind: DeviceBindingKind; id: string; label: string }
export type DeviceBindings = Record<DeviceBindingKind, DeviceBinding | null>
export type DeviceIssue =
  | 'connect_failed'
  | 'disconnect_failed'
  | 'reconnect_failed'
  | 'save_failed'
  | 'clear_failed'
  | null
export type DeviceIssues = Record<DeviceKind, DeviceIssue>
export type DeviceManagementState = { issues: DeviceIssues }
export type ConnectedDeviceFact = {
  kind: DeviceKind
  device_id: string
  label: string
  connection_generation: number
  capabilities: Record<string, unknown>
  capability_error: string | null
}
export type ConnectDeviceResult = {
  connected: ConnectedDeviceFact
  bindings: DeviceBindings
  bindingIssue: 'save_failed' | null
}
export type DisconnectDeviceResult = {
  kind: DeviceKind
  snapshot: Snapshot
  bindings: DeviceBindings
  bindingIssue: 'clear_failed' | null
}
export type ReconnectDeviceResult = {
  kind: DeviceKind
  deviceId: string
  reconnected: Record<string, unknown>
  recoveryRequired: boolean
}
export type BindingRepairResult = {
  kind: DeviceKind
  bindings: DeviceBindings
  bindingIssue: null
}
export type RuntimeDeviceProjection = {
  id: string | null
  label: string | null
  connection: string
  operation: {
    generation: number
    status: string
    device_id: string
    error: string | null
    label?: string
    capability_error?: string | null
  } | null
  connection_generation: number
}
export type Command = {
  id: string
  operation: string
  requested: Record<string, unknown>
  status: string
  protocol_result: string | null
  error: string | null
  attempted: boolean
}

export type { AccountNicknameReason, AccountNicknameUpdateResult, AccountNicknameValidationErrorReason, AccountNicknameValidationResult, AccountProfileUpdateErrorCode, AccountProfileUser, AthleteProfile, DesktopLocalApi, DiagnosticsExportBundle, DiagnosticsExportRequest, DiagnosticsExportResult, DiagnosticsRevealRequest, DiagnosticsRevealResult, ExternalTarget, FeedbackCategory, FeedbackClientContext, FeedbackDiagnosticsPayload, FeedbackErrorCode, FeedbackSubmitPayload, FeedbackSubmitRequest, FeedbackSubmitResult, FitExportResult, FitRecordingSnapshot, FitUploadBlockedReason, FitUploadState, HistoryPage, HistoryRecord, IdentityState, LocalFitStatus, Preferences } from '../../shared/contracts'
export type {
  LocalPacerConfig,
  SquadActivityState,
  SquadConnectionState,
  SquadCountdownPayload,
  SquadCreateRequest,
  SquadErrorCode,
  SquadInspectResult,
  SquadJoinedState,
  SquadJoinRequest,
  SquadKickedPayload,
  SquadKickRequest,
  SquadKickTargetKind,
  SquadMemberWire,
  SquadPacerUpsertRequest,
  SquadPacerWire,
  SquadPhase,
  SquadRideKind,
  SquadRideStartedPayload,
  SquadRoomPhase,
  SquadRouteIdentity,
  SquadSetReadyRequest,
  SquadStatePayload,
  SquadTickPayload,
  SquadViewSnapshot
} from '../../shared/squadContracts'
export { resolveEffectiveFtp } from '../../shared/effectiveFtp'
export type { FtpSource } from '../../shared/effectiveFtp'

import {
  createIdleSquadViewSnapshot,
  deserializeSquadIpcError,
  isSquadErrorCode,
  SQUAD_ERROR_CODES,
  type SquadCountdownPayload,
  type SquadCreateRequest,
  type SquadErrorCode,
  type SquadInspectResult,
  type SquadJoinRequest,
  type SquadKickedPayload,
  type SquadKickRequest,
  type SquadPacerUpsertRequest,
  type SquadRideStartedPayload,
  type SquadSetReadyRequest,
  type SquadTickPayload,
  type SquadViewSnapshot
} from '../../shared/squadContracts'

function rehydrateSquadError(error: unknown): unknown {
  if (!(error instanceof Error)) return error
  const decoded = deserializeSquadIpcError(error.message)
  if (!decoded) return error
  const next = new Error(decoded.message) as Error & {
    code: SquadErrorCode
    retryAfterSec: number | null
  }
  next.name = 'SquadProtocolError'
  next.code = decoded.code
  next.retryAfterSec = decoded.retryAfterSec
  return next
}

function invokeSquad<T>(promise: Promise<T>): Promise<T> {
  return promise.catch(error => {
    throw rehydrateSquadError(error)
  })
}

function requireSquadDesktopApi() {
  const desktop = typeof window !== 'undefined' ? window.cycleStopDesktop : undefined
  if (!desktop?.squadInspect || !desktop?.squadCreate || !desktop?.squadJoin || !desktop?.squadLeave) {
    const err = new Error('SQUAD_UNAVAILABLE: 当前环境不支持小队伴骑功能') as Error & { code: SquadErrorCode }
    err.code = 'SQUAD_UNAVAILABLE'
    throw err
  }
  return desktop
}

export function squadState(): Promise<SquadViewSnapshot> {
  return invokeSquad(requireSquadDesktopApi().squadState())
}

export function squadCreate(request: SquadCreateRequest): Promise<SquadViewSnapshot> {
  return invokeSquad(requireSquadDesktopApi().squadCreate(request))
}

export function squadInspect(roomCode: string): Promise<SquadInspectResult> {
  return invokeSquad(requireSquadDesktopApi().squadInspect(roomCode))
}

export function squadJoin(request: SquadJoinRequest): Promise<SquadViewSnapshot> {
  return invokeSquad(requireSquadDesktopApi().squadJoin(request))
}

export function squadLeave(): Promise<SquadViewSnapshot> {
  const desktop = typeof window !== 'undefined' ? window.cycleStopDesktop : undefined
  if (!desktop?.squadLeave) {
    return Promise.resolve(createIdleSquadViewSnapshot())
  }
  return invokeSquad(desktop.squadLeave())
}

export function squadSetReady(request: SquadSetReadyRequest): Promise<SquadViewSnapshot> {
  const desktop = requireSquadDesktopApi()
  if (!desktop.squadSetReady) {
    const err = new Error('SQUAD_UNAVAILABLE: 当前环境不支持集结就位状态同步') as Error & { code: SquadErrorCode }
    err.code = 'SQUAD_UNAVAILABLE'
    throw err
  }
  return invokeSquad(desktop.squadSetReady(request))
}

export function squadSetAtmosphere(sceneAtmosphereId: string | null): Promise<SquadViewSnapshot> {
  const desktop = typeof window !== 'undefined' ? window.cycleStopDesktop : undefined
  if (!desktop?.squadSetAtmosphere) {
    return squadState().catch(() => createIdleSquadViewSnapshot())
  }
  return invokeSquad(desktop.squadSetAtmosphere({ sceneAtmosphereId }))
}

export function squadUpsertPacer(request: SquadPacerUpsertRequest): Promise<SquadViewSnapshot> {
  const desktop = requireSquadDesktopApi()
  if (!desktop.squadUpsertPacer) {
    const err = new Error('SQUAD_UNAVAILABLE: 当前环境不支持联机配速兔子') as Error & { code: SquadErrorCode }
    err.code = 'SQUAD_UNAVAILABLE'
    throw err
  }
  return invokeSquad(desktop.squadUpsertPacer(request))
}

export function squadKick(request: SquadKickRequest): Promise<SquadViewSnapshot> {
  const desktop = requireSquadDesktopApi()
  if (!desktop.squadKick) {
    const err = new Error('SQUAD_UNAVAILABLE: 当前环境不支持席位管理') as Error & { code: SquadErrorCode }
    err.code = 'SQUAD_UNAVAILABLE'
    throw err
  }
  return invokeSquad(desktop.squadKick(request))
}

export function squadStartRide(): Promise<SquadViewSnapshot> {
  const desktop = requireSquadDesktopApi()
  if (!desktop.squadStartRide) {
    const err = new Error('SQUAD_UNAVAILABLE: 当前环境不支持同步发车') as Error & { code: SquadErrorCode }
    err.code = 'SQUAD_UNAVAILABLE'
    throw err
  }
  return invokeSquad(desktop.squadStartRide())
}

export function squadHostSceneReady(): Promise<SquadViewSnapshot> {
  const desktop = requireSquadDesktopApi()
  if (!desktop.squadHostSceneReady) {
    const err = new Error('SQUAD_UNAVAILABLE: 当前环境不支持起跑倒数上报') as Error & { code: SquadErrorCode }
    err.code = 'SQUAD_UNAVAILABLE'
    throw err
  }
  return invokeSquad(desktop.squadHostSceneReady())
}

export function onSquadState(listener: (value: SquadViewSnapshot) => void): () => void {
  const desktop = typeof window !== 'undefined' ? window.cycleStopDesktop : undefined
  return desktop?.onSquadState ? desktop.onSquadState(listener) : () => undefined
}

export function onSquadTick(listener: (value: SquadTickPayload) => void): () => void {
  const desktop = typeof window !== 'undefined' ? window.cycleStopDesktop : undefined
  return desktop?.onSquadTick ? desktop.onSquadTick(listener) : () => undefined
}

export function onSquadRideStarted(listener: (value: SquadRideStartedPayload) => void): () => void {
  const desktop = typeof window !== 'undefined' ? window.cycleStopDesktop : undefined
  return desktop?.onSquadRideStarted ? desktop.onSquadRideStarted(listener) : () => undefined
}

export function onSquadCountdown(listener: (value: SquadCountdownPayload) => void): () => void {
  const desktop = typeof window !== 'undefined' ? window.cycleStopDesktop : undefined
  return desktop?.onSquadCountdown ? desktop.onSquadCountdown(listener) : () => undefined
}

export function onSquadKicked(listener: (value: SquadKickedPayload) => void): () => void {
  const desktop = typeof window !== 'undefined' ? window.cycleStopDesktop : undefined
  return desktop?.onSquadKicked ? desktop.onSquadKicked(listener) : () => undefined
}

export type ParsedSquadError = {
  code: SquadErrorCode | 'NETWORK_ERROR'
  message: string
  retryAfterSec: number | null
}

export function parseSquadError(
  error: unknown,
  fallbackView?: Pick<SquadViewSnapshot, 'errorCode' | 'errorMessage' | 'retryAfterSec'> | null
): ParsedSquadError {
  const obj = error && typeof error === 'object' ? (error as Record<string, unknown>) : null
  const rawMessage = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  const decodedIpc = rawMessage ? deserializeSquadIpcError(rawMessage) : null
  const effectiveMessage = decodedIpc?.message ?? rawMessage
  const rawCode = typeof obj?.code === 'string' ? obj.code : decodedIpc?.code ?? null
  const rawRetry =
    typeof obj?.retryAfterSec === 'number' && Number.isFinite(obj.retryAfterSec) && obj.retryAfterSec > 0
      ? Math.ceil(obj.retryAfterSec)
      : decodedIpc?.retryAfterSec ?? null

  let code: SquadErrorCode | 'NETWORK_ERROR' | null = null
  if (rawCode === 'TIMEOUT') {
    code = 'REQUEST_TIMEOUT'
  } else if (rawCode && isSquadErrorCode(rawCode)) {
    code = rawCode
  }
  if (!code && effectiveMessage) {
    for (const candidate of SQUAD_ERROR_CODES) {
      if (new RegExp(`(?:^|[^A-Z0-9_])${candidate}(?:$|[^A-Z0-9_])`).test(effectiveMessage)) {
        code = candidate
        break
      }
    }
    if (!code && /(?:^|[^A-Z0-9_])TIMEOUT(?:$|[^A-Z0-9_])/.test(effectiveMessage)) {
      code = 'REQUEST_TIMEOUT'
    }
  }
  if (!code && effectiveMessage) {
    const lower = effectiveMessage.toLowerCase()
    if (lower.includes('sign in') || lower.includes('authorization') || lower.includes('auth')) {
      code = lower.includes('expired') ? 'AUTH_EXPIRED' : 'AUTH_REQUIRED'
    } else if (lower.includes('not found')) {
      code = 'ROOM_NOT_FOUND'
    } else if (lower.includes('full')) {
      code = 'ROOM_FULL'
    } else if (lower.includes('protocol') && lower.includes('mismatch')) {
      code = 'PROTOCOL_MISMATCH'
    } else if (lower.includes('protocol') && lower.includes('unsupported')) {
      code = 'PROTOCOL_UNSUPPORTED'
    } else if (lower.includes('mismatch')) {
      code = 'ROUTE_MISMATCH'
    } else if (lower.includes('rate limit') || lower.includes('too many')) {
      code = 'RATE_LIMITED'
    } else if (lower.includes('timeout') || lower.includes('timed out')) {
      code = 'REQUEST_TIMEOUT'
    } else if (lower.includes('invalid_squad_') || lower.includes('invalid_ipc_payload')) {
      code = 'INVALID_FRAME'
    }
  }
  if (!code && fallbackView?.errorCode) {
    code = fallbackView.errorCode
  }

  let retryAfterSec = rawRetry
  if (retryAfterSec === null && effectiveMessage) {
    const match =
      effectiveMessage.match(/retryAfterSec[=:\s]+(\d+)/i) ?? effectiveMessage.match(/(\d+)\s*(?:s|sec|秒)/i)
    if (match) {
      const parsed = Number(match[1])
      if (Number.isFinite(parsed) && parsed > 0) retryAfterSec = parsed
    }
  }
  if (retryAfterSec === null && fallbackView?.retryAfterSec && fallbackView.retryAfterSec > 0) {
    retryAfterSec = Math.ceil(fallbackView.retryAfterSec)
  }

  const resolvedCode = code ?? 'NETWORK_ERROR'
  return {
    code: resolvedCode,
    message: formatSquadErrorMessage(resolvedCode, retryAfterSec),
    retryAfterSec
  }
}

export async function updateAccountNickname(
  nickname: string
): Promise<import('../../shared/contracts').AccountNicknameUpdateResult> {
  const desktop = typeof window !== 'undefined' ? window.cycleStopDesktop : undefined
  if (!desktop?.updateAccountNickname) {
    return { ok: false, code: 'UNAVAILABLE' }
  }
  try {
    return await desktop.updateAccountNickname(nickname)
  } catch {
    return { ok: false, code: 'UNAVAILABLE' }
  }
}

export async function submitSupportFeedback(
  request: import('../../shared/contracts').FeedbackSubmitRequest
): Promise<import('../../shared/contracts').FeedbackSubmitResult> {
  const desktop = typeof window !== 'undefined' ? window.cycleStopDesktop : undefined
  if (!desktop?.diagnosticsSubmitFeedback) {
    return {
      ok: false,
      code: 'UNAVAILABLE',
      message: '上传失败，已保留你的描述，可重试或改用导出本地诊断包。'
    }
  }
  try {
    return await desktop.diagnosticsSubmitFeedback(request)
  } catch {
    return {
      ok: false,
      code: 'UNAVAILABLE',
      message: '上传失败，已保留你的描述，可重试或改用导出本地诊断包。'
    }
  }
}

export async function exportDiagnosticsBundle(
  request: import('../../shared/contracts').DiagnosticsExportRequest = {}
): Promise<import('../../shared/contracts').DiagnosticsExportResult> {
  const desktop = typeof window !== 'undefined' ? window.cycleStopDesktop : undefined
  if (!desktop?.diagnosticsExportBundle) {
    return {
      ok: false,
      code: 'EXPORT_UNAVAILABLE',
      message: '当前环境不支持导出本地诊断包。'
    }
  }
  try {
    return await desktop.diagnosticsExportBundle(request)
  } catch {
    return {
      ok: false,
      code: 'EXPORT_WRITE_FAILED',
      message: '导出失败，请检查目标目录权限或磁盘空间后重试。'
    }
  }
}

export async function revealDiagnosticsFile(
  request: import('../../shared/contracts').DiagnosticsRevealRequest
): Promise<import('../../shared/contracts').DiagnosticsRevealResult> {
  const desktop = typeof window !== 'undefined' ? window.cycleStopDesktop : undefined
  if (!desktop?.diagnosticsRevealFile) {
    return {
      ok: false,
      code: 'REVEAL_FAILED',
      message: '当前环境不支持打开本地目录。'
    }
  }
  try {
    return await desktop.diagnosticsRevealFile(request)
  } catch {
    return {
      ok: false,
      code: 'REVEAL_FAILED',
      message: '未能打开本地目录，请稍后重试。'
    }
  }
}

export function formatSquadErrorMessage(
  code: SquadErrorCode | 'NETWORK_ERROR',
  retryAfterSec: number | null = null
): string {
  switch (code) {
    case 'ROOM_NOT_FOUND':
      return '房间不存在或已结束，请核对 6 位口令。'
    case 'ROOM_FULL':
      return '小队已满（6/6），暂时无法加入。'
    case 'ROUTE_MISMATCH':
      return '本地路线版本与房间不一致，请更新客户端后重试。'
    case 'RATE_LIMITED':
      return retryAfterSec && retryAfterSec > 0
        ? `操作过于频繁，请在 ${retryAfterSec} 秒后重试。`
        : '操作过于频繁，请稍后再试。'
    case 'AUTH_REQUIRED':
      return '请先登录 CycleStop 账号后再使用小队伴骑。'
    case 'AUTH_EXPIRED':
      return '登录状态已过期，请重新登录后再使用小队伴骑。'
    case 'PROTOCOL_UNSUPPORTED':
      return '当前客户端版本与小队服务端协议不兼容，请升级 CycleStop。'
    case 'PROTOCOL_MISMATCH':
      return '客户端与小队服务端协议版本不匹配，请更新客户端或等待服务端升级后重试。'
    case 'INVALID_FRAME':
      return '小队服务端无法识别当前请求格式（服务端版本可能正在升级），请稍后重试或更新客户端。'
    case 'ROOM_LIMIT_REACHED':
      return '当前小队服务器满载，可改为单人开骑或稍后重试。'
    case 'NOT_HOST':
      return '仅房主可执行此操作。'
    case 'NOT_ALL_READY':
      return '仍有队友未就位，无法发车。'
    case 'PACER_NOT_ALLOWED':
      return '当前路线暂不支持配速兔子。'
    case 'SQUAD_UNAVAILABLE':
      return '小队伴骑服务暂不可用，可先单人开骑。'
    case 'REQUEST_TIMEOUT':
      return '小队服务响应超时，请稍后重试。'
    case 'DISCONNECTED':
      return '与小队服务器的连接已断开，请重试。'
    case 'CONNECTION_FAILED':
    case 'NETWORK_ERROR':
      return '网络连接失败，请检查网络后重试。'
    default:
      return '加入小队失败，请稍后重试。'
  }
}
