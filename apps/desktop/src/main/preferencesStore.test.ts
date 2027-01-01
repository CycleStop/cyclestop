import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { PreferencesStore } from './preferencesStore'
import { ownerDirectory, userScope } from './ownerScope'

it('merges concurrent preference patches atomically and keeps owners isolated', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cyclekit-prefs-'))
  try {
    const store = new PreferencesStore(root)
    const owner = userScope('42')
    await Promise.all([store.update(owner, { manualFtpWatts: 299 }), store.update(owner, { defaultViewMode: '3d', qualityPreset: 'high' })])
    expect(await store.get(owner)).toEqual({ manualFtpWatts: 299, defaultViewMode: '3d', qualityPreset: 'high' })
    expect(JSON.parse(await readFile(join(ownerDirectory(root, owner), 'preferences.json'), 'utf8'))).toEqual(await store.get(owner))
    expect(await store.get('guest')).toEqual({ manualFtpWatts: null })
    expect(await store.get(userScope('43'))).toEqual({ manualFtpWatts: null })
    for (const value of [99, 501, 100.5, Infinity, '250']) {
      await expect(store.update(owner, { manualFtpWatts: value })).rejects.toThrow('INVALID_PREFERENCES')
    }
    for (const value of [{ other: 'value' }, { qualityPreset: 'ultra' }, { defaultViewMode: '4d' }, null]) {
      await expect(store.update(owner, value)).rejects.toThrow('INVALID_PREFERENCES')
    }
    await store.update(owner, { manualFtpWatts: null })
    expect((await store.get(owner)).manualFtpWatts).toBeNull()
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('persists the segment preferences without coercion or cross-owner defaults', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cyclekit-segment-prefs-'))
  try {
    const store = new PreferencesStore(root)
    expect(await store.get('guest')).toEqual({ manualFtpWatts: null })
    for (const percent of [30, 67, 100]) {
      await store.update('guest', { trainerDifficultyPercent: percent, segmentWarmupEnabled: false })
      expect(await new PreferencesStore(root).get('guest')).toEqual({
        manualFtpWatts: null, trainerDifficultyPercent: percent, segmentWarmupEnabled: false
      })
    }
    for (const invalid of [29, 101, 30.5, '50', null, NaN, true]) {
      await expect(store.update('guest', { trainerDifficultyPercent: invalid })).rejects.toThrow('INVALID_PREFERENCES')
    }
    for (const invalid of ['false', null, 1]) {
      await expect(store.update('guest', { segmentWarmupEnabled: invalid })).rejects.toThrow('INVALID_PREFERENCES')
    }
    expect(await store.get(userScope('other'))).toEqual({ manualFtpWatts: null })
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('persists explicit scene debug overrides and rejects non-booleans', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cyclekit-scene-debug-prefs-'))
  try {
    const store = new PreferencesStore(root)
    for (const sceneDebugEnabled of [true, false]) {
      await store.update('guest', { sceneDebugEnabled })
      expect((await new PreferencesStore(root).get('guest')).sceneDebugEnabled).toBe(sceneDebugEnabled)
    }
    for (const invalid of ['false', null, 1]) {
      await expect(store.update('guest', { sceneDebugEnabled: invalid })).rejects.toThrow('INVALID_PREFERENCES')
    }
    expect((await store.get(userScope('other'))).sceneDebugEnabled).toBeUndefined()
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('persists minimalLayout choices and rejects unsupported layout strings', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cyclekit-minimal-layout-prefs-'))
  try {
    const store = new PreferencesStore(root)
    for (const minimalLayout of ['portrait', 'compact'] as const) {
      await store.update('guest', { minimalLayout })
      expect((await new PreferencesStore(root).get('guest')).minimalLayout).toBe(minimalLayout)
    }
    for (const invalid of ['bar', '', null, 1, true]) {
      await expect(store.update('guest', { minimalLayout: invalid })).rejects.toThrow('INVALID_PREFERENCES')
    }
    expect((await store.get(userScope('other'))).minimalLayout).toBeUndefined()
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('persists a validated workout scene preference per owner', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cyclekit-workout-scene-'))
  try {
    const store = new PreferencesStore(root)
    for (const workoutSceneId of ['csp-synth-short-climb', 'x'.repeat(256), 'default']) {
      await store.update('guest', { workoutSceneId })
      expect((await new PreferencesStore(root).get('guest')).workoutSceneId).toBe(workoutSceneId)
    }
    for (const invalid of ['', 'x'.repeat(257), 'Default', 'a/b', 'scene\n', null, 1]) {
      await expect(store.update('guest', { workoutSceneId: invalid })).rejects.toThrow('INVALID_PREFERENCES')
    }
    expect((await store.get(userScope('other'))).workoutSceneId).toBeUndefined()
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('persists deduplicated favoriteWorkoutIds per owner and rejects invalid payloads', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cyclekit-fav-workouts-'))
  try {
    const store = new PreferencesStore(root)
    const owner = userScope('77')
    await store.update(owner, { favoriteWorkoutIds: ['CS-SST-060-L3', 'vo2-5x4', 'CS-SST-060-L3'] })
    expect((await new PreferencesStore(root).get(owner)).favoriteWorkoutIds).toEqual(['CS-SST-060-L3', 'vo2-5x4'])
    expect((await store.get('guest')).favoriteWorkoutIds).toBeUndefined()
    for (const invalid of ['not-array', [123], ['bad/id'], [''], Array.from({ length: 501 }, (_, i) => `w-${i}`)]) {
      await expect(store.update(owner, { favoriteWorkoutIds: invalid })).rejects.toThrow('INVALID_PREFERENCES')
    }
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('persists dismissedUpdateVersion per owner and rejects non-SemVer values', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cyclekit-dismissed-update-'))
  try {
    const store = new PreferencesStore(root)
    const owner = userScope('88')
    await store.update(owner, { dismissedUpdateVersion: '0.6.3' })
    expect((await new PreferencesStore(root).get(owner)).dismissedUpdateVersion).toBe('0.6.3')
    expect((await store.get('guest')).dismissedUpdateVersion).toBeUndefined()
    await store.update(owner, { dismissedUpdateVersion: null })
    expect((await new PreferencesStore(root).get(owner)).dismissedUpdateVersion).toBeNull()
    for (const invalid of ['', 'v0.6.3', 'not-semver', 123, true]) {
      await expect(store.update(owner, { dismissedUpdateVersion: invalid })).rejects.toThrow('INVALID_PREFERENCES')
    }
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('persists validated riderAppearance per owner, stays backward-compatible with legacy preferences.json, and rejects invalid enums', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cyclekit-rider-appearance-'))
  try {
    const store = new PreferencesStore(root)
    const owner = userScope('99')
    const ownerDir = ownerDirectory(root, owner)
    await mkdir(ownerDir, { recursive: true })
    // Legacy preferences.json without riderAppearance loads seamlessly without error
    await writeFile(join(ownerDir, 'preferences.json'), JSON.stringify({ manualFtpWatts: 265, qualityPreset: 'high' }), 'utf8')
    expect(await store.get(owner)).toEqual({ manualFtpWatts: 265, qualityPreset: 'high' })

    const customAppearance = {
      bodyProfileId: 'f2-athletic',
      kitId: 'terracotta-red',
      helmetId: 'white',
      shoeId: 'white',
      lensId: 'amber-gold',
      sockTone: 'white',
      bikeModelId: 'climbing-feather-sl'
    } as const
    await store.update(owner, { riderAppearance: customAppearance })
    expect((await new PreferencesStore(root).get(owner)).riderAppearance).toEqual(customAppearance)
    expect((await store.get('guest')).riderAppearance).toBeUndefined()

    const invalidPayloads: unknown[] = [
      null,
      'f2-athletic',
      {},
      { ...customAppearance, extraKey: true },
      { ...customAppearance, bodyProfileId: 'x9-giant' },
      { ...customAppearance, kitId: 'neon-pink' },
      { ...customAppearance, helmetId: 'gold' },
      { ...customAppearance, shoeId: 'red' },
      { ...customAppearance, lensId: 'clear' },
      { ...customAppearance, sockTone: 'yellow' },
      { ...customAppearance, bikeModelId: 'mtb-trail' },
      // Missing a required key
      {
        bodyProfileId: 'f2-athletic',
        kitId: 'terracotta-red',
        helmetId: 'white',
        shoeId: 'white',
        lensId: 'amber-gold',
        sockTone: 'white'
      }
    ]
    for (const invalid of invalidPayloads) {
      await expect(store.update(owner, { riderAppearance: invalid })).rejects.toThrow('INVALID_PREFERENCES')
    }
    // Original saved preference remains intact after rejected patches
    expect((await store.get(owner)).riderAppearance).toEqual(customAppearance)
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('persists sceneAtmospherePreferences per canonical world and rejects invalid keys or values', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cyclekit-scene-atmosphere-'))
  try {
    const store = new PreferencesStore(root)
    const owner = userScope('101')
    await store.update(owner, {
      sceneAtmospherePreferences: {
        'demo-world-a': 'winter',
        'demo-world-b': 'after'
      }
    })
    expect((await new PreferencesStore(root).get(owner)).sceneAtmospherePreferences).toEqual({
      'demo-world-a': 'winter',
      'demo-world-b': 'after'
    })
    expect((await store.get('guest')).sceneAtmospherePreferences).toBeUndefined()
    for (const invalid of [null, 'winter', ['winter'], { 'Bad/Key': 'winter' }, { 'demo-world-a': 'UPPER' }]) {
      await expect(store.update(owner, { sceneAtmospherePreferences: invalid })).rejects.toThrow('INVALID_PREFERENCES')
    }
  } finally { await rm(root, { recursive: true, force: true }) }
})
