import { afterEach, expect, test, vi } from 'vitest'
import type { Snapshot } from './api'

const hooks = vi.hoisted(() => ({ effect: vi.fn() }))
vi.mock('react', async (original) => ({ ...await original<typeof import('react')>(), useEffect: hooks.effect }))
vi.mock('react-dom/client', () => ({ createRoot: () => ({ render: vi.fn() }) }))
vi.mock('./App', () => ({ default: () => null }))
vi.mock('./assistantDevices', () => ({}))

afterEach(() => { vi.unstubAllGlobals(); hooks.effect.mockReset() })

test('Result IPC fetch follows state and activity id, ignoring every telemetry snapshot clone', async () => {
  const load = vi.fn().mockResolvedValue({ activityId: 'a' })
  const setResult = vi.fn()
  const setError = vi.fn()
  vi.stubGlobal('document', { getElementById: () => ({}) })
  vi.stubGlobal('window', { cycleStopDesktop: { activityResult: load } })
  const { useActivityResult } = await import('./main')
  let prev: unknown[] | undefined
  let cleanup: (() => void) | undefined
  hooks.effect.mockImplementation((effect, deps: unknown[]) => {
    if (prev && deps.every((value, index) => Object.is(value, prev?.[index]))) return
    cleanup?.()
    prev = deps
    cleanup = effect()
  })
  const tick = (result: Snapshot['result']) => useActivityResult({ result: { ...result } } as Snapshot, setResult, setError)
  tick({ state: 'none' })
  expect(load).not.toHaveBeenCalled()
  for (let i = 0; i < 50; i++) tick({ state: 'available', activityId: 'a' })
  expect(load).toHaveBeenCalledTimes(1)
  await Promise.resolve()
  expect(setResult).toHaveBeenLastCalledWith({ activityId: 'a' })
  tick({ state: 'unavailable', activityId: 'a', code: 'test' })
  tick({ state: 'available', activityId: 'a' })
  expect(load).toHaveBeenCalledTimes(2)
  for (let i = 0; i < 50; i++) tick({ state: 'available', activityId: 'b' })
  expect(load).toHaveBeenCalledTimes(3)
  cleanup?.()
})
