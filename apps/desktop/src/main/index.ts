import { CommunitySession } from './communitySession'
import { communityOAuth } from './CommunityOAuthConfig'
import { appBuildNumber, platformOriginDefault, buildIdentity, communityLabel } from '../shared/buildIdentity'
import { TRAINING_WINDOW_TRAFFIC_LIGHT_POSITION, windowsTrainingChrome } from './windowChrome'
import { MinimalWindowController, NORMAL_WINDOW_MIN_SIZE, parseMinimalWindowMode, type WindowBounds } from './minimalWindow'
import {
  DEFAULT_TRAINING_WINDOW_SIZE,
  readWindowBoundsState,
  resolveInitialWindowBounds,
  WindowBoundsPersistenceController,
  writeWindowBoundsState,
  type DisplayWorkAreaLike
} from './windowBoundsStore'
import {
  loadSegmentCatalogWithOpenPacks,
  resolveSegmentDirectory,
  SegmentCatalogService
} from './segmentCatalogService'
import {
  OpenPacksHostService,
  resolveLocalPacksRoot,
  resolveOpenPacksDirectory
} from './openPacksHost'
import { resolveDesktopCloudConfig, type ResolvedDesktopCloudConfig } from './cloudConfig'
import { installNoCloudGuestHost, type NoCloudGuestHost } from './noCloudHost'
import {
  PackLoader,
  buildPackSelectionAnalyticsPayload,
  isSafeHttpsUrl,
  resolveAllPackSelections,
  type PackSelectionKey
} from '../shared/openPacks'
import { parseSegmentId, parseSegmentIntent, parseSegmentQuery } from './segmentIpc'
import { isTrainerDifficulty } from '../shared/segmentContracts'
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, net, screen, session, shell, systemPreferences, type IpcMainInvokeEvent } from 'electron'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join, resolve, isAbsolute } from 'node:path'
import { pathToFileURL } from 'node:url'

import { autoConnectBoundDevices, isActiveDeviceConnectionState } from './autoConnector'
import { CatalogService, resolveWorkoutDirectory } from './catalogService'
import { RemoteOfficialCatalogAdapter } from './officialCatalogSync'
import { createEndFallbackHandler } from './fallbackHandler'
import { ActivityArchive, activityStateOf, adaptUtilitySupervisorForHost, HostStatusProjector, startRuntimeHost } from './hostRuntime'
import {
  createDiagnosticsIpcHandlers,
  createEmbeddedBridgeIpcHandlers,
  createEmbeddedWebIpcHandlers,
  createHistoryIpcHandlers,
  createIntervalsPushIpcHandlers,
  createPlannedWorkoutsIpcHandlers,
  createUpdateIpcHandlers,
  createValidatedIpcHandlers,
  type DeviceManagementIssue
} from './ipcHandlers'
import { DiagnosticsBundleService } from './diagnosticsBundle'
import { formatFeedbackErrorMessage } from '../shared/feedbackDiagnostics'
import {
  parseEmbeddedWebTheme,
  parseSquadCreateRequest,
  parseSquadJoinRequest,
  parseSquadKickRequest,
  parseSquadPacerUpsertRequest,
  parseSquadRoomCode,
  parseSquadSetAtmosphereRequest,
  parseSquadSetReadyRequest,
  type DesktopEndRequest
} from './ipcValidation'
import { ActivityResultStore } from './activityResultStore'
import { exportLocalFit, inspectLocalFit } from './fitExportService'
import { FitUploadService } from './fitUploadService'
import { IntervalsPushService } from './intervalsPushService'
import { isPlannedInlineWorkoutId } from '../shared/plannedWorkoutInline'
import { PlannedWorkoutsSyncService } from './plannedWorkoutsSync'
import { TodayStatusService } from './todayStatusService'
import { SquadService, toSquadIpcError } from './squadService'
import {
  attachEmbeddedWebSession,
  clearEmbeddedWebSession,
  EMBEDDED_WEB_PARTITION,
  type EmbeddedWebSessionLike
} from './embeddedWebSession'
import {
  clearOAuthLoginSession,
  OAUTH_LOGIN_PARTITION,
  type OAuthLoginSessionLike
} from './oauthLoginWindow'
import { OAuthError } from './oauthAuthService'
import {
  EmbeddedWebViewManager,
  type EmbeddedWebHostWindowLike
} from './embeddedWebViewManager'
import { BEFORE_QUIT_BUDGET_MS } from '../shared/runtimeBridge'
import type { RuntimePublicStatus, RuntimeSnapshot } from '../shared/contracts'
import { createUtilityRuntimeAgentReadBridge, installDesktopAgent } from './desktopIntegration'
import { platformAddonFilename } from './runtimeWorker'
import { UtilityRuntimeClient, type UtilityRuntimeInitOptions } from './utilityRuntimeClient'
import { UtilityRuntimeSupervisor, type ShutdownFacts, type UtilityRuntimeStatus } from './utilityRuntimeSupervisor'
import { DesktopJsonlLogger, sanitizeUrlForLog } from './desktopLogger'
import { DeviceBindingStore } from './deviceBindingStore'
import { openExternalTarget } from './externalLinks'
import { PreferencesStore } from './preferencesStore'
import { UpdateCheckService } from './updateCheckService'
import { LocalVoicePttRuntime } from './localVoicePtt'
import {
  decodedBase64ByteLength,
  isValidPcmBase64Chunk,
  VOICE_CAPTURE_FORMAT,
  VOICE_CAPTURE_MAX_BASE64_BYTES,
  VOICE_CAPTURE_MAX_RAW_PCM_BYTES,
  type VoicePttCaptureSubmission
} from '../shared/voiceCapture'
import { isSiteAssistantPage, parseSiteAssistantUrl, sameSiteOrigin, SiteVoice } from './siteVoice'
import { SiteSpeech } from './siteSpeech'
import { CloudVoice } from './cloudVoice'
import { VOICE_LIMITS, type VoiceConnectRequest, type VoiceRunRequest, type VoiceSubmitRequest } from '../shared/agentVoice'
import { assistantChannels, type VoiceEnableResult } from '../shared/assistant'

import { applyDesktopProfile } from './desktopProfile'

applyDesktopProfile(app, buildIdentity, process.windowsStore === true)

// Explicit isolated profile for local packaging acceptance; never change the normal profile.
if (process.env.CYCLESTOP_USER_DATA_DIR) {
  if (!isAbsolute(process.env.CYCLESTOP_USER_DATA_DIR)) throw new Error('USER_DATA_PATH_MUST_BE_ABSOLUTE')
  app.setPath('userData', process.env.CYCLESTOP_USER_DATA_DIR)
}

const smokeUserData = process.env.CYCLESTOP_E2E_USER_DATA
if (smokeUserData) {
  if (app.isPackaged || process.env.CYCLESTOP_E2E_SMOKE !== '1' || process.env.CYCLESTOP_ADAPTER !== 'fake') {
    throw new Error('CYCLESTOP_E2E_USER_DATA is restricted to the Fake Electron smoke')
  }
  app.setPath('userData', resolve(smokeUserData))
}

const bootAllowLoopback = !app.isPackaged && (
  process.env.NODE_ENV === 'test' ||
  process.env.NODE_ENV === 'development' ||
  Boolean(process.env.ELECTRON_RENDERER_URL) ||
  process.env.CYCLESTOP_E2E_SMOKE === '1'
)
const desktopCloudConfig: ResolvedDesktopCloudConfig = resolveDesktopCloudConfig({
  packMode: buildIdentity ? 'official' : 'demo',
  isPackaged: app.isPackaged,
  allowLoopback: bootAllowLoopback,
  // A community process always starts as a guest, even with stale environment settings.
  ...(!buildIdentity ? { buildCloudMode: 'offline', buildCustomCloudJson: '' } : {})
})
const activeRuntimeAdapter = desktopCloudConfig.adapter
const isCsAgentDemo = process.env.CYCLESTOP_DEMO === 'cs-agent'
const repoRoot = resolve(app.getAppPath(), '../..')
const resourceRoot = app.isPackaged ? process.resourcesPath : repoRoot
const stateRoot = app.getPath('userData')
const desktopLogDir = join(stateRoot, 'logs')
const desktopLogger = new DesktopJsonlLogger({
  logPath: join(desktopLogDir, 'desktop.jsonl'),
  mirrorToStderr: !app.isPackaged
})
let runtimeGenerationId: string = randomUUID()
const assistantUrl = parseSiteAssistantUrl(process.env.CYCLESTOP_ASSISTANT_URL)
const trainingPath = join(__dirname, '../renderer/index.html')
const trainingUrl = process.env.ELECTRON_RENDERER_URL
  ? new URL(process.env.ELECTRON_RENDERER_URL)
  : pathToFileURL(trainingPath)
let trainingWindow: BrowserWindow | null = null
let trainingWindowController: MinimalWindowController | null = null
let trainingWindowBoundsPersistence: WindowBoundsPersistenceController | null = null
let assistantWindow: BrowserWindow | null = null
let assistantOpening: Promise<void> | null = null
let assistantPageGeneration = 0
const siteSpeech = new SiteSpeech()
const cloudVoice = new CloudVoice({
  url: process.env.CYCLESTOP_VOICE_URL ?? platformOriginDefault.replace(/^https:/, 'wss:') + '/agent/voice/ws',
  send(event) {
    if (event.type === 'disabled') siteVoice.disable(event.subscriptionId)
    const contents = assistantWindow?.webContents
    if (assistantUrl && contents && !contents.isDestroyed() && isSiteAssistantPage(assistantUrl, contents.getURL())) {
      contents.send(assistantChannels.cloudVoiceEvent, event)
    }
  },
  acknowledge(capture, result) { voicePttRuntime.acknowledgeCapture(capture, result) }
})
const siteVoice = new SiteVoice((event) => {
  const contents = assistantWindow?.webContents
  if (assistantUrl && contents && !contents.isDestroyed() && isSiteAssistantPage(assistantUrl, contents.getURL())) {
    contents.send(assistantChannels.voiceEvent, event)
    if (event.type === 'disabled') contents.send(assistantChannels.cloudVoiceEvent, {
      type: 'input.disabled', subscriptionId: event.subscriptionId, code: 'VOICE_DEVICE_DISCONNECTED'
    })
  }
}, (runtimeId, subscriptionId) => {
  voicePttRuntime.revokeVoice(runtimeId)
  cloudVoice.cancelCapture(subscriptionId)
}, (event, subscriptionId) => cloudVoice.handleCapture(event, subscriptionId))
const voicePttRuntime = new LocalVoicePttRuntime({
  isAgentReady: () => {
    const state = desktopAgent?.service.snapshot().state
    return state === 'ready' || state === 'running'
  },
  onStatus(status) {
    siteVoice.handleStatus(status)
    desktopAgent?.voice?.handleStatus(status)
    sendToTraining(assistantChannels.status, status)
  },
  onCapture(event) { siteVoice.handleCapture(event); desktopAgent?.voice?.handleCapture(event) }
})
function resolveRuntimeAddonPath(): string {
  const filename = platformAddonFilename()
  if (app.isPackaged) {
    return join(process.resourcesPath, 'native', filename)
  }
  const override = process.env.CYCLESTOP_NATIVE_ADDON_PATH?.trim()
  if (override) return override
  return join(repoRoot, 'dist', 'native', filename)
}

function resolveRuntimeConfigPath(): string {
  const publicConfig = join(resourceRoot, 'config/cyclekit-runtime.json')
  if (existsSync(publicConfig)) return publicConfig
  return join(resourceRoot, 'config/cyclekit-runtime.json')
}

function buildRuntimeInitOptions(): UtilityRuntimeInitOptions {
  const configPath = resolveRuntimeConfigPath()
  const candidateFixtureDir = join(resourceRoot, 'fixtures/workouts')
  const fixtureDir = existsSync(candidateFixtureDir) ? candidateFixtureDir : undefined
  if (app.isPackaged) {
    return {
      configPath,
      ...(fixtureDir ? { fixtureDir } : {}),
      logPath: join(stateRoot, 'logs/runtime.jsonl'),
      trainingStatePath: join(app.getPath('userData'), 'training-state.json'),
      userDataDir: stateRoot,
      adapter: activeRuntimeAdapter,
      utcOffsetSeconds: -new Date().getTimezoneOffset() * 60
    }
  }
  return {
    configPath,
    ...(fixtureDir ? { fixtureDir } : {}),
    logPath: join(stateRoot, 'logs/runtime.jsonl'),
    trainingStatePath: join(app.getPath('userData'), 'training-state.json'),
    userDataDir: stateRoot,
    adapter: activeRuntimeAdapter,
    ...(activeRuntimeAdapter === 'fake' && process.env.CYCLESTOP_FAKE_FAILURES
      ? { fakeFailures: process.env.CYCLESTOP_FAKE_FAILURES }
      : {}),
    ...(activeRuntimeAdapter === 'fake' && process.env.CYCLESTOP_FAKE_DELAYS
      ? { fakeDelays: process.env.CYCLESTOP_FAKE_DELAYS }
      : {}),
    utcOffsetSeconds: -new Date().getTimezoneOffset() * 60
  }
}

const supervisor = new UtilityRuntimeSupervisor({
  workerPath: join(__dirname, 'runtimeWorker.js'),
  addonPath: resolveRuntimeAddonPath(),
  isPackaged: app.isPackaged,
  cwd: app.isPackaged ? stateRoot : repoRoot,
  sourceEnv: process.env,
  logger: desktopLogger.supervisorLogger(),
  isActiveRideOrFallback: () => activityArchive.isActive(activityStateOf(runtimeClient?.currentSnapshot() ?? null))
})
runtimeGenerationId = supervisor.getGenerationId?.() ?? runtimeGenerationId
type DesktopEnvelope = {
  event_id: string
  runtimeGenerationId: string
  sessionId: string | null
  events: Array<{ event_id: string; code: string; message: string; occurred_at: number }>
  runtimeStatus: RuntimePublicStatus
}

let hostStatus: RuntimePublicStatus = { state: 'stopped' }
let desktopEnvelope: DesktopEnvelope = {
  event_id: randomUUID(),
  runtimeGenerationId,
  sessionId: null,
  events: [],
  runtimeStatus: hostStatus
}
let runtimeClient: UtilityRuntimeClient | null = null
let catalog: CatalogService | null = null
let segmentCatalog: SegmentCatalogService
let openPacksHost: OpenPacksHostService | null = null
let startingRideCount = 0

function isActivityStartingOrActive(): boolean {
  return startingRideCount > 0 || activityArchive.isActive(activityStateOf(runtimeClient?.currentSnapshot() ?? null))
}
let officialCatalog: RemoteOfficialCatalogAdapter
let bindingStore: DeviceBindingStore | null = null
let quitting = false
let quitReady = false
const fallbackResults = new Map<string, Promise<unknown>>()
const autoConnectAttempts = new Set<string>()
const manualDisconnectAutoConnectSuppressed = new Set<'trainer' | 'heart_rate'>()
const deviceManagementIssues: Record<'trainer' | 'heart_rate', DeviceManagementIssue> = {
  trainer: null,
  heart_rate: null
}

let desktopAgent: ReturnType<typeof installDesktopAgent> | null = null
let detachEmbeddedWebSession: (() => void) | null = null
let embeddedWebSession: EmbeddedWebSessionLike | null = null
let embeddedWebViewManager: EmbeddedWebViewManager | null = null

const EMBED_BRIDGE_IPC_CHANNELS = {
  launchWorkout: 'embed:launch-workout',
  openActivityReview: 'embed:open-activity-review',
  syncTheme: 'embed:sync-theme',
  notifyDataChanged: 'embed:notify-data-changed',
  openTopSheet: 'embed:open-top-sheet',
  notifyOverlayState: 'embed:notify-overlay-state',
  navigateChannel: 'embed:navigate-channel',
  localRideAction: 'embed:local-ride-action',
  openExternal: 'embed:open-external',
  requestReauth: 'embed:request-reauth',
  requestLogout: 'embed:request-logout'
} as const

function requireEmbeddedWebManager(): EmbeddedWebViewManager {
  if (!embeddedWebViewManager) throw new Error('EMBEDDED_WEBVIEW_UNAVAILABLE')
  return embeddedWebViewManager
}

async function clearOAuthAuthSessionOnly(): Promise<void> {
  if (typeof session?.fromPartition === 'function') {
    const authSession = session.fromPartition(OAUTH_LOGIN_PARTITION) as unknown as OAuthLoginSessionLike
    await clearOAuthLoginSession(authSession).catch(() => {})
  }
}

async function clearEmbeddedWebOnLogout(): Promise<void> {
  const activeTabToReload = embeddedWebViewManager?.resetSession() ?? null
  if (embeddedWebSession) {
    await clearEmbeddedWebSession(embeddedWebSession).catch(() => {})
  }
  await clearOAuthAuthSessionOnly()
  if (activeTabToReload && embeddedWebViewManager) {
    await embeddedWebViewManager.show({ tab: activeTabToReload }).catch(() => {})
  }
}

const community = buildIdentity ? null : new CommunitySession({
  userData: stateRoot,
  isActivityActive: () => quitting || isActivityStartingOrActive(),
  publish: sendToTraining,
  openExternal: url => shell.openExternal(url),
  consent: async () => {
    const { response } = await dialog.showMessageBox({
      type: 'question', title: '登录 CycleStop', message: communityLabel!,
      detail: '通过系统浏览器登录，读取个人资料和训练计划。授权仅在本次运行有效。上传 FIT 需单独选择，之后仍须手动上传。',
      buttons: ['只读登录', '登录并允许上传 FIT', '取消'], defaultId: 0, cancelId: 2
    })
    return response === 0 ? 'read' : response === 1 ? 'upload' : null
  }
})
let noCloudGuestHost: NoCloudGuestHost | null = null
const currentOwner = () => desktopAgent?.currentOwner() ?? noCloudGuestHost?.currentOwner() ?? 'guest'
const preferencesStore = new PreferencesStore(stateRoot)
const updateCheckAllowLoopback = !app.isPackaged && (
  process.env.NODE_ENV === 'test' ||
  process.env.NODE_ENV === 'development' ||
  Boolean(process.env.ELECTRON_RENDERER_URL) ||
  process.env.CYCLESTOP_E2E_SMOKE === '1'
)
const updateCheckService = new UpdateCheckService({
  currentVersion: typeof app.getVersion === 'function' ? app.getVersion() : '0.9.0',
  platformTarget: `${process.platform}-${process.arch}`,
  distOrigin: process.env.CYCLESTOP_DESKTOP_DIST_ORIGIN,
  channel: process.env.CYCLESTOP_DESKTOP_RELEASE_CHANNEL,
  allowLoopback: updateCheckAllowLoopback,
  readDismissedVersion: async () => (await preferencesStore.get(currentOwner())).dismissedUpdateVersion ?? null,
  writeDismissedVersion: async (version) => {
    await preferencesStore.update(currentOwner(), { dismissedUpdateVersion: version })
  },
  openDownloadPage: () => {
    const platformOrigin = desktopAgent?.platformOrigin ?? process.env.CYCLESTOP_PLATFORM_ORIGIN ?? platformOriginDefault
    const allowLoopback = desktopAgent?.allowLoopback ?? updateCheckAllowLoopback
    return openExternalTarget('main_download', platformOrigin, allowLoopback, url => shell.openExternal(url))
  },
  openExternalUrl: url => shell.openExternal(url),
  publish: state => sendToTraining('update:state', state),
  logger: {
    info: (event, fields) => desktopLogger.info(event, fields),
    warn: (event, fields) => desktopLogger.warn(event, fields)
  }
})
const historyStore = new ActivityResultStore(stateRoot)
let currentWindowTheme: 'light' | 'dark' = nativeTheme.shouldUseDarkColors ? 'dark' : 'light'
let currentWindowBgHex: string = nativeTheme.shouldUseDarkColors ? '#0F1218' : '#F6F5F0'
const electronNetFetch: typeof fetch = (input, init) =>
  typeof net?.fetch === 'function'
    ? net.fetch(input as Parameters<typeof net.fetch>[0], init as Parameters<typeof net.fetch>[1])
    : fetch(input, init)
const fitUpload = new FitUploadService({
  community: Boolean(community),
  canUpload: () => !community || community.canUpload,
  fetch: community?.request ?? electronNetFetch,
  root: stateRoot,
  currentOwner,
  resolvePackSelection: async () => {
    const snap = openPacksHost?.getSnapshot()
    if (!snap) return null
    const prefs = await preferencesStore.get(currentOwner()).catch(() => null)
    const loaded = PackLoader.load({
      mode: snap.mode,
      entries: snap.packs,
      trustedOfficialDigests: new Set(snap.trustedOfficialDigests),
      preDiagnostics: snap.diagnostics
    })
    const resolved = resolveAllPackSelections(loaded, prefs?.openPackSelections, currentWindowTheme)
    return buildPackSelectionAnalyticsPayload({
      skinId: resolved.skin?.manifest.id ?? null,
      skinSource: resolved.skin?.source ?? null,
      hudId: resolved.hud?.manifest.id ?? null,
      hudSource: resolved.hud?.source ?? null
    })
  },
  openExternal: url => shell.openExternal(url),
  publish: value => {
    sendToTraining('history:upload-updated', value)
    if (value.status === 'uploaded') {
      void todayStatusService.refresh().catch(() => {})
    }
  },
  logger: {
    info: (event, data) => desktopLogger.info(event, data),
    warn: (event, data) => desktopLogger.warn(event, data)
  }
})
const intervalsPush = new IntervalsPushService()
const plannedWorkoutsSync = new PlannedWorkoutsSyncService({
  fetch: community?.request,
  userData: stateRoot,
  onDiagnostic: (event) => {
    desktopLogger.log(event.level, 'planned_workouts.sync_failed', {
      code: event.code,
      ...(event.status !== undefined ? { status: event.status } : {}),
      origin: event.origin,
      path: event.path,
      ...(event.message ? { message: event.message } : {})
    })
  }
})
const todayStatusService = new TodayStatusService({
  userData: stateRoot,
  plannedWorkoutsSync,
  publish: snapshot => sendToTraining('todayStatus:state', snapshot)
})
let lastFocusTodayStatusRefreshAt = 0
let cachedRiderWeightKg = 70
let lastObservedActivityState: string | null = null
const squadService = new SquadService({
  readLatestSnapshot: () => runtimeClient?.currentSnapshot() ?? null,
  getRiderWeightKg: () => cachedRiderWeightKg,
  resolveRoute: (routeId) => segmentCatalog?.get(routeId) ?? null,
  findPairedSegment: (segment) => segmentCatalog?.findPairedReverseSegment(segment) ?? null,
  publish: sendToTraining,
  logger: {
    info: (event, data) => desktopLogger.info(event, data),
    warn: (event, data) => desktopLogger.warn(event, data)
  }
})
const activityArchive = new ActivityArchive({ store: historyStore, currentOwner,
  currentAccountScopeEpoch: () => desktopAgent?.currentAccountScopeEpoch() ?? community?.epoch ?? 0,
  currentRiderWeightKg: async () => {
    const weight = (await (desktopAgent ?? noCloudGuestHost)?.getEffectiveRiderWeightKg()) ?? 70
    if (typeof weight === 'number' && Number.isFinite(weight) && weight >= 30 && weight <= 200) {
      cachedRiderWeightKg = weight
    }
    return weight
  },
  publish: sendToTraining })

function setHostStatus(status: RuntimePublicStatus): void {
  hostStatus = status
  desktopEnvelope = { ...desktopEnvelope, runtimeStatus: status }
  sendToTraining('runtime:status', status)
}

const statusProjector = new HostStatusProjector(setHostStatus)

function getBindingStore(): DeviceBindingStore {
  bindingStore ??= new DeviceBindingStore(join(app.getPath('userData'), 'device-bindings.json'))
  return bindingStore
}

function requireClient(): UtilityRuntimeClient {
  if (!runtimeClient || hostStatus.state !== 'ready') throw new Error('Runtime is not ready')
  return runtimeClient
}

function requireCatalog(): CatalogService {
  if (!catalog) throw new Error('Workout Catalog is not ready')
  return catalog
}

type SnapshotDevices = {
  scan?: { generation: number; status: string; devices: Array<{ id: string; kind: string }> }
  trainer_connection?: string
  hr_connection?: string
  trainer?: { connection?: string } | null
  heart_rate?: { connection?: string } | null
}

function readDeviceConnectionState(
  devices: SnapshotDevices | undefined,
  kind: 'trainer' | 'heart_rate'
): string | undefined {
  if (!devices) return undefined
  return kind === 'trainer'
    ? devices.trainer?.connection ?? devices.trainer_connection
    : devices.heart_rate?.connection ?? devices.hr_connection
}

async function runAutoConnect(snapshot: RuntimeSnapshot): Promise<void> {
  const devices = snapshot['devices'] as SnapshotDevices | undefined
  const client = runtimeClient
  if (!devices?.scan || !client || quitting) return
  const bindings = await getBindingStore().read()
  if (runtimeClient !== client || hostStatus.state !== 'ready' || quitting) return
  for (const kind of manualDisconnectAutoConnectSuppressed) bindings[kind] = null
  const latestDevices = client.currentSnapshot?.()?.['devices'] as SnapshotDevices | undefined
  const connectionFor = (kind: 'trainer' | 'heart_rate'): string | undefined => {
    const latest = readDeviceConnectionState(latestDevices, kind)
    if (isActiveDeviceConnectionState(latest)) return latest
    return readDeviceConnectionState(devices, kind)
  }
  await autoConnectBoundDevices(
    devices.scan,
    bindings,
    autoConnectAttempts,
    (kind, id, generation) => client.connectDevice(kind, id, generation, true),
    {
      trainer: connectionFor('trainer'),
      heart_rate: connectionFor('heart_rate')
    }
  )
}

function retireTrainingClient(): void {
  runtimeClient?.retire()
  runtimeClient = null
  autoConnectAttempts.clear()
  manualDisconnectAutoConnectSuppressed.clear()
}

function registerIpc(): void {
  const handle = (channel: string, handler: Parameters<typeof ipcMain.handle>[1]) => {
    ipcMain.handle(channel, (event, ...args) => {
      requireTrainingPage(event)
      return handler(event, ...args)
    })
  }
  handle('window:set-immersive-chrome', (_event, immersive: unknown) => {
    if (typeof immersive !== 'boolean') throw new TypeError('窗口沉浸状态必须为布尔值')
    trainingWindowController?.setImmersiveChrome(immersive)
  })
  handle('window:set-theme', (_event, value: unknown) => {
    const isObj = Boolean(value) && typeof value === 'object' && !Array.isArray(value)
    const rawTheme = isObj ? (value as Record<string, unknown>).theme : value
    const theme = parseEmbeddedWebTheme(rawTheme)
    currentWindowTheme = theme
    const rawSource = isObj ? (value as Record<string, unknown>).themeSource : undefined
    const themeSource =
      rawSource === 'system' || rawSource === 'light' || rawSource === 'dark'
        ? rawSource
        : theme
    if (!isCsAgentDemo) {
      nativeTheme.themeSource = themeSource
    }
    const rawBg = isObj ? (value as Record<string, unknown>).backgroundColor : undefined
    const bgHex =
      typeof rawBg === 'string' && /^#[0-9a-fA-F]{6}$/.test(rawBg)
        ? rawBg
        : theme === 'dark'
          ? '#0F1218'
          : '#F6F5F0'
    currentWindowBgHex = bgHex
    if (trainingWindow && !trainingWindow.isDestroyed() && typeof trainingWindow.setBackgroundColor === 'function') {
      trainingWindow.setBackgroundColor(bgHex)
    }
    embeddedWebViewManager?.setThemeState(theme, bgHex)
    trainingWindowController?.setTheme(theme)
  })
  handle('window:set-minimal-mode', (_event, value: unknown) => {
    const mode = parseMinimalWindowMode(value)
    trainingWindowController?.applyMode(mode)
  })

  const handlers = createValidatedIpcHandlers({
    catalogQuery: (query) => requireCatalog().query(query),
    catalogGet: (id) => requireCatalog().get(id),
    connectDevice: (kind, deviceId, generation) =>
      requireClient().connectDevice(kind, deviceId, generation),
    reconnectDevice: (kind, deviceId) =>
      requireClient().reconnectDevice(kind, deviceId),
    saveBinding: (binding) => getBindingStore().save(binding),
    readBindings: () => getBindingStore().read(),
    disconnectDevice: (kind) => requireClient().disconnectDevice(kind),
    clearBinding: (kind) => getBindingStore().clear(kind),
    currentDevice: (kind) => {
      const snapshot = requireClient().currentSnapshot()
      const devices = snapshot?.devices as {
        trainer?: { id: string | null; label: string | null; connection: string }
        heart_rate?: { id: string | null; label: string | null; connection: string }
      } | undefined
      return kind === 'trainer'
        ? devices?.trainer ?? null
        : devices?.heart_rate ?? null
    },
    isBindingClearPending: (kind) => manualDisconnectAutoConnectSuppressed.has(kind),
    deviceChangesBlocked: () => {
      const activity = requireClient().currentSnapshot()?.activity as { state?: string } | null | undefined
      return Boolean(activity && ['running', 'paused', 'error', 'ending'].includes(String(activity.state)))
    },
    getDeviceIssue: (kind) => deviceManagementIssues[kind],
    setDeviceIssue: (kind, issue) => {
      deviceManagementIssues[kind] = issue
    },
    suppressAutoConnect: (kind) => manualDisconnectAutoConnectSuppressed.add(kind),
    allowAutoConnect: (kind) => manualDisconnectAutoConnectSuppressed.delete(kind),
    createActivity: (intent) => {
      const { id, revision, contentHash } = intent.workout
      let workout = requireCatalog().get(id)
      if (!workout && isPlannedInlineWorkoutId(id)) {
        const userId = desktopAgent?.currentUserId?.() ?? community?.userId ?? null
        if (userId) {
          workout = plannedWorkoutsSync.getExecutableInlineWorkout(
            userId,
            id,
            intent.setup.baselineFtpWatts
          )
        }
      }
      if (!workout || workout.revision !== revision || (contentHash && workout.contentHash !== contentHash)) {
        return { code: 'catalog_revision_conflict' as const }
      }
      return activityArchive.create(intent, workout, requireClient())
    },
    intensity: (percent, timing) => requireClient().intensity(percent, timing),
    mode: (mode, timing) => requireClient().mode(mode, timing),
    end: (requestId) => requireClient().end(requestId),
    diagnostics: (sessionId) => requireClient().diagnostics(sessionId),
    desktopEnvelope: (sessionId) => ({ ...desktopEnvelope, sessionId }),
    currentGenerationId: () => runtimeGenerationId
  })
  handle('runtime:status', () => hostStatus)
  handle('runtime:health', () => ({ ...requireClient().publicHealth(), adapter: activeRuntimeAdapter }))
  handle('cloudConfig:state', () => community?.active ? {
    ...desktopCloudConfig.state, cloudMode: 'community',
    capabilities: { ...desktopCloudConfig.state.capabilities, oauthLogin: true,
      fitUpload: community.canUpload, plannedWorkoutsSync: true }
  } : desktopCloudConfig.state)
  handle('rigsim:auto-connect', (_event, value?: unknown) => {
    if (activeRuntimeAdapter !== 'rigsim') {
      throw new Error('RIGSIM_NOT_ACTIVE')
    }
    const includeHr =
      value && typeof value === 'object' && 'includeHr' in value
        ? Boolean((value as { includeHr?: unknown }).includeHr)
        : true
    return requireClient().rigsimAutoConnect(includeHr)
  })
  handle('rigsim:status', () => {
    if (activeRuntimeAdapter !== 'rigsim') {
      throw new Error('RIGSIM_NOT_ACTIVE')
    }
    return requireClient().rigsimStatus()
  })
  handle('runtime:snapshot', () => requireClient().currentSnapshot())
  handle('catalog:query', (_event, value: unknown) => handlers.catalogQuery(value))
  handle('catalog:get', (_event, value: unknown) => handlers.catalogGet(value))
  handle('catalog:status', () => officialCatalog.status())
  handle('catalog:sync', () =>
    desktopCloudConfig.cloudMode === 'official' || community?.active
      ? officialCatalog.refresh()
      : Promise.resolve(officialCatalog.status())
  )
  handle('activity:workout', (_event, id: unknown) => typeof id === 'string' ? activityArchive.pinnedWorkout(id) : null)
  handle('devices:get-bindings', () => getBindingStore().read())
  handle('devices:scan', (_event, rawOptions?: unknown) => {
    if (rawOptions && typeof rawOptions === 'object' && !Array.isArray(rawOptions)) {
      const rec = rawOptions as Record<string, unknown>
      const kind = rec.kind === 'heart_rate' || rec.kind === 'trainer' ? rec.kind : undefined
      const timeoutSeconds = typeof rec.timeoutSeconds === 'number' && Number.isFinite(rec.timeoutSeconds)
        ? rec.timeoutSeconds
        : undefined
      return requireClient().scan({ kind, timeoutSeconds })
    }
    return requireClient().scan()
  })
  handle('devices:connect', (_event, value: unknown) => handlers.connectDevice(value))
  handle('devices:reconnect', (_event, value: unknown) => handlers.reconnectDevice(value))
  handle('devices:disconnect', (_event, value: unknown) => handlers.disconnectDevice(value))
  handle('devices:retry-clear-binding', (_event, value: unknown) => handlers.retryClearBinding(value))
  handle('devices:retry-save-binding', (_event, value: unknown) => handlers.retrySaveBinding(value))
  handle('devices:get-management-state', () => handlers.deviceManagementState())
  handle('segments:query', (_event, value: unknown) => segmentCatalog.query(parseSegmentQuery(value)))
  handle('segments:get', (_event, value: unknown) => segmentCatalog.get(parseSegmentId(value)))
  handle('openPacks:state', () => openPacksHost?.getSnapshot() ?? {
    mode: buildIdentity ? 'official' : 'demo',
    schemaVersion: '0.1.0',
    packs: [],
    diagnostics: [],
    thirdPartyNoticesText: '',
    thirdPartyNoticesSource: null,
    trustedOfficialDigests: []
  })
  handle('openPacks:reload', async () => {
    if (!openPacksHost) {
      throw new Error('OPEN_PACKS_HOST_UNAVAILABLE')
    }
    if (isActivityStartingOrActive()) {
      throw new Error('OPEN_PACKS_FROZEN_DURING_ACTIVITY')
    }
    const packMode = buildIdentity ? 'official' : 'demo'
    const officialDirectory = resolveSegmentDirectory({
      isPackaged: app.isPackaged,
      appPath: app.getAppPath(),
      resourcesPath: process.resourcesPath
    })
    return openPacksHost.reload({
      canCommit: () => !isActivityStartingOrActive(),
      onCommit: async ({ segments }) => {
        const nextCatalog = await loadSegmentCatalogWithOpenPacks({
          officialDirectory,
          openPackSegments: segments,
          packMode,
          openPackAuthoritative: true,
          loadOfficial: dir => SegmentCatalogService.load(dir)
        })
        if (isActivityStartingOrActive()) {
          throw new Error('OPEN_PACKS_FROZEN_DURING_ACTIVITY')
        }
        segmentCatalog = nextCatalog
      }
    })
  })
  handle('openPacks:notices', () => openPacksHost?.getNotices() ?? { text: '', sourcePath: null })
  handle('openPacks:skin-hero-asset', async (_event, rawKey: unknown) => {
    if (!openPacksHost || !rawKey || typeof rawKey !== 'object' || Array.isArray(rawKey)) {
      return null
    }
    const rec = rawKey as Record<string, unknown>
    if (
      (rec.source !== 'demo' && rec.source !== 'official' && rec.source !== 'local') ||
      rec.type !== 'skin' ||
      typeof rec.id !== 'string' ||
      typeof rec.version !== 'string' ||
      typeof rec.digest !== 'string'
    ) {
      return null
    }
    const key: PackSelectionKey = {
      source: rec.source,
      type: 'skin',
      id: rec.id,
      version: rec.version,
      digest: rec.digest
    }
    return openPacksHost.readVerifiedSkinHeroAsset(key)
  })
  handle('openPacks:open-external-url', async (_event, rawUrl: unknown) => {
    if (!isSafeHttpsUrl(rawUrl)) {
      throw new Error('INVALID_EXTERNAL_URL')
    }
    await shell.openExternal(rawUrl)
  })
  handle('activity:create-segment', (_event, value: unknown) => {
    const intent = parseSegmentIntent(value)
    const segment = segmentCatalog.get(intent.segmentId)
    if (!segment || segment.contentHash !== intent.contentHash) throw new Error('SEGMENT_CATALOG_CHANGED')
    if (openPacksHost) {
      const launchCheck = openPacksHost.validateSegmentLaunch({
        segmentId: segment.id,
        contentHash: segment.contentHash,
        isOfficialWorldBound: Boolean(segment.worldBinding)
      })
      if (!launchCheck.ok) {
        throw new Error(`${launchCheck.code}:${launchCheck.message}`)
      }
    }
    const client = requireClient()
    const devices = client.currentSnapshot()?.devices as { trainer_connection?: string; capabilities?: { supports_simulation?: boolean } } | undefined
    if (devices?.trainer_connection !== 'connected') throw new Error('TRAINER_NOT_CONNECTED')
    if (intent.mode === 'sim' && devices.capabilities?.supports_simulation !== true) throw new Error('TRAINER_SIM_UNSUPPORTED')
    startingRideCount++
    try {
      return Promise.resolve(
        activityArchive.createSegment(intent, segment, client, segmentCatalog.findPairedReverseSegment(segment) ?? undefined)
      ).finally(() => {
        startingRideCount = Math.max(0, startingRideCount - 1)
      })
    } catch (error) {
      startingRideCount = Math.max(0, startingRideCount - 1)
      throw error
    }
  })
  handle('activity:segment-enter', () => requireClient().enterSegment())
  handle('activity:trainer-difficulty', (_event, percent: unknown) => {
    if (!isTrainerDifficulty(percent)) throw new Error('INVALID_TRAINER_DIFFICULTY')
    return requireClient().trainerDifficulty(percent)
  })
  handle('activity:create', (_event, value: unknown) => {
    startingRideCount++
    try {
      return Promise.resolve(handlers.createActivity(value)).finally(() => {
        startingRideCount = Math.max(0, startingRideCount - 1)
      })
    } catch (error) {
      startingRideCount = Math.max(0, startingRideCount - 1)
      throw error
    }
  })
  handle('activity:intensity', (_event, value: unknown, timing?: unknown) => handlers.intensity(value, timing))
  handle('activity:mode', (_event, value: unknown, timing?: unknown) => handlers.mode(value, timing))
  handle('activity:pause', () => requireClient().pause())
  handle('activity:resume', () => requireClient().resume())
  handle('activity:skip', () => requireClient().skip())
  handle('activity:end', (_event, value: unknown) => {
    squadService.leaveBestEffort()
    return handlers.end(value)
  })
  const handleSquad = <T>(
    channel: string,
    handler: (event: IpcMainInvokeEvent, ...args: unknown[]) => T | Promise<T>
  ) => {
    handle(channel, async (event, ...args) => {
      try {
        return await handler(event, ...args)
      } catch (error) {
        throw toSquadIpcError(error)
      }
    })
  }
  handle('squad:state', () => squadService.getState())
  const guardSquadCloud = () => {
    if (!desktopCloudConfig.state.capabilities.squad) {
      throw new Error('CLOUD_OFFLINE_MODE')
    }
  }
  handleSquad('squad:create', (_event, value: unknown) => {
    guardSquadCloud()
    return squadService.createRoom(parseSquadCreateRequest(value))
  })
  handleSquad('squad:inspect', (_event, value: unknown) => {
    guardSquadCloud()
    return squadService.inspectRoom(parseSquadRoomCode(value))
  })
  handleSquad('squad:join', (_event, value: unknown) => {
    guardSquadCloud()
    return squadService.joinRoom(parseSquadJoinRequest(value))
  })
  handleSquad('squad:leave', () => squadService.leaveRoom())
  handleSquad('squad:set-ready', (_event, value: unknown) => {
    guardSquadCloud()
    return squadService.setReady(parseSquadSetReadyRequest(value))
  })
  handleSquad('squad:set-atmosphere', (_event, value: unknown) => {
    guardSquadCloud()
    return squadService.setAtmosphere(parseSquadSetAtmosphereRequest(value))
  })
  handleSquad('squad:pacer-upsert', (_event, value: unknown) => {
    guardSquadCloud()
    return squadService.upsertPacer(parseSquadPacerUpsertRequest(value))
  })
  handleSquad('squad:kick', (_event, value: unknown) => {
    guardSquadCloud()
    return squadService.kick(parseSquadKickRequest(value))
  })
  handleSquad('squad:start-ride', () => {
    guardSquadCloud()
    return squadService.startRide()
  })
  handleSquad('squad:host-scene-ready', () => {
    guardSquadCloud()
    return squadService.hostSceneReady()
  })
  const history = createHistoryIpcHandlers({
    currentOwner,
    list: historyStore.list.bind(historyStore),
    get: historyStore.get.bind(historyStore),
    delete: (owner, id) =>
      historyStore.delete(owner, id, {
        isOwnerCurrent: () => currentOwner() === owner,
        isUploading: () => typeof id === 'string' && fitUpload.isUploading(owner, id),
        isRecording: () => typeof id === 'string' && activityArchive.activeActivityId === id
      }),
    fitStatus: (owner, id) => inspectLocalFit(stateRoot, owner, id),
    exportFit: (id, suggestedName) => exportLocalFit({
      root: stateRoot,
      currentOwner,
      activityId: id,
      suggestedName,
      showSaveDialog: (options) => trainingWindow && !trainingWindow.isDestroyed()
        ? dialog.showSaveDialog(trainingWindow, options)
        : dialog.showSaveDialog(options)
    }),
    uploadStatus: (id) => fitUpload.getStatus(id),
    uploadFit: (id, title, plannedWorkoutId, packSelection) => {
      const normalizedPackSelection =
        packSelection && typeof packSelection === 'object' && !Array.isArray(packSelection)
          ? buildPackSelectionAnalyticsPayload({
              skinId:
                typeof (packSelection as Record<string, unknown>).ui_skin_id === 'string'
                  ? ((packSelection as Record<string, unknown>).ui_skin_id as string)
                  : null,
              hudId:
                typeof (packSelection as Record<string, unknown>).cockpit_hud_id === 'string'
                  ? ((packSelection as Record<string, unknown>).cockpit_hud_id as string)
                  : null
            })
          : undefined
      return fitUpload.upload(id, title, plannedWorkoutId, normalizedPackSelection)
    },
    openCloudActivity: (id) => fitUpload.openCloudActivity(id)
  })
  const executeHistoryDeleteAndSync = async (id: unknown) => {
    const result = await history.delete(id)
    if (
      result.status === 'deleted' ||
      result.status === 'already_deleted' ||
      result.status === 'not_found'
    ) {
      await embeddedWebViewManager?.removePendingLocalRideAndPush(result.activityId).catch(() => {})
      sendToTraining('history:updated', { activityId: result.activityId, deleted: true })
      if (desktopCloudConfig.cloudMode === 'official') {
        void todayStatusService.get().then(snap => sendToTraining('todayStatus:state', snap)).catch(() => {})
      }
    }
    return result
  }
  handle('history:list', (_event, cursor: unknown) => history.list(cursor))
  handle('history:get', (_event, id: unknown) => history.get(id))
  handle('history:delete', (_event, id: unknown) => executeHistoryDeleteAndSync(id))
  handle('history:fit-status', (_event, id: unknown) => history.fitStatus(id))
  handle('history:export-fit', (_event, id: unknown, suggestedName?: unknown) => history.exportFit(id, suggestedName))
  handle('history:upload-status', (_event, id: unknown) => history.uploadStatus(id))
  handle('history:upload-fit', (_event, id: unknown, title?: unknown, plannedWorkoutId?: unknown, packSelection?: unknown) => {
    if (!desktopCloudConfig.state.capabilities.fitUpload && !community?.canUpload) {
      throw new Error('CLOUD_FIT_UPLOAD_DISABLED')
    }
    return history.uploadFit(id, title, plannedWorkoutId, packSelection)
  })
  handle('history:open-cloud-activity', (_event, id: unknown) => {
    if (!desktopCloudConfig.state.capabilities.fitUpload) {
      throw new Error('CLOUD_OFFLINE_MODE')
    }
    return history.openCloudActivity(id)
  })
  const intervalsPushHandlers = createIntervalsPushIpcHandlers({
    getStatus: (cloudActivityId) => intervalsPush.getStatus(cloudActivityId),
    pushActivity: (cloudActivityId) => intervalsPush.pushActivity(cloudActivityId)
  })
  handle('intervals:push-status', (_event, cloudActivityId: unknown) => intervalsPushHandlers.getStatus(cloudActivityId))
  handle('intervals:push-activity', (_event, cloudActivityId: unknown) => {
    if (desktopCloudConfig.cloudMode !== 'official') {
      throw new Error('CLOUD_OFFLINE_MODE')
    }
    return intervalsPushHandlers.pushActivity(cloudActivityId)
  })
  const plannedWorkouts = createPlannedWorkoutsIpcHandlers({
    currentUserId: () => desktopAgent?.currentUserId?.() ?? community?.userId ?? null,
    getCached: (userId) => plannedWorkoutsSync.getCached(userId),
    sync: (userId, range) => plannedWorkoutsSync.sync(userId, range)
  })
  handle('plannedWorkouts:getCached', () =>
    desktopCloudConfig.state.capabilities.plannedWorkoutsSync || community?.active ? plannedWorkouts.getCached() : null
  )
  handle('plannedWorkouts:sync', async (_event, range?: unknown) => {
    if (!desktopCloudConfig.state.capabilities.plannedWorkoutsSync && !community?.active) return null
    const epoch = community?.epoch
    const result = await plannedWorkouts.sync(range)
    if (epoch !== community?.epoch) return null
    if (desktopCloudConfig.cloudMode === 'official') {
      void todayStatusService.get().then(snap => sendToTraining('todayStatus:state', snap)).catch(() => {})
    }
    return result
  })
  handle('todayStatus:get', () =>
    desktopCloudConfig.cloudMode === 'offline' ? todayStatusService.clearProjection() : todayStatusService.get()
  )
  handle('todayStatus:refresh', () =>
    desktopCloudConfig.cloudMode === 'offline' ? todayStatusService.clearProjection() : todayStatusService.refresh()
  )
  const updateHandlers = createUpdateIpcHandlers({
    getState: () => updateCheckService.getState(),
    checkNow: () =>
      desktopCloudConfig.state.capabilities.updateCheck
        ? updateCheckService.checkNow()
        : Promise.resolve(updateCheckService.getState()),
    dismissVersion: (version) => updateCheckService.dismissVersion(version),
    openDownload: (mode) =>
      desktopCloudConfig.state.capabilities.updateCheck
        ? updateCheckService.openDownload(mode)
        : Promise.resolve()
  })
  handle('update:get-state', () => updateHandlers.getState())
  handle('update:check-now', () => updateHandlers.checkNow())
  handle('update:dismiss-version', (_event, version: unknown) => updateHandlers.dismissVersion(version))
  handle('update:open-download', (_event, mode: unknown) => updateHandlers.openDownload(mode))
  handle('activity:result', () => requireClient().result())
  handle('diagnostics:get-runtime', (_event, value: unknown) => handlers.diagnostics(value))
  handle('diagnostics:get-desktop-envelope', (_event, value: unknown) => handlers.desktopEnvelope(value))
  const diagnosticsBundleService = new DiagnosticsBundleService({
    logsDir: desktopLogDir,
    appVersion: typeof app.getVersion === 'function' ? app.getVersion() : '0.9.0',
    buildNumber: appBuildNumber,
    getDefaultExportDir: () => {
      try {
        return app.getPath('desktop')
      } catch {
        return stateRoot
      }
    },
    getRuntimeStatus: () => hostStatus,
    getRuntimeHealth: () => runtimeClient ? { ...runtimeClient.publicHealth(), adapter: activeRuntimeAdapter } : null,
    getRuntimeSnapshot: () => runtimeClient?.currentSnapshot() ?? null,
    getDesktopEnvelope: () => desktopEnvelope,
    getAddonPathExists: () => {
      try {
        return existsSync(resolveRuntimeAddonPath())
      } catch {
        return false
      }
    },
    readBindings: () => getBindingStore().read(),
    showSaveDialog: (options) => trainingWindow && !trainingWindow.isDestroyed()
      ? dialog.showSaveDialog(trainingWindow, options)
      : dialog.showSaveDialog(options),
    openPath: (dirPath) => shell.openPath(dirPath),
    showItemInFolder: (filePath) => shell.showItemInFolder(filePath),
    submitFeedback: (payload) => desktopCloudConfig.cloudMode === 'offline'
      ? Promise.resolve({
          ok: false,
          code: 'UNAUTHENTICATED',
          message: '离线访客模式（NoCloud）不支持云端提交，请使用本地导出诊断包'
        })
      : desktopAgent?.identity?.submitFeedback
        ? desktopAgent.identity.submitFeedback(payload)
        : Promise.resolve({
            ok: false,
            code: 'UNAUTHENTICATED',
            message: formatFeedbackErrorMessage('UNAUTHENTICATED')
          }),
    logger: {
      info: (event, fields) => desktopLogger.info(event, fields),
      warn: (event, fields) => desktopLogger.warn(event, fields)
    }
  })
  const diagnosticsHandlers = createDiagnosticsIpcHandlers({
    submitFeedback: (request) => diagnosticsBundleService.submitFeedback(request),
    exportBundle: (request) => diagnosticsBundleService.exportBundle(request),
    revealFile: (request) => diagnosticsBundleService.revealFile(request)
  })
  handle('diagnostics:submit-feedback', (_event, value: unknown) => diagnosticsHandlers.submitFeedback(value))
  handle('diagnostics:export-bundle', (_event, value: unknown) => diagnosticsHandlers.exportBundle(value))
  handle('diagnostics:reveal-file', (_event, value: unknown) => diagnosticsHandlers.revealFile(value))
  handle('diagnostics:record-render-summary', (_event, value: unknown) => {
    diagnosticsBundleService.recordRenderSummary(value)
    return { ok: true }
  })
  const endFallback = createEndFallbackHandler({
    currentGenerationId: () => runtimeGenerationId,
    execute: async (request: DesktopEndRequest) => {
      const key = `${runtimeGenerationId}:${request.requestId}`
      const existing = fallbackResults.get(key)
      if (existing) return existing
      const operation = (async () => {
        const startedAt = Date.now()
        let facts: ShutdownFacts | undefined
        let processExited = false
        let stopError: string | null = null
        const runtimeReachable = Boolean(supervisor.getPort())
        supervisor.markFallbackEnded()
        const archive = activityArchive.fallback(request.sessionId)?.then(() => true, () => false)
        retireTrainingClient()
        try {
          const stopped = await supervisor.stop({
            totalBudgetMs: BEFORE_QUIT_BUDGET_MS.total,
            requestId: request.requestId,
            endOperationId: request.endOperationId
          })
          facts = stopped.facts
          processExited = stopped.processExited === true
        } catch (error) {
          stopError = error instanceof Error ? error.message : String(error)
          desktopEnvelope = {
            ...desktopEnvelope,
            sessionId: request.sessionId,
            events: [...desktopEnvelope.events, {
              event_id: randomUUID(),
              code: 'desktop_safe_exit_unconfirmed',
              message: String(error),
              occurred_at: Date.now() / 1000
            }]
          }
        }
        if (await archive === false) {
          desktopLogger.error('activity.end_fallback', {
            status: 'archive_failed',
            reason: request.reason,
            elapsedMs: Date.now() - startedAt,
            runtimeGenerationId,
            runtimeReachable,
            processExited,
            ...(stopError ? { stopError } : {})
          })
          throw new Error('DESKTOP_FALLBACK_ARCHIVE_FAILED')
        }
        const releaseRequired = facts?.release?.attempted ?? null
        const releaseConfirmed = facts?.safe === true
          && (facts?.release?.status === 'confirmed' || releaseRequired === false)
        const trainerDisconnectConfirmed = facts?.shutdown?.trainer_disconnect_confirmed === true
          || facts?.disconnect?.trainer?.success === true
        const heartRateDisconnectConfirmed = facts?.shutdown?.heart_rate_disconnect_confirmed === true
          || facts?.disconnect?.heart_rate?.success === true
        const disconnectConfirmed = facts?.disconnect?.success === true
        const status = facts?.safe === true
          && disconnectConfirmed
          && processExited
          && trainerDisconnectConfirmed
          && heartRateDisconnectConfirmed
          && (releaseRequired === false || releaseConfirmed)
          ? 'safe'
          : 'unconfirmed'
        desktopLogger.log(status === 'safe' ? 'info' : 'warn', 'activity.end_fallback', {
          status,
          reason: request.reason,
          elapsedMs: Date.now() - startedAt,
          runtimeGenerationId,
          runtimeReachable,
          processExited,
          releaseRequired,
          releaseConfirmed,
          trainerDisconnectConfirmed,
          heartRateDisconnectConfirmed,
          ...(stopError ? { stopError } : {})
        })
        desktopEnvelope = {
          ...desktopEnvelope,
          sessionId: request.sessionId,
          events: [...desktopEnvelope.events, {
            event_id: randomUUID(),
            code: 'desktop_end_fallback',
            message: `desktop end fallback ${status}`,
            occurred_at: Date.now() / 1000
          }]
        }
        return {
          status,
          requestId: request.requestId,
          runtimeGenerationId,
          sessionId: request.sessionId,
          endOperationId: request.endOperationId,
          runtimeReachable,
          processExited,
          releaseRequired,
          releaseConfirmed,
          trainerDisconnectConfirmed,
          heartRateDisconnectConfirmed,
          diagnostics: { ...desktopEnvelope, sessionId: request.sessionId }
        }
      })()
      fallbackResults.set(key, operation)
      void operation.catch(() => fallbackResults.delete(key))
      return operation
    }
  })
  handle('activity:end-fallback', (_event, value: unknown) => {
    squadService.leaveBestEffort()
    return endFallback(value)
  })

  const embeddedWeb = createEmbeddedWebIpcHandlers({
    show: (req) => requireEmbeddedWebManager().show(req),
    hide: () => embeddedWebViewManager ? embeddedWebViewManager.hide() : (!desktopCloudConfig.state.capabilities.embeddedWeb ? undefined : requireEmbeddedWebManager().hide()),
    setRightInset: (px) => embeddedWebViewManager ? embeddedWebViewManager.setRightInset(px) : (!desktopCloudConfig.state.capabilities.embeddedWeb ? undefined : requireEmbeddedWebManager().setRightInset(px)),
    setOverlayOccluded: (occluded) => embeddedWebViewManager ? embeddedWebViewManager.setOverlayOccluded(occluded) : (!desktopCloudConfig.state.capabilities.embeddedWeb ? undefined : requireEmbeddedWebManager().setOverlayOccluded(occluded)),
    captureAndOcclude: (occluded) => embeddedWebViewManager ? embeddedWebViewManager.captureAndOcclude(occluded) : (!desktopCloudConfig.state.capabilities.embeddedWeb ? Promise.resolve(null) : requireEmbeddedWebManager().captureAndOcclude(occluded)),
    pushShellContext: (snapshot) => embeddedWebViewManager ? embeddedWebViewManager.pushShellContext(snapshot) : (!desktopCloudConfig.state.capabilities.embeddedWeb ? undefined : requireEmbeddedWebManager().pushShellContext(snapshot)),
    reload: () => requireEmbeddedWebManager().reload(),
    syncTheme: (theme) =>
      embeddedWebViewManager
        ? embeddedWebViewManager.syncTheme(theme, theme === currentWindowTheme ? currentWindowBgHex : undefined)
        : (!desktopCloudConfig.state.capabilities.embeddedWeb
            ? undefined
            : requireEmbeddedWebManager().syncTheme(theme, theme === currentWindowTheme ? currentWindowBgHex : undefined)),
    getStatus: () => embeddedWebViewManager?.getStatus() ?? { state: 'idle', tab: null }
  })
  handle('embeddedWeb:show', (_event, req: unknown) => embeddedWeb.show(req))
  handle('embeddedWeb:hide', () => embeddedWeb.hide())
  handle('embeddedWeb:set-right-inset', (_event, px: unknown) => embeddedWeb.setRightInset(px))
  handle('embeddedWeb:set-overlay-occluded', (_event, occluded: unknown) => embeddedWeb.setOverlayOccluded(occluded))
  handle('embeddedWeb:capture-and-occlude', (_event, occluded: unknown) => embeddedWeb.captureAndOcclude(occluded))
  handle('embeddedWeb:push-shell-context', (_event, snapshot: unknown) => embeddedWeb.pushShellContext(snapshot))
  handle('embeddedWeb:reload', () => embeddedWeb.reload())
  handle('embeddedWeb:sync-theme', (_event, theme: unknown) => embeddedWeb.syncTheme(theme))
  handle('embeddedWeb:get-status', () => embeddedWeb.getStatus())

  const handleEmbedBridge = (channel: string, handler: Parameters<typeof ipcMain.handle>[1]) => {
    ipcMain.handle(channel, (event, ...args) => {
      requireEmbeddedWebPage(event)
      return handler(event, ...args)
    })
  }
  const embedBridge = createEmbeddedBridgeIpcHandlers({
    onLaunchWorkout: (req) => {
      sendToTraining('embeddedWeb:bridge-launch-workout', req)
    },
    onOpenActivityReview: async (activityId) => {
      await requireEmbeddedWebManager().show({
        tab: 'activities',
        subPath: `/performance/activity?activityId=${encodeURIComponent(activityId)}`
      })
      sendToTraining('embeddedWeb:bridge-tab-select', 'activities')
    },
    onSyncTheme: (theme) => {
      requireEmbeddedWebManager().setThemeState(theme)
      trainingWindowController?.setTheme(theme)
      sendToTraining('embeddedWeb:bridge-theme-sync', theme)
    },
    onNotifyDataChanged: (kind) => {
      sendToTraining('embeddedWeb:bridge-data-changed', kind)
      if (kind === 'profile_updated') {
        void desktopAgent?.refreshProfile?.().catch(() => {})
        void todayStatusService.refresh().catch(() => {})
      } else if (kind === 'plan_changed') {
        const userId = desktopAgent?.currentUserId?.() ?? community?.userId ?? null
        if (userId) {
          void plannedWorkoutsSync.sync(userId)
            .then(() => todayStatusService.refresh())
            .catch(() => {})
        }
      } else if (kind === 'wellness_updated' || kind === 'activity_uploaded') {
        void todayStatusService.refresh().catch(() => {})
      } else if (kind === 'account') {
        if (desktopAgent?.refreshIdentity) {
          void desktopAgent.refreshIdentity().catch(() => {})
        } else {
          void desktopAgent?.identity?.check?.(true).catch(() => {})
        }
      }
    },
    onOpenTopSheet: (tab) => {
      sendToTraining('embeddedWeb:bridge-open-top-sheet', tab)
    },
    onNotifyOverlayState: (payload) => {
      sendToTraining('embeddedWeb:bridge-overlay-state', payload)
    },
    onNavigateChannel: (payload) => {
      sendToTraining('embeddedWeb:bridge-navigate-channel', payload)
    },
    onLocalRideAction: async (payload) => {
      if (payload.action === 'delete') {
        const result = await executeHistoryDeleteAndSync(payload.activityId)
        if (result.status === 'deleted' || result.status === 'already_deleted') {
          return {
            ok: true,
            status: result.status,
            activityId: result.activityId
          }
        }
        throw new Error(result.code)
      }
      sendToTraining('embeddedWeb:bridge-local-ride-action', payload)
    },
    onOpenExternal: async (url) => {
      await shell.openExternal(url)
    },
    onRequestReauth: async () => {
      if (!desktopAgent?.login) throw new Error('IDENTITY_UNAVAILABLE')
      try {
        await desktopAgent.login()
      } catch (err) {
        if (err instanceof OAuthError && err.code === 'OAUTH_CALLBACK_CANCELLED') {
          desktopLogger.log('info', 'auth.reauth_cancelled', { source: 'embed:request-reauth' })
          return
        }
        throw err
      }
    },
    onRequestLogout: async () => {
      if (desktopAgent?.logout) {
        await desktopAgent.logout()
      } else {
        await clearEmbeddedWebOnLogout()
      }
    }
  })
  handleEmbedBridge(EMBED_BRIDGE_IPC_CHANNELS.launchWorkout, (_event, payload: unknown) => embedBridge.launchWorkout(payload))
  handleEmbedBridge(EMBED_BRIDGE_IPC_CHANNELS.openActivityReview, (_event, activityId: unknown) => embedBridge.openActivityReview(activityId))
  handleEmbedBridge(EMBED_BRIDGE_IPC_CHANNELS.syncTheme, (_event, theme: unknown) => embedBridge.syncTheme(theme))
  handleEmbedBridge(EMBED_BRIDGE_IPC_CHANNELS.notifyDataChanged, (_event, kind: unknown) => embedBridge.notifyDataChanged(kind))
  handleEmbedBridge(EMBED_BRIDGE_IPC_CHANNELS.openTopSheet, (_event, tab: unknown) => embedBridge.openTopSheet(tab))
  handleEmbedBridge(EMBED_BRIDGE_IPC_CHANNELS.notifyOverlayState, (_event, payload: unknown) => embedBridge.notifyOverlayState(payload))
  handleEmbedBridge(EMBED_BRIDGE_IPC_CHANNELS.navigateChannel, (_event, payload: unknown) => embedBridge.navigateChannel(payload))
  handleEmbedBridge(EMBED_BRIDGE_IPC_CHANNELS.localRideAction, (_event, payload: unknown) => embedBridge.localRideAction(payload))
  handleEmbedBridge(EMBED_BRIDGE_IPC_CHANNELS.openExternal, (_event, url: unknown) => embedBridge.openExternal(url))
  handleEmbedBridge(EMBED_BRIDGE_IPC_CHANNELS.requestReauth, () => embedBridge.requestReauth())
  handleEmbedBridge(EMBED_BRIDGE_IPC_CHANNELS.requestLogout, () => embedBridge.requestLogout())
}

function alignTrainingWindowButtons(window: BrowserWindow): void {
  // Align macOS traffic lights vertically centered inside the fixed 32 px top chrome drag bar.
  window.setWindowButtonPosition({ ...TRAINING_WINDOW_TRAFFIC_LIGHT_POSITION })
}

function revealTrainingWindow(): void {
  if (!trainingWindow || trainingWindow.isDestroyed()) return
  if (typeof trainingWindow.isMinimized === 'function' && trainingWindow.isMinimized()) {
    trainingWindow.restore()
  }
  trainingWindow.show()
  trainingWindow.moveTop?.()
  trainingWindow.focus()
}

function updateMacDockMenu(minimalActive: boolean): void {
  if (
    process.platform !== 'darwin' ||
    typeof app.dock?.setMenu !== 'function' ||
    typeof Menu?.buildFromTemplate !== 'function'
  ) {
    return
  }
  const items: Electron.MenuItemConstructorOptions[] = []
  if (minimalActive) {
    items.push({
      label: '还原主窗口',
      click: () => {
        trainingWindowController?.applyMode({ active: false })
        sendToTraining('window:exit-minimal-mode', undefined)
        revealTrainingWindow()
      }
    })
  }
  items.push({
    label: '显示窗口',
    click: () => revealTrainingWindow()
  })
  app.dock.setMenu(Menu.buildFromTemplate(items))
}

function readDisplayWorkAreas(): {
  displays: DisplayWorkAreaLike[]
  primaryWorkArea: WindowBounds
} {
  const fallback: WindowBounds = {
    x: 0,
    y: 0,
    width: DEFAULT_TRAINING_WINDOW_SIZE.width,
    height: DEFAULT_TRAINING_WINDOW_SIZE.height
  }
  const allDisplays =
    typeof screen.getAllDisplays === 'function' ? screen.getAllDisplays() : []
  const primaryDisplay =
    typeof screen.getPrimaryDisplay === 'function'
      ? screen.getPrimaryDisplay()
      : allDisplays[0] ?? screen.getDisplayMatching?.(fallback)
  const primaryWorkArea = primaryDisplay?.workArea ?? fallback
  const displays = allDisplays.length > 0 ? allDisplays : [{ workArea: primaryWorkArea }]
  return { displays, primaryWorkArea }
}

async function createWindow(): Promise<void> {
  if (!isCsAgentDemo) nativeTheme.themeSource = 'system'

  const windowBoundsPath = join(stateRoot, 'window-bounds.json')
  const savedWindowState = isCsAgentDemo ? null : await readWindowBoundsState(windowBoundsPath)
  const initialWindow = isCsAgentDemo
    ? null
    : resolveInitialWindowBounds({
        saved: savedWindowState,
        ...readDisplayWorkAreas(),
        defaultSize: DEFAULT_TRAINING_WINDOW_SIZE,
        minSize: NORMAL_WINDOW_MIN_SIZE
      })

  const window = new BrowserWindow({
    ...(process.platform === 'win32' ? { autoHideMenuBar: true } : {}),
    ...windowsTrainingChrome(process.platform, isCsAgentDemo),
    resizable: true,
    maximizable: true,
    width: isCsAgentDemo ? 1320 : initialWindow!.bounds.width,
    height: isCsAgentDemo ? 850 : initialWindow!.bounds.height,
    ...(!isCsAgentDemo && initialWindow?.hasExplicitPosition
      ? { x: initialWindow.bounds.x, y: initialWindow.bounds.y }
      : {}),
    minWidth: isCsAgentDemo ? 960 : NORMAL_WINDOW_MIN_SIZE.width,
    minHeight: isCsAgentDemo ? 680 : NORMAL_WINDOW_MIN_SIZE.height,
    backgroundColor: isCsAgentDemo ? '#08110e' : (nativeTheme.shouldUseDarkColors ? '#0F1218' : '#F6F5F0'),
    ...(!isCsAgentDemo && process.platform === 'darwin' ? {
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: { ...TRAINING_WINDOW_TRAFFIC_LIGHT_POSITION }
    } : {}),
    webPreferences: {
      ...(!isCsAgentDemo ? { preload: join(__dirname, '../preload/index.cjs') } : {}),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false
    }
  })
  if (!isCsAgentDemo) {
    trainingWindow = window
    embeddedWebViewManager?.attachHostWindow(window as unknown as EmbeddedWebHostWindowLike)
    trainingWindowController = new MinimalWindowController({
      platform: process.platform,
      getBounds: () => window.getBounds(),
      getNormalBounds: () => window.getNormalBounds(),
      getWorkArea: bounds => screen.getDisplayMatching(bounds).workArea,
      isMaximized: () => window.isMaximized(),
      isFullScreen: () => window.isFullScreen(),
      setFullScreen: flag => window.setFullScreen(flag),
      unmaximize: () => window.unmaximize(),
      maximize: () => window.maximize(),
      setResizable: resizable => window.setResizable(resizable),
      setMinimumSize: (width, height) => window.setMinimumSize(width, height),
      setContentSize: (width, height) => window.setContentSize(width, height),
      setPosition: (x, y) => window.setPosition(x, y),
      setBounds: bounds => window.setBounds(bounds),
      setAlwaysOnTop: (flag, level, relativeLevel) => {
        if (level === undefined) window.setAlwaysOnTop(flag)
        else if (relativeLevel === undefined) window.setAlwaysOnTop(flag, level)
        else window.setAlwaysOnTop(flag, level, relativeLevel)
      },
      setVisibleOnAllWorkspaces: (visible, options) => window.setVisibleOnAllWorkspaces(visible, options),
      setFullScreenable: fullscreenable => window.setFullScreenable(fullscreenable),
      setWindowButtonVisibility: visible => window.setWindowButtonVisibility(visible),
      alignWindowButtons: () => alignTrainingWindowButtons(window),
      setTitleBarOverlay: overlay => window.setTitleBarOverlay(overlay),
      moveTop: () => window.moveTop(),
      show: () => window.show(),
      focus: () => window.focus(),
      onceLeaveFullScreen: cb => {
        window.once('leave-full-screen', cb)
        return () => window.removeListener('leave-full-screen', cb)
      },
      onModeChanged: active => updateMacDockMenu(active)
    })
    trainingWindowBoundsPersistence = new WindowBoundsPersistenceController({
      host: window,
      initialState: savedWindowState,
      shouldIgnore: () => Boolean(trainingWindowController?.isMinimalOrTransitioning()),
      writeState: state => writeWindowBoundsState(windowBoundsPath, state),
      minSize: NORMAL_WINDOW_MIN_SIZE
    })
    if (initialWindow?.isMaximized && typeof window.maximize === 'function') {
      window.maximize()
    }
    if (process.platform === 'darwin') {
      updateMacDockMenu(false)
      const align = () => {
        if (!trainingWindowController?.isMinimalOrTransitioning()) alignTrainingWindowButtons(window)
      }
      window.on('resize', align)
      align()
    }
    window.on('focus', () => {
      if (desktopCloudConfig.cloudMode !== 'official') return
      const now = Date.now()
      if (now - lastFocusTodayStatusRefreshAt < 3_000) return
      lastFocusTodayStatusRefreshAt = now
      void todayStatusService.refresh().catch(() => {})
    })
    window.once('closed', () => {
      if (trainingWindow === window) {
        trainingWindowBoundsPersistence?.dispose()
        trainingWindowBoundsPersistence = null
        trainingWindowController?.dispose()
        trainingWindow = null
        trainingWindowController = null
        if (!quitting) app.quit()
      }
    })
  }
  if (isCsAgentDemo) await window.loadURL('http://127.0.0.1:5183/assistant')
  else if (trainingUrl.protocol === 'file:') await window.loadFile(trainingPath)
  else await window.loadURL(trainingUrl.href)
  if (isCsAgentDemo || quitting) return
  void startRuntimeHost({
    supervisor: adaptUtilitySupervisorForHost(supervisor),
    generationId: runtimeGenerationId,
    createClient: () => new UtilityRuntimeClient({ supervisor, initParams: buildRuntimeInitOptions() }),
    status: statusProjector,
    onClient: (client) => {
      if (runtimeClient && runtimeClient !== client) runtimeClient.retire()
      if (quitting) client?.retire()
      else {
        runtimeClient = client
        if (client) {
          client.onCommandSettled?.((event) => sendToTraining('runtime:command-settled', event))
          client.onDeviceEvent?.((event) => sendToTraining('runtime:device-event', event))
          client.onWarning?.((event) => sendToTraining('runtime:warning', event))
        }
      }
    },
    onRecovered: async (entries) => {
      for (const entry of entries) {
        const saved = await historyStore.saveRecovered(entry)
        if ((saved || entry.status === 'recovered' || entry.status === 'already_finalized')
            && entry.owner_scope === currentOwner()) {
          sendToTraining('history:updated', { activityId: entry.activity_id })
        }
      }
    },
    onSnapshot: (snapshot) => {
      const nextActivityState = activityStateOf(snapshot)
      if (lastObservedActivityState !== 'ended' && nextActivityState === 'ended') {
        squadService.leaveBestEffort()
      }
      lastObservedActivityState = nextActivityState
      if (runtimeClient) activityArchive.observe(snapshot, runtimeClient)
      sendToTraining('runtime:snapshot', snapshot)
      void runAutoConnect(snapshot).catch(() => undefined)
    },
    onTelemetryDelta: (delta) => {
      sendToTraining('runtime:telemetry-delta', delta)
    }
  })
}

function sendToTraining(channel: string, payload: unknown): void {
  if (channel === 'profile:state' && payload && typeof payload === 'object') {
    const weight = (payload as { effectiveWeightKg?: unknown }).effectiveWeightKg
    if (typeof weight === 'number' && Number.isFinite(weight) && weight >= 30 && weight <= 200) {
      cachedRiderWeightKg = weight
    }
  }
  if (trainingWindow && !trainingWindow.isDestroyed() && isTrainingUrl(trainingWindow.webContents.getURL())) {
    trainingWindow.webContents.send(channel, payload)
  }
}

function isWindowMainFrame(event: IpcMainInvokeEvent, window: BrowserWindow | null): boolean {
  if (!window || window.isDestroyed() || event.sender !== window.webContents) return false
  return !!event.senderFrame && event.senderFrame === window.webContents.mainFrame
}

function isTrainingUrl(url: string): boolean {
  return trainingUrl.protocol === 'file:'
    ? url.split(/[?#]/, 1)[0] === trainingUrl.href
    : sameSiteOrigin(trainingUrl, url)
}

function requireTrainingPage(event: IpcMainInvokeEvent): void {
  if (isWindowMainFrame(event, trainingWindow) && isTrainingUrl(event.senderFrame!.url)) return
  throw new Error('仅 CycleKit 窗口可使用此接口')
}

function requireEmbeddedWebPage(event: IpcMainInvokeEvent): void {
  if (embeddedWebViewManager?.isEmbeddedWebSender(event)) return
  throw new Error('仅 CycleStop 嵌入页面可使用此接口')
}

function isAssistantSender(event: IpcMainInvokeEvent): boolean {
  return !!assistantUrl && isWindowMainFrame(event, assistantWindow)
    && isSiteAssistantPage(assistantUrl, event.senderFrame!.url)
}

function isValidId(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 256
}

async function openAssistant(): Promise<void> {
  if (!assistantUrl) throw new Error('未配置 CycleStop 站点助手地址')
  if (assistantOpening) return assistantOpening
  if (assistantWindow && !assistantWindow.isDestroyed()) {
    if (assistantWindow.isMinimized()) assistantWindow.restore()
    assistantWindow.show()
    assistantWindow.focus()
    const current = assistantWindow.webContents.getURL()
    if (!isSiteAssistantPage(assistantUrl, current) && current !== new URL('/auth', assistantUrl).href) {
      await assistantWindow.loadURL(assistantUrl.href)
    }
    return
  }
  const configured = assistantUrl
  const window = new BrowserWindow({
    ...(process.platform === 'win32' ? { autoHideMenuBar: true } : {}),
    width: 1320,
    height: 850,
    minWidth: 960,
    minHeight: 680,
    backgroundColor: '#ffffff',
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/site.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false
    }
  })
  assistantWindow = window
  const contents = window.webContents
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-frame-navigate', (details) => {
    if (details.isMainFrame && !sameSiteOrigin(configured, details.url)) details.preventDefault()
  })
  contents.on('will-redirect', (details) => {
    if (details.isMainFrame && !sameSiteOrigin(configured, details.url)) details.preventDefault()
  })
  contents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && assistantWindow === window) {
      siteVoice.invalidate()
      assistantPageGeneration++
      cloudVoice.disconnect()
      siteSpeech.stop()
    }
  })
  contents.on('render-process-gone', () => {
    if (assistantWindow === window) {
      siteVoice.invalidate()
      assistantPageGeneration++
      cloudVoice.disconnect()
      siteSpeech.stop()
    }
  })
  window.once('closed', () => {
    if (assistantWindow === window) {
      siteVoice.invalidate()
      assistantPageGeneration++
      cloudVoice.disconnect()
      siteSpeech.stop()
      assistantWindow = null
    }
  })
  assistantOpening = window.loadURL(configured.href).then(() => {
    if (!window.isDestroyed()) {
      window.show()
      window.focus()
    }
  }).catch((error: unknown) => {
    if (!window.isDestroyed()) window.destroy()
    throw error
  }).finally(() => { assistantOpening = null })
  return assistantOpening
}

function parseVoicePttSubmission(value: unknown): VoicePttCaptureSubmission {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('INVALID_VOICE_PTT_SUBMISSION')
  }
  const raw = value as Record<string, unknown>
  if (raw.sampleRateHz !== VOICE_CAPTURE_FORMAT.sampleRateHz) {
    throw new Error('INVALID_SAMPLE_RATE')
  }
  if (raw.channels !== VOICE_CAPTURE_FORMAT.channels) {
    throw new Error('INVALID_CHANNELS')
  }
  if (typeof raw.pcmBase64 !== 'string' || raw.pcmBase64.length === 0) {
    throw new Error('EMPTY_PCM_PAYLOAD')
  }
  if (raw.pcmBase64.length > VOICE_CAPTURE_MAX_BASE64_BYTES) {
    throw new Error('PCM_CHUNK_TOO_LARGE')
  }
  if (!isValidPcmBase64Chunk(raw.pcmBase64, VOICE_CAPTURE_MAX_BASE64_BYTES, VOICE_CAPTURE_MAX_RAW_PCM_BYTES)) {
    const decodedBytes = decodedBase64ByteLength(raw.pcmBase64)
    if (
      Number.isFinite(decodedBytes) &&
      decodedBytes + VOICE_LIMITS.pcmHeaderBytes > VOICE_LIMITS.pcmFrameBytes
    ) {
      throw new Error('PCM_CHUNK_TOO_LARGE')
    }
    throw new Error('INVALID_PCM_BASE64')
  }
  const submission: VoicePttCaptureSubmission = {
    pcmBase64: raw.pcmBase64,
    sampleRateHz: VOICE_CAPTURE_FORMAT.sampleRateHz,
    channels: VOICE_CAPTURE_FORMAT.channels
  }
  if (typeof raw.durationMs === 'number' && Number.isFinite(raw.durationMs) && raw.durationMs >= 0) {
    submission.durationMs = raw.durationMs
  }
  if (typeof raw.requestId === 'string' && isValidId(raw.requestId)) {
    submission.requestId = raw.requestId
  }
  if (typeof raw.sequence === 'number' && Number.isInteger(raw.sequence) && raw.sequence >= 0) {
    submission.sequence = raw.sequence
  }
  if (typeof raw.isFinal === 'boolean') {
    submission.isFinal = raw.isFinal
  }
  return submission
}

ipcMain.handle('voice:ptt-start', (event) => {
  requireTrainingPage(event)
  try {
    syncMicrophoneAuthorization()
    voicePttRuntime.beginPttListening()
    const status = voicePttRuntime.getCaptureStatus()
    desktopLogger.info('ptt.lifecycle', {
      action: 'start',
      pttState: status.pttState,
      micAuthorized: status.micAuthorized,
      agentReady: status.agentReady
    })
    return status
  } catch (error) {
    desktopLogger.warn('ptt.lifecycle', {
      action: 'start_error',
      errorCode: error instanceof Error ? error.message : String(error)
    })
    throw error
  }
})
ipcMain.handle('voice:ptt-submit', (event, submission: unknown) => {
  requireTrainingPage(event)
  let parsed: VoicePttCaptureSubmission
  try {
    parsed = parseVoicePttSubmission(submission)
  } catch (error) {
    desktopLogger.warn('ptt.lifecycle', {
      action: 'submit_invalid',
      errorCode: error instanceof Error ? error.message : String(error)
    })
    throw error
  }
  try {
    const result = voicePttRuntime.submitPttCapture(parsed)
    // Log metadata ONLY — never raw pcmBase64 audio or ASR transcripts.
    desktopLogger.info('ptt.lifecycle', {
      action: 'submit',
      sampleRateHz: parsed.sampleRateHz,
      channels: parsed.channels,
      base64Bytes: parsed.pcmBase64.length,
      durationMs: parsed.durationMs ?? null,
      sequence: parsed.sequence ?? null,
      isFinal: parsed.isFinal ?? true
    })
    return result
  } catch (error) {
    desktopLogger.warn('ptt.lifecycle', {
      action: 'submit_error',
      sampleRateHz: parsed.sampleRateHz,
      channels: parsed.channels,
      base64Bytes: parsed.pcmBase64.length,
      isFinal: parsed.isFinal ?? true,
      errorCode: error instanceof Error ? error.message : String(error)
    })
    throw error
  }
})
ipcMain.handle('voice:ptt-cancel', (event) => {
  requireTrainingPage(event)
  voicePttRuntime.cancelActivePtt()
  const status = voicePttRuntime.getCaptureStatus()
  desktopLogger.info('ptt.lifecycle', {
    action: 'cancel',
    pttState: status.pttState
  })
  return status
})
ipcMain.handle('voice:ptt-status', (event) => {
  requireTrainingPage(event)
  syncMicrophoneAuthorization()
  return voicePttRuntime.getCaptureStatus()
})

ipcMain.handle(assistantChannels.discover, (event, timeoutMs: unknown) => {
  requireTrainingPage(event)
  if (typeof timeoutMs !== 'number' || !Number.isInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 15_000) {
    throw new Error('无效的语音外设扫描时长')
  }
  return { devices: [] }
})
ipcMain.handle(assistantChannels.connect, async (event, deviceId: unknown) => {
  requireTrainingPage(event)
  if (!isValidId(deviceId)) throw new Error('无效的语音外设编号')
  throw new Error('本版本已切换至本机麦克风空格键按住说话，不再连接 VOICE 语音外设')
})
ipcMain.handle(assistantChannels.disconnect, (event) => {
  requireTrainingPage(event)
  siteVoice.invalidate('语音输入已停用')
  voicePttRuntime.cancelActivePtt()
})
ipcMain.handle(assistantChannels.status, (event) => {
  requireTrainingPage(event)
  return voicePttRuntime.getStatus()
})
ipcMain.handle(assistantChannels.open, (event) => {
  requireTrainingPage(event)
  throw new Error('请使用 CycleKit 右侧助手面板')
})
ipcMain.handle(assistantChannels.enableVoice, (event, subscriptionId: unknown): Promise<VoiceEnableResult> | VoiceEnableResult => {
  if (!desktopCloudConfig.state.capabilities.voiceAssistant) {
    return { ok: false, stage: 'host', message: '离线访客模式（NoCloud）已关闭云端语音通道' }
  }
  if (!isAssistantSender(event) || !isValidId(subscriptionId)) {
    return { ok: false, stage: 'host', message: '无法连接 CycleKit 桌面宿主' }
  }
  if (!cloudVoice.isReady(subscriptionId)) return { ok: false, stage: 'host', message: '请先连接云端语音通道' }
  const pageUrl = event.senderFrame!.url
  const pageGeneration = assistantPageGeneration
  return siteVoice.enable(
    subscriptionId,
    (runtimeId, isCurrent, accepted) => voicePttRuntime.probe(runtimeId, isCurrent, accepted),
    () => isAssistantSender(event) && event.senderFrame!.url === pageUrl && assistantPageGeneration === pageGeneration
  )
})
ipcMain.handle(assistantChannels.disableVoice, (event, subscriptionId: unknown) => {
  if (isAssistantSender(event) && isValidId(subscriptionId)) siteVoice.disable(subscriptionId)
})

ipcMain.handle(assistantChannels.connectVoice, async (event, request: VoiceConnectRequest) => {
  if (!desktopCloudConfig.state.capabilities.voiceAssistant) {
    return { ok: false, stage: 'host', code: 'CLOUD_OFFLINE_MODE' }
  }
  if (!isAssistantSender(event)) return { ok: false, stage: 'host', code: 'VOICE_HOST_UNAVAILABLE' }
  const generation = assistantPageGeneration
  const result = await cloudVoice.connect(request)
  return generation === assistantPageGeneration && isAssistantSender(event)
    ? result : { ok: false, stage: 'host', code: 'VOICE_SUBSCRIPTION_REVOKED' }
})
ipcMain.handle(assistantChannels.submitVoiceTurn, (event, request: VoiceSubmitRequest) => {
  if (!desktopCloudConfig.state.capabilities.voiceAssistant) throw new Error('CLOUD_OFFLINE_MODE')
  if (!isAssistantSender(event)) throw new Error('仅配置的助手页面可提交语音请求')
  cloudVoice.submit(request)
})
ipcMain.handle(assistantChannels.cancelVoiceTurn, (event, request: VoiceRunRequest) => {
  if (!desktopCloudConfig.state.capabilities.voiceAssistant) return
  if (!isAssistantSender(event)) throw new Error('仅配置的助手页面可取消语音请求')
  cloudVoice.cancel(request)
})
ipcMain.handle(assistantChannels.stopCloudSpeech, (event, request: VoiceRunRequest) => {
  if (!desktopCloudConfig.state.capabilities.voiceAssistant) return
  if (!isAssistantSender(event)) throw new Error('仅配置的助手页面可停止云端播报')
  cloudVoice.stopSpeech(request)
})
ipcMain.handle(assistantChannels.disconnectVoice, (event, subscriptionId: unknown) => {
  if (isAssistantSender(event) && isValidId(subscriptionId)) {
    siteVoice.disable(subscriptionId)
    cloudVoice.disconnect(subscriptionId)
  }
})

ipcMain.handle(assistantChannels.playSpeech, (event, playbackId: unknown, text: unknown) => {
  if (process.platform !== 'darwin' || !isAssistantSender(event) || !isValidId(playbackId)
      || typeof text !== 'string' || !text.trim() || Buffer.byteLength(text) > 256 * 1024) return false
  return siteSpeech.play(playbackId, text)
})
ipcMain.handle(assistantChannels.stopSpeech, (event, playbackId: unknown) => {
  if (isAssistantSender(event) && isValidId(playbackId)) siteSpeech.stop(playbackId)
})

supervisor.onGenerationChanged?.((event) => {
  runtimeGenerationId = event.generationId
  desktopEnvelope = { ...desktopEnvelope, runtimeGenerationId }
  desktopLogger.info('runtime.lifecycle', {
    phase: event.reason,
    generationId: event.generationId,
    previousGenerationId: event.previousGenerationId
  })
  if (event.reason === 'idle_crash_restart' && !quitting && runtimeClient) {
    const client = runtimeClient
    void (async () => {
      try {
        const ready = await client.handshake(buildRuntimeInitOptions())
        desktopLogger.info('runtime.lifecycle', {
          phase: 'idle_restart_ready',
          generationId: event.generationId,
          state: ready.state
        })
        statusProjector.host({ ...ready, runtimeGenerationId: event.generationId })
        try {
          const recovered = await client.recoverRecordings()
          for (const entry of recovered.recovered) {
            const saved = await historyStore.saveRecovered(entry)
            if ((saved || entry.status === 'recovered' || entry.status === 'already_finalized')
                && entry.owner_scope === currentOwner()) {
              sendToTraining('history:updated', { activityId: entry.activity_id })
            }
          }
        } catch {
          // Startup FIT WAL recovery failures must never block idle restart recovery.
        }
      } catch (error) {
        desktopLogger.error('runtime.lifecycle', {
          phase: 'idle_restart_failed',
          generationId: event.generationId,
          error: error instanceof Error ? error.message : String(error)
        })
        statusProjector.host({
          state: 'failed',
          detail: error instanceof Error ? error.message : String(error),
          runtimeGenerationId: event.generationId
        })
      }
    })()
  }
})

supervisor.onFatalCrash?.((event) => {
  desktopLogger.error('runtime.lifecycle', {
    phase: 'fatal_crash',
    reason: event.reason,
    generationId: event.runtimeGenerationId,
    safe: event.safe,
    message: event.message
  })
  void activityArchive.fallback(null, 'runtime_unavailable')
  statusProjector.host({
    state: 'lost',
    detail: event.message,
    runtimeGenerationId: event.runtimeGenerationId
  })
  sendToTraining('runtime:fatal-crash', event)
})

supervisor.onStatus((status: UtilityRuntimeStatus) => {
  desktopLogger.log(status.state === 'failed' || status.state === 'lost' ? 'warn' : 'info', 'runtime.lifecycle', {
    phase: 'status',
    state: status.state,
    ...(status.code ? { code: status.code } : {}),
    generationId: runtimeGenerationId,
    ...(status.detail ? { detail: status.detail } : {})
  })
  // This event comes from the UtilityProcess exiting or transitioning lifecycle state.
  if (status.state === 'lost') void activityArchive.fallback(null, 'runtime_unavailable')
  statusProjector.supervisor({ ...status, runtimeGenerationId })
})

function syncMicrophoneAuthorization(): void {
  if (process.platform !== 'darwin') return
  const getStatus = systemPreferences?.getMediaAccessStatus
  if (typeof getStatus !== 'function') return
  try {
    const micStatus = getStatus('microphone')
    if (micStatus === 'denied' || micStatus === 'restricted') {
      voicePttRuntime.setMicAuthorized(false)
    } else if (micStatus === 'granted') {
      voicePttRuntime.setMicAuthorized(true)
    }
  } catch {
    // Ignore platform status query errors outside interactive macOS sessions.
  }
}

app.whenReady().then(async () => {
  desktopLogger.info('app.boot', {
    isPackaged: app.isPackaged,
    version: typeof app.getVersion === 'function' ? app.getVersion() : 'unknown',
    ...(appBuildNumber ? { buildNumber: appBuildNumber } : {}),
    platform: process.platform,
    arch: process.arch,
    adapter: activeRuntimeAdapter,
    cloudMode: desktopCloudConfig.cloudMode,
    addonPath: resolveRuntimeAddonPath(),
    logDir: desktopLogDir
  })
  if (process.platform === 'win32') Menu.setApplicationMenu(null)
  session?.defaultSession?.setPermissionRequestHandler?.((webContents, permission, callback, details) => {
    const pageUrl = webContents.getURL()
    const requestingUrl = details?.requestingUrl
    const rawMediaTypes = (details as { mediaTypes?: unknown } | undefined)?.mediaTypes
    const mediaTypes = Array.isArray(rawMediaTypes)
      ? rawMediaTypes.filter((item): item is string => typeof item === 'string')
      : undefined
    const sanitizedOrigin = sanitizeUrlForLog(requestingUrl)
    // In Electron packaged `file://` apps, Chromium passes `requestingUrl === 'file:///'` (origin only).
    const requestingUrlAllowed =
      !requestingUrl
      || (trainingUrl.protocol === 'file:' && requestingUrl === 'file:///')
      || isTrainingUrl(requestingUrl)
    const isTrustedTraining = Boolean(
      trainingWindow
      && !trainingWindow.isDestroyed()
      && webContents === trainingWindow.webContents
      && isTrainingUrl(pageUrl)
      && requestingUrlAllowed
    )
    if (permission === 'media' && isTrustedTraining) {
      if (process.platform === 'darwin' && typeof systemPreferences?.getMediaAccessStatus === 'function') {
        try {
          const micStatus = systemPreferences.getMediaAccessStatus('microphone')
          if (micStatus === 'not-determined' && typeof systemPreferences.askForMediaAccess === 'function') {
            void systemPreferences.askForMediaAccess('microphone').then(
              (granted) => {
                const allowed = Boolean(granted)
                voicePttRuntime.setMicAuthorized(allowed)
                desktopLogger.info('ptt.permission', {
                  permission,
                  requestingOrigin: sanitizedOrigin,
                  mediaTypes,
                  macStatus: micStatus,
                  askResult: allowed,
                  granted: allowed
                })
                callback(allowed)
              },
              () => {
                voicePttRuntime.setMicAuthorized(false)
                desktopLogger.warn('ptt.permission', {
                  permission,
                  requestingOrigin: sanitizedOrigin,
                  mediaTypes,
                  macStatus: micStatus,
                  askResult: false,
                  granted: false,
                  reason: 'ask_media_access_failed'
                })
                callback(false)
              }
            )
            return
          }
          if (micStatus === 'denied' || micStatus === 'restricted') {
            voicePttRuntime.setMicAuthorized(false)
            desktopLogger.warn('ptt.permission', {
              permission,
              requestingOrigin: sanitizedOrigin,
              mediaTypes,
              macStatus: micStatus,
              granted: false
            })
            callback(false)
            return
          }
          voicePttRuntime.setMicAuthorized(true)
          desktopLogger.info('ptt.permission', {
            permission,
            requestingOrigin: sanitizedOrigin,
            mediaTypes,
            macStatus: micStatus,
            granted: true
          })
          callback(true)
          return
        } catch {
          // Fall back to allowing trusted renderer getUserMedia on query failure.
        }
      }
      desktopLogger.info('ptt.permission', {
        permission,
        requestingOrigin: sanitizedOrigin,
        mediaTypes,
        granted: true
      })
      callback(true)
      return
    }
    desktopLogger.warn('ptt.permission', {
      permission,
      requestingOrigin: sanitizedOrigin,
      mediaTypes,
      trustedTraining: isTrustedTraining,
      granted: false
    })
    callback(false)
  })
  syncMicrophoneAuthorization()
  const packMode = buildIdentity ? 'official' : 'demo'
  if (packMode === 'demo') {
    catalog = typeof CatalogService.demoDefault === 'function'
      ? CatalogService.demoDefault()
      : typeof CatalogService.empty === 'function'
        ? CatalogService.empty()
        : ({
            activeMetadata: () => ({ source: 'BUILT_IN', catalogVersion: 'demo-empty', syncedAt: null, workoutCount: 0 }),
            activateVerifiedOfficial: () => {},
            query: () => [],
            get: () => null
          } as unknown as CatalogService)
  } else {
    catalog = await CatalogService.load(resolveWorkoutDirectory({
      isPackaged: app.isPackaged,
      appPath: app.getAppPath(),
      resourcesPath: process.resourcesPath
    }))
  }
  const openPacksDir = resolveOpenPacksDirectory({
    isPackaged: app.isPackaged,
    appPath: app.getAppPath(),
    resourcesPath: process.resourcesPath
  })
  openPacksHost = await OpenPacksHostService.create({
    openPacksDir,
    localPacksRoot: resolveLocalPacksRoot(stateRoot),
    mode: packMode
  })
  segmentCatalog = await loadSegmentCatalogWithOpenPacks({
    officialDirectory: resolveSegmentDirectory({
      isPackaged: app.isPackaged, appPath: app.getAppPath(), resourcesPath: process.resourcesPath
    }),
    openPackSegments: openPacksHost.getSegments(),
    packMode,
    openPackAuthoritative: true,
    loadOfficial: dir => SegmentCatalogService.load(dir)
  })
  officialCatalog = new RemoteOfficialCatalogAdapter({ fetch: community?.request, userData: stateRoot, catalog, publish: sendToTraining })
  if (packMode !== 'demo') {
    await officialCatalog.restore()
  }
  registerIpc()
  if (desktopCloudConfig.cloudMode === 'offline') {
    // Source-level NoCloud mode: zero OAuth, zero network, zero embedded web, zero update timer.
    if (community) {
      officialCatalog.connect(community.identity, communityOAuth.apiOrigin, false)
      plannedWorkoutsSync.connect(community.identity, communityOAuth.apiOrigin)
      fitUpload.connect(community.identity, communityOAuth.apiOrigin, false)
    }
    noCloudGuestHost = installNoCloudGuestHost({
      community: community ?? undefined,
      userData: stateRoot,
      validate: requireTrainingPage,
      publish: sendToTraining,
      isActivityActive: () => isActivityStartingOrActive(),
      preferencesStore
    })
  } else if (!isCsAgentDemo) {
    let lastVoiceStateDigest = ''
    const customCloud = desktopCloudConfig.customCloud
    desktopAgent = installDesktopAgent({
      authMode: customCloud
        ? 'oauth'
        : process.env[buildIdentity?.authModeVariable ?? 'CYCLESTOP_CYCLEKIT_AUTH_MODE'] === 'legacy-window'
          ? 'legacy-window'
          : 'oauth',
      ...(customCloud
        ? {
            platformOrigin: customCloud.issuerOrigin,
            apiOrigin: customCloud.apiOrigin,
            oauthResource: customCloud.resource,
            oauthClientId: customCloud.clientId,
            oauthScopes: customCloud.scopes,
            disableOAuthDcr: true
          }
        : {}),
      getParentWindow: () => (trainingWindow && !trainingWindow.isDestroyed() ? trainingWindow : null),
      getWindowAppearance: () => ({ theme: currentWindowTheme, backgroundColor: currentWindowBgHex }),
      onBeforeOAuthLogin: clearOAuthAuthSessionOnly,
      onOAuthLoginSuccess: async () => {
        const activeTabToReload = embeddedWebViewManager?.resetSession() ?? null
        if (embeddedWebSession) {
          await clearEmbeddedWebSession(embeddedWebSession).catch(() => {})
        }
        if (activeTabToReload && embeddedWebViewManager) {
          await embeddedWebViewManager.show({ tab: activeTabToReload }).catch(() => {})
        }
      },
      onOAuthLogout: clearEmbeddedWebOnLogout,
      validate: requireTrainingPage,
      publish: sendToTraining,
      runtimeReadBridge: () => !quitting && runtimeClient && hostStatus.state === 'ready' ? createUtilityRuntimeAgentReadBridge(runtimeClient) : null,
      runtime: voicePttRuntime,
      isActivityActive: () => isActivityStartingOrActive(),
      preferencesStore,
      stopIo: () => { siteSpeech.stop(); cloudVoice.disconnect(); siteVoice.invalidate() },
      onVoiceCloudEvent: (event) => {
        const isError = event.type === 'capture.failed' || event.type === 'asr.error' || event.type === 'request.error' || event.type === 'tts.error'
        desktopLogger.log(isError ? 'warn' : 'info', 'ptt.cloud_event', {
          type: event.type,
          ...(event.utteranceId ? { utteranceId: event.utteranceId } : {}),
          ...(event.runId ? { runId: event.runId } : {}),
          ...(event.provider ? { provider: event.provider } : {}),
          ...(event.model ? { model: event.model } : {}),
          ...(event.code ? { code: event.code } : {}),
          ...(event.textLength !== undefined ? { textLength: event.textLength } : {})
        })
      },
      onVoiceState: (state) => {
        const summary = {
          enabled: state.enabled,
          outputEnabled: state.outputEnabled,
          captureState: state.capture?.state ?? null,
          error: state.error ?? null,
          queueLength: state.queue.length,
          playback: state.playback,
          playbackError: state.playbackError ?? null
        }
        const digest = JSON.stringify(summary)
        if (digest === lastVoiceStateDigest) return
        lastVoiceStateDigest = digest
        desktopLogger.log(summary.error || summary.playbackError ? 'warn' : 'info', 'ptt.voice_state', summary)
      }
    })
  }
  if (desktopAgent) {
    if (desktopCloudConfig.cloudMode === 'official') {
      officialCatalog.connect(desktopAgent.identity, desktopAgent.coreOrigin, desktopAgent.allowLoopback)
    }
    if (desktopCloudConfig.state.capabilities.fitUpload) {
      fitUpload.connect(desktopAgent.identity, desktopAgent.coreOrigin, desktopAgent.allowLoopback)
    }
    if (desktopCloudConfig.cloudMode === 'official') {
      intervalsPush.connect(desktopAgent.identity, desktopAgent.coreOrigin, desktopAgent.allowLoopback)
    }
    if (desktopCloudConfig.state.capabilities.plannedWorkoutsSync) {
      plannedWorkoutsSync.connect(desktopAgent.identity, desktopAgent.coreOrigin, desktopAgent.allowLoopback)
    }
    if (desktopCloudConfig.cloudMode === 'official') {
      todayStatusService.connect(desktopAgent.identity, desktopAgent.coreOrigin, desktopAgent.allowLoopback)
    }
    const isLoopbackOrigin = (origin: string | undefined): boolean => {
      if (!origin) return false
      try {
        const { hostname } = new URL(origin)
        return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1'
      } catch {
        return false
      }
    }
    if (desktopCloudConfig.state.capabilities.squad) {
      const squadOrigin =
        process.env.CYCLESTOP_SQUAD_ORIGIN ??
        (isLoopbackOrigin(desktopAgent.platformOrigin) ? desktopAgent.coreOrigin : desktopAgent.platformOrigin)
      squadService.connect(desktopAgent.identity, squadOrigin, desktopAgent.allowLoopback)
    }
    desktopAgent.identity.subscribe((identityState) => {
      if (desktopCloudConfig.state.capabilities.updateCheck) {
        void updateCheckService.refreshDismissedVersion().catch(() => undefined)
      }
      if (desktopCloudConfig.cloudMode === 'official') {
        if (identityState.status === 'ready') {
          void todayStatusService.refresh().catch(() => undefined)
        } else if (identityState.status === 'unavailable' && identityState.offlineAccountHint) {
          void todayStatusService.get().then(snap => sendToTraining('todayStatus:state', snap)).catch(() => undefined)
        } else {
          const cleared = todayStatusService.clearProjection()
          sendToTraining('todayStatus:state', cleared)
        }
      }
    })
    if (desktopCloudConfig.state.capabilities.embeddedWeb && typeof session?.fromPartition === 'function') {
      const embedSession = session.fromPartition(EMBEDDED_WEB_PARTITION) as unknown as EmbeddedWebSessionLike
      embeddedWebSession = embedSession
      const devOrigins = desktopAgent.allowLoopback
        ? [desktopAgent.platformOrigin, desktopAgent.apiOrigin].filter(
            (origin): origin is string => typeof origin === 'string' && origin.startsWith('http://')
          )
        : []
      detachEmbeddedWebSession = attachEmbeddedWebSession(
        embedSession,
        () => desktopAgent?.getAccessToken?.() ?? Promise.resolve(null),
        {
          webOrigins: desktopAgent.platformOrigin && desktopAgent.platformOrigin.startsWith('https://')
            ? [desktopAgent.platformOrigin]
            : undefined,
          apiOrigins: desktopAgent.apiOrigin && desktopAgent.apiOrigin.startsWith('https://')
            ? [desktopAgent.apiOrigin]
            : undefined,
          devOrigins
        }
      )
    }
  }
  if (!isCsAgentDemo && desktopCloudConfig.state.capabilities.embeddedWeb) {
    embeddedWebViewManager = new EmbeddedWebViewManager({
      platformOrigin: desktopAgent?.platformOrigin ?? process.env.CYCLESTOP_PLATFORM_ORIGIN ?? platformOriginDefault,
      preloadPath: join(__dirname, '../preload/embeddedWeb.cjs'),
      openExternal: (url) => shell.openExternal(url),
      initialTheme: currentWindowTheme,
      initialBackgroundColor: currentWindowBgHex,
      onStatusChange: (status) => sendToTraining('embeddedWeb:status', status)
    })
  }
  await createWindow()
  if (!isCsAgentDemo && !quitting && desktopCloudConfig.state.capabilities.updateCheck) {
    updateCheckService.scheduleStartupCheck()
  }
}).catch((error) => {
  console.error(error)
  app.exit(1)
})

app.on('before-quit', (event) => {
  if (quitReady) return
  event.preventDefault()
  if (quitting) return
  quitting = true
  siteSpeech.stop()
  cloudVoice.disconnect()
  const quitStartedAt = Date.now()
  officialCatalog?.disconnect()
  plannedWorkoutsSync.disconnect()
  todayStatusService.disconnect()
  updateCheckService.stop()
  squadService.leaveBestEffort()
  embeddedWebViewManager?.dispose()
  embeddedWebViewManager = null
  detachEmbeddedWebSession?.()
  detachEmbeddedWebSession = null
  const uploadStopped = fitUpload.stop()
  const intervalsPushStopped = intervalsPush.stop()
  siteVoice.invalidate()
  const archived = activityArchive.fallback(null, 'desktop_quit')
  retireTrainingClient()
  const closeout = Promise.allSettled([
    supervisor.stop({ totalBudgetMs: BEFORE_QUIT_BUDGET_MS.total }),
    Promise.resolve(voicePttRuntime.stop()),
    desktopAgent?.stop(),
    noCloudGuestHost?.stop(),
    archived,
    uploadStopped,
    intervalsPushStopped
  ])
  let closeoutTimer: ReturnType<typeof setTimeout> | null = null
  const boundedCloseout = Promise.race([
    closeout,
    new Promise<null>((resolveTimeout) => {
      closeoutTimer = setTimeout(() => resolveTimeout(null), BEFORE_QUIT_BUDGET_MS.total)
      closeoutTimer.unref?.()
    })
  ])
  void boundedCloseout.then((results) => {
    if (closeoutTimer) {
      clearTimeout(closeoutTimer)
      closeoutTimer = null
    }
    try {
      const elapsedMs = Date.now() - quitStartedAt
      if (results) {
        const [trainer, assistant] = results
        const stopResult = trainer.status === 'fulfilled' ? trainer.value : null
        const facts = stopResult?.facts
        const safe = facts?.safe === true
        const releaseStatus = facts?.release?.status ?? 'unconfirmed'
        const trainerDisconnectConfirmed =
          facts?.shutdown?.trainer_disconnect_confirmed === true
          || facts?.disconnect?.trainer?.success === true
        const processExited = stopResult?.processExited === true
        desktopLogger.log(trainer.status === 'rejected' || !processExited ? 'warn' : 'info', 'before_quit', {
          budgetMs: BEFORE_QUIT_BUDGET_MS.total,
          elapsedMs,
          timedOut: false,
          safe,
          releaseStatus,
          trainerDisconnectConfirmed,
          processExited,
          hardKilled: stopResult?.hardKilled === true,
          ...(trainer.status === 'rejected' ? { trainerError: String(trainer.reason) } : {}),
          ...(assistant.status === 'rejected' ? { assistantError: String(assistant.reason) } : {})
        })
        if (trainer.status === 'rejected') console.error(`safe exit failed: ${trainer.reason}`)
        if (assistant.status === 'rejected') console.error('语音 Runtime 退出失败')
      } else {
        desktopLogger.warn('before_quit', {
          budgetMs: BEFORE_QUIT_BUDGET_MS.total,
          elapsedMs,
          timedOut: true,
          safe: false,
          releaseStatus: 'unconfirmed',
          trainerDisconnectConfirmed: false,
          processExited: false
        })
        console.error(`before-quit closeout exceeded ${BEFORE_QUIT_BUDGET_MS.total}ms budget`)
      }
    } finally {
      quitReady = true
      app.quit()
    }
  })
})

app.on('activate', () => {
  revealTrainingWindow()
})

app.on('window-all-closed', () => {
  if (!quitting) app.quit()
})
