import type { PackSource } from './types'

export const DEFAULT_ANALYTICS_ID = 'default'
export const COMMUNITY_CUSTOM_ANALYTICS_ID = 'community_custom'

/**
 * Authoritative zero-PII allowlist for `ui_skin_id` reporting.
 * Only built-in host defaults, public demo skins, and official curated skins pass through verbatim.
 * Any locally imported or third-party community skin is normalized to `community_custom`.
 */
export const UI_SKIN_ID_ALLOWLIST = [
  DEFAULT_ANALYTICS_ID,
  'cn.cyclestop.demo.skin.slate',
  // Build 904 canonical official.* 6 skins
  'official.skin.daylight-studio',
  'official.skin.daylight-sprint',
  'official.skin.obsidian-dusk',
  'official.skin.night-pavilion',
  'official.skin.fresh-terrace',
  'official.skin.fresh-road',
  // Backward-compatible legacy candidate IDs
  'cn.cyclestop.skin.daylight-studio',
  'cn.cyclestop.skin.obsidian-dusk',
  'cn.cyclestop.skin.night-pavilion',
  'cn.cyclestop.skin.fresh-mountain'
] as const

export type AllowedUiSkinId = (typeof UI_SKIN_ID_ALLOWLIST)[number]
export type NormalizedUiSkinId = AllowedUiSkinId | typeof COMMUNITY_CUSTOM_ANALYTICS_ID

/**
 * Authoritative zero-PII allowlist for `cockpit_hud_id` reporting.
 * Only built-in host defaults, public demo HUDs, and official curated HUDs pass through verbatim.
 * Any locally imported or third-party community HUD is normalized to `community_custom`.
 */
export const COCKPIT_HUD_ID_ALLOWLIST = [
  DEFAULT_ANALYTICS_ID,
  'cn.cyclestop.demo.hud.minimal',
  // Build 904 canonical official.* 6 HUDs
  'official.hud.sport-precision',
  'official.hud.sport-chrono',
  'official.hud.digits-stealth',
  'official.hud.digits-problock',
  'official.hud.action-wing',
  'official.hud.action-aero',
  // Backward-compatible legacy candidate IDs
  'cn.cyclestop.hud.sport-gauge',
  'cn.cyclestop.hud.kinetic-digits',
  'cn.cyclestop.hud.action-sculpted'
] as const

export type AllowedCockpitHudId = (typeof COCKPIT_HUD_ID_ALLOWLIST)[number]
export type NormalizedCockpitHudId = AllowedCockpitHudId | typeof COMMUNITY_CUSTOM_ANALYTICS_ID

const UI_SKIN_SET: ReadonlySet<string> = new Set(UI_SKIN_ID_ALLOWLIST)
const COCKPIT_HUD_SET: ReadonlySet<string> = new Set(COCKPIT_HUD_ID_ALLOWLIST)
const UNSAFE_PII_CHAR_RE = /[/\\\s\x00-\x1f\x7f]/

export interface PackSelectionAnalyticsPayload {
  readonly ui_skin_id: NormalizedUiSkinId
  readonly cockpit_hud_id: NormalizedCockpitHudId
}

/**
 * Normalizes an active UI skin selection to a zero-PII analytics identifier.
 * - Null / undefined / blank -> `'default'`
 * - Any `source === 'local'` pack (even if spoofing an official ID) -> `'community_custom'`
 * - Known official / built-in demo ID -> verbatim canonical ID
 * - Unknown / third-party / file path / author name -> `'community_custom'`
 */
export function normalizeUiSkinId(
  packId: string | null | undefined,
  source?: PackSource | null
): NormalizedUiSkinId {
  if (source === 'local') return COMMUNITY_CUSTOM_ANALYTICS_ID
  if (typeof packId !== 'string') return DEFAULT_ANALYTICS_ID
  const trimmed = packId.trim()
  if (trimmed.length === 0) return DEFAULT_ANALYTICS_ID
  if (UNSAFE_PII_CHAR_RE.test(trimmed)) return COMMUNITY_CUSTOM_ANALYTICS_ID
  if (UI_SKIN_SET.has(trimmed)) return trimmed as AllowedUiSkinId
  return COMMUNITY_CUSTOM_ANALYTICS_ID
}

/**
 * Normalizes an active Cockpit HUD selection to a zero-PII analytics identifier.
 * - Null / undefined / blank -> `'default'`
 * - Any `source === 'local'` pack (even if spoofing an official ID) -> `'community_custom'`
 * - Known official / built-in demo ID -> verbatim canonical ID
 * - Unknown / third-party / file path / author name -> `'community_custom'`
 */
export function normalizeCockpitHudId(
  packId: string | null | undefined,
  source?: PackSource | null
): NormalizedCockpitHudId {
  if (source === 'local') return COMMUNITY_CUSTOM_ANALYTICS_ID
  if (typeof packId !== 'string') return DEFAULT_ANALYTICS_ID
  const trimmed = packId.trim()
  if (trimmed.length === 0) return DEFAULT_ANALYTICS_ID
  if (UNSAFE_PII_CHAR_RE.test(trimmed)) return COMMUNITY_CUSTOM_ANALYTICS_ID
  if (COCKPIT_HUD_SET.has(trimmed)) return trimmed as AllowedCockpitHudId
  return COMMUNITY_CUSTOM_ANALYTICS_ID
}

export function buildPackSelectionAnalyticsPayload(input: {
  readonly skinId?: string | null
  readonly skinSource?: PackSource | null
  readonly hudId?: string | null
  readonly hudSource?: PackSource | null
}): PackSelectionAnalyticsPayload {
  return Object.freeze({
    ui_skin_id: normalizeUiSkinId(input.skinId, input.skinSource),
    cockpit_hud_id: normalizeCockpitHudId(input.hudId, input.hudSource)
  })
}
