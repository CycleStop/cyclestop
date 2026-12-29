import { DirectionalLight, HemisphereLight, type Scene } from 'three'
import type { Node } from 'three/webgpu'
import { abs, max, mix, PCFShadowFilter, smoothstep } from 'three/tsl'
import type { WorldSceneProfile } from '../worldSceneRegistry'

// r187 的 TSL 实现传入一个带 depthTexture、shadow、shadowCoord 和 depthLayer 的对象。
// @types/three 的旧位置参数签名尚未同步。在这一个边界适配实际调用。
type FilterArgs = { shadowCoord: Node<'vec3'> }
const pcf = PCFShadowFilter as unknown as (inputs: FilterArgs) => Node<'float'>

function fadeShadow(inputs: FilterArgs) {
  const edge = abs(inputs.shadowCoord.xy.sub(.5))
  return mix(pcf(inputs), 1, smoothstep(.31, .495, max(edge.x, edge.y)))
}

export function calibrateDaylight(scene: Scene, region: WorldSceneProfile['scenery'], low: boolean, hasHdri: boolean) {
  const light = scene.children.find((o): o is DirectionalLight => o instanceof DirectionalLight)
  if (light?.castShadow) Object.assign(light.shadow, { filterNode: fadeShadow })
  if (hasHdri) {
    scene.environmentIntensity = .68
    return
  }
  const sky = scene.children.find((o): o is HemisphereLight => o instanceof HemisphereLight)
  if (!sky) return
  // SkyMesh 烘焙在高动态范围内，沿用旧权重会把路面的灰色染蓝。
  // 轻量档没有镜面环境贴图，使用近中性的天空补光保留背阴处路面细节。
  scene.environmentIntensity *= .23
  if (region === 'laoshan') {
    sky.color.setHex(0xfff3d9)
    sky.intensity = low ? 2.64 : 1.89
  } else if (region === 'jietaisi') {
    scene.environmentIntensity = .26
    sky.color.setHex(0xd1e6ff)
    sky.intensity = low ? 2.40 : 1.90
  } else {
    sky.color.setHex(low ? 0xe6eeff : 0xfff7e8)
    sky.intensity = low ? 2.30 : 1.53
  }
}
