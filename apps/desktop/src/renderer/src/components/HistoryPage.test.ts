import type { ReactElement, ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, test, vi } from 'vitest'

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
    useEffect: hookHarness.useEffect
  }
})

import { describeHistoryRecord, HistoryPage } from './HistoryPage'
import type {
  FitUploadState,
  HistoryRecord,
  HistorySummary,
  IdentityState,
  LocalFitStatus
} from '../../../shared/contracts'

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

function findByClassName(root: ReactNode, className: string): AnyElement {
  let found: AnyElement | null = null
  walkElements(root, el => {
    if (!found && el.props.className === className) found = el
  })
  if (!found) throw new Error(`Element with className="${className}" not found`)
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

async function flushMicrotasks(): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, 0))
}

function render(props: Parameters<typeof HistoryPage>[0]): ReactNode {
  hookHarness.beginRender()
  const tree = HistoryPage(props)
  hookHarness.flushEffects()
  return tree
}

test('uses locked segment time, separate from total activity time, and reports purity', () => {
  const row = { recordKind: 'complete', result: {
    sessionKind: 'segment_sim', timing: { effectiveDurationSeconds: 380 },
    segmentSummary: { completed: true, lockedFinish: {
      timer_seconds: 252.8, avg_power_watts: 203.1, avg_heart_rate_bpm: 164, vam_m_per_h: 1000, clean_effort: true
    } }
  } } as unknown as HistoryRecord
  expect(describeHistoryRecord(row, row))
    .toBe('赛段净成绩 04:12 · 赛段均功 203 W · 均心率 164 bpm · 爬升率 1000 m/h · 纯净完赛 · 活动总时长 06:20（含热身与冷身）')
  if (row.recordKind !== 'complete') throw new Error('invalid fixture')
  row.result.segmentSummary!.lockedFinish!.clean_effort = false
  expect(describeHistoryRecord(row, row)).toContain('非纯净')
  row.result.segmentSummary!.completed = false
  expect(describeHistoryRecord(row, row)).toContain('赛段未完赛')
})

test('shows the fastest climb separately from the most recent locked finish', () => {
  const row = { recordKind: 'complete', result: {
    sessionKind: 'segment_sim',
    segmentSummary: { completed: true, completedEfforts: [
      { effortIndex: 1, segmentName: '龙井北坡', lockedFinish: { timer_seconds: 220.7 } },
      { effortIndex: 2, segmentName: '龙井南坡', lockedFinish: { timer_seconds: 234.4 } }
    ] }
  } } as unknown as HistoryRecord
  expect(describeHistoryRecord(row, row)).toBe('连刷 2 趟爬坡 · 最快 03:40.7 · 龙井北坡 · 均心率 — bpm')
})

describe('HistoryPage in-app cloud detail & FIT upload callbacks', () => {
  const originalWindow = globalThis.window

  const readyIdentity: IdentityState = {
    status: 'ready',
    user: { id: 'u1', nickname: '测试骑手' },
    epoch: 1,
    authOrigin: 'interactive',
    offlineAccountHint: null
  }

  const sampleSummary: HistorySummary = {
    activityId: 'local-act-1',
    recordKind: 'complete',
    workout: { id: 'w1', name: 'Sweet Spot 3x12', steps: [] } as never,
    startedAt: '2026-12-16T08:00:00.000Z',
    endedAt: '2026-12-16T08:30:00.000Z',
    endReason: 'completed',
    controlSafe: true
  }

  const sampleDetail: HistoryRecord = {
    ...sampleSummary,
    ownerScope: 'user:u1',
    savedAt: '2026-12-16T08:30:01.000Z',
    createdAt: '2026-12-16T08:00:00.000Z',
    setup: { baselineFtpWatts: 240, intensityPercent: 100, globalControlMode: 'erg' } as never,
    endState: 'ended',
    recordKind: 'complete',
    result: {
      schemaVersion: 1,
      activityId: 'local-act-1',
      workout: { id: 'w1', name: 'Sweet Spot 3x12' },
      timing: { effectiveDurationSeconds: 1800, plannedDurationSeconds: 1800, endedAt: '2026-12-16T08:30:00.000Z' },
      telemetry: {
        power: { average: 215, unit: 'W', dataStatus: 'ok', sampleCount: 1800 },
        cadence: { average: 88, unit: 'rpm', dataStatus: 'ok', sampleCount: 1800 },
        heart_rate: { average: 150, unit: 'bpm', dataStatus: 'ok', sampleCount: 1800 }
      },
      steps: [],
      dataGaps: []
    } as never
  }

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

  function installHistoryApi(options: {
    uploadStatus: FitUploadState
    uploadFitResult?: FitUploadState
    fitStatus?: LocalFitStatus
    deleteResult?: import('../../../shared/contracts').HistoryDeleteResult
  }) {
    const historyOpenCloudActivity = vi.fn(async () => {})
    const historyDelete = vi.fn(
      async (activityId: string) =>
        options.deleteResult ?? {
          status: 'deleted' as const,
          activityId,
          removedRecord: true,
          removedFit: true,
          removedFiles: [`${activityId}.json`, `${activityId}.fit`]
        }
    )
    const historyUploadFit = vi.fn(
      async () =>
        options.uploadFitResult ?? {
          activityId: 'local-act-1',
          status: 'uploaded' as const,
          targetOrigin: 'https://example.invalid',
          cloudActivityId: 'cloud-777',
          fileSha256: 'a'.repeat(64),
          alreadyImported: false,
          uploadedAt: '2026-12-16T08:31:00.000Z'
        }
    )
    globalThis.window = {
      cycleStopDesktop: {
        onHistoryUpdated: () => () => {},
        onHistoryPersistError: () => () => {},
        onHistoryUploadUpdated: () => () => {},
        historyList: vi.fn(async () => ({ items: [sampleSummary], nextCursor: null, lastPersistError: null })),
        historyGet: vi.fn(async () => sampleDetail),
        historyDelete,
        historyFitStatus: vi.fn(async () => options.fitStatus ?? { activityId: 'local-act-1', available: true, sizeBytes: 8192 }),
        historyUploadStatus: vi.fn(async () => options.uploadStatus),
        historyUploadFit,
        historyOpenCloudActivity
      }
    } as unknown as Window & typeof globalThis
    return { historyOpenCloudActivity, historyUploadFit, historyDelete }
  }

  it('opens cloud activity detail in-app from row and detail panel without launching external browser', async () => {
    const api = installHistoryApi({
      uploadStatus: {
        activityId: 'local-act-1',
        status: 'uploaded',
        targetOrigin: 'https://example.invalid',
        cloudActivityId: 'cloud-98765',
        fileSha256: 'b'.repeat(64),
        alreadyImported: false,
        uploadedAt: '2026-12-16T08:31:00.000Z'
      }
    })
    const onOpenCloudDetail = vi.fn()
    const props = { identity: readyIdentity, embeddedInModal: true, onOpenCloudDetail }

    render(props)
    await flushMicrotasks()
    let tree = render(props)

    // Row button opens in-app detail and never calls external browser IPC
    const rowDetailBtn = findByTestId(tree, 'history-row-open-detail-local-act-1')
    expect(collectText(rowDetailBtn)).toBe('查看详情')
    await (rowDetailBtn.props.onClick as () => Promise<void>)()
    expect(onOpenCloudDetail).toHaveBeenCalledTimes(1)
    expect(onOpenCloudDetail).toHaveBeenCalledWith('cloud-98765')
    expect(api.historyOpenCloudActivity).not.toHaveBeenCalled()

    // Select the row to open detail panel and click detail CTA
    const rowMainBtn = findByClassName(tree, 'wb-history__main')
    ;(rowMainBtn.props.onClick as () => void)()
    tree = render(props)

    const detailOpenBtn = findByTestId(tree, 'history-detail-open-cloud')
    expect(collectText(detailOpenBtn)).toBe('查看活动详情')
    await (detailOpenBtn.props.onClick as () => Promise<void>)()
    expect(onOpenCloudDetail).toHaveBeenCalledTimes(2)
    expect(onOpenCloudDetail).toHaveBeenLastCalledWith('cloud-98765')
    expect(api.historyOpenCloudActivity).not.toHaveBeenCalled()
  })

  it('falls back to historyOpenCloudActivity when onOpenCloudDetail is not provided or cloudActivityId is empty', async () => {
    const api = installHistoryApi({
      uploadStatus: {
        activityId: 'local-act-1',
        status: 'uploaded',
        targetOrigin: 'https://example.invalid',
        cloudActivityId: 'cloud-111',
        fileSha256: 'c'.repeat(64),
        alreadyImported: false,
        uploadedAt: '2026-12-16T08:31:00.000Z'
      }
    })
    const props = { identity: readyIdentity }

    render(props)
    await flushMicrotasks()
    const tree = render(props)

    const rowDetailBtn = findByTestId(tree, 'history-row-open-detail-local-act-1')
    await (rowDetailBtn.props.onClick as () => Promise<void>)()
    expect(api.historyOpenCloudActivity).toHaveBeenCalledTimes(1)
    expect(api.historyOpenCloudActivity).toHaveBeenCalledWith('local-act-1')

    // Missing cloudActivityId also falls back cleanly
    hookHarness.resetAll()
    const onOpenCloudDetail = vi.fn()
    const apiEmpty = installHistoryApi({
      uploadStatus: {
        activityId: 'local-act-1',
        status: 'uploaded',
        targetOrigin: 'https://example.invalid',
        cloudActivityId: '',
        fileSha256: 'c'.repeat(64),
        alreadyImported: false,
        uploadedAt: '2026-12-16T08:31:00.000Z'
      }
    })
    const emptyProps = { identity: readyIdentity, onOpenCloudDetail }
    render(emptyProps)
    await flushMicrotasks()
    const emptyTree = render(emptyProps)
    await (findByTestId(emptyTree, 'history-row-open-detail-local-act-1').props.onClick as () => Promise<void>)()
    expect(onOpenCloudDetail).not.toHaveBeenCalled()
    expect(apiEmpty.historyOpenCloudActivity).toHaveBeenCalledTimes(1)
    expect(apiEmpty.historyOpenCloudActivity).toHaveBeenCalledWith('local-act-1')
  })

  it('invokes onFitUploaded with cloudActivityId on successful upload, and does not invoke on failed upload', async () => {
    const api = installHistoryApi({
      uploadStatus: {
        activityId: 'local-act-1',
        status: 'not_uploaded',
        targetOrigin: 'https://example.invalid',
        canUpload: true,
        blockedReason: null
      },
      uploadFitResult: {
        activityId: 'local-act-1',
        status: 'uploaded',
        targetOrigin: 'https://example.invalid',
        cloudActivityId: 'cloud-55500',
        fileSha256: 'd'.repeat(64),
        alreadyImported: false,
        uploadedAt: '2026-12-16T08:32:00.000Z'
      }
    })
    const onFitUploaded = vi.fn()
    const props = { identity: readyIdentity, onFitUploaded }

    render(props)
    await flushMicrotasks()
    const tree = render(props)

    const uploadBtn = findByTestId(tree, 'history-row-upload-local-act-1')
    await (uploadBtn.props.onClick as () => Promise<void>)()
    await flushMicrotasks()

    expect(api.historyUploadFit).toHaveBeenCalledTimes(1)
    expect(onFitUploaded).toHaveBeenCalledTimes(1)
    expect(onFitUploaded).toHaveBeenCalledWith('cloud-55500')

    // Failed upload must NOT trigger onFitUploaded
    hookHarness.resetAll()
    const onFitUploadedFailed = vi.fn()
    installHistoryApi({
      uploadStatus: {
        activityId: 'local-act-1',
        status: 'not_uploaded',
        targetOrigin: 'https://example.invalid',
        canUpload: true,
        blockedReason: null
      },
      uploadFitResult: {
        activityId: 'local-act-1',
        status: 'failed',
        targetOrigin: 'https://example.invalid',
        code: 'UPSTREAM_ERROR',
        message: '上传失败',
        retryable: true,
        requestId: null,
        fileSha256Prefix: null,
        updatedAt: '2026-12-16T08:33:00.000Z'
      }
    })
    const failProps = { identity: readyIdentity, onFitUploaded: onFitUploadedFailed }
    render(failProps)
    await flushMicrotasks()
    const failTree = render(failProps)
    await (findByTestId(failTree, 'history-row-upload-local-act-1').props.onClick as () => Promise<void>)()
    await flushMicrotasks()
    expect(onFitUploadedFailed).not.toHaveBeenCalled()
  })

  it('supports two-step inline delete, removes deleted row, and hides delete while uploading', async () => {
    const api = installHistoryApi({
      uploadStatus: {
        activityId: 'local-act-1',
        status: 'not_uploaded',
        targetOrigin: 'https://example.invalid',
        canUpload: true,
        blockedReason: null
      }
    })
    const props = { identity: readyIdentity }
    render(props)
    await flushMicrotasks()
    const tree1 = render(props)

    // Step 1: click 删除 reveals 确认删除
    ;(findByTestId(tree1, 'history-row-delete-local-act-1').props.onClick as () => void)()
    const tree2 = render(props)
    expect(queryByTestId(tree2, 'history-row-delete-confirm-local-act-1')).not.toBeNull()

    // Step 2: click 确认删除 calls historyDelete and removes row
    await (findByTestId(tree2, 'history-row-delete-confirm-local-act-1').props.onClick as () => Promise<void>)()
    await flushMicrotasks()
    const tree3 = render(props)
    expect(api.historyDelete).toHaveBeenCalledWith('local-act-1')
    expect(queryByTestId(tree3, 'history-row-delete-local-act-1')).toBeNull()

    // Uploading record must NOT expose delete button
    hookHarness.resetAll()
    installHistoryApi({
      uploadStatus: {
        activityId: 'local-act-1',
        status: 'uploading',
        targetOrigin: 'https://example.invalid',
        startedAt: '2026-12-16T08:30:05.000Z',
        fileSha256Prefix: null
      }
    })
    render(props)
    await flushMicrotasks()
    const uploadingTree = render(props)
    expect(queryByTestId(uploadingTree, 'history-row-delete-local-act-1')).toBeNull()
  })
})
