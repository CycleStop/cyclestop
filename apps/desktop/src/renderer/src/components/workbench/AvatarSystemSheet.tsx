import {
  appBuildNumber,
  communityLabel,
  formatCycleStopVersion,
  resolveDesktopVersionPlatform
} from '../../../../shared/buildIdentity'
import { useEffect, useRef, useState } from 'react'
import type { DesktopCloudState, UpdateCheckState } from '../../../../shared/contracts'
import { shouldShowUpdateBadge } from '../../../../shared/desktopReleaseContract'
import { resolveEffectiveFtp } from '../../../../shared/effectiveFtp'
import {
  formatRiderAppearanceSummary,
  RIDER_KIT_SWATCHES,
  resolveRiderAppearancePreference
} from '../../../../shared/riderAppearance'
import type { useAccountFacts } from '../accountFacts'
import { resolveUserInitials } from './LeftRailShell'
import {
  formatWeightLabel,
  ME_SUBPAGE_ROUTES,
  type MeSubpageRouteKey
} from './workbenchTypes'
import {
  IconChevronRight,
  IconCopy,
  IconEdit,
  IconHardDrive,
  IconLogIn,
  IconLogOut,
  IconMessageSquare,
  IconRefresh,
  IconSettings,
  IconX
} from './WorkbenchIcons'

async function copyVersionToClipboard(text: string): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text)
  }
}

export function AvatarSystemSheet({
  open,
  account,
  online,
  rideOrCountdownLocked,
  pendingUploadCount,
  updateState,
  cloudState,
  appVersion,
  buildNumber = appBuildNumber,
  platform,
  onCopyVersion = copyVersionToClipboard,
  onClose,
  onLogin,
  onRefreshIdentity,
  onLogout,
  onOpenNicknameEdit,
  onOpenRiderGarage,
  onOpenMeSubpage,
  onOpenLocalHistory,
  onOpenSettings,
  onOpenUpdateSettings,
  onOpenAboutCredits,
  onOpenFeedback
}: {
  open: boolean
  account: ReturnType<typeof useAccountFacts>
  online: boolean
  rideOrCountdownLocked: boolean
  pendingUploadCount: number
  updateState: UpdateCheckState | null
  cloudState?: DesktopCloudState | null
  appVersion: string
  buildNumber?: string | null
  platform?: string
  onCopyVersion?: (text: string) => Promise<void> | void
  onClose(): void
  onLogin(): void
  onRefreshIdentity(): void
  onLogout(): void
  onOpenNicknameEdit(): void
  onOpenRiderGarage(): void
  onOpenMeSubpage(route: MeSubpageRouteKey): void
  onOpenLocalHistory(): void
  onOpenSettings(): void
  onOpenUpdateSettings(): void
  onOpenAboutCredits?(): void
  onOpenFeedback(): void
}) {
  const [copiedVersion, setCopiedVersion] = useState(false)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    }
  }, [])

  useEffect(() => {
    if (!open) {
      setCopiedVersion(false)
      return
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [open, onClose])

  if (!open) return null

  const { identity, profile } = account
  const isReady = identity.status === 'ready'
  const isOffline = identity.status === 'unavailable' || !online
  const displayName = isReady
    ? identity.user?.nickname || 'CycleStop 骑手'
    : identity.offlineAccountHint?.nickname || '未登录 · 本地模式'
  const initials = resolveUserInitials(account, online)
  const ftp = resolveEffectiveFtp({ ...account, workout: {} })
  const appearance = resolveRiderAppearancePreference(account.preferences.riderAppearance)
  const [kitPrimary, kitSecondary] = RIDER_KIT_SWATCHES[appearance.kitId]

  const oauthLoginEnabled = Boolean(communityLabel) || (cloudState ? cloudState.capabilities.oauthLogin : true)
  const embeddedWebEnabled = cloudState ? cloudState.capabilities.embeddedWeb : true
  const showUpdateHint =
    (!cloudState || cloudState.capabilities.updateCheck) &&
    shouldShowUpdateBadge(updateState, rideOrCountdownLocked)
  const latestVersion = showUpdateHint ? updateState?.available?.version ?? null : null
  const currentVersion = updateState?.currentVersion ?? appVersion
  const platformLabel = resolveDesktopVersionPlatform(
    platform ?? (typeof navigator !== 'undefined' && /win/i.test(navigator.userAgent) ? 'win32' : 'darwin')
  )
  const fullVersionText = formatCycleStopVersion(currentVersion, buildNumber, { format: 'full' })
  const compactVersionText = formatCycleStopVersion(currentVersion, buildNumber, { format: 'compact' })
  const copyableVersionText = formatCycleStopVersion(currentVersion, buildNumber, {
    format: 'copyable',
    platform: platformLabel
  })

  const handleCopyVersion = () => {
    void Promise.resolve(onCopyVersion(copyableVersionText)).catch(() => undefined)
    setCopiedVersion(true)
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    copyTimerRef.current = setTimeout(() => {
      setCopiedVersion(false)
      copyTimerRef.current = null
    }, 1800)
  }

  const meRoutes: MeSubpageRouteKey[] = ['data-sources', 'billing', 'tokens', 'basic']

  return (
    <>
      <div
        className="cs-sheet-backdrop"
        onClick={e => {
          e.stopPropagation()
          onClose()
        }}
        aria-hidden="true"
        data-testid="avatar-sheet-backdrop"
      />
      <aside
        className="cs-avatar-sheet"
        role="dialog"
        aria-modal="true"
        aria-label="个人与系统抽屉"
        data-testid="avatar-system-sheet"
      >
        <div className="cs-avatar-sheet__head">
          <h2 className="cs-avatar-sheet__title">个人与系统</h2>
          <button
            type="button"
            className="wb-icon-btn"
            onClick={onClose}
            aria-label="关闭个人与系统抽屉"
            data-testid="avatar-sheet-close"
          >
            <IconX size={15} />
          </button>
        </div>

        <div className="cs-avatar-sheet__body">
          {/* 1. Identity Card */}
          <section className="av-identity-card" data-testid="avatar-identity-card">
            <div className="av-id-top">
              <div className="av-big-badge">{initials}</div>
              <div className="av-id-meta">
                <div className="av-name-row">
                  <strong className="av-name" data-testid="avatar-display-name">
                    {displayName}
                  </strong>
                  {!identity.community && (isReady || identity.status === 'unavailable') && (
                    <button
                      type="button"
                      className="av-pencil-btn"
                      disabled={!isReady || !online || rideOrCountdownLocked}
                      onClick={() => {
                        onClose()
                        onOpenNicknameEdit()
                      }}
                      title={!isReady || !online ? '离线暂不可用，恢复网络后可修改昵称' : '修改昵称'}
                      aria-label="修改昵称"
                      data-testid="avatar-edit-nickname"
                    >
                      <IconEdit size={12} />
                    </button>
                  )}
                  <span
                    className={
                      isReady && online
                        ? 'av-status-pill is-ok'
                        : isOffline
                          ? 'av-status-pill is-warn'
                          : 'av-status-pill'
                    }
                  >
                    {isReady && online ? '已登录' : isOffline ? '离线模式' : '未登录'}
                  </span>
                </div>
                <div className="av-sub-stats tnum">
                  <span>
                    基准 FTP <strong>{ftp.watts} W</strong>
                  </span>
                  <span>·</span>
                  <span>{formatWeightLabel(profile?.effectiveWeightKg) ?? '体重 待设置'}</span>
                </div>
              </div>
            </div>

            {!isReady && identity.status !== 'unavailable' && (
              <div className="av-auth-banner is-guest">
                <span>
                  {oauthLoginEnabled
                    ? '未登录本地模式 · 记录仅保存本机'
                    : '离线访客模式（NoCloud） · 零网络外联 · 记录仅保存本机'}
                </span>
                {oauthLoginEnabled && (
                  <button
                    type="button"
                    className="av-btn-login"
                    disabled={rideOrCountdownLocked}
                    onClick={() => {
                      onClose()
                      onLogin()
                    }}
                    data-testid="avatar-login-btn"
                  >
                    <IconLogIn size={12} />
                    <span>登录 CycleStop{communityLabel && <small style={{ display: 'block', whiteSpace: 'normal' }}>{communityLabel}</small>}</span>
                  </button>
                )}
              </div>
            )}

            {identity.status === 'unavailable' && (
              <div className="av-auth-banner is-offline">
                <span>当前离线或会话已失效 · 本地课程可用</span>
                <div className="av-auth-actions">
                  <button
                    type="button"
                    className="wb-btn-sm"
                    disabled={rideOrCountdownLocked}
                    onClick={() => {
                      onClose()
                      onRefreshIdentity()
                    }}
                    data-testid="avatar-retry-cloud-btn"
                  >
                    <IconRefresh size={12} />
                    <span>重试连接</span>
                  </button>
                  <button
                    type="button"
                    className="av-btn-login"
                    disabled={rideOrCountdownLocked}
                    onClick={() => {
                      onClose()
                      onLogin()
                    }}
                    data-testid="avatar-relogin-btn"
                  >
                    <IconLogIn size={12} />
                    <span>重新登录</span>
                  </button>
                </div>
              </div>
            )}
          </section>

          {/* 2. Highlighted Rider Garage Card */}
          <button
            type="button"
            className="av-garage-card"
            disabled={rideOrCountdownLocked}
            onClick={() => {
              onClose()
              onOpenRiderGarage()
            }}
            data-testid="avatar-open-garage"
          >
            <div className="av-garage-swatch" aria-hidden="true">
              <span className="av-sw-half" style={{ background: kitPrimary }} />
              <span className="av-sw-half" style={{ background: kitSecondary }} />
            </div>
            <div className="av-garage-info">
              <strong>我的形象与战车</strong>
              <span>{formatRiderAppearanceSummary(appearance)}</span>
            </div>
            <span className="av-chevron">3D 车库 ›</span>
          </button>

          {/* 3. Cloud & Account (/me/* embedded subpages — official mode only) */}
          {embeddedWebEnabled && (
            <div className="av-group">
              <div className="av-group-title">云端与账户</div>
              <div className="av-list">
                {meRoutes.map(routeKey => {
                  const meta = ME_SUBPAGE_ROUTES[routeKey]
                  return (
                    <button
                      key={routeKey}
                      type="button"
                      className="av-item"
                      disabled={rideOrCountdownLocked}
                      onClick={() => {
                        onClose()
                        onOpenMeSubpage(routeKey)
                      }}
                      data-testid={`avatar-me-${routeKey}`}
                    >
                      <span className="av-item-main">
                        <strong>{meta.title}</strong>
                        <small>{meta.subtitle}</small>
                      </span>
                      <span className="av-item-right">
                        <IconChevronRight size={14} />
                      </span>
                    </button>
                  )
                })}
              </div>
            </div>
          )}

          {/* 4. Local & System (reuses HistoryPage / SettingsModal / FeedbackModal) */}
          <div className="av-group">
            <div className="av-group-title">本机与系统</div>
            <div className="av-list">
              <button
                type="button"
                className="av-item"
                onClick={() => {
                  onClose()
                  onOpenLocalHistory()
                }}
                data-testid="avatar-local-history"
              >
                <span className="av-item-main">
                  <strong>
                    <IconHardDrive size={13} />
                    <span>本地骑行记录与 FIT</span>
                  </strong>
                  <small>离线可用 · 本机待传与 WAL 崩溃恢复</small>
                </span>
                <span className="av-item-right">
                  {pendingUploadCount > 0 && (
                    <em className="av-badge-red tnum" data-testid="avatar-pending-badge">
                      {pendingUploadCount}
                    </em>
                  )}
                  <IconChevronRight size={14} />
                </span>
              </button>

              <button
                type="button"
                className="av-item"
                onClick={() => {
                  onClose()
                  onOpenSettings()
                }}
                data-testid="avatar-settings"
              >
                <span className="av-item-main">
                  <strong>
                    <IconSettings size={13} />
                    <span>设置与系统诊断</span>
                    {showUpdateHint && (
                      <i
                        className="av-inline-dot"
                        aria-label="发现新版本"
                        data-testid="avatar-settings-update-dot"
                      />
                    )}
                  </strong>
                  <small>离线 FTP · 画室背景 · 3D 画质 · 更新与日志</small>
                </span>
                <span className="av-item-right">
                  <IconChevronRight size={14} />
                </span>
              </button>

              <button
                type="button"
                className="av-item"
                onClick={() => {
                  onClose()
                  onOpenFeedback()
                }}
                data-testid="avatar-feedback"
              >
                <span className="av-item-main">
                  <strong>
                    <IconMessageSquare size={13} />
                    <span>问题反馈与诊断日志</span>
                  </strong>
                  <small>附带 512KB 脱敏诊断包一键提交</small>
                </span>
                <span className="av-item-right">
                  <IconChevronRight size={14} />
                </span>
              </button>

              {onOpenAboutCredits && (
                <button
                  type="button"
                  className="av-item"
                  onClick={() => {
                    onClose()
                    onOpenAboutCredits()
                  }}
                  data-testid="avatar-about-credits"
                >
                  <span className="av-item-main">
                    <strong>
                      <span>关于、致谢与第三方许可</span>
                    </strong>
                    <small>资产包署名汇总 · THIRD_PARTY_NOTICES 正文</small>
                  </span>
                  <span className="av-item-right">
                    <IconChevronRight size={14} />
                  </span>
                </button>
              )}
            </div>
          </div>

          {/* 5. Footer */}
          <footer className="av-footer">
            <div className="av-ver-wrap">
              <button
                type="button"
                className={copiedVersion ? 'av-ver-btn is-copied' : 'av-ver-btn'}
                title="点击复制版本号"
                aria-label={`复制版本号 ${fullVersionText}`}
                onClick={handleCopyVersion}
                data-testid="avatar-footer-version-btn"
              >
                {copiedVersion ? (
                  <span className="av-ver-copied tnum">已复制版本号 ✓</span>
                ) : (
                  <>
                    <span className="av-ver-text tnum">
                      <span className="av-ver-brand">CycleStop </span>
                      <span>{compactVersionText}</span>
                    </span>
                    <IconCopy size={12} className="av-ver-copy-icon" />
                  </>
                )}
              </button>
              {showUpdateHint && latestVersion && (
                <button
                  type="button"
                  className="av-update-pill"
                  onClick={() => {
                    onClose()
                    onOpenUpdateSettings()
                  }}
                  data-testid="avatar-footer-update-pill"
                >
                  发现 v{latestVersion} ›
                </button>
              )}
            </div>
            <button
              type="button"
              className="av-btn-signout"
              disabled={rideOrCountdownLocked || (!isReady && identity.status !== 'unavailable')}
              onClick={() => {
                if (rideOrCountdownLocked || (!isReady && identity.status !== 'unavailable')) return
                onClose()
                onLogout()
              }}
              data-testid="avatar-logout-btn"
            >
              <IconLogOut size={12} />
              <span>退出登录</span>
            </button>
          </footer>
        </div>
      </aside>
    </>
  )
}
