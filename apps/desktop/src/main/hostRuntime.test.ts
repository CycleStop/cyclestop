import { EventEmitter } from 'node:events'
import { describe, expect, test, vi } from 'vitest'

import {
  adaptUtilitySupervisorForHost,
  HostStatusProjector,
  startRuntimeHost,
  type HostRuntimeClient,
  type HostSupervisor
} from './hostRuntime'
import { createDesktopAgentReadTools, createUtilityRuntimeAgentReadBridge } from './desktopIntegration'
import { UtilityRuntimeClient } from './utilityRuntimeClient'
import type { WorkerMessageEventLike, WorkerMessagePortLike } from './runtimeWorker'
import type { RuntimePublicStatus, RuntimeSnapshot } from '../shared/contracts'
import type { TelemetryDelta, WorkerRequest } from '../shared/runtimeBridge'
import {
  UtilityRuntimeBootstrapError,
  type UtilityRuntimeSessionHandle,
  type UtilityRuntimeSupervisor
} from './utilityRuntimeSupervisor'

function createMockSession(onRequest?: (req: WorkerRequest, reply: (msg: unknown) => void) => void): UtilityRuntimeSessionHandle {
  const emitter = new EventEmitter()
  const port: WorkerMessagePortLike = {
    on: (event, listener) => emitter.on(event, listener),
    off: (event, listener) => emitter.off(event, listener),
    postMessage: (message) => {
      const req = message as WorkerRequest
      if (req?.kind === 'request' && onRequest) {
        queueMicrotask(() => {
          onRequest(req, (reply) => {
            const evt: WorkerMessageEventLike = { data: reply }
            emitter.emit('message', evt)
          })
        })
      }
    },
    start: () => {},
    close: () => {}
  }
  return {
    port,
    generationId: 'generation-1',
    addonInfo: {
      runtimeVersion: '1.0.0',
      apiSchemaVersion: 1,
      configSchemaVersion: 2,
      platform: process.platform,
      arch: process.arch,
      antPlusSupported: false
    }
  }
}

function client(overrides: Partial<HostRuntimeClient> = {}): HostRuntimeClient {
  return {
    handshake: vi.fn().mockResolvedValue({
      state: 'ready',
      runtimeVersion: '1.0.0',
      apiSchemaVersion: 1
    }),
    onSnapshot: vi.fn().mockReturnValue(() => undefined),
    startEvents: vi.fn(),
    scan: vi.fn().mockResolvedValue({ runtime: { ready: true, sequence: 1 }, activity: null }),
    retire: vi.fn(),
    ...overrides
  }
}

describe('Desktop Main Runtime Host lifecycle', () => {
  test('safe-stops an incompatible utility runtime before preserving incompatible as the terminal UI state', async () => {
    const published: RuntimePublicStatus[] = []
    const projector = new HostStatusProjector((status) => published.push(structuredClone(status)))
    const methods: string[] = []
    const session = createMockSession((req, reply) => {
      methods.push(req.method)
      if (req.method === 'runtime.health') {
        reply({
          kind: 'response',
          id: req.id,
          ok: true,
          result: {
            runtime_api_schema_version: 1,
            runtime_version: '1.0.0',
            ready: false
          }
        })
      }
    })
    const supervisor: HostSupervisor = {
      start: vi.fn().mockResolvedValue(session),
      getConnection: vi.fn().mockReturnValue(session),
      stop: vi.fn().mockImplementation(async () => {
        projector.supervisor({ state: 'stopped' })
        return undefined
      })
    }
    const onClient = vi.fn()

    await expect(startRuntimeHost({
      supervisor,
      generationId: 'generation-1',
      createClient: (conn, generationId) =>
        new UtilityRuntimeClient({ port: conn.port, generationId, addonInfo: conn.addonInfo }),
      status: projector,
      onSnapshot: vi.fn(),
      onClient
    })).resolves.toBeNull()

    expect(supervisor.stop).toHaveBeenCalledOnce()
    expect(supervisor.stop).toHaveBeenCalledWith(5_000)
    expect(methods).toEqual(['runtime.health'])
    expect(onClient).toHaveBeenLastCalledWith(null)
    expect(published.some((status) => status.state === 'stopped')).toBe(false)
    expect(published.at(-1)).toEqual({
      state: 'incompatible',
      code: 'runtime_schema_incompatible',
      detail: 'runtime_schema_incompatible: expected ready=true, received false',
      runtimeGenerationId: 'generation-1'
    })
  })

  test('starts event projection without unconditional cold-boot BLE scan after a compatible handshake', async () => {
    const published: RuntimePublicStatus[] = []
    let currentGen = 'generation-1'
    let capturedOnLost: ((error: Error) => void) | null = null
    const ready = client({
      getGenerationId: () => currentGen,
      startEvents: vi.fn((onLost) => {
        capturedOnLost = onLost
      })
    })
    const session = createMockSession()
    const supervisor: HostSupervisor = {
      start: vi.fn().mockResolvedValue(session),
      getConnection: vi.fn().mockReturnValue(session),
      stop: vi.fn()
    }

    await expect(startRuntimeHost({
      supervisor,
      generationId: 'generation-1',
      createClient: () => ready,
      status: new HostStatusProjector((status) => published.push(status)),
      onSnapshot: vi.fn<(snapshot: RuntimeSnapshot) => void>(),
      onClient: vi.fn()
    })).resolves.toBe(ready)

    expect(ready.handshake).toHaveBeenCalledOnce()
    expect(ready.startEvents).toHaveBeenCalledOnce()
    // P0-2: cold boot MUST NOT eagerly trigger BLE scan / macOS TCC!
    expect(ready.scan).not.toHaveBeenCalled()
    expect(supervisor.stop).not.toHaveBeenCalled()
    expect(published.at(-1)).toMatchObject({
      state: 'ready',
      runtimeGenerationId: 'generation-1'
    })

    // P0-4: after idle restart changes generationId to gen-2, onLost MUST report gen-2 (never stale gen-1).
    currentGen = 'generation-2'
    capturedOnLost!(new Error('worker exited unexpectedly'))
    expect(published.at(-1)).toEqual({
      state: 'lost',
      detail: 'worker exited unexpectedly',
      runtimeGenerationId: 'generation-2'
    })
  })

  test('supports UtilityRuntimeSupervisor injection via adaptUtilitySupervisorForHost and wires onTelemetryDelta', async () => {
    const published: RuntimePublicStatus[] = []
    const deltas: TelemetryDelta[] = []
    let emitDelta: ((delta: TelemetryDelta) => void) | null = null

    const session: UtilityRuntimeSessionHandle = {
      port: { on: vi.fn(), postMessage: vi.fn() },
      generationId: 'utility-gen-1',
      addonInfo: {
        runtimeVersion: '1.0.0',
        apiSchemaVersion: 1,
        configSchemaVersion: 2,
        platform: process.platform,
        arch: process.arch,
        antPlusSupported: false
      }
    }
    const fakeSupervisor = {
      start: vi.fn().mockResolvedValue(session),
      stop: vi.fn().mockResolvedValue({
        facts: { safe: false, release: { status: 'unconfirmed' } },
        processExited: true,
        hardKilled: false,
        timedOut: false,
        elapsedMs: 12
      }),
      getPort: vi.fn().mockReturnValue(session.port),
      getAddonInfo: vi.fn().mockReturnValue(session.addonInfo),
      getGenerationId: vi.fn().mockReturnValue(session.generationId)
    } as unknown as UtilityRuntimeSupervisor

    const adapted = adaptUtilitySupervisorForHost(fakeSupervisor)
    const utilityClient = client({
      handshake: vi.fn().mockResolvedValue({
        state: 'ready',
        runtimeVersion: '1.0.0',
        apiSchemaVersion: 1,
        runtimeGenerationId: session.generationId
      }),
      onTelemetryDelta: vi.fn((listener) => {
        emitDelta = listener
        return () => {
          emitDelta = null
        }
      })
    })

    const created = await startRuntimeHost({
      supervisor: adapted,
      generationId: session.generationId,
      createClient: (conn) => {
        expect(conn).toBe(session)
        return utilityClient
      },
      status: new HostStatusProjector((status) => published.push(status)),
      onSnapshot: vi.fn(),
      onTelemetryDelta: (delta) => deltas.push(delta),
      onClient: vi.fn()
    })

    expect(created).toBe(utilityClient)
    expect(adapted.getConnection()).toEqual(session)
    expect(published.at(-1)).toMatchObject({
      state: 'ready',
      runtimeGenerationId: 'utility-gen-1'
    })

    const sampleDelta: TelemetryDelta = {
      kind: 'telemetry_delta',
      seq: 2,
      baseStateSeq: 1,
      monotonicMs: 1_500,
      telemetry: {}
    }
    emitDelta!(sampleDelta)
    expect(deltas).toEqual([sampleDelta])

    const facts = await adapted.stop(5_000)
    expect(facts).toEqual({ safe: false, release: { status: 'unconfirmed' } })
    expect(fakeSupervisor.stop).toHaveBeenCalledWith({ totalBudgetMs: 5_000 })
  })

  test('desktopIntegration read tools route through UtilityRuntimeClient read bridge without HTTP fetch', async () => {
    const command = vi.fn(async (method: string): Promise<unknown> => {
      if (method === 'agent.read_training_state') {
        return { version: 1, status: 'active', snapshot: { power: 210 } }
      }
      if (method === 'agent.read_workout_details') {
        return { version: 1, available: true, workout_id: 'sweet-spot-45' }
      }
      throw new Error(`unexpected method ${method}`)
    })

    let activeBridge: ReturnType<typeof createUtilityRuntimeAgentReadBridge> | null =
      createUtilityRuntimeAgentReadBridge({ command: command as never })

    const tools = createDesktopAgentReadTools({
      runtimeReadBridge: () => activeBridge
    })

    await expect(tools.readState()).resolves.toEqual({
      version: 1,
      status: 'active',
      snapshot: { power: 210 }
    })
    await expect(tools.readCourse()).resolves.toEqual({
      version: 1,
      available: true,
      workout_id: 'sweet-spot-45'
    })
    expect(command).toHaveBeenNthCalledWith(1, 'agent.read_training_state', undefined, { timeoutMs: 5_000 })
    expect(command).toHaveBeenNthCalledWith(2, 'agent.read_workout_details', undefined, { timeoutMs: 5_000 })

    // Oversized workout details (> 16 KB) must reject with COURSE_TOO_LARGE
    command.mockResolvedValueOnce({ version: 1, payload: 'x'.repeat(17_000) })
    await expect(tools.readCourse()).rejects.toThrow('COURSE_TOO_LARGE')

    // Superseded runtime generation mid-flight must reject with STATE_UNAVAILABLE
    command.mockImplementationOnce(async () => {
      activeBridge = null
      return { version: 1, status: 'active' }
    })
    await expect(tools.readState()).rejects.toThrow('STATE_UNAVAILABLE')

    // Unavailable bridge rejects cleanly
    await expect(tools.readState()).rejects.toThrow('STATE_UNAVAILABLE')
    await expect(tools.readCourse()).rejects.toThrow('RUNTIME_UNAVAILABLE')
  })

  test('propagates UtilityRuntimeBootstrapError code and detail directly into failed hostStatus', async () => {
    const published: RuntimePublicStatus[] = []
    const projector = new HostStatusProjector((status) => published.push(structuredClone(status)))
    const supervisor: HostSupervisor = {
      start: vi.fn().mockRejectedValue(
        new UtilityRuntimeBootstrapError({
          code: 'ERR_DLOPEN_FAILED',
          message: 'ERR_DLOPEN_FAILED: The specified module could not be found.',
          addonPath: 'C:\\app\\resources\\native\\cyclekit_napi.win32-x64-msvc.node',
          addonExists: true
        })
      ),
      getConnection: vi.fn().mockReturnValue(null),
      stop: vi.fn()
    }

    await expect(
      startRuntimeHost({
        supervisor,
        generationId: 'generation-boot-fail',
        createClient: () => client(),
        status: projector,
        onSnapshot: vi.fn(),
        onClient: vi.fn()
      })
    ).resolves.toBeNull()

    expect(published.at(-1)).toEqual({
      state: 'failed',
      code: 'ERR_DLOPEN_FAILED',
      detail: 'ERR_DLOPEN_FAILED: The specified module could not be found.',
      runtimeGenerationId: 'generation-boot-fail'
    })
  })
})
