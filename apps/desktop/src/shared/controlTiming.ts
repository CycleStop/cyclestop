export type ControlTiming = { requestId: string }

type Stage = 't0_ui_click' | 't1_ipc_in' | 't2_http_post' | 't7_host_resolved' | 't8_renderer_applied'

export function logControlTiming(requestId: string | undefined, stage: Stage): void {
  if (!requestId) return
  try {
    const record = { event: 'control_timing', request_id: requestId, [stage]: Date.now() }
    queueMicrotask(() => {
      try { console.info(JSON.stringify(record)) } catch { /* Diagnostics are optional. */ }
    })
  } catch { /* Diagnostics are optional. */ }
}

export function startControlTiming(): ControlTiming | undefined {
  try {
    const requestId = globalThis.crypto.randomUUID()
    logControlTiming(requestId, 't0_ui_click')
    return { requestId }
  } catch {
    return undefined
  }
}
