import { describe, expect, it, vi } from 'vitest'
import { IdentityService, type IdentityBrowserPort } from './identityService'
const bootstrap = (id = '1') => ({ session: { status: 'READY' }, user: { userId: id, username: 'synthetic', nickname: '测试用户', email: null, phone: null, status: 'ACTIVE', version: '1', createdAt: '2026-11-12T00:00:00Z', updatedAt: '2026-11-12T00:00:00Z' }, sites: { main: { access: true } } })
function fixture() {
  const port: IdentityBrowserPort = { restore: vi.fn(async () => true), bootstrap: vi.fn(async () => bootstrap()), authorization: vi.fn(async () => 'Bearer synthetic-test-only'), logout: vi.fn(async () => {}) }
  const revoke = vi.fn()
  return { port, revoke, service: new IdentityService(port, revoke) }
}
describe('Host IdentityService', () => {
  it('requires platform bootstrap, not merely SDK presence', async () => {
    const { port, service } = fixture()
    port.bootstrap = async () => ({ user: { id: '1' } })
    await expect(service.check()).rejects.toMatchObject({ code: 'PLATFORM_ACCESS_DENIED' })
    expect(service.snapshot().status).toBe('unavailable')
  })
  it('projects only safe canonical identity and remains ready when panel unsubscribes', async () => {
    const { service } = fixture(); const listener = vi.fn(); const unsub = service.subscribe(listener)
    await service.check(); unsub()
    expect(service.snapshot()).toEqual({ status: 'ready', user: { id: '1', nickname: '测试用户' }, epoch: 1, authOrigin: 'restored', offlineAccountHint: null })
    expect(JSON.stringify(service.snapshot())).not.toContain('Bearer')
    await expect(service.withAuthorization(async (_auth, state) => state.user?.id)).resolves.toBe('1')
  })
  it('single-flights refresh and preserves same-user session authority', async () => {
    const { service, port, revoke } = fixture(); await service.check()
    const epoch = service.snapshot().epoch
    const a = service.check(true); const b = service.check(true)
    expect(a).toBe(b); await a
    expect(service.snapshot().epoch).toBe(epoch)
    expect(port.restore).toHaveBeenCalledTimes(2)
    expect(revoke).not.toHaveBeenCalled()
  })
  it('queues one forced SDK refresh behind an ordinary check for the same ready epoch', async () => {
    const { service, port } = fixture()
    await service.check()
    const epoch = service.snapshot().epoch
    let finish!: (ready: boolean) => void
    const restore = vi.mocked(port.restore)
    restore.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const ordinary = service.check(false)
    const forced = service.check(true)
    expect(forced).not.toBe(ordinary)
    expect(service.check(true)).toBe(forced)
    expect(service.check(false)).toBe(ordinary)
    expect(restore.mock.calls).toEqual([[false], [false]])
    finish(true)
    await ordinary
    await expect(forced).resolves.toMatchObject({ status: 'ready', epoch })
    expect(restore.mock.calls).toEqual([[false], [false], [true]])
  })
  it.each(['logout', 'interactive login', 'account change'] as const)(
    'does not start the queued forced refresh if %s supersedes the ready epoch', async transition => {
      const { service, port } = fixture()
      await service.check()
      const epoch = service.snapshot().epoch
      let finish!: (ready: boolean) => void
      const restore = vi.mocked(port.restore)
      restore.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
      const ordinary = service.check(false)
      const forced = service.check(true)
      const cancelled = expect(forced).rejects.toMatchObject({ code: 'IDENTITY_CHANGED' })
      const ordinaryOutcome = transition === 'logout' ? expect(ordinary).rejects.toThrow('IDENTITY_CHANGED')
        : expect(ordinary).resolves.toMatchObject({ status: 'ready' })
      const transitionWork = transition === 'logout' ? service.logout()
        : transition === 'interactive login' ? service.completeInteractiveLogin(() => true) : null
      if (transition === 'account change') vi.mocked(port.bootstrap).mockResolvedValueOnce(bootstrap('2'))
      finish(true)
      await Promise.all([cancelled, ordinaryOutcome, transitionWork])
      expect(restore.mock.calls).toEqual(transition === 'interactive login' ? [[false], [false], [true]] : [[false], [false]])
      expect(service.snapshot()).toMatchObject({
        epoch: epoch + 1,
        status: transition === 'logout' ? 'signed-out' : 'ready',
        user: transition === 'logout' ? null : { id: transition === 'account change' ? '2' : '1' }
      })
    }
  )
  it('failed refresh revokes cloud capability without leaking provider errors', async () => {
    const { service, port, revoke } = fixture(); await service.check()
    port.restore = async () => { throw new Error('secret-provider-payload') }
    await expect(service.check(true)).rejects.toMatchObject({ message: 'IDENTITY_UNAVAILABLE' })
    expect(revoke).toHaveBeenCalledTimes(1)
    await expect(service.withAuthorization(async () => true)).rejects.toThrow('IDENTITY_UNAVAILABLE')
  })
  it('logout rejects stale bootstrap and signs out after pending restore settles', async () => {
    const { service, port } = fixture(); let done!: (value: boolean) => void
    port.restore = () => new Promise(resolve => { done = resolve })
    const pending = service.check(); const logout = service.logout()
    expect(service.snapshot().status).toBe('signed-out')
    await expect(service.check()).rejects.toThrow('IDENTITY_UNAVAILABLE')
    done(true)
    await expect(pending).rejects.toThrow('IDENTITY_CHANGED'); await logout
    expect(port.logout).toHaveBeenCalledOnce()
    expect(service.snapshot().status).toBe('signed-out')
  })
  it('logout revokes immediately even when SDK logout fails', async () => {
    const { service, port, revoke } = fixture(); await service.check()
    port.logout = async () => { throw new Error('provider detail') }
    await expect(service.logout()).rejects.toThrow('IDENTITY_UNAVAILABLE')
    expect(service.snapshot().user).toBeNull(); expect(revoke).toHaveBeenCalledOnce()
  })
  it('drops authorization that arrives after sign-out', async () => {
    const { service, port } = fixture(); await service.check(); let done!: (value: string) => void
    port.authorization = () => new Promise(resolve => { done = resolve })
    const operation = vi.fn(async () => true)
    const result = service.withAuthorization(operation); await service.logout(); done('Bearer synthetic-test-only')
    await expect(result).rejects.toThrow('IDENTITY_CHANGED'); expect(operation).not.toHaveBeenCalled()
  })
  it('revokes old identity on canonical account change', async () => {
    const { service, port, revoke } = fixture(); await service.check()
    port.bootstrap = async () => bootstrap('2'); await service.check(true)
    expect(service.snapshot().user?.id).toBe('2'); expect(revoke).toHaveBeenCalledOnce()
  })
})

 it('rejects noncanonical user.id instead of accepting an invented bootstrap contract', async () => {
  const port = { restore: async () => true, bootstrap: async () => ({ session: { status: 'READY' }, user: { id: '1', status: 'ACTIVE' }, sites: { main: { access: true } } }), authorization: async () => 'Bearer synthetic', logout: async () => {} }
  const service = new IdentityService(port, () => {})
  await expect(service.check()).rejects.toThrow('PLATFORM_ACCESS_DENIED')
 })

it('loads an offline hint on cold failure without granting authorization and clears it explicitly', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { join } = await import('node:path')
  const { tmpdir } = await import('node:os')
  const { AccountHintStore } = await import('./accountHintStore')
  const root = await mkdtemp(join(tmpdir(), 'cyclekit-identity-'))
  try {
    const store = new AccountHintStore(root)
    const { port } = fixture()
    const service = new IdentityService(port, () => {}, store)
    await service.check()
    expect(store.read()).toMatchObject({ userId: '1', nickname: '测试用户' })
    const cold = new IdentityService(port, () => {}, store)
    port.restore = async () => { throw Error('offline') }
    await expect(cold.check()).rejects.toThrow('IDENTITY_UNAVAILABLE')
    expect(cold.snapshot()).toMatchObject({ status: 'unavailable', authOrigin: null, offlineAccountHint: { userId: '1' } })
    await expect(cold.withAuthorization(async () => true)).rejects.toThrow('IDENTITY_UNAVAILABLE')
    expect(port.authorization).not.toHaveBeenCalled()
    cold.clearOfflineHint()
    expect(store.read()).toBeNull()
    expect(cold.snapshot().offlineAccountHint).toBeNull()
  } finally { await rm(root, { recursive: true, force: true }) }
})

it.each(['signed-out', 'denied', 'explicit'] as const)('clears persisted hints after %s', async mode => {
  const { port } = fixture()
  const store = { read: () => null, write: vi.fn(), clear: vi.fn() }
  const service = new IdentityService(port, () => {}, store)
  await service.check()
  expect(store.write).toHaveBeenCalledOnce()
  if (mode === 'explicit') await service.logout()
  if (mode === 'signed-out') {
    port.restore = async () => false
    await service.check(true)
  }
  if (mode === 'denied') {
    port.bootstrap = async () => ({ session: { status: 'READY' }, sites: { main: { access: false } } })
    await expect(service.check(true)).rejects.toThrow('PLATFORM_ACCESS_DENIED')
  }
  expect(store.clear).toHaveBeenCalledOnce()
  expect(service.snapshot()).toMatchObject({ authOrigin: null, offlineAccountHint: null, user: null })
})

it('does not commit an interactive bootstrap if the login window closes before it completes', async () => {
  const { service, port } = fixture()
  await service.check()
  const before = service.snapshot()
  let open = true
  let finishBootstrap!: (value: unknown) => void
  port.bootstrap = () => new Promise(resolve => { finishBootstrap = resolve })
  const completing = service.completeInteractiveLogin(() => open)
  await vi.waitFor(() => expect(finishBootstrap).toBeTypeOf('function'))
  open = false
  finishBootstrap(bootstrap('2'))
  await expect(completing).rejects.toThrow('IDENTITY_CHANGED')
  expect(service.snapshot()).toEqual(before)
})

it.each(['explicit', 'signed-out', 'bootstrap-denial', 'profile-denial'] as const)(
  'revokes memory and authorization first and surfaces persistence failure after %s', async mode => {
    const { port, revoke } = fixture()
    const store = { read: () => null, write: vi.fn(), clear: vi.fn() }
    const service = new IdentityService(port, revoke, store)
    await service.check()
    store.clear.mockImplementation(() => {
      expect(service.snapshot()).toMatchObject({ user: null, authOrigin: null, offlineAccountHint: null })
      expect(service.snapshot().status).not.toBe('ready')
      throw new Error('sensitive filesystem path')
    })
    if (mode === 'signed-out') port.restore = async () => false
    if (mode === 'bootstrap-denial') port.bootstrap = async () => ({})
    const work = mode === 'explicit' ? service.logout() : mode === 'profile-denial'
      ? Promise.resolve().then(() => service.platformAccessDenied(service.snapshot().epoch)) : service.check(true)
    await expect(work).rejects.toMatchObject({ code: 'ACCOUNT_HINT_CLEAR_FAILED', message: 'ACCOUNT_HINT_CLEAR_FAILED' })
    expect(service.snapshot()).toMatchObject({ warning: 'ACCOUNT_HINT_CLEAR_FAILED', offlineAccountHint: null, epoch: 2 })
    expect(revoke).toHaveBeenCalledOnce()
    await expect(service.withAuthorization(async () => true)).rejects.toThrow('IDENTITY_UNAVAILABLE')
    if (mode === 'explicit') expect(port.logout).toHaveBeenCalledOnce()
  }
)

it('invalidates only the expected ready epoch and retains the account hint for offline use', async () => {
  const { port, revoke } = fixture()
  const service = new IdentityService(port, revoke)
  await service.check()
  const { epoch } = service.snapshot()
  service.invalidateOnlineSession(epoch + 1)
  expect(service.snapshot().status).toBe('ready')
  service.invalidateOnlineSession(epoch)
  service.invalidateOnlineSession(epoch)
  expect(service.snapshot()).toMatchObject({ status: 'unavailable', user: null, epoch: epoch + 1, authOrigin: null,
    offlineAccountHint: { userId: '1' } })
  expect(revoke).toHaveBeenCalledOnce()
})

it('recovers from unavailable offline hint via completeInteractiveLogin', async () => {
  const { port, revoke } = fixture()
  port.restore = vi.fn().mockRejectedValueOnce(new Error('IDENTITY_HOST_REQUEST_FAILED')).mockResolvedValue(true)
  const store = {
    read: () => ({ userId: '1', nickname: '离线骑手', updatedAt: '2026-12-02T00:00:00Z' }),
    write: vi.fn(),
    clear: vi.fn()
  }
  const service = new IdentityService(port, revoke, store)
  await expect(service.check()).rejects.toThrow('IDENTITY_UNAVAILABLE')
  expect(service.snapshot()).toMatchObject({ status: 'unavailable', offlineAccountHint: { userId: '1', nickname: '离线骑手' } })
  const recovered = await service.completeInteractiveLogin(() => true)
  expect(recovered).toMatchObject({ status: 'ready', authOrigin: 'interactive', user: { id: '1' }, offlineAccountHint: null })
})

it('projects non-negative safe integer user.version, updates AccountHintStore on same-user nickname change, and supports zero-RTT applyUpdatedProfile', async () => {
  let currentNickname = '初始昵称'
  let currentVersion: unknown = 3
  const port: IdentityBrowserPort = {
    restore: vi.fn(async () => true),
    bootstrap: vi.fn(async () => ({
      session: { status: 'READY' },
      user: { userId: '42', nickname: currentNickname, status: 'ACTIVE', version: currentVersion },
      sites: { main: { access: true } }
    })),
    authorization: vi.fn(async () => 'Bearer synthetic-token'),
    logout: vi.fn(async () => {})
  }
  const store = { read: () => null, write: vi.fn(), clear: vi.fn() }
  const service = new IdentityService(port, () => {}, store)
  const published: Array<{ status: string; nickname: string | null; version?: number }> = []
  service.subscribe(s => {
    published.push({ status: s.status, nickname: s.user?.nickname ?? null, version: s.user?.version })
  })

  await service.check()
  expect(service.snapshot().user).toEqual({ id: '42', nickname: '初始昵称', version: 3 })
  expect(store.write).toHaveBeenCalledTimes(1)
  expect(store.write).toHaveBeenLastCalledWith(expect.objectContaining({ userId: '42', nickname: '初始昵称' }))

  // Refresh with updated nickname from cloud -> updates AccountHintStore & publishes
  currentNickname = '云端新昵称'
  currentVersion = 4
  await service.check(true)
  expect(service.snapshot().user).toEqual({ id: '42', nickname: '云端新昵称', version: 4 })
  expect(store.write).toHaveBeenCalledTimes(2)
  expect(store.write).toHaveBeenLastCalledWith(expect.objectContaining({ userId: '42', nickname: '云端新昵称' }))

  // Zero-RTT applyUpdatedProfile updates user, AccountHintStore, and notifies subscribers
  const applied = service.applyUpdatedProfile({ id: '42', nickname: '本地刚改名', version: 5 })
  expect(applied?.user).toEqual({ id: '42', nickname: '本地刚改名', version: 5 })
  expect(store.write).toHaveBeenCalledTimes(3)
  expect(store.write).toHaveBeenLastCalledWith(expect.objectContaining({ userId: '42', nickname: '本地刚改名' }))
  expect(published.at(-1)).toEqual({ status: 'ready', nickname: '本地刚改名', version: 5 })

  // Ignores mismatched user id
  expect(service.applyUpdatedProfile({ id: '999', nickname: '越权昵称', version: 9 })).toBeNull()
  expect(service.snapshot().user).toEqual({ id: '42', nickname: '本地刚改名', version: 5 })

  // Ignores when signed out
  await service.logout()
  expect(service.applyUpdatedProfile({ id: '42', nickname: '登出后改名', version: 6 })).toBeNull()
})

it('gates submitFeedback on ready identity and delegates safely to port.submitFeedback', async () => {
  const { port, service } = fixture()
  const submitSpy = vi.fn(async () => ({
    ok: true as const,
    feedbackId: 'fb_42',
    reportCode: 'FB-20261219-4242',
    createdAt: '2026-12-19T08:00:00.000Z',
    hasDiagnostics: true
  }))
  port.submitFeedback = submitSpy

  // Signed-out -> returns UNAUTHENTICATED without calling port
  expect(
    await service.submitFeedback({ source: 'cyclekit_desktop', category: 'other', summary: 'signed out' })
  ).toMatchObject({ ok: false, code: 'UNAUTHENTICATED' })
  expect(submitSpy).not.toHaveBeenCalled()

  // Ready -> delegates to port
  await service.check()
  expect(
    await service.submitFeedback({ source: 'cyclekit_desktop', category: 'hardware_control', summary: 'erg issue' })
  ).toMatchObject({ ok: true, reportCode: 'FB-20261219-4242' })
  expect(submitSpy).toHaveBeenCalledOnce()

  // Port throw -> mapped safely to UNAVAILABLE
  submitSpy.mockRejectedValueOnce(new Error('raw secret error'))
  expect(
    await service.submitFeedback({ source: 'cyclekit_desktop', category: 'hardware_control', summary: 'throw test' })
  ).toMatchObject({ ok: false, code: 'UNAVAILABLE' })
})
