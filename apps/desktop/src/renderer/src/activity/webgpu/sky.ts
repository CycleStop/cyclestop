import { Color, Mesh, Scene, ShaderMaterial, type Texture } from 'three'
import { PMREMGenerator, type Node, type WebGPURenderer } from 'three/webgpu'
import { abs, cameraPosition, dot, float, max, mix, normalize, positionWorld, pow, smoothstep, vec3, vec4 } from 'three/tsl'
import { SkyMesh } from 'three/addons/objects/SkyMesh.js'
import { shaders, type WeatherState } from './shaderProvider'
import type { WorldSceneProfile } from '../worldSceneRegistry'

// 复用原场景计算出的日照方向和云量。天空与环境使用同一套线性辐射亮度。
export function prepareSky(scene: Scene, renderer: WebGPURenderer, scenery: WorldSceneProfile['scenery'], low: boolean, hdr?: Texture, summer?: WeatherState) {
  const sphere = scene.children.find((child): child is Mesh & { material: ShaderMaterial } =>
    'isSky' in child && child instanceof Mesh && child.material instanceof ShaderMaterial)
  if (!sphere) throw new Error('缺少场景天空')
  const original: ShaderMaterial = sphere.material
  const u = original.uniforms
  const sky = new SkyMesh()
  sky.scale.copy(sphere.scale)
  sky.frustumCulled = false
  sky.sunPosition.value.copy(u.sunPosition.value)
  for (const key of ['turbidity', 'rayleigh', 'mieCoefficient', 'mieDirectionalG', 'cloudCoverage', 'cloudDensity', 'cloudElevation'] as const) {
    sky[key].value = u[key].value
  }
  const source = sky.material.colorNode as Node<'vec4'>
  const dir = normalize(positionWorld.sub(cameraPosition))
  let radiance = source.rgb.mul(.435)
  const tint = scene.fog?.color ?? new Color(0xb7cde0)
  const air = vec3(tint.r, tint.g, tint.b)
  const band = summer ? shaders?.clouds(low) : undefined
  if (summer && band && shaders) {
    radiance = shaders.sky(dir, summer, band)
  } else if (scenery === 'laoshan') {
    const zenith = mix(vec3(.88, .91, .94), vec3(.41, .68, 1), smoothstep(0, .24, dir.y))
    radiance = mix(radiance.mul(zenith), air, smoothstep(.01, .38, abs(dir.y)).oneMinus().mul(.07))
  } else if (scenery === 'jietaisi') {
    const glow = pow(max(dot(dir, normalize(sky.sunPosition)), .0001), 5)
    const horizon = mix(air, vec3(1, .84, .62), glow.mul(.42))
    const zenith = mix(vec3(.95, .9, .84), vec3(.54, .78, 1), smoothstep(0, .28, dir.y))
    radiance = mix(radiance.mul(zenith), horizon, smoothstep(.01, .36, abs(dir.y)).oneMinus().mul(.30))
  }
  sky.material.colorNode = vec4(radiance, float(1))
  // 复用原天空的世界变换，长路线更新会持续移动这个容器。
  const probe = new Scene()
  probe.add(sky)
  let target: { texture: Texture; dispose(): void } | undefined
  try {
    if (!low) {
      const generator = new PMREMGenerator(renderer)
      sky.showSunDisc.value = false
      try {
        target = hdr ? generator.fromEquirectangular(hdr) : generator.fromScene(probe, .035, .1, 10000, { size: 128 })
        scene.environment = target.texture
      } finally {
        sky.showSunDisc.value = true
        generator.dispose()
      }
    }
    const targetSky: Mesh = sphere
    targetSky.material = sky.material
    original.dispose()
  } catch (error) {
    band?.dispose()
    throw error
  } finally {
    sky.geometry.dispose()
  }
  return () => {
    if (scene.environment === target?.texture) scene.environment = null
    band?.dispose()
    target?.dispose()
  }
}
