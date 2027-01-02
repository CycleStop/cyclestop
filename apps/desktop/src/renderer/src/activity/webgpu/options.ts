import type { RiderAppearancePreference, WorkoutDefinition } from '../../../../shared/contracts'
import type { LoadingStageId, StageTimingMap } from '../../../../shared/loadingProtocol'
import type { RiderPackSelection } from '../cyclist/proceduralRiderAssembler'
import type { CameraMode } from '../cameraModes'
import type { GatePlanMessage, GateStepMessage } from '../gateScheduler'
import type { RideRenderMetricsCollector } from '../renderMetricsCollector'
import type { SceneRoute } from '../routeModel'
import type { QualityPreset } from '../sceneLandscape'
import type { SquadPeerStore } from '../squadPeerStore'
import type { ActivityTelemetryStore } from '../telemetryStore'
import type { SceneStats } from '../threeSceneEngine'
import type { Motion } from '../visualMotionModel'

export type WebGpuSurfaceOptions = {
  signal: AbortSignal
  adapter?: GPUAdapter
  startedAt?: number
  store: Pick<ActivityTelemetryStore, 'readLatest'>
  route: SceneRoute
  quality: QualityPreset
  riderAppearance?: RiderAppearancePreference
  riderPack?: RiderPackSelection | null
  featureLevel?: 'auto' | 'compatibility'
  /** Optional formal Laoshan R1 coast-restoration toggle; defaults to worldSceneRegistry. */
  coastRestore?: boolean
  /** Optional formal Laoshan summer weather mode (`'sunny' | 'shower'`, or `false` to roll back to R1). */
  laoshanSummer?: 'sunny' | 'shower' | false
  /** Optional lighting and surface treatment used by Longjing (`'clear' | 'after'`; omit for original Longjing). */
  spring?: 'clear' | 'after'
  /** 桌面高档春景默认启用精修。显式设为 false 时回到相同天气的 R1。 */
  springDetail?: boolean
  /** 桌面按基础档、平板按宿主已确认的画质和像素预算放行，仍需实际 Core 设备。 */
  worldDetail?: boolean
  /** Optional single-ride seasonal scenery mode (`'spring' | 'winter'`). */
  sayramSeason?: 'spring' | 'winter'
  disableWaterReflection?: boolean
  windParticles?: boolean
  antialias?: boolean
  maxShadowMapSize?: number
  maxPixels?: number
  maxDpr?: number
  dynamicResolution?: boolean
  targetFps?: number
  isPaused?(): boolean
  onRuntimeControls?(controls: {
    setTargetFps(fps: number): void
    resetDynamicTimers(): void
    setDynamicResolution(enabled: boolean): void
  }): void
  shouldRenderFrame?(now: number): boolean
  renderMetrics?: RideRenderMetricsCollector
  stats(stats: SceneStats): void
  status(message: string): void
  onLoadingStage?(stage: LoadingStageId, stageProgress: number, labelZh: string): void
  onStageTimings?(timings: StageTimingMap, totalMs: number): void
  fail(error: unknown): void
}

export type RideMotionOptions = {
  route: SceneRoute
  pairedRoute?: SceneRoute
  currentRoute(id?: string): SceneRoute
  workout: boolean
  distanceScenery?: boolean
  motion: { current: Motion }
  weightKg(): number
  exactDistance(): boolean
}

export type WebGpuRideOptions = WebGpuSurfaceOptions & RideMotionOptions & {
  camera(): CameraMode
  peerStore?: Pick<SquadPeerStore, 'readPeers' | 'readSelfSlot' | 'isSquadActive'>
  pacerSeed(): number | undefined
  workoutDefinition?: WorkoutDefinition | null
  gatePlan?(): GatePlanMessage | null
  gateStep?(): GateStepMessage | null
  hdriUrl?: string | null
  /** Optional normalized bottom HUD occlusion fraction `[0, 0.36]` used to shift chase/scenic projection center upward cleanly without black bars. */
  hudBottomInsetFraction?(): number
  mobile?: {
    maxPixels: number
    maxDpr: number
    shadowMapCap?: number
    shouldRenderFrame(now: number): boolean
    onFrame?(now: number, drawCalls: number, triangles: number, worldMeters: number): void
    onUnavailable?(reason: string): void
  }
}
