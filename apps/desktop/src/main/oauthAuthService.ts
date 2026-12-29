import { platformOriginDefault, apiOriginDefault } from '../shared/buildIdentity'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { validatePlatformOrigin } from './externalLinks'
import { object } from './localJson'
import type { OAuthSessionRecord, OAuthTokenStore } from './oauthTokenStore'

export const DEFAULT_OAUTH_PLATFORM_ORIGIN = platformOriginDefault
export const DEFAULT_OAUTH_API_ORIGIN = apiOriginDefault
export const DEFAULT_OAUTH_RESOURCE = apiOriginDefault + '/mcp'
export const DEFAULT_OAUTH_CLIENT_NAME = 'CycleStop Desktop'
export const DEFAULT_OAUTH_SCOPES = [
  'read:profile',
  'read:training_load',
  'read:activities',
  'write:profile',
  'write:activities',
  'read:workouts',
  'write:workouts',
  'desktop:embed'
] as const

export const DEFAULT_REFRESH_SKEW_MS = 120_000
export const DEFAULT_CALLBACK_TIMEOUT_MS = 5 * 60 * 1000
const DEFAULT_HTTP_TIMEOUT_MS = 15_000
const REVOKE_TIMEOUT_MS = 5_000
const DEFAULT_ACCESS_TOKEN_TTL_SECONDS = 24 * 60 * 60

export type OAuthErrorCode =
  | 'OAUTH_DCR_FAILED'
  | 'OAUTH_STATE_MISMATCH'
  | 'OAUTH_CALLBACK_ERROR'
  | 'OAUTH_CALLBACK_TIMEOUT'
  | 'OAUTH_CALLBACK_CANCELLED'
  | 'OAUTH_TOKEN_EXCHANGE_FAILED'
  | 'OAUTH_SESSION_REVOKED'
  | 'OAUTH_REFRESH_UNAVAILABLE'
  | 'OAUTH_REDIRECT_REFUSED'

export class OAuthError extends Error {
  constructor(
    readonly code: OAuthErrorCode,
    message?: string
  ) {
    super(message ?? code)
    this.name = 'OAuthError'
  }
}

export type PkcePair = {
  codeVerifier: string
  codeChallenge: string
  codeChallengeMethod: 'S256'
}

export function generatePkcePair(): PkcePair {
  const codeVerifier = randomBytes(32).toString('base64url')
  const codeChallenge = createHash('sha256').update(codeVerifier, 'ascii').digest('base64url')
  return { codeVerifier, codeChallenge, codeChallengeMethod: 'S256' }
}

export function generateOAuthState(): string {
  return randomBytes(32).toString('base64url')
}

function safeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8')
  const bufB = Buffer.from(b, 'utf8')
  if (bufA.byteLength !== bufB.byteLength) return false
  return timingSafeEqual(bufA, bufB)
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * Kinetic Editorial T1 bone-white light HTML page returned on loopback OAuth callback.
 */
export function renderOAuthCallbackHtml(options: { ok: boolean; detail?: string }): string {
  const title = options.ok ? '授权已完成' : '授权未完成'
  const subtitle = options.ok
    ? 'CycleStop 桌面端已收到安全授权，你现在可以关闭此标签页并返回桌面端。'
    : `授权过程中断（${escapeHtml(options.detail ?? '请返回桌面端重新发起登录')}），你可以关闭此标签页后重试。`
  const badge = options.ok ? 'AUTHORIZED' : 'ACTION REQUIRED'
  const accent = options.ok ? '#1E6B52' : '#B42318'

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>CycleStop — ${title}</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    min-height: 100vh;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 32px 20px;
    background: #F5F4F0;
    color: #141413;
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "PingFang SC", "Helvetica Neue", "Segoe UI", "Microsoft YaHei UI", "Microsoft YaHei", sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  main {
    width: 100%;
    max-width: 460px;
    background: #FAF9F6;
    border: 1px solid #E5E2DA;
    border-radius: 16px;
    padding: 36px 32px;
    box-shadow: 0 10px 30px rgba(20, 20, 19, 0.05);
  }
  .eyebrow {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.14em;
    color: ${accent};
    margin-bottom: 18px;
  }
  .dot {
    width: 7px;
    height: 7px;
    border-radius: 999px;
    background: ${accent};
  }
  h1 {
    margin: 0 0 12px;
    font-size: 26px;
    line-height: 1.25;
    font-weight: 650;
    letter-spacing: -0.02em;
    color: #141413;
  }
  p {
    margin: 0;
    font-size: 15px;
    line-height: 1.65;
    color: #52514B;
  }
  footer {
    margin-top: 28px;
    padding-top: 16px;
    border-top: 1px solid #EAE7DF;
    font-size: 12px;
    letter-spacing: 0.04em;
    color: #7D7B72;
  }
</style>
</head>
<body>
  <main>
    <div class="eyebrow"><span class="dot"></span>${badge}</div>
    <h1>${title}</h1>
    <p>${subtitle}</p>
    <footer>CycleStop Desktop · OAuth 2.1 PKCE</footer>
  </main>
</body>
</html>`
}

type TokenResponse = {
  accessToken: string
  refreshToken?: string
  expiresInSeconds: number
  scopes?: string[]
}

function parseTokenResponse(body: unknown): TokenResponse | null {
  const item = object(body)
  if (!item || typeof item.access_token !== 'string' || item.access_token.length === 0) return null
  if (/[\r\n\u0000]/.test(item.access_token)) return null
  const refreshToken = typeof item.refresh_token === 'string' && item.refresh_token.length > 0 && !/[\r\n\u0000]/.test(item.refresh_token)
    ? item.refresh_token
    : undefined
  const rawExpires = item.expires_in
  const expiresInSeconds = typeof rawExpires === 'number' && Number.isFinite(rawExpires) && rawExpires > 0
    ? rawExpires
    : DEFAULT_ACCESS_TOKEN_TTL_SECONDS
  const scopes = typeof item.scope === 'string' && item.scope.trim().length > 0
    ? item.scope.trim().split(/\s+/)
    : undefined
  return { accessToken: item.access_token, refreshToken, expiresInSeconds, scopes }
}

export type OAuthOpenExternalContext = {
  callbackUrl: string
  cancel: () => void
}

export type OAuthAuthServiceOptions = {
  tokenStore: Pick<OAuthTokenStore, 'read' | 'write' | 'clear'>
  community?: boolean
  issuer?: string
  openExternal(url: string, context?: OAuthOpenExternalContext): Promise<void>
  platformOrigin?: string
  apiOrigin?: string
  resource?: string
  scopes?: readonly string[]
  allowLoopback?: boolean
  clientId?: string
  disableDcr?: boolean
  fetch?: typeof fetch
  now?: () => number
  refreshSkewMs?: number
  callbackTimeoutMs?: number
  httpTimeoutMs?: number
}

type ActiveLogin = {
  server: Server
  cancel: (error: Error) => void
  promise: Promise<OAuthSessionRecord>
}

export class OAuthAuthService {
  readonly platformUrl: URL
  readonly apiUrl: URL
  readonly resource: string
  readonly scopes: readonly string[]
  private readonly fetcher: typeof fetch
  private readonly now: () => number
  private readonly refreshSkewMs: number
  private readonly callbackTimeoutMs: number
  private readonly httpTimeoutMs: number
  private refreshInFlight: Promise<string> | null = null
  private generation = 0
  private activeLogin: ActiveLogin | null = null
  private cachedClientId: string | null = null
  private cachedClientRedirectUri: string | null = null

  constructor(private readonly options: OAuthAuthServiceOptions) {
    const allowLoopback = Boolean(options.allowLoopback)
    this.platformUrl = validatePlatformOrigin(options.platformOrigin ?? DEFAULT_OAUTH_PLATFORM_ORIGIN, allowLoopback)
    this.apiUrl = validatePlatformOrigin(options.apiOrigin ?? DEFAULT_OAUTH_API_ORIGIN, allowLoopback)
    this.resource = options.resource ?? DEFAULT_OAUTH_RESOURCE
    this.scopes = options.scopes ?? DEFAULT_OAUTH_SCOPES
    this.fetcher = options.fetch ?? fetch
    this.now = options.now ?? (() => Date.now())
    this.refreshSkewMs = options.refreshSkewMs ?? DEFAULT_REFRESH_SKEW_MS
    this.callbackTimeoutMs = options.callbackTimeoutMs ?? DEFAULT_CALLBACK_TIMEOUT_MS
    this.httpTimeoutMs = options.httpTimeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS
  }

  async hasSession(): Promise<boolean> {
    return (await this.options.tokenStore.read()) !== null
  }

  async getSession(): Promise<OAuthSessionRecord | null> {
    return this.options.tokenStore.read()
  }

  private async registerClient(callbackUrl: string): Promise<string> {
    const registerUrl = new URL('/oauth/register', this.apiUrl).href
    const response = await this.fetcher(registerUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json'
      },
      body: JSON.stringify({
        client_name: DEFAULT_OAUTH_CLIENT_NAME,
        redirect_uris: [callbackUrl],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none'
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(this.httpTimeoutMs)
    })
    if (response.redirected || (response.status >= 300 && response.status < 400)) {
      throw new OAuthError('OAUTH_REDIRECT_REFUSED')
    }
    if (!response.ok) {
      throw new OAuthError('OAUTH_DCR_FAILED', `DCR failed with HTTP ${response.status}`)
    }
    const body = object(await response.json().catch(() => null))
    const clientId = body?.client_id
    if (typeof clientId !== 'string' || clientId.trim().length === 0) {
      throw new OAuthError('OAUTH_DCR_FAILED', 'Missing client_id in DCR response')
    }
    this.cachedClientId = clientId.trim()
    this.cachedClientRedirectUri = callbackUrl
    return this.cachedClientId
  }

  private async exchangeCode(params: {
    clientId: string
    code: string
    redirectUri: string
    current: () => boolean
    codeVerifier: string
  }): Promise<OAuthSessionRecord> {
    const tokenUrl = new URL('/oauth/token', this.apiUrl).href
    const form = new URLSearchParams({
      grant_type: 'authorization_code',
      code: params.code,
      redirect_uri: params.redirectUri,
      client_id: params.clientId,
      code_verifier: params.codeVerifier,
      resource: this.resource
    })
    const response = await this.fetcher(tokenUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        accept: 'application/json'
      },
      body: form.toString(),
      redirect: 'error',
      signal: AbortSignal.timeout(this.httpTimeoutMs)
    })
    if (response.redirected || (response.status >= 300 && response.status < 400)) {
      throw new OAuthError('OAUTH_REDIRECT_REFUSED')
    }
    if (!response.ok) {
      throw new OAuthError('OAUTH_TOKEN_EXCHANGE_FAILED', `Token exchange failed with HTTP ${response.status}`)
    }
    const parsed = parseTokenResponse(await response.json().catch(() => null))
    if (!parsed || !parsed.refreshToken) {
      throw new OAuthError('OAUTH_TOKEN_EXCHANGE_FAILED', 'Invalid token exchange response')
    }
    const record: OAuthSessionRecord = {
      clientId: params.clientId,
      redirectUriBase: this.options.community ? 'http://127.0.0.1/callback' : 'http://127.0.0.1/oauth/callback',
      accessToken: parsed.accessToken,
      refreshToken: parsed.refreshToken,
      expiresAt: this.now() + parsed.expiresInSeconds * 1000,
      scopes: parsed.scopes ?? [...this.scopes],
      issuer: this.options.issuer ?? this.apiUrl.origin
    }
    this.validateGrant(record.scopes)
    if (!params.current()) throw new OAuthError('OAUTH_CALLBACK_CANCELLED')
    await this.options.tokenStore.write(record)
    return record
  }

  /**
   * Starts interactive OAuth 2.1 PKCE login using the system browser + ephemeral 127.0.0.1 loopback callback.
   */
  async login(): Promise<OAuthSessionRecord> {
    if (this.activeLogin) {
      this.activeLogin.cancel(new OAuthError('OAUTH_CALLBACK_CANCELLED'))
      this.activeLogin = null
    }

    const generation = ++this.generation
    const callbackPath = this.options.community ? '/callback' : '/oauth/callback'
    let consumed = false
    const pkce = generatePkcePair()
    const expectedState = generateOAuthState()
    let settled = false
    let resolveLogin!: (record: OAuthSessionRecord) => void
    let rejectLogin!: (error: Error) => void

    const promise = new Promise<OAuthSessionRecord>((resolve, reject) => {
      resolveLogin = resolve
      rejectLogin = reject
    })
    // Prevent spurious unhandledRejection if loopback callback settles before openExternal resolves.
    void promise.catch(() => {})

    let clientId = ''
    let callbackUrl = ''
    let timeoutHandle: ReturnType<typeof setTimeout> | null = null

    const closeServer = (server: Server) => {
      if (timeoutHandle) {
        clearTimeout(timeoutHandle)
        timeoutHandle = null
      }
      try {
        server.close()
        server.closeAllConnections?.()
      } catch {
        // Ignore close errors on already-closed servers.
      }
    }

    const sendHtml = (res: ServerResponse, statusCode: number, ok: boolean, detail?: string) => {
      const html = renderOAuthCallbackHtml({ ok, detail })
      res.writeHead(statusCode, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'",
        'x-content-type-options': 'nosniff'
      })
      res.end(html)
    }

    const finishSuccess = (server: Server, record: OAuthSessionRecord) => {
      if (settled) return
      settled = true
      if (this.activeLogin?.server === server) this.activeLogin = null
      closeServer(server)
      resolveLogin(record)
    }

    const finishError = (server: Server, error: Error) => {
      if (settled) return
      settled = true
      if (this.activeLogin?.server === server) this.activeLogin = null
      closeServer(server)
      rejectLogin(error)
    }

    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      const raw = req.url ?? ''
      if (settled || consumed || req.method !== 'GET' || !callbackUrl ||
          req.headers.host !== new URL(callbackUrl).host || raw.split('?')[0] !== callbackPath || raw.includes('#')) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('Not Found')
        return
      }
      const reqUrl = new URL(raw, callbackUrl)
      const errorParam = reqUrl.searchParams.get('error')
      const stateParam = reqUrl.searchParams.get('state')
      const codeParam = reqUrl.searchParams.get('code')

      if (this.options.community && (reqUrl.searchParams.getAll('state').length !== 1 ||
          reqUrl.searchParams.getAll('code').length > 1 || !stateParam || !safeEqualStrings(stateParam, expectedState) ||
          (reqUrl.searchParams.has('iss') && (reqUrl.searchParams.getAll('iss').length !== 1 ||
            reqUrl.searchParams.get('iss') !== this.options.issuer)))) {
        sendHtml(res, 400, false, '状态校验失败')
        finishError(server, new OAuthError('OAUTH_STATE_MISMATCH'))
        return
      }
      consumed = true
      if (errorParam) {
        const description = reqUrl.searchParams.get('error_description') ?? errorParam
        sendHtml(res, 400, false, description)
        finishError(server, new OAuthError('OAUTH_CALLBACK_ERROR', description))
        return
      }
      if (!stateParam || !safeEqualStrings(stateParam, expectedState)) {
        sendHtml(res, 400, false, '状态校验失败')
        finishError(server, new OAuthError('OAUTH_STATE_MISMATCH'))
        return
      }
      if (!codeParam || codeParam.trim().length === 0) {
        sendHtml(res, 400, false, '缺少授权码')
        finishError(server, new OAuthError('OAUTH_CALLBACK_ERROR', 'Missing authorization code'))
        return
      }

      void this.exchangeCode({
        current: () => !settled && generation === this.generation,
        clientId,
        code: codeParam,
        redirectUri: callbackUrl,
        codeVerifier: pkce.codeVerifier
      }).then(
        (record) => {
          sendHtml(res, 200, true)
          finishSuccess(server, record)
        },
        (error: unknown) => {
          sendHtml(res, 500, false, '令牌换取失败，请返回桌面端重试')
          finishError(server, error instanceof Error ? error : new OAuthError('OAUTH_TOKEN_EXCHANGE_FAILED'))
        }
      )
    })

    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(0, '127.0.0.1', () => {
          server.removeListener('error', reject)
          resolve()
        })
      })
      const address = server.address() as AddressInfo
      callbackUrl = `http://127.0.0.1:${address.port}${callbackPath}`
      if (generation !== this.generation) throw new OAuthError('OAUTH_CALLBACK_CANCELLED')

      if (this.options.clientId?.trim()) {
        clientId = this.options.clientId.trim()
      } else if (this.options.disableDcr || this.options.community) {
        throw new OAuthError('OAUTH_DCR_FAILED', 'Static client_id is required when DCR is disabled')
      } else if (this.cachedClientId && this.cachedClientRedirectUri === callbackUrl) {
        clientId = this.cachedClientId
      } else {
        clientId = await this.registerClient(callbackUrl)
      }

      const authUrl = new URL('/oauth/authorize', this.platformUrl)
      authUrl.searchParams.set('response_type', 'code')
      authUrl.searchParams.set('client_id', clientId)
      authUrl.searchParams.set('redirect_uri', callbackUrl)
      authUrl.searchParams.set('scope', this.scopes.join(' '))
      authUrl.searchParams.set('state', expectedState)
      authUrl.searchParams.set('code_challenge', pkce.codeChallenge)
      authUrl.searchParams.set('code_challenge_method', pkce.codeChallengeMethod)
      authUrl.searchParams.set('resource', this.resource)

      this.activeLogin = {
        server,
        cancel: (error: Error) => finishError(server, error),
        promise
      }

      timeoutHandle = setTimeout(() => {
        finishError(server, new OAuthError('OAUTH_CALLBACK_TIMEOUT'))
      }, this.callbackTimeoutMs)
      timeoutHandle.unref?.()

      await this.options.openExternal(authUrl.href, {
        callbackUrl,
        cancel: () => this.cancelActiveLogin()
      })
      return await promise
    } catch (error) {
      finishError(server, error instanceof Error ? error : new Error(String(error)))
      throw error
    }
  }

  /**
   * Single-flight access token retrieval. Automatically refreshes when within refreshSkewMs (120s)
   * of expiry or when forceRefresh is true, persisting rotated refresh_token atomically.
   */
  private validateGrant(scopes: readonly string[]) {
    if (this.options.community && (scopes.some(scope => !this.scopes.includes(scope)) ||
        this.scopes.some(scope => !scopes.includes(scope)))) throw new OAuthError('OAUTH_TOKEN_EXCHANGE_FAILED')
  }

  async getValidAccessToken(forceRefresh = false): Promise<string | null> {
    const generation = this.generation
    const session = await this.options.tokenStore.read()
    if (!session || generation !== this.generation) return null

    if (!forceRefresh && session.expiresAt - this.now() > this.refreshSkewMs) {
      return session.accessToken
    }

    if (this.refreshInFlight) {
      return this.refreshInFlight
    }

    const work = this.refreshSession(session, generation)
    this.refreshInFlight = work
    try {
      return await work
    } finally {
      if (this.refreshInFlight === work) {
        this.refreshInFlight = null
      }
    }
  }

  private async refreshSession(session: OAuthSessionRecord, generation: number): Promise<string> {
    const tokenUrl = new URL('/oauth/token', this.apiUrl).href
    const form = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: session.refreshToken,
      client_id: session.clientId,
      resource: this.resource
    })

    let response: Response
    try {
      response = await this.fetcher(tokenUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          accept: 'application/json'
        },
        body: form.toString(),
        redirect: 'error',
        signal: AbortSignal.timeout(this.httpTimeoutMs)
      })
    } catch {
      // Network offline / timeout: preserve local encrypted store & offline account hint.
      throw new OAuthError('OAUTH_REFRESH_UNAVAILABLE')
    }

    if (response.redirected || (response.status >= 300 && response.status < 400)) {
      throw new OAuthError('OAUTH_REDIRECT_REFUSED')
    }

    if (generation !== this.generation) throw new OAuthError('OAUTH_SESSION_REVOKED')
    if (response.status === 400 || response.status === 401) {
      await this.options.tokenStore.clear().catch(() => {})
      throw new OAuthError('OAUTH_SESSION_REVOKED')
    }

    if (!response.ok) {
      throw new OAuthError('OAUTH_REFRESH_UNAVAILABLE', `Token refresh failed with HTTP ${response.status}`)
    }

    const parsed = parseTokenResponse(await response.json().catch(() => null))
    if (!parsed) {
      throw new OAuthError('OAUTH_REFRESH_UNAVAILABLE', 'Invalid token refresh response')
    }

    const rotated: OAuthSessionRecord = {
      ...session,
      accessToken: parsed.accessToken,
      refreshToken: parsed.refreshToken ?? session.refreshToken,
      expiresAt: this.now() + parsed.expiresInSeconds * 1000,
      scopes: parsed.scopes ?? session.scopes
    }
    if (generation !== this.generation) throw new OAuthError('OAUTH_SESSION_REVOKED')
    if (this.options.community && (!parsed.refreshToken || parsed.refreshToken === session.refreshToken)) {
      throw new OAuthError('OAUTH_REFRESH_UNAVAILABLE')
    }
    this.validateGrant(rotated.scopes)
    await this.options.tokenStore.write(rotated)
    return rotated.accessToken
  }

  /**
   * Atomically clears local encrypted storage and best-effort revokes the refresh token family.
   */
  async logout(): Promise<void> {
    this.generation++
    const existing = await this.options.tokenStore.read().catch(() => null)
    if (this.activeLogin) {
      this.activeLogin.cancel(new OAuthError('OAUTH_CALLBACK_CANCELLED'))
      this.activeLogin = null
    }
    this.refreshInFlight = null
    await this.options.tokenStore.clear()

    if (!existing) return
    const revokeUrl = new URL('/oauth/revoke', this.apiUrl).href
    const form = new URLSearchParams({
      token: existing.refreshToken,
      token_type_hint: 'refresh_token',
      client_id: existing.clientId
    })
    try {
      await this.fetcher(revokeUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          accept: 'application/json'
        },
        body: form.toString(),
        redirect: 'error',
        signal: AbortSignal.timeout(REVOKE_TIMEOUT_MS)
      })
    } catch {
      // Best-effort revoke; local session is already atomically cleared.
    }
  }

  cancelActiveLogin(): boolean {
    if (!this.activeLogin) return false
    const active = this.activeLogin
    this.activeLogin = null
    active.cancel(new OAuthError('OAUTH_CALLBACK_CANCELLED'))
    return true
  }

  dispose(): void {
    this.generation++
    this.cancelActiveLogin()
    this.refreshInFlight = null
  }
}
