import { renameSync } from 'node:fs'
import { rename } from 'node:fs/promises'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { atomicRenameSyncWithRetry, atomicRenameWithRetry } from './platformPaths'

vi.mock('node:fs', () => ({ renameSync: vi.fn() }))
vi.mock('node:fs/promises', () => ({ rename: vi.fn() }))
vi.mock('node:timers/promises', () => ({ setTimeout: vi.fn() }))

beforeEach(() => vi.resetAllMocks())

const errno = (code: string) => Object.assign(new Error(code), { code })
const paths = ['old.tmp', 'new.json'] as const

describe('atomic rename', () => {
  test.each(['EPERM', 'EBUSY', 'EACCES'])('retries a transient %s', async (code) => {
    vi.mocked(rename).mockRejectedValueOnce(errno(code)).mockResolvedValueOnce(undefined)
    vi.mocked(renameSync).mockImplementationOnce(() => { throw errno(code) })
    await expect(atomicRenameWithRetry(...paths, { platform: 'win32' })).resolves.toBeUndefined()
    expect(() => atomicRenameSyncWithRetry(...paths, { platform: 'win32' })).not.toThrow()
    expect(rename).toHaveBeenCalledTimes(2)
    expect(renameSync).toHaveBeenCalledTimes(2)
    expect(rename).toHaveBeenLastCalledWith(...paths)
    expect(renameSync).toHaveBeenLastCalledWith(...paths)
  })

  test.each(['EPERM', 'EBUSY'])('rethrows the original error after persistent %s', async (code) => {
    const error = errno(code)
    vi.mocked(rename).mockRejectedValue(error)
    vi.mocked(renameSync).mockImplementation(() => { throw error })
    await expect(atomicRenameWithRetry(...paths, { platform: 'win32' })).rejects.toBe(error)
    expect(() => atomicRenameSyncWithRetry(...paths, { platform: 'win32' })).toThrow(error)
    expect(rename).toHaveBeenCalledTimes(6)
    expect(renameSync).toHaveBeenCalledTimes(5)
  })

  test.each([['win32', 'ENOENT'], ['darwin', 'EPERM']] as const)('does not retry %s %s', async (platform, code) => {
    const error = errno(code)
    vi.mocked(rename).mockRejectedValue(error)
    vi.mocked(renameSync).mockImplementation(() => { throw error })
    await expect(atomicRenameWithRetry(...paths, { platform })).rejects.toBe(error)
    expect(() => atomicRenameSyncWithRetry(...paths, { platform })).toThrow(error)
    expect(rename).toHaveBeenCalledExactlyOnceWith(...paths)
    expect(renameSync).toHaveBeenCalledExactlyOnceWith(...paths)
  })
})
