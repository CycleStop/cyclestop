import { SRGBColorSpace, Texture, TextureLoader } from 'three'
import { afterEach, expect, it, vi } from 'vitest'
import { mountStudio, studioLoader, winterSun, type StudioContext } from './sceneStudio'

afterEach(() => vi.restoreAllMocks())

function setup() {
  const controller = new AbortController()
  const ctx = { signal: controller.signal } as StudioContext
  const map = new Texture<HTMLImageElement>()
  const dispose = vi.spyOn(map, 'dispose')
  const load = vi.spyOn(TextureLoader.prototype, 'loadAsync').mockResolvedValue(map)
  return { controller, ctx, map, dispose, load }
}

it('public stub provider returns undefined for studioLoader and winterSun', () => {
  expect(studioLoader('default', 'high', false, true, true)).toBeUndefined()
  expect(winterSun('default', 'winter')).toBeUndefined()
})

it('disposes node textures and offscreen resources once on teardown', async () => {
  const { ctx, map, dispose } = setup()
  const release = vi.fn()
  const effect = await mountStudio(async () => ({
    async install({ texture }) {
      expect(await texture('crown.webp')).toBe(map)
      return { dispose: release }
    }
  }), ctx)
  expect(map.colorSpace).toBe(SRGBColorSpace)
  effect.dispose?.()
  effect.dispose?.()
  expect(dispose).toHaveBeenCalledTimes(1)
  expect(release).toHaveBeenCalledTimes(1)
})

it('skips install when aborted before module resolves', async () => {
  const { controller, ctx } = setup()
  const install = vi.fn()
  const task = mountStudio(async () => ({ install }), ctx)
  controller.abort()
  await expect(task).rejects.toMatchObject({ name: 'AbortError' })
  expect(install).not.toHaveBeenCalled()
})

it('disposes late-arriving textures when aborted mid-decode', async () => {
  const { controller, ctx, dispose } = setup()
  await expect(mountStudio(async () => ({
    async install({ texture }) {
      const pending = texture('leaves.webp')
      controller.abort()
      await pending
    }
  }), ctx)).rejects.toMatchObject({ name: 'AbortError' })
  expect(dispose).toHaveBeenCalledTimes(1)
})

it('disposes decoded textures when install throws', async () => {
  const { ctx, dispose } = setup()
  await expect(mountStudio(async () => ({
    async install({ texture }) {
      await texture('bark.webp')
      throw new Error('failed')
    }
  }), ctx)).rejects.toThrow('failed')
  expect(dispose).toHaveBeenCalledTimes(1)
})
