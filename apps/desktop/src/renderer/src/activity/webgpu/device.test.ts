import { afterEach, expect, it, vi } from 'vitest'
import { openWebGpu } from './device'
import { requestRideAdapter } from './adapter'
import { recoverRide, WebGpuDrawError } from './recovery'

const core = 'core-features-and-limits'
vi.mock('three/webgpu', () => ({
  WebGPURenderer: class {
    _getFallback: unknown = () => {}
    info = {}
    samples = 0
    backend
    constructor({ device }: { device: GPUDevice }) {
      this.backend = { isWebGPUBackend: true, device, compatibilityMode: !device.features.size }
    }
    async init() { expect(this._getFallback).toBeNull() }
    dispose = vi.fn()
  }
}))

function fixture() {
  const controller = new AbortController()
  const fail = vi.fn()
  let lose!: (reason: { message: string }) => void
  const device = {
    features: new Set<string>(), lost: new Promise<{ message: string }>(resolve => { lose = resolve }),
    destroy: vi.fn(), addEventListener: vi.fn()
  }
  const success = vi.fn().mockResolvedValue(device)
  const adapter = { features: new Set([core]), requestDevice: success }
  const requestAdapter = vi.fn().mockResolvedValue(adapter)
  vi.stubGlobal('navigator', { gpu: { requestAdapter } })
  const canvas = { dataset: {} } as HTMLCanvasElement
  const open = (featureLevel?: 'compatibility') =>
    openWebGpu(canvas, { quality: 'high', signal: controller.signal, fail, featureLevel })
  return { controller, requestAdapter, adapter, device, open, success, canvas, lose, fail }
}
afterEach(() => vi.unstubAllGlobals())

it('沿用初检的硬件适配器，申请到设备时没有第二次枚举', async () => {
  const { controller, canvas, device, requestAdapter, fail, success } = fixture()
  device.features.add(core)
  const adapter = await requestRideAdapter(controller.signal)
  const gpu = await openWebGpu(canvas, { quality: 'standard', signal: controller.signal, fail, adapter })
  expect(requestAdapter).toHaveBeenCalledExactlyOnceWith({ featureLevel: 'compatibility', powerPreference: 'high-performance' })
  expect(success).toHaveBeenCalledOnce()
  await gpu.dispose()
})

it('已离场的初检不申请设备', async () => {
  const { controller, requestAdapter, success } = fixture()
  const pending = requestRideAdapter(controller.signal)
  controller.abort()
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  expect(requestAdapter).toHaveBeenCalledOnce()
  expect(success).not.toHaveBeenCalled()
})

it('实际 Core 设备保留请求画质，异步错误和丢失事件同时到达只触发一次恢复', async () => {
  const { device, open, canvas, success, lose, fail } = fixture()
  device.features.add(core)
  const gpu = await open()
  expect(success).toHaveBeenCalledExactlyOnceWith({ requiredFeatures: [core] })
  expect(canvas.dataset).toMatchObject({
    featureLevel: 'core', compatibilityMode: 'false', restrictedProfile: 'false', quality: 'high', requestedQuality: 'high'
  })
  expect(gpu.renderer.info.autoReset).toBe(false)
  expect(device.addEventListener.mock.calls[0][0]).toBe('uncapturederror')
  device.addEventListener.mock.calls[0][1]({ error: new Error('invalid shader') })
  lose({ message: 'device lost' })
  await device.lost
  expect(fail).toHaveBeenCalledOnce()
  expect(fail.mock.calls[0][0].message).toContain('invalid shader')
  expect(recoverRide(fail.mock.calls[0][0], canvas, false)).toBe('compatibility')
  await gpu.dispose()
})

it('设备已受限或已处于低档时不重复降级，首次申请失败直接交给原后端', () => {
  const { canvas } = fixture()
  const error = new WebGpuDrawError('test')
  expect(recoverRide(new Error('设备接口不可用'), canvas, false)).toBe('webgl2')
  Object.assign(canvas.dataset, { featureLevel: 'core', quality: 'low' })
  expect(recoverRide(error, canvas, false)).toBe('webgl2-low')
  Object.assign(canvas.dataset, { featureLevel: 'core', quality: 'high' })
  expect(recoverRide(new Error('startup timeout'), canvas, false)).toBe('webgl2')
  expect(recoverRide(error, canvas, true)).toBe('webgl2-low')
  canvas.dataset.featureLevel = 'compatibility'
  expect(recoverRide(error, canvas, false)).toBe('webgl2-low')
})

it.each(['abort', 'dispose'])('旧设备在 %s 后丢失不会触发新场景的降级', async action => {
  const { controller, device, open, lose, fail } = fixture()
  const gpu = await open('compatibility')
  if (action === 'abort') controller.abort()
  else await gpu.dispose()
  lose({ message: 'old' })
  await device.lost
  device.addEventListener.mock.calls[0][1]({ error: new Error('old') })
  expect(fail).not.toHaveBeenCalled()
  await gpu.dispose()
  expect(device.destroy).toHaveBeenCalledOnce()
})

it.each([null, { info: { isFallbackAdapter: true } }, { isFallbackAdapter: true }])('拒绝空适配器或软件适配器', async adapter => {
  const { requestAdapter, open, success } = fixture()
  requestAdapter.mockResolvedValueOnce(adapter)
  await expect(open()).rejects.toThrow('硬件 WebGPU 适配器')
  expect(success).not.toHaveBeenCalled()
})

it('Core 申请失败后用新适配器申请最小特性，Three 复用该设备并只释放一次', async () => {
  const { requestAdapter, adapter, success, device, open } = fixture()
  const reject = vi.fn().mockRejectedValue(new Error('Core denied'))
  requestAdapter.mockResolvedValueOnce({ ...adapter, requestDevice: reject })
  const gpu = await open()
  expect(reject).toHaveBeenCalledWith({ requiredFeatures: [core] })
  expect(requestAdapter).toHaveBeenCalledTimes(2)
  expect(success).toHaveBeenCalledExactlyOnceWith({ requiredFeatures: [] })
  expect(gpu.device).toBe(device)
  expect(gpu.quality).toBe('low')
  await gpu.dispose()
  await gpu.dispose()
  expect(device.destroy).toHaveBeenCalledOnce()
})

it.each(['explicit', 'retry'])('最小特性请求仍得到 Core 设备时保持轻量策略，同时保留真实设备类型 · %s', async mode => {
  const { adapter, canvas, open, requestAdapter, success, device } = fixture()
  device.features.add(core)
  if (mode === 'retry') requestAdapter.mockResolvedValueOnce({
    ...adapter, requestDevice: vi.fn().mockRejectedValue(new Error('Core denied'))
  })
  const gpu = await open(mode === 'explicit' ? 'compatibility' : undefined)
  expect(requestAdapter).toHaveBeenCalledTimes(mode === 'retry' ? 2 : 1)
  expect(success).toHaveBeenCalledExactlyOnceWith({ requiredFeatures: [] })
  expect(gpu.restricted).toBe(true)
  expect(canvas.dataset).toMatchObject({
    featureLevel: 'core', compatibilityMode: 'false', restrictedProfile: 'true', quality: 'low', requestedQuality: 'high'
  })
  expect(recoverRide(new Error('lost'), canvas, false)).toBe('webgl2-low')
  await gpu.dispose()
})

it('仅兼容适配器直接启用最小特性，最小设备也失败时停止重试', async () => {
  const { adapter, open, requestAdapter, success } = fixture()
  adapter.features.clear()
  success.mockRejectedValueOnce(new Error('denied'))
  await expect(open()).rejects.toThrow('denied')
  expect(requestAdapter).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ featureLevel: 'compatibility' }))
  expect(success).toHaveBeenCalledExactlyOnceWith({ requiredFeatures: [] })
})

it('初始化被取消时释放迟到的最小特性设备', async () => {
  const { controller, success, open, device } = fixture()
  success.mockImplementation(() => { controller.abort(); return device })
  await expect(open('compatibility')).rejects.toMatchObject({ name: 'AbortError' })
  expect(success).toHaveBeenCalledExactlyOnceWith({ requiredFeatures: [] })
  expect(device.destroy).toHaveBeenCalledOnce()
})
