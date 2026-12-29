import type { AthleteProfile, BuiltInWorkout, IdentityState, Preferences } from './contracts'

export const isValidFtp = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 100 && value <= 500

export type FtpSource = 'session_override' | 'cloud' | 'cloud_offline_cache' | 'local_preference' | 'workout_default'

export function resolveEffectiveFtp(input: {
  sessionOverride?: number | null
  identity: IdentityState
  profile: AthleteProfile
  preferences: Preferences
  workout: { executionDefaults?: Partial<BuiltInWorkout['executionDefaults']> }
}): { watts: number; source: FtpSource } {
  const { sessionOverride, identity, profile, preferences, workout } = input
  if (isValidFtp(sessionOverride)) return { watts: sessionOverride, source: 'session_override' }
  const source = identity.status === 'ready' && identity.user ? 'cloud'
    : identity.status === 'unavailable' && identity.offlineAccountHint ? 'cloud_offline_cache' : null
  if (source && profile.source === source && isValidFtp(profile.effectiveCloudFtpWatts)) {
    return { watts: profile.effectiveCloudFtpWatts, source }
  }
  if (isValidFtp(preferences.manualFtpWatts)) return { watts: preferences.manualFtpWatts, source: 'local_preference' }
  const baseline = workout.executionDefaults?.baselineFtpWatts
  return { watts: isValidFtp(baseline) ? baseline : 200, source: 'workout_default' }
}
