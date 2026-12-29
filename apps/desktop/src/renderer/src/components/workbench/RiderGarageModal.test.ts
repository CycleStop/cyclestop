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

import {
  DEFAULT_RIDER_APPEARANCE,
  RIDER_BIKE_MODEL_IDS,
  RIDER_BODY_PROFILE_IDS,
  RIDER_HELMET_IDS,
  RIDER_KIT_IDS,
  RIDER_LENS_IDS,
  RIDER_SHOE_IDS,
  RIDER_SOCK_TONES,
  type RiderAppearancePreference
} from '../../../../shared/riderAppearance'
import { RiderGarageModal, type RiderGarageModalProps } from './RiderGarageModal'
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

function makeAccount(
  riderAppearance?: RiderAppearancePreference,
  updatePreferences = vi.fn(async () => undefined)
): RiderGarageModalProps['account'] {
  return {
    identity: { status: 'ready', user: { id: 'u1', nickname: '测试骑手' }, epoch: 1, authOrigin: 'interactive', offlineAccountHint: null },
    scope: 'user:u1',
    profile: { status: 'ready', source: 'cloud', stale: false, athlete: null, effectiveCloudFtpWatts: 250, effectiveWeightKg: 65, ftpOutOfRange: false, error: null },
    preferences: { manualFtpWatts: null, ...(riderAppearance ? { riderAppearance } : {}) },
    updatePreferences,
    reloadIdentity: vi.fn()
  } as unknown as RiderGarageModalProps['account']
}

function renderGarage(props: RiderGarageModalProps) {
  stateCursor = 0
  return RiderGarageModal(props)
}

describe('RiderGarageModal', () => {
  beforeEach(() => {
    stateSlots.length = 0
    stateCursor = 0
  })

  it('renders cleanly without WebGL/DOM and exposes all 6 body profiles, 4 bikes, 6 kits, and accessory controls', () => {
    const account = makeAccount()
    const html = renderToStaticMarkup(
      createElement(RiderGarageModal, {
        account,
        theme: 'light',
        onClose: vi.fn()
      })
    )
    expect(html).toContain('我的形象与战车')
    expect(html).toContain('追尾视角')
    expect(html).toContain('整车侧视')
    expect(html).toContain('斜前视角')
    expect(html).toContain('随机搭配')
    expect(html).toContain('恢复默认')
    expect(html).toContain('保存形象')
    for (const name of ['破风', '轻羽', '远行', '领骑']) {
      expect(html).toContain(`<strong>CycleStop ${name}</strong>`)
    }
    expect(html.replace(/<[^>]+>/g, '')).not.toMatch(/INCOLOR|SSR|Roubaix|鲁贝|Feather SL/i)

    stateSlots.length = 0
    const tree = renderGarage({ account, theme: 'dark', onClose: vi.fn() })
    for (const id of RIDER_BODY_PROFILE_IDS) expect(queryByTestId(tree, `garage-body-${id}`)).not.toBeNull()
    for (const id of RIDER_BIKE_MODEL_IDS) expect(queryByTestId(tree, `garage-bike-${id}`)).not.toBeNull()
    for (const id of RIDER_KIT_IDS) expect(queryByTestId(tree, `garage-kit-${id}`)).not.toBeNull()
    for (const id of RIDER_HELMET_IDS) expect(queryByTestId(tree, `garage-helmet-${id}`)).not.toBeNull()
    for (const id of RIDER_LENS_IDS) expect(queryByTestId(tree, `garage-lens-${id}`)).not.toBeNull()
    for (const id of RIDER_SHOE_IDS) expect(queryByTestId(tree, `garage-shoe-${id}`)).not.toBeNull()
    for (const id of RIDER_SOCK_TONES) expect(queryByTestId(tree, `garage-sock-${id}`)).not.toBeNull()
  })

  it('persists custom female body, kit, accessories, and bike selection via account.updatePreferences with save feedback', async () => {
    const updatePreferences = vi.fn(async () => undefined)
    const account = makeAccount(undefined, updatePreferences)
    const onClose = vi.fn()
    const props: RiderGarageModalProps = { account, theme: 'light', onClose }

    let tree = renderGarage(props)
    ;(findByTestId(tree, 'garage-body-f2-athletic').props.onClick as () => void)()
    tree = renderGarage(props)
    ;(findByTestId(tree, 'garage-kit-terracotta-red').props.onClick as () => void)()
    tree = renderGarage(props)
    ;(findByTestId(tree, 'garage-bike-climbing-feather-sl').props.onClick as () => void)()
    tree = renderGarage(props)
    ;(findByTestId(tree, 'garage-lens-amber-gold').props.onClick as () => void)()
    tree = renderGarage(props)
    ;(findByTestId(tree, 'garage-helmet-white').props.onClick as () => void)()
    tree = renderGarage(props)

    await (findByTestId(tree, 'garage-save-btn').props.onClick as () => Promise<void>)()

    expect(updatePreferences).toHaveBeenCalledTimes(1)
    expect(updatePreferences).toHaveBeenCalledWith({
      riderAppearance: {
        bodyProfileId: 'f2-athletic',
        kitId: 'terracotta-red',
        helmetId: 'white',
        shoeId: 'white',
        lensId: 'amber-gold',
        sockTone: 'white',
        bikeModelId: 'climbing-feather-sl'
      }
    })

    tree = renderGarage(props)
    expect(queryByTestId(tree, 'garage-save-status')).not.toBeNull()

    // Reset button restores default appearance in draft
    ;(findByTestId(tree, 'garage-reset-btn').props.onClick as () => void)()
    tree = renderGarage(props)
    await (findByTestId(tree, 'garage-save-btn').props.onClick as () => Promise<void>)()
    expect(updatePreferences).toHaveBeenLastCalledWith({
      riderAppearance: DEFAULT_RIDER_APPEARANCE
    })

    // Randomize changes draft cleanly
    ;(findByTestId(tree, 'garage-randomize-btn').props.onClick as () => void)()
    tree = renderGarage(props)
    expect(findByTestId(tree, 'garage-save-btn')).toBeTruthy()
  })

  it('occludes embedded views when riderGarageOpen is true and uses strictly opaque CSS tokens with zero backdrop-filter', () => {
    expect(
      resolveEmbeddedOverlayOcclusion({
        devicePopoverOpen: false,
        accountMenuOpen: false,
        settingsOpen: false,
        riderGarageOpen: true
      })
    ).toBe(true)

    const workbenchCss = readFileSync(
      resolve(process.cwd(), 'src/renderer/src/components/workbench/workbench.css'),
      'utf8'
    )
    const garageSectionIdx = workbenchCss.indexOf('/* ===== Rider Garage Modal')
    expect(garageSectionIdx).toBeGreaterThan(-1)
    const garageCss = workbenchCss.slice(garageSectionIdx)
    expect(garageCss).not.toContain('backdrop-filter')
    expect(garageCss).not.toContain('--cs-surface')
    expect(
      resolveEmbeddedOverlayOcclusion({
        devicePopoverOpen: false,
        accountMenuOpen: false,
        settingsOpen: false,
        nicknameModalOpen: true
      })
    ).toBe(true)
  })

  it('displays current rider nickname and lightweight edit entry in header without resetting draft or WebGL preview props', () => {
    const onOpenNicknameEdit = vi.fn()
    const account = makeAccount()
    const props: RiderGarageModalProps = {
      account,
      theme: 'dark',
      online: true,
      onOpenNicknameEdit,
      onClose: vi.fn()
    }

    let tree = renderGarage(props)
    const editBtn = findByTestId(tree, 'garage-edit-nickname')
    expect(editBtn.props.disabled).toBe(false)
    ;(editBtn.props.onClick as () => void)()
    expect(onOpenNicknameEdit).toHaveBeenCalledOnce()

    // Select custom bike in draft, then update identity nickname -> draft & preview stay intact
    ;(findByTestId(tree, 'garage-bike-climbing-feather-sl').props.onClick as () => void)()
    const renamedAccount = {
      ...(account as unknown as Record<string, unknown>),
      identity: {
        status: 'ready',
        user: { id: 'u1', nickname: '爬坡新星', version: 2 },
        epoch: 1,
        authOrigin: 'interactive',
        offlineAccountHint: null
      }
    } as unknown as RiderGarageModalProps['account']

    tree = renderGarage({ ...props, account: renamedAccount })
    expect(findByTestId(tree, 'garage-bike-climbing-feather-sl').props['aria-checked']).toBe(true)
    const html = renderToStaticMarkup(createElement(RiderGarageModal, { ...props, account: renamedAccount }))
    expect(html).toContain('爬坡新星')
    expect(html).toContain('修改昵称')
  })
})
