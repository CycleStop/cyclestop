import type { CameraMode } from '../renderer/src/activity/cameraModes'
import {
  normalizeBaseGraphicsPreset,
  normalizeGraphicsPreset,
  normalizeRenderEngine,
  normalizeResolutionPreset,
  normalizeSceneDetail
} from '../shared/graphicsPreferences'
import { createSyntheticPreviewPose } from './posePipe'
import { createMobilePortBridge } from './portBridge'
import {
  DEFAULT_MOBILE_WORLD_ID,
  normalizeCameraMode,
  normalizeLaoshanSummer,
  normalizeLongjingSpring,
  normalizeSayramSeason,
  normalizeQualityTier,
  parseRiderAppearanceFromSearchParams,
  serializeOutboundMessage,
  type ConfigMessage,
  type GatePlanMessage,
  type GateStepMessage,
  type MobileQualityTier,
  type PoseMessage,
  type OutboundMessage
} from './protocol'
import { createMobileViewportController, type MobileWebGpuOptions } from './viewportController'
import { AVAILABLE_MOBILE_WORLDS } from './worldCatalog'

declare const __CYCLEKIT_MOBILE_3D_PREVIEW__: boolean | undefined
const PREVIEW_BUILD_ENABLED =
  typeof __CYCLEKIT_MOBILE_3D_PREVIEW__ === 'boolean'
    ? __CYCLEKIT_MOBILE_3D_PREVIEW__
    : Boolean(import.meta.env?.DEV)

type CycleKitMobile3dGlobal = {
  getState: () => ReturnType<ReturnType<typeof createMobileViewportController>['getState']>
  switchWorld: (worldId: string) => Promise<void>
  setTier: (tier: MobileQualityTier) => Promise<void>
  setCamera: (cameraMode: CameraMode) => Promise<void>
  setFpsCap: (fps: number) => void
  setHudBottomInset: (fraction: number) => void
  pushGatePlan: (plan: GatePlanMessage) => boolean
  pushGateStep: (step: GateStepMessage) => boolean
  flushRenderSummary: () => Promise<void>
  rebuild: () => Promise<void>
  simulateContextLoss?: () => Promise<void>
  pause: () => Promise<void>
  resume: () => Promise<void>
  dispose: () => void
  availableWorlds: typeof AVAILABLE_MOBILE_WORLDS
}

type DirectPoseHandler = (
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
) => boolean

type IosWebkitHost = {
  messageHandlers?: {
    cyclekit3dOut?: {
      postMessage(payload: string): void
    }
  }
}

declare global {
  interface Window {
    __cyclekitMobile3d?: CycleKitMobile3dGlobal
    __p3dPose?: DirectPoseHandler
    webkit?: IosWebkitHost
  }
}

function parseBoolParam(params: URLSearchParams, key: string): boolean | undefined {
  const raw = params.get(key)
  if (raw === '1' || raw === 'true') return true
  if (raw === '0' || raw === 'false') return false
  return undefined
}

function parseNumParam(params: URLSearchParams, key: string): number | undefined {
  const raw = params.get(key)
  if (raw === null || raw === '') return undefined
  const n = Number(raw)
  return Number.isFinite(n) ? n : undefined
}

export function readBootParams(
  allowPreview: boolean,
  search: string = typeof window !== 'undefined' ? window.location.search : ''
): {
  worldId: string
  tier: MobileQualityTier
  cameraMode: CameraMode
  hudBottomInset: number
  showPreviewBar: boolean
  forcePreview: boolean
  distanceScenery: boolean
  initialConfigPatch: Partial<Omit<ConfigMessage, 'type'>>
} {
  const params = new URLSearchParams(search)
  const worldId = params.get('world')?.trim() || DEFAULT_MOBILE_WORLD_ID
  const tier = normalizeQualityTier(params.get('tier')) ?? 3
  const cameraMode = normalizeCameraMode(params.get('camera')) ?? 'chase'
  const rawInset = Number(params.get('hudBottomInset') ?? '0')
  const hudBottomInset = Number.isFinite(rawInset) ? Math.max(0, Math.min(0.36, rawInset)) : 0
  const showPreviewBar = allowPreview && (params.get('hud') === '1' || params.get('preview') === '1')
  const forcePreview = allowPreview && params.get('preview') === '1'

  const engineRaw = params.get('engine')
  const shadows = parseBoolParam(params, 'shadows')
  const windParticles = parseBoolParam(params, 'wind')
  const waterReflections = parseBoolParam(params, 'waterRefl')
  const msaa = parseBoolParam(params, 'msaa')
  const dynamicResolution = parseBoolParam(params, 'dynRes')
  const fpsCap = parseNumParam(params, 'fpsCap')
  const maxPixels = parseNumParam(params, 'maxPixels')
  const deviceMaxPixels = parseNumParam(params, 'deviceMaxPixels')
  const dprCap = parseNumParam(params, 'dprCap')
  const shadowMapCap = parseNumParam(params, 'shadowMapCap')
  const sceneDetailRaw = params.get('sceneDetail')
  const resPresetRaw = params.get('resPreset')
  const presetRaw = params.get('preset')
  const basePresetRaw = params.get('basePreset')
  const laoshanSummer = normalizeLaoshanSummer(params.get('laoshanSummer'))
  const longjingSpring = normalizeLongjingSpring(params.get('longjingSpring'))
  const sayramSeason = normalizeSayramSeason(params.get('sayramSeason'))
  const riderAppearance = parseRiderAppearanceFromSearchParams(params)
  const platformRaw = params.get('platform')
  const appVersion = params.get('appVersion')?.trim() || undefined
  const buildNumber = params.get('buildNumber')?.trim() || undefined

  const initialConfigPatch: Partial<Omit<ConfigMessage, 'type'>> = {
    ...(engineRaw ? { renderEngine: normalizeRenderEngine(engineRaw) } : {}),
    ...(shadows !== undefined ? { shadows } : {}),
    ...(windParticles !== undefined ? { windParticles } : {}),
    ...(waterReflections !== undefined ? { waterReflections } : {}),
    ...(msaa !== undefined ? { msaa } : {}),
    ...(dynamicResolution !== undefined ? { dynamicResolution } : {}),
    ...(fpsCap !== undefined ? { fpsCap } : {}),
    ...(maxPixels !== undefined ? { maxPixels } : {}),
    ...(deviceMaxPixels !== undefined ? { deviceMaxPixels } : {}),
    ...(dprCap !== undefined ? { dprCap } : {}),
    ...(shadowMapCap !== undefined ? { shadowMapCap } : {}),
    ...(sceneDetailRaw ? { sceneDetail: normalizeSceneDetail(sceneDetailRaw) } : {}),
    ...(resPresetRaw ? { resolutionPreset: normalizeResolutionPreset(resPresetRaw) } : {}),
    ...(presetRaw ? { preset: normalizeGraphicsPreset(presetRaw) } : {}),
    ...(basePresetRaw ? { basePreset: normalizeBaseGraphicsPreset(basePresetRaw) } : {}),
    ...(laoshanSummer === 'sunny' || laoshanSummer === 'shower' ? { laoshanSummer } : {}),
    ...(sayramSeason ? { sayramSeason } : {}),
    ...(longjingSpring === 'clear' || longjingSpring === 'after' ? { longjingSpring } : {}),
    ...(riderAppearance ? { riderAppearance } : {}),
    ...(platformRaw === 'ipados' || platformRaw === 'android' ? { platform: platformRaw } : {}),
    ...(appVersion ? { appVersion } : {}),
    ...(buildNumber ? { buildNumber } : {})
  }

  return {
    worldId,
    tier,
    cameraMode,
    hudBottomInset,
    showPreviewBar,
    forcePreview,
    distanceScenery: params.get('projection') === 'distance',
    initialConfigPatch
  }
}

export function emitBootReady(
  targetWindow: Pick<Window, 'webkit'>,
  bridge: Pick<ReturnType<typeof createMobilePortBridge>, 'send'>
): void {
  const message: OutboundMessage = { type: 'boot_ready', gatesV1: true }
  const iosOut = targetWindow.webkit?.messageHandlers?.cyclekit3dOut
  if (iosOut && typeof iosOut.postMessage === 'function') {
    try {
      iosOut.postMessage(serializeOutboundMessage(message))
      return
    } catch {
      // Fallback to MessagePort bridge if WKScriptMessageHandler fails.
    }
  }
  bridge.send(message)
}

export function bootMobile3DViewport(host?: {
  webGpu?: MobileWebGpuOptions
  onEvent?(message: OutboundMessage): void
  onPortPose?(pose: PoseMessage, accepted: boolean): void
  disablePreview?: boolean
}) {
  const stage = document.getElementById('cyclekit-3d-stage')
  if (!stage) {
    throw new Error('Missing #cyclekit-3d-stage mount container')
  }

  const allowPreview = PREVIEW_BUILD_ENABLED && !host?.disablePreview
  let previewBar: HTMLDivElement | null = null
  const {
    worldId,
    tier,
    cameraMode,
    hudBottomInset,
    showPreviewBar,
    forcePreview,
    distanceScenery,
    initialConfigPatch
  } = readBootParams(allowPreview)
  let previewTimer: number | null = null
  let previewFallbackTimer: number | null = null
  let previewSeq = 0
  let previewStartMs = performance.now()
  let previewStatsEl: HTMLSpanElement | null = null
  let disposed = false

  function stopPreviewCruise() {
    if (!PREVIEW_BUILD_ENABLED) return
    if (previewTimer !== null) {
      window.clearInterval(previewTimer)
      previewTimer = null
    }
    if (previewFallbackTimer !== null) {
      window.clearTimeout(previewFallbackTimer)
      previewFallbackTimer = null
    }
  }

  function startPreviewCruise() {
    if (!allowPreview) return
    if (disposed || previewTimer !== null || bridge.isConnected()) return
    previewStartMs = performance.now()
    previewTimer = window.setInterval(() => {
      if (disposed || bridge.isConnected()) {
        stopPreviewCruise()
        return
      }
      const nowMs = performance.now()
      const elapsedS = (nowMs - previewStartMs) / 1000
      previewSeq += 1
      controller.pushPose(createSyntheticPreviewPose(previewSeq, elapsedS, nowMs))
    }, 50)
  }

  const handleOutbound = (message: OutboundMessage) => {
    host?.onEvent?.(message)
    bridge.send(message)
    if (allowPreview && previewStatsEl && message.type === 'stats') {
      const glslSuffix = message.lastGlslError ? ` (${message.lastGlslError})` : ''
      previewStatsEl.textContent =
        `${message.worldId} · T${message.tier} · ${message.fps.toFixed(1)}fps (${message.frameTimeMs.toFixed(1)}ms) · DC ${message.drawCalls} · Tri ${message.triangles} · Rebuilds ${message.rebuildCount} · GLSL err ${message.glslErrors}${glslSuffix}`
    }
  }

  const controller = createMobileViewportController({
    container: stage,
    distanceScenery,
    webGpu: host?.webGpu,
    initialWorldId: worldId,
    initialTier: tier,
    initialCameraMode: cameraMode,
    initialHudBottomInset: hudBottomInset,
    initialConfigPatch,
    onEvent: handleOutbound
  })

  const bridge = createMobilePortBridge({
    target: window,
    onHostConnected: reconnected => {
      stopPreviewCruise()
      if (allowPreview && previewBar) {
        previewBar.dataset.visible = 'false'
        previewBar.style.display = 'none'
      }
      if (reconnected) {
        const state = controller.getState()
        const lastReady = controller.getLastReadyMessage()
        if (state.ready && lastReady && (lastReady.generation === undefined || lastReady.generation === state.generation)) {
          bridge.send(lastReady)
        }
      }
    },
    onInbound: message => {
      if (message.type === 'pose') {
        const accepted = controller.pushPose(message)
        host?.onPortPose?.(message, accepted)
      } else if (message.type === 'config' || message.type === 'init') {
        void controller.updateConfig(message)
      } else if (message.type === 'control') {
        if (PREVIEW_BUILD_ENABLED && !allowPreview && message.action === 'simulateContextLoss') return
        void controller.handleControl(message.action, message.cameraMode)
      } else if (message.type === 'squad_peers') {
        controller.updateSquadPeers(message)
      } else if (message.type === 'gatePlan') {
        controller.updateGatePlan(message)
      } else if (message.type === 'gateStep') {
        controller.updateGateStep(message)
      }
    },
    onInvalidMessage: () => {
      bridge.send({ type: 'error', code: 'INVALID_MESSAGE', message: 'Malformed inbound port message' })
    }
  })

  const disposeViewport = () => {
    if (disposed) return
    disposed = true
    stopPreviewCruise()
    bridge.dispose()
    controller.dispose()
  }

  if (allowPreview && showPreviewBar) {
    const existing = document.getElementById('cyclekit-3d-preview-bar')
    if (existing) {
      previewBar = existing as HTMLDivElement
    } else {
      previewBar = document.createElement('div')
      previewBar.id = 'cyclekit-3d-preview-bar'
      Object.assign(previewBar.style, {
        position: 'fixed',
        left: '12px',
        bottom: '12px',
        right: '12px',
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: '8px',
        padding: '8px 12px',
        borderRadius: '12px',
        background: 'rgba(13, 22, 29, 0.78)',
        color: '#eef6fa',
        fontSize: '12px',
        zIndex: '10'
      })
      const root = document.getElementById('cyclekit-3d-root') ?? document.body
      root?.appendChild?.(previewBar)
    }
    previewBar.dataset.visible = 'true'
    const worldSelect = document.createElement('select')
    for (const item of AVAILABLE_MOBILE_WORLDS) {
      const option = document.createElement('option')
      option.value = item.worldId
      option.textContent = `${item.worldId} · ${item.name}`
      if (item.worldId === worldId) option.selected = true
      worldSelect.appendChild(option)
    }
    worldSelect.addEventListener('change', () => {
      void controller.updateConfig({ worldId: worldSelect.value })
    })

    const tierSelect = document.createElement('select')
    for (const t of [1, 2, 3] as const) {
      const option = document.createElement('option')
      option.value = String(t)
      option.textContent = `Tier ${t}`
      if (t === tier) option.selected = true
      tierSelect.appendChild(option)
    }
    tierSelect.addEventListener('change', () => {
      const nextTier = normalizeQualityTier(tierSelect.value)
      if (nextTier) void controller.updateConfig({ qualityTier: nextTier })
    })

    const pauseBtn = document.createElement('button')
    pauseBtn.textContent = '暂停/恢复'
    pauseBtn.addEventListener('click', () => {
      const paused = controller.getState().paused
      void controller.handleControl(paused ? 'resume' : 'pause')
    })

    const lossBtn = document.createElement('button')
    lossBtn.textContent = '模拟上下文丢失'
    lossBtn.addEventListener('click', () => {
      void controller.handleControl('simulateContextLoss')
    })

    previewStatsEl = document.createElement('span')
    previewStatsEl.id = 'cyclekit-3d-preview-stats'
    previewStatsEl.textContent = 'Loading 3D viewport...'

    previewBar.append(worldSelect, tierSelect, pauseBtn, lossBtn, previewStatsEl)
  }

  // Zero-allocation direct scalar pose fast path invoked by iOS Native host (`evaluateJavaScript`).
  window.__p3dPose = (seq, speedMps, powerW, cadenceRpm, gradePct, distanceM, routeS, elapsedSec, tsMs, segmentId, turnaroundProgress) => {
    if (disposed) return false
    stopPreviewCruise()
    return controller.pushRawPose(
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
  }

  const globalApi: CycleKitMobile3dGlobal = {
    getState: () => controller.getState(),
    switchWorld: nextWorldId => controller.updateConfig({ worldId: nextWorldId }),
    setTier: nextTier => controller.updateConfig({ qualityTier: nextTier }),
    setCamera: nextCamera => controller.handleControl('setCamera', nextCamera),
    setFpsCap: fps => controller.setFpsCap(fps),
    setHudBottomInset: fraction => controller.setHudBottomInset(fraction),
    pushGatePlan: plan => controller.updateGatePlan(plan),
    pushGateStep: step => controller.updateGateStep(step),
    flushRenderSummary: () => controller.handleControl('flushRenderSummary'),
    rebuild: () => controller.handleControl('rebuild'),
    pause: () => controller.handleControl('pause'),
    resume: () => controller.handleControl('resume'),
    dispose: disposeViewport,
    availableWorlds: AVAILABLE_MOBILE_WORLDS
  }
  if (allowPreview) {
    globalApi.simulateContextLoss = () => controller.handleControl('simulateContextLoss')
  }
  window.__cyclekitMobile3d = globalApi

  window.addEventListener('beforeunload', disposeViewport)

  // Notify native host immediately once module listeners & JS bridge hooks are installed.
  emitBootReady(window, bridge)

  void controller.start().then(() => {
    if (disposed || !allowPreview) return
    if (forcePreview) {
      startPreviewCruise()
    } else {
      // Standalone browser preview fallback if no mobile host connects shortly after load.
      previewFallbackTimer = window.setTimeout(() => {
        previewFallbackTimer = null
        if (!disposed && !bridge.isConnected()) startPreviewCruise()
      }, 800)
    }
  })
  return controller
}
