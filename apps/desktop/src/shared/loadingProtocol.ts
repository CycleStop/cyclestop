export type LoadingStageId =
  | 'boot'
  | 'gpu_init'
  | 'world_and_rider'
  | 'materials_and_batch'
  | 'pipeline_compile'
  | 'shadow_reflection'
  | 'first_frame'

export const LOADING_STAGE_ORDER: readonly LoadingStageId[] = Object.freeze([
  'boot',
  'gpu_init',
  'world_and_rider',
  'materials_and_batch',
  'pipeline_compile',
  'shadow_reflection',
  'first_frame'
])

export const LOADING_STAGE_RANGES: Readonly<Record<LoadingStageId, readonly [number, number]>> = Object.freeze({
  boot: Object.freeze([0.0, 0.10] as const),
  gpu_init: Object.freeze([0.10, 0.15] as const),
  world_and_rider: Object.freeze([0.15, 0.38] as const),
  materials_and_batch: Object.freeze([0.38, 0.52] as const),
  pipeline_compile: Object.freeze([0.52, 0.84] as const),
  shadow_reflection: Object.freeze([0.84, 0.94] as const),
  first_frame: Object.freeze([0.94, 1.00] as const)
})

export const DEFAULT_STAGE_LABELS_ZH: Readonly<Record<LoadingStageId, string>> = Object.freeze({
  boot: '正在准备 3D 视口…',
  gpu_init: '正在初始化图形设备…',
  world_and_rider: '正在加载赛道地形与车手…',
  materials_and_batch: '正在构建材质与沿途景物…',
  pipeline_compile: '正在预编译沿途光影…',
  shadow_reflection: '正在预热阴影与反射通道…',
  first_frame: '正在提交首帧画面…'
})

export type LoadingStatusMessage = {
  type: 'loading_status'
  generation: number
  stage: LoadingStageId
  stageProgress: number
  overallProgress: number
  labelZh: string
  elapsedMs: number
}

export type StageTimingMap = Partial<Record<LoadingStageId, number>>

export type ExpectedLoadTier = 'fast' | 'standard' | 'cold_heavy'
export type SceneComplexityTier = 'light' | 'medium' | 'heavy'
export type LoadingPhase = 'phase1_intro' | 'phase2_progress' | 'phase3_briefing'

export interface LoadExpectationSignal {
  expectedLoadTier: ExpectedLoadTier
  estimatedMsRange: [number, number]
  cacheWarmth: 'cold' | 'warm'
  sceneComplexity: SceneComplexityTier
  reasons: readonly string[]
}

export type LoadExpectationInput = {
  sceneComplexity: SceneComplexityTier
  cacheWarmth: 'cold' | 'warm'
  isLowRamDevice?: boolean
  isMobile?: boolean
  isIntegratedOrSoftwareGpu?: boolean
  hasHeavyVisuals?: boolean
  effectiveEngine?: 'webgpu' | 'webgpu_compat' | 'webgl2'
  emaStartupMs?: number | null
}

export type LoadingHistoryEntry = {
  warmKeys: string[]
  emaBySceneKey: Record<string, number>
  samplesBySceneKey: Record<string, number[]>
}

export const LOADING_PHASE_TIMINGS = Object.freeze({
  fastMinHoldMs: 600,
  phase1EndMs: 2_000,
  phase3DefaultStartMs: 8_000,
  phase3ColdHeavyStartMs: 3_500,
  escapeHatchStartMs: 15_000,
  hardBudgetMs: 20_000,
  readyFillDurationMs: 180,
  revealFadeDurationMs: 350
})

export function isLoadingStageId(value: unknown): value is LoadingStageId {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(LOADING_STAGE_RANGES, value)
}

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(1, value))
}

export function computeOverallProgress(stage: LoadingStageId, stageProgress: number): number {
  const [start, end] = LOADING_STAGE_RANGES[stage]
  const clamped = clamp01(stageProgress)
  return clamp01(start + (end - start) * clamped)
}

/**
 * Maps legacy Chinese status strings from 3D engines into structured 7-stage progress
 * so both structured and string-only call sites stay strictly monotonic.
 */
export function parseLegacyStatusMessage(raw: string): {
  stage: LoadingStageId
  stageProgress: number
  labelZh: string
} {
  const trimmed = raw.trim()
  if (!trimmed) {
    return { stage: 'first_frame', stageProgress: 1, labelZh: DEFAULT_STAGE_LABELS_ZH.first_frame }
  }
  const pctMatch = trimmed.match(/(\d{1,3})\s*%/)
  const pct = pctMatch ? clamp01(Number(pctMatch[1]) / 100) : null
  if (trimmed.includes('WebGPU') && (trimmed.includes('检查') || trimmed.includes('设备'))) {
    return { stage: 'gpu_init', stageProgress: 0.4, labelZh: trimmed }
  }
  if (trimmed.includes('重建') || trimmed.includes('恢复')) {
    return { stage: 'boot', stageProgress: 0.5, labelZh: trimmed }
  }
  if (trimmed.includes('车手') || trimmed.includes('战车')) {
    return { stage: 'world_and_rider', stageProgress: 0.72, labelZh: trimmed }
  }
  if (trimmed.includes('地标') || trimmed.includes('地形') || trimmed.includes('加载')) {
    return { stage: 'world_and_rider', stageProgress: 0.35, labelZh: trimmed }
  }
  if (trimmed.includes('天空') || trimmed.includes('山体') || trimmed.includes('道路') || trimmed.includes('风场')) {
    if (trimmed.includes('预编译')) {
      return { stage: 'pipeline_compile', stageProgress: pct ?? 0.08, labelZh: trimmed }
    }
    return { stage: 'materials_and_batch', stageProgress: 0.45, labelZh: trimmed }
  }
  if (trimmed.includes('倒影') || trimmed.includes('反射') || trimmed.includes('阴影') || trimmed.includes('水洼')) {
    return { stage: 'shadow_reflection', stageProgress: pct ?? 0.5, labelZh: trimmed }
  }
  if (trimmed.includes('预编译')) {
    return { stage: 'pipeline_compile', stageProgress: pct ?? 0.15, labelZh: trimmed }
  }
  if (trimmed.includes('首帧')) {
    return { stage: 'first_frame', stageProgress: pct ?? 0.5, labelZh: trimmed }
  }
  return { stage: 'boot', stageProgress: 0.3, labelZh: trimmed }
}

export type LoadingProgressTracker = {
  readonly generation: number
  readonly startedAtMs: number
  report(stage: LoadingStageId, stageProgress: number, labelZh?: string, nowMs?: number): LoadingStatusMessage
  reportLegacy(rawMessage: string, nowMs?: number): LoadingStatusMessage
  getLastStatus(): LoadingStatusMessage | null
  finalizeTimings(nowMs?: number): { stageTimingsMs: StageTimingMap; totalMs: number }
}

/**
 * Per-generation monotonic 7-stage progress tracker and stage-duration recorder.
 * `overallProgress` is guaranteed strictly non-decreasing within a generation.
 */
export function createLoadingProgressTracker(
  generation: number,
  startedAtMs: number,
  clock: () => number = () => (typeof performance !== 'undefined' ? performance.now() : Date.now())
): LoadingProgressTracker {
  let maxOverall = 0
  let currentStage: LoadingStageId | null = null
  let currentStageStartedAt = startedAtMs
  const stageDurations: StageTimingMap = {}
  let lastStatus: LoadingStatusMessage | null = null

  const closeCurrentStage = (atMs: number) => {
    if (!currentStage) return
    const delta = Math.max(0, Math.round(atMs - currentStageStartedAt))
    stageDurations[currentStage] = (stageDurations[currentStage] ?? 0) + delta
    currentStageStartedAt = atMs
  }

  return {
    generation,
    startedAtMs,
    report(stage, stageProgress, labelZh, nowMs = clock()) {
      const safeNow = Number.isFinite(nowMs) ? nowMs : startedAtMs
      if (currentStage !== stage) {
        closeCurrentStage(safeNow)
        currentStage = stage
        currentStageStartedAt = safeNow
      }
      const clampedStage = clamp01(stageProgress)
      const computed = computeOverallProgress(stage, clampedStage)
      maxOverall = Math.max(maxOverall, computed)
      const msg: LoadingStatusMessage = {
        type: 'loading_status',
        generation,
        stage,
        stageProgress: clampedStage,
        overallProgress: Number(maxOverall.toFixed(4)),
        labelZh: (labelZh && labelZh.trim()) || DEFAULT_STAGE_LABELS_ZH[stage],
        elapsedMs: Math.max(0, Math.round(safeNow - startedAtMs))
      }
      lastStatus = msg
      return msg
    },
    reportLegacy(rawMessage, nowMs = clock()) {
      const parsed = parseLegacyStatusMessage(rawMessage)
      return this.report(parsed.stage, parsed.stageProgress, parsed.labelZh, nowMs)
    },
    getLastStatus() {
      return lastStatus
    },
    finalizeTimings(nowMs = clock()) {
      const safeNow = Number.isFinite(nowMs) ? nowMs : startedAtMs
      closeCurrentStage(safeNow)
      return {
        stageTimingsMs: { ...stageDurations },
        totalMs: Math.max(0, Math.round(safeNow - startedAtMs))
      }
    }
  }
}

export function buildShaderWarmKey(params: {
  appBuild: string
  osVersion: string
  gpuTier: string
  worldId: string
  qualityKey: string
}): string {
  const clean = (v: string) => (v || 'unknown').trim().replace(/[:\s]+/g, '_')
  return [
    clean(params.appBuild),
    clean(params.osVersion),
    clean(params.gpuTier),
    clean(params.worldId),
    clean(params.qualityKey)
  ].join(':')
}

export function buildSceneQualityKey(worldId: string, qualityKey: string): string {
  return `${(worldId || 'default').trim()}:${(qualityKey || 'standard').trim()}`
}

/**
 * Pure EMA updater over the last 3 startup observations for a (worldId, qualityKey) pair.
 */
export function recordStartupTimingHistory(
  history: LoadingHistoryEntry,
  params: {
    warmKey: string
    sceneQualityKey: string
    startupMs: number
  }
): LoadingHistoryEntry {
  const safeMs = Number.isFinite(params.startupMs) ? Math.max(100, Math.min(120_000, Math.round(params.startupMs))) : 0
  const warmSet = new Set(history.warmKeys)
  if (params.warmKey) warmSet.add(params.warmKey)
  const warmKeys = Array.from(warmSet).slice(-64)

  const prevSamples = history.samplesBySceneKey[params.sceneQualityKey] ?? []
  const nextSamples = safeMs > 0 ? [...prevSamples.slice(-2), safeMs] : prevSamples
  const prevEma = history.emaBySceneKey[params.sceneQualityKey]
  let nextEma = prevEma
  if (safeMs > 0) {
    if (nextSamples.length === 1 || prevEma === undefined || !Number.isFinite(prevEma)) {
      nextEma = safeMs
    } else {
      // alpha = 0.5 over recent 3 runs balances responsiveness and noise damping
      nextEma = Math.round(prevEma * 0.5 + safeMs * 0.5)
    }
  }

  return {
    warmKeys,
    emaBySceneKey:
      nextEma !== undefined ? { ...history.emaBySceneKey, [params.sceneQualityKey]: nextEma } : { ...history.emaBySceneKey },
    samplesBySceneKey:
      nextSamples.length > 0
        ? { ...history.samplesBySceneKey, [params.sceneQualityKey]: nextSamples }
        : { ...history.samplesBySceneKey }
  }
}

export function emptyLoadingHistory(): LoadingHistoryEntry {
  return { warmKeys: [], emaBySceneKey: {}, samplesBySceneKey: {} }
}

const LOADING_HISTORY_STORAGE_KEY = 'cyclestop:loading-perf-history:v1'

export function readLoadingHistoryFromStorage(
  storage: Pick<Storage, 'getItem'> | null | undefined = typeof localStorage !== 'undefined' ? localStorage : null
): LoadingHistoryEntry {
  if (!storage) return emptyLoadingHistory()
  try {
    const raw = storage.getItem(LOADING_HISTORY_STORAGE_KEY)
    if (!raw) return emptyLoadingHistory()
    const parsed = JSON.parse(raw) as Partial<LoadingHistoryEntry>
    return {
      warmKeys: Array.isArray(parsed.warmKeys) ? parsed.warmKeys.filter((x): x is string => typeof x === 'string') : [],
      emaBySceneKey:
        parsed.emaBySceneKey && typeof parsed.emaBySceneKey === 'object' ? { ...parsed.emaBySceneKey } : {},
      samplesBySceneKey:
        parsed.samplesBySceneKey && typeof parsed.samplesBySceneKey === 'object' ? { ...parsed.samplesBySceneKey } : {}
    }
  } catch {
    return emptyLoadingHistory()
  }
}

export function writeLoadingHistoryToStorage(
  history: LoadingHistoryEntry,
  storage: Pick<Storage, 'setItem'> | null | undefined = typeof localStorage !== 'undefined' ? localStorage : null
): void {
  if (!storage) return
  try {
    storage.setItem(LOADING_HISTORY_STORAGE_KEY, JSON.stringify(history))
  } catch {
    // Best-effort local persistence; never fail loading flow on storage quota errors.
  }
}

/**
 * Generic fallback complexity classifier when a scene pack does not declare explicit complexity.
 */
export function inferGenericSceneComplexity(params: {
  totalTrackMeters?: number | null
  hasHeavyVisuals?: boolean
}): SceneComplexityTier {
  const track = params.totalTrackMeters ?? 0
  if (params.hasHeavyVisuals || track >= 30_000) return 'heavy'
  if (track >= 12_000) return 'medium'
  return 'light'
}

/**
 * Deterministic t = 0 predictor for `expectedLoadTier` (`'fast' | 'standard' | 'cold_heavy'`).
 * Pure function suitable for Desktop, iPadOS, and Android parity tests.
 */
export function predictLoadExpectation(input: LoadExpectationInput): LoadExpectationSignal {
  const reasons: string[] = []
  const {
    sceneComplexity,
    cacheWarmth,
    isLowRamDevice = false,
    isMobile = false,
    isIntegratedOrSoftwareGpu = false,
    hasHeavyVisuals = false,
    effectiveEngine = 'webgpu',
    emaStartupMs = null
  } = input

  if (cacheWarmth === 'cold') reasons.push('COLD_SHADER_CACHE')
  if (sceneComplexity === 'heavy') reasons.push('HEAVY_SCENE')
  if (hasHeavyVisuals) reasons.push('HEAVY_VISUAL_EFFECTS')
  if (isLowRamDevice) reasons.push('LOW_RAM_DEVICE')
  if (isIntegratedOrSoftwareGpu) reasons.push('INTEGRATED_GPU')
  if (effectiveEngine !== 'webgpu') reasons.push(`ENGINE_${effectiveEngine.toUpperCase()}`)
  if (typeof emaStartupMs === 'number' && Number.isFinite(emaStartupMs)) {
    if (emaStartupMs > 7_500) reasons.push('HIGH_EMA_STARTUP')
    else if (emaStartupMs <= 3_500) reasons.push('FAST_EMA_STARTUP')
  }

  const isColdHeavy =
    (cacheWarmth === 'cold' && sceneComplexity === 'heavy' && (isMobile || isIntegratedOrSoftwareGpu || hasHeavyVisuals)) ||
    (isLowRamDevice && sceneComplexity === 'heavy') ||
    (typeof emaStartupMs === 'number' && Number.isFinite(emaStartupMs) && emaStartupMs > 7_500) ||
    (isMobile && cacheWarmth === 'cold' && hasHeavyVisuals)

  if (isColdHeavy) {
    return {
      expectedLoadTier: 'cold_heavy',
      estimatedMsRange: [8_000, 14_000],
      cacheWarmth,
      sceneComplexity,
      reasons: Object.freeze(reasons)
    }
  }

  const isFast =
    (cacheWarmth === 'warm' &&
      !isLowRamDevice &&
      (sceneComplexity === 'light' || (!isMobile && !isIntegratedOrSoftwareGpu && sceneComplexity === 'medium'))) ||
    (typeof emaStartupMs === 'number' && Number.isFinite(emaStartupMs) && emaStartupMs <= 3_500 && !hasHeavyVisuals)

  if (isFast) {
    return {
      expectedLoadTier: 'fast',
      estimatedMsRange: [1_000, 3_500],
      cacheWarmth,
      sceneComplexity,
      reasons: Object.freeze(reasons)
    }
  }

  return {
    expectedLoadTier: 'standard',
    estimatedMsRange: [3_500, 8_000],
    cacheWarmth,
    sceneComplexity,
    reasons: Object.freeze(reasons)
  }
}

export type LoadingStateMachineSnapshot = Readonly<{
  phase: LoadingPhase
  showProgressBar: boolean
  showRouteBriefing: boolean
  showMinimalEscape: boolean
  canRevealNow: boolean
}>

/**
 * Pure 4-stage state machine evaluator shared across Desktop & tests (and mirrored on iPadOS/Android).
 * Strictly enforces: NEVER force-reveal on timeout; only reveal when `sceneReady && activityMounted`
 * (or user explicitly triggers minimal view escape hatch at >= 15s).
 */
export function resolveLoadingStateMachine(params: {
  elapsedMs: number
  expectedLoadTier: ExpectedLoadTier
  activityMounted: boolean
  sceneReady: boolean
}): LoadingStateMachineSnapshot {
  const elapsed = Math.max(0, Number.isFinite(params.elapsedMs) ? params.elapsedMs : 0)
  const phase3Threshold =
    params.expectedLoadTier === 'cold_heavy'
      ? LOADING_PHASE_TIMINGS.phase3ColdHeavyStartMs
      : LOADING_PHASE_TIMINGS.phase3DefaultStartMs

  let phase: LoadingPhase
  if (elapsed >= phase3Threshold) {
    phase = 'phase3_briefing'
  } else if (elapsed >= LOADING_PHASE_TIMINGS.phase1EndMs) {
    phase = 'phase2_progress'
  } else {
    phase = 'phase1_intro'
  }

  const minHoldMet =
    params.expectedLoadTier === 'fast'
      ? elapsed >= LOADING_PHASE_TIMINGS.fastMinHoldMs
      : elapsed >= LOADING_PHASE_TIMINGS.fastMinHoldMs

  return Object.freeze({
    phase,
    showProgressBar: phase !== 'phase1_intro',
    showRouteBriefing: phase === 'phase3_briefing',
    showMinimalEscape: elapsed >= LOADING_PHASE_TIMINGS.escapeHatchStartMs,
    canRevealNow: params.activityMounted && params.sceneReady && minHoldMet
  })
}

/**
 * Advances a visual display progress gently within the current stage ceiling (`stageEnd - 0.02`)
 * without ever regressing or crossing the next real stage threshold.
 */
export function stepAsymptoticDisplayProgress(params: {
  currentDisplay: number
  realStatus: LoadingStatusMessage | null
  sceneReady: boolean
}): number {
  const current = clamp01(params.currentDisplay)
  if (params.sceneReady) return 1
  if (!params.realStatus) {
    const bootCeiling = LOADING_STAGE_RANGES.boot[1] - 0.02
    const next = current + (bootCeiling - current) * 0.03
    return Math.max(current, Math.min(bootCeiling, next))
  }
  const realOverall = clamp01(params.realStatus.overallProgress)
  const [, stageEnd] = LOADING_STAGE_RANGES[params.realStatus.stage]
  const ceiling = Math.max(realOverall, Math.min(0.98, stageEnd - 0.02))
  const baseline = Math.max(current, realOverall)
  if (baseline >= ceiling) return baseline
  const crept = baseline + (ceiling - baseline) * 0.03
  return Math.max(baseline, Math.min(ceiling, crept))
}
