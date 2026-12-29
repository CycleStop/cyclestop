import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AccountHintStore } from './accountHintStore'
import { IdentityService } from './identityService'
import { OAuthAuthService } from './oauthAuthService'
import {
  ACCOUNT_PROFILE_PATH,
  OAuthIdentityPort,
  SESSION_BOOTSTRAP_PATH,
  SUPPORT_FEEDBACK_PATH
} from './oauthIdentityPort'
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
  root = await mkdtemp(join(tmpdir(), 'cyclekit-oauth-port-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('OAuthIdentityPort + IdentityService integration', () => {
  it('bootstraps via /platform/api/v1/session/bootstrap, retries once on 401, and preserves offlineAccountHint when offline', async () => {
    const store = new OAuthTokenStore(root, createMockSecretStorage())
    await store.write({
      clientId: 'c1',
      accessToken: 'at-stale',
      refreshToken: 'rt-1',
      expiresAt: Date.now() + 3600_000,
      scopes: ['read:profile'],
      issuer: 'https://example.invalid'
    })

    let bootstrapAttempts = 0
    let offline = false
    const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      if (offline) throw new Error('NETWORK_DOWN')
      if (url === 'https://example.invalid/oauth/token') {
        return Response.json({ access_token: 'at-fresh', refresh_token: 'rt-2', expires_in: 3600 })
      }
      if (url === `https://example.invalid${SESSION_BOOTSTRAP_PATH}`) {
        bootstrapAttempts++
        const auth = (init?.headers as Record<string, string>)?.authorization
        if (auth === 'Bearer at-stale') {
          return Response.json({ error: { code: 'TOKEN_EXPIRED' } }, { status: 401 })
        }
        expect(auth).toBe('Bearer at-fresh')
        return Response.json({
          ok: true,
          data: {
            session: { status: 'READY' },
            user: { userId: '77', nickname: '车手七七', status: 'ACTIVE' },
            sites: { main: { access: true } }
          },
          requestId: 'req-bootstrap-1'
        })
      }
      if (url === 'https://example.invalid/oauth/revoke') {
        return Response.json({ ok: true })
      }
      throw new Error(`Unexpected URL: ${url}`)
    })

    const onLogout = vi.fn(async () => {})
    const oauth = new OAuthAuthService({
      tokenStore: store,
      fetch: mockFetch as typeof fetch,
      openExternal: async () => {}
    })
    const port = new OAuthIdentityPort({
      oauth,
      fetch: mockFetch as typeof fetch,
      onLogout
    })
    const hints = new AccountHintStore(root)
    const identity = new IdentityService(port, () => {}, hints)

    const ready = await identity.check()
    expect(ready).toMatchObject({
      status: 'ready',
      user: { id: '77', nickname: '车手七七' },
      authOrigin: 'restored'
    })
    expect(bootstrapAttempts).toBe(2)

    // Simulate going offline on next app restart: must NOT kick out offlineAccountHint
    offline = true
    const identityOffline = new IdentityService(port, () => {}, new AccountHintStore(root))
    await expect(identityOffline.check()).rejects.toMatchObject({ code: 'IDENTITY_UNAVAILABLE' })
    expect(identityOffline.snapshot()).toMatchObject({
      status: 'unavailable',
      user: null,
      offlineAccountHint: { userId: '77', nickname: '车手七七' }
    })

    // Logout clears token store, offline hint, and triggers onLogout (embedded session cleanup)
    await identityOffline.logout()
    expect(onLogout).toHaveBeenCalledOnce()
    expect(await store.read()).toBeNull()
    expect(identityOffline.snapshot()).toMatchObject({
      status: 'signed-out',
      offlineAccountHint: null
    })
  })

  it('completes interactive login against enveloped { ok: true, data } bootstrap without redundant refresh and recovers on 403 stale token', async () => {
    const store = new OAuthTokenStore(root, createMockSecretStorage())
    await store.write({
      clientId: 'c2',
      accessToken: 'at-just-issued',
      refreshToken: 'rt-initial',
      expiresAt: Date.now() + 24 * 3600_000,
      scopes: ['read:profile', 'desktop:embed'],
      issuer: 'https://example.invalid'
    })

    let refreshCalls = 0
    let rejectWith403Once = false
    const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      if (url === 'https://example.invalid/oauth/token') {
        refreshCalls++
        return Response.json({ access_token: 'at-rotated', refresh_token: 'rt-rotated', expires_in: 86400 })
      }
      if (url === `https://example.invalid${SESSION_BOOTSTRAP_PATH}`) {
        const auth = (init?.headers as Record<string, string>)?.authorization
        if (rejectWith403Once && auth === 'Bearer at-just-issued') {
          return Response.json({ ok: false, error: { code: 'ACCESS_DENIED' } }, { status: 403 })
        }
        return Response.json({
          ok: true,
          data: {
            session: { status: 'READY' },
            user: { userId: '8', nickname: '车手八号', status: 'ACTIVE' },
            sites: { main: { access: true } }
          },
          requestId: 'req-bootstrap-2'
        })
      }
      throw new Error(`Unexpected URL: ${url}`)
    })

    const oauth = new OAuthAuthService({
      tokenStore: store,
      fetch: mockFetch as typeof fetch,
      openExternal: async () => {}
    })
    const port = new OAuthIdentityPort({ oauth, fetch: mockFetch as typeof fetch })
    const identity = new IdentityService(port, () => {}, new AccountHintStore(root))

    const interactive = await identity.completeInteractiveLogin(() => true)
    expect(interactive).toMatchObject({
      status: 'ready',
      user: { id: '8', nickname: '车手八号' },
      authOrigin: 'interactive'
    })
    expect(refreshCalls).toBe(0)

    // If an access token later returns 403 ACCESS_DENIED from bootstrap, retry once with refresh
    rejectWith403Once = true
    const recovered = await identity.check(true)
    expect(recovered.status).toBe('ready')
    expect(refreshCalls).toBe(1)
  })
})

describe('OAuthIdentityPort.updateAccountNickname', () => {
  async function createPortWithFetch(mockFetch: ReturnType<typeof vi.fn>) {
    const store = new OAuthTokenStore(root, createMockSecretStorage())
    await store.write({
      clientId: 'c-nick',
      accessToken: 'at-initial',
      refreshToken: 'rt-initial',
      expiresAt: Date.now() + 3600_000,
      scopes: ['read:profile', 'desktop:embed'],
      issuer: 'https://example.invalid'
    })
    const oauth = new OAuthAuthService({
      tokenStore: store,
      fetch: mockFetch as unknown as typeof fetch,
      openExternal: async () => {}
    })
    return new OAuthIdentityPort({ oauth, fetch: mockFetch as unknown as typeof fetch })
  }

  it('sends PATCH /platform/api/v1/main/account/profile with normalized nickname & expectedVersion and unwraps both direct and enveloped 200 responses', async () => {
    const receivedBodies: unknown[] = []
    let call = 0
    const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      expect(url).toBe(`https://example.invalid${ACCOUNT_PROFILE_PATH}`)
      expect(init?.method).toBe('PATCH')
      expect(init?.redirect).toBe('error')
      expect((init?.headers as Record<string, string>)?.authorization).toBe('Bearer at-initial')
      receivedBodies.push(JSON.parse(String(init?.body)))
      call++
      if (call === 1) {
        return Response.json({
          user: { userId: '42', nickname: '清风 骑手', status: 'ACTIVE', version: 3 },
          changed: true
        })
      }
      return Response.json({
        ok: true,
        data: {
          user: { userId: '42', nickname: '清风 骑手', status: 'ACTIVE', version: 3 },
          changed: false
        }
      })
    })
    const port = await createPortWithFetch(mockFetch)

    const res1 = await port.updateAccountNickname({ nickname: '  清风   骑手  ', expectedVersion: 2 })
    expect(res1).toEqual({
      ok: true,
      user: { id: '42', nickname: '清风 骑手', version: 3 },
      changed: true
    })
    expect(receivedBodies[0]).toEqual({ nickname: '清风 骑手', expectedVersion: 2 })

    const res2 = await port.updateAccountNickname({ nickname: '清风 骑手' })
    expect(res2).toEqual({
      ok: true,
      user: { id: '42', nickname: '清风 骑手', version: 3 },
      changed: false
    })
    expect(receivedBodies[1]).toEqual({ nickname: '清风 骑手' })
  })

  it.each([
    'NICKNAME_EMPTY',
    'NICKNAME_TOO_LONG',
    'NICKNAME_FORBIDDEN_CHARS',
    'NICKNAME_RESERVED'
  ] as const)('maps 400 INVALID_REQUEST with reason %s without retrying', async (reason) => {
    const mockFetch = vi.fn(async () =>
      Response.json(
        { ok: false, error: { code: 'INVALID_REQUEST', message: 'invalid', details: { reason } } },
        { status: 400 }
      )
    )
    const port = await createPortWithFetch(mockFetch)
    const res = await port.updateAccountNickname({ nickname: '合法昵称' })
    expect(res).toMatchObject({ ok: false, code: 'INVALID_REQUEST', reason })
    expect(mockFetch).toHaveBeenCalledTimes(1)
  })

  it('refreshes OAuth token once on 401 and retries; returns UNAUTHENTICATED if retry still returns 401', async () => {
    let patchCalls = 0
    let refreshCalls = 0
    let failSecondPatch = false
    const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      if (url === 'https://example.invalid/oauth/token') {
        refreshCalls++
        return Response.json({ access_token: `at-fresh-${refreshCalls}`, refresh_token: `rt-${refreshCalls}`, expires_in: 3600 })
      }
      if (url === `https://example.invalid${ACCOUNT_PROFILE_PATH}`) {
        patchCalls++
        const auth = (init?.headers as Record<string, string>)?.authorization
        if (auth === 'Bearer at-initial' || failSecondPatch) {
          return Response.json({ error: { code: 'UNAUTHENTICATED' } }, { status: 401 })
        }
        return Response.json({
          ok: true,
          data: { user: { userId: '42', nickname: '新名字', version: 4 }, changed: true }
        })
      }
      throw new Error(`Unexpected URL: ${url}`)
    })
    const port = await createPortWithFetch(mockFetch)

    const okRes = await port.updateAccountNickname({ nickname: '新名字', expectedVersion: 3 })
    expect(okRes).toEqual({
      ok: true,
      user: { id: '42', nickname: '新名字', version: 4 },
      changed: true
    })
    expect(patchCalls).toBe(2)
    expect(refreshCalls).toBe(1)

    failSecondPatch = true
    const failedRes = await port.updateAccountNickname({ nickname: '另一个名字', expectedVersion: 4 })
    expect(failedRes).toMatchObject({ ok: false, code: 'UNAUTHENTICATED' })
    expect(patchCalls).toBe(4)
    expect(refreshCalls).toBe(2)
  })

  it('maps 403 ACCESS_DENIED without refreshing, 409 CONFLICT, and 429 RATE_LIMITED with Retry-After', async () => {
    let statusToReturn = 403
    const mockFetch = vi.fn(async () => {
      if (statusToReturn === 403) {
        return Response.json({ error: { code: 'ACCESS_DENIED' } }, { status: 403 })
      }
      if (statusToReturn === 409) {
        return Response.json({ error: { code: 'CONFLICT' } }, { status: 409 })
      }
      return new Response(JSON.stringify({ error: { code: 'RATE_LIMITED' } }), {
        status: 429,
        headers: { 'content-type': 'application/json', 'retry-after': '120' }
      })
    })
    const port = await createPortWithFetch(mockFetch)

    expect(await port.updateAccountNickname({ nickname: '测试A' })).toMatchObject({ ok: false, code: 'ACCESS_DENIED' })
    expect(mockFetch).toHaveBeenCalledTimes(1)

    statusToReturn = 409
    expect(await port.updateAccountNickname({ nickname: '测试B', expectedVersion: 1 })).toMatchObject({ ok: false, code: 'CONFLICT' })

    statusToReturn = 429
    expect(await port.updateAccountNickname({ nickname: '测试C' })).toMatchObject({
      ok: false,
      code: 'RATE_LIMITED',
      retryAfterSec: 120
    })
  })

  it('returns UNAVAILABLE on 3xx redirects, oversized response body (>65536 bytes), 5xx, and network errors', async () => {
    const cases: Array<() => Promise<Response>> = [
      async () => new Response(null, { status: 302, headers: { location: 'https://evil.example/' } }),
      async () =>
        new Response(JSON.stringify({ user: { userId: '42', nickname: 'a' }, pad: 'x'.repeat(70_000) }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        }),
      async () => Response.json({ error: { code: 'INTERNAL' } }, { status: 503 }),
      async () => {
        throw new Error('ECONNRESET')
      }
    ]

    for (const responder of cases) {
      const mockFetch = vi.fn(responder)
      const port = await createPortWithFetch(mockFetch)
      expect(await port.updateAccountNickname({ nickname: '合法昵称' })).toEqual({
        ok: false,
        code: 'UNAVAILABLE'
      })
    }
  })
})

describe('OAuthIdentityPort.submitFeedback', () => {
  async function createPortWithFetch(mockFetch: ReturnType<typeof vi.fn>) {
    const store = new OAuthTokenStore(root, createMockSecretStorage())
    await store.write({
      clientId: 'c-fb',
      accessToken: 'at-initial',
      refreshToken: 'rt-initial',
      expiresAt: Date.now() + 3600_000,
      scopes: ['read:profile', 'desktop:embed'],
      issuer: 'https://example.invalid'
    })
    const oauth = new OAuthAuthService({
      tokenStore: store,
      fetch: mockFetch as unknown as typeof fetch,
      openExternal: async () => {}
    })
    return new OAuthIdentityPort({ oauth, fetch: mockFetch as unknown as typeof fetch })
  }

  it('sends POST /platform/api/v1/main/support/feedback with Bearer token and unwraps direct & enveloped 201 responses', async () => {
    let calls = 0
    const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      expect(String(input)).toBe(`https://example.invalid${SUPPORT_FEEDBACK_PATH}`)
      expect(init?.method).toBe('POST')
      expect(init?.redirect).toBe('error')
      expect((init?.headers as Record<string, string>)?.authorization).toBe('Bearer at-initial')
      calls++
      if (calls === 1) {
        return Response.json(
          {
            feedbackId: 'fb_1',
            reportCode: 'FB-20261219-8A3F',
            createdAt: '2026-12-19T08:00:00.000Z',
            hasDiagnostics: true
          },
          { status: 201 }
        )
      }
      return Response.json(
        {
          ok: true,
          data: {
            feedbackId: 'fb_2',
            reportCode: 'FB-20261219-9B4E',
            createdAt: '2026-12-19T08:05:00.000Z',
            hasDiagnostics: false
          }
        },
        { status: 201 }
      )
    })
    const port = await createPortWithFetch(mockFetch)

    expect(
      await port.submitFeedback({
        source: 'cyclekit_desktop',
        category: 'hardware_control',
        summary: 'ERG target lag',
        diagnostics: { runtimeLogTail: '{"ok":true}\n' }
      })
    ).toEqual({
      ok: true,
      feedbackId: 'fb_1',
      reportCode: 'FB-20261219-8A3F',
      createdAt: '2026-12-19T08:00:00.000Z',
      hasDiagnostics: true
    })

    expect(
      await port.submitFeedback({
        source: 'cyclekit_desktop',
        category: 'other',
        summary: 'UI suggestion'
      })
    ).toEqual({
      ok: true,
      feedbackId: 'fb_2',
      reportCode: 'FB-20261219-9B4E',
      createdAt: '2026-12-19T08:05:00.000Z',
      hasDiagnostics: false
    })
  })

  it('refreshes OAuth token once on 401 and retries; maps 429 RATE_LIMITED and network/5xx errors cleanly', async () => {
    let postCalls = 0
    let refreshCalls = 0
    const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      if (url === 'https://example.invalid/oauth/token') {
        refreshCalls++
        return Response.json({ access_token: `at-fresh-${refreshCalls}`, refresh_token: `rt-${refreshCalls}`, expires_in: 3600 })
      }
      if (url === `https://example.invalid${SUPPORT_FEEDBACK_PATH}`) {
        postCalls++
        const auth = (init?.headers as Record<string, string>)?.authorization
        if (postCalls === 1 && auth === 'Bearer at-initial') {
          return Response.json({ error: { code: 'UNAUTHENTICATED' } }, { status: 401 })
        }
        if (postCalls === 2) {
          expect(auth).toBe('Bearer at-fresh-1')
          return Response.json(
            { feedbackId: 'fb_retry', reportCode: 'FB-20261219-1111', createdAt: '2026-12-19T08:10:00.000Z', hasDiagnostics: false },
            { status: 201 }
          )
        }
        if (postCalls === 3) {
          return new Response(JSON.stringify({ error: { code: 'RATE_LIMITED' } }), {
            status: 429,
            headers: { 'content-type': 'application/json', 'retry-after': '60' }
          })
        }
        if (postCalls === 4) {
          return Response.json({ error: { code: 'INTERNAL' } }, { status: 503 })
        }
        throw new Error('ECONNRESET')
      }
      throw new Error(`Unexpected URL: ${url}`)
    })
    const port = await createPortWithFetch(mockFetch)

    expect(
      await port.submitFeedback({ source: 'cyclekit_desktop', category: 'ble_connection', summary: 'retry test' })
    ).toMatchObject({ ok: true, reportCode: 'FB-20261219-1111' })
    expect(refreshCalls).toBe(1)

    const rateLimited = await port.submitFeedback({ source: 'cyclekit_desktop', category: 'ble_connection', summary: 'rate limit' })
    expect(rateLimited).toMatchObject({ ok: false, code: 'RATE_LIMITED', retryAfterSec: 60 })
    expect(!rateLimited.ok && rateLimited.message).toContain('提交过于频繁')

    const serverErr = await port.submitFeedback({ source: 'cyclekit_desktop', category: 'ble_connection', summary: '503' })
    expect(serverErr).toMatchObject({ ok: false, code: 'UNAVAILABLE' })
    expect(!serverErr.ok && serverErr.message).toContain('已保留你的描述')

    const netErr = await port.submitFeedback({ source: 'cyclekit_desktop', category: 'ble_connection', summary: 'net' })
    expect(netErr).toMatchObject({ ok: false, code: 'UNAVAILABLE' })
  })

  it('rejects >512 KB payload locally without issuing a network request', async () => {
    const mockFetch = vi.fn()
    const port = await createPortWithFetch(mockFetch)
    const oversized = await port.submitFeedback({
      source: 'cyclekit_desktop',
      category: 'other',
      summary: 'too big',
      diagnostics: { runtimeLogTail: 'a'.repeat(520 * 1024) }
    })
    expect(oversized).toMatchObject({ ok: false, code: 'PAYLOAD_TOO_LARGE' })
    expect(mockFetch).not.toHaveBeenCalled()
  })
})
