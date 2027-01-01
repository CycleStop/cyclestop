import * as T from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getGateArt } from './gateArtProvider'
import {
  FOLDED_PEAK_DIMENSIONS,
  GATE_TIER_BUDGETS,
  IndexedMeshBuilder,
  appendFinishGateGeometry,
  appendSplitGateGeometry,
  appendStartGateGeometry,
  appendWorkoutGateGeometry,
  createFoldedPeakGateLayer,
  createGateAtlas,
  createSharedFadeRampTexture,
  estimateAtlasBytes,
  resolveGateQualityTier
} from './foldedPeakGates'
import {
  FOLDED_PEAK_ZONE_SPECS,
  WorkoutGateLockSolver,
  buildSegmentGatePlan,
  classifyGatePowerZone,
  computeGateBasis,
  isSegmentGateVisible,
  projectGatePointTopPx,
  resolveDesktopWorkoutGateStep,
  resolveWorkoutGateVisual,
  type GatePlanMessage,
  type GateQualityTier,
  type GateStepMessage
} from './gateScheduler'
import { cyclekitRoute, type SceneRoute } from './routeModel'
import { parseInboundMessage } from '../../../mobile-3d/protocol'
import type { WorkoutDefinition } from '../../../shared/contracts'

function stubCanvas2D() {
  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    fillText: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    scale: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    closePath: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    arc: vi.fn(),
    drawImage: vi.fn()
  }
  vi.stubGlobal('document', {
    createElement: () => ({
      width: 0,
      height: 0,
      getContext: () => ctx
    })
  })
  return ctx
}

function makeOpenRoute(overrides?: Partial<Extract<SceneRoute, { closedLoop: false }>>): Extract<SceneRoute, { closedLoop: false }> {
  const total = overrides?.totalLengthMeters ?? 5340
  const base: Extract<SceneRoute, { closedLoop: false }> = {
    routeId: 'test-open-route',
    name: 'Test Climb',
    totalLengthMeters: total,
    closedLoop: false,
    segmentStartMeters: 200,
    segmentEndMeters: 2785,
    sectors: [
      { id: 's1', index: 0, name: 'S1', startMeters: 200, endMeters: 1100, distanceMeters: 900, elevationGainMeters: 40, avgGradePercent: 4.4, maxGradePercent: 7.0 },
      { id: 's2', index: 1, name: 'S2', startMeters: 1100, endMeters: 2050, distanceMeters: 950, elevationGainMeters: 60, avgGradePercent: 6.3, maxGradePercent: 8.5 },
      { id: 's3', index: 2, name: 'S3', startMeters: 2050, endMeters: 2785, distanceMeters: 735, elevationGainMeters: 50, avgGradePercent: 6.8, maxGradePercent: 9.2 }
    ],
    sample: s => ({
      position: [0, 18 + s * 0.05, s],
      tangent: [0, 0.0499376, 0.9987523],
      up: [0, 0.9987523, -0.0499376],
      curvature: 0,
      visualGrade: 0.05,
      widthMeters: 7.0,
      biome: 'pine'
    }),
    ...overrides
  }
  return base
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('Public-first gateArtProvider boundary', () => {
  it('upstream gateArtProvider always returns null (zero official trademark hardcoding)', () => {
    expect(getGateArt('start', 'front.left', { width: 200, height: 48 })).toBeNull()
    expect(getGateArt('start', 'back.center', { width: 200, height: 48 })).toBeNull()
    expect(getGateArt('finish', 'front.left', { width: 200, height: 48 })).toBeNull()
    expect(getGateArt('finish', 'front.right', { width: 200, height: 48 })).toBeNull()
    expect(getGateArt('finish', 'back.center', { width: 200, height: 48 })).toBeNull()
  })
})

describe('Folded Peak four-gate budgets, geometry & draw-call caps (§1, §5)', () => {
  it('meets exact single-gate triangle caps and texture VRAM budgets across all 4 tiers', () => {
    stubCanvas2D()
    const tiers: GateQualityTier[] = ['high', 'standard', 'low', 'webgpu_compat']
    const route = makeOpenRoute()
    const basis = computeGateBasis(route, 200)
    const visual = resolveWorkoutGateVisual({ nextKind: 'target', phase: 'work', targetRatio: 1.12, rampEndRatio: 1.35 })!

    for (const tier of tiers) {
      const budget = GATE_TIER_BUDGETS[tier]
      const atlas = createGateAtlas(tier)
      const texBytes = estimateAtlasBytes(atlas.width, atlas.height, budget.useFadeTexture)
      expect(texBytes).toBeLessThanOrEqual(budget.maxTextureBytes)

      const startStruct = new IndexedMeshBuilder()
      const startGfx = new IndexedMeshBuilder()
      appendStartGateGeometry(startStruct, startGfx, atlas.regions, tier, basis)
      expect(startStruct.triangleCount + startGfx.triangleCount).toBeLessThanOrEqual(budget.maxTrisStart)

      const splitStruct = new IndexedMeshBuilder()
      const splitGfx = new IndexedMeshBuilder()
      appendSplitGateGeometry(splitStruct, splitGfx, atlas.regions, tier, basis)
      expect(splitStruct.triangleCount + splitGfx.triangleCount).toBeLessThanOrEqual(budget.maxTrisSplit)

      const finishStruct = new IndexedMeshBuilder()
      const finishGfx = new IndexedMeshBuilder()
      appendFinishGateGeometry(finishStruct, finishGfx, atlas.regions, tier, basis)
      expect(finishStruct.triangleCount + finishGfx.triangleCount).toBeLessThanOrEqual(budget.maxTrisFinish)

      const wkOpaque = new IndexedMeshBuilder()
      const wkTrans = budget.useFadeTexture ? new IndexedMeshBuilder() : null
      appendWorkoutGateGeometry(wkOpaque, wkTrans, atlas.regions, tier, visual, 'full', 1.0, basis)
      expect(wkOpaque.triangleCount + (wkTrans?.triangleCount ?? 0)).toBeLessThanOrEqual(budget.maxTrisWorkout)

      atlas.dispose()
    }
  })

  it('enforces <= 2 DC (high/standard), 1 DC (low/compat), and 0 DC when no gate is visible', () => {
    stubCanvas2D()
    const route = makeOpenRoute()
    const segGates = buildSegmentGatePlan(route)
    const visual = resolveWorkoutGateVisual({ nextKind: 'target', phase: 'work', targetRatio: 0.72 })!

    for (const tier of ['high', 'standard', 'low', 'webgpu_compat'] as const) {
      const budget = GATE_TIER_BUDGETS[tier]
      const scene = new T.Scene()
      const layer = createFoldedPeakGateLayer(scene, tier)

      // Far away from all gates -> 0 DC
      const emptyStats = layer.update({ route, riderS: 600, segmentGates: segGates, workoutGate: null })
      expect(emptyStats.drawCalls).toBe(0)
      expect(emptyStats.triangles).toBe(0)

      // Approaching START (200m)
      const startStats = layer.update({ route, riderS: 150, segmentGates: segGates, workoutGate: null })
      expect(startStats.drawCalls).toBeLessThanOrEqual(budget.maxDrawCalls)
      expect(startStats.triangles).toBeLessThanOrEqual(budget.maxTrisLayer)
      expect(startStats.visibleSegmentGates).toBe(1)

      // Approaching SPLIT S2 (1100m)
      const splitStats = layer.update({ route, riderS: 1020, segmentGates: segGates, workoutGate: null })
      expect(splitStats.drawCalls).toBeLessThanOrEqual(budget.maxDrawCalls)
      expect(splitStats.visibleSegmentGates).toBe(1)

      // Approaching FINISH (2785m) + simultaneous WORKOUT gate -> still <= maxDrawCalls & <= maxTrisLayer!
      const comboStats = layer.update({
        route,
        riderS: 2700,
        segmentGates: segGates,
        workoutGate: {
          visible: true,
          mode: 'full',
          distanceM: 50,
          routeS: 2750,
          remainingSec: 6,
          locked: false,
          pulseGain: 1,
          visual
        }
      })
      expect(comboStats.drawCalls).toBeLessThanOrEqual(budget.maxDrawCalls)
      expect(comboStats.triangles).toBeLessThanOrEqual(budget.maxTrisLayer)
      expect(comboStats.visibleSegmentGates).toBe(1)
      expect(comboStats.workoutVisible).toBe(true)

      layer.dispose()
      expect(scene.children).toHaveLength(0)
    }
  })

  it('pre-bakes shared 64x256 RGBA8 fade ramp with exact spec alpha stops and 0.91 cartridge row', () => {
    const tex = createSharedFadeRampTexture()
    expect(tex.image.width).toBe(64)
    expect(tex.image.height).toBe(256)
    const data = tex.image.data as Uint8Array
    // Cartridge row y=2 -> alpha = 0.91 (~232)
    expect(data[(2 * 64 + 10) * 4 + 3] / 255).toBeCloseTo(0.91, 2)
    // Start of ramp y=8 -> alpha = 0.97
    expect(data[(8 * 64 + 10) * 4 + 3] / 255).toBeCloseTo(0.97, 2)
    // End of ramp y=255 -> alpha = 0.00
    expect(data[(255 * 64 + 10) * 4 + 3]).toBe(0)
    tex.dispose()
  })

  it('keeps four-gate heights/clearances exact and clears iPad 1180x820 144pt top HUD safe zone (§1, §4)', () => {
    expect(FOLDED_PEAK_DIMENSIONS.start.topY).toBe(4.10)
    expect(FOLDED_PEAK_DIMENSIONS.start.clearanceY).toBe(3.26)
    expect(FOLDED_PEAK_DIMENSIONS.split.topY).toBe(3.90)
    expect(FOLDED_PEAK_DIMENSIONS.split.clearanceY).toBe(3.36)
    expect(FOLDED_PEAK_DIMENSIONS.finish.topY).toBe(4.10)
    expect(FOLDED_PEAK_DIMENSIONS.finish.clearanceY).toBe(3.22)
    expect(FOLDED_PEAK_DIMENSIONS.workout.topY).toBe(3.94)
    expect(FOLDED_PEAK_DIMENSIONS.workout.clearanceY).toBe(3.36)

    // Generic chase @ 16m (fov=50, eyeY=2.61, back=5.45, pitch=-0.0445, bottomFrac=0.14)
    const chaseTop = projectGatePointTopPx(4.10, -0.55, 16, {
      heightPx: 820, fovYDeg: 50, eyeY: 2.61, backOffset: 5.45, pitchRad: -0.0445, bottomFraction: 0.14, isCockpit: false
    })
    expect(chaseTop).toBeGreaterThanOrEqual(145)

    // Generic cockpit @ 8m (fov=62, eyeY=1.53, back=-0.37, pitch=-0.015)
    const cockpitTop = projectGatePointTopPx(4.10, -0.55, 8, {
      heightPx: 820, fovYDeg: 62, eyeY: 1.53, backOffset: -0.37, pitchRad: -0.015, bottomFraction: 0.14, isCockpit: true
    })
    expect(cockpitTop).toBeGreaterThanOrEqual(145)

    // Longjing chase @ 16m (fov=50, eyeY=2.70, back=5.20, pitch=-0.0468, bottomFrac=0.14)
    const ljChaseTop = projectGatePointTopPx(4.10, -0.55, 16, {
      heightPx: 820, fovYDeg: 50, eyeY: 2.70, backOffset: 5.20, pitchRad: -0.0468, bottomFraction: 0.14, isCockpit: false
    })
    expect(ljChaseTop).toBeGreaterThanOrEqual(145)

    // Longjing cockpit @ 8m (fov=60, eyeY=1.52, back=-0.35, pitch=-0.0085)
    const ljCockpitTop = projectGatePointTopPx(4.10, -0.55, 8, {
      heightPx: 820, fovYDeg: 60, eyeY: 1.52, backOffset: -0.35, pitchRad: -0.0085, bottomFraction: 0.14, isCockpit: true
    })
    expect(ljCockpitTop).toBeGreaterThanOrEqual(145)
  })

  it('maps quality + webgpu_compat flag to all 4 tiers', () => {
    expect(resolveGateQualityTier('high', false)).toBe('high')
    expect(resolveGateQualityTier('standard', false)).toBe('standard')
    expect(resolveGateQualityTier('low', false)).toBe('low')
    expect(resolveGateQualityTier('high', true)).toBe('webgpu_compat')
  })
})

describe('Segment gate planning (START + SPLIT + FINISH across desktop & mobile gatePlan)', () => {
  it('reuses only static gates across scrubs, reversals and turnaround clipping', () => {
    stubCanvas2D()
    const route = makeOpenRoute()
    const reverse = makeOpenRoute({ world: { direction: -1, route, toWorld: s => 5340 - s } })
    const layer = createFoldedPeakGateLayer(new T.Scene(), 'high')
    const gates = buildSegmentGatePlan(route)
    expect(buildSegmentGatePlan(route, null)).toBe(gates)
    expect(Object.isFrozen(gates) && gates.every(Object.isFrozen)).toBe(true)
    expect(buildSegmentGatePlan(reverse)[0].worldMeters).toBe(5140)
    const at = (r: SceneRoute, riderS: number, turnaroundMeters?: number) =>
      layer.update({ route: r, riderS, segmentGates: buildSegmentGatePlan(r), workoutGate: null, turnaroundMeters })
    const empty = at(route, 600)
    const summary = layer.root.userData.visibleGates
    expect(Object.isFrozen(empty) && Object.isFrozen(summary)).toBe(true)
    expect(at(route, 950).visibleSegmentGates).toBe(1)
    expect(at(route, 950, 1110)).toBe(empty)
    expect(at(reverse, 600)).toBe(empty)
    expect(layer.root.userData.visibleGates).toBe(summary)
    expect(at(reverse, 200).visibleSegmentGates).toBe(1)
    expect(layer.root.userData.visibleGates[0].worldMeters).toBe(5140)
    expect(at(route, 200).visibleSegmentGates).toBe(1)
    expect(layer.root.userData.visibleGates[0].worldMeters).toBe(200)
    expect(at(route, 213)).toBe(empty)
    expect(at(route, 950).visibleSegmentGates).toBe(1)
    layer.dispose()
  })

  it('plans START, S2/S3 SPLIT, and FINISH from route sectors and honors mobile gatePlan alternate finish', () => {
    const route = makeOpenRoute()
    const localGates = buildSegmentGatePlan(route)
    expect(localGates.map(g => `${g.kind}:${g.label}@${g.sMeters}`)).toEqual([
      'start:START@200',
      'finish:FINISH@2785',
      'split:S2@1100',
      'split:S3@2050'
    ])

    // Mobile world route with empty sectors + full summit end, overridden by host gatePlan for an alternate short finish!
    const mobileRoute = makeOpenRoute({ sectors: [], segmentEndMeters: 5000 })
    const plan: GatePlanMessage = {
      v: 1,
      type: 'gatePlan',
      sessionEpoch: 'epoch-1',
      seq: 1,
      routeId: 'test-short-finish',
      routeRevision: '1',
      leg: 0,
      effort: 1,
      startM: 200,
      endM: 2200,
      sectorEndsM: [900, 1600, 2200]
    }
    const mobileGates = buildSegmentGatePlan(mobileRoute, plan)
    expect(buildSegmentGatePlan(mobileRoute, plan)).toBe(mobileGates)
    expect(buildSegmentGatePlan(mobileRoute, { ...plan, leg: 2, endM: 2300 })[1].sMeters).toBe(2300)
    expect(buildSegmentGatePlan(mobileRoute)[1].sMeters).toBe(5000)
    expect(mobileGates.map(g => `${g.kind}:${g.label}@${g.sMeters}`)).toEqual([
      'start:START@200',
      'finish:FINISH@2200',
      'split:S2@900',
      'split:S3@1600'
    ])
  })

  it('keeps START/FINISH visible within [-12m, +150m] and never drops START/FINISH near turnarounds', () => {
    expect(isSegmentGateVisible(2785, 2635, null, 'finish')).toBe(true)
    expect(isSegmentGateVisible(2785, 2634.9, null, 'finish')).toBe(false)
    expect(isSegmentGateVisible(2785, 2797, null, 'finish')).toBe(true)
    expect(isSegmentGateVisible(2785, 2797.1, null, 'finish')).toBe(false)
    // Split within +/-18m of turnaround is hidden, while FINISH is preserved
    expect(isSegmentGateVisible(1100, 1050, 1110, 'split')).toBe(false)
    expect(isSegmentGateVisible(2785, 2740, 2795, 'finish')).toBe(true)
    // Closed loop has zero segment gates
    expect(buildSegmentGatePlan(cyclekitRoute)).toEqual([])
  })
})

describe('Two-stage relative lock-distance workout gate solver (§3)', () => {
  function makeStep(overrides?: Partial<GateStepMessage>): GateStepMessage {
    return {
      v: 1,
      type: 'gateStep',
      sessionEpoch: 'wk-epoch',
      seq: 1,
      poseSeq: 1,
      ageMs: 0,
      workoutRevision: 'wk:1',
      stepOrdinal: 0,
      occurrence: 0,
      durationMs: 60_000,
      remainingMs: 12_000,
      running: true,
      nextKind: 'target',
      phase: 'work',
      targetRatio: 1.10,
      ...overrides
    }
  }

  it('classifies upper-inclusive FTP zones Z1-Z7 accurately', () => {
    expect(classifyGatePowerZone(0.55).id).toBe('Z1')
    expect(classifyGatePowerZone(0.56).id).toBe('Z2')
    expect(classifyGatePowerZone(0.75).id).toBe('Z2')
    expect(classifyGatePowerZone(0.90).id).toBe('Z3')
    expect(classifyGatePowerZone(1.05).id).toBe('Z4')
    expect(classifyGatePowerZone(1.20).id).toBe('Z5')
    expect(classifyGatePowerZone(1.50).id).toBe('Z6')
    expect(classifyGatePowerZone(1.51).id).toBe('Z7')
    expect(FOLDED_PEAK_ZONE_SPECS.FREE.color).toBe('#65E9E1')
    expect(FOLDED_PEAK_ZONE_SPECS.END.color).toBe('#FFE39A')
  })

  it('executes exact Stage 2 lock: 24m@3s -> 16m@2s -> 8m@1s -> 0m@0s (<= 0.01m)', () => {
    const solver = new WorkoutGateLockSolver()
    const v = 8 // 8 m/s
    let rideM = 500
    let now = 0
    // Preview from r = 10s down to r = 0s in 0.1s steps
    let out3 = 0, out2 = 0, out1 = 0, out0 = 99
    for (let i = 0; i <= 100; i++) {
      const remSec = Number((10 - i * 0.1).toFixed(4))
      const out = solver.update({
        dt: i === 0 ? 0 : 0.1,
        nowSec: now,
        speedMps: v,
        unwrappedRideM: rideM,
        riderS: rideM,
        routeLengthM: 5340,
        closedLoop: false,
        paused: false,
        step: makeStep({ seq: i + 1, remainingMs: Math.round(remSec * 1000) }),
        sampleAgeSec: 0,
        nearestSegmentGateDistM: 500,
        reducedMotionOrLow: false
      })
      if (Math.abs(remSec - 3.0) < 1e-4) out3 = out.distanceM
      if (Math.abs(remSec - 2.0) < 1e-4) out2 = out.distanceM
      if (Math.abs(remSec - 1.0) < 1e-4) out1 = out.distanceM
      if (Math.abs(remSec - 0.0) < 1e-4) out0 = out.distanceM
      rideM += v * 0.1
      now += 0.1
    }
    expect(out3).toBeCloseTo(24, 1)
    expect(out2).toBeCloseTo(16, 1)
    expect(out1).toBeCloseTo(8, 1)
    expect(out0).toBeLessThanOrEqual(0.01)
  })

  it('respects short-interval preview window min(12s, 0.45*dur) and hides < 6s steps', () => {
    const solver = new WorkoutGateLockSolver()
    // 15s step -> preview = 6.75s
    const hidden15 = solver.update({
      dt: 0.1, nowSec: 1, speedMps: 8, unwrappedRideM: 100, riderS: 100, routeLengthM: 5000,
      closedLoop: false, paused: false, step: makeStep({ durationMs: 15_000, remainingMs: 7000 }),
      sampleAgeSec: 0, nearestSegmentGateDistM: 500, reducedMotionOrLow: false
    })
    expect(hidden15.visible).toBe(false)

    const shown15 = solver.update({
      dt: 0.1, nowSec: 1.5, speedMps: 8, unwrappedRideM: 104, riderS: 104, routeLengthM: 5000,
      closedLoop: false, paused: false, step: makeStep({ durationMs: 15_000, remainingMs: 6500 }),
      sampleAgeSec: 0, nearestSegmentGateDistM: 500, reducedMotionOrLow: false
    })
    expect(shown15.visible).toBe(true)

    // < 6s step -> never shown
    const hiddenShort = solver.update({
      dt: 0.1, nowSec: 2, speedMps: 8, unwrappedRideM: 108, riderS: 108, routeLengthM: 5000,
      closedLoop: false, paused: false, step: makeStep({ stepOrdinal: 2, durationMs: 5_000, remainingMs: 2_000 }),
      sampleAgeSec: 0, nearestSegmentGateDistM: 500, reducedMotionOrLow: false
    })
    expect(hiddenShort.visible).toBe(false)
  })

  it('freezes at zero speed without colliding into stopped rider, freezes on pause, and withdraws on >500ms stale', () => {
    const solver = new WorkoutGateLockSolver()
    const moving = solver.update({
      dt: 0.1, nowSec: 1, speedMps: 8, unwrappedRideM: 200, riderS: 200, routeLengthM: 5000,
      closedLoop: false, paused: false, step: makeStep({ remainingMs: 8000 }),
      sampleAgeSec: 0, nearestSegmentGateDistM: 500, reducedMotionOrLow: false
    })
    expect(moving.visible).toBe(true)
    const frozenAt = moving.routeS

    // Pause freezes world position
    const paused = solver.update({
      dt: 0.1, nowSec: 1.1, speedMps: 0, unwrappedRideM: 200, riderS: 200, routeLengthM: 5000,
      closedLoop: false, paused: true, step: makeStep({ remainingMs: 8000, running: false }),
      sampleAgeSec: 0, nearestSegmentGateDistM: 500, reducedMotionOrLow: false
    })
    expect(paused.visible).toBe(true)
    expect(paused.routeS).toBeCloseTo(frozenAt, 5)

    // Zero speed for 0.6s -> freezes and degrades to road-only
    let zeroOut = moving
    for (let i = 0; i < 6; i++) {
      zeroOut = solver.update({
        dt: 0.1, nowSec: 2 + i * 0.1, speedMps: 0, unwrappedRideM: 200, riderS: 200, routeLengthM: 5000,
        closedLoop: false, paused: false, step: makeStep({ remainingMs: 7000 - i * 100 }),
        sampleAgeSec: 0, nearestSegmentGateDistM: 500, reducedMotionOrLow: false
      })
    }
    expect(zeroOut.mode).toBe('road')
    expect(zeroOut.distanceM).toBeGreaterThan(0)

    // Stale sample (>0.5s) withdraws prediction cleanly
    const stale = solver.update({
      dt: 0.1, nowSec: 3, speedMps: 8, unwrappedRideM: 200, riderS: 200, routeLengthM: 5000,
      closedLoop: false, paused: false, step: makeStep({ remainingMs: 6000 }),
      sampleAgeSec: 0.6, nearestSegmentGateDistM: 500, reducedMotionOrLow: false
    })
    expect(stale.visible).toBe(false)
  })

  it('demotes to road-only at <35m from segment gate, recovers after >40m for 0.5s, and pulses 220ms on advance only', () => {
    const solver = new WorkoutGateLockSolver()
    const near = solver.update({
      dt: 0.1, nowSec: 1, speedMps: 8, unwrappedRideM: 200, riderS: 200, routeLengthM: 5000,
      closedLoop: false, paused: false, step: makeStep({ remainingMs: 9000 }),
      sampleAgeSec: 0, nearestSegmentGateDistM: 34.9, reducedMotionOrLow: false
    })
    expect(near.mode).toBe('road')

    // Still <40m -> stays road (normal 0.1s frames, no >250ms drop-frame collapse)
    let mid = near
    for (let i = 0; i < 6; i++) {
      mid = solver.update({
        dt: 0.1, nowSec: 1.1 + i * 0.1, speedMps: 8, unwrappedRideM: 200.8 + i * 0.8, riderS: 200.8 + i * 0.8,
        routeLengthM: 5000, closedLoop: false, paused: false, step: makeStep({ remainingMs: 8900 - i * 100 }),
        sampleAgeSec: 0, nearestSegmentGateDistM: 38, reducedMotionOrLow: false
      })
    }
    expect(mid.mode).toBe('road')

    // >40m for 0.5s -> recovers to full (when not locked)
    let recovered = mid
    for (let i = 0; i < 6; i++) {
      recovered = solver.update({
        dt: 0.1, nowSec: 2.0 + i * 0.1, speedMps: 8, unwrappedRideM: 210 + i * 0.8, riderS: 210 + i * 0.8,
        routeLengthM: 5000, closedLoop: false, paused: false, step: makeStep({ remainingMs: 7800 - i * 100 }),
        sampleAgeSec: 0, nearestSegmentGateDistM: 40.1, reducedMotionOrLow: false
      })
    }
    expect(recovered.mode).toBe('full')

    // Crossing pulse on 'advance', suppressed on low tier
    const pulseSolver = new WorkoutGateLockSolver()
    pulseSolver.update({
      dt: 0.05, nowSec: 1.0, speedMps: 8, unwrappedRideM: 100, riderS: 100, routeLengthM: 5000,
      closedLoop: false, paused: false,
      step: makeStep({ stepOrdinal: 1, remainingMs: 9000, transitionId: 't-1', cause: 'advance' }),
      sampleAgeSec: 0, nearestSegmentGateDistM: 500, reducedMotionOrLow: false
    })
    const midPulse = pulseSolver.update({
      dt: 0.11, nowSec: 1.11, speedMps: 8, unwrappedRideM: 101, riderS: 101, routeLengthM: 5000,
      closedLoop: false, paused: false,
      step: makeStep({ stepOrdinal: 1, remainingMs: 8890, transitionId: 't-1', cause: 'advance' }),
      sampleAgeSec: 0, nearestSegmentGateDistM: 500, reducedMotionOrLow: false
    })
    expect(midPulse.pulseGain).toBeGreaterThan(1.05)

    const lowPulse = pulseSolver.update({
      dt: 0.05, nowSec: 1.16, speedMps: 8, unwrappedRideM: 101.4, riderS: 101.4, routeLengthM: 5000,
      closedLoop: false, paused: false,
      step: makeStep({ stepOrdinal: 2, remainingMs: 8800, transitionId: 't-2', cause: 'advance' }),
      sampleAgeSec: 0, nearestSegmentGateDistM: 500, reducedMotionOrLow: true
    })
    expect(lowPulse.pulseGain).toBe(1)
  })

  it('resolves desktop workout steps including STEADY, RAMP, FREE_RIDE and final COMPLETE', () => {
    const workout = {
      id: 'wk-1',
      revision: 1,
      steps: [
        { id: 's0', name: 'Warmup', phase: 'WARMUP', durationSeconds: 60, powerTarget: { basis: 'FTP_RATIO', shape: 'RAMP', start: 0.5, end: 0.7 }, cadenceTarget: null, controlModePreset: 'ERG', cues: [] },
        { id: 's1', name: 'Ramp Work', phase: 'WORK', durationSeconds: 60, powerTarget: { basis: 'FTP_RATIO', shape: 'RAMP', start: 0.85, end: 1.15 }, cadenceTarget: null, controlModePreset: 'ERG', cues: [] },
        { id: 's2', name: 'Free Spin', phase: 'FREE_RIDE', durationSeconds: 60, powerTarget: null, cadenceTarget: null, controlModePreset: 'FREE_RIDE', cues: [] }
      ]
    } as unknown as WorkoutDefinition

    const toRamp = resolveDesktopWorkoutGateStep(workout, 0, 60, 10, 100)
    expect(toRamp).toMatchObject({ nextKind: 'target', phase: 'work', targetRatio: 0.85, rampEndRatio: 1.15 })
    const rampVisual = resolveWorkoutGateVisual(toRamp!)
    expect(rampVisual).toMatchObject({ zoneId: 'Z3', isRamp: true, endColor: FOLDED_PEAK_ZONE_SPECS.Z5.color })

    const toFree = resolveDesktopWorkoutGateStep(workout, 1, 60, 10, 100)
    expect(toFree).toMatchObject({ nextKind: 'free', phase: 'free', targetRatio: null })

    const toEnd = resolveDesktopWorkoutGateStep(workout, 2, 60, 10, 100)
    expect(toEnd).toMatchObject({ nextKind: 'end', phase: 'complete', targetRatio: null })
  })

  it('eliminates high-frequency back-and-forth world routeS jitter under 1Hz quantized remainingMs and trainer speed ripple', () => {
    const solver = new WorkoutGateLockSolver()
    const dt = 1 / 60
    const totalFrames = 600 // 10.0s -> 0.0s at 60fps
    let rideM = 500
    let prevRouteS: number | null = null
    let prevSign = 0
    let reverseSignJitterCount = 0
    let maxFrameDeltaM = 0
    let finalDistanceM = 99

    for (let f = 0; f <= totalFrames; f++) {
      const t = f * dt
      const trueRemainingSec = Math.max(0, 10.0 - t)
      // Simulate worst-case 1Hz integer-quantized remainingMs with sampleAgeSec = 0
      const quantizedRemMs = Math.ceil(trueRemainingSec) * 1000
      // Simulate realistic smart-trainer power/speed ripple around 8.0 m/s
      const noisySpeedMps = 8.0 + 0.35 * Math.sin(t * 7.3) + 0.18 * Math.cos(t * 13.1)

      const out = solver.update({
        dt: f === 0 ? 0 : dt,
        nowSec: t,
        speedMps: noisySpeedMps,
        unwrappedRideM: rideM,
        riderS: rideM,
        routeLengthM: 5340,
        closedLoop: false,
        paused: false,
        step: makeStep({
          seq: f + 1,
          remainingMs: trueRemainingSec <= 1e-4 ? 0 : quantizedRemMs
        }),
        sampleAgeSec: 0,
        nearestSegmentGateDistM: 500,
        reducedMotionOrLow: false
      })

      expect(out.visible).toBe(true)
      if (prevRouteS !== null) {
        const deltaS = out.routeS - prevRouteS
        maxFrameDeltaM = Math.max(maxFrameDeltaM, Math.abs(deltaS))
        const sign = Math.abs(deltaS) > 0.002 ? Math.sign(deltaS) : 0
        if (sign !== 0 && prevSign !== 0 && sign !== prevSign) {
          reverseSignJitterCount++
        }
        if (sign !== 0) prevSign = sign
      }
      prevRouteS = out.routeS
      if (f === totalFrames) finalDistanceM = out.distanceM

      rideM += noisySpeedMps * dt
    }

    expect(reverseSignJitterCount).toBe(0)
    expect(maxFrameDeltaM).toBeLessThan(0.03)
    expect(finalDistanceM).toBeLessThanOrEqual(0.01)
  })

  it('tracks genuine sustained pace acceleration smoothly without oscillation and still crosses at 0.0s', () => {
    const solver = new WorkoutGateLockSolver()
    const dt = 1 / 60
    const totalFrames = 600 // 10s -> 0s
    let rideM = 400
    let prevRouteS: number | null = null
    let prevSign = 0
    let reverseSignCount = 0
    let finalDistanceM = 99

    for (let f = 0; f <= totalFrames; f++) {
      const t = f * dt
      const trueRem = Math.max(0, 10.0 - t)
      // Smoothly accelerate from 7.0 m/s to 10.5 m/s over the first 5 seconds
      const speedMps = t < 5 ? 7.0 + (3.5 * t) / 5.0 : 10.5
      const out = solver.update({
        dt: f === 0 ? 0 : dt,
        nowSec: t,
        speedMps,
        unwrappedRideM: rideM,
        riderS: rideM,
        routeLengthM: 5340,
        closedLoop: false,
        paused: false,
        step: makeStep({ seq: f + 1, remainingMs: Math.round(trueRem * 1000) }),
        sampleAgeSec: 0,
        nearestSegmentGateDistM: 500,
        reducedMotionOrLow: false
      })
      if (prevRouteS !== null && trueRem > 0.3) {
        const deltaS = out.routeS - prevRouteS
        const sign = Math.abs(deltaS) > 0.004 ? Math.sign(deltaS) : 0
        if (sign !== 0 && prevSign !== 0 && sign !== prevSign) {
          reverseSignCount++
        }
        if (sign !== 0) prevSign = sign
      }
      prevRouteS = out.routeS
      if (f === totalFrames) finalDistanceM = out.distanceM
      rideM += speedMps * dt
    }

    // At most 1 smooth direction transition (accelerating forward then gently settling into lock), never rapid oscillation
    expect(reverseSignCount).toBeLessThanOrEqual(1)
    expect(finalDistanceM).toBeLessThanOrEqual(0.01)
  })
})

describe('gatesV1 mobile protocol parser & validation', () => {
  it('parses valid gatePlan and gateStep messages and rejects invalid/malformed payloads', () => {
    const validPlan = parseInboundMessage({
      v: 1,
      type: 'gatePlan',
      sessionEpoch: 'sess-1',
      seq: 2,
      routeId: 'cn-hz-longjing2',
      routeRevision: '1',
      leg: 0,
      effort: 1,
      startM: 200,
      endM: 2785,
      sectorEndsM: [1100, 2050, 2785]
    })
    expect(validPlan).toMatchObject({ type: 'gatePlan', startM: 200, endM: 2785, sectorEndsM: [1100, 2050, 2785] })

    // Invalid: non-monotonic sectorEndsM
    expect(parseInboundMessage({
      v: 1, type: 'gatePlan', sessionEpoch: 's', seq: 1, routeId: 'r', routeRevision: '1',
      leg: 0, effort: 1, startM: 200, endM: 2785, sectorEndsM: [2050, 1100]
    })).toBeNull()

    // Valid gateStep
    const validStep = parseInboundMessage({
      v: 1,
      type: 'gateStep',
      sessionEpoch: 'sess-1',
      seq: 5,
      poseSeq: 120,
      ageMs: 25,
      workoutRevision: 'wk:3',
      stepOrdinal: 2,
      occurrence: 0,
      durationMs: 120_000,
      remainingMs: 9_500,
      running: true,
      nextKind: 'target',
      phase: 'work',
      targetRatio: 1.08,
      rampEndRatio: 1.22,
      transitionId: 'tr-1',
      transitionRideM: 1234,
      cause: 'advance'
    })
    expect(validStep).toMatchObject({ type: 'gateStep', nextKind: 'target', targetRatio: 1.08, rampEndRatio: 1.22 })

    // Invalid: wrong version / unknown phase
    expect(parseInboundMessage({ v: 2, type: 'gateStep', sessionEpoch: 's', seq: 1 })).toBeNull()
    expect(parseInboundMessage({
      v: 1, type: 'gateStep', sessionEpoch: 's', seq: 1, poseSeq: 1, ageMs: 0,
      workoutRevision: 'w', stepOrdinal: 0, occurrence: 0, durationMs: 60000, remainingMs: 5000,
      running: true, nextKind: 'target', phase: 'invalid_phase', targetRatio: 0.8
    })).toBeNull()
  })
})
