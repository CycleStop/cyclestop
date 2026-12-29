export const RIDER_BODY_PROFILE_IDS = [
  'm1-climber',
  'm2-standard',
  'm3-sprinter',
  'f1-climber',
  'f2-athletic',
  'f3-tall'
] as const

export const RIDER_KIT_IDS = [
  'c2-white',
  'pacer-cyan',
  'team-navy',
  'terracotta-red',
  'pine-green',
  'sunset-orange'
] as const

export const RIDER_HELMET_IDS = ['white', 'black', 'pacer-cyan'] as const
export const RIDER_SHOE_IDS = ['white', 'black'] as const
export const RIDER_LENS_IDS = ['dark-smoke', 'iridium-cyan', 'amber-gold'] as const
export const RIDER_SOCK_TONES = ['white', 'dark'] as const

export const RIDER_BIKE_MODEL_IDS = [
  'aero-ssr-lite',
  'climbing-feather-sl',
  'endurance-roubaix-gt',
  'pacer-cyan-aero'
] as const

export type RiderBodyProfileId = (typeof RIDER_BODY_PROFILE_IDS)[number]
export type RiderKitId = (typeof RIDER_KIT_IDS)[number]
export type RiderHelmetId = (typeof RIDER_HELMET_IDS)[number]
export type RiderShoeId = (typeof RIDER_SHOE_IDS)[number]
export type RiderLensId = (typeof RIDER_LENS_IDS)[number]
export type RiderSockTone = (typeof RIDER_SOCK_TONES)[number]
export type RiderBikeModelId = (typeof RIDER_BIKE_MODEL_IDS)[number]

export type RiderAppearancePreference = {
  readonly bodyProfileId: RiderBodyProfileId
  readonly kitId: RiderKitId
  readonly helmetId: RiderHelmetId
  readonly shoeId: RiderShoeId
  readonly lensId: RiderLensId
  readonly sockTone: RiderSockTone
  readonly bikeModelId: RiderBikeModelId
}

export const DEFAULT_RIDER_APPEARANCE: RiderAppearancePreference = {
  bodyProfileId: 'm2-standard',
  kitId: 'c2-white',
  helmetId: 'white',
  shoeId: 'white',
  lensId: 'dark-smoke',
  sockTone: 'white',
  bikeModelId: 'aero-ssr-lite'
}

const BODY_PROFILE_SET: ReadonlySet<string> = new Set(RIDER_BODY_PROFILE_IDS)
const KIT_SET: ReadonlySet<string> = new Set(RIDER_KIT_IDS)
const HELMET_SET: ReadonlySet<string> = new Set(RIDER_HELMET_IDS)
const SHOE_SET: ReadonlySet<string> = new Set(RIDER_SHOE_IDS)
const LENS_SET: ReadonlySet<string> = new Set(RIDER_LENS_IDS)
const SOCK_SET: ReadonlySet<string> = new Set(RIDER_SOCK_TONES)
const BIKE_MODEL_SET: ReadonlySet<string> = new Set(RIDER_BIKE_MODEL_IDS)

const RIDER_APPEARANCE_KEYS = [
  'bodyProfileId',
  'kitId',
  'helmetId',
  'shoeId',
  'lensId',
  'sockTone',
  'bikeModelId'
] as const

/**
 * Strictly validates a persisted or IPC-supplied `RiderAppearancePreference`.
 * Rejects missing keys, unknown keys, or out-of-whitelist enum values.
 */
export function parseRiderAppearancePreference(value: unknown): RiderAppearancePreference | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const rec = value as Record<string, unknown>
  const keys = Object.keys(rec)
  if (keys.length !== RIDER_APPEARANCE_KEYS.length) return null
  for (const key of keys) {
    if (!(RIDER_APPEARANCE_KEYS as readonly string[]).includes(key)) return null
  }
  const { bodyProfileId, kitId, helmetId, shoeId, lensId, sockTone, bikeModelId } = rec
  if (
    typeof bodyProfileId !== 'string' || !BODY_PROFILE_SET.has(bodyProfileId) ||
    typeof kitId !== 'string' || !KIT_SET.has(kitId) ||
    typeof helmetId !== 'string' || !HELMET_SET.has(helmetId) ||
    typeof shoeId !== 'string' || !SHOE_SET.has(shoeId) ||
    typeof lensId !== 'string' || !LENS_SET.has(lensId) ||
    typeof sockTone !== 'string' || !SOCK_SET.has(sockTone) ||
    typeof bikeModelId !== 'string' || !BIKE_MODEL_SET.has(bikeModelId)
  ) {
    return null
  }
  return {
    bodyProfileId: bodyProfileId as RiderBodyProfileId,
    kitId: kitId as RiderKitId,
    helmetId: helmetId as RiderHelmetId,
    shoeId: shoeId as RiderShoeId,
    lensId: lensId as RiderLensId,
    sockTone: sockTone as RiderSockTone,
    bikeModelId: bikeModelId as RiderBikeModelId
  }
}

export function resolveRiderAppearancePreference(
  value?: Partial<RiderAppearancePreference> | null
): RiderAppearancePreference {
  if (!value) return DEFAULT_RIDER_APPEARANCE
  return {
    bodyProfileId:
      typeof value.bodyProfileId === 'string' && BODY_PROFILE_SET.has(value.bodyProfileId)
        ? value.bodyProfileId
        : DEFAULT_RIDER_APPEARANCE.bodyProfileId,
    kitId:
      typeof value.kitId === 'string' && KIT_SET.has(value.kitId)
        ? value.kitId
        : DEFAULT_RIDER_APPEARANCE.kitId,
    helmetId:
      typeof value.helmetId === 'string' && HELMET_SET.has(value.helmetId)
        ? value.helmetId
        : DEFAULT_RIDER_APPEARANCE.helmetId,
    shoeId:
      typeof value.shoeId === 'string' && SHOE_SET.has(value.shoeId)
        ? value.shoeId
        : DEFAULT_RIDER_APPEARANCE.shoeId,
    lensId:
      typeof value.lensId === 'string' && LENS_SET.has(value.lensId)
        ? value.lensId
        : DEFAULT_RIDER_APPEARANCE.lensId,
    sockTone:
      typeof value.sockTone === 'string' && SOCK_SET.has(value.sockTone)
        ? value.sockTone
        : DEFAULT_RIDER_APPEARANCE.sockTone,
    bikeModelId:
      typeof value.bikeModelId === 'string' && BIKE_MODEL_SET.has(value.bikeModelId)
        ? value.bikeModelId
        : DEFAULT_RIDER_APPEARANCE.bikeModelId
  }
}

export function riderAppearanceEqual(
  a: RiderAppearancePreference,
  b: RiderAppearancePreference
): boolean {
  return (
    a.bodyProfileId === b.bodyProfileId &&
    a.kitId === b.kitId &&
    a.helmetId === b.helmetId &&
    a.shoeId === b.shoeId &&
    a.lensId === b.lensId &&
    a.sockTone === b.sockTone &&
    a.bikeModelId === b.bikeModelId
  )
}

export const RIDER_BODY_SHORT_LABELS: Readonly<Record<RiderBodyProfileId, string>> = {
  'm1-climber': '男 · 爬坡',
  'm2-standard': '男 · 标准',
  'm3-sprinter': '男 · 冲刺',
  'f1-climber': '女 · 纤细',
  'f2-athletic': '女 · 运动标准',
  'f3-tall': '女 · 高挑'
}

export const RIDER_KIT_SHORT_LABELS: Readonly<Record<RiderKitId, string>> = {
  'c2-white': '流云极白',
  'pacer-cyan': '曜石电光青',
  'team-navy': '深海午夜蓝',
  'terracotta-red': '赤陶勃艮第红',
  'pine-green': '松林墨绿',
  'sunset-orange': '落日琥珀橙'
}

export const RIDER_KIT_SWATCHES: Readonly<Record<RiderKitId, readonly [string, string]>> = {
  'c2-white': ['#ECEDE9', '#1E232A'],
  'pacer-cyan': ['#1E232A', '#18D8F0'],
  'team-navy': ['#1A2B45', '#D6E2EC'],
  'terracotta-red': ['#8C3436', '#F2EEE6'],
  'pine-green': ['#244A3A', '#C8AE78'],
  'sunset-orange': ['#E5852E', '#2B3038']
}

export const RIDER_BIKE_SHORT_LABELS: Readonly<Record<RiderBikeModelId, string>> = {
  'aero-ssr-lite': 'CycleStop 破风',
  'climbing-feather-sl': 'CycleStop 轻羽',
  'endurance-roubaix-gt': 'CycleStop 远行',
  'pacer-cyan-aero': 'CycleStop 领骑'
}

export const RIDER_BIKE_BRIEF_LABELS: Readonly<Record<RiderBikeModelId, string>> = {
  'aero-ssr-lite': '破风',
  'climbing-feather-sl': '轻羽',
  'endurance-roubaix-gt': '远行',
  'pacer-cyan-aero': '领骑'
}

export const RIDER_BIKE_SWATCHES: Readonly<Record<RiderBikeModelId, readonly [string, string]>> = {
  'aero-ssr-lite': ['#20242A', '#B8C0C8'],
  'climbing-feather-sl': ['#ECEFF2', '#21252B'],
  'endurance-roubaix-gt': ['#1F4B39', '#C49A64'],
  'pacer-cyan-aero': ['#1D2127', '#18D8F0']
}

export function formatRiderAppearanceSummary(
  value?: Partial<RiderAppearancePreference> | null
): string {
  const resolved = resolveRiderAppearancePreference(value)
  return `${RIDER_BODY_SHORT_LABELS[resolved.bodyProfileId]} · ${RIDER_BIKE_BRIEF_LABELS[resolved.bikeModelId]}`
}

function nextSeededIndex(seed: number, length: number): [number, number] {
  const next = (Math.imul(seed, 1664525) + 1013904223) >>> 0
  return [next % length, next]
}

/**
 * Pure randomizer over public appearance enum IDs (zero private asset imports).
 */
export function createRandomRiderAppearance(
  seed?: number,
  avoid?: RiderAppearancePreference | null
): RiderAppearancePreference {
  let state = (seed ?? Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0
  const pick = <T,>(list: readonly T[]): T => {
    const [idx, next] = nextSeededIndex(state, list.length)
    state = next
    return list[idx]
  }
  for (let attempt = 0; attempt < 4; attempt++) {
    const candidate: RiderAppearancePreference = {
      bodyProfileId: pick(RIDER_BODY_PROFILE_IDS),
      kitId: pick(RIDER_KIT_IDS),
      helmetId: pick(RIDER_HELMET_IDS),
      shoeId: pick(RIDER_SHOE_IDS),
      lensId: pick(RIDER_LENS_IDS),
      sockTone: pick(RIDER_SOCK_TONES),
      bikeModelId: pick(RIDER_BIKE_MODEL_IDS)
    }
    if (!avoid || !riderAppearanceEqual(candidate, avoid)) return candidate
  }
  return DEFAULT_RIDER_APPEARANCE
}
