import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { HomeHeroArtPreference, PlannedWorkoutItem } from '../../../../shared/contracts'
import { buildInlineCatalogWorkout } from '../../../../shared/plannedWorkoutInline'
import { BRAND_ASSETS } from '../../assets/design-v2/sceneVisualRegistry'
import { toCatalogWorkoutView, type CatalogWorkout } from '../../workoutCatalog'
import { NativeHomePage } from './NativeHomePage'
import {
  buildSevenDaySchedule,
  formatNextPlanPreviewLine,
  formatPlanWeekdayLabel,
  normalizeHomeHeroArt,
  resolveHomeSlotBadge,
  selectNextUpcomingTrainingPlanWorkout,
  selectTodayPlannedWorkout,
  selectTodayPlannedWorkouts
} from './workbenchTypes'

const FORBIDDEN_USER_COPY_RE = /\b(?:Z[1-7]|SST|LOAD|负荷|CycleKit|SP-0\d|Golden\s+Standard|Training\s+Stress\s+Score)\b|黄金标准|阻力档|虚拟赛道/i

function makeAccount(ftpWatts = 250, options: { signedIn?: boolean; homeHeroArt?: HomeHeroArtPreference } = {}) {
  const signedIn = options.signedIn ?? true
  return {
    identity: signedIn
      ? {
          status: 'ready' as const,
          user: { id: '42', nickname: '测试骑手' },
          epoch: 1,
          authOrigin: 'restored' as const,
          offlineAccountHint: null
        }
      : {
          status: 'signed-out' as const,
          user: null,
          epoch: 1,
          authOrigin: null,
          offlineAccountHint: null
        },
    scope: signedIn ? 'user:42' : 'guest',
    profile: {
      status: signedIn ? ('ready' as const) : ('unauthenticated' as const),
      source: signedIn ? ('cloud' as const) : null,
      stale: false,
      athlete: null,
      effectiveCloudFtpWatts: signedIn ? ftpWatts : null,
      effectiveWeightKg: 68,
      ftpOutOfRange: false,
      error: null
    },
    preferences: { manualFtpWatts: null, homeHeroArt: options.homeHeroArt },
    updatePreferences: vi.fn(),
    reloadIdentity: vi.fn()
  } as never
}

function makeCatalogWorkout(id = 'CS-THR-060-V2', name = '乳酸阈值 V2'): CatalogWorkout {
  return toCatalogWorkoutView({
    schemaVersion: 1,
    id,
    revision: 1,
    contentHash: 'sha256:' + 'a'.repeat(64),
    name,
    keyStructure: '2×15 分钟阈值巡航',
    description: '稳定提升持续输出能力',
    classification: { workoutFocus: ['THRESHOLD'], kind: 'TRAINING', catalogRank: 10 },
    provenance: { source: 'CLOUD_OFFICIAL', sourceId: id, author: 'CycleStop' },
    executionDefaults: { baselineFtpWatts: 250, intensityPercent: 100, controlMode: 'ERG' },
    metrics: { durationSeconds: 3600, stepCount: 3, trainingLoad: 64, intensityFactor: 0.8 },
    steps: [
      { id: 'w1', name: '热身', phase: 'WARMUP', durationSeconds: 600, powerTarget: { basis: 'FTP_RATIO', shape: 'RAMP', start: 0.5, end: 0.7 }, cadenceTarget: null, controlModePreset: 'ERG', cues: [] },
      { id: 'w2', name: '阈值主段', phase: 'WORK', durationSeconds: 2400, powerTarget: { basis: 'FTP_RATIO', shape: 'STEADY', value: 0.96 }, cadenceTarget: null, controlModePreset: 'ERG', cues: [] },
      { id: 'w3', name: '冷身', phase: 'COOLDOWN', durationSeconds: 600, powerTarget: { basis: 'FTP_RATIO', shape: 'STEADY', value: 0.55 }, cadenceTarget: null, controlModePreset: 'ERG', cues: [] }
    ]
  })
}

function renderHome(overrides: Partial<Parameters<typeof NativeHomePage>[0]> = {}) {
  return renderToStaticMarkup(
    createElement(NativeHomePage, {
      account: makeAccount(),
      online: true,
      isActivityActive: false,
      localHistory: [],
      pendingUploadCount: 0,
      planRefreshToken: 0,
      onResumeActivity: vi.fn(),
      onOpenWorkoutDrawer: vi.fn(),
      onNavigateTab: vi.fn(),
      onNavigateCourse: vi.fn(),
      todayKey: '2026-12-15', // Tuesday
      ...overrides
    })
  )
}

describe('NativeHomePage Tier A 6-Channel Today Hub (Batch D2)', () => {
  it('displays training plan week progress, single slot capsule, official thumbnail, Chinese 负荷 prefix, and strict 3-button hub', () => {
    const todayItem: PlannedWorkoutItem = {
      id: '11111111-2222-4333-8444-555555555551',
      scheduledDate: '2026-12-15',
      title: '乳酸阈值 V2',
      workoutId: 'CS-THR-060-V2',
      description: null,
      durationSeconds: 3600,
      trainingLoad: 64,
      status: 'scheduled',
      completedActivityId: null,
      updatedAt: null,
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
      }
    }

    const html = renderHome({
      initialPlannedItems: [todayItem],
      initialMatchedWorkout: makeCatalogWorkout()
    })

    expect(html).toContain('FTP 持续功率突破 · 第 3/8 周')
    expect(html).toContain('核心锚点')
    expect(html).toContain('乳酸阈值 V2')
    expect(html).toContain('负荷 64')
    expect(html).toContain('基准 FTP 250 W')
    expect(html).toContain('workout-thumbnail')
    expect(html).toContain('全部课程')
    expect(html).toContain('开始骑行')
    expect(html).toContain('赛段探索')
    expect(html).toContain('再次重温')
    expect(html).toContain('data-testid="today-week-strip"')
    expect(html).toContain('data-date="2026-12-15"')
    expect(html).toContain('data-date="2026-12-21"')
    expect(html).not.toMatch(FORBIDDEN_USER_COPY_RE)
  })

  it('renders same-day multi-workout 1:1 horizontal deck track without rebuilding DOM and lists all slides with pagination dots', () => {
    const morningItem: PlannedWorkoutItem = {
      id: 'multi-1',
      scheduledDate: '2026-12-15',
      scheduledLocalTime: '07:30',
      title: '阈值巡航 2×15',
      workoutId: 'CS-THR-060-V2',
      description: null,
      durationSeconds: 3900,
      trainingLoad: 74,
      status: 'scheduled',
      completedActivityId: null,
      updatedAt: null
    }
    const eveningItem: PlannedWorkoutItem = {
      id: 'multi-2',
      scheduledDate: '2026-12-15',
      scheduledLocalTime: '20:00',
      title: '晚间轻踩排酸',
      workoutId: 'CS-REC-035-V1',
      description: null,
      durationSeconds: 2100,
      trainingLoad: 28,
      status: 'scheduled',
      completedActivityId: null,
      updatedAt: null
    }

    expect(selectTodayPlannedWorkouts([morningItem, eveningItem], '2026-12-15')).toHaveLength(2)
    const week = buildSevenDaySchedule([morningItem, eveningItem], '2026-12-15')
    expect(week).toHaveLength(7)
    expect(week[0]?.totalLoad).toBe(102)
    expect(week[0]?.loadText).toBe('负荷 102')

    const html = renderHome({
      initialPlannedItems: [morningItem, eveningItem],
      initialMatchedWorkout: makeCatalogWorkout('CS-THR-060-V2', '阈值巡航 2×15')
    })

    expect(html).toContain('data-scenario="multi-workout"')
    expect(html).toContain('data-testid="today-deck-track"')
    expect(html).toContain('data-testid="today-slide-0"')
    expect(html).toContain('data-testid="today-slide-1"')
    expect(html).toContain('data-testid="today-deck-dot-0"')
    expect(html).toContain('data-testid="today-deck-dot-1"')
    expect(html).toContain('阈值巡航 2×15')
    expect(html).toContain('晚间轻踩排酸')
    expect(html).toContain('负荷 28')
    expect(html).not.toMatch(FORBIDDEN_USER_COPY_RE)
  })

  it('supports all 3 studio hero background preferences from SettingsModal (studio-v2 default, dawn-road, studio-classic)', () => {
    const defaultHtml = renderHome({ account: makeAccount(250, { homeHeroArt: 'studio-v2' }) })
    expect(defaultHtml).toContain('data-hero="studio-v2"')
    expect(defaultHtml).toContain(BRAND_ASSETS.homeStudioV2Hero)

    const dawnHtml = renderHome({ account: makeAccount(250, { homeHeroArt: 'dawn-road' }) })
    expect(dawnHtml).toContain('data-hero="dawn-road"')
    expect(dawnHtml).toContain(BRAND_ASSETS.homeDawnRoadHero)

    const classicHtml = renderHome({ account: makeAccount(250, { homeHeroArt: 'studio-classic' }) })
    expect(classicHtml).toContain('data-hero="studio-classic"')
    expect(classicHtml).toContain(BRAND_ASSETS.homeStudioHero)
  })

  it('stays backward compatible for manual non-plan today workout with 今日排课 eyebrow and no slot capsule', () => {
    const manualItem: PlannedWorkoutItem = {
      id: '11111111-2222-4333-8444-555555555552',
      scheduledDate: '2026-12-15',
      title: '自选甜区巡航',
      workoutId: 'CS-SS-060-V1',
      description: null,
      durationSeconds: 3600,
      trainingLoad: 62,
      status: 'scheduled',
      completedActivityId: null,
      updatedAt: null
    }

    const html = renderHome({
      initialPlannedItems: [manualItem],
      initialMatchedWorkout: makeCatalogWorkout('CS-SS-060-V1', '自选甜区巡航')
    })

    expect(html).toContain('今日排课')
    expect(html).toContain('自选甜区巡航')
    expect(html).not.toContain('data-testid="home-plan-slot-pill"')
    expect(html).toContain('开始骑行')
    expect(html).not.toMatch(FORBIDDEN_USER_COPY_RE)
  })

  it('renders BODY_EDITED or custom workout safely via inlineBody without crashing when sourceWorkoutId is null', () => {
    const editedItem: PlannedWorkoutItem = {
      id: '11111111-2222-4333-8444-555555555553',
      scheduledDate: '2026-12-15',
      title: '微调阈值课表',
      workoutId: null,
      description: '云端自定义步骤',
      durationSeconds: 2700,
      trainingLoad: 51,
      status: 'scheduled',
      completedActivityId: null,
      updatedAt: null,
      revision: 2,
      trainingPlan: {
        enrollmentId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
        planSlug: 'ftp-breakthrough-8w',
        planTitle: 'FTP 持续功率突破',
        tierLabel: '4 练标准版',
        weekIndex: 4,
        totalWeeks: 8,
        slotRole: 'test',
        priorityTag: '基线测试',
        groupRideReplaceable: false,
        countsAsHardDay: true,
        slotStatus: 'SCHEDULED',
        overrideFlags: ['BODY_EDITED']
      },
      inlineBody: {
        title: '微调阈值课表',
        notes: '云端自定义步骤',
        contentHash: 'sha256:' + 'b'.repeat(64),
        steps: [
          { id: 's1', name: '热身', phase: 'WARMUP', durationSeconds: 600, target: { type: 'RAMP', unit: '%FTP', start: '50', end: '70' } },
          { id: 's2', name: '主段', phase: 'WORK', durationSeconds: 1800, target: { type: 'FIXED', unit: '%FTP', value: '95' } },
          { id: 's3', name: '冷身', phase: 'COOLDOWN', durationSeconds: 300, target: { type: 'FREE' } }
        ]
      }
    }

    const built = buildInlineCatalogWorkout(editedItem, 250)
    expect(built).not.toBeNull()
    expect(built?.id).toBe(`planned:${editedItem.id}`)

    const html = renderHome({
      initialPlannedItems: [editedItem],
      initialMatchedWorkout: null
    })

    expect(html).toContain('FTP 持续功率突破 · 第 4/8 周')
    expect(html).toContain('基线测试')
    expect(html).toContain('微调阈值课表')
    expect(html).toContain('负荷 51')
    expect(html).toContain('workout-thumbnail')
    expect(html).toContain('开始骑行')
    expect(html).not.toMatch(FORBIDDEN_USER_COPY_RE)
  })

  it('shows 今日已换户外团骑 state for REPLACED_GROUP_RIDE', () => {
    const groupRideItem: PlannedWorkoutItem = {
      id: '11111111-2222-4333-8444-555555555554',
      scheduledDate: '2026-12-15',
      title: '周末长距离耐力',
      workoutId: null,
      description: null,
      durationSeconds: 7200,
      trainingLoad: null,
      status: 'replaced_group_ride',
      completedActivityId: null,
      updatedAt: null,
      trainingPlan: {
        enrollmentId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
        planSlug: 'gran-fondo-12w',
        planTitle: '长距离备赛计划',
        tierLabel: '4 练标准版',
        weekIndex: 5,
        totalWeeks: 12,
        slotRole: 'endurance',
        priorityTag: '常规课',
        groupRideReplaceable: true,
        countsAsHardDay: false,
        slotStatus: 'REPLACED_GROUP_RIDE',
        overrideFlags: ['GROUP_RIDE_REPLACED']
      }
    }

    const html = renderHome({ initialPlannedItems: [groupRideItem] })

    expect(html).toContain('长距离备赛计划 · 第 5/12 周')
    expect(html).toContain('今日已换户外团骑')
    expect(html).toContain('开始骑行')
    expect(html).not.toMatch(FORBIDDEN_USER_COPY_RE)
  })

  it('shows 今日休息 with single-line next planned workout preview on rest days and 7-day strip entries', () => {
    const upcomingItem: PlannedWorkoutItem = {
      id: '11111111-2222-4333-8444-555555555555',
      scheduledDate: '2026-12-17', // Thursday (today is Tuesday 2026-12-15)
      title: '乳酸阈值 V2',
      workoutId: 'CS-THR-060-V2',
      description: null,
      durationSeconds: 3600,
      trainingLoad: 64,
      status: 'scheduled',
      completedActivityId: null,
      updatedAt: null,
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
        overrideFlags: []
      }
    }

    expect(selectTodayPlannedWorkout([upcomingItem], '2026-12-15')).toBeNull()
    expect(selectNextUpcomingTrainingPlanWorkout([upcomingItem], '2026-12-15')?.id).toBe(upcomingItem.id)
    expect(formatPlanWeekdayLabel('2026-12-17', '2026-12-15')).toBe('周四')
    expect(formatNextPlanPreviewLine(upcomingItem, '2026-12-15')).toBe('下一堂：周四 · 乳酸阈值 V2（60 分钟）')

    const html = renderHome({ initialPlannedItems: [upcomingItem] })

    expect(html).toContain('data-scenario="rest"')
    expect(html).toContain('FTP 持续功率突破 · 第 3/8 周')
    expect(html).toContain('今日休息')
    expect(html).toContain('下一堂：周四 · 乳酸阈值 V2（60 分钟）')
    expect(html).toContain('负荷 0')
    expect(html).toContain('负荷 64')
    expect(html).not.toMatch(FORBIDDEN_USER_COPY_RE)
  })

  it('shows 今日计划课已完成 ✓ with pending upload pill when completed today', () => {
    const completedItem: PlannedWorkoutItem = {
      id: '11111111-2222-4333-8444-555555555556',
      scheduledDate: '2026-12-15',
      title: '有氧基础 V3',
      workoutId: 'CS-END-060-V3',
      description: null,
      durationSeconds: 3600,
      trainingLoad: 45,
      status: 'completed',
      completedActivityId: '987654321',
      updatedAt: null,
      trainingPlan: {
        enrollmentId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
        planSlug: 'ftp-breakthrough-8w',
        planTitle: 'FTP 持续功率突破',
        tierLabel: '4 练标准版',
        weekIndex: 3,
        totalWeeks: 8,
        slotRole: 'endurance',
        priorityTag: '常规课',
        groupRideReplaceable: true,
        countsAsHardDay: false,
        slotStatus: 'SCHEDULED',
        overrideFlags: []
      }
    }

    expect(resolveHomeSlotBadge(completedItem)).toEqual({ label: '可换团骑', tone: 'warm' })

    const html = renderHome({
      initialPlannedItems: [completedItem],
      initialMatchedWorkout: makeCatalogWorkout('CS-END-060-V3', '有氧基础 V3'),
      pendingUploadCount: 2,
      onOpenLocalHistory: vi.fn()
    })

    expect(html).toContain('data-scenario="completed"')
    expect(html).toContain('FTP 持续功率突破 · 第 3/8 周')
    expect(html).toContain('今日计划课已完成 ✓')
    expect(html).toContain('2 条本地记录待上传')
    expect(html).toContain('有氧基础 V3')
    expect(html).not.toMatch(FORBIDDEN_USER_COPY_RE)
  })

  it('covers offline and signed-out guest scenarios cleanly while keeping 3-button hub usable', () => {
    const offlineHtml = renderHome({ online: false })
    expect(offlineHtml).toContain('data-scenario="offline"')
    expect(offlineHtml).toContain('data-testid="today-offline-pill"')
    expect(offlineHtml).toContain('离线模式 · 本地课表就绪')
    expect(offlineHtml).toContain('开始骑行')
    expect(offlineHtml).toContain('赛段探索')
    expect(offlineHtml).toContain('再次重温')
    expect(offlineHtml).not.toMatch(FORBIDDEN_USER_COPY_RE)

    const guestHtml = renderHome({
      account: makeAccount(250, { signedIn: false }),
      onRequestLogin: vi.fn()
    })
    expect(guestHtml).toContain('data-scenario="guest"')
    expect(guestHtml).toContain('data-testid="today-guest-pill"')
    expect(guestHtml).toContain('data-testid="today-inline-login-btn"')
    expect(guestHtml).not.toContain('Assistant')
    expect(guestHtml).not.toMatch(FORBIDDEN_USER_COPY_RE)
  })

  it('uses only --cs-* CSS tokens defined in designV2Tokens.css across NativeHomePage.tsx and shell6ch.css', () => {
    const tokensCss = readFileSync(new URL('../../styles/designV2Tokens.css', import.meta.url), 'utf8')
    const homeTsx = readFileSync(new URL('./NativeHomePage.tsx', import.meta.url), 'utf8')
    const shell6chCss = readFileSync(new URL('./shell6ch.css', import.meta.url), 'utf8')

    const definedTokens = new Set<string>()
    for (const match of tokensCss.matchAll(/(--cs-[a-z0-9-]+)\s*:/g)) {
      definedTokens.add(match[1]!)
    }

    const referencedTokens = new Set<string>()
    for (const src of [homeTsx, shell6chCss]) {
      for (const match of src.matchAll(/var\((--cs-[a-z0-9-]+)\)/g)) {
        referencedTokens.add(match[1]!)
      }
    }

    expect(referencedTokens.size).toBeGreaterThan(0)
    const undefinedTokens = [...referencedTokens].filter(token => !definedTokens.has(token))
    expect(undefinedTokens).toEqual([])
  })

  it('migrates legacy studio hero art preference to studio-v2 while preserving explicit studio-classic and dawn-road', () => {
    expect(normalizeHomeHeroArt('studio')).toBe('studio-v2')
    expect(normalizeHomeHeroArt(undefined)).toBe('studio-v2')
    expect(normalizeHomeHeroArt('studio-v2')).toBe('studio-v2')
    expect(normalizeHomeHeroArt('studio-classic')).toBe('studio-classic')
    expect(normalizeHomeHeroArt('dawn-road')).toBe('dawn-road')
  })
})
