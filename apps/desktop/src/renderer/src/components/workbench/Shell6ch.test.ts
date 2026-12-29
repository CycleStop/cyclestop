import { auditTextHygiene } from '../../../../../../../tools/public-audit.mjs'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { ReactElement, ReactNode } from 'react'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { TodayStatusSnapshot, UpdateCheckState } from '../../../../shared/contracts'
import { LeftRailShell, NativeTopRightPills, TopChromeBar } from './LeftRailShell'
import { RADIAL_D1_NODES, RADIAL_D1_RADIUS, RadialFabD1 } from './RadialFabD1'
import { TopPulseDeviceSheet } from './TopPulseDeviceSheet'
import { AvatarSystemSheet } from './AvatarSystemSheet'
import { EmbeddedOfflineFallback } from './EmbeddedOfflineFallback'
import { AppearanceAndVisualPreferencesCard } from '../SettingsModal'
import {
  formatRuntimeStatusReason,
  formatScanErrorMessage,
  resolveScanButtonDisabledTitle,
  sanitizeDeviceErrorText
} from './deviceSheetHelpers'

type AnyElement = ReactElement<Record<string, unknown>>

function walk(node: ReactNode, visit: (el: AnyElement) => void): void {
  if (node == null || typeof node === 'boolean' || typeof node === 'string' || typeof node === 'number') return
  if (Array.isArray(node)) {
    for (const c of node) walk(c, visit)
    return
  }
  if (typeof node === 'object' && 'props' in node) {
    const el = node as AnyElement
    visit(el)
    walk(el.props.children as ReactNode, visit)
  }
}

function queryByTestId(root: ReactNode, testId: string): AnyElement | null {
  let found: AnyElement | null = null
  walk(root, el => {
    if (!found && el.props['data-testid'] === testId) found = el
  })
  return found
}

const mockRuntime = {
  ready: true,
  busy: false,
  snapshot: {
    devices: {
      trainer_connection: 'connected',
      hr_connection: 'connected',
      trainer: { id: 'tr-1', label: 'Wahoo KICKR CORE', connection: 'connected' },
      heart_rate: { id: 'hr-1', label: 'Polar H10', connection: 'connected' },
      capabilities: { supports_simulation: true },
      scan: { status: 'idle', devices: [] }
    },
    telemetry: {
      power: { current: true, value: 215 },
      cadence: { current: true, value: 88 },
      heart_rate: { current: true, value: 142 }
    }
  },
  devices: [],
  bindings: { trainer: { kind: 'trainer', id: 'tr-1', label: 'Wahoo KICKR CORE' }, heart_rate: null },
  deviceIssues: { trainer: null, heart_rate: null },
  health: { scan_window_seconds: 15 },
  assistant: { status: { state: 'disconnected' }, devices: [], binding: null, scanStatus: 'idle', operation: null, error: null },
  discover: vi.fn(async () => {}),
  connectDevice: vi.fn(async () => {}),
  disconnectDevice: vi.fn(async () => {}),
  retryClearBinding: vi.fn(async () => {}),
  retrySaveBinding: vi.fn(async () => {})
} as never

const readyAccount = {
  identity: { status: 'ready', user: { id: 'u1', nickname: 'QY', version: 2 }, epoch: 1, authOrigin: 'interactive', offlineAccountHint: null },
  scope: 'user:u1',
  profile: { status: 'ready', source: 'cloud', stale: false, athlete: { basicState: { weightKg: 68 } }, effectiveCloudFtpWatts: 265, effectiveWeightKg: 68, ftpOutOfRange: false, error: null },
  preferences: { manualFtpWatts: null, homeHeroArt: 'studio-v2', qualityPreset: 'high', defaultViewMode: '3d' },
  updatePreferences: vi.fn(async () => {}),
  reloadIdentity: vi.fn()
} as never

const sampleTodayStatus: TodayStatusSnapshot = {
  day: '2026-12-20',
  syncedAt: '2026-12-20T08:00:00.000Z',
  source: 'cloud',
  stale: false,
  hasActivityData: true,
  hasWellnessData: true,
  ctl: 51.3,
  atl: 43.9,
  tsb: 7.4,
  tsbPercent: 14.4,
  riddenLoad: 0,
  unknownLoadCount: 0,
  plannedRemainingLoad: 102,
  statusLabel: '精力充沛',
  statusTone: 'ok',
  hrvToday: 65,
  hrv7d: 64,
  hrvBand: { state: 'established', n: 40, center: 64, low: 58, high: 70 },
  hrvSampleCount: 40,
  rhrToday: 53,
  rhr7d: 53.5,
  rhrBand: { state: 'established', n: 40, center: 53, low: 50, high: 56 },
  rhrSampleCount: 40,
  sleepTodaySeconds: 27_360,
  sleep7dHours: 7.37,
  weightTodayKg: 68.0,
  weight7dKg: 68.1,
  advice: {
    tone: 'ok',
    title: '适合按计划推进',
    badge: '恢复平稳',
    body: '体能充沛，HRV 与静息心率稳居 60 日个人区间，身体适应良好，可按计划推进。'
  }
}

const availableUpdate: UpdateCheckState = {
  currentVersion: '0.7.3',
  platformTarget: 'darwin-arm64',
  channel: 'beta',
  status: 'update_available',
  lastCheckedAt: '2026-12-20T08:00:00.000Z',
  dismissedVersion: null,
  available: {
    version: '0.7.4',
    publishedAt: '2026-12-20T08:00:00.000Z',
    sizeBytes: 160_000_000,
    sha256: 'a'.repeat(64),
    signingState: 'signed_notarized',
    releaseNotes: ['6 频道壳层上线'],
    fileName: 'CycleStop-0.7.4.dmg',
    recommended: true
  }
}

const BANNED_COPY_RE = /\bCycleKit\b|阻力档/

describe('Batch D1 · 6-Channel LeftRail, TopChromeBar, and RadialFabD1', () => {
  it('renders 6 channels (3 | 3) in LeftRailShell and strictly hides update red dot during riding/countdown', () => {
    const idleHtml = renderToStaticMarkup(
      createElement(LeftRailShell, {
        activeChannel: 'today',
        onSelectChannel: vi.fn(),
        theme: 'light',
        onToggleTheme: vi.fn(),
        runtime: mockRuntime,
        account: readyAccount,
        online: true,
        rideOrCountdownLocked: false,
        updateState: availableUpdate,
        topSheetOpen: false,
        avatarSheetOpen: false,
        onOpenDevicesSheet: vi.fn(),
        onToggleAvatarSheet: vi.fn()
      })
    )
    for (const label of ['今日', '课程', '赛段', '日历', '活动', '功率']) {
      expect(idleHtml).toContain(label)
    }
    expect(idleHtml).toContain('data-testid="rail-update-dot"')
    expect(idleHtml).toContain('QY')
    expect(idleHtml).not.toMatch(BANNED_COPY_RE)
    expect(auditTextHygiene('rendered', idleHtml).filter(f => f.ruleId.startsWith('REDLINE_'))).toEqual([])

    const ridingHtml = renderToStaticMarkup(
      createElement(LeftRailShell, {
        activeChannel: 'today',
        onSelectChannel: vi.fn(),
        theme: 'light',
        onToggleTheme: vi.fn(),
        runtime: mockRuntime,
        account: readyAccount,
        online: true,
        rideOrCountdownLocked: true,
        updateState: availableUpdate,
        topSheetOpen: false,
        avatarSheetOpen: false,
        onOpenDevicesSheet: vi.fn(),
        onToggleAvatarSheet: vi.fn()
      })
    )
    expect(ridingHtml).not.toContain('data-testid="rail-update-dot"')
  })

  it('renders /me/* ← 返回 secondary header inside 32px TopChromeBar', () => {
    const meHtml = renderToStaticMarkup(
      createElement(TopChromeBar, {
        platform: 'darwin',
        activeTab: 'me',
        embeddedSubPath: '/me/data-sources',
        isActivityActive: false,
        onBackFromMe: vi.fn(),
        onRefreshEmbedded: vi.fn()
      })
    )
    expect(meHtml).toContain('data-testid="me-subpage-back"')
    expect(meHtml).toContain('返回')
    expect(meHtml).toContain('数据源与同步')
    expect(meHtml).toContain('/me/data-sources')
    expect(meHtml).not.toMatch(BANNED_COPY_RE)
    expect(auditTextHygiene('rendered', meHtml).filter(f => f.ruleId.startsWith('REDLINE_'))).toEqual([])
  })

  it('renders RadialFabD1 with 6 nodes (R=205px, 172°→98°) and hides/disables focus when overlay is open', () => {
    expect(RADIAL_D1_RADIUS).toBe(205)
    expect(RADIAL_D1_NODES.map(n => n.angle)).toEqual([172.0, 157.2, 142.4, 127.6, 112.8, 98.0])

    const visibleHtml = renderToStaticMarkup(
      createElement(RadialFabD1, { activeChannel: 'today', hidden: false, onSelectChannel: vi.fn() })
    )
    expect(visibleHtml).toContain('data-hidden="false"')
    expect(visibleHtml).toContain('data-testid="radial-node-performance"')
    expect(visibleHtml).not.toMatch(BANNED_COPY_RE)
    expect(auditTextHygiene('rendered', visibleHtml).filter(f => f.ruleId.startsWith('REDLINE_'))).toEqual([])

    const hiddenHtml = renderToStaticMarkup(
      createElement(RadialFabD1, { activeChannel: 'today', hidden: true, onSelectChannel: vi.fn() })
    )
    expect(hiddenHtml).toContain('data-hidden="true"')
    expect(hiddenHtml).toContain('tabindex="-1"')
  })

  it('renders NativeTopRightPills with Chinese prefix 负荷 and zero LOAD/负荷', () => {
    const html = renderToStaticMarkup(
      createElement(NativeTopRightPills, {
        runtime: mockRuntime,
        todayStatus: sampleTodayStatus,
        online: true,
        topSheetTab: null,
        onOpenTopSheet: vi.fn()
      })
    )
    expect(html).toContain('精力充沛 +7.4')
    expect(html).toContain('已骑 负荷 0 · 待练 负荷 102')
    expect(html).not.toMatch(BANNED_COPY_RE)
    expect(auditTextHygiene('rendered', html).filter(f => f.ruleId.startsWith('REDLINE_'))).toEqual([])
  })
})

describe('Batch D1 · TopPulseDeviceSheet & AvatarSystemSheet & SettingsModal preferences', () => {
  it('renders full-field 今日状态 tab and full DevicePopover state machine in TopPulseDeviceSheet with zero banned terms', () => {
    const pulseHtml = renderToStaticMarkup(
      createElement(TopPulseDeviceSheet, {
        open: true,
        activeTab: 'pulse',
        onTabChange: vi.fn(),
        runtime: mockRuntime,
        account: readyAccount,
        todayStatus: sampleTodayStatus,
        online: true,
        scanRequested: false,
        pendingLaunch: null,
        onDiscover: vi.fn(),
        onClose: vi.fn(),
        onClearPendingLaunch: vi.fn()
      })
    )
    expect(pulseHtml).toContain('+7.4')
    expect(pulseHtml).toContain('长期体能')
    expect(pulseHtml).toContain('51.3')
    expect(pulseHtml).toContain('短期疲劳')
    expect(pulseHtml).toContain('43.9')
    expect(pulseHtml).toContain('负荷 0')
    expect(pulseHtml).toContain('计划待练 负荷 102')
    expect(pulseHtml).toContain('HRV (ms)')
    expect(pulseHtml).toContain('静息心率 (bpm)')
    expect(pulseHtml).toContain('7h36m')
    expect(pulseHtml).toContain('68.0')
    expect(pulseHtml).toContain('适合按计划推进')
    expect(pulseHtml).not.toMatch(BANNED_COPY_RE)
    expect(auditTextHygiene('rendered', pulseHtml).filter(f => f.ruleId.startsWith('REDLINE_'))).toEqual([])

    const devicesHtml = renderToStaticMarkup(
      createElement(TopPulseDeviceSheet, {
        open: true,
        activeTab: 'devices',
        onTabChange: vi.fn(),
        runtime: mockRuntime,
        account: readyAccount,
        todayStatus: sampleTodayStatus,
        online: true,
        scanRequested: false,
        pendingLaunch: { kind: 'segment', title: '西湖龙井爬坡', sceneLabel: '杭州 · 西湖龙井', onContinue: vi.fn() },
        onDiscover: vi.fn(),
        onClose: vi.fn(),
        onClearPendingLaunch: vi.fn()
      })
    )
    expect(devicesHtml).toContain('西湖龙井爬坡')
    expect(devicesHtml).toContain('支持 ERG 控阻与 SIM 实时变坡')
    expect(devicesHtml).toContain('扫描附近设备')
    expect(devicesHtml).toContain('立即继续发车')
    expect(devicesHtml).not.toMatch(BANNED_COPY_RE)
    expect(auditTextHygiene('rendered', devicesHtml).filter(f => f.ruleId.startsWith('REDLINE_'))).toEqual([])
  })

  it('enforces N-P0-3 ride/countdown protection in AvatarSystemSheet (hides update dot/pill, disables logout)', () => {
    const idleHtml = renderToStaticMarkup(
      createElement(AvatarSystemSheet, {
        open: true,
        account: readyAccount,
        online: true,
        rideOrCountdownLocked: false,
        pendingUploadCount: 2,
        updateState: availableUpdate,
        appVersion: '0.7.3',
        onClose: vi.fn(),
        onLogin: vi.fn(),
        onRefreshIdentity: vi.fn(),
        onLogout: vi.fn(),
        onOpenNicknameEdit: vi.fn(),
        onOpenRiderGarage: vi.fn(),
        onOpenMeSubpage: vi.fn(),
        onOpenLocalHistory: vi.fn(),
        onOpenSettings: vi.fn(),
        onOpenUpdateSettings: vi.fn(),
        onOpenFeedback: vi.fn()
      })
    )
    expect(idleHtml).toContain('我的形象与战车')
    expect(idleHtml).toContain('数据源与同步')
    expect(idleHtml).toContain('会员与账单')
    expect(idleHtml).toContain('访问令牌与 MCP')
    expect(idleHtml).toContain('账号安全与数据主权')
    expect(idleHtml).toContain('本地骑行记录与 FIT')
    expect(idleHtml).toContain('data-testid="avatar-settings-update-dot"')
    expect(idleHtml).toContain('发现 v0.7.4')
    expect(idleHtml).not.toContain('data-testid="avatar-switch-account-btn"')
    expect(idleHtml).not.toContain('切换账号')
    expect(idleHtml).not.toMatch(BANNED_COPY_RE)
    expect(auditTextHygiene('rendered', idleHtml).filter(f => f.ruleId.startsWith('REDLINE_'))).toEqual([])

    const ridingHtml = renderToStaticMarkup(
      createElement(AvatarSystemSheet, {
        open: true,
        account: readyAccount,
        online: true,
        rideOrCountdownLocked: true,
        pendingUploadCount: 0,
        updateState: availableUpdate,
        appVersion: '0.7.3',
        onClose: vi.fn(),
        onLogin: vi.fn(),
        onRefreshIdentity: vi.fn(),
        onLogout: vi.fn(),
        onOpenNicknameEdit: vi.fn(),
        onOpenRiderGarage: vi.fn(),
        onOpenMeSubpage: vi.fn(),
        onOpenLocalHistory: vi.fn(),
        onOpenSettings: vi.fn(),
        onOpenUpdateSettings: vi.fn(),
        onOpenFeedback: vi.fn()
      })
    )
    expect(ridingHtml).not.toContain('data-testid="avatar-settings-update-dot"')
    expect(ridingHtml).not.toContain('data-testid="avatar-footer-update-pill"')
    expect(ridingHtml).toContain('data-testid="avatar-logout-btn"')
    expect(ridingHtml).toMatch(/disabled=""[^>]*data-testid="avatar-logout-btn"/)

    // Unavailable/offline session still allows relogin & logout (never traps user)
    const unavailableAccount = {
      ...(readyAccount as unknown as Record<string, unknown>),
      identity: {
        status: 'unavailable' as const,
        user: null,
        epoch: 2,
        authOrigin: null,
        offlineAccountHint: { userId: 'u_7', nickname: 'QyT3', updatedAt: '2026-12-22T00:00:00Z' }
      }
    } as unknown as typeof readyAccount
    const unavailableHtml = renderToStaticMarkup(
      createElement(AvatarSystemSheet, {
        open: true,
        account: unavailableAccount,
        online: true,
        rideOrCountdownLocked: false,
        pendingUploadCount: 0,
        updateState: null,
        appVersion: '0.7.3',
        onClose: vi.fn(),
        onLogin: vi.fn(),
        onRefreshIdentity: vi.fn(),
        onLogout: vi.fn(),
        onOpenNicknameEdit: vi.fn(),
        onOpenRiderGarage: vi.fn(),
        onOpenMeSubpage: vi.fn(),
        onOpenLocalHistory: vi.fn(),
        onOpenSettings: vi.fn(),
        onOpenUpdateSettings: vi.fn(),
        onOpenFeedback: vi.fn()
      })
    )
    expect(unavailableHtml).toContain('data-testid="avatar-relogin-btn"')
    expect(unavailableHtml).toContain('重新登录')
    expect(unavailableHtml).not.toMatch(/disabled=""[^>]*data-testid="avatar-logout-btn"/)
  })

  it('covers all 4 embedded channels in EmbeddedOfflineFallback with zero banned terms', () => {
    for (const tab of ['calendar', 'activities', 'performance', 'me'] as const) {
      const html = renderToStaticMarkup(
        createElement(EmbeddedOfflineFallback, {
          tab,
          status: { state: 'offline', tab },
          localRideCount: 1,
          pendingUploadCount: 1,
          onReload: vi.fn(),
          onGoHome: vi.fn(),
          onGoCourse: vi.fn(),
          onOpenLocalHistory: vi.fn()
        })
      )
      expect(html).toContain('重新连接')
      expect(html).toContain('管理本地 FIT')
      expect(html).not.toMatch(BANNED_COPY_RE)
      expect(auditTextHygiene('rendered', html).filter(f => f.ruleId.startsWith('REDLINE_'))).toEqual([])
    }
  })

  it('renders 3-choice hero art in AppearanceAndVisualPreferencesCard without retired 2D view option', () => {
    const html = renderToStaticMarkup(
      createElement(AppearanceAndVisualPreferencesCard, { account: readyAccount })
    )
    expect(html).toContain('建筑日光画室')
    expect(html).toContain('云海盘山拂晓')
    expect(html).toContain('经典骑手画室')
    expect(html).not.toContain('默认 2D')
    expect(html).not.toMatch(BANNED_COPY_RE)
    expect(auditTextHygiene('rendered', html).filter(f => f.ruleId.startsWith('REDLINE_'))).toEqual([])
  })

  it('keeps .wb-status-bar offset clear of the 54px left rail so the bottom-left avatar button is never occluded', () => {
    const css = readFileSync(resolve(__dirname, 'workbench.css'), 'utf8')
    const match = /\.wb-status-bar\s*\{([^}]*)\}/.exec(css)
    expect(match).not.toBeNull()
    const body = match![1] ?? ''
    expect(body).toContain('var(--wb-rail-width, 54px)')
    expect(body).not.toMatch(/left:\s*24px\b/)
  })

  it('tracks hoveredChannel via synchronous ref in RadialFabD1 so fast drag-release never drops channel switches', () => {
    const src = readFileSync(resolve(__dirname, 'RadialFabD1.tsx'), 'utf8')
    expect(src).toContain('hoveredChannelRef')
    expect(src).toContain('hoveredChannelRef.current')
  })

  it('uses authoritative mountain-sunrise BRAND_ASSETS.markA1 in LeftRailShell and avoids clipping scaled D1 quarter-pie bezel', () => {
    const railSrc = readFileSync(resolve(__dirname, 'LeftRailShell.tsx'), 'utf8')
    expect(railSrc).toContain('BRAND_ASSETS.markA1')
    expect(railSrc).toContain('width={28} height={28}')

    const shellCss = readFileSync(resolve(__dirname, 'shell6ch.css'), 'utf8')
    expect(shellCss).toContain('.cs-rail-brand img')
    expect(shellCss).toContain('clip-path: circle(68px at 100% 100%)')
  })

  it('Item 211 P0-3: TopPulseDeviceSheet explains starting / failed runtime states, provides one-click feedback export, tooltips, and inline scan errors with zero banned copy', () => {
    const startingRuntime = {
      ...(mockRuntime as unknown as Record<string, unknown>),
      ready: false,
      busy: false,
      status: { state: 'starting' },
      error: null,
      snapshot: null
    } as never

    const startingHtml = renderToStaticMarkup(
      createElement(TopPulseDeviceSheet, {
        open: true,
        activeTab: 'devices',
        onTabChange: vi.fn(),
        runtime: startingRuntime,
        account: readyAccount,
        todayStatus: sampleTodayStatus,
        online: true,
        scanRequested: false,
        pendingLaunch: null,
        onDiscover: vi.fn(),
        onOpenFeedback: vi.fn(),
        onClose: vi.fn(),
        onClearPendingLaunch: vi.fn()
      })
    )
    expect(startingHtml).toContain('data-testid="device-runtime-status-banner"')
    expect(startingHtml).toContain('训练引擎正在启动，请稍候几秒…')
    expect(startingHtml).toContain('title="训练引擎正在启动，请稍候几秒后再扫描"')
    expect(startingHtml).not.toContain('data-testid="device-runtime-feedback-btn"')
    expect(startingHtml).not.toMatch(BANNED_COPY_RE)
    expect(auditTextHygiene('rendered', startingHtml).filter(f => f.ruleId.startsWith('REDLINE_'))).toEqual([])

    const failedRuntime = {
      ...(mockRuntime as unknown as Record<string, unknown>),
      ready: false,
      busy: false,
      status: {
        state: 'failed',
        code: 'ERR_DLOPEN_FAILED',
        detail: 'ERR_DLOPEN_FAILED: The specified module could not be found. C:\\Users\\alice\\cyclekit_napi.win32-x64-msvc.node'
      },
      error: 'ERR_DLOPEN_FAILED',
      snapshot: null
    } as never

    const failedHtml = renderToStaticMarkup(
      createElement(TopPulseDeviceSheet, {
        open: true,
        activeTab: 'devices',
        onTabChange: vi.fn(),
        runtime: failedRuntime,
        account: readyAccount,
        todayStatus: sampleTodayStatus,
        online: true,
        scanRequested: false,
        pendingLaunch: null,
        onDiscover: vi.fn(),
        onOpenFeedback: vi.fn(),
        onClose: vi.fn(),
        onClearPendingLaunch: vi.fn()
      })
    )
    expect(failedHtml).toContain('data-testid="device-runtime-status-banner"')
    expect(failedHtml).toContain('训练引擎启动失败，常见原因：安全软件拦截或缺少系统运行库')
    expect(failedHtml).toContain('data-testid="device-runtime-error-detail"')
    expect(failedHtml).toContain('ERR_DLOPEN_FAILED')
    expect(failedHtml).toContain('data-testid="device-runtime-feedback-btn"')
    expect(failedHtml).toContain('反馈并导出诊断日志')
    expect(failedHtml).toContain('title="训练引擎启动失败，请查看上方提示或反馈导出诊断日志"')
    expect(failedHtml).not.toContain('alice')
    expect(failedHtml).not.toMatch(BANNED_COPY_RE)
    expect(auditTextHygiene('rendered', failedHtml).filter(f => f.ruleId.startsWith('REDLINE_'))).toEqual([])

    // Ready state with inline BLE scan error (no silent swallow)
    const scanErrMsg = formatScanErrorMessage(
      new Error('Error invoking remote method \'devices:scan\': Error: {"code":"BLUETOOTH_ADAPTER_UNAVAILABLE","message":"Bluetooth adapter is powered off"}')
    )
    expect(scanErrMsg).toContain('蓝牙')
    expect(scanErrMsg).not.toMatch(BANNED_COPY_RE)
    expect(auditTextHygiene('rendered', scanErrMsg).filter(f => f.ruleId.startsWith('REDLINE_'))).toEqual([])

    const scanErrorHtml = renderToStaticMarkup(
      createElement(TopPulseDeviceSheet, {
        open: true,
        activeTab: 'devices',
        onTabChange: vi.fn(),
        runtime: mockRuntime,
        account: readyAccount,
        todayStatus: sampleTodayStatus,
        online: true,
        scanRequested: true,
        scanError: scanErrMsg,
        pendingLaunch: null,
        onDiscover: vi.fn(),
        onOpenFeedback: vi.fn(),
        onClose: vi.fn(),
        onClearPendingLaunch: vi.fn()
      })
    )
    expect(scanErrorHtml).toContain('data-testid="device-scan-error-banner"')
    expect(scanErrorHtml).toContain(scanErrMsg)
    expect(scanErrorHtml).toContain('data-testid="device-scan-error-feedback-btn"')
    expect(scanErrorHtml).not.toMatch(BANNED_COPY_RE)
    expect(auditTextHygiene('rendered', scanErrorHtml).filter(f => f.ruleId.startsWith('REDLINE_'))).toEqual([])

    // Helper coverage: disabled titles & path redaction
    expect(
      resolveScanButtonDisabledTitle({ ready: true, statusState: 'ready', blocked: true, busy: false, scanning: false })
    ).toBe('骑行进行中，暂不支持重新扫描附近设备')
    expect(
      resolveScanButtonDisabledTitle({ ready: true, statusState: 'ready', blocked: false, busy: false, scanning: true })
    ).toBe('正在扫描附近设备，请稍候')
    expect(
      formatRuntimeStatusReason({ state: 'failed', code: 'MODULE_NOT_FOUND', detail: 'Cannot find module' })
    ).toContain('安全软件')
    expect(
      sanitizeDeviceErrorText('Failed at C:\\Users\\secretuser\\file and /sandbox/user/path for user@example.com')
    ).not.toMatch(/secretuser|bob|user@example\.com/)
  })
})
