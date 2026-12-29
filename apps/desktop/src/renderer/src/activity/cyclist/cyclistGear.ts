import * as T from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { ankleFromCleat } from '../cyclistKinematics'
import type { RiderHairStyle } from './cyclistBodyProfile'
import type { CyclistMaterials } from './cyclistTextures'
import { attachSculptedHeadAndGear } from './cyclistHead'

function normalizeGeoForBatch(src: T.BufferGeometry): T.BufferGeometry {
  const g = src.index ? src.toNonIndexed() : src.clone()
  if (!g.getAttribute('normal')) g.computeVertexNormals()
  const pos = g.getAttribute('position')
  if (!g.getAttribute('uv')) {
    g.setAttribute('uv', new T.Float32BufferAttribute(new Float32Array(pos.count * 2), 2))
  }
  for (const attr of Object.keys(g.attributes)) {
    if (attr !== 'position' && attr !== 'normal' && attr !== 'uv') {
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
  if (!merged) throw new Error('Failed to merge sculpted cycling gear geometries')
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
  tubularSegments = 12,
  radialSegments = 6
): T.TubeGeometry {
  return new T.TubeGeometry(new T.CatmullRomCurve3(points), tubularSegments, radius, radialSegments, false)
}

/**
 * Attach sculpted anatomical head, ears, 3D short athletic hair cap, Evade-style aero helmet,
 * and curved Sutro-style cycling sunglasses to the Head bone.
 */
export function attachHeadGear(
  headBone: T.Bone,
  materials: CyclistMaterials,
  hairStyle: RiderHairStyle = 'short'
): void {
  attachSculptedHeadAndGear(headBone, materials, hairStyle)
}

/**
 * Attach sculpted fingerless cycling glove & curled fingers gripping the STI brake hood
 * to the HandL (+1) or HandR (-1) bone.
 */
export function attachGlovedHand(
  handBone: T.Bone,
  sign: number,
  materials: CyclistMaterials
): void {
  const g = new T.Group()
  g.name = sign > 0 ? 'HandGloveL' : 'HandGloveR'
  handBone.add(g)

  // Hand bone local +Y points along palm toward front of STI hood, +Z roughly up, +X right/left
  // Wrist cuff bridging seamlessly over the skinned forearm wrist
  const cuff = addMesh(
    g,
    new T.CylinderGeometry(0.029, 0.027, 0.034, 12),
    materials.glove
  )
  cuff.scale.set(0.95, 1.0, 1.1)
  cuff.position.set(0, -0.004, 0)

  // Sculpted glove palm / dorsum wrapping over top and side of STI hood
  const palm = addMesh(g, new T.SphereGeometry(1, 12, 10), materials.glove)
  palm.scale.set(0.029, 0.044, 0.025)
  palm.position.set(sign * 0.006, 0.032, 0.006)
  palm.rotation.set(-0.18, 0, -sign * 0.12)

  // Curled thumb wrapping cleanly around the medial (inner) flank of the STI hood
  addMesh(
    g,
    makeTube(
      [
        new T.Vector3(-sign * 0.010, 0.020, 0.004),
        new T.Vector3(-sign * 0.028, 0.042, 0.012),
        new T.Vector3(-sign * 0.024, 0.062, 0.000)
      ],
      0.0105,
      8,
      6
    ),
    materials.glove
  )
  // Bare thumb tip emerging from fingerless glove
  const thumbTip = addMesh(g, new T.SphereGeometry(0.0095, 8, 6), materials.skin)
  thumbTip.position.set(-sign * 0.020, 0.068, -0.006)

  // 4 curled fingers wrapping around front of STI hood / resting near brake blade
  const fingerOffsets = [-0.015, -0.005, 0.005, 0.014]
  for (let i = 0; i < fingerOffsets.length; i++) {
    const fz = fingerOffsets[i]
    const len = i === 1 || i === 2 ? 1.0 : 0.88
    // Glove proximal phalanx
    addMesh(
      g,
      makeTube(
        [
          new T.Vector3(sign * 0.012, 0.056, fz * 0.7 + 0.006),
          new T.Vector3(sign * 0.010, 0.072 * len, fz * 0.8 - 0.008)
        ],
        0.0072,
        5,
        5
      ),
      materials.glove
    )
    // Bare curved fingertips gripping front of hood & lever
    addMesh(
      g,
      makeTube(
        [
          new T.Vector3(sign * 0.010, 0.072 * len, fz * 0.8 - 0.008),
          new T.Vector3(-sign * 0.002, 0.080 * len, fz * 0.8 - 0.024),
          new T.Vector3(-sign * 0.014, 0.066 * len, fz * 0.8 - 0.032)
        ],
        0.0064,
        7,
        5
      ),
      materials.skin
    )
  }
}

/**
 * Attach sculpted modern ventilated road cycling shoe (white perforated upper,
 * dual dark metallic BOA Li2 dials + lace wires, stiff carbon outsole, heel cup,
 * and cleat block locked to the exact pedal spindle) to FootL (+1) or FootR (-1).
 */
export function attachCyclingShoe(
  footBone: T.Bone,
  sign: number,
  materials: CyclistMaterials
): void {
  const g = new T.Group()
  g.name = sign > 0 ? 'RoadShoeL' : 'RoadShoeR'
  footBone.add(g)

  // FootL/R bone origin is at the ankle joint.
  // Cleat contact with pedal spindle is strictly at -ankleFromCleat = (0, -0.072, +0.088).
  const cleatY = -ankleFromCleat.y // -0.072
  const cleatZ = -ankleFromCleat.z // +0.088
  const soleY = cleatY + 0.007 // -0.065 (top of carbon sole sits right above pedal)

  // Sculpted road shoe upper loft along Z from heel (-0.052) to sleek aerodynamic toe (+0.168)
  const NS = 20
  type ShoeStation = {
    z: number
    yBot: number
    yTop: number
    wIn: number // medial width (toward bike center)
    wOut: number // lateral width (outer side)
    v: number
  }
  const stations: ShoeStation[] = [
    { z: -0.054, yBot: soleY + 0.014, yTop: soleY + 0.044, wIn: 0.004, wOut: 0.004, v: 0.00 },
    { z: -0.044, yBot: soleY + 0.004, yTop: soleY + 0.068, wIn: 0.027, wOut: 0.028, v: 0.08 },
    { z: -0.020, yBot: soleY + 0.002, yTop: soleY + 0.074, wIn: 0.035, wOut: 0.037, v: 0.20 },
    // Ankle collar zone (right around z=0, y=0 so skinned sock enters seamlessly!)
    { z: 0.006, yBot: soleY + 0.002, yTop: soleY + 0.072, wIn: 0.036, wOut: 0.039, v: 0.34 },
    // Instep & BOA zone
    { z: 0.040, yBot: soleY + 0.003, yTop: soleY + 0.066, wIn: 0.039, wOut: 0.043, v: 0.50 },
    { z: 0.076, yBot: soleY + 0.002, yTop: soleY + 0.050, wIn: 0.044, wOut: 0.048, v: 0.66 },
    // Ball of foot (over cleatZ = +0.088)
    { z: 0.112, yBot: soleY + 0.003, yTop: soleY + 0.038, wIn: 0.043, wOut: 0.045, v: 0.80 },
    { z: 0.146, yBot: soleY + 0.006, yTop: soleY + 0.028, wIn: 0.033, wOut: 0.032, v: 0.92 },
    { z: 0.166, yBot: soleY + 0.010, yTop: soleY + 0.020, wIn: 0.016, wOut: 0.015, v: 0.98 },
    { z: 0.172, yBot: soleY + 0.013, yTop: soleY + 0.015, wIn: 0.003, wOut: 0.003, v: 1.00 }
  ]

  const rings = stations.map(st => {
    const pts: T.Vector3[] = []
    const yMid = (st.yBot + st.yTop) * 0.5
    const ry = (st.yTop - st.yBot) * 0.5
    for (let j = 0; j < NS; j++) {
      // j=0 top center -> j=5 outer (+sign X) -> j=10 bottom -> j=15 inner (-sign X)
      const a = (j / NS) * Math.PI * 2
      const sx = Math.sin(a) * sign // +sign = outer lateral side
      const cy = Math.cos(a) // +1 = top instep, -1 = flat sole bottom
      const w = Math.sin(a) >= 0 ? st.wOut : st.wIn
      // Flatter bottom sole, sleek arched instep upper
      const yLocal = cy >= 0
        ? yMid + Math.pow(cy, 0.85) * ry
        : yMid - Math.pow(-cy, 0.55) * ry
      // Slight wider base at sole edge
      const xLocal = sx * w * (cy < 0 ? 1.02 : 0.96)
      pts.push(new T.Vector3(xLocal, yLocal, st.z))
    }
    return { pts, v: st.v }
  })

  // Note: because sign flips x, mirror winding cleanly by reversing ring order if sign < 0
  const orientedRings = sign > 0
    ? rings.map(r => ({ pts: r.pts.slice().reverse(), v: r.v }))
    : rings
  addMesh(g, createLoftGeometry(orientedRings), materials.shoeUpper)

  // Stiff thin unidirectional carbon outsole + heel walking pad + SPD-SL cleat interface
  const soleShape = new T.Shape()
  const oW = sign > 0 ? 1 : -1
  soleShape.moveTo(0, -0.048)
  soleShape.bezierCurveTo(0.030 * oW, -0.046, 0.036 * oW, -0.010, 0.041 * oW, 0.042)
  soleShape.bezierCurveTo(0.047 * oW, 0.088, 0.044 * oW, 0.138, 0.022 * oW, 0.164)
  soleShape.quadraticCurveTo(0, 0.172, -0.022 * oW, 0.164)
  soleShape.bezierCurveTo(-0.044 * oW, 0.138, -0.045 * oW, 0.088, -0.038 * oW, 0.042)
  soleShape.bezierCurveTo(-0.034 * oW, -0.010, -0.028 * oW, -0.046, 0, -0.048)
  const soleGeo = new T.ExtrudeGeometry(soleShape, { depth: 0.006, bevelEnabled: true, bevelThickness: 0.0015, bevelSize: 0.0015, bevelSegments: 2 })
  soleGeo.rotateX(Math.PI / 2)
  const sole = addMesh(g, soleGeo, materials.shoeCarbon)
  sole.position.set(0, soleY + 0.004, 0)

  // Dark heel tread pad at rear of carbon sole
  const heelPad = addMesh(g, new T.BoxGeometry(0.036, 0.006, 0.028), materials.tire, false)
  heelPad.position.set(0, soleY - 0.003, -0.030)

  // SPD-SL road cleat centered EXACTLY at (0, cleatY, cleatZ) -> kisses pedal spindle!
  const cleat = addMesh(g, new T.BoxGeometry(0.042, 0.007, 0.044), materials.helmetLiner, false)
  cleat.position.set(0, cleatY + 0.003, cleatZ)

  // Dual dark metallic BOA Li2 dials on outer lateral instep + cross-instep lace wires!
  const dialGeo = new T.CylinderGeometry(0.0095, 0.0102, 0.007, 14)
  dialGeo.rotateZ(Math.PI / 2)
  const boaSpecs: readonly [number, number, number][] = [
    [sign * 0.039, soleY + 0.056, 0.022],
    [sign * 0.043, soleY + 0.044, 0.056]
  ]
  for (const [bx, by, bz] of boaSpecs) {
    const dial = addMesh(g, dialGeo, materials.boaDial, false)
    dial.position.set(bx, by, bz)
    dial.rotation.y = sign * 0.14
  }

  // Thin dark BOA lace wire lines crossing the instep
  for (const [z1, z2, yTop] of [
    [0.022, 0.046, soleY + 0.068],
    [0.056, 0.080, soleY + 0.054]
  ] as const) {
    addMesh(
      g,
      makeTube(
        [
          new T.Vector3(sign * 0.039, yTop - 0.012, z1),
          new T.Vector3(0, yTop + 0.002, (z1 + z2) * 0.5),
          new T.Vector3(-sign * 0.036, yTop - 0.012, z2)
        ],
        0.0014,
        8,
        4
      ),
      materials.boaDial,
      false
    )
  }
}

/**
 * Extracts a single batched sculpted glove geometry in HandL/R bone local space (1 DC per hand!)
 * so remote ghosts mount realistic gloves on live Hand bones instead of spheres welded to bars.
 */
export function buildBatchedGloveGeometry(sign: number, materials: CyclistMaterials): T.BufferGeometry {
  const tmpBone = new T.Bone()
  attachGlovedHand(tmpBone, sign, materials)
  tmpBone.updateMatrixWorld(true)

  const parts: T.BufferGeometry[] = []
  tmpBone.traverse(obj => {
    if (!(obj instanceof T.Mesh)) return
    const baked = obj.geometry.clone()
    baked.applyMatrix4(obj.matrixWorld)
    obj.geometry.dispose()
    parts.push(baked)
  })
  return mergeBakedGeos(parts)
}

export type BatchedShoeGeometries = {
  readonly upperGeo: T.BufferGeometry
  readonly detailGeo: T.BufferGeometry
}

/**
 * Extracts 2-DC sculpted road cycling shoe geometries in FootL/R bone local space:
 * - `upperGeo`: exact 20-station sculpted ventilated upper (maps to white or matte black shoeUpper)
 * - `detailGeo`: extruded carbon outsole + heel pad + SPD-SL cleat + dual BOA Li2 dials + lace wires
 */
export function buildBatchedShoeGeometries(sign: number, materials: CyclistMaterials): BatchedShoeGeometries {
  const tmpBone = new T.Bone()
  attachCyclingShoe(tmpBone, sign, materials)
  tmpBone.updateMatrixWorld(true)

  const upperParts: T.BufferGeometry[] = []
  const detailParts: T.BufferGeometry[] = []
  tmpBone.traverse(obj => {
    if (!(obj instanceof T.Mesh)) return
    const baked = obj.geometry.clone()
    baked.applyMatrix4(obj.matrixWorld)
    obj.geometry.dispose()
    if (obj.material === materials.shoeUpper) {
      upperParts.push(baked)
    } else {
      detailParts.push(baked)
    }
  })

  return {
    upperGeo: mergeBakedGeos(upperParts),
    detailGeo: mergeBakedGeos(detailParts)
  }
}
