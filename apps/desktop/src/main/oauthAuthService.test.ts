import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_OAUTH_SCOPES,
  generatePkcePair,
  OAuthAuthService,
  OAuthError
} from './oauthAuthService'
import { OAuthTokenStore, type SecretStorage } from './oauthTokenStore'

function createMockSecretStorage(): SecretStorage {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plainText: string) => Buffer.from(plainText, 'utf8'),
    decryptString: (encrypted: Buffer) => encrypted.toString('utf8')
  }
}

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'cyclekit-oauth-auth-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('OAuthAuthService', () => {
  it('generates RFC 7636 compliant PKCE S256 pair', () => {
    const pair = generatePkcePair()
    expect(pair.codeChallengeMethod).toBe('S256')
    expect(pair.codeVerifier.length).toBeGreaterThanOrEqual(43)
    const expected = createHash('sha256').update(pair.codeVerifier, 'ascii').digest('base64url')
    expect(pair.codeChallenge).toBe(expected)
    expect(pair.codeChallenge).not.toContain('=')
  })

  it('completes DCR, system browser authorize URL, loopback callback with Kinetic Editorial HTML, and token exchange', async () => {
    const store = new OAuthTokenStore(root, createMockSecretStorage())
    let dcrPayload: Record<string, unknown> | null = null
    let tokenParams: URLSearchParams | null = null
    let openedUrl = ''
    let callbackHtml = ''
    let callbackStatus = 0
    let callbackCacheControl = ''

    const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url === 'https://example.invalid/oauth/register') {
        dcrPayload = JSON.parse(String(init?.body))
        return Response.json({ client_id: 'dcr-client-42' }, { status: 201 })
      }
      if (url === 'https://example.invalid/oauth/token') {
        tokenParams = new URLSearchParams(String(init?.body))
        return Response.json({
          access_token: 'at-initial-24h',
          refresh_token: 'rt-initial-90d',
          expires_in: 86400,
          scope: DEFAULT_OAUTH_SCOPES.join(' ')
        })
      }
      throw new Error(`Unexpected fetch: ${url}`)
    })

    const service = new OAuthAuthService({
      tokenStore: store,
      fetch: mockFetch as typeof fetch,
      now: () => 1_700_000_000_000,
      openExternal: async (url: string) => {
        openedUrl = url
        const parsed = new URL(url)
        const redirectUri = parsed.searchParams.get('redirect_uri')!
        const state = parsed.searchParams.get('state')!
        // Simulate system browser redirecting back to local loopback server
        const cbRes = await fetch(`${redirectUri}?code=auth-code-999&state=${encodeURIComponent(state)}`)
        callbackStatus = cbRes.status
        callbackCacheControl = cbRes.headers.get('cache-control') ?? ''
        callbackHtml = await cbRes.text()
      }
    })

    const record = await service.login()

    expect(dcrPayload).toMatchObject({
      client_name: 'CycleStop Desktop',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none'
    })
    expect(Array.isArray((dcrPayload as unknown as { redirect_uris: string[] }).redirect_uris)).toBe(true)
    expect((dcrPayload as unknown as { redirect_uris: string[] }).redirect_uris[0]).toMatch(
      /^http:\/\/127\.0\.0\.1:\d+\/oauth\/callback$/
    )

    const authParsed = new URL(openedUrl)
    expect(authParsed.origin).toBe('https://example.invalid')
    expect(authParsed.pathname).toBe('/oauth/authorize')
    expect(authParsed.searchParams.get('response_type')).toBe('code')
    expect(authParsed.searchParams.get('client_id')).toBe('dcr-client-42')
    expect(authParsed.searchParams.get('code_challenge_method')).toBe('S256')
    expect(authParsed.searchParams.get('resource')).toBe('https://example.invalid/mcp')
    expect(authParsed.searchParams.get('scope')).toBe(DEFAULT_OAUTH_SCOPES.join(' '))

    expect(tokenParams!.get('grant_type')).toBe('authorization_code')
    expect(tokenParams!.get('code')).toBe('auth-code-999')
    expect(tokenParams!.get('client_id')).toBe('dcr-client-42')
    expect(tokenParams!.get('resource')).toBe('https://example.invalid/mcp')
    const verifier = tokenParams!.get('code_verifier')!
    expect(createHash('sha256').update(verifier, 'ascii').digest('base64url')).toBe(
      authParsed.searchParams.get('code_challenge')
    )

    expect(callbackStatus).toBe(200)
    expect(callbackCacheControl).toBe('no-store')
    expect(callbackHtml).toContain('#F5F4F0')
    expect(callbackHtml).toContain('授权已完成')
    expect(callbackHtml).toContain('CycleStop 桌面端已收到安全授权')
    expect(callbackHtml).toContain('<title>CycleStop — 授权已完成</title>')
    expect(callbackHtml).toContain('<footer>CycleStop Desktop · OAuth 2.1 PKCE</footer>')
    expect(callbackHtml).toContain('CycleStop')

    expect(record).toMatchObject({
      clientId: 'dcr-client-42',
      accessToken: 'at-initial-24h',
      refreshToken: 'rt-initial-90d',
      expiresAt: 1_700_000_000_000 + 86_400_000,
      issuer: 'https://example.invalid'
    })
    expect(await store.read()).toEqual(record)
    service.dispose()
  })

  it('rejects callback with mismatched state and closes loopback server', async () => {
    const store = new OAuthTokenStore(root, createMockSecretStorage())
    const mockFetch = vi.fn(async () => Response.json({ client_id: 'c1' }, { status: 201 }))

    const service = new OAuthAuthService({
      tokenStore: store,
      fetch: mockFetch as typeof fetch,
      openExternal: async (url: string) => {
        const redirectUri = new URL(url).searchParams.get('redirect_uri')!
        const cbRes = await fetch(`${redirectUri}?code=abc&state=tampered-state`)
        expect(cbRes.status).toBe(400)
      }
    })

    await expect(service.login()).rejects.toMatchObject({ code: 'OAUTH_STATE_MISMATCH' })
    expect(await store.read()).toBeNull()
    service.dispose()
  })

  it('coalesces concurrent getValidAccessToken refreshes (single-flight) and persists rotated refresh_token', async () => {
    const store = new OAuthTokenStore(root, createMockSecretStorage())
    let nowMs = 1_700_000_000_000
    await store.write({
      clientId: 'c-sf',
      accessToken: 'at-old',
      refreshToken: 'rt-1',
      expiresAt: nowMs + 60_000, // < 120s skew -> triggers refresh
      scopes: ['read:profile'],
      issuer: 'https://example.invalid'
    })

    let refreshCalls = 0
    const mockFetch = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      refreshCalls++
      const params = new URLSearchParams(String(init?.body))
      expect(params.get('grant_type')).toBe('refresh_token')
      expect(params.get('refresh_token')).toBe('rt-1')
      await new Promise(resolve => setTimeout(resolve, 25))
      return Response.json({
        access_token: 'at-new',
        refresh_token: 'rt-2-rotated',
        expires_in: 3600
      })
    })

    const service = new OAuthAuthService({
      tokenStore: store,
      fetch: mockFetch as typeof fetch,
      openExternal: async () => {},
      now: () => nowMs
    })

    const [t1, t2, t3] = await Promise.all([
      service.getValidAccessToken(),
      service.getValidAccessToken(),
      service.getValidAccessToken(true)
    ])

    expect(refreshCalls).toBe(1)
    expect(t1).toBe('at-new')
    expect(t2).toBe('at-new')
    expect(t3).toBe('at-new')
    expect(await store.read()).toMatchObject({
      accessToken: 'at-new',
      refreshToken: 'rt-2-rotated'
    })

    // Subsequent call within validity window does NOT hit network
    expect(await service.getValidAccessToken()).toBe('at-new')
    expect(refreshCalls).toBe(1)
  })

  it('preserves local encrypted store on network offline error during refresh, but clears on 401 revoked', async () => {
    const store = new OAuthTokenStore(root, createMockSecretStorage())
    await store.write({
      clientId: 'c-net',
      accessToken: 'at-exp',
      refreshToken: 'rt-keep',
      expiresAt: 1000,
      scopes: ['read:profile'],
      issuer: 'https://example.invalid'
    })

    const offlineFetch = vi.fn(async () => { throw new Error('ECONNREFUSED') })
    const offlineService = new OAuthAuthService({
      tokenStore: store,
      fetch: offlineFetch as typeof fetch,
      openExternal: async () => {},
      now: () => 2000
    })

    await expect(offlineService.getValidAccessToken()).rejects.toBeInstanceOf(OAuthError)
    await expect(offlineService.getValidAccessToken()).rejects.toMatchObject({ code: 'OAUTH_REFRESH_UNAVAILABLE' })
    // Local store must remain intact for offline continuity
    expect(await store.read()).not.toBeNull()

    const revokedFetch = vi.fn(async () => Response.json({ error: 'invalid_grant' }, { status: 400 }))
    const revokedService = new OAuthAuthService({
      tokenStore: store,
      fetch: revokedFetch as typeof fetch,
      openExternal: async () => {},
      now: () => 2000
    })
    await expect(revokedService.getValidAccessToken()).rejects.toMatchObject({ code: 'OAUTH_SESSION_REVOKED' })
    expect(await store.read()).toBeNull()
  })

  it('revokes refresh token on logout and atomically clears local store even if revoke network fails', async () => {
    const store = new OAuthTokenStore(root, createMockSecretStorage())
    await store.write({
      clientId: 'c-logout',
      accessToken: 'at-1',
      refreshToken: 'rt-revoke-me',
      expiresAt: Date.now() + 3600_000,
      scopes: ['read:profile'],
      issuer: 'https://example.invalid'
    })

    let revokedUrl = ''
    let revokedBody = ''
    const failingRevokeFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      revokedUrl = String(input)
      revokedBody = String(init?.body)
      throw new Error('OFFLINE')
    })

    const service = new OAuthAuthService({
      tokenStore: store,
      fetch: failingRevokeFetch as typeof fetch,
      openExternal: async () => {}
    })

    await service.logout()
    expect(await store.read()).toBeNull()
    expect(revokedUrl).toBe('https://example.invalid/oauth/revoke')
    const params = new URLSearchParams(revokedBody)
    expect(params.get('token')).toBe('rt-revoke-me')
    expect(params.get('token_type_hint')).toBe('refresh_token')
    expect(params.get('client_id')).toBe('c-logout')
  })

  it('re-registers a fresh client_id when loopback callback port changes on re-login', async () => {
    const store = new OAuthTokenStore(root, createMockSecretStorage())
    const registeredRedirectUris: string[] = []
    let dcrSeq = 0

    const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url === 'https://example.invalid/oauth/register') {
        const body = JSON.parse(String(init?.body)) as { redirect_uris: string[] }
        registeredRedirectUris.push(body.redirect_uris[0])
        dcrSeq += 1
        return Response.json({ client_id: `dcr-client-${dcrSeq}` }, { status: 201 })
      }
      if (url === 'https://example.invalid/oauth/token') {
        const params = new URLSearchParams(String(init?.body))
        return Response.json({
          access_token: `at-${params.get('client_id')}`,
          refresh_token: `rt-${params.get('client_id')}`,
          expires_in: 3600
        })
      }
      throw new Error(`Unexpected fetch: ${url}`)
    })

    const usedClientIds: string[] = []
    const service = new OAuthAuthService({
      tokenStore: store,
      fetch: mockFetch as typeof fetch,
      openExternal: async (url: string) => {
        const parsed = new URL(url)
        usedClientIds.push(parsed.searchParams.get('client_id')!)
        const redirectUri = parsed.searchParams.get('redirect_uri')!
        const state = parsed.searchParams.get('state')!
        await fetch(`${redirectUri}?code=code-${dcrSeq}&state=${encodeURIComponent(state)}`)
      }
    })

    const first = await service.login()
    const second = await service.login()

    expect(registeredRedirectUris).toHaveLength(2)
    expect(registeredRedirectUris[0]).not.toBe(registeredRedirectUris[1])
    expect(usedClientIds).toEqual(['dcr-client-1', 'dcr-client-2'])
    expect(first.clientId).toBe('dcr-client-1')
    expect(second.clientId).toBe('dcr-client-2')
    service.dispose()
  })

  it('cancels an active login immediately via cancelActiveLogin() with OAUTH_CALLBACK_CANCELLED', async () => {
    const store = new OAuthTokenStore(root, createMockSecretStorage())
    const mockFetch = vi.fn(async () => Response.json({ client_id: 'c-cancel' }, { status: 201 }))

    let capturedCancel: (() => void) | undefined
    const service = new OAuthAuthService({
      tokenStore: store,
      fetch: mockFetch as typeof fetch,
      openExternal: async (_url, context) => {
        capturedCancel = context?.cancel
      }
    })

    const loginPromise = service.login()
    // Wait a tick for DCR + openExternal to run
    await vi.waitFor(() => {
      expect(capturedCancel).toBeTypeOf('function')
    })
    expect(service.cancelActiveLogin()).toBe(true)
    expect(service.cancelActiveLogin()).toBe(false)
    await expect(loginPromise).rejects.toMatchObject({ code: 'OAUTH_CALLBACK_CANCELLED' })
    service.dispose()
  })
})
