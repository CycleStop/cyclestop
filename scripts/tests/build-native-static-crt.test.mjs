import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  applyTargetBuildEnv,
  STATIC_CRT_RUSTFLAG,
  WINDOWS_X64_RUSTFLAGS_ENV,
  WINDOWS_X64_TARGET,
} from '../build-native.mjs'
import {
  assertNoDynamicVcRuntimeImports,
  readPeImportedDlls,
} from '../build-native.mjs'

/**
 * Builds a minimal valid PE32+ binary in memory containing a `.idata` section
 * with an Import Directory listing the specified DLL names.
 */
function buildSyntheticPe64WithImports(dllNames) {
  const buf = Buffer.alloc(0x1000, 0)
  // DOS header
  buf.writeUInt16LE(0x5a4d, 0) // MZ
  const peOffset = 0x80
  buf.writeUInt32LE(peOffset, 0x3c)

  // PE signature
  buf.writeUInt32LE(0x00004550, peOffset) // PE\0\0

  // COFF header (20 bytes)
  buf.writeUInt16LE(0x8664, peOffset + 4) // AMD64
  buf.writeUInt16LE(1, peOffset + 6) // NumberOfSections = 1
  const sizeOfOptionalHeader = 240
  buf.writeUInt16LE(sizeOfOptionalHeader, peOffset + 20)

  // Optional header PE32+ (magic 0x20b)
  const optOffset = peOffset + 24
  buf.writeUInt16LE(0x20b, optOffset)
  buf.writeUInt32LE(16, optOffset + 108) // NumberOfRvaAndSizes = 16

  // DataDirectory[1] = Import Table at RVA 0x2000
  const dataDirOffset = optOffset + 112
  const importRva = 0x2000
  const importSize = (dllNames.length + 1) * 20
  buf.writeUInt32LE(importRva, dataDirOffset + 8)
  buf.writeUInt32LE(importSize, dataDirOffset + 12)

  // Section header 0 (.idata)
  const secOffset = optOffset + sizeOfOptionalHeader
  buf.write('.idata\0\0', secOffset, 'ascii')
  buf.writeUInt32LE(0x400, secOffset + 8) // VirtualSize
  buf.writeUInt32LE(0x2000, secOffset + 12) // VirtualAddress
  buf.writeUInt32LE(0x400, secOffset + 16) // SizeOfRawData
  buf.writeUInt32LE(0x400, secOffset + 20) // PointerToRawData

  // Write IMAGE_IMPORT_DESCRIPTOR entries at file offset 0x400
  let stringCursor = 0x400 + (dllNames.length + 1) * 20
  for (let i = 0; i < dllNames.length; i += 1) {
    const descOff = 0x400 + i * 20
    const nameRva = 0x2000 + (stringCursor - 0x400)
    buf.writeUInt32LE(nameRva, descOff + 12) // Name RVA
    buf.writeUInt32LE(0x2100, descOff + 16) // FirstThunk (non-zero)
    const nameBytes = Buffer.from(`${dllNames[i]}\0`, 'ascii')
    nameBytes.copy(buf, stringCursor)
    stringCursor += nameBytes.length
  }

  return buf
}

test('applyTargetBuildEnv injects +crt-static for x86_64-pc-windows-msvc and preserves existing flags', () => {
  const clean = applyTargetBuildEnv({ PATH: '/usr/bin' }, WINDOWS_X64_TARGET)
  assert.equal(clean[WINDOWS_X64_RUSTFLAGS_ENV], STATIC_CRT_RUSTFLAG)

  const withExistingTarget = applyTargetBuildEnv(
    { [WINDOWS_X64_RUSTFLAGS_ENV]: '-C opt-level=3' },
    WINDOWS_X64_TARGET,
  )
  assert.equal(
    withExistingTarget[WINDOWS_X64_RUSTFLAGS_ENV],
    `-C opt-level=3 ${STATIC_CRT_RUSTFLAG}`,
  )

  const withGlobalRustflags = applyTargetBuildEnv(
    { RUSTFLAGS: '-C link-arg=/DEBUG:NONE' },
    WINDOWS_X64_TARGET,
  )
  assert.equal(
    withGlobalRustflags[WINDOWS_X64_RUSTFLAGS_ENV],
    `-C link-arg=/DEBUG:NONE ${STATIC_CRT_RUSTFLAG}`,
  )

  const alreadyStatic = applyTargetBuildEnv(
    { [WINDOWS_X64_RUSTFLAGS_ENV]: '-C target-feature=+crt-static -C lto=thin' },
    WINDOWS_X64_TARGET,
  )
  assert.equal(
    alreadyStatic[WINDOWS_X64_RUSTFLAGS_ENV],
    '-C target-feature=+crt-static -C lto=thin',
  )

  const macEnv = applyTargetBuildEnv({ PATH: '/usr/bin' }, 'aarch64-apple-darwin')
  assert.equal(macEnv[WINDOWS_X64_RUSTFLAGS_ENV], undefined)
})

test('readPeImportedDlls & assertNoDynamicVcRuntimeImports detect VCRUNTIME140.dll / MSVCP140.dll', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cyclekit-pe-crt-test-'))
  try {
    const cleanPe = buildSyntheticPe64WithImports([
      'KERNEL32.dll',
      'BCRYPT.dll',
      'api-ms-win-crt-runtime-l1-1-0.dll',
    ])
    assert.deepEqual(readPeImportedDlls(cleanPe), [
      'KERNEL32.dll',
      'BCRYPT.dll',
      'api-ms-win-crt-runtime-l1-1-0.dll',
    ])

    const cleanPath = join(dir, 'clean.node')
    writeFileSync(cleanPath, cleanPe)
    const ok = assertNoDynamicVcRuntimeImports(cleanPath)
    assert.equal(ok.importedDlls.length, 3)

    const badVcRuntimePath = join(dir, 'bad-vcruntime.node')
    writeFileSync(
      badVcRuntimePath,
      buildSyntheticPe64WithImports(['KERNEL32.dll', 'VCRUNTIME140.dll']),
    )
    assert.throws(
      () => assertNoDynamicVcRuntimeImports(badVcRuntimePath),
      /VCRUNTIME140\.dll/i,
    )

    const badMsvcpPath = join(dir, 'bad-msvcp.node')
    writeFileSync(
      badMsvcpPath,
      buildSyntheticPe64WithImports(['KERNEL32.dll', 'MSVCP140.dll']),
    )
    assert.throws(
      () => assertNoDynamicVcRuntimeImports(badMsvcpPath),
      /MSVCP140\.dll/i,
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
