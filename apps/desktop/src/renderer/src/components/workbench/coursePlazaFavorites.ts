import { useCallback, useEffect, useMemo, useState } from 'react'
import type { Preferences } from '../../../../shared/contracts'

const STORAGE_PREFIX = 'cyclestop.coursePlaza.favorites.v1:'
const VALID_ID = /^[A-Za-z0-9_-]{1,256}$/
const MAX_FAVORITES = 500

export function sanitizeFavoriteIds(ids: readonly unknown[] | undefined | null): string[] {
  if (!Array.isArray(ids)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of ids) {
    if (typeof item === 'string' && VALID_ID.test(item) && !seen.has(item)) {
      seen.add(item)
      out.push(item)
      if (out.length >= MAX_FAVORITES) break
    }
  }
  return out
}

export function mergeFavoriteWorkoutIds(
  localIds: readonly string[],
  remoteIds: readonly string[] | null | undefined
): string[] {
  return sanitizeFavoriteIds([...(remoteIds ?? []), ...localIds])
}

export function toggleFavoriteId(current: readonly string[], workoutId: string): string[] {
  if (!VALID_ID.test(workoutId)) return [...current]
  if (current.includes(workoutId)) {
    return current.filter(id => id !== workoutId)
  }
  return [workoutId, ...current].slice(0, MAX_FAVORITES)
}

export function readStoredFavoriteIds(scope: string): string[] {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return []
    const raw = window.localStorage.getItem(`${STORAGE_PREFIX}${scope}`)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    return sanitizeFavoriteIds(Array.isArray(parsed) ? parsed : [])
  } catch {
    return []
  }
}

export function writeStoredFavoriteIds(scope: string, ids: readonly string[]): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return
    window.localStorage.setItem(`${STORAGE_PREFIX}${scope}`, JSON.stringify(sanitizeFavoriteIds(ids)))
  } catch {
    // Ignore storage quota/privacy mode failures
  }
}

export type FavoritesAccountPort = {
  scope: string
  preferences: Preferences
  updatePreferences(patch: Partial<Preferences>): Promise<unknown>
}

export function useCoursePlazaFavorites(account: FavoritesAccountPort) {
  const prefIds = account.preferences.favoriteWorkoutIds
  const [favoriteList, setFavoriteList] = useState<string[]>(() => {
    const fromPref = sanitizeFavoriteIds(prefIds)
    const fromLocal = readStoredFavoriteIds(account.scope)
    return fromPref.length > 0 ? fromPref : fromLocal
  })

  // Keep synchronized when account scope or host preferences reload (e.g. sign-in / Phase B sync)
  useEffect(() => {
    const fromPref = sanitizeFavoriteIds(prefIds)
    const fromLocal = readStoredFavoriteIds(account.scope)
    const next = prefIds !== undefined ? fromPref : fromLocal
    setFavoriteList(next)
    writeStoredFavoriteIds(account.scope, next)
  }, [account.scope, prefIds])

  const favoriteIds = useMemo(() => new Set(favoriteList), [favoriteList])

  const toggleFavorite = useCallback(
    (workoutId: string) => {
      setFavoriteList(prev => {
        const next = toggleFavoriteId(prev, workoutId)
        writeStoredFavoriteIds(account.scope, next)
        void account.updatePreferences({ favoriteWorkoutIds: next }).catch(() => undefined)
        return next
      })
    },
    [account]
  )

  return {
    favoriteIds,
    favoriteList,
    toggleFavorite
  }
}
