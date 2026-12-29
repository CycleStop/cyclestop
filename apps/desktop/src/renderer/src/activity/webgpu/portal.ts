import { DoubleSide } from 'three'
import { MeshBasicNodeMaterial, type Node } from 'three/webgpu'
import { Fn, Discard, atan, clamp, exp, float, length, mix, positionLocal, sin, smoothstep, uv, vec2, vec3, vec4, vertexColor } from 'three/tsl'

// 与回卷逻辑使用同一个进度标量。覆盖层直接写入裁剪空间，跟随相机且不参与反射。
export function portalGlow(intensity: Node<'float'>) {
  const material = new MeshBasicNodeMaterial({
    transparent: true, depthTest: false, depthWrite: false, toneMapped: false, fog: false
  })
  material.vertexNode = vec4(positionLocal.xy.mul(2), 0, 1)
  material.fragmentNode = Fn(() => {
    const r = length(uv().mul(2).sub(1))
    const core = exp(r.mul(r).mul(-1.45))
    const halo = smoothstep(0, 1.35, r).oneMinus()
    const t = clamp(core.mul(.85).add(intensity.mul(.45)), 0, 1)
    const rgb = mix(vec3(.035, .66, .74), vec3(.96, .75, .40), t)
    const alpha = intensity.mul(halo.mul(.39).add(.32).add(intensity.mul(.27))).clamp(0, .96)
    return vec4(rgb, alpha)
  })()
  return material
}

export function portalMaterial(clock: Node<'float'>, curtain: boolean) {
  const material = new MeshBasicNodeMaterial({
    transparent: curtain, depthWrite: !curtain, side: DoubleSide, toneMapped: false, fog: false
  })
  if (!curtain) {
    material.fragmentNode = vec4(vertexColor().rgb.pow(2.2).mul(sin(clock.mul(2.8).sub(uv().x.mul(1.4))).mul(.20).add(.8).mul(1.28)), 1)
    return material
  }
  material.fragmentNode = Fn(() => {
    const p = uv().mul(2).sub(1).mul(vec2(1.12, 1))
    const r = length(p)
    const swirl = sin(r.mul(14).sub(clock.mul(3.4)).add(atan(p.y, p.x).mul(2))).mul(.5).add(.5)
    const radial = r.sub(.62).mul(3.4)
    const ring = exp(radial.mul(radial).negate())
    const core = exp(r.mul(r).mul(-2.2))
    const pulse = sin(clock.mul(2.6).sub(r.mul(5))).mul(.22).add(.78)
    const base = mix(vec3(.025, .52, .57), vec3(.92, .53, .09), ring.mul(.55).add(swirl.mul(.22)))
    const tint = mix(base, vec3(.79, .97, 1), core.mul(.65))
    const mask = smoothstep(.72, 1.06, r).oneMinus()
    const alpha = float(.26).add(swirl.mul(mask).mul(.42)).add(ring.mul(.34)).add(core.mul(.22)).mul(pulse).mul(mask).min(.76)
    Discard(alpha.lessThan(.01))
    return vec4(tint, alpha)
  })()
  return material
}
