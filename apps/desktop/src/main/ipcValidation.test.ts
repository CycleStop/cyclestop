import { describe, expect, test, vi } from 'vitest'

import { createEndFallbackHandler } from './fallbackHandler'
import { createValidatedIpcHandlers } from './ipcHandlers'
import {
  parseAuxiliarySensorKind,
  parseCatalogQuery,
  parseConnectDeviceIntent,
  parseConnectSensorIntent,
  parseControlMode,
  parseCreateActivityIntent,
  parseDesktopEndRequest,
  parseDesktopEnvelopeRequest,
  parseDeviceKindIntent,
  parseDiagnosticsExportRequest,
  parseDiagnosticsRevealRequest,
  parseFeedbackSubmitRequest,
  parseIntensity,
  parseRequestId,
  parseSensorKindIntent,
  parseSessionId,
  parseSquadCreateRequest,
  parseSquadJoinRequest,
  parseSquadKickRequest,
  parseSquadPacerUpsertRequest,
  parseSquadRoomCode,
  parseSquadSetReadyRequest
} from './ipcValidation'
import type { DeviceBinding, DeviceBindings } from './deviceBindingStore'

const connectedTrainer = {
  kind: 'trainer',
  device_id: 'trainer-1',
  label: 'Trainer 1',
  connection_generation: 1,
  capabilities: {},
  capability_error: null
}

function connectHandlers(options: {
  connectDevice: () => Promise<Record<string, unknown>>
  saveBinding: (binding: DeviceBinding) => Promise<DeviceBindings>
  currentDevice?: () => { id: string | null; label: string | null; connection: string } | null
  bindingClearPending?: boolean
}) {
  const unused = vi.fn()
  const bindings: DeviceBindings = { trainer: null, heart_rate: null, voice: null }
  let deviceIssue: 'connect_failed' | 'disconnect_failed' | 'clear_failed' | 'save_failed' | null = null
  return createValidatedIpcHandlers({
    catalogQuery: unused,
    catalogGet: unused,
    connectDevice: options.connectDevice,
    saveBinding: options.saveBinding,
    readBindings: vi.fn().mockResolvedValue(bindings),
    disconnectDevice: unused,
    clearBinding: vi.fn().mockResolvedValue(bindings),
    currentDevice: options.currentDevice ?? vi.fn().mockReturnValue(null),
    isBindingClearPending: vi.fn().mockReturnValue(options.bindingClearPending ?? false),
    deviceChangesBlocked: vi.fn().mockReturnValue(false),
    getDeviceIssue: vi.fn(() => deviceIssue),
    setDeviceIssue: vi.fn((_kind, issue) => { deviceIssue = issue }),
    suppressAutoConnect: unused,
    allowAutoConnect: unused,
    createActivity: unused,
    intensity: unused,
    mode: unused,
    end: unused,
    diagnostics: unused,
    desktopEnvelope: unused,
    currentGenerationId: () => 'generation-current'
  })
}

describe('Desktop Main IPC runtime validation', () => {
  test.each([undefined, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '0'])('rejects invalid account scope epoch %s', accountScopeEpoch => {
    expect(() => parseCreateActivityIntent({ accountScopeEpoch, workout: { id: 'ride', revision: 1 },
      setup: { baselineFtpWatts: 250, intensityPercent: 100, globalControlMode: 'erg' } })).toThrow('accountScopeEpoch')
  })

  test.each([
    ['CatalogQuery', () => parseCatalogQuery({ search: '', workoutFocus: '', durationBucket: '', kind: '', sort: 'BOGUS' })],
    ['connect intent', () => parseConnectDeviceIntent({ kind: 'trainer', deviceId: '', generation: 1 })],
    ['device kind intent', () => parseDeviceKindIntent({ kind: 'power_meter' })],
    ['CreateActivityIntent', () => parseCreateActivityIntent({
      accountScopeEpoch: 0,
      workout: { id: 'ride', revision: 1 },
      setup: { baselineFtpWatts: '250', intensityPercent: 100, globalControlMode: 'erg' }
    })],
    ['intensity', () => parseIntensity(Number.NaN)],
    ['mode', () => parseControlMode('simulation')],
    ['end request', () => parseRequestId({ requestId: 'nested' })],
    ['runtime diagnostics', () => parseSessionId(null)],
    ['desktop diagnostics', () => parseDesktopEnvelopeRequest({
      runtimeGenerationId: 'generation-1',
      sessionId: null,
      token: 'must-not-cross'
    })],
    ['fallback', () => parseDesktopEndRequest({
      requestId: 'end-1',
      runtimeGenerationId: 'generation-1',
      sessionId: null,
      endOperationId: null,
      lastKnownActivityRevision: null
    })]
  ])('rejects malformed %s payloads before down-stream use', (_name, parse) => {
    expect(parse).toThrow('invalid_ipc_payload')
  })

  test('production payload handlers reject every malformed payload before calling Catalog, Runtime, or Store', async () => {
    const downstream = vi.fn()
    const handlers = createValidatedIpcHandlers({
      catalogQuery: downstream,
      catalogGet: downstream,
      connectDevice: downstream,
      saveBinding: downstream,
      readBindings: downstream,
      disconnectDevice: downstream,
      clearBinding: downstream,
      currentDevice: downstream,
      isBindingClearPending: downstream,
      deviceChangesBlocked: downstream,
      getDeviceIssue: downstream,
      setDeviceIssue: downstream,
      suppressAutoConnect: downstream,
      allowAutoConnect: downstream,
      createActivity: downstream,
      intensity: downstream,
      mode: downstream,
      end: downstream,
      diagnostics: downstream,
      desktopEnvelope: downstream,
      currentGenerationId: () => 'generation-current'
    })
    const malformed = [
      () => handlers.catalogQuery({ search: 1 }),
      () => handlers.catalogGet(null),
      () => handlers.connectDevice({ kind: 'trainer', deviceId: '', generation: 1 }),
      () => handlers.disconnectDevice({ kind: 'power_meter' }),
      () => handlers.retryClearBinding({ kind: 'trainer', extra: true }),
      () => handlers.retrySaveBinding(null),
      () => handlers.createActivity({ workout: null, setup: null }),
      () => handlers.intensity(126),
      () => handlers.mode('simulation'),
      () => handlers.end(''),
      () => handlers.diagnostics({ sessionId: 'nested' }),
      () => handlers.desktopEnvelope({ runtimeGenerationId: 'generation-old', sessionId: null })
    ]
    for (const invoke of malformed) await expect(Promise.resolve().then(invoke)).rejects.toThrow()
    expect(downstream).not.toHaveBeenCalled()
  })

  test('awaits asynchronous binding persistence and returns a structured-cloneable concrete result', async () => {
    let resolveSave!: (bindings: DeviceBindings) => void
    const savePending = new Promise<DeviceBindings>((resolve) => { resolveSave = resolve })
    const connectDevice = vi.fn().mockResolvedValue(connectedTrainer)
    const saveBinding = vi.fn().mockReturnValue(savePending)
    const handlers = connectHandlers({ connectDevice, saveBinding })

    let settled = false
    const result = handlers.connectDevice({
      kind: 'trainer',
      deviceId: 'trainer-1',
      generation: 1
    }).finally(() => { settled = true })
    await vi.waitFor(() => expect(saveBinding).toHaveBeenCalledOnce())
    expect(settled).toBe(false)

    const bindings: DeviceBindings = {
      trainer: { kind: 'trainer', id: 'trainer-1', label: 'Trainer 1' },
      heart_rate: null,
      voice: null
    }
    resolveSave(bindings)
    const concrete = await result
    expect(concrete).toEqual({ connected: connectedTrainer, bindings, bindingIssue: null })
    expect(structuredClone(concrete)).toEqual(concrete)
  })

  test('does not persist a binding when Runtime connect fails', async () => {
    const connectError = new Error('connect failed')
    const connectDevice = vi.fn().mockRejectedValue(connectError)
    const saveBinding = vi.fn()
    const handlers = connectHandlers({ connectDevice, saveBinding })

    await expect(handlers.connectDevice({
      kind: 'trainer',
      deviceId: 'trainer-1',
      generation: 1
    })).rejects.toBe(connectError)
    expect(saveBinding).not.toHaveBeenCalled()
  })

  test.each([
    ['currently connected', () => ({ id: 'trainer-old', label: 'Trainer Old', connection: 'connected' }), false],
    ['pending old binding clear', () => ({ id: null, label: null, connection: 'disconnected' }), true]
  ])('does not hot-switch or overwrite binding while %s', async (_name, currentDevice, bindingClearPending) => {
    const connectDevice = vi.fn().mockResolvedValue(connectedTrainer)
    const saveBinding = vi.fn()
    const handlers = connectHandlers({
      connectDevice,
      saveBinding,
      currentDevice,
      bindingClearPending
    })

    await expect(handlers.connectDevice({
      kind: 'trainer',
      deviceId: 'trainer-new',
      generation: 1
    })).rejects.toThrow('device_connect_blocked')
    expect(connectDevice).not.toHaveBeenCalled()
    expect(saveBinding).not.toHaveBeenCalled()
  })

  test('returns partial success when Runtime connected but binding persistence failed', async () => {
    const saveError = new Error('binding save failed')
    const connectDevice = vi.fn().mockResolvedValue(connectedTrainer)
    const saveBinding = vi.fn().mockRejectedValue(saveError)
    const handlers = connectHandlers({ connectDevice, saveBinding })

    await expect(handlers.connectDevice({
      kind: 'trainer',
      deviceId: 'trainer-1',
      generation: 1
    })).resolves.toEqual({
      connected: connectedTrainer,
      bindings: { trainer: null, heart_rate: null, voice: null },
      bindingIssue: 'save_failed'
    })
    expect(connectDevice).toHaveBeenCalledOnce()
    expect(saveBinding).toHaveBeenCalledWith({
      kind: 'trainer',
      id: 'trainer-1',
      label: 'Trainer 1'
    })
  })

  test('disconnects Runtime before clearing only the selected binding', async () => {
    const telemetry = { speed: { value: 38.5, source: 'trainer', current: false,
      received_at: '2026-12-01T00:00:00Z', received_age_seconds: 0.125 } }
    const order: string[] = []
    const bindings: DeviceBindings = {
      trainer: null,
      heart_rate: { kind: 'heart_rate', id: 'hr-1', label: 'HR 1' },
      voice: null
    }
    const handlers = createValidatedIpcHandlers({
      catalogQuery: vi.fn(),
      catalogGet: vi.fn(),
      connectDevice: vi.fn(),
      saveBinding: vi.fn(),
      readBindings: vi.fn(),
      disconnectDevice: vi.fn(async (kind) => {
        order.push(`runtime:${kind}`)
        return {
          runtime: { ready: true, sequence: 2 },
          telemetry,
          activity: null,
          devices: { trainer: { connection: 'disconnected' } }
        }
      }),
      clearBinding: vi.fn(async (kind) => {
        order.push(`store:${kind}`)
        return bindings
      }),
      currentDevice: vi.fn(),
      isBindingClearPending: vi.fn().mockReturnValue(false),
      deviceChangesBlocked: vi.fn().mockReturnValue(false),
      getDeviceIssue: vi.fn().mockReturnValue(null),
      setDeviceIssue: vi.fn(),
      suppressAutoConnect: vi.fn((kind) => order.push(`suppress:${kind}`)),
      allowAutoConnect: vi.fn((kind) => order.push(`allow:${kind}`)),
      createActivity: vi.fn(),
      intensity: vi.fn(),
      mode: vi.fn(),
      end: vi.fn(),
      diagnostics: vi.fn(),
      desktopEnvelope: vi.fn(),
      currentGenerationId: () => 'generation-current'
    })

    const result = await handlers.disconnectDevice({ kind: 'trainer' })
    expect(order).toEqual(['suppress:trainer', 'runtime:trainer', 'store:trainer', 'allow:trainer'])
    expect(result).toEqual({
      kind: 'trainer',
      snapshot: {
        runtime: { ready: true, sequence: 2 },
        telemetry,
        activity: null,
        devices: { trainer: { connection: 'disconnected' } }
      },
      bindings,
      bindingIssue: null
    })
    expect(structuredClone(result)).toEqual(result)
  })

  test('does not clear binding when Runtime rejects an Activity-blocked disconnect', async () => {
    const clearBinding = vi.fn()
    const disconnectDevice = vi.fn()
    const suppressAutoConnect = vi.fn()
    const handlers = createValidatedIpcHandlers({
      catalogQuery: vi.fn(),
      catalogGet: vi.fn(),
      connectDevice: vi.fn(),
      saveBinding: vi.fn(),
      readBindings: vi.fn(),
      disconnectDevice,
      clearBinding,
      currentDevice: vi.fn(),
      isBindingClearPending: vi.fn().mockReturnValue(false),
      deviceChangesBlocked: vi.fn().mockReturnValue(true),
      getDeviceIssue: vi.fn().mockReturnValue(null),
      setDeviceIssue: vi.fn(),
      suppressAutoConnect,
      allowAutoConnect: vi.fn(),
      createActivity: vi.fn(),
      intensity: vi.fn(),
      mode: vi.fn(),
      end: vi.fn(),
      diagnostics: vi.fn(),
      desktopEnvelope: vi.fn(),
      currentGenerationId: () => 'generation-current'
    })

    await expect(handlers.disconnectDevice({ kind: 'trainer' })).rejects.toThrow('active workout')
    expect(disconnectDevice).not.toHaveBeenCalled()
    expect(clearBinding).not.toHaveBeenCalled()
    expect(suppressAutoConnect).not.toHaveBeenCalled()
  })

  test('keeps binding and auto-connect suppressed when Runtime disconnect is unconfirmed', async () => {
    const clearBinding = vi.fn()
    const allowAutoConnect = vi.fn()
    const setDeviceIssue = vi.fn()
    const handlers = createValidatedIpcHandlers({
      catalogQuery: vi.fn(),
      catalogGet: vi.fn(),
      connectDevice: vi.fn(),
      saveBinding: vi.fn(),
      readBindings: vi.fn(),
      disconnectDevice: vi.fn().mockRejectedValue(new Error('runtime_disconnect_unconfirmed')),
      clearBinding,
      currentDevice: vi.fn().mockReturnValue({ id: 'trainer-1', label: 'Trainer 1', connection: 'disconnect_failed' }),
      isBindingClearPending: vi.fn().mockReturnValue(true),
      deviceChangesBlocked: vi.fn().mockReturnValue(false),
      getDeviceIssue: vi.fn().mockReturnValue(null),
      setDeviceIssue,
      suppressAutoConnect: vi.fn(),
      allowAutoConnect,
      createActivity: vi.fn(),
      intensity: vi.fn(),
      mode: vi.fn(),
      end: vi.fn(),
      diagnostics: vi.fn(),
      desktopEnvelope: vi.fn(),
      currentGenerationId: () => 'generation-current'
    })

    await expect(handlers.disconnectDevice({ kind: 'trainer' })).rejects.toThrow('runtime_disconnect_unconfirmed')
    expect(clearBinding).not.toHaveBeenCalled()
    expect(allowAutoConnect).not.toHaveBeenCalled()
    expect(setDeviceIssue).toHaveBeenCalledWith('trainer', 'disconnect_failed')
  })

  test('reports disconnected truth and keeps auto-connect suppressed when binding clear fails', async () => {
    const oldBindings: DeviceBindings = {
      trainer: { kind: 'trainer', id: 'trainer-1', label: 'Trainer 1' },
      heart_rate: { kind: 'heart_rate', id: 'hr-1', label: 'HR 1' },
      voice: null
    }
    const allowAutoConnect = vi.fn()
    const handlers = createValidatedIpcHandlers({
      catalogQuery: vi.fn(),
      catalogGet: vi.fn(),
      connectDevice: vi.fn(),
      saveBinding: vi.fn(),
      readBindings: vi.fn().mockResolvedValue(oldBindings),
      disconnectDevice: vi.fn().mockResolvedValue({ devices: { trainer: { connection: 'disconnected' } } }),
      clearBinding: vi.fn().mockRejectedValue(new Error('disk unavailable')),
      currentDevice: vi.fn(),
      isBindingClearPending: vi.fn().mockReturnValue(false),
      deviceChangesBlocked: vi.fn().mockReturnValue(false),
      getDeviceIssue: vi.fn().mockReturnValue(null),
      setDeviceIssue: vi.fn(),
      suppressAutoConnect: vi.fn(),
      allowAutoConnect,
      createActivity: vi.fn(),
      intensity: vi.fn(),
      mode: vi.fn(),
      end: vi.fn(),
      diagnostics: vi.fn(),
      desktopEnvelope: vi.fn(),
      currentGenerationId: () => 'generation-current'
    })

    await expect(handlers.disconnectDevice({ kind: 'trainer' })).resolves.toEqual({
      kind: 'trainer',
      snapshot: { devices: { trainer: { connection: 'disconnected' } } },
      bindings: oldBindings,
      bindingIssue: 'clear_failed'
    })
    expect(allowAutoConnect).not.toHaveBeenCalled()
  })

  test('retries only binding clear for a disconnected kind and preserves the other kind', async () => {
    const bindings: DeviceBindings = {
      trainer: null,
      heart_rate: { kind: 'heart_rate', id: 'hr-1', label: 'HR 1' },
      voice: null
    }
    const disconnectDevice = vi.fn()
    const saveBinding = vi.fn()
    const clearBinding = vi.fn().mockResolvedValue(bindings)
    const allowAutoConnect = vi.fn()
    const handlers = createValidatedIpcHandlers({
      catalogQuery: vi.fn(),
      catalogGet: vi.fn(),
      connectDevice: vi.fn(),
      saveBinding,
      readBindings: vi.fn(),
      disconnectDevice,
      clearBinding,
      currentDevice: vi.fn().mockReturnValue({ id: null, label: null, connection: 'disconnected' }),
      isBindingClearPending: vi.fn().mockReturnValue(true),
      deviceChangesBlocked: vi.fn().mockReturnValue(false),
      getDeviceIssue: vi.fn().mockReturnValue('clear_failed'),
      setDeviceIssue: vi.fn(),
      suppressAutoConnect: vi.fn(),
      allowAutoConnect,
      createActivity: vi.fn(),
      intensity: vi.fn(),
      mode: vi.fn(),
      end: vi.fn(),
      diagnostics: vi.fn(),
      desktopEnvelope: vi.fn(),
      currentGenerationId: () => 'generation-current'
    })

    await expect(handlers.retryClearBinding({ kind: 'trainer' })).resolves.toEqual({
      kind: 'trainer',
      bindings,
      bindingIssue: null
    })
    expect(clearBinding).toHaveBeenCalledWith('trainer')
    expect(allowAutoConnect).toHaveBeenCalledWith('trainer')
    expect(disconnectDevice).not.toHaveBeenCalled()
    expect(saveBinding).not.toHaveBeenCalled()
  })

  test('retries only binding save from the current connected Runtime projection', async () => {
    const bindings: DeviceBindings = {
      trainer: { kind: 'trainer', id: 'trainer-new', label: 'Trainer New' },
      heart_rate: { kind: 'heart_rate', id: 'hr-1', label: 'HR 1' },
      voice: null
    }
    const disconnectDevice = vi.fn()
    const saveBinding = vi.fn().mockResolvedValue(bindings)
    const handlers = createValidatedIpcHandlers({
      catalogQuery: vi.fn(),
      catalogGet: vi.fn(),
      connectDevice: vi.fn(),
      saveBinding,
      readBindings: vi.fn(),
      disconnectDevice,
      clearBinding: vi.fn(),
      currentDevice: vi.fn().mockReturnValue({
        id: 'trainer-new',
        label: 'Trainer New',
        connection: 'connected'
      }),
      isBindingClearPending: vi.fn().mockReturnValue(false),
      deviceChangesBlocked: vi.fn().mockReturnValue(false),
      getDeviceIssue: vi.fn().mockReturnValue('save_failed'),
      setDeviceIssue: vi.fn(),
      suppressAutoConnect: vi.fn(),
      allowAutoConnect: vi.fn(),
      createActivity: vi.fn(),
      intensity: vi.fn(),
      mode: vi.fn(),
      end: vi.fn(),
      diagnostics: vi.fn(),
      desktopEnvelope: vi.fn(),
      currentGenerationId: () => 'generation-current'
    })

    await expect(handlers.retrySaveBinding({ kind: 'trainer' })).resolves.toEqual({
      kind: 'trainer',
      bindings,
      bindingIssue: null
    })
    expect(saveBinding).toHaveBeenCalledWith({
      kind: 'trainer',
      id: 'trainer-new',
      label: 'Trainer New'
    })
    expect(disconnectDevice).not.toHaveBeenCalled()
  })

  test.each([
    ['clear', 'retryClearBinding', 'clearBinding'],
    ['save', 'retrySaveBinding', 'saveBinding']
  ] as const)('blocks %s repair without the matching Host-owned failure state', async (_name, operation, storeMethod) => {
    const saveBinding = vi.fn()
    const clearBinding = vi.fn()
    const handlers = createValidatedIpcHandlers({
      catalogQuery: vi.fn(),
      catalogGet: vi.fn(),
      connectDevice: vi.fn(),
      saveBinding,
      readBindings: vi.fn(),
      disconnectDevice: vi.fn(),
      clearBinding,
      currentDevice: vi.fn().mockReturnValue({
        id: 'trainer-1',
        label: 'Trainer 1',
        connection: operation === 'retrySaveBinding' ? 'connected' : 'disconnected'
      }),
      isBindingClearPending: vi.fn().mockReturnValue(false),
      deviceChangesBlocked: vi.fn().mockReturnValue(false),
      getDeviceIssue: vi.fn().mockReturnValue(null),
      setDeviceIssue: vi.fn(),
      suppressAutoConnect: vi.fn(),
      allowAutoConnect: vi.fn(),
      createActivity: vi.fn(),
      intensity: vi.fn(),
      mode: vi.fn(),
      end: vi.fn(),
      diagnostics: vi.fn(),
      desktopEnvelope: vi.fn(),
      currentGenerationId: () => 'generation-current'
    })

    await expect(handlers[operation]({ kind: 'trainer' })).rejects.toThrow('retry_blocked')
    expect(storeMethod === 'clearBinding' ? clearBinding : saveBinding).not.toHaveBeenCalled()
  })

  test('blocks binding-only repairs during an active Activity before Store effects', async () => {
    const saveBinding = vi.fn()
    const clearBinding = vi.fn()
    const handlers = createValidatedIpcHandlers({
      catalogQuery: vi.fn(),
      catalogGet: vi.fn(),
      connectDevice: vi.fn(),
      saveBinding,
      readBindings: vi.fn(),
      disconnectDevice: vi.fn(),
      clearBinding,
      currentDevice: vi.fn(),
      isBindingClearPending: vi.fn().mockReturnValue(true),
      deviceChangesBlocked: vi.fn().mockReturnValue(true),
      getDeviceIssue: vi.fn().mockReturnValue('clear_failed'),
      setDeviceIssue: vi.fn(),
      suppressAutoConnect: vi.fn(),
      allowAutoConnect: vi.fn(),
      createActivity: vi.fn(),
      intensity: vi.fn(),
      mode: vi.fn(),
      end: vi.fn(),
      diagnostics: vi.fn(),
      desktopEnvelope: vi.fn(),
      currentGenerationId: () => 'generation-current'
    })

    await expect(handlers.retryClearBinding({ kind: 'trainer' })).rejects.toThrow('active workout')
    await expect(handlers.retrySaveBinding({ kind: 'trainer' })).rejects.toThrow('active workout')
    expect(clearBinding).not.toHaveBeenCalled()
    expect(saveBinding).not.toHaveBeenCalled()
  })

  test('projects Host-owned per-kind recovery state for Renderer reload', () => {
    const handlers = createValidatedIpcHandlers({
      catalogQuery: vi.fn(),
      catalogGet: vi.fn(),
      connectDevice: vi.fn(),
      saveBinding: vi.fn(),
      readBindings: vi.fn(),
      disconnectDevice: vi.fn(),
      clearBinding: vi.fn(),
      currentDevice: vi.fn(),
      isBindingClearPending: vi.fn(),
      deviceChangesBlocked: vi.fn(),
      getDeviceIssue: vi.fn((kind) => kind === 'trainer' ? 'clear_failed' : 'save_failed'),
      setDeviceIssue: vi.fn(),
      suppressAutoConnect: vi.fn(),
      allowAutoConnect: vi.fn(),
      createActivity: vi.fn(),
      intensity: vi.fn(),
      mode: vi.fn(),
      end: vi.fn(),
      diagnostics: vi.fn(),
      desktopEnvelope: vi.fn(),
      currentGenerationId: () => 'generation-current'
    })

    expect(handlers.deviceManagementState()).toEqual({
      issues: { trainer: 'clear_failed', heart_rate: 'save_failed' }
    })
  })

  test.each([
    ['missing', {
      requestId: 'end-1',
      sessionId: null,
      endOperationId: null,
      lastKnownActivityRevision: 3,
      reason: 'runtime_unavailable'
    }],
    ['stale', {
      requestId: 'end-1',
      runtimeGenerationId: 'generation-old',
      sessionId: null,
      endOperationId: null,
      lastKnownActivityRevision: 3,
      reason: 'runtime_unavailable'
    }]
  ])('does not execute sidecar fallback for a %s generation', async (_name, payload) => {
    const stopSidecar = vi.fn().mockResolvedValue({ status: 'safe' })
    const handler = createEndFallbackHandler({
      currentGenerationId: () => 'generation-current',
      execute: stopSidecar
    })
    await expect(handler(payload)).rejects.toThrow()
    expect(stopSidecar).not.toHaveBeenCalled()
  })

  test('accepts a current opaque generation and invokes fallback exactly once', async () => {
    const stopSidecar = vi.fn().mockResolvedValue({ status: 'safe' })
    const handler = createEndFallbackHandler({
      currentGenerationId: () => 'generation-current',
      execute: stopSidecar
    })
    await expect(handler({
      requestId: 'end-1',
      runtimeGenerationId: 'generation-current',
      sessionId: 'session-1',
      endOperationId: null,
      lastKnownActivityRevision: 3,
      reason: 'runtime_unavailable'
    })).resolves.toEqual({ status: 'safe' })
    expect(stopSidecar).toHaveBeenCalledOnce()
  })
})

const legacyCatalogQuery = { search: '', workoutFocus: '', durationBucket: '', kind: '', sort: 'DEFAULT' }

test('accepts legacy and expanded catalog queries without adding absent fields', () => {
  expect(parseCatalogQuery(legacyCatalogQuery)).toEqual(legacyCatalogQuery)
  const query = { ...legacyCatalogQuery, intensityBucket: 'HARD', loadBucket: 'HEAVY', controlMode: 'FREE_RIDE' }
  expect(parseCatalogQuery(query)).toEqual(query)
  const reset = { ...legacyCatalogQuery, intensityBucket: '', loadBucket: '', controlMode: '' }
  expect(parseCatalogQuery(reset)).toEqual(reset)
})

test.each([['intensityBucket', 'HEAVY'], ['loadBucket', null], ['controlMode', 'erg']])(
  'rejects invalid optional catalog field %s', (field, value) => {
    expect(() => parseCatalogQuery({ ...legacyCatalogQuery, [field]: value })).toThrow(`CatalogQuery.${field}`)
  }
)

describe('Auxiliary sensor IPC validation (WP-M2-04)', () => {
  test.each(['trainer', 'heart_rate', 'power_meter', 'cadence_sensor'] as const)(
    'accepts telemetry device kind %s for sensor connect & kind intents',
    (kind) => {
      expect(parseConnectSensorIntent({ kind, deviceId: `${kind}-1`, generation: 2 })).toEqual({
        kind,
        deviceId: `${kind}-1`,
        generation: 2
      })
      expect(parseSensorKindIntent({ kind })).toEqual({ kind })
    }
  )

  test('accepts auxiliary sensor kinds and rejects non-auxiliary/unknown kinds', () => {
    expect(parseAuxiliarySensorKind('power_meter')).toBe('power_meter')
    expect(parseAuxiliarySensorKind('cadence_sensor')).toBe('cadence_sensor')
    expect(() => parseAuxiliarySensorKind('trainer')).toThrow('invalid_ipc_payload')
    expect(() => parseAuxiliarySensorKind('voice')).toThrow('invalid_ipc_payload')
    expect(() => parseConnectSensorIntent({ kind: 'voice', deviceId: 'v-1', generation: 1 })).toThrow('invalid_ipc_payload')
    expect(() => parseSensorKindIntent({ kind: 'unknown_sensor' })).toThrow('invalid_ipc_payload')
    expect(() => parseSensorKindIntent({ kind: 'power_meter', extra: true })).toThrow('invalid_ipc_payload')
  })
})

describe('Squad staging IPC validation', () => {
  const validHash = 'sha256:' + 'a'.repeat(64)

  test('validates squad create/join requests with trainerReady and rideKind', () => {
    expect(parseSquadRoomCode('849 201')).toBe('849201')
    expect(() => parseSquadRoomCode('12345')).toThrow('INVALID_SQUAD_ROOM_CODE')

    expect(
      parseSquadCreateRequest({
        routeId: 'csp-synth-short-climb',
        routeRevision: 1,
        contentHash: validHash,
        trainerReady: true,
        rideKind: 'segment_sim'
      })
    ).toEqual({
      routeId: 'csp-synth-short-climb',
      routeRevision: 1,
      contentHash: validHash,
      trainerReady: true,
      rideKind: 'segment_sim'
    })
    expect(() =>
      parseSquadCreateRequest({ routeId: 'csp-synth-short-climb', routeRevision: 1, contentHash: validHash, extra: 1 })
    ).toThrow('invalid_ipc_payload')

    expect(
      parseSquadJoinRequest({
        roomCode: '849 201',
        contentHash: validHash,
        trainerReady: false,
        rideKind: 'workout'
      })
    ).toEqual({
      roomCode: '849201',
      contentHash: validHash,
      trainerReady: false,
      rideKind: 'workout'
    })
  })

  test('validates squad set_ready, pacer_upsert, and kick requests strictly', () => {
    expect(parseSquadSetReadyRequest({ ready: true, trainerReady: true, rideKind: 'segment_sim' })).toEqual({
      ready: true,
      trainerReady: true,
      rideKind: 'segment_sim'
    })
    expect(() => parseSquadSetReadyRequest({ ready: true, trainerReady: false, rideKind: 'segment_sim' })).toThrow(
      'INVALID_SQUAD_READY_WITHOUT_TRAINER'
    )

    expect(parseSquadPacerUpsertRequest({ id: 'pacer-1', slot: 3, targetWkg: 3.54 })).toEqual({
      id: 'pacer-1',
      slot: 3,
      targetWkg: 3.5
    })
    expect(() => parseSquadPacerUpsertRequest({ slot: 6, targetWkg: 3.0 })).toThrow('INVALID_SQUAD_PACER_SLOT')
    expect(() => parseSquadPacerUpsertRequest({ targetWkg: 7.0 })).toThrow('INVALID_SQUAD_PACER_WKG')

    expect(parseSquadKickRequest({ targetKind: 'member', targetId: 'user-1002' })).toEqual({
      targetKind: 'member',
      targetId: 'user-1002'
    })
    expect(parseSquadKickRequest({ targetKind: 'pacer', targetId: 'pacer-1' })).toEqual({
      targetKind: 'pacer',
      targetId: 'pacer-1'
    })
    expect(() => parseSquadKickRequest({ targetKind: 'host', targetId: 'user-1' })).toThrow('INVALID_SQUAD_KICK_TARGET_KIND')
    expect(() => parseSquadKickRequest({ targetKind: 'member', targetId: '' })).toThrow('INVALID_SQUAD_KICK_TARGET_ID')
  })
})

describe('Feedback & Diagnostics IPC validation', () => {
  test('validates feedback submit, export, and reveal payloads strictly', () => {
    expect(
      parseFeedbackSubmitRequest({
        category: 'hardware_control',
        summary: '  ERG 阻力延迟  ',
        description: '  详情  ',
        includeDiagnostics: true
      })
    ).toEqual({
      category: 'hardware_control',
      summary: 'ERG 阻力延迟',
      description: '详情',
      includeDiagnostics: true
    })

    expect(() =>
      parseFeedbackSubmitRequest({ category: 'bogus', summary: 'x', includeDiagnostics: true })
    ).toThrow('INVALID_FEEDBACK_CATEGORY')
    expect(() =>
      parseFeedbackSubmitRequest({ category: 'other', summary: '   ', includeDiagnostics: true })
    ).toThrow('INVALID_FEEDBACK_SUMMARY')
    expect(() =>
      parseFeedbackSubmitRequest({ category: 'other', summary: 'a'.repeat(121), includeDiagnostics: true })
    ).toThrow('INVALID_FEEDBACK_SUMMARY')
    expect(() =>
      parseFeedbackSubmitRequest({ category: 'other', summary: 'ok', description: 'b'.repeat(2001), includeDiagnostics: true })
    ).toThrow('INVALID_FEEDBACK_DESCRIPTION')
    expect(() =>
      parseFeedbackSubmitRequest({ category: 'other', summary: 'ok', includeDiagnostics: 'yes' })
    ).toThrow('INVALID_FEEDBACK_INCLUDE_DIAGNOSTICS')
    expect(() =>
      parseFeedbackSubmitRequest({ category: 'other', summary: 'ok', includeDiagnostics: true, extra: 1 })
    ).toThrow('invalid_ipc_payload')

    expect(parseDiagnosticsExportRequest(undefined)).toEqual({})
    expect(parseDiagnosticsExportRequest({ category: 'ble_connection', summary: ' 断链 ' })).toEqual({
      category: 'ble_connection',
      summary: '断链'
    })
    expect(() => parseDiagnosticsExportRequest({ category: 'unknown' })).toThrow('INVALID_FEEDBACK_CATEGORY')

    expect(parseDiagnosticsRevealRequest({ target: 'logs_dir' })).toEqual({ target: 'logs_dir' })
    expect(parseDiagnosticsRevealRequest({ target: 'exported_file', filePath: '/tmp/diag.json' })).toEqual({
      target: 'exported_file',
      filePath: '/tmp/diag.json'
    })
    expect(() => parseDiagnosticsRevealRequest({ target: 'logs_dir', filePath: '/etc/passwd' })).toThrow(
      'INVALID_DIAGNOSTICS_REVEAL_REQUEST'
    )
    expect(() => parseDiagnosticsRevealRequest({ target: 'exported_file', filePath: '' })).toThrow(
      'INVALID_DIAGNOSTICS_REVEAL_PATH'
    )
    expect(() => parseDiagnosticsRevealRequest({ target: 'arbitrary' })).toThrow('INVALID_DIAGNOSTICS_REVEAL_TARGET')
  })
})
