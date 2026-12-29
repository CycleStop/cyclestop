import * as T from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { loadBundledGlb } from '../sceneAssets'
import { CYCLIST_BINARY_ASSETS_ENABLED, CYCLIST_SURFACE_URLS } from './cyclistBinaryAssets'
import {
  buildProceduralBikeTemplate,
  resolveSelectedRiderPack,
  shouldUseProceduralRiderPack,
  type OpenRiderPackSummary,
  type RiderPackSelection
} from './proceduralRiderAssembler'
import {
  RIDER_BIKE_MODELS,
  RIDER_HELMETS,
  RIDER_KITS,
  RIDER_LENSES,
  RIDER_SHOES,
  resolveRiderBodyProfile,
  type RiderAppearancePreset,
  type RiderBikeModelId,
  type RiderHairStyle,
  type RiderHelmetId,
  type RiderKitId,
  type RiderLensId,
  type RiderShoeId,
  type RiderSockTone
} from './riderAppearanceCatalog'

const {
  jerseyNorUrl,
  jerseyRoughUrl,
  bibDiffUrl,
  bibNorUrl,
  bibRoughUrl,
  shoeNorUrl,
  shoeRoughUrl,
  sockDiffUrl,
  sockNorUrl,
  carbonDiffUrl,
  carbonNorUrl,
  carbonRoughUrl,
  skinDiffUrl,
  skinNorUrl,
  headDiffUrl,
  headNorUrl,
  hairDiffUrl,
  hairNorUrl,
  helmetNorUrl,
  helmetRoughUrl,
  pacerFrameUrl
} = CYCLIST_SURFACE_URLS

export type CyclistMaterials = {
  jersey: T.MeshStandardMaterial
  bib: T.MeshStandardMaterial
  skin: T.MeshStandardMaterial
  headSkin: T.MeshStandardMaterial
  sock: T.MeshStandardMaterial
  shoeUpper: T.MeshStandardMaterial
  shoeCarbon: T.MeshStandardMaterial
  boaDial: T.MeshStandardMaterial
  glove: T.MeshStandardMaterial
  hair: T.MeshStandardMaterial
  helmetShell: T.MeshStandardMaterial
  helmetLiner: T.MeshStandardMaterial
  helmetStrap: T.MeshStandardMaterial
  sunglassFrame: T.MeshStandardMaterial
  sunglassLens: T.MeshStandardMaterial
  carbonFrame: T.MeshStandardMaterial
  carbonRim: T.MeshStandardMaterial
  carbonAccent: T.MeshStandardMaterial
  tire: T.MeshStandardMaterial
  barTape: T.MeshStandardMaterial
  hoodRubber: T.MeshStandardMaterial
  saddleTop: T.MeshStandardMaterial
  alloyDark: T.MeshStandardMaterial
  steelBright: T.MeshStandardMaterial
  bottleBody: T.MeshStandardMaterial
  bottleCap: T.MeshStandardMaterial
}

function makeFallbackTexture(srgb: boolean, rgba: [number, number, number, number]): T.DataTexture {
  const data = new Uint8Array(rgba)
  const tex = new T.DataTexture(data, 1, 1, T.RGBAFormat)
  if (srgb) tex.colorSpace = T.SRGBColorSpace
  tex.needsUpdate = true
  return tex
}

export type CyclistTextureQuality = 'low' | 'standard' | 'high'

export function resolveCyclistTextureAnisotropy(quality?: CyclistTextureQuality): number {
  if (quality === 'low') return 2
  if (quality === 'standard') return 4
  return 8
}

function loadBundledTexture(
  loader: T.TextureLoader | null,
  url: string,
  opts: {
    srgb?: boolean
    repeat?: [number, number]
    clampV?: boolean
    fallback: [number, number, number, number]
    anisotropy?: number
  },
  onLoad: () => void,
  onError?: () => void
): T.Texture {
  const tex =
    loader && CYCLIST_BINARY_ASSETS_ENABLED && url
      ? loader.load(url, onLoad, undefined, onError)
      : makeFallbackTexture(Boolean(opts.srgb), opts.fallback)
  tex.wrapS = T.RepeatWrapping
  tex.wrapT = opts.clampV ? T.ClampToEdgeWrapping : T.RepeatWrapping
  if (opts.repeat) tex.repeat.set(opts.repeat[0], opts.repeat[1])
  if (opts.srgb) tex.colorSpace = T.SRGBColorSpace
  tex.anisotropy = opts.anisotropy ?? 8
  return tex
}

export function createCyclistMaterials(
  onError?: () => void,
  appearance?: Partial<RiderAppearancePreset>,
  quality?: CyclistTextureQuality,
  riderPack?: RiderPackSelection | null
): CyclistMaterials & { ready: Promise<void> } {
  const useProceduralOnly = shouldUseProceduralRiderPack(riderPack)
  const canLoadDom =
    !useProceduralOnly &&
    CYCLIST_BINARY_ASSETS_ENABLED &&
    typeof document !== 'undefined' &&
    typeof Image !== 'undefined'
  const loader = canLoadDom ? new T.TextureLoader() : null
  const textureAnisotropy = resolveCyclistTextureAnisotropy(quality)

  const kitSpec = RIDER_KITS[appearance?.kitId ?? 'c2-white'] ?? RIDER_KITS['c2-white']
  const helmetSpec = RIDER_HELMETS[appearance?.helmetId ?? 'white'] ?? RIDER_HELMETS.white
  const shoeSpec = RIDER_SHOES[appearance?.shoeId ?? 'white'] ?? RIDER_SHOES.white
  const lensSpec = RIDER_LENSES[appearance?.lensId ?? 'dark-smoke'] ?? RIDER_LENSES['dark-smoke']
  const sockTone: RiderSockTone = appearance?.sockTone ?? 'white'
  const hairStyle = resolveRiderBodyProfile(appearance?.bodyProfileId).hairStyle

  const pending: Promise<void>[] = []
  const load = (url: string, opts: Parameters<typeof loadBundledTexture>[2]) => {
    const withAniso = { ...opts, anisotropy: textureAnisotropy }
    if (!loader) return loadBundledTexture(null, url, withAniso, () => {})
    let finish!: () => void
    pending.push(new Promise<void>(resolve => { finish = resolve }))
    return loadBundledTexture(loader, url, withAniso, finish, onError)
  }

  const jerseyMap = load(kitSpec.albedoUrl, {
    srgb: true,
    clampV: true,
    fallback: [kitSpec.fallbackRgba[0], kitSpec.fallbackRgba[1], kitSpec.fallbackRgba[2], kitSpec.fallbackRgba[3]]
  })
  const jerseyNor = load(jerseyNorUrl, { clampV: true, fallback: [128, 128, 255, 255] })
  const jerseyRough = load(jerseyRoughUrl, { clampV: true, fallback: [224, 224, 224, 255] })

  const bibMap = load(bibDiffUrl, { srgb: true, clampV: true, fallback: [20, 23, 27, 255] })
  const bibNor = load(bibNorUrl, { clampV: true, fallback: [128, 128, 255, 255] })
  const bibRough = load(bibRoughUrl, { clampV: true, fallback: [215, 215, 215, 255] })

  const shoeMap = load(shoeSpec.albedoUrl, {
    srgb: true,
    clampV: true,
    fallback: [shoeSpec.fallbackRgba[0], shoeSpec.fallbackRgba[1], shoeSpec.fallbackRgba[2], shoeSpec.fallbackRgba[3]]
  })
  const shoeNor = load(shoeNorUrl, { clampV: true, fallback: [128, 128, 255, 255] })
  const shoeRough = load(shoeRoughUrl, { clampV: true, fallback: [120, 120, 120, 255] })

  const sockMap = sockTone === 'dark' ? null : load(sockDiffUrl, { srgb: true, clampV: true, fallback: [236, 236, 229, 255] })
  const sockNor = load(sockNorUrl, { clampV: true, fallback: [128, 128, 255, 255] })

  const carbonMap = load(carbonDiffUrl, { srgb: true, repeat: [2, 2], fallback: [30, 38, 44, 255] })
  const carbonNor = load(carbonNorUrl, { repeat: [2, 2], fallback: [128, 128, 255, 255] })
  const carbonRough = load(carbonRoughUrl, { repeat: [2, 2], fallback: [96, 96, 96, 255] })

  const skinMap = load(skinDiffUrl, { srgb: true, repeat: [2, 2], fallback: [191, 139, 105, 255] })
  const skinNor = load(skinNorUrl, { repeat: [2, 2], fallback: [128, 128, 255, 255] })
  const headMap = load(headDiffUrl, { srgb: true, clampV: true, fallback: [194, 141, 108, 255] })
  const headNor = load(headNorUrl, { clampV: true, fallback: [128, 128, 255, 255] })
  const hairMap = load(hairDiffUrl, { srgb: true, repeat: [3, 2], fallback: [39, 31, 26, 255] })
  const hairNor = load(hairNorUrl, { repeat: [3, 2], fallback: [128, 128, 255, 255] })
  const helmetMap = load(helmetSpec.albedoUrl, {
    srgb: true,
    clampV: true,
    fallback: [helmetSpec.fallbackRgba[0], helmetSpec.fallbackRgba[1], helmetSpec.fallbackRgba[2], helmetSpec.fallbackRgba[3]]
  })
  const helmetNor = load(helmetNorUrl, { clampV: true, fallback: [128, 128, 255, 255] })
  const helmetRough = load(helmetRoughUrl, { clampV: true, fallback: [92, 92, 92, 255] })

  const jersey = new T.MeshStandardMaterial({
    map: jerseyMap,
    normalMap: jerseyNor,
    normalScale: new T.Vector2(0.85, 0.85),
    roughnessMap: jerseyRough,
    roughness: 1.0,
    metalness: 0.0,
    envMapIntensity: 0.42
  })

  const bib = new T.MeshStandardMaterial({
    map: bibMap,
    normalMap: bibNor,
    normalScale: new T.Vector2(0.75, 0.75),
    roughnessMap: bibRough,
    roughness: 1.0,
    metalness: 0.0,
    envMapIntensity: 0.38
  })

  const skin = new T.MeshStandardMaterial({
    map: skinMap,
    normalMap: skinNor,
    normalScale: new T.Vector2(0.32, 0.32),
    roughness: 0.64,
    metalness: 0.0,
    envMapIntensity: 0.45
  })

  const headSkin = new T.MeshStandardMaterial({
    map: headMap,
    normalMap: headNor,
    normalScale: new T.Vector2(0.55, 0.55),
    roughness: 0.62,
    metalness: 0.0,
    envMapIntensity: 0.44
  })

  const sock = new T.MeshStandardMaterial({
    ...(sockMap ? { map: sockMap } : { color: 0x242930 }),
    normalMap: sockNor,
    normalScale: new T.Vector2(0.95, 0.95),
    roughness: 0.92,
    metalness: 0.0,
    envMapIntensity: sockTone === 'dark' ? 0.34 : 0.36
  })

  const shoeUpper = new T.MeshStandardMaterial({
    map: shoeMap,
    normalMap: shoeNor,
    normalScale: new T.Vector2(0.68, 0.68),
    roughnessMap: shoeRough,
    roughness: 1.0,
    metalness: 0.03,
    envMapIntensity: 0.65
  })

  const shoeCarbon = new T.MeshStandardMaterial({
    map: carbonMap,
    normalMap: carbonNor,
    normalScale: new T.Vector2(0.45, 0.45),
    roughness: 0.28,
    metalness: 0.25,
    envMapIntensity: 0.95
  })

  const boaDial = new T.MeshStandardMaterial({
    color: 0x1b2026,
    roughness: 0.26,
    metalness: 0.78,
    envMapIntensity: 1.1
  })

  const glove = new T.MeshStandardMaterial({
    color: 0x20252b,
    normalMap: bibNor,
    normalScale: new T.Vector2(0.55, 0.55),
    roughness: 0.84,
    metalness: 0.0,
    envMapIntensity: 0.38
  })

  const hair = new T.MeshStandardMaterial({
    map: hairMap,
    normalMap: hairNor,
    normalScale: new T.Vector2(0.75, 0.75),
    color: hairStyle === 'ponytail-brown' ? 0xc88d68 : 0xffffff,
    roughness: hairStyle === 'ponytail-brown' ? 0.72 : 0.78,
    metalness: 0.02,
    envMapIntensity: 0.42
  })

  const helmetShell = new T.MeshStandardMaterial({
    map: helmetMap,
    normalMap: helmetNor,
    normalScale: new T.Vector2(0.75, 0.75),
    roughnessMap: helmetRough,
    roughness: 1.0,
    metalness: 0.06,
    envMapIntensity: 0.85
  })

  const helmetLiner = new T.MeshStandardMaterial({
    color: 0x101317,
    roughness: 0.94,
    metalness: 0.0,
    envMapIntensity: 0.18
  })

  const helmetStrap = new T.MeshStandardMaterial({
    color: 0x191d22,
    roughness: 0.86,
    metalness: 0.0
  })

  const sunglassFrame = new T.MeshStandardMaterial({
    color: 0x171c21,
    roughness: 0.34,
    metalness: 0.18,
    envMapIntensity: 0.82
  })

  const sunglassLens = new T.MeshStandardMaterial({
    vertexColors: true,
    color: lensSpec.colorHex,
    roughness: lensSpec.roughness,
    metalness: lensSpec.metalness,
    envMapIntensity: lensSpec.envMapIntensity
  })

  const carbonFrame = new T.MeshStandardMaterial({
    map: carbonMap,
    normalMap: carbonNor,
    normalScale: new T.Vector2(0.38, 0.38),
    roughnessMap: carbonRough,
    roughness: 0.92,
    metalness: 0.24,
    envMapIntensity: 0.9
  })

  const carbonRim = new T.MeshStandardMaterial({
    map: carbonMap,
    normalMap: carbonNor,
    normalScale: new T.Vector2(0.32, 0.32),
    roughnessMap: carbonRough,
    roughness: 0.78,
    metalness: 0.28,
    envMapIntensity: 1.0
  })

  const carbonAccent = new T.MeshStandardMaterial({
    color: 0x3a5244,
    roughness: 0.38,
    metalness: 0.34,
    envMapIntensity: 0.95
  })

  const tire = new T.MeshStandardMaterial({
    color: 0x17191c,
    roughness: 0.88,
    metalness: 0.02,
    envMapIntensity: 0.32
  })

  const barTape = new T.MeshStandardMaterial({
    color: 0x171a1e,
    normalMap: shoeNor,
    normalScale: new T.Vector2(0.55, 0.55),
    roughness: 0.9,
    metalness: 0.0,
    envMapIntensity: 0.3
  })

  const hoodRubber = new T.MeshStandardMaterial({
    color: 0x1b1e23,
    roughness: 0.78,
    metalness: 0.02,
    envMapIntensity: 0.35
  })

  const saddleTop = new T.MeshStandardMaterial({
    color: 0x1a1d22,
    normalMap: bibNor,
    normalScale: new T.Vector2(0.35, 0.35),
    roughness: 0.76,
    metalness: 0.04,
    envMapIntensity: 0.42
  })

  const alloyDark = new T.MeshStandardMaterial({
    color: 0x262b31,
    roughness: 0.28,
    metalness: 0.82,
    envMapIntensity: 1.15
  })

  const steelBright = new T.MeshStandardMaterial({
    color: 0xbac4ca,
    roughness: 0.24,
    metalness: 0.88,
    envMapIntensity: 1.3
  })

  const bottleBody = new T.MeshStandardMaterial({
    color: 0x283431,
    roughness: 0.46,
    metalness: 0.04,
    envMapIntensity: 0.65
  })

  const bottleCap = new T.MeshStandardMaterial({
    color: 0x14171a,
    roughness: 0.72,
    metalness: 0.02
  })

  const materials = {
    jersey, bib, skin, headSkin, sock, shoeUpper, shoeCarbon, boaDial, glove, hair,
    helmetShell, helmetLiner, helmetStrap, sunglassFrame, sunglassLens,
    carbonFrame, carbonRim, carbonAccent, tire, barTape, hoodRubber, saddleTop,
    alloyDark, steelBright, bottleBody, bottleCap
  }
  for (const mat of Object.values(materials)) {
    mat.emissive.setHex(0x000000)
    mat.emissiveIntensity = 0
  }
  // Keep material enumeration limited to GPU resources.
  return Object.defineProperty(materials, 'ready', {
    value: Promise.all(pending).then(() => {})
  }) as CyclistMaterials & { ready: Promise<void> }
}

// The paint atlas uses constant swatch-centre UVs for hardware and a padded
// strip for the down-tube lettering. Filter that strip during fly-bys.
export function configureBikeAtlas(texture: T.Texture) {
  texture.generateMipmaps = true
  texture.minFilter = T.LinearMipmapLinearFilter
  texture.magFilter = T.LinearFilter
  texture.needsUpdate = true
}

// Local rendering choice only. The garage and shared appearance protocol still have four bikes.
export type BikeTemplateId = RiderBikeModelId | 'pacer-aero-standard'

/** Replace the head tube once per pool. Leave the shared player frame untouched. */
function assemblePacerFrame(base: T.BufferGeometry, headset: T.Mesh): T.BufferGeometry {
  const index = base.getIndex()
  const { baseIndexCount, replaceIndexSpans } = headset.userData
  if (!index || index.count !== baseIndexCount || !replaceIndexSpans?.length) {
    return base
  }
  const retained = new T.BufferGeometry()
  for (const [name, attribute] of Object.entries(base.attributes)) retained.setAttribute(name, attribute)
  const indices = Array.from(index.array)
  // The Blender exporter records sorted, non-overlapping spans in the original index buffer.
  for (let i = replaceIndexSpans.length - 1; i >= 0; i--) {
    const [start, end] = replaceIndexSpans[i]
    indices.splice(start, end - start)
  }
  retained.setIndex(indices)
  return mergeGeometries([retained, headset.geometry]) ?? base
}

export type CachedBikeModelTemplate = {
  readonly id: BikeTemplateId
  readonly frameMesh: { geometry: T.BufferGeometry; material: T.Material }
  readonly frontWheelMesh: { geometry: T.BufferGeometry; material: T.Material; position: T.Vector3 }
  readonly rearWheelMesh: { geometry: T.BufferGeometry; material: T.Material; position: T.Vector3 }
  readonly crankMesh: { geometry: T.BufferGeometry; material: T.Material; position: T.Vector3 }
  readonly pedalLMesh?: { geometry: T.BufferGeometry; material: T.Material; position: T.Vector3 }
  readonly pedalRMesh?: { geometry: T.BufferGeometry; material: T.Material; position: T.Vector3 }
}

export type SharedCyclistAssetPool = {
  readonly materials: CyclistMaterials & { ready: Promise<void> }
  readonly sharedMaterials: Set<T.Material>
  readonly sharedTextures: Set<T.Texture>
  readonly sharedGeometries: Set<T.BufferGeometry>
  readonly ready: Promise<void>
  readonly activeRiderPack: OpenRiderPackSummary | null
  readonly useProceduralRiderPack: boolean
  getJerseyMaterial(kitId: RiderKitId): T.MeshStandardMaterial
  getHelmetMaterial(helmetId: RiderHelmetId): T.MeshStandardMaterial
  getShoeMaterial(shoeId: RiderShoeId): T.MeshStandardMaterial
  getLensMaterial(lensId: RiderLensId): T.MeshStandardMaterial
  getHairMaterial(hairStyle: RiderHairStyle): T.MeshStandardMaterial
  getSockMaterial(tone: RiderSockTone): T.MeshStandardMaterial
  getCachedBikeTemplate(bikeModelId: BikeTemplateId): CachedBikeModelTemplate | null
  loadBikeModelTemplate(bikeModelId: BikeTemplateId): Promise<CachedBikeModelTemplate | null>
  dispose(): void
}

/**
 * Creates a scene-scoped GPU asset pool holding the bundled cyclist WebP textures,
 * 6 realistic non-emissive kit variants, 3 helmets, 2 shoes, 3 lenses, 4 lightweight 6-DC GLB bike templates,
 * and shared procedural geometries so up to 5 remote ghost cyclists add zero duplicate textures/geometries
 * and dispose cleanly exactly once.
 */
export function createSharedCyclistAssetPool(
  onError?: () => void,
  quality?: CyclistTextureQuality,
  riderPack?: RiderPackSelection | null
): SharedCyclistAssetPool {
  const activeRiderPack = resolveSelectedRiderPack(riderPack)
  const useProceduralRiderPack = shouldUseProceduralRiderPack(riderPack)
  const materials = createCyclistMaterials(onError, undefined, quality, riderPack)
  const textureAnisotropy = resolveCyclistTextureAnisotropy(quality)
  const sharedMaterials = new Set<T.Material>()
  const sharedTextures = new Set<T.Texture>()
  const sharedGeometries = new Set<T.BufferGeometry>()
  const canLoadDom =
    !useProceduralRiderPack &&
    CYCLIST_BINARY_ASSETS_ENABLED &&
    typeof document !== 'undefined' &&
    typeof Image !== 'undefined'
  const loader = canLoadDom ? new T.TextureLoader() : null

  for (const mat of Object.values(materials)) {
    if (mat instanceof T.Material) {
      sharedMaterials.add(mat)
      for (const value of Object.values(mat)) {
        if (value instanceof T.Texture) sharedTextures.add(value)
      }
    }
  }

  const jerseyCache = new Map<RiderKitId, T.MeshStandardMaterial>([['c2-white', materials.jersey]])
  const helmetCache = new Map<RiderHelmetId, T.MeshStandardMaterial>([['white', materials.helmetShell]])
  const shoeCache = new Map<RiderShoeId, T.MeshStandardMaterial>([['white', materials.shoeUpper]])
  const lensCache = new Map<RiderLensId, T.MeshStandardMaterial>()
  const hairCache = new Map<'dark' | 'brown', T.MeshStandardMaterial>([['dark', materials.hair]])
  const sockCache = new Map<RiderSockTone, T.MeshStandardMaterial>([['white', materials.sock]])
  const bikeTemplateCache = new Map<BikeTemplateId, CachedBikeModelTemplate>()
  const bikeLoadPromises = new Map<BikeTemplateId, Promise<CachedBikeModelTemplate | null>>()

  let disposed = false

  function loadPooledAlbedo(url: string, fallback: readonly [number, number, number, number]): T.Texture {
    const tex = loadBundledTexture(
      loader,
      url,
      {
        srgb: true,
        clampV: true,
        fallback: [fallback[0], fallback[1], fallback[2], fallback[3]],
        anisotropy: textureAnisotropy
      },
      () => {},
      onError
    )
    sharedTextures.add(tex)
    return tex
  }

  function getJerseyMaterial(kitId: RiderKitId): T.MeshStandardMaterial {
    const existing = jerseyCache.get(kitId)
    if (existing) return existing
    const spec = RIDER_KITS[kitId] ?? RIDER_KITS['c2-white']
    const mat = materials.jersey.clone()
    mat.map = loadPooledAlbedo(spec.albedoUrl, spec.fallbackRgba)
    mat.color.setHex(0xffffff)
    mat.emissive.setHex(0x000000)
    mat.emissiveIntensity = 0
    mat.needsUpdate = true
    jerseyCache.set(kitId, mat)
    sharedMaterials.add(mat)
    return mat
  }

  function getHelmetMaterial(helmetId: RiderHelmetId): T.MeshStandardMaterial {
    const existing = helmetCache.get(helmetId)
    if (existing) return existing
    const spec = RIDER_HELMETS[helmetId] ?? RIDER_HELMETS.white
    const mat = materials.helmetShell.clone()
    mat.map = loadPooledAlbedo(spec.albedoUrl, spec.fallbackRgba)
    mat.color.setHex(0xffffff)
    mat.emissive.setHex(0x000000)
    mat.emissiveIntensity = 0
    mat.needsUpdate = true
    helmetCache.set(helmetId, mat)
    sharedMaterials.add(mat)
    return mat
  }

  function getShoeMaterial(shoeId: RiderShoeId): T.MeshStandardMaterial {
    const existing = shoeCache.get(shoeId)
    if (existing) return existing
    const spec = RIDER_SHOES[shoeId] ?? RIDER_SHOES.white
    const mat = materials.shoeUpper.clone()
    mat.map = loadPooledAlbedo(spec.albedoUrl, spec.fallbackRgba)
    mat.color.setHex(0xffffff)
    mat.emissive.setHex(0x000000)
    mat.emissiveIntensity = 0
    mat.needsUpdate = true
    shoeCache.set(shoeId, mat)
    sharedMaterials.add(mat)
    return mat
  }

  function getLensMaterial(lensId: RiderLensId): T.MeshStandardMaterial {
    const existing = lensCache.get(lensId)
    if (existing) return existing
    const spec = RIDER_LENSES[lensId] ?? RIDER_LENSES['dark-smoke']
    const mat = new T.MeshStandardMaterial({
      vertexColors: true,
      color: spec.colorHex,
      roughness: spec.roughness,
      metalness: spec.metalness,
      envMapIntensity: spec.envMapIntensity,
      emissive: 0x000000,
      emissiveIntensity: 0,
      side: T.DoubleSide
    })
    lensCache.set(lensId, mat)
    sharedMaterials.add(mat)
    return mat
  }

  function getHairMaterial(hairStyle: RiderHairStyle): T.MeshStandardMaterial {
    const key = hairStyle === 'ponytail-brown' ? 'brown' : 'dark'
    const existing = hairCache.get(key)
    if (existing) return existing
    const mat = materials.hair.clone()
    // Warm chestnut-brown tint over shared hair_diff/hair_nor (0 new textures!)
    mat.color.setHex(0xc88d68)
    mat.roughness = 0.72
    mat.needsUpdate = true
    hairCache.set(key, mat)
    sharedMaterials.add(mat)
    return mat
  }

  function getSockMaterial(tone: RiderSockTone): T.MeshStandardMaterial {
    const existing = sockCache.get(tone)
    if (existing) return existing
    const mat = new T.MeshStandardMaterial({
      color: 0x242930,
      normalMap: materials.sock.normalMap,
      normalScale: new T.Vector2(0.95, 0.95),
      roughness: 0.92,
      metalness: 0.0,
      emissive: 0x000000,
      emissiveIntensity: 0,
      envMapIntensity: 0.34
    })
    sockCache.set(tone, mat)
    sharedMaterials.add(mat)
    return mat
  }

  function extractSingleMesh(node: T.Object3D | undefined | null): { geometry: T.BufferGeometry; material: T.Material; position: T.Vector3 } | null {
    if (!node) return null
    let found: T.Mesh | null = null
    if (node instanceof T.Mesh) {
      found = node
    } else {
      node.traverse(child => {
        if (!found && child instanceof T.Mesh) found = child
      })
    }
    if (!found) return null
    const mat = Array.isArray(found.material) ? found.material[0] : found.material
    return {
      geometry: found.geometry,
      material: mat,
      position: node.position.clone()
    }
  }

  function getOrCreateProceduralBikeTemplate(bikeModelId: BikeTemplateId): CachedBikeModelTemplate {
    const existing = bikeTemplateCache.get(bikeModelId)
    if (existing) return existing
    const built = buildProceduralBikeTemplate(
      bikeModelId,
      materials,
      geo => sharedGeometries.add(geo),
      mat => sharedMaterials.add(mat),
      activeRiderPack
    )
    bikeTemplateCache.set(bikeModelId, built)
    return built
  }

  function getCachedBikeTemplate(bikeModelId: BikeTemplateId): CachedBikeModelTemplate | null {
    if (useProceduralRiderPack) {
      return getOrCreateProceduralBikeTemplate(bikeModelId)
    }
    return bikeTemplateCache.get(bikeModelId) ?? null
  }

  async function loadPacerBike(): Promise<CachedBikeModelTemplate | null> {
    const [base, part] = await Promise.all([
      loadBikeModelTemplate('aero-ssr-lite'),
      loadBundledGlb(pacerFrameUrl).catch(() => null)
    ])
    const headset = part?.scene.getObjectByName('PacerHeadset')
    try {
      if (disposed || !base) return null
      let geometry = base.frameMesh.geometry
      if (headset instanceof T.Mesh) {
        geometry = assemblePacerFrame(geometry, headset)
        sharedGeometries.add(geometry)
      }
      const template: CachedBikeModelTemplate = {
        ...base, id: 'pacer-aero-standard', frameMesh: { ...base.frameMesh, geometry }
      }
      bikeTemplateCache.set(template.id, template)
      return template
    } finally {
      if (headset instanceof T.Mesh) {
        headset.geometry.dispose()
        for (const mat of [headset.material].flat()) mat.dispose()
      }
    }
  }

  function loadBikeModelTemplate(bikeModelId: BikeTemplateId): Promise<CachedBikeModelTemplate | null> {
    if (useProceduralRiderPack) {
      return Promise.resolve(getOrCreateProceduralBikeTemplate(bikeModelId))
    }
    const cached = bikeTemplateCache.get(bikeModelId)
    if (cached) return Promise.resolve(cached)
    const inflight = bikeLoadPromises.get(bikeModelId)
    if (inflight) return inflight

    // Headless unit test environments without fetch/DOM gracefully use fallback geometry
    if (!canLoadDom || typeof fetch === 'undefined') {
      return Promise.resolve(null)
    }

    if (bikeModelId === 'pacer-aero-standard') {
      const promise = loadPacerBike().catch(() => null)
      bikeLoadPromises.set(bikeModelId, promise)
      return promise
    }
    const spec = RIDER_BIKE_MODELS[bikeModelId]
    if (!spec) return Promise.resolve(null)

    const promise = loadBundledGlb(spec.glbUrl)
      .then(({ scene }) => {
        if (disposed) {
          scene.traverse(obj => {
            if (!(obj instanceof T.Mesh)) return
            obj.geometry.dispose()
            for (const m of [obj.material].flat() as T.Material[]) {
              for (const val of Object.values(m)) {
                if (val instanceof T.Texture) val.dispose()
              }
              m.dispose()
            }
          })
          return null
        }

        const frame = extractSingleMesh(scene.getObjectByName('BikeFrame'))
        const front = extractSingleMesh(scene.getObjectByName('FrontWheel'))
        const rear = extractSingleMesh(scene.getObjectByName('RearWheel'))
        const crank = extractSingleMesh(scene.getObjectByName('Crank'))
        const pedalL = extractSingleMesh(scene.getObjectByName('PedalL'))
        const pedalR = extractSingleMesh(scene.getObjectByName('PedalR'))

        if (!frame || !front || !rear || !crank) {
          return null
        }

        // Keep the complete bike atlas in the pool, including the garage pedals.
        const parts = [frame, front, rear, crank, pedalL, pedalR]
        for (const part of parts) {
          if (!part) continue
          sharedGeometries.add(part.geometry)
          sharedMaterials.add(part.material)
          if (part.material instanceof T.MeshStandardMaterial) {
            part.material.emissive.setHex(0x000000)
            part.material.emissiveIntensity = 0
            part.material.envMapIntensity = 0.85
          }
          for (const val of Object.values(part.material)) {
            if (val instanceof T.Texture) {
              configureBikeAtlas(val)
              sharedTextures.add(val)
            }
          }
        }

        const template: CachedBikeModelTemplate = {
          id: bikeModelId,
          frameMesh: { geometry: frame.geometry, material: frame.material },
          frontWheelMesh: front,
          rearWheelMesh: rear,
          crankMesh: crank,
          ...(pedalL ? { pedalLMesh: pedalL } : {}),
          ...(pedalR ? { pedalRMesh: pedalR } : {})
        }
        bikeTemplateCache.set(bikeModelId, template)
        return template
      })
      .catch(() => null)

    bikeLoadPromises.set(bikeModelId, promise)
    return promise
  }

  return {
    materials,
    sharedMaterials,
    sharedTextures,
    sharedGeometries,
    ready: materials.ready,
    activeRiderPack,
    useProceduralRiderPack,
    getJerseyMaterial,
    getHelmetMaterial,
    getShoeMaterial,
    getLensMaterial,
    getHairMaterial,
    getSockMaterial,
    getCachedBikeTemplate,
    loadBikeModelTemplate,
    dispose() {
      if (disposed) return
      disposed = true
      sharedMaterials.forEach(mat => mat.dispose())
      sharedTextures.forEach(tex => tex.dispose())
      sharedGeometries.forEach(geo => geo.dispose())
      sharedGeometries.clear()
      sharedMaterials.clear()
      sharedTextures.clear()
      bikeTemplateCache.clear()
      bikeLoadPromises.clear()
    }
  }
}
