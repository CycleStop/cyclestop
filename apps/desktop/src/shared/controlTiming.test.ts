import { expect, test, vi } from 'vitest'
import { parseControlTiming } from '../main/ipcValidation'
import { logControlTiming, startControlTiming } from './controlTiming'

test('UI and renderer diagnostics are optional, correlated and fail safe', async () => {
  const info = vi.spyOn(console, 'info').mockImplementation(() => {})
  try {
    const timing = startControlTiming()
    expect(timing).toBeDefined()
    expect(parseControlTiming(timing)).toEqual(timing)
    expect(parseControlTiming({ requestId: 'bad' })).toBeUndefined()
    logControlTiming(timing?.requestId, 't1_ipc_in')
    logControlTiming(timing?.requestId, 't8_renderer_applied')
    await Promise.resolve()
    expect(info.mock.calls.map(([payload]) => JSON.parse(payload))).toEqual(
      ['t0_ui_click', 't1_ipc_in', 't8_renderer_applied'].map(stage => ({
        event: 'control_timing', request_id: timing?.requestId, [stage]: expect.any(Number)
      }))
    )
    info.mockImplementation(() => { throw new Error('unavailable') })
    expect(() => logControlTiming(timing?.requestId, 't8_renderer_applied')).not.toThrow()
    await Promise.resolve()
  } finally {
    info.mockRestore()
  }
})
