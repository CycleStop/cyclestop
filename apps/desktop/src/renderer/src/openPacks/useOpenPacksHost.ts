import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  PackLoader,
  parseOpenPackSelectionState,
  resolveAllPackSelections,
  type OpenPackSelectionState,
  type OpenPacksHostSnapshot,
  type PackDiagnostic,
  type PackLoaderResult,
  type PackMode,
  type PackSelectionKey,
  type PackType,
  type ResolvedPackSelections,
  type VerifiedPack
} from '../../../shared/openPacks'
import type { DesktopTheme } from '../styles/theme'
import {
  fetchOpenPacksHostSnapshot,
  getBundledOpenPacksIndex,
  getPackMode,
  hasDesktopOpenPacksIpc
} from './virtualOpenPacks'

const STORAGE_KEY_PREFIX = 'cyclestop.openPackSelections.'
const APPLIED_SKIN_VARS_KEY = '__csAppliedSkinVars'

function readLocalSelectionCache(scope: string): OpenPackSelectionState | null {
  try {
    if (typeof localStorage === 'undefined') return null
    const raw = localStorage.getItem(`${STORAGE_KEY_PREFIX}${scope}`)
    if (!raw) return null
    return parseOpenPackSelectionState(JSON.parse(raw))
  } catch {
    return null
  }
}

function writeLocalSelectionCache(scope: string, state: OpenPackSelectionState): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(`${STORAGE_KEY_PREFIX}${scope}`, JSON.stringify(state))
    }
  } catch {
    // Ignore storage restrictions
  }
}

export function applySkinPackCssVariables(
  skin: VerifiedPack<'skin'> | null,
  themeMode: DesktopTheme,
  packMode: PackMode,
  loaded: PackLoaderResult
): void {
  if (typeof document === 'undefined' || !document.documentElement) return
  const root = document.documentElement
  root.setAttribute('data-cs-pack-mode', packMode)

  const prevApplied = (root as unknown as Record<string, string[] | undefined>)[APPLIED_SKIN_VARS_KEY] ?? []
  for (const key of prevApplied) {
    root.style.removeProperty(key)
  }

  const nextApplied: string[] = []
  if (skin) {
    const compiled = loaded.themes.compileCssVars(skin)
    const map = themeMode === 'dark' ? compiled.dark : compiled.light
    for (const [cssVar, val] of Object.entries(map)) {
      root.style.setProperty(cssVar, val)
      nextApplied.push(cssVar)
    }
    if (packMode === 'demo') {
      root.style.setProperty('--cs-font-body', compiled.systemFontFamily)
      root.style.setProperty('--cs-font-sans', compiled.systemFontFamily)
      root.style.setProperty('--cs-font-heading', compiled.systemFontFamily)
      root.style.setProperty('--cs-font-metric', compiled.systemFontFamily)
      nextApplied.push('--cs-font-body', '--cs-font-sans', '--cs-font-heading', '--cs-font-metric')
    }
    root.setAttribute('data-cs-skin-pack', `${skin.source}:${skin.manifest.id}@${skin.manifest.version}`)
  } else {
    root.removeAttribute('data-cs-skin-pack')
  }
  ;(root as unknown as Record<string, string[] | undefined>)[APPLIED_SKIN_VARS_KEY] = nextApplied
}

export interface OpenPacksHostController {
  readonly mode: PackMode
  readonly loaded: PackLoaderResult
  readonly selections: ResolvedPackSelections
  readonly persistedSelections: OpenPackSelectionState
  readonly frozen: boolean
  readonly diagnostics: readonly PackDiagnostic[]
  readonly thirdPartyNoticesText: string
  readonly thirdPartyNoticesSource: string | null
  readonly notice: string | null
  selectPack(type: PackType, key: PackSelectionKey | null): Promise<{ ok: boolean; reason?: string }>
  reloadPacks(): Promise<void>
}

export function useOpenPacksHost(params: {
  readonly scope: string
  readonly persistedPreferences?: OpenPackSelectionState
  readonly updatePreferences?: (patch: { openPackSelections: OpenPackSelectionState }) => Promise<void>
  readonly theme: DesktopTheme
  readonly frozen: boolean
  readonly initialSnapshot?: OpenPacksHostSnapshot
}): OpenPacksHostController {
  const [hostSnapshot, setHostSnapshot] = useState<OpenPacksHostSnapshot>(() => {
    if (params.initialSnapshot) return params.initialSnapshot
    // When Electron main-process IPC is available, wait for the authoritative main snapshot
    // rather than pre-seeding from the Vite virtual cache (prevents resurrecting rejected packs).
    if (hasDesktopOpenPacksIpc()) {
      return {
        mode: getPackMode(),
        schemaVersion: '0.1.0',
        packs: [],
        diagnostics: [],
        thirdPartyNoticesText: '',
        thirdPartyNoticesSource: null,
        trustedOfficialDigests: []
      }
    }
    const bundled = getBundledOpenPacksIndex()
    return {
      mode: getPackMode(),
      schemaVersion: bundled.schemaVersion || '0.1.0',
      packs: (bundled.packs ?? []) as unknown as OpenPacksHostSnapshot['packs'],
      diagnostics: [],
      thirdPartyNoticesText: bundled.thirdPartyNotices ?? '',
      thirdPartyNoticesSource: bundled.thirdPartyNotices ? 'open-packs/THIRD_PARTY_NOTICES.generated.txt' : null,
      trustedOfficialDigests: []
    }
  })
  const [localOverride, setLocalOverride] = useState<OpenPackSelectionState | null>(() =>
    readLocalSelectionCache(params.scope)
  )
  const [notice, setNotice] = useState<string | null>(null)

  useEffect(() => {
    setLocalOverride(readLocalSelectionCache(params.scope))
  }, [params.scope])

  useEffect(() => {
    if (params.initialSnapshot) return
    let live = true
    void fetchOpenPacksHostSnapshot().then(snap => {
      if (live) setHostSnapshot(snap)
    })
    return () => {
      live = false
    }
  }, [params.initialSnapshot])

  const loaded = useMemo(
    () =>
      PackLoader.load({
        mode: hostSnapshot.mode,
        entries: hostSnapshot.packs,
        trustedOfficialDigests: new Set(hostSnapshot.trustedOfficialDigests),
        preDiagnostics: hostSnapshot.diagnostics
      }),
    [hostSnapshot]
  )

  const persistedSelections = useMemo<OpenPackSelectionState>(
    () => ({
      ...(localOverride ?? {}),
      ...(params.persistedPreferences ?? {})
    }),
    [localOverride, params.persistedPreferences]
  )

  const selections = useMemo(
    () => resolveAllPackSelections(loaded, persistedSelections),
    [loaded, persistedSelections]
  )

  // Apply selected Skin Pack tokens cleanly on theme or selection changes.
  // In official mode, only apply custom Skin Pack tokens when user explicitly selected one.
  const activeSkinToApply = useMemo(() => {
    if (hostSnapshot.mode === 'demo') return selections.skin
    return persistedSelections.skin ? selections.skin : null
  }, [hostSnapshot.mode, persistedSelections.skin, selections.skin])

  useEffect(() => {
    applySkinPackCssVariables(activeSkinToApply, params.theme, hostSnapshot.mode, loaded)
  }, [activeSkinToApply, params.theme, hostSnapshot.mode, loaded])

  const selectPack = useCallback(
    async (type: PackType, key: PackSelectionKey | null): Promise<{ ok: boolean; reason?: string }> => {
      if (params.frozen) {
        const reason = '骑行进行中已冻结资源包切换，请结束当前骑行后再更改。'
        setNotice(reason)
        return { ok: false, reason }
      }
      if (key) {
        const registry =
          type === 'scene'
            ? loaded.scenes
            : type === 'rider'
              ? loaded.riders
              : type === 'skin'
                ? loaded.themes
                : loaded.huds
        if (!registry.getByKey(key)) {
          const reason = `无法切换：未找到通过校验的 ${type} 资源包 ${key.id}@${key.version}`
          setNotice(reason)
          return { ok: false, reason }
        }
      }
      const next: OpenPackSelectionState = {
        ...persistedSelections,
        [type]: key
      }
      setLocalOverride(next)
      writeLocalSelectionCache(params.scope, next)
      setNotice(null)
      if (params.updatePreferences) {
        try {
          await params.updatePreferences({ openPackSelections: next })
        } catch {
          const reason = '资源包选择未能写入偏好文件，已暂存于本机。'
          setNotice(reason)
          return { ok: false, reason }
        }
      }
      return { ok: true }
    },
    [loaded, params.frozen, params.scope, params.updatePreferences, persistedSelections]
  )

  const reloadPacks = useCallback(async () => {
    const api = typeof window !== 'undefined' ? window.cycleStopDesktop : undefined
    if (api?.openPacksReload) {
      const next = await api.openPacksReload()
      setHostSnapshot(next)
      return
    }
    const next = await fetchOpenPacksHostSnapshot()
    setHostSnapshot(next)
  }, [])

  const diagnostics = useMemo(
    () => [...loaded.diagnostics, ...selections.fallbackNotices],
    [loaded.diagnostics, selections.fallbackNotices]
  )

  return {
    mode: hostSnapshot.mode,
    loaded,
    selections,
    persistedSelections,
    frozen: params.frozen,
    diagnostics,
    thirdPartyNoticesText: hostSnapshot.thirdPartyNoticesText,
    thirdPartyNoticesSource: hostSnapshot.thirdPartyNoticesSource,
    notice,
    selectPack,
    reloadPacks
  }
}
