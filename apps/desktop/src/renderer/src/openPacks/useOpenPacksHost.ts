import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  PackLoader,
  buildPackSelectionAnalyticsPayload,
  inferSkinPackPolarity,
  parseCssColor,
  parseOpenPackSelectionState,
  resolveAllPackSelections,
  type OpenPackSelectionState,
  type OpenPacksHostSnapshot,
  type PackDiagnostic,
  type PackLoaderResult,
  type PackMode,
  type PackSelectionAnalyticsPayload,
  type PackSelectionKey,
  type PackType,
  type ResolvedPackSelections,
  type VerifiedPack
} from '../../../shared/openPacks'
import type { DesktopTheme, DesktopThemeMode } from '../styles/theme'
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

function toHexRgb(raw: string | undefined): string | null {
  if (!raw) return null
  const parsed = parseCssColor(raw)
  if (!parsed) return null
  const hex = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')
  return `#${hex(parsed.r)}${hex(parsed.g)}${hex(parsed.b)}`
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

function inferHeroToneFromSkin(skin: VerifiedPack<'skin'> | null, themeMode: DesktopTheme): 'light' | 'dark' {
  if (!skin) return themeMode
  const pol = inferSkinPackPolarity(skin)
  if (pol === 'light' || pol === 'dark') return pol
  return themeMode
}

export function skinPrefersDarkMode(skin: VerifiedPack<'skin'> | null): boolean {
  if (!skin) return false
  return inferSkinPackPolarity(skin) === 'dark'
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
  readonly activeSkinHeroUrl: string | null
  readonly activeSkinScrimGradient: string | null
  readonly activeSkinHeroTone: 'light' | 'dark'
  readonly activeSkinWindowBg: string | null
  readonly analyticsPayload: PackSelectionAnalyticsPayload
  selectPack(type: PackType, key: PackSelectionKey | null): Promise<{ ok: boolean; reason?: string }>
  selectSkinForSlot(
    slot: 'light' | 'dark',
    key: PackSelectionKey | null,
    options?: { readonly switchThemeToSlot?: boolean }
  ): Promise<{ ok: boolean; reason?: string }>
  reloadPacks(): Promise<void>
}

export function useOpenPacksHost(params: {
  readonly scope: string
  readonly persistedPreferences?: OpenPackSelectionState
  readonly updatePreferences?: (patch: { openPackSelections: OpenPackSelectionState }) => Promise<void>
  readonly theme: DesktopTheme
  readonly onRequestThemeMode?: (mode: DesktopThemeMode) => void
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

  // Owner dual-slot rule: resolve lightSkin & darkSkin independently and activate based on resolvedTheme.
  const selections = useMemo(
    () => resolveAllPackSelections(loaded, persistedSelections, params.theme),
    [loaded, persistedSelections, params.theme]
  )

  const activeSkinToApply = selections.skin

  useEffect(() => {
    applySkinPackCssVariables(activeSkinToApply, params.theme, hostSnapshot.mode, loaded)
  }, [activeSkinToApply, params.theme, hostSnapshot.mode, loaded])

  const activeSkinScrimGradient = useMemo(
    () => (activeSkinToApply ? loaded.themes.compileScrimCssGradient(activeSkinToApply) : null),
    [activeSkinToApply, loaded]
  )

  const activeSkinHeroTone = useMemo(
    () => inferHeroToneFromSkin(activeSkinToApply, params.theme),
    [activeSkinToApply, params.theme]
  )

  const activeSkinWindowBg = useMemo(() => {
    if (!activeSkinToApply) return params.theme === 'dark' ? '#0F1218' : '#F6F5F0'
    const palette =
      params.theme === 'dark' ? activeSkinToApply.entry.modes.dark : activeSkinToApply.entry.modes.light
    return toHexRgb(palette['window.background']) ?? (params.theme === 'dark' ? '#0F1218' : '#F6F5F0')
  }, [activeSkinToApply, params.theme])

  const [activeSkinHeroUrl, setActiveSkinHeroUrl] = useState<string | null>(null)
  useEffect(() => {
    const skin = activeSkinToApply
    if (!skin) {
      setActiveSkinHeroUrl(null)
      return
    }
    const heroMeta = loaded.themes.resolveHeroArtwork(skin)
    const reader = typeof window !== 'undefined' ? window.cycleStopDesktop?.openPacksReadSkinHeroAsset : undefined
    if (!heroMeta || typeof reader !== 'function') {
      setActiveSkinHeroUrl(null)
      return
    }
    let active = true
    let objectUrl: string | null = null
    void reader({
      source: skin.key.source,
      type: 'skin',
      id: skin.key.id,
      version: skin.key.version,
      digest: skin.key.digest
    })
      .then(asset => {
        if (!active || !asset) {
          if (active) setActiveSkinHeroUrl(null)
          return
        }
        if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' && typeof atob === 'function') {
          const bin = atob(asset.dataBase64)
          const bytes = new Uint8Array(bin.length)
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
          objectUrl = URL.createObjectURL(new Blob([bytes], { type: asset.mediaType }))
          setActiveSkinHeroUrl(objectUrl)
        } else {
          setActiveSkinHeroUrl(`data:${asset.mediaType};base64,${asset.dataBase64}`)
        }
      })
      .catch(() => {
        if (active) setActiveSkinHeroUrl(null)
      })
    return () => {
      active = false
      if (objectUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(objectUrl)
      }
    }
  }, [activeSkinToApply, loaded])

  const analyticsPayload = useMemo(
    () =>
      buildPackSelectionAnalyticsPayload({
        skinId: selections.skin?.manifest.id ?? null,
        skinSource: selections.skin?.source ?? null,
        hudId: selections.hud?.manifest.id ?? null,
        hudSource: selections.hud?.source ?? null
      }),
    [selections.skin, selections.hud]
  )

  const persistSelectionPatch = useCallback(
    async (
      localNext: OpenPackSelectionState,
      remotePatch: OpenPackSelectionState
    ): Promise<{ ok: boolean; reason?: string }> => {
      setLocalOverride(localNext)
      writeLocalSelectionCache(params.scope, localNext)
      setNotice(null)
      if (params.updatePreferences) {
        try {
          await params.updatePreferences({ openPackSelections: remotePatch })
        } catch {
          const reason = '资源包选择未能写入偏好文件，已暂存于本机。'
          setNotice(reason)
          return { ok: false, reason }
        }
      }
      return { ok: true }
    },
    [params.scope, params.updatePreferences]
  )

  const selectSkinForSlot = useCallback(
    async (
      slot: 'light' | 'dark',
      key: PackSelectionKey | null,
      options?: { readonly switchThemeToSlot?: boolean }
    ): Promise<{ ok: boolean; reason?: string }> => {
      if (params.frozen) {
        const reason = '骑行进行中已冻结皮肤切换，请结束当前骑行后再更改。'
        setNotice(reason)
        return { ok: false, reason }
      }
      if (key) {
        const found = loaded.themes.getByKey(key)
        if (!found) {
          const reason = `无法切换：未找到通过校验的 skin 资源包 ${key.id}@${key.version}`
          setNotice(reason)
          return { ok: false, reason }
        }
      }
      const slotKey = slot === 'dark' ? 'darkSkin' : 'lightSkin'
      const switchToSlot = options?.switchThemeToSlot ?? false
      const patch: OpenPackSelectionState = {
        [slotKey]: key,
        ...(slot === params.theme || switchToSlot ? { skin: key } : {})
      }
      const next: OpenPackSelectionState = {
        ...persistedSelections,
        ...patch
      }
      const res = await persistSelectionPatch(next, patch)
      if (res.ok && switchToSlot && slot !== params.theme) {
        params.onRequestThemeMode?.(slot)
      }
      return res
    },
    [loaded.themes, params.frozen, params.onRequestThemeMode, params.theme, persistSelectionPatch, persistedSelections]
  )

  const selectPack = useCallback(
    async (type: PackType, key: PackSelectionKey | null): Promise<{ ok: boolean; reason?: string }> => {
      // Build 904 spec §1.3: Cockpit HUD packs support live 1-click hot-switching during an active ride
      // (zero 3D reload, zero resistance interruption); scene / rider / skin remain frozen during ride.
      if (params.frozen && type !== 'hud') {
        const reason = '骑行进行中已冻结资源包切换，请结束当前骑行后再更改。'
        setNotice(reason)
        return { ok: false, reason }
      }
      if (type === 'skin') {
        const pack = key ? loaded.themes.getByKey(key) : null
        if (key && !pack) {
          const reason = `无法切换：未找到通过校验的 skin 资源包 ${key.id}@${key.version}`
          setNotice(reason)
          return { ok: false, reason }
        }
        const pol = pack ? inferSkinPackPolarity(pack) : params.theme
        const targetSlot: 'light' | 'dark' = pol === 'dark' ? 'dark' : pol === 'light' ? 'light' : params.theme
        return selectSkinForSlot(targetSlot, key, { switchThemeToSlot: targetSlot !== params.theme })
      }
      if (key) {
        const registry =
          type === 'scene'
            ? loaded.scenes
            : type === 'rider'
              ? loaded.riders
              : loaded.huds
        if (!registry.getByKey(key)) {
          const reason = `无法切换：未找到通过校验的 ${type} 资源包 ${key.id}@${key.version}`
          setNotice(reason)
          return { ok: false, reason }
        }
      }
      // Send minimal per-field patch so in-ride HUD hot-switch never collides with non-HUD ride locks.
      const patch: OpenPackSelectionState = { [type]: key }
      const next: OpenPackSelectionState = {
        ...persistedSelections,
        ...patch
      }
      return persistSelectionPatch(next, patch)
    },
    [loaded, params.frozen, params.theme, persistSelectionPatch, persistedSelections, selectSkinForSlot]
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
    activeSkinHeroUrl,
    activeSkinScrimGradient,
    activeSkinHeroTone,
    activeSkinWindowBg,
    analyticsPayload,
    selectPack,
    selectSkinForSlot,
    reloadPacks
  }
}
