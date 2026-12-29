import { Box3, DodecahedronGeometry, Frustum, InstancedMesh, Matrix4, Vector3, type PerspectiveCamera, type Scene } from 'three'
import { rockUv } from '../sceneSurfaces'

// 以 50° 竖直视野和 1207 像素高为基准。限距对象均为远处宽度不足一像素的细节。
// 其余树冠、建筑和山体始终参与视锥判断，长焦视角按焦距延长细物可见距离。
const ranges = new Map([
  ['Alpine valley W-beam', 1200], ['Alpine guardrail posts', 800],
  ['Alpine roadside grass', 480], ['Alpine roadside ferns', 600], ['Alpine roadside shrubs', 1000],
  ['Prairie fence rails', 1200], ['Prairie fence posts', 950]
])

function farRocks(mesh: InstancedMesh) {
  if ((mesh.name !== 'Alpine granite boulders' && mesh.name !== 'Sayram shoreline boulders') ||
      !(mesh.geometry instanceof DodecahedronGeometry)) return
  const geometry = new DodecahedronGeometry(1, 0)
  rockUv(geometry)
  const far = new InstancedMesh(geometry, mesh.material, mesh.count)
  far.name = mesh.name === 'Sayram shoreline boulders' ? 'Distant shoreline boulders' : 'Distant granite boulders'
  far.userData.skipReflection = mesh.userData.skipReflection
  far.boundingSphere = mesh.boundingSphere?.clone() ?? null
  far.receiveShadow = mesh.receiveShadow
  far.count = 0
  mesh.parent!.add(far)
  return far
}

// 对沿路线排列的静态实例保留一个绘制批次。包围盒只建一次，视锥跨过边界时
// 才把可见段紧凑写回原缓冲。按原顺序复制变换和实例色，不改变远景轮廓。
function staticBatch(mesh: InstancedMesh) {
  const { geometry, instanceMatrix, instanceColor } = mesh
  if (!geometry.boundingBox) geometry.computeBoundingBox()
  // 叶片在局部空间的风动偏移小于 0.06 m。先扩张，再乘每株树的缩放。
  const local = geometry.boundingBox!.clone().expandByScalar(.08)
  if (!mesh.boundingSphere) mesh.computeBoundingSphere()
  mesh.updateWorldMatrix(true, false)
  const pose = new Matrix4()
  const scratch = new Box3()
  const far = farRocks(mesh)
  const range = far ? 850 : ranges.get(mesh.name)
  const perBlock = far ? 8 : 32
  const blocks = Array.from({ length: Math.ceil(mesh.count / perBlock) }, (_, index) => {
    const first = index * perBlock
    const end = Math.min(first + perBlock, mesh.count)
    const bounds = new Box3()
    for (let i = first; i < end; i++) {
      mesh.getMatrixAt(i, pose)
      pose.premultiply(mesh.matrixWorld)
      bounds.union(scratch.copy(local).applyMatrix4(pose))
    }
    return {
      bounds, target: mesh as InstancedMesh | undefined, count: end - first,
      matrices: instanceMatrix.array.slice(first * 16, end * 16),
      colors: instanceColor?.array.slice(first * 3, end * 3)
    }
  })
  return (frustum: Frustum, eye: Vector3, zoom: number) => {
    let changed = false
    for (const block of blocks) {
      let target: InstancedMesh | undefined
      if (frustum.intersectsBox(block.bounds)) {
        // 远处岩石仍保留轮廓，单块面数从 144 减为 36。一个块只进一个批次。
        target = range && block.bounds.distanceToPoint(eye) > range * zoom ? far : mesh
      }
      if (block.target !== target) { block.target = target; changed = true }
    }
    if (!changed) return
    mesh.count = 0
    if (far) far.count = 0
    for (const block of blocks) {
      const target = block.target
      if (!target) continue
      target.instanceMatrix.array.set(block.matrices, target.count * 16)
      if (block.colors && target.instanceColor) target.instanceColor.array.set(block.colors, target.count * 3)
      target.count += block.count
    }
    if (mesh.count > 0) {
      instanceMatrix.needsUpdate = true
      if (instanceColor) instanceColor.needsUpdate = true
    }
    if (far?.count) far.instanceMatrix.needsUpdate = true
  }
}

// 大麓寺护栏和立柱按里程连续排列，竹林另有独立 LOD。赛里木湖南岸只对
// 本就不参与镜像的细物按主视锥裁剪。雪松保留原先约 6.8 km 的可见范围，
// 共用一次距离判断，主画面与倒影中的树线保持一致。
export function roadsideVisibility(scene: Scene) {
  const batches = scene.children.filter((mesh): mesh is InstancedMesh =>
    mesh instanceof InstancedMesh &&
    (mesh.name.startsWith('Alpine ') || mesh.name === 'Dalusi valley W-beam' || mesh.name === 'Dalusi guardrail posts' ||
      (mesh.userData.skipReflection && (mesh.name === 'Prairie fence rails' || mesh.name === 'Prairie fence posts' ||
        mesh.name === 'Sayram shoreline boulders'))) &&
    mesh.frustumCulled && !mesh.castShadow && !mesh.userData.fieldPlant && !mesh.morphTexture
  ).map(staticBatch)
  const spruce = scene.children.filter((mesh): mesh is InstancedMesh =>
    mesh instanceof InstancedMesh && mesh.visible && !mesh.castShadow &&
    (mesh.name === 'Tianshan snow spruce trunks' || mesh.name === 'Tianshan snow spruce canopies')
  ).map(mesh => {
    if (!mesh.boundingSphere) mesh.computeBoundingSphere()
    mesh.updateWorldMatrix(true, false)
    return { mesh, sphere: mesh.boundingSphere!.clone().applyMatrix4(mesh.matrixWorld) }
  })
  const frustum = new Frustum()
  const clip = new Matrix4()
  const eye = new Vector3()
  return (camera: PerspectiveCamera) => {
    camera.updateWorldMatrix(true, false)
    eye.setFromMatrixPosition(camera.matrixWorld)
    const zoom = Math.max(1, camera.projectionMatrix.elements[5] * Math.tan(25 * Math.PI / 180))
    clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    frustum.setFromProjectionMatrix(clip, camera.coordinateSystem)
    for (const batch of batches) batch(frustum, eye, zoom)
    for (const { mesh, sphere } of spruce) mesh.visible = sphere.distanceToPoint(eye) <= 6800
  }
}
