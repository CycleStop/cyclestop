#!/usr/bin/env node
/**
 * Cross-platform native N-API builder, smoke verifier, and `cyclekit-core` zero-OS
 * dependency gate for CycleStop Rust Core (`WP-M0-04`).
 *
 * Zero external npm dependencies — Node 24 built-ins only.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)
const REPO_ROOT = resolve(__dirname, '..')
const NATIVE_DIR = resolve(REPO_ROOT, 'native')
const MANIFEST_PATH = resolve(NATIVE_DIR, 'Cargo.toml')
const CYCLEKIT_MOBILE_MANIFEST_PATH = resolve(NATIVE_DIR, 'cyclekit-mobile', 'Cargo.toml')
const DEFAULT_OUT_DIR = resolve(REPO_ROOT, 'dist', 'native')
const DEFAULT_CONFIG_PATH = resolve(REPO_ROOT, 'config', 'cyclekit-runtime.json')

const TARGET_SPECS = {
  'aarch64-apple-darwin': {
    triple: 'aarch64-apple-darwin',
    nodePlatform: 'darwin',
    nodeArch: 'arm64',
    cargoLibName: 'libcyclekit_napi.dylib',
    artifactName: 'cyclekit_napi.darwin-arm64.node',
  },
  'x86_64-apple-darwin': {
    triple: 'x86_64-apple-darwin',
    nodePlatform: 'darwin',
    nodeArch: 'x64',
    cargoLibName: 'libcyclekit_napi.dylib',
    artifactName: 'cyclekit_napi.darwin-x64.node',
  },
  'x86_64-pc-windows-msvc': {
    triple: 'x86_64-pc-windows-msvc',
    nodePlatform: 'win32',
    nodeArch: 'x64',
    cargoLibName: 'cyclekit_napi.dll',
    artifactName: 'cyclekit_napi.win32-x64-msvc.node',
  },
  'aarch64-pc-windows-msvc': {
    triple: 'aarch64-pc-windows-msvc',
    nodePlatform: 'win32',
    nodeArch: 'arm64',
    cargoLibName: 'cyclekit_napi.dll',
    artifactName: 'cyclekit_napi.win32-arm64-msvc.node',
  },
  'x86_64-unknown-linux-gnu': {
    triple: 'x86_64-unknown-linux-gnu',
    nodePlatform: 'linux',
    nodeArch: 'x64',
    cargoLibName: 'libcyclekit_napi.so',
    artifactName: 'cyclekit_napi.linux-x64-gnu.node',
  },
  'aarch64-unknown-linux-gnu': {
    triple: 'aarch64-unknown-linux-gnu',
    nodePlatform: 'linux',
    nodeArch: 'arm64',
    cargoLibName: 'libcyclekit_napi.so',
    artifactName: 'cyclekit_napi.linux-arm64-gnu.node',
  },
}

const HOST_TO_TRIPLE = {
  'darwin:arm64': 'aarch64-apple-darwin',
  'darwin:x64': 'x86_64-apple-darwin',
  'win32:x64': 'x86_64-pc-windows-msvc',
  'win32:arm64': 'aarch64-pc-windows-msvc',
  'linux:x64': 'x86_64-unknown-linux-gnu',
  'linux:arm64': 'aarch64-unknown-linux-gnu',
}

export const ZERO_OS_TARGETS = [
  'aarch64-apple-darwin',
  'aarch64-apple-ios',
  'aarch64-apple-ios-sim',
  'aarch64-linux-android',
  'x86_64-pc-windows-msvc',
]

export const ZERO_OS_UNIFFI_TARGETS = [
  'aarch64-apple-ios',
  'aarch64-apple-ios-sim',
  'aarch64-linux-android',
]

export const ZERO_OS_MOBILE_TARGETS = [
  'aarch64-linux-android',
  'aarch64-apple-ios',
  'aarch64-apple-ios-sim',
  'aarch64-apple-darwin',
]

export const FORBIDDEN_EXACT_CRATES = new Set([
  'core-foundation-sys',
  'core-foundation',
  'windows-link',
  'windows-sys',
  'windows',
  'iana-time-zone',
  'objc2',
  'btleplug',
  'tokio',
  'napi',
])

export const FORBIDDEN_CRATE_PREFIXES = [
  'core-foundation-',
  'windows-',
  'objc2-',
  'tokio-',
  'napi-',
]

function printHelp() {
  console.log(`Usage: node scripts/build-native.mjs [options]

Options:
  --profile <debug|release>   Cargo build profile (default: debug)
  --no-default-features       Build production cyclekit-napi without fake-adapter
  --locked                    Pass --locked to cargo commands
  --out-dir <dir>             Output directory for .node artifact (default: dist/native)
  --target <rust-triple>      Optional Rust target triple
  --smoke                     Load built .node in Node 24 and run contract/error/lifecycle assertions
  --check-zero-os-deps        Run multi-target cargo tree zero-OS dependency gate for cyclekit-core (+ cyclekit-mobile when present) and exit
  -h, --help                  Show this help message
`)
}

function parseArgs(argv) {
  const opts = {
    profile: 'debug',
    noDefaultFeatures: false,
    locked: false,
    outDir: DEFAULT_OUT_DIR,
    target: null,
    smoke: false,
    checkZeroOsDeps: false,
    help: false,
  }

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '-h' || arg === '--help') {
      opts.help = true
    } else if (arg === '--no-default-features') {
      opts.noDefaultFeatures = true
    } else if (arg === '--locked') {
      opts.locked = true
    } else if (arg === '--smoke') {
      opts.smoke = true
    } else if (arg === '--check-zero-os-deps') {
      opts.checkZeroOsDeps = true
    } else if (arg === '--profile' || arg.startsWith('--profile=')) {
      const value = arg.includes('=') ? arg.slice('--profile='.length) : argv[++i]
      if (value !== 'debug' && value !== 'release') {
        throw new Error(`Invalid --profile value: ${value ?? '(missing)'} (expected debug or release)`)
      }
      opts.profile = value
    } else if (arg === '--out-dir' || arg.startsWith('--out-dir=')) {
      const value = arg.includes('=') ? arg.slice('--out-dir='.length) : argv[++i]
      if (!value) {
        throw new Error('Missing value for --out-dir')
      }
      opts.outDir = resolve(process.cwd(), value)
    } else if (arg === '--target' || arg.startsWith('--target=')) {
      const value = arg.includes('=') ? arg.slice('--target='.length) : argv[++i]
      if (!value) {
        throw new Error('Missing value for --target')
      }
      opts.target = value
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`)
    }
  }

  return opts
}

function resolveCargoEnv() {
  const env = { ...process.env }
  const cargoBin = join(homedir(), '.cargo', 'bin')
  if (existsSync(cargoBin)) {
    const pathKey = Object.keys(env).find((key) => key.toLowerCase() === 'path') ?? 'PATH'
    const currentPath = env[pathKey] ?? ''
    const entries = currentPath.split(delimiter).filter(Boolean)
    if (!entries.includes(cargoBin)) {
      env[pathKey] = currentPath ? `${cargoBin}${delimiter}${currentPath}` : cargoBin
    }
  }
  const targetDir = env.CARGO_TARGET_DIR
    ? resolve(process.cwd(), env.CARGO_TARGET_DIR)
    : resolve(NATIVE_DIR, 'target')
  env.CARGO_TARGET_DIR = targetDir
  return { env, targetDir }
}

export function resolveTargetSpec(explicitTarget, platform = process.platform, arch = process.arch) {
  if (explicitTarget) {
    const spec = TARGET_SPECS[explicitTarget]
    if (!spec) {
      throw new Error(
        `Unsupported --target "${explicitTarget}". Supported targets: ${Object.keys(TARGET_SPECS).join(', ')}`,
      )
    }
    return spec
  }
  const hostKey = `${platform}:${arch}`
  const triple = HOST_TO_TRIPLE[hostKey]
  if (!triple) {
    throw new Error(`Unsupported host platform/arch: ${hostKey}`)
  }
  return TARGET_SPECS[triple]
}

export function isForbiddenCrate(crateName) {
  if (FORBIDDEN_EXACT_CRATES.has(crateName)) {
    return true
  }
  return FORBIDDEN_CRATE_PREFIXES.some((prefix) => crateName.startsWith(prefix))
}

export function buildZeroOsChecks({ includeCycleKitMobile = existsSync(CYCLEKIT_MOBILE_MANIFEST_PATH) } = {}) {
  const checks = [
    ...ZERO_OS_TARGETS.map((target) => ({ pkg: 'cyclekit-core', target, features: null })),
    ...ZERO_OS_UNIFFI_TARGETS.map((target) => ({ pkg: 'cyclekit-core', target, features: 'uniffi' })),
  ]
  if (includeCycleKitMobile) {
    checks.push(
      ...ZERO_OS_MOBILE_TARGETS.map((target) => ({ pkg: 'cyclekit-mobile', target, features: null })),
    )
  }
  return checks
}

export function scanCargoTreeForForbiddenCrates(stdout) {
  const crates = new Set()
  const violations = new Set()
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    const crateName = line.split(/\s+/, 1)[0]
    if (!crateName) continue
    crates.add(crateName)
    if (isForbiddenCrate(crateName)) {
      violations.add(crateName)
    }
  }
  return { crates, violations }
}

function runZeroOsDepsCheck(opts, cargoEnv) {
  const includeCycleKitMobile = existsSync(CYCLEKIT_MOBILE_MANIFEST_PATH)
  const checks = buildZeroOsChecks({ includeCycleKitMobile })
  if (!includeCycleKitMobile) {
    console.log(
      `[zero-os-deps] INFO cyclekit-mobile not present at ${CYCLEKIT_MOBILE_MANIFEST_PATH}; skipping cyclekit-mobile checks`,
    )
  }
  const failures = []

  for (const check of checks) {
    const label = check.features
      ? `${check.pkg} @ ${check.target} [--features ${check.features}]`
      : `${check.pkg} @ ${check.target}`
    const args = [
      'tree',
      '--manifest-path',
      MANIFEST_PATH,
      '-p',
      check.pkg,
      '--edges',
      'normal,no-proc-macro',
      '--prefix',
      'none',
      '--target',
      check.target,
    ]
    if (check.features) {
      args.push('--features', check.features)
    }
    if (opts.locked) {
      args.push('--locked')
    }

    const res = spawnSync('cargo', args, {
      cwd: NATIVE_DIR,
      env: cargoEnv,
      encoding: 'utf8',
    })

    if (res.error) {
      throw res.error
    }
    if (res.status !== 0) {
      throw new Error(
        `cargo tree failed for ${label} (exit ${res.status}):\n${res.stderr || res.stdout}`,
      )
    }

    const { crates, violations } = scanCargoTreeForForbiddenCrates(res.stdout)

    if (violations.size > 0) {
      failures.push({ target: label, violations: [...violations].sort() })
    } else {
      console.log(
        `[zero-os-deps] PASS ${label} (${crates.size} normal crates, 0 forbidden OS/runtime deps)`,
      )
    }
  }

  if (failures.length > 0) {
    const details = failures
      .map((entry) => `  - ${entry.target}: ${entry.violations.join(', ')}`)
      .join('\n')
    throw new Error(`zero-OS dependency gate FAILED:\n${details}`)
  }

  console.log(`[zero-os-deps] ALL ${checks.length} TARGET/FEATURE CHECKS PASSED`)
}

export const WINDOWS_X64_TARGET = 'x86_64-pc-windows-msvc'
export const WINDOWS_X64_RUSTFLAGS_ENV = 'CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_RUSTFLAGS'
export const STATIC_CRT_RUSTFLAG = '-C target-feature=+crt-static'

/**
 * Pure-Node PE32+ (64-bit Windows DLL/.node) Import Directory parser for static-CRT verification.
 */
export function readPeImportedDlls(peBuffer) {
  if (!Buffer.isBuffer(peBuffer) || peBuffer.length < 0x100) {
    throw new Error('Invalid PE buffer: too small')
  }
  if (peBuffer.readUInt16LE(0) !== 0x5a4d) {
    throw new Error('Invalid PE buffer: missing MZ signature')
  }
  const peOffset = peBuffer.readUInt32LE(0x3c)
  if (peOffset + 24 > peBuffer.length || peBuffer.readUInt32LE(peOffset) !== 0x00004550) {
    throw new Error('Invalid PE buffer: missing PE signature')
  }
  const numSections = peBuffer.readUInt16LE(peOffset + 6)
  const sizeOfOptionalHeader = peBuffer.readUInt16LE(peOffset + 20)
  const optOffset = peOffset + 24
  const magic = peBuffer.readUInt16LE(optOffset)
  if (magic !== 0x20b) {
    throw new Error(`Unsupported PE optional header magic: 0x${magic.toString(16)}`)
  }
  const importRva = peBuffer.readUInt32LE(optOffset + 112 + 8)
  const importSize = peBuffer.readUInt32LE(optOffset + 112 + 12)
  if (importRva === 0 || importSize === 0) {
    return []
  }
  const secTableOffset = optOffset + sizeOfOptionalHeader
  const sections = []
  for (let i = 0; i < numSections; i += 1) {
    const off = secTableOffset + i * 40
    sections.push({
      virtualSize: peBuffer.readUInt32LE(off + 8),
      virtualAddress: peBuffer.readUInt32LE(off + 12),
      sizeOfRawData: peBuffer.readUInt32LE(off + 16),
      pointerToRawData: peBuffer.readUInt32LE(off + 20),
    })
  }
  const rvaToOffset = (rva) => {
    for (const s of sections) {
      const span = Math.max(s.virtualSize, s.sizeOfRawData)
      if (rva >= s.virtualAddress && rva < s.virtualAddress + span) {
        return s.pointerToRawData + (rva - s.virtualAddress)
      }
    }
    return null
  }
  let cursor = rvaToOffset(importRva)
  if (cursor === null) {
    return []
  }
  const dlls = []
  while (cursor + 20 <= peBuffer.length) {
    const nameRva = peBuffer.readUInt32LE(cursor + 12)
    const firstThunk = peBuffer.readUInt32LE(cursor + 16)
    if (nameRva === 0 && firstThunk === 0) {
      break
    }
    if (nameRva !== 0) {
      const nameOff = rvaToOffset(nameRva)
      if (nameOff !== null) {
        let end = nameOff
        while (end < peBuffer.length && peBuffer[end] !== 0) {
          end += 1
        }
        dlls.push(peBuffer.subarray(nameOff, end).toString('ascii'))
      }
    }
    cursor += 20
  }
  return dlls
}

const FORBIDDEN_DYNAMIC_VC_DLL_RE = /^(?:vcruntime140|msvcp140|concrt140)/i

export function assertNoDynamicVcRuntimeImports(peFilePath) {
  const importedDlls = readPeImportedDlls(readFileSync(peFilePath))
  const forbidden = importedDlls.filter((dll) => FORBIDDEN_DYNAMIC_VC_DLL_RE.test(dll))
  if (forbidden.length > 0) {
    throw new Error(
      `Dynamic MSVC runtime DLL imports detected in ${peFilePath}: ${forbidden.join(', ')}`,
    )
  }
  return { importedDlls }
}

export function applyTargetBuildEnv(baseEnv, targetTriple) {
  const env = { ...baseEnv }
  if (targetTriple !== WINDOWS_X64_TARGET) {
    return env
  }

  const targetKey =
    Object.keys(env).find((key) => key.toUpperCase() === WINDOWS_X64_RUSTFLAGS_ENV) ??
    WINDOWS_X64_RUSTFLAGS_ENV
  const globalKey = Object.keys(env).find((key) => key.toUpperCase() === 'RUSTFLAGS')
  const existingTargetFlags = (env[targetKey] ?? '').trim()
  const existingGlobalFlags = globalKey ? (env[globalKey] ?? '').trim() : ''
  const baseFlags = existingTargetFlags || existingGlobalFlags

  if (/(?:^|[\s,=])\+crt-static(?:$|[\s,])/.test(baseFlags)) {
    env[targetKey] = baseFlags
  } else {
    env[targetKey] = baseFlags ? `${baseFlags} ${STATIC_CRT_RUSTFLAG}` : STATIC_CRT_RUSTFLAG
  }

  return env
}

function buildNativeAddon(opts, targetSpec, cargoEnv, targetDir) {
  const args = ['build', '--manifest-path', MANIFEST_PATH, '-p', 'cyclekit-napi']
  if (opts.profile === 'release') {
    args.push('--release')
  }
  if (opts.noDefaultFeatures) {
    args.push('--no-default-features')
  }
  if (opts.locked) {
    args.push('--locked')
  }
  if (opts.target) {
    args.push('--target', opts.target)
  }

  const buildEnv = applyTargetBuildEnv(cargoEnv, targetSpec.triple)
  if (targetSpec.triple === WINDOWS_X64_TARGET) {
    const rustflagsKey =
      Object.keys(buildEnv).find((key) => key.toUpperCase() === WINDOWS_X64_RUSTFLAGS_ENV) ??
      WINDOWS_X64_RUSTFLAGS_ENV
    console.log(
      `[build-native] Target ${targetSpec.triple} static CRT: ${WINDOWS_X64_RUSTFLAGS_ENV}=${buildEnv[rustflagsKey]}`,
    )
  }

  console.log(`[build-native] Running: cargo ${args.join(' ')}`)
  const res = spawnSync('cargo', args, {
    cwd: NATIVE_DIR,
    env: buildEnv,
    stdio: 'inherit',
  })
  if (res.error) {
    throw res.error
  }
  if (res.status !== 0) {
    throw new Error(`cargo build -p cyclekit-napi failed with exit code ${res.status}`)
  }

  const builtLibPath = opts.target
    ? join(targetDir, opts.target, opts.profile, targetSpec.cargoLibName)
    : join(targetDir, opts.profile, targetSpec.cargoLibName)

  if (!existsSync(builtLibPath)) {
    throw new Error(`Expected built cdylib not found at ${builtLibPath}`)
  }

  mkdirSync(opts.outDir, { recursive: true })
  const artifactPath = join(opts.outDir, targetSpec.artifactName)
  // Remove previous binary first so macOS arm64 does not reuse an invalidated Mach-O inode.
  rmSync(artifactPath, { force: true })
  copyFileSync(builtLibPath, artifactPath)

  const sizeBytes = statSync(artifactPath).size
  assert.ok(sizeBytes > 0, `Copied artifact is empty: ${artifactPath}`)
  console.log(`[build-native] Wrote ${artifactPath} (${sizeBytes} bytes)`)
  return artifactPath
}

function parseStructuredNativeError(error, label) {
  assert.ok(error instanceof Error, `${label}: expected Error instance, got ${typeof error}`)
  let parsed
  try {
    parsed = JSON.parse(error.message)
  } catch (parseErr) {
    throw new Error(`${label}: expected JSON native error envelope, got "${error.message}"`, {
      cause: parseErr,
    })
  }
  assert.equal(typeof parsed.code, 'string', `${label}: error.code must be a string`)
  assert.equal(typeof parsed.stage, 'string', `${label}: error.stage must be a string`)
  assert.equal(typeof parsed.message, 'string', `${label}: error.message must be a string`)
  return parsed
}

async function assertRejectsWithCode(fn, expectedCode, label) {
  let thrown = null
  try {
    await fn()
  } catch (err) {
    thrown = err
  }
  assert.ok(thrown !== null, `${label}: expected rejection with code ${expectedCode}, but succeeded`)
  const parsed = parseStructuredNativeError(thrown, label)
  assert.equal(
    parsed.code,
    expectedCode,
    `${label}: expected code ${expectedCode}, got ${parsed.code} (${parsed.message})`,
  )
  return parsed
}

function assertThrowsWithCode(fn, expectedCode, label) {
  let thrown = null
  try {
    fn()
  } catch (err) {
    thrown = err
  }
  assert.ok(thrown !== null, `${label}: expected throw with code ${expectedCode}, but succeeded`)
  const parsed = parseStructuredNativeError(thrown, label)
  assert.equal(
    parsed.code,
    expectedCode,
    `${label}: expected code ${expectedCode}, got ${parsed.code} (${parsed.message})`,
  )
  return parsed
}

async function runSmokeTests(artifactPath, opts, targetSpec) {
  if (
    targetSpec.nodePlatform !== process.platform ||
    targetSpec.nodeArch !== process.arch
  ) {
    throw new Error(
      `Cannot run --smoke for cross-compiled target ${targetSpec.triple} on host ${process.platform}/${process.arch}`,
    )
  }

  assert.ok(
    existsSync(DEFAULT_CONFIG_PATH),
    `Expected runtime config file not found at ${DEFAULT_CONFIG_PATH}`,
  )

  const require = createRequire(import.meta.url)
  const addon = require(artifactPath)
  const fakeAdapterEnabled = !opts.noDefaultFeatures

  // 1. addonInfo() + compile-time feature gate verification
  assert.equal(typeof addon.addonInfo, 'function', 'addonInfo export must be a function')
  const info = addon.addonInfo()
  assert.equal(info.platform, targetSpec.nodePlatform, 'addonInfo.platform mismatch')
  assert.equal(info.arch, targetSpec.nodeArch, 'addonInfo.arch mismatch')
  assert.equal(typeof info.runtimeVersion, 'string', 'addonInfo.runtimeVersion must be string')
  assert.ok(info.runtimeVersion.length > 0, 'addonInfo.runtimeVersion must be non-empty')
  assert.equal(info.apiSchemaVersion, 1, 'addonInfo.apiSchemaVersion must be 1')
  assert.equal(info.configSchemaVersion, 2, 'addonInfo.configSchemaVersion must be 2')
  assert.equal(info.antPlusSupported, false, 'addonInfo.antPlusSupported must be false in M0')
  if ('fakeAdapterEnabled' in info) {
    assert.equal(
      info.fakeAdapterEnabled,
      fakeAdapterEnabled,
      'addonInfo.fakeAdapterEnabled must match --no-default-features',
    )
  }
  assert.equal(
    typeof addon.contractSamplePushFramesJson,
    fakeAdapterEnabled ? 'function' : 'undefined',
    `contractSamplePushFramesJson export presence must match fake-adapter=${fakeAdapterEnabled}`,
  )

  const host = new addon.CycleKitNativeHost()

  // 2. init(undefined) rejects with INVALID_INIT_OPTIONS & unknown adapter rejects with UNSUPPORTED_ADAPTER
  await assertRejectsWithCode(
    () => host.init(undefined),
    'INVALID_INIT_OPTIONS',
    'init(undefined)',
  )
  await assertRejectsWithCode(
    () => host.init(JSON.stringify({ configPath: DEFAULT_CONFIG_PATH, adapter: 'unknown-xyz' })),
    'UNSUPPORTED_ADAPTER',
    'init(adapter=unknown-xyz)',
  )

  if (fakeAdapterEnabled) {
    // 3. fake-adapter enabled: init -> ping -> health -> contractSamplePushFramesJson -> shutdown -> terminal lock
    const initSummary = JSON.parse(
      await host.init(JSON.stringify({ configPath: DEFAULT_CONFIG_PATH, adapter: 'fake' })),
    )
    assert.equal(initSummary.ready, true, 'init summary ready must be true')
    assert.equal(
      initSummary.runtime_api_schema_version,
      1,
      'init summary runtime_api_schema_version must be 1',
    )
    assert.match(
      initSummary.config_hash,
      /^sha256:[0-9a-f]{64}$/,
      'init summary config_hash must be sha256:<64-hex>',
    )

    assert.equal(host.ping(), 'pong', 'ping() must return pong')

    const healthSummary = JSON.parse(await host.health())
    assert.equal(healthSummary.ready, true, 'health().ready must be true')
    assert.equal(
      healthSummary.config_hash,
      initSummary.config_hash,
      'health().config_hash must match init summary',
    )

    const frames = JSON.parse(addon.contractSamplePushFramesJson())
    assert.ok(Array.isArray(frames) && frames.length >= 3, 'sample push frames must be non-empty array')

    const deltaFrame = frames.find((frame) => frame?.kind === 'telemetry_delta')
    assert.ok(deltaFrame, 'sample push frames must contain telemetry_delta')
    assert.equal('delta' in deltaFrame, false, 'telemetry_delta must be flat (no nested delta key)')
    assert.equal(typeof deltaFrame.seq, 'number', 'telemetry_delta.seq must be number')
    assert.equal(typeof deltaFrame.baseStateSeq, 'number', 'telemetry_delta.baseStateSeq must be camelCase number')
    assert.equal(typeof deltaFrame.monotonicMs, 'number', 'telemetry_delta.monotonicMs must be camelCase number')
    assert.equal(typeof deltaFrame.telemetry, 'object', 'telemetry_delta.telemetry must be object')
    assert.ok(deltaFrame.telemetry.power, 'telemetry_delta.telemetry.power must exist')
    assert.ok(
      deltaFrame.telemetry.raw_trainer_speed,
      'telemetry_delta.telemetry.raw_trainer_speed must exist',
    )

    const settledFrame = frames.find((frame) => frame?.kind === 'command_settled')
    assert.ok(settledFrame, 'sample push frames must contain command_settled')
    assert.equal(typeof settledFrame.settlement, 'object', 'command_settled.settlement must be nested object')
    assert.equal(
      typeof settledFrame.settlement.request_id,
      'string',
      'command_settled.settlement.request_id must be string',
    )
    assert.equal(
      settledFrame.settlement.outcome,
      'confirmed',
      'command_settled.settlement.outcome must be confirmed',
    )

    const shutdownResult = JSON.parse(await host.shutdown(3800))
    assert.equal(shutdownResult.safe, false, 'idle shutdown must honestly report safe: false')
    assert.equal(
      shutdownResult.release?.status,
      'unconfirmed',
      'idle shutdown must honestly report release.status === unconfirmed',
    )
    assert.equal(
      shutdownResult.shutdown?.trainer_disconnect_confirmed,
      false,
      'idle shutdown must report trainer_disconnect_confirmed === false',
    )
    assert.equal(
      shutdownResult.shutdown?.heart_rate_disconnect_confirmed,
      false,
      'idle shutdown must report heart_rate_disconnect_confirmed === false',
    )
    assert.equal(shutdownResult.budget_ms, 3800, 'shutdown budget_ms must echo 3800')

    assertThrowsWithCode(() => host.ping(), 'RUNTIME_STOPPED', 'post-shutdown ping()')
    await assertRejectsWithCode(() => host.health(), 'RUNTIME_STOPPED', 'post-shutdown health()')
    await assertRejectsWithCode(
      () => host.init(JSON.stringify({ configPath: DEFAULT_CONFIG_PATH, adapter: 'fake' })),
      'RUNTIME_STOPPED',
      'post-shutdown init()',
    )

    // 4. Separate lazy BLE host instance: init(ble) -> ping -> health -> honest shutdown -> RUNTIME_STOPPED (zero hardware calls!)
    const bleHost = new addon.CycleKitNativeHost()
    const bleInit = JSON.parse(
      await bleHost.init(JSON.stringify({ configPath: DEFAULT_CONFIG_PATH, adapter: 'ble' })),
    )
    assert.equal(bleInit.ready, true, 'lazy BLE init ready must be true')
    assert.equal(bleHost.ping(), 'pong', 'lazy BLE ping() must return pong')
    const bleHealth = JSON.parse(await bleHost.health())
    assert.equal(bleHealth.config_hash, bleInit.config_hash, 'lazy BLE health config_hash mismatch')
    const bleShutdown = JSON.parse(await bleHost.shutdown(3800))
    assert.equal(bleShutdown.safe, false, 'idle BLE shutdown must honestly report safe: false')
    assert.equal(bleShutdown.release?.status, 'unconfirmed', 'idle BLE release must be unconfirmed')
    assert.equal(bleShutdown.budget_ms, 3800, 'idle BLE shutdown budget_ms must echo 3800')
    assertThrowsWithCode(() => bleHost.ping(), 'RUNTIME_STOPPED', 'post-shutdown BLE ping()')
  } else {
    // 5. --no-default-features production build: adapter='fake' rejects with FAKE_ADAPTER_DISABLED,
    //    while lazy adapter='ble' initializes, responds to ping/health, and shuts down terminally!
    await assertRejectsWithCode(
      () => host.init(JSON.stringify({ configPath: DEFAULT_CONFIG_PATH, adapter: 'fake' })),
      'FAKE_ADAPTER_DISABLED',
      'init(adapter=fake) under --no-default-features',
    )

    const bleInit = JSON.parse(
      await host.init(JSON.stringify({ configPath: DEFAULT_CONFIG_PATH, adapter: 'ble' })),
    )
    assert.equal(bleInit.ready, true, 'prod lazy BLE init ready must be true')
    assert.equal(host.ping(), 'pong', 'prod lazy BLE ping() must return pong')
    const bleHealth = JSON.parse(await host.health())
    assert.equal(bleHealth.ready, true, 'prod lazy BLE health.ready must be true')
    assert.equal(bleHealth.config_hash, bleInit.config_hash, 'prod lazy BLE config_hash mismatch')

    const shutdownResult = JSON.parse(await host.shutdown(3800))
    assert.equal(shutdownResult.safe, false, 'production idle BLE shutdown must honestly report safe: false')
    assert.equal(
      shutdownResult.release?.status,
      'unconfirmed',
      'production idle BLE shutdown must honestly report release.status === unconfirmed',
    )
    assert.equal(shutdownResult.budget_ms, 3800, 'production shutdown budget_ms must echo 3800')
    assertThrowsWithCode(() => host.ping(), 'RUNTIME_STOPPED', 'post-shutdown ping() (prod)')
    await assertRejectsWithCode(
      () => host.init(JSON.stringify({ configPath: DEFAULT_CONFIG_PATH, adapter: 'ble' })),
      'RUNTIME_STOPPED',
      'post-shutdown init(ble) (prod)',
    )
  }

  // 6. In-process RigSim smoke (runs in both dev and --no-default-features builds; 0 OS BLE calls!):
  //    init(rigsim) -> auto_connect -> status -> ble boundary rejection -> confirmed safe shutdown.
  const rigsimTmpDir = mkdtempSync(join(tmpdir(), 'cyclestop-rigsim-smoke-'))
  try {
    const rigsimHost = new addon.CycleKitNativeHost()
    const rigsimInit = JSON.parse(
      await rigsimHost.init(
        JSON.stringify({
          configPath: DEFAULT_CONFIG_PATH,
          adapter: 'rigsim',
          userDataDir: rigsimTmpDir,
        }),
      ),
    )
    assert.equal(rigsimInit.ready, true, 'rigsim init ready must be true')
    const autoConn = JSON.parse(
      await rigsimHost.command('rigsim.auto_connect', JSON.stringify({ include_hr: true })),
    )
    assert.equal(autoConn.ok, true, 'rigsim.auto_connect must succeed')
    assert.equal(
      autoConn.trainer?.device_id,
      'rigsim:ftms-trainer-01',
      'rigsim trainer ID mismatch',
    )
    assert.equal(
      autoConn.heart_rate?.device_id,
      'rigsim:hr-strap-01',
      'rigsim HR ID mismatch',
    )
    const status = JSON.parse(await rigsimHost.command('rigsim.status', '{}'))
    assert.equal(status.trainer?.connected, true, 'rigsim trainer must be connected')
    assert.equal(status.heart_rate?.connected, true, 'rigsim HR must be connected')

    const rigsimShutdown = JSON.parse(await rigsimHost.shutdown(3800))
    assert.equal(
      rigsimShutdown.shutdown?.release_confirmed,
      true,
      'rigsim shutdown must confirm 3-step release',
    )
    assert.equal(rigsimShutdown.safe, true, 'rigsim shutdown must report safe=true')

    // Real BLE adapter MUST reject rigsim.* and rigsim:* IDs without touching OS BLE.
    const bleGuardHost = new addon.CycleKitNativeHost()
    await bleGuardHost.init(
      JSON.stringify({ configPath: DEFAULT_CONFIG_PATH, adapter: 'ble' }),
    )
    await assertRejectsWithCode(
      () => bleGuardHost.command('rigsim.status', '{}'),
      'RIGSIM_NOT_ACTIVE',
      'ble rejects rigsim.status',
    )
    await assertRejectsWithCode(
      () =>
        bleGuardHost.command(
          'devices.connect',
          JSON.stringify({ kind: 'trainer', device_id: 'rigsim:ftms-trainer-01' }),
        ),
      'RIGSIM_DEVICE_ID_FORBIDDEN_ON_BLE',
      'ble rejects rigsim:* device_id',
    )
    await bleGuardHost.shutdown(1000)
  } finally {
    rmSync(rigsimTmpDir, { recursive: true, force: true })
  }

  console.log(
    `[smoke] PASS ${targetSpec.artifactName} (platform=${info.platform}, arch=${info.arch}, fakeAdapterEnabled=${fakeAdapterEnabled}, rigsim=ok)`,
  )
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.help) {
    printHelp()
    return
  }

  const { env: cargoEnv, targetDir } = resolveCargoEnv()

  if (opts.checkZeroOsDeps) {
    runZeroOsDepsCheck(opts, cargoEnv)
    return
  }

  const targetSpec = resolveTargetSpec(opts.target)
  const artifactPath = buildNativeAddon(opts, targetSpec, cargoEnv, targetDir)

  if (opts.smoke) {
    await runSmokeTests(artifactPath, opts, targetSpec)
  }
}

const isDirectExecution =
  typeof process.argv[1] === 'string' && resolve(process.argv[1]) === __filename

if (isDirectExecution) {
  try {
    await main()
  } catch (err) {
    console.error(`[build-native] ERROR: ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  }
}
