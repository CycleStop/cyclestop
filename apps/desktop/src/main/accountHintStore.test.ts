import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { unlinkSync, renameSync, writeFileSync } from 'node:fs'
vi.mock('node:fs', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs')>()
  return { ...fs, unlinkSync: vi.fn(fs.unlinkSync), renameSync: vi.fn(fs.renameSync), writeFileSync: vi.fn(fs.writeFileSync) }
})
import { AccountHintStore } from './accountHintStore'

let root: string
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'cyclekit-hints-')) })
afterEach(async () => { vi.restoreAllMocks(); await rm(root, { recursive: true, force: true }) })

it('writes only the canonical schema with private permissions and clears it idempotently', async () => {
  const store = new AccountHintStore(root)
  const path = join(root, 'account-hint.json')
  const hint = { userId: '12', nickname: '骑手', updatedAt: '2026-12-01T00:00:00Z' }
  const input = { ...hint, token: 'should-not-persist', sdkId: 'sdk' }
  expect(store.read()).toBeNull()
  store.write(input)
  expect(store.read()).toEqual(hint)
  expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ version: 1, ...hint })
  if (process.platform !== 'win32') expect((await stat(path)).mode & 0o777).toBe(0o600)
  store.clear()
  store.clear()
  expect(store.read()).toBeNull()
})

it.each([
  '{', '{"version":2}', '{"version":1,"userId":"01","nickname":null,"updatedAt":"2026-12-01T00:00:00Z"}',
  '{"version":1,"userId":"12","nickname":null,"updatedAt":"2026-02-30T00:00:00Z"}',
  '{"version":1,"userId":"12","nickname":null,"updatedAt":"2026-12-01T00:00:00Z","cookie":"no"}'
])('treats corrupt or unsafe data as absent (%s)', async value => {
  await writeFile(join(root, 'account-hint.json'), value)
  expect(new AccountHintStore(root).read()).toBeNull()
})

it.each(['atomic', 'direct', 'neither'] as const)('fails closed after EACCES using %s invalidation', async mode => {
  const fs = await vi.importActual<typeof import('node:fs')>('node:fs')
  const store = new AccountHintStore(root)
  const path = join(root, 'account-hint.json')
  store.write({ userId: '12', nickname: 'old', updatedAt: '2026-12-01T00:00:00Z' })
  const denied = () => { throw Object.assign(new Error('sensitive path'), { code: 'EACCES' }) }
  vi.mocked(unlinkSync).mockImplementation(file => { if (file === path) denied(); else fs.unlinkSync(file) })
  if (mode !== 'atomic') vi.mocked(renameSync).mockImplementationOnce(denied)
  if (mode === 'neither') vi.mocked(writeFileSync).mockImplementationOnce(denied).mockImplementationOnce(denied)
  try {
    if (mode === 'neither') {
      expect(() => store.clear()).toThrow(expect.objectContaining({ code: 'ACCOUNT_HINT_CLEAR_FAILED', message: 'ACCOUNT_HINT_CLEAR_FAILED' }))
      return
    }
    store.clear()
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ version: 1, revoked: true, updatedAt: expect.any(String) })
    expect(new AccountHintStore(root).read()).toBeNull()
  } finally {
    vi.mocked(unlinkSync).mockImplementation(fs.unlinkSync)
  }
})
