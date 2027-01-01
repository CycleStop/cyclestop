import { execFileSync } from 'node:child_process'
import { realpathSync, cpSync, symlinkSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, relative, sep, dirname, join, normalize, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Plugin } from 'vite'
import type { CycleStopPackMode, OpenPackIndexEntry, OpenPacksIndex } from './src/open-packs'

export const OPEN_PACKS_VIRTUAL_ID = 'virtual:cyclestop-open-packs'
const OPEN_PACKS_RESOLVED_ID = `\0${OPEN_PACKS_VIRTUAL_ID}`
const DEMO_EMPTY_CSS_ID = '\0cyclestop-demo-empty.css'

const DESKTOP_DIR = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(DESKTOP_DIR, '../..')

export function verifiedOverlay(packMode: CycleStopPackMode): string | undefined {
  if (packMode !== 'official') return
  const python = process.env.CYCLESTOP_PYTHON || (process.platform === 'win32' ? 'python' : 'python3.12')
  const path = execFileSync(python, ['-B', join(REPO_ROOT, 'tools/verify-overlay.py')], {
    encoding: 'utf8'
  }).trimEnd()
  if (!path || !isAbsolute(path)) throw new Error('Official build requires a verified distribution')
  return path
}

export function desktopIdentity(packMode: CycleStopPackMode): unknown {
  const root = verifiedOverlay(packMode)
  if (!root) return null
  const path = join(root, 'desktop/identity.json')
  return JSON.parse(readFileSync(path, 'utf8'))
}

// Only the verified build tree supplies executable modules. Community packs are data.
function stageGraphics(root: string) {
  const graphics = join(root, 'graphics')
  const source = join(root, 'files/apps/desktop')
  type Links = Record<string, string>
  const { entries, shared }: { entries: Links; shared: Links } = JSON.parse(readFileSync(join(graphics, 'entries.json'), 'utf8'))
  const inventory: { path: string }[] = JSON.parse(readFileSync(join(root, 'inventory.json'), 'utf8'))
  for (const { path } of inventory) {
    const relativeFile = path.replace(/^overlay\/files\/apps\/desktop\//, '')
    if (/^(resources\/(worlds|segments)|src\/renderer\/src\/(assets|activity))\//.test(relativeFile) &&
        !existsSync(join(source, relativeFile))) {
      throw new Error('Missing graphics resource: ' + relativeFile)
    }
  }
  const stage = mkdtempSync(join(realpathSync(tmpdir()), 'cyclestop-graphics-'))
  const dispose = () => rmSync(stage, { recursive: true, force: true })
  process.once('exit', dispose)
  for (const dir of ['src/renderer/src/activity', 'src/renderer/src/assets', 'src/mobile-3d/worldCatalog.ts', 'resources/worlds']) {
    cpSync(join(source, dir), join(stage, dir), { recursive: true, filter: path => !path.endsWith('.test.ts') })
  }
  cpSync(join(graphics, 'src'), join(stage, 'src'), { recursive: true })
  symlinkSync(join(DESKTOP_DIR, 'node_modules'), join(stage, 'node_modules'), 'junction')
  const aliases = new Map<string, string>()
  for (const [from, to] of Object.entries(entries)) {
    const target = resolve(stage, to)
    if (!resolve(DESKTOP_DIR, from).startsWith(DESKTOP_DIR + sep) ||
        !target.startsWith(stage + sep) || !existsSync(target) || !existsSync(resolve(DESKTOP_DIR, from))) {
      throw new Error('Invalid graphics entry: ' + from)
    }
    aliases.set(toPosix(resolve(DESKTOP_DIR, from)), target)
  }
  for (const [from, to] of Object.entries(shared)) {
    const target = resolve(DESKTOP_DIR, to)
    if (!resolve(DESKTOP_DIR, from).startsWith(DESKTOP_DIR + sep) ||
        !target.startsWith(DESKTOP_DIR + sep) || !existsSync(target)) {
      throw new Error('Invalid shared graphics entry: ' + from)
    }
    aliases.set(toPosix(resolve(DESKTOP_DIR, from)), target)
  }
  return (id: string, importer?: string) => {
    const clean = stripQuery(id)
    const actual = isAbsolute(clean) ? clean :
      importer && !importer.startsWith('\0') && clean.startsWith('.') ? resolve(dirname(stripQuery(importer)), clean) : null
    if (!actual) return null
    const staged = actual.startsWith(stage + sep)
    const shared = staged ? resolve(DESKTOP_DIR, relative(stage, actual)) : actual
    const target = aliases.get(toPosix(shared)) ?? aliases.get(toPosix(shared) + '.ts')
    if (target) return target + id.slice(clean.length)
    // Resolve shared imports back to the same module instances as the host.
    if (staged && !existsSync(actual) && !existsSync(actual + '.ts') && existsSync(shared + '.ts')) {
      return shared + '.ts' + id.slice(clean.length)
    }
    return null
  }
}

export interface OpenPacksPluginOptions {
  /** Pack mode in public builds defaults to 'demo' without requiring environment variables. */
  packMode?: CycleStopPackMode
  target?: 'main' | 'renderer' | 'mobile'
  repoRoot?: string
  demoPacksRoot?: string
  prebuiltOutDir?: string
  prepareScriptPath?: string
  pythonExecutable?: string
}

export function resolvePackMode(explicit?: string | null): CycleStopPackMode {
  const raw = (explicit ?? process.env.CYCLESTOP_PACK_MODE ?? 'demo').trim().toLowerCase()
  const hasMount = process.env.CYCLESTOP_OFFICIAL_OVERLAY_DIR !== undefined ||
    process.env.CYCLESTOP_OFFICIAL_OVERLAY_SHA256 !== undefined
  if (raw !== 'official' && (raw !== 'demo' || hasMount)) {
    throw new Error('Conflicting distribution inputs or unsupported pack mode')
  }
  return raw
}

const FORBIDDEN_DEMO_MEDIA_EXT_RE = /\.(glb|gltf|hdr|ktx2|webp|png|jpe?g|mp4|webm|woff2?|ttf|otf)$/i

function toPosix(filePath: string): string {
  return normalize(filePath).replace(/\\/g, '/')
}

function stripQuery(id: string): string {
  const q = id.indexOf('?')
  return q === -1 ? id : id.slice(0, q)
}

function enrichOutDirIndex(outDir: string): OpenPacksIndex {
  const indexPath = join(outDir, 'index.json')
  if (!existsSync(indexPath)) {
    throw new Error(`[open-packs] Missing index.json in generated output: ${indexPath}`)
  }
  const rawIndex = JSON.parse(readFileSync(indexPath, 'utf8')) as {
    schemaVersion?: string
    packs?: OpenPackIndexEntry[]
  }
  if (!rawIndex || !Array.isArray(rawIndex.packs)) {
    throw new Error(`[open-packs] Invalid index.json format in ${indexPath}`)
  }

  const enrichedPacks: OpenPackIndexEntry[] = rawIndex.packs.map(pack => {
    const manifestType = pack.manifest?.type
    if (manifestType === 'scene' && typeof pack.segmentId === 'string' && pack.segmentId.length > 0) {
      const segPath = join(outDir, 'segments', `${pack.segmentId}.json`)
      if (!existsSync(segPath)) {
        throw new Error(
          `[open-packs] Scene pack ${pack.path} references missing segment file: segments/${pack.segmentId}.json`
        )
      }
      const segment = JSON.parse(readFileSync(segPath, 'utf8'))
      return { ...pack, segment }
    }
    return pack
  })

  const noticesCandidates = [
    join(outDir, 'THIRD_PARTY_NOTICES.generated.txt'),
    join(outDir, 'open-packs', 'THIRD_PARTY_NOTICES.generated.txt')
  ]
  let thirdPartyNotices: string | undefined
  for (const candidate of noticesCandidates) {
    if (existsSync(candidate)) {
      thirdPartyNotices = readFileSync(candidate, 'utf8')
      break
    }
  }

  const attributionCandidates = [
    join(outDir, 'PACK_ATTRIBUTIONS.generated.txt'),
    join(outDir, 'open-packs', 'PACK_ATTRIBUTIONS.generated.txt')
  ]
  let packAttributions: string | undefined
  for (const candidate of attributionCandidates) {
    if (existsSync(candidate)) {
      packAttributions = readFileSync(candidate, 'utf8')
      break
    }
  }

  return {
    schemaVersion: rawIndex.schemaVersion ?? '0.1.0',
    packs: enrichedPacks,
    ...(thirdPartyNotices !== undefined ? { thirdPartyNotices } : {}),
    ...(packAttributions !== undefined ? { packAttributions } : {})
  }
}

function runPrepareDemoPacksScript(
  scriptPath: string,
  demoRoot: string,
  repoRoot: string,
  pythonExecutable?: string
): OpenPacksIndex {
  const tempOut = mkdtempSync(join(tmpdir(), 'cyclestop-open-packs-'))
  try {
    const candidates = pythonExecutable
      ? [pythonExecutable]
      : [process.env.CYCLESTOP_PYTHON, 'python3.12', process.platform === 'win32' ? 'python' : 'python3'].filter((x): x is string => Boolean(x))

    let lastError: unknown
    let executed = false
    for (const py of candidates) {
      try {
        execFileSync(py, [scriptPath, '--out', tempOut, '--root', demoRoot], {
          cwd: repoRoot,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe']
        })
        executed = true
        break
      } catch (err) {
        lastError = err
        const code = (err as NodeJS.ErrnoException | undefined)?.code
        if (code !== 'ENOENT') {
          const stderr = (err as { stderr?: string }).stderr
          throw new Error(
            `[open-packs] prepare_demo_packs.py failed (${py}): ${stderr?.trim() || String(err)}`
          )
        }
      }
    }
    if (!executed) {
      throw new Error(`[open-packs] Unable to execute python3.12 for prepare_demo_packs.py: ${String(lastError)}`)
    }
    return enrichOutDirIndex(tempOut)
  } finally {
    rmSync(tempOut, { recursive: true, force: true })
  }
}

export function loadOpenPacksIndex(options: OpenPacksPluginOptions = {}): OpenPacksIndex {
  const packMode = resolvePackMode(options.packMode)
  const repoRoot = options.repoRoot ? resolve(options.repoRoot) : REPO_ROOT
  const prebuiltOutDir = options.prebuiltOutDir ?? process.env.CYCLESTOP_OPEN_PACKS_OUT_DIR
  if (prebuiltOutDir && prebuiltOutDir.trim()) {
    return enrichOutDirIndex(resolve(prebuiltOutDir.trim()))
  }

  if (packMode === 'official') {
    return {
      schemaVersion: '0.1.0',
      packs: []
    }
  }

  const scriptPath = options.prepareScriptPath
    ? resolve(options.prepareScriptPath)
    : resolve(repoRoot, 'scripts/prepare_demo_packs.py')
  const demoRoot = options.demoPacksRoot
    ? resolve(options.demoPacksRoot)
    : process.env.CYCLESTOP_DEMO_PACKS_ROOT?.trim()
      ? resolve(process.env.CYCLESTOP_DEMO_PACKS_ROOT.trim())
      : resolve(repoRoot, 'content/demo')

  const hasScript = existsSync(scriptPath)
  const hasRoot = existsSync(demoRoot)

  if (hasScript && hasRoot) {
    return runPrepareDemoPacksScript(scriptPath, demoRoot, repoRoot, options.pythonExecutable)
  }

  if (packMode === 'demo') {
    const missing: string[] = []
    if (!hasScript) missing.push(`script (${scriptPath})`)
    if (!hasRoot) missing.push(`demo root (${demoRoot})`)
    throw new Error(
      `[open-packs] Demo mode requires prepare_demo_packs.py and content/demo; missing: ${missing.join(', ')}`
    )
  }

  return {
    schemaVersion: '0.1.0',
    packs: []
  }
}

export default function openPacksPlugin(options: OpenPacksPluginOptions = {}): Plugin {
  const packMode = resolvePackMode(options.packMode)
  const root = verifiedOverlay(packMode)
  const graphics = root ? stageGraphics(root) : undefined
  const mobile = options.target === 'mobile'
  const defines = root && mobile
    ? JSON.parse(readFileSync(join(root, 'graphics/mobile-defines.json'), 'utf8'))
    : {}
  const fonts = resolve(process.env.CYCLESTOP_FONT_MODULES_DIR || join(DESKTOP_DIR, 'node_modules'), '@fontsource')
  if (root && !mobile && options.target !== 'main') {
    const css = readFileSync(join(root, 'graphics/src/renderer/src/styles/fonts.css'), 'utf8')
    for (const [, file] of css.matchAll(/url\(@fontsource\/([^)]+)\)/g)) {
      if (!existsSync(join(fonts, file))) throw new Error('Missing distribution font: ' + file)
    }
  }
  let cachedIndex: OpenPacksIndex | null = null

  return {
    name: 'cyclestop-open-packs',
    enforce: 'pre',

    config() {
      return {
        ...(graphics && !mobile ? { resolve: { alias: { '@fontsource': toPosix(fonts) } } } : {}),
        assetsInclude: graphics ? ['**/*.glb', '**/*.hdr', '**/*.ktx2'] : [],
        define: {
          ...defines,
          'import.meta.env.CYCLESTOP_PACK_MODE': JSON.stringify(packMode)
        }
      }
    },

    buildStart() {
      cachedIndex = null
    },

    resolveId(id, importer) {
      if (id === OPEN_PACKS_VIRTUAL_ID) {
        return OPEN_PACKS_RESOLVED_ID
      }

      if (graphics) {
        return graphics(id, importer)
      }

      const cleanId = stripQuery(id)
      if (
        cleanId.endsWith('/styles/fonts.css') ||
        cleanId === './styles/fonts.css' ||
        cleanId === '../styles/fonts.css'
      ) {
        return DEMO_EMPTY_CSS_ID
      }

      if (importer && (cleanId.startsWith('./') || cleanId.startsWith('../'))) {
        const importerPath = stripQuery(importer)
        if (!importerPath.startsWith('\0')) {
          const candidate = toPosix(resolve(dirname(importerPath), cleanId))
          if (FORBIDDEN_DEMO_MEDIA_EXT_RE.test(candidate)) {
            throw new Error(
              `[open-packs] Demo build blocked static media/font asset import "${id}" from "${importer}"`
            )
          }
        }
      }

      if (cleanId.startsWith('/')) {
        const candidate = toPosix(cleanId)
        if (FORBIDDEN_DEMO_MEDIA_EXT_RE.test(candidate)) {
          throw new Error(
            `[open-packs] Demo build blocked static media/font asset import "${id}" from "${importer ?? '<entry>'}"`
          )
        }
      }

      return null
    },

    load(id) {
      if (id === OPEN_PACKS_RESOLVED_ID) {
        cachedIndex ??= loadOpenPacksIndex({ ...options, packMode })
        return `export default ${JSON.stringify(cachedIndex)};\n`
      }
      if (id === DEMO_EMPTY_CSS_ID) {
        return '/* CycleStop public demo mode: system fonts only */\n'
      }
      return null
    },

    generateBundle(_outputOptions, bundle) {
      if (packMode !== 'demo') return
      const violations: string[] = []
      for (const [fileName] of Object.entries(bundle)) {
        if (FORBIDDEN_DEMO_MEDIA_EXT_RE.test(fileName)) {
          violations.push(`forbidden media/font asset emitted: ${fileName}`)
        }
      }
      if (violations.length > 0) {
        throw new Error(`[open-packs] Demo bundle isolation check failed:\n- ${violations.join('\n- ')}`)
      }
    }
  }
}
