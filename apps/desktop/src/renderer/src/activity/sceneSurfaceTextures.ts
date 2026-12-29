import * as T from 'three'
import type { PbrMaps, SurfaceMaps, SurfaceQuality, SurfaceScenery } from './sceneSurfaces'

export const SURFACE_PROCEDURAL_ONLY = true as const

export const SURFACE_PBR_URLS = {
  road: ['', '', ''],
  meadow: ['', '', ''],
  aerial: ['', '', ''],
  rock: ['', '', ''],
  bark: ['', '', ''],
  stone: ['', '', ''],
  tea: ['', '', '']
} as const

export const SURFACE_FOLIAGE_URLS = {
  osmanthus: '',
  broadleaf: '',
  conifer: '',
  shrub: '',
  grass: '',
  fern: '',
  bamboo: ''
} as const

export const SURFACE_MASSIF_URLS = {
  sayram: { normal: '', splatAo: '' },
  alpe: { normal: '', splatAo: '' },
  wuzhishan: { normal: '', splatAo: '' },
  beijing: { normal: '', splatAo: '' },
  jiangnanPeaks: { normal: '', splatAo: '' },
  laoshan: { normal: '', splatAo: '' }
} as const

function hash2(x: number, y: number, seed: number): number {
  const n = Math.sin(x * 127.1 + y * 311.7 + seed * 74.7) * 43758.5453123
  return n - Math.floor(n)
}

function tileValueNoise(u: number, v: number, cells: number, seed: number): number {
  const fx = u * cells
  const fy = v * cells
  const ix = Math.floor(fx)
  const iy = Math.floor(fy)
  const tx = fx - ix
  const ty = fy - iy
  const sx = tx * tx * (3 - 2 * tx)
  const sy = ty * ty * (3 - 2 * ty)
  const x0 = ((ix % cells) + cells) % cells
  const x1 = (x0 + 1) % cells
  const y0 = ((iy % cells) + cells) % cells
  const y1 = (y0 + 1) % cells
  const a = hash2(x0, y0, seed)
  const b = hash2(x1, y0, seed)
  const c = hash2(x0, y1, seed)
  const d = hash2(x1, y1, seed)
  return (a + (b - a) * sx) * (1 - sy) + (c + (d - c) * sx) * sy
}

function makeDataTex(
  size: number,
  srgb: boolean,
  repeat: boolean,
  aniso: number,
  quality: SurfaceQuality,
  fill: (u: number, v: number, x: number, y: number) => readonly [number, number, number, number]
): T.DataTexture {
  const data = new Uint8Array(size * size * 4)
  for (let y = 0; y < size; y += 1) {
    const v = y / size
    for (let x = 0; x < size; x += 1) {
      const u = x / size
      const [r, g, b, a] = fill(u, v, x, y)
      const idx = (y * size + x) * 4
      data[idx] = Math.max(0, Math.min(255, Math.round(r)))
      data[idx + 1] = Math.max(0, Math.min(255, Math.round(g)))
      data[idx + 2] = Math.max(0, Math.min(255, Math.round(b)))
      data[idx + 3] = Math.max(0, Math.min(255, Math.round(a)))
    }
  }
  const tex = new T.DataTexture(data, size, size, T.RGBAFormat)
  tex.wrapS = tex.wrapT = repeat ? T.RepeatWrapping : T.ClampToEdgeWrapping
  tex.colorSpace = srgb ? T.SRGBColorSpace : T.NoColorSpace
  tex.anisotropy = aniso
  tex.generateMipmaps = true
  tex.minFilter = T.LinearMipmapLinearFilter
  tex.magFilter = T.LinearFilter
  tex.userData.surfaceQuality = quality
  tex.needsUpdate = true
  return tex
}

function makeNormalFromHeight(
  size: number,
  heightField: Float32Array,
  strength: number,
  aniso: number,
  quality: SurfaceQuality
): T.DataTexture {
  const data = new Uint8Array(size * size * 4)
  for (let y = 0; y < size; y += 1) {
    const ym = (y - 1 + size) % size
    const yp = (y + 1) % size
    for (let x = 0; x < size; x += 1) {
      const xm = (x - 1 + size) % size
      const xp = (x + 1) % size
      const dx = (heightField[y * size + xp] - heightField[y * size + xm]) * strength
      const dy = (heightField[yp * size + x] - heightField[ym * size + x]) * strength
      const invLen = 1 / Math.hypot(-dx, -dy, 1)
      const idx = (y * size + x) * 4
      data[idx] = Math.round(((-dx * invLen) * 0.5 + 0.5) * 255)
      data[idx + 1] = Math.round(((-dy * invLen) * 0.5 + 0.5) * 255)
      data[idx + 2] = Math.round((invLen * 0.5 + 0.5) * 255)
      data[idx + 3] = 255
    }
  }
  const tex = new T.DataTexture(data, size, size, T.RGBAFormat)
  tex.wrapS = tex.wrapT = T.RepeatWrapping
  tex.colorSpace = T.NoColorSpace
  tex.anisotropy = aniso
  tex.generateMipmaps = true
  tex.minFilter = T.LinearMipmapLinearFilter
  tex.magFilter = T.LinearFilter
  tex.userData.surfaceQuality = quality
  tex.needsUpdate = true
  return tex
}

function createProceduralPbr(
  size: number,
  aniso: number,
  quality: SurfaceQuality,
  seed: number,
  baseRgb: readonly [number, number, number],
  variation: number,
  roughBase: number,
  roughVar: number,
  normalStrength: number,
  streakY = 1
): PbrMaps {
  const height = new Float32Array(size * size)
  const colorData = new Uint8Array(size * size * 4)
  const roughData = new Uint8Array(size * size * 4)
  for (let y = 0; y < size; y += 1) {
    const v = y / size
    for (let x = 0; x < size; x += 1) {
      const u = x / size
      const low = tileValueNoise(u, v * streakY, 8, seed)
      const mid = tileValueNoise(u, v * streakY, 20, seed + 17)
      const fine = hash2(x, y, seed + 53)
      const h = low * 0.48 + mid * 0.34 + fine * 0.18
      height[y * size + x] = h
      const delta = (h - 0.5) * 2 * variation
      const idx = (y * size + x) * 4
      colorData[idx] = Math.max(0, Math.min(255, Math.round(baseRgb[0] + delta)))
      colorData[idx + 1] = Math.max(0, Math.min(255, Math.round(baseRgb[1] + delta)))
      colorData[idx + 2] = Math.max(0, Math.min(255, Math.round(baseRgb[2] + delta)))
      colorData[idx + 3] = 255

      const rv = Math.max(0.25, Math.min(0.98, roughBase + (0.5 - h) * roughVar))
      const rb = Math.round(rv * 255)
      roughData[idx] = rb
      roughData[idx + 1] = rb
      roughData[idx + 2] = rb
      roughData[idx + 3] = 255
    }
  }
  const map = new T.DataTexture(colorData, size, size, T.RGBAFormat)
  map.wrapS = map.wrapT = T.RepeatWrapping
  map.colorSpace = T.SRGBColorSpace
  map.anisotropy = aniso
  map.generateMipmaps = true
  map.minFilter = T.LinearMipmapLinearFilter
  map.magFilter = T.LinearFilter
  map.userData.surfaceQuality = quality
  map.needsUpdate = true

  const normalMap = makeNormalFromHeight(size, height, normalStrength, aniso, quality)

  const roughnessMap = new T.DataTexture(roughData, size, size, T.RGBAFormat)
  roughnessMap.wrapS = roughnessMap.wrapT = T.RepeatWrapping
  roughnessMap.colorSpace = T.NoColorSpace
  roughnessMap.anisotropy = aniso
  roughnessMap.generateMipmaps = true
  roughnessMap.minFilter = T.LinearMipmapLinearFilter
  roughnessMap.magFilter = T.LinearFilter
  roughnessMap.userData.surfaceQuality = quality
  roughnessMap.needsUpdate = true

  return { map, normalMap, roughnessMap }
}

function createProceduralFoliageSprite(
  kind: 'conifer' | 'broadleaf' | 'shrub' | 'grass' | 'fern',
  size: number,
  aniso: number,
  quality: SurfaceQuality
): T.DataTexture {
  return makeDataTex(size, true, false, aniso, quality, (u, v) => {
    const cx = u - 0.5
    const cy = v - 0.5
    const n = tileValueNoise(u, v, 14, kind.length * 19 + 7)
    let alpha = 0
    let shade = 0.72 + v * 0.28
    if (kind === 'conifer') {
      // Branching pine spray silhouette with needle clusters along a central stem.
      const halfSpan = Math.max(0.02, (1 - v * 0.85) * 0.44 * (0.78 + 0.35 * Math.sin(v * 24 + n * 4)))
      const dist = Math.abs(cx) / halfSpan
      const notch = Math.sin(v * 38 + Math.abs(cx) * 26 + n * 5) * 0.22
      alpha = v > 0.04 && v < 0.96 && dist + notch < 0.92 ? 1 : 0
      shade = 0.62 + 0.36 * (1 - dist * 0.6) + 0.1 * n
    } else if (kind === 'grass') {
      // Multi-blade tuft emerging from bottom edge.
      let hit = 0
      for (let b = 0; b < 5; b += 1) {
        const bx = -0.34 + b * 0.17 + (v * v) * (b - 2) * 0.06
        const bw = (1 - v * 0.85) * 0.055
        if (Math.abs(cx - bx) < bw && v < 0.88 - Math.abs(b - 2) * 0.07) hit = 1
      }
      alpha = hit
      shade = 0.65 + v * 0.32
    } else if (kind === 'fern') {
      const taper = Math.sin(Math.min(1, Math.max(0, v)) * Math.PI) * 0.42
      const pinnae = Math.cos(v * 44) * 0.5 + 0.5
      alpha = v > 0.05 && v < 0.95 && Math.abs(cx) < taper * (0.45 + 0.55 * pinnae) ? 1 : 0
      shade = 0.68 + 0.26 * pinnae
    } else {
      // Organic clustered leaf canopy (broadleaf / shrub)
      const r = Math.hypot(cx * 1.15, cy * 1.15)
      const lobes = 0.36 + 0.11 * Math.sin(Math.atan2(cy, cx) * 6 + n * 4) + 0.06 * n
      alpha = r < lobes ? 1 : 0
      shade = 0.66 + 0.30 * (1 - r / Math.max(0.01, lobes)) + 0.08 * n
    }
    const g = Math.min(255, Math.round(shade * 228))
    const rCol = Math.min(255, Math.round(shade * 212))
    const bCol = Math.min(255, Math.round(shade * 194))
    return [rCol, g, bCol, alpha > 0.5 ? 255 : 0]
  })
}

export function createProceduralSurfaceMaps(
  anisotropy: number,
  _onError: () => void,
  maxAnisotropy = anisotropy,
  _scenery: SurfaceScenery = 'all',
  quality: SurfaceQuality = 'standard'
) {
  const effectiveAniso = quality === 'low' ? Math.min(2, Math.max(1, anisotropy)) : Math.max(1, anisotropy)
  const effectiveMaxAniso = quality === 'low' ? Math.min(2, Math.max(1, maxAnisotropy)) : Math.max(1, maxAnisotropy)
  const texSize = quality === 'low' ? 32 : 64
  const textures = new Set<T.Texture>()
  const trackPbr = (pbr: PbrMaps): PbrMaps => {
    textures.add(pbr.map)
    textures.add(pbr.normalMap)
    textures.add(pbr.roughnessMap)
    return pbr
  }
  const track = <K extends T.Texture>(tex: K): K => {
    textures.add(tex)
    return tex
  }

  const road = trackPbr(createProceduralPbr(texSize, effectiveAniso, quality, 11, [82, 86, 92], 14, 0.84, 0.14, 1.8))
  const meadow = trackPbr(createProceduralPbr(texSize, effectiveAniso, quality, 23, [96, 122, 74], 18, 0.90, 0.10, 1.5))
  const aerial = trackPbr(createProceduralPbr(texSize, effectiveAniso, quality, 37, [106, 116, 86], 20, 0.92, 0.08, 1.3))
  const rock = trackPbr(createProceduralPbr(texSize, effectiveAniso, quality, 51, [126, 122, 114], 24, 0.88, 0.12, 2.4))
  const bark = trackPbr(createProceduralPbr(texSize, effectiveMaxAniso, quality, 67, [98, 82, 66], 20, 0.92, 0.10, 2.2, 0.25))
  const stone = rock
  const tea = meadow

  const conifer = track(createProceduralFoliageSprite('conifer', texSize, effectiveAniso, quality))
  const broadleaf = track(createProceduralFoliageSprite('broadleaf', texSize, effectiveAniso, quality))
  const shrub = track(createProceduralFoliageSprite('shrub', texSize, effectiveAniso, quality))
  const grass = track(createProceduralFoliageSprite('grass', texSize, effectiveAniso, quality))
  const fern = track(createProceduralFoliageSprite('fern', texSize, effectiveAniso, quality))

  const neutralNormal = track(makeDataTex(2, false, true, 1, quality, () => [128, 128, 255, 255]))
  const neutralSplat = track(makeDataTex(2, true, true, 1, quality, () => [128, 128, 128, 255]))
  const emptyMassif = { normal: neutralNormal, splatAo: neutralSplat }

  const foliage: SurfaceMaps['foliage'] = {
    osmanthus: broadleaf,
    broadleaf,
    conifer,
    shrub,
    grass,
    fern,
    bamboo: grass
  }

  return {
    road,
    meadow,
    aerial,
    rock,
    bark,
    stone,
    tea,
    foliage,
    sayram: emptyMassif,
    alpe: emptyMassif,
    wuzhishan: emptyMassif,
    beijing: emptyMassif,
    jiangnanPeaks: emptyMassif,
    laoshan: emptyMassif,
    quality,
    loadedTextureCount: textures.size,
    ready: Promise.resolve(),
    textures,
    dispose() {
      for (const tex of textures) tex.dispose()
      textures.clear()
    }
  }
}
