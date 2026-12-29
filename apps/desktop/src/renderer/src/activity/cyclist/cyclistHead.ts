import * as T from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import type { RiderHairStyle } from './cyclistBodyProfile'
import type { CyclistMaterials } from './cyclistTextures'

function normalizeGeoForBatch(src: T.BufferGeometry): T.BufferGeometry {
  const g = src.index ? src.toNonIndexed() : src.clone()
  if (!g.getAttribute('normal')) g.computeVertexNormals()
  const pos = g.getAttribute('position')
  if (!g.getAttribute('uv')) {
    g.setAttribute('uv', new T.Float32BufferAttribute(new Float32Array(pos.count * 2), 2))
  }
  for (const attr of Object.keys(g.attributes)) {
    if (attr !== 'position' && attr !== 'normal' && attr !== 'uv' && attr !== 'color') {
      g.deleteAttribute(attr)
    }
  }
  return g
}

function mergeBakedGeos(list: T.BufferGeometry[]): T.BufferGeometry {
  const normalized = list.map(normalizeGeoForBatch)
  list.forEach(g => g.dispose())
  const merged = mergeGeometries(normalized, false)
  normalized.forEach(g => g.dispose())
  if (!merged) throw new Error('Failed to merge sculpted head/gear geometries')
  merged.computeBoundingSphere()
  return merged
}

function createLoftGeometry(
  rings: readonly { pts: T.Vector3[]; v: number }[],
  closedLoop = true
): T.BufferGeometry {
  const positions: number[] = []
  const uvs: number[] = []
  const indices: number[] = []
  const segs = rings[0].pts.length

  for (let i = 0; i < rings.length; i++) {
    const r = rings[i]
    for (let j = 0; j <= segs; j++) {
      const pt = r.pts[j % segs]
      positions.push(pt.x, pt.y, pt.z)
      uvs.push(j / segs, r.v)
    }
  }
  const stride = segs + 1
  const limit = closedLoop ? segs : segs - 1
  for (let i = 0; i < rings.length - 1; i++) {
    for (let j = 0; j < limit; j++) {
      const a = i * stride + j
      const b = a + 1
      const c = (i + 1) * stride + j + 1
      const d = (i + 1) * stride + j
      indices.push(a, b, c, a, c, d)
    }
  }
  const g = new T.BufferGeometry()
  g.setAttribute('position', new T.Float32BufferAttribute(positions, 3))
  g.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2))
  g.setIndex(indices)
  g.computeVertexNormals()
  return g
}

function addMesh(
  parent: T.Object3D,
  geometry: T.BufferGeometry,
  material: T.Material,
  castShadow = true
): T.Mesh {
  const m = new T.Mesh(geometry, material)
  m.castShadow = castShadow
  m.receiveShadow = true
  parent.add(m)
  return m
}

function makeTube(
  points: T.Vector3[],
  radius: number,
  tubularSegments = 14,
  radialSegments = 6
): T.TubeGeometry {
  return new T.TubeGeometry(new T.CatmullRomCurve3(points), tubularSegments, radius, radialSegments, false)
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)))
  return t * t * (3 - 2 * t)
}

/**
 * 1. Sculpted Anatomical Human Head (56 radial x 24 vertical stations in Head bone space).
 * Origin = Head bone (0, 1.412, 0.214) at upper throat / atlanto-occipital joint.
 * Features crisp overhanging jawline & chin, sculpted lips, projecting 3D nose bridge & tip,
 * zygomatic cheekbones, recessed orbital sockets, brow ridge, and rounded occiput.
 */
function buildSculptedHead(parent: T.Object3D, materials: CyclistMaterials): void {
  const NR = 56

  type HeadStation = {
    y: number
    zCenter: number
    rx: number
    rzFront: number
    rzBack: number
    v: number
    chinSharp: number
    jawWidth: number
    cheekBone: number
    lipBump: number
    noseBridge: number
    noseTip: number
    eyeSocket: number
    browRidge: number
  }

  // Exact v coordinates aligned 1:1 with head_diff.webp / head_nor.webp!
  const stations: HeadStation[] = [
    // Closed base tucked tightly inside slender neck -> slopes naturally down into softly rounded chin!
    { y: -0.010, zCenter: 0.002, rx: 0.006, rzFront: 0.006, rzBack: 0.006, v: 0.00, chinSharp: 0, jawWidth: 0, cheekBone: 0, lipBump: 0, noseBridge: 0, noseTip: 0, eyeSocket: 0, browRidge: 0 },
    { y: -0.012, zCenter: 0.008, rx: 0.043, rzFront: 0.046, rzBack: 0.040, v: 0.06, chinSharp: 0.40, jawWidth: 0.15, cheekBone: 0, lipBump: 0, noseBridge: 0, noseTip: 0, eyeSocket: 0, browRidge: 0 },
    // Curved submental throat-to-jaw transition (sloping down diagonally from jaw angle to chin, NEVER a 90° flat shelf!)
    { y: -0.012, zCenter: 0.014, rx: 0.052, rzFront: 0.066, rzBack: 0.052, v: 0.13, chinSharp: 0.78, jawWidth: 0.65, cheekBone: 0, lipBump: 0, noseBridge: 0, noseTip: 0, eyeSocket: 0, browRidge: 0 },
    // Softly rounded athletic chin & angled mandibular border
    { y: -0.006, zCenter: 0.015, rx: 0.058, rzFront: 0.075, rzBack: 0.062, v: 0.19, chinSharp: 0.92, jawWidth: 0.95, cheekBone: 0, lipBump: 0, noseBridge: 0, noseTip: 0, eyeSocket: 0, browRidge: 0 },
    // Labiomental chin dip below lower lip
    { y: 0.003, zCenter: 0.014, rx: 0.063, rzFront: 0.076, rzBack: 0.070, v: 0.25, chinSharp: 0.58, jawWidth: 0.85, cheekBone: 0, lipBump: -0.35, noseBridge: 0, noseTip: 0, eyeSocket: 0, browRidge: 0 },
    // Lower lip fullness
    { y: 0.011, zCenter: 0.013, rx: 0.067, rzFront: 0.079, rzBack: 0.077, v: 0.285, chinSharp: 0.30, jawWidth: 0.60, cheekBone: 0.12, lipBump: 0.95, noseBridge: 0, noseTip: 0, eyeSocket: 0, browRidge: 0 },
    // Mouth parting line
    { y: 0.017, zCenter: 0.012, rx: 0.069, rzFront: 0.079, rzBack: 0.081, v: 0.300, chinSharp: 0.20, jawWidth: 0.45, cheekBone: 0.20, lipBump: -0.25, noseBridge: 0, noseTip: 0, eyeSocket: 0, browRidge: 0 },
    // Upper lip bow
    { y: 0.023, zCenter: 0.011, rx: 0.070, rzFront: 0.081, rzBack: 0.085, v: 0.318, chinSharp: 0.12, jawWidth: 0.30, cheekBone: 0.30, lipBump: 0.85, noseBridge: 0, noseTip: 0, eyeSocket: 0, browRidge: 0 },
    // Philtrum & under-nose septum base
    { y: 0.032, zCenter: 0.009, rx: 0.072, rzFront: 0.083, rzBack: 0.089, v: 0.365, chinSharp: 0.05, jawWidth: 0.12, cheekBone: 0.48, lipBump: 0, noseBridge: 0.12, noseTip: 0.20, eyeSocket: 0, browRidge: 0 },
    // Nose base / alar wings
    { y: 0.040, zCenter: 0.007, rx: 0.074, rzFront: 0.086, rzBack: 0.092, v: 0.405, chinSharp: 0, jawWidth: 0, cheekBone: 0.74, lipBump: 0, noseBridge: 0.38, noseTip: 0.84, eyeSocket: 0, browRidge: 0 },
    // Projecting 3D nose tip & sculpted cheekbones!
    { y: 0.048, zCenter: 0.005, rx: 0.075, rzFront: 0.089, rzBack: 0.095, v: 0.445, chinSharp: 0, jawWidth: 0, cheekBone: 1.00, lipBump: 0, noseBridge: 0.68, noseTip: 1.00, eyeSocket: 0, browRidge: 0 },
    // Mid nasal bridge & upper zygomatic cheek sweep
    { y: 0.059, zCenter: 0.003, rx: 0.075, rzFront: 0.090, rzBack: 0.097, v: 0.495, chinSharp: 0, jawWidth: 0, cheekBone: 0.78, lipBump: 0, noseBridge: 0.95, noseTip: 0.35, eyeSocket: 0.35, browRidge: 0 },
    // Upper nasal bridge (sunglasses rest squarely here!) & orbital eye sockets
    { y: 0.070, zCenter: 0.001, rx: 0.074, rzFront: 0.091, rzBack: 0.098, v: 0.555, chinSharp: 0, jawWidth: 0, cheekBone: 0.25, lipBump: 0, noseBridge: 0.80, noseTip: 0, eyeSocket: 1.00, browRidge: 0.20 },
    // Crisp supraorbital brow ridge & temple plane
    { y: 0.084, zCenter: -0.001, rx: 0.074, rzFront: 0.093, rzBack: 0.099, v: 0.618, chinSharp: 0, jawWidth: 0, cheekBone: 0, lipBump: 0, noseBridge: 0.20, noseTip: 0, eyeSocket: 0.15, browRidge: 1.00 },
    // Forehead & parietal cranium (tucked cleanly with 15mm clearance inside aero helmet — zero crown poke-through!)
    { y: 0.100, zCenter: -0.003, rx: 0.074, rzFront: 0.091, rzBack: 0.097, v: 0.700, chinSharp: 0, jawWidth: 0, cheekBone: 0, lipBump: 0, noseBridge: 0, noseTip: 0, eyeSocket: 0, browRidge: 0.25 },
    { y: 0.118, zCenter: -0.005, rx: 0.070, rzFront: 0.083, rzBack: 0.090, v: 0.790, chinSharp: 0, jawWidth: 0, cheekBone: 0, lipBump: 0, noseBridge: 0, noseTip: 0, eyeSocket: 0, browRidge: 0 },
    { y: 0.135, zCenter: -0.007, rx: 0.060, rzFront: 0.070, rzBack: 0.077, v: 0.875, chinSharp: 0, jawWidth: 0, cheekBone: 0, lipBump: 0, noseBridge: 0, noseTip: 0, eyeSocket: 0, browRidge: 0 },
    { y: 0.149, zCenter: -0.008, rx: 0.040, rzFront: 0.046, rzBack: 0.052, v: 0.945, chinSharp: 0, jawWidth: 0, cheekBone: 0, lipBump: 0, noseBridge: 0, noseTip: 0, eyeSocket: 0, browRidge: 0 },
    { y: 0.156, zCenter: -0.008, rx: 0.005, rzFront: 0.005, rzBack: 0.005, v: 1.000, chinSharp: 0, jawWidth: 0, cheekBone: 0, lipBump: 0, noseBridge: 0, noseTip: 0, eyeSocket: 0, browRidge: 0 }
  ]

  const rings = stations.map(st => {
    const pts: T.Vector3[] = []
    for (let j = 0; j < NR; j++) {
      // j=0 rear (-Z, u=0), j=NR/4 right (-X, u=0.25), j=NR/2 front (+Z, u=0.50), j=3NR/4 left (+X, u=0.75)
      const a = (j / NR) * Math.PI * 2
      const sX = -Math.sin(a) // +1 left (+X), -1 right (-X)
      const cZ = -Math.cos(a) // +1 front (+Z), -1 rear (-Z)
      const frontF = Math.max(0, cZ)
      const absX = Math.abs(sX)

      let rx = st.rx
      let rz = cZ >= 0 ? st.rzFront : st.rzBack

      // Taper front jaw smoothly into a chiseled athletic chin (eliminating potato/round-ball chin!)
      if (st.chinSharp > 0 && frontF > 0) {
        const sideTaper = Math.pow(absX, 1.15) * frontF
        rx *= 1 - 0.18 * st.chinSharp * sideTaper
        const chinPad = Math.exp(-Math.pow(sX / 0.24, 2)) * frontF
        rz += 0.009 * st.chinSharp * chinPad
      }

      // Crisp mandibular gonial jaw angle beneath the ears (gives an athletic chiseled profile!)
      if (st.jawWidth > 0) {
        const gonial = Math.exp(-Math.pow((absX - 0.88) / 0.22, 2)) * Math.exp(-Math.pow((cZ - 0.12) / 0.45, 2))
        rx += 0.0055 * st.jawWidth * gonial
      }

      // Zygomatic cheekbones & subtle lower-cheek hollow
      if (st.cheekBone > 0 && frontF > 0.1) {
        const zygoma = Math.exp(-Math.pow((absX - 0.68) / 0.24, 2)) * Math.exp(-Math.pow((cZ - 0.64) / 0.34, 2))
        rx += 0.0045 * st.cheekBone * zygoma
        rz += 0.0035 * st.cheekBone * zygoma
      }

      // Sculpted athletic lips & labiomental groove
      if (st.lipBump !== 0 && frontF > 0.65) {
        const lipArch = Math.exp(-Math.pow(sX / 0.22, 2)) * Math.pow(frontF, 2)
        rz += 0.0048 * st.lipBump * lipArch
      }

      // Crisp projecting 3D anatomical nose bridge & tip (+19mm forward of cheek plane!)
      if ((st.noseBridge > 0 || st.noseTip > 0) && frontF > 0.72) {
        const bridgeRidge = Math.exp(-Math.pow(sX / 0.115, 2)) * Math.pow(frontF, 3)
        const alarWings = Math.exp(-Math.pow((absX - 0.15) / 0.08, 2)) * Math.pow(frontF, 3)
        rz += 0.011 * st.noseBridge * bridgeRidge
        rz += 0.0125 * st.noseTip * bridgeRidge + 0.0045 * st.noseTip * alarWings
      }

      // Recessed orbital eye sockets beneath the brow
      if (st.eyeSocket > 0 && frontF > 0.55) {
        const orbit = Math.exp(-Math.pow((absX - 0.36) / 0.19, 2)) * Math.pow(frontF, 2)
        rz -= 0.0065 * st.eyeSocket * orbit
      }

      // Crisp supraorbital brow ridge framing top of sunglasses
      if (st.browRidge > 0 && frontF > 0.50) {
        const brow = Math.exp(-Math.pow(sX / 0.62, 2)) * Math.pow(frontF, 2)
        rz += 0.0048 * st.browRidge * brow
      }

      // Organic diagonal mandibular slope: sweeps smoothly DOWNWARD from ear/gonial angle to a rounded chin!
      const jawWeight = Math.max(0, 1 - st.v / 0.30)
      const chinDrop = -0.015 * Math.pow(Math.max(0, cZ), 1.35) * jawWeight
      const rearRise = 0.020 * Math.max(0, -cZ) * jawWeight
      const yLift = chinDrop + rearRise

      pts.push(new T.Vector3(sX * rx, st.y + yLift, st.zCenter + cZ * rz))
    }
    return { pts, v: st.v }
  })

  // The authored head has denser front columns than this temporary loft.
  // Match its nose/mouth spacing and keep the crown out of the neck atlas.
  const head = createLoftGeometry(rings)
  const uv = head.getAttribute('uv')
  for (let i = 0; i < uv.count; ++i) {
    const dx = uv.getX(i) - .5
    const v = uv.getY(i)
    const weight = (1 - T.MathUtils.smoothstep(Math.abs(dx), .05, .2)) * (1 - T.MathUtils.smoothstep(v, .43, .59))
    uv.setXY(i, .5 + dx * (1 + .75 * weight), Math.min(v, .68))
  }
  const headMesh = addMesh(parent, head, materials.headSkin)
  headMesh.name = 'SculptedHead'
}

/**
 * 2. Sculpted Anatomical Ears (outer helix rim + recessed concha + lobe, tucked snugly against head).
 */
function buildAnatomicalEars(parent: T.Object3D, materials: CyclistMaterials): void {
  for (const sign of [-1, 1]) {
    const ear = new T.Group()
    ear.position.set(sign * 0.072, 0.044, -0.006)
    ear.rotation.set(-0.08, sign * 0.34, -sign * 0.08)
    parent.add(ear)

    // Back ear bowl / concha shell (tucked cleanly into head side)
    const bowl = addMesh(ear, new T.SphereGeometry(1, 10, 8), materials.skin, false)
    bowl.scale.set(0.007, 0.025, 0.014)
    bowl.position.set(sign * 0.002, 0, -0.002)

    // Sculpted C-shaped outer helix rim wrapping from temple root -> upper pinna -> earlobe
    const helix = makeTube(
      [
        new T.Vector3(sign * 0.002, 0.014, 0.009),
        new T.Vector3(sign * 0.006, 0.024, 0.003),
        new T.Vector3(sign * 0.008, 0.021, -0.009),
        new T.Vector3(sign * 0.008, 0.004, -0.014),
        new T.Vector3(sign * 0.006, -0.014, -0.010),
        new T.Vector3(sign * 0.003, -0.023, -0.002),
        new T.Vector3(sign * 0.001, -0.016, 0.005)
      ],
      0.0044,
      14,
      6
    )
    addMesh(ear, helix, materials.skin, false)

    // Subtle tragus flap in front of ear canal
    const tragus = addMesh(ear, new T.SphereGeometry(0.0042, 6, 5), materials.skin, false)
    tragus.position.set(sign * 0.004, -0.004, 0.008)
  }
}

/**
 * 3. Sculpted 3D Short Athletic Hair Cap (clean tapered sideburns, arched over-ear line,
 * and smooth curved nape hairline hugging the occiput underneath the helmet retention cradle!).
 */
function buildShortHairCap(parent: T.Object3D, materials: CyclistMaterials): void {
  const NR = 48
  const RINGS = 10

  // Smooth organic hairline bottom edge y(angle) around the skull:
  // Clean tapered sideburns visible right in front of ears + curved arch over ears + tapered nape!
  const hairlineY = (sX: number, cZ: number): number => {
    const absX = Math.abs(sX)
    if (cZ > 0.55) {
      return 0.092 + 0.008 * smoothstep(0.55, 0.92, cZ)
    }
    // Crisp athletic tapered sideburns sweeping down in front of the ear under the sunglass temple!
    const sideburn = Math.exp(-Math.pow((cZ - 0.18) / 0.17, 2)) * smoothstep(0.60, 0.88, absX)
    // Clean arch hugging right above top of ear
    const overEar = Math.exp(-Math.pow((cZ + 0.12) / 0.14, 2)) * smoothstep(0.68, 0.90, absX)
    // Natural tapered hair descending cleanly behind ears and across the nape under retention cradle
    const rearFactor = smoothstep(-0.08, -0.68, cZ)
    const baseEdge = T.MathUtils.lerp(0.082, 0.012, rearFactor)
    const behindEarDrop = Math.exp(-Math.pow((cZ + 0.42) / 0.22, 2)) * smoothstep(0.55, 0.85, absX) * 0.012
    const napeCorners = rearFactor * Math.pow(absX, 2.0) * 0.014
    return baseEdge + napeCorners + overEar * 0.018 - sideburn * 0.044 - behindEarDrop
  }

  // Approximate cranium envelope at any y so hair hugs snugly with clean sideburns & zero crown poke-through
  const skullRadii = (y: number): { rx: number; rzF: number; rzB: number; zC: number } => {
    const t = Math.min(1, Math.max(0, (y - 0.015) / 0.144))
    const dome = Math.sqrt(Math.max(0.02, 1 - Math.pow(Math.max(0, (t - 0.44) / 0.58), 2)))
    const lowTaper = 0.86 + 0.14 * smoothstep(0.0, 0.30, t)
    return {
      rx: 0.0755 * dome * lowTaper,
      rzF: 0.091 * dome * lowTaper,
      rzB: 0.098 * dome * (0.82 + 0.18 * smoothstep(0.0, 0.28, t)),
      zC: T.MathUtils.lerp(0.008, -0.008, t)
    }
  }

  const rings: { pts: T.Vector3[]; v: number }[] = []
  for (let i = 0; i <= RINGS; i++) {
    const f = i / RINGS // 0 = tapered hairline edge -> 1 = top of crown safely inside helmet
    const pts: T.Vector3[] = []
    const thickness = f === 0 ? 0.0012 : 0.0046 * Math.sin(Math.pow(f, 0.55) * Math.PI * 0.85) + 0.0014

    for (let j = 0; j < NR; j++) {
      const a = (j / NR) * Math.PI * 2
      const sX = -Math.sin(a)
      const cZ = -Math.cos(a)
      const yBot = hairlineY(sX, cZ)
      const y = T.MathUtils.lerp(yBot, 0.159, Math.pow(f, 0.88))
      const env = skullRadii(y)
      const crownPinch = i === RINGS ? 0.05 : 1.0
      // Subtle extra lateral clearance at temples/sideburns so clean tapered sideburns show in front of ears
      const sideburnBoost = Math.exp(-Math.pow((cZ - 0.18) / 0.18, 2)) * smoothstep(0.65, 0.90, Math.abs(sX)) * 0.0022
      const rx = (env.rx + thickness + sideburnBoost) * crownPinch
      const rz = ((cZ >= 0 ? env.rzF : env.rzB) + thickness) * crownPinch
      pts.push(new T.Vector3(sX * rx, y, env.zC + cZ * rz))
    }
    rings.push({ pts, v: f })
  }

  const hairMesh = addMesh(parent, createLoftGeometry(rings), materials.hair)
  hairMesh.name = 'SculptedHairCap'
}

/**
 * 3b. Sculpted Female Flowing Ponytail / Braided Hair emerging cleanly through the rear helmet port
 * (between occipital retention cradle at y=0.032 and helmet rear diffuser arch at y=0.082, z=-0.102).
 * Zero penetration with helmet shell or neck; sweeps backward/downward cleanly in cycling posture.
 */
function buildFemaleHairTailGeometry(hairStyle: Exclude<RiderHairStyle, 'short'>): T.BufferGeometry {
  const isBraid = hairStyle === 'braid-dark'
  const isBrownLow = hairStyle === 'ponytail-brown'

  // Control spine in Head bone local coords (+Y up, +Z forward, -Z backward over nape/upper back)
  const curvePts = isBraid
    ? [
        new T.Vector3(0.0, 0.052, -0.098),
        new T.Vector3(0.0, 0.044, -0.128),
        new T.Vector3(0.002, 0.012, -0.162),
        new T.Vector3(0.003, -0.036, -0.194),
        new T.Vector3(0.001, -0.092, -0.220),
        new T.Vector3(0.0, -0.146, -0.238)
      ]
    : isBrownLow
      ? [
          new T.Vector3(0.0, 0.047, -0.098),
          new T.Vector3(0.0, 0.036, -0.128),
          new T.Vector3(-0.004, 0.002, -0.164),
          new T.Vector3(-0.007, -0.044, -0.196),
          new T.Vector3(-0.003, -0.092, -0.218),
          new T.Vector3(0.0, -0.124, -0.228)
        ]
      : [
          new T.Vector3(0.0, 0.055, -0.098),
          new T.Vector3(0.0, 0.047, -0.130),
          new T.Vector3(0.004, 0.016, -0.166),
          new T.Vector3(0.007, -0.030, -0.200),
          new T.Vector3(0.004, -0.082, -0.225),
          new T.Vector3(0.002, -0.120, -0.238)
        ]

  const curve = new T.CatmullRomCurve3(curvePts)
  const STATIONS = isBraid ? 22 : 16
  const NS = 12
  const rings: { pts: T.Vector3[]; v: number }[] = []

  for (let i = 0; i <= STATIONS; i++) {
    const t = i / STATIONS
    const center = curve.getPoint(t)
    const tangent = curve.getTangent(t).normalize()
    const right = new T.Vector3(1, 0, 0)
    const upNorm = new T.Vector3().crossVectors(tangent, right).normalize()
    const side = new T.Vector3().crossVectors(upNorm, tangent).normalize()

    let rx: number
    let ry: number
    let lateralShift = 0

    if (isBraid) {
      // Structured alternating plait lobes along the braid + tied narrow tassel at t > 0.86
      const baseW = t < 0.08
        ? T.MathUtils.lerp(0.013, 0.017, t / 0.08)
        : t < 0.84
          ? T.MathUtils.lerp(0.018, 0.012, (t - 0.08) / 0.76)
          : T.MathUtils.lerp(0.011, 0.0025, (t - 0.84) / 0.16)
      const plait = t > 0.08 && t < 0.84 ? Math.sin((t - 0.08) * Math.PI * 11) : 0
      const tiePinch = Math.exp(-Math.pow((t - 0.84) / 0.035, 2)) * 0.42
      rx = baseW * (1.08 + 0.16 * Math.abs(plait)) * (1 - tiePinch)
      ry = baseW * (0.86 + 0.12 * Math.cos((t - 0.08) * Math.PI * 11)) * (1 - tiePinch)
      lateralShift = 0.0038 * plait
    } else {
      // Streamlined athletic ponytail: tight gathered root -> soft fuller body -> sleek tapered tip
      const fullness = isBrownLow ? 1.12 : 1.0
      const rootPinch = T.MathUtils.lerp(0.013, 0.024 * fullness, smoothstep(0.0, 0.24, t))
      const taper = 1.0 - Math.pow(Math.max(0, (t - 0.28) / 0.72), 1.35)
      const r = Math.max(0.0025, rootPinch * taper)
      rx = r * 1.12
      ry = r * 0.84
      lateralShift = Math.sin(t * Math.PI * 1.4) * (isBrownLow ? -0.003 : 0.003)
    }

    const pts: T.Vector3[] = []
    for (let j = 0; j < NS; j++) {
      const a = (j / NS) * Math.PI * 2
      const sx = Math.cos(a)
      const sy = Math.sin(a)
      // Subtle strand fluting around ponytail circumference for realistic hair light catch
      const flute = 1.0 + 0.06 * Math.cos(a * 4 + t * 5)
      const pt = center
        .clone()
        .addScaledVector(side, lateralShift + sx * rx * flute)
        .addScaledVector(upNorm, sy * ry * flute)
      pts.push(pt)
    }
    rings.push({ pts, v: t })
  }

  return createLoftGeometry(rings)
}

function buildHairBundle(parent: T.Object3D, materials: CyclistMaterials, hairStyle: RiderHairStyle): void {
  buildShortHairCap(parent, materials)
  if (hairStyle !== 'short') {
    const tail = addMesh(parent, buildFemaleHairTailGeometry(hairStyle), materials.hair)
    tail.name = `SculptedHair_${hairStyle}`
  }
}

/**
 * 4. Compact Pearl-White Pro Road-Race Helmet (matching Reference #1 4-view proportions
 * & user's 2:1 pearl-white UV texture):
 *   - Compact ~23.7 cm length (rzBack trimmed from 0.158 down to 0.121 — hugs occiput tightly!)
 *   - Clean rounded-aero dome with twin subtle dorsal ridges & sculpted lower in-mold rim step
 *     that arches over the ear, dips neatly behind the ear, and frames the matte-black rear diffuser arch
 *   - Real 3D recessed vent depth backed by compact matte-charcoal EPS core (11–14mm skull/hair clearance)
 *   - Preserves existing snug occipital dial cradle & tight cheek-hugging Y-straps!
 */
function buildAeroHelmet(parent: T.Object3D, materials: CyclistMaterials): void {
  const helmet = new T.Group()
  helmet.name = 'AeroRoadHelmet'
  helmet.position.set(0, -0.002, 0.001)
  helmet.rotation.x = -0.02
  parent.add(helmet)

  const NR = 72

  type CompactRing = {
    y: number
    zCenter: number
    rx: number
    rzFront: number
    rzBack: number
    ridge: number
    rimLip: number
    v: number
  }

  // Compact pro road-race shell stations (width ~19.4 cm, length ~23.7 cm, L:W = 1.22:1, zero TT tail!)
  const shellSpecs: CompactRing[] = [
    // Crisp lower in-mold rim lip hugging the EPS edge cleanly
    { y: 0.078, zCenter: -0.005, rx: 0.090, rzFront: 0.110, rzBack: 0.114, ridge: 0.00, rimLip: 1.00, v: 0.00 },
    { y: 0.085, zCenter: -0.005, rx: 0.095, rzFront: 0.114, rzBack: 0.119, ridge: 0.15, rimLip: 0.72, v: 0.08 },
    { y: 0.096, zCenter: -0.006, rx: 0.097, rzFront: 0.116, rzBack: 0.121, ridge: 0.45, rimLip: 0.30, v: 0.18 },
    { y: 0.109, zCenter: -0.006, rx: 0.096, rzFront: 0.115, rzBack: 0.120, ridge: 0.75, rimLip: 0.00, v: 0.30 },
    { y: 0.123, zCenter: -0.006, rx: 0.092, rzFront: 0.110, rzBack: 0.116, ridge: 0.95, rimLip: 0.00, v: 0.43 },
    { y: 0.137, zCenter: -0.005, rx: 0.085, rzFront: 0.102, rzBack: 0.109, ridge: 1.00, rimLip: 0.00, v: 0.56 },
    { y: 0.150, zCenter: -0.004, rx: 0.075, rzFront: 0.090, rzBack: 0.097, ridge: 0.85, rimLip: 0.00, v: 0.68 },
    { y: 0.161, zCenter: -0.003, rx: 0.060, rzFront: 0.073, rzBack: 0.080, ridge: 0.55, rimLip: 0.00, v: 0.80 },
    { y: 0.170, zCenter: -0.002, rx: 0.038, rzFront: 0.047, rzBack: 0.052, ridge: 0.20, rimLip: 0.00, v: 0.91 },
    { y: 0.175, zCenter: -0.002, rx: 0.005, rzFront: 0.006, rzBack: 0.006, ridge: 0.00, rimLip: 0.00, v: 1.00 }
  ]

  // Subtle 3D recessed depth aligned 1:1 with helmet_diff.webp front vents, dorsal crown vents & rear diffuser!
  const ventRecess = (u: number, v: number): number => {
    const duFront = Math.abs(u - 0.5)
    const duRear = Math.min(u, 1.0 - u)
    let d = 0

    // Front brow vents (aligned with uploaded_media_0 center vents: duFront < 0.12, v in [0.18, 0.54])
    if (duFront < 0.13 && v > 0.16 && v < 0.56) {
      const vm = smoothstep(0.16, 0.24, v) * (1 - smoothstep(0.48, 0.56, v))
      const centerSlot = 1 - smoothstep(0.016, 0.032, duFront)
      const sideSlots = smoothstep(0.046, 0.058, duFront) * (1 - smoothstep(0.095, 0.115, duFront))
      d = Math.max(d, Math.max(centerSlot, sideSlots) * vm * 0.82)
    }

    // Two elongated dorsal crown vents (duFront ~ 0.11, v in [0.68, 0.86])
    if (duFront > 0.08 && duFront < 0.15 && v > 0.67 && v < 0.87) {
      const vm = smoothstep(0.67, 0.71, v) * (1 - smoothstep(0.83, 0.87, v))
      const um = Math.exp(-Math.pow((duFront - 0.112) / 0.014, 4))
      d = Math.max(d, vm * um * 0.88)
    }

    // Matte-black arched rear diffuser & exhaust ports (duRear < 0.11, v in [0.24, 0.54])
    if (duRear < 0.115 && v > 0.22 && v < 0.56) {
      const vm = smoothstep(0.22, 0.29, v) * (1 - smoothstep(0.49, 0.56, v))
      const um = 1 - smoothstep(0.088, 0.112, duRear)
      d = Math.max(d, vm * um * 0.78)
    }

    return d
  }

  const buildCompactShell = (inset: number, sculptRelief: boolean) =>
    shellSpecs.map(sp => {
      const pts: T.Vector3[] = []
      for (let j = 0; j < NR; j++) {
        const u = j / NR
        const a = u * Math.PI * 2
        const sX = -Math.sin(a) // +1 left (+X), -1 right (-X)
        const cZ = -Math.cos(a) // +1 front (+Z, u=0.5), -1 rear (-Z, u=0/1)
        const absX = Math.abs(sX)
        const backF = Math.max(0, -cZ)
        const frontF = Math.max(0, cZ)

        let rx = sp.rx + inset
        let rz = (cZ >= 0 ? sp.rzFront : sp.rzBack) + inset
        let y = sp.y + inset * 0.5

        // Twin subtle sculpted dorsal aero ridges matching Reference #1 Front/Rear/Top views
        if (sp.ridge > 0) {
          const twinRidge = Math.exp(-Math.pow((absX - 0.34) / 0.16, 2)) * 0.0032 * sp.ridge
          const centerArch = Math.exp(-Math.pow(sX / 0.18, 2)) * 0.0018 * sp.ridge
          y += twinRidge + centerArch
        }

        // Exact Reference #1 Side & Rear lower in-mold rim contour:
        // clean front brow -> subtle arch above ear -> graceful rear cheek-lobe dip -> compact rear diffuser arch!
        if (sp.rimLip > 0) {
          const overEarLift = Math.exp(-Math.pow((cZ + 0.04) / 0.28, 2)) * smoothstep(0.60, 0.92, absX) * 0.005
          const behindEarDip = Math.exp(-Math.pow((cZ + 0.62) / 0.30, 2)) * smoothstep(0.45, 0.85, absX) * 0.012
          const rearArchLift = Math.exp(-Math.pow(sX / 0.42, 2)) * smoothstep(0.65, 0.96, backF) * 0.009
          const frontBrowLift = smoothstep(0.65, 0.96, frontF) * 0.004
          y += (overEarLift - behindEarDip + rearArchLift + frontBrowLift) * sp.rimLip
        }

        // Compact gentle rear taper (rounded-aero road helmet tail, zero TT overhang!)
        if (backF > 0.68 && sp.v > 0.12 && sp.v < 0.72) {
          const bt = Math.pow((backF - 0.68) / 0.32, 1.5)
          rz -= 0.0045 * bt
        }

        // Subtle 3D concave vent relief (strictly shallower than -4.5mm inner EPS core so vector-crisp
        // front grille & rear diffuser textures NEVER suffer jagged EPS bleed-through!)
        if (sculptRelief) {
          const r = ventRecess(u, sp.v)
          if (r > 0.001) {
            rx -= 0.0024 * r
            rz -= 0.0026 * r
            y -= 0.0014 * r
          }
        }

        pts.push(new T.Vector3(sX * rx, y, sp.zCenter + cZ * rz))
      }
      return { pts, v: sp.v }
    })

  // Outer matte pearl-white polycarbonate shell mapped cleanly with helmet_diff / helmet_nor / helmet_rough!
  addMesh(helmet, createLoftGeometry(buildCompactShell(0, true)), materials.helmetShell)

  // Compact dark matte-charcoal EPS inner core (-4.5mm inset, sealing underside cleanly with zero rear hook!)
  addMesh(helmet, createLoftGeometry(buildCompactShell(-0.0045, false)), materials.helmetLiner, false)

  // Snug occipital retention cradle + compact micro-dial hugging the sculpted short hair at the nape
  addMesh(
    parent,
    makeTube(
      [
        new T.Vector3(-0.060, 0.064, -0.044),
        new T.Vector3(-0.040, 0.038, -0.082),
        new T.Vector3(0.0, 0.032, -0.094),
        new T.Vector3(0.040, 0.038, -0.082),
        new T.Vector3(0.060, 0.064, -0.044)
      ],
      0.0032,
      16,
      5
    ),
    materials.helmetStrap,
    false
  )
  // Twin vertical occipital retention arms tucked cleanly up inside the compact rear EPS liner
  for (const sign of [-1, 1]) {
    addMesh(
      parent,
      makeTube(
        [
          new T.Vector3(sign * 0.028, 0.036, -0.088),
          new T.Vector3(sign * 0.032, 0.074, -0.090)
        ],
        0.0024,
        6,
        4
      ),
      materials.helmetStrap,
      false
    )
  }
  const dial = addMesh(parent, new T.CylinderGeometry(0.0085, 0.0085, 0.006, 12), materials.boaDial, false)
  dial.rotation.x = Math.PI / 2 - 0.18
  dial.position.set(0, 0.032, -0.097)

  // Slim flat-lying Y-straps hugging the outer cheek/jaw cleanly without clipping into skin!
  for (const sign of [-1, 1]) {
    addMesh(
      parent,
      makeTube(
        [
          new T.Vector3(sign * 0.078, 0.074, 0.022),
          new T.Vector3(sign * 0.073, 0.024, 0.010),
          new T.Vector3(sign * 0.058, -0.008, 0.028),
          new T.Vector3(sign * 0.032, -0.018, 0.044),
          new T.Vector3(0.0, -0.020, 0.048)
        ],
        0.0022,
        16,
        5
      ),
      materials.helmetStrap,
      false
    )
    addMesh(
      parent,
      makeTube(
        [
          new T.Vector3(sign * 0.076, 0.070, -0.028),
          new T.Vector3(sign * 0.073, 0.024, 0.010)
        ],
        0.0020,
        8,
        5
      ),
      materials.helmetStrap,
      false
    )
    const buckle = addMesh(parent, new T.BoxGeometry(0.004, 0.009, 0.008), materials.boaDial, false)
    buckle.position.set(sign * 0.073, 0.022, 0.010)
  }
}

/** Graduated coating on the curved shield. Keep the actual environment
 * reflection view-dependent and avoid another texture or transparent pass. */
export function applyLensTint(geometry: T.BufferGeometry) {
  const uv = geometry.getAttribute('uv')
  if (!uv) return
  const color = new T.BufferAttribute(new Float32Array(uv.count * 3), 3)
  for (let i = 0; i < uv.count; i++) {
    const v = uv.getY(i)
    const value = .42 + 1.9 * T.MathUtils.smoothstep(v, .25, .92)
    color.setXYZ(i, value * .88, value, value * (1.08 + v * .16))
  }
  geometry.setAttribute('color', color)
}

/**
 * 5. Cylindrically curved wrap-around cycling shield.
 * Curves smoothly over the sculpted 3D nose bridge and cheekbones with semi-metallic polarized
 * mirror reflection, sleek full top frame brow, and tapered aero temple arms over the ears!
 */
function buildAeroSunglasses(parent: T.Object3D, materials: CyclistMaterials): void {
  const glassGroup = new T.Group()
  glassGroup.name = 'AeroCyclingSunglasses'
  parent.add(glassGroup)

  const SU = 32
  const SV = 6
  const cylCenterZ = 0.028
  const cylR = 0.087 // hugs closely around nose bridge (0.028 + 0.087 = 0.115!) and cheekbones

  // Parametric cylindrical shield point (t in [-1, 1] right-to-left, s in [0, 1] bottom-to-top)
  const shieldPoint = (t: number, s: number, rOffset = 0): T.Vector3 => {
    const ang = t * 1.14 // ±65.3° true wrap-around panoramic curvature!
    const absT = Math.abs(t)
    const r = cylR + rOffset - 0.003 * (1 - s) * (1 - absT * 0.6)
    const x = Math.sin(ang) * r
    const z = cylCenterZ + Math.cos(ang) * r

    // Sleek Sutro brow arch (slightly higher at center, gentle athletic sweep toward temples)
    const yTop = 0.085 - 0.005 * Math.pow(absT, 1.5)
    // Dramatic panoramic lower cheek sweep + crisp curved nose-bridge cutout resting on 3D nose!
    const noseNotch = Math.exp(-Math.pow(absT / 0.17, 2)) * 0.017
    const cheekSweep = 0.012 * Math.pow(absT, 2.2)
    const yBot = 0.044 + noseNotch + cheekSweep

    const y = T.MathUtils.lerp(yBot, yTop, s)
    return new T.Vector3(x, y, z)
  }

  const positions: number[] = []
  const uvs: number[] = []
  const indices: number[] = []

  for (let iv = 0; iv <= SV; iv++) {
    const s = iv / SV
    for (let iu = 0; iu <= SU; iu++) {
      const t = (iu / SU) * 2 - 1
      const p = shieldPoint(t, s)
      positions.push(p.x, p.y, p.z)
      uvs.push(iu / SU, s)
    }
  }
  const stride = SU + 1
  for (let iv = 0; iv < SV; iv++) {
    for (let iu = 0; iu < SU; iu++) {
      const a = iv * stride + iu
      const b = a + 1
      const c = (iv + 1) * stride + iu + 1
      const d = (iv + 1) * stride + iu
      indices.push(a, b, c, a, c, d)
    }
  }

  const lensGeo = new T.BufferGeometry()
  lensGeo.setAttribute('position', new T.Float32BufferAttribute(positions, 3))
  lensGeo.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2))
  lensGeo.setIndex(indices)
  lensGeo.computeVertexNormals()
  applyLensTint(lensGeo)

  const lensMat = materials.sunglassLens
  lensMat.side = T.DoubleSide
  addMesh(glassGroup, lensGeo, lensMat, false)

  // Sleek sculpted top brow frame bar + lower corner rim + subtle nosepiece pads
  const topFramePts: T.Vector3[] = []
  for (let i = 0; i <= 20; i++) {
    const t = (i / 20) * 2 - 1
    topFramePts.push(shieldPoint(t, 1.0, 0.0014))
  }
  addMesh(glassGroup, makeTube(topFramePts, 0.0032, 24, 6), materials.sunglassFrame, false)

  // Slim lateral side-rim framing the outer shield edges & flowing into tapered aero temples!
  for (const sign of [-1, 1]) {
    const sideRimPts = [
      shieldPoint(sign * 1.0, 1.0, 0.0014),
      shieldPoint(sign * 1.0, 0.5, 0.0012),
      shieldPoint(sign * 1.0, 0.05, 0.0010),
      shieldPoint(sign * 0.78, 0.02, 0.0008)
    ]
    addMesh(glassGroup, makeTube(sideRimPts, 0.0024, 10, 5), materials.sunglassFrame, false)

    // Tapered straight-back aero temple arms tucked cleanly over the sculpted ears
    const templeStart = shieldPoint(sign * 0.96, 0.86, 0.001)
    addMesh(
      glassGroup,
      makeTube(
        [
          templeStart,
          new T.Vector3(sign * 0.080, 0.074, 0.036),
          new T.Vector3(sign * 0.079, 0.068, -0.004),
          new T.Vector3(sign * 0.074, 0.056, -0.032)
        ],
        0.0026,
        12,
        5
      ),
      materials.sunglassFrame,
      false
    )

    // Subtle dark rubber nosepiece pad resting cleanly on sculpted nasal bridge
    const pad = addMesh(glassGroup, new T.SphereGeometry(0.0036, 6, 5), materials.helmetStrap, false)
    pad.scale.set(0.7, 1.4, 0.9)
    pad.position.set(sign * 0.009, 0.062, 0.105)
  }
}

/**
 * Full high-craft Head assembly mounted onto the Head bone:
 * Sculpted anatomical head + anatomical ears + 3D hair (short or female ponytail/braid) +
 * Evade/Ventral multi-rib aero helmet + Sutro panoramic curved cycling sunglasses.
 */
export function attachSculptedHeadAndGear(
  headBone: T.Bone,
  materials: CyclistMaterials,
  hairStyle: RiderHairStyle = 'short'
): void {
  const headAssembly = new T.Group()
  headAssembly.name = 'HeadAndAeroGear'
  // Focused road-cycling gaze slightly tilted forward (-3°) peering down the road through sunglasses
  headAssembly.rotation.x = 0.03
  headBone.add(headAssembly)

  buildSculptedHead(headAssembly, materials)
  buildAnatomicalEars(headAssembly, materials)
  buildHairBundle(headAssembly, materials, hairStyle)
  buildAeroHelmet(headAssembly, materials)
  buildAeroSunglasses(headAssembly, materials)
}

export type BatchedHeadGearGeometries = {
  readonly headGeo: T.BufferGeometry
  readonly helmetShellGeo: T.BufferGeometry
  readonly helmetHardwareGeo: T.BufferGeometry
  readonly sunglassLensGeo: T.BufferGeometry
}

/**
 * Extracts material-batched sculptural geometries (head+ears, aero helmet shell,
 * EPS liner + straps + sunglass frame, and curved Sutro lens) in Head bone local space
 * so remote ghosts & pacers match host 3D fidelity in only 4-5 Draw Calls!
 */
export function buildBatchedHeadGearGeometries(materials: CyclistMaterials): BatchedHeadGearGeometries {
  const tmpRoot = new T.Group()
  const headAssembly = new T.Group()
  headAssembly.rotation.x = 0.03
  tmpRoot.add(headAssembly)

  buildSculptedHead(headAssembly, materials)
  buildAnatomicalEars(headAssembly, materials)
  buildAeroHelmet(headAssembly, materials)
  buildAeroSunglasses(headAssembly, materials)
  tmpRoot.updateMatrixWorld(true)

  const headParts: T.BufferGeometry[] = []
  const shellParts: T.BufferGeometry[] = []
  const hardwareParts: T.BufferGeometry[] = []
  const lensParts: T.BufferGeometry[] = []

  headAssembly.traverse(obj => {
    if (!(obj instanceof T.Mesh)) return
    const baked = obj.geometry.clone()
    baked.applyMatrix4(obj.matrixWorld)
    obj.geometry.dispose()

    if (obj.material === materials.headSkin || obj.material === materials.skin) {
      headParts.push(baked)
    } else if (obj.material === materials.helmetShell) {
      shellParts.push(baked)
    } else if (obj.material === materials.sunglassLens) {
      lensParts.push(baked)
    } else {
      hardwareParts.push(baked)
    }
  })

  return {
    headGeo: mergeBakedGeos(headParts),
    helmetShellGeo: mergeBakedGeos(shellParts),
    helmetHardwareGeo: mergeBakedGeos(hardwareParts),
    sunglassLensGeo: mergeBakedGeos(lensParts)
  }
}

/**
 * Builds a single batched hair geometry (short cap + optional female ponytail/braid)
 * in Head bone local space (0 extra Draw Calls for female hair styles!).
 */
export function buildBatchedHairGeometry(
  materials: CyclistMaterials,
  hairStyle: RiderHairStyle
): T.BufferGeometry {
  const tmpRoot = new T.Group()
  const headAssembly = new T.Group()
  headAssembly.rotation.x = 0.03
  tmpRoot.add(headAssembly)

  buildHairBundle(headAssembly, materials, hairStyle)
  tmpRoot.updateMatrixWorld(true)

  const parts: T.BufferGeometry[] = []
  headAssembly.traverse(obj => {
    if (!(obj instanceof T.Mesh)) return
    const baked = obj.geometry.clone()
    baked.applyMatrix4(obj.matrixWorld)
    obj.geometry.dispose()
    parts.push(baked)
  })
  return mergeBakedGeos(parts)
}
