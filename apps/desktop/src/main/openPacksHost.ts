import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { lstat, readdir, readFile } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'
import { canonicalize } from './canonicalRouteResource'
import { validateOpenPackSegment } from './segmentCatalogService'
import type { CatalogSegment } from '../shared/segmentContracts'
import {
  OPEN_PACK_TYPES,
  PackLoader,
  SKIN_V2_HERO_MAX_BYTES,
  evaluateRideStartSafety,
  isSafeRelativePackPath,
  resolveAllPackSelections,
  validateOpenPackIndexEntry,
  validatePackManifest,
  type OpenPackIndexEntry,
  type OpenPackSelectionState,
  type OpenPacksHostSnapshot,
  type PackDiagnostic,
  type PackEntryByType,
  type PackLoaderResult,
  type PackManifest,
  type PackMode,
  type PackSelectionKey,
  type PackSource,
  type PackType,
  type ScenePackEntry
} from '../shared/openPacks'

const MAX_PACK_UNCOMPRESSED_BYTES: Readonly<Record<PackType, number>> = {
  scene: 64 * 1024 * 1024,
  rider: 24 * 1024 * 1024,
  skin: 1 * 1024 * 1024,
  hud: 1 * 1024 * 1024
}
const MAX_SKIN_V2_ARTWORK_UNCOMPRESSED_BYTES = 3 * 1024 * 1024

function maxUncompressedBytesForManifest(manifest: PackManifest): number {
  if (
    manifest.type === 'skin' &&
    (manifest.schemaVersion === '0.2.0' || manifest.capabilities.includes('skin.artwork.v2'))
  ) {
    return MAX_SKIN_V2_ARTWORK_UNCOMPRESSED_BYTES
  }
  return MAX_PACK_UNCOMPRESSED_BYTES[manifest.type]
}

export const MAX_INDEX_JSON_BYTES = 1 * 1024 * 1024
export const MAX_MANIFEST_JSON_BYTES = 256 * 1024
export const MAX_SEGMENT_JSON_BYTES = 8 * 1024 * 1024
export const MAX_NOTICES_BYTES = 4 * 1024 * 1024
export const MAX_FILES_PER_PACK = 256
export const MAX_PACK_DIR_DEPTH = 8
export const MAX_LOCAL_PACKS_PER_TYPE = 32

const SHA256_DIGEST_RE = /^sha256:[0-9a-f]{64}$/

export function resolvePackMode(
  options?: { readonly isPackaged?: boolean; readonly env?: NodeJS.ProcessEnv; readonly buildModeOverride?: string } | NodeJS.ProcessEnv
): PackMode {
  const isOptionsObj =
    options !== undefined &&
    ('isPackaged' in options || 'env' in options || 'buildModeOverride' in options)
  const isPackaged = isOptionsObj ? Boolean((options as { isPackaged?: boolean }).isPackaged) : false
  const env = isOptionsObj
    ? ((options as { env?: NodeJS.ProcessEnv }).env ?? process.env)
    : ((options as NodeJS.ProcessEnv | undefined) ?? process.env)
  const buildMode =
    (isOptionsObj ? (options as { buildModeOverride?: string }).buildModeOverride : undefined) ??
    (import.meta as { env?: { CYCLESTOP_PACK_MODE?: string } }).env?.CYCLESTOP_PACK_MODE

  // Packaged builds strictly obey the build-time mode constant and ignore runtime env overrides.
  if (isPackaged) {
    return buildMode?.trim().toLowerCase() === 'demo' ? 'demo' : 'official'
  }
  const fromEnv = env.CYCLESTOP_PACK_MODE?.trim().toLowerCase()
  if (fromEnv === 'demo') return 'demo'
  if (fromEnv === 'official') return 'official'
  return buildMode?.trim().toLowerCase() === 'demo' ? 'demo' : 'official'
}

/**
 * Resolves the build-injected trusted official pack digest allowlist.
 * - ALWAYS empty in `demo` mode.
 * - NEVER accepts user-asserted manifests, preferences, or local index files.
 */
export function resolveTrustedOfficialDigests(
  mode: PackMode,
  explicit?: ReadonlySet<string>
): ReadonlySet<string> {
  if (mode === 'demo') return new Set<string>()
  const result = new Set<string>()
  const buildInjected = (
    import.meta as { env?: { CYCLESTOP_TRUSTED_OFFICIAL_DIGESTS?: readonly string[] | string } }
  ).env?.CYCLESTOP_TRUSTED_OFFICIAL_DIGESTS

  if (Array.isArray(buildInjected)) {
    for (const digest of buildInjected) {
      if (typeof digest === 'string' && SHA256_DIGEST_RE.test(digest)) {
        result.add(digest)
      }
    }
  } else if (typeof buildInjected === 'string' && buildInjected.trim().length > 0) {
    try {
      const parsed = JSON.parse(buildInjected) as unknown
      if (Array.isArray(parsed)) {
        for (const digest of parsed) {
          if (typeof digest === 'string' && SHA256_DIGEST_RE.test(digest)) {
            result.add(digest)
          }
        }
      }
    } catch {
      // Ignore malformed build constant; fail closed to empty allowlist.
    }
  }

  if (explicit) {
    for (const digest of explicit) {
      if (SHA256_DIGEST_RE.test(digest)) {
        result.add(digest)
      }
    }
  }
  return result
}

/**
 * Resolves the authoritative built-in open-packs directory:
 * - Both packaged (`packaging/electron-builder.cjs` packs `out/**\/*` into `app.asar`)
 *   and unpackaged builds unify on `<appPath>/out/open-packs`.
 * - Packaged app strictly ignores `CYCLESTOP_OPEN_PACKS_DIR` runtime env overrides
 *   and never falls back to `resourcesPath/open-packs` or stale directories.
 * - Unpackaged dev/test allows explicit `CYCLESTOP_OPEN_PACKS_DIR`, defaulting to
 *   `<appPath>/out/open-packs`.
 */
export function resolveOpenPacksDirectory(options: {
  isPackaged: boolean
  appPath: string
  resourcesPath: string
  env?: NodeJS.ProcessEnv
}): string {
  if (options.isPackaged) {
    return resolve(options.appPath, 'out', 'open-packs')
  }
  const envDir = (options.env ?? process.env).CYCLESTOP_OPEN_PACKS_DIR?.trim()
  if (envDir) return resolve(envDir)
  return resolve(options.appPath, 'out', 'open-packs')
}

export function resolveLocalPacksRoot(userDataDir: string): string {
  return resolve(userDataDir, 'packs', 'local')
}

export function sha256Hex(bytes: Buffer | string): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/**
 * Computes canonical packDigest byte-for-byte identical to `tools/packctl/src/packctl/digest.py`.
 */
export function computeCanonicalPackDigest(
  manifest: PackManifest,
  fileDigests?: ReadonlyMap<string, string>
): string {
  const canonicalManifest = canonicalize(manifest)
  const manifestHash = sha256Hex(Buffer.from(canonicalManifest, 'utf8'))
  const hasher = createHash('sha256')
  hasher.update('cyclestop-asset-pack-v0.1\n', 'utf8')
  hasher.update(`manifest:${manifestHash}\n`, 'ascii')
  const pairs: Array<[string, string]> = fileDigests
    ? [...fileDigests.entries()]
    : manifest.files.map(f => [f.path, f.sha256])
  pairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
  for (const [relPath, digest] of pairs) {
    hasher.update(`file:${relPath}:${digest}\n`, 'utf8')
  }
  return `sha256:${hasher.digest('hex')}`
}

/**
 * Strict RFC 8259 JSON validator that rejects duplicate object keys at ANY nesting
 * depth (including unicode-escape equivalent keys such as `"id"` and `"\u0069d"`),
 * before delegating materialization to `JSON.parse`.
 */
export function parseJsonStrictNoDuplicateKeys(bytes: Buffer): unknown {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  let pos = 0
  const len = text.length

  const skipWs = () => {
    while (pos < len) {
      const ch = text.charCodeAt(pos)
      if (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d) pos++
      else break
    }
  }

  const readStringToken = (): string => {
    const start = pos
    if (text.charCodeAt(pos) !== 0x22) throw new Error('JSON_SYNTAX_ERROR')
    pos++
    while (pos < len) {
      const ch = text.charCodeAt(pos)
      if (ch === 0x22) {
        pos++
        return text.slice(start, pos)
      }
      if (ch === 0x5c) {
        pos++
        if (pos >= len) throw new Error('JSON_SYNTAX_ERROR')
        const esc = text.charCodeAt(pos)
        if (esc === 0x75) {
          pos += 5
        } else {
          pos++
        }
      } else if (ch < 0x20) {
        throw new Error('JSON_SYNTAX_ERROR')
      } else {
        pos++
      }
    }
    throw new Error('JSON_SYNTAX_ERROR')
  }

  const scanValue = (depth: number): void => {
    if (depth > 64) throw new Error('JSON_MAX_DEPTH_EXCEEDED')
    skipWs()
    if (pos >= len) throw new Error('JSON_SYNTAX_ERROR')
    const ch = text.charCodeAt(pos)
    if (ch === 0x7b) {
      // Object
      pos++
      skipWs()
      const seenKeys = new Set<string>()
      if (pos < len && text.charCodeAt(pos) === 0x7d) {
        pos++
        return
      }
      while (true) {
        skipWs()
        const rawKey = readStringToken()
        const decodedKey = JSON.parse(rawKey) as string
        if (seenKeys.has(decodedKey)) {
          throw new Error(`JSON_DUPLICATE_KEY:${decodedKey}`)
        }
        seenKeys.add(decodedKey)
        skipWs()
        if (pos >= len || text.charCodeAt(pos) !== 0x3a) throw new Error('JSON_SYNTAX_ERROR')
        pos++
        scanValue(depth + 1)
        skipWs()
        if (pos < len && text.charCodeAt(pos) === 0x2c) {
          pos++
          continue
        }
        if (pos < len && text.charCodeAt(pos) === 0x7d) {
          pos++
          return
        }
        throw new Error('JSON_SYNTAX_ERROR')
      }
    } else if (ch === 0x5b) {
      // Array
      pos++
      skipWs()
      if (pos < len && text.charCodeAt(pos) === 0x5d) {
        pos++
        return
      }
      while (true) {
        scanValue(depth + 1)
        skipWs()
        if (pos < len && text.charCodeAt(pos) === 0x2c) {
          pos++
          continue
        }
        if (pos < len && text.charCodeAt(pos) === 0x5d) {
          pos++
          return
        }
        throw new Error('JSON_SYNTAX_ERROR')
      }
    } else if (ch === 0x22) {
      readStringToken()
    } else if (ch === 0x74 && text.startsWith('true', pos)) {
      pos += 4
    } else if (ch === 0x66 && text.startsWith('false', pos)) {
      pos += 5
    } else if (ch === 0x6e && text.startsWith('null', pos)) {
      pos += 4
    } else {
      // Number
      const slice = text.slice(pos)
      const match = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/.exec(slice)
      if (!match) throw new Error('JSON_SYNTAX_ERROR')
      pos += match[0].length
    }
  }

  scanValue(0)
  skipWs()
  if (pos !== len) throw new Error('JSON_SYNTAX_ERROR')
  return JSON.parse(text) as unknown
}

async function readFileBounded(filePath: string, maxBytes: number): Promise<Buffer> {
  const st = await lstat(filePath)
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new Error('FILE_NOT_REGULAR')
  }
  if (st.size > maxBytes) {
    throw new Error(`FILE_PRE_READ_LIMIT_EXCEEDED:${st.size}>${maxBytes}`)
  }
  const bytes = await readFile(filePath)
  if (bytes.byteLength > maxBytes) {
    throw new Error(`FILE_PRE_READ_LIMIT_EXCEEDED:${bytes.byteLength}>${maxBytes}`)
  }
  return bytes
}

interface WalkedFileRecord {
  readonly rel: string
  readonly size: number
}

async function listRelativeFilesNoSymlinks(
  rootDir: string,
  currentDir: string,
  depth: number,
  out: WalkedFileRecord[],
  diagnostics: PackDiagnostic[],
  packPathLabel: string
): Promise<boolean> {
  if (depth > MAX_PACK_DIR_DEPTH) {
    diagnostics.push({
      code: 'PACK_DIR_DEPTH_EXCEEDED',
      severity: 'error',
      path: packPathLabel,
      message: `资产包目录层级超过上限 (${MAX_PACK_DIR_DEPTH})`
    })
    return false
  }
  const entries = await readdir(currentDir, { withFileTypes: true })
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  let ok = true
  for (const entry of entries) {
    const full = join(currentDir, entry.name)
    const st = await lstat(full)
    if (st.isSymbolicLink() || (!st.isFile() && !st.isDirectory())) {
      diagnostics.push({
        code: 'PACK_SYMLINK_OR_SPECIAL_FORBIDDEN',
        severity: 'error',
        path: packPathLabel,
        message: `资产包禁止符号链接或特殊文件: ${entry.name}`
      })
      ok = false
      continue
    }
    if (st.isDirectory()) {
      const subOk = await listRelativeFilesNoSymlinks(rootDir, full, depth + 1, out, diagnostics, packPathLabel)
      if (!subOk) ok = false
    } else {
      if (out.length >= MAX_FILES_PER_PACK) {
        diagnostics.push({
          code: 'PACK_FILE_COUNT_EXCEEDED',
          severity: 'error',
          path: packPathLabel,
          message: `资产包文件数量超过上限 (${MAX_FILES_PER_PACK})`
        })
        return false
      }
      const rel = relative(rootDir, full).split(sep).join('/')
      if (!isSafeRelativePackPath(rel)) {
        diagnostics.push({
          code: 'PACK_UNSAFE_FILE_PATH',
          severity: 'error',
          path: packPathLabel,
          message: `发现不安全路径: ${rel}`
        })
        ok = false
        continue
      }
      out.push({ rel, size: st.size })
    }
  }
  return ok
}

export async function verifyPackDirectoryOnDisk(params: {
  readonly packDir: string
  readonly source: PackSource
  readonly logicalPath: string
  readonly expectedDigest?: string
  readonly trustedOfficialDigests?: ReadonlySet<string>
  readonly builtInDemoKeys?: ReadonlySet<string>
  readonly segmentFilePath?: string
  readonly expectedSegmentId?: string
  readonly requireSegmentFile?: boolean
}): Promise<{ ok: true; entry: OpenPackIndexEntry; computedDigest: string } | { ok: false; diagnostics: PackDiagnostic[] }> {
  const diagnostics: PackDiagnostic[] = []
  const resolvedRoot = resolve(params.packDir)
  let rootStat
  try {
    rootStat = await lstat(resolvedRoot)
  } catch {
    return {
      ok: false,
      diagnostics: [
        {
          code: 'PACK_DIR_MISSING',
          severity: 'error',
          path: params.logicalPath,
          message: `资产包目录不存在: ${params.logicalPath}`
        }
      ]
    }
  }
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
    return {
      ok: false,
      diagnostics: [
        {
          code: 'PACK_DIR_INVALID',
          severity: 'error',
          path: params.logicalPath,
          message: `资产包路径必须是普通目录: ${params.logicalPath}`
        }
      ]
    }
  }

  const allFiles: WalkedFileRecord[] = []
  const walkOk = await listRelativeFilesNoSymlinks(resolvedRoot, resolvedRoot, 0, allFiles, diagnostics, params.logicalPath)
  if (!walkOk) return { ok: false, diagnostics }

  const fileSizeMap = new Map(allFiles.map(f => [f.rel, f.size]))
  if (!fileSizeMap.has('manifest.json')) {
    return {
      ok: false,
      diagnostics: [
        {
          code: 'MANIFEST_MISSING',
          severity: 'error',
          path: params.logicalPath,
          message: `缺少 manifest.json: ${params.logicalPath}`
        }
      ]
    }
  }

  let manifestRaw: unknown
  try {
    const manifestBytes = await readFileBounded(join(resolvedRoot, 'manifest.json'), MAX_MANIFEST_JSON_BYTES)
    manifestRaw = parseJsonStrictNoDuplicateKeys(manifestBytes)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    const code = msg.startsWith('JSON_DUPLICATE_KEY')
      ? 'MANIFEST_DUPLICATE_KEY'
      : msg.startsWith('FILE_PRE_READ_LIMIT_EXCEEDED')
        ? 'PACK_SIZE_BUDGET_EXCEEDED'
        : 'MANIFEST_JSON_INVALID'
    return {
      ok: false,
      diagnostics: [
        {
          code,
          severity: 'error',
          path: params.logicalPath,
          message: `manifest.json 解析失败 (${msg}): ${params.logicalPath}`
        }
      ]
    }
  }

  const manifestRes = validatePackManifest(manifestRaw)
  if (!manifestRes.ok) {
    return { ok: false, diagnostics: manifestRes.diagnostics.map(d => ({ ...d, path: d.path ?? params.logicalPath })) }
  }
  const manifest = manifestRes.manifest
  const maxBytes = maxUncompressedBytesForManifest(manifest)

  // Exact file set match (all non-manifest files must be declared in manifest.files[])
  const actualNonManifest = new Set(allFiles.filter(f => f.rel !== 'manifest.json').map(f => f.rel))
  const declaredPaths = new Set(manifest.files.map(f => f.path))
  for (const actual of actualNonManifest) {
    if (!declaredPaths.has(actual)) {
      diagnostics.push({
        code: 'PACK_UNDECLARED_FILE',
        severity: 'error',
        type: manifest.type,
        packId: manifest.id,
        path: actual,
        message: `资产包包含未在 manifest.files 声明的文件: ${actual}`
      })
    }
  }

  // Pre-read budget check via lstat sizes BEFORE reading any file content into RAM.
  let plannedTotalBytes = 0
  for (const fileRec of manifest.files) {
    const diskSize = fileSizeMap.get(fileRec.path)
    if (diskSize === undefined) {
      diagnostics.push({
        code: 'PACK_FILE_MISSING',
        severity: 'error',
        type: manifest.type,
        packId: manifest.id,
        path: fileRec.path,
        message: `缺少声明的文件: ${fileRec.path}`
      })
      continue
    }
    plannedTotalBytes += diskSize
    if (plannedTotalBytes > maxBytes || diskSize > maxBytes) {
      diagnostics.push({
        code: 'PACK_SIZE_BUDGET_EXCEEDED',
        severity: 'error',
        type: manifest.type,
        packId: manifest.id,
        path: fileRec.path,
        message: `资产包体积在预读阶段已超过上限 (${plannedTotalBytes} > ${maxBytes})`
      })
      return { ok: false, diagnostics }
    }
  }
  if (diagnostics.length > 0) return { ok: false, diagnostics }

  let totalBytes = 0
  let entryRaw: unknown = null

  for (const fileRec of manifest.files) {
    const targetPath = resolve(resolvedRoot, fileRec.path)
    if (!targetPath.startsWith(resolvedRoot + sep)) {
      diagnostics.push({
        code: 'PACK_PATH_ESCAPE',
        severity: 'error',
        type: manifest.type,
        packId: manifest.id,
        path: fileRec.path,
        message: `文件路径越界: ${fileRec.path}`
      })
      continue
    }
    let bytes: Buffer
    try {
      bytes = await readFileBounded(targetPath, maxBytes - totalBytes)
    } catch (err) {
      diagnostics.push({
        code: 'PACK_SIZE_BUDGET_EXCEEDED',
        severity: 'error',
        type: manifest.type,
        packId: manifest.id,
        path: fileRec.path,
        message: `文件预读超限或类型非法: ${fileRec.path} (${err instanceof Error ? err.message : String(err)})`
      })
      return { ok: false, diagnostics }
    }
    totalBytes += bytes.byteLength
    if (bytes.byteLength !== fileRec.bytes) {
      diagnostics.push({
        code: 'PACK_FILE_SIZE_MISMATCH',
        severity: 'error',
        type: manifest.type,
        packId: manifest.id,
        path: fileRec.path,
        message: `文件体积与 manifest 不一致: ${fileRec.path}`
      })
    }
    const actualSha = sha256Hex(bytes)
    if (actualSha !== fileRec.sha256) {
      diagnostics.push({
        code: 'PACK_FILE_HASH_MISMATCH',
        severity: 'error',
        type: manifest.type,
        packId: manifest.id,
        path: fileRec.path,
        message: `文件 SHA-256 校验失败: ${fileRec.path}`
      })
    }
    if (fileRec.path === manifest.entry) {
      try {
        entryRaw = parseJsonStrictNoDuplicateKeys(bytes)
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        diagnostics.push({
          code: msg.startsWith('JSON_DUPLICATE_KEY') ? 'PACK_ENTRY_DUPLICATE_KEY' : 'PACK_ENTRY_JSON_INVALID',
          severity: 'error',
          type: manifest.type,
          packId: manifest.id,
          path: fileRec.path,
          message: `入口 JSON 解析失败 (${msg}): ${fileRec.path}`
        })
      }
    }
  }

  if (totalBytes > maxBytes) {
    diagnostics.push({
      code: 'PACK_SIZE_BUDGET_EXCEEDED',
      severity: 'error',
      type: manifest.type,
      packId: manifest.id,
      path: params.logicalPath,
      message: `资产包解压体积超限 (${totalBytes} > ${maxBytes})`
    })
  }

  if (diagnostics.length > 0) return { ok: false, diagnostics }

  const computedDigest = computeCanonicalPackDigest(manifest)
  if (params.expectedDigest && params.expectedDigest !== computedDigest) {
    return {
      ok: false,
      diagnostics: [
        {
          code: 'PACK_DIGEST_MISMATCH',
          severity: 'error',
          type: manifest.type,
          packId: manifest.id,
          path: params.logicalPath,
          message: `包摘要与 index.json 不一致 (expected ${params.expectedDigest}, actual ${computedDigest})`
        }
      ]
    }
  }

  let segment: CatalogSegment | undefined
  let segmentId: string | undefined
  if (manifest.type === 'scene') {
    const hasSegmentPath = Boolean(params.segmentFilePath && existsSync(params.segmentFilePath))
    if (params.requireSegmentFile && !hasSegmentPath) {
      return {
        ok: false,
        diagnostics: [
          {
            code: 'SCENE_SEGMENT_MISSING',
            severity: 'error',
            type: 'scene',
            packId: manifest.id,
            path: params.logicalPath,
            message: `场景缺少对应 v2 赛段文件: ${params.expectedSegmentId ?? params.logicalPath}`
          }
        ]
      }
    }
    if (hasSegmentPath && params.segmentFilePath) {
      try {
        const segBytes = await readFileBounded(params.segmentFilePath, MAX_SEGMENT_JSON_BYTES)
        const segJson = parseJsonStrictNoDuplicateKeys(segBytes)
        segment = validateOpenPackSegment(segJson)
        if (!segBytes.equals(Buffer.from(canonicalize(segJson), 'utf8'))) {
          throw new Error('Segment JSON is not canonical JCS')
        }
        if (params.expectedSegmentId && segment.id !== params.expectedSegmentId) {
          throw new Error(`Segment id mismatch (${segment.id} !== ${params.expectedSegmentId})`)
        }
        const sceneEntry = entryRaw as Partial<ScenePackEntry> | null
        const declaredSegIds = Array.isArray(sceneEntry?.segments)
          ? sceneEntry.segments.map(s => s?.id).filter((x): x is string => typeof x === 'string')
          : []
        if (declaredSegIds.length > 0 && !declaredSegIds.includes(segment.id)) {
          throw new Error(`Segment id ${segment.id} is not declared in scene entry`)
        }
        segmentId = segment.id
      } catch (error) {
        return {
          ok: false,
          diagnostics: [
            {
              code: 'SCENE_SEGMENT_INVALID',
              severity: 'error',
              type: 'scene',
              packId: manifest.id,
              path: params.logicalPath,
              message: `场景关联 v2 赛段校验失败: ${error instanceof Error ? error.message : String(error)}`
            }
          ]
        }
      }
    }
  }

  const indexEntry: OpenPackIndexEntry = {
    source: params.source,
    path: params.logicalPath,
    digest: params.expectedDigest ?? computedDigest,
    manifest,
    entry: entryRaw as PackEntryByType[PackType],
    ...(segmentId ? { segmentId } : {}),
    ...(segment ? { segment } : {})
  }

  const check = validateOpenPackIndexEntry(indexEntry, {
    trustedOfficialDigests: params.trustedOfficialDigests,
    builtInDemoKeys: params.builtInDemoKeys
  })
  if (!check.ok) {
    return { ok: false, diagnostics: check.diagnostics }
  }

  return { ok: true, entry: indexEntry, computedDigest }
}

async function scanLocalSandboxPacks(params: {
  readonly localPacksRoot: string
  readonly builtInDemoKeys: ReadonlySet<string>
  readonly diagnostics: PackDiagnostic[]
}): Promise<OpenPackIndexEntry[]> {
  if (!existsSync(params.localPacksRoot)) return []
  const results: OpenPackIndexEntry[] = []

  for (const type of OPEN_PACK_TYPES) {
    const typeDir = join(params.localPacksRoot, type)
    if (!existsSync(typeDir)) continue
    let idEntries
    try {
      idEntries = await readdir(typeDir, { withFileTypes: true })
    } catch {
      continue
    }
    let countForType = 0
    for (const idEntry of idEntries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!idEntry.isDirectory() || idEntry.isSymbolicLink()) continue
      const idDir = join(typeDir, idEntry.name)
      let versionEntries
      try {
        versionEntries = await readdir(idDir, { withFileTypes: true })
      } catch {
        continue
      }
      for (const verEntry of versionEntries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (!verEntry.isDirectory() || verEntry.isSymbolicLink()) continue
        if (countForType >= MAX_LOCAL_PACKS_PER_TYPE) {
          params.diagnostics.push({
            code: 'LOCAL_PACK_LIMIT_EXCEEDED',
            severity: 'warning',
            type,
            path: `${type}/${idEntry.name}/${verEntry.name}`,
            message: `本地 ${type} 资源包数量超过上限 (${MAX_LOCAL_PACKS_PER_TYPE})，后续目录已忽略`
          })
          break
        }
        countForType++
        const packDir = join(idDir, verEntry.name)
        const logicalPath = `${type}/${idEntry.name}/${verEntry.name}`
        // Sandboxed local scan NEVER trusts any user index.json; verifies every file & digest from disk.
        const verified = await verifyPackDirectoryOnDisk({
          packDir,
          source: 'local',
          logicalPath,
          builtInDemoKeys: params.builtInDemoKeys
        })
        if (!verified.ok) {
          params.diagnostics.push(...verified.diagnostics)
          continue
        }
        if (
          verified.entry.manifest.type !== type ||
          verified.entry.manifest.id !== idEntry.name ||
          verified.entry.manifest.version !== verEntry.name
        ) {
          params.diagnostics.push({
            code: 'LOCAL_PACK_PATH_MISMATCH',
            severity: 'error',
            type,
            packId: verified.entry.manifest.id,
            path: logicalPath,
            message: `本地包目录布局与 manifest (type/id/version) 不匹配: ${logicalPath}`
          })
          continue
        }
        results.push(verified.entry)
      }
    }
  }
  return results
}

export interface LoadOpenPacksHostOptions {
  readonly openPacksDir: string
  readonly localPacksRoot: string
  readonly mode: PackMode
  readonly trustedOfficialDigests?: ReadonlySet<string>
}

export interface LoadedOpenPacksHost {
  readonly snapshot: OpenPacksHostSnapshot
  readonly demoSegments: readonly CatalogSegment[]
  readonly loaded: PackLoaderResult
}

export async function loadOpenPacksHost(options: LoadOpenPacksHostOptions): Promise<LoadedOpenPacksHost> {
  const diagnostics: PackDiagnostic[] = []
  const verifiedEntries: OpenPackIndexEntry[] = []
  const builtInDemoKeys = new Set<string>()
  const trustedOfficial = resolveTrustedOfficialDigests(options.mode, options.trustedOfficialDigests)
  let schemaVersion = '0.1.0'
  let thirdPartyNoticesText = ''
  let thirdPartyNoticesSource: string | null = null

  // 1. Read third-party notices if present (pre-read bounded)
  const noticesPath = join(options.openPacksDir, 'THIRD_PARTY_NOTICES.generated.txt')
  if (existsSync(noticesPath)) {
    try {
      const noticeBytes = await readFileBounded(noticesPath, MAX_NOTICES_BYTES)
      thirdPartyNoticesText = new TextDecoder('utf-8', { fatal: true }).decode(noticeBytes)
      thirdPartyNoticesSource = 'open-packs/THIRD_PARTY_NOTICES.generated.txt'
    } catch {
      diagnostics.push({
        code: 'THIRD_PARTY_NOTICES_READ_FAILED',
        severity: 'warning',
        path: 'open-packs/THIRD_PARTY_NOTICES.generated.txt',
        message: '未能读取 THIRD_PARTY_NOTICES.generated.txt'
      })
    }
  } else if (options.mode === 'demo') {
    diagnostics.push({
      code: 'THIRD_PARTY_NOTICES_MISSING',
      severity: 'warning',
      path: 'open-packs/THIRD_PARTY_NOTICES.generated.txt',
      message: '示范模式缺少 open-packs/THIRD_PARTY_NOTICES.generated.txt'
    })
  }

  // 2. Load built-in open-packs/index.json and verify every referenced pack on disk
  const indexPath = join(options.openPacksDir, 'index.json')
  if (existsSync(indexPath)) {
    try {
      const indexBytes = await readFileBounded(indexPath, MAX_INDEX_JSON_BYTES)
      const rawIndex = parseJsonStrictNoDuplicateKeys(indexBytes) as {
        schemaVersion?: string
        packs?: Array<{
          source?: unknown
          path?: unknown
          digest?: unknown
          manifest?: PackManifest
          entry?: unknown
          segmentId?: unknown
        }>
      }
      if (!rawIndex || typeof rawIndex !== 'object' || Array.isArray(rawIndex)) {
        throw new Error('index.json root must be an object')
      }
      if (typeof rawIndex.schemaVersion === 'string') {
        schemaVersion = rawIndex.schemaVersion
      }
      const indexPacks = Array.isArray(rawIndex.packs) ? rawIndex.packs : []
      for (const item of indexPacks) {
        if (!item || typeof item !== 'object' || typeof item.path !== 'string' || !isSafeRelativePackPath(item.path)) {
          diagnostics.push({
            code: 'INDEX_ENTRY_UNSAFE_PATH',
            severity: 'error',
            path: String(item?.path ?? ''),
            message: `index.json 包含不安全路径: ${String(item?.path ?? '')}`
          })
          continue
        }
        // Strictly allow ONLY 'demo' or 'official' in built-in index.json (never coerce arbitrary/local sources).
        if (item.source !== 'demo' && item.source !== 'official') {
          diagnostics.push({
            code: 'INDEX_ENTRY_UNAUTHORIZED_SOURCE',
            severity: 'error',
            path: item.path,
            message: `index.json 包含未授权来源 source=${String(item.source)}`
          })
          continue
        }
        const source: PackSource = item.source
        if (options.mode === 'demo' && source === 'official') {
          diagnostics.push({
            code: 'INDEX_ENTRY_OFFICIAL_BLOCKED_IN_DEMO',
            severity: 'error',
            path: item.path,
            message: `demo 模式禁止加载 official 资产包: ${item.path}`
          })
          continue
        }
        if (typeof item.digest !== 'string' || !SHA256_DIGEST_RE.test(item.digest)) {
          diagnostics.push({
            code: 'INDEX_ENTRY_INVALID_DIGEST',
            severity: 'error',
            path: item.path,
            message: `index.json 缺少合法 sha256 digest: ${item.path}`
          })
          continue
        }
        const packDir = resolve(options.openPacksDir, 'packs', item.path)
        const expectedSegmentId =
          typeof item.segmentId === 'string' && /^[a-z0-9-]{1,256}$/.test(item.segmentId)
            ? item.segmentId
            : undefined
        const segmentFilePath = expectedSegmentId
          ? resolve(options.openPacksDir, 'segments', `${expectedSegmentId}.json`)
          : undefined

        if (existsSync(packDir)) {
          const verified = await verifyPackDirectoryOnDisk({
            packDir,
            source,
            logicalPath: item.path,
            expectedDigest: item.digest,
            trustedOfficialDigests: trustedOfficial,
            segmentFilePath,
            expectedSegmentId,
            requireSegmentFile: true
          })
          if (!verified.ok) {
            diagnostics.push(...verified.diagnostics)
            continue
          }
          verifiedEntries.push(verified.entry)
          if (source === 'demo') {
            builtInDemoKeys.add(`${verified.entry.manifest.type}:${verified.entry.manifest.id}`)
          }
        } else {
          diagnostics.push({
            code: 'BUILT_IN_PACK_DIR_MISSING',
            severity: 'error',
            path: item.path,
            message: `open-packs/packs/${item.path} 目录缺失`
          })
        }
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      diagnostics.push({
        code: msg.startsWith('JSON_DUPLICATE_KEY') ? 'OPEN_PACKS_INDEX_DUPLICATE_KEY' : 'OPEN_PACKS_INDEX_INVALID',
        severity: 'error',
        path: 'open-packs/index.json',
        message: `解析 open-packs/index.json 失败: ${msg}`
      })
    }
  } else if (options.mode === 'demo') {
    diagnostics.push({
      code: 'OPEN_PACKS_INDEX_MISSING',
      severity: 'error',
      path: 'open-packs/index.json',
      message: '示范模式缺少 open-packs/index.json，请先运行构建或准备脚本生成示范包'
    })
  }

  // 3. Scan sandboxed local packs (<userData>/packs/local/<type>/<id>/<version>/)
  const localPacks = await scanLocalSandboxPacks({
    localPacksRoot: options.localPacksRoot,
    builtInDemoKeys,
    diagnostics
  })
  verifiedEntries.push(...localPacks)

  // 4. Run unified PackLoader for final cross-domain verification & deduplication
  const loaded = PackLoader.load({
    mode: options.mode,
    entries: verifiedEntries,
    trustedOfficialDigests: trustedOfficial,
    preDiagnostics: diagnostics
  })

  // Surface explicit diagnostic when demo mode is missing any required base domain
  if (options.mode === 'demo') {
    const missingDomains: PackType[] = []
    if (loaded.scenes.listSegments().length === 0) missingDomains.push('scene')
    if (loaded.riders.list().length === 0) missingDomains.push('rider')
    if (loaded.themes.list().length === 0) missingDomains.push('skin')
    if (loaded.huds.list().length === 0) missingDomains.push('hud')
    if (missingDomains.length > 0) {
      diagnostics.push({
        code: 'DEMO_BASE_PACKS_INCOMPLETE',
        severity: 'error',
        path: 'open-packs',
        message: `示范模式缺少基础安全资产包 (${missingDomains.join(', ')})，已阻断发车`
      })
    }
  }

  const demoSegments =
    options.mode === 'official'
      ? loaded.scenes
          .list()
          .filter(pack => pack.source !== 'demo' && !pack.segmentId?.startsWith('csp-synth-'))
          .map(pack => pack.segment)
          .filter((seg): seg is CatalogSegment => Boolean(seg))
      : loaded.scenes.listSegments()

  return {
    snapshot: {
      mode: options.mode,
      schemaVersion,
      packs: loaded.allVerified.map(p => ({
        source: p.source,
        path: p.path,
        digest: p.digest,
        manifest: p.manifest,
        entry: p.entry,
        ...(p.segmentId ? { segmentId: p.segmentId } : {}),
        ...(p.segment ? { segment: p.segment } : {})
      })),
      diagnostics: [...loaded.diagnostics, ...diagnostics.filter(d => d.code === 'DEMO_BASE_PACKS_INCOMPLETE')],
      thirdPartyNoticesText,
      thirdPartyNoticesSource,
      trustedOfficialDigests: [...trustedOfficial]
    },
    demoSegments,
    loaded
  }
}

export class OpenPacksHostService {
  private current: OpenPacksHostSnapshot
  private currentSegments: readonly CatalogSegment[]
  private currentLoaded: PackLoaderResult
  private reloadChain: Promise<unknown> = Promise.resolve()

  private constructor(
    private readonly options: LoadOpenPacksHostOptions,
    initial: LoadedOpenPacksHost
  ) {
    this.current = initial.snapshot
    this.currentSegments = initial.demoSegments
    this.currentLoaded = initial.loaded
  }

  static async create(options: LoadOpenPacksHostOptions): Promise<OpenPacksHostService> {
    const initial = await loadOpenPacksHost(options)
    return new OpenPacksHostService(options, initial)
  }

  getMode(): PackMode {
    return this.options.mode
  }

  getSnapshot(): OpenPacksHostSnapshot {
    return structuredClone(this.current)
  }

  getSegments(): readonly CatalogSegment[] {
    return structuredClone([...this.currentSegments])
  }

  getNotices(): { text: string; sourcePath: string | null } {
    return {
      text: this.current.thirdPartyNoticesText,
      sourcePath: this.current.thirdPartyNoticesSource
    }
  }

  /**
   * Reads a verified Skin v0.2 hero artwork image strictly from disk for an already-verified
   * skin pack, verifying path confinement, size cap (`<= 1.5 MiB`), and SHA-256 digest match.
   */
  async readVerifiedSkinHeroAsset(
    key: PackSelectionKey
  ): Promise<{ mediaType: 'image/webp' | 'image/jpeg'; dataBase64: string; sha256: string } | null> {
    if (!key || key.type !== 'skin') return null
    const pack = this.currentLoaded.themes.getByKey(key)
    if (!pack) return null
    const hero = this.currentLoaded.themes.resolveHeroArtwork(pack)
    if (!hero) return null
    const baseRoot =
      pack.source === 'local'
        ? resolve(this.options.localPacksRoot)
        : resolve(this.options.openPacksDir, 'packs')
    const packRoot = resolve(baseRoot, pack.path)
    if (!packRoot.startsWith(baseRoot + sep)) return null
    const filePath = resolve(packRoot, hero.relativeRef)
    if (!filePath.startsWith(packRoot + sep)) return null
    try {
      const bytes = await readFileBounded(filePath, Math.min(SKIN_V2_HERO_MAX_BYTES, hero.bytes))
      if (bytes.byteLength !== hero.bytes) return null
      if (sha256Hex(bytes) !== hero.sha256) return null
      return {
        mediaType: hero.mediaType,
        dataBase64: bytes.toString('base64'),
        sha256: hero.sha256
      }
    } catch {
      return null
    }
  }

  /**
   * Authoritative main-process ride launch check for segments:
   * - In `demo` mode, requires all base open-pack domains (`scene`, `rider`, `skin`, `hud`)
   *   to pass verification AND requires `segmentId` + `contentHash` to match a verified
   *   open scene pack (blocks missing/corrupt packs or stale/unverified routes).
   * - In `official` mode, verifies any open-pack (`csp-synth-*` / non-world-bound) segment
   *   against the verified `currentSegments` set while leaving official 11-world / 21-binding
   *   segments unaffected.
   */
  validateSegmentLaunch(params: {
    readonly segmentId: string
    readonly contentHash: string
    readonly isOfficialWorldBound?: boolean
    readonly persistedSelections?: OpenPackSelectionState
  }): { ok: true } | { ok: false; code: string; message: string } {
    const verifiedSeg = this.currentSegments.find(s => s.id === params.segmentId)

    if (this.options.mode === 'demo') {
      const missingBaseDomains: PackType[] = []
      if (this.currentLoaded.scenes.listSegments().length === 0) missingBaseDomains.push('scene')
      if (this.currentLoaded.riders.list().length === 0) missingBaseDomains.push('rider')
      if (this.currentLoaded.themes.list().length === 0) missingBaseDomains.push('skin')
      if (this.currentLoaded.huds.list().length === 0) missingBaseDomains.push('hud')
      if (missingBaseDomains.length > 0) {
        return {
          ok: false,
          code: 'OPEN_PACK_LAUNCH_BLOCKED',
          message: `示范模式缺少基础安全资产包 (${missingBaseDomains.join(', ')})，已阻断发车`
        }
      }
      const selections = resolveAllPackSelections(this.currentLoaded, params.persistedSelections ?? {})
      const safety = evaluateRideStartSafety({
        mode: this.options.mode,
        loaded: this.currentLoaded,
        selectedSegment: verifiedSeg ?? null,
        requireSegment: true,
        activeHud: selections.hud
      })
      if (!safety.allowed) {
        return {
          ok: false,
          code: 'OPEN_PACK_LAUNCH_BLOCKED',
          message: safety.reasons.join('；')
        }
      }
      if (!verifiedSeg) {
        return {
          ok: false,
          code: 'OPEN_PACK_SEGMENT_UNVERIFIED',
          message: `赛段 ${params.segmentId} 未通过开放资产包宿主校验`
        }
      }
      if (verifiedSeg.contentHash !== params.contentHash) {
        return {
          ok: false,
          code: 'SEGMENT_CATALOG_CHANGED',
          message: `赛段 ${params.segmentId} 哈希与已校验开放资产包不一致`
        }
      }
      return { ok: true }
    }

    // Official mode: preserve all official world-bound segments (11 worlds / 21 bindings).
    if (params.isOfficialWorldBound) {
      return { ok: true }
    }

    // Non-world-bound / synthetic open-pack segments must be backed by verified open packs.
    if (!verifiedSeg) {
      return {
        ok: false,
        code: 'OPEN_PACK_SEGMENT_UNVERIFIED',
        message: `开放赛段 ${params.segmentId} 未通过宿主校验或已被移除`
      }
    }
    if (verifiedSeg.contentHash !== params.contentHash) {
      return {
        ok: false,
        code: 'SEGMENT_CATALOG_CHANGED',
        message: `开放赛段 ${params.segmentId} 哈希已变更`
      }
    }
    return { ok: true }
  }

  /**
   * Concurrency-safe, atomic reload:
   * - Serializes overlapping reload requests so state is never half-updated.
   * - Checks `canCommit()` BEFORE scanning AND right BEFORE atomic swap so starting
   *   or active rides freeze pack reloads completely.
   */
  async reload(options?: {
    readonly canCommit?: () => boolean
    readonly onCommit?: (next: {
      snapshot: OpenPacksHostSnapshot
      segments: readonly CatalogSegment[]
    }) => Promise<void> | void
  }): Promise<OpenPacksHostSnapshot> {
    const run = async (): Promise<OpenPacksHostSnapshot> => {
      if (options?.canCommit && !options.canCommit()) {
        throw new Error('OPEN_PACKS_FROZEN_DURING_ACTIVITY')
      }
      const next = await loadOpenPacksHost(this.options)
      if (options?.canCommit && !options.canCommit()) {
        throw new Error('OPEN_PACKS_FROZEN_DURING_ACTIVITY')
      }
      if (options?.onCommit) {
        await options.onCommit({
          snapshot: structuredClone(next.snapshot),
          segments: structuredClone([...next.demoSegments])
        })
      }
      if (options?.canCommit && !options.canCommit()) {
        throw new Error('OPEN_PACKS_FROZEN_DURING_ACTIVITY')
      }
      this.current = next.snapshot
      this.currentSegments = next.demoSegments
      this.currentLoaded = next.loaded
      return this.getSnapshot()
    }

    const nextPromise = this.reloadChain.then(run, run)
    this.reloadChain = nextPromise.catch(() => undefined)
    return nextPromise
  }
}
