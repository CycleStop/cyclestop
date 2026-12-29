import * as T from 'three'
import type { Prop } from './sceneAssets'

function buildProceduralBoulder(seed: number, detail = 1): T.BufferGeometry {
  const raw = new T.IcosahedronGeometry(0.5, detail)
  const geo = raw.index ? raw.toNonIndexed() : raw
  if (raw.index) raw.dispose()
  const pos = geo.getAttribute('position')
  for (let i = 0; i < pos.count; i += 1) {
    const x = pos.getX(i)
    const y = pos.getY(i)
    const z = pos.getZ(i)
    const h1 = Math.sin(x * 7.3 + z * 5.1 + seed * 1.9) * Math.cos(y * 6.4 - seed)
    const h2 = Math.sin(z * 11.7 - x * 9.2 + seed * 3.7) * 0.5
    const radial = 0.86 + 0.16 * h1 + 0.08 * h2
    const squashY = y < 0 ? 0.62 : 0.84
    pos.setXYZ(i, x * radial * 1.12, y * radial * squashY, z * radial * 0.96)
  }
  geo.computeBoundingBox()
  const bounds = geo.boundingBox!
  const center = bounds.getCenter(new T.Vector3())
  const size = bounds.getSize(new T.Vector3())
  const scale = 1 / Math.max(0.001, size.x, size.z)
  geo.translate(-center.x, -bounds.min.y, -center.z)
  geo.scale(scale, scale, scale)
  geo.computeVertexNormals()
  geo.computeBoundingSphere()
  return geo
}

/** Demo-mode procedural boulder generator: zero GLB or binary dependencies. */
export async function loadNaturePropAssets(): Promise<Prop[]> {
  return [
    { geometry: buildProceduralBoulder(1.7, 1) },
    { geometry: buildProceduralBoulder(4.3, 1) }
  ]
}
