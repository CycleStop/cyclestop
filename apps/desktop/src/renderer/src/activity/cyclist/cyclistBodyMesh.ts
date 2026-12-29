import * as T from 'three'
import {
  alignSegmentFrame,
  ankleFromCleat,
  bottomBracket,
  createArmSolution,
  hipCenter,
  hoodGrip,
  pedalHalfWidth,
  pedalRadius,
  solveArmIK
} from '../cyclistKinematics'
import {
  DEFAULT_RIDER_BODY_PROFILE,
  type RiderBodyProfile,
  type RiderBodyProfileId,
  type RiderHairStyle
} from './cyclistBodyProfile'
import type { CyclistMaterials } from './cyclistTextures'

export type { RiderBodyProfile, RiderBodyProfileId, RiderHairStyle }

export const BONE = {
  Pelvis: 0,
  SpineLower: 1,
  SpineUpper: 2,
  Neck: 3,
  Head: 4,
  ShoulderL: 5,
  UpperArmL: 6,
  ForearmL: 7,
  HandL: 8,
  ShoulderR: 9,
  UpperArmR: 10,
  ForearmR: 11,
  HandR: 12,
  HipL: 13,
  ThighL: 14,
  ShinL: 15,
  FootL: 16,
  HipR: 17,
  ThighR: 18,
  ShinR: 19,
  FootR: 20
} as const

export const BONE_COUNT = 21

const BONE_NAMES = [
  'Pelvis', 'SpineLower', 'SpineUpper', 'Neck', 'Head',
  'ShoulderL', 'UpperArmL', 'ForearmL', 'HandL',
  'ShoulderR', 'UpperArmR', 'ForearmR', 'HandR',
  'HipL', 'ThighL', 'ShinL', 'FootL',
  'HipR', 'ThighR', 'ShinR', 'FootR'
] as const

const BONE_PARENTS = [
  -1, 0, 1, 2, 3,
  2, 5, 6, 7,
  2, 9, 10, 11,
  0, 13, 14, 15,
  0, 17, 18, 19
] as const

export type CyclistBodyRig = {
  mesh: T.SkinnedMesh
  skeleton: T.Skeleton
  bones: T.Bone[]
  restLocalQuats: T.Quaternion[]
  restLocalPositions: T.Vector3[]
  restFootPitch: number
  bodyProfile: RiderBodyProfile
}

// Material slot indices on the unified SkinnedMesh
const MAT_JERSEY = 0
const MAT_BIB = 1
const MAT_SKIN = 2
const MAT_SOCK = 3
const MAT_HAIR = 4

type LogicalVert = {
  pos: T.Vector3
  bIdx: [number, number, number, number]
  bWgt: [number, number, number, number]
  normal: T.Vector3
}

type QuadFace = {
  a: number
  b: number
  c: number
  d: number
  uvA: [number, number]
  uvB: [number, number]
  uvC: [number, number]
  uvD: [number, number]
  mat: number
}

function makeWeights(pairs: readonly [number, number][]): {
  bIdx: [number, number, number, number]
  bWgt: [number, number, number, number]
} {
  const bIdx: [number, number, number, number] = [0, 0, 0, 0]
  const bWgt: [number, number, number, number] = [0, 0, 0, 0]
  let sum = 0
  const filtered = pairs.filter(([, w]) => w > 1e-5).sort((a, b) => b[1] - a[1]).slice(0, 4)
  for (let i = 0; i < filtered.length; i++) {
    bIdx[i] = filtered[i][0]
    bWgt[i] = filtered[i][1]
    sum += filtered[i][1]
  }
  if (sum > 1e-6) {
    for (let i = 0; i < 4; i++) bWgt[i] /= sum
  } else {
    bIdx[0] = 0
    bWgt[0] = 1
  }
  return { bIdx, bWgt }
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)))
  return t * t * (3 - 2 * t)
}

function scaleFromHip(y: number, z: number, torsoScale: number): [number, number] {
  if (torsoScale === 1) return [y, z]
  return [
    hipCenter.y + (y - hipCenter.y) * torsoScale,
    hipCenter.z + (z - hipCenter.z) * torsoScale
  ]
}

/**
 * Symmetric mid-flexion cycling rest pose (~66° knee bend on BOTH legs) so linear
 * blend skinning rotates only ±41° between BDC (27°) and TDC (108°).
 */
function solveRestLeg(sign: number, profile: RiderBodyProfile) {
  const hip = new T.Vector3(sign * profile.hipHalfWidth, hipCenter.y, hipCenter.z)
  const pedal = new T.Vector3(
    sign * pedalHalfWidth,
    bottomBracket.y + 0.024,
    bottomBracket.z + pedalRadius * 0.88
  )
  const restFootPitch = 0.04
  const ankle = ankleFromCleat.clone().applyAxisAngle(new T.Vector3(1, 0, 0), restFootPitch).add(pedal)
  const axis = ankle.clone().sub(hip)
  const d = axis.length()
  axis.normalize()
  const pole = new T.Vector3(-sign * 0.04, 0, 1).normalize()
  const bend = pole.clone().addScaledVector(axis, -pole.dot(axis)).normalize()
  const tLen = profile.thighLength
  const sLen = profile.shinLength
  const a = (tLen * tLen - sLen * sLen + d * d) / (2 * d)
  const h = Math.sqrt(Math.max(0, tLen * tLen - a * a))
  const knee = hip.clone().addScaledVector(axis, a).addScaledVector(bend, h)
  return { hip, knee, ankle, pedal, restFootPitch }
}

/** Build the 21-bone skeleton in its seated aero cycling bind pose. */
function buildSkeleton(profile: RiderBodyProfile) {
  const restWorldPos: T.Vector3[] = Array.from({ length: BONE_COUNT }, () => new T.Vector3())
  const restWorldQuat: T.Quaternion[] = Array.from({ length: BONE_COUNT }, () => new T.Quaternion())
  const forwardZ = new T.Vector3(0, 0, 1)
  const upY = new T.Vector3(0, 1, 0)
  const ts = profile.torsoScale

  // Compact aero pro-peloton spine arch (~34° torso pitch, head tucked low between shoulders!)
  restWorldPos[BONE.Pelvis].copy(hipCenter)
  const [slY, slZ] = scaleFromHip(1.110, -0.172, ts)
  const [suY, suZ] = scaleFromHip(1.240, -0.005, ts)
  const [nkY, nkZ] = scaleFromHip(1.356, 0.178, ts)
  const [hdY, hdZ] = scaleFromHip(1.412, 0.214, ts)
  restWorldPos[BONE.SpineLower].set(0, slY, slZ)
  restWorldPos[BONE.SpineUpper].set(0, suY, suZ)
  restWorldPos[BONE.Neck].set(0, nkY, nkZ)
  restWorldPos[BONE.Head].set(0, hdY, hdZ)

  for (const idx of [BONE.Pelvis, BONE.SpineLower, BONE.SpineUpper, BONE.Neck, BONE.Head]) {
    restWorldQuat[idx].identity()
  }

  // Shoulders scaled smoothly by body profile + bent-elbow hood posture
  const [shY, shZ] = scaleFromHip(1.300, 0.124, ts)
  const shX = 0.174 * profile.shoulderWidthScale
  const shoulderL = new T.Vector3(shX, shY, shZ)
  const shoulderR = new T.Vector3(-shX, shY, shZ)
  const restArmL = solveArmIK(1, shoulderL, hoodGrip(1), createArmSolution(), profile)
  const restArmR = solveArmIK(-1, shoulderR, hoodGrip(-1), createArmSolution(), profile)

  for (const [sign, arm, sIdx, uIdx, fIdx, hIdx] of [
    [1, restArmL, BONE.ShoulderL, BONE.UpperArmL, BONE.ForearmL, BONE.HandL],
    [-1, restArmR, BONE.ShoulderR, BONE.UpperArmR, BONE.ForearmR, BONE.HandR]
  ] as const) {
    restWorldPos[sIdx].copy(arm.shoulder)
    restWorldQuat[sIdx].identity()
    restWorldPos[uIdx].copy(arm.shoulder)
    alignSegmentFrame(restWorldQuat[uIdx], arm.shoulder, arm.elbow, upY)
    restWorldPos[fIdx].copy(arm.elbow)
    alignSegmentFrame(restWorldQuat[fIdx], arm.elbow, arm.hand, upY)
    restWorldPos[hIdx].copy(arm.hand)
    const handTarget = arm.hand.clone().add(new T.Vector3(-sign * 0.012, -0.014, 0.08))
    alignSegmentFrame(restWorldQuat[hIdx], arm.hand, handTarget, upY)
  }

  const restLegL = solveRestLeg(1, profile)
  const restLegR = solveRestLeg(-1, profile)
  const X = new T.Vector3(1, 0, 0)

  for (const [leg, hipIdx, thighIdx, shinIdx, footIdx] of [
    [restLegL, BONE.HipL, BONE.ThighL, BONE.ShinL, BONE.FootL],
    [restLegR, BONE.HipR, BONE.ThighR, BONE.ShinR, BONE.FootR]
  ] as const) {
    restWorldPos[hipIdx].copy(leg.hip)
    restWorldQuat[hipIdx].identity()
    restWorldPos[thighIdx].copy(leg.hip)
    alignSegmentFrame(restWorldQuat[thighIdx], leg.hip, leg.knee, forwardZ)
    restWorldPos[shinIdx].copy(leg.knee)
    alignSegmentFrame(restWorldQuat[shinIdx], leg.knee, leg.ankle, forwardZ)
    restWorldPos[footIdx].copy(leg.ankle)
    restWorldQuat[footIdx].setFromAxisAngle(X, leg.restFootPitch)
  }

  const bones: T.Bone[] = []
  const restLocalQuats: T.Quaternion[] = []
  const restLocalPositions: T.Vector3[] = []
  const invParentQuat = new T.Quaternion()

  for (let i = 0; i < BONE_COUNT; i++) {
    const bone = new T.Bone()
    bone.name = BONE_NAMES[i]
    const parent = BONE_PARENTS[i]
    if (parent < 0) {
      bone.position.copy(restWorldPos[i])
      bone.quaternion.copy(restWorldQuat[i])
    } else {
      invParentQuat.copy(restWorldQuat[parent]).invert()
      bone.position.copy(restWorldPos[i]).sub(restWorldPos[parent]).applyQuaternion(invParentQuat)
      bone.quaternion.copy(invParentQuat).multiply(restWorldQuat[i])
      bones[parent].add(bone)
    }
    restLocalQuats.push(bone.quaternion.clone())
    restLocalPositions.push(bone.position.clone())
    bones.push(bone)
  }

  return {
    bones,
    restWorldPos,
    restWorldQuat,
    restLocalQuats,
    restLocalPositions,
    restLegL,
    restLegR,
    restArmL,
    restArmR,
    restFootPitch: restLegL.restFootPitch
  }
}

/**
 * Build the unified, anatomically sculpted, manifold continuous SkinnedMesh
 * (Torso + Seated Glutes + 22-vert Uniform Welded Legs/5-Ring Knees/Calves/Socks +
 * Smooth Welded Deltoids/Bent Arms/5-Ring Elbows/Forearms + Tucked Muscular Neck/Head).
 */
export function createCyclistBody(
  materials: CyclistMaterials,
  bodyProfile: RiderBodyProfile = DEFAULT_RIDER_BODY_PROFILE
): CyclistBodyRig {
  const skelData = buildSkeleton(bodyProfile)
  const { bones, restLegL, restLegR, restArmL, restArmR, restLocalQuats, restLocalPositions, restFootPitch } = skelData

  const verts: LogicalVert[] = []
  const faces: QuadFace[] = []

  const addVert = (
    pos: T.Vector3,
    weights: readonly [number, number][]
  ): number => {
    const { bIdx, bWgt } = makeWeights(weights)
    const idx = verts.length
    verts.push({ pos: pos.clone(), bIdx, bWgt, normal: new T.Vector3() })
    return idx
  }

  // =========================================================================
  // 1. TORSO + FIRMLY SEATED PELVIS + TUCKED NECK + SCULPTED HEAD (32 segs)
  // =========================================================================
  const NR = 32
  type TorsoStation = {
    y: number
    z: number
    pitch: number
    rx: number
    rzFront: number
    rzBack: number
    gluteSplit: number
    spineGroove: number
    chestFlat: number
    pocketBulge: number
    jawSculpt: number
    noseBump: number
    lipIndent: number
    hemStep: number
    vGarment: number
    matBelow: number
    weights: readonly [number, number][]
  }

  const torsoStations: TorsoStation[] = [
    // Pelvis / Bib base (rings 0..3) — firmly seated onto saddleTop (y=0.976, zero gap!)
    { y: 0.974, z: -0.258, pitch: 0.14, rx: 0.146, rzFront: 0.092, rzBack: 0.120, gluteSplit: 0.15, spineGroove: 0.0, chestFlat: 0.0, pocketBulge: 0.0, jawSculpt: 0, noseBump: 0, lipIndent: 0, hemStep: 0, vGarment: 0.56, matBelow: MAT_BIB, weights: [[BONE.Pelvis, 1.0]] },
    { y: 1.012, z: -0.250, pitch: 0.28, rx: 0.160, rzFront: 0.100, rzBack: 0.128, gluteSplit: 0.18, spineGroove: 0.0, chestFlat: 0.0, pocketBulge: 0.0, jawSculpt: 0, noseBump: 0, lipIndent: 0, hemStep: 0, vGarment: 0.72, matBelow: MAT_BIB, weights: [[BONE.Pelvis, 0.94], [BONE.SpineLower, 0.06]] },
    { y: 1.050, z: -0.232, pitch: 0.42, rx: 0.156, rzFront: 0.102, rzBack: 0.120, gluteSplit: 0.10, spineGroove: 0.04, chestFlat: 0.0, pocketBulge: 0.0, jawSculpt: 0, noseBump: 0, lipIndent: 0, hemStep: 0, vGarment: 0.86, matBelow: MAT_BIB, weights: [[BONE.Pelvis, 0.76], [BONE.SpineLower, 0.24]] },
    { y: 1.084, z: -0.206, pitch: 0.54, rx: 0.148, rzFront: 0.100, rzBack: 0.110, gluteSplit: 0.02, spineGroove: 0.07, chestFlat: 0.0, pocketBulge: 0.0, jawSculpt: 0, noseBump: 0, lipIndent: 0, hemStep: 0, vGarment: 1.00, matBelow: MAT_BIB, weights: [[BONE.Pelvis, 0.48], [BONE.SpineLower, 0.52]] },
    // Aero Olive Jersey (rings 4..14): sleek ~34° Candidate-4 hunched spine arch!
    { y: 1.098, z: -0.190, pitch: 0.62, rx: 0.151, rzFront: 0.103, rzBack: 0.113, gluteSplit: 0, spineGroove: 0.08, chestFlat: 0.0, pocketBulge: 0.004, jawSculpt: 0, noseBump: 0, lipIndent: 0, hemStep: 0.002, vGarment: 0.04, matBelow: MAT_JERSEY, weights: [[BONE.Pelvis, 0.30], [BONE.SpineLower, 0.70]] },
    { y: 1.128, z: -0.156, pitch: 0.70, rx: 0.156, rzFront: 0.106, rzBack: 0.116, gluteSplit: 0, spineGroove: 0.09, chestFlat: 0.0, pocketBulge: 0.007, jawSculpt: 0, noseBump: 0, lipIndent: 0, hemStep: 0, vGarment: 0.14, matBelow: MAT_JERSEY, weights: [[BONE.Pelvis, 0.12], [BONE.SpineLower, 0.80], [BONE.SpineUpper, 0.08]] },
    { y: 1.158, z: -0.118, pitch: 0.76, rx: 0.162, rzFront: 0.110, rzBack: 0.117, gluteSplit: 0, spineGroove: 0.10, chestFlat: 0.0, pocketBulge: 0.007, jawSculpt: 0, noseBump: 0, lipIndent: 0, hemStep: 0, vGarment: 0.25, matBelow: MAT_JERSEY, weights: [[BONE.SpineLower, 0.78], [BONE.SpineUpper, 0.22]] },
    { y: 1.188, z: -0.078, pitch: 0.82, rx: 0.168, rzFront: 0.114, rzBack: 0.115, gluteSplit: 0, spineGroove: 0.11, chestFlat: 0.02, pocketBulge: 0.004, jawSculpt: 0, noseBump: 0, lipIndent: 0, hemStep: 0, vGarment: 0.35, matBelow: MAT_JERSEY, weights: [[BONE.SpineLower, 0.56], [BONE.SpineUpper, 0.44]] },
    { y: 1.218, z: -0.036, pitch: 0.86, rx: 0.178, rzFront: 0.118, rzBack: 0.114, gluteSplit: 0, spineGroove: 0.11, chestFlat: 0.04, pocketBulge: 0.0, jawSculpt: 0, noseBump: 0, lipIndent: 0, hemStep: 0, vGarment: 0.46, matBelow: MAT_JERSEY, weights: [[BONE.SpineLower, 0.30], [BONE.SpineUpper, 0.70]] },
    { y: 1.246, z: 0.010, pitch: 0.90, rx: 0.188, rzFront: 0.118, rzBack: 0.114, gluteSplit: 0, spineGroove: 0.12, chestFlat: 0.06, pocketBulge: 0.0, jawSculpt: 0, noseBump: 0, lipIndent: 0, hemStep: 0, vGarment: 0.56, matBelow: MAT_JERSEY, weights: [[BONE.SpineLower, 0.10], [BONE.SpineUpper, 0.90]] },
    // Ring 10..13: Broad muscular upper back & shoulder armhole
    { y: 1.272, z: 0.056, pitch: 0.93, rx: 0.198, rzFront: 0.114, rzBack: 0.114, gluteSplit: 0, spineGroove: 0.11, chestFlat: 0.07, pocketBulge: 0.0, jawSculpt: 0, noseBump: 0, lipIndent: 0, hemStep: 0, vGarment: 0.66, matBelow: MAT_JERSEY, weights: [[BONE.SpineUpper, 1.0]] },
    { y: 1.298, z: 0.098, pitch: 0.95, rx: 0.204, rzFront: 0.106, rzBack: 0.110, gluteSplit: 0, spineGroove: 0.10, chestFlat: 0.05, pocketBulge: 0.0, jawSculpt: 0, noseBump: 0, lipIndent: 0, hemStep: 0, vGarment: 0.75, matBelow: MAT_JERSEY, weights: [[BONE.SpineUpper, 0.94], [BONE.Neck, 0.06]] },
    { y: 1.320, z: 0.132, pitch: 0.93, rx: 0.188, rzFront: 0.094, rzBack: 0.098, gluteSplit: 0, spineGroove: 0.06, chestFlat: 0.02, pocketBulge: 0.0, jawSculpt: 0, noseBump: 0, lipIndent: 0, hemStep: 0, vGarment: 0.84, matBelow: MAT_JERSEY, weights: [[BONE.SpineUpper, 0.82], [BONE.Neck, 0.18]] },
    { y: 1.338, z: 0.156, pitch: 0.84, rx: 0.144, rzFront: 0.080, rzBack: 0.080, gluteSplit: 0, spineGroove: 0.03, chestFlat: 0.0, pocketBulge: 0.0, jawSculpt: 0, noseBump: 0, lipIndent: 0, hemStep: 0, vGarment: 0.92, matBelow: MAT_JERSEY, weights: [[BONE.SpineUpper, 0.62], [BONE.Neck, 0.38]] },
    // Low aero collar tucked right between trapezius shoulders
    { y: 1.350, z: 0.172, pitch: 0.70, rx: 0.084, rzFront: 0.068, rzBack: 0.068, gluteSplit: 0, spineGroove: 0.0, chestFlat: 0.0, pocketBulge: 0.0, jawSculpt: 0, noseBump: 0, lipIndent: 0, hemStep: 0.002, vGarment: 0.99, matBelow: MAT_JERSEY, weights: [[BONE.SpineUpper, 0.28], [BONE.Neck, 0.72]] },
    // Slender athletic muscular neck (sternocleidomastoid taper into clavicle, tucked cleanly into sculpted Head!)
    { y: 1.358, z: 0.181, pitch: 0.54, rx: 0.058, rzFront: 0.055, rzBack: 0.058, gluteSplit: 0, spineGroove: 0.03, chestFlat: 0, pocketBulge: 0, jawSculpt: 0, noseBump: 0, lipIndent: 0, hemStep: 0, vGarment: 0.12, matBelow: MAT_SKIN, weights: [[BONE.SpineUpper, 0.12], [BONE.Neck, 0.78], [BONE.Head, 0.10]] },
    { y: 1.376, z: 0.193, pitch: 0.34, rx: 0.048, rzFront: 0.048, rzBack: 0.052, gluteSplit: 0, spineGroove: 0.02, chestFlat: 0, pocketBulge: 0, jawSculpt: 0, noseBump: 0, lipIndent: 0, hemStep: 0, vGarment: 0.38, matBelow: MAT_SKIN, weights: [[BONE.Neck, 0.70], [BONE.Head, 0.30]] },
    { y: 1.398, z: 0.203, pitch: 0.18, rx: 0.045, rzFront: 0.045, rzBack: 0.050, gluteSplit: 0, spineGroove: 0.01, chestFlat: 0, pocketBulge: 0, jawSculpt: 0, noseBump: 0, lipIndent: 0, hemStep: 0, vGarment: 0.65, matBelow: MAT_SKIN, weights: [[BONE.Neck, 0.35], [BONE.Head, 0.65]] },
    { y: 1.424, z: 0.209, pitch: 0.06, rx: 0.042, rzFront: 0.042, rzBack: 0.046, gluteSplit: 0, spineGroove: 0, chestFlat: 0, pocketBulge: 0, jawSculpt: 0, noseBump: 0, lipIndent: 0, hemStep: 0, vGarment: 0.90, matBelow: MAT_SKIN, weights: [[BONE.Head, 1.0]] },
    { y: 1.438, z: 0.210, pitch: 0.00, rx: 0.005, rzFront: 0.005, rzBack: 0.005, gluteSplit: 0, spineGroove: 0, chestFlat: 0, pocketBulge: 0, jawSculpt: 0, noseBump: 0, lipIndent: 0, hemStep: 0, vGarment: 1.00, matBelow: MAT_SKIN, weights: [[BONE.Head, 1.0]] }
  ]

  const torsoRings: number[][] = []
  const ts = bodyProfile.torsoScale
  for (let i = 0; i < torsoStations.length; i++) {
    const s = torsoStations[i]
    const ring: number[] = []
    const cp = Math.cos(s.pitch)
    const sp = Math.sin(s.pitch)

    // Smooth C1 anatomical cross-section blending across Pelvis (0..3) -> Waist (3..7) -> Upper Back/Shoulders (7..13) -> Neck (14..19)
    // Guarantees zero step/pinch at lower-back-to-glute junction and bit-for-bit identity when all scales == 1.0!
    let rxScale = 1.0
    let rzFrontScale = 1.0
    let rzBackScale = 1.0
    let lumbarOffset = 0.0
    let bustOffset = 0.0

    if (i <= 3) {
      // Smooth blend from seated pelvis (i=0..1) toward lower waist (i=3)
      const tWaist = smoothstep(1.2, 3.8, i)
      rxScale = T.MathUtils.lerp(bodyProfile.hipWidthScale, bodyProfile.waistWidthScale, tWaist)
      rzBackScale = T.MathUtils.lerp(bodyProfile.gluteDepthScale, bodyProfile.waistDepthScale, tWaist)
      rzFrontScale = T.MathUtils.lerp(
        0.5 * (bodyProfile.hipWidthScale + bodyProfile.waistDepthScale),
        bodyProfile.waistDepthScale,
        tWaist
      )
    } else if (i <= 7) {
      // Lower back & waist (i=4..7): smooth feminine hourglass curve flowing organically out of glutes into ribcage!
      const tFromHip = 1.0 - smoothstep(2.5, 5.2, i)
      const tToChest = smoothstep(5.5, 8.2, i)
      const wWaist = Math.max(0, 1.0 - tFromHip - tToChest)
      rxScale =
        tFromHip * bodyProfile.hipWidthScale +
        wWaist * bodyProfile.waistWidthScale +
        tToChest * bodyProfile.shoulderWidthScale
      rzBackScale =
        tFromHip * bodyProfile.gluteDepthScale +
        wWaist * bodyProfile.waistDepthScale +
        tToChest * bodyProfile.chestDepthScale
      rzFrontScale =
        tFromHip * bodyProfile.waistDepthScale +
        wWaist * bodyProfile.waistDepthScale +
        tToChest * bodyProfile.chestDepthScale
      // Gentle lumbar lordosis curve on female profiles peaking smoothly at rings 4..5
      lumbarOffset = bodyProfile.lumbarCurve * Math.exp(-Math.pow((i - 4.6) / 1.35, 2))
    } else if (i <= 13) {
      // Upper torso, chest & deltoid shoulders (i=8..13)
      const tFromWaist = 1.0 - smoothstep(6.2, 9.2, i)
      const tToNeck = smoothstep(12.2, 14.2, i)
      const wUpper = Math.max(0, 1.0 - tFromWaist - tToNeck)
      rxScale =
        tFromWaist * bodyProfile.waistWidthScale +
        wUpper * bodyProfile.shoulderWidthScale +
        tToNeck * bodyProfile.neckScale
      rzFrontScale =
        tFromWaist * bodyProfile.waistDepthScale +
        wUpper * bodyProfile.chestDepthScale +
        tToNeck * bodyProfile.neckScale
      rzBackScale = rzFrontScale
      bustOffset = bodyProfile.bustContour * Math.exp(-Math.pow((i - 9.2) / 1.25, 2))
    } else {
      // Collar & slender neck (i=14..19)
      const tNeck = smoothstep(13.5, 15.2, i)
      rxScale = T.MathUtils.lerp(bodyProfile.shoulderWidthScale * 0.5 + bodyProfile.neckScale * 0.5, bodyProfile.neckScale, tNeck)
      rzFrontScale = bodyProfile.neckScale
      rzBackScale = bodyProfile.neckScale
    }

    // Keep ring 0 firmly seated on saddleTop; smoothly apply torsoScale from ring 1 upward
    const [sy, sz] = i === 0 ? [s.y, s.z] : scaleFromHip(s.y, s.z, ts)

    for (let j = 0; j < NR; j++) {
      const a = (j / NR) * Math.PI * 2
      const sinA = Math.sin(a)
      const cosA = Math.cos(a)
      let rx = s.rx * rxScale + s.hemStep
      let rz = (cosA >= 0 ? s.rzFront * rzFrontScale : s.rzBack * rzBackScale) + s.hemStep
      const backFactor = Math.max(0, -cosA)
      const frontFactor = Math.max(0, cosA)

      if (lumbarOffset > 0 && backFactor > 0) {
        // Gentle inward lumbar sweep on lower back flowing seamlessly into rounded glutes
        rz -= lumbarOffset * Math.pow(backFactor, 1.4)
      }
      if (bustOffset > 0 && frontFactor > 0.2) {
        const chestFull = Math.exp(-Math.pow((Math.abs(sinA) - 0.36) / 0.38, 2)) * Math.pow(frontFactor, 1.3)
        rz += bustOffset * chestFull
      }

      if (s.gluteSplit > 0 && backFactor > 0) {
        const cleft = Math.exp(-Math.pow(sinA / 0.22, 2)) * backFactor
        const cheek = Math.exp(-Math.pow((Math.abs(sinA) - 0.55) / 0.34, 2)) * backFactor
        rz *= 1 - s.gluteSplit * cleft + s.gluteSplit * 0.45 * cheek
      }
      if (s.spineGroove > 0 && backFactor > 0) {
        const groove = Math.exp(-Math.pow(sinA / 0.20, 2)) * backFactor
        const scapula = Math.exp(-Math.pow((Math.abs(sinA) - 0.55) / 0.35, 2)) * backFactor
        rz *= 1 - s.spineGroove * groove + s.spineGroove * 0.48 * scapula
      }
      if (s.chestFlat > 0 && frontFactor > 0) {
        const sternum = Math.exp(-Math.pow(sinA / 0.25, 2)) * frontFactor
        rz *= 1 - s.chestFlat * sternum
      }
      if (s.pocketBulge > 0 && backFactor > 0.45) {
        rz += s.pocketBulge * smoothstep(0.45, 0.72, backFactor)
      }
      if (s.jawSculpt > 0 && frontFactor > 0) {
        // Taper cheeks smoothly into a defined athletic jaw & chin
        const cheekHollow = Math.exp(-Math.pow((Math.abs(sinA) - 0.58) / 0.26, 2)) * frontFactor
        rx *= 1 - 0.16 * s.jawSculpt * cheekHollow
        const chinPeak = Math.exp(-Math.pow(sinA / 0.28, 2)) * frontFactor
        rz += 0.008 * s.jawSculpt * chinPeak
      }
      if (s.lipIndent > 0 && frontFactor > 0.65) {
        const philtrum = Math.exp(-Math.pow(sinA / 0.30, 2)) * frontFactor
        rz -= s.lipIndent * philtrum
      }
      if (s.noseBump > 0 && frontFactor > 0.70) {
        const nose = Math.exp(-Math.pow(sinA / 0.16, 2)) * Math.pow(frontFactor, 3)
        rz += s.noseBump * nose
      }

      const localX = sinA * rx
      const localZ = cosA * rz
      const wx = localX
      const wy = sy - localZ * sp
      const wz = sz + localZ * cp
      ring.push(addVert(new T.Vector3(wx, wy, wz), s.weights))
    }
    torsoRings.push(ring)
  }

  const ARM_I0 = 10
  const ARM_I1 = 13
  const ARM_L_J0 = 5
  const ARM_L_J1 = 11
  const ARM_R_J0 = 21
  const ARM_R_J1 = 27

  const isArmholeQuad = (i: number, j: number): boolean =>
    i >= ARM_I0 && i < ARM_I1 && (
      (j >= ARM_L_J0 && j < ARM_L_J1) ||
      (j >= ARM_R_J0 && j < ARM_R_J1)
    )

  for (let i = 0; i < torsoStations.length - 1; i++) {
    const mat = torsoStations[i + 1].matBelow
    const v0 = i === 3 && mat === MAT_JERSEY ? 0.0 : torsoStations[i].vGarment
    const v1 = torsoStations[i + 1].vGarment

    for (let j = 0; j < NR; j++) {
      if (isArmholeQuad(i, j)) continue
      const jNext = (j + 1) % NR
      const u0 = j / NR
      const u1 = (j + 1) / NR

      faces.push({
        a: torsoRings[i][j],
        b: torsoRings[i][jNext],
        c: torsoRings[i + 1][jNext],
        d: torsoRings[i + 1][j],
        uvA: [u0, v0],
        uvB: [u1, v0],
        uvC: [u1, v1],
        uvD: [u0, v1],
        mat
      })
    }
  }

  // =========================================================================
  // 2. WELDED BIFURCATED LEGS (22 evenly-distributed verts -> silky round 360°!)
  // =========================================================================
  // 5 evenly spaced crotch/saddle bridge vertices split the 32-vert pelvis ring into
  // two 22-vert closed loops with dense, balanced inner-thigh & inner-knee topology!
  const pelvisBase = torsoRings[0]
  const pFront = verts[pelvisBase[0]].pos
  const pRear = verts[pelvisBase[16]].pos
  const bridgeVerts: number[] = []
  const BRIDGE_COUNT = 5
  for (let b = 1; b <= BRIDGE_COUNT; b++) {
    const t = b / (BRIDGE_COUNT + 1) // 0=front -> 1=rear
    const pos = pFront.clone().lerp(pRear, t)
    pos.y = 0.966 - Math.sin(t * Math.PI) * 0.008
    bridgeVerts.push(addVert(pos, [[BONE.Pelvis, 1.0]]))
  }

  // Left loop (22 verts): front(0) -> outer left(1..15) -> rear(16) -> bridge rear-to-front
  const legLoopL: number[] = []
  for (let j = 0; j <= 16; j++) legLoopL.push(pelvisBase[j])
  for (let b = BRIDGE_COUNT - 1; b >= 0; b--) legLoopL.push(bridgeVerts[b])

  // Right loop (22 verts): front(0) -> bridge front-to-rear -> rear(16) -> outer right(17..31)
  const legLoopR: number[] = [pelvisBase[0], ...bridgeVerts]
  for (let j = 16; j < NR; j++) legLoopR.push(pelvisBase[j])

  const NL = legLoopL.length // 22

  function buildLeg(
    sign: number,
    startLoop: number[],
    legPose: ReturnType<typeof solveRestLeg>,
    thighBone: number,
    shinBone: number,
    footBone: number
  ) {
    const thighDir = legPose.knee.clone().sub(legPose.hip).normalize()
    const shinDir = legPose.ankle.clone().sub(legPose.knee).normalize()
    const fwdZ = new T.Vector3(0, 0, 1)

    const legFrame = (dir: T.Vector3) => {
      const rightX = new T.Vector3().crossVectors(dir, fwdZ).normalize()
      if (rightX.x < 0) rightX.negate()
      const frontZ = new T.Vector3().crossVectors(rightX, dir).normalize()
      if (frontZ.z < 0) frontZ.negate()
      return { rightX, frontZ }
    }

    const tf = legFrame(thighDir)
    const sf = legFrame(shinDir)

    // Compute UNIFORM circular angles around 360° aligned directly with the start loop's
    // cardinal orientation (m=0 front-medial, outer flank mid-loop, rear opposite) —
    // ZERO flat chord on the inner thigh/knee/calf!
    const uniformAngles: number[] = []
    for (let m = 0; m < NL; m++) {
      // Both loops march monotonically clockwise (+angle from +Z toward +X -> -Z -> -X):
      // Left (sign=+1): m=0 front-inner (-0.55 rad), m=8 outer +X (+pi/2), m=16 rear-inner (+4.0 rad), m=19 inner -X (+3pi/2)
      // Right (sign=-1): m=0 front-inner (+0.55 rad), m=3 inner +X (+pi/2), m=6 rear-inner (+2.3 rad), m=14 outer -X (+3pi/2)
      const ang = (sign > 0 ? -0.55 : 0.55) + (m / NL) * Math.PI * 2
      uniformAngles.push(ang)
    }

    type LegRingSpec = {
      center: T.Vector3
      rightX: T.Vector3
      frontZ: T.Vector3
      rx: number
      rzFront: number
      rzBack: number
      zOffset: number
      calfSplit: number
      patella: number
      hemStep: number
      blendFromStart: number
      mat: number
      vUV: number
      weights: readonly [number, number][]
    }

    const specs: LegRingSpec[] = []

    // Athletic road cyclist quads & hamstrings (t = 0.06 .. 0.86)
    const thighSamples: readonly [number, number, number, number, number, number, number][] = [
      // [t, rx, rzFront, rzBack, zOff, blendStart, vBib]
      [0.06, 0.092, 0.102, 0.104, -0.004, 0.42, 0.54],
      [0.16, 0.090, 0.100, 0.098, 0.000, 0.10, 0.45],
      [0.28, 0.086, 0.096, 0.092, 0.004, 0.0, 0.35],
      [0.42, 0.081, 0.090, 0.084, 0.006, 0.0, 0.25],
      [0.56, 0.075, 0.082, 0.076, 0.005, 0.0, 0.16],
      [0.68, 0.069, 0.074, 0.068, 0.003, 0.0, 0.08],
      // Crisp laser-cut silicone bib leg gripper cuff (~75% down thigh)
      [0.75, 0.065, 0.070, 0.064, 0.002, 0.0, 0.00],
      // Bare sculpted lower quadriceps / vastus medialis above kneecap
      [0.82, 0.061, 0.066, 0.060, 0.002, 0.0, 0.18],
      [0.88, 0.058, 0.063, 0.057, 0.003, 0.0, 0.28]
    ]

    for (const [t, rx, rzF, rzB, zOff, blendStart, vUV] of thighSamples) {
      const center = legPose.hip.clone().lerp(legPose.knee, t)
      const wPelvis = t < 0.24 ? (1 - smoothstep(0.0, 0.24, t)) * 0.52 : 0
      const wShin = t > 0.84 ? smoothstep(0.84, 1.0, t) * 0.18 : 0
      const wThigh = Math.max(0.01, 1 - wPelvis - wShin)
      const isBib = t <= 0.75
      const hemStep = Math.abs(t - 0.75) < 0.01 ? 0.0018 : 0
      const thighScale = T.MathUtils.lerp(
        0.5 * (bodyProfile.hipWidthScale + bodyProfile.thighGirthScale),
        bodyProfile.thighGirthScale,
        smoothstep(0.0, 0.28, t)
      )
      specs.push({
        center,
        rightX: tf.rightX,
        frontZ: tf.frontZ,
        rx: rx * thighScale,
        rzFront: rzF * thighScale,
        rzBack: rzB * thighScale,
        zOffset: zOff,
        calfSplit: 0,
        patella: t >= 0.86 ? 0.30 : 0,
        hemStep,
        blendFromStart: blendStart,
        mat: isBib ? MAT_BIB : MAT_SKIN,
        vUV,
        weights: [[BONE.Pelvis, wPelvis], [thighBone, wThigh], [shinBone, wShin]]
      })
    }

    // 5 dense, Bezier-rounded KNEE rings with silky Thigh <-> Shin blending (eliminates rear crease & front corner!)
    const kneeP0 = legPose.knee.clone().addScaledVector(thighDir, -0.058)
    const kneeP1 = legPose.knee.clone()
    const kneeP2 = legPose.knee.clone().addScaledVector(shinDir, 0.058)
    const kneeRings: readonly [number, number, number, number, number, number, number][] = [
      // [s in 0..1 along quadratic Bezier knee arc, rx, rzF, rzB, wShin, patella, vSkin]
      [0.08, 0.057, 0.062, 0.056, 0.08, 0.35, 0.34],
      [0.28, 0.056, 0.063, 0.056, 0.25, 0.78, 0.39],
      [0.50, 0.056, 0.064, 0.056, 0.50, 1.00, 0.44],
      [0.72, 0.055, 0.060, 0.056, 0.75, 0.65, 0.49],
      [0.92, 0.054, 0.056, 0.056, 0.92, 0.25, 0.54]
    ]
    for (const [s, rx, rzF, rzB, wShin, patella, vSkin] of kneeRings) {
      const omt = 1 - s
      const center = new T.Vector3()
        .addScaledVector(kneeP0, omt * omt)
        .addScaledVector(kneeP1, 2 * omt * s)
        .addScaledVector(kneeP2, s * s)
      // Exact quadratic Bezier tangent for twist-free continuous cross-section orientation!
      const tangent = new T.Vector3()
        .addScaledVector(kneeP1.clone().sub(kneeP0), 2 * omt)
        .addScaledVector(kneeP2.clone().sub(kneeP1), 2 * s)
        .normalize()
      const frame = legFrame(tangent)
      const kneeScale = T.MathUtils.lerp(bodyProfile.thighGirthScale, bodyProfile.calfGirthScale, s)
      specs.push({
        center,
        rightX: frame.rightX,
        frontZ: frame.frontZ,
        rx: rx * kneeScale,
        rzFront: rzF * kneeScale,
        rzBack: rzB * kneeScale,
        zOffset: 0.005 * Math.sin(s * Math.PI),
        calfSplit: 0,
        patella,
        hemStep: 0,
        blendFromStart: 0,
        mat: MAT_SKIN,
        vUV: vSkin,
        weights: [[thighBone, 1 - wShin], [shinBone, wShin]]
      })
    }

    // Athletic cyclist gastrocnemius calf -> Achilles -> Ribbed White Aero Sock -> Ankle!
    const shinSamples: readonly [number, number, number, number, number, number, number, number][] = [
      // [t (along knee->ankle), rx, rzFront, rzBack, zOff, calfSplit, isSock, vUV]
      [0.16, 0.054, 0.052, 0.060, -0.004, 0.35, 0, 0.60],
      [0.27, 0.060, 0.052, 0.072, -0.011, 0.90, 0, 0.70],
      [0.38, 0.061, 0.050, 0.073, -0.012, 1.00, 0, 0.80],
      [0.50, 0.054, 0.047, 0.063, -0.009, 0.55, 0, 0.89],
      [0.60, 0.047, 0.044, 0.052, -0.005, 0.15, 0, 0.97],
      // Aero ribbed white cycling sock cuff (~16 cm above ankle!)
      [0.62, 0.0475, 0.0445, 0.0525, -0.005, 0.08, 1, 1.00],
      [0.72, 0.042, 0.042, 0.047, -0.003, 0.0, 1, 0.76],
      [0.84, 0.038, 0.040, 0.043, -0.002, 0.0, 1, 0.46],
      [0.94, 0.037, 0.040, 0.042, -0.001, 0.0, 1, 0.22],
      // Ankle & seamless tuck inside road shoe collar
      [1.00, 0.038, 0.042, 0.042, 0.000, 0.0, 1, 0.08],
      [1.05, 0.034, 0.038, 0.038, 0.002, 0.0, 1, 0.00]
    ]

    for (const [t, rx, rzF, rzB, zOff, calfSplit, isSock, vUV] of shinSamples) {
      const center = legPose.knee.clone().lerp(legPose.ankle, t)
      const wFoot = t > 0.88 ? smoothstep(0.88, 1.04, t) : 0
      const wShin = 1 - wFoot
      // Blend calf girth smoothly toward 1.0 at the ankle collar so sock always enters the shoe seamlessly
      const shinScale = T.MathUtils.lerp(bodyProfile.calfGirthScale, 1.0, smoothstep(0.82, 1.0, t))
      specs.push({
        center,
        rightX: sf.rightX,
        frontZ: sf.frontZ,
        rx: rx * shinScale,
        rzFront: rzF * shinScale,
        rzBack: rzB * shinScale,
        zOffset: zOff,
        calfSplit,
        patella: 0,
        hemStep: Math.abs(t - 0.62) < 0.005 ? 0.0016 : 0,
        blendFromStart: 0,
        mat: isSock ? MAT_SOCK : MAT_SKIN,
        vUV,
        weights: [[shinBone, wShin], [footBone, wFoot]]
      })
    }

    const legRings: number[][] = [startLoop]
    for (let k = 0; k < specs.length; k++) {
      const sp = specs[k]
      const ring: number[] = []
      for (let m = 0; m < NL; m++) {
        const ang = uniformAngles[m]
        const sinA = Math.sin(ang)
        const cosA = Math.cos(ang)
        const backF = Math.max(0, -cosA)
        const frontF = Math.max(0, cosA)

        let rx = sp.rx + sp.hemStep
        let rz = (cosA >= 0 ? sp.rzFront : sp.rzBack) + sp.hemStep

        if (sp.calfSplit > 0 && backF > 0) {
          const split = Math.exp(-Math.pow(sinA / 0.28, 2)) * backF
          const head = Math.exp(-Math.pow((Math.abs(sinA) - 0.52) / 0.36, 2)) * backF
          rz *= 1 - 0.07 * sp.calfSplit * split + 0.10 * sp.calfSplit * head
        }
        if (sp.patella > 0) {
          const cap = Math.exp(-Math.pow(sinA / 0.44, 2)) * frontF
          const backHollow = Math.exp(-Math.pow(sinA / 0.38, 2)) * backF
          rz += 0.006 * sp.patella * cap - 0.003 * sp.patella * backHollow
        }
        if (sp.mat === MAT_BIB && frontF > 0) {
          rx *= 1 + 0.04 * frontF
        }

        const sculpted = sp.center.clone()
          .addScaledVector(sp.rightX, sinA * rx)
          .addScaledVector(sp.frontZ, cosA * rz + sp.zOffset)

        if (sp.blendFromStart > 0) {
          const startPos = verts[startLoop[m]].pos
          sculpted.lerp(new T.Vector3(startPos.x, sculpted.y, startPos.z), sp.blendFromStart)
        }
        ring.push(addVert(sculpted, sp.weights))
      }
      legRings.push(ring)
    }

    for (let k = 0; k < specs.length; k++) {
      const r0 = legRings[k]
      const r1 = legRings[k + 1]
      const mat = specs[k].mat
      const v0 = k === 0
        ? 0.58
        : specs[k - 1].mat === mat
          ? specs[k - 1].vUV
          : mat === MAT_SOCK ? 1.0 : 0.0
      const v1 = specs[k].vUV

      for (let m = 0; m < NL; m++) {
        const mNext = (m + 1) % NL
        const u0 = m / NL
        const u1 = (m + 1) / NL
        faces.push({
          a: r0[m],
          b: r1[m],
          c: r1[mNext],
          d: r0[mNext],
          uvA: [u0, v0],
          uvB: [u0, v1],
          uvC: [u1, v1],
          uvD: [u1, v0],
          mat
        })
      }
    }

    const lastRing = legRings[legRings.length - 1]
    const capPos = legPose.ankle.clone().addScaledVector(shinDir, 0.024)
    const capVert = addVert(capPos, [[footBone, 1.0]])
    for (let m = 0; m < NL; m++) {
      const mNext = (m + 1) % NL
      faces.push({
        a: lastRing[m],
        b: capVert,
        c: capVert,
        d: lastRing[mNext],
        uvA: [0.5, 0],
        uvB: [0.5, 0],
        uvC: [0.5, 0],
        uvD: [0.5, 0],
        mat: MAT_SOCK
      })
    }
  }

  buildLeg(1, legLoopL, restLegL, BONE.ThighL, BONE.ShinL, BONE.FootL)
  buildLeg(-1, legLoopR, restLegR, BONE.ThighR, BONE.ShinR, BONE.FootR)

  // =========================================================================
  // 3. WELDED ATHLETIC ARMS (Smooth Deltoid -> Sleeve -> 5-Ring Bent Elbow -> Wrist)
  // =========================================================================
  function collectArmholeLoop(sign: number): number[] {
    const j0 = sign > 0 ? ARM_L_J0 : ARM_R_J0
    const j1 = sign > 0 ? ARM_L_J1 : ARM_R_J1
    const loop: number[] = []
    for (let j = j0; j <= j1; j++) loop.push(torsoRings[ARM_I1][j])
    for (let i = ARM_I1 - 1; i >= ARM_I0; i--) loop.push(torsoRings[i][j1])
    for (let j = j1 - 1; j >= j0; j--) loop.push(torsoRings[ARM_I0][j])
    for (let i = ARM_I0 + 1; i < ARM_I1; i++) loop.push(torsoRings[i][j0])
    return loop // 18 vertices
  }

  function buildArm(
    sign: number,
    armPose: ReturnType<typeof solveArmIK>,
    shoulderBone: number,
    upperBone: number,
    foreBone: number,
    handBone: number
  ) {
    const startLoop = collectArmholeLoop(sign)
    const NA = startLoop.length // 18

    const upDir = armPose.elbow.clone().sub(armPose.shoulder).normalize()
    const foDir = armPose.hand.clone().sub(armPose.elbow).normalize()
    const lateralSign = new T.Vector3(sign, 0, 0)

    const armFrame = (dir: T.Vector3) => {
      const eOut = lateralSign.clone().addScaledVector(dir, -lateralSign.dot(dir)).normalize()
      const eUpFwd = new T.Vector3().crossVectors(dir, eOut).normalize()
      if (sign < 0) eUpFwd.negate()
      return { eSide: eOut, eUp: eUpFwd }
    }

    const uf = armFrame(upDir)
    const ff = armFrame(foDir)

    const holeCenter = new T.Vector3()
    for (const vid of startLoop) holeCenter.add(verts[vid].pos)
    holeCenter.multiplyScalar(1 / NA)

    const startAngles: number[] = []
    for (let m = 0; m < NA; m++) {
      const ang = sign > 0 ? (m / NA) * Math.PI * 2 : ((6 - m) / NA) * Math.PI * 2
      startAngles.push(ang)
    }

    type ArmRingSpec = {
      center: T.Vector3
      eSide: T.Vector3
      eUp: T.Vector3
      rSide: number
      rUp: number
      blendStart: number
      hemStep: number
      mat: number
      vUV: number
      weights: readonly [number, number][]
    }

    const specs: ArmRingSpec[] = []

    // Smooth outward deltoid cap -> sculpted bicep/tricep -> crisp aero jersey sleeve cuff
    const deltoidAnchor = armPose.shoulder.clone().add(new T.Vector3(sign * 0.018, 0.004, -0.004))
    const upperSamples: readonly [number, number, number, number, number, number][] = [
      // [t, rSide, rUp, blendStart, isSleeve, vUV]
      [0.04, 0.064, 0.068, 0.25, 1, 0.54],
      [0.14, 0.061, 0.064, 0.05, 1, 0.45],
      [0.28, 0.056, 0.059, 0.0, 1, 0.33],
      [0.44, 0.051, 0.054, 0.0, 1, 0.20],
      [0.58, 0.048, 0.051, 0.0, 1, 0.08],
      // Laser-cut aero jersey sleeve hem
      [0.64, 0.048, 0.050, 0.0, 1, 0.00],
      // Athletic bare bicep/tricep emerging cleanly below sleeve
      [0.70, 0.045, 0.047, 0.0, 0, 0.16],
      [0.82, 0.043, 0.045, 0.0, 0, 0.28]
    ]

    for (const [t, rSide, rUp, blendStart, isSleeve, vUV] of upperSamples) {
      const basePt = holeCenter.clone().lerp(deltoidAnchor, Math.min(1, t * 5))
      const center = basePt.lerp(armPose.elbow, t)
      const wSpine = t < 0.26 ? (1 - smoothstep(0.0, 0.26, t)) * 0.62 : 0
      const wFore = t > 0.78 ? smoothstep(0.78, 1.0, t) * 0.22 : 0
      const wUpper = Math.max(0.01, 1 - wSpine - wFore)
      const armScale = bodyProfile.armGirthScale
      specs.push({
        center,
        eSide: uf.eSide,
        eUp: uf.eUp,
        rSide: rSide * armScale,
        rUp: rUp * armScale,
        blendStart,
        hemStep: Math.abs(t - 0.64) < 0.005 ? 0.0015 : 0,
        mat: isSleeve ? MAT_JERSEY : MAT_SKIN,
        vUV,
        weights: [[BONE.SpineUpper, wSpine], [shoulderBone, wSpine * 0.18], [upperBone, wUpper], [foreBone, wFore]]
      })
    }

    // 5 dense, Bezier-rounded ELBOW rings sweeping organically through the bent aero arm!
    const elbowP0 = armPose.elbow.clone().addScaledVector(upDir, -0.054)
    const elbowP1 = armPose.elbow.clone()
    const elbowP2 = armPose.elbow.clone().addScaledVector(foDir, 0.054)
    const elbowRings: readonly [number, number, number, number, number][] = [
      // [s in 0..1 along quadratic Bezier elbow curve, rSide, rUp, wFore, vUV]
      [0.08, 0.043, 0.045, 0.08, 0.34],
      [0.28, 0.043, 0.045, 0.26, 0.39],
      [0.50, 0.043, 0.046, 0.50, 0.44],
      [0.72, 0.044, 0.046, 0.74, 0.49],
      [0.92, 0.045, 0.046, 0.92, 0.54]
    ]
    for (const [s, rSide, rUp, wFore, vUV] of elbowRings) {
      const omt = 1 - s
      const center = new T.Vector3()
        .addScaledVector(elbowP0, omt * omt)
        .addScaledVector(elbowP1, 2 * omt * s)
        .addScaledVector(elbowP2, s * s)
      const tangent = new T.Vector3()
        .addScaledVector(elbowP1.clone().sub(elbowP0), 2 * omt)
        .addScaledVector(elbowP2.clone().sub(elbowP1), 2 * s)
        .normalize()
      const f = armFrame(tangent)
      const elbowScale = bodyProfile.armGirthScale
      specs.push({
        center,
        eSide: f.eSide,
        eUp: f.eUp,
        rSide: rSide * elbowScale,
        rUp: rUp * elbowScale,
        blendStart: 0,
        hemStep: 0,
        mat: MAT_SKIN,
        vUV,
        weights: [[upperBone, 1 - wFore], [foreBone, wFore]]
      })
    }

    // Sculpted athletic forearm (brachioradialis fullness -> sleek oval wrist into glove cuff)
    const foreSamples: readonly [number, number, number, number][] = [
      [0.18, 0.045, 0.046, 0.60],
      [0.34, 0.042, 0.043, 0.68],
      [0.54, 0.037, 0.038, 0.78],
      [0.74, 0.031, 0.033, 0.87],
      [0.88, 0.028, 0.030, 0.94],
      [0.98, 0.026, 0.028, 1.00]
    ]
    for (const [t, rSide, rUp, vUV] of foreSamples) {
      const center = armPose.elbow.clone().lerp(armPose.hand, t)
      const wHand = t > 0.82 ? smoothstep(0.82, 0.98, t) : 0
      const foreScale = T.MathUtils.lerp(bodyProfile.armGirthScale, 0.88 + 0.12 * bodyProfile.armGirthScale, smoothstep(0.70, 1.0, t))
      specs.push({
        center,
        eSide: ff.eSide,
        eUp: ff.eUp,
        rSide: rSide * foreScale,
        rUp: rUp * foreScale,
        blendStart: 0,
        hemStep: 0,
        mat: MAT_SKIN,
        vUV,
        weights: [[foreBone, 1 - wHand], [handBone, wHand]]
      })
    }

    const armRings: number[][] = [startLoop]
    for (let k = 0; k < specs.length; k++) {
      const sp = specs[k]
      const ring: number[] = []
      for (let m = 0; m < NA; m++) {
        const ang = startAngles[m]
        const sA = Math.sin(ang)
        const cA = Math.cos(ang)
        const sculpted = sp.center.clone()
          .addScaledVector(sp.eSide, sA * (sp.rSide + sp.hemStep))
          .addScaledVector(sp.eUp, cA * (sp.rUp + sp.hemStep))

        if (sp.blendStart > 0) {
          sculpted.lerp(verts[startLoop[m]].pos, sp.blendStart)
        }
        ring.push(addVert(sculpted, sp.weights))
      }
      armRings.push(ring)
    }

    for (let k = 0; k < specs.length; k++) {
      const r0 = armRings[k]
      const r1 = armRings[k + 1]
      const mat = specs[k].mat
      const v0 = k === 0
        ? 0.56
        : specs[k - 1].mat === mat
          ? specs[k - 1].vUV
          : 0.0
      const v1 = specs[k].vUV

      for (let m = 0; m < NA; m++) {
        const mNext = (m + 1) % NA
        const u0 = mat === MAT_JERSEY ? 0.03 + (m / NA) * 0.14 : m / NA
        const u1 = mat === MAT_JERSEY ? 0.03 + ((m + 1) / NA) * 0.14 : (m + 1) / NA
        faces.push({
          a: r0[m],
          b: r1[m],
          c: r1[mNext],
          d: r0[mNext],
          uvA: [u0, v0],
          uvB: [u0, v1],
          uvC: [u1, v1],
          uvD: [u1, v0],
          mat
        })
      }
    }

    const lastRing = armRings[armRings.length - 1]
    const cap = addVert(armPose.hand.clone(), [[handBone, 1.0]])
    for (let m = 0; m < NA; m++) {
      const mNext = (m + 1) % NA
      faces.push({
        a: lastRing[m],
        b: cap,
        c: cap,
        d: lastRing[mNext],
        uvA: [0.5, 1],
        uvB: [0.5, 1],
        uvC: [0.5, 1],
        uvD: [0.5, 1],
        mat: MAT_SKIN
      })
    }
  }

  buildArm(1, restArmL, BONE.ShoulderL, BONE.UpperArmL, BONE.ForearmL, BONE.HandL)
  buildArm(-1, restArmR, BONE.ShoulderR, BONE.UpperArmR, BONE.ForearmR, BONE.HandR)

  // =========================================================================
  // 4. PASS 1: UNIFIED SMOOTH AREA-WEIGHTED NORMALS ACROSS ALL JUNCTIONS
  // =========================================================================
  const e1 = new T.Vector3()
  const e2 = new T.Vector3()
  const fn = new T.Vector3()

  const accumTriNormal = (i0: number, i1: number, i2: number) => {
    if (i0 === i1 || i1 === i2 || i0 === i2) return
    e1.subVectors(verts[i1].pos, verts[i0].pos)
    e2.subVectors(verts[i2].pos, verts[i0].pos)
    fn.crossVectors(e1, e2)
    if (fn.lengthSq() < 1e-14) return
    verts[i0].normal.add(fn)
    verts[i1].normal.add(fn)
    verts[i2].normal.add(fn)
  }

  for (const f of faces) {
    accumTriNormal(f.a, f.b, f.c)
    accumTriNormal(f.a, f.c, f.d)
  }
  for (const v of verts) {
    if (v.normal.lengthSq() > 1e-12) v.normal.normalize()
    else v.normal.set(0, 1, 0)
  }

  // =========================================================================
  // 5. PASS 2: EMIT MATERIAL-GROUPED BUFFERGEOMETRY WITH CLEAN UVS & SKINNING
  // =========================================================================
  const positions: number[] = []
  const normals: number[] = []
  const uvs: number[] = []
  const skinIndices: number[] = []
  const skinWeights: number[] = []
  const indices: number[] = []

  const matBuckets: QuadFace[][] = [[], [], [], [], []]
  for (const f of faces) matBuckets[f.mat].push(f)

  const geometry = new T.BufferGeometry()

  for (let matIdx = 0; matIdx < matBuckets.length; matIdx++) {
    const bucket = matBuckets[matIdx]
    if (!bucket.length) continue
    const indexStart = indices.length
    const vertMap = new Map<string, number>()

    const emitVert = (logicalId: number, uv: [number, number]): number => {
      const key = `${logicalId}_${Math.round(uv[0] * 10000)}_${Math.round(uv[1] * 10000)}`
      const existing = vertMap.get(key)
      if (existing !== undefined) return existing
      const lv = verts[logicalId]
      const outIdx = positions.length / 3
      positions.push(lv.pos.x, lv.pos.y, lv.pos.z)
      normals.push(lv.normal.x, lv.normal.y, lv.normal.z)
      uvs.push(uv[0], uv[1])
      skinIndices.push(lv.bIdx[0], lv.bIdx[1], lv.bIdx[2], lv.bIdx[3])
      skinWeights.push(lv.bWgt[0], lv.bWgt[1], lv.bWgt[2], lv.bWgt[3])
      vertMap.set(key, outIdx)
      return outIdx
    }

    for (const f of bucket) {
      const ia = emitVert(f.a, f.uvA)
      const ib = emitVert(f.b, f.uvB)
      const ic = emitVert(f.c, f.uvC)
      const id = emitVert(f.d, f.uvD)
      if (ia !== ib && ib !== ic && ia !== ic) indices.push(ia, ib, ic)
      if (ia !== ic && ic !== id && ia !== id) indices.push(ia, ic, id)
    }

    const indexCount = indices.length - indexStart
    if (indexCount > 0) geometry.addGroup(indexStart, indexCount, matIdx)
  }

  geometry.setAttribute('position', new T.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('normal', new T.Float32BufferAttribute(normals, 3))
  geometry.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2))
  geometry.setAttribute('skinIndex', new T.Uint16BufferAttribute(skinIndices, 4))
  geometry.setAttribute('skinWeight', new T.Float32BufferAttribute(skinWeights, 4))
  geometry.setIndex(indices)
  geometry.computeBoundingSphere()

  const materialArray: T.Material[] = [
    materials.jersey,
    materials.bib,
    materials.skin,
    materials.sock,
    materials.hair
  ]

  const mesh = new T.SkinnedMesh(geometry, materialArray)
  mesh.name = 'CyclistBody'
  mesh.castShadow = true
  mesh.receiveShadow = true
  mesh.frustumCulled = false

  const skeleton = new T.Skeleton(bones)
  mesh.add(bones[0])
  mesh.updateMatrixWorld(true)
  mesh.bind(skeleton)

  return {
    mesh,
    skeleton,
    bones,
    restLocalQuats,
    restLocalPositions,
    restFootPitch,
    bodyProfile
  }
}

/**
 * Bind a pre-sculpted Blender unified CyclistBody BufferGeometry (5 material groups:
 * [0: jersey, 1: bib, 2: skin, 3: sock, 4: headSkin] with welded neck-to-head mesh)
 * directly to the exact 21-bone real-time IK skeleton for `bodyProfile`.
 */
export function createCyclistBodyFromGeometry(
  geometry: T.BufferGeometry,
  materials: CyclistMaterials,
  bodyProfile: RiderBodyProfile = DEFAULT_RIDER_BODY_PROFILE
): CyclistBodyRig {
  const skelData = buildSkeleton(bodyProfile)
  const { bones, restLocalQuats, restLocalPositions, restFootPitch } = skelData

  const materialArray: T.Material[] = [
    materials.jersey,
    materials.bib,
    materials.skin,
    materials.sock,
    materials.headSkin
  ]

  const mesh = new T.SkinnedMesh(geometry, materialArray)
  mesh.name = 'CyclistBody'
  mesh.castShadow = true
  mesh.receiveShadow = true
  mesh.frustumCulled = false

  const skeleton = new T.Skeleton(bones)
  mesh.add(bones[0])
  mesh.updateMatrixWorld(true)
  mesh.bind(skeleton)

  return {
    mesh,
    skeleton,
    bones,
    restLocalQuats,
    restLocalPositions,
    restFootPitch,
    bodyProfile
  }
}
