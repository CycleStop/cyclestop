import { expect, it, vi } from 'vitest'
import {
  BufferGeometry, Color, DirectionalLight, Float32BufferAttribute, Mesh, Object3D, PerspectiveCamera,
  RenderTarget, Scene, ShaderMaterial, Texture, Vector3, WebGPUCoordinateSystem
} from 'three'
import { uniform } from 'three/tsl'
import type { WebGPURenderer } from 'three/webgpu'
import { clipReflection, createWater } from './water'

function camera(y: number) {
  const c = new PerspectiveCamera(50, 1.6, .5, 8000)
  c.coordinateSystem = WebGPUCoordinateSystem
  c.updateProjectionMatrix()
  c.position.set(0, y, 0)
  c.lookAt(0, y, -20)
  c.updateMatrixWorld()
  return c
}

it('镜面近裁剪用 WebGPU 的 0 到 1 深度，保留水面上方并更新逆矩阵', () => {
  const c = camera(-4)
  expect(clipReflection(c, 2)).toBe(true)
  const z = (height: number) => new Vector3(0, height, -60).project(c).z
  expect(z(1.7)).toBeLessThan(0)
  expect(z(2)).toBeGreaterThan(0)
  expect(z(12)).toBeLessThan(1)
  const point = new Vector3(2, 4, -62)
  expect(point.clone().project(c).unproject(c).distanceTo(point)).toBeLessThan(1e-6)
})

function fixture(reflect: boolean) {
  const scene = new Scene()
  const rider = new Object3D(), squad = new Object3D(), hidden = new Object3D()
  hidden.visible = false
  hidden.userData.skipReflection = squad.userData.skipReflection = true
  const sun = new DirectionalLight()
  const mat = new ShaderMaterial({ uniforms: {
    sun: { value: new Vector3(1, 1, 0) }, air: { value: new Color() }, waves: { value: new Texture() },
    uRippleAmp: { value: .12 }, uFoamStrength: { value: .15 }
  } })
  const water = new Mesh(new BufferGeometry()
    .setAttribute('position', new Float32BufferAttribute([0, 2, 0], 3))
    .setAttribute('aWaterDepth', new Float32BufferAttribute([1], 1)), mat)
  scene.add(sun, rider, squad, water, hidden)
  const original = new RenderTarget(8, 8)
  let current = original
  const check = () => {
    expect([current.width, current.height]).toEqual([512, 288])
    expect([water.visible, rider.visible, squad.visible, hidden.visible, sun.shadow.autoUpdate]).toEqual(Array(5).fill(false))
  }
  const render = vi.fn(check)
  const compileAsync = vi.fn(async () => { check() })
  const renderer = {
    render, compileAsync, getRenderTarget: () => current, setRenderTarget: (t: RenderTarget) => { current = t }
  } as unknown as WebGPURenderer
  const pass = createWater(renderer, scene, water, mat, uniform(0), rider, reflect, false, !reflect)
  const restored = () => {
    expect(current).toBe(original)
    expect([water.visible, rider.visible, squad.visible, hidden.visible, sun.shadow.autoUpdate]).toEqual([true, true, true, false, true])
  }
  return { pass, restored, render, compileAsync }
}

it('预编译和实际反射出错后仍恢复原目标、阴影、队友和原有隐藏状态', async () => {
  const { pass, restored, render, compileAsync } = fixture(true)
  const signal = new AbortController().signal
  compileAsync.mockRejectedValueOnce(new Error('compile'))
  await expect(pass.prepare(signal)).rejects.toThrow('compile')
  restored()
  await pass.prepare(signal)
  restored()
  render.mockImplementationOnce(() => { throw new Error('reflection') })
  expect(() => pass.draw(camera(10))).toThrow('reflection')
  restored()
  pass.draw(camera(10))
  restored()
  pass.draw(camera(2))
  expect(pass.reflections).toBe(1)
  expect(render).toHaveBeenCalledTimes(2)
  pass.dispose()
})

it('轻量档不申请镜面绘制，仍保留单层透明水面', async () => {
  const { pass, render, compileAsync } = fixture(false)
  await pass.prepare(new AbortController().signal)
  pass.draw(camera(10))
  expect(pass.material.depthWrite).toBe(false)
  expect(pass.material.transparent).toBe(true)
  expect(render).not.toHaveBeenCalled()
  expect(compileAsync).not.toHaveBeenCalled()
  pass.dispose()
})
