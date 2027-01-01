import {
  ALPINE_LAKESIDE_ROUTE_IDENTITY,
  MAX_ROOM_MEMBERS,
  SQUAD_ROOM_CODE_PATTERN,
  type SquadRoomPhase
} from '../../../../shared/squadContracts'
import type {
  CatalogSegment,
  ClimbCategory
} from '../../../../shared/segmentContracts'
import type {
  EmbeddedWebApi,
  EmbeddedWebTab,
  FeedbackCategory,
  HomeHeroArtPreference,
  PlannedWorkoutItem
} from '../../../../shared/contracts'
import { ASSISTANT_CLIENT_ENABLED } from '../../../../shared/featureFlags'
import type { LaoshanWeatherId, LongjingWeatherId, SayramSeason } from '../../../../shared/sceneWeather'
import type { CatalogWorkout } from '../../workoutCatalog'
import {
  resolveSceneVisualId,
  SCENE_BADGE_MAP,
  type SceneBadgeId,
  type SceneVisualId
} from '../../assets/design-v2/sceneVisualRegistry'

export type PrimaryChannelId =
  | 'today'
  | 'courses'
  | 'segments'
  | 'calendar'
  | 'activities'
  | 'performance'

export type WorkbenchTab =
  | PrimaryChannelId
  | 'me'
  | 'home'
  | 'course'
  | 'training'
  | 'assistant'

export type CourseSubTab = 'workouts' | 'segments' | 'medals'
export type HomeHeroArt = HomeHeroArtPreference | 'studio' | 'outdoor'

export function normalizeHomeHeroArt(value: unknown): HomeHeroArtPreference {
  if (value === 'studio-v2' || value === 'dawn-road' || value === 'studio-classic') return value
  if (value === 'outdoor') return 'dawn-road'
  if (value === 'studio') return 'studio-v2'
  return 'studio-v2'
}

export type ShellChannelItem = {
  readonly id: PrimaryChannelId
  readonly label: string
  readonly group: 'ride' | 'train'
  readonly embedded: boolean
}

export const SHELL_CHANNELS: ReadonlyArray<ShellChannelItem> = [
  { id: 'today', label: '今日', group: 'ride', embedded: false },
  { id: 'courses', label: '课程', group: 'ride', embedded: false },
  { id: 'segments', label: '赛段', group: 'ride', embedded: false },
  { id: 'calendar', label: '日历', group: 'train', embedded: true },
  { id: 'activities', label: '活动', group: 'train', embedded: true },
  { id: 'performance', label: '功率', group: 'train', embedded: true }
]

export const WORKBENCH_TABS: ReadonlyArray<{
  id: PrimaryChannelId
  label: string
  embedded: boolean
}> = SHELL_CHANNELS

export type MeSubpageRouteKey = 'data-sources' | 'billing' | 'tokens' | 'basic'

export const ME_SUBPAGE_ROUTES: Readonly<
  Record<MeSubpageRouteKey, { title: string; subtitle: string; path: string }>
> = {
  'data-sources': {
    title: '数据源与同步',
    subtitle: 'Garmin Connect · Intervals.icu · Strava',
    path: '/me/data-sources'
  },
  billing: {
    title: '会员与账单',
    subtitle: '当前权益 · 套餐升级 · 兑换码与订单',
    path: '/me/billing'
  },
  tokens: {
    title: '访问令牌与 MCP',
    subtitle: 'Remote MCP · CLI · OpenAPI 令牌管理',
    path: '/me/tokens'
  },
  basic: {
    title: '账号安全与数据主权',
    subtitle: '登录身份 · 修改密码 · JSON 导出 · 注销账号',
    path: '/me/basic'
  }
}

export function resolveMeSubpageMeta(subPath?: string): { title: string; path: string } {
  const clean = (subPath ?? '/me/data-sources').split('?')[0]
  for (const item of Object.values(ME_SUBPAGE_ROUTES)) {
    if (clean === item.path || clean.startsWith(`${item.path}/`)) {
      return { title: item.title, path: item.path }
    }
  }
  return { title: '云端与账户', path: clean || '/me/data-sources' }
}

export const LAUNCH_DRAWER_WIDTH_PX = 420
export const MAX_SOLO_PACERS = MAX_ROOM_MEMBERS - 1
export const LEFT_RAIL_WIDTH_PX = 54
export const TOP_CHROME_HEIGHT_PX = 32
export const TOPBAR_HEIGHT_PX = TOP_CHROME_HEIGHT_PX
export const MAC_TRAFFIC_LIGHT_RESERVE_PX = 78
export const WIN_CONTROLS_RESERVE_PX = 146

export type LaunchModalMode = 'solo' | 'squad'

export type SquadJoinTarget = {
  roomCode: string
  routeId: string
  routeRevision: number
  contentHash: string
  memberCount: number
  maxMembers: number
  roomPhase: SquadRoomPhase
  hostDisplayName: string
  pacerCount: number
  sceneAtmosphereId?: string | null
}

export type LocalPacerCardItem = {
  id: string
  targetWkg: number
}

export type LocalPacerSelection = {
  pacers: LocalPacerCardItem[]
}

export type LaunchModalTarget =
  | {
      kind: 'workout'
      workout: CatalogWorkout
      chainWorkouts?: CatalogWorkout[]
      plannedWorkoutId?: string
      initialSceneId?: string
      initialTab?: LaunchModalMode
      autoFocusRoomCode?: boolean
      squadJoin?: SquadJoinTarget
    }
  | {
      kind: 'segment'
      sceneId: SceneVisualId
      initialSegmentId?: string
      initialAtmosphereId?: string | null
      initialTab?: LaunchModalMode
      autoFocusRoomCode?: boolean
      squadJoin?: SquadJoinTarget
    }
  | {
      kind: 'squad_join'
      initialTab?: 'squad'
      autoFocusRoomCode?: boolean
    }

export type LaunchDrawerTarget = LaunchModalTarget

export type SquadLaunchConfig =
  | {
      kind: 'segment_sim'
      segment: CatalogSegment
      pairedSegment: CatalogSegment | null
      ftp: number
      ftpSource: import('../../../../shared/effectiveFtp').FtpSource
      difficulty: number
      laoshanSummer?: LaoshanWeatherId
      longjingSpring?: LongjingWeatherId
      sayramSeason?: SayramSeason
    }
  | {
      kind: 'workout'
      workout: CatalogWorkout
      plannedWorkoutId?: string
      ftp: number
      ftpSource: import('../../../../shared/effectiveFtp').FtpSource
      intensity: number
      mode: 'ERG' | 'FREE_RIDE'
      sceneSegment: CatalogSegment | null
      pairedSceneSegment: CatalogSegment | null
      laoshanSummer?: LaoshanWeatherId
      longjingSpring?: LongjingWeatherId
      sayramSeason?: SayramSeason
    }

export type PendingLaunchRequest =
  | { kind: 'workout'; title: string; sceneLabel: string; onContinue: () => void }
  | { kind: 'segment'; title: string; sceneLabel: string; onContinue: () => void }

export function normalizeWorkbenchTab(tab: WorkbenchTab): PrimaryChannelId | 'me' | 'assistant' {
  if (tab === 'home') return 'today'
  if (tab === 'course') return 'courses'
  if (tab === 'training') return 'calendar'
  if (!ASSISTANT_CLIENT_ENABLED && tab === 'assistant') return 'today'
  return tab
}

export function isEmbeddedWorkbenchTab(tab: WorkbenchTab): tab is EmbeddedWebTab {
  return (
    tab === 'calendar' ||
    tab === 'activities' ||
    tab === 'performance' ||
    tab === 'me' ||
    tab === 'training' ||
    (ASSISTANT_CLIENT_ENABLED && tab === 'assistant')
  )
}

export function getEmbeddedWebApi(): EmbeddedWebApi | undefined {
  if (typeof window === 'undefined') return undefined
  return window.cyclekitApi?.embeddedWeb ?? window.cycleStopDesktop?.embeddedWeb
}

export function resolveWorkbenchChromeLayout(platform: string, showActivity: boolean) {
  return {
    topChromeHeightPx: TOP_CHROME_HEIGHT_PX,
    leftRailWidthPx: LEFT_RAIL_WIDTH_PX,
    topbarHeightPx: TOPBAR_HEIGHT_PX,
    brandInsetLeftPx: platform === 'darwin' ? MAC_TRAFFIC_LIGHT_RESERVE_PX : 0,
    windowControlsInsetRightPx: platform === 'win32' ? WIN_CONTROLS_RESERVE_PX : 0,
    minViewportWidthPx: showActivity ? undefined : 1080
  }
}

export type FeedbackModalPreset = {
  category?: FeedbackCategory
  summary?: string
  description?: string
}

export function resolveEmbeddedOverlayOcclusion(flags: {
  topSheetOpen?: boolean
  avatarSheetOpen?: boolean
  devicePopoverOpen?: boolean
  accountMenuOpen?: boolean
  settingsOpen?: boolean
  historyModalOpen?: boolean
  sceneDebugOpen?: boolean
  launchModalOpen?: boolean
  stagingRoomOpen?: boolean
  countdownOverlayOpen?: boolean
  confirmExitDialogOpen?: boolean
  squadJoinModalOpen?: boolean
  riderGarageOpen?: boolean
  nicknameModalOpen?: boolean
  feedbackModalOpen?: boolean
  medalsSheetOpen?: boolean
  aboutCreditsOpen?: boolean
}): boolean {
  return Boolean(
    flags.topSheetOpen ||
    flags.avatarSheetOpen ||
    flags.devicePopoverOpen ||
    flags.accountMenuOpen ||
    flags.settingsOpen ||
    flags.historyModalOpen ||
    flags.sceneDebugOpen ||
    flags.launchModalOpen ||
    flags.stagingRoomOpen ||
    flags.countdownOverlayOpen ||
    flags.confirmExitDialogOpen ||
    flags.squadJoinModalOpen ||
    flags.riderGarageOpen ||
    flags.nicknameModalOpen ||
    flags.feedbackModalOpen ||
    flags.medalsSheetOpen ||
    flags.aboutCreditsOpen
  )
}

export function normalizeSquadRoomCode(raw: string): string {
  return raw.replace(/\D+/g, '').slice(0, 6)
}

export function formatSquadRoomCode(code: string): string {
  const digits = normalizeSquadRoomCode(code)
  if (digits.length <= 3) return digits
  return `${digits.slice(0, 3)} ${digits.slice(3)}`
}

export function isValidSquadRoomCode(code: string): boolean {
  return SQUAD_ROOM_CODE_PATTERN.test(code)
}

export type ResolvedSquadRoute =
  | { kind: 'alpine-lakeside'; label: string; segment: null; sceneId: null }
  | { kind: 'segment'; label: string; segment: CatalogSegment; sceneId: SceneVisualId }

export function resolveSquadRouteMatch(
  routeId: string,
  contentHash: string,
  segments: readonly CatalogSegment[]
): ResolvedSquadRoute | null {
  if (
    routeId === ALPINE_LAKESIDE_ROUTE_IDENTITY.routeId &&
    contentHash === ALPINE_LAKESIDE_ROUTE_IDENTITY.contentHash
  ) {
    return {
      kind: 'alpine-lakeside',
      label: '默认沿湖公路',
      segment: null,
      sceneId: null
    }
  }
  const matched = segments.find(seg => seg.id === routeId && seg.contentHash === contentHash)
  if (!matched) return null
  return {
    kind: 'segment',
    label: matched.name,
    segment: matched,
    sceneId: resolveSceneVisualId(matched.worldBinding?.worldId ?? matched.id)
  }
}

export function buildSquadJoinTarget(inspected: {
  roomCode: string
  routeId: string
  routeRevision: number
  contentHash: string
  memberCount: number
  maxMembers?: number
  roomPhase?: SquadRoomPhase
  hostDisplayName?: string
  pacerCount?: number
}): SquadJoinTarget {
  return {
    roomCode: inspected.roomCode,
    routeId: inspected.routeId,
    routeRevision: inspected.routeRevision,
    contentHash: inspected.contentHash,
    memberCount: inspected.memberCount,
    maxMembers: inspected.maxMembers ?? MAX_ROOM_MEMBERS,
    roomPhase: inspected.roomPhase ?? 'staging',
    hostDisplayName: inspected.hostDisplayName ?? '',
    pacerCount: inspected.pacerCount ?? 0
  }
}

export function resolveEmbeddedRightInset(params: {
  activeTab: WorkbenchTab
  drawerOpen: boolean
  showActivity: boolean
  showResult: boolean
  introOpen?: boolean
}): number {
  if (params.showActivity || params.showResult || params.introOpen) return 0
  if (!isEmbeddedWorkbenchTab(params.activeTab)) return 0
  return params.drawerOpen ? LAUNCH_DRAWER_WIDTH_PX : 0
}

export interface SceneGroup {
  sceneId: SceneBadgeId
  fullName: string
  region: string
  biome: string
  tagline: string
  isFree: boolean
  isLoop: boolean
  terrain: 'climb' | 'rolling'
  climbCategory: ClimbCategory
  segments: CatalogSegment[]
  defaultSegment: CatalogSegment
}

export const SCENE_ORDER: readonly SceneBadgeId[] = [
  'longjing',
  'dalusi',
  'qiandaohu',
  'tianhuangping',
  'laoshan',
  'jietaisi',
  'miaofengshan',
  'sayram',
  'alpe-dhuez',
  'wuzhishan'
]

export const SCENE_METADATA: Readonly<
  Record<
    SceneBadgeId,
    {
      fullName: string
      region: string
      biome: string
      tagline: string
      isFree: boolean
      isLoop: boolean
      terrain: 'climb' | 'rolling'
    }
  >
> = {
  longjing: {
    fullName: '杭州 · 西湖龙井',
    region: '浙江杭州',
    biome: '江南茶园',
    tagline: '双向连刷经典茶山爬坡 · 永久免费开放',
    isFree: true,
    isLoop: false,
    terrain: 'climb'
  },
  dalusi: {
    fullName: '杭州 · 径山大麓寺',
    region: '浙江余杭',
    biome: '竹海禅道',
    tagline: '莫干山余脉竹海长坡 · 节奏攀爬试金石',
    isFree: false,
    isLoop: false,
    terrain: 'climb'
  },
  qiandaohu: {
    fullName: '杭州 · 千岛湖',
    region: '浙江淳安',
    biome: '湖岛丘陵',
    tagline: '碧水连桥起伏巡航 · 耐力与甜区绝佳伴侣',
    isFree: false,
    isLoop: false,
    terrain: 'rolling'
  },
  tianhuangping: {
    fullName: '安吉 · 天荒坪',
    region: '浙江安吉',
    biome: '华东高山',
    tagline: '十八弯天池长坡 · 华东硬核爬坡标尺',
    isFree: false,
    isLoop: false,
    terrain: 'climb'
  },
  laoshan: {
    fullName: '青岛 · 崂山劈石口',
    region: '山东青岛',
    biome: '山海海岸',
    tagline: '流清河滨海公路直冲劈石口垭口',
    isFree: false,
    isLoop: false,
    terrain: 'climb'
  },
  jietaisi: {
    fullName: '北京 · 戒台寺',
    region: '北京门头沟',
    biome: '京西古刹',
    tagline: '京西经典短陡爬坡 · 阈值拉练必打卡',
    isFree: false,
    isLoop: false,
    terrain: 'climb'
  },
  miaofengshan: {
    fullName: '北京 · 妙峰山',
    region: '北京门头沟',
    biome: '京西长坡',
    tagline: '20 km 牌楼至金顶 · 华北车友朝圣圣地',
    isFree: false,
    isLoop: false,
    terrain: 'climb'
  },
  sayram: {
    fullName: '新疆 · 赛里木湖',
    region: '新疆博州',
    biome: '雪山圣湖',
    tagline: '86.8 km 单向环湖闭环 + 16 km 湖岸精华',
    isFree: false,
    isLoop: true,
    terrain: 'rolling'
  },
  'alpe-dhuez': {
    fullName: "法国 · Alpe d'Huez",
    region: '法国伊泽尔省',
    biome: '阿尔卑斯 HC',
    tagline: '环法 21 弯传奇 HC 级终极爬坡',
    isFree: false,
    isLoop: false,
    terrain: 'climb'
  },
  wuzhishan: {
    fullName: '海南 · 五指山',
    region: '海南五指山',
    biome: '热带雨林',
    tagline: '阿陀岭雨林秘境长坡 · 四季常青海岛拉练',
    isFree: false,
    isLoop: false,
    terrain: 'climb'
  }
}

export function groupSegmentsByScene(segments: CatalogSegment[]): SceneGroup[] {
  const buckets = new Map<SceneBadgeId, CatalogSegment[]>()
  for (const id of SCENE_ORDER) {
    buckets.set(id, [])
  }
  for (const seg of segments) {
    const resolved = resolveSceneVisualId(seg.worldBinding?.worldId ?? seg.id)
    if (resolved !== 'default-loop') {
      buckets.get(resolved)?.push(seg)
    }
  }

  const groups: SceneGroup[] = []
  for (const sceneId of SCENE_ORDER) {
    const list = buckets.get(sceneId) ?? []
    if (list.length === 0) continue
    // Prefer full loop or classic route first
    const sorted = [...list].sort((a, b) => {
      const aFull = a.id.includes('loop-full') || a.id.includes('classic') || a.id === 'csp-synth-short-climb' ? 1 : 0
      const bFull = b.id.includes('loop-full') || b.id.includes('classic') || b.id === 'csp-synth-short-climb' ? 1 : 0
      if (aFull !== bFull) return bFull - aFull
      return b.metrics.distanceMeters - a.metrics.distanceMeters
    })
    const meta = SCENE_METADATA[sceneId]
    const defaultSegment = sorted[0]
    groups.push({
      sceneId,
      fullName: meta.fullName,
      region: defaultSegment.region || meta.region,
      biome: meta.biome,
      tagline: meta.tagline,
      isFree: meta.isFree,
      isLoop: meta.isLoop || sorted.some(s => s.id.includes('loop')),
      terrain: meta.terrain,
      climbCategory: defaultSegment.metrics.climbCategory,
      segments: sorted,
      defaultSegment
    })
  }
  return groups
}

export function localTodayDateKey(now = new Date()): string {
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export function isPlannedItemCompleted(item: PlannedWorkoutItem): boolean {
  return Boolean(item.completedActivityId) || item.status === 'completed'
}

export function isPlannedItemReplacedGroupRide(item: PlannedWorkoutItem): boolean {
  return item.trainingPlan?.slotStatus === 'REPLACED_GROUP_RIDE' || item.status === 'replaced_group_ride'
}

export function selectTodayPlannedWorkouts(
  items: PlannedWorkoutItem[],
  todayKey = localTodayDateKey()
): PlannedWorkoutItem[] {
  if (!items.length) return []
  const todayItems = items.filter(
    item => item.scheduledDate.slice(0, 10) === todayKey && item.trainingPlan?.slotStatus !== 'SKIPPED'
  )
  if (todayItems.length <= 1) return todayItems
  const rank = (item: PlannedWorkoutItem) => {
    const completed = isPlannedItemCompleted(item)
    const replaced = isPlannedItemReplacedGroupRide(item)
    const isPlan = Boolean(item.trainingPlan)
    if (!completed && !replaced && isPlan) return 0
    if (!completed && !replaced) return 1
    if (!completed) return 2
    if (isPlan) return 3
    return 4
  }
  return [...todayItems].sort((a, b) => {
    const diff = rank(a) - rank(b)
    if (diff !== 0) return diff
    return (a.scheduledLocalTime ?? '').localeCompare(b.scheduledLocalTime ?? '')
  })
}

export function selectTodayPlannedWorkout(
  items: PlannedWorkoutItem[],
  todayKey = localTodayDateKey()
): PlannedWorkoutItem | null {
  return selectTodayPlannedWorkouts(items, todayKey)[0] ?? null
}

export type SevenDayScheduleState = 'workout' | 'completed' | 'rest' | 'empty'

export type SevenDayScheduleEntry = {
  dateKey: string
  dateLabel: string
  weekdayShort: string
  fullDateLabel: string
  isToday: boolean
  state: SevenDayScheduleState
  items: PlannedWorkoutItem[]
  primaryItem: PlannedWorkoutItem | null
  totalLoad: number
  title: string
  loadText: string
}

const ZH_WEEKDAYS_SHORT = ['日', '一', '二', '三', '四', '五', '六'] as const

function formatUtcYmd(ms: number): string {
  const dt = new Date(ms)
  const y = dt.getUTCFullYear()
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0')
  const d = String(dt.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export function buildSevenDaySchedule(
  items: PlannedWorkoutItem[],
  todayKey = localTodayDateKey()
): SevenDayScheduleEntry[] {
  const baseMs = parseYmdUtcMs(todayKey) ?? Date.UTC(new Date().getFullYear(), new Date().getMonth(), new Date().getDate())
  const hasAnyPlanEnrollment = items.some(item => Boolean(item.trainingPlan))
  const byDate = new Map<string, PlannedWorkoutItem[]>()
  for (const item of items) {
    if (item.trainingPlan?.slotStatus === 'SKIPPED') continue
    const key = item.scheduledDate.slice(0, 10)
    const list = byDate.get(key)
    if (list) list.push(item)
    else byDate.set(key, [item])
  }

  const result: SevenDayScheduleEntry[] = []
  for (let offset = 0; offset < 7; offset += 1) {
    const ms = baseMs + offset * 86_400_000
    const dt = new Date(ms)
    const dateKey = formatUtcYmd(ms)
    const month = dt.getUTCMonth() + 1
    const day = dt.getUTCDate()
    const weekdayIdx = dt.getUTCDay()
    const weekdayShort = ZH_WEEKDAYS_SHORT[weekdayIdx] ?? ''
    const dayItems = byDate.get(dateKey) ?? []
    const primaryItem =
      dayItems.find(it => !isPlannedItemCompleted(it) && !isPlannedItemReplacedGroupRide(it)) ??
      dayItems[0] ??
      null
    const totalLoad = dayItems.reduce((sum, it) => {
      const val = typeof it.trainingLoad === 'number' && Number.isFinite(it.trainingLoad) && it.trainingLoad > 0 ? Math.round(it.trainingLoad) : 0
      return sum + val
    }, 0)
    const allCompleted = dayItems.length > 0 && dayItems.every(isPlannedItemCompleted)
    const state: SevenDayScheduleState =
      dayItems.length > 0
        ? allCompleted
          ? 'completed'
          : 'workout'
        : hasAnyPlanEnrollment
          ? 'rest'
          : 'empty'
    const title =
      primaryItem
        ? dayItems.length > 1
          ? `${primaryItem.title} +${dayItems.length - 1}`
          : primaryItem.title
        : state === 'rest'
          ? '恢复休息'
          : '未排课'
    const loadText =
      dayItems.length > 0
        ? totalLoad > 0
          ? `负荷 ${totalLoad}`
          : '结构化课'
        : state === 'rest'
          ? '负荷 0'
          : '—'

    result.push({
      dateKey,
      dateLabel: `${month}/${day}`,
      weekdayShort,
      fullDateLabel: `${month}月${day}日 · 周${weekdayShort}`,
      isToday: offset === 0,
      state,
      items: dayItems,
      primaryItem,
      totalLoad,
      title,
      loadText
    })
  }
  return result
}

export function formatHomeChineseDate(todayKey = localTodayDateKey()): string {
  const ms = parseYmdUtcMs(todayKey)
  if (ms === null) return formatHomeEyebrowDate()
  const dt = new Date(ms)
  const month = dt.getUTCMonth() + 1
  const day = dt.getUTCDate()
  const weekday = ZH_WEEKDAYS[dt.getUTCDay()] ?? ''
  const yearStartMs = Date.UTC(dt.getUTCFullYear(), 0, 1)
  const yearStartDay = new Date(yearStartMs).getUTCDay()
  const dayOfYear = Math.floor((ms - yearStartMs) / 86_400_000) + 1
  const week = Math.ceil((dayOfYear + yearStartDay) / 7)
  return `${month}月${day}日 · ${weekday} · 第 ${week} 周`
}

export function isValidLaunchFtp(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 80 && value <= 500
}

export function computeScaledCourseLoad(baseLoad: number, intensityPercent: number): number {
  const safeBase = Number.isFinite(baseLoad) && baseLoad > 0 ? baseLoad : 0
  if (safeBase === 0) return 0
  const safeIntensity = Math.min(150, Math.max(50, Number.isFinite(intensityPercent) ? intensityPercent : 100))
  return Math.max(1, Math.round(safeBase * Math.pow(safeIntensity / 100, 2)))
}

export function selectNextUpcomingTrainingPlanWorkout(
  items: PlannedWorkoutItem[],
  todayKey = localTodayDateKey()
): PlannedWorkoutItem | null {
  if (!items.length) return null
  const upcoming = items
    .filter(
      item =>
        Boolean(item.trainingPlan) &&
        item.scheduledDate.slice(0, 10) > todayKey &&
        !isPlannedItemCompleted(item) &&
        item.trainingPlan?.slotStatus !== 'SKIPPED'
    )
    .sort((a, b) => {
      const dateCmp = a.scheduledDate.slice(0, 10).localeCompare(b.scheduledDate.slice(0, 10))
      if (dateCmp !== 0) return dateCmp
      return (a.scheduledLocalTime ?? '').localeCompare(b.scheduledLocalTime ?? '')
    })
  return upcoming[0] ?? null
}

const ZH_WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const

function parseYmdUtcMs(ymd: string): number | null {
  const clean = ymd.slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return null
  const [y, m, d] = clean.split('-').map(Number)
  return Date.UTC(y, m - 1, d)
}

export function formatPlanWeekdayLabel(
  scheduledDate: string,
  todayKey = localTodayDateKey()
): string {
  const targetMs = parseYmdUtcMs(scheduledDate)
  if (targetMs === null) return scheduledDate
  const targetDate = new Date(targetMs)
  const weekday = ZH_WEEKDAYS[targetDate.getUTCDay()] ?? ''
  const todayMs = parseYmdUtcMs(todayKey)
  if (todayMs !== null) {
    const diffDays = Math.round((targetMs - todayMs) / 86_400_000)
    if (diffDays >= 7) {
      return `${targetDate.getUTCMonth() + 1}/${targetDate.getUTCDate()} ${weekday}`
    }
  }
  return weekday
}

export function formatNextPlanPreviewLine(
  item: PlannedWorkoutItem,
  todayKey = localTodayDateKey()
): string {
  const weekday = formatPlanWeekdayLabel(item.scheduledDate, todayKey)
  const minutes =
    typeof item.durationSeconds === 'number' && Number.isFinite(item.durationSeconds) && item.durationSeconds > 0
      ? Math.round(item.durationSeconds / 60)
      : null
  const durationPart = minutes ? `（${minutes} 分钟）` : ''
  return `下一堂：${weekday} · ${item.title}${durationPart}`
}

export function resolveHomeSlotBadge(
  item: PlannedWorkoutItem
): { label: string; tone: 'accent' | 'warm' | 'neutral' } | null {
  const tp = item.trainingPlan
  if (!tp) return null
  if (tp.priorityTag === '基线测试' || tp.priorityTag === '核心锚点') {
    return { label: tp.priorityTag, tone: 'accent' }
  }
  if (tp.priorityTag === '测前激活') {
    return { label: tp.priorityTag, tone: 'warm' }
  }
  if (tp.groupRideReplaceable) {
    return { label: '可换团骑', tone: 'warm' }
  }
  return { label: tp.priorityTag, tone: 'neutral' }
}

export function getSceneBadgeInfo(sceneId: SceneBadgeId) {
  return SCENE_BADGE_MAP[sceneId]
}

export function formatWeightLabel(weightKg: unknown): string | null {
  if (typeof weightKg === 'number' && Number.isFinite(weightKg) && weightKg > 0) {
    return `体重 ${weightKg} kg`
  }
  return null
}

export function formatHomeEyebrowDate(now = new Date()): string {
  const days = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY']
  const months = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC']
  const startOfYear = new Date(now.getFullYear(), 0, 1)
  const dayOfYear = Math.floor((now.getTime() - startOfYear.getTime()) / 86_400_000) + 1
  const week = Math.ceil((dayOfYear + startOfYear.getDay()) / 7)
  return `${days[now.getDay()]} · ${months[now.getMonth()]} ${now.getDate()} · WEEK ${week}`
}
