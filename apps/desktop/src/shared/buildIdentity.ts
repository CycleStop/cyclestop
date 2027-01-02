// Injected at build time. No runtime configuration or pack can enable this profile.
export interface BuildIdentity {
  packageName: string
  productName: string
  developmentName: string
  appId: string
  msix: { productName: string }
  platform: string
  api: string
  distribution: string
  externalOrigins: string[]
  loginOrigin: string
  source: string
  product: string
  oauthClientId?: string
  authExternalVariable: string
  legacyLimitVariable: string
  authModeVariable: string
}

export const buildIdentity = import.meta.env.CYCLESTOP_OFFICIAL_IDENTITY as BuildIdentity | null | undefined
if (import.meta.env.CYCLESTOP_PACK_MODE === 'official' && !buildIdentity) {
  throw new Error('MISSING_BUILD_IDENTITY')
}
export const platformOriginDefault = buildIdentity?.platform ?? 'https://example.invalid'
export const apiOriginDefault = buildIdentity?.api ?? 'https://example.invalid'
export const oauthClientIdDefault: string | undefined = buildIdentity?.oauthClientId?.trim() || undefined
export const sessionSource = buildIdentity?.source ?? 'cyclekit'
export const productKey = buildIdentity?.product ?? 'cyclestop-cyclekit'
export const communityLabel = buildIdentity ? null : 'Community Build · Powered by CycleStop Open Core（非官方签名发行版）'

export const VALID_CYCLE_STOP_BUILD_NUMBER_RE = /^[A-Za-z0-9._-]{1,32}$/

export type CycleStopVersionFormat = 'full' | 'compact' | 'copyable'

export type FormatCycleStopVersionOptions = {
  format?: CycleStopVersionFormat
  platform?: string | null
  showBuild?: boolean
}

export function normalizeCycleStopBuildNumber(raw?: string | number | null): string | null {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || !Number.isInteger(raw) || raw <= 0) return null
    return String(raw)
  }
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || trimmed === '0' || !VALID_CYCLE_STOP_BUILD_NUMBER_RE.test(trimmed)) return null
  return trimmed
}

export const appBuildNumber: string | null = normalizeCycleStopBuildNumber(
  import.meta.env?.CYCLESTOP_BUILD_NUMBER
)

export function resolveDesktopVersionPlatform(platform?: string | null): string {
  const norm = (platform ?? '').trim().toLowerCase()
  if (norm === 'darwin' || norm === 'macos' || norm === 'mac') return 'macOS'
  if (norm === 'win32' || norm === 'windows' || norm === 'win') return 'Windows'
  if (norm === 'ipados') return 'iPadOS'
  if (norm === 'android') return 'Android'
  if (norm === 'linux') return 'Linux'
  return platform?.trim() || 'Desktop'
}

function normalizeCycleStopVersionCore(version?: string | null): string {
  const trimmed = typeof version === 'string' ? version.trim().replace(/^[vV]+/, '') : ''
  return trimmed || '0.9.0'
}

/**
 * Cross-platform CycleStop version formatter (matches Diana spec CS-VERSION-BUILD-2026-12-31):
 * - `full`: `CycleStop v0.9.0 (903)` (or `CycleStop v0.9.0` without valid build)
 * - `compact`: `v0.9.0 (903)` (or `v0.9.0`)
 * - `copyable`: `CycleStop v0.9.0 (903) · macOS`
 * Never renders empty parentheses `()` or `(0)`.
 */
export function formatCycleStopVersion(
  version: string,
  build?: string | number | null,
  options: FormatCycleStopVersionOptions = {}
): string {
  const cleanVersion = normalizeCycleStopVersionCore(version)
  const format = options.format ?? 'full'
  const showBuild = options.showBuild ?? true
  const validBuild = showBuild ? normalizeCycleStopBuildNumber(build) : null
  const buildSuffix = validBuild ? ` (${validBuild})` : ''

  if (format === 'compact') {
    return `v${cleanVersion}${buildSuffix}`
  }
  const base = `CycleStop v${cleanVersion}${buildSuffix}`
  if (format === 'copyable') {
    const platformLabel = options.platform ? resolveDesktopVersionPlatform(options.platform) : ''
    return platformLabel ? `${base} · ${platformLabel}` : base
  }
  return base
}

/**
 * Diagnostics `clientContext.appVersion` string (matches iPadOS `"0.9.0 (903)"` or pure `"0.9.0"`).
 */
export function formatDiagnosticsAppVersion(
  version: string,
  build?: string | number | null
): string {
  const cleanVersion = normalizeCycleStopVersionCore(version)
  const validBuild = normalizeCycleStopBuildNumber(build)
  return validBuild ? `${cleanVersion} (${validBuild})` : cleanVersion
}
