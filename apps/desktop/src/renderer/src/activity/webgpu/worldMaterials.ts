import {
  Material,
  Mesh,
  MeshStandardMaterial,
  Object3D,
  PerspectiveCamera,
  Scene,
  ShaderMaterial,
  type Texture
} from 'three'
import type { WebGPURenderer } from 'three/webgpu'
import { uniform } from 'three/tsl'
import type { SurfaceMaps, SurfaceQuality } from '../sceneSurfaces'
import type { WorldSceneProfile } from '../worldSceneRegistry'
import { landMaterial } from './land'
import { portalGlow } from './portal'
import { prepareSky } from './sky'
import { calibrateDaylight } from './lighting'
import { leafMaterial, fieldMaterial } from './plants'
import { isFoliage, localPlantLighting } from '../sceneTea'
import { createWater } from './water'

/**
 * Demo-mode WebGPU material upgrader: handles procedural road, terrain, sky, foliage, and water
 * with zero official world datasets or curated shader assets.
 */
export function createWorldMaterials(
  scene: Scene,
  renderer: WebGPURenderer,
  region: WorldSceneProfile['scenery'],
  maps: SurfaceMaps,
  quality: SurfaceQuality,
  rider: Object3D,
  glow: { mesh: Object3D; intensity: { value: number } },
  reflections: boolean,
  hdr?: Texture,
  windEnabled = true
) {
  const clock = uniform(0)
  const intensity = uniform(0)
  const low = quality === 'low'
  calibrateDaylight(scene, region, low, !!hdr)
  const releaseSky = prepareSky(scene, renderer, region, low, hdr, undefined)
  const localEnvironment = new Set<Material & { envMap: Texture | null }>()
  const materials = new Map<Material, Material>()
  let water: ReturnType<typeof createWater> | undefined

  function upgrade(mesh: Mesh, source: Material): Material {
    const previous = materials.get(source)
    if (previous) return previous
    let converted: Material
    if (source instanceof ShaderMaterial) {
      if (source.uniforms.waves) {
        water = createWater(renderer, scene, mesh, source, clock, rider, reflections, false, low, undefined)
        converted = water.material
      } else if (mesh.userData.fieldPlant) {
        converted = fieldMaterial(mesh, region, clock, low, windEnabled)
      } else if (glow.mesh === mesh) {
        converted = portalGlow(intensity)
      } else {
        throw new Error('未适配的场景着色器 · ' + (mesh.name || source.name || source.type))
      }
    } else {
      converted = isFoliage.has(source)
        ? leafMaterial(renderer, source, clock, mesh, { windEnabled })
        : landMaterial(renderer, mesh, source, region, maps, clock, low, undefined, reflections)
    }
    if (converted !== source) {
      Reflect.deleteProperty(converted, 'customProgramCacheKey')
      Reflect.deleteProperty(converted, 'onBeforeCompile')
      Reflect.deleteProperty(converted, '_listeners')
    }
    if (
      hdr &&
      source instanceof MeshStandardMaterial &&
      !source.envMap &&
      (isFoliage.has(source) || localPlantLighting.has(source)) &&
      'envMap' in converted &&
      !converted.envMap
    ) {
      const local = converted as Material & { envMap: Texture | null }
      local.envMap = scene.environment
      localEnvironment.add(local)
    }
    materials.set(source, converted)
    return converted
  }

  function dispose() {
    for (const material of localEnvironment) material.envMap = null
    localEnvironment.clear()
    releaseSky()
    water?.dispose()
    for (const [source, target] of materials) {
      if (source !== target) target.dispose()
    }
    materials.clear()
  }

  try {
    scene.traverse(mesh => {
      if (!(mesh instanceof Mesh) || mesh.userData.externalWorldResource) return
      mesh.material = Array.isArray(mesh.material)
        ? mesh.material.map((mat: Material) => upgrade(mesh, mat))
        : upgrade(mesh, mesh.material)
    })
  } catch (error) {
    dispose()
    throw error
  }

  return {
    update(camera: PerspectiveCamera, seconds: number, _s: number) {
      clock.value = seconds
      intensity.value = glow.intensity.value
      water?.draw(camera)
    },
    iceReflection() {
      return water?.undistortedReflection()
    },
    prepareReflection(signal: AbortSignal) {
      return water?.prepare(signal)
    },
    get reflections() {
      return water?.reflections ?? 0
    },
    dispose
  }
}
