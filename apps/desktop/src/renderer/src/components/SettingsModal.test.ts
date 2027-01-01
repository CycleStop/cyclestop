import type { ReactElement, ReactNode } from 'react'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('react', async () => {
  const actual = await vi.importActual<typeof import('react')>('react')
  return {
    ...actual,
    useRef: <T,>(initial: T) => ({ current: initial }),
    useEffect: () => {},
    useSyncExternalStore: <T,>(_subscribe: unknown, getSnapshot: () => T) => getSnapshot(),
    useState: <T,>(initial: T | (() => T)) => [
      typeof initial === 'function' ? (initial as () => T)() : initial,
      vi.fn()
    ]
  }
})

import type { UpdateCheckState } from '../../../shared/contracts'
import { AccountProfileSettingsCard, AppVersionAndUpdatesCard, DiagnosticsDashboard, SceneDebugPreferences } from './SettingsModal'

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

const availableState: UpdateCheckState = {
  currentVersion: '0.6.2',
  platformTarget: 'darwin-arm64',
  channel: 'beta',
  status: 'update_available',
  lastCheckedAt: '2026-12-17T12:00:00.000Z',
  dismissedVersion: null,
  available: {
    version: '0.6.3',
    publishedAt: '2026-12-17T12:00:00.000Z',
    sizeBytes: 167_772_160,
    sha256: 'e'.repeat(64),
    signingState: 'unsigned_preview',
    releaseNotes: ['纯 Rust 引擎稳定版', '优化蓝牙连接恢复'],
    fileName: 'CycleStop-CycleKit-0.6.3-arm64-test.dmg',
    recommended: true
  }
}

describe('AppVersionAndUpdatesCard', () => {
  it('renders current v0.6.2 version, unsigned preview badge, release notes, and wires all actions', async () => {
    const onCheckNow = vi.fn(async () => {})
    const onDismissVersion = vi.fn(async () => {})
    const onOpenDownload = vi.fn(async () => {})

    const html = renderToStaticMarkup(
      createElement(AppVersionAndUpdatesCard, {
        updateState: availableState,
        onCheckNow,
        onDismissVersion,
        onOpenDownload
      })
    )
    expect(html).toContain('v0.6.2')
    expect(html).toContain('darwin-arm64')
    expect(html).toContain('beta 公测通道')
    expect(html).toContain('v0.6.3')
    expect(html).toContain('160 MB')
    expect(html).toContain('预览测试版 · 待代码签名')
    expect(html).toContain('建议升级')
    expect(html).toContain('纯 Rust 引擎稳定版')
    expect(html).toContain('前往官网下载（推荐）')
    expect(html).toContain('浏览器直接下载')
    expect(html).toContain('暂不提醒此版本')

    const tree = AppVersionAndUpdatesCard({
      updateState: availableState,
      onCheckNow,
      onDismissVersion,
      onOpenDownload
    })
    await (queryByTestId(tree, 'settings-check-update-btn')?.props.onClick as () => Promise<void>)()
    expect(onCheckNow).toHaveBeenCalledTimes(1)

    await (queryByTestId(tree, 'settings-update-open-page')?.props.onClick as () => Promise<void>)()
    expect(onOpenDownload).toHaveBeenCalledWith('page')

    await (queryByTestId(tree, 'settings-update-open-direct')?.props.onClick as () => Promise<void>)()
    expect(onOpenDownload).toHaveBeenCalledWith('direct')

    await (queryByTestId(tree, 'settings-update-dismiss')?.props.onClick as () => Promise<void>)()
    expect(onDismissVersion).toHaveBeenCalledWith('0.6.3')
  })

  it('switches signing badge honestly for signed_notarized and renders gentle error message on manual check failure', () => {
    const signedHtml = renderToStaticMarkup(
      createElement(AppVersionAndUpdatesCard, {
        updateState: {
          ...availableState,
          dismissedVersion: '0.6.3',
          available: {
            ...availableState.available!,
            signingState: 'signed_notarized',
            fileName: 'CycleStop-CycleKit-0.6.3-arm64.dmg',
            recommended: false
          }
        }
      })
    )
    expect(signedHtml).toContain('已获 Apple 签名公证')
    expect(signedHtml).toContain('已暂不提醒此版本')

    const errorHtml = renderToStaticMarkup(
      createElement(AppVersionAndUpdatesCard, {
        updateState: {
          currentVersion: '0.6.2',
          platformTarget: 'darwin-arm64',
          channel: 'beta',
          status: 'error',
          lastCheckedAt: '2026-12-17T12:00:00.000Z',
          dismissedVersion: null,
          available: null,
          errorCode: 'OFFLINE'
        }
      })
    )
    expect(errorHtml).toContain('暂无法连接更新服务，请稍后重试。')
  })
})

describe('AccountProfileSettingsCard', () => {
  const readyAccount = {
    identity: { status: 'ready', user: { id: 'u1', nickname: '青峰骑手', version: 2 }, epoch: 1, authOrigin: 'interactive', offlineAccountHint: null },
    scope: 'user:u1',
    profile: { status: 'ready', source: 'cloud', stale: false, athlete: null, effectiveCloudFtpWatts: 250, effectiveWeightKg: 68, ftpOutOfRange: false, error: null },
    preferences: { manualFtpWatts: null },
    updatePreferences: vi.fn(),
    reloadIdentity: vi.fn()
  } as never

  it('displays current nickname and triggers onOpenNicknameEdit when online and ready', () => {
    const onOpenNicknameEdit = vi.fn()
    const html = renderToStaticMarkup(
      createElement(AccountProfileSettingsCard, {
        account: readyAccount,
        online: true,
        onOpenNicknameEdit
      })
    )
    expect(html).toContain('账号与个人资料')
    expect(html).toContain('青峰骑手')
    expect(html).toContain('已登录')
    expect(html).toContain('修改昵称')

    const tree = AccountProfileSettingsCard({
      account: readyAccount,
      online: true,
      onOpenNicknameEdit
    })
    const btn = queryByTestId(tree, 'settings-edit-nickname')
    expect(btn?.props.disabled).toBe(false)
    ;(btn?.props.onClick as () => void)()
    expect(onOpenNicknameEdit).toHaveBeenCalledOnce()
  })

  it('disables edit button with clear guidance when offline or signed out', () => {
    const offlineTree = AccountProfileSettingsCard({
      account: readyAccount,
      online: false,
      onOpenNicknameEdit: vi.fn()
    })
    expect(queryByTestId(offlineTree, 'settings-edit-nickname')?.props.disabled).toBe(true)

    const signedOutHtml = renderToStaticMarkup(
      createElement(AccountProfileSettingsCard, {
        account: {
          ...(readyAccount as Record<string, unknown>),
          identity: { status: 'signed-out', user: null, epoch: 0, authOrigin: null, offlineAccountHint: null }
        } as never,
        online: true,
        onOpenNicknameEdit: vi.fn()
      })
    )
    expect(signedOutHtml).toContain('未登录')
    expect(signedOutHtml).toContain('登录 CycleStop 账号后即可设置并同步个人昵称')
  })
})

describe('DiagnosticsDashboard feedback & logs actions', () => {
  const mockRuntime = {
    status: { state: 'ready', detail: 'Electron UtilityProcess + Rust N-API' },
    health: { adapter: 'ble', runtime_version: '0.7.1', api_schema_version: 1 },
    desktopEnd: null,
    error: null
  } as never
  const mockTelemetryStore = {
    subscribeThrottled: () => () => {},
    readLatest: () => ({ snapshot: null })
  } as never

  it('renders submit feedback, export diagnostics, and open logs directory buttons and wires each action', async () => {
    const onOpenFeedback = vi.fn()
    const onExportBundle = vi.fn(async () => ({
      ok: true as const,
      filePath: '/tmp/diag.json',
      fileName: 'diag.json',
      sizeBytes: 1024
    }))
    const onRevealFile = vi.fn(async () => ({ ok: true as const, target: 'logs_dir' as const }))

    const html = renderToStaticMarkup(
      createElement(DiagnosticsDashboard, {
        runtime: mockRuntime,
        telemetryStore: mockTelemetryStore,
        onOpenFeedback,
        onExportBundle,
        onRevealFile
      })
    )
    expect(html).toContain('提交问题反馈')
    expect(html).toContain('导出诊断日志')
    expect(html).toContain('打开日志目录')

    const tree = DiagnosticsDashboard({
      runtime: mockRuntime,
      telemetryStore: mockTelemetryStore,
      onOpenFeedback,
      onExportBundle,
      onRevealFile
    })
    ;(queryByTestId(tree, 'settings-diag-submit-feedback')?.props.onClick as () => void)()
    expect(onOpenFeedback).toHaveBeenCalledOnce()

    await (queryByTestId(tree, 'settings-diag-export-bundle')?.props.onClick as () => Promise<void>)()
    expect(onExportBundle).toHaveBeenCalledWith({})

    await (queryByTestId(tree, 'settings-diag-open-logs')?.props.onClick as () => Promise<void>)()
    expect(onRevealFile).toHaveBeenCalledWith({ target: 'logs_dir' })
  })
})

describe('SceneDebugPreferences 3D roam diagnostic toggle', () => {
  it('defaults to off when sceneDebugEnabled is unset or false and persists when toggled on', async () => {
    const updatePreferences = vi.fn(async () => {})
    const onWalkthrough = vi.fn()
    const defaultAccount = {
      scope: 'guest',
      preferences: {},
      updatePreferences
    } as never

    const offHtml = renderToStaticMarkup(
      createElement(SceneDebugPreferences, {
        account: defaultAccount,
        active: false,
        onWalkthrough
      })
    )
    expect(offHtml).toContain('启用 3D 场景漫游调试入口')
    expect(offHtml).not.toContain('data-testid="settings-scene-debug-launch"')

    const offTree = SceneDebugPreferences({
      account: defaultAccount,
      active: false,
      onWalkthrough
    })
    const toggle = queryByTestId(offTree, 'settings-scene-debug-toggle')
    expect(toggle?.props.checked).toBe(false)
    await (toggle?.props.onChange as (event: { currentTarget: { checked: boolean } }) => Promise<void>)({
      currentTarget: { checked: true }
    })
    expect(updatePreferences).toHaveBeenCalledWith({ sceneDebugEnabled: true })
  })

  it('reveals walkthrough launch button when sceneDebugEnabled is true', () => {
    const onWalkthrough = vi.fn()
    const enabledAccount = {
      scope: 'guest',
      preferences: { sceneDebugEnabled: true },
      updatePreferences: vi.fn(async () => {})
    } as never

    const onHtml = renderToStaticMarkup(
      createElement(SceneDebugPreferences, {
        account: enabledAccount,
        active: false,
        onWalkthrough
      })
    )
    expect(onHtml).toContain('data-testid="settings-scene-debug-launch"')

    const onTree = SceneDebugPreferences({
      account: enabledAccount,
      active: false,
      onWalkthrough
    })
    expect(queryByTestId(onTree, 'settings-scene-debug-toggle')?.props.checked).toBe(true)
    ;(queryByTestId(onTree, 'settings-scene-debug-launch')?.props.onClick as () => void)()
    expect(onWalkthrough).toHaveBeenCalledOnce()
  })
})
