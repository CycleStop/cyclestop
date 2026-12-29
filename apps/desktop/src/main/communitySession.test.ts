import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { communityOAuth as config, communityScopes } from './CommunityOAuthConfig'
import { CommunitySession } from './communitySession'
import { userScope } from './ownerScope'
import { PreferencesStore } from './preferencesStore'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(complete => { resolve = complete })
  return { promise, resolve }
}

let root: string
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'community-test-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

function fixture(upload = false) {
  const paths: string[] = []
  const states = new Set<string>()
  const admission: Record<string, unknown> = { userId: '1001', status: 'ACTIVE', mainAccess: true,
    authKind: 'community_oauth', clientId: config.clientId, clientCategory: 'community', displayName: 'Rider',
    effectivePlanKey: 'free', features: { 'mcp.personal_data.read': true } }
  const profile: Record<string, unknown> = {
    athleteId: '777', version: '1', timezone: null, birthDate: null, heightCm: null, weightKg: 70, sex: null,
    ftp: 200, ftpSource: 'manual', restingHr: null, maxHr: null, lthr: null, powerZoneModel: null, powerZones: [],
    heartRateZoneModel: null, heartRateZones: [], createdAt: '2024-01-01T00:00:00Z', updatedAt: '2024-02-01T00:00:00Z'
  }
  let challenge = ''
  let redirect = ''
  let rotations = 0
  let revoked = ''
  let status = 200
  const browser = vi.fn(async (url: string) => {
    const auth = new URL(url)
    expect(auth.origin + auth.pathname).toBe(config.platformOrigin + '/oauth/authorize')
    const query = auth.searchParams
    expect([...query.keys()].sort()).toEqual(['client_id', 'code_challenge', 'code_challenge_method',
      'redirect_uri', 'resource', 'response_type', 'scope', 'state'])
    expect(query.get('response_type')).toBe('code')
    expect(query.get('client_id')).toBe(config.clientId)
    expect(query.get('code_challenge_method')).toBe('S256')
    expect(query.get('scope')).toBe(communityScopes(upload).join(' '))
    expect(query.get('resource')).toBe(config.apiOrigin + '/community')
    redirect = query.get('redirect_uri')!
    expect(redirect).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/)
    challenge = query.get('code_challenge')!
    const state = query.get('state')!
    expect(state.length).toBeGreaterThanOrEqual(22)
    expect(states.has(state)).toBe(false)
    states.add(state)
    expect((await fetch(redirect + '/extra')).status).toBe(404)
    const response = await fetch(redirect + '?code=fixture&state=' + state)
    await response.text()
  })
  const transport = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input))
    expect(url.origin).toBe(config.apiOrigin)
    expect(init?.redirect).toBe('error')
    paths.push(url.pathname)
    const form = new URLSearchParams(String(init?.body))
    switch (url.pathname) {
      case '/oauth/token':
        expect(init?.method).toBe('POST')
        expect(form.has('client_secret')).toBe(false)
        expect(form.get('client_id')).toBe(config.clientId)
        expect(form.get('resource')).toBe(config.apiOrigin + '/community')
        if (form.get('grant_type') === 'authorization_code') {
          expect(form.get('redirect_uri')).toBe(redirect)
          expect(createHash('sha256').update(form.get('code_verifier')!).digest('base64url')).toBe(challenge)
        } else {
          expect(form.get('refresh_token')).toBe('rt-' + rotations)
          rotations++
        }
        return Response.json({ access_token: 'at-' + rotations, refresh_token: 'rt-' + rotations, expires_in: 3600 })
      case '/v1/me/admission':
        expect(init?.method).toBe('POST')
        expect(init?.body).toBe('{}')
        return Response.json(admission, { status, headers: { 'Retry-After': '60' } })
      case '/v1/me/profile':
        expect(init?.method).toBe('GET')
        return Response.json(profile)
      case '/platform/api/v1/main/athlete': return Response.json({ athlete: null })
      case '/oauth/revoke':
        revoked = form.get('token')!
        return Response.json({})
      default: throw new Error('UNEXPECTED_REQUEST')
    }
  })
  const session = new CommunitySession({ userData: root, fetch: transport as typeof fetch,
    consent: async () => upload ? 'upload' : 'read', openExternal: browser,
    isActivityActive: () => false, publish: () => {} })
  return { session, paths, browser, admission, profile, transport, revoked: () => revoked, status: (s: number) => { status = s } }
}

it('stays offline until consent, rotates once, revokes and isolates owner preferences on relogin', async () => {
  const f = fixture()
  const { session, paths } = f
  const prefs = new PreferencesStore(root)
  expect(session.owner).toBe('guest')
  expect(paths).toEqual([])
  expect(f.browser).not.toHaveBeenCalled()
  await session.login()
  expect(paths.slice(0, 3)).toEqual(['/oauth/token', '/v1/me/admission', '/v1/me/profile'])
  expect(session.owner).toBe(userScope('1001'))
  expect(session.canUpload).toBe(false)
  await expect(session.request(config.apiOrigin + '/platform/api/v1/main/activity-fit-uploads',
    { method: 'POST', redirect: 'error' })).rejects.toThrow('COMMUNITY_REQUEST_DENIED')
  await prefs.update(session.owner, { manualFtpWatts: 225 })
  await Promise.all([session.identity.check(true), session.identity.check(true)])
  expect(paths.filter(p => p === '/oauth/token')).toHaveLength(2)
  await session.logout()
  expect(session.owner).toBe('guest')
  expect(session.connected).toBe(false)
  expect(f.revoked()).toBe('rt-1')
  f.admission.userId = '1002'
  await session.login()
  expect(session.owner).toBe(userScope('1002'))
  expect((await prefs.get(session.owner)).manualFtpWatts).toBeNull()
  expect((await prefs.get(userScope('1001'))).manualFtpWatts).toBe(225)
  await session.logout()
})

it.each([{ clientId: 'unregistered' }, { authKind: 'other' }, { mainAccess: false },
  { userId: '01001' }, { userId: '18446744073709551616' }, { userId: 'abc' }, { status: 'DISABLED' }, { clientCategory: 'other' }])('rejects admission drift %j', async patch => {
  const f = fixture()
  Object.assign(f.admission, patch)
  await expect(f.session.login()).rejects.toThrow()
  expect(f.session.owner).toBe('guest')
  expect(f.paths).not.toContain('/v1/me/profile')
  expect(f.revoked()).toBe('rt-0')
})

it.each([401, 403, 429])('bounds API failures for %i', async status => {
  const f = fixture()
  f.status(status)
  await expect(f.session.login()).rejects.toThrow()
  expect(f.paths.filter(p => p === '/oauth/token')).toHaveLength(status === 401 ? 2 : 1)
  if (status === 429) {
    await expect(f.session.login()).rejects.toThrow()
    expect(f.paths.filter(p => p === '/v1/me/admission')).toHaveLength(1)
  }
  expect(f.session.owner).toBe('guest')
})

it('requires upload consent and rejects a changed principal during refresh', async () => {
  const f = fixture(true)
  await f.session.login()
  expect(f.session.canUpload).toBe(true)
  f.admission.userId = '2002'
  await expect(f.session.identity.check(true)).rejects.toThrow()
  expect(f.session.canUpload).toBe(false)
  expect(f.session.owner).toBe('guest')
  await f.session.logout()
})

it.each([{ athleteId: 12 }, { athleteId: 'abc' }, { version: 7 }, { version: '18446744073709551616' }])(
  'rejects invalid profile identifiers %j', async patch => {
    const f = fixture()
    Object.assign(f.profile, patch)
    await expect(f.session.login()).rejects.toThrow()
    expect(f.session.owner).toBe('guest')
  })

it('does not consume a second callback while the first code is being exchanged', async () => {
  const f = fixture()
  const exchange = deferred<Response>()
  const started = deferred<void>()
  f.transport.mockImplementationOnce(async () => { started.resolve(); return exchange.promise })
  f.browser.mockImplementationOnce(async url => {
    const query = new URL(url).searchParams
    const endpoint = query.get('redirect_uri') + '?code=fixture&state=' + query.get('state')
    const first = fetch(endpoint)
    await started.promise
    expect((await fetch(endpoint)).status).toBe(404)
    exchange.resolve(Response.json({ access_token: 'example', refresh_token: 'rt-0', expires_in: 3600 }))
    expect((await first).status).toBe(200)
  })
  await f.session.login()
  expect(f.session.active).toBe(true)
  await f.session.logout()
})

it('rejects duplicated state before exchanging a code', async () => {
  const f = fixture()
  f.browser.mockImplementationOnce(async url => {
    const query = new URL(url).searchParams
    const endpoint = query.get('redirect_uri') + '?code=fixture&state=' + query.get('state')
    expect((await fetch(endpoint + '&state=duplicate')).status).toBe(400)
  })
  await expect(f.session.login()).rejects.toThrow()
  expect(f.transport).not.toHaveBeenCalled()
})

it('fences a pending admission on logout and never requests the old profile', async () => {
  const f = fixture()
  const pending = deferred<Response>()
  const started = deferred<void>()
  f.transport.mockResolvedValueOnce(Response.json({ access_token: 'fixture', refresh_token: 'rt-0', expires_in: 3600 }))
    .mockImplementationOnce(async () => { started.resolve(); return pending.promise })
  const login = f.session.login()
  await started.promise
  const logout = f.session.logout()
  pending.resolve(Response.json(f.admission))
  await expect(login).rejects.toThrow()
  await logout
  expect(f.paths).not.toContain('/v1/me/profile')
  expect(f.session.owner).toBe('guest')
  expect(f.session.connected).toBe(false)
})

it('rejects a stale preferences read and keeps unsupported channels closed on the guest host', async () => {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
  vi.doMock('electron', () => ({ ipcMain: { handle: (name: string, fn: (event: unknown) => unknown) => handlers.set(name, fn) } }))
  try {
    const { installNoCloudGuestHost } = await import('./noCloudHost')
    const f = fixture()
    const preferences = new PreferencesStore(root)
    const pending = deferred<{ manualFtpWatts: number }>()
    vi.spyOn(preferences, 'get').mockImplementationOnce(() => pending.promise)
    const host = installNoCloudGuestHost({ userData: root, validate: () => {}, isActivityActive: () => false,
      publish: () => {}, preferencesStore: preferences, community: f.session })
    const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args)
    expect(await invoke('identity:state')).toMatchObject({ status: 'signed-out' })
    await invoke('identity:refresh')
    expect(f.transport).not.toHaveBeenCalled()
    const read = invoke('preferences:get')
    await invoke('identity:login')
    expect(host.currentOwner()).toBe(userScope('1001'))
    pending.resolve({ manualFtpWatts: 150 })
    await expect(read).rejects.toThrow('LOCAL_OWNER_CHANGED')
    expect(() => invoke('agent:start')).toThrow('CLOUD_OFFLINE_MODE')
    expect(() => invoke('desktop:open-external-target', 'billing')).toThrow('CLOUD_OFFLINE_MODE')
    await expect(invoke('account:update-nickname', 'Example')).rejects.toThrow('ACCOUNT_UPDATE_DISABLED')
    await invoke('identity:logout')
    expect(host.currentOwner()).toBe('guest')
  } finally {
    vi.doUnmock('electron')
  }
})
