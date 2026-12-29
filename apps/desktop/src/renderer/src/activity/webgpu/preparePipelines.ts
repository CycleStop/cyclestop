import type { Camera, Object3D, Scene, WebGPURenderer } from 'three/webgpu'

// 只选启动时被里程裁掉的顶层物体。组内的 LOD 与镜像排除项仍由原场景控制。
export function hiddenRideLandmarks(scene: Scene) {
  return scene.children.filter(o => !o.visible && (
    o.userData.prepareDuringStartup === true ||
    /^(Yakou |Qingshan |Laoshan portal |Jietaisi |Endless road extension)/.test(o.name)
  ))
}

// Precompile before distance clipping hides the upper climb. No trip along
// the road, no change in rider position, and no per-frame GPU readback.
export async function preparePipelines(
  renderer: Pick<WebGPURenderer, 'compileAsync'>, subject: Object3D, camera: Camera,
  signal: AbortSignal, report: ((percent: number) => void) | null, target: Scene | null = null
) {
  const restore: Object3D[] = []
  let last = -1
  signal.throwIfAborted()
  subject.traverseVisible(object => {
    if (object.frustumCulled) {
      restore.push(object)
      object.frustumCulled = false
    }
  })
  try {
    await renderer.compileAsync(subject, camera, target, event => {
      if (!report || signal.aborted || !event.total) return
      const percent = Math.floor(event.loaded * 20 / event.total) * 5
      if (last === percent) return
      last = percent
      report(percent)
    })
  } finally {
    for (const object of restore) object.frustumCulled = true
  }
  signal.throwIfAborted()
}
