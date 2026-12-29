import type { RiderBodyProfileId } from '../../../../shared/riderAppearance'
import {
  forearmLength,
  hipHalfWidth,
  shinLength,
  thighLength,
  upperArmLength
} from '../cyclistKinematics'

export type { RiderBodyProfileId }

export type RiderGender = 'male' | 'female'

export type RiderHairStyle = 'short' | 'ponytail-dark' | 'ponytail-brown' | 'braid-dark'

export type RiderBodyProfile = {
  readonly id: RiderBodyProfileId
  readonly label: string
  readonly gender: RiderGender
  readonly heightCm: number
  readonly weightKg: number
  readonly hairStyle: RiderHairStyle
  /** Overall bike + rider frame-size scale (keeps Y=0 grounded & exact local IK lock). */
  readonly frameScale: number
  /** Proportional spine/torso length scale (1.0 = M2 Standard). */
  readonly torsoScale: number
  /** Skeleton bone segment lengths (metres, local to rig). */
  readonly thighLength: number
  readonly shinLength: number
  readonly upperArmLength: number
  readonly forearmLength: number
  readonly hipHalfWidth: number
  /** Cross-sectional anatomical proportions (1.0 = M2 Standard, zero host regression). */
  readonly shoulderWidthScale: number
  readonly chestDepthScale: number
  readonly waistWidthScale: number
  readonly waistDepthScale: number
  readonly hipWidthScale: number
  readonly gluteDepthScale: number
  /** Smooth feminine lumbar arch & bust sculpting (0 for male builds). */
  readonly lumbarCurve: number
  readonly bustContour: number
  readonly thighGirthScale: number
  readonly calfGirthScale: number
  readonly armGirthScale: number
  readonly neckScale: number
  readonly headScale: number
}

export const RIDER_BODY_PROFILES: Readonly<Record<RiderBodyProfileId, RiderBodyProfile>> = {
  'm1-climber': {
    id: 'm1-climber',
    label: '男 · 爬坡瘦削 (172cm / 58kg)',
    gender: 'male',
    heightCm: 172,
    weightKg: 58,
    hairStyle: 'short',
    frameScale: 0.975,
    torsoScale: 0.97,
    thighLength: thighLength * 0.995,
    shinLength: shinLength * 0.995,
    upperArmLength: upperArmLength * 0.985,
    forearmLength: forearmLength * 0.985,
    hipHalfWidth: hipHalfWidth * 0.94,
    shoulderWidthScale: 0.90,
    chestDepthScale: 0.90,
    waistWidthScale: 0.88,
    waistDepthScale: 0.90,
    hipWidthScale: 0.93,
    gluteDepthScale: 0.92,
    lumbarCurve: 0,
    bustContour: 0,
    thighGirthScale: 0.86,
    calfGirthScale: 0.85,
    armGirthScale: 0.84,
    neckScale: 0.92,
    headScale: 0.98
  },
  'm2-standard': {
    id: 'm2-standard',
    label: '男 · 全能标准 (178cm / 70kg)',
    gender: 'male',
    heightCm: 178,
    weightKg: 70,
    hairStyle: 'short',
    frameScale: 1.0,
    torsoScale: 1.0,
    thighLength,
    shinLength,
    upperArmLength,
    forearmLength,
    hipHalfWidth,
    shoulderWidthScale: 1.0,
    chestDepthScale: 1.0,
    waistWidthScale: 1.0,
    waistDepthScale: 1.0,
    hipWidthScale: 1.0,
    gluteDepthScale: 1.0,
    lumbarCurve: 0,
    bustContour: 0,
    thighGirthScale: 1.0,
    calfGirthScale: 1.0,
    armGirthScale: 1.0,
    neckScale: 1.0,
    headScale: 1.0
  },
  'm3-sprinter': {
    id: 'm3-sprinter',
    label: '男 · 冲刺健硕 (184cm / 84kg)',
    gender: 'male',
    heightCm: 184,
    weightKg: 84,
    hairStyle: 'short',
    frameScale: 1.035,
    torsoScale: 1.045,
    thighLength: thighLength * 1.015,
    shinLength: shinLength * 1.015,
    upperArmLength: upperArmLength * 1.03,
    forearmLength: forearmLength * 1.03,
    hipHalfWidth: hipHalfWidth * 1.05,
    shoulderWidthScale: 1.13,
    chestDepthScale: 1.12,
    waistWidthScale: 1.09,
    waistDepthScale: 1.09,
    hipWidthScale: 1.07,
    gluteDepthScale: 1.08,
    lumbarCurve: 0,
    bustContour: 0,
    thighGirthScale: 1.15,
    calfGirthScale: 1.14,
    armGirthScale: 1.16,
    neckScale: 1.09,
    headScale: 1.02
  },
  'f1-climber': {
    id: 'f1-climber',
    label: '女 · 爬坡纤细 (160cm / 48kg)',
    gender: 'female',
    heightCm: 160,
    weightKg: 48,
    hairStyle: 'ponytail-dark',
    frameScale: 0.915,
    torsoScale: 0.92,
    thighLength: thighLength * 0.992,
    shinLength: shinLength * 0.992,
    upperArmLength: upperArmLength * 0.975,
    forearmLength: forearmLength * 0.975,
    hipHalfWidth: hipHalfWidth * 0.98,
    shoulderWidthScale: 0.79,
    chestDepthScale: 0.90,
    waistWidthScale: 0.79,
    waistDepthScale: 0.86,
    hipWidthScale: 1.02,
    gluteDepthScale: 1.05,
    lumbarCurve: 0.007,
    bustContour: 0.010,
    thighGirthScale: 0.84,
    calfGirthScale: 0.80,
    armGirthScale: 0.76,
    neckScale: 0.84,
    headScale: 0.95
  },
  'f2-athletic': {
    id: 'f2-athletic',
    label: '女 · 运动标准 (167cm / 56kg)',
    gender: 'female',
    heightCm: 167,
    weightKg: 56,
    hairStyle: 'ponytail-brown',
    frameScale: 0.95,
    torsoScale: 0.955,
    thighLength: thighLength * 0.996,
    shinLength: shinLength * 0.996,
    upperArmLength: upperArmLength * 0.99,
    forearmLength: forearmLength * 0.99,
    hipHalfWidth: hipHalfWidth * 1.01,
    shoulderWidthScale: 0.84,
    chestDepthScale: 0.94,
    waistWidthScale: 0.83,
    waistDepthScale: 0.90,
    hipWidthScale: 1.06,
    gluteDepthScale: 1.09,
    lumbarCurve: 0.008,
    bustContour: 0.012,
    thighGirthScale: 0.92,
    calfGirthScale: 0.88,
    armGirthScale: 0.82,
    neckScale: 0.88,
    headScale: 0.97
  },
  'f3-tall': {
    id: 'f3-tall',
    label: '女 · 高挑力量 (174cm / 64kg)',
    gender: 'female',
    heightCm: 174,
    weightKg: 64,
    hairStyle: 'braid-dark',
    frameScale: 0.985,
    torsoScale: 0.985,
    thighLength: thighLength * 1.008,
    shinLength: shinLength * 1.008,
    upperArmLength: upperArmLength * 1.005,
    forearmLength: forearmLength * 1.005,
    hipHalfWidth: hipHalfWidth * 1.02,
    shoulderWidthScale: 0.89,
    chestDepthScale: 0.96,
    waistWidthScale: 0.86,
    waistDepthScale: 0.92,
    hipWidthScale: 1.05,
    gluteDepthScale: 1.07,
    lumbarCurve: 0.007,
    bustContour: 0.011,
    thighGirthScale: 0.95,
    calfGirthScale: 0.91,
    armGirthScale: 0.86,
    neckScale: 0.90,
    headScale: 0.98
  }
}

export const RIDER_BODY_PROFILE_LIST: readonly RiderBodyProfile[] = [
  RIDER_BODY_PROFILES['m1-climber'],
  RIDER_BODY_PROFILES['m2-standard'],
  RIDER_BODY_PROFILES['m3-sprinter'],
  RIDER_BODY_PROFILES['f1-climber'],
  RIDER_BODY_PROFILES['f2-athletic'],
  RIDER_BODY_PROFILES['f3-tall']
]

export const DEFAULT_RIDER_BODY_PROFILE: RiderBodyProfile = RIDER_BODY_PROFILES['m2-standard']

export function resolveRiderBodyProfile(id?: RiderBodyProfileId): RiderBodyProfile {
  return (id && RIDER_BODY_PROFILES[id]) || DEFAULT_RIDER_BODY_PROFILE
}
