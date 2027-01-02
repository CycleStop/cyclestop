import { logControlTiming, type ControlTiming } from '../shared/controlTiming'
import type {
  AccountNicknameUpdateResult,
  CatalogQuery,
  CreateActivityIntent,
  DiagnosticsExportRequest,
  DiagnosticsExportResult,
  DiagnosticsRevealRequest,
  DiagnosticsRevealResult,
  EmbeddedLaunchWorkoutRequest,
  EmbeddedLocalRideActionPayload,
  EmbeddedNavigateChannelPayload,
  EmbeddedOverlayStatePayload,
  EmbeddedShellContextSnapshot,
  EmbeddedTopSheetTab,
  EmbeddedWebDataChangeKind,
  EmbeddedWebShowRequest,
  EmbeddedWebStatus,
  EmbeddedWebTheme,
  FeedbackSubmitRequest,
  FeedbackSubmitResult,
  FitExportResult,
  FitUploadState,
  HistoryDeleteResult,
  HistoryPage,
  HistoryRecord,
  IntervalsPushResult,
  IntervalsPushStatus,
  LocalFitStatus,
  OwnerScope,
  PlannedWorkoutsCacheSnapshot,
  PlannedWorkoutsRange,
  RuntimeSnapshot,
  UpdateCheckState,
  UpdateDownloadMode
} from '../shared/contracts'
import type { DeviceBinding, DeviceBindings } from './deviceBindingStore'
import {
  parseCatalogQuery,
  parseCloudActivityId,
  parseConnectDeviceIntent,
  parseControlMode,
  parseControlTiming,
  parseCreateActivityIntent,
  parseDesktopEnvelopeRequest,
  parseDeviceKindIntent,
  parseDiagnosticsExportRequest,
  parseDiagnosticsRevealRequest,
  parseEmbeddedActivityId,
  parseEmbeddedExternalUrl,
  parseEmbeddedLaunchWorkoutRequest,
  parseEmbeddedLocalRideActionPayload,
  parseEmbeddedNavigateChannelPayload,
  parseEmbeddedOverlayOccluded,
  parseEmbeddedOverlayStatePayload,
  parseEmbeddedRightInset,
  parseEmbeddedShellContextSnapshot,
  parseEmbeddedTopSheetTab,
  parseEmbeddedWebDataChangeKind,
  parseEmbeddedWebShowRequest,
  parseEmbeddedWebTheme,
  parseFeedbackSubmitRequest,
  parseIntensity,
  parseRequestId,
  parseSessionId,
  parseUpdateAccountNicknameInput,
  parseUpdateDismissVersion,
  parseUpdateDownloadMode,
  parseWorkoutId,
  requireCurrentGeneration
} from './ipcValidation'

export type DeviceManagementIssue =
  | 'connect_failed'
  | 'disconnect_failed'
  | 'reconnect_failed'
  | 'clear_failed'
  | 'save_failed'
  | null

export type ReconnectDeviceIntent = {
  kind: 'trainer' | 'heart_rate'
  deviceId?: string
}

const RECONNECT_ALLOWED_KEYS = new Set(['kind', 'deviceId'])

export function parseReconnectDeviceIntent(value: unknown): ReconnectDeviceIntent {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('reconnect intent must be an object')
  }
  const record = value as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (!RECONNECT_ALLOWED_KEYS.has(key)) {
      throw new Error(`unexpected reconnect intent field: ${key}`)
    }
  }
  const { kind } = parseDeviceKindIntent({ kind: record.kind })
  if (record.deviceId === undefined) {
    return { kind }
  }
  if (typeof record.deviceId !== 'string' || record.deviceId.trim().length === 0) {
    throw new Error('reconnect deviceId must be a non-empty string')
  }
  return { kind, deviceId: record.deviceId.trim() }
}

export function createValidatedIpcHandlers(options: {
  catalogQuery: (query: CatalogQuery) => unknown
  catalogGet: (id: string) => unknown
  connectDevice: (
    kind: 'trainer' | 'heart_rate',
    deviceId: string,
    generation: number
  ) => Promise<Record<string, unknown>>
  reconnectDevice?: (
    kind: 'trainer' | 'heart_rate',
    deviceId: string
  ) => Promise<Record<string, unknown>>
  saveBinding: (binding: DeviceBinding) => Promise<DeviceBindings>
  readBindings: () => Promise<DeviceBindings>
  disconnectDevice: (kind: 'trainer' | 'heart_rate') => Promise<RuntimeSnapshot>
  clearBinding: (kind: 'trainer' | 'heart_rate') => Promise<DeviceBindings>
  currentDevice: (kind: 'trainer' | 'heart_rate') => {
    id: string | null
    label: string | null
    connection: string
  } | null
  isBindingClearPending: (kind: 'trainer' | 'heart_rate') => boolean
  deviceChangesBlocked: () => boolean
  getDeviceIssue: (kind: 'trainer' | 'heart_rate') => DeviceManagementIssue
  setDeviceIssue: (kind: 'trainer' | 'heart_rate', issue: DeviceManagementIssue) => void
  suppressAutoConnect: (kind: 'trainer' | 'heart_rate') => void
  allowAutoConnect: (kind: 'trainer' | 'heart_rate') => void
  createActivity: (intent: CreateActivityIntent) => unknown
  intensity: (percent: number, timing?: ControlTiming) => unknown
  mode: (mode: 'erg' | 'free_ride' | 'sim', timing?: ControlTiming) => unknown
  end: (requestId: string) => unknown
  diagnostics: (sessionId: string) => unknown
  desktopEnvelope: (sessionId: string | null) => unknown
  currentGenerationId: () => string
}) {
  const requireDeviceChangesAllowed = () => {
    if (options.deviceChangesBlocked()) {
      throw new Error('device changes are unavailable during an active workout')
    }
  }
  return {
    catalogQuery: (value: unknown) => options.catalogQuery(parseCatalogQuery(value)),
    catalogGet: (value: unknown) => options.catalogGet(parseWorkoutId(value)),
    connectDevice: async (value: unknown) => {
      const request = parseConnectDeviceIntent(value)
      // Read-only BLE heart-rate sensors may be hot-connected during an active ride without
      // interrupting FTMS control, 3D rendering, or squad room membership.
      if (request.kind !== 'heart_rate') {
        requireDeviceChangesAllowed()
      }
      const current = options.currentDevice(request.kind)
      if (
        options.isBindingClearPending(request.kind)
        || (current && current.connection !== 'disconnected')
      ) {
        throw new Error(`device_connect_blocked: ${request.kind} must be disconnected with no pending binding clear`)
      }
      let connected: Record<string, unknown>
      try {
        connected = await options.connectDevice(request.kind, request.deviceId, request.generation)
      } catch (error) {
        options.setDeviceIssue(request.kind, 'connect_failed')
        throw error
      }
      const binding: DeviceBinding = {
        kind: request.kind,
        id: String(connected.device_id),
        label: String(connected.label)
      }
      try {
        const bindings = await options.saveBinding(binding)
        options.setDeviceIssue(request.kind, null)
        return { connected, bindings, bindingIssue: null }
      } catch {
        options.setDeviceIssue(request.kind, 'save_failed')
        return {
          connected,
          bindings: await options.readBindings(),
          bindingIssue: 'save_failed' as const
        }
      }
    },
    disconnectDevice: async (value: unknown) => {
      const { kind } = parseDeviceKindIntent(value)
      if (kind !== 'heart_rate') {
        requireDeviceChangesAllowed()
      }
      options.suppressAutoConnect(kind)
      let snapshot: RuntimeSnapshot
      try {
        snapshot = await options.disconnectDevice(kind)
      } catch (error) {
        options.setDeviceIssue(kind, 'disconnect_failed')
        throw error
      }
      try {
        const bindings = await options.clearBinding(kind)
        options.setDeviceIssue(kind, null)
        options.allowAutoConnect(kind)
        return { kind, snapshot, bindings, bindingIssue: null }
      } catch {
        options.setDeviceIssue(kind, 'clear_failed')
        return {
          kind,
          snapshot,
          bindings: await options.readBindings(),
          bindingIssue: 'clear_failed' as const
        }
      }
    },
    reconnectDevice: async (value: unknown) => {
      if (!options.reconnectDevice) {
        throw new Error('RECONNECT_UNAVAILABLE')
      }
      const request = parseReconnectDeviceIntent(value)
      if (options.isBindingClearPending(request.kind)) {
        throw new Error(`device_reconnect_blocked: ${request.kind} has a pending binding clear`)
      }
      const current = options.currentDevice(request.kind)
      if (current && current.connection !== 'disconnected') {
        throw new Error(`device_reconnect_blocked: ${request.kind} must be disconnected before reconnecting`)
      }
      const bindings = await options.readBindings()
      const boundId = current?.id || bindings[request.kind]?.id || null
      if (!boundId) {
        throw new Error(`device_reconnect_blocked: no original bound ${request.kind} device to reconnect`)
      }
      if (request.deviceId && request.deviceId !== boundId) {
        throw new Error(
          `reconnect_device_mismatch: ${request.kind} reconnect may only target original bound device ${boundId}`
        )
      }
      try {
        const reconnected = await options.reconnectDevice(request.kind, boundId)
        options.setDeviceIssue(request.kind, null)
        return {
          kind: request.kind,
          deviceId: boundId,
          reconnected,
          recoveryRequired: request.kind === 'trainer'
        }
      } catch (error) {
        options.setDeviceIssue(request.kind, 'reconnect_failed')
        throw error
      }
    },
    retryClearBinding: async (value: unknown) => {
      const { kind } = parseDeviceKindIntent(value)
      requireDeviceChangesAllowed()
      if (options.getDeviceIssue(kind) !== 'clear_failed' || !options.isBindingClearPending(kind)) {
        throw new Error(`binding_clear_retry_blocked: ${kind} has no pending clear failure`)
      }
      const current = options.currentDevice(kind)
      if (!current || current.connection !== 'disconnected') {
        throw new Error(`binding_clear_blocked: ${kind} is not disconnected`)
      }
      const bindings = await options.clearBinding(kind)
      options.setDeviceIssue(kind, null)
      options.allowAutoConnect(kind)
      return { kind, bindings, bindingIssue: null }
    },
    retrySaveBinding: async (value: unknown) => {
      const { kind } = parseDeviceKindIntent(value)
      requireDeviceChangesAllowed()
      if (options.getDeviceIssue(kind) !== 'save_failed') {
        throw new Error(`binding_save_retry_blocked: ${kind} has no pending save failure`)
      }
      const current = options.currentDevice(kind)
      if (
        !current
        || current.connection !== 'connected'
        || !current.id
        || !current.label
      ) {
        throw new Error(`binding_save_blocked: ${kind} is not connected`)
      }
      const binding: DeviceBinding = { kind, id: current.id, label: current.label }
      const bindings = await options.saveBinding(binding)
      options.setDeviceIssue(kind, null)
      return { kind, bindings, bindingIssue: null }
    },
    deviceManagementState: () => ({
      issues: {
        trainer: options.getDeviceIssue('trainer'),
        heart_rate: options.getDeviceIssue('heart_rate')
      }
    }),
    createActivity: (value: unknown) => options.createActivity(parseCreateActivityIntent(value)),
    intensity: (value: unknown, diagnostics?: unknown) => {
      const timing = parseControlTiming(diagnostics)
      logControlTiming(timing?.requestId, 't1_ipc_in')
      const percent = parseIntensity(value)
      return timing ? options.intensity(percent, timing) : options.intensity(percent)
    },
    mode: (value: unknown, diagnostics?: unknown) => {
      const timing = parseControlTiming(diagnostics)
      logControlTiming(timing?.requestId, 't1_ipc_in')
      const mode = parseControlMode(value)
      return timing ? options.mode(mode, timing) : options.mode(mode)
    },
    end: (value: unknown) => options.end(parseRequestId(value)),
    diagnostics: (value: unknown) => options.diagnostics(parseSessionId(value)),
    desktopEnvelope: (value: unknown) => {
      const request = parseDesktopEnvelopeRequest(value)
      requireCurrentGeneration(request.runtimeGenerationId, options.currentGenerationId())
      return options.desktopEnvelope(request.sessionId)
    }
  }
}

export function createHistoryIpcHandlers(options: {
  currentOwner(): OwnerScope
  list(owner: OwnerScope, cursor: unknown): Promise<HistoryPage>
  get(owner: OwnerScope, activityId: unknown): Promise<HistoryRecord | null>
  delete?(owner: OwnerScope, activityId: unknown): Promise<HistoryDeleteResult>
  fitStatus?(owner: OwnerScope, activityId: unknown): Promise<LocalFitStatus>
  exportFit?(activityId: unknown, suggestedName?: unknown): Promise<FitExportResult>
  uploadStatus?(activityId: unknown): Promise<FitUploadState>
  uploadFit?(activityId: unknown, title?: unknown, plannedWorkoutId?: unknown, packSelection?: unknown): Promise<FitUploadState>
  openCloudActivity?(activityId: unknown): Promise<void>
}) {
  const read = async <T>(operation: (owner: OwnerScope) => Promise<T>) => {
    const owner = options.currentOwner()
    const result = await operation(owner)
    if (options.currentOwner() !== owner) throw new Error('LOCAL_OWNER_CHANGED')
    return result
  }
  const hasNonEmptyTitle = (value: unknown): boolean =>
    typeof value === 'string' && value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().length > 0

  const resolveStoredTitle = async (id: unknown): Promise<string | undefined> => {
    try {
      const record = await read(owner => options.get(owner, id))
      const raw = record?.segment?.name ?? record?.workout?.name
      return hasNonEmptyTitle(raw) ? raw!.trim() : undefined
    } catch {
      return undefined
    }
  }

  return {
    list: (cursor: unknown) => read(owner => options.list(owner, cursor)),
    get: (id: unknown) => read(owner => options.get(owner, id)),
    delete: async (id: unknown): Promise<HistoryDeleteResult> => {
      if (!options.delete) throw new Error('HISTORY_DELETE_UNAVAILABLE')
      const owner = options.currentOwner()
      return options.delete(owner, id)
    },
    fitStatus: (id: unknown) => {
      if (!options.fitStatus) throw new Error('FIT_STATUS_UNAVAILABLE')
      return read(owner => options.fitStatus!(owner, id))
    },
    exportFit: async (id: unknown, suggestedName?: unknown) => {
      if (!options.exportFit) throw new Error('FIT_EXPORT_UNAVAILABLE')
      const resolvedName = hasNonEmptyTitle(suggestedName)
        ? suggestedName
        : await resolveStoredTitle(id)
      return options.exportFit(id, resolvedName)
    },
    uploadStatus: (id: unknown) => {
      if (!options.uploadStatus) throw new Error('FIT_UPLOAD_UNAVAILABLE')
      return options.uploadStatus(id)
    },
    uploadFit: async (id: unknown, title?: unknown, plannedWorkoutId?: unknown, packSelection?: unknown) => {
      if (!options.uploadFit) throw new Error('FIT_UPLOAD_UNAVAILABLE')
      const resolvedTitle = hasNonEmptyTitle(title)
        ? title
        : await resolveStoredTitle(id)
      return packSelection !== undefined
        ? options.uploadFit(id, resolvedTitle, plannedWorkoutId, packSelection)
        : options.uploadFit(id, resolvedTitle, plannedWorkoutId)
    },
    openCloudActivity: (id: unknown) => {
      if (!options.openCloudActivity) throw new Error('FIT_UPLOAD_UNAVAILABLE')
      return options.openCloudActivity(id)
    }
  }
}

export function parsePlannedWorkoutsRange(value: unknown): PlannedWorkoutsRange | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('INVALID_PLANNED_WORKOUTS_RANGE')
  }
  const record = value as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (key !== 'from' && key !== 'to') {
      throw new Error('INVALID_PLANNED_WORKOUTS_RANGE')
    }
  }
  const range: PlannedWorkoutsRange = {}
  if (record.from !== undefined) {
    if (typeof record.from !== 'string') throw new Error('INVALID_PLANNED_WORKOUTS_RANGE')
    range.from = record.from
  }
  if (record.to !== undefined) {
    if (typeof record.to !== 'string') throw new Error('INVALID_PLANNED_WORKOUTS_RANGE')
    range.to = record.to
  }
  return range
}

export function createPlannedWorkoutsIpcHandlers(options: {
  currentUserId(): string | null
  getCached(userId: string): PlannedWorkoutsCacheSnapshot
  sync(userId: string, range?: PlannedWorkoutsRange): Promise<PlannedWorkoutsCacheSnapshot>
}) {
  return {
    getCached: (): PlannedWorkoutsCacheSnapshot | null => {
      const userId = options.currentUserId()
      if (!userId) return null
      return options.getCached(userId)
    },
    sync: async (rawRange?: unknown): Promise<PlannedWorkoutsCacheSnapshot | null> => {
      const range = parsePlannedWorkoutsRange(rawRange)
      const userId = options.currentUserId()
      if (!userId) return null
      const result = await options.sync(userId, range)
      if (options.currentUserId() !== userId) throw new Error('LOCAL_OWNER_CHANGED')
      return result
    }
  }
}

export function createEmbeddedWebIpcHandlers(options: {
  show(req: EmbeddedWebShowRequest): Promise<EmbeddedWebStatus>
  hide(): Promise<void> | void
  setRightInset(px: number): Promise<void> | void
  setOverlayOccluded(occluded: boolean): Promise<void> | void
  captureAndOcclude?(occluded: boolean): Promise<string | null>
  pushShellContext?(snapshot: EmbeddedShellContextSnapshot): Promise<void> | void
  reload(): Promise<void> | void
  syncTheme(theme: EmbeddedWebTheme): Promise<void> | void
  getStatus(): EmbeddedWebStatus
}) {
  return {
    show: (value: unknown) => options.show(parseEmbeddedWebShowRequest(value)),
    hide: async () => { await options.hide() },
    setRightInset: async (value: unknown) => { await options.setRightInset(parseEmbeddedRightInset(value)) },
    setOverlayOccluded: async (value: unknown) => { await options.setOverlayOccluded(parseEmbeddedOverlayOccluded(value)) },
    captureAndOcclude: async (value: unknown): Promise<string | null> => {
      const occluded = parseEmbeddedOverlayOccluded(value)
      if (options.captureAndOcclude) return options.captureAndOcclude(occluded)
      await options.setOverlayOccluded(occluded)
      return null
    },
    pushShellContext: async (value: unknown) => {
      const snapshot = parseEmbeddedShellContextSnapshot(value)
      await options.pushShellContext?.(snapshot)
    },
    reload: async () => { await options.reload() },
    syncTheme: async (value: unknown) => { await options.syncTheme(parseEmbeddedWebTheme(value)) },
    getStatus: () => options.getStatus()
  }
}

export function createEmbeddedBridgeIpcHandlers(options: {
  onLaunchWorkout(req: EmbeddedLaunchWorkoutRequest): Promise<void> | void
  onOpenActivityReview(activityId: string): Promise<void> | void
  onSyncTheme(theme: EmbeddedWebTheme): Promise<void> | void
  onNotifyDataChanged(kind: EmbeddedWebDataChangeKind): Promise<void> | void
  onOpenTopSheet?(tab: EmbeddedTopSheetTab): Promise<void> | void
  onNotifyOverlayState?(payload: EmbeddedOverlayStatePayload): Promise<void> | void
  onNavigateChannel?(payload: EmbeddedNavigateChannelPayload): Promise<void> | void
  onLocalRideAction?(payload: EmbeddedLocalRideActionPayload): Promise<unknown> | unknown
  onOpenExternal(url: string): Promise<void> | void
  onRequestReauth(): Promise<void> | void
  onRequestLogout(): Promise<void> | void
}) {
  return {
    launchWorkout: async (value: unknown) => {
      await options.onLaunchWorkout(parseEmbeddedLaunchWorkoutRequest(value))
    },
    openActivityReview: async (value: unknown) => {
      await options.onOpenActivityReview(parseEmbeddedActivityId(value))
    },
    syncTheme: async (value: unknown) => {
      await options.onSyncTheme(parseEmbeddedWebTheme(value))
    },
    notifyDataChanged: async (value: unknown) => {
      await options.onNotifyDataChanged(parseEmbeddedWebDataChangeKind(value))
    },
    openTopSheet: async (value: unknown) => {
      await options.onOpenTopSheet?.(parseEmbeddedTopSheetTab(value))
    },
    notifyOverlayState: async (value: unknown) => {
      await options.onNotifyOverlayState?.(parseEmbeddedOverlayStatePayload(value))
    },
    navigateChannel: async (value: unknown) => {
      await options.onNavigateChannel?.(parseEmbeddedNavigateChannelPayload(value))
    },
    localRideAction: async (value: unknown) => {
      return options.onLocalRideAction?.(parseEmbeddedLocalRideActionPayload(value))
    },
    openExternal: async (value: unknown) => {
      await options.onOpenExternal(parseEmbeddedExternalUrl(value))
    },
    requestReauth: async () => {
      await options.onRequestReauth()
    },
    requestLogout: async () => {
      await options.onRequestLogout()
    }
  }
}

export function createIntervalsPushIpcHandlers(options: {
  getStatus(cloudActivityId: string): Promise<IntervalsPushStatus | null>
  pushActivity(cloudActivityId: string): Promise<IntervalsPushResult>
}) {
  return {
    getStatus: (cloudActivityId: unknown) => options.getStatus(parseCloudActivityId(cloudActivityId)),
    pushActivity: (cloudActivityId: unknown) => options.pushActivity(parseCloudActivityId(cloudActivityId))
  }
}

export function createUpdateIpcHandlers(options: {
  getState(): Promise<UpdateCheckState>
  checkNow(): Promise<UpdateCheckState>
  dismissVersion(version: string): Promise<UpdateCheckState>
  openDownload(mode: UpdateDownloadMode): Promise<void>
}) {
  return {
    getState: () => options.getState(),
    checkNow: () => options.checkNow(),
    dismissVersion: (version: unknown) => options.dismissVersion(parseUpdateDismissVersion(version)),
    openDownload: (mode: unknown) => options.openDownload(parseUpdateDownloadMode(mode))
  }
}

export function createAccountProfileIpcHandlers(options: {
  updateNickname(nickname: string): Promise<AccountNicknameUpdateResult>
}) {
  return {
    updateNickname: async (value: unknown): Promise<AccountNicknameUpdateResult> => {
      let nickname: string
      try {
        nickname = parseUpdateAccountNicknameInput(value)
      } catch (error) {
        if (error instanceof Error && error.message === 'ACCOUNT_NICKNAME_PAYLOAD_TOO_LARGE') {
          return { ok: false, code: 'INVALID_REQUEST', reason: 'NICKNAME_TOO_LONG' }
        }
        return { ok: false, code: 'INVALID_REQUEST', reason: 'NICKNAME_EMPTY' }
      }
      return options.updateNickname(nickname)
    }
  }
}

export function createDiagnosticsIpcHandlers(options: {
  submitFeedback(request: FeedbackSubmitRequest): Promise<FeedbackSubmitResult>
  exportBundle(request: DiagnosticsExportRequest): Promise<DiagnosticsExportResult>
  revealFile(request: DiagnosticsRevealRequest): Promise<DiagnosticsRevealResult>
}) {
  return {
    submitFeedback: (value: unknown) => options.submitFeedback(parseFeedbackSubmitRequest(value)),
    exportBundle: (value: unknown) => options.exportBundle(parseDiagnosticsExportRequest(value)),
    revealFile: (value: unknown) => options.revealFile(parseDiagnosticsRevealRequest(value))
  }
}
