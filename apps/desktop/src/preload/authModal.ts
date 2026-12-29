import { platformOriginDefault } from '../shared/buildIdentity'
import { contextBridge, ipcRenderer } from 'electron'

export const AUTH_MODAL_OPEN_EXTERNAL_CHANNEL = 'auth-modal:open-external'
export const AUTH_MODAL_ORIGIN_ARG_PREFIX = '--cyclestop-auth-origin='
export const DEFAULT_AUTH_MODAL_ORIGIN = platformOriginDefault

export interface CyclestopAuthModalBridge {
  readonly isFirstPartyDesktopLogin: true
  openInSystemBrowser(): Promise<void>
}

export function resolveAllowedAuthModalOrigin(argv: readonly string[] = process.argv): string {
  for (const arg of argv) {
    if (typeof arg === 'string' && arg.startsWith(AUTH_MODAL_ORIGIN_ARG_PREFIX)) {
      const candidate = arg.slice(AUTH_MODAL_ORIGIN_ARG_PREFIX.length)
      try {
        return new URL(candidate).origin
      } catch {
        return DEFAULT_AUTH_MODAL_ORIGIN
      }
    }
  }
  return DEFAULT_AUTH_MODAL_ORIGIN
}

export function isAllowedAuthModalOrigin(origin: string | undefined, allowedOrigin: string): boolean {
  if (typeof origin !== 'string' || origin.length === 0) return false
  try {
    return new URL(origin).origin === new URL(allowedOrigin).origin
  } catch {
    return false
  }
}

export function createAuthModalBridge(
  invoke: (channel: string) => Promise<unknown>
): CyclestopAuthModalBridge {
  return Object.freeze({
    isFirstPartyDesktopLogin: true as const,
    openInSystemBrowser: async (): Promise<void> => {
      await invoke(AUTH_MODAL_OPEN_EXTERNAL_CHANNEL)
    }
  })
}

if (
  typeof window !== 'undefined' &&
  typeof contextBridge?.exposeInMainWorld === 'function' &&
  typeof ipcRenderer?.invoke === 'function'
) {
  const allowedOrigin = resolveAllowedAuthModalOrigin()
  if (isAllowedAuthModalOrigin(window.location?.origin, allowedOrigin)) {
    contextBridge.exposeInMainWorld(
      'cyclestopAuthModal',
      createAuthModalBridge((channel) => ipcRenderer.invoke(channel))
    )
  }
}
