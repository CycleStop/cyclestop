import { join } from 'node:path'
import type { AthleteFields, AthleteProfile, IdentityState } from '../shared/contracts'
import { isValidFtp } from '../shared/effectiveFtp'
import { validatePlatformOrigin } from './externalLinks'
import { AccountHintClearError } from './accountHintStore'
import type { IdentityService } from './identityService'
import { canonicalUserId, isIsoDate, object, readLocalJson, writeLocalJson } from './localJson'
import { ownerDirectory, userScope } from './ownerScope'

const MAX_BYTES = 65_536
const TIMEOUT_MS = 8_000
const finite = (value: unknown): number | null => typeof value === 'number' && Number.isFinite(value) ? value : null
const safeLabel = (value: unknown) => typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(value) ? value : null

function fields(value: unknown, fromCache = false): AthleteFields | null {
  if (value === null) return null
  const athlete = object(value)
  const power = object(athlete?.powerState)
  if (!athlete || !power || !Object.hasOwn(power, 'ftpWatts')) throw new Error('INVALID_ATHLETE_PROFILE')
  const basic = object(athlete.basicState)
  const hr = object(athlete.heartRateState)
  const weight = finite(basic?.weightKg)
  const ftp = power.ftpWatts
  const zones = power.powerZoneBoundaries
  return {
    powerState: {
      ftpWatts: isValidFtp(ftp) ? ftp : null,
      ftpOutOfRange: (ftp !== null && !isValidFtp(ftp)) || (fromCache && power.ftpOutOfRange === true),
      ftpSource: safeLabel(power.ftpSource),
      powerZoneBoundaries: Array.isArray(zones) && zones.length <= 32 && zones.every(z => finite(z) !== null) ? zones : null
    },
    basicState: { weightKg: weight !== null && weight >= 30 && weight <= 200 ? weight : null, heightCm: finite(basic?.heightCm) },
    heartRateState: hr ? Object.fromEntries(Object.entries(hr).filter(([key, v]) => /^[a-zA-Z][a-zA-Z0-9]{0,39}$/.test(key)
      && !/(?:id|token|secret|pass|cookie|auth|sdk|credential)/i.test(key)
      && (v === null || finite(v) !== null))) as Record<string, number | null> : null,
    version: finite(athlete.version) ?? (typeof athlete.version === 'string' && /^\d+$/.test(athlete.version) ? athlete.version : null),
    updatedAt: isIsoDate(athlete.updatedAt) ? athlete.updatedAt : null
  }
}

function project(athlete: AthleteFields | null, source: AthleteProfile['source'], stale: boolean,
  status: AthleteProfile['status'], error: AthleteProfile['error'] = null): AthleteProfile {
  return { status, source, stale, athlete, effectiveCloudFtpWatts: athlete?.powerState.ftpWatts ?? null,
    effectiveWeightKg: athlete?.basicState.weightKg ?? 70, ftpOutOfRange: athlete?.powerState.ftpOutOfRange ?? false, error }
}

const profileStatus = (athlete: AthleteFields | null) =>
  !athlete || (!athlete.powerState.ftpOutOfRange && athlete.powerState.ftpWatts === null) ? 'profile_incomplete' : 'ready'

async function readBounded(response: Response): Promise<unknown> {
  if (Number(response.headers.get('content-length')) > MAX_BYTES) {
    void response.body?.cancel().catch(() => {})
    throw new Error('ATHLETE_PROFILE_TOO_LARGE')
  }
  const reader = response.body?.getReader()
  if (!reader) throw new Error('INVALID_ATHLETE_RESPONSE')
  let size = 0
  const chunks: Uint8Array[] = []
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > MAX_BYTES) throw new Error('ATHLETE_PROFILE_TOO_LARGE')
      chunks.push(value)
    }
    return JSON.parse(Buffer.concat(chunks, size).toString('utf8'))
  } finally {
    void reader.cancel().catch(() => {})
  }
}

export class AthleteProfileService {
  private readonly url: URL
  private profile: { epoch: number; userId: string; value: AthleteProfile } | null = null
  private deniedEpoch: number | null = null
  private pending: { key: string; work: Promise<AthleteProfile> } | null = null

  constructor(private readonly options: {
    userData: string
    identity: Pick<IdentityService, 'snapshot' | 'withAuthorization' | 'check' | 'platformAccessDenied' | 'invalidateOnlineSession'>
    coreOrigin: string
    allowLoopback?: boolean
    fetch?: typeof fetch
    publish(value: AthleteProfile): void
  }) {
    this.url = new URL('/platform/api/v1/main/athlete', validatePlatformOrigin(options.coreOrigin, options.allowLoopback))
  }

  private path(id: string) { return join(ownerDirectory(this.options.userData, userScope(id)), 'athlete-profile-cache.json') }
  private key(state: IdentityState) {
    return JSON.stringify([state.status, state.epoch, state.user?.id, state.offlineAccountHint?.userId])
  }

  private async cached(id: string): Promise<{ athlete: AthleteFields | null; syncedAt: string | null } | null> {
    const cache = object(await readLocalJson(this.path(id)))
    if (cache?.version !== 1) return null
    try { return { athlete: fields(cache.athlete, true), syncedAt: isIsoDate(cache.syncedAt) ? cache.syncedAt : null } } catch { return null }
  }

  clearProjection(): AthleteProfile {
    this.profile = null
    return project(null, null, false, 'unauthenticated')
  }

  async get(): Promise<AthleteProfile> {
    const { identity } = this.options
    const state = identity.snapshot()
    if (state.status === 'unavailable' && !state.offlineAccountHint && state.epoch === this.deniedEpoch) {
      return project(null, null, true, 'unavailable', 'PLATFORM_ACCESS_DENIED')
    }
    const id = state.status === 'ready' ? state.user?.id : state.status === 'unavailable' ? state.offlineAccountHint?.userId : null
    if (state.status === 'ready' && this.profile?.userId === id && this.profile?.epoch === state.epoch) return this.profile.value
    if (canonicalUserId(id)) {
      const cache = await this.cached(id)
      if (this.key(state) !== this.key(identity.snapshot())) return this.get()
      if (cache) return { ...project(cache.athlete, state.status === 'ready' ? 'cloud' : 'cloud_offline_cache', true, profileStatus(cache.athlete)), syncedAt: cache.syncedAt }
    }
    return project(null, null, state.status === 'unavailable', canonicalUserId(id) ? 'unavailable' : 'unauthenticated')
  }

  refresh(): Promise<AthleteProfile> {
    const state = this.options.identity.snapshot()
    const key = this.key(state)
    if (this.pending?.key === key) return this.pending.work
    const work = this.sync(state)
    this.pending = { key, work }
    void work.finally(() => { if (this.pending?.work === work) this.pending = null }).catch(() => {})
    return work
  }

  private async sync(state: IdentityState): Promise<AthleteProfile> {
    const { identity, publish } = this.options
    const id = state.user?.id
    if (state.status !== 'ready' || !canonicalUserId(id)) return this.get()
    const isCurrent = () => this.key(state) === this.key(identity.snapshot())
    const request = () => identity.withAuthorization(async (authorization, authorized) => {
      if (authorized.epoch !== state.epoch || authorized.user?.id !== id) throw new Error('IDENTITY_CHANGED')
      const response = await (this.options.fetch ?? fetch)(this.url.href, {
        method: 'GET', headers: { authorization, accept: 'application/json' },
        signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'error'
      })
      if (response.redirected || (response.status >= 300 && response.status < 400)) {
        void response.body?.cancel().catch(() => {})
        throw new Error('PLATFORM_REDIRECT_REFUSED')
      }
      if (!response.ok) {
        void response.body?.cancel().catch(() => {})
        return { status: response.status, athlete: null }
      }
      return { status: response.status, athlete: fields(object(await readBounded(response))?.athlete) }
    })
    let value: AthleteProfile
    try {
      let response = await request()
      if (response.status === 401 && isCurrent()) {
        await identity.check(true)
        if (!isCurrent()) return this.get()
        response = await request()
      }
      if (!isCurrent()) return this.get()
      if (response.status === 401) {
        identity.invalidateOnlineSession(state.epoch)
        return this.get()
      }
      if (response.status === 403) {
        identity.platformAccessDenied(state.epoch)
        this.deniedEpoch = identity.snapshot().epoch
        value = project(null, null, true, 'unavailable', 'PLATFORM_ACCESS_DENIED')
        publish(value)
        return value
      }
      if (response.status < 200 || response.status >= 300) throw new Error('PROFILE_UNAVAILABLE')
      const syncedAt = new Date().toISOString()
      value = { ...project(response.athlete, 'cloud', false, profileStatus(response.athlete)), syncedAt }
      await writeLocalJson(this.path(id), { version: 1, athlete: response.athlete, syncedAt }).catch(() => {})
    } catch (error) {
      if (error instanceof AccountHintClearError) throw error
      const prior = await this.get()
      if (!isCurrent()) return prior
      value = { ...prior, stale: true, error: 'PROFILE_UNAVAILABLE' }
    }
    if (!isCurrent()) return this.get()
    this.profile = { userId: id, epoch: state.epoch, value }
    publish(value)
    return value
  }
}
