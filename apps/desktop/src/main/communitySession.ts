import { communityOAuth, communityScopes } from './CommunityOAuthConfig'
import { AthleteProfileService } from './athleteProfileService'
import { IdentityError, IdentityService } from './identityService'
import { canonicalUserId, object } from './localJson'
import { OAuthAuthService } from './oauthAuthService'
import { readBoundedBootstrapJson } from './oauthIdentityPort'
import type { OAuthSessionRecord } from './oauthTokenStore'
import { userScope } from './ownerScope'

function businessId(value: unknown): value is string {
  return canonicalUserId(value) && value.length <= 20 && BigInt(value) <= 18446744073709551615n
}

interface CommunityOptions {
  userData: string
  consent(): Promise<'read' | 'upload' | null>
  openExternal(url: string): Promise<void>
  isActivityActive(): boolean
  publish(channel: string, value: unknown): void
  fetch?: typeof fetch
}

// Keep one identity epoch across successive grants. A new process always starts offline.
export class CommunitySession {
  private readonly deadlines = new Map<string, number>()
  readonly request: typeof fetch = async (input, init) => {
    const url = new URL(String(input))
    const method = init?.method ?? 'GET'
    const path = url.pathname
    const upload = path === '/platform/api/v1/main/activity-fit-uploads' && method === 'POST'
    const allowed = method === 'GET'
      ? ['/v1/me/profile', '/platform/api/v1/main/athlete', '/platform/api/v1/main/planned-workouts'].includes(path)
        || /^\/platform\/api\/v1\/workouts\/official(?:\/[a-zA-Z0-9_-]+)?$/.test(path)
      : method === 'POST' && (['/oauth/token', '/oauth/revoke', '/v1/me/admission'].includes(path)
        || (upload && this.canUpload))
    if (!allowed || !this.connected || url.origin !== communityOAuth.apiOrigin || url.username || url.password ||
        url.hash || init?.redirect !== 'error') throw new Error('COMMUNITY_REQUEST_DENIED')
    if ((this.deadlines.get(path) ?? 0) > Date.now()) throw new Error('RATE_LIMITED')
    const response = await (this.options.fetch ?? fetch)(input, init)
    if (response.status === 429) {
      const retry = response.headers.get('retry-after') ?? ''
      const until = /^\d+$/.test(retry) ? Date.now() + Number(retry) * 1000 : Date.parse(retry)
      this.deadlines.set(path, Number.isFinite(until) ? until : Date.now() + 60000)
    }
    return response
  }
  readonly identity: IdentityService
  readonly profile: AthleteProfileService
  private oauth?: OAuthAuthService
  private upload = false
  private pending = false
  private generation = 0
  private closing?: Promise<void>
  private subject?: string
  private refreshed = false

  constructor(private readonly options: CommunityOptions) {
    this.identity = new IdentityService({
      restore: async refresh => {
        this.refreshed = refresh && Boolean(this.subject)
        return Boolean(await this.oauth?.getValidAccessToken(this.refreshed))
      },
      bootstrap: () => this.bootstrap(),
      authorization: () => this.authorization(),
      logout: async () => { await this.oauth?.logout() }
    }, () => {})
    this.profile = new AthleteProfileService({
      userData: options.userData, identity: this.identity, coreOrigin: communityOAuth.apiOrigin,
      fetch: this.request, publish: value => options.publish('profile:state', value)
    })
    this.identity.subscribe(state => {
      if (!state.epoch) return
      options.publish('identity:state', this.snapshot())
      if (state.status !== 'ready') options.publish('profile:state', this.profile.clearProjection())
    })
  }

  snapshot() { return { ...this.identity.snapshot(), community: true as const } }
  get active() { return this.identity.snapshot().status === 'ready' }
  get canUpload() { return this.active && this.upload }
  get userId() { return this.identity.snapshot().user?.id ?? null }
  get owner() { const id = this.userId; return id ? userScope(id) : 'guest' as const }
  get epoch() { return this.identity.snapshot().epoch }
  get connected() { return Boolean(this.oauth) }

  async login() {
    if (this.pending || this.closing || this.options.isActivityActive() || this.active) throw new IdentityError('IDENTITY_CHANGED')
    if (this.connected) await this.logout()
    if (this.pending || this.closing) throw new IdentityError('IDENTITY_CHANGED')
    this.pending = true
    const generation = ++this.generation
    const current = () => generation === this.generation && !this.options.isActivityActive()
    try {
      const consent = await this.options.consent()
      if (!consent || !current()) return
      this.upload = consent === 'upload'
      let session: OAuthSessionRecord | null = null
      const oauth = this.oauth = new OAuthAuthService({
        ...communityOAuth, scopes: communityScopes(this.upload),
        tokenStore: {
          read: async () => session,
          write: async record => { session = record },
          clear: async () => { session = null }
        },
        fetch: this.request,
        openExternal: url => this.options.openExternal(url)
      })
      await oauth.login()
      if (!current()) throw new IdentityError('IDENTITY_CHANGED')
      await this.identity.completeInteractiveLogin(current)
      await this.profile.refresh().catch(() => {})
    } catch (error) {
      if (generation === this.generation) await this.logout()
      throw error
    } finally {
      this.pending = false
    }
  }

  logout() {
    if (this.closing) return this.closing
    this.generation++
    this.upload = false
    this.oauth?.cancelActiveLogin()
    this.closing = this.identity.logout().finally(() => {
      this.oauth?.dispose()
      this.oauth = undefined
      this.subject = undefined
      this.closing = undefined
    })
    return this.closing
  }

  private async authorization() {
    const token = await this.oauth?.getValidAccessToken()
    if (!token) throw new IdentityError('IDENTITY_UNAVAILABLE')
    return 'Bearer ' + token
  }

  private async bootstrap() {
    const generation = this.generation
    let authorization = await this.authorization()
    const request = async (path: string, method: string) => {
      const send = () => {
        if (generation !== this.generation) throw new IdentityError('IDENTITY_CHANGED')
        return this.request(communityOAuth.apiOrigin + path, {
          method, redirect: 'error', signal: AbortSignal.timeout(10000),
          ...(method === 'POST' ? { body: '{}' } : {}),
          headers: { authorization, accept: 'application/json', 'content-type': 'application/json' }
        })
      }
      let response = await send()
      if (response.status === 401 && !this.refreshed && generation === this.generation) {
        void response.body?.cancel().catch(() => {})
        this.refreshed = true
        await this.oauth?.getValidAccessToken(true)
        authorization = await this.authorization()
        response = await send()
      }
      if (response.redirected || response.status !== 200) {
        void response.body?.cancel().catch(() => {})
        throw new IdentityError(response.status === 403 ? 'PLATFORM_ACCESS_DENIED' : 'IDENTITY_UNAVAILABLE')
      }
      const { body } = await readBoundedBootstrapJson(response)
      if (generation !== this.generation) throw new IdentityError('IDENTITY_CHANGED')
      return object(body)
    }
    const admission = await request('/v1/me/admission', 'POST')
    const id = admission?.userId
    if (!businessId(id) || (this.subject && this.subject !== id) || admission?.mainAccess !== true ||
        admission.status !== 'ACTIVE' || admission.authKind !== 'community_oauth' ||
        typeof admission.displayName !== 'string' || !admission.displayName.trim() || admission.displayName.length > 128 ||
        typeof admission.effectivePlanKey !== 'string' || !admission.effectivePlanKey || !object(admission.features) ||
        admission.clientId !== communityOAuth.clientId || admission.clientCategory !== 'community') {
      throw new IdentityError('PLATFORM_ACCESS_DENIED')
    }
    const profile = await request('/v1/me/profile', 'GET')
    if (!profile || !businessId(profile.athleteId) || !businessId(profile.version) ||
        !Object.hasOwn(profile, 'ftp') || !Object.hasOwn(profile, 'weightKg')) {
      throw new IdentityError('IDENTITY_UNAVAILABLE')
    }
    this.subject = id
    return { session: { status: 'READY' }, sites: { main: { access: true } },
      user: { userId: id, status: 'ACTIVE', nickname: admission.displayName } }
  }
}
