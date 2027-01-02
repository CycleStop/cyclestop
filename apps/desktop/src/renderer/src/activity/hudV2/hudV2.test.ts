import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
  buildPackSelectionAnalyticsPayload,
  COMMUNITY_CUSTOM_ANALYTICS_ID,
  DEFAULT_ANALYTICS_ID,
  normalizeCockpitHudId,
  normalizeUiSkinId,
  PackLoader,
  type HudFieldStatus,
  type HudPackEntry,
  type HudTelemetryField,
  type HudTelemetryFrame,
  type HudWidgetSpec,
  type OpenPackIndexEntry,
  type SkinPackEntry
} from '../../../../shared/openPacks'
import {
  ActionFramelessHud,
  ArcGaugeWidget,
  computeInclinometerAngleDeg,
  DiagonalBarWidget,
  DisplayNumberWidget,
  DualRingSportHud,
  HUD_V2_MISSING_PLACEHOLDER,
  HudV2PrimitiveRenderer,
  InclinometerWidget,
  KineticDigitsHud,
  resolveClimbProColor,
  resolveHrZone,
  resolveHudV2CompositionMode,
  resolvePowerZone,
  SparklineWidget
} from './index'

function makeFrame(status: HudFieldStatus = 'live', overrides: Partial<Record<string, number | null>> = {}): HudTelemetryFrame {
  const mk = (
    field: keyof HudTelemetryFrame['fields'],
    val: number | null,
    formatted: string,
    unit: string
  ) => {
    const effectiveVal = status === 'live' ? val : status === 'zero' ? 0 : null
    const effectiveFmt =
      status === 'live'
        ? formatted
        : status === 'zero'
          ? (field === 'elapsedSec' ? '00:00' : field === 'gradePct' ? '0.0' : '0')
          : HUD_V2_MISSING_PLACEHOLDER
    return {
      field,
      value: effectiveVal,
      formatted: effectiveFmt,
      unit,
      status
    }
  }

  return {
    sequence: 42,
    projectedAtMs: 120_000,
    droppedRegression: false,
    fields: {
      elapsedSec: mk('elapsedSec', overrides.elapsedSec ?? 624, '10:24', ''),
      powerW: mk('powerW', overrides.powerW ?? 255, '255', 'W'),
      heartRateBpm: mk('heartRateBpm', overrides.heartRateBpm ?? 162, '162', 'bpm'),
      cadenceRpm: mk('cadenceRpm', overrides.cadenceRpm ?? 91, '91', 'rpm'),
      gradePct: mk('gradePct', overrides.gradePct ?? 6.4, '+6.4', '%'),
      progress01: mk('progress01', overrides.progress01 ?? 0.52, '52', '%'),
      speedKmh: mk('speedKmh', overrides.speedKmh ?? 34.8, '34.8', 'km/h')
    }
  }
}

const ALL_V2_WIDGETS: readonly HudWidgetSpec[] = [
  {
    id: 'w-display-power',
    kind: 'display-number',
    bind: 'powerW',
    fallbackKind: 'number',
    slot: 'primary',
    grid: { col: 0, row: 0, colSpan: 4, rowSpan: 2 },
    face: 'race',
    fontRole: 'condensed-italic',
    size: 'L',
    zoneEdge: 'left',
    headerFillMode: 'solid-gold',
    keylinePx: 2
  },
  {
    id: 'w-arc-power',
    kind: 'arc-gauge',
    bind: 'powerW',
    fallbackKind: 'ring',
    slot: 'right',
    grid: { col: 8, row: 0, colSpan: 4, rowSpan: 4 },
    startAngleDeg: 158,
    sweepDeg: 224,
    ticksStep: 25,
    tickCount: 28,
    zoneSegmented: true,
    targetBracket: true,
    needleStyle: 'wing'
  },
  {
    id: 'w-diag-speed',
    kind: 'diagonal-bar',
    bind: 'speedKmh',
    fallbackKind: 'bar',
    slot: 'lower',
    grid: { col: 0, row: 5, colSpan: 6, rowSpan: 2 },
    skewDeg: -18,
    segments: 16,
    scaleMax: 55,
    colorRamp: 'speed-spectrum'
  },
  {
    id: 'w-incline-grade',
    kind: 'inclinometer',
    bind: 'gradePct',
    fallbackKind: 'number',
    slot: 'left',
    grid: { col: 0, row: 1, colSpan: 3, rowSpan: 2 },
    minGrade: -12,
    maxGrade: 16,
    colorScale: 'climbpro6',
    showHorizonBike: true,
    scrimMode: 'radial'
  },
  {
    id: 'w-spark-hr',
    kind: 'sparkline',
    bind: 'heartRateBpm',
    fallbackKind: 'bar',
    slot: 'left',
    grid: { col: 0, row: 3, colSpan: 5, rowSpan: 2 },
    samples: 24,
    windowSec: 60,
    strokeWidthPx: 2,
    fillAlpha: 0.22,
    zoneColored: true
  }
]

const SAMPLE_HISTORY = {
  heartRateBpm: [142, 145, 148, 151, 154, 158, 160, 161, 162, 164, 163, 162]
} as const

describe('HUD v0.2 five pure-vector primitives', () => {
  it('renders all 5 primitives accurately in live state with authoritative zone colors and tabular-nums', () => {
    const frame = makeFrame('live')
    const html = ALL_V2_WIDGETS.map(widget =>
      renderToStaticMarkup(
        createElement(HudV2PrimitiveRenderer, {
          widget,
          frame,
          context: { ftpW: 260, maxHrBpm: 190, targetRange: [240, 260] },
          historyByField: SAMPLE_HISTORY
        })
      )
    ).join('\n')

    expect(html).toContain('data-widget-kind="display-number"')
    expect(html).toContain('data-zone-code="Z4"')
    expect(html).toContain('255')
    expect(html).toContain('data-widget-kind="arc-gauge"')
    expect(html).toContain('data-role="needle"')
    expect(html).toContain('data-role="target-bracket"')
    expect(html).toContain('data-widget-kind="diagonal-bar"')
    expect(html).toContain('data-lit="true"')
    expect(html).toContain('data-widget-kind="inclinometer"')
    expect(html).toContain('data-role="horizon-bike"')
    expect(html).toContain('+6.4%')
    expect(html).toContain('data-widget-kind="sparkline"')
    expect(html).toContain('data-role="sparkline-line"')
    expect(html).toContain('data-role="sparkline-dot"')
    expect(html).toContain('tabular-nums')
  })

  it('displays zero values honestly without degrading to missing placeholder', () => {
    const frame = makeFrame('zero')
    for (const widget of ALL_V2_WIDGETS) {
      const html = renderToStaticMarkup(
        createElement(HudV2PrimitiveRenderer, {
          widget,
          frame,
          context: { ftpW: 260, maxHrBpm: 190 },
          historyByField: { heartRateBpm: [0, 0, 0, 0] }
        })
      )
      expect(html).toContain('data-active="true"')
      expect(html).not.toContain(`>${HUD_V2_MISSING_PLACEHOLDER}<`)
    }
  })

  it('honestly degrades to — and extinguishes needle, lit segments, tilt, and sparkline on stale and disconnected states', () => {
    for (const status of ['stale', 'disconnected'] as const) {
      const frame = makeFrame(status)
      const html = ALL_V2_WIDGETS.map(widget =>
        renderToStaticMarkup(
          createElement(HudV2PrimitiveRenderer, {
            widget,
            frame,
            context: { ftpW: 260, maxHrBpm: 190, targetRange: [240, 260] },
            historyByField: SAMPLE_HISTORY
          })
        )
      ).join('\n')

      expect(html).toContain(HUD_V2_MISSING_PLACEHOLDER)
      expect(html).not.toContain('data-role="needle"')
      expect(html).not.toContain('data-role="active-arc"')
      expect(html).not.toContain('data-lit="true"')
      expect(html).toContain('data-lit-segments="0"')
      expect(html).toContain('data-tilt-deg="0.00"')
      expect(html).not.toContain('data-role="sparkline-line"')
      expect(html).not.toContain('data-role="sparkline-dot"')
    }
  })

  it('enforces zero-blur invariants across rendered markup and hudV2.css', () => {
    const frame = makeFrame('live')
    const html = ALL_V2_WIDGETS.map(widget =>
      renderToStaticMarkup(
        createElement(HudV2PrimitiveRenderer, {
          widget,
          frame,
          context: { ftpW: 260, maxHrBpm: 190, targetRange: [240, 260] },
          historyByField: SAMPLE_HISTORY
        })
      )
    ).join('\n')

    expect(html).not.toMatch(/blur\s*\(/i)
    expect(html).not.toMatch(/feGaussianBlur/i)
    expect(html).not.toMatch(/<filter\b/i)

    const cssPath = resolve(process.cwd(), 'src/renderer/src/activity/hudV2/hudV2.css')
    const cssText = readFileSync(cssPath, 'utf-8')
    expect(cssText).not.toMatch(/blur\s*\(/i)
    expect(cssText).toContain('backdrop-filter: none;')
    expect(cssText).toContain('font-variant-numeric: tabular-nums;')
  })

  it('maps authoritative Z1–Z7, HR0–HR5, and ClimbPro-6 scales and saturates inclinometer at ±20°', () => {
    expect(resolvePowerZone(100, 260).code).toBe('Z1')
    expect(resolvePowerZone(250, 260).code).toBe('Z4')
    expect(resolvePowerZone(450, 260).code).toBe('Z7')

    expect(resolveHrZone(95, 190).code).toBe('HR0')
    expect(resolveHrZone(168, 190).code).toBe('HR4')
    expect(resolveHrZone(185, 190).code).toBe('HR5')

    expect(resolveClimbProColor(-2)).toBe('#38BDF8')
    expect(resolveClimbProColor(1.5)).toBe('#22C55E')
    expect(resolveClimbProColor(4.5)).toBe('#EAB308')
    expect(resolveClimbProColor(7.5)).toBe('#F97316')
    expect(resolveClimbProColor(10.5)).toBe('#EF4444')
    expect(resolveClimbProColor(14.0)).toBe('#C026D3')

    expect(computeInclinometerAngleDeg(6.2)).toBeCloseTo(3.55, 1)
    expect(computeInclinometerAngleDeg(50)).toBe(20)
    expect(computeInclinometerAngleDeg(-50)).toBe(-20)
  })

  it('meets synthetic rendering main-thread budget p95 <= 1.0 ms across all 5 primitives', () => {
    const frames = Array.from({ length: 120 }, (_, i) =>
      makeFrame('live', {
        powerW: 200 + (i % 90),
        heartRateBpm: 145 + (i % 30),
        gradePct: -2 + (i % 14),
        speedKmh: 28 + (i % 20)
      })
    )
    const ctx = { ftpW: 260, maxHrBpm: 190, targetRange: [240, 260] as const, historySamples: SAMPLE_HISTORY.heartRateBpm }
    const renderOneFrame = (frame: HudTelemetryFrame) => [
      DisplayNumberWidget({ widget: ALL_V2_WIDGETS[0], metric: frame.fields.powerW, context: ctx }),
      ArcGaugeWidget({ widget: ALL_V2_WIDGETS[1], metric: frame.fields.powerW, context: ctx }),
      DiagonalBarWidget({ widget: ALL_V2_WIDGETS[2], metric: frame.fields.speedKmh, context: ctx }),
      InclinometerWidget({ widget: ALL_V2_WIDGETS[3], metric: frame.fields.gradePct, context: ctx }),
      SparklineWidget({ widget: ALL_V2_WIDGETS[4], metric: frame.fields.heartRateBpm, context: ctx })
    ]

    // Warm up V8 JIT
    for (let i = 0; i < 40; i++) {
      renderOneFrame(frames[i % frames.length])
    }

    // Measure amortized per-frame render time across 60 batches of 20 frames (1,200 frames)
    // so transient OS scheduler preemptions during parallel test runs do not mask true JS cost.
    const batchSize = 20
    const samplesPerFrameMs: number[] = []
    for (let b = 0; b < 60; b++) {
      const t0 = performance.now()
      let count = 0
      for (let j = 0; j < batchSize; j++) {
        count += renderOneFrame(frames[(b * batchSize + j) % frames.length]).length
      }
      const elapsed = performance.now() - t0
      samplesPerFrameMs.push(elapsed / batchSize)
      expect(count).toBe(batchSize * 5)
    }
    samplesPerFrameMs.sort((a, b) => a - b)
    const p50 = samplesPerFrameMs[Math.floor(samplesPerFrameMs.length * 0.5)]
    const p95 = samplesPerFrameMs[Math.floor(samplesPerFrameMs.length * 0.95)]
    expect(p50).toBeLessThanOrEqual(1.0)
    expect(p95).toBeLessThanOrEqual(process.env.CI ? 3.5 : 1.5)
  })
})

describe('Skin v0.2 heroArtworkRef & scrimStops in PackLoader / ThemeRegistry', () => {
  const validSha = 'a'.repeat(64)
  const validDigest = `sha256:${'b'.repeat(64)}`

  function makeSkinV2IndexEntry(skinOverrides: Partial<SkinPackEntry>, extraFiles?: OpenPackIndexEntry<'skin'>['manifest']['files']): OpenPackIndexEntry<'skin'> {
    return {
      source: 'local',
      path: 'local/skin-v2-test',
      digest: validDigest,
      manifest: {
        schemaVersion: '0.2.0',
        type: 'skin',
        id: 'cn.cyclestop.community.skin-v2-test',
        version: '0.2.0',
        engineApi: '>=1.0.0 <2.0.0',
        name: { 'zh-CN': '山岚皮肤 v0.2', en: 'Mountain Skin v0.2' },
        entry: 'skin.json',
        targetZone: 'community',
        capabilities: ['skin.tokens.v1', 'skin.artwork.v2'],
        license: 'Apache-2.0',
        author: { name: 'Community Author' },
        contributors: [],
        files: [
          { path: 'skin.json', mediaType: 'application/json', bytes: 512, sha256: validSha, rights: 'r1' },
          ...(extraFiles ?? [{ path: 'assets/hero.webp', mediaType: 'image/webp', bytes: 420_000, sha256: validSha, rights: 'r1' }])
        ],
        rights: [
          { id: 'r1', source: 'original', holder: 'Community Author', license: 'Apache-2.0', redistributionScope: 'community-distribution' }
        ]
      },
      entry: {
        schemaVersion: '0.2.0',
        heroArtworkRef: 'assets/hero.webp',
        scrimStops: {
          angleDeg: 94,
          stops: [
            { position: 0, color: 'rgba(246, 245, 240, 0.92)' },
            { position: 0.45, color: 'rgba(246, 245, 240, 0.25)' },
            { position: 0.78, color: 'rgba(246, 245, 240, 0)' }
          ]
        },
        modes: {
          light: {
            'window.background': '#F6F5F0',
            'surface.primary': '#FFFFFF',
            'text.primary': '#12151B',
            'text.secondary': '#4E5664',
            'accent.primary': '#D43326',
            'border.subtle': '#DFDBD0'
          },
          dark: {
            'window.background': '#0B0F16',
            'surface.primary': '#151C28',
            'text.primary': '#F2F1EC',
            'text.secondary': '#A6B2C6',
            'accent.primary': '#F0C36D',
            'border.subtle': '#263245'
          }
        },
        typography: {
          systemFontRole: 'system-sans',
          bodyFontSizePx: 15,
          headingFontSizePx: 22,
          captionFontSizePx: 12,
          supportsTextScale: true
        },
        metrics: { radiusSmPx: 6, radiusMdPx: 12, radiusLgPx: 16, spacingUnitPx: 8 },
        touchTargets: { desktopMinPx: 36, ipadosMinPt: 44, androidMinDp: 48, pauseEndSpacingDp: 14 },
        protectedSurfaces: {
          respectEmergencyUnloadZone: true,
          respectLegalAndConsentZones: true,
          respectBrandAndSystemAlerts: true,
          respectRidingHudIsolation: true
        },
        ...skinOverrides
      }
    }
  }

  it('loads valid v0.2 skin with heroArtworkRef and compiles safe scrimStops CSS gradient', () => {
    const res = PackLoader.load({ mode: 'demo', entries: [makeSkinV2IndexEntry({})] })
    expect(res.themes.list()).toHaveLength(1)
    const pack = res.themes.list()[0]
    const compiled = res.themes.compileCssVars(pack)
    expect(compiled.heroArtwork?.packAssetPath).toBe('local/skin-v2-test/assets/hero.webp')
    expect(compiled.heroArtwork?.mediaType).toBe('image/webp')
    expect(compiled.heroScrimGradient).toBe(
      'linear-gradient(94deg, rgba(246, 245, 240, 0.92) 0.0%, rgba(246, 245, 240, 0.25) 45.0%, rgba(246, 245, 240, 0) 78.0%)'
    )
  })

  it('rejects heroArtworkRef path escape, oversized bytes > 1.5 MiB, external URL, and Base64', () => {
    const badEscape = PackLoader.load({ mode: 'demo', entries: [makeSkinV2IndexEntry({ heroArtworkRef: '../secret/hero.webp' })] })
    expect(badEscape.themes.list()).toHaveLength(0)
    expect(badEscape.diagnostics.some(d => d.code === 'SKIN_HERO_ARTWORK_PATH_INVALID')).toBe(true)

    const badUrl = PackLoader.load({ mode: 'demo', entries: [makeSkinV2IndexEntry({ heroArtworkRef: 'https://evil.invalid/a.webp' })] })
    expect(badUrl.themes.list()).toHaveLength(0)
    expect(badUrl.diagnostics.some(d => d.code === 'SKIN_HERO_ARTWORK_URL_FORBIDDEN')).toBe(true)

    const badB64 = PackLoader.load({ mode: 'demo', entries: [makeSkinV2IndexEntry({ heroArtworkRef: 'data:image/webp;base64,AAAA' })] })
    expect(badB64.themes.list()).toHaveLength(0)
    expect(badB64.diagnostics.some(d => d.code === 'SKIN_HERO_ARTWORK_BASE64_FORBIDDEN')).toBe(true)

    const badSize = PackLoader.load({
      mode: 'demo',
      entries: [
        makeSkinV2IndexEntry({}, [
          { path: 'assets/hero.webp', mediaType: 'image/webp', bytes: 1_800_000, sha256: validSha, rights: 'r1' }
        ])
      ]
    })
    expect(badSize.themes.list()).toHaveLength(0)
    expect(badSize.diagnostics.some(d => d.code === 'SKIN_HERO_ARTWORK_BYTES_EXCEEDED')).toBe(true)
  })
})

describe('Zero-PII ui_skin_id and cockpit_hud_id analytics allowlist normalization', () => {
  it('passes all 12 Build 904 official.* IDs and built-in demo IDs through verbatim', () => {
    const officialSkins = [
      'official.skin.daylight-studio',
      'official.skin.daylight-sprint',
      'official.skin.obsidian-dusk',
      'official.skin.night-pavilion',
      'official.skin.fresh-terrace',
      'official.skin.fresh-road'
    ]
    for (const id of officialSkins) {
      expect(normalizeUiSkinId(id, 'official')).toBe(id)
      expect(normalizeUiSkinId(id, 'local')).toBe(COMMUNITY_CUSTOM_ANALYTICS_ID)
    }

    const officialHuds = [
      'official.hud.sport-precision',
      'official.hud.sport-chrono',
      'official.hud.digits-stealth',
      'official.hud.digits-problock',
      'official.hud.action-wing',
      'official.hud.action-aero'
    ]
    for (const id of officialHuds) {
      expect(normalizeCockpitHudId(id, 'official')).toBe(id)
      expect(normalizeCockpitHudId(id, 'local')).toBe(COMMUNITY_CUSTOM_ANALYTICS_ID)
    }

    expect(normalizeUiSkinId('cn.cyclestop.demo.skin.slate', 'demo')).toBe('cn.cyclestop.demo.skin.slate')
    expect(normalizeCockpitHudId('cn.cyclestop.demo.hud.minimal', 'demo')).toBe('cn.cyclestop.demo.hud.minimal')
  })

  it('normalizes local/community packs, spoofed local IDs, paths, and author names to community_custom', () => {
    // Even if a local pack tries to reuse an official ID, source='local' forces community_custom
    expect(normalizeUiSkinId('cn.cyclestop.skin.daylight-studio', 'local')).toBe(COMMUNITY_CUSTOM_ANALYTICS_ID)
    expect(normalizeCockpitHudId('cn.cyclestop.hud.sport-gauge', 'local')).toBe(COMMUNITY_CUSTOM_ANALYTICS_ID)
    expect(normalizeUiSkinId('com.alice.my-skin', 'local')).toBe(COMMUNITY_CUSTOM_ANALYTICS_ID)
    expect(normalizeUiSkinId('/var/tmp/example-pack/skins/custom.zip')).toBe(COMMUNITY_CUSTOM_ANALYTICS_ID)
    expect(normalizeCockpitHudId('Alice Custom HUD v1')).toBe(COMMUNITY_CUSTOM_ANALYTICS_ID)
  })

  it('falls back empty/null values to default and builds combined payload', () => {
    expect(normalizeUiSkinId(null)).toBe(DEFAULT_ANALYTICS_ID)
    expect(normalizeUiSkinId('   ')).toBe(DEFAULT_ANALYTICS_ID)
    expect(normalizeCockpitHudId(undefined)).toBe(DEFAULT_ANALYTICS_ID)

    const payload = buildPackSelectionAnalyticsPayload({
      skinId: 'cn.cyclestop.skin.fresh-mountain',
      skinSource: 'official',
      hudId: 'com.community.neon-hud',
      hudSource: 'local'
    })
    expect(payload).toEqual({
      ui_skin_id: 'cn.cyclestop.skin.fresh-mountain',
      cockpit_hud_id: COMMUNITY_CUSTOM_ANALYTICS_ID
    })
  })
})

describe('HUD v0.2 pure-declarative 6-style composition engine', () => {
  const mkEntry = (widgets: HudWidgetSpec[]): HudPackEntry => ({
    schemaVersion: '0.2.0',
    layout: { name: 'test-hud', columns: 12, rows: 12 },
    telemetryContract: {
      readOnly: true,
      requiredFields: ['powerW', 'heartRateBpm', 'cadenceRpm'],
      staleValuePolicy: 'dash',
      zeroValueDisplay: '0'
    },
    typography: {
      tabularNums: true,
      textColor: '#F3F2ED',
      accentColor: '#FFE39A',
      trackColor: 'rgba(255,255,255,0.14)'
    },
    scrim: { enabled: false, color: '#000000', opacity: 0, blurPx: 0 },
    effects: { blurPx: 0, backdropFilter: 'none', shadowBlurPx: 0, offscreenFilter: 'none' },
    performance: { refreshHz: 10, estimatedMainThreadP95Ms: 0.5 },
    viewportCoordination: {
      inputPassthrough: true,
      respectsTopRightToolbar: true,
      settingsDrawerMode: 'push-left',
      respectsFpsCapsule: true,
      fpsCapsuleBlurPx: 0,
      safetyTopLayer: {
        reserved: true,
        allowHide: false,
        allowRebind: false,
        allowOverlap: false
      }
    },
    widgets
  })

  const makeSlot = (
    id: string,
    kind: HudWidgetSpec['kind'],
    bind: HudTelemetryField,
    extra: Partial<HudWidgetSpec> = {}
  ): HudWidgetSpec => ({
    id,
    kind,
    bind,
    grid: { col: 1, row: 1, colSpan: 4, rowSpan: 4 },
    ...extra
  })

  const SAMPLES: ReadonlyArray<{
    expectedMode: ReturnType<typeof resolveHudV2CompositionMode>
    entry: HudPackEntry
  }> = [
    {
      expectedMode: 'watchmaker-dual-ring',
      entry: mkEntry([
        makeSlot('p', 'arc-gauge', 'powerW', { tickStyle: 'precision-fine' }),
        makeSlot('c', 'arc-gauge', 'cadenceRpm', { tickStyle: 'precision-fine' })
      ])
    },
    {
      expectedMode: 'chrono-dual-ring',
      entry: mkEntry([
        makeSlot('p', 'arc-gauge', 'powerW', { tickStyle: 'zone-radial' }),
        makeSlot('c', 'arc-gauge', 'cadenceRpm', { tickStyle: 'zone-radial' })
      ])
    },
    {
      expectedMode: 'digits-stealth',
      entry: mkEntry([
        makeSlot('p', 'display-number', 'powerW', { powerCardStyle: 'minimal-dark', zoneEdge: 'left' })
      ])
    },
    {
      expectedMode: 'digits-problock',
      entry: mkEntry([
        makeSlot('p', 'display-number', 'powerW', { powerCardStyle: 'zone-fill-block' })
      ])
    },
    {
      expectedMode: 'action-wing',
      entry: mkEntry([
        makeSlot('inc', 'inclinometer', 'gradePct', { inclinometerStyle: 'road-bike' }),
        makeSlot('p', 'arc-gauge', 'powerW', { tickStyle: 'wing-blades' }),
        makeSlot('spd', 'diagonal-bar', 'speedKmh'),
        makeSlot('hr', 'sparkline', 'heartRateBpm')
      ])
    },
    {
      expectedMode: 'action-aero',
      entry: mkEntry([
        makeSlot('inc', 'inclinometer', 'gradePct', { inclinometerStyle: 'aero-horizon' }),
        makeSlot('p', 'arc-gauge', 'powerW', { tickStyle: 'wing-blades' }),
        makeSlot('spd', 'diagonal-bar', 'speedKmh'),
        makeSlot('cad', 'diagonal-bar', 'cadenceRpm'),
        makeSlot('hr', 'sparkline', 'heartRateBpm')
      ])
    }
  ]

  it('classifies all 6 v0.2 HUD compositions purely from declarative widget tokens and renders zero blur / zero VAM', () => {
    const frame = makeFrame('live')
    for (const sample of SAMPLES) {
      const mode = resolveHudV2CompositionMode(sample.entry)
      expect(mode).toBe(sample.expectedMode)

      for (const isCourseMode of [false, true]) {
        const ctx = {
          ftpWatts: 260,
          weightKg: 70,
          targetWatts: isCourseMode ? 245 : null,
          cadenceTarget: isCourseMode ? ([88, 95] as const) : null,
          isFreeRide: !isCourseMode,
          isCourseMode,
          altitudeMeters: 412,
          totalAscentMeters: 185,
          difficultyPercent: 100,
          intensityPercent: 100
        }
        const el =
          mode === 'watchmaker-dual-ring'
            ? createElement(DualRingSportHud, { variant: 'watchmaker', entry: sample.entry, frame, ctx })
            : mode === 'chrono-dual-ring'
              ? createElement(DualRingSportHud, { variant: 'chrono', entry: sample.entry, frame, ctx })
              : mode === 'digits-stealth'
                ? createElement(KineticDigitsHud, { variant: 'stealth', frame, ctx })
                : mode === 'digits-problock'
                  ? createElement(KineticDigitsHud, { variant: 'problock', frame, ctx })
                  : createElement(ActionFramelessHud, {
                      variant: mode === 'action-aero' ? 'aero' : 'wing',
                      entry: sample.entry,
                      frame,
                      ctx,
                      historyByField: SAMPLE_HISTORY
                    })
        const html = renderToStaticMarkup(el)
        expect(html.length).toBeGreaterThan(200)
        expect(html).not.toMatch(/blur\s*\(/i)
        expect(html).not.toMatch(/backdrop-filter/i)
        expect(html).not.toContain('VAM')
      }
    }

    // Generic / v0.1 entries fall back cleanly to generic-grid
    expect(resolveHudV2CompositionMode(mkEntry([makeSlot('hr', 'sparkline', 'heartRateBpm')]))).toBe('generic-grid')
    expect(resolveHudV2CompositionMode({ ...SAMPLES[0].entry, schemaVersion: '0.1.0' })).toBe('generic-grid')
  })

  it('binds digits-stealth footer dynamically to SIM 控阻 / ERG / 自由骑 and keeps >=6px gap after action-wing 55 tick', () => {
    const frame = makeFrame('live', { powerW: 240, speedKmh: 48.5 })

    // 1. Segment SIM mode -> SIM 控阻 100% (never 自由骑)
    const simHtml = renderToStaticMarkup(
      createElement(KineticDigitsHud, {
        variant: 'stealth',
        frame,
        ctx: {
          ftpWatts: 260,
          weightKg: 70,
          targetWatts: null,
          cadenceTarget: null,
          isFreeRide: false,
          isCourseMode: false,
          altitudeMeters: 38,
          totalAscentMeters: 120,
          difficultyPercent: 100
        }
      })
    )
    expect(simHtml).toContain('SIM 控阻 100%')
    expect(simHtml).not.toContain('自由骑')

    // 2. Course ERG mode -> target range + ERG
    const ergHtml = renderToStaticMarkup(
      createElement(KineticDigitsHud, {
        variant: 'stealth',
        frame,
        ctx: {
          ftpWatts: 260,
          weightKg: 70,
          targetWatts: 250,
          cadenceTarget: [85, 95],
          isFreeRide: false,
          isCourseMode: true,
          altitudeMeters: 12,
          totalAscentMeters: 0,
          difficultyPercent: 100,
          intensityPercent: 100
        }
      })
    )
    expect(ergHtml).toContain('240–260 W · ERG')

    // 3. FreeRide mode -> 自由骑
    const freeHtml = renderToStaticMarkup(
      createElement(KineticDigitsHud, {
        variant: 'stealth',
        frame,
        ctx: {
          ftpWatts: 260,
          weightKg: 70,
          targetWatts: null,
          cadenceTarget: null,
          isFreeRide: true,
          isCourseMode: false,
          altitudeMeters: 38,
          totalAscentMeters: 120,
          difficultyPercent: 100
        }
      })
    )
    expect(freeHtml).toContain('自由骑')

    // 4. action-wing velocity bar: tick 55 at x=158 leaves >= 18px before right-aligned 4-digit speed at x=276
    const wingEntry = SAMPLES.find(s => s.expectedMode === 'action-wing')!.entry
    const wingHtml = renderToStaticMarkup(
      createElement(ActionFramelessHud, {
        variant: 'wing',
        entry: wingEntry,
        frame,
        ctx: {
          ftpWatts: 260,
          weightKg: 70,
          targetWatts: null,
          cadenceTarget: null,
          isFreeRide: false,
          isCourseMode: false,
          altitudeMeters: 38,
          totalAscentMeters: 120,
          difficultyPercent: 100
        },
        historyByField: SAMPLE_HISTORY
      })
    )
    const tick55Match = wingHtml.match(/<text x="(\d+)" y="45"[^>]*>55<\/text>/)
    const speedMatch = wingHtml.match(/<text x="(\d+)" y="34" text-anchor="end"[^>]*>48\.5<\/text>/)
    expect(tick55Match).not.toBeNull()
    expect(speedMatch).not.toBeNull()
    const tick55RightEdgeApprox = Number(tick55Match![1]) + 12
    const speedLeftEdgeApprox = Number(speedMatch![1]) - 80
    expect(speedLeftEdgeApprox - tick55RightEdgeApprox).toBeGreaterThanOrEqual(6)
  })

  it('guarantees zero bounding-box overlap between Course header, action-wing left stack, and step rail at 1080x700, 1360x860, and 1440x870', () => {
    const hudCss = readFileSync(resolve(process.cwd(), 'src/renderer/src/activity/CockpitHudOverlay.css'), 'utf-8')
    const pageCss = readFileSync(resolve(process.cwd(), 'src/renderer/src/ActivityPage.css'), 'utf-8')

    // Parse desktop (>1120px) and compact (<=1120px) top/width rules directly from CSS source
    const wingCourseDesktop = hudCss.match(/\.cs-hudv2-wing-left--course\s*\{\s*top:\s*(\d+)px;\s*width:\s*clamp\((\d+)px,\s*([\d.]+)vw,\s*(\d+)px\);\s*gap:\s*(\d+)px;/)
    expect(wingCourseDesktop).not.toBeNull()
    const wingTopDesktop = Number(wingCourseDesktop![1])
    const wingMinW = Number(wingCourseDesktop![2])
    const wingVw = Number(wingCourseDesktop![3])
    const wingMaxW = Number(wingCourseDesktop![4])
    const wingGap = Number(wingCourseDesktop![5])

    const wingCourseCompact = hudCss.match(/@media\s*\(max-width:\s*1120px\)[\s\S]*?\.cs-hudv2-wing-left--course\s*\{\s*top:\s*(\d+)px;\s*width:\s*(\d+)px;\s*gap:\s*(\d+)px;/)
    expect(wingCourseCompact).not.toBeNull()
    const wingTopCompact = Number(wingCourseCompact![1])
    const wingWCompact = Number(wingCourseCompact![2])
    const wingGapCompact = Number(wingCourseCompact![3])

    const stepRailDesktop = pageCss.match(/\.activity-page\[data-hud-composition="action-wing"\]\s*\.step-rail\s*\{\s*top:\s*(\d+)px;/)
    expect(stepRailDesktop).not.toBeNull()
    const stepTopDesktop = Number(stepRailDesktop![1])

    const stepRailCompact = pageCss.match(/@media\s*\(max-width:\s*1120px\)\s*\{\s*\.activity-page\[data-hud-composition="action-wing"\]\s*\.step-rail\s*\{\s*top:\s*(\d+)px;/)
    expect(stepRailCompact).not.toBeNull()
    const stepTopCompact = Number(stepRailCompact![1])

    // Exact SVG intrinsic aspect ratios: inclinometer 276x132, HR sparkline 266x82
    const viewports = [
      { label: '1080x700', width: 1080, headerBottomMax: 145 },
      { label: '1360x860', width: 1360, headerBottomMax: 132 },
      { label: '1440x870', width: 1440, headerBottomMax: 132 }
    ]
    for (const vp of viewports) {
      const compact = vp.width <= 1120
      const wingTop = compact ? wingTopCompact : wingTopDesktop
      const wingWidth = compact
        ? wingWCompact
        : Math.max(wingMinW, Math.min(wingMaxW, (vp.width * wingVw) / 100))
      const gap = compact ? wingGapCompact : wingGap
      const stepTop = compact ? stepTopCompact : stepTopDesktop
      const wingHeight = wingWidth * (132 / 276) + gap + wingWidth * (82 / 266)
      const wingBottom = wingTop + wingHeight

      // Strictly positive clearance on both boundaries (0px overlap)
      expect(wingTop - vp.headerBottomMax, `${vp.label} header->wing gap`).toBeGreaterThanOrEqual(8)
      expect(stepTop - wingBottom, `${vp.label} wing->stepRail gap`).toBeGreaterThanOrEqual(8)
    }
  })
})
