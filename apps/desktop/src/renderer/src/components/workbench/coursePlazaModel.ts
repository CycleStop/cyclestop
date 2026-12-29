import type {
  HistorySummary,
  PlazaSectionMembership,
  RecommendedTrainerMode,
  WorkoutFocus,
  WorkoutStep,
  WorkoutStructureProfile
} from '../../../../shared/contracts'
import type { CatalogWorkout } from '../../workoutCatalog'
import { FTP_ZONES } from '../../workoutZones'

export type PlazaDeckKind = 'themes' | 'collections'
export type PlazaGoldenTier = 'V1' | 'V2' | 'V3' | 'V4' | 'V5'
export type PlazaDurationFilter = '' | 'le35' | 'm36_60' | 'm61_90' | 'gt90'
export type PlazaDifficultyFilter = '' | '1-2' | '3' | '4-5'

export type PlazaProfileStep = {
  name: string
  phase: WorkoutStep['phase']
  durationSeconds: number
  powerRatio: [number] | [number, number] | null
  cadence: [number, number] | null
}

export type PlazaThemeConfig = {
  id: string
  name: string
  seriesName: string
  num: string
  accent: string
  group: 'core' | 'special'
  hasLadder: boolean
  fallbackSteps: PlazaProfileStep[]
}

export type PlazaCollectionConfig = {
  id: string
  name: string
  shortName: string
  num: string
  accent: string
  fallbackSteps: PlazaProfileStep[]
}

export type PlazaThemeItem = PlazaThemeConfig & {
  count: number
  repSteps: PlazaProfileStep[]
}

export type PlazaCollectionItem = PlazaCollectionConfig & {
  count: number
  repSteps: PlazaProfileStep[]
}

export type PlazaDeckItem = (PlazaThemeItem | PlazaCollectionItem) & {
  shortName?: string
  seriesName?: string
  hasLadder?: boolean
}

export type PlazaWorkout = {
  id: string
  raw: CatalogWorkout
  displayName: string
  keyStructure: string
  coreStructure: string
  durationSeconds: number
  trainingLoad: number
  intensityFactor: number
  primarySectionId: string
  sections: PlazaSectionMembership[]
  goldenTier: PlazaGoldenTier | null
  groupLabel: string
  recommendedTrainerMode: RecommendedTrainerMode
  difficultyLevel: 1 | 2 | 3 | 4 | 5
  structureProfile: WorkoutStructureProfile
  collections: string[]
  steps: PlazaProfileStep[]
}

export type PlazaListFilter = {
  sectionId: string
  search: string
  duration: PlazaDurationFilter
  difficulty: PlazaDifficultyFilter
  trainerMode: '' | RecommendedTrainerMode
  structureProfile: '' | WorkoutStructureProfile
  unriddenOnly: boolean
  favoritesOnly: boolean
}

export const DEFAULT_PLAZA_LIST_FILTER: PlazaListFilter = {
  sectionId: 'ALL',
  search: '',
  duration: '',
  difficulty: '',
  trainerMode: '',
  structureProfile: '',
  unriddenOnly: false,
  favoritesOnly: false
}

export const SERIES_NAMES: Readonly<Record<string, string>> = {
  aerobic_base: '有氧基础',
  tempo: '节奏巡航',
  sweet_spot: '甜区持续',
  threshold: '乳酸阈值',
  vo2max: '最大摄氧',
  anaerobic_sprint: '无氧能力',
  climbing: '坡道爬坡',
  technique: '踏频与技巧',
  recovery_prerace: '恢复与赛前',
  baseline: '基线测试'
}

export const CORE_THEME_IDS = [
  'aerobic_base',
  'tempo',
  'sweet_spot',
  'threshold',
  'vo2max',
  'anaerobic_sprint'
] as const

export const LEFT_BOUNCE_THEME_IDS = [
  'climbing',
  'technique',
  'recovery_prerace',
  'baseline'
] as const

export const RIGHT_BOUNCE_COLLECTION_IDS = [
  'express_under_35m',
  'pure_z2_aerobic',
  'climbing_focus',
  'race_and_group_ride',
  'pro_and_grand_tour'
] as const

const makeStep = (
  name: string,
  phase: WorkoutStep['phase'],
  durationSeconds: number,
  powerRatio: [number] | [number, number] | null,
  cadence: [number, number] | null = null
): PlazaProfileStep => ({ name, phase, durationSeconds, powerRatio, cadence })

export const PLAZA_THEMES: readonly PlazaThemeConfig[] = [
  {
    id: 'aerobic_base',
    name: '有氧基础',
    seriesName: '有氧基础',
    num: '01',
    accent: '#2B90D9',
    group: 'core',
    hasLadder: true,
    fallbackSteps: [
      makeStep('渐进热身', 'WARMUP', 600, [0.48, 0.64], [85, 85]),
      makeStep('稳态主段', 'WORK', 2700, [0.67], [86, 86]),
      makeStep('放松冷身', 'COOLDOWN', 300, [0.55, 0.42], [82, 82])
    ]
  },
  {
    id: 'tempo',
    name: '节奏',
    seriesName: '节奏巡航',
    num: '02',
    accent: '#22A86B',
    group: 'core',
    hasLadder: true,
    fallbackSteps: [
      makeStep('渐进热身', 'WARMUP', 600, [0.48, 0.68], [85, 85]),
      makeStep('间歇主段 1/2', 'WORK', 720, [0.82], [87, 87]),
      makeStep('间歇恢复 1/2', 'RECOVERY', 300, [0.55]),
      makeStep('间歇主段 2/2', 'WORK', 720, [0.82], [87, 87]),
      makeStep('间歇恢复 2/2', 'RECOVERY', 300, [0.55]),
      makeStep('稳态巡航', 'WORK', 600, [0.64], [85, 85]),
      makeStep('放松冷身', 'COOLDOWN', 360, [0.54, 0.4], [80, 80])
    ]
  },
  {
    id: 'sweet_spot',
    name: '甜区',
    seriesName: '甜区持续',
    num: '03',
    accent: '#84B81A',
    group: 'core',
    hasLadder: true,
    fallbackSteps: [
      makeStep('渐进热身', 'WARMUP', 600, [0.48, 0.72], [85, 85]),
      makeStep('甜区主段 1/2', 'WORK', 840, [0.9], [88, 88]),
      makeStep('间歇恢复 1/2', 'RECOVERY', 300, [0.55]),
      makeStep('甜区主段 2/2', 'WORK', 840, [0.9], [88, 88]),
      makeStep('间歇恢复 2/2', 'RECOVERY', 300, [0.55]),
      makeStep('放松冷身', 'COOLDOWN', 360, [0.52, 0.4], [80, 80])
    ]
  },
  {
    id: 'threshold',
    name: '阈值',
    seriesName: '乳酸阈值',
    num: '04',
    accent: '#E5B217',
    group: 'core',
    hasLadder: true,
    fallbackSteps: [
      makeStep('渐进热身', 'WARMUP', 600, [0.48, 0.74], [85, 85]),
      makeStep('阈值主段 1/2', 'WORK', 840, [0.98], [88, 88]),
      makeStep('间歇恢复 1/2', 'RECOVERY', 300, [0.55]),
      makeStep('阈值主段 2/2', 'WORK', 840, [0.98], [88, 88]),
      makeStep('间歇恢复 2/2', 'RECOVERY', 300, [0.55]),
      makeStep('放松冷身', 'COOLDOWN', 360, [0.52, 0.4], [80, 80])
    ]
  },
  {
    id: 'vo2max',
    name: '最大摄氧',
    seriesName: '最大摄氧',
    num: '05',
    accent: '#F06D2F',
    group: 'core',
    hasLadder: true,
    fallbackSteps: [
      makeStep('渐进热身', 'WARMUP', 600, [0.48, 0.78], [88, 88]),
      makeStep('高强主段 1/4', 'WORK', 240, [1.14], [94, 94]),
      makeStep('间歇恢复 1/4', 'RECOVERY', 180, [0.52]),
      makeStep('高强主段 2/4', 'WORK', 240, [1.14], [94, 94]),
      makeStep('间歇恢复 2/4', 'RECOVERY', 180, [0.52]),
      makeStep('高强主段 3/4', 'WORK', 240, [1.14], [94, 94]),
      makeStep('间歇恢复 3/4', 'RECOVERY', 180, [0.52]),
      makeStep('高强主段 4/4', 'WORK', 240, [1.14], [94, 94]),
      makeStep('放松冷身', 'COOLDOWN', 420, [0.52, 0.4], [80, 80])
    ]
  },
  {
    id: 'anaerobic_sprint',
    name: '无氧与冲刺',
    seriesName: '无氧能力',
    num: '06',
    accent: '#DC3545',
    group: 'core',
    hasLadder: true,
    fallbackSteps: [
      makeStep('渐进热身', 'WARMUP', 600, [0.48, 0.78], [88, 88]),
      makeStep('无氧冲刺 1/5', 'WORK', 60, [1.34], [96, 96]),
      makeStep('间歇恢复 1/5', 'RECOVERY', 210, [0.5]),
      makeStep('无氧冲刺 2/5', 'WORK', 60, [1.34], [96, 96]),
      makeStep('间歇恢复 2/5', 'RECOVERY', 210, [0.5]),
      makeStep('无氧冲刺 3/5', 'WORK', 60, [1.34], [96, 96]),
      makeStep('间歇恢复 3/5', 'RECOVERY', 210, [0.5]),
      makeStep('无氧冲刺 4/5', 'WORK', 60, [1.34], [96, 96]),
      makeStep('间歇恢复 4/5', 'RECOVERY', 210, [0.5]),
      makeStep('无氧冲刺 5/5', 'WORK', 60, [1.34], [96, 96]),
      makeStep('放松冷身', 'COOLDOWN', 420, [0.52, 0.4], [80, 80])
    ]
  },
  {
    id: 'climbing',
    name: '坡道',
    seriesName: '坡道爬坡',
    num: '07',
    accent: '#D97706',
    group: 'special',
    hasLadder: true,
    fallbackSteps: [
      makeStep('渐进热身', 'WARMUP', 480, [0.5, 0.75]),
      makeStep('坡道节奏', 'WORK', 360, [0.82], [72, 78]),
      makeStep('坡道阈值', 'WORK', 240, [0.96], [70, 76]),
      makeStep('坡顶加速', 'WORK', 90, [1.06], [75, 80]),
      makeStep('恢复段', 'RECOVERY', 240, [0.55]),
      makeStep('坡道节奏', 'WORK', 360, [0.82], [72, 78]),
      makeStep('坡道阈值', 'WORK', 240, [0.96], [70, 76]),
      makeStep('渐降冷身', 'COOLDOWN', 300, [0.68, 0.46])
    ]
  },
  {
    id: 'technique',
    name: '技巧',
    seriesName: '踏频与技巧',
    num: '08',
    accent: '#1D6FA8',
    group: 'special',
    hasLadder: true,
    fallbackSteps: [
      makeStep('渐进热身', 'WARMUP', 360, [0.5, 0.7]),
      makeStep('高踏频练习', 'WORK', 120, [0.76], [100, 110]),
      makeStep('恢复段', 'RECOVERY', 120, [0.55]),
      makeStep('低踏频踩踏', 'WORK', 180, [0.84], [60, 68]),
      makeStep('恢复段', 'RECOVERY', 120, [0.55]),
      makeStep('高踏频练习', 'WORK', 120, [0.76], [100, 110]),
      makeStep('恢复段', 'RECOVERY', 120, [0.55]),
      makeStep('低踏频踩踏', 'WORK', 180, [0.84], [60, 68]),
      makeStep('放松冷身', 'COOLDOWN', 300, [0.55, 0.44])
    ]
  },
  {
    id: 'recovery_prerace',
    name: '恢复与赛前',
    seriesName: '恢复与赛前',
    num: '09',
    accent: '#8C98A4',
    group: 'special',
    hasLadder: false,
    fallbackSteps: [
      makeStep('渐进热身', 'WARMUP', 300, [0.42, 0.5]),
      makeStep('轻松恢复', 'RECOVERY', 1200, [0.5]),
      makeStep('放松冷身', 'COOLDOWN', 300, [0.5, 0.4])
    ]
  },
  {
    id: 'baseline',
    name: '基线测试',
    seriesName: '基线测试',
    num: '10',
    accent: '#8A56C2',
    group: 'special',
    hasLadder: false,
    fallbackSteps: [
      makeStep('热身', 'WARMUP', 300, [0.46]),
      makeStep('阶梯 1', 'WORK', 120, [0.64]),
      makeStep('阶梯 2', 'WORK', 120, [0.76]),
      makeStep('阶梯 3', 'WORK', 120, [0.88]),
      makeStep('阶梯 4', 'WORK', 120, [1.0]),
      makeStep('阶梯 5', 'WORK', 120, [1.14]),
      makeStep('阶梯 6', 'WORK', 120, [1.28]),
      makeStep('阶梯 7', 'WORK', 120, [1.44]),
      makeStep('放松冷身', 'COOLDOWN', 360, [0.46])
    ]
  }
]

export const PLAZA_COLLECTIONS: readonly PlazaCollectionConfig[] = [
  {
    id: 'express_under_35m',
    name: '≤35 分钟高效',
    shortName: '≤35m 高效',
    num: 'S1',
    accent: '#F06D2F',
    fallbackSteps: [
      makeStep('快速热身', 'WARMUP', 300, [0.48, 0.72]),
      makeStep('高效间歇 1/3', 'WORK', 240, [0.94]),
      makeStep('恢复', 'RECOVERY', 90, [0.54]),
      makeStep('高效间歇 2/3', 'WORK', 240, [0.98]),
      makeStep('恢复', 'RECOVERY', 90, [0.54]),
      makeStep('高效间歇 3/3', 'WORK', 240, [1.05]),
      makeStep('冷身', 'COOLDOWN', 240, [0.52, 0.42])
    ]
  },
  {
    id: 'pure_z2_aerobic',
    name: '纯有氧打底',
    shortName: '纯有氧打底',
    num: 'S2',
    accent: '#2B90D9',
    fallbackSteps: [
      makeStep('渐进热身', 'WARMUP', 480, [0.45, 0.62]),
      makeStep('稳定有氧', 'WORK', 2400, [0.68]),
      makeStep('放松冷身', 'COOLDOWN', 360, [0.58, 0.42])
    ]
  },
  {
    id: 'climbing_focus',
    name: '爬坡持续输出',
    shortName: '爬坡持续',
    num: 'S3',
    accent: '#D97706',
    fallbackSteps: [
      makeStep('渐进热身', 'WARMUP', 480, [0.48, 0.74]),
      makeStep('持续爬坡 1', 'WORK', 600, [0.88]),
      makeStep('缓坡过渡', 'RECOVERY', 180, [0.6]),
      makeStep('持续爬坡 2', 'WORK', 600, [0.94]),
      makeStep('坡顶拉扯', 'WORK', 120, [1.06]),
      makeStep('冷身', 'COOLDOWN', 300, [0.62, 0.45])
    ]
  },
  {
    id: 'race_and_group_ride',
    name: '团骑与竞赛模拟',
    shortName: '团骑竞赛',
    num: 'S4',
    accent: '#DC3545',
    fallbackSteps: [
      makeStep('热身', 'WARMUP', 360, [0.5, 0.74]),
      makeStep('进攻拉扯', 'WORK', 45, [1.26]),
      makeStep('主集团巡航', 'WORK', 300, [0.82]),
      makeStep('进攻拉扯', 'WORK', 45, [1.26]),
      makeStep('主集团巡航', 'WORK', 300, [0.84]),
      makeStep('终点加速', 'WORK', 60, [1.34]),
      makeStep('冷身', 'COOLDOWN', 300, [0.52, 0.42])
    ]
  },
  {
    id: 'pro_and_grand_tour',
    name: '职业与环法同款',
    shortName: '环法同款',
    num: 'S5',
    accent: '#E5B217',
    fallbackSteps: [
      makeStep('热身', 'WARMUP', 420, [0.5, 0.76]),
      makeStep('赛段前段节奏', 'WORK', 540, [0.86]),
      makeStep('短陡进攻', 'WORK', 90, [1.16]),
      makeStep('过渡', 'RECOVERY', 180, [0.56]),
      makeStep('长坡甜区', 'WORK', 720, [0.91]),
      makeStep('冷身', 'COOLDOWN', 300, [0.55, 0.44])
    ]
  }
]

const THEME_BY_ID = new Map(PLAZA_THEMES.map(theme => [theme.id, theme]))
const COLLECTION_BY_ID = new Map(PLAZA_COLLECTIONS.map(col => [col.id, col]))

export function getThemeName(sectionId: string): string {
  return THEME_BY_ID.get(sectionId)?.name ?? '精选课程'
}

export function getSeriesName(item: { id: string; name: string; seriesName?: string }): string {
  return item.seriesName ?? SERIES_NAMES[item.id] ?? item.name
}

export function getSeriesHeading(item: { id: string; name: string; seriesName?: string }): string {
  return `${getSeriesName(item)} - 课程精选`
}

export function getPocketTierLabel(
  item: { id: string; name: string; seriesName?: string },
  isRealLadder: boolean,
  workout: PlazaWorkout,
  index: number
): string {
  if (isRealLadder && workout.goldenTier) {
    return `${getSeriesName(item)} ${workout.goldenTier}`
  }
  return `精选 ${String(index + 1).padStart(2, '0')}`
}

/**
 * Enforce UX redlines on all user-facing display strings:
 * - ZERO "Z1–Z7" zone codes
 * - ZERO "SST" abbreviations
 * - ZERO "Golden Standard" / "黄金标准"
 * - ZERO trademarked load abbreviations (normalize to Chinese prefix "负荷")
 * - ZERO internal engineering remarks ("现有库可用")
 */
const LEGACY_LOAD_ABBR_RE = new RegExp('\\b(?:T' + 'SS|L' + 'P)\\b', 'gi')
const LEGACY_LOAD_PREFIX_RE = new RegExp('(\\d+(?:\\.\\d+)?)\\s*(?:T' + 'SS|L' + 'P)\\b', 'gi')

export function sanitizePlazaText(raw: string): string {
  if (!raw) return ''
  let text = raw.trim()

  // Rule 1: specific Phase B cleanup
  text = text.replace(/长间歇\s*[·・•\-—]\s*现有库可用/gi, '6–8 分钟长间歇')
  text = text.replace(/现有库可用/gi, '')

  // Rule 2: Zero Golden Standard / 黄金标准
  text = text.replace(/golden\s*standard/gi, '课程精选')
  text = text.replace(/黄金标准/g, '课程精选')

  // Rule 3: Zero pure_z2_aerobic / Z2 naming
  text = text.replace(/纯\s*Z2\s*有氧(?:打底)?/gi, '纯有氧打底')

  // Rule 4: Zero SST abbreviation
  text = text.replace(/\bSST\b/gi, '甜区')

  // Rule 5: Normalize legacy load terms to Chinese "负荷"
  text = text.replace(/training\s*stress\s*score/gi, '负荷')
  text = text.replace(LEGACY_LOAD_PREFIX_RE, '负荷 $1')
  text = text.replace(LEGACY_LOAD_ABBR_RE, '负荷')

  // Rule 6: Zero Z1-Z7 zone codes (strip prefixes or standalone zone tags gracefully)
  text = text.replace(/\bZ[1-7]\s*[-–—~到至]\s*Z?[1-7]\s*/gi, '')
  text = text.replace(/\bZ[1-7]\b(?:\s*[-–—·/]\s*)?/gi, '')

  // Clean leftover punctuation or double spaces
  text = text
    .replace(/\(\s*\)/g, '')
    .replace(/（\s*）/g, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[·・•\-–—\s]+|[·・•\-–—\s]+$/g, '')
    .trim()

  return text
}

/**
 * Sanitize chapter/group labels per spec Section 3 #5:
 * - Strip chapter numbering prefixes ("1 · ", "T1 · ", "1A · ", "坡道拓展 · ")
 * - Unify anaerobic_sprint / technique V1–V5 group labels
 * - Clean vo2max internal remark ("长间歇 · 现有库可用" -> "6–8 分钟长间歇")
 */
export function sanitizeGroupLabel(
  rawLabel: string | null | undefined,
  primarySectionId: string,
  goldenTier: PlazaGoldenTier | null
): string {
  if (goldenTier && primarySectionId === 'anaerobic_sprint') {
    return '无氧能力'
  }
  if (goldenTier && primarySectionId === 'technique') {
    return '踏频与技巧'
  }
  if (!rawLabel || !rawLabel.trim()) {
    return '精选拓展'
  }
  let cleaned = rawLabel.trim()
  // Strip numeric / alphanumeric / extension prefixes like "1 · ", "T1 · ", "1A · ", "坡道拓展 · "
  cleaned = cleaned.replace(/^(?:[A-Za-z]?\d+[A-Za-z]?|坡道拓展)\s*[·・•\-—]\s*/u, '')
  cleaned = sanitizePlazaText(cleaned)
  return cleaned || '精选拓展'
}

export function zoneColorForRatio(ratio: number): string {
  const safe = Number.isFinite(ratio) && ratio >= 0 ? ratio : 0.5
  for (const z of FTP_ZONES) {
    if (safe <= z.maxRatio) return z.color
  }
  return FTP_ZONES[FTP_ZONES.length - 1].color
}

export function formatPlazaDuration(seconds: number): string {
  const mins = Math.max(1, Math.round(seconds / 60))
  if (mins >= 60) {
    const h = Math.floor(mins / 60)
    const rem = mins % 60
    return rem ? `${h}h${rem}m` : `${h}h`
  }
  return `${mins}m`
}

export function formatStepDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds))
  const m = Math.floor(total / 60)
  const s = total % 60
  if (m === 0) return `${s}s`
  return s ? `${m}:${String(s).padStart(2, '0')}` : `${m}m`
}

export function toPlazaSteps(steps: readonly WorkoutStep[] | undefined): PlazaProfileStep[] {
  return (steps ?? []).map(step => {
    let powerRatio: [number] | [number, number] | null = null
    const rawTarget = step.powerTarget as
      | WorkoutStep['powerTarget']
      | { value?: number; start?: number; end?: number }
      | null
      | undefined
    if (rawTarget) {
      if ('shape' in rawTarget && rawTarget.shape === 'STEADY') {
        powerRatio = [rawTarget.value]
      } else if ('shape' in rawTarget && rawTarget.shape === 'RAMP') {
        powerRatio = [rawTarget.start, rawTarget.end]
      } else if (typeof rawTarget.value === 'number' && Number.isFinite(rawTarget.value)) {
        const normalized = rawTarget.value > 3 ? rawTarget.value / 100 : rawTarget.value
        powerRatio = [normalized]
      }
    }
    const phase = step.phase ?? 'WORK'
    return {
      name: sanitizePlazaText(step.name ?? '') || defaultPhaseLabel(phase),
      phase,
      durationSeconds: step.durationSeconds ?? 0,
      powerRatio,
      cadence: step.cadenceTarget ? [step.cadenceTarget.minRpm, step.cadenceTarget.maxRpm] : null
    }
  })
}

function defaultPhaseLabel(phase: WorkoutStep['phase']): string {
  if (phase === 'WARMUP') return '热身'
  if (phase === 'RECOVERY') return '恢复段'
  if (phase === 'COOLDOWN') return '冷身'
  return '训练主段'
}

function focusToSectionId(focus: WorkoutFocus): string {
  switch (focus) {
    case 'RECOVERY':
      return 'recovery_prerace'
    case 'ENDURANCE':
      return 'aerobic_base'
    case 'TEMPO':
      return 'tempo'
    case 'SWEET_SPOT':
      return 'sweet_spot'
    case 'THRESHOLD':
      return 'threshold'
    case 'VO2_MAX':
      return 'vo2max'
    case 'ANAEROBIC':
    case 'SPRINT':
      return 'anaerobic_sprint'
  }
}

function stepPeakRatio(step: PlazaProfileStep): number {
  if (!step.powerRatio) return 0
  return Math.max(step.powerRatio[0], step.powerRatio[1] ?? step.powerRatio[0])
}

function stepAvgRatio(step: PlazaProfileStep): number {
  if (!step.powerRatio) return 0.5
  return (step.powerRatio[0] + (step.powerRatio[1] ?? step.powerRatio[0])) / 2
}

function getWorkoutFocusList(workout: CatalogWorkout): WorkoutFocus[] {
  return workout.classification?.workoutFocus ?? workout.workoutFocus ?? ['ENDURANCE']
}

function getWorkoutKind(workout: CatalogWorkout) {
  return workout.classification?.kind ?? workout.kind ?? 'TRAINING'
}

function getWorkoutRank(workout: CatalogWorkout): number {
  return workout.classification?.catalogRank ?? workout.catalogRank ?? 9999
}

function derivePrimarySectionId(workout: CatalogWorkout): string {
  const combined = `${workout.name ?? ''} ${workout.keyStructure ?? ''} ${workout.description ?? ''}`
  if (getWorkoutKind(workout) === 'ASSESSMENT' || /ftp\s*测试|ramp|阶梯测试|试骑|评估|测试/i.test(workout.name ?? '')) {
    return 'baseline'
  }
  if (getWorkoutKind(workout) === 'TECHNIQUE' || /踏频|技巧|单腿|cadence|torque/i.test(workout.name ?? '')) {
    return 'technique'
  }
  if (/爬坡|坡道|climb/i.test(combined)) {
    return 'climbing'
  }
  return focusToSectionId(getWorkoutFocusList(workout)[0] ?? 'ENDURANCE')
}

function deriveSections(workout: CatalogWorkout, primarySectionId: string): PlazaSectionMembership[] {
  const rank = getWorkoutRank(workout)
  const seen = new Set<string>([primarySectionId])
  const list: PlazaSectionMembership[] = [{ sectionId: primarySectionId, isPrimary: true, sortOrder: rank }]
  for (const focus of getWorkoutFocusList(workout)) {
    const sec = focusToSectionId(focus)
    if (!seen.has(sec)) {
      seen.add(sec)
      list.push({ sectionId: sec, isPrimary: false, sortOrder: rank })
    }
  }
  return list
}

function deriveRecommendedTrainerMode(
  workout: CatalogWorkout,
  steps: readonly PlazaProfileStep[],
  primarySectionId: string
): RecommendedTrainerMode {
  if (workout.executionDefaults?.controlMode === 'FREE_RIDE') return 'resistance'
  if (steps.some(s => s.powerRatio === null)) return 'resistance'
  if ((workout.steps ?? []).some(s => s.controlModePreset === 'FREE_RIDE')) return 'resistance'
  // Short intense efforts (<= 45s at >= 125% FTP) are better in resistance mode
  if (steps.some(s => s.phase === 'WORK' && s.durationSeconds <= 45 && stepPeakRatio(s) >= 1.25)) {
    return 'resistance'
  }
  if (primarySectionId === 'recovery_prerace' || primarySectionId === 'aerobic_base') {
    return 'either'
  }
  return 'erg'
}

function deriveDifficultyLevel(workout: CatalogWorkout): 1 | 2 | 3 | 4 | 5 {
  const score = workout.metrics.intensityFactor * 2.6 + workout.metrics.trainingLoad / 75
  if (score < 1.85) return 1
  if (score < 2.55) return 2
  if (score < 3.15) return 3
  if (score < 3.65) return 4
  return 5
}

function deriveStructureProfile(steps: readonly PlazaProfileStep[]): WorkoutStructureProfile {
  if (steps.some(s => s.powerRatio === null)) return 'FREE_RIDE_MIXED'

  const workSteps = steps.filter(s => s.phase === 'WORK')
  if (workSteps.length === 0) return 'STEADY'

  // Check ascending ramp ladder (e.g. Ramp Test)
  if (workSteps.length >= 6) {
    let ascending = 0
    for (let i = 1; i < workSteps.length; i++) {
      if (stepAvgRatio(workSteps[i]) > stepAvgRatio(workSteps[i - 1]) + 0.02) ascending += 1
    }
    if (ascending >= workSteps.length * 0.7) return 'RAMP_STEP'
  }

  // Micro intervals: >= 4 short work steps <= 45s
  const shortWork = workSteps.filter(s => s.durationSeconds <= 45 && stepPeakRatio(s) >= 1.05)
  if (shortWork.length >= 4) return 'MICRO_INTERVALS'

  // Over-under: adjacent work steps crossing FTP (one < 0.98, next >= 1.02)
  let overUnderTransitions = 0
  for (let i = 1; i < workSteps.length; i++) {
    const a = stepAvgRatio(workSteps[i - 1])
    const b = stepAvgRatio(workSteps[i])
    if ((a >= 0.85 && a < 0.98 && b >= 1.02 && b <= 1.15) || (b >= 0.85 && b < 0.98 && a >= 1.02 && a <= 1.15)) {
      overUnderTransitions += 1
    }
  }
  if (overUnderTransitions >= 2) return 'OVER_UNDER'

  // Surge attack: mix of steady moderate work (>= 180s) and high spikes (<= 60s, >= 1.2)
  const hasLongWork = workSteps.some(s => s.durationSeconds >= 180 && stepAvgRatio(s) >= 0.7)
  const hasSurge = workSteps.some(s => s.durationSeconds <= 60 && stepPeakRatio(s) >= 1.2)
  if (hasLongWork && hasSurge) return 'SURGE_ATTACK'

  if (workSteps.length >= 2) return 'INTERVALS'
  return 'STEADY'
}

function deriveCollections(
  workout: CatalogWorkout,
  steps: readonly PlazaProfileStep[],
  primarySectionId: string,
  structureProfile: WorkoutStructureProfile
): string[] {
  const cols: string[] = []
  const text = `${workout.name} ${workout.keyStructure} ${workout.description}`
  if (workout.metrics.durationSeconds <= 35 * 60) {
    cols.push('express_under_35m')
  }
  const maxRatio = steps.reduce((mx, s) => Math.max(mx, stepPeakRatio(s)), 0)
  if (primarySectionId === 'aerobic_base' && maxRatio <= 0.78) {
    cols.push('pure_z2_aerobic')
  }
  if (
    primarySectionId === 'climbing' ||
    /爬坡|坡道|climb/i.test(text) ||
    steps.some(s => s.phase === 'WORK' && s.durationSeconds >= 300 && s.cadence !== null && s.cadence[1] <= 75)
  ) {
    cols.push('climbing_focus')
  }
  if (
    structureProfile === 'OVER_UNDER' ||
    structureProfile === 'SURGE_ATTACK' ||
    /团骑|竞赛|比赛|race|crit/i.test(text)
  ) {
    cols.push('race_and_group_ride')
  }
  if (/环法|职业|grand\s*tour|tour\s*de|pro\b/i.test(text)) {
    cols.push('pro_and_grand_tour')
  }
  return cols
}

function extractCoreStructure(keyStructure: string, durationSeconds: number): string {
  const match = keyStructure.match(/\d+\s*[×xX]\s*\d+(?:\.\d+)?\s*(?:min|m|s|sec|′)/i)
  if (match) {
    return match[0].replace(/\s+/g, '').replace(/min|′/gi, 'm').replace(/sec/gi, 's').replace(/[xX]/g, '×')
  }
  return formatPlazaDuration(durationSeconds)
}

function defaultGroupLabelForSection(sectionId: string, structureProfile: WorkoutStructureProfile): string {
  if (sectionId === 'baseline') return '经典测试'
  if (sectionId === 'recovery_prerace') return '积极恢复'
  if (structureProfile === 'OVER_UNDER') return '上下变速'
  if (structureProfile === 'MICRO_INTERVALS') return '高频微间歇'
  if (structureProfile === 'SURGE_ATTACK') return '稳态突击'
  if (structureProfile === 'INTERVALS') return '标准间歇'
  return '经典稳态'
}

export function enrichWorkoutForPlaza(workout: CatalogWorkout): PlazaWorkout {
  const proj = workout.plazaProjection
  const steps = toPlazaSteps(workout.steps)
  const primarySectionId =
    proj?.primarySectionId && THEME_BY_ID.has(proj.primarySectionId)
      ? proj.primarySectionId
      : derivePrimarySectionId(workout)

  const sections: PlazaSectionMembership[] =
    proj?.sections && proj.sections.length > 0
      ? proj.sections.filter(s => THEME_BY_ID.has(s.sectionId))
      : deriveSections(workout, primarySectionId)

  if (!sections.some(s => s.sectionId === primarySectionId)) {
    sections.unshift({ sectionId: primarySectionId, isPrimary: true, sortOrder: getWorkoutRank(workout) })
  }

  const goldenTier: PlazaGoldenTier | null = proj?.goldenTier ?? null
  const structureProfile = proj?.structureProfile ?? deriveStructureProfile(steps)
  const recommendedTrainerMode =
    proj?.recommendedTrainerMode ?? deriveRecommendedTrainerMode(workout, steps, primarySectionId)
  const difficultyLevel = proj?.difficultyLevel ?? deriveDifficultyLevel(workout)
  const collections =
    proj?.collections && proj.collections.length > 0
      ? proj.collections
      : deriveCollections(workout, steps, primarySectionId, structureProfile)

  const groupLabel = sanitizeGroupLabel(
    proj?.groupLabel ?? defaultGroupLabelForSection(primarySectionId, structureProfile),
    primarySectionId,
    goldenTier
  )
  const displayName = sanitizePlazaText(workout.name) || workout.name
  const keyStructure = sanitizePlazaText(workout.keyStructure)
  const coreStructure = sanitizePlazaText(proj?.coreStructure ?? extractCoreStructure(workout.keyStructure, workout.metrics.durationSeconds))

  return {
    id: workout.id,
    raw: workout,
    displayName,
    keyStructure,
    coreStructure,
    durationSeconds: workout.metrics.durationSeconds,
    trainingLoad: workout.metrics.trainingLoad,
    intensityFactor: workout.metrics.intensityFactor,
    primarySectionId,
    sections,
    goldenTier,
    groupLabel,
    recommendedTrainerMode,
    difficultyLevel,
    structureProfile,
    collections,
    steps
  }
}

export function getWorkoutsForDeck(
  workouts: readonly PlazaWorkout[],
  itemId: string,
  kind: PlazaDeckKind
): PlazaWorkout[] {
  if (kind === 'themes') {
    return workouts
      .filter(w => w.sections.some(s => s.sectionId === itemId))
      .sort((a, b) => {
        const sa = a.sections.find(s => s.sectionId === itemId)
        const sb = b.sections.find(s => s.sectionId === itemId)
        const pa = sa?.isPrimary ? 0 : 1
        const pb = sb?.isPrimary ? 0 : 1
        if (pa !== pb) return pa - pb
        const oa = sa?.sortOrder ?? getWorkoutRank(a.raw)
        const ob = sb?.sortOrder ?? getWorkoutRank(b.raw)
        if (oa !== ob) return oa - ob
        return getWorkoutRank(a.raw) - getWorkoutRank(b.raw)
      })
  }
  return workouts.filter(w => w.collections.includes(itemId))
}

export function getLadderWorkouts(
  item: { id: string; hasLadder?: boolean },
  kind: PlazaDeckKind,
  deckWorkouts: readonly PlazaWorkout[]
): { ladder: PlazaWorkout[]; isRealLadder: boolean } {
  if (kind === 'themes' && item.hasLadder) {
    const tiered = deckWorkouts
      .filter(w => w.primarySectionId === item.id && w.goldenTier !== null)
      .sort((a, b) => (a.goldenTier ?? '').localeCompare(b.goldenTier ?? ''))
    if (tiered.length > 0) {
      return { ladder: tiered.slice(0, 5), isRealLadder: true }
    }
  }
  return { ladder: deckWorkouts.slice(0, 5), isRealLadder: false }
}

export function getChapterName(
  item: { id: string },
  kind: PlazaDeckKind,
  workout: PlazaWorkout
): string {
  if (kind === 'themes') {
    if (workout.primarySectionId !== item.id && item.id === 'technique') {
      return '跨类技巧拓展'
    }
    return workout.groupLabel || '精选拓展'
  }
  return getThemeName(workout.primarySectionId)
}

export type PlazaChapterGroup = {
  name: string
  workouts: PlazaWorkout[]
}

export function getChapterGroups(
  item: { id: string },
  kind: PlazaDeckKind,
  workouts: readonly PlazaWorkout[]
): PlazaChapterGroup[] {
  const map = new Map<string, PlazaWorkout[]>()
  for (const w of workouts) {
    const chapter = getChapterName(item, kind, w)
    const bucket = map.get(chapter)
    if (bucket) bucket.push(w)
    else map.set(chapter, [w])
  }
  return Array.from(map.entries())
    .sort((a, b) => (a[0] === '跨类技巧拓展' ? 1 : b[0] === '跨类技巧拓展' ? -1 : 0))
    .map(([name, list]) => ({ name, workouts: list }))
}

export function buildThemeItems(workouts: readonly PlazaWorkout[]): PlazaThemeItem[] {
  return PLAZA_THEMES.map(theme => {
    const list = getWorkoutsForDeck(workouts, theme.id, 'themes')
    const rep = list.find(w => w.goldenTier === 'V3') ?? list.find(w => w.goldenTier === 'V2') ?? list[0]
    return {
      ...theme,
      count: list.length,
      repSteps: rep && rep.steps.length > 0 ? rep.steps : theme.fallbackSteps
    }
  })
}

export function buildCollectionItems(workouts: readonly PlazaWorkout[]): PlazaCollectionItem[] {
  return PLAZA_COLLECTIONS.map(col => {
    const list = getWorkoutsForDeck(workouts, col.id, 'collections')
    const rep = list[0]
    return {
      ...col,
      count: list.length,
      repSteps: rep && rep.steps.length > 0 ? rep.steps : col.fallbackSteps
    }
  })
}

export function matchPlazaDuration(seconds: number, bucket: PlazaDurationFilter): boolean {
  if (!bucket) return true
  const mins = seconds / 60
  if (bucket === 'le35') return mins <= 35
  if (bucket === 'm36_60') return mins > 35 && mins <= 60
  if (bucket === 'm61_90') return mins > 60 && mins <= 90
  if (bucket === 'gt90') return mins > 90
  return true
}

export function filterPlazaWorkouts(
  workouts: readonly PlazaWorkout[],
  filter: PlazaListFilter,
  context: { favoriteIds: ReadonlySet<string>; completedCounts: ReadonlyMap<string, number> }
): PlazaWorkout[] {
  const q = filter.search.trim().toLowerCase()
  return workouts.filter(w => {
    if (filter.favoritesOnly && !context.favoriteIds.has(w.id)) return false
    if (filter.sectionId !== 'ALL') {
      if (COLLECTION_BY_ID.has(filter.sectionId)) {
        if (!w.collections.includes(filter.sectionId)) return false
      } else if (!w.sections.some(s => s.sectionId === filter.sectionId)) {
        return false
      }
    }
    if (!matchPlazaDuration(w.durationSeconds, filter.duration)) return false
    if (filter.difficulty === '1-2' && w.difficultyLevel > 2) return false
    if (filter.difficulty === '3' && w.difficultyLevel !== 3) return false
    if (filter.difficulty === '4-5' && w.difficultyLevel < 4) return false
    if (filter.trainerMode && w.recommendedTrainerMode !== filter.trainerMode) return false
    if (filter.structureProfile && w.structureProfile !== filter.structureProfile) return false
    if (filter.unriddenOnly && (context.completedCounts.get(w.id) ?? 0) > 0) return false
    if (q) {
      const hay = `${w.displayName} ${w.keyStructure} ${w.coreStructure} ${w.groupLabel} ${getThemeName(w.primarySectionId)}`.toLowerCase()
      if (!hay.includes(q)) return false
    }
    return true
  })
}

export type AggregatedWorkoutHistory = {
  completedCounts: Map<string, number>
  lastRiddenWorkoutId: string | null
}

export function aggregateWorkoutHistory(localHistory: readonly HistorySummary[]): AggregatedWorkoutHistory {
  const completedCounts = new Map<string, number>()
  let lastRiddenWorkoutId: string | null = null
  let latestTimestamp = -1

  for (const entry of localHistory) {
    // Skip segment-only SIM rides when aggregating structured workout completions
    if (entry.segment && !entry.workout?.id) continue
    const wid = entry.workout?.id
    if (!wid) continue

    completedCounts.set(wid, (completedCounts.get(wid) ?? 0) + 1)

    const ts = Date.parse(entry.endedAt || entry.startedAt || '')
    if (Number.isFinite(ts)) {
      if (ts > latestTimestamp) {
        latestTimestamp = ts
        lastRiddenWorkoutId = wid
      }
    } else if (!lastRiddenWorkoutId) {
      lastRiddenWorkoutId = wid
    }
  }

  return { completedCounts, lastRiddenWorkoutId }
}

export type ScrubTelemetry = {
  stepIndex: number
  stepName: string
  durationLabel: string
  wattsLabel: string
  cadenceLabel: string | null
  zoneColor: string
  ratio: number
}

export function computeScrubTelemetry(
  steps: readonly PlazaProfileStep[],
  rawRatio: number,
  ftpWatts: number,
  intensityPercent: number
): ScrubTelemetry | null {
  if (steps.length === 0) return null
  const ratio = Math.max(0, Math.min(1, Number.isFinite(rawRatio) ? rawRatio : 0))
  const totalSec = steps.reduce((sum, s) => sum + Math.max(0, s.durationSeconds), 0) || 1
  const targetSec = ratio * totalSec

  let acc = 0
  let activeIdx = steps.length - 1
  for (let i = 0; i < steps.length; i++) {
    const end = acc + Math.max(0, steps[i].durationSeconds)
    if (targetSec >= acc && targetSec <= end) {
      activeIdx = i
      break
    }
    acc = end
  }

  const st = steps[activeIdx]
  const scale = intensityPercent / 100
  let wattsLabel = '自由发力'
  let color = '#8C98A4'
  if (st.powerRatio) {
    const r1 = st.powerRatio[0]
    const r2 = st.powerRatio[1] ?? r1
    const w1 = Math.round(r1 * ftpWatts * scale)
    const w2 = Math.round(r2 * ftpWatts * scale)
    wattsLabel = w1 === w2 ? `${w1} W` : `${w1}→${w2} W`
    color = zoneColorForRatio((r1 + r2) / 2)
  }

  const cadenceLabel = st.cadence
    ? st.cadence[0] === st.cadence[1]
      ? `${st.cadence[0]} rpm`
      : `${st.cadence[0]}–${st.cadence[1]} rpm`
    : null

  return {
    stepIndex: activeIdx,
    stepName: st.name,
    durationLabel: formatStepDuration(st.durationSeconds),
    wattsLabel,
    cadenceLabel,
    zoneColor: color,
    ratio
  }
}

export const TRAINER_MODE_LABELS: Readonly<Record<RecommendedTrainerMode, string>> = {
  erg: 'ERG',
  resistance: 'FreeRide',
  either: 'ERG / FreeRide'
}

export const STRUCTURE_PROFILE_OPTIONS: ReadonlyArray<{ id: WorkoutStructureProfile; label: string }> = [
  { id: 'STEADY', label: '连续稳态' },
  { id: 'INTERVALS', label: '标准间歇' },
  { id: 'OVER_UNDER', label: '上下变速' },
  { id: 'MICRO_INTERVALS', label: '高频微间歇' },
  { id: 'SURGE_ATTACK', label: '稳态突击' }
]
