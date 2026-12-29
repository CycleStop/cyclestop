import { Color, InstancedMesh, Matrix4 } from 'three'
import { expect, it } from 'vitest'
import { roadsideWindow } from './roadsideWindow'

function makeVerge(at: number) {
  const mesh = new InstancedMesh(undefined, undefined, 6500)
  const visits: number[] = []
  const matrix = new Matrix4()
  const tint = new Color()
  const update = roadsideWindow(mesh, at, 15_000, (begin, end, start, span, id) => {
    visits.push(start)
    for (let i = begin; i < end; i++) {
      mesh.setMatrixAt(i, matrix.makeTranslation(i - begin, id, start + span * .5))
      mesh.setColorAt(i, tint.setRGB(i - begin, id, span))
    }
  })
  function read() {
    return [mesh.instanceMatrix.array.slice(), mesh.instanceColor!.array.slice()]
  }
  return { mesh, visits, update, read }
}

it('按桩号增量填充植物，稳定路面附近的实例，负数和回看沿用同一分片', () => {
  const { mesh, visits, update, read } = makeVerge(0)
  expect(visits).toHaveLength(44)
  expect(new Set(visits).size).toBe(44)
  const original = read()
  update(3.99)
  expect(visits).toHaveLength(44)
  update(4)
  expect(visits.slice(44)).toEqual([148])
  expect(mesh.instanceMatrix.updateRanges[0].count).toBeLessThan(16 * 150)
  expect(mesh.instanceColor!.updateRanges[0].count).toBeLessThan(3 * 150)
  update(0)
  expect(visits.at(-1)).toBe(-28)
  expect(read()).toEqual(original)
  update(-.1)
  expect(visits.at(-1)).toBe(-32)
})

it('北京低档的空分片不触发上传，下一片只填充远端的新植株', () => {
  const mesh = new InstancedMesh(undefined, undefined, 120)
  const fill = (begin: number, end: number, start: number) => {
    expect(end - begin).toBe(1)
    mesh.setMatrixAt(begin, new Matrix4().makeTranslation(start, 0, 0))
  }
  const update = roadsideWindow(mesh, 32, 5000, fill, { stripMeters: 1.6, slots: 124, behind: 20, firstMeter: -180 })
  const version = mesh.instanceMatrix.version
  const first = mesh.instanceMatrix.array.slice()
  update(34) // 回收第 0 片，空槽
  expect(mesh.instanceMatrix.version).toBe(version)
  update(36)
  expect(mesh.instanceMatrix.updateRanges).toEqual([{ start: 0, count: 16 }])
  expect(mesh.instanceMatrix.array[12]).toBe(200)
  expect(mesh.instanceMatrix.array.slice(16)).toEqual(first.slice(16))
  update(32)
  expect(mesh.instanceMatrix.array).toEqual(first)
})

it('急弯保留原分片，离开时分步补齐，回看复用同一批位置', () => {
  const mesh = new InstancedMesh(undefined, undefined, 4)
  const visits: number[] = []
  const delay = new Uint8Array([0, 0, 1, 2, 1, 0])
  const update = roadsideWindow(mesh, 2, 100, (begin, _end, start) => {
    visits.push(start)
    mesh.setMatrixAt(begin, new Matrix4().makeTranslation(start, 0, 0))
  }, { stripMeters: 2, slots: 4, behind: 1, firstMeter: 0, delay })
  const original = mesh.instanceMatrix.array.slice()
  update(4)
  update(6)
  expect(visits).toEqual([0, 2, 4, 6])
  update(8)
  expect(visits.slice(4)).toEqual([8, 10])
  update(10)
  expect(visits.slice(6)).toEqual([12, 14])
  update(6)
  expect(mesh.instanceMatrix.array).toEqual(original)
})

it('大幅跳站、反向和多帧未上传，不丢更新、不累积范围，与直接载入相同', () => {
  const { mesh, update, read, visits } = makeVerge(12_600)
  for (const at of [12_700, 451, -500, 15_100, 14_999, 488, 476]) {
    const start = visits.length
    update(at)
    expect(visits.length - start).toBeLessThanOrEqual(44)
    expect(mesh.instanceMatrix.updateRanges.length).toBeLessThanOrEqual(1)
    const expected = makeVerge(at)
    const actual = read()
    const direct = expected.read()
    expect(actual.every((a, i) => a.every((x, j) => x === direct[i][j]))).toBe(true)
  }
  const n = visits.length
  update(Number.NaN)
  update(476)
  expect(visits.length).toBe(n)
})
