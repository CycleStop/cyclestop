import { useEffect, useRef, useState } from 'react'
import * as T from 'three'
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'
import {
  applyRendererBackingSize,
  computeEffectiveDpr,
  extractDevicePixelBox,
  HIGH_MAX_PIXEL_BUDGET,
  observeDevicePixelRatioChanges,
  observeElementWithDevicePixels,
  resolveCanvasBackingSize
} from '../../activity/displayScale'
import {
  RIDER_BIKE_SHORT_LABELS,
  RIDER_BODY_SHORT_LABELS,
  RIDER_KIT_SHORT_LABELS,
  RIDER_KIT_SWATCHES,
  type RiderAppearancePreference
} from '../../../../shared/riderAppearance'
import { CYCLIST_BINARY_ASSETS_ENABLED } from '../../activity/cyclist/cyclistBinaryAssets'
import { loadBlenderCyclistAssets } from '../../activity/cyclist/blenderCyclistAssets'
import { createSharedCyclistAssetPool } from '../../activity/cyclist/cyclistTextures'
import {
  riderPackSelectionKey,
  shouldUseProceduralRiderPack,
  type RiderPackSelection
} from '../../activity/cyclist/proceduralRiderAssembler'
import { createRemoteGhostCyclistRig, type RemoteGhostCyclistRig } from '../../activity/remoteGhostRig'
import type { DesktopTheme } from '../../styles/theme'

export type PreviewCameraAngle = 'chase' | 'side' | 'front'

type CameraPreset = {
  readonly label: string
  readonly yaw: number
  readonly pitch: number
  readonly distance: number
  readonly targetY: number
}

// Bike faces +Z, +Y up, drivetrain (right side) is -X.
export const PREVIEW_CAMERA_PRESETS: Readonly<Record<PreviewCameraAngle, CameraPreset>> = {
  chase: {
    label: '追尾视角',
    yaw: -Math.PI * 0.78,
    pitch: 0.20,
    distance: 3.05,
    targetY: 0.78
  },
  side: {
    label: '整车侧视',
    yaw: -Math.PI * 0.50,
    pitch: 0.10,
    distance: 3.24,
    targetY: 0.76
  },
  front: {
    label: '斜前视角',
    yaw: -Math.PI * 0.24,
    pitch: 0.16,
    distance: 2.98,
    targetY: 0.78
  }
}

const CAMERA_ANGLES: readonly PreviewCameraAngle[] = ['chase', 'side', 'front']
const PEDAL_CADENCE_RPM = 75
const CRANK_RAD_PER_SEC = (PEDAL_CADENCE_RPM / 60) * Math.PI * 2
const WHEEL_RATIO = 2.85

type PreviewDebugStats = {
  mountedCount: number
  disposedCount: number
  activeInstances: number
}

declare global {
  interface Window {
    __cyclekitRiderPreviewStats?: PreviewDebugStats
  }
}

function recordPreviewLifecycle(delta: 1 | -1): void {
  if (typeof window === 'undefined') return
  const stats = window.__cyclekitRiderPreviewStats ?? {
    mountedCount: 0,
    disposedCount: 0,
    activeInstances: 0
  }
  if (delta === 1) {
    stats.mountedCount += 1
    stats.activeInstances += 1
  } else {
    stats.disposedCount += 1
    stats.activeInstances = Math.max(0, stats.activeInstances - 1)
  }
  window.__cyclekitRiderPreviewStats = stats
}

export function RiderAppearancePreviewCanvas({
  appearance,
  riderPack,
  theme = 'light',
  initialAngle = 'chase'
}: {
  appearance: RiderAppearancePreference
  riderPack?: RiderPackSelection | null
  theme?: DesktopTheme
  initialAngle?: PreviewCameraAngle
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const rigRef = useRef<RemoteGhostCyclistRig | null>(null)
  const appearanceRef = useRef<RiderAppearancePreference>(appearance)
  appearanceRef.current = appearance
  const riderPackRef = useRef<RiderPackSelection | null | undefined>(riderPack)
  riderPackRef.current = riderPack
  const riderPackKey = riderPackSelectionKey(riderPack)

  const [angle, setAngle] = useState<PreviewCameraAngle>(initialAngle)
  const [webglUnavailable, setWebglUnavailable] = useState(false)
  const [dragging, setDragging] = useState(false)

  const orbitTargetRef = useRef({
    yaw: PREVIEW_CAMERA_PRESETS[initialAngle].yaw,
    pitch: PREVIEW_CAMERA_PRESETS[initialAngle].pitch,
    distance: PREVIEW_CAMERA_PRESETS[initialAngle].distance,
    targetY: PREVIEW_CAMERA_PRESETS[initialAngle].targetY
  })
  const dragStateRef = useRef<{
    active: boolean
    pointerId: number | null
    lastX: number
    lastY: number
  }>({ active: false, pointerId: null, lastX: 0, lastY: 0 })

  const sceneThemeRef = useRef<{
    renderer: T.WebGLRenderer | null
    hemi: T.HemisphereLight | null
    ringMat: T.MeshBasicMaterial | null
    shadowMat: T.ShadowMaterial | null
  }>({ renderer: null, hemi: null, ringMat: null, shadowMat: null })

  const applyCameraPreset = (nextAngle: PreviewCameraAngle) => {
    setAngle(nextAngle)
    const p = PREVIEW_CAMERA_PRESETS[nextAngle]
    orbitTargetRef.current = {
      yaw: p.yaw,
      pitch: p.pitch,
      distance: p.distance,
      targetY: p.targetY
    }
  }

  // Hot-update appearance in-place on the live rig without tearing down the WebGL context
  useEffect(() => {
    const rig = rigRef.current
    if (!rig) return
    rig.setAppearancePreset(appearance)
    rig.updateLod(0, true)
    rig.setRealShadowEnabled(true)
  }, [appearance])

  // Sync studio backdrop / subtle lights with light/dark theme
  useEffect(() => {
    const refs = sceneThemeRef.current
    if (!refs.renderer) return
    const isDark = theme === 'dark'
    refs.renderer.setClearColor(isDark ? 0x131822 : 0xeae6dc, 1)
    if (refs.hemi) {
      refs.hemi.color.setHex(isDark ? 0xcfe2ff : 0xf4f7fc)
      refs.hemi.groundColor.setHex(isDark ? 0x262f3e : 0x8b867c)
      refs.hemi.intensity = isDark ? 0.85 : 0.92
    }
    if (refs.ringMat) {
      refs.ringMat.color.setHex(isDark ? 0x354055 : 0xc8c2b4)
      refs.ringMat.opacity = isDark ? 0.42 : 0.55
    }
    if (refs.shadowMat) {
      refs.shadowMat.opacity = isDark ? 0.36 : 0.22
    }
  }, [theme])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || typeof window === 'undefined') return

    let gl: WebGL2RenderingContext | WebGLRenderingContext | null = null
    try {
      gl =
        canvas.getContext('webgl2', { antialias: true, alpha: false, powerPreference: 'high-performance' }) ??
        canvas.getContext('webgl', { antialias: true, alpha: false })
    } catch {
      gl = null
    }

    if (!gl) {
      setWebglUnavailable(true)
      return
    }

    setWebglUnavailable(false)
    let disposed = false
    let rafId = 0
    let observer: ResizeObserver | undefined
    let stopDprObserver: (() => void) | undefined

    let renderer: T.WebGLRenderer
    try {
      renderer = new T.WebGLRenderer({ canvas, context: gl, antialias: true })
    } catch {
      setWebglUnavailable(true)
      return
    }

    recordPreviewLifecycle(1)

    const isDark = theme === 'dark'
    const PREVIEW_DPR_CAP = 2
    renderer.setPixelRatio(
      computeEffectiveDpr({
        devicePixelRatio: window.devicePixelRatio || 1,
        dprCap: PREVIEW_DPR_CAP,
        cssWidth: canvas.clientWidth,
        cssHeight: canvas.clientHeight,
        maxPixels: HIGH_MAX_PIXEL_BUDGET
      })
    )
    renderer.outputColorSpace = T.SRGBColorSpace
    renderer.toneMapping = T.ACESFilmicToneMapping
    renderer.toneMappingExposure = 1.08
    renderer.shadowMap.enabled = true
    renderer.shadowMap.type = T.PCFSoftShadowMap
    renderer.setClearColor(isDark ? 0x131822 : 0xeae6dc, 1)

    const scene = new T.Scene()
    const camera = new T.PerspectiveCamera(36, 1, 0.08, 40)

    const pmrem = new T.PMREMGenerator(renderer)
    const roomEnv = new RoomEnvironment()
    const envTarget = pmrem.fromScene(roomEnv, 0.04)
    scene.environment = envTarget.texture
    roomEnv.dispose()

    const hemi = new T.HemisphereLight(
      isDark ? 0xcfe2ff : 0xf4f7fc,
      isDark ? 0x262f3e : 0x8b867c,
      isDark ? 0.85 : 0.92
    )
    scene.add(hemi)

    const keyLight = new T.DirectionalLight(0xfff6e8, 2.35)
    keyLight.position.set(-2.8, 4.6, 2.6)
    keyLight.castShadow = true
    keyLight.shadow.mapSize.set(1024, 1024)
    Object.assign(keyLight.shadow.camera, {
      left: -1.8,
      right: 1.8,
      top: 1.8,
      bottom: -1.8,
      near: 0.5,
      far: 12
    })
    keyLight.shadow.bias = -0.0004
    keyLight.shadow.normalBias = 0.015
    keyLight.shadow.radius = 2.0
    scene.add(keyLight, keyLight.target)

    const rimLight = new T.DirectionalLight(0xc8e4ff, 0.95)
    rimLight.position.set(2.6, 2.4, -3.0)
    scene.add(rimLight)

    const fillLight = new T.DirectionalLight(0xf6ede0, 0.45)
    fillLight.position.set(2.2, 1.5, 2.4)
    scene.add(fillLight)

    // Clean architectural studio floor: real shadow catcher + subtle turntable ring
    const shadowGeo = new T.CircleGeometry(2.6, 48)
    const shadowMat = new T.ShadowMaterial({ opacity: isDark ? 0.36 : 0.22 })
    const shadowFloor = new T.Mesh(shadowGeo, shadowMat)
    shadowFloor.rotation.x = -Math.PI / 2
    shadowFloor.position.y = 0.001
    shadowFloor.receiveShadow = true
    scene.add(shadowFloor)

    const ringGeo = new T.RingGeometry(1.14, 1.175, 64)
    const ringMat = new T.MeshBasicMaterial({
      color: isDark ? 0x354055 : 0xc8c2b4,
      transparent: true,
      opacity: isDark ? 0.42 : 0.55,
      depthWrite: false
    })
    const ringMesh = new T.Mesh(ringGeo, ringMat)
    ringMesh.rotation.x = -Math.PI / 2
    ringMesh.position.y = 0.002
    scene.add(ringMesh)

    sceneThemeRef.current = { renderer, hemi, ringMat, shadowMat }

    const pool = createSharedCyclistAssetPool(undefined, undefined, riderPackRef.current)
    const rig = createRemoteGhostCyclistRig(pool, 0, false, appearanceRef.current, 'garage')
    rig.updateLod(0, true)
    rig.setRealShadowEnabled(true)
    scene.add(rig.root)
    rigRef.current = rig

    // Pre-warm Blender sculpted character/gear and GLB bike library only when official binary
    // rider is active; demo mode or explicit open riderPack (e.g. rider/basic) mounts the shared
    // procedural rider + bike assembler synchronously with zero GLB.
    if (CYCLIST_BINARY_ASSETS_ENABLED && !shouldUseProceduralRiderPack(riderPackRef.current)) {
      void Promise.all([
        loadBlenderCyclistAssets(appearanceRef.current.bodyProfileId),
        pool.loadBikeModelTemplate('aero-ssr-lite'),
        pool.loadBikeModelTemplate('climbing-feather-sl'),
        pool.loadBikeModelTemplate('endurance-roubaix-gt'),
        pool.loadBikeModelTemplate('pacer-cyan-aero')
      ]).catch(() => undefined)
    }

    const resize = (entries?: ResizeObserverEntry[]) => {
      if (disposed) return
      const w = canvas.clientWidth
      const h = canvas.clientHeight
      if (!w || !h) return
      const backing = resolveCanvasBackingSize({
        cssWidth: w,
        cssHeight: h,
        devicePixelRatio: window.devicePixelRatio || 1,
        dprCap: PREVIEW_DPR_CAP,
        maxPixels: HIGH_MAX_PIXEL_BUDGET,
        devicePixelBox: extractDevicePixelBox(entries?.[0])
      })
      if (!backing) return
      applyRendererBackingSize(renderer, camera, backing)
    }

    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(resize)
      observeElementWithDevicePixels(observer, canvas)
    }
    stopDprObserver = observeDevicePixelRatioChanges(() => resize())
    resize()

    const currentOrbit = { ...orbitTargetRef.current }
    let crank = 0.4
    let wheel = 0
    let frameIdx = 0
    let prevTime = performance.now()

    const onContextLost = (event: Event) => {
      event.preventDefault()
      if (!disposed) setWebglUnavailable(true)
    }
    canvas.addEventListener('webglcontextlost', onContextLost)

    const tick = (now: number) => {
      if (disposed) return
      const dt = Math.min(0.05, Math.max(0.001, (now - prevTime) / 1000))
      prevTime = now

      crank = (crank + CRANK_RAD_PER_SEC * dt) % (Math.PI * 2)
      wheel = (wheel + CRANK_RAD_PER_SEC * WHEEL_RATIO * dt) % (Math.PI * 2)

      rig.pose(
        crank,
        wheel,
        { dt, cadenceRpm: PEDAL_CADENCE_RPM, powerWatts: 185, isCoasting: false },
        frameIdx++,
        0
      )

      const target = orbitTargetRef.current
      const blend = 1 - Math.exp(-dt * 11)
      currentOrbit.yaw += (target.yaw - currentOrbit.yaw) * blend
      currentOrbit.pitch += (target.pitch - currentOrbit.pitch) * blend
      currentOrbit.distance += (target.distance - currentOrbit.distance) * blend
      currentOrbit.targetY += (target.targetY - currentOrbit.targetY) * blend

      const horiz = currentOrbit.distance * Math.cos(currentOrbit.pitch)
      camera.position.set(
        horiz * Math.sin(currentOrbit.yaw),
        currentOrbit.targetY + currentOrbit.distance * Math.sin(currentOrbit.pitch),
        horiz * Math.cos(currentOrbit.yaw)
      )
      camera.lookAt(0, currentOrbit.targetY, 0.04)

      renderer.render(scene, camera)
      rafId = requestAnimationFrame(tick)
    }

    rafId = requestAnimationFrame(tick)

    return () => {
      disposed = true
      cancelAnimationFrame(rafId)
      observer?.disconnect()
      stopDprObserver?.()
      canvas.removeEventListener('webglcontextlost', onContextLost)
      rigRef.current = null
      sceneThemeRef.current = { renderer: null, hemi: null, ringMat: null, shadowMat: null }
      scene.remove(rig.root)
      rig.dispose()
      pool.dispose()
      shadowGeo.dispose()
      shadowMat.dispose()
      ringGeo.dispose()
      ringMat.dispose()
      keyLight.shadow.dispose()
      scene.environment = null
      envTarget.dispose()
      pmrem.dispose()
      renderer.dispose()
      recordPreviewLifecycle(-1)
    }
  }, [riderPackKey])

  const handlePointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    dragStateRef.current = {
      active: true,
      pointerId: event.pointerId,
      lastX: event.clientX,
      lastY: event.clientY
    }
    setDragging(true)
    event.currentTarget.setPointerCapture?.(event.pointerId)
  }

  const handlePointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragStateRef.current
    if (!drag.active) return
    const dx = event.clientX - drag.lastX
    const dy = event.clientY - drag.lastY
    drag.lastX = event.clientX
    drag.lastY = event.clientY
    orbitTargetRef.current = {
      ...orbitTargetRef.current,
      yaw: orbitTargetRef.current.yaw - dx * 0.0095,
      pitch: Math.max(0.04, Math.min(0.68, orbitTargetRef.current.pitch + dy * 0.006))
    }
  }

  const endDrag = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragStateRef.current.active) return
    if (dragStateRef.current.pointerId !== null) {
      try {
        event.currentTarget.releasePointerCapture?.(dragStateRef.current.pointerId)
      } catch {
        // Ignore if pointer capture was already released
      }
    }
    dragStateRef.current = { active: false, pointerId: null, lastX: 0, lastY: 0 }
    setDragging(false)
  }

  const [kitPrimary, kitSecondary] = RIDER_KIT_SWATCHES[appearance.kitId]

  return (
    <div className="wb-garage-stage" data-testid="rider-preview-stage">
      {webglUnavailable ? (
        <div className="wb-garage-stage__fallback" data-testid="rider-preview-fallback">
          <div className="wb-garage-stage__fallback-swatch" aria-hidden="true">
            <span style={{ background: kitPrimary }} />
            <span style={{ background: kitSecondary }} />
          </div>
          <strong>{RIDER_BODY_SHORT_LABELS[appearance.bodyProfileId]}</strong>
          <span>{RIDER_KIT_SHORT_LABELS[appearance.kitId]} · {RIDER_BIKE_SHORT_LABELS[appearance.bikeModelId]}</span>
          <small>当前环境不支持 WebGL 实时预览，保存后将在 3D 骑行场景中生效</small>
        </div>
      ) : (
        <canvas
          ref={canvasRef}
          className={dragging ? 'wb-garage-stage__canvas is-dragging' : 'wb-garage-stage__canvas'}
          aria-label="3D 车手与战车实时预览，支持鼠标左右拖拽旋转"
          data-testid="rider-preview-canvas"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
        />
      )}

      <div className="wb-garage-stage__hint">拖拽 360° 旋转查看</div>

      <div className="wb-garage-stage__angles" role="group" aria-label="快捷预览机位">
        {CAMERA_ANGLES.map(id => (
          <button
            key={id}
            type="button"
            className={angle === id ? 'wb-garage-angle-btn is-active' : 'wb-garage-angle-btn'}
            onClick={() => applyCameraPreset(id)}
            data-testid={`garage-angle-${id}`}
            aria-pressed={angle === id}
          >
            {PREVIEW_CAMERA_PRESETS[id].label}
          </button>
        ))}
      </div>
    </div>
  )
}
