import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

export const CORE_DEVICE_KINDS = ['trainer', 'heart_rate', 'voice'] as const
export const AUXILIARY_SENSOR_KINDS = ['power_meter', 'cadence_sensor'] as const
export const DEVICE_KINDS = [
  'trainer',
  'heart_rate',
  'power_meter',
  'cadence_sensor',
  'voice'
] as const

export type CoreDeviceKind = (typeof CORE_DEVICE_KINDS)[number]
export type AuxiliarySensorKind = (typeof AUXILIARY_SENSOR_KINDS)[number]
export type DeviceKind = (typeof DEVICE_KINDS)[number]

const deviceKindSet = new Set<string>(DEVICE_KINDS)

export type DeviceBinding = {
  kind: DeviceKind
  id: string
  label: string
}

export type FullDeviceBindings = Record<DeviceKind, DeviceBinding | null>

/**
 * Persisted device binding map. Auxiliary sensor slots (`power_meter`, `cadence_sensor`) are
 * always populated at runtime by `DeviceBindingStore` while remaining optional in the type
 * for backward compatibility with existing callers/fixtures that only specify core slots.
 */
export type DeviceBindings = {
  trainer: DeviceBinding | null
  heart_rate: DeviceBinding | null
  voice: DeviceBinding | null
  power_meter?: DeviceBinding | null
  cadence_sensor?: DeviceBinding | null
}

type StoredBindings = {
  schemaVersion: 1
  bindings: Partial<FullDeviceBindings>
}

const emptyBindings = (): FullDeviceBindings => ({
  trainer: null,
  heart_rate: null,
  power_meter: null,
  cadence_sensor: null,
  voice: null
})

function isKnownKind(kind: unknown): kind is DeviceKind {
  return typeof kind === 'string' && deviceKindSet.has(kind)
}

function isBinding(value: unknown, kind: DeviceKind): value is DeviceBinding {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Partial<DeviceBinding>
  return candidate.kind === kind
    && typeof candidate.id === 'string'
    && candidate.id.length > 0
    && typeof candidate.label === 'string'
    && candidate.label.length > 0
}

export class DeviceBindingStore {
  private writeTail: Promise<unknown> = Promise.resolve()

  constructor(private readonly path: string) {}

  async read(): Promise<FullDeviceBindings> {
    try {
      const value = JSON.parse(await readFile(this.path, 'utf8')) as Partial<StoredBindings>
      if (value.schemaVersion !== 1 || !value.bindings || typeof value.bindings !== 'object') {
        return emptyBindings()
      }
      return {
        trainer: isBinding(value.bindings.trainer, 'trainer') ? value.bindings.trainer : null,
        heart_rate: isBinding(value.bindings.heart_rate, 'heart_rate') ? value.bindings.heart_rate : null,
        power_meter: isBinding(value.bindings.power_meter, 'power_meter') ? value.bindings.power_meter : null,
        cadence_sensor: isBinding(value.bindings.cadence_sensor, 'cadence_sensor') ? value.bindings.cadence_sensor : null,
        voice: isBinding(value.bindings.voice, 'voice') ? value.bindings.voice : null
      }
    } catch {
      return emptyBindings()
    }
  }

  save(binding: DeviceBinding): Promise<FullDeviceBindings> {
    if (
      !isKnownKind(binding?.kind)
      || !isBinding(binding, binding.kind)
    ) {
      return Promise.reject(new Error('invalid device binding'))
    }
    const write = this.writeTail.then(async () => {
      const bindings = await this.read()
      bindings[binding.kind] = { ...binding }
      const value: StoredBindings = { schemaVersion: 1, bindings }
      await mkdir(dirname(this.path), { recursive: true })
      const temporary = `${this.path}.tmp`
      await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
      await rename(temporary, this.path)
      return bindings
    })
    this.writeTail = write.catch(() => undefined)
    return write
  }

  clear(kind: DeviceKind): Promise<FullDeviceBindings> {
    if (!isKnownKind(kind)) {
      return Promise.reject(new Error('invalid device kind'))
    }
    const write = this.writeTail.then(async () => {
      const bindings = await this.read()
      bindings[kind] = null
      const value: StoredBindings = { schemaVersion: 1, bindings }
      await mkdir(dirname(this.path), { recursive: true })
      const temporary = `${this.path}.tmp`
      await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
      await rename(temporary, this.path)
      return bindings
    })
    this.writeTail = write.catch(() => undefined)
    return write
  }
}
