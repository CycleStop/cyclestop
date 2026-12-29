import type { BufferAttribute, InstancedMesh } from 'three'

// 默认覆盖 176 m。分片固定在道路桩号上，实例槽按分片循环复用。
const defaultLayout = { stripMeters: 4, slots: 44, behind: 7, firstMeter: -140 }
type Layout = typeof defaultLayout & { delay?: Uint8Array }

type FillStrip = (begin: number, end: number, station: number, span: number, strip: number) => void

function dirty(attribute: BufferAttribute, begin: number, end: number) {
  if (attribute.version) {
    // 一帧跨过多片或被裁剪数帧时，合成一个有界范围。不能漏掉未上传的片。
    for (const range of attribute.updateRanges) {
      begin = Math.min(begin, range.start / attribute.itemSize)
      end = Math.max(end, (range.start + range.count) / attribute.itemSize)
    }
    attribute.clearUpdateRanges()
    attribute.addUpdateRange(begin * attribute.itemSize, (end - begin) * attribute.itemSize)
  }
  attribute.needsUpdate = true
}

export function roadsideWindow(
  mesh: InstancedMesh, start: number, last: number, fill: FillStrip, layout: Layout = defaultLayout
) {
  const { stripMeters, slots, behind, firstMeter } = layout
  const firstStrip = Math.ceil(firstMeter / stripMeters)
  const lastStrip = Math.floor(last / stripMeters) - slots
  let previous = -Infinity
  function update(meters: number) {
    if (!Number.isFinite(meters)) return
    const center = Math.floor(meters / stripMeters)
    const from = Math.max(firstStrip, Math.min(lastStrip, center - behind - (layout.delay?.[center] ?? 0)))
    if (from === previous) return
    const left = from > previous ? Math.max(from, previous + slots) : from
    const right = from > previous ? from + slots : Math.min(from + slots, previous)
    let lo = mesh.count, hi = 0
    for (let strip = left; strip < right; strip++) {
      const slot = ((strip % slots) + slots) % slots
      const begin = Math.floor(slot * mesh.count / slots)
      const end = Math.floor((slot + 1) * mesh.count / slots)
      if (begin === end) continue // 低档灌木数可能少于分片数
      fill(begin, end, strip * stripMeters, stripMeters, strip)
      lo = Math.min(lo, begin)
      hi = Math.max(hi, end)
    }
    previous = from
    if (hi === 0) return
    dirty(mesh.instanceMatrix, lo, hi)
    if (mesh.instanceColor) dirty(mesh.instanceColor, lo, hi)
  }
  update(start)
  return update
}
