import type {
  CatalogStatus,
  DesktopLocalApi,
  EmbeddedLaunchWorkoutRequest,
  EmbeddedLocalRideActionPayload,
  EmbeddedNavigateChannelPayload,
  EmbeddedOverlayStatePayload,
  EmbeddedTopSheetTab,
  EmbeddedWebApi,
  EmbeddedWebDataChangeKind,
  EmbeddedWebStatus,
  EmbeddedWebTab,
  EmbeddedWebTheme,
  IdentityState,
  TodayStatusSnapshot
} from '../shared/contracts'
import { contextBridge, ipcRenderer } from 'electron'

import type { AssistantDeviceState, VoiceDevice } from '../shared/assistant'

const invoke = <T>(channel: string, value?: unknown): Promise<T> =>
  value === undefined ? ipcRenderer.invoke(channel) : ipcRenderer.invoke(channel, value)

function subscribe<T>(channel: string, listener: (value: T) => void) {
  const handler = (_event: Electron.IpcRendererEvent, value: T) => listener(value)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

const embeddedWebApi: EmbeddedWebApi = {
  show: req => invoke('embeddedWeb:show', req),
  hide: () => invoke('embeddedWeb:hide'),
  setRightInset: px => invoke('embeddedWeb:set-right-inset', px),
  setOverlayOccluded: occluded => invoke('embeddedWeb:set-overlay-occluded', occluded),
  captureAndOcclude: occluded => invoke('embeddedWeb:capture-and-occlude', occluded),
  pushShellContext: snapshot => invoke('embeddedWeb:push-shell-context', snapshot),
  reload: () => invoke('embeddedWeb:reload'),
  syncTheme: theme => invoke('embeddedWeb:sync-theme', theme),
  getStatus: () => invoke('embeddedWeb:get-status'),
  onStatus: cb => subscribe<EmbeddedWebStatus>('embeddedWeb:status', cb),
  onBridgeLaunchWorkout: cb => subscribe<EmbeddedLaunchWorkoutRequest>('embeddedWeb:bridge-launch-workout', cb),
  onBridgeThemeSync: cb => subscribe<EmbeddedWebTheme>('embeddedWeb:bridge-theme-sync', cb),
  onBridgeTabSelect: cb => subscribe<EmbeddedWebTab>('embeddedWeb:bridge-tab-select', cb),
  onBridgeDataChanged: cb => subscribe<EmbeddedWebDataChangeKind>('embeddedWeb:bridge-data-changed', cb),
  onBridgeOpenTopSheet: cb => subscribe<EmbeddedTopSheetTab>('embeddedWeb:bridge-open-top-sheet', cb),
  onBridgeOverlayState: cb => subscribe<EmbeddedOverlayStatePayload>('embeddedWeb:bridge-overlay-state', cb),
  onBridgeNavigateChannel: cb => subscribe<EmbeddedNavigateChannelPayload>('embeddedWeb:bridge-navigate-channel', cb),
  onBridgeLocalRideAction: cb => subscribe<EmbeddedLocalRideActionPayload>('embeddedWeb:bridge-local-ride-action', cb)
}

const localApi: DesktopLocalApi = {
  platform: process.platform,
  embeddedWeb: embeddedWebApi,
  setImmersiveChrome: immersive => invoke('window:set-immersive-chrome', immersive),
  setWindowTheme: theme => invoke('window:set-theme', theme),
  setMinimalWindowMode: mode => invoke('window:set-minimal-mode', mode),
  onExitMinimalMode: listener => subscribe<void>('window:exit-minimal-mode', () => listener()),
  clearOfflineHint: () => invoke('identity:clear-offline-hint'),
  updateAccountNickname: nickname => invoke('account:update-nickname', nickname),
  openExternalTarget: target => invoke('desktop:open-external-target', target),
  profileGet: () => invoke('profile:get'),
  profileRefresh: () => invoke('profile:refresh'),
  onProfileState: listener => subscribe('profile:state', listener),
  todayStatusGet: () => invoke<TodayStatusSnapshot>('todayStatus:get'),
  todayStatusRefresh: () => invoke<TodayStatusSnapshot>('todayStatus:refresh'),
  onTodayStatus: listener => subscribe<TodayStatusSnapshot>('todayStatus:state', listener),
  segmentsQuery: query => invoke('segments:query', query),
  segmentsGet: id => invoke('segments:get', id),
  preferencesGet: () => invoke('preferences:get'),
  preferencesUpdate: patch => invoke('preferences:update', patch),
  openPacksState: () => invoke('openPacks:state'),
  openPacksReload: () => invoke('openPacks:reload'),
  openPacksGetNotices: () => invoke('openPacks:notices'),
  openPacksReadSkinHeroAsset: key => invoke('openPacks:skin-hero-asset', key),
  openPackExternalUrl: url => invoke('openPacks:open-external-url', url),
  historyList: cursor => invoke('history:list', cursor),
  historyGet: activityId => invoke('history:get', activityId),
  historyDelete: activityId => invoke('history:delete', activityId),
  historyFitStatus: activityId => invoke('history:fit-status', activityId),
  historyExportFit: (activityId, suggestedName) => ipcRenderer.invoke('history:export-fit', activityId, suggestedName),
  historyUploadStatus: activityId => invoke('history:upload-status', activityId),
  historyUploadFit: (activityId, title, plannedWorkoutId, packSelection) =>
    ipcRenderer.invoke('history:upload-fit', activityId, title, plannedWorkoutId, packSelection),
  historyOpenCloudActivity: activityId => invoke('history:open-cloud-activity', activityId),
  intervalsPushStatus: cloudActivityId => invoke('intervals:push-status', cloudActivityId),
  intervalsPushActivity: cloudActivityId => invoke('intervals:push-activity', cloudActivityId),
  plannedWorkoutsGetCached: () => invoke('plannedWorkouts:getCached'),
  plannedWorkoutsSync: range => invoke('plannedWorkouts:sync', range),
  onHistoryUpdated: listener => subscribe('history:updated', listener),
  onHistoryPersistError: listener => subscribe('history:persist-error', listener),
  onHistoryUploadUpdated: listener => subscribe('history:upload-updated', listener),
  squadState: () => invoke('squad:state'),
  squadCreate: request => invoke('squad:create', request),
  squadInspect: roomCode => invoke('squad:inspect', roomCode),
  squadJoin: request => invoke('squad:join', request),
  squadLeave: () => invoke('squad:leave'),
  squadSetReady: request => invoke('squad:set-ready', request),
  squadSetAtmosphere: request => invoke('squad:set-atmosphere', request),
  squadUpsertPacer: request => invoke('squad:pacer-upsert', request),
  squadKick: request => invoke('squad:kick', request),
  squadStartRide: () => invoke('squad:start-ride'),
  squadHostSceneReady: () => invoke('squad:host-scene-ready'),
  onSquadState: listener => subscribe('squad:state', listener),
  onSquadTick: listener => subscribe('squad:tick', listener),
  onSquadRideStarted: listener => subscribe('squad:ride_started', listener),
  onSquadCountdown: listener => subscribe('squad:countdown', listener),
  onSquadKicked: listener => subscribe('squad:kicked', listener),
  updateGetState: () => invoke('update:get-state'),
  updateCheckNow: () => invoke('update:check-now'),
  updateDismissVersion: version => invoke('update:dismiss-version', version),
  updateOpenDownload: mode => invoke('update:open-download', mode),
  onUpdateState: listener => subscribe('update:state', listener),
  diagnosticsSubmitFeedback: request => invoke('diagnostics:submit-feedback', request),
  diagnosticsExportBundle: request => invoke('diagnostics:export-bundle', request ?? {}),
  diagnosticsRevealFile: request => invoke('diagnostics:reveal-file', request),
  diagnosticsRecordRenderSummary: summary => invoke('diagnostics:record-render-summary', summary)
}

contextBridge.exposeInMainWorld('cycleStopDesktop', {
  ...localApi,
  agentVoiceEdit: (id: string, text?: string) => ipcRenderer.invoke('agent:voice-edit', id, text),
  agentVoiceDrop: (id: string) => ipcRenderer.invoke('agent:voice-drop', id),
  agentVoiceOutputEnable: () => ipcRenderer.invoke('agent:voice-output-enable'),
  agentVoiceOutputDisable: () => ipcRenderer.invoke('agent:voice-output-disable'),
  agentVoiceStopPlayback: () => ipcRenderer.invoke('agent:voice-stop-playback'),
  agentVoiceState: () => ipcRenderer.invoke('agent:voice-state'),
  agentVoiceEnable: () => ipcRenderer.invoke('agent:voice-enable'),
  agentVoiceDisable: () => ipcRenderer.invoke('agent:voice-disable'),
  onAgentVoiceState: (listener: (value: { enabled: boolean; error?: string }) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, value: { enabled: boolean; error?: string }) => listener(value)
    ipcRenderer.on('agent:voice-state', handler)
    return () => ipcRenderer.removeListener('agent:voice-state', handler)
  },
  agentList: (cursor?: string) => ipcRenderer.invoke('agent:list', cursor),
  agentState: () => ipcRenderer.invoke('agent:state'),
  agentStart: () => ipcRenderer.invoke('agent:start'),
  agentStop: () => ipcRenderer.invoke('agent:stop'),
  agentSend: (text: string) => ipcRenderer.invoke('agent:send', text),
  identityState: () => ipcRenderer.invoke('identity:state'),
  identityLogin: () => ipcRenderer.invoke('identity:login'),
  identityRefresh: () => ipcRenderer.invoke('identity:refresh'),
  identityLogout: () => ipcRenderer.invoke('identity:logout'),
  onAgentState: (listener: (value: import('../main/desktopAgentService').AgentView) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, value: import('../main/desktopAgentService').AgentView) => listener(value)
    ipcRenderer.on('agent:state', handler)
    return () => ipcRenderer.removeListener('agent:state', handler)
  },
  onIdentityState: (listener: (value: IdentityState) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, value: IdentityState) => listener(value)
    ipcRenderer.on('identity:state', handler)
    return () => ipcRenderer.removeListener('identity:state', handler)
  },

  voicePttStart: () => invoke('voice:ptt-start'),
  voicePttSubmit: (submission: import('../shared/voiceCapture').VoicePttCaptureSubmission) => invoke('voice:ptt-submit', submission),
  voicePttCancel: () => invoke('voice:ptt-cancel'),
  voicePttStatus: () => invoke('voice:ptt-status'),

  assistantDiscover: (timeoutMs: number) => ipcRenderer.invoke('assistant:discover', timeoutMs),
  assistantConnect: (deviceId: string) => ipcRenderer.invoke('assistant:connect', deviceId),
  assistantDisconnect: () => ipcRenderer.invoke('assistant:disconnect'),
  assistantStatus: () => ipcRenderer.invoke('assistant:status'),
  openAssistant: () => ipcRenderer.invoke('assistant:open'),
  onAssistantStatus: (listener: (status: AssistantDeviceState) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, status: AssistantDeviceState) => listener(status)
    ipcRenderer.on('assistant:status', handler)
    return () => ipcRenderer.removeListener('assistant:status', handler)
  },
  onAssistantDiscovery: (listener: (devices: VoiceDevice[]) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, devices: VoiceDevice[]) => listener(devices)
    ipcRenderer.on('assistant:discovery', handler)
    return () => ipcRenderer.removeListener('assistant:discovery', handler)
  },
  runtimeStatus: () => invoke('runtime:status'),
  runtimeHealth: () => invoke('runtime:health'),
  cloudConfigState: () => invoke('cloudConfig:state'),
  rigsimAutoConnect: (includeHr = true) => invoke('rigsim:auto-connect', { includeHr: Boolean(includeHr) }),
  rigsimStatus: () => invoke('rigsim:status'),
  snapshot: () => invoke('runtime:snapshot'),
  catalogQuery: (query: unknown) => invoke('catalog:query', query),
  catalogGet: (id: string) => invoke('catalog:get', id),
  catalogStatus: () => invoke('catalog:status'),
  catalogSync: () => invoke('catalog:sync'),
  onCatalogStatus: (listener: (status: CatalogStatus) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, status: CatalogStatus) => listener(status)
    ipcRenderer.on('catalog:status', handler)
    return () => ipcRenderer.removeListener('catalog:status', handler)
  },
  onCatalogUpdated: (listener: (status: CatalogStatus) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, status: CatalogStatus) => listener(status)
    ipcRenderer.on('catalog:updated', handler)
    return () => ipcRenderer.removeListener('catalog:updated', handler)
  },
  createSegmentActivity: (intent: import('../shared/segmentContracts').CreateSegmentActivityIntent) => invoke('activity:create-segment', intent),
  enterSegment: () => invoke('activity:segment-enter'),
  setTrainerDifficulty: (percent: number) => invoke('activity:trainer-difficulty', percent),
  activityWorkout: (id: string) => invoke('activity:workout', id),
  deviceBindings: () => invoke('devices:get-bindings'),
  deviceManagementState: () => invoke('devices:get-management-state'),
  scanDevices: (options?: { kind?: 'trainer' | 'heart_rate'; timeoutSeconds?: number }) =>
    invoke('devices:scan', options),
  connectDevice: (request: unknown) => invoke('devices:connect', request),
  reconnectDevice: (request: unknown) => invoke('devices:reconnect', request),
  disconnectDevice: (request: unknown) => invoke('devices:disconnect', request),
  retryClearBinding: (request: unknown) => invoke('devices:retry-clear-binding', request),
  retrySaveBinding: (request: unknown) => invoke('devices:retry-save-binding', request),
  createActivity: (intent: unknown) => invoke('activity:create', intent),
  setIntensity: (percent: number, timing?: import('../shared/controlTiming').ControlTiming) => ipcRenderer.invoke('activity:intensity', percent, timing),
  setMode: (mode: 'erg' | 'free_ride' | 'sim', timing?: import('../shared/controlTiming').ControlTiming) => ipcRenderer.invoke('activity:mode', mode, timing),
  pause: () => invoke('activity:pause'),
  resume: () => invoke('activity:resume'),
  skip: () => invoke('activity:skip'),
  end: (requestId: string) => invoke('activity:end', requestId),
  activityResult: () => invoke('activity:result'),
  runtimeDiagnostics: (sessionId: string) => invoke('diagnostics:get-runtime', sessionId),
  endFallback: (request: unknown) => invoke('activity:end-fallback', request),
  desktopEnvelope: (request: unknown) => invoke('diagnostics:get-desktop-envelope', request),
  onRuntimeStatus: (listener: (status: unknown) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, status: unknown) => listener(status)
    ipcRenderer.on('runtime:status', handler)
    return () => ipcRenderer.removeListener('runtime:status', handler)
  },
  onSnapshot: (listener: (snapshot: unknown) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, snapshot: unknown) => listener(snapshot)
    ipcRenderer.on('runtime:snapshot', handler)
    return () => ipcRenderer.removeListener('runtime:snapshot', handler)
  },
  onTelemetryDelta: (listener: (delta: import('../shared/runtimeBridge').TelemetryDelta) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, delta: import('../shared/runtimeBridge').TelemetryDelta) => listener(delta)
    ipcRenderer.on('runtime:telemetry-delta', handler)
    return () => ipcRenderer.removeListener('runtime:telemetry-delta', handler)
  },
  onCommandSettled: (listener: (event: import('../shared/runtimeBridge').CommandSettledPush) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, settled: import('../shared/runtimeBridge').CommandSettledPush) => listener(settled)
    ipcRenderer.on('runtime:command-settled', handler)
    return () => ipcRenderer.removeListener('runtime:command-settled', handler)
  },
  onFatalCrash: (listener: (event: { reason: string; runtimeGenerationId: string; safe: false; message: string }) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, crash: { reason: string; runtimeGenerationId: string; safe: false; message: string }) => listener(crash)
    ipcRenderer.on('runtime:fatal-crash', handler)
    return () => ipcRenderer.removeListener('runtime:fatal-crash', handler)
  }
})

contextBridge.exposeInMainWorld('cyclekitApi', {
  embeddedWeb: embeddedWebApi
})
