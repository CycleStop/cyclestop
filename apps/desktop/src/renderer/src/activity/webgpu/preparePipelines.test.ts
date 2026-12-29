import { expect, it, vi } from 'vitest'
import { Mesh, PerspectiveCamera, Scene } from 'three'
import { hiddenRideLandmarks, preparePipelines } from './preparePipelines'

it('青山湾整批山石与松林可和路肩一起预编译，不打开组内 LOD 或其他隐藏物体', () => {
  const scene = new Scene()
  const shoulder = new Mesh(), grove = new Mesh(), rocks = new Mesh()
  const lod = new Mesh(), dormant = new Mesh(), active = new Mesh(), portal = new Mesh()
  shoulder.name = 'Qingshan shoulder'
  grove.name = 'Bay secondary grove'
  rocks.name = 'Laoshan entrance bay Main_LOD1 12'
  portal.name = 'Laoshan portal entrance'
  for (const obj of [shoulder, grove, rocks, lod, dormant, portal]) obj.visible = false
  for (const obj of [shoulder, grove, rocks, lod, active]) obj.userData.prepareDuringStartup = true
  grove.add(lod)
  scene.add(shoulder, grove, rocks, dormant, active, portal)
  expect(hiddenRideLandmarks(scene)).toEqual([shoulder, grove, rocks, portal])
  expect([grove.visible, lod.visible, dormant.visible, active.visible]).toEqual([false, false, false, true])
})

it.each(['ready', 'abort', 'error'])('沿线预编译 %s 后恢复视锥剔除，不改变原本隐藏的物件', async mode => {
  const controller = new AbortController()
  const scene = new Scene()
  const subject = new Mesh(), hidden = new Mesh(), sky = new Mesh()
  hidden.visible = false
  sky.frustumCulled = false
  scene.add(subject, hidden, sky)
  const progress = vi.fn()
  const job = preparePipelines({
    async compileAsync(_scene, _camera, _target, notify) {
      expect(subject.frustumCulled).toBe(false)
      expect(hidden.frustumCulled).toBe(true)
      expect(hidden.visible).toBe(false)
      if (mode === 'error') throw new Error('管线编译失败')
      for (const loaded of [50, 51]) notify?.({ total: 100, loaded } as ProgressEvent)
      if (mode === 'abort') controller.abort()
      notify?.({ total: 100, loaded: 100 } as ProgressEvent)
    }
  }, scene, new PerspectiveCamera(), controller.signal, progress)
  if (mode === 'ready') await job
  else if (mode === 'abort') await expect(job).rejects.toMatchObject({ name: 'AbortError' })
  else await expect(job).rejects.toThrow('管线编译失败')
  expect(progress.mock.calls.flat()).toEqual(mode === 'ready' ? [50, 100] : mode === 'abort' ? [50] : [])
  expect([subject, hidden, sky].map(node => node.frustumCulled)).toEqual([true, true, false])
})

it('途中加入的独立子树沿用原场景的灯光和缓存，不触碰已在绘制的其他网格', async () => {
  const scene = new Scene(), peers = new Mesh(), existing = new Mesh()
  const camera = new PerspectiveCamera()
  scene.add(existing)
  await preparePipelines({
    async compileAsync(group, view, lights) {
      expect(group).toBe(peers)
      expect(view).toBe(camera)
      expect(lights).toBe(scene)
      expect(peers.frustumCulled).toBe(false)
      expect(existing.frustumCulled).toBe(true)
    }
  }, peers, camera, new AbortController().signal, null, scene)
  expect(peers.frustumCulled).toBe(true)
})
