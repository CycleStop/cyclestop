import type { ExternalTarget } from '../shared/contracts'

const paths: Record<ExternalTarget, string> = {
  main_home: '/',
  main_calendar: '/calendar',
  main_athlete_settings: '/settings',
  main_download: '/download'
}

export const isValidCloudActivityId = (value: unknown): value is string =>
  typeof value === 'string' && /^[1-9][0-9]{0,19}$/.test(value)

export function validatePlatformOrigin(value: string, allowLoopback = false): URL {
  const url = new URL(value)
  const allowed = url.protocol === 'https:' || (allowLoopback && url.protocol === 'http:'
    && /^http:\/\/(?:localhost|127\.0\.0\.1)(?::[0-9]+)?\/?$/i.test(value))
  if (!/^https?:\/\/[^/?#\\]+\/?$/i.test(value) || !allowed ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error('INVALID_PLATFORM_ORIGIN')
  return url
}

export function openExternalTarget(target: unknown, origin: string, allowLoopback: boolean, open: (url: string) => Promise<void>) {
  if (typeof target !== 'string' || !Object.hasOwn(paths, target)) throw new Error('INVALID_EXTERNAL_TARGET')
  return open(new URL(paths[target as ExternalTarget], validatePlatformOrigin(origin, allowLoopback)).href)
}

export function openExternalActivityDetail(activityId: unknown, origin: string, allowLoopback: boolean, open: (url: string) => Promise<void>) {
  if (!isValidCloudActivityId(activityId)) throw new Error('INVALID_CLOUD_ACTIVITY_ID')
  const base = validatePlatformOrigin(origin, allowLoopback)
  return open(new URL(`/performance/activity?activityId=${activityId}`, base).href)
}
