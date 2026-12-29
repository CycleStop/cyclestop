import type { EmbeddedWebStatus, TodayStatusSnapshot, UpdateCheckState } from '../../../../shared/contracts'
import { shouldShowUpdateBadge } from '../../../../shared/desktopReleaseContract'
import type { DesktopTheme } from '../../styles/theme'
import type { ProductRuntime } from '../../App'
import type { useAccountFacts } from '../accountFacts'
import { BRAND_ASSETS } from '../../assets/design-v2/sceneVisualRegistry'
import { shouldShowEmbeddedRefreshButton } from './embeddedRefresh'
import {
  resolveMeSubpageMeta,
  SHELL_CHANNELS,
  type PrimaryChannelId,
  type WorkbenchTab
} from './workbenchTypes'
import {
  IconBike,
  IconChevronLeft,
  IconHeartPulse,
  IconMoon,
  IconRefresh,
  IconSun
} from './WorkbenchIcons'

export type DeviceDotState = 'ok' | 'warn' | 'err' | 'off'

export function resolveTrainerDotState(runtime: ProductRuntime): DeviceDotState {
  const conn = runtime.snapshot?.devices.trainer_connection
  const scanning = runtime.snapshot?.devices.scan.status === 'scanning'
  if (runtime.deviceIssues.trainer) return 'err'
  if (conn === 'connected') return 'ok'
  if (scanning) return 'warn'
  return 'off'
}

export function resolveHrDotState(runtime: ProductRuntime): DeviceDotState {
  const conn = runtime.snapshot?.devices.hr_connection
  const scanning = runtime.snapshot?.devices.scan.status === 'scanning'
  if (runtime.deviceIssues.heart_rate) return 'err'
  if (conn === 'connected') return 'ok'
  if (scanning) return 'warn'
  return 'off'
}

export function resolveUserInitials(account: ReturnType<typeof useAccountFacts>, online: boolean): string {
  const isReady = account.identity.status === 'ready'
  const isOffline = account.identity.status === 'unavailable' || !online
  if (!isReady) return isOffline ? '离' : '登'
  const raw = (account.identity.user?.nickname || '').trim()
  if (!raw) return 'CS'
  const chars = Array.from(raw)
  if (/^[A-Za-z0-9]/.test(chars[0] ?? '') && chars.length >= 2 && /^[A-Za-z0-9]/.test(chars[1] ?? '')) {
    return `${chars[0]}${chars[1]}`.toUpperCase()
  }
  return (chars[0] ?? 'C').toUpperCase()
}

export function ChannelGlyph({ channel }: { channel: PrimaryChannelId }) {
  switch (channel) {
    case 'today':
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3.5 16.8h17" />
          <path d="M7.2 16.8a4.8 4.8 0 0 1 9.6 0" />
          <path d="M12 6.8v2.2M6.8 9.2l1.4 1.4M17.2 9.2l-1.4 1.4" />
          <circle cx="12" cy="14.2" r="1.4" fill="currentColor" stroke="none" />
        </svg>
      )
    case 'courses':
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M4.5 18.2h15" />
          <rect x="5.5" y="12.2" width="3" height="6" rx="1" />
          <rect x="10.5" y="6.8" width="3" height="11.4" rx="1" />
          <rect x="15.5" y="9.8" width="3" height="8.4" rx="1" />
        </svg>
      )
    case 'segments':
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3.5 17.8l5.5-8.6 4.1 5.1 2.9-3.6 4.5 7.1H3.5z" />
          <circle cx="16.8" cy="6.6" r="1.7" fill="currentColor" stroke="none" />
        </svg>
      )
    case 'calendar':
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <rect x="4" y="5.5" width="16" height="14.5" rx="2.5" />
          <path d="M4 10h16M8.5 3.6v3M15.5 3.6v3" />
          <circle cx="12" cy="14.6" r="1.5" fill="currentColor" stroke="none" />
        </svg>
      )
    case 'activities':
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3.2 13h4l2.4-5.8 3.9 10.6 2.5-4.8h4.8" />
        </svg>
      )
    case 'performance':
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M4 18.5h16" />
          <path d="M5.5 15.2l4.2-4.4 3.4 2.6 5.4-6.4" />
          <circle cx="18.5" cy="7" r="1.6" fill="currentColor" stroke="none" />
        </svg>
      )
  }
}

export function TopChromeBar({
  platform,
  activeTab,
  embeddedSubPath,
  isActivityActive,
  showResult = false,
  embeddedStatus,
  onBackFromMe,
  onRefreshEmbedded
}: {
  platform: string
  activeTab: WorkbenchTab
  embeddedSubPath?: string
  isActivityActive: boolean
  showResult?: boolean
  embeddedStatus?: EmbeddedWebStatus
  onBackFromMe(): void
  onRefreshEmbedded(): void
}) {
  const isMeSubpage = activeTab === 'me'
  const meMeta = isMeSubpage ? resolveMeSubpageMeta(embeddedSubPath) : null
  const showRefresh = shouldShowEmbeddedRefreshButton({ activeTab, isActivityActive, showResult })
  const loading = embeddedStatus?.state === 'loading'
  const shortcutHint = platform === 'darwin' ? '⌘R' : 'Ctrl+R'

  return (
    <header
      className="cs-top-chrome"
      style={{
        paddingLeft: platform === 'darwin' ? '82px' : '12px',
        paddingRight: platform === 'win32' ? '148px' : '12px'
      }}
      data-testid="desktop-top-chrome"
    >
      <div className="cs-top-chrome__left">
        {isMeSubpage && meMeta ? (
          <div className="cs-me-bar" data-testid="me-subpage-bar">
            <button
              type="button"
              className="cs-me-back-btn"
              onClick={onBackFromMe}
              data-testid="me-subpage-back"
            >
              <IconChevronLeft size={13} />
              <span>返回</span>
            </button>
            <strong className="cs-me-bar__title">{meMeta.title}</strong>
            <span className="cs-me-bar__route">{meMeta.path}</span>
          </div>
        ) : (
          <span className="cs-top-chrome__brand">CycleStop</span>
        )}
      </div>

      <div className="cs-top-chrome__right">
        {showRefresh && (
          <button
            type="button"
            className={loading ? 'cs-top-chrome__btn is-loading' : 'cs-top-chrome__btn'}
            onClick={onRefreshEmbedded}
            disabled={loading}
            aria-busy={loading || undefined}
            title={`刷新当前页面 (${shortcutHint})`}
            aria-label="刷新当前页面"
            data-testid="topbar-embed-refresh"
          >
            <IconRefresh size={13} className={loading ? 'wb-icon-spin' : undefined} />
          </button>
        )}
      </div>
    </header>
  )
}

export function NativeTopRightPills({
  runtime,
  todayStatus,
  online,
  topSheetTab,
  onOpenTopSheet
}: {
  runtime: ProductRuntime
  todayStatus: TodayStatusSnapshot | null
  online: boolean
  topSheetTab: 'pulse' | 'devices' | null
  onOpenTopSheet(tab: 'pulse' | 'devices'): void
}) {
  const tState = resolveTrainerDotState(runtime)
  const hState = resolveHrDotState(runtime)
  const tsbText =
    todayStatus?.hasActivityData && todayStatus.tsb !== null
      ? `${todayStatus.tsb >= 0 ? '+' : ''}${todayStatus.tsb.toFixed(1)}`
      : null
  const statusLabel = !online
    ? '离线模式'
    : todayStatus?.hasActivityData
      ? todayStatus.statusLabel
      : '今日状态'
  const pulseDotCls = !online
    ? 'is-warn'
    : todayStatus?.statusTone === 'ok'
      ? 'is-ok'
      : todayStatus?.statusTone === 'warn' || todayStatus?.statusTone === 'danger'
        ? 'is-warn'
        : 'is-neutral'
  const riddenLoad = todayStatus?.riddenLoad ?? 0
  const plannedLoad = todayStatus?.plannedRemainingLoad ?? 0

  return (
    <div className="cs-native-top-pills" data-testid="native-top-right-pills">
      <button
        type="button"
        className={topSheetTab === 'pulse' ? 'cs-top-pill cs-top-pill--pulse is-open' : 'cs-top-pill cs-top-pill--pulse'}
        onClick={() => onOpenTopSheet('pulse')}
        aria-expanded={topSheetTab === 'pulse'}
        data-testid="native-top-pulse-pill"
      >
        <span className={`cs-pill-dot ${pulseDotCls}`} aria-hidden="true" />
        <span className="cs-pill-status">
          {statusLabel}
          {tsbText ? ` ${tsbText}` : ''}
        </span>
        <span className="cs-pill-sep" aria-hidden="true">|</span>
        <span className="cs-pill-load tnum">
          已骑 负荷 {riddenLoad} · 待练 负荷 {plannedLoad}
        </span>
      </button>

      <button
        type="button"
        className={topSheetTab === 'devices' ? 'cs-top-pill cs-top-pill--devices is-open' : 'cs-top-pill cs-top-pill--devices'}
        onClick={() => onOpenTopSheet('devices')}
        aria-expanded={topSheetTab === 'devices'}
        aria-label="训练设备连接状态"
        data-testid="native-top-devices-pill"
      >
        <span className={`cs-hw-mini wb-state--${tState}`} data-testid="global-hw-trainer" data-state={tState}>
          <IconBike size={15} />
          <i className="cs-hw-mini__dot" aria-hidden="true" />
        </span>
        <span className={`cs-hw-mini wb-state--${hState}`} data-testid="global-hw-hr" data-state={hState}>
          <IconHeartPulse size={15} />
          <i className="cs-hw-mini__dot" aria-hidden="true" />
        </span>
      </button>
    </div>
  )
}

export function LeftRailShell({
  activeChannel,
  onSelectChannel,
  theme,
  onToggleTheme,
  runtime,
  account,
  online,
  rideOrCountdownLocked,
  updateState,
  topSheetOpen,
  avatarSheetOpen,
  onOpenDevicesSheet,
  onToggleAvatarSheet
}: {
  activeChannel: PrimaryChannelId | 'me'
  onSelectChannel(channel: PrimaryChannelId): void
  theme: DesktopTheme
  onToggleTheme(): void
  runtime: ProductRuntime
  account: ReturnType<typeof useAccountFacts>
  online: boolean
  rideOrCountdownLocked: boolean
  updateState?: UpdateCheckState | null
  topSheetOpen: boolean
  avatarSheetOpen: boolean
  onOpenDevicesSheet(): void
  onToggleAvatarSheet(): void
}) {
  const tState = resolveTrainerDotState(runtime)
  const hState = resolveHrDotState(runtime)
  const btState: DeviceDotState =
    tState === 'err' || hState === 'err'
      ? 'err'
      : tState === 'ok'
        ? 'ok'
        : tState === 'warn' || hState === 'warn'
          ? 'warn'
          : 'off'

  const initials = resolveUserInitials(account, online)
  // Ride-safety & N-P0-3 hard red line: NEVER show update red dot during riding or countdown.
  const showUpdateDot = shouldShowUpdateBadge(updateState, rideOrCountdownLocked)
  const updateVersion = showUpdateDot ? updateState?.available?.version ?? null : null

  const rideChannels = SHELL_CHANNELS.filter(c => c.group === 'ride')
  const trainChannels = SHELL_CHANNELS.filter(c => c.group === 'train')

  return (
    <nav className="cs-left-rail" aria-label="全站主导航栏" data-testid="left-rail-shell">
      <button
        type="button"
        className="cs-rail-brand"
        onClick={() => onSelectChannel('today')}
        disabled={rideOrCountdownLocked}
        title="CycleStop · 返回今日"
        aria-label="CycleStop · 返回今日"
        data-testid="rail-brand-home"
      >
        <img src={BRAND_ASSETS.markA1} alt="" width={28} height={28} />
      </button>

      <div className="cs-rail-group" role="list">
        {rideChannels.map(ch => {
          const active = activeChannel === ch.id
          return (
            <button
              key={ch.id}
              type="button"
              className={active ? 'cs-rail-item is-active' : 'cs-rail-item'}
              aria-current={active ? 'page' : undefined}
              disabled={rideOrCountdownLocked}
              onClick={() => onSelectChannel(ch.id)}
              data-testid={`nav-channel-${ch.id}`}
            >
              <span className="cs-rail-icon">
                <ChannelGlyph channel={ch.id} />
              </span>
              <span className="cs-rail-label">{ch.label}</span>
            </button>
          )
        })}
      </div>

      <div className="cs-rail-divider" aria-hidden="true" />

      <div className="cs-rail-group" role="list">
        {trainChannels.map(ch => {
          const active = activeChannel === ch.id
          return (
            <button
              key={ch.id}
              type="button"
              className={active ? 'cs-rail-item is-active' : 'cs-rail-item'}
              aria-current={active ? 'page' : undefined}
              disabled={rideOrCountdownLocked}
              onClick={() => onSelectChannel(ch.id)}
              data-testid={`nav-channel-${ch.id}`}
            >
              <span className="cs-rail-icon">
                <ChannelGlyph channel={ch.id} />
              </span>
              <span className="cs-rail-label">{ch.label}</span>
            </button>
          )
        })}
      </div>

      <div className="cs-rail-spacer" />

      <div className="cs-rail-utilities">
        <button
          type="button"
          className={topSheetOpen ? 'cs-rail-util-btn is-active' : 'cs-rail-util-btn'}
          onClick={onOpenDevicesSheet}
          title="设备连接管理"
          aria-label="设备连接管理"
          aria-expanded={topSheetOpen}
          data-testid="rail-btn-devices"
        >
          <span className="cs-rail-bt-wrap">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M7.5 7.5l9 9-4.5 4.5V3l4.5 4.5-9 9" />
            </svg>
            <span className={`cs-rail-bt-dot is-${btState}`} data-testid="rail-trainer-dot" />
          </span>
        </button>

        <button
          type="button"
          className="cs-rail-util-btn"
          onClick={onToggleTheme}
          title={theme === 'dark' ? '切换骨白浅色外观' : '切换炭黑深色外观'}
          aria-label={theme === 'dark' ? '切换骨白浅色外观' : '切换炭黑深色外观'}
          data-testid="rail-btn-theme"
        >
          {theme === 'dark' ? <IconSun size={16} /> : <IconMoon size={16} />}
        </button>

        <button
          type="button"
          className={avatarSheetOpen ? 'cs-rail-avatar-btn is-open' : 'cs-rail-avatar-btn'}
          onClick={onToggleAvatarSheet}
          title="个人与系统抽屉"
          aria-label="个人与系统抽屉"
          aria-expanded={avatarSheetOpen}
          data-testid="rail-btn-avatar"
        >
          <span className="cs-rail-avatar-circle">{initials}</span>
          {showUpdateDot && updateVersion && (
            <span
              className="cs-rail-update-dot"
              title={`发现新版本 v${updateVersion}`}
              aria-label={`发现新版本 v${updateVersion}`}
              data-testid="rail-update-dot"
            />
          )}
        </button>
      </div>
    </nav>
  )
}
