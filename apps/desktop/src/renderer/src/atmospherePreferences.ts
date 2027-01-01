import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  resolveAtmosphereWorldKey,
  SCENE_ATMOSPHERE_STORAGE_KEY,
  type SceneAtmospherePreferences
} from '../../shared/sceneWeather'

const ATMOSPHERE_CHANGE_EVENT = 'cyclestop:scene-atmosphere-change'
const KEY_RE = /^[a-z0-9_-]{1,128}$/
const VAL_RE = /^[a-z0-9_-]{1,64}$/

function sanitizePreferences(raw: unknown): SceneAtmospherePreferences {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: SceneAtmospherePreferences = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (KEY_RE.test(k) && typeof v === 'string' && VAL_RE.test(v)) {
      out[k] = v
    }
  }
  return out
}

export function readLocalSceneAtmospherePreferences(): SceneAtmospherePreferences {
  if (typeof window === 'undefined' || !window.localStorage) return {}
  try {
    const raw = window.localStorage.getItem(SCENE_ATMOSPHERE_STORAGE_KEY)
    if (!raw) return {}
    return sanitizePreferences(JSON.parse(raw))
  } catch {
    return {}
  }
}

export function writeLocalSceneAtmospherePreferences(next: SceneAtmospherePreferences): void {
  if (typeof window === 'undefined' || !window.localStorage) return
  try {
    window.localStorage.setItem(SCENE_ATMOSPHERE_STORAGE_KEY, JSON.stringify(sanitizePreferences(next)))
    window.dispatchEvent(new CustomEvent(ATMOSPHERE_CHANGE_EVENT))
  } catch {
    // Ignore storage quota or private browsing errors
  }
}

export function saveWorldAtmospherePreference(
  worldOrSegmentId: string | null | undefined,
  presetId: string,
  accountPrefs?: Readonly<SceneAtmospherePreferences> | null,
  persistToAccount?: (next: SceneAtmospherePreferences) => void
): SceneAtmospherePreferences {
  const canonicalKey = resolveAtmosphereWorldKey(worldOrSegmentId) ?? worldOrSegmentId?.trim().toLowerCase() ?? ''
  const normalizedPreset = presetId.trim().toLowerCase()
  const base: SceneAtmospherePreferences = {
    ...sanitizePreferences(accountPrefs),
    ...readLocalSceneAtmospherePreferences()
  }
  if (!KEY_RE.test(canonicalKey) || !VAL_RE.test(normalizedPreset)) {
    return base
  }
  const next: SceneAtmospherePreferences = {
    ...base,
    [canonicalKey]: normalizedPreset
  }
  writeLocalSceneAtmospherePreferences(next)
  persistToAccount?.(next)
  return next
}

export function useSceneAtmospherePreferences(
  accountPrefs?: Readonly<SceneAtmospherePreferences> | null,
  persistToAccount?: (next: SceneAtmospherePreferences) => void
): {
  preferences: SceneAtmospherePreferences
  setWorldAtmosphere: (worldOrSegmentId: string | null | undefined, presetId: string) => void
} {
  const [localPrefs, setLocalPrefs] = useState<SceneAtmospherePreferences>(() =>
    readLocalSceneAtmospherePreferences()
  )

  useEffect(() => {
    if (typeof window === 'undefined') return
    const sync = () => setLocalPrefs(readLocalSceneAtmospherePreferences())
    const onStorage = (event: StorageEvent) => {
      if (!event.key || event.key === SCENE_ATMOSPHERE_STORAGE_KEY) sync()
    }
    window.addEventListener(ATMOSPHERE_CHANGE_EVENT, sync)
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener(ATMOSPHERE_CHANGE_EVENT, sync)
      window.removeEventListener('storage', onStorage)
    }
  }, [])

  const preferences = useMemo<SceneAtmospherePreferences>(
    () => ({
      ...sanitizePreferences(accountPrefs),
      ...localPrefs
    }),
    [accountPrefs, localPrefs]
  )

  const setWorldAtmosphere = useCallback(
    (worldOrSegmentId: string | null | undefined, presetId: string) => {
      const next = saveWorldAtmospherePreference(worldOrSegmentId, presetId, accountPrefs, persistToAccount)
      setLocalPrefs(next)
    },
    [accountPrefs, persistToAccount]
  )

  return { preferences, setWorldAtmosphere }
}
