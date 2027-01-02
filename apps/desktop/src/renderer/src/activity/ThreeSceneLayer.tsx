import { memo, useEffect, useMemo, useRef, useState } from 'react'
import type {
  GraphicsPreferences,
  GraphicsRuntimeSnapshot,
  RiderAppearancePreference,
  RideRenderSummary,
  WorkoutDefinition
} from '../../../shared/contracts'
import {
  COMPAT_ENGINE_CAPABILITIES,
  FULL_ENGINE_CAPABILITIES,
  defaultGraphicsPreferences,
  defaultGraphicsRuntimeSnapshot,
  inferEngineCapabilities,
  normalizeRenderEngine,
  resolveEffectiveGraphicsForRide,
  type BaseGraphicsPreset,
  type RestrictionReason
} from '../../../shared/graphicsPreferences'
import { resolveRiderAppearancePreference } from '../../../shared/riderAppearance'
import {
  createLoadingProgressTracker,
  type LoadingStageId,
  type LoadingStatusMessage,
  type StageTimingMap
} from '../../../shared/loadingProtocol'
import { riderPackSelectionKey, type RiderPackSelection } from './cyclist/proceduralRiderAssembler'
import type { CanonicalSegmentDefinition } from '../../../shared/segmentContracts'
import type { SayramSeason } from '../../../shared/sceneWeather'
import { createFramePacer } from '../../../mobile-3d/framePacer'
import type { ActivityTelemetryStore } from './telemetryStore'
import type { SquadPeer, SquadPeerStore } from './squadPeerStore'
import type { QualityPreset } from './sceneLandscape'
import { RideRenderMetricsCollector } from './renderMetricsCollector'
import { watchSceneStartup } from './sceneStartup'
import type { CameraMode, SceneStats } from './threeSceneEngine'
import { fromCanonicalSegment, cyclekitRoute, type SceneRoute } from './routeModel'
import { initialMotion, workoutNextStage, type Motion } from './visualMotionModel'
import { resumeWorkoutScenery } from './workoutScenery'
import {
  resolveLongjingSpringMode,
  type LaoshanSummerMode,
  type LongjingSpringMode
} from './worldSceneRegistry'
import { prepareWorldOptionalAssets } from './sceneWorldHooks'
import { supportsGpuRide } from './webgpu/routes'
import { recoverRide, type RideRecovery } from './webgpu/recovery'
import { viewportLimits } from './webgpu/resolution'

const EMPTY_SQUAD_PEERS: readonly SquadPeer[] = Object.freeze([])

function classifyFallbackReason(error: unknown): {
  code: string
  restriction: RestrictionReason
} {
  const msg = (error instanceof Error ? error.message : String(error)).toLowerCase()
  if (msg.includes('未提供 webgpu') || msg.includes('no hardware') || msg.includes('无硬件') || msg.includes('adapter')) {
    return { code: 'NO_HW_ADAPTER', restriction: 'NO_HW_ADAPTER' }
  }
  if (msg.includes('超时') || msg.includes('timeout')) {
    return { code: 'STARTUP_TIMEOUT', restriction: 'ADAPTER_FALLBACK' }
  }
  if (msg.includes('丢失') || msg.includes('lost')) {
    return { code: 'DEVICE_LOST', restriction: 'ADAPTER_FALLBACK' }
  }
  return { code: 'DRAW_ERROR', restriction: 'ADAPTER_FALLBACK' }
}

function detectDesktopPlatform(): 'macos' | 'windows' {
  if (typeof navigator !== 'undefined' && /win/i.test(navigator.platform || navigator.userAgent)) {
    return 'windows'
  }
  return 'macos'
}

export function resolveDesktopLongjingSpringDetail(params: {
  hasGraphics: boolean
  basePreset: BaseGraphicsPreset
  override?: boolean
}): boolean | undefined {
  if (params.override !== undefined) return params.override
  return params.hasGraphics ? params.basePreset === 'high' : undefined
}

export type { CameraMode, QualityPreset, SceneStats }
export type ThreeSceneLayerProps = {
  store: Pick<ActivityTelemetryStore, 'readLatest'>
  peerStore?: SquadPeerStore
  weightKg: number
  cameraMode: CameraMode
  quality: QualityPreset
  graphics?: GraphicsPreferences
  resolvedAutoPreset?: BaseGraphicsPreset
  paused?: boolean
  exactDistance?: boolean
  hdriUrl?: string | null
  riderAppearance?: RiderAppearancePreference
  riderPack?: RiderPackSelection | null
  pacerAppearanceSeed?: number
  workout: WorkoutDefinition | null
  segment?: (CanonicalSegmentDefinition & { contentHash?: string }) | null
  pairedSegment?: ThreeSceneLayerProps['segment']
  laoshanCoastRestore?: boolean
  laoshanSummer?: LaoshanSummerMode | false
  longjingSpring?: LongjingSpringMode | false
  sayramSeason?: SayramSeason
  longjingSpringDetail?: boolean
  onFallbackTo2D(reason: string): void
  onStats?(stats: SceneStats): void
  onRuntimeGraphicsUpdate?(patch: Partial<GraphicsRuntimeSnapshot>): void
  onRideRenderSummary?(summary: RideRenderSummary): void
  onLoadingStatus?(status: LoadingStatusMessage): void
  onStageTimings?(timings: StageTimingMap, totalMs: number): void
  onReady?(): void
}

export const ThreeSceneLayer = memo(function ThreeSceneLayer(props: ThreeSceneLayerProps) {
  const { quality, hdriUrl, riderAppearance, riderPack, paused } = props
  const { segment, pairedSegment, workout } = props
  const resolvedAutoPreset: BaseGraphicsPreset = props.resolvedAutoPreset ?? 'high'
  const resolvedAppearance = useMemo(() => resolveRiderAppearancePreference(riderAppearance), [riderAppearance])
  const appearanceKey = `${resolvedAppearance.bodyProfileId}:${resolvedAppearance.kitId}:${resolvedAppearance.helmetId}:${resolvedAppearance.shoeId}:${resolvedAppearance.lensId}:${resolvedAppearance.sockTone}:${resolvedAppearance.bikeModelId}`
  const riderPackKey = riderPackSelectionKey(riderPack)

  // P1-03: Lock ALL expensive session rendering parameters at mount ("下次骑行生效") so toggling
  // presets/effects/resolution/engine in the in-ride drawer or settings modal NEVER destroys/rebuilds the 3D context.
  const initialGraphics = props.graphics ?? defaultGraphicsPreferences(resolvedAutoPreset)
  const lockedSessionGraphicsRef = useRef<GraphicsPreferences>({
    ...initialGraphics,
    renderEngine: normalizeRenderEngine(initialGraphics.renderEngine)
  })
  const lockedQualityRef = useRef<QualityPreset>(quality)

  // Sort by stable identity so the same two route objects survive a React prop flip.
  const reversed = Boolean(segment && pairedSegment && segment.id > pairedSegment.id)
  const first = reversed ? pairedSegment : segment
  const second = reversed ? segment : pairedSegment
  const firstRoute = useMemo(() => first ? fromCanonicalSegment(first) : cyclekitRoute, [first])
  const secondRoute = useMemo(() => second ? fromCanonicalSegment(second) : null, [second])
  const routeKey = segment ? `${segment.id}:${segment.revision}:${segment.contentHash ?? ''}` : 'alpine-lakeside'
  const activeRoute = reversed && secondRoute ? secondRoute : firstRoute
  const sceneKey = !workout && !activeRoute.closedLoop && activeRoute.world ? activeRoute.world.route.routeId : routeKey
  const route = useRef((_segmentId?: string): SceneRoute => activeRoute)
  route.current = segmentId => segmentId && segmentId === second?.id && secondRoute ? secondRoute
    : segmentId && segmentId === first?.id ? firstRoute : activeRoute
  const canvas = useRef<HTMLCanvasElement>(null)
  const motion = useRef<{ routeKey: string; current: Motion } | null>(null)
  const latest = useRef(props)
  latest.current = props

  const [loading, setLoading] = useState('')
  const [recovery, setRecovery] = useState<{ key: string; mode: RideRecovery; reason?: RestrictionReason } | null>(null)
  const loadGenRef = useRef(0)
  const mode = recovery?.key === sceneKey ? recovery.mode : undefined
  const fallbackRestriction = recovery?.key === sceneKey ? recovery.reason : undefined

  const lockedGraphics = lockedSessionGraphicsRef.current
  const requestedEngine = lockedGraphics.renderEngine
  const routeSupportsGpu = supportsGpuRide(firstRoute) && (!secondRoute || supportsGpuRide(secondRoute))
  const restricted = mode === 'compatibility' || requestedEngine === 'webgpu_compat'
  const useGpu =
    requestedEngine !== 'webgl2' &&
    (!mode || mode === 'compatibility') &&
    routeSupportsGpu
  const backend = useGpu ? 'webgpu' : 'webgl2'

  const ridePlan = useMemo(() => {
    const vw = typeof window !== 'undefined' ? window.innerWidth || 1440 : 1440
    const vh = typeof window !== 'undefined' ? window.innerHeight || 900 : 900
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1
    const rawHostHz =
      typeof window !== 'undefined' && typeof (window.screen as Screen & { refreshRate?: number })?.refreshRate === 'number'
        ? (window.screen as Screen & { refreshRate?: number }).refreshRate
        : undefined
    const hostRefreshCapHz =
      rawHostHz && Number.isFinite(rawHostHz) && rawHostHz >= 24 ? Math.round(rawHostHz) : undefined
    const activeCaps =
      mode === 'webgl2-low'
        ? { shadowsSupported: false, windParticlesSupported: true, waterReflectionsSupported: false, msaaSupported: false }
        : useGpu && restricted
          ? { ...COMPAT_ENGINE_CAPABILITIES }
          : { ...FULL_ENGINE_CAPABILITIES }
    return resolveEffectiveGraphicsForRide({
      graphics: lockedGraphics,
      runtime: {
        ...defaultGraphicsRuntimeSnapshot(resolvedAutoPreset),
        sessionActive: true,
        snapshotType: 'live',
        effectiveEngine: useGpu ? (restricted ? 'webgpu_compat' : 'webgpu') : 'webgl2',
        engineCapabilities: activeCaps
      },
      viewportWidth: vw,
      viewportHeight: vh,
      devicePixelRatio: dpr,
      platform: 'desktop',
      hostMaxRefreshHz: hostRefreshCapHz
    })
  }, [lockedGraphics, resolvedAutoPreset, useGpu, restricted, mode])

  // P1-02: Single session framePacer synced with paused, visibility, and effectiveFpsCap (including auto -> 60 FPS cap).
  const pacerRef = useRef<ReturnType<typeof createFramePacer> | null>(null)
  if (!pacerRef.current) {
    pacerRef.current = createFramePacer(ridePlan.effectiveFpsCap, Boolean(paused))
  }
  const engineControlsRef = useRef<{
    setTargetFps(fps: number): void
    resetDynamicTimers(): void
    setDynamicResolution(enabled: boolean): void
  } | null>(null)

  const collectorRef = useRef<RideRenderMetricsCollector | null>(null)
  const summarySentRef = useRef(false)
  if (!collectorRef.current) {
    collectorRef.current = new RideRenderMetricsCollector({
      requestedEngine,
      actualEngine: useGpu ? (restricted ? 'webgpu_compat' : 'webgpu') : 'webgl2',
      fallbackReason: null,
      qualityPreset: lockedGraphics.preset,
      basePreset: ridePlan.basePreset,
      sceneDetail: ridePlan.effectiveSceneDetail,
      resolutionPreset: lockedGraphics.resolutionPreset,
      dynamicResolution: ridePlan.dynamicResolution,
      effects: ridePlan.effectiveEffects,
      worldId: sceneKey,
      platform: detectDesktopPlatform(),
      targetBufferWidth: ridePlan.targetBufferWidth,
      targetBufferHeight: ridePlan.targetBufferHeight,
      effectiveFpsCap: ridePlan.effectiveFpsCap,
      restrictionReasons: ridePlan.restrictionReasons
    })
  }

  useEffect(() => {
    const isPausedNow = Boolean(paused)
    pacerRef.current?.setPaused(isPausedNow)
    collectorRef.current?.setPaused(isPausedNow)
    try {
      engineControlsRef.current?.resetDynamicTimers()
    } catch {
      // Never allow an engine callback error to interrupt pause state propagation.
    }
  }, [paused])

  useEffect(() => {
    pacerRef.current?.setFpsCap(ridePlan.effectiveFpsCap)
    engineControlsRef.current?.setTargetFps(ridePlan.effectiveFpsCap)
    collectorRef.current?.updateMeta({
      actualEngine: useGpu ? (restricted ? 'webgpu_compat' : 'webgpu') : 'webgl2',
      qualityPreset: lockedGraphics.preset,
      basePreset: ridePlan.basePreset,
      sceneDetail: ridePlan.effectiveSceneDetail,
      resolutionPreset: lockedGraphics.resolutionPreset,
      dynamicResolution: ridePlan.dynamicResolution,
      effects: ridePlan.effectiveEffects,
      worldId: sceneKey,
      targetBufferWidth: ridePlan.targetBufferWidth,
      targetBufferHeight: ridePlan.targetBufferHeight,
      effectiveFpsCap: ridePlan.effectiveFpsCap,
      restrictionReasons: ridePlan.restrictionReasons
    })
  }, [ridePlan, useGpu, restricted, lockedGraphics, sceneKey])

  useEffect(() => {
    return () => {
      if (summarySentRef.current) return
      const collector = collectorRef.current
      if (!collector) return
      summarySentRef.current = true
      const summary = collector.finalize()
      latest.current.onRideRenderSummary?.(summary)
    }
  }, [])

  const effectiveQualityForScene: QualityPreset = props.graphics ? ridePlan.effectiveQuality : lockedQualityRef.current

  useEffect(() => {
    const surface = canvas.current
    if (!surface) return
    const controller = new AbortController()
    const { signal } = controller
    const collector = collectorRef.current!
    const pacer = pacerRef.current!
    pacer.setFpsCap(ridePlan.effectiveFpsCap)
    pacer.setPaused(Boolean(latest.current.paused))
    let dispose: (() => void) | undefined

    const baseRestrictions: RestrictionReason[] = [...ridePlan.restrictionReasons]
    if (fallbackRestriction && !baseRestrictions.includes(fallbackRestriction)) {
      baseRestrictions.push(fallbackRestriction)
    }
    const engineFallbackTriggered =
      (requestedEngine === 'auto' && !useGpu && routeSupportsGpu) ||
      (requestedEngine === 'auto' && mode === 'compatibility') ||
      (requestedEngine === 'webgpu_compat' && !useGpu)

    const activeCapabilities = (actualEngine: string) => {
      if (mode === 'webgl2-low') {
        return {
          shadowsSupported: false,
          windParticlesSupported: true,
          waterReflectionsSupported: false,
          msaaSupported: false
        }
      }
      return inferEngineCapabilities(requestedEngine, actualEngine, undefined, true)
    }

    const reportRuntime = (stats?: SceneStats) => {
      const actualEngine = stats?.effectiveEngine ?? (useGpu ? (restricted ? 'webgpu_compat' : 'webgpu') : 'webgl2')
      const caps = activeCapabilities(actualEngine)
      const restrictions = [...baseRestrictions]
      if (stats?.dynamicScaleActive && !restrictions.includes('DYNAMIC_RES_DOWNSCALE')) {
        restrictions.push('DYNAMIC_RES_DOWNSCALE')
      }
      if (actualEngine === 'webgpu_compat' && !restrictions.includes('COMPAT_FEATURE_CAP')) {
        restrictions.push('COMPAT_FEATURE_CAP')
      }
      const liveDiag = collector.getLiveDiagnostics()
      latest.current.onRuntimeGraphicsUpdate?.({
        sessionActive: true,
        snapshotType: 'live',
        sampledAt: new Date().toISOString(),
        resolvedAutoPreset,
        requestedEngine,
        effectiveEngine: actualEngine,
        engineFallbackTriggered,
        engineCapabilities: caps,
        targetBufferWidth: stats?.targetBufferWidth ?? ridePlan.targetBufferWidth,
        targetBufferHeight: stats?.targetBufferHeight ?? ridePlan.targetBufferHeight,
        actualBufferWidth: stats?.actualBufferWidth ?? (surface.width || ridePlan.targetBufferWidth),
        actualBufferHeight: stats?.actualBufferHeight ?? (surface.height || ridePlan.targetBufferHeight),
        effectiveFpsCap: ridePlan.effectiveFpsCap,
        measuredFps: stats ? Math.round(stats.fps * 10) / 10 : null,
        p95FrameMs: liveDiag.p95FrameMs ?? (stats ? Math.round(stats.p95FrameTimeMs) : null),
        longFrameCountOver100ms: stats?.longFrameCountOver100ms ?? liveDiag.longFrameCountOver100ms,
        restrictionReasons: restrictions,
        dynamicScaleActive: Boolean(stats?.dynamicScaleActive)
      })
    }

    // 开场动画可能先结束。场景仍在准备时保留骑行 HUD 和操作区。
    const generation = ++loadGenRef.current
    const progressTracker = createLoadingProgressTracker(generation, performance.now())
    let reportedStageTimings = false
    const reportLoadingStage = (stage: LoadingStageId, stageProgress: number, labelZh?: string) => {
      if (signal.aborted) return
      const msg = progressTracker.report(stage, stageProgress, labelZh)
      setLoading(msg.labelZh)
      latest.current.onLoadingStatus?.(msg)
    }
    const reportLegacyLoading = (message: string) => {
      if (signal.aborted) return
      const msg = progressTracker.reportLegacy(message)
      setLoading(msg.labelZh)
      latest.current.onLoadingStatus?.(msg)
    }
    reportLoadingStage('boot', 0.35, mode ? '正在恢复 3D 画面…' : useGpu ? '正在准备 WebGPU 场景…' : '正在准备 3D 场景…')
    const saved = motion.current?.routeKey === sceneKey ? motion.current.current : null
    const state = { current: saved ?? (workout && segment && supportsGpuRide(activeRoute)
      ? resumeWorkoutScenery(segment, pairedSegment, latest.current.store.readLatest())
      : initialMotion()) }
    const fail = (error: unknown) => {
      if (signal.aborted) return
      surface.dataset.ready = 'false'
      controller.abort()
      const reason = error instanceof Error ? error.message : String(error)
      if (useGpu) {
        const next = recoverRide(error, surface, restricted)
        const classified = classifyFallbackReason(error)
        collector.recordBackendTransition(
          next === 'compatibility' ? 'webgpu_compat' : 'webgl2',
          classified.code
        )
        console.warn('正在恢复骑行场景', next, reason)
        setRecovery({ key: sceneKey, mode: next, reason: classified.restriction })
      } else latest.current.onFallbackTo2D(reason)
    }
    const startup = watchSceneStartup(signal, () => fail(new Error(backend + ' 首帧超时')))
    let announced = false
    const ready = () => {
      if (signal.aborted || announced) return
      announced = true
      startup.stop()
      const finalMsg = progressTracker.report('first_frame', 1, '首帧画面已就绪')
      latest.current.onLoadingStatus?.(finalMsg)
      if (!reportedStageTimings) {
        reportedStageTimings = true
        const { stageTimingsMs, totalMs } = progressTracker.finalizeTimings()
        latest.current.onStageTimings?.(stageTimingsMs, totalMs)
      }
      surface.dataset.ready = 'true'
      setLoading('')
      reportRuntime()
      latest.current.onReady?.()
    }
    // P1-02: Never block initial warmup/first-frame submission even if initialized while paused.
    const shouldRenderFrame = (frameNow: number): boolean => {
      if (!announced) return true
      return pacer.shouldRender(frameNow)
    }
    const isPausedNow = () => Boolean(latest.current.paused)
    const onRuntimeControls = (controls: {
      setTargetFps(fps: number): void
      resetDynamicTimers(): void
      setDynamicResolution(enabled: boolean): void
    }) => {
      if (!signal.aborted) engineControlsRef.current = controls
    }
    async function start(element: HTMLCanvasElement) {
      // Give the curtain a paint before synchronous scene construction.
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
      if (signal.aborted) return
      const initialRoute = route.current()
      const pairedRoute = (initialRoute === firstRoute ? secondRoute : firstRoute) ?? undefined
      const common = {
        store: { readLatest: () => latest.current.store.readLatest() },
        peerStore: latest.current.peerStore ? {
          readPeers: () => latest.current.peerStore?.readPeers() ?? EMPTY_SQUAD_PEERS,
          readSelfSlot: () => latest.current.peerStore?.readSelfSlot() ?? null,
          isSquadActive: () => latest.current.peerStore?.isSquadActive() ?? false
        } : undefined,
        quality: effectiveQualityForScene,
        motion: state,
        route: initialRoute,
        pairedRoute,
        currentRoute: (id?: string) => route.current(id),
        camera: () => latest.current.cameraMode,
        weightKg: () => latest.current.weightKg
      }
      if (useGpu) {
        if (!navigator.gpu) throw new Error('当前环境未提供 WebGPU')
        const { runWebGpuRide } = await import('./webgpu/rideEngine')
        if (signal.aborted) return
        return runWebGpuRide(element, {
          ...common,
          signal,
          hdriUrl,
          workout: !!workout,
          workoutDefinition: workout,
          riderAppearance: resolvedAppearance,
          riderPack: latest.current.riderPack,
          featureLevel: restricted ? 'compatibility' : 'auto',
          coastRestore: latest.current.laoshanCoastRestore,
          laoshanSummer: latest.current.laoshanSummer,
          sayramSeason: latest.current.sayramSeason,
          spring: resolveLongjingSpringMode(initialRoute, latest.current.longjingSpring),
          worldDetail: !props.graphics || ridePlan.basePreset === 'high',
          springDetail: resolveDesktopLongjingSpringDetail({
            hasGraphics: Boolean(props.graphics),
            basePreset: ridePlan.basePreset,
            override: latest.current.longjingSpringDetail
          }),
          windParticles: ridePlan.effectiveEffects.windParticles,
          antialias: ridePlan.effectiveEffects.msaa,
          disableWaterReflection: !ridePlan.effectiveEffects.waterReflections,
          maxShadowMapSize: ridePlan.shadowMapSize,
          maxPixels: ridePlan.maxPixels,
          maxDpr: ridePlan.dprCap,
          dynamicResolution: ridePlan.dynamicResolution,
          targetFps: ridePlan.effectiveFpsCap,
          isPaused: isPausedNow,
          onRuntimeControls,
          shouldRenderFrame,
          renderMetrics: collector,
          exactDistance: () => !!latest.current.exactDistance,
          pacerSeed: () => latest.current.pacerAppearanceSeed,
          stats: stats => {
            if (signal.aborted) return
            reportRuntime(stats)
            latest.current.onStats?.(stats)
          },
          onLoadingStage: (stage, stageProgress, labelZh) => {
            if (signal.aborted) return
            reportLoadingStage(stage, stageProgress, labelZh)
          },
          onStageTimings: (timings, totalMs) => {
            if (signal.aborted || reportedStageTimings) return
            reportedStageTimings = true
            latest.current.onStageTimings?.(timings, totalMs)
          },
          status: message => {
            if (signal.aborted) return
            if (message) reportLegacyLoading(message)
            else ready()
          },
          fail
        })
      }
      const [{ startThreeScene }, { defaultBikeAsset, defaultBikeFit }] =
        await Promise.all([import('./threeSceneEngine'), import('./cyclistRig')])
      if (signal.aborted) return
      reportLoadingStage('world_and_rider', 0.35, '正在构建 WebGL2 骑行场景…')
      if (!initialRoute.closedLoop && initialRoute.world?.route.routeId) {
        await prepareWorldOptionalAssets(initialRoute.world.route.routeId)
        if (signal.aborted) return
      }
      const record = () => {
        const { s, frame, scenic } = state.current
        const active = workout ? (scenic?.reversed && pairedRoute) || initialRoute
          : route.current(frame?.snapshot.segment_session?.segment_id)
        const worldS = !active.closedLoop && active.world ? active.world.toWorld(s) : s
        Object.assign(element.dataset, {
          backend, meters: s.toFixed(2), worldMeters: worldS.toFixed(2),
          camera: common.camera(), segmentId: active.routeId
        })
      }
      dispose = startThreeScene(element, {
        ...common,
        hdriUrl,
        workout,
        isExactDistance: () => latest.current.exactDistance,
        maxShadowMapSize: mode === 'webgl2-low' ? 0 : ridePlan.shadowMapSize,
        maxDpr: mode === 'webgl2-low' ? 1 : ridePlan.dprCap,
        maxPixels: mode === 'webgl2-low' ? viewportLimits.low.maxPixels : ridePlan.maxPixels,
        disableWaterReflection: mode === 'webgl2-low' ? true : !ridePlan.effectiveEffects.waterReflections,
        antialias: mode === 'webgl2-low' ? false : ridePlan.effectiveEffects.msaa,
        coastRestore: latest.current.laoshanCoastRestore,
        laoshanSummer: latest.current.laoshanSummer,
        windParticles: ridePlan.effectiveEffects.windParticles,
        dynamicResolution: ridePlan.dynamicResolution,
        targetFps: ridePlan.effectiveFpsCap,
        isPaused: isPausedNow,
        onRuntimeControls,
        shouldRenderFrame,
        renderMetrics: collector,
        bikeAsset: defaultBikeAsset,
        bikeFit: defaultBikeFit,
        hostAppearance: resolvedAppearance,
        riderPack: latest.current.riderPack,
        pacerAppearanceSeed: () => latest.current.pacerAppearanceSeed,
        nextStage: index => workoutNextStage(latest.current.workout, index),
        failure: fail,
        stats: stats => {
          if (signal.aborted) return
          record()
          Object.assign(element.dataset, {
            drawCalls: String(stats.drawCalls), triangles: String(stats.triangles), fps: stats.fps.toFixed(2)
          })
          reportRuntime(stats)
          latest.current.onStats?.(stats)
        },
        ready: () => { record(); ready() }
      })
    }
    void start(surface).catch(fail)
    return () => {
      controller.abort()
      engineControlsRef.current = null
      motion.current = { routeKey: sceneKey, current: state.current }
      dispose?.()
    }
  }, [
    effectiveQualityForScene,
    ridePlan,
    hdriUrl,
    sceneKey,
    workout,
    firstRoute,
    secondRoute,
    appearanceKey,
    riderPackKey,
    backend,
    mode,
    restricted,
    requestedEngine,
    resolvedAutoPreset,
    fallbackRestriction,
    routeSupportsGpu,
    props.laoshanSummer,
    props.longjingSpring,
    props.sayramSeason
  ])

  const canvasKey = JSON.stringify([
    backend,
    mode,
    sceneKey,
    hdriUrl,
    appearanceKey,
    riderPackKey,
    props.laoshanSummer ?? null,
    props.longjingSpring ?? null,
    props.sayramSeason ?? null
  ])

  // WebGPU 和 WebGL2 不能复用已绑定上下文的画布。骑行相位保留在组件里。
  return <>
    <canvas key={canvasKey} ref={canvas} className="three-scene-layer"
      style={{ display: 'block', width: '100%', height: '100%' }} aria-label={segment ? `${segment.name} 3D 赛段画面` : '沿湖公路 3D 伴随画面'} />
    {loading && <div role="status" className="ride-scene-loading activity-glass">{loading}</div>}
  </>
})
