import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Plugin } from 'vite'
import type { CycleStopPackMode } from './src/open-packs'

const DESKTOP_DIR = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(DESKTOP_DIR, '../..')

export interface StageOpenPacksOptions {
  readonly packMode: CycleStopPackMode
  readonly outOpenPacksDir?: string
  readonly repoRoot?: string
  readonly demoPacksRoot?: string
  readonly prebuiltOutDir?: string
  readonly prepareScriptPath?: string
  readonly pythonExecutable?: string
}

export interface StagedOpenPacksResult {
  readonly outOpenPacksDir: string
  readonly staged: boolean
}

const DIGEST_RE = /^sha256:[0-9a-f]{64}$/

export function resolveBuildTimeTrustedOfficialDigests(
  packMode: CycleStopPackMode,
  env: NodeJS.ProcessEnv = process.env
): string[] {
  if (packMode !== 'official') return []
  const raw = env.CYCLESTOP_TRUSTED_OFFICIAL_DIGESTS?.trim()
  if (!raw) return []
  let candidates: string[]
  if (raw.startsWith('[')) {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed) || !parsed.every(x => typeof x === 'string')) {
      throw new Error('[open-packs-staging] CYCLESTOP_TRUSTED_OFFICIAL_DIGESTS JSON must be a string[]')
    }
    candidates = parsed
  } else {
    candidates = raw.split(',').map(s => s.trim()).filter(Boolean)
  }
  const unique = new Set<string>()
  for (const item of candidates) {
    if (!DIGEST_RE.test(item)) {
      throw new Error(`[open-packs-staging] Invalid trusted official digest format: ${item}`)
    }
    unique.add(item)
  }
  return [...unique].sort()
}

function runPrepareDemoPacksToDir(params: {
  scriptPath: string
  demoRoot: string
  repoRoot: string
  targetDir: string
  pythonExecutable?: string
}): void {
  const candidates = params.pythonExecutable
    ? [params.pythonExecutable]
    : [process.env.CYCLESTOP_PYTHON, 'python3.12', process.platform === 'win32' ? 'python' : 'python3'].filter((x): x is string => Boolean(x))

  let lastError: unknown
  for (const py of candidates) {
    try {
      execFileSync(py, [params.scriptPath, '--out', params.targetDir, '--root', params.demoRoot], {
        cwd: params.repoRoot,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe']
      })
      return
    } catch (err) {
      lastError = err
      const code = (err as NodeJS.ErrnoException | undefined)?.code
      if (code !== 'ENOENT') {
        const stderr = (err as { stderr?: string }).stderr
        throw new Error(
          `[open-packs-staging] prepare_demo_packs.py failed (${py}): ${stderr?.trim() || String(err)}`
        )
      }
    }
  }
  throw new Error(
    `[open-packs-staging] Unable to execute python3.12 for prepare_demo_packs.py: ${String(lastError)}`
  )
}

function assertStagedLayoutComplete(stagedDir: string, packMode: CycleStopPackMode): void {
  const required = ['index.json', 'THIRD_PARTY_NOTICES.generated.txt', 'packs', 'segments']
  const missing = required.filter(rel => !existsSync(join(stagedDir, rel)))
  if (missing.length > 0 && packMode === 'demo') {
    throw new Error(
      `[open-packs-staging] Staged demo open-packs directory is missing required entries: ${missing.join(', ')}`
    )
  }
}

export function stageOpenPacksToOut(options: StageOpenPacksOptions): StagedOpenPacksResult {
  const outOpenPacksDir = options.outOpenPacksDir
    ? resolve(options.outOpenPacksDir)
    : resolve(DESKTOP_DIR, 'out/open-packs')
  const repoRoot = options.repoRoot ? resolve(options.repoRoot) : REPO_ROOT
  const parentDir = dirname(outOpenPacksDir)
  mkdirSync(parentDir, { recursive: true })

  const prebuiltOutDir = options.prebuiltOutDir ?? process.env.CYCLESTOP_OPEN_PACKS_OUT_DIR?.trim()
  const scriptPath = options.prepareScriptPath
    ? resolve(options.prepareScriptPath)
    : resolve(repoRoot, 'scripts/prepare_demo_packs.py')
  const demoRoot = options.demoPacksRoot
    ? resolve(options.demoPacksRoot)
    : process.env.CYCLESTOP_DEMO_PACKS_ROOT?.trim()
      ? resolve(process.env.CYCLESTOP_DEMO_PACKS_ROOT.trim())
      : resolve(repoRoot, 'content/demo')

  const stagingDir = mkdtempSync(join(parentDir, '.open-packs-staging-'))
  try {
    if (prebuiltOutDir) {
      const resolvedPrebuilt = resolve(prebuiltOutDir)
      if (!existsSync(resolvedPrebuilt)) {
        throw new Error(`[open-packs-staging] prebuiltOutDir does not exist: ${resolvedPrebuilt}`)
      }
      cpSync(resolvedPrebuilt, stagingDir, { recursive: true, dereference: false })
    } else if (options.packMode === 'official') {
      // Official builds never ship community demo synthetic climbs (`csp-synth-*`).
      // Stage only an empty open-packs index and official third-party notices/licenses.
      writeFileSync(
        join(stagingDir, 'index.json'),
        JSON.stringify({ schemaVersion: '0.1.0', packs: [] }, null, 2) + '\n',
        'utf8'
      )
      const rootNotices = join(repoRoot, 'THIRD_PARTY_NOTICES.generated.txt')
      if (existsSync(rootNotices)) {
        cpSync(rootNotices, join(stagingDir, 'THIRD_PARTY_NOTICES.generated.txt'), { dereference: true })
      }
    } else if (existsSync(scriptPath) && existsSync(demoRoot)) {
      runPrepareDemoPacksToDir({
        scriptPath,
        demoRoot,
        repoRoot,
        targetDir: stagingDir,
        pythonExecutable: options.pythonExecutable
      })
    } else if (options.packMode === 'demo') {
      throw new Error(
        `[open-packs-staging] Demo mode requires prepare_demo_packs.py (${scriptPath}) and content/demo (${demoRoot})`
      )
    } else {
      rmSync(outOpenPacksDir, { recursive: true, force: true })
      return { outOpenPacksDir, staged: false }
    }

    assertStagedLayoutComplete(stagingDir, options.packMode)

    const licensesDir = join(stagingDir, 'licenses')
    mkdirSync(licensesDir, { recursive: true })
    const licenseCopies: Array<[string, string]> = [
      [join(repoRoot, 'LICENSE'), join(licensesDir, 'LICENSE')],
      [join(repoRoot, 'NOTICE'), join(licensesDir, 'NOTICE')],
      [join(stagingDir, 'THIRD_PARTY_NOTICES.generated.txt'), join(licensesDir, 'THIRD_PARTY_NOTICES.generated.txt')],
      [join(DESKTOP_DIR, 'node_modules/electron/dist/LICENSE'), join(licensesDir, 'LICENSE.electron.txt')],
      [join(DESKTOP_DIR, 'node_modules/electron/dist/LICENSES.chromium.html'), join(licensesDir, 'LICENSES.chromium.html')]
    ]
    for (const [srcPath, dstPath] of licenseCopies) {
      if (existsSync(srcPath)) {
        cpSync(srcPath, dstPath, { dereference: true })
      }
    }

    rmSync(outOpenPacksDir, { recursive: true, force: true })
    cpSync(stagingDir, outOpenPacksDir, { recursive: true, dereference: false })
    return { outOpenPacksDir, staged: true }
  } finally {
    rmSync(stagingDir, { recursive: true, force: true })
  }
}

export function openPacksStagingPlugin(
  options: StageOpenPacksOptions & { readonly alreadyStagedInProcess?: boolean }
): Plugin {
  let stagedOnce = Boolean(options.alreadyStagedInProcess)
  return {
    name: 'cyclestop-open-packs-staging',
    buildStart() {
      if (stagedOnce) {
        stagedOnce = false
        return
      }
      stageOpenPacksToOut(options)
    }
  }
}
