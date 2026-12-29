import type { CanonicalSegmentDefinition, SegmentSectorDefinition } from '../../../shared/segmentContracts'


export type Vec3 = readonly [number, number, number]
export type Biome = 'shore' | 'pine' | 'alpine'
export type RouteSample = {
  position: Vec3; tangent: Vec3; up: Vec3; curvature: number
  visualGrade: number; widthMeters: number; biome: Biome
}
type OpenRoute = SceneRoute & { closedLoop: false }
type SharedSceneWorld = { direction: 1 | -1; route: OpenRoute; toWorld(s: number): number }
type RouteBase = {
  routeId: string; name: string; totalLengthMeters: number; biomeTheme?: Biome
  sample(s: number): RouteSample
}
export type SceneRoute = RouteBase & ({ closedLoop: true } | {
  closedLoop: false; segmentStartMeters: number; segmentEndMeters: number
  sectors: readonly SegmentSectorDefinition[]; world?: SharedSceneWorld
  readonly periodicLoop?: boolean
})
export const wrap = (s: number, length: number) => {
  const remainder = s % length
  return remainder < 0 ? (remainder + length) % length : remainder || 0
}

// Uniform closed 3D Catmull–Rom. Arc table and frame model are independent of WebGL.
const shape: Vec3[] = [
  [724, 9, 680], [749, 10, 413], [836, 19, 165], [767, 33, -108],
  [430, 52, -395], [100, 86, -590], [-240, 93, -637], [-542, 72, -500],
  [-741, 43, -206], [-783, 31, 161], [-695, 25, 472], [-503, 20, 696],
  [-207, 19, 837], [168, 12, 874], [495, 10, 854], [663, 9, 795]
]
const knots = Object.freeze(shape.map(([x,y,z]) => Object.freeze([x*1.21,y,z*1.21] as const)))
const divisions = 4096
export function normalize(v: Vec3): Vec3 {
  const n = Math.hypot(...v)
  return [v[0] / n, v[1] / n, v[2] / n]
}
function evaluate(t: number, derivative = false): Vec3 {
  const i = Math.floor(t), u = t - i
  const [a, b, c, d] = [-1, 0, 1, 2].map(offset => knots[wrap(i + offset, knots.length)])
  return ([0, 1, 2] as const).map(k => {
    const p = -a[k] + c[k], q = 2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]
    const r = -a[k] + 3 * b[k] - 3 * c[k] + d[k]
    return derivative ? (p + 2 * q * u + 3 * r * u * u) / 2 : b[k] + (p * u + q * u * u + r * u * u * u) / 2
  }) as unknown as Vec3
}
const arc: number[] = [0]
let previous = evaluate(0)
for (let i = 1; i <= divisions; i++) {
  const p = evaluate(i * knots.length / divisions)
  arc.push(arc[i - 1] + Math.hypot(p[0]-previous[0],p[1]-previous[1],p[2]-previous[2]))
  previous = p
}
const length = arc[divisions]
const biomes = Object.freeze([
  Object.freeze({ startMeters: 0, biome: 'shore' as const }),
  Object.freeze({ startMeters: length * .24, biome: 'alpine' as const }),
  Object.freeze({ startMeters: length * .52, biome: 'pine' as const }),
  Object.freeze({ startMeters: length * .85, biome: 'shore' as const })
])
function biomeAt(s: number): Biome {
  let lo = 0, hi = biomes.length
  while (hi - lo > 1) {
    const mid = (lo + hi) >>> 1
    if (biomes[mid].startMeters <= s) lo = mid
    else hi = mid
  }
  return biomes[lo].biome
}
function parameter(s: number): number {
  const d = wrap(s, length)
  let lo = 0, hi = divisions
  while (hi - lo > 1) {
    const mid = (lo + hi) >>> 1
    if (arc[mid] <= d) lo = mid
    else hi = mid
  }
  return (lo + (d - arc[lo]) / (arc[hi] - arc[lo])) * knots.length / divisions
}
function sample(s: number): RouteSample {
  if (!Number.isFinite(s)) throw new RangeError('Expected finite route distance')
  const t = parameter(s), tangent = normalize(evaluate(t, true))
  const a = normalize(evaluate(parameter(s - 4), true))
  const b = normalize(evaluate(parameter(s + 4), true))
  const horizontal = Math.hypot(tangent[0], tangent[2])
  const curvature = Math.atan2(a[0]*b[2] - a[2]*b[0], a[0]*b[0] + a[2]*b[2]) / 8
  const distance = wrap(s, length)
  const progress = distance / length
  return { position: evaluate(t), tangent, up: [-tangent[1]*tangent[0]/horizontal, horizontal, -tangent[1]*tangent[2]/horizontal],
    curvature, visualGrade: tangent[1]/horizontal, widthMeters: 7.2 + .45*Math.cos(progress*2*Math.PI),
    biome: biomeAt(distance) }
}
export const cyclekitRoute = {
  schemaVersion: 1, routeId: 'alpine-lakeside', name: '沿湖公路',
  totalLengthMeters: length, closedLoop: true, controlPoints: knots, biomes,
  defaultCameraPreset: 'chase', sample, arcLengths: Object.freeze(arc)
} as const

export function fromCanonicalSegment(segment: CanonicalSegmentDefinition): SceneRoute & { closedLoop: false } {
  const { profileGrid: grid, biomeTheme, trackBounds, geoAnchor } = segment
  const { stepMeters: step, pointCount } = grid
  const binding = segment.worldBinding
  const reverse = binding?.direction === -1
  // The catalog stores both views of the same world grid. Normalize the
  // reverse view before interpolation so both directions use the same curve.
  const forward = (values: number[]) => reverse ? values.slice().reverse() : values
  const xMeters = forward(grid.xMeters), zMeters = forward(grid.zMeters)
  const yAltitudeMeters = forward(grid.yAltitudeMeters)
  const curvature = reverse ? forward(grid.curvature).map(k => k === 0 ? 0 : -k) : grid.curvature
  const last = pointCount - 1
  const length = trackBounds.totalTrackMeters
  const positions: Vec3[] = xMeters.map((x, i) => [x, yAltitudeMeters[i] - geoAnchor.originAltitudeMeters + 18, zMeters[i]])
  // Hermite tangents are derivatives with respect to the grid parameter, not metres.
  // Flat endpoint derivatives make the joins to the two infinite straights C1.
  const slopes: Vec3[] = positions.map((_, i) => {
    const a = positions[Math.max(0, i - 1)], b = positions[Math.min(last, i + 1)]
    const atEnd = i === 0 || i === last, scale = atEnd ? 1 : .5
    const dx = (b[0] - a[0]) * scale, dz = (b[2] - a[2]) * scale
    const horizontal = Math.hypot(dx, dz)
    if (atEnd) return [step * dx / horizontal, 0, step * dz / horizontal]
    // Fritsch–Carlson monotone slopes on uniform knots. The independent
    // trainer grade profile must not shape the rendered altitude curve.
    const incoming = yAltitudeMeters[i] - yAltitudeMeters[i - 1]
    const outgoing = yAltitudeMeters[i + 1] - yAltitudeMeters[i]
    const dy = incoming * outgoing <= 0 ? 0 : Math.sign(incoming) * Math.min(
      Math.abs(2 * incoming * outgoing / (incoming + outgoing)),
      3 * Math.min(Math.abs(incoming), Math.abs(outgoing))
    )
    return [dx, dy, dz]
  })
  const loopStart = trackBounds.segmentStartMeters
  const loopLength = trackBounds.segmentEndMeters - loopStart
  const startIdx = Math.round(loopStart / step)
  const endIdx = Math.round(trackBounds.segmentEndMeters / step)
  const periodicLoop = !reverse && startIdx >= 0 && endIdx > startIdx && endIdx <= last && loopLength > 0 &&
    Math.hypot(
      positions[endIdx][0] - positions[startIdx][0],
      positions[endIdx][1] - positions[startIdx][1],
      positions[endIdx][2] - positions[startIdx][2]
    ) < 0.05
  const frame = { widthMeters: 7, biome: biomeTheme }
  const forwardRoute: OpenRoute = {
    routeId: segment.id, name: segment.name, totalLengthMeters: length, closedLoop: false, biomeTheme,
    segmentStartMeters: trackBounds.segmentStartMeters, segmentEndMeters: trackBounds.segmentEndMeters,
    sectors: segment.sectors,
    ...(periodicLoop ? { periodicLoop: true } : {}),
    sample(s) {
      if (!Number.isFinite(s)) throw new RangeError('Expected finite route distance')
      const evalS = periodicLoop ? loopStart + wrap(s - loopStart, loopLength) : s
      if (evalS < 0 || evalS > length) {
        const i = evalS < 0 ? 0 : last, ds = evalS < 0 ? evalS : evalS - length
        const [x, y, z] = positions[i], [dx, , dz] = slopes[i]
        const tx = dx / step, tz = dz / step
        return { ...frame, position: [x + tx * ds, y, z + tz * ds], tangent: [tx, 0, tz],
          up: [0, 1, 0], visualGrade: 0, curvature: 0 }
      }
      const i = Math.min(Math.floor(evalS / step), last - 1), t = evalS / step - i
      const a = positions[i], b = positions[i + 1], m = slopes[i], n = slopes[i + 1]
      const p: number[] = [], d: number[] = []
      for (let k = 0; k < 3; k++) {
        const delta = b[k] - a[k], q = 3 * delta - 2 * m[k] - n[k], r = -2 * delta + m[k] + n[k]
        p.push(a[k] + t * (m[k] + t * (q + t * r)))
        d.push(m[k] + t * (2 * q + 3 * t * r))
      }
      const tangent = normalize([d[0], d[1], d[2]])
      const [tx, ty, tz] = tangent, h = Math.hypot(tx, tz)
      const c0 = i === 0 ? 0 : curvature[i], c1 = i + 1 === last ? 0 : curvature[i + 1]
      return { ...frame, position: [p[0], p[1], p[2]], tangent, up: [-ty * tx / h, h, -ty * tz / h],
        visualGrade: ty / h, curvature: c0 + (c1 - c0) * t * t * (3 - 2 * t) }
    }
  }
  if (!binding) return forwardRoute
  const toWorld = (s: number) => binding.leadInWorldMeters + binding.direction * s
  const worldRoute: OpenRoute = { ...forwardRoute, routeId: binding.worldId }
  return { ...forwardRoute, world: { direction: binding.direction, route: worldRoute, toWorld },
    sample(s) {
      const row = worldRoute.sample(toWorld(s))
      if (!reverse) return row
      const [x, y, z] = row.tangent
      return { ...row, tangent: [-x, -y, -z], visualGrade: -row.visualGrade, curvature: -row.curvature }
    } }
}

export function sceneryRoute(route: SceneRoute): SceneRoute {
  return route.closedLoop ? route : route.world?.route ?? route
}

/** Peak of the upper-climb hairpin that hosts the Longjing stone arch. */
export function longjingArchApex(route: SceneRoute): number {
  let apex = 1950
  for (let s = 1951; s <= 2100; s++) {
    if (Math.abs(route.sample(s).curvature) > Math.abs(route.sample(apex).curvature)) apex = s
  }
  return apex
}
