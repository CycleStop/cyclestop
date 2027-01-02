import {
  HOST_ENGINE_API,
  HUD_TELEMETRY_WHITELIST,
  HUD_V1_WIDGET_KINDS,
  HUD_V2_ARC_SWEEP_ALLOWLIST,
  HUD_V2_WIDGET_KINDS,
  OPEN_PACK_SOURCES,
  OPEN_PACK_TYPES,
  PACK_CAPABILITY_ALLOWLIST,
  SKIN_V2_HERO_MAX_BYTES,
  SKIN_V2_HERO_MEDIA_TYPES,
  SUPPORTED_SPEC_MINOR_PATCH_MAP,
  SUPPORTED_SPEC_SERIES_MAJOR,
  type HudPackEntry,
  type HudTelemetryField,
  type HudV2WidgetKind,
  type OpenPackIndexEntry,
  type OpenPackSelectionState,
  type PackDiagnostic,
  type PackManifest,
  type PackSelectionKey,
  type PackSource,
  type PackType,
  type RiderPackEntry,
  type ScenePackEntry,
  type SkinPackEntry,
  type VerifiedPack
} from './types'

const SHA256_DIGEST_RE = /^sha256:[0-9a-f]{64}$/
const RAW_SHA256_RE = /^[0-9a-f]{64}$/
const SPEC_VERSION_RE = /^(\d+)\.(\d+)\.(\d+)$/
const ENGINE_API_RANGE_RE = /^>=(\d+)\.(\d+)\.(\d+)\s+<(\d+)\.(\d+)\.(\d+)$/
const PACK_ID_RE = /^[a-z0-9][a-z0-9._-]{1,127}$/
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/
const HEX_COLOR_RE = /^#([0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/
const RGBA_COLOR_RE = /^rgba\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(0|1|0?\.\d+)\s*\)$/
const ARCHIVE_EXT_RE = /\.(zip|tar|gz|tgz|7z|rar|bz2|xz|zst)$/i
const BANNED_PUBLIC_TERMS_RE = /阻力档|[\u0000-\u001F\u007F]/
const SELF_CERT_FORBIDDEN_KEYS = new Set([
  'isOfficial',
  'officialCertified',
  'verifiedOfficial',
  'officialBadge',
  'officialEvidence',
  'trustLedger',
  'signature',
  'trustAnchor'
])
const CORE_RIDER_BONES = [
  'pelvis',
  'spine',
  'head',
  'leftArm',
  'leftHand',
  'rightArm',
  'rightHand',
  'leftLeg',
  'leftFoot',
  'rightLeg',
  'rightFoot'
] as const
const ALLOWED_SYSTEM_FONT_ROLES = new Set(['system-sans', 'system-serif', 'system-mono', 'system-ui', 'system-rounded'])
const HUD_WHITELIST_SET = new Set<string>(HUD_TELEMETRY_WHITELIST)
const HUD_V1_KIND_SET = new Set<string>(HUD_V1_WIDGET_KINDS)
const HUD_V2_KIND_SET = new Set<string>(HUD_V2_WIDGET_KINDS)
const HUD_V2_SWEEP_SET = new Set<number>(HUD_V2_ARC_SWEEP_ALLOWLIST)
const HERO_ARTWORK_EXT_RE = /\.(?:webp|jpg|jpeg)$/i
const DATA_URI_OR_BASE64_RE = /(?:data\s*:[a-z0-9.+-]+\/[a-z0-9.+-]+|;\s*base64\s*,)/i
const EXTERNAL_URL_RE = /^(?:https?|ftp|file|ws|wss|javascript|vbscript):/i

const HUD_V2_FALLBACK_ALLOWLIST: Readonly<Record<HudV2WidgetKind, ReadonlySet<string>>> = {
  'display-number': new Set(['number']),
  'arc-gauge': new Set(['ring']),
  'diagonal-bar': new Set(['bar']),
  inclinometer: new Set(['number']),
  sparkline: new Set(['bar', 'number'])
}

const HUD_V2_BIND_ALLOWLIST: Readonly<Record<HudV2WidgetKind, ReadonlySet<string>>> = {
  'display-number': HUD_WHITELIST_SET,
  'arc-gauge': new Set(['powerW', 'cadenceRpm', 'speedKmh']),
  'diagonal-bar': new Set(['speedKmh', 'powerW', 'cadenceRpm', 'progress01']),
  inclinometer: new Set(['gradePct']),
  sparkline: new Set(['heartRateBpm', 'powerW', 'speedKmh'])
}

type Rgb = { r: number; g: number; b: number; a: number }

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isNonBlankString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

export function isSafeHttpsUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false
  try {
    const parsed = new URL(value)
    return parsed.protocol === 'https:'
  } catch {
    return false
  }
}

export function isSafeRelativePackPath(relPath: unknown): relPath is string {
  if (typeof relPath !== 'string' || relPath.length === 0 || relPath.length > 512) return false
  if (relPath.startsWith('/') || relPath.includes('\\') || relPath.includes(':')) return false
  if (/[\x00-\x1f\x7f]/.test(relPath)) return false
  if (ARCHIVE_EXT_RE.test(relPath)) return false
  const parts = relPath.split('/')
  for (const part of parts) {
    if (!part || part === '.' || part === '..') return false
  }
  return true
}

function compareTriples(a: [number, number, number], b: [number, number, number]): number {
  if (a[0] !== b[0]) return a[0] - b[0]
  if (a[1] !== b[1]) return a[1] - b[1]
  return a[2] - b[2]
}

export function getSpecMinorSeries(version: unknown): number | null {
  if (typeof version !== 'string') return null
  const m = SPEC_VERSION_RE.exec(version)
  if (!m) return null
  const major = Number(m[1])
  const minor = Number(m[2])
  const patch = Number(m[3])
  if (major !== SUPPORTED_SPEC_SERIES_MAJOR) return null
  const maxPatch = SUPPORTED_SPEC_MINOR_PATCH_MAP[minor]
  if (maxPatch === undefined || patch > maxPatch) return null
  return minor
}

export function isSupportedSpecSchemaVersion(version: unknown): boolean {
  return getSpecMinorSeries(version) !== null
}

export function isEngineApiCompatible(range: unknown, hostApi = HOST_ENGINE_API): boolean {
  if (typeof range !== 'string') return false
  const rm = ENGINE_API_RANGE_RE.exec(range.trim())
  const hm = SPEC_VERSION_RE.exec(hostApi)
  if (!rm || !hm) return false
  const min: [number, number, number] = [Number(rm[1]), Number(rm[2]), Number(rm[3])]
  const max: [number, number, number] = [Number(rm[4]), Number(rm[5]), Number(rm[6])]
  const host: [number, number, number] = [Number(hm[1]), Number(hm[2]), Number(hm[3])]
  if (compareTriples(min, max) >= 0) return false
  return compareTriples(host, min) >= 0 && compareTriples(host, max) < 0
}

export function parseCssColor(raw: unknown): Rgb | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  const hex = HEX_COLOR_RE.exec(trimmed)
  if (hex) {
    const digits = hex[1]
    const r = parseInt(digits.slice(0, 2), 16)
    const g = parseInt(digits.slice(2, 4), 16)
    const b = parseInt(digits.slice(4, 6), 16)
    const a = digits.length === 8 ? parseInt(digits.slice(6, 8), 16) / 255 : 1
    return { r, g, b, a }
  }
  const rgba = RGBA_COLOR_RE.exec(trimmed)
  if (rgba) {
    const r = Number(rgba[1])
    const g = Number(rgba[2])
    const b = Number(rgba[3])
    const a = Number(rgba[4])
    if (r > 255 || g > 255 || b > 255 || a < 0 || a > 1) return null
    return { r, g, b, a }
  }
  return null
}

function compositeOver(fg: Rgb, bg: Rgb): Rgb {
  const a = fg.a
  return {
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
    a: 1
  }
}

function relativeLuminance(rgb: Rgb): number {
  const chan = (c: number) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
  }
  return 0.2126 * chan(rgb.r) + 0.7152 * chan(rgb.g) + 0.0722 * chan(rgb.b)
}

export function contrastRatio(fgRaw: string, bgRaw: string, baseRaw = '#0A0E14'): number | null {
  const base = parseCssColor(baseRaw)
  const bgParsed = parseCssColor(bgRaw)
  const fgParsed = parseCssColor(fgRaw)
  if (!base || !bgParsed || !fgParsed) return null
  const bg = bgParsed.a < 1 ? compositeOver(bgParsed, base) : bgParsed
  const fg = fgParsed.a < 1 ? compositeOver(fgParsed, bg) : fgParsed
  const l1 = relativeLuminance(fg)
  const l2 = relativeLuminance(bg)
  const lighter = Math.max(l1, l2)
  const darker = Math.min(l1, l2)
  return (lighter + 0.05) / (darker + 0.05)
}

export function isPackType(value: unknown): value is PackType {
  return typeof value === 'string' && (OPEN_PACK_TYPES as readonly string[]).includes(value)
}

export function isPackSource(value: unknown): value is PackSource {
  return typeof value === 'string' && (OPEN_PACK_SOURCES as readonly string[]).includes(value)
}

export function parsePackSelectionKey(value: unknown): PackSelectionKey | null {
  if (!isRecord(value)) return null
  const allowedKeys = new Set(['source', 'type', 'id', 'version', 'digest'])
  for (const key of Object.keys(value)) {
    if (!allowedKeys.has(key)) return null
  }
  if (!isPackSource(value.source)) return null
  if (!isPackType(value.type)) return null
  if (typeof value.id !== 'string' || !PACK_ID_RE.test(value.id)) return null
  if (typeof value.version !== 'string' || !SEMVER_RE.test(value.version)) return null
  if (typeof value.digest !== 'string' || !SHA256_DIGEST_RE.test(value.digest)) return null
  return {
    source: value.source,
    type: value.type,
    id: value.id,
    version: value.version,
    digest: value.digest
  }
}

export function parseOpenPackSelectionState(value: unknown): OpenPackSelectionState | null {
  if (!isRecord(value)) return null
  const result: OpenPackSelectionState = {}
  for (const [domain, raw] of Object.entries(value)) {
    if (domain === 'lightSkin' || domain === 'darkSkin') {
      if (raw === null) {
        result[domain] = null
        continue
      }
      const parsed = parsePackSelectionKey(raw)
      if (!parsed || parsed.type !== 'skin') return null
      result[domain] = parsed
      continue
    }
    if (!isPackType(domain)) return null
    if (raw === null) {
      result[domain] = null
      continue
    }
    const parsed = parsePackSelectionKey(raw)
    if (!parsed || parsed.type !== domain) return null
    result[domain] = parsed
  }
  return result
}

export function packSelectionKeyEquals(a: PackSelectionKey | null | undefined, b: PackSelectionKey | null | undefined): boolean {
  if (!a || !b) return false
  return (
    a.source === b.source &&
    a.type === b.type &&
    a.id === b.id &&
    a.version === b.version &&
    a.digest === b.digest
  )
}

export function formatPackAuthorSummary(manifest: Pick<PackManifest, 'author' | 'contributors'>): string {
  const base = manifest.author.name.trim()
  const extra = manifest.contributors.length
  return extra > 0 ? `${base} +${extra}` : base
}

export function getLocalizedPackName(name: PackManifest['name'] | undefined, fallback = ''): string {
  if (!name) return fallback
  return (name['zh-CN'] || name.en || fallback).trim()
}

export function validatePackManifest(raw: unknown): { ok: true; manifest: PackManifest } | { ok: false; diagnostics: PackDiagnostic[] } {
  const diagnostics: PackDiagnostic[] = []
  const err = (code: string, message: string, path?: string) => {
    diagnostics.push({ code, severity: 'error', path, message })
  }

  if (!isRecord(raw)) {
    err('MANIFEST_NOT_OBJECT', 'manifest.json 必须是 JSON 对象')
    return { ok: false, diagnostics }
  }

  for (const forbidden of SELF_CERT_FORBIDDEN_KEYS) {
    if (Object.hasOwn(raw, forbidden)) {
      err('MANIFEST_SELF_CERTIFICATION', `禁止在 manifest 中包含自证字段: ${forbidden}`)
    }
  }

  if (!isSupportedSpecSchemaVersion(raw.schemaVersion)) {
    err('UNSUPPORTED_SCHEMA_VERSION', `不支持的规范版本: ${String(raw.schemaVersion)}`)
  }
  if (!isPackType(raw.type)) {
    err('INVALID_PACK_TYPE', `未知资产包类型: ${String(raw.type)}`)
  }
  const type = isPackType(raw.type) ? raw.type : undefined

  if (typeof raw.id !== 'string' || !PACK_ID_RE.test(raw.id)) {
    err('INVALID_PACK_ID', `非法资产包 id: ${String(raw.id)}`)
  }
  if (typeof raw.version !== 'string' || !SEMVER_RE.test(raw.version)) {
    err('INVALID_PACK_VERSION', `非法版本号: ${String(raw.version)}`)
  }
  if (!isEngineApiCompatible(raw.engineApi)) {
    err('INCOMPATIBLE_ENGINE_API', `不兼容的 engineApi 区间: ${String(raw.engineApi)} (宿主 ${HOST_ENGINE_API})`)
  }
  if (!isRecord(raw.name) || !isNonBlankString(raw.name['zh-CN'])) {
    err('INVALID_PACK_NAME', 'manifest.name["zh-CN"] 必须为非空字符串')
  }
  if (!isSafeRelativePackPath(raw.entry)) {
    err('INVALID_ENTRY_PATH', `非法入口路径: ${String(raw.entry)}`)
  }
  if (raw.targetZone !== undefined && raw.targetZone !== 'community' && raw.targetZone !== 'official-candidate') {
    err('INVALID_TARGET_ZONE', `非法 targetZone: ${String(raw.targetZone)}`)
  }

  // Capabilities allowlist
  if (!Array.isArray(raw.capabilities) || raw.capabilities.length === 0) {
    err('INVALID_CAPABILITIES', 'manifest.capabilities 必须为非空数组')
  } else if (type) {
    const allow = PACK_CAPABILITY_ALLOWLIST[type]
    for (const cap of raw.capabilities) {
      if (typeof cap !== 'string' || !allow.has(cap)) {
        err('FORBIDDEN_CAPABILITY', `资产包请求了未授权能力: ${String(cap)}`)
      }
    }
  }

  // Attribution & Rights
  if (!isNonBlankString(raw.license)) {
    err('MISSING_LICENSE', 'manifest.license 不能为空')
  }
  if (!isRecord(raw.author) || !isNonBlankString(raw.author.name)) {
    err('MISSING_AUTHOR', 'manifest.author.name 必须为非空字符串')
  } else {
    if (raw.author.homepage !== undefined && !isSafeHttpsUrl(raw.author.homepage)) {
      err('INVALID_AUTHOR_HOMEPAGE', 'author.homepage 必须为 HTTPS URL')
    }
    if (raw.author.repository !== undefined && !isSafeHttpsUrl(raw.author.repository)) {
      err('INVALID_AUTHOR_REPOSITORY', 'author.repository 必须为 HTTPS URL')
    }
  }
  if (!Array.isArray(raw.contributors)) {
    err('INVALID_CONTRIBUTORS', 'manifest.contributors 必须为数组')
  } else {
    for (const [idx, c] of raw.contributors.entries()) {
      if (!isRecord(c) || !isNonBlankString(c.name) || !isNonBlankString(c.role)) {
        err('INVALID_CONTRIBUTOR_ITEM', `contributors[${idx}] 缺少有效 name 或 role`)
      } else {
        if (c.homepage !== undefined && !isSafeHttpsUrl(c.homepage)) {
          err('INVALID_CONTRIBUTOR_URL', `contributors[${idx}].homepage 必须为 HTTPS URL`)
        }
        if (c.repository !== undefined && !isSafeHttpsUrl(c.repository)) {
          err('INVALID_CONTRIBUTOR_URL', `contributors[${idx}].repository 必须为 HTTPS URL`)
        }
        if (c.contributionNote !== undefined && !isNonBlankString(c.contributionNote)) {
          err('INVALID_CONTRIBUTOR_NOTE', `contributors[${idx}].contributionNote 不可为空白`)
        }
      }
    }
  }
  if (raw.homepage !== undefined && !isSafeHttpsUrl(raw.homepage)) {
    err('INVALID_HOMEPAGE', 'manifest.homepage 必须为 HTTPS URL')
  }
  if (raw.repository !== undefined && !isSafeHttpsUrl(raw.repository)) {
    err('INVALID_REPOSITORY', 'manifest.repository 必须为 HTTPS URL')
  }
  if (raw.contributionNote !== undefined && (!isNonBlankString(raw.contributionNote) || raw.contributionNote.length > 500)) {
    err('INVALID_CONTRIBUTION_NOTE', 'manifest.contributionNote 须为 1–500 字符非空文本')
  }

  if (!Array.isArray(raw.rights) || raw.rights.length === 0) {
    err('MISSING_RIGHTS', 'manifest.rights 必须为非空数组')
  } else {
    for (const [idx, r] of raw.rights.entries()) {
      if (
        !isRecord(r) ||
        !isNonBlankString(r.id) ||
        !isNonBlankString(r.source) ||
        !isNonBlankString(r.holder) ||
        !isNonBlankString(r.license) ||
        !isNonBlankString(r.redistributionScope)
      ) {
        err('INVALID_RIGHTS_RECORD', `rights[${idx}] 缺少必填权利字段`)
      }
    }
  }

  // Files list & path safety
  if (!Array.isArray(raw.files) || raw.files.length === 0) {
    err('MISSING_FILES', 'manifest.files 必须列出入口与全部资源文件')
  } else {
    const seenLower = new Set<string>()
    const seenNfc = new Set<string>()
    let hasEntry = false
    for (const [idx, f] of raw.files.entries()) {
      if (!isRecord(f) || !isSafeRelativePackPath(f.path)) {
        err('INVALID_FILE_PATH', `files[${idx}] 路径不安全: ${String(isRecord(f) ? f.path : f)}`)
        continue
      }
      if (f.path === raw.entry) hasEntry = true
      const lower = f.path.toLowerCase()
      const nfc = f.path.normalize('NFC')
      if (seenLower.has(lower) || seenNfc.has(nfc)) {
        err('FILE_PATH_COLLISION', `文件路径大小写或 Unicode 冲突: ${f.path}`, f.path)
      }
      seenLower.add(lower)
      seenNfc.add(nfc)
      if (typeof f.bytes !== 'number' || !Number.isInteger(f.bytes) || f.bytes < 0) {
        err('INVALID_FILE_BYTES', `files[${idx}].bytes 非法`, f.path)
      }
      if (typeof f.sha256 !== 'string' || !RAW_SHA256_RE.test(f.sha256)) {
        err('INVALID_FILE_SHA256', `files[${idx}].sha256 非法`, f.path)
      }
    }
    if (typeof raw.entry === 'string' && !hasEntry) {
      err('ENTRY_NOT_IN_FILES', `manifest.files 未包含入口文件 ${raw.entry}`, raw.entry)
    }
  }

  if (diagnostics.length > 0) return { ok: false, diagnostics }
  return { ok: true, manifest: raw as unknown as PackManifest }
}

export function validateSceneEntry(raw: unknown, packId: string): PackDiagnostic[] {
  const diagnostics: PackDiagnostic[] = []
  const err = (code: string, message: string) => diagnostics.push({ code, severity: 'error', type: 'scene', packId, message })
  if (!isRecord(raw)) {
    err('SCENE_ENTRY_INVALID', 'scene.json 必须为对象')
    return diagnostics
  }
  if (!isSupportedSpecSchemaVersion(raw.schemaVersion)) {
    err('SCENE_SCHEMA_VERSION', 'scene.json schemaVersion 不兼容')
  }
  const geo = raw.geoCompliance
  if (!isRecord(geo) || geo.relativeCoordinatesOnly !== true || geo.fitPositionlessOutput !== true) {
    err('SCENE_GEO_COMPLIANCE', '场景包必须声明相对坐标且 FIT 无真实地理输出')
  }
  const coord = raw.coordinateSystem
  if (!isRecord(coord) || coord.mode !== 'local-relative' || coord.originZeroed !== true) {
    err('SCENE_COORD_SYSTEM', '场景包必须使用归零局部相对坐标系')
  }
  if (!Array.isArray(raw.segments) || raw.segments.length === 0) {
    err('SCENE_NO_SEGMENTS', '场景包至少需要一条赛段定义')
  } else {
    for (const seg of raw.segments) {
      if (!isRecord(seg) || seg.startDistanceMm !== 0 || typeof seg.endDistanceMm !== 'number' || seg.endDistanceMm <= 0) {
        err('SCENE_SEGMENT_BOUNDS', '场景赛段起点须为 0 且总里程 > 0')
        continue
      }
      if (!Array.isArray(seg.samples) || seg.samples.length < 2) {
        err('SCENE_SEGMENT_SAMPLES', '场景赛段采样点不足')
        continue
      }
      let prevDist = -1
      for (const s of seg.samples) {
        if (!isRecord(s) || typeof s.distanceMm !== 'number' || s.distanceMm <= prevDist) {
          err('SCENE_SAMPLE_NON_MONOTONIC', '场景赛段里程采样必须严格单调递增')
          break
        }
        prevDist = s.distanceMm
      }
    }
  }
  if (Array.isArray(raw.weatherVariants)) {
    for (const w of raw.weatherVariants) {
      if (!isRecord(w) || w.modifiesPhysics !== false) {
        err('SCENE_WEATHER_PHYSICS', '天气变体严禁修改骑行物理 (modifiesPhysics 须为 false)')
      }
    }
  }
  return diagnostics
}

export function validateRiderEntry(raw: unknown, packId: string): PackDiagnostic[] {
  const diagnostics: PackDiagnostic[] = []
  const err = (code: string, message: string) => diagnostics.push({ code, severity: 'error', type: 'rider', packId, message })
  if (!isRecord(raw)) {
    err('RIDER_ENTRY_INVALID', 'rider.json 必须为对象')
    return diagnostics
  }
  if (!isSupportedSpecSchemaVersion(raw.schemaVersion)) {
    err('RIDER_SCHEMA_VERSION', 'rider.json schemaVersion 不兼容')
  }
  const units = raw.units
  if (!isRecord(units) || units.lengthUnit !== 'meter' || units.upAxis !== 'Y' || units.forwardAxis !== '+Z') {
    err('RIDER_UNITS', '车手包必须使用 meter / Y-up / +Z-forward')
  }
  const anchors = raw.frameAnchors
  if (!isRecord(anchors) || anchors.drivetrainOwnedByHost !== true) {
    err('RIDER_DRIVETRAIN_HOST', '车手包传动与轮速必须由宿主独占 (drivetrainOwnedByHost: true)')
  }
  if (!Array.isArray(raw.bones) || raw.bones.length < CORE_RIDER_BONES.length) {
    err('RIDER_BONES_MISSING', '车手骨架缺少核心骨骼')
  } else {
    const ids = new Set<string>()
    let roots = 0
    for (let i = 0; i < raw.bones.length; i++) {
      const b = raw.bones[i]
      if (!isRecord(b) || typeof b.id !== 'string' || typeof b.parentIndex !== 'number') {
        err('RIDER_BONE_INVALID', `骨骼[${i}]定义无效`)
        continue
      }
      ids.add(b.id)
      if (b.parentIndex === -1) roots++
      else if (b.parentIndex < 0 || b.parentIndex >= raw.bones.length || b.parentIndex === i) {
        err('RIDER_BONE_PARENT_OUT_OF_RANGE', `骨骼[${i}] parentIndex 越界或自环`)
      }
    }
    if (roots !== 1) err('RIDER_ROOT_COUNT', `骨架必须有且仅有 1 个根节点，当前为 ${roots}`)
    for (const core of CORE_RIDER_BONES) {
      if (!ids.has(core)) err('RIDER_CORE_BONE_MISSING', `骨架缺少核心骨骼: ${core}`)
    }
    // Cycle check
    for (let i = 0; i < raw.bones.length; i++) {
      const visited = new Set<number>()
      let cur = i
      while (cur >= 0 && cur < raw.bones.length) {
        if (visited.has(cur)) {
          err('RIDER_SKELETON_CYCLE', '车手骨架存在循环父子依赖')
          break
        }
        visited.add(cur)
        const b = raw.bones[cur]
        cur = isRecord(b) && typeof b.parentIndex === 'number' ? b.parentIndex : -1
      }
    }
  }
  const concurrency = raw.concurrency
  const lods = Array.isArray(raw.lods) ? raw.lods : []
  if (!isRecord(concurrency) || (lods.length < 1 && concurrency.allowHostNonSelfDowngrade !== true)) {
    err('RIDER_CONCURRENCY_LOD', '6 人并发必须提供至少 1 级 LOD 或允许宿主降级')
  }
  return diagnostics
}

export function validateSkinEntry(raw: unknown, packId: string, manifest?: PackManifest): PackDiagnostic[] {
  const diagnostics: PackDiagnostic[] = []
  const err = (code: string, message: string) => diagnostics.push({ code, severity: 'error', type: 'skin', packId, message })
  if (!isRecord(raw)) {
    err('SKIN_ENTRY_INVALID', 'skin.json 必须为对象')
    return diagnostics
  }
  const specMinor = getSpecMinorSeries(raw.schemaVersion)
  if (specMinor === null) {
    err('SKIN_SCHEMA_VERSION', 'skin.json schemaVersion 不兼容')
  }
  if (specMinor === 1 && (raw.heroArtworkRef !== undefined || raw.scrimStops !== undefined)) {
    err('SKIN_V2_FIELD_IN_V1', 'v0.1 皮肤包不允许声明 heroArtworkRef 或 scrimStops')
  }

  // Spec v0.2 optional heroArtworkRef validation
  if (raw.heroArtworkRef !== undefined) {
    const heroRef = raw.heroArtworkRef
    if (typeof heroRef !== 'string' || heroRef.trim().length === 0) {
      err('SKIN_HERO_ARTWORK_INVALID', 'heroArtworkRef 必须为非空包内相对路径')
    } else if (DATA_URI_OR_BASE64_RE.test(heroRef)) {
      err('SKIN_HERO_ARTWORK_BASE64_FORBIDDEN', 'heroArtworkRef 严禁使用 Base64 或 Data URI')
    } else if (EXTERNAL_URL_RE.test(heroRef.trim())) {
      err('SKIN_HERO_ARTWORK_URL_FORBIDDEN', 'heroArtworkRef 严禁使用外链 URL')
    } else if (!isSafeRelativePackPath(heroRef) || !HERO_ARTWORK_EXT_RE.test(heroRef)) {
      err('SKIN_HERO_ARTWORK_PATH_INVALID', `heroArtworkRef 必须为包内合法 .webp/.jpg/.jpeg 相对路径: ${heroRef}`)
    } else if (manifest) {
      const fileRec = manifest.files.find(f => f.path === heroRef)
      if (!fileRec) {
        err('SKIN_HERO_ARTWORK_UNDECLARED', `heroArtworkRef 未在 manifest.files[] 中声明: ${heroRef}`)
      } else {
        if (!SKIN_V2_HERO_MEDIA_TYPES.has(fileRec.mediaType)) {
          err('SKIN_HERO_ARTWORK_MEDIA_TYPE', `heroArtworkRef mediaType 仅支持 image/webp 或 image/jpeg: ${fileRec.mediaType}`)
        }
        if (fileRec.bytes > SKIN_V2_HERO_MAX_BYTES) {
          err('SKIN_HERO_ARTWORK_BYTES_EXCEEDED', `heroArtworkRef 文件大小 (${fileRec.bytes} B) 超过 1.5 MiB 上限`)
        }
      }
    }
  }

  // Spec v0.2 optional scrimStops validation
  if (raw.scrimStops !== undefined) {
    const scrim = raw.scrimStops
    if (!isRecord(scrim)) {
      err('SKIN_SCRIM_STOPS_INVALID', 'scrimStops 必须为对象')
    } else {
      if (typeof scrim.angleDeg !== 'number' || !Number.isFinite(scrim.angleDeg) || scrim.angleDeg < 0 || scrim.angleDeg > 360) {
        err('SKIN_SCRIM_ANGLE_INVALID', 'scrimStops.angleDeg 必须在 [0, 360] 内')
      }
      if (!Array.isArray(scrim.stops) || scrim.stops.length < 2 || scrim.stops.length > 6) {
        err('SKIN_SCRIM_STOP_COUNT', 'scrimStops.stops 必须包含 2–6 个停点')
      } else {
        let prevPos = -1
        for (const [idx, stop] of scrim.stops.entries()) {
          if (!isRecord(stop) || typeof stop.position !== 'number' || !Number.isFinite(stop.position) || stop.position < 0 || stop.position > 1) {
            err('SKIN_SCRIM_STOP_POSITION', `scrimStops.stops[${idx}].position 必须在 [0, 1] 内`)
          } else {
            if (stop.position < prevPos) {
              err('SKIN_SCRIM_STOPS_NOT_MONOTONIC', `scrimStops.stops[${idx}].position 必须单调非递减`)
            }
            prevPos = stop.position
          }
          if (!isRecord(stop) || !parseCssColor(stop.color)) {
            err('SKIN_SCRIM_STOP_COLOR', `scrimStops.stops[${idx}].color 颜色值非法`)
          }
        }
      }
    }
  }
  const modes = raw.modes
  if (!isRecord(modes) || !isRecord(modes.light) || !isRecord(modes.dark)) {
    err('SKIN_MODES_MISSING', '皮肤包必须提供 light 与 dark 两套语义 Token')
  } else {
    for (const modeName of ['light', 'dark'] as const) {
      const tokens = modes[modeName] as Record<string, unknown>
      const keys = Object.keys(tokens)
      if (keys.length === 0 || keys.length > 128) {
        err('SKIN_TOKEN_COUNT', `${modeName} 模式 Token 数量须在 1–128 之间`)
      }
      for (const [k, v] of Object.entries(tokens)) {
        if (!parseCssColor(v)) {
          err('SKIN_INVALID_COLOR', `${modeName}.${k} 颜色值非法: ${String(v)}`)
        }
      }
      const bg = tokens['window.background']
      const surface = tokens['surface.primary']
      const textPrimary = tokens['text.primary']
      const textSecondary = tokens['text.secondary']
      const accent = tokens['accent.primary']
      if (typeof bg === 'string' && typeof textPrimary === 'string') {
        const cr = contrastRatio(textPrimary, bg)
        if (cr === null || cr < 4.5) {
          err('SKIN_CONTRAST_TEXT_PRIMARY', `${modeName} text.primary 与 window.background 对比度不足 4.5:1`)
        }
      }
      if (typeof surface === 'string' && typeof textPrimary === 'string') {
        const cr = contrastRatio(textPrimary, surface)
        if (cr === null || cr < 4.5) {
          err('SKIN_CONTRAST_SURFACE_TEXT', `${modeName} text.primary 与 surface.primary 对比度不足 4.5:1`)
        }
      }
      if (typeof bg === 'string' && typeof textSecondary === 'string') {
        const cr = contrastRatio(textSecondary, bg)
        if (cr === null || cr < 4.5) {
          err('SKIN_CONTRAST_TEXT_SECONDARY', `${modeName} text.secondary 与 window.background 对比度不足 4.5:1`)
        }
      }
      if (typeof surface === 'string' && typeof accent === 'string') {
        const cr = contrastRatio(accent, surface)
        if (cr === null || cr < 3.0) {
          err('SKIN_CONTRAST_ACCENT', `${modeName} accent.primary 对比度不足 3:1`)
        }
      }
    }
  }
  const typo = raw.typography
  if (!isRecord(typo) || !ALLOWED_SYSTEM_FONT_ROLES.has(String(typo.systemFontRole))) {
    err('SKIN_SYSTEM_FONT_ONLY', '皮肤包仅允许系统字体角色 (system-sans 等)')
  }
  const touch = raw.touchTargets
  if (
    !isRecord(touch) ||
    typeof touch.desktopMinPx !== 'number' || touch.desktopMinPx < 36 ||
    typeof touch.ipadosMinPt !== 'number' || touch.ipadosMinPt < 44 ||
    typeof touch.androidMinDp !== 'number' || touch.androidMinDp < 48 ||
    typeof touch.pauseEndSpacingDp !== 'number' || touch.pauseEndSpacingDp < 12
  ) {
    err('SKIN_TOUCH_TARGETS', '触控热区或暂停/结束安全间距未达底线 (桌面≥36px, iPad≥44pt, Android≥48dp, 间距≥12dp)')
  }
  const prot = raw.protectedSurfaces
  if (
    !isRecord(prot) ||
    prot.respectEmergencyUnloadZone !== true ||
    prot.respectLegalAndConsentZones !== true ||
    prot.respectBrandAndSystemAlerts !== true ||
    prot.respectRidingHudIsolation !== true
  ) {
    err('SKIN_PROTECTED_SURFACES', '皮肤包必须完整尊重受保护安全区域')
  }
  return diagnostics
}

export function validateHudEntry(raw: unknown, packId: string): PackDiagnostic[] {
  const diagnostics: PackDiagnostic[] = []
  const err = (code: string, message: string) => diagnostics.push({ code, severity: 'error', type: 'hud', packId, message })
  if (!isRecord(raw)) {
    err('HUD_ENTRY_INVALID', 'hud.json 必须为对象')
    return diagnostics
  }
  const hudSpecMinor = getSpecMinorSeries(raw.schemaVersion)
  if (hudSpecMinor === null) {
    err('HUD_SCHEMA_VERSION', 'hud.json schemaVersion 不兼容')
  }
  const contract = raw.telemetryContract
  if (!isRecord(contract) || contract.readOnly !== true || !Array.isArray(contract.requiredFields)) {
    err('HUD_TELEMETRY_CONTRACT', 'HUD 必须声明只读遥测契约 (readOnly: true)')
  } else {
    if (!contract.requiredFields.includes('elapsedSec')) {
      err('HUD_MISSING_ELAPSED_SEC', 'HUD 必选遥测字段必须包含 elapsedSec')
    }
    const allFields = [
      ...contract.requiredFields,
      ...(Array.isArray(contract.optionalFields) ? contract.optionalFields : [])
    ]
    for (const field of allFields) {
      if (typeof field !== 'string' || !HUD_WHITELIST_SET.has(field)) {
        err('HUD_FORBIDDEN_TELEMETRY_FIELD', `HUD 请求了非白名单遥测字段: ${String(field)}`)
      }
    }
  }

  const typo = raw.typography
  const scrim = raw.scrim
  const effects = raw.effects
  if (!isRecord(typo) || typo.tabularNums !== true) {
    err('HUD_TABULAR_NUMS', 'HUD 必须启用等宽数字 (tabularNums: true)')
  }
  if (
    !isRecord(scrim) ||
    scrim.enabled !== true ||
    scrim.blurPx !== 0 ||
    typeof scrim.opacity !== 'number' ||
    scrim.opacity < 0.35 ||
    scrim.opacity > 0.95 ||
    !parseCssColor(scrim.color)
  ) {
    err('HUD_SCRIM_INVALID', 'HUD 必须提供零模糊半透深色底托 (blurPx: 0, opacity ∈ [0.35, 0.95])')
  } else if (isRecord(typo) && typeof typo.textColor === 'string' && typeof scrim.color === 'string') {
    const scrimParsed = parseCssColor(scrim.color)!
    const scrimRgba = `rgba(${scrimParsed.r}, ${scrimParsed.g}, ${scrimParsed.b}, ${scrim.opacity})`
    const textCr = contrastRatio(typo.textColor, scrimRgba)
    if (textCr === null || textCr < 4.5) {
      err('HUD_CONTRAST_TEXT', 'HUD 文本与底托对比度不足 4.5:1')
    }
    if (typeof typo.accentColor === 'string') {
      const accentCr = contrastRatio(typo.accentColor, scrimRgba)
      if (accentCr === null || accentCr < 3.0) {
        err('HUD_CONTRAST_ACCENT', 'HUD 强调色与底托对比度不足 3:1')
      }
    }
    if (typeof typo.trackColor === 'string') {
      const trackCr = contrastRatio(typo.trackColor, scrimRgba)
      if (trackCr === null || trackCr < 3.0) {
        err('HUD_CONTRAST_TRACK', 'HUD 轨道色与底托对比度不足 3:1')
      }
    }
  }
  if (
    !isRecord(effects) ||
    effects.blurPx !== 0 ||
    effects.backdropFilter !== 'none' ||
    effects.shadowBlurPx !== 0 ||
    effects.offscreenFilter !== 'none'
  ) {
    err('HUD_BLUR_FORBIDDEN', 'HUD 严禁使用 blur / backdrop-filter / 模糊阴影 / 离屏滤镜')
  }
  const perf = raw.performance
  if (
    !isRecord(perf) ||
    typeof perf.refreshHz !== 'number' || perf.refreshHz <= 0 || perf.refreshHz > 10 ||
    typeof perf.estimatedMainThreadP95Ms !== 'number' || perf.estimatedMainThreadP95Ms > 1
  ) {
    err('HUD_PERFORMANCE_BUDGET', 'HUD 刷新率须 ≤ 10Hz 且额外主线程 p95 ≤ 1ms')
  }
  const vc = raw.viewportCoordination
  if (
    !isRecord(vc) ||
    vc.inputPassthrough !== true ||
    vc.respectsTopRightToolbar !== true ||
    vc.settingsDrawerMode !== 'A2+A1' ||
    vc.respectsFpsCapsule !== true ||
    vc.fpsCapsuleBlurPx !== 0 ||
    !isRecord(vc.safetyTopLayer) ||
    vc.safetyTopLayer.reserved !== true ||
    vc.safetyTopLayer.allowHide !== false ||
    vc.safetyTopLayer.allowRebind !== false ||
    vc.safetyTopLayer.allowOverlap !== false
  ) {
    err('HUD_VIEWPORT_SAFETY', 'HUD 视口协同或安全顶层护栏不合规')
  }
  const layout = raw.layout
  const cols = isRecord(layout) && typeof layout.columns === 'number' ? layout.columns : 0
  const rows = isRecord(layout) && typeof layout.rows === 'number' ? layout.rows : 0
  if (cols < 1 || rows < 1) {
    err('HUD_LAYOUT_INVALID', 'HUD 网格行列数无效')
  }
  if (!Array.isArray(raw.widgets) || raw.widgets.length === 0 || raw.widgets.length > 16) {
    err('HUD_WIDGET_COUNT', 'HUD 图元数量须在 1–16 之间')
  } else {
    let hasElapsedWidget = false
    for (const [idx, w] of raw.widgets.entries()) {
      const kindStr = isRecord(w) ? String(w.kind) : ''
      const isV1Kind = HUD_V1_KIND_SET.has(kindStr)
      const isV2Kind = HUD_V2_KIND_SET.has(kindStr)
      if (!isRecord(w) || (!isV1Kind && !isV2Kind) || !isNonBlankString(w.id)) {
        err('HUD_WIDGET_INVALID', `widgets[${idx}] 类型或 id 非法`)
        continue
      }
      if (isV2Kind) {
        if (hudSpecMinor !== 2) {
          err('HUD_V2_WIDGET_IN_V1', `widgets[${idx}] 使用了 v0.2 图元 ${kindStr}，需 schemaVersion 0.2.x`)
        }
        const v2Kind = kindStr as HudV2WidgetKind
        const fbAllowed = HUD_V2_FALLBACK_ALLOWLIST[v2Kind]
        if (typeof w.fallbackKind !== 'string' || !fbAllowed.has(w.fallbackKind)) {
          err('HUD_V2_FALLBACK_INVALID', `widgets[${idx}] (${v2Kind}) 缺少合法 fallbackKind`)
        }
        const bindAllowed = HUD_V2_BIND_ALLOWLIST[v2Kind]
        if (typeof w.bind !== 'string' || !bindAllowed.has(w.bind)) {
          err('HUD_WIDGET_BIND', `widgets[${idx}] (${v2Kind}) 绑定了不允许的遥测字段: ${String(w.bind)}`)
        } else if (w.bind === 'elapsedSec') {
          hasElapsedWidget = true
        }
        if (v2Kind === 'arc-gauge') {
          if (w.sweepDeg !== undefined && (typeof w.sweepDeg !== 'number' || !HUD_V2_SWEEP_SET.has(w.sweepDeg))) {
            err('HUD_V2_ARC_SWEEP_INVALID', `widgets[${idx}] arc-gauge sweepDeg 仅允许 180/224/243/270`)
          }
          if (w.tickCount !== undefined && (typeof w.tickCount !== 'number' || !Number.isInteger(w.tickCount) || w.tickCount < 0 || w.tickCount > 91)) {
            err('HUD_V2_ARC_TICK_COUNT', `widgets[${idx}] arc-gauge tickCount 必须在 0..91`)
          }
        } else if (v2Kind === 'diagonal-bar') {
          if (w.skewDeg !== undefined && (typeof w.skewDeg !== 'number' || w.skewDeg < -24 || w.skewDeg > 0)) {
            err('HUD_V2_DIAGONAL_SKEW_INVALID', `widgets[${idx}] diagonal-bar skewDeg 必须在 -24..0`)
          }
          if (w.segments !== undefined && (typeof w.segments !== 'number' || !Number.isInteger(w.segments) || w.segments < 8 || w.segments > 32)) {
            err('HUD_V2_DIAGONAL_SEGMENTS_INVALID', `widgets[${idx}] diagonal-bar segments 必须在 8..32`)
          }
        } else if (v2Kind === 'inclinometer') {
          if (w.colorScale !== undefined && w.colorScale !== 'climbpro6') {
            err('HUD_V2_INCLINOMETER_COLOR_SCALE', `widgets[${idx}] inclinometer colorScale 仅支持 climbpro6`)
          }
          if (typeof w.minGrade === 'number' && typeof w.maxGrade === 'number' && w.minGrade >= w.maxGrade) {
            err('HUD_V2_INCLINOMETER_RANGE', `widgets[${idx}] inclinometer minGrade 必须小于 maxGrade`)
          }
        } else if (v2Kind === 'sparkline') {
          if (w.samples !== undefined && (typeof w.samples !== 'number' || !Number.isInteger(w.samples) || w.samples < 8 || w.samples > 32)) {
            err('HUD_V2_SPARKLINE_SAMPLES', `widgets[${idx}] sparkline samples 必须在 8..32`)
          }
          if (w.windowSec !== undefined && (typeof w.windowSec !== 'number' || w.windowSec < 30 || w.windowSec > 120)) {
            err('HUD_V2_SPARKLINE_WINDOW', `widgets[${idx}] sparkline windowSec 必须在 30..120`)
          }
          if (w.strokeWidthPx !== undefined && (typeof w.strokeWidthPx !== 'number' || w.strokeWidthPx < 1.5 || w.strokeWidthPx > 3)) {
            err('HUD_V2_SPARKLINE_STROKE', `widgets[${idx}] sparkline strokeWidthPx 必须在 1.5..3`)
          }
          if (w.fillAlpha !== undefined && (typeof w.fillAlpha !== 'number' || w.fillAlpha < 0 || w.fillAlpha > 0.35)) {
            err('HUD_V2_SPARKLINE_FILL_ALPHA', `widgets[${idx}] sparkline fillAlpha 必须在 0..0.35`)
          }
        } else if (v2Kind === 'display-number') {
          if (w.keylinePx !== undefined && (typeof w.keylinePx !== 'number' || w.keylinePx < 0 || w.keylinePx > 3)) {
            err('HUD_V2_DISPLAY_KEYLINE', `widgets[${idx}] display-number keylinePx 必须在 0..3`)
          }
        }
      } else if (w.kind !== 'label') {
        if (typeof w.bind !== 'string' || !HUD_WHITELIST_SET.has(w.bind as HudTelemetryField)) {
          err('HUD_WIDGET_BIND', `widgets[${idx}] 绑定了非白名单遥测字段: ${String(w.bind)}`)
        } else if (w.bind === 'elapsedSec') {
          hasElapsedWidget = true
        }
      } else {
        if (w.hostTruncate !== true || !isNonBlankString(w.emptyFallback)) {
          err('HUD_LABEL_SAFETY', `label 图元 ${w.id} 必须声明 hostTruncate: true 与非空 emptyFallback`)
        }
        if (typeof w.text === 'string' && BANNED_PUBLIC_TERMS_RE.test(w.text)) {
          err('HUD_LABEL_BANNED_TERM', `label 图元 ${w.id} 含禁用缩写或内部代号`)
        }
      }
      const g = w.grid
      if (
        !isRecord(g) ||
        typeof g.col !== 'number' || typeof g.row !== 'number' ||
        typeof g.colSpan !== 'number' || typeof g.rowSpan !== 'number' ||
        g.col < 0 || g.row < 0 || g.colSpan < 1 || g.rowSpan < 1 ||
        (cols > 0 && g.col + g.colSpan > cols) ||
        (rows > 0 && g.row + g.rowSpan > rows)
      ) {
        err('HUD_WIDGET_GRID_BOUNDS', `widgets[${idx}] 网格坐标越界`)
      }
    }
    if (hudSpecMinor === 2 && !hasElapsedWidget) {
      err('HUD_MISSING_ELAPSED_SEC_WIDGET', 'HUD v0.2 至少须有一个图元绑定 elapsedSec')
    }
  }
  return diagnostics
}

export interface ValidateIndexEntryOptions {
  readonly trustedOfficialDigests?: ReadonlySet<string>
  readonly builtInDemoKeys?: ReadonlySet<string>
}

export function validateOpenPackIndexEntry(
  raw: OpenPackIndexEntry,
  options: ValidateIndexEntryOptions = {}
): { ok: true; pack: VerifiedPack } | { ok: false; diagnostics: PackDiagnostic[] } {
  const diagnostics: PackDiagnostic[] = []
  if (!isPackSource(raw.source)) {
    diagnostics.push({ code: 'INVALID_SOURCE', severity: 'error', path: raw.path, message: `未知来源: ${String(raw.source)}` })
  }
  if (!isSafeRelativePackPath(raw.path)) {
    diagnostics.push({ code: 'INVALID_INDEX_PATH', severity: 'error', path: raw.path, message: `非法包路径: ${String(raw.path)}` })
  }
  if (typeof raw.digest !== 'string' || !SHA256_DIGEST_RE.test(raw.digest)) {
    diagnostics.push({ code: 'INVALID_DIGEST', severity: 'error', path: raw.path, message: `非法包摘要: ${String(raw.digest)}` })
  }

  const manifestRes = validatePackManifest(raw.manifest)
  if (!manifestRes.ok) {
    diagnostics.push(...manifestRes.diagnostics.map(d => ({ ...d, path: d.path ?? raw.path })))
    return { ok: false, diagnostics }
  }
  const manifest = manifestRes.manifest

  // Anti-override & trust anchor enforcement
  const domainIdKey = `${manifest.type}:${manifest.id}`
  if (raw.source === 'local' && options.builtInDemoKeys?.has(domainIdKey)) {
    diagnostics.push({
      code: 'DEMO_PACK_OVERRIDE_FORBIDDEN',
      severity: 'error',
      type: manifest.type,
      packId: manifest.id,
      path: raw.path,
      message: `本地包禁止覆盖内置示范包 ${domainIdKey}`
    })
  }

  const hostTrustedOfficial = raw.source === 'official' && Boolean(options.trustedOfficialDigests?.has(raw.digest))
  if (raw.source === 'official' && !hostTrustedOfficial) {
    diagnostics.push({
      code: 'OFFICIAL_TRUST_UNVERIFIED',
      severity: 'error',
      type: manifest.type,
      packId: manifest.id,
      path: raw.path,
      message: `官方资产包 ${manifest.id} 不在宿主受信白名单中，已拒绝加载`
    })
  }

  // Domain entry validation
  if (manifest.type === 'scene') {
    diagnostics.push(...validateSceneEntry(raw.entry as ScenePackEntry, manifest.id))
    if (raw.segment && raw.source !== 'official' && raw.segment.geoAnchor?.hasRealGeoPath !== false) {
      diagnostics.push({
        code: 'SCENE_SEGMENT_REAL_GEO_FORBIDDEN',
        severity: 'error',
        type: 'scene',
        packId: manifest.id,
        path: raw.path,
        message: '公开或社区场景赛段禁止包含真实地理坐标'
      })
    }
  } else if (manifest.type === 'rider') {
    diagnostics.push(...validateRiderEntry(raw.entry as RiderPackEntry, manifest.id))
  } else if (manifest.type === 'skin') {
    diagnostics.push(...validateSkinEntry(raw.entry as SkinPackEntry, manifest.id, manifest))
  } else if (manifest.type === 'hud') {
    diagnostics.push(...validateHudEntry(raw.entry as HudPackEntry, manifest.id))
  }

  // Enforce manifest/entry schemaVersion minor series parity
  const manifestMinor = getSpecMinorSeries(manifest.schemaVersion)
  const entryMinor = isRecord(raw.entry) ? getSpecMinorSeries(raw.entry.schemaVersion) : null
  if (manifestMinor !== null && entryMinor !== null && manifestMinor !== entryMinor) {
    diagnostics.push({
      code: 'SPEC_VERSION_SERIES_MISMATCH',
      severity: 'error',
      type: manifest.type,
      packId: manifest.id,
      path: raw.path,
      message: `manifest (0.${manifestMinor}.x) 与入口描述符 (0.${entryMinor}.x) 规范系列不一致`
    })
  }

  if (diagnostics.length > 0) return { ok: false, diagnostics }

  const key: PackSelectionKey = {
    source: raw.source,
    type: manifest.type,
    id: manifest.id,
    version: manifest.version,
    digest: raw.digest
  }

  return {
    ok: true,
    pack: {
      key,
      source: raw.source,
      type: manifest.type,
      path: raw.path,
      digest: raw.digest,
      manifest,
      entry: raw.entry,
      segmentId: manifest.type === 'scene' ? raw.segmentId : undefined,
      segment: manifest.type === 'scene' ? raw.segment : undefined,
      thumbnailUrl: raw.thumbnailUrl,
      hostTrustedOfficial
    }
  }
}
