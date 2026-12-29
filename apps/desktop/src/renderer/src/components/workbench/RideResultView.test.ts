import type { ReactElement, ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Lightweight deterministic React hook harness (with effect scheduling)
// for testing RideResultView state, effects, and handlers without jsdom.
const hookHarness = vi.hoisted(() => {
  let slots: unknown[] = []
  let cursor = 0
  let pendingEffects: Array<{ idx: number; effect: () => void | (() => void) }> = []
  let cleanups: Array<(() => void) | undefined> = []

  return {
    resetAll() {
      for (const cleanup of cleanups) cleanup?.()
      slots = []
      cursor = 0
      pendingEffects = []
      cleanups = []
    },
    beginRender() {
      cursor = 0
      pendingEffects = []
    },
    flushEffects() {
      const toRun = pendingEffects.slice()
      pendingEffects = []
      for (const item of toRun) {
        cleanups[item.idx]?.()
        const cleanup = item.effect()
        cleanups[item.idx] = typeof cleanup === 'function' ? cleanup : undefined
      }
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
    useEffect(effect: () => void | (() => void), deps?: unknown[]) {
      const idx = cursor++
      const prevDeps = slots[idx] as unknown[] | undefined
      const changed =
        !prevDeps ||
        !deps ||
        deps.length !== prevDeps.length ||
        deps.some((d, i) => !Object.is(d, prevDeps[i]))
      if (changed) {
        slots[idx] = deps
        pendingEffects.push({ idx, effect })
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

import type {
  FitUploadState,
  IdentityState,
  IntervalsPushResult,
  IntervalsPushStatus,
  LocalFitStatus
} from '../../../../shared/contracts'
import { RideResultView } from './RideResultView'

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
  const found = queryByTestId(root, testId)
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

const sampleResult = {
  schemaVersion: 1,
  activityId: 'act-1',
  workout: { id: 'w1', name: 'Sweet Spot 3x12' },
  timing: { effectiveDurationSeconds: 1800, plannedDurationSeconds: 1800, endedAt: '2026-12-15T10:00:00Z' },
  closeout: { controlSafe: true, connectionsRetained: true },
  telemetry: {
    power: { average: 215, unit: 'W', dataStatus: 'ok', sampleCount: 1800 },
    cadence: { average: 88, unit: 'rpm', dataStatus: 'ok', sampleCount: 1800 },
    heart_rate: { average: 152, unit: 'bpm', dataStatus: 'ok', sampleCount: 1800 }
  },
  steps: [],
  dataGaps: []
} as never

const readyIdentity: IdentityState = {
  status: 'ready',
  user: { id: '42', nickname: '测试骑手' },
  epoch: 1,
  authOrigin: 'interactive',
  offlineAccountHint: null
}

function baseProps(overrides: Partial<Parameters<typeof RideResultView>[0]> = {}): Parameters<typeof RideResultView>[0] {
  return {
    result: sampleResult,
    activityId: 'act-1',
    plannedWorkoutId: null,
    sceneId: 'longjing',
    fitRecording: { activity_id: 'act-1', fit_available: true, state: 'finalized', wal_status: 'healthy' } as never,
    identity: readyIdentity,
    unavailable: false,
    fallback: null,
    persistWarning: false,
    pendingUploadCount: 0,
    backToSegments: false,
    onOpenCloudDetail: vi.fn(),
    onOpenLocalHistory: vi.fn(),
    onBack: vi.fn(),
    onHome: vi.fn(),
    ...overrides
  }
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

function render(props: Parameters<typeof RideResultView>[0]): ReactNode {
  hookHarness.beginRender()
  const tree = RideResultView(props)
  hookHarness.flushEffects()
  return tree
}

describe('RideResultView Intervals.icu sync UX', () => {
  const originalWindow = globalThis.window

  beforeEach(() => {
    hookHarness.resetAll()
  })

  afterEach(() => {
    hookHarness.resetAll()
    if (originalWindow === undefined) {
      // @ts-expect-error cleanup test window shim
      delete globalThis.window
    } else {
      globalThis.window = originalWindow
    }
  })

  function installDesktopApi(mocks: {
    fitStatus?: LocalFitStatus
    uploadStatus?: FitUploadState
    uploadFit?: () => Promise<FitUploadState>
    historyDelete?: (activityId: string) => Promise<{ status: string; message?: string }>
    intervalsPushStatus?: (cloudActivityId: string) => Promise<IntervalsPushStatus | null>
    intervalsPushActivity?: (cloudActivityId: string) => Promise<IntervalsPushResult>
  }) {
    const historyFitStatus = vi.fn(async () => mocks.fitStatus ?? { activityId: 'act-1', available: true, sizeBytes: 4096 })
    const historyUploadStatus = vi.fn(
      async () =>
        mocks.uploadStatus ?? {
          activityId: 'act-1',
          status: 'not_uploaded' as const,
          targetOrigin: 'https://example.invalid',
          canUpload: true,
          blockedReason: null
        }
    )
    const historyUploadFit = vi.fn(
      mocks.uploadFit ??
        (async () => ({
          activityId: 'act-1',
          status: 'uploaded' as const,
          targetOrigin: 'https://example.invalid',
          cloudActivityId: '987654',
          fileSha256: 'a'.repeat(64),
          alreadyImported: false,
          uploadedAt: '2026-12-15T10:01:00.000Z'
        }))
    )
    const intervalsPushStatus = vi.fn(mocks.intervalsPushStatus ?? (async () => null))
    const intervalsPushActivity = vi.fn(
      mocks.intervalsPushActivity ??
        (async () => ({
          status: 'synced' as const,
          deduplicated: false,
          externalId: 'ext-1',
          intervalsActivityId: 'i101',
          syncedAt: '2026-12-15T10:01:05.000Z'
        }))
    )
    const historyDelete = vi.fn(
      mocks.historyDelete ?? (async () => ({ status: 'deleted' as const }))
    )
    globalThis.window = {
      cycleStopDesktop: {
        historyFitStatus,
        historyUploadStatus,
        historyUploadFit,
        historyDelete,
        onHistoryUploadUpdated: () => () => {},
        intervalsPushStatus,
        intervalsPushActivity
      }
    } as unknown as Window & typeof globalThis
    return { historyFitStatus, historyUploadStatus, historyUploadFit, historyDelete, intervalsPushStatus, intervalsPushActivity }
  }

  it('defaults checkbox unchecked, never auto-uploads, and does not push to Intervals when unchecked', async () => {
    const api = installDesktopApi({})
    const props = baseProps()

    render(props)
    await flushMicrotasks()
    const tree = render(props)

    // Never auto-uploads or pushes on mount
    expect(api.historyUploadFit).not.toHaveBeenCalled()
    expect(api.intervalsPushActivity).not.toHaveBeenCalled()

    const checkbox = findByTestId(tree, 'result-intervals-checkbox')
    expect(checkbox.props.checked).toBe(false)
    expect(collectText(findByTestId(tree, 'result-intervals-checkbox-label'))).toContain('同时同步至 Intervals.icu')

    // Click manual upload WITHOUT checking Intervals
    const uploadBtn = findByTestId(tree, 'result-manual-upload-btn')
    await (uploadBtn.props.onClick as () => Promise<void>)()
    await flushMicrotasks()

    expect(api.historyUploadFit).toHaveBeenCalledTimes(1)
    expect(api.intervalsPushActivity).not.toHaveBeenCalled()
  })

  it('uploads to CycleStop first then pushes to Intervals when checkbox is checked', async () => {
    const callOrder: string[] = []
    const api = installDesktopApi({
      uploadFit: async () => {
        callOrder.push('cyclestop-upload')
        return {
          activityId: 'act-1',
          status: 'uploaded',
          targetOrigin: 'https://example.invalid',
          cloudActivityId: '987654',
          fileSha256: 'a'.repeat(64),
          alreadyImported: false,
          uploadedAt: '2026-12-15T10:01:00.000Z'
        }
      },
      intervalsPushActivity: async cloudId => {
        callOrder.push(`intervals-push:${cloudId}`)
        return {
          status: 'synced',
          deduplicated: false,
          externalId: 'ext-1',
          intervalsActivityId: 'i99',
          syncedAt: '2026-12-15T10:01:05.000Z'
        }
      }
    })
    const props = baseProps()

    render(props)
    await flushMicrotasks()
    let tree = render(props)

    // User checks "同时同步至 Intervals.icu"
    const checkbox = findByTestId(tree, 'result-intervals-checkbox')
    ;(checkbox.props.onChange as (e: { target: { checked: boolean } }) => void)({ target: { checked: true } })
    tree = render(props)
    expect(findByTestId(tree, 'result-intervals-checkbox').props.checked).toBe(true)

    // Click manual upload
    const uploadBtn = findByTestId(tree, 'result-manual-upload-btn')
    await (uploadBtn.props.onClick as () => Promise<void>)()
    await flushMicrotasks()
    tree = render(props)

    expect(callOrder).toEqual(['cyclestop-upload', 'intervals-push:987654'])
    expect(api.intervalsPushActivity).toHaveBeenCalledWith('987654')
    expect(collectText(tree)).toContain('已成功上传至 CycleStop 云端')
    expect(collectText(findByTestId(tree, 'result-intervals-synced-badge'))).toContain('已同步至 Intervals.icu')
  })

  it('preserves CycleStop uploaded success state when Intervals push fails, and offers retry for retryable errors', async () => {
    let pushCalls = 0
    const api = installDesktopApi({
      intervalsPushActivity: async () => {
        pushCalls++
        if (pushCalls === 1) {
          return {
            status: 'failed',
            code: 'UPSTREAM_UNAVAILABLE',
            message: 'Intervals.icu 服务暂时不可用，请稍后重试。',
            retryable: true
          }
        }
        return {
          status: 'synced',
          deduplicated: true,
          externalId: 'ext-1',
          intervalsActivityId: 'i99',
          syncedAt: '2026-12-15T10:02:00.000Z'
        }
      }
    })
    const props = baseProps()

    render(props)
    await flushMicrotasks()
    let tree = render(props)

    // Check Intervals checkbox and upload
    ;(findByTestId(tree, 'result-intervals-checkbox').props.onChange as (e: { target: { checked: boolean } }) => void)({
      target: { checked: true }
    })
    tree = render(props)
    await (findByTestId(tree, 'result-manual-upload-btn').props.onClick as () => Promise<void>)()
    await flushMicrotasks()
    tree = render(props)

    // CycleStop upload MUST remain succeeded!
    expect(collectText(tree)).toContain('已成功上传至 CycleStop 云端')
    expect(queryByTestId(tree, 'result-open-deep-review')).not.toBeNull()

    // Gentle notice + retry button shown
    const notice = findByTestId(tree, 'result-intervals-notice')
    expect(collectText(notice)).toContain('已保存至 CycleStop；Intervals.icu 服务暂时不可用，请稍后重试。')
    expect(collectText(notice)).not.toContain('UPSTREAM_UNAVAILABLE')

    const retryBtn = findByTestId(tree, 'result-intervals-retry-btn')
    await (retryBtn.props.onClick as () => Promise<void>)()
    await flushMicrotasks()
    tree = render(props)

    expect(api.intervalsPushActivity).toHaveBeenCalledTimes(2)
    expect(collectText(findByTestId(tree, 'result-intervals-synced-badge'))).toContain('已同步至 Intervals.icu（已去重）')
  })

  it('shows manual push button when already uploaded and canPush=true, and shows synced badge after manual push', async () => {
    const api = installDesktopApi({
      uploadStatus: {
        activityId: 'act-1',
        status: 'uploaded',
        targetOrigin: 'https://example.invalid',
        cloudActivityId: '555123',
        fileSha256: 'b'.repeat(64),
        alreadyImported: false,
        uploadedAt: '2026-12-15T09:50:00.000Z'
      },
      intervalsPushStatus: async () => ({
        activityId: '555123',
        connected: true,
        canPush: true,
        reason: 'OK',
        synced: false,
        syncStatus: null,
        externalId: null,
        intervalsActivityId: null,
        syncedAt: null
      })
    })
    const props = baseProps()

    render(props)
    await flushMicrotasks()
    render(props) // triggers intervalsPushStatus effect after uploadState loads
    await flushMicrotasks()
    let tree = render(props)

    expect(api.intervalsPushStatus).toHaveBeenCalledWith('555123')
    expect(queryByTestId(tree, 'result-intervals-checkbox')).toBeNull()
    const pushBtn = findByTestId(tree, 'result-intervals-push-btn')
    expect(collectText(pushBtn)).toContain('同步至 Intervals.icu')

    // Click manual push
    await (pushBtn.props.onClick as () => Promise<void>)()
    await flushMicrotasks()
    tree = render(props)

    expect(api.intervalsPushActivity).toHaveBeenCalledWith('555123')
    expect(collectText(findByTestId(tree, 'result-intervals-synced-badge'))).toContain('已同步至 Intervals.icu')
    expect(queryByTestId(tree, 'result-intervals-push-btn')).toBeNull()
  })

  it('shows gentle notice for AUTH_REVOKED and stays quiet for NOT_CONNECTED when already uploaded', async () => {
    installDesktopApi({
      uploadStatus: {
        activityId: 'act-1',
        status: 'uploaded',
        targetOrigin: 'https://example.invalid',
        cloudActivityId: '555124',
        fileSha256: 'c'.repeat(64),
        alreadyImported: false,
        uploadedAt: '2026-12-15T09:50:00.000Z'
      },
      intervalsPushStatus: async () => ({
        activityId: '555124',
        connected: true,
        canPush: false,
        reason: 'AUTH_REVOKED',
        synced: false,
        syncStatus: null,
        externalId: null,
        intervalsActivityId: null,
        syncedAt: null
      })
    })
    const props = baseProps()

    render(props)
    await flushMicrotasks()
    render(props)
    await flushMicrotasks()
    let tree = render(props)

    expect(collectText(findByTestId(tree, 'result-intervals-notice'))).toContain(
      'Intervals.icu 授权已失效，请前往「我的 → 数据源」重新连接。'
    )
    expect(queryByTestId(tree, 'result-intervals-push-btn')).toBeNull()

    // Now verify NOT_CONNECTED stays quiet when user did not check the box
    hookHarness.resetAll()
    installDesktopApi({
      uploadStatus: {
        activityId: 'act-1',
        status: 'uploaded',
        targetOrigin: 'https://example.invalid',
        cloudActivityId: '555125',
        fileSha256: 'd'.repeat(64),
        alreadyImported: false,
        uploadedAt: '2026-12-15T09:50:00.000Z'
      },
      intervalsPushStatus: async () => ({
        activityId: '555125',
        connected: false,
        canPush: false,
        reason: 'NOT_CONNECTED',
        synced: false,
        syncStatus: null,
        externalId: null,
        intervalsActivityId: null,
        syncedAt: null
      })
    })
    render(props)
    await flushMicrotasks()
    render(props)
    await flushMicrotasks()
    tree = render(props)

    expect(queryByTestId(tree, 'result-intervals-notice')).toBeNull()
    expect(queryByTestId(tree, 'result-intervals-push-btn')).toBeNull()
    expect(queryByTestId(tree, 'result-intervals-synced-badge')).toBeNull()
  })

  it('invokes onFitUploaded with cloudActivityId when manual FIT upload succeeds, and stays quiet on failure or mount', async () => {
    installDesktopApi({})
    const onFitUploaded = vi.fn()
    const props = baseProps({ onFitUploaded })

    render(props)
    await flushMicrotasks()
    const tree = render(props)
    expect(onFitUploaded).not.toHaveBeenCalled()

    const uploadBtn = findByTestId(tree, 'result-manual-upload-btn')
    await (uploadBtn.props.onClick as () => Promise<void>)()
    await flushMicrotasks()

    expect(onFitUploaded).toHaveBeenCalledTimes(1)
    expect(onFitUploaded).toHaveBeenCalledWith('987654')

    // Failed upload should NOT invoke onFitUploaded
    hookHarness.resetAll()
    const onFitUploadedFail = vi.fn()
    installDesktopApi({
      uploadFit: async () => ({
        activityId: 'act-1',
        status: 'failed',
        targetOrigin: 'https://example.invalid',
        code: 'NETWORK_ERROR',
        message: '网络中断',
        retryable: true,
        requestId: null,
        fileSha256Prefix: null,
        updatedAt: '2026-12-15T10:02:00.000Z'
      })
    })
    const failProps = baseProps({ onFitUploaded: onFitUploadedFail })
    render(failProps)
    await flushMicrotasks()
    const failTree = render(failProps)
    await (findByTestId(failTree, 'result-manual-upload-btn').props.onClick as () => Promise<void>)()
    await flushMicrotasks()
    expect(onFitUploadedFail).not.toHaveBeenCalled()
  })

  it('shows compact inline report button on unsafe trainer release banner and pre-fills FeedbackModal preset', async () => {
    installDesktopApi({})
    const onOpenFeedback = vi.fn()

    // Safe closeout hides the unsafe banner and report button
    const safeTree = render(baseProps({ onOpenFeedback }))
    expect(queryByTestId(safeTree, 'result-unsafe-release-banner')).toBeNull()
    expect(queryByTestId(safeTree, 'result-unsafe-report-feedback')).toBeNull()

    // Unsafe closeout renders banner + inline button pre-filling hardware_control preset
    hookHarness.resetAll()
    const unsafeResult = {
      ...(sampleResult as Record<string, unknown>),
      closeout: { controlSafe: false, connectionsRetained: true }
    } as never
    const unsafeTree = render(baseProps({ result: unsafeResult, onOpenFeedback }))
    expect(queryByTestId(unsafeTree, 'result-unsafe-release-banner')).not.toBeNull()
    const reportBtn = findByTestId(unsafeTree, 'result-unsafe-report-feedback')
    expect(collectText(reportBtn)).toContain('上报诊断日志')
    ;(reportBtn.props.onClick as () => void)()
    expect(onOpenFeedback).toHaveBeenCalledWith({
      category: 'hardware_control',
      summary: '骑行台安全释放未确认'
    })
  })

  it('supports inline two-step discard for unuploaded rides and hides discard when uploaded or uploading', async () => {
    const onDiscarded = vi.fn()
    const api = installDesktopApi({})
    const props = baseProps({ onDiscarded })

    render(props)
    await flushMicrotasks()
    let tree = render(props)

    // Visible for unuploaded activity; clicking opens inline confirmation without deleting yet
    const discardBtn = findByTestId(tree, 'result-discard-btn')
    expect(collectText(discardBtn)).toContain('放弃本次活动')
    ;(discardBtn.props.onClick as () => void)()
    tree = render(props)
    expect(queryByTestId(tree, 'result-discard-confirm')).not.toBeNull()
    expect(api.historyDelete).not.toHaveBeenCalled()

    // Cancel closes confirmation without deleting
    ;(findByTestId(tree, 'result-discard-cancel-btn').props.onClick as () => void)()
    tree = render(props)
    expect(queryByTestId(tree, 'result-discard-confirm')).toBeNull()
    expect(api.historyDelete).not.toHaveBeenCalled()

    // Confirm calls historyDelete and onDiscarded
    ;(findByTestId(tree, 'result-discard-btn').props.onClick as () => void)()
    tree = render(props)
    await (findByTestId(tree, 'result-discard-confirm-btn').props.onClick as () => Promise<void>)()
    await flushMicrotasks()
    expect(api.historyDelete).toHaveBeenCalledWith('act-1')
    expect(onDiscarded).toHaveBeenCalledTimes(1)

    // Hidden when already uploaded
    hookHarness.resetAll()
    installDesktopApi({
      uploadStatus: {
        activityId: 'act-1',
        status: 'uploaded',
        targetOrigin: 'https://example.invalid',
        cloudActivityId: '987654',
        fileSha256: 'a'.repeat(64),
        alreadyImported: false,
        uploadedAt: '2026-12-15T10:01:00.000Z'
      }
    })
    render(props)
    await flushMicrotasks()
    const uploadedTree = render(props)
    expect(queryByTestId(uploadedTree, 'result-discard-btn')).toBeNull()
    expect(queryByTestId(uploadedTree, 'result-discard-confirm')).toBeNull()
  })
})
