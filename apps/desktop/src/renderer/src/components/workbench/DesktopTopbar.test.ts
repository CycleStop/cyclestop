import type { ReactElement, ReactNode } from 'react'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('react', async () => {
  const actual = await vi.importActual<typeof import('react')>('react')
  return {
    ...actual,
    useRef: <T,>(initial: T) => ({ current: initial }),
    useEffect: () => {}
  }
})

import type { EmbeddedWebTab } from '../../../../shared/contracts'
import { DesktopTopbar, sensorDotState } from './DesktopTopbar'
import type { WorkbenchTab } from './workbenchTypes'

type AnyElement = ReactElement<Record<string, unknown>>

function walkElements(node: ReactNode, visit: (el: AnyElement) => void): void {
  if (node == null || typeof node === 'boolean' || typeof node === 'string' || typeof node === 'number') return
  if (Array.isArray(node)) {
    for (const child of node) walkElements(child, visit)
    return
  }
  if (typeof node === 'object' && 'props' in node) {
    const el = node as AnyElement
    visit(el)
    walkElements(el.props.children as ReactNode, visit)
  }
}

function queryByTestId(root: ReactNode, testId: string): AnyElement | null {
  let found: AnyElement | null = null
  walkElements(root, el => {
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
      hr_connection: 'disconnected',
      trainer: { label: 'Wahoo KICKR' },
      scan: { status: 'idle', devices: [] }
    },
    telemetry: {}
  },
  deviceIssues: { trainer: null, heart_rate: null },
  assistant: { status: { state: 'disconnected' }, devices: [], binding: null, scanStatus: 'idle', operation: null, error: null }
} as never

const mockAccount = {
  identity: { status: 'ready', user: { id: 'u1', nickname: '测试骑手' }, epoch: 1, authOrigin: 'interactive', offlineAccountHint: null },
  scope: 'user:u1',
  profile: { status: 'ready', source: 'cloud', stale: false, athlete: null, effectiveCloudFtpWatts: 250, effectiveWeightKg: 68, ftpOutOfRange: false, error: null },
  preferences: { manualFtpWatts: null },
  updatePreferences: vi.fn(),
  reloadIdentity: vi.fn()
} as never

function baseProps(overrides: Partial<Parameters<typeof DesktopTopbar>[0]> = {}): Parameters<typeof DesktopTopbar>[0] {
  return {
    platform: 'darwin',
    activeTab: 'training',
    onSelectTab: vi.fn(),
    theme: 'light',
    onToggleTheme: vi.fn(),
    runtime: mockRuntime,
    account: mockAccount,
    online: true,
    isActivityActive: false,
    showResult: false,
    embeddedStatus: { state: 'ready', tab: 'training' },
    onRefreshEmbedded: vi.fn(),
    devicePopoverOpen: false,
    onToggleDevicePopover: vi.fn(),
    accountMenuOpen: false,
    onAccountMenuOpenChange: vi.fn(),
    onOpenSettings: vi.fn(),
    onOpenLocalHistory: vi.fn(),
    ...overrides
  }
}

describe('DesktopTopbar embedded manual refresh button', () => {
  it.each<EmbeddedWebTab>(['training', 'me'])(
    'shows refresh button on embedded tab "%s" and invokes onRefreshEmbedded when clicked',
    tab => {
      const onRefreshEmbedded = vi.fn()
      const tree = DesktopTopbar(baseProps({ activeTab: tab, embeddedStatus: { state: 'ready', tab }, onRefreshEmbedded }))
      const btn = queryByTestId(tree, 'topbar-embed-refresh')
      expect(btn).not.toBeNull()
      expect(btn?.props['aria-label']).toBe('刷新当前页面')
      expect(btn?.props.title).toBe('刷新当前页面 (⌘R)')
      expect(btn?.props.disabled).toBe(false)

      ;(btn?.props.onClick as () => void)()
      expect(onRefreshEmbedded).toHaveBeenCalledTimes(1)
    }
  )

  it('hides Assistant tab, omits voice copy from device summary, and ignores hidden assistant state in sensorDotState when ASSISTANT_CLIENT_ENABLED is false', () => {
    const assistantConnectedRuntime = {
      ...(mockRuntime as Record<string, unknown>),
      assistant: {
        status: { state: 'connected', id: 'mic-1', label: 'Mic', voiceActive: true },
        devices: [],
        binding: null,
        scanStatus: 'completed',
        operation: null,
        error: null
      }
    } as never
    const assistantScanningRuntime = {
      ...(mockRuntime as Record<string, unknown>),
      assistant: {
        status: { state: 'connecting' },
        devices: [],
        binding: null,
        scanStatus: 'scanning',
        operation: null,
        error: null
      }
    } as never
    const assistantErrorRuntime = {
      ...(mockRuntime as Record<string, unknown>),
      assistant: {
        status: { state: 'error', error: 'VOICE_FAILED' },
        devices: [],
        binding: null,
        scanStatus: 'failed',
        operation: null,
        error: 'VOICE_FAILED'
      }
    } as never
    const powerCurrentRuntime = {
      ...(mockRuntime as Record<string, unknown>),
      snapshot: {
        ...(mockRuntime as { snapshot: Record<string, unknown> }).snapshot,
        telemetry: { power: { current: true, value: 210 } }
      },
      assistant: {
        status: { state: 'error', error: 'VOICE_FAILED' },
        devices: [],
        binding: null,
        scanStatus: 'failed',
        operation: null,
        error: 'VOICE_FAILED'
      }
    } as never

    expect(sensorDotState(assistantConnectedRuntime)).toBe('off')
    expect(sensorDotState(assistantScanningRuntime)).toBe('off')
    expect(sensorDotState(assistantErrorRuntime)).toBe('off')
    expect(sensorDotState(powerCurrentRuntime)).toBe('ok')

    const tree = DesktopTopbar(baseProps({ activeTab: 'today', runtime: assistantErrorRuntime }))
    expect(queryByTestId(tree, 'nav-tab-assistant')).toBeNull()
    expect(queryByTestId(tree, 'nav-tab-today')).not.toBeNull()
    expect(queryByTestId(tree, 'nav-tab-courses')).not.toBeNull()
    expect(queryByTestId(tree, 'nav-tab-segments')).not.toBeNull()
    expect(queryByTestId(tree, 'nav-tab-calendar')).not.toBeNull()
    expect(queryByTestId(tree, 'nav-tab-activities')).not.toBeNull()
    expect(queryByTestId(tree, 'nav-tab-performance')).not.toBeNull()
    expect(queryByTestId(tree, 'global-hw-sensor')?.props['data-state']).toBe('off')

    const html = renderToStaticMarkup(createElement(DesktopTopbar, baseProps({ activeTab: 'home', runtime: assistantConnectedRuntime })))
    expect(html).not.toContain('Assistant')
    expect(html).not.toContain('nav-tab-assistant')
    expect(html).not.toContain('语音')
    expect(html).toContain('功率/踏频：待连接')
    expect(html).toContain('data-testid="global-hw-sensor" data-state="off"')
  })

  it.each<WorkbenchTab>(['home', 'course'])('hides refresh button on native tab "%s"', tab => {
    const tree = DesktopTopbar(baseProps({ activeTab: tab }))
    expect(queryByTestId(tree, 'topbar-embed-refresh')).toBeNull()
  })

  it('hides refresh button during an active ride or ride result overlay', () => {
    expect(queryByTestId(DesktopTopbar(baseProps({ activeTab: 'training', isActivityActive: true })), 'topbar-embed-refresh')).toBeNull()
    expect(queryByTestId(DesktopTopbar(baseProps({ activeTab: 'training', showResult: true })), 'topbar-embed-refresh')).toBeNull()
  })

  it('shows disabled spinning micro-state while embedded view is loading and adapts shortcut hint for win32', () => {
    const html = renderToStaticMarkup(
      createElement(
        DesktopTopbar,
        baseProps({
          platform: 'win32',
          activeTab: 'training',
          embeddedStatus: { state: 'loading', tab: 'training' }
        })
      )
    )
    expect(html).toContain('data-testid="topbar-embed-refresh"')
    expect(html).toContain('title="刷新当前页面 (Ctrl+R)"')
    expect(html).toContain('wb-icon-btn--loading')
    expect(html).toContain('wb-icon-spin')
    expect(html).toContain('disabled=""')
  })
})

describe('DesktopTopbar ride-safe update indicator', () => {
  const availableUpdate = {
    currentVersion: '0.6.2',
    platformTarget: 'darwin-arm64',
    channel: 'beta' as const,
    status: 'update_available' as const,
    lastCheckedAt: '2026-12-17T12:00:00.000Z',
    dismissedVersion: null,
    available: {
      version: '0.6.3',
      publishedAt: '2026-12-17T12:00:00.000Z',
      sizeBytes: 167_772_160,
      sha256: 'a'.repeat(64),
      signingState: 'unsigned_preview' as const,
      releaseNotes: ['优化控阻稳定性'],
      fileName: 'CycleStop-CycleKit-0.6.3-arm64-test.dmg',
      recommended: false
    }
  }

  it('shows restrained update pill and menu dot when idle and opens update settings on click', () => {
    const onOpenUpdateSettings = vi.fn()
    const tree = DesktopTopbar(
      baseProps({
        isActivityActive: false,
        accountMenuOpen: true,
        updateState: availableUpdate,
        onOpenUpdateSettings
      })
    )
    const pill = queryByTestId(tree, 'topbar-update-pill')
    expect(pill).not.toBeNull()
    expect(queryByTestId(tree, 'menu-settings-update-dot')).not.toBeNull()

    const html = renderToStaticMarkup(
      createElement(
        DesktopTopbar,
        baseProps({ isActivityActive: false, updateState: availableUpdate })
      )
    )
    expect(html).toContain('新版本 v0.6.3')

    ;(pill?.props.onClick as () => void)()
    expect(onOpenUpdateSettings).toHaveBeenCalledTimes(1)
  })

  it('NEVER shows any update pill or menu dot while riding (isActivityActive === true)', () => {
    const tree = DesktopTopbar(
      baseProps({
        isActivityActive: true,
        accountMenuOpen: true,
        updateState: availableUpdate
      })
    )
    expect(queryByTestId(tree, 'topbar-update-pill')).toBeNull()
    expect(queryByTestId(tree, 'menu-settings-update-dot')).toBeNull()
  })

  it('hides update pill when version is dismissed or status is not update_available', () => {
    const dismissedTree = DesktopTopbar(
      baseProps({
        isActivityActive: false,
        accountMenuOpen: true,
        updateState: { ...availableUpdate, dismissedVersion: '0.6.3' }
      })
    )
    expect(queryByTestId(dismissedTree, 'topbar-update-pill')).toBeNull()
    expect(queryByTestId(dismissedTree, 'menu-settings-update-dot')).toBeNull()

    const errorTree = DesktopTopbar(
      baseProps({
        isActivityActive: false,
        updateState: { ...availableUpdate, status: 'error', available: null, errorCode: 'OFFLINE' }
      })
    )
    expect(queryByTestId(errorTree, 'topbar-update-pill')).toBeNull()
  })

  it('renders the Rider Garage entry in the account menu with current appearance summary and invokes onOpenRiderGarage', () => {
    const onOpenRiderGarage = vi.fn()
    const onAccountMenuOpenChange = vi.fn()
    const customAccount = {
      ...(mockAccount as Record<string, unknown>),
      preferences: {
        manualFtpWatts: null,
        riderAppearance: {
          bodyProfileId: 'f2-athletic',
          kitId: 'terracotta-red',
          helmetId: 'white',
          shoeId: 'white',
          lensId: 'amber-gold',
          sockTone: 'white',
          bikeModelId: 'climbing-feather-sl'
        }
      }
    } as never

    const tree = DesktopTopbar(
      baseProps({
        account: customAccount,
        accountMenuOpen: true,
        onOpenRiderGarage,
        onAccountMenuOpenChange
      })
    )
    const btn = queryByTestId(tree, 'menu-rider-garage')
    expect(btn).not.toBeNull()
    expect(btn?.props.disabled).toBe(false)

    const html = renderToStaticMarkup(
      createElement(
        DesktopTopbar,
        baseProps({
          account: customAccount,
          accountMenuOpen: true,
          onOpenRiderGarage
        })
      )
    )
    expect(html).toContain('我的形象与战车')
    expect(html).toContain('女 · 运动标准 · 轻羽')

    ;(btn?.props.onClick as () => void)()
    expect(onAccountMenuOpenChange).toHaveBeenCalledWith(false)
    expect(onOpenRiderGarage).toHaveBeenCalledTimes(1)

    // Disabled during an active ride
    const activeTree = DesktopTopbar(
      baseProps({
        account: customAccount,
        accountMenuOpen: true,
        isActivityActive: true,
        onOpenRiderGarage
      })
    )
    expect(queryByTestId(activeTree, 'menu-rider-garage')?.props.disabled).toBe(true)
  })

  it('renders the nickname edit menu entry when signed in, disables it when offline, hides when signed out, and refreshes nickname/initial immediately', () => {
    const onOpenNicknameEdit = vi.fn()
    const onAccountMenuOpenChange = vi.fn()

    const tree = DesktopTopbar(
      baseProps({
        accountMenuOpen: true,
        online: true,
        onOpenNicknameEdit,
        onAccountMenuOpenChange
      })
    )
    const btn = queryByTestId(tree, 'menu-edit-nickname')
    expect(btn).not.toBeNull()
    expect(btn?.props.disabled).toBe(false)
    ;(btn?.props.onClick as () => void)()
    expect(onAccountMenuOpenChange).toHaveBeenCalledWith(false)
    expect(onOpenNicknameEdit).toHaveBeenCalledTimes(1)

    // Offline disables edit entry with clear hint
    const offlineHtml = renderToStaticMarkup(
      createElement(
        DesktopTopbar,
        baseProps({
          accountMenuOpen: true,
          online: false,
          onOpenNicknameEdit
        })
      )
    )
    expect(offlineHtml).toContain('data-testid="menu-edit-nickname"')
    expect(offlineHtml).toContain('离线暂不可用')

    // Signed-out hides edit entry
    const signedOutTree = DesktopTopbar(
      baseProps({
        account: {
          ...(mockAccount as Record<string, unknown>),
          identity: { status: 'signed-out', user: null, epoch: 0, authOrigin: null, offlineAccountHint: null }
        } as never,
        accountMenuOpen: true,
        onOpenNicknameEdit
      })
    )
    expect(queryByTestId(signedOutTree, 'menu-edit-nickname')).toBeNull()

    // Updated nickname (including emoji first grapheme) updates avatar & menu display immediately
    const renamedHtml = renderToStaticMarkup(
      createElement(
        DesktopTopbar,
        baseProps({
          account: {
            ...(mockAccount as Record<string, unknown>),
            identity: { status: 'ready', user: { id: 'u1', nickname: '🚴山神' }, epoch: 1, authOrigin: 'interactive', offlineAccountHint: null }
          } as never,
          accountMenuOpen: true,
          onOpenNicknameEdit
        })
      )
    )
    expect(renamedHtml).toContain('🚴山神')
    expect(renamedHtml).toContain('<span>🚴</span>')
  })

  it('shows the feedback & diagnostics menu entry even when signed out or offline and invokes onOpenFeedback', () => {
    const onOpenFeedback = vi.fn()
    const onAccountMenuOpenChange = vi.fn()

    const signedOutTree = DesktopTopbar(
      baseProps({
        account: {
          ...(mockAccount as Record<string, unknown>),
          identity: { status: 'signed-out', user: null, epoch: 0, authOrigin: null, offlineAccountHint: null }
        } as never,
        online: false,
        accountMenuOpen: true,
        onOpenFeedback,
        onAccountMenuOpenChange
      })
    )
    const btn = queryByTestId(signedOutTree, 'menu-feedback')
    expect(btn).not.toBeNull()
    expect(btn?.props.disabled).toBeUndefined()
    ;(btn?.props.onClick as () => void)()
    expect(onAccountMenuOpenChange).toHaveBeenCalledWith(false)
    expect(onOpenFeedback).toHaveBeenCalledOnce()

    const html = renderToStaticMarkup(
      createElement(
        DesktopTopbar,
        baseProps({
          online: false,
          accountMenuOpen: true,
          onOpenFeedback
        })
      )
    )
    expect(html).toContain('问题反馈与诊断日志')
  })
})
