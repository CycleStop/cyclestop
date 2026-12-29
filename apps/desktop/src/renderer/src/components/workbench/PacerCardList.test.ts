import type { ReactElement, ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import {
  clampPacerWkg,
  computePacerWatts,
  nextDefaultPacerWkg,
  PACER_CARD_PRESET_WKGS,
  PacerCardList
} from './PacerCardList'
import type { LocalPacerCardItem } from './workbenchTypes'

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

describe('PacerCardList', () => {
  it('computes incremental default W/kg (3.0 then last + 0.5 capped at 6.0) and weight-based Watts', () => {
    expect(PACER_CARD_PRESET_WKGS).toEqual([2.5, 3.0, 3.5, 4.0])
    expect(nextDefaultPacerWkg([])).toBe(3.0)
    expect(nextDefaultPacerWkg([{ targetWkg: 3.0 }])).toBe(3.5)
    expect(nextDefaultPacerWkg([{ targetWkg: 3.0 }, { targetWkg: 3.5 }])).toBe(4.0)
    expect(nextDefaultPacerWkg([{ targetWkg: 5.8 }])).toBe(6.0)
    expect(clampPacerWkg(1.2)).toBe(1.5)
    expect(clampPacerWkg(6.4)).toBe(6.0)
    expect(computePacerWatts(3.5, 70)).toBe(245)
    expect(computePacerWatts(3.0, 68)).toBe(204)
    expect(computePacerWatts(3.0, Number.NaN)).toBe(210)
  })

  it('renders 0 pacers initially, allows adding/adjusting/removing cards independently, and caps at 5 pacers', () => {
    const onAdd = vi.fn()
    const onUpdateWkg = vi.fn()
    const onRemove = vi.fn()

    const emptyTree = PacerCardList({ pacers: [], weightKg: 70, onAdd, onUpdateWkg, onRemove })
    expect(collectText(findByTestId(emptyTree, 'pacer-card-count'))).toContain('0 / 5')
    const emptyAddBtn = findByTestId(emptyTree, 'pacer-card-add')
    expect(emptyAddBtn.props.disabled).toBe(false)
    expect(collectText(emptyAddBtn)).toContain('最多 5 只')
    ;(emptyAddBtn.props.onClick as () => void)()
    expect(onAdd).toHaveBeenCalledTimes(1)

    const twoPacers: LocalPacerCardItem[] = [
      { id: 'p-1', targetWkg: 3.0 },
      { id: 'p-2', targetWkg: 3.5 }
    ]
    const twoTree = PacerCardList({ pacers: twoPacers, weightKg: 72, onAdd, onUpdateWkg, onRemove })
    expect(collectText(findByTestId(twoTree, 'pacer-card-count'))).toContain('2 / 5')
    expect(collectText(findByTestId(twoTree, 'pacer-card-0-watts'))).toContain('216 W')
    expect(collectText(findByTestId(twoTree, 'pacer-card-1-watts'))).toContain('252 W')

    // Click preset chip on card 0
    ;(findByTestId(twoTree, 'pacer-card-0-preset-4.0').props.onClick as () => void)()
    expect(onUpdateWkg).toHaveBeenLastCalledWith('p-1', 4.0)

    // Stepper +0.1 on card 1
    ;(findByTestId(twoTree, 'pacer-card-1-inc').props.onClick as () => void)()
    expect(onUpdateWkg).toHaveBeenLastCalledWith('p-2', 3.6)

    // Remove card 0
    ;(findByTestId(twoTree, 'pacer-card-0-remove').props.onClick as () => void)()
    expect(onRemove).toHaveBeenCalledWith('p-1')

    // Cap at 5 pacers
    const fivePacers: LocalPacerCardItem[] = [
      { id: 'p-1', targetWkg: 2.5 },
      { id: 'p-2', targetWkg: 3.0 },
      { id: 'p-3', targetWkg: 3.5 },
      { id: 'p-4', targetWkg: 4.0 },
      { id: 'p-5', targetWkg: 4.5 }
    ]
    const fullTree = PacerCardList({ pacers: fivePacers, weightKg: 70, onAdd, onUpdateWkg, onRemove })
    const fullAddBtn = findByTestId(fullTree, 'pacer-card-add')
    expect(fullAddBtn.props.disabled).toBe(true)
    expect(collectText(fullAddBtn)).toContain('已达上限（5 只）')
    // Must never contain legacy debug stress test copy
    expect(collectText(fullTree)).not.toContain('5 兔子 M1 压测')
  })
})
