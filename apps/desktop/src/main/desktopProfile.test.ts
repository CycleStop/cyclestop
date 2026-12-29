import { buildSanitizedWorkerEnv } from './utilityRuntimeSupervisor'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it, vi } from 'vitest'
import { ActivityResultStore } from './activityResultStore'
import { DeviceBindingStore } from './deviceBindingStore'
import { inspectLocalFit } from './fitExportService'
import { OAuthTokenStore } from './oauthTokenStore'
import { applyDesktopProfile } from './desktopProfile'
import { userScope } from './ownerScope'
import type { BuildIdentity } from '../shared/buildIdentity'

it.each([false, true])('reopens the existing packaged profile before any store reads (store=%s)', async storeBuild => {
  const base = await mkdtemp(join(tmpdir(), 'upgrade-'))
  try {
    const name = storeBuild ? 'Example Store' : 'Example'
    const old = join(base, name)
    const ownerScope = userScope('123')
    const activityId = '00000000-0000-4000-8000-000000000001'
    const dir = join(old, 'users', ownerScope.slice(5), 'activity-results')
    await mkdir(dir, { recursive: true })
    const write = (path: string, data: unknown) => writeFile(path, JSON.stringify(data))
    const record = { activityId, ownerScope, recordKind: 'complete', endedAt: '2025-11-10T12:00:00Z' }
    await write(join(dir, 'index.json'), [record])
    await write(join(dir, activityId + '.json'), record)
    const bytes = Buffer.from('synthetic-record')
    await writeFile(join(dir, activityId + '.fit'), bytes)
    await write(join(dir, activityId + '.fit.ready'), { version: 1, activityId, ownerScope,
      sha256: createHash('sha256').update(bytes).digest('hex'), sizeBytes: bytes.length })
    const trainer = { kind: 'trainer', id: 'fixture', label: 'Test device' }
    await write(join(old, 'device-bindings.json'), { schemaVersion: 1, bindings: { trainer } })
    const auth = { clientId: 'fixture', accessToken: 'test-access', refreshToken: 'test-refresh',
      expiresAt: 2000000000000, scopes: ['read:profile'], issuer: 'https://example.org' }
    await write(join(old, 'oauth-session.enc.json'), { version: 1,
      encrypted: Buffer.from(JSON.stringify(auth)).reverse().toString('base64') })
    const paths = new Map<string, string>()
    const app = { isPackaged: true, setName: vi.fn(), setAppUserModelId: vi.fn(), getPath: () => base,
      setPath: (key: string, path: string) => { paths.set(key, path) } }
    applyDesktopProfile(app, { productName: 'Example', msix: { productName: 'Example Store' } } as BuildIdentity, storeBuild)
    expect(app.setName).toHaveBeenCalledWith(name)
    const root = paths.get('userData')!
    expect(root).toBe(old)
    expect(paths.get('sessionData')).toBe(old)
    const history = new ActivityResultStore(root)
    expect(await history.get(ownerScope, activityId)).toEqual(record)
    expect((await history.list(ownerScope)).items).toEqual([record])
    expect((await inspectLocalFit(root, ownerScope, activityId)).available).toBe(true)
    expect((await new DeviceBindingStore(join(root, 'device-bindings.json')).read()).trainer).toEqual(trainer)
    const tokens = new OAuthTokenStore(root, { isEncryptionAvailable: () => true,
      encryptString: vi.fn(), decryptString: bytes => bytes.reverse().toString() })
    expect(await tokens.read()).toEqual(auth)
  } finally { await rm(base, { recursive: true, force: true }) }
})

it('validates the legacy limit before forwarding only the native key', () => {
  const options = { isPackaged: true, legacyLimitVariable: 'EXAMPLE_LIMIT' }
  expect(buildSanitizedWorkerEnv({ EXAMPLE_LIMIT: '321' }, undefined, options))
    .toEqual({ CYCLESTOP_PACKAGED: '1', CYCLEKIT_BLE_MAX_ERG_WATTS: '321' })
  expect(() => buildSanitizedWorkerEnv({ EXAMPLE_LIMIT: 'invalid' }, undefined, options)).toThrow('INVALID_SAFETY_LIMIT')
  expect(buildSanitizedWorkerEnv({ EXAMPLE_LIMIT: '321', CYCLEKIT_BLE_MAX_ERG_WATTS: '240' }, undefined, options))
    .toMatchObject({ CYCLEKIT_BLE_MAX_ERG_WATTS: '240' })
})
