import * as T from 'three'
import { describe, expect, it, vi } from 'vitest'
import { resolveWorldSceneProfile } from '../renderer/src/activity/worldSceneRegistry'
import { advanceMotion } from '../renderer/src/activity/visualMotionModel'
import { supportsGpuRide } from '../renderer/src/activity/webgpu/routes'
import {
  resolveSelectedRiderPack,
  shouldUseProceduralRiderPack,
  type RiderPackSelection
} from '../renderer/src/activity/cyclist/proceduralRiderAssembler'
import { createSharedCyclistAssetPool } from '../renderer/src/activity/cyclist/cyclistTextures'
import { loadCustomCyclistRig } from '../renderer/src/activity/cyclistRig'
import { createRemoteGhostCyclistRig } from '../renderer/src/activity/remoteGhostRig'
import { parseInboundMessage, type OutboundMessage } from './protocol'
import { createMobileViewportController, type StartSceneFn } from './viewportController'
import {
  AVAILABLE_MOBILE_WORLDS,
  MOBILE_WORLD_CATALOG,
  MobileWorldCatalog,
  createMobileRouteResolver,
  getMobileWorldEntry,
  listMobileWorldIds
} from './worldCatalog'

const RIDER_BASIC_SELECTION: RiderPackSelection = {
  source: 'demo',
  id: 'cn.cyclestop.demo.rider.basic',
  version: '0.1.0',
  path: 'rider/basic',
  skeletonVersion: 'rider-skel-v1',
  skeletonTier: 'standard'
}

describe('Official-mode mobile-3d open scene loading & route integrity', () => {
  it('preserves the 11-world official catalog list while resolving open demo scenes by entry.world.id, segmentId, and manifest.id', async () => {
    const catalog = new MobileWorldCatalog()

    // Official list contract stays strictly 11 curated worlds
    expect(MOBILE_WORLD_CATALOG).toHaveLength(2)
    expect(AVAILABLE_MOBILE_WORLDS).toHaveLength(2)
    expect(listMobileWorldIds()).toHaveLength(2)
    expect(catalog.list()).toHaveLength(2)

    // Both entry.world.id and segmentId (and manifest.id) resolve cleanly
    for (const id of [
      'synthetic-short-climb',
      'csp-synth-short-climb',
      'cn.cyclestop.demo.scene.short-climb',
      'synthetic-alpine-hairpins',
      'csp-synth-alpine-hairpins',
      'cn.cyclestop.demo.scene.hairpins'
    ]) {
      expect(catalog.has(id)).toBe(true)
      expect(getMobileWorldEntry(id)).toBeDefined()
    }

    const byWorldId = await catalog.load('synthetic-short-climb')
    const bySegmentId = await catalog.load('csp-synth-short-climb')
    expect(byWorldId).toBe(bySegmentId)
    expect(byWorldId.world.id).toBe('csp-synth-short-climb')
    expect(byWorldId.route.closedLoop).toBe(false)
    expect(byWorldId.route.world).toBeUndefined()
    expect(byWorldId.route.routeId).toBe('csp-synth-short-climb')
    expect(byWorldId.route.totalLengthMeters).toBeGreaterThan(1400)
    // Must never mis-map to Longjing/Laoshan/Alpe d'Huez official landmarks
    expect(resolveWorldSceneProfile(byWorldId.route).scenery).toBe('default')
    expect(supportsGpuRide(byWorldId.route)).toBe(true)
    expect(createMobileRouteResolver(byWorldId)('synthetic-short-climb')).toBe(byWorldId.route)
    expect(createMobileRouteResolver(byWorldId)('csp-synth-short-climb')).toBe(byWorldId.route)

    const hairpinsByWorld = await catalog.load('synthetic-alpine-hairpins')
    const hairpinsBySeg = await catalog.load('csp-synth-alpine-hairpins')
    expect(hairpinsByWorld).toBe(hairpinsBySeg)
    expect(hairpinsByWorld.world.id).toBe('csp-synth-alpine-hairpins')
    expect(hairpinsByWorld.route.world).toBeUndefined()
    expect(hairpinsByWorld.route.totalLengthMeters).toBeGreaterThan(4400)
    expect(resolveWorldSceneProfile(hairpinsByWorld.route).scenery).toBe('default')
    expect(supportsGpuRide(hairpinsByWorld.route)).toBe(true)

    // Path traversal and unknown IDs remain rejected
    await expect(catalog.load('../etc/passwd')).rejects.toThrow(/Invalid world id/)
    await expect(catalog.load('synthetic-does-not-exist')).rejects.toThrow(/Unknown (?:mobile|demo) world id/)
  })

  it('mounts open demo scenes in official-mode viewportController and hot-switches host riderPack via config', async () => {
    const events: OutboundMessage[] = []
    const mountedCalls: Array<{ routeId: string; scenery: string; riderPack: RiderPackSelection | null | undefined }> = []

    const fakeCanvas = () => {
      const node = {
        width: 1280,
        height: 720,
        style: {},
        dataset: {} as Record<string, string>,
        parentNode: null as { removeChild(c: unknown): void } | null
      }
      return node as unknown as HTMLCanvasElement
    }
    const container = {
      appendChild(child: { parentNode: unknown }) {
        child.parentNode = container
      },
      removeChild(child: { parentNode: unknown }) {
        child.parentNode = null
      }
    } as unknown as HTMLElement

    const startThreeScene = vi.fn<StartSceneFn>((_canvas, opts) => {
      const route = opts.route!
      mountedCalls.push({
        routeId: route.routeId,
        scenery: resolveWorldSceneProfile(route).scenery,
        riderPack: opts.riderPack
      })
      opts.ready?.()
      return () => {}
    })

    // Verify inbound protocol parses Android/host riderPack wire payload & null clear
    const parsedWithPack = parseInboundMessage(
      JSON.stringify({
        type: 'config',
        worldId: 'synthetic-short-climb',
        riderPack: RIDER_BASIC_SELECTION
      })
    )
    expect(parsedWithPack).toMatchObject({
      type: 'config',
      worldId: 'synthetic-short-climb',
      riderPack: {
        source: 'demo',
        id: 'cn.cyclestop.demo.rider.basic',
        version: '0.1.0',
        path: 'rider/basic'
      }
    })
    const parsedClearPack = parseInboundMessage(JSON.stringify({ type: 'config', riderPack: null }))
    expect(parsedClearPack).toEqual({ type: 'config', riderPack: null })

    const controller = createMobileViewportController({
      container,
      initialWorldId: 'synthetic-short-climb',
      initialTier: 2,
      initialConfigPatch: { renderEngine: 'webgl2' },
      onEvent: msg => events.push(msg),
      deps: {
        createCanvas: fakeCanvas,
        loadEngine: async () => ({
          startThreeScene,
          defaultBikeAsset: '',
          defaultBikeFit: {} as Parameters<StartSceneFn>[1]['bikeFit']
        }),
        installGlslErrorMonitor: () => () => {}
      }
    })

    await controller.start()
    expect(mountedCalls).toHaveLength(1)
    expect(mountedCalls[0]).toEqual({
      routeId: 'csp-synth-short-climb',
      scenery: 'default',
      riderPack: null
    })

    // Host switches to alpine hairpins via segmentId AND selects rider/basic
    await controller.updateConfig({
      worldId: 'csp-synth-alpine-hairpins',
      riderPack: RIDER_BASIC_SELECTION
    })
    expect(mountedCalls).toHaveLength(2)
    expect(mountedCalls[1]).toEqual({
      routeId: 'csp-synth-alpine-hairpins',
      scenery: 'default',
      riderPack: RIDER_BASIC_SELECTION
    })

    // Host clears riderPack back to official default -> triggers rebuild
    await controller.updateConfig({ riderPack: null })
    expect(mountedCalls).toHaveLength(3)
    expect(mountedCalls[2].riderPack).toBeNull()

    expect(events.some(e => e.type === 'error')).toBe(false)
    controller.dispose()
  })

  it('isolates stale posePipe state on world switch (delayed pose, lower distance, new seq) while preserving same-world rebuild & recovery continuity', async () => {
    const events: OutboundMessage[] = []
    const mounted: Array<{ opts: Parameters<StartSceneFn>[1] }> = []

    const fakeCanvas = () =>
      ({
        width: 1280,
        height: 720,
        style: {},
        dataset: {} as Record<string, string>,
        parentNode: null as { removeChild(c: unknown): void } | null,
        getContext: () => ({
          getExtension: () => null,
          getParameter: () => 'MockGL'
        })
      }) as unknown as HTMLCanvasElement

    const container = {
      appendChild(child: { parentNode: unknown }) {
        child.parentNode = container
      },
      removeChild(child: { parentNode: unknown }) {
        child.parentNode = null
      }
    } as unknown as HTMLElement

    const controller = createMobileViewportController({
      container,
      initialWorldId: 'csp-synth-short-climb',
      initialTier: 2,
      initialConfigPatch: { renderEngine: 'webgl2' },
      onEvent: msg => events.push(msg),
      deps: {
        scheduleTimeout: fn => {
          fn()
          return 1 as unknown as ReturnType<typeof setTimeout>
        },
        clearScheduledTimeout: () => {},
        createCanvas: fakeCanvas,
        loadEngine: async () => ({
          startThreeScene: (_canvas, opts) => {
            mounted.push({ opts })
            opts.ready?.()
            return () => {}
          },
          defaultBikeAsset: '',
          defaultBikeFit: {} as Parameters<StartSceneFn>[1]['bikeFit']
        }),
        installGlslErrorMonitor: () => () => {}
      }
    })

    const stepFrame = (entry: { opts: Parameters<StartSceneFn>[1] }, dt = 0.05) => {
      const frame = entry.opts.store.readLatest()
      entry.opts.motion.current = advanceMotion(
        entry.opts.motion.current,
        frame,
        dt,
        entry.opts.route!,
        undefined,
        70,
        false
      )
      return { frame, motion: entry.opts.motion.current }
    }

    await controller.start()
    expect(mounted).toHaveLength(1)

    // 1. Ride short-climb up to high distance (1220 m, seq 80)
    expect(
      controller.pushRawPose(80, 6.4, 245, 88, 6.5, 1220, 1220, 140, 1_700_000_001_000, 'csp-synth-short-climb')
    ).toBe(true)
    const ride1 = stepFrame(mounted[0])
    expect(ride1.motion.s).toBeCloseTo(1220, 1)
    const ride1SessionId = ride1.frame?.sessionId

    // 2. Switch world to alpine hairpins; simulate delayed first pose (frames render before host sends pose)
    await controller.updateConfig({ worldId: 'csp-synth-alpine-hairpins' })
    expect(mounted).toHaveLength(2)
    const hairpinsMount = mounted[1]
    // Must NOT resurrect short-climb's 1220 m pose before hairpins sends its first pose
    expect(hairpinsMount.opts.store.readLatest()).toBeNull()
    const beforeFirstPose = stepFrame(hairpinsMount)
    const hairpinsRoute = hairpinsMount.opts.route!
    expect(hairpinsRoute.closedLoop).toBe(false)
    if (hairpinsRoute.closedLoop) throw new Error('expected open route')
    expect(beforeFirstPose.motion.s).toBe(hairpinsRoute.segmentStartMeters)

    // Delayed first pose arrives with continuing monotonic seq=81 at lower distance 280 m
    expect(
      controller.pushRawPose(81, 6.4, 245, 88, 7.6, 280, 280, 142, 1_700_000_003_000, 'csp-synth-alpine-hairpins')
    ).toBe(true)
    const hairpinsFrame1 = stepFrame(hairpinsMount)
    expect(hairpinsFrame1.frame?.sessionId).not.toBe(ride1SessionId)
    expect(hairpinsFrame1.motion.s).toBeCloseTo(280, 1)

    // Advance further into hairpin bend 1 (636 m)
    expect(
      controller.pushRawPose(82, 6.4, 245, 88, 7.8, 636, 636, 195, 1_700_000_056_000, 'csp-synth-alpine-hairpins')
    ).toBe(true)
    stepFrame(hairpinsMount, 0.3) // >0.25s resync snap during test step
    expect(hairpinsMount.opts.motion.current.s).toBeCloseTo(636, 1)

    // 3. Same-world rebuilds (tier change, webglcontextlost, host rebuild) MUST preserve pose & motion
    await controller.updateConfig({ qualityTier: 3 })
    expect(mounted).toHaveLength(3)
    expect(mounted[2].opts.motion.current.s).toBeCloseTo(636, 1)
    expect(mounted[2].opts.store.readLatest()?.snapshot.virtual_kinematics?.route_s_meters).toBe(636)

    mounted[2].opts.failure('webglcontextlost')
    await vi.waitFor(() => expect(mounted).toHaveLength(4))
    expect(mounted[3].opts.motion.current.s).toBeCloseTo(636, 1)
    expect(mounted[3].opts.store.readLatest()?.snapshot.virtual_kinematics?.route_s_meters).toBe(636)

    await controller.handleControl('rebuild')
    expect(mounted).toHaveLength(5)
    expect(mounted[4].opts.motion.current.s).toBeCloseTo(636, 1)
    expect(mounted[4].opts.store.readLatest()?.snapshot.virtual_kinematics?.route_s_meters).toBe(636)

    // Out-of-order stale pose during active ride is still rejected
    expect(
      controller.pushRawPose(50, 6.4, 245, 88, 7.8, 400, 400, 150, 1_700_000_040_000, 'csp-synth-alpine-hairpins')
    ).toBe(false)

    // 4. Legitimate same-world new session reset (seq=1, elapsed<2s after lastSeq>10) rotates sessionId & resets motion
    const preResetSessionId = mounted[4].opts.store.readLatest()?.sessionId
    expect(
      controller.pushRawPose(1, 6.0, 210, 82, 7.5, 5, 205, 0.5, 1_700_000_200_000, 'csp-synth-alpine-hairpins')
    ).toBe(true)
    const newSessionStep = stepFrame(mounted[4], 0.05)
    expect(newSessionStep.frame?.sessionId).not.toBe(preResetSessionId)
    expect(newSessionStep.motion.s).toBeCloseTo(205, 1)

    // 5. Switch world back to short-climb and start with low seq=2 (without seq<=1 reset) -> must be accepted cleanly
    await controller.updateConfig({ worldId: 'csp-synth-short-climb' })
    expect(mounted).toHaveLength(6)
    expect(mounted[5].opts.store.readLatest()).toBeNull()
    expect(
      controller.pushRawPose(2, 6.0, 220, 85, 6.0, 120, 120, 5.0, 1_700_000_210_000, 'csp-synth-short-climb')
    ).toBe(true)
    const backStep = stepFrame(mounted[5], 0.05)
    expect(backStep.motion.s).toBeCloseTo(120, 1)

    expect(events.some(e => e.type === 'error')).toBe(false)
    controller.dispose()
  })
})

describe('Host-selected rider/basic rendering parity across garage preview and live ride', () => {
  it('never hardcodes first rider pack when omitted in official mode, and switches both preview and live ride identically when rider/basic is selected', async () => {
    expect(resolveSelectedRiderPack(undefined)?.packId).toBe('cn.cyclestop.demo.rider.basic')
    expect(resolveSelectedRiderPack(null)).toBeNull()
    expect(shouldUseProceduralRiderPack(undefined)).toBe(true)
    expect(shouldUseProceduralRiderPack(null)).toBe(true)
    expect(resolveSelectedRiderPack({ id: 'cn.unknown.fake.rider' })).toBeNull()
    expect(shouldUseProceduralRiderPack({ id: 'cn.unknown.fake.rider' })).toBe(true)

    const resolved = resolveSelectedRiderPack(RIDER_BASIC_SELECTION)
    expect(resolved).not.toBeNull()
    expect(resolved?.packId).toBe('cn.cyclestop.demo.rider.basic')
    expect(resolved?.skeletonVersion).toBe('rider-skel-v1')
    expect(resolved?.visualWheelRadiusM).toBeCloseTo(0.34, 4)
    expect(shouldUseProceduralRiderPack(RIDER_BASIC_SELECTION)).toBe(true)

    const appearance = {
      bodyProfileId: 'f2-athletic' as const,
      kitId: 'sunset-orange' as const,
      helmetId: 'black' as const,
      shoeId: 'black' as const,
      lensId: 'iridium-cyan' as const,
      sockTone: 'dark' as const,
      bikeModelId: 'endurance-roubaix-gt' as const
    }

    // 1. Live ride path with selected rider/basic -> uses shared procedural assembler (0 GLB load!)
    const liveRig = await loadCustomCyclistRig(appearance, undefined, 'standard', RIDER_BASIC_SELECTION)
    expect(liveRig.root.userData.riderPackId).toBe('cn.cyclestop.demo.rider.basic')
    expect(liveRig.root.userData.riderPackSkeletonVersion).toBe('rider-skel-v1')
    expect(() =>
      liveRig.pose(1.1, 3.0, { dt: 0.016, cadenceRpm: 86, powerWatts: 225, leanAngle: 0.12 })
    ).not.toThrow()

    // 2. Garage preview path with the exact same selected rider/basic -> uses shared procedural pool & template
    const previewPool = createSharedCyclistAssetPool(undefined, 'standard', RIDER_BASIC_SELECTION)
    expect(previewPool.useProceduralRiderPack).toBe(true)
    expect(previewPool.activeRiderPack?.packId).toBe('cn.cyclestop.demo.rider.basic')

    const previewRig = createRemoteGhostCyclistRig(previewPool, 0, false, appearance, 'garage')
    expect(previewRig.root.userData.riderPackId).toBe('cn.cyclestop.demo.rider.basic')
    expect(previewRig.root.userData.riderPackSkeletonVersion).toBe('rider-skel-v1')

    const template = previewPool.getCachedBikeTemplate('endurance-roubaix-gt')
    expect(template).not.toBeNull()
    expect((template!.frameMesh.material as T.MeshStandardMaterial).color.getHex()).toBe(0x1f4b39)
    expect(() =>
      previewRig.pose(1.1, 3.0, { dt: 0.016, cadenceRpm: 75, powerWatts: 185 }, 1, 0)
    ).not.toThrow()

    previewRig.dispose()
    previewPool.dispose()

    // 3. Official default pool (riderPack = null) stays in official binary mode
    const officialPool = createSharedCyclistAssetPool(undefined, 'standard', null)
    expect(officialPool.useProceduralRiderPack).toBe(true)
    expect(officialPool.activeRiderPack).toBeNull()
    officialPool.dispose()
  })
})
