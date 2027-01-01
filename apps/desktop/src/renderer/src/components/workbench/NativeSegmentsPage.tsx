import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  formatPackAuthorSummary,
  getLocalizedPackName,
  type PackMode,
  type VerifiedPack
} from '../../../../shared/openPacks'
import { climbCategoryLabels, type CatalogSegment, type ClimbCategory } from '../../../../shared/segmentContracts'
import {
  getWorldAtmosphereSpec,
  resolveWorldAtmospherePreset,
  type SceneAtmospherePreferences
} from '../../../../shared/sceneWeather'
import { useSceneAtmospherePreferences } from '../../atmospherePreferences'
import {
  getSceneArt,
  resolveSceneVisualId,
  type SceneBadgeId
} from '../../assets/design-v2/sceneVisualRegistry'
import {
  PackAttributionDetail,
  PackSourceBadge
} from '../openPacks/PackAttributionBlock'
import type { OpenPacksHostController } from '../../openPacks/useOpenPacksHost'
import { AtmosphereIcon, SceneAtmospherePicker } from './SceneAtmospherePicker'
import { SceneBadge } from './SceneBadge'
import {
  MiniElevationSvg,
  SceneTelemetryVisual,
  type SceneTelemetryScrubSample
} from './SceneTelemetryVisual'
import {
  getSceneBadgeInfo,
  SCENE_METADATA,
  SCENE_ORDER
} from './workbenchTypes'
import {
  IconArrowRight,
  IconChevronLeft,
  IconChevronRight,
  IconPlay
} from './WorkbenchIcons'

export type SegmentWorldGalleryItem = {
  readonly worldKey: string
  readonly sceneId: SceneBadgeId
  readonly fullName: string
  readonly region: string
  readonly biome: string
  readonly tagline: string
  readonly description: string
  readonly keyClimbHighlight: string
  readonly accentColor: string
  readonly isFree: boolean
  readonly isLoop: boolean
  readonly terrain: 'climb' | 'rolling'
  readonly climbCategory: ClimbCategory
  readonly segments: CatalogSegment[]
  readonly defaultSegment: CatalogSegment | null
  readonly openPack?: VerifiedPack<'scene'>
  readonly customCoverSrc?: string
}

type WorldSpecEntry = {
  readonly worldKey: string
  readonly sceneId: SceneBadgeId
  readonly matchSegment: (seg: CatalogSegment) => boolean
  readonly fullName: string
  readonly region: string
  readonly biome: string
  readonly tagline: string
  readonly description: string
  readonly keyClimbHighlight: string
  readonly accentColor: string
  readonly isFree: boolean
  readonly isLoop: boolean
  readonly terrain: 'climb' | 'rolling'
  readonly fallbackCategory: ClimbCategory
}

export const FIVE_TIER_GRADE_LEGEND = [
  { label: '<1.5%', color: '#2B90D9' },
  { label: '1.5–4%', color: '#22A86B' },
  { label: '4–6.5%', color: '#E5B217' },
  { label: '6.5–9%', color: '#F06D2F' },
  { label: '≥9%', color: '#DC3545' }
] as const

export function estimateSegmentLoad(segment: CatalogSegment): number {
  const distKm = Math.max(0, segment.metrics.distanceMeters / 1000)
  const gainM = Math.max(0, segment.metrics.totalAscentMeters)
  return Math.max(18, Math.min(260, Math.round(distKm * 1.45 + (gainM / 100) * 8.5)))
}

export function formatEstimatedLoad(load: number): string {
  return `负荷 ${Math.max(0, Math.round(load))}`
}

function formatDurationClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.round(totalSeconds))
  const h = Math.floor(safe / 3600)
  const m = Math.floor((safe % 3600) / 60)
  const s = safe % 60
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

export function resolveSegmentBestTime(
  segment: CatalogSegment,
  localHistory: readonly { id?: string; title?: string; durationSeconds?: number }[]
): string {
  if (!localHistory.length) return '—'
  const idLower = segment.id.toLowerCase()
  const nameLower = segment.name.toLowerCase()
  let best: number | null = null
  for (const item of localHistory) {
    const dur = item.durationSeconds ?? 0
    if (dur < 60) continue
    const recId = (item.id ?? '').toLowerCase()
    const recTitle = (item.title ?? '').toLowerCase()
    if (recId.includes(idLower) || recTitle.includes(nameLower)) {
      if (best === null || dur < best) best = dur
    }
  }
  return best !== null ? formatDurationClock(best) : '—'
}

/**
 * All 11 built-in scenic worlds (Sayram Lake 16 km & Sayram Loop 86.8 km are
 * two distinct worlds sharing the Sayram badge; 11 worlds / 10 metallic medals).
 */
export const SEGMENT_WORLD_SPECS: readonly WorldSpecEntry[] = [
  {
    worldKey: 'longjing',
    sceneId: 'longjing',
    matchSegment: seg => resolveSceneVisualId(seg.worldBinding?.worldId ?? seg.id) === 'longjing',
    fullName: SCENE_METADATA.longjing.fullName,
    region: SCENE_METADATA.longjing.region,
    biome: SCENE_METADATA.longjing.biome,
    tagline: SCENE_METADATA.longjing.tagline,
    description: '西湖西南群山间的经典茶园双坡，穿行龙井村与翁家山竹林茶海，是杭州骑友最常打卡的节奏爬坡。',
    keyClimbHighlight: '十里琅珰发卡弯 9.4%',
    accentColor: '#2D8A6B',
    isFree: true,
    isLoop: false,
    terrain: 'climb',
    fallbackCategory: 'CAT_4'
  },
  {
    worldKey: 'dalusi',
    sceneId: 'dalusi',
    matchSegment: seg => resolveSceneVisualId(seg.worldBinding?.worldId ?? seg.id) === 'dalusi',
    fullName: SCENE_METADATA.dalusi.fullName,
    region: SCENE_METADATA.dalusi.region,
    biome: SCENE_METADATA.dalusi.biome,
    tagline: SCENE_METADATA.dalusi.tagline,
    description: '莫干山余脉竹海秘境长坡，弯道舒缓流畅、林荫清幽，适合作为节奏耐力与持续爬坡的试金石。',
    keyClimbHighlight: '径山寺前连续 S 弯 8.2%',
    accentColor: '#22A86B',
    isFree: false,
    isLoop: false,
    terrain: 'climb',
    fallbackCategory: 'CAT_2'
  },
  {
    worldKey: 'qiandaohu',
    sceneId: 'qiandaohu',
    matchSegment: seg => resolveSceneVisualId(seg.worldBinding?.worldId ?? seg.id) === 'qiandaohu',
    fullName: SCENE_METADATA.qiandaohu.fullName,
    region: SCENE_METADATA.qiandaohu.region,
    biome: SCENE_METADATA.qiandaohu.biome,
    tagline: SCENE_METADATA.qiandaohu.tagline,
    description: '碧水连桥的环湖丘陵走廊，短促起伏交替不断，兼顾高速巡航与有氧甜区节奏训练。',
    keyClimbHighlight: '淳杨线临水丘陵波浪 5.8%',
    accentColor: '#2B90D9',
    isFree: false,
    isLoop: false,
    terrain: 'rolling',
    fallbackCategory: 'ROLLING'
  },
  {
    worldKey: 'tianhuangping',
    sceneId: 'tianhuangping',
    matchSegment: seg => resolveSceneVisualId(seg.worldBinding?.worldId ?? seg.id) === 'tianhuangping',
    fullName: SCENE_METADATA.tianhuangping.fullName,
    region: SCENE_METADATA.tianhuangping.region,
    biome: SCENE_METADATA.tianhuangping.biome,
    tagline: SCENE_METADATA.tianhuangping.tagline,
    description: '长三角最具盛名的十八弯盘山长坡，从山脚竹海直登江南天池，连续高坡检验耐力与配速。',
    keyClimbHighlight: '十八弯天池蓄能坝顶 10.6%',
    accentColor: '#F06D2F',
    isFree: false,
    isLoop: false,
    terrain: 'climb',
    fallbackCategory: 'CAT_1'
  },
  {
    worldKey: 'laoshan',
    sceneId: 'laoshan',
    matchSegment: seg => resolveSceneVisualId(seg.worldBinding?.worldId ?? seg.id) === 'laoshan',
    fullName: SCENE_METADATA.laoshan.fullName,
    region: SCENE_METADATA.laoshan.region,
    biome: SCENE_METADATA.laoshan.biome,
    tagline: SCENE_METADATA.laoshan.tagline,
    description: '左手碧海右手奇峰的北方最美滨海盘山路，海风与陡坡交织，一路爬升至劈石口垭口。',
    keyClimbHighlight: '流清河沿海爬升至劈石口 8.9%',
    accentColor: '#0E7490',
    isFree: false,
    isLoop: false,
    terrain: 'climb',
    fallbackCategory: 'CAT_3'
  },
  {
    worldKey: 'jietaisi',
    sceneId: 'jietaisi',
    matchSegment: seg => resolveSceneVisualId(seg.worldBinding?.worldId ?? seg.id) === 'jietaisi',
    fullName: SCENE_METADATA.jietaisi.fullName,
    region: SCENE_METADATA.jietaisi.region,
    biome: SCENE_METADATA.jietaisi.biome,
    tagline: SCENE_METADATA.jietaisi.tagline,
    description: '京西车友耳熟能详的短陡阈值拉练圣地，坡度干脆利落，适合测试 20 分钟爬坡功率表现。',
    keyClimbHighlight: '戒台寺山门前直道 10.1%',
    accentColor: '#D97706',
    isFree: false,
    isLoop: false,
    terrain: 'climb',
    fallbackCategory: 'CAT_3'
  },
  {
    worldKey: 'miaofengshan',
    sceneId: 'miaofengshan',
    matchSegment: seg => resolveSceneVisualId(seg.worldBinding?.worldId ?? seg.id) === 'miaofengshan',
    fullName: SCENE_METADATA.miaofengshan.fullName,
    region: SCENE_METADATA.miaofengshan.region,
    biome: SCENE_METADATA.miaofengshan.biome,
    tagline: SCENE_METADATA.miaofengshan.tagline,
    description: '从牌楼一路攀升至金顶的 20 公里华北朝圣长坡，前半程稳扎稳打，涧沟村后直面真正考验。',
    keyClimbHighlight: '涧沟村至金顶牌楼终段 9.8%',
    accentColor: '#DC3545',
    isFree: false,
    isLoop: false,
    terrain: 'climb',
    fallbackCategory: 'CAT_1'
  },
  {
    worldKey: 'sayram-lake',
    sceneId: 'sayram',
    matchSegment: seg => {
      const wid = (seg.worldBinding?.worldId ?? seg.id).toLowerCase()
      return wid.includes('sayram-lake')
    },
    fullName: '新疆 · 赛里木湖湖岸',
    region: '新疆博州',
    biome: '雪山圣湖',
    tagline: '16 km 高原湖岸精华线 · 雪山倒影与轻起伏巡航',
    description: '16 公里大西洋最后一滴眼泪湖岸精华，雪山倒映湛蓝湖面，低坡高速巡航与甜区拉练的梦幻路线。',
    keyClimbHighlight: '点将台至西海草原 4.6%',
    accentColor: '#1D4ED8',
    isFree: false,
    isLoop: false,
    terrain: 'rolling',
    fallbackCategory: 'ROLLING'
  },
  {
    worldKey: 'sayram-loop',
    sceneId: 'sayram',
    matchSegment: seg => {
      const wid = (seg.worldBinding?.worldId ?? seg.id).toLowerCase()
      return wid.includes('sayram-loop') || (resolveSceneVisualId(wid) === 'sayram' && !wid.includes('sayram-lake'))
    },
    fullName: '新疆 · 赛里木湖环湖',
    region: '新疆博州',
    biome: '圣湖大环线',
    tagline: '86.8 km 单向环湖闭环 · 长距离有氧耐力朝圣路线',
    description: '86.8 公里完整单向环湖闭环，贯穿草原、雪峰与蓝冰湖岸，为长距离耐力骑行打造的史诗级路线。',
    keyClimbHighlight: '松树头观景垭口 7.4%',
    accentColor: '#0284C7',
    isFree: false,
    isLoop: true,
    terrain: 'rolling',
    fallbackCategory: 'ROLLING'
  },
  {
    worldKey: 'alpe-dhuez',
    sceneId: 'alpe-dhuez',
    matchSegment: seg => resolveSceneVisualId(seg.worldBinding?.worldId ?? seg.id) === 'alpe-dhuez',
    fullName: SCENE_METADATA['alpe-dhuez'].fullName,
    region: SCENE_METADATA['alpe-dhuez'].region,
    biome: SCENE_METADATA['alpe-dhuez'].biome,
    tagline: SCENE_METADATA['alpe-dhuez'].tagline,
    description: '环法殿堂级 21 弯阿尔卑斯 HC 终极爬坡，每过一道弯牌都在丈量意志与推重比的极限。',
    keyClimbHighlight: '21 道传奇发卡弯 11.5%',
    accentColor: '#E11D48',
    isFree: false,
    isLoop: false,
    terrain: 'climb',
    fallbackCategory: 'HC'
  },
  {
    worldKey: 'wuzhishan',
    sceneId: 'wuzhishan',
    matchSegment: seg => resolveSceneVisualId(seg.worldBinding?.worldId ?? seg.id) === 'wuzhishan',
    fullName: SCENE_METADATA.wuzhishan.fullName,
    region: SCENE_METADATA.wuzhishan.region,
    biome: SCENE_METADATA.wuzhishan.biome,
    tagline: SCENE_METADATA.wuzhishan.tagline,
    description: '穿越热带雨林秘境的阿陀岭四季长坡，林荫绵密、坡度绵长，冬季室内拉练的绝佳海岛路线。',
    keyClimbHighlight: '阿陀岭雨林盘山段 8.6%',
    accentColor: '#15803D',
    isFree: false,
    isLoop: false,
    terrain: 'climb',
    fallbackCategory: 'CAT_2'
  }
]

function buildProceduralSceneArt(_title: string, accent: string, isHairpins: boolean): string {
  const ridgePath = isHairpins
    ? 'M0 240 L70 185 L140 205 L230 135 L310 165 L400 90 L480 128 L570 72 L640 110 L640 320 L0 320 Z'
    : 'M0 250 L110 210 L240 170 L390 120 L530 92 L640 80 L640 320 L0 320 Z'
  const roadPath = isHairpins
    ? 'M30 296 C150 260, 120 220, 260 205 C390 190, 320 148, 495 130'
    : 'M24 298 C180 265, 340 200, 560 128'
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 320">` +
    `<defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#0F172A"/><stop offset="55%" stop-color="#1E293B"/><stop offset="100%" stop-color="#334155"/></linearGradient></defs>` +
    `<rect width="640" height="320" fill="url(#sky)"/>` +
    `<circle cx="520" cy="68" r="28" fill="${accent}" fill-opacity="0.32"/>` +
    `<path d="${ridgePath}" fill="#1E293B" stroke="${accent}" stroke-opacity="0.45" stroke-width="2"/>` +
    `<path d="${roadPath}" fill="none" stroke="${accent}" stroke-width="5" stroke-linecap="round"/>` +
    `</svg>`
  return `data:image/svg+xml,${encodeURIComponent(svg)}`
}

function buildOpenSceneGalleryItem(
  pack: VerifiedPack<'scene'>,
  catalogSegments: readonly CatalogSegment[]
): SegmentWorldGalleryItem {
  const matchedSeg =
    catalogSegments.find(s => s.id === pack.segmentId || s.id === pack.segment?.id) ??
    pack.segment ??
    null
  const title = getLocalizedPackName(pack.manifest.name, matchedSeg?.name ?? pack.manifest.id)
  const worldName = getLocalizedPackName(pack.entry.world.name, title)
  const isHairpins =
    pack.path.includes('hairpin') ||
    pack.manifest.id.includes('hairpin') ||
    (matchedSeg?.id.includes('hairpin') ?? false)
  const accentColor = isHairpins ? '#0E7490' : '#0369A1'
  const distKm = matchedSeg ? (matchedSeg.metrics.distanceMeters / 1000).toFixed(1) : '—'
  const gradePct = matchedSeg ? matchedSeg.metrics.avgGradePercent.toFixed(1) : '—'
  const category = matchedSeg?.metrics.climbCategory ?? 'CAT_4'
  const isLoop = pack.entry.segments.some(s => s.topology === 'loop')
  return {
    worldKey: pack.segmentId ?? pack.manifest.id,
    sceneId: isHairpins ? 'alpe-dhuez' : 'longjing',
    fullName: title,
    region: matchedSeg?.region || worldName,
    biome: pack.source === 'local' ? '社区开放场景' : '开放示范场景',
    tagline: `${distKm} km · 均坡 ${gradePct}% · 相对坐标纯数学路线`,
    description:
      pack.manifest.contributionNote ||
      matchedSeg?.description ||
      `${title} 开放场景包，支持离线骑行与完整署名展示。`,
    keyClimbHighlight: matchedSeg
      ? `最大坡度 ${matchedSeg.metrics.maxGradePercent.toFixed(1)}% · ${matchedSeg.sectors.length} 分段`
      : '声明式开放场景',
    accentColor,
    isFree: true,
    isLoop,
    terrain: category === 'ROLLING' ? 'rolling' : 'climb',
    climbCategory: category,
    segments: matchedSeg ? [matchedSeg] : [],
    defaultSegment: matchedSeg,
    openPack: pack,
    customCoverSrc: buildProceduralSceneArt(title, accentColor, isHairpins)
  }
}

export interface BuildSegmentGalleryOptions {
  readonly openScenePacks?: readonly VerifiedPack<'scene'>[]
  readonly packMode?: PackMode
}

export function buildSegmentWorldGalleryItems(
  segments: readonly CatalogSegment[],
  options: BuildSegmentGalleryOptions = {}
): SegmentWorldGalleryItem[] {
  const openScenePacks = options.openScenePacks ?? []
  const packMode = options.packMode ?? 'official'

  if (packMode === 'demo') {
    if (openScenePacks.length > 0) {
      return openScenePacks.map(pack => buildOpenSceneGalleryItem(pack, segments))
    }
    return segments.map(seg => {
      const isHairpins = seg.id.includes('hairpin')
      const accentColor = isHairpins ? '#0E7490' : '#0369A1'
      return {
        worldKey: seg.id,
        sceneId: isHairpins ? 'alpe-dhuez' : 'longjing',
        fullName: seg.name,
        region: seg.region,
        biome: '开放示范场景',
        tagline: `${(seg.metrics.distanceMeters / 1000).toFixed(1)} km · 均坡 ${seg.metrics.avgGradePercent.toFixed(1)}%`,
        description: seg.description,
        keyClimbHighlight: `最大坡度 ${seg.metrics.maxGradePercent.toFixed(1)}%`,
        accentColor,
        isFree: true,
        isLoop: false,
        terrain: seg.metrics.climbCategory === 'ROLLING' ? 'rolling' : 'climb',
        climbCategory: seg.metrics.climbCategory,
        segments: [seg],
        defaultSegment: seg,
        customCoverSrc: buildProceduralSceneArt(seg.name, accentColor, isHairpins)
      }
    })
  }

  // Official mode: match world-bound official segments without any prefix hard-filter.
  const worldBoundSegments = segments.filter(seg => Boolean(seg.worldBinding))
  const officialItems: SegmentWorldGalleryItem[] = SEGMENT_WORLD_SPECS.map(spec => {
    const matched = worldBoundSegments
      .filter(spec.matchSegment)
      .sort((a, b) => {
        const aClassic = a.id.includes('loop-full') || a.id.includes('classic') || a.id === 'csp-synth-short-climb' ? 1 : 0
        const bClassic = b.id.includes('loop-full') || b.id.includes('classic') || b.id === 'csp-synth-short-climb' ? 1 : 0
        if (aClassic !== bClassic) return bClassic - aClassic
        return b.metrics.distanceMeters - a.metrics.distanceMeters
      })
    const defaultSegment = matched[0] ?? null
    return {
      worldKey: defaultSegment?.worldBinding?.worldId ?? spec.worldKey,
      sceneId: spec.sceneId,
      fullName: spec.fullName,
      region: defaultSegment?.region || spec.region,
      biome: spec.biome,
      tagline: spec.tagline,
      description: spec.description,
      keyClimbHighlight: spec.keyClimbHighlight,
      accentColor: spec.accentColor,
      isFree: spec.isFree,
      isLoop: spec.isLoop || matched.some(s => s.id.includes('loop')),
      terrain: spec.terrain,
      climbCategory: defaultSegment?.metrics.climbCategory ?? spec.fallbackCategory,
      segments: matched,
      defaultSegment
    }
  })

  if (openScenePacks.length === 0) {
    // If only non-world-bound segments were supplied (e.g. demo catalog without openPacks arg), surface them directly.
    if (worldBoundSegments.length === 0 && segments.length > 0) {
      return segments.map(seg => {
        const isHairpins = seg.id.includes('hairpin')
        const accentColor = isHairpins ? '#0E7490' : '#0369A1'
        return {
          worldKey: seg.id,
          sceneId: isHairpins ? 'alpe-dhuez' : 'longjing',
          fullName: seg.name,
          region: seg.region,
          biome: '开放示范场景',
          tagline: `${(seg.metrics.distanceMeters / 1000).toFixed(1)} km · 均坡 ${seg.metrics.avgGradePercent.toFixed(1)}%`,
          description: seg.description,
          keyClimbHighlight: `最大坡度 ${seg.metrics.maxGradePercent.toFixed(1)}%`,
          accentColor,
          isFree: true,
          isLoop: false,
          terrain: seg.metrics.climbCategory === 'ROLLING' ? 'rolling' : 'climb',
          climbCategory: seg.metrics.climbCategory,
          segments: [seg],
          defaultSegment: seg,
          customCoverSrc: buildProceduralSceneArt(seg.name, accentColor, isHairpins)
        }
      })
    }
    return officialItems
  }

  const seenKeys = new Set(officialItems.map(item => item.worldKey))
  const openItems = openScenePacks
    .filter(pack => pack.source !== 'demo' && !pack.segmentId?.startsWith('csp-synth-'))
    .map(pack => buildOpenSceneGalleryItem(pack, segments))
    .filter(item => !seenKeys.has(item.worldKey))
  return [...officialItems, ...openItems]
}

type MonotonicFlipRect = { left: number; top: number; width: number; height: number }
type MonotonicFlipState = {
  world: SegmentWorldGalleryItem
  startRect: MonotonicFlipRect
  endRect: MonotonicFlipRect | null
  landing: boolean
}

export type SegmentsBrowseMode = 'spatial' | 'list'
export type SegmentsTerrainFilter = 'all' | 'climb' | 'rolling'

export type NativeSegmentsPageProps = {
  segments: CatalogSegment[]
  earnedScenes: ReadonlySet<string>
  localHistory?: readonly { id?: string; title?: string; durationSeconds?: number }[]
  openPacks?: OpenPacksHostController
  launchModalOpen?: boolean
  medalsSheetOpen?: boolean
  activityActive?: boolean
  qualityPreset?: 'low' | 'standard' | 'high'
  isConstrainedGraphicsRuntime?: boolean
  atmospherePreferences?: Readonly<SceneAtmospherePreferences> | null
  onPersistAtmospherePreferences?(next: SceneAtmospherePreferences): void
  onOpenMedalsSheet(): void
  onSelectScene(sceneId: SceneBadgeId, initialSegmentId?: string, initialAtmosphereId?: string | null): void
  onRoamSegment?(segment: CatalogSegment, atmosphereId?: string | null): void
  initialBrowseMode?: SegmentsBrowseMode
  initialDetailWorldKey?: string | null
}

export function NativeSegmentsPage({
  segments,
  earnedScenes,
  localHistory = [],
  openPacks,
  launchModalOpen = false,
  medalsSheetOpen = false,
  activityActive = false,
  qualityPreset = 'high',
  isConstrainedGraphicsRuntime = false,
  atmospherePreferences,
  onPersistAtmospherePreferences,
  onOpenMedalsSheet,
  onSelectScene,
  onRoamSegment,
  initialBrowseMode = 'spatial',
  initialDetailWorldKey = null
}: NativeSegmentsPageProps) {
  const { preferences: atmoPrefs, setWorldAtmosphere } = useSceneAtmospherePreferences(
    atmospherePreferences,
    onPersistAtmospherePreferences
  )
  const [browseMode, setBrowseMode] = useState<SegmentsBrowseMode>(initialBrowseMode)
  const [terrainFilter, setTerrainFilter] = useState<SegmentsTerrainFilter>('all')
  const [searchQuery, setSearchQuery] = useState('')
  const [favoriteWorldKeys, setFavoriteWorldKeys] = useState<Set<string>>(() => new Set())
  const [activeWorldIdx, setActiveWorldIdx] = useState(0)
  const [detailWorldKey, setDetailWorldKey] = useState<string | null>(initialDetailWorldKey)
  const [selectedSubSegmentId, setSelectedSubSegmentId] = useState<string | null>(null)
  const [liveScrub, setLiveScrub] = useState<SceneTelemetryScrubSample | null>(null)
  const [dragOffsetPx, setDragOffsetPx] = useState(0)
  const [isDragging, setIsDragging] = useState(false)
  const [flipFlight, setFlipFlight] = useState<MonotonicFlipState | null>(null)

  const wheelAccumRef = useRef(0)
  const wheelLastSnapRef = useRef(0)
  const wheelResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const suppressCardClickRef = useRef(false)
  const flipTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const cardRefs = useRef<Map<string, HTMLButtonElement>>(new Map())
  const l2AnchorRef = useRef<HTMLDivElement | null>(null)
  const dragRef = useRef<{
    pointerId: number
    startX: number
    startY: number
    lastX: number
    lastTime: number
    velocityX: number
    dragging: boolean
    lockedVertical: boolean
  } | null>(null)

  useEffect(() => () => {
    if (flipTimerRef.current) clearTimeout(flipTimerRef.current)
    if (wheelResetTimerRef.current) clearTimeout(wheelResetTimerRef.current)
  }, [])

  const openScenePacks = openPacks?.loaded.scenes.list()
  const packMode = openPacks?.mode ?? 'official'
  const allWorlds = useMemo(
    () => buildSegmentWorldGalleryItems(segments, { openScenePacks, packMode }),
    [segments, openScenePacks, packMode]
  )
  const resolveWorldCover = (world: SegmentWorldGalleryItem) =>
    world.customCoverSrc ?? getSceneArt(world.sceneId)

  const filteredWorlds = useMemo(() => {
    const q = browseMode === 'list' ? searchQuery.trim().toLowerCase() : ''
    return allWorlds.filter(w => {
      if (terrainFilter === 'climb' && w.terrain !== 'climb') return false
      if (terrainFilter === 'rolling' && w.terrain !== 'rolling') return false
      if (q) {
        const hay = `${w.fullName} ${w.region} ${w.biome} ${w.tagline} ${w.description}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [allWorlds, terrainFilter, browseMode, searchQuery])

  const safeWorldIdx = filteredWorlds.length > 0 ? Math.min(activeWorldIdx, filteredWorlds.length - 1) : 0
  const activeWorld = filteredWorlds[safeWorldIdx] ?? allWorlds[0]

  // Restore focused scene card from persisted Open Scene Pack selection on initial mount / pack reload.
  const syncedSceneKeyRef = useRef<string | null>(null)
  const selectedScenePackKey = openPacks?.selections.scene
    ? `${openPacks.selections.scene.source}:${openPacks.selections.scene.manifest.id}@${openPacks.selections.scene.manifest.version}:${openPacks.selections.scene.digest}`
    : null
  useEffect(() => {
    if (!selectedScenePackKey || selectedScenePackKey === syncedSceneKeyRef.current) return
    const idx = filteredWorlds.findIndex(
      w =>
        w.openPack &&
        `${w.openPack.source}:${w.openPack.manifest.id}@${w.openPack.manifest.version}:${w.openPack.digest}` ===
          selectedScenePackKey
    )
    if (idx >= 0) {
      syncedSceneKeyRef.current = selectedScenePackKey
      setActiveWorldIdx(idx)
    }
  }, [selectedScenePackKey, filteredWorlds])

  const selectWorldCard = useCallback(
    (idx: number) => {
      const clamped = Math.max(0, Math.min(filteredWorlds.length - 1, idx))
      setActiveWorldIdx(clamped)
      const target = filteredWorlds[clamped]
      if (target?.openPack && openPacks && !openPacks.frozen) {
        syncedSceneKeyRef.current = `${target.openPack.source}:${target.openPack.manifest.id}@${target.openPack.manifest.version}:${target.openPack.digest}`
        void openPacks.selectPack('scene', target.openPack.key)
      }
    },
    [filteredWorlds, openPacks]
  )

  const detailWorldIdx = useMemo(
    () => (detailWorldKey ? allWorlds.findIndex(w => w.worldKey === detailWorldKey) : -1),
    [detailWorldKey, allWorlds]
  )
  const detailWorld = detailWorldIdx >= 0 ? allWorlds[detailWorldIdx] ?? null : null

  const detailSegment = useMemo(() => {
    if (!detailWorld) return null
    return (
      detailWorld.segments.find(s => s.id === selectedSubSegmentId) ??
      detailWorld.defaultSegment
    )
  }, [detailWorld, selectedSubSegmentId])

  const detailAtmosphereLookup = detailSegment?.worldBinding?.worldId ?? detailWorld?.worldKey ?? detailWorld?.sceneId ?? null
  const detailAtmosphereSpec = useMemo(
    () => getWorldAtmosphereSpec(detailAtmosphereLookup),
    [detailAtmosphereLookup]
  )
  const detailAtmospherePreset = useMemo(
    () => resolveWorldAtmospherePreset(detailAtmosphereLookup, null, atmoPrefs),
    [detailAtmosphereLookup, atmoPrefs]
  )

  const activeWorldLookup = activeWorld?.defaultSegment?.worldBinding?.worldId ?? activeWorld?.worldKey ?? activeWorld?.sceneId ?? null
  const activeWorldAtmosphereSpec = useMemo(
    () => getWorldAtmosphereSpec(activeWorldLookup),
    [activeWorldLookup]
  )
  const activeWorldAtmospherePreset = useMemo(
    () => resolveWorldAtmospherePreset(activeWorldLookup, null, atmoPrefs),
    [activeWorldLookup, atmoPrefs]
  )

  const earnedCount = useMemo(
    () => SCENE_ORDER.filter(id => earnedScenes.has(id)).length,
    [earnedScenes]
  )

  const toggleFavorite = useCallback((worldKey: string) => {
    setFavoriteWorldKeys(prev => {
      const next = new Set(prev)
      if (next.has(worldKey)) next.delete(worldKey)
      else next.add(worldKey)
      return next
    })
  }, [])

  // Strictly monotonic 0px-dip FLIP transition from L1 card directly to L2 top-left anchor slot
  const enterWorldDetail = useCallback(
    (world: SegmentWorldGalleryItem, sourceEl?: HTMLElement | null, preselectAtmosphereId?: string | null) => {
      if (preselectAtmosphereId) {
        const lookup = world.defaultSegment?.worldBinding?.worldId ?? world.worldKey ?? world.sceneId
        setWorldAtmosphere(lookup, preselectAtmosphereId)
      }
      if (world.openPack && openPacks && !openPacks.frozen) {
        syncedSceneKeyRef.current = `${world.openPack.source}:${world.openPack.manifest.id}@${world.openPack.manifest.version}:${world.openPack.digest}`
        void openPacks.selectPack('scene', world.openPack.key)
      }
      if (flipTimerRef.current) {
        clearTimeout(flipTimerRef.current)
        flipTimerRef.current = null
      }
      const rect = sourceEl?.getBoundingClientRect() ?? cardRefs.current.get(world.worldKey)?.getBoundingClientRect() ?? null
      setSelectedSubSegmentId(world.defaultSegment?.id ?? null)
      setLiveScrub(null)
      setDetailWorldKey(world.worldKey)

    if (!rect || rect.width <= 0 || rect.height <= 0) {
      setFlipFlight(null)
      return
    }

    const startRect: MonotonicFlipRect = {
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height
    }
    setFlipFlight({ world, startRect, endRect: null, landing: false })

    const triggerLanding = () => {
      const anchor = l2AnchorRef.current
      if (!anchor) {
        setFlipFlight(null)
        return
      }
      const target = anchor.getBoundingClientRect()
      if (target.width <= 0 || target.height <= 0) {
        setFlipFlight(null)
        return
      }
      setFlipFlight(prev =>
        prev
          ? {
              ...prev,
              landing: true,
              endRect: {
                left: target.left,
                top: target.top,
                width: target.width,
                height: target.height
              }
            }
          : null
      )
    }

    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => requestAnimationFrame(triggerLanding))
    } else {
      triggerLanding()
    }

    flipTimerRef.current = setTimeout(() => {
      flipTimerRef.current = null
      setFlipFlight(null)
    }, 360)
  }, [])

  const switchDetailWorld = useCallback((delta: number) => {
    if (allWorlds.length <= 1 || detailWorldIdx < 0) return
    const nextIdx = (detailWorldIdx + delta + allWorlds.length) % allWorlds.length
    const nextWorld = allWorlds[nextIdx]
    if (!nextWorld) return
    setFlipFlight(null)
    setLiveScrub(null)
    setSelectedSubSegmentId(nextWorld.defaultSegment?.id ?? null)
    setDetailWorldKey(nextWorld.worldKey)
  }, [allWorlds, detailWorldIdx])

  const exitWorldDetail = useCallback(() => {
    if (flipTimerRef.current) {
      clearTimeout(flipTimerRef.current)
      flipTimerRef.current = null
    }
    setFlipFlight(null)
    setLiveScrub(null)
    setDetailWorldKey(null)
  }, [])

  // Keyboard navigation: Escape returns L2 -> L1; Left/Right switches worlds in L1 spatial gallery
  useEffect(() => {
    if (typeof window === 'undefined' || launchModalOpen || medalsSheetOpen) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return
      if (e.key === 'Escape' && detailWorldKey) {
        e.preventDefault()
        exitWorldDetail()
        return
      }
      if (!detailWorldKey && browseMode === 'spatial' && filteredWorlds.length > 1) {
        if (e.key === 'ArrowRight') {
          e.preventDefault()
          setActiveWorldIdx(i => Math.min(filteredWorlds.length - 1, i + 1))
        } else if (e.key === 'ArrowLeft') {
          e.preventDefault()
          setActiveWorldIdx(i => Math.max(0, i - 1))
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [detailWorldKey, browseMode, filteredWorlds.length, launchModalOpen, medalsSheetOpen, exitWorldDetail])

  // Trackpad & mouse wheel accumulated momentum snap in L1 spatial gallery (prevents macOS inertia multi-skip)
  const handleGalleryWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (filteredWorlds.length <= 1) return
    const dominantX =
      Math.abs(e.deltaX) >= Math.abs(e.deltaY)
        ? e.deltaX
        : e.shiftKey
          ? e.deltaY
          : 0
    if (Math.abs(dominantX) < 1) return

    if (wheelResetTimerRef.current) clearTimeout(wheelResetTimerRef.current)
    wheelResetTimerRef.current = setTimeout(() => {
      wheelAccumRef.current = 0
    }, 160)

    const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
    if (now - wheelLastSnapRef.current < 220) return

    wheelAccumRef.current += dominantX
    if (Math.abs(wheelAccumRef.current) < 48) return

    const dir = wheelAccumRef.current > 0 ? 1 : -1
    wheelAccumRef.current = 0
    wheelLastSnapRef.current = now
    selectWorldCard(safeWorldIdx + dir)
  }

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (filteredWorlds.length <= 1) return
    if (e.button !== 0 && e.pointerType === 'mouse') return
    if ((e.target as HTMLElement | null)?.closest('.cs-seg-arrow')) return
    suppressCardClickRef.current = false
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastTime: performance.now(),
      velocityX: 0,
      dragging: false,
      lockedVertical: false
    }
  }

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current
    if (!d || e.pointerId !== d.pointerId) return
    const rawDx = e.clientX - d.startX
    const rawDy = e.clientY - d.startY
    if (!d.dragging) {
      if (d.lockedVertical) return
      if (Math.abs(rawDy) > 10 && Math.abs(rawDy) > Math.abs(rawDx)) {
        d.lockedVertical = true
        return
      }
      if (Math.abs(rawDx) > 8) {
        d.dragging = true
        suppressCardClickRef.current = true
        setIsDragging(true)
        e.currentTarget.setPointerCapture?.(e.pointerId)
      } else {
        return
      }
    }
    const now = performance.now()
    const dt = Math.max(1, now - d.lastTime)
    d.velocityX = d.velocityX * 0.4 + ((e.clientX - d.lastX) / dt) * 0.6
    d.lastX = e.clientX
    d.lastTime = now
    const atLeftEdge = safeWorldIdx === 0 && rawDx > 0
    const atRightEdge = safeWorldIdx >= filteredWorlds.length - 1 && rawDx < 0
    const damped = atLeftEdge || atRightEdge ? rawDx * 0.28 : rawDx
    setDragOffsetPx(Math.max(-360, Math.min(360, damped)))
  }

  const finishDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current
    if (!d || e.pointerId !== d.pointerId) return
    dragRef.current = null
    if (!d.dragging) return
    try {
      e.currentTarget.releasePointerCapture?.(e.pointerId)
    } catch {
      // Ignore capture errors
    }
    setIsDragging(false)
    if (safeWorldIdx < filteredWorlds.length - 1 && (dragOffsetPx < -56 || d.velocityX < -0.35)) {
      selectWorldCard(safeWorldIdx + 1)
    } else if (safeWorldIdx > 0 && (dragOffsetPx > 56 || d.velocityX > 0.35)) {
      selectWorldCard(safeWorldIdx - 1)
    }
    setDragOffsetPx(0)
    setTimeout(() => {
      suppressCardClickRef.current = false
    }, 0)
  }

  // Compute monotonic 0px-dip FLIP ghost transform
  const flipGhostStyle = useMemo<React.CSSProperties | null>(() => {
    if (!flipFlight) return null
    const { startRect, endRect, landing } = flipFlight
    if (landing && endRect) {
      const dx = endRect.left - startRect.left
      const dy = endRect.top - startRect.top
      const sx = endRect.width / startRect.width
      const sy = endRect.height / startRect.height
      return {
        left: `${startRect.left.toFixed(1)}px`,
        top: `${startRect.top.toFixed(1)}px`,
        width: `${startRect.width.toFixed(1)}px`,
        height: `${startRect.height.toFixed(1)}px`,
        transformOrigin: 'top left',
        transform: `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`,
        transition: 'transform 340ms cubic-bezier(0.22, 1, 0.36, 1)'
      }
    }
    return {
      left: `${startRect.left.toFixed(1)}px`,
      top: `${startRect.top.toFixed(1)}px`,
      width: `${startRect.width.toFixed(1)}px`,
      height: `${startRect.height.toFixed(1)}px`,
      transformOrigin: 'top left',
      transform: 'translate3d(0px, 0px, 0) scale(1, 1)',
      transition: 'none'
    }
  }, [flipFlight])

  const detailRouteLoad = detailSegment ? estimateSegmentLoad(detailSegment) : 0
  const detailBestTime = detailSegment ? resolveSegmentBestTime(detailSegment, localHistory) : '—'
  const scrubCumLoad = liveScrub
    ? Math.max(0, Math.min(detailRouteLoad, Math.round(detailRouteLoad * liveScrub.fraction)))
    : detailRouteLoad

  return (
    <section className="cs-seg-page" aria-label="赛段" data-testid="native-segments-page">
      {/* Minimal Top Bar: Spatial | List + Terrain Filter + Search (List) + Restrained 🏅 X/10 Pill */}
      <header className="wb-subbar cs-channel-subbar cs-seg-topbar">
        <div className="cs-channel-subbar__left">
          <h1 className="cs-channel-title">赛段</h1>

          <div className="wb-view-toggle" role="group" aria-label="赛段浏览模式" data-testid="seg-mode-switch">
            <button
              type="button"
              className={browseMode === 'spatial' ? 'wb-view-btn wb-view-btn--on' : 'wb-view-btn'}
              onClick={() => {
                setBrowseMode('spatial')
              }}
              aria-pressed={browseMode === 'spatial'}
              data-testid="seg-mode-spatial"
            >
              空间探索
            </button>
            <button
              type="button"
              className={browseMode === 'list' ? 'wb-view-btn wb-view-btn--on' : 'wb-view-btn'}
              onClick={() => {
                exitWorldDetail()
                setBrowseMode('list')
              }}
              aria-pressed={browseMode === 'list'}
              data-testid="seg-mode-list"
            >
              列表筛选
            </button>
          </div>

          {!detailWorld && (
            <div className="cs-seg-terrain-filters" role="group" aria-label="地形筛选">
              {(
                [
                  ['all', `全部 (${allWorlds.length})`],
                  ['climb', '爬坡标尺'],
                  ['rolling', '湖岛起伏']
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  className={terrainFilter === id ? 'wb-chip wb-chip--on' : 'wb-chip'}
                  onClick={() => {
                    setTerrainFilter(id)
                    setActiveWorldIdx(0)
                  }}
                  data-testid={`seg-filter-${id}`}
                >
                  {label}
                </button>
              ))}
            </div>
          )}

          {packMode !== 'demo' && (
            <button
              type="button"
              className="cs-medals-pill"
              onClick={onOpenMedalsSheet}
              title="打开 10 枚赛段完赛勋章墙"
              data-testid="segments-medals-pill"
            >
              <span aria-hidden="true">🏅</span>
              <span data-testid="segments-medals-count">
                {earnedCount}/{SCENE_ORDER.length}
              </span>
            </button>
          )}

          {!detailWorld && browseMode === 'list' && (
            <input
              type="search"
              className="cs-seg-list-search"
              placeholder="搜索赛段 / 地区…"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              aria-label="搜索赛段"
              data-testid="seg-list-search"
            />
          )}
        </div>
      </header>

      {/* Spatial Mode L2: 2-Column Detail Stage matching riding-hub-demo */}
      {detailWorld ? (
        <div key="seg-l2" className="cs-seg-l2" data-testid="segments-layer2" data-world-key={detailWorld.worldKey}>
          <div className="cs-seg-l2__grid">
            {/* LEFT COLUMN: Poster with overlaid `← 赛段广场` & `< >` + Stacked `赛段抽卡槽` */}
            <aside className="cs-seg-l2__left-col">
              <div
                ref={l2AnchorRef}
                className={flipFlight ? 'cs-seg-l2__poster is-hidden' : 'cs-seg-l2__poster'}
                data-testid="seg-l2-anchor"
                data-atmosphere-id={detailAtmospherePreset?.id ?? ''}
              >
                <img
                  src={resolveWorldCover(detailWorld)}
                  alt={detailWorld.fullName}
                  className="cs-seg-l2__poster-img"
                  style={detailAtmospherePreset?.moodFilterCss ? { filter: detailAtmospherePreset.moodFilterCss } : undefined}
                />
                {detailAtmospherePreset?.moodVeilCss && (
                  <div
                    className="cs-seg-l2__poster-mood-veil"
                    style={{ background: detailAtmospherePreset.moodVeilCss }}
                    aria-hidden="true"
                    data-testid="seg-l2-mood-veil"
                  />
                )}
                <div className="cs-seg-l2__poster-scrim" />
                <div className="cs-seg-l2__poster-controls">
                  <button
                    type="button"
                    className="cs-seg-l2__poster-btn"
                    onClick={exitWorldDetail}
                    data-testid="seg-l2-back"
                  >
                    <IconChevronLeft size={14} />
                    <span>赛段广场</span>
                  </button>
                  <div className="cs-seg-l2__poster-nav">
                    {detailAtmospherePreset && detailAtmosphereSpec && detailAtmosphereSpec.presets.length >= 2 && (
                      <span
                        className={`cs-seg-l2__poster-atmo-badge is-tone-${detailAtmospherePreset.accentTone}`}
                        data-testid="seg-l2-poster-atmosphere"
                      >
                        <AtmosphereIcon iconId={detailAtmospherePreset.iconId} size={12} />
                        <span>{detailAtmospherePreset.label}</span>
                      </span>
                    )}
                    <button
                      type="button"
                      className="cs-seg-l2__poster-icon-btn"
                      onClick={() => switchDetailWorld(-1)}
                      aria-label="上一座赛段世界"
                      data-testid="seg-l2-prev-world"
                    >
                      <IconChevronLeft size={14} />
                    </button>
                    <button
                      type="button"
                      className="cs-seg-l2__poster-icon-btn"
                      onClick={() => switchDetailWorld(1)}
                      aria-label="下一座赛段世界"
                      data-testid="seg-l2-next-world"
                    >
                      <IconChevronRight size={14} />
                    </button>
                  </div>
                </div>
                <div className="cs-seg-l2__poster-foot">
                  <strong>{detailWorld.fullName}</strong>
                  <span data-testid="seg-l2-poster-caption">
                    {detailAtmospherePreset
                      ? detailAtmospherePreset.caption
                      : `${detailWorld.region} · ${detailWorld.biome} · ${detailWorldIdx + 1}/${allWorlds.length}`}
                  </span>
                </div>
              </div>

              {detailAtmosphereSpec && detailAtmosphereSpec.presets.length >= 2 && (
                <div className="cs-seg-l2__atmosphere-box" data-testid="seg-l2-atmosphere-box">
                  <SceneAtmospherePicker
                    spec={detailAtmosphereSpec}
                    selectedId={detailAtmospherePreset?.id}
                    onSelect={preset => setWorldAtmosphere(detailAtmosphereLookup, preset.id)}
                    variant="compact"
                    qualityPreset={qualityPreset}
                    isConstrainedRuntime={isConstrainedGraphicsRuntime}
                    showMemoryHint
                    testIdPrefix="seg-l2-atmosphere"
                  />
                </div>
              )}

              <div className="cs-seg-l2__slot-header">
                <strong>赛段抽卡槽</strong>
                <span>{detailWorld.segments.length} 条可选路线</span>
              </div>

              <div className="cs-seg-l2__slot-list" role="group" aria-label="选择具体子路线">
                {detailWorld.segments.map((seg, idx) => {
                  const active = seg.id === detailSegment?.id
                  const segLoad = estimateSegmentLoad(seg)
                  return (
                    <button
                      key={seg.id}
                      type="button"
                      className={active ? 'cs-seg-l2__route-slot is-active' : 'cs-seg-l2__route-slot'}
                      onClick={() => {
                        setSelectedSubSegmentId(seg.id)
                        setLiveScrub(null)
                      }}
                      data-testid={`seg-l2-route-${seg.id}`}
                    >
                      <div className="cs-seg-l2__route-slot-top">
                        <span className="cs-seg-l2__route-slot-title">{seg.name}</span>
                        <span className="cs-seg-l2__route-slot-tag">
                          {idx === 0 ? '经典' : climbCategoryLabels[seg.metrics.climbCategory]}
                        </span>
                      </div>
                      <div className="cs-seg-l2__route-slot-meta">
                        <span>
                          {(seg.metrics.distanceMeters / 1000).toFixed(1)} km · +{Math.round(seg.metrics.totalAscentMeters)} m · 均{' '}
                          {seg.metrics.avgGradePercent.toFixed(1)}%
                        </span>
                        <strong>{formatEstimatedLoad(segLoad)}</strong>
                      </div>
                    </button>
                  )
                })}
              </div>
            </aside>

            {/* RIGHT STAGE: Header + Legend & Live 4-Field Scrub HUD + Hero Chart + Bottom 5-Metric Bar */}
            <div className="cs-seg-l2__stage">
              <div className="cs-seg-l2__stage-header">
                <div className="cs-seg-l2__stage-title-wrap">
                  <div className="cs-seg-l2__stage-title-line">
                    <span
                      className="cs-seg-l2__cat-pill"
                      style={{ color: detailWorld.accentColor }}
                    >
                      {climbCategoryLabels[detailSegment?.metrics.climbCategory ?? detailWorld.climbCategory]}
                    </span>
                    {detailAtmosphereSpec && detailAtmosphereSpec.presets.length >= 2 && (
                      <SceneAtmospherePicker
                        spec={detailAtmosphereSpec}
                        selectedId={detailAtmospherePreset?.id}
                        variant="readonlyBadge"
                        testIdPrefix="seg-l2-header-atmosphere"
                      />
                    )}
                    <h2 className="cs-seg-l2__title">{detailSegment?.name ?? detailWorld.fullName}</h2>
                  </div>
                  <p className="cs-seg-l2__tagline">
                    最佳 {detailBestTime} · {detailWorld.keyClimbHighlight}
                  </p>
                </div>

                <div className="cs-seg-l2__medal-pill" data-testid="seg-l2-badge">
                  <div className="cs-seg-l2__refract-badge">
                    <SceneBadge
                      sceneId={detailWorld.sceneId}
                      size={44}
                      variant="card"
                      locked={!earnedScenes.has(detailWorld.sceneId)}
                    />
                  </div>
                  <span className="cs-seg-l2__badge-hint">
                    {earnedScenes.has(detailWorld.sceneId)
                      ? `✦ 已点亮「${getSceneBadgeInfo(detailWorld.sceneId).label}」`
                      : `完赛解锁「${getSceneBadgeInfo(detailWorld.sceneId).label}」`}
                  </span>
                </div>
              </div>

              {/* 5-Tier Slope Legend + Live 4-Column Scrub HUD Bar */}
              {detailSegment && (
                <div className="cs-seg-l2__hud-card" data-testid="seg-l2-scrub-hud">
                  <div className="cs-seg-l2__legend" aria-label="5 档坡度色标图例">
                    {FIVE_TIER_GRADE_LEGEND.map(tier => (
                      <span key={tier.label} className="cs-seg-l2__legend-item">
                        <i style={{ backgroundColor: tier.color }} aria-hidden="true" />
                        <span>{tier.label}</span>
                      </span>
                    ))}
                  </div>
                  <div className="cs-seg-l2__scrub-hud">
                    <div>
                      <span>里程</span>
                      <strong>
                        {(liveScrub ? liveScrub.distanceKm : detailSegment.metrics.distanceMeters / 1000).toFixed(1)} km
                      </strong>
                    </div>
                    <div>
                      <span>海拔</span>
                      <strong>
                        {liveScrub
                          ? `${liveScrub.altitudeMeters} m`
                          : `+${Math.round(detailSegment.metrics.totalAscentMeters)} m`}
                      </strong>
                    </div>
                    <div>
                      <span>实时坡度</span>
                      <strong>
                        {(liveScrub ? liveScrub.grade : detailSegment.metrics.avgGradePercent).toFixed(1)}%
                      </strong>
                    </div>
                    <div>
                      <span>累计训练量</span>
                      <strong>{formatEstimatedLoad(scrubCumLoad)}</strong>
                    </div>
                  </div>
                </div>
              )}

              {/* Hero Full-Width 5-Tier Scrubbable Grade Telemetry Visual */}
              {detailSegment && (
                <div className="cs-seg-l2__telemetry" data-testid="seg-l2-telemetry">
                  <SceneTelemetryVisual
                    segment={detailSegment}
                    scrubbable
                    height={210}
                    onScrubChange={setLiveScrub}
                  />
                </div>
              )}

              {/* Bottom 5-Metric Action Bar + Crimson 发车准备 → */}
              {detailSegment && (
                <div className="cs-seg-l2__bottom-bar">
                  <div className="cs-seg-l2__metrics cs-seg-l2__metrics--5" data-testid="seg-l2-metrics">
                    <div>
                      <span>里程</span>
                      <strong>{(detailSegment.metrics.distanceMeters / 1000).toFixed(1)} km</strong>
                    </div>
                    <div>
                      <span>爬升</span>
                      <strong>+{Math.round(detailSegment.metrics.totalAscentMeters)} m</strong>
                    </div>
                    <div>
                      <span>均坡</span>
                      <strong>{detailSegment.metrics.avgGradePercent.toFixed(1)}%</strong>
                    </div>
                    <div>
                      <span>最大坡度</span>
                      <strong>{detailSegment.metrics.maxGradePercent.toFixed(1)}%</strong>
                    </div>
                    <div>
                      <span>预计训练量</span>
                      <strong>{formatEstimatedLoad(detailRouteLoad)}</strong>
                    </div>
                  </div>

                  <div className="cs-seg-l2__actions" data-testid="seg-l2-dual-actions">
                    {onRoamSegment && (
                      <button
                        type="button"
                        className="cs-seg-l2__roam-btn"
                        disabled={activityActive}
                        title={activityActive ? '骑行进行中暂不可漫游' : '免连接骑行台进入 3D 自由看景漫游'}
                        onClick={() => {
                          if (detailWorld.openPack && openPacks && !openPacks.frozen) {
                            void openPacks.selectPack('scene', detailWorld.openPack.key)
                          }
                          onRoamSegment(detailSegment, detailAtmospherePreset?.id ?? null)
                        }}
                        data-testid="seg-l2-roam"
                      >
                        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <circle cx="8" cy="8" r="6" />
                          <polygon points="10.8,5.2 9.1,9.1 5.2,10.8 6.9,6.9" />
                        </svg>
                        <span>3D 漫游</span>
                      </button>
                    )}

                    <button
                      type="button"
                      className="wb-drawer__launch-btn cs-seg-l2__launch"
                      onClick={() => {
                        if (detailWorld.openPack && openPacks && !openPacks.frozen) {
                          void openPacks.selectPack('scene', detailWorld.openPack.key)
                        }
                        onSelectScene(detailWorld.sceneId, detailSegment.id, detailAtmospherePreset?.id ?? null)
                      }}
                      data-testid="seg-l2-launch"
                    >
                      <IconPlay size={15} />
                      <span>发车准备</span>
                      <IconArrowRight size={14} />
                    </button>
                  </div>
                </div>
              )}

              {detailWorld.openPack && (
                <div className="cs-seg-l2__attribution-wrap" data-testid="seg-l2-attribution">
                  <PackAttributionDetail pack={detailWorld.openPack} compact />
                </div>
              )}
            </div>
          </div>
        </div>
      ) : browseMode === 'spatial' ? (
        /* Spatial Mode L1: 11-World Sharp Retina Gallery with 44px Badge, Mini Elevation SVG & Rich Focus Dock */
        <div key="seg-l1" className="cs-seg-l1" data-testid="segments-layer1">
          <div
            className={isDragging ? 'cs-seg-gallery-stage is-dragging' : 'cs-seg-gallery-stage'}
            onWheel={handleGalleryWheel}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={finishDrag}
            onPointerCancel={finishDrag}
            data-testid="seg-gallery-stage"
          >
            <button
              type="button"
              className="cs-seg-arrow cs-seg-arrow--left"
              disabled={safeWorldIdx <= 0}
              onClick={() => selectWorldCard(safeWorldIdx - 1)}
              aria-label="上一座赛段世界"
              data-testid="seg-gallery-prev"
            >
              <IconChevronLeft size={18} />
            </button>

            <div className="cs-seg-gallery-viewport">
              <div
                className="cs-seg-gallery-track"
                style={{
                  transform: `translate3d(${dragOffsetPx * 0.72}px, 0, 0)`,
                  transition: isDragging ? 'none' : 'transform 300ms cubic-bezier(0.22, 1, 0.36, 1)'
                }}
              >
                {filteredWorlds.map((world, idx) => {
                  const offset = idx - safeWorldIdx
                  const absOffset = Math.abs(offset)
                  if (absOffset > 2) return null
                  const isCenter = offset === 0
                  const earned = earnedScenes.has(world.sceneId)
                  const def = world.defaultSegment
                  const depthClass = isCenter
                    ? 'cs-seg-card is-center'
                    : absOffset === 1
                      ? 'cs-seg-card is-near'
                      : 'cs-seg-card is-far'
                  return (
                    <button
                      key={world.worldKey}
                      ref={el => {
                        if (el) cardRefs.current.set(world.worldKey, el)
                        else cardRefs.current.delete(world.worldKey)
                      }}
                      type="button"
                      className={depthClass}
                      style={{
                        transform: `translate3d(calc(${offset} * var(--seg-card-step, 290px)), ${absOffset * 10}px, 0) scale(${isCenter ? 1 : absOffset === 1 ? 0.86 : 0.74})`,
                        zIndex: 10 - absOffset,
                        borderColor: isCenter ? world.accentColor : undefined
                      }}
                      onClick={e => {
                        if (suppressCardClickRef.current) return
                        if (isCenter) {
                          enterWorldDetail(world, e.currentTarget)
                        } else {
                          selectWorldCard(idx)
                        }
                      }}
                      data-testid={`seg-world-card-${world.worldKey}`}
                      data-center={isCenter ? 'true' : 'false'}
                    >
                      <img
                        className="cs-seg-card__art"
                        src={resolveWorldCover(world)}
                        alt={world.fullName}
                      />
                      <div className="cs-seg-card__scrim" />

                      <div className="cs-seg-card__top">
                        <div className="cs-seg-card__top-pills">
                          {world.openPack ? (
                            <PackSourceBadge
                              source={world.openPack.source}
                              hostTrustedOfficial={world.openPack.hostTrustedOfficial}
                            />
                          ) : (
                            <span className={world.isFree ? 'cs-seg-pill is-free' : 'cs-seg-pill'}>
                              {world.isFree ? '永久免费' : climbCategoryLabels[world.climbCategory]}
                            </span>
                          )}
                          {(() => {
                            const wLookup = def?.worldBinding?.worldId ?? world.worldKey
                            const wSpec = getWorldAtmosphereSpec(wLookup)
                            if (!wSpec || wSpec.presets.length < 2) return null
                            const highlightPreset =
                              wSpec.presets.find(p => p.id === wSpec.highlightPresetId) ?? wSpec.presets[0]
                            return (
                              <span
                                className="cs-seg-atmo-pill"
                                data-testid={`seg-card-atmosphere-${world.worldKey}`}
                              >
                                <AtmosphereIcon iconId={highlightPreset.iconId} size={12} />
                                <span>{wSpec.l1BadgeSummary}</span>
                              </span>
                            )
                          })()}
                        </div>
                        {!world.openPack && (
                          <span className="cs-seg-card__mini-badge" data-testid={`seg-card-badge-${world.worldKey}`}>
                            <SceneBadge sceneId={world.sceneId} size={44} variant="card" locked={!earned} />
                          </span>
                        )}
                      </div>

                      <div className="cs-seg-card__foot">
                        <div className="cs-seg-card__foot-row">
                          <div className="cs-seg-card__foot-left">
                            <span className="cs-seg-card__region">
                              {world.region} · {world.biome}
                            </span>
                            <strong className="cs-seg-card__name">{world.fullName}</strong>
                          </div>
                          {def && (
                            <div className="cs-seg-card__foot-right">
                              <strong>{(def.metrics.distanceMeters / 1000).toFixed(1)} km</strong>
                              <span>
                                +{Math.round(def.metrics.totalAscentMeters)} m · {def.metrics.avgGradePercent.toFixed(1)}%
                              </span>
                            </div>
                          )}
                        </div>
                        {world.openPack && (
                          <div className="cs-seg-card__attr-strip" data-testid={`seg-card-author-${world.worldKey}`}>
                            <strong>作者：{formatPackAuthorSummary(world.openPack.manifest)}</strong>
                            <span>{world.openPack.manifest.license}</span>
                          </div>
                        )}
                        {def && <MiniElevationSvg segment={def} />}
                      </div>
                    </button>
                  )
                })}
              </div>
            </div>

            <button
              type="button"
              className="cs-seg-arrow cs-seg-arrow--right"
              disabled={safeWorldIdx >= filteredWorlds.length - 1}
              onClick={() => selectWorldCard(safeWorldIdx + 1)}
              aria-label="下一座赛段世界"
              data-testid="seg-gallery-next"
            >
              <IconChevronRight size={18} />
            </button>
          </div>

          {/* Rich Active World Focus Dock: Top Accent Bar + 44px Medal + Story + 4 Metrics + Colored Dots */}
          {activeWorld && (
            <div
              className="cs-seg-dock"
              style={{ borderTop: `3px solid ${activeWorld.accentColor}` }}
              data-testid="seg-focus-dock"
            >
              <div className="cs-seg-dock__left">
                <div className="cs-seg-dock__medal">
                  <SceneBadge
                    sceneId={activeWorld.sceneId}
                    size={44}
                    variant="card"
                    locked={!earnedScenes.has(activeWorld.sceneId)}
                  />
                </div>
                <div className="cs-seg-dock__info">
                  <div className="cs-seg-dock__eyebrow">
                    <span>
                      {climbCategoryLabels[activeWorld.climbCategory]} · {safeWorldIdx + 1} / {filteredWorlds.length} ·{' '}
                      {activeWorld.region}
                    </span>
                  </div>
                  <div className="cs-seg-dock__title-row">
                    <strong className="cs-seg-dock__title" data-testid="seg-dock-title">
                      {activeWorld.fullName}
                    </strong>
                    {activeWorldAtmosphereSpec && activeWorldAtmosphereSpec.presets.length >= 2 && activeWorldAtmospherePreset && (() => {
                      const hasSaved = Boolean(atmoPrefs[activeWorldAtmosphereSpec.worldId])
                      const targetPreset = hasSaved
                        ? activeWorldAtmospherePreset
                        : activeWorldAtmosphereSpec.presets.find(p => p.id === activeWorldAtmosphereSpec.highlightPresetId) ??
                          activeWorldAtmospherePreset
                      return (
                        <button
                          type="button"
                          className={`cs-seg-dock__atmo-pill is-tone-${targetPreset.accentTone}`}
                          onClick={() => enterWorldDetail(activeWorld, null, targetPreset.id)}
                          data-testid="seg-dock-atmosphere-pill"
                        >
                          <AtmosphereIcon iconId={targetPreset.iconId} size={12} />
                          <span>
                            {hasSaved
                              ? `上次记忆：${activeWorldAtmospherePreset.label} · ${activeWorldAtmosphereSpec.presets.length} 种可选`
                              : activeWorldAtmosphereSpec.highlightPresetId
                                ? `${targetPreset.label} · ${activeWorldAtmosphereSpec.presets.length} 种可选`
                                : `${activeWorldAtmosphereSpec.presets.length} 种${activeWorldAtmosphereSpec.kind === 'season' ? '季节' : '天气'}可选`}
                          </span>
                        </button>
                      )
                    })()}
                  </div>
                  <p className="cs-seg-dock__tagline">{activeWorld.description}</p>
                </div>
              </div>

              {activeWorld.defaultSegment && (
                <div className="cs-seg-dock__metrics" data-testid="seg-dock-metrics">
                  <div>
                    <span>距离</span>
                    <strong>{(activeWorld.defaultSegment.metrics.distanceMeters / 1000).toFixed(1)} km</strong>
                  </div>
                  <div>
                    <span>爬升</span>
                    <strong>+{Math.round(activeWorld.defaultSegment.metrics.totalAscentMeters)} m</strong>
                  </div>
                  <div>
                    <span>均坡</span>
                    <strong>{activeWorld.defaultSegment.metrics.avgGradePercent.toFixed(1)}%</strong>
                  </div>
                  <div>
                    <span>预计训练量</span>
                    <strong>{formatEstimatedLoad(estimateSegmentLoad(activeWorld.defaultSegment))}</strong>
                  </div>
                </div>
              )}

              <div className="cs-seg-dock__right">
                <button
                  type="button"
                  className="wb-drawer__launch-btn cs-seg-dock__cta"
                  onClick={() => enterWorldDetail(activeWorld)}
                  data-testid="seg-enter-detail"
                >
                  <span>赛段详情</span>
                  <IconArrowRight size={14} />
                </button>
                <div className="cs-seg-dock__dots" role="tablist" aria-label="11 座赛段世界切换">
                  {filteredWorlds.map((w, idx) => (
                    <button
                      key={w.worldKey}
                      type="button"
                      role="tab"
                      aria-selected={idx === safeWorldIdx}
                      aria-label={w.fullName}
                      className={idx === safeWorldIdx ? 'cs-today-dot is-active' : 'cs-today-dot'}
                      style={idx === safeWorldIdx ? { backgroundColor: w.accentColor } : undefined}
                      onClick={() => selectWorldCard(idx)}
                      data-testid={`seg-dot-${w.worldKey}`}
                    />
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      ) : (
        /* List Mode: Clean Multi-Column Grid with Favorite Star, Description, Mini Elevation SVG & Load */
        <div key="seg-list" className="wb-catalog cs-seg-list-wrap" data-testid="segments-list-view">
          <div className="wb-grid-3" data-testid="course-scene-grid">
            {filteredWorlds.map(world => {
              const earned = earnedScenes.has(world.sceneId)
              const isFav = favoriteWorldKeys.has(world.worldKey)
              const def = world.defaultSegment
              const estLoad = def ? estimateSegmentLoad(def) : null
              return (
                <div
                  key={world.worldKey}
                  className="wb-scene-card cs-seg-list-card"
                  data-testid={`scene-card-${world.worldKey}`}
                >
                  <div className="wb-scene-card__cover-wrap">
                    <button
                      type="button"
                      className="wb-scene-card__cover cs-seg-list-card__cover-btn"
                      onClick={() => enterWorldDetail(world)}
                    >
                      <img
                        className="wb-scene-card__img"
                        src={resolveWorldCover(world)}
                        alt={world.fullName}
                      />
                      <span className={world.isFree ? 'wb-scene-tag wb-scene-tag--free' : 'wb-scene-tag'}>
                        {world.openPack
                          ? `${world.openPack.source === 'local' ? '社区本地' : '内置示范'} · ${world.openPack.manifest.license}`
                          : world.isFree
                            ? '永久免费'
                            : `${Math.max(1, world.segments.length)} 条发车线`}
                      </span>
                      {(() => {
                        const wLookup = def?.worldBinding?.worldId ?? world.worldKey
                        const wSpec = getWorldAtmosphereSpec(wLookup)
                        if (!wSpec || wSpec.presets.length < 2) return null
                        const highlightPreset =
                          wSpec.presets.find(p => p.id === wSpec.highlightPresetId) ?? wSpec.presets[0]
                        return (
                          <span className="cs-seg-atmo-pill cs-seg-atmo-pill--list">
                            <AtmosphereIcon iconId={highlightPreset.iconId} size={11} />
                            <span>{wSpec.l1BadgeSummary}</span>
                          </span>
                        )
                      })()}
                      {def && (
                        <div className="cs-seg-list-card__mini-elev">
                          <MiniElevationSvg segment={def} />
                        </div>
                      )}
                    </button>
                    <button
                      type="button"
                      className={isFav ? 'cs-seg-fav-btn is-fav' : 'cs-seg-fav-btn'}
                      aria-label={isFav ? '取消收藏赛段' : '收藏赛段'}
                      aria-pressed={isFav}
                      onClick={e => {
                        e.stopPropagation()
                        toggleFavorite(world.worldKey)
                      }}
                      data-testid={`seg-fav-${world.worldKey}`}
                    >
                      {isFav ? '★' : '☆'}
                    </button>
                    <div className="wb-scene-badge-stamp" aria-label={earned ? '已获完赛勋章' : '待解锁勋章'}>
                      <SceneBadge sceneId={world.sceneId} size={44} variant="card" locked={!earned} />
                    </div>
                  </div>
                  <button
                    type="button"
                    className="wb-scene-card__info cs-seg-list-card__body-btn"
                    onClick={() => enterWorldDetail(world)}
                  >
                    <div className="wb-scene-card__title-row">
                      <span className="wb-scene-card__name">{world.fullName}</span>
                      {estLoad !== null && <span className="cs-seg-load-pill">{formatEstimatedLoad(estLoad)}</span>}
                    </div>
                    <div className="wb-scene-card__meta">{world.description}</div>
                    {world.openPack && (
                      <div className="cs-pack-card-attr" data-testid={`seg-list-author-${world.worldKey}`}>
                        <span className="cs-pack-card-attr__author">
                          作者：{formatPackAuthorSummary(world.openPack.manifest)}
                        </span>
                        <span className="cs-pack-card-attr__license">{world.openPack.manifest.license}</span>
                        <PackSourceBadge
                          source={world.openPack.source}
                          hostTrustedOfficial={world.openPack.hostTrustedOfficial}
                        />
                      </div>
                    )}
                    <div className="wb-scene-card__spec">
                      <span>
                        {world.region} · {climbCategoryLabels[world.climbCategory]}
                      </span>
                      {def && (
                        <span>
                          {(def.metrics.distanceMeters / 1000).toFixed(1)} km · +{Math.round(def.metrics.totalAscentMeters)} m · 均坡{' '}
                          {def.metrics.avgGradePercent.toFixed(1)}%
                        </span>
                      )}
                    </div>
                  </button>
                </div>
              )
            })}
          </div>
        </div>
      )}

      {/* Monotonic 0px-Dip FLIP Transition Ghost Layer */}
      {flipFlight && flipGhostStyle && (
        <div className="cs-seg-flip-layer" aria-hidden="true" data-testid="seg-flip-ghost">
          <div className="cs-seg-flip-ghost" style={flipGhostStyle}>
            <img src={resolveWorldCover(flipFlight.world)} alt="" />
          </div>
        </div>
      )}
    </section>
  )
}
