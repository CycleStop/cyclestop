import { expect, test } from 'vitest'
import { formatDuration } from './formatDuration'

test.each([
  [8.101927374955267, '0:00:08'], [59.6, '0:01:00'], [3661.4, '1:01:01'], [0, '0:00:00'],
  [-1, '0:00:00'], [NaN, '0:00:00'], [Infinity, '0:00:00'], [-Infinity, '0:00:00']
])(
  'formats ResultPage duration %s as %s', (seconds, expected) => {
    expect(formatDuration(seconds)).toBe(expected)
  }
)
