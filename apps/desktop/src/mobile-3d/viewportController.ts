import { coastalWorld, defaultWorld } from '../shared/sceneWeather'
import { supportsGpuRide } from '../renderer/src/activity/webgpu/routes'
import { prepareWorldOptionalAssets } from '../renderer/src/activity/sceneWorldHooks'
import { resolveLongjingSpringMode } from '../renderer/src/activity/worldSceneRegistry'
import { recoverRide, type RideRecovery } from '../renderer/src/activity/webgpu/recovery'
import { watchSceneStartup } from '../renderer/src/activity/sceneStartup'
import { RideRenderMetricsCollector } from '../renderer/src/activity/renderMetricsCollector'
import {
  inferEngineCapabilities,
  sanitizeGpuTier,
  type EffectiveRenderEngine,
  type RestrictionReason
} from '../shared/graphicsPreferences'
import type { CameraMode } from '../renderer/src/activity/cameraModes'
import type { Motion } from '../renderer/src/activity/visualMotionModel'
import { initialMotion } from '../renderer/src/activity/visualMotionModel'
import {
  LOCAL_PACER_COLOR,
  resolveSquadSlotColor,
  type SquadPeer,
  type SquadPeerStore
} from '../renderer/src/activity/squadPeerStore'
import type { SceneStats, startThreeScene } from '../renderer/src/activity/threeSceneEngine'
import { createFramePacer, type FramePacer } from './framePacer'
import { createLatestWinsPosePipe, type PosePipe } from './posePipe'
import {
  DEFAULT_MOBILE_WORLD_ID,
  MOBILE_TIER_PROFILES,
  defaultViewportConfig,
  resolveViewportConfig,
  type ConfigMessage,
  type ControlAction,
  type GatePlanMessage,
  type GateStepMessage,
  type MobileQualityTier,
  type OutboundMessage,
  type PoseMessage,
  type ResolvedViewportConfig,
  type SquadPeersMessage
} from './protocol'
import { riderAppearanceEqual } from '../shared/riderAppearance'
import {
  createLoadingProgressTracker,
  type LoadingProgressTracker,
  type LoadingStageId,
  type StageTimingMap
} from '../shared/loadingProtocol'
import { riderPackSelectionsEqual } from '../renderer/src/activity/cyclist/proceduralRiderAssembler'
import { AVAILABLE_MOBILE_WORLDS, createMobileRouteResolver, MobileWorldCatalog, type LoadedMobileWorld } from './worldCatalog'

declare const __CYCLEKIT_MOBILE_3D_PREVIEW__: boolean | undefined
const PREVIEW_BUILD_ENABLED =
  typeof __CYCLEKIT_MOBILE_3D_PREVIEW__ === 'boolean'
    ? __CYCLEKIT_MOBILE_3D_PREVIEW__
    : Boolean(import.meta.env?.DEV)

export type StartSceneFn = typeof startThreeScene
type RunWebGpu = typeof import('../renderer/src/activity/webgpu/rideEngine').runWebGpuRide
export type MobileWebGpuOptions = {
  featureLevel?: 'auto' | 'compatibility'
  load: () => Promise<RunWebGpu>
  onFrame?(now: number, drawCalls: number, triangles: number, worldMeters: number): void
  onStatus?(message: string): void
}

export type ViewportControllerDeps = {
  catalog?: Pick<MobileWorldCatalog, 'load' | 'list' | 'has'>
  loadEngine?: () => Promise<{
    startThreeScene: StartSceneFn
    defaultBikeAsset: string
    defaultBikeFit: Parameters<StartSceneFn>[1]['bikeFit']
  }>
  prepareLaoshan?: () => Promise<void>
  createCanvas?: () => HTMLCanvasElement
  now?: () => number
  scheduleMicrotask?: (fn: () => void) => void
  scheduleTimeout?: (fn: () => void, delayMs: number) => ReturnType<typeof setTimeout>
  clearScheduledTimeout?: (id: ReturnType<typeof setTimeout>) => void
  contextLostWindowMs?: number
  contextLostMaxRebuilds?: number
  contextLostBackoffMs?: readonly number[]
  installGlslErrorMonitor?: (onGlslError: (message: string) => void) => () => void
}

export type ViewportControllerOptions = {
  webGpu?: MobileWebGpuOptions
  distanceScenery?: boolean
  container: HTMLElement
  initialWorldId?: string
  initialTier?: MobileQualityTier
  initialCameraMode?: CameraMode
  initialHudBottomInset?: number
  initialConfigPatch?: Partial<Omit<ConfigMessage, 'type'>>
  posePipe?: PosePipe
  framePacer?: FramePacer
  onEvent(message: OutboundMessage): void
  deps?: ViewportControllerDeps
}

export type ViewportStateSnapshot = Readonly<{
  config: ResolvedViewportConfig
  paused: boolean
  ready: boolean
  generation: number
  renderer: string
  webGpuFallback?: string
  rebuildCount: number
  rebuildAttempt: number
  glslErrors: number
  lastGlslError: string
  hasActiveCanvas: boolean
}>

export type MobileViewportController = {
  start(): Promise<void>
  pushPose(pose: PoseMessage): boolean
  pushRawPose(
    seq: number,
    speedMps: number,
    powerW: number,
    cadenceRpm: number,
    gradePct: number,
    distanceM: number,
    routeS: number | null | undefined,
    elapsedSec: number,
    tsMs: number,
    segmentId?: string,
    turnaroundProgress?: number | null
  ): boolean
  setFpsCap(fps: number): void
  setHudBottomInset(fraction: number): void
  updateSquadPeers(message: SquadPeersMessage): void
  updateGatePlan(plan: GatePlanMessage): boolean
  updateGateStep(step: GateStepMessage): boolean
  updateConfig(patch: Partial<Omit<ConfigMessage, 'type'>>): Promise<void>
  handleControl(action: ControlAction, cameraMode?: CameraMode): Promise<void>
  getState(): ViewportStateSnapshot
  getLastReadyMessage(): Extract<OutboundMessage, { type: 'ready' }> | null
  dispose(): void
}

export class MobilePeerStoreAdapter
  implements Pick<SquadPeerStore, 'readPeers' | 'readSelfSlot' | 'isSquadActive'>
{
  private peers: readonly SquadPeer[] = []
  private selfSlot: number | null = null
  private active = false
  private activeRouteId: string | null = null
  private lastMessage: SquadPeersMessage | null = null

  setActiveRouteId(routeId: string | null): void {
    const normalized = routeId && routeId.trim() ? routeId.trim() : null
    if (this.activeRouteId === normalized) return
    this.activeRouteId = normalized
    if (this.lastMessage && this.active) {
      this.rebuildFromMessage(this.lastMessage)
    }
  }

  update(message: SquadPeersMessage): void {
    if (!message.active) {
      this.clear()
      return
    }
    this.lastMessage = message
    this.rebuildFromMessage(message)
  }

  private rebuildFromMessage(message: SquadPeersMessage): void {
    this.active = true
    this.selfSlot = message.selfSlot
    const msgLocalSegmentId =
      typeof message.localSegmentId === 'string' && message.localSegmentId.trim()
        ? message.localSegmentId.trim()
        : null
    const nextPeers: SquadPeer[] = []
    for (const raw of message.peers) {
      if (raw.isSelf) continue
      if (nextPeers.length >= 5) break
      const slot = Math.max(0, Math.min(5, Math.trunc(raw.slot)))
      const isLocalPacer = Boolean(raw.isLocalPacer)
      const rideKind = raw.rideKind ?? 'segment_sim'
      const rawSegId = raw.activeSegmentId.trim()
      const isSameDirection =
        isLocalPacer ||
        !msgLocalSegmentId ||
        !rawSegId ||
        rawSegId === msgLocalSegmentId ||
        rawSegId === 'alpine-lakeside'
      const resolvedActiveSegmentId =
        isSameDirection && this.activeRouteId ? this.activeRouteId : rawSegId
      nextPeers.push({
        userId: raw.userId,
        peerId: raw.peerId,
        displayName: raw.displayName,
        slot,
        online: raw.online,
        stale: raw.stale,
        ready: raw.ready ?? true,
        trainerReady: raw.trainerReady ?? true,
        rideKind,
        activeSegmentId: resolvedActiveSegmentId,
        sMeters: raw.sMeters,
        speedMps: raw.speedMps,
        powerWatts: raw.powerWatts,
        wkg: raw.wkg,
        cadenceRpm: raw.cadenceRpm,
        isCoasting: raw.isCoasting,
        phase: raw.phase ?? (rideKind === 'workout' ? 'workout' : 'in_segment'),
        activityState: raw.activityState ?? 'running',
        segmentElapsedSec: raw.segmentElapsedSec ?? 0,
        completed: raw.completed ?? false,
        finalSegmentSec: raw.finalSegmentSec ?? null,
        cleanEffort: raw.cleanEffort ?? true,
        seq: raw.seq,
        lastStateAtMs: raw.lastStateAtMs,
        isSelf: false,
        isLocalPacer,
        color: raw.color || (isLocalPacer ? LOCAL_PACER_COLOR : resolveSquadSlotColor(slot, false)),
        ...(raw.targetWkg !== undefined ? { targetWkg: raw.targetWkg } : {})
      })
    }
    this.peers = nextPeers
  }

  clear(): void {
    this.peers = []
    this.selfSlot = null
    this.active = false
    this.lastMessage = null
  }

  readPeers = (): readonly SquadPeer[] => this.peers

  readSelfSlot = (): number | null => (this.active ? this.selfSlot : null)

  isSquadActive = (): boolean => this.active && (this.selfSlot !== null || this.peers.length > 0)
}

const GLSL_ERROR_PATTERN =
  /THREE\.WebGLProgram:\s*Shader Error|WebGLProgram:\s*Shader Error|Shader Error|SHADER_ERROR|ERROR:\s*0:|GLSL|FRAGMENT_SHADER|VERTEX_SHADER|INVALID_OPERATION.*shader/i

/**
 * Extract the single most actionable diagnostic line from a multi-line `THREE.WebGLProgram`
 * or WebGL driver error log (preferring `ERROR: 0:<line>: ...` with optional material/stage tag).
 */
export function extractGlslErrorFirstLine(raw: string): string {
  const normalized = raw.replace(/\r\n?/g, '\n').trim()
  if (!normalized) return ''
  const lines = normalized
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
  if (lines.length === 0) return ''

  const materialLine = lines.find(line => /^Material Name:\s*\S/i.test(line) || /^Material Type:\s*\S/i.test(line))
  const compilerLine = lines.find(
    line => /ERROR:\s*0:/i.test(line) || /SHADER_ERROR/i.test(line) || /AdrenoVK/i.test(line)
  )
  const primary = compilerLine ?? lines[0]
  const combined = materialLine && primary !== materialLine ? `${primary} (${materialLine})` : primary
  return combined.slice(0, 240)
}

function defaultInstallGlslErrorMonitor(onGlslError: (message: string) => void): () => void {
  const originalError = console.error
  console.error = (...args: unknown[]) => {
    const text = args.map(part => (typeof part === 'string' ? part : String(part))).join(' ')
    if (GLSL_ERROR_PATTERN.test(text)) {
      onGlslError(extractGlslErrorFirstLine(text))
    }
    originalError.apply(console, args)
  }
  return () => {
    if (console.error !== originalError) {
      console.error = originalError
    }
  }
}

function readRendererString(canvas: HTMLCanvasElement): string {
  try {
    const gl = canvas.getContext('webgl2')
    if (!gl) return 'webgl2-unavailable'
    const ext = gl.getExtension('WEBGL_debug_renderer_info')
    const raw = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.VERSION)
    return typeof raw === 'string' && raw.trim() ? raw.trim() : 'WebGL2'
  } catch {
    return 'WebGL2'
  }
}

function defaultCreateCanvas(): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.className = 'cyclekit-mobile-3d-canvas'
  canvas.style.display = 'block'
  canvas.style.width = '100%'
  canvas.style.height = '100%'
  return canvas
}

async function defaultLoadEngine() {
  const [{ startThreeScene: start }, { defaultBikeAsset, defaultBikeFit }] = await Promise.all([
    import('../renderer/src/activity/threeSceneEngine'),
    import('../renderer/src/activity/cyclistRig')
  ])
  return { startThreeScene: start, defaultBikeAsset, defaultBikeFit }
}

async function defaultPrepareLaoshan(): Promise<void> {
  await prepareWorldOptionalAssets(coastalWorld)
}

type MountReason = 'initial' | 'config_change' | 'context_lost' | 'host_rebuild' | 'webgpu_fallback'

export const DEFAULT_CONTEXT_LOST_WINDOW_MS = 5 * 60 * 1000
export const DEFAULT_CONTEXT_LOST_MAX_REBUILDS = 3
export const DEFAULT_CONTEXT_LOST_BACKOFF_MS = [300, 1000, 2500] as const

export function createMobileViewportController(options: ViewportControllerOptions): MobileViewportController {
  const catalog = options.deps?.catalog ?? new MobileWorldCatalog()
  const loadEngine = options.deps?.loadEngine ?? defaultLoadEngine
  const prepareLaoshan = options.deps?.prepareLaoshan ?? defaultPrepareLaoshan
  const createCanvas = options.deps?.createCanvas ?? defaultCreateCanvas
  const now = options.deps?.now ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()))
  const scheduleMicrotask = options.deps?.scheduleMicrotask ?? (fn => queueMicrotask(fn))
  const scheduleTimeout = options.deps?.scheduleTimeout ?? ((fn, delayMs) => setTimeout(fn, delayMs))
  const clearScheduledTimeout = options.deps?.clearScheduledTimeout ?? (id => clearTimeout(id))
  const contextLostWindowMs = options.deps?.contextLostWindowMs ?? DEFAULT_CONTEXT_LOST_WINDOW_MS
  const contextLostMaxRebuilds = options.deps?.contextLostMaxRebuilds ?? DEFAULT_CONTEXT_LOST_MAX_REBUILDS
  const contextLostBackoffMs = options.deps?.contextLostBackoffMs ?? DEFAULT_CONTEXT_LOST_BACKOFF_MS
  const installGlslMonitor = options.deps?.installGlslErrorMonitor ?? defaultInstallGlslErrorMonitor

  const posePipe = options.posePipe ?? createLatestWinsPosePipe()
  const peerStore = new MobilePeerStoreAdapter()
  const defaultWorldId = catalog.has(DEFAULT_MOBILE_WORLD_ID)
    ? DEFAULT_MOBILE_WORLD_ID
    : (catalog.list()[0]?.worldId ?? DEFAULT_MOBILE_WORLD_ID)
  let config = defaultViewportConfig(
    options.initialWorldId && catalog.has(options.initialWorldId) ? options.initialWorldId : defaultWorldId,
    options.initialTier ?? 3,
    options.initialCameraMode ?? 'chase'
  )
  if (options.initialConfigPatch) {
    config = resolveViewportConfig(config, options.initialConfigPatch)
  }
  const lockedRenderEngine = config.renderEngine
  const framePacer = options.framePacer ?? createFramePacer(config.fpsCap, false)
  framePacer.setFpsCap(config.fpsCap)

  let disposed = false
  let generation = 0
  let hudBottomInset = Number.isFinite(options.initialHudBottomInset)
    ? Math.max(0, Math.min(0.36, options.initialHudBottomInset!))
    : 0
  let activeDispose: (() => void) | null = null
  let activeCanvas: HTMLCanvasElement | null = null
  let activeMotion: { worldId: string; current: Motion } | null = null
  let currentWorld: LoadedMobileWorld | null = null
  let rendererName = 'WebGL2'
  let effectiveEngine: EffectiveRenderEngine = 'webgl2'
  let fallbackReasonCode: string | null = null
  let fallbackRestriction: RestrictionReason | null = null
  let lastGpuTier = 'unknown'
  let webGpuFallback: string | undefined
  let recovery: RideRecovery | undefined
  let watchStartup: (() => void) | undefined
  let ready = false
  let paused = false
  let rebuildCount = 0
  let rebuildAttempt = 0
  let glslErrors = 0
  let lastGlslError = ''
  let suppressingSimulatedLoss = false
  let lastReadyMessage: Extract<OutboundMessage, { type: 'ready' }> | null = null
  const contextLostTimestamps: number[] = []
  let pendingRebuildTimer: ReturnType<typeof setTimeout> | null = null
  let summaryEmitted = false
  let lastDynamicScaleActive = false
  let activeGateEpoch: string | null = null
  let activeGatePlan: GatePlanMessage | null = null
  let activeGateStep: GateStepMessage | null = null
  let gateStepReceivedAtMs = 0
  let lastGatePlanSeq = -1
  let lastGateStepSeq = -1

  function readGatePlan(): GatePlanMessage | null {
    return activeGatePlan
  }

  function readGateStep(): GateStepMessage | null {
    if (!activeGateStep) return null
    const extraAgeMs = Math.max(0, Math.round(now() - gateStepReceivedAtMs))
    return extraAgeMs === 0 ? activeGateStep : { ...activeGateStep, ageMs: activeGateStep.ageMs + extraAgeMs }
  }
  let activeEffectiveSceneDetail: 'low' | 'medium' | 'high' = config.sceneDetail
  let activeEffectiveEffects = {
    shadows: config.shadows,
    windParticles: config.windParticles,
    waterReflections: config.waterReflections,
    msaa: config.msaa
  }

  const metricsCollector = new RideRenderMetricsCollector({
    requestedEngine: lockedRenderEngine,
    actualEngine: lockedRenderEngine === 'webgl2' ? 'webgl2' : lockedRenderEngine === 'webgpu_compat' ? 'webgpu_compat' : 'webgpu',
    fallbackReason: null,
    qualityPreset: config.preset,
    basePreset: config.basePreset,
    sceneDetail: config.sceneDetail,
    resolutionPreset: config.resolutionPreset,
    dynamicResolution: config.dynamicResolution,
    effects: {
      shadows: config.shadows,
      windParticles: config.windParticles,
      waterReflections: config.waterReflections,
      msaa: config.msaa
    },
    worldId: config.worldId,
    platform: config.platform,
    appVersion: config.appVersion,
    buildNumber: config.buildNumber,
    effectiveFpsCap: config.fpsCap,
    restrictionReasons: [...config.hostRestrictionReasons]
  })

  function classifyMobileFallback(error: unknown): { code: string; restriction: RestrictionReason } {
    const text = (error instanceof Error ? error.message : String(error)).toLowerCase()
    if (text.includes('未提供 webgpu') || text.includes('adapter') || text.includes('无硬件') || text.includes('no hardware')) {
      return { code: 'NO_HW_ADAPTER', restriction: 'NO_HW_ADAPTER' }
    }
    if (text.includes('超时') || text.includes('timeout')) {
      return { code: 'STARTUP_TIMEOUT', restriction: 'ADAPTER_FALLBACK' }
    }
    if (text.includes('丢失') || text.includes('lost')) {
      return { code: 'DEVICE_LOST', restriction: 'ADAPTER_FALLBACK' }
    }
    return { code: 'DRAW_ERROR', restriction: 'ADAPTER_FALLBACK' }
  }

  function buildRestrictionReasons(dynamicScaleActive: boolean): RestrictionReason[] {
    const reasons: RestrictionReason[] = [...config.hostRestrictionReasons]
    if (fallbackRestriction && !reasons.includes(fallbackRestriction)) {
      reasons.push(fallbackRestriction)
    }
    if (effectiveEngine === 'webgpu_compat' && !reasons.includes('COMPAT_FEATURE_CAP')) {
      reasons.push('COMPAT_FEATURE_CAP')
    }
    if (recovery === 'webgl2-low') {
      if (!reasons.includes('COMPAT_FEATURE_CAP')) reasons.push('COMPAT_FEATURE_CAP')
      if (!reasons.includes('PIXEL_BUDGET_CAP')) reasons.push('PIXEL_BUDGET_CAP')
    }
    if (dynamicScaleActive && !reasons.includes('DYNAMIC_RES_DOWNSCALE')) {
      reasons.push('DYNAMIC_RES_DOWNSCALE')
    }
    return reasons
  }

  function resolveCurrentEffectiveParams(): {
    sceneDetail: 'low' | 'medium' | 'high'
    effects: { shadows: boolean; windParticles: boolean; waterReflections: boolean; msaa: boolean }
  } {
    if (recovery === 'webgl2-low') {
      return {
        sceneDetail: 'low',
        effects: {
          shadows: false,
          windParticles: config.windParticles,
          waterReflections: false,
          msaa: false
        }
      }
    }
    if (effectiveEngine === 'webgpu_compat') {
      return {
        sceneDetail: config.sceneDetail,
        effects: {
          shadows: false,
          windParticles: config.windParticles,
          waterReflections: false,
          msaa: false
        }
      }
    }
    return {
      sceneDetail: config.sceneDetail,
      effects: {
        shadows: config.shadows,
        windParticles: config.windParticles,
        waterReflections: !config.disableWaterReflection && config.waterReflections,
        msaa: config.msaa
      }
    }
  }

  function syncCollectorEffectiveParams(dynamicScaleActive = lastDynamicScaleActive) {
    const resolved = resolveCurrentEffectiveParams()
    activeEffectiveSceneDetail = resolved.sceneDetail
    activeEffectiveEffects = resolved.effects
    metricsCollector.updateMeta({
      worldId: config.worldId,
      actualEngine: effectiveEngine,
      fallbackReason: fallbackReasonCode,
      gpuTier: lastGpuTier,
      qualityPreset: config.preset,
      basePreset: config.basePreset,
      sceneDetail: activeEffectiveSceneDetail,
      resolutionPreset: config.resolutionPreset,
      dynamicResolution: config.dynamicResolution,
      effects: { ...activeEffectiveEffects },
      effectiveFpsCap: config.fpsCap,
      dynamicScaleActive,
      restrictionReasons: buildRestrictionReasons(dynamicScaleActive)
    })
  }

  function isEngineFallbackTriggered(): boolean {
    if (lockedRenderEngine === 'webgl2') return false
    if (lockedRenderEngine === 'webgpu_compat') return effectiveEngine !== 'webgpu_compat'
    return effectiveEngine !== 'webgpu'
  }

  function emitRenderSummary(finalizeCollector: boolean) {
    if (summaryEmitted) return
    const live = metricsCollector.getLiveDiagnostics()
    if (live.totalFrames === 0 && !fallbackReasonCode && finalizeCollector) return
    syncCollectorEffectiveParams(lastDynamicScaleActive)
    const summary = finalizeCollector ? metricsCollector.finalize() : metricsCollector.buildSummary()
    summaryEmitted = true
    options.onEvent({
      type: 'render_summary',
      generation,
      summary
    })
  }

  function cancelPendingRebuild() {
    if (pendingRebuildTimer !== null) {
      clearScheduledTimeout(pendingRebuildTimer)
      pendingRebuildTimer = null
    }
  }

  function pruneContextLostWindow(currentMs: number) {
    const cutoff = currentMs - contextLostWindowMs
    while (contextLostTimestamps.length > 0 && contextLostTimestamps[0] < cutoff) {
      contextLostTimestamps.shift()
    }
  }

  const uninstallGlslMonitor = installGlslMonitor(message => {
    if (disposed) return
    glslErrors += 1
    const summary = extractGlslErrorFirstLine(message) || message.slice(0, 240)
    lastGlslError = summary
    options.onEvent({ type: 'error', code: 'GLSL_ERROR', message: summary })
  })

  let activeEngineControls: {
    setTargetFps(fps: number): void
    resetDynamicTimers(): void
    setDynamicResolution(enabled: boolean): void
  } | null = null

  function invokeEngineControl(fn: (controls: NonNullable<typeof activeEngineControls>) => void) {
    const controls = activeEngineControls
    if (!controls) return
    try {
      fn(controls)
    } catch {
      // Never allow an engine runtime-control callback error to truncate pause/pacer/posePipe updates.
    }
  }

  function attachEngineControls(
    myGen: number,
    isTerminated: () => boolean,
    controls: NonNullable<typeof activeEngineControls>
  ) {
    if (disposed || myGen !== generation || isTerminated()) return
    activeEngineControls = controls
    // P1-05: Immediately replay latest host fpsCap, dynamicResolution, and pause/hidden state on late registration.
    invokeEngineControl(c => {
      c.setTargetFps(config.fpsCap)
      c.setDynamicResolution(config.dynamicResolution)
      if (paused || (typeof document !== 'undefined' && document.hidden)) {
        c.resetDynamicTimers()
      }
    })
  }

  function currentActiveCapabilities() {
    if (recovery === 'webgl2-low') {
      return {
        shadowsSupported: false,
        windParticlesSupported: true,
        waterReflectionsSupported: false,
        msaaSupported: false
      }
    }
    return inferEngineCapabilities(lockedRenderEngine, effectiveEngine, undefined, true)
  }

  function emitReady(gen: number, stageTimingsMs?: StageTimingMap, startupMs?: number) {
    syncCollectorEffectiveParams(lastDynamicScaleActive)
    const caps = currentActiveCapabilities()
    const msg: Extract<OutboundMessage, { type: 'ready' }> = {
      type: 'ready',
      generation: gen,
      gatesV1: true,
      worldId: config.worldId,
      tier: config.tier,
      renderer: rendererName,
      availableWorlds: catalog.list() ?? AVAILABLE_MOBILE_WORLDS,
      requestedEngine: lockedRenderEngine,
      effectiveEngine,
      engineFallbackTriggered: isEngineFallbackTriggered(),
      engineCapabilities: caps,
      fallbackReason: fallbackReasonCode,
      gpuTier: lastGpuTier,
      actualBufferWidth: activeCanvas?.width || undefined,
      actualBufferHeight: activeCanvas?.height || undefined,
      effectiveFpsCap: config.fpsCap,
      restrictionReasons: buildRestrictionReasons(lastDynamicScaleActive),
      ...(startupMs !== undefined ? { startupMs } : {}),
      ...(stageTimingsMs && Object.keys(stageTimingsMs).length > 0 ? { stageTimingsMs } : {})
    }
    lastReadyMessage = msg
    options.onEvent(msg)
  }

  function teardownCurrentInstance() {
    const disposeScene = activeDispose
    activeDispose = null
    if (disposeScene) {
      try {
        disposeScene()
      } catch {
        // Best-effort cleanup during context loss or teardown.
      }
    }
    const oldCanvas = activeCanvas
    activeCanvas = null
    if (oldCanvas && oldCanvas.parentNode) {
      oldCanvas.parentNode.removeChild(oldCanvas)
    }
  }

  async function mountFreshCanvas(reason: MountReason, startedAtMs: number): Promise<void> {
    if (disposed) return
    cancelPendingRebuild()
    const myGen = ++generation
    ready = false
    lastReadyMessage = null
    if (reason !== 'initial') {
      options.onEvent({ type: 'rebuilding', generation: myGen, reason })
    }
    const progressTracker: LoadingProgressTracker = createLoadingProgressTracker(myGen, startedAtMs, now)
    let engineStageTimings: StageTimingMap | undefined
    let engineTotalMs: number | undefined
    const emitStage = (stage: LoadingStageId, stageProgress: number, labelZh?: string) => {
      if (disposed || myGen !== generation) return
      options.onEvent(progressTracker.report(stage, stageProgress, labelZh, now()))
    }
    emitStage('boot', 0.4, reason === 'initial' ? '正在初始化 3D 视口…' : '正在重新准备 3D 场景…')

    // Each backend owns a distinct canvas. A late device callback cannot replace a newer world.
    teardownCurrentInstance()
    let terminated = false
    function terminal(code: 'CONTEXT_LOST_LIMIT' | 'SCENE_FAILURE' | 'VIEWPORT_MOUNT_ERROR', message: string) {
      if (disposed || myGen !== generation || terminated) return
      // 先撤销旧实例。即使宿主尚未切到轻量档，迟到的回调也不能重新宣布就绪。
      terminated = true
      ready = false
      lastReadyMessage = null
      cancelPendingRebuild()
      teardownCurrentInstance()
      options.onEvent({
        type: 'error',
        generation: myGen,
        terminal: true,
        code,
        worldId: config.worldId,
        tier: config.tier,
        message
      })
    }

    try {
      const loadedWorld = await catalog.load(config.worldId)
      if (disposed || myGen !== generation) return
      const gpuAllowedByEngine = lockedRenderEngine !== 'webgl2'
      const gpu =
        gpuAllowedByEngine && !webGpuFallback && supportsGpuRide(loadedWorld.route)
          ? options.webGpu
          : undefined
      if (gpuAllowedByEngine && !gpu && !options.webGpu && !fallbackRestriction && supportsGpuRide(loadedWorld.route)) {
        fallbackReasonCode = 'NO_HW_ADAPTER'
        fallbackRestriction = 'NO_HW_ADAPTER'
      }
      const engine = gpu ? undefined : await loadEngine()
      if (disposed || myGen !== generation) return

      if (import.meta.env.CYCLESTOP_PACK_MODE !== 'demo' && loadedWorld.world.id === coastalWorld) {
        await prepareLaoshan()
        if (disposed || myGen !== generation) return
      }

      currentWorld = loadedWorld
      const resolve = createMobileRouteResolver(loadedWorld)
      posePipe.setRoute(loadedWorld.route, resolve, loadedWorld.pairedRoute, options.distanceScenery)
      peerStore.setActiveRouteId(loadedWorld.route.routeId)

      const canvas = createCanvas()
      options.container.appendChild(canvas)
      activeCanvas = canvas

      const preserveMotion = activeMotion && activeMotion.worldId === loadedWorld.world.id
      const motionBox = {
        current: preserveMotion ? activeMotion!.current : initialMotion(loadedWorld.route.segmentStartMeters)
      }

      const common = {
        distanceScenery: options.distanceScenery,
        gatePlan: readGatePlan,
        gateStep: readGateStep,
        store: { readLatest: () => {
          const frame = posePipe.readLatest()
          if (frame) {
            const reverse = options.distanceScenery && motionBox.current.scenic?.reversed
            peerStore.setActiveRouteId(reverse ? loadedWorld.pairedRoute?.routeId ?? null : frame.snapshot.virtual_kinematics?.route_id ?? null)
          }
          return frame
        } },
        currentRoute: resolve,
        peerStore,
        quality: config.quality,
        hudBottomInsetFraction: () => hudBottomInset,
        route: loadedWorld.route,
        pairedRoute: loadedWorld.pairedRoute,
        motion: motionBox,
        camera: () => config.cameraMode,
        weightKg: () => 70,
        stats: (sceneStats: SceneStats) => {
          if (disposed || myGen !== generation || terminated || !ready) return
          if (!gpu && sceneStats.webgl) rendererName = sceneStats.webgl
          if (sceneStats.effectiveEngine) effectiveEngine = sceneStats.effectiveEngine
          if (sceneStats.gpuTier) lastGpuTier = sceneStats.gpuTier
          const caps = currentActiveCapabilities()
          const dynActive = Boolean(sceneStats.dynamicScaleActive)
          lastDynamicScaleActive = dynActive
          const reasons = buildRestrictionReasons(dynActive)
          const liveDiag = metricsCollector.getLiveDiagnostics()
          options.onEvent({
            type: 'stats',
            generation: myGen,
            fps: Number(sceneStats.fps.toFixed(1)),
            frameTimeMs: Number(sceneStats.frameTimeMs.toFixed(2)),
            drawCalls: sceneStats.drawCalls,
            triangles: sceneStats.triangles,
            worldId: config.worldId,
            tier: config.tier,
            rebuildCount,
            glslErrors,
            ...(lastGlslError ? { lastGlslError } : {}),
            requestedEngine: lockedRenderEngine,
            effectiveEngine,
            engineFallbackTriggered: isEngineFallbackTriggered(),
            engineCapabilities: caps,
            fallbackReason: fallbackReasonCode,
            gpuTier: lastGpuTier,
            targetBufferWidth: sceneStats.targetBufferWidth,
            targetBufferHeight: sceneStats.targetBufferHeight,
            actualBufferWidth: sceneStats.actualBufferWidth ?? (canvas.width || undefined),
            actualBufferHeight: sceneStats.actualBufferHeight ?? (canvas.height || undefined),
            effectiveFpsCap: config.fpsCap,
            p95FrameMs: liveDiag.p95FrameMs ?? Math.round(sceneStats.p95FrameTimeMs),
            longFrameCountOver100ms: sceneStats.longFrameCountOver100ms ?? liveDiag.longFrameCountOver100ms,
            dynamicScaleActive: dynActive,
            restrictionReasons: reasons
          })
        },
        ready: () => {
          if (disposed || myGen !== generation || terminated) return
          if (ready) return
          if (rendererName === 'WebGL2') {
            rendererName = readRendererString(canvas)
            lastGpuTier = sanitizeGpuTier({ renderer: rendererName })
          }
          emitStage('first_frame', 1, '首帧画面已就绪')
          const finalized = progressTracker.finalizeTimings(now())
          const mergedTimings: StageTimingMap = {
            ...finalized.stageTimingsMs,
            ...(engineStageTimings ?? {})
          }
          const totalStartupMs = engineTotalMs ?? finalized.totalMs
          ready = true
          if (reason === 'context_lost' || reason === 'host_rebuild') {
            rebuildCount += 1
            options.onEvent({
              type: 'context_rebuilt',
              generation: myGen,
              rebuildCount,
              elapsedMs: Math.max(0, Math.round(now() - startedAtMs))
            })
          }
          emitReady(myGen, mergedTimings, totalStartupMs)
        }
      }
      if (gpu) {
        const abort = new AbortController()
        const { signal } = abort
        const featureLevel =
          recovery === 'compatibility' || lockedRenderEngine === 'webgpu_compat'
            ? 'compatibility'
            : gpu.featureLevel
        rendererName = featureLevel === 'compatibility' ? 'WebGPU Compatibility' : 'WebGPU'
        effectiveEngine = featureLevel === 'compatibility' ? 'webgpu_compat' : 'webgpu'
        const fail = (error: unknown) => {
          if (disposed || myGen !== generation || terminated || signal.aborted) return
          const wasReady = ready
          recovery = recoverRide(error, canvas, featureLevel === 'compatibility')
          const classified = classifyMobileFallback(error)
          fallbackReasonCode = classified.code
          fallbackRestriction = classified.restriction
          if (recovery !== 'compatibility') {
            webGpuFallback = (error instanceof Error ? error.message : String(error)).slice(0, 240) || 'WebGPU unavailable'
          }
          metricsCollector.recordBackendTransition(
            recovery === 'compatibility' ? 'webgpu_compat' : 'webgl2',
            classified.code
          )
          // 每次恢复都更换画布并沿用最后姿态。同一世界最多一次受限设备重试。
          void mountFreshCanvas(wasReady ? 'webgpu_fallback' : reason, startedAtMs)
        }
        const startup = watchSceneStartup(signal, () => fail(new Error('WebGPU 首帧超时')),
          () => paused, scheduleTimeout, clearScheduledTimeout)
        watchStartup = startup.update
        activeDispose = () => {
          watchStartup = undefined
          activeEngineControls = null
          activeMotion = { worldId: loadedWorld.world.id, current: motionBox.current }
          abort.abort()
        }
        void (async () => {
          const run = await gpu.load()
          if (disposed || myGen !== generation || terminated || signal.aborted) return
          return run(canvas, {
            ...common,
            signal,
            fail,
            featureLevel,
            coastRestore: config.laoshanCoastRestore,
            laoshanSummer: config.laoshanSummer,
            sayramSeason: config.sayramSeason,
            spring: resolveLongjingSpringMode(loadedWorld.route, config.longjingSpring),
            workout: !!options.distanceScenery,
            windParticles: config.windParticles,
            antialias: config.msaa,
            maxShadowMapSize: config.shadows ? config.shadowMapCap : 0,
            maxPixels: config.maxPixels,
            maxDpr: config.dprCap,
            dynamicResolution: config.dynamicResolution,
            targetFps: config.fpsCap,
            isPaused: () => paused,
            onRuntimeControls: controls => attachEngineControls(myGen, () => terminated, controls),
            disableWaterReflection: config.disableWaterReflection,
            riderAppearance: config.riderAppearance,
            riderPack: config.riderPack,
            renderMetrics: metricsCollector,
            exactDistance: () => false,
            pacerSeed: () => undefined,
            mobile: {
              maxPixels: config.maxPixels,
              maxDpr: config.dprCap,
              shadowMapCap: config.shadows ? config.shadowMapCap : 0,
              shouldRenderFrame: frameNow => framePacer.shouldRender(frameNow),
              onFrame: gpu.onFrame && ((at, calls, triangles, meters) => {
                if (!signal.aborted && myGen === generation && !terminated) gpu.onFrame?.(at, calls, triangles, meters)
              })
            },
            onLoadingStage(stage, stageProgress, labelZh) {
              if (signal.aborted || myGen !== generation || terminated) return
              emitStage(stage, stageProgress, labelZh)
            },
            onStageTimings(timings, totalMs) {
              if (signal.aborted || myGen !== generation || terminated) return
              engineStageTimings = timings
              engineTotalMs = totalMs
            },
            status(message) {
              if (signal.aborted || myGen !== generation || terminated) return
              gpu.onStatus?.(message)
              if (message) {
                options.onEvent(progressTracker.reportLegacy(message, now()))
              } else {
                startup.stop()
                const isCompat =
                  canvas.dataset?.compatibilityMode === 'true' ||
                  canvas.dataset?.restrictedProfile === 'true'
                effectiveEngine = isCompat ? 'webgpu_compat' : 'webgpu'
                rendererName = isCompat ? 'WebGPU Compatibility' : 'WebGPU'
                lastGpuTier = sanitizeGpuTier({
                  vendor: canvas.dataset?.vendor,
                  architecture: canvas.dataset?.architecture,
                  compatibilityMode: isCompat
                })
                lastDynamicScaleActive = false
                syncCollectorEffectiveParams(false)
                common.ready()
              }
            }
          })
        })().catch(fail)
        return
      }
      if (!engine) throw new Error('缺少移动端 3D 引擎')
      emitStage('world_and_rider', 0.3, '正在构建 WebGL2 骑行场景…')
      rendererName = 'WebGL2'
      effectiveEngine = 'webgl2'
      lastDynamicScaleActive = false
      syncCollectorEffectiveParams(false)
      const fallback = new AbortController()
      const minimum = recovery === 'webgl2-low' ? MOBILE_TIER_PROFILES[1] : undefined
      let deadline: ReturnType<typeof watchSceneStartup> | undefined
      const stopEngine = engine.startThreeScene(canvas, {
        ...common,
        ready() {
          deadline?.stop()
          common.ready()
        },
        quality: minimum?.quality ?? config.quality,
        maxShadowMapSize: minimum ? 0 : (config.shadows ? config.shadowMapCap : 0),
        maxDpr: Math.min(config.dprCap, minimum?.dprCap ?? Infinity),
        maxPixels: Math.min(config.maxPixels, minimum?.maxPixels ?? Infinity),
        disableWaterReflection: minimum?.disableWaterReflection ?? config.disableWaterReflection,
        antialias: minimum ? false : config.msaa,
        coastRestore: config.laoshanCoastRestore,
        laoshanSummer: config.laoshanSummer,
        windParticles: config.windParticles,
        dynamicResolution: config.dynamicResolution,
        targetFps: config.fpsCap,
        isPaused: () => paused,
        onRuntimeControls: controls => attachEngineControls(myGen, () => terminated, controls),
        renderMetrics: metricsCollector,
        shouldRenderFrame: frameNow => framePacer.shouldRender(frameNow),
        forceContextLossOnDispose: true,
        hostAppearance: config.riderAppearance,
        riderPack: config.riderPack,
        bikeAsset: engine.defaultBikeAsset,
        bikeFit: engine.defaultBikeFit,
        nextStage: () => undefined,
        failure: reasonText => {
          if (disposed || myGen !== generation || terminated) return
          if (reasonText === 'webglcontextlost') {
            if (suppressingSimulatedLoss) return
            ready = false
            lastReadyMessage = null
            const lostAt = now()
            pruneContextLostWindow(lostAt)
            rebuildAttempt += 1
            const reachedLimit = contextLostTimestamps.length >= contextLostMaxRebuilds
            options.onEvent({
              type: 'context_lost',
              generation: myGen,
              rebuildAttempt,
              terminal: reachedLimit
            })
            if (reachedLimit) {
              terminal(
                'CONTEXT_LOST_LIMIT',
                `WebGL 在 ${Math.round(contextLostWindowMs / 1000)} 秒内丢失上下文 ${contextLostTimestamps.length + 1} 次，停止自动重建`
              )
              return
            }
            const attemptIndex = contextLostTimestamps.length
            const delayMs =
              contextLostBackoffMs[Math.min(attemptIndex, contextLostBackoffMs.length - 1)] ?? 0
            contextLostTimestamps.push(lostAt)
            cancelPendingRebuild()
            const triggerRebuild = () => {
              pendingRebuildTimer = null
              if (!disposed && myGen === generation && !terminated) {
                void mountFreshCanvas('context_lost', lostAt)
              }
            }
            if (delayMs <= 0) {
              scheduleMicrotask(triggerRebuild)
            } else {
              pendingRebuildTimer = scheduleTimeout(triggerRebuild, delayMs)
            }
            return
          }
          terminal('SCENE_FAILURE', reasonText)
        }
      })

      if (disposed || myGen !== generation || terminated) { stopEngine(); return }
      rendererName = readRendererString(canvas)
      activeDispose = () => {
        fallback.abort()
        watchStartup = undefined
        activeEngineControls = null
        activeMotion = { worldId: loadedWorld.world.id, current: motionBox.current }
        stopEngine()
      }
      if (!ready) {
        // 部分旧 WebView 的 WebGL2 首帧需要更长时间，超时后仍须交还原生仪表。
        deadline = watchSceneStartup(fallback.signal, () => terminal('SCENE_FAILURE', 'WebGL2 首帧超时'),
          () => paused, scheduleTimeout, clearScheduledTimeout, 120_000)
        watchStartup = deadline.update
      }
    } catch (error) {
      terminal('VIEWPORT_MOUNT_ERROR', error instanceof Error ? error.message : String(error))
    }
  }

  return {
    async start(): Promise<void> {
      if (disposed) return
      await mountFreshCanvas('initial', now())
    },

    pushPose(pose: PoseMessage): boolean {
      if (disposed) return false
      return posePipe.pushPose(pose)
    },

    pushRawPose(
      seq: number,
      speedMps: number,
      powerW: number,
      cadenceRpm: number,
      gradePct: number,
      distanceM: number,
      routeS: number | null | undefined,
      elapsedSec: number,
      tsMs: number,
      segmentId?: string,
      turnaroundProgress?: number | null
    ): boolean {
      if (disposed) return false
      return posePipe.pushRawPose(
        seq,
        speedMps,
        powerW,
        cadenceRpm,
        gradePct,
        distanceM,
        routeS,
        elapsedSec,
        tsMs,
        segmentId,
        turnaroundProgress
      )
    },

    setFpsCap(fps: number): void {
      if (disposed || !Number.isFinite(fps)) return
      config = resolveViewportConfig(config, { fpsCap: fps })
      framePacer.setFpsCap(config.fpsCap)
      invokeEngineControl(c => c.setTargetFps(config.fpsCap))
    },

    setHudBottomInset(fraction: number): void {
      if (disposed || !Number.isFinite(fraction)) return
      hudBottomInset = Math.max(0, Math.min(0.36, fraction))
    },

    updateSquadPeers(message: SquadPeersMessage): void {
      if (disposed) return
      peerStore.update(message)
    },

    updateGatePlan(plan: GatePlanMessage): boolean {
      if (disposed) return false
      if (activeGateEpoch !== plan.sessionEpoch) {
        activeGateEpoch = plan.sessionEpoch
        lastGatePlanSeq = -1
        lastGateStepSeq = -1
        activeGatePlan = null
        activeGateStep = null
      }
      if (plan.seq <= lastGatePlanSeq) return false
      lastGatePlanSeq = plan.seq
      activeGatePlan = plan
      return true
    },

    updateGateStep(step: GateStepMessage): boolean {
      if (disposed) return false
      if (activeGateEpoch !== step.sessionEpoch) {
        activeGateEpoch = step.sessionEpoch
        lastGatePlanSeq = -1
        lastGateStepSeq = -1
        activeGatePlan = null
        activeGateStep = null
      }
      if (step.seq <= lastGateStepSeq) return false
      lastGateStepSeq = step.seq
      activeGateStep = step
      gateStepReceivedAtMs = now()
      return true
    },

    async updateConfig(patch: Partial<Omit<ConfigMessage, 'type'>>): Promise<void> {
      if (disposed) return
      if (patch.worldId !== undefined && !catalog.has(patch.worldId)) {
        options.onEvent({
          type: 'error',
          code: 'UNKNOWN_WORLD_ID',
          message: `Unknown worldId: ${patch.worldId}`
        })
        return
      }
      const previous = config
      // Lock renderEngine for the lifetime of the active ride ("下次骑行生效")
      const sanitizedPatch = generation > 0 ? { ...patch, renderEngine: lockedRenderEngine } : patch
      config = resolveViewportConfig(previous, sanitizedPatch)
      framePacer.setFpsCap(config.fpsCap)
      invokeEngineControl(c => {
        c.setTargetFps(config.fpsCap)
        c.setDynamicResolution(config.dynamicResolution)
      })
      syncCollectorEffectiveParams(lastDynamicScaleActive)

      const laoshanWeatherChanged =
        import.meta.env.CYCLESTOP_PACK_MODE !== 'demo' &&
        config.worldId === coastalWorld &&
        ((previous.laoshanCoastRestore ?? true) !== (config.laoshanCoastRestore ?? true) ||
          (previous.laoshanSummer ?? 'sunny') !== (config.laoshanSummer ?? 'sunny'))
      const longjingWeatherChanged =
        import.meta.env.CYCLESTOP_PACK_MODE !== 'demo' &&
        config.worldId === defaultWorld &&
        (previous.longjingSpring ?? 'clear') !== (config.longjingSpring ?? 'clear')

      const requiresCanvasRebuild =
        previous.worldId !== config.worldId ||
        previous.tier !== config.tier ||
        previous.quality !== config.quality ||
        previous.dprCap !== config.dprCap ||
        previous.maxPixels !== config.maxPixels ||
        previous.shadowMapCap !== config.shadowMapCap ||
        previous.disableWaterReflection !== config.disableWaterReflection ||
        previous.shadows !== config.shadows ||
        previous.windParticles !== config.windParticles ||
        previous.waterReflections !== config.waterReflections ||
        previous.msaa !== config.msaa ||
        laoshanWeatherChanged ||
        longjingWeatherChanged ||
        !riderAppearanceEqual(previous.riderAppearance, config.riderAppearance) ||
        !riderPackSelectionsEqual(previous.riderPack, config.riderPack)

      if (requiresCanvasRebuild) {
        if (previous.worldId !== config.worldId) {
          activeMotion = null
          posePipe.resetSession()
          activeGatePlan = null
          activeGateStep = null
          lastGatePlanSeq = -1
          lastGateStepSeq = -1
          // 错误只在当前世界内保持。更换世界后允许新着色器和资源重新申请设备。
          webGpuFallback = undefined
          recovery = undefined
          lastGlslError = ''
        }
        metricsCollector.suspend(2)
        options.onEvent({
          type: 'rebuilding',
          generation: generation + 1,
          reason: 'config_change'
        })
        await mountFreshCanvas('config_change', now())
      }
    },

    async handleControl(action: ControlAction, cameraMode?: CameraMode): Promise<void> {
      if (disposed) return
      if (action === 'setCamera') {
        if (cameraMode) {
          config = resolveViewportConfig(config, { cameraMode })
        }
        return
      }
      if (action === 'flushRenderSummary') {
        emitRenderSummary(false)
        return
      }
      if (action === 'pause') {
        paused = true
        metricsCollector.setPaused(true)
        invokeEngineControl(c => c.resetDynamicTimers())
        watchStartup?.()
        framePacer.setPaused(true)
        posePipe.setPaused(true)
        return
      }
      if (action === 'resume') {
        paused = false
        metricsCollector.setPaused(false)
        invokeEngineControl(c => c.resetDynamicTimers())
        watchStartup?.()
        posePipe.setPaused(false)
        framePacer.setPaused(false)
        return
      }
      if (action === 'rebuild') {
        contextLostTimestamps.length = 0
        lastGlslError = ''
        cancelPendingRebuild()
        await mountFreshCanvas('host_rebuild', now())
        return
      }
      if (PREVIEW_BUILD_ENABLED && action === 'simulateContextLoss') {
        const lostAt = now()
        const lostGen = generation
        rebuildAttempt += 1
        ready = false
        lastReadyMessage = null
        options.onEvent({
          type: 'context_lost',
          generation: lostGen,
          rebuildAttempt,
          terminal: false
        })
        suppressingSimulatedLoss = true
        try {
          const gl = rendererName.startsWith('WebGPU') ? null : activeCanvas?.getContext('webgl2')
          gl?.getExtension('WEBGL_lose_context')?.loseContext()
        } catch {
          // Safe fallback when WEBGL_lose_context is unavailable.
        } finally {
          suppressingSimulatedLoss = false
        }
        await mountFreshCanvas('context_lost', lostAt)
      }
    },

    getState(): ViewportStateSnapshot {
      return Object.freeze({
        config,
        paused,
        ready,
        generation,
        renderer: rendererName,
        ...(webGpuFallback ? { webGpuFallback } : {}),
        rebuildCount,
        rebuildAttempt,
        glslErrors,
        lastGlslError,
        hasActiveCanvas: activeCanvas !== null
      })
    },

    getLastReadyMessage(): Extract<OutboundMessage, { type: 'ready' }> | null {
      return lastReadyMessage
    },

    dispose(): void {
      if (disposed) return
      emitRenderSummary(true)
      disposed = true
      generation += 1
      ready = false
      lastReadyMessage = null
      cancelPendingRebuild()
      teardownCurrentInstance()
      uninstallGlslMonitor()
      peerStore.clear()
      currentWorld = null
    }
  }
}
