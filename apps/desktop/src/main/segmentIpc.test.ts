import { expect, test } from 'vitest'
import { parseSegmentIntent, parseSegmentQuery } from './segmentIpc'

const intent = { accountScopeEpoch: 3, segmentId: 'csp-synth-short-climb', contentHash: 'sha256:' + 'a'.repeat(64),
  trainerDifficultyPercent: 50, baselineFtpWatts: 230, warmupEnabled: false, mode: 'sim' }

test('only accepts catalog identity and strict start settings, not renderer geometry', () => {
  expect(parseSegmentIntent(intent)).toEqual(intent)
  for (const patch of [{ segment: { profileGrid: {} } }, { segmentId: '../route' },
    { baselineFtpWatts: '230' }, { trainerDifficultyPercent: 50.5 }, { trainerDifficultyPercent: 101 },
    { warmupEnabled: 'false' }, { accountScopeEpoch: -1 }, { mode: 'erg' }]) {
    expect(() => parseSegmentIntent({ ...intent, ...patch })).toThrow()
  }
})

test('rejects out-of-domain filters and unknown Host sorters', () => {
  expect(parseSegmentQuery({ climbCategory: 'ROLLING', distanceBucket: 'GT_8_KM', sort: 'ASCENT_DESC' }))
    .toMatchObject({ climbCategory: 'ROLLING' })
  for (const query of [{ sort: 'constructor' }, { climbCategory: 'CAT_5' }, { distanceBucket: 'unknown' }, { search: 123 }]) {
    expect(() => parseSegmentQuery(query)).toThrow('INVALID_SEGMENT_QUERY')
  }
})
