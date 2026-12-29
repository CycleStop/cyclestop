import { isValidFtp } from '../shared/effectiveFtp'
import { climbCategoryLabels, isTrainerDifficulty, segmentDistanceLabels, segmentSortLabels, type CreateSegmentActivityIntent, type SegmentCatalogQuery } from '../shared/segmentContracts'
import { object } from './localJson'

export function parseSegmentId(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-z0-9-]{1,256}$/.test(value)) throw new Error('INVALID_SEGMENT_ID')
  return value
}

export function parseSegmentQuery(value: unknown): SegmentCatalogQuery {
  const query = object(value)
  if (!query || Object.keys(query).some(key => !['search', 'climbCategory', 'distanceBucket', 'sort'].includes(key)))
    throw new Error('INVALID_SEGMENT_QUERY')
  const { search, climbCategory, distanceBucket, sort } = query
  if ((search !== undefined && (typeof search !== 'string' || search.length > 256)) ||
      (climbCategory !== undefined && (typeof climbCategory !== 'string' || !Object.hasOwn(climbCategoryLabels, climbCategory))) ||
      (distanceBucket !== undefined && (typeof distanceBucket !== 'string' || !Object.hasOwn(segmentDistanceLabels, distanceBucket))) ||
      (sort !== undefined && (typeof sort !== 'string' || !Object.hasOwn(segmentSortLabels, sort))))
    throw new Error('INVALID_SEGMENT_QUERY')
  return query as SegmentCatalogQuery
}

export function parseSegmentIntent(value: unknown): CreateSegmentActivityIntent {
  const intent = object(value)
  if (!intent || Object.keys(intent).some(key => !['accountScopeEpoch', 'segmentId', 'contentHash',
    'baselineFtpWatts', 'trainerDifficultyPercent', 'warmupEnabled', 'mode'].includes(key)))
    throw new Error('INVALID_SEGMENT_INTENT')
  const { accountScopeEpoch, contentHash, baselineFtpWatts, trainerDifficultyPercent, warmupEnabled, mode } = intent
  if (typeof accountScopeEpoch !== 'number' || !Number.isSafeInteger(accountScopeEpoch) || accountScopeEpoch < 0 ||
      typeof contentHash !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(contentHash) ||
      !isValidFtp(baselineFtpWatts) || !isTrainerDifficulty(trainerDifficultyPercent) ||
      typeof warmupEnabled !== 'boolean' || (mode !== 'sim' && mode !== 'free_ride'))
    throw new Error('INVALID_SEGMENT_INTENT')
  return { accountScopeEpoch, segmentId: parseSegmentId(intent.segmentId), contentHash, baselineFtpWatts,
    trainerDifficultyPercent, warmupEnabled, mode }
}
