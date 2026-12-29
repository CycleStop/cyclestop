import openPacksIndex from 'virtual:cyclestop-open-packs'
import type { OpenPackIndexEntry, OpenPackSegmentData } from '../open-packs'
import type { BiomeTheme, CanonicalSegmentDefinition } from '../shared/segmentContracts'
import type { CanonicalWorldDefinition } from '../shared/worldContracts'
import { fromCanonicalSegment, type SceneRoute } from '../renderer/src/activity/routeModel'
import type { MobileWorldSummary } from './protocol'

const idPattern = /^[a-z0-9._-]{1,256}$/i
const hashPattern = /^sha256:[a-f0-9]{64}$/
const arrayKeys = ['xMeters', 'yAltitudeMeters', 'zMeters', 'gradePercent', 'curvature'] as const

export type MobileWorldCatalogEntry = MobileWorldSummary & Readonly<{
  startLandmarkKey: string
  finishLandmarkKey: string
  supportsPairedReverse?: boolean
  alternateFinish?: Readonly<{ segmentId: string; landmark: string }>
  packId?: string
  packPath?: string
  packDigest?: string
}>

export type LoadedMobileWorld = Readonly<{
  entry: MobileWorldCatalogEntry
  world: CanonicalWorldDefinition
  route: SceneRoute & { closedLoop: false }
  pairedRoute?: SceneRoute & { closedLoop: false }
}>

function exact(value: unknown, keys: readonly string[], label: string): Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).length !== keys.length ||
    !keys.every(key => Object.hasOwn(value, key))
  ) {
    throw new Error(`${label} has unknown or missing fields`)
  }
  return value as Record<string, unknown>
}

function text(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim() || /[\uD800-\uDFFF]/u.test(value)) {
    throw new Error(`Invalid ${label}`)
  }
  return value
}

function finite(value: unknown, label: string, min = -Infinity, max = Infinity): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new Error(`Invalid ${label}`)
  }
  return value
}

function integer(value: unknown, label: string, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  const n = finite(value, label, min, max)
  if (!Number.isSafeInteger(n)) throw new Error(`Invalid ${label}`)
  return n
}

export function validateMobileWorld(value: unknown): CanonicalWorldDefinition {
  const world = exact(
    value,
    ['schemaVersion', 'id', 'revision', 'name', 'geoAnchor', 'landmarks', 'profileGrid', 'contentHash'],
    'world'
  )
  const id = text(world.id, 'world id')
  if (world.schemaVersion !== 1 || !idPattern.test(id)) throw new Error('Invalid world identity')
  integer(world.revision, 'world revision', 1)
  text(world.name, 'world name')
  const contentHash = text(world.contentHash, 'world contentHash')
  if (!hashPattern.test(contentHash)) throw new Error('Invalid world contentHash format')
  const geo = exact(world.geoAnchor, ['originLatDeg', 'originLonDeg', 'originAltitudeMeters'], 'geoAnchor')
  finite(geo.originLatDeg, 'originLatDeg', -85, 85)
  finite(geo.originLonDeg, 'originLonDeg', -180, 180)
  finite(geo.originAltitudeMeters, 'originAltitudeMeters')

  const landmarks = world.landmarks as Record<string, unknown>
  if (!landmarks || typeof landmarks !== 'object' || Array.isArray(landmarks)) {
    throw new Error('Invalid world landmarks')
  }
  const total = integer(landmarks.totalWorldMeters, 'world landmark totalWorldMeters', 5)
  const grid = exact(world.profileGrid, ['stepMeters', 'pointCount', ...arrayKeys], 'world grid')
  const count = integer(grid.pointCount, 'world pointCount', 2)
  const step = finite(grid.stepMeters, 'world stepMeters', 0.1)
  if (Math.abs((count - 1) * step - total) > 1e-6) throw new Error('Invalid world grid')
  for (const key of arrayKeys) {
    const array = grid[key]
    if (!Array.isArray(array) || array.length !== count) throw new Error(`Invalid world ${key} length`)
    const limit = key === 'gradePercent' ? 35 : key === 'curvature' ? 0.5 : Infinity
    for (const n of array) finite(n, key, -limit, limit)
  }
  return value as CanonicalWorldDefinition
}

function normalizeBiome(raw?: string): BiomeTheme {
  if (raw === 'alpine' || raw === 'shore' || raw === 'pine') return raw
  return 'pine'
}

type DemoSceneRecord = Readonly<{
  entry: MobileWorldCatalogEntry
  segment: OpenPackSegmentData
  world: CanonicalWorldDefinition
  aliases: readonly string[]
}>

function buildWorldFromDemoSegment(
  worldId: string,
  name: string,
  segment: OpenPackSegmentData,
  packDigest: string
): CanonicalWorldDefinition {
  const totalWorldMeters = segment.trackBounds.totalTrackMeters
  const contentHash =
    typeof segment.contentHash === 'string' && hashPattern.test(segment.contentHash)
      ? segment.contentHash
      : hashPattern.test(packDigest)
        ? packDigest
        : 'sha256:' + '0'.repeat(64)

  return {
    schemaVersion: 1,
    id: worldId,
    revision: Math.max(1, Math.trunc(segment.revision || 1)),
    name,
    geoAnchor: {
      originLatDeg: 0,
      originLonDeg: 0,
      originAltitudeMeters: segment.geoAnchor?.originAltitudeMeters ?? 300
    },
    landmarks: {
      startWorldMeters: segment.trackBounds.segmentStartMeters,
      finishWorldMeters: segment.trackBounds.segmentEndMeters,
      totalWorldMeters
    },
    profileGrid: segment.profileGrid,
    contentHash
  }
}

function buildDemoSceneRecords(packs: readonly OpenPackIndexEntry[]): DemoSceneRecord[] {
  const records: DemoSceneRecord[] = []
  for (const pack of packs) {
    if (pack.manifest?.type !== 'scene') continue
    const segment = pack.segment
    if (!segment || !segment.profileGrid || !segment.trackBounds) continue
    const worldId = pack.segmentId || segment.id
    if (!worldId || !idPattern.test(worldId)) continue
    const name = pack.manifest.name['zh-CN'] || pack.manifest.name.en || segment.name || worldId
    const biomeTheme = normalizeBiome(segment.biomeTheme)
    const entry: MobileWorldCatalogEntry = Object.freeze({
      worldId,
      name,
      biomeTheme,
      role: records.length === 0 ? 'benchmark' : 'smoke',
      startLandmarkKey: 'startWorldMeters',
      finishLandmarkKey: 'finishWorldMeters',
      packId: pack.manifest.id,
      packPath: pack.path,
      packDigest: pack.digest
    })
    const world = buildWorldFromDemoSegment(worldId, name, segment, pack.digest)
    const aliases = new Set<string>([worldId, segment.id, pack.manifest.id])
    const entryWorldId = (pack.entry?.world as { id?: string } | undefined)?.id
    if (entryWorldId) aliases.add(entryWorldId)
    records.push({
      entry,
      segment,
      world,
      aliases: Array.from(aliases)
    })
  }
  return records
}

const demoRecords = buildDemoSceneRecords(openPacksIndex.packs)

export const MOBILE_WORLD_CATALOG: readonly MobileWorldCatalogEntry[] = Object.freeze(
  demoRecords.map(r => r.entry)
)

const recordById = new Map<string, DemoSceneRecord>()
for (const record of demoRecords) {
  for (const alias of record.aliases) {
    recordById.set(alias, record)
  }
}

export const AVAILABLE_MOBILE_WORLDS: readonly MobileWorldSummary[] = Object.freeze(
  MOBILE_WORLD_CATALOG.map(({ worldId, name, biomeTheme, role }) =>
    Object.freeze({ worldId, name, biomeTheme, role })
  )
)

export function createMobileRouteResolver({ route, pairedRoute }: LoadedMobileWorld) {
  return (id?: string) => {
    if (pairedRoute && id === pairedRoute.routeId) return pairedRoute
    return route
  }
}

export function buildRoutesFromWorld(
  world: CanonicalWorldDefinition,
  entry: MobileWorldCatalogEntry
): { route: SceneRoute & { closedLoop: false }; pairedRoute?: SceneRoute & { closedLoop: false } } {
  const totalTrackMeters = world.landmarks.totalWorldMeters
  const forwardStart = world.landmarks[entry.startLandmarkKey] ?? 0
  const forwardEnd = world.landmarks[entry.finishLandmarkKey] ?? totalTrackMeters
  const syntheticSegment: CanonicalSegmentDefinition = {
    schemaVersion: 2,
    id: world.id,
    revision: world.revision,
    name: world.name,
    nameSortKey: world.id,
    region: 'open-demo',
    description: world.name,
    biomeTheme: entry.biomeTheme as BiomeTheme,
    provenance: { source: 'BUILT_IN', sourceId: world.id, author: 'CycleStop Open Contributors' },
    geoAnchor: { ...world.geoAnchor, hasRealGeoPath: false },
    trackBounds: {
      totalTrackMeters,
      segmentStartMeters: forwardStart,
      segmentEndMeters: forwardEnd
    },
    metrics: {
      distanceMeters: Math.max(0, forwardEnd - forwardStart),
      totalAscentMeters: 0,
      totalDescentMeters: 0,
      avgGradePercent: 0,
      maxGradePercent: 0,
      climbCategory: 'ROLLING',
      catalogRank: 1
    },
    profileGrid: world.profileGrid,
    sectors: []
  }
  return { route: fromCanonicalSegment(syntheticSegment) }
}

export function getMobileWorldEntry(worldId: string): MobileWorldCatalogEntry | undefined {
  return recordById.get(worldId)?.entry
}

export function listMobileWorldIds(): string[] {
  return MOBILE_WORLD_CATALOG.map(entry => entry.worldId)
}

export class MobileWorldCatalog {
  private readonly cache = new Map<string, LoadedMobileWorld>()

  list(): readonly MobileWorldSummary[] {
    return AVAILABLE_MOBILE_WORLDS
  }

  has(worldId: string): boolean {
    return recordById.has(worldId)
  }

  async load(worldId: string): Promise<LoadedMobileWorld> {
    if (!idPattern.test(worldId) || worldId.includes('..')) {
      throw new Error(`Invalid world id: ${worldId}`)
    }
    const record = recordById.get(worldId)
    if (!record) {
      throw new Error(`Unknown demo world id: ${worldId}`)
    }
    const canonicalId = record.entry.worldId
    const cached = this.cache.get(canonicalId)
    if (cached) return cached

    const world = validateMobileWorld(record.world)
    const route = fromCanonicalSegment(record.segment)
    const result: LoadedMobileWorld = Object.freeze({
      entry: record.entry,
      world,
      route
    })
    this.cache.set(canonicalId, result)
    return result
  }
}
