import { coastalWorld } from '../../../../shared/sceneWeather'
import type { Scene, PerspectiveCamera, Object3D } from 'three'
import { PCFShadowMap } from 'three'
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js'
import { defaultHdriUrl } from '../sceneEnvAssets'
import { prepareWorldOptionalAssets } from '../sceneWorldHooks'
import { startGpuScene } from '../threeSceneEngine'
import type { CameraMode } from '../cameraModes'
import type { SurfaceMaps } from '../sceneSurfaces'
import { mountStudio, studioLoader, winterSun, type StudioContext, type StudioEffect } from './sceneStudio'
import { sceneryRoute, type SceneRoute } from '../routeModel'
import { workoutNextStage, type Motion } from '../visualMotionModel'
import { hiddenRideLandmarks, preparePipelines } from './preparePipelines'
import { resolveWorldSceneProfile } from '../worldSceneRegistry'
import { trackSubmittedFrames } from './frames'
import { openWebGpu } from './device'
import { watchSize } from './viewport'
import type { WebGpuRideOptions } from './options'
import { createWorldMaterials } from './worldMaterials'
import { createLoadingProgressTracker, type LoadingStageId } from '../../../../shared/loadingProtocol'

type Device = Awaited<ReturnType<typeof openWebGpu>>
type Glow = { mesh: Object3D; intensity: { value: number } }
export type WorldGpuPass = ReturnType<typeof createPass>

function createPass(
  canvas: HTMLCanvasElement,
  gpu: Device,
  opts: WebGpuRideOptions,
  started: number,
  emitStage: (stage: LoadingStageId, progress: number, labelZh: string) => void,
  finalizeTimings: () => void
) {
  const { signal, status, mobile } = opts
  const { renderer, restricted, quality } = gpu
  const profile = resolveWorldSceneProfile(opts.route)
  const enabled = opts.worldDetail ?? !mobile
  const sunDirection = enabled && !restricted && quality === 'high'
    ? winterSun(profile.scenery, opts.sayramSeason) : undefined
  const submitted = trackSubmittedFrames(canvas)
  let materials: ReturnType<typeof createWorldMaterials> | undefined
  let studio: StudioEffect | undefined
  let sizing: ReturnType<typeof watchSize> | undefined
  let compilation: Promise<void> | undefined
  let release: (() => void) | undefined
  let lastReport = -Infinity, lastFrame = 0, renderedFrames = 0
  let continuous = true
  let draws = 0, triangles = 0

  async function prepare(
    scene: Scene,
    camera: PerspectiveCamera,
    maps: SurfaceMaps,
    rider: Object3D,
    glow: Glow,
    terrain?: StudioContext['terrain']
  ) {
    signal.throwIfAborted()
    emitStage('materials_and_batch', 0.15, '正在准备天空、山体和道路…')
    status('正在准备天空、山体和道路…')
    const { hdriUrl = defaultHdriUrl } = opts
    // 崂山和戒台寺分别使用山海与西山天空。其余场景沿用原有环境贴图，
    // 下载或解析失败时再烘焙天空，避免先后生成两套 PMREM。
    const hdr = quality !== 'low' && hdriUrl && profile.scenery !== 'laoshan' && profile.scenery !== 'jietaisi'
      ? await new HDRLoader().loadAsync(hdriUrl).catch(() => undefined)
      : undefined
    try {
      signal.throwIfAborted()
      materials = createWorldMaterials(scene, renderer, profile.scenery, maps, quality, rider, glow,
        !opts.disableWaterReflection && !restricted, hdr, opts.windParticles !== false)
    } finally {
      hdr?.dispose()
    }
    signal.throwIfAborted()
    emitStage('materials_and_batch', 0.65, '正在装配场景细节与植被…')
    const load = studioLoader(profile.scenery, quality, restricted, enabled, !!scene.userData.coastSummer)
    if (load) {
      studio = await mountStudio(load, {
        sunDirection,
        iceReflection: sunDirection ? materials.iceReflection() : undefined,
        scene,
        camera,
        maps,
        terrain,
        signal,
        region: profile.scenery,
        route: sceneryRoute(opts.route),
        wind: opts.windParticles !== false,
        reflections: !opts.disableWaterReflection,
        tablet: !!mobile
      })
    }
    signal.throwIfAborted()
    emitStage('materials_and_batch', 1, '场景材质准备完成')
    // 里程裁剪初始会隐藏隧道、村落等地标，预热后还原。不得改变各资产内部的 LOD 可见性。
    const hidden = hiddenRideLandmarks(scene)
    hidden.push(glow.mesh)
    for (const node of hidden) node.visible = true
    try {
      emitStage('pipeline_compile', 0.05, '正在预编译场景 · 0%')
      await preparePipelines(renderer, scene, camera, signal, p => {
        const msg = '正在预编译场景 · ' + p + '%'
        emitStage('pipeline_compile', p / 100, msg)
        status(msg)
      })
      const reflection = materials.prepareReflection(signal)
      if (reflection) {
        emitStage('shadow_reflection', 0.25, '正在准备水面倒影…')
        status('正在准备水面倒影…')
        await reflection
        emitStage('shadow_reflection', 1, '水面倒影预热完成')
      } else {
        emitStage('shadow_reflection', 1, '正在准备光影通道…')
      }
    } finally {
      for (const node of hidden) node.visible = false
    }
    signal.throwIfAborted()
    emitStage('first_frame', 0.35, '正在检查首帧…')
    status('正在检查首帧…')
  }

  return {
    renderer, signal, sunDirection,
    effectiveEngine: gpu.effectiveEngine,
    capabilities: gpu.capabilities,
    gpuTier: gpu.gpuTier,
    // 倾斜裁切的镜像投影可以看到原 6.8 km 远裁面之后的雪山。
    // 16 km 南岸的主镜头也需覆盖对岸峰林，避免湖面上只剩倒影。
    far: profile.scenery === 'sayram-lake' ? 24_000 : undefined,
    // 首批同伴随场景预编译。途中首次加入时在场景外编译，复用正式光照。
    compilePeers(group: Object3D, camera: PerspectiveCamera, scene: Scene) {
      return compilation = preparePipelines(renderer, group, camera, signal, null, scene)
    },
    watchSize(camera: PerspectiveCamera) {
      sizing = watchSize(canvas, renderer, camera, {
        signal,
        quality,
        mobile,
        maxDpr: opts.maxDpr,
        maxPixels: opts.maxPixels,
        adaptive: true,
        dynamicResolution: opts.dynamicResolution,
        targetFps: opts.targetFps
      }, restricted)
      opts.onRuntimeControls?.({
        setTargetFps: fps => sizing?.setTargetFps(fps),
        resetDynamicTimers: () => {
          continuous = false
          sizing?.resetDynamicTimers()
        },
        setDynamicResolution: enabled => sizing?.setDynamicResolution(enabled)
      })
    },
    setTargetFps(fps: number) {
      sizing?.setTargetFps(fps)
    },
    resetDynamicTimers() {
      continuous = false
      sizing?.resetDynamicTimers()
    },
    getMetrics() {
      return sizing?.getMetrics() ?? {
        targetWidth: canvas.width || 1,
        targetHeight: canvas.height || 1,
        actualWidth: canvas.width || 1,
        actualHeight: canvas.height || 1,
        dynamicScaleActive: false
      }
    },
    prepare(...args: Parameters<typeof prepare>) {
      return compilation = prepare(...args)
    },
    releaseAfterCompile(cleanup: () => void) { release = cleanup },
    render(scene: Scene, camera: PerspectiveCamera, now: number, motion: Motion, route: SceneRoute,
      mode: CameraMode, progress: number, peers: number) {
      renderer.info.reset()
      const worldS = !route.closedLoop && route.world ? route.world.toWorld(motion.s) : motion.s
      studio?.update?.(camera, now * .001, worldS)
      materials!.update(camera, now * .001, worldS)
      renderer.render(scene, camera)
      renderedFrames++
      const { drawCalls, triangles: faces } = renderer.info.render
      submitted(now, motion.s, worldS, drawCalls, faces)
      draws = Math.max(draws, drawCalls)
      triangles = Math.max(triangles, faces)
      if (document.hidden || (lastFrame && now - lastFrame > 500)) {
        continuous = false
        sizing?.resetDynamicTimers()
      }
      lastFrame = now
      if (now - lastReport >= (mobile ? 200 : 50) || renderedFrames <= 3 ||
          canvas.dataset.camera !== mode || canvas.dataset.segmentId !== route.routeId) {
        lastReport = now
        Object.assign(canvas.dataset, {
          camera: mode, segmentId: route.routeId, meters: motion.s.toFixed(2), worldMeters: worldS.toFixed(2),
          rpm: motion.rpm.toFixed(2), crank: motion.crank.toFixed(4), peers: String(peers),
          turnProgress: progress ? progress.toFixed(3) : '', renderedFrames: String(renderedFrames),
          reflections: String(materials!.reflections)
        })
      }
      mobile?.onFrame?.(now, drawCalls, faces, worldS)
    },
    sample(fps: number, sorted: number[], dtMs = 1000) {
      const p = (ratio: number) => sorted[Math.ceil(sorted.length * ratio) - 1].toFixed(2)
      Object.assign(canvas.dataset, {
        fps: fps.toFixed(2), p95: p(.95), p99: p(.99), drawCalls: String(draws), triangles: String(triangles)
      })
      draws = triangles = 0
      sizing?.sample(fps, continuous, dtMs)
      continuous = true
    },
    async submitted() {
      if (!draws || !triangles) throw new Error('WebGPU 首帧缺少场景')
      await gpu.device.queue.onSubmittedWorkDone()
      signal.throwIfAborted()
      emitStage('first_frame', 1, '首帧画面已就绪')
      finalizeTimings()
      canvas.dataset.startupMs = String(Math.round(performance.now() - started))
      canvas.dataset.ready = 'true'
    },
    async dispose() {
      sizing?.dispose()
      await compilation?.catch(() => {})
      try {
        try {
          studio?.dispose?.()
        } finally {
          try {
            materials?.dispose()
          } finally {
            release?.()
          }
        }
      } finally {
        await gpu.dispose()
      }
    }
  }
}

export async function runWorld(canvas: HTMLCanvasElement, opts: WebGpuRideOptions) {
  const started = opts.startedAt ?? performance.now()
  const { signal, mobile, status, route } = opts
  const timingTracker = createLoadingProgressTracker(1, started)
  const emitStage = (stage: LoadingStageId, progress: number, labelZh: string) => {
    timingTracker.report(stage, progress, labelZh)
    opts.onLoadingStage?.(stage, progress, labelZh)
  }
  const finalizeTimings = () => {
    const { stageTimingsMs, totalMs } = timingTracker.finalizeTimings()
    opts.onStageTimings?.(stageTimingsMs, totalMs)
    if (typeof console !== 'undefined' && typeof console.info === 'function') {
      console.info(
        `[CycleKit3dTiming] world=${route.routeId} totalMs=${totalMs} stages=${JSON.stringify(stageTimingsMs)}`
      )
    }
  }
  if (import.meta.env.CYCLESTOP_PACK_MODE !== 'demo' && !route.closedLoop && route.world?.route.routeId === coastalWorld) {
    emitStage('boot', 0.85, '正在准备沿途地标资源…')
    status('正在准备沿途地标资源…')
    await prepareWorldOptionalAssets(route.world.route.routeId)
    signal.throwIfAborted()
  }
  signal.throwIfAborted()
  emitStage('gpu_init', 0.25, '正在检查 WebGPU 设备…')
  status('正在检查 WebGPU 设备…')
  const gpu = await openWebGpu(canvas, opts)
  emitStage('gpu_init', 1, 'WebGPU 设备已就绪')
  const pass = createPass(canvas, gpu, opts, started, emitStage, finalizeTimings)
  let stop: (() => void) | undefined
  try {
    signal.throwIfAborted()
    emitStage('world_and_rider', 0.2, '正在构建地形与沿途地标…')
    status('正在构建地形与沿途地标…')
    const maxShadowMapSize = gpu.restricted
      ? 0
      : opts.maxShadowMapSize !== undefined
        ? Math.max(0, Math.min(mobile?.shadowMapCap ?? 2048, Math.floor(opts.maxShadowMapSize)))
        : gpu.quality === 'low'
          ? 0
          : Math.min(mobile?.shadowMapCap ?? 2048, gpu.quality === 'high' ? 2048 : 1024)
    gpu.renderer.shadowMap.type = PCFShadowMap
    Object.assign(canvas.dataset, { shadowsEnabled: String(maxShadowMapSize > 0), shadowMapSize: String(maxShadowMapSize) })
    const frameGate = opts.shouldRenderFrame
      ? (now: number) => !document.hidden && opts.shouldRenderFrame!(now)
      : mobile
        ? (now: number) => !document.hidden && mobile.shouldRenderFrame(now)
        : undefined
    await new Promise<void>((resolve, reject) => {
      signal.addEventListener('abort', () => resolve(), { once: true })
      stop = startGpuScene(canvas, {
        ...opts, quality: gpu.quality, workout: opts.workoutDefinition ?? null,
        gatePlan: opts.gatePlan,
        gateStep: opts.gateStep,
        exactDistance: false, isExactDistance: opts.exactDistance,
        maxShadowMapSize, hostAppearance: opts.riderAppearance,
        riderPack: opts.riderPack,
        pacerAppearanceSeed: opts.pacerSeed,
        shouldRenderFrame: frameGate,
        renderMetrics: opts.renderMetrics,
        nextStage: index => workoutNextStage(opts.workoutDefinition ?? null, index),
        ready: () => status(''), failure: reason => reject(new Error(reason))
      }, pass)
    })
  } finally {
    stop?.()
    await pass.dispose()
  }
}
