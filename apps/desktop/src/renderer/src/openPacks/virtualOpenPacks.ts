import openPacksIndex from 'virtual:cyclestop-open-packs'
import type { CycleStopPackMode, OpenPacksIndex } from '../../../open-packs'
import {
  isSafeHttpsUrl,
  type OpenPackIndexEntry,
  type OpenPacksHostSnapshot,
  type PackMode
} from '../../../shared/openPacks'

export function getPackMode(): PackMode {
  const mode = (import.meta.env.CYCLESTOP_PACK_MODE as CycleStopPackMode | undefined) ?? 'official'
  return mode === 'demo' ? 'demo' : 'official'
}

export function isDemoPackMode(): boolean {
  return getPackMode() === 'demo'
}

export function getBundledOpenPacksIndex(): OpenPacksIndex {
  return openPacksIndex ?? { schemaVersion: '0.1.0', packs: [] }
}

export function hasDesktopOpenPacksIpc(): boolean {
  return typeof window !== 'undefined' && typeof window.cycleStopDesktop?.openPacksState === 'function'
}

/**
 * Fetches the authoritative open-packs snapshot:
 * - Inside Electron (`window.cycleStopDesktop.openPacksState` available): Main process
 *   `OpenPacksHostService` is the SOLE authority. Never merge or resurrect packs from
 *   the Vite virtual bundle on top of IPC state (so deleted, missing, or corrupt packs
 *   rejected by main can never reappear in the UI).
 * - Outside Electron (pure offline browser / component harness without preload): falls
 *   back to `virtual:cyclestop-open-packs`.
 */
export async function fetchOpenPacksHostSnapshot(): Promise<OpenPacksHostSnapshot> {
  const mode = getPackMode()
  const api = typeof window !== 'undefined' ? window.cycleStopDesktop : undefined
  if (api?.openPacksState) {
    try {
      const ipcSnap = await api.openPacksState()
      return {
        mode: ipcSnap.mode ?? mode,
        schemaVersion: ipcSnap.schemaVersion || '0.1.0',
        packs: [...(ipcSnap.packs ?? [])],
        diagnostics: [...(ipcSnap.diagnostics ?? [])],
        thirdPartyNoticesText: ipcSnap.thirdPartyNoticesText ?? '',
        thirdPartyNoticesSource: ipcSnap.thirdPartyNoticesSource ?? null,
        trustedOfficialDigests: [...(ipcSnap.trustedOfficialDigests ?? [])]
      }
    } catch (error) {
      return {
        mode,
        schemaVersion: '0.1.0',
        packs: [],
        diagnostics: [
          {
            code: 'OPEN_PACKS_IPC_FAILED',
            severity: 'error',
            path: 'ipc:openPacks:state',
            message: `未能从主进程读取开放资产包状态: ${error instanceof Error ? error.message : String(error)}`
          }
        ],
        thirdPartyNoticesText: '',
        thirdPartyNoticesSource: null,
        trustedOfficialDigests: []
      }
    }
  }

  const bundled = getBundledOpenPacksIndex()
  const bundledEntries = (bundled.packs ?? []) as unknown as OpenPackIndexEntry[]
  return {
    mode,
    schemaVersion: bundled.schemaVersion || '0.1.0',
    packs: bundledEntries,
    diagnostics: [],
    thirdPartyNoticesText: bundled.thirdPartyNotices ?? '',
    thirdPartyNoticesSource: bundled.thirdPartyNotices ? 'open-packs/THIRD_PARTY_NOTICES.generated.txt' : null,
    trustedOfficialDigests: []
  }
}

export async function openPackAttributionUrl(url: string): Promise<boolean> {
  if (!isSafeHttpsUrl(url)) return false
  const api = typeof window !== 'undefined' ? window.cycleStopDesktop : undefined
  if (api?.openPackExternalUrl) {
    await api.openPackExternalUrl(url)
    return true
  }
  return false
}
