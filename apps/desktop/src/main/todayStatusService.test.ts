import { auditTextHygiene } from '../../../../tools/public-audit.mjs'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { IdentityState, PlannedWorkoutItem } from '../shared/contracts'
import {
  buildTodayStatusSnapshot,
  sumTodayPlannedRemainingLoad,
  TodayStatusService
} from './todayStatusService'

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cyclestop-today-status-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function buildWellnessHistory(today: string, count: number) {
  const [y, m, d] = today.split('-').map(Number)
  const items: Array<{ day: string; hrvRmssd: number; restingHr: number; sleepSeconds: number; weightKg: number }> = []
  for (let i = count; i >= 0; i -= 1) {
    const dt = new Date(Date.UTC(y, m - 1, d - i))
    const ymd = dt.toISOString().slice(0, 10)
    items.push({
      day: ymd,
      hrvRmssd: 62 + (i % 5),
      restingHr: 52 + (i % 3),
      sleepSeconds: 7.5 * 3600,
      weightKg: 68.0
    })
  }
  return items
}

describe('TodayStatusService (0 backend changes)', () => {
  it('computes 60-day HRV/RHR personal bands, 7-day rolling averages, 长期体能/短期疲劳/状态平衡, and merges planned remaining load', () => {
    const today = '2026-12-20'
    const wellnessItems = buildWellnessHistory(today, 30)
    const plannedItems: PlannedWorkoutItem[] = [
      {
        id: 'pw-1',
        scheduledDate: '2026-12-20',
        title: 'Sweet Spot',
        workoutId: 'w1',
        description: null,
        durationSeconds: 3600,
        trainingLoad: 68,
        status: 'scheduled',
        completedActivityId: null,
        updatedAt: null
      },
      {
        id: 'pw-2',
        scheduledDate: '2026-12-20',
        title: 'Easy Spin',
        workoutId: 'w2',
        description: null,
        durationSeconds: 1800,
        trainingLoad: 34,
        status: 'scheduled',
        completedActivityId: null,
        updatedAt: null
      },
      {
        id: 'pw-done',
        scheduledDate: '2026-12-20',
        title: 'Already Done',
        workoutId: 'w3',
        description: null,
        durationSeconds: 1800,
        trainingLoad: 50,
        status: 'completed',
        completedActivityId: 'act-1',
        updatedAt: null
      }
    ]
    expect(sumTodayPlannedRemainingLoad(plannedItems, today)).toBe(102)

    const snapshot = buildTodayStatusSnapshot({
      today,
      syncedAt: '2026-12-20T08:00:00.000Z',
      source: 'cloud',
      stale: false,
      dayTraining: {
        day: today,
        hasActivityData: true,
        ctl: 51.3,
        atl: 43.9,
        tsb: 7.4,
        tsbPercent: 14.4,
        riddenLoad: 42,
        unknownLoadCount: 0
      },
      wellnessItems,
      plannedItems
    })

    expect(snapshot.statusLabel).toBe('精力充沛')
    expect(snapshot.statusTone).toBe('ok')
    expect(snapshot.ctl).toBe(51.3)
    expect(snapshot.atl).toBe(43.9)
    expect(snapshot.tsb).toBe(7.4)
    expect(snapshot.tsbPercent).toBe(14.4)
    expect(snapshot.riddenLoad).toBe(42)
    expect(snapshot.plannedRemainingLoad).toBe(102)
    expect(snapshot.hrvBand?.state).toBe('established')
    expect(snapshot.rhrBand?.state).toBe('established')
    expect(snapshot.hrv7d).not.toBeNull()
    expect(snapshot.rhr7d).not.toBeNull()
    expect(snapshot.sleepTodaySeconds).toBe(27_000)
    expect(snapshot.weightTodayKg).toBe(68)
    expect(snapshot.advice.tone).toBe('ok')
    expect(auditTextHygiene('rendered', snapshot.advice.body).filter(f => f.ruleId.startsWith('REDLINE_'))).toEqual([])
  })

  it('fetches day-training and 60d wellness using cs_oat_* authorization, persists disk cache, and serves 0ms offline fallback', async () => {
    const userData = makeTempDir()
    const nowDate = new Date('2026-12-20T09:00:00+08:00')
    let identityState: IdentityState = {
      status: 'ready',
      user: { id: '12345', nickname: 'QY' },
      epoch: 1,
      authOrigin: 'interactive',
      offlineAccountHint: null
    }
    const requestedUrls: string[] = []
    const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      requestedUrls.push(url)
      expect((init?.headers as Record<string, string>)?.authorization).toBe('Bearer cs_oat_test_token')
      if (url.includes('/platform/api/v1/main/day-training')) {
        return new Response(
          JSON.stringify({
            timezone: 'Asia/Shanghai',
            timezoneFallback: false,
            resolvedRange: { fromDay: '2026-12-20', toDay: '2026-12-20' },
            days: [
              {
                day: '2026-12-20',
                activitySummary: {
                  movingMs: '3600000',
                  distanceM: '32000',
                  ascentM: '420',
                  activityCount: 1,
                  lp: '64',
                  loadCompleteness: { status: 'complete', knownSum: '64', unknownCount: 0 },
                  powerZoneDurationMs: {},
                  powerValidDurationMs: '3600000'
                },
                trainingState: {
                  status: 'complete',
                  ctl: '51.3',
                  atl: '43.9',
                  tsb: '7.4',
                  tsbPercent: '14.4'
                }
              }
            ],
            activities: []
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }
      return new Response(
        JSON.stringify({ items: buildWellnessHistory('2026-12-20', 20) }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    })

    const published: unknown[] = []
    const service = new TodayStatusService({
      userData,
      coreOrigin: 'https://example.invalid',
      identity: {
        snapshot: () => identityState,
        withAuthorization: async fn => fn('Bearer cs_oat_test_token', identityState),
        check: async () => identityState
      },
      plannedWorkoutsSync: {
        getCached: () => ({
          userId: '12345',
          from: '2026-12-20',
          to: '2027-01-02',
          syncedAt: '2026-12-20T00:00:00.000Z',
          source: 'cache',
          stale: false,
          items: [
            {
              id: 'pw-today',
              scheduledDate: '2026-12-20',
              title: 'Threshold',
              workoutId: 'w1',
              description: null,
              durationSeconds: 3600,
              trainingLoad: 80,
              status: 'scheduled',
              completedActivityId: null,
              updatedAt: null
            }
          ]
        })
      },
      fetch: mockFetch as unknown as typeof fetch,
      now: () => nowDate,
      publish: snap => published.push(snap)
    })

    const fresh = await service.refresh()
    expect(requestedUrls).toEqual([
      'https://example.invalid/platform/api/v1/main/day-training?fromDay=2026-12-20&toDay=2026-12-20&includeActivities=false',
      'https://example.invalid/platform/api/v1/main/athlete/wellness?from=2026-10-21&to=2026-12-20'
    ])
    expect(fresh.source).toBe('cloud')
    expect(fresh.stale).toBe(false)
    expect(fresh.riddenLoad).toBe(64)
    expect(fresh.plannedRemainingLoad).toBe(80)
    expect(fresh.tsb).toBe(7.4)
    expect(published).toHaveLength(1)

    // Simulate cold-start offline with offlineAccountHint: reads persisted today-status-cache.json!
    identityState = {
      status: 'unavailable',
      user: null,
      epoch: 2,
      authOrigin: null,
      offlineAccountHint: { userId: '12345', nickname: 'QY', updatedAt: '2026-12-20T00:00:00.000Z' }
    }
    const coldOfflineService = new TodayStatusService({
      userData,
      coreOrigin: 'https://example.invalid',
      identity: {
        snapshot: () => identityState,
        withAuthorization: async () => { throw new Error('OFFLINE') },
        check: async () => identityState
      },
      plannedWorkoutsSync: {
        getCached: () => ({
          userId: '12345',
          from: '2026-12-20',
          to: '2027-01-02',
          syncedAt: '2026-12-20T00:00:00.000Z',
          source: 'cache',
          stale: true,
          items: []
        })
      },
      now: () => nowDate
    })

    const cached = await coldOfflineService.get()
    expect(cached.source).toBe('cache')
    expect(cached.stale).toBe(true)
    expect(cached.tsb).toBe(7.4)
    expect(cached.riddenLoad).toBe(64)
    expect(cached.hrvBand?.state).toBe('established')
  })
})
