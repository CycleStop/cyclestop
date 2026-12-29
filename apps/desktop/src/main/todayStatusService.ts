import { platformOriginDefault } from '../shared/buildIdentity'
import { join } from 'node:path'
import type {
  IdentityState,
  PlannedWorkoutItem,
  TodayStatusAdvice,
  TodayStatusRangeBand,
  TodayStatusSnapshot,
  TodayStatusTone
} from '../shared/contracts'
import { validatePlatformOrigin } from './externalLinks'
import type { IdentityService } from './identityService'
import { canonicalUserId, isIsoDate, object, readLocalJson, writeLocalJson } from './localJson'
import { ownerDirectory, userScope } from './ownerScope'
import { formatLocalYmd, type PlannedWorkoutsSyncService } from './plannedWorkoutsSync'

const MAX_BYTES = 256 * 1024
const TIMEOUT_MS = 8_000
const WELLNESS_WINDOW_DAYS = 60
const ROLLING_WINDOW_DAYS = 7
const ROLLING_MIN_DAYS = 3
const COLD_START_PROVISIONAL_MIN = 7
const COLD_START_ESTABLISHED_MIN = 14

const HRV_MIN_MS = 5
const HRV_MAX_MS = 300
const HRV_SD_MULTIPLIER = 0.75
const HRV_LN_SD_FLOOR = 0.05

const RHR_MIN_BPM = 25
const RHR_MAX_BPM = 120
const RHR_SD_MULTIPLIER = 1.0
const RHR_HALF_WIDTH_FLOOR_BPM = 2.0
const RHR_SEVERE_DELTA_BPM = 5.0
const SLEEP_MAX_SECONDS = 86_400

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/

type IdentityPort = Pick<IdentityService, 'snapshot' | 'withAuthorization' | 'check'>

export type RawDayTrainingSlice = {
  day: string
  hasActivityData: boolean
  ctl: number | null
  atl: number | null
  tsb: number | null
  tsbPercent: number | null
  riddenLoad: number
  unknownLoadCount: number
}

export type RawWellnessDayItem = {
  day: string
  hrvRmssd: number | null
  restingHr: number | null
  sleepSeconds: number | null
  weightKg: number | null
}

type CachedTodayStatusFile = {
  version: 1
  day: string
  syncedAt: string
  dayTraining: RawDayTrainingSlice | null
  wellnessItems: RawWellnessDayItem[]
}

function moveDay(ymd: string, deltaDays: number): string {
  const [y, m, d] = ymd.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays))
  const yy = dt.getUTCFullYear()
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(dt.getUTCDate()).padStart(2, '0')
  return `${yy}-${mm}-${dd}`
}

function parseNumeric(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return null
}

function isValidHrv(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= HRV_MIN_MS && value <= HRV_MAX_MS
}

function isValidRhr(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= RHR_MIN_BPM && value <= RHR_MAX_BPM
}

function isValidSleepSeconds(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= SLEEP_MAX_SECONDS
}

function isValidWeightKg(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 30 && value <= 200
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
}

function winsorizeMad(values: readonly number[]): number[] {
  if (values.length === 0) return []
  const med = median(values)
  const absDev = values.map(v => Math.abs(v - med))
  const sMad = 1.4826 * median(absDev)
  if (sMad <= 1e-9) return [...values]
  const lo = med - 3 * sMad
  const hi = med + 3 * sMad
  return values.map(v => Math.min(hi, Math.max(lo, v)))
}

function sampleMeanAndSd(values: readonly number[]): { mean: number; sd: number } {
  const n = values.length
  if (n === 0) return { mean: 0, sd: 0 }
  const mean = values.reduce((acc, v) => acc + v, 0) / n
  if (n < 2) return { mean, sd: 0 }
  const variance = values.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (n - 1)
  return { mean, sd: Math.sqrt(variance) }
}

export function sumTodayPlannedRemainingLoad(
  items: readonly PlannedWorkoutItem[],
  today: string
): number {
  let total = 0
  for (const item of items) {
    if (item.scheduledDate.slice(0, 10) !== today) continue
    if (item.trainingPlan?.slotStatus === 'SKIPPED') continue
    if (item.completedActivityId || item.status === 'completed') continue
    if (item.trainingPlan?.slotStatus === 'REPLACED_GROUP_RIDE' || item.status === 'replaced_group_ride') continue
    if (typeof item.trainingLoad === 'number' && Number.isFinite(item.trainingLoad) && item.trainingLoad > 0) {
      total += item.trainingLoad
    }
  }
  return Math.round(total)
}

export function parseDayTrainingPayload(raw: unknown, today: string): RawDayTrainingSlice | null {
  const body = object(raw)
  if (!body || !Array.isArray(body.days)) return null
  const matched =
    body.days.find(entry => object(entry)?.day === today) ??
    body.days[body.days.length - 1]
  const entry = object(matched)
  if (!entry) {
    return {
      day: today,
      hasActivityData: false,
      ctl: null,
      atl: null,
      tsb: null,
      tsbPercent: null,
      riddenLoad: 0,
      unknownLoadCount: 0
    }
  }
  const day = typeof entry.day === 'string' && YMD_RE.test(entry.day) ? entry.day : today
  const ts = object(entry.trainingState)
  const act = object(entry.activitySummary)
  const loadComp = object(act?.loadCompleteness)

  const ctl = parseNumeric(ts?.ctl)
  const atl = parseNumeric(ts?.atl)
  const tsb = parseNumeric(ts?.tsb)
  const tsbPercent = parseNumeric(ts?.tsbPercent)
  const knownSum = parseNumeric(loadComp?.knownSum) ?? parseNumeric(act?.lp) ?? 0
  const unknownLoadCount =
    typeof loadComp?.unknownCount === 'number' && Number.isInteger(loadComp.unknownCount) && loadComp.unknownCount >= 0
      ? loadComp.unknownCount
      : 0
  const activityCount =
    typeof act?.activityCount === 'number' && Number.isInteger(act.activityCount) ? act.activityCount : 0
  const hasActivityData =
    ts?.status === 'complete' ||
    ctl !== null ||
    atl !== null ||
    tsb !== null ||
    activityCount > 0 ||
    knownSum > 0

  return {
    day,
    hasActivityData,
    ctl,
    atl,
    tsb,
    tsbPercent,
    riddenLoad: Math.max(0, Math.round(knownSum)),
    unknownLoadCount
  }
}

export function parseWellnessItemsPayload(raw: unknown): RawWellnessDayItem[] {
  const body = object(raw)
  const list = Array.isArray(raw) ? raw : Array.isArray(body?.items) ? body.items : []
  const result: RawWellnessDayItem[] = []
  for (const entry of list.slice(0, 120)) {
    const item = object(entry)
    if (!item || typeof item.day !== 'string' || !YMD_RE.test(item.day)) continue
    result.push({
      day: item.day,
      hrvRmssd: parseNumeric(item.hrvRmssd),
      restingHr: parseNumeric(item.restingHr),
      sleepSeconds: parseNumeric(item.sleepSeconds),
      weightKg: parseNumeric(item.weightKg)
    })
  }
  return result
}

function statusBadgeLabel(tsb: number | null): string {
  if (tsb === null) return '待记录'
  if (tsb >= 15) return '恢复充分'
  if (tsb >= 5) return '精力充沛'
  if (tsb >= -5) return '平稳维持'
  if (tsb >= -15) return '最佳训练'
  return '过度疲劳'
}

function statusHeroTone(tsb: number | null): TodayStatusTone {
  if (tsb === null) return 'neutral'
  if (tsb >= 5) return 'ok'
  if (tsb >= -5) return 'neutral'
  if (tsb >= -15) return 'warn'
  return 'danger'
}

function tsbActionHeadline(tsb: number | null): { tone: TodayStatusTone; title: string } {
  if (tsb === null) return { tone: 'neutral', title: '等待训练状态更新' }
  if (tsb >= 5) return { tone: 'ok', title: '精力充沛，适合推进计划' }
  if (tsb >= -5) return { tone: 'neutral', title: '体能平稳，按计划推进' }
  if (tsb >= -15) return { tone: 'ok', title: '处于最佳训练区' }
  return { tone: 'danger', title: '负荷偏高，建议安排恢复' }
}

function synthesizeAdvice(params: {
  hasActivityData: boolean
  hasWellnessData: boolean
  tsb: number | null
  hrvToday: number | null
  hrv7d: number | null
  hrvBand: TodayStatusRangeBand | null
  hrvSampleCount: number
  rhrToday: number | null
  rhr7d: number | null
  rhrBand: TodayStatusRangeBand | null
  rhrSampleCount: number
}): TodayStatusAdvice {
  const {
    hasActivityData,
    hasWellnessData,
    tsb,
    hrvToday,
    hrv7d,
    hrvBand,
    hrvSampleCount,
    rhrToday,
    rhr7d,
    rhrBand,
    rhrSampleCount
  } = params

  if (!hasActivityData && !hasWellnessData) {
    return {
      tone: 'neutral',
      title: '开始追踪训练与恢复',
      badge: '待记录',
      body: '完成骑行上传或在日历记录恢复数据后，即可查看每日状态与 60 日个人区间对照。'
    }
  }

  if (hasActivityData && !hasWellnessData) {
    const head = tsbActionHeadline(tsb)
    return {
      tone: head.tone,
      title: head.title,
      badge: '待同步恢复',
      body: '训练负荷节奏清晰；前往日历同步或记录晨间 HRV 与静息心率后，将自动开启个人恢复区间对照。'
    }
  }

  const hrvRef = hrv7d ?? hrvToday
  const rhrRef = rhr7d ?? rhrToday
  const hrvLow = hrvRef !== null && hrvBand !== null && hrvRef < hrvBand.low
  const hrvHigh = hrvRef !== null && hrvBand !== null && hrvRef > hrvBand.high
  const rhrHigh = rhrRef !== null && rhrBand !== null && rhrRef > rhrBand.high
  const rhrSevere =
    rhrToday !== null && rhrBand !== null && rhrToday - rhrBand.center >= RHR_SEVERE_DELTA_BPM
  const overloaded = tsb !== null && tsb < -15

  const hasEstablished = hrvBand?.state === 'established' || rhrBand?.state === 'established'
  const hasProvisional = !hasEstablished && (hrvBand?.state === 'provisional' || rhrBand?.state === 'provisional')

  if ((hrvLow && rhrHigh) || rhrSevere) {
    return {
      tone: 'danger',
      title: '建议减量恢复',
      badge: '关注恢复',
      body: overloaded
        ? '负荷进入过度疲劳区，HRV 低于区间且静息心率偏高；建议轻松恢复或休息并补足睡眠。'
        : 'HRV 偏低且静息心率偏高，提示恢复压力较大；建议降低强度、优先保障睡眠并观察 1–2 天变化。'
    }
  }

  if (overloaded) {
    return {
      tone: 'danger',
      title: '负荷偏高留意恢复',
      badge: '负荷偏高',
      body: '负荷已进入过度疲劳区，建议控制高强度刺激、安排轻松恢复日并保障睡眠。'
    }
  }

  if (rhrHigh || hrvLow) {
    return {
      tone: 'warn',
      title: '按体感微调强度',
      badge: rhrHigh ? '静息心率偏高' : '恢复轻度波动',
      body: rhrHigh
        ? '近期静息心率高于 60 日个人区间，建议适当降低强度并关注睡眠与水分补给。'
        : '近期 HRV 略低于 60 日个人区间，建议结合主观体感灵活调整今日训练节奏。'
    }
  }

  if (hasProvisional) {
    const n = Math.max(hrvBand?.n ?? 0, rhrBand?.n ?? 0)
    const remaining = Math.max(1, COLD_START_ESTABLISHED_MIN - n)
    const head = tsbActionHeadline(tsb)
    return {
      tone: head.tone === 'ok' ? 'ok' : 'neutral',
      title: hasActivityData ? head.title : '恢复参考区间校准中',
      badge: `校准中 ${n}/14`,
      body: `再记 ${remaining} 天自动升级为正式 60 日个人正常区间。`
    }
  }

  if (!hasEstablished) {
    const n = Math.max(hrvSampleCount, rhrSampleCount)
    const remaining = Math.max(1, COLD_START_ESTABLISHED_MIN - n)
    const head = tsbActionHeadline(tsb)
    return {
      tone: 'neutral',
      title: hasActivityData ? head.title : '正在建立个人恢复基线',
      badge: '基线建立中',
      body: `已开始记录恢复指标，再记 ${remaining} 天即可建立 60 日个人正常区间。`
    }
  }

  const formLead =
    tsb !== null && tsb >= 5
      ? '体能充沛'
      : tsb !== null && tsb < -5
        ? '处于最佳训练区'
        : '体能状态平稳'

  if (hrvHigh && !rhrHigh) {
    return {
      tone: 'ok',
      title: '适合推进关键课表',
      badge: '状态积极',
      body: `${formLead}、HRV 高于个人基线且静息心率平稳，恢复充沛，适合承接高质量训练。`
    }
  }

  return {
    tone: 'ok',
    title: '适合按计划推进',
    badge: '恢复平稳',
    body: `${formLead}，HRV 与静息心率稳居 60 日个人区间，身体适应良好，可按计划推进。`
  }
}

export function buildTodayStatusSnapshot(params: {
  today: string
  syncedAt: string | null
  source: TodayStatusSnapshot['source']
  stale: boolean
  dayTraining: RawDayTrainingSlice | null
  wellnessItems: readonly RawWellnessDayItem[]
  plannedItems: readonly PlannedWorkoutItem[]
}): TodayStatusSnapshot {
  const { today, syncedAt, source, stale, dayTraining, wellnessItems, plannedItems } = params
  const byDay = new Map<string, RawWellnessDayItem>()
  for (const item of wellnessItems) {
    byDay.set(item.day, item)
  }

  const todayRaw = byDay.get(today) ?? null
  const hrvToday = isValidHrv(todayRaw?.hrvRmssd) ? todayRaw.hrvRmssd : null
  const rhrToday = isValidRhr(todayRaw?.restingHr) ? todayRaw.restingHr : null
  const sleepTodaySeconds = isValidSleepSeconds(todayRaw?.sleepSeconds) ? todayRaw.sleepSeconds : null
  const weightTodayKg = isValidWeightKg(todayRaw?.weightKg) ? todayRaw.weightKg : null

  // Causal trailing 60-day window [today - 60d, today - 1d]
  const hrvLnTrail: number[] = []
  const rhrTrail: number[] = []
  for (let offset = WELLNESS_WINDOW_DAYS; offset >= 1; offset -= 1) {
    const prior = byDay.get(moveDay(today, -offset))
    if (!prior) continue
    if (isValidHrv(prior.hrvRmssd)) hrvLnTrail.push(Math.log(prior.hrvRmssd))
    if (isValidRhr(prior.restingHr)) rhrTrail.push(prior.restingHr)
  }

  const hrvSampleCount = hrvLnTrail.length
  let hrvBand: TodayStatusRangeBand | null = null
  if (hrvSampleCount >= COLD_START_PROVISIONAL_MIN) {
    const winsorized = winsorizeMad(hrvLnTrail)
    const { mean, sd } = sampleMeanAndSd(winsorized)
    const sdEff = Math.max(sd, HRV_LN_SD_FLOOR)
    hrvBand = {
      state: hrvSampleCount >= COLD_START_ESTABLISHED_MIN ? 'established' : 'provisional',
      n: hrvSampleCount,
      center: Math.exp(mean),
      low: Math.exp(mean - HRV_SD_MULTIPLIER * sdEff),
      high: Math.exp(mean + HRV_SD_MULTIPLIER * sdEff)
    }
  }

  const rhrSampleCount = rhrTrail.length
  let rhrBand: TodayStatusRangeBand | null = null
  if (rhrSampleCount >= COLD_START_PROVISIONAL_MIN) {
    const winsorized = winsorizeMad(rhrTrail)
    const { mean, sd } = sampleMeanAndSd(winsorized)
    const delta = Math.max(RHR_SD_MULTIPLIER * sd, RHR_HALF_WIDTH_FLOOR_BPM)
    rhrBand = {
      state: rhrSampleCount >= COLD_START_ESTABLISHED_MIN ? 'established' : 'provisional',
      n: rhrSampleCount,
      center: mean,
      low: mean - delta,
      high: mean + delta
    }
  }

  // 7-day rolling window [today - 6d, today]
  const hrv7Ln: number[] = []
  const rhr7: number[] = []
  const sleep7Hours: number[] = []
  const weight7Kg: number[] = []
  for (let offset = ROLLING_WINDOW_DAYS - 1; offset >= 0; offset -= 1) {
    const sample = byDay.get(moveDay(today, -offset))
    if (!sample) continue
    if (isValidHrv(sample.hrvRmssd)) hrv7Ln.push(Math.log(sample.hrvRmssd))
    if (isValidRhr(sample.restingHr)) rhr7.push(sample.restingHr)
    if (isValidSleepSeconds(sample.sleepSeconds)) sleep7Hours.push(sample.sleepSeconds / 3600)
    if (isValidWeightKg(sample.weightKg)) weight7Kg.push(sample.weightKg)
  }

  const hrv7d =
    hrv7Ln.length >= ROLLING_MIN_DAYS
      ? Math.exp(hrv7Ln.reduce((a, b) => a + b, 0) / hrv7Ln.length)
      : null
  const rhr7d =
    rhr7.length >= ROLLING_MIN_DAYS
      ? rhr7.reduce((a, b) => a + b, 0) / rhr7.length
      : null
  const sleep7dHours =
    sleep7Hours.length >= ROLLING_MIN_DAYS
      ? sleep7Hours.reduce((a, b) => a + b, 0) / sleep7Hours.length
      : null
  const weight7dKg =
    weight7Kg.length >= ROLLING_MIN_DAYS
      ? weight7Kg.reduce((a, b) => a + b, 0) / weight7Kg.length
      : null

  const hasActivityData = Boolean(dayTraining?.hasActivityData)
  const hasWellnessData =
    hrvToday !== null ||
    hrv7d !== null ||
    rhrToday !== null ||
    rhr7d !== null ||
    sleepTodaySeconds !== null ||
    sleep7dHours !== null ||
    weightTodayKg !== null ||
    wellnessItems.length > 0

  const tsb = dayTraining?.tsb ?? null
  const ctl = dayTraining?.ctl ?? null
  const atl = dayTraining?.atl ?? null
  const tsbPercent = dayTraining?.tsbPercent ?? null
  const riddenLoad = dayTraining?.riddenLoad ?? 0
  const unknownLoadCount = dayTraining?.unknownLoadCount ?? 0
  const plannedRemainingLoad = sumTodayPlannedRemainingLoad(plannedItems, today)

  const advice = synthesizeAdvice({
    hasActivityData,
    hasWellnessData,
    tsb,
    hrvToday,
    hrv7d,
    hrvBand,
    hrvSampleCount,
    rhrToday,
    rhr7d,
    rhrBand,
    rhrSampleCount
  })

  return {
    day: dayTraining?.day ?? today,
    syncedAt,
    source,
    stale,
    hasActivityData,
    hasWellnessData,
    ctl,
    atl,
    tsb,
    tsbPercent,
    riddenLoad,
    unknownLoadCount,
    plannedRemainingLoad,
    statusLabel: statusBadgeLabel(tsb),
    statusTone: statusHeroTone(tsb),
    hrvToday,
    hrv7d,
    hrvBand,
    hrvSampleCount,
    rhrToday,
    rhr7d,
    rhrBand,
    rhrSampleCount,
    sleepTodaySeconds,
    sleep7dHours,
    weightTodayKg,
    weight7dKg,
    advice
  }
}

async function readBoundedJson(response: Response): Promise<unknown> {
  const contentLength = Number(response.headers.get('content-length'))
  if (Number.isFinite(contentLength) && contentLength > MAX_BYTES) {
    void response.body?.cancel().catch(() => {})
    throw new Error('TODAY_STATUS_TOO_LARGE')
  }
  const reader = response.body?.getReader()
  if (!reader) throw new Error('INVALID_TODAY_STATUS_RESPONSE')
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > MAX_BYTES) throw new Error('TODAY_STATUS_TOO_LARGE')
      chunks.push(value)
    }
    return JSON.parse(Buffer.concat(chunks, size).toString('utf8'))
  } finally {
    void reader.cancel().catch(() => {})
  }
}

export type TodayStatusServiceOptions = {
  userData: string
  identity?: IdentityPort | null
  coreOrigin?: string
  allowLoopback?: boolean
  plannedWorkoutsSync?: Pick<PlannedWorkoutsSyncService, 'getCached'> | null
  fetch?: typeof fetch
  now?: () => Date
  publish?(snapshot: TodayStatusSnapshot): void
}

/**
 * Main-process Today Status aggregator (0 backend changes):
 * - Fetches GET /platform/api/v1/main/day-training?fromDay={today}&toDay={today}&includeActivities=false
 * - Fetches GET /platform/api/v1/main/athlete/wellness?from={today-60d}&to={today}
 * - Merges cached planned workouts for today's remaining planned load
 * - Caches per-owner to userData/<ownerScope>/today-status-cache.json for 0ms offline reads
 */
export class TodayStatusService {
  private identity: IdentityPort | null
  private coreOrigin: URL
  private readonly plannedWorkoutsSync: Pick<PlannedWorkoutsSyncService, 'getCached'> | null
  private readonly fetcher: typeof fetch
  private readonly now: () => Date
  private readonly publish?: (snapshot: TodayStatusSnapshot) => void
  private cachedInMemory: { userId: string; epoch: number; snapshot: TodayStatusSnapshot } | null = null
  private pending: { key: string; work: Promise<TodayStatusSnapshot> } | null = null

  constructor(private readonly options: TodayStatusServiceOptions) {
    this.identity = options.identity ?? null
    this.coreOrigin = validatePlatformOrigin(
      options.coreOrigin ?? platformOriginDefault,
      Boolean(options.allowLoopback)
    )
    this.plannedWorkoutsSync = options.plannedWorkoutsSync ?? null
    this.fetcher = options.fetch ?? fetch
    this.now = options.now ?? (() => new Date())
    this.publish = options.publish
  }

  connect(identity: IdentityPort, coreOrigin: string, allowLoopback = false): void {
    this.identity = identity
    this.coreOrigin = validatePlatformOrigin(coreOrigin, allowLoopback)
  }

  disconnect(): void {
    this.identity = null
    this.cachedInMemory = null
  }

  clearProjection(): TodayStatusSnapshot {
    this.cachedInMemory = null
    const today = formatLocalYmd(this.now())
    return buildTodayStatusSnapshot({
      today,
      syncedAt: null,
      source: 'empty',
      stale: false,
      dayTraining: null,
      wellnessItems: [],
      plannedItems: []
    })
  }

  cachePath(userId: string): string {
    return join(ownerDirectory(this.options.userData, userScope(userId)), 'today-status-cache.json')
  }

  private identityKey(state: IdentityState | null): string {
    if (!state) return 'none'
    return JSON.stringify([state.status, state.epoch, state.user?.id, state.offlineAccountHint?.userId])
  }

  private activeUserId(state: IdentityState | null): string | null {
    if (!state) return null
    const id =
      state.status === 'ready'
        ? state.user?.id
        : state.status === 'unavailable'
          ? state.offlineAccountHint?.userId
          : null
    return canonicalUserId(id) ? id! : null
  }

  private readPlannedItems(userId: string | null): PlannedWorkoutItem[] {
    if (!userId || !this.plannedWorkoutsSync) return []
    try {
      return this.plannedWorkoutsSync.getCached(userId).items
    } catch {
      return []
    }
  }

  private async readDiskCache(userId: string): Promise<CachedTodayStatusFile | null> {
    const raw = object(await readLocalJson(this.cachePath(userId)))
    if (!raw || raw.version !== 1 || typeof raw.day !== 'string' || !YMD_RE.test(raw.day) || !isIsoDate(raw.syncedAt)) {
      return null
    }
    const dayTrainingObj = object(raw.dayTraining)
    const dayTraining: RawDayTrainingSlice | null = dayTrainingObj
      ? {
          day: typeof dayTrainingObj.day === 'string' && YMD_RE.test(dayTrainingObj.day) ? dayTrainingObj.day : raw.day,
          hasActivityData: Boolean(dayTrainingObj.hasActivityData),
          ctl: parseNumeric(dayTrainingObj.ctl),
          atl: parseNumeric(dayTrainingObj.atl),
          tsb: parseNumeric(dayTrainingObj.tsb),
          tsbPercent: parseNumeric(dayTrainingObj.tsbPercent),
          riddenLoad: Math.max(0, Math.round(parseNumeric(dayTrainingObj.riddenLoad) ?? 0)),
          unknownLoadCount: Math.max(0, Math.round(parseNumeric(dayTrainingObj.unknownLoadCount) ?? 0))
        }
      : null
    const wellnessItems = parseWellnessItemsPayload(raw.wellnessItems)
    return {
      version: 1,
      day: raw.day,
      syncedAt: raw.syncedAt,
      dayTraining,
      wellnessItems
    }
  }

  async get(): Promise<TodayStatusSnapshot> {
    const state = this.identity?.snapshot() ?? null
    const userId = this.activeUserId(state)
    const today = formatLocalYmd(this.now())
    if (!userId) {
      return buildTodayStatusSnapshot({
        today,
        syncedAt: null,
        source: 'empty',
        stale: false,
        dayTraining: null,
        wellnessItems: [],
        plannedItems: []
      })
    }
    const plannedItems = this.readPlannedItems(userId)
    if (
      state?.status === 'ready' &&
      this.cachedInMemory &&
      this.cachedInMemory.userId === userId &&
      this.cachedInMemory.epoch === state.epoch &&
      this.cachedInMemory.snapshot.day === today
    ) {
      const updatedPlannedLoad = sumTodayPlannedRemainingLoad(plannedItems, today)
      if (this.cachedInMemory.snapshot.plannedRemainingLoad !== updatedPlannedLoad) {
        const refreshed: TodayStatusSnapshot = {
          ...this.cachedInMemory.snapshot,
          plannedRemainingLoad: updatedPlannedLoad
        }
        this.cachedInMemory = { userId, epoch: state.epoch, snapshot: refreshed }
        return refreshed
      }
      return this.cachedInMemory.snapshot
    }

    const disk = await this.readDiskCache(userId)
    if (disk) {
      return buildTodayStatusSnapshot({
        today,
        syncedAt: disk.syncedAt,
        source: 'cache',
        stale: true,
        dayTraining: disk.dayTraining,
        wellnessItems: disk.wellnessItems,
        plannedItems
      })
    }

    return buildTodayStatusSnapshot({
      today,
      syncedAt: null,
      source: 'empty',
      stale: state?.status === 'unavailable',
      dayTraining: null,
      wellnessItems: [],
      plannedItems
    })
  }

  refresh(): Promise<TodayStatusSnapshot> {
    const state = this.identity?.snapshot() ?? null
    const key = this.identityKey(state)
    if (this.pending?.key === key) return this.pending.work
    const work = this.sync(state)
    this.pending = { key, work }
    void work.finally(() => {
      if (this.pending?.work === work) this.pending = null
    }).catch(() => {})
    return work
  }

  private async fetchJsonWithAuth(
    state: IdentityState,
    url: URL
  ): Promise<{ status: number; body: unknown }> {
    const identity = this.identity!
    const userId = state.user?.id
    const attempt = () =>
      identity.withAuthorization(async (authorization, authorized) => {
        if (authorized.epoch !== state.epoch || authorized.user?.id !== userId) {
          throw new Error('IDENTITY_CHANGED')
        }
        const response = await this.fetcher(url.href, {
          method: 'GET',
          headers: { authorization, accept: 'application/json' },
          signal: AbortSignal.timeout(TIMEOUT_MS),
          redirect: 'error'
        })
        if (response.redirected || (response.status >= 300 && response.status < 400)) {
          void response.body?.cancel().catch(() => {})
          throw new Error('PLATFORM_REDIRECT_REFUSED')
        }
        if (!response.ok) {
          void response.body?.cancel().catch(() => {})
          return { status: response.status, body: null }
        }
        return { status: response.status, body: await readBoundedJson(response) }
      })

    let res = await attempt()
    if (res.status === 401 && this.identityKey(state) === this.identityKey(identity.snapshot())) {
      await identity.check(true)
      if (this.identityKey(state) !== this.identityKey(identity.snapshot())) {
        throw new Error('IDENTITY_CHANGED')
      }
      res = await attempt()
    }
    return res
  }

  private async sync(state: IdentityState | null): Promise<TodayStatusSnapshot> {
    if (!this.identity || !state || state.status !== 'ready' || !canonicalUserId(state.user?.id)) {
      const fallback = await this.get()
      this.publish?.(fallback)
      return fallback
    }
    const userId = state.user!.id
    const isCurrent = () => this.identityKey(state) === this.identityKey(this.identity?.snapshot() ?? null)
    const today = formatLocalYmd(this.now())
    const fromWellness = moveDay(today, -WELLNESS_WINDOW_DAYS)

    const dayTrainingUrl = new URL('/platform/api/v1/main/day-training', this.coreOrigin)
    dayTrainingUrl.searchParams.set('fromDay', today)
    dayTrainingUrl.searchParams.set('toDay', today)
    dayTrainingUrl.searchParams.set('includeActivities', 'false')

    const wellnessUrl = new URL('/platform/api/v1/main/athlete/wellness', this.coreOrigin)
    wellnessUrl.searchParams.set('from', fromWellness)
    wellnessUrl.searchParams.set('to', today)

    try {
      const [dayRes, wellnessRes] = await Promise.allSettled([
        this.fetchJsonWithAuth(state, dayTrainingUrl),
        this.fetchJsonWithAuth(state, wellnessUrl)
      ])
      if (!isCurrent()) return this.get()

      const dayOk =
        dayRes.status === 'fulfilled' && dayRes.value.status >= 200 && dayRes.value.status < 300
      const wellnessOk =
        wellnessRes.status === 'fulfilled' && wellnessRes.value.status >= 200 && wellnessRes.value.status < 300

      if (!dayOk && !wellnessOk) {
        const prior = await this.get()
        const staleSnapshot: TodayStatusSnapshot = { ...prior, stale: true }
        this.publish?.(staleSnapshot)
        return staleSnapshot
      }

      const existingDisk = await this.readDiskCache(userId)
      const dayTraining = dayOk
        ? parseDayTrainingPayload(dayRes.value.body, today)
        : existingDisk?.dayTraining ?? null
      const wellnessItems = wellnessOk
        ? parseWellnessItemsPayload(wellnessRes.value.body)
        : existingDisk?.wellnessItems ?? []

      const syncedAt = this.now().toISOString()
      const plannedItems = this.readPlannedItems(userId)
      const snapshot = buildTodayStatusSnapshot({
        today,
        syncedAt,
        source: 'cloud',
        stale: !dayOk || !wellnessOk,
        dayTraining,
        wellnessItems,
        plannedItems
      })

      const cacheDoc: CachedTodayStatusFile = {
        version: 1,
        day: today,
        syncedAt,
        dayTraining,
        wellnessItems
      }
      await writeLocalJson(this.cachePath(userId), cacheDoc).catch(() => {})
      if (!isCurrent()) return this.get()
      this.cachedInMemory = { userId, epoch: state.epoch, snapshot }
      this.publish?.(snapshot)
      return snapshot
    } catch {
      const prior = await this.get()
      const staleSnapshot: TodayStatusSnapshot = { ...prior, stale: true }
      this.publish?.(staleSnapshot)
      return staleSnapshot
    }
  }
}
