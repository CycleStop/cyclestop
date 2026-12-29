import { expect, it } from 'vitest'
import {
  BoxGeometry, Color, DodecahedronGeometry, InstancedMesh, Matrix4, MeshBasicMaterial, PerspectiveCamera,
  Scene, WebGPUCoordinateSystem
} from 'three'
import { roadsideVisibility } from './instanceCulling'

it('南岸延长雪山视距时保持树林的原可视距离，近远石块都不进入镜面', () => {
  const scene = new Scene()
  const camera = new PerspectiveCamera(50, 1.6, .5, 24000)
  camera.coordinateSystem = WebGPUCoordinateSystem
  camera.updateProjectionMatrix()
  const block = (name: string, z: number, reflect: boolean) => {
    const mesh = new InstancedMesh(new DodecahedronGeometry(1, 1), new MeshBasicMaterial(), 1)
    mesh.name = name
    mesh.userData.skipReflection = !reflect
    mesh.setMatrixAt(0, new Matrix4().makeTranslation(0, 0, z))
    scene.add(mesh)
    return mesh
  }
  const stone = block('Sayram shoreline boulders', -1500, false)
  const fence = block('Prairie fence posts', -1500, false)
  const reflected = block('Prairie fence posts', -1500, true)
  const spruce = block('Tianshan snow spruce canopies', -7200, true)
  const update = roadsideVisibility(scene)
  const far = scene.getObjectByName('Distant shoreline boulders') as InstancedMesh
  update(camera)
  expect(far.userData.skipReflection).toBe(true)
  expect([stone.count, far.count, fence.count, reflected.count, spruce.visible]).toEqual([0, 1, 0, 1, false])
  camera.position.z = -1200
  update(camera)
  expect([stone.count, far.count, fence.count, reflected.count, spruce.visible]).toEqual([1, 0, 1, 1, true])
  camera.position.z = 0
  update(camera)
  expect([stone.count, far.count, fence.count, spruce.visible]).toEqual([0, 1, 0, false])
})

it('大麓寺护栏按视锥筛选，远处仍可见且不改动竹林 LOD', () => {
  const scene = new Scene()
  const camera = new PerspectiveCamera(50, 1, .1, 4800)
  camera.coordinateSystem = WebGPUCoordinateSystem
  camera.updateProjectionMatrix()
  const [rail, post, grove] = ['Dalusi valley W-beam', 'Dalusi guardrail posts', 'Dalusi moso bamboo culms'].map(name => {
    const mesh = new InstancedMesh(new BoxGeometry(), new MeshBasicMaterial(), 64)
    mesh.name = name
    for (let i = 0; i < 64; i++) mesh.setMatrixAt(i, new Matrix4().makeTranslation(0, i * .2, i < 32 ? -1500 : 100))
    scene.add(mesh)
    return mesh
  })
  const update = roadsideVisibility(scene)
  update(camera)
  expect([rail.count, post.count, grove.count]).toEqual([32, 32, 64])
  camera.position.z = 200
  update(camera)
  expect([rail.count, post.count, grove.count]).toEqual([64, 64, 64])
})

it('只重排可见的静态分组，矩阵与实例色保持对应，移出后重新进入可恢复', () => {
  const scene = new Scene()
  const camera = new PerspectiveCamera(60, 1, .1, 90)
  camera.coordinateSystem = WebGPUCoordinateSystem
  camera.updateProjectionMatrix()
  const mesh = new InstancedMesh(new BoxGeometry(), new MeshBasicMaterial(), 65)
  mesh.name = 'Alpine spruce canopies'
  for (let i = 0; i < mesh.count; i++) {
    mesh.setMatrixAt(i, new Matrix4().makeTranslation(100 * Math.floor(i / 32), 0, -12))
    mesh.setColorAt(i, new Color(i / 65, 0, 0))
  }
  const shadow = mesh.clone()
  shadow.castShadow = true
  const field = mesh.clone()
  field.frustumCulled = false
  scene.add(mesh, shadow, field)
  const update = roadsideVisibility(scene)
  const pose = new Matrix4()
  const color = new Color()
  for (const x of [0, 100, 200, 400, 0, 200, 100]) {
    camera.position.x = x
    update(camera)
    const count = x === 400 ? 0 : x === 200 ? 1 : 32
    expect(mesh.count).toBe(count)
    for (let i = 0; i < count; i++) {
      mesh.getMatrixAt(i, pose)
      mesh.getColorAt(i, color)
      expect(pose.elements[12]).toBe(x)
      expect(color.r).toBeCloseTo((i + x / 100 * 32) / 65)
    }
    const version = mesh.instanceMatrix.version
    update(camera)
    expect(mesh.instanceMatrix.version).toBe(version)
    expect(field.count).toBe(65)
    expect(shadow.count).toBe(65)
  }
})

it('远处岩石只换一次精度，长焦和重新靠近时恢复近景与细护栏', () => {
  const scene = new Scene()
  const camera = new PerspectiveCamera(50, 1, .1, 6800)
  camera.coordinateSystem = WebGPUCoordinateSystem
  camera.updateProjectionMatrix()
  const mesh = new InstancedMesh(new DodecahedronGeometry(1, 1), new MeshBasicMaterial(), 9)
  mesh.name = 'Alpine granite boulders'
  for (let i = 0; i < mesh.count; i++) mesh.setMatrixAt(i, new Matrix4().makeTranslation(i, 0, i === 8 ? -1500 : -100))
  const post = new InstancedMesh(new BoxGeometry(), new MeshBasicMaterial(), 1)
  post.name = 'Alpine guardrail posts'
  post.setMatrixAt(0, new Matrix4().makeTranslation(0, 0, -1500))
  scene.add(mesh, post)
  const update = roadsideVisibility(scene)
  const far = scene.getObjectByName('Distant granite boulders') as InstancedMesh
  expect(far.geometry.attributes.position.count * 4).toBe(mesh.geometry.attributes.position.count)
  expect(far.material).toBe(mesh.material)
  const pose = new Matrix4()
  for (const [zoom, z, nearCount, farCount, rails] of [[1, 0, 8, 1, 0], [2, 0, 9, 0, 1], [1, -1200, 1, 0, 1], [1, 0, 8, 1, 0]]) {
    camera.zoom = zoom
    camera.position.z = z
    camera.updateProjectionMatrix()
    update(camera)
    expect([mesh.count, far.count, post.count]).toEqual([nearCount, farCount, rails])
    if (far.count) {
      far.getMatrixAt(0, pose)
      expect(pose.elements[12]).toBe(8)
    }
  }
})
