import { buildIdentity, productKey } from './buildIdentity'
/**
 * Shared desktop release contract (`schemaVersion: 1`) for CycleStop CycleKit.
 * Public builds default to offline mode (zero update checks); origin placeholder fails closed.
 */

export const DESKTOP_RELEASE_SCHEMA_VERSION = 1 as const
export const DEFAULT_DESKTOP_DIST_ORIGIN = buildIdentity?.distribution ?? 'https://example.invalid'
export const DEFAULT_DESKTOP_RELEASE_CHANNEL = 'beta' as const

export const DESKTOP_RELEASE_CHANNELS = ['preview', 'beta', 'stable'] as const
export type DesktopReleaseChannel = (typeof DESKTOP_RELEASE_CHANNELS)[number]

export const DESKTOP_TARGET_KEYS = ['darwin-arm64', 'win32-x64', 'darwin-x64', 'win32-arm64'] as const
export type DesktopTargetKey = (typeof DESKTOP_TARGET_KEYS)[number]

export const DESKTOP_ARTIFACT_FORMATS = ['dmg', 'nsis-exe', 'msix'] as const
export type DesktopArtifactFormat = (typeof DESKTOP_ARTIFACT_FORMATS)[number]

export const DESKTOP_SIGNING_STATES = [
  'unsigned_preview',
  'signed_notarized',
  'signed_authenticode'
] as const
export type DesktopSigningState = (typeof DESKTOP_SIGNING_STATES)[number]

export type AvailableDesktopArtifact = {
  status: 'available'
  version: string
  commitSha: string
  publishedAt: string
  fileName: string
  format: DesktopArtifactFormat
  url: string
  sizeBytes: number
  sha256: string
  minOsVersion: string
  signingState: DesktopSigningState
  blockmapUrl?: string
}

export type ComingSoonDesktopArtifact = {
  status: 'coming_soon'
  format: DesktopArtifactFormat
  minOsVersion: string
  note?: string
}

export type DesktopArtifactEntry = AvailableDesktopArtifact | ComingSoonDesktopArtifact

export type DesktopReleaseArtifacts = {
  'darwin-arm64': DesktopArtifactEntry
  'win32-x64': DesktopArtifactEntry
  'darwin-x64'?: DesktopArtifactEntry
  'win32-arm64'?: DesktopArtifactEntry
}

export type DesktopReleaseManifest = {
  schemaVersion: 1
  product: string
  channel: DesktopReleaseChannel
  version: string
  buildNumber: string
  commitSha: string
  publishedAt: string
  releaseNotes: string[]
  minSupportedVersion?: string
  artifacts: DesktopReleaseArtifacts
}

export type UpdateDownloadMode = 'page' | 'direct'
export type UpdateCheckErrorCode = 'OFFLINE' | 'TIMEOUT' | 'INVALID_MANIFEST' | 'UNAVAILABLE'

export type UpdateAvailableInfo = {
  version: string
  publishedAt: string
  sizeBytes: number
  sha256: string
  signingState: DesktopSigningState
  releaseNotes: string[]
  fileName: string
  recommended: boolean
}

export type UpdateCheckState = {
  currentVersion: string
  platformTarget: string
  channel: DesktopReleaseChannel
  status: 'idle' | 'checking' | 'up_to_date' | 'update_available' | 'error'
  lastCheckedAt: string | null
  dismissedVersion: string | null
  available: UpdateAvailableInfo | null
  errorCode?: UpdateCheckErrorCode
}

const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/
const SHA256_RE = /^[a-f0-9]{64}$/
const GIT_SHA_RE = /^[a-f0-9]{40}$/
const BUILD_NUMBER_RE = /^[A-Za-z0-9._-]{1,64}$/
const SAFE_FILENAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{1,127}\.(?:dmg|exe|msix|appx)$/
const ISO_OFFSET_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/

const MIN_ARTIFACT_BYTES = 1024
const MAX_ARTIFACT_BYTES = 2 * 1024 * 1024 * 1024

const CHANNEL_SET = new Set<string>(DESKTOP_RELEASE_CHANNELS)
const FORMAT_SET = new Set<string>(DESKTOP_ARTIFACT_FORMATS)
const SIGNING_SET = new Set<string>(DESKTOP_SIGNING_STATES)

const AVAILABLE_KEYS = new Set([
  'status',
  'version',
  'commitSha',
  'publishedAt',
  'fileName',
  'format',
  'url',
  'sizeBytes',
  'sha256',
  'minOsVersion',
  'signingState',
  'blockmapUrl'
])
const COMING_SOON_KEYS = new Set(['status', 'format', 'minOsVersion', 'note'])
const ARTIFACTS_KEYS = new Set(['darwin-arm64', 'win32-x64', 'darwin-x64', 'win32-arm64'])
const MANIFEST_KEYS = new Set([
  'schemaVersion',
  'product',
  'channel',
  'version',
  'buildNumber',
  'commitSha',
  'publishedAt',
  'releaseNotes',
  'minSupportedVersion',
  'artifacts'
])

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasOnlyAllowedKeys(obj: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) return false
  }
  return true
}

export function isValidSemver(value: unknown): value is string {
  return typeof value === 'string' && SEMVER_RE.test(value)
}

export function isDesktopReleaseChannel(value: unknown): value is DesktopReleaseChannel {
  return typeof value === 'string' && CHANNEL_SET.has(value)
}

export function isCleanHttpsDistributionUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 1024) return false
  try {
    const parsed = new URL(value)
    return (
      parsed.protocol === 'https:' &&
      parsed.username === '' &&
      parsed.password === '' &&
      parsed.hash === ''
    )
  } catch {
    return false
  }
}

export function isValidIso8601Utc(value: unknown): value is string {
  return typeof value === 'string' && ISO_OFFSET_RE.test(value) && Number.isFinite(Date.parse(value))
}

export function compareSemver(a: string, b: string): number {
  const ma = SEMVER_RE.exec(a)
  const mb = SEMVER_RE.exec(b)
  if (!ma) throw new Error(`INVALID_SEMVER:${a}`)
  if (!mb) throw new Error(`INVALID_SEMVER:${b}`)

  for (let i = 1; i <= 3; i += 1) {
    const na = Number(ma[i])
    const nb = Number(mb[i])
    if (na !== nb) return na < nb ? -1 : 1
  }

  const preA = ma[4]
  const preB = mb[4]
  if (preA === undefined && preB === undefined) return 0
  if (preA === undefined) return 1
  if (preB === undefined) return -1

  const idsA = preA.split('.')
  const idsB = preB.split('.')
  const len = Math.max(idsA.length, idsB.length)
  for (let i = 0; i < len; i += 1) {
    if (i >= idsA.length) return -1
    if (i >= idsB.length) return 1
    const ia = idsA[i]!
    const ib = idsB[i]!
    if (ia === ib) continue
    const numA = /^\d+$/.test(ia)
    const numB = /^\d+$/.test(ib)
    if (numA && numB) {
      const na = Number(ia)
      const nb = Number(ib)
      if (na !== nb) return na < nb ? -1 : 1
      continue
    }
    if (numA && !numB) return -1
    if (!numA && numB) return 1
    return ia < ib ? -1 : 1
  }
  return 0
}

function parseArtifactEntry(value: unknown): DesktopArtifactEntry | null {
  if (!isPlainObject(value)) return null
  if (value.status === 'available') {
    if (!hasOnlyAllowedKeys(value, AVAILABLE_KEYS)) return null
    if (!isValidSemver(value.version)) return null
    if (typeof value.commitSha !== 'string' || !GIT_SHA_RE.test(value.commitSha)) return null
    if (!isValidIso8601Utc(value.publishedAt)) return null
    if (typeof value.fileName !== 'string' || !SAFE_FILENAME_RE.test(value.fileName)) return null
    if (typeof value.format !== 'string' || !FORMAT_SET.has(value.format)) return null
    if (!isCleanHttpsDistributionUrl(value.url)) return null
    if (
      typeof value.sizeBytes !== 'number' ||
      !Number.isInteger(value.sizeBytes) ||
      value.sizeBytes < MIN_ARTIFACT_BYTES ||
      value.sizeBytes > MAX_ARTIFACT_BYTES
    ) {
      return null
    }
    if (typeof value.sha256 !== 'string' || !SHA256_RE.test(value.sha256)) return null
    if (
      typeof value.minOsVersion !== 'string' ||
      value.minOsVersion.length < 1 ||
      value.minOsVersion.length > 64
    ) {
      return null
    }
    if (typeof value.signingState !== 'string' || !SIGNING_SET.has(value.signingState)) return null
    if (value.blockmapUrl !== undefined && !isCleanHttpsDistributionUrl(value.blockmapUrl)) {
      return null
    }
    if (
      (value.fileName.includes('-alpha.') || value.fileName.includes('-test.')) &&
      value.signingState !== 'unsigned_preview'
    ) {
      return null
    }
    if (value.format === 'dmg' && value.signingState === 'signed_authenticode') return null
    if (
      (value.format === 'nsis-exe' || value.format === 'msix') &&
      value.signingState === 'signed_notarized'
    ) {
      return null
    }
    return value as unknown as AvailableDesktopArtifact
  }

  if (value.status === 'coming_soon') {
    if (!hasOnlyAllowedKeys(value, COMING_SOON_KEYS)) return null
    if (typeof value.format !== 'string' || !FORMAT_SET.has(value.format)) return null
    if (
      typeof value.minOsVersion !== 'string' ||
      value.minOsVersion.length < 1 ||
      value.minOsVersion.length > 64
    ) {
      return null
    }
    if (
      value.note !== undefined &&
      (typeof value.note !== 'string' || value.note.length < 1 || value.note.length > 200)
    ) {
      return null
    }
    return value as unknown as ComingSoonDesktopArtifact
  }

  return null
}

export function parseDesktopReleaseManifest(value: unknown): DesktopReleaseManifest | null {
  if (!isPlainObject(value) || !hasOnlyAllowedKeys(value, MANIFEST_KEYS)) return null
  if (value.schemaVersion !== DESKTOP_RELEASE_SCHEMA_VERSION) return null
  if (value.product !== productKey) return null
  if (!isDesktopReleaseChannel(value.channel)) return null
  if (!isValidSemver(value.version)) return null
  if (typeof value.buildNumber !== 'string' || !BUILD_NUMBER_RE.test(value.buildNumber)) return null
  if (typeof value.commitSha !== 'string' || !GIT_SHA_RE.test(value.commitSha)) return null
  if (!isValidIso8601Utc(value.publishedAt)) return null
  if (
    !Array.isArray(value.releaseNotes) ||
    value.releaseNotes.length < 1 ||
    value.releaseNotes.length > 30 ||
    value.releaseNotes.some(line => typeof line !== 'string' || line.length < 1 || line.length > 300)
  ) {
    return null
  }
  if (value.minSupportedVersion !== undefined && !isValidSemver(value.minSupportedVersion)) {
    return null
  }
  if (!isPlainObject(value.artifacts) || !hasOnlyAllowedKeys(value.artifacts, ARTIFACTS_KEYS)) {
    return null
  }
  const mac = parseArtifactEntry(value.artifacts['darwin-arm64'])
  const win = parseArtifactEntry(value.artifacts['win32-x64'])
  if (!mac || !win) return null
  if (value.artifacts['darwin-x64'] !== undefined && !parseArtifactEntry(value.artifacts['darwin-x64'])) {
    return null
  }
  if (value.artifacts['win32-arm64'] !== undefined && !parseArtifactEntry(value.artifacts['win32-arm64'])) {
    return null
  }

  return value as unknown as DesktopReleaseManifest
}

export function shouldShowUpdateBadge(
  state: UpdateCheckState | null | undefined,
  isActivityActive: boolean
): boolean {
  if (isActivityActive) return false
  if (!state || state.status !== 'update_available' || !state.available) return false
  return state.available.version !== state.dismissedVersion
}

export function formatArtifactBytes(sizeBytes: number): string {
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) return '—'
  const mb = sizeBytes / (1024 * 1024)
  if (mb >= 100) return `${Math.round(mb)} MB`
  if (mb >= 1) return `${mb.toFixed(1)} MB`
  return `${Math.max(1, Math.round(sizeBytes / 1024))} KB`
}
