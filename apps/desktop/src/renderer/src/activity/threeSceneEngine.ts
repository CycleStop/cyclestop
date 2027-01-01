import { coastalWorld } from '../../../shared/sceneWeather'
import type { WorldGpuPass } from './webgpu/worldPass'
import { projectWorkoutScenery, resumeDistanceScenery, scenicTurnEnd } from './workoutScenery'
import { attachCyclistShadow, CYCLIST_SHADOW_LAYER } from './cyclist/cyclistShadow'
import { createCockpit } from './cyclist/cockpit'
import {
  applyJietaisiShadowFade,
  batchRider,
  bayNear,
  clipBay,
  clipStrip,
  lightBay,
  lightJietaisi,
  lookout,
  makeSummer,
  prepareBay,
  sampleSummer,
  summerRide,
  type SummerMode
} from './sceneWorldHooks'
import * as T from 'three'
import { liveMetric, type ActivityTelemetryStore } from './telemetryStore'
import { cyclekitRoute, type SceneRoute } from './routeModel'
import { lanePosition, move } from './segmentMarkers'
import { createFoldedPeakGateLayer, resolveGateQualityTier } from './foldedPeakGates'
import {
  buildSegmentGatePlan,
  nearestSegmentGateDistanceM,
  resolveDesktopWorkoutGateStep,
  WorkoutGateLockSolver,
  type GatePlanMessage,
  type GateStepMessage,
  type WorkoutGateOutput
} from './gateScheduler'
import { advanceMotion, initialMotion, turnaroundPose, TURNAROUND_SECONDS, TURNAROUND_MARGIN_METERS, RIDER_LANE_METERS, type Motion, type NextStage } from './visualMotionModel'
import { disposeObjects, loadCustomCyclistRig, loadCyclistGlb, loadHybridBikeCyclist, proceduralCyclist, type BikeFitProfile, type CyclistPoseOptions } from './cyclistRig'
import type { RiderPackSelection } from './cyclist/proceduralRiderAssembler'
import { createRidePeers } from './ridePeers'
import {
  resolveRiderAppearancePreference,
  resolveRiderBodyProfile,
  type RiderAppearancePreset
} from './cyclist/riderAppearanceCatalog'
import { resolveSquadLateralMeters } from '../../../shared/squadContracts'
import type { SquadPeerStore } from './squadPeerStore'
import { loadNatureProps, disposeProps } from './sceneAssets'
import { jietaisiSunDirection, scatterProps, landscape, qualityPresets, sunDirection, type QualityPreset } from './sceneLandscape'
import {
  applyRendererBackingSize,
  computeEffectiveDpr,
  createCoalescedResizeScheduler,
  extractDevicePixelBox,
  observeDevicePixelRatioChanges,
  observeElementWithDevicePixels,
  resolveCanvasBackingSize,
  resolveQualityPixelBudget,
  type CoalescedResizeScheduler
} from './displayScale'
import { resolveLaoshanSeasonConfig, resolveRoutePortalLoop, resolveWorldSceneProfile, type PortalLoopSpec } from './worldSceneRegistry'

import { createRouteCamera } from './cameraProvider'
import type { CameraMode } from './cameraModes'
import type { EffectiveRenderEngine } from '../../../shared/graphicsPreferences'
import { sanitizeGpuTier } from '../../../shared/graphicsPreferences'
import type { RideRenderMetricsCollector } from './renderMetricsCollector'
import { createDynamicResolutionController } from './webgpu/resolution'
export type { CameraMode } from './cameraModes'
export type SceneStats = {
  frames: number
  fps: number
  frameTimeMs: number
  p95FrameTimeMs: number
  drawCalls: number
  triangles: number
  webgl: string
  archDistance: number | null
  archRemaining: number | null
  effectiveEngine?: EffectiveRenderEngine
  gpuTier?: string
  targetBufferWidth?: number
  targetBufferHeight?: number
  actualBufferWidth?: number
  actualBufferHeight?: number
  dynamicScaleActive?: boolean
  longFrameCountOver100ms?: number
}
type Options = {
  workout?: import('../../../shared/contracts').WorkoutDefinition | null
  gatePlan?(): GatePlanMessage | null
  gateStep?(): GateStepMessage | null
  distanceScenery?: boolean
  pairedRoute?: SceneRoute
  store: Pick<ActivityTelemetryStore,'readLatest'>
  peerStore?: Pick<SquadPeerStore, 'readPeers' | 'readSelfSlot' | 'isSquadActive'>
  quality: QualityPreset
  exactDistance?: boolean
  isExactDistance?(): boolean | undefined
  currentRoute?(segmentId?: string): SceneRoute
  route?: SceneRoute
  camera(): CameraMode
  motion: { current: Motion }
  nextStage(index: number): NextStage
  weightKg(): number
  /** Optional bundled, reviewed GLB replacing the whole cyclist. Never supplied by telemetry. */
  cyclistAsset?: string
  /** Optional bundled bicycle GLB paired with the live real-time IK procedural rider. */
  bikeAsset?: string
  /** Contact-point fit profile matching `bikeAsset`. */
  bikeFit?: BikeFitProfile
  /** Optional user-selected host rider appearance (6 body types, 6 kits, 3 helmets, 2 shoes, 3 lenses, 2 socks, 4 bikes). */
  hostAppearance?: Partial<RiderAppearancePreset>
  /** Optional host-selected open rider pack (e.g. `rider/basic` / `cn.cyclestop.demo.rider.basic`). */
  riderPack?: RiderPackSelection | null
  /** Optional deterministic seed (or reactive getter) for per-scene random pacer appearance pairing. */
  pacerAppearanceSeed?: number | (() => number | undefined)
  hdriUrl?: string | null
  /** Optional shadow-map resolution cap (0 disables real-time shadows; clamps scene overrides like Laoshan 2304 / Jietaisi 2048). */
  maxShadowMapSize?: number
  /** Optional device pixel ratio cap overriding the quality preset default. */
  maxDpr?: number
  /** Optional physical pixel budget ceiling (e.g. mobile Tier 1 = 960_000) enforced alongside `maxDpr`. */
  maxPixels?: number
  /** Optional flag to skip real-time planar water reflections (e.g. mobile Tier 1). */
  disableWaterReflection?: boolean
  /** Optional explicit antialias (MSAA) toggle; falls back to `quality !== 'low'`. */
  antialias?: boolean
  /** Optional runtime pause state getter so dynamic resolution timers never accumulate across pauses. */
  isPaused?(): boolean
  /** Optional live runtime controls registration (setTargetFps / resetDynamicTimers / setDynamicResolution). */
  onRuntimeControls?(controls: {
    setTargetFps(fps: number): void
    resetDynamicTimers(): void
    setDynamicResolution(enabled: boolean): void
  }): void
  /** Optional explicit wind/foliage animation toggle; defaults to true. */
  windParticles?: boolean
  /** Optional formal Laoshan R1 coast-restoration override; defaults to worldSceneRegistry. */
  coastRestore?: boolean
  /** Optional formal Laoshan summer weather override (`'sunny' | 'shower'`, or `false` to disable summer). */
  laoshanSummer?: SummerMode | false
  /** Optional target-aware dynamic resolution toggle for WebGL2 path. */
  dynamicResolution?: boolean
  /** Optional target FPS ceiling used by dynamic resolution controller. */
  targetFps?: number
  /** Optional zero-overhead render metrics collector. */
  renderMetrics?: RideRenderMetricsCollector
  /** Optional frame-pacing / pause gate evaluated at the start of each animation frame. */
  shouldRenderFrame?(now: number): boolean
  /** Optional mobile teardown flag: explicitly release the underlying WebGL context on dispose. */
  forceContextLossOnDispose?: boolean
  /** Optional normalized bottom HUD occlusion fraction `[0, 0.32]` used to shift chase/scenic projection center upward cleanly without black bars. */
  hudBottomInsetFraction?(): number
  failure(reason: string): void
  stats?(stats: SceneStats): void
  ready?(): void
}
const up = new T.Vector3(0,1,0)
const LONGJING_LOOKOUT_CAM_OFFSET = new T.Vector3(-82, 82, -140)
const LONGJING_LOOKOUT_LOOK_OFFSET = new T.Vector3(-24, -4, 0)

export function portalGlowIntensity(s: number, portal: PortalLoopSpec | null, showExitEligible = false): number {
  if (!portal) return 0
  const span = 14
  if (s >= portal.warpFromMeters - span && s <= portal.warpFromMeters + 2) {
    return T.MathUtils.smoothstep(s, portal.warpFromMeters - span, portal.warpFromMeters)
  }
  if (showExitEligible && s >= portal.warpToMeters - 2 && s <= portal.warpToMeters + span) {
    return 1 - T.MathUtils.smoothstep(s, portal.warpToMeters, portal.warpToMeters + span)
  }
  return 0
}

function createPortalGlowOverlay() {
  const intensity = { value: 0 }
  const mat = new T.ShaderMaterial({
    uniforms: { uIntensity: intensity },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position.xy * 2.0, 0.0, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uIntensity;
      varying vec2 vUv;
      void main() {
        vec2 p = vUv * 2.0 - 1.0;
        float r = length(p);
        float core = exp(-r * r * 1.45);
        float halo = smoothstep(1.35, 0.0, r);
        vec3 cyan = vec3(0.28, 0.92, 0.94);
        vec3 warm = vec3(1.0, 0.95, 0.84);
        vec3 col = mix(cyan, warm, clamp(core * 0.85 + uIntensity * 0.45, 0.0, 1.0));
        float alpha = clamp(uIntensity * (0.48 + 0.46 * halo) + uIntensity * uIntensity * 0.32, 0.0, 0.92);
        gl_FragColor = vec4(col, alpha);
      }
    `,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    toneMapped: false
  })
  const mesh = new T.Mesh(new T.PlaneGeometry(1, 1), mat)
  mesh.name = 'Portal transition glow'
  mesh.frustumCulled = false
  mesh.renderOrder = 999
  mesh.visible = false
  mesh.userData.skipReflection = true
  return { mesh, intensity }
}

export function dynamicCameraNear(mode: CameraMode, orbit: boolean, bayDetail = false, s = 0): number {
  if (orbit || mode === 'cockpit') return .06
  const base = mode === 'scenic' ? 1.2 : .5
  return bayDetail ? Math.max(base, bayNear(mode, orbit, s)) : base
}

export function startThreeScene(canvas:HTMLCanvasElement, opts:Options): () => void {
  const antialias = opts.antialias ?? (opts.quality !== 'low')
  const context=canvas.getContext('webgl2',{alpha:false,antialias,powerPreference:'high-performance'})
  if(!context) throw new Error('WebGL2 unavailable')
  return startSharedScene(canvas, opts, new T.WebGLRenderer({canvas,context}), context)
}

// 两条后端复用同一份地形、骑手、遥测、运镜和回卷。WebGPU 资源由发起挂载的调用方持有。
export function startGpuScene(canvas: HTMLCanvasElement, opts: Options, pass: WorldGpuPass) {
  return startSharedScene(canvas, opts, null, null, pass)
}

function startSharedScene(canvas: HTMLCanvasElement, opts: Options, gl: T.WebGLRenderer | null,
  context: WebGL2RenderingContext | null, gpu?: WorldGpuPass): () => void {
  const renderer = gpu?.renderer ?? gl
  if (!renderer) throw new Error('场景渲染器缺失')
  let gpuReady = !gpu, measuring = !gpu
  let stopped = false
  let peakDraws = 0, peakTriangles = 0
  const scene=new T.Scene(), camera=new T.PerspectiveCamera(51,1,.06,gpu?.far ?? 6800)
  const primaryRoute=opts.route ?? cyclekitRoute
  const composeCamera = createRouteCamera()
  const bay =
    import.meta.env.CYCLESTOP_PACK_MODE !== 'demo' &&
    !primaryRoute.closedLoop &&
    primaryRoute.world?.route.routeId === coastalWorld
  const laoshanSeason = bay
    ? resolveLaoshanSeasonConfig(primaryRoute, {
        coastRestore: opts.coastRestore,
        summerMode: opts.laoshanSummer
      })
    : { coastRestore: false, summerMode: undefined }
  if (laoshanSeason.coastRestore) scene.userData.coastRestore = true
  const summer = laoshanSeason.summerMode
    ? makeSummer(laoshanSeason.summerMode, opts.windParticles !== false)
    : undefined
  if (summer) scene.userData.coastSummer = summer
  const jietaisi=!primaryRoute.closedLoop&&resolveWorldSceneProfile(primaryRoute).scenery==='jietaisi'
  const bamboo=resolveWorldSceneProfile(primaryRoute).scenery==='dalusi'
  const candidate=opts.pairedRoute
  const pairedRoute=!primaryRoute.closedLoop && primaryRoute.world && candidate && !candidate.closedLoop &&
    candidate.world?.route.routeId === primaryRoute.world.route.routeId &&
    candidate.world.direction !== primaryRoute.world.direction ? candidate : null
  const workoutScenery=Boolean((opts.workout || opts.distanceScenery) && !primaryRoute.closedLoop)
  let activeRoute=workoutScenery && pairedRoute && opts.motion.current.scenic?.reversed ? pairedRoute : primaryRoute
  let id=0, dead=false, previous=0, start=0, frames=0, cameraMode:CameraMode|null=null
  let lastDesktopStepIndex: number | null = null
  let desktopGateSeq = 0
  let lastWorkoutGateOutput: WorkoutGateOutput | null = null
  let gateLayer: ReturnType<typeof createFoldedPeakGateLayer> | undefined
  const workoutGateSolver = new WorkoutGateLockSolver()
  const windows:number[]=[]
  let observer:ResizeObserver|undefined
  let stopDprObserver:(()=>void)|undefined
  let resizeScheduler: CoalescedResizeScheduler | undefined
  const q=qualityPresets[opts.quality]
  const sunlight=new T.DirectionalLight(0xffe8be,2.70)
  let proceduralRigActive = false
  let disposeLandscape:(()=>void)|undefined
  let landscapeTextures:ReadonlySet<T.Texture>|undefined
  let peers: ReturnType<typeof createRidePeers> | undefined
  const resolvedHostAppearance = resolveRiderAppearancePreference(opts.hostAppearance)
  const resolvedHostBody = resolveRiderBodyProfile(resolvedHostAppearance.bodyProfileId)
  const readPacerSeed = (): number | undefined =>
    typeof opts.pacerAppearanceSeed === 'function' ? opts.pacerAppearanceSeed() : opts.pacerAppearanceSeed
  const lost=(event:Event)=>{event.preventDefault();fail('webglcontextlost')}
  let deferredPrecompileTimer: ReturnType<typeof setTimeout> | null = null
  let cleanupVisibility: (() => void) | undefined
  function dispose() {
    if(dead)return
    dead=true; proceduralRigActive=false; cancelAnimationFrame(id); resizeScheduler?.cancel(); observer?.disconnect(); stopDprObserver?.()
    cleanupVisibility?.()
    cleanupVisibility = undefined
    if (deferredPrecompileTimer !== null) {
      clearTimeout(deferredPrecompileTimer)
      deferredPrecompileTimer = null
    }
    if (context) canvas.removeEventListener('webglcontextlost',lost)
    // compileAsync 期间需保留全部引用。异步编译退出后再清理网格和材质。
    if (gpu) gpu.releaseAfterCompile(cleanupScene)
    else cleanupScene()
  }
  function cleanupScene() {
    if (stopped) return
    stopped = true
    peers?.dispose()
    gateLayer?.dispose()
    sunlight.shadow.dispose(); disposeLandscape?.();disposeObjects(scene,landscapeTextures);gl?.dispose()
    if(gl && opts.forceContextLossOnDispose){
      try {
        if(!context?.isContextLost?.() && typeof gl.forceContextLoss === 'function')gl.forceContextLoss()
      } catch {
        // Ignore when WebGL context is already lost or unavailable in test mocks.
      }
    }
  }
  function fail(reason:string) { if (!dead) { dispose();opts.failure(reason) } }

  try {
    if (context) canvas.addEventListener('webglcontextlost',lost)
    const detail=bay && opts.quality==='high'
    const jietaisiHigh=jietaisi && opts.quality==='high'
    if(detail)scene.userData.bayCoverage=context ? context.getParameter(context.SAMPLES)>1 : (gpu?.renderer.samples ?? 0)>1
    const baseShadowSize=detail?2304:jietaisiHigh?2048:q.shadows
    const shadowSize=opts.maxShadowMapSize===undefined
      ? baseShadowSize
      : Number.isFinite(opts.maxShadowMapSize)
        ? Math.max(0,Math.min(baseShadowSize,Math.floor(opts.maxShadowMapSize)))
        : baseShadowSize
    const shadowsEnabled=opts.maxShadowMapSize===undefined ? q.shadows>0 : shadowSize>0
    const hasExplicitMaxDpr=opts.maxDpr!==undefined && Number.isFinite(opts.maxDpr) && opts.maxDpr>0
    const hasExplicitMaxPixels=opts.maxPixels!==undefined && Number.isFinite(opts.maxPixels) && opts.maxPixels>0
    const dprCap=hasExplicitMaxDpr ? opts.maxDpr! : q.dpr
    const pixelBudget=hasExplicitMaxPixels ? opts.maxPixels! : resolveQualityPixelBudget(opts.quality)
    const initialDpr=computeEffectiveDpr({
      devicePixelRatio: typeof devicePixelRatio === 'number' ? devicePixelRatio : 1,
      dprCap,
      cssWidth: canvas.clientWidth,
      cssHeight: canvas.clientHeight,
      maxPixels: pixelBudget
    })
    gl?.setPixelRatio(initialDpr)
    renderer.outputColorSpace=T.SRGBColorSpace
    renderer.toneMapping=T.ACESFilmicToneMapping
    renderer.toneMappingExposure=1.05
    renderer.shadowMap.enabled=shadowsEnabled
    renderer.shadowMap.type=T.PCFShadowMap
    renderer.setClearColor(0xb7cde0)
    sunlight.castShadow=shadowsEnabled
    if(shadowsEnabled){
      sunlight.shadow.camera.layers.enable(CYCLIST_SHADOW_LAYER)
      sunlight.shadow.mapSize.set(shadowSize,shadowSize)
      if(jietaisi){
        Object.assign(sunlight.shadow.camera,{left:-22,right:22,top:22,bottom:-22,near:1,far:85})
        sunlight.shadow.normalBias=.016
        sunlight.shadow.bias=-.00035
        sunlight.shadow.radius=1.4
      }else{
        Object.assign(sunlight.shadow.camera,{left:-12,right:12,top:12,bottom:-12,near:1,far:60})
        sunlight.shadow.normalBias=detail?.014:.02
        sunlight.shadow.bias=detail?-.00032:-.0005
        if(detail)sunlight.shadow.radius=1.4
      }
    }
    scene.add(sunlight,sunlight.target,jietaisi ? new T.HemisphereLight(0xa8ceff,0x905e3c,.74) : new T.HemisphereLight(0x9ec5f0,0x525e4a,.56))
    const {time,maps,environmentReady,dispose:cleanup,terrain,roadShoulders,updateMirrorDirection,updateEndlessExtension,renderWaterReflection}=landscape(scene,gl,
      ()=>{if(!dead)fail('Bundled PBR texture could not be loaded')},activeRoute,jietaisi ? null : opts.hdriUrl,opts.quality)
    disposeLandscape=cleanup
    landscapeTextures=maps.textures
    if(bay)clipBay(scene,true)
    if(bay)prepareBay(scene)
    if(jietaisi){
      for(const name of ['Jietaisi Xishan roadside verge','Jietaisi bluestone embankment','Open climb heightfield']){
        const mesh=scene.getObjectByName(name)
        if(mesh instanceof T.Mesh)clipStrip(mesh)
      }
    }
    const lighting=bay?lightBay(scene,renderer,sunlight,'sun'):jietaisi?lightJietaisi(scene,renderer,sunlight):null
    if(lighting)disposeLandscape=()=>{lighting.dispose();cleanup()}
    const keyDir=gpu?.sunDirection??lighting?.sun??(jietaisi?jietaisiSunDirection:sunDirection)
    let propsReady=false
    let updateTea: ((station:number, showPortalExit?: boolean)=>void) | undefined
    const propsLoadedAndScattered=loadNatureProps().then(props=>{
      if(dead){disposeProps(props);return}
      try { updateTea=scatterProps(scene,opts.quality,props,maps,activeRoute,terrain,roadShoulders);propsReady=true }
      catch(error) {
        // Dispose any rock buffers not transferred to the scene.
        const attached = new Set<T.BufferGeometry>()
        scene.traverse(object => { if (object instanceof T.Mesh) attached.add(object.geometry) })
        disposeProps(props.filter(({geometry}) => !attached.has(geometry)))
        throw error
      }
    })
    const rider=new T.Group();scene.add(rider)
    const summerRoute = !primaryRoute.closedLoop && primaryRoute.world ? primaryRoute.world.route : primaryRoute
    const updateSummer = summer
      ? summerRide(scene, summerRoute, opts.quality, sunlight, rider, summer, !!gpu)
      : undefined
    const tilt=new T.Group();rider.add(tilt)
    if (opts.peerStore) {
      peers =
        opts.riderPack !== undefined
          ? createRidePeers(
              scene,
              resolvedHostAppearance,
              opts.quality,
              opts.peerStore,
              readPacerSeed,
              gpu ? { signal: gpu.signal, compile: group => gpu.compilePeers(group, camera, scene) } : undefined,
              shadowsEnabled,
              opts.riderPack
            )
          : createRidePeers(
              scene,
              resolvedHostAppearance,
              opts.quality,
              opts.peerStore,
              readPacerSeed,
              gpu ? { signal: gpu.signal, compile: group => gpu.compilePeers(group, camera, scene) } : undefined,
              shadowsEnabled
            )
    }
    const onProceduralTexError = () => {
      if (!dead && proceduralRigActive) fail('Bundled cyclist texture could not be loaded')
    }
    let rig =
      opts.riderPack !== undefined
        ? proceduralCyclist(onProceduralTexError, resolvedHostBody, resolvedHostAppearance, opts.quality, opts.riderPack)
        : proceduralCyclist(onProceduralTexError, resolvedHostBody, resolvedHostAppearance, opts.quality)
    tilt.add(rig.root)
    proceduralRigActive = true
    const mountReplacementRig = (next: Awaited<ReturnType<typeof loadCyclistGlb>>) => {
      if(dead){disposeObjects(next.root);return}
      proceduralRigActive = false
      tilt.remove(rig.root);disposeObjects(rig.root);rig=next;tilt.add(rig.root)
      if(bay || jietaisi)batchRider(rig.root)
      const head = rig.root.getObjectByName('HeadGearMount')
      const useHulls = shadowsEnabled && head && rig.root.getObjectByName('BikeFrame')
      rig.root.traverse(o=>{
        if(o instanceof T.Mesh) o.castShadow = !useHulls || o instanceof T.SkinnedMesh ||
          o.name.startsWith('BlenderShoeUpper') || o.name.startsWith('BlenderGlove')
        if(o instanceof T.SkinnedMesh)o.frustumCulled=false
      })
      if (useHulls) attachCyclistShadow(rig.root, head, resolvedHostAppearance.bikeModelId)
    }
    const onRigTexError = () => {
      if (!dead) fail('Bundled cyclist texture could not be loaded')
    }
    const cyclistReady = opts.cyclistAsset
      ? loadCyclistGlb(opts.cyclistAsset).then(mountReplacementRig)
      : opts.hostAppearance
        ? (opts.riderPack !== undefined
            ? loadCustomCyclistRig(resolvedHostAppearance, onRigTexError, opts.quality, opts.riderPack)
            : loadCustomCyclistRig(resolvedHostAppearance, onRigTexError, opts.quality)
          ).then(mountReplacementRig)
        : opts.bikeAsset
          ? (opts.riderPack !== undefined
              ? loadHybridBikeCyclist(opts.bikeAsset, opts.bikeFit, onRigTexError, resolvedHostBody, resolvedHostAppearance, opts.quality, opts.riderPack)
              : loadHybridBikeCyclist(opts.bikeAsset, opts.bikeFit, onRigTexError, resolvedHostBody, resolvedHostAppearance, opts.quality)
            ).then(mountReplacementRig)
          : rig.ready
    let framesUntilReady=0
    const pendingList: Promise<unknown>[] = []
    if (gpu && peers) pendingList.push(peers.prepare(gpu.signal))
    if (Array.isArray(scene.userData.laoshanPending)) pendingList.push(...(scene.userData.laoshanPending as Promise<unknown>[]))
    if (Array.isArray(scene.userData.jietaisiPending)) pendingList.push(...(scene.userData.jietaisiPending as Promise<unknown>[]))
    const pendingSceneAssets = pendingList.length ? Promise.all(pendingList) : Promise.resolve()
    const deferredHiddenPrecompile: T.Object3D[] = []
    function scheduleDeferredPrecompile() {
      if (dead || deferredHiddenPrecompile.length === 0 || deferredPrecompileTimer !== null) return
      const runNext = () => {
        deferredPrecompileTimer = null
        if (dead) return
        const child = deferredHiddenPrecompile.shift()
        if (!child) return
        const wasVisible = child.visible
        if (!wasVisible) child.visible = true
        try {
          gl?.compile(scene, camera)
        } finally {
          if (!wasVisible) child.visible = false
        }
        if (!dead && deferredHiddenPrecompile.length > 0) {
          deferredPrecompileTimer = setTimeout(runNext, 64)
        }
      }
      deferredPrecompileTimer = setTimeout(runNext, 64)
    }
    void Promise.all([maps.ready,environmentReady,cyclistReady,propsLoadedAndScattered,pendingSceneAssets]).then(async ()=>{
      if(dead)return
      if (gpu) {
        await gpu.prepare(scene, camera, maps, rider, portalGlow, terrain)
        if (dead) return
        framesUntilReady = 3
        gpuReady = true
        return
      }
      // Defer distance-culled Laoshan / Jietaisi shader pre-compile until after first frames paint
      // so initial ready() never blocks on distant meshes.
      for (const child of scene.children) {
        if (!child.visible && /^(Yakou |Qingshan |Laoshan portal |Jietaisi |Endless road extension)/.test(child.name)) {
          deferredHiddenPrecompile.push(child)
        }
      }
      if(jietaisi)applyJietaisiShadowFade(scene)
      const glowWasVisible = portalGlow.mesh.visible
      portalGlow.mesh.visible = true
      gl?.compile(scene,camera)
      portalGlow.mesh.visible = glowWasVisible
      framesUntilReady=3
    }).catch(error=>fail(String(error)))
    const contact=new T.Mesh(new T.CircleGeometry(1,24),new T.MeshBasicMaterial({
      color:0x223036,transparent:true,opacity:.24,depthWrite:false
    }))
    contact.rotation.x=-Math.PI/2;contact.scale.set(.24,.86,1);contact.position.y=.031;rider.add(contact)
    // Reflection filtering examines direct scene children, not individual bar meshes.
    camera.userData.skipReflection=true
    const cockpit=createCockpit(resolvedHostAppearance);camera.add(cockpit.root)
    const portalGlow=createPortalGlowOverlay();camera.add(portalGlow.mesh)
    scene.add(camera)
    const gateTier = resolveGateQualityTier(opts.quality, gpu?.effectiveEngine === 'webgpu_compat')
    gateLayer = createFoldedPeakGateLayer(scene, gateTier)
    if (laoshanSeason.coastRestore) gateLayer.root.userData.coastRestore = true
    let lastDevicePixelBox: ReturnType<typeof extractDevicePixelBox> = null
    let lastCssW = 0, lastCssH = 0
    let appliedGlWidth = 0, appliedGlHeight = 0, appliedGlDpr = 0
    let targetBufferWidth = Math.max(1, canvas.width || canvas.clientWidth || 1)
    let targetBufferHeight = Math.max(1, canvas.height || canvas.clientHeight || 1)
    let glContinuous = true
    const glDynamic = !gpu
      ? createDynamicResolutionController({
          enabled: Boolean(opts.dynamicResolution),
          targetFps: opts.targetFps ?? 60
        })
      : null
    const resize=()=>{
      if(dead)return
      const w=canvas.clientWidth,h=canvas.clientHeight
      if(!w||!h)return
      lastCssW = w
      lastCssH = h
      const targetBacking=resolveCanvasBackingSize({
        cssWidth: w,
        cssHeight: h,
        devicePixelRatio: typeof devicePixelRatio === 'number' ? devicePixelRatio : 1,
        dprCap,
        maxPixels: pixelBudget,
        devicePixelBox: lastDevicePixelBox
      })
      if(!targetBacking)return
      targetBufferWidth = targetBacking.pixelWidth
      targetBufferHeight = targetBacking.pixelHeight
      const scale = glDynamic?.scale ?? 1.0
      const backing = scale < 0.999
        ? resolveCanvasBackingSize({
            cssWidth: w,
            cssHeight: h,
            devicePixelRatio: typeof devicePixelRatio === 'number' ? devicePixelRatio : 1,
            dprCap: Math.max(0.1, dprCap * scale),
            maxPixels: pixelBudget ? Math.max(100_000, Math.round(pixelBudget * scale * scale)) : undefined,
            devicePixelBox: null
          }) ?? targetBacking
        : targetBacking
      if (gl) {
        const nextAspect = backing.pixelWidth / backing.pixelHeight
        if (
          backing.pixelWidth === appliedGlWidth &&
          backing.pixelHeight === appliedGlHeight &&
          Math.abs(backing.effectiveDpr - appliedGlDpr) < 1e-4 &&
          Math.abs(camera.aspect - nextAspect) < 1e-4
        ) {
          return
        }
        applyRendererBackingSize(gl,camera,backing)
        appliedGlWidth = backing.pixelWidth
        appliedGlHeight = backing.pixelHeight
        appliedGlDpr = backing.effectiveDpr
      }
    }
    if (!gpu) {
      opts.onRuntimeControls?.({
        setTargetFps: fps => glDynamic?.setTargetFps(fps),
        resetDynamicTimers: () => {
          glContinuous = false
          previous = 0
          start = 0
          windows.length = 0
          glDynamic?.resetTimers()
        },
        setDynamicResolution: enabled => {
          const wasDownscaled = glDynamic?.isDownscaled ?? false
          glDynamic?.setEnabled(enabled)
          if (wasDownscaled && !enabled) resizeScheduler ? resizeScheduler.runNow() : resize()
        }
      })
    }
    const onVisibilityChange = () => {
      const visible = typeof document === 'undefined' ? true : !document.hidden
      opts.renderMetrics?.setVisible(visible)
      if (!visible) {
        glContinuous = false
        glDynamic?.resetTimers()
      }
    }
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', onVisibilityChange)
      cleanupVisibility = () => document.removeEventListener('visibilitychange', onVisibilityChange)
    }
    if (gpu) gpu.watchSize(camera)
    else {
      resizeScheduler = createCoalescedResizeScheduler(resize)
      resizeScheduler.runNow()
      observer=new ResizeObserver(entries => {
        const entry = entries?.[0]
        lastDevicePixelBox = entry ? extractDevicePixelBox(entry) : null
        resizeScheduler?.schedule()
      })
      observeElementWithDevicePixels(observer,canvas)
      stopDprObserver=observeDevicePixelRatioChanges(()=>{ lastDevicePixelBox=null; resizeScheduler?.schedule() })
    }
    const desired=new T.Vector3(), look=new T.Vector3(), focus=new T.Vector3(), direction=new T.Vector3()
    const ext=context?.getExtension('WEBGL_debug_renderer_info')
    const webgl=context ? String(ext ? context.getParameter(ext.UNMASKED_RENDERER_WEBGL) : context.getParameter(context.VERSION)) : 'WebGPU'
    const poseOptions: CyclistPoseOptions = {}
    const smoothedCamOffset=new T.Vector3(), smoothedLookOffset=new T.Vector3()
    const soloLateral=activeRoute.closedLoop ? 0 : RIDER_LANE_METERS
    const worldCam=new T.Vector3(), worldLook=new T.Vector3()
    let appliedViewOffsetY = 0, appliedViewW = 0, appliedViewH = 0
    let orbitRemaining=0, turnProgress=0
    let portalWarped = Boolean(opts.motion.current.scenic?.portalWarped)
    // Quantize in the orthographic shadow camera's plane, at one shadow texel.
    const lightBasis=new T.Matrix4().lookAt(keyDir,new T.Vector3(),sunlight.shadow.camera.up)
    const lightRight=new T.Vector3().setFromMatrixColumn(lightBasis,0)
    const lightUp=new T.Vector3().setFromMatrixColumn(lightBasis,1)
    const texel=shadowsEnabled && shadowSize ? (jietaisi ? 44 : 24)/shadowSize : 0
    function tick(now:number) {
      if(dead)return
      const pausedNow = opts.isPaused?.() === true
      if (pausedNow) {
        previous = 0
        start = 0
        windows.length = 0
        glContinuous = false
        glDynamic?.resetTimers()
        gpu?.resetDynamicTimers()
      }
      if(!gpuReady || (opts.shouldRenderFrame && !opts.shouldRenderFrame(now))){
        id=requestAnimationFrame(tick)
        return
      }
      try {
        const frame=opts.store.readLatest()
        const segment=frame?.snapshot.segment_session
        if (opts.distanceScenery && !primaryRoute.closedLoop && frame &&
            (!opts.motion.current.frame || opts.motion.current.frameSessionId !== frame.sessionId)) {
          const restored=resumeDistanceScenery(primaryRoute,pairedRoute,frame)
          opts.motion.current=restored
          activeRoute=restored.scenic?.reversed && pairedRoute ? pairedRoute : primaryRoute
          updateMirrorDirection?.(activeRoute.world?.direction ?? 1)
          portalWarped=!!restored.scenic?.portalWarped
          previous=0
        }
        if (gpu && !frame && !opts.shouldRenderFrame) {
          previous=0
          id=requestAnimationFrame(tick)
          return
        }
        const prevSessionId = opts.motion.current.frameSessionId !== undefined
          ? opts.motion.current.frameSessionId
          : (opts.motion.current.frame?.sessionId ?? null)
        const currSessionId = frame?.sessionId ?? null
        const scenicReset=workoutScenery && prevSessionId !== currSessionId
        const sessionChanged=opts.motion.current.frame !== null && prevSessionId !== currSessionId
        const nextRoute=workoutScenery ? (scenicReset ? primaryRoute : activeRoute)
          : opts.currentRoute?.(segment?.segment_id) ?? activeRoute
        const switched=nextRoute!==activeRoute
        if(switched || scenicReset || sessionChanged){
          portalWarped = false
        }
        if(switched){
          opts.renderMetrics?.suspend(2)
          glContinuous = false
          glDynamic?.resetTimers()
          gpu?.resetDynamicTimers()
          const before=opts.motion.current
          const sameRide=before.frame?.sessionId === frame?.sessionId
          activeRoute=nextRoute
          if(!activeRoute.closedLoop)updateMirrorDirection?.(activeRoute.world?.direction ?? 1)
          workoutGateSolver.reset()
          lastDesktopStepIndex = null
          opts.motion.current=sameRide
            ? { ...initialMotion(TURNAROUND_MARGIN_METERS), crank: before.crank, wheel: before.wheel, rpm: before.rpm, lean: before.lean }
            : initialMotion()
          windows.length=0;start=now
        }
        const exactDistance=opts.isExactDistance?.() ?? opts.exactDistance
        const previousFrame = previous
        const firstFrame = !previous || switched
        const ms=previous ? now-previous : 0
        previous=now;start ||= now
        if((typeof document !== 'undefined' && document.hidden) || ms > 500) {
          start=now
          windows.length=peakDraws=peakTriangles=0
          glContinuous = false
          glDynamic?.resetTimers()
          gpu?.resetDynamicTimers()
        } else if(ms>0 && propsReady && opts.stats && measuring)windows.push(ms)
        const step=frame?.snapshot.activity?.step
        const before=opts.motion.current
        let motion=advanceMotion(before,frame,ms/1000,activeRoute,
          opts.workout || activeRoute.closedLoop ? opts.nextStage(step?.index??-1) : undefined,opts.weightKg(),firstFrame || exactDistance)
        let scenicProgress: number | null = null
        const scenicOpposite = activeRoute === primaryRoute ? pairedRoute : !primaryRoute.closedLoop ? primaryRoute : null
        const scenicEnd = workoutScenery && !activeRoute.closedLoop ? scenicTurnEnd(activeRoute) : null
        if(workoutScenery && !activeRoute.closedLoop){
          const projected=projectWorkoutScenery(before,motion,activeRoute,scenicOpposite,ms/1000)
          motion=projected.motion
          scenicProgress=projected.progress
          if(projected.flipped && scenicOpposite){
            activeRoute=scenicOpposite
            updateMirrorDirection?.(activeRoute.world?.direction ?? 1)
          }
        }
        opts.motion.current=motion
        if(!activeRoute.closedLoop)updateEndlessExtension?.(activeRoute.world?.toWorld(motion.s) ?? motion.s)
        const turning=segment?.phase === 'turnaround' && !activeRoute.closedLoop
        const turnS=segment?.turnaround_meters ?? activeRoute.totalLengthMeters - TURNAROUND_MARGIN_METERS
        const measured=segment?.turnaround_progress ?? 0
        const predicted=measured + (frame?.snapshot.activity?.state === 'running' && !exactDistance
          ? Math.min(.2, motion.frameAge) / TURNAROUND_SECONDS : 0)
        // Repeated Runtime projections can carry the same anchor. Never turn
        // backwards to correct small prediction errors between snapshots.
        const sameArc=before.frame?.sessionId === frame?.sessionId &&
          before.frame?.snapshot.segment_session?.phase === 'turnaround'
        turnProgress=turning ? T.MathUtils.clamp(sameArc && !exactDistance ? Math.max(turnProgress,predicted) : predicted,0,1) : 0
        const progress=scenicProgress ?? turnProgress
        const arc=scenicProgress !== null && scenicEnd !== null ? turnaroundPose(activeRoute.sample(scenicEnd),progress)
          : turning ? turnaroundPose(activeRoute.sample(turnS),progress) : null
        const here=arc ?? activeRoute.sample(motion.s)
        const selfSlot = opts.peerStore?.readSelfSlot() ?? null
        const lateral = selfSlot !== null
          ? resolveSquadLateralMeters(selfSlot, here.widthMeters / 2)
          : soloLateral
        const powerWatts = frame && motion.frameAge <= 2.5 ? liveMetric(frame.snapshot.telemetry.power) : null
        move(rider, here, true, arc ? 0 : lateral)
        peers?.update(activeRoute, motion, ms / 1000, now, frames, segment?.segment_id ?? activeRoute.routeId)
        const anchorPos=rider.position
        tilt.rotation.z = motion.lean + (arc?.turnLean ?? 0)
        poseOptions.dt = ms / 1000
        poseOptions.cadenceRpm = motion.rpm
        poseOptions.powerWatts = powerWatts !== null && powerWatts >= 0 ? powerWatts : undefined
        poseOptions.isCoasting = motion.rpm < 2
        poseOptions.leanAngle = tilt.rotation.z
        rig.pose(motion.crank, motion.wheel, poseOptions)
        const mode=opts.camera(), changed=mode!==cameraMode
        rig.root.visible=mode!=='cockpit';cockpit.root.visible=mode==='cockpit'
        if (cockpit.root.visible) cockpit.update(now, motion, powerWatts, tilt.rotation.z, camera.aspect)
        direction.set(...here.tangent)
        const back=mode==='cockpit' ? -.37 : mode==='scenic' ? 13 : 5.45
        const height=mode==='cockpit' ? 1.53 : mode==='scenic' ? (bamboo ? 6.3 : 8.6) : 2.61
        const side=mode==='scenic' ? (bay ? 3.6 : 1.3) : mode==='cockpit' ? 0 : .18
        desired.set(here.tangent[2]*side,height,-here.tangent[0]*side).addScaledVector(direction,-back)
        // 全景机位把骑手留在右下方剖面图上方。竹林弯道的切线会穿入路外竹丛，
        // 后方机位按道路采样。崂山保留自己的运镜和预瞄距离。
        if(mode==='scenic' && bamboo && !arc){
          lanePosition(desired, activeRoute.sample(motion.s-back), .35)
          desired.sub(anchorPos)
          desired.y+=height
        }
        const lookSample = activeRoute.sample(motion.s+(mode==='cockpit' ? 23 : mode==='scenic' && !bay && !arc ? 10 : 20))
        const lookLateral = selfSlot !== null
          ? resolveSquadLateralMeters(selfSlot, lookSample.widthMeters / 2)
          : soloLateral
        lanePosition(look, lookSample, lookLateral)
        if(mode==='cockpit' && !activeRoute.closedLoop){
          look.copy(anchorPos).addScaledVector(direction,23)
        }else if(arc){
          // Aim along the handlebars in the middle, blending to route preview
          // at both ends so focus stays continuous when the direction flips.
          const degrees=Math.PI*Math.min(1,progress)
          const aim=Math.sin(degrees)
          if(progress>=.5){
            const opposite=workoutScenery ? scenicOpposite : opts.currentRoute?.(segment?.next_segment_id ?? undefined)
            if(opposite && opposite!==activeRoute){
              const exit=scenicProgress !== null && !activeRoute.closedLoop && !opposite.closedLoop && activeRoute.world && opposite.world
                ? (activeRoute.world.toWorld(motion.s) - opposite.world.toWorld(0)) * opposite.world.direction : TURNAROUND_MARGIN_METERS
              lanePosition(look,opposite.sample(exit+20),lateral)
            }else look.copy(anchorPos).addScaledVector(direction,20)
          }
          focus.copy(anchorPos).addScaledVector(direction,20)
          look.lerp(focus,aim)
        }
        look.sub(anchorPos)
        look.y+=mode==='scenic' ? .12 : mode==='cockpit' ? 1.19 : -1.12
        // The lookout camera eases out to frame both hairpins and the tea
        // pavilion, using the same world-space viewpoint in either direction.
        if(!arc && mode==='scenic' && !activeRoute.closedLoop && activeRoute.world &&
            resolveWorldSceneProfile(activeRoute).scenery === 'longjing'){
          const {route:world,toWorld}=activeRoute.world
          const at=toWorld(motion.s)
          if(activeRoute.world.direction===-1){
            const gateway=1-T.MathUtils.smoothstep(Math.abs(motion.s-activeRoute.segmentStartMeters),3,26)
            if(gateway>0){
              // Stay below the camphor canopy and leave headroom for START.
              focus.set(here.tangent[2]*1.1,3.35,-here.tangent[0]*1.1).addScaledVector(direction,-14)
              desired.lerp(focus,gateway)
              look.y=T.MathUtils.lerp(look.y,2.55,gateway)
            }
          }
          const lookout=1-T.MathUtils.smoothstep(Math.abs(at-3280),12,90)
          if(lookout>0){
            focus.fromArray(world.sample(3280).position).add(LONGJING_LOOKOUT_CAM_OFFSET).sub(anchorPos)
            desired.lerp(focus,lookout)
            focus.fromArray(world.sample(3340).position).add(LONGJING_LOOKOUT_LOOK_OFFSET).sub(anchorPos)
            look.lerp(focus,lookout)
          }
          // At the village turn use the open side of the bend rather than
          // looking edge-on into the granite gate from the road tangent.
          const gate=(terrain as { archSite?: { x: number; level: number; z: number } } | undefined)?.archSite
          const village=1-T.MathUtils.smoothstep(Math.abs(at-2025),5,32)
          if(gate && activeRoute.world.direction===-1 && village>0){
            focus.set(gate.x+33,gate.level+16,gate.z-4).sub(anchorPos)
            desired.lerp(focus,village)
            focus.set(gate.x,gate.level+2.4,gate.z).lerp(anchorPos,.32).sub(anchorPos)
            look.lerp(focus,village)
          }
        }
        if(import.meta.env.CYCLESTOP_PACK_MODE !== 'demo' && mode==='scenic' && !activeRoute.closedLoop && activeRoute.world?.route.routeId===coastalWorld){
          lookout(activeRoute, motion.s, desired, look)
        }
        // Gentle pitch-up framing along Jietaisi's final vermilion-wall approach so the 5.1 km Mountain Gate roof
        // ridge stays cleanly below the top HUD capsule when HUD=ON without affecting any other track.
        if(!arc && jietaisi && !activeRoute.closedLoop && (mode==='chase' || mode==='auto')){
          const at = activeRoute.world?.toWorld(motion.s) ?? motion.s
          const templeFrame = T.MathUtils.smoothstep(at, 5140, 5200) * (1 - T.MathUtils.smoothstep(at, 5248, 5295))
          if(templeFrame > 0) look.y += 0.85 * templeFrame
        }
        const widen = mode === 'auto' && !arc ? composeCamera(activeRoute, motion.s, anchorPos, desired, look) : 0
        const portalWarp = Math.abs(motion.s - before.s) > 1000
        const routeJump=prevSessionId !== currSessionId || ms > 250 || portalWarp ||
          (workoutScenery && motion.s < before.s) ||
          (!activeRoute.closedLoop && motion.routeOffset !== undefined &&
            (before.routeOffset === undefined || Math.abs(motion.routeOffset-before.routeOffset) > 1))
        const inspectorJump=exactDistance && motion.s!==before.s
        if(portalWarp)orbitRemaining=0
        else if(arc)orbitRemaining=.55
        else orbitRemaining=Math.max(0,orbitRemaining-ms/1000)
        const orbit=orbitRemaining>0 && mode!=='cockpit'
        const snap=!previousFrame || changed || inspectorJump || portalWarp || (!orbit && (switched || routeJump))
        const blend=snap ? 1 : -Math.expm1(-ms/116)
        if(orbit){
          desired.add(anchorPos);look.add(anchorPos)
          worldCam.lerp(desired,blend);worldLook.lerp(look,blend)
          smoothedCamOffset.copy(worldCam).sub(anchorPos);smoothedLookOffset.copy(worldLook).sub(anchorPos)
        }else{
          smoothedCamOffset.lerp(desired, mode==='cockpit' && (arc || orbitRemaining>0) ? 1 : blend)
          smoothedLookOffset.lerp(look, mode==='cockpit' && (arc || orbitRemaining>0) ? 1 : blend)
          worldCam.copy(anchorPos).add(smoothedCamOffset)
          worldLook.copy(anchorPos).add(smoothedLookOffset)
        }
        camera.position.copy(worldCam)
        focus.copy(worldLook)
        const near=dynamicCameraNear(mode,orbit,detail,motion.s)
        const fov = mode === 'cockpit' ? 62 : mode === 'scenic' ? 56 : 50 + widen
        const rawHudBottom = opts.hudBottomInsetFraction ? opts.hudBottomInsetFraction() : 0
        const hudBottom = Number.isFinite(rawHudBottom) ? Math.max(0, Math.min(0.36, rawHudBottom)) : 0
        const viewW = Math.max(1, lastCssW || canvas.clientWidth || canvas.width || 1)
        const viewH = Math.max(1, lastCssH || canvas.clientHeight || canvas.height || 1)
        const targetViewOffsetY = mode === 'cockpit' || hudBottom <= 0.001 ? 0 : Math.round(viewH * hudBottom * 0.80)
        let projectionDirty = changed || camera.near !== near || camera.fov !== fov
        if (projectionDirty) {
          camera.near=near
          cameraMode=mode;camera.fov=fov
        }
        if (
          targetViewOffsetY !== appliedViewOffsetY ||
          (targetViewOffsetY > 0 && (viewW !== appliedViewW || viewH !== appliedViewH))
        ) {
          appliedViewOffsetY = targetViewOffsetY
          appliedViewW = viewW
          appliedViewH = viewH
          if (targetViewOffsetY > 0) {
            camera.setViewOffset(viewW, viewH, 0, targetViewOffsetY, viewW, viewH)
          } else {
            camera.clearViewOffset()
          }
          projectionDirty = false
        } else if (projectionDirty) {
          camera.updateProjectionMatrix()
        }
        camera.up.copy(up);camera.lookAt(focus)
        const shadowTarget=sunlight.target.position.copy(anchorPos)
        if(texel){
          const x=shadowTarget.dot(lightRight), y=shadowTarget.dot(lightUp)
          shadowTarget.addScaledVector(lightRight,Math.floor(x/texel)*texel-x)
          shadowTarget.addScaledVector(lightUp,Math.floor(y/texel)*texel-y)
        }
        sunlight.position.copy(shadowTarget).addScaledVector(keyDir,jietaisi ? 42 : 28)
        // Unified Folded Peak 4-gate layer (START / SPLIT / FINISH + WORKOUT light curtain across ALL worlds)
        const activeGatePlan = opts.gatePlan?.() ?? null
        const segmentGates =
          !activeRoute.closedLoop && !workoutScenery
            ? buildSegmentGatePlan(activeRoute, activeGatePlan)
            : []
        const hostGateStep = opts.gateStep?.() ?? null
        let activeGateStep: GateStepMessage | null = hostGateStep
        let stepSampleAgeSec = hostGateStep ? Math.max(0, hostGateStep.ageMs / 1000) : motion.frameAge
        if (!activeGateStep && step) {
          const activityState = frame?.snapshot.activity?.state
          const isRunning = activityState === 'running'
          const desktopPartial = opts.workout
            ? resolveDesktopWorkoutGateStep(
                opts.workout,
                step.index,
                step.duration_seconds,
                step.remaining_seconds,
                frame?.snapshot.activity?.intensity_percent ?? 100
              )
            : null
          let transitionId: string | undefined
          let cause: GateStepMessage['cause']
          if (lastDesktopStepIndex !== null && step.index !== lastDesktopStepIndex) {
            transitionId = `${currSessionId ?? 'desktop'}:${step.index}:${++desktopGateSeq}`
            cause = step.index === lastDesktopStepIndex + 1 ? 'advance' : 'skip'
          }
          lastDesktopStepIndex = step.index
          if (desktopPartial) {
            activeGateStep = {
              v: 1,
              type: 'gateStep',
              sessionEpoch: currSessionId ?? 'desktop',
              seq: ++desktopGateSeq,
              poseSeq: frame?.snapshot.runtime?.sequence ?? 0,
              ageMs: Math.round(motion.frameAge * 1000),
              workoutRevision: `${opts.workout!.id}:${opts.workout!.revision}`,
              running: isRunning,
              ...desktopPartial,
              ...(transitionId ? { transitionId, transitionRideM: motion.virtualDistance ?? motion.s, cause } : {})
            }
          } else if (activeRoute.closedLoop) {
            const fallbackNext = opts.nextStage(step.index)
            if (fallbackNext !== undefined) {
              activeGateStep = {
                v: 1,
                type: 'gateStep',
                sessionEpoch: currSessionId ?? 'desktop',
                seq: ++desktopGateSeq,
                poseSeq: frame?.snapshot.runtime?.sequence ?? 0,
                ageMs: Math.round(motion.frameAge * 1000),
                workoutRevision: frame?.snapshot.activity?.workout_id ?? 'workout',
                stepOrdinal: step.index,
                occurrence: 0,
                durationMs: Math.round(step.duration_seconds * 1000),
                remainingMs: Math.round(Math.min(step.remaining_seconds, step.duration_seconds) * 1000),
                running: isRunning,
                nextKind: fallbackNext === null ? 'end' : fallbackNext.targetRatio === null ? 'free' : 'target',
                phase: fallbackNext === null ? 'complete' : fallbackNext.targetRatio === null ? 'free' : 'work',
                targetRatio: fallbackNext === null ? null : fallbackNext.targetRatio,
                ...(transitionId ? { transitionId, transitionRideM: motion.virtualDistance ?? motion.s, cause } : {})
              }
            }
          }
        }
        const workoutGate = activeGateStep
          ? workoutGateSolver.update({
              dt: ms / 1000,
              nowSec: now / 1000,
              speedMps: motion.v,
              unwrappedRideM: motion.virtualDistance ?? motion.s,
              riderS: motion.s,
              routeLengthM: activeRoute.totalLengthMeters,
              closedLoop: activeRoute.closedLoop,
              paused: pausedNow || frame?.snapshot.activity?.state === 'paused',
              step: activeGateStep,
              sampleAgeSec: stepSampleAgeSec,
              nearestSegmentGateDistM: nearestSegmentGateDistanceM(motion.s, segmentGates),
              reducedMotionOrLow: gateTier === 'low' || gateTier === 'webgpu_compat'
            })
          : null
        lastWorkoutGateOutput = workoutGate
        gateLayer?.update({
          route: activeRoute,
          riderS: motion.s,
          segmentGates,
          workoutGate,
          turnaroundMeters: segment?.turnaround_meters ?? null
        })
        if(time && opts.windParticles !== false)time.value=now/1000
        const activePortal = resolveRoutePortalLoop(activeRoute)
        if (motion.scenic?.portalWarped) {
          portalWarped = true
        } else if (
          activePortal &&
          before.frame !== null &&
          before.frame.sessionId === frame?.sessionId &&
          before.s >= activePortal.entryArchMeters &&
          motion.s <= activePortal.exitArchMeters + 50 &&
          before.s - motion.s > 1000
        ) {
          portalWarped = true
        }
        const showExitEligible = Boolean(
          activePortal && (portalWarped || (segment?.active_effort_number ?? 1) >= 2)
        )
        const glow = portalGlowIntensity(motion.s, activePortal, showExitEligible)
        portalGlow.intensity.value = glow
        portalGlow.mesh.visible = glow > 0.004
        if(!activeRoute.closedLoop)updateTea?.(activeRoute.world?.toWorld(motion.s) ?? motion.s, showExitEligible)
        if (summer && updateSummer && !activeRoute.closedLoop) {
          sampleSummer(summer, activeRoute.world?.toWorld(motion.s) ?? motion.s, now * .001)
          updateSummer(camera)
        }
        if (gpu) {
          gpu.render(scene, camera, now, motion, activeRoute, mode, progress, peers?.count ?? 0)
          peakDraws = Math.max(peakDraws, gpu.renderer.info.render.drawCalls)
          peakTriangles = Math.max(peakTriangles, gpu.renderer.info.render.triangles)
        } else if (gl) {
          if(!opts.disableWaterReflection)renderWaterReflection?.(gl,scene,camera,rider)
          gl.render(scene,camera)
          if (typeof document !== 'undefined' && document.hidden) glContinuous = false
        }
        opts.renderMetrics?.onFrame(now, motion.s, frame?.snapshot?.runtime?.sequence)
        frames++
        if(!dead && framesUntilReady>0 && --framesUntilReady===0){
          if (gpu) void gpu.submitted().then(() => {
            if (dead) return
            start=0
            peakDraws=peakTriangles=0
            measuring=true
            opts.renderMetrics?.markReady()
            opts.ready?.()
          }).catch(error => fail(String(error)))
          else {
            opts.renderMetrics?.markReady()
            opts.ready?.()
            scheduleDeferredPrecompile()
          }
        }
        const windowMs = now - start
        if(propsReady && windowMs>=500 && windows.length){
          const sorted=windows.slice().sort((a,b)=>a-b)
          const average=windows.reduce((a,b)=>a+b,0)/windows.length
          const fps = 1000 / average
          if (gpu) {
            gpu.sample(fps, sorted, windowMs)
          } else if (glDynamic) {
            const dyn = glDynamic.sample(fps, glContinuous, windowMs)
            glContinuous = true
            if (dyn.changed) resize()
          }
          const gpuMetrics = gpu?.getMetrics()
          const actualBufferWidth = gpu
            ? (gpuMetrics?.actualWidth ?? canvas.width)
            : (context?.drawingBufferWidth || canvas.width || targetBufferWidth)
          const actualBufferHeight = gpu
            ? (gpuMetrics?.actualHeight ?? canvas.height)
            : (context?.drawingBufferHeight || canvas.height || targetBufferHeight)
          const effectiveTargetWidth = gpu ? (gpuMetrics?.targetWidth ?? targetBufferWidth) : targetBufferWidth
          const effectiveTargetHeight = gpu ? (gpuMetrics?.targetHeight ?? targetBufferHeight) : targetBufferHeight
          const dynamicScaleActive = gpu ? (gpuMetrics?.dynamicScaleActive ?? false) : (glDynamic?.isDownscaled ?? false)
          const effectiveEngine: EffectiveRenderEngine = gpu ? gpu.effectiveEngine : 'webgl2'
          const gpuTier = gpu ? gpu.gpuTier : sanitizeGpuTier({ renderer: webgl })
          const liveDiag = opts.renderMetrics?.getLiveDiagnostics()
          opts.renderMetrics?.updateMeta({
            actualEngine: effectiveEngine,
            gpuTier,
            targetBufferWidth: effectiveTargetWidth,
            targetBufferHeight: effectiveTargetHeight,
            actualBufferWidth,
            actualBufferHeight,
            dynamicScaleActive
          })
          opts.stats?.({
            frames,
            fps,
            frameTimeMs: average,
            p95FrameTimeMs: sorted[Math.ceil(sorted.length*.95)-1],
            drawCalls: gl?.info.render.calls ?? peakDraws,
            triangles: gl?.info.render.triangles ?? peakTriangles,
            webgl,
            archDistance: lastWorkoutGateOutput?.visible ? lastWorkoutGateOutput.distanceM : (motion.arch?.distance ?? null),
            archRemaining: lastWorkoutGateOutput?.visible ? lastWorkoutGateOutput.remainingSec : (motion.arch && step ? Math.max(0,step.remaining_seconds-motion.frameAge) : null),
            effectiveEngine,
            gpuTier,
            targetBufferWidth: effectiveTargetWidth,
            targetBufferHeight: effectiveTargetHeight,
            actualBufferWidth,
            actualBufferHeight,
            dynamicScaleActive,
            longFrameCountOver100ms: liveDiag?.longFrameCountOver100ms
          })
          peakDraws=peakTriangles=0
          windows.length=0;start=now
        }
        if(!dead)id=requestAnimationFrame(tick)
      } catch(error){fail(String(error))}
    }
    id=requestAnimationFrame(tick)
    return dispose
  } catch(error){dispose();throw error}
}

export { initialMotion, workoutNextStage } from './visualMotionModel'
