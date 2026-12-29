import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { plannedInlineWorkoutId } from '../shared/plannedWorkoutInline'
import { AccountHintStore } from './accountHintStore'
import { createPlannedWorkoutsIpcHandlers } from './ipcHandlers'
import { IdentityService, type IdentityBrowserPort } from './identityService'
import {
  defaultFourteenDayRange,
  defaultSevenDayRange,
  parsePlannedWorkoutItem,
  PLANNED_WORKOUTS_CACHE_DIR,
  PLANNED_WORKOUTS_CACHE_VERSION,
  PlannedWorkoutsSyncService
} from './plannedWorkoutsSync'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(complete => { resolve = complete })
  return { promise, resolve }
}

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'cyclekit-planned-workouts-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function makeIdentity(userId = '42', token = 'tok-1') {
  const port: IdentityBrowserPort = {
    restore: vi.fn(async () => true),
    bootstrap: vi.fn(async () => ({
      session: { status: 'READY' },
      sites: { main: { access: true } },
      user: { userId, nickname: '测试骑手', status: 'ACTIVE' }
    })),
    authorization: vi.fn(async () => `Bearer ${token}`),
    logout: vi.fn(async () => {})
  }
  return new IdentityService(port, () => {}, new AccountHintStore(root))
}

function makePlatformSteps() {
  return [
    {
      id: 's-warm',
      name: '热身渐进',
      phase: 'WARMUP',
      durationSeconds: 600,
      target: { type: 'RAMP', unit: '%FTP', start: '50', end: '70' },
      cadenceTarget: { minRpm: 85, maxRpm: 95 }
    },
    {
      id: 's-work',
      name: '阈值主段',
      phase: 'WORK',
      durationSeconds: 1800,
      target: { type: 'FIXED', unit: '%FTP', value: '98' },
      cadenceTarget: { minRpm: 88, maxRpm: 94 },
      cues: [{ offsetSeconds: 0, text: '保持稳定踏频与呼吸节奏' }]
    },
    {
      id: 's-cool',
      name: '放松冷身',
      phase: 'COOLDOWN',
      durationSeconds: 600,
      target: { type: 'FREE' }
    }
  ]
}

describe('PlannedWorkoutsSyncService', () => {
  it('syncs 14-day Platform /v1/planned-workouts contract, filters cancelled/SKIPPED, writes v2 cache, and keeps valid cache offline', async () => {
    const fixedNow = new Date(2026, 11, 13, 10, 0, 0) // 2026-12-13 local
    expect(defaultSevenDayRange(fixedNow)).toEqual({ from: '2026-12-13', to: '2026-12-19' })
    expect(defaultFourteenDayRange(fixedNow)).toEqual({ from: '2026-12-13', to: '2026-12-26' })

    const identity = makeIdentity('42', 'at-42')
    await identity.check()

    let offline = false
    let capturedUrl = ''
    let capturedAuth = ''
    const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      if (offline) throw new Error('OFFLINE')
      capturedUrl = String(input)
      capturedAuth = (init?.headers as Record<string, string>)?.authorization ?? ''
      return Response.json({
        items: [
          {
            planId: '11111111-2222-4333-8444-555555555551',
            scheduledDay: '2026-12-13',
            scheduledLocalTime: '19:30',
            body: {
              schemaVersion: 1,
              title: '乳酸阈值 V2',
              sportGroup: 'cycling',
              notes: '保持稳定输出',
              steps: makePlatformSteps()
            },
            durationMs: 3_600_000,
            revision: 3,
            cancelledAt: null,
            activity: null,
            sourceWorkoutId: 'CS-THR-060-V2',
            trainingPlan: {
              enrollmentId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
              planSlug: 'ftp-breakthrough-8w',
              planTitle: 'FTP 持续功率突破',
              tierLabel: '4 练标准版',
              weekIndex: 3,
              totalWeeks: 8,
              slotKey: 'W03-S02',
              slotRole: 'key',
              priorityTag: '核心锚点',
              groupRideReplaceable: false,
              countsAsHardDay: true,
              slotStatus: 'SCHEDULED',
              overrideFlags: []
            },
            safetyWarning: null
          },
          {
            // Cancelled item -> MUST be filtered out
            planId: '11111111-2222-4333-8444-555555555552',
            scheduledDay: '2026-12-14',
            scheduledLocalTime: null,
            body: { title: '已取消课程', steps: makePlatformSteps() },
            durationMs: 1_800_000,
            revision: 2,
            cancelledAt: '2026-12-13T08:00:00.000Z',
            activity: null,
            sourceWorkoutId: 'CS-REC-030-V1',
            trainingPlan: null
          },
          {
            // SKIPPED training-plan slot -> MUST be filtered out
            planId: '11111111-2222-4333-8444-555555555553',
            scheduledDay: '2026-12-15',
            scheduledLocalTime: null,
            body: { title: '已跳过课程', steps: makePlatformSteps() },
            durationMs: 2_700_000,
            revision: 2,
            cancelledAt: null,
            activity: null,
            sourceWorkoutId: 'CS-END-045-V1',
            trainingPlan: {
              enrollmentId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
              planSlug: 'ftp-breakthrough-8w',
              planTitle: 'FTP 持续功率突破',
              tierLabel: '4 练标准版',
              weekIndex: 3,
              totalWeeks: 8,
              slotKey: 'W03-S03',
              slotRole: 'secondary',
              priorityTag: '忙时可跳',
              groupRideReplaceable: false,
              countsAsHardDay: false,
              slotStatus: 'SKIPPED',
              overrideFlags: ['SKIPPED']
            }
          },
          {
            // Completed item -> completedActivityId mapped from activity.activityId
            planId: '11111111-2222-4333-8444-555555555554',
            scheduledDay: '2026-12-13',
            scheduledLocalTime: null,
            body: { title: '有氧基础 V3', steps: makePlatformSteps() },
            durationMs: 3_600_000,
            revision: 1,
            cancelledAt: null,
            activity: {
              activityId: '987654321',
              title: '晨练有氧',
              startAtUtc: '2026-12-13T00:10:00.000Z',
              elapsedMs: '3605000',
              origin: 'explicit'
            },
            sourceWorkoutId: 'CS-END-060-V3',
            trainingPlan: {
              enrollmentId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
              planSlug: 'ftp-breakthrough-8w',
              planTitle: 'FTP 持续功率突破',
              tierLabel: '4 练标准版',
              weekIndex: 3,
              totalWeeks: 8,
              slotKey: 'W03-S01',
              slotRole: 'endurance',
              priorityTag: '常规课',
              groupRideReplaceable: true,
              countsAsHardDay: false,
              slotStatus: 'SCHEDULED',
              overrideFlags: []
            }
          },
          {
            // Replaced with outdoor group ride -> kept with replaced_group_ride status
            planId: '11111111-2222-4333-8444-555555555555',
            scheduledDay: '2026-12-20',
            scheduledLocalTime: null,
            body: { title: '周末耐力长骑', steps: [{ id: 'free-1', name: '户外团骑', phase: 'WORK', durationSeconds: 7200, target: { type: 'FREE' } }] },
            durationMs: 7_200_000,
            revision: 2,
            cancelledAt: null,
            activity: null,
            sourceWorkoutId: null,
            trainingPlan: {
              enrollmentId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
              planSlug: 'ftp-breakthrough-8w',
              planTitle: 'FTP 持续功率突破',
              tierLabel: '4 练标准版',
              weekIndex: 4,
              totalWeeks: 8,
              slotKey: 'W04-S04',
              slotRole: 'endurance',
              priorityTag: '常规课',
              groupRideReplaceable: true,
              countsAsHardDay: false,
              slotStatus: 'REPLACED_GROUP_RIDE',
              overrideFlags: ['GROUP_RIDE_REPLACED']
            }
          }
        ]
      })
    })

    const svc = new PlannedWorkoutsSyncService({
      userData: root,
      identity,
      fetch: mockFetch as typeof fetch,
      now: () => fixedNow
    })

    // Before sync: empty cache defaults to 14-day window
    expect(svc.getCached('42')).toMatchObject({
      userId: '42',
      from: '2026-12-13',
      to: '2026-12-26',
      items: [],
      source: 'empty',
      syncedAt: null
    })

    // Online sync uses 14-day window on coreOrigin /platform/api/v1/main/planned-workouts
    const synced = await svc.sync('42')
    expect(capturedUrl).toBe('https://example.invalid/platform/api/v1/main/planned-workouts?from=2026-12-13&to=2026-12-26')
    expect(capturedAuth).toBe('Bearer at-42')
    expect(synced).toMatchObject({
      userId: '42',
      from: '2026-12-13',
      to: '2026-12-26',
      source: 'cloud',
      stale: false
    })
    // Cancelled + SKIPPED items filtered out -> 3 remaining
    expect(synced.items).toHaveLength(3)

    const todayKey = synced.items[0]!
    expect(todayKey).toMatchObject({
      id: '11111111-2222-4333-8444-555555555551',
      scheduledDate: '2026-12-13',
      scheduledLocalTime: '19:30',
      title: '乳酸阈值 V2',
      workoutId: 'CS-THR-060-V2',
      durationSeconds: 3600,
      completedActivityId: null,
      status: 'scheduled',
      revision: 3,
      trainingPlan: {
        planSlug: 'ftp-breakthrough-8w',
        planTitle: 'FTP 持续功率突破',
        weekIndex: 3,
        totalWeeks: 8,
        slotRole: 'key',
        priorityTag: '核心锚点',
        groupRideReplaceable: false,
        countsAsHardDay: true,
        slotStatus: 'SCHEDULED',
        overrideFlags: []
      }
    })
    // Unedited official catalog workout should NOT bloat cache with inlineBody
    expect(todayKey.inlineBody).toBeUndefined()
    expect(todayKey.trainingLoad).toBeGreaterThan(0)

    const completedItem = synced.items[1]!
    expect(completedItem.completedActivityId).toBe('987654321')
    expect(completedItem.status).toBe('completed')

    const groupRideItem = synced.items[2]!
    expect(groupRideItem.status).toBe('replaced_group_ride')
    expect(groupRideItem.trainingPlan?.slotStatus).toBe('REPLACED_GROUP_RIDE')

    // Persisted at userData/planned-workouts-cache/42.json with version: 2
    const rawDisk = JSON.parse(await readFile(join(root, PLANNED_WORKOUTS_CACHE_DIR, '42.json'), 'utf8'))
    expect(rawDisk.version).toBe(PLANNED_WORKOUTS_CACHE_VERSION)
    expect(rawDisk.userId).toBe('42')
    expect(rawDisk.items).toHaveLength(3)

    // User isolation: user 99 sees empty cache
    expect(svc.getCached('99')).toMatchObject({ userId: '99', items: [], source: 'empty' })

    // Fresh service instance reads synchronously from disk (0ms offline startup)
    const freshSvc = new PlannedWorkoutsSyncService({
      userData: root,
      identity,
      fetch: mockFetch as typeof fetch,
      now: () => fixedNow
    })
    const cached = freshSvc.getCached('42')
    expect(cached).toMatchObject({ userId: '42', source: 'cache', stale: false })
    expect(cached.items).toHaveLength(3)
    expect(cached.items[0]?.trainingPlan?.planTitle).toBe('FTP 持续功率突破')

    // Going offline during sync must NOT wipe valid cached items
    offline = true
    const offlineResult = await freshSvc.sync('42')
    expect(offlineResult).toMatchObject({ userId: '42', source: 'cache', stale: true })
    expect(offlineResult.items).toHaveLength(3)
    expect(freshSvc.getCached('42').items).toHaveLength(3)
  })

  it('caches inlineBody for BODY_EDITED and custom workouts and resolves executable CatalogWorkout offline', async () => {
    const fixedNow = new Date(2026, 11, 13, 10, 0, 0)
    const identity = makeIdentity('42', 'at-42')
    await identity.check()

    const mockFetch = vi.fn(async () =>
      Response.json({
        items: [
          {
            planId: '22222222-2222-4333-8444-555555555551',
            scheduledDay: '2026-12-13',
            scheduledLocalTime: null,
            body: {
              title: '自定义加量阈值课',
              notes: '用户微调主段至 25 分钟',
              steps: [
                { id: 'st-1', name: '热身', phase: 'WARMUP', durationSeconds: 600, target: { type: 'RAMP', unit: '%FTP', start: '50', end: '70' } },
                { id: 'st-2', name: '阈值加量', phase: 'WORK', durationSeconds: 1500, target: { type: 'FIXED', unit: 'W', value: '250' } },
                { id: 'st-3', name: '区间稳态', phase: 'WORK', durationSeconds: 600, target: { type: 'RANGE', unit: '%FTP', min: '85', max: '91' } },
                { id: 'st-4', name: '有氧恢复', phase: 'RECOVERY', durationSeconds: 300, target: { type: 'ZONE', from: 1, to: 2 } }
              ]
            },
            durationMs: 3_000_000,
            revision: 4,
            cancelledAt: null,
            activity: null,
            sourceWorkoutId: 'CS-THR-060-V2',
            trainingPlan: {
              enrollmentId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
              planSlug: 'ftp-breakthrough-8w',
              planTitle: 'FTP 持续功率突破',
              tierLabel: '4 练标准版',
              weekIndex: 3,
              totalWeeks: 8,
              slotRole: 'key',
              priorityTag: '核心锚点',
              groupRideReplaceable: false,
              countsAsHardDay: true,
              slotStatus: 'SCHEDULED',
              overrideFlags: ['BODY_EDITED']
            }
          },
          {
            planId: '22222222-2222-4333-8444-555555555552',
            scheduledDay: '2026-12-14',
            scheduledLocalTime: null,
            body: {
              title: '纯手工自建间歇',
              steps: makePlatformSteps()
            },
            durationMs: 3_000_000,
            revision: 1,
            cancelledAt: null,
            activity: null,
            sourceWorkoutId: null,
            trainingPlan: null
          }
        ]
      })
    )

    const svc = new PlannedWorkoutsSyncService({
      userData: root,
      identity,
      fetch: mockFetch as typeof fetch,
      now: () => fixedNow
    })

    const synced = await svc.sync('42')
    expect(synced.items).toHaveLength(2)
    expect(synced.items[0]?.inlineBody?.steps).toHaveLength(4)
    expect(synced.items[0]?.inlineBody?.contentHash).toMatch(/^sha256:[a-f0-9]{64}$/)
    expect(synced.items[1]?.inlineBody?.steps).toHaveLength(3)

    // Fresh offline service resolves executable inline workouts from v2 disk cache
    const offlineSvc = new PlannedWorkoutsSyncService({
      userData: root,
      now: () => fixedNow
    })
    const editedWorkout = offlineSvc.getExecutableInlineWorkout(
      '42',
      plannedInlineWorkoutId('22222222-2222-4333-8444-555555555551'),
      250
    )
    expect(editedWorkout).not.toBeNull()
    expect(editedWorkout?.name).toBe('自定义加量阈值课')
    expect(editedWorkout?.revision).toBe(4)
    expect(editedWorkout?.contentHash).toBe(synced.items[0]?.inlineBody?.contentHash)
    expect(editedWorkout?.steps).toHaveLength(4)
    expect(editedWorkout?.steps[1]?.powerTarget).toEqual({ basis: 'FTP_RATIO', shape: 'STEADY', value: 1 })
    expect(editedWorkout?.steps[2]?.powerTarget).toEqual({ basis: 'FTP_RATIO', shape: 'STEADY', value: 0.88 })
    expect(editedWorkout?.metrics.durationSeconds).toBe(3000)

    const customWorkout = offlineSvc.getExecutableInlineWorkout(
      '42',
      plannedInlineWorkoutId('22222222-2222-4333-8444-555555555552')
    )
    expect(customWorkout?.name).toBe('纯手工自建间歇')
    expect(customWorkout?.steps[2]?.powerTarget).toBeNull()
  })

  it('gracefully loads legacy version: 1 disk cache without throwing or dropping cached items', async () => {
    const fixedNow = new Date(2026, 11, 13, 10, 0, 0)
    const cacheDir = join(root, PLANNED_WORKOUTS_CACHE_DIR)
    await mkdir(cacheDir, { recursive: true })
    await writeFile(
      join(cacheDir, '42.json'),
      JSON.stringify({
        version: 1,
        userId: '42',
        from: '2026-12-13',
        to: '2026-12-19',
        syncedAt: '2026-12-13T01:00:00.000Z',
        items: [
          {
            id: '11111111-2222-4333-8444-555555555555',
            scheduledDate: '2026-12-13',
            title: '甜区巡航 60 分钟',
            workoutId: 'wk_ss_60',
            description: null,
            durationSeconds: 3600,
            trainingLoad: 72,
            status: 'scheduled',
            completedActivityId: null,
            updatedAt: '2026-12-13T01:00:00.000Z'
          }
        ]
      }),
      'utf8'
    )

    const svc = new PlannedWorkoutsSyncService({
      userData: root,
      now: () => fixedNow
    })
    const cached = svc.getCached('42')
    expect(cached).toMatchObject({
      userId: '42',
      from: '2026-12-13',
      to: '2026-12-19',
      source: 'cache',
      stale: false
    })
    expect(cached.items).toHaveLength(1)
    expect(cached.items[0]).toMatchObject({
      id: '11111111-2222-4333-8444-555555555555',
      title: '甜区巡航 60 分钟',
      workoutId: 'wk_ss_60',
      durationSeconds: 3600,
      trainingLoad: 72
    })
  })

  it('maintains backward compatibility for legacy payload fields while prioritizing Platform contract fields', () => {
    const legacy = parsePlannedWorkoutItem({
      id: 'legacy-1',
      scheduledDate: '2026-12-13',
      title: '经典耐力 45 分钟',
      workoutId: 'wk_end_45',
      durationSeconds: 2700,
      trainingLoad: 38,
      status: 'scheduled',
      completedActivityId: null,
      updatedAt: '2026-12-13T01:00:00.000Z'
    })
    expect(legacy).toMatchObject({
      id: 'legacy-1',
      scheduledDate: '2026-12-13',
      title: '经典耐力 45 分钟',
      workoutId: 'wk_end_45',
      durationSeconds: 2700,
      trainingLoad: 38,
      status: 'scheduled'
    })
  })

  it('validates IPC range and isolates by currentUserId via createPlannedWorkoutsIpcHandlers', async () => {
    const getCached = vi.fn((userId: string) => ({
      userId,
      from: '2026-12-13',
      to: '2026-12-26',
      syncedAt: null,
      items: [],
      source: 'empty' as const,
      stale: false
    }))
    const sync = vi.fn(async (userId: string) => ({
      userId,
      from: '2026-12-13',
      to: '2026-12-26',
      syncedAt: '2026-12-13T02:00:00.000Z',
      items: [],
      source: 'cloud' as const,
      stale: false
    }))

    let activeUser: string | null = null
    const ipc = createPlannedWorkoutsIpcHandlers({
      currentUserId: () => activeUser,
      getCached,
      sync
    })

    expect(ipc.getCached()).toBeNull()
    expect(await ipc.sync()).toBeNull()

    activeUser = '42'
    expect(ipc.getCached()?.userId).toBe('42')
    await expect(ipc.sync({ from: '2026-12-13', to: '2026-12-26' })).resolves.toMatchObject({ userId: '42', source: 'cloud' })
    await expect(ipc.sync({ badKey: '1' })).rejects.toThrow('INVALID_PLANNED_WORKOUTS_RANGE')
  })

  it('parses real Platform /platform/api/v1/main/planned-workouts payload (estimatedLp, durationMs, steps, cancelledAt) and logs diagnostics on failure', async () => {
    const fixedNow = new Date(2026, 11, 22, 10, 0, 0)
    const identity = makeIdentity('7', 'at-7')
    await identity.check()

    const diagnostics: Array<{ code: string; status?: number; origin: string; path: string }> = []
    const realPayloadFetch = vi.fn(async () =>
      Response.json({
        items: [
          {
            planId: 'plan-1223',
            scheduledDay: '2026-12-23',
            body: { title: '阈值', steps: makePlatformSteps() },
            durationMs: 3_600_000,
            estimatedLp: 33,
            sourceWorkoutId: 'CS-THR-060',
            cancelledAt: null,
            activity: null
          },
          {
            planId: 'plan-1226',
            scheduledDay: '2026-12-26',
            body: { title: '3h台子!', steps: makePlatformSteps() },
            durationMs: 11_400_000,
            plannedLoad: 71,
            sourceWorkoutId: null,
            cancelledAt: null,
            activity: null
          },
          {
            planId: 'plan-1227',
            scheduledDay: '2026-12-27',
            body: { title: '1h Z2', steps: makePlatformSteps() },
            durationMs: 3_600_000,
            load: 24,
            cancelledAt: null,
            activity: { activityId: '888' }
          }
        ]
      })
    )

    const svc = new PlannedWorkoutsSyncService({
      userData: root,
      identity,
      apiOrigin: 'https://example.invalid',
      fetch: realPayloadFetch as typeof fetch,
      now: () => fixedNow,
      onDiagnostic: ev => diagnostics.push(ev)
    })

    const synced = await svc.sync('7')
    expect(synced.source).toBe('cloud')
    expect(synced.stale).toBe(false)
    expect(synced.items).toHaveLength(3)
    expect(synced.items[0]).toMatchObject({
      id: 'plan-1223',
      scheduledDate: '2026-12-23',
      title: '阈值',
      durationSeconds: 3600,
      trainingLoad: 33,
      workoutId: 'CS-THR-060',
      completedActivityId: null
    })
    expect(synced.items[1]).toMatchObject({
      id: 'plan-1226',
      scheduledDate: '2026-12-26',
      title: '3h台子!',
      durationSeconds: 11_400,
      trainingLoad: 71
    })
    expect(synced.items[2]).toMatchObject({
      id: 'plan-1227',
      scheduledDate: '2026-12-27',
      title: '1h Z2',
      trainingLoad: 24,
      status: 'completed',
      completedActivityId: '888'
    })
    expect(diagnostics).toHaveLength(0)

    // Structured diagnostic callback fires on HTTP 503 without throwing or wiping cache
    const failingSvc = new PlannedWorkoutsSyncService({
      userData: root,
      identity,
      apiOrigin: 'https://example.invalid',
      fetch: vi.fn(async () => new Response('err', { status: 503 })) as typeof fetch,
      now: () => fixedNow,
      onDiagnostic: ev => diagnostics.push(ev)
    })
    const degraded = await failingSvc.sync('7')
    expect(degraded.source).toBe('cache')
    expect(degraded.stale).toBe(true)
    expect(degraded.items).toHaveLength(3)
    expect(diagnostics).toEqual([
      expect.objectContaining({
        code: 'HTTP_ERROR',
        status: 503,
        origin: 'https://example.invalid',
        path: '/platform/api/v1/main/planned-workouts'
      })
    ])
  })
})

it('discards the schedule when the owner logs out while a response is in flight', async () => {
  const identity = makeIdentity()
  await identity.check()
  const pending = deferred<Response>()
  const started = deferred<void>()
  const service = new PlannedWorkoutsSyncService({ userData: root, identity,
    fetch: async () => { started.resolve(); return pending.promise } })
  const sync = service.sync('42')
  await started.promise
  await identity.logout()
  pending.resolve(Response.json({ items: [] }))
  await expect(sync).rejects.toThrow('IDENTITY_CHANGED')
  expect(service.getCached('42').source).toBe('empty')
})
