import { communityLabel } from '../../../../shared/buildIdentity'
import { useEffect, useRef } from 'react'
import type { EmbeddedWebStatus, UpdateCheckState } from '../../../../shared/contracts'
import { shouldShowUpdateBadge } from '../../../../shared/desktopReleaseContract'
import { ASSISTANT_CLIENT_ENABLED } from '../../../../shared/featureFlags'
import type { DesktopTheme } from '../../styles/theme'
import type { ProductRuntime } from '../../App'
import type { useAccountFacts } from '../accountFacts'
import { resolveEffectiveFtp } from '../../../../shared/effectiveFtp'
import { formatRiderAppearanceSummary } from '../../../../shared/riderAppearance'
import { BRAND_ASSETS } from '../../assets/design-v2/sceneVisualRegistry'
import { shouldShowEmbeddedRefreshButton } from './embeddedRefresh'
import {
  formatWeightLabel,
  resolveWorkbenchChromeLayout,
  WORKBENCH_TABS,
  type WorkbenchTab
} from './workbenchTypes'
import {
  IconBike,
  IconEdit,
  IconGauge,
  IconHeartPulse,
  IconLogIn,
  IconLogOut,
  IconMessageSquare,
  IconMoon,
  IconRefresh,
  IconSettings,
  IconSun,
  IconHardDrive
} from './WorkbenchIcons'

type DeviceDotState = 'ok' | 'warn' | 'err' | 'off'

function trainerDotState(runtime: ProductRuntime): DeviceDotState {
  const conn = runtime.snapshot?.devices.trainer_connection
  const scanning = runtime.snapshot?.devices.scan.status === 'scanning'
  if (runtime.deviceIssues.trainer) return 'err'
  if (conn === 'connected') return 'ok'
  if (scanning) return 'warn'
  return 'off'
}

function hrDotState(runtime: ProductRuntime): DeviceDotState {
  const conn = runtime.snapshot?.devices.hr_connection
  const scanning = runtime.snapshot?.devices.scan.status === 'scanning'
  if (runtime.deviceIssues.heart_rate) return 'err'
  if (conn === 'connected') return 'ok'
  if (scanning) return 'warn'
  return 'off'
}

export function sensorDotState(runtime: ProductRuntime): DeviceDotState {
  const tel = runtime.snapshot?.telemetry
  const powerCurrent = Boolean(tel?.power?.current)
  const cadenceCurrent = Boolean(tel?.cadence?.current)
  if (!ASSISTANT_CLIENT_ENABLED) {
    return powerCurrent || cadenceCurrent ? 'ok' : 'off'
  }
  const voiceConnected = runtime.assistant.status.state === 'connected'
  if (powerCurrent || cadenceCurrent || voiceConnected) return 'ok'
  if (runtime.assistant.scanStatus === 'scanning' || runtime.assistant.status.state === 'connecting') return 'warn'
  if (runtime.assistant.status.state === 'error') return 'err'
  return 'off'
}

export function DesktopTopbar({
  platform,
  activeTab,
  onSelectTab,
  theme,
  onToggleTheme,
  runtime,
  account,
  online,
  isActivityActive,
  showResult = false,
  embeddedStatus,
  onRefreshEmbedded,
  devicePopoverOpen,
  onToggleDevicePopover,
  accountMenuOpen,
  onAccountMenuOpenChange,
  onOpenSettings,
  onOpenLocalHistory,
  onOpenRiderGarage,
  onOpenNicknameEdit,
  onOpenFeedback,
  updateState,
  onOpenUpdateSettings
}: {
  platform: string
  activeTab: WorkbenchTab
  onSelectTab(tab: WorkbenchTab): void
  theme: DesktopTheme
  onToggleTheme(): void
  runtime: ProductRuntime
  account: ReturnType<typeof useAccountFacts>
  online: boolean
  isActivityActive: boolean
  showResult?: boolean
  embeddedStatus?: EmbeddedWebStatus
  onRefreshEmbedded?: () => void
  devicePopoverOpen: boolean
  onToggleDevicePopover(): void
  accountMenuOpen: boolean
  onAccountMenuOpenChange(open: boolean): void
  onOpenSettings(): void
  onOpenLocalHistory(): void
  onOpenRiderGarage?: () => void
  onOpenNicknameEdit?: () => void
  onOpenFeedback?: () => void
  updateState?: UpdateCheckState | null
  onOpenUpdateSettings?: () => void
}) {
  const menuRef = useRef<HTMLDivElement>(null)
  const layout = resolveWorkbenchChromeLayout(platform, false)

  useEffect(() => {
    if (!accountMenuOpen) return
    const onMouseDown = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        onAccountMenuOpenChange(false)
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onAccountMenuOpenChange(false)
    }
    document.addEventListener('mousedown', onMouseDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onMouseDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [accountMenuOpen, onAccountMenuOpenChange])

  const tState = trainerDotState(runtime)
  const hState = hrDotState(runtime)
  const sState = sensorDotState(runtime)
  const trainerLabel = runtime.snapshot?.devices.trainer?.label
  const hrLabel = runtime.snapshot?.devices.heart_rate?.label

  const { identity, profile } = account
  const isReady = identity.status === 'ready'
  const isOffline = identity.status === 'unavailable' || !online
  const displayName = isReady
    ? identity.user?.nickname || 'CycleStop 骑手'
    : identity.offlineAccountHint?.nickname || '本地骑手'
  const initial = Array.from(displayName.trim())[0]?.toUpperCase() || 'C'
  const ftp = resolveEffectiveFtp({ ...account, workout: {} })

  const handleLogin = () => {
    onAccountMenuOpenChange(false)
    void window.cycleStopDesktop?.identityLogin?.().catch(() => undefined)
  }

  const handleLogout = () => {
    onAccountMenuOpenChange(false)
    void window.cycleStopDesktop?.identityLogout?.().catch(() => undefined)
  }

  const handleRefreshIdentity = () => {
    onAccountMenuOpenChange(false)
    void window.cycleStopDesktop?.identityRefresh?.().catch(() => undefined)
  }

  const showEmbeddedRefresh = shouldShowEmbeddedRefreshButton({
    activeTab,
    isActivityActive,
    showResult
  })
  const embeddedLoading = embeddedStatus?.state === 'loading'
  const refreshShortcutHint = platform === 'darwin' ? '⌘R' : 'Ctrl+R'
  // Ride-safety hard red line: NEVER show any update badge or pill during an active ride.
  const showUpdateBadge = shouldShowUpdateBadge(updateState, isActivityActive)
  const updateVersion = showUpdateBadge ? updateState?.available?.version ?? null : null

  const deviceSummary = [
    `骑行台：${tState === 'ok' ? trainerLabel || '已连接' : '未连接'}`,
    `心率：${hState === 'ok' ? hrLabel || '已连接' : '未连接'}`,
    `${ASSISTANT_CLIENT_ENABLED ? '功率/踏频/语音' : '功率/踏频'}：${sState === 'ok' ? '已就绪' : '待连接'}`
  ].join(' · ')

  return (
    <header
      className="wb-topbar"
      style={{
        paddingLeft: `${layout.brandInsetLeftPx + 20}px`,
        paddingRight: `${layout.windowControlsInsetRightPx + 20}px`
      }}
    >
      <div className="wb-topbar__left">
        <button
          type="button"
          className="wb-brand"
          onClick={() => onSelectTab('home')}
          disabled={isActivityActive}
          title="返回 CycleStop 首页"
          data-testid="topbar-brand-home"
        >
          <img className="wb-brand__mark" src={BRAND_ASSETS.markA1} alt="" />
          <span>CycleStop</span>
        </button>

        <nav className="wb-nav" aria-label="主导航">
          {WORKBENCH_TABS.map(tab => (
            <button
              key={tab.id}
              type="button"
              className={activeTab === tab.id ? 'wb-nav__tab wb-nav__tab--active' : 'wb-nav__tab'}
              aria-current={activeTab === tab.id ? 'page' : undefined}
              disabled={isActivityActive}
              onClick={() => onSelectTab(tab.id)}
              data-testid={`nav-tab-${tab.id}`}
            >
              {tab.label}
            </button>
          ))}
        </nav>
      </div>

      <div className="wb-topbar__right">
        <button
          type="button"
          className={devicePopoverOpen ? 'wb-g1-trigger wb-g1-trigger--open' : 'wb-g1-trigger'}
          onClick={() => {
            if (accountMenuOpen) onAccountMenuOpenChange(false)
            onToggleDevicePopover()
          }}
          title={`训练设备管理 · ${deviceSummary}`}
          aria-label={`训练设备管理：${deviceSummary}`}
          aria-expanded={devicePopoverOpen}
          data-testid="global-device-trigger"
        >
          <span className={`wb-g1-slot wb-state--${tState}`} data-testid="global-hw-trainer" data-state={tState}>
            <IconBike size={16} />
            <span className="wb-g1-dot" />
          </span>
          <span className={`wb-g1-slot wb-state--${hState}`} data-testid="global-hw-hr" data-state={hState}>
            <IconHeartPulse size={16} />
            <span className="wb-g1-dot" />
          </span>
          <span className={`wb-g1-slot wb-state--${sState}`} data-testid="global-hw-sensor" data-state={sState}>
            <IconGauge size={16} />
            <span className="wb-g1-dot" />
          </span>
        </button>

        <span className="wb-topbar__divider" aria-hidden="true" />

        {showEmbeddedRefresh && (
          <button
            type="button"
            className={embeddedLoading ? 'wb-icon-btn wb-icon-btn--loading' : 'wb-icon-btn'}
            onClick={() => onRefreshEmbedded?.()}
            disabled={embeddedLoading}
            aria-busy={embeddedLoading || undefined}
            title={`刷新当前页面 (${refreshShortcutHint})`}
            aria-label="刷新当前页面"
            data-testid="topbar-embed-refresh"
          >
            <IconRefresh size={15} className={embeddedLoading ? 'wb-icon-spin' : undefined} />
          </button>
        )}

        <button
          type="button"
          className="wb-icon-btn"
          onClick={onToggleTheme}
          title={theme === 'dark' ? '切换浅色外观' : '切换深色外观'}
          aria-label={theme === 'dark' ? '切换浅色外观' : '切换深色外观'}
          data-testid="topbar-theme-toggle"
        >
          {theme === 'dark' ? <IconSun size={15} /> : <IconMoon size={15} />}
        </button>

        {showUpdateBadge && updateVersion && (
          <button
            type="button"
            className="wb-update-pill"
            onClick={() => {
              if (devicePopoverOpen) onToggleDevicePopover()
              if (accountMenuOpen) onAccountMenuOpenChange(false)
              if (onOpenUpdateSettings) onOpenUpdateSettings()
              else onOpenSettings()
            }}
            title={`发现新版本 v${updateVersion}，点击查看更新详情`}
            aria-label={`发现新版本 v${updateVersion}`}
            data-testid="topbar-update-pill"
          >
            <span className="wb-update-pill__dot" aria-hidden="true" />
            <span>新版本 v{updateVersion}</span>
          </button>
        )}

        <div className="wb-avatar-wrap" ref={menuRef}>
          <button
            type="button"
            className={isOffline ? 'wb-avatar-btn wb-avatar-btn--offline' : 'wb-avatar-btn'}
            onClick={() => {
              if (devicePopoverOpen) onToggleDevicePopover()
              onAccountMenuOpenChange(!accountMenuOpen)
            }}
            aria-label="账号与偏好菜单"
            aria-expanded={accountMenuOpen}
            data-testid="topbar-avatar-btn"
          >
            <span>{isReady ? initial : isOffline ? '离' : '登'}</span>
          </button>

          {accountMenuOpen && (
            <div className="wb-avatar-menu" role="menu" data-testid="topbar-account-menu">
              <div className="wb-menu-header">
                <div className="wb-menu-name">
                  <span>{isReady ? displayName : identity.offlineAccountHint?.nickname ?? '未登录 · 本地模式'}</span>
                  <span
                    className={
                      isReady && online
                        ? 'wb-menu-badge wb-menu-badge--ok'
                        : isOffline
                          ? 'wb-menu-badge wb-menu-badge--warn'
                          : 'wb-menu-badge'
                    }
                  >
                    {isReady && online ? '已登录' : isOffline ? '离线模式' : '未登录'}
                  </span>
                </div>
                <span className="wb-menu-meta">
                  {[
                    `FTP ${ftp.watts} W`,
                    formatWeightLabel(profile?.effectiveWeightKg) ?? '体重 待设置'
                  ].join(' · ')}
                </span>
              </div>

              {!isReady && identity.status !== 'unavailable' && (
                <button
                  type="button"
                  className="wb-menu-item wb-menu-item--primary"
                  disabled={isActivityActive}
                  onClick={handleLogin}
                  data-testid="menu-login-btn"
                >
                  <IconLogIn size={14} />
                  <span>登录 CycleStop{communityLabel && <small style={{ display: 'block', whiteSpace: 'normal' }}>{communityLabel}</small>}</span>
                </button>
              )}

              {identity.status === 'unavailable' && (
                <button
                  type="button"
                  className="wb-menu-item"
                  disabled={isActivityActive}
                  onClick={handleRefreshIdentity}
                >
                  <span className="wb-menu-item__left">
                    <IconRefresh size={14} />
                    <span>重试云端连接</span>
                  </span>
                </button>
              )}

              {!identity.community && onOpenNicknameEdit && (isReady || identity.status === 'unavailable') && (
                <button
                  type="button"
                  className="wb-menu-item wb-menu-item--nickname"
                  disabled={!isReady || !online || isActivityActive}
                  onClick={() => {
                    onAccountMenuOpenChange(false)
                    onOpenNicknameEdit()
                  }}
                  title={!isReady || !online ? '离线暂不可用，恢复网络后可修改昵称' : '修改我的 CycleStop 昵称'}
                  data-testid="menu-edit-nickname"
                >
                  <span className="wb-menu-item__left">
                    <IconEdit size={14} />
                    <span className="wb-menu-item__stack">
                      <span>修改昵称</span>
                      <small className="wb-menu-item__sub">
                        {!isReady || !online ? '离线暂不可用' : displayName}
                      </small>
                    </span>
                  </span>
                </button>
              )}

              {onOpenRiderGarage && (
                <button
                  type="button"
                  className="wb-menu-item wb-menu-item--garage"
                  disabled={isActivityActive}
                  onClick={() => {
                    onAccountMenuOpenChange(false)
                    onOpenRiderGarage()
                  }}
                  data-testid="menu-rider-garage"
                >
                  <span className="wb-menu-item__left">
                    <IconBike size={14} />
                    <span className="wb-menu-item__stack">
                      <span>我的形象与战车</span>
                      <small className="wb-menu-item__sub">
                        {formatRiderAppearanceSummary(account.preferences.riderAppearance)}
                      </small>
                    </span>
                  </span>
                </button>
              )}

              <button
                type="button"
                className="wb-menu-item"
                onClick={() => {
                  onAccountMenuOpenChange(false)
                  onOpenLocalHistory()
                }}
                data-testid="menu-local-history"
              >
                <span className="wb-menu-item__left">
                  <IconHardDrive size={14} />
                  <span>本地骑行记录与 FIT</span>
                </span>
              </button>

              <button
                type="button"
                className="wb-menu-item"
                onClick={() => {
                  onAccountMenuOpenChange(false)
                  onOpenSettings()
                }}
                data-testid="menu-settings"
              >
                <span className="wb-menu-item__left">
                  <IconSettings size={14} />
                  <span>设置与系统诊断</span>
                </span>
                {showUpdateBadge && (
                  <span
                    className="wb-menu-update-dot"
                    aria-label="有可用更新"
                    data-testid="menu-settings-update-dot"
                  />
                )}
              </button>

              {onOpenFeedback && (
                <button
                  type="button"
                  className="wb-menu-item"
                  onClick={() => {
                    onAccountMenuOpenChange(false)
                    onOpenFeedback()
                  }}
                  data-testid="menu-feedback"
                >
                  <span className="wb-menu-item__left">
                    <IconMessageSquare size={14} />
                    <span>问题反馈与诊断日志</span>
                  </span>
                </button>
              )}

              {isReady && (
                <>
                  <div className="wb-menu-divider" />
                  <button
                    type="button"
                    className="wb-menu-item wb-menu-item--danger"
                    disabled={isActivityActive}
                    onClick={handleLogout}
                    data-testid="menu-logout-btn"
                  >
                    <span className="wb-menu-item__left">
                      <IconLogOut size={14} />
                      <span>退出登录</span>
                    </span>
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </header>
  )
}
