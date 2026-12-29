import { expect, test } from 'vitest'
import { createFramePacer } from './framePacer'

test.each([14.6, 18.7])('60 Hz jitter starting at %f ms never drops a 60 fps frame', first => {
  const pacer = createFramePacer(60)
  const half = createFramePacer(30)
  let now = 0
  for (let i = 0; i < 3600; i++) {
    pacer.shouldRender(now)
    expect(half.shouldRender(now)).toBe(i % 2 === 0)
    now += i % 2 === 0 ? first : 33.3 - first
  }
  expect(pacer.snapshot()).toMatchObject({ renderedFrames: 3600, skippedFrames: 0 })
})

test.each([60, 90, 120, 144])('%i Hz keeps the fractional phase at both frame caps', hz => {
  for (const cap of [30, 60]) {
    const pacer = createFramePacer(cap)
    const ticks: number[] = []
    for (let i = 0; i < hz * 60; i++) {
      if (pacer.shouldRender(Math.round(i * 10000 / hz) / 10)) ticks.push(i)
    }
    expect(ticks).toHaveLength(cap * 60)
    // Non-integral ratios can only alternate the two nearest VSync counts.
    const gaps = ticks.slice(1).map((tick, i) => tick - ticks[i])
    expect(Math.min(...gaps)).toBe(Math.floor(hz / cap))
    expect(Math.max(...gaps)).toBe(Math.ceil(hz / cap))
    expect(Math.max(...ticks.map((tick, i) => Math.abs(tick - i * hz / cap)))).toBeLessThan(1)
  }
})

test('resume, clock reset and cap changes start a new schedule without catch-up', () => {
  const pacer = createFramePacer(60)
  const sample = (...times: number[]) => times.map(t => pacer.shouldRender(t))
  expect(sample(0, 8, 980, 988, 997)).toEqual([true, false, true, false, true])
  pacer.setPaused(true)
  expect(sample(1000, 1100)).toEqual([false, false])
  pacer.setPaused(false)
  expect(sample(1101, 1109, 1118)).toEqual([true, false, true])
  pacer.setFpsCap(30)
  expect(sample(1120, 1136)).toEqual([true, false])
  pacer.setFpsCap(30)
  expect(sample(1144, 1153, 0, 8, 33)).toEqual([false, true, true, false, true])
  pacer.reset()
  expect(pacer.snapshot()).toMatchObject({ fpsCap: 30, skippedFrames: 0, renderedFrames: 0 })
  expect(sample(34, 42)).toEqual([true, false])
})
