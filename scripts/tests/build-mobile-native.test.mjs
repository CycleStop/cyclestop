import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'

import {
  ABI_TO_TARGET,
  PAGE_SIZE_16K,
  REQUIRED_16K_LINK_FLAG,
  buildBindgenArgs,
  buildCargoNdkEnv,
  detectAndroidToolchain,
  ensureRustTargetInstalled,
  parseArgs,
  parseElf64ProgramHeaders,
  verifyApkZipalign,
  verifyElf16KbAlignmentBuffer,
  verifyElf16KbAlignmentFile,
} from '../build-mobile-native.mjs'
import {
  ZERO_OS_MOBILE_TARGETS,
  ZERO_OS_TARGETS,
  ZERO_OS_UNIFFI_TARGETS,
  buildZeroOsChecks,
  isForbiddenCrate,
  scanCargoTreeForForbiddenCrates,
} from '../build-native.mjs'

/**
 * Helper to synthesize a minimal valid ELF64 binary buffer with custom Program Headers.
 */
function buildSyntheticElf64({
  littleEndian = true,
  machine = 183, // EM_AARCH64
  eiClass = 2,
  phentsize = 56,
  segments = [],
} = {}) {
  const ehdrSize = 64
  const phoff = ehdrSize
  const totalSize = ehdrSize + segments.length * phentsize
  const buf = Buffer.alloc(totalSize, 0)

  // e_ident: 0x7f 'E' 'L' 'F'
  buf[0] = 0x7f
  buf[1] = 0x45
  buf[2] = 0x4c
  buf[3] = 0x46
  buf[4] = eiClass
  buf[5] = littleEndian ? 1 : 2
  buf[6] = 1 // EV_CURRENT

  const writeU16 = (offset, val) =>
    littleEndian ? buf.writeUInt16LE(val, offset) : buf.writeUInt16BE(val, offset)
  const writeU32 = (offset, val) =>
    littleEndian ? buf.writeUInt32LE(val, offset) : buf.writeUInt32BE(val, offset)
  const writeU64 = (offset, val) =>
    littleEndian ? buf.writeBigUInt64LE(BigInt(val), offset) : buf.writeBigUInt64BE(BigInt(val), offset)

  writeU16(16, 3) // ET_DYN
  writeU16(18, machine)
  writeU32(20, 1) // EV_CURRENT
  writeU64(32, phoff) // e_phoff
  writeU16(52, ehdrSize) // e_ehsize
  writeU16(54, phentsize) // e_phentsize
  writeU16(56, segments.length) // e_phnum

  segments.forEach((seg, idx) => {
    const base = phoff + idx * phentsize
    writeU32(base + 0, seg.pType ?? 1) // PT_LOAD = 1
    writeU32(base + 4, seg.pFlags ?? 5)
    writeU64(base + 8, seg.pOffset ?? 0)
    writeU64(base + 16, seg.pVaddr ?? 0)
    writeU64(base + 24, seg.pPaddr ?? 0)
    writeU64(base + 32, seg.pFilesz ?? 0x1000)
    writeU64(base + 40, seg.pMemsz ?? 0x1000)
    writeU64(base + 48, seg.pAlign ?? PAGE_SIZE_16K)
  })

  return buf
}

test('ELF64 16KB alignment passes for valid little-endian AArch64 binary with 16KB and 64KB PT_LOAD segments', () => {
  const buf = buildSyntheticElf64({
    littleEndian: true,
    machine: 183,
    segments: [
      { pType: 1, pOffset: 0x0, pVaddr: 0x0, pAlign: 16384 },
      { pType: 1, pOffset: 0x4000, pVaddr: 0x14000, pAlign: 16384 },
      { pType: 1, pOffset: 0x10000, pVaddr: 0x30000, pAlign: 65536 },
      // Non-PT_LOAD segment (e.g. PT_DYNAMIC = 2) with 8-byte alignment must be ignored
      { pType: 2, pOffset: 0x120, pVaddr: 0x120, pAlign: 8 },
    ],
  })

  const parsed = parseElf64ProgramHeaders(buf)
  assert.equal(parsed.endianness, 'little')
  assert.equal(parsed.machine, 183)
  assert.equal(parsed.segments.length, 4)
  assert.equal(parsed.loadSegments.length, 3)

  const report = verifyElf16KbAlignmentBuffer(buf, { expectedMachine: 183 })
  assert.equal(report.ok, true)
  assert.deepEqual(report.violations, [])
  assert.equal(report.loadSegments.length, 3)
})

test('ELF64 16KB alignment supports big-endian ELF64 headers', () => {
  const buf = buildSyntheticElf64({
    littleEndian: false,
    machine: 183,
    segments: [{ pType: 1, pOffset: 0x4000, pVaddr: 0x8000, pAlign: 16384 }],
  })
  const report = verifyElf16KbAlignmentBuffer(buf, { expectedMachine: 183 })
  assert.equal(report.ok, true)
  assert.equal(report.endianness, 'big')
})

test('ELF64 16KB alignment fails when any PT_LOAD segment has 4KB (4096) p_align', () => {
  const buf = buildSyntheticElf64({
    machine: 183,
    segments: [
      { pType: 1, pOffset: 0x0, pVaddr: 0x0, pAlign: 16384 },
      { pType: 1, pOffset: 0x1000, pVaddr: 0x1000, pAlign: 4096 },
    ],
  })
  const report = verifyElf16KbAlignmentBuffer(buf, { expectedMachine: 183 })
  assert.equal(report.ok, false)
  assert.equal(report.violations.length, 1)
  assert.match(report.violations[0], /PT_LOAD\[1\].*4096/)
})

test('ELF64 16KB alignment fails when p_offset and p_vaddr are not congruent mod 16384', () => {
  const buf = buildSyntheticElf64({
    machine: 183,
    segments: [{ pType: 1, pOffset: 0x1000, pVaddr: 0x2000, pAlign: 16384 }],
  })
  const report = verifyElf16KbAlignmentBuffer(buf)
  assert.equal(report.ok, false)
  assert.match(report.violations[0], /not congruent modulo 16384/)
})

test('ELF64 16KB alignment fails on wrong machine, zero PT_LOAD, non-ELF, ELF32, or truncated file', () => {
  const wrongMachine = buildSyntheticElf64({
    machine: 62, // EM_X86_64
    segments: [{ pType: 1, pOffset: 0, pVaddr: 0, pAlign: 16384 }],
  })
  const machineReport = verifyElf16KbAlignmentBuffer(wrongMachine, { expectedMachine: 183 })
  assert.equal(machineReport.ok, false)
  assert.match(machineReport.violations[0], /Unexpected ELF machine 62/)

  const noLoad = buildSyntheticElf64({
    segments: [{ pType: 2, pOffset: 0, pVaddr: 0, pAlign: 8 }],
  })
  const noLoadReport = verifyElf16KbAlignmentBuffer(noLoad)
  assert.equal(noLoadReport.ok, false)
  assert.match(noLoadReport.violations[0], /0 PT_LOAD/)

  assert.throws(() => parseElf64ProgramHeaders(Buffer.from('not-an-elf-binary-at-all-pad'.repeat(4))), /Invalid ELF magic/)

  const elf32 = buildSyntheticElf64({ eiClass: 1, segments: [{ pType: 1, pAlign: 16384 }] })
  assert.throws(() => parseElf64ProgramHeaders(elf32), /ELFCLASS64/)

  assert.throws(() => parseElf64ProgramHeaders(Buffer.alloc(32)), /File too small/)
})

test('verifyElf16KbAlignmentFile reads a temporary .so file from disk', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cyclekit-elf-test-'))
  try {
    const soPath = join(dir, 'libcyclekit_mobile.so')
    writeFileSync(
      soPath,
      buildSyntheticElf64({
        machine: 183,
        segments: [{ pType: 1, pOffset: 0, pVaddr: 0, pAlign: 16384 }],
      }),
    )
    const report = verifyElf16KbAlignmentFile(soPath, { expectedMachine: 183 })
    assert.equal(report.ok, true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('parseArgs handles defaults, all documented flags, and rejects invalid arguments', () => {
  const cwd = '/tmp/work'
  const defaults = parseArgs([], { cwd })
  assert.equal(defaults.profile, 'debug')
  assert.equal(defaults.abi, 'arm64-v8a')
  assert.equal(defaults.locked, false)
  assert.equal(defaults.checkEnv, false)
  assert.equal(defaults.skipBindgen, false)
  assert.equal(defaults.verifyElf, null)
  assert.equal(defaults.apk, null)

  const custom = parseArgs(
    [
      '--profile',
      'release',
      '--abi=arm64-v8a',
      '--locked',
      '--check-env',
      '--skip-bindgen',
      '--verify-elf',
      'out/libcyclekit_mobile.so',
      '--apk=out/app-debug.apk',
      '--android-dir',
      'custom/android',
    ],
    { cwd },
  )
  assert.equal(custom.profile, 'release')
  assert.equal(custom.abi, 'arm64-v8a')
  assert.equal(custom.locked, true)
  assert.equal(custom.checkEnv, true)
  assert.equal(custom.skipBindgen, true)
  assert.equal(custom.verifyElf, resolve(cwd, 'out/libcyclekit_mobile.so'))
  assert.equal(custom.apk, resolve(cwd, 'out/app-debug.apk'))
  assert.equal(custom.androidDir, resolve(cwd, 'custom/android'))

  assert.throws(() => parseArgs(['--profile', 'fast']), /Invalid --profile/)
  assert.throws(() => parseArgs(['--abi', 'mips64']), /Unsupported --abi/)
  assert.throws(() => parseArgs(['--verify-elf']), /Missing value for --verify-elf/)
  assert.throws(() => parseArgs(['--apk']), /Missing value for --apk/)
  assert.throws(() => parseArgs(['--unknown-flag']), /Unknown CLI argument/)
})

test('detectAndroidToolchain resolves env vars, macOS default SDK, and Homebrew fallback with NDK r27+ version sorting', () => {
  // Case 1: Homebrew commandlinetools fallback with multiple NDK & build-tools versions
  const hbRoot = '/opt/homebrew/share/android-commandlinetools'
  const existing = new Set([
    hbRoot,
    `${hbRoot}/platform-tools`,
    `${hbRoot}/platform-tools/adb`,
    `${hbRoot}/build-tools`,
    `${hbRoot}/build-tools/34.0.0/zipalign`,
    `${hbRoot}/build-tools/35.0.0/zipalign`,
    `${hbRoot}/ndk`,
    `${hbRoot}/ndk/26.3.11579264`,
    `${hbRoot}/ndk/27.2.12479018`,
    `${hbRoot}/ndk/27.2.12479018/source.properties`,
    `${hbRoot}/cmdline-tools`,
    `${hbRoot}/cmdline-tools/latest/bin/sdkmanager`,
  ])
  const dirs = {
    [`${hbRoot}/build-tools`]: ['34.0.0', '35.0.0'],
    [`${hbRoot}/ndk`]: ['26.3.11579264', '27.2.12479018'],
    [`${hbRoot}/cmdline-tools`]: ['latest'],
  }

  const tc1 = detectAndroidToolchain({
    env: { PATH: '/usr/bin' },
    homeDir: '/Users/tester',
    platform: 'darwin',
    existsSync: (p) => existing.has(p),
    readdirSync: (p) => dirs[p] ?? [],
    readFileSync: () => 'Pkg.Desc = Android NDK\nPkg.Revision = 27.2.12479018\n',
  })
  assert.equal(tc1.sdkRoot, hbRoot)
  assert.equal(tc1.ndkRoot, `${hbRoot}/ndk/27.2.12479018`)
  assert.equal(tc1.ndkVersion, '27.2.12479018')
  assert.equal(tc1.ndkMajor, 27)
  assert.equal(tc1.ndkMeetsR27, true)
  assert.equal(tc1.buildToolsVersion, '35.0.0')
  assert.equal(tc1.zipalignPath, `${hbRoot}/build-tools/35.0.0/zipalign`)
  assert.equal(tc1.adbPath, `${hbRoot}/platform-tools/adb`)
  assert.equal(tc1.sdkmanagerPath, `${hbRoot}/cmdline-tools/latest/bin/sdkmanager`)

  // Case 2: Explicit ANDROID_HOME + older ANDROID_NDK_HOME r26 fails r27 gate
  const envSdk = '/custom/sdk'
  const envNdk = '/custom/ndk/26.1.10909125'
  const existing2 = new Set([envSdk, `${envSdk}/platforms`, envNdk])
  const tc2 = detectAndroidToolchain({
    env: { ANDROID_HOME: envSdk, ANDROID_NDK_HOME: envNdk, PATH: '' },
    homeDir: '/Users/tester',
    platform: 'darwin',
    existsSync: (p) => existing2.has(p),
    readdirSync: () => [],
    readFileSync: () => '',
  })
  assert.equal(tc2.sdkRoot, envSdk)
  assert.equal(tc2.ndkRoot, envNdk)
  assert.equal(tc2.ndkMajor, 26)
  assert.equal(tc2.ndkMeetsR27, false)
})

test('buildCargoNdkEnv injects 16KB page-size linker flag once without overwriting existing flags', () => {
  const abiSpec = ABI_TO_TARGET['arm64-v8a']
  const env = buildCargoNdkEnv({
    baseEnv: {
      PATH: '/usr/bin',
      [abiSpec.rustflagsEnvKey]: '-C opt-level=3',
    },
    toolchain: {
      sdkRoot: '/opt/sdk',
      ndkRoot: '/opt/sdk/ndk/27.2.12479018',
    },
    abiSpec,
  })
  assert.equal(env.ANDROID_HOME, '/opt/sdk')
  assert.equal(env.ANDROID_NDK_HOME, '/opt/sdk/ndk/27.2.12479018')
  assert.equal(
    env[abiSpec.rustflagsEnvKey],
    `-C opt-level=3 ${REQUIRED_16K_LINK_FLAG}`,
  )

  // Calling again does not duplicate the flag
  const env2 = buildCargoNdkEnv({
    baseEnv: env,
    toolchain: { sdkRoot: '/opt/sdk', ndkRoot: '/opt/sdk/ndk/27.2.12479018' },
    abiSpec,
  })
  assert.equal(env2[abiSpec.rustflagsEnvKey], env[abiSpec.rustflagsEnvKey])
})

test('buildBindgenArgs constructs UniFFI Kotlin generation command with optional feature and --locked', () => {
  const args = buildBindgenArgs({
    manifestPath: '/repo/native/Cargo.toml',
    libraryPath: '/repo/apps/android/app/src/main/jniLibs/arm64-v8a/libcyclekit_mobile.so',
    outDir: '/repo/apps/android/app/src/main/java',
    locked: true,
    bindgenFeature: 'bindgen-cli',
  })
  assert.deepEqual(args, [
    'run',
    '--manifest-path',
    '/repo/native/Cargo.toml',
    '-p',
    'cyclekit-mobile',
    '--features',
    'bindgen-cli',
    '--locked',
    '--bin',
    'uniffi-bindgen',
    '--',
    'generate',
    '--library',
    '/repo/apps/android/app/src/main/jniLibs/arm64-v8a/libcyclekit_mobile.so',
    '--language',
    'kotlin',
    '--out-dir',
    '/repo/apps/android/app/src/main/java',
    '--no-format',
  ])
})

test('verifyApkZipalign invokes zipalign -c -P 16 4 and strictly enforces exit code 0', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cyclekit-apk-test-'))
  try {
    const apkPath = join(dir, 'app-debug.apk')
    writeFileSync(apkPath, Buffer.from('PK\x03\x04dummy'))

    let captured = null
    const passRes = verifyApkZipalign(apkPath, {
      toolchain: { zipalignPath: '/sdk/build-tools/35.0.0/zipalign' },
      runner: (cmd, args) => {
        captured = { cmd, args }
        return { status: 0, stdout: 'Verification succesful\n', stderr: '' }
      },
    })
    assert.equal(passRes.ok, true)
    assert.deepEqual(captured, {
      cmd: '/sdk/build-tools/35.0.0/zipalign',
      args: ['-c', '-P', '16', '4', apkPath],
    })

    assert.throws(
      () =>
        verifyApkZipalign(apkPath, {
          toolchain: { zipalignPath: '/sdk/build-tools/35.0.0/zipalign' },
          runner: () => ({ status: 1, stdout: '', stderr: 'Verification FAILED' }),
        }),
      /zipalign -c -P 16 4 FAILED/,
    )

    assert.throws(
      () => verifyApkZipalign(apkPath, { toolchain: { zipalignPath: null } }),
      /zipalign not found/,
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('build-native.mjs zero-OS gate includes aarch64-linux-android and cyclekit-mobile 4-target checks', () => {
  assert.ok(ZERO_OS_TARGETS.includes('aarch64-linux-android'))
  assert.ok(ZERO_OS_UNIFFI_TARGETS.includes('aarch64-linux-android'))
  assert.deepEqual(ZERO_OS_MOBILE_TARGETS, [
    'aarch64-linux-android',
    'aarch64-apple-ios',
    'aarch64-apple-ios-sim',
    'aarch64-apple-darwin',
  ])

  const withoutMobile = buildZeroOsChecks({ includeCycleKitMobile: false })
  assert.equal(
    withoutMobile.length,
    ZERO_OS_TARGETS.length + ZERO_OS_UNIFFI_TARGETS.length,
  )
  assert.equal(
    withoutMobile.some((c) => c.pkg === 'cyclekit-mobile'),
    false,
  )

  const withMobile = buildZeroOsChecks({ includeCycleKitMobile: true })
  const mobileChecks = withMobile.filter((c) => c.pkg === 'cyclekit-mobile')
  assert.equal(mobileChecks.length, 4)
  assert.deepEqual(
    mobileChecks.map((c) => c.target),
    ZERO_OS_MOBILE_TARGETS,
  )

  // Forbidden crate scanner checks
  for (const forbidden of [
    'tokio',
    'tokio-util',
    'btleplug',
    'core-foundation',
    'core-foundation-sys',
    'windows-sys',
    'objc2',
    'objc2-foundation',
    'napi',
    'napi-derive',
  ]) {
    assert.equal(isForbiddenCrate(forbidden), true, `${forbidden} must be forbidden`)
  }
  assert.equal(isForbiddenCrate('cyclekit-core'), false)
  assert.equal(isForbiddenCrate('uniffi'), false)

  const scanClean = scanCargoTreeForForbiddenCrates('cyclekit-mobile v0.1.0\ncyclekit-core v0.1.0\nuniffi v0.33.0\n')
  assert.equal(scanClean.violations.size, 0)
  assert.equal(scanClean.crates.size, 3)

  const scanDirty = scanCargoTreeForForbiddenCrates('cyclekit-mobile v0.1.0\ntokio v1.40.0\nbtleplug v0.11.0\n')
  assert.deepEqual([...scanDirty.violations].sort(), ['btleplug', 'tokio'])
})

test('ensureRustTargetInstalled checks rustup on demand and rust-toolchain.toml omits Android target', () => {
  const okProbe = () => ({
    ok: true,
    output: 'aarch64-apple-darwin\naarch64-linux-android\n',
  })
  assert.equal(ensureRustTargetInstalled('aarch64-linux-android', {}, okProbe), true)

  const missingProbe = () => ({
    ok: true,
    output: 'aarch64-apple-darwin\naarch64-apple-ios\n',
  })
  assert.throws(
    () => ensureRustTargetInstalled('aarch64-linux-android', {}, missingProbe),
    /rustup target add aarch64-linux-android/,
  )

  const toolchainToml = readFileSync(
    resolve(import.meta.dirname, '..', '..', 'native', 'rust-toolchain.toml'),
    'utf8',
  )
  assert.equal(
    toolchainToml.includes('aarch64-linux-android'),
    false,
    'native/rust-toolchain.toml must not force desktop/CI machines to download Android stdlib',
  )
})
