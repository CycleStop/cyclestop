import {
  DirectionalLight, Mesh, Object3D, PerspectiveCamera, Plane, RenderTarget,
  Scene, ShaderMaterial, Vector3, Vector4, WebGPUCoordinateSystem
} from 'three'
import { MeshBasicNodeMaterial, type Node, type WebGPURenderer } from 'three/webgpu'
import {
  Fn, Discard, abs, attribute, cameraPosition, clamp, dot, exp, float, length, max, mix,
  normalize, positionWorld, pow, reflect, screenUV, sin, smoothstep, texture, uniform, vec2, vec3, vec4
} from 'three/tsl'
import { preparePipelines } from './preparePipelines'
import { fbm, tslNoise } from './noise'
import { shaders, type WeatherState } from './shaderProvider'
// 投影空间 z ∈ [0,w]，把镜像相机的近裁面移到水面。只保留水面上方的几何。
// 避免动全局 clippingPlanes 和更换着色器变体。
export function clipReflection(camera: PerspectiveCamera, elevation: number) {
  const plane = new Plane(new Vector3(0, 1, 0), .18 - elevation).applyMatrix4(camera.matrixWorldInverse)
  const { x, y, z } = plane.normal
  const c = new Vector4(x, y, z, plane.constant)
  const q = new Vector4(Math.sign(x) || 1, Math.sign(y) || 1, 1, 1).applyMatrix4(camera.projectionMatrixInverse)
  const denom = c.dot(q)
  if (denom < 1e-5) return false
  c.multiplyScalar(1 / denom)
  const e = camera.projectionMatrix.elements
  e[2] = c.x; e[6] = c.y; e[10] = c.z; e[14] = c.w
  camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert()
  return true
}

export function createWater(
  renderer: WebGPURenderer, scene: Scene, mesh: Mesh, original: ShaderMaterial, clock: Node<'float'>,
  rider: Object3D, reflection: boolean, coast: boolean, low: boolean, summer?: WeatherState
) {
  const u = original.uniforms
  const flat = !mesh.geometry.hasAttribute('aWaterDepth')
  const y = flat ? mesh.position.y : mesh.geometry.attributes.position.getY(0)
  const surface = new MeshBasicNodeMaterial({ transparent: !flat, depthWrite: flat, fog: false })
  const target = reflection && !flat && !(summer && low) ? new RenderTarget(512, 288, { depthBuffer: true }) : null
  const active = uniform(0)
  const sun = uniform(u.sun.value as Vector3)
  const air = vec3(u.air.value.r, u.air.value.g, u.air.value.b)
  const rippleAmp = flat ? .96 : u.uRippleAmp.value as number
  const waterDepth = flat ? float(1) : attribute('aWaterDepth', 'float')
  surface.fragmentNode = Fn(() => {
    const alpha = smoothstep(0, .32, waterDepth)
    if (!flat) Discard(alpha.lessThan(.01))
    if (summer && coast && !flat && shaders) {
      return vec4(shaders.sea(summer, u.waves.value, waterDepth, low, active, target?.texture), alpha)
    }
    const p = positionWorld
    const eye = cameraPosition.sub(p)
    const v = normalize(eye)
    const dist = length(eye)
    // 高处俯瞰时，两组等距法线贴图容易连成规则网格。用固定在世界坐标的
    // 低频扰动打散整片水域的相位，不增加采样数，也不随镜头移动纹理。
    const grid = p.xz.mul(flat ? .038 : .024)
    const drift = vec2(tslNoise(grid.mul(.72)), tslNoise(grid.yx.mul(.93).add(27))).sub(.5)
    const st = grid.add(drift.mul(.43))
    const st2 = vec2(grid.x.mul(.81).sub(grid.y.mul(.59)), grid.x.mul(.59).add(grid.y.mul(.81))).sub(drift.yx.mul(.33))
    const flowA = flat ? vec2(.028, -.038) : vec2(.022, -.028)
    const flowB = flat ? vec2(-.044, .031) : vec2(-.034, .025)
    const a = texture(u.waves.value, st.add(flowA.mul(clock))).rg.sub(.5)
    const b = texture(u.waves.value, st2.mul(flat ? 2.33 : 2.17).add(flowB.mul(clock))).rg.sub(.5)
    const fade = smoothstep(180, 1650, dist).mul(.82).oneMinus()
    const ripples = a.add(b.mul(.46)).mul(rippleAmp).mul(fade)
    const n = normalize(vec3(ripples.x, 1, ripples.y))
    const r = reflect(v.negate(), n)
    const fresnel = pow(max(dot(v, n).clamp(0, 1).oneMinus(), .0001), 4.2).mul(.975).add(.025)
    const axial = max(dot(normalize(r.xz), normalize(sun.xz)), .0001)
    const alignment = max(dot(r, sun), .0001)
    const broad = pow(axial, 85).mul(pow(max(abs(r.y.sub(sun.y)).oneMinus(), .0001), 3))
    const flash = pow(alignment, 180).mul(7).add(pow(alignment, 42).mul(.68)).add(broad.mul(.24)).mul(fade.mul(.65).add(.35))
    if (flat) {
      const sky = mix(vec3(.47, .60, .64), vec3(.14, .32, .48), r.y.mul(1.8).clamp(0, 1))
      const water = mix(vec3(.025, .115, .135).add(vec3(.012, .034, .031).mul(a.x.add(1))), sky, fresnel.mul(.62).add(.11))
      return vec4(mix(water.add(vec3(1, .79, .48).mul(flash)), air, exp(dist.mul(-.00042)).oneMinus()), 1)
    }
    const depth = max(waterDepth, 0)
    const sky = mix(vec3(.32, .60, .86), vec3(.08, .30, .68), r.y.mul(1.6).clamp(0, 1))
    const coords = vec2(screenUV.x, screenUV.y.oneMinus()).add(n.xz.mul(fade.mul(.034).add(.006))).clamp(.004, .996)
    const mirror = target ? mix(sky, texture(target.texture, coords).rgb, active) : sky
    const deep = uniform(u.uDeep.value as Vector3), shallow = uniform(u.uShallow.value as Vector3)
    const pebble = uniform(u.uPebble.value as Vector3)
    const body = mix(deep, shallow, smoothstep(.4, 14, depth).oneMinus())
    const absorb = exp(depth.mul(-.15)).mul(.48).mul(smoothstep(.1, 2.8, depth).oneMinus())
    const water = mix(body, pebble.mul(vec3(.52, .78, .80)), absorb)
    const cp = p.xz.mul(.00062).add(vec2(.0045, .0022).mul(clock))
    const shadow = low ? tslNoise(cp) : fbm(cp).mul(.62).add(tslNoise(cp.mul(2.3).add(vec2(3.7, 1.9))).mul(.38))
    const cloud = smoothstep(.34, .68, shadow).mul(.22).add(.82)
    const weight = clamp(fresnel.mul(coast ? .58 : .68).add(smoothstep(1.2, 6, depth).mul(.14)), .06, .84)
    const sheltered = coast && scene.userData.coastRestore ? smoothstep(4400,5450,cameraPosition.z.negate()) : float(0)
    const bay=mix(water,water.mul(vec3(.58,1.07,1.28)),sheltered)
    const light = mix(bay.mul(cloud), mirror, weight.mul(sheltered.mul(.81).oneMinus()))
    const lap = sin(depth.mul(14).sub(clock.mul(2.1)).add(tslNoise(p.xz.mul(.22)).mul(4.5))).mul(.5).add(.5)
    const band = smoothstep(.04, .64, depth).oneMinus().mul(smoothstep(.01, .08, depth))
    const foam = smoothstep(.4, .84, lap.add(tslNoise(p.xz.mul(.85)).mul(.35))).mul(band).mul(u.uFoamStrength.value as number)
    const color = mix(light, vec3(.90, .95, .98), foam).add(vec3(1, .93, .76).mul(flash).mul(cloud))
    return vec4(mix(color, air, exp(dist.mul(coast ? -.00010 : -.00013)).oneMinus()), alpha)
  })()
  const mirror = new PerspectiveCamera()
  mirror.coordinateSystem = WebGPUCoordinateSystem
  const look = new Vector3()
  const hidden: Object3D[] = []
  const sunLight = scene.children.find((node): node is DirectionalLight => node instanceof DirectionalLight)
  let reflections = 0
  function draw(camera: PerspectiveCamera) {
    if (!target || !mesh.visible || camera.position.y <= y + .25) { active.value = 0; return }
    mirror.fov = camera.fov
    mirror.aspect = camera.aspect
    mirror.near = camera.near
    mirror.far = camera.far
    mirror.updateProjectionMatrix()
    mirror.position.copy(camera.position)
    mirror.position.y = 2 * y - mirror.position.y
    camera.getWorldDirection(look)
    look.y *= -1
    mirror.lookAt(look.add(mirror.position))
    mirror.updateMatrixWorld()
    if (!clipReflection(mirror, y)) { active.value = 0; return }
    try {
      enter()
      renderer.render(scene, mirror)
      active.value = 1
      reflections++
    } finally {
      leave()
    }
  }

  // 反射使用不同于主画面的颜色格式和采样数。预编译时也要绑定其真实
  // 渲染目标，避免隧道回卷后第一次看到海面时同步构建整组管线。
  let previous: RenderTarget | null = null
  let shadows = false
  function enter() {
    previous = renderer.getRenderTarget()
    for (const child of scene.children) {
      if (child.visible && (child === mesh || child === rider || child.userData.skipReflection)) {
        child.visible = false
        hidden.push(child)
      }
    }
    if (sunLight) {
      shadows = sunLight.shadow.autoUpdate
      sunLight.shadow.autoUpdate = false
    }
    renderer.setRenderTarget(target)
  }
  function leave() {
    if (sunLight) sunLight.shadow.autoUpdate = shadows
    for (const node of hidden) node.visible = true
    hidden.length = 0
    renderer.setRenderTarget(previous)
    previous = null
  }
  async function prepare(signal: AbortSignal) {
    if (!target) return
    try {
      enter()
      await preparePipelines(renderer, scene, mirror, signal, null)
    } finally {
      leave()
    }
  }
  // 按需向表面材质提供无波纹的镜像，仍然只创建和绘制原始目标。
  function undistortedReflection() {
    if (!target) return
    const coords = vec2(screenUV.x, screenUV.y.oneMinus()).clamp(.004, .996)
    return mix(vec3(.26, .52, .79), texture(target.texture, coords).rgb, active)
  }
  return { material: surface, draw, prepare, undistortedReflection, get reflections() { return reflections }, dispose: () => target?.dispose() }
}
