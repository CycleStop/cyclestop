import * as T from 'three'
import { attachCyclistShadow } from './cyclist/cyclistShadow'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import {
  alignSegmentFrame,
  barClamp,
  bottomBracket,
  createArmSolution,
  createLegSolution,
  frontAxle,
  headTubeBottom,
  headTubeTop,
  hoodGrip,
  nearestCoastPhase,
  cyclekitLibraryBikeFit,
  postureCadence,
  posturePower,
  ridingPitch,
  rearAxle,
  saddleTop,
  seatCluster,
  shortestAngleDelta,
  solveArmIK,
  solveLegFromHip,
  solvePostureDynamics,
  wheelRadius,
  type PostureDynamics
} from './cyclistKinematics'
import { BONE, createCyclistBody, createCyclistBodyFromGeometry, type CyclistBodyRig } from './cyclist/cyclistBodyMesh'
import {
  getLoadedBlenderCyclistAssets,
  loadBlenderCyclistAssets,
  type BlenderCyclistAssetCache
} from './cyclist/blenderCyclistAssets'
import {
  resolveRiderBodyProfile,
  type RiderBodyProfile,
  type RiderHairStyle
} from './cyclist/cyclistBodyProfile'
import {
  buildBatchedGloveGeometry,
  buildBatchedShoeGeometries,
  type BatchedShoeGeometries
} from './cyclist/cyclistGear'
import {
  buildBatchedHairGeometry,
  buildBatchedHeadGearGeometries,
  type BatchedHeadGearGeometries
} from './cyclist/cyclistHead'
import {
  RIDER_BIKE_MODELS,
  resolvePresetForSlot,
  type RiderAppearancePreset
} from './cyclist/riderAppearanceCatalog'
import type {
  BikeTemplateId,
  CachedBikeModelTemplate,
  CyclistMaterials,
  SharedCyclistAssetPool
} from './cyclist/cyclistTextures'
import { disposeObjects, type CyclistPoseOptions } from './cyclistRig'

export const GHOST_MICRO_DETAIL_MAX_METERS = 5
export const GHOST_NEAR_LOD_METERS = 60
export const GHOST_REAL_SHADOW_MAX_METERS = 12
export const GHOST_REAL_SHADOW_MAX_RIDERS = 2
export const GHOST_NAMEPLATE_MAX_METERS = 150
export const GHOST_MID_LOD_METERS = 600
export const NAMEPLATE_REDRAW_COOLDOWN_MS = 500
export const NAMEPLATE_WIDTH = 256
export const NAMEPLATE_HEIGHT = 64
export const NAMEPLATE_HEIGHT_Y = 1.98
export const NAMEPLATE_BASE_WORLD_WIDTH = 1.05
export const NAMEPLATE_BASE_WORLD_HEIGHT = NAMEPLATE_BASE_WORLD_WIDTH * (NAMEPLATE_HEIGHT / NAMEPLATE_WIDTH)

export function nameplateScaleForDistance(absDeltaMeters: number): number {
  const d = Number.isFinite(absDeltaMeters) ? Math.max(0, absDeltaMeters) : 0
  if (d <= 12) {
    // Clamp close-range perspective size so side-by-side riders never show an oversized banner.
    return 0.58 + (d / 12) * 0.42
  }
  return Math.min(1.3, 1.0 + ((d - 12) / 88) * 0.3)
}

export type GhostLodTier = 'near' | 'mid' | 'far'

export type GhostNameplateState = {
  readonly displayName: string
  readonly wkg: number
  readonly color: string
  readonly stale: boolean
  readonly isLocalPacer: boolean
}

export type RemoteGhostCyclistRig = {
  readonly root: T.Group
  readonly tilt: T.Group
  readonly bones: readonly T.Bone[]
  readonly nameplate: T.Sprite
  readonly jerseyMaterial: T.MeshStandardMaterial
  getLod(): GhostLodTier
  getAppearancePreset(): RiderAppearancePreset
  getBodyProfile(): RiderBodyProfile
  isRealShadowEnabled(): boolean
  setRealShadowEnabled(enabled: boolean): void
  setSlotAppearance(slot: number, isLocalPacer: boolean, overrides?: Partial<RiderAppearancePreset>): void
  setAppearancePreset(preset: RiderAppearancePreset, isLocalPacer?: boolean): void
  updateLod(absDeltaMeters: number, visibleIn3D: boolean): GhostLodTier
  updateNameplate(state: GhostNameplateState, nowPerfMs: number): boolean
  pose(
    crank: number,
    wheel: number,
    options: CyclistPoseOptions,
    frameIndex: number,
    slot: number
  ): boolean
  dispose(): void
}

const X = new T.Vector3(1, 0, 0)
const Y = new T.Vector3(0, 1, 0)
const Z = new T.Vector3(0, 0, 1)
const catchupRadPerSec = 4

type SharedGhostAssets = {
  readonly fallbackFrameGeo: T.BufferGeometry
  readonly fallbackFrontWheelGeo: T.BufferGeometry
  readonly fallbackRearWheelGeo: T.BufferGeometry
  readonly fallbackCrankGeo: T.BufferGeometry
  readonly headGear: BatchedHeadGearGeometries
  readonly hairByStyle: Record<RiderHairStyle, T.BufferGeometry>
  readonly gloveLGeo: T.BufferGeometry
  readonly gloveRGeo: T.BufferGeometry
  readonly shoeL: BatchedShoeGeometries
  readonly shoeR: BatchedShoeGeometries
  readonly contactGeo: T.BufferGeometry
  readonly contactMat: T.MeshBasicMaterial
}

const sharedAssetsByPool = new WeakMap<SharedCyclistAssetPool, SharedGhostAssets>()

function normalizeForMerge(src: T.BufferGeometry): T.BufferGeometry {
  const g = src.index ? src.toNonIndexed() : src.clone()
  if (!g.getAttribute('normal')) g.computeVertexNormals()
  const pos = g.getAttribute('position')
  if (!g.getAttribute('uv')) {
    g.setAttribute('uv', new T.Float32BufferAttribute(new Float32Array(pos.count * 2), 2))
  }
  for (const name of Object.keys(g.attributes)) {
    if (name !== 'position' && name !== 'normal' && name !== 'uv') {
      g.deleteAttribute(name)
    }
  }
  return g
}

function mergeStaticParts(parts: T.BufferGeometry[]): T.BufferGeometry {
  const normalized = parts.map(normalizeForMerge)
  parts.forEach(p => p.dispose())
  const merged = mergeGeometries(normalized, false)
  normalized.forEach(g => g.dispose())
  if (!merged) {
    throw new Error('Failed to merge ghost cyclist fallback geometries')
  }
  merged.computeBoundingSphere()
  return merged
}

function cylBetween(a: T.Vector3, b: T.Vector3, rA: number, rB = rA, segs = 8): T.BufferGeometry {
  const dir = b.clone().sub(a)
  const len = dir.length()
  const g = new T.CylinderGeometry(rB, rA, len, segs)
  const q = new T.Quaternion().setFromUnitVectors(Y, dir.normalize())
  const mid = a.clone().lerp(b, 0.5)
  g.applyMatrix4(new T.Matrix4().compose(mid, q, new T.Vector3(1, 1, 1)))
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

/** Lightweight procedural fallback bike (used only while async GLB loads or in DOM-less unit tests). */
function buildFallbackBikeFrameGeometry(): T.BufferGeometry {
  const parts: T.BufferGeometry[] = []
  const stemTop = headTubeTop.clone().add(new T.Vector3(0, 0.02, -0.01))
  const seatDrop = seatCluster.clone().lerp(bottomBracket, 0.25)

  parts.push(
    cylBetween(bottomBracket, seatCluster, 0.017, 0.015, 10),
    cylBetween(bottomBracket, headTubeBottom, 0.023, 0.020, 10),
    cylBetween(seatCluster, headTubeTop, 0.015, 0.018, 10),
    cylBetween(headTubeBottom, headTubeTop, 0.021, 0.021, 10),
    cylBetween(seatCluster, saddleTop.clone().add(new T.Vector3(0, -0.022, 0)), 0.012, 0.011, 8),
    cylBetween(headTubeTop, stemTop, 0.015, 0.015, 8),
    cylBetween(stemTop, barClamp, 0.016, 0.014, 8)
  )

  for (const side of [-1, 1]) {
    const rearDrop = rearAxle.clone().add(new T.Vector3(side * 0.068, 0, 0))
    const frontDrop = frontAxle.clone().add(new T.Vector3(side * 0.052, 0, 0))
    parts.push(
      cylBetween(bottomBracket.clone().add(new T.Vector3(side * 0.028, 0, 0)), rearDrop, 0.011, 0.008, 8),
      cylBetween(seatDrop.clone().add(new T.Vector3(side * 0.014, 0, 0)), rearDrop, 0.008, 0.007, 8),
      cylBetween(headTubeBottom.clone().add(new T.Vector3(side * 0.016, -0.01, 0)), frontDrop, 0.013, 0.009, 8)
    )
  }

  const barHalfW = 0.196
  parts.push(
    cylBetween(
      barClamp.clone().add(new T.Vector3(-barHalfW, 0, 0)),
      barClamp.clone().add(new T.Vector3(barHalfW, 0, 0)),
      0.013,
      0.013,
      8
    )
  )
  for (const side of [-1, 1]) {
    const grip = hoodGrip(side)
    const barEnd = barClamp.clone().add(new T.Vector3(side * barHalfW, 0, 0))
    const dropBottom = barEnd.clone().add(new T.Vector3(0, -0.122, -0.016))
    const dropFront = grip.clone().add(new T.Vector3(0, -0.032, 0.022))
    parts.push(
      cylBetween(barEnd, dropFront, 0.013, 0.013, 8),
      cylBetween(dropFront, dropBottom, 0.013, 0.013, 8),
      boxAt(0.032, 0.062, 0.082, grip.x, grip.y + 0.016, grip.z + 0.012, -0.24, 0, 0)
    )
  }

  parts.push(boxAt(0.136, 0.022, 0.255, saddleTop.x, saddleTop.y - 0.009, saddleTop.z + 0.01, 0.02, 0, 0))
  return mergeStaticParts(parts)
}

function buildFallbackWheelGeometry(isRear: boolean): T.BufferGeometry {
  const tireTube = 0.0145
  const tireCenterR = wheelRadius - tireTube
  const tire = new T.TorusGeometry(tireCenterR, tireTube, 10, 36)
  tire.rotateY(Math.PI / 2)

  const rimProfile: T.Vector2[] = [
    new T.Vector2(0.314, -0.013),
    new T.Vector2(0.285, -0.014),
    new T.Vector2(0.262, 0.0),
    new T.Vector2(0.285, 0.014),
    new T.Vector2(0.314, 0.013)
  ]
  const rim = new T.LatheGeometry(rimProfile, 36)
  rim.rotateZ(Math.PI / 2)
  const hubHalfW = isRear ? 0.067 : 0.050
  const parts: T.BufferGeometry[] = [
    tire,
    rim,
    cylBetween(new T.Vector3(-hubHalfW, 0, 0), new T.Vector3(hubHalfW, 0, 0), 0.014, 0.014, 12)
  ]
  if (isRear) {
    const cassette = new T.CylinderGeometry(0.056, 0.024, 0.030, 14)
    cassette.rotateZ(Math.PI / 2)
    cassette.translate(-0.045, 0, 0)
    parts.push(cassette)
  }
  return mergeStaticParts(parts)
}

function buildFallbackCrankGeometry(): T.BufferGeometry {
  const chainring = new T.CylinderGeometry(0.104, 0.104, 0.006, 20)
  chainring.rotateZ(Math.PI / 2)
  chainring.translate(-0.052, 0, 0)
  const armL = boxAt(0.014, 0.170, 0.024, 0.074, 0.085, 0)
  const armR = boxAt(0.014, 0.170, 0.024, -0.074, -0.085, 0)
  const spindle = cylBetween(new T.Vector3(-0.085, 0, 0), new T.Vector3(0.085, 0, 0), 0.013, 0.013, 10)
  return mergeStaticParts([chainring, armL, armR, spindle])
}

function getOrCreateSharedGhostAssets(pool: SharedCyclistAssetPool): SharedGhostAssets {
  const existing = sharedAssetsByPool.get(pool)
  if (existing) return existing

  const fallbackFrameGeo = buildFallbackBikeFrameGeometry()
  const fallbackFrontWheelGeo = buildFallbackWheelGeometry(false)
  const fallbackRearWheelGeo = buildFallbackWheelGeometry(true)
  const fallbackCrankGeo = buildFallbackCrankGeometry()

  // 主车手通常已经载入整套 Blender 装备。途中加入时不要先同步生成整套程序几何再立即替换。
  // 头部已焊入身体，独立的 GhostHead 保持隐藏。加载失败或启用程序化车手包时使用共享程序几何。
  const gear = pool.useProceduralRiderPack ? undefined : getLoadedBlenderCyclistAssets()?.gear
  const headGear = gear ? {
    headGeo: new T.BufferGeometry(), helmetShellGeo: gear.helmetShell,
    helmetHardwareGeo: gear.helmetHardware, sunglassLensGeo: gear.sunglassLens
  } : buildBatchedHeadGearGeometries(pool.materials)
  const hairByStyle: Record<RiderHairStyle, T.BufferGeometry> = gear?.hairByStyle ?? {
    short: buildBatchedHairGeometry(pool.materials, 'short'),
    'ponytail-dark': buildBatchedHairGeometry(pool.materials, 'ponytail-dark'),
    'ponytail-brown': buildBatchedHairGeometry(pool.materials, 'ponytail-brown'),
    'braid-dark': buildBatchedHairGeometry(pool.materials, 'braid-dark')
  }
  const gloveLGeo = gear?.gloveL ?? buildBatchedGloveGeometry(1, pool.materials)
  const gloveRGeo = gear?.gloveR ?? buildBatchedGloveGeometry(-1, pool.materials)
  const shoeL = gear ? { upperGeo: gear.shoeUpperL, detailGeo: gear.shoeDetailL }
    : buildBatchedShoeGeometries(1, pool.materials)
  const shoeR = gear ? { upperGeo: gear.shoeUpperR, detailGeo: gear.shoeDetailR }
    : buildBatchedShoeGeometries(-1, pool.materials)

  const contactGeo = new T.CircleGeometry(1, 20)
  const contactMat = new T.MeshBasicMaterial({
    color: 0x223036,
    transparent: true,
    opacity: 0.24,
    depthWrite: false
  })

  const geometries: T.BufferGeometry[] = [
    fallbackFrameGeo,
    fallbackFrontWheelGeo,
    fallbackRearWheelGeo,
    fallbackCrankGeo,
    headGear.headGeo,
    headGear.helmetShellGeo,
    headGear.helmetHardwareGeo,
    headGear.sunglassLensGeo,
    hairByStyle.short,
    hairByStyle['ponytail-dark'],
    hairByStyle['ponytail-brown'],
    hairByStyle['braid-dark'],
    gloveLGeo,
    gloveRGeo,
    shoeL.upperGeo,
    shoeL.detailGeo,
    shoeR.upperGeo,
    shoeR.detailGeo,
    contactGeo
  ]
  // 全局 GLB 缓存可能仍被主车手及下一次进场使用，不能随当前小队释放。
  for (const geo of geometries) if (!geo.userData.sharedBlenderAsset) pool.sharedGeometries.add(geo)
  pool.sharedMaterials.add(contactMat)

  const assets: SharedGhostAssets = {
    fallbackFrameGeo,
    fallbackFrontWheelGeo,
    fallbackRearWheelGeo,
    fallbackCrankGeo,
    headGear,
    hairByStyle,
    gloveLGeo,
    gloveRGeo,
    shoeL,
    shoeR,
    contactGeo,
    contactMat
  }
  sharedAssetsByPool.set(pool, assets)
  return assets
}

function configureGhostMesh<Tobj extends T.Object3D>(obj: Tobj): Tobj {
  obj.userData.skipReflection = true
  if (obj instanceof T.Mesh) {
    obj.castShadow = false
    obj.receiveShadow = true
  }
  return obj
}

function createNameplateSprite(): {
  sprite: T.Sprite
  texture: T.CanvasTexture | null
  material: T.SpriteMaterial
  ctx: CanvasRenderingContext2D | null
} {
  let canvas: HTMLCanvasElement | null = null
  let ctx: CanvasRenderingContext2D | null = null
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    canvas = document.createElement('canvas')
    canvas.width = NAMEPLATE_WIDTH
    canvas.height = NAMEPLATE_HEIGHT
    ctx = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null
  }
  const texture = canvas ? new T.CanvasTexture(canvas) : null
  if (texture) {
    texture.colorSpace = T.SRGBColorSpace
    texture.minFilter = T.LinearFilter
    texture.magFilter = T.LinearFilter
  }
  const material = new T.SpriteMaterial({
    map: texture,
    transparent: true,
    depthWrite: false,
    toneMapped: false,
    fog: false
  })
  const sprite = new T.Sprite(material)
  sprite.name = 'GhostNameplate'
  sprite.position.set(0, NAMEPLATE_HEIGHT_Y, 0)
  sprite.scale.set(NAMEPLATE_BASE_WORLD_WIDTH, NAMEPLATE_BASE_WORLD_HEIGHT, 1)
  sprite.userData.skipReflection = true
  sprite.visible = false
  return { sprite, texture, material, ctx }
}

function truncateName(name: string, maxChars = 10): string {
  const trimmed = name.trim()
  if (trimmed.length <= maxChars) return trimmed
  return trimmed.slice(0, maxChars - 1) + '…'
}

function drawNameplateCanvas(
  ctx: CanvasRenderingContext2D,
  state: GhostNameplateState
): void {
  const w = NAMEPLATE_WIDTH
  const h = NAMEPLATE_HEIGHT
  if (typeof ctx.clearRect === 'function') ctx.clearRect(0, 0, w, h)

  // Pill background
  if (typeof ctx.fillRect === 'function') {
    ctx.fillStyle = state.stale
      ? 'rgba(30, 36, 42, 0.72)'
      : state.isLocalPacer
        ? 'rgba(10, 38, 48, 0.84)'
        : 'rgba(15, 23, 30, 0.80)'
    ctx.fillRect(6, 8, w - 12, h - 16)
  }

  // Left accent bar / dot
  if (typeof ctx.fillRect === 'function') {
    ctx.fillStyle = state.stale ? '#7f8c94' : state.color
    ctx.fillRect(6, 8, 8, h - 16)
  }

  // Text
  if (typeof ctx.fillText === 'function') {
    ctx.textBaseline = 'middle'
    ctx.textAlign = 'left'
    if (state.stale) {
      ctx.fillStyle = '#adb7be'
      ctx.font = '700 22px system-ui, "PingFang SC", "Segoe UI", "Microsoft YaHei UI", sans-serif'
      ctx.fillText(`${truncateName(state.displayName, 8)} · 信号中断`, 24, h / 2, w - 38)
    } else if (state.isLocalPacer) {
      ctx.fillStyle = '#c8fbff'
      ctx.font = '700 24px system-ui, "PingFang SC", "Segoe UI", "Microsoft YaHei UI", sans-serif'
      ctx.fillText(`⚡ ${state.wkg.toFixed(1)} W/kg 兔子`, 24, h / 2, w - 38)
    } else {
      ctx.fillStyle = '#f4f7f9'
      ctx.font = '700 22px system-ui, "PingFang SC", "Segoe UI", "Microsoft YaHei UI", sans-serif'
      ctx.fillText(
        `${truncateName(state.displayName, 8)}  ${state.wkg.toFixed(1)} W/kg`,
        24,
        h / 2,
        w - 38
      )
    }
  }
}

/**
 * Counts effective WebGL draw calls under `root` for currently visible objects.
 * Multi-material `SkinnedMesh` / `Mesh` geometry groups count as 1 DC per group.
 */
export function countGhostDrawCalls(root: T.Object3D): number {
  let calls = 0
  function visit(obj: T.Object3D): void {
    if (!obj.visible) return
    if (obj.layers.isEnabled(0) && (obj instanceof T.Mesh || obj instanceof T.Line || obj instanceof T.Sprite)) {
      if (obj instanceof T.Mesh && Array.isArray(obj.material) && obj.geometry.groups.length > 0) {
        calls += obj.geometry.groups.length
      } else {
        calls += 1
      }
    }
    for (let i = 0; i < obj.children.length; i += 1) {
      visit(obj.children[i])
    }
  }
  visit(root)
  return calls
}

/**
 * Builds a host-parity, pooled `RemoteGhostCyclistRig` sharing the bundled cyclist WebP textures,
 * 6 realistic non-emissive peloton kits, 3 helmets, 2 shoes, 6 male/female body profiles,
 * sculpted head/hair/helmet/glasses/gloves/shoes, and 4 lightweight GLB road bikes.
 *
 * Draw-call budget:
 * - Near LOD (`|Δs| <= 60 m`): 21 DC with contact + nameplate (20 DC within 12 m with real castShadow)
 * - Mid LOD (`60 m < |Δs| <= 600 m`): 12 DC with nameplate (`<= 150 m`), 11 DC without nameplate
 * - Far LOD (`|Δs| > 600 m`): 0 DC (`root.visible = false`)
 */
export function createRemoteGhostCyclistRig(
  pool: SharedCyclistAssetPool,
  initialSlot = 0,
  initialIsLocalPacer = false,
  initialOverrides?: Partial<RiderAppearancePreset>,
  mode: 'ghost' | 'garage' = 'ghost'
): RemoteGhostCyclistRig {
  const assets = getOrCreateSharedGhostAssets(pool)
  const baseMats = pool.materials

  let currentPreset = resolvePresetForSlot(initialSlot, initialIsLocalPacer, initialOverrides)
  let currentBodyProfile = resolveRiderBodyProfile(currentPreset.bodyProfileId)
  let currentSlot = initialSlot
  let currentIsLocalPacer = initialIsLocalPacer
  let currentJerseyMaterial = pool.getJerseyMaterial(currentPreset.kitId)
  let realShadowEnabled = false
  let disposed = false

  const root = new T.Group()
  root.name = `RemoteGhostCyclist_${initialSlot}`
  root.userData.skipReflection = true
  root.userData.riderPackId = pool.activeRiderPack?.packId ?? (pool.useProceduralRiderPack ? 'procedural' : 'official')
  root.userData.riderPackSkeletonVersion = pool.activeRiderPack?.skeletonVersion ?? null

  const tilt = new T.Group()
  tilt.name = 'GhostTilt'
  tilt.userData.skipReflection = true
  root.add(tilt)

  const scaleGroup = new T.Group()
  scaleGroup.name = 'GhostBodyScale'
  scaleGroup.userData.skipReflection = true
  scaleGroup.scale.setScalar(currentBodyProfile.frameScale)
  tilt.add(scaleGroup)

  // 1-DC ground contact shadow disc (hidden when real shadow is enabled within 12 m)
  const contact = configureGhostMesh(new T.Mesh(assets.contactGeo, assets.contactMat))
  contact.name = 'GhostContactShadow'
  contact.rotation.x = -Math.PI / 2
  contact.scale.set(0.24, 0.86, 1)
  contact.position.y = 0.031
  root.add(contact)

  // Ghosts draw four parts. The garage also mounts the two pooled pedals for close-ups.
  const bikeGroup = new T.Group()
  bikeGroup.name = 'GhostRoadBike'
  bikeGroup.userData.skipReflection = true

  const frameMesh: T.Mesh<T.BufferGeometry, T.Material> = configureGhostMesh(
    new T.Mesh<T.BufferGeometry, T.Material>(assets.fallbackFrameGeo, baseMats.carbonFrame)
  )
  frameMesh.name = 'GhostBikeFrame'
  bikeGroup.add(frameMesh)

  const frontWheel = new T.Group()
  frontWheel.name = 'FrontWheel'
  frontWheel.position.copy(frontAxle)
  frontWheel.userData.skipReflection = true
  const frontWheelMesh: T.Mesh<T.BufferGeometry, T.Material> = configureGhostMesh(
    new T.Mesh<T.BufferGeometry, T.Material>(assets.fallbackFrontWheelGeo, baseMats.carbonRim)
  )
  frontWheelMesh.name = 'GhostFrontWheel'
  frontWheel.add(frontWheelMesh)

  const rearWheel = new T.Group()
  rearWheel.name = 'RearWheel'
  rearWheel.position.copy(rearAxle)
  rearWheel.userData.skipReflection = true
  const rearWheelMesh: T.Mesh<T.BufferGeometry, T.Material> = configureGhostMesh(
    new T.Mesh<T.BufferGeometry, T.Material>(assets.fallbackRearWheelGeo, baseMats.carbonRim)
  )
  rearWheelMesh.name = 'GhostRearWheel'
  rearWheel.add(rearWheelMesh)

  const crank = new T.Group()
  crank.name = 'Crank'
  crank.position.copy(bottomBracket)
  crank.userData.skipReflection = true
  const crankMesh: T.Mesh<T.BufferGeometry, T.Material> = configureGhostMesh(
    new T.Mesh<T.BufferGeometry, T.Material>(assets.fallbackCrankGeo, baseMats.alloyDark)
  )
  crankMesh.name = 'GhostCrankset'
  crank.add(crankMesh)
  const garagePedals: T.Mesh[] | null = mode === 'garage' ? [] : null

  bikeGroup.add(frontWheel, rearWheel, crank)
  scaleGroup.add(bikeGroup)

  // Sculpted host-grade gear meshes (mounted onto live Head, HandL/R, FootL/R bones)
  const headMesh = configureGhostMesh(new T.Mesh(assets.headGear.headGeo, baseMats.headSkin))
  headMesh.name = 'GhostHead'

  const hairMesh = configureGhostMesh(
    new T.Mesh(assets.hairByStyle[currentBodyProfile.hairStyle], pool.getHairMaterial(currentBodyProfile.hairStyle))
  )
  hairMesh.name = 'GhostHair'

  const helmetMesh = configureGhostMesh(
    new T.Mesh(assets.headGear.helmetShellGeo, pool.getHelmetMaterial(currentPreset.helmetId))
  )
  helmetMesh.name = 'GhostHelmet'

  const helmetHardwareMesh = configureGhostMesh(
    new T.Mesh(assets.headGear.helmetHardwareGeo, baseMats.helmetLiner)
  )
  helmetHardwareMesh.name = 'GhostHelmetHardware'

  const sunglassesMesh = configureGhostMesh(
    new T.Mesh(assets.headGear.sunglassLensGeo, pool.getLensMaterial(currentPreset.lensId))
  )
  sunglassesMesh.name = 'GhostSunglasses'

  const gloveLMesh = configureGhostMesh(new T.Mesh(assets.gloveLGeo, baseMats.glove))
  gloveLMesh.name = 'GhostGloveL'
  const gloveRMesh = configureGhostMesh(new T.Mesh(assets.gloveRGeo, baseMats.glove))
  gloveRMesh.name = 'GhostGloveR'

  const shoeUpperLMesh = configureGhostMesh(
    new T.Mesh(assets.shoeL.upperGeo, pool.getShoeMaterial(currentPreset.shoeId))
  )
  shoeUpperLMesh.name = 'GhostShoeUpperL'
  const shoeDetailLMesh = configureGhostMesh(new T.Mesh(assets.shoeL.detailGeo, baseMats.shoeCarbon))
  shoeDetailLMesh.name = 'GhostShoeDetailL'

  const shoeUpperRMesh = configureGhostMesh(
    new T.Mesh(assets.shoeR.upperGeo, pool.getShoeMaterial(currentPreset.shoeId))
  )
  shoeUpperRMesh.name = 'GhostShoeUpperR'
  const shoeDetailRMesh = configureGhostMesh(new T.Mesh(assets.shoeR.detailGeo, baseMats.shoeCarbon))
  shoeDetailRMesh.name = 'GhostShoeDetailR'

  // Ultra-close micro-detail meshes (BOA dials/outsole + chin straps) shown within 5 m drafting range
  const microDetailMeshes: readonly T.Mesh[] = [
    helmetHardwareMesh,
    shoeDetailLMesh,
    shoeDetailRMesh
  ]

  // Near-only detail meshes hidden in Mid LOD (drops Near 18-21 DC -> Mid 12 DC with nameplate / 11 DC without)
  const nearOnlyMeshes: readonly T.Mesh[] = [
    crankMesh,
    sunglassesMesh,
    gloveLMesh,
    gloveRMesh,
    shoeUpperLMesh,
    shoeUpperRMesh
  ]

  // Build 21-bone SkinnedMesh body for current bodyProfile and mount gear onto bones
  function makeRigMaterials(preset: RiderAppearancePreset, bodyProfile: RiderBodyProfile): CyclistMaterials {
    currentJerseyMaterial = pool.getJerseyMaterial(preset.kitId)
    return {
      ...baseMats,
      jersey: currentJerseyMaterial,
      sock: pool.getSockMaterial(preset.sockTone),
      hair: pool.getHairMaterial(bodyProfile.hairStyle),
      helmetShell: pool.getHelmetMaterial(preset.helmetId),
      shoeUpper: pool.getShoeMaterial(preset.shoeId),
      sunglassLens: pool.getLensMaterial(preset.lensId)
    }
  }

  let activeBlenderAssets: BlenderCyclistAssetCache | null = pool.useProceduralRiderPack
    ? null
    : getLoadedBlenderCyclistAssets()
  const headGearMount = new T.Group()
  headGearMount.name = 'GhostHeadGearMount'

  function createBodyRig(preset: RiderAppearancePreset, bodyProfile: RiderBodyProfile): CyclistBodyRig {
    const mats = makeRigMaterials(preset, bodyProfile)
    if (activeBlenderAssets) {
      return createCyclistBodyFromGeometry(activeBlenderAssets.getBodyGeometry(bodyProfile.id), mats, bodyProfile)
    }
    return createCyclistBody(mats, bodyProfile)
  }

  let body: CyclistBodyRig = createBodyRig(currentPreset, currentBodyProfile)
  body.mesh.frustumCulled = false
  configureGhostMesh(body.mesh)
  scaleGroup.add(body.mesh)

  function syncGearGeometries(profile: RiderBodyProfile): void {
    if (activeBlenderAssets) {
      const g = activeBlenderAssets.gear
      headMesh.visible = false
      hairMesh.geometry = g.hairByStyle[profile.hairStyle]
      helmetMesh.geometry = g.helmetShell
      helmetHardwareMesh.geometry = g.helmetHardware
      sunglassesMesh.geometry = g.sunglassLens
      gloveLMesh.geometry = g.gloveL
      gloveRMesh.geometry = g.gloveR
      shoeUpperLMesh.geometry = g.shoeUpperL
      shoeUpperRMesh.geometry = g.shoeUpperR
      shoeDetailLMesh.geometry = g.shoeDetailL
      shoeDetailRMesh.geometry = g.shoeDetailR
    } else {
      headMesh.visible = true
      hairMesh.geometry = assets.hairByStyle[profile.hairStyle]
      helmetMesh.geometry = assets.headGear.helmetShellGeo
      helmetHardwareMesh.geometry = assets.headGear.helmetHardwareGeo
      sunglassesMesh.geometry = assets.headGear.sunglassLensGeo
      gloveLMesh.geometry = assets.gloveLGeo
      gloveRMesh.geometry = assets.gloveRGeo
      shoeUpperLMesh.geometry = assets.shoeL.upperGeo
      shoeUpperRMesh.geometry = assets.shoeR.upperGeo
      shoeDetailLMesh.geometry = assets.shoeL.detailGeo
      shoeDetailRMesh.geometry = assets.shoeR.detailGeo
    }
  }

  function mountGearOnBody(targetBody: CyclistBodyRig, profile: RiderBodyProfile): void {
    const headBone = targetBody.bones[BONE.Head]
    // Keep Head bone scale at 1.0 when Blender welded body+head is active so neck skinning never distorts!
    headBone.scale.setScalar(1)
    headGearMount.scale.setScalar(profile.headScale)
    headGearMount.add(headMesh, hairMesh, helmetMesh, helmetHardwareMesh, sunglassesMesh)
    headBone.add(headGearMount)
    targetBody.bones[BONE.HandL].add(gloveLMesh)
    targetBody.bones[BONE.HandR].add(gloveRMesh)
    targetBody.bones[BONE.FootL].add(shoeUpperLMesh, shoeDetailLMesh)
    targetBody.bones[BONE.FootR].add(shoeUpperRMesh, shoeDetailRMesh)
  }

  syncGearGeometries(currentBodyProfile)
  mountGearOnBody(body, currentBodyProfile)

  // Head-mounted Sprite nameplate
  const { sprite: nameplate, texture: nameplateTexture, material: nameplateMaterial, ctx: nameplateCtx } =
    createNameplateSprite()
  root.add(nameplate)

  let shadow: ReturnType<typeof attachCyclistShadow> | undefined
  function bikeTemplateId(): BikeTemplateId {
    return mode === 'ghost' && currentIsLocalPacer && currentPreset.bikeModelId === 'aero-ssr-lite'
      ? 'pacer-aero-standard' : currentPreset.bikeModelId
  }

  // Apply real shadow state consistently across silhouette-defining bike & rider meshes
  function applyShadowFlags(): void {
    const cast = realShadowEnabled
    if (cast && !shadow && mode === 'ghost') shadow = attachCyclistShadow(bikeGroup, headGearMount, bikeTemplateId())
    if (shadow) {
      if (cast) shadow.setBike(bikeTemplateId())
      shadow.frame.castShadow = shadow.helmet.castShadow = cast
      shadow.frame.visible = shadow.helmet.visible = cast
    }
    frameMesh.castShadow = frontWheelMesh.castShadow = rearWheelMesh.castShadow = cast && !shadow
    helmetMesh.castShadow = cast && !shadow
    body.mesh.castShadow = cast
    // Omit sub-centimeter accessories from ghost shadow pass (~12 fewer shadow DCs & ~10K fewer shadow tris)
    crankMesh.castShadow = false
    headMesh.castShadow = false
    hairMesh.castShadow = false
    gloveLMesh.castShadow = false
    gloveRMesh.castShadow = false
    shoeUpperLMesh.castShadow = false
    shoeUpperRMesh.castShadow = false
    helmetHardwareMesh.castShadow = false
    sunglassesMesh.castShadow = false
    shoeDetailLMesh.castShadow = false
    shoeDetailRMesh.castShadow = false
    contact.castShadow = false
    contact.visible = !cast
  }

  function setRealShadowEnabled(enabled: boolean): void {
    if (realShadowEnabled === enabled) return
    realShadowEnabled = enabled
    applyShadowFlags()
  }

  // Bike GLB binding (cached & shared across all riders on the same pool!)
  let appliedBikeModelId: BikeTemplateId | null = null
  let requestedBikeToken = 0

  function applyBikeTemplate(template: CachedBikeModelTemplate | null): void {
    frameMesh.geometry = template?.frameMesh.geometry ?? assets.fallbackFrameGeo
    frameMesh.material = template?.frameMesh.material ?? baseMats.carbonFrame
    frontWheel.position.copy(template?.frontWheelMesh.position ?? frontAxle)
    frontWheelMesh.geometry = template?.frontWheelMesh.geometry ?? assets.fallbackFrontWheelGeo
    frontWheelMesh.material = template?.frontWheelMesh.material ?? baseMats.carbonRim
    rearWheel.position.copy(template?.rearWheelMesh.position ?? rearAxle)
    rearWheelMesh.geometry = template?.rearWheelMesh.geometry ?? assets.fallbackRearWheelGeo
    rearWheelMesh.material = template?.rearWheelMesh.material ?? baseMats.carbonRim
    crank.position.copy(template?.crankMesh.position ?? bottomBracket)
    crankMesh.geometry = template?.crankMesh.geometry ?? assets.fallbackCrankGeo
    crankMesh.material = template?.crankMesh.material ?? baseMats.alloyDark
    if (garagePedals) {
      for (const pedal of garagePedals) pedal.removeFromParent()
      garagePedals.length = 0
      for (const [name, part] of [['PedalL', template?.pedalLMesh], ['PedalR', template?.pedalRMesh]] as const) {
        if (!part) continue
        const pedal = configureGhostMesh(new T.Mesh(part.geometry, part.material))
        pedal.name = name
        pedal.position.copy(part.position)
        pedal.rotation.x = -crank.rotation.x
        crank.add(pedal)
        garagePedals.push(pedal)
      }
    }
    appliedBikeModelId = template?.id ?? null
    applyShadowFlags()
  }

  function ensureBikeModel(bikeModelId: BikeTemplateId): void {
    // A switch back to a cached model also supersedes a pending GLB load.
    const token = ++requestedBikeToken
    if (appliedBikeModelId === bikeModelId) return
    const cached = pool.getCachedBikeTemplate(bikeModelId)
    if (cached) {
      applyBikeTemplate(cached)
      return
    }
    // Never leave a previous paint scheme under the new garage selection.
    if (mode === 'garage' && appliedBikeModelId) applyBikeTemplate(null)
    void pool.loadBikeModelTemplate(bikeModelId).then(template => {
      if (disposed || !template || token !== requestedBikeToken) return
      applyBikeTemplate(template)
    })
  }

  function rebuildBodyIfNeeded(
    nextProfile: RiderBodyProfile,
    nextPreset: RiderAppearancePreset,
    forceRebuild = false
  ): void {
    if (!forceRebuild && nextProfile.id === currentBodyProfile.id) {
      // Same skeleton topology: swap materials in-place (zero allocation!)
      currentJerseyMaterial = pool.getJerseyMaterial(nextPreset.kitId)
      const matArr = body.mesh.material as T.Material[]
      matArr[0] = currentJerseyMaterial
      matArr[3] = pool.getSockMaterial(nextPreset.sockTone)
      matArr[4] = activeBlenderAssets ? baseMats.headSkin : pool.getHairMaterial(nextProfile.hairStyle)
      return
    }
    // Detach shared gear meshes before disposing old SkinnedMesh geometry & skeleton
    headGearMount.removeFromParent()
    headMesh.removeFromParent()
    hairMesh.removeFromParent()
    helmetMesh.removeFromParent()
    helmetHardwareMesh.removeFromParent()
    sunglassesMesh.removeFromParent()
    gloveLMesh.removeFromParent()
    gloveRMesh.removeFromParent()
    shoeUpperLMesh.removeFromParent()
    shoeDetailLMesh.removeFromParent()
    shoeUpperRMesh.removeFromParent()
    shoeDetailRMesh.removeFromParent()

    const prevMesh = body.mesh
    prevMesh.removeFromParent()
    prevMesh.skeleton.dispose()
    if (!prevMesh.geometry.userData?.sharedBlenderAsset) {
      prevMesh.geometry.dispose()
    }

    currentBodyProfile = nextProfile
    body = createBodyRig(nextPreset, nextProfile)
    body.mesh.frustumCulled = false
    configureGhostMesh(body.mesh)
    scaleGroup.add(body.mesh)
    scaleGroup.scale.setScalar(nextProfile.frameScale)
    syncGearGeometries(nextProfile)
    mountGearOnBody(body, nextProfile)
  }

  function applyAppearancePreset(preset: RiderAppearancePreset, forceBodyRebuild = false): void {
    const nextProfile = resolveRiderBodyProfile(preset.bodyProfileId)
    rebuildBodyIfNeeded(nextProfile, preset, forceBodyRebuild)
    currentPreset = preset
    currentBodyProfile = nextProfile

    syncGearGeometries(nextProfile)
    hairMesh.material = pool.getHairMaterial(nextProfile.hairStyle)
    helmetMesh.material = pool.getHelmetMaterial(preset.helmetId)
    sunglassesMesh.material = pool.getLensMaterial(preset.lensId)
    shoeUpperLMesh.material = pool.getShoeMaterial(preset.shoeId)
    shoeUpperRMesh.material = pool.getShoeMaterial(preset.shoeId)

    ensureBikeModel(bikeTemplateId())
    applyShadowFlags()

    // Ensure every descendant carries skipReflection = true
    root.traverse(obj => {
      obj.userData.skipReflection = true
    })
  }

  // Asynchronously upgrade procedural fallback to Blender 5.3 sculpted body + gear once loaded
  // (skipped when procedural open rider pack such as rider/basic is active so preview & ride stay 1:1).
  if (!pool.useProceduralRiderPack && (!activeBlenderAssets || !activeBlenderAssets.hasBodyGeometry(currentPreset.bodyProfileId))) {
    void loadBlenderCyclistAssets(currentPreset.bodyProfileId).then(loaded => {
      if (disposed || !loaded) return
      activeBlenderAssets = loaded
      applyAppearancePreset(currentPreset, true)
      runIkPose(visualCrank, 0, {})
    })
  }

  function setAppearancePreset(preset: RiderAppearancePreset, isLocalPacer = currentIsLocalPacer): void {
    if (
      isLocalPacer === currentIsLocalPacer &&
      preset.bodyProfileId === currentPreset.bodyProfileId &&
      preset.kitId === currentPreset.kitId &&
      preset.helmetId === currentPreset.helmetId &&
      preset.shoeId === currentPreset.shoeId &&
      preset.lensId === currentPreset.lensId &&
      preset.sockTone === currentPreset.sockTone &&
      preset.bikeModelId === currentPreset.bikeModelId
    ) {
      return
    }
    currentIsLocalPacer = isLocalPacer
    applyAppearancePreset(preset)
    runIkPose(visualCrank, 0, {})
    if (!pool.useProceduralRiderPack && (!activeBlenderAssets || !activeBlenderAssets.hasBodyGeometry(preset.bodyProfileId))) {
      const targetProfileId = preset.bodyProfileId
      void loadBlenderCyclistAssets(targetProfileId).then(loaded => {
        if (disposed || !loaded || currentPreset.bodyProfileId !== targetProfileId) return
        activeBlenderAssets = loaded
        applyAppearancePreset(currentPreset, true)
        runIkPose(visualCrank, 0, {})
      })
    }
  }

  function setSlotAppearance(
    slot: number,
    isLocalPacer: boolean,
    overrides?: Partial<RiderAppearancePreset>
  ): void {
    if (!overrides && slot === currentSlot && isLocalPacer === currentIsLocalPacer) return
    currentSlot = slot
    setAppearancePreset(resolvePresetForSlot(slot, isLocalPacer, overrides), isLocalPacer)
  }

  // Trigger initial GLB load & enforce reflection/shadow flags
  applyAppearancePreset(currentPreset)

  // Persistent per-rig biomechanical IK state (zero GC in pose hot loop)
  let currentLod: GhostLodTier = 'near'
  let breathTime = 0
  let coastBlend = 0
  let visualCrank = 0
  let crankOffset = 0
  let initialized = false
  let pendingMidDt = 0

  const legL = createLegSolution()
  const legR = createLegSolution()
  const armL = createArmSolution()
  const armR = createArmSolution()
  const handTargetL = new T.Vector3()
  const handTargetR = new T.Vector3()
  const legSpecs = [
    [1, legL, BONE.HipL, BONE.ThighL, BONE.ShinL, BONE.FootL],
    [-1, legR, BONE.HipR, BONE.ThighR, BONE.ShinR, BONE.FootR]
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

  function setSpineDelta(boneIdx: number, pitch: number, yaw: number, roll: number): void {
    eDelta.set(pitch, yaw, roll, 'YXZ')
    qDelta.setFromEuler(eDelta)
    body.bones[boneIdx].quaternion.copy(body.restLocalQuats[boneIdx]).multiply(qDelta)
  }

  function applyLocalWorldQuat(
    boneIdx: number,
    parentRigQuat: T.Quaternion,
    targetRigQuat: T.Quaternion
  ): void {
    qParentInv.copy(parentRigQuat).invert()
    body.bones[boneIdx].quaternion.copy(qParentInv).multiply(targetRigQuat)
  }

  function runIkPose(crankAngle: number, wheelAngle: number, options: CyclistPoseOptions): void {
    const dt = options.dt !== undefined && Number.isFinite(options.dt) ? T.MathUtils.clamp(options.dt, 0, 0.25) : 0
    const effCadence = postureCadence(options.cadenceRpm)
    const effPower = posturePower(options.powerWatts)
    const isCoasting = options.isCoasting ?? effCadence <= 1
    const leanAngle = Number.isFinite(options.leanAngle) ? options.leanAngle! : 0

    if (options.dt === undefined) {
      coastBlend = isCoasting ? 1 : 0
      visualCrank = isCoasting ? nearestCoastPhase(crankAngle) : crankAngle
      crankOffset = shortestAngleDelta(crankAngle, visualCrank)
    } else {
      breathTime += dt
      const coastTarget = isCoasting ? 1 : 0
      const blendRate = -Math.expm1(-dt / (isCoasting ? 0.42 : 0.18))
      coastBlend += (coastTarget - coastBlend) * blendRate
      if (!initialized) {
        visualCrank = crankAngle
        crankOffset = 0
      } else if (isCoasting) {
        const levelTarget = nearestCoastPhase(visualCrank)
        visualCrank += shortestAngleDelta(visualCrank, levelTarget) * -Math.expm1(-dt / 0.38)
        crankOffset = shortestAngleDelta(crankAngle, visualCrank)
      } else {
        const step = catchupRadPerSec * dt
        crankOffset -= T.MathUtils.clamp(crankOffset, -step, step)
        visualCrank = crankAngle + crankOffset
      }
    }
    initialized = true

    const fit = RIDER_BIKE_MODELS[currentPreset.bikeModelId]?.fit ?? cyclekitLibraryBikeFit
    const invScale = 1 / Math.max(0.5, currentBodyProfile.frameScale)
    frontWheel.rotation.x = wheelAngle * invScale
    rearWheel.rotation.x = wheelAngle * invScale
    crank.rotation.x = visualCrank
    if (garagePedals) {
      for (let i = 0; i < garagePedals.length; i++) garagePedals[i].rotation.x = -visualCrank
    }

    solvePostureDynamics(
      visualCrank,
      breathTime,
      effCadence,
      effPower,
      coastBlend,
      leanAngle,
      dynamics
    )

    const { bones, restLocalPositions } = body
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

    bones[BONE.Pelvis].updateMatrix()
    mPelvis.copy(bones[BONE.Pelvis].matrix)
    bones[BONE.SpineLower].updateMatrix()
    mSpineLower.multiplyMatrices(mPelvis, bones[BONE.SpineLower].matrix)
    bones[BONE.SpineUpper].updateMatrix()
    mSpineUpper.multiplyMatrices(mSpineLower, bones[BONE.SpineUpper].matrix)

    for (let i = 0; i < legSpecs.length; i += 1) {
      const [sign, sol, hipIdx, thighIdx, shinIdx, footIdx] = legSpecs[i]
      bones[hipIdx].updateMatrix()
      mHip.multiplyMatrices(mPelvis, bones[hipIdx].matrix)
      mHip.decompose(vPos, qParent, vScale)

      solveLegFromHip(vPos, sign, visualCrank, sol, coastBlend, fit, currentBodyProfile)

      alignSegmentFrame(qThigh, sol.hip, sol.knee, Z)
      applyLocalWorldQuat(thighIdx, qParent, qThigh)

      alignSegmentFrame(qShin, sol.knee, sol.ankle, Z)
      applyLocalWorldQuat(shinIdx, qThigh, qShin)

      qTarget.setFromAxisAngle(X, sol.flex)
      applyLocalWorldQuat(footIdx, qShin, qTarget)
    }

    fit.hoodGrip(1, handTargetL)
    fit.hoodGrip(-1, handTargetR)
    for (let i = 0; i < armSpecs.length; i += 1) {
      const [sign, sol, gripTarget, sIdx, uIdx, fIdx, hIdx] = armSpecs[i]
      bones[sIdx].updateMatrix()
      mShoulder.multiplyMatrices(mSpineUpper, bones[sIdx].matrix)
      mShoulder.decompose(vPos, qParent, vScale)

      solveArmIK(sign, vPos, gripTarget, sol, currentBodyProfile)

      alignSegmentFrame(qUpperArm, sol.shoulder, sol.elbow, Y)
      applyLocalWorldQuat(uIdx, qParent, qUpperArm)

      alignSegmentFrame(qForearm, sol.elbow, sol.hand, Y)
      applyLocalWorldQuat(fIdx, qUpperArm, qForearm)

      vHandAim.copy(sol.hand).add(vScale.set(-sign * 0.012, -0.015, 0.08))
      alignSegmentFrame(qTarget, sol.hand, vHandAim, Y)
      applyLocalWorldQuat(hIdx, qForearm, qTarget)
    }
  }

  function updateLod(absDeltaMeters: number, visibleIn3D: boolean): GhostLodTier {
    if (!visibleIn3D || absDeltaMeters > GHOST_MID_LOD_METERS) {
      currentLod = 'far'
      root.visible = false
      nameplate.visible = false
      setRealShadowEnabled(false)
      return currentLod
    }

    root.visible = true
    const isNear = absDeltaMeters <= GHOST_NEAR_LOD_METERS
    const showMicroDetails = absDeltaMeters <= GHOST_MICRO_DETAIL_MAX_METERS
    currentLod = isNear ? 'near' : 'mid'
    if (!isNear) setRealShadowEnabled(false)
    for (let i = 0; i < nearOnlyMeshes.length; i += 1) {
      nearOnlyMeshes[i].visible = isNear
    }
    for (let i = 0; i < microDetailMeshes.length; i += 1) {
      microDetailMeshes[i].visible = showMicroDetails
    }
    const showNameplate = mode !== 'garage' && absDeltaMeters <= GHOST_NAMEPLATE_MAX_METERS
    nameplate.visible = showNameplate
    if (showNameplate) {
      const s = nameplateScaleForDistance(absDeltaMeters)
      nameplate.scale.set(NAMEPLATE_BASE_WORLD_WIDTH * s, NAMEPLATE_BASE_WORLD_HEIGHT * s, 1)
    }
    return currentLod
  }

  let lastNameplateKey = ''
  let lastNameplateDrawMs = -Infinity

  function updateNameplate(state: GhostNameplateState, nowPerfMs: number): boolean {
    const key = `${state.displayName}|${Math.round(state.wkg * 10)}|${state.stale ? 1 : 0}|${state.isLocalPacer ? 1 : 0}|${state.color}`
    if (key === lastNameplateKey) return false
    if (lastNameplateDrawMs !== -Infinity && nowPerfMs - lastNameplateDrawMs < NAMEPLATE_REDRAW_COOLDOWN_MS) {
      return false
    }
    lastNameplateKey = key
    lastNameplateDrawMs = nowPerfMs
    if (nameplateCtx) {
      drawNameplateCanvas(nameplateCtx, state)
      if (nameplateTexture) nameplateTexture.needsUpdate = true
    }
    return true
  }

  function pose(
    crankAngle: number,
    wheelAngle: number,
    options: CyclistPoseOptions,
    frameIndex: number,
    slot: number
  ): boolean {
    if (currentLod === 'far' || !root.visible) return false

    if (currentLod === 'mid') {
      pendingMidDt += options.dt ?? 0
      // Staggered 15 Hz IK in Mid LOD (every 4th frame per slot) while root translation remains 60 fps.
      if ((frameIndex + slot) % 4 !== 0) {
        return false
      }
      const combinedDt = pendingMidDt
      pendingMidDt = 0
      runIkPose(crankAngle, wheelAngle, { ...options, dt: combinedDt })
      return true
    }

    pendingMidDt = 0
    runIkPose(crankAngle, wheelAngle, options)
    return true
  }

  // Initialize into a valid pose immediately.
  runIkPose(0, 0, {})
  initialized = false

  function dispose(): void {
    if (disposed) return
    disposed = true
    requestedBikeToken += 1
    root.removeFromParent()
    disposeObjects(root, pool.sharedTextures, pool.sharedMaterials, pool.sharedGeometries)
    nameplateTexture?.dispose()
    nameplateMaterial.dispose()
  }

  return {
    root,
    tilt,
    get bones() {
      return body.bones
    },
    nameplate,
    get jerseyMaterial() {
      return currentJerseyMaterial
    },
    getLod: () => currentLod,
    getAppearancePreset: () => currentPreset,
    getBodyProfile: () => currentBodyProfile,
    isRealShadowEnabled: () => realShadowEnabled,
    setRealShadowEnabled,
    setSlotAppearance,
    setAppearancePreset,
    updateLod,
    updateNameplate,
    pose,
    dispose
  }
}
