import { auditTextHygiene } from '../../../../../../../tools/public-audit.mjs'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const stateSlots: unknown[] = []
let stateCursor = 0

vi.mock('react', async () => {
  const actual = await vi.importActual<typeof import('react')>('react')
  return {
    ...actual,
    useState: <T,>(initial: T | (() => T)) => {
      const idx = stateCursor++
      if (!(idx in stateSlots)) {
        stateSlots[idx] = typeof initial === 'function' ? (initial as () => T)() : initial
      }
      const setState = (next: T | ((prev: T) => T)) => {
        stateSlots[idx] = typeof next === 'function' ? (next as (prev: T) => T)(stateSlots[idx] as T) : next
      }
      return [stateSlots[idx] as T, setState] as const
    },
    useEffect: () => {},
    useRef: <T,>(initial: T) => ({ current: initial })
  }
})

import type {
  DiagnosticsExportResult,
  DiagnosticsRevealResult,
  FeedbackSubmitResult
} from '../../../../shared/feedbackDiagnostics'
import { FeedbackModal, type FeedbackModalProps } from './FeedbackModal'
import { resolveEmbeddedOverlayOcclusion } from './workbenchTypes'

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

function findByTestId(root: ReactNode, testId: string): AnyElement {
  const el = queryByTestId(root, testId)
  if (!el) throw new Error(`Element with data-testid="${testId}" not found`)
  return el
}

function textContent(node: ReactNode): string {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textContent).join('')
  if (typeof node === 'object' && 'props' in node) {
    return textContent((node as AnyElement).props.children as ReactNode)
  }
  return ''
}

function renderModal(props: FeedbackModalProps) {
  stateCursor = 0
  return FeedbackModal(props)
}

function submitForm(tree: AnyElement): Promise<void> {
  let form: AnyElement | null = null
  walkElements(tree, el => {
    if (!form && el.type === 'form') form = el
  })
  if (!form) throw new Error('Form not found')
  const onSubmit = (form as AnyElement).props.onSubmit as (e: { preventDefault(): void }) => void
  onSubmit({ preventDefault() {} })
  return Promise.resolve()
}

function baseProps(overrides: Partial<FeedbackModalProps> = {}): FeedbackModalProps {
  return {
    online: true,
    isReady: true,
    platform: 'darwin',
    appVersion: '0.7.1',
    devicePreview: '骑行台：Wahoo KICKR · 心率：未连接',
    onSubmitFeedback: vi.fn(
      async (): Promise<FeedbackSubmitResult> => ({
        ok: true,
        feedbackId: 'fb_01',
        reportCode: 'FB-20261219-8A3F',
        createdAt: '2026-12-19T08:00:00.000Z',
        hasDiagnostics: true
      })
    ),
    onExportBundle: vi.fn(
      async (): Promise<DiagnosticsExportResult> => ({
        ok: true,
        filePath: '/sandbox/user/Desktop/CycleStop-CycleKit-Diagnostics-20261219-153000.json',
        fileName: 'CycleStop-CycleKit-Diagnostics-20261219-153000.json',
        sizeBytes: 4096
      })
    ),
    onRevealFile: vi.fn(async (): Promise<DiagnosticsRevealResult> => ({ ok: true, target: 'exported_file' })),
    onCopyText: vi.fn(async () => {}),
    onClose: vi.fn(),
    ...overrides
  }
}

describe('FeedbackModal', () => {
  beforeEach(() => {
    stateSlots.length = 0
    stateCursor = 0
  })

  it('defaults diagnostics checkbox ON, shows environment preview badge, supports presets, and validates summary/description limits', () => {
    const props = baseProps({
      initialPreset: { category: 'hardware_control', summary: '骑行台安全释放未确认' }
    })

    let tree = renderModal(props)
    expect(findByTestId(tree, 'feedback-include-diag-checkbox').props.checked).toBe(true)
    expect(textContent(findByTestId(tree, 'feedback-env-preview'))).toBe('macOS · v0.7.1 · 骑行台：Wahoo KICKR · 心率：未连接')
    expect(findByTestId(tree, 'feedback-summary-input').props.value).toBe('骑行台安全释放未确认')
    expect(textContent(findByTestId(tree, 'feedback-summary-count'))).toBe('10 / 120')

    // Empty summary after clearing triggers validation error
    ;(findByTestId(tree, 'feedback-summary-input').props.onChange as (e: { target: { value: string } }) => void)({
      target: { value: '   ' }
    })
    tree = renderModal(props)
    expect(textContent(findByTestId(tree, 'feedback-error'))).toContain('1–120')
    expect(findByTestId(tree, 'feedback-submit-btn').props.disabled).toBe(true)

    // Summary over 120 chars triggers error
    ;(findByTestId(tree, 'feedback-summary-input').props.onChange as (e: { target: { value: string } }) => void)({
      target: { value: 'a'.repeat(121) }
    })
    tree = renderModal(props)
    expect(textContent(findByTestId(tree, 'feedback-summary-count'))).toBe('121 / 120')
    expect(textContent(findByTestId(tree, 'feedback-error'))).toContain('120')
    expect(findByTestId(tree, 'feedback-submit-btn').props.disabled).toBe(true)
  })

  it('preserves description on 429 / network errors and displays reportCode with copy button on success', async () => {
    const onSubmitFeedback = vi
      .fn<NonNullable<FeedbackModalProps['onSubmitFeedback']>>()
      .mockResolvedValueOnce({
        ok: false,
        code: 'RATE_LIMITED',
        message: '提交过于频繁，请稍后再试（也可先导出本地诊断包）。'
      })
      .mockResolvedValueOnce({
        ok: true,
        feedbackId: 'fb_99',
        reportCode: 'FB-20261219-8A3F',
        createdAt: '2026-12-19T08:00:00.000Z',
        hasDiagnostics: true
      })
    const onCopyText = vi.fn(async () => {})
    const props = baseProps({ onSubmitFeedback, onCopyText })

    let tree = renderModal(props)
    ;(findByTestId(tree, 'feedback-cat-ble_connection').props.onClick as () => void)()
    ;(findByTestId(tree, 'feedback-summary-input').props.onChange as (e: { target: { value: string } }) => void)({
      target: { value: '心率带骑行中途断链' }
    })
    ;(findByTestId(tree, 'feedback-description-input').props.onChange as (e: { target: { value: string } }) => void)({
      target: { value: '骑行 25 分钟后心率归零，重连成功' }
    })
    tree = renderModal(props)

    // First submit returns 429 RATE_LIMITED: description & summary MUST be preserved
    await submitForm(tree)
    await Promise.resolve()
    await Promise.resolve()
    tree = renderModal(props)
    expect(textContent(findByTestId(tree, 'feedback-error'))).toContain('提交过于频繁')
    expect(findByTestId(tree, 'feedback-summary-input').props.value).toBe('心率带骑行中途断链')
    expect(findByTestId(tree, 'feedback-description-input').props.value).toBe('骑行 25 分钟后心率归零，重连成功')

    // Second submit succeeds -> shows reportCode and copy button
    await submitForm(tree)
    await Promise.resolve()
    await Promise.resolve()
    tree = renderModal(props)
    expect(onSubmitFeedback).toHaveBeenLastCalledWith({
      category: 'ble_connection',
      summary: '心率带骑行中途断链',
      description: '骑行 25 分钟后心率归零，重连成功',
      includeDiagnostics: true
    })
    expect(textContent(findByTestId(tree, 'feedback-report-code'))).toBe('FB-20261219-8A3F')
    expect(textContent(findByTestId(tree, 'feedback-success-view'))).toContain('已收到你的反馈与脱敏诊断日志')

    // Click copy button
    await (findByTestId(tree, 'feedback-copy-code-btn').props.onClick as () => Promise<void>)()
    tree = renderModal(props)
    expect(onCopyText).toHaveBeenCalledWith('FB-20261219-8A3F')
    expect(textContent(findByTestId(tree, 'feedback-copy-code-btn'))).toContain('已复制')
  })

  it('keeps local diagnostics export 100% functional when offline or signed out, and reveals exported file folder', async () => {
    const onExportBundle = vi.fn(
      async (): Promise<DiagnosticsExportResult> => ({
        ok: true,
        filePath: '/tmp/CycleStop-CycleKit-Diagnostics-20261219-160000.json',
        fileName: 'CycleStop-CycleKit-Diagnostics-20261219-160000.json',
        sizeBytes: 8192
      })
    )
    const onRevealFile = vi.fn(async (): Promise<DiagnosticsRevealResult> => ({ ok: true, target: 'exported_file' }))
    const props = baseProps({
      online: false,
      isReady: false,
      onExportBundle,
      onRevealFile
    })

    let tree = renderModal(props)
    expect(queryByTestId(tree, 'feedback-offline-banner')).not.toBeNull()
    expect(findByTestId(tree, 'feedback-submit-btn').props.disabled).toBe(true)
    expect(findByTestId(tree, 'feedback-export-btn').props.disabled).toBe(false)

    // Export offline bundle
    await (findByTestId(tree, 'feedback-export-btn').props.onClick as () => Promise<void>)()
    await Promise.resolve()
    tree = renderModal(props)
    expect(onExportBundle).toHaveBeenCalledOnce()
    expect(textContent(findByTestId(tree, 'feedback-export-notice'))).toContain('CycleStop-CycleKit-Diagnostics-20261219-160000.json')

    // Click "打开所在文件夹"
    await (findByTestId(tree, 'feedback-reveal-exported-btn').props.onClick as () => Promise<void>)()
    expect(onRevealFile).toHaveBeenCalledWith({
      target: 'exported_file',
      filePath: '/tmp/CycleStop-CycleKit-Diagnostics-20261219-160000.json'
    })
  })

  it('occludes embedded WebView when open and uses strictly opaque CSS tokens with zero backdrop-filter, --cs-surface, or LOAD', () => {
    expect(
      resolveEmbeddedOverlayOcclusion({
        devicePopoverOpen: false,
        accountMenuOpen: false,
        settingsOpen: false,
        feedbackModalOpen: true
      })
    ).toBe(true)

    const html = renderToStaticMarkup(createElement(FeedbackModal, baseProps({ online: false, isReady: true })))
    expect(html).toContain('data-testid="feedback-modal"')
    expect(html).toContain('附带本次运行与设备诊断日志（已自动脱敏，不含密码与登录令牌）')
    expect(html).toContain('导出本地诊断包 (.json)')
    expect(auditTextHygiene('rendered', html).filter(f => f.ruleId.startsWith('REDLINE_'))).toEqual([])

    const css = readFileSync(
      resolve(process.cwd(), 'src/renderer/src/components/workbench/workbench.css'),
      'utf8'
    )
    const idx = css.indexOf('/* ===== Issue Feedback & Sanitized Diagnostics Modal')
    expect(idx).toBeGreaterThan(-1)
    const section = css.slice(idx)
    expect(section).not.toContain('backdrop-filter')
    expect(section).not.toContain('--cs-surface')
    expect(auditTextHygiene('rendered', section).filter(f => f.ruleId.startsWith('REDLINE_'))).toEqual([])
  })
})
