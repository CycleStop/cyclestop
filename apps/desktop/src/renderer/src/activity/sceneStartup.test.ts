import { afterEach, expect, it, vi } from 'vitest'
import { watchSceneStartup } from './sceneStartup'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('锁屏中的首帧不超时，回到前台和恢复骑行后才开始等，重复恢复不无限延期', () => {
  vi.useFakeTimers()
  const doc = Object.assign(new EventTarget(), { hidden: true })
  vi.stubGlobal('document', doc)
  const expired = vi.fn()
  let paused = false
  const ticket = watchSceneStartup(new AbortController().signal, expired, () => paused)
  vi.advanceTimersByTime(90_000)
  paused = true
  doc.hidden = false
  doc.dispatchEvent(new Event('visibilitychange'))
  vi.advanceTimersByTime(90_000)
  expect(expired).not.toHaveBeenCalled()
  paused = false
  ticket.update()
  vi.advanceTimersByTime(59_999)
  expect(expired).not.toHaveBeenCalled()
  ticket.update()
  vi.advanceTimersByTime(1)
  expect(expired).toHaveBeenCalledOnce()
  doc.dispatchEvent(new Event('visibilitychange'))
  expect(vi.getTimerCount()).toBe(0)
})

it.each(['ready', 'abort'])('启动中断再切回不会复活旧画布上的超时计时器 · %s', mode => {
  vi.useFakeTimers()
  const doc = Object.assign(new EventTarget(), { hidden: false })
  vi.stubGlobal('document', doc)
  const abort = new AbortController()
  const expired = vi.fn()
  const ticket = watchSceneStartup(abort.signal, expired)
  vi.advanceTimersByTime(55_000)
  doc.hidden = true
  doc.dispatchEvent(new Event('visibilitychange'))
  vi.advanceTimersByTime(90_000)
  if (mode === 'ready') ticket.stop()
  else abort.abort()
  doc.hidden = false
  doc.dispatchEvent(new Event('visibilitychange'))
  ticket.update()
  expect(vi.getTimerCount()).toBe(0)
  expect(expired).not.toHaveBeenCalled()
})
