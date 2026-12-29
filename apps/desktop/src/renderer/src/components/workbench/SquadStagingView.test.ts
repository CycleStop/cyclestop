import type { ReactElement, ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const hookHarness = vi.hoisted(() => {
  let slots: unknown[] = []
  let effects: Array<{ cleanup?: () => void; deps?: unknown[] }> = []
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
        effects[idx] = { cleanup: typeof cleanup === 'function' ? cleanup : undefined, deps }
      }
    }
  }
})

const apiMocks = vi.hoisted(() => ({
  squadSetReady: vi.fn(),
  squadUpsertPacer: vi.fn(),
  squadKick: vi.fn(),
  squadStartRide: vi.fn()
}))

vi.mock('react', async () => {
  const actual = await vi.importActual<typeof import('react')>('react')
  return {
    ...actual,
    useState: hookHarness.useState,
    useRef: hookHarness.useRef,
    useEffect: hookHarness.useEffect
  }
})

vi.mock('../../api', async () => {
  const actual = await vi.importActual<typeof import('../../api')>('../../api')
  return {
    ...actual,
    squadSetReady: apiMocks.squadSetReady,
    squadUpsertPacer: apiMocks.squadUpsertPacer,
    squadKick: apiMocks.squadKick,
    squadStartRide: apiMocks.squadStartRide
  }
})

import {
  ALPINE_LAKESIDE_ROUTE_IDENTITY,
  type SquadMemberWire,
  type SquadViewSnapshot
} from '../../../../shared/squadContracts'
import type { CatalogSegment } from '../../../../shared/segmentContracts'
import {
  buildSixSlotView,
  evaluateSquadLaunchReadiness,
  PACER_UPSERT_DEBOUNCE_MS,
  SquadStagingView,
  type SquadStagingViewProps
} from './SquadStagingView'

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

function queryByTestId(root: ReactNode, testId: string): AnyElement | null {
  let found: AnyElement | null = null
  walkElements(root, el => {
    if (!found && el.props['data-testid'] === testId) found = el
  })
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

function makeMember(overrides: Partial<SquadMemberWire> & { userId: string; displayName: string; slot: number }): SquadMemberWire {
  return {
    online: true,
    stale: false,
    ready: false,
    trainerReady: true,
    rideKind: 'segment_sim',
    activeSegmentId: 'csp-synth-short-climb',
    sMeters: 0,
    speedMps: 0,
    powerWatts: 0,
    wkg: 0,
    cadenceRpm: 0,
    isCoasting: true,
    phase: 'lead_in',
    activityState: 'waiting',
    segmentElapsedSec: 0,
    completed: false,
    finalSegmentSec: null,
    cleanEffort: true,
    seq: 0,
    lastStateAtMs: 0,
    ...overrides
  }
}

function makeView(overrides: Partial<SquadViewSnapshot> = {}): SquadViewSnapshot {
  return {
    connectionState: 'connected',
    roomCode: '849201',
    selfSlot: 0,
    selfUserId: 'host-1',
    maxMembers: 6,
    routeId: 'csp-synth-short-climb',
    routeRevision: 1,
    contentHash: 'sha256:' + 'a'.repeat(64),
    roomPhase: 'staging',
    hostUserId: 'host-1',
    goAtServerMs: null,
    pacers: [{ id: 'pacer-1', slot: 2, targetWkg: 3.5 }],
    members: [
      makeMember({ userId: 'host-1', displayName: '阿杰', slot: 0, ready: false, trainerReady: true }),
      makeMember({ userId: 'mem-2', displayName: '小周', slot: 1, ready: true, trainerReady: true })
    ],
    lastServerTsMs: 1000,
    clockOffsetMs: 0,
    errorCode: null,
    errorMessage: null,
    retryAfterSec: null,
    ...overrides
  }
}

const sampleSegment = {
  id: 'csp-synth-short-climb',
  name: '西湖龙井·经典爬坡',
  revision: 1,
  contentHash: 'sha256:' + 'a'.repeat(64),
  metrics: { distanceMeters: 4200, totalAscentMeters: 218, avgGradePercent: 5.2, maxGradePercent: 11.4, climbCategory: 'CAT3' }
} as unknown as CatalogSegment

function makeProps(overrides: Partial<SquadStagingViewProps> = {}): SquadStagingViewProps {
  return {
    view: makeView(),
    roomSegment: sampleSegment,
    roomRouteLabel: '西湖龙井·经典爬坡',
    weightKg: 70,
    trainerConnected: true,
    trainerName: 'Wahoo KICKR',
    hrConnected: true,
    simSupported: true,
    rideKind: 'segment_sim',
    onRideKindChange: vi.fn(),
    difficulty: 100,
    onDifficultyChange: vi.fn(),
    workouts: [],
    selectedWorkout: null,
    onSelectWorkout: vi.fn(),
    ftpWatts: 240,
    invalidFtp: false,
    intensity: 100,
    onIntensityChange: vi.fn(),
    workoutMode: 'ERG',
    onWorkoutModeChange: vi.fn(),
    onRequestLeave: vi.fn(),
    onOpenDevicePopover: vi.fn(),
    ...overrides
  }
}

function renderView(props: SquadStagingViewProps) {
  hookHarness.beginRender()
  return SquadStagingView(props)
}

describe('SquadStagingView', () => {
  beforeEach(() => {
    hookHarness.resetAll()
    vi.useFakeTimers()
    apiMocks.squadSetReady.mockReset().mockResolvedValue(makeView())
    apiMocks.squadUpsertPacer.mockReset().mockResolvedValue(makeView())
    apiMocks.squadKick.mockReset().mockResolvedValue(makeView())
    apiMocks.squadStartRide.mockReset().mockResolvedValue(makeView())
  })

  afterEach(() => {
    hookHarness.resetAll()
    vi.useRealTimers()
  })

  it('builds a 6-slot grid (slots 0..5) and enforces strict launch readiness lock', () => {
    const view = makeView()
    const slots = buildSixSlotView(view.members, view.pacers)
    expect(slots.map(s => [s.slot, s.kind])).toEqual([
      [0, 'member'],
      [1, 'member'],
      [2, 'pacer'],
      [3, 'empty'],
      [4, 'empty'],
      [5, 'empty']
    ])

    // All non-host members ready + host trainerReady -> canStart = true (even though host ready === false)
    expect(
      evaluateSquadLaunchReadiness({
        view,
        localTrainerReady: true,
        trainerConnected: true,
        simSupported: true,
        rideKind: 'segment_sim',
        actionBusy: false
      }).canStart
    ).toBe(true)

    // Any single non-host member unready -> strictly disabled
    const unreadyView = makeView({
      members: [
        makeMember({ userId: 'host-1', displayName: '阿杰', slot: 0, ready: false, trainerReady: true }),
        makeMember({ userId: 'mem-2', displayName: '小周', slot: 1, ready: false, trainerReady: true })
      ]
    })
    const locked = evaluateSquadLaunchReadiness({
      view: unreadyView,
      localTrainerReady: true,
      trainerConnected: true,
      simSupported: true,
      rideKind: 'segment_sim',
      actionBusy: false
    })
    expect(locked.canStart).toBe(false)
    expect(locked.disabledReason).toContain('0/1')

    // Solo host with trainerReady -> allowed to launch
    const soloHostView = makeView({
      members: [makeMember({ userId: 'host-1', displayName: '阿杰', slot: 0, ready: false, trainerReady: true })]
    })
    expect(
      evaluateSquadLaunchReadiness({
        view: soloHostView,
        localTrainerReady: true,
        trainerConnected: true,
        simSupported: true,
        rideKind: 'segment_sim',
        actionBusy: false
      }).canStart
    ).toBe(true)
  })

  it('lets host add pacers on empty slots, debounce W/kg adjustments by 150ms, and confirm kick/remove', async () => {
    const props = makeProps()
    let tree = renderView(props)

    // Host slot displays ★ 房主就绪
    expect(collectText(findByTestId(tree, 'staging-slot-0-status'))).toContain('房主就绪')

    // Click empty virtual slot 3 -> adds pacer with next default W/kg (3.5 + 0.5 = 4.0)
    await (findByTestId(tree, 'staging-slot-3').props.onClick as () => Promise<void>)()
    expect(apiMocks.squadUpsertPacer).toHaveBeenCalledWith({ slot: 3, targetWkg: 4.0 })
    apiMocks.squadUpsertPacer.mockClear()

    // Rapid +0.1 clicks on pacer-1 -> debounced 150ms into a single call at 3.7
    tree = renderView(props)
    ;(findByTestId(tree, 'staging-pacer-inc-pacer-1').props.onClick as () => void)()
    tree = renderView(props)
    ;(findByTestId(tree, 'staging-pacer-inc-pacer-1').props.onClick as () => void)()
    expect(apiMocks.squadUpsertPacer).not.toHaveBeenCalled()
    vi.advanceTimersByTime(PACER_UPSERT_DEBOUNCE_MS)
    expect(apiMocks.squadUpsertPacer).toHaveBeenCalledTimes(1)
    expect(apiMocks.squadUpsertPacer).toHaveBeenCalledWith({ id: 'pacer-1', slot: 2, targetWkg: 3.7 })

    // Kick real member -> requires confirmation dialog
    tree = renderView(props)
    ;(findByTestId(tree, 'staging-kick-member-mem-2').props.onClick as () => void)()
    tree = renderView(props)
    const confirmModal = findByTestId(tree, 'staging-kick-confirm-modal')
    expect(collectText(confirmModal)).toContain('小周')
    await (findByTestId(tree, 'staging-kick-confirm').props.onClick as () => Promise<void>)()
    expect(apiMocks.squadKick).toHaveBeenCalledWith({ targetKind: 'member', targetId: 'mem-2' })

    // Host start ride button triggers squadStartRide
    tree = renderView(props)
    await (findByTestId(tree, 'staging-start-ride-btn').props.onClick as () => Promise<void>)()
    expect(apiMocks.squadStartRide).toHaveBeenCalledTimes(1)
  })

  it('renders read-only pacers & empty slots for non-host members and auto-unreadies on trainer disconnect', () => {
    const memberView = makeView({
      selfSlot: 1,
      selfUserId: 'mem-2',
      members: [
        makeMember({ userId: 'host-1', displayName: '阿杰', slot: 0, ready: false, trainerReady: true }),
        makeMember({ userId: 'mem-2', displayName: '小周', slot: 1, ready: true, trainerReady: true })
      ]
    })
    const tree = renderView(makeProps({ view: memberView }))
    expect(queryByTestId(tree, 'staging-kick-member-host-1')).toBeNull()
    expect(queryByTestId(tree, 'staging-remove-pacer-pacer-1')).toBeNull()
    expect(findByTestId(tree, 'staging-pacer-readonly-pacer-1')).toBeTruthy()
    expect(findByTestId(tree, 'staging-slot-3').type).toBe('div') // non-clickable read-only empty slot
    expect(collectText(findByTestId(tree, 'staging-member-wait-text'))).toContain('阿杰')

    // Trainer disconnects while member is ready -> auto-unready sent immediately!
    renderView(makeProps({ view: memberView, trainerConnected: false }))
    expect(apiMocks.squadSetReady).toHaveBeenCalledWith({
      ready: false,
      trainerReady: false,
      rideKind: 'segment_sim'
    })
  })

  it('disables pacer creation on empty slots for alpine-lakeside workout rooms', () => {
    const alpineView = makeView({
      routeId: ALPINE_LAKESIDE_ROUTE_IDENTITY.routeId,
      contentHash: ALPINE_LAKESIDE_ROUTE_IDENTITY.contentHash,
      pacers: []
    })
    const tree = renderView(makeProps({ view: alpineView, roomSegment: null, rideKind: 'workout' }))
    expect(findByTestId(tree, 'staging-slot-3').type).toBe('div')
  })

  it('formats squad workout dropdown load with Chinese prefix 负荷 (zero 负荷/LOAD) and triggers onOpenDevicePopover from hardware strip', () => {
    const onOpenDevicePopover = vi.fn()
    const sampleWorkout = {
      id: 'wk-snapshot',
      name: '功率快照测试 (3+12)',
      metrics: { durationSeconds: 3606, stepCount: 4, trainingLoad: 26.79, intensityFactor: 0.72 }
    } as unknown as SquadStagingViewProps['workouts'][number]
    const tree = renderView(
      makeProps({
        rideKind: 'workout',
        trainerConnected: false,
        workouts: [sampleWorkout],
        selectedWorkout: sampleWorkout,
        onOpenDevicePopover
      })
    )
    const selectText = collectText(findByTestId(tree, 'staging-workout-select'))
    expect(selectText).toContain('负荷 27')
    expect(selectText).not.toMatch(/\b(LOAD|负荷)\b/i)

    ;(findByTestId(tree, 'staging-hw-strip').props.onClick as () => void)()
    expect(onOpenDevicePopover).toHaveBeenCalledTimes(1)
  })
})
