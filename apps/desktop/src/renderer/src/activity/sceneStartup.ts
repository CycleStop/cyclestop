type Timer = ReturnType<typeof setTimeout>

// 锁屏或切后台时 WebKit 可以完全停发 rAF。此时尚未收到首帧不能判定为设备失败。
export function watchSceneStartup(
  signal: AbortSignal, expired: () => void, paused = () => false,
  schedule: (fn: () => void, ms: number) => Timer = (fn, ms) => setTimeout(fn, ms),
  cancel: (id: Timer) => void = id => clearTimeout(id),
  timeoutMs = 60_000
) {
  const page = typeof document === 'undefined' ? null : document
  let timer: Timer | undefined
  let stopped = signal.aborted
  function clear() {
    if (timer !== undefined) cancel(timer)
    timer = undefined
  }
  function stop() {
    stopped = true
    clear()
    page?.removeEventListener('visibilitychange', update)
    signal.removeEventListener('abort', stop)
  }
  function update() {
    if (stopped) return
    if (page?.hidden || paused()) return clear()
    if (timer === undefined) timer = schedule(() => {
      timer = undefined
      if (stopped || page?.hidden || paused()) return
      stop()
      expired()
    }, timeoutMs)
  }
  if (!stopped) {
    signal.addEventListener('abort', stop, { once: true })
    page?.addEventListener('visibilitychange', update)
    update()
  }
  return { update, stop }
}
