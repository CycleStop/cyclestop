import { describe, expect, test, vi } from 'vitest'

import { workoutCatalogClient } from './workoutCatalog'

describe('formal built-in catalog', () => {
  test('uses the Host catalog bridge and preserves Ramp and NoPowerTarget assets', async () => {
    vi.stubGlobal('window', { cycleStopDesktop: {
      catalogGet: async (id: string) => id === 'ftp-test-20' ? {
        id,
        classification: { workoutFocus: ['THRESHOLD'], kind: 'ASSESSMENT', catalogRank: 1 },
        steps: [
          { id: 'ramp', powerTarget: { basis: 'FTP_RATIO', shape: 'RAMP', start: .5, end: .8 } },
          { id: 'test', powerTarget: null, controlModePreset: 'FREE_RIDE' }
        ]
      } : null
    } })
    const ride = await workoutCatalogClient.getWorkout('ftp-test-20')
    expect(ride).toMatchObject({ id: 'ftp-test-20', kind: 'ASSESSMENT' })
    expect(ride?.steps[0].powerTarget).toMatchObject({ shape: 'RAMP' })
    expect(ride?.steps[1].powerTarget).toBeNull()
    vi.unstubAllGlobals()
  })
})
