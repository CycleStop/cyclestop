import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { afterEach, describe, expect, test } from 'vitest'

import { DeviceBindingStore } from './deviceBindingStore'

const paths: string[] = []

async function store() {
  const directory = await mkdtemp(resolve(tmpdir(), 'cyclestop-device-bindings-'))
  paths.push(directory)
  return {
    directory,
    store: new DeviceBindingStore(resolve(directory, 'device-bindings.json'))
  }
}

afterEach(async () => {
  await Promise.all(paths.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

describe('DeviceBindingStore', () => {
  test('starts empty and replaces only the successful device kind', async () => {
    const { store: bindings } = await store()
    await expect(bindings.read()).resolves.toEqual({
      trainer: null,
      heart_rate: null,
      power_meter: null,
      cadence_sensor: null,
      voice: null
    })
    await bindings.save({ kind: 'trainer', id: 'trainer-a', label: 'Trainer A' })
    await bindings.save({ kind: 'heart_rate', id: 'hr-a', label: 'HR A' })
    await bindings.save({ kind: 'power_meter', id: 'pm-a', label: 'Assioma Duo' })
    await bindings.save({ kind: 'cadence_sensor', id: 'csc-a', label: 'Wahoo Cadence' })
    await bindings.save({ kind: 'voice', id: 'voice-a', label: 'VOICE' })
    await bindings.save({ kind: 'trainer', id: 'trainer-b', label: 'Trainer B' })
    await expect(bindings.read()).resolves.toEqual({
      trainer: { kind: 'trainer', id: 'trainer-b', label: 'Trainer B' },
      heart_rate: { kind: 'heart_rate', id: 'hr-a', label: 'HR A' },
      power_meter: { kind: 'power_meter', id: 'pm-a', label: 'Assioma Duo' },
      cadence_sensor: { kind: 'cadence_sensor', id: 'csc-a', label: 'Wahoo Cadence' },
      voice: { kind: 'voice', id: 'voice-a', label: 'VOICE' }
    })
  })

  test('fails closed to empty bindings for invalid local data', async () => {
    const { directory, store: bindings } = await store()
    await writeFile(resolve(directory, 'device-bindings.json'), '{"schemaVersion":2}')
    await expect(bindings.read()).resolves.toEqual({
      trainer: null,
      heart_rate: null,
      power_meter: null,
      cadence_sensor: null,
      voice: null
    })
  })

  test('serializes simultaneous training, auxiliary sensor, and voice binding writes', async () => {
    const { store: bindings } = await store()
    await Promise.all([
      bindings.save({ kind: 'trainer', id: 'trainer-a', label: 'Trainer A' }),
      bindings.save({ kind: 'heart_rate', id: 'hr-a', label: 'HR A' }),
      bindings.save({ kind: 'power_meter', id: 'pm-a', label: 'Quarq DZero' }),
      bindings.save({ kind: 'cadence_sensor', id: 'csc-a', label: 'Garmin Cadence 2' }),
      bindings.save({ kind: 'voice', id: 'voice-a', label: 'VOICE' })
    ])
    await expect(bindings.read()).resolves.toEqual({
      trainer: { kind: 'trainer', id: 'trainer-a', label: 'Trainer A' },
      heart_rate: { kind: 'heart_rate', id: 'hr-a', label: 'HR A' },
      power_meter: { kind: 'power_meter', id: 'pm-a', label: 'Quarq DZero' },
      cadence_sensor: { kind: 'cadence_sensor', id: 'csc-a', label: 'Garmin Cadence 2' },
      voice: { kind: 'voice', id: 'voice-a', label: 'VOICE' }
    })
  })

  test('keeps legacy bindings saved before voice and auxiliary sensor categories were added', async () => {
    const { directory, store: bindings } = await store()
    const trainer = { kind: 'trainer', id: 'trainer-a', label: 'Trainer A' }
    await writeFile(
      resolve(directory, 'device-bindings.json'),
      JSON.stringify({ schemaVersion: 1, bindings: { trainer, heart_rate: null } })
    )
    await expect(bindings.read()).resolves.toEqual({
      trainer,
      heart_rate: null,
      power_meter: null,
      cadence_sensor: null,
      voice: null
    })
  })

  test('serializes clear with writes and changes only the selected device kind', async () => {
    const { store: bindings } = await store()
    await Promise.all([
      bindings.save({ kind: 'trainer', id: 'trainer-a', label: 'Trainer A' }),
      bindings.save({ kind: 'heart_rate', id: 'hr-a', label: 'HR A' }),
      bindings.save({ kind: 'power_meter', id: 'pm-a', label: 'PM A' }),
      bindings.save({ kind: 'cadence_sensor', id: 'csc-a', label: 'CSC A' }),
      bindings.save({ kind: 'voice', id: 'voice-a', label: 'VOICE' }),
      bindings.clear('voice'),
      bindings.clear('power_meter')
    ])
    await expect(bindings.read()).resolves.toEqual({
      trainer: { kind: 'trainer', id: 'trainer-a', label: 'Trainer A' },
      heart_rate: { kind: 'heart_rate', id: 'hr-a', label: 'HR A' },
      power_meter: null,
      cadence_sensor: { kind: 'cadence_sensor', id: 'csc-a', label: 'CSC A' },
      voice: null
    })
  })

  test('keeps the prior file readable when an invalid clear is rejected', async () => {
    const { store: bindings } = await store()
    await bindings.save({ kind: 'trainer', id: 'trainer-a', label: 'Trainer A' })
    await expect(bindings.clear('unknown_sensor' as never)).rejects.toThrow('invalid device kind')
    await expect(bindings.read()).resolves.toEqual({
      trainer: { kind: 'trainer', id: 'trainer-a', label: 'Trainer A' },
      heart_rate: null,
      power_meter: null,
      cadence_sensor: null,
      voice: null
    })
  })

  test('rejects unknown device kinds', async () => {
    const { store: bindings } = await store()
    await expect(bindings.save({
      kind: 'unknown_sensor',
      id: 'sensor-a',
      label: 'Sensor A'
    } as never)).rejects.toThrow('invalid device binding')
  })
})
