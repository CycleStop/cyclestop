import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { ReactElement, ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const hookHarness = vi.hoisted(() => {
  let slots: unknown[] = []
  let effects: Array<{ fn: () => void | (() => void); cleanup?: () => void; deps?: unknown[] }> = []
  let cursor = 0
  let effectCursor = 0
  return {
    resetAll() {
      for (const e of effects) e.cleanup?.()
      slots = []
      effects = []
      cursor = 0
      effectCursor = 0
    },
    beginRender() {
      cursor = 0
      effectCursor = 0
    },
    useState<T>(initial: T | (() => T)): [T, (next: T | ((prev: T) => T)) => void] {
      const idx = cursor++
      if (!(idx in slots)) {
        slots[idx] = typeof initial === 'function' ? (initial as () => T)() : initial
      }
      const setState = (next: T | ((prev: T) => T)) => {
        slots[idx] = typeof next === 'function' ? (next as (prev: T) => T)(slots[idx] as T) : next
      }
      return [slots[idx] as T, setState]
    },
    useRef<T>(initial: T): { current: T } {
      const idx = cursor++
      if (!(idx in slots)) {
        slots[idx] = { current: initial }
      }
      return slots[idx] as { current: T }
    },
    useEffect(fn: () => void | (() => void), deps?: unknown[]) {
      const idx = effectCursor++
      const prev = effects[idx]
      const changed =
        !prev ||
        !deps ||
        !prev.deps ||
        deps.length !== prev.deps.length ||
        deps.some((d, i) => !Object.is(d, prev.deps![i]))
      if (changed) {
        prev?.cleanup?.()
        const cleanup = fn()
        effects[idx] = { fn, cleanup: typeof cleanup === 'function' ? cleanup : undefined, deps }
      }
    }
  }
})

vi.mock('react', async () => {
  const actual = await vi.importActual<typeof import('react')>('react')
  return {
    ...actual,
    useState: hookHarness.useState,
    useRef: hookHarness.useRef,
    useEffect: hookHarness.useEffect
  }
})

import {
  computeCountdownRemainingMs,
  nextCountdownTickDelayMs,
  resolveCountdownDisplayStep,
  SquadStartCountdownOverlay,
  type SquadStartCountdownOverlayProps
} from './SquadStartCountdownOverlay'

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

function findByTestId(root: ReactNode, testId: string): AnyElement {
  let found: AnyElement | null = null
  walkElements(root, el => {
    if (!found && el.props['data-testid'] === testId) found = el
  })
  if (!found) throw new Error(`Element with data-testid="${testId}" not found`)
  return found
}

function collectText(node: ReactNode): string {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(collectText).join('')
  if (typeof node === 'object' && 'props' in node) {
    return collectText((node as AnyElement).props.children as ReactNode)
  }
  return ''
}

function renderOverlay(props: SquadStartCountdownOverlayProps) {
  hookHarness.beginRender()
  return SquadStartCountdownOverlay(props)
}

describe('SquadStartCountdownOverlay', () => {
  beforeEach(() => {
    hookHarness.resetAll()
    vi.useFakeTimers()
    vi.setSystemTime(100_000)
  })

  afterEach(() => {
    hookHarness.resetAll()
    vi.useRealTimers()
  })

  it('computes clockOffsetMs-adjusted remaining time and integer countdown steps accurately', () => {
    // Server is +500 ms ahead of local clock
    expect(computeCountdownRemainingMs(108_500, 500, 100_000)).toBe(8000)
    expect(resolveCountdownDisplayStep(8000)).toBe(8)
    expect(resolveCountdownDisplayStep(6001)).toBe(7)
    expect(resolveCountdownDisplayStep(5000)).toBe(5)
    expect(resolveCountdownDisplayStep(3001)).toBe(4)
    expect(resolveCountdownDisplayStep(2000)).toBe(2)
    expect(resolveCountdownDisplayStep(1)).toBe(1)
    expect(resolveCountdownDisplayStep(0)).toBe('GO')
    expect(resolveCountdownDisplayStep(-400)).toBe('GO')
    expect(nextCountdownTickDelayMs(7320)).toBe(320)
    expect(nextCountdownTickDelayMs(7000)).toBe(1000)
  })

  it('renders waiting_host_ready view and supports clean exit without firing onGo', () => {
    const onGo = vi.fn()
    const onCancel = vi.fn()
    const tree = renderOverlay({
      gate: { phase: 'waiting_host_ready', roomCode: '849201', launchAtLocalMs: 100_000 },
      getClockOffsetMs: () => 0,
      onGo,
      onCancel
    })
    expect(collectText(findByTestId(tree, 'squad-start-waiting-title'))).toContain('等待房主加载完成')
    ;(findByTestId(tree, 'squad-gate-exit-btn').props.onClick as () => void)()
    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(onGo).not.toHaveBeenCalled()
  })

  it('counts down 8 -> 7 -> ... -> 2 -> 1 -> GO! using server clockOffsetMs and fires onGo exactly once', () => {
    const onGo = vi.fn()
    const onCancel = vi.fn()
    const props: SquadStartCountdownOverlayProps = {
      gate: { phase: 'countdown', roomCode: '849201', goAtServerMs: 108_500, durationSec: 8 },
      getClockOffsetMs: () => 500, // remaining = 108500 - (100000 + 500) = 8000ms
      onGo,
      onCancel
    }

    let tree = renderOverlay(props)
    expect(collectText(findByTestId(tree, 'squad-start-countdown-value'))).toBe('8')
    expect(collectText(tree)).toContain('8 秒后解锁出发')

    vi.advanceTimersByTime(1010)
    tree = renderOverlay(props)
    expect(collectText(findByTestId(tree, 'squad-start-countdown-value'))).toBe('7')
    expect(onGo).not.toHaveBeenCalled()

    vi.advanceTimersByTime(5010)
    tree = renderOverlay(props)
    expect(collectText(findByTestId(tree, 'squad-start-countdown-value'))).toBe('2')
    expect(onGo).not.toHaveBeenCalled()

    vi.advanceTimersByTime(2000)
    tree = renderOverlay(props)
    expect(collectText(findByTestId(tree, 'squad-start-countdown-value'))).toBe('GO!')
    expect(onGo).toHaveBeenCalledTimes(1)
  })

  it('fires onGo immediately if slow machine mounts past goAtServerMs', () => {
    const onGo = vi.fn()
    renderOverlay({
      gate: { phase: 'countdown', roomCode: '849201', goAtServerMs: 99_000, durationSec: 8 },
      getClockOffsetMs: () => 0,
      onGo,
      onCancel: vi.fn()
    })
    expect(onGo).toHaveBeenCalledTimes(1)
  })

  it('preserves strict in-ride performance invariant: ZERO backdrop-filter and ZERO 60Hz animations in overlay CSS', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/renderer/src/ActivityPage.css'), 'utf8')
    const startIdx = css.indexOf('.squad-start-overlay')
    expect(startIdx).toBeGreaterThan(-1)
    const section = css.slice(startIdx)
    expect(section).not.toMatch(/backdrop-filter/i)
    expect(section).not.toMatch(/@keyframes|animation\s*:/i)
    expect(section).toContain('contain: layout style')
  })
})
