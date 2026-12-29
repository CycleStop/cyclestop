import * as T from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import openPacksIndex from 'virtual:cyclestop-open-packs'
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
import { CYCLIST_BINARY_ASSETS_ENABLED } from './cyclistBinaryAssets'
import { RIDER_BIKE_MODELS, type RiderBikeModelId } from './riderAppearanceCatalog'
import { createRoadBike, type RoadBikeParts } from './roadBikeMesh'
import type { BikeTemplateId, CachedBikeModelTemplate, CyclistMaterials } from './cyclistTextures'

const Y = new T.Vector3(0, 1, 0)
const DEFAULT_DEMO_RIDER_PATH = 'rider/basic'

export interface RiderPackSelection {
  readonly source?: 'demo' | 'local' | 'official'
  readonly id: string
  readonly version?: string
  readonly digest?: string
  readonly path?: string
  readonly skeletonVersion?: string
  readonly skeletonTier?: string
  readonly visualWheelRadiusM?: number
  readonly entry?: Record<string, unknown>
}

export interface OpenRiderPackSummary {
  readonly packId: string
  readonly version: string
  readonly digest: string
  readonly source: 'demo' | 'local' | 'official'
  readonly path: string
  readonly skeletonVersion: string
  readonly skeletonTier: string
  readonly visualWheelRadiusM: number
  readonly tintable: boolean
}

export function riderPackSelectionKey(selection?: RiderPackSelection | null): string {
  if (!selection || !selection.id?.trim()) return ''
  return [
    selection.source ?? '',
    selection.id.trim(),
    selection.version?.trim() ?? '',
    selection.digest?.trim() ?? ''
  ].join('|')
}

export function riderPackSelectionsEqual(
  a?: RiderPackSelection | null,
  b?: RiderPackSelection | null
): boolean {
  return riderPackSelectionKey(a) === riderPackSelectionKey(b)
}

function summarizeRiderEntry(
  meta: {
    packId: string
    version: string
    digest: string
    source: 'demo' | 'local' | 'official'
    path: string
    fallbackSkeletonVersion?: string
    fallbackSkeletonTier?: string
    fallbackWheelRadiusM?: number
  },
  entry?: Record<string, unknown>
): OpenRiderPackSummary {
  const typed = (entry ?? {}) as {
    skeletonVersion?: string
    skeletonTier?: string
    frameAnchors?: { visualWheelRadiusM?: number }
    materials?: Array<{ tintable?: boolean }>
  }
  const rawRadius =
    typeof typed.frameAnchors?.visualWheelRadiusM === 'number' &&
    Number.isFinite(typed.frameAnchors.visualWheelRadiusM) &&
    typed.frameAnchors.visualWheelRadiusM > 0.15 &&
    typed.frameAnchors.visualWheelRadiusM < 0.6
      ? typed.frameAnchors.visualWheelRadiusM
      : typeof meta.fallbackWheelRadiusM === 'number' &&
          Number.isFinite(meta.fallbackWheelRadiusM) &&
          meta.fallbackWheelRadiusM > 0.15 &&
          meta.fallbackWheelRadiusM < 0.6
        ? meta.fallbackWheelRadiusM
        : wheelRadius

  return {
    packId: meta.packId,
    version: meta.version,
    digest: meta.digest,
    source: meta.source,
    path: meta.path,
    skeletonVersion:
      (typeof typed.skeletonVersion === 'string' && typed.skeletonVersion.trim()) ||
      meta.fallbackSkeletonVersion ||
      'rider-skel-v1',
    skeletonTier:
      (typeof typed.skeletonTier === 'string' && typed.skeletonTier.trim()) ||
      meta.fallbackSkeletonTier ||
      'standard',
    visualWheelRadiusM: rawRadius,
    tintable: typed.materials?.some(m => m.tintable !== false) ?? true
  }
}

/**
 * Resolves the host-selected open rider pack (e.g. `rider/basic` / `cn.cyclestop.demo.rider.basic`).
 * - Never blindly picks the first rider pack when `selection` is omitted in official mode.
 * - Matches exact `(id, version?, digest?, source?)` against bundled open packs, or accepts
 *   a host-validated local rider pack carrying `entry` / `skeletonVersion`.
 * - In demo mode only, an omitted selection resolves explicitly to the built-in `rider/basic` pack.
 */
export function resolveSelectedRiderPack(
  selection?: RiderPackSelection | null
): OpenRiderPackSummary | null {
  const packs = openPacksIndex?.packs ?? []

  if (selection === null) {
    return null
  }

  if (selection !== undefined) {
    const requestedId = selection.id?.trim()
    if (!requestedId) return null

    const matched = packs.find(pack => {
      if (pack.manifest?.type !== 'rider') return false
      const idMatches = pack.manifest.id === requestedId || pack.path === requestedId
      if (!idMatches) return false
      if (selection.source && pack.source !== selection.source) return false
      if (selection.version && pack.manifest.version !== selection.version) return false
      if (selection.digest && pack.digest !== selection.digest) return false
      return true
    })

    if (matched) {
      return summarizeRiderEntry(
        {
          packId: matched.manifest.id,
          version: matched.manifest.version,
          digest: matched.digest,
          source: matched.source,
          path: matched.path,
          fallbackSkeletonVersion: selection.skeletonVersion,
          fallbackSkeletonTier: selection.skeletonTier,
          fallbackWheelRadiusM: selection.visualWheelRadiusM
        },
        matched.entry
      )
    }

    // Allow host-validated local/sandbox rider packs not embedded in the demo virtual index.
    if (selection.entry || (selection.source === 'local' && selection.skeletonVersion)) {
      return summarizeRiderEntry(
        {
          packId: requestedId,
          version: selection.version ?? '0.0.0',
          digest: selection.digest ?? '',
          source: selection.source ?? 'local',
          path: selection.path ?? requestedId,
          fallbackSkeletonVersion: selection.skeletonVersion,
          fallbackSkeletonTier: selection.skeletonTier,
          fallbackWheelRadiusM: selection.visualWheelRadiusM
        },
        selection.entry
      )
    }

    return null
  }

  // Omitted selection: official mode keeps official curated rider (returns null);
  // demo mode explicitly resolves the built-in `rider/basic` slot by path.
  if (CYCLIST_BINARY_ASSETS_ENABLED && import.meta.env.CYCLESTOP_PACK_MODE !== 'demo') {
    return null
  }
  const builtInDemo = packs.find(
    pack => pack.manifest?.type === 'rider' && pack.path === DEFAULT_DEMO_RIDER_PATH
  )
  if (!builtInDemo) return null
  return summarizeRiderEntry(
    {
      packId: builtInDemo.manifest.id,
      version: builtInDemo.manifest.version,
      digest: builtInDemo.digest,
      source: builtInDemo.source,
      path: builtInDemo.path
    },
    builtInDemo.entry
  )
}

/**
 * Returns true when rendering should use the shared procedural rider/bike assembler:
 * - Always true in demo mode (`!CYCLIST_BINARY_ASSETS_ENABLED`),
 * - True in official mode whenever the host explicitly selects a valid open rider pack (e.g. `rider/basic`).
 */
export function shouldUseProceduralRiderPack(selection?: RiderPackSelection | null): boolean {
  if (!CYCLIST_BINARY_ASSETS_ENABLED) return true
  if (selection === undefined || selection === null) return false
  return resolveSelectedRiderPack(selection) !== null
}

/**
 * Applies bike paint/accent/sidewall colorway from `RIDER_BIKE_MODELS` onto procedural materials
 * so all bike models have distinct, live-swappable appearance with zero binary GLB/WebP assets.
 */
export function applyProceduralBikeColorway(
  materials: CyclistMaterials,
  bikeModelId: RiderBikeModelId | BikeTemplateId = 'aero-ssr-lite'
): void {
  const canonicalId: RiderBikeModelId =
    bikeModelId === 'pacer-aero-standard' ? 'pacer-cyan-aero' : bikeModelId
  const spec = RIDER_BIKE_MODELS[canonicalId] ?? RIDER_BIKE_MODELS['aero-ssr-lite']
  materials.carbonFrame.color.setHex(spec.fallbackFrameHex)
  materials.carbonAccent.color.setHex(spec.fallbackAccentHex)
  materials.tire.color.setHex(spec.tanWall ? 0x6b5134 : 0x17191c)
  materials.carbonFrame.needsUpdate = true
  materials.carbonAccent.needsUpdate = true
  materials.tire.needsUpdate = true
}

/**
 * Shared live-activity procedural road-bike assembler: configures colorway and builds
 * frame, fork, handlebars, saddle, two spinning wheels, crank, and pedals.
 */
export function assembleProceduralRoadBike(
  materials: CyclistMaterials,
  bikeModelId: RiderBikeModelId = 'aero-ssr-lite',
  riderPack?: RiderPackSelection | null
): RoadBikeParts {
  applyProceduralBikeColorway(materials, bikeModelId)
  const parts = createRoadBike(materials)
  const summary = resolveSelectedRiderPack(riderPack)
  if (summary) {
    parts.group.userData.riderPackId = summary.packId
    parts.group.userData.skeletonVersion = summary.skeletonVersion
    parts.group.userData.visualWheelRadiusM = summary.visualWheelRadiusM
  }
  return parts
}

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
  if (!merged) throw new Error('Failed to merge procedural bike template geometries')
  merged.computeBoundingSphere()
  return merged
}

function cylBetween(a: T.Vector3, b: T.Vector3, rA: number, rB = rA, segs = 10): T.BufferGeometry {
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

function buildSharedFrameGeometry(): T.BufferGeometry {
  const parts: T.BufferGeometry[] = []
  const stemTop = headTubeTop.clone().add(new T.Vector3(0, 0.02, -0.01))
  const seatDrop = seatCluster.clone().lerp(bottomBracket, 0.25)

  parts.push(
    cylBetween(bottomBracket, seatCluster, 0.018, 0.016, 10),
    cylBetween(bottomBracket, headTubeBottom, 0.025, 0.021, 10),
    cylBetween(seatCluster, headTubeTop, 0.016, 0.019, 10),
    cylBetween(headTubeBottom, headTubeTop, 0.022, 0.022, 10),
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
      cylBetween(headTubeBottom.clone().add(new T.Vector3(side * 0.016, -0.01, 0)), frontDrop, 0.014, 0.010, 8)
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

function buildSharedWheelGeometry(isRear: boolean, radius: number): T.BufferGeometry {
  const tireTube = 0.015
  const tireCenterR = radius - tireTube
  const tire = new T.TorusGeometry(tireCenterR, tireTube, 10, 36)
  tire.rotateY(Math.PI / 2)

  const rimProfile: T.Vector2[] = [
    new T.Vector2(radius - 0.026, -0.013),
    new T.Vector2(radius - 0.055, -0.014),
    new T.Vector2(radius - 0.078, 0.0),
    new T.Vector2(radius - 0.055, 0.014),
    new T.Vector2(radius - 0.026, 0.013)
  ]
  const rim = new T.LatheGeometry(rimProfile, 36)
  rim.rotateZ(Math.PI / 2)
  const hubHalfW = isRear ? 0.067 : 0.05
  const parts: T.BufferGeometry[] = [
    tire,
    rim,
    cylBetween(new T.Vector3(-hubHalfW, 0, 0), new T.Vector3(hubHalfW, 0, 0), 0.014, 0.014, 12)
  ]
  for (let i = 0; i < 6; i += 1) {
    const a = (i / 6) * Math.PI
    const spoke = cylBetween(
      new T.Vector3(0, Math.cos(a) * (radius - 0.06), Math.sin(a) * (radius - 0.06)),
      new T.Vector3(0, -Math.cos(a) * (radius - 0.06), -Math.sin(a) * (radius - 0.06)),
      0.0022,
      0.0022,
      4
    )
    parts.push(spoke)
  }
  if (isRear) {
    const cassette = new T.CylinderGeometry(0.056, 0.024, 0.03, 14)
    cassette.rotateZ(Math.PI / 2)
    cassette.translate(-0.045, 0, 0)
    parts.push(cassette)
  }
  return mergeStaticParts(parts)
}

function buildSharedCrankGeometry(): T.BufferGeometry {
  const chainring = new T.CylinderGeometry(0.104, 0.104, 0.006, 20)
  chainring.rotateZ(Math.PI / 2)
  chainring.translate(-0.052, 0, 0)
  const armL = boxAt(0.014, pedalRadius, 0.024, 0.074, pedalRadius * 0.5, 0)
  const armR = boxAt(0.014, pedalRadius, 0.024, -0.074, -pedalRadius * 0.5, 0)
  const spindle = cylBetween(new T.Vector3(-0.085, 0, 0), new T.Vector3(0.085, 0, 0), 0.013, 0.013, 10)
  return mergeStaticParts([chainring, armL, armR, spindle])
}

function buildSharedPedalGeometry(): T.BufferGeometry {
  return boxAt(0.088, 0.016, 0.064, 0, 0, 0)
}

/**
 * Shared garage & pacer procedural bike template builder: creates a painted, pooled
 * `CachedBikeModelTemplate` (frame + front/rear wheels + crank + pedals) honoring
 * the host-selected rider pack metadata with zero GLB files.
 */
export function buildProceduralBikeTemplate(
  bikeModelId: BikeTemplateId,
  baseMaterials: CyclistMaterials,
  registerGeometry: (geo: T.BufferGeometry) => void,
  registerMaterial: (mat: T.Material) => void,
  riderPack?: RiderPackSelection | OpenRiderPackSummary | null
): CachedBikeModelTemplate {
  const canonicalId: RiderBikeModelId =
    bikeModelId === 'pacer-aero-standard' ? 'pacer-cyan-aero' : bikeModelId
  const spec = RIDER_BIKE_MODELS[canonicalId] ?? RIDER_BIKE_MODELS['aero-ssr-lite']
  const packSummary =
    riderPack && 'packId' in riderPack
      ? riderPack
      : resolveSelectedRiderPack(riderPack)
  const radius = packSummary?.visualWheelRadiusM ?? wheelRadius

  const frameGeo = buildSharedFrameGeometry()
  const frontWheelGeo = buildSharedWheelGeometry(false, radius)
  const rearWheelGeo = buildSharedWheelGeometry(true, radius)
  const crankGeo = buildSharedCrankGeometry()
  const pedalLGeo = buildSharedPedalGeometry()
  const pedalRGeo = buildSharedPedalGeometry()
  for (const g of [frameGeo, frontWheelGeo, rearWheelGeo, crankGeo, pedalLGeo, pedalRGeo]) {
    registerGeometry(g)
  }

  const frameMat = new T.MeshStandardMaterial({
    color: spec.fallbackFrameHex,
    roughness: 0.34,
    metalness: 0.32,
    envMapIntensity: 0.95
  })
  const wheelMat = new T.MeshStandardMaterial({
    color: spec.tanWall ? 0x3b3328 : 0x1e2329,
    roughness: 0.62,
    metalness: 0.16,
    envMapIntensity: 0.65
  })
  registerMaterial(frameMat)
  registerMaterial(wheelMat)

  return {
    id: bikeModelId,
    frameMesh: { geometry: frameGeo, material: frameMat },
    frontWheelMesh: { geometry: frontWheelGeo, material: wheelMat, position: frontAxle.clone() },
    rearWheelMesh: { geometry: rearWheelGeo, material: wheelMat, position: rearAxle.clone() },
    crankMesh: { geometry: crankGeo, material: baseMaterials.alloyDark, position: bottomBracket.clone() },
    pedalLMesh: {
      geometry: pedalLGeo,
      material: baseMaterials.alloyDark,
      position: new T.Vector3(pedalHalfWidth, pedalRadius, 0)
    },
    pedalRMesh: {
      geometry: pedalRGeo,
      material: baseMaterials.alloyDark,
      position: new T.Vector3(-pedalHalfWidth, -pedalRadius, 0)
    }
  }
}
