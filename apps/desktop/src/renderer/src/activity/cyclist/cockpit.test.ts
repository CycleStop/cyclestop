import * as T from 'three'
import { afterEach, expect, it, vi } from 'vitest'
import { createCockpit } from './cockpit'
import { attachCyclistShadow, CYCLIST_SHADOW_LAYER } from './cyclistShadow'
import { DEFAULT_RIDER_APPEARANCE, RIDER_BODY_PROFILE_LIST } from './riderAppearanceCatalog'
import { initialMotion } from '../visualMotionModel'
import { disposeObjects } from '../cyclistRig'
import type { ActivityTelemetryFrame } from '../telemetryStore'

afterEach(() => vi.unstubAllGlobals())

function mockDisplay() {
  const ctx = { fillRect: vi.fn(), fillText: vi.fn() }
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => ctx }) })
  return ctx
}

it('keeps both drops and the stem in frame and every sleeve clear of the near plane during turns', () => {
  mockDisplay()
  const motion = { ...initialMotion(), rpm: 96, crank: Math.PI / 2 }
  for (const profile of RIDER_BODY_PROFILE_LIST) {
    const cockpit = createCockpit({ ...DEFAULT_RIDER_APPEARANCE, bodyProfileId: profile.id })
    expect(cockpit.root.children).toHaveLength(0)
    for (const aspect of [4 / 3, 16 / 10, 16 / 9, 21 / 9]) {
      const camera = new T.PerspectiveCamera(62, aspect, .06, 6800)
      for (const lean of [-.4, 0, .4]) {
        cockpit.update(0, motion, 500, lean, aspect)
        cockpit.root.updateMatrixWorld(true)
        const center = cockpit.root.position.clone().project(camera)
        expect((1 - center.y) / 2).toBeCloseTo(.67, 2)
        for (const side of [-1, 1]) {
          const drop = new T.Vector3(224 * side, -130, 40).applyMatrix4(cockpit.root.matrixWorld).project(camera)
          expect(Math.abs(drop.x)).toBeLessThan(.86)
          expect(drop.y).toBeGreaterThan(-.93)
          expect(drop.y).toBeLessThan(-.56)
        }
        const bounds = new T.Box3().setFromObject(cockpit.root, true)
        expect(bounds.max.z).toBeLessThan(-.12)
        expect(bounds.min.z).toBeGreaterThan(-.8)
        expect(bounds.getSize(new T.Vector3()).x).toBeLessThan(.85)
      }
    }
    expect(cockpit.root.children).toHaveLength(6)
    let tris = 0
    cockpit.root.traverse(o => {
      if (!(o instanceof T.Mesh)) return
      expect(o.castShadow).toBe(false)
      expect(o.material.transparent).toBe(false)
      tris += o.geometry.index!.count / 3
    })
    expect(tris).toBeLessThan(20000)
    disposeObjects(cockpit.root)
  }
})

it('draws HUD speed instead of estimated wheel speed, skips stale values and uploads only changed readings at 5 Hz', () => {
  const ctx = mockDisplay()
  const cockpit = createCockpit(DEFAULT_RIDER_APPEARANCE)
  const motion = initialMotion()
  motion.v = 12
  motion.frame = { snapshot: { activity: { state: 'running' }, telemetry: {},
    virtual_kinematics: { enabled: true, speed_kmh: 28.83, speed_mps: 8 } } } as ActivityTelemetryFrame
  cockpit.update(0, motion, 256.12, 0, 1.6)
  expect(ctx.fillText.mock.calls.map(c => c[0])).toContain('28.8')
  const face = cockpit.root.getObjectByName('CycleStop computer') as T.Mesh<T.PlaneGeometry, T.MeshBasicMaterial>
  const texture = face.material.map!
  const initialVersion = texture.version
  cockpit.update(110, motion, 300, 0, 1.6)
  cockpit.update(200, motion, 256.4, 0, 1.6)
  expect(texture.version).toBe(initialVersion)
  motion.frameAge = 3
  cockpit.update(400, motion, null, 0, 1.6)
  expect(ctx.fillText.mock.calls.slice(-2).map(c => c[0])).toEqual(['—', '—'])
  expect(texture.version).toBe(initialVersion + 1)
  const disposed = vi.spyOn(texture, 'dispose')
  disposeObjects(cockpit.root)
  expect(disposed).toHaveBeenCalledOnce()
})

it('keeps rigid shadow geometry out of the view and follows the moving helmet mount', () => {
  const bike = new T.Group(), head = new T.Group()
  const { frame, helmet, setBike } = attachCyclistShadow(bike, head, 'aero-ssr-lite')
  const light = new T.DirectionalLight()
  light.shadow.camera.layers.enable(CYCLIST_SHADOW_LAYER)
  for (const mesh of [frame, helmet]) {
    expect(mesh.layers.test(light.shadow.camera.layers)).toBe(true)
    expect(mesh.layers.test(new T.PerspectiveCamera().layers)).toBe(false)
    expect(mesh.castShadow).toBe(true)
  }
  expect(frame.geometry.index!.count / 3 + helmet.geometry.index!.count / 3).toBeLessThan(1600)
  expect(new T.Box3().setFromObject(frame).min.y).toBeCloseTo(0, 3)
  expect(helmet.parent).toBe(head)
  const release = vi.spyOn(frame.geometry, 'dispose')
  setBike('aero-ssr-lite')
  expect(release).not.toHaveBeenCalled()
  setBike('pacer-cyan-aero')
  expect(release).toHaveBeenCalledOnce()
  disposeObjects(new T.Group().add(bike, head))
})
