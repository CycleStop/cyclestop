import { buildIdentity, productKey } from '../shared/buildIdentity'
import { arrayKeys, canonicalize, exact, finite, hashPattern, hashResource, idPattern, integer, text } from './canonicalRouteResource'
import { readdir, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type {
  CanonicalSegmentDefinition, CatalogSegment, SegmentCatalogQuery, SegmentDistanceBucket, SegmentSort
} from '../shared/segmentContracts'

const categories = new Set(['HC', 'CAT_1', 'CAT_2', 'CAT_3', 'CAT_4', 'ROLLING'])
const themes = new Set(['alpine', 'pine', 'shore'])
function validateSegmentCore(
  value: unknown,
  options: { allowOpenPackProvenance: boolean; requirePositionlessGeo?: boolean }
): CatalogSegment {
  const v = exact(value, ['schemaVersion', 'id', 'revision', 'name', 'nameSortKey', 'region', 'description',
    'biomeTheme', 'provenance', 'geoAnchor', 'trackBounds', 'metrics', 'profileGrid', 'sectors', 'contentHash',
    ...(value && typeof value === 'object' && Object.hasOwn(value, 'worldBinding') ? ['worldBinding'] : [])], 'segment')
  if (v.schemaVersion !== 2) throw new Error('Invalid schemaVersion')
  const id = text(v.id, 'id')
  if (!idPattern.test(id)) throw new Error('Invalid id')
  const revision = integer(v.revision, 'revision', 1)
  for (const key of ['name', 'nameSortKey', 'region', 'description']) text(v[key], key)
  if (!themes.has(text(v.biomeTheme, 'biomeTheme'))) throw new Error('Invalid biomeTheme')
  const p = exact(v.provenance, ['source', 'author', 'sourceId'], 'provenance')
  if (!options.allowOpenPackProvenance) {
    if (p.source !== 'BUILT_IN' || p.author !== (buildIdentity?.productName ?? 'CycleStop') || p.sourceId !== `${productKey}:${id}:r${revision}`) {
      throw new Error('Invalid built-in provenance')
    }
  } else {
    text(p.source, 'provenance.source')
    text(p.author, 'provenance.author')
    text(p.sourceId, 'provenance.sourceId')
  }

  const geo = exact(v.geoAnchor, ['originLatDeg', 'originLonDeg', 'originAltitudeMeters', 'hasRealGeoPath'], 'geoAnchor')
  finite(geo.originLatDeg, 'originLatDeg', -85, 85)
  finite(geo.originLonDeg, 'originLonDeg', -180, 180)
  finite(geo.originAltitudeMeters, 'originAltitudeMeters')
  if (typeof geo.hasRealGeoPath !== 'boolean') throw new Error('Invalid hasRealGeoPath')
  if (options.requirePositionlessGeo && geo.hasRealGeoPath !== false) {
    throw new Error('Open pack segment must not carry real geo path')
  }

  const m = exact(v.metrics, ['distanceMeters', 'totalAscentMeters', 'totalDescentMeters', 'avgGradePercent',
    'maxGradePercent', 'climbCategory', 'catalogRank'], 'metrics')
  const distance = integer(m.distanceMeters, 'distanceMeters', 5)
  if (distance % 5 !== 0) throw new Error('Core distance must align to the grid')
  integer(m.totalAscentMeters, 'totalAscentMeters', 0, 65534)
  integer(m.totalDescentMeters, 'totalDescentMeters', 0, 65534)
  integer(m.catalogRank, 'catalogRank')
  finite(m.avgGradePercent, 'avgGradePercent', -25, 25)
  finite(m.maxGradePercent, 'maxGradePercent', -25, 25)
  if (!categories.has(text(m.climbCategory, 'climbCategory'))) throw new Error('Invalid climbCategory')

  const b = exact(v.trackBounds, ['totalTrackMeters', 'segmentStartMeters', 'segmentEndMeters'], 'trackBounds')
  const g = exact(v.profileGrid, ['stepMeters', 'pointCount', ...arrayKeys], 'profileGrid')
  const count = integer(g.pointCount, 'pointCount', 101)
  const end = 200 + distance
  const total = integer(b.totalTrackMeters, 'totalTrackMeters', end + 300)
  if (g.stepMeters !== 5 || b.segmentStartMeters !== 200 || b.segmentEndMeters !== end ||
      total !== (count - 1) * 5) {
    throw new Error('Invalid grid/trackBounds')
  }
  if (Object.hasOwn(v, 'worldBinding')) {
    const binding = exact(v.worldBinding, ['worldId', 'direction', 'leadInWorldMeters',
      'startWorldMeters', 'endWorldMeters'], 'worldBinding')
    const [lead, start, finish] = ['leadInWorldMeters', 'startWorldMeters', 'endWorldMeters']
      .map(key => integer(binding[key], key))
    const dir = binding.direction
    if (!idPattern.test(text(binding.worldId, 'worldId')) || (dir !== 1 && dir !== -1) ||
        [lead, start, finish].some(m => m % 5 !== 0) || dir * (start - lead) !== 200 ||
        dir * (finish - lead) !== end || lead + dir * total < 0 || !Number.isSafeInteger(lead + dir * total)) {
      throw new Error('Invalid worldBinding')
    }
  }
  for (const key of arrayKeys) {
    const a = g[key]
    if (!Array.isArray(a) || a.length !== count) throw new Error(`Invalid ${key} length`)
    const limit = key === 'gradePercent' ? 25 : key === 'curvature' ? 0.167 : Infinity
    for (const n of a) finite(n, key, -limit, limit)
  }

  const ids = new Set<string>()
  let next = 200
  if (!Array.isArray(v.sectors) || !v.sectors.length) throw new Error('Missing sectors')
  for (const [index, value] of v.sectors.entries()) {
    const s = exact(value, ['id', 'index', 'name', 'startMeters', 'endMeters', 'distanceMeters',
      'elevationGainMeters', 'avgGradePercent', 'maxGradePercent'], 'sector')
    const id = text(s.id, 'sector id')
    text(s.name, 'sector name')
    const finish = finite(s.endMeters, 'sector endMeters', next, end)
    if (s.index !== index || s.startMeters !== next || finish <= next || ids.has(id) ||
        Math.abs(finite(s.distanceMeters, 'sector distanceMeters', Number.MIN_VALUE) - (finish - next)) > 1e-7) {
      throw new Error('Invalid sector continuity or identity')
    }
    finite(s.elevationGainMeters, 'sector elevationGainMeters', 0)
    finite(s.avgGradePercent, 'sector avgGradePercent', -25, 25)
    finite(s.maxGradePercent, 'sector maxGradePercent', -25, 25)
    ids.add(id)
    next = finish
  }
  if (next !== end) throw new Error('Invalid sector coverage')

  const { contentHash, ...payload } = v
  const actual = hashResource(payload)
  if (typeof contentHash !== 'string' || !hashPattern.test(contentHash) || contentHash !== actual) {
    throw new Error('Segment contentHash mismatch')
  }
  return { ...(payload as CanonicalSegmentDefinition), contentHash }
}

export function validateBuiltInSegment(value: unknown): CatalogSegment {
  return validateSegmentCore(value, { allowOpenPackProvenance: false })
}

export function validateOpenPackSegment(value: unknown): CatalogSegment {
  return validateSegmentCore(value, { allowOpenPackProvenance: true, requirePositionlessGeo: true })
}

export function resolveSegmentDirectory(options: {
  isPackaged: boolean
  appPath: string
  resourcesPath: string
}): string {
  return options.isPackaged ? resolve(options.resourcesPath, 'segments') : resolve(options.appPath, 'resources/segments')
}

export function segmentDistanceBucket(distance: number): SegmentDistanceBucket {
  return distance <= 3000 ? 'LE_3_KM' : distance <= 8000 ? 'GT_3_LE_8_KM' : 'GT_8_KM'
}

type Comparator = (a: CatalogSegment, b: CatalogSegment) => number
const byName: Comparator = (a, b) => a.nameSortKey.localeCompare(b.nameSortKey, 'zh-CN')
const sorters: Record<SegmentSort, Comparator> = {
  DEFAULT: (a, b) => a.metrics.catalogRank - b.metrics.catalogRank,
  DISTANCE_ASC: (a, b) => a.metrics.distanceMeters - b.metrics.distanceMeters,
  ASCENT_DESC: (a, b) => b.metrics.totalAscentMeters - a.metrics.totalAscentMeters,
  GRADE_DESC: (a, b) => b.metrics.avgGradePercent - a.metrics.avgGradePercent,
  NAME_ASC: byName
}

export class SegmentCatalogService {
  private constructor(private readonly segments: CatalogSegment[]) {}

  static fromSegments(segments: readonly CatalogSegment[]): SegmentCatalogService {
    if (new Set(segments.map(s => s.id)).size !== segments.length) throw new Error('Duplicate segment id')
    return new SegmentCatalogService(structuredClone([...segments]))
  }

  static async load(directory: string): Promise<SegmentCatalogService> {
    const names = (await readdir(directory)).filter(name => name.endsWith('.json')).sort()
    if (!names.length) throw new Error('Built-in segment catalog is empty')
    const segments = await Promise.all(names.map(async name => {
      try {
        const bytes = await readFile(join(directory, name))
        const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
        const segment = validateBuiltInSegment(value)
        if (!bytes.equals(Buffer.from(canonicalize(value), 'utf8'))) throw new Error('Not canonical JCS')
        return segment
      } catch (error) {
        throw new Error(`${name}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }))
    if (new Set(segments.map(s => s.id)).size !== segments.length) throw new Error('Duplicate segment id')
    return new SegmentCatalogService(segments)
  }

  /**
   * Loads validated non-geo v2 segments generated into `open-packs/segments/`.
   */
  static async loadOpenPackSegments(directory: string): Promise<CatalogSegment[]> {
    let entries: string[]
    try {
      entries = (await readdir(directory)).filter(name => name.endsWith('.json')).sort()
    } catch {
      return []
    }
    const segments: CatalogSegment[] = []
    const seenIds = new Set<string>()
    for (const name of entries) {
      const bytes = await readFile(join(directory, name))
      const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
      const segment = validateOpenPackSegment(value)
      if (!bytes.equals(Buffer.from(canonicalize(value), 'utf8'))) {
        throw new Error(`${name}: Not canonical JCS`)
      }
      if (seenIds.has(segment.id)) {
        throw new Error(`Duplicate open-pack segment id: ${segment.id}`)
      }
      seenIds.add(segment.id)
      segments.push(segment)
    }
    return segments
  }

  /**
   * Loads segments for the active pack mode:
   * - `demo`: loads ONLY verified open-pack segments from `OpenPacksHostService`
   *   (zero reliance on private 11-world files or bare unverified `segments/` scans)
   * - `official`: preserves all official world-bound segments (11 worlds / 21 bindings)
   *   and uses verified open-pack segments as authoritative for non-world-bound `csp-synth-*`
   */
  static async loadWithOpenPacks(options: {
    readonly officialDirectory: string
    readonly openPackSegments?: readonly CatalogSegment[]
    readonly packMode: 'demo' | 'official'
    readonly openPackAuthoritative?: boolean
  }): Promise<SegmentCatalogService> {
    return loadSegmentCatalogWithOpenPacks(options)
  }

  query(filter: SegmentCatalogQuery = {}): CatalogSegment[] {
    const search = filter.search?.trim().toLocaleLowerCase('zh-CN')
    const sort = sorters[filter.sort ?? 'DEFAULT']
    return structuredClone(this.segments.filter(s =>
      (!search || `${s.name} ${s.region} ${s.description}`.toLocaleLowerCase('zh-CN').includes(search)) &&
      (!filter.climbCategory || filter.climbCategory === s.metrics.climbCategory) &&
      (!filter.distanceBucket || filter.distanceBucket === segmentDistanceBucket(s.metrics.distanceMeters))
    ).sort((a, b) => sort(a, b) || byName(a, b) || a.id.localeCompare(b.id)))
  }

  findPairedReverseSegment(segment: CatalogSegment): CatalogSegment | null {
    const binding = segment.worldBinding
    if (!binding) return null
    const total = segment.trackBounds.totalTrackMeters
    const paired = this.segments.find(candidate => {
      const reverse = candidate.worldBinding
      return reverse?.worldId === binding.worldId && reverse.direction === -binding.direction &&
        reverse.leadInWorldMeters === binding.leadInWorldMeters + binding.direction * total &&
        candidate.trackBounds.totalTrackMeters === total &&
        total - 60 >= Math.max(segment.trackBounds.segmentEndMeters, candidate.trackBounds.segmentEndMeters) + 100
    })
    return paired ? structuredClone(paired) : null
  }

  get(id: string): CatalogSegment | null {
    const found = this.segments.find(s => s.id === id)
    return found ? structuredClone(found) : null
  }
}

export async function loadSegmentCatalogWithOpenPacks(options: {
  readonly officialDirectory: string
  readonly openPackSegments?: readonly CatalogSegment[]
  readonly packMode: 'demo' | 'official'
  readonly openPackAuthoritative?: boolean
  readonly loadOfficial?: (directory: string) => Promise<SegmentCatalogService>
}): Promise<SegmentCatalogService> {
  // ONLY accept segments already verified by OpenPacksHostService -> PackLoader -> SceneRegistry.
  // Never scan bare `open-packs/segments/*.json` directly (which could resurrect rejected/corrupt packs).
  const dedupVerifiedOpenPacks: CatalogSegment[] = []
  const seenOpen = new Set<string>()
  for (const seg of options.openPackSegments ?? []) {
    const validated = validateOpenPackSegment(seg)
    if (!seenOpen.has(validated.id)) {
      seenOpen.add(validated.id)
      dedupVerifiedOpenPacks.push(validated)
    }
  }

  if (options.packMode === 'demo') {
    return SegmentCatalogService.fromSegments(dedupVerifiedOpenPacks)
  }

  const official = await (options.loadOfficial ?? SegmentCatalogService.load)(options.officialDirectory)
  const officialSegments = official.query()
  const openPackAuthoritative = options.openPackAuthoritative ?? true

  // Preserve all official world-bound segments (11 worlds / 21 bindings) untouched and non-overridable.
  // When OpenPacksHostService is authoritative, legacy non-world-bound `csp-synth-*` copies in
  // `resources/segments/` must NEVER override verified open-pack segments or resurrect deleted/corrupt ones.
  const keptOfficial = officialSegments.filter(seg => {
    if (!openPackAuthoritative) return true
    if (seg.worldBinding) return true
    return !seg.id.startsWith('csp-synth-')
  })

  const officialIds = new Set(keptOfficial.map(s => s.id))
  const merged = [...keptOfficial]
  for (const seg of dedupVerifiedOpenPacks) {
    if (!officialIds.has(seg.id)) {
      officialIds.add(seg.id)
      merged.push(seg)
    }
  }
  return SegmentCatalogService.fromSegments(merged)
}
