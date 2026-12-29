import openPacksIndex from 'virtual:cyclestop-open-packs'

function encodeSvgDataUri(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

function makeGeometricBrandMark(): string {
  return encodeSvgDataUri(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none">' +
      '<rect x="4" y="4" width="56" height="56" rx="14" fill="#1E293B" stroke="#38BDF8" stroke-width="3"/>' +
      '<circle cx="23" cy="40" r="8" stroke="#F8FAFC" stroke-width="3"/>' +
      '<circle cx="43" cy="40" r="8" stroke="#38BDF8" stroke-width="3"/>' +
      '<path d="M23 40L32 23H40L43 40M32 23L27 23" stroke="#F8FAFC" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>' +
      '</svg>'
  )
}

function makeProceduralSceneCard(title: string, accent: string, bgTop: string, bgBottom: string, curvePath: string): string {
  const safeTitle = title.replace(/[<>&"]/g, '')
  return encodeSvgDataUri(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360" fill="none">` +
      `<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${bgTop}"/><stop offset="100%" stop-color="${bgBottom}"/></linearGradient></defs>` +
      `<rect width="640" height="360" fill="url(#g)"/>` +
      `<g stroke="#FFFFFF" stroke-opacity="0.08" stroke-width="1">` +
      `<line x1="0" y1="90" x2="640" y2="90"/><line x1="0" y1="180" x2="640" y2="180"/><line x1="0" y1="270" x2="640" y2="270"/>` +
      `<line x1="160" y1="0" x2="160" y2="360"/><line x1="320" y1="0" x2="320" y2="360"/><line x1="480" y1="0" x2="480" y2="360"/>` +
      `</g>` +
      `<path d="${curvePath} L640 360 L0 360 Z" fill="${accent}" fill-opacity="0.22"/>` +
      `<path d="${curvePath}" stroke="${accent}" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>` +
      `<text x="36" y="64" fill="#F8FAFC" font-family="system-ui, sans-serif" font-size="24" font-weight="600">${safeTitle}</text>` +
      `<text x="36" y="92" fill="#CBD5E1" font-family="system-ui, sans-serif" font-size="14">CycleStop Open Demo Pack</text>` +
      `</svg>`
  )
}

function makeProceduralBadgeSvg(code: string, accent: string): string {
  const safeCode = code.replace(/[<>&"]/g, '').slice(0, 8)
  return encodeSvgDataUri(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" fill="none">` +
      `<rect x="10" y="10" width="108" height="108" rx="28" fill="#0F172A" stroke="${accent}" stroke-width="4"/>` +
      `<path d="M28 84 L54 58 L74 68 L100 42" stroke="${accent}" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>` +
      `<text x="64" y="104" text-anchor="middle" fill="#E2E8F0" font-family="system-ui, sans-serif" font-size="15" font-weight="600">${safeCode}</text>` +
      `</svg>`
  )
}

const DEMO_MARK = makeGeometricBrandMark()
const DEMO_SHORT_CLIMB_ART = makeProceduralSceneCard(
  'Synthetic Short Climb',
  '#38BDF8',
  '#1E293B',
  '#0F172A',
  'M0 288 C140 276 260 220 420 156 C510 120 580 96 640 82'
)
const DEMO_HAIRPINS_ART = makeProceduralSceneCard(
  'Synthetic Alpine Hairpins',
  '#60A5FA',
  '#172554',
  '#0F172A',
  'M0 296 L90 272 L155 248 L220 228 L295 198 L360 176 L440 144 L520 116 L640 74'
)
const DEMO_STUDIO_ART = makeProceduralSceneCard(
  'CycleStop Open Ride',
  '#22D3EE',
  '#1E293B',
  '#090D16',
  'M0 250 C160 225 320 235 480 185 C540 166 600 152 640 144'
)

export const BRAND_ASSETS = {
  markA1: DEMO_MARK,
  homeOutdoorHero: DEMO_SHORT_CLIMB_ART,
  homeStudioHero: DEMO_STUDIO_ART,
  homeStudioV2Hero: DEMO_STUDIO_ART,
  homeDawnRoadHero: DEMO_SHORT_CLIMB_ART,
  alpineHero: DEMO_HAIRPINS_ART
} as const

export type SceneVisualId =
  | 'default-loop'
  | 'longjing'
  | 'dalusi'
  | 'qiandaohu'
  | 'tianhuangping'
  | 'laoshan'
  | 'jietaisi'
  | 'miaofengshan'
  | 'sayram'
  | 'alpe-dhuez'
  | 'wuzhishan'

export type SceneBadgeId = Exclude<SceneVisualId, 'default-loop'>

export interface SceneBadgeMedia {
  readonly slug: string
  readonly label: string
  readonly topInscription: string
  readonly metalTier: '拉丝钛银' | '暖雾香槟铜' | '哑光枪灰金' | '曜石黑金'
  readonly cardWebp: string
  readonly cardPng: string
  readonly medalWebp: string
  readonly medalPng: string
}

function makeBadge(slug: string, label: string, topInscription: string, accent: string): SceneBadgeMedia {
  const svg = makeProceduralBadgeSvg(slug.toUpperCase().slice(0, 6), accent)
  return {
    slug,
    label,
    topInscription,
    metalTier: '拉丝钛银',
    cardWebp: svg,
    cardPng: svg,
    medalWebp: svg,
    medalPng: svg
  }
}

const DEMO_DEFAULT_BADGE = makeBadge('demo-climb', '示范短坡', 'OPEN DEMO', '#38BDF8')
const DEMO_HAIRPINS_BADGE = makeBadge('demo-bend', '高山九弯', 'OPEN DEMO', '#60A5FA')

export const SCENE_ART_MAP: Readonly<Record<SceneVisualId, string>> = {
  'default-loop': DEMO_SHORT_CLIMB_ART,
  longjing: DEMO_SHORT_CLIMB_ART,
  dalusi: DEMO_SHORT_CLIMB_ART,
  qiandaohu: DEMO_SHORT_CLIMB_ART,
  tianhuangping: DEMO_SHORT_CLIMB_ART,
  laoshan: DEMO_SHORT_CLIMB_ART,
  jietaisi: DEMO_SHORT_CLIMB_ART,
  miaofengshan: DEMO_SHORT_CLIMB_ART,
  sayram: DEMO_SHORT_CLIMB_ART,
  'alpe-dhuez': DEMO_HAIRPINS_ART,
  wuzhishan: DEMO_SHORT_CLIMB_ART
}

export const SCENE_BADGE_MAP: Readonly<Record<SceneBadgeId, SceneBadgeMedia>> = {
  longjing: DEMO_DEFAULT_BADGE,
  dalusi: DEMO_DEFAULT_BADGE,
  qiandaohu: DEMO_DEFAULT_BADGE,
  tianhuangping: DEMO_DEFAULT_BADGE,
  laoshan: DEMO_DEFAULT_BADGE,
  jietaisi: DEMO_DEFAULT_BADGE,
  miaofengshan: DEMO_DEFAULT_BADGE,
  sayram: DEMO_DEFAULT_BADGE,
  'alpe-dhuez': DEMO_HAIRPINS_BADGE,
  wuzhishan: DEMO_DEFAULT_BADGE
}

const dynamicSceneArt = new Map<string, string>()
const dynamicSceneBadge = new Map<string, SceneBadgeMedia>()

for (const pack of openPacksIndex.packs) {
  if (pack.manifest?.type !== 'scene') continue
  const label = pack.manifest.name['zh-CN'] || pack.manifest.name.en || pack.segmentId || pack.manifest.id
  const isHairpins =
    pack.path.includes('hairpins') ||
    pack.segmentId === 'csp-synth-alpine-hairpins' ||
    pack.segment?.biomeTheme === 'alpine'
  const art = makeProceduralSceneCard(
    label,
    isHairpins ? '#60A5FA' : '#38BDF8',
    isHairpins ? '#172554' : '#1E293B',
    '#0F172A',
    isHairpins
      ? 'M0 296 L90 272 L155 248 L220 228 L295 198 L360 176 L440 144 L520 116 L640 74'
      : 'M0 288 C140 276 260 220 420 156 C510 120 580 96 640 82'
  )
  const ascent = pack.segment?.metrics?.totalAscentMeters
  const inscription = ascent ? `DEMO · +${Math.round(ascent)}M` : 'OPEN DEMO'
  const badge = makeBadge(pack.path.replace('/', '-'), label, inscription, isHairpins ? '#60A5FA' : '#38BDF8')
  const keys = [pack.manifest.id, pack.path]
  if (pack.segmentId) keys.push(pack.segmentId)
  const worldId = (pack.entry?.world as { id?: string } | undefined)?.id
  if (worldId) keys.push(worldId)
  for (const key of keys) {
    const normalized = key.trim().toLowerCase()
    dynamicSceneArt.set(normalized, art)
    dynamicSceneBadge.set(normalized, badge)
  }
}

export function resolveSceneVisualId(_worldOrSceneId?: string | null): SceneVisualId {
  return 'default-loop'
}

export function getSceneArt(worldOrSceneId?: string | null): string {
  if (!worldOrSceneId) return DEMO_SHORT_CLIMB_ART
  const normalized = worldOrSceneId.trim().toLowerCase()
  return dynamicSceneArt.get(normalized) ?? DEMO_SHORT_CLIMB_ART
}

export function getSceneBadge(worldOrSceneId?: string | null): SceneBadgeMedia {
  if (!worldOrSceneId) return DEMO_DEFAULT_BADGE
  const normalized = worldOrSceneId.trim().toLowerCase()
  return dynamicSceneBadge.get(normalized) ?? DEMO_DEFAULT_BADGE
}
