import { isTrainerDifficulty } from '../shared/segmentContracts'
import { join } from 'node:path'
import type { OwnerScope, Preferences } from '../shared/contracts'
import { isValidSemver } from '../shared/desktopReleaseContract'
import { isValidFtp } from '../shared/effectiveFtp'
import {
  normalizeGraphicsPreferences,
  normalizeGraphicsRuntimeSnapshot,
  toLegacyQualityPreset
} from '../shared/graphicsPreferences'
import { packSelectionKeyEquals, parseOpenPackSelectionState, type OpenPackSelectionState } from '../shared/openPacks'
import { parseRiderAppearancePreference } from '../shared/riderAppearance'
import { object, readLocalJson, writeLocalJson } from './localJson'
import { ownerDirectory } from './ownerScope'

const FAVORITE_WORKOUT_ID_PATTERN = /^[A-Za-z0-9_-]{1,256}$/
const MAX_FAVORITE_WORKOUT_IDS = 500
const ATMOSPHERE_KEY_PATTERN = /^[a-z0-9_-]{1,128}$/
const ATMOSPHERE_VALUE_PATTERN = /^[a-z0-9_-]{1,64}$/
const MAX_ATMOSPHERE_PREFS = 64

function parseSceneAtmospherePreferences(value: unknown): Record<string, string> | null {
  const rec = object(value)
  if (!rec) return null
  const entries = Object.entries(rec)
  if (entries.length > MAX_ATMOSPHERE_PREFS) return null
  const out: Record<string, string> = {}
  for (const [k, v] of entries) {
    if (!ATMOSPHERE_KEY_PATTERN.test(k) || typeof v !== 'string' || !ATMOSPHERE_VALUE_PATTERN.test(v)) {
      return null
    }
    out[k] = v
  }
  return out
}

function parseFavoriteWorkoutIds(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > MAX_FAVORITE_WORKOUT_IDS) return null
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of value) {
    if (typeof item !== 'string' || !FAVORITE_WORKOUT_ID_PATTERN.test(item)) return null
    if (!seen.has(item)) {
      seen.add(item)
      result.push(item)
    }
  }
  return result
}

function parse(value: unknown, legacyQualityFallback?: unknown): Partial<Preferences> {
  const input = object(value)
  if (!input) throw new Error('INVALID_PREFERENCES')
  const patch: Partial<Preferences> = {}
  const effectiveLegacyQuality =
    input.qualityPreset === 'low' || input.qualityPreset === 'standard' || input.qualityPreset === 'high'
      ? input.qualityPreset
      : legacyQualityFallback
  for (const [key, value] of Object.entries(input)) {
    if (key === 'manualFtpWatts' && (value === null || isValidFtp(value))) patch[key] = value
    else if (key === 'defaultViewMode' && (value === '2d' || value === '3d')) patch[key] = value
    else if (key === 'minimalLayout' && (value === 'portrait' || value === 'compact')) patch[key] = value
    else if (key === 'qualityPreset' && (value === 'low' || value === 'standard' || value === 'high')) patch[key] = value
    else if (
      key === 'homeHeroArt' &&
      (value === 'studio-v2' || value === 'dawn-road' || value === 'studio-classic')
    ) {
      patch[key] = value
    }
    else if (key === 'workoutSceneId' && typeof value === 'string' && /^[a-z0-9-]{1,256}$/.test(value)) patch[key] = value
    else if (key === 'trainerDifficultyPercent' && isTrainerDifficulty(value)) patch[key] = value
    else if ((key === 'segmentWarmupEnabled' || key === 'sceneDebugEnabled') && typeof value === 'boolean') patch[key] = value
    else if (key === 'favoriteWorkoutIds') {
      const ids = parseFavoriteWorkoutIds(value)
      if (!ids) throw new Error('INVALID_PREFERENCES')
      patch[key] = ids
    }
    else if (key === 'dismissedUpdateVersion' && (value === null || isValidSemver(value))) {
      patch[key] = value
    }
    else if (key === 'riderAppearance') {
      const appearance = parseRiderAppearancePreference(value)
      if (!appearance) throw new Error('INVALID_PREFERENCES')
      patch[key] = appearance
    }
    else if (key === 'openPackSelections') {
      const selections = parseOpenPackSelectionState(value)
      if (!selections) throw new Error('INVALID_PREFERENCES')
      patch[key] = selections
    }
    else if (key === 'sceneAtmospherePreferences') {
      const prefs = parseSceneAtmospherePreferences(value)
      if (!prefs) throw new Error('INVALID_PREFERENCES')
      patch[key] = prefs
    }
    else if (key === 'graphics') {
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('INVALID_PREFERENCES')
      patch[key] = normalizeGraphicsPreferences(value, effectiveLegacyQuality, 'high')
    }
    else if (key === 'graphicsRuntime') {
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('INVALID_PREFERENCES')
      const normalizedRuntime = normalizeGraphicsRuntimeSnapshot(value, 'high')
      // P2-02: Ignore live snapshots at storage layer so previous last_trial history on disk is preserved untouched.
      if (normalizedRuntime.snapshotType !== 'live') {
        patch[key] = {
          ...normalizedRuntime,
          sessionActive: false
        }
      }
    }
    else throw new Error('INVALID_PREFERENCES')
  }
  return patch
}

function sameSelectionKey(
  a: OpenPackSelectionState[keyof OpenPackSelectionState],
  b: OpenPackSelectionState[keyof OpenPackSelectionState]
): boolean {
  if (!a && !b) return true
  if (!a || !b) return false
  return packSelectionKeyEquals(a, b)
}

/**
 * During an active ride, only live HUD hot-switching (`openPackSelections.hud`) is allowed.
 * Mutating `scene`, `rider`, `skin`, `lightSkin`, or `darkSkin` remains strictly locked.
 */
export function isInRideSafeOpenPackSelectionsPatch(
  current: OpenPackSelectionState | undefined,
  rawPatch: unknown
): boolean {
  const parsed = parseOpenPackSelectionState(rawPatch)
  if (!parsed) return false
  const prev = current ?? {}
  if (Object.hasOwn(parsed, 'scene') && !sameSelectionKey(parsed.scene, prev.scene)) return false
  if (Object.hasOwn(parsed, 'rider') && !sameSelectionKey(parsed.rider, prev.rider)) return false
  if (Object.hasOwn(parsed, 'skin') && !sameSelectionKey(parsed.skin, prev.skin)) return false
  if (Object.hasOwn(parsed, 'lightSkin') && !sameSelectionKey(parsed.lightSkin, prev.lightSkin)) return false
  if (Object.hasOwn(parsed, 'darkSkin') && !sameSelectionKey(parsed.darkSkin, prev.darkSkin)) return false
  return true
}

export class PreferencesStore {
  private pending = new Map<OwnerScope, Promise<Preferences>>()
  constructor(private readonly root: string) {}
  private path(scope: OwnerScope) { return join(ownerDirectory(this.root, scope), 'preferences.json') }

  async get(scope: OwnerScope): Promise<Preferences> {
    try { return { manualFtpWatts: null, ...parse(await readLocalJson(this.path(scope))) } }
    catch { return { manualFtpWatts: null } }
  }

  async update(scope: OwnerScope, input: unknown): Promise<Preferences> {
    const rawInput = object(input)
    if (!rawInput) throw new Error('INVALID_PREFERENCES')
    const write = (this.pending.get(scope)?.catch(() => {}) ?? Promise.resolve()).then(async () => {
      const current = await this.get(scope)
      const patch = parse(rawInput, current.qualityPreset)
      const resolvedAuto = patch.graphicsRuntime?.resolvedAutoPreset ?? current.graphicsRuntime?.resolvedAutoPreset ?? 'high'
      const merged: Preferences = { ...current, ...patch }
      if (patch.openPackSelections) {
        merged.openPackSelections = {
          ...(current.openPackSelections ?? {}),
          ...patch.openPackSelections
        }
      }
      if (patch.graphics) {
        merged.qualityPreset = toLegacyQualityPreset(patch.graphics, resolvedAuto)
      }
      await writeLocalJson(this.path(scope), merged)
      return merged
    })
    this.pending.set(scope, write)
    try { return await write } finally { if (this.pending.get(scope) === write) this.pending.delete(scope) }
  }
}
