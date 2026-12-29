// 仅保留每张画布最后一次完整提交的原始计数。采样方无需逐帧读写 DOM，
// 不串联清理后的画布。时间由 rAF 提供，不代表 GPU 计时器或屏幕呈现。
type Counters = { station: number; world: number; drawCalls: number; triangles: number; at: number }
const counters = new WeakMap<HTMLCanvasElement, Counters>()
export function getSubmittedFrame(canvas: HTMLCanvasElement): Readonly<Counters> | undefined {
  return counters.get(canvas)
}
export function trackSubmittedFrames(canvas: HTMLCanvasElement) {
  const latest: Counters = { station: 0, world: 0, drawCalls: 0, triangles: 0, at: 0 }
  counters.set(canvas, latest)
  return (at: number, station: number, world: number, draws: number, triangles: number) => {
    latest.at = at
    latest.station = station
    latest.world = world
    latest.drawCalls = draws
    latest.triangles = triangles
  }
}
