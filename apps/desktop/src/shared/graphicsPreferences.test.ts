import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import {
  MOBILE_PIXEL_BUDGETS,
  UI_TARGET_FPS_OPTIONS,
  applyEffectToggle,
  applyPresetSelection,
  applySceneDetailChange,
  computeResolutionTierEstimates,
  defaultGraphicsPreferences,
  defaultGraphicsRuntimeSnapshot,
  formatEngineHudTag,
  normalizeGraphicsPreferences,
  normalizeRenderEngine,
  presetEffectDefaults,
  resetAllGraphicsToAuto,
  resetPresetGroupToAuto,
  resolveEffectInterlock,
  resolveEffectiveGraphicsForRide,
  resolveFpsPillTone,
  sanitizeGpuTier,
  sanitizeRideRenderSummary
} from './graphicsPreferences'
import { createDynamicResolutionController } from '../renderer/src/activity/webgpu/resolution'
import { resolveCanvasBackingSize } from '../renderer/src/activity/displayScale'
import { RideRenderMetricsCollector } from '../renderer/src/activity/renderMetricsCollector'
import {
  ACTIVITY_DRAWER_OBSERVED_SELECTORS,
  measureActivityDrawerGeometryFromDom,
  resolveInRideSettingsDrawerLayout
} from '../renderer/src/activity/inRideSettingsDrawerLayout'
import { GraphicsRenderSettingsPanel } from '../renderer/src/components/GraphicsRenderSettingsPanel'
import { SquadCard } from '../renderer/src/activity/SquadCard'
import { SquadPeerStore } from '../renderer/src/activity/squadPeerStore'
import { DiagnosticsBundleService } from '../main/diagnosticsBundle'
import { PreferencesStore } from '../main/preferencesStore'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const REDLINE_COPY_RE =
  /\b(LOAD|长期体能|短期疲劳|状态平衡|SP|负荷)\b|标准功率 SP|CycleKit|Assistant|AI\s*骑行教练|虚拟赛道|support@cyclestop\.cloud/i

describe('graphicsPreferences v1.1.1 state machine & three-layer resolver', () => {
  it('enforces C2 (standard waterReflections = false) and C4 open engine normalization', () => {
    expect(presetEffectDefaults('low')).toEqual({
      shadows: false,
      windParticles: false,
      waterReflections: false,
      msaa: false
    })
    expect(presetEffectDefaults('standard')).toEqual({
      shadows: true,
      windParticles: true,
      waterReflections: false,
      msaa: true
    })
    expect(presetEffectDefaults('high')).toEqual({
      shadows: true,
      windParticles: true,
      waterReflections: true,
      msaa: true
    })

    expect(normalizeRenderEngine('webgpu_compat')).toBe('webgpu_compat')
    expect(normalizeRenderEngine('webgpu-compat')).toBe('webgpu_compat')
    expect(normalizeRenderEngine('webgl2')).toBe('webgl2')
    expect(normalizeRenderEngine('future_metal_v2')).toBe('auto')
    expect(normalizeRenderEngine(undefined)).toBe('auto')
    expect(UI_TARGET_FPS_OPTIONS).toEqual(['auto', 30, 60])
  })

  it('migrates legacy qualityPreset losslessly and normalizes smooth alias to low', () => {
    const migrated = normalizeGraphicsPreferences(undefined, 'high', 'standard')
    expect(migrated.preset).toBe('high')
    expect(migrated.basePreset).toBe('high')
    expect(migrated.targetFps).toBe('auto')
    expect(migrated.resolutionPreset).toBe('auto')
    expect(migrated.dynamicResolution).toBe(true)
    expect(migrated.sceneDetail).toBe('follow_preset')
    expect(migrated.waterReflections).toBe(true)

    const smoothMigrated = normalizeGraphicsPreferences({ preset: 'smooth', basePreset: 'smooth' })
    expect(smoothMigrated.preset).toBe('low')
    expect(smoothMigrated.basePreset).toBe('low')
  })

  it('enters custom on sceneDetail/effect changes, never auto-reabsorbs, and preserves independent fields', () => {
    let prefs = defaultGraphicsPreferences('standard')
    prefs = {
      ...prefs,
      targetFps: 30,
      resolutionPreset: 'crisp',
      dynamicResolution: false,
      showFps: true,
      renderEngine: 'webgl2'
    }

    // Switching preset preserves explicit manual targetFps / resolutionPreset / dynamicResolution / showFps / renderEngine
    prefs = applyPresetSelection(prefs, 'low', 'standard')
    expect(prefs.preset).toBe('low')
    expect(prefs.basePreset).toBe('low')
    expect(prefs.sceneDetail).toBe('follow_preset')
    expect(prefs.targetFps).toBe(30)
    expect(prefs.resolutionPreset).toBe('crisp')
    expect(prefs.dynamicResolution).toBe(false)
    expect(prefs.showFps).toBe(true)
    expect(prefs.renderEngine).toBe('webgl2')

    // Toggling an effect from low enters custom with locked basePreset='low' and unlocks MSAA
    prefs = applyEffectToggle(prefs, 'windParticles', true, 'standard')
    expect(prefs.preset).toBe('custom')
    expect(prefs.basePreset).toBe('low')
    expect(prefs.windParticles).toBe(true)
    const interlockCustom = resolveEffectInterlock(prefs, defaultGraphicsRuntimeSnapshot('standard'))
    expect(interlockCustom.msaaBlocked).toBe(false)

    // Toggling windParticles back to false MUST NOT auto-reabsorb to 'low'
    prefs = applyEffectToggle(prefs, 'windParticles', false, 'standard')
    expect(prefs.preset).toBe('custom')
    expect(prefs.basePreset).toBe('low')

    // Changing sceneDetail enters custom
    let prefs2 = applyPresetSelection(defaultGraphicsPreferences('standard'), 'standard', 'standard')
    prefs2 = applySceneDetailChange(prefs2, 'low', 'standard')
    expect(prefs2.preset).toBe('custom')
    expect(prefs2.basePreset).toBe('standard')
    expect(prefs2.sceneDetail).toBe('low')

    // Preset group reset keeps independent fields
    const afterPresetReset = resetPresetGroupToAuto(prefs, 'standard')
    expect(afterPresetReset.preset).toBe('auto')
    expect(afterPresetReset.targetFps).toBe(30)
    expect(afterPresetReset.resolutionPreset).toBe('crisp')
    expect(afterPresetReset.showFps).toBe(true)

    // Global reset resets everything
    const allReset = resetAllGraphicsToAuto('standard')
    expect(allReset.preset).toBe('auto')
    expect(allReset.targetFps).toBe('auto')
    expect(allReset.resolutionPreset).toBe('auto')
    expect(allReset.dynamicResolution).toBe(true)
    expect(allReset.showFps).toBe(false)
    expect(allReset.renderEngine).toBe('auto')
  })

  it('enforces C1: webgpu_compat blocks shadows/waterReflections/msaa while preserving intent & wind; GL2 fallback is never WGPU-C', () => {
    const prefs = {
      ...applyPresetSelection(defaultGraphicsPreferences('high'), 'high', 'high'),
      renderEngine: 'webgpu_compat' as const
    }
    const compatInterlock = resolveEffectInterlock(prefs, {
      ...defaultGraphicsRuntimeSnapshot('high'),
      effectiveEngine: 'webgpu_compat'
    })
    expect(compatInterlock.compatRestricted).toBe(true)
    expect(compatInterlock.shadowsBlocked).toBe(true)
    expect(compatInterlock.waterReflectionsBlocked).toBe(true)
    expect(compatInterlock.msaaBlocked).toBe(true)
    expect(compatInterlock.windParticlesBlocked).toBe(false)
    expect(compatInterlock.effectiveEffects).toEqual({
      shadows: false,
      windParticles: true,
      waterReflections: false,
      msaa: false
    })
    // User intent preserved
    expect(prefs.shadows).toBe(true)
    expect(prefs.waterReflections).toBe(true)
    expect(prefs.msaa).toBe(true)

    // Switching back to auto with WebGL2 fallback must NOT mark as WGPU-C or compat-restricted
    const gl2FallbackPrefs = { ...prefs, renderEngine: 'auto' as const }
    const gl2Interlock = resolveEffectInterlock(gl2FallbackPrefs, {
      ...defaultGraphicsRuntimeSnapshot('high'),
      effectiveEngine: 'webgl2'
    })
    expect(gl2Interlock.compatRestricted).toBe(false)
    expect(gl2Interlock.effectiveEffects.shadows).toBe(true)
    expect(gl2Interlock.effectiveEffects.waterReflections).toBe(true)
    expect(gl2Interlock.effectiveEffects.msaa).toBe(true)
    expect(formatEngineHudTag('webgl2')).toBe('GL2')
    expect(formatEngineHudTag('webgpu_compat')).toBe('WGPU-C')
    expect(formatEngineHudTag('webgpu')).toBe('WGPU')
  })

  it('enforces mobile 960k/1.65M/2.4M pixel caps, duplicate tier disabling, and low-detail + crisp combo', () => {
    // 4GB iPad capped at 960k pixels -> balanced & crisp duplicate power_saver and get disabled
    const ipad4gb = computeResolutionTierEstimates({
      viewportWidth: 1180,
      viewportHeight: 820,
      devicePixelRatio: 2,
      platform: 'mobile',
      deviceMaxPixels: MOBILE_PIXEL_BUDGETS.power_saver,
      activeBasePreset: 'low'
    })
    expect(ipad4gb.power_saver.width * ipad4gb.power_saver.height).toBeLessThanOrEqual(960_000)
    expect(ipad4gb.balanced.disabled).toBe(true)
    expect(ipad4gb.crisp.disabled).toBe(true)

    // 8GB Xiaomi Pad 5 Pro (1280x800 @ 2.0 DPR, 2.4M ceiling) -> all 3 tiers distinct
    const pad5Pro = computeResolutionTierEstimates({
      viewportWidth: 1280,
      viewportHeight: 800,
      devicePixelRatio: 2,
      platform: 'mobile',
      deviceMaxPixels: MOBILE_PIXEL_BUDGETS.crisp,
      activeBasePreset: 'standard'
    })
    expect(pad5Pro.power_saver.disabled).toBe(false)
    expect(pad5Pro.balanced.disabled).toBe(false)
    expect(pad5Pro.crisp.disabled).toBe(false)
    expect(pad5Pro.crisp.width).toBeGreaterThan(pad5Pro.balanced.width)
    expect(pad5Pro.balanced.width).toBeGreaterThan(pad5Pro.power_saver.width)

    // Low scene detail + crisp resolution allowed within device safety cap
    const plan = resolveEffectiveGraphicsForRide({
      graphics: {
        ...defaultGraphicsPreferences('standard'),
        sceneDetail: 'low',
        resolutionPreset: 'crisp'
      },
      runtime: defaultGraphicsRuntimeSnapshot('standard'),
      viewportWidth: 1280,
      viewportHeight: 800,
      devicePixelRatio: 2,
      platform: 'mobile',
      deviceMaxPixels: MOBILE_PIXEL_BUDGETS.crisp
    })
    expect(plan.effectiveSceneDetail).toBe('low')
    expect(plan.targetBufferWidth).toBe(pad5Pro.crisp.width)
    expect(plan.targetBufferHeight).toBe(pad5Pro.crisp.height)

    // Target 30 FPS pill tone stays steady at 29.9 FPS
    expect(resolveFpsPillTone(29.9, 30)).toBe('steady')
    expect(resolveFpsPillTone(25, 30)).toBe('warn')
    expect(resolveFpsPillTone(19, 30)).toBe('low')
    expect(sanitizeGpuTier({ vendor: 'Apple', architecture: 'metal-m4' })).toBe('apple-m-series')
  })
})

describe('createDynamicResolutionController (target-aware debounce & 500ms decoupling)', () => {
  it('ignores 29.9 FPS jitter at target 30 FPS and requires full 4s effective riding time to downscale', () => {
    const ctrl = createDynamicResolutionController({ enabled: true, targetFps: 30 })
    for (let i = 0; i < 20; i += 1) {
      expect(ctrl.sample(29.9, true, 500).changed).toBe(false)
    }
    expect(ctrl.scale).toBe(1.0)
    expect(ctrl.isDownscaled).toBe(false)

    // Sustained drop to 20 FPS: 7 * 500ms = 3500ms (not yet), 8th * 500ms = 4000ms (downscales!)
    for (let i = 0; i < 7; i += 1) {
      expect(ctrl.sample(20, true, 500).changed).toBe(false)
    }
    const down = ctrl.sample(20, true, 500)
    expect(down.changed).toBe(true)
    expect(down.scale).toBeLessThan(1.0)
    expect(down.isDownscaled).toBe(true)

    // Interrupted (paused/background) resets recovery timers
    expect(ctrl.sample(30, false, 5000).changed).toBe(false)

    // Cooldown (8s = 16 ticks, with tick 16 hitting 8000ms and counting as 1st 500ms of recovery) + remaining 23 ticks of 12s hold -> steps back up to 1.0
    for (let i = 0; i < 15; i += 1) expect(ctrl.sample(29.5, true, 500).changed).toBe(false)
    for (let i = 0; i < 23; i += 1) expect(ctrl.sample(29.5, true, 500).changed).toBe(false)
    const up = ctrl.sample(29.5, true, 500)
    expect(up.changed).toBe(true)
    expect(up.scale).toBe(1.0)
    expect(up.isDownscaled).toBe(false)
  })

  it('keeps scale fixed at 1.0 when dynamicResolution is disabled', () => {
    const ctrl = createDynamicResolutionController({ enabled: false, targetFps: 60 })
    for (let i = 0; i < 20; i += 1) {
      const res = ctrl.sample(18, true, 500)
      expect(res.scale).toBe(1.0)
      expect(res.changed).toBe(false)
    }
  })
})

describe('RideRenderMetricsCollector (>100ms long frames & false-positive suppression)', () => {
  it('excludes warmup, pause, hidden, world switch, and >10s sleep spikes while recording true long frames', () => {
    const collector = new RideRenderMetricsCollector({
      requestedEngine: 'auto',
      actualEngine: 'webgpu',
      qualityPreset: 'standard',
      basePreset: 'standard',
      sceneDetail: 'medium',
      resolutionPreset: 'balanced',
      dynamicResolution: true,
      effects: presetEffectDefaults('standard'),
      worldId: 'csp-synth-short-climb',
      platform: 'macos',
      targetBufferWidth: 1920,
      targetBufferHeight: 1200,
      actualBufferWidth: 1920,
      actualBufferHeight: 1200,
      effectiveFpsCap: 60
    })

    // Pre-ready warmup ignored
    collector.onFrame(100, 0, 1)
    collector.onFrame(450, 0, 1)

    collector.markReady()
    // 2 suppression frames
    collector.onFrame(500, 10, 2)
    collector.onFrame(516, 12, 2)

    // 10 steady 60fps frames (16.6ms)
    let t = 516
    for (let i = 0; i < 10; i += 1) {
      t += 16.6
      collector.onFrame(t, 100 + i * 5, 3 + i)
    }

    // 1 real 145ms long frame and 1 real 280ms severe long frame
    t += 145
    collector.onFrame(t, 1250.4, 20)
    t += 280
    collector.onFrame(t, 1980.2, 21)

    // Pause + huge gap -> suppressed on resume
    collector.setPaused(true)
    t += 4000
    collector.onFrame(t, 1980.2, 21)
    collector.setPaused(false)
    t += 300
    collector.onFrame(t, 1980.2, 22)
    t += 200
    collector.onFrame(t, 1985.0, 23)

    // Unannounced OS sleep > 10s -> discarded
    t += 15_000
    collector.onFrame(t, 1990.0, 24)
    t += 16.6
    collector.onFrame(t, 1995.0, 25)

    const summary = collector.finalize('2026-12-27T12:00:00.000Z')
    expect(summary.totalFrames).toBe(12)
    expect(summary.longFrameCountOver100ms).toBe(2)
    expect(summary.longFrameCountOver250ms).toBe(1)
    expect(summary.worstLongFrameMs).toBe(280)
    expect(summary.worstLongFrameRouteSMeters).toBe(1980.2)
    expect(summary.topLongFrames.length).toBe(2)
    expect(summary.topLongFrames[0].dtMs).toBe(280)
    expect(summary.fpsP50).toBeGreaterThan(50)
    expect(summary.p95FrameMs).toBeGreaterThanOrEqual(145)
    expect(summary.below30FpsRatio).toBeGreaterThan(0)

    // Integrates cleanly into DiagnosticsBundleService ring buffer (max 5)
    const diag = new DiagnosticsBundleService({
      logsDir: '/tmp',
      appVersion: '0.8.1',
      getDefaultExportDir: () => '/tmp',
      getRuntimeStatus: () => ({ state: 'ready', detail: 'ok', generationId: '1', updatedAt: Date.now() }) as never,
      getRuntimeHealth: () => null,
      getRuntimeSnapshot: () => null,
      getDesktopEnvelope: () => null,
      readBindings: async () => ({ trainer: null, heart_rate: null, voice: null }),
      showSaveDialog: async () => ({ canceled: true }),
      openPath: async () => '',
      showItemInFolder: () => {},
      submitFeedback: async () => ({ ok: true }) as never
    })
    for (let i = 0; i < 7; i += 1) {
      diag.recordRenderSummary({ ...summary, worldId: `world-${i}` })
    }
    expect(diag.getRecentRenderSummaries().length).toBe(5)
    expect(diag.getRecentRenderSummaries()[0].worldId).toBe('world-2')
  })
})

describe('resolveInRideSettingsDrawerLayout (Diana v1.1.1 §1.5.2 coexistence)', () => {
  it('places Course Standard drawer in Tier 1 on 13-inch iPad / 1440x900 Desktop', () => {
    const ipad13 = resolveInRideSettingsDrawerLayout({
      viewportWidth: 1376,
      viewportHeight: 1032,
      topToolbarBottom: 60,
      topToolbarHeight: 48,
      middleBandHeight: 812,
      gaugeWidth: 236,
      gaugeTotalHeight: 271,
      sideInset: 14,
      isSegmentMode: false,
      defaultDrawerWidth: 296
    })
    expect(ipad13.placement).toBe('right_above_gauge')
    expect(ipad13.availableAboveGauge).toBe(477)
    expect(ipad13.trailing).toBe(14)
    expect(ipad13.hidesGauge).toBe(false)
    expect(ipad13.overlaysGauge).toBe(false)
  })

  it('shifts Course Standard drawer left of gauge in Tier 2 on 11-inch iPad and 960x640dp Android', () => {
    const ipad11 = resolveInRideSettingsDrawerLayout({
      viewportWidth: 1180,
      viewportHeight: 820,
      topToolbarBottom: 60,
      topToolbarHeight: 48,
      middleBandHeight: 610,
      gaugeWidth: 236,
      gaugeTotalHeight: 271,
      sideInset: 14,
      isSegmentMode: false,
      defaultDrawerWidth: 296
    })
    expect(ipad11.placement).toBe('left_of_gauge')
    expect(ipad11.trailing).toBe(14 + 236 + 12)
    expect(ipad11.width).toBe(296)
    // Left edge = 1180 - 262 - 296 = 622 > 590 (viewport midline)
    expect(1180 - ipad11.trailing - ipad11.width).toBeGreaterThan(1180 / 2)
    expect(ipad11.hidesGauge).toBe(false)

    const oppoMini = resolveInRideSettingsDrawerLayout({
      viewportWidth: 960,
      viewportHeight: 640,
      topToolbarBottom: 60,
      topToolbarHeight: 48,
      middleBandHeight: 460,
      gaugeWidth: 204,
      gaugeTotalHeight: 240,
      sideInset: 12,
      isSegmentMode: false,
      defaultDrawerWidth: 292
    })
    expect(oppoMini.placement).toBe('left_of_gauge')
    expect(oppoMini.width).toBe(276) // Compact width for 960..1023
    expect(oppoMini.trailing).toBe(12 + 204 + 12)
    expect(oppoMini.hidesGauge).toBe(false)
  })

  it('keeps gauge visible in Tier 3 narrow split screen and anchors left of gauge in Segment/Minimal >= 960', () => {
    const narrowCourse = resolveInRideSettingsDrawerLayout({
      viewportWidth: 700,
      viewportHeight: 800,
      topToolbarBottom: 60,
      topToolbarHeight: 48,
      middleBandHeight: 540,
      gaugeWidth: 204,
      gaugeTotalHeight: 240,
      sideInset: 12,
      isSegmentMode: false
    })
    expect(narrowCourse.placement).toBe('narrow_right_above_gauge')
    expect(narrowCourse.hidesGauge).toBe(false)
    expect(narrowCourse.overlaysGauge).toBe(false)

    // Short narrow landscape (availableAboveGauge < 180) shifts left_of_gauge instead of clipping or overlapping
    const shortNarrowCourse = resolveInRideSettingsDrawerLayout({
      viewportWidth: 700,
      viewportHeight: 600,
      topToolbarBottom: 60,
      topToolbarHeight: 48,
      middleBandHeight: 420,
      gaugeWidth: 204,
      gaugeTotalHeight: 240,
      sideInset: 12,
      isSegmentMode: false
    })
    expect(shortNarrowCourse.placement).toBe('left_of_gauge')
    expect(shortNarrowCourse.hidesGauge).toBe(false)
    expect(shortNarrowCourse.overlaysGauge).toBe(false)

    const segmentWide = resolveInRideSettingsDrawerLayout({
      viewportWidth: 1180,
      viewportHeight: 820,
      topToolbarBottom: 60,
      topToolbarHeight: 48,
      middleBandHeight: 610,
      gaugeWidth: 236,
      gaugeTotalHeight: 271,
      sideInset: 14,
      isSegmentMode: true
    })
    expect(segmentWide.placement).toBe('left_of_gauge')
    expect(segmentWide.hidesGauge).toBe(false)
    expect(segmentWide.overlaysGauge).toBe(false)

    const segmentNarrow = resolveInRideSettingsDrawerLayout({
      viewportWidth: 720,
      viewportHeight: 600,
      topToolbarBottom: 60,
      topToolbarHeight: 48,
      middleBandHeight: 420,
      gaugeWidth: 204,
      gaugeTotalHeight: 240,
      sideInset: 12,
      isSegmentMode: true
    })
    expect(segmentNarrow.placement).toBe('narrow_overlay_top_right')
    expect(segmentNarrow.hidesGauge).toBe(false)
    expect(segmentNarrow.overlaysGauge).toBe(true)
  })
})

describe('GraphicsRenderSettingsPanel SSR & redline compliance', () => {
  it('renders all 5 sections with zero forbidden terms and never exposes 90/120 FPS', () => {
    const mockAccount = {
      scope: 'guest',
      preferences: { manualFtpWatts: 250 },
      updatePreferences: vi.fn().mockResolvedValue({})
    } as never

    const html = renderToStaticMarkup(createElement(GraphicsRenderSettingsPanel, { account: mockAccount }))
    expect(html).toContain('画质预设')
    expect(html).toContain('目标帧率')
    expect(html).toContain('3D 渲染分辨率')
    expect(html).toContain('动态分辨率')
    expect(html).toContain('场景细节')
    expect(html).toContain('实时阴影')
    expect(html).toContain('风场与粒子特效')
    expect(html).toContain('水面反射')
    expect(html).toContain('抗锯齿（MSAA）')
    expect(html).toContain('帧率显示')
    expect(html).toContain('渲染实况详情')
    expect(html).toContain('高级与兼容性')
    expect(html).toContain('全部恢复自动')
    expect(html).toContain('下次骑行生效')
    expect(html).toContain('选择上限不保证每帧达到目标')
    expect(html).not.toContain('90 FPS')
    expect(html).not.toContain('120 FPS')
    expect(html).not.toMatch(REDLINE_COPY_RE)
  })
})

describe('PR #127 R1 Audit Regression Counterexamples (P1-01..P1-11, P2-01..P2-03)', () => {
  it('P1-01: decouples next-ride interlock from idle last_trial snapshot and handles GL2 <-> Compat + webgl2-low', () => {
    const compatPrefs = {
      ...defaultGraphicsPreferences(),
      preset: 'high' as const,
      basePreset: 'high' as const,
      renderEngine: 'webgpu_compat' as const,
      shadows: true,
      windParticles: true,
      waterReflections: true,
      msaa: true
    }
    const idleGl2Trial = {
      ...defaultGraphicsRuntimeSnapshot('standard'),
      snapshotType: 'last_trial' as const,
      sessionActive: false,
      effectiveEngine: 'webgl2' as const,
      engineCapabilities: {
        shadowsSupported: true,
        windParticlesSupported: true,
        waterReflectionsSupported: true,
        msaaSupported: true
      }
    }
    // Switching to webgpu_compat while idle must lock 3 compat-restricted effects despite last_trial being webgl2
    const compatInterlock = resolveEffectInterlock(compatPrefs, idleGl2Trial)
    expect(compatInterlock.shadowsBlocked).toBe(true)
    expect(compatInterlock.waterReflectionsBlocked).toBe(true)
    expect(compatInterlock.msaaBlocked).toBe(true)
    expect(compatInterlock.windParticlesBlocked).toBe(false)

    // Switching back to webgl2 while idle must immediately unlock all 3 even if last_trial was webgpu_compat
    const idleCompatTrial = {
      ...idleGl2Trial,
      effectiveEngine: 'webgpu_compat' as const,
      engineCapabilities: {
        shadowsSupported: false,
        windParticlesSupported: true,
        waterReflectionsSupported: false,
        msaaSupported: false
      }
    }
    const gl2Interlock = resolveEffectInterlock({ ...compatPrefs, renderEngine: 'webgl2' }, idleCompatTrial)
    expect(gl2Interlock.shadowsBlocked).toBe(false)
    expect(gl2Interlock.waterReflectionsBlocked).toBe(false)
    expect(gl2Interlock.msaaBlocked).toBe(false)

    // Active webgl2-low recovery keeps GL2 tag (never WGPU-C) and restricts 3 effects without mutating user intent
    const activeWebgl2Low = {
      ...idleGl2Trial,
      snapshotType: 'live' as const,
      sessionActive: true,
      effectiveEngine: 'webgl2' as const,
      engineCapabilities: {
        shadowsSupported: false,
        windParticlesSupported: true,
        waterReflectionsSupported: false,
        msaaSupported: false
      }
    }
    expect(formatEngineHudTag('webgl2')).toBe('GL2')
    const activeInterlock = resolveEffectInterlock(
      { ...compatPrefs, renderEngine: 'webgl2' },
      activeWebgl2Low
    )
    expect(activeInterlock.shadowsBlocked).toBe(true)
    expect(activeInterlock.waterReflectionsBlocked).toBe(true)
    expect(activeInterlock.msaaBlocked).toBe(true)
    expect(compatPrefs.shadows).toBe(true)
  })

  it('P1-02: resolves auto targetFps to 60 cap on high-refresh screens and respects host refresh ceiling', () => {
    const highRefresh = resolveEffectiveGraphicsForRide({
      graphics: defaultGraphicsPreferences(),
      runtime: defaultGraphicsRuntimeSnapshot('standard'),
      platform: 'desktop',
      viewportWidth: 1440,
      viewportHeight: 900,
      devicePixelRatio: 2,
      hostMaxRefreshHz: 120
    })
    expect(highRefresh.effectiveFpsCap).toBe(60)
    expect(highRefresh.restrictionReasons).not.toContain('HOST_REFRESH_CAP')

    const lowRefresh = resolveEffectiveGraphicsForRide({
      graphics: { ...defaultGraphicsPreferences(), targetFps: 60 },
      runtime: defaultGraphicsRuntimeSnapshot('standard'),
      platform: 'desktop',
      viewportWidth: 1440,
      viewportHeight: 900,
      devicePixelRatio: 2,
      hostMaxRefreshHz: 45
    })
    expect(lowRefresh.effectiveFpsCap).toBe(45)
    expect(lowRefresh.restrictionReasons).toContain('HOST_REFRESH_CAP')
  })

  it('P1-07: clamps GL2 final backing buffer strictly <= maxPixels even on 4K DPR 2 screens', () => {
    for (const budget of [
      MOBILE_PIXEL_BUDGETS.power_saver,
      MOBILE_PIXEL_BUDGETS.balanced,
      MOBILE_PIXEL_BUDGETS.crisp
    ]) {
      const size = resolveCanvasBackingSize({
        cssWidth: 3840,
        cssHeight: 2160,
        devicePixelRatio: 2.0,
        dprCap: 2.0,
        maxPixels: budget
      })
      expect(size).not.toBeNull()
      expect(size!.pixelWidth * size!.pixelHeight).toBeLessThanOrEqual(budget)
      expect(size!.pixelWidth).toBeGreaterThan(0)
      expect(size!.pixelHeight).toBeGreaterThan(0)
    }
    // Fractional DPR + split screen check
    const fractional = resolveCanvasBackingSize({
      cssWidth: 1366,
      cssHeight: 768,
      devicePixelRatio: 1.75,
      dprCap: 1.75,
      maxPixels: MOBILE_PIXEL_BUDGETS.power_saver
    })
    expect(fractional).not.toBeNull()
    expect(fractional!.pixelWidth * fractional!.pixelHeight).toBeLessThanOrEqual(
      MOBILE_PIXEL_BUDGETS.power_saver
    )
  })

  it('P1-08: guarantees zero drawer/gauge overlap across all boundary viewports', () => {
    function rectOverlapArea(
      a: { left: number; top: number; width: number; height: number },
      b: { left: number; top: number; width: number; height: number }
    ): number {
      const ox = Math.max(0, Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left))
      const oy = Math.max(0, Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top))
      return ox * oy
    }

    const viewports = [
      [900, 560],
      [900, 620],
      [959, 640],
      [960, 640],
      [1023, 680],
      [1024, 720],
      [1080, 720],
      [1440, 900],
      [1920, 1080]
    ]

    for (const [w, h] of viewports) {
      const topInset = 12
      const topToolbarHeight = 48
      const topToolbarBottom = topInset + topToolbarHeight
      const bottomDockHeight = 104
      const middleBandHeight = h - topInset - bottomDockHeight
      const gaugeWidth = 224
      const gaugeTotalHeight = 258
      const sideInset = 14

      // Course mode: gauge at bottom-right; overlap MUST ALWAYS be 0
      const courseLayout = resolveInRideSettingsDrawerLayout({
        viewportWidth: w,
        viewportHeight: h,
        topToolbarBottom,
        topToolbarHeight,
        middleBandHeight,
        gaugeWidth,
        gaugeTotalHeight,
        sideInset,
        isSegmentMode: false
      })
      expect(courseLayout.overlaysGauge).toBe(false)
      const courseDrawerRect = {
        left: w - courseLayout.trailing - courseLayout.width,
        top: courseLayout.top,
        width: courseLayout.width,
        height: courseLayout.maxHeight
      }
      const courseGaugeRect = {
        left: w - sideInset - gaugeWidth,
        top: topInset + middleBandHeight - gaugeTotalHeight,
        width: gaugeWidth,
        height: gaugeTotalHeight
      }
      expect(rectOverlapArea(courseDrawerRect, courseGaugeRect)).toBe(0)

      // Segment mode: gauge at top-right; >= 960 MUST have 0 overlap, < 960 allows narrow overlay
      const segLayout = resolveInRideSettingsDrawerLayout({
        viewportWidth: w,
        viewportHeight: h,
        topToolbarBottom,
        topToolbarHeight,
        middleBandHeight,
        gaugeWidth,
        gaugeTotalHeight,
        sideInset,
        isSegmentMode: true
      })
      if (w >= 960) {
        expect(segLayout.overlaysGauge).toBe(false)
        const segDrawerRect = {
          left: w - segLayout.trailing - segLayout.width,
          top: segLayout.top,
          width: segLayout.width,
          height: segLayout.maxHeight
        }
        const segGaugeRect = {
          left: w - sideInset - gaugeWidth,
          top: topToolbarBottom + 8,
          width: gaugeWidth,
          height: gaugeTotalHeight
        }
        expect(rectOverlapArea(segDrawerRect, segGaugeRect)).toBe(0)
      } else {
        expect(segLayout.overlaysGauge).toBe(true)
      }
    }
  })

  it('P1-09: SquadCard controlled collapsed state survives drawer hide/show cycles', () => {
    const store = new SquadPeerStore()
    store.applySquadState({
      roomCode: 'AB12CD',
      connectionState: 'connected',
      selfUserId: 'me',
      selfSlot: 0,
      hostUserId: 'me',
      roomPhase: 'riding',
      goAtServerMs: null,
      clockOffsetMs: 0,
      lastServerTsMs: 1000,
      errorCode: null,
      pacers: [],
      members: [
        {
          userId: 'me',
          slot: 0,
          displayName: 'Rider A',
          rideKind: 'workout',
          activeSegmentId: 'csp-synth-short-climb',
          sMeters: 500,
          speedMps: 9.2,
          powerWatts: 220,
          wkg: 3.1,
          cadenceRpm: 88,
          isCoasting: false,
          phase: 'riding',
          activityState: 'active',
          segmentElapsedSec: 60,
          completed: false,
          finalSegmentSec: null,
          seq: 1,
          lastStateAtMs: 1000
        },
        {
          userId: 'p2',
          slot: 1,
          displayName: 'Rider B',
          rideKind: 'workout',
          activeSegmentId: 'csp-synth-short-climb',
          sMeters: 540,
          speedMps: 9.4,
          powerWatts: 240,
          wkg: 3.4,
          cadenceRpm: 90,
          isCoasting: false,
          phase: 'riding',
          activityState: 'active',
          segmentElapsedSec: 60,
          completed: false,
          finalSegmentSec: null,
          seq: 1,
          lastStateAtMs: 1000
        }
      ]
    } as never)

    const collapsedHtml = renderToStaticMarkup(
      createElement(SquadCard, {
        peerStore: store,
        selfSMeters: 500,
        selfSpeedMps: 9.2,
        collapsed: true,
        onCollapsedChange: () => {}
      })
    )
    expect(collapsedHtml).toContain('data-collapsed="true"')

    const expandedHtml = renderToStaticMarkup(
      createElement(SquadCard, {
        peerStore: store,
        selfSMeters: 500,
        selfSpeedMps: 9.2,
        collapsed: false,
        onCollapsedChange: () => {}
      })
    )
    expect(expandedHtml).toContain('data-collapsed="false"')
  })

  it('P1-10: strictly whitelists render summaries and enforces UTF-8 <= 24 KiB byte cap keeping newest', () => {
    const polluted = {
      recordedAt: '2026-12-27T12:00:00.000Z',
      worldId: '/sandbox/user/private/world',
      platform: 'macos',
      requestedEngine: 'auto',
      actualEngine: 'webgpu',
      fallbackReason: 'C:\\Users\\alice\\secret.dll',
      qualityPreset: 'standard',
      basePreset: 'standard',
      sceneDetail: 'medium',
      resolutionPreset: 'balanced',
      dynamicResolution: true,
      effects: presetEffectDefaults('standard'),
      targetBufferWidth: 1920,
      targetBufferHeight: 1200,
      actualBufferWidth: 1920,
      actualBufferHeight: 1200,
      effectiveFpsCap: 60,
      dynamicScaleActive: false,
      restrictionReasons: ['THERMAL_THROTTLE', 'UNKNOWN_INJECTED_CODE'],
      totalFrames: 100,
      fpsP50: 60,
      fpsP10: 55,
      p95FrameMs: 18,
      below30FpsRatio: 0,
      longFrameCountOver100ms: 0,
      longFrameCountOver250ms: 0,
      worstLongFrameMs: 0,
      worstLongFrameRouteSMeters: null,
      topLongFrames: [],
      extraInjectedPayload: 'TOP_SECRET_LEAK_' + '汉'.repeat(2000)
    }

    const sanitized = sanitizeRideRenderSummary(polluted)
    expect(sanitized).not.toBeNull()
    expect(sanitized!.worldId).toBe('unknown-world')
    expect(sanitized!.fallbackReason).toBeNull()
    expect(sanitized!.restrictionReasons).toEqual(['THERMAL_THROTTLE'])
    expect((sanitized as Record<string, unknown>).extraInjectedPayload).toBeUndefined()

    const diag = new DiagnosticsBundleService({
      logsDir: '/tmp',
      appVersion: '0.8.1',
      getDefaultExportDir: () => '/tmp',
      getRuntimeStatus: () => ({ state: 'ready', detail: 'ok', generationId: '1', updatedAt: Date.now() }) as never,
      getRuntimeHealth: () => null,
      getRuntimeSnapshot: () => null,
      getDesktopEnvelope: () => null,
      readBindings: async () => ({ trainer: null, heart_rate: null, voice: null }),
      showSaveDialog: async () => ({ canceled: true }),
      openPath: async () => '',
      showItemInFolder: () => {},
      submitFeedback: async () => ({ ok: true }) as never
    })
    for (let i = 0; i < 6; i += 1) {
      diag.recordRenderSummary({
        ...sanitized!,
        worldId: `cn-hz-world-${i}`,
        gpuTier: '中端独显'
      })
    }
    const recent = diag.getRecentRenderSummaries()
    expect(Buffer.byteLength(JSON.stringify(recent), 'utf8')).toBeLessThanOrEqual(24 * 1024)
    expect(recent[recent.length - 1].worldId).toBe('cn-hz-world-5')
  })

  it('P2-01 & P2-03: preserves legacy preset during partial new-field migration and matches Item 264 P1 renderMetrics contract', () => {
    const migrated = normalizeGraphicsPreferences({ targetFps: 30 }, 'high')
    expect(migrated.preset).toBe('high')
    expect(migrated.basePreset).toBe('high')
    expect(migrated.targetFps).toBe(30)

    const collector = new RideRenderMetricsCollector({
      requestedEngine: 'auto',
      actualEngine: 'webgpu',
      qualityPreset: 'high',
      basePreset: 'high',
      sceneDetail: 'high',
      resolutionPreset: 'crisp',
      dynamicResolution: true,
      effects: presetEffectDefaults('high'),
      worldId: 'csp-synth-short-climb',
      platform: 'macos',
      targetBufferWidth: 1920,
      targetBufferHeight: 1080,
      actualBufferWidth: 1920,
      actualBufferHeight: 1080,
      effectiveFpsCap: 60
    })
    collector.markReady()
    collector.onFrame(100, 10, 1)
    collector.onFrame(116, 12, 2)
    collector.onFrame(133, 14, 3)
    const summary = collector.finalize('2026-12-27T12:00:00.000Z')
    // Item 264 P1 ride_execution_summary.renderMetrics forward-compatibility contract keys
    const requiredKeys = [
      'fpsP50',
      'fpsP10',
      'p95FrameMs',
      'below30FpsRatio',
      'longFrameCountOver100ms',
      'longFrameCountOver250ms',
      'worstLongFrameMs',
      'worstLongFrameRouteSMeters',
      'requestedEngine',
      'actualEngine',
      'fallbackReason',
      'targetBufferWidth',
      'targetBufferHeight',
      'actualBufferWidth',
      'actualBufferHeight',
      'effectiveFpsCap',
      'dynamicScaleActive',
      'restrictionReasons'
    ]
    for (const key of requiredKeys) {
      expect(summary).toHaveProperty(key)
    }
  })

  it('R2 P1-08 & P2-02: clamps short Segment dock gap >= 8px, keeps 1080 Course drawerLeft >= 540, and ignores live PreferencesStore writes', async () => {
    // 1. Short Segment viewports with real elevation dock height (210px) and portal toolbar bottom (74px)
    for (const [w, h] of [
      [1080, 640],
      [1024, 600],
      [960, 600]
    ]) {
      const dockHeight = 210
      const dockTop = h - dockHeight
      const toolbarBottom = 74
      const layout = resolveInRideSettingsDrawerLayout({
        viewportWidth: w,
        viewportHeight: h,
        topToolbarBottom: toolbarBottom,
        topToolbarHeight: 48,
        middleBandHeight: h - 26 - dockHeight,
        gaugeWidth: 230,
        gaugeTotalHeight: 263,
        sideInset: 16,
        isSegmentMode: true,
        bottomDockHeight: dockHeight
      })
      expect(layout.top).toBeGreaterThanOrEqual(toolbarBottom + 8)
      expect(layout.top + layout.maxHeight).toBeLessThanOrEqual(dockTop - 8)
    }

    // 2. 1080x700 Course mode must tighten drawer width so drawerLeft >= 540 (never crosses midline)
    const course1080 = resolveInRideSettingsDrawerLayout({
      viewportWidth: 1080,
      viewportHeight: 700,
      topToolbarBottom: 60,
      topToolbarHeight: 48,
      middleBandHeight: 520,
      gaugeWidth: 236,
      gaugeTotalHeight: 269,
      sideInset: 16,
      isSegmentMode: false,
      defaultDrawerWidth: 292
    })
    expect(course1080.placement).toBe('left_of_gauge')
    const drawerLeft = 1080 - course1080.trailing - course1080.width
    expect(drawerLeft).toBeGreaterThanOrEqual(540)
    expect(course1080.width).toBeGreaterThanOrEqual(248)

    // 3. PreferencesStore ignores live graphicsRuntime writes and preserves prior last_trial history
    const tmpRoot = mkdtempSync(join(tmpdir(), 'cyclekit-prefs-r2-'))
    try {
      const store = new PreferencesStore(tmpRoot)
      const scope = 'guest' as const
      await store.update(scope, {
        graphicsRuntime: {
          ...defaultGraphicsRuntimeSnapshot('high'),
          snapshotType: 'last_trial',
          sessionActive: false,
          effectiveEngine: 'webgpu',
          measuredFps: 59
        }
      })
      await store.update(scope, {
        graphicsRuntime: {
          ...defaultGraphicsRuntimeSnapshot('high'),
          snapshotType: 'live',
          sessionActive: true,
          effectiveEngine: 'webgl2',
          measuredFps: 41
        }
      })
      const persisted = await store.get(scope)
      expect(persisted.graphicsRuntime?.snapshotType).toBe('last_trial')
      expect(persisted.graphicsRuntime?.measuredFps).toBe(59)
      expect(persisted.graphicsRuntime?.effectiveEngine).toBe('webgpu')
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it('R3 P1-08: measures outer .product-assistant-anchor & intersecting .activity-header.segment-capsule--unified across all 6 production portal viewports', () => {
    expect(ACTIVITY_DRAWER_OBSERVED_SELECTORS).toContain('.product-assistant-anchor')
    expect(ACTIVITY_DRAWER_OBSERVED_SELECTORS).toContain('.activity-header.segment-capsule--unified')

    type Rect = { left: number; top: number; right: number; bottom: number; width: number; height: number }
    const makeRect = (left: number, top: number, width: number, height: number): Rect => ({
      left,
      top,
      right: left + width,
      bottom: top + height,
      width,
      height
    })
    const overlapArea = (a: Rect, b: Rect) =>
      Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) *
      Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))

    function makePortalDom(spec: {
      vw: number
      vh: number
      isSegment: boolean
      anchorBottom: number
      innerButtonBottom: number
      segmentHeaderBottom?: number
      gaugeRect: Rect
      dockRect: Rect
    }) {
      const nodes: Record<string, Array<{ hidden?: boolean; getBoundingClientRect(): Rect }>> = {
        '.activity-page': [{ getBoundingClientRect: () => makeRect(0, 0, spec.vw, spec.vh) }],
        '.product-assistant-anchor': [
          { hidden: false, getBoundingClientRect: () => makeRect(spec.vw - 16 - 156, 12, 156, spec.anchorBottom - 12) }
        ],
        '.activity-toolbar-trailing': [
          { hidden: false, getBoundingClientRect: () => makeRect(spec.vw - 16 - 38, 18, 38, spec.innerButtonBottom - 18) }
        ],
        '.ride-settings-toggle': [
          { hidden: false, getBoundingClientRect: () => makeRect(spec.vw - 16 - 34, 20, 34, spec.innerButtonBottom - 20) }
        ],
        '.dual-ring-gauge': [{ getBoundingClientRect: () => spec.gaugeRect }],
        '.activity-overview.segment-track-dock': spec.isSegment
          ? [{ getBoundingClientRect: () => spec.dockRect }]
          : [],
        '.activity-overview': !spec.isSegment ? [{ getBoundingClientRect: () => spec.dockRect }] : [],
        '.activity-header.segment-capsule--unified':
          spec.isSegment && spec.segmentHeaderBottom !== undefined
            ? [{ getBoundingClientRect: () => makeRect(220, 12, spec.vw - 440, spec.segmentHeaderBottom! - 12) }]
            : []
      }
      const querySelectorAll = (selectorList: string) => {
        const out: Array<{ hidden?: boolean; getBoundingClientRect(): Rect }> = []
        for (const part of selectorList.split(',').map(s => s.trim())) {
          if (nodes[part]) out.push(...nodes[part])
        }
        return out
      }
      return {
        querySelector: (selector: string) => querySelectorAll(selector)[0] ?? null,
        querySelectorAll
      }
    }

    // 1. Segment mode: 1080x640, 1024x600, 960x600 (exact R3 Chrome measured bounds)
    const segmentCases = [
      { vw: 1080, vh: 640, anchorBottom: 68.1875, innerButtonBottom: 55.9844, segmentHeaderBottom: 112.5156, gaugeW: 230, gaugeH: 263, dockTop: 473.8125 },
      { vw: 1024, vh: 600, anchorBottom: 67.3594, innerButtonBottom: 55.1562, segmentHeaderBottom: 110.4688, gaugeW: 215, gaugeH: 248, dockTop: 434.6406 },
      { vw: 960, vh: 600, anchorBottom: 66.3906, innerButtonBottom: 54.1875, segmentHeaderBottom: 108.1094, gaugeW: 204, gaugeH: 237, dockTop: 435.6094 }
    ]
    for (const c of segmentCases) {
      const gaugeRect = makeRect(c.vw - 14 - c.gaugeW, 70, c.gaugeW, c.gaugeH)
      const dockRect = makeRect(c.vw - 460, c.dockTop, 446, c.vh - c.dockTop - 12)
      const segHeaderRect = makeRect(220, 12, c.vw - 440, c.segmentHeaderBottom - 12)
      const dom = makePortalDom({
        vw: c.vw,
        vh: c.vh,
        isSegment: true,
        anchorBottom: c.anchorBottom,
        innerButtonBottom: c.innerButtonBottom,
        segmentHeaderBottom: c.segmentHeaderBottom,
        gaugeRect,
        dockRect
      })
      const geo = measureActivityDrawerGeometryFromDom(dom, { innerWidth: c.vw, innerHeight: c.vh }, true)
      const layout = resolveInRideSettingsDrawerLayout({ ...geo, isSegmentMode: true, defaultDrawerWidth: 292 })
      const drawerRect = makeRect(c.vw - layout.trailing - layout.width, layout.top, layout.width, layout.maxHeight)

      // Outer toolbar clearance >= 8px
      expect(drawerRect.top - c.anchorBottom).toBeGreaterThanOrEqual(8)
      // Zero intersection with .activity-header.segment-capsule--unified (>= 8px below it)
      expect(drawerRect.top - segHeaderRect.bottom).toBeGreaterThanOrEqual(8)
      expect(overlapArea(drawerRect, segHeaderRect)).toBe(0)
      // Elevation dock clearance >= 8px & zero overlap
      expect(dockRect.top - drawerRect.bottom).toBeGreaterThanOrEqual(8)
      expect(overlapArea(drawerRect, dockRect)).toBe(0)
      // DualRingGauge zero overlap
      expect(overlapArea(drawerRect, gaugeRect)).toBe(0)
      // Enough room for sticky header + scrollable body + sticky emergency footer
      expect(layout.maxHeight).toBeGreaterThanOrEqual(240)
    }

    // 2. Course mode: 1080x700 (Tier 2 left-shifted), 1440x1050 & 1920x1080 (Tier 1 right-above-gauge)
    const courseCases = [
      { vw: 1080, vh: 700, anchorBottom: 68.1875, innerButtonBottom: 57.2812, gaugeW: 236, gaugeH: 268.55, dockTop: 545.81 },
      { vw: 1440, vh: 1050, anchorBottom: 70.59375, innerButtonBottom: 59.0, gaugeW: 248, gaugeH: 282, dockTop: 890 },
      { vw: 1920, vh: 1080, anchorBottom: 70.0, innerButtonBottom: 58.0, gaugeW: 256, gaugeH: 290, dockTop: 915 }
    ]
    for (const c of courseCases) {
      const gaugeRect = makeRect(c.vw - 16 - c.gaugeW, c.dockTop - 12 - c.gaugeH, c.gaugeW, c.gaugeH)
      const dockRect = makeRect(16, c.dockTop, c.vw - 32, c.vh - c.dockTop - 12)
      const anchorRect = makeRect(c.vw - 16 - 156, 12, 156, c.anchorBottom - 12)
      const dom = makePortalDom({
        vw: c.vw,
        vh: c.vh,
        isSegment: false,
        anchorBottom: c.anchorBottom,
        innerButtonBottom: c.innerButtonBottom,
        gaugeRect,
        dockRect
      })
      const geo = measureActivityDrawerGeometryFromDom(dom, { innerWidth: c.vw, innerHeight: c.vh }, false)
      const layout = resolveInRideSettingsDrawerLayout({ ...geo, isSegmentMode: false, defaultDrawerWidth: 292 })
      const drawerRect = makeRect(c.vw - layout.trailing - layout.width, layout.top, layout.width, layout.maxHeight)

      // Outer toolbar clearance >= 8px and 0 px² overlap (fixes 1080x700 -2.19px and 1440x1050 / 1920x1080 overlap!)
      expect(drawerRect.top - c.anchorBottom).toBeGreaterThanOrEqual(8)
      expect(overlapArea(drawerRect, anchorRect)).toBe(0)
      // DualRingGauge & bottom dock zero overlap
      expect(overlapArea(drawerRect, gaugeRect)).toBe(0)
      expect(overlapArea(drawerRect, dockRect)).toBe(0)
      // 1080x700 Course drawerLeft >= 540
      if (c.vw === 1080) {
        expect(drawerRect.left).toBeGreaterThanOrEqual(540)
      }
    }
  })
})
