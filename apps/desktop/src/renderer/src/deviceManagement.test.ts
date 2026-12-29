import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, test, vi } from 'vitest'

import { DeviceManagementModal, type ProductRuntime } from './App'
import type { Snapshot } from './api'

function runtime(options: {
  trainerConnection?: string
  trainerId?: string | null
  trainerLabel?: string | null
  activityState?: string | null
  scanDevices?: Array<{ id: string; kind: string; label: string }>
} = {}): ProductRuntime {
  const snapshot = {
    runtime: { ready: true, sequence: 1 },
    activity: options.activityState ? { state: options.activityState } : null,
    devices: {
      trainer_connection: options.trainerConnection ?? 'disconnected',
      hr_connection: 'disconnected',
      trainer: {
        id: options.trainerId ?? null,
        label: options.trainerLabel ?? null,
        connection: options.trainerConnection ?? 'disconnected',
        operation: null,
        connection_generation: 1
      },
      heart_rate: {
        id: null,
        label: null,
        connection: 'disconnected',
        operation: null,
        connection_generation: 0
      },
      scan: {
        generation: 2,
        status: 'completed',
        started_at: 1,
        deadline: 2,
        devices: options.scanDevices ?? []
      }
    }
  } as Snapshot
  return {
    status: { state: 'ready' },
    snapshot,
    result: null,
    devices: snapshot.devices.scan.devices,
    bindings: { trainer: null, heart_rate: null, voice: null },
    assistant: {
      status: { state: 'disconnected' }, devices: [], binding: null, scanStatus: 'idle', operation: null, error: null,
      discover: vi.fn(), connect: vi.fn(), disconnect: vi.fn(), openAssistant: vi.fn()
    },
    deviceIssues: { trainer: null, heart_rate: null },
    error: null,
    ready: true,
    busy: false,
    health: null,
    desktopEnd: null,
    discover: vi.fn(),
    connectDevice: vi.fn(),
    disconnectDevice: vi.fn(),
    retryClearBinding: vi.fn(),
    retrySaveBinding: vi.fn(),
    startWorkout: vi.fn(),
    startSegment: vi.fn(),
    enterSegment: vi.fn(),
    setTrainerDifficulty: vi.fn(),
    setIntensity: vi.fn(),
    setMode: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    skip: vi.fn(),
    end: vi.fn()
  }
}

function trainerSection(markup: string): string {
  const match = markup.match(/<section class="device-result-section" data-device-kind="trainer">([\s\S]*?)<\/section>/)
  if (!match) throw new Error('trainer section was not rendered')
  return match[1]
}

describe('Renderer device management facts', () => {
  test('shows the connected Runtime projection with empty scan candidates and never calls it undiscovered', () => {
    const markup = renderToStaticMarkup(createElement(DeviceManagementModal, {
      runtime: runtime({
        trainerConnection: 'connected',
        trainerId: 'trainer-current',
        trainerLabel: 'Current Trainer',
        scanDevices: []
      }),
      scanRequested: true,
      onClose: vi.fn(),
      onDiscover: vi.fn()
    }))
    const trainer = trainerSection(markup)
    expect(trainer).toContain('Current Trainer')
    expect(trainer).toContain('已连接')
    expect(trainer).toContain('断开连接')
    expect(trainer).not.toContain('未发现设备')
  })

  test('does not expose stale scan candidates until the user explicitly requests discovery', () => {
    const markup = renderToStaticMarkup(createElement(DeviceManagementModal, {
      runtime: runtime({
        scanDevices: [{ id: 'trainer-old-scan', kind: 'trainer', label: 'Old Scan Trainer' }]
      }),
      scanRequested: false,
      onClose: vi.fn(),
      onDiscover: vi.fn()
    }))
    const trainer = trainerSection(markup)
    expect(trainer).toContain('发现设备')
    expect(trainer).not.toContain('Old Scan Trainer')
    expect(trainer).not.toContain('未发现设备')
  })

  test('keeps a disconnect-failed Runtime device manageable and exposes retry disconnect', () => {
    const failed = runtime({
      trainerConnection: 'disconnect_failed',
      trainerId: 'trainer-current',
      trainerLabel: 'Current Trainer',
      scanDevices: []
    })
    failed.deviceIssues.trainer = 'disconnect_failed'
    const markup = renderToStaticMarkup(createElement(DeviceManagementModal, {
      runtime: failed,
      scanRequested: true,
      onClose: vi.fn(),
      onDiscover: vi.fn()
    }))
    const trainer = trainerSection(markup)
    expect(trainer).toContain('Current Trainer')
    expect(trainer).toContain('断开失败')
    expect(trainer).toContain('重试断开')
    expect(trainer).not.toContain('发现设备')
    expect(trainer).not.toContain('未发现设备')
  })

  test('uses retained binding only to label disconnect recovery when Runtime is already projected disconnected', () => {
    const failed = runtime({
      trainerConnection: 'disconnected',
      trainerId: null,
      trainerLabel: null,
      scanDevices: [{ id: 'trainer-candidate', kind: 'trainer', label: 'Candidate Trainer' }]
    })
    failed.bindings!.trainer = {
      kind: 'trainer',
      id: 'trainer-retained',
      label: 'Retained Trainer'
    }
    failed.deviceIssues.trainer = 'disconnect_failed'
    const markup = renderToStaticMarkup(createElement(DeviceManagementModal, {
      runtime: failed,
      scanRequested: true,
      onClose: vi.fn(),
      onDiscover: vi.fn()
    }))
    const trainer = trainerSection(markup)
    expect(trainer).toContain('Retained Trainer')
    expect(trainer).toContain('断开失败')
    expect(trainer).toContain('重试断开')
    expect(trainer).not.toContain('Candidate Trainer')
    expect(trainer).not.toContain('发现设备')
    expect(trainer).not.toContain('未发现设备')
  })

  test('uses the Host disconnect failure itself as recovery truth when no binding was ever saved', () => {
    const failed = runtime({
      trainerConnection: 'disconnected',
      trainerId: null,
      trainerLabel: null,
      scanDevices: [{ id: 'trainer-candidate', kind: 'trainer', label: 'Candidate Trainer' }]
    })
    failed.deviceIssues.trainer = 'disconnect_failed'
    const markup = renderToStaticMarkup(createElement(DeviceManagementModal, {
      runtime: failed,
      scanRequested: true,
      onClose: vi.fn(),
      onDiscover: vi.fn()
    }))
    const trainer = trainerSection(markup)
    expect(trainer).toContain('骑行台（断开未确认）')
    expect(trainer).toContain('断开失败')
    expect(trainer).toContain('重试断开')
    expect(trainer).not.toContain('Candidate Trainer')
    expect(trainer).not.toContain('发现设备')
    expect(trainer).not.toContain('未发现设备')
  })

  test.each(['running', 'paused', 'error', 'ending'])('disables device changes while Activity is %s', (activityState) => {
    const markup = renderToStaticMarkup(createElement(DeviceManagementModal, {
      runtime: runtime({
        trainerConnection: 'connected',
        trainerId: 'trainer-current',
        trainerLabel: 'Current Trainer',
        activityState
      }),
      scanRequested: false,
      onClose: vi.fn(),
      onDiscover: vi.fn()
    }))
    expect(trainerSection(markup)).toMatch(/<button type="button" disabled="">断开连接<\/button>/)
  })
})

test('unified devices destination renders inline, hides local voice input when Assistant is disabled, and has no modal close control', () => {
  const markup = renderToStaticMarkup(createElement(DeviceManagementModal, {
    runtime: runtime(), scanRequested: false, onClose: vi.fn(), onDiscover: vi.fn(), inline: true
  }))
  expect(markup).toContain('class="device-page"')
  expect(markup).not.toContain('本地语音输入')
  expect(markup).not.toContain('VOICE')
  expect(markup).not.toContain('aria-modal')
  expect(markup).not.toContain('关闭设备管理')
})

test('device discovery locks while waiting for motion', () => {
  const markup = renderToStaticMarkup(createElement(DeviceManagementModal, {
    runtime: runtime({ activityState: 'waiting_for_motion' }), scanRequested: false, onClose: vi.fn(), onDiscover: vi.fn()
  }))
  expect(trainerSection(markup)).toMatch(/<button[^>]*disabled[^>]*>\s*发现设备/)
})
