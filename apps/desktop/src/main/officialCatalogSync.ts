import { normalizeLoad, normalizeWorkout } from './WorkoutWire'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { WORKOUT_FOCUSES, WORKOUT_KINDS } from '../shared/contracts'
import type {
  CatalogPlazaProjection,
  CatalogStatus,
  CatalogWorkout,
  PlazaSectionMembership,
  RecommendedTrainerMode,
  WorkoutStructureProfile
} from '../shared/contracts'
import { AccountHintClearError } from './accountHintStore'
import { CatalogService, durationBucket, validateWorkout } from './catalogService'
import { validatePlatformOrigin } from './externalLinks'
import type { IdentityService } from './identityService'
import { isIsoDate, object, readLocalJson, writeLocalJson } from './localJson'

const PATH = '/platform/api/v1/workouts/official'
const INDEX_BYTES = 2 * 1024 * 1024
const DETAIL_BYTES = 128 * 1024
const hashPattern = /^sha256:[a-f0-9]{64}$/
const idPattern = /^[A-Za-z0-9_-]{1,256}$/
const isText = (s: unknown): s is string => typeof s === 'string' && !!s.trim() && !/[\uD800-\uDFFF]/u.test(s)
const isInteger = (n: unknown, min: number): n is number => Number.isSafeInteger(n) && (n as number) >= min
const isNumber = (n: unknown, min: number): n is number => typeof n === 'number' && Number.isFinite(n) && n >= min
const etag = (s: unknown): string | null =>
  typeof s === 'string' && /^(?:W\/)?"[\x21\x23-\x7e]{1,256}"$/.test(s) ? s : null

type Summary = ReturnType<typeof parseItem>
type Verified = { item: Summary; canonicalPayload: string; workout: CatalogWorkout }
type Snapshot = {
  catalogVersion: string; etag: string | null; origin: string; syncedAt: string; lastCheckedAt: string; entries: Verified[]
}
type Identity = Pick<IdentityService, 'snapshot' | 'withAuthorization' | 'check' | 'invalidateOnlineSession' | 'platformAccessDenied' | 'subscribe'>

class CatalogError extends Error {}

const GOLDEN_TIERS = new Set(['V1', 'V2', 'V3', 'V4', 'V5'] as const)
const STRUCTURE_PROFILES = new Set<WorkoutStructureProfile>([
  'STEADY',
  'INTERVALS',
  'OVER_UNDER',
  'MICRO_INTERVALS',
  'SURGE_ATTACK',
  'RAMP_STEP',
  'FREE_RIDE_MIXED'
])

function parseOptionalProjection(rawInput: Record<string, unknown>): CatalogPlazaProjection | undefined {
  const v = object(rawInput.plazaProjection) ?? rawInput
  const projection: CatalogPlazaProjection = {}
  let hasAny = false

  if (typeof v.primarySectionId === 'string' && idPattern.test(v.primarySectionId)) {
    projection.primarySectionId = v.primarySectionId
    hasAny = true
  }
  if (Array.isArray(v.sections)) {
    const sections: PlazaSectionMembership[] = []
    for (const raw of v.sections) {
      if (typeof raw === 'string' && idPattern.test(raw)) {
        sections.push({ sectionId: raw })
      } else {
        const entry = object(raw)
        const secId = typeof entry?.sectionId === 'string' ? entry.sectionId : typeof entry?.s === 'string' ? entry.s : null
        if (secId && idPattern.test(secId)) {
          const item: PlazaSectionMembership = { sectionId: secId }
          if (typeof entry?.isPrimary === 'boolean') item.isPrimary = entry.isPrimary
          else if (typeof entry?.p === 'boolean') item.isPrimary = entry.p
          if (typeof entry?.sortOrder === 'number' && Number.isSafeInteger(entry.sortOrder)) item.sortOrder = entry.sortOrder
          else if (typeof entry?.o === 'number' && Number.isSafeInteger(entry.o)) item.sortOrder = entry.o
          sections.push(item)
        }
      }
    }
    if (sections.length > 0) {
      projection.sections = sections
      hasAny = true
    }
  }
  if (v.goldenTier === null) {
    projection.goldenTier = null
    hasAny = true
  } else if (typeof v.goldenTier === 'string' && GOLDEN_TIERS.has(v.goldenTier.toUpperCase() as 'V1' | 'V2' | 'V3' | 'V4' | 'V5')) {
    projection.goldenTier = v.goldenTier.toUpperCase() as 'V1' | 'V2' | 'V3' | 'V4' | 'V5'
    hasAny = true
  } else if (typeof v.goldenTier === 'number' && Number.isSafeInteger(v.goldenTier) && v.goldenTier >= 1 && v.goldenTier <= 5) {
    projection.goldenTier = `V${v.goldenTier}` as 'V1' | 'V2' | 'V3' | 'V4' | 'V5'
    hasAny = true
  }
  if (v.groupLabel === null) {
    projection.groupLabel = null
    hasAny = true
  } else if (isText(v.groupLabel) && v.groupLabel.length <= 128) {
    projection.groupLabel = v.groupLabel
    hasAny = true
  }
  if (v.catalogLifecycle === null) {
    projection.catalogLifecycle = null
    hasAny = true
  } else if (isText(v.catalogLifecycle) && v.catalogLifecycle.length <= 64) {
    projection.catalogLifecycle = v.catalogLifecycle
    hasAny = true
  }
  if (typeof v.recommendedTrainerMode === 'string') {
    const norm = v.recommendedTrainerMode.toLowerCase()
    const mapped: RecommendedTrainerMode | null =
      norm === 'erg' ? 'erg'
        : norm === 'resistance' || norm === 'free_ride' ? 'resistance'
          : norm === 'either' ? 'either'
            : null
    if (mapped) {
      projection.recommendedTrainerMode = mapped
      hasAny = true
    }
  }
  if (Array.isArray(v.collections)) {
    const collections = v.collections.filter((c): c is string => typeof c === 'string' && idPattern.test(c))
    if (collections.length > 0) {
      projection.collections = Array.from(new Set(collections))
      hasAny = true
    }
  }
  if (typeof v.difficultyLevel === 'number' && Number.isSafeInteger(v.difficultyLevel) && v.difficultyLevel >= 1 && v.difficultyLevel <= 5) {
    projection.difficultyLevel = v.difficultyLevel as 1 | 2 | 3 | 4 | 5
    hasAny = true
  }
  if (typeof v.structureProfile === 'string' && STRUCTURE_PROFILES.has(v.structureProfile.toUpperCase() as WorkoutStructureProfile)) {
    projection.structureProfile = v.structureProfile.toUpperCase() as WorkoutStructureProfile
    hasAny = true
  }
  if (isText(v.coreStructure) && v.coreStructure.length <= 64) {
    projection.coreStructure = v.coreStructure
    hasAny = true
  }

  return hasAny ? projection : undefined
}

function parseItem(input: unknown) {
  const v = normalizeLoad(input)
  if (!v || typeof v.workoutId !== 'string' || !idPattern.test(v.workoutId)
    || !isInteger(v.revision, 1) || typeof v.contentHash !== 'string' || !hashPattern.test(v.contentHash)
    || !isText(v.name) || !isText(v.nameSortKey) || !isText(v.keyStructure) || !isText(v.description)
    || !WORKOUT_KINDS.some(kind => kind === v.kind)
    || !Array.isArray(v.workoutFocus) || !v.workoutFocus.length || new Set(v.workoutFocus).size !== v.workoutFocus.length
    || !v.workoutFocus.every(focus => WORKOUT_FOCUSES.includes(focus))
    || !isNumber(v.durationSeconds, Number.MIN_VALUE) || v.durationBucket !== durationBucket(v.durationSeconds)
    || !isInteger(v.stepCount, 1) || !isNumber(v.trainingLoad, 0) || !isNumber(v.intensityFactor, 0)
    || !isInteger(v.catalogRank, 0) || !isIsoDate(v.updatedAt)) throw new CatalogError('INVALID_CATALOG_INDEX')
  const plazaProjection = parseOptionalProjection(v)
  return {
    workoutId: v.workoutId, revision: v.revision, contentHash: v.contentHash, name: v.name,
    nameSortKey: v.nameSortKey, keyStructure: v.keyStructure, description: v.description, kind: v.kind,
    workoutFocus: [...v.workoutFocus], durationSeconds: v.durationSeconds, durationBucket: v.durationBucket,
    stepCount: v.stepCount, trainingLoad: v.trainingLoad, intensityFactor: v.intensityFactor, catalogRank: v.catalogRank, updatedAt: v.updatedAt,
    ...(plazaProjection ? { plazaProjection } : {})
  }
}

// RFC 8785. Sort UTF-16 keys explicitly, even for numeric property names.
function canonicalize(value: unknown): string {
  if (typeof value === 'number' && !Number.isFinite(value)) throw new CatalogError('INVALID_CANONICAL_PAYLOAD')
  if (typeof value === 'string' && /[\uD800-\uDFFF]/u.test(value)) throw new CatalogError('INVALID_CANONICAL_PAYLOAD')
  if (Array.isArray(value)) return '[' + value.map(canonicalize).join(',') + ']'
  const obj = object(value)
  if (obj) return '{' + Object.keys(obj).sort().map(key => canonicalize(key) + ':' + canonicalize(obj[key])).join(',') + '}'
  return JSON.stringify(value)
}

function verify(item: Summary, canonicalPayload: unknown): Verified {
  if (typeof canonicalPayload !== 'string' || Buffer.byteLength(canonicalPayload) > DETAIL_BYTES
    || 'sha256:' + createHash('sha256').update(canonicalPayload, 'utf8').digest('hex') !== item.contentHash) {
    throw new CatalogError('CATALOG_HASH_MISMATCH')
  }
  try {
    const parsed: unknown = JSON.parse(canonicalPayload)
    if (canonicalize(parsed) !== canonicalPayload) throw new Error()
    const workout = validateWorkout(normalizeWorkout(parsed), 'CLOUD_OFFICIAL')
    if (workout.id !== item.workoutId || workout.revision !== item.revision
      || workout.name !== item.name || workout.description !== item.description || workout.keyStructure !== item.keyStructure
      || workout.classification.kind !== item.kind || workout.classification.catalogRank !== item.catalogRank
      || workout.classification.workoutFocus.length !== item.workoutFocus.length
      || !workout.classification.workoutFocus.every(focus => item.workoutFocus.includes(focus))
      || workout.metrics.durationSeconds !== item.durationSeconds || workout.metrics.stepCount !== item.stepCount
      || workout.metrics.trainingLoad !== item.trainingLoad || workout.metrics.intensityFactor !== item.intensityFactor) throw new Error()
    return {
      item,
      canonicalPayload,
      workout: {
        ...workout,
        contentHash: item.contentHash,
        ...(item.plazaProjection ? { plazaProjection: item.plazaProjection } : {})
      }
    }
  } catch { throw new CatalogError('INVALID_CANONICAL_PAYLOAD') }
}

function nonEmptyUnique<T>(entries: T[], id: (entry: T) => string): T[] {
  if (!entries.length) throw new CatalogError('EMPTY_OFFICIAL_CATALOG')
  if (new Set(entries.map(id)).size !== entries.length) throw new CatalogError('DUPLICATE_WORKOUT_ID')
  return entries
}

function version(value: unknown): value is string {
  return isText(value) && value.length <= 256
}

async function readBounded(response: Response, limit: number): Promise<unknown> {
  if (Number(response.headers.get('content-length')) > limit) {
    void response.body?.cancel().catch(() => {})
    throw new CatalogError('CATALOG_RESPONSE_TOO_LARGE')
  }
  const reader = response.body?.getReader()
  if (!reader) throw new CatalogError('INVALID_CATALOG_RESPONSE')
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) throw new CatalogError('CATALOG_RESPONSE_TOO_LARGE')
      chunks.push(value)
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size)))
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof TypeError) throw new CatalogError('INVALID_CATALOG_RESPONSE')
    throw error
  } finally {
    void reader.cancel().catch(() => {})
  }
}

export class RemoteOfficialCatalogAdapter {
  private readonly path: string
  private current: Snapshot | null = null
  private identity: Identity | null = null
  private origin: URL | null = null
  private unsubscribe?: () => void
  private pending: { epoch: number; work: Promise<CatalogStatus> } | null = null
  private lastSyncStatus: CatalogStatus['lastSyncStatus'] = 'idle'
  private lastSyncError: string | null = null
  private lastCheckedAt: string | null = null

  constructor(private readonly options: {
    userData: string; catalog: CatalogService; fetch?: typeof fetch
    publish(channel: 'catalog:updated' | 'catalog:status', value: CatalogStatus): void
    diagnostic?(code: string): void
  }) {
    this.path = join(options.userData, 'catalog-cache', 'official', 'active.json')
  }

  async restore() {
    const value = object(await readLocalJson(this.path))
    if (!value || value.version !== 1 || !version(value.catalogVersion) || !Array.isArray(value.entries)
      || !isIsoDate(value.syncedAt) || !isIsoDate(value.lastCheckedAt) || typeof value.origin !== 'string') return
    try {
      const origin = validatePlatformOrigin(value.origin, true).origin
      const entries = nonEmptyUnique(value.entries.map(entry => {
        const row = object(entry)
        return verify(parseItem(row?.item), row?.canonicalPayload)
      }), entry => entry.item.workoutId)
      this.activate({ catalogVersion: value.catalogVersion, etag: etag(value.etag), origin,
        syncedAt: value.syncedAt, lastCheckedAt: value.lastCheckedAt, entries })
    } catch { this.diagnostic('INVALID_OFFICIAL_CACHE') }
  }

  connect(identity: Identity, coreOrigin: string, allowLoopback: boolean) {
    this.origin = validatePlatformOrigin(coreOrigin, allowLoopback)
    this.identity = identity
    let readyEpoch: number | undefined
    this.unsubscribe = identity.subscribe(state => {
      const next = state.status === 'ready' ? state.epoch : undefined
      if (readyEpoch === next) return
      readyEpoch = next
      if (next !== undefined) void this.refresh()
      else this.options.publish('catalog:status', this.status())
    })
  }

  disconnect() {
    this.unsubscribe?.()
    this.identity = null
  }

  status(): CatalogStatus {
    return { ...this.options.catalog.activeMetadata(), lastCheckedAt: this.lastCheckedAt,
      lastSyncStatus: this.lastSyncStatus, lastSyncError: this.lastSyncError,
      canSync: this.identity?.snapshot().status === 'ready' }
  }

  refresh(): Promise<CatalogStatus> {
    const state = this.identity?.snapshot()
    if (!state || state.status !== 'ready') return Promise.resolve(this.status())
    if (this.pending?.epoch === state.epoch) return this.pending.work
    if (this.pending) return this.pending.work.then(() => this.refresh())
    const work = Promise.resolve().then(() => this.sync(state.epoch)).finally(() => { this.pending = null })
    this.pending = { epoch: state.epoch, work }
    return work
  }

  private activate(snapshot: Snapshot) {
    this.options.catalog.activateVerifiedOfficial(snapshot.entries.map(entry => entry.workout),
      new Map(snapshot.entries.map(({ item }) => [item.workoutId, item.nameSortKey])), snapshot.catalogVersion, snapshot.syncedAt)
    this.current = snapshot
    this.lastCheckedAt = snapshot.lastCheckedAt
  }

  private diagnostic(code: string) {
    if (this.options.diagnostic) this.options.diagnostic(code)
    else console.warn('OFFICIAL_CATALOG_SYNC', code)
  }

  private async sync(epoch: number): Promise<CatalogStatus> {
    const identity = this.identity
    const origin = this.origin
    const assertCurrent = () => {
      const state = identity?.snapshot()
      if (!identity || identity !== this.identity || state?.status !== 'ready' || state.epoch !== epoch) {
        throw new CatalogError('IDENTITY_CHANGED')
      }
    }
    if (!identity || !origin) return this.status()
    this.lastSyncStatus = 'syncing'
    this.lastSyncError = null
    this.options.publish('catalog:status', this.status())
    const prior = this.current
    const conditional = prior?.origin === origin.origin ? prior.etag : null
    let retried = false
    const request = async (id?: string) => {
      const send = () => identity.withAuthorization(async (authorization, authorized) => {
        assertCurrent()
        if (authorized.epoch !== epoch) throw new CatalogError('IDENTITY_CHANGED')
        const response = await (this.options.fetch ?? fetch)(new URL(id ? PATH + '/' + encodeURIComponent(id) : PATH, origin).href, {
          method: 'GET', redirect: 'error', signal: AbortSignal.timeout(id ? 10_000 : 8_000),
          headers: { authorization, accept: 'application/json', ...(!id && conditional ? { 'If-None-Match': conditional } : {}) }
        })
        if (!response.ok || response.redirected) {
          void response.body?.cancel().catch(() => {})
          if (response.redirected || (response.status >= 300 && response.status < 400 && response.status !== 304)) {
            throw new CatalogError('PLATFORM_REDIRECT_REFUSED')
          }
          return { status: response.status, etag: null, payload: null }
        }
        if (response.status !== 200) {
          void response.body?.cancel().catch(() => {})
          throw new CatalogError('INVALID_CATALOG_RESPONSE')
        }
        return { status: response.status, etag: etag(response.headers.get('etag')),
          payload: await readBounded(response, id ? DETAIL_BYTES : INDEX_BYTES) }
      })
      let response = await send()
      if (response.status === 401 && !retried) {
        assertCurrent()
        retried = true
        await identity.check(true)
        assertCurrent()
        response = await send()
      }
      assertCurrent()
      if (response.status === 401) {
        identity.invalidateOnlineSession(epoch)
        throw new CatalogError('CATALOG_UNAUTHORIZED')
      }
      if (response.status === 403) {
        try { identity.platformAccessDenied(epoch) } catch (error) {
          if (!(error instanceof AccountHintClearError)) throw error
          this.diagnostic(error.code)
        }
        throw new CatalogError('PLATFORM_ACCESS_DENIED')
      }
      if (response.status !== 200 && (id || response.status !== 304 || !conditional)) {
        throw new CatalogError('CATALOG_UNAVAILABLE')
      }
      return response
    }

    let updated = false
    try {
      const index = await request()
      const checked = new Date().toISOString()
      let snapshot: Snapshot
      if (index.status === 304 && prior) {
        snapshot = { ...prior, lastCheckedAt: checked }
      } else {
        const payload = object(index.payload)
        if (!payload || !version(payload.catalogVersion) || !Array.isArray(payload.items)) throw new CatalogError('INVALID_CATALOG_INDEX')
        const items = nonEmptyUnique(payload.items.map(parseItem), item => item.workoutId)
        const old = new Map(prior?.entries.map(entry => [entry.item.workoutId, entry]))
        const entries: Verified[] = []
        for (const item of items) {
          const cached = old.get(item.workoutId)
          if (cached && (item.revision < cached.item.revision ||
            (item.revision === cached.item.revision && item.contentHash !== cached.item.contentHash))) {
            throw new CatalogError('CATALOG_NON_MONOTONIC_REVISION')
          }
          if (cached?.item.revision === item.revision && cached.item.contentHash === item.contentHash) {
            entries.push(verify(item, cached.canonicalPayload))
            continue
          }
          const detail = object((await request(item.workoutId)).payload)
          if (!detail || detail.schemaVersion !== 1 || detail.workoutId !== item.workoutId
            || detail.revision !== item.revision || detail.contentHash !== item.contentHash) {
            throw new CatalogError('INVALID_CATALOG_DETAIL')
          }
          entries.push(verify(item, detail.canonicalPayload))
        }
        snapshot = { catalogVersion: payload.catalogVersion, entries, etag: index.etag, origin: origin.origin,
          syncedAt: new Date().toISOString(), lastCheckedAt: checked }
      }
      assertCurrent()
      await writeLocalJson(this.path, { ...snapshot, version: 1,
        entries: snapshot.entries.map(({ item, canonicalPayload }) => ({ item, canonicalPayload })) })
      assertCurrent()
      if (index.status === 304) {
        this.current = snapshot
        this.lastCheckedAt = checked
        this.lastSyncStatus = 'not_modified'
      } else {
        this.activate(snapshot)
        updated = true
        this.lastSyncStatus = 'updated'
      }
    } catch (error) {
      this.lastSyncStatus = 'failed'
      this.lastSyncError = error instanceof CatalogError ? error.message : 'CATALOG_UNAVAILABLE'
      this.diagnostic(this.lastSyncError)
    }
    const status = this.status()
    this.options.publish(updated ? 'catalog:updated' : 'catalog:status', status)
    return status
  }
}
