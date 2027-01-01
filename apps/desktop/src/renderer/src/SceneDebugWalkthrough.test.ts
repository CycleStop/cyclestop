import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { CatalogSegment } from '../../shared/segmentContracts'

const DEMO_MULTI_CHOICE_WORLD = 'csp-synth-multi-choice'
const DEMO_SINGLE_CHOICE_WORLD = 'csp-synth-short-climb'

vi.mock('../../shared/sceneWeather', async () => {
  const actual = await vi.importActual<typeof import('../../shared/sceneWeather')>('../../shared/sceneWeather')
  const multiWorld = 'csp-synth-multi-choice'
  const multiSpec = Object.freeze({
    worldId: multiWorld,
    wireKey: 'sayramSeason' as const,
    defaultId: 'spring' as const,
    options: Object.freeze([
      Object.freeze({ id: 'spring' as const, label: '春日草甸' }),
      Object.freeze({ id: 'winter' as const, label: '冬日蓝冰' })
    ])
  })
  return {
    ...actual,
    getSceneChoiceSpec: (id?: string | null) => (id === multiWorld ? multiSpec : null),
    resolveSceneChoiceWireParams: (id?: string | null, selected?: string | null) =>
      id === multiWorld ? { sayramSeason: selected === 'winter' ? 'winter' : 'spring' } : {}
  }
})

import { createSceneDebugController, SceneDebugWalkthrough } from './SceneDebugWalkthrough'
import { buildSegmentWorldGalleryItems, SEGMENT_WORLD_SPECS } from './components/workbench/NativeSegmentsPage'

function makeSegment(worldId: string): CatalogSegment {
  const count = 102
  const zeros = Array.from({ length: count }, () => 0)
  const xs = Array.from({ length: count }, (_, i) => i * 5)
  return {
    schemaVersion: 2,
    id: `${worldId}-seg`,
    revision: 1,
    name: `Demo Route (${worldId})`,
    nameSortKey: worldId,
    region: 'Demo Region',
    description: 'Synthetic demo climb for 3D walkthrough verification',
    biomeTheme: 'alpine',
    provenance: { source: 'BUILT_IN', author: 'CycleStop', sourceId: `cyclestop-cyclekit:${worldId}-seg:r1` },
    geoAnchor: { originLatDeg: 0, originLonDeg: 0, originAltitudeMeters: 100, hasRealGeoPath: false },
    metrics: {
      distanceMeters: 100,
      totalAscentMeters: 5,
      totalDescentMeters: 0,
      avgGradePercent: 5.0,
      maxGradePercent: 6.0,
      climbCategory: 'CAT_4',
      catalogRank: 1
    },
    trackBounds: {
      segmentStartMeters: 200,
      segmentEndMeters: 300,
      totalTrackMeters: 505
    },
    profileGrid: {
      stepMeters: 5,
      pointCount: count,
      xMeters: xs,
      yAltitudeMeters: zeros,
      zMeters: zeros,
      gradePercent: zeros,
      curvature: zeros
    },
    sectors: [
      {
        id: 'sec-1',
        index: 0,
        name: 'Main',
        startMeters: 200,
        endMeters: 300,
        distanceMeters: 100,
        elevationGainMeters: 5,
        avgGradePercent: 5.0,
        maxGradePercent: 6.0
      }
    ],
    worldBinding: {
      worldId,
      direction: 1,
      leadInWorldMeters: 0,
      startWorldMeters: 200,
      endWorldMeters: 300
    },
    contentHash: 'sha256:' + '0'.repeat(64)
  }
}

describe('SceneDebugWalkthrough (public-first 3D roam)', () => {
  it('keeps the same telemetry store for every 50 ms cruise update and exact scrub', () => {
    const ctrl = createSceneDebugController(makeSegment(DEMO_SINGLE_CHOICE_WORLD))
    const store = ctrl.store
    ctrl.update(200, 36, true)
    for (let i = 1; i <= 20; i++) {
      const snapshot = ctrl.cruise(0.05, 36, true)
      expect(store.readLatest()?.snapshot).toBe(snapshot)
      expect(snapshot.virtual_kinematics?.route_s_meters).toBeCloseTo(200 + i / 2)
    }
    ctrl.update(175, 0, false)
    expect(store.readLatest()?.snapshot.virtual_kinematics?.route_s_meters).toBe(175)
  })

  it('advances smoothly during cruise and supports scrubbing on both default loop and canonical segments', () => {
    const loopCtrl = createSceneDebugController(null)
    const startLoopS = loopCtrl.store.readLatest()!.snapshot.virtual_kinematics!.route_s_meters
    const afterCruise = loopCtrl.cruise(2, 36, true)
    expect(afterCruise.virtual_kinematics!.route_s_meters).toBeGreaterThan(startLoopS)

    const seg = makeSegment(DEMO_SINGLE_CHOICE_WORLD)
    const segCtrl = createSceneDebugController(seg)
    const scrubbed = segCtrl.update(250, 25, true)
    expect(scrubbed.virtual_kinematics!.route_s_meters).toBe(250)
    expect(scrubbed.segment_session?.phase).toBe('in_segment')
  })

  it('renders route/speed/camera/exit controls and exposes weather/season selector only for multi-choice worlds', () => {
    const multiSeg = makeSegment(DEMO_MULTI_CHOICE_WORLD)
    const singleSeg = makeSegment(DEMO_SINGLE_CHOICE_WORLD)

    const multiHtml = renderToStaticMarkup(
      createElement(SceneDebugWalkthrough, {
        segment: multiSeg,
        segments: [multiSeg, singleSeg],
        weightKg: 70,
        onExit: vi.fn()
      })
    )
    expect(multiHtml).toContain('data-testid="scene-debug-walkthrough"')
    expect(multiHtml).toContain('data-testid="scene-debug-route-select"')
    expect(multiHtml).toContain('data-testid="scene-debug-speed-select"')
    expect(multiHtml).toContain('data-testid="scene-debug-camera-select"')
    expect(multiHtml).toContain('data-testid="scene-debug-exit"')
    expect(multiHtml).toContain('data-testid="scene-debug-weather-row"')
    expect(multiHtml).toContain('data-testid="scene-debug-weather-opt-spring"')
    expect(multiHtml).toContain('data-testid="scene-debug-weather-opt-winter"')

    const singleHtml = renderToStaticMarkup(
      createElement(SceneDebugWalkthrough, {
        segment: singleSeg,
        segments: [singleSeg],
        weightKg: 70,
        onExit: vi.fn()
      })
    )
    expect(singleHtml).toContain('data-testid="scene-debug-walkthrough"')
    expect(singleHtml).not.toContain('data-testid="scene-debug-weather-row"')
  })

  it('guarantees strictly unique worldKey across all segment gallery specs to prevent React reconciliation leaks', () => {
    const specKeys = SEGMENT_WORLD_SPECS.map(s => s.worldKey)
    expect(new Set(specKeys).size).toBe(specKeys.length)
    expect(specKeys.length).toBeGreaterThanOrEqual(11)

    const built = buildSegmentWorldGalleryItems([], { packMode: 'official' })
    const builtKeys = built.map(w => w.worldKey)
    expect(new Set(builtKeys).size).toBe(builtKeys.length)
  })

  it('defaults 3D roam quality to high, renders 0-blur roam dock with launch conversion, and exposes non-jargon low-quality hint', async () => {
    const { getAtmosphereQualityHint } = await import('../../shared/sceneWeather')
    const { SceneAtmospherePicker } = await import('./components/workbench/SceneAtmospherePicker')

    const multiSeg = makeSegment(DEMO_MULTI_CHOICE_WORLD)
    const html = renderToStaticMarkup(
      createElement(SceneDebugWalkthrough, {
        segment: multiSeg,
        segments: [multiSeg],
        weightKg: 70,
        onLaunchSegment: vi.fn(),
        onExit: vi.fn()
      })
    )
    expect(html).toContain('data-testid="scene-roam-dock"')
    expect(html).toContain('data-testid="scene-roam-launch"')
    expect(html).toContain('发车准备')

    const samplePreset = {
      id: 'winter',
      kind: 'season' as const,
      label: '冬日蓝冰',
      shortLabel: '冬日蓝冰',
      caption: '冰封澄澈蓝冰湖岸',
      iconId: 'snowflake' as const,
      accentTone: 'sky' as const,
      qualityRecommendation: 'high_recommended' as const,
      wireKey: 'sayramSeason',
      wireValue: 'winter'
    }
    const lowHint = getAtmosphereQualityHint(samplePreset, 'low')
    expect(lowHint).toBeTruthy()
    expect(lowHint).not.toMatch(/WebGPU|WebGL|MSAA|Shader|DPR/i)
    expect(getAtmosphereQualityHint(samplePreset, 'high')).toBeNull()

    const pickerHtml = renderToStaticMarkup(
      createElement(SceneAtmospherePicker, {
        spec: {
          worldId: DEMO_MULTI_CHOICE_WORLD,
          kind: 'season',
          dimensionTitle: '场景季节',
          defaultId: 'spring',
          l1BadgeSummary: '春日 · 冬日蓝冰',
          presets: [
            { ...samplePreset, id: 'spring', label: '春日草甸', shortLabel: '春日', iconId: 'sprout', qualityRecommendation: 'any', wireValue: 'spring' },
            samplePreset
          ]
        },
        selectedId: 'winter',
        variant: 'compact',
        qualityPreset: 'low'
      })
    )
    expect(pickerHtml).toContain('场景季节')
    expect(pickerHtml).toContain('data-testid="atmosphere-quality-hint"')
    expect(pickerHtml).not.toContain('WebGPU')
  })
})
