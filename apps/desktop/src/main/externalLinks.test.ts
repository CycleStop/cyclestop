import { expect, it, vi } from 'vitest'
import { openExternalActivityDetail, openExternalTarget, validatePlatformOrigin } from './externalLinks'

it('opens only the fixed platform paths', async () => {
  const open = vi.fn(async (_url: string) => {})
  for (const [target, path] of [
    ['main_home', '/'],
    ['main_calendar', '/calendar'],
    ['main_athlete_settings', '/settings'],
    ['main_download', '/download']
  ]) {
    await openExternalTarget(target, 'https://example.org', false, open)
    expect(open).toHaveBeenLastCalledWith('https://example.org' + path)
  }
  for (const target of ['https://example.org', '//foreign.test', '/calendar', '../settings', '__proto__', null, { url: 'main_home' }]) {
    expect(() => openExternalTarget(target, 'https://example.org', false, open)).toThrow('INVALID_EXTERNAL_TARGET')
  }
  expect(open).toHaveBeenCalledTimes(4)
})

it('requires a bare secure origin and only permits HTTP loopback as an explicit override', () => {
  for (const origin of ['http://example.org', 'http://example.org', 'http://example.org', 'http://example.org', 'file:///tmp', 'https://example.org:pw@example.org',
    'https://example.org/?q=x', 'https://example.org/#', 'https://example.org/a/../', 'https://example.org\\foo', 'https:cyclekit.test']) {
    expect(() => validatePlatformOrigin(origin, true)).toThrow()
  }
  for (const origin of ['http://127.0.0.1:8080', 'http://localhost:8080']) {
    expect(() => validatePlatformOrigin(origin)).toThrow()
    expect(validatePlatformOrigin(origin, true).origin).toBe(origin)
  }
})

it('opens only validated numeric cloud activity detail URLs under a valid origin', async () => {
  const open = vi.fn(async (_url: string) => {})
  await openExternalActivityDetail('42', 'https://example.org', false, open)
  expect(open).toHaveBeenLastCalledWith('https://example.org/performance/activity?activityId=42')
  await openExternalActivityDetail('12345678901234567890', 'http://127.0.0.1:3000', true, open)
  expect(open).toHaveBeenLastCalledWith('http://127.0.0.1:3000/performance/activity?activityId=12345678901234567890')

  for (const badId of ['', '0', '01', '-1', '123abc', '123&x=1', '../1', '1'.repeat(21), 42, null]) {
    expect(() => openExternalActivityDetail(badId, 'https://example.org', false, open)).toThrow('INVALID_CLOUD_ACTIVITY_ID')
  }
  expect(() => openExternalActivityDetail('42', 'http://127.0.0.1:3000', false, open)).toThrow('INVALID_PLATFORM_ORIGIN')
})
