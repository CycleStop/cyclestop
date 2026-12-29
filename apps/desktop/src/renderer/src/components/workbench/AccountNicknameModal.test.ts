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

import type { AccountNicknameUpdateResult } from '../../../../shared/accountProfile'
import { AccountNicknameModal, type AccountNicknameModalProps } from './AccountNicknameModal'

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

function renderModal(props: AccountNicknameModalProps) {
  stateCursor = 0
  return AccountNicknameModal(props)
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

describe('AccountNicknameModal', () => {
  beforeEach(() => {
    stateSlots.length = 0
    stateCursor = 0
  })

  it('shows live code-point counter, UTF-8 byte hint near/over 96 bytes, and instant validation feedback', () => {
    const props: AccountNicknameModalProps = {
      currentNickname: '老车手',
      online: true,
      isReady: true,
      onSubmit: vi.fn(async (): Promise<AccountNicknameUpdateResult> => ({ ok: true, user: { id: '1', nickname: '风' }, changed: true })),
      onClose: vi.fn()
    }

    let tree = renderModal(props)
    expect(textContent(findByTestId(tree, 'nickname-char-count'))).toBe('3 / 24')

    // Empty input
    ;(findByTestId(tree, 'nickname-input').props.onChange as (e: { target: { value: string } }) => void)({
      target: { value: '   ' }
    })
    tree = renderModal(props)
    expect(textContent(findByTestId(tree, 'nickname-error'))).toContain('不能为空')
    expect(findByTestId(tree, 'nickname-save-btn').props.disabled).toBe(true)

    // Forbidden character `<`
    ;(findByTestId(tree, 'nickname-input').props.onChange as (e: { target: { value: string } }) => void)({
      target: { value: 'rider<1>' }
    })
    tree = renderModal(props)
    expect(textContent(findByTestId(tree, 'nickname-error'))).toContain('尖括号')

    // Over 24 code points & > 96 UTF-8 bytes
    ;(findByTestId(tree, 'nickname-input').props.onChange as (e: { target: { value: string } }) => void)({
      target: { value: '🚴'.repeat(25) }
    })
    tree = renderModal(props)
    expect(textContent(findByTestId(tree, 'nickname-char-count'))).toBe('25 / 24')
    expect(textContent(findByTestId(tree, 'nickname-byte-count'))).toContain('100 / 96')
    expect(textContent(findByTestId(tree, 'nickname-error'))).toContain('24')
  })

  it('avoids unnecessary network requests when normalized nickname is unchanged', async () => {
    const onSubmit = vi.fn(async (): Promise<AccountNicknameUpdateResult> => ({
      ok: true,
      user: { id: '1', nickname: '清风 骑手' },
      changed: false
    }))
    const props: AccountNicknameModalProps = {
      currentNickname: '清风 骑手',
      online: true,
      isReady: true,
      onSubmit,
      onClose: vi.fn()
    }

    let tree = renderModal(props)
    ;(findByTestId(tree, 'nickname-input').props.onChange as (e: { target: { value: string } }) => void)({
      target: { value: '  清风   骑手  ' }
    })
    tree = renderModal(props)
    expect(textContent(findByTestId(tree, 'nickname-unchanged-hint'))).toContain('昵称未发生变化')

    await submitForm(tree)
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('prevents double submission while saving and surfaces server errors (NICKNAME_RESERVED, CONFLICT, RATE_LIMITED)', async () => {
    let resolvePending!: (value: AccountNicknameUpdateResult) => void
    const onSubmit = vi
      .fn<(nickname: string) => Promise<AccountNicknameUpdateResult>>()
      .mockImplementationOnce(() => new Promise(r => { resolvePending = r }))
      .mockResolvedValueOnce({ ok: false, code: 'CONFLICT' })
      .mockResolvedValueOnce({ ok: false, code: 'RATE_LIMITED', retryAfterSec: 42 })
      .mockResolvedValueOnce({ ok: true, user: { id: '42', nickname: '风驰电掣', version: 6 }, changed: true })
    const onSaved = vi.fn()
    const onClose = vi.fn()
    const props: AccountNicknameModalProps = {
      currentNickname: '旧昵称',
      online: true,
      isReady: true,
      onSubmit,
      onSaved,
      onClose
    }

    let tree = renderModal(props)
    ;(findByTestId(tree, 'nickname-input').props.onChange as (e: { target: { value: string } }) => void)({
      target: { value: '官方客服' }
    })
    tree = renderModal(props)

    // Submit 1: in-flight saving locks button
    await submitForm(tree)
    tree = renderModal(props)
    expect(findByTestId(tree, 'nickname-save-btn').props.disabled).toBe(true)
    expect(textContent(findByTestId(tree, 'nickname-save-btn'))).toContain('保存中')
    // Duplicate submit while saving is ignored
    await submitForm(tree)
    expect(onSubmit).toHaveBeenCalledTimes(1)

    resolvePending({ ok: false, code: 'INVALID_REQUEST', reason: 'NICKNAME_RESERVED' })
    await Promise.resolve()
    await Promise.resolve()
    tree = renderModal(props)
    expect(textContent(findByTestId(tree, 'nickname-error'))).toContain('保留词')

    // Submit 2: CONFLICT
    ;(findByTestId(tree, 'nickname-input').props.onChange as (e: { target: { value: string } }) => void)({
      target: { value: '爬坡王' }
    })
    tree = renderModal(props)
    await submitForm(tree)
    await Promise.resolve()
    tree = renderModal(props)
    expect(textContent(findByTestId(tree, 'nickname-error'))).toContain('自动刷新')

    // Submit 3: RATE_LIMITED with Retry-After
    await submitForm(tree)
    await Promise.resolve()
    tree = renderModal(props)
    expect(textContent(findByTestId(tree, 'nickname-error'))).toContain('42 秒')

    // Submit 4: Success closes modal and notifies onSaved
    ;(findByTestId(tree, 'nickname-input').props.onChange as (e: { target: { value: string } }) => void)({
      target: { value: '风驰电掣' }
    })
    tree = renderModal(props)
    await submitForm(tree)
    await Promise.resolve()
    expect(onSaved).toHaveBeenCalledWith({ id: '42', nickname: '风驰电掣', version: 6 })
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('shows offline/signed-out banner and uses strictly opaque CSS tokens with zero backdrop-filter or --cs-surface', () => {
    const html = renderToStaticMarkup(
      createElement(AccountNicknameModal, {
        currentNickname: '离线骑手',
        online: false,
        isReady: true,
        onClose: vi.fn()
      })
    )
    expect(html).toContain('离线模式')
    expect(html).toContain('data-testid="nickname-offline-banner"')

    const css = readFileSync(
      resolve(process.cwd(), 'src/renderer/src/components/workbench/workbench.css'),
      'utf8'
    )
    const idx = css.indexOf('/* ===== Account Nickname Edit Modal')
    expect(idx).toBeGreaterThan(-1)
    const section = css.slice(idx)
    expect(section).not.toContain('backdrop-filter')
    expect(section).not.toContain('--cs-surface')
    expect(auditTextHygiene('rendered', section).filter(f => f.ruleId.startsWith('REDLINE_'))).toEqual([])
  })
})
