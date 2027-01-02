import { EventEmitter } from 'node:events'
import { describe, expect, test, vi } from 'vitest'

import { dedupeDiagnosticEvents, fallbackFailedEnd, resolveEndIntent, restoreActivitySession, shellChanged, shouldAutoFallback, shouldEnterDiagnostics, shouldRestoreActivity } from './sessionLifecycle'
import { UtilityRuntimeClient } from '../../main/utilityRuntimeClient'
import type { WorkerMessageEventLike, WorkerMessagePortLike } from '../../main/runtimeWorker'
import type { WorkerRequest } from '../../shared/runtimeBridge'
import type { Snapshot } from './api'
import type { CatalogWorkout } from './workoutCatalog'

describe('desktop session lifecycle', () => {
  test('dismissal is scoped to the ended session, not a navigation destination', () => {
    expect(shouldRestoreActivity('ended', 'session-a', null)).toBe(true)
    expect(shouldRestoreActivity('ended', 'session-a', 'session-a')).toBe(false)
    expect(shouldRestoreActivity('running', 'session-b', 'session-a')).toBe(true)
    expect(shouldRestoreActivity('ended', 'session-b', 'session-a')).toBe(true)
  })
  test('auto fallback requires an existing explicit End intent', () => {
    expect(shouldAutoFallback({ state: 'lost' }, null)).toBe(false)
    expect(shouldAutoFallback({ state: 'lost' }, { sessionId: 's1', requestId: 'end-1' })).toBe(true)
  })
  test('a live snapshot push after End drives fallback without a connection failure', async () => {
    const intent = { sessionId: 's1', requestId: 'end-1' }
    const pending = { runtime: { ready: true, sequence: 1 }, diagnostics: { session_id: 's1' },
      activity: { state: 'ending', end_operation: { id: 'op1', request_id: 'end-1', status: 'pending' } } } as Snapshot
    const failed = { ...pending, runtime: { ready: true, sequence: 2 }, activity: { ...pending.activity!, end_operation: {
      id: 'op1', request_id: 'end-1', status: 'failed' as const, error_code: 'end_operation_failed'
    } } }
    let current = pending
    const emitter = new EventEmitter()
    const port: WorkerMessagePortLike = {
      on: (event, listener) => emitter.on(event, listener),
      off: (event, listener) => emitter.off(event, listener),
      postMessage: (message) => {
        const req = message as WorkerRequest
        if (req?.kind !== 'request') return
        queueMicrotask(() => {
          const result = req.method === 'activity.end'
            ? { accepted: true, end_operation_id: 'op1' }
            : current
          const evt: WorkerMessageEventLike = { data: { kind: 'response', id: req.id, ok: true, result } }
          emitter.emit('message', evt)
        })
      },
      start: () => {},
      close: () => {}
    }
    const client = new UtilityRuntimeClient({ port, generationId: 'test' })
    let screen = 'ending'
    let previous: Snapshot | null = null
    const fallback = vi.fn(async () => { screen = 'incomplete result' })
    const lost = vi.fn()
    try {
      client.startEvents(lost)
      client.onSnapshot(value => {
        const snapshot = value as unknown as Snapshot
        if (shellChanged(previous, snapshot)) void fallbackFailedEnd(snapshot, intent, fallback)
        previous = snapshot
      })
      await client.end(intent.requestId)
      expect(fallback).not.toHaveBeenCalled()
      current = failed
      emitter.emit('message', { data: { kind: 'state_snapshot', snapshot: failed } } satisfies WorkerMessageEventLike)
      await vi.waitFor(() => expect(fallback).toHaveBeenCalledExactlyOnceWith('end_operation_failed'))
      expect(lost).not.toHaveBeenCalled()
      expect(screen).toBe('incomplete result')
      expect(fallbackFailedEnd(failed, { ...intent, requestId: 'other' }, fallback)).toBeUndefined()
      expect(fallbackFailedEnd(failed, { ...intent, sessionId: 'other' }, fallback)).toBeUndefined()
      expect(fallbackFailedEnd({ ...failed, activity: { ...failed.activity, state: 'ended' } }, intent, fallback)).toBeUndefined()
    } finally { client.retire() }
  })
  test('keeps request ids only within their matching Session', () => {
    expect(resolveEndIntent(JSON.stringify({ sessionId: 's1', requestId: 'old' }), 's1', () => 'new').requestId).toBe('old')
    expect(resolveEndIntent(JSON.stringify({ sessionId: 's1', requestId: 'old' }), 's2', () => 'new').requestId).toBe('new')
  })
  test('deduplicates desktop and Runtime diagnostic events by event_id', () => {
    expect(dedupeDiagnosticEvents([{ event_id: 'a', code: 'runtime', message: '', occurred_at: 1 }, { event_id: 'a', code: 'desktop', message: '', occurred_at: 2 }]).map((event) => event.code)).toEqual(['desktop'])
    expect(shouldEnterDiagnostics(true)).toBe(true)
    expect(shouldEnterDiagnostics(false)).toBe(false)
  })
  test('rebuilds an active Session from the Host workout DTO and Runtime setup after reload', () => {
    const workout = { id: 'csp-test-ride-5' } as CatalogWorkout
    const restored = restoreActivitySession(workout, { state: 'created', setup: { baseline_ftp_watts: 260, intensity_percent: 101, global_control_mode: 'erg' } })
    expect(restored).toMatchObject({ ftp: 260, intensity: 101, controlMode: 'ERG', workout: { id: 'csp-test-ride-5' } })
  })
})

test('restores a segment with the Runtime ID and locked FTP without a workout setup', () => {
  const segment = { id: 'csp-synth-short-climb' } as import('../../shared/segmentContracts').CatalogSegment
  expect(restoreActivitySession(null, { state: 'paused', setup: null }, { segment, id: segment.id, ftp: 240 }))
    .toEqual({ kind: 'segment_sim', segment, ftp: 240 })
  expect(restoreActivitySession(null, { state: 'running', setup: null }, { segment, id: 'wrong-id', ftp: 240 })).toBeNull()
})

test('shellChanged compares scan and device operations structurally without false positives or misses', () => {
  const base = {
    runtime: { ready: true, sequence: 1 },
    result: { state: 'none' },
    devices: {
      trainer_connection: 'connected',
      hr_connection: 'disconnected',
      trainer: {
        id: 't1', label: 'Trainer', connection: 'connected', connection_generation: 1,
        operation: { generation: 1, status: 'idle', device_id: 't1', error: null }
      },
      heart_rate: {
        id: null, label: null, connection: 'disconnected', connection_generation: 0,
        operation: null
      },
      scan: {
        generation: 2, status: 'completed', started_at: 100, deadline: 115,
        devices: [{ id: 't1', kind: 'trainer', label: 'Trainer' }]
      },
      capabilities: { supports_simulation: true }
    }
  } as unknown as Snapshot

  const clonedSame = structuredClone(base)
  clonedSame.runtime.sequence = 2
  expect(shellChanged(base, clonedSame)).toBe(false)

  const changedDevice = structuredClone(base)
  changedDevice.devices.scan.devices.push({ id: 'h1', kind: 'heart_rate', label: 'HR' })
  expect(shellChanged(base, changedDevice)).toBe(true)

  const changedOp = structuredClone(base)
  changedOp.devices.trainer.operation!.status = 'connecting'
  expect(shellChanged(base, changedOp)).toBe(true)
})
