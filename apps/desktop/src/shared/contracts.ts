import type { AccountNicknameUpdateResult } from './accountProfile'
export type {
  AccountNicknameReason,
  AccountNicknameUpdateResult,
  AccountNicknameValidationErrorReason,
  AccountNicknameValidationResult,
  AccountProfileUpdateErrorCode,
  AccountProfileUser
} from './accountProfile'
import type {
  DiagnosticsExportRequest,
  DiagnosticsExportResult,
  DiagnosticsRevealRequest,
  DiagnosticsRevealResult,
  FeedbackSubmitRequest,
  FeedbackSubmitResult
} from './feedbackDiagnostics'
export type {
  DiagnosticsExportBundle,
  DiagnosticsExportRequest,
  DiagnosticsExportResult,
  DiagnosticsRevealRequest,
  DiagnosticsRevealResult,
  FeedbackCategory,
  FeedbackClientContext,
  FeedbackDiagnosticsPayload,
  FeedbackErrorCode,
  FeedbackSubmitPayload,
  FeedbackSubmitRequest,
  FeedbackSubmitResult
} from './feedbackDiagnostics'
import type { CatalogSegment, HistorySegment, SegmentCatalogQuery, SegmentPhase, SegmentSessionSnapshot, SegmentSummary } from './segmentContracts'
import type { UpdateCheckState, UpdateDownloadMode } from './desktopReleaseContract'
export type { UpdateCheckState, UpdateDownloadMode } from './desktopReleaseContract'
import type {
  SquadCountdownPayload,
  SquadCreateRequest,
  SquadInspectResult,
  SquadJoinRequest,
  SquadKickedPayload,
  SquadKickRequest,
  SquadPacerUpsertRequest,
  SquadRideStartedPayload,
  SquadSetReadyRequest,
  SquadTickPayload,
  SquadViewSnapshot
} from './squadContracts'
export const WORKOUT_FOCUSES = ['RECOVERY', 'ENDURANCE', 'TEMPO', 'SWEET_SPOT', 'THRESHOLD', 'VO2_MAX', 'ANAEROBIC', 'SPRINT'] as const
export type WorkoutFocus = typeof WORKOUT_FOCUSES[number]
export const WORKOUT_KINDS = ['TRAINING', 'ASSESSMENT', 'TECHNIQUE'] as const
export type WorkoutKind = typeof WORKOUT_KINDS[number]
export type WorkoutPhase = 'WARMUP' | 'WORK' | 'RECOVERY' | 'COOLDOWN'
export type WorkoutSort =
  | 'DEFAULT'
  | 'NAME_ASC' | 'NAME_DESC'
  | 'DURATION_ASC' | 'DURATION_DESC'
  | 'INTENSITY_ASC' | 'INTENSITY_DESC'
  | 'LOAD_ASC' | 'LOAD_DESC'
export const DURATION_BUCKETS = ['LE_30', 'M31_45', 'M46_60', 'M61_90', 'GT_90'] as const
export type DurationBucket = typeof DURATION_BUCKETS[number]
export const INTENSITY_BUCKETS = ['EASY', 'MODERATE', 'HARD', 'VERY_HARD'] as const
export type IntensityBucket = typeof INTENSITY_BUCKETS[number]
export const LOAD_BUCKETS = ['LIGHT', 'MEDIUM', 'HEAVY', 'EPIC'] as const
export type TrainingLoadBucket = typeof LOAD_BUCKETS[number]
export type WorkoutControlModeFilter = 'ERG' | 'FREE_RIDE'
export type CatalogSource = 'BUILT_IN' | 'CLOUD_OFFICIAL'
export type CatalogStatus = {
  source: CatalogSource
  catalogVersion: string
  syncedAt: string | null
  lastCheckedAt: string | null
  workoutCount: number
  lastSyncStatus: 'idle' | 'syncing' | 'updated' | 'not_modified' | 'failed'
  lastSyncError: string | null
  canSync: boolean
}
export type CatalogRevisionConflict = { code: 'catalog_revision_conflict' }

export type CatalogQuery = {
  search: string
  workoutFocus: WorkoutFocus | ''
  durationBucket: DurationBucket | ''
  kind: WorkoutKind | ''
  sort: WorkoutSort
  intensityBucket?: IntensityBucket | ''
  loadBucket?: TrainingLoadBucket | ''
  controlMode?: WorkoutControlModeFilter | ''
}

export type WorkoutPowerTarget =
  | { basis: 'FTP_RATIO'; shape: 'STEADY'; value: number }
  | { basis: 'FTP_RATIO'; shape: 'RAMP'; start: number; end: number }

export type WorkoutStep = {
  id: string
  name: string
  phase: WorkoutPhase
  durationSeconds: number
  powerTarget: WorkoutPowerTarget | null
  cadenceTarget: { minRpm: number; maxRpm: number } | null
  controlModePreset: 'ERG' | 'FREE_RIDE' | null
  cues: Array<{ offsetSeconds: number; text: string }>
}

export type WorkoutDefinition = {
  schemaVersion: 1
  id: string
  revision: number
  name: string
  keyStructure: string
  description: string
  classification: {
    workoutFocus: WorkoutFocus[]
    kind: WorkoutKind
    catalogRank: number
  }
  provenance: {
    source: CatalogSource
    sourceId: string
    author: string
  }
  executionDefaults: {
    baselineFtpWatts: number
    intensityPercent: 100
    controlMode: 'ERG' | 'FREE_RIDE'
  }
  metrics: {
    durationSeconds: number
    stepCount: number
    trainingLoad: number
    intensityFactor: number
  }
  steps: WorkoutStep[]
}

export type PlazaSectionMembership = {
  sectionId: string
  isPrimary?: boolean
  sortOrder?: number
}
export type RecommendedTrainerMode = 'erg' | 'resistance' | 'either'
export type WorkoutStructureProfile =
  | 'STEADY'
  | 'INTERVALS'
  | 'OVER_UNDER'
  | 'MICRO_INTERVALS'
  | 'SURGE_ATTACK'
  | 'RAMP_STEP'
  | 'FREE_RIDE_MIXED'

export type CatalogPlazaProjection = {
  primarySectionId?: string
  sections?: PlazaSectionMembership[]
  goldenTier?: 'V1' | 'V2' | 'V3' | 'V4' | 'V5' | null
  groupLabel?: string | null
  catalogLifecycle?: string | null
  recommendedTrainerMode?: RecommendedTrainerMode | null
  collections?: string[]
  difficultyLevel?: 1 | 2 | 3 | 4 | 5
  structureProfile?: WorkoutStructureProfile
  coreStructure?: string
}

export type BuiltInWorkout = WorkoutDefinition & { provenance: { source: 'BUILT_IN'; author: 'CycleStop' } }
export type CatalogWorkout = WorkoutDefinition & {
  contentHash: string
  plazaProjection?: CatalogPlazaProjection
}

export type CreateActivityIntent = {
  accountScopeEpoch: number
  workout: { id: string; revision: number; contentHash?: string }
  setup: {
    baselineFtpWatts: number
    intensityPercent: number
    globalControlMode: 'erg' | 'free_ride'
  }
}

export type RuntimePublicStatus = {
  state: 'starting' | 'ready' | 'incompatible' | 'failed' | 'lost' | 'stopped'
  detail?: string
  code?: string
  runtimeVersion?: string
  apiSchemaVersion?: number
  runtimeGenerationId?: string
}

export type TelemetryMetricSnapshot = {
  value: number | null
  source: string | null
  received_at: string | null
  received_age_seconds: number | null
  current: boolean
}

export type RuntimeTelemetrySnapshot = Record<string, TelemetryMetricSnapshot> & {
  /** Optional trainer FTMS instantaneous speed in km/h. */
  speed?: TelemetryMetricSnapshot
  /** Same raw observation and freshness as the legacy speed field. */
  raw_trainer_speed?: TelemetryMetricSnapshot
}

/** Runtime authority. route_s_meters wraps per lap, distance_meters does not. */
export type VirtualKinematicsSnapshot = {
  enabled: boolean
  route_id: string | null
  motion_state: 'stopped' | 'pedaling' | 'coasting' | 'sensor_dropout_braking'
  speed_mps: number
  speed_kmh: number
  distance_meters: number
  route_s_meters: number
  route_offset_meters?: number
  altitude_meters: number | null
  grade_ratio: number | null
  grade_percent: number | null
  total_ascent_meters: number
  total_descent_meters: number
}

export type FitRecordingSnapshot = {
  activity_id: string
  owner_scope: OwnerScope
  state: 'idle' | 'recording' | 'paused' | 'finalized' | 'incomplete' | 'failed'
  wal_status: 'idle' | 'healthy' | 'write_failed'
  last_persisted_at: string | null
  last_persisted_record_ts: number | null
  pending_wal_lines: number
  wal_error: { code: string; message: string } | null
  record_count: number
  fit_available: boolean
  sha256: string | null
  size_bytes: number | null
  incomplete_reason: string | null
  error_code: string | null
  error_message: string | null
}

export type LocalFitStatus = {
  activityId: string
  available: boolean
  sizeBytes: number | null
  pendingPersistence?: boolean
}

export type FitExportResult =
  | { status: 'exported'; fileName: string; sizeBytes: number }
  | { status: 'cancelled' }
  | { status: 'unavailable'; code: 'FIT_NOT_AVAILABLE'; message: string }
  | { status: 'failed'; code: 'FIT_EXPORT_WRITE_FAILED' | 'LOCAL_OWNER_CHANGED'; message: string }

export type FitUploadBlockedReason =
  | 'UPLOAD_NOT_GRANTED'
  | 'GUEST_RECORD'
  | 'IDENTITY_NOT_READY'
  | 'OWNER_MISMATCH'
  | 'FIT_NOT_AVAILABLE'

export type FitUploadState =
  | {
      activityId: string
      status: 'not_uploaded'
      targetOrigin: string
      canUpload: boolean
      blockedReason: FitUploadBlockedReason | null
    }
  | {
      activityId: string
      status: 'uploading'
      targetOrigin: string
      startedAt: string
      fileSha256Prefix: string | null
    }
  | {
      activityId: string
      status: 'uploaded'
      targetOrigin: string
      cloudActivityId: string
      fileSha256: string
      alreadyImported: boolean
      uploadedAt: string
    }
  | {
      activityId: string
      status: 'failed'
      targetOrigin: string
      code: string
      message: string
      retryable: boolean
      requestId: string | null
      fileSha256Prefix: string | null
      updatedAt: string
    }

export type IntervalsPushReason =
  | 'OK'
  | 'NOT_CONNECTED'
  | 'AUTH_REVOKED'
  | 'MISSING_SCOPE'
  | 'SOURCE_DISABLED'

export type IntervalsSyncStatus = 'SYNCED' | 'FAILED' | 'DELETED'

export type IntervalsPushStatus = {
  activityId: string
  connected: boolean
  canPush: boolean
  reason: IntervalsPushReason
  synced: boolean
  syncStatus: IntervalsSyncStatus | null
  externalId: string | null
  intervalsActivityId: string | null
  syncedAt: string | null
}

export type IntervalsPushResult =
  | {
      status: 'synced'
      deduplicated: boolean
      externalId: string
      intervalsActivityId: string | null
      syncedAt: string
    }
  | {
      status: 'failed'
      code: string
      message: string
      retryable: boolean
    }

export type CurrentLapSnapshot = {
  lap_index: number
  label: string
  phase: SegmentPhase | 'workout_step'
  timer_seconds: number
  distance_meters: number
  ascent_meters: number
  avg_power_watts: number | null
  avg_heart_rate_bpm: number | null
  avg_cadence_rpm: number | null
  avg_speed_kmh: number | null
}

export type RuntimeSnapshot = Record<string, unknown> & {
  runtime: { ready: boolean; sequence: number }
  telemetry: RuntimeTelemetrySnapshot
  virtual_kinematics?: VirtualKinematicsSnapshot
  segment_session?: SegmentSessionSnapshot | null
  current_lap?: CurrentLapSnapshot | null
  activity: null | { activity_revision?: number; state: string; [key: string]: unknown }
  fit_recording?: FitRecordingSnapshot | null
}

export type ActivityResult = Record<string, unknown> & {
  schemaVersion: 1
  sessionKind?: 'segment_sim' | 'workout'
  segmentSummary?: SegmentSummary
  activityId: string
}

export type ActivityState = 'created' | 'waiting_for_motion' | 'running' | 'paused' | 'error' | 'ending' | 'ended'
export type ExternalTarget = 'main_home' | 'main_calendar' | 'main_athlete_settings' | 'main_download'
export type OfflineAccountHint = { userId: string; nickname: string | null; updatedAt: string }
export type IdentityState = {
  community?: true
  status: 'signed-out' | 'checking' | 'ready' | 'unavailable'
  user: { id: string; nickname: string | null; version?: number } | null
  epoch: number
  authOrigin: 'restored' | 'interactive' | null
  offlineAccountHint: OfflineAccountHint | null
  warning?: 'ACCOUNT_HINT_CLEAR_FAILED'
}
export type MinimalLayout = 'portrait' | 'compact'
export type MinimalWindowMode =
  | { active: false }
  | { active: true; layout: MinimalLayout; alwaysOnTop: boolean }
import type { OpenPackSelectionState, OpenPacksHostSnapshot } from './openPacks'
import type {
  RiderAppearancePreference,
  RiderBikeModelId,
  RiderBodyProfileId,
  RiderHelmetId,
  RiderKitId,
  RiderLensId,
  RiderShoeId,
  RiderSockTone
} from './riderAppearance'
export type {
  RiderAppearancePreference,
  RiderBikeModelId,
  RiderBodyProfileId,
  RiderHelmetId,
  RiderKitId,
  RiderLensId,
  RiderShoeId,
  RiderSockTone
}
import type {
  GraphicsPreferences,
  GraphicsRuntimeSnapshot,
  RideRenderSummary
} from './graphicsPreferences'
export type {
  GraphicsPreferences,
  GraphicsRuntimeSnapshot,
  RideRenderSummary
}
export type HomeHeroArtPreference = 'studio-v2' | 'dawn-road' | 'studio-classic'

export type Preferences = {
  manualFtpWatts: number | null
  trainerDifficultyPercent?: number
  segmentWarmupEnabled?: boolean
  sceneDebugEnabled?: boolean
  workoutSceneId?: string
  defaultViewMode?: '2d' | '3d'
  minimalLayout?: MinimalLayout
  qualityPreset?: 'low' | 'standard' | 'high'
  graphics?: GraphicsPreferences
  graphicsRuntime?: GraphicsRuntimeSnapshot
  homeHeroArt?: HomeHeroArtPreference
  favoriteWorkoutIds?: string[]
  dismissedUpdateVersion?: string | null
  riderAppearance?: RiderAppearancePreference
  openPackSelections?: OpenPackSelectionState
  sceneAtmospherePreferences?: Record<string, string>
}
export type AthleteFields = {
  powerState: {
    ftpWatts: number | null
    ftpOutOfRange: boolean
    ftpSource: string | null
    powerZoneBoundaries: number[] | null
  }
  basicState: { weightKg: number | null; heightCm: number | null }
  heartRateState: Record<string, number | null> | null
  version: string | number | null
  updatedAt: string | null
}
export type AthleteProfile = {
  syncedAt?: string | null
  status: 'unauthenticated' | 'ready' | 'profile_incomplete' | 'unavailable'
  source: 'cloud' | 'cloud_offline_cache' | null
  stale: boolean
  athlete: AthleteFields | null
  effectiveCloudFtpWatts: number | null
  effectiveWeightKg: number
  ftpOutOfRange: boolean
  error: 'PLATFORM_ACCESS_DENIED' | 'PROFILE_UNAVAILABLE' | null
}

export type OwnerScope = 'guest' | `user:${string}`
export type HistorySummary = {
  activityId: string
  recordKind: 'complete' | 'desktop_fallback_incomplete'
  workout: CreateActivityIntent['workout'] & { name: string }
  segment?: HistorySegment
  startedAt: string | null
  endedAt: string
  endReason: string
  controlSafe: boolean
}
export type HistoryRecord = HistorySummary & {
  ownerScope: OwnerScope
  savedAt: string
  createdAt: string
  setup: Omit<CreateActivityIntent['setup'], 'globalControlMode'> & { globalControlMode: 'erg' | 'free_ride' | 'sim' }
  endState: 'ended' | 'unconfirmed'
} & ({ recordKind: 'complete'; result: ActivityResult } |
  { recordKind: 'desktop_fallback_incomplete'; controlSafe: false })
export type HistoryPage = {
  items: HistorySummary[]
  nextCursor: string | null
  lastPersistError: HistoryPersistError | null
}
export type HistoryPersistError = { activityId: string; code: 'HISTORY_PERSIST_FAILED' }

export const PLANNED_WORKOUT_SLOT_ROLES = [
  'test',
  'opener',
  'key',
  'secondary',
  'endurance',
  'technique',
  'recovery'
] as const
export type PlannedWorkoutSlotRole = (typeof PLANNED_WORKOUT_SLOT_ROLES)[number]

export const PLANNED_WORKOUT_PRIORITY_TAGS = [
  '基线测试',
  '测前激活',
  '核心锚点',
  '常规课',
  '忙时可跳'
] as const
export type PlannedWorkoutPriorityTag = (typeof PLANNED_WORKOUT_PRIORITY_TAGS)[number]

export const PLANNED_WORKOUT_SLOT_STATUSES = [
  'SCHEDULED',
  'SKIPPED',
  'REPLACED_GROUP_RIDE'
] as const
export type PlannedWorkoutSlotStatus = (typeof PLANNED_WORKOUT_SLOT_STATUSES)[number]

export const PLANNED_WORKOUT_OVERRIDE_FLAGS = [
  'RESCHEDULED',
  'BODY_EDITED',
  'DOWNGRADED_RECOVERY',
  'GROUP_RIDE_REPLACED',
  'SKIPPED',
  'REMOTE_MODIFIED',
  'REMOTE_DELETED'
] as const
export type PlannedWorkoutOverrideFlag = (typeof PLANNED_WORKOUT_OVERRIDE_FLAGS)[number]

export type PlannedWorkoutTrainingPlanMeta = {
  enrollmentId: string
  planSlug: string
  planTitle: string
  tierLabel: string
  weekIndex: number
  totalWeeks: number
  slotKey?: string
  slotRole: PlannedWorkoutSlotRole
  priorityTag: PlannedWorkoutPriorityTag
  groupRideReplaceable: boolean
  countsAsHardDay: boolean
  slotStatus: PlannedWorkoutSlotStatus
  overrideFlags: PlannedWorkoutOverrideFlag[]
}

export type PlannedWorkoutInlineTarget =
  | { type: 'FREE' }
  | { type: 'FIXED'; unit: '%FTP' | 'W'; value: string }
  | { type: 'RAMP'; unit: '%FTP' | 'W'; start: string; end: string }
  | { type: 'RANGE'; unit: '%FTP' | 'W'; min: string; max: string }
  | { type: 'ZONE'; from: number; to: number }

export type PlannedWorkoutInlineStep = {
  id: string
  name: string
  phase: WorkoutPhase
  durationSeconds: number
  target: PlannedWorkoutInlineTarget
  cadenceTarget?: { minRpm: number; maxRpm: number } | null
  cues?: Array<{ offsetSeconds: number; text: string }>
}

export type PlannedWorkoutInlineBody = {
  title: string
  notes?: string | null
  steps: PlannedWorkoutInlineStep[]
  contentHash: string
}

export type PlannedWorkoutItem = {
  id: string
  scheduledDate: string
  scheduledLocalTime?: string | null
  title: string
  workoutId: string | null
  description: string | null
  durationSeconds: number | null
  trainingLoad: number | null
  status: string
  completedActivityId: string | null
  updatedAt: string | null
  revision?: number | null
  trainingPlan?: PlannedWorkoutTrainingPlanMeta | null
  safetyWarning?: string | null
  inlineBody?: PlannedWorkoutInlineBody | null
}

export type PlannedWorkoutsRange = {
  from?: string
  to?: string
}

export type PlannedWorkoutsCacheSnapshot = {
  userId: string
  from: string
  to: string
  syncedAt: string | null
  items: PlannedWorkoutItem[]
  source: 'cloud' | 'cache' | 'empty'
  stale: boolean
}

export type EmbeddedWebTab = 'calendar' | 'activities' | 'performance' | 'me' | 'training' | 'assistant'
export type EmbeddedWebTheme = 'light' | 'dark'
export type EmbeddedWebDataChangeKind =
  | 'activity_uploaded'
  | 'profile_updated'
  | 'plan_changed'
  | 'wellness_updated'
  | 'account'
export type EmbeddedTopSheetTab = 'pulse' | 'devices'
export type EmbeddedOverlayChannel = 'calendar' | 'activities' | 'performance' | 'me'
export type EmbeddedOverlayStatePayload = {
  channel: EmbeddedOverlayChannel
  open: boolean
}
export type ShellChannelId =
  | 'today'
  | 'courses'
  | 'segments'
  | 'calendar'
  | 'activities'
  | 'performance'
  | 'me'
export type EmbeddedNavigateChannelPayload = {
  channel: ShellChannelId
  subRoute?: string
  params?: Record<string, string>
}
export type EmbeddedLocalRideActionKind = 'upload' | 'export' | 'delete'
export type EmbeddedLocalRideActionPayload = {
  action: EmbeddedLocalRideActionKind
  activityId: string
}
export type EmbeddedShellContextDeviceState = 'ok' | 'warn' | 'err' | 'off'
export type EmbeddedShellContextPendingRide = {
  readonly activityId: string
  readonly title: string
  readonly endedAt: string
  readonly durationSeconds: number | null
  readonly distanceM: number | null
  readonly avgPowerW: number | null
  readonly loadValue: number | null
  readonly isWalFallback: boolean
  readonly fitAvailable: boolean
  readonly uploadStatus: 'pending' | 'uploading' | 'failed'
  readonly uploadError: string | null
}
export type EmbeddedShellContextSnapshot = {
  readonly version: 2
  readonly activeChannel: EmbeddedOverlayChannel
  readonly devices: {
    readonly trainerState: EmbeddedShellContextDeviceState
    readonly trainerName: string | null
    readonly trainerSimSupported: boolean
    readonly hrState: EmbeddedShellContextDeviceState
    readonly hrName: string | null
  }
  readonly todayPulse: {
    readonly statusLabel: string
    readonly statusTone: 'ok' | 'warn' | 'neutral'
    readonly tsbText: string
    readonly riddenLoad: number
    readonly plannedRemainingLoad: number
  } | null
  readonly localPendingRides: ReadonlyArray<EmbeddedShellContextPendingRide>
}

export type TodayStatusTone = 'ok' | 'warn' | 'danger' | 'neutral'
export type TodayStatusRangeBand = {
  readonly state: 'provisional' | 'established'
  readonly n: number
  readonly center: number
  readonly low: number
  readonly high: number
}
export type TodayStatusAdvice = {
  readonly tone: TodayStatusTone
  readonly title: string
  readonly badge: string
  readonly body: string
}
export type TodayStatusSnapshot = {
  readonly day: string
  readonly syncedAt: string | null
  readonly source: 'cloud' | 'cache' | 'empty'
  readonly stale: boolean
  readonly hasActivityData: boolean
  readonly hasWellnessData: boolean
  readonly ctl: number | null
  readonly atl: number | null
  readonly tsb: number | null
  readonly tsbPercent: number | null
  readonly riddenLoad: number
  readonly unknownLoadCount: number
  readonly plannedRemainingLoad: number
  readonly statusLabel: string
  readonly statusTone: TodayStatusTone
  readonly hrvToday: number | null
  readonly hrv7d: number | null
  readonly hrvBand: TodayStatusRangeBand | null
  readonly hrvSampleCount: number
  readonly rhrToday: number | null
  readonly rhr7d: number | null
  readonly rhrBand: TodayStatusRangeBand | null
  readonly rhrSampleCount: number
  readonly sleepTodaySeconds: number | null
  readonly sleep7dHours: number | null
  readonly weightTodayKg: number | null
  readonly weight7dKg: number | null
  readonly advice: TodayStatusAdvice
}

export type EmbeddedWebStatus = {
  state: 'idle' | 'loading' | 'ready' | 'offline' | 'error'
  tab: EmbeddedWebTab | null
  url?: string
  errorDescription?: string
}
export type EmbeddedLaunchWorkoutRequest = {
  plannedWorkoutId?: string
  workoutId?: string
  workoutSlug?: string
  sceneId?: string
  title?: string
}
export type EmbeddedWebShowRequest = {
  tab: EmbeddedWebTab
  subPath?: string
  theme?: EmbeddedWebTheme
}
export interface EmbeddedWebApi {
  show(req: EmbeddedWebShowRequest): Promise<EmbeddedWebStatus>
  hide(): Promise<void>
  setRightInset(px: number): Promise<void>
  setOverlayOccluded(occluded: boolean): Promise<void>
  captureAndOcclude?(occluded: boolean): Promise<string | null>
  pushShellContext?(snapshot: EmbeddedShellContextSnapshot): Promise<void>
  reload(): Promise<void>
  syncTheme(theme: EmbeddedWebTheme): Promise<void>
  getStatus(): Promise<EmbeddedWebStatus>
  onStatus(cb: (status: EmbeddedWebStatus) => void): () => void
  onBridgeLaunchWorkout(cb: (req: EmbeddedLaunchWorkoutRequest) => void): () => void
  onBridgeThemeSync(cb: (theme: EmbeddedWebTheme) => void): () => void
  onBridgeTabSelect(cb: (tab: EmbeddedWebTab) => void): () => void
  onBridgeDataChanged(cb: (kind: EmbeddedWebDataChangeKind) => void): () => void
  onBridgeOpenTopSheet?(cb: (tab: EmbeddedTopSheetTab) => void): () => void
  onBridgeOverlayState?(cb: (payload: EmbeddedOverlayStatePayload) => void): () => void
  onBridgeNavigateChannel?(cb: (payload: EmbeddedNavigateChannelPayload) => void): () => void
  onBridgeLocalRideAction?(cb: (payload: EmbeddedLocalRideActionPayload) => void): () => void
}

export type HistoryDeleteBlockedCode =
  | 'UPLOAD_IN_PROGRESS'
  | 'RECORDING_IN_PROGRESS'
  | 'LOCAL_OWNER_CHANGED'

export type HistoryDeleteResult =
  | {
      status: 'deleted'
      activityId: string
      removedRecord: boolean
      removedFit: boolean
      removedFiles: string[]
    }
  | {
      status: 'already_deleted'
      activityId: string
    }
  | {
      status: 'not_found'
      activityId: string
      code: 'ACTIVITY_NOT_FOUND'
      message: string
    }
  | {
      status: 'blocked'
      activityId: string
      code: HistoryDeleteBlockedCode
      message: string
    }
  | {
      status: 'failed'
      activityId: string
      code: 'DELETE_FAILED'
      message: string
    }

export type DesktopCloudMode = 'community' | 'offline' | 'custom' | 'official'
export type DesktopRuntimeAdapter = 'ble' | 'fake' | 'rigsim'
export interface DesktopCloudCapabilities {
  readonly oauthLogin: boolean
  readonly fitUpload: boolean
  readonly plannedWorkoutsSync: boolean
  readonly embeddedWeb: boolean
  readonly updateCheck: boolean
  readonly squad: boolean
  readonly voiceAssistant: boolean
  readonly rigsimAutoConnect: boolean
}
export interface DesktopCloudState {
  readonly packMode: 'demo' | 'official'
  readonly cloudMode: DesktopCloudMode
  readonly adapter: DesktopRuntimeAdapter
  readonly capabilities: DesktopCloudCapabilities
  readonly customCloudSummary: {
    readonly issuerOrigin: string
    readonly apiOrigin: string
    readonly clientId: string
    readonly scopes: readonly string[]
  } | null
}

export type HistoryUpdated = { activityId: string; deleted?: boolean }
export type WindowThemePayload =
  | EmbeddedWebTheme
  | {
      readonly theme: EmbeddedWebTheme
      readonly themeSource?: 'system' | 'light' | 'dark'
      readonly backgroundColor?: string
    }

export interface DesktopLocalApi {
  readonly platform: string
  embeddedWeb: EmbeddedWebApi
  cloudConfigState?(): Promise<DesktopCloudState>
  rigsimAutoConnect?(includeHr?: boolean): Promise<unknown>
  rigsimStatus?(): Promise<unknown>
  setImmersiveChrome(immersive: boolean): Promise<void>
  setWindowTheme?(theme: WindowThemePayload): Promise<void>
  setMinimalWindowMode(mode: MinimalWindowMode): Promise<void>
  onExitMinimalMode?(listener: () => void): () => void
  segmentsQuery(query: SegmentCatalogQuery): Promise<CatalogSegment[]>
  segmentsGet(id: string): Promise<CatalogSegment | null>
  clearOfflineHint(): Promise<void>
  updateAccountNickname(nickname: string): Promise<AccountNicknameUpdateResult>
  openExternalTarget(target: ExternalTarget): Promise<void>
  profileGet(): Promise<AthleteProfile>
  profileRefresh(): Promise<AthleteProfile>
  onProfileState(listener: (value: AthleteProfile) => void): () => void
  todayStatusGet?(): Promise<TodayStatusSnapshot>
  todayStatusRefresh?(): Promise<TodayStatusSnapshot>
  onTodayStatus?(listener: (value: TodayStatusSnapshot) => void): () => void
  preferencesGet(): Promise<Preferences>
  preferencesUpdate(patch: Partial<Preferences>): Promise<Preferences>
  openPacksState?(): Promise<OpenPacksHostSnapshot>
  openPacksReload?(): Promise<OpenPacksHostSnapshot>
  openPacksGetNotices?(): Promise<{ text: string; sourcePath: string | null }>
  openPacksReadSkinHeroAsset?(key: {
    readonly source: 'demo' | 'official' | 'local'
    readonly type: 'skin'
    readonly id: string
    readonly version: string
    readonly digest: string
  }): Promise<{ mediaType: 'image/webp' | 'image/jpeg'; dataBase64: string; sha256: string } | null>
  openPackExternalUrl?(url: string): Promise<void>
  historyList(cursor?: string): Promise<HistoryPage>
  historyGet(activityId: string): Promise<HistoryRecord | null>
  historyDelete?(activityId: string): Promise<HistoryDeleteResult>
  historyFitStatus(activityId: string): Promise<LocalFitStatus>
  historyExportFit(activityId: string, suggestedName?: string): Promise<FitExportResult>
  historyUploadStatus(activityId: string): Promise<FitUploadState>
  historyUploadFit(
    activityId: string,
    title?: string,
    plannedWorkoutId?: string,
    packSelection?: {
      readonly ui_skin_id?: string
      readonly cockpit_hud_id?: string
    }
  ): Promise<FitUploadState>
  historyOpenCloudActivity(activityId: string): Promise<void>
  intervalsPushStatus(cloudActivityId: string): Promise<IntervalsPushStatus | null>
  intervalsPushActivity(cloudActivityId: string): Promise<IntervalsPushResult>
  plannedWorkoutsGetCached(): Promise<PlannedWorkoutsCacheSnapshot | null>
  plannedWorkoutsSync(range?: PlannedWorkoutsRange): Promise<PlannedWorkoutsCacheSnapshot | null>
  onHistoryUpdated(listener: (value: HistoryUpdated) => void): () => void
  onHistoryPersistError(listener: (value: HistoryPersistError) => void): () => void
  onHistoryUploadUpdated(listener: (value: FitUploadState) => void): () => void
  squadState(): Promise<SquadViewSnapshot>
  squadCreate(request: SquadCreateRequest): Promise<SquadViewSnapshot>
  squadInspect(roomCode: string): Promise<SquadInspectResult>
  squadJoin(request: SquadJoinRequest): Promise<SquadViewSnapshot>
  squadLeave(): Promise<SquadViewSnapshot>
  squadSetReady(request: SquadSetReadyRequest): Promise<SquadViewSnapshot>
  squadSetAtmosphere?(request: { sceneAtmosphereId: string | null }): Promise<SquadViewSnapshot>
  squadUpsertPacer(request: SquadPacerUpsertRequest): Promise<SquadViewSnapshot>
  squadKick(request: SquadKickRequest): Promise<SquadViewSnapshot>
  squadStartRide(): Promise<SquadViewSnapshot>
  squadHostSceneReady(): Promise<SquadViewSnapshot>
  onSquadState(listener: (value: SquadViewSnapshot) => void): () => void
  onSquadTick(listener: (value: SquadTickPayload) => void): () => void
  onSquadRideStarted(listener: (value: SquadRideStartedPayload) => void): () => void
  onSquadCountdown(listener: (value: SquadCountdownPayload) => void): () => void
  onSquadKicked(listener: (value: SquadKickedPayload) => void): () => void
  updateGetState(): Promise<UpdateCheckState>
  updateCheckNow(): Promise<UpdateCheckState>
  updateDismissVersion(version: string): Promise<UpdateCheckState>
  updateOpenDownload(mode: UpdateDownloadMode): Promise<void>
  onUpdateState(listener: (value: UpdateCheckState) => void): () => void
  diagnosticsSubmitFeedback(request: FeedbackSubmitRequest): Promise<FeedbackSubmitResult>
  diagnosticsExportBundle(request?: DiagnosticsExportRequest): Promise<DiagnosticsExportResult>
  diagnosticsRevealFile(request: DiagnosticsRevealRequest): Promise<DiagnosticsRevealResult>
  diagnosticsRecordRenderSummary?(summary: RideRenderSummary): Promise<void>
}

export type CycleKitApi = DesktopLocalApi
