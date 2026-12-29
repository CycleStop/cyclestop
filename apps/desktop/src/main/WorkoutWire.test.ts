import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { CatalogService, durationBucket } from './catalogService'
import { RemoteOfficialCatalogAdapter } from './officialCatalogSync'
import { writeLocalJson } from './localJson'
import { legacyLoadKey, normalizeLoad } from './WorkoutWire'

function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  if (value && typeof value === 'object') {
    const fields = value as Record<string, unknown>
    return '{' + Object.keys(fields).sort().map(k => JSON.stringify(k) + ':' + canonical(fields[k])).join(',') + '}'
  }
  return JSON.stringify(value)
}

it.each(['original', 'conflict', 'wrong-hash', 'noncanonical'])('checks raw catalog bytes before projection (%s)', async mode => {
  const root = await mkdtemp(join(tmpdir(), 'catalog-'))
  try {
    const { contentHash: _, ...workout } = CatalogService.demoDefault().get('demo-erg-basics')!
    const { trainingLoad, ...metrics } = workout.metrics
    const wire = { ...workout, provenance: { ...workout.provenance, source: 'CLOUD_OFFICIAL' },
      metrics: { ...metrics, [legacyLoadKey]: trainingLoad, ...(mode === 'conflict' ? { trainingLoad: 99 } : {}) } }
    const canonicalPayload = canonical(wire) + (mode === 'noncanonical' ? ' ' : '')
    const contentHash = 'sha256:' + createHash('sha256').update(mode === 'wrong-hash' ? 'altered' : canonicalPayload).digest('hex')
    const updatedAt = '2025-01-02T03:04:05Z'
    const item = { workoutId: workout.id, revision: workout.revision, contentHash, name: workout.name,
      nameSortKey: 'demo', keyStructure: workout.keyStructure, description: workout.description,
      ...workout.classification, ...metrics, [legacyLoadKey]: trainingLoad,
      durationBucket: durationBucket(metrics.durationSeconds), updatedAt }
    const path = join(root, 'catalog-cache', 'official', 'active.json')
    await writeLocalJson(path, { version: 1, origin: 'https://example.org', catalogVersion: 'v1',
      syncedAt: updatedAt, lastCheckedAt: updatedAt, entries: [{ item, canonicalPayload }] })
    const bytes = await readFile(path)
    const catalog = CatalogService.empty()
    await new RemoteOfficialCatalogAdapter({ userData: root, catalog, publish: () => {} }).restore()
    const result = catalog.get(workout.id)
    if (mode === 'original') {
      expect(result?.metrics).toEqual(workout.metrics)
      expect(result?.contentHash).toBe(contentHash)
    } else expect(result).toBeNull()
    expect(await readFile(path)).toEqual(bytes)
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('accepts equivalent dual fields and rejects conflicting index values', () => {
  expect(normalizeLoad({ trainingLoad: 42, [legacyLoadKey]: 42 })).toEqual({ trainingLoad: 42 })
  expect(() => normalizeLoad({ trainingLoad: 42, [legacyLoadKey]: 21 })).toThrow()
})
