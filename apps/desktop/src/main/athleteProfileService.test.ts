import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AthleteProfileService } from './athleteProfileService'
import { AccountHintStore } from './accountHintStore'
import { IdentityService } from './identityService'
import { ownerDirectory, userScope } from './ownerScope'
import { resolveEffectiveFtp } from '../shared/effectiveFtp'

let root: string
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'cyclekit-athlete-')) })
afterEach(async () => { vi.restoreAllMocks(); await rm(root, { recursive: true, force: true }) })

const endpoint = 'https://example.org/platform/api/v1/main/athlete'
const athlete = (ftpWatts: unknown = 260, weightKg = 75.5) => ({
  powerState: { ftpWatts, ftpSource: 'manual', powerZoneBoundaries: [100, 180], token: 'NOT_FOR_RENDERER' },
  basicState: { weightKg, heightCm: 180 },
  heartRateState: { maxHeartRateBpm: 190, sdkUserId: 22559966, credential: 'SDK_PRIVATE' },
  version: 5, updatedAt: '2026-12-01T00:00:00Z'
})

async function setup() {
  let userId = '42'
  const port = { restore: vi.fn(async (_refresh: boolean) => true),
    bootstrap: async () => ({ session: { status: 'READY' }, user: { userId, status: 'ACTIVE' }, sites: { main: { access: true } } }),
    authorization: async () => 'Bearer synthetic-credential', logout: async () => {} }
  const revoke = vi.fn()
  const identity = new IdentityService(port, revoke, new AccountHintStore(root))
  await identity.check()
  const fetcher = vi.fn<typeof fetch>()
  fetcher.mockImplementation(async () => Response.json({ athlete: athlete() }))
  const publish = vi.fn()
  const profile = new AthleteProfileService({ userData: root, identity, coreOrigin: 'https://example.org', fetch: fetcher, publish })
  return { revoke, identity, profile, fetcher, publish, port, setUser: (id: string) => { userId = id } }
}

it('projects and caches allowlisted fields with strict transport bounds', async () => {
  const { profile, fetcher, publish } = await setup()
  const timeout = vi.spyOn(AbortSignal, 'timeout')
  const result = await profile.refresh()
  expect(fetcher).toHaveBeenCalledExactlyOnceWith(endpoint, {
    method: 'GET', redirect: 'error', headers: { authorization: 'Bearer synthetic-credential', accept: 'application/json' },
    signal: expect.any(AbortSignal)
  })
  expect(timeout).toHaveBeenCalledWith(8_000)
  expect(result).toMatchObject({ status: 'ready', effectiveCloudFtpWatts: 260, effectiveWeightKg: 75.5,
    source: 'cloud', stale: false, athlete: { powerState: { ftpSource: 'manual', powerZoneBoundaries: [100, 180] },
      basicState: { heightCm: 180 }, heartRateState: { maxHeartRateBpm: 190 }, version: 5, updatedAt: '2026-12-01T00:00:00Z' } })
  expect(publish).toHaveBeenCalledWith(result)
  const cache = await readFile(join(ownerDirectory(root, userScope('42')), 'athlete-profile-cache.json'), 'utf8')
  for (const secret of ['NOT_FOR_RENDERER', 'SDK_PRIVATE', '22559966', 'synthetic-credential']) {
    expect(JSON.stringify(result)).not.toContain(secret)
    expect(cache).not.toContain(secret)
  }
})

it.each([99, 501, 245.5, '260', false])('rejects invalid cloud FTP %s and invalid mass', async invalid => {
  const { profile, fetcher } = await setup()
  fetcher.mockResolvedValueOnce(Response.json({ athlete: athlete(invalid, 300) }))
  expect(await profile.refresh()).toMatchObject({ ftpOutOfRange: true, effectiveCloudFtpWatts: null, effectiveWeightKg: 70 })
})

it.each([null, athlete(null)])('treats missing FTP or athlete as incomplete', async input => {
  const { profile, fetcher } = await setup()
  fetcher.mockResolvedValueOnce(Response.json({ athlete: input }))
  expect(await profile.refresh()).toMatchObject({ status: 'profile_incomplete', error: null, effectiveCloudFtpWatts: null })
})

it('revokes ready on the second 401 and returns the preserved offline cache', async () => {
  const { profile, fetcher, port, identity, revoke } = await setup()
  await profile.refresh()
  const epoch = identity.snapshot().epoch
  fetcher.mockClear()
  fetcher.mockResolvedValueOnce(new Response(null, { status: 401 })).mockResolvedValueOnce(new Response(null, { status: 401 }))
  expect(await profile.refresh()).toMatchObject({ effectiveCloudFtpWatts: 260, stale: true, source: 'cloud_offline_cache' })
  expect(port.restore.mock.calls).toEqual([[false], [true]])
  expect(fetcher).toHaveBeenCalledTimes(2)
  expect(identity.snapshot()).toMatchObject({ status: 'unavailable', epoch: epoch + 1, user: null,
    authOrigin: null, offlineAccountHint: { userId: '42' } })
  expect(revoke).toHaveBeenCalledOnce()
  await expect(identity.withAuthorization(async () => true)).rejects.toThrow('IDENTITY_UNAVAILABLE')
})

it('refreshes the profile after a 401 that overlaps an ordinary identity check', async () => {
  const { profile, fetcher, port, identity } = await setup()
  let finish!: (ready: boolean) => void
  const check = vi.spyOn(identity, 'check')
  port.restore.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    .mockImplementationOnce(async refresh => {
      expect(refresh).toBe(true)
      port.authorization = async () => 'Bearer synthetic-refreshed'
      return true
    })
  const ordinary = identity.check(false)
  fetcher.mockResolvedValueOnce(new Response(null, { status: 401 }))
    .mockImplementationOnce(async (_url, init) => {
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer synthetic-refreshed')
      return Response.json({ athlete: athlete(275) })
    })
  const refresh = profile.refresh()
  await vi.waitFor(() => expect(check).toHaveBeenCalledWith(true))
  expect(port.restore.mock.calls).toEqual([[false], [false]])
  finish(true)
  await ordinary
  expect(await refresh).toMatchObject({ status: 'ready', effectiveCloudFtpWatts: 275 })
  expect(port.restore.mock.calls).toEqual([[false], [false], [true]])
  expect(fetcher).toHaveBeenCalledTimes(2)
})

it('does not retry or expose cached profile on 403', async () => {
  const { profile, fetcher, port, identity } = await setup()
  await profile.refresh()
  fetcher.mockResolvedValueOnce(new Response(null, { status: 403 }))
  expect(await profile.refresh()).toMatchObject({ error: 'PLATFORM_ACCESS_DENIED', athlete: null })
  expect(await profile.get()).toMatchObject({ error: 'PLATFORM_ACCESS_DENIED', athlete: null })
  expect(identity.snapshot()).toMatchObject({ status: 'unavailable', user: null, offlineAccountHint: null })
  expect(fetcher).toHaveBeenCalledTimes(2)
  expect(port.restore).toHaveBeenCalledOnce()
})

it('ignores an in-flight private profile response after synchronous logout', async () => {
  const { profile, fetcher, port, identity, publish } = await setup()
  await profile.refresh()
  let resolveLogout!: () => void
  port.logout = () => new Promise(resolve => { resolveLogout = resolve })
  let complete!: (response: Response) => void
  fetcher.mockImplementationOnce(async () => new Promise(resolve => { complete = resolve }))
  const work = profile.refresh()
  await vi.waitFor(() => expect(complete).toBeTypeOf('function'))
  publish.mockClear()
  const logout = identity.logout()
  expect(identity.snapshot().status).toBe('signed-out')
  expect(await profile.get()).toMatchObject({ athlete: null })
  complete(Response.json({ athlete: athlete(400) }))
  expect(await work).toMatchObject({ athlete: null })
  expect(publish).not.toHaveBeenCalled()
  resolveLogout()
  await logout
})

it('does not retry an earlier owner request against a new identity after 401', async () => {
  const { profile, fetcher, setUser } = await setup()
  setUser('77')
  fetcher.mockResolvedValueOnce(new Response(null, { status: 401 }))
  expect(await profile.refresh()).toMatchObject({ effectiveCloudFtpWatts: null })
  expect(fetcher).toHaveBeenCalledOnce()
})

it.each([
  () => new Response(null, { status: 429 }),
  () => new Response(null, { status: 503 }),
  () => new Response(null, { status: 302, headers: { location: 'https://example.org/' } }),
  () => new Response('{}', { headers: { 'content-length': '65537' } }),
  () => new Response(JSON.stringify({ athlete: athlete(), padding: 'a'.repeat(65536) })),
  () => { throw new TypeError('network') }
])('retains the last cached projection on transport or bounded parsing failure', async response => {
  const { profile, fetcher } = await setup()
  await profile.refresh()
  fetcher.mockImplementationOnce(async () => response())
  expect(await profile.refresh()).toMatchObject({ effectiveCloudFtpWatts: 260, stale: true, error: 'PROFILE_UNAVAILABLE' })
  expect(fetcher).toHaveBeenCalledTimes(2)
})

it('retains the available cache after the 8s timeout, including when the body stalls', async () => {
  const { profile, fetcher } = await setup()
  await profile.refresh()
  // Inject the deadline deterministically rather than sleeping for eight seconds.
  const controller = new AbortController()
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(controller.signal)
  fetcher.mockImplementationOnce(async (_input, init) => new Response(new ReadableStream({
    start(stream) { init?.signal?.addEventListener('abort', () => stream.error(new Error('expired')), { once: true }) }
  })))
  const pending = profile.refresh()
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2))
  controller.abort()
  expect(await pending).toMatchObject({ stale: true, effectiveCloudFtpWatts: 260 })
  expect(timeout).toHaveBeenCalledWith(8_000)
})

it('reads only the hinted account while offline and applies all four FTP tiers', async () => {
  const { profile, identity, fetcher } = await setup()
  const cloud = await profile.refresh()
  const workout = { executionDefaults: { baselineFtpWatts: 250 } }
  const preferences = { manualFtpWatts: 280 }
  const ftp = (sessionOverride: number | null, projection = cloud, manual = preferences, course = workout) =>
    resolveEffectiveFtp({ sessionOverride, identity: identity.snapshot(), profile: projection, preferences: manual, workout: course })
  expect(ftp(300)).toEqual({ watts: 300, source: 'session_override' })
  expect(ftp(999)).toEqual({ watts: 260, source: 'cloud' })
  identity.hostUnavailable()
  const offline = await profile.refresh()
  expect(offline).toMatchObject({ source: 'cloud_offline_cache', stale: true })
  expect(ftp(null, offline)).toEqual({ watts: 260, source: 'cloud_offline_cache' })
  expect(fetcher).toHaveBeenCalledOnce()
  identity.clearOfflineHint()
  expect(await profile.get()).toMatchObject({ athlete: null, status: 'unauthenticated' })
  expect(ftp(null, offline)).toEqual({ watts: 280, source: 'local_preference' })
  expect(resolveEffectiveFtp({ identity: identity.snapshot(), profile: offline, preferences: { manualFtpWatts: null }, workout }))
    .toEqual({ watts: 250, source: 'workout_default' })
  expect(resolveEffectiveFtp({ identity: identity.snapshot(), profile: offline, preferences: { manualFtpWatts: null }, workout: {} }))
    .toEqual({ watts: 200, source: 'workout_default' })
  await identity.logout()
  expect(await profile.get()).toMatchObject({ status: 'unauthenticated', athlete: null })
})
