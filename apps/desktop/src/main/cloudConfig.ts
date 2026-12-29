import type { PackMode } from '../shared/openPacks'
import type { DesktopCloudMode, DesktopCloudState, DesktopRuntimeAdapter } from '../shared/contracts'

export interface CustomCloudConfig {
  readonly issuerOrigin: string
  readonly apiOrigin: string
  readonly resource?: string
  readonly clientId: string
  readonly redirectUri: string
  readonly scopes: readonly string[]
  readonly fitUploadEnabled: boolean
  readonly plannedWorkoutsSyncEnabled: boolean
}

export interface ResolvedDesktopCloudConfig {
  readonly packMode: PackMode
  readonly cloudMode: DesktopCloudMode
  readonly adapter: DesktopRuntimeAdapter
  readonly customCloud: CustomCloudConfig | null
  readonly state: DesktopCloudState
}

const VALID_ADAPTERS = new Set<DesktopRuntimeAdapter>(['ble', 'fake', 'rigsim'])
const VALID_CUSTOM_SCOPES = new Set([
  'read:profile',
  'read:training_load',
  'read:activities',
  'write:profile',
  'write:activities',
  'read:workouts',
  'write:workouts'
])

function isLoopbackHost(hostname: string): boolean {
  return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]'
}

function parseOriginStrict(raw: unknown, allowLoopback: boolean): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    return null
  }
  if (url.username || url.password || url.search || url.hash) return null
  if (url.pathname !== '/' && url.pathname !== '') return null
  if (url.protocol === 'https:') return url.origin
  if (allowLoopback && url.protocol === 'http:' && isLoopbackHost(url.hostname)) return url.origin
  return null
}

function parseLoopbackRedirectUri(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    return null
  }
  // RFC 8252 §7.3 loopback redirect URI for desktop native apps (no credentials, no hash).
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1') return null
  if (url.username || url.password || url.hash || url.search) return null
  if (!url.pathname.startsWith('/')) return null
  return url.toString()
}

/**
 * Validates an optional externally-injected custom cloud configuration.
 * - Fails closed (returns `null`) when missing, incomplete, or invalid.
 * - NEVER falls back to official private domains, official client IDs, or DCR.
 */
export function parseCustomCloudConfig(
  rawInput: unknown,
  options?: { readonly allowLoopback?: boolean }
): CustomCloudConfig | null {
  if (!rawInput) return null
  let obj: Record<string, unknown>
  if (typeof rawInput === 'string') {
    const trimmed = rawInput.trim()
    if (!trimmed) return null
    try {
      const parsed = JSON.parse(trimmed) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
      obj = parsed as Record<string, unknown>
    } catch {
      return null
    }
  } else if (typeof rawInput === 'object' && !Array.isArray(rawInput)) {
    obj = rawInput as Record<string, unknown>
  } else {
    return null
  }

  const allowLoopback = options?.allowLoopback === true
  const issuerOrigin = parseOriginStrict(obj.issuerOrigin, allowLoopback)
  const apiOrigin = parseOriginStrict(obj.apiOrigin, allowLoopback)
  const redirectUri = parseLoopbackRedirectUri(obj.redirectUri)
  const clientId = typeof obj.clientId === 'string' ? obj.clientId.trim() : ''
  if (!issuerOrigin || !apiOrigin || !redirectUri) return null
  if (!/^[a-zA-Z0-9._-]{3,128}$/.test(clientId)) return null

  let resource: string | undefined
  if (obj.resource !== undefined && obj.resource !== null && obj.resource !== '') {
    if (typeof obj.resource !== 'string') return null
    try {
      const resUrl = new URL(obj.resource.trim())
      if (
        resUrl.username ||
        resUrl.password ||
        resUrl.hash ||
        (resUrl.protocol !== 'https:' && !(allowLoopback && resUrl.protocol === 'http:' && isLoopbackHost(resUrl.hostname)))
      ) {
        return null
      }
      resource = resUrl.toString()
    } catch {
      return null
    }
  }

  const rawScopes = Array.isArray(obj.scopes) ? obj.scopes : []
  const scopes: string[] = []
  const seenScopes = new Set<string>()
  for (const s of rawScopes) {
    if (typeof s !== 'string' || !VALID_CUSTOM_SCOPES.has(s) || seenScopes.has(s)) {
      return null
    }
    seenScopes.add(s)
    scopes.push(s)
  }
  if (scopes.length === 0) return null

  return {
    issuerOrigin,
    apiOrigin,
    ...(resource ? { resource } : {}),
    clientId,
    redirectUri,
    scopes,
    fitUploadEnabled: obj.fitUploadEnabled === true && seenScopes.has('write:activities'),
    plannedWorkoutsSyncEnabled: obj.plannedWorkoutsSyncEnabled === true && seenScopes.has('read:workouts')
  }
}

export function resolveDesktopCloudConfig(options: {
  readonly packMode: PackMode
  readonly isPackaged: boolean
  readonly env?: NodeJS.ProcessEnv
  readonly allowLoopback?: boolean
  readonly buildCustomCloudJson?: string
  readonly buildCloudMode?: string
  readonly buildDefaultAdapter?: string
}): ResolvedDesktopCloudConfig {
  const env = options.env ?? process.env
  const allowLoopback = options.allowLoopback === true
  const rawEnvAdapter = !options.isPackaged ? env.CYCLESTOP_ADAPTER?.trim().toLowerCase() : undefined
  const envAdapter = rawEnvAdapter && VALID_ADAPTERS.has(rawEnvAdapter as DesktopRuntimeAdapter)
    ? (rawEnvAdapter as DesktopRuntimeAdapter)
    : undefined

  // Private official mode preserves 100% of existing official cloud + physical BLE defaults.
  // Private official NEVER auto-selects rigsim, and packaged official NEVER allows fake or rigsim.
  if (options.packMode === 'official') {
    const forceOffline = !options.isPackaged && env.CYCLESTOP_CLOUD_MODE?.trim().toLowerCase() === 'offline'
    const adapter: DesktopRuntimeAdapter = options.isPackaged ? 'ble' : (envAdapter ?? 'ble')
    const cloudMode: DesktopCloudMode = forceOffline ? 'offline' : 'official'
    const isOfficialCloud = cloudMode === 'official'
    return {
      packMode: 'official',
      cloudMode,
      adapter,
      customCloud: null,
      state: {
        packMode: 'official',
        cloudMode,
        adapter,
        capabilities: {
          oauthLogin: isOfficialCloud,
          fitUpload: isOfficialCloud,
          plannedWorkoutsSync: isOfficialCloud,
          embeddedWeb: isOfficialCloud,
          updateCheck: isOfficialCloud,
          squad: isOfficialCloud,
          voiceAssistant: isOfficialCloud,
          rigsimAutoConnect: adapter === 'rigsim'
        },
        customCloudSummary: null
      }
    }
  }

  // Demo / Public Open-Source mode:
  // - Default adapter is `rigsim` (in-process virtual FTMS + HR, zero physical BLE fallback).
  // - Default cloudMode is `offline` (NoCloud: 0 outbound network, 0 login, 0 update, 0 telemetry).
  // - Optional externally configured custom cloud port (PKCE S256, explicit FIT upload, planned workouts).
  const buildAdapterRaw = (
    options.buildDefaultAdapter ??
    (import.meta as { env?: { CYCLESTOP_DEFAULT_ADAPTER?: string } }).env?.CYCLESTOP_DEFAULT_ADAPTER
  )?.trim().toLowerCase()
  const buildAdapter: DesktopRuntimeAdapter =
    buildAdapterRaw === 'ble' ? 'ble' : 'rigsim'
  const adapter: DesktopRuntimeAdapter = options.isPackaged
    ? buildAdapter
    : (envAdapter ?? buildAdapter)

  const rawCustomCloud =
    options.buildCustomCloudJson ??
    (import.meta as { env?: { CYCLESTOP_CLOUD_CONFIG_JSON?: string } }).env?.CYCLESTOP_CLOUD_CONFIG_JSON ??
    (!options.isPackaged ? env.CYCLESTOP_CLOUD_CONFIG_JSON : undefined)
  const customCloud = parseCustomCloudConfig(rawCustomCloud, { allowLoopback })
  const forceOffline =
    (options.buildCloudMode ?? (!options.isPackaged ? env.CYCLESTOP_CLOUD_MODE : undefined))
      ?.trim()
      .toLowerCase() === 'offline'

  const cloudMode: DesktopCloudMode = !forceOffline && customCloud ? 'custom' : 'offline'
  const activeCustom = cloudMode === 'custom' ? customCloud : null

  return {
    packMode: 'demo',
    cloudMode,
    adapter,
    customCloud: activeCustom,
    state: {
      packMode: 'demo',
      cloudMode,
      adapter,
      capabilities: {
        oauthLogin: Boolean(activeCustom),
        fitUpload: Boolean(activeCustom?.fitUploadEnabled),
        plannedWorkoutsSync: Boolean(activeCustom?.plannedWorkoutsSyncEnabled),
        embeddedWeb: false,
        updateCheck: false,
        squad: false,
        voiceAssistant: false,
        rigsimAutoConnect: adapter === 'rigsim'
      },
      customCloudSummary: activeCustom
        ? {
            issuerOrigin: activeCustom.issuerOrigin,
            apiOrigin: activeCustom.apiOrigin,
            clientId: activeCustom.clientId,
            scopes: [...activeCustom.scopes]
          }
        : null
    }
  }
}
