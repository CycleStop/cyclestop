import { describe, expect, test, vi } from 'vitest'

import { autoConnectBoundDevices } from './autoConnector'

test('Host independently auto-connects trainer and HR once per scan generation', async () => {
  const connect = vi.fn().mockResolvedValue({})
  const attempts = new Set<string>()
  const scan = {
    generation: 7,
    status: 'scanning',
    devices: [
      { kind: 'trainer', id: 'trainer-1' },
      { kind: 'heart_rate', id: 'hr-1' }
    ]
  }
  const bindings = {
    trainer: { kind: 'trainer' as const, id: 'trainer-1', label: 'Trainer' },
    heart_rate: { kind: 'heart_rate' as const, id: 'hr-1', label: 'HR' }
  }
  await autoConnectBoundDevices(scan, bindings, attempts, connect)
  await autoConnectBoundDevices(scan, bindings, attempts, connect)
  expect(connect.mock.calls).toEqual([
    ['trainer', 'trainer-1', 7],
    ['heart_rate', 'hr-1', 7]
  ])
})

describe('HG-01: autoConnectBoundDevices connection-state guard', () => {
  const bindings = {
    trainer: { kind: 'trainer' as const, id: 'kickr-rollr', label: 'KICKR ROLLR' },
    heart_rate: { kind: 'heart_rate' as const, id: 'forerunner-hr', label: 'Forerunner' }
  }

  test('never re-connects heart_rate when already connected and connects ONLY trainer when trainer arrives later in the same scan generation', async () => {
    const connect = vi.fn().mockResolvedValue({})
    const attempts = new Set<string>()

    // 1. t=0ms: retrieve_connected reports Forerunner HR while HR is ALREADY connected
    await autoConnectBoundDevices(
      {
        generation: 12,
        status: 'scanning',
        devices: [{ kind: 'heart_rate', id: 'forerunner-hr' }]
      },
      bindings,
      attempts,
      connect,
      { trainer: 'disconnected', heart_rate: 'connected' }
    )
    expect(connect).not.toHaveBeenCalled()

    // 2. t=1500ms: KICKR ROLLR trainer appears in the SAME scan generation -> connects ONLY trainer
    await autoConnectBoundDevices(
      {
        generation: 12,
        status: 'scanning',
        devices: [
          { kind: 'heart_rate', id: 'forerunner-hr' },
          { kind: 'trainer', id: 'kickr-rollr' }
        ]
      },
      bindings,
      attempts,
      connect,
      { trainer: 'disconnected', heart_rate: 'connected' }
    )
    expect(connect.mock.calls).toEqual([['trainer', 'kickr-rollr', 12]])
  })

  test.each(['connected', 'connecting', 'reconnecting'] as const)(
    'skips auto-connect when device connection state is %s without burning attempt key',
    async (activeState) => {
      const connect = vi.fn().mockResolvedValue({})
      const attempts = new Set<string>()
      const scan = {
        generation: 3,
        status: 'scanning',
        devices: [
          { kind: 'trainer', id: 'kickr-rollr' },
          { kind: 'heart_rate', id: 'forerunner-hr' }
        ]
      }

      await autoConnectBoundDevices(scan, bindings, attempts, connect, {
        trainer: activeState,
        heart_rate: activeState
      })
      expect(connect).not.toHaveBeenCalled()
      expect(attempts.size).toBe(0)
    }
  )
})
