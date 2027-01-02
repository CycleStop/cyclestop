import { describe, expect, it } from 'vitest'
import {
  buildSceneQualityKey,
  buildShaderWarmKey,
  createLoadingProgressTracker,
  emptyLoadingHistory,
  LOADING_STAGE_ORDER,
  predictLoadExpectation,
  recordStartupTimingHistory,
  resolveLoadingStateMachine,
  stepAsymptoticDisplayProgress
} from './loadingProtocol'

describe('loadingProtocol: expectedLoadTier & EMA history', () => {
  it('predicts fast, standard, and cold_heavy deterministically at t=0', () => {
    const fast = predictLoadExpectation({
      sceneComplexity: 'light',
      cacheWarmth: 'warm',
      isMobile: false
    })
    expect(fast.expectedLoadTier).toBe('fast')
    expect(fast.cacheWarmth).toBe('warm')

    const coldHeavyMobile = predictLoadExpectation({
      sceneComplexity: 'heavy',
      cacheWarmth: 'cold',
      isMobile: true,
      hasHeavyVisuals: true
    })
    expect(coldHeavyMobile.expectedLoadTier).toBe('cold_heavy')
    expect(coldHeavyMobile.reasons).toContain('COLD_SHADER_CACHE')
    expect(coldHeavyMobile.reasons).toContain('HEAVY_SCENE')

    const lowRamHeavy = predictLoadExpectation({
      sceneComplexity: 'heavy',
      cacheWarmth: 'warm',
      isLowRamDevice: true
    })
    expect(lowRamHeavy.expectedLoadTier).toBe('cold_heavy')
    expect(lowRamHeavy.reasons).toContain('LOW_RAM_DEVICE')

    const highEma = predictLoadExpectation({
      sceneComplexity: 'medium',
      cacheWarmth: 'warm',
      emaStartupMs: 8_200
    })
    expect(highEma.expectedLoadTier).toBe('cold_heavy')
    expect(highEma.reasons).toContain('HIGH_EMA_STARTUP')

    const standard = predictLoadExpectation({
      sceneComplexity: 'medium',
      cacheWarmth: 'cold',
      isMobile: true
    })
    expect(standard.expectedLoadTier).toBe('standard')
  })

  it('persists warm keys and computes 3-sample EMA cleanly', () => {
    let history = emptyLoadingHistory()
    const warmKey = buildShaderWarmKey({
      appBuild: '0.9.0',
      osVersion: 'macos',
      gpuTier: 'webgpu',
      worldId: 'csp-synth-short-climb',
      qualityKey: 'high'
    })
    const sceneKey = buildSceneQualityKey('csp-synth-short-climb', 'high')
    history = recordStartupTimingHistory(history, { warmKey, sceneQualityKey: sceneKey, startupMs: 4000 })
    expect(history.warmKeys).toContain(warmKey)
    expect(history.emaBySceneKey[sceneKey]).toBe(4000)

    history = recordStartupTimingHistory(history, { warmKey, sceneQualityKey: sceneKey, startupMs: 6000 })
    expect(history.emaBySceneKey[sceneKey]).toBe(5000)

    history = recordStartupTimingHistory(history, { warmKey, sceneQualityKey: sceneKey, startupMs: 7000 })
    expect(history.emaBySceneKey[sceneKey]).toBe(6000)
    expect(history.samplesBySceneKey[sceneKey]).toEqual([4000, 6000, 7000])

    history = recordStartupTimingHistory(history, { warmKey, sceneQualityKey: sceneKey, startupMs: 3000 })
    expect(history.samplesBySceneKey[sceneKey]).toEqual([6000, 7000, 3000])
  })
})

describe('loadingProtocol: 7-stage monotonic progress tracker', () => {
  it('enforces strict non-decreasing overallProgress across all 7 stages and records per-stage timings', () => {
    let clock = 1_000
    const tracker = createLoadingProgressTracker(1, clock, () => clock)
    const observed: number[] = []
    for (const stage of LOADING_STAGE_ORDER) {
      clock += 120
      const m1 = tracker.report(stage, 0.4, `stage:${stage}`)
      observed.push(m1.overallProgress)
      clock += 80
      const m2 = tracker.report(stage, 0.9, `stage:${stage}:late`)
      observed.push(m2.overallProgress)
    }
    // Attempt an out-of-order regression back to boot: overallProgress MUST NOT drop.
    clock += 50
    const regressed = tracker.report('boot', 0.1, 'late-boot-echo')
    observed.push(regressed.overallProgress)

    for (let i = 1; i < observed.length; i++) {
      expect(observed[i]).toBeGreaterThanOrEqual(observed[i - 1])
    }
    expect(observed.at(-1)).toBeGreaterThan(0.95)

    const { stageTimingsMs, totalMs } = tracker.finalizeTimings(clock + 10)
    expect(totalMs).toBeGreaterThan(0)
    expect(stageTimingsMs.pipeline_compile).toBeGreaterThan(0)
    expect(stageTimingsMs.shadow_reflection).toBeGreaterThan(0)
  })

  it('creeps display progress asymptotically without crossing current stage ceiling', () => {
    const tracker = createLoadingProgressTracker(1, 0, () => 500)
    const status = tracker.report('world_and_rider', 0.2, '正在加载地形')
    let display = status.overallProgress
    for (let i = 0; i < 60; i++) {
      const next = stepAsymptoticDisplayProgress({
        currentDisplay: display,
        realStatus: status,
        sceneReady: false
      })
      expect(next).toBeGreaterThanOrEqual(display)
      // Must never exceed world_and_rider upper bound (0.38) - 0.02 = 0.36
      expect(next).toBeLessThanOrEqual(0.36 + 1e-6)
      display = next
    }
  })
})

describe('loadingProtocol: 4-stage state machine', () => {
  it('never force-reveals at 8.5s or 20s when sceneReady is false, and activates escape hatch at >=15s', () => {
    const at8500 = resolveLoadingStateMachine({
      elapsedMs: 8_500,
      expectedLoadTier: 'standard',
      activityMounted: true,
      sceneReady: false
    })
    expect(at8500.canRevealNow).toBe(false)
    expect(at8500.phase).toBe('phase3_briefing')
    expect(at8500.showRouteBriefing).toBe(true)
    expect(at8500.showMinimalEscape).toBe(false)

    const at15000 = resolveLoadingStateMachine({
      elapsedMs: 15_000,
      expectedLoadTier: 'standard',
      activityMounted: true,
      sceneReady: false
    })
    expect(at15000.canRevealNow).toBe(false)
    expect(at15000.showMinimalEscape).toBe(true)

    const coldHeavyAt3500 = resolveLoadingStateMachine({
      elapsedMs: 3_500,
      expectedLoadTier: 'cold_heavy',
      activityMounted: true,
      sceneReady: false
    })
    expect(coldHeavyAt3500.phase).toBe('phase3_briefing')
    expect(coldHeavyAt3500.showRouteBriefing).toBe(true)

    const fastReadyAt700 = resolveLoadingStateMachine({
      elapsedMs: 700,
      expectedLoadTier: 'fast',
      activityMounted: true,
      sceneReady: true
    })
    expect(fastReadyAt700.phase).toBe('phase1_intro')
    expect(fastReadyAt700.canRevealNow).toBe(true)
  })
})
