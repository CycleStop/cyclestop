import { DURATION_BUCKETS, INTENSITY_BUCKETS, LOAD_BUCKETS, WORKOUT_FOCUSES, WORKOUT_KINDS } from '../shared/contracts'
import {
  isSquadKickTargetKind,
  isSquadRideKind,
  MAX_ROOM_MEMBERS,
  SQUAD_ATMOSPHERE_ID_PATTERN,
  SQUAD_HASH_PATTERN,
  SQUAD_PACER_MAX_WKG,
  SQUAD_PACER_MIN_WKG,
  SQUAD_ROOM_CODE_PATTERN,
  SQUAD_ROUTE_ID_PATTERN,
  SQUAD_TARGET_ID_PATTERN,
  type SquadCreateRequest,
  type SquadJoinRequest,
  type SquadKickRequest,
  type SquadPacerUpsertRequest,
  type SquadSetAtmosphereRequest,
  type SquadSetReadyRequest
} from '../shared/squadContracts'
import type {
  CatalogQuery,
  CreateActivityIntent,
  DurationBucket,
  EmbeddedLaunchWorkoutRequest,
  EmbeddedLocalRideActionPayload,
  EmbeddedNavigateChannelPayload,
  EmbeddedOverlayChannel,
  EmbeddedOverlayStatePayload,
  EmbeddedShellContextDeviceState,
  EmbeddedShellContextPendingRide,
  EmbeddedShellContextSnapshot,
  EmbeddedTopSheetTab,
  EmbeddedWebDataChangeKind,
  EmbeddedWebShowRequest,
  EmbeddedWebTab,
  EmbeddedWebTheme,
  ShellChannelId,
  WorkoutControlModeFilter,
  WorkoutFocus,
  WorkoutKind,
  WorkoutSort
} from '../shared/contracts'
import { ACCOUNT_PROFILE_MAX_REQUEST_BYTES } from '../shared/accountProfile'
import { isValidSemver, type UpdateDownloadMode } from '../shared/desktopReleaseContract'
import {
  FEEDBACK_DESCRIPTION_MAX_LENGTH,
  FEEDBACK_SUMMARY_MAX_LENGTH,
  FEEDBACK_SUMMARY_MIN_LENGTH,
  isFeedbackCategory,
  type DiagnosticsExportRequest,
  type DiagnosticsRevealRequest,
  type FeedbackSubmitRequest
} from '../shared/feedbackDiagnostics'

export const PRIMARY_DEVICE_KINDS = ['trainer', 'heart_rate'] as const
export const AUXILIARY_SENSOR_KINDS = ['power_meter', 'cadence_sensor'] as const
export const TELEMETRY_DEVICE_KINDS = [
  'trainer',
  'heart_rate',
  'power_meter',
  'cadence_sensor'
] as const

export type PrimaryDeviceKind = (typeof PRIMARY_DEVICE_KINDS)[number]
export type AuxiliarySensorKind = (typeof AUXILIARY_SENSOR_KINDS)[number]
export type TelemetryDeviceKind = (typeof TELEMETRY_DEVICE_KINDS)[number]

export type ConnectDeviceIntent = {
  kind: PrimaryDeviceKind
  deviceId: string
  generation: number
}

export type DeviceKindIntent = {
  kind: PrimaryDeviceKind
}

export type ConnectSensorIntent = {
  kind: TelemetryDeviceKind
  deviceId: string
  generation: number
}

export type SensorKindIntent = {
  kind: TelemetryDeviceKind
}

export type DesktopEnvelopeRequest = {
  runtimeGenerationId: string
  sessionId: string | null
}

export type DesktopEndRequest = DesktopEnvelopeRequest & {
  requestId: string
  endOperationId: string | null
  lastKnownActivityRevision: number | null
  reason: string
}

const workoutFocuses = new Set<WorkoutFocus>(WORKOUT_FOCUSES)
const durationBuckets = new Set<DurationBucket>(DURATION_BUCKETS)
const workoutKinds = new Set<WorkoutKind>(WORKOUT_KINDS)
const intensityBuckets = new Set(INTENSITY_BUCKETS)
const loadBuckets = new Set(LOAD_BUCKETS)
const workoutControlModes = new Set<WorkoutControlModeFilter>(['ERG', 'FREE_RIDE'])
const workoutSorts = new Set<WorkoutSort>([
  'DEFAULT',
  'NAME_ASC',
  'NAME_DESC',
  'DURATION_ASC',
  'DURATION_DESC',
  'INTENSITY_ASC',
  'INTENSITY_DESC',
  'LOAD_ASC',
  'LOAD_DESC'
])

function record(value: unknown, name: string, keys: readonly string[]): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`invalid_ipc_payload: ${name} must be an object`)
  }
  const object = value as Record<string, unknown>
  const unexpected = Object.keys(object).find((key) => !keys.includes(key))
  if (unexpected) throw new Error(`invalid_ipc_payload: ${name}.${unexpected} is not allowed`)
  return object
}

function string(value: unknown, name: string, maxLength = 256): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > maxLength) {
    throw new Error(`invalid_ipc_payload: ${name} must be a non-empty string`)
  }
  return value
}

function nullableString(value: unknown, name: string): string | null {
  return value === null ? null : string(value, name)
}

function integer(value: unknown, name: string, minimum: number, maximum: number): number {
  if (!Number.isInteger(value) || (value as number) < minimum || (value as number) > maximum) {
    throw new Error(`invalid_ipc_payload: ${name} must be an integer from ${minimum} to ${maximum}`)
  }
  return value as number
}

function enumeration<T extends string>(value: unknown, name: string, values: ReadonlySet<T>): T {
  if (typeof value !== 'string' || !values.has(value as T)) {
    throw new Error(`invalid_ipc_payload: ${name} is invalid`)
  }
  return value as T
}

function optionalFilter<T extends string>(value: unknown, name: string, values: ReadonlySet<T>): T | '' {
  return value === '' ? '' : enumeration(value, name, values)
}

export function parseCatalogQuery(value: unknown): CatalogQuery {
  const query = record(value, 'CatalogQuery', ['search', 'workoutFocus', 'durationBucket', 'kind', 'sort', 'intensityBucket', 'loadBucket', 'controlMode'])
  if (typeof query.search !== 'string' || query.search.length > 200) {
    throw new Error('invalid_ipc_payload: CatalogQuery.search must be a string of at most 200 characters')
  }
  const parsed: CatalogQuery = {
    search: query.search,
    workoutFocus: query.workoutFocus === ''
      ? ''
      : enumeration(query.workoutFocus, 'CatalogQuery.workoutFocus', workoutFocuses),
    durationBucket: query.durationBucket === ''
      ? ''
      : enumeration(query.durationBucket, 'CatalogQuery.durationBucket', durationBuckets),
    kind: query.kind === '' ? '' : enumeration(query.kind, 'CatalogQuery.kind', workoutKinds),
    sort: enumeration(query.sort, 'CatalogQuery.sort', workoutSorts)
  }
  if ('intensityBucket' in query) parsed.intensityBucket = optionalFilter(query.intensityBucket, 'CatalogQuery.intensityBucket', intensityBuckets)
  if ('loadBucket' in query) parsed.loadBucket = optionalFilter(query.loadBucket, 'CatalogQuery.loadBucket', loadBuckets)
  if ('controlMode' in query) parsed.controlMode = optionalFilter(query.controlMode, 'CatalogQuery.controlMode', workoutControlModes)
  return parsed
}

export function parseWorkoutId(value: unknown): string {
  return string(value, 'workoutId')
}

const primaryDeviceKinds = new Set<PrimaryDeviceKind>(PRIMARY_DEVICE_KINDS)
const auxiliarySensorKinds = new Set<AuxiliarySensorKind>(AUXILIARY_SENSOR_KINDS)
const telemetryDeviceKinds = new Set<TelemetryDeviceKind>(TELEMETRY_DEVICE_KINDS)

export function parseConnectDeviceIntent(value: unknown): ConnectDeviceIntent {
  const request = record(value, 'ConnectDeviceIntent', ['kind', 'deviceId', 'generation'])
  return {
    kind: enumeration(request.kind, 'ConnectDeviceIntent.kind', primaryDeviceKinds),
    deviceId: string(request.deviceId, 'ConnectDeviceIntent.deviceId'),
    generation: integer(request.generation, 'ConnectDeviceIntent.generation', 1, Number.MAX_SAFE_INTEGER)
  }
}

export function parseDeviceKindIntent(value: unknown): DeviceKindIntent {
  const request = record(value, 'DeviceKindIntent', ['kind'])
  return {
    kind: enumeration(request.kind, 'DeviceKindIntent.kind', primaryDeviceKinds)
  }
}

export function parseConnectSensorIntent(value: unknown): ConnectSensorIntent {
  const request = record(value, 'ConnectSensorIntent', ['kind', 'deviceId', 'generation'])
  return {
    kind: enumeration(request.kind, 'ConnectSensorIntent.kind', telemetryDeviceKinds),
    deviceId: string(request.deviceId, 'ConnectSensorIntent.deviceId'),
    generation: integer(request.generation, 'ConnectSensorIntent.generation', 1, Number.MAX_SAFE_INTEGER)
  }
}

export function parseSensorKindIntent(value: unknown): SensorKindIntent {
  const request = record(value, 'SensorKindIntent', ['kind'])
  return {
    kind: enumeration(request.kind, 'SensorKindIntent.kind', telemetryDeviceKinds)
  }
}

export function parseAuxiliarySensorKind(value: unknown): AuxiliarySensorKind {
  return enumeration(value, 'AuxiliarySensorKind', auxiliarySensorKinds)
}

export function parseCreateActivityIntent(value: unknown): CreateActivityIntent {
  const intent = record(value, 'CreateActivityIntent', ['workout', 'setup', 'accountScopeEpoch'])
  const workout = record(intent.workout, 'CreateActivityIntent.workout', ['id', 'revision', 'contentHash'])
  const contentHash = workout.contentHash
  if (contentHash !== undefined && (typeof contentHash !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(contentHash))) {
    throw new Error('invalid_ipc_payload: CreateActivityIntent.workout.contentHash is invalid')
  }
  const setup = record(intent.setup, 'CreateActivityIntent.setup', [
    'baselineFtpWatts',
    'intensityPercent',
    'globalControlMode'
  ])
  return {
    accountScopeEpoch: integer(intent.accountScopeEpoch, 'CreateActivityIntent.accountScopeEpoch', 0, Number.MAX_SAFE_INTEGER),
    workout: {
      id: string(workout.id, 'CreateActivityIntent.workout.id'),
      revision: integer(workout.revision, 'CreateActivityIntent.workout.revision', 1, Number.MAX_SAFE_INTEGER),
      ...(contentHash === undefined ? {} : { contentHash })
    },
    setup: {
      baselineFtpWatts: integer(setup.baselineFtpWatts, 'CreateActivityIntent.setup.baselineFtpWatts', 100, 500),
      intensityPercent: integer(setup.intensityPercent, 'CreateActivityIntent.setup.intensityPercent', 50, 125),
      globalControlMode: enumeration(
        setup.globalControlMode,
        'CreateActivityIntent.setup.globalControlMode',
        new Set(['erg', 'free_ride'])
      )
    }
  }
}

export function parseControlTiming(value: unknown): { requestId: string } | undefined {
  // Malformed optional diagnostics must not reject a valid control command.
  if (!value || typeof value !== 'object' || !('requestId' in value)) return undefined
  const id = value.requestId
  return typeof id === 'string' && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id)
    ? { requestId: id.toLowerCase() }
    : undefined
}

export function parseIntensity(value: unknown): number {
  return integer(value, 'intensityPercent', 50, 125)
}

export function parseControlMode(value: unknown): 'erg' | 'free_ride' | 'sim' {
  return enumeration(value, 'controlMode', new Set(['erg', 'free_ride', 'sim']))
}

export function parseRequestId(value: unknown): string {
  return string(value, 'requestId')
}

export function parseSessionId(value: unknown): string {
  return string(value, 'sessionId')
}

export function parseDesktopEnvelopeRequest(value: unknown): DesktopEnvelopeRequest {
  const request = record(value, 'DesktopEnvelopeRequest', ['runtimeGenerationId', 'sessionId'])
  return {
    runtimeGenerationId: string(request.runtimeGenerationId, 'DesktopEnvelopeRequest.runtimeGenerationId'),
    sessionId: nullableString(request.sessionId, 'DesktopEnvelopeRequest.sessionId')
  }
}

export function parseDesktopEndRequest(value: unknown): DesktopEndRequest {
  const request = record(value, 'DesktopEndRequest', [
    'requestId',
    'runtimeGenerationId',
    'sessionId',
    'endOperationId',
    'lastKnownActivityRevision',
    'reason'
  ])
  return {
    requestId: string(request.requestId, 'DesktopEndRequest.requestId'),
    runtimeGenerationId: string(request.runtimeGenerationId, 'DesktopEndRequest.runtimeGenerationId'),
    sessionId: nullableString(request.sessionId, 'DesktopEndRequest.sessionId'),
    endOperationId: nullableString(request.endOperationId, 'DesktopEndRequest.endOperationId'),
    lastKnownActivityRevision: request.lastKnownActivityRevision === null
      ? null
      : integer(
        request.lastKnownActivityRevision,
        'DesktopEndRequest.lastKnownActivityRevision',
        0,
        Number.MAX_SAFE_INTEGER
      ),
    reason: enumeration(
      request.reason,
      'DesktopEndRequest.reason',
      new Set(['runtime_unavailable', 'end_admission_failed', 'end_operation_failed'])
    )
  }
}

export function requireCurrentGeneration(requestGenerationId: string, currentGenerationId: string): void {
  if (requestGenerationId !== currentGenerationId) throw new Error('stale runtime generation')
}

const EMBEDDED_WEB_TABS = new Set<EmbeddedWebTab>([
  'calendar',
  'activities',
  'performance',
  'me',
  'training',
  'assistant'
])
const EMBEDDED_WEB_THEMES = new Set<EmbeddedWebTheme>(['light', 'dark'])
const EMBEDDED_WEB_DATA_CHANGE_KINDS = new Set<EmbeddedWebDataChangeKind>([
  'activity_uploaded',
  'profile_updated',
  'plan_changed',
  'wellness_updated',
  'account'
])
const EMBEDDED_TOP_SHEET_TABS = new Set<EmbeddedTopSheetTab>(['pulse', 'devices'])
const EMBEDDED_OVERLAY_CHANNELS = new Set<EmbeddedOverlayChannel>(['calendar', 'activities', 'performance', 'me'])
const SHELL_CHANNELS = new Set<ShellChannelId>([
  'today',
  'courses',
  'segments',
  'calendar',
  'activities',
  'performance',
  'me'
])
const LOCAL_RIDE_ACTIONS = new Set<'upload' | 'export' | 'delete'>(['upload', 'export', 'delete'])
const SHELL_DEVICE_STATES = new Set<EmbeddedShellContextDeviceState>(['ok', 'warn', 'err', 'off'])
const SHELL_PULSE_TONES = new Set<'ok' | 'warn' | 'neutral'>(['ok', 'warn', 'neutral'])
const SHELL_UPLOAD_STATUSES = new Set<'pending' | 'uploading' | 'failed'>(['pending', 'uploading', 'failed'])
const EMBED_SAFE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/
const EMBED_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const EMBED_CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/
const EMBED_PROTOCOL_PREFIX_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/
const EMBED_MAX_SUBPATH_LENGTH = 1024
const EMBED_MAX_TITLE_LENGTH = 120
const EMBED_MAX_EXTERNAL_URL_LENGTH = 2048

export function parseEmbeddedWebTab(value: unknown): EmbeddedWebTab {
  if (typeof value !== 'string' || !EMBEDDED_WEB_TABS.has(value as EmbeddedWebTab)) {
    throw new Error('INVALID_EMBEDDED_TAB')
  }
  return value as EmbeddedWebTab
}

export function parseEmbeddedWebTheme(value: unknown): EmbeddedWebTheme {
  if (typeof value !== 'string' || !EMBEDDED_WEB_THEMES.has(value as EmbeddedWebTheme)) {
    throw new Error('INVALID_THEME')
  }
  return value as EmbeddedWebTheme
}

export function parseEmbeddedWebDataChangeKind(value: unknown): EmbeddedWebDataChangeKind {
  if (typeof value !== 'string' || !EMBEDDED_WEB_DATA_CHANGE_KINDS.has(value as EmbeddedWebDataChangeKind)) {
    throw new Error('INVALID_DATA_CHANGE_KIND')
  }
  return value as EmbeddedWebDataChangeKind
}

export function parseEmbeddedTopSheetTab(value: unknown): EmbeddedTopSheetTab {
  if (typeof value !== 'string' || !EMBEDDED_TOP_SHEET_TABS.has(value as EmbeddedTopSheetTab)) {
    throw new Error('INVALID_TOP_SHEET_TAB')
  }
  return value as EmbeddedTopSheetTab
}

export function parseEmbeddedOverlayStatePayload(value: unknown): EmbeddedOverlayStatePayload {
  const raw = record(value, 'EmbeddedOverlayStatePayload', ['channel', 'open'])
  if (typeof raw.channel !== 'string' || !EMBEDDED_OVERLAY_CHANNELS.has(raw.channel as EmbeddedOverlayChannel)) {
    throw new Error('INVALID_OVERLAY_CHANNEL')
  }
  if (typeof raw.open !== 'boolean') {
    throw new Error('INVALID_OVERLAY_OPEN')
  }
  return {
    channel: raw.channel as EmbeddedOverlayChannel,
    open: raw.open
  }
}

export function parseEmbeddedNavigateChannelPayload(value: unknown): EmbeddedNavigateChannelPayload {
  const raw = record(value, 'EmbeddedNavigateChannelPayload', ['channel', 'subRoute', 'params'])
  if (typeof raw.channel !== 'string' || !SHELL_CHANNELS.has(raw.channel as ShellChannelId)) {
    throw new Error('INVALID_SHELL_CHANNEL')
  }
  let subRoute: string | undefined
  if (raw.subRoute !== undefined) {
    if (
      typeof raw.subRoute !== 'string' ||
      raw.subRoute.length === 0 ||
      raw.subRoute.length > EMBED_MAX_SUBPATH_LENGTH ||
      !raw.subRoute.startsWith('/') ||
      raw.subRoute.includes('//') ||
      raw.subRoute.includes('\\') ||
      EMBED_CONTROL_CHAR_RE.test(raw.subRoute) ||
      EMBED_PROTOCOL_PREFIX_RE.test(raw.subRoute) ||
      raw.subRoute.includes('://')
    ) {
      throw new Error('INVALID_EMBEDDED_SUBPATH')
    }
    subRoute = raw.subRoute
  }
  let params: Record<string, string> | undefined
  if (raw.params !== undefined) {
    if (!raw.params || typeof raw.params !== 'object' || Array.isArray(raw.params)) {
      throw new Error('INVALID_NAVIGATE_PARAMS')
    }
    const entries = Object.entries(raw.params as Record<string, unknown>)
    if (entries.length > 16) throw new Error('INVALID_NAVIGATE_PARAMS')
    const clean: Record<string, string> = {}
    for (const [key, val] of entries) {
      if (
        key.length === 0 ||
        key.length > 64 ||
        !/^[A-Za-z0-9_.-]+$/.test(key) ||
        typeof val !== 'string' ||
        val.length > 256 ||
        EMBED_CONTROL_CHAR_RE.test(val)
      ) {
        throw new Error('INVALID_NAVIGATE_PARAMS')
      }
      clean[key] = val
    }
    params = clean
  }
  return {
    channel: raw.channel as ShellChannelId,
    ...(subRoute !== undefined ? { subRoute } : {}),
    ...(params !== undefined ? { params } : {})
  }
}

export function parseEmbeddedLocalRideActionPayload(value: unknown): EmbeddedLocalRideActionPayload {
  const raw = record(value, 'EmbeddedLocalRideActionPayload', ['action', 'activityId'])
  if (typeof raw.action !== 'string' || !LOCAL_RIDE_ACTIONS.has(raw.action as 'upload' | 'export' | 'delete')) {
    throw new Error('INVALID_LOCAL_RIDE_ACTION')
  }
  return {
    action: raw.action as 'upload' | 'export' | 'delete',
    activityId: parseEmbeddedActivityId(raw.activityId)
  }
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function nullableBoundedText(value: unknown, maxLen: number): string | null {
  if (value === null) return null
  if (typeof value !== 'string' || EMBED_CONTROL_CHAR_RE.test(value)) {
    throw new Error('INVALID_SHELL_CONTEXT')
  }
  return value.trim().slice(0, maxLen)
}

export function parseEmbeddedShellContextSnapshot(value: unknown): EmbeddedShellContextSnapshot {
  const raw = record(value, 'EmbeddedShellContextSnapshot', [
    'version',
    'activeChannel',
    'devices',
    'todayPulse',
    'localPendingRides'
  ])
  if (raw.version !== 2) throw new Error('INVALID_SHELL_CONTEXT')
  if (typeof raw.activeChannel !== 'string' || !EMBEDDED_OVERLAY_CHANNELS.has(raw.activeChannel as EmbeddedOverlayChannel)) {
    throw new Error('INVALID_SHELL_CONTEXT')
  }
  const devicesRaw = record(raw.devices, 'EmbeddedShellContextSnapshot.devices', [
    'trainerState',
    'trainerName',
    'trainerSimSupported',
    'hrState',
    'hrName'
  ])
  if (
    typeof devicesRaw.trainerState !== 'string' ||
    !SHELL_DEVICE_STATES.has(devicesRaw.trainerState as EmbeddedShellContextDeviceState) ||
    typeof devicesRaw.hrState !== 'string' ||
    !SHELL_DEVICE_STATES.has(devicesRaw.hrState as EmbeddedShellContextDeviceState) ||
    typeof devicesRaw.trainerSimSupported !== 'boolean'
  ) {
    throw new Error('INVALID_SHELL_CONTEXT')
  }
  const devices = {
    trainerState: devicesRaw.trainerState as EmbeddedShellContextDeviceState,
    trainerName: nullableBoundedText(devicesRaw.trainerName, 120),
    trainerSimSupported: devicesRaw.trainerSimSupported,
    hrState: devicesRaw.hrState as EmbeddedShellContextDeviceState,
    hrName: nullableBoundedText(devicesRaw.hrName, 120)
  }

  let todayPulse: EmbeddedShellContextSnapshot['todayPulse'] = null
  if (raw.todayPulse !== null) {
    const pulseRaw = record(raw.todayPulse, 'EmbeddedShellContextSnapshot.todayPulse', [
      'statusLabel',
      'statusTone',
      'tsbText',
      'riddenLoad',
      'plannedRemainingLoad'
    ])
    if (
      typeof pulseRaw.statusLabel !== 'string' ||
      pulseRaw.statusLabel.length > 48 ||
      typeof pulseRaw.statusTone !== 'string' ||
      !SHELL_PULSE_TONES.has(pulseRaw.statusTone as 'ok' | 'warn' | 'neutral') ||
      typeof pulseRaw.tsbText !== 'string' ||
      pulseRaw.tsbText.length > 24 ||
      typeof pulseRaw.riddenLoad !== 'number' ||
      !Number.isFinite(pulseRaw.riddenLoad) ||
      typeof pulseRaw.plannedRemainingLoad !== 'number' ||
      !Number.isFinite(pulseRaw.plannedRemainingLoad)
    ) {
      throw new Error('INVALID_SHELL_CONTEXT')
    }
    todayPulse = {
      statusLabel: pulseRaw.statusLabel.trim(),
      statusTone: pulseRaw.statusTone as 'ok' | 'warn' | 'neutral',
      tsbText: pulseRaw.tsbText.trim(),
      riddenLoad: Math.max(0, Math.round(pulseRaw.riddenLoad)),
      plannedRemainingLoad: Math.max(0, Math.round(pulseRaw.plannedRemainingLoad))
    }
  }

  if (!Array.isArray(raw.localPendingRides) || raw.localPendingRides.length > 50) {
    throw new Error('INVALID_SHELL_CONTEXT')
  }
  const localPendingRides: EmbeddedShellContextPendingRide[] = raw.localPendingRides.map(item => {
    const r = record(item, 'EmbeddedShellContextPendingRide', [
      'activityId',
      'title',
      'endedAt',
      'durationSeconds',
      'distanceM',
      'avgPowerW',
      'loadValue',
      'isWalFallback',
      'fitAvailable',
      'uploadStatus',
      'uploadError'
    ])
    if (
      typeof r.title !== 'string' ||
      typeof r.endedAt !== 'string' ||
      typeof r.isWalFallback !== 'boolean' ||
      typeof r.fitAvailable !== 'boolean' ||
      typeof r.uploadStatus !== 'string' ||
      !SHELL_UPLOAD_STATUSES.has(r.uploadStatus as 'pending' | 'uploading' | 'failed')
    ) {
      throw new Error('INVALID_SHELL_CONTEXT')
    }
    return {
      activityId: parseEmbeddedActivityId(r.activityId),
      title: r.title.trim().slice(0, 120),
      endedAt: r.endedAt.slice(0, 64),
      durationSeconds: finiteOrNull(r.durationSeconds),
      distanceM: finiteOrNull(r.distanceM),
      avgPowerW: finiteOrNull(r.avgPowerW),
      loadValue: finiteOrNull(r.loadValue),
      isWalFallback: r.isWalFallback,
      fitAvailable: r.fitAvailable,
      uploadStatus: r.uploadStatus as 'pending' | 'uploading' | 'failed',
      uploadError: nullableBoundedText(r.uploadError, 240)
    }
  })

  return {
    version: 2,
    activeChannel: raw.activeChannel as EmbeddedOverlayChannel,
    devices,
    todayPulse,
    localPendingRides
  }
}

export function parseEmbeddedWebShowRequest(value: unknown): EmbeddedWebShowRequest {
  const raw = record(value, 'EmbeddedWebShowRequest', ['tab', 'subPath', 'theme'])
  const tab = parseEmbeddedWebTab(raw.tab)
  let subPath: string | undefined
  if (raw.subPath !== undefined) {
    if (
      typeof raw.subPath !== 'string' ||
      raw.subPath.length === 0 ||
      raw.subPath.length > EMBED_MAX_SUBPATH_LENGTH ||
      !raw.subPath.startsWith('/') ||
      raw.subPath.includes('//') ||
      raw.subPath.includes('\\') ||
      EMBED_CONTROL_CHAR_RE.test(raw.subPath) ||
      EMBED_PROTOCOL_PREFIX_RE.test(raw.subPath) ||
      raw.subPath.includes('://')
    ) {
      throw new Error('INVALID_EMBEDDED_SUBPATH')
    }
    subPath = raw.subPath
  }
  const theme = raw.theme === undefined ? undefined : parseEmbeddedWebTheme(raw.theme)
  return {
    tab,
    ...(subPath !== undefined ? { subPath } : {}),
    ...(theme !== undefined ? { theme } : {})
  }
}

export function parseEmbeddedRightInset(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error('INVALID_RIGHT_INSET')
  }
  return value
}

export function parseEmbeddedOverlayOccluded(value: unknown): boolean {
  if (typeof value !== 'boolean') {
    throw new Error('INVALID_OVERLAY_OCCLUDED')
  }
  return value
}

export function parseEmbeddedActivityId(value: unknown): string {
  if (typeof value !== 'string' || !EMBED_SAFE_ID_RE.test(value)) {
    throw new Error('INVALID_ACTIVITY_ID')
  }
  return value
}

const CLOUD_ACTIVITY_ID_RE = /^[1-9][0-9]{0,19}$/

export function parseCloudActivityId(value: unknown): string {
  if (typeof value !== 'string' || !CLOUD_ACTIVITY_ID_RE.test(value)) {
    throw new Error('INVALID_CLOUD_ACTIVITY_ID')
  }
  return value
}

export function parseEmbeddedExternalUrl(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > EMBED_MAX_EXTERNAL_URL_LENGTH) {
    throw new Error('INVALID_EXTERNAL_URL')
  }
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    throw new Error('INVALID_EXTERNAL_URL')
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw new Error('INVALID_EXTERNAL_URL')
  }
  return parsed.href
}

export function parseEmbeddedLaunchWorkoutRequest(value: unknown): EmbeddedLaunchWorkoutRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('INVALID_LAUNCH_WORKOUT_PAYLOAD')
  }
  const raw = value as Record<string, unknown>
  const allowedKeys = new Set(['plannedWorkoutId', 'workoutId', 'workoutSlug', 'sceneId', 'title'])
  for (const key of Object.keys(raw)) {
    if (!allowedKeys.has(key)) {
      throw new Error('INVALID_LAUNCH_WORKOUT_PAYLOAD')
    }
  }
  let plannedWorkoutId: string | undefined
  if (raw.plannedWorkoutId !== undefined) {
    if (typeof raw.plannedWorkoutId !== 'string' || !EMBED_UUID_RE.test(raw.plannedWorkoutId)) {
      throw new Error('INVALID_PLANNED_WORKOUT_ID')
    }
    plannedWorkoutId = raw.plannedWorkoutId.toLowerCase()
  }
  let workoutId: string | undefined
  if (raw.workoutId !== undefined) {
    if (typeof raw.workoutId !== 'string' || !EMBED_SAFE_ID_RE.test(raw.workoutId)) {
      throw new Error('INVALID_WORKOUT_ID')
    }
    workoutId = raw.workoutId
  }
  let workoutSlug: string | undefined
  if (raw.workoutSlug !== undefined) {
    if (typeof raw.workoutSlug !== 'string' || !EMBED_SAFE_ID_RE.test(raw.workoutSlug)) {
      throw new Error('INVALID_WORKOUT_SLUG')
    }
    workoutSlug = raw.workoutSlug
  }
  let sceneId: string | undefined
  if (raw.sceneId !== undefined) {
    if (typeof raw.sceneId !== 'string' || !EMBED_SAFE_ID_RE.test(raw.sceneId)) {
      throw new Error('INVALID_SCENE_ID')
    }
    sceneId = raw.sceneId
  }
  let title: string | undefined
  if (raw.title !== undefined) {
    if (typeof raw.title !== 'string' || EMBED_CONTROL_CHAR_RE.test(raw.title)) {
      throw new Error('INVALID_WORKOUT_TITLE')
    }
    const trimmed = raw.title.trim()
    if (trimmed.length === 0 || trimmed.length > EMBED_MAX_TITLE_LENGTH) {
      throw new Error('INVALID_WORKOUT_TITLE')
    }
    title = trimmed
  }
  if (plannedWorkoutId === undefined && workoutId === undefined && workoutSlug === undefined) {
    throw new Error('INVALID_LAUNCH_WORKOUT_PAYLOAD')
  }
  return {
    ...(plannedWorkoutId !== undefined ? { plannedWorkoutId } : {}),
    ...(workoutId !== undefined ? { workoutId } : {}),
    ...(workoutSlug !== undefined ? { workoutSlug } : {}),
    ...(sceneId !== undefined ? { sceneId } : {}),
    ...(title !== undefined ? { title } : {})
  }
}

export function parseSquadRoomCode(value: unknown): string {
  if (typeof value !== 'string') throw new TypeError('INVALID_SQUAD_ROOM_CODE')
  const normalized = value.replace(/\s+/g, '')
  if (!SQUAD_ROOM_CODE_PATTERN.test(normalized)) throw new TypeError('INVALID_SQUAD_ROOM_CODE')
  return normalized
}

export function parseSquadCreateRequest(value: unknown): SquadCreateRequest {
  const obj = record(value, 'SquadCreateRequest', ['routeId', 'routeRevision', 'contentHash', 'trainerReady', 'rideKind', 'sceneAtmosphereId'])
  if (typeof obj.routeId !== 'string' || !SQUAD_ROUTE_ID_PATTERN.test(obj.routeId)) {
    throw new TypeError('INVALID_SQUAD_ROUTE_ID')
  }
  if (typeof obj.routeRevision !== 'number' || !Number.isInteger(obj.routeRevision) || obj.routeRevision < 1) {
    throw new TypeError('INVALID_SQUAD_ROUTE_REVISION')
  }
  if (typeof obj.contentHash !== 'string' || !SQUAD_HASH_PATTERN.test(obj.contentHash)) {
    throw new TypeError('INVALID_SQUAD_CONTENT_HASH')
  }
  if (obj.trainerReady !== undefined && typeof obj.trainerReady !== 'boolean') {
    throw new TypeError('INVALID_SQUAD_TRAINER_READY')
  }
  if (obj.rideKind !== undefined && !isSquadRideKind(obj.rideKind)) {
    throw new TypeError('INVALID_SQUAD_RIDE_KIND')
  }
  if (
    obj.sceneAtmosphereId !== undefined &&
    obj.sceneAtmosphereId !== null &&
    (typeof obj.sceneAtmosphereId !== 'string' || !SQUAD_ATMOSPHERE_ID_PATTERN.test(obj.sceneAtmosphereId))
  ) {
    throw new TypeError('INVALID_SQUAD_ATMOSPHERE_ID')
  }
  return {
    routeId: obj.routeId,
    routeRevision: obj.routeRevision,
    contentHash: obj.contentHash,
    ...(obj.trainerReady !== undefined ? { trainerReady: obj.trainerReady } : {}),
    ...(obj.rideKind !== undefined ? { rideKind: obj.rideKind } : {}),
    ...(obj.sceneAtmosphereId !== undefined ? { sceneAtmosphereId: obj.sceneAtmosphereId } : {})
  }
}

export function parseSquadSetAtmosphereRequest(value: unknown): SquadSetAtmosphereRequest {
  const obj = record(value, 'SquadSetAtmosphereRequest', ['sceneAtmosphereId'])
  if (
    obj.sceneAtmosphereId !== null &&
    (typeof obj.sceneAtmosphereId !== 'string' || !SQUAD_ATMOSPHERE_ID_PATTERN.test(obj.sceneAtmosphereId))
  ) {
    throw new TypeError('INVALID_SQUAD_ATMOSPHERE_ID')
  }
  return {
    sceneAtmosphereId: obj.sceneAtmosphereId
  }
}

export function parseSquadJoinRequest(value: unknown): SquadJoinRequest {
  const obj = record(value, 'SquadJoinRequest', ['roomCode', 'contentHash', 'trainerReady', 'rideKind'])
  const roomCode = parseSquadRoomCode(obj.roomCode)
  if (typeof obj.contentHash !== 'string' || !SQUAD_HASH_PATTERN.test(obj.contentHash)) {
    throw new TypeError('INVALID_SQUAD_CONTENT_HASH')
  }
  if (obj.trainerReady !== undefined && typeof obj.trainerReady !== 'boolean') {
    throw new TypeError('INVALID_SQUAD_TRAINER_READY')
  }
  if (obj.rideKind !== undefined && !isSquadRideKind(obj.rideKind)) {
    throw new TypeError('INVALID_SQUAD_RIDE_KIND')
  }
  return {
    roomCode,
    contentHash: obj.contentHash,
    ...(obj.trainerReady !== undefined ? { trainerReady: obj.trainerReady } : {}),
    ...(obj.rideKind !== undefined ? { rideKind: obj.rideKind } : {})
  }
}

export function parseSquadSetReadyRequest(value: unknown): SquadSetReadyRequest {
  const obj = record(value, 'SquadSetReadyRequest', ['ready', 'trainerReady', 'rideKind'])
  if (typeof obj.ready !== 'boolean') throw new TypeError('INVALID_SQUAD_READY')
  if (typeof obj.trainerReady !== 'boolean') throw new TypeError('INVALID_SQUAD_TRAINER_READY')
  if (!isSquadRideKind(obj.rideKind)) throw new TypeError('INVALID_SQUAD_RIDE_KIND')
  if (obj.ready && !obj.trainerReady) throw new TypeError('INVALID_SQUAD_READY_WITHOUT_TRAINER')
  return {
    ready: obj.ready,
    trainerReady: obj.trainerReady,
    rideKind: obj.rideKind
  }
}

export function parseSquadPacerUpsertRequest(value: unknown): SquadPacerUpsertRequest {
  const obj = record(value, 'SquadPacerUpsertRequest', ['id', 'slot', 'targetWkg'])
  if (
    typeof obj.targetWkg !== 'number' ||
    !Number.isFinite(obj.targetWkg) ||
    obj.targetWkg < SQUAD_PACER_MIN_WKG ||
    obj.targetWkg > SQUAD_PACER_MAX_WKG
  ) {
    throw new TypeError('INVALID_SQUAD_PACER_WKG')
  }
  if (obj.id !== undefined && (typeof obj.id !== 'string' || !SQUAD_TARGET_ID_PATTERN.test(obj.id))) {
    throw new TypeError('INVALID_SQUAD_PACER_ID')
  }
  if (
    obj.slot !== undefined &&
    (typeof obj.slot !== 'number' || !Number.isInteger(obj.slot) || obj.slot < 0 || obj.slot >= MAX_ROOM_MEMBERS)
  ) {
    throw new TypeError('INVALID_SQUAD_PACER_SLOT')
  }
  return {
    targetWkg: Math.round(obj.targetWkg * 10) / 10,
    ...(obj.id !== undefined ? { id: obj.id } : {}),
    ...(obj.slot !== undefined ? { slot: obj.slot } : {})
  }
}

export function parseSquadKickRequest(value: unknown): SquadKickRequest {
  const obj = record(value, 'SquadKickRequest', ['targetKind', 'targetId'])
  if (!isSquadKickTargetKind(obj.targetKind)) throw new TypeError('INVALID_SQUAD_KICK_TARGET_KIND')
  if (typeof obj.targetId !== 'string' || !SQUAD_TARGET_ID_PATTERN.test(obj.targetId)) {
    throw new TypeError('INVALID_SQUAD_KICK_TARGET_ID')
  }
  return {
    targetKind: obj.targetKind,
    targetId: obj.targetId
  }
}

export function parseUpdateDismissVersion(value: unknown): string {
  if (!isValidSemver(value)) {
    throw new TypeError('INVALID_UPDATE_VERSION')
  }
  return value
}

export function parseUpdateDownloadMode(value: unknown): UpdateDownloadMode {
  if (value !== 'page' && value !== 'direct') {
    throw new TypeError('INVALID_UPDATE_DOWNLOAD_MODE')
  }
  return value
}

export function parseUpdateAccountNicknameInput(value: unknown): string {
  if (typeof value !== 'string') {
    throw new TypeError('INVALID_ACCOUNT_NICKNAME_PAYLOAD')
  }
  if (Buffer.byteLength(value, 'utf8') > ACCOUNT_PROFILE_MAX_REQUEST_BYTES) {
    throw new TypeError('ACCOUNT_NICKNAME_PAYLOAD_TOO_LARGE')
  }
  return value
}

export function parseFeedbackSubmitRequest(value: unknown): FeedbackSubmitRequest {
  const obj = record(value, 'FeedbackSubmitRequest', ['category', 'summary', 'description', 'includeDiagnostics'])
  if (!isFeedbackCategory(obj.category)) {
    throw new TypeError('INVALID_FEEDBACK_CATEGORY')
  }
  if (typeof obj.summary !== 'string') {
    throw new TypeError('INVALID_FEEDBACK_SUMMARY')
  }
  const summary = obj.summary.trim()
  if (summary.length < FEEDBACK_SUMMARY_MIN_LENGTH || summary.length > FEEDBACK_SUMMARY_MAX_LENGTH) {
    throw new TypeError('INVALID_FEEDBACK_SUMMARY')
  }
  let description: string | undefined
  if (obj.description !== undefined) {
    if (typeof obj.description !== 'string') {
      throw new TypeError('INVALID_FEEDBACK_DESCRIPTION')
    }
    const trimmedDesc = obj.description.trim()
    if (trimmedDesc.length > FEEDBACK_DESCRIPTION_MAX_LENGTH) {
      throw new TypeError('INVALID_FEEDBACK_DESCRIPTION')
    }
    if (trimmedDesc.length > 0) {
      description = trimmedDesc
    }
  }
  if (typeof obj.includeDiagnostics !== 'boolean') {
    throw new TypeError('INVALID_FEEDBACK_INCLUDE_DIAGNOSTICS')
  }
  return {
    category: obj.category,
    summary,
    ...(description !== undefined ? { description } : {}),
    includeDiagnostics: obj.includeDiagnostics
  }
}

export function parseDiagnosticsExportRequest(value: unknown): DiagnosticsExportRequest {
  if (value === undefined || value === null) return {}
  const obj = record(value, 'DiagnosticsExportRequest', ['category', 'summary', 'description'])
  const out: DiagnosticsExportRequest = {}
  if (obj.category !== undefined) {
    if (!isFeedbackCategory(obj.category)) {
      throw new TypeError('INVALID_FEEDBACK_CATEGORY')
    }
    out.category = obj.category
  }
  if (obj.summary !== undefined) {
    if (typeof obj.summary !== 'string') {
      throw new TypeError('INVALID_FEEDBACK_SUMMARY')
    }
    const trimmed = obj.summary.trim()
    if (trimmed.length > FEEDBACK_SUMMARY_MAX_LENGTH) {
      throw new TypeError('INVALID_FEEDBACK_SUMMARY')
    }
    if (trimmed.length > 0) out.summary = trimmed
  }
  if (obj.description !== undefined) {
    if (typeof obj.description !== 'string') {
      throw new TypeError('INVALID_FEEDBACK_DESCRIPTION')
    }
    const trimmed = obj.description.trim()
    if (trimmed.length > FEEDBACK_DESCRIPTION_MAX_LENGTH) {
      throw new TypeError('INVALID_FEEDBACK_DESCRIPTION')
    }
    if (trimmed.length > 0) out.description = trimmed
  }
  return out
}

export function parseDiagnosticsRevealRequest(value: unknown): DiagnosticsRevealRequest {
  const obj = record(value, 'DiagnosticsRevealRequest', ['target', 'filePath'])
  if (obj.target === 'logs_dir') {
    if (obj.filePath !== undefined) {
      throw new TypeError('INVALID_DIAGNOSTICS_REVEAL_REQUEST')
    }
    return { target: 'logs_dir' }
  }
  if (obj.target === 'exported_file') {
    if (typeof obj.filePath !== 'string' || obj.filePath.trim().length === 0 || obj.filePath.length > 1024) {
      throw new TypeError('INVALID_DIAGNOSTICS_REVEAL_PATH')
    }
    return { target: 'exported_file', filePath: obj.filePath }
  }
  throw new TypeError('INVALID_DIAGNOSTICS_REVEAL_TARGET')
}
