import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { evaluateRideStartSafety } from '../../../../shared/openPacks'
import { climbCategoryLabels, type CatalogSegment } from '../../../../shared/segmentContracts'
import type { OpenPacksHostController } from '../../openPacks/useOpenPacksHost'
import {
  ALPINE_LAKESIDE_ROUTE_IDENTITY,
  SQUAD_START_COUNTDOWN_SECONDS,
  type SquadRideKind,
  type SquadRouteIdentity
} from '../../../../shared/squadContracts'
import {
  getSceneChoiceSpec,
  getWorldAtmosphereSpec,
  resolveSceneChoiceWireParams,
  resolveWorldAtmospherePreset,
  type SceneChoiceId,
  type WorldAtmosphereSpec
} from '../../../../shared/sceneWeather'
import { useSceneAtmospherePreferences } from '../../atmospherePreferences'
import { AtmosphereIcon, SceneAtmospherePicker } from './SceneAtmospherePicker'
import { resolveEffectiveFtp } from '../../../../shared/effectiveFtp'
import {
  RIDER_KIT_SHORT_LABELS,
  RIDER_KIT_SWATCHES,
  formatRiderAppearanceSummary,
  resolveRiderAppearancePreference
} from '../../../../shared/riderAppearance'
import type { ProductRuntime } from '../../App'
import type { ActivitySession } from '../../ActivityPage'
import type { BeginIntro } from '../../activity/ActivityIntroOverlay'
import { startWithIntro } from '../../activity/ActivityIntroOverlay'
import type { SquadPeerStore } from '../../activity/squadPeerStore'
import {
  CatalogRevisionConflictError,
  formatSquadErrorMessage,
  parseSquadError,
  squadCreate,
  squadInspect,
  squadJoin,
  squadLeave,
  squadSetAtmosphere
} from '../../api'
import type { useAccountFacts } from '../accountFacts'
import { ftpRangeWarning, ftpSourceLabel } from '../accountFacts'
import { defaultWorkoutQuery } from '../WorkoutFilters'
import { getSceneArt, resolveSceneVisualId } from '../../assets/design-v2/sceneVisualRegistry'
import { formatDuration } from '../../formatDuration'
import { findPairedSegment } from '../../sessionLifecycle'
import { DEFAULT_WORKOUT_SCENE_NAME, segmentCatalogClient } from '../../SegmentBrowser'
import { drawerRevision, workoutCatalogClient, type CatalogWorkout } from '../../workoutCatalog'
import {
  enrichWorkoutForPlaza,
  formatStepDuration,
  getThemeName,
  zoneColorForRatio
} from './coursePlazaModel'
import { ScrubbablePowerCurve } from './CoursePlazaProfileSvg'
import { nextDefaultPacerWkg, PacerCardList } from './PacerCardList'
import { SceneBadge } from './SceneBadge'
import { SceneTelemetryVisual } from './SceneTelemetryVisual'
import { SquadStagingView } from './SquadStagingView'
import {
  buildSquadJoinTarget,
  computeScaledCourseLoad,
  formatSquadRoomCode,
  getSceneBadgeInfo,
  groupSegmentsByScene,
  isValidLaunchFtp,
  isValidSquadRoomCode,
  MAX_SOLO_PACERS,
  normalizeSquadRoomCode,
  resolveSquadRouteMatch,
  SCENE_METADATA,
  type LaunchModalTarget,
  type LocalPacerCardItem,
  type LocalPacerSelection,
  type PendingLaunchRequest,
  type SquadJoinTarget,
  type SquadLaunchConfig
} from './workbenchTypes'
import { IconBike, IconCheck, IconPlay, IconX } from './WorkbenchIcons'

const LAUNCH_INTENSITY_MIN = 50
const LAUNCH_INTENSITY_MAX = 150
const LAUNCH_FTP_MIN = 80
const LAUNCH_FTP_MAX = 500
const LAUNCH_GRADE_MIN = 0
const LAUNCH_GRADE_MAX = 100

// Frozen Rust core runtime guardrails (clamp only at runtime IPC boundary)
const clampRuntimeFtp = (watts: number): number => Math.min(500, Math.max(100, Math.round(watts)))
const clampRuntimeIntensity = (pct: number): number => Math.min(125, Math.max(50, Math.round(pct)))
const clampRuntimeDifficulty = (pct: number): number => Math.min(100, Math.max(30, Math.round(pct)))

function resolveRouteIdentity(segment: CatalogSegment | null): SquadRouteIdentity {
  if (!segment) return ALPINE_LAKESIDE_ROUTE_IDENTITY
  return {
    routeId: segment.id,
    routeRevision: segment.revision,
    contentHash: segment.contentHash
  }
}

export type LaunchModalProps = {
  target: LaunchModalTarget | null
  segments: CatalogSegment[]
  earnedScenes: ReadonlySet<string>
  runtime: ProductRuntime
  account: ReturnType<typeof useAccountFacts>
  openPacks?: OpenPacksHostController
  peerStore: SquadPeerStore
  online?: boolean
  devicePopoverOpen?: boolean
  favoriteIds?: ReadonlySet<string>
  completedCounts?: ReadonlyMap<string, number>
  onToggleFavorite?(workoutId: string): void
  onSwitchWorkout?(workout: CatalogWorkout): void
  onClose(): void
  onRequestGuardedLeave?(): void
  onOpenDevicePopover(pending: PendingLaunchRequest | null): void
  onOpenRiderGarage?: () => void
  onStartActivity(session: ActivitySession, plannedWorkoutId?: string, localPacer?: LocalPacerSelection | null): void
  onLaunchIntro: BeginIntro
  onSceneDebug(segment: CatalogSegment): void
  onRequestLogin?(): void
  onSquadLaunchConfigChange?(config: SquadLaunchConfig | null): void
}

export function LaunchModal({
  target,
  segments,
  earnedScenes,
  runtime,
  account,
  openPacks,
  peerStore,
  online = true,
  devicePopoverOpen = false,
  favoriteIds,
  completedCounts,
  onToggleFavorite,
  onSwitchWorkout,
  onClose,
  onRequestGuardedLeave,
  onOpenDevicePopover,
  onOpenRiderGarage,
  onStartActivity,
  onLaunchIntro,
  onSceneDebug,
  onRequestLogin,
  onSquadLaunchConfigChange
}: LaunchModalProps) {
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

  const [workoutOverride, setWorkoutOverride] = useState<CatalogWorkout | null>(null)
  const [catalogNotice, setCatalogNotice] = useState<'stale' | 'removed' | 'confirm' | 'failed' | null>(null)
  const [ftpOverride, setFtpOverride] = useState('')
  const [ftpInput, setFtpInput] = useState<string | null>(null)
  const [intensity, setIntensity] = useState(100)
  const [intensityInput, setIntensityInput] = useState<string | null>(null)
  const [mode, setMode] = useState<'ERG' | 'FREE_RIDE'>(() =>
    target?.kind === 'workout' && enrichWorkoutForPlaza(target.workout).recommendedTrainerMode === 'resistance'
      ? 'FREE_RIDE'
      : 'ERG'
  )
  const [scrubStepIndex, setScrubStepIndex] = useState<number | null>(null)
  const [sceneTrayOpen, setSceneTrayOpen] = useState(false)
  const [sceneOverride, setSceneOverride] = useState<{ segment: CatalogSegment | null }>()
  const [selectedSegmentId, setSelectedSegmentId] = useState<string | null>(
    target?.kind === 'segment' ? target.initialSegmentId ?? null : null
  )
  const [warmupOverride, setWarmupOverride] = useState<boolean>()
  const [difficultyOverride, setDifficultyOverride] = useState<number>()
  const [difficultyInput, setDifficultyInput] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [starting, setStarting] = useState(false)

  // Solo SIM collapsible local pacer cards (0..5)
  const [localPacersOpen, setLocalPacersOpen] = useState(false)
  const [soloPacers, setSoloPacers] = useState<LocalPacerCardItem[]>([])
  const pacerSeqRef = useRef(0)

  // Unified collapsible 6-digit room-code join + staging / late-join state
  const [joinExpanded, setJoinExpanded] = useState(() =>
    Boolean(target && (target.kind === 'squad_join' || target.autoFocusRoomCode || target.initialTab === 'squad'))
  )
  const [roomCodeInput, setRoomCodeInput] = useState('')
  const [squadBusy, setSquadBusy] = useState(false)
  const [squadError, setSquadError] = useState<string | null>(null)
  const [squadErrorCode, setSquadErrorCode] = useState<string | null>(null)
  const [cooldownSec, setCooldownSec] = useState(0)
  const [lateJoinTarget, setLateJoinTarget] = useState<SquadJoinTarget | null>(null)
  const [squadRideKind, setSquadRideKind] = useState<SquadRideKind>('segment_sim')
  const [quickWorkouts, setQuickWorkouts] = useState<CatalogWorkout[]>([])
  const [squadWorkout, setSquadWorkout] = useState<CatalogWorkout | null>(null)
  const [confirmLeaveOpen, setConfirmLeaveOpen] = useState(false)
  const { preferences: atmoPrefs, setWorldAtmosphere } = useSceneAtmospherePreferences(
    account.preferences.sceneAtmospherePreferences,
    next => {
      void account.updatePreferences({ sceneAtmospherePreferences: next }).catch(() => undefined)
    }
  )
  const [sceneChoiceOverride, setSceneChoiceOverride] = useState<{ key: string; id: SceneChoiceId } | null>(null)

  const roomCodeInputRef = useRef<HTMLInputElement | null>(null)
  const startWorkoutRef = useRef<() => Promise<void>>(async () => undefined)
  const startSegmentRef = useRef<() => Promise<void>>(async () => undefined)
  const startLateJoinRef = useRef<() => Promise<void>>(async () => undefined)
  const createStagingRoomRef = useRef<() => Promise<void>>(async () => undefined)

  const inStagingRoom = Boolean(
    squadView.roomCode &&
      (squadView.roomPhase === 'staging' || squadView.roomPhase === 'launching') &&
      (squadView.connectionState === 'connected' || squadView.connectionState === 'reconnecting')
  )

  const targetKey = target
    ? target.kind === 'workout'
      ? `w:${target.workout.id}:${target.plannedWorkoutId ?? ''}:${target.initialSceneId ?? ''}`
      : target.kind === 'segment'
        ? `s:${target.sceneId}:${target.initialSegmentId ?? ''}`
        : `join:${target.autoFocusRoomCode ? '1' : '0'}`
    : ''

  useEffect(() => {
    if (!target) return
    setWorkoutOverride(null)
    setCatalogNotice(null)
    setFtpOverride('')
    setFtpInput(null)
    setIntensity(100)
    setIntensityInput(null)
    const initialMode =
      target.kind === 'workout' && enrichWorkoutForPlaza(target.workout).recommendedTrainerMode === 'resistance'
        ? 'FREE_RIDE'
        : 'ERG'
    setMode(initialMode)
    setScrubStepIndex(null)
    setSceneTrayOpen(false)
    setNotice(null)
    setStarting(false)
    setLocalPacersOpen(false)
    setSoloPacers([])
    setDifficultyInput(null)
    setJoinExpanded(Boolean(target.kind === 'squad_join' || target.autoFocusRoomCode || target.initialTab === 'squad'))
    setRoomCodeInput('')
    setSquadBusy(false)
    setSquadError(null)
    setSquadErrorCode(null)
    setCooldownSec(0)
    setLateJoinTarget(target.kind !== 'squad_join' && target.squadJoin?.roomPhase === 'riding' ? target.squadJoin : null)
    setConfirmLeaveOpen(false)

    if (target.kind === 'workout') {
      setSquadRideKind('workout')
      setSquadWorkout(target.workout)
      if (target.initialSceneId) {
        const matched = segments.find(
          s => s.id === target.initialSceneId || resolveSceneVisualId(s.worldBinding?.worldId ?? s.id) === resolveSceneVisualId(target.initialSceneId)
        )
        setSceneOverride(matched ? { segment: matched } : undefined)
      } else {
        setSceneOverride(undefined)
      }
      setSelectedSegmentId(null)
    } else if (target.kind === 'segment') {
      setSquadRideKind('segment_sim')
      setSquadWorkout(null)
      setSceneOverride(undefined)
      setSelectedSegmentId(target.initialSegmentId ?? null)
    } else {
      setSquadRideKind('segment_sim')
      setSquadWorkout(null)
      setSceneOverride(undefined)
      setSelectedSegmentId(null)
    }
  }, [targetKey])

  // Auto-focus 6-digit room code input when join fold is opened via explicit 口令进房
  useEffect(() => {
    if (!target || inStagingRoom || lateJoinTarget) return
    if (joinExpanded && (target.autoFocusRoomCode || target.kind === 'squad_join')) {
      roomCodeInputRef.current?.focus()
    }
  }, [target, joinExpanded, inStagingRoom, lateJoinTarget])

  // Load quick workouts catalog for staging/late-join workout switching
  useEffect(() => {
    if (!target) return
    if (!inStagingRoom && !lateJoinTarget && target.kind !== 'squad_join') return
    let active = true
    void workoutCatalogClient
      .query(defaultWorkoutQuery)
      .then(items => {
        if (!active) return
        setQuickWorkouts(items.slice(0, 20))
        setSquadWorkout(prev => prev ?? (target.kind === 'workout' ? target.workout : items[0] ?? null))
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [target, inStagingRoom, lateJoinTarget])

  // Cooldown timer for RATE_LIMITED
  useEffect(() => {
    if (cooldownSec <= 0) return
    const timer = setTimeout(() => {
      setCooldownSec(prev => Math.max(0, prev - 1))
    }, 1000)
    return () => clearTimeout(timer)
  }, [cooldownSec])

  // Check workout catalog revision freshness
  const activeWorkout = target?.kind === 'workout' ? workoutOverride ?? target.workout : null
  useEffect(() => {
    if (!activeWorkout) return
    let live = true
    void workoutCatalogClient
      .getWorkout(activeWorkout.id)
      .then(latest => {
        if (!live) return
        const change = drawerRevision(activeWorkout, latest)
        setCatalogNotice(prev => change ?? (prev === 'confirm' ? prev : null))
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [activeWorkout?.id, activeWorkout?.revision])

  const triggerGuardedLeave = () => {
    if (onRequestGuardedLeave) {
      onRequestGuardedLeave()
    } else {
      setConfirmLeaveOpen(true)
    }
  }

  const requestClose = () => {
    if (inStagingRoom) {
      triggerGuardedLeave()
      return
    }
    if (squadView.connectionState === 'connecting' || squadBusy) {
      onSquadLaunchConfigChange?.(null)
      peerStore.clear()
      void squadLeave().catch(() => undefined)
    }
    onClose()
  }

  useEffect(() => {
    if (!target || devicePopoverOpen || typeof window === 'undefined') return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return
      if (e.key === 'Escape') {
        e.preventDefault()
        if (confirmLeaveOpen) setConfirmLeaveOpen(false)
        else if (sceneTrayOpen) setSceneTrayOpen(false)
        else requestClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [target, devicePopoverOpen, sceneTrayOpen, confirmLeaveOpen, inStagingRoom])

  const sceneGroups = useMemo(() => groupSegmentsByScene(segments), [segments])

  // Resolve room segment when inside a staging room
  const stagingRoomSegment = useMemo(() => {
    if (!squadView.routeId || squadView.routeId === ALPINE_LAKESIDE_ROUTE_IDENTITY.routeId) return null
    return segments.find(s => s.id === squadView.routeId) ?? null
  }, [squadView.routeId, segments])

  const stagingRoomRouteLabel = stagingRoomSegment?.name ?? DEFAULT_WORKOUT_SCENE_NAME

  // Resolve default segment for segment targets or squad_join (supports both official worlds and open-pack scenes)
  const openPackTargetSegment = useMemo(() => {
    if (target?.kind !== 'segment' || !target.initialSegmentId) return null
    const candidate =
      segments.find(s => s.id === target.initialSegmentId) ??
      openPacks?.loaded.scenes.getBySegmentId(target.initialSegmentId)?.segment ??
      null
    return candidate && !candidate.worldBinding ? candidate : null
  }, [target, segments, openPacks])

  const activeGroup = useMemo(() => {
    if (target?.kind === 'segment') {
      if (openPackTargetSegment) {
        const fallbackSceneId = target.sceneId === 'default-loop' ? 'longjing' : target.sceneId
        return {
          sceneId: fallbackSceneId,
          fullName: openPackTargetSegment.name,
          region: openPackTargetSegment.region,
          biome: '开放示范场景',
          tagline: openPackTargetSegment.description,
          isFree: true,
          isLoop: false,
          terrain: openPackTargetSegment.metrics.climbCategory === 'ROLLING' ? ('rolling' as const) : ('climb' as const),
          climbCategory: openPackTargetSegment.metrics.climbCategory,
          segments: [openPackTargetSegment],
          defaultSegment: openPackTargetSegment
        }
      }
      return sceneGroups.find(g => g.sceneId === target.sceneId) ?? sceneGroups[0] ?? null
    }
    return sceneGroups[0] ?? null
  }, [sceneGroups, target, openPackTargetSegment])

  const activeSegment = useMemo(() => {
    if (!activeGroup) return null
    return activeGroup.segments.find(s => s.id === selectedSegmentId) ?? activeGroup.defaultSegment
  }, [activeGroup, selectedSegmentId])

  const companionSegment = useMemo(() => {
    if (sceneOverride !== undefined) return sceneOverride.segment
    return segments.find(item => item.id === account.preferences.workoutSceneId) ?? null
  }, [sceneOverride, segments, account.preferences.workoutSceneId])

  const lateJoinSegment = useMemo(() => {
    if (!lateJoinTarget || lateJoinTarget.routeId === ALPINE_LAKESIDE_ROUTE_IDENTITY.routeId) return null
    return segments.find(s => s.id === lateJoinTarget.routeId) ?? null
  }, [lateJoinTarget, segments])

  const sceneWorldInput = inStagingRoom
    ? (stagingRoomSegment?.worldBinding?.worldId ?? stagingRoomSegment?.id ?? null)
    : lateJoinTarget
      ? (lateJoinSegment?.worldBinding?.worldId ?? lateJoinSegment?.id ?? null)
      : target?.kind === 'workout'
        ? (companionSegment?.worldBinding?.worldId ?? companionSegment?.id ?? null)
        : target?.kind === 'segment'
          ? (activeSegment?.worldBinding?.worldId ?? activeSegment?.id ?? activeGroup?.sceneId ?? null)
          : null

  const sceneSegmentKey = inStagingRoom
    ? (stagingRoomSegment?.id ?? squadView.routeId ?? '')
    : lateJoinTarget
      ? (lateJoinSegment?.id ?? lateJoinTarget.routeId)
      : target?.kind === 'workout'
        ? (companionSegment?.id ?? 'default-loop')
        : target?.kind === 'segment'
          ? (activeSegment?.id ?? activeGroup?.sceneId ?? '')
          : ''

  const choiceSpec = getSceneChoiceSpec(sceneWorldInput)
  const atmosphereSpec = useMemo<WorldAtmosphereSpec | null>(() => {
    const rich = getWorldAtmosphereSpec(sceneWorldInput)
    if (rich) return rich
    if (!choiceSpec || choiceSpec.options.length < 2) return null
    const isSeason = choiceSpec.wireKey === 'sayramSeason'
    return {
      worldId: choiceSpec.worldId ?? (sceneWorldInput ?? 'world'),
      kind: isSeason ? 'season' : 'weather',
      dimensionTitle: isSeason ? '场景季节' : '场景天气',
      defaultId: choiceSpec.defaultId,
      l1BadgeSummary: choiceSpec.options.map(o => o.label).join(' · '),
      presets: choiceSpec.options.map(opt => ({
        id: opt.id,
        kind: isSeason ? 'season' : 'weather',
        label: opt.label,
        shortLabel: opt.label,
        caption: '',
        iconId: isSeason ? (opt.id === 'winter' ? 'snowflake' : 'sprout') : (opt.id === 'clear' || opt.id === 'sunny' ? 'sun' : 'rain_shower'),
        accentTone: opt.id === 'winter' ? 'sky' : 'jade',
        wireKey: choiceSpec.wireKey,
        wireValue: opt.id
      }))
    }
  }, [choiceSpec, sceneWorldInput])
  const canonicalAtmosphereWorldKey = atmosphereSpec?.worldId ?? choiceSpec?.worldId ?? sceneWorldInput ?? ''
  const isSquadHost = Boolean(
    inStagingRoom && squadView.hostUserId && squadView.selfUserId && squadView.hostUserId === squadView.selfUserId
  )
  const roomSyncedAtmosphereId =
    inStagingRoom && typeof squadView.sceneAtmosphereId === 'string' && squadView.sceneAtmosphereId.length > 0
      ? squadView.sceneAtmosphereId
      : lateJoinTarget && typeof lateJoinTarget.sceneAtmosphereId === 'string' && lateJoinTarget.sceneAtmosphereId.length > 0
        ? lateJoinTarget.sceneAtmosphereId
        : null
  const initialTargetAtmosphereId =
    target?.kind === 'segment' && typeof target.initialAtmosphereId === 'string' ? target.initialAtmosphereId : null

  const resolvedPreset = resolveWorldAtmospherePreset(
    sceneWorldInput,
    inStagingRoom
      ? (roomSyncedAtmosphereId ??
          (sceneChoiceOverride?.key === canonicalAtmosphereWorldKey ? sceneChoiceOverride.id : null))
      : lateJoinTarget
        ? roomSyncedAtmosphereId
        : (sceneChoiceOverride?.key === canonicalAtmosphereWorldKey ? sceneChoiceOverride.id : initialTargetAtmosphereId),
    atmoPrefs
  )
  const choice: SceneChoiceId | null = (resolvedPreset?.id as SceneChoiceId | undefined) ?? choiceSpec?.defaultId ?? null
  const sceneWire = useMemo(
    () => resolveSceneChoiceWireParams(sceneWorldInput, choice),
    [sceneWorldInput, choice]
  )
  const effectiveGraphicsQuality =
    account.preferences.graphics?.preset === 'low' || account.preferences.qualityPreset === 'low'
      ? 'low'
      : account.preferences.graphics?.preset === 'standard' || account.preferences.qualityPreset === 'standard'
        ? 'standard'
        : 'high'
  const isConstrainedGraphicsRuntime =
    account.preferences.graphics?.renderEngine === 'webgpu_compat' ||
    account.preferences.graphicsRuntime?.effectiveEngine === 'webgpu_compat'

  // Background profile sync NEVER overwrites user-adjusted FTP (ftpOverride stays sticky!)
  const parsedOverrideFtp = ftpOverride === '' ? null : Number(ftpOverride)
  const baseResolvedFtp = resolveEffectiveFtp({
    ...account,
    workout: (target?.kind === 'workout' ? activeWorkout : squadWorkout) ?? {}
  })
  const ftp =
    parsedOverrideFtp !== null && isValidLaunchFtp(parsedOverrideFtp)
      ? { watts: parsedOverrideFtp, source: 'session_override' as const }
      : baseResolvedFtp
  const invalidFtp = ftpOverride !== '' && !isValidLaunchFtp(Number(ftpOverride))
  const difficulty = difficultyOverride ?? account.preferences.trainerDifficultyPercent ?? 100
  const warmup = warmupOverride ?? account.preferences.segmentWarmupEnabled ?? false

  // Keep App.tsx synchronized with the latest staging room launch configuration
  useEffect(() => {
    if (!onSquadLaunchConfigChange) return
    if (!inStagingRoom) {
      return
    }
    const isAlpineRoom = squadView.routeId === ALPINE_LAKESIDE_ROUTE_IDENTITY.routeId
    const effectiveKind: SquadRideKind = isAlpineRoom ? 'workout' : squadRideKind

    if (effectiveKind === 'segment_sim' && stagingRoomSegment) {
      onSquadLaunchConfigChange({
        kind: 'segment_sim',
        segment: stagingRoomSegment,
        pairedSegment: stagingRoomSegment.worldBinding ? findPairedSegment(stagingRoomSegment, segments) : null,
        ftp: clampRuntimeFtp(ftp.watts),
        ftpSource: ftp.source,
        difficulty: clampRuntimeDifficulty(difficulty),
        ...sceneWire
      })
      return
    }

    const chosenWorkout = squadWorkout ?? activeWorkout ?? quickWorkouts[0] ?? null
    if (chosenWorkout) {
      onSquadLaunchConfigChange({
        kind: 'workout',
        workout: chosenWorkout,
        plannedWorkoutId: target?.kind === 'workout' ? target.plannedWorkoutId : undefined,
        ftp: clampRuntimeFtp(ftp.watts),
        ftpSource: ftp.source,
        intensity: clampRuntimeIntensity(intensity),
        mode,
        sceneSegment: stagingRoomSegment,
        pairedSceneSegment: stagingRoomSegment ? findPairedSegment(stagingRoomSegment, segments) : null,
        ...sceneWire
      })
    }
  }, [
    inStagingRoom,
    squadView.routeId,
    squadRideKind,
    stagingRoomSegment,
    segments,
    ftp.watts,
    ftp.source,
    difficulty,
    squadWorkout,
    activeWorkout,
    quickWorkouts,
    intensity,
    mode,
    target,
    sceneWire,
    onSquadLaunchConfigChange
  ])

  const workout = activeWorkout
  const plazaWorkout = useMemo(() => (workout ? enrichWorkoutForPlaza(workout) : null), [workout])
  const chainWorkouts = target?.kind === 'workout' ? target.chainWorkouts ?? [] : []
  const chainIndex = workout ? chainWorkouts.findIndex(w => w.id === workout.id) : -1
  const prevChainWorkout = chainIndex > 0 ? chainWorkouts[chainIndex - 1] : null
  const nextChainWorkout =
    chainIndex >= 0 && chainIndex < chainWorkouts.length - 1 ? chainWorkouts[chainIndex + 1] : null
  const prevChainPlaza = useMemo(
    () => (prevChainWorkout ? enrichWorkoutForPlaza(prevChainWorkout) : null),
    [prevChainWorkout]
  )
  const nextChainPlaza = useMemo(
    () => (nextChainWorkout ? enrichWorkoutForPlaza(nextChainWorkout) : null),
    [nextChainWorkout]
  )

  if (!target) return null

  const trainerConnected = runtime.snapshot?.devices.trainer_connection === 'connected'
  const trainerName = runtime.snapshot?.devices.trainer?.label || '智能骑行台'
  const hrConnected = runtime.snapshot?.devices.hr_connection === 'connected'
  const simSupported = runtime.snapshot?.devices.capabilities?.supports_simulation === true
  const simReady = trainerConnected && simSupported
  const activityActive = Boolean(runtime.snapshot?.activity && runtime.snapshot.activity.state !== 'ended' && !runtime.desktopEnd)
  const signedIn = account.identity.status === 'ready'
  const canUseSquad = signedIn && online
  const sceneDebugEnabled = account.preferences.sceneDebugEnabled === true
  const effectiveWeightKg = account.profile.effectiveWeightKg

  const savePref = (patch: Parameters<typeof account.updatePreferences>[0]) => {
    void account.updatePreferences(patch).catch(() => undefined)
  }

  const handleConfirmLeaveRoom = () => {
    setConfirmLeaveOpen(false)
    onSquadLaunchConfigChange?.(null)
    peerStore.clear()
    void squadLeave().catch(() => undefined)
    onClose()
  }

  // Solo Workout helpers
  const ftpInputValue = ftpInput ?? String(ftp.watts)
  const intensityInputValue = intensityInput ?? String(intensity)
  const difficultyInputValue = difficultyInput ?? String(difficulty)

  const handleSwitchChainWorkout = (nextWorkout: CatalogWorkout) => {
    setScrubStepIndex(null)
    if (onSwitchWorkout) {
      onSwitchWorkout(nextWorkout)
    } else {
      setWorkoutOverride(nextWorkout)
      const enriched = enrichWorkoutForPlaza(nextWorkout)
      setMode(enriched.recommendedTrainerMode === 'resistance' ? 'FREE_RIDE' : 'ERG')
    }
  }

  const handleFtpInputChange = (raw: string) => {
    setFtpInput(raw)
    const trimmed = raw.trim()
    if (trimmed === '') {
      setFtpOverride('')
      return
    }
    const parsed = Number(trimmed)
    if (isValidLaunchFtp(parsed)) {
      setFtpOverride(String(parsed))
    }
  }

  const commitFtpInput = (raw: string) => {
    const trimmed = raw.trim()
    if (trimmed === '') {
      setFtpOverride('')
      setFtpInput(null)
      return
    }
    const parsed = Number(trimmed)
    if (isValidLaunchFtp(parsed)) {
      const normalized = String(parsed)
      setFtpOverride(normalized)
      setFtpInput(normalized)
    } else {
      setFtpOverride(trimmed)
      setFtpInput(trimmed)
    }
  }

  const stepFtp = (delta: number) => {
    const nextWatts = Math.min(LAUNCH_FTP_MAX, Math.max(LAUNCH_FTP_MIN, ftp.watts + delta))
    const normalized = String(nextWatts)
    setFtpOverride(normalized)
    setFtpInput(normalized)
  }

  const handleIntensityInputChange = (raw: string) => {
    setIntensityInput(raw)
    const parsed = Number(raw.trim())
    if (Number.isInteger(parsed) && parsed >= LAUNCH_INTENSITY_MIN && parsed <= LAUNCH_INTENSITY_MAX) {
      setIntensity(parsed)
    }
  }

  const commitIntensityInput = (raw: string) => {
    const parsed = Number(raw.trim())
    const next = Number.isFinite(parsed)
      ? Math.min(LAUNCH_INTENSITY_MAX, Math.max(LAUNCH_INTENSITY_MIN, Math.round(parsed)))
      : 100
    setIntensity(next)
    setIntensityInput(null)
  }

  const stepIntensity = (delta: number) => {
    const next = Math.min(LAUNCH_INTENSITY_MAX, Math.max(LAUNCH_INTENSITY_MIN, intensity + delta))
    setIntensity(next)
    setIntensityInput(null)
  }

  const applyDifficulty = (rawValue: number) => {
    const next = Math.min(LAUNCH_GRADE_MAX, Math.max(LAUNCH_GRADE_MIN, Math.round(rawValue)))
    setDifficultyOverride(next)
    setDifficultyInput(null)
    savePref({ trainerDifficultyPercent: clampRuntimeDifficulty(next) })
  }

  const handleDifficultyInputChange = (raw: string) => {
    setDifficultyInput(raw)
    const parsed = Number(raw.trim())
    if (Number.isInteger(parsed) && parsed >= LAUNCH_GRADE_MIN && parsed <= LAUNCH_GRADE_MAX) {
      setDifficultyOverride(parsed)
      savePref({ trainerDifficultyPercent: clampRuntimeDifficulty(parsed) })
    }
  }

  const commitDifficultyInput = (raw: string) => {
    const parsed = Number(raw.trim())
    applyDifficulty(Number.isFinite(parsed) ? parsed : 100)
  }

  const selectCompanionScene = (seg: CatalogSegment | null) => {
    setSceneOverride({ segment: seg })
    savePref({ workoutSceneId: seg?.id ?? 'default' })
  }

  const refreshWorkout = async () => {
    if (!workout) return
    try {
      const latest = await workoutCatalogClient.getWorkout(workout.id)
      if (latest) {
        setWorkoutOverride(latest)
        setCatalogNotice('confirm')
      } else {
        setCatalogNotice('removed')
      }
    } catch {
      setCatalogNotice('failed')
    }
  }

  const doStartSoloWorkout = async () => {
    if (!workout) return
    if (ftpInput !== null && ftpInput.trim() !== '' && !isValidLaunchFtp(Number(ftpInput.trim()))) {
      commitFtpInput(ftpInput)
      return
    }
    if (invalidFtp || activityActive || starting || !runtime.ready || runtime.busy || catalogNotice === 'removed' || catalogNotice === 'failed') return
    if (!trainerConnected) {
      onOpenDevicePopover({
        kind: 'workout',
        title: workout.name,
        sceneLabel: companionSegment?.name ?? DEFAULT_WORKOUT_SCENE_NAME,
        onContinue: () => void startWorkoutRef.current()
      })
      return
    }
    setStarting(true)
    setNotice(null)
    const safeFtp = clampRuntimeFtp(ftp.watts)
    const safeIntensity = clampRuntimeIntensity(intensity)
    const session: ActivitySession = {
      workout,
      ftp: safeFtp,
      ftpSource: ftp.source,
      intensity: safeIntensity,
      controlMode: mode,
      sceneSegment: companionSegment,
      pairedSceneSegment: companionSegment ? findPairedSegment(companionSegment, segments) : null,
      ...sceneWire
    }
    try {
      const in3D = (account.preferences.defaultViewMode ?? '3d') === '3d'
      await startWithIntro(
        () =>
          runtime.startWorkout(workout, {
            accountScopeEpoch: account.identity.epoch,
            ftp: safeFtp,
            intensity: safeIntensity,
            mode
          }),
        in3D
          ? () =>
              onLaunchIntro({
                segment: companionSegment,
                title: workout.name,
                subtitle: `${formatDuration(workout.metrics.durationSeconds)} · 基准 FTP ${ftp.watts} W`
              })
          : undefined
      )
      onClose()
      onStartActivity(session, target.kind === 'workout' ? target.plannedWorkoutId : undefined, null)
    } catch (err) {
      if (err instanceof CatalogRevisionConflictError) {
        await refreshWorkout()
      } else if (String(err).includes('ACCOUNT_SCOPE_CHANGED')) {
        await account.reloadIdentity()
        setNotice('账号范围已变化，请核对 FTP 后重试。')
      } else {
        setNotice('未能启动课程，请检查骑行台连接后重试。')
      }
    } finally {
      setStarting(false)
    }
  }
  startWorkoutRef.current = doStartSoloWorkout

  const doStartSoloSegment = async () => {
    if (openPacks) {
      const safety = evaluateRideStartSafety({
        mode: openPacks.mode,
        loaded: openPacks.loaded,
        selectedSegment: activeSegment,
        requireSegment: true,
        activeHud: openPacks.selections.hud
      })
      if (!safety.allowed) {
        setNotice(safety.reasons.join(' '))
        return
      }
    }
    if (!activeSegment || !activeGroup) return
    if (activityActive || starting || !runtime.ready || runtime.busy) return
    if (!simReady) {
      onOpenDevicePopover({
        kind: 'segment',
        title: activeSegment.name,
        sceneLabel: activeGroup.fullName || SCENE_METADATA[activeGroup.sceneId].fullName,
        onContinue: () => void startSegmentRef.current()
      })
      return
    }
    setStarting(true)
    setNotice(null)
    const safeFtp = clampRuntimeFtp(ftp.watts)
    const safeDifficulty = clampRuntimeDifficulty(difficulty)
    try {
      const pairedSegment = activeSegment.worldBinding
        ? findPairedSegment(activeSegment, segments) ??
          findPairedSegment(activeSegment, await Promise.resolve().then(() => segmentCatalogClient.query({})).catch(() => []))
        : null
      await startWithIntro(
        () =>
          runtime.startSegment({
            accountScopeEpoch: account.identity.epoch,
            segmentId: activeSegment.id,
            contentHash: activeSegment.contentHash,
            baselineFtpWatts: safeFtp,
            trainerDifficultyPercent: safeDifficulty,
            warmupEnabled: warmup,
            mode: 'sim'
          }),
        () =>
          onLaunchIntro({
            segment: activeSegment,
            title: activeSegment.name,
            subtitle: `${(activeSegment.metrics.distanceMeters / 1000).toFixed(1)} km · 爬升 ${Math.round(activeSegment.metrics.totalAscentMeters)} m · 均坡 ${activeSegment.metrics.avgGradePercent.toFixed(1)}%`
          })
      )
      const pacerSelection: LocalPacerSelection | null =
        soloPacers.length > 0 ? { pacers: soloPacers.map(p => ({ ...p })) } : null
      onClose()
      onStartActivity(
        {
          kind: 'segment_sim',
          segment: activeSegment,
          pairedSegment,
          ftp: safeFtp,
          ftpSource: ftp.source,
          ...sceneWire
        },
        undefined,
        pacerSelection
      )
    } catch (err) {
      setNotice(
        err instanceof Error && err.message.includes('ACCOUNT_SCOPE_CHANGED')
          ? '账号已变化，请重新选择赛段。'
          : '未能启动赛段，请检查骑行台连接后重试。'
      )
    } finally {
      setStarting(false)
    }
  }
  startSegmentRef.current = doStartSoloSegment

  // Squad pre-ride Create Room -> enters Staging Room BEFORE 3D mount
  const createRoomSegment = target.kind === 'workout' ? companionSegment : activeSegment
  const createRoomLabel = createRoomSegment?.name ?? DEFAULT_WORKOUT_SCENE_NAME
  const createRoomInitialRideKind: SquadRideKind =
    target.kind === 'workout' || !createRoomSegment ? 'workout' : 'segment_sim'

  const handleCreateStagingRoom = async () => {
    if (squadBusy || cooldownSec > 0 || activityActive) return
    const initialTrainerReady =
      createRoomInitialRideKind === 'segment_sim' ? simReady : trainerConnected
    if (!initialTrainerReady) {
      if (createRoomInitialRideKind === 'segment_sim') {
        onOpenDevicePopover({
          kind: 'segment',
          title: activeSegment?.name ?? createRoomLabel,
          sceneLabel: activeGroup ? SCENE_METADATA[activeGroup.sceneId].fullName : createRoomLabel,
          onContinue: () => void createStagingRoomRef.current()
        })
      } else {
        onOpenDevicePopover({
          kind: 'workout',
          title: workout?.name ?? createRoomLabel,
          sceneLabel: createRoomLabel,
          onContinue: () => void createStagingRoomRef.current()
        })
      }
      return
    }
    if (!online) {
      setSquadErrorCode('NETWORK_ERROR')
      setSquadError('当前处于离线状态，联网后才能创建团骑房间。')
      return
    }
    if (!signedIn) {
      setSquadErrorCode('AUTH_REQUIRED')
      setSquadError(formatSquadErrorMessage('AUTH_REQUIRED'))
      return
    }
    setSquadBusy(true)
    setSquadError(null)
    setSquadErrorCode(null)
    try {
      setSquadRideKind(createRoomInitialRideKind)
      await squadCreate({
        ...resolveRouteIdentity(createRoomSegment),
        trainerReady: initialTrainerReady,
        rideKind: createRoomInitialRideKind,
        ...(choice ? { sceneAtmosphereId: choice } : {})
      })
    } catch (err) {
      const parsed = parseSquadError(err)
      setSquadErrorCode(parsed.code)
      if (parsed.code === 'RATE_LIMITED') {
        const secs = parsed.retryAfterSec ?? 30
        setCooldownSec(secs)
        setSquadError(formatSquadErrorMessage('RATE_LIMITED', secs))
      } else {
        setSquadError(parsed.message)
      }
    } finally {
      setSquadBusy(false)
    }
  }
  createStagingRoomRef.current = handleCreateStagingRoom

  // Squad Inspect & Join by 6-digit code
  const normalizedCode = normalizeSquadRoomCode(roomCodeInput)
  const codeReady = isValidSquadRoomCode(normalizedCode)

  const handleRoomCodeChange = (raw: string) => {
    const next = normalizeSquadRoomCode(raw)
    setRoomCodeInput(next)
    if (squadErrorCode !== 'RATE_LIMITED') {
      setSquadError(null)
      setSquadErrorCode(null)
    }
  }

  const handleInspectAndJoin = async () => {
    if (!online) {
      setSquadErrorCode('NETWORK_ERROR')
      setSquadError('当前处于离线状态，联网后才能使用口令进房。')
      return
    }
    if (!signedIn) {
      setSquadErrorCode('AUTH_REQUIRED')
      setSquadError(formatSquadErrorMessage('AUTH_REQUIRED'))
      return
    }
    if (!codeReady || squadBusy || cooldownSec > 0) return

    setSquadBusy(true)
    setSquadError(null)
    setSquadErrorCode(null)
    try {
      const inspected = await squadInspect(normalizedCode)
      if (inspected.memberCount >= inspected.maxMembers && !inspected.alreadyJoined) {
        setSquadErrorCode('ROOM_FULL')
        setSquadError(formatSquadErrorMessage('ROOM_FULL'))
        return
      }
      const matched = resolveSquadRouteMatch(inspected.routeId, inspected.contentHash, segments)
      if (!matched) {
        setSquadErrorCode('ROUTE_MISMATCH')
        setSquadError(formatSquadErrorMessage('ROUTE_MISMATCH'))
        return
      }
      const joinTarget = buildSquadJoinTarget(inspected)

      // Late Join: room already riding -> skip staging & countdown
      if (inspected.roomPhase === 'riding') {
        const defaultKind: SquadRideKind =
          matched.kind === 'alpine-lakeside'
            ? 'workout'
            : target.kind === 'workout'
              ? 'workout'
              : 'segment_sim'
        setSquadRideKind(defaultKind)
        setLateJoinTarget(joinTarget)
        return
      }

      // Pre-ride staging room -> join directly into 6-slot staging grid (no 3D mount yet)
      const initialKind: SquadRideKind =
        matched.kind === 'alpine-lakeside'
          ? 'workout'
          : target.kind === 'workout'
            ? 'workout'
            : 'segment_sim'
      const initialTrainerReady = initialKind === 'segment_sim' ? simReady : trainerConnected
      setSquadRideKind(initialKind)
      await squadJoin({
        roomCode: inspected.roomCode,
        contentHash: inspected.contentHash,
        trainerReady: initialTrainerReady,
        rideKind: initialKind
      })
    } catch (err) {
      const parsed = parseSquadError(err)
      setSquadErrorCode(parsed.code)
      if (parsed.code === 'RATE_LIMITED') {
        const secs = parsed.retryAfterSec ?? 30
        setCooldownSec(secs)
        setSquadError(formatSquadErrorMessage('RATE_LIMITED', secs))
      } else {
        setSquadError(parsed.message)
      }
    } finally {
      setSquadBusy(false)
    }
  }

  // Late Join execution (roomPhase === 'riding'): skip staging & countdown straight into 3D
  const lateJoinEffectiveKind: SquadRideKind = lateJoinSegment ? squadRideKind : 'workout'
  const lateJoinTrainerReady = lateJoinEffectiveKind === 'segment_sim' ? simReady : trainerConnected

  const doStartLateJoin = async () => {
    if (!lateJoinTarget || activityActive || starting || !runtime.ready || runtime.busy) return
    const chosenWorkout = squadWorkout ?? workout ?? quickWorkouts[0] ?? null
    if (lateJoinEffectiveKind === 'workout' && (!chosenWorkout || invalidFtp)) {
      setNotice('请先选择有效的训练课和 FTP。')
      return
    }
    if (!lateJoinTrainerReady) {
      onOpenDevicePopover({
        kind: lateJoinEffectiveKind === 'segment_sim' ? 'segment' : 'workout',
        title: lateJoinEffectiveKind === 'segment_sim' ? (lateJoinSegment?.name ?? '小队赛段') : (chosenWorkout?.name ?? '训练课'),
        sceneLabel: lateJoinSegment?.name ?? DEFAULT_WORKOUT_SCENE_NAME,
        onContinue: () => void startLateJoinRef.current()
      })
      return
    }

    setStarting(true)
    setNotice(null)
    setSquadError(null)
    let joined = false
    const safeFtp = clampRuntimeFtp(ftp.watts)
    const safeIntensity = clampRuntimeIntensity(intensity)
    const safeDifficulty = clampRuntimeDifficulty(difficulty)
    try {
      await squadJoin({
        roomCode: lateJoinTarget.roomCode,
        contentHash: lateJoinTarget.contentHash,
        trainerReady: lateJoinTrainerReady,
        rideKind: lateJoinEffectiveKind
      })
      joined = true

      if (lateJoinEffectiveKind === 'segment_sim' && lateJoinSegment) {
        const pairedSegment = lateJoinSegment.worldBinding
          ? findPairedSegment(lateJoinSegment, segments) ??
            findPairedSegment(lateJoinSegment, await Promise.resolve().then(() => segmentCatalogClient.query({})).catch(() => []))
          : null
        await startWithIntro(
          () =>
            runtime.startSegment({
              accountScopeEpoch: account.identity.epoch,
              segmentId: lateJoinSegment.id,
              contentHash: lateJoinSegment.contentHash,
              baselineFtpWatts: safeFtp,
              trainerDifficultyPercent: safeDifficulty,
              warmupEnabled: false,
              mode: 'sim'
            }),
          () =>
            onLaunchIntro({
              segment: lateJoinSegment,
              title: lateJoinSegment.name,
              subtitle: `小队伴骑 · ${(lateJoinSegment.metrics.distanceMeters / 1000).toFixed(1)} km`
            })
        )
        onClose()
        onStartActivity(
          {
            kind: 'segment_sim',
            segment: lateJoinSegment,
            pairedSegment,
            ftp: safeFtp,
            ftpSource: ftp.source,
            ...sceneWire
          },
          undefined,
          null
        )
      } else if (chosenWorkout) {
        const session: ActivitySession = {
          workout: chosenWorkout,
          ftp: safeFtp,
          ftpSource: ftp.source,
          intensity: safeIntensity,
          controlMode: mode,
          sceneSegment: lateJoinSegment,
          pairedSceneSegment: lateJoinSegment ? findPairedSegment(lateJoinSegment, segments) : null,
          ...sceneWire
        }
        const in3D = (account.preferences.defaultViewMode ?? '3d') === '3d'
        await startWithIntro(
          () =>
            runtime.startWorkout(chosenWorkout, {
              accountScopeEpoch: account.identity.epoch,
              ftp: safeFtp,
              intensity: safeIntensity,
              mode
            }),
          in3D
            ? () =>
                onLaunchIntro({
                  segment: lateJoinSegment,
                  title: chosenWorkout.name,
                  subtitle: `小队伴骑 · ${formatDuration(chosenWorkout.metrics.durationSeconds)}`
                })
            : undefined
        )
        onClose()
        onStartActivity(session, target.kind === 'workout' ? target.plannedWorkoutId : undefined, null)
      }
    } catch (err) {
      if (joined) void squadLeave().catch(() => undefined)
      setSquadError(parseSquadError(err).message)
    } finally {
      setStarting(false)
    }
  }
  startLateJoinRef.current = doStartLateJoin

  // Solo pacer list handlers
  const handleAddSoloPacer = () => {
    setSoloPacers(prev => {
      if (prev.length >= MAX_SOLO_PACERS) return prev
      const nextId = `solo-pacer-${++pacerSeqRef.current}`
      return [...prev, { id: nextId, targetWkg: nextDefaultPacerWkg(prev) }]
    })
  }

  const handleUpdateSoloPacerWkg = (id: string, nextWkg: number) => {
    setSoloPacers(prev => prev.map(p => (p.id === id ? { ...p, targetWkg: nextWkg } : p)))
  }

  const handleRemoveSoloPacer = (id: string) => {
    setSoloPacers(prev => prev.filter(p => p.id !== id))
  }

  const displayedSquadError =
    squadErrorCode === 'RATE_LIMITED' && cooldownSec > 0
      ? formatSquadErrorMessage('RATE_LIMITED', cooldownSec)
      : squadError

  // Header summary title for unified prep modal
  const modalHeaderTitle =
    target.kind === 'workout' && plazaWorkout
      ? plazaWorkout.displayName
      : target.kind === 'segment' && activeGroup && activeSegment
        ? `${SCENE_METADATA[activeGroup.sceneId].fullName}（${activeSegment.name} · ${(activeSegment.metrics.distanceMeters / 1000).toFixed(1)} km · +${Math.round(activeSegment.metrics.totalAscentMeters)} m · 均坡 ${activeSegment.metrics.avgGradePercent.toFixed(1)}%）`
        : '发车准备 · 联机集训'

  const workoutCompletedCount = workout ? completedCounts?.get(workout.id) ?? 0 : 0
  const workoutIsFav = workout ? Boolean(favoriteIds?.has(workout.id)) : false
  const freeRideRecommended = plazaWorkout?.recommendedTrainerMode === 'resistance'
  const freeRideMismatch = Boolean(freeRideRecommended && mode === 'ERG')
  const intensityScale = intensity / 100
  const scaledCourseLoad = workout ? computeScaledCourseLoad(workout.metrics.trainingLoad, intensity) : 0

  const companionName = companionSegment?.name ?? DEFAULT_WORKOUT_SCENE_NAME
  const companionArt = getSceneArt(companionSegment?.worldBinding?.worldId ?? companionSegment?.id ?? 'default-loop')

  const handleSelectAtmosphere = (presetId: string) => {
    setSceneChoiceOverride({ key: canonicalAtmosphereWorldKey, id: presetId as SceneChoiceId })
    setWorldAtmosphere(sceneWorldInput, presetId)
    if (inStagingRoom && isSquadHost) {
      void squadSetAtmosphere(presetId).catch(() => undefined)
    }
  }

  const renderSceneChoiceRow = (modeContext: 'default' | 'staging' | 'companion' = 'default') => {
    if (!atmosphereSpec || atmosphereSpec.presets.length < 2) return null
    const testIdPrefix = atmosphereSpec.kind === 'season' ? 'launch-season' : 'launch-weather'
    if (modeContext === 'staging' && !isSquadHost) {
      return (
        <div className="wb-param-row cs-staging-atmosphere-readonly" data-testid={`${testIdPrefix}-row`}>
          <div>
            <div className="wb-param-title">{atmosphereSpec.dimensionTitle}</div>
            <div className="wb-param-hint">8 秒倒数齐发后，全队以同一场景氛围进入 3D 画面</div>
          </div>
          <SceneAtmospherePicker
            spec={atmosphereSpec}
            selectedId={choice}
            variant="readonlyBadge"
            readOnlySuffix="房主设定"
            testIdPrefix="staging-atmosphere"
          />
        </div>
      )
    }
    return (
      <div
        className={modeContext === 'companion' ? 'cs-companion-atmosphere' : 'wb-param-row cs-launch-atmosphere-row'}
        data-testid={`${testIdPrefix}-row`}
      >
        <SceneAtmospherePicker
          spec={atmosphereSpec}
          selectedId={choice}
          onSelect={preset => handleSelectAtmosphere(preset.id)}
          variant="compact"
          qualityPreset={effectiveGraphicsQuality}
          isConstrainedRuntime={isConstrainedGraphicsRuntime}
          showMemoryHint={modeContext !== 'staging'}
          testIdPrefix={testIdPrefix}
        />
      </div>
    )
  }

  // Reusable collapsible 6-digit room-code join footer block
  const renderJoinFoldBlock = () => (
    <div className="cs-launch-join-fold" data-testid="launch-join-fold">
      <button
        type="button"
        className="cs-launch-join-toggle"
        aria-expanded={joinExpanded}
        onClick={() => setJoinExpanded(prev => !prev)}
        data-testid="launch-join-toggle"
      >
        <span>已有 6 位房间口令？输入口令加入团骑</span>
        <span aria-hidden="true">{joinExpanded ? '▴' : '▾'}</span>
      </button>

      {joinExpanded && (
        <div className="cs-launch-join-panel" data-testid="launch-squad-join-card">
          {!online ? (
            <div className="wb-squad-modal__notice wb-squad-modal__notice--warn" role="status" data-testid="launch-squad-offline">
              当前处于离线状态，联网后可创建房间或凭 6 位口令加入。
            </div>
          ) : !signedIn ? (
            <div className="wb-squad-modal__notice wb-squad-modal__notice--warn" role="status" data-testid="launch-squad-auth-required">
              <span>团骑房间需要先登录 CycleStop 账号。</span>
              {onRequestLogin && (
                <button type="button" className="wb-btn-sm" onClick={onRequestLogin} data-testid="launch-squad-login-btn">
                  去登录
                </button>
              )}
            </div>
          ) : null}

          <div className="cs-launch-join-row">
            <input
              ref={roomCodeInputRef}
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              autoFocus={Boolean(target.autoFocusRoomCode || target.kind === 'squad_join')}
              placeholder="输入 6 位口令（如 849 201）"
              className="wb-squad-code-input cs-launch-code-input"
              value={formatSquadRoomCode(normalizedCode)}
              disabled={!canUseSquad || squadBusy}
              aria-label="6 位房间口令"
              aria-invalid={Boolean(displayedSquadError)}
              data-testid="launch-squad-code-input"
              onChange={e => handleRoomCodeChange(e.target.value)}
              onPaste={e => {
                const pasted = e.clipboardData?.getData('text')
                if (typeof pasted === 'string') {
                  e.preventDefault()
                  handleRoomCodeChange(pasted)
                }
              }}
              onKeyDown={e => {
                if (e.key === 'Enter' && codeReady) {
                  e.preventDefault()
                  void handleInspectAndJoin()
                }
              }}
            />
            <button
              type="button"
              className="cs-launch-join-btn"
              disabled={!canUseSquad || !codeReady || squadBusy || cooldownSec > 0 || activityActive}
              onClick={() => void handleInspectAndJoin()}
              data-testid="launch-squad-join-btn"
            >
              {squadBusy
                ? '核验中…'
                : cooldownSec > 0
                  ? `${cooldownSec}s`
                  : '加入房间'}
            </button>
          </div>
          <div className="cs-launch-join-hint">
            进入 6 席位集结室等待齐发（{SQUAD_START_COUNTDOWN_SECONDS} 秒起跑倒数）；若房间已发车则直接加入同路伴骑。
          </div>
        </div>
      )}

      {displayedSquadError && (
        <div className="wb-squad-modal__error" role="alert" data-testid="launch-squad-error">
          {displayedSquadError}
        </div>
      )}
    </div>
  )

  return (
    <div
      className="wb-modal-overlay wb-launch-overlay"
      onClick={requestClose}
      role="dialog"
      aria-modal="true"
      aria-label={inStagingRoom ? '联机集训集结室' : '发车准备弹窗'}
      data-testid="launch-modal"
      data-launch-kind={target.kind}
      data-launch-mode={inStagingRoom ? 'staging' : lateJoinTarget ? 'late-join' : 'prep'}
    >
      <div className="wb-launch-modal" onClick={e => e.stopPropagation()}>
        {inStagingRoom ? (
          <SquadStagingView
            view={squadView}
            roomSegment={stagingRoomSegment}
            roomRouteLabel={stagingRoomRouteLabel}
            weightKg={effectiveWeightKg}
            trainerConnected={trainerConnected}
            trainerName={trainerName}
            hrConnected={hrConnected}
            simSupported={simSupported}
            rideKind={squadRideKind}
            onRideKindChange={setSquadRideKind}
            difficulty={difficulty}
            onDifficultyChange={applyDifficulty}
            workouts={quickWorkouts.length > 0 ? quickWorkouts : workout ? [workout] : []}
            selectedWorkout={squadWorkout ?? workout ?? quickWorkouts[0] ?? null}
            onSelectWorkout={setSquadWorkout}
            ftpWatts={ftp.watts}
            invalidFtp={invalidFtp}
            intensity={intensity}
            onIntensityChange={setIntensity}
            workoutMode={mode}
            onWorkoutModeChange={setMode}
            weatherSlot={renderSceneChoiceRow('staging')}
            onRequestLeave={triggerGuardedLeave}
            onOpenDevicePopover={() => onOpenDevicePopover(null)}
          />
        ) : (
          <>
            <div className="wb-launch-modal__head">
              <div className="wb-launch-modal__head-row">
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                  {target.kind === 'workout' && plazaWorkout && (
                    <div className="cp-launch-head-pills">
                      <span className={plazaWorkout.goldenTier ? 'cp-launch-pill cp-launch-pill--tier' : 'cp-launch-pill'}>
                        {plazaWorkout.goldenTier ?? `Lv${plazaWorkout.difficultyLevel}`}
                      </span>
                      <span className="cp-launch-pill">{getThemeName(plazaWorkout.primarySectionId)}</span>
                      {workoutCompletedCount > 0 && (
                        <span className="cp-launch-pill cp-launch-pill--done">✓ {workoutCompletedCount}</span>
                      )}
                    </div>
                  )}
                  <strong className="wb-launch-modal__title" data-testid="launch-modal-title">
                    {modalHeaderTitle}
                  </strong>
                </div>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                  {target.kind === 'workout' && workout && onToggleFavorite && (
                    <button
                      type="button"
                      className={workoutIsFav ? 'cp-launch-fav-btn cp-launch-fav-btn--on' : 'cp-launch-fav-btn'}
                      onClick={() => onToggleFavorite(workout.id)}
                      aria-label={workoutIsFav ? '取消收藏' : '收藏课程'}
                      aria-pressed={workoutIsFav}
                      data-testid="launch-fav-btn"
                    >
                      ★
                    </button>
                  )}
                  <button
                    type="button"
                    className="wb-icon-btn"
                    onClick={requestClose}
                    aria-label="关闭发车弹窗"
                    data-testid="launch-modal-close"
                  >
                    <IconX size={15} />
                  </button>
                </div>
              </div>
            </div>

            {lateJoinTarget ? (
              /* Late-Join Panel (roomPhase === 'riding': skip staging & countdown straight to 3D) */
              <div className="wb-launch-modal__body" data-testid="launch-squad-late-join">
                <div className="wb-squad-aligned">
                  <div className="wb-squad-aligned__text">
                    小队已在骑行中 · 口令 {formatSquadRoomCode(lateJoinTarget.roomCode)}
                  </div>
                  <div className="wb-squad-aligned__sub">
                    房主 {lateJoinTarget.hostDisplayName || '好友'} · 当前 {lateJoinTarget.memberCount}/{lateJoinTarget.maxMembers} 人 · 路线「{lateJoinSegment?.name ?? DEFAULT_WORKOUT_SCENE_NAME}」· 可直接加入同路伴骑（跳过集结与倒数直进 3D）
                  </div>
                  <div className="wb-squad-aligned__actions">
                    <button
                      type="button"
                      className="wb-btn-sm"
                      onClick={() => setLateJoinTarget(null)}
                      data-testid="launch-late-join-back"
                    >
                      ← 返回重输口令
                    </button>
                  </div>
                </div>

                {lateJoinSegment && (
                  <div className="wb-squad-mode-switch" role="tablist" aria-label="迟到加入骑行方式">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={lateJoinEffectiveKind === 'segment_sim'}
                      className={lateJoinEffectiveKind === 'segment_sim' ? 'wb-seg-opt wb-seg-opt--on' : 'wb-seg-opt'}
                      onClick={() => setSquadRideKind('segment_sim')}
                      data-testid="late-join-mode-sim"
                    >
                      SIM 赛段挑战
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={lateJoinEffectiveKind === 'workout'}
                      className={lateJoinEffectiveKind === 'workout' ? 'wb-seg-opt wb-seg-opt--on' : 'wb-seg-opt'}
                      onClick={() => setSquadRideKind('workout')}
                      data-testid="late-join-mode-workout"
                    >
                      踩我的训练课（同路伴骑）
                    </button>
                  </div>
                )}

                {lateJoinEffectiveKind === 'workout' && (
                  <div className="wb-staging__workout-row">
                    <select
                      className="wb-select"
                      value={(squadWorkout ?? workout ?? quickWorkouts[0])?.id ?? ''}
                      onChange={e => {
                        const found = quickWorkouts.find(w => w.id === e.target.value)
                        if (found) setSquadWorkout(found)
                      }}
                      aria-label="选择伴骑训练课"
                    >
                      {(quickWorkouts.length > 0 ? quickWorkouts : workout ? [workout] : []).map(wk => (
                        <option key={wk.id} value={wk.id}>
                          {wk.name}（{formatDuration(wk.metrics.durationSeconds)} · 负荷 {Math.round(wk.metrics.trainingLoad)}）
                        </option>
                      ))}
                    </select>
                    <div className="wb-seg-ctrl">
                      <button type="button" className={mode === 'ERG' ? 'wb-seg-opt wb-seg-opt--on' : 'wb-seg-opt'} onClick={() => setMode('ERG')}>ERG</button>
                      <button type="button" className={mode === 'FREE_RIDE' ? 'wb-seg-opt wb-seg-opt--on' : 'wb-seg-opt'} onClick={() => setMode('FREE_RIDE')}>FreeRide</button>
                    </div>
                  </div>
                )}

                {renderSceneChoiceRow()}

                <button
                  type="button"
                  className={lateJoinTrainerReady ? 'wb-hw-strip' : 'wb-hw-strip wb-hw-strip--warn'}
                  onClick={() => onOpenDevicePopover(null)}
                  data-testid="late-join-hw-strip"
                >
                  <span>
                    {!trainerConnected
                      ? '智能骑行台未连接（点击此处一键连接）'
                      : lateJoinEffectiveKind === 'segment_sim' && !simSupported
                        ? '当前骑行台不支持 SIM 实时变坡'
                        : `骑行台已就绪 · ${trainerName}${hrConnected ? ' · 心率已连' : ''}`}
                  </span>
                  <span>设备 ›</span>
                </button>

                {displayedSquadError && (
                  <div className="wb-squad-modal__error" role="alert">
                    {displayedSquadError}
                  </div>
                )}
                {notice && (
                  <div role="alert" style={{ fontSize: 12, color: 'var(--cs-red)', fontWeight: 700 }}>
                    {notice}
                  </div>
                )}

                <div className="wb-launch-modal__foot">
                  <button
                    type="button"
                    className="wb-drawer__launch-btn"
                    disabled={!runtime.ready || runtime.busy || starting || activityActive}
                    onClick={() => void doStartLateJoin()}
                    data-testid="launch-late-join-start"
                  >
                    <IconPlay size={15} />
                    <span>{starting ? '正在加入赛道…' : '加入赛道并开始'}</span>
                  </button>
                </div>
              </div>
            ) : target.kind === 'workout' && workout && plazaWorkout ? (
              /* Unified Course Prep View (NO pacer UI!) */
              <>
                <div className="wb-launch-modal__body" data-testid="launch-solo-workout-panel">
                  <ScrubbablePowerCurve
                    steps={plazaWorkout.steps}
                    ftpWatts={ftp.watts}
                    intensityPercent={intensity}
                    onActiveStepChange={setScrubStepIndex}
                  />
                  <div className="wb-drawer__stats" style={{ color: 'var(--cs-ink-2)' }} data-testid="launch-course-stats">
                    <span>时长 {formatDuration(workout.metrics.durationSeconds)}</span>
                    <span data-testid="launch-course-load">预计 负荷 {scaledCourseLoad}</span>
                    <span>IF {(workout.metrics.intensityFactor * intensityScale).toFixed(2)}</span>
                  </div>

                  {catalogNotice && (
                    <div role="status" style={{ padding: '8px 10px', borderRadius: 'var(--cs-rad-sm)', background: 'var(--cs-warn-soft)', color: 'var(--cs-warn)', fontSize: 12, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <span>
                        {catalogNotice === 'removed'
                          ? '该课程已下线，请选择其他课程。'
                          : catalogNotice === 'confirm'
                            ? '已加载课程新版本，请确认设置后开始。'
                            : catalogNotice === 'failed'
                              ? '暂时无法加载课程，请重试。'
                              : '该课程已有新版本。'}
                      </span>
                      {(catalogNotice === 'stale' || catalogNotice === 'failed') && (
                        <button type="button" className="wb-btn-sm" onClick={() => void refreshWorkout()}>
                          刷新
                        </button>
                      )}
                    </div>
                  )}

                  {/* Control Mode: ERG | FreeRide */}
                  <div
                    className="wb-param-row"
                    style={freeRideMismatch ? { borderBottom: 0, paddingBottom: 4 } : undefined}
                  >
                    <div>
                      <div className="wb-param-title">控台模式</div>
                      <div className="wb-param-hint">{mode === 'ERG' ? '自动锁定目标瓦数' : '自由变速控阻'}</div>
                    </div>
                    <div className="wb-seg-ctrl" role="group" aria-label="控台模式">
                      <button
                        type="button"
                        className={mode === 'ERG' ? 'wb-seg-opt wb-seg-opt--on' : 'wb-seg-opt'}
                        onClick={() => setMode('ERG')}
                        data-testid="launch-mode-erg"
                      >
                        ERG
                      </button>
                      <button
                        type="button"
                        className={mode === 'FREE_RIDE' ? 'wb-seg-opt wb-seg-opt--on' : 'wb-seg-opt'}
                        onClick={() => setMode('FREE_RIDE')}
                        data-testid="launch-mode-freeride"
                      >
                        FreeRide
                        {freeRideRecommended && (
                          <span className="cp-rec-dot" data-testid="launch-rec-resistance-dot" aria-label="推荐 FreeRide" />
                        )}
                      </button>
                    </div>
                  </div>
                  {freeRideMismatch && (
                    <div className="cp-mode-flag" data-testid="launch-resistance-tip">
                      <span>高强短间歇 · 推荐 FreeRide</span>
                      <button
                        type="button"
                        onClick={() => setMode('FREE_RIDE')}
                        data-testid="launch-quick-resistance-btn"
                      >
                        切换
                      </button>
                    </div>
                  )}

                  {/* Intensity Adjustment: 50–150% (Keyboard + Stepper, real-time load exponent 2.0) */}
                  <div className="wb-param-row">
                    <div>
                      <div className="wb-param-title">强度调节</div>
                      <div className="wb-param-hint">50%–150% · 负荷按指数 2.0 实时重算</div>
                    </div>
                    <div className="wb-stepper">
                      <button
                        type="button"
                        className="wb-step-btn"
                        disabled={intensity <= LAUNCH_INTENSITY_MIN}
                        onClick={() => stepIntensity(-5)}
                        aria-label="降低训练强度"
                        data-testid="launch-intensity-dec"
                      >
                        −
                      </button>
                      <label className="wb-stepper__field">
                        <input
                          type="number"
                          inputMode="numeric"
                          min={LAUNCH_INTENSITY_MIN}
                          max={LAUNCH_INTENSITY_MAX}
                          step={1}
                          className="wb-stepper__input"
                          value={intensityInputValue}
                          aria-label="强度调节 (%)"
                          data-testid="launch-intensity-input"
                          onChange={e => handleIntensityInputChange(e.target.value)}
                          onBlur={e => commitIntensityInput(e.target.value)}
                          onKeyDown={e => {
                            if (e.key === 'Enter') {
                              commitIntensityInput(e.currentTarget.value)
                              e.currentTarget.blur()
                            }
                          }}
                        />
                        <span className="wb-stepper__unit">%</span>
                      </label>
                      <button
                        type="button"
                        className="wb-step-btn"
                        disabled={intensity >= LAUNCH_INTENSITY_MAX}
                        onClick={() => stepIntensity(5)}
                        aria-label="提高训练强度"
                        data-testid="launch-intensity-inc"
                      >
                        +
                      </button>
                    </div>
                  </div>

                  {/* Baseline FTP: 80–500 W (Keyboard + Stepper, immune to background sync clobber) */}
                  <div className="wb-param-row">
                    <div>
                      <div className="wb-param-title">基准 FTP</div>
                      <div className="wb-param-hint">
                        {ftpSourceLabel[ftp.source]} · {ftp.watts} W
                      </div>
                    </div>
                    <div className={invalidFtp ? 'wb-stepper wb-stepper--invalid' : 'wb-stepper'}>
                      <button
                        type="button"
                        className="wb-step-btn"
                        disabled={!invalidFtp && ftp.watts <= LAUNCH_FTP_MIN}
                        onClick={() => stepFtp(-5)}
                        aria-label="降低 FTP"
                        data-testid="launch-ftp-dec"
                      >
                        −
                      </button>
                      <label className="wb-stepper__field">
                        <input
                          type="number"
                          inputMode="numeric"
                          min={LAUNCH_FTP_MIN}
                          max={LAUNCH_FTP_MAX}
                          step={1}
                          className="wb-stepper__input"
                          value={ftpInputValue}
                          aria-label="基准 FTP (W)"
                          aria-invalid={invalidFtp}
                          data-testid="launch-ftp-input"
                          onChange={e => handleFtpInputChange(e.target.value)}
                          onBlur={e => commitFtpInput(e.target.value)}
                          onKeyDown={e => {
                            if (e.key === 'Enter') {
                              commitFtpInput(e.currentTarget.value)
                              e.currentTarget.blur()
                            }
                          }}
                        />
                        <span className="wb-stepper__unit">W</span>
                      </label>
                      <button
                        type="button"
                        className="wb-step-btn"
                        disabled={!invalidFtp && ftp.watts >= LAUNCH_FTP_MAX}
                        onClick={() => stepFtp(5)}
                        aria-label="提高 FTP"
                        data-testid="launch-ftp-inc"
                      >
                        +
                      </button>
                    </div>
                  </div>
                  {invalidFtp && <small style={{ color: 'var(--cs-red)' }}>请输入 80–500 W 的整数。</small>}
                  {account.profile.ftpOutOfRange && <small style={{ color: 'var(--cs-warn)' }}>{ftpRangeWarning(ftp.source)}</small>}

                  {plazaWorkout.steps.length > 0 && (
                    <div className="cp-steps-list" data-testid="launch-steps-list">
                      {plazaWorkout.steps.slice(0, 14).map((st, idx) => {
                        const avgRatio = st.powerRatio
                          ? (st.powerRatio[0] + (st.powerRatio[1] ?? st.powerRatio[0])) / 2
                          : 0.5
                        const wattsText = st.powerRatio
                          ? `${Math.round(avgRatio * ftp.watts * intensityScale)} W`
                          : '自由'
                        return (
                          <div
                            key={`${idx}-${st.name}`}
                            className={scrubStepIndex === idx ? 'cp-step-row is-active' : 'cp-step-row'}
                            data-testid={`launch-step-row-${idx}`}
                          >
                            <span
                              className="cp-step-row__dot"
                              style={{ background: st.powerRatio ? zoneColorForRatio(avgRatio) : '#8C98A4' }}
                            />
                            <span className="cp-step-row__name">{st.name}</span>
                            <span className="cp-step-row__dur">{formatStepDuration(st.durationSeconds)}</span>
                            <span>{wattsText}</span>
                          </div>
                        )
                      })}
                    </div>
                  )}

                  {/* In-flow Zero-Occlusion Companion Scenery Horizontal Shelf */}
                  <div className="cs-companion-box" data-testid="launch-companion-box">
                    <div className="cs-companion-box__head">
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                        <img src={companionArt} alt={companionName} className="cs-companion-thumb" />
                        <div style={{ minWidth: 0 }}>
                          <div className="wb-param-title cs-companion-box__title-line">
                            <span>伴骑 3D 风景 · {companionName}</span>
                            {atmosphereSpec && atmosphereSpec.presets.length >= 2 && resolvedPreset && (
                              <span className={`cs-atmo-inline-tag is-tone-${resolvedPreset.accentTone}`} data-testid="companion-atmosphere-pill">
                                <AtmosphereIcon iconId={resolvedPreset.iconId} size={11} />
                                <span>{resolvedPreset.label}</span>
                              </span>
                            )}
                          </div>
                          <div className="wb-param-hint">仅用于视觉沉浸，不改变 ERG / FreeRide 控阻</div>
                        </div>
                      </div>
                      <button
                        type="button"
                        className="wb-btn-sm"
                        aria-expanded={sceneTrayOpen}
                        onClick={() => setSceneTrayOpen(prev => !prev)}
                        data-testid="launch-change-companion-scene"
                      >
                        <span>{sceneTrayOpen ? '收起 ▴' : '更换风景 ▾'}</span>
                      </button>
                    </div>

                    {sceneTrayOpen && (
                      <div className="cs-companion-shelf" data-testid="launch-companion-shelf">
                        <button
                          type="button"
                          className={!companionSegment ? 'cs-companion-card is-selected' : 'cs-companion-card'}
                          onClick={() => selectCompanionScene(null)}
                          data-testid="companion-scene-default"
                        >
                          <div className="cs-companion-card__img">
                            <img src={getSceneArt('default-loop')} alt={DEFAULT_WORKOUT_SCENE_NAME} />
                            {!companionSegment && (
                              <span className="cs-companion-card__check">
                                <IconCheck size={11} />
                              </span>
                            )}
                          </div>
                          <strong>{DEFAULT_WORKOUT_SCENE_NAME}</strong>
                          <span>默认湖山环线</span>
                        </button>

                        {sceneGroups.map(sc => {
                          const isOn = companionSegment?.id === sc.defaultSegment.id
                          const scSpec = getWorldAtmosphereSpec(sc.defaultSegment.worldBinding?.worldId ?? sc.sceneId)
                          return (
                            <button
                              key={sc.sceneId}
                              type="button"
                              className={isOn ? 'cs-companion-card is-selected' : 'cs-companion-card'}
                              onClick={() => selectCompanionScene(sc.defaultSegment)}
                              data-testid={`companion-scene-${sc.sceneId}`}
                            >
                              <div className="cs-companion-card__img">
                                <img src={getSceneArt(sc.sceneId)} alt={sc.fullName} />
                                {scSpec && scSpec.presets.length >= 2 && (
                                  <span className="cs-companion-card__atmo-dot" title={`${scSpec.presets.length} 种氛围可选`}>
                                    {scSpec.presets.length} 种
                                  </span>
                                )}
                                {isOn && (
                                  <span className="cs-companion-card__check">
                                    <IconCheck size={11} />
                                  </span>
                                )}
                              </div>
                              <strong>{sc.fullName}</strong>
                              <span>{sc.biome}</span>
                            </button>
                          )
                        })}
                      </div>
                    )}

                    {renderSceneChoiceRow('companion')}
                  </div>

                  {onOpenRiderGarage && (() => {
                    const appearance = resolveRiderAppearancePreference(account.preferences.riderAppearance)
                    const [c1, c2] = RIDER_KIT_SWATCHES[appearance.kitId]
                    return (
                      <div className="wb-launch-rider-strip" data-testid="launch-rider-appearance-strip">
                        <div className="wb-launch-rider-strip__info">
                          <span className="wb-garage-swatch wb-garage-swatch--sm" aria-hidden="true">
                            <i style={{ background: c1 }} />
                            <i style={{ background: c2 }} />
                          </span>
                          <div>
                            <div className="wb-launch-rider-strip__label">
                              <IconBike size={12} />
                              <span>车手形象</span>
                            </div>
                            <div className="wb-launch-rider-strip__value">
                              {formatRiderAppearanceSummary(appearance)} · {RIDER_KIT_SHORT_LABELS[appearance.kitId]}
                            </div>
                          </div>
                        </div>
                        <button
                          type="button"
                          className="wb-btn-sm"
                          disabled={activityActive}
                          onClick={onOpenRiderGarage}
                          data-testid="launch-rider-garage-btn"
                        >
                          换装 / 选车
                        </button>
                      </div>
                    )
                  })()}

                  <button
                    type="button"
                    className={trainerConnected ? 'wb-hw-strip' : 'wb-hw-strip wb-hw-strip--warn'}
                    onClick={() => onOpenDevicePopover(null)}
                    data-testid="launch-hw-strip"
                  >
                    <span>
                      {trainerConnected
                        ? `骑行台已就绪 · ${trainerName}${hrConnected ? ' · 心率已连' : ''}`
                        : '智能骑行台未连接（点击此处或发车可一键连接）'}
                    </span>
                    <span>设备 ›</span>
                  </button>

                  {notice && (
                    <div role="alert" style={{ fontSize: 12, color: 'var(--cs-red)', fontWeight: 700 }}>
                      {notice}
                    </div>
                  )}
                </div>

                <div className="wb-launch-modal__foot cp-launch-foot-stack">
                  {chainWorkouts.length > 1 && (
                    <div className="cp-chain-bar" data-testid="launch-chain-bar">
                      <button
                        type="button"
                        className="cp-chain-btn"
                        disabled={!prevChainWorkout}
                        onClick={() => prevChainWorkout && handleSwitchChainWorkout(prevChainWorkout)}
                        data-testid="launch-chain-prev"
                      >
                        {prevChainPlaza
                          ? `‹ ${prevChainPlaza.goldenTier ? `上一阶 · ${prevChainPlaza.goldenTier}` : prevChainPlaza.displayName}`
                          : '‹ 上一阶'}
                      </button>
                      <span className="cp-chain-pos" data-testid="launch-chain-pos">
                        {chainIndex >= 0 ? `${chainIndex + 1} / ${chainWorkouts.length}` : `1 / ${chainWorkouts.length}`}
                      </span>
                      <button
                        type="button"
                        className="cp-chain-btn"
                        disabled={!nextChainWorkout}
                        onClick={() => nextChainWorkout && handleSwitchChainWorkout(nextChainWorkout)}
                        data-testid="launch-chain-next"
                      >
                        {nextChainPlaza
                          ? `${nextChainPlaza.goldenTier ? `下一阶 · ${nextChainPlaza.goldenTier}` : nextChainPlaza.displayName} ›`
                          : '下一阶 ›'}
                      </button>
                    </div>
                  )}

                  {/* Bottom Side-by-Side Dual Primary CTAs */}
                  <div className="cs-launch-dual-cta" data-testid="launch-dual-cta">
                    <button
                      type="button"
                      className="wb-drawer__launch-btn cs-launch-btn-solo"
                      disabled={!runtime.ready || runtime.busy || starting || invalidFtp || activityActive || catalogNotice === 'removed'}
                      onClick={() => void doStartSoloWorkout()}
                      data-testid="launch-start-workout"
                    >
                      <IconPlay size={14} />
                      <span>
                        {starting
                          ? '正在启动…'
                          : runtime.busy
                            ? '正在准备…'
                            : '单人发车'}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="cs-launch-btn-room"
                      disabled={squadBusy || cooldownSec > 0 || activityActive}
                      onClick={() => void handleCreateStagingRoom()}
                      data-testid="launch-squad-create-btn"
                    >
                      <span>{squadBusy ? '正在建房…' : '创建房间'}</span>
                    </button>
                  </div>

                  {renderJoinFoldBlock()}
                </div>
              </>
            ) : target.kind === 'segment' && activeGroup && activeSegment ? (
              /* Unified SIM Segment Prep View (3 Solo Core Params + SIM Hard Gate + Dual CTAs) */
              <>
                <div className="wb-launch-modal__body" data-testid="launch-solo-segment-panel">
                  <div className="wb-launch-seg-hero">
                    <div style={{ borderRadius: 'var(--cs-rad-sm)', overflow: 'hidden', border: '1px solid var(--cs-border)', flex: 1 }}>
                      <SceneTelemetryVisual segment={activeSegment} compact height={118} />
                    </div>
                    <div className="wb-launch-seg-badge">
                      <SceneBadge sceneId={activeGroup.sceneId} size={52} variant="card" locked={!earnedScenes.has(activeGroup.sceneId)} />
                      <div>
                        <div className="wb-param-title">
                          {SCENE_METADATA[activeGroup.sceneId].biome} · {climbCategoryLabels[activeSegment.metrics.climbCategory]}
                        </div>
                        <div className="wb-param-hint">
                          最大坡度 {activeSegment.metrics.maxGradePercent.toFixed(1)}% · {getSceneBadgeInfo(activeGroup.sceneId).label}
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Explicit SIM hard-gate alert when trainer lacks SIM support */}
                  {trainerConnected && !simSupported && (
                    <div className="cs-launch-sim-warn" role="alert" data-testid="launch-sim-blocked-banner">
                      <strong>当前骑行台不支持 SIM 实时变坡</strong>
                      <span>「{trainerName}」仅支持 ERG 定阻，点击发车将跳转至设备连接切换支持 SIM 变坡的骑行台并保留当前设置。</span>
                    </div>
                  )}

                  {activeGroup.segments.length > 1 && (
                    <div className="wb-launch-route-row">
                      <span className="wb-param-title">发车路线：</span>
                      <div className="wb-launch-route-pills">
                        {activeGroup.segments.map(seg => {
                          const isOn = seg.id === activeSegment.id
                          return (
                            <button
                              key={seg.id}
                              type="button"
                              className={isOn ? 'wb-chip wb-chip--on' : 'wb-chip'}
                              onClick={() => {
                                setSelectedSegmentId(seg.id)
                              }}
                              data-testid={`start-point-${seg.id}`}
                            >
                              {seg.name} {(seg.metrics.distanceMeters / 1000).toFixed(1)} km
                            </button>
                          )
                        })}
                      </div>
                    </div>
                  )}

                  {renderSceneChoiceRow()}

                  {/* Param 1: Grade Difficulty 0–100% (Slider + Keyboard + Stepper) */}
                  <div className="wb-param-row">
                    <div>
                      <div className="wb-param-title">坡度难度</div>
                      <div className="wb-param-hint">0%–100% · 实时缩放赛段爬坡阻力比例</div>
                    </div>
                    <div className="cs-grade-ctrl">
                      <input
                        type="range"
                        min={LAUNCH_GRADE_MIN}
                        max={LAUNCH_GRADE_MAX}
                        step={5}
                        value={difficulty}
                        onChange={e => applyDifficulty(Number(e.target.value))}
                        aria-label="坡度难度滑块"
                        data-testid="launch-grade-slider"
                      />
                      <div className="wb-stepper wb-stepper--compact">
                        <button
                          type="button"
                          className="wb-step-btn"
                          disabled={difficulty <= LAUNCH_GRADE_MIN}
                          onClick={() => applyDifficulty(difficulty - 5)}
                          aria-label="降低坡度难度"
                          data-testid="launch-grade-dec"
                        >
                          −
                        </button>
                        <label className="wb-stepper__field">
                          <input
                            type="number"
                            inputMode="numeric"
                            min={LAUNCH_GRADE_MIN}
                            max={LAUNCH_GRADE_MAX}
                            step={5}
                            className="wb-stepper__input"
                            value={difficultyInputValue}
                            aria-label="坡度难度 (%)"
                            data-testid="launch-grade-input"
                            onChange={e => handleDifficultyInputChange(e.target.value)}
                            onBlur={e => commitDifficultyInput(e.target.value)}
                            onKeyDown={e => {
                              if (e.key === 'Enter') {
                                commitDifficultyInput(e.currentTarget.value)
                                e.currentTarget.blur()
                              }
                            }}
                          />
                          <span className="wb-stepper__unit">%</span>
                        </label>
                        <button
                          type="button"
                          className="wb-step-btn"
                          disabled={difficulty >= LAUNCH_GRADE_MAX}
                          onClick={() => applyDifficulty(difficulty + 5)}
                          aria-label="提高坡度难度"
                          data-testid="launch-grade-inc"
                        >
                          +
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Param 2: Segment Pre-Warmup Switch */}
                  <div className="wb-param-row">
                    <div>
                      <div className="wb-param-title">赛段前热身</div>
                      <div className="wb-param-hint">开启后进入 5 分钟自由热身，随时一键切入正式计时</div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={warmup}
                      aria-label="赛段前热身"
                      className={warmup ? 'cs-switch is-on' : 'cs-switch'}
                      onClick={() => {
                        const next = !warmup
                        setWarmupOverride(next)
                        savePref({ segmentWarmupEnabled: next })
                      }}
                      data-testid="launch-warmup-switch"
                    >
                      <span className="cs-switch__thumb" />
                    </button>
                  </div>

                  {/* Param 3: Collapsible Local Pacer Rabbits (0–5, ±0.1 W/kg) */}
                  <div className="cs-pacer-accordion" data-testid="launch-local-pacer-accordion">
                    <button
                      type="button"
                      className="cs-pacer-accordion__toggle"
                      aria-expanded={localPacersOpen}
                      onClick={() => setLocalPacersOpen(prev => !prev)}
                      data-testid="launch-local-pacer-toggle"
                    >
                      <span>
                        本地配速兔子 <strong>({soloPacers.length}/{MAX_SOLO_PACERS})</strong>
                      </span>
                      <span className="cs-pacer-accordion__hint">
                        单人离线配速 · ±0.1 W/kg {localPacersOpen ? '▴' : '▾'}
                      </span>
                    </button>

                    {localPacersOpen && (
                      <div className="cs-pacer-accordion__body">
                        <PacerCardList
                          pacers={soloPacers}
                          weightKg={effectiveWeightKg}
                          onAdd={handleAddSoloPacer}
                          onUpdateWkg={handleUpdateSoloPacerWkg}
                          onRemove={handleRemoveSoloPacer}
                        />
                      </div>
                    )}
                  </div>

                  {sceneDebugEnabled && (
                    <button
                      type="button"
                      className="wb-btn-sm"
                      disabled={activityActive}
                      onClick={() => {
                        onClose()
                        onSceneDebug(activeSegment)
                      }}
                      data-testid="start-scene-debug"
                    >
                      3D 场景调试预览
                    </button>
                  )}

                  {onOpenRiderGarage && (() => {
                    const appearance = resolveRiderAppearancePreference(account.preferences.riderAppearance)
                    const [c1, c2] = RIDER_KIT_SWATCHES[appearance.kitId]
                    return (
                      <div className="wb-launch-rider-strip" data-testid="launch-rider-appearance-strip">
                        <div className="wb-launch-rider-strip__info">
                          <span className="wb-garage-swatch wb-garage-swatch--sm" aria-hidden="true">
                            <i style={{ background: c1 }} />
                            <i style={{ background: c2 }} />
                          </span>
                          <div>
                            <div className="wb-launch-rider-strip__label">
                              <IconBike size={12} />
                              <span>车手形象</span>
                            </div>
                            <div className="wb-launch-rider-strip__value">
                              {formatRiderAppearanceSummary(appearance)} · {RIDER_KIT_SHORT_LABELS[appearance.kitId]}
                            </div>
                          </div>
                        </div>
                        <button
                          type="button"
                          className="wb-btn-sm"
                          disabled={activityActive}
                          onClick={onOpenRiderGarage}
                          data-testid="launch-rider-garage-btn"
                        >
                          换装 / 选车
                        </button>
                      </div>
                    )
                  })()}

                  <button
                    type="button"
                    className={simReady ? 'wb-hw-strip' : 'wb-hw-strip wb-hw-strip--warn'}
                    onClick={() => onOpenDevicePopover(null)}
                    data-testid="launch-hw-strip"
                  >
                    <span>
                      {!trainerConnected
                        ? '智能骑行台未连接（点击此处或发车可一键连接）'
                        : !simSupported
                          ? '当前骑行台不支持 SIM 实时变坡（点击切换设备）'
                          : `SIM 变坡已就绪 · ${trainerName}${hrConnected ? ' · 心率已连' : ''}`}
                    </span>
                    <span>设备 ›</span>
                  </button>

                  {notice && (
                    <div role="alert" style={{ fontSize: 12, color: 'var(--cs-red)', fontWeight: 700 }}>
                      {notice}
                    </div>
                  )}
                </div>

                <div className="wb-launch-modal__foot cp-launch-foot-stack">
                  <div className="cs-launch-dual-cta" data-testid="launch-dual-cta">
                    <button
                      type="button"
                      className="wb-drawer__launch-btn cs-launch-btn-solo"
                      disabled={!runtime.ready || runtime.busy || starting || activityActive}
                      onClick={() => void doStartSoloSegment()}
                      data-testid="launch-start-segment"
                    >
                      <IconPlay size={14} />
                      <span>
                        {starting
                          ? '正在启动…'
                          : !trainerConnected
                            ? '单人发车'
                            : !simSupported
                              ? '单人发车'
                              : '单人发车'}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="cs-launch-btn-room"
                      disabled={squadBusy || cooldownSec > 0 || activityActive}
                      onClick={() => void handleCreateStagingRoom()}
                      data-testid="launch-squad-create-btn"
                    >
                      <span>{squadBusy ? '正在建房…' : '创建房间'}</span>
                    </button>
                  </div>

                  {renderJoinFoldBlock()}
                </div>
              </>
            ) : (
              /* Direct Squad Join / Room Entry Target */
              <>
                <div className="wb-launch-modal__body" data-testid="launch-squad-panel">
                  <div className="wb-squad-entry-card" data-testid="launch-squad-create-card">
                    <h3>创建 6 席联机集结房间</h3>
                    <div className="wb-squad-entry-card__meta">
                      默认路线：<strong>{createRoomLabel}</strong>
                    </div>
                    <p className="wb-squad-entry-card__desc">
                      发车前先在 6 席位集结室等待队友就位，支持添加同步配速兔子，齐发 {SQUAD_START_COUNTDOWN_SECONDS} 秒起跑倒数。
                    </p>
                    {activeGroup && activeGroup.segments.length > 1 && (
                      <div className="wb-squad-route-pills">
                        {activeGroup.segments.map(seg => (
                          <button
                            key={seg.id}
                            type="button"
                            className={seg.id === activeSegment?.id ? 'wb-chip wb-chip--on' : 'wb-chip'}
                            onClick={() => setSelectedSegmentId(seg.id)}
                          >
                            {seg.name}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
                <div className="wb-launch-modal__foot cp-launch-foot-stack">
                  <div className="cs-launch-dual-cta">
                    <button
                      type="button"
                      className="wb-drawer__launch-btn cs-launch-btn-solo"
                      disabled={!canUseSquad || squadBusy || cooldownSec > 0 || activityActive}
                      onClick={() => void handleCreateStagingRoom()}
                      data-testid="launch-squad-create-btn"
                    >
                      <span>{squadBusy ? '正在创建集结室…' : '创建房间'}</span>
                    </button>
                  </div>
                  {renderJoinFoldBlock()}
                </div>
              </>
            )}
          </>
        )}

        {/* Standalone fallback confirm prompt when rendered without shell-level onRequestGuardedLeave */}
        {confirmLeaveOpen && (
          <div
            className="wb-confirm-backdrop"
            role="alertdialog"
            aria-modal="true"
            aria-label="确认退出当前团骑房间"
            data-testid="launch-confirm-leave-modal"
            onClick={() => setConfirmLeaveOpen(false)}
          >
            <div className="wb-confirm-dialog" onClick={e => e.stopPropagation()}>
              <h3 className="wb-confirm-dialog__title">确认退出当前团骑房间？</h3>
              <p className="wb-confirm-dialog__desc">
                确认退出 6 席位集结室并释放当前席位？若你是房主，房主权限将自动顺延给其他在线队友。
              </p>
              <div className="wb-confirm-dialog__actions">
                <button
                  type="button"
                  className="wb-btn-sm"
                  onClick={() => setConfirmLeaveOpen(false)}
                  data-testid="launch-confirm-leave-cancel"
                >
                  留在房间
                </button>
                <button
                  type="button"
                  className="wb-btn-danger"
                  onClick={handleConfirmLeaveRoom}
                  data-testid="launch-confirm-leave-ok"
                >
                  确认退出
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
