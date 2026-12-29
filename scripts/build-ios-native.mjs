#!/usr/bin/env node
/**
 * iOS / iPadOS native Rust builder, UniFFI Swift binding generator, and
 * XCFramework assembler for CycleStop (`apps/ios`).
 *
 * Mirrors `scripts/build-mobile-native.mjs` (Node 24 built-ins only, zero npm deps):
 *   1. Cross-compiles `native/cyclekit-mobile` static libraries (`libcyclekit_mobile.a`) for
 *      `aarch64-apple-ios` (device) and `aarch64-apple-ios-sim` (Apple Silicon simulator).
 *   2. Builds the unstripped host `libcyclekit_mobile.dylib` and invokes the workspace-pinned
 *      `uniffi-bindgen` (`--features bindgen-cli`) to emit Swift bindings (`CycleKitMobile.swift`,
 *      `CycleKitMobileFFI.h`, and a clean `headers/module.modulemap`).
 *   3. Assembles `apps/ios/Frameworks/CycleKitMobileFFI.xcframework` via `xcodebuild -create-xcframework`
 *      when full Xcode is installed, or outputs staged dual-slice `.a` + Swift bindings +
 *      `headers/module.modulemap` with the exact 1-line assembly command when only CLT is active.
 */
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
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
export const DEFAULT_IOS_DIR = resolve(REPO_ROOT, 'apps', 'ios')

export const IOS_TARGETS = {
  device: {
    key: 'device',
    rustTriple: 'aarch64-apple-ios',
    sdkName: 'iphoneos',
    staticLibName: 'libcyclekit_mobile.a',
    stageSubdir: 'ios-arm64',
  },
  simulator: {
    key: 'simulator',
    rustTriple: 'aarch64-apple-ios-sim',
    sdkName: 'iphonesimulator',
    staticLibName: 'libcyclekit_mobile.a',
    stageSubdir: 'ios-arm64-simulator',
  },
}

export function printHelp() {
  console.log(`Usage: node scripts/build-ios-native.mjs [options]

Options:
  --profile <debug|release>       Cargo build profile (default: debug)
  --locked                        Pass --locked to cargo commands
  --check-env                     Check local Rust/iOS/Xcode toolchain readiness and exit
  --skip-bindgen                  Skip UniFFI Swift binding generation
  --skip-xcframework-if-no-xcode  Succeed when only CommandLineTools are installed (default: true)
  --require-xcode                 Fail with non-zero exit if full Xcode / xcodebuild is unavailable
  --ios-dir <path>                iOS project root (default: apps/ios)
  -h, --help                      Show this help message
`)
}

export function parseArgs(argv, { cwd = process.cwd(), defaultIosDir = DEFAULT_IOS_DIR } = {}) {
  const opts = {
    profile: 'debug',
    locked: false,
    checkEnv: false,
    skipBindgen: false,
    skipXcframeworkIfNoXcode: true,
    iosDir: defaultIosDir,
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
    } else if (arg === '--skip-xcframework-if-no-xcode') {
      opts.skipXcframeworkIfNoXcode = true
    } else if (arg === '--require-xcode') {
      opts.skipXcframeworkIfNoXcode = false
    } else if (arg === '--profile' || arg.startsWith('--profile=')) {
      const value = arg.includes('=') ? arg.slice('--profile='.length) : argv[++i]
      if (value !== 'debug' && value !== 'release') {
        throw new Error(
          `Invalid --profile value: ${value ?? '(missing)'} (expected debug or release)`,
        )
      }
      opts.profile = value
    } else if (arg === '--ios-dir' || arg.startsWith('--ios-dir=')) {
      const value = arg.includes('=') ? arg.slice('--ios-dir='.length) : argv[++i]
      if (!value) {
        throw new Error('Missing value for --ios-dir')
      }
      opts.iosDir = resolve(cwd, value)
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`)
    }
  }

  return opts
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

function probeCommand(cmd, args, env) {
  const res = spawnSync(cmd, args, { env, encoding: 'utf8' })
  if (res.error || res.status !== 0) {
    return {
      ok: false,
      output: (res.stderr || res.stdout || res.error?.message || '').trim(),
    }
  }
  return { ok: true, output: (res.stdout || res.stderr || '').trim() }
}

export function detectXcodeToolchain(env = buildHostCargoEnv()) {
  const devDir = probeCommand('xcode-select', ['-p'], env)
  const xcodebuild = probeCommand('xcodebuild', ['-version'], env)
  const swift = probeCommand('swift', ['--version'], env)
  const xcodegen = probeCommand('xcodegen', ['--version'], env)
  const iosSdk = probeCommand('xcrun', ['--sdk', 'iphoneos', '--show-sdk-path'], env)
  const iosSimSdk = probeCommand('xcrun', ['--sdk', 'iphonesimulator', '--show-sdk-path'], env)
  const hasFullXcode = xcodebuild.ok && /Xcode\s+\d+/i.test(xcodebuild.output)
  return {
    developerDir: devDir.ok ? devDir.output : null,
    hasFullXcode,
    hasIosSdks: iosSdk.ok && iosSimSdk.ok,
    xcodeVersion: xcodebuild.ok ? xcodebuild.output.split('\n')[0] : null,
    swiftVersion: swift.ok ? swift.output.split('\n')[0] : null,
    xcodegenVersion: xcodegen.ok ? xcodegen.output.split('\n')[0] : null,
  }
}

export function ensureRustTargetInstalled(rustTriple, env = buildHostCargoEnv()) {
  const rustupTargets = probeCommand('rustup', ['target', 'list', '--installed'], env)
  const installed =
    rustupTargets.ok &&
    rustupTargets.output
      .split(/\r?\n/)
      .map((line) => line.trim())
      .includes(rustTriple)
  if (!installed) {
    throw new Error(
      `Missing Rust target '${rustTriple}'. Install it with:\n  rustup target add ${rustTriple}`,
    )
  }
  return true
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

function runCommandStrict(cmd, args, { cwd, env, label }) {
  console.log(`[build-ios-native] Running: ${cmd} ${args.join(' ')}`)
  const res = spawnSync(cmd, args, { cwd, env, stdio: 'inherit' })
  if (res.error) throw res.error
  if (res.status !== 0) {
    throw new Error(`${label} failed with exit code ${res.status}`)
  }
}

/**
 * Creates a small Cargo `RUSTC_WORKSPACE_WRAPPER` script used ONLY when building iOS staticlibs
 * on a CommandLineTools-only host (no iPhoneOS.sdk): `cyclekit-core` declares `cdylib` alongside
 * `rlib`, which causes rustc to try linking an unused `libcyclekit_core.dylib` against `iPhoneOS.sdk`.
 * Stripping `--crate-type cdylib` for iOS target builds keeps `rlib` + `staticlib` 100% intact
 * and emits genuine ARM64 iOS/Simulator `libcyclekit_mobile.a` archives without modifying `cyclekit-core`.
 */
function createStaticlibOnlyRustcWrapper(stageDir) {
  const wrapperPath = join(stageDir, 'rustc-ios-staticlib-wrapper.mjs')
  const script = `#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
const [rustc, ...args] = process.argv.slice(2)
const targetIdx = args.indexOf('--target')
const crateIdx = args.indexOf('--crate-name')
const isIos = targetIdx >= 0 && typeof args[targetIdx + 1] === 'string' && args[targetIdx + 1].includes('-apple-ios')
const isProbe = args.some((a) => a === '--print' || a.startsWith('--print='))
const isCycleKitCore = crateIdx >= 0 && args[crateIdx + 1] === 'cyclekit_core'
const crateTypes = []
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--crate-type' && i + 1 < args.length) crateTypes.push(args[i + 1])
}
const shouldDropCdylib = !isProbe && isIos && isCycleKitCore && crateTypes.includes('cdylib') && crateTypes.some((t) => t !== 'cdylib')
const filtered = []
for (let i = 0; i < args.length; i += 1) {
  if (shouldDropCdylib && args[i] === '--crate-type' && args[i + 1] === 'cdylib') {
    i += 1
    continue
  }
  filtered.push(args[i])
}
const res = spawnSync(rustc, filtered, { stdio: 'inherit' })
process.exit(res.status ?? 1)
`
  writeFileSync(wrapperPath, script, 'utf8')
  chmodSync(wrapperPath, 0o755)
  return wrapperPath
}

function runCheckEnv() {
  const hostEnv = buildHostCargoEnv()
  const rustc = probeCommand('rustc', ['--version'], hostEnv)
  const rustupTargets = probeCommand('rustup', ['target', 'list', '--installed'], hostEnv)
  const installedSet = new Set(
    rustupTargets.ok
      ? rustupTargets.output.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
      : [],
  )
  const xcode = detectXcodeToolchain(hostEnv)

  const report = [
    { name: 'rustc', required: true, ok: rustc.ok, detail: rustc.output.split('\n')[0] || 'MISSING' },
    {
      name: `rust target (${IOS_TARGETS.device.rustTriple})`,
      required: true,
      ok: installedSet.has(IOS_TARGETS.device.rustTriple),
      detail: installedSet.has(IOS_TARGETS.device.rustTriple)
        ? 'installed'
        : `missing (run: rustup target add ${IOS_TARGETS.device.rustTriple})`,
    },
    {
      name: `rust target (${IOS_TARGETS.simulator.rustTriple})`,
      required: true,
      ok: installedSet.has(IOS_TARGETS.simulator.rustTriple),
      detail: installedSet.has(IOS_TARGETS.simulator.rustTriple)
        ? 'installed'
        : `missing (run: rustup target add ${IOS_TARGETS.simulator.rustTriple})`,
    },
    {
      name: 'swift',
      required: true,
      ok: Boolean(xcode.swiftVersion),
      detail: xcode.swiftVersion ?? 'MISSING',
    },
    {
      name: 'Xcode.app (xcodebuild)',
      required: false,
      ok: xcode.hasFullXcode,
      detail: xcode.hasFullXcode
        ? `${xcode.xcodeVersion} (${xcode.developerDir})`
        : `CommandLineTools only (${xcode.developerDir ?? 'unknown'}) — XCFramework assembly deferred until Xcode.app is installed`,
    },
    {
      name: 'xcodegen',
      required: false,
      ok: Boolean(xcode.xcodegenVersion),
      detail: xcode.xcodegenVersion ?? 'not installed (run: brew install xcodegen)',
    },
  ]

  console.log('[build-ios-native] Environment Check:')
  for (const item of report) {
    const badge = item.ok ? 'PASS' : item.required ? 'FAIL' : 'WARN'
    console.log(`  [${badge}] ${item.name}: ${item.detail}`)
  }

  const missingRequired = report.filter((item) => item.required && !item.ok)
  if (missingRequired.length > 0) {
    throw new Error(
      `Missing required iOS/Rust toolchain components: ${missingRequired.map((i) => i.name).join(', ')}`,
    )
  }
  console.log('[build-ios-native] Environment check PASSED')
}

function normalizeSwiftBindgenOutput(rawBindgenDir, swiftOutDir, headersOutDir) {
  mkdirSync(swiftOutDir, { recursive: true })
  mkdirSync(headersOutDir, { recursive: true })

  for (const dir of [swiftOutDir, headersOutDir]) {
    for (const entry of readdirSync(dir)) {
      rmSync(join(dir, entry), { recursive: true, force: true })
    }
  }

  const emitted = readdirSync(rawBindgenDir)
  let swiftFile = null
  let headerFile = null
  let modulemapFile = null

  for (const name of emitted) {
    const src = join(rawBindgenDir, name)
    if (name.endsWith('.swift')) {
      const dest = join(swiftOutDir, name)
      copyFileSync(src, dest)
      swiftFile = dest
    } else if (name.endsWith('.h')) {
      const dest = join(headersOutDir, name)
      copyFileSync(src, dest)
      headerFile = dest
    } else if (name.endsWith('.modulemap')) {
      const dest = join(headersOutDir, 'module.modulemap')
      const content = readFileSync(src, 'utf8')
      writeFileSync(dest, content, 'utf8')
      modulemapFile = dest
    }
  }

  if (!swiftFile || !headerFile || !modulemapFile) {
    throw new Error(
      `Incomplete UniFFI Swift bindgen output in ${rawBindgenDir}: found [${emitted.join(', ')}]`,
    )
  }

  return { swiftFile, headerFile, modulemapFile }
}

function buildIosNativeLibraries(opts) {
  if (process.platform !== 'darwin') {
    throw new Error('iOS native builds require macOS (darwin host)')
  }
  if (!existsSync(CYCLEKIT_MOBILE_MANIFEST)) {
    throw new Error(`native/cyclekit-mobile/Cargo.toml not found at ${CYCLEKIT_MOBILE_MANIFEST}`)
  }

  const hostEnv = buildHostCargoEnv()
  const xcode = detectXcodeToolchain(hostEnv)
  const targets = [IOS_TARGETS.device, IOS_TARGETS.simulator]
  for (const target of targets) {
    ensureRustTargetInstalled(target.rustTriple, hostEnv)
  }

  const stagedNativeDir = resolve(opts.iosDir, 'Generated', 'native')
  const swiftOutDir = resolve(opts.iosDir, 'Generated', 'UniFFI', 'Sources')
  const headersOutDir = resolve(opts.iosDir, 'Generated', 'UniFFI', 'Headers')
  const rawBindgenDir = resolve(stagedNativeDir, 'bindgen-raw')
  const xcframeworkOutPath = resolve(opts.iosDir, 'Frameworks', 'CycleKitMobileFFI.xcframework')

  mkdirSync(stagedNativeDir, { recursive: true })

  // Use staticlib-only workspace wrapper when iPhoneOS SDK is absent (CLT-only host)
  const iosBuildEnv = { ...hostEnv }
  if (!xcode.hasIosSdks) {
    const wrapperPath = createStaticlibOnlyRustcWrapper(stagedNativeDir)
    iosBuildEnv.RUSTC_WORKSPACE_WRAPPER = wrapperPath
    console.log(
      '[build-ios-native] Info: iPhoneOS.sdk absent (CLT-only host); emitting iOS staticlibs (libcyclekit_mobile.a) without unused cdylib linking.',
    )
  }

  // 1. Cross-compile both iOS staticlib slices (device arm64 + Apple Silicon simulator arm64)
  const stagedLibs = {}
  for (const target of targets) {
    const cargoArgs = [
      'rustc',
      '--manifest-path',
      MANIFEST_PATH,
      '-p',
      'cyclekit-mobile',
      '--lib',
      '--crate-type=staticlib',
      '--target',
      target.rustTriple,
    ]
    if (opts.profile === 'release') {
      cargoArgs.push('--release')
    }
    if (opts.locked) {
      cargoArgs.push('--locked')
    }
    runCommandStrict('cargo', cargoArgs, {
      cwd: NATIVE_DIR,
      env: iosBuildEnv,
      label: `cargo rustc --crate-type=staticlib (${target.rustTriple})`,
    })

    const builtLibPath = join(
      iosBuildEnv.CARGO_TARGET_DIR,
      target.rustTriple,
      opts.profile,
      target.staticLibName,
    )
    if (!existsSync(builtLibPath)) {
      throw new Error(`Expected built static library not found at ${builtLibPath}`)
    }
    const sliceDir = join(stagedNativeDir, target.stageSubdir)
    mkdirSync(sliceDir, { recursive: true })
    const stagedLibPath = join(sliceDir, target.staticLibName)
    copyFileSync(builtLibPath, stagedLibPath)
    const sizeBytes = statSync(stagedLibPath).size
    if (sizeBytes <= 0) {
      throw new Error(`Built static library is empty: ${stagedLibPath}`)
    }
    const lipoProbe = probeCommand('lipo', ['-info', stagedLibPath], hostEnv)
    console.log(
      `[build-ios-native] Staged ${target.rustTriple} staticlib -> ${stagedLibPath} (${(sizeBytes / (1024 * 1024)).toFixed(2)} MiB) [${lipoProbe.ok ? lipoProbe.output : 'lipo unavailable'}]`,
    )
    stagedLibs[target.key] = stagedLibPath
  }

  // 2. Build unstripped host debug cdylib & generate Swift UniFFI bindings
  if (!opts.skipBindgen) {
    const hostBuildArgs = ['build', '--manifest-path', MANIFEST_PATH, '-p', 'cyclekit-mobile']
    if (opts.locked) {
      hostBuildArgs.push('--locked')
    }
    runCommandStrict('cargo', hostBuildArgs, {
      cwd: NATIVE_DIR,
      env: hostEnv,
      label: 'cargo build (host debug cdylib for uniffi-bindgen)',
    })

    const hostDylibPath = join(hostEnv.CARGO_TARGET_DIR, 'debug', 'libcyclekit_mobile.dylib')
    if (!existsSync(hostDylibPath)) {
      throw new Error(`Expected host cdylib for uniffi-bindgen not found at ${hostDylibPath}`)
    }

    rmSync(rawBindgenDir, { recursive: true, force: true })
    mkdirSync(rawBindgenDir, { recursive: true })

    const bindgenFeature = detectBindgenCliFeature(CYCLEKIT_MOBILE_MANIFEST)
    const bindgenArgs = ['run', '--manifest-path', MANIFEST_PATH, '-p', 'cyclekit-mobile']
    if (bindgenFeature) {
      bindgenArgs.push('--features', bindgenFeature)
    }
    if (opts.locked) {
      bindgenArgs.push('--locked')
    }
    // Note: UniFFI 0.33 auto-discovers `native/cyclekit-mobile/uniffi.toml` from `cwd: NATIVE_DIR`.
    bindgenArgs.push(
      '--bin',
      'uniffi-bindgen',
      '--',
      'generate',
      '--library',
      hostDylibPath,
      '--language',
      'swift',
      '--out-dir',
      rawBindgenDir,
      '--no-format',
    )
    runCommandStrict('cargo', bindgenArgs, {
      cwd: NATIVE_DIR,
      env: hostEnv,
      label: 'uniffi-bindgen swift',
    })

    const normalized = normalizeSwiftBindgenOutput(rawBindgenDir, swiftOutDir, headersOutDir)
    rmSync(rawBindgenDir, { recursive: true, force: true })
    console.log(`[build-ios-native] Generated Swift binding -> ${normalized.swiftFile}`)
    console.log(`[build-ios-native] Generated C header     -> ${normalized.headerFile}`)
    console.log(`[build-ios-native] Generated modulemap    -> ${normalized.modulemapFile}`)
  }

  // 3. Assemble XCFramework if full Xcode is available, otherwise print exact assembly command
  const createXcframeworkArgs = [
    '-create-xcframework',
    '-library',
    stagedLibs.device,
    '-headers',
    headersOutDir,
    '-library',
    stagedLibs.simulator,
    '-headers',
    headersOutDir,
    '-output',
    xcframeworkOutPath,
  ]

  if (xcode.hasFullXcode) {
    mkdirSync(dirname(xcframeworkOutPath), { recursive: true })
    rmSync(xcframeworkOutPath, { recursive: true, force: true })
    runCommandStrict('xcodebuild', createXcframeworkArgs, {
      cwd: REPO_ROOT,
      env: hostEnv,
      label: 'xcodebuild -create-xcframework',
    })
    console.log(`[build-ios-native] PASS XCFramework assembled -> ${xcframeworkOutPath}`)
    return { assembledXcframework: true, xcframeworkOutPath, stagedLibs }
  }

  const exactAssembleCmd = `xcodebuild ${createXcframeworkArgs.map((arg) => (arg.includes(' ') ? `"${arg}"` : arg)).join(' ')}`
  if (!opts.skipXcframeworkIfNoXcode) {
    throw new Error(
      `Full Xcode.app is required to run xcodebuild -create-xcframework (active developer dir: ${xcode.developerDir ?? 'unknown'}).\nRun after installing Xcode:\n  ${exactAssembleCmd}`,
    )
  }

  console.log(
    `[build-ios-native] WARN: Full Xcode.app not installed (active developer dir: ${xcode.developerDir ?? 'unknown'}).`,
  )
  console.log(
    '[build-ios-native] PASS: Dual-slice libcyclekit_mobile.a (device + sim) and Swift UniFFI bindings are ready.',
  )
  console.log('[build-ios-native] Run after installing Xcode.app to assemble CycleKitMobileFFI.xcframework:')
  console.log(`  ${exactAssembleCmd}`)
  return { assembledXcframework: false, xcframeworkOutPath, stagedLibs, exactAssembleCmd }
}

export async function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv)
  if (opts.help) {
    printHelp()
    return
  }
  if (opts.checkEnv) {
    runCheckEnv()
    return
  }
  buildIosNativeLibraries(opts)
}

const isDirectExecution =
  typeof process.argv[1] === 'string' && resolve(process.argv[1]) === __filename

if (isDirectExecution) {
  try {
    await main()
  } catch (err) {
    console.error(
      `[build-ios-native] ERROR: ${err instanceof Error ? err.message : String(err)}`,
    )
    process.exit(1)
  }
}
