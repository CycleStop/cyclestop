import * as T from 'three'
import { Sky } from 'three/addons/objects/Sky.js'
import type { Prop } from './sceneAssets'
import { vegetation } from './sceneVegetation'
import {
  asphaltMaterial,
  distantMassifMaterial,
  noise,
  random as rand,
  smooth,
  terrainMaterial,
  texturedRock,
  waterSurface,
  weatheredPaint,
  type SurfaceMaps
} from './sceneSurfaces'
import { createProceduralSurfaceMaps } from './sceneSurfaceTextures'
import { cyclekitRoute as route, sceneryRoute, type RouteSample, type SceneRoute } from './routeModel'

const count = Math.ceil(route.totalLengthMeters / 4)
const samples = Array.from({ length: count + 1 }, (_, i) => route.sample((i * route.totalLengthMeters) / count))

export const pos = (p: RouteSample, lateral: number, height: number) => {
  const [x, y, z] = p.position
  const [tx, , tz] = p.tangent
  const l = Math.hypot(tx, tz) || 1
  return [x - (tz / l) * lateral, y + height, z + (tx / l) * lateral] as const
}

function ground(p: RouteSample, lateral: number, i: number) {
  const edge = p.widthMeters / 2
  if (lateral < -edge) {
    const t = Math.min(1, (-lateral - edge) / 40)
    const roll = (noise(i * 0.036, t * 4.7) - 0.35) * 5.4 + (noise(i * 0.12, t * 9) - 0.45) * 2.1
    return -(p.position[1] + 6) * t + Math.sin(t * Math.PI) * roll
  }
  const t = Math.max(0, lateral - edge)
  const ridge = Math.exp(-Math.pow((t - 49) / 30, 2)) * (14 + noise(i * 0.038, 0.1) * 77)
  const outcrop = ridge * smooth(3, 23, t) * (noise(i * 0.016, 7.2) * 0.62 + 0.44)
  const strata = (noise(i * 0.11, t * 0.09) - 0.46) * 7 + (noise(i * 0.29, t * 0.18) - 0.5) * 2.1
  const biome = p.biome === 'alpine' ? 1.38 : p.biome === 'shore' ? 1 : 0.83
  return (t * 0.1 + outcrop + strata * smooth(1, 13, t)) * biome
}

const terrainOffsets = (w: number) => [
  -93, -52, -39, -30, -22, -15, -10, -7, -w - 0.8, -w, w, w + 0.8,
  5.8, 7.5, 9.4, 12, 16, 21, 27, 35, 47, 65, 86, 122, 175, 260, 400, 520
]

function placementHeight(sample: RouteSample, lateral: number, i: number) {
  const offsets = terrainOffsets(sample.widthMeters / 2)
  const j = offsets.findIndex(x => x >= lateral)
  if (j <= 0) return ground(sample, lateral, i)
  const a = offsets[j - 1]
  const b = offsets[j]
  return T.MathUtils.lerp(ground(sample, a, i), ground(sample, b, i), (lateral - a) / (b - a)) - 0.08
}

function geometry(positions: number[], indices: number[], across?: number[], uv?: number[]) {
  const g = new T.BufferGeometry().setAttribute('position', new T.Float32BufferAttribute(positions, 3))
  g.setIndex(indices)
  g.computeVertexNormals()
  if (across) g.setAttribute('across', new T.Float32BufferAttribute(across, 1))
  if (uv) g.setAttribute('uv', new T.Float32BufferAttribute(uv, 2))
  return g
}

function ribbon(scene: T.Scene, roadside: boolean, maps: SurfaceMaps, quality: QualityPreset = maps.quality ?? 'standard') {
  const p: number[] = []
  const ix: number[] = []
  const a: number[] = []
  const uv: number[] = []
  samples.forEach((s, i) => {
    const w = s.widthMeters / 2
    const offsets = roadside ? terrainOffsets(w) : [-w, -w + 0.18, -1.7, 0, 1.7, w - 0.18, w]
    offsets.forEach((o, j) => {
      p.push(...pos(s, o, roadside ? ground(s, o, i) - 0.08 : 0))
      a.push(roadside ? Math.max(0, Math.abs(o) - w) : o)
      uv.push(o * 0.54, ((i * route.totalLengthMeters) / count) * 0.54)
      if (i && j) {
        const n = p.length / 3 - 1
        const k = offsets.length
        ix.push(n - k - 1, n - k, n, n - k - 1, n, n - 1)
      }
    })
  })
  const mat = roadside
    ? terrainMaterial(maps, false, false, false, false, undefined, false, false, false, false, false, false, quality)
    : asphaltMaterial(maps.road)
  const mesh = new T.Mesh(geometry(p, ix, a, uv), mat)
  mesh.receiveShadow = true
  scene.add(mesh)
  return mesh
}

function markings(scene: T.Scene) {
  const p: number[] = []
  const ix: number[] = []
  for (let i = 0; i < count; i += 1) {
    const a = samples[i]
    const b = samples[i + 1]
    for (const side of [-1, 0, 1]) {
      if (!side && i % 3 !== 0) continue
      const oa = side * (a.widthMeters / 2 - 0.24)
      const ob = side * (b.widthMeters / 2 - 0.24)
      const n = p.length / 3
      p.push(
        ...pos(a, oa - 0.067, 0.013),
        ...pos(a, oa + 0.067, 0.013),
        ...pos(b, ob + 0.067, 0.013),
        ...pos(b, ob - 0.067, 0.013)
      )
      ix.push(n, n + 1, n + 2, n, n + 2, n + 3)
    }
  }
  const mesh = new T.Mesh(geometry(p, ix), weatheredPaint())
  mesh.receiveShadow = true
  scene.add(mesh)
}

export const qualityPresets = {
  high: { dpr: 2, shadows: 2048, pines: 1120, scrub: 2100, rocks: 380 },
  standard: { dpr: 1.5, shadows: 2048, pines: 780, scrub: 1450, rocks: 260 },
  low: { dpr: 0.8, shadows: 1024, pines: 420, scrub: 720, rocks: 140 }
} as const
export type QualityPreset = keyof typeof qualityPresets

function terrainAnchor(i: number, offset: number, radius: number, maxGrade: number, sink: number) {
  const sample = samples[i]
  const center = pos(sample, offset, placementHeight(sample, offset, i))
  let crossGrade = 0
  let alongGrade = 0
  for (const side of [-1, 1]) {
    const cross = offset + side * radius
    crossGrade = Math.max(crossGrade, Math.abs(sample.position[1] + placementHeight(sample, cross, i) - center[1]) / radius)
    const j = (i + side + count) % count
    const adjacent = samples[j]
    const point = pos(adjacent, offset, placementHeight(adjacent, offset, j))
    const run = Math.hypot(point[0] - center[0], point[2] - center[2]) || 1
    alongGrade = Math.max(alongGrade, Math.abs(point[1] - center[1]) / run)
  }
  const grade = Math.hypot(crossGrade, alongGrade)
  if (grade > maxGrade || grade * radius > sink) return null
  return { x: center[0], y: center[1] - sink, z: center[2] }
}

const OPEN_START = -400
const ROAD_HALF_WIDTH = 3.5
const SHOULDER_HALF_WIDTH = 4.8
const HASH_SIZE = 20
const COOLDOWN_SCENERY = 900
const staticEnd = (active: SceneRoute) => active.totalLengthMeters + COOLDOWN_SCENERY

type Station = { s: number; sample: RouteSample }

function openStations(active: SceneRoute): Station[] {
  const at = (s: number): Station => ({ s, sample: active.sample(s) })
  const stations: Station[] = []
  const end = staticEnd(active)
  for (let s = OPEN_START; s < end; s += 5) {
    for (let i = 0; i < 3 && s + (i * 5) / 3 < end; i += 1) {
      stations.push(at(s + (i * 5) / 3))
    }
  }
  stations.push(at(end))
  return stations
}

type RoadChord = { a: readonly number[]; dx: number; dy: number; dz: number; run2: number }

function roadIndex(points: readonly (readonly number[])[]) {
  const buckets = new Map<string, RoadChord[]>()
  const chords: RoadChord[] = []
  const cell = (n: number) => Math.floor(n / HASH_SIZE)
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1]
    const b = points[i]
    const dx = b[0] - a[0]
    const dz = b[2] - a[2]
    const chord = { a, dx, dy: b[1] - a[1], dz, run2: dx * dx + dz * dz }
    chords.push(chord)
    for (let j = cell(Math.min(a[2], b[2])); j <= cell(Math.max(a[2], b[2])); j += 1) {
      for (let k = cell(Math.min(a[0], b[0])); k <= cell(Math.max(a[0], b[0])); k += 1) {
        const key = `${k}/${j}`
        const bucket = buckets.get(key)
        if (bucket) bucket.push(chord)
        else buckets.set(key, [chord])
      }
    }
  }
  const along = (c: RoadChord, x: number, z: number) =>
    c.run2 > 0 ? Math.max(0, Math.min(1, ((x - c.a[0]) * c.dx + (z - c.a[2]) * c.dz) / c.run2)) : 0
  const distance2 = (c: RoadChord, t: number, x: number, z: number) =>
    (x - c.a[0] - t * c.dx) ** 2 + (z - c.a[2] - t * c.dz) ** 2
  function visit(x: number, z: number, radius: number, fn: (d2: number, y: number, side: number, ox: number, oz: number) => void) {
    const seen = new Set<RoadChord>()
    for (let j = cell(z - radius); j <= cell(z + radius); j += 1) {
      for (let i = cell(x - radius); i <= cell(x + radius); i += 1) {
        for (const c of buckets.get(`${i}/${j}`) ?? []) {
          if (seen.has(c)) continue
          seen.add(c)
          const rx = x - c.a[0]
          const rz = z - c.a[2]
          const t = along(c, x, z)
          const ox = rx - t * c.dx
          const oz = rz - t * c.dz
          const d2 = ox * ox + oz * oz
          if (d2 <= radius * radius) {
            fn(d2, c.a[1] + t * c.dy, (c.dx * rz - c.dz * rx) / Math.sqrt(c.run2 || 1), ox, oz)
          }
        }
      }
    }
  }
  return {
    visit,
    scanNearest(x: number, z: number, best: number) {
      for (const chord of chords) best = Math.min(best, distance2(chord, along(chord, x, z), x, z))
      return best
    }
  }
}

export function createOpenClimbTerrainModel(activeRoute: SceneRoute) {
  const active = sceneryRoute(activeRoute)
  const stations = openStations(active)
  const isAlpine = activeRoute.biomeTheme === 'alpine'
  let minX = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxZ = -Infinity
  for (const { sample: { position: [x, , z] } } of stations) {
    minX = Math.min(minX, x)
    minZ = Math.min(minZ, z)
    maxX = Math.max(maxX, x)
    maxZ = Math.max(maxZ, z)
  }
  const pad = isAlpine ? 200 : 280
  minX -= pad
  minZ -= pad
  maxX += pad
  maxZ += pad
  const spanX = maxX - minX
  const spanZ = maxZ - minZ
  // Independent per-axis resolution keeps the narrower cross-road axis fine (~3-6 m)
  // while staying well inside the 32,400 vertex budget.
  const maxCellsPerAxis = 179
  const targetCell = isAlpine ? 4 : 6
  let nx = Math.min(maxCellsPerAxis, Math.max(32, Math.ceil(spanX / targetCell)))
  let nz = Math.min(maxCellsPerAxis, Math.max(32, Math.ceil(spanZ / targetCell)))
  while ((nx + 1) * (nz + 1) > 32_400) {
    if (spanX / nx < spanZ / nz) nz = Math.max(32, nz - 4)
    else nx = Math.max(32, nx - 4)
  }
  const dx = spanX / nx
  const dz = spanZ / nz
  const stride = nx + 1
  const vertexCount = stride * (nz + 1)
  const heights = new Float32Array(vertexCount)

  const before: Station[] = []
  const after: Station[] = []
  const wingLength = Math.ceil((Math.hypot(spanX, spanZ) + 20) / 2.5) * 2.5
  const wingStart = OPEN_START
  const wingEnd = staticEnd(active)
  for (let d = 2.5; d <= wingLength; d += 2.5) {
    before.push({ s: wingStart - d, sample: active.sample(wingStart - d) })
    after.push({ s: wingEnd + d, sample: active.sample(wingEnd + d) })
  }
  const all = before.reverse().concat(stations, after)
  const points = all.map(p => p.sample.position)
  const index = roadIndex(points)
  const tails = [all[0].sample, all[all.length - 1].sample]
  const coarse = stations.filter((_, i) => i % Math.max(1, Math.floor(stations.length / 80)) === 0)
  // Fit a 2D mountainside plane (y = meanY + planeA * dx + planeB * dz) over the core
  // route stations and clamp evaluation to the climb's XZ envelope so neither outer hairpin
  // flanks nor lead-in/cooldown straights can extrapolate into artificial ridges or fins.
  const routeStations = stations.filter(st => st.s >= 0 && st.s <= active.totalLengthMeters)
  let meanX = 0
  let meanY = 0
  let meanZ = 0
  let boxMinX = Infinity
  let boxMaxX = -Infinity
  let boxMinZ = Infinity
  let boxMaxZ = -Infinity
  for (const { sample: { position: [px, py, pz] } } of routeStations) {
    meanX += px
    meanY += py
    meanZ += pz
    boxMinX = Math.min(boxMinX, px)
    boxMaxX = Math.max(boxMaxX, px)
    boxMinZ = Math.min(boxMinZ, pz)
    boxMaxZ = Math.max(boxMaxZ, pz)
  }
  const nRoute = Math.max(1, routeStations.length)
  meanX /= nRoute
  meanY /= nRoute
  meanZ /= nRoute
  let sxx = 0
  let szz = 0
  let sxz = 0
  let sxy = 0
  let szy = 0
  for (const { sample: { position: [px, py, pz] } } of routeStations) {
    const rx = px - meanX
    const rz = pz - meanZ
    const ry = py - meanY
    sxx += rx * rx
    szz += rz * rz
    sxz += rx * rz
    sxy += rx * ry
    szy += rz * ry
  }
  const det = sxx * szz - sxz * sxz
  const planeA = Math.abs(det) > 1e-3 ? (szz * sxy - sxz * szy) / det : 0
  const planeB = Math.abs(det) > 1e-3 ? (sxx * szy - sxz * sxy) / det : 0
  const gradLen = Math.hypot(planeA, planeB) || 1
  const upX = planeA / gradLen
  const upZ = planeB / gradLen
  let uMin = Infinity
  let uMax = -Infinity
  for (const { sample: { position: [px, , pz] } } of routeStations) {
    const u = (px - meanX) * upX + (pz - meanZ) * upZ
    uMin = Math.min(uMin, u)
    uMax = Math.max(uMax, u)
  }

  function alpineMountainPlaneY(x: number, z: number) {
    const cx = T.MathUtils.clamp(x, boxMinX, boxMaxX)
    const cz = T.MathUtils.clamp(z, boxMinZ, boxMaxZ)
    const basePlane = meanY + planeA * (cx - meanX) + planeB * (cz - meanZ)
    const u = (x - meanX) * upX + (z - meanZ) * upZ
    if (u < uMin) {
      return basePlane - 34 * Math.tanh((uMin - u) / 85)
    }
    if (u > uMax) {
      return basePlane + 22 * Math.tanh((u - uMax) / 95)
    }
    // Gently drop beyond the lateral X flanks so hairpins open out to sky without vertical fins.
    const outX = Math.max(0, boxMinX - x, x - boxMaxX)
    const outZ = Math.max(0, boxMinZ - z, z - boxMaxZ)
    const flankDist = Math.hypot(outX, outZ)
    return basePlane - 24 * Math.tanh(flankDist / 90)
  }

  function minRoadDistance(x: number, z: number) {
    let best = Infinity
    tails.forEach(({ position: [px, , pz], tangent: [tx, , tz] }, i) => {
      const sign = i === 0 ? -1 : 1
      const rx = x - px
      const rz = z - pz
      const t = Math.max(0, sign * (rx * tx + rz * tz)) * sign
      best = Math.min(best, (rx - t * tx) ** 2 + (rz - t * tz) ** 2)
    })
    for (const radius of [10, 20, 40, 80]) {
      index.visit(x, z, radius, d2 => {
        best = Math.min(best, d2)
      })
      if (best <= radius * radius) return Math.sqrt(best)
    }
    return Math.sqrt(index.scanNearest(x, z, best))
  }

  function terrainHeightAt(x: number, z: number) {
    const ridge = 0.45 + 0.55 * (1 - Math.abs(2 * noise(x * 0.006, z * 0.006) - 1))
    const undulation = (noise(x * 0.028, z * 0.028) - 0.5) * 4.0
    let yIdw: number

    if (isAlpine) {
      // Blend exact local road elevation smoothly into the fitted alpine mountainside plane.
      // This eliminates the 64m cutoff cliff wall while opening outer hairpin flanks & valley floors
      // out toward the sky and distant peaks.
      let localTotal = 0
      let localWeight = 0
      let nearest = 64 ** 2
      index.visit(x, z, 64, (d2, y) => {
        const w = (1 - d2 / 64 ** 2) ** 2 / (d2 * d2 + 64)
        nearest = Math.min(nearest, d2)
        localTotal += w * y
        localWeight += w
      })
      const dist = Math.sqrt(nearest)
      const planeY = alpineMountainPlaneY(x, z)
      const localY = localWeight > 0 ? localTotal / localWeight : planeY
      const farBlend = smooth(24, 62, dist)
      const base = T.MathUtils.lerp(localY, planeY, farBlend)
      const u = (x - meanX) * upX + (z - meanZ) * upZ
      // Between stacked switchbacks (dist <= 10 m) outerDrop is 0; beyond outer hairpin
      // flanks and into the valley it slopes gently downward for an open panoramic view.
      const outerDrop = u > uMax + 12 ? 12 * ridge : -18 * ridge
      yIdw = base + smooth(10.5, 62, dist) * (outerDrop + undulation)
    } else {
      let total = 0
      let weight = 0
      let sides = 0
      let nearest = 64 ** 2
      for (const { sample: { position: [px, py, pz], tangent: [tx, , tz] } } of coarse) {
        const rx = x - px
        const rz = z - pz
        const w = 1 / (rx * rx + rz * rz + 36)
        total += w * py
        weight += w
        sides += w * (tx * rz - tz * rx)
      }
      index.visit(x, z, 64, (d2, y, side) => {
        const w = (1 - d2 / 64 ** 2) ** 2 / (d2 + 16)
        nearest = Math.min(nearest, d2)
        total += w * y
        weight += w
        sides += w * side
      })
      const base = total / weight
      const side = sides / weight
      const dist = Math.sqrt(nearest)
      const sideSlope = Math.tanh(-side / 68) * 24 * ridge
      yIdw = base + smooth(9, 75, dist) * (sideSlope + undulation)
    }

    // Pointwise roadside shelf so the verge meets the embankment shoulder smoothly.
    let y = yIdw
    index.visit(x, z, 9.5, (d2, roadY) => {
      const cap =
        d2 <= 5.2 ** 2
          ? roadY - 0.45 - 0.35 * (1 - d2 / 5.2 ** 2)
          : T.MathUtils.lerp(roadY - 0.45, yIdw, smooth(5.2, 9.5, Math.sqrt(d2)))
      y = Math.min(y, cap)
    })
    return y
  }

  for (let j = 0; j <= nz; j += 1) {
    for (let i = 0; i <= nx; i += 1) {
      heights[j * stride + i] = terrainHeightAt(minX + i * dx, minZ + j * dz)
    }
  }

  // Cell-level four-corner triangle cap: pointwise carving alone allows a wide
  // heightfield triangle to bridge above the asphalt corridor. Lower all four
  // corners of every grid cell intersecting the full road deck + margin.
  for (let k = 1; k < all.length; k += 1) {
    const a = all[k - 1].sample
    const b = all[k].sample
    const corners = [
      pos(a, -ROAD_HALF_WIDTH, 0),
      pos(a, ROAD_HALF_WIDTH, 0),
      pos(b, -ROAD_HALF_WIDTH, 0),
      pos(b, ROAD_HALF_WIDTH, 0)
    ]
    const xs = corners.map(p => p[0])
    const zs = corners.map(p => p[2])
    const margin = 0.8
    const i0 = Math.max(0, Math.floor((Math.min(...xs) - margin - minX) / dx))
    const i1 = Math.min(nx - 1, Math.floor((Math.max(...xs) + margin - minX) / dx))
    const j0 = Math.max(0, Math.floor((Math.min(...zs) - margin - minZ) / dz))
    const j1 = Math.min(nz - 1, Math.floor((Math.max(...zs) + margin - minZ) / dz))
    const cap = Math.min(a.position[1], b.position[1]) - 0.65
    for (let j = j0; j <= j1 + 1 && j0 <= j1; j += 1) {
      for (let i = i0; i <= i1 + 1 && i0 <= i1; i += 1) {
        const n = j * stride + i
        heights[n] = Math.min(heights[n], cap)
      }
    }
  }

  function triangleHeightAt(x: number, z: number): number | undefined {
    if (x < minX || x > maxX || z < minZ || z > maxZ) return undefined
    const fx = (x - minX) / dx
    const fz = (z - minZ) / dz
    const i = Math.min(nx - 1, Math.floor(fx))
    const j = Math.min(nz - 1, Math.floor(fz))
    const u = fx - i
    const v = fz - j
    const k = j * stride + i
    const h00 = heights[k]
    const h11 = heights[k + stride + 1]
    return u >= v
      ? (1 - u) * h00 + (u - v) * heights[k + 1] + v * h11
      : (1 - v) * h00 + (v - u) * heights[k + stride] + u * h11
  }

  return {
    route: active,
    stations,
    isAlpine,
    minX,
    minZ,
    dx,
    dz,
    nx,
    nz,
    vertexCount,
    heights,
    minRoadDistance,
    terrainHeightAt,
    triangleHeightAt
  }
}

type DemoTerrainModel = ReturnType<typeof createOpenClimbTerrainModel>

export function turnaroundBayHalfWidth(_s: number) {
  return ROAD_HALF_WIDTH
}

function openHeightfield(scene: T.Scene, terrain: DemoTerrainModel, maps: SurfaceMaps, quality: QualityPreset) {
  const { nx, nz, dx, dz, minX, minZ, heights } = terrain
  const p: number[] = []
  const ix: number[] = []
  const across: number[] = []
  const w = nx + 1
  for (let j = 0; j <= nz; j += 1) {
    for (let i = 0; i <= nx; i += 1) {
      const k = p.length / 3
      p.push(minX + i * dx, heights[k], minZ + j * dz)
      across.push(99)
      if (i && j) ix.push(k - w - 1, k, k - w, k - w - 1, k - 1, k)
    }
  }
  // Stitch a continuous 2,800 m outer ground skirt to all four borders of the heightfield
  // so looking down from high switchbacks into the valley never exposes the sky hemisphere void.
  const borderIndices: number[] = []
  for (let i = 0; i <= nx; i += 1) borderIndices.push(i)
  for (let j = 1; j <= nz; j += 1) borderIndices.push(j * w + nx)
  for (let i = nx - 1; i >= 0; i -= 1) borderIndices.push(nz * w + i)
  for (let j = nz - 1; j >= 1; j -= 1) borderIndices.push(j * w)

  const cx = minX + (nx * dx) * 0.5
  const cz = minZ + (nz * dz) * 0.5
  const outerOffset = p.length / 3
  const skirtReach = 2800
  for (const bi of borderIndices) {
    const bx = p[bi * 3]
    const by = p[bi * 3 + 1]
    const bz = p[bi * 3 + 2]
    const vx = bx - cx
    const vz = bz - cz
    const vl = Math.hypot(vx, vz) || 1
    p.push(bx + (vx / vl) * skirtReach, by - 42, bz + (vz / vl) * skirtReach)
    across.push(99)
  }
  const bn = borderIndices.length
  for (let b = 0; b < bn; b += 1) {
    const next = (b + 1) % bn
    const i0 = borderIndices[b]
    const i1 = borderIndices[next]
    const o0 = outerOffset + b
    const o1 = outerOffset + next
    // Upward-facing (+Y) normals along clockwise perimeter traversal
    ix.push(i0, i1, o0, i1, o1, o0)
  }

  const mat = terrainMaterial(
    maps,
    false,
    false,
    false,
    false,
    undefined,
    terrain.isAlpine,
    false,
    false,
    false,
    false,
    false,
    quality
  )
  const mesh = new T.Mesh(geometry(p, ix, across), mat)
  mesh.name = 'Demo open climb heightfield'
  mesh.receiveShadow = true
  scene.add(mesh)
  return () => {}
}

function openRoad(group: T.Object3D, stations: Station[], maps: SurfaceMaps, roadShoulders?: T.Mesh[]) {
  const surface = (profile: readonly (readonly [number, number])[], rock = false) => {
    const p: number[] = []
    const ix: number[] = []
    const uv: number[] = []
    const across: number[] = []
    const w = profile.length
    stations.forEach(({ s, sample }, i) => {
      profile.forEach(([offset, height], j) => {
        const k = p.length / 3
        const rise = rock && Math.abs(offset) > ROAD_HALF_WIDTH && height === 0 ? -0.18 : height
        p.push(...pos(sample, offset, rise))
        across.push(offset)
        uv.push(offset * 0.54, s * 0.54)
        if (i && j) ix.push(k - w - 1, k - w, k, k - w - 1, k, k - 1)
      })
    })
    const geo = geometry(p, ix, across, uv)
    const mat = rock
      ? new T.MeshStandardMaterial({ ...maps.rock, color: 0x8c877c, roughness: 1 })
      : asphaltMaterial(maps.road)
    const mesh = new T.Mesh(geo, mat)
    mesh.receiveShadow = true
    group.add(mesh)
    if (rock) roadShoulders?.push(mesh)
    return { geo, indexAt: (i: number) => i * (w - 1) * 6 }
  }

  const ranges = [
    surface([
      [-ROAD_HALF_WIDTH, 0],
      [-3.26, 0],
      [0, 0],
      [3.26, 0],
      [ROAD_HALF_WIDTH, 0]
    ]),
    surface(
      [
        [-SHOULDER_HALF_WIDTH - 0.8, -12.0],
        [-4.1, -0.18],
        [-ROAD_HALF_WIDTH, 0]
      ],
      true
    ),
    surface(
      [
        [ROAD_HALF_WIDTH, 0],
        [4.1, -0.18],
        [SHOULDER_HALF_WIDTH + 0.8, -12.0]
      ],
      true
    )
  ]

  const p: number[] = []
  const ix: number[] = []
  const paintOffsets = [0]
  for (let i = 1; i < stations.length; i += 1) {
    const a = stations[i - 1]
    const b = stations[i]
    const dash = (((a.s % 10) + 10) % 10) < 5
    const offsets = dash ? [-3.26, 0, 3.26] : [-3.26, 3.26]
    for (const offset of offsets) {
      const k = p.length / 3
      p.push(
        ...pos(a.sample, offset - 0.06, 0.018),
        ...pos(a.sample, offset + 0.06, 0.018),
        ...pos(b.sample, offset + 0.06, 0.018),
        ...pos(b.sample, offset - 0.06, 0.018)
      )
      ix.push(k, k + 1, k + 2, k, k + 2, k + 3)
    }
    paintOffsets.push(ix.length)
  }
  const paint = new T.Mesh(geometry(p, ix), weatheredPaint(0xf2efe6))
  paint.receiveShadow = true
  group.add(paint)
  ranges.push({ geo: paint.geometry, indexAt: i => paintOffsets[i] })

  return (first: number, last: number) =>
    ranges.forEach(({ geo, indexAt }) => {
      const start = indexAt(first)
      geo.setDrawRange(start, indexAt(last) - start)
    })
}

/** Original procedural outer guardrails & chevron posts along tight switchback bends (hairpins). */
function addHairpinGuardrails(scene: T.Scene, stations: Station[]) {
  const postSites: Array<{ pos: readonly [number, number, number]; yaw: number }> = []
  for (let i = 0; i < stations.length; i += 2) {
    const { sample } = stations[i]
    if (Math.abs(sample.curvature) < 0.032) continue
    // Place posts on the outside edge of the hairpin curve.
    const side = sample.curvature > 0 ? -1 : 1
    const pt = pos(sample, side * (ROAD_HALF_WIDTH + 0.34), 0.42)
    const yaw = Math.atan2(sample.tangent[0], sample.tangent[2])
    postSites.push({ pos: pt, yaw })
  }
  if (!postSites.length) return

  const postGeo = new T.BoxGeometry(0.11, 0.86, 0.14)
  const postMat = new T.MeshStandardMaterial({ color: 0xd6dde4, roughness: 0.55, metalness: 0.25 })
  const posts = new T.InstancedMesh(postGeo, postMat, postSites.length)
  posts.name = 'Demo hairpin guardrail posts'
  posts.castShadow = true
  posts.receiveShadow = true

  const capGeo = new T.BoxGeometry(0.13, 0.18, 0.16)
  const capMat = new T.MeshStandardMaterial({ color: 0xd97706, roughness: 0.48, metalness: 0.1 })
  const caps = new T.InstancedMesh(capGeo, capMat, postSites.length)
  caps.name = 'Demo hairpin chevron caps'

  const dummy = new T.Object3D()
  postSites.forEach((site, idx) => {
    dummy.position.set(site.pos[0], site.pos[1], site.pos[2])
    dummy.rotation.set(0, site.yaw, 0)
    dummy.scale.set(1, 1, 1)
    dummy.updateMatrix()
    posts.setMatrixAt(idx, dummy.matrix)

    dummy.position.set(site.pos[0], site.pos[1] + 0.34, site.pos[2])
    dummy.updateMatrix()
    caps.setMatrixAt(idx, dummy.matrix)
  })
  scene.add(posts, caps)
}

export function endlessExtensionWindow(totalLengthMeters: number, riderS: number) {
  const warmup = riderS < -250
  if (!warmup && riderS <= totalLengthMeters + COOLDOWN_SCENERY - 250) return null
  const center = Math.floor(riderS / 50) * 50
  const first = center - 250
  const last = center + 250
  return {
    center,
    first: warmup ? first : Math.max(first, totalLengthMeters + COOLDOWN_SCENERY),
    last: warmup ? Math.min(last, OPEN_START) : last
  }
}

export function endlessRoad(scene: T.Scene, active: SceneRoute, maps: SurfaceMaps) {
  const group = new T.Group()
  group.name = 'Endless road extension'
  group.visible = false
  scene.add(group)
  const origin = active.sample(0)
  const rows = openRoad(
    group,
    Array.from({ length: 301 }, (_, i) => {
      const s = (i - 150) * (5 / 3)
      return { s, sample: { ...origin, position: [0, 0, s], tangent: [0, 0, 1] } }
    }),
    maps
  )
  let previousCenter: number | undefined
  return (riderS: number) => {
    const window = endlessExtensionWindow(active.totalLengthMeters, riderS)
    group.visible = !!window && window.last > window.first
    if (!window || !group.visible || previousCenter === window.center) return
    previousCenter = window.center
    const { center, first, last } = window
    const { position, tangent } = active.sample(center)
    group.position.fromArray(position)
    group.rotation.y = Math.atan2(tangent[0], tangent[2])
    rows(Math.round((first - center + 250) * 0.6), Math.round((last - center + 250) * 0.6))
  }
}

function proceduralMountainRidges(scene: T.Scene, terrain?: DemoTerrainModel) {
  const isAlpine = !!terrain?.isAlpine
  const mat = distantMassifMaterial(false, isAlpine)
  const p: number[] = []
  const ix: number[] = []
  const across: number[] = []
  const centerX = terrain ? terrain.minX + (terrain.dx * terrain.nx) / 2 : 0
  const centerZ = terrain ? terrain.minZ + (terrain.dz * terrain.nz) / 2 : 100
  const extent = terrain
    ? Math.max(...terrain.stations.map(({ sample: { position: [x, , z] } }) => Math.hypot(x - centerX, z - centerZ))) + 140
    : 0
  const wings = terrain ? [terrain.route.sample(0), terrain.route.sample(terrain.route.totalLengthMeters)] : []
  const rings = [
    { angle: -0.72, distance: 2150, radius: 920, height: 520, seed: 19 },
    { angle: 0.08, distance: 1980, radius: 860, height: 590, seed: 41 },
    { angle: 0.94, distance: 2040, radius: 880, height: 540, seed: 63 },
    { angle: 1.82, distance: 1920, radius: 910, height: 610, seed: 85 },
    { angle: 2.66, distance: 2120, radius: 900, height: 580, seed: 29 },
    { angle: 3.58, distance: 2080, radius: 940, height: 640, seed: 53 },
    { angle: 4.52, distance: 2480, radius: 980, height: 470, seed: 71 }
  ]
  for (const { angle, distance, radius: baseRadius, height: baseHeight, seed } of rings) {
    const radius = isAlpine ? baseRadius * 1.45 : baseRadius
    const height = isAlpine ? baseHeight * 1.45 : baseHeight
    const outward = terrain ? Math.max(distance, extent + Math.SQRT2 * radius) : distance
    const cx = centerX + Math.cos(angle) * outward
    const cz = centerZ + Math.sin(angle) * outward
    const grid = 31
    for (let j = 0; j <= grid; j += 1) {
      for (let i = 0; i <= grid; i += 1) {
        const x = ((i / grid) * 2 - 1) * radius
        const z = ((j / grid) * 2 - 1) * radius
        const k = p.length / 3
        const u = x / radius
        const v = z / radius
        const slope = Math.max(0, 1 - Math.hypot(u * 0.95, v * 1.15))
        const n1 = noise(u * 3.4 + seed, v * 3.6 + 0.4)
        const ridge = 1 - Math.abs(2 * noise((u + v * 0.25) * 5.8 + seed, v * 7.4) - 1)
        let elevation = -36 + height * Math.pow(slope, 1.15) * (0.58 + n1 * 0.62 + ridge * 0.34)
        for (let wing = 0; wing < wings.length; wing += 1) {
          const {
            position: [px, py, pz],
            tangent: [tx, , tz]
          } = wings[wing]
          const dxW = cx + x - px
          const dzW = cz + z - pz
          const h = Math.hypot(tx, tz) || 1
          const projected = (dxW * tx + dzW * tz) / h
          const t = wing ? Math.max(0, projected) : Math.min(0, projected)
          const clearance = Math.hypot(dxW - (t * tx) / h, dzW - (t * tz) / h)
          elevation = T.MathUtils.lerp(Math.min(elevation, py - 2), elevation, smooth(radius * 0.08 + 4, 220, clearance))
        }
        p.push(cx + x, elevation, cz + z)
        across.push(0)
        if (i && j) ix.push(k - grid - 2, k, k - grid - 1, k - grid - 2, k - 1, k)
      }
    }
  }
  const mesh = new T.Mesh(geometry(p, ix, across), mat)
  mesh.name = 'Demo procedural mountain ridges'
  scene.add(mesh)
}

export function demoClimbPropCandidates(model: DemoTerrainModel, quality: QualityPreset) {
  const q = qualityPresets[quality]
  const { stations } = model
  const spots = (total: number, seed: number, kind: 'tree' | 'scrub' | 'rock' | 'cut') =>
    Array.from({ length: total }, (_, i) => {
      const n = i + seed
      const { sample, s } = stations[Math.floor(rand(n) * stations.length)]
      const factor = kind === 'tree' || kind === 'scrub' ? 0.8 + rand(n + 299) * 0.45 : 1
      const height =
        factor *
        (kind === 'tree'
          ? 3.2 + rand(n + 31) * 8.5
          : kind === 'scrub'
            ? 0.25 + rand(n + 31) * 0.85
            : kind === 'rock'
              ? 0.4 + rand(n + 31) ** 2 * 2.6
              : 0.55)
      const width = height * (kind === 'tree' ? 0.69 : 1.38)
      const trunkRadius = kind === 'tree' ? Math.max(0.22, width * 0.049) : undefined
      const clearanceRadius = kind === 'tree' ? width * 0.52 : width * 0.82
      const radius = trunkRadius ?? width * 0.82
      const side = rand(n + 11) < 0.45 ? -1 : 1
      const minClearance =
        kind === 'tree' ? ROAD_HALF_WIDTH + 2.1 + clearanceRadius : SHOULDER_HALF_WIDTH + 0.8 + clearanceRadius
      const offset = side * (minClearance + rand(n + 27) ** 1.5 * (kind === 'cut' ? 4.5 : kind === 'tree' ? 84 : 34))
      const [x, , z] = pos(sample, offset, 0)
      if (model.minRoadDistance(x, z) <= minClearance) return null
      const y = model.triangleHeightAt(x, z)
      if (y === undefined) return null
      // Reject sheer cliff faces so trees, bushes, and boulders never float sideways out of rock cuts.
      const probe = 0.8
      const hx1 = model.triangleHeightAt(x + probe, z) ?? y
      const hx0 = model.triangleHeightAt(x - probe, z) ?? y
      const hz1 = model.triangleHeightAt(x, z + probe) ?? y
      const hz0 = model.triangleHeightAt(x, z - probe) ?? y
      const slopeGrade = Math.hypot(hx1 - hx0, hz1 - hz0) / (2 * probe)
      const maxSlope = kind === 'tree' ? 0.62 : kind === 'scrub' ? 0.72 : 0.95
      if (slopeGrade > maxSlope) return null
      const sink = kind === 'tree' ? 0.36 : kind === 'scrub' ? 0.12 : height * 0.27
      return {
        x,
        y: Math.min(y, model.terrainHeightAt(x, z)) - sink,
        z,
        width,
        height,
        radius,
        trunkRadius,
        angle: rand(n + 9) * Math.PI * 2,
        variation: rand(n + 13),
        detail: Math.abs(offset) < 26,
        avenue: false,
        hero: false,
        lean: 0,
        s,
        side
      }
    }).filter((spot): spot is NonNullable<typeof spot> => spot !== null)

  return {
    trees: spots(q.pines, 196, 'tree'),
    scrub: spots(q.scrub, 4471, 'scrub'),
    boulders: spots(q.rocks, 19388, 'rock'),
    cuts: spots(Math.ceil(q.rocks / 4), 29188, 'cut')
  }
}

export function scatterProps(
  scene: T.Scene,
  quality: QualityPreset,
  props: Prop[],
  maps: SurfaceMaps,
  activeRoute: SceneRoute = route,
  terrain?: DemoTerrainModel,
  roadShoulders?: T.Mesh[]
) : ((station: number, showPortalExit?: boolean) => void) | undefined {
  const ray = new T.Raycaster()
  const origin = new T.Vector3()
  const down = new T.Vector3(0, -1, 0)
  const renderedGround = (x: number, y: number, z: number) => {
    if (!roadShoulders?.length) return
    ray.set(origin.set(x, y + 1, z), down)
    ray.far = 2
    const hit = ray.intersectObjects(roadShoulders, false)[0]
    if (hit?.face) return { y: hit.point.y, normal: hit.face.normal }
  }

  const q = qualityPresets[quality]

  if (!activeRoute.closedLoop) {
    const model = terrain ?? createOpenClimbTerrainModel(activeRoute)
    const { trees, scrub, boulders, cuts } = demoClimbPropCandidates(model, quality)
    const treeGround = (x: number, y: number, z: number, avenue: boolean) => {
      const shoulder = avenue ? renderedGround(x, y, z) : undefined
      if (shoulder) return shoulder
      const h = model.triangleHeightAt(x, z)
      if (h === undefined) return
      const gx = ((model.triangleHeightAt(x + 0.08, z) ?? h) - (model.triangleHeightAt(x - 0.08, z) ?? h)) / 0.16
      const gz = ((model.triangleHeightAt(x, z + 0.08) ?? h) - (model.triangleHeightAt(x, z - 0.08) ?? h)) / 0.16
      return { y: h, normal: new T.Vector3(-gx, 1, -gz).normalize() }
    }
    vegetation(scene, { trees, scrub, vergeGrass: [], boulders, quality, props, maps, longjing: false, treeGround })
    if (cuts.length) {
      const stone = new T.IcosahedronGeometry(0.5, 0)
      const wall = new T.InstancedMesh(stone, texturedRock(stone, maps, 0x898577), cuts.length)
      const block = new T.Object3D()
      cuts.forEach(({ x, y, z, angle, width, height }, i) => {
        block.position.set(x, y, z)
        block.scale.set(width, height * 2, width)
        block.rotation.y = angle
        block.updateMatrix()
        wall.setMatrixAt(i, block.matrix)
      })
      wall.receiveShadow = true
      scene.add(wall)
    }
    return undefined
  }

  const sampleIndex = (i: number, seed: number) => Math.min(count - 1, Math.floor(rand(i + seed) * count))
  const trees = Array.from({ length: q.pines }, (_, i) => {
    const j = sampleIndex(i, 177)
    const s = samples[j]
    const side = rand(i + 672) > 0.3 ? 1 : -1
    const height = (3.25 + rand(i + 477) ** 0.8 * 10.5) * (0.8 + rand(i + 415) * 0.45)
    const width = height * (0.46 + rand(i + 731) * 0.29)
    const offset = side * (s.widthMeters / 2 + Math.max(2.75, width * 0.49 + 0.85) + rand(i + 88) ** 1.88 * (side > 0 ? 78 : 25))
    const anchor = terrainAnchor(j, offset, Math.max(0.3, width * 0.09), 0.48, 0.42)
    return anchor && { ...anchor, height, width, angle: rand(i + 5) * Math.PI * 2, variation: rand(i + 99), detail: Math.abs(offset) < 27 }
  }).filter((spot): spot is NonNullable<typeof spot> => spot !== null)

  const scrub = Array.from({ length: q.scrub }, (_, i) => {
    const j = sampleIndex(i, 1461)
    const s = samples[j]
    const side = rand(i + 83) > 0.44 ? 1 : -1
    const edgeBand = i % 5 < 3
    const offset = side * (s.widthMeters / 2 + 0.77 + rand(i + 551) ** 1.55 * (edgeBand ? 3.9 : side > 0 ? 30 : 16))
    const [x, y, z] = pos(s, offset, placementHeight(s, offset, j))
    const height = (0.22 + rand(i + 35) ** 2.07 * 1.04) * (0.8 + rand(i + 919) * 0.45)
    return { x, y: y - 0.11, z, height, width: height * (1.1 + rand(i + 495) * 1.35), angle: rand(i + 90) * Math.PI * 2, variation: rand(i + 54) }
  })

  const boulders = Array.from({ length: q.rocks }, (_, i) => {
    const j = sampleIndex(i, 2357)
    const s = samples[j]
    const width = 0.36 + rand(i + 369) ** 2.65 * 5.8
    const offset = s.widthMeters / 2 + 1.45 + width * 0.8 + rand(i + 18) ** 2.3 * 46
    const radius = width * 0.55
    const anchor = terrainAnchor(j, offset, radius, 0.4, 0.05 + Math.min(0.4, width * 0.22))
    return anchor && { ...anchor, height: width * (0.73 + rand(i + 13) * 0.37), width, angle: rand(i + 3) * Math.PI * 2, variation: rand(i + 32) }
  }).filter((spot): spot is NonNullable<typeof spot> => spot !== null)

  vegetation(scene, { trees, scrub, boulders, quality, props, maps, treeGround: renderedGround })
  return undefined
}

const sunElevation = T.MathUtils.degToRad(38)
const sunAzimuth = T.MathUtils.degToRad(308)
export const sunDirection = new T.Vector3(
  Math.sin(sunAzimuth) * Math.cos(sunElevation),
  Math.sin(sunElevation),
  Math.cos(sunAzimuth) * Math.cos(sunElevation)
)
export const jietaisiSunDirection = sunDirection.clone()

const defaultAir = new T.Color('#d2dce6')
const alpineAir = new T.Color('#c6ddf2')

export function landscape(
  scene: T.Scene,
  renderer: T.WebGLRenderer | null,
  onTextureError: () => void,
  activeRoute: SceneRoute = route,
  _hdriUrl: string | null = null,
  quality: QualityPreset = 'standard'
) {
  const isAlpine = !activeRoute.closedLoop && activeRoute.biomeTheme === 'alpine'
  const fogColor = isAlpine ? alpineAir : defaultAir
  scene.fog = new T.FogExp2(fogColor, isAlpine ? 0.00024 : 0.00046)

  const sky = new Sky()
  sky.scale.setScalar(9000)
  sky.frustumCulled = false
  const u = sky.material.uniforms
  u.turbidity.value = isAlpine ? 1.45 : 1.85
  u.rayleigh.value = isAlpine ? 2.1 : 1.92
  u.mieCoefficient.value = 0.0028
  u.mieDirectionalG.value = 0.85
  u.cloudCoverage.value = isAlpine ? 0.24 : 0.28
  u.cloudDensity.value = 0.18
  u.cloudElevation.value = 0.6
  u.sunPosition.value.copy(sunDirection).multiplyScalar(5000)
  u.showSunDisc.value = 0
  sky.material.vertexShader = sky.material.vertexShader.replace('const float EE = 1000.0;', 'const float EE = 435.0;')
  sky.material.fragmentShader = sky.material.fragmentShader.replace(
    'const float rayleighZenithLength = 8.4E3;',
    'const float rayleighZenithLength = 6.2E3;'
  )

  let environment: T.WebGLRenderTarget | undefined
  if (renderer) {
    const skyOnly = new T.Scene()
    skyOnly.add(sky)
    const pmrem = new T.PMREMGenerator(renderer)
    try {
      environment = pmrem.fromScene(skyOnly, 0.035, 0.1, 10000, { size: 128 })
    } catch (error) {
      sky.geometry.dispose()
      sky.material.dispose()
      throw error
    } finally {
      pmrem.dispose()
    }
    scene.environment = environment.texture
  }
  scene.environmentIntensity = 0.68
  u.showSunDisc.value = 1
  scene.add(sky)

  const waterAnisotropy = quality === 'low' ? 2 : 8
  const water =
    activeRoute.closedLoop && typeof document !== 'undefined'
      ? waterSurface(sunDirection, defaultAir, waterAnisotropy)
      : undefined
  if (water) scene.add(water.mesh)

  const anisotropy = renderer?.capabilities.getMaxAnisotropy() ?? 8
  const surfaceAnisotropy = Math.min(quality === 'high' ? 16 : quality === 'low' ? 2 : 8, anisotropy)
  const maxSurfaceAnisotropy = quality === 'low' ? Math.min(2, anisotropy) : anisotropy
  const maps = createProceduralSurfaceMaps(surfaceAnisotropy, onTextureError, maxSurfaceAnisotropy, 'default', quality)

  let disposed = false
  const dispose = () => {
    if (disposed) return
    disposed = true
    scene.environment = null
    environment?.dispose()
    water?.waves.dispose()
    maps.dispose()
  }

  try {
    if (!activeRoute.closedLoop) {
      const terrain = createOpenClimbTerrainModel(activeRoute)
      const updateContours = openHeightfield(scene, terrain, maps, quality)
      const road = new T.Group()
      scene.add(road)
      const roadShoulders: T.Mesh[] = []
      openRoad(road, terrain.stations, maps, roadShoulders)
      addHairpinGuardrails(scene, terrain.stations)
      proceduralMountainRidges(scene, terrain)
      const updateRoad = endlessRoad(scene, terrain.route, maps)
      return {
        time: undefined as { value: number } | undefined,
        maps,
        environmentReady: Promise.resolve(),
        dispose,
        terrain,
        roadShoulders,
        updateMirrorDirection: undefined as ((direction: 1 | -1) => void) | undefined,
        renderWaterReflection: undefined as
          | ((r: T.WebGLRenderer, s: T.Scene, cam: T.PerspectiveCamera, riderObj?: T.Object3D) => void)
          | undefined,
        updateEndlessExtension(riderS: number) {
          updateRoad(riderS)
          updateContours()
          sky.position.fromArray(terrain.route.sample(riderS).position)
        }
      }
    }

    const roadside = ribbon(scene, true, maps, quality)
    ribbon(scene, false, maps, quality)
    markings(scene)
    proceduralMountainRidges(scene)
    return {
      time: water?.time,
      maps,
      environmentReady: Promise.resolve(),
      dispose,
      terrain: undefined,
      roadShoulders: [roadside],
      updateMirrorDirection: undefined as ((direction: -1 | 1) => void) | undefined,
      renderWaterReflection: undefined as ((r: T.WebGLRenderer, s: T.Scene, cam: T.PerspectiveCamera, riderObj?: T.Object3D) => void) | undefined,
      updateEndlessExtension: undefined as ((riderS: number) => void) | undefined
    }
  } catch (error) {
    dispose()
    throw error
  }
}
