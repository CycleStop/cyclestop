import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { stageOpenPacksToOut } from '../../openPacksStagingPlugin'
import { OpenPacksHostService } from './openPacksHost'
import { loadSegmentCatalogWithOpenPacks, validateBuiltInSegment } from './segmentCatalogService'

const SHORT_CLIMB_ID = 'csp-synth-short-climb'
const ALPINE_HAIRPINS_ID = 'csp-synth-alpine-hairpins'

// Canonical public RFC 8785 JCS content hashes produced by public scripts/compile_segment.py
// (provenance.author='CycleStop', provenance.sourceId='cyclestop-cyclekit:<id>:r1').
const PUBLIC_SHORT_CLIMB_HASH = 'sha256:1d31a3f392f01a2896f42ba748a49c2a5c44e7222771ee36f9d40728bb4f9912'
const PUBLIC_ALPINE_HAIRPINS_HASH = 'sha256:1e44ac4759536eb1c3d8e40a769a4e2cb806d7607db665f53fbed3af1073a3e1'

describe('SegmentCatalogService (public demo packs & JCS hash/provenance invariants)', () => {
  it('loads verified demo synthetic segments with exact public JCS contentHash and CycleStop provenance', async () => {
    const work = await mkdtemp(join(tmpdir(), 'cs-public-seg-catalog-'))
    try {
      const stagedDir = join(work, 'out', 'open-packs')
      stageOpenPacksToOut({ packMode: 'demo', outOpenPacksDir: stagedDir })

      const host = await OpenPacksHostService.create({
        openPacksDir: stagedDir,
        localPacksRoot: join(work, 'packs', 'local'),
        mode: 'demo'
      })
      const catalog = await loadSegmentCatalogWithOpenPacks({
        officialDirectory: join(work, 'absent-official-segments'),
        openPackSegments: host.getSegments(),
        packMode: 'demo'
      })

      const short = catalog.get(SHORT_CLIMB_ID)
      const alpine = catalog.get(ALPINE_HAIRPINS_ID)
      expect(short).toBeTruthy()
      expect(alpine).toBeTruthy()

      expect(short?.contentHash).toBe(PUBLIC_SHORT_CLIMB_HASH)
      expect(alpine?.contentHash).toBe(PUBLIC_ALPINE_HAIRPINS_HASH)

      expect(short?.provenance).toEqual({
        source: 'BUILT_IN',
        author: 'CycleStop',
        sourceId: `cyclestop-cyclekit:${SHORT_CLIMB_ID}:r1`
      })
      expect(alpine?.provenance).toEqual({
        source: 'BUILT_IN',
        author: 'CycleStop',
        sourceId: `cyclestop-cyclekit:${ALPINE_HAIRPINS_ID}:r1`
      })

      expect(short?.geoAnchor.hasRealGeoPath).toBe(false)
      expect(alpine?.geoAnchor.hasRealGeoPath).toBe(false)

      // Tampering with contentHash MUST fail validation
      const tampered = structuredClone(short!)
      tampered.name = 'Tampered Segment'
      expect(() => validateBuiltInSegment(tampered)).toThrow(/contentHash mismatch/)
    } finally {
      await rm(work, { recursive: true, force: true })
    }
  })

  it('remains functional when the optional second scene pack (hairpins) is removed', async () => {
    const work = await mkdtemp(join(tmpdir(), 'cs-public-seg-single-'))
    try {
      const stagedDir = join(work, 'out', 'open-packs')
      stageOpenPacksToOut({ packMode: 'demo', outOpenPacksDir: stagedDir })

      const host = await OpenPacksHostService.create({
        openPacksDir: stagedDir,
        localPacksRoot: join(work, 'packs', 'local'),
        mode: 'demo'
      })
      const onlyShort = host.getSegments().filter(s => s.id === SHORT_CLIMB_ID)
      const catalog = await loadSegmentCatalogWithOpenPacks({
        officialDirectory: join(work, 'absent-official-segments'),
        openPackSegments: onlyShort,
        packMode: 'demo'
      })
      expect(catalog.query().map(s => s.id)).toEqual([SHORT_CLIMB_ID])
      expect(catalog.get(SHORT_CLIMB_ID)?.contentHash).toBe(PUBLIC_SHORT_CLIMB_HASH)
    } finally {
      await rm(work, { recursive: true, force: true })
    }
  })

  it('excludes synthetic demo climbs in official mode while preserving official world-bound segments', async () => {
    const work = await mkdtemp(join(tmpdir(), 'cs-official-no-synth-'))
    try {
      const stagedDir = join(work, 'out', 'open-packs')
      stageOpenPacksToOut({ packMode: 'demo', outOpenPacksDir: stagedDir })

      const demoHost = await OpenPacksHostService.create({
        openPacksDir: stagedDir,
        localPacksRoot: join(work, 'packs', 'local'),
        mode: 'demo'
      })
      const demoSegments = demoHost.getSegments()
      expect(demoSegments.map(s => s.id).sort()).toEqual([ALPINE_HAIRPINS_ID, SHORT_CLIMB_ID])

      const officialWorldBound = structuredClone(demoSegments[0]!)
      officialWorldBound.id = 'official-sample-route'
      officialWorldBound.worldBinding = {
        worldId: 'official-sample-world',
        direction: 1,
        leadInWorldMeters: 0,
        startWorldMeters: officialWorldBound.trackBounds.segmentStartMeters,
        endWorldMeters: officialWorldBound.trackBounds.segmentEndMeters
      }

      const officialCatalog = await loadSegmentCatalogWithOpenPacks({
        officialDirectory: join(work, 'unused'),
        openPackSegments: demoSegments,
        packMode: 'official',
        loadOfficial: async () =>
          (await import('./segmentCatalogService')).SegmentCatalogService.fromSegments([
            officialWorldBound,
            ...demoSegments
          ])
      })

      const ids = officialCatalog.query().map(s => s.id)
      expect(ids).toEqual(['official-sample-route'])
      expect(ids).not.toContain(SHORT_CLIMB_ID)
      expect(ids).not.toContain(ALPINE_HAIRPINS_ID)
    } finally {
      await rm(work, { recursive: true, force: true })
    }
  })
})
