import { useCallback, useEffect, useRef, useState } from 'react'
import type { AthleteProfile, FtpSource, IdentityState, Preferences } from '../api'

export const initialIdentity: IdentityState = {
  status: 'checking', user: null, epoch: 0, authOrigin: null, offlineAccountHint: null
}
const emptyProfile: AthleteProfile = {
  status: 'unauthenticated', source: null, stale: false, athlete: null,
  effectiveCloudFtpWatts: null, effectiveWeightKg: 70, ftpOutOfRange: false, error: null
}
const emptyPreferences: Preferences = { manualFtpWatts: null }

export const ftpSourceLabel: Record<FtpSource, string> = {
  cloud: '云端同步', cloud_offline_cache: '云端离线缓存', local_preference: '本地设置',
  workout_default: '课程默认', session_override: '本次调整'
}
export function ftpRangeWarning(source: FtpSource): string {
  const prefix = '主站 FTP 超出当前支持范围（100–500 W）'
  if (source === 'local_preference') return prefix + '，已使用本地设定'
  if (source === 'session_override') return prefix + '，已使用本次调整值'
  return prefix + '，已使用课程默认值'
}

export function localAccountId(identity: IdentityState): string | null {
  if (identity.status === 'ready') return identity.user?.id ?? null
  if (identity.status === 'unavailable') return identity.offlineAccountHint?.userId ?? null
  return null
}

export function useAccountFacts() {
  const [identity, setIdentity] = useState(initialIdentity)
  const scope = JSON.stringify([identity.epoch, identity.status, localAccountId(identity)])
  const preferenceWrite = useRef(0)
  const latestScope = useRef(scope)
  latestScope.current = scope
  const [profile, setProfile] = useState<{ scope: string; value: AthleteProfile }>()
  const [preferences, setPreferences] = useState<{ scope: string; value: Preferences }>()

  useEffect(() => {
    const api = window.cycleStopDesktop
    let live = true, seen = false
    const stop = api.onIdentityState(value => { seen = true; if (live) setIdentity(value) })
    void api.identityState().then(value => { if (live && !seen) setIdentity(value) })
      .catch(() => { if (live && !seen) setIdentity({ ...initialIdentity, status: 'unavailable' }) })
    return () => { live = false; stop() }
  }, [])

  useEffect(() => {
    const api = window.cycleStopDesktop
    let live = true, seen = false
    const stop = api.onProfileState(value => { seen = true; if (live) setProfile({ scope, value }) })
    void api.profileGet().then(value => { if (live && !seen) setProfile({ scope, value }) }).catch(() => {})
    const write = preferenceWrite.current
    void api.preferencesGet().then(value => { if (live && write === preferenceWrite.current) setPreferences({ scope, value }) }).catch(() => {})
    return () => { live = false; stop() }
  }, [scope])

  const reloadIdentity = useCallback(async () => {
    const value = await window.cycleStopDesktop.identityState().catch(() => null)
    if (value) {
      setIdentity(current => {
        if (value.epoch > current.epoch) return value
        if (
          value.epoch === current.epoch &&
          (value.user?.nickname !== current.user?.nickname ||
            value.user?.version !== current.user?.version)
        ) {
          return value
        }
        return current
      })
    }
  }, [])

  const updatePreferences = useCallback(async (patch: Partial<Preferences>) => {
    const write = ++preferenceWrite.current
    const value = await window.cycleStopDesktop.preferencesUpdate(patch)
    if (latestScope.current === scope && write === preferenceWrite.current) setPreferences({ scope, value })
  }, [scope])

  return {
    identity, scope,
    profile: profile?.scope === scope ? profile.value : emptyProfile,
    preferences: preferences?.scope === scope ? preferences.value : emptyPreferences,
    updatePreferences, reloadIdentity
  }
}
