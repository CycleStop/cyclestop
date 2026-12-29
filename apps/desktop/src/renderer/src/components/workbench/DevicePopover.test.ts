import { auditTextHygiene } from '../../../../../../../tools/public-audit.mjs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

import { ASSISTANT_CLIENT_ENABLED } from '../../../../shared/featureFlags'
import type { ProductRuntime } from '../../App'
import { DevicePopover } from './DevicePopover'

function makeRuntime(overrides: {
  trainerConnected?: boolean
  hrConnected?: boolean
  powerW?: number
  cadenceRpm?: number
  hrBpm?: number
} = {}): ProductRuntime {
  const trainerConn = overrides.trainerConnected ? 'connected' : 'disconnected'
  const hrConn = overrides.hrConnected ? 'connected' : 'disconnected'
  return {
    ready: true,
    busy: false,
    status: { state: 'ready' },
    error: null,
    health: { scan_window_seconds: 15 } as never,
    result: null,
    desktopEnd: null,
    devices: [
      { id: 'trainer-1', kind: 'trainer', label: 'Wahoo KICKR CORE' },
      { id: 'hr-1', kind: 'heart_rate', label: 'Magene H603' }
    ] as never,
    bindings: { trainer: null, heart_rate: null, voice: null },
    deviceIssues: { trainer: null, heart_rate: null },
    snapshot: {
      runtime: { ready: true, sequence: 1 },
      activity: null,
      devices: {
        trainer_connection: trainerConn,
        hr_connection: hrConn,
        trainer: {
          id: overrides.trainerConnected ? 'trainer-1' : null,
          label: overrides.trainerConnected ? 'Wahoo KICKR CORE' : null,
          connection: trainerConn,
          operation: null
        },
        heart_rate: {
          id: overrides.hrConnected ? 'hr-1' : null,
          label: overrides.hrConnected ? 'Magene H603' : null,
          connection: hrConn,
          operation: null
        },
        capabilities: { supports_simulation: true },
        scan: {
          generation: 1,
          status: 'completed',
          devices: []
        }
      },
      telemetry: {
        power: overrides.powerW != null ? { current: true, value: overrides.powerW } : undefined,
        cadence: overrides.cadenceRpm != null ? { current: true, value: overrides.cadenceRpm } : undefined,
        heart_rate: overrides.hrBpm != null ? { current: true, value: overrides.hrBpm } : undefined
      }
    } as never,
    assistant: {
      status: { state: 'connected', id: 'mic-1', label: 'USB Mic', voiceActive: true },
      devices: [{ id: 'mic-1', label: 'USB Mic' }],
      binding: { kind: 'voice', id: 'mic-1', label: 'USB Mic' },
      scanStatus: 'completed',
      operation: null,
      error: '语音外设异常',
      discover: vi.fn(),
      connect: vi.fn(),
      disconnect: vi.fn(),
      openAssistant: vi.fn()
    },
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

describe('DevicePopover Assistant soft-hide', () => {
  it('hides local voice peripheral card and Assistant/Space copy when ASSISTANT_CLIENT_ENABLED is false while preserving trainer & HR UX', () => {
    expect(ASSISTANT_CLIENT_ENABLED).toBe(false)

    const html = renderToStaticMarkup(
      createElement(DevicePopover, {
        open: true,
        runtime: makeRuntime({
          trainerConnected: true,
          hrConnected: false,
          powerW: 235,
          cadenceRpm: 91
        }),
        scanRequested: true,
        pendingLaunch: null,
        onDiscover: vi.fn(),
        onClose: vi.fn(),
        onClearPendingLaunch: vi.fn()
      })
    )

    // Voice peripheral section and all Assistant / Space voice copy must be hidden
    expect(html).not.toContain('本地语音外设')
    expect(html).not.toContain('Assistant')
    expect(html).not.toContain('按住空格键')
    expect(html).not.toContain('device-voice-card')
    expect(html).not.toContain('USB Mic')
    expect(html).not.toContain('语音外设异常')

    // Trainer & heart rate management remain 100% intact
    expect(html).toContain('FTMS/FE-C 骑行台 · BLE 心率')
    expect(html).toContain('智能骑行台')
    expect(html).toContain('Wahoo KICKR CORE')
    expect(html).toContain('235 W · 91 rpm')
    expect(html).toContain('支持 ERG 控阻与 SIM 实时变坡')
    expect(html).toContain('心率监测器')
    expect(html).toContain('Magene H603')
    expect(html).toContain('扫描附近')
    expect(auditTextHygiene('rendered', html).filter(f => f.ruleId.startsWith('REDLINE_'))).toEqual([])
  })

  it('Item 211 P0-3: keeps DevicePopover in sync for runtime starting/failed banners, feedback export button, tooltips, and scan errors', () => {
    const base = makeRuntime()
    const startingHtml = renderToStaticMarkup(
      createElement(DevicePopover, {
        open: true,
        runtime: { ...base, ready: false, status: { state: 'starting' }, snapshot: null },
        scanRequested: false,
        pendingLaunch: null,
        onDiscover: vi.fn(),
        onOpenFeedback: vi.fn(),
        onClose: vi.fn(),
        onClearPendingLaunch: vi.fn()
      })
    )
    expect(startingHtml).toContain('data-testid="device-runtime-status-banner"')
    expect(startingHtml).toContain('训练引擎正在启动，请稍候几秒…')
    expect(startingHtml).toContain('title="训练引擎正在启动，请稍候几秒后再扫描"')

    const failedHtml = renderToStaticMarkup(
      createElement(DevicePopover, {
        open: true,
        runtime: {
          ...base,
          ready: false,
          status: { state: 'failed', code: 'ERR_DLOPEN_FAILED', detail: 'ERR_DLOPEN_FAILED: missing DLL' },
          snapshot: null
        },
        scanRequested: false,
        pendingLaunch: null,
        onDiscover: vi.fn(),
        onOpenFeedback: vi.fn(),
        onClose: vi.fn(),
        onClearPendingLaunch: vi.fn()
      })
    )
    expect(failedHtml).toContain('训练引擎启动失败，常见原因：安全软件拦截或缺少系统运行库')
    expect(failedHtml).toContain('data-testid="device-runtime-feedback-btn"')
    expect(failedHtml).toContain('反馈并导出诊断日志')

    const scanErrorHtml = renderToStaticMarkup(
      createElement(DevicePopover, {
        open: true,
        runtime: base,
        scanRequested: true,
        scanError: '扫描附近设备超时，请确认系统蓝牙已开启并重试',
        pendingLaunch: null,
        onDiscover: vi.fn(),
        onOpenFeedback: vi.fn(),
        onClose: vi.fn(),
        onClearPendingLaunch: vi.fn()
      })
    )
    expect(scanErrorHtml).toContain('data-testid="device-scan-error-banner"')
    expect(scanErrorHtml).toContain('扫描附近设备超时，请确认系统蓝牙已开启并重试')
  })
})
