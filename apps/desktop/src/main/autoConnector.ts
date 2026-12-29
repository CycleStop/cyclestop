import type { DeviceBinding } from './deviceBindingStore'

type Scan = {
  generation: number
  status: string
  devices: Array<{ id: string; kind: string }>
}

export type DeviceConnectionStates = Partial<Record<'trainer' | 'heart_rate', string | null | undefined>>

const ACTIVE_CONNECTION_STATES = new Set(['connected', 'connecting', 'reconnecting'])

export function isActiveDeviceConnectionState(state: string | null | undefined): boolean {
  return typeof state === 'string' && ACTIVE_CONNECTION_STATES.has(state)
}

export async function autoConnectBoundDevices(
  scan: Scan,
  bindings: Record<'trainer' | 'heart_rate', DeviceBinding | null>,
  attempts: Set<string>,
  connect: (kind: 'trainer' | 'heart_rate', id: string, generation: number) => Promise<unknown>,
  connections?: DeviceConnectionStates
): Promise<void> {
  if (scan.status !== 'scanning') return
  await Promise.all((['trainer', 'heart_rate'] as const).map(async (kind) => {
    if (isActiveDeviceConnectionState(connections?.[kind])) return
    const binding = bindings[kind]
    const key = `${scan.generation}:${kind}`
    if (!binding || attempts.has(key) || !scan.devices.some((item) => item.kind === kind && item.id === binding.id)) return
    attempts.add(key)
    await connect(kind, binding.id, scan.generation)
  }))
}
