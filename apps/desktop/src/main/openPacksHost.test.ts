import { execFileSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  OpenPacksHostService,
  computeCanonicalPackDigest,
  loadOpenPacksHost,
  parseJsonStrictNoDuplicateKeys,
  resolveOpenPacksDirectory,
  resolvePackMode
} from './openPacksHost'
import { PreferencesStore } from './preferencesStore'
import { loadSegmentCatalogWithOpenPacks } from './segmentCatalogService'
import { CatalogService } from './catalogService'
import type { PackManifest } from '../shared/openPacks'

const REPO_ROOT = resolve(import.meta.dirname, '../../../..')
const PREPARE_SCRIPT = resolve(REPO_ROOT, 'scripts/prepare_demo_packs.py')
const DEMO_ROOT = resolve(REPO_ROOT, 'content/demo')
const OFFICIAL_SEGMENTS_DIR = resolve(REPO_ROOT, 'apps/desktop/resources/segments')

function prepareDemoPacksInto(outDir: string, rootDir = DEMO_ROOT) {
  const python = process.env.CYCLESTOP_PYTHON || (process.platform === 'win32' ? 'python' : 'python3.12')
  execFileSync(python, [PREPARE_SCRIPT, '--out', outDir, '--root', rootDir], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  })
}

describe('Main-process OpenPacksHost & SegmentCatalogService generated segments', () => {
  it('loads all 4-type / 5-pack demo output with exact packctl canonical digest verification and notices', async () => {
    const work = await mkdtemp(join(tmpdir(), 'cs-open-packs-host-'))
    try {
      const openPacksDir = join(work, 'open-packs')
      const localRoot = join(work, 'userData', 'packs', 'local')
      prepareDemoPacksInto(openPacksDir)

      const { snapshot, demoSegments } = await loadOpenPacksHost({
        openPacksDir,
        localPacksRoot: localRoot,
        mode: 'demo'
      })

      expect(snapshot.mode).toBe('demo')
      expect(snapshot.diagnostics.filter(d => d.severity === 'error')).toEqual([])
      expect(snapshot.packs).toHaveLength(5)
      expect(snapshot.packs.map(p => p.path).sort()).toEqual([
        'hud/minimal',
        'rider/basic',
        'scene/hairpins',
        'scene/short-climb',
        'skin/slate'
      ])
      expect(demoSegments.map(s => s.id).sort()).toEqual([
        'csp-synth-alpine-hairpins',
        'csp-synth-short-climb'
      ])
      const rootNotices = await readFile(resolve(REPO_ROOT, 'THIRD_PARTY_NOTICES.generated.txt'), 'utf8')
      expect(Buffer.byteLength(rootNotices, 'utf8')).toBeGreaterThan(0)
      expect(snapshot.thirdPartyNoticesText).toBe(rootNotices)
      expect(snapshot.thirdPartyNoticesSource).toBe('open-packs/THIRD_PARTY_NOTICES.generated.txt')

      // Demo mode SegmentCatalogService loads ONLY verified open-pack segments (never touches official dir)
      const demoCatalog = await loadSegmentCatalogWithOpenPacks({
        officialDirectory: join(work, 'nonexistent-official-segments'),
        openPackSegments: demoSegments,
        packMode: 'demo'
      })
      expect(demoCatalog.query().map(s => s.id).sort()).toEqual([
        'csp-synth-alpine-hairpins',
        'csp-synth-short-climb'
      ])
      for (const seg of demoCatalog.query()) {
        expect(seg.geoAnchor.hasRealGeoPath).toBe(false)
      }
      // Demo empty workout catalog works with zero official resources/workouts
      expect(
        CatalogService.empty().query({
          search: '',
          workoutFocus: '',
          durationBucket: '',
          kind: '',
          sort: 'DEFAULT'
        })
      ).toEqual([])
    } finally {
      await rm(work, { recursive: true, force: true })
    }
  })

  it('supports independent deletion of second scene (scene/hairpins) while keeping short-climb fully functional', async () => {
    const work = await mkdtemp(join(tmpdir(), 'cs-open-packs-single-scene-'))
    try {
      const demoCopy = join(work, 'demo-root')
      const openPacksDir = join(work, 'open-packs')
      const localRoot = join(work, 'userData', 'packs', 'local')
      await cp(DEMO_ROOT, demoCopy, { recursive: true })
      await rm(join(demoCopy, 'scene', 'hairpins'), { recursive: true, force: true })

      prepareDemoPacksInto(openPacksDir, demoCopy)
      const host = await OpenPacksHostService.create({
        openPacksDir,
        localPacksRoot: localRoot,
        mode: 'demo'
      })

      expect(host.getSnapshot().diagnostics.filter(d => d.severity === 'error')).toEqual([])
      expect(host.getSnapshot().packs).toHaveLength(4)
      expect(host.getSegments().map(s => s.id)).toEqual(['csp-synth-short-climb'])

      const shortSeg = host.getSegments()[0]!
      expect(host.validateSegmentLaunch({ segmentId: shortSeg.id, contentHash: shortSeg.contentHash })).toEqual({ ok: true })
      const badLaunch = host.validateSegmentLaunch({
        segmentId: 'csp-synth-alpine-hairpins',
        contentHash: shortSeg.contentHash
      })
      expect(badLaunch.ok).toBe(false)
    } finally {
      await rm(work, { recursive: true, force: true })
    }
  })

  it('loads valid sandboxed local skin pack, rejects local override, tampered hashes, duplicate JSON keys, oversized pre-read files, and unauthorized sources', async () => {
    const work = await mkdtemp(join(tmpdir(), 'cs-open-packs-local-'))
    try {
      const openPacksDir = join(work, 'open-packs')
      const localRoot = join(work, 'userData', 'packs', 'local')
      prepareDemoPacksInto(openPacksDir)

      // Duplicate JSON key detector (including unicode escape collision)
      expect(() => parseJsonStrictNoDuplicateKeys(Buffer.from('{"id":"a","id":"b"}', 'utf8'))).toThrow('JSON_DUPLICATE_KEY:id')
      expect(() => parseJsonStrictNoDuplicateKeys(Buffer.from('{"id":"a","\\u0069d":"b"}', 'utf8'))).toThrow('JSON_DUPLICATE_KEY:id')

      // 1. Valid local community creative skin from spec vectors
      const validSkinSrc = resolve(REPO_ROOT, 'spec/asset-packs/v0.1/vectors/valid/skin-community-creative')
      const validManifest = JSON.parse(await readFile(join(validSkinSrc, 'manifest.json'), 'utf8')) as PackManifest
      const validDest = join(localRoot, 'skin', validManifest.id, validManifest.version)
      await mkdir(validDest, { recursive: true })
      await cp(validSkinSrc, validDest, { recursive: true })

      // 2. Local pack attempting to override built-in demo skin/slate
      const demoSkinDir = join(openPacksDir, 'packs', 'skin', 'slate')
      const demoSkinManifest = JSON.parse(await readFile(join(demoSkinDir, 'manifest.json'), 'utf8')) as PackManifest
      const overrideDest = join(localRoot, 'skin', demoSkinManifest.id, demoSkinManifest.version)
      await mkdir(overrideDest, { recursive: true })
      await cp(demoSkinDir, overrideDest, { recursive: true })

      // 3. Tampered local HUD pack (modified hud.json without matching sha256)
      const validHudSrc = resolve(REPO_ROOT, 'spec/asset-packs/v0.1/vectors/valid/hud-minimal')
      const hudManifest = JSON.parse(await readFile(join(validHudSrc, 'manifest.json'), 'utf8')) as PackManifest
      const tamperedDest = join(localRoot, 'hud', hudManifest.id, hudManifest.version)
      await mkdir(tamperedDest, { recursive: true })
      await cp(validHudSrc, tamperedDest, { recursive: true })
      await writeFile(join(tamperedDest, 'hud.json'), '{"tampered":true}', 'utf8')

      // 4. Local skin pack with duplicate key in manifest.json
      const dupDest = join(localRoot, 'skin', 'community.dup.key', '1.0.0')
      await mkdir(dupDest, { recursive: true })
      await writeFile(
        join(dupDest, 'manifest.json'),
        '{"schemaVersion":"0.1.0","type":"skin","id":"community.dup.key","id":"evil"}',
        'utf8'
      )

      // 5. Local skin pack exceeding 1 MiB pre-read size limit (rejected via lstat before reading into RAM)
      const oversizedDest = join(localRoot, 'skin', 'community.huge.skin', '1.0.0')
      await mkdir(oversizedDest, { recursive: true })
      await cp(validSkinSrc, oversizedDest, { recursive: true })
      const hugeManifest = {
        ...validManifest,
        id: 'community.huge.skin',
        version: '1.0.0',
        files: [
          ...validManifest.files,
          { path: 'blob.bin', sha256: '0'.repeat(64), bytes: 1_200_000 }
        ]
      }
      await writeFile(join(oversizedDest, 'manifest.json'), JSON.stringify(hugeManifest), 'utf8')
      await writeFile(join(oversizedDest, 'blob.bin'), Buffer.alloc(1_200_000, 0x41))

      // 6. Unauthorized source injected into index.json + unallowlisted official pack
      const indexJsonPath = join(openPacksDir, 'index.json')
      const indexData = JSON.parse(await readFile(indexJsonPath, 'utf8')) as {
        schemaVersion: string
        packs: Array<Record<string, unknown>>
      }
      indexData.packs.push({
        source: 'local',
        path: 'skin/slate',
        digest: indexData.packs[0]?.digest
      })
      indexData.packs.push({
        source: 'official',
        path: 'skin/slate',
        digest: indexData.packs[0]?.digest
      })
      await writeFile(indexJsonPath, JSON.stringify(indexData), 'utf8')

      const { snapshot } = await loadOpenPacksHost({
        openPacksDir,
        localPacksRoot: localRoot,
        mode: 'demo'
      })

      const localSkins = snapshot.packs.filter(p => p.source === 'local' && p.manifest.type === 'skin')
      expect(localSkins).toHaveLength(1)
      expect(localSkins[0].manifest.id).toBe(validManifest.id)
      expect(localSkins[0].digest).toBe(computeCanonicalPackDigest(validManifest))

      const errorCodes = snapshot.diagnostics.map(d => d.code)
      expect(errorCodes).toContain('DEMO_PACK_OVERRIDE_FORBIDDEN')
      expect(errorCodes).toContain('PACK_FILE_HASH_MISMATCH')
      expect(errorCodes).toContain('MANIFEST_DUPLICATE_KEY')
      expect(errorCodes).toContain('PACK_SIZE_BUDGET_EXCEEDED')
      expect(errorCodes).toContain('INDEX_ENTRY_UNAUTHORIZED_SOURCE')
      expect(errorCodes).toContain('INDEX_ENTRY_OFFICIAL_BLOCKED_IN_DEMO')
    } finally {
      await rm(work, { recursive: true, force: true })
    }
  })

  it('enforces build-injected trustedOfficialDigests allowlist in official mode and rejects self-certified official packs', async () => {
    const work = await mkdtemp(join(tmpdir(), 'cs-open-packs-official-allowlist-'))
    try {
      const openPacksDir = join(work, 'open-packs')
      const localRoot = join(work, 'userData', 'packs', 'local')
      prepareDemoPacksInto(openPacksDir)

      // Mark skin/slate as source:'official' in index.json without putting its digest in allowlist
      const indexPath = join(openPacksDir, 'index.json')
      const rawIndex = JSON.parse(await readFile(indexPath, 'utf8')) as {
        schemaVersion: string
        packs: Array<{ source: string; path: string; digest: string }>
      }
      const skinEntry = rawIndex.packs.find(p => p.path === 'skin/slate')!
      skinEntry.source = 'official'
      await writeFile(indexPath, JSON.stringify(rawIndex), 'utf8')

      // Without allowlist injection -> rejected!
      const withoutAllow = await loadOpenPacksHost({
        openPacksDir,
        localPacksRoot: localRoot,
        mode: 'official'
      })
      expect(withoutAllow.snapshot.packs.some(p => p.path === 'skin/slate')).toBe(false)
      expect(withoutAllow.snapshot.diagnostics.some(d => d.code === 'OFFICIAL_TRUST_UNVERIFIED')).toBe(true)

      // With trusted build-time allowlist injection -> accepted!
      const withAllow = await loadOpenPacksHost({
        openPacksDir,
        localPacksRoot: localRoot,
        mode: 'official',
        trustedOfficialDigests: new Set([skinEntry.digest])
      })
      const trustedSkin = withAllow.snapshot.packs.find(p => p.path === 'skin/slate')
      expect(trustedSkin?.source).toBe('official')
      expect(withAllow.snapshot.trustedOfficialDigests).toContain(skinEntry.digest)
    } finally {
      await rm(work, { recursive: true, force: true })
    }
  })

  it('freezes openPacksHost.reload() when ride is starting/active and serializes concurrent reloads atomically', async () => {
    const work = await mkdtemp(join(tmpdir(), 'cs-open-packs-reload-'))
    try {
      const openPacksDir = join(work, 'open-packs')
      const localRoot = join(work, 'userData', 'packs', 'local')
      prepareDemoPacksInto(openPacksDir)

      const host = await OpenPacksHostService.create({
        openPacksDir,
        localPacksRoot: localRoot,
        mode: 'demo'
      })
      expect(host.getSnapshot().packs).toHaveLength(5)

      // Frozen ride rejects BEFORE mutating state (even if disk changed!)
      await rm(join(openPacksDir, 'packs', 'scene', 'hairpins'), { recursive: true, force: true })
      let commitCalled = false
      await expect(
        host.reload({
          canCommit: () => false,
          onCommit: () => {
            commitCalled = true
          }
        })
      ).rejects.toThrow('OPEN_PACKS_FROZEN_DURING_ACTIVITY')
      expect(commitCalled).toBe(false)
      expect(host.getSnapshot().packs).toHaveLength(5)
      expect(host.getSegments().map(s => s.id).sort()).toEqual([
        'csp-synth-alpine-hairpins',
        'csp-synth-short-climb'
      ])

      // Ride starting mid-reload (during async onCommit) also aborts cleanly with zero half-updated state
      let activeNow = false
      await expect(
        host.reload({
          canCommit: () => !activeNow,
          onCommit: async () => {
            activeNow = true
          }
        })
      ).rejects.toThrow('OPEN_PACKS_FROZEN_DURING_ACTIVITY')
      expect(host.getSnapshot().packs).toHaveLength(5)

      // Concurrent idle reloads serialize cleanly and atomically reflect the removal of hairpins
      const [r1, r2] = await Promise.all([
        host.reload({ canCommit: () => true }),
        host.reload({ canCommit: () => true })
      ])
      expect(r1.packs).toHaveLength(4)
      expect(r2.packs).toHaveLength(4)
      expect(host.getSegments().map(s => s.id)).toEqual(['csp-synth-short-climb'])
    } finally {
      await rm(work, { recursive: true, force: true })
    }
  })

  it('persists openPackSelections 5-tuple in PreferencesStore and enforces resolveOpenPacksDirectory boundaries', async () => {
    const root = await mkdtemp(join(tmpdir(), 'cs-open-packs-prefs-'))
    try {
      const store = new PreferencesStore(root)
      const key = {
        source: 'demo' as const,
        type: 'hud' as const,
        id: 'cn.cyclestop.demo.hud.minimal',
        version: '0.1.0',
        digest: `sha256:${'a'.repeat(64)}`
      }
      await store.update('guest', { openPackSelections: { hud: key } })
      const loaded = await new PreferencesStore(root).get('guest')
      expect(loaded.openPackSelections).toEqual({ hud: key })

      await expect(
        store.update('guest', {
          openPackSelections: { hud: { ...key, type: 'skin' } }
        })
      ).rejects.toThrow('INVALID_PREFERENCES')

      // Packaged mode unifies on <appPath>/out/open-packs (matching electron-builder files: out/**/* in app.asar),
      // strictly ignoring CYCLESTOP_OPEN_PACKS_DIR override and never falling back to resourcesPath/open-packs.
      expect(
        resolveOpenPacksDirectory({
          isPackaged: true,
          appPath: join(root, 'app.asar'),
          resourcesPath: join(root, 'packaged-resources'),
          env: { CYCLESTOP_OPEN_PACKS_DIR: join(root, 'attacker-dir') }
        })
      ).toBe(resolve(root, 'app.asar', 'out', 'open-packs'))

      // Packaged mode strictly obeys build-time mode constant and ignores runtime CYCLESTOP_PACK_MODE env overrides.
      expect(
        resolvePackMode({
          isPackaged: true,
          env: { CYCLESTOP_PACK_MODE: 'official' },
          buildModeOverride: 'demo'
        })
      ).toBe('demo')
      expect(
        resolvePackMode({
          isPackaged: true,
          env: { CYCLESTOP_PACK_MODE: 'demo' },
          buildModeOverride: 'official'
        })
      ).toBe('official')
      expect(
        resolvePackMode({
          isPackaged: false,
          env: { CYCLESTOP_PACK_MODE: 'demo' },
          buildModeOverride: 'official'
        })
      ).toBe('demo')

      // Unpackaged default strictly targets <appPath>/out/open-packs (never stale resources/open-packs)
      expect(
        resolveOpenPacksDirectory({
          isPackaged: false,
          appPath: join(root, 'desktop-app'),
          resourcesPath: join(root, 'resources'),
          env: {}
        })
      ).toBe(resolve(root, 'desktop-app', 'out', 'open-packs'))
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
