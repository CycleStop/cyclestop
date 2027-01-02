import { InfoTip } from './components/InfoTip'
import { formatIdentityLoginError } from './identityLoginError'
import { resolveDesktopPlatform } from './styles/platform'
import { ActivityIntroOverlay, mountIntroView, type BeginIntro, type IntroLaunch, type LoadingRouteBrief } from './activity/ActivityIntroOverlay'
import {
  buildSceneQualityKey,
  buildShaderWarmKey,
  predictLoadExpectation,
  readLoadingHistoryFromStorage,
  recordStartupTimingHistory,
  writeLoadingHistoryToStorage,
  type LoadingStatusMessage,
  type StageTimingMap
} from '../../shared/loadingProtocol'
import { resolveWorldLoadingComplexity } from './activity/worldSceneRegistry'
import type { ActivityViewMode } from './activity/ActivityViewport'
import { segmentCatalogClient } from './SegmentBrowser'
import type { CatalogSegment, CreateSegmentActivityIntent } from '../../shared/segmentContracts'
import { formatDuration } from './formatDuration'
import type { ControlTiming } from '../../shared/controlTiming'
import { AgentDock } from './AgentPanel'
import type { AssistantDevices } from './assistantDevices'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { HistoryPage } from './components/HistoryPage'
import { buildPendingLocalRides, resolveLocalRideTitle } from './components/workbench/pendingLocalRides'
import { SceneDebugWalkthrough } from './SceneDebugWalkthrough'
import { SettingsModal } from './components/SettingsModal'
import { ftpRangeWarning, ftpSourceLabel, useAccountFacts } from './components/accountFacts'
import { isValidFtp, resolveEffectiveFtp } from '../../shared/effectiveFtp'
import { ASSISTANT_CLIENT_ENABLED } from '../../shared/featureFlags'
import { buildInlineCatalogWorkout } from '../../shared/plannedWorkoutInline'
import type { ActivityTelemetryStore } from './activity/telemetryStore'
import type {
  EmbeddedLaunchWorkoutRequest,
  EmbeddedLocalRideActionPayload,
  EmbeddedNavigateChannelPayload,
  EmbeddedOverlayChannel,
  EmbeddedShellContextPendingRide,
  EmbeddedShellContextSnapshot,
  EmbeddedTopSheetTab,
  EmbeddedWebStatus,
  HistoryPersistError,
  HistorySummary,
  MinimalWindowMode,
  TodayStatusSnapshot,
  UpdateCheckState,
  UpdateDownloadMode
} from '../../shared/contracts'

const DEVICE_HEART_RATE_SVG =
  'data:image/svg+xml,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" fill="none" stroke="#E03A2D" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 27S5 20.2 5 12.2A6.2 6.2 0 0 1 16 8.3a6.2 6.2 0 0 1 11 3.9C27 20.2 16 27 16 27Z"/><path d="M9 15h3.5l1.8-3.5 3 6.5 1.8-3H23"/></svg>'
  )
const DEVICE_TRAINER_SVG =
  'data:image/svg+xml,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" fill="none" stroke="#38BDF8" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="21" r="5"/><circle cx="23" cy="21" r="5"/><path d="M9 21l5-10h5l4 10M14 11l3 10"/></svg>'
  )
import {
  ALPINE_LAKESIDE_ROUTE_IDENTITY,
  SQUAD_START_COUNTDOWN_SECONDS,
  type SquadCountdownPayload,
  type SquadRideStartedPayload,
  type SquadViewSnapshot
} from '../../shared/squadContracts'
import {
  onSquadCountdown,
  onSquadKicked,
  onSquadRideStarted,
  onSquadState,
  onSquadTick,
  squadHostSceneReady,
  squadLeave,
  squadState,
  type DeviceBindings,
  type DeviceIssue,
  type DeviceIssues,
  type DeviceKind,
  type RuntimeDevice,
  type RuntimeStatus,
  type Snapshot,
  type RuntimeHealth,
  type DesktopEndResult,
  type ActivityResult
} from './api'
import { ActivityPage, type ActivitySession } from './ActivityPage'
import { createSquadPeerStore } from './activity/squadPeerStore'
import {
  createLocalPacerController,
  type LocalPacerController,
  type LocalPacerRouteTarget,
  type LocalPacerSpec
} from './activity/localPacerController'
import { computeCountdownRemainingMs, type SquadStartGate } from './activity/SquadStartCountdownOverlay'
import { hasContinuousLoop } from './activity/worldSceneRegistry'
import { defaultWorkoutQuery } from './components/WorkoutFilters'
import { attachGlobalPttShortcuts, type GlobalPttShortcutHandle } from './globalPttShortcut'
import { LocalPttMicController } from './localPttMic'
import { WorkoutThumbnail } from './WorkoutThumbnail'
import { toCatalogWorkoutView, workoutCatalogClient, type CatalogWorkout } from './workoutCatalog'
import { findPairedSegment, restoreActivitySession, shouldRestoreActivity } from './sessionLifecycle'
import {
  applyDesktopTheme,
  getDesktopThemeMode,
  getSystemPrefersDark,
  resolveDesktopTheme,
  setDesktopThemeMode,
  subscribeSystemTheme,
  type DesktopTheme,
  type DesktopThemeMode
} from './styles/theme'
import { resolveSceneVisualId, type SceneBadgeId } from './assets/design-v2/sceneVisualRegistry'
import {
  LeftRailShell,
  NativeTopRightPills,
  resolveHrDotState,
  resolveTrainerDotState,
  TopChromeBar
} from './components/workbench/LeftRailShell'
import { RadialFabD1 } from './components/workbench/RadialFabD1'
import { TopPulseDeviceSheet } from './components/workbench/TopPulseDeviceSheet'
import { formatScanErrorMessage } from './components/workbench/deviceSheetHelpers'
import { AvatarSystemSheet } from './components/workbench/AvatarSystemSheet'
import { NativeHomePage } from './components/workbench/NativeHomePage'
import { NativeCoursePage } from './components/workbench/NativeCoursePage'
import { NativeSegmentsPage } from './components/workbench/NativeSegmentsPage'
import { MedalsWallSheet } from './components/workbench/MedalsWallSheet'
import { LaunchModal } from './components/workbench/LaunchModal'
import { RiderGarageModal } from './components/workbench/RiderGarageModal'
import { AccountNicknameModal } from './components/workbench/AccountNicknameModal'
import { FeedbackModal } from './components/workbench/FeedbackModal'
import { useCoursePlazaFavorites } from './components/workbench/coursePlazaFavorites'
import { aggregateWorkoutHistory } from './components/workbench/coursePlazaModel'
import { RideResultView } from './components/workbench/RideResultView'
import { EmbeddedOfflineFallback } from './components/workbench/EmbeddedOfflineFallback'
import { IconX } from './components/workbench/WorkbenchIcons'
import {
  decideTrainingRefreshOnShow,
  decideTrainingRefreshOnUpload,
  isEmbeddedRefreshShortcut,
  type EmbeddedTarget
} from './components/workbench/embeddedRefresh'
import {
  getEmbeddedWebApi,
  isEmbeddedWorkbenchTab,
  ME_SUBPAGE_ROUTES,
  normalizeWorkbenchTab,
  resolveEmbeddedOverlayOcclusion,
  resolveEmbeddedRightInset,
  resolveWorkbenchChromeLayout,
  WORKBENCH_TABS,
  type CourseSubTab,
  type FeedbackModalPreset,
  type LaunchModalTarget,
  type LocalPacerSelection,
  type MeSubpageRouteKey,
  type PendingLaunchRequest,
  type PrimaryChannelId,
  type SquadLaunchConfig,
  type WorkbenchTab
} from './components/workbench/workbenchTypes'
import { getLocalizedPackName } from '../../shared/openPacks'
import { useOpenPacksHost } from './openPacks/useOpenPacksHost'
import { resolveDesktopRiderPackSelection } from './openPacks/riderPackSelection'
import { AboutCreditsModal } from './components/openPacks/AboutCreditsModal'
import './components/openPacks/openPacks.css'
import './components/workbench/workbench.css'
import './components/workbench/shell6ch.css'

export {
  isEmbeddedWorkbenchTab,
  normalizeWorkbenchTab,
  resolveEmbeddedOverlayOcclusion,
  resolveEmbeddedRightInset,
  resolveWorkbenchChromeLayout,
  WORKBENCH_TABS
}

export function shouldHostReportSceneReady(
  gate: SquadStartGate | null,
  view: { hostUserId: string | null; selfUserId: string | null },
  alreadySent: boolean
): boolean {
  if (!gate || gate.phase !== 'waiting_host_ready' || alreadySent) return false
  return Boolean(view.hostUserId && view.selfUserId && view.hostUserId === view.selfUserId)
}

export function shouldTriggerImmediateSquadGo(
  gate: SquadStartGate | null,
  clockOffsetMs: number,
  nowMs = Date.now()
): boolean {
  if (!gate || gate.phase !== 'countdown') return false
  return computeCountdownRemainingMs(gate.goAtServerMs, clockOffsetMs, nowMs) <= 0
}

export function shouldShowRideResult(params: {
  hasActivitySession: boolean
  terminal: boolean
  hasSquadStartGate: boolean
  hasResultOrUnavailable: boolean
}): boolean {
  return Boolean(
    params.hasActivitySession &&
      params.terminal &&
      !params.hasSquadStartGate &&
      params.hasResultOrUnavailable
  )
}

export function shouldAcceptSquadRideStarted(
  event: Pick<SquadRideStartedPayload, 'roomCode'>,
  view: Pick<SquadViewSnapshot, 'roomCode' | 'connectionState'>
): boolean {
  if (view.connectionState === 'idle' || view.connectionState === 'error') return false
  return view.roomCode === event.roomCode
}

export function shouldAcceptSquadCountdown(
  event: Pick<SquadCountdownPayload, 'roomCode'>,
  gate: SquadStartGate | null,
  view: Pick<SquadViewSnapshot, 'roomCode' | 'connectionState'>,
  hasActivitySession: boolean
): boolean {
  if (!hasActivitySession || !gate) return false
  if (view.connectionState === 'idle' || view.connectionState === 'error') return false
  return view.roomCode === event.roomCode && gate.roomCode === event.roomCode
}

export function shouldTeardownSquadGateOnState(
  gate: SquadStartGate | null,
  view: Pick<SquadViewSnapshot, 'roomCode' | 'connectionState'>
): boolean {
  if (!gate) return false
  return (
    view.connectionState === 'idle' ||
    view.connectionState === 'error' ||
    view.roomCode === null ||
    view.roomCode !== gate.roomCode
  )
}

export function isSquadSessionGuarded(
  view: Pick<SquadViewSnapshot, 'roomCode' | 'roomPhase' | 'connectionState'>,
  gate: SquadStartGate | null
): boolean {
  if (gate) return true
  return Boolean(
    view.roomCode &&
      (view.roomPhase === 'staging' || view.roomPhase === 'launching') &&
      (view.connectionState === 'connected' || view.connectionState === 'reconnecting')
  )
}

export function shouldRenderNativeRadialFab(params: {
  activeTab: WorkbenchTab
  immersiveChrome: boolean
  showResult: boolean
}): boolean {
  if (params.immersiveChrome || params.showResult) return false
  const normalized = normalizeWorkbenchTab(params.activeTab)
  return normalized === 'today' || normalized === 'courses' || normalized === 'segments'
}

export { resolveDesktopPlatform }

export type ProductRuntime = {
  assistant: AssistantDevices
  status: RuntimeStatus
  snapshot: Snapshot | null
  result: ActivityResult | null
  resultReadFailed?: boolean
  devices: RuntimeDevice[]
  bindings: DeviceBindings | null
  deviceIssues: DeviceIssues
  error: string | null
  ready: boolean
  busy: boolean
  health: RuntimeHealth | null
  desktopEnd: DesktopEndResult | null
  endFallbackError?: string | null
  discover(): Promise<void>
  connectDevice(kind: DeviceKind, deviceId: string): Promise<void>
  disconnectDevice(kind: DeviceKind): Promise<void>
  retryClearBinding(kind: DeviceKind): Promise<void>
  retrySaveBinding(kind: DeviceKind): Promise<void>
  startSegment(intent: CreateSegmentActivityIntent): Promise<void>
  enterSegment(): Promise<void>
  setTrainerDifficulty(percent: number): Promise<void>
  startWorkout(
    workout: CatalogWorkout,
    setup: { accountScopeEpoch: number; ftp: number; intensity: number; mode: 'ERG' | 'FREE_RIDE' }
  ): Promise<void>
  setIntensity(percent: number, timing?: ControlTiming): Promise<void>
  setMode(mode: 'erg' | 'free_ride' | 'sim', timing?: ControlTiming): Promise<void>
  pause(): Promise<void>
  resume(): Promise<void>
  skip(): Promise<void>
  end(): Promise<void>
}

function connectionLabel(value: string | undefined) {
  if (value === 'connected') return '已连接'
  return '未连接'
}

function orderedDevices(devices: RuntimeDevice[], kind: DeviceKind, bindings: DeviceBindings | null) {
  const binding = bindings?.[kind]
  return devices
    .filter(device => device.kind === kind)
    .sort((left, right) => Number(right.id === binding?.id) - Number(left.id === binding?.id))
}

function deviceIssueLabel(issue: DeviceIssue): string | null {
  if (issue === 'clear_failed') return '自动连接记录清理失败'
  if (issue === 'save_failed') return '自动连接未保存'
  if (issue === 'disconnect_failed') return '断开连接失败'
  if (issue === 'connect_failed') return '连接失败'
  return null
}

export function DeviceManagementModal({
  runtime,
  onClose,
  scanRequested,
  onDiscover,
  inline = false
}: {
  runtime: ProductRuntime
  onClose(): void
  scanRequested: boolean
  onDiscover(): void
  inline?: boolean
}) {
  const [confirmDisconnect, setConfirmDisconnect] = useState<DeviceKind | null>(null)
  const scan = runtime.snapshot?.devices.scan
  const scanning = scanRequested && scan?.status === 'scanning'
  const scanFailed = scanRequested && scan?.status === 'failed'
  const blocked = Boolean(runtime.snapshot?.activity && runtime.snapshot.activity.state !== 'ended' && !runtime.desktopEnd)
  const sections: Array<{ kind: DeviceKind; title: string; image: string }> = [
    { kind: 'trainer', title: '骑行台', image: DEVICE_TRAINER_SVG },
    { kind: 'heart_rate', title: '心率设备', image: DEVICE_HEART_RATE_SVG }
  ]
  return (
    <div className={inline ? 'device-page' : 'device-modal-backdrop'}>
      <section className="device-discovery-modal" role={inline ? undefined : 'dialog'} aria-modal={inline ? undefined : true} aria-label="设备管理">
        <header>
          {!inline && <button type="button" className="device-modal-close" onClick={onClose} aria-label="关闭设备管理">×</button>}
          <h2>设备管理</h2>
          <p className={scanning ? 'is-scanning' : ''}><i aria-hidden="true" />{
            scanning
              ? '正在查找附近的骑行台与心率设备'
              : scanFailed
                ? '设备扫描失败'
                : scanRequested
                  ? '设备扫描已完成'
                  : '查看连接状态或发现附近设备'
          }</p>
        </header>
        <div className="device-results-scroll">
          {sections.map(section => {
            const projection = section.kind === 'trainer'
              ? runtime.snapshot?.devices.trainer
              : runtime.snapshot?.devices.heart_rate
            const retainedBinding = runtime.bindings?.[section.kind] ?? null
            const issue = runtime.deviceIssues[section.kind]
            const connected = projection?.connection === 'connected' && Boolean(projection.id)
            const disconnectRecovery = issue === 'disconnect_failed'
            const hasCurrentDevice = (
              Boolean(projection?.id) && projection?.connection !== 'disconnected'
            ) || disconnectRecovery
            const devices = hasCurrentDevice
              ? []
              : orderedDevices(runtime.devices, section.kind, runtime.bindings)
            const issueLabel = deviceIssueLabel(issue)
            const operationBlocked = blocked || runtime.busy
            return (
              <section className="device-result-section" data-device-kind={section.kind} key={section.kind}>
                <h3>{section.title}</h3>
                {hasCurrentDevice && (
                  <article className="device-result-row device-result-row--current">
                    <img src={section.image} alt="" />
                    <div>
                      <strong>{
                        projection?.label
                        ?? projection?.id
                        ?? retainedBinding?.label
                        ?? `${section.title}（断开未确认）`
                      }</strong>
                      {runtime.bindings?.[section.kind]?.id === projection?.id && <small>自动连接</small>}
                    </div>
                    <span className={`device-result-state${connected ? ' is-connected' : ''}`}><i aria-hidden="true" />{
                      issue === 'disconnect_failed' ? '断开失败' : connected ? '已连接' : '状态变更中'
                    }</span>
                    <button
                      type="button"
                      disabled={operationBlocked}
                      onClick={() => {
                        if (confirmDisconnect !== section.kind) {
                          setConfirmDisconnect(section.kind)
                          return
                        }
                        setConfirmDisconnect(null)
                        void runtime.disconnectDevice(section.kind).catch(() => undefined)
                      }}
                    >
                      {confirmDisconnect === section.kind
                        ? issue === 'disconnect_failed' ? '确认重试' : '确认断开'
                        : issue === 'disconnect_failed' ? '重试断开' : '断开连接'}
                    </button>
                  </article>
                )}
                {!hasCurrentDevice && scanRequested && devices.map(device => {
                  const connecting = projection?.operation?.status === 'connecting' && projection.operation.device_id === device.id
                  const previous = runtime.bindings?.[section.kind]?.id === device.id
                  return (
                    <article className="device-result-row" key={`${section.kind}:${device.id}`}>
                      <img src={section.image} alt="" />
                      <div>
                        <strong>{device.label}</strong>
                        {previous && <small>上次连接</small>}
                      </div>
                      <span className="device-result-state"><i aria-hidden="true" />{connecting ? '连接中' : '可连接'}</span>
                      <button
                        type="button"
                        disabled={operationBlocked || connecting || issue === 'clear_failed'}
                        onClick={() => void runtime.connectDevice(section.kind, device.id).catch(() => undefined)}
                      >
                        {connecting ? '连接中…' : '连接'}
                      </button>
                    </article>
                  )
                })}
                {!hasCurrentDevice && issueLabel && (
                  <div className={`device-binding-issue device-binding-issue--${issue}`} role="status">
                    <span>{issueLabel}</span>
                    {issue === 'clear_failed' && (
                      <button type="button" disabled={operationBlocked} onClick={() => void runtime.retryClearBinding(section.kind).catch(() => undefined)}>
                        重试清理
                      </button>
                    )}
                    {issue === 'save_failed' && (
                      <button type="button" disabled={operationBlocked} onClick={() => void runtime.retrySaveBinding(section.kind).catch(() => undefined)}>
                        重试保存
                      </button>
                    )}
                  </div>
                )}
                {hasCurrentDevice && issueLabel && (
                  <div className={`device-binding-issue device-binding-issue--${issue}`} role="status">
                    <span>{issueLabel}</span>
                    {issue === 'save_failed' && (
                      <button type="button" disabled={operationBlocked} onClick={() => void runtime.retrySaveBinding(section.kind).catch(() => undefined)}>
                        重试保存
                      </button>
                    )}
                  </div>
                )}
                {!hasCurrentDevice && !scanRequested && issue !== 'clear_failed' && (
                  <button className="device-kind-discover" type="button" disabled={operationBlocked} onClick={onDiscover}>
                    发现设备
                  </button>
                )}
                {!hasCurrentDevice && scanRequested && !scanning && devices.length === 0 && issue !== 'clear_failed' && (
                  <p className="device-result-empty">未发现设备</p>
                )}
                {!hasCurrentDevice && scanning && devices.length === 0 && (
                  <div className="device-result-skeleton" aria-hidden="true">
                    <img src={section.image} alt="" />
                  </div>
                )}
                {!hasCurrentDevice && scanRequested && !scanning && issue !== 'clear_failed' && (
                  <button className="device-kind-discover" type="button" disabled={operationBlocked} onClick={onDiscover}>
                    重新发现
                  </button>
                )}
              </section>
            )
          })}
          {ASSISTANT_CLIENT_ENABLED && <VoiceDeviceResults assistant={runtime.assistant} blocked={blocked} />}
        </div>
        <footer>
          <button type="button" disabled={blocked || !runtime.ready || runtime.busy || scanning} onClick={onDiscover}>发现附近设备</button>
          <span>{scanning
            ? `正在扫描 · 最长 ${runtime.health?.scan_window_seconds ?? 15} 秒`
            : '已连接设备与自动连接记录分别管理'}</span>
        </footer>
      </section>
    </div>
  )
}

export function VoiceDeviceResults({ assistant, blocked }: { assistant: AssistantDevices; blocked: boolean }) {
  const { status } = assistant
  const devices = [...assistant.devices]
  if (status.state === 'connected' && status.id && status.label && !devices.some(device => device.id === status.id)) {
    devices.push({ id: status.id, label: status.label })
  }
  const previousId = assistant.binding?.id
  devices.sort((left, right) => Number(right.id === previousId) - Number(left.id === previousId))
  const actionBlocked = blocked || Boolean(assistant.operation) || status.state === 'connecting'
  const error = assistant.error ?? (status.state === 'error' ? status.error || '语音外设连接异常' : null)

  return (
    <section className="device-result-section">
      <h3>本地语音输入</h3>
      {devices.map(device => {
        const connected = status.state === 'connected' && status.id === device.id
        const connecting = (status.state === 'connecting' && status.id === device.id)
          || (assistant.operation?.kind === 'connect' && assistant.operation.id === device.id)
        const disconnecting = connected && assistant.operation?.kind === 'disconnect'
        let label = '可连接'
        if (connecting) label = '连接中'
        else if (disconnecting) label = '断开中'
        else if (connected) label = status.voiceActive ? '已激活' : '已连接'
        return (
          <article className="device-result-row device-result-row--voice" key={device.id}>
            <div>
              <strong>{device.label}</strong>
              {device.id === previousId && <small>上次连接</small>}
            </div>
            <span className={`device-result-state${connected ? ' is-connected' : ''}`}><i aria-hidden="true" />{label}</span>
            <button
              type="button"
              disabled={actionBlocked || (status.state === 'connected' && !connected)}
              onClick={() => void (connected ? assistant.disconnect() : assistant.connect(device.id))}
            >{connected ? '断开' : '连接'}</button>
          </article>
        )
      })}
      {devices.length === 0 && (
        <p className="device-result-empty">
          {assistant.scanStatus === 'scanning' ? '搜索中' : assistant.scanStatus === 'failed' ? '语音外设扫描失败' : '未发现设备'}
        </p>
      )}
      {error && <p className="device-result-error" role="status">{error}</p>}
    </section>
  )
}

function Stepper({
  label,
  value,
  unit,
  onDecrease,
  onIncrease
}: {
  label: string
  value: number
  unit: string
  onDecrease(): void
  onIncrease(): void
}) {
  return (
    <div className="setup-row">
      <div className="setup-row__label">
        <strong>{label}</strong>
        <InfoTip label={`${label}说明`}>按百分比整体缩放当前课程的目标功率（50%–125%），骑行过程中可随时微调。</InfoTip>
      </div>
      <div className="stepper" role="group" aria-label={label}>
        <button type="button" onClick={onDecrease} aria-label={`降低${label}`}>−</button>
        <output aria-live="polite">{value} {unit}</output>
        <button type="button" onClick={onIncrease} aria-label={`提高${label}`}>＋</button>
      </div>
    </div>
  )
}

export function WorkoutDrawer({
  workout,
  ftp,
  ftpOverride,
  ftpOutOfRange,
  intensity,
  mode,
  runtime,
  onClose,
  onFtpChange,
  onIntensityChange,
  onModeChange,
  scenePicking,
  sceneName,
  onScenePickerChange,
  sceneSaveFailed,
  catalogNotice,
  onRefresh,
  onStart
}: {
  workout: CatalogWorkout
  ftp: ReturnType<typeof resolveEffectiveFtp>
  ftpOverride: string
  ftpOutOfRange: boolean
  intensity: number
  mode: 'ERG' | 'FREE_RIDE'
  runtime: ProductRuntime
  onClose(): void
  onFtpChange(value: string): void
  onIntensityChange(value: number): void
  onModeChange(value: 'ERG' | 'FREE_RIDE'): void
  scenePicking: boolean
  sceneName: string
  onScenePickerChange(open: boolean): void
  sceneSaveFailed?: boolean
  catalogNotice: 'stale' | 'removed' | 'confirm' | 'failed' | null
  onRefresh(): void
  onStart(): void
}) {
  const trainerReady = runtime.snapshot?.devices.trainer_connection === 'connected'
  const hrReady = runtime.snapshot?.devices.hr_connection === 'connected'
  const invalidFtp = ftpOverride !== '' && !isValidFtp(Number(ftpOverride))
  const active = runtime.snapshot?.activity && runtime.snapshot.activity.state !== 'ended'
  const canPickScene = !invalidFtp && !active && catalogNotice !== 'removed' && catalogNotice !== 'failed'
  const canStart = trainerReady && runtime.ready && !runtime.busy && canPickScene
  const back = useRef<HTMLButtonElement>(null)
  const cta = useRef<HTMLButtonElement>(null)
  const wasPicking = useRef(false)
  useLayoutEffect(() => {
    if (scenePicking) back.current?.focus()
    else if (wasPicking.current) cta.current?.focus()
    wasPicking.current = scenePicking
  }, [scenePicking])
  return (
    <aside className={`workout-drawer course-drawer${scenePicking ? ' workout-drawer--scene-picker' : ''}`} aria-label="课程设置">
      {scenePicking && <button ref={back} className="drawer-back" type="button" onClick={() => onScenePickerChange(false)}>← 返回课程</button>}
      {catalogNotice && <div className="catalog-notice" role="status">
        {catalogNotice === 'removed' ? '该课程已下线，请选择其他课程。' :
          catalogNotice === 'confirm' ? '已加载课程新版本，请确认设置后开始。' :
          catalogNotice === 'failed' ? '暂时无法加载课程，请重试。' : '该课程已有新版本，点击刷新加载。'}
        {(catalogNotice === 'stale' || catalogNotice === 'failed') &&
          <button type="button" onClick={onRefresh}>刷新课程</button>}
      </div>}
      <header className="drawer-header">
        <div>
          <h2>{workout.name}</h2>
          <span>{workout.keyStructure}</span>
        </div>
        {!scenePicking && <button type="button" onClick={onClose} aria-label="关闭课程设置">×</button>}
      </header>
      <WorkoutThumbnail workout={workout} className="drawer-chart" />
      <div className="drawer-summary" aria-label="训练摘要">
        <span><i aria-hidden="true">◷</i>{formatDuration(workout.metrics.durationSeconds)}</span>
        <span><i aria-hidden="true">◎</i>负荷 {workout.metrics.trainingLoad}</span>
        <span><i aria-hidden="true">⌁</i>{workout.workoutFocus[0] === 'THRESHOLD' ? '阈值' : workout.profile}</span>
      </div>
      <section className="training-setup">
        <h3>训练设置</h3>
        <div className="setup-row">
          <label className="setup-row__label" htmlFor="session-ftp"><strong>基准 FTP</strong><small>{ftpSourceLabel[ftp.source]} · {ftp.watts} W</small></label>
          <div className="ftp-override"><input id="session-ftp" type="number" min="100" max="500" step="1" placeholder={String(ftp.watts)} value={ftpOverride} aria-invalid={invalidFtp} onChange={event => onFtpChange(event.target.value)} />
          {ftpOverride && <button type="button" onClick={() => onFtpChange('')}>恢复默认</button>}</div>
        </div>
        {invalidFtp && <small role="status">请输入 100–500 W 的整数。</small>}
        {ftpOutOfRange && <small role="status">{ftpRangeWarning(ftp.source)}</small>}
        <Stepper label="训练强度" value={intensity} unit="%" onDecrease={() => onIntensityChange(Math.max(50, intensity - 1))} onIncrease={() => onIntensityChange(Math.min(125, intensity + 1))} />
        <div className="setup-row setup-row--mode">
          <div className="setup-row__label"><strong>控制模式</strong><InfoTip label="控制模式说明">ERG 模式按课程目标功率自动控阻；Free Ride 解除功率锁定，可自由变速控功率。</InfoTip></div>
          <div className="mode-switch" role="group" aria-label="Control Mode">
            <button type="button" aria-pressed={mode === 'ERG'} onClick={() => onModeChange('ERG')}>ERG</button>
            <button type="button" aria-pressed={mode === 'FREE_RIDE'} onClick={() => onModeChange('FREE_RIDE')}>Free Ride</button>
          </div>
        </div>
        {scenePicking && <div className="setup-row">
          <div className="setup-row__label"><strong>骑行场景</strong><InfoTip label="骑行场景说明">选择课程骑行时的 3D 伴随场景，仅影响画面风景，不改变 ERG/Free Ride 控阻与计时。</InfoTip></div>
          <span className="selected-scene-name" title={sceneName}>{sceneName}</span>
        </div>}
        {scenePicking && sceneSaveFailed && <small role="status">场景偏好未保存。</small>}
      </section>
      <section className="drawer-devices" aria-label="设备就绪状态">
        <div><span aria-hidden="true">♟</span><strong>骑行台</strong><em><i className={trainerReady ? 'is-ready' : ''} />{trainerReady ? '已连接' : '未连接'}</em></div>
        <div><span aria-hidden="true">♡</span><strong>心率</strong><em><i className={hrReady ? 'is-ready' : ''} />{hrReady ? '已连接' : '未连接'}</em></div>
      </section>
      <button ref={cta} className="start-workout" type="button" disabled={scenePicking ? !canStart : !canPickScene}
        onClick={scenePicking ? onStart : () => onScenePickerChange(true)}>
        {!scenePicking ? '选择场景' : runtime.busy ? 'Runtime 处理中…' : trainerReady ? '开始训练' : '连接骑行台后开始'}
      </button>
    </aside>
  )
}

export default function App({
  runtime,
  telemetryStore,
  persistError
}: {
  runtime: ProductRuntime
  telemetryStore: ActivityTelemetryStore
  persistError: HistoryPersistError | null
}) {
  const [activeTab, setActiveTab] = useState<PrimaryChannelId | 'me'>('today')
  const [returnChannelBeforeMe, setReturnChannelBeforeMe] = useState<PrimaryChannelId>('today')
  const [embeddedSubPath, setEmbeddedSubPath] = useState<string | undefined>(undefined)
  const [themeMode, setThemeMode] = useState<DesktopThemeMode>(() => getDesktopThemeMode())
  const [systemPrefersDark, setSystemPrefersDark] = useState<boolean>(() => getSystemPrefersDark())
  const theme: DesktopTheme = useMemo(
    () => resolveDesktopTheme(themeMode, systemPrefersDark),
    [themeMode, systemPrefersDark]
  )
  useEffect(() => {
    return subscribeSystemTheme(setSystemPrefersDark)
  }, [])
  useEffect(() => {
    applyDesktopTheme(theme)
  }, [theme])
  const [online, setOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine))
  const [embeddedStatus, setEmbeddedStatus] = useState<EmbeddedWebStatus>({ state: 'idle', tab: null })
  const [embeddedFreezeFrame, setEmbeddedFreezeFrame] = useState<string | null>(null)
  const [embeddedFreezeActive, setEmbeddedFreezeActive] = useState(false)
  const [embeddedWebOverlays, setEmbeddedWebOverlays] = useState<Record<EmbeddedOverlayChannel, boolean>>({
    calendar: false,
    activities: false,
    performance: false,
    me: false
  })
  const [todayStatus, setTodayStatus] = useState<TodayStatusSnapshot | null>(null)

  const [launchModal, setLaunchModal] = useState<LaunchModalTarget | null>(null)
  const [activePlannedWorkoutId, setActivePlannedWorkoutId] = useState<string | null>(null)
  const [topSheetTab, setTopSheetTab] = useState<EmbeddedTopSheetTab | null>(null)
  const topSheetOpen = topSheetTab !== null
  const [pendingLaunch, setPendingLaunch] = useState<PendingLaunchRequest | null>(null)
  const [deviceScanRequested, setDeviceScanRequested] = useState(false)
  const [deviceScanError, setDeviceScanError] = useState<string | null>(null)
  const [avatarSheetOpen, setAvatarSheetOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [liveGraphicsRuntime, setLiveGraphicsRuntime] = useState<import('../../shared/contracts').GraphicsRuntimeSnapshot | null>(null)
  const [riderGarageOpen, setRiderGarageOpen] = useState(false)
  const [aboutCreditsOpen, setAboutCreditsOpen] = useState(false)
  const [nicknameModalOpen, setNicknameModalOpen] = useState(false)
  const [feedbackModalPreset, setFeedbackModalPreset] = useState<FeedbackModalPreset | null>(null)
  const feedbackModalOpen = feedbackModalPreset !== null
  const [settingsFocusUpdates, setSettingsFocusUpdates] = useState(false)
  const [updateState, setUpdateState] = useState<UpdateCheckState | null>(null)
  const [cloudState, setCloudState] = useState<import('../../shared/contracts').DesktopCloudState | null>(null)
  useEffect(() => {
    let active = true
    const api = typeof window !== 'undefined' ? window.cycleStopDesktop : undefined
    void api?.cloudConfigState?.().then(state => {
      if (active && state) setCloudState(state)
    }).catch(() => undefined)
    return () => { active = false }
  }, [])
  const [localHistoryOpen, setLocalHistoryOpen] = useState(false)
  const [activeLocalPacer, setActiveLocalPacer] = useState<LocalPacerSelection | null>(null)
  const [squadStartGate, setSquadStartGate] = useState<SquadStartGate | null>(null)
  const [squadToast, setSquadToast] = useState<string | null>(null)
  const [peerStore] = useState(() => createSquadPeerStore())
  const [planRefreshToken, setPlanRefreshToken] = useState(0)
  const [homeQuickDrawerOpen, setHomeQuickDrawerOpen] = useState(false)
  const [medalsSheetOpen, setMedalsSheetOpen] = useState(false)
  const [pendingGuardedExit, setPendingGuardedExit] = useState<{
    afterConfirm: () => void
  } | null>(null)

  const peerVersionRef = useRef(0)
  useSyncExternalStore(
    onStoreChange =>
      peerStore.subscribeThrottled(() => {
        peerVersionRef.current += 1
        onStoreChange()
      }, 100),
    () => peerVersionRef.current,
    () => peerVersionRef.current
  )
  const squadView = peerStore.readSquadView()
  const inStagingRoom = Boolean(
    squadView.roomCode &&
      (squadView.roomPhase === 'staging' || squadView.roomPhase === 'launching') &&
      (squadView.connectionState === 'connected' || squadView.connectionState === 'reconnecting')
  )
  const isInGuardedSquadSession = isSquadSessionGuarded(squadView, squadStartGate)

  const [segments, setSegments] = useState<CatalogSegment[]>([])
  const [localHistory, setLocalHistory] = useState<HistorySummary[]>([])
  const [localPendingRides, setLocalPendingRides] = useState<EmbeddedShellContextPendingRide[]>([])
  const localHistoryRef = useRef<HistorySummary[]>(localHistory)
  localHistoryRef.current = localHistory
  const localPendingRidesRef = useRef<EmbeddedShellContextPendingRide[]>(localPendingRides)
  localPendingRidesRef.current = localPendingRides
  const [pendingUploadCount, setPendingUploadCount] = useState(0)

  const squadLaunchConfigRef = useRef<SquadLaunchConfig | null>(null)
  const squadStartGateRef = useRef<SquadStartGate | null>(null)
  squadStartGateRef.current = squadStartGate
  const squadGateSeqRef = useRef(0)
  const sceneReadyDuringGateRef = useRef(false)
  const hostSceneReadySentRef = useRef(false)
  const squadGoTriggeredRef = useRef(false)
  const pacerControllerRef = useRef<LocalPacerController | null>(null)
  const squadToastTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const segmentsRef = useRef(segments)
  segmentsRef.current = segments

  const showSquadToast = useCallback((message: string) => {
    clearTimeout(squadToastTimerRef.current)
    setSquadToast(message)
    squadToastTimerRef.current = setTimeout(() => setSquadToast(null), 4200)
  }, [])
  useEffect(() => () => clearTimeout(squadToastTimerRef.current), [])

  const triggerIdentityLogin = useCallback(() => {
    const loginFn = window.cycleStopDesktop?.identityLogin
    if (!loginFn) {
      showSquadToast('当前环境未启用云端登录')
      return
    }
    void loginFn().catch(err => {
      const message = formatIdentityLoginError(err)
      if (message) {
        showSquadToast(message)
      }
    })
  }, [showSquadToast])

  const [intro, setIntro] = useState<IntroLaunch | null>(null)
  const [minimalEnterSignal, setMinimalEnterSignal] = useState(0)
  const introMetaRef = useRef<{ worldId: string; qualityKey: string; warmKey: string } | null>(null)
  const loadingPrefsRef = useRef<{ preset: string; effectiveEngine: string }>({
    preset: 'auto',
    effectiveEngine: 'webgpu'
  })
  const closeIntro = useCallback(() => setIntro(null), [])
  const launchIntro: BeginIntro = useCallback(presentation => {
    const seg = presentation.segment as CatalogSegment | null
    const worldId = seg?.worldBinding?.worldId ?? seg?.id ?? 'alpine-lakeside'
    const presetKey = loadingPrefsRef.current.preset
    const gpuTier = loadingPrefsRef.current.effectiveEngine
    const warmKey = buildShaderWarmKey({
      appBuild: '0.9.0',
      osVersion: resolveDesktopPlatform(),
      gpuTier,
      worldId,
      qualityKey: presetKey
    })
    const sceneQualityKey = buildSceneQualityKey(worldId, presetKey)
    const history = readLoadingHistoryFromStorage()
    const cacheWarmth: 'cold' | 'warm' = history.warmKeys.includes(warmKey) ? 'warm' : 'cold'
    const hasHeavyVisuals = presetKey === 'high' || presetKey === 'auto'
    const sceneComplexity = resolveWorldLoadingComplexity(worldId, {
      totalTrackMeters: seg?.trackBounds?.totalTrackMeters,
      hasHeavyVisuals
    })
    const expectation =
      presentation.expectation ??
      predictLoadExpectation({
        sceneComplexity,
        cacheWarmth,
        isMobile: false,
        hasHeavyVisuals,
        emaStartupMs: history.emaBySceneKey[sceneQualityKey] ?? null
      })
    const routeBrief: LoadingRouteBrief | null = presentation.routeBrief ?? (seg
      ? {
          distanceText:
            seg.metrics?.distanceMeters
              ? `${(seg.metrics.distanceMeters / 1000).toFixed(1)} km`
              : undefined,
          elevationGainText:
            seg.metrics?.totalAscentMeters !== undefined
              ? `${Math.round(seg.metrics.totalAscentMeters)} m`
              : undefined,
          avgGradeText:
            seg.metrics?.avgGradePercent !== undefined
              ? `${seg.metrics.avgGradePercent.toFixed(1)}%`
              : undefined
        }
      : null)
    introMetaRef.current = { worldId, qualityKey: presetKey, warmKey }
    const enrichedPresentation = {
      ...presentation,
      expectation,
      routeBrief
    }
    setIntro({ presentation: enrichedPresentation, activityMounted: false, sceneReady: false, loadingStatus: null })
    return () => setIntro(current => (current?.presentation === enrichedPresentation ? null : current))
  }, [])
  useEffect(() => {
    telemetryStore.setSceneLoading(Boolean(intro && !intro.sceneReady))
    return () => {
      telemetryStore.setSceneLoading(false)
    }
  }, [intro, telemetryStore])
  const handleSceneLoadingStatus = useCallback((loadingStatus: LoadingStatusMessage) => {
    setIntro(current => (current ? { ...current, loadingStatus } : current))
  }, [])
  const handleSceneStageTimings = useCallback((_timings: StageTimingMap, totalMs: number) => {
    const meta = introMetaRef.current
    if (!meta) return
    const current = readLoadingHistoryFromStorage()
    const updated = recordStartupTimingHistory(current, {
      warmKey: meta.warmKey,
      sceneQualityKey: buildSceneQualityKey(meta.worldId, meta.qualityKey),
      startupMs: totalMs
    })
    writeLoadingHistoryToStorage(updated)
  }, [])
  const handleLoadingSwitchToMinimal = useCallback(() => {
    setMinimalEnterSignal(v => v + 1)
    setIntro(null)
  }, [])
  const executeSquadGoRef = useRef<() => Promise<void>>(async () => undefined)
  const handleGateSceneReady = useCallback(() => {
    sceneReadyDuringGateRef.current = true
    const gate = squadStartGateRef.current
    if (!gate) return
    const view = peerStore.readSquadView()
    if (shouldHostReportSceneReady(gate, view, hostSceneReadySentRef.current)) {
      hostSceneReadySentRef.current = true
      void squadHostSceneReady().catch(() => undefined)
    } else if (shouldTriggerImmediateSquadGo(gate, peerStore.readClockOffsetMs())) {
      void executeSquadGoRef.current()
    }
  }, [peerStore])
  const activityViewMounted = useCallback((view: ActivityViewMode) => {
    setIntro(current => mountIntroView(current, view))
    if (view === '2d' && squadStartGateRef.current) {
      handleGateSceneReady()
    }
  }, [handleGateSceneReady])
  const sceneBecameReady = useCallback(() => {
    setIntro(current => current && { ...current, sceneReady: true })
    if (squadStartGateRef.current) {
      handleGateSceneReady()
    }
  }, [handleGateSceneReady])

  const [activitySession, setActivitySession] = useState<ActivitySession | null>(null)
  const [dismissedEndedSessionId, setDismissedEndedSessionId] = useState<string | null>(null)
  const [restoreAttempt, setRestoreAttempt] = useState(0)
  const loadDebugSegments = useCallback(() => segmentCatalogClient.query({}), [])
  const [debugScene, setDebugScene] = useState<{ segment: CatalogSegment | null; atmosphereId?: string | null } | null>(null)
  const account = useAccountFacts()
  loadingPrefsRef.current = {
    preset: account.preferences.graphics?.preset ?? account.preferences.qualityPreset ?? 'auto',
    effectiveEngine: account.preferences.graphicsRuntime?.effectiveEngine ?? 'webgpu'
  }
  const { favoriteIds, toggleFavorite } = useCoursePlazaFavorites(account)
  const platform = resolveDesktopPlatform()
  const [leading, setLeading] = useState<HTMLDivElement | null>(null)
  const [trailing, setTrailing] = useState<HTMLDivElement | null>(null)
  const [agentVoiceEnabled, setAgentVoiceEnabled] = useState(false)
  const [pttListening, setPttListening] = useState(false)
  const pttMicRef = useRef<LocalPttMicController | null>(null)
  const pttSubmissionStartedRef = useRef(false)
  const globalPttHandleRef = useRef<GlobalPttShortcutHandle | null>(null)
  const trainingEmbeddedNeedsRefreshRef = useRef(false)
  const lastEmbeddedTargetRef = useRef<EmbeddedTarget | null>(null)
  const embeddedStatusRef = useRef<EmbeddedWebStatus>(embeddedStatus)
  embeddedStatusRef.current = embeddedStatus
  const handledUploadCloudIdsRef = useRef<Set<string>>(new Set())
  const embedUploadContextRef = useRef<{
    activeTab: WorkbenchTab
    online: boolean
    embeddedBlocked: boolean
    embeddedStatus: EmbeddedWebStatus
  }>({
    activeTab,
    online,
    embeddedBlocked: false,
    embeddedStatus
  })

  // Online / offline listeners
  useEffect(() => {
    const syncOnline = () => setOnline(navigator.onLine)
    window.addEventListener('online', syncOnline)
    window.addEventListener('offline', syncOnline)
    return () => {
      window.removeEventListener('online', syncOnline)
      window.removeEventListener('offline', syncOnline)
    }
  }, [])

  // Subscribe to main-process lightweight update check state
  useEffect(() => {
    let active = true
    const api = typeof window !== 'undefined' ? window.cycleStopDesktop : undefined
    if (!api) return
    void api.updateGetState?.()
      .then(next => {
        if (active) setUpdateState(next)
      })
      .catch(() => undefined)
    const unsubscribe = api.onUpdateState?.(next => {
      if (active) setUpdateState(next)
    })
    return () => {
      active = false
      unsubscribe?.()
    }
  }, [])

  const handleCheckUpdate = useCallback(async () => {
    const api = typeof window !== 'undefined' ? window.cycleStopDesktop : undefined
    if (!api?.updateCheckNow) return
    const next = await api.updateCheckNow()
    setUpdateState(next)
  }, [])

  const handleDismissUpdate = useCallback(async (version: string) => {
    const api = typeof window !== 'undefined' ? window.cycleStopDesktop : undefined
    if (!api?.updateDismissVersion) return
    const next = await api.updateDismissVersion(version)
    setUpdateState(next)
  }, [])

  const handleOpenUpdateDownload = useCallback(async (mode: UpdateDownloadMode) => {
    const api = typeof window !== 'undefined' ? window.cycleStopDesktop : undefined
    if (!api?.updateOpenDownload) return
    await api.updateOpenDownload(mode)
  }, [])

  // Load real built-in segments (10 worlds / 23 segments)
  useEffect(() => {
    let active = true
    void segmentCatalogClient
      .query({})
      .then(items => {
        if (active) setSegments(items)
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [])

  // Window & embedded web theme synchronization runs right after openPacks resolves activeSkinWindowBg.

  // Subscribe to main-process TodayStatusService (0 backend changes)
  useEffect(() => {
    let active = true
    const api = typeof window !== 'undefined' ? window.cycleStopDesktop : undefined
    if (!api) return
    void api.todayStatusGet?.()
      .then(next => {
        if (active) setTodayStatus(next)
      })
      .catch(() => undefined)
    const stopToday = api.onTodayStatus?.(next => {
      if (active) setTodayStatus(next)
    })
    return () => {
      active = false
      stopToday?.()
    }
  }, [account.scope])

  const handleRefreshTodayStatus = useCallback(() => {
    void window.cycleStopDesktop?.todayStatusRefresh?.().then(next => {
      if (next) setTodayStatus(next)
    }).catch(() => undefined)
  }, [])

  // Preload intro assets when visiting courses or segments (official mode only)
  useEffect(() => {
    if (import.meta.env.CYCLESTOP_PACK_MODE === 'demo') return
    if (activeTab === 'courses' || activeTab === 'segments') {
      void import('./activity/introAssetCache').then(m => m.loadIntroAssets()).catch(() => {})
    }
  }, [activeTab])

  // Load real local ride history & pending FIT upload queue count
  const refreshLocalHistory = useCallback(() => {
    const api = typeof window !== 'undefined' ? window.cycleStopDesktop : undefined
    if (!api?.historyList) return
    void api
      .historyList()
      .then(async page => {
        setLocalHistory(page.items)
        if (!api.historyUploadStatus) return
        const checks = await Promise.all(
          page.items.slice(0, 25).map(async item => {
            const [uploadState, fitStatus] = await Promise.all([
              api.historyUploadStatus(item.activityId).catch(() => null),
              api.historyFitStatus?.(item.activityId).catch(() => null) ?? Promise.resolve(null)
            ])
            const needsDetail =
              Boolean(fitStatus?.available) &&
              Boolean(
                uploadState &&
                  (uploadState.status === 'not_uploaded' ||
                    uploadState.status === 'uploading' ||
                    uploadState.status === 'failed')
              )
            const detail = needsDetail
              ? (await api.historyGet?.(item.activityId).catch(() => null)) ?? null
              : null
            return { item, uploadState, fitStatus, detail }
          })
        )
        const pending = buildPendingLocalRides(checks)
        setLocalPendingRides(pending)
        setPendingUploadCount(pending.length)
      })
      .catch(() => undefined)
  }, [])

  const handleFitUploaded = useCallback((cloudActivityId: string) => {
    if (!cloudActivityId) return
    const handled = handledUploadCloudIdsRef.current
    if (handled.has(cloudActivityId)) return
    handled.add(cloudActivityId)
    if (handled.size > 200) {
      const oldest = handled.values().next().value
      if (oldest) handled.delete(oldest)
    }

    const action = decideTrainingRefreshOnUpload(embedUploadContextRef.current)
    if (action === 'reload_now') {
      trainingEmbeddedNeedsRefreshRef.current = false
      void getEmbeddedWebApi()?.reload().catch(() => undefined)
      return
    }
    trainingEmbeddedNeedsRefreshRef.current = true
  }, [])

  useEffect(() => {
    handledUploadCloudIdsRef.current.clear()
    trainingEmbeddedNeedsRefreshRef.current = false
    lastEmbeddedTargetRef.current = null
    refreshLocalHistory()
    const api = typeof window !== 'undefined' ? window.cycleStopDesktop : undefined
    const stopHist = api?.onHistoryUpdated?.(() => refreshLocalHistory())
    const stopUpload = api?.onHistoryUploadUpdated?.(next => {
      refreshLocalHistory()
      if (next.status === 'uploaded' && next.cloudActivityId) {
        handleFitUploaded(next.cloudActivityId)
      }
    })
    return () => {
      stopHist?.()
      stopUpload?.()
    }
  }, [account.scope, refreshLocalHistory, handleFitUploaded])

  const earnedScenes = useMemo(() => {
    const set = new Set<string>()
    for (const item of localHistory) {
      const segId = item.segment?.id
      if (!segId) continue
      const resolved = resolveSceneVisualId(segId)
      if (resolved !== 'default-loop') set.add(resolved)
    }
    return set
  }, [localHistory])

  const workoutCompletedCounts = useMemo(
    () => aggregateWorkoutHistory(localHistory).completedCounts,
    [localHistory]
  )

  // Global PTT voice setup (gated by ASSISTANT_CLIENT_ENABLED; underlying modules preserved)
  useEffect(() => {
    if (!ASSISTANT_CLIENT_ENABLED) {
      setAgentVoiceEnabled(false)
      setPttListening(false)
      return
    }
    let active = true
    const desktop = typeof window === 'undefined' ? undefined : window.cycleStopDesktop
    pttMicRef.current = new LocalPttMicController({
      onSubmit: async submission => {
        pttSubmissionStartedRef.current = true
        await desktop?.voicePttSubmit?.(submission)
      },
      onCancel: async () => {
        await desktop?.voicePttCancel?.()
      },
      onStateChange: state => {
        if (active) setPttListening(state === 'listening')
      }
    })
    void desktop?.agentVoiceState?.()
      .then(state => { if (active) setAgentVoiceEnabled(Boolean(state?.enabled)) })
      .catch(() => undefined)
    const unsubscribe = desktop?.onAgentVoiceState?.(state => {
      if (active) setAgentVoiceEnabled(Boolean(state?.enabled))
    })
    return () => {
      active = false
      unsubscribe?.()
      pttMicRef.current?.dispose()
      pttMicRef.current = null
    }
  }, [])

  const handleVoicePttStart = useCallback(() => {
    if (!ASSISTANT_CLIENT_ENABLED) return
    const desktop = typeof window === 'undefined' ? undefined : window.cycleStopDesktop
    pttSubmissionStartedRef.current = false
    setPttListening(true)
    void desktop?.voicePttStart?.().catch(() => undefined)
    void pttMicRef.current?.start().catch(() => {
      setPttListening(false)
      void desktop?.voicePttCancel?.().catch(() => undefined)
    })
  }, [])
  const handleVoicePttStop = useCallback(() => {
    if (!ASSISTANT_CLIENT_ENABLED) return
    const desktop = typeof window === 'undefined' ? undefined : window.cycleStopDesktop
    setPttListening(false)
    void pttMicRef.current?.stop().catch(() => {
      if (!pttSubmissionStartedRef.current) {
        void desktop?.voicePttCancel?.().catch(() => undefined)
      }
    })
  }, [])
  const handleVoicePttCancel = useCallback(() => {
    if (!ASSISTANT_CLIENT_ENABLED) return
    setPttListening(false)
    void pttMicRef.current?.cancel().catch(() => undefined)
  }, [])

  const [minimalMode, setMinimalMode] = useState<MinimalWindowMode>({ active: false })
  const [minimalExitSignal, setMinimalExitSignal] = useState(0)
  const handleMinimalModeChange = useCallback((next: MinimalWindowMode) => {
    setMinimalMode(current => {
      if (!current.active && !next.active) return current
      if (current.active && next.active && current.layout === next.layout && current.alwaysOnTop === next.alwaysOnTop) return current
      return next
    })
  }, [])
  useEffect(() => {
    const unsubscribe = window.cycleStopDesktop?.onExitMinimalMode?.(() => {
      setMinimalMode({ active: false })
      setMinimalExitSignal(n => n + 1)
    })
    return () => unsubscribe?.()
  }, [])

  const activity = runtime.snapshot?.activity
  const weightKg = activity?.segment_setup?.rider_weight_kg ?? account.profile.effectiveWeightKg
  const weightKgRef = useRef(weightKg)
  weightKgRef.current = weightKg
  const sessionId = runtime.snapshot?.diagnostics?.session_id ?? runtime.snapshot?.result?.activityId ?? null
  const isActivityActive = Boolean(activity && activity.state !== 'ended' && !runtime.desktopEnd)
  const handleSelectThemeMode = useCallback((nextMode: DesktopThemeMode) => {
    const persisted = setDesktopThemeMode(nextMode)
    setThemeMode(persisted.mode)
    void getEmbeddedWebApi()?.syncTheme(persisted.theme).catch(() => undefined)
  }, [])

  const openPacks = useOpenPacksHost({
    scope: account.scope,
    persistedPreferences: account.preferences.openPackSelections,
    updatePreferences: account.updatePreferences,
    theme,
    onRequestThemeMode: handleSelectThemeMode,
    frozen: isActivityActive || Boolean(squadStartGate)
  })
  const openPacksAnalyticsRef = useRef(openPacks.analyticsPayload)
  openPacksAnalyticsRef.current = openPacks.analyticsPayload

  // Sync Electron native window (nativeTheme.themeSource, backgroundColor, Windows titleBarOverlay)
  // and embedded WebContentsView with resolved theme & active skin surface color.
  useEffect(() => {
    void window.cycleStopDesktop
      ?.setWindowTheme?.({
        theme,
        themeSource: themeMode,
        backgroundColor: openPacks.activeSkinWindowBg ?? undefined
      })
      .catch(() => undefined)
    void getEmbeddedWebApi()?.syncTheme(theme).catch(() => undefined)
  }, [theme, themeMode, openPacks.activeSkinWindowBg])
  const effectiveSegments = useMemo(() => {
    const packSegments = openPacks.loaded.scenes.listSegments()
    if (openPacks.mode === 'demo') {
      // Never fall back to unverified/stale legacy segments when demo scene packs are missing or invalid.
      if (packSegments.length === 0) return []
      const verifiedIds = new Set(packSegments.map(s => s.id))
      const verifiedFromIpc = segments.filter(s => verifiedIds.has(s.id))
      return verifiedFromIpc.length > 0 ? verifiedFromIpc : [...packSegments]
    }
    if (packSegments.length === 0) return segments
    const existing = new Set(segments.map(s => s.id))
    const merged = [...segments]
    for (const seg of packSegments) {
      if (!existing.has(seg.id)) merged.push(seg)
    }
    return merged
  }, [openPacks.loaded.scenes, openPacks.mode, segments])
  const activeActivityHudPack = openPacks.selections.hud
  const activeSkinPackName = openPacks.selections.skin
    ? getLocalizedPackName(openPacks.selections.skin.manifest.name, openPacks.selections.skin.manifest.id)
    : null
  const activeRiderPackRuntime = useMemo(
    () =>
      resolveDesktopRiderPackSelection({
        mode: openPacks.mode,
        selectedPack: openPacks.selections.rider,
        explicitlySelected: Boolean(openPacks.persistedSelections.rider)
      }),
    [openPacks.mode, openPacks.selections.rider, openPacks.persistedSelections.rider]
  )
  const activeRiderPackName = activeRiderPackRuntime.activePack
    ? getLocalizedPackName(
        activeRiderPackRuntime.activePack.manifest.name,
        activeRiderPackRuntime.activePack.manifest.id
      )
    : null
  const sceneDebugActivityActive = Boolean(activity && activity.state !== 'ended')
  const openSceneDebug = (segment: CatalogSegment | null, atmosphereId?: string | null) => {
    const live = telemetryStore.readLatest()?.snapshot ?? runtime.snapshot
    if (sceneDebugActivityActive || (live?.activity && live.activity.state !== 'ended')) return
    setSettingsOpen(false)
    setLaunchModal(null)
    setDebugScene({ segment, atmosphereId: atmosphereId ?? null })
  }
  useEffect(() => {
    if (sceneDebugActivityActive) setDebugScene(null)
  }, [sceneDebugActivityActive])

  const terminal = Boolean(runtime.desktopEnd || activity?.state === 'ended')
  const resultUnavailable = Boolean(
    runtime.desktopEnd ||
      (activity?.state === 'ended' && (runtime.snapshot?.result.state !== 'available' || runtime.resultReadFailed))
  )
  const showResult = shouldShowRideResult({
    hasActivitySession: Boolean(activitySession),
    terminal,
    hasSquadStartGate: Boolean(squadStartGate),
    hasResultOrUnavailable: Boolean(runtime.result || resultUnavailable)
  })
  const showActivity = Boolean(activitySession && (activity || squadStartGate) && !showResult)

  const runtimeRef = useRef(runtime)
  runtimeRef.current = runtime
  const accountRef = useRef(account)
  accountRef.current = account
  const activitySessionRef = useRef(activitySession)
  activitySessionRef.current = activitySession

  const teardownSquadGate = useCallback(
    (options: { leaveRoom: boolean; clearSession: boolean }) => {
      squadGateSeqRef.current += 1
      sceneReadyDuringGateRef.current = false
      hostSceneReadySentRef.current = false
      squadGoTriggeredRef.current = false
      squadLaunchConfigRef.current = null
      squadStartGateRef.current = null
      setSquadStartGate(null)
      if (options.clearSession) {
        activitySessionRef.current = null
        setActivitySession(null)
        setActivePlannedWorkoutId(null)
        setActiveLocalPacer(null)
      }
      closeIntro()
      if (options.leaveRoom) {
        peerStore.clear()
        void squadLeave().catch(() => undefined)
      }
    },
    [closeIntro, peerStore]
  )

  const handleCancelSquadStartGate = useCallback(() => {
    setPendingGuardedExit(null)
    teardownSquadGate({ leaveRoom: true, clearSession: true })
  }, [teardownSquadGate])

  const requestGuardedSquadExit = useCallback(
    (afterConfirm: () => void): boolean => {
      const liveView = peerStore.readSquadView()
      if (!isSquadSessionGuarded(liveView, squadStartGateRef.current)) {
        afterConfirm()
        return true
      }
      setPendingGuardedExit({ afterConfirm })
      return false
    },
    [peerStore]
  )

  const handleConfirmGuardedExit = useCallback(() => {
    const nextAction = pendingGuardedExit?.afterConfirm
    setPendingGuardedExit(null)
    teardownSquadGate({ leaveRoom: true, clearSession: Boolean(squadStartGateRef.current) })
    setLaunchModal(null)
    setPendingLaunch(null)
    showSquadToast('已安全退出当前团骑房间')
    nextAction?.()
  }, [pendingGuardedExit, teardownSquadGate, showSquadToast])

  const executeSquadGo = useCallback(async () => {
    if (squadGoTriggeredRef.current) return
    const config = squadLaunchConfigRef.current
    if (!config) {
      teardownSquadGate({ leaveRoom: true, clearSession: true })
      return
    }
    const seq = squadGateSeqRef.current
    squadGoTriggeredRef.current = true
    try {
      if (config.kind === 'segment_sim') {
        await runtimeRef.current.startSegment({
          accountScopeEpoch: accountRef.current.identity.epoch,
          segmentId: config.segment.id,
          contentHash: config.segment.contentHash,
          baselineFtpWatts: config.ftp,
          trainerDifficultyPercent: config.difficulty,
          warmupEnabled: false,
          mode: 'sim'
        })
      } else {
        await runtimeRef.current.startWorkout(config.workout, {
          accountScopeEpoch: accountRef.current.identity.epoch,
          ftp: config.ftp,
          intensity: config.intensity,
          mode: config.mode
        })
      }
      if (squadGateSeqRef.current !== seq) {
        // User cancelled while startSegment/startWorkout was in-flight: cleanly end the dangling Rust activity.
        void runtimeRef.current.end().catch(() => undefined)
        return
      }
      squadStartGateRef.current = null
      setSquadStartGate(null)
      setDismissedEndedSessionId(null)
    } catch {
      if (squadGateSeqRef.current !== seq) return
      teardownSquadGate({ leaveRoom: true, clearSession: true })
      showSquadToast('未能启动同步发车，请检查骑行台连接后重试。')
    }
  }, [teardownSquadGate, showSquadToast])
  executeSquadGoRef.current = executeSquadGo

  // Subscribe SquadPeerStore & SquadStartGate to Main process squad IPC streams
  useEffect(() => {
    const syncRoomPacers = (view: ReturnType<typeof peerStore.readSquadView>) => {
      const controller = pacerControllerRef.current
      if (!controller) return
      if (activitySessionRef.current?.kind !== 'segment_sim') return
      if (view.roomCode !== null) {
        controller.syncPacers(
          view.pacers.map(p => ({ id: p.id, targetWkg: p.targetWkg, slot: p.slot }))
        )
      }
    }

    const enterSquadStartGate = (event: SquadRideStartedPayload, config: SquadLaunchConfig) => {
      const liveView = peerStore.readSquadView()
      if (!shouldAcceptSquadRideStarted(event, liveView)) return

      squadGateSeqRef.current += 1
      sceneReadyDuringGateRef.current = false
      hostSceneReadySentRef.current = false
      squadGoTriggeredRef.current = false
      setLaunchModal(null)
      setPendingLaunch(null)
      setActiveLocalPacer(null)

      const initialGate: SquadStartGate =
        typeof liveView.goAtServerMs === 'number' && Number.isFinite(liveView.goAtServerMs)
          ? {
              phase: 'countdown',
              roomCode: event.roomCode,
              goAtServerMs: liveView.goAtServerMs,
              durationSec: SQUAD_START_COUNTDOWN_SECONDS
            }
          : {
              phase: 'waiting_host_ready',
              roomCode: event.roomCode,
              launchAtLocalMs: Date.now()
            }

      if (config.kind === 'segment_sim') {
        const session: ActivitySession = {
          kind: 'segment_sim',
          segment: config.segment,
          pairedSegment: config.pairedSegment,
          ftp: config.ftp,
          ftpSource: config.ftpSource,
          ...(config.laoshanSummer ? { laoshanSummer: config.laoshanSummer } : {}),
          ...(config.longjingSpring ? { longjingSpring: config.longjingSpring } : {}),
          ...(config.sayramSeason ? { sayramSeason: config.sayramSeason } : {})
        }
        setActivePlannedWorkoutId(null)
        activitySessionRef.current = session
        setActivitySession(session)
        squadStartGateRef.current = initialGate
        setSquadStartGate(initialGate)
        launchIntro({
          segment: config.segment,
          title: config.segment.name,
          subtitle: `联机集训齐发 · ${(config.segment.metrics.distanceMeters / 1000).toFixed(1)} km`
        })
      } else {
        const session: ActivitySession = {
          workout: config.workout,
          ftp: config.ftp,
          ftpSource: config.ftpSource,
          intensity: config.intensity,
          controlMode: config.mode,
          sceneSegment: config.sceneSegment,
          pairedSceneSegment: config.pairedSceneSegment,
          ...(config.laoshanSummer ? { laoshanSummer: config.laoshanSummer } : {}),
          ...(config.longjingSpring ? { longjingSpring: config.longjingSpring } : {}),
          ...(config.sayramSeason ? { sayramSeason: config.sayramSeason } : {})
        }
        setActivePlannedWorkoutId(config.plannedWorkoutId ?? null)
        activitySessionRef.current = session
        setActivitySession(session)
        squadStartGateRef.current = initialGate
        setSquadStartGate(initialGate)
        const in3D = (accountRef.current.preferences.defaultViewMode ?? '3d') === '3d'
        if (in3D) {
          launchIntro({
            segment: config.sceneSegment,
            title: config.workout.name,
            subtitle: `联机集训齐发 · ${formatDuration(config.workout.metrics.durationSeconds)}`
          })
        }
      }
    }

    const stopState = onSquadState(view => {
      peerStore.applySquadState(view)
      syncRoomPacers(view)
      if (shouldTeardownSquadGateOnState(squadStartGateRef.current, view)) {
        teardownSquadGate({ leaveRoom: false, clearSession: true })
      }
    })
    const stopTick = onSquadTick(tick => {
      peerStore.applySquadTick(tick)
      syncRoomPacers(peerStore.readSquadView())
    })
    const stopRideStarted = onSquadRideStarted(event => {
      const view = peerStore.readSquadView()
      if (!shouldAcceptSquadRideStarted(event, view)) return
      peerStore.applyServerTimestamp(event.serverTsMs)

      let config = squadLaunchConfigRef.current
      if (!config) {
        const matched = view.routeId ? segmentsRef.current.find(s => s.id === view.routeId) ?? null : null
        if (matched) {
          const ftp = resolveEffectiveFtp({ ...accountRef.current, workout: {} })
          config = {
            kind: 'segment_sim',
            segment: matched,
            pairedSegment: matched.worldBinding ? findPairedSegment(matched, segmentsRef.current) : null,
            ftp: ftp.watts,
            ftpSource: ftp.source,
            difficulty: accountRef.current.preferences.trainerDifficultyPercent ?? 100
          }
          squadLaunchConfigRef.current = config
        }
      }
      if (!config) {
        if (view.routeId === ALPINE_LAKESIDE_ROUTE_IDENTITY.routeId) {
          const fallbackSeq = squadGateSeqRef.current
          void workoutCatalogClient
            .query(defaultWorkoutQuery)
            .then(items => {
              if (fallbackSeq !== squadGateSeqRef.current) return
              const liveView = peerStore.readSquadView()
              if (!shouldAcceptSquadRideStarted(event, liveView)) return
              const chosen = items[0] ?? null
              if (!chosen) {
                teardownSquadGate({ leaveRoom: true, clearSession: true })
                showSquadToast('未能加载伴骑训练课，已退出本次联机发车。')
                return
              }
              const ftp = resolveEffectiveFtp({ ...accountRef.current, workout: chosen })
              const fallbackConfig: SquadLaunchConfig = {
                kind: 'workout',
                workout: chosen,
                ftp: ftp.watts,
                ftpSource: ftp.source,
                intensity: 100,
                mode: 'ERG',
                sceneSegment: null,
                pairedSceneSegment: null
              }
              squadLaunchConfigRef.current = fallbackConfig
              enterSquadStartGate(event, fallbackConfig)
            })
            .catch(() => {
              if (fallbackSeq !== squadGateSeqRef.current) return
              teardownSquadGate({ leaveRoom: true, clearSession: true })
              showSquadToast('未能加载伴骑训练课，已退出本次联机发车。')
            })
          return
        }
        teardownSquadGate({ leaveRoom: true, clearSession: true })
        showSquadToast('未能解析联机路线配置，已退出本次发车。')
        return
      }

      enterSquadStartGate(event, config)
    })
    const stopCountdown = onSquadCountdown(event => {
      const view = peerStore.readSquadView()
      if (
        !shouldAcceptSquadCountdown(
          event,
          squadStartGateRef.current,
          view,
          Boolean(activitySessionRef.current)
        )
      ) {
        return
      }
      peerStore.applyServerTimestamp(event.serverTsMs)
      const nextGate: SquadStartGate = {
        phase: 'countdown',
        roomCode: event.roomCode,
        goAtServerMs: event.goAtServerMs,
        durationSec: event.durationSec
      }
      squadStartGateRef.current = nextGate
      if (sceneReadyDuringGateRef.current && shouldTriggerImmediateSquadGo(nextGate, peerStore.readClockOffsetMs())) {
        void executeSquadGoRef.current()
        return
      }
      setSquadStartGate(nextGate)
    })
    const stopKicked = onSquadKicked(() => {
      teardownSquadGate({ leaveRoom: false, clearSession: Boolean(squadStartGateRef.current) })
      setLaunchModal(null)
      showSquadToast('你已被房主移出房间')
    })

    void squadState()
      .then(view => {
        peerStore.applySquadState(view)
        syncRoomPacers(view)
      })
      .catch(() => undefined)
    return () => {
      stopState()
      stopTick()
      stopRideStarted()
      stopCountdown()
      stopKicked()
    }
  }, [peerStore, launchIntro, teardownSquadGate, showSquadToast])

  // Manage LocalPacerController lifecycle during an active SIM segment ride (never for Workout!)
  useEffect(() => {
    if (!showActivity || !activitySession || activitySession.kind !== 'segment_sim') {
      pacerControllerRef.current = null
      peerStore.clearLocalPacers()
      return
    }
    const view = peerStore.readSquadView()
    const inRoom = view.roomCode !== null
    const initialSpecs: LocalPacerSpec[] = inRoom
      ? view.pacers.map(p => ({ id: p.id, targetWkg: p.targetWkg, slot: p.slot }))
      : (activeLocalPacer?.pacers ?? []).map(p => ({ id: p.id, targetWkg: p.targetWkg }))

    if (!inRoom && initialSpecs.length === 0) {
      pacerControllerRef.current = null
      peerStore.clearLocalPacers()
      return
    }

    const routeSegment = activitySession.segment
    const route: LocalPacerRouteTarget = {
      kind: 'segment',
      segmentId: routeSegment.id,
      segment: routeSegment,
      segmentStartMeters: routeSegment.trackBounds.segmentStartMeters,
      segmentEndMeters: routeSegment.trackBounds.segmentEndMeters,
      periodicLoop: hasContinuousLoop(routeSegment)
    }

    const controller = createLocalPacerController({
      telemetryStore,
      peerStore,
      route,
      getRiderWeightKg: () => weightKgRef.current,
      pacers: initialSpecs
    })
    pacerControllerRef.current = controller
    controller.start()
    return () => {
      if (pacerControllerRef.current === controller) {
        pacerControllerRef.current = null
      }
      controller.stop()
    }
  }, [showActivity, activitySession, activeLocalPacer, telemetryStore, peerStore])

  // Fire-and-forget squad teardown when activity reaches terminal state
  useEffect(() => {
    if (!terminal || squadStartGateRef.current) return
    setActiveLocalPacer(null)
    const view = peerStore.readSquadView()
    if (view.roomCode !== null && view.roomPhase !== 'staging') {
      peerStore.clear()
      void squadLeave().catch(() => undefined)
    }
  }, [terminal, peerStore])

  useLayoutEffect(() => {
    if (showResult) closeIntro()
  }, [showResult, closeIntro])

  const showSceneDebug = Boolean(debugScene && !sceneDebugActivityActive)
  const rideOrCountdownLocked = isActivityActive || Boolean(squadStartGate)
  const anyOverlayModalOpen =
    topSheetOpen ||
    avatarSheetOpen ||
    settingsOpen ||
    localHistoryOpen ||
    homeQuickDrawerOpen ||
    medalsSheetOpen ||
    Boolean(launchModal) ||
    Boolean(squadStartGate) ||
    Boolean(pendingGuardedExit) ||
    riderGarageOpen ||
    aboutCreditsOpen ||
    nicknameModalOpen ||
    feedbackModalOpen
  const courseGalleryPaused =
    showSceneDebug || anyOverlayModalOpen || showActivity || showResult || Boolean(intro)

  // Escape closes Local Ride History & FIT modal cleanly
  useEffect(() => {
    if (typeof window === 'undefined' || !localHistoryOpen) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.key !== 'Escape') return
      e.preventDefault()
      setLocalHistoryOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [localHistoryOpen])

  // Shell-wide Escape interception during 6-seat staging room & 8s launch countdown
  useEffect(() => {
    if (typeof window === 'undefined' || !isInGuardedSquadSession) return
    const higherModalOpen =
      topSheetOpen ||
      avatarSheetOpen ||
      settingsOpen ||
      localHistoryOpen ||
      riderGarageOpen ||
      nicknameModalOpen ||
      feedbackModalOpen
    if (higherModalOpen) return

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.key !== 'Escape') return
      e.preventDefault()
      if (pendingGuardedExit) {
        setPendingGuardedExit(null)
        return
      }
      setPendingGuardedExit({ afterConfirm: () => undefined })
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [
    isInGuardedSquadSession,
    pendingGuardedExit,
    topSheetOpen,
    avatarSheetOpen,
    settingsOpen,
    localHistoryOpen,
    riderGarageOpen,
    nicknameModalOpen,
    feedbackModalOpen
  ])

  // Global PTT shortcut guard
  const globalPttContextRef = useRef({
    agentVoiceEnabled,
    modalOpen: anyOverlayModalOpen,
    debugSceneOpen: showSceneDebug
  })
  globalPttContextRef.current = {
    agentVoiceEnabled,
    modalOpen: anyOverlayModalOpen,
    debugSceneOpen: showSceneDebug
  }
  useEffect(() => {
    if (!ASSISTANT_CLIENT_ENABLED || typeof window === 'undefined') return
    const handle = attachGlobalPttShortcuts({
      targetWindow: window,
      targetDocument: typeof document !== 'undefined' ? document : undefined,
      getContext: () => ({
        agentVoiceEnabled: globalPttContextRef.current.agentVoiceEnabled,
        modalOpen:
          globalPttContextRef.current.modalOpen ||
          Boolean(typeof document !== 'undefined' && document.querySelector('dialog[open], [aria-modal="true"], #ride-settings')),
        debugSceneOpen: globalPttContextRef.current.debugSceneOpen
      }),
      onStart: handleVoicePttStart,
      onStop: handleVoicePttStop,
      onCancel: handleVoicePttCancel
    })
    globalPttHandleRef.current = handle
    return () => {
      handle.dispose()
      if (globalPttHandleRef.current === handle) globalPttHandleRef.current = null
    }
  }, [handleVoicePttStart, handleVoicePttStop, handleVoicePttCancel])

  useEffect(() => {
    if (!agentVoiceEnabled || anyOverlayModalOpen || showSceneDebug) {
      globalPttHandleRef.current?.cancelIfHolding()
      if (!agentVoiceEnabled) setPttListening(false)
    }
  }, [agentVoiceEnabled, anyOverlayModalOpen, showSceneDebug])

  const immersiveChrome = showActivity || Boolean(intro) || showSceneDebug
  const minimalActive = showActivity && minimalMode.active
  const minimalLayout = minimalMode.active ? minimalMode.layout : null
  const minimalAlwaysOnTop = minimalMode.active ? minimalMode.alwaysOnTop : false

  useLayoutEffect(() => {
    void window.cycleStopDesktop?.setImmersiveChrome?.(immersiveChrome).catch(() => undefined)
  }, [immersiveChrome])
  useLayoutEffect(() => {
    const mode: MinimalWindowMode =
      minimalActive && minimalLayout
        ? { active: true, layout: minimalLayout, alwaysOnTop: minimalAlwaysOnTop }
        : { active: false }
    void window.cycleStopDesktop?.setMinimalWindowMode?.(mode).catch(() => undefined)
  }, [minimalActive, minimalLayout, minimalAlwaysOnTop])

  // ===== Embedded WebContentsView Hybrid Host Synchronization =====
  const embeddedBlocked = showActivity || showResult || Boolean(intro) || showSceneDebug
  embedUploadContextRef.current = {
    activeTab,
    online,
    embeddedBlocked,
    embeddedStatus
  }
  const embeddedOffline =
    isEmbeddedWorkbenchTab(activeTab) &&
    (!online || embeddedStatus.state === 'offline' || embeddedStatus.state === 'error')

  // 1. Show / Hide WebContentsView based on active tab & ride state
  useEffect(() => {
    const api = getEmbeddedWebApi()
    if (!api) return
    if (showActivity || showResult || Boolean(intro) || showSceneDebug || !isEmbeddedWorkbenchTab(activeTab)) {
      void api.hide().catch(() => undefined)
      return
    }
    if (!online) {
      void api.hide().catch(() => undefined)
      return
    }
    const prevTarget = lastEmbeddedTargetRef.current
    const prevStatus = embeddedStatusRef.current
    const refreshDecision = decideTrainingRefreshOnShow({
      pendingRefresh: trainingEmbeddedNeedsRefreshRef.current,
      activeTab,
      subPath: embeddedSubPath,
      prevTarget,
      prevStatus
    })
    if (refreshDecision.consumePending) {
      trainingEmbeddedNeedsRefreshRef.current = false
    }
    lastEmbeddedTargetRef.current = { tab: activeTab, subPath: embeddedSubPath }

    let cancelled = false
    void api
      .show({ tab: activeTab, subPath: embeddedSubPath, theme })
      .then(status => {
        if (cancelled) return
        embeddedStatusRef.current = status
        setEmbeddedStatus(status)
        if (refreshDecision.shouldReload && status.state !== 'offline' && status.state !== 'error') {
          void api.reload().catch(() => undefined)
        }
      })
      .catch(() => {
        if (cancelled) return
        const nextStatus: EmbeddedWebStatus = { state: 'error', tab: activeTab }
        embeddedStatusRef.current = nextStatus
        setEmbeddedStatus(nextStatus)
      })
    return () => {
      cancelled = true
    }
  }, [activeTab, embeddedSubPath, theme, showActivity, showResult, intro, showSceneDebug, online])

  // 2. Strict OS-level Overlay Occlusion Guard with Freeze-Frame (0 occlusion / 0 reflow flicker)
  const overlayOccluded = resolveEmbeddedOverlayOcclusion({
    topSheetOpen,
    avatarSheetOpen,
    settingsOpen,
    historyModalOpen: localHistoryOpen,
    sceneDebugOpen: showSceneDebug,
    launchModalOpen: Boolean(launchModal),
    stagingRoomOpen: inStagingRoom,
    countdownOverlayOpen: Boolean(squadStartGate),
    confirmExitDialogOpen: Boolean(pendingGuardedExit),
    riderGarageOpen,
    aboutCreditsOpen,
    nicknameModalOpen,
    feedbackModalOpen,
    medalsSheetOpen
  })
  const prevOverlayOccludedRef = useRef(false)
  const unoccludeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    const api = getEmbeddedWebApi()
    if (!api) return
    if (unoccludeTimerRef.current) {
      clearTimeout(unoccludeTimerRef.current)
      unoccludeTimerRef.current = null
    }
    const embeddedVisibleNow =
      isEmbeddedWorkbenchTab(activeTab) && !embeddedBlocked && online && !embeddedOffline

    if (overlayOccluded) {
      prevOverlayOccludedRef.current = true
      if (embeddedVisibleNow) {
        setEmbeddedFreezeActive(true)
        if (api.captureAndOcclude) {
          let cancelled = false
          void api
            .captureAndOcclude(true)
            .then(dataUrl => {
              if (!cancelled && dataUrl) setEmbeddedFreezeFrame(dataUrl)
            })
            .catch(() => undefined)
          return () => {
            cancelled = true
          }
        }
      }
      void api.setOverlayOccluded(true).catch(() => undefined)
      return
    }

    if (prevOverlayOccludedRef.current) {
      prevOverlayOccludedRef.current = false
      // Wait for drawer exit transition (~160ms) before showing WebContentsView and releasing freeze frame
      unoccludeTimerRef.current = setTimeout(() => {
        unoccludeTimerRef.current = null
        void api.setOverlayOccluded(false).catch(() => undefined)
        requestAnimationFrame(() => {
          setEmbeddedFreezeActive(false)
          setEmbeddedFreezeFrame(null)
        })
      }, 160)
      return
    }

    void api.setOverlayOccluded(false).catch(() => undefined)
    setEmbeddedFreezeActive(false)
    setEmbeddedFreezeFrame(null)
  }, [overlayOccluded, activeTab, embeddedBlocked, online, embeddedOffline])

  useEffect(() => () => {
    if (unoccludeTimerRef.current) clearTimeout(unoccludeTimerRef.current)
  }, [])

  // 3. Embedded Right Inset (0px for centered LaunchModal)
  const rightInset = resolveEmbeddedRightInset({
    activeTab,
    drawerOpen: false,
    showActivity,
    showResult,
    introOpen: Boolean(intro)
  })
  useEffect(() => {
    const api = getEmbeddedWebApi()
    if (!api) return
    void api.setRightInset(rightInset).catch(() => undefined)
  }, [rightInset])

  // 3b. Push real-time shell context snapshot (hardware, today pulse, local pending rides — ZERO tokens) to embedded Web
  useEffect(() => {
    const api = getEmbeddedWebApi()
    if (!api?.pushShellContext) return
    if (!isEmbeddedWorkbenchTab(activeTab) || embeddedBlocked || !online) return
    const activeChannel: EmbeddedOverlayChannel =
      activeTab === 'activities' || activeTab === 'performance' || activeTab === 'me'
        ? activeTab
        : 'calendar'
    const snapshot: EmbeddedShellContextSnapshot = {
      version: 2,
      activeChannel,
      devices: {
        trainerState: resolveTrainerDotState(runtime),
        trainerName: runtime.snapshot?.devices.trainer?.label ?? null,
        trainerSimSupported: runtime.snapshot?.devices.capabilities?.supports_simulation === true,
        hrState: resolveHrDotState(runtime),
        hrName: runtime.snapshot?.devices.heart_rate?.label ?? null
      },
      todayPulse: todayStatus
        ? {
            statusLabel: todayStatus.hasActivityData ? todayStatus.statusLabel : '今日状态',
            statusTone:
              todayStatus.statusTone === 'ok'
                ? 'ok'
                : todayStatus.statusTone === 'warn' || todayStatus.statusTone === 'danger'
                  ? 'warn'
                  : 'neutral',
            tsbText:
              todayStatus.tsb !== null
                ? `${todayStatus.tsb >= 0 ? '+' : ''}${todayStatus.tsb.toFixed(1)}`
                : '—',
            riddenLoad: todayStatus.riddenLoad,
            plannedRemainingLoad: todayStatus.plannedRemainingLoad
          }
        : null,
      localPendingRides
    }
    void api.pushShellContext(snapshot).catch(() => undefined)
  }, [
    activeTab,
    embeddedBlocked,
    online,
    runtime.snapshot?.devices.trainer_connection,
    runtime.snapshot?.devices.trainer?.label,
    runtime.snapshot?.devices.capabilities?.supports_simulation,
    runtime.snapshot?.devices.hr_connection,
    runtime.snapshot?.devices.heart_rate?.label,
    runtime.snapshot?.devices.scan.status,
    runtime.deviceIssues.trainer,
    runtime.deviceIssues.heart_rate,
    todayStatus,
    localPendingRides
  ])

  // 4. Subscribe to Embedded WebView status & Bridge v2 IPCs
  useEffect(() => {
    const api = getEmbeddedWebApi()
    if (!api) return
    void api
      .getStatus()
      .then(status => {
        embeddedStatusRef.current = status
        setEmbeddedStatus(status)
      })
      .catch(() => undefined)

    const stopStatus = api.onStatus(status => {
      embeddedStatusRef.current = status
      setEmbeddedStatus(status)
    })
    const stopTheme = api.onBridgeThemeSync(nextTheme => {
      handleSelectThemeMode(nextTheme)
    })
    const stopTab = api.onBridgeTabSelect(tab => {
      const normalized = normalizeWorkbenchTab(tab)
      requestGuardedSquadExit(() => {
        setEmbeddedSubPath(undefined)
        setActiveTab(normalized === 'assistant' ? 'today' : normalized)
      })
    })
    const stopData = api.onBridgeDataChanged(kind => {
      if (kind === 'profile_updated') {
        void window.cycleStopDesktop?.profileRefresh?.().catch(() => undefined)
        handleRefreshTodayStatus()
      }
      if (kind === 'plan_changed') {
        setPlanRefreshToken(v => v + 1)
        handleRefreshTodayStatus()
      }
      if (kind === 'wellness_updated') {
        handleRefreshTodayStatus()
      }
      if (kind === 'activity_uploaded') {
        refreshLocalHistory()
        handleRefreshTodayStatus()
      }
    })
    const stopTopSheet = api.onBridgeOpenTopSheet?.((tab: EmbeddedTopSheetTab) => {
      setAvatarSheetOpen(false)
      setPendingLaunch(null)
      setDeviceScanRequested(false)
      setTopSheetTab(tab)
    })
    const stopOverlayState = api.onBridgeOverlayState?.(payload => {
      setEmbeddedWebOverlays(prev =>
        prev[payload.channel] === payload.open ? prev : { ...prev, [payload.channel]: payload.open }
      )
    })
    const stopNavigateChannel = api.onBridgeNavigateChannel?.((payload: EmbeddedNavigateChannelPayload) => {
      const normalized = normalizeWorkbenchTab(payload.channel)
      const targetTab = normalized === 'assistant' ? 'today' : normalized
      requestGuardedSquadExit(() => {
        if (targetTab === 'me') {
          setActiveTab(prev => {
            if (prev !== 'me') setReturnChannelBeforeMe(prev)
            return 'me'
          })
        } else {
          setActiveTab(targetTab)
        }
        setEmbeddedSubPath(payload.subRoute)
        setTopSheetTab(null)
        setAvatarSheetOpen(false)
        setMedalsSheetOpen(false)
      })
    })
    const stopLocalRideAction = api.onBridgeLocalRideAction?.((payload: EmbeddedLocalRideActionPayload) => {
      const desktop = window.cycleStopDesktop
      if (!desktop) return
      const resolveTitleAsync = async (): Promise<string | undefined> => {
        const cachedTitle = resolveLocalRideTitle(
          payload.activityId,
          localHistoryRef.current,
          localPendingRidesRef.current
        )
        if (cachedTitle) return cachedTitle
        const detail = await desktop.historyGet?.(payload.activityId).catch(() => null)
        const storedTitle = (detail?.segment?.name ?? detail?.workout?.name)?.trim()
        return storedTitle || undefined
      }
      if (payload.action === 'upload') {
        void resolveTitleAsync()
          .then(resolvedTitle =>
            desktop.historyUploadFit?.(
              payload.activityId,
              resolvedTitle,
              undefined,
              openPacksAnalyticsRef.current
            )
          )
          .then(res => {
            if (!res) return
            refreshLocalHistory()
            if (res.status === 'uploaded') {
              showSquadToast('本地骑行记录已上传至云端')
              handleFitUploaded(res.cloudActivityId)
            } else if (res.status === 'failed') {
              showSquadToast(res.message || '上传失败，请稍后重试')
            }
          })
          .catch(() => showSquadToast('上传失败，请检查网络连接'))
      } else if (payload.action === 'export') {
        void resolveTitleAsync()
          .then(resolvedTitle => desktop.historyExportFit?.(payload.activityId, resolvedTitle))
          .then(res => {
            if (res?.status === 'exported') {
              showSquadToast(`已导出 .FIT 文件：${res.fileName}`)
            }
          })
          .catch(() => showSquadToast('导出 .FIT 文件失败'))
      } else if (payload.action === 'delete') {
        if (typeof desktop.historyDelete === 'function') {
          void desktop
            .historyDelete(payload.activityId)
            .then(res => {
              refreshLocalHistory()
              if (res.status === 'deleted' || res.status === 'already_deleted') {
                showSquadToast('已删除本地未上传记录')
              } else {
                showSquadToast(res.message || '删除本地记录失败，请稍后重试')
              }
            })
            .catch(() => showSquadToast('删除本地记录失败，请稍后重试'))
        }
      }
    })
    const stopLaunch = api.onBridgeLaunchWorkout((req: EmbeddedLaunchWorkoutRequest) => {
      void (async () => {
        let workout: CatalogWorkout | null = null
        let cachedPlannedItem = null as import('../../shared/contracts').PlannedWorkoutItem | null
        if (req.plannedWorkoutId && window.cycleStopDesktop?.plannedWorkoutsGetCached) {
          const cached = await window.cycleStopDesktop.plannedWorkoutsGetCached().catch(() => null)
          cachedPlannedItem = cached?.items.find(item => item.id === req.plannedWorkoutId) ?? null
        }
        const preferInline = Boolean(
          cachedPlannedItem?.inlineBody &&
          (cachedPlannedItem.trainingPlan?.overrideFlags.includes('BODY_EDITED') || !cachedPlannedItem.workoutId)
        )
        if (preferInline && cachedPlannedItem) {
          const effectiveFtp = resolveEffectiveFtp({ ...accountRef.current, workout: {} }).watts
          const inline = buildInlineCatalogWorkout(cachedPlannedItem, effectiveFtp)
          workout = inline ? toCatalogWorkoutView(inline) : null
        }
        if (!workout && req.workoutId) {
          workout = await workoutCatalogClient.getWorkout(req.workoutId).catch(() => null)
        }
        if (!workout && req.workoutSlug) {
          workout = await workoutCatalogClient.getWorkout(req.workoutSlug).catch(() => null)
        }
        if (!workout && cachedPlannedItem?.inlineBody) {
          const effectiveFtp = resolveEffectiveFtp({ ...accountRef.current, workout: {} }).watts
          const inline = buildInlineCatalogWorkout(cachedPlannedItem, effectiveFtp)
          workout = inline ? toCatalogWorkoutView(inline) : null
        }
        if (!workout) {
          const all = await workoutCatalogClient
            .query({ search: req.title ?? '', workoutFocus: '', durationBucket: '', kind: '', sort: 'DEFAULT' })
            .catch(() => [])
          workout = all[0] ?? null
        }
        if (workout) {
          setLaunchModal({
            kind: 'workout',
            workout,
            plannedWorkoutId: req.plannedWorkoutId,
            initialSceneId: req.sceneId
          })
        } else {
          setActiveTab('courses')
        }
      })()
    })

    return () => {
      stopStatus()
      stopTheme()
      stopTab()
      stopData()
      stopTopSheet?.()
      stopOverlayState?.()
      stopNavigateChannel?.()
      stopLocalRideAction?.()
      stopLaunch()
    }
  }, [refreshLocalHistory, handleRefreshTodayStatus, handleFitUploaded, showSquadToast, requestGuardedSquadExit])

  // Restore active ride session if app reloaded mid-ride
  useEffect(() => {
    if (activity?.state && activity.state !== 'ended') setDismissedEndedSessionId(null)
  }, [activity?.state, sessionId])

  const segmentId = runtime.snapshot?.segment_session?.segment_id
  const segmentFtp = activity?.segment_setup?.baseline_ftp_watts
  const workoutId = activity?.workout_id
  const restoreState = activity?.state
  const restoreFtp = activity?.setup?.baseline_ftp_watts
  const restoreIntensity = activity?.setup?.intensity_percent
  const restoreMode = activity?.setup?.global_control_mode
  useEffect(() => {
    if (
      intro ||
      activitySession ||
      runtime.desktopEnd ||
      !restoreState ||
      !shouldRestoreActivity(restoreState, sessionId, dismissedEndedSessionId)
    )
      return
    if (segmentId) {
      let active = true
      void segmentCatalogClient
        .get(segmentId)
        .then(async segment => {
          const pairedSegment = segment?.worldBinding
            ? findPairedSegment(segment, await segmentCatalogClient.query({}))
            : null
          if (!active || segmentFtp === undefined) return
          const restored = restoreActivitySession(
            null,
            { state: restoreState, setup: null },
            { segment, pairedSegment, id: segmentId, ftp: segmentFtp }
          )
          if (restored) setActivitySession(restored)
        })
        .catch(() => undefined)
      return () => {
        active = false
      }
    }
    if (!workoutId || restoreFtp === undefined || restoreIntensity === undefined || restoreMode === undefined) return
    let active = true
    void (sessionId ? workoutCatalogClient.getActivityWorkout(sessionId) : Promise.resolve(null))
      .then(workout => {
        if (!active) return
        const restored = restoreActivitySession(workout, {
          state: restoreState,
          setup: {
            baseline_ftp_watts: restoreFtp,
            intensity_percent: restoreIntensity,
            global_control_mode: restoreMode
          }
        })
        if (restored) setActivitySession(restored)
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [
    intro,
    activitySession,
    segmentId,
    segmentFtp,
    workoutId,
    restoreState,
    restoreFtp,
    restoreIntensity,
    restoreMode,
    sessionId,
    dismissedEndedSessionId,
    runtime.desktopEnd,
    restoreAttempt
  ])

  const acceptSession = (
    session: ActivitySession,
    plannedWorkoutId?: string,
    localPacer?: LocalPacerSelection | null
  ) => {
    setDismissedEndedSessionId(null)
    setActivePlannedWorkoutId(plannedWorkoutId ?? null)
    setActiveLocalPacer(localPacer ?? null)
    setActivitySession(session)
  }

  const handleEndActivity = () => {
    teardownSquadGate({ leaveRoom: true, clearSession: false })
    setActiveLocalPacer(null)
    return runtime.end()
  }

  const backToSegments = (runtime.result?.sessionKind ?? activitySession?.kind) === 'segment_sim'

  const navigateTab = (tab: WorkbenchTab, subPath?: string) => {
    if (terminal && activitySession) {
      setDismissedEndedSessionId(sessionId)
      activitySessionRef.current = null
      setActivitySession(null)
      setActivePlannedWorkoutId(null)
    }
    const view = peerStore.readSquadView()
    if (
      squadStartGateRef.current ||
      (view.roomCode !== null && (view.roomPhase === 'launching' || view.roomPhase === 'riding'))
    ) {
      teardownSquadGate({ leaveRoom: true, clearSession: false })
    }
    const normalized = normalizeWorkbenchTab(tab)
    const nextTab: PrimaryChannelId | 'me' = normalized === 'assistant' ? 'today' : normalized
    if (nextTab === 'me' && activeTab !== 'me') {
      setReturnChannelBeforeMe(activeTab)
    }
    setTopSheetTab(null)
    setAvatarSheetOpen(false)
    setMedalsSheetOpen(false)
    setEmbeddedSubPath(nextTab === 'calendar' || nextTab === 'activities' || nextTab === 'performance' || nextTab === 'me' ? subPath : undefined)
    setActiveTab(nextTab)
  }

  const navigateCourse = (sub: CourseSubTab) => {
    navigateTab(sub === 'segments' || sub === 'medals' ? 'segments' : 'courses')
    if (sub === 'medals') {
      setMedalsSheetOpen(true)
    }
  }

  const openMeSubpage = (routeKey: MeSubpageRouteKey) => {
    requestGuardedSquadExit(() => {
      setAvatarSheetOpen(false)
      navigateTab('me', ME_SUBPAGE_ROUTES[routeKey].path)
    })
  }

  const handleToggleTheme = () => {
    const next: DesktopTheme = theme === 'dark' ? 'light' : 'dark'
    handleSelectThemeMode(next)
  }

  const discoverDevices = () => {
    setDeviceScanRequested(true)
    setDeviceScanError(null)
    void runtime.discover().catch(error => {
      setDeviceScanError(formatScanErrorMessage(error))
    })
  }

  const openTopSheet = (tab: EmbeddedTopSheetTab, pending: PendingLaunchRequest | null = null) => {
    setPendingLaunch(pending)
    setDeviceScanRequested(false)
    setDeviceScanError(null)
    setAvatarSheetOpen(false)
    setTopSheetTab(tab)
  }

  const openDevicePopover = (pending: PendingLaunchRequest | null) => {
    openTopSheet('devices', pending)
  }

  const handleRefreshEmbedded = useCallback(() => {
    if (!isEmbeddedWorkbenchTab(activeTab)) return
    if (showActivity || showResult || Boolean(intro) || showSceneDebug) return
    const api = getEmbeddedWebApi()
    if (!api) return
    const browserOnline = typeof navigator === 'undefined' ? true : navigator.onLine
    if (browserOnline && !online) {
      setOnline(true)
    }
    if (!browserOnline) return
    const status = embeddedStatusRef.current
    const needsShow =
      !online ||
      status.state === 'idle' ||
      status.state === 'offline' ||
      status.state === 'error' ||
      status.tab !== activeTab
    if (needsShow) {
      lastEmbeddedTargetRef.current = { tab: activeTab, subPath: embeddedSubPath }
      void api
        .show({ tab: activeTab, subPath: embeddedSubPath, theme })
        .then(nextStatus => {
          embeddedStatusRef.current = nextStatus
          setEmbeddedStatus(nextStatus)
        })
        .catch(() => {
          const nextStatus: EmbeddedWebStatus = { state: 'error', tab: activeTab }
          embeddedStatusRef.current = nextStatus
          setEmbeddedStatus(nextStatus)
        })
      return
    }
    void api.reload().catch(() => undefined)
  }, [activeTab, embeddedSubPath, intro, online, showActivity, showResult, showSceneDebug, theme])

  const activeWebOverlayOpen =
    isEmbeddedWorkbenchTab(activeTab) &&
    (activeTab === 'calendar' || activeTab === 'activities' || activeTab === 'performance' || activeTab === 'me')
      ? embeddedWebOverlays[activeTab]
      : false

  const embeddedRefreshShortcutActive =
    isEmbeddedWorkbenchTab(activeTab) &&
    !embeddedBlocked &&
    !anyOverlayModalOpen &&
    !activeWebOverlayOpen

  useEffect(() => {
    if (typeof window === 'undefined' || !embeddedRefreshShortcutActive) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat) return
      if (!isEmbeddedRefreshShortcut(event)) return
      if (typeof document !== 'undefined' && document.querySelector('dialog[open], [aria-modal="true"]')) {
        return
      }
      event.preventDefault()
      handleRefreshEmbedded()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [embeddedRefreshShortcutActive, handleRefreshEmbedded])

  const handleOpenCloudDetail = (cloudActivityId: string) => {
    const subPath = `/performance/activity?activityId=${encodeURIComponent(cloudActivityId)}&from=activitys`
    const alreadyOnExactTarget =
      activeTab === 'activities' &&
      embeddedSubPath === subPath &&
      !embeddedBlocked
    navigateTab('activities', subPath)
    if (alreadyOnExactTarget && online) {
      trainingEmbeddedNeedsRefreshRef.current = false
      const api = getEmbeddedWebApi()
      if (!api) return
      const status = embeddedStatusRef.current
      if (status.state === 'idle' || status.state === 'offline' || status.state === 'error' || status.tab !== 'activities') {
        lastEmbeddedTargetRef.current = { tab: 'activities', subPath }
        void api
          .show({ tab: 'activities', subPath, theme })
          .then(nextStatus => {
            embeddedStatusRef.current = nextStatus
            setEmbeddedStatus(nextStatus)
          })
          .catch(() => {
            const nextStatus: EmbeddedWebStatus = { state: 'error', tab: 'activities' }
            embeddedStatusRef.current = nextStatus
            setEmbeddedStatus(nextStatus)
          })
      } else {
        void api.reload().catch(() => undefined)
      }
    }
  }

  const [inRideSettingsOpen, setInRideSettingsOpen] = useState(false)

  const reconnect = async (kind: DeviceKind) => {
    const binding = runtime.bindings?.[kind]
    if (!binding) throw new Error('没有可用的已绑定设备')
    const runtimeBridge = typeof window !== 'undefined' ? window.cycleStopDesktop : undefined
    if (isActivityActive && typeof runtimeBridge?.reconnectDevice === 'function') {
      await runtimeBridge.reconnectDevice({ kind, deviceId: binding.id })
      return
    }
    await runtime.connectDevice(kind, binding.id)
  }

  const scanDevicesInRide = async (options?: { kind?: DeviceKind; timeoutSeconds?: number }) => {
    const runtimeBridge = typeof window !== 'undefined' ? window.cycleStopDesktop : undefined
    if (typeof runtimeBridge?.scanDevices === 'function') {
      return runtimeBridge.scanDevices(options)
    }
    return undefined
  }

  const connectDeviceInRide = async (kind: DeviceKind, deviceId: string, generation: number) => {
    const runtimeBridge = typeof window !== 'undefined' ? window.cycleStopDesktop : undefined
    if (typeof runtimeBridge?.connectDevice === 'function') {
      return runtimeBridge.connectDevice({ kind, deviceId, generation })
    }
    return runtime.connectDevice(kind, deviceId)
  }

  const disconnectDeviceInRide = async (kind: DeviceKind) => {
    const runtimeBridge = typeof window !== 'undefined' ? window.cycleStopDesktop : undefined
    if (typeof runtimeBridge?.disconnectDevice === 'function') {
      return runtimeBridge.disconnectDevice({ kind })
    }
    return runtime.disconnectDevice(kind)
  }

  const activeSceneId =
    activitySession?.kind === 'segment_sim'
      ? activitySession.segment.worldBinding?.worldId ?? activitySession.segment.id
      : activitySession?.sceneSegment?.worldBinding?.worldId ?? activitySession?.sceneSegment?.id ?? null

  const openFeedbackModal = (preset: FeedbackModalPreset = {}) => {
    setFeedbackModalPreset(preset)
  }

  // Strictly isolate App version from Rust core runtime_version (never fallback to runtime.health?.runtime_version).
  const feedbackAppVersion = updateState?.currentVersion ?? '0.9.0'
  const feedbackDevicePreview = (() => {
    const trainerConn = runtime.snapshot?.devices.trainer_connection
    const trainerLabel = runtime.snapshot?.devices.trainer?.label ?? runtime.bindings?.trainer?.label
    const hrConn = runtime.snapshot?.devices.hr_connection
    const hrLabel = runtime.snapshot?.devices.heart_rate?.label ?? runtime.bindings?.heart_rate?.label
    const trainerText = trainerConn === 'connected' ? (trainerLabel || '已连接') : '未连接'
    const hrText = hrConn === 'connected' ? (hrLabel || '已连接') : '未连接'
    return `骑行台：${trainerText} · 心率：${hrText}`
  })()

  const showShellChrome = !immersiveChrome
  const showNativeShellWidgets = shouldRenderNativeRadialFab({ activeTab, immersiveChrome, showResult })

  return (
    <div className="app-viewport" data-platform={platform}>
      <div
        className={`wb-shell cs-shell-6ch design-canvas${showActivity ? ' wb-shell--immersive design-canvas--activity' : ''}${minimalActive ? ' design-canvas--minimal' : ''}`}
        data-view={showActivity ? 'activity' : showResult ? 'result' : activeTab}
      >
        {showShellChrome && (
          <TopChromeBar
            platform={platform}
            activeTab={activeTab}
            embeddedSubPath={embeddedSubPath}
            isActivityActive={isActivityActive}
            showResult={showResult}
            embeddedStatus={embeddedStatus}
            onBackFromMe={() => requestGuardedSquadExit(() => navigateTab(returnChannelBeforeMe))}
            onRefreshEmbedded={handleRefreshEmbedded}
          />
        )}

        {/* Stable Activity HUD toolbar anchor (+ Assistant voice dock when enabled) */}
        <div className="product-assistant-anchor" hidden={minimalActive || !showActivity}>
          <div className="activity-toolbar-leading" ref={setLeading} hidden={!showActivity} />
          {ASSISTANT_CLIENT_ENABLED && <AgentDock identity={account.identity} pttListening={pttListening} />}
          <div className="activity-toolbar-trailing" ref={setTrailing} hidden={!showActivity} />
        </div>

        <div className={showShellChrome ? 'cs-shell-body' : 'cs-shell-body cs-shell-body--immersive'}>
          {showShellChrome && (
            <LeftRailShell
              activeChannel={activeTab}
              onSelectChannel={ch => requestGuardedSquadExit(() => navigateTab(ch))}
              theme={theme}
              onToggleTheme={handleToggleTheme}
              runtime={runtime}
              account={account}
              online={online}
              rideOrCountdownLocked={rideOrCountdownLocked}
              updateState={updateState}
              topSheetOpen={topSheetOpen}
              avatarSheetOpen={avatarSheetOpen}
              onOpenDevicesSheet={() => {
                if (topSheetOpen && topSheetTab === 'devices') {
                  setTopSheetTab(null)
                  setPendingLaunch(null)
                } else {
                  openTopSheet('devices', null)
                }
              }}
              onToggleAvatarSheet={() => {
                if (topSheetOpen) {
                  setTopSheetTab(null)
                  setPendingLaunch(null)
                }
                setAvatarSheetOpen(prev => !prev)
              }}
            />
          )}

          {showResult ? (
            <RideResultView
              result={runtime.result}
              activityId={
                runtime.result?.activityId ??
                runtime.snapshot?.result.activityId ??
                sessionId ??
                runtime.desktopEnd?.sessionId ??
                null
              }
              plannedWorkoutId={activePlannedWorkoutId}
              sceneId={activeSceneId}
              packSelectionAnalytics={openPacks.analyticsPayload}
              fitRecording={runtime.snapshot?.fit_recording ?? null}
              identity={account.identity}
              unavailable={resultUnavailable}
              fallback={runtime.desktopEnd}
              persistWarning={Boolean(
                persistError &&
                  (persistError.activityId === runtime.result?.activityId ||
                    persistError.activityId === runtime.snapshot?.result.activityId ||
                    persistError.activityId === sessionId ||
                    persistError.activityId === runtime.desktopEnd?.sessionId)
              )}
              pendingUploadCount={pendingUploadCount}
              backToSegments={backToSegments}
              onOpenCloudDetail={handleOpenCloudDetail}
              onFitUploaded={handleFitUploaded}
              onOpenLocalHistory={() => setLocalHistoryOpen(true)}
              onOpenFeedback={preset => openFeedbackModal(preset)}
              onDiscarded={() => {
                refreshLocalHistory()
                showSquadToast('已放弃并删除本次本地活动')
                navigateTab('today')
              }}
              onBack={() => navigateCourse(backToSegments ? 'segments' : 'workouts')}
              onHome={() => navigateTab('today')}
            />
          ) : showActivity && activitySession ? (
            <ActivityPage
              session={activitySession}
              telemetryStore={telemetryStore}
              peerStore={peerStore}
              squadStartGate={squadStartGate}
              onSquadStartGo={() => void executeSquadGo()}
              onCancelSquadStartGate={handleCancelSquadStartGate}
              preferences={account.preferences}
              activeHudPack={activeActivityHudPack}
              availableHudPacks={openPacks.loaded.huds.list()}
              onSelectHudPack={key => openPacks.selectPack('hud', key)}
              packSelectionAnalytics={openPacks.analyticsPayload}
              activeRiderPack={activeRiderPackRuntime.selection}
              activeSkinPackName={activeSkinPackName}
              activeRiderPackName={activeRiderPackName}
              weightKg={weightKg}
              onUpdatePreferences={account.updatePreferences}
              onLiveGraphicsRuntimeChange={setLiveGraphicsRuntime}
              toolbarSlots={{ leading, trailing }}
              onActivityView={activityViewMounted}
              onMinimalModeChange={handleMinimalModeChange}
              minimalExitSignal={minimalExitSignal}
              minimalEnterSignal={minimalEnterSignal}
              onLoadingStatus={handleSceneLoadingStatus}
              onStageTimings={handleSceneStageTimings}
              onSceneReady={sceneBecameReady}
              modalOpen={anyOverlayModalOpen}
              bindings={runtime.bindings}
              onReconnect={reconnect}
              onScanDevices={scanDevicesInRide}
              onConnectDevice={connectDeviceInRide}
              onDisconnectDevice={disconnectDeviceInRide}
              onSettingsOpenChange={setInRideSettingsOpen}
              voiceStatus={
                ASSISTANT_CLIENT_ENABLED && (runtime.assistant.binding || runtime.assistant.status.state === 'connected')
                  ? connectionLabel(runtime.assistant.status.state)
                  : undefined
              }
              hostReady={runtime.ready}
              runtimeStatus={runtime.status}
              endFallbackError={runtime.endFallbackError}
              busy={runtime.busy}
              onIntensity={runtime.setIntensity}
              onEnterSegment={runtime.enterSegment}
              onTrainerDifficulty={runtime.setTrainerDifficulty}
              onMode={runtime.setMode}
              onPause={runtime.pause}
              onResume={runtime.resume}
              onSkip={runtime.skip}
              onEnd={handleEndActivity}
            />
          ) : (
            <main
              className={isEmbeddedWorkbenchTab(activeTab) ? 'wb-main cs-stage wb-main--embedded' : 'wb-main cs-stage'}
              hidden={showSceneDebug}
            >
              {showNativeShellWidgets && (
                <NativeTopRightPills
                  runtime={runtime}
                  todayStatus={todayStatus}
                  online={online}
                  topSheetTab={topSheetTab}
                  onOpenTopSheet={tab => {
                    if (topSheetTab === tab) {
                      setTopSheetTab(null)
                      setPendingLaunch(null)
                    } else {
                      openTopSheet(tab, null)
                    }
                  }}
                />
              )}

              {activeTab === 'today' && (
                <NativeHomePage
                  account={account}
                  online={online}
                  isActivityActive={isActivityActive}
                  localHistory={localHistory}
                  pendingUploadCount={pendingUploadCount}
                  planRefreshToken={planRefreshToken}
                  segments={effectiveSegments}
                  onResumeActivity={() => setRestoreAttempt(v => v + 1)}
                  onOpenWorkoutDrawer={(workout, plannedWorkoutId) =>
                    setLaunchModal({ kind: 'workout', workout, plannedWorkoutId })
                  }
                  onOpenSegmentLaunch={(sceneId, initialSegmentId) =>
                    setLaunchModal({ kind: 'segment', sceneId, initialSegmentId })
                  }
                  onOpenLocalHistory={() => setLocalHistoryOpen(true)}
                  onRequestLogin={triggerIdentityLogin}
                  onQuickDrawerOpenChange={setHomeQuickDrawerOpen}
                  onNavigateTab={(tab, subPath) => navigateTab(tab, subPath)}
                  onNavigateCourse={navigateCourse}
                  skinHeroUrl={openPacks.activeSkinHeroUrl}
                  skinScrimGradient={openPacks.activeSkinScrimGradient}
                  skinHeroAlt={activeSkinPackName}
                  skinHeroTone={openPacks.activeSkinHeroTone}
                  skinPackId={openPacks.selections.skin?.manifest.id ?? null}
                />
              )}

              {activeTab === 'courses' && (
                <NativeCoursePage
                  localHistory={localHistory}
                  online={online}
                  activeDrawer={launchModal}
                  favoriteIds={favoriteIds}
                  onToggleFavorite={toggleFavorite}
                  onSelectWorkout={(workout, chainWorkouts) =>
                    setLaunchModal({
                      kind: 'workout',
                      workout,
                      chainWorkouts: chainWorkouts ? [...chainWorkouts] : undefined
                    })
                  }
                  onOpenPersonalCourses={() => navigateTab('calendar', '/performance/calendar?studio=1')}
                  galleryPaused={courseGalleryPaused}
                />
              )}

              {activeTab === 'segments' && (
                <NativeSegmentsPage
                  segments={effectiveSegments}
                  earnedScenes={earnedScenes}
                  openPacks={openPacks}
                  launchModalOpen={Boolean(launchModal)}
                  medalsSheetOpen={medalsSheetOpen}
                  activityActive={sceneDebugActivityActive}
                  qualityPreset={
                    account.preferences.graphics?.preset === 'low' || account.preferences.qualityPreset === 'low'
                      ? 'low'
                      : account.preferences.graphics?.preset === 'standard' || account.preferences.qualityPreset === 'standard'
                        ? 'standard'
                        : 'high'
                  }
                  isConstrainedGraphicsRuntime={
                    account.preferences.graphics?.renderEngine === 'webgpu_compat' ||
                    account.preferences.graphicsRuntime?.effectiveEngine === 'webgpu_compat'
                  }
                  atmospherePreferences={account.preferences.sceneAtmospherePreferences}
                  onPersistAtmospherePreferences={next => {
                    void account.updatePreferences({ sceneAtmospherePreferences: next }).catch(() => undefined)
                  }}
                  onOpenMedalsSheet={() => setMedalsSheetOpen(true)}
                  onSelectScene={(sceneId: SceneBadgeId, initialSegmentId?: string, initialAtmosphereId?: string | null) =>
                    setLaunchModal({ kind: 'segment', sceneId, initialSegmentId, initialAtmosphereId })
                  }
                  onRoamSegment={
                    account.preferences.sceneDebugEnabled === true
                      ? (segment, atmosphereId) => openSceneDebug(segment, atmosphereId)
                      : undefined
                  }
                />
              )}

              {isEmbeddedWorkbenchTab(activeTab) && embeddedOffline && (
                <EmbeddedOfflineFallback
                  tab={activeTab}
                  status={embeddedStatus}
                  localRideCount={localHistory.length}
                  pendingUploadCount={pendingUploadCount}
                  onReload={() => {
                    if (navigator.onLine) {
                      handleRefreshEmbedded()
                    }
                  }}
                  onGoHome={() => navigateTab('today')}
                  onGoCourse={() => navigateCourse('workouts')}
                  onOpenLocalHistory={() => setLocalHistoryOpen(true)}
                />
              )}

              {showNativeShellWidgets && (
                <RadialFabD1
                  activeChannel={activeTab === 'me' ? 'today' : activeTab}
                  hidden={anyOverlayModalOpen || isInGuardedSquadSession}
                  onSelectChannel={ch => requestGuardedSquadExit(() => navigateTab(ch))}
                />
              )}
            </main>
          )}
        </div>

        {/* Freeze-frame backing layer under overlays when WebContentsView is hidden (0 occlusion / 0 flicker) */}
        {showShellChrome && isEmbeddedWorkbenchTab(activeTab) && embeddedFreezeActive && !embeddedOffline && (
          <div
            className="cs-embedded-freeze-layer"
            aria-hidden="true"
            data-testid="embedded-freeze-frame"
          >
            {embeddedFreezeFrame && (
              <img className="cs-embedded-freeze-img" src={embeddedFreezeFrame} alt="" />
            )}
          </div>
        )}

        {!showActivity && runtime.status.state !== 'ready' && (
          <section className="wb-status-bar" aria-live="polite">
            <span>{runtime.status.state === 'starting' ? '训练服务正在启动…' : '训练服务暂不可用，可在左下角设置查看详情。'}</span>
          </section>
        )}
        {!showActivity && runtime.endFallbackError && (
          <div className="wb-status-bar wb-status-bar--error" role="alert">
            {runtime.endFallbackError}
          </div>
        )}
        {!showActivity && !runtime.endFallbackError && runtime.error && runtime.status.state === 'ready' && (
          <div className="wb-status-bar wb-status-bar--error" role="alert">
            {runtime.error.includes('ACCOUNT_SCOPE_CHANGED')
              ? '账号范围已变更，请核对当前 FTP 后重新开始训练。'
              : '操作未完成，请检查设备或在设置中查看详情。'}
          </div>
        )}

        {!showActivity && !showResult && (
          <LaunchModal
            target={launchModal}
            segments={effectiveSegments}
            earnedScenes={earnedScenes}
            runtime={runtime}
            account={account}
            openPacks={openPacks}
            peerStore={peerStore}
            online={online}
            devicePopoverOpen={topSheetOpen}
            favoriteIds={favoriteIds}
            completedCounts={workoutCompletedCounts}
            onToggleFavorite={toggleFavorite}
            onSwitchWorkout={nextWorkout =>
              setLaunchModal(prev =>
                prev && prev.kind === 'workout' ? { ...prev, workout: nextWorkout } : prev
              )
            }
            onClose={() => {
              setLaunchModal(null)
              setPendingLaunch(null)
            }}
            onRequestGuardedLeave={() => requestGuardedSquadExit(() => undefined)}
            onOpenDevicePopover={openDevicePopover}
            onOpenRiderGarage={() => setRiderGarageOpen(true)}
            onStartActivity={acceptSession}
            onLaunchIntro={launchIntro}
            onSceneDebug={seg => openSceneDebug(seg)}
            onRequestLogin={() => {
              setLaunchModal(null)
              triggerIdentityLogin()
            }}
            onSquadLaunchConfigChange={config => {
              squadLaunchConfigRef.current = config
            }}
          />
        )}

        {squadToast && (
          <div className="wb-squad-toast" role="status" data-testid="squad-toast">
            {squadToast}
          </div>
        )}

        {localHistoryOpen && (
          <div className="wb-modal-overlay" onClick={() => setLocalHistoryOpen(false)} role="dialog" aria-modal="true" aria-label="本地骑行记录与 FIT">
            <div className="wb-modal-sheet" onClick={e => e.stopPropagation()}>
              <div className="wb-modal-sheet__head">
                <strong style={{ fontSize: 15 }}>本地骑行记录与 FIT 队列</strong>
                <button type="button" className="wb-icon-btn" onClick={() => setLocalHistoryOpen(false)} aria-label="关闭本地记录">
                  <IconX size={15} />
                </button>
              </div>
              <div className="wb-modal-sheet__body">
                <HistoryPage
                  key={account.scope}
                  identity={account.identity}
                  embeddedInModal
                  packSelectionAnalytics={openPacks.analyticsPayload}
                  onOpenCloudDetail={cloudActivityId => {
                    setLocalHistoryOpen(false)
                    handleOpenCloudDetail(cloudActivityId)
                  }}
                  onFitUploaded={handleFitUploaded}
                />
              </div>
            </div>
          </div>
        )}

        <MedalsWallSheet
          open={medalsSheetOpen}
          earnedScenes={earnedScenes}
          onClose={() => setMedalsSheetOpen(false)}
          onSelectScene={sceneId => setLaunchModal({ kind: 'segment', sceneId })}
        />

        <TopPulseDeviceSheet
          open={topSheetOpen}
          activeTab={topSheetTab ?? 'pulse'}
          onTabChange={tab => setTopSheetTab(tab)}
          runtime={runtime}
          account={account}
          todayStatus={todayStatus}
          online={online}
          scanRequested={deviceScanRequested}
          scanError={deviceScanError}
          pendingLaunch={pendingLaunch}
          onDiscover={discoverDevices}
          onOpenFeedback={preset => {
            setTopSheetTab(null)
            openFeedbackModal(preset)
          }}
          onRefreshTodayStatus={handleRefreshTodayStatus}
          onClose={() => {
            setTopSheetTab(null)
            setPendingLaunch(null)
          }}
          onClearPendingLaunch={() => setPendingLaunch(null)}
        />

        <AvatarSystemSheet
          open={avatarSheetOpen}
          account={account}
          online={online}
          rideOrCountdownLocked={rideOrCountdownLocked}
          pendingUploadCount={pendingUploadCount}
          updateState={updateState}
          cloudState={cloudState}
          appVersion={feedbackAppVersion}
          platform={platform}
          onClose={() => setAvatarSheetOpen(false)}
          onLogin={triggerIdentityLogin}
          onRefreshIdentity={() => void window.cycleStopDesktop?.identityRefresh?.().catch(() => undefined)}
          onLogout={() => void window.cycleStopDesktop?.identityLogout?.().catch(() => undefined)}
          onOpenNicknameEdit={() => setNicknameModalOpen(true)}
          onOpenRiderGarage={() => setRiderGarageOpen(true)}
          onOpenMeSubpage={openMeSubpage}
          onOpenLocalHistory={() => setLocalHistoryOpen(true)}
          onOpenSettings={() => {
            setSettingsFocusUpdates(false)
            setSettingsOpen(true)
          }}
          onOpenUpdateSettings={() => {
            setSettingsFocusUpdates(true)
            setSettingsOpen(true)
          }}
          onOpenAboutCredits={() => setAboutCreditsOpen(true)}
          onOpenFeedback={() => openFeedbackModal()}
        />

        <AboutCreditsModal
          open={aboutCreditsOpen}
          openPacks={openPacks}
          appVersion={feedbackAppVersion}
          platform={platform}
          onClose={() => setAboutCreditsOpen(false)}
        />

        {settingsOpen && (
          <SettingsModal
            account={account}
            online={online}
            runtime={runtime}
            telemetryStore={telemetryStore}
            openPacks={openPacks}
            theme={theme}
            themeMode={themeMode}
            onSelectThemeMode={handleSelectThemeMode}
            onToggleTheme={handleToggleTheme}
            activityActive={sceneDebugActivityActive}
            liveGraphicsRuntime={liveGraphicsRuntime}
            escapeDisabled={nicknameModalOpen || feedbackModalOpen}
            onSceneDebug={() => openSceneDebug(null)}
            onOpenRiderGarage={() => {
              setSettingsOpen(false)
              setSettingsFocusUpdates(false)
              setRiderGarageOpen(true)
            }}
            onOpenNicknameEdit={() => setNicknameModalOpen(true)}
            onOpenFeedback={preset => openFeedbackModal(preset)}
            updateState={updateState}
            focusUpdates={settingsFocusUpdates}
            onCheckUpdate={handleCheckUpdate}
            onDismissUpdate={handleDismissUpdate}
            onOpenUpdateDownload={handleOpenUpdateDownload}
            onClose={() => {
              setSettingsOpen(false)
              setSettingsFocusUpdates(false)
            }}
          />
        )}

        {riderGarageOpen && (
          <RiderGarageModal
            account={account}
            openPacks={openPacks}
            theme={theme}
            online={online}
            escapeDisabled={nicknameModalOpen || feedbackModalOpen}
            onOpenNicknameEdit={() => setNicknameModalOpen(true)}
            onClose={() => setRiderGarageOpen(false)}
          />
        )}

        {nicknameModalOpen && (
          <AccountNicknameModal
            currentNickname={account.identity.user?.nickname ?? null}
            online={online}
            isReady={account.identity.status === 'ready'}
            onSaved={user => {
              if (user.nickname) {
                showSquadToast(`昵称已更新为「${user.nickname}」`)
              }
            }}
            onClose={() => setNicknameModalOpen(false)}
          />
        )}

        {feedbackModalOpen && (
          <FeedbackModal
            online={online}
            isReady={account.identity.status === 'ready'}
            platform={platform}
            appVersion={feedbackAppVersion}
            devicePreview={feedbackDevicePreview}
            initialPreset={feedbackModalPreset}
            onClose={() => setFeedbackModalPreset(null)}
          />
        )}

        {debugScene && showSceneDebug && (
          <SceneDebugWalkthrough
            segments={effectiveSegments}
            loadSegments={loadDebugSegments}
            segment={debugScene.segment}
            weightKg={weightKg}
            initialQuality={
              account.preferences.graphics?.preset === 'low' || account.preferences.qualityPreset === 'low'
                ? 'low'
                : account.preferences.graphics?.preset === 'standard' || account.preferences.qualityPreset === 'standard'
                  ? 'standard'
                  : 'high'
            }
            initialAtmosphereId={debugScene.atmosphereId ?? null}
            atmospherePreferences={account.preferences.sceneAtmospherePreferences}
            onPersistAtmospherePreferences={next => {
              void account.updatePreferences({ sceneAtmospherePreferences: next }).catch(() => undefined)
            }}
            riderAppearance={account.preferences.riderAppearance}
            onLaunchSegment={(seg, atmosphereId) => {
              setDebugScene(null)
              setLaunchModal({
                kind: 'segment',
                sceneId: resolveSceneVisualId(seg.worldBinding?.worldId ?? seg.id),
                initialSegmentId: seg.id,
                initialAtmosphereId: atmosphereId ?? null
              })
            }}
            onExit={() => setDebugScene(null)}
          />
        )}
      </div>

      {pendingGuardedExit && (
        <div
          className="cs-guarded-exit-backdrop"
          role="alertdialog"
          aria-modal="true"
          aria-label="确认退出当前团骑房间"
          data-testid="squad-exit-confirm-modal"
          onClick={() => setPendingGuardedExit(null)}
        >
          <div className="wb-confirm-dialog cs-guarded-exit-dialog" onClick={e => e.stopPropagation()}>
            <h3 className="wb-confirm-dialog__title">确认退出当前团骑房间？</h3>
            <p className="wb-confirm-dialog__desc">
              {squadStartGate
                ? '正在进行 8 秒团骑齐发倒数，确认中止倒数并退出当前团骑房间？'
                : '确认退出 6 席位集结室并释放当前席位？若你是房主，房主权限将自动顺延给其他在线队友。'}
            </p>
            <div className="wb-confirm-dialog__actions">
              <button
                type="button"
                className="wb-btn-sm"
                onClick={() => setPendingGuardedExit(null)}
                data-testid="squad-exit-confirm-stay"
              >
                留在房间
              </button>
              <button
                type="button"
                className="wb-btn-danger"
                onClick={handleConfirmGuardedExit}
                data-testid="squad-exit-confirm-leave"
              >
                确认退出
              </button>
            </div>
          </div>
        </div>
      )}

      {intro && (
        <ActivityIntroOverlay
          {...intro.presentation}
          packMode={openPacks.mode}
          settingsOpen={inRideSettingsOpen}
          activityMounted={intro.activityMounted}
          sceneReady={intro.sceneReady}
          loadingStatus={intro.loadingStatus}
          escapeBlocked={anyOverlayModalOpen}
          onSwitchToMinimal={handleLoadingSwitchToMinimal}
          onReturnToPrep={closeIntro}
          onDismiss={closeIntro}
        />
      )}
    </div>
  )
}
