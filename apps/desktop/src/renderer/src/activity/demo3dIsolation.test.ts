import * as T from 'three'
import { describe, expect, test } from 'vitest'
import { resolve } from 'node:path'
import { loadOpenPacksIndex } from '../../../../openPacksPlugin'

const REPO_ROOT = resolve(import.meta.dirname, '../../../../../..')

import { loadNaturePropAssets } from './sceneNaturePropAssets'
import { createProceduralSurfaceMaps } from './sceneSurfaceTextures'
import { createOpenClimbTerrainModel, demoClimbPropCandidates, landscape, pos, scatterProps } from './sceneLandscape'
import { fromCanonicalSegment, cyclekitRoute } from './routeModel'
import { resolveWorldSceneProfile, hasOutdoorIntroProfile, resolveRoutePortalLoop } from './worldSceneRegistry'
import { supportsGpuRide } from './webgpu/routes'
import { introAssets, predecodeIntroPosters } from './introAssets'
import { BRAND_ASSETS, getSceneArt, getSceneBadge } from '../assets/design-v2/sceneVisualRegistry'
import {
  CYCLIST_BINARY_ASSETS_ENABLED,
  CYCLIST_BIKE_GLB_URLS,
  CYCLIST_KIT_URLS
} from './cyclist/cyclistBinaryAssets'
import { loadBlenderCyclistAssets, getLoadedBlenderCyclistAssets } from './cyclist/blenderCyclistAssets'
import {
  applyProceduralBikeColorway,
  assembleProceduralRoadBike,
  buildProceduralBikeTemplate,
  resolveSelectedRiderPack
} from './cyclist/proceduralRiderAssembler'
import { createCyclistMaterials, createSharedCyclistAssetPool } from './cyclist/cyclistTextures'
import { createRemoteGhostCyclistRig } from './remoteGhostRig'
import { proceduralCyclist } from './cyclistRig'
import { AVAILABLE_MOBILE_WORLDS, MobileWorldCatalog } from '../../../mobile-3d/worldCatalog'

describe('M1-B demo 3D procedural isolation', () => {
  test('nature props and surface maps generate pure procedural geometry and textures with zero binary loads', async () => {
    const props = await loadNaturePropAssets()
    expect(props.length).toBeGreaterThanOrEqual(2)
    for (const p of props) {
      expect(p.geometry.getAttribute('position').count).toBeGreaterThan(12)
      expect(p.geometry.getAttribute('normal')).toBeTruthy()
      p.geometry.dispose()
    }

    let errors = 0
    const maps = createProceduralSurfaceMaps(4, () => {
      errors += 1
    })
    await maps.ready
    expect(errors).toBe(0)
    expect(maps.loadedTextureCount).toBeGreaterThan(10)
    expect(maps.road.map).toBeInstanceOf(T.DataTexture)
    expect(maps.foliage.conifer).toBeInstanceOf(T.DataTexture)
    maps.dispose()
  })

  test('demo scene registry, webgpu routes, and mobile-3d world catalog expose only open demo packs', async () => {
    const catalog = new MobileWorldCatalog()
    const worlds = catalog.list()
    expect(worlds.length).toBeGreaterThanOrEqual(1)
    expect(worlds.map(w => w.worldId)).toContain('csp-synth-short-climb')
    expect(worlds.map(w => w.worldId)).toContain('csp-synth-alpine-hairpins')
    expect(AVAILABLE_MOBILE_WORLDS.some(w => w.worldId.startsWith('cn-'))).toBe(false)
    expect(catalog.has('cn-unknown-scene-a')).toBe(false)
    expect(catalog.has('cn-unknown-scene-b')).toBe(false)

    const shortClimb = await catalog.load('csp-synth-short-climb')
    expect(shortClimb.route.closedLoop).toBe(false)
    expect(shortClimb.route.totalLengthMeters).toBeGreaterThan(1000)
    expect(supportsGpuRide(shortClimb.route)).toBe(true)
    expect(resolveWorldSceneProfile(shortClimb.route).scenery).toBe('default')
    expect(hasOutdoorIntroProfile('cn-unknown-scene-a')).toBe(false)
    expect(resolveRoutePortalLoop(shortClimb.route)).toBeNull()

    const hairpins = await catalog.load('csp-synth-alpine-hairpins')
    expect(hairpins.route.totalLengthMeters).toBeGreaterThan(4000)
    expect(supportsGpuRide(hairpins.route)).toBe(true)
  })

  test('procedural demo landscape builds road, terrain, hairpins guardrails, trees, rocks, and sky', async () => {
    const catalog = new MobileWorldCatalog()
    const hairpins = await catalog.load('csp-synth-alpine-hairpins')
    const terrain = createOpenClimbTerrainModel(hairpins.route)
    expect(terrain.isAlpine).toBe(true)
    expect(terrain.stations.length).toBeGreaterThan(500)

    const scene = new T.Scene()
    const props = await loadNaturePropAssets()
    const built = landscape(scene, null, () => {}, hairpins.route, null, 'low')
    await built.environmentReady
    scatterProps(scene, 'low', props, built.maps, hairpins.route, built.terrain, built.roadShoulders)

    const names: string[] = []
    scene.traverse(obj => {
      if (obj.name) names.push(obj.name)
    })
    expect(names).toContain('Demo open climb heightfield')
    expect(names).toContain('Demo hairpin guardrail posts')
    expect(names).toContain('Demo procedural mountain ridges')
    expect(scene.children.length).toBeGreaterThan(5)

    built.dispose()
    props.forEach(p => p.geometry.dispose())

    // Also verify closed-loop fallback works procedurally
    const loopScene = new T.Scene()
    const loopBuilt = landscape(loopScene, null, () => {}, cyclekitRoute, null, 'low')
    expect(loopScene.children.length).toBeGreaterThan(3)
    loopBuilt.dispose()
  })

  test('shared procedural rider & bike assembler works for live activity, pacer, and garage preview with zero GLB', async () => {
    expect(CYCLIST_BINARY_ASSETS_ENABLED).toBe(false)
    expect(Object.values(CYCLIST_BIKE_GLB_URLS).every(v => v === '')).toBe(true)
    expect(Object.values(CYCLIST_KIT_URLS).every(v => v === '')).toBe(true)
    expect(await loadBlenderCyclistAssets('m2-standard')).toBeNull()
    expect(getLoadedBlenderCyclistAssets()).toBeNull()

    const packSummary = resolveSelectedRiderPack({ id: 'cn.cyclestop.demo.rider.basic' })
    expect(packSummary).not.toBeNull()
    expect(packSummary?.packId).toBe('cn.cyclestop.demo.rider.basic')
    expect(packSummary?.skeletonVersion).toBe('rider-skel-v1')
    expect(packSummary?.visualWheelRadiusM).toBeCloseTo(0.34, 4)

    // Omitting selection in official test mode must NOT hardcode picking the first rider pack
    expect(resolveSelectedRiderPack(undefined)?.packId).toBe('cn.cyclestop.demo.rider.basic')
    expect(resolveSelectedRiderPack(null)).toBeNull()
    expect(resolveSelectedRiderPack({ id: 'cn.unknown.rider.pack' })).toBeNull()

    const mats = createCyclistMaterials(undefined, { kitId: 'sunset-orange', helmetId: 'black' }, 'standard')
    applyProceduralBikeColorway(mats, 'climbing-feather-sl')
    expect(mats.carbonFrame.color.getHex()).toBe(0xeceff2)
    applyProceduralBikeColorway(mats, 'endurance-roubaix-gt')
    expect(mats.carbonFrame.color.getHex()).toBe(0x1f4b39)

    const bikeParts = assembleProceduralRoadBike(mats, 'pacer-cyan-aero')
    expect(bikeParts.frontWheel).toBeTruthy()
    expect(bikeParts.rearWheel).toBeTruthy()
    expect(bikeParts.crank).toBeTruthy()

    const hostRig = proceduralCyclist(undefined, undefined, {
      kitId: 'team-navy',
      bikeModelId: 'climbing-feather-sl'
    })
    expect(() => hostRig.pose(1.2, 3.4, { dt: 0.016, cadenceRpm: 88, powerWatts: 240, leanAngle: 0.14 })).not.toThrow()

    const pool = createSharedCyclistAssetPool()
    const geos: T.BufferGeometry[] = []
    const matList: T.Material[] = []
    const template = buildProceduralBikeTemplate(
      'endurance-roubaix-gt',
      pool.materials,
      g => geos.push(g),
      m => matList.push(m)
    )
    expect(template.frameMesh.geometry.getAttribute('position').count).toBeGreaterThan(50)
    expect(template.frontWheelMesh.geometry.getAttribute('position').count).toBeGreaterThan(50)
    expect(template.rearWheelMesh.geometry.getAttribute('position').count).toBeGreaterThan(50)
    expect(template.pedalLMesh).toBeTruthy()
    expect(template.pedalRMesh).toBeTruthy()

    const garageRig = createRemoteGhostCyclistRig(pool, 0, false, { kitId: 'pine-green', bikeModelId: 'endurance-roubaix-gt' }, 'garage')
    garageRig.pose(0.8, 2.2, { dt: 0.016, cadenceRpm: 75, powerWatts: 185 }, 1, 0)
    garageRig.setAppearancePreset({
      bodyProfileId: 'f2-athletic',
      kitId: 'terracotta-red',
      helmetId: 'black',
      shoeId: 'black',
      lensId: 'amber-gold',
      sockTone: 'dark',
      bikeModelId: 'climbing-feather-sl'
    })
    expect(garageRig.getAppearancePreset().kitId).toBe('terracotta-red')

    garageRig.dispose()
    geos.forEach(g => g.dispose())
    matList.forEach(m => m.dispose())
    pool.dispose()
  })

  test('demo intro assets and scene visual registry emit zero curated image/video URLs', async () => {
    expect(introAssets.indoor.frames).toEqual([])
    expect(introAssets.indoor.videoUrl).toBeNull()
    expect(introAssets.outdoor.frames).toEqual([])
    expect(introAssets.outdoor.videoUrl).toBeNull()
    await expect(predecodeIntroPosters()).resolves.toBeUndefined()

    expect(BRAND_ASSETS.markA1.startsWith('data:image/svg+xml')).toBe(true)
    expect(getSceneArt('csp-synth-short-climb').startsWith('data:image/svg+xml')).toBe(true)
    expect(getSceneArt('csp-synth-alpine-hairpins').startsWith('data:image/svg+xml')).toBe(true)
    const badge = getSceneBadge('csp-synth-short-climb')
    expect(badge.cardPng.startsWith('data:image/svg+xml')).toBe(true)
    expect(badge.slug).not.toMatch(/longjing|alpe|laoshan/)
  })

  test('fromCanonicalSegment converts demo short-climb pack cleanly', async () => {
    const index = loadOpenPacksIndex({ packMode: 'demo', repoRoot: REPO_ROOT })
    const shortPack = index.packs.find(p => p.path === 'scene/short-climb')
    expect(shortPack?.segment).toBeTruthy()
    const route = fromCanonicalSegment(shortPack!.segment!)
    expect(route.routeId).toBe('csp-synth-short-climb')
    const startSample = route.sample(0)
    const midSample = route.sample(route.totalLengthMeters * 0.5)
    expect(midSample.position[1]).toBeGreaterThan(startSample.position[1])
  })

  test.each(['csp-synth-short-climb', 'csp-synth-alpine-hairpins'] as const)(
    'demo route %s keeps full road width above terrain, open non-canyon sides, and clear prop corridor',
    async worldId => {
      const catalog = new MobileWorldCatalog()
      const loaded = await catalog.load(worldId)
      const terrain = createOpenClimbTerrainModel(loaded.route)

      // 1. Vertex budget & per-axis resolution
      expect(terrain.vertexCount).toBeLessThanOrEqual(32_400)
      if (worldId === 'csp-synth-short-climb') {
        expect(terrain.dz).toBeLessThanOrEqual(8)
      }

      // 2. Exhaustive four-corner cell cap across all consecutive road chords
      const stride = terrain.nx + 1
      let minCellCornerClearance = Infinity
      for (let i = 1; i < terrain.stations.length; i += 1) {
        const a = terrain.stations[i - 1].sample
        const b = terrain.stations[i].sample
        const corners = [pos(a, -3.5, 0), pos(a, 3.5, 0), pos(b, -3.5, 0), pos(b, 3.5, 0)]
        const xs = corners.map(p => p[0])
        const zs = corners.map(p => p[2])
        const i0 = Math.max(0, Math.floor((Math.min(...xs) - terrain.minX) / terrain.dx))
        const i1 = Math.min(terrain.nx - 1, Math.floor((Math.max(...xs) - terrain.minX) / terrain.dx))
        const j0 = Math.max(0, Math.floor((Math.min(...zs) - terrain.minZ) / terrain.dz))
        const j1 = Math.min(terrain.nz - 1, Math.floor((Math.max(...zs) - terrain.minZ) / terrain.dz))
        const lowY = Math.min(a.position[1], b.position[1])
        for (let j = j0; j <= j1; j += 1) {
          for (let k = i0; k <= i1; k += 1) {
            const idx = j * stride + k
            const topCorner = Math.max(
              terrain.heights[idx],
              terrain.heights[idx + 1],
              terrain.heights[idx + stride],
              terrain.heights[idx + stride + 1]
            )
            minCellCornerClearance = Math.min(minCellCornerClearance, lowY - topCorner)
          }
        }
      }
      expect(minCellCornerClearance).toBeGreaterThanOrEqual(0.25)

      // 3. Exhaustive full-width road deck & lane clearance (both edges, rider lane +1.7m, center)
      let minDeckClearance = Infinity
      const laterals = [-3.5, -3.26, -1.7, 0, 1.7, 3.26, 3.5]
      for (let s = 0; s <= loaded.route.totalLengthMeters; s += 5) {
        const sample = terrain.route.sample(s)
        for (const lat of laterals) {
          const [x, y, z] = pos(sample, lat, 0)
          const groundY = terrain.triangleHeightAt(x, z)
          expect(groundY).toBeDefined()
          minDeckClearance = Math.min(minDeckClearance, y - (groundY ?? y))
        }
      }
      expect(minDeckClearance).toBeGreaterThanOrEqual(0.25)

      // 4. Open, non-canyon roadside relief: never high steep walls on BOTH sides simultaneously
      let maxMinSideRise = -Infinity
      let maxEitherSideRise = -Infinity
      const sampleEnd = Math.min(loaded.route.totalLengthMeters - 100, 1800)
      for (let s = 150; s <= sampleEnd; s += 50) {
        const sample = terrain.route.sample(s)
        const [lx, , lz] = pos(sample, -18, 0)
        const [rx, , rz] = pos(sample, 18, 0)
        // Skip hairpin switchback overlap where another road segment runs within 12 m
        if (terrain.minRoadDistance(lx, lz) < 12 || terrain.minRoadDistance(rx, rz) < 12) continue
        const hLeft = terrain.triangleHeightAt(lx, lz)
        const hRight = terrain.triangleHeightAt(rx, rz)
        if (hLeft === undefined || hRight === undefined) continue
        const riseL = hLeft - sample.position[1]
        const riseR = hRight - sample.position[1]
        maxMinSideRise = Math.max(maxMinSideRise, Math.min(riseL, riseR))
        maxEitherSideRise = Math.max(maxEitherSideRise, Math.max(riseL, riseR))
      }
      expect(maxMinSideRise).toBeLessThanOrEqual(1.2)
      expect(maxEitherSideRise).toBeLessThanOrEqual(10.0)

      // 4b. On alpine hairpins, far-field outer flanks and valley floor must NOT shoot up into a 64m bowl wall
      if (worldId === 'csp-synth-alpine-hairpins') {
        const leg1 = terrain.route.sample(320)
        const [vx, , vz] = pos(leg1, -70, 0)
        const valleyY = terrain.triangleHeightAt(vx, vz)
        expect(valleyY).toBeDefined()
        expect(valleyY!).toBeLessThanOrEqual(leg1.position[1] + 2)

        const bend1 = terrain.route.sample(636)
        const outerFlankY = terrain.triangleHeightAt(bend1.position[0] + 65, bend1.position[2])
        expect(outerFlankY).toBeDefined()
        expect(outerFlankY!).toBeLessThanOrEqual(bend1.position[1] + 2)

        // West flank past bend 2 must not extrude a vertical fin above leg 2
        const bend2 = terrain.route.sample(1075)
        const westFlankY = terrain.triangleHeightAt(bend2.position[0] - 80, bend2.position[2])
        expect(westFlankY).toBeDefined()
        expect(westFlankY!).toBeLessThanOrEqual(bend2.position[1] + 2)
      }

      // 5. Trees, rocks, scrub, and stone cuts must stay strictly outside road & canopy clearance
      // and never sit on sheer vertical cliff faces.
      const props = demoClimbPropCandidates(terrain, 'high')
      expect(props.trees.length).toBeGreaterThan(80)
      expect(props.boulders.length).toBeGreaterThan(15)
      const slopeAt = (x: number, z: number, y0: number) => {
        const probe = 0.8
        const hx1 = terrain.triangleHeightAt(x + probe, z) ?? y0
        const hx0 = terrain.triangleHeightAt(x - probe, z) ?? y0
        const hz1 = terrain.triangleHeightAt(x, z + probe) ?? y0
        const hz0 = terrain.triangleHeightAt(x, z - probe) ?? y0
        return Math.hypot(hx1 - hx0, hz1 - hz0) / (2 * probe)
      }
      for (const tree of props.trees) {
        expect(terrain.minRoadDistance(tree.x, tree.z)).toBeGreaterThan(3.5 + 2.0 + tree.width * 0.5)
        const groundY = terrain.triangleHeightAt(tree.x, tree.z)
        expect(groundY).toBeDefined()
        expect(tree.y).toBeLessThan(groundY!)
        expect(slopeAt(tree.x, tree.z, groundY!)).toBeLessThanOrEqual(0.65)
      }
      for (const item of props.scrub) {
        expect(terrain.minRoadDistance(item.x, item.z)).toBeGreaterThan(4.8 + 0.75 + item.width * 0.8)
        const groundY = terrain.triangleHeightAt(item.x, item.z)
        expect(groundY).toBeDefined()
        expect(item.y).toBeLessThan(groundY!)
        expect(slopeAt(item.x, item.z, groundY!)).toBeLessThanOrEqual(0.75)
      }
      for (const item of [...props.boulders, ...props.cuts]) {
        expect(terrain.minRoadDistance(item.x, item.z)).toBeGreaterThan(4.8 + 0.75 + item.width * 0.8)
        const groundY = terrain.triangleHeightAt(item.x, item.z)
        expect(groundY).toBeDefined()
        expect(item.y).toBeLessThan(groundY!)
        expect(slopeAt(item.x, item.z, groundY!)).toBeLessThanOrEqual(1.0)
      }
    }
  )
})
