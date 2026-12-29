#!/usr/bin/env node
/**
 * Build `librigsim_core.so` (arm64-v8a, 16 KB ELF page-aligned) and generate
 * Kotlin UniFFI bindings for the standalone Android RigSim app.
 *
 * Zero external npm dependencies — Node built-ins only.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)
const RIGSIM_DIR = resolve(__dirname, '..')
const REPO_ROOT = resolve(RIGSIM_DIR, '..', '..')
const MANIFEST_PATH = resolve(RIGSIM_DIR, 'Cargo.toml')
const ANDROID_DIR = resolve(RIGSIM_DIR, 'android')
const JNI_LIBS_DIR = resolve(ANDROID_DIR, 'app', 'src', 'main', 'jniLibs')
const KOTLIN_OUT_DIR = resolve(ANDROID_DIR, 'app', 'src', 'main', 'java')

const ABI = 'arm64-v8a'
const RUST_TRIPLE = 'aarch64-linux-android'
const ANDROID_PLATFORM = '29'
const DEFAULT_NDK_VERSION = '27.2.12479018'
const PAGE_SIZE_16K = 0x4000n
const LINK_16K_FLAG = '-C link-arg=-Wl,-z,max-page-size=16384'

function parseArgs(argv) {
  const opts = {
    profile: 'debug',
    skipBindgen: false,
    help: false,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '-h' || arg === '--help') {
      opts.help = true
    } else if (arg === '--skip-bindgen') {
      opts.skipBindgen = true
    } else if (arg === '--profile' || arg.startsWith('--profile=')) {
      const value = arg.includes('=') ? arg.slice('--profile='.length) : argv[++i]
      if (value !== 'debug' && value !== 'release') {
        throw new Error(`Invalid --profile value: ${value ?? '(missing)'} (expected debug or release)`)
      }
      opts.profile = value
    } else if (arg === '--release') {
      opts.profile = 'release'
    } else if (arg === '--debug') {
      opts.profile = 'debug'
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }
  return opts
}

function printHelp() {
  console.log(`Usage: node tools/rigsim/scripts/build-core-android.mjs [options]

Options:
  --profile <debug|release>   Cargo build profile (default: debug)
  --release                   Shorthand for --profile release
  --debug                     Shorthand for --profile debug
  --skip-bindgen              Skip Kotlin UniFFI binding generation
  -h, --help                  Show this help message
`)
}

function parseVersionTuple(ver) {
  const m = String(ver ?? '').trim().match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?/)
  if (!m) return null
  return m.slice(1).filter((p) => p !== undefined).map((p) => Number.parseInt(p, 10))
}

function compareVersionDesc(a, b) {
  const va = parseVersionTuple(a)
  const vb = parseVersionTuple(b)
  if (!va && !vb) return String(b).localeCompare(String(a))
  if (!va) return 1
  if (!vb) return -1
  const len = Math.max(va.length, vb.length)
  for (let i = 0; i < len; i += 1) {
    const diff = (vb[i] ?? 0) - (va[i] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}

function resolveAndroidSdk(env) {
  const candidates = [
    env.ANDROID_HOME,
    env.ANDROID_SDK_ROOT,
    '/opt/homebrew/share/android-commandlinetools',
    join(homedir(), 'Library', 'Android', 'sdk'),
    join(homedir(), 'Android', 'Sdk'),
    '/usr/local/share/android-commandlinetools',
  ].filter(Boolean)

  for (const dir of candidates) {
    if (!existsSync(dir)) continue
    if (
      existsSync(join(dir, 'platforms')) ||
      existsSync(join(dir, 'ndk')) ||
      existsSync(join(dir, 'build-tools'))
    ) {
      return dir
    }
  }
  throw new Error(
    `Android SDK not found. Checked: ${candidates.join(', ')}. Set ANDROID_HOME or ANDROID_SDK_ROOT.`,
  )
}

function resolveAndroidNdk(sdkRoot, env) {
  const envCandidates = [env.ANDROID_NDK_HOME, env.ANDROID_NDK_ROOT, env.NDK_HOME].filter(Boolean)
  for (const dir of envCandidates) {
    if (existsSync(dir)) return dir
  }

  const preferred = join(sdkRoot, 'ndk', DEFAULT_NDK_VERSION)
  if (existsSync(preferred)) return preferred

  const ndkBase = join(sdkRoot, 'ndk')
  if (existsSync(ndkBase)) {
    const versions = readdirSync(ndkBase)
      .filter((entry) => parseVersionTuple(entry) !== null)
      .sort(compareVersionDesc)
    if (versions.length > 0) {
      return join(ndkBase, versions[0])
    }
  }
  throw new Error(`Android NDK not found under ${ndkBase}. Set ANDROID_NDK_HOME or install NDK r27+.`)
}

function findLlvmReadelf(ndkRoot) {
  const prebuiltDir = join(ndkRoot, 'toolchains', 'llvm', 'prebuilt')
  if (!existsSync(prebuiltDir)) {
    throw new Error(`NDK LLVM prebuilt directory missing: ${prebuiltDir}`)
  }
  const exeSuffix = process.platform === 'win32' ? '.exe' : ''
  const hosts = readdirSync(prebuiltDir)
  for (const host of hosts) {
    const candidate = join(prebuiltDir, host, 'bin', `llvm-readelf${exeSuffix}`)
    if (existsSync(candidate)) {
      return candidate
    }
  }
  throw new Error(`llvm-readelf not found under ${prebuiltDir}`)
}

function prependCargoBin(env) {
  const nextEnv = { ...env }
  const cargoBin = join(homedir(), '.cargo', 'bin')
  if (existsSync(cargoBin)) {
    const pathKey = Object.keys(nextEnv).find((k) => k.toLowerCase() === 'path') ?? 'PATH'
    const current = nextEnv[pathKey] ?? ''
    const parts = current.split(delimiter).filter(Boolean)
    if (!parts.includes(cargoBin)) {
      nextEnv[pathKey] = current ? `${cargoBin}${delimiter}${current}` : cargoBin
    }
  }
  return nextEnv
}

function appendFlagOnce(existing, flag) {
  const trimmed = (existing ?? '').trim()
  if (!trimmed) return flag
  if (trimmed.includes(flag)) return trimmed
  return `${trimmed} ${flag}`
}

function runChecked(cmd, args, { cwd, env, label }) {
  console.log(`[build-core-android] ${label}: ${cmd} ${args.join(' ')}`)
  const res = spawnSync(cmd, args, { cwd, env, stdio: 'inherit' })
  if (res.error) throw res.error
  if (res.status !== 0) {
    throw new Error(`${label} failed with exit code ${res.status}`)
  }
}

function verify16KbAlignmentWithReadelf(readelfPath, soPath) {
  const res = spawnSync(readelfPath, ['-l', soPath], { encoding: 'utf8' })
  if (res.error) throw res.error
  if (res.status !== 0) {
    throw new Error(`llvm-readelf -l failed (${res.status}): ${res.stderr || res.stdout}`)
  }

  const lines = res.stdout.split(/\r?\n/)
  const loadAlignments = []
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed.startsWith('LOAD')) continue
    const tokens = trimmed.split(/\s+/)
    const alignToken = tokens[tokens.length - 1]
    if (!alignToken || !/^0x[0-9a-fA-F]+$/.test(alignToken)) {
      throw new Error(`Unable to parse PT_LOAD alignment from llvm-readelf line: ${line}`)
    }
    const alignValue = BigInt(alignToken)
    loadAlignments.push({ token: alignToken, value: alignValue, line: trimmed })
  }

  if (loadAlignments.length === 0) {
    throw new Error(`llvm-readelf found 0 PT_LOAD segments in ${soPath}`)
  }

  const violations = loadAlignments.filter(
    ({ value }) => value < PAGE_SIZE_16K || (value & (value - 1n)) !== 0n || value % PAGE_SIZE_16K !== 0n,
  )
  if (violations.length > 0) {
    throw new Error(
      `16 KB ELF alignment check FAILED for ${soPath}:\n` +
        violations.map((v) => `  - ${v.line} (p_align=${v.token})`).join('\n'),
    )
  }

  const uniqueAligns = [...new Set(loadAlignments.map((a) => a.token))].join(', ')
  console.log(
    `[build-core-android] PASS 16 KB ELF alignment via llvm-readelf (${loadAlignments.length} PT_LOAD segments, p_align=${uniqueAligns})`,
  )
}

function resolveHostCdylibName() {
  if (process.platform === 'darwin') return 'librigsim_core.dylib'
  if (process.platform === 'win32') return 'rigsim_core.dll'
  return 'librigsim_core.so'
}

function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.help) {
    printHelp()
    return
  }

  const baseEnv = prependCargoBin(process.env)
  const sdkRoot = resolveAndroidSdk(baseEnv)
  const ndkRoot = resolveAndroidNdk(sdkRoot, baseEnv)
  const readelfPath = findLlvmReadelf(ndkRoot)

  const ndkPropsPath = join(ndkRoot, 'source.properties')
  const ndkRevision = existsSync(ndkPropsPath)
    ? (readFileSync(ndkPropsPath, 'utf8').match(/Pkg\.Revision\s*=\s*(.+)/)?.[1]?.trim() ?? 'unknown')
    : 'unknown'

  console.log(`[build-core-android] SDK: ${sdkRoot}`)
  console.log(`[build-core-android] NDK: ${ndkRoot} (revision ${ndkRevision})`)
  console.log(`[build-core-android] Profile: ${opts.profile}, ABI: ${ABI} (${RUST_TRIPLE})`)

  mkdirSync(JNI_LIBS_DIR, { recursive: true })

  // Set target-specific RUSTFLAGS so proc-macros on the host (e.g. macOS ld64)
  // are never passed Linux LLD's `-Wl,-z,max-page-size=16384`.
  const androidEnv = {
    ...baseEnv,
    ANDROID_HOME: sdkRoot,
    ANDROID_SDK_ROOT: sdkRoot,
    ANDROID_NDK_HOME: ndkRoot,
    ANDROID_NDK_ROOT: ndkRoot,
    CARGO_TARGET_AARCH64_LINUX_ANDROID_RUSTFLAGS: appendFlagOnce(
      baseEnv.CARGO_TARGET_AARCH64_LINUX_ANDROID_RUSTFLAGS,
      LINK_16K_FLAG,
    ),
  }

  const ndkArgs = [
    'ndk',
    '-t',
    ABI,
    '--platform',
    ANDROID_PLATFORM,
    '-o',
    JNI_LIBS_DIR,
    'build',
    '--manifest-path',
    MANIFEST_PATH,
    '-p',
    'rigsim-core',
  ]
  if (opts.profile === 'release') {
    ndkArgs.push('--release')
  }

  runChecked('cargo', ndkArgs, {
    cwd: RIGSIM_DIR,
    env: androidEnv,
    label: 'Build Android arm64-v8a librigsim_core.so',
  })

  const destSoPath = join(JNI_LIBS_DIR, ABI, 'librigsim_core.so')
  if (!existsSync(destSoPath)) {
    throw new Error(`Expected librigsim_core.so not found at ${destSoPath}`)
  }
  const soSize = statSync(destSoPath).size
  if (soSize <= 0) {
    throw new Error(`Built librigsim_core.so is empty: ${destSoPath}`)
  }
  console.log(`[build-core-android] Built ${destSoPath} (${soSize} bytes)`)

  verify16KbAlignmentWithReadelf(readelfPath, destSoPath)

  if (!opts.skipBindgen) {
    // Always build the unstripped debug host cdylib for UniFFI metadata extraction
    // (release profile strips symbols).
    runChecked(
      'cargo',
      ['build', '--manifest-path', MANIFEST_PATH, '-p', 'rigsim-core'],
      {
        cwd: RIGSIM_DIR,
        env: baseEnv,
        label: 'Build host cdylib for UniFFI metadata',
      },
    )

    const hostLibPath = join(RIGSIM_DIR, 'target', 'debug', resolveHostCdylibName())
    if (!existsSync(hostLibPath)) {
      throw new Error(`Expected host library not found at ${hostLibPath}`)
    }

    mkdirSync(KOTLIN_OUT_DIR, { recursive: true })
    runChecked(
      'cargo',
      [
        'run',
        '--manifest-path',
        MANIFEST_PATH,
        '-p',
        'rigsim-core',
        '--features',
        'bindgen-cli',
        '--bin',
        'uniffi-bindgen',
        '--',
        'generate',
        '--library',
        hostLibPath,
        '--language',
        'kotlin',
        '--out-dir',
        KOTLIN_OUT_DIR,
        '--no-format',
      ],
      {
        cwd: RIGSIM_DIR,
        env: baseEnv,
        label: 'Generate Kotlin UniFFI bindings',
      },
    )

    const generatedKt = join(KOTLIN_OUT_DIR, 'uniffi', 'rigsim_core', 'rigsim_core.kt')
    if (!existsSync(generatedKt)) {
      throw new Error(`Expected generated Kotlin binding not found at ${generatedKt}`)
    }
    console.log(`[build-core-android] Generated Kotlin bindings: ${generatedKt}`)
  }

  console.log(`[build-core-android] Done (repo=${REPO_ROOT})`)
}

try {
  main()
} catch (err) {
  console.error(`[build-core-android] ERROR: ${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
}
