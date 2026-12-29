#!/usr/bin/env node
/**
 * Android (and future mobile) native Rust builder, 16 KB ELF page-alignment
 * verifier, UniFFI Kotlin binding generator, and `zipalign -c -P 16` APK gate
 * for CycleStop (`WP-M0-01`).
 *
 * Zero external npm dependencies — Node 24 built-ins only.
 */
import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)
export const REPO_ROOT = resolve(__dirname, '..')
export const NATIVE_DIR = resolve(REPO_ROOT, 'native')
export const MANIFEST_PATH = resolve(NATIVE_DIR, 'Cargo.toml')
export const CYCLEKIT_MOBILE_DIR = resolve(NATIVE_DIR, 'cyclekit-mobile')
export const CYCLEKIT_MOBILE_MANIFEST = resolve(CYCLEKIT_MOBILE_DIR, 'Cargo.toml')
export const CYCLEKIT_MOBILE_UNIFFI_TOML = resolve(CYCLEKIT_MOBILE_DIR, 'uniffi.toml')
export const DEFAULT_ANDROID_DIR = resolve(REPO_ROOT, 'apps', 'android')

export const PAGE_SIZE_16K = 16384
export const REQUIRED_NDK_MIN_MAJOR = 27
export const DEFAULT_ANDROID_PLATFORM = 29
export const REQUIRED_16K_LINK_FLAG = '-C link-arg=-Wl,-z,max-page-size=16384'

export const ABI_TO_TARGET = {
  'arm64-v8a': {
    abi: 'arm64-v8a',
    rustTriple: 'aarch64-linux-android',
    rustflagsEnvKey: 'CARGO_TARGET_AARCH64_LINUX_ANDROID_RUSTFLAGS',
    elfMachine: 183, // EM_AARCH64
    libName: 'libcyclekit_mobile.so',
  },
  x86_64: {
    abi: 'x86_64',
    rustTriple: 'x86_64-linux-android',
    rustflagsEnvKey: 'CARGO_TARGET_X86_64_LINUX_ANDROID_RUSTFLAGS',
    elfMachine: 62, // EM_X86_64
    libName: 'libcyclekit_mobile.so',
  },
}

const ELF_MAGIC = [0x7f, 0x45, 0x4c, 0x46]
const ELFCLASS64 = 2
const ELFDATA2LSB = 1
const ELFDATA2MSB = 2
const PT_LOAD = 1
const MIN_ELF64_EHDR_SIZE = 64
const MIN_ELF64_PHDR_SIZE = 56

export function printHelp() {
  console.log(`Usage: node scripts/build-mobile-native.mjs [options]

Options:
  --profile <debug|release>   Cargo build profile (default: debug)
  --abi <arm64-v8a|x86_64>    Android ABI to build (default: arm64-v8a)
  --locked                    Pass --locked to cargo / cargo-ndk commands
  --check-env                 Check local Android/Rust toolchain readiness and exit
  --skip-bindgen              Skip UniFFI Kotlin binding generation
  --verify-elf <so-path>      Verify ELF64 PT_LOAD 16 KB page alignment on an existing .so and exit
  --apk <path>                Verify an APK with \`zipalign -c -P 16 4 <apk>\` and exit
  --android-dir <path>        Android project root (default: apps/android)
  -h, --help                  Show this help message
`)
}

export function parseArgs(argv, { cwd = process.cwd(), defaultAndroidDir = DEFAULT_ANDROID_DIR } = {}) {
  const opts = {
    profile: 'debug',
    abi: 'arm64-v8a',
    locked: false,
    checkEnv: false,
    skipBindgen: false,
    verifyElf: null,
    apk: null,
    androidDir: defaultAndroidDir,
    help: false,
  }

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '-h' || arg === '--help') {
      opts.help = true
    } else if (arg === '--locked') {
      opts.locked = true
    } else if (arg === '--check-env') {
      opts.checkEnv = true
    } else if (arg === '--skip-bindgen') {
      opts.skipBindgen = true
    } else if (arg === '--profile' || arg.startsWith('--profile=')) {
      const value = arg.includes('=') ? arg.slice('--profile='.length) : argv[++i]
      if (value !== 'debug' && value !== 'release') {
        throw new Error(
          `Invalid --profile value: ${value ?? '(missing)'} (expected debug or release)`,
        )
      }
      opts.profile = value
    } else if (arg === '--abi' || arg.startsWith('--abi=')) {
      const value = arg.includes('=') ? arg.slice('--abi='.length) : argv[++i]
      if (!value || !Object.prototype.hasOwnProperty.call(ABI_TO_TARGET, value)) {
        throw new Error(
          `Unsupported --abi value: ${value ?? '(missing)'} (supported: ${Object.keys(ABI_TO_TARGET).join(', ')})`,
        )
      }
      opts.abi = value
    } else if (arg === '--verify-elf' || arg.startsWith('--verify-elf=')) {
      const value = arg.includes('=') ? arg.slice('--verify-elf='.length) : argv[++i]
      if (!value) {
        throw new Error('Missing value for --verify-elf')
      }
      opts.verifyElf = resolve(cwd, value)
    } else if (arg === '--apk' || arg.startsWith('--apk=')) {
      const value = arg.includes('=') ? arg.slice('--apk='.length) : argv[++i]
      if (!value) {
        throw new Error('Missing value for --apk')
      }
      opts.apk = resolve(cwd, value)
    } else if (arg === '--android-dir' || arg.startsWith('--android-dir=')) {
      const value = arg.includes('=') ? arg.slice('--android-dir='.length) : argv[++i]
      if (!value) {
        throw new Error('Missing value for --android-dir')
      }
      opts.androidDir = resolve(cwd, value)
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`)
    }
  }

  return opts
}

/**
 * Parse a dotted version string like "27.2.12479018" or "35.0.0" into numeric parts.
 */
export function parseVersionTuple(versionStr) {
  if (typeof versionStr !== 'string') return null
  const match = versionStr.trim().match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:\.(\d+))?/)
  if (!match) return null
  return match
    .slice(1)
    .filter((part) => part !== undefined)
    .map((part) => Number.parseInt(part, 10))
}

export function compareVersionDesc(a, b) {
  const va = parseVersionTuple(a)
  const vb = parseVersionTuple(b)
  if (!va && !vb) return String(b).localeCompare(String(a))
  if (!va) return 1
  if (!vb) return -1
  const len = Math.max(va.length, vb.length)
  for (let i = 0; i < len; i += 1) {
    const da = va[i] ?? 0
    const db = vb[i] ?? 0
    if (da !== db) return db - da
  }
  return 0
}

function safeReaddir(dirPath, fsDeps) {
  try {
    return fsDeps.readdirSync(dirPath)
  } catch {
    return []
  }
}

function readNdkRevisionFromProperties(ndkDir, fsDeps) {
  const propsPath = join(ndkDir, 'source.properties')
  if (!fsDeps.existsSync(propsPath)) return null
  try {
    const content = fsDeps.readFileSync(propsPath, 'utf8')
    const match = content.match(/^\s*Pkg\.Revision\s*=\s*(.+)\s*$/m)
    return match ? match[1].trim() : null
  } catch {
    return null
  }
}

function findExecutableOnPath(binName, env, fsDeps, platform = process.platform) {
  const pathKey = Object.keys(env).find((key) => key.toLowerCase() === 'path') ?? 'PATH'
  const rawPath = env[pathKey] ?? ''
  const sep = platform === 'win32' ? ';' : ':'
  const suffix = platform === 'win32' ? '.exe' : ''
  const candidates = suffix ? [`${binName}${suffix}`, binName] : [binName]
  for (const dir of rawPath.split(sep)) {
    if (!dir) continue
    for (const candidate of candidates) {
      const full = join(dir, candidate)
      if (fsDeps.existsSync(full)) return full
    }
  }
  return null
}

/**
 * Discover Android SDK, NDK (r27+), build-tools (`zipalign`), `adb`, and `sdkmanager`.
 * Accepts optional `deps` for deterministic unit testing.
 */
export function detectAndroidToolchain(options = {}) {
  const env = options.env ?? process.env
  const home = options.homeDir ?? homedir()
  const platform = options.platform ?? process.platform
  const fsDeps = {
    existsSync: options.existsSync ?? existsSync,
    readdirSync: options.readdirSync ?? readdirSync,
    readFileSync: options.readFileSync ?? readFileSync,
  }
  const exeSuffix = platform === 'win32' ? '.exe' : ''

  // 1. SDK root candidates
  const sdkCandidates = [
    env.ANDROID_HOME,
    env.ANDROID_SDK_ROOT,
    join(home, 'Library', 'Android', 'sdk'),
    '/opt/homebrew/share/android-commandlinetools',
    '/usr/local/share/android-commandlinetools',
    join(home, 'Android', 'Sdk'),
  ].filter((candidate, idx, arr) => Boolean(candidate) && arr.indexOf(candidate) === idx)

  let sdkRoot = null
  for (const candidate of sdkCandidates) {
    if (!fsDeps.existsSync(candidate)) continue
    const looksLikeSdk =
      fsDeps.existsSync(join(candidate, 'platforms')) ||
      fsDeps.existsSync(join(candidate, 'platform-tools')) ||
      fsDeps.existsSync(join(candidate, 'build-tools')) ||
      fsDeps.existsSync(join(candidate, 'ndk')) ||
      fsDeps.existsSync(join(candidate, 'cmdline-tools'))
    if (looksLikeSdk) {
      sdkRoot = candidate
      break
    }
  }
  if (!sdkRoot) {
    sdkRoot = sdkCandidates.find((candidate) => fsDeps.existsSync(candidate)) ?? null
  }

  // 2. NDK root candidates
  const ndkEnvCandidates = [env.ANDROID_NDK_HOME, env.ANDROID_NDK_ROOT, env.NDK_HOME].filter(
    Boolean,
  )
  let ndkRoot = null
  let ndkVersion = null

  for (const candidate of ndkEnvCandidates) {
    if (fsDeps.existsSync(candidate)) {
      ndkRoot = candidate
      ndkVersion =
        readNdkRevisionFromProperties(candidate, fsDeps) ??
        candidate.split(/[\\/]/).filter(Boolean).pop() ??
        null
      break
    }
  }

  if (!ndkRoot && sdkRoot) {
    const ndkBase = join(sdkRoot, 'ndk')
    if (fsDeps.existsSync(ndkBase)) {
      const versions = safeReaddir(ndkBase, fsDeps)
        .filter((entry) => parseVersionTuple(entry) !== null)
        .sort(compareVersionDesc)
      if (versions.length > 0) {
        ndkVersion = versions[0]
        ndkRoot = join(ndkBase, ndkVersion)
        const propVersion = readNdkRevisionFromProperties(ndkRoot, fsDeps)
        if (propVersion) ndkVersion = propVersion
      }
    }
    if (!ndkRoot) {
      const legacyBundle = join(sdkRoot, 'ndk-bundle')
      if (fsDeps.existsSync(legacyBundle)) {
        ndkRoot = legacyBundle
        ndkVersion = readNdkRevisionFromProperties(legacyBundle, fsDeps)
      }
    }
  }

  const ndkVersionTuple = parseVersionTuple(ndkVersion)
  const ndkMajor = ndkVersionTuple ? ndkVersionTuple[0] : null
  const ndkMeetsR27 = ndkMajor !== null && ndkMajor >= REQUIRED_NDK_MIN_MAJOR

  // 3. build-tools & zipalign
  let buildToolsVersion = null
  let zipalignPath = null
  if (sdkRoot) {
    const buildToolsBase = join(sdkRoot, 'build-tools')
    if (fsDeps.existsSync(buildToolsBase)) {
      const versions = safeReaddir(buildToolsBase, fsDeps)
        .filter((entry) => parseVersionTuple(entry) !== null)
        .sort(compareVersionDesc)
      for (const ver of versions) {
        const candidateZipalign = join(buildToolsBase, ver, `zipalign${exeSuffix}`)
        if (fsDeps.existsSync(candidateZipalign)) {
          buildToolsVersion = ver
          zipalignPath = candidateZipalign
          break
        }
      }
    }
  }
  if (!zipalignPath) {
    zipalignPath = findExecutableOnPath('zipalign', env, fsDeps, platform)
  }

  // 4. adb
  let adbPath = null
  if (sdkRoot) {
    const candidateAdb = join(sdkRoot, 'platform-tools', `adb${exeSuffix}`)
    if (fsDeps.existsSync(candidateAdb)) {
      adbPath = candidateAdb
    }
  }
  if (!adbPath) {
    adbPath = findExecutableOnPath('adb', env, fsDeps, platform)
  }

  // 5. sdkmanager
  let sdkmanagerPath = null
  const sdkmanagerCandidates = []
  if (sdkRoot) {
    sdkmanagerCandidates.push(join(sdkRoot, 'cmdline-tools', 'latest', 'bin', `sdkmanager${exeSuffix}`))
    const cmdlineBase = join(sdkRoot, 'cmdline-tools')
    if (fsDeps.existsSync(cmdlineBase)) {
      const entries = safeReaddir(cmdlineBase, fsDeps).sort(compareVersionDesc)
      for (const entry of entries) {
        sdkmanagerCandidates.push(join(cmdlineBase, entry, 'bin', `sdkmanager${exeSuffix}`))
      }
    }
  }
  sdkmanagerCandidates.push(
    `/opt/homebrew/share/android-commandlinetools/cmdline-tools/latest/bin/sdkmanager${exeSuffix}`,
  )
  for (const candidate of sdkmanagerCandidates) {
    if (fsDeps.existsSync(candidate)) {
      sdkmanagerPath = candidate
      break
    }
  }
  if (!sdkmanagerPath) {
    sdkmanagerPath = findExecutableOnPath('sdkmanager', env, fsDeps, platform)
  }

  return {
    sdkRoot,
    ndkRoot,
    ndkVersion,
    ndkMajor,
    ndkMeetsR27,
    buildToolsVersion,
    zipalignPath,
    adbPath,
    sdkmanagerPath,
  }
}

/**
 * Pure Node parser for ELF64 Program Headers.
 */
export function parseElf64ProgramHeaders(buffer) {
  if (!Buffer.isBuffer(buffer)) {
    throw new TypeError('ELF input must be a Buffer')
  }
  if (buffer.length < MIN_ELF64_EHDR_SIZE) {
    throw new Error(
      `File too small to be an ELF64 binary (${buffer.length} bytes < ${MIN_ELF64_EHDR_SIZE})`,
    )
  }
  for (let i = 0; i < ELF_MAGIC.length; i += 1) {
    if (buffer[i] !== ELF_MAGIC[i]) {
      throw new Error('Invalid ELF magic header (expected 0x7f E L F)')
    }
  }

  const eiClass = buffer[4]
  if (eiClass !== ELFCLASS64) {
    throw new Error(`Unsupported ELF class ${eiClass} (expected ELFCLASS64 = ${ELFCLASS64})`)
  }

  const eiData = buffer[5]
  if (eiData !== ELFDATA2LSB && eiData !== ELFDATA2MSB) {
    throw new Error(`Unsupported ELF data encoding ${eiData}`)
  }
  const littleEndian = eiData === ELFDATA2LSB

  const readU16 = (offset) => (littleEndian ? buffer.readUInt16LE(offset) : buffer.readUInt16BE(offset))
  const readU32 = (offset) => (littleEndian ? buffer.readUInt32LE(offset) : buffer.readUInt32BE(offset))
  const readU64 = (offset) =>
    littleEndian ? buffer.readBigUInt64LE(offset) : buffer.readBigUInt64BE(offset)

  const machine = readU16(18)
  const phoff = readU64(32)
  const phentsize = readU16(54)
  const phnum = readU16(56)

  if (phnum === 0) {
    throw new Error('ELF64 binary has 0 program headers (e_phnum === 0)')
  }
  if (phentsize < MIN_ELF64_PHDR_SIZE) {
    throw new Error(
      `Invalid ELF64 program header entry size ${phentsize} (expected >= ${MIN_ELF64_PHDR_SIZE})`,
    )
  }

  const tableStart = Number(phoff)
  const tableEnd = tableStart + phnum * phentsize
  if (!Number.isSafeInteger(tableStart) || tableStart < 0 || tableEnd > buffer.length) {
    throw new Error(
      `ELF64 program header table out of bounds (phoff=${phoff}, phnum=${phnum}, phentsize=${phentsize}, fileSize=${buffer.length})`,
    )
  }

  const segments = []
  for (let i = 0; i < phnum; i += 1) {
    const base = tableStart + i * phentsize
    segments.push({
      index: i,
      pType: readU32(base + 0),
      pFlags: readU32(base + 4),
      pOffset: readU64(base + 8),
      pVaddr: readU64(base + 16),
      pPaddr: readU64(base + 24),
      pFilesz: readU64(base + 32),
      pMemsz: readU64(base + 40),
      pAlign: readU64(base + 48),
    })
  }

  const loadSegments = segments.filter((seg) => seg.pType === PT_LOAD)
  return {
    endianness: littleEndian ? 'little' : 'big',
    machine,
    phoff,
    phentsize,
    phnum,
    segments,
    loadSegments,
  }
}

function isPowerOfTwoBigInt(value) {
  return value > 0n && (value & (value - 1n)) === 0n
}

/**
 * Verify that every PT_LOAD segment in an ELF64 buffer satisfies >= 16 KB page alignment.
 */
export function verifyElf16KbAlignmentBuffer(
  buffer,
  { minAlign = PAGE_SIZE_16K, expectedMachine = null } = {},
) {
  const minAlignBig = BigInt(minAlign)
  const parsed = parseElf64ProgramHeaders(buffer)
  const violations = []

  if (expectedMachine !== null && parsed.machine !== expectedMachine) {
    violations.push(
      `Unexpected ELF machine ${parsed.machine} (expected ${expectedMachine})`,
    )
  }

  if (parsed.loadSegments.length === 0) {
    violations.push('ELF64 binary contains 0 PT_LOAD segments')
  }

  for (const seg of parsed.loadSegments) {
    if (seg.pAlign < minAlignBig) {
      violations.push(
        `PT_LOAD[${seg.index}] p_align=${seg.pAlign} (0x${seg.pAlign.toString(16)}) < ${minAlignBig} (0x${minAlignBig.toString(16)})`,
      )
    } else if (!isPowerOfTwoBigInt(seg.pAlign) || seg.pAlign % minAlignBig !== 0n) {
      violations.push(
        `PT_LOAD[${seg.index}] p_align=${seg.pAlign} is not a power-of-two multiple of ${minAlignBig}`,
      )
    }
    if (seg.pOffset % minAlignBig !== seg.pVaddr % minAlignBig) {
      violations.push(
        `PT_LOAD[${seg.index}] p_offset (0x${seg.pOffset.toString(16)}) and p_vaddr (0x${seg.pVaddr.toString(16)}) are not congruent modulo ${minAlignBig}`,
      )
    }
  }

  return {
    ok: violations.length === 0,
    minAlign: Number(minAlignBig),
    machine: parsed.machine,
    endianness: parsed.endianness,
    loadSegments: parsed.loadSegments,
    violations,
  }
}

export function verifyElf16KbAlignmentFile(filePath, options = {}) {
  if (!existsSync(filePath)) {
    throw new Error(`ELF file not found: ${filePath}`)
  }
  const buffer = readFileSync(filePath)
  return verifyElf16KbAlignmentBuffer(buffer, options)
}

export function appendFlagOnce(existing, flag) {
  const trimmed = (existing ?? '').trim()
  if (!trimmed) return flag
  if (trimmed.includes(flag)) return trimmed
  return `${trimmed} ${flag}`
}

export function buildCargoNdkEnv({ baseEnv = process.env, toolchain, abiSpec, nativeDir = NATIVE_DIR }) {
  const env = { ...baseEnv }
  const cargoBin = join(homedir(), '.cargo', 'bin')
  if (existsSync(cargoBin)) {
    const pathKey = Object.keys(env).find((key) => key.toLowerCase() === 'path') ?? 'PATH'
    const currentPath = env[pathKey] ?? ''
    const entries = currentPath.split(delimiter).filter(Boolean)
    if (!entries.includes(cargoBin)) {
      env[pathKey] = currentPath ? `${cargoBin}${delimiter}${currentPath}` : cargoBin
    }
  }
  if (toolchain.sdkRoot) {
    env.ANDROID_HOME = toolchain.sdkRoot
    env.ANDROID_SDK_ROOT = toolchain.sdkRoot
  }
  if (toolchain.ndkRoot) {
    env.ANDROID_NDK_HOME = toolchain.ndkRoot
    env.ANDROID_NDK_ROOT = toolchain.ndkRoot
  }
  env[abiSpec.rustflagsEnvKey] = appendFlagOnce(
    env[abiSpec.rustflagsEnvKey],
    REQUIRED_16K_LINK_FLAG,
  )
  env.CARGO_TARGET_DIR = env.CARGO_TARGET_DIR
    ? resolve(process.cwd(), env.CARGO_TARGET_DIR)
    : resolve(nativeDir, 'target')
  return env
}

export function buildHostCargoEnv({ baseEnv = process.env, nativeDir = NATIVE_DIR } = {}) {
  const env = { ...baseEnv }
  const cargoBin = join(homedir(), '.cargo', 'bin')
  if (existsSync(cargoBin)) {
    const pathKey = Object.keys(env).find((key) => key.toLowerCase() === 'path') ?? 'PATH'
    const currentPath = env[pathKey] ?? ''
    const entries = currentPath.split(delimiter).filter(Boolean)
    if (!entries.includes(cargoBin)) {
      env[pathKey] = currentPath ? `${cargoBin}${delimiter}${currentPath}` : cargoBin
    }
  }
  env.CARGO_TARGET_DIR = env.CARGO_TARGET_DIR
    ? resolve(process.cwd(), env.CARGO_TARGET_DIR)
    : resolve(nativeDir, 'target')
  return env
}

export function detectBindgenCliFeature(manifestPath = CYCLEKIT_MOBILE_MANIFEST) {
  if (!existsSync(manifestPath)) return null
  const content = readFileSync(manifestPath, 'utf8')
  if (/^\s*bindgen-cli\s*=/m.test(content)) {
    return 'bindgen-cli'
  }
  const reqMatch = content.match(/required-features\s*=\s*\[\s*"([^"]+)"\s*\]/)
  return reqMatch ? reqMatch[1] : null
}

export function buildBindgenArgs({
  manifestPath = MANIFEST_PATH,
  libraryPath,
  outDir,
  locked = false,
  bindgenFeature = null,
}) {
  const args = ['run', '--manifest-path', manifestPath, '-p', 'cyclekit-mobile']
  if (bindgenFeature) {
    args.push('--features', bindgenFeature)
  }
  if (locked) {
    args.push('--locked')
  }
  args.push(
    '--bin',
    'uniffi-bindgen',
    '--',
    'generate',
    '--library',
    libraryPath,
    '--language',
    'kotlin',
    '--out-dir',
    outDir,
    '--no-format',
  )
  return args
}

export function verifyApkZipalign(apkPath, { toolchain, runner = spawnSync } = {}) {
  if (!existsSync(apkPath)) {
    throw new Error(`APK file not found: ${apkPath}`)
  }
  const resolvedToolchain = toolchain ?? detectAndroidToolchain()
  if (!resolvedToolchain.zipalignPath) {
    throw new Error(
      'zipalign not found in Android SDK build-tools or PATH. Install Android SDK build-tools (e.g. build-tools;35.0.0).',
    )
  }
  const args = ['-c', '-P', '16', '4', apkPath]
  const res = runner(resolvedToolchain.zipalignPath, args, {
    encoding: 'utf8',
  })
  if (res.error) {
    throw res.error
  }
  if (res.status !== 0) {
    throw new Error(
      `zipalign -c -P 16 4 FAILED for ${apkPath} (exit ${res.status}):\n${res.stderr || res.stdout}`,
    )
  }
  return {
    ok: true,
    apkPath,
    zipalignPath: resolvedToolchain.zipalignPath,
    stdout: res.stdout ?? '',
  }
}

function probeCommand(cmd, args, env) {
  const res = spawnSync(cmd, args, { env, encoding: 'utf8' })
  if (res.error || res.status !== 0) {
    return { ok: false, output: (res.stderr || res.stdout || res.error?.message || '').trim() }
  }
  return { ok: true, output: (res.stdout || res.stderr || '').trim() }
}

function runCheckEnv(abiSpec) {
  const hostEnv = buildHostCargoEnv()
  const toolchain = detectAndroidToolchain({ env: hostEnv })

  const rustc = probeCommand('rustc', ['--version'], hostEnv)
  const rustupTargets = probeCommand('rustup', ['target', 'list', '--installed'], hostEnv)
  const hasAndroidTarget =
    rustupTargets.ok &&
    rustupTargets.output
      .split(/\r?\n/)
      .map((line) => line.trim())
      .includes(abiSpec.rustTriple)
  const cargoNdk = probeCommand('cargo', ['ndk', '--version'], hostEnv)
  const java = probeCommand('java', ['-version'], hostEnv)
  let gradle = probeCommand('gradle', ['--version'], hostEnv)
  if (!gradle.ok) {
    for (const candidate of [
      join(homedir(), '.local', 'bin', 'gradle'),
      '/opt/homebrew/opt/gradle@8/bin/gradle',
    ]) {
      if (existsSync(candidate)) {
        gradle = probeCommand(candidate, ['--version'], hostEnv)
        if (gradle.ok) break
      }
    }
  }

  const report = [
    { name: 'rustc', required: true, ok: rustc.ok, detail: rustc.output.split('\n')[0] || 'MISSING' },
    {
      name: `rust target (${abiSpec.rustTriple})`,
      required: true,
      ok: hasAndroidTarget,
      detail: hasAndroidTarget ? 'installed' : `missing (run: rustup target add ${abiSpec.rustTriple})`,
    },
    {
      name: 'cargo-ndk',
      required: true,
      ok: cargoNdk.ok,
      detail: cargoNdk.ok ? cargoNdk.output.split('\n')[0] : 'missing (run: cargo install cargo-ndk --locked)',
    },
    {
      name: 'Android SDK',
      required: true,
      ok: Boolean(toolchain.sdkRoot),
      detail: toolchain.sdkRoot ?? 'MISSING',
    },
    {
      name: `Android NDK (>= r${REQUIRED_NDK_MIN_MAJOR})`,
      required: true,
      ok: Boolean(toolchain.ndkRoot && toolchain.ndkMeetsR27),
      detail: toolchain.ndkRoot
        ? `${toolchain.ndkRoot} (version=${toolchain.ndkVersion ?? 'unknown'})`
        : 'MISSING',
    },
    {
      name: 'zipalign (build-tools)',
      required: true,
      ok: Boolean(toolchain.zipalignPath),
      detail: toolchain.zipalignPath
        ? `${toolchain.zipalignPath} (build-tools=${toolchain.buildToolsVersion ?? 'PATH'})`
        : 'MISSING',
    },
    {
      name: 'adb (platform-tools)',
      required: false,
      ok: Boolean(toolchain.adbPath),
      detail: toolchain.adbPath ?? 'MISSING',
    },
    {
      name: 'sdkmanager',
      required: false,
      ok: Boolean(toolchain.sdkmanagerPath),
      detail: toolchain.sdkmanagerPath ?? 'MISSING',
    },
    {
      name: 'java',
      required: true,
      ok: java.ok,
      detail: java.output.split('\n')[0] || 'MISSING',
    },
    {
      name: 'gradle (optional when gradlew present)',
      required: false,
      ok: gradle.ok,
      detail: gradle.ok
        ? gradle.output.split('\n').find((line) => line.startsWith('Gradle ')) || 'installed'
        : 'not on PATH (gradlew wrapper can be used)',
    },
  ]

  console.log('[build-mobile-native] Environment Check:')
  for (const item of report) {
    const badge = item.ok ? 'PASS' : item.required ? 'FAIL' : 'WARN'
    console.log(`  [${badge}] ${item.name}: ${item.detail}`)
  }

  const missingRequired = report.filter((item) => item.required && !item.ok)
  if (missingRequired.length > 0) {
    throw new Error(
      `Missing required Android/Rust toolchain components: ${missingRequired.map((i) => i.name).join(', ')}`,
    )
  }
  console.log('[build-mobile-native] Environment check PASSED')
}

/**
 * Checks on demand whether the required Rust Android target is installed via rustup.
 * Because `aarch64-linux-android` is intentionally omitted from `native/rust-toolchain.toml`
 * (avoiding unnecessary stdlib downloads on desktop/Windows CI), mobile builds verify it here.
 */
export function ensureRustTargetInstalled(
  rustTriple,
  env = buildHostCargoEnv(),
  probeFn = probeCommand,
) {
  const rustupTargets = probeFn('rustup', ['target', 'list', '--installed'], env)
  const installed =
    rustupTargets.ok &&
    rustupTargets.output
      .split(/\r?\n/)
      .map((line) => line.trim())
      .includes(rustTriple)
  if (!installed) {
    throw new Error(
      `Missing Rust target '${rustTriple}'. Install it on demand with:\n  rustup target add ${rustTriple}`,
    )
  }
  return true
}

function buildAndroidNativeLibrary(opts, abiSpec) {
  if (!existsSync(CYCLEKIT_MOBILE_MANIFEST)) {
    throw new Error(
      `native/cyclekit-mobile/Cargo.toml not found at ${CYCLEKIT_MOBILE_MANIFEST}. Wait for WP-M0-02 (cyclekit-mobile crate) before building.`,
    )
  }

  const hostEnv = buildHostCargoEnv()
  ensureRustTargetInstalled(abiSpec.rustTriple, hostEnv)
  const toolchain = detectAndroidToolchain({ env: hostEnv })
  if (!toolchain.ndkRoot) {
    throw new Error(
      'Android NDK not found. Set ANDROID_NDK_HOME or install NDK r27+ via sdkmanager.',
    )
  }
  if (!toolchain.ndkMeetsR27) {
    throw new Error(
      `Android NDK r${REQUIRED_NDK_MIN_MAJOR}+ is required for 16 KB page-size support, found ${toolchain.ndkVersion ?? 'unknown'} at ${toolchain.ndkRoot}`,
    )
  }

  const cargoNdkEnv = buildCargoNdkEnv({ baseEnv: hostEnv, toolchain, abiSpec })
  const jniLibsRoot = resolve(opts.androidDir, 'app', 'src', 'main', 'jniLibs')
  const jniLibsAbiDir = resolve(jniLibsRoot, abiSpec.abi)
  const destSoPath = resolve(jniLibsAbiDir, abiSpec.libName)

  const ndkArgs = [
    'ndk',
    '--manifest-path',
    MANIFEST_PATH,
    '-t',
    abiSpec.abi,
    '--platform',
    String(DEFAULT_ANDROID_PLATFORM),
    'build',
    '-p',
    'cyclekit-mobile',
  ]
  if (opts.profile === 'release') {
    ndkArgs.push('--release')
  }
  if (opts.locked) {
    ndkArgs.push('--locked')
  }

  console.log(
    `[build-mobile-native] Running: cargo ${ndkArgs.join(' ')} (${abiSpec.rustflagsEnvKey}="${cargoNdkEnv[abiSpec.rustflagsEnvKey]}")`,
  )
  const buildRes = spawnSync('cargo', ndkArgs, {
    cwd: NATIVE_DIR,
    env: cargoNdkEnv,
    stdio: 'inherit',
  })
  if (buildRes.error) {
    throw buildRes.error
  }
  if (buildRes.status !== 0) {
    throw new Error(`cargo ndk build -p cyclekit-mobile failed with exit code ${buildRes.status}`)
  }

  const builtSoPath = join(
    cargoNdkEnv.CARGO_TARGET_DIR,
    abiSpec.rustTriple,
    opts.profile,
    abiSpec.libName,
  )
  if (!existsSync(builtSoPath)) {
    throw new Error(`Expected built shared library not found at ${builtSoPath}`)
  }

  const elfReport = verifyElf16KbAlignmentFile(builtSoPath, {
    minAlign: PAGE_SIZE_16K,
    expectedMachine: abiSpec.elfMachine,
  })
  if (!elfReport.ok) {
    throw new Error(
      `16 KB ELF alignment check FAILED for ${builtSoPath}:\n  - ${elfReport.violations.join('\n  - ')}`,
    )
  }
  console.log(
    `[build-mobile-native] PASS 16 KB ELF64 alignment (${elfReport.loadSegments.length} PT_LOAD segments, all p_align >= ${PAGE_SIZE_16K})`,
  )

  mkdirSync(jniLibsAbiDir, { recursive: true })
  rmSync(destSoPath, { force: true })
  copyFileSync(builtSoPath, destSoPath)
  const sizeBytes = statSync(destSoPath).size
  if (sizeBytes <= 0) {
    throw new Error(`Copied shared library is empty: ${destSoPath}`)
  }
  console.log(`[build-mobile-native] Copied ${destSoPath} (${sizeBytes} bytes)`)

  if (!opts.skipBindgen) {
    const kotlinOutDir = resolve(opts.androidDir, 'app', 'src', 'main', 'java')
    mkdirSync(kotlinOutDir, { recursive: true })
    let bindgenLibraryPath = destSoPath
    if (opts.profile === 'release') {
      // `[profile.release]` sets `strip = "symbols"`, which strips `.symtab` needed by
      // `uniffi-bindgen --library`. Build the unstripped host cdylib from the exact same
      // sources/lockfile to extract UniFFI metadata cleanly.
      const hostLibName =
        process.platform === 'darwin'
          ? 'libcyclekit_mobile.dylib'
          : process.platform === 'win32'
            ? 'cyclekit_mobile.dll'
            : 'libcyclekit_mobile.so'
      const hostBuildArgs = ['build', '--manifest-path', MANIFEST_PATH, '-p', 'cyclekit-mobile']
      if (opts.locked) {
        hostBuildArgs.push('--locked')
      }
      console.log(
        `[build-mobile-native] Building unstripped host cdylib for UniFFI metadata: cargo ${hostBuildArgs.join(' ')}`,
      )
      const hostBuildRes = spawnSync('cargo', hostBuildArgs, {
        cwd: NATIVE_DIR,
        env: hostEnv,
        stdio: 'inherit',
      })
      if (hostBuildRes.error) {
        throw hostBuildRes.error
      }
      if (hostBuildRes.status !== 0) {
        throw new Error(
          `Host cyclekit-mobile cdylib build for uniffi-bindgen failed with exit code ${hostBuildRes.status}`,
        )
      }
      const hostDylibPath = join(hostEnv.CARGO_TARGET_DIR, 'debug', hostLibName)
      if (!existsSync(hostDylibPath)) {
        throw new Error(`Expected host cdylib for uniffi-bindgen not found at ${hostDylibPath}`)
      }
      bindgenLibraryPath = hostDylibPath
    }
    const bindgenFeature = detectBindgenCliFeature(CYCLEKIT_MOBILE_MANIFEST)
    const bindgenArgs = buildBindgenArgs({
      manifestPath: MANIFEST_PATH,
      libraryPath: bindgenLibraryPath,
      outDir: kotlinOutDir,
      locked: opts.locked,
      bindgenFeature,
    })
    console.log(`[build-mobile-native] Running: cargo ${bindgenArgs.join(' ')}`)
    const bindgenRes = spawnSync('cargo', bindgenArgs, {
      cwd: NATIVE_DIR,
      env: hostEnv,
      stdio: 'inherit',
    })
    if (bindgenRes.error) {
      throw bindgenRes.error
    }
    if (bindgenRes.status !== 0) {
      throw new Error(`uniffi-bindgen Kotlin generation failed with exit code ${bindgenRes.status}`)
    }
    console.log(`[build-mobile-native] Generated Kotlin UniFFI bindings under ${kotlinOutDir}`)
  }

  return { destSoPath, toolchain }
}

export async function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv)
  if (opts.help) {
    printHelp()
    return
  }

  const abiSpec = ABI_TO_TARGET[opts.abi]

  if (opts.checkEnv) {
    runCheckEnv(abiSpec)
    return
  }

  // Standalone verification modes (--verify-elf and/or --apk)
  if (opts.verifyElf || opts.apk) {
    if (opts.verifyElf) {
      const elfReport = verifyElf16KbAlignmentFile(opts.verifyElf, { minAlign: PAGE_SIZE_16K })
      if (!elfReport.ok) {
        throw new Error(
          `16 KB ELF alignment check FAILED for ${opts.verifyElf}:\n  - ${elfReport.violations.join('\n  - ')}`,
        )
      }
      console.log(
        `[verify-elf] PASS ${opts.verifyElf} (${elfReport.loadSegments.length} PT_LOAD segments, all p_align >= ${PAGE_SIZE_16K})`,
      )
    }
    if (opts.apk) {
      const result = verifyApkZipalign(opts.apk)
      console.log(`[zipalign] PASS -c -P 16 4 ${result.apkPath} (via ${result.zipalignPath})`)
    }
    return
  }

  buildAndroidNativeLibrary(opts, abiSpec)
}

const isDirectExecution =
  typeof process.argv[1] === 'string' && resolve(process.argv[1]) === __filename

if (isDirectExecution) {
  try {
    await main()
  } catch (err) {
    console.error(
      `[build-mobile-native] ERROR: ${err instanceof Error ? err.message : String(err)}`,
    )
    process.exit(1)
  }
}
