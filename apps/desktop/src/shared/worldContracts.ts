import type { CanonicalSegmentDefinition } from './segmentContracts'

export type CanonicalWorldDefinition = {
  schemaVersion: 1
  id: string
  revision: number
  name: string
  geoAnchor: Omit<CanonicalSegmentDefinition['geoAnchor'], 'hasRealGeoPath'>
  landmarks: Record<string, number> & { totalWorldMeters: number }
  profileGrid: CanonicalSegmentDefinition['profileGrid']
  contentHash: string
}
