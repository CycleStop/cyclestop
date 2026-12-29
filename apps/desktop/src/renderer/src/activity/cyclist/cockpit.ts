import * as T from 'three'
import { RIDER_KIT_SWATCHES } from '../../../../shared/riderAppearance'
import { RIDER_BIKE_MODELS, resolveRiderBodyProfile, type RiderAppearancePreset } from './riderAppearanceCatalog'
import { buildArms, buildHandlebars } from './cockpitGeometry'
import { snapshotSpeedDisplay } from '../telemetryStore'
import type { Motion } from '../visualMotionModel'

function computerScreen() {
  const canvas = document.createElement('canvas')
  canvas.width = 192
  canvas.height = 288
  const ctx = canvas.getContext('2d')
  const map = new T.CanvasTexture(canvas)
  map.colorSpace = T.SRGBColorSpace
  map.minFilter = T.LinearFilter
  map.generateMipmaps = false
  const face = new T.Mesh(new T.PlaneGeometry(51, 77), new T.MeshBasicMaterial({ map, toneMapped: false }))
  face.name = 'CycleStop computer'
  face.position.set(0, 29.8, -85)
  face.rotation.x = -Math.PI / 2 + .245
  let next = -Infinity, last = ''
  function update(now: number, motion: Motion, power: number | null) {
    if (!ctx || now < next) return
    next = now + 200
    const watts = power !== null && power >= 0 ? String(Math.round(power)) : '—'
    const kmh = snapshotSpeedDisplay(motion.frameAge <= 2.5 ? motion.frame?.snapshot : undefined)
    const key = watts + '/' + kmh
    if (key === last) return
    last = key
    ctx.fillStyle = '#112330'
    ctx.fillRect(0, 0, 192, 288)
    ctx.textAlign = 'center'
    ctx.fillStyle = '#74edce'
    ctx.font = 'italic 900 26px sans-serif'
    ctx.fillText('CycleStop', 96, 35)
    ctx.font = 'bold 21px sans-serif'
    ctx.fillText('WATTS', 96, 73)
    ctx.fillText('KM/H', 96, 194)
    ctx.fillStyle = '#f2faf8'
    ctx.font = 'bold 82px sans-serif'
    ctx.fillText(watts, 96, 150, 180)
    ctx.font = 'bold 70px sans-serif'
    ctx.fillText(kmh, 96, 266, 180)
    map.needsUpdate = true
  }
  return { face, update }
}

export function createCockpit(appearance: RiderAppearancePreset) {
  const root = new T.Group()
  root.name = 'Rider cockpit'
  root.visible = false
  root.scale.setScalar(.001)
  let screen: ReturnType<typeof computerScreen> | undefined
  // Avoid allocating near-field geometry, textures or drawing the display for
  // chase-only rides. Reuse the same objects across subsequent camera switches.
  function update(now: number, motion: Motion, power: number | null, lean: number, aspect: number) {
    if (!screen) {
      const bike = RIDER_BIKE_MODELS[appearance.bikeModelId]
      const [base, trim] = RIDER_KIT_SWATCHES[appearance.kitId]
      const profile = resolveRiderBodyProfile(appearance.bodyProfileId)
      const jersey = appearance.kitId === 'pine-green' ? 0x282d33 : new T.Color(base).getHex()
      screen = computerScreen()
      root.add(...buildHandlebars(bike.fallbackFrameHex, bike.fallbackAccentHex, bike.category === 'aero'),
        ...buildArms(profile.armGirthScale, jersey, new T.Color(trim).getHex(), appearance.kitId === 'c2-white'), screen.face)
    }
    screen.update(now, motion, power)
    // Roll only the near field, leaving the horizon stable. A small cadence
    // response falls to zero on freewheel. Hold the stem at 67% viewport height.
    const effort = Math.min(1, motion.rpm / 60) * (.45 + T.MathUtils.clamp((power ?? 0) / 450, 0, 1) * .55)
    const sway = Math.sin(motion.crank) * effort
    const distance = .565 * T.MathUtils.clamp(1.28 / aspect, 1, 1.14)
    root.position.set(sway * .003, -.205 * distance + Math.sin(2 * motion.crank) * .0014 * effort, -distance)
    root.rotation.set(.35, .007 * sway, T.MathUtils.clamp(-lean * .42, -.105, .105) + sway * .012, 'ZXY')
  }
  return { root, update }
}
