import { DoubleSide, Texture, type Material, type Mesh } from 'three'
import { MeshBasicNodeMaterial, type Node, type WebGPURenderer } from 'three/webgpu'
import {
  Fn, cameraPosition, dot, exp, length, materialColor, mix, modelWorldMatrix, normalViewGeometry, positionLocal,
  positionWorld, sin, smoothstep, texture, uv, vec2, vec3, vec4
} from 'three/tsl'
import { shaders, type WindField } from './shaderProvider'
import { fbm, tslNoise } from './noise'
import type { WorldSceneProfile } from '../worldSceneRegistry'

type Float = Node<'float'>

export type LeafMaterialOptions = {
  windEnabled?: boolean
  breeze?: WindField
}

export function leafMaterial(
  renderer: WebGPURenderer,
  source: Material,
  clock: Float,
  mesh: Mesh,
  options: LeafMaterialOptions = {}
) {
  const windEnabled = options.windEnabled !== false
  const { breeze } = options
  const material = renderer.library.fromMaterial(source)
  // 叶片双面共用树冠体积法线，不能在背面再取反。
  material.normalNode = normalViewGeometry
  const key = source.customProgramCacheKey()
  const cap = key.includes('crevice-shrub') ? .72 : key.includes('crevice-grass') ? .74 :
    key.includes('hillside-autumn') ? .76 : mesh.name.includes('autumn smoke-tree') ? .78 :
      mesh.name.includes('autumn scrub') ? .80 : 0
  if (cap) {
    const leaf = dot(materialColor.rgb, vec3(.28, .58, .14)).mul(1.08).add(.05).clamp(0, cap)
    const map = 'map' in source ? source.map : null
    material.colorNode = map instanceof Texture ? vec4(vec3(leaf), texture(map, uv()).a) : vec3(leaf)
  }
  if (breeze && shaders) return shaders.foliage(breeze, mesh, material, clock, windEnabled)
  if (windEnabled) {
    material.positionNode = Fn(() => {
      const p = positionLocal
      const world = modelWorldMatrix.mul(vec4(p, 1)).xyz
      const tip = smoothstep(.12, .96, uv().y)
      const front = sin(clock.mul(2.4).add(world.x.mul(.30)).add(world.z.mul(.26)))
      const offset = front.mul(tip).mul(.046)
      return p.add(vec3(offset, 0, offset.mul(.47)))
    })()
  }
  return material
}

export function fieldMaterial(
  mesh: Mesh,
  region: WorldSceneProfile['scenery'],
  clock: Float,
  low: boolean,
  windEnabled = true
) {
  const flowers = mesh.userData.fieldPlant === 'flowers'
  const jungle = region === 'wuzhishan'
  const alps = region === 'alpe-dhuez'
  const mat = new MeshBasicNodeMaterial({ side: DoubleSide, fog: false })
  const tip = uv().y
  if (windEnabled) {
    mat.positionNode = Fn(() => {
      const p = positionLocal
      const world = modelWorldMatrix.mul(vec4(p, 1)).xyz
      const phase = world.x.mul(.080).add(world.z.mul(.062)).add(clock.mul(jungle ? 1.85 : 2))
      const gust = sin(phase).mul(.62).add(sin(phase.mul(1.9).add(1.3)).mul(.38))
      const bend = tip.mul(tip).mul(gust.mul(.45).add(.55)).mul(flowers ? .13 : .14)
      return p.add(vec3(bend.mul(1.1), bend.mul(flowers ? 0 : -.16), bend.mul(.55)))
    })()
  }
  // MeshBasicNodeMaterial 在 colorNode 后自动乘 instanceColor。几千株草和花共享一次绘制。
  mat.colorNode = Fn(() => {
    const p = positionWorld
    const altitude = smoothstep(560, 1060, p.y)
    const root = jungle ? vec3(.020, .046, .016) : alps ?
      mix(vec3(.034, .056, .018), vec3(.052, .056, .024), altitude) : vec3(.038, .058, .018)
    const top = jungle ? vec3(.085, .178, .040) : alps ?
      mix(vec3(.135, .210, .050), vec3(.195, .205, .078), altitude) : vec3(.145, .210, .052)
    const base = flowers ? vec3(tip.mul(.47).add(.68)) :
      mix(root, top, smoothstep(0, .94, tip)).mul(smoothstep(0, .48, tip).mul(.56).add(.52))
    const st = p.xz.mul(.00062).add(vec2(.0045, .0022).mul(clock))
    const cover = low ? tslNoise(st) : fbm(st).mul(.62).add(tslNoise(st.mul(2.3).add(vec2(3.7, 1.9))).mul(.38))
    const shaded = base.mul(smoothstep(.34, .68, cover).mul(.31).add(.74))
    const fog = exp(length(cameraPosition.sub(p)).mul(jungle ? -.00024 : -.00018)).oneMinus()
    return mix(shaded, flowers ? vec3(.77, .87, .97) : vec3(.62, .76, .92), fog)
  })()
  return mat
}
