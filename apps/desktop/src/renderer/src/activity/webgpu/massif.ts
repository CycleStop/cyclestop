import type { ShaderMaterial, Vector3 } from 'three'
import { MeshBasicNodeMaterial, type Node } from 'three/webgpu'
import {
  Fn, attribute, cameraPosition, dot, exp, length, max, mix, normalize, positionWorld, pow,
  smoothstep, texture, uniform, uv, vec2, vec3
} from 'three/tsl'
import type { WorldSceneProfile } from '../worldSceneRegistry'
import { shaders, type WeatherState } from './shaderProvider'
import { fbm, tslNoise } from './noise'

type Scenery = WorldSceneProfile['scenery']

// 三通道烘焙图依次编码岩面、当地特征（雪线、竹林、秋叶等）和侵蚀沟壑 AO。
// 顶点带有每个重复山块的旋转，法线必须同步旋转到世界空间。
export function massif(source: ShaderMaterial, region: Scenery, clock: Node<'float'>, low: boolean, summer?: WeatherState) {
  const u = source.uniforms
  const sun = normalize(uniform(u.uSun.value as Vector3))
  const air = vec3(u.uAir.value.r, u.uAir.value.g, u.uAir.value.b)
  const alps = region === 'alpe-dhuez'
  const tianShan = region === 'sayram-lake' || region === 'sayram-loop'
  const coast = region === 'laoshan'
  const north = region === 'miaofengshan' || region === 'jietaisi'
  const jungle = region === 'wuzhishan'
  const mat = new MeshBasicNodeMaterial({ side: source.side, fog: false })
  mat.colorNode = Fn(() => {
    const p = positionWorld
    const rot = tianShan ? vec2(1, 0) : attribute('aRot', 'vec2')
    const m = texture(u.uNormalMap.value, uv()).rgb.mul(2).sub(1)
    const n = normalize(vec3(m.x.mul(rot.x).sub(m.z.mul(rot.y)), max(.08, m.y), m.x.mul(rot.y).add(m.z.mul(rot.x))))
    const splat = texture(u.uSplatAo.value, uv()).rgb
    const grain = texture(u.uRockMap.value, p.xz.mul(tianShan ? .0209 : alps ? .0187 : .0216)).rgb
    const variation = low ? tslNoise(p.xz.mul(.018)) : fbm(p.xz.mul(.018).add(p.y.mul(.015)))
    const strata = tslNoise(vec2(p.x.mul(.0045).add(p.z.mul(.0038)), p.y.mul(.032)))
    const pattern = grain.r.mul(.58).add(variation.mul(.52)).saturate()
    let albedo: Node<'vec3'>
    if (tianShan || alps) {
      const steppe = mix(alps ? vec3(.048, .092, .038) : vec3(.095, .155, .052),
        alps ? vec3(.135, .175, .068) : vec3(.18, .21, .085), variation).mul(grain.mul(.38).add(.78))
      const granite = mix(vec3(.065, .075, .092), vec3(.24, .235, .225), strata.add(grain.r).mul(.55).saturate())
      const rock = alps ? smoothstep(.08, .54, splat.r.add(smoothstep(260, 760, p.y).mul(.55))) :
        smoothstep(.14, .66, splat.r.add(smoothstep(90, 310, p.y).mul(.48)))
      const cut = smoothstep(.58, .92, splat.r).mul(n.y.oneMinus()).mul(.85).oneMinus()
      const mask = alps ? smoothstep(.20, .68, splat.g.mul(smoothstep(920, 1480, p.y).mul(.62).add(.45)).mul(cut)) :
        smoothstep(.16, .64, splat.g)
      const snow = mix(vec3(.74, .84, .94), vec3(.98, .985, 1), smoothstep(.35, .82, splat.g))
      albedo = mix(mix(steppe, granite, rock), snow, mask)
    } else if (coast) {
      const pine = mix(vec3(.042, .105, .046), vec3(.105, .185, .068), splat.g.mul(.65).add(variation.mul(.35)))
      const granite = mix(vec3(.44, .36, .28), vec3(.72, .58, .46), pattern)
      albedo = mix(pine.mul(grain.mul(.36).add(.80)), granite, smoothstep(.18, .60, splat.r))
    } else if (north) {
      const pine = mix(vec3(.058, .125, .046), vec3(.140, .195, .068), variation).mul(grain.mul(.38).add(.76))
      const autumn = mix(vec3(.25, .105, .036), vec3(.43, .25, .062), variation)
      const forest = mix(pine, autumn, smoothstep(.24, .78, splat.g).mul(.72))
      const limestone = mix(vec3(.18, .164, .139), vec3(.43, .4, .354), strata.add(pattern).mul(.5))
      albedo = mix(forest, limestone, smoothstep(.26, .72, splat.r.add(smoothstep(620, 1420, p.y).mul(.28))))
    } else if (jungle) {
      const canopy = mix(vec3(.024, .072, .028), vec3(.078, .154, .042), splat.g.mul(.62).add(variation.mul(.55)).saturate())
      const crag = mix(vec3(.062, .072, .064), vec3(.195, .190, .172), pattern)
      albedo = mix(canopy, crag, smoothstep(.42, .84, splat.r.mul(smoothstep(420, 1150, p.y).mul(.65).add(.55))).mul(.72))
    } else {
      const green = mix(vec3(.032, .084, .038), vec3(.125, .21, .071), smoothstep(.18, .82, splat.g.mul(.72).add(variation.mul(.28))))
      const cliff = mix(vec3(.092, .1, .091), vec3(.24, .235, .207), pattern)
      albedo = mix(green.mul(grain.mul(.34).add(.80)), cliff, smoothstep(.36, .78, splat.r).mul(.76))
    }
    const ndl = max(dot(n, sun), 0)
    const cp = p.xz.mul(.00060).add(vec2(.0044, .0022).mul(clock))
    const shadow = low ? tslNoise(cp) : fbm(cp).mul(.62).add(tslNoise(cp.mul(2.3).add(vec2(3.7, 1.9))).mul(.38))
    const cloud = smoothstep(.34, .68, shadow).mul(.30).add(.76)
    const direct = vec3(1.52, 1.42, 1.26).mul(ndl).mul(cloud)
    const sky = mix(vec3(.16, .26, .40), vec3(.34, .54, .82), n.y.mul(.5).add(.5))
    const tint = mix(vec3(.38, .52, .76), vec3(1), smoothstep(0, .34, ndl))
    const eye = cameraPosition.sub(p)
    const v = normalize(eye)
    let lit = albedo.mul(direct.add(sky.mul(.84).mul(tint))).mul(splat.b.mul(.70).add(.36))
    if (tianShan || alps) {
      const sparkle = pow(max(dot(n, normalize(sun.add(v))), .0001), 64).mul(splat.g).mul(ndl)
      lit = lit.add(vec3(.96, .96, .98).mul(sparkle).mul(.26))
    } else if (jungle) {
      const mist = smoothstep(100, 570, p.y).oneMinus().mul(splat.b.mul(.72).oneMinus()).mul(shadow).mul(.36)
      lit = mix(lit, vec3(.86, .93, .96), mist)
    }
    const height = exp(max(0, p.y.sub(alps ? 140 : coast ? 40 : 80)).mul(-.0014))
    const density = height.mul(tianShan ? .000075 : coast || alps ? .000095 : .000105)
      .add(alps ? .000072 : coast ? .000080 : .00009)
    const fog = exp(length(eye).mul(density).negate()).oneMinus().mul(coast ? .58 : .63)
    const aligned = pow(max(dot(v.negate(), sun), .0001), 6)
    if (coast && summer && shaders) return shaders.mountain(summer, shadow, eye, lit, air, fog)
    return mix(lit, mix(air, vec3(.94, .92, .85), aligned.mul(.26)), fog)
  })()
  return mat
}
