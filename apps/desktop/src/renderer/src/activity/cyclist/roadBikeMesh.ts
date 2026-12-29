import * as T from 'three'
import {
  barClamp,
  bottomBracket,
  frontAxle,
  headTubeBottom,
  headTubeTop,
  hoodGrip,
  pedalHalfWidth,
  pedalRadius,
  rearAxle,
  saddleTop,
  seatCluster,
  wheelRadius
} from '../cyclistKinematics'
import type { CyclistMaterials } from './cyclistTextures'

export type RoadBikeParts = {
  group: T.Group
  frontWheel: T.Group
  rearWheel: T.Group
  crank: T.Group
  pedalL: T.Group
  pedalR: T.Group
}

/** Merge multiple BufferGeometries with position/normal/uv into one lean draw call. */
function mergeGeos(list: T.BufferGeometry[]): T.BufferGeometry {
  let totalVerts = 0
  let totalIdx = 0
  const normalized = list.map(src => {
    const g = src.index ? src : src.clone()
    if (!g.getAttribute('normal')) g.computeVertexNormals()
    const pos = g.getAttribute('position')
    if (!g.getAttribute('uv')) {
      g.setAttribute('uv', new T.Float32BufferAttribute(new Float32Array(pos.count * 2), 2))
    }
    const idx = g.getIndex()
    totalVerts += pos.count
    totalIdx += idx ? idx.count : pos.count
    return g
  })

  const positions = new Float32Array(totalVerts * 3)
  const normals = new Float32Array(totalVerts * 3)
  const uvs = new Float32Array(totalVerts * 2)
  const indices = new Uint32Array(totalIdx)

  let vOffset = 0
  let iOffset = 0
  for (const g of normalized) {
    const pos = g.getAttribute('position')
    const nor = g.getAttribute('normal')
    const uv = g.getAttribute('uv')
    for (let i = 0; i < pos.count; i++) {
      const k3 = (vOffset + i) * 3
      const k2 = (vOffset + i) * 2
      positions[k3] = pos.getX(i)
      positions[k3 + 1] = pos.getY(i)
      positions[k3 + 2] = pos.getZ(i)
      normals[k3] = nor.getX(i)
      normals[k3 + 1] = nor.getY(i)
      normals[k3 + 2] = nor.getZ(i)
      uvs[k2] = uv.getX(i)
      uvs[k2 + 1] = uv.getY(i)
    }
    const idx = g.getIndex()
    if (idx) {
      for (let i = 0; i < idx.count; i++) indices[iOffset + i] = idx.getX(i) + vOffset
      iOffset += idx.count
    } else {
      for (let i = 0; i < pos.count; i++) indices[iOffset + i] = vOffset + i
      iOffset += pos.count
    }
    vOffset += pos.count
    g.dispose()
  }

  const out = new T.BufferGeometry()
  out.setAttribute('position', new T.BufferAttribute(positions, 3))
  out.setAttribute('normal', new T.BufferAttribute(normals, 3))
  out.setAttribute('uv', new T.BufferAttribute(uvs, 2))
  out.setIndex(new T.BufferAttribute(indices, 1))
  out.computeBoundingSphere()
  return out
}

/**
 * Sweeps a sculpted Kamm-tail (truncated airfoil) aero tube from `a` to `b`,
 * with lateral half-width `rx` and fore-aft chord half-depth `rz`, smoothly tapering from A to B.
 */
function kammTube(
  a: T.Vector3,
  b: T.Vector3,
  rxA: number,
  rzA: number,
  rxB = rxA,
  rzB = rzA,
  radialSegs = 14,
  lengthSegs = 6,
  truncation = 0.25
): T.BufferGeometry {
  const axis = b.clone().sub(a)
  const len = axis.length()
  const tangent = axis.clone().normalize()
  // Guaranteed right-handed basis (eX × tangent = +eZ) so tube normals ALWAYS point outward!
  const xHint = Math.abs(tangent.x) > 0.9 ? new T.Vector3(0, 1, 0) : new T.Vector3(1, 0, 0)
  const eZ = new T.Vector3().crossVectors(xHint, tangent).normalize()
  if (eZ.z < -0.1) eZ.negate()
  const eX = new T.Vector3().crossVectors(tangent, eZ).normalize()

  const positions: number[] = []
  const uvs: number[] = []
  const indices: number[] = []

  for (let i = 0; i <= lengthSegs; i++) {
    const t = i / lengthSegs
    const c = a.clone().lerp(b, t)
    const rx = T.MathUtils.lerp(rxA, rxB, t)
    const rz = T.MathUtils.lerp(rzA, rzB, t)
    for (let j = 0; j <= radialSegs; j++) {
      const ang = (j / radialSegs) * Math.PI * 2
      const sA = Math.sin(ang) // lateral along eX
      const cA = Math.cos(ang) // +1 leading edge (+eZ), -1 trailing Kamm tail (-eZ)
      const kammZ = cA < -0.55 ? -0.55 - (cA + 0.55) * (1 - truncation) : cA
      const foilX = sA * (cA > 0 ? 1 - 0.14 * cA * cA : 1 - 0.08 * Math.abs(cA))
      const pt = c.clone().addScaledVector(eX, foilX * rx).addScaledVector(eZ, kammZ * rz)
      positions.push(pt.x, pt.y, pt.z)
      uvs.push(j / radialSegs, t * len * 3.0)
    }
  }
  const stride = radialSegs + 1
  for (let i = 0; i < lengthSegs; i++) {
    for (let j = 0; j < radialSegs; j++) {
      const p0 = i * stride + j
      const p1 = p0 + 1
      const p2 = (i + 1) * stride + j + 1
      const p3 = (i + 1) * stride + j
      indices.push(p0, p1, p2, p0, p2, p3)
    }
  }
  const g = new T.BufferGeometry()
  g.setAttribute('position', new T.Float32BufferAttribute(positions, 3))
  g.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2))
  g.setIndex(indices)
  g.computeVertexNormals()
  return g
}

function boxAt(
  sx: number,
  sy: number,
  sz: number,
  px: number,
  py: number,
  pz: number,
  rx = 0,
  ry = 0,
  rz = 0
): T.BufferGeometry {
  const g = new T.BoxGeometry(sx, sy, sz)
  const q = new T.Quaternion().setFromEuler(new T.Euler(rx, ry, rz))
  g.applyMatrix4(new T.Matrix4().compose(new T.Vector3(px, py, pz), q, new T.Vector3(1, 1, 1)))
  return g
}

function cylBetween(a: T.Vector3, b: T.Vector3, rA: number, rB = rA, segs = 10): T.BufferGeometry {
  const dir = b.clone().sub(a)
  const len = dir.length()
  const g = new T.CylinderGeometry(rB, rA, len, segs)
  const q = new T.Quaternion().setFromUnitVectors(new T.Vector3(0, 1, 0), dir.normalize())
  const mid = a.clone().lerp(b, 0.5)
  g.applyMatrix4(new T.Matrix4().compose(mid, q, new T.Vector3(1, 1, 1)))
  return g
}

/** Build a true 50mm deep-section toroidal carbon aero rim + 28c tire + bladed spokes + disc rotor (+ cassette on rear). */
function buildWheel(
  isRear: boolean,
  materials: CyclistMaterials
): T.Group {
  const group = new T.Group()
  group.name = isRear ? 'RearWheel' : 'FrontWheel'
  group.position.copy(isRear ? rearAxle : frontAxle)

  // 700x28c road clincher tire (outer radius = wheelRadius = 0.340m -> road contact at y=0!)
  const tireTube = 0.0145
  const tireCenterR = wheelRadius - tireTube // 0.3255
  const tireGeo = new T.TorusGeometry(tireCenterR, tireTube, 12, 56)
  tireGeo.rotateY(Math.PI / 2)
  const tireMesh = new T.Mesh(tireGeo, materials.tire)
  tireMesh.castShadow = true
  tireMesh.receiveShadow = true
  group.add(tireMesh)

  // True lathed 50mm toroidal airfoil carbon rim (r from 0.264 inner nose to 0.314 tire bead!)
  // LatheGeometry revolves (x=radius, y=axialOffset) around Y -> rotateZ(Math.PI/2) aligns axis with X!
  const rimProfile: T.Vector2[] = [
    new T.Vector2(0.314, -0.0132),
    new T.Vector2(0.305, -0.0144),
    new T.Vector2(0.290, -0.0140),
    new T.Vector2(0.275, -0.0112),
    new T.Vector2(0.265, -0.0056),
    new T.Vector2(0.262, 0.0),
    new T.Vector2(0.265, 0.0056),
    new T.Vector2(0.275, 0.0112),
    new T.Vector2(0.290, 0.0140),
    new T.Vector2(0.305, 0.0144),
    new T.Vector2(0.314, 0.0132)
  ]
  const rimGeo = new T.LatheGeometry(rimProfile, 56)
  rimGeo.rotateZ(Math.PI / 2)
  const rimMesh = new T.Mesh(rimGeo, materials.carbonRim)
  rimMesh.castShadow = true
  rimMesh.receiveShadow = true
  group.add(rimMesh)

  // Subtle restrained satin-graphite rim accent graphics (2 opposite slim arcs on rim flank)
  const decalGeos: T.BufferGeometry[] = []
  for (const side of [-1, 1]) {
    for (const startAng of [0.30, Math.PI + 0.30]) {
      const arc = new T.RingGeometry(0.286, 0.294, 10, 1, startAng, 0.44)
      arc.rotateY(side > 0 ? Math.PI / 2 : -Math.PI / 2)
      arc.translate(side * 0.0145, 0, 0)
      decalGeos.push(arc)
    }
  }
  group.add(new T.Mesh(mergeGeos(decalGeos), materials.alloyDark))

  // Flanged aero hub shell & endcaps
  const hubHalfW = isRear ? 0.067 : 0.050
  const hubGeos: T.BufferGeometry[] = [
    cylBetween(new T.Vector3(-hubHalfW, 0, 0), new T.Vector3(hubHalfW, 0, 0), 0.014, 0.014, 16),
    cylBetween(new T.Vector3(-0.034, 0, 0), new T.Vector3(-0.029, 0, 0), 0.025, 0.025, 18),
    cylBetween(new T.Vector3(0.029, 0, 0), new T.Vector3(0.034, 0, 0), 0.025, 0.025, 18)
  ]
  const hubMesh = new T.Mesh(mergeGeos(hubGeos), materials.alloyDark)
  hubMesh.castShadow = true
  group.add(hubMesh)

  // 24 tangential 2-cross bladed metallic spokes
  const spokeCount = 24
  const spokePts: number[] = []
  for (let i = 0; i < spokeCount; i++) {
    const rimAng = (i / spokeCount) * Math.PI * 2
    const flangeX = i % 2 === 0 ? 0.031 : -0.031
    // Alternate leading/trailing tangential 2-cross offset at hub flange
    const hubAng = rimAng + (i % 4 < 2 ? 0.55 : -0.55)
    spokePts.push(
      flangeX, Math.cos(hubAng) * 0.023, Math.sin(hubAng) * 0.023,
      0, Math.cos(rimAng) * 0.264, Math.sin(rimAng) * 0.264
    )
  }
  const spokeGeo = new T.BufferGeometry()
  spokeGeo.setAttribute('position', new T.Float32BufferAttribute(spokePts, 3))
  group.add(new T.LineSegments(spokeGeo, new T.LineBasicMaterial({ color: 0xaab5bc })))

  // Centerlock disc brake rotor on non-drive side (+X!)
  const rotorR = isRear ? 0.070 : 0.080
  const rotorX = isRear ? 0.044 : 0.036
  const rotorGeos: T.BufferGeometry[] = []
  const outerRing = new T.RingGeometry(rotorR * 0.68, rotorR, 32)
  outerRing.rotateY(Math.PI / 2)
  outerRing.translate(rotorX, 0, 0)
  rotorGeos.push(outerRing)
  const backRing = new T.RingGeometry(rotorR * 0.68, rotorR, 32)
  backRing.rotateY(-Math.PI / 2)
  backRing.translate(rotorX - 0.002, 0, 0)
  rotorGeos.push(backRing)
  // Rotor carrier arms (6 spider spokes)
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2
    rotorGeos.push(
      cylBetween(
        new T.Vector3(rotorX - 0.001, Math.cos(a) * 0.016, Math.sin(a) * 0.016),
        new T.Vector3(rotorX - 0.001, Math.cos(a + 0.25) * rotorR * 0.72, Math.sin(a + 0.25) * rotorR * 0.72),
        0.0038,
        0.0032,
        6
      )
    )
  }
  group.add(new T.Mesh(mergeGeos(rotorGeos), materials.steelBright))

  // 12-Speed Cassette on drive side (-X) of rear wheel!
  if (isRear) {
    const cogGeos: T.BufferGeometry[] = []
    const cogs = 11
    for (let i = 0; i < cogs; i++) {
      const t = i / (cogs - 1) // 0 = inner largest 30T, 1 = outer smallest 11T
      const r = T.MathUtils.lerp(0.062, 0.023, Math.pow(t, 0.85))
      const cx = T.MathUtils.lerp(-0.029, -0.061, t)
      const cog = new T.CylinderGeometry(r, r, 0.0022, 24)
      cog.rotateZ(Math.PI / 2)
      cog.translate(cx, 0, 0)
      cogGeos.push(cog)
    }
    const cassette = new T.Mesh(mergeGeos(cogGeos), materials.steelBright)
    cassette.castShadow = true
    group.add(cassette)
  }

  return group
}

/** Build segmented metallic bicycle chain spans connecting 52T chainring, cassette & rear derailleur pulleys. */
function buildChainMesh(materials: CyclistMaterials): T.Mesh {
  const driveX = -0.055
  const chainringR = 0.104
  const cassetteR = 0.044
  const cassetteX = -0.045
  const upperPulley = new T.Vector3(-0.056, rearAxle.y - 0.062, rearAxle.z + 0.004)
  const lowerPulley = new T.Vector3(-0.056, rearAxle.y - 0.118, rearAxle.z + 0.020)

  const linkGeos: T.BufferGeometry[] = []
  const addChainSpan = (pA: T.Vector3, pB: T.Vector3) => {
    const dist = pA.distanceTo(pB)
    const links = Math.max(4, Math.floor(dist / 0.014))
    const dir = pB.clone().sub(pA).normalize()
    const q = new T.Quaternion().setFromUnitVectors(new T.Vector3(0, 0, 1), dir)
    for (let i = 0; i < links; i++) {
      const t = (i + 0.5) / links
      const pos = pA.clone().lerp(pB, t)
      const isOuter = i % 2 === 0
      const g = new T.BoxGeometry(isOuter ? 0.0068 : 0.0048, isOuter ? 0.0076 : 0.0056, 0.0118)
      g.applyMatrix4(new T.Matrix4().compose(pos, q, new T.Vector3(1, 1, 1)))
      linkGeos.push(g)
    }
  }

  // Upper tension span: top of 52T chainring -> top of mid cassette cog
  addChainSpan(
    new T.Vector3(driveX, bottomBracket.y + chainringR, bottomBracket.z + 0.006),
    new T.Vector3(cassetteX, rearAxle.y + cassetteR, rearAxle.z + 0.006)
  )
  // Lower return span: bottom of 52T chainring -> bottom of lower tension pulley
  addChainSpan(
    new T.Vector3(driveX, bottomBracket.y - chainringR, bottomBracket.z - 0.006),
    new T.Vector3(lowerPulley.x, lowerPulley.y - 0.014, lowerPulley.z)
  )
  // Derailleur S-wrap from lower pulley -> upper guide pulley -> rear cassette
  addChainSpan(
    new T.Vector3(lowerPulley.x, lowerPulley.y + 0.010, lowerPulley.z - 0.010),
    new T.Vector3(upperPulley.x, upperPulley.y - 0.008, upperPulley.z + 0.010)
  )
  addChainSpan(
    new T.Vector3(upperPulley.x, upperPulley.y + 0.012, upperPulley.z - 0.006),
    new T.Vector3(cassetteX, rearAxle.y - cassetteR, rearAxle.z - 0.008)
  )

  const chain = new T.Mesh(mergeGeos(linkGeos), materials.steelBright)
  chain.name = 'DriveChain'
  chain.castShadow = false
  return chain
}

export function createRoadBike(materials: CyclistMaterials): RoadBikeParts {
  const group = new T.Group()
  group.name = 'RoadBike'

  // =========================================================================
  // 1. KAMM-TAIL AERO CARBON FRAME (merged into ONE crisp draw call!)
  // =========================================================================
  const frameGeos: T.BufferGeometry[] = []

  // Seat-tube junction for modern dropped aero seatstays (~11cm below top tube!)
  const droppedSeatstayNode = bottomBracket.clone().lerp(seatCluster, 0.76)
  const forkCrown = headTubeBottom.clone().add(new T.Vector3(0, -0.012, 0.004))
  const seatpostTop = saddleTop.clone().add(new T.Vector3(0, -0.036, 0.004))

  // Main aero triangle: oversized BB shell, deep Kamm-tail down tube, sloping top tube, D-seat tube, hourglass head tube
  frameGeos.push(
    // Oversized BB86 carbon shell
    cylBetween(
      new T.Vector3(-0.043, bottomBracket.y, bottomBracket.z),
      new T.Vector3(0.043, bottomBracket.y, bottomBracket.z),
      0.031,
      0.031,
      16
    ),
    // Deep Kamm-tail aero down tube
    kammTube(
      bottomBracket.clone().add(new T.Vector3(0, 0.018, 0.018)),
      headTubeBottom.clone().add(new T.Vector3(0, 0.018, -0.008)),
      0.022, 0.033,
      0.019, 0.031
    ),
    // Slender aero sloping top tube
    kammTube(
      seatCluster.clone().add(new T.Vector3(0, -0.012, 0.008)),
      headTubeTop.clone().add(new T.Vector3(0, -0.016, -0.008)),
      0.015, 0.020,
      0.019, 0.024
    ),
    // D-shaped aero seat tube
    kammTube(
      bottomBracket.clone().add(new T.Vector3(0, 0.015, -0.005)),
      seatCluster.clone().add(new T.Vector3(0, 0.010, -0.003)),
      0.017, 0.026,
      0.014, 0.022
    ),
    // Slim aero D-section seatpost rising smoothly to saddle clamp
    kammTube(
      seatCluster,
      seatpostTop,
      0.011, 0.018,
      0.010, 0.016
    ),
    // Sculpted aero head tube + headset fairing
    kammTube(
      headTubeBottom,
      headTubeTop.clone().add(new T.Vector3(0, 0.018, -0.005)),
      0.023, 0.029,
      0.021, 0.026
    ),
    // Integrated aero stem (110mm -6° wing profile)
    kammTube(
      headTubeTop.clone().add(new T.Vector3(0, 0.020, -0.006)),
      barClamp,
      0.017, 0.018,
      0.019, 0.016
    ),
    // Out-front aero GPS bike computer mount + head unit
    boxAt(0.012, 0.006, 0.064, 0, barClamp.y + 0.006, barClamp.z + 0.034, -0.08),
    boxAt(0.048, 0.012, 0.072, 0, barClamp.y + 0.012, barClamp.z + 0.068, -0.18)
  )

  // Left & Right dropped aero seatstays, asymmetric chainstays, and bladed aero fork legs
  for (const sign of [-1, 1]) {
    const rearDrop = new T.Vector3(sign * 0.068, rearAxle.y, rearAxle.z)
    const frontDrop = new T.Vector3(sign * 0.052, frontAxle.y, frontAxle.z)
    const stayTop = new T.Vector3(sign * 0.013, droppedSeatstayNode.y, droppedSeatstayNode.z)
    const csStart = new T.Vector3(sign * 0.034, bottomBracket.y - 0.006, bottomBracket.z - 0.015)
    const csMid = new T.Vector3(sign * 0.056, (bottomBracket.y + rearAxle.y) * 0.48, (bottomBracket.z + rearAxle.z) * 0.5)
    const forkShoulder = new T.Vector3(sign * 0.028, forkCrown.y - 0.014, forkCrown.z + 0.008)
    const forkMid = new T.Vector3(sign * 0.050, (forkCrown.y + frontAxle.y) * 0.52, (forkCrown.z + frontAxle.z) * 0.48)

    frameGeos.push(
      // Dropped ultra-slim aero seatstay
      kammTube(rearDrop, stayTop, 0.007, 0.011, 0.0065, 0.010),
      // Asymmetric deep box chainstay (2 segments to curve cleanly around tire & chainring!)
      kammTube(csStart, csMid, 0.010, 0.022, 0.009, 0.017),
      kammTube(csMid, rearDrop, 0.009, 0.017, 0.008, 0.012),
      // Wide-stance bladed aero front fork legs
      kammTube(forkCrown, forkShoulder, 0.014, 0.027, 0.011, 0.026),
      kammTube(forkShoulder, forkMid, 0.0085, 0.026, 0.0078, 0.023),
      kammTube(forkMid, frontDrop, 0.0078, 0.023, 0.0075, 0.015)
    )
  }

  // Flattened aero wing handlebar top section (bar tape starts past the aero flats!)
  frameGeos.push(
    kammTube(
      new T.Vector3(-0.145, barClamp.y, barClamp.z),
      new T.Vector3(0.145, barClamp.y, barClamp.z),
      0.014, 0.021,
      0.014, 0.021
    )
  )

  const frameMesh = new T.Mesh(mergeGeos(frameGeos), materials.carbonFrame)
  frameMesh.name = 'AeroCarbonFrame'
  frameMesh.castShadow = true
  frameMesh.receiveShadow = true
  group.add(frameMesh)

  // Tasteful minimalist olive-metallic accent stripes along inner down-tube & fork blades
  const accentGeos: T.BufferGeometry[] = [
    kammTube(
      bottomBracket.clone().lerp(headTubeBottom, 0.28).add(new T.Vector3(0, 0.024, 0.022)),
      bottomBracket.clone().lerp(headTubeBottom, 0.72).add(new T.Vector3(0, 0.024, 0.004)),
      0.0218, 0.005,
      0.0195, 0.005
    )
  ]
  group.add(new T.Mesh(mergeGeos(accentGeos), materials.carbonAccent))

  // =========================================================================
  // 2. COMPACT DROP HANDLEBARS (BAR TAPE), STI HOODS & BRAKE LEVERS
  // =========================================================================
  const tapeGeos: T.BufferGeometry[] = []
  const hoodGeos: T.BufferGeometry[] = []
  const leverGeos: T.BufferGeometry[] = []

  for (const sign of [-1, 1]) {
    const grip = hoodGrip(sign)
    // Compact ergonomic drop bar curve from wing shoulder -> ramp -> hook -> lower drop
    const barCurve = new T.CatmullRomCurve3([
      new T.Vector3(sign * 0.132, barClamp.y, barClamp.z),
      new T.Vector3(sign * 0.194, barClamp.y + 0.004, barClamp.z + 0.010),
      new T.Vector3(sign * 0.198, barClamp.y + 0.010, barClamp.z + 0.072),
      new T.Vector3(sign * 0.200, barClamp.y - 0.040, barClamp.z + 0.098),
      new T.Vector3(sign * 0.204, barClamp.y - 0.108, barClamp.z + 0.064),
      new T.Vector3(sign * 0.205, barClamp.y - 0.122, barClamp.z - 0.014)
    ])
    tapeGeos.push(new T.TubeGeometry(barCurve, 22, 0.0145, 9, false))

    // Ergonomic STI brake/shift hood body positioned right beneath `hoodGrip(sign)`!
    const hoodBody = new T.CatmullRomCurve3([
      new T.Vector3(sign * 0.198, barClamp.y + 0.010, barClamp.z + 0.068),
      new T.Vector3(grip.x, grip.y - 0.008, grip.z - 0.006),
      new T.Vector3(grip.x, grip.y + 0.024, grip.z + 0.032)
    ])
    hoodGeos.push(new T.TubeGeometry(hoodBody, 10, 0.019, 8, false))
    // Sculpted top pommel of STI hood
    const pommel = new T.SphereGeometry(0.020, 10, 8)
    pommel.scale(0.88, 1.15, 1.05)
    pommel.translate(grip.x, grip.y + 0.026, grip.z + 0.034)
    hoodGeos.push(pommel)

    // Sleek curved carbon brake blade + shift paddle hanging cleanly below the STI hood
    const leverCurve = new T.CatmullRomCurve3([
      new T.Vector3(grip.x, grip.y + 0.006, grip.z + 0.036),
      new T.Vector3(grip.x + sign * 0.004, grip.y - 0.056, grip.z + 0.044),
      new T.Vector3(grip.x + sign * 0.008, grip.y - 0.118, grip.z + 0.024)
    ])
    leverGeos.push(new T.TubeGeometry(leverCurve, 10, 0.0055, 6, false))
  }

  const tapeMesh = new T.Mesh(mergeGeos(tapeGeos), materials.barTape)
  tapeMesh.castShadow = true
  group.add(tapeMesh)
  const hoodMesh = new T.Mesh(mergeGeos(hoodGeos), materials.hoodRubber)
  hoodMesh.castShadow = true
  group.add(hoodMesh)
  group.add(new T.Mesh(mergeGeos(leverGeos), materials.alloyDark))

  // =========================================================================
  // 3. PRO RACING SADDLE (sculpted narrow profile + carbon shell + twin rails)
  // =========================================================================
  const saddleShape = new T.Shape()
  saddleShape.moveTo(0, -0.132) // rear tail center
  saddleShape.bezierCurveTo(0.058, -0.130, 0.072, -0.095, 0.068, -0.052)
  saddleShape.bezierCurveTo(0.060, -0.012, 0.024, 0.024, 0.020, 0.090)
  saddleShape.quadraticCurveTo(0.016, 0.132, 0, 0.134) // sleek narrow nose
  saddleShape.quadraticCurveTo(-0.016, 0.132, -0.020, 0.090)
  saddleShape.bezierCurveTo(-0.024, 0.024, -0.060, -0.012, -0.068, -0.052)
  saddleShape.bezierCurveTo(-0.072, -0.095, -0.058, -0.130, 0, -0.132)
  const saddleGeo = new T.ExtrudeGeometry(saddleShape, {
    depth: 0.014,
    bevelEnabled: true,
    bevelThickness: 0.006,
    bevelSize: 0.005,
    bevelSegments: 3
  })
  saddleGeo.rotateX(Math.PI / 2)
  saddleGeo.translate(saddleTop.x, saddleTop.y + 0.004, saddleTop.z + 0.012)
  const saddleMesh = new T.Mesh(saddleGeo, materials.saddleTop)
  saddleMesh.castShadow = true
  group.add(saddleMesh)

  // Twin metallic saddle rails + seatpost clamp head
  const railGeos: T.BufferGeometry[] = []
  for (const sign of [-1, 1]) {
    const railCurve = new T.CatmullRomCurve3([
      new T.Vector3(sign * 0.022, saddleTop.y - 0.010, saddleTop.z - 0.088),
      new T.Vector3(sign * 0.022, saddleTop.y - 0.030, saddleTop.z - 0.036),
      new T.Vector3(sign * 0.022, saddleTop.y - 0.030, saddleTop.z + 0.038),
      new T.Vector3(sign * 0.010, saddleTop.y - 0.010, saddleTop.z + 0.096)
    ])
    railGeos.push(new T.TubeGeometry(railCurve, 12, 0.0038, 6, false))
  }
  group.add(new T.Mesh(mergeGeos(railGeos), materials.steelBright))

  // =========================================================================
  // 4. DUAL AERO BIDONS (WATER BOTTLES) & SLIM CARBON CAGES
  // =========================================================================
  const buildBottleAndCage = (base: T.Vector3, topDir: T.Vector3) => {
    const holder = new T.Group()
    holder.position.copy(base)
    holder.quaternion.setFromUnitVectors(new T.Vector3(0, 1, 0), topDir.clone().normalize())

    // Sculpted pro cycling bidon (lathed ergonomic grip waist + cap + spout)
    const bodyPts = [
      new T.Vector2(0.001, 0.002),
      new T.Vector2(0.034, 0.004),
      new T.Vector2(0.036, 0.040),
      new T.Vector2(0.035, 0.112),
      new T.Vector2(0.031, 0.136), // ergonomic squeeze-grip neck indent!
      new T.Vector2(0.035, 0.156),
      new T.Vector2(0.032, 0.168)
    ]
    const bodyMesh = new T.Mesh(new T.LatheGeometry(bodyPts, 18), materials.bottleBody)
    bodyMesh.castShadow = true
    holder.add(bodyMesh)

    const capPts = [
      new T.Vector2(0.034, 0.167),
      new T.Vector2(0.034, 0.184),
      new T.Vector2(0.022, 0.194),
      new T.Vector2(0.010, 0.196),
      new T.Vector2(0.010, 0.214),
      new T.Vector2(0.001, 0.215)
    ]
    holder.add(new T.Mesh(new T.LatheGeometry(capPts, 14), materials.bottleCap))

    // Slim carbon bottle cage cradle
    const cageRing = new T.TorusGeometry(0.038, 0.0032, 6, 18)
    cageRing.rotateX(Math.PI / 2)
    cageRing.translate(0, 0.095, 0)
    const cageBase = new T.BoxGeometry(0.020, 0.140, 0.008)
    cageBase.translate(0, 0.070, -0.038)
    holder.add(new T.Mesh(mergeGeos([cageRing, cageBase]), materials.alloyDark))
    group.add(holder)
  }

  // Down-tube bottle
  const dtDir = headTubeBottom.clone().sub(bottomBracket).normalize()
  const dtPerp = new T.Vector3(0, dtDir.z, -dtDir.y).normalize() // up-rear perpendicular into main triangle
  buildBottleAndCage(
    bottomBracket.clone().lerp(headTubeBottom, 0.25).addScaledVector(dtPerp, 0.056),
    dtDir
  )
  // Seat-tube bottle
  const stDir = seatCluster.clone().sub(bottomBracket).normalize()
  const stPerp = new T.Vector3(0, -stDir.z, stDir.y).normalize() // forward into main triangle
  buildBottleAndCage(
    bottomBracket.clone().lerp(seatCluster, 0.24).addScaledVector(stPerp, 0.056),
    stDir
  )

  // =========================================================================
  // 5. HYDRAULIC DISC CALIPERS (+X) + FRONT & REAR DERAILLEURS (-X)
  // =========================================================================
  const detailDarkGeos: T.BufferGeometry[] = [
    // Front flat-mount disc caliper (+X behind left fork blade)
    boxAt(0.026, 0.052, 0.036, 0.044, frontAxle.y + 0.058, frontAxle.z - 0.054, 0.35),
    // Rear flat-mount disc caliper (+X above left chainstay)
    boxAt(0.026, 0.036, 0.052, 0.048, rearAxle.y + 0.044, rearAxle.z + 0.054, -0.20),
    // Front derailleur mounted cleanly above 52T chainring on seat tube (-X)
    boxAt(0.022, 0.052, 0.068, -0.052, bottomBracket.y + 0.134, bottomBracket.z - 0.034, 0.25),
    // Rear derailleur hanger + articulated parallelogram + pulley cage (-X)
    boxAt(0.022, 0.042, 0.036, -0.066, rearAxle.y - 0.034, rearAxle.z - 0.008, 0.18),
    boxAt(0.018, 0.072, 0.022, -0.056, rearAxle.y - 0.088, rearAxle.z + 0.012, -0.28)
  ]
  // Upper & lower 12T derailleur jockey pulleys
  for (const [py, pz] of [[rearAxle.y - 0.062, rearAxle.z + 0.004], [rearAxle.y - 0.118, rearAxle.z + 0.020]] as const) {
    const pulley = new T.CylinderGeometry(0.015, 0.015, 0.006, 14)
    pulley.rotateZ(Math.PI / 2)
    pulley.translate(-0.056, py, pz)
    detailDarkGeos.push(pulley)
  }
  group.add(new T.Mesh(mergeGeos(detailDarkGeos), materials.alloyDark))

  // Visible drive-side metallic chain spans
  group.add(buildChainMesh(materials))

  // =========================================================================
  // 6. WHEELS (FrontWheel, RearWheel) & CRANKSET (Crank, 52/36T, 4-arm spider, pedals)
  // =========================================================================
  const frontWheel = buildWheel(false, materials)
  const rearWheel = buildWheel(true, materials)
  group.add(frontWheel, rearWheel)

  const crank = new T.Group()
  crank.name = 'Crank'
  crank.position.copy(bottomBracket)
  group.add(crank)

  // 52T outer & 36T inner chainrings + sculpted 4-arm asymmetric spider on drive side (-X!)
  const driveX = -0.055
  const crankDarkGeos: T.BufferGeometry[] = []
  const crankBrightGeos: T.BufferGeometry[] = []

  // 52T sculpted aero outer chainring (hollow-forged web + bright machined tooth ring)
  const ring52Web = new T.RingGeometry(0.072, 0.102, 36)
  ring52Web.rotateY(-Math.PI / 2)
  ring52Web.translate(driveX - 0.002, 0, 0)
  crankDarkGeos.push(ring52Web)
  const ring52Back = new T.RingGeometry(0.072, 0.102, 36)
  ring52Back.rotateY(Math.PI / 2)
  ring52Back.translate(driveX + 0.002, 0, 0)
  crankDarkGeos.push(ring52Back)
  const ring52 = new T.TorusGeometry(0.099, 0.0075, 8, 36)
  ring52.rotateY(Math.PI / 2)
  ring52.translate(driveX, 0, 0)
  crankDarkGeos.push(ring52)

  const teeth52 = new T.TorusGeometry(0.1055, 0.0032, 6, 48)
  teeth52.rotateY(Math.PI / 2)
  teeth52.translate(driveX, 0, 0)
  crankBrightGeos.push(teeth52)

  // 36T inner chainring
  const ring36 = new T.TorusGeometry(0.070, 0.0055, 6, 28)
  ring36.rotateY(Math.PI / 2)
  ring36.translate(driveX + 0.008, 0, 0)
  crankBrightGeos.push(ring36)

  // 4-arm asymmetric sculpted spider connecting BB spindle to 52T chainring
  for (const ang of [0.35, 1.92, 3.48, 5.05]) {
    crankDarkGeos.push(
      cylBetween(
        new T.Vector3(driveX - 0.005, 0, 0),
        new T.Vector3(driveX, Math.cos(ang) * 0.095, Math.sin(ang) * 0.095),
        0.015,
        0.010,
        8
      )
    )
  }

  // Sculpted tapered aero crank arms (Left sign=+1 goes UP to +pedalRadius; Right sign=-1 goes DOWN to -pedalRadius)
  for (const sign of [-1, 1]) {
    const armX0 = sign * 0.060
    const armX1 = sign * 0.072
    const endY = sign * pedalRadius
    crankDarkGeos.push(
      kammTube(
        new T.Vector3(armX0, 0, 0),
        new T.Vector3(armX1, endY, 0),
        0.008, 0.020,
        0.007, 0.013,
        10, 3, 0.2
      )
    )
    // Steel pedal spindle from crank arm tip out to cleat center (`pedalHalfWidth`)
    crankBrightGeos.push(
      cylBetween(
        new T.Vector3(armX1, endY, 0),
        new T.Vector3(sign * (pedalHalfWidth + 0.018), endY, 0),
        0.0055,
        0.0055,
        8
      )
    )
  }

  const crankDarkMesh = new T.Mesh(mergeGeos(crankDarkGeos), materials.alloyDark)
  crankDarkMesh.castShadow = true
  crank.add(crankDarkMesh)
  crank.add(new T.Mesh(mergeGeos(crankBrightGeos), materials.steelBright))

  // Clipless SPD-SL road pedals (positioned & pitched every frame to kiss the shoe cleat cleanly!)
  const makePedal = (name: string): T.Group => {
    const p = new T.Group()
    p.name = name
    const body = new T.Mesh(
      mergeGeos([
        boxAt(0.058, 0.010, 0.078, 0, 0, 0.006),
        boxAt(0.036, 0.012, 0.026, 0, 0.001, -0.036)
      ]),
      materials.alloyDark
    )
    body.castShadow = true
    p.add(body)
    group.add(p)
    return p
  }
  const pedalL = makePedal('PedalL')
  const pedalR = makePedal('PedalR')

  return { group, frontWheel, rearWheel, crank, pedalL, pedalR }
}
