import * as T from 'three'
import { loadBundledGlb, parseBundledGlb } from './sceneAssets'
import { CYCLIST_BINARY_ASSETS_ENABLED, CYCLIST_SURFACE_URLS } from './cyclist/cyclistBinaryAssets'
import {
  assembleProceduralRoadBike,
  resolveSelectedRiderPack,
  shouldUseProceduralRiderPack,
  type RiderPackSelection
} from './cyclist/proceduralRiderAssembler'
import {
  alignSegmentFrame,
  createArmSolution,
  createLegSolution,
  incolorSsr56BikeFit,
  nearestCoastPhase,
  cyclekitLibraryBikeFit,
  postureCadence,
  posturePower,
  ridingPitch,
  proceduralBikeFit,
  shortestAngleDelta,
  solveArmIK,
  solveLegFromHip,
  solvePostureDynamics,
  type BikeFitProfile,
  type PostureDynamics
} from './cyclistKinematics'
import { configureBikeAtlas, createCyclistMaterials, type CyclistMaterials, type CyclistTextureQuality } from './cyclist/cyclistTextures'
import { BONE, createCyclistBody, createCyclistBodyFromGeometry } from './cyclist/cyclistBodyMesh'
import {
  getLoadedBlenderCyclistAssets,
  loadBlenderCyclistAssets,
  type BlenderCyclistAssetCache
} from './cyclist/blenderCyclistAssets'
import { DEFAULT_RIDER_BODY_PROFILE, resolveRiderBodyProfile, type RiderBodyProfile } from './cyclist/cyclistBodyProfile'
import {
  RIDER_BIKE_MODELS,
  resolveRiderAppearancePreference,
  type RiderAppearancePreset
} from './cyclist/riderAppearanceCatalog'
import { attachCyclingShoe, attachGlovedHand, attachHeadGear } from './cyclist/cyclistGear'

export const defaultBikeAsset = CYCLIST_SURFACE_URLS.defaultBikeAssetUrl
export const defaultBikeFit = CYCLIST_BINARY_ASSETS_ENABLED ? cyclekitLibraryBikeFit : proceduralBikeFit
export { incolorSsr56BikeFit, cyclekitLibraryBikeFit, proceduralBikeFit, type BikeFitProfile }

export type CyclistPoseOptions = {
  dt?: number
  cadenceRpm?: number
  powerWatts?: number
  isCoasting?: boolean
  leanAngle?: number
}

export type CyclistRig = {
  root: T.Group
  ready: Promise<void>
  pose(
    crank: number,
    wheel: number,
    dtOrOptions?: number | CyclistPoseOptions,
    cadenceRpm?: number,
    powerWatts?: number
  ): void
}

const X = new T.Vector3(1, 0, 0)
const Y = new T.Vector3(0, 1, 0)
const Z = new T.Vector3(0, 0, 1)
const TAU = Math.PI * 2
const catchupRadPerSec = 4

/** Local asset contract: metres, +Z forward, road origin, pivot names below.
 * An authored skin can replace crank-phase posing here without changing the scene.
 */
export async function loadCyclistGlb(url: string): Promise<CyclistRig> {
  const { scene, animations } = await parseBundledGlb(url)
  const crank = scene.getObjectByName('Crank')
  const front = scene.getObjectByName('FrontWheel')
  const rear = scene.getObjectByName('RearWheel')
  const cycle = animations.find(clip => clip.name === 'Pedal')
  if (!crank || !front || !rear || !cycle || cycle.duration <= 0) {
    disposeObjects(scene)
    throw new Error('GLB must contain Crank, FrontWheel, RearWheel and Pedal')
  }
  const mixer = new T.AnimationMixer(scene)
  mixer.clipAction(cycle).play()
  return {
    root: scene,
    ready: Promise.resolve(),
    pose(phase, wheel) {
      mixer.setTime((phase / TAU) * cycle.duration)
      crank.rotation.x = phase
      front.rotation.x = rear.rotation.x = wheel
    }
  }
}

export function disposeObjects(
  root: T.Object3D,
  externallyOwnedTextures?: ReadonlySet<T.Texture>,
  externallyOwnedMaterials?: ReadonlySet<T.Material>,
  externallyOwnedGeometries?: ReadonlySet<T.BufferGeometry>
): void {
  const geometries = new Set<T.BufferGeometry>()
  const materials = new Set<T.Material>()
  const textures = new Set<T.Texture>()
  root.traverse(object => {
    if (!(object instanceof T.Mesh || object instanceof T.Line)) return
    geometries.add(object.geometry)
    for (const material of [object.material].flat() as T.Material[]) materials.add(material)
    if (object instanceof T.SkinnedMesh) object.skeleton.dispose()
    if (object instanceof T.InstancedMesh) object.dispose()
  })
  for (const m of materials) {
    for (const value of Object.values(m)) if (value instanceof T.Texture) textures.add(value)
    if (!externallyOwnedMaterials?.has(m)) m.dispose()
  }
  textures.forEach(texture => {
    if (!externallyOwnedTextures?.has(texture) && !texture.userData?.sharedPlaceholder) texture.dispose()
  })
  geometries.forEach(geometry => {
    if (!externallyOwnedGeometries?.has(geometry) && !geometry.userData?.sharedBlenderAsset) {
      geometry.dispose()
    }
  })
}

type BikeHandle = {
  group: T.Object3D
  frontWheel: T.Object3D
  rearWheel: T.Object3D
  crank: T.Object3D
  pedalL?: T.Object3D | null
  pedalR?: T.Object3D | null
  pedalMode: 'world-pos' | 'crank-child'
}

function attachBlenderGearToHost(
  bones: readonly T.Bone[],
  materials: CyclistMaterials,
  bodyProfile: RiderBodyProfile,
  assets: BlenderCyclistAssetCache
): void {
  const mk = (geo: T.BufferGeometry, mat: T.Material, name: string, castShadow = true): T.Mesh => {
    const m = new T.Mesh(geo, mat)
    m.name = name
    m.castShadow = castShadow
    m.receiveShadow = true
    return m
  }

  // Keep Head bone scale at 1 so welded neck-to-head skinning never distorts; scale helmet/hair/sunglasses mount only!
  const headGearMount = new T.Group()
  headGearMount.name = 'HeadGearMount'
  if (bodyProfile.headScale !== 1) {
    headGearMount.scale.setScalar(bodyProfile.headScale)
  }
  headGearMount.add(
    mk(assets.gear.hairByStyle[bodyProfile.hairStyle], materials.hair, 'BlenderHair', true),
    mk(assets.gear.helmetShell, materials.helmetShell, 'BlenderHelmetShell', true),
    mk(assets.gear.helmetHardware, materials.helmetLiner, 'BlenderHelmetHardware', false),
    mk(assets.gear.sunglassLens, materials.sunglassLens, 'BlenderSunglassLens', false)
  )
  bones[BONE.Head].add(headGearMount)

  bones[BONE.HandL].add(mk(assets.gear.gloveL, materials.glove, 'BlenderGloveL', true))
  bones[BONE.HandR].add(mk(assets.gear.gloveR, materials.glove, 'BlenderGloveR', true))

  bones[BONE.FootL].add(
    mk(assets.gear.shoeUpperL, materials.shoeUpper, 'BlenderShoeUpperL', true),
    mk(assets.gear.shoeDetailL, materials.shoeCarbon, 'BlenderShoeDetailL', false)
  )
  bones[BONE.FootR].add(
    mk(assets.gear.shoeUpperR, materials.shoeUpper, 'BlenderShoeUpperR', true),
    mk(assets.gear.shoeDetailR, materials.shoeCarbon, 'BlenderShoeDetailR', false)
  )
}

function buildRealtimeCyclistRig(
  name: string,
  bike: BikeHandle,
  materials: CyclistMaterials & { ready: Promise<void> },
  fit: BikeFitProfile,
  bodyProfile: RiderBodyProfile = DEFAULT_RIDER_BODY_PROFILE,
  blenderAssets: BlenderCyclistAssetCache | null = getLoadedBlenderCyclistAssets()
): CyclistRig {
  const root = new T.Group()
  root.name = name

  const body = blenderAssets
    ? createCyclistBodyFromGeometry(blenderAssets.getBodyGeometry(bodyProfile.id), materials, bodyProfile)
    : createCyclistBody(materials, bodyProfile)
  // Prevent frustum-culling dropouts on extreme hairpins where skinned vertices extend past bind bounds.
  body.mesh.frustumCulled = false

  // Attach crafted anatomical & cycling gear directly to skeleton bones
  if (blenderAssets) {
    attachBlenderGearToHost(body.bones, materials, bodyProfile, blenderAssets)
  } else {
    attachHeadGear(body.bones[BONE.Head], materials, bodyProfile.hairStyle)
    if (bodyProfile.headScale !== 1) {
      body.bones[BONE.Head].scale.setScalar(bodyProfile.headScale)
    }
    attachGlovedHand(body.bones[BONE.HandL], 1, materials)
    attachGlovedHand(body.bones[BONE.HandR], -1, materials)
    attachCyclingShoe(body.bones[BONE.FootL], 1, materials)
    attachCyclingShoe(body.bones[BONE.FootR], -1, materials)
  }

  root.add(bike.group, body.mesh)
  if (bodyProfile.frameScale !== 1) {
    root.scale.setScalar(bodyProfile.frameScale)
  }

  // Persistent per-rig biomechanical state (zero allocation inside pose hot loop!)
  let breathTime = 0
  let coastBlend = 0
  let visualCrank = 0
  let crankOffset = 0
  let initialized = false

  const legL = createLegSolution()
  const legR = createLegSolution()
  const armL = createArmSolution()
  const armR = createArmSolution()
  const handTargetL = fit.hoodGrip(1)
  const handTargetR = fit.hoodGrip(-1)
  const legSpecs = [
    [1, legL, BONE.HipL, BONE.ThighL, BONE.ShinL, BONE.FootL, bike.pedalL ?? null],
    [-1, legR, BONE.HipR, BONE.ThighR, BONE.ShinR, BONE.FootR, bike.pedalR ?? null]
  ] as const
  const armSpecs = [
    [1, armL, handTargetL, BONE.ShoulderL, BONE.UpperArmL, BONE.ForearmL, BONE.HandL],
    [-1, armR, handTargetR, BONE.ShoulderR, BONE.UpperArmR, BONE.ForearmR, BONE.HandR]
  ] as const
  const dynamics: PostureDynamics = {
    pelvisRoll: 0,
    pelvisYaw: 0,
    spineLowerRoll: 0,
    spineUpperRoll: 0,
    spineUpperPitch: 0,
    shoulderSurge: 0,
    headRoll: 0,
    headYaw: 0
  }

  // Scratch math objects for zero-GC rig-local matrix chain
  const mPelvis = new T.Matrix4()
  const mSpineLower = new T.Matrix4()
  const mSpineUpper = new T.Matrix4()
  const mHip = new T.Matrix4()
  const mShoulder = new T.Matrix4()
  const vPos = new T.Vector3()
  const vScale = new T.Vector3()
  const qParent = new T.Quaternion()
  const qTarget = new T.Quaternion()
  const qParentInv = new T.Quaternion()
  const qDelta = new T.Quaternion()
  const qThigh = new T.Quaternion()
  const qShin = new T.Quaternion()
  const qUpperArm = new T.Quaternion()
  const qForearm = new T.Quaternion()
  const vHandAim = new T.Vector3()
  const eDelta = new T.Euler(0, 0, 0, 'YXZ')

  const { bones, restLocalQuats, restLocalPositions } = body

  function setSpineDelta(boneIdx: number, pitch: number, yaw: number, roll: number) {
    eDelta.set(pitch, yaw, roll, 'YXZ')
    qDelta.setFromEuler(eDelta)
    bones[boneIdx].quaternion.copy(restLocalQuats[boneIdx]).multiply(qDelta)
  }

  function applyLocalWorldQuat(
    boneIdx: number,
    parentRigQuat: T.Quaternion,
    targetRigQuat: T.Quaternion
  ) {
    qParentInv.copy(parentRigQuat).invert()
    bones[boneIdx].quaternion.copy(qParentInv).multiply(targetRigQuat)
  }

  function pose(
    crank: number,
    wheel: number,
    dtOrOptions?: number | CyclistPoseOptions,
    cadenceArg?: number,
    powerArg?: number
  ): void {
    let elapsed: number | undefined
    let cadenceRpm: number | undefined = cadenceArg
    let powerWatts: number | undefined = powerArg
    let explicitCoast: boolean | undefined
    let leanAngle = 0

    if (typeof dtOrOptions === 'number') {
      elapsed = dtOrOptions
    } else if (dtOrOptions && typeof dtOrOptions === 'object') {
      elapsed = dtOrOptions.dt
      cadenceRpm = dtOrOptions.cadenceRpm
      powerWatts = dtOrOptions.powerWatts
      explicitCoast = dtOrOptions.isCoasting
      leanAngle = Number.isFinite(dtOrOptions.leanAngle) ? dtOrOptions.leanAngle! : 0
    }

    const dt = elapsed !== undefined && Number.isFinite(elapsed) ? T.MathUtils.clamp(elapsed, 0, 0.1) : 0
    const effCadence = postureCadence(cadenceRpm)
    const effPower = posturePower(powerWatts)
    const isCoasting = explicitCoast ?? effCadence <= 1

    if (elapsed === undefined) {
      // A pose without timing can sample an arbitrary phase directly.
      coastBlend = isCoasting ? 1 : 0
      visualCrank = isCoasting ? nearestCoastPhase(crank) : crank
      crankOffset = shortestAngleDelta(crank, visualCrank)
    } else {
      breathTime += dt
      const coastTarget = isCoasting ? 1 : 0
      const blendRate = -Math.expm1(-dt / (isCoasting ? 0.42 : 0.18))
      coastBlend += (coastTarget - coastBlend) * blendRate
      if (!initialized) {
        visualCrank = crank
        crankOffset = 0
      } else if (isCoasting) {
        const levelTarget = nearestCoastPhase(visualCrank)
        visualCrank += shortestAngleDelta(visualCrank, levelTarget) * -Math.expm1(-dt / 0.38)
        crankOffset = shortestAngleDelta(crank, visualCrank)
      } else {
        // Follow the live crank while removing the coasting offset at a bounded rate.
        const step = catchupRadPerSec * dt
        crankOffset -= T.MathUtils.clamp(crankOffset, -step, step)
        visualCrank = crank + crankOffset
      }
    }
    initialized = true

    // Positive X rotation rolls a +Z-forward bicycle and drives the top crank forward.
    bike.frontWheel.rotation.x = wheel
    bike.rearWheel.rotation.x = wheel
    bike.crank.rotation.x = visualCrank
    if (bike.pedalMode === 'crank-child') {
      if (bike.pedalL) bike.pedalL.rotation.x = -visualCrank
      if (bike.pedalR) bike.pedalR.rotation.x = -visualCrank
    }

    // 1. Coordinated upper-body micro-dynamics (pelvis rock, counter-stabilized spine, breathing, gaze lock)
    solvePostureDynamics(
      visualCrank,
      breathTime,
      effCadence,
      effPower,
      coastBlend,
      leanAngle,
      dynamics
    )

    bones[BONE.Pelvis].position.copy(restLocalPositions[BONE.Pelvis])
    bones[BONE.Pelvis].position.y += fit.saddleDeltaY
    setSpineDelta(BONE.Pelvis, 0, dynamics.pelvisYaw, dynamics.pelvisRoll)
    setSpineDelta(BONE.SpineLower, 0, -dynamics.pelvisYaw * 0.45, dynamics.spineLowerRoll)
    bones[BONE.SpineUpper].position.copy(restLocalPositions[BONE.SpineUpper])
    bones[BONE.SpineUpper].position.z += dynamics.shoulderSurge
    setSpineDelta(
      BONE.SpineUpper,
      ridingPitch.upperBack + dynamics.spineUpperPitch,
      -dynamics.pelvisYaw * 0.55,
      dynamics.spineUpperRoll
    )
    setSpineDelta(BONE.Neck, ridingPitch.neck - dynamics.spineUpperPitch * 0.65, dynamics.headYaw * 0.35, dynamics.headRoll * 0.35)
    setSpineDelta(BONE.Head, ridingPitch.head - dynamics.spineUpperPitch * 0.35, dynamics.headYaw * 0.65, dynamics.headRoll * 0.65)

    // Compute exact rig-local transforms down the spine chain (completely invariant to scene road heading/lean!)
    bones[BONE.Pelvis].updateMatrix()
    mPelvis.copy(bones[BONE.Pelvis].matrix)
    bones[BONE.SpineLower].updateMatrix()
    mSpineLower.multiplyMatrices(mPelvis, bones[BONE.SpineLower].matrix)
    bones[BONE.SpineUpper].updateMatrix()
    mSpineUpper.multiplyMatrices(mSpineLower, bones[BONE.SpineUpper].matrix)

    // 2. Strict forward-bending 2-bone Leg IK + dynamic ankling + cleat-to-pedal lock
    for (let i = 0; i < legSpecs.length; i++) {
      const [sign, sol, hipIdx, thighIdx, shinIdx, footIdx, pedalMesh] = legSpecs[i]
      bones[hipIdx].updateMatrix()
      mHip.multiplyMatrices(mPelvis, bones[hipIdx].matrix)
      mHip.decompose(vPos, qParent, vScale)

      solveLegFromHip(vPos, sign, visualCrank, sol, coastBlend, fit, bodyProfile)

      alignSegmentFrame(qThigh, sol.hip, sol.knee, Z)
      applyLocalWorldQuat(thighIdx, qParent, qThigh)

      alignSegmentFrame(qShin, sol.knee, sol.ankle, Z)
      applyLocalWorldQuat(shinIdx, qThigh, qShin)

      qTarget.setFromAxisAngle(X, sol.flex)
      applyLocalWorldQuat(footIdx, qShin, qTarget)

      if (bike.pedalMode === 'world-pos' && pedalMesh) {
        pedalMesh.position.copy(sol.pedal)
        pedalMesh.rotation.set(sol.flex, 0, 0)
      }
    }

    // 3. Live 2-bone Arm IK keeping gloved hands planted firmly on STI brake hoods
    for (let i = 0; i < armSpecs.length; i++) {
      const [sign, sol, gripTarget, sIdx, uIdx, fIdx, hIdx] = armSpecs[i]
      bones[sIdx].updateMatrix()
      mShoulder.multiplyMatrices(mSpineUpper, bones[sIdx].matrix)
      mShoulder.decompose(vPos, qParent, vScale)

      solveArmIK(sign, vPos, gripTarget, sol, bodyProfile)

      alignSegmentFrame(qUpperArm, sol.shoulder, sol.elbow, Y)
      applyLocalWorldQuat(uIdx, qParent, qUpperArm)

      alignSegmentFrame(qForearm, sol.elbow, sol.hand, Y)
      applyLocalWorldQuat(fIdx, qUpperArm, qForearm)

      vHandAim.copy(sol.hand).add(vScale.set(-sign * 0.012, -0.015, 0.08))
      alignSegmentFrame(qTarget, sol.hand, vHandAim, Y)
      applyLocalWorldQuat(hIdx, qForearm, qTarget)
    }
  }

  // Initialize into a valid pose immediately before the first animation frame
  pose(0, 0)
  initialized = false

  return { root, pose, ready: materials.ready }
}

export function proceduralCyclist(
  onError?: () => void,
  bodyProfile: RiderBodyProfile = DEFAULT_RIDER_BODY_PROFILE,
  appearance?: Partial<RiderAppearancePreset>,
  quality?: CyclistTextureQuality,
  riderPack?: RiderPackSelection | null
): CyclistRig {
  const effectiveAppearance = appearance
    ? { ...appearance, bodyProfileId: appearance.bodyProfileId ?? bodyProfile.id }
    : { bodyProfileId: bodyProfile.id }
  const materials =
    riderPack !== undefined
      ? createCyclistMaterials(onError, effectiveAppearance, quality, riderPack)
      : createCyclistMaterials(onError, effectiveAppearance, quality)
  const bike = assembleProceduralRoadBike(materials, effectiveAppearance.bikeModelId, riderPack)
  const rig = buildRealtimeCyclistRig(
    'ProceduralCyclistRig',
    { ...bike, pedalMode: 'world-pos' },
    materials,
    proceduralBikeFit,
    bodyProfile
  )
  const resolvedPack = resolveSelectedRiderPack(riderPack)
  rig.root.userData.riderPackId = resolvedPack?.packId ?? 'procedural'
  rig.root.userData.riderPackSkeletonVersion = resolvedPack?.skeletonVersion ?? null
  return rig
}

/**
 * Mount the live real-time IK procedural cyclist onto a bundled lightweight bicycle GLB
 * (e.g. INCOLOR SSR 56 STS or any CycleKit 6-DC library bike) using exact bike contact-point anchors.
 * Contract: metres, +Z forward, +Y up, Y=0 tires, pivots Crank / FrontWheel / RearWheel (+ optional PedalL / PedalR).
 */
export async function loadHybridBikeCyclist(
  bikeAssetUrl: string = defaultBikeAsset,
  fit: BikeFitProfile = defaultBikeFit,
  onError?: () => void,
  bodyProfile: RiderBodyProfile = DEFAULT_RIDER_BODY_PROFILE,
  appearance?: Partial<RiderAppearancePreset>,
  quality?: CyclistTextureQuality,
  riderPack?: RiderPackSelection | null
): Promise<CyclistRig> {
  if (shouldUseProceduralRiderPack(riderPack) || !bikeAssetUrl) {
    const rig = proceduralCyclist(onError, bodyProfile, appearance, quality, riderPack)
    await rig.ready
    return rig
  }
  const effectiveBodyId = appearance?.bodyProfileId ?? bodyProfile.id
  const [{ scene: bikeScene }, blenderAssets] = await Promise.all([
    loadBundledGlb(bikeAssetUrl),
    loadBlenderCyclistAssets(effectiveBodyId)
  ])
  const crank = bikeScene.getObjectByName('Crank')
  const frontWheel = bikeScene.getObjectByName('FrontWheel')
  const rearWheel = bikeScene.getObjectByName('RearWheel')
  if (!crank || !frontWheel || !rearWheel) {
    disposeObjects(bikeScene)
    throw new Error('Bike GLB must contain Crank, FrontWheel and RearWheel')
  }
  bikeScene.traverse(o => {
    if (o instanceof T.Mesh) {
      o.castShadow = true
      o.receiveShadow = true
      for (const mat of [o.material].flat() as T.Material[]) {
        if (mat instanceof T.MeshStandardMaterial && mat.name === 'MatBikePBR') {
          mat.emissive.setHex(0x000000)
          mat.emissiveIntensity = 0
          mat.envMapIntensity = 0.88
          for (const val of Object.values(mat)) {
            if (val instanceof T.Texture) {
              configureBikeAtlas(val)
            }
          }
        }
      }
    }
  })
  const effectiveAppearance = appearance
    ? { ...appearance, bodyProfileId: appearance.bodyProfileId ?? bodyProfile.id }
    : { bodyProfileId: bodyProfile.id }
  const materials = createCyclistMaterials(onError, effectiveAppearance, quality)
  const rig = buildRealtimeCyclistRig(
    'HybridBikeCyclistRig',
    {
      group: bikeScene,
      frontWheel,
      rearWheel,
      crank,
      pedalL: bikeScene.getObjectByName('PedalL'),
      pedalR: bikeScene.getObjectByName('PedalR'),
      pedalMode: 'crank-child'
    },
    materials,
    fit,
    bodyProfile,
    blenderAssets
  )
  await rig.ready
  return rig
}

/**
 * Loads a host cyclist rig honoring all 7 user-customizable appearance dimensions:
 * body profile (6 male/female builds + hair), 6 non-emissive PBR kits, 3 helmets,
 * 2 shoes, 3 lenses, 2 sock tones, and 4 lightweight 6-DC road bike GLBs.
 */
export async function loadCustomCyclistRig(
  appearance?: Partial<RiderAppearancePreset> | null,
  onError?: () => void,
  quality?: CyclistTextureQuality,
  riderPack?: RiderPackSelection | null
): Promise<CyclistRig> {
  const resolved = resolveRiderAppearancePreference(appearance)
  const bikeSpec = RIDER_BIKE_MODELS[resolved.bikeModelId] ?? RIDER_BIKE_MODELS['aero-ssr-lite']
  const bodyProfile = resolveRiderBodyProfile(resolved.bodyProfileId)
  return riderPack !== undefined
    ? loadHybridBikeCyclist(bikeSpec.glbUrl, bikeSpec.fit, onError, bodyProfile, resolved, quality, riderPack)
    : loadHybridBikeCyclist(bikeSpec.glbUrl, bikeSpec.fit, onError, bodyProfile, resolved, quality)
}
