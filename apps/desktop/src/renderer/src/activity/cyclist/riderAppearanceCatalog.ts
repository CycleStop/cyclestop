import {
  DEFAULT_RIDER_APPEARANCE,
  RIDER_BIKE_SHORT_LABELS,
  formatRiderAppearanceSummary,
  resolveRiderAppearancePreference,
  riderAppearanceEqual,
  type RiderAppearancePreference,
  type RiderBikeModelId,
  type RiderHelmetId,
  type RiderKitId,
  type RiderLensId,
  type RiderShoeId,
  type RiderSockTone
} from '../../../../shared/riderAppearance'
import { cyclekitLibraryBikeFit, type BikeFitProfile } from '../cyclistKinematics'
import {
  DEFAULT_RIDER_BODY_PROFILE,
  RIDER_BODY_PROFILE_LIST,
  RIDER_BODY_PROFILES,
  resolveRiderBodyProfile,
  type RiderBodyProfile,
  type RiderBodyProfileId,
  type RiderGender,
  type RiderHairStyle
} from './cyclistBodyProfile'

import {
  CYCLIST_BIKE_GLB_URLS,
  CYCLIST_HELMET_URLS,
  CYCLIST_KIT_URLS,
  CYCLIST_SHOE_URLS
} from './cyclistBinaryAssets'

export {
  DEFAULT_RIDER_APPEARANCE,
  DEFAULT_RIDER_BODY_PROFILE,
  RIDER_BODY_PROFILE_LIST,
  RIDER_BODY_PROFILES,
  formatRiderAppearanceSummary,
  resolveRiderAppearancePreference,
  resolveRiderBodyProfile,
  riderAppearanceEqual,
  type RiderAppearancePreference,
  type RiderBikeModelId,
  type RiderBodyProfile,
  type RiderBodyProfileId,
  type RiderGender,
  type RiderHairStyle,
  type RiderHelmetId,
  type RiderKitId,
  type RiderLensId,
  type RiderShoeId,
  type RiderSockTone
}

export type RiderKitSpec = {
  readonly id: RiderKitId
  readonly label: string
  readonly albedoUrl: string
  readonly fallbackRgba: readonly [number, number, number, number]
}

export type RiderHelmetSpec = {
  readonly id: RiderHelmetId
  readonly label: string
  readonly albedoUrl: string
  readonly fallbackRgba: readonly [number, number, number, number]
}

export type RiderShoeSpec = {
  readonly id: RiderShoeId
  readonly label: string
  readonly albedoUrl: string
  readonly fallbackRgba: readonly [number, number, number, number]
}

export type RiderLensSpec = {
  readonly id: RiderLensId
  readonly label: string
  readonly colorHex: number
  readonly roughness: number
  readonly metalness: number
  readonly envMapIntensity: number
}

export type RiderBikeModelSpec = {
  readonly id: RiderBikeModelId
  readonly label: string
  readonly category: 'aero' | 'climbing' | 'endurance' | 'pacer'
  readonly glbUrl: string
  readonly fit: BikeFitProfile
  readonly fallbackFrameHex: number
  readonly fallbackAccentHex: number
  readonly tanWall: boolean
}

export type RiderAppearancePreset = RiderAppearancePreference

export const RIDER_KITS: Readonly<Record<RiderKitId, RiderKitSpec>> = {
  'c2-white': {
    id: 'c2-white',
    label: 'C2 流云极白',
    albedoUrl: CYCLIST_KIT_URLS['c2-white'],
    fallbackRgba: [224, 224, 220, 255]
  },
  'pacer-cyan': {
    id: 'pacer-cyan',
    label: '兔子 · 曜石电光青',
    albedoUrl: CYCLIST_KIT_URLS['pacer-cyan'],
    fallbackRgba: [30, 35, 42, 255]
  },
  'team-navy': {
    id: 'team-navy',
    label: '深海午夜蓝',
    albedoUrl: CYCLIST_KIT_URLS['team-navy'],
    fallbackRgba: [26, 43, 69, 255]
  },
  'terracotta-red': {
    id: 'terracotta-red',
    label: '赤陶勃艮第红',
    albedoUrl: CYCLIST_KIT_URLS['terracotta-red'],
    fallbackRgba: [140, 52, 54, 255]
  },
  'pine-green': {
    id: 'pine-green',
    label: '松林墨绿',
    albedoUrl: CYCLIST_KIT_URLS['pine-green'],
    fallbackRgba: [36, 74, 58, 255]
  },
  'sunset-orange': {
    id: 'sunset-orange',
    label: '落日琥珀橙',
    albedoUrl: CYCLIST_KIT_URLS['sunset-orange'],
    fallbackRgba: [229, 133, 46, 255]
  }
}

export const RIDER_HELMETS: Readonly<Record<RiderHelmetId, RiderHelmetSpec>> = {
  white: {
    id: 'white',
    label: '经典珍珠白盔',
    albedoUrl: CYCLIST_HELMET_URLS.white,
    fallbackRgba: [241, 242, 237, 255]
  },
  black: {
    id: 'black',
    label: '哑光炭黑盔',
    albedoUrl: CYCLIST_HELMET_URLS.black,
    fallbackRgba: [42, 47, 54, 255]
  },
  'pacer-cyan': {
    id: 'pacer-cyan',
    label: '兔子 · 黑青气动盔',
    albedoUrl: CYCLIST_HELMET_URLS['pacer-cyan'],
    fallbackRgba: [34, 38, 44, 255]
  }
}

export const RIDER_SHOES: Readonly<Record<RiderShoeId, RiderShoeSpec>> = {
  white: {
    id: 'white',
    label: '经典白竞技锁鞋',
    albedoUrl: CYCLIST_SHOE_URLS.white,
    fallbackRgba: [234, 236, 231, 255]
  },
  black: {
    id: 'black',
    label: '哑光黑竞技锁鞋',
    albedoUrl: CYCLIST_SHOE_URLS.black,
    fallbackRgba: [36, 40, 46, 255]
  }
}

export const RIDER_LENSES: Readonly<Record<RiderLensId, RiderLensSpec>> = {
  'dark-smoke': {
    id: 'dark-smoke',
    label: '深烟灰镀膜',
    colorHex: 0x263434,
    roughness: 0.08,
    metalness: 0.84,
    envMapIntensity: 1.85
  },
  'iridium-cyan': {
    id: 'iridium-cyan',
    label: '电光青镀膜',
    colorHex: 0x1d6878,
    roughness: 0.06,
    metalness: 0.88,
    envMapIntensity: 2.0
  },
  'amber-gold': {
    id: 'amber-gold',
    label: '琥珀金镀膜',
    colorHex: 0x7a5724,
    roughness: 0.07,
    metalness: 0.86,
    envMapIntensity: 1.95
  }
}

export const RIDER_BIKE_MODELS: Readonly<Record<RiderBikeModelId, RiderBikeModelSpec>> = {
  'aero-ssr-lite': {
    id: 'aero-ssr-lite',
    label: RIDER_BIKE_SHORT_LABELS['aero-ssr-lite'],
    category: 'aero',
    glbUrl: CYCLIST_BIKE_GLB_URLS['aero-ssr-lite'],
    fit: cyclekitLibraryBikeFit,
    fallbackFrameHex: 0x20242a,
    fallbackAccentHex: 0xb8c0c8,
    tanWall: false
  },
  'climbing-feather-sl': {
    id: 'climbing-feather-sl',
    label: RIDER_BIKE_SHORT_LABELS['climbing-feather-sl'],
    category: 'climbing',
    glbUrl: CYCLIST_BIKE_GLB_URLS['climbing-feather-sl'],
    fit: cyclekitLibraryBikeFit,
    fallbackFrameHex: 0xeceff2,
    fallbackAccentHex: 0x21252b,
    tanWall: false
  },
  'endurance-roubaix-gt': {
    id: 'endurance-roubaix-gt',
    label: RIDER_BIKE_SHORT_LABELS['endurance-roubaix-gt'],
    category: 'endurance',
    glbUrl: CYCLIST_BIKE_GLB_URLS['endurance-roubaix-gt'],
    fit: cyclekitLibraryBikeFit,
    fallbackFrameHex: 0x1f4b39,
    fallbackAccentHex: 0xc4ac79,
    tanWall: true
  },
  'pacer-cyan-aero': {
    id: 'pacer-cyan-aero',
    label: RIDER_BIKE_SHORT_LABELS['pacer-cyan-aero'],
    category: 'pacer',
    glbUrl: CYCLIST_BIKE_GLB_URLS['pacer-cyan-aero'],
    fit: cyclekitLibraryBikeFit,
    fallbackFrameHex: 0x1d2127,
    fallbackAccentHex: 0x18d8f0,
    tanWall: false
  }
}

export const RIDER_KIT_LIST: readonly RiderKitSpec[] = Object.values(RIDER_KITS)
export const RIDER_HELMET_LIST: readonly RiderHelmetSpec[] = Object.values(RIDER_HELMETS)
export const RIDER_SHOE_LIST: readonly RiderShoeSpec[] = Object.values(RIDER_SHOES)
export const RIDER_LENS_LIST: readonly RiderLensSpec[] = Object.values(RIDER_LENSES)
export const RIDER_BIKE_MODEL_LIST: readonly RiderBikeModelSpec[] = Object.values(RIDER_BIKE_MODELS)

export const LOCAL_PACER_APPEARANCE_PRESET: RiderAppearancePreset = {
  bodyProfileId: 'm1-climber',
  kitId: 'pacer-cyan',
  helmetId: 'pacer-cyan',
  shoeId: 'black',
  lensId: 'iridium-cyan',
  sockTone: 'dark',
  bikeModelId: 'pacer-cyan-aero'
}

/**
 * Curated 6-slot squad presets ensuring diverse male/female builds, distinct realistic kits,
 * coordinated helmets/shoes/socks, and balanced representation across the 3 main bike lines.
 */
export const SQUAD_SLOT_APPEARANCE_PRESETS: readonly RiderAppearancePreset[] = [
  // Slot 0 (typically host; distinct fallback if remote occupies slot 0)
  {
    bodyProfileId: 'm2-standard',
    kitId: 'c2-white',
    helmetId: 'white',
    shoeId: 'white',
    lensId: 'dark-smoke',
    sockTone: 'white',
    bikeModelId: 'aero-ssr-lite'
  },
  // Slot 1: Female Climber (dark ponytail) + Terracotta Red + pearl white climbing bike
  {
    bodyProfileId: 'f1-climber',
    kitId: 'terracotta-red',
    helmetId: 'white',
    shoeId: 'white',
    lensId: 'amber-gold',
    sockTone: 'white',
    bikeModelId: 'climbing-feather-sl'
  },
  // Slot 2: Male Sprinter + Team Navy + pine green tan-wall bike
  {
    bodyProfileId: 'm3-sprinter',
    kitId: 'team-navy',
    helmetId: 'black',
    shoeId: 'white',
    lensId: 'iridium-cyan',
    sockTone: 'dark',
    bikeModelId: 'endurance-roubaix-gt'
  },
  // Slot 3: Female Athletic (brown low ponytail) + Pine Green + endurance bike
  {
    bodyProfileId: 'f2-athletic',
    kitId: 'pine-green',
    helmetId: 'black',
    shoeId: 'black',
    lensId: 'amber-gold',
    sockTone: 'dark',
    bikeModelId: 'endurance-roubaix-gt'
  },
  // Slot 4: Male Climber + Sunset Orange + aero bike
  {
    bodyProfileId: 'm1-climber',
    kitId: 'sunset-orange',
    helmetId: 'black',
    shoeId: 'black',
    lensId: 'dark-smoke',
    sockTone: 'dark',
    bikeModelId: 'aero-ssr-lite'
  },
  // Slot 5: Female Tall (dark braid) + Team Navy + climbing bike
  {
    bodyProfileId: 'f3-tall',
    kitId: 'team-navy',
    helmetId: 'white',
    shoeId: 'white',
    lensId: 'iridium-cyan',
    sockTone: 'white',
    bikeModelId: 'climbing-feather-sl'
  }
]

/**
 * Resolves a cohesive, non-emissive appearance preset for any squad slot or local pacer.
 * Accepts optional user-selected overrides for future garage customization.
 */
export function resolvePresetForSlot(
  slot: number,
  isLocalPacer: boolean,
  overrides?: Partial<RiderAppearancePreset>
): RiderAppearancePreset {
  const base = isLocalPacer
    ? LOCAL_PACER_APPEARANCE_PRESET
    : SQUAD_SLOT_APPEARANCE_PRESETS[
        ((Number.isFinite(slot) ? Math.floor(slot) : 0) % SQUAD_SLOT_APPEARANCE_PRESETS.length +
          SQUAD_SLOT_APPEARANCE_PRESETS.length) %
          SQUAD_SLOT_APPEARANCE_PRESETS.length
      ]
  if (!overrides) return base
  return { ...base, ...overrides }
}

/** All 6 peloton kits eligible for dynamic host-avoidance filtering. */
const ALL_PACER_CANDIDATE_KITS: readonly RiderKitId[] = [
  'pacer-cyan',
  'team-navy',
  'terracotta-red',
  'pine-green',
  'sunset-orange',
  'c2-white'
]

/** Default non-host peloton kits eligible for random per-scene pacer pairing when host wears c2-white. */
export const PACER_RANDOM_KIT_POOL: readonly RiderKitId[] = [
  'pacer-cyan',
  'team-navy',
  'terracotta-red',
  'pine-green',
  'sunset-orange'
]

export const PACER_RANDOM_BODY_POOL: readonly RiderBodyProfileId[] = [
  'm1-climber',
  'm2-standard',
  'm3-sprinter',
  'f1-climber',
  'f2-athletic',
  'f3-tall'
]

export const PACER_RANDOM_BIKE_POOL: readonly RiderBikeModelId[] = [
  'pacer-cyan-aero',
  'aero-ssr-lite',
  'climbing-feather-sl',
  'endurance-roubaix-gt'
]

type KitAccessoryPairing = {
  readonly helmets: readonly RiderHelmetId[]
  readonly shoes: readonly RiderShoeId[]
  readonly lensId: RiderLensId
  readonly sockTone: RiderSockTone
}

const PACER_KIT_ACCESSORY_PAIRINGS: Readonly<Record<RiderKitId, KitAccessoryPairing>> = {
  'c2-white': { helmets: ['white'], shoes: ['white'], lensId: 'dark-smoke', sockTone: 'white' },
  'pacer-cyan': { helmets: ['pacer-cyan'], shoes: ['black'], lensId: 'iridium-cyan', sockTone: 'dark' },
  'team-navy': { helmets: ['black', 'white'], shoes: ['white'], lensId: 'iridium-cyan', sockTone: 'dark' },
  'terracotta-red': { helmets: ['white'], shoes: ['white'], lensId: 'amber-gold', sockTone: 'white' },
  'pine-green': { helmets: ['black'], shoes: ['black'], lensId: 'amber-gold', sockTone: 'dark' },
  'sunset-orange': { helmets: ['black'], shoes: ['black'], lensId: 'dark-smoke', sockTone: 'dark' }
}

function createMulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function shuffleWithRng<T>(items: readonly T[], rng: () => number): T[] {
  const arr = items.slice()
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1))
    const tmp = arr[i]
    arr[i] = arr[j]
    arr[j] = tmp
  }
  return arr
}

export type ScenePacerAppearanceAllocatorOptions = {
  /** Host rider's currently selected kitId so random pacers never clash with the user. Defaults to `'c2-white'`. */
  readonly excludeKitId?: RiderKitId
}

export type ScenePacerAppearanceAllocator = {
  /** Stable per-scene preset lookup keyed by pacerId; never mutates mid-ride for the same key. */
  resolveForPacer(pacerKey: string): RiderAppearancePreset
  /** Reshuffles decks for a fresh scene start, explicit preview re-roll, or updated host kit avoidance. */
  reseed(seedOrRng?: number | (() => number), options?: ScenePacerAppearanceAllocatorOptions): void
}

function buildPacerKitPool(excludeKitId?: RiderKitId): readonly RiderKitId[] {
  const excluded = excludeKitId ?? 'c2-white'
  const filtered = ALL_PACER_CANDIDATE_KITS.filter(k => k !== excluded)
  return filtered.length > 0 ? filtered : PACER_RANDOM_KIT_POOL
}

/**
 * Generates a cohesive random outfit (body + kit + coordinated helmet/shoe/lens/sock + bike)
 * for the end-user garage "随机搭配" button. Accepts an optional deterministic seed/rng for tests.
 */
export function createRandomRiderAppearance(
  seedOrRng?: number | (() => number),
  avoidCurrent?: RiderAppearancePreset | null
): RiderAppearancePreset {
  const rng =
    typeof seedOrRng === 'function'
      ? seedOrRng
      : createMulberry32(
          typeof seedOrRng === 'number' && Number.isFinite(seedOrRng)
            ? seedOrRng >>> 0
            : ((Math.floor(Math.random() * 0xffffffff) ^ (Date.now() & 0xffffffff)) >>> 0)
        )
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const bodyProfileId = PACER_RANDOM_BODY_POOL[Math.floor(rng() * PACER_RANDOM_BODY_POOL.length) % PACER_RANDOM_BODY_POOL.length]
    const kitId = ALL_PACER_CANDIDATE_KITS[Math.floor(rng() * ALL_PACER_CANDIDATE_KITS.length) % ALL_PACER_CANDIDATE_KITS.length]
    const bikeModelId = PACER_RANDOM_BIKE_POOL[Math.floor(rng() * PACER_RANDOM_BIKE_POOL.length) % PACER_RANDOM_BIKE_POOL.length]
    const pairing = PACER_KIT_ACCESSORY_PAIRINGS[kitId]
    const helmetId = pairing.helmets[Math.floor(rng() * pairing.helmets.length) % pairing.helmets.length]
    const shoeId = pairing.shoes[Math.floor(rng() * pairing.shoes.length) % pairing.shoes.length]
    const candidate: RiderAppearancePreset = {
      bodyProfileId,
      kitId,
      helmetId,
      shoeId,
      lensId: pairing.lensId,
      sockTone: pairing.sockTone,
      bikeModelId
    }
    if (!avoidCurrent || !riderAppearanceEqual(candidate, avoidCurrent)) {
      return candidate
    }
  }
  return LOCAL_PACER_APPEARANCE_PRESET
}

/**
 * Per-scene-start random appearance allocator for local pacers:
 * - Covers all 6 male/female body profiles, 5 non-host realistic kits (dynamically excluding host's chosen kitId),
 *   kit-coordinated helmets/shoes/lenses/socks, and all 4 lightweight 6-DC road bikes.
 * - Draws without replacement so multiple pacers in the same ride never duplicate body/kit/bike.
 * - Memoizes by `pacerKey` so each pacer remains rock-steady throughout a ride session.
 * - Accepts an optional deterministic numeric `seed` or `rng` function for 100% deterministic tests.
 */
export function createScenePacerAppearanceAllocator(
  seedOrRng?: number | (() => number),
  options?: ScenePacerAppearanceAllocatorOptions
): ScenePacerAppearanceAllocator {
  let rng: () => number = () => 0
  let excludeKitId: RiderKitId = options?.excludeKitId ?? 'c2-white'
  let bodyDeck: RiderBodyProfileId[] = []
  let kitDeck: RiderKitId[] = []
  let bikeDeck: RiderBikeModelId[] = []
  let nextIndex = 0
  const assigned = new Map<string, RiderAppearancePreset>()

  function initDecks(
    nextSeedOrRng?: number | (() => number),
    nextOptions?: ScenePacerAppearanceAllocatorOptions
  ): void {
    if (nextOptions?.excludeKitId) {
      excludeKitId = nextOptions.excludeKitId
    }
    if (typeof nextSeedOrRng === 'function') {
      rng = nextSeedOrRng
    } else {
      const resolvedSeed =
        typeof nextSeedOrRng === 'number' && Number.isFinite(nextSeedOrRng)
          ? nextSeedOrRng >>> 0
          : ((Math.floor(Math.random() * 0xffffffff) ^ (Date.now() & 0xffffffff)) >>> 0)
      rng = createMulberry32(resolvedSeed)
    }
    bodyDeck = shuffleWithRng(PACER_RANDOM_BODY_POOL, rng)
    kitDeck = shuffleWithRng(buildPacerKitPool(excludeKitId), rng)
    bikeDeck = shuffleWithRng(PACER_RANDOM_BIKE_POOL, rng)
    nextIndex = 0
    assigned.clear()
  }

  initDecks(seedOrRng, options)

  return {
    resolveForPacer(pacerKey: string): RiderAppearancePreset {
      const existing = assigned.get(pacerKey)
      if (existing) return existing

      const idx = nextIndex++
      const bodyProfileId = bodyDeck[idx % bodyDeck.length]
      const kitId = kitDeck[idx % kitDeck.length]
      const bikeModelId = bikeDeck[idx % bikeDeck.length]
      const pairing = PACER_KIT_ACCESSORY_PAIRINGS[kitId]
      const helmetId = pairing.helmets[Math.floor(rng() * pairing.helmets.length) % pairing.helmets.length]
      const shoeId = pairing.shoes[Math.floor(rng() * pairing.shoes.length) % pairing.shoes.length]

      const preset: RiderAppearancePreset = {
        bodyProfileId,
        kitId,
        helmetId,
        shoeId,
        lensId: pairing.lensId,
        sockTone: pairing.sockTone,
        bikeModelId
      }
      assigned.set(pacerKey, preset)
      return preset
    },
    reseed(
      nextSeedOrRng?: number | (() => number),
      nextOptions?: ScenePacerAppearanceAllocatorOptions
    ): void {
      initDecks(nextSeedOrRng, nextOptions)
    }
  }
}
