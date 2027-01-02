import { cameraModes } from './activity/cameraModes'
import { startControlTiming, type ControlTiming } from '../../shared/controlTiming'
import { useEffect, useLayoutEffect, useId, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode, type Ref } from 'react'
import { createPortal } from 'react-dom'
import { ActivityViewport, type ActivityViewMode } from './activity/ActivityViewport'
import { liveMetric, type ActivityTelemetryStore, type TelemetrySample } from './activity/telemetryStore'
import { DualRingGauge } from './activity/DualRingGauge'
import { CockpitHudOverlay } from './activity/CockpitHudOverlay'
import { resolveHudV2CompositionMode } from './activity/hudV2/HudV2Compositions'
import { createEndHold, END_HOLD_MS } from './activity/endHold'
import {
  getLocalizedPackName,
  packSelectionKeyEquals,
  type PackSelectionAnalyticsPayload,
  type PackSelectionKey,
  type VerifiedPack
} from '../../shared/openPacks'
import type { CameraMode } from './activity/ThreeSceneLayer'
import type { RiderPackSelection } from './activity/cyclist/proceduralRiderAssembler'
import type { DeviceBindings, DeviceKind, FtpSource, Preferences, RuntimeStatus, Snapshot } from './api'
import type { CatalogWorkout } from './workoutCatalog'
import type { WorkoutPowerTarget, WorkoutStep } from './workoutTypes'
import { buildZoneColorStops, getFtpZone } from './workoutZones'
import { formatDuration } from './formatDuration'
import { ftpSourceLabel } from './components/accountFacts'
import { SegmentHeader, SectorRail, segmentCadence, segmentHeart, segmentPower } from './activity/SegmentHud'
import { SegmentElevationDock, type SquadDockPeer } from './activity/SegmentElevationDock'
import { SquadCard } from './activity/SquadCard'
import { SquadStartCountdownOverlay, type SquadStartGate } from './activity/SquadStartCountdownOverlay'
import type { SquadPeerStore } from './activity/squadPeerStore'
import {
  hasContinuousLoop,
  type LaoshanSummerMode,
  type LongjingSpringMode
} from './activity/worldSceneRegistry'
import {
  getSceneChoiceSpec,
  getWorldAtmosphereSpec,
  resolveSceneChoiceWireParams,
  type SayramSeason,
  type SceneChoiceId
} from '../../shared/sceneWeather'
import { saveWorldAtmospherePreference } from './atmospherePreferences'
import { MinimalBikeComputer } from './activity/MinimalBikeComputer'
import type {
  GraphicsRuntimeSnapshot,
  MinimalLayout,
  MinimalWindowMode,
  RideRenderSummary
} from '../../shared/contracts'
import type { LoadingStatusMessage, StageTimingMap } from '../../shared/loadingProtocol'
import {
  applyPresetSelection,
  defaultGraphicsRuntimeSnapshot,
  formatEngineHudTag,
  formatRestrictionReasonZh,
  normalizeGraphicsPreferences,
  resolveFpsPillTone,
  type GraphicsPreset
} from '../../shared/graphicsPreferences'
import {
  ACTIVITY_DRAWER_OBSERVED_SELECTORS,
  measureActivityDrawerGeometryFromDom,
  resolveInRideSettingsDrawerLayout,
  type MeasuredDrawerGeometry
} from './activity/inRideSettingsDrawerLayout'
import { getAlpineLakesideLengthMeters } from '../../shared/pacerPhysics'
import { ASSISTANT_CLIENT_ENABLED } from '../../shared/featureFlags'
import { LOCAL_VOICE_PTT_DEFAULTS } from '../../shared/runtimeBridge'
import type { CatalogSegment } from '../../shared/segmentContracts'
import { shouldSuppressPttShortcut } from './localPttMic'
import './ActivityPage.css'

export type WorkoutSession = {
  kind?: 'workout'
  workout: CatalogWorkout
  ftp: number
  ftpSource?: FtpSource
  intensity: number
  controlMode: 'ERG' | 'FREE_RIDE'
  sceneSegment?: CatalogSegment | null
  pairedSceneSegment?: CatalogSegment | null
  laoshanSummer?: LaoshanSummerMode
  longjingSpring?: LongjingSpringMode
  sayramSeason?: SayramSeason
}

export type ActivitySession =
  | WorkoutSession
  | {
      kind: 'segment_sim'
      segment: CatalogSegment
      pairedSegment?: CatalogSegment | null
      ftp: number
      ftpSource?: FtpSource
      laoshanSummer?: LaoshanSummerMode
      longjingSpring?: LongjingSpringMode
      sayramSeason?: SayramSeason
    }

type ActivityPageProps = {
  session: ActivitySession
  telemetryStore: ActivityTelemetryStore
  peerStore?: SquadPeerStore
  squadStartGate?: SquadStartGate | null
  onSquadStartGo?(): void
  onCancelSquadStartGate?(): void
  preferences?: Preferences
  activeHudPack?: VerifiedPack<'hud'> | null
  availableHudPacks?: readonly VerifiedPack<'hud'>[]
  onSelectHudPack?(key: PackSelectionKey): Promise<{ ok: boolean; reason?: string }>
  packSelectionAnalytics?: PackSelectionAnalyticsPayload
  activeRiderPack?: RiderPackSelection | null
  activeSkinPackName?: string | null
  activeRiderPackName?: string | null
  weightKg?: number
  onUpdatePreferences?(patch: Partial<Preferences>): Promise<void>
  onLiveGraphicsRuntimeChange?(snapshot: GraphicsRuntimeSnapshot | null): void
  toolbarSlots?: { leading: HTMLElement | null; trailing: HTMLElement | null }
  modalOpen?: boolean
  initialViewMode?: ActivityViewMode
  onActivityView?(view: ActivityViewMode): void
  onMinimalModeChange?(mode: MinimalWindowMode): void
  minimalExitSignal?: number
  minimalEnterSignal?: number
  onLoadingStatus?(status: LoadingStatusMessage): void
  onStageTimings?(timings: StageTimingMap, totalMs: number): void
  onSceneReady?(): void
  hostReady?: boolean
  voiceStatus?: string
  voicePttEnabled?: boolean
  onVoicePttStart?(): void
  onVoicePttStop?(): void
  onVoicePttCancel?(): void
  bindings?: DeviceBindings | null
  onReconnect?(kind: DeviceKind): Promise<void>
  onScanDevices?(options?: { kind?: DeviceKind; timeoutSeconds?: number }): Promise<unknown>
  onConnectDevice?(kind: DeviceKind, deviceId: string, generation: number): Promise<unknown>
  onDisconnectDevice?(kind: DeviceKind): Promise<unknown>
  onSettingsOpenChange?(open: boolean): void
  renderSceneSlot?(telemetry: Pick<ActivityTelemetryStore, 'readLatest'>): ReactNode
  runtimeStatus: RuntimeStatus
  endFallbackError?: string | null
  busy: boolean
  onIntensity(percent: number, timing?: ControlTiming): Promise<void>
  onEnterSegment?(): Promise<void>
  onTrainerDifficulty?(percent: number): Promise<void>
  onMode(mode: 'erg' | 'free_ride' | 'sim', timing?: ControlTiming): Promise<void>
  onPause(): Promise<void>
  onResume(): Promise<void>
  onSkip(): Promise<void>
  onEnd(): Promise<void>
}

const CHART_WIDTH = 704
const CHART_LEFT = 54
const CHART_ROW_HEIGHT = 72

export type ActivityShortcutAction =
  | { type: 'difficulty'; delta: -5 | 5 }
  | { type: 'intensity'; delta: -1 | 1 }
  | { type: 'toggle_pause' }
  | { type: 'voice_ptt_start' }
  | { type: 'toggle_minimal' }
  | { type: 'cycle_camera' }
  | null

/**
 * Pure Option A keyboard shortcut resolver for ActivityPage (`WP-M2-05`).
 *
 * Safety invariant:
 * - `Space` NEVER triggers `toggle_pause` (no accidental `free_ride` resistance drop during ERG/SIM);
 *   it exclusively triggers Push-to-Talk when `voicePttEnabled` is active.
 * - Ride Pause / Resume is bound strictly to `P` (`LOCAL_VOICE_PTT_DEFAULTS.fallbackPauseKey`).
 * - Both `Space` and `P` are suppressed when focus is inside editable inputs or open modals.
 */
/**
 * Returns true when `Space` keydown/keyup on ActivityPage MUST call `event.preventDefault()`
 * so Chromium never synthesizes a `<button>` click (Pause / Free Ride / End) on `keyup`.
 * Only allows native Space input inside editable text controls (`input`/`textarea`/`select`/`contentEditable`)
 * or when a modal/settings dialog is open.
 */
export function shouldPreventActivitySpaceDefault(
  event: Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'target'>,
  modalOrSettingsOpen: boolean
): boolean {
  const isSpace = event.code === 'Space' || event.key === LOCAL_VOICE_PTT_DEFAULTS.triggerKey
  if (!isSpace) return false
  if (event.metaKey || event.ctrlKey || event.altKey || modalOrSettingsOpen) return false
  return !shouldSuppressPttShortcut(event.target)
}

/**
 * Resolves the ActivityPage keydown action BEFORE calling `event.preventDefault()` on Space,
 * so `event.defaultPrevented` is never mutated before `resolveActivityShortcutAction` inspects it (`#102`),
 * while still preventing Chromium from synthesizing `<button>` clicks on Space (`P0-8`).
 */
export function dispatchActivityKeydown(
  event: Pick<KeyboardEvent, 'key' | 'code' | 'defaultPrevented' | 'repeat' | 'metaKey' | 'ctrlKey' | 'altKey' | 'target' | 'preventDefault'>,
  context: {
    modalOrSettingsOpen: boolean
    canDifficulty: boolean
    canIntensity: boolean
    canPause: boolean
    viewMode: ActivityViewMode
    voicePttEnabled: boolean
    isInteractiveTarget?: boolean
  }
): ActivityShortcutAction {
  const action = resolveActivityShortcutAction(event, context)
  if (shouldPreventActivitySpaceDefault(event, context.modalOrSettingsOpen)) {
    event.preventDefault()
  }
  return action
}

export function resolveActivityShortcutAction(
  event: Pick<KeyboardEvent, 'key' | 'code' | 'defaultPrevented' | 'repeat' | 'metaKey' | 'ctrlKey' | 'altKey' | 'target'>,
  context: {
    modalOrSettingsOpen: boolean
    canDifficulty: boolean
    canIntensity: boolean
    canPause: boolean
    viewMode: ActivityViewMode
    voicePttEnabled: boolean
    isInteractiveTarget?: boolean
  }
): ActivityShortcutAction {
  if (
    event.defaultPrevented ||
    event.repeat ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    context.modalOrSettingsOpen ||
    shouldSuppressPttShortcut(event.target)
  ) {
    return null
  }

  if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
    if (context.canDifficulty) return { type: 'difficulty', delta: event.key === 'ArrowUp' ? 5 : -5 }
    if (context.canIntensity) return { type: 'intensity', delta: event.key === 'ArrowUp' ? 1 : -1 }
    return null
  }

  const isSpace = event.code === 'Space' || event.key === LOCAL_VOICE_PTT_DEFAULTS.triggerKey
  if (isSpace) {
    if (context.voicePttEnabled) {
      return { type: 'voice_ptt_start' }
    }
    return null
  }

  const lowerKey = event.key.toLowerCase()
  if ((event.code === 'KeyP' || lowerKey === LOCAL_VOICE_PTT_DEFAULTS.fallbackPauseKey) && context.canPause) {
    return { type: 'toggle_pause' }
  }
  if (lowerKey === 'm') return { type: 'toggle_minimal' }
  if (lowerKey === 'c' && context.viewMode === '3d') return { type: 'cycle_camera' }
  return null
}

export function isBackgroundAutoControl(command: Snapshot['in_flight_command']): boolean {
  return command != null && (
    (command.operation === 'sim' && command.requested?.['reason'] === 'sim_tick') ||
    (command.operation === 'erg' && command.requested?.['reason'] === 'ramp_tick')
  )
}

export const PENDING_CONTROL_BANNER_DELAY_MS = 300

const WAITING_CONTROL_BANNERS = new Set<string>([
  '正在等待骑行台确认控制。',
  '正在等待骑行台确认操作。'
])

export function isWaitingControlBanner(banner: string | null | undefined): boolean {
  return typeof banner === 'string' && WAITING_CONTROL_BANNERS.has(banner)
}

export function createDelayedBannerController(
  onChange: (banner: string | null) => void,
  delayMs = PENDING_CONTROL_BANNER_DELAY_MS
) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let shown: string | null = null
  let pendingText: string | null = null

  const clearTimer = () => {
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
    pendingText = null
  }

  return {
    update(rawBanner: string | null) {
      if (!rawBanner || !isWaitingControlBanner(rawBanner)) {
        clearTimer()
        if (shown !== rawBanner) {
          shown = rawBanner
          onChange(shown)
        }
        return
      }
      if (isWaitingControlBanner(shown)) {
        if (shown !== rawBanner) {
          shown = rawBanner
          onChange(shown)
        }
        return
      }
      if (shown !== null) {
        shown = null
        onChange(null)
      }
      pendingText = rawBanner
      if (timer === undefined) {
        timer = setTimeout(() => {
          timer = undefined
          shown = pendingText
          pendingText = null
          onChange(shown)
        }, delayMs)
      }
    },
    dispose() {
      clearTimer()
    }
  }
}

export function formatFriendlySafetyAlert(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  const upper = trimmed.toUpperCase()
  if (
    upper.includes('FTMS_STOPPED_BY_USER') ||
    upper.includes('0X2ADA: 0X02') ||
    upper.includes('STOPPED OR PAUSED BY USER')
  ) {
    return '骑行台已停止或暂停控阻，请恢复踩踏或检查设备。'
  }
  if (upper.includes('FTMS_CONTROL_LOST') || upper.includes('0X2ADA: 0XFF') || upper.includes('CONTROL_LOST')) {
    return '骑行台控阻权被重置，请稍候恢复或检查连接。'
  }
  if (upper.includes('RELEASE_UNCONFIRMED')) {
    return '骑行台阻力释放未确认，请重试结束或检查设备。'
  }
  if (upper.includes('START_RIDE_FAILED')) {
    return '发车初始化未完成，请检查设备后重试。'
  }
  if (upper.includes('COMMAND_FAILED') || upper.includes('ERG_SET_') || upper.includes('SIM_SET_')) {
    return '控阻指令未获骑行台确认，请检查设备连接。'
  }
  const stripped = trimmed
    .replace(/^[A-Z][A-Z0-9_]{2,}:\s*/, '')
    .replace(/\s*\(0x[0-9A-Fa-f]+(?::\s*0x[0-9A-Fa-f]+)?\)/g, '')
    .trim()
  return stripped || '骑行台状态异常，请检查设备连接。'
}

export function activityBanner(snapshot: Snapshot, runtimeStatus: RuntimeStatus): string | null {
  const activity = snapshot.activity
  if (!activity) return null
  if (activity.state === 'ended') return snapshot.last_end?.safe === false ? '训练已结束，骑行台阻力释放未确认。' : null
  const preMotion = activity.state === 'created' || activity.state === 'waiting_for_motion'
  const relevant = [
    'activity_runtime_error',
    'trainer_disconnected',
    'resistance_release_unconfirmed',
    'control_state_uncertain',
    'ftms_stopped_by_user',
    'FTMS_STOPPED_BY_USER'
  ]
  const alert = [...(snapshot.runtime.active_alerts ?? [])]
    .sort((a, b) => b.priority - a.priority)
    .find(item => {
      if (!relevant.includes(item.code)) return false
      if (preMotion && item.code.toLowerCase() === 'ftms_stopped_by_user') return false
      return true
    })
  if (runtimeStatus.state === 'failed' || runtimeStatus.state === 'lost') return '运行服务连接已失联，请结束训练以安全收口。'
  if (alert?.code === 'activity_runtime_error' || activity.state === 'error') return '训练运行时发生致命错误，请结束训练。'
  if (alert?.code === 'trainer_disconnected') return '骑行台连接已断开，训练控制不可用。'
  if (alert?.code === 'resistance_release_unconfirmed') return '骑行台已接受停止，但阻力释放未确认。'
  if (alert?.code.toLowerCase() === 'ftms_stopped_by_user') return formatFriendlySafetyAlert(alert.code)
  if (alert?.code === 'control_state_uncertain') return snapshot.devices.control_blocked ? '控制状态未知，已阻止新的训练控制。' : '控制状态未知，课程继续，可尝试允许的新意图。'
  if (snapshot.devices.trainer_connection === 'disconnected') return '骑行台连接已断开，训练控制不可用。'
  if (snapshot.devices.control_uncertain || snapshot.devices.control_blocked || snapshot.devices.applied_control?.status === 'unknown') return '骑行台控制状态未确认，请检查设备。'
  if (snapshot.devices.recovery_required) return '骑行台阻力释放未确认，请检查设备。'
  const manualInFlight = snapshot.in_flight_command && !isBackgroundAutoControl(snapshot.in_flight_command)
  if (manualInFlight || snapshot.devices.applied_control?.status === 'pending') return '正在等待骑行台确认控制。'
  return null
}

export function normalControlsBlocked(snapshot: Snapshot, busy: boolean): boolean {
  return busy || snapshot.runtime.ready === false || snapshot.devices.trainer_connection === 'disconnected' || Boolean(snapshot.devices.control_blocked) || Boolean(snapshot.activity && ['created', 'error', 'ending', 'ended', 'waiting_for_motion'].includes(snapshot.activity.state))
}

function targetRange(target: WorkoutPowerTarget): [number, number] {
  return target.shape === 'STEADY' ? [target.value, target.value] : [target.start, target.end]
}

function targetLabel(step: WorkoutStep, ftp: number, intensity: number) {
  if (!step.powerTarget) return '自主配速'
  const [startRatio, endRatio] = targetRange(step.powerTarget)
  const scale = ftp * intensity / 100
  const start = Math.round(startRatio * scale)
  const end = Math.round(endRatio * scale)
  return start === end ? `${start} W` : `${start}–${end} W`
}

function cadenceLabel(step: WorkoutStep) {
  if (!step.cadenceTarget) return '自主踏频'
  const { minRpm, maxRpm } = step.cadenceTarget
  return minRpm === maxRpm ? `${minRpm} rpm` : `${minRpm}–${maxRpm} rpm`
}

function estimateCourseLoad(
  elapsedSeconds: number,
  durationSeconds: number,
  ftpWatts: number,
  lapAvgPowerWatts?: number | null,
  plannedLoad?: number | null
): number {
  if (
    lapAvgPowerWatts != null &&
    Number.isFinite(lapAvgPowerWatts) &&
    lapAvgPowerWatts > 0 &&
    ftpWatts > 0 &&
    elapsedSeconds > 0
  ) {
    const intensityFactor = lapAvgPowerWatts / ftpWatts
    return Math.max(0, Math.round((elapsedSeconds / 3600) * intensityFactor * intensityFactor * 100))
  }
  if (
    plannedLoad != null &&
    Number.isFinite(plannedLoad) &&
    plannedLoad > 0 &&
    durationSeconds > 0 &&
    elapsedSeconds > 0
  ) {
    return Math.max(0, Math.round(plannedLoad * Math.min(1, elapsedSeconds / durationSeconds)))
  }
  return 0
}

function HudStandardIcon() {
  return <svg className="view-toggle-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="3" y="4" width="18" height="16" rx="3" />
    <line x1="6.5" y1="8.5" x2="11.5" y2="8.5" />
    <circle cx="16.5" cy="11" r="2.2" />
    <line x1="6.5" y1="16.5" x2="17.5" y2="16.5" />
  </svg>
}

function HudMinimalIcon() {
  return <svg className="view-toggle-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="3" y="4" width="18" height="16" rx="2.5" opacity="0.45" />
    <rect x="12.5" y="10.5" width="6.5" height="7.5" rx="1.6" fill="currentColor" fillOpacity="0.22" />
    <path d="M7.2 8.2l3.1 3.1" />
    <polyline points="10.3 8.3 10.3 11.3 7.3 11.3" />
  </svg>
}

function CourseCapsule({ session, activity, lap }: { session: WorkoutSession; activity: NonNullable<Snapshot['activity']>; lap?: Snapshot['current_lap'] }) {
  const loadValue = estimateCourseLoad(
    activity.elapsed_seconds,
    activity.duration_seconds,
    session.ftp,
    lap?.avg_power_watts,
    session.workout.metrics?.trainingLoad
  )
  return <header className="activity-header activity-glass">
    <div className="activity-header__top">
      <h1>{session.workout.name}</h1>
      <span className="course-load-badge">负荷 {loadValue}</span>
    </div>
    <div>已骑 <strong>{formatDuration(activity.elapsed_seconds)}</strong> / {formatDuration(activity.duration_seconds)}</div>
    <div>当前阶段剩余 <strong>{formatDuration(activity.step.remaining_seconds)}</strong></div>
    {lap && <div>STEP / LAP {lap.lap_index} · 均功 {segmentPower(lap.avg_power_watts)} · <span className="segment-heart">{segmentHeart(lap.avg_heart_rate_bpm)}</span></div>}
    {activity.state === 'waiting_for_motion' && <span className="motion-pill">开始踩踏自动计时</span>}
  </header>
}

function buildPreStartDisplayActivity(session: ActivitySession): NonNullable<Snapshot['activity']> {
  const isSegment = session.kind === 'segment_sim'
  const firstStep = !isSegment ? session.workout.steps[0] : undefined
  const totalDuration = !isSegment ? session.workout.metrics.durationSeconds : 0
  return {
    state: 'waiting_for_motion',
    workout_id: isSegment ? session.segment.id : session.workout.id,
    diagnostic: false,
    session_kind: isSegment ? 'segment_sim' : 'workout',
    elapsed_seconds: 0,
    timeline_seconds: 0,
    duration_seconds: totalDuration,
    remaining_seconds: totalDuration,
    step: {
      index: 0,
      id: firstStep?.id ?? 'pre-start',
      elapsed_seconds: 0,
      remaining_seconds: firstStep?.durationSeconds ?? 0,
      duration_seconds: firstStep?.durationSeconds ?? 0,
      raw_target_watts: null,
      raw_target_ratio: null,
      target_shape: 'none',
      ramp_progress: null
    },
    setup: isSegment
      ? null
      : {
          workout_id: session.workout.id,
          baseline_ftp_watts: session.ftp,
          intensity_percent: session.intensity,
          global_control_mode: session.controlMode.toLowerCase()
        },
    intensity_percent: isSegment ? 100 : session.intensity,
    global_mode: isSegment ? 'sim' : session.controlMode.toLowerCase(),
    resolved_intent_mode: isSegment ? 'sim' : session.controlMode.toLowerCase(),
    intent_source: 'pre_start_gate',
    resolved_intent_target_watts: null
  }
}

function WorkoutStepRail({
  session,
  activity,
  store,
  liveTelemetry
}: {
  session: WorkoutSession
  activity: NonNullable<Snapshot['activity']>
  store: ActivityTelemetryStore
  liveTelemetry: Snapshot['telemetry']
}) {
  const [expanded, setExpanded] = useState(true)
  const current = useRef<HTMLLIElement>(null)
  const list = useRef<HTMLOListElement>(null)
  useEffect(() => {
    const item = current.current, container = list.current
    if (container && item && (item.offsetTop < container.scrollTop || item.offsetTop + item.offsetHeight > container.scrollTop + container.clientHeight)) {
      container.scrollTop = Math.max(0, item.offsetTop + item.offsetHeight - container.clientHeight)
    }
  }, [activity.step.index, expanded])
  return <section className="activity-glass step-rail" aria-label="课程分段">
    <button type="button" aria-expanded={expanded} aria-controls="activity-step-list" onClick={() => setExpanded(!expanded)}>
      <span>{expanded ? '⌄' : '›'} 课程分段</span><small>{activity.step.index}/{session.workout.steps.length} 已完成</small>
    </button>
    <ol id="activity-step-list" ref={list} hidden={!expanded}>
      {session.workout.steps.map((step, index) => {
        const active = index === activity.step.index
        const complete = index < activity.step.index
        const average = (metric: 'power' | 'heart_rate' | 'cadence') => {
          const fromStore = complete || active ? store.readStepAverage(index, metric) : null
          if (fromStore !== null) return Math.round(fromStore)
          if (active) {
            const liveVal = liveMetric(liveTelemetry[metric])
            return liveVal === null ? null : Math.round(liveVal)
          }
          return null
        }
        const power = average('power')
        const hr = average('heart_rate')
        const cadence = average('cadence')
        return <li key={step.id} ref={active ? current : undefined} aria-current={active ? 'step' : undefined} data-complete={complete}>
          <strong>{complete && <span className="interval-check">✓ </span>}{step.name}</strong>
          <div className="interval-detail">
            <span>{formatDuration(active ? activity.step.remaining_seconds : step.durationSeconds)} · {complete ? segmentPower(power) : targetLabel(step, session.ftp, activity.intensity_percent)}</span>
            {(complete || active) && (
              <span className="interval-sensors" data-testid={`interval-metrics-${index}`}>
                {segmentPower(power)} · {segmentHeart(hr)} · {segmentCadence(cadence)}
              </span>
            )}
          </div>
        </li>
      })}
    </ol>
  </section>
}

function seriesPath(values: (number | null)[], min: number, max: number, row: number) {
  const top = row * 96 + 12
  let previous = false
  return values.map((value, index) => {
    if (value === null) {
      previous = false
      return ''
    }
    const x = CHART_LEFT + index / Math.max(1, values.length - 1) * CHART_WIDTH
    const clamped = Math.max(min, Math.min(max, value))
    const y = top + CHART_ROW_HEIGHT - ((clamped - min) / (max - min)) * CHART_ROW_HEIGHT
    const command = previous ? 'L' : 'M'
    previous = true
    return `${command}${x.toFixed(1)},${y.toFixed(1)}`
  }).join(' ')
}

function RealtimeChart({
  history,
  snapshot
}: {
  history: readonly TelemetrySample[]
  snapshot: Snapshot
}) {
  const series = [
    { id: 'cadence', label: '踏频', values: history.map(sample => sample.cadence), min: 50, max: 120, unit: 'rpm', current: snapshot.telemetry.cadence },
    { id: 'heart', label: '心率', values: history.map(sample => sample.heart_rate), min: 80, max: 200, unit: 'bpm', current: snapshot.telemetry.heart_rate },
    { id: 'power', label: '功率 / 目标', values: history.map(sample => sample.power), min: 0, max: 500, unit: 'W', current: snapshot.telemetry.power }
  ] as const
  return (
    <section className="activity-panel realtime-chart" aria-label="实时训练曲线">
      <svg viewBox="0 0 960 300" preserveAspectRatio="none" role="img" aria-label="本次训练的功率、目标、心率和踏频曲线">
        {series.map((item, row) => {
          const top = row * 96 + 12
          return (
            <g key={item.id}>
              <text className={`chart-label chart-label--${item.id}`} x={CHART_LEFT + 8} y={top + 13}>{item.label}</text>
              {[0, 1, 2, 3].map((line) => <line key={line} className="chart-grid-line" x1={CHART_LEFT} x2={CHART_LEFT + CHART_WIDTH} y1={top + line * (CHART_ROW_HEIGHT / 3)} y2={top + line * (CHART_ROW_HEIGHT / 3)} />)}
              {item.id === 'power' && <path className="chart-series chart-series--target" d={seriesPath(history.map(sample => sample.targetPower), item.min, item.max, row)} />}
              <path className={`chart-series chart-series--${item.id}`} d={seriesPath(item.values, item.min, item.max, row)} />
              <line className="chart-value-divider" x1="782" x2="782" y1={top} y2={top + CHART_ROW_HEIGHT} />
              <text className={`chart-current chart-current--${item.id}`} x="802" y={top + 30}>{liveMetric(item.current) ?? '—'}</text>
              <text className="chart-current-unit" x="866" y={top + 30}>{item.unit}</text>
              <text className="chart-average-label" x="802" y={top + 51}>{liveMetric(item.current) !== null ? '实时' : '无实时数据'}</text>
              <text className="chart-average" x="802" y={top + 68}>{item.current?.received_age_seconds?.toFixed(1) ?? '—'} s</text>
            </g>
          )
        })}
      </svg>
    </section>
  )
}

function safeRatio(ratio: number): number {
  return Number.isFinite(ratio) && ratio >= 0 ? ratio : 0
}

function timelineHeightPercent(ratio: number, scaleMax: number): number {
  const floor = 0.25
  const span = Math.max(0.5, scaleMax - floor)
  const normalized = (safeRatio(ratio) - floor) / span
  return Math.max(22, Math.min(96, 22 + normalized * 74))
}

function timelineZoneLabel(target: WorkoutPowerTarget | null, startEff: number, endEff: number): string {
  if (!target) return 'FREE'
  const startZone = getFtpZone(safeRatio(startEff)).id
  const endZone = getFtpZone(safeRatio(endEff)).id
  return target.shape === 'RAMP' && startZone !== endZone ? `Z${startZone}→Z${endZone}` : `Z${startZone}`
}

function FullWorkoutOverview({ session, activity }: { session: WorkoutSession; activity: NonNullable<Snapshot['activity']> }) {
  const svgScope = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const steps = session.workout.steps
  const sumDuration = steps.reduce((sum, step) => sum + Math.max(0, step.durationSeconds), 0)
  const totalSeconds = Math.max(1, activity.duration_seconds || sumDuration)
  const timelineSeconds = Math.max(0, Math.min(totalSeconds, activity.timeline_seconds))
  const intensityScale = Number.isFinite(activity.intensity_percent) && activity.intensity_percent > 0
    ? activity.intensity_percent / 100
    : 1
  const maxEffRatio = steps.reduce((max, step) => {
    if (!step.powerTarget) return max
    const [a, b] = targetRange(step.powerTarget)
    return Math.max(max, safeRatio(a) * intensityScale, safeRatio(b) * intensityScale)
  }, 0)
  const scaleMax = Math.min(1.55, Math.max(1.0, maxEffRatio * 1.08))
  const playhead = Math.max(0, Math.min(100, (timelineSeconds / totalSeconds) * 100))
  const hasActiveStep = activity.step.index >= 0 && activity.step.index < steps.length
  let stepCursor = 0
  return <section className="activity-glass activity-overview" aria-label="Workout Timeline">
    <header>
      <strong>WORKOUT / PROFILE</strong>
      <span>{formatDuration(timelineSeconds)} <small>/ {formatDuration(totalSeconds)}</small></span>
    </header>
    <ol className="timeline-steps" aria-label="完整课程阶段">
      {steps.map((step, index) => {
        const target = step.powerTarget
        const [a, b] = target ? targetRange(target) : [0, 0]
        const startEff = safeRatio(a) * intensityScale
        const endEff = safeRatio(b) * intensityScale
        const colors = target
          ? buildZoneColorStops(startEff, endEff)
          : [{ offset: 0, color: '#76c9c4' }, { offset: 1, color: '#76c9c4' }]
        const stepStart = stepCursor
        stepCursor += step.durationSeconds
        const current = index === activity.step.index
        const phase = current ? 'current' : index < activity.step.index ? 'complete' : 'upcoming'
        const stepProgress = step.durationSeconds > 0
          ? Math.max(0, Math.min(1, (timelineSeconds - stepStart) / step.durationSeconds))
          : 0
        const fillPct = phase === 'complete' ? 100 : phase === 'current' ? stepProgress * 100 : 0
        const startHeight = target ? timelineHeightPercent(startEff, scaleMax) : 36
        const endHeight = target ? timelineHeightPercent(endEff, scaleMax) : 36
        const isRamp = Boolean(target?.shape === 'RAMP' && Math.abs(startHeight - endHeight) > 0.5)
        const zoneTag = timelineZoneLabel(target, startEff, endEff)
        const rightAligned = index === steps.length - 1 || stepCursor > totalSeconds * .75
        const gradId = `tl-grad-${svgScope}-${index}`
        const clipId = `tl-clip-${svgScope}-${index}`
        const topL = (100 - startHeight).toFixed(2)
        const topR = (100 - endHeight).toFixed(2)
        const polygon = `0,${topL} 100,${topR} 100,100 0,100`
        const stepFill = `linear-gradient(90deg, ${colors.map(stop => `${stop.color} ${(stop.offset * 100).toFixed(1)}%`).join(', ')})`
        return <li key={step.id} tabIndex={0} aria-current={current ? 'step' : undefined} aria-describedby={`timeline-step-${index}`}
          data-align={rightAligned ? 'right' : undefined}
          data-phase={phase}
          data-shape={isRamp ? 'ramp' : target ? 'steady' : 'free'}
          style={{ flexGrow: Math.max(1, step.durationSeconds), '--step-color': colors[0].color, '--step-fill': stepFill } as CSSProperties}>
          {isRamp ? (
            <div className="timeline-step-bar timeline-step-bar--ramp">
              <svg className="timeline-step-ramp" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
                <defs>
                  <linearGradient id={gradId} x1="0" y1="0" x2="1" y2="0">
                    {colors.map((stop, stopIdx) => <stop key={stopIdx} offset={`${(stop.offset * 100).toFixed(1)}%`} stopColor={stop.color} />)}
                  </linearGradient>
                  {fillPct > 0 && <clipPath id={clipId}><rect x="0" y="0" width={fillPct.toFixed(2)} height="100" /></clipPath>}
                </defs>
                <polygon points={polygon} fill={`url(#${gradId})`} fillOpacity="0.2" />
                {fillPct > 0 && <polygon points={polygon} fill={`url(#${gradId})`} fillOpacity={current ? '0.84' : '0.78'} clipPath={`url(#${clipId})`} />}
                <polygon points={polygon} fill="none" stroke={current ? '#ffe9a6' : `url(#${gradId})`}
                  strokeOpacity={current ? '0.95' : '0.75'} strokeWidth={current ? '2' : '1.25'} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
              </svg>
              <span className="timeline-step-zone">{zoneTag}</span>
            </div>
          ) : (
            <div className="timeline-step-bar" style={{ height: `${startHeight.toFixed(1)}%` }}>
              <span className="timeline-step-fill" style={{ width: `${fillPct.toFixed(2)}%` }} aria-hidden="true" />
              <span className="timeline-step-zone">{zoneTag}</span>
            </div>
          )}
          {current && <span className="activity-overview__playhead" style={{ left: `${fillPct.toFixed(3)}%` }} aria-hidden="true" />}
          <span className="timeline-tooltip activity-glass" id={`timeline-step-${index}`} role="tooltip">
            <strong>{step.name}</strong>
            {target ? `${target.shape === 'RAMP' ? 'RAMP · ' : ''}${targetLabel(step, session.ftp, activity.intensity_percent)} · ${Math.round(a * 100)}${a !== b ? `–${Math.round(b * 100)}` : ''}% FTP` : 'FREE RIDE'}
            <span>{formatDuration(step.durationSeconds)} · {cadenceLabel(step)}</span>
          </span>
        </li>
      })}
      {!hasActiveStep && <li className="activity-overview__playhead" style={{ left: `${playhead.toFixed(3)}%` }} aria-hidden="true" />}
    </ol>
  </section>
}

const cameraLabels: Record<CameraMode, string> = { auto: '自动跟拍', chase: '跟拍视角', cockpit: '车把视角', scenic: '远景视角' }
const qualities: ReadonlyArray<readonly [Exclude<GraphicsPreset, 'custom'>, string]> = [
  ['auto', '自动'],
  ['low', '流畅'],
  ['standard', '标准'],
  ['high', '高画质']
]

function HoldEnd({ onEnd, buttonRef }: { onEnd(): void; buttonRef: Ref<HTMLButtonElement> }) {
  const [holding, setHolding] = useState(false)
  const [completed, setCompleted] = useState(false)
  const end = useRef(onEnd)
  end.current = onEnd
  const [gesture] = useState(() => createEndHold(
    (nextHolding) => {
      if (nextHolding) setCompleted(false)
      setHolding(nextHolding)
    },
    () => {
      setCompleted(true)
      end.current()
    }
  ))
  useEffect(() => {
    const cancel = () => gesture.cancel()
    window.addEventListener('blur', cancel)
    return () => { window.removeEventListener('blur', cancel); gesture.cancel() }
  }, [gesture])
  const holdKey = (key: string): key is 'Enter' => key === 'Enter'
  return <button ref={buttonRef} className="control-dock__finish" type="button" aria-label="结束训练，按住 2 秒"
    data-holding={holding} data-hold-completed={completed} style={{ '--hold-duration': `${END_HOLD_MS}ms` } as CSSProperties}
    onPointerDown={event => {
      if (event.button === 0 && event.isPrimary) {
        if (event.pointerType !== 'mouse') {
          try { event.currentTarget.setPointerCapture?.(event.pointerId) } catch {}
        }
        gesture.start(event.pointerId)
      }
    }}
    onPointerMove={event => gesture.move(event.pointerId, event.clientX, event.clientY, event.currentTarget.getBoundingClientRect())}
    onPointerUp={event => gesture.cancel(event.pointerId)}
    onPointerLeave={event => gesture.cancel(event.pointerId)}
    onPointerCancel={event => gesture.cancel(event.pointerId)}
    onLostPointerCapture={event => gesture.cancel(event.pointerId)}
    onBlur={() => gesture.cancel()}
    onKeyDown={event => {
      if (!holdKey(event.key)) return
      event.preventDefault()
      if (!event.repeat && !event.metaKey && !event.ctrlKey && !event.altKey) gesture.start(event.key)
    }}
    onKeyUp={event => { if (holdKey(event.key)) { event.preventDefault(); gesture.cancel(event.key) } }}>
    <span className="hold-fill" aria-hidden="true" /><span>{holding ? '继续按住…' : '按住 2 秒结束'}</span>
  </button>
}

export function ActivityPage(props: ActivityPageProps) {
  const { session, telemetryStore, squadStartGate } = props
  const frame = useSyncExternalStore(telemetryStore.subscribeThrottled, telemetryStore.readLatest, telemetryStore.readLatest)
  const keepGateKeyRef = useRef<ActivitySession | null>(null)
  if (squadStartGate) keepGateKeyRef.current = session
  else if (keepGateKeyRef.current !== session) keepGateKeyRef.current = null
  if (!frame?.snapshot) return null
  if (!frame.snapshot.activity && !squadStartGate) return null
  const baseSessionKey = session.kind === 'segment_sim' ? session.segment.id : session.workout.id
  const executionKey = keepGateKeyRef.current === session ? `squad-session:${baseSessionKey}` : (frame.sessionId ?? baseSessionKey)
  return <Execution {...props} snapshot={frame.snapshot} key={executionKey} />
}

export function resolveCockpitHudIsFreeRide(params: {
  readonly isSegment: boolean
  readonly freeRide: boolean
  readonly hasPowerTarget: boolean
}): boolean {
  return params.isSegment ? params.freeRide : (params.freeRide || !params.hasPowerTarget)
}

export function shouldShowInRideSquadBadge(peerStore?: SquadPeerStore): boolean {
  if (!peerStore) return false
  return peerStore.readSquadView().roomCode !== null
}

function Execution({ session, telemetryStore, peerStore, squadStartGate, onSquadStartGo, onCancelSquadStartGate, snapshot, preferences, activeHudPack, availableHudPacks = [], onSelectHudPack, packSelectionAnalytics, activeRiderPack, activeSkinPackName, activeRiderPackName, weightKg = 70, toolbarSlots, modalOpen,
  initialViewMode, runtimeStatus, endFallbackError, busy, hostReady, voiceStatus, bindings, onReconnect, onScanDevices, onConnectDevice, onDisconnectDevice, onSettingsOpenChange, onUpdatePreferences,
  onLiveGraphicsRuntimeChange, onActivityView, onMinimalModeChange, minimalExitSignal = 0, minimalEnterSignal = 0, onLoadingStatus, onStageTimings, onSceneReady, renderSceneSlot, onIntensity, onMode, onEnterSegment, onTrainerDifficulty, onPause, onResume, onSkip, onEnd }: ActivityPageProps & { snapshot: Snapshot }) {
  const peerVersionRef = useRef(0)
  useSyncExternalStore(
    onStoreChange =>
      peerStore
        ? peerStore.subscribeThrottled(() => {
            peerVersionRef.current += 1
            onStoreChange()
          }, 250)
        : () => undefined,
    () => peerVersionRef.current,
    () => peerVersionRef.current
  )
  const isSegment = session.kind === 'segment_sim'
  const defaultFullView: '2d' | '3d' = isSegment ? '3d' : preferences?.defaultViewMode ?? '3d'
  const [chosenView, setChosenView] = useState<ActivityViewMode | undefined>(initialViewMode)
  const [lastFullView, setLastFullView] = useState<'2d' | '3d'>(defaultFullView)
  const [minimalLayout, setMinimalLayout] = useState<MinimalLayout>(preferences?.minimalLayout ?? 'portrait')
  const [minimalPinned, setMinimalPinned] = useState(true)
  const [fallback, setFallback] = useState<string | null>(null)
  const viewMode: ActivityViewMode = fallback !== null && chosenView !== 'minimal'
    ? '2d'
    : chosenView ?? defaultFullView
  const cameras = cameraModes(isSegment ? session.segment : session.sceneSegment)
  const [camera, setCamera] = useState<CameraMode>(cameras[0])
  const [cameraToast, setCameraToast] = useState(false)
  const [settings, setSettings] = useState(false)
  const [settingsTab, setSettingsTab] = useState<'cockpit' | 'devices'>('cockpit')
  const [hrScanExpanded, setHrScanExpanded] = useState(false)
  const [trainerSwitchConfirm, setTrainerSwitchConfirm] = useState(false)
  const [trainerScanExpanded, setTrainerScanExpanded] = useState(false)
  const [deviceActionBusy, setDeviceActionBusy] = useState<string | null>(null)
  const [deviceErrorByKind, setDeviceErrorByKind] = useState<{ trainer: string | null; heart_rate: string | null }>({
    trainer: null,
    heart_rate: null
  })
  const [trainerSoftRampNotice, setTrainerSoftRampNotice] = useState<string | null>(null)
  const [hrAlertDismissed, setHrAlertDismissed] = useState(false)
  const softRampTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [notice, setNotice] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const [endPending, setEndPending] = useState(false)
  const [skipCooling, setSkipCooling] = useState(false)
  const command = useRef(false)
  const ending = useRef(false)
  const endButton = useRef<HTMLButtonElement>(null)
  const skipTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const cameraTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const isPreStartGate = Boolean(squadStartGate && (!snapshot.activity || snapshot.activity.state === 'ended'))
  const activity = isPreStartGate
    ? buildPreStartDisplayActivity(session)
    : (snapshot.activity ?? buildPreStartDisplayActivity(session))
  const step = isSegment ? undefined : session.workout.steps[activity.step.index] ?? session.workout.steps[0]
  // 下一场组队候场时 Runtime 可能还留着上一场结束快照。只替换场景读到的帧，
  // 不向遥测仓库注入假数据。GO 后通过同一个场景的 getter 继续读取实时数据。
  const stagedFrame = isPreStartGate ? {
    snapshot: { ...snapshot, activity, virtual_kinematics: undefined, segment_session: null, telemetry: {} },
    sessionId: null, sample: null
  } : null
  const sceneStore = stagedFrame ? { readLatest: () => stagedFrame } : telemetryStore
  const segmentLive = isSegment && !isPreStartGate ? snapshot.segment_session : null
  const pair = isSegment ? session.pairedSegment : null
  const activeSegment = isSegment ? pair && pair.id === segmentLive?.segment_id ? pair : session.segment : null
  const [selectedWeather, setSelectedWeather] = useState<SceneChoiceId | null>(
    () => session.sayramSeason ?? session.laoshanSummer ?? session.longjingSpring ?? null
  )
  const activeWeatherWorldId = isSegment
    ? (activeSegment?.worldBinding?.worldId ?? activeSegment?.id ?? null)
    : (session.sceneSegment?.worldBinding?.worldId ?? session.sceneSegment?.id ?? null)
  const activeWeatherSpec = getSceneChoiceSpec(activeWeatherWorldId)
  const activeAtmosphereSpec = getWorldAtmosphereSpec(activeWeatherWorldId)
  useEffect(() => {
    setSelectedWeather(
      session.sayramSeason ?? session.laoshanSummer ?? session.longjingSpring ?? activeWeatherSpec?.defaultId ?? null
    )
  }, [session.sayramSeason, session.laoshanSummer, session.longjingSpring, activeWeatherSpec?.wireKey, activeWeatherSpec?.worldId])
  const effectiveWeather: SceneChoiceId | null = activeWeatherSpec
    ? (selectedWeather && activeWeatherSpec.options.some(opt => opt.id === selectedWeather)
        ? selectedWeather
        : activeWeatherSpec.defaultId)
    : null
  const activeWeatherWire = resolveSceneChoiceWireParams(activeWeatherWorldId, effectiveWeather)
  const resolvedLaoshanSummer = activeWeatherWire.laoshanSummer ?? session.laoshanSummer
  const resolvedLongjingSpring = activeWeatherWire.longjingSpring ?? session.longjingSpring
  const resolvedSayramSeason = activeWeatherWire.sayramSeason ?? session.sayramSeason
  const inactiveSegment = isSegment && pair ? activeSegment === pair ? session.segment : pair : null
  const difficulty = segmentLive?.trainer_difficulty_percent ?? 100
  const riderMeters = isPreStartGate ? 0 : segmentLive?.route_s_meters
  const routeFacts = isPreStartGate ? undefined : snapshot.virtual_kinematics
  const ready = hostReady ?? (runtimeStatus.state === 'ready' && snapshot.runtime.ready)
  const displaySnapshot = ready ? snapshot : { ...snapshot, telemetry: {} }
  const freeRide = activity.global_mode === 'free_ride' || activity.resolved_intent_mode === 'free_ride'
  const blocked = isPreStartGate || normalControlsBlocked(snapshot, busy || pending || !ready)
  const canControl = !blocked && activity.state === 'running'
  const canDifficulty = Boolean(segmentLive) && !blocked && !freeRide && (activity.state === 'running' || activity.state === 'paused')
  const canIntensity = !isSegment && canControl && !freeRide
  const canPause = !blocked && (activity.state === 'paused' || activity.state === 'running')
  const canSkip = !isSegment && canControl && activity.step.index < session.workout.steps.length - 1 && !skipCooling
  const deviceChangesLocked = ['running', 'paused', 'error', 'ending'].includes(activity.state)
  const canReconnect = ready && ['created', 'waiting_for_motion', 'running', 'paused'].includes(activity.state)
  const focusEnd = () => { setSettings(false); endButton.current?.focus() }
  const trainerConnected = ready && snapshot.devices.trainer_connection === 'connected'
  const hrConnected = ready && snapshot.devices.hr_connection === 'connected'
  const trainerFresh = trainerConnected && liveMetric(snapshot.telemetry.power) !== null && liveMetric(snapshot.telemetry.cadence) !== null
  const hrFresh = hrConnected && liveMetric(snapshot.telemetry.heart_rate) !== null
  const hrWasBoundOrConnected = Boolean(bindings?.heart_rate || snapshot.devices.heart_rate?.id)
  const hrDisconnectedAfterStart = !hrConnected && hrWasBoundOrConnected
  const hrUnconnectedHint = !hrConnected && !hrWasBoundOrConnected
  const hasDeviceAttention = !trainerConnected || hrDisconnectedAfterStart || hrUnconnectedHint
  const openDrawer = (preferredTab?: 'cockpit' | 'devices') => {
    setSettingsTab(preferredTab ?? (hasDeviceAttention ? 'devices' : 'cockpit'))
    setSettings(true)
  }
  useEffect(() => {
    onSettingsOpenChange?.(settings)
  }, [onSettingsOpenChange, settings])
  useEffect(() => {
    if (hrConnected) setHrAlertDismissed(false)
  }, [hrConnected])
  const resolvedAutoPreset = preferences?.graphicsRuntime?.resolvedAutoPreset ?? 'high'
  const graphics = normalizeGraphicsPreferences(
    preferences?.graphics,
    preferences?.qualityPreset,
    resolvedAutoPreset
  )
  const [liveGraphicsRuntime, setLiveGraphicsRuntime] = useState<GraphicsRuntimeSnapshot>(() =>
    defaultGraphicsRuntimeSnapshot(resolvedAutoPreset)
  )
  const latestRuntimeRef = useRef<GraphicsRuntimeSnapshot>(liveGraphicsRuntime)
  latestRuntimeRef.current = liveGraphicsRuntime
  // P1-09: Lift SquadCard collapsed/expanded state to room session level so toggling settings drawer preserves it losslessly.
  const [squadCollapsed, setSquadCollapsed] = useState(false)
  const [squadUserExpanded, setSquadUserExpanded] = useState(false)
  const [measuredGeometry, setMeasuredGeometry] = useState<MeasuredDrawerGeometry>(() => {
    const vw = typeof window !== 'undefined' ? window.innerWidth || 1440 : 1440
    const vh = typeof window !== 'undefined' ? window.innerHeight || 900 : 900
    const edge = Math.min(22, Math.max(10, vw * 0.014))
    const gw = Math.min(256, Math.max(236, Math.min(vw * 0.21, vh * 0.27)))
    const bottomH = isSegment ? 184 : 170
    return {
      viewportWidth: vw,
      viewportHeight: vh,
      topToolbarBottom: edge + 40,
      topToolbarHeight: 40,
      middleBandHeight: Math.max(220, vh - bottomH - edge),
      gaugeWidth: gw,
      gaugeTotalHeight: gw + 34,
      sideInset: edge,
      bottomDockHeight: bottomH
    }
  })
  useLayoutEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return
    let alive = true
    const measure = () => {
      if (!alive) return
      setMeasuredGeometry(measureActivityDrawerGeometryFromDom(document, window, isSegment))
    }
    measure()
    window.addEventListener('resize', measure)
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null
    if (ro) {
      document.querySelectorAll<HTMLElement>(ACTIVITY_DRAWER_OBSERVED_SELECTORS).forEach(el => ro.observe(el))
    }
    void document.fonts?.ready?.then(measure)
    return () => {
      alive = false
      window.removeEventListener('resize', measure)
      ro?.disconnect()
    }
  }, [isSegment, settings, viewMode])
  useEffect(() => {
    return () => {
      onLiveGraphicsRuntimeChange?.(null)
    }
  }, [onLiveGraphicsRuntimeChange])
  const quality = graphics.preset === 'auto' ? resolvedAutoPreset : graphics.preset === 'custom' ? graphics.basePreset : graphics.preset
  const handleRuntimeGraphicsUpdate = (patch: Partial<GraphicsRuntimeSnapshot>) => {
    setLiveGraphicsRuntime(prev => {
      const next = { ...prev, ...patch }
      latestRuntimeRef.current = next
      onLiveGraphicsRuntimeChange?.(next)
      return next
    })
  }
  const handleRideRenderSummary = (summary: RideRenderSummary) => {
    const snap = latestRuntimeRef.current
    onLiveGraphicsRuntimeChange?.(null)
    void onUpdatePreferences?.({
      graphicsRuntime: {
        ...snap,
        sessionActive: false,
        snapshotType: 'last_trial',
        sampledAt: summary.recordedAtIso,
        requestedEngine: summary.requestedEngine,
        effectiveEngine: summary.actualEngine,
        targetBufferWidth: summary.targetBufferWidth,
        targetBufferHeight: summary.targetBufferHeight,
        actualBufferWidth: summary.actualBufferWidth,
        actualBufferHeight: summary.actualBufferHeight,
        effectiveFpsCap: summary.effectiveFpsCap,
        p95FrameMs: Math.round(summary.p95FrameMs),
        longFrameCountOver100ms: summary.longFrameCountOver100ms,
        dynamicScaleActive: summary.dynamicScaleActive,
        restrictionReasons: summary.restrictionReasons
      }
    }).catch(() => {})
    const enrichedSummary: RideRenderSummary = packSelectionAnalytics
      ? {
          ...summary,
          ui_skin_id: packSelectionAnalytics.ui_skin_id,
          cockpit_hud_id: packSelectionAnalytics.cockpit_hud_id
        }
      : summary
    void window.cycleStopDesktop?.diagnosticsRecordRenderSummary?.(enrichedSummary).catch(() => {})
  }
  const useOpenHudPack = Boolean(activeHudPack) && viewMode !== 'minimal'
  const hudComposition = useOpenHudPack && activeHudPack
    ? resolveHudV2CompositionMode(activeHudPack.entry)
    : undefined
  const drawerLayout = resolveInRideSettingsDrawerLayout({
    viewportWidth: measuredGeometry.viewportWidth,
    viewportHeight: measuredGeometry.viewportHeight,
    topToolbarBottom: measuredGeometry.topToolbarBottom,
    topToolbarHeight: measuredGeometry.topToolbarHeight,
    middleBandHeight: measuredGeometry.middleBandHeight,
    gaugeWidth: measuredGeometry.gaugeWidth,
    gaugeTotalHeight: measuredGeometry.gaugeTotalHeight,
    sideInset: measuredGeometry.sideInset,
    isSegmentMode: isSegment,
    isMinimalMode: false,
    unifiedTopRightHud: true,
    bottomDockHeight: measuredGeometry.bottomDockHeight
  })
  const fpsPillTone = resolveFpsPillTone(liveGraphicsRuntime.measuredFps, liveGraphicsRuntime.effectiveFpsCap)
  const fpsPillEngineTag = formatEngineHudTag(liveGraphicsRuntime.effectiveEngine)
  const fpsPillText = liveGraphicsRuntime.measuredFps !== null
    ? `${Math.round(liveGraphicsRuntime.measuredFps)} FPS · ${fpsPillEngineTag}`
    : `-- FPS · ${fpsPillEngineTag}`
  useLayoutEffect(() => { onActivityView?.(viewMode) }, [onActivityView, viewMode, quality])
  useLayoutEffect(() => {
    if (viewMode === 'minimal') {
      onMinimalModeChange?.({ active: true, layout: minimalLayout, alwaysOnTop: minimalPinned })
    } else {
      onMinimalModeChange?.({ active: false })
    }
  }, [onMinimalModeChange, viewMode, minimalLayout, minimalPinned])
  useLayoutEffect(() => () => { onMinimalModeChange?.({ active: false }) }, [onMinimalModeChange])
  const normalizedFallbackError = endFallbackError ? formatFriendlySafetyAlert(endFallbackError) : null
  const hrDisconnectAlert =
    !isPreStartGate && hrDisconnectedAfterStart && !hrAlertDismissed
      ? '心率带信号中断 · 控阻与骑行不受影响，可随时热重连'
      : null
  const trainerDisconnectAlert =
    !isPreStartGate && !trainerConnected && ready
      ? '骑行台已断连 · 控阻已暂停，保持安全滑行（不会退出房间）'
      : null
  const rawAlert =
    normalizedFallbackError ??
    trainerDisconnectAlert ??
    (isPreStartGate ? null : activityBanner(snapshot, runtimeStatus)) ??
    hrDisconnectAlert ??
    (pending || endPending ? '正在等待骑行台确认操作。' : null)
  const isWaitingAlert = isWaitingControlBanner(rawAlert)
  const [shownWaitingAlert, setShownWaitingAlert] = useState<string | null>(null)
  const [bannerDelay] = useState(() => createDelayedBannerController(setShownWaitingAlert))
  useEffect(() => {
    bannerDelay.update(isWaitingAlert ? rawAlert : null)
  }, [bannerDelay, isWaitingAlert, rawAlert])
  useEffect(() => () => bannerDelay.dispose(), [bannerDelay])
  const alert = isWaitingAlert ? shownWaitingAlert : rawAlert
  const showNotice = (value: string) => {
    clearTimeout(noticeTimer.current)
    setNotice(value)
    noticeTimer.current = setTimeout(() => setNotice(null), 4200)
  }
  const invoke = (action: () => Promise<void>, error = '操作未完成，请检查设备后重试。') => {
    if (command.current) return
    command.current = true
    setPending(true)
    void action().catch(() => showNotice(error)).finally(() => { command.current = false; setPending(false) })
  }
  const persist = (patch: Partial<Preferences>) => {
    void onUpdatePreferences?.(patch).catch(() => showNotice('设置未能保存，请重试。'))
  }
  const selectView = (mode: ActivityViewMode) => {
    if (mode === 'minimal') {
      if (viewMode === '3d' || viewMode === '2d') setLastFullView(viewMode)
      setSettings(false)
      setCameraToast(false)
      setChosenView('minimal')
      return
    }
    setLastFullView(mode)
    setChosenView(mode)
    setFallback(null)
    setCameraToast(false)
    if (!isSegment) persist({ defaultViewMode: mode })
  }
  const expandFromMinimal = () => selectView(lastFullView)
  const lastMinimalExitSignalRef = useRef(minimalExitSignal)
  useEffect(() => {
    if (minimalExitSignal === lastMinimalExitSignalRef.current) return
    lastMinimalExitSignalRef.current = minimalExitSignal
    if (viewMode === 'minimal') selectView(lastFullView)
  }, [minimalExitSignal, viewMode, lastFullView])
  const lastMinimalEnterSignalRef = useRef(minimalEnterSignal)
  useEffect(() => {
    if (minimalEnterSignal === lastMinimalEnterSignalRef.current) return
    lastMinimalEnterSignalRef.current = minimalEnterSignal
    if (viewMode !== 'minimal') selectView('minimal')
  }, [minimalEnterSignal, viewMode])
  const toggleMinimalLayout = () => {
    const next: MinimalLayout = minimalLayout === 'portrait' ? 'compact' : 'portrait'
    setMinimalLayout(next)
    persist({ minimalLayout: next })
  }
  const toggleMinimalPinned = () => setMinimalPinned(current => !current)
  const cycleCamera = () => {
    setCamera(current => cameras[(cameras.indexOf(current) + 1) % cameras.length])
    clearTimeout(cameraTimer.current)
    setCameraToast(true)
    cameraTimer.current = setTimeout(() => setCameraToast(false), 1500)
  }
  const changeIntensity = (delta: -1 | 1) => {
    const next = activity.intensity_percent + delta
    if (canIntensity && next >= 50 && next <= 125) invoke(() => onIntensity(next, startControlTiming()))
  }
  const changeDifficulty = (delta: number) => {
    const next = Math.max(30, Math.min(100, difficulty + delta))
    if (canDifficulty && next !== difficulty && onTrainerDifficulty) invoke(() => onTrainerDifficulty(next))
  }
  const togglePause = () => { if (canPause) invoke(activity.state === 'paused' ? onResume : onPause) }
  const skip = () => {
    if (!canSkip || skipTimer.current !== undefined) return
    setSkipCooling(true)
    skipTimer.current = setTimeout(() => { skipTimer.current = undefined; setSkipCooling(false) }, 1000)
    invoke(onSkip)
  }
  const end = () => {
    if (ending.current) return
    ending.current = true
    setEndPending(true)
    void onEnd().catch(() => showNotice('结束训练未确认，请重试。')).finally(() => { ending.current = false; setEndPending(false) })
  }

  useEffect(() => () => {
    clearTimeout(skipTimer.current)
    clearTimeout(noticeTimer.current)
    clearTimeout(cameraTimer.current)
    clearTimeout(softRampTimer.current)
  }, [])
  useEffect(() => {
    const isModalOrSettingsOpen = () => Boolean(settings || modalOpen || document.querySelector('dialog[open], [aria-modal="true"]'))
    const keydown = (event: KeyboardEvent) => {
      const modalOrSettingsOpen = isModalOrSettingsOpen()
      // Global Spacebar PTT is owned at root `App.tsx` across all pages so ActivityPage
      // never double-triggers PTT, while still preventing Chromium from synthesizing
      // Space button clicks on Pause / Free Ride even when voice input is off (`P0-8`).
      const action = dispatchActivityKeydown(event, {
        modalOrSettingsOpen,
        canDifficulty,
        canIntensity,
        canPause,
        viewMode,
        voicePttEnabled: false
      })
      if (!action) return
      switch (action.type) {
        case 'difficulty':
          event.preventDefault()
          changeDifficulty(action.delta)
          return
        case 'intensity':
          event.preventDefault()
          changeIntensity(action.delta)
          return
        case 'toggle_pause':
          event.preventDefault()
          togglePause()
          return
        case 'toggle_minimal':
          selectView(viewMode === 'minimal' ? lastFullView : 'minimal')
          return
        case 'cycle_camera':
          cycleCamera()
          return
      }
    }
    const keyup = (event: KeyboardEvent) => {
      const isSpace = event.code === 'Space' || event.key === LOCAL_VOICE_PTT_DEFAULTS.triggerKey
      if (!isSpace) return
      if (shouldPreventActivitySpaceDefault(event, isModalOrSettingsOpen())) {
        event.preventDefault()
      }
    }
    window.addEventListener('keydown', keydown)
    window.addEventListener('keyup', keyup)
    return () => {
      window.removeEventListener('keydown', keydown)
      window.removeEventListener('keyup', keyup)
    }
  })
  const leading = <>
    {viewMode === '3d' && <>
      <button type="button" className="camera-cycle" aria-label="切换相机视角" data-camera={camera}
        title={cameraLabels[camera]} onClick={cycleCamera}>📷</button>
      <span className="activity-toolbar-divider" aria-hidden="true" />
    </>}
    <div className="view-toggle" role="group" aria-label="视图模式">
      <button
        type="button"
        className="view-toggle__btn"
        aria-label="标准视图"
        title="标准 3D 视图"
        aria-pressed={viewMode !== 'minimal'}
        data-view-button="standard"
        onClick={() => { if (viewMode !== '3d') selectView('3d') }}
      >
        <HudStandardIcon />
      </button>
      <button
        type="button"
        className="view-toggle__btn"
        aria-label="极简虚拟码表"
        title="极简虚拟码表 (M)"
        aria-pressed={viewMode === 'minimal'}
        data-view-button="minimal"
        onClick={() => { if (viewMode !== 'minimal') selectView('minimal') }}
      >
        <HudMinimalIcon />
      </button>
    </div>
  </>
  const trailing = (
    <button
      type="button"
      className="ride-settings-toggle"
      aria-label="骑行设置"
      aria-expanded={settings}
      aria-controls="ride-settings"
      onClick={() => (settings ? setSettings(false) : openDrawer())}
    >
      ⚙
      <i
        data-ok={trainerFresh && hrConnected && hrFresh}
        data-tone={!trainerConnected || hrDisconnectedAfterStart ? 'error' : hrUnconnectedHint ? 'warn' : 'ok'}
        aria-hidden="true"
      />
    </button>
  )

  const scannedDevices = snapshot.devices.scan?.devices ?? []
  const scannedHrDevices = scannedDevices.filter(d => d.kind === 'heart_rate')
  const scannedTrainerDevices = scannedDevices.filter(d => d.kind === 'trainer')
  const scanGeneration = snapshot.devices.scan?.generation ?? 1
  const isScanningBle = snapshot.devices.scan?.status === 'scanning'

  const handleTriggerReconnect = async (kind: DeviceKind) => {
    if (!onReconnect || deviceActionBusy) return
    setDeviceActionBusy(`reconnect:${kind}`)
    setDeviceErrorByKind(prev => ({ ...prev, [kind]: null }))
    try {
      await onReconnect(kind)
      if (kind === 'trainer') {
        const targetText =
          !isSegment && activity.resolved_intent_target_watts
            ? `ERG ${Math.round(activity.resolved_intent_target_watts)} W`
            : isSegment
              ? 'SIM 坡度控阻'
              : '目标阻力'
        setTrainerSoftRampNotice(`已重连 · 正在 3 秒柔启恢复 ${targetText}`)
        clearTimeout(softRampTimer.current)
        softRampTimer.current = setTimeout(() => setTrainerSoftRampNotice(null), 3200)
        showNotice('骑行台已重连 · 正在 3 秒柔启恢复控阻')
      } else {
        showNotice('心率带已热重连 · 心率数据 1 秒内恢复')
      }
    } catch {
      setDeviceErrorByKind(prev => ({
        ...prev,
        [kind]:
          kind === 'trainer'
            ? '未检测到骑行台广播，请确认电源或轻踩踏板唤醒'
            : '未检测到心率带信号，请确认已佩戴湿润电极后重试'
      }))
    } finally {
      setDeviceActionBusy(null)
    }
  }

  const handleInlineScan = async (kind: DeviceKind) => {
    if (kind === 'heart_rate') setHrScanExpanded(true)
    else setTrainerScanExpanded(true)
    if (!onScanDevices || deviceActionBusy) return
    setDeviceActionBusy(`scan:${kind}`)
    setDeviceErrorByKind(prev => ({ ...prev, [kind]: null }))
    try {
      await onScanDevices({ kind, timeoutSeconds: 12 })
    } catch {
      setDeviceErrorByKind(prev => ({
        ...prev,
        [kind]:
          kind === 'heart_rate'
            ? '心率带扫描未启动，请确认蓝牙权限与电源状态'
            : '骑行台扫描未启动，请确认蓝牙状态或先暂停控阻'
      }))
    } finally {
      setDeviceActionBusy(null)
    }
  }

  const handleInlineConnect = async (kind: DeviceKind, deviceId: string, label: string) => {
    if (!onConnectDevice || deviceActionBusy) return
    setDeviceActionBusy(`connect:${deviceId}`)
    setDeviceErrorByKind(prev => ({ ...prev, [kind]: null }))
    try {
      if (kind === 'heart_rate' && hrConnected && onDisconnectDevice) {
        await onDisconnectDevice('heart_rate')
      }
      await onConnectDevice(kind, deviceId, scanGeneration)
      if (kind === 'heart_rate') {
        setHrScanExpanded(false)
        showNotice(`已热补连心率带：${label}（未中断骑行与房间）`)
      } else {
        setTrainerScanExpanded(false)
        setTrainerSwitchConfirm(false)
        showNotice(`已连接骑行台：${label}`)
      }
    } catch {
      setDeviceErrorByKind(prev => ({
        ...prev,
        [kind]:
          kind === 'heart_rate'
            ? `未能连接到 ${label}，请确认佩戴正常后重试`
            : `未能连接到 ${label}，请确认骑行台已唤醒`
      }))
    } finally {
      setDeviceActionBusy(null)
    }
  }

  const handleEmergencyUnload = () => {
    if (canControl && !freeRide) {
      invoke(() => onMode('free_ride', startControlTiming()))
      showNotice('已执行紧急卸阻：已释放控阻并切至自由滑行')
    }
    focusEnd()
  }

  const handleHotSwitchHud = async (pack: VerifiedPack<'hud'>) => {
    if (!onSelectHudPack) return
    const res = await onSelectHudPack(pack.key)
    if (res.ok) {
      showNotice(`已切换座舱 HUD：${getLocalizedPackName(pack.manifest.name, pack.manifest.id)}`)
    } else if (res.reason) {
      showNotice(res.reason)
    }
  }

  const alertAction = endFallbackError ? (
    <button type="button" onClick={focusEnd}>定位重试结束</button>
  ) : !trainerConnected && ready ? (
    <span style={{ display: 'inline-flex', gap: 6 }}>
      <button
        type="button"
        data-testid="alert-quick-reconnect"
        onClick={() => {
          openDrawer('devices')
          if (bindings?.trainer && onReconnect) {
            void handleTriggerReconnect('trainer')
          }
        }}
      >
        一键重连 / 设备
      </button>
      <button type="button" onClick={focusEnd}>定位结束按钮</button>
    </span>
  ) : hrDisconnectAlert ? (
    <span style={{ display: 'inline-flex', gap: 6 }}>
      <button type="button" data-testid="alert-hr-reconnect" onClick={() => openDrawer('devices')}>
        一键重连 / 设备
      </button>
      <button type="button" onClick={() => setHrAlertDismissed(true)}>稍后处理</button>
    </span>
  ) : null

  const livePowerW = liveMetric(snapshot.telemetry.power)
  const liveCadenceRpm = liveMetric(snapshot.telemetry.cadence)
  const liveHrBpm = liveMetric(snapshot.telemetry.heart_rate)
  const trainerDisplayName = snapshot.devices.trainer?.label ?? bindings?.trainer?.label ?? '智能骑行台'
  const hrDisplayName = snapshot.devices.heart_rate?.label ?? bindings?.heart_rate?.label ?? '心率带'
  const inSquadRoom = shouldShowInRideSquadBadge(peerStore)
  const squadPeerCount = inSquadRoom && peerStore ? Math.max(1, peerStore.readPeers().length + 1) : 0
  const dockPeers: readonly SquadDockPeer[] | undefined = peerStore ? peerStore.readPeers() : undefined
  const localSegmentId = isSegment
    ? (activeSegment?.id ?? session.segment.id)
    : (session.sceneSegment?.id ?? 'alpine-lakeside')
  const selfSMeters = isSegment
    ? (riderMeters ?? routeFacts?.route_s_meters ?? 0)
    : (routeFacts?.route_s_meters ?? routeFacts?.distance_meters ?? 0)
  const selfSpeedMps = routeFacts?.speed_mps ?? 0
  const loopLengthMeters = isSegment
    ? (activeSegment && hasContinuousLoop(activeSegment)
        ? activeSegment.trackBounds.segmentEndMeters - activeSegment.trackBounds.segmentStartMeters
        : null)
    : (!session.sceneSegment
        ? getAlpineLakesideLengthMeters()
        : hasContinuousLoop(session.sceneSegment)
          ? session.sceneSegment.trackBounds.segmentEndMeters - session.sceneSegment.trackBounds.segmentStartMeters
          : null)

  return <ActivityViewport
    viewMode={viewMode}
    hudComposition={hudComposition}
    renderSceneSlot={renderSceneSlot && (() => renderSceneSlot({ readLatest: telemetryStore.readLatest }))}
    threeScene={{ store: sceneStore, peerStore, weightKg, cameraMode: camera, quality, graphics, resolvedAutoPreset,
      paused: activity.state === 'paused',
      workout: isSegment ? null : session.workout,
      riderAppearance: preferences?.riderAppearance,
      ...(activeRiderPack ? { riderPack: activeRiderPack } : {}),
      segment: isSegment ? activeSegment : session.sceneSegment ?? null,
      pairedSegment: isSegment ? inactiveSegment : session.pairedSceneSegment ?? null,
      laoshanSummer: resolvedLaoshanSummer,
      longjingSpring: resolvedLongjingSpring,
      sayramSeason: resolvedSayramSeason,
      onRuntimeGraphicsUpdate: handleRuntimeGraphicsUpdate,
      onRideRenderSummary: handleRideRenderSummary,
      onLoadingStatus,
      onStageTimings,
      onReady: onSceneReady,
      onFallbackTo2D: reason => setFallback(reason) }}
    label={`${isSegment ? session.segment.name : session.workout.name} Activity 执行页面`}
    safetyAlert={alert}
    alertAction={alertAction}
    header={isSegment ? <SegmentHeader name={session.segment.name} live={segmentLive}
      elapsed={activity.elapsed_seconds} currentLap={snapshot.current_lap} blocked={blocked}
      enter={() => { if (onEnterSegment) invoke(onEnterSegment) }} /> : <CourseCapsule session={session} activity={activity} lap={snapshot.current_lap} />}
    hud={useOpenHudPack && activeHudPack ? (
      <CockpitHudOverlay
        hudPack={activeHudPack}
        telemetryStore={telemetryStore}
        sessionId={snapshot.diagnostics?.session_id ?? null}
        ftpWatts={session.ftp}
        weightKg={weightKg}
        targetWatts={activity.resolved_intent_target_watts}
        cadenceTarget={step?.cadenceTarget ? [step.cadenceTarget.minRpm, step.cadenceTarget.maxRpm] : null}
        isFreeRide={resolveCockpitHudIsFreeRide({ isSegment, freeRide, hasPowerTarget: Boolean(step?.powerTarget) })}
        isCourseMode={!isSegment}
        altitudeMeters={ready ? routeFacts?.altitude_meters ?? null : null}
        totalAscentMeters={ready ? routeFacts?.total_ascent_meters ?? null : null}
        difficultyPercent={difficulty}
        intensityPercent={activity.intensity_percent}
      />
    ) : (
      <DualRingGauge speedStore={ready ? telemetryStore : undefined} ftp={session.ftp} telemetry={displaySnapshot.telemetry} target={activity.resolved_intent_target_watts}
        freeRide={freeRide || !step?.powerTarget} ramp={step?.powerTarget?.shape === 'RAMP'}
        segment={isSegment ? { grade: ready ? routeFacts?.grade_percent ?? null : null,
          altitude: ready ? routeFacts?.altitude_meters ?? null : null, difficulty, freeRide } : undefined}
        cadenceTarget={step?.cadenceTarget ? [step.cadenceTarget.minRpm, step.cadenceTarget.maxRpm] : null} />
    )}
    assistant={toolbarSlots?.leading && toolbarSlots.trailing
      ? <>{createPortal(leading, toolbarSlots.leading)}{createPortal(trailing, toolbarSlots.trailing)}</>
      : <div className="activity-floating-bar activity-glass">{leading}{trailing}</div>}
    overlay={<>
      {activity.state === 'paused' && (
        <button type="button" className="activity-paused-pill" disabled={!canPause} onClick={togglePause}>⏸ 已暂停 · 随时点击继续</button>
      )}
      {isSegment ? <SectorRail live={segmentLive} /> : <WorkoutStepRail session={session} activity={activity} store={telemetryStore} liveTelemetry={displaySnapshot.telemetry} />}
      {peerStore && !settings && (
        <SquadCard
          peerStore={peerStore}
          localSegmentId={localSegmentId}
          selfSMeters={selfSMeters}
          selfSpeedMps={selfSpeedMps}
          loopLengthMeters={loopLengthMeters}
          collapsed={squadCollapsed}
          onCollapsedChange={setSquadCollapsed}
          userExpanded={squadUserExpanded}
          onUserExpandedChange={setSquadUserExpanded}
        />
      )}
      {graphics.showFps && viewMode === '3d' && (
        <div
          className={`cockpit-fps-pill ${isSegment ? 'cockpit-fps-pill--segment' : 'cockpit-fps-pill--course'}`}
          data-tone={fpsPillTone}
          data-testid="cockpit-fps-pill"
          aria-hidden="true"
        >
          <span className="cockpit-fps-pill__dot" />
          <span className="cockpit-fps-pill__value">{fpsPillText}</span>
        </div>
      )}
      {squadStartGate && (
        <SquadStartCountdownOverlay
          gate={squadStartGate}
          getClockOffsetMs={() => peerStore?.readClockOffsetMs() ?? 0}
          onGo={() => onSquadStartGo?.()}
          onCancel={() => onCancelSquadStartGate?.()}
        />
      )}
      {settings && <section
        id="ride-settings"
        className="ride-settings activity-glass"
        data-placement={drawerLayout.placement}
        data-active-tab={settingsTab}
        style={{
          top: `${drawerLayout.top}px`,
          right: `${drawerLayout.trailing}px`,
          width: `${drawerLayout.width}px`,
          maxHeight: `${drawerLayout.maxHeight}px`
        }}
        aria-label="骑行设置面板"
        onKeyDown={event => { if (event.key === 'Escape') setSettings(false) }}
      >
        <div className="ride-settings__header">
          <div className="ride-settings__title-row">
            <div className="ride-settings__title-group">
              <h2>骑行设置</h2>
              {inSquadRoom && (
                <span className="ride-settings__squad-pill" data-testid="ride-settings-squad-pill">
                  <span className="ride-settings__squad-dot" aria-hidden="true" />
                  <span>{squadPeerCount} 席小队房 · 不断房</span>
                </span>
              )}
            </div>
            <button
              type="button"
              className="ride-settings__close"
              aria-label="关闭骑行设置"
              onClick={() => setSettings(false)}
            >
              ×
            </button>
          </div>
          <div className="ride-settings__tabs" role="tablist" aria-label="骑行设置页签">
            <button
              type="button"
              role="tab"
              className="ride-settings__tab"
              aria-selected={settingsTab === 'cockpit'}
              aria-label="座舱与画面页签"
              data-testid="ride-settings-tab-cockpit"
              onClick={() => setSettingsTab('cockpit')}
            >
              座舱与画面
            </button>
            <button
              type="button"
              role="tab"
              className="ride-settings__tab"
              aria-selected={settingsTab === 'devices'}
              aria-label="设备与重连页签"
              data-testid="ride-settings-tab-devices"
              onClick={() => setSettingsTab('devices')}
            >
              <span>设备与重连</span>
              {hasDeviceAttention && (
                <span
                  className="ride-settings__tab-dot"
                  data-tone={!trainerConnected || hrDisconnectedAfterStart ? 'error' : 'warn'}
                  aria-hidden="true"
                />
              )}
            </button>
          </div>
        </div>

        <div className="ride-settings__body" role="tabpanel">
          {settingsTab === 'cockpit' ? (
            <>
              {availableHudPacks.length > 0 && onSelectHudPack && (
                <fieldset className="ride-settings__quality" data-testid="ride-settings-hud-switcher">
                  <legend>
                    <span>座舱 HUD（{availableHudPacks.length} 套一键热切）</span>
                  </legend>
                  <div className="ride-settings__hud-grid">
                    {availableHudPacks.map(pack => {
                      const selected = Boolean(activeHudPack) && packSelectionKeyEquals(activeHudPack!.key, pack.key)
                      const label = getLocalizedPackName(pack.manifest.name, pack.manifest.id)
                      const parts = label.split('·').map(s => s.trim())
                      return (
                        <button
                          key={`${pack.source}:${pack.manifest.id}:${pack.manifest.version}`}
                          type="button"
                          className="ride-settings__hud-tile"
                          aria-pressed={selected}
                          aria-label={`切换座舱 HUD：${label}`}
                          data-testid={`ride-settings-hud-${pack.manifest.id}`}
                          onClick={() => void handleHotSwitchHud(pack)}
                        >
                          <strong>{parts[1] ?? label}</strong>
                          <small>{parts[1] ? parts[0] : `${pack.entry.widgets.length} 图元 · 零模糊`}</small>
                        </button>
                      )
                    })}
                  </div>
                </fieldset>
              )}

              <fieldset className="ride-settings__quality">
                <legend>
                  <span>3D 画质预设</span>
                  {graphics.preset === 'custom' && <span className="ride-settings__custom-tag">自定义</span>}
                </legend>
                <div className="ride-settings__preset-grid">
                  {qualities.map(([value, name]) => <button
                    key={value}
                    type="button"
                    aria-pressed={graphics.preset === value}
                    aria-label={`画质预设：${name}`}
                    onClick={() => persist({ graphics: applyPresetSelection(graphics, value, resolvedAutoPreset) })}
                  >{name}</button>)}
                </div>
              </fieldset>

              {viewMode === '3d' && activeWeatherSpec && (
                <fieldset className="ride-settings__quality" data-testid="ride-settings-weather-fieldset">
                  <legend>
                    <span>
                      {activeAtmosphereSpec?.dimensionTitle ??
                        (activeWeatherSpec.wireKey === 'sayramSeason' ? '场景季节' : '场景天气')}
                    </span>
                  </legend>
                  <div className="ride-settings__preset-grid">
                    {activeWeatherSpec.options.map(opt => (
                      <button
                        key={opt.id}
                        type="button"
                        aria-pressed={effectiveWeather === opt.id}
                        onClick={() => {
                          setSelectedWeather(opt.id)
                          const next = saveWorldAtmospherePreference(
                            activeWeatherWorldId,
                            opt.id,
                            preferences?.sceneAtmospherePreferences,
                            updated => persist({ sceneAtmospherePreferences: updated })
                          )
                          void next
                        }}
                        data-testid={`ride-settings-weather-opt-${opt.id}`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </fieldset>
              )}

              <div className="ride-settings__fps-row">
                <span>帧率显示</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={graphics.showFps}
                  className={graphics.showFps ? 'ride-settings__toggle is-on' : 'ride-settings__toggle'}
                  onClick={() => persist({ graphics: { ...graphics, showFps: !graphics.showFps } })}
                  data-testid="ride-settings-show-fps"
                >
                  {graphics.showFps ? '开' : '关'}
                </button>
              </div>

              <div className="ride-settings__perf-grid" data-testid="ride-settings-runtime-summary">
                <div className="ride-settings__perf-cell">
                  <span>绘制缓冲</span>
                  <strong>
                    {liveGraphicsRuntime.actualBufferWidth && liveGraphicsRuntime.actualBufferHeight
                      ? `${liveGraphicsRuntime.actualBufferWidth} × ${liveGraphicsRuntime.actualBufferHeight}`
                      : '-- × --'}
                  </strong>
                </div>
                <div className="ride-settings__perf-cell">
                  <span>实测帧率 / 上限</span>
                  <strong>
                    {liveGraphicsRuntime.measuredFps !== null ? `${Math.round(liveGraphicsRuntime.measuredFps)} FPS` : '-- FPS'}
                    {liveGraphicsRuntime.effectiveFpsCap ? ` / ${liveGraphicsRuntime.effectiveFpsCap}` : ''}
                  </strong>
                </div>
                <div className="ride-settings__perf-cell">
                  <span>实际引擎</span>
                  <strong>{fpsPillEngineTag}</strong>
                </div>
                <div
                  className="ride-settings__perf-cell"
                  data-warn={liveGraphicsRuntime.restrictionReasons.length > 0 ? 'true' : undefined}
                >
                  <span>温控与限幅</span>
                  <strong>
                    {liveGraphicsRuntime.restrictionReasons.length > 0
                      ? liveGraphicsRuntime.restrictionReasons.map(formatRestrictionReasonZh).join(' · ')
                      : '正常 · 无降频'}
                  </strong>
                </div>
              </div>

              <p>有效 FTP · <strong>{session.ftp} W</strong> · {session.ftpSource ? ftpSourceLabel[session.ftpSource] : '本次训练基准'}</p>
              {(activeHudPack || activeSkinPackName || activeRiderPackName) && (
                <p data-testid="ride-settings-active-packs">
                  当前资源包 · HUD：{activeHudPack ? getLocalizedPackName(activeHudPack.manifest.name, activeHudPack.manifest.id) : '内置'}
                  {activeSkinPackName ? ` · 皮肤：${activeSkinPackName}` : ''}
                  {activeRiderPackName ? ` · 车手：${activeRiderPackName}` : ''}
                </p>
              )}
              <p className="ride-settings__more-hint">更多分辨率、细节特效与渲染引擎请前往「主设置 › 画面与渲染」（下次骑行生效）</p>
            </>
          ) : (
            <div data-testid="ride-settings-devices-panel">
              {inSquadRoom && (
                <div className="ride-settings__squad-banner" data-testid="ride-settings-squad-protection">
                  当前处于 {squadPeerCount} 席小队房，补连重连传感器不会退房
                </div>
              )}

              {/* Slot 1: Smart Trainer (FTMS) */}
              <div
                className="ride-device-card"
                data-device-slot="trainer"
                data-state={trainerConnected ? 'connected' : 'disconnected'}
                data-testid="ride-device-slot-trainer"
              >
                <div className="ride-device-card__head">
                  <span className="ride-device-card__title">
                    <span className="ride-device-card__dot" aria-hidden="true" />
                    <span>智能骑行台 · {trainerDisplayName}</span>
                  </span>
                  <span className="ride-device-card__metric">
                    {trainerConnected
                      ? `${livePowerW !== null ? Math.round(livePowerW) : '—'} W · ${liveCadenceRpm !== null ? Math.round(liveCadenceRpm) : '—'} rpm`
                      : '— W · — rpm'}
                  </span>
                </div>
                <p className="ride-device-card__sub">
                  {trainerConnected
                    ? trainerFresh
                      ? 'FTMS 控阻在线 · 遥测实时刷新'
                      : '已连接 · 等待踩踏信号'
                    : '连接中断 · 已暂停控阻（不会退出房间）'}
                </p>

                {trainerSoftRampNotice && (
                  <div className="ride-device-card__ramp-banner" role="status" data-testid="trainer-soft-ramp-notice">
                    {trainerSoftRampNotice}
                  </div>
                )}

                {deviceErrorByKind.trainer && (
                  <p className="ride-device-card__sub" style={{ color: '#FCA5A5' }} role="alert">
                    {deviceErrorByKind.trainer}
                  </p>
                )}

                {trainerConnected ? (
                  <div className="ride-device-card__actions">
                    <button
                      type="button"
                      disabled={busy || pending || endPending}
                      onClick={() => setTrainerSwitchConfirm(true)}
                      data-testid="trainer-switch-btn"
                    >
                      更换设备
                    </button>
                  </div>
                ) : (
                  <div className="ride-device-card__actions">
                    {bindings?.trainer && onReconnect && (
                      <button
                        type="button"
                        className="ride-device-card__btn-primary"
                        disabled={!canReconnect || deviceActionBusy !== null}
                        aria-label="立即重连骑行台"
                        data-testid="trainer-reconnect-btn"
                        onClick={() => void handleTriggerReconnect('trainer')}
                      >
                        {deviceActionBusy === 'reconnect:trainer' ? '正在重连骑行台…' : '立即重连'}
                      </button>
                    )}
                    {onScanDevices && (
                      <button
                        type="button"
                        disabled={deviceActionBusy !== null || (activity.state === 'running' && trainerConnected)}
                        onClick={() => void handleInlineScan('trainer')}
                        data-testid="trainer-scan-btn"
                      >
                        {deviceActionBusy === 'scan:trainer' ? '扫描中…' : '扫描并连接'}
                      </button>
                    )}
                    {deviceErrorByKind.trainer && (
                      <>
                        {canControl && !freeRide && (
                          <button type="button" onClick={() => invoke(() => onMode('free_ride', startControlTiming()))}>
                            切自由骑继续
                          </button>
                        )}
                        <button type="button" onClick={focusEnd}>安全结束</button>
                      </>
                    )}
                  </div>
                )}

                {trainerSwitchConfirm && (
                  <div className="ride-device-card__confirm" role="alertdialog" data-testid="trainer-switch-confirm">
                    <strong>将先暂停控阻并切换骑行台</strong>
                    <p>为防止飞轮阻力意外突跳，系统将先释放当前控阻并暂停计时，切换成功后再由你点击继续并柔启恢复。</p>
                    <div className="ride-device-card__actions">
                      <button type="button" onClick={() => setTrainerSwitchConfirm(false)}>取消</button>
                      <button
                        type="button"
                        className="ride-device-card__btn-primary"
                        onClick={() => {
                          if (activity.state === 'running' && canPause) {
                            invoke(onPause)
                          }
                          setTrainerSwitchConfirm(false)
                          setTrainerScanExpanded(true)
                        }}
                      >
                        确认暂停并切换
                      </button>
                    </div>
                  </div>
                )}

                {trainerScanExpanded && (
                  <div className="ride-device-scan-list" data-testid="trainer-inline-scan-list">
                    {scannedTrainerDevices.length === 0 ? (
                      <p className="ride-device-card__sub">
                        {isScanningBle ? '正在扫描附近 FTMS 骑行台…' : '未发现可切换骑行台，请轻踩踏板唤醒后重试'}
                      </p>
                    ) : (
                      scannedTrainerDevices.map(dev => (
                        <div key={dev.id} className="ride-device-scan-row">
                          <div className="ride-device-scan-row__info">
                            <strong>{dev.label}</strong>
                            <small>{dev.id === bindings?.trainer?.id ? '上次使用 · FTMS' : 'FTMS 控阻'}</small>
                          </div>
                          <button
                            type="button"
                            disabled={deviceActionBusy !== null}
                            aria-label={`连接 ${dev.label}`}
                            onClick={() => void handleInlineConnect('trainer', dev.id, dev.label)}
                          >
                            连接
                          </button>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>

              {/* Slot 2: Heart Rate Monitor (BLE HR · Zero-Exit Hot-Connect!) */}
              <div
                className="ride-device-card"
                data-device-slot="heart_rate"
                data-state={hrConnected ? 'connected' : hrDisconnectedAfterStart ? 'disconnected' : 'unconnected'}
                data-testid="ride-device-slot-hr"
              >
                <div className="ride-device-card__head">
                  <span className="ride-device-card__title">
                    <span className="ride-device-card__dot" aria-hidden="true" />
                    <span>心率带 · {hrDisplayName}</span>
                  </span>
                  <span className="ride-device-card__metric">
                    {hrConnected && liveHrBpm !== null ? `${Math.round(liveHrBpm)} bpm` : '— bpm'}
                  </span>
                </div>
                <p className="ride-device-card__sub">
                  {hrConnected
                    ? hrFresh
                      ? 'BLE 心率实时在线'
                      : '已连接 · 等待心率读数'
                    : hrDisconnectedAfterStart
                      ? '信号中断 · 心率已降级 —（控阻与 3D 画面不受影响）'
                      : '未连接 · 支持骑行中热补连。连接心率带不中断 3D 画面与控阻，不会退出当前房间，连上后 1 秒内恢复显示。'}
                </p>

                {deviceErrorByKind.heart_rate && (
                  <p className="ride-device-card__sub" style={{ color: '#FCA5A5' }} role="alert">
                    {deviceErrorByKind.heart_rate}
                  </p>
                )}

                <div className="ride-device-card__actions">
                  {!hrConnected && bindings?.heart_rate && onReconnect && (
                    <button
                      type="button"
                      className="ride-device-card__btn-primary"
                      disabled={deviceActionBusy !== null}
                      aria-label="立即重连上次心率带"
                      data-testid="hr-reconnect-btn"
                      onClick={() => void handleTriggerReconnect('heart_rate')}
                    >
                      {deviceActionBusy === 'reconnect:heart_rate' ? '正在重连…' : '立即重连上次设备'}
                    </button>
                  )}
                  <button
                    type="button"
                    className={!hrConnected && !bindings?.heart_rate ? 'ride-device-card__btn-primary' : undefined}
                    disabled={deviceActionBusy !== null}
                    aria-label="扫描附近心率带"
                    data-testid="hr-hot-scan-btn"
                    onClick={() => void handleInlineScan('heart_rate')}
                  >
                    {deviceActionBusy === 'scan:heart_rate'
                      ? '扫描中 (12s)…'
                      : hrConnected
                        ? '更换心率带'
                        : '扫描并连接'}
                  </button>
                </div>

                {hrScanExpanded && (
                  <div className="ride-device-scan-list" data-testid="hr-inline-scan-list">
                    {scannedHrDevices.length === 0 ? (
                      <p className="ride-device-card__sub">
                        {isScanningBle
                          ? '正在扫描附近 BLE 心率带（仅过滤 0x180D，12 秒自动止扫）…'
                          : '未找到心率带？确认已佩戴湿润电极后点击上方「扫描并连接」重试'}
                      </p>
                    ) : (
                      scannedHrDevices.map(dev => (
                        <div key={dev.id} className="ride-device-scan-row" data-testid={`hr-scan-item-${dev.id}`}>
                          <div className="ride-device-scan-row__info">
                            <strong>{dev.label}</strong>
                            <small>
                              {dev.id === bindings?.heart_rate?.id ? '上次使用 · ' : ''}
                              BLE HR · {dev.rssi != null ? `${dev.rssi} dBm` : '信号良好'}
                            </small>
                          </div>
                          <button
                            type="button"
                            className="ride-device-card__btn-primary"
                            disabled={deviceActionBusy !== null}
                            aria-label={`连接 ${dev.label}`}
                            data-testid={`hr-hot-connect-${dev.id}`}
                            onClick={() => void handleInlineConnect('heart_rate', dev.id, dev.label)}
                          >
                            {deviceActionBusy === `connect:${dev.id}` ? '连接中…' : '连接'}
                          </button>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>

              {ASSISTANT_CLIENT_ENABLED && voiceStatus && <p>语音设备 · {voiceStatus}</p>}
              <p className="ride-settings__more-hint">
                运行诊断 · {ready ? '训练服务就绪' : '训练服务不可用'} · {busy || pending ? 'Host 正在处理操作' : 'Host 无待处理操作'}
              </p>
            </div>
          )}
        </div>

        <div className="ride-settings__footer">
          <button
            type="button"
            className="ride-settings__footer-btn"
            aria-label="紧急优雅三步卸阻，安全释放骑行台阻力"
            data-testid="ride-settings-emergency-unload"
            onClick={handleEmergencyUnload}
          >
            紧急优雅 3 步卸阻
          </button>
        </div>
      </section>}
      <div className="activity-notices">
        {fallback !== null && <div role="status" className="activity-glass">3D 场景暂不可用，已切换为应急曲线视图，训练不受影响
          <button type="button" onClick={() => { setChosenView('3d'); setFallback(null) }}>重试 3D</button></div>}
        {cameraToast && viewMode === '3d' && <div role="status" className="activity-glass">{cameraLabels[camera]}</div>}
        {notice && <div role="status" className="activity-glass">{notice}</div>}
      </div>
    </>}
    render2d={() => activeSegment ? <div className="activity-2d"><SegmentElevationDock segment={activeSegment} riderMeters={riderMeters} peers={dockPeers} expanded /></div> : <div className="activity-2d"><RealtimeChart history={telemetryStore.readHistory()} snapshot={displaySnapshot} /></div>}
    renderMinimal={() => <MinimalBikeComputer
      session={session}
      snapshot={snapshot}
      displaySnapshot={displaySnapshot}
      ready={ready}
      layout={minimalLayout}
      pinned={minimalPinned}
      safetyAlert={alert}
      notice={notice}
      busy={busy || pending || endPending}
      freeRide={freeRide}
      canIntensity={canIntensity}
      canDifficulty={canDifficulty}
      canPause={canPause}
      canSkip={canSkip}
      difficulty={difficulty}
      activeSegment={activeSegment}
      onToggleLayout={toggleMinimalLayout}
      onTogglePinned={toggleMinimalPinned}
      onExpand={expandFromMinimal}
      onChangeIntensity={changeIntensity}
      onChangeDifficulty={changeDifficulty}
      onTogglePause={togglePause}
      onSkip={skip}
      onEnterSegment={onEnterSegment ? () => invoke(onEnterSegment) : undefined}
    />}
    timeline={isSegment && activeSegment ? (viewMode === '3d' && <section className="activity-overview activity-glass segment-track-dock" aria-label="赛段路线与高程">
      <SegmentElevationDock segment={activeSegment} riderMeters={riderMeters} grade={routeFacts?.grade_percent} peers={dockPeers} />
    </section>) : !isSegment && <FullWorkoutOverview session={session} activity={activity} />}
    controls={<section
      className="control-dock activity-glass"
      aria-label="训练控制坞"
      aria-busy={busy || pending || endPending}
      data-safety-top-layer="true"
      data-testid="host-safety-control-dock"
    >
      {isSegment ? <div className="control-dock__intensity">
        <small>坡度感</small>
        <button type="button" disabled={!canDifficulty || difficulty <= 30} onClick={() => changeDifficulty(-5)}>−5%</button>
        <output>{difficulty}%</output>
        <button type="button" disabled={!canDifficulty || difficulty >= 100} onClick={() => changeDifficulty(5)}>＋5%</button>
      </div> : <div className="control-dock__intensity">
        <small>强度</small>
        <button type="button" aria-label="Intensity 减少 1%" disabled={!canIntensity || activity.intensity_percent <= 50} onClick={() => changeIntensity(-1)}>−</button>
        <output>{activity.intensity_percent}%</output>
        <button type="button" aria-label="Intensity 增加 1%" disabled={!canIntensity || activity.intensity_percent >= 125} onClick={() => changeIntensity(1)}>＋</button>
      </div>}
      <div className="control-dock__mode" role="group" aria-label="控制模式">
        {([isSegment ? 'sim' : 'erg', 'free_ride'] as const).map(mode => <button type="button" key={mode}
          disabled={!canControl || (mode === 'sim' && snapshot.devices.capabilities.supports_simulation !== true)}
          aria-pressed={activity.global_mode === mode} onClick={() => invoke(() => onMode(mode, startControlTiming()))}>
          {mode === 'erg' ? 'ERG' : mode === 'sim' ? 'SIM 控阻' : isSegment ? '自由骑' : 'FreeRide'}
        </button>)}
      </div>
      <button
        type="button"
        className="control-dock__emergency-unload"
        disabled={!canControl || freeRide}
        title="急卸阻力：立即切至 FreeRide 释放控阻"
        aria-label="急卸阻力"
        data-testid="host-safety-emergency-unload"
        onClick={() => invoke(() => onMode('free_ride', startControlTiming()))}
      >
        急卸
      </button>
      <button
        type="button"
        className="control-dock__pause"
        disabled={!canPause}
        aria-pressed={activity.state === 'paused'}
        title={activity.state === 'paused' ? '继续训练 (P)' : '暂停训练 (P)'}
        data-testid="host-safety-pause"
        onClick={togglePause}
      >
        {activity.state === 'paused' ? '继续' : '暂停'}
      </button>
      {isSegment ? (segmentLive?.phase === 'in_segment' && !freeRide &&
        <small className="segment-mode-warning">切自由骑将失去纯净成绩</small>)
        : <button type="button" className="control-dock__skip" disabled={!canSkip} onClick={skip}>跳步</button>}
      {isPreStartGate && onCancelSquadStartGate ? (
        <button type="button" className="control-dock__finish" onClick={onCancelSquadStartGate} data-testid="control-dock-cancel-gate">
          退出起跑线
        </button>
      ) : (
        <HoldEnd buttonRef={endButton} onEnd={end} />
      )}
    </section>}
  />
}
