import { useRef, useState } from 'react'
import { resolveEffectiveFtp, type AthleteProfile, type IdentityState, type Preferences } from '../api'
import { formatIdentityLoginError } from '../identityLoginError'
import { ftpRangeWarning, ftpSourceLabel } from './accountFacts'

export const accountTrainingLock = '训练进行中，暂不可切换或退出账号'

export function TopBarAccount({ identity, profile, preferences, isActivityActive, onSettings }: {
  identity: IdentityState
  profile: AthleteProfile
  preferences: Preferences
  isActivityActive: boolean
  onSettings(): void
}) {
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const inFlight = useRef(false)
  const bridge = window.cycleStopDesktop
  const action = async (operation: () => Promise<unknown>, locked = false) => {
    if (inFlight.current || (locked && isActivityActive)) return
    inFlight.current = true
    setBusy(true)
    setNotice(null)
    try { await operation() } catch (error) {
      if (String(error).includes('ACTIVITY_IN_PROGRESS')) {
        setNotice(accountTrainingLock)
      } else {
        const formatted = formatIdentityLoginError(error)
        if (formatted) setNotice(formatted)
      }
    } finally { inFlight.current = false; setBusy(false) }
  }
  const lockHint = isActivityActive ? accountTrainingLock : undefined
  const ftp = resolveEffectiveFtp({ identity, profile, preferences, workout: { executionDefaults: { baselineFtpWatts: 250 } } })
  const profileNotice = profile.ftpOutOfRange ? ftpRangeWarning(ftp.source)
    : profile.status === 'profile_incomplete' ? '主站档案未设置 FTP，仍可本地训练。'
    : profile.stale ? '档案暂未更新。' : null
  const syncAt = profile.syncedAt
  return <div className="topbar-account" aria-label="CycleStop 账号">
    {identity.warning === 'ACCOUNT_HINT_CLEAR_FAILED' && <small role="alert">本地账号视图已退出，但未能清除磁盘上的离线账号记录。</small>}
    {identity.status === 'checking' && <span role="status">正在恢复登录</span>}
    {identity.status === 'signed-out' && <>
      <span>本地可用 · 未登录</span>
      <button type="button" disabled={busy || isActivityActive} title={lockHint} onClick={() => void action(() => bridge.identityLogin(), true)}>登录 CycleStop</button>
    </>}
    {identity.status === 'ready' && <details key={identity.epoch} className="account-menu">
      <summary>{identity.user?.nickname || 'CycleStop 骑手'} <small>{identity.authOrigin === 'interactive' ? '本次新登录' : '已恢复登录'} · FTP {ftp.watts} W · {ftpSourceLabel[ftp.source]}</small></summary>
      <div className="account-menu__body">
        <span>上次同步 {syncAt ? new Date(syncAt).toLocaleString('zh-CN') : '暂无'}</span>
        {profileNotice && <small>{profileNotice}</small>}
        <button type="button" disabled={busy} onClick={() => void action(() => bridge.profileRefresh())}>刷新档案</button>
        <button type="button" disabled={busy} onClick={() => void action(() => bridge.openExternalTarget('main_home'))}>在浏览器打开 CycleStop 主站</button>
        <button type="button" disabled={busy} onClick={() => void action(() => bridge.openExternalTarget('main_athlete_settings'))}>主站运动员设置</button>
        <button type="button" disabled={busy || isActivityActive} title={lockHint} onClick={() => void action(() => bridge.identityLogout(), true)}>退出登录</button>
      </div>
    </details>}
    {identity.status === 'ready' && profileNotice && <small role="status" className="account-profile-notice">{profileNotice}</small>}
    {identity.status === 'unavailable' && <>
      <span role="status">{identity.offlineAccountHint
        ? <>离线模式 · {identity.offlineAccountHint.nickname || 'CycleStop 骑手'}<small>云端暂时不可用，正在读取离线缓存与本地记录</small></>
        : '云端暂时不可用 · 仍可本地训练'}</span>
      <button type="button" disabled={busy} onClick={() => void action(() => bridge.identityRefresh())}>重试连接</button>
      <button type="button" disabled={busy || isActivityActive} title={lockHint} onClick={() => void action(() => bridge.identityLogin(), true)}>重新登录</button>
      {identity.offlineAccountHint && <button type="button" disabled={busy || isActivityActive} title={lockHint} onClick={() => void action(() => bridge.clearOfflineHint(), true)}>退出本地账号视图</button>}
    </>}
    {lockHint && identity.status !== 'checking' && <small>{lockHint}</small>}
    {notice && <small role="status">{notice}</small>}
    <button type="button" onClick={onSettings}>设置</button>
  </div>
}
