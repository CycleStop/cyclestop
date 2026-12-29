import { normalizeLoad } from './WorkoutWire'
import { platformOriginDefault } from '../shared/buildIdentity'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  PLANNED_WORKOUT_OVERRIDE_FLAGS,
  PLANNED_WORKOUT_PRIORITY_TAGS,
  PLANNED_WORKOUT_SLOT_ROLES,
  PLANNED_WORKOUT_SLOT_STATUSES,
  type CatalogWorkout,
  type PlannedWorkoutInlineBody,
  type PlannedWorkoutInlineStep,
  type PlannedWorkoutInlineTarget,
  type PlannedWorkoutItem,
  type PlannedWorkoutOverrideFlag,
  type PlannedWorkoutPriorityTag,
  type PlannedWorkoutSlotRole,
  type PlannedWorkoutSlotStatus,
  type PlannedWorkoutTrainingPlanMeta,
  type PlannedWorkoutsCacheSnapshot,
  type PlannedWorkoutsRange,
  type WorkoutPhase
} from '../shared/contracts'
import {
  buildInlineCatalogWorkout,
  estimatePlannedStepsMetrics,
  plannedInlineWorkoutId
} from '../shared/plannedWorkoutInline'
import { validatePlatformOrigin } from './externalLinks'
import type { IdentityService } from './identityService'
import { canonicalUserId, isIsoDate, object, writeLocalJson } from './localJson'

export const DEFAULT_PLANNED_WORKOUTS_API_ORIGIN = platformOriginDefault
export const PLANNED_WORKOUTS_PATH = '/platform/api/v1/main/planned-workouts'
export const PLANNED_WORKOUTS_CACHE_DIR = 'planned-workouts-cache'
export const PLANNED_WORKOUTS_CACHE_VERSION = 2
export const PLANNED_WORKOUTS_DEFAULT_DAYS = 14
const SYNC_TIMEOUT_MS = 10_000
const MAX_RESPONSE_BYTES = 256 * 1024
const MAX_ITEMS = 200
const MAX_INLINE_STEPS = 128
const MAX_INLINE_CUES = 128
const YMD_RE = /^\d{4}-\d{2}-\d{2}$/
const SHA256_HASH_RE = /^sha256:[a-f0-9]{64}$/
const DECIMAL_RE = /^(?:0|[1-9]\d{0,3})(?:\.\d{1,3})?$/

const SLOT_ROLE_SET = new Set<string>(PLANNED_WORKOUT_SLOT_ROLES)
const PRIORITY_TAG_SET = new Set<string>(PLANNED_WORKOUT_PRIORITY_TAGS)
const SLOT_STATUS_SET = new Set<string>(PLANNED_WORKOUT_SLOT_STATUSES)
const OVERRIDE_FLAG_SET = new Set<string>(PLANNED_WORKOUT_OVERRIDE_FLAGS)
const WORKOUT_PHASE_SET = new Set<string>(['WARMUP', 'WORK', 'RECOVERY', 'COOLDOWN'])

type IdentityPort = Pick<IdentityService, 'snapshot' | 'withAuthorization' | 'check'>

type CachedDocument = {
  version: 2
  userId: string
  from: string
  to: string
  syncedAt: string
  items: PlannedWorkoutItem[]
}

export function formatLocalYmd(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export function defaultSevenDayRange(now: Date = new Date()): { from: string; to: string } {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6)
  return { from: formatLocalYmd(start), to: formatLocalYmd(end) }
}

export function defaultFourteenDayRange(now: Date = new Date()): { from: string; to: string } {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + (PLANNED_WORKOUTS_DEFAULT_DAYS - 1))
  return { from: formatLocalYmd(start), to: formatLocalYmd(end) }
}

export function isValidYmd(value: unknown): value is string {
  if (typeof value !== 'string' || !YMD_RE.test(value)) return false
  const [y, m, d] = value.split('-').map(Number)
  const check = new Date(Date.UTC(y, m - 1, d))
  return check.getUTCFullYear() === y && check.getUTCMonth() === m - 1 && check.getUTCDate() === d
}

export function normalizePlannedWorkoutsRange(
  range?: PlannedWorkoutsRange,
  now: Date = new Date()
): { from: string; to: string } {
  const defaults = defaultFourteenDayRange(now)
  const from = range?.from !== undefined ? range.from : defaults.from
  const to = range?.to !== undefined ? range.to : defaults.to
  if (!isValidYmd(from) || !isValidYmd(to) || from > to) {
    throw new Error('INVALID_PLANNED_WORKOUTS_RANGE')
  }
  return { from, to }
}

function finiteNumberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function nullableString(value: unknown, maxLen: number): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed.slice(0, maxLen) : null
}

function decimalString(value: unknown): string | null {
  if (typeof value === 'string' && DECIMAL_RE.test(value)) return value
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 9999) {
    const formatted = Number(value.toFixed(3)).toString()
    if (DECIMAL_RE.test(formatted)) return formatted
  }
  return null
}

function parseInlineTarget(raw: unknown): PlannedWorkoutInlineTarget | null {
  const obj = object(raw)
  if (!obj || typeof obj.type !== 'string') return null
  switch (obj.type) {
    case 'FREE':
      return { type: 'FREE' }
    case 'FIXED': {
      if (obj.unit !== '%FTP' && obj.unit !== 'W') return null
      const value = decimalString(obj.value)
      if (!value) return null
      return { type: 'FIXED', unit: obj.unit, value }
    }
    case 'RAMP': {
      if (obj.unit !== '%FTP' && obj.unit !== 'W') return null
      const start = decimalString(obj.start)
      const end = decimalString(obj.end)
      if (!start || !end) return null
      return { type: 'RAMP', unit: obj.unit, start, end }
    }
    case 'RANGE': {
      if (obj.unit !== '%FTP' && obj.unit !== 'W') return null
      const min = decimalString(obj.min)
      const max = decimalString(obj.max)
      if (!min || !max) return null
      return { type: 'RANGE', unit: obj.unit, min, max }
    }
    case 'ZONE': {
      if (
        typeof obj.from !== 'number' ||
        typeof obj.to !== 'number' ||
        !Number.isInteger(obj.from) ||
        !Number.isInteger(obj.to) ||
        obj.from < 1 ||
        obj.to > 7 ||
        obj.from > obj.to
      ) {
        return null
      }
      return { type: 'ZONE', from: obj.from, to: obj.to }
    }
    default:
      return null
  }
}

function parseInlineSteps(rawSteps: unknown): PlannedWorkoutInlineStep[] {
  if (!Array.isArray(rawSteps)) return []
  const steps: PlannedWorkoutInlineStep[] = []
  for (const entry of rawSteps.slice(0, MAX_INLINE_STEPS)) {
    const step = object(entry)
    if (!step) continue
    const id = nullableString(step.id, 128)
    const name = nullableString(step.name, 160)
    const phase = typeof step.phase === 'string' && WORKOUT_PHASE_SET.has(step.phase) ? (step.phase as WorkoutPhase) : null
    const durationSeconds = finiteNumberOrNull(step.durationSeconds)
    const target = parseInlineTarget(step.target)
    if (!id || !name || !phase || durationSeconds === null || durationSeconds <= 0 || durationSeconds > 43_200 || !target) {
      continue
    }

    let cadenceTarget: { minRpm: number; maxRpm: number } | null | undefined
    if (step.cadenceTarget === null) {
      cadenceTarget = null
    } else {
      const cad = object(step.cadenceTarget)
      if (
        cad &&
        typeof cad.minRpm === 'number' &&
        typeof cad.maxRpm === 'number' &&
        Number.isInteger(cad.minRpm) &&
        Number.isInteger(cad.maxRpm) &&
        cad.minRpm > 0 &&
        cad.minRpm <= cad.maxRpm
      ) {
        cadenceTarget = { minRpm: cad.minRpm, maxRpm: cad.maxRpm }
      }
    }

    let cues: Array<{ offsetSeconds: number; text: string }> | undefined
    if (Array.isArray(step.cues) && step.cues.length > 0) {
      const parsedCues: Array<{ offsetSeconds: number; text: string }> = []
      for (const rawCue of step.cues.slice(0, MAX_INLINE_CUES)) {
        const cue = object(rawCue)
        if (!cue) continue
        const offsetSeconds = finiteNumberOrNull(cue.offsetSeconds)
        const text = nullableString(cue.text, 1000)
        if (offsetSeconds !== null && offsetSeconds >= 0 && offsetSeconds < durationSeconds && text) {
          parsedCues.push({ offsetSeconds, text })
        }
      }
      if (parsedCues.length > 0) cues = parsedCues
    }

    steps.push({
      id,
      name,
      phase,
      durationSeconds,
      target,
      ...(cadenceTarget !== undefined ? { cadenceTarget } : {}),
      ...(cues !== undefined ? { cues } : {})
    })
  }
  return steps
}

function computeInlineBodyHash(
  title: string,
  notes: string | null,
  steps: ReadonlyArray<PlannedWorkoutInlineStep>
): string {
  const digest = createHash('sha256')
    .update(JSON.stringify({ title, notes: notes ?? null, steps }))
    .digest('hex')
  return `sha256:${digest}`
}

function parseStoredInlineBody(raw: unknown, fallbackTitle: string, fallbackNotes: string | null): PlannedWorkoutInlineBody | null {
  const obj = object(raw)
  if (!obj) return null
  const steps = parseInlineSteps(obj.steps)
  if (steps.length === 0) return null
  const title = nullableString(obj.title, 200) ?? fallbackTitle
  const notes = nullableString(obj.notes, 1000) ?? fallbackNotes
  const contentHash =
    typeof obj.contentHash === 'string' && SHA256_HASH_RE.test(obj.contentHash)
      ? obj.contentHash
      : computeInlineBodyHash(title, notes, steps)
  return {
    title,
    ...(notes ? { notes } : {}),
    steps,
    contentHash
  }
}

function parseTrainingPlanMeta(raw: unknown): PlannedWorkoutTrainingPlanMeta | null {
  const tp = object(raw)
  if (!tp) return null
  const enrollmentId = nullableString(tp.enrollmentId, 128)
  const planSlug = nullableString(tp.planSlug, 64)
  const planTitle = typeof tp.planTitle === 'string' ? tp.planTitle.trim().slice(0, 160) : null
  const tierLabel = typeof tp.tierLabel === 'string' ? tp.tierLabel.trim().slice(0, 160) : null
  const weekIndex =
    typeof tp.weekIndex === 'number' && Number.isInteger(tp.weekIndex) && tp.weekIndex >= 1 && tp.weekIndex <= 26
      ? tp.weekIndex
      : null
  const totalWeeks =
    typeof tp.totalWeeks === 'number' && Number.isInteger(tp.totalWeeks) && tp.totalWeeks >= 2 && tp.totalWeeks <= 16
      ? tp.totalWeeks
      : null
  const slotRole =
    typeof tp.slotRole === 'string' && SLOT_ROLE_SET.has(tp.slotRole)
      ? (tp.slotRole as PlannedWorkoutSlotRole)
      : null
  const priorityTag =
    typeof tp.priorityTag === 'string' && PRIORITY_TAG_SET.has(tp.priorityTag)
      ? (tp.priorityTag as PlannedWorkoutPriorityTag)
      : null
  const slotStatus =
    typeof tp.slotStatus === 'string' && SLOT_STATUS_SET.has(tp.slotStatus)
      ? (tp.slotStatus as PlannedWorkoutSlotStatus)
      : null
  if (
    !enrollmentId ||
    !planSlug ||
    planTitle === null ||
    tierLabel === null ||
    weekIndex === null ||
    totalWeeks === null ||
    !slotRole ||
    !priorityTag ||
    !slotStatus ||
    typeof tp.groupRideReplaceable !== 'boolean' ||
    typeof tp.countsAsHardDay !== 'boolean'
  ) {
    return null
  }
  const slotKey = nullableString(tp.slotKey, 32)
  const overrideFlags: PlannedWorkoutOverrideFlag[] = Array.isArray(tp.overrideFlags)
    ? tp.overrideFlags.filter(
        (flag): flag is PlannedWorkoutOverrideFlag => typeof flag === 'string' && OVERRIDE_FLAG_SET.has(flag)
      )
    : []
  return {
    enrollmentId,
    planSlug,
    planTitle,
    tierLabel,
    weekIndex,
    totalWeeks,
    ...(slotKey ? { slotKey } : {}),
    slotRole,
    priorityTag,
    groupRideReplaceable: tp.groupRideReplaceable,
    countsAsHardDay: tp.countsAsHardDay,
    slotStatus,
    overrideFlags
  }
}

export function parsePlannedWorkoutItem(raw: unknown): PlannedWorkoutItem | null {
  const item = normalizeLoad(raw)
  if (!item) return null

  // Filter out cancelled entries (Platform contract: cancelledAt !== null)
  if ((item.cancelledAt !== undefined && item.cancelledAt !== null) || (item.cancelled_at !== undefined && item.cancelled_at !== null)) {
    return null
  }
  const rawStatus = nullableString(item.status, 64)
  if (rawStatus && ['cancelled', 'canceled', 'skipped'].includes(rawStatus.toLowerCase())) {
    return null
  }

  // Filter out skipped training-plan slots even before full meta validation
  const rawTp = object(item.trainingPlan)
  if (rawTp?.slotStatus === 'SKIPPED') {
    return null
  }
  const trainingPlan = parseTrainingPlanMeta(item.trainingPlan)
  if (trainingPlan?.slotStatus === 'SKIPPED') {
    return null
  }

  // Prefer Platform /v1/planned-workouts contract fields, fallback to legacy fields
  const id = nullableString(item.planId ?? item.plan_id ?? item.id, 128)
  const scheduledDate = item.scheduledDay ?? item.scheduled_day ?? item.scheduledDate ?? item.scheduled_date ?? item.date
  const bodyObj = object(item.body)
  const title = nullableString(bodyObj?.title ?? item.title ?? item.name, 200)
  if (!id || !isValidYmd(scheduledDate) || !title) return null

  const scheduledLocalTime = nullableString(item.scheduledLocalTime ?? item.scheduled_local_time, 16)
  const description = nullableString(bodyObj?.notes ?? item.description, 1000)

  const workoutId = nullableString(
    item.sourceWorkoutId ?? item.source_workout_id ?? item.workoutId ?? item.workout_id,
    256
  )

  const activityObj = object(item.activity)
  const completedActivityId = nullableString(
    activityObj?.activityId ?? activityObj?.activity_id ?? item.completedActivityId ?? item.completed_activity_id,
    128
  )

  const bodySteps = bodyObj ? parseInlineSteps(bodyObj.steps) : []
  const bodyMetrics = bodySteps.length > 0 ? estimatePlannedStepsMetrics(bodySteps) : null

  const durationMs = finiteNumberOrNull(item.durationMs ?? item.duration_ms)
  const durationSeconds =
    durationMs !== null && durationMs > 0
      ? Math.round(durationMs / 1000)
      : finiteNumberOrNull(item.durationSeconds ?? item.duration_seconds) ?? (bodyMetrics ? bodyMetrics.durationSeconds : null)

  const explicitLoad =
    finiteNumberOrNull(item.estimatedLp ?? item.estimated_lp) ??
    finiteNumberOrNull(item.plannedLoad ?? item.planned_load) ??
    finiteNumberOrNull(item.targetLoad ?? item.target_load) ??
    finiteNumberOrNull(item.estimatedLoad ?? item.estimated_load) ??
    finiteNumberOrNull(item.load) ??
    finiteNumberOrNull(item.trainingLoad)
  const trainingLoad = explicitLoad ?? (bodyMetrics && bodyMetrics.trainingLoad > 0 ? bodyMetrics.trainingLoad : null)

  const revision =
    typeof item.revision === 'number' && Number.isInteger(item.revision) && item.revision >= 1
      ? item.revision
      : null

  const status = completedActivityId !== null
    ? 'completed'
    : trainingPlan?.slotStatus === 'REPLACED_GROUP_RIDE'
      ? 'replaced_group_ride'
      : rawStatus ?? 'scheduled'

  const safetyWarning = nullableString(item.safetyWarning ?? item.safety_warning, 300)

  const shouldCacheInline =
    Boolean(trainingPlan?.overrideFlags.includes('BODY_EDITED')) || workoutId === null

  let inlineBody: PlannedWorkoutInlineBody | null = parseStoredInlineBody(item.inlineBody, title, description)
  if (!inlineBody && shouldCacheInline && bodySteps.length > 0) {
    inlineBody = {
      title,
      ...(description ? { notes: description } : {}),
      steps: bodySteps,
      contentHash: computeInlineBodyHash(title, description, bodySteps)
    }
  }

  return {
    id,
    scheduledDate,
    ...(scheduledLocalTime !== null ? { scheduledLocalTime } : {}),
    title,
    workoutId,
    description,
    durationSeconds,
    trainingLoad,
    status,
    completedActivityId,
    updatedAt: isIsoDate(item.updatedAt ?? item.updated_at) ? String(item.updatedAt ?? item.updated_at) : null,
    ...(revision !== null ? { revision } : {}),
    ...(trainingPlan !== null ? { trainingPlan } : {}),
    ...(safetyWarning !== null ? { safetyWarning } : {}),
    ...(inlineBody !== null ? { inlineBody } : {})
  }
}

function parseItemsPayload(body: unknown): PlannedWorkoutItem[] | null {
  let rawList: unknown
  if (Array.isArray(body)) {
    rawList = body
  } else {
    const record = object(body)
    if (!record) return null
    rawList = record.items ?? record.plannedWorkouts ?? record.data
  }
  if (!Array.isArray(rawList)) return null
  const items: PlannedWorkoutItem[] = []
  for (const entry of rawList.slice(0, MAX_ITEMS)) {
    const parsed = parsePlannedWorkoutItem(entry)
    if (parsed) items.push(parsed)
  }
  return items
}

function parseCachedDocument(raw: unknown, expectedUserId: string): CachedDocument | null {
  const doc = object(raw)
  if (
    (doc?.version !== 1 && doc?.version !== PLANNED_WORKOUTS_CACHE_VERSION) ||
    doc.userId !== expectedUserId ||
    !isValidYmd(doc.from) ||
    !isValidYmd(doc.to) ||
    !isIsoDate(doc.syncedAt) ||
    !Array.isArray(doc.items)
  ) {
    return null
  }
  const items = parseItemsPayload(doc.items)
  if (!items) return null
  return {
    version: PLANNED_WORKOUTS_CACHE_VERSION,
    userId: expectedUserId,
    from: doc.from,
    to: doc.to,
    syncedAt: doc.syncedAt,
    items
  }
}

async function readBoundedJson(response: Response): Promise<{ okJson: boolean; body: unknown }> {
  const contentLength = Number(response.headers.get('content-length'))
  if (Number.isFinite(contentLength) && contentLength > MAX_RESPONSE_BYTES) {
    void response.body?.cancel().catch(() => {})
    return { okJson: false, body: null }
  }
  const reader = response.body?.getReader()
  if (!reader) return { okJson: false, body: null }
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > MAX_RESPONSE_BYTES) return { okJson: false, body: null }
      chunks.push(value)
    }
    const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size))
    return { okJson: true, body: JSON.parse(text) }
  } catch {
    return { okJson: false, body: null }
  } finally {
    void reader.cancel().catch(() => {})
  }
}

function cloneSnapshot(snapshot: PlannedWorkoutsCacheSnapshot): PlannedWorkoutsCacheSnapshot {
  return structuredClone(snapshot)
}

export type PlannedWorkoutsSyncDiagnostic = {
  level: 'warn' | 'error'
  code: string
  status?: number
  origin: string
  path: string
  message?: string
}

export type PlannedWorkoutsSyncOptions = {
  userData: string
  identity?: IdentityPort | null
  apiOrigin?: string
  allowLoopback?: boolean
  fetch?: typeof fetch
  now?: () => Date
  timeoutMs?: number
  onDiagnostic?: (event: PlannedWorkoutsSyncDiagnostic) => void
}

/**
 * 14-day cloud planned-workouts sync & per-user local cache service (v2 schema, v1 compatible).
 * - getCached(userId): 0ms synchronous/offline read from memory/disk.
 * - sync(userId, range?): online refresh that preserves existing valid cache on offline/network errors.
 * - getExecutableInlineWorkout(userId, workoutId, ftp?): resolves locally cached edited/custom planned workout steps.
 */
export class PlannedWorkoutsSyncService {
  private identity: IdentityPort | null
  private apiUrl: URL
  private readonly fetcher: typeof fetch
  private readonly now: () => Date
  private readonly timeoutMs: number
  private readonly memoryCache = new Map<string, CachedDocument>()

  constructor(private readonly options: PlannedWorkoutsSyncOptions) {
    this.identity = options.identity ?? null
    this.apiUrl = validatePlatformOrigin(
      options.apiOrigin ?? DEFAULT_PLANNED_WORKOUTS_API_ORIGIN,
      Boolean(options.allowLoopback)
    )
    this.fetcher = options.fetch ?? fetch
    this.now = options.now ?? (() => new Date())
    this.timeoutMs = options.timeoutMs ?? SYNC_TIMEOUT_MS
  }

  connect(identity: IdentityPort, apiOrigin?: string, allowLoopback = false): void {
    this.identity = identity
    if (apiOrigin) {
      this.apiUrl = validatePlatformOrigin(apiOrigin, allowLoopback)
    }
  }

  disconnect(): void {
    this.identity = null
  }

  cachePath(userId: string): string {
    if (!canonicalUserId(userId)) throw new Error('INVALID_USER_ID')
    return join(this.options.userData, PLANNED_WORKOUTS_CACHE_DIR, `${userId}.json`)
  }

  private readCacheDocumentSync(userId: string): CachedDocument | null {
    const cached = this.memoryCache.get(userId)
    if (cached) return cached
    try {
      const text = readFileSync(this.cachePath(userId), 'utf8')
      const parsed = parseCachedDocument(JSON.parse(text), userId)
      if (parsed) {
        this.memoryCache.set(userId, parsed)
        return parsed
      }
      return null
    } catch {
      return null
    }
  }

  /**
   * 0ms synchronous / offline-ready cache read isolated by userId.
   */
  getCached(userId: string): PlannedWorkoutsCacheSnapshot {
    if (!canonicalUserId(userId)) throw new Error('INVALID_USER_ID')
    const doc = this.readCacheDocumentSync(userId)
    if (doc) {
      return cloneSnapshot({
        userId: doc.userId,
        from: doc.from,
        to: doc.to,
        syncedAt: doc.syncedAt,
        items: doc.items,
        source: 'cache',
        stale: false
      })
    }
    const range = defaultFourteenDayRange(this.now())
    return {
      userId,
      from: range.from,
      to: range.to,
      syncedAt: null,
      items: [],
      source: 'empty',
      stale: false
    }
  }

  /**
   * Resolve an executable CatalogWorkout from cached inline steps (for BODY_EDITED or custom planned workouts).
   */
  getExecutableInlineWorkout(
    userId: string,
    workoutId: string,
    baselineFtpWatts?: number
  ): CatalogWorkout | null {
    if (!canonicalUserId(userId)) return null
    const doc = this.readCacheDocumentSync(userId)
    if (!doc) return null
    const matched = doc.items.find(item => plannedInlineWorkoutId(item.id) === workoutId)
    if (!matched) return null
    return buildInlineCatalogWorkout(matched, baselineFtpWatts)
  }

  private fallbackSnapshot(userId: string, range: { from: string; to: string }): PlannedWorkoutsCacheSnapshot {
    const existing = this.readCacheDocumentSync(userId)
    if (existing) {
      return cloneSnapshot({
        userId: existing.userId,
        from: existing.from,
        to: existing.to,
        syncedAt: existing.syncedAt,
        items: existing.items,
        source: 'cache',
        stale: true
      })
    }
    return {
      userId,
      from: range.from,
      to: range.to,
      syncedAt: null,
      items: [],
      source: 'empty',
      stale: true
    }
  }

  /**
   * Online sync of 14-day planned workouts. Never clears valid cached data when offline or on error.
   */
  async sync(userId: string, range?: PlannedWorkoutsRange): Promise<PlannedWorkoutsCacheSnapshot> {
    if (!canonicalUserId(userId)) throw new Error('INVALID_USER_ID')
    const resolvedRange = normalizePlannedWorkoutsRange(range, this.now())
    const identity = this.identity
    if (!identity) {
      return this.fallbackSnapshot(userId, resolvedRange)
    }

    const state = identity.snapshot()
    if (state.status !== 'ready' || state.user?.id !== userId) {
      return this.fallbackSnapshot(userId, resolvedRange)
    }

    const current = () => {
      const now = identity.snapshot()
      return this.identity === identity && now.status === 'ready' && now.user?.id === userId && now.epoch === state.epoch
    }
    const url = new URL(PLANNED_WORKOUTS_PATH, this.apiUrl)
    url.searchParams.set('from', resolvedRange.from)
    url.searchParams.set('to', resolvedRange.to)

    const fetchOnce = () =>
      identity.withAuthorization(async (authorization, authorized) => {
        if (authorized.user?.id !== userId || authorized.epoch !== state.epoch) {
          throw new Error('IDENTITY_CHANGED')
        }
        const response = await this.fetcher(url.href, {
          method: 'GET',
          headers: {
            authorization,
            accept: 'application/json'
          },
          redirect: 'error',
          signal: AbortSignal.timeout(this.timeoutMs)
        })
        if (response.redirected || (response.status >= 300 && response.status < 400)) {
          void response.body?.cancel().catch(() => {})
          throw new Error('PLATFORM_REDIRECT_REFUSED')
        }
        if (!response.ok) {
          void response.body?.cancel().catch(() => {})
          return { status: response.status, items: null as PlannedWorkoutItem[] | null, parseFailed: false }
        }
        const { okJson, body } = await readBoundedJson(response)
        if (!okJson) return { status: response.status, items: null as PlannedWorkoutItem[] | null, parseFailed: true }
        const parsedItems = parseItemsPayload(body)
        return { status: response.status, items: parsedItems, parseFailed: parsedItems === null }
      })

    try {
      let result = await fetchOnce()
      if (!current()) throw new Error('IDENTITY_CHANGED')
      if (result.status === 401) {
        const refreshed = await identity.check(true)
        if (refreshed.status !== 'ready' || refreshed.user?.id !== userId) {
          this.options.onDiagnostic?.({
            level: 'warn',
            code: 'AUTH_REFRESH_NOT_READY',
            status: 401,
            origin: this.apiUrl.origin,
            path: PLANNED_WORKOUTS_PATH
          })
          return this.fallbackSnapshot(userId, resolvedRange)
        }
        result = await fetchOnce()
      }
      if (result.status < 200 || result.status >= 300 || !result.items) {
        this.options.onDiagnostic?.({
          level: 'warn',
          code: result.parseFailed ? 'INVALID_PAYLOAD' : 'HTTP_ERROR',
          status: result.status,
          origin: this.apiUrl.origin,
          path: PLANNED_WORKOUTS_PATH
        })
        return this.fallbackSnapshot(userId, resolvedRange)
      }

      const syncedAt = this.now().toISOString()
      const doc: CachedDocument = {
        version: PLANNED_WORKOUTS_CACHE_VERSION,
        userId,
        from: resolvedRange.from,
        to: resolvedRange.to,
        syncedAt,
        items: result.items
      }
      if (!current()) throw new Error('IDENTITY_CHANGED')
      await writeLocalJson(this.cachePath(userId), doc)
      if (!current()) throw new Error('IDENTITY_CHANGED')
      this.memoryCache.set(userId, doc)
      return cloneSnapshot({
        userId: doc.userId,
        from: doc.from,
        to: doc.to,
        syncedAt: doc.syncedAt,
        items: doc.items,
        source: 'cloud',
        stale: false
      })
    } catch (err) {
      if (!current()) throw new Error('IDENTITY_CHANGED')
      this.options.onDiagnostic?.({
        level: 'warn',
        code: 'SYNC_EXCEPTION',
        origin: this.apiUrl.origin,
        path: PLANNED_WORKOUTS_PATH,
        message: err instanceof Error ? err.message.slice(0, 160) : String(err).slice(0, 160)
      })
      return this.fallbackSnapshot(userId, resolvedRange)
    }
  }
}
