import * as T from 'three'
import type { WorldSceneProfile } from './worldSceneRegistry'
import {
  SURFACE_FOLIAGE_URLS,
  SURFACE_MASSIF_URLS,
  SURFACE_PBR_URLS,
  createProceduralSurfaceMaps
} from './sceneSurfaceTextures'

export const fract=(n:number)=>n-Math.floor(n)
export const random=(n:number)=>fract(Math.sin(n*127.1+311.7)*43758.5453)
export const smooth=(a:number,b:number,x:number)=>{
  const t=Math.min(1,Math.max(0,(x-a)/(b-a)));return t*t*(3-2*t)
}
export function noise(x:number,z:number) {
  const X=Math.floor(x), Z=Math.floor(z), u=smooth(0,1,fract(x)), v=smooth(0,1,fract(z))
  const a=random(X+Z*157), b=random(X+1+Z*157), c=random(X+(Z+1)*157), d=random(X+1+(Z+1)*157)
  return T.MathUtils.lerp(T.MathUtils.lerp(a,b,u),T.MathUtils.lerp(c,d,u),v)
}

export const shaderNoise=`
float csHash(vec2 p){vec3 p3=fract(vec3(p.xyx)*0.1031);p3+=dot(p3,p3.yzx+33.33);return fract((p3.x+p3.y)*p3.z);}
float csNoise(vec2 p){vec2 i=floor(p),u=fract(p);u=u*u*(3.0-2.0*u);return mix(mix(csHash(i),csHash(i+vec2(1.0,0.0)),u.x),mix(csHash(i+vec2(0.0,1.0)),csHash(i+vec2(1.0,1.0)),u.x),u.y);}
float csFbm(vec2 p){return csNoise(p)*0.55+csNoise(mat2(1.7,1.1,-1.1,1.7)*p+17.0)*0.29+csNoise(p*4.3+31.0)*0.16;}
`
function mapCanvas(size:number,srgb=false){
  const canvas=document.createElement('canvas');canvas.width=canvas.height=size
  const ctx=canvas.getContext('2d')!
  const texture=new T.CanvasTexture(canvas)
  texture.wrapS=texture.wrapT=T.RepeatWrapping
  if(srgb)texture.colorSpace=T.SRGBColorSpace
  return {ctx,texture,pixels:ctx.createImageData(size,size)}
}
const urls = SURFACE_PBR_URLS
const foliageUrls = SURFACE_FOLIAGE_URLS
const sayramUrls = SURFACE_MASSIF_URLS.sayram
export type SurfaceScenery = WorldSceneProfile['scenery'] | 'all'
export type SurfaceQuality = 'low' | 'standard' | 'high'
export type PbrMaps = { map:T.Texture; normalMap:T.Texture; roughnessMap:T.Texture }
type Maps = PbrMaps
export type SurfaceMaps = Record<keyof typeof urls,Maps> & {
  foliage: Record<keyof typeof foliageUrls,T.Texture>
  sayram: Record<keyof typeof sayramUrls,T.Texture>
  alpe: { normal: T.Texture; splatAo: T.Texture }
  wuzhishan: { normal: T.Texture; splatAo: T.Texture }
  beijing: { normal: T.Texture; splatAo: T.Texture }
  jiangnanPeaks: { normal: T.Texture; splatAo: T.Texture }
  laoshan: { normal: T.Texture; splatAo: T.Texture }
  quality?: SurfaceQuality
}

type PbrKey = keyof typeof urls
type FoliageKey = keyof typeof foliageUrls
type MassifKey = 'sayram' | 'alpe' | 'wuzhishan' | 'beijing' | 'jiangnanPeaks' | 'laoshan'

const ALL_PBR_KEYS: readonly PbrKey[] = ['road', 'meadow', 'aerial', 'rock', 'bark', 'stone', 'tea']
const ALL_FOLIAGE_KEYS: readonly FoliageKey[] = ['osmanthus', 'broadleaf', 'conifer', 'shrub', 'grass', 'fern', 'bamboo']
const ALL_MASSIF_KEYS: readonly MassifKey[] = ['sayram', 'alpe', 'wuzhishan', 'beijing', 'jiangnanPeaks', 'laoshan']

const SCENERY_SURFACE_MANIFEST: Readonly<
  Record<
    SurfaceScenery,
    {
      readonly pbr: readonly PbrKey[]
      readonly foliage: readonly FoliageKey[]
      readonly massifs: readonly MassifKey[]
    }
  >
> = {
  all: { pbr: ALL_PBR_KEYS, foliage: ALL_FOLIAGE_KEYS, massifs: ALL_MASSIF_KEYS },
  default: {
    pbr: ['road', 'meadow', 'aerial', 'rock', 'bark'],
    foliage: ['conifer', 'shrub', 'grass', 'fern'],
    massifs: []
  },
  longjing: {
    pbr: ['road', 'meadow', 'aerial', 'rock', 'bark', 'stone', 'tea'],
    foliage: ['osmanthus', 'broadleaf', 'shrub', 'grass', 'fern', 'bamboo'],
    massifs: []
  },
  dalusi: {
    pbr: ['road', 'meadow', 'aerial', 'rock', 'bark', 'stone'],
    foliage: ['bamboo', 'broadleaf', 'conifer', 'fern', 'grass', 'shrub'],
    massifs: []
  },
  'alpe-dhuez': {
    pbr: ['road', 'meadow', 'aerial', 'rock', 'bark', 'stone'],
    foliage: ['broadleaf', 'conifer', 'fern', 'grass', 'shrub'],
    massifs: ['alpe']
  },
  'sayram-lake': {
    pbr: ['road', 'meadow', 'aerial', 'rock', 'bark'],
    foliage: ['conifer'],
    massifs: ['sayram']
  },
  'sayram-loop': {
    pbr: ['road', 'meadow', 'aerial', 'rock', 'bark'],
    foliage: ['conifer'],
    massifs: ['sayram']
  },
  wuzhishan: {
    pbr: ['road', 'meadow', 'aerial', 'rock', 'bark', 'stone'],
    foliage: ['broadleaf', 'fern'],
    massifs: ['wuzhishan']
  },
  miaofengshan: {
    pbr: ['road', 'meadow', 'aerial', 'rock', 'bark', 'stone'],
    foliage: ['broadleaf', 'conifer', 'grass', 'shrub'],
    massifs: ['beijing']
  },
  jietaisi: {
    pbr: ['road', 'meadow', 'aerial', 'rock', 'bark', 'stone'],
    foliage: ['broadleaf', 'conifer', 'grass', 'shrub'],
    massifs: ['beijing']
  },
  tianhuangping: {
    pbr: ['road', 'meadow', 'aerial', 'rock'],
    foliage: ['bamboo', 'fern'],
    massifs: ['jiangnanPeaks']
  },
  qiandaohu: {
    pbr: ['road', 'meadow', 'aerial', 'rock', 'bark'],
    foliage: ['broadleaf', 'grass'],
    massifs: ['jiangnanPeaks']
  },
  laoshan: {
    pbr: ['road', 'meadow', 'aerial', 'rock', 'bark', 'stone'],
    foliage: ['broadleaf', 'conifer', 'shrub'],
    massifs: ['laoshan']
  }
}

function createNeutralPlaceholderTexture(
  rgba: readonly [number, number, number, number],
  srgb: boolean,
  quality: SurfaceQuality
): T.DataTexture {
  const tex = new T.DataTexture(new Uint8Array(rgba), 1, 1, T.RGBAFormat)
  tex.wrapS = tex.wrapT = T.RepeatWrapping
  tex.colorSpace = srgb ? T.SRGBColorSpace : T.NoColorSpace
  tex.userData.sharedPlaceholder = true
  tex.userData.surfaceQuality = quality
  tex.needsUpdate = true
  return tex
}

export type SurfaceMapsBundle = SurfaceMaps & {
  loadedTextureCount: number
  ready: Promise<void>
  textures: Set<T.Texture>
  dispose: () => void
}

export function surfaceMaps(
  anisotropy: number,
  onError: () => void,
  maxAnisotropy = anisotropy,
  scenery: SurfaceScenery = 'all',
  quality: SurfaceQuality = 'standard'
): SurfaceMapsBundle {
  if (typeof createProceduralSurfaceMaps === 'function') {
    return (createProceduralSurfaceMaps as (
      a: number,
      err: () => void,
      maxA: number,
      s: SurfaceScenery,
      q: SurfaceQuality
    ) => SurfaceMapsBundle)(anisotropy, onError, maxAnisotropy, scenery, quality)
  }
  const loader = new T.TextureLoader()
  const textures = new Set<T.Texture>()
  const placeholders = new Set<T.Texture>()
  const effectiveAniso = quality === 'low' ? Math.min(2, Math.max(1, anisotropy)) : anisotropy
  const effectiveMaxAniso = quality === 'low' ? Math.min(2, Math.max(1, maxAnisotropy)) : maxAnisotropy
  const manifest = SCENERY_SURFACE_MANIFEST[scenery] ?? SCENERY_SURFACE_MANIFEST.all
  const pbrEnabled = new Set<PbrKey>(manifest.pbr)
  const foliageEnabled = new Set<FoliageKey>(manifest.foliage)
  const massifEnabled = new Set<MassifKey>(manifest.massifs)

  let neutralColorTex: T.DataTexture | null = null
  let neutralNormalTex: T.DataTexture | null = null
  let neutralRoughTex: T.DataTexture | null = null
  const getColorPlaceholder = () => {
    if (!neutralColorTex) {
      neutralColorTex = createNeutralPlaceholderTexture([128, 128, 128, 255], true, quality)
      placeholders.add(neutralColorTex)
    }
    return neutralColorTex
  }
  const getNormalPlaceholder = () => {
    if (!neutralNormalTex) {
      neutralNormalTex = createNeutralPlaceholderTexture([128, 128, 255, 255], false, quality)
      placeholders.add(neutralNormalTex)
    }
    return neutralNormalTex
  }
  const getRoughPlaceholder = () => {
    if (!neutralRoughTex) {
      neutralRoughTex = createNeutralPlaceholderTexture([218, 218, 218, 255], false, quality)
      placeholders.add(neutralRoughTex)
    }
    return neutralRoughTex
  }

  let pendingLoads = 0
  let loadedTextureCount = 0
  let finish!: () => void
  let resolved = false
  const ready = new Promise<void>(resolve => {
    finish = () => {
      if (!resolved) {
        resolved = true
        resolve()
      }
    }
  })
  const loaded = () => {
    if (--pendingLoads <= 0) finish()
  }
  const read = (url: string, color: boolean, repeat: boolean, aniso: number) => {
    pendingLoads += 1
    loadedTextureCount += 1
    const t = loader.load(url, loaded, undefined, onError)
    t.wrapS = t.wrapT = repeat ? T.RepeatWrapping : T.ClampToEdgeWrapping
    t.anisotropy = aniso
    t.colorSpace = color ? T.SRGBColorSpace : T.NoColorSpace
    t.userData.surfaceQuality = quality
    textures.add(t)
    return t
  }

  const shouldLoadPbrChannel = (key: PbrKey, channel: 'map' | 'normalMap' | 'roughnessMap'): boolean => {
    if (!pbrEnabled.has(key)) return false
    if (scenery === 'jietaisi') {
      if (key === 'meadow' && channel !== 'normalMap') return false
      if (key === 'aerial' && channel !== 'map') return false
    }
    if (quality === 'low' && scenery !== 'all') {
      // On low quality, skip all roughnessMap downloads (material uses scalar roughness / neutral 1x1)
      // and skip terrain-unused normal maps (aerial never sampled; meadow only needed by laoshan & jietaisi).
      if (channel === 'roughnessMap') return false
      if (key === 'aerial' && channel === 'normalMap') return false
      if (key === 'meadow' && channel === 'normalMap' && scenery !== 'laoshan' && scenery !== 'jietaisi') {
        return false
      }
    }
    return true
  }

  const maps = Object.fromEntries(
    (Object.entries(urls) as [PbrKey, readonly [string, string, string]][]).map(([key, [color, normal, rough]]) => {
      const aniso = key === 'tea' || key === 'bark' || key === 'stone' ? effectiveMaxAniso : effectiveAniso
      return [
        key,
        {
          map: shouldLoadPbrChannel(key, 'map') ? read(color, true, true, aniso) : getColorPlaceholder(),
          normalMap: shouldLoadPbrChannel(key, 'normalMap') ? read(normal, false, true, aniso) : getNormalPlaceholder(),
          roughnessMap: shouldLoadPbrChannel(key, 'roughnessMap') ? read(rough, false, true, aniso) : getRoughPlaceholder()
        }
      ]
    })
  ) as Record<PbrKey, Maps>

  const foliage = Object.fromEntries(
    (Object.entries(foliageUrls) as [FoliageKey, string][]).map(([key, url]) => [
      key,
      foliageEnabled.has(key) ? read(url, true, false, effectiveAniso) : getColorPlaceholder()
    ])
  ) as SurfaceMaps['foliage']

  const loadMassifPair = (
    key: MassifKey,
    normalUrl: string,
    splatAoUrl: string,
    aniso: number
  ) =>
    massifEnabled.has(key)
      ? {
          normal: read(normalUrl, false, false, aniso),
          splatAo: read(splatAoUrl, false, false, aniso)
        }
      : {
          normal: getNormalPlaceholder(),
          splatAo: getColorPlaceholder()
        }

  const sayram = loadMassifPair('sayram', sayramUrls.normal, sayramUrls.splatAo, effectiveMaxAniso)
  const alpe = loadMassifPair('alpe', SURFACE_MASSIF_URLS.alpe.normal, SURFACE_MASSIF_URLS.alpe.splatAo, effectiveAniso)
  const wuzhishan = loadMassifPair('wuzhishan', SURFACE_MASSIF_URLS.wuzhishan.normal, SURFACE_MASSIF_URLS.wuzhishan.splatAo, effectiveAniso)
  const beijing = loadMassifPair('beijing', SURFACE_MASSIF_URLS.beijing.normal, SURFACE_MASSIF_URLS.beijing.splatAo, effectiveAniso)
  const jiangnanPeaks = loadMassifPair('jiangnanPeaks', SURFACE_MASSIF_URLS.jiangnanPeaks.normal, SURFACE_MASSIF_URLS.jiangnanPeaks.splatAo, effectiveAniso)
  const laoshan = loadMassifPair('laoshan', SURFACE_MASSIF_URLS.laoshan.normal, SURFACE_MASSIF_URLS.laoshan.splatAo, effectiveAniso)

  // Along the row, UV.y is meters. UV.x follows the ~1.8m arched cross section.
  if (pbrEnabled.has('tea')) {
    for (const texture of Object.values(maps.tea)) {
      if (!texture.userData?.sharedPlaceholder) texture.repeat.set(1.35, .78)
    }
  }
  if (pendingLoads === 0) finish()

  const dispose = () => {
    for (const texture of textures) texture.dispose()
    for (const placeholder of placeholders) placeholder.dispose()
  }
  return {
    ...maps,
    foliage,
    sayram,
    alpe,
    wuzhishan,
    beijing,
    jiangnanPeaks,
    laoshan,
    quality,
    loadedTextureCount,
    ready,
    textures,
    dispose
  }
}

export function dappledTexture(maxAnisotropy:number) {
  const size=512, {ctx,texture,pixels}=mapCanvas(size)
  // Wrap the lattice, not just the sampler, so the mask has no tile seam.
  const periodic=(cells:number,seed:number)=>{
    const stride=cells+1
    const grid=Float32Array.from({length:stride*stride},(_,i)=>random(seed+(i%stride)%cells+(Math.floor(i/stride)%cells)*157))
    return (u:number,v:number)=>{
      const x=u*cells,z=v*cells,i=Math.floor(x),j=Math.floor(z),k=j*stride+i
      const t=smooth(0,1,x-i),w=smooth(0,1,z-j)
      return T.MathUtils.lerp(T.MathUtils.lerp(grid[k],grid[k+1],t),T.MathUtils.lerp(grid[k+stride],grid[k+stride+1],t),w)
    }
  }
  const canopy=periodic(6,97),clusters=periodic(15,130),leaves=periodic(31,287),gaps=periodic(61,591)
  for(let y=0;y<size;y++)for(let x=0;x<size;x++){
    const u=x/size,v=y/size
    const cover=.56*clusters(u,v)+.29*leaves(u,v)+.15*gaps(u,v)
    const light=smooth(.32,.65,cover*.83+canopy(u,v)*.17)
    const i=(y*size+x)*4
    pixels.data[i]=pixels.data[i+1]=pixels.data[i+2]=Math.round(light*255)
    pixels.data[i+3]=255
  }
  ctx.putImageData(pixels,0,0)
  texture.colorSpace=T.NoColorSpace
  texture.anisotropy=Math.min(8,maxAnisotropy)
  return texture
}

// 两套着色器按同一张里程表绘制斑驳树影。四个桩号依次为淡入起止、淡出起止。
type CanopyZone = readonly [number, number, number, number]
export type RoadShade = {
  scale: number
  depth: number
  weight?: number
  zones: readonly CanopyZone[]
}
const shadeByRoad = {
  longjing: { scale: .060, depth: .62, zones: [[-265, -245, 1975, 2040], [4480, 4520, 5530, 5560]] },
  dalusi: { scale: .075, depth: .58, zones: [[-160, -60, 8380, 8480]] },
  tianhuangping: { scale: .075, depth: .58, zones: [[-140, -20, 13080, 13240]] },
  qiandaohu: { scale: .064, depth: .34, weight: .68, zones: [[-120, 40, 14150, 14350]] },
  wuzhishan: { scale: .072, depth: .56, zones: [[-140, -20, 8980, 9140]] },
  beijing: { scale: .068, depth: .44, zones: [[-120, 40, 20950, 21150]] },
  'alpe-dhuez': { scale: .065, depth: .48, zones: [[-120, 40, 3200, 4400]] }
} as const satisfies Record<string, RoadShade>

export const roadSurfaces = new WeakMap<T.Material, { dappled?: T.Texture; shade?: RoadShade }>()
export const terrainSurfaces = new WeakSet<T.Material>()
export const paintedSurfaces = new WeakSet<T.Material>()

export function asphaltMaterial(maps:Maps,longjing=false,wooded=longjing,dappled?:T.Texture,dappledMode: keyof typeof shadeByRoad | 'laoshan' = 'longjing'){
  if (dappledMode === 'laoshan') {
    // The coast receives real canopy shadows. Avoid a second baked shadow on open cliffs.
    dappled = undefined
    longjing = wooded = false
  }
  const mat=new T.MeshStandardMaterial({...maps,color:dappledMode === 'laoshan' ? 0xa7a6a1 : 0x929493,normalScale:new T.Vector2(.46,.46),
    roughness:1,metalness:0,envMapIntensity:.36})
  const shade: RoadShade | undefined = dappledMode === 'laoshan' ? undefined : shadeByRoad[dappledMode]
  roadSurfaces.set(mat, { dappled, shade: wooded ? shade : undefined })
  mat.customProgramCacheKey=()=>dappled?(dappledMode==='longjing'?'asphalt-dappled':`asphalt-dappled-${dappledMode}`):'asphalt'
  mat.onBeforeCompile=s=>{
    if (dappled && shade) Object.assign(s.uniforms, {
      uDappledMap: { value: dappled }, uDappledScale: { value: shade.scale },
      uDappledIntensity: { value: shade.depth }, uCanopyWeight: { value: wooded ? shade.weight ?? 1 : 0 }
    })
    const position=dappled?'varying vec3 vWorldPos;\n':''
    s.vertexShader=position+'attribute float across; varying float csAcross;\n'+s.vertexShader.replace('#include <begin_vertex>',
      '#include <begin_vertex>\ncsAcross=across;'+(dappled?'\nvWorldPos=(modelMatrix * vec4(transformed, 1.0)).xyz;':''))
    const uniforms=dappled?'uniform sampler2D uDappledMap; uniform float uDappledScale, uDappledIntensity, uCanopyWeight;\n':''
    const canopyExpr = shade?.zones.map(([a, b, c, d]) =>
      `smoothstep(${a}.,${b}.,station)*(1.-smoothstep(${c}.,${d}.,station))`
    ).reduce((left, right) => `max(${left},${right})`) ?? '0.'
    s.fragmentShader=position+uniforms+'varying float csAcross;\n'+shaderNoise+s.fragmentShader.replace('#include <map_fragment>',`
      #include <map_fragment>
      float ax=abs(csAcross);
      float t1 = (ax - 0.92) * 4.2;
      float t2 = (ax - 2.48) * 4.0;
      float track = max(exp(-(t1 * t1)), exp(-(t2 * t2)));
      float stain=csNoise(vec2(csAcross*1.8,vMapUv.y*.38));
      diffuseColor.rgb*=.91+.22*stain-track*(.085+.11*stain)+smoothstep(2.8,3.7,ax)*.14;
      ${dappled?`
      float station=vMapUv.y/.54;
      float woodland=uCanopyWeight*${canopyExpr};
      if(woodland>0.){
        vec2 uv0=vWorldPos.xz*uDappledScale+vec2(.21,.37);
        vec2 uv1=mat2(.819,.574,-.574,.819)*uv0*2.13+vec2(.43,.67);
        float light=smoothstep(.36,.64,mix(texture2D(uDappledMap,uv0).r,texture2D(uDappledMap,uv1).r,.37));
        vec3 shade=(1.-uDappledIntensity)*vec3(.76,.84,.96);
        diffuseColor.rgb*=mix(vec3(1.),mix(shade,vec3(1.10,1.07,.98),light),woodland);
      }
      `:''}
    `)
  }
  return mat
}

export function distantMassifMaterial(longjing=false, alpeDhuez=false) {
  const mat=new T.MeshStandardMaterial({color:0xffffff,roughness:.95,side:T.DoubleSide,envMapIntensity:.35})
  mat.customProgramCacheKey=()=>alpeDhuez?'alpe-dhuez-ecrins-v1':longjing?'jiangnan-misty-hills-v2':'alpine-peak-v3'
  mat.onBeforeCompile=s=>{
    s.vertexShader=`attribute float across; varying float csAcross; varying vec3 csPosition;\n`+s.vertexShader.replace('#include <begin_vertex>',
      '#include <begin_vertex>\ncsAcross=across;csPosition=(modelMatrix*vec4(position,1.)).xyz;')
    s.fragmentShader='varying float csAcross; varying vec3 csPosition;\n'+shaderNoise+s.fragmentShader.replace('#include <color_fragment>',`
      #include <color_fragment>
      vec2 p=csPosition.xz;
      float landPatch=csFbm(p*0.012);
      float stone=csFbm(vec2(p.x*.72+p.y*.32,csPosition.y*1.8+p.y*.11)*0.09);
      float layers=csNoise(vec2(p.x*.18+p.y*.14,csPosition.y*1.66+p.x*.46)*0.12);
      float grain=csNoise(p*18.+csPosition.y*12.);
      vec3 rock=mix(vec3(.095,.096,.083),vec3(.34,.31,.259),clamp(stone*.70+layers*.32,0.,1.));
      float snow=${alpeDhuez
        ? 'smoothstep(840.,1260.,csPosition.y+landPatch*240.-layers*130.)'
        : 'smoothstep(375.,520.,csPosition.y+landPatch*95.-layers*72.)'};
      vec3 foothill=mix(vec3(.038,.066,.021),rock,smoothstep(${alpeDhuez?'220.,680.':'55.,220.'},csPosition.y+landPatch*${alpeDhuez?'140.':'48.'}));
      diffuseColor.rgb *= (.83+.23*grain)*mix(foothill,${alpeDhuez?'vec3(.82,.87,.92)':'vec3(.73,.77,.76)'},snow);
    `).replace('#include <normal_fragment_maps>',`
      #include <normal_fragment_maps>
      float slope=1.-abs(normalize(cross(dFdx(csPosition),dFdy(csPosition))).y);
      diffuseColor.rgb=mix(diffuseColor.rgb,rock,smoothstep(.20,.50,slope)*${alpeDhuez?'.78':'.64'});
      ${longjing?`diffuseColor.rgb = mix(vec3(.053,.094,.073),vec3(.117,.176,.139),
        clamp(landPatch*.85+layers*.25,0.,1.))*(.84+.25*grain);`:''}
      float micro=1.-smoothstep(.25,1.65,length(fwidth(p))*18.);
      float detail=(stone*.108+layers*.048+grain*.013*micro)*1.1;
      vec3 dx=dFdx(-vViewPosition),dy=dFdy(-vViewPosition);
      vec3 r1=cross(dy,normal),r2=cross(normal,dx);
      float det=dot(dx,r1);
      vec3 grad=sign(det)*(dFdx(detail)*r1+dFdy(detail)*r2);
      normal=normalize(max(abs(det),.000001)*normal-grad);
    `)
  }
  return mat
}

export function sayramErodedMassifMaterial(maps:SurfaceMaps, sun:T.Vector3, air:T.Color, sharedTime:{value:number}) {
  const mat=new T.ShaderMaterial({
    uniforms:{
      uNormalMap:{value:maps.sayram.normal},
      uSplatAo:{value:maps.sayram.splatAo},
      uRockMap:{value:maps.rock.map},
      uSun:{value:sun},
      uAir:{value:air},
      uTime:sharedTime
    },
    vertexShader:`
      varying vec2 vUv;
      varying vec3 vWorld;
      void main(){
        vUv=uv;
        vec4 w=modelMatrix*vec4(position,1.);
        vWorld=w.xyz;
        gl_Position=projectionMatrix*viewMatrix*w;
      }
    `,
    fragmentShader:`
      uniform sampler2D uNormalMap, uSplatAo, uRockMap;
      uniform vec3 uSun, uAir;
      uniform float uTime;
      varying vec2 vUv;
      varying vec3 vWorld;
      ${shaderNoise}
      float csCloudShadow(vec2 xz, float t){
        vec2 p=xz*.00062 + vec2(t*.0045, t*.0022);
        float c=csFbm(p)*.62 + csNoise(p*2.3 + vec2(3.7,1.9))*.38;
        return mix(.76, 1.04, smoothstep(.34, .68, c));
      }
      void main(){
        // Decode baked 1024x1024 hydraulic-eroded object-space normal (R=X, G=Y, B=Z)
        vec3 nMap=texture2D(uNormalMap, vUv).rgb*2.-1.;
        vec3 N=normalize(vec3(nMap.x, max(.08, nMap.y), nMap.z));
        vec3 splat=texture2D(uSplatAo, vUv).rgb;
        float rockMask=splat.r;
        float snowMask=splat.g;
        float cavityAo=splat.b;

        // Micro rock detail & geological strata
        vec2 wp=vWorld.xz*.0095;
        vec3 microRock=texture2D(uRockMap, wp*2.2).rgb;
        float strata=csNoise(vec2(vWorld.x*.0045+vWorld.z*.0038, vWorld.y*.032));
        float detail=csFbm(vWorld.xz*.022);

        // Foothill alpine steppe -> crisp dark Tianshan granite -> glacial snowpack in couloirs & sharp ridges
        vec3 steppe=mix(vec3(.095,.155,.052), vec3(.18,.21,.085), detail)*(.78+.38*microRock);
        vec3 granite=mix(vec3(.065,.075,.092), vec3(.24,.235,.225), clamp(strata*.55+microRock.r*.55, 0., 1.));
        vec3 baseCol=mix(steppe, granite, smoothstep(.14, .66, rockMask + smoothstep(90., 310., vWorld.y)*.48));
        // Glacial snow: luminous ivory sunlit snow + crisp ice-blue shadow tint
        vec3 snowCol=mix(vec3(.74,.84,.94), vec3(.98,.985,1.0), smoothstep(.35, .82, snowMask));
        vec3 albedo=mix(baseCol, snowCol, smoothstep(.16, .64, snowMask));

        // Direct plateau sunlight + alpine blue sky hemisphere + strong baked cavity AO + drifting cloud shadows
        float ndl=max(dot(N, normalize(uSun)), 0.);
        float cloud=csCloudShadow(vWorld.xz, uTime);
        vec3 sunLight=vec3(1.48, 1.38, 1.22)*ndl*cloud;
        vec3 skyFill=mix(vec3(.16,.24,.38), vec3(.34,.52,.80), N.y*.5+.5);
        vec3 shadowTint=mix(vec3(.40,.54,.76), vec3(1.), smoothstep(0., .34, ndl));
        vec3 col=albedo*(sunLight + skyFill*.82*shadowTint)*mix(.38, 1.06, cavityAo);

        // Subtle ice-crystal micro-glint specular on sunlit snow ridges
        vec3 V=normalize(cameraPosition - vWorld);
        vec3 H=normalize(normalize(uSun) + V);
        float glint=pow(max(dot(N, H), 1e-4), 64.0)*snowMask*ndl*(.45+.55*csNoise(vWorld.xz*.35));
        col+=vec3(.92,.96,1.)*glint*.46;

        // Crisp high-plateau Alpine aerial perspective preserving strong eroded peak relief across the lake
        float dist=length(cameraPosition - vWorld);
        float heightFade=exp(-max(0., vWorld.y - 8.)*.0014);
        float fogAmt=1.-exp(-dist*(.000085 + .000075*heightFade));
        float sunScatter=pow(max(dot(-V, normalize(uSun)), 1e-4), 6.0);
        vec3 scatterCol=mix(uAir, vec3(.94,.91,.84), sunScatter*.28);
        col=mix(col, scatterCol, clamp(fogAmt*.62, 0., .68));

        gl_FragColor=vec4(col, 1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    side:T.DoubleSide
  })
  return mat
}

export function alpeErodedMassifMaterial(maps:SurfaceMaps, sun:T.Vector3, air:T.Color, sharedTime:{value:number}) {
  const mat=new T.ShaderMaterial({
    uniforms:{
      uNormalMap:{value:maps.alpe.normal},
      uSplatAo:{value:maps.alpe.splatAo},
      uRockMap:{value:maps.rock.map},
      uSun:{value:sun},
      uAir:{value:air},
      uTime:sharedTime
    },
    vertexShader:`
      attribute vec2 aRot;
      varying vec2 vUv;
      varying vec2 vRot;
      varying vec3 vWorld;
      void main(){
        vUv=uv;
        vRot=aRot;
        vec4 w=modelMatrix*vec4(position,1.);
        vWorld=w.xyz;
        gl_Position=projectionMatrix*viewMatrix*w;
      }
    `,
    fragmentShader:`
      uniform sampler2D uNormalMap, uSplatAo, uRockMap;
      uniform vec3 uSun, uAir;
      uniform float uTime;
      varying vec2 vUv;
      varying vec2 vRot;
      varying vec3 vWorld;
      ${shaderNoise}
      float csCloudShadow(vec2 xz, float t){
        vec2 p=xz*.00058 + vec2(t*.0042, t*.0021);
        float c=csFbm(p)*.62 + csNoise(p*2.3 + vec2(3.7,1.9))*.38;
        return mix(.74, 1.05, smoothstep(.34, .68, c));
      }
      void main(){
        // Decode baked 1024x1024 hydraulic-eroded object-space normal & rotate by massif yaw (aRot = cos, sin)
        vec3 nMap=texture2D(uNormalMap, vUv).rgb*2.-1.;
        float rx=nMap.x*vRot.x - nMap.z*vRot.y;
        float rz=nMap.x*vRot.y + nMap.z*vRot.x;
        vec3 N=normalize(vec3(rx, max(.08, nMap.y), rz));
        vec3 splat=texture2D(uSplatAo, vUv).rgb;
        float rockMask=splat.r;
        float snowMask=splat.g;
        float cavityAo=splat.b;

        vec2 wp=vWorld.xz*.0085;
        vec3 microRock=texture2D(uRockMap, wp*2.2).rgb;
        float strata=csNoise(vec2(vWorld.x*.0042+vWorld.z*.0036, vWorld.y*.026));
        float detail=csFbm(vWorld.xz*.018);

        // French Alps / Écrins July zonation: deep spruce-meadow foothills -> stark dark granite walls -> glacier snowfields & couloirs
        vec3 foothill=mix(vec3(.048,.092,.038), vec3(.135,.175,.068), detail)*(.78+.38*microRock);
        vec3 granite=mix(vec3(.058,.068,.086), vec3(.235,.235,.230), clamp(strata*.55+microRock.r*.55, 0., 1.));
        vec3 baseCol=mix(foothill, granite, smoothstep(.08, .54, rockMask + smoothstep(260., 760., vWorld.y)*.55));
        vec3 snowCol=mix(vec3(.74,.84,.95), vec3(.98,.985,1.0), smoothstep(.34, .82, snowMask));
        float altSnowBoost=smoothstep(920., 1480., vWorld.y);
        float cliffRockBreak=1.-smoothstep(.58, .92, rockMask)*(1.-N.y)*.85;
        vec3 albedo=mix(baseCol, snowCol, smoothstep(.20, .68, snowMask * (.45 + .62 * altSnowBoost) * cliffRockBreak));

        float ndl=max(dot(N, normalize(uSun)), 0.);
        float cloud=csCloudShadow(vWorld.xz, uTime);
        vec3 sunLight=vec3(1.50, 1.40, 1.24)*ndl*cloud;
        vec3 skyFill=mix(vec3(.16,.24,.40), vec3(.34,.52,.80), N.y*.5+.5);
        vec3 shadowTint=mix(vec3(.38,.52,.76), vec3(1.), smoothstep(0., .34, ndl));
        vec3 col=albedo*(sunLight + skyFill*.82*shadowTint)*mix(.36, 1.06, cavityAo);

        // Ice-crystal snow glint on sunlit Écrins glacier ridges
        vec3 V=normalize(cameraPosition - vWorld);
        vec3 H=normalize(normalize(uSun) + V);
        float glint=pow(max(dot(N, H), 1e-4), 64.0)*snowMask*ndl*(.45+.55*csNoise(vWorld.xz*.32));
        col+=vec3(.92,.96,1.)*glint*.44;

        // Height-aware Alpine aerial perspective: valley mist softens foothills while high granite & snow spires stay razor-crisp!
        float dist=length(cameraPosition - vWorld);
        float heightFade=exp(-max(0., vWorld.y - 140.)*.0012);
        float fogAmt=1.-exp(-dist*(.000072 + .000095*heightFade));
        float sunScatter=pow(max(dot(-V, normalize(uSun)), 1e-4), 6.0);
        vec3 scatterCol=mix(uAir, vec3(.94,.91,.85), sunScatter*.24);
        col=mix(col, scatterCol, clamp(fogAmt*.60, 0., .66));

        gl_FragColor=vec4(col, 1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    side:T.DoubleSide
  })
  return mat
}

export function wuzhishanErodedMassifMaterial(maps:SurfaceMaps, sun:T.Vector3, air:T.Color, sharedTime:{value:number}) {
  const mat=new T.ShaderMaterial({
    uniforms:{
      uNormalMap:{value:maps.wuzhishan.normal},
      uSplatAo:{value:maps.wuzhishan.splatAo},
      uRockMap:{value:maps.rock.map},
      uSun:{value:sun},
      uAir:{value:air},
      uTime:sharedTime
    },
    vertexShader:`
      attribute vec2 aRot;
      varying vec2 vUv;
      varying vec2 vRot;
      varying vec3 vWorld;
      void main(){
        vUv=uv;
        vRot=aRot;
        vec4 w=modelMatrix*vec4(position,1.);
        vWorld=w.xyz;
        gl_Position=projectionMatrix*viewMatrix*w;
      }
    `,
    fragmentShader:`
      uniform sampler2D uNormalMap, uSplatAo, uRockMap;
      uniform vec3 uSun, uAir;
      uniform float uTime;
      varying vec2 vUv;
      varying vec2 vRot;
      varying vec3 vWorld;
      ${shaderNoise}
      float csCloudShadow(vec2 xz, float t){
        vec2 p=xz*.00060 + vec2(t*.0048, t*.0024);
        float c=csFbm(p)*.62 + csNoise(p*2.3 + vec2(3.7,1.9))*.38;
        return mix(.70, 1.08, smoothstep(.34, .68, c));
      }
      void main(){
        vec3 nMap=texture2D(uNormalMap, vUv).rgb*2.-1.;
        float rx=nMap.x*vRot.x - nMap.z*vRot.y;
        float rz=nMap.x*vRot.y + nMap.z*vRot.x;
        vec3 N=normalize(vec3(rx, max(.08, nMap.y), rz));
        vec3 splat=texture2D(uSplatAo, vUv).rgb;
        float rockMask=splat.r;
        float ridgeSun=splat.g;
        float cavityAo=splat.b;

        vec2 wp=vWorld.xz*.009;
        vec3 microRock=texture2D(uRockMap, wp*2.4).rgb;
        float canopyTex=csFbm(vWorld.xz*.028 + vWorld.y*.018);
        float fineCanopy=csNoise(vWorld.xz*.095);

        // Hainan tropical rainforest Five-Finger Peaks: rich jade/emerald jungle canopy + mossy dark granite crags
        vec3 deepJungle=vec3(.024,.072,.028);
        vec3 sunlitCanopy=vec3(.078,.154,.042);
        vec3 jungle=mix(deepJungle, sunlitCanopy, clamp(ridgeSun*.62 + canopyTex*.48 + fineCanopy*.16, 0., 1.));
        vec3 graniteCrag=mix(vec3(.062,.072,.064), vec3(.195,.190,.172), microRock.r*.75 + fineCanopy*.25);
        float cragBlend=smoothstep(.42, .84, rockMask * (.55 + .65 * smoothstep(420., 1150., vWorld.y)));
        vec3 albedo=mix(jungle, graniteCrag, cragBlend*.72);

        float ndl=max(dot(N, normalize(uSun)), 0.);
        float cloud=csCloudShadow(vWorld.xz, uTime);
        vec3 sunLight=vec3(1.52, 1.42, 1.22)*ndl*cloud;
        vec3 skyFill=mix(vec3(.14,.26,.34), vec3(.34,.56,.72), N.y*.5+.5);
        vec3 shadowTint=mix(vec3(.34,.52,.64), vec3(1.), smoothstep(0., .34, ndl));
        vec3 col=albedo*(sunLight + skyFill*.86*shadowTint)*mix(.36, 1.08, cavityAo);

        // Drifting tropical valley cloud-mist ribbons clinging to humid mid-mountain rainforest ravines
        float mistDy=(vWorld.y - 540.0)/240.0;
        float mistBand=exp(-(mistDy * mistDy));
        float mistNoise=csFbm(vWorld.xz*.00085 + vec2(uTime*.0032, -uTime*.0018));
        float ravineMist=mistBand*(1.-cavityAo*.72)*smoothstep(.34, .74, mistNoise)*.44;
        col=mix(col, vec3(.86,.93,.96), ravineMist);

        // Humid tropical Hainan aerial perspective keeping Five-Finger silhouettes crisp
        float dist=length(cameraPosition - vWorld);
        float heightFade=exp(-max(0., vWorld.y - 80.)*.0014);
        float fogAmt=1.-exp(-dist*(.000095 + .000105*heightFade));
        vec3 V=normalize(cameraPosition - vWorld);
        float sunScatter=pow(max(dot(-V, normalize(uSun)), 1e-4), 6.0);
        vec3 scatterCol=mix(uAir, vec3(.95,.92,.82), sunScatter*.30);
        col=mix(col, scatterCol, clamp(fogAmt*.64, 0., .70));

        gl_FragColor=vec4(col, 1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    side:T.DoubleSide
  })
  return mat
}

export function beijingErodedMassifMaterial(maps:SurfaceMaps, sun:T.Vector3, air:T.Color, sharedTime:{value:number}) {
  const mat=new T.ShaderMaterial({
    uniforms:{
      uNormalMap:{value:maps.beijing.normal},
      uSplatAo:{value:maps.beijing.splatAo},
      uRockMap:{value:maps.rock.map},
      uSun:{value:sun},
      uAir:{value:air},
      uTime:sharedTime
    },
    vertexShader:`
      attribute vec2 aRot;
      varying vec2 vUv;
      varying vec2 vRot;
      varying vec3 vWorld;
      void main(){
        vUv=uv;
        vRot=aRot;
        vec4 w=modelMatrix*vec4(position,1.0);
        vWorld=w.xyz;
        gl_Position=projectionMatrix*viewMatrix*w;
      }
    `,
    fragmentShader:`
      uniform sampler2D uNormalMap, uSplatAo, uRockMap;
      uniform vec3 uSun, uAir;
      uniform float uTime;
      varying vec2 vUv;
      varying vec2 vRot;
      varying vec3 vWorld;
      ${shaderNoise}
      float csCloudShadow(vec2 xz, float t){
        vec2 p=xz*.00060 + vec2(t*.0042, t*.0021);
        float c=csFbm(p)*.62 + csNoise(p*2.3 + vec2(3.7,1.9))*.38;
        return mix(.74, 1.06, smoothstep(.34, .68, c));
      }
      void main(){
        vec3 nMap=texture2D(uNormalMap, vUv).rgb*2.-1.;
        float rx=nMap.x*vRot.x - nMap.z*vRot.y;
        float rz=nMap.x*vRot.y + nMap.z*vRot.x;
        vec3 N=normalize(vec3(rx, max(.08, nMap.y), rz));
        vec3 splat=texture2D(uSplatAo, vUv).rgb;
        float rockMask=splat.r;
        float autumnMask=splat.g;
        float cavityAo=splat.b;

        vec2 wp=vWorld.xz*.009;
        vec3 microRock=texture2D(uRockMap, wp*2.2).rgb;
        float strata=csNoise(vec2(vWorld.x*.0048+vWorld.z*.0042, vWorld.y*.030));
        float patchVar=csFbm(vWorld.xz*.016 + vWorld.y*.012);

        // Beijing Western Hills / Taihang golden autumn palette:
        // lush evergreen Chinese pine valleys + vivid crimson/orange/gold Cotinus smoke-tree ridges + layered Taihang limestone cliffs
        vec3 pineForest=mix(vec3(.058,.125,.046), vec3(.140,.195,.068), patchVar)*(.76+.38*microRock);
        vec3 crimsonLeaf=mix(vec3(.52,.135,.055), vec3(.72,.35,.090), smoothstep(.22, .76, patchVar));
        vec3 woodSlope=mix(pineForest, crimsonLeaf, smoothstep(.16, .68, autumnMask)*.88);
        vec3 taihangLimestone=mix(vec3(.24,.23,.20), vec3(.45,.42,.36), clamp(strata*.58+microRock.r*.52, 0., 1.));
        vec3 albedo=mix(woodSlope, taihangLimestone, smoothstep(.26, .72, rockMask + smoothstep(620., 1420., vWorld.y)*.28));

        float ndl=max(dot(N, normalize(uSun)), 0.);
        float cloud=csCloudShadow(vWorld.xz, uTime);
        vec3 sunLight=vec3(1.58, 1.36, 1.10)*ndl*cloud;
        vec3 skyFill=mix(vec3(.18,.24,.34), vec3(.36,.50,.72), N.y*.5+.5);
        vec3 shadowTint=mix(vec3(.42,.50,.68), vec3(1.), smoothstep(0., .34, ndl));
        vec3 col=albedo*(sunLight + skyFill*.84*shadowTint)*mix(.38, 1.06, cavityAo);

        // Warm late-afternoon North China autumn mountain aerial perspective
        float dist=length(cameraPosition - vWorld);
        float heightFade=exp(-max(0., vWorld.y - 100.)*.0012);
        float fogAmt=1.-exp(-dist*(.000088 + .000105*heightFade));
        vec3 V=normalize(cameraPosition - vWorld);
        float sunScatter=pow(max(dot(-V, normalize(uSun)), 1e-4), 5.0);
        vec3 scatterCol=mix(uAir, vec3(.98,.88,.72), sunScatter*.34);
        col=mix(col, scatterCol, clamp(fogAmt*.64, 0., .72));

        gl_FragColor=vec4(col, 1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    side:T.DoubleSide
  })
  return mat
}

export function jiangnanErodedMassifMaterial(maps:SurfaceMaps, sun:T.Vector3, air:T.Color, sharedTime:{value:number}) {
  const mat=new T.ShaderMaterial({
    uniforms:{
      uNormalMap:{value:maps.jiangnanPeaks.normal},
      uSplatAo:{value:maps.jiangnanPeaks.splatAo},
      uRockMap:{value:maps.rock.map},
      uSun:{value:sun},
      uAir:{value:air},
      uTime:sharedTime
    },
    vertexShader:`
      attribute vec2 aRot;
      varying vec2 vUv;
      varying vec2 vRot;
      varying vec3 vWorld;
      void main(){
        vUv=uv;
        vRot=aRot;
        vec4 w=modelMatrix*vec4(position,1.);
        vWorld=w.xyz;
        gl_Position=projectionMatrix*viewMatrix*w;
      }
    `,
    fragmentShader:`
      uniform sampler2D uNormalMap, uSplatAo, uRockMap;
      uniform vec3 uSun, uAir;
      uniform float uTime;
      varying vec2 vUv;
      varying vec2 vRot;
      varying vec3 vWorld;
      ${shaderNoise}
      float csCloudShadow(vec2 xz, float t){
        vec2 p=xz*.00058 + vec2(t*.0040, t*.0020);
        float c=csFbm(p)*.62 + csNoise(p*2.3 + vec2(3.7,1.9))*.38;
        return mix(.76, 1.05, smoothstep(.34, .68, c));
      }
      void main(){
        vec3 nMap=texture2D(uNormalMap, vUv).rgb*2.-1.;
        float rx=nMap.x*vRot.x - nMap.z*vRot.y;
        float rz=nMap.x*vRot.y + nMap.z*vRot.x;
        vec3 N=normalize(vec3(rx, max(.08, nMap.y), rz));
        vec3 splat=texture2D(uSplatAo, vUv).rgb;
        float rockMask=splat.r;
        float bambooMask=splat.g;
        float cavityAo=splat.b;

        vec2 wp=vWorld.xz*.009;
        vec3 microRock=texture2D(uRockMap, wp*2.2).rgb;
        float patchVar=csFbm(vWorld.xz*.018 + vWorld.y*.014);

        // Lush Zhejiang Tianmu / Qiandaohu emerald Moso bamboo & subtropical jade hills
        vec3 deepJade=vec3(.048,.138,.058);
        vec3 brightBamboo=vec3(.138,.272,.088);
        vec3 forest=mix(deepJade, brightBamboo, smoothstep(.18, .82, bambooMask*.72 + patchVar*.28))*(.80+.34*microRock);
        vec3 slateCliff=mix(vec3(.17,.19,.20), vec3(.32,.33,.30), microRock.r);
        vec3 albedo=mix(forest, slateCliff, smoothstep(.36, .78, rockMask)*.76);

        float ndl=max(dot(N, normalize(uSun)), 0.);
        float cloud=csCloudShadow(vWorld.xz, uTime);
        vec3 sunLight=vec3(1.48, 1.40, 1.24)*ndl*cloud;
        vec3 skyFill=mix(vec3(.18,.28,.38), vec3(.38,.56,.78), N.y*.5+.5);
        vec3 shadowTint=mix(vec3(.36,.52,.68), vec3(1.), smoothstep(0., .34, ndl));
        vec3 col=albedo*(sunLight + skyFill*.84*shadowTint)*mix(.40, 1.06, cavityAo);

        // Poetic Jiangnan misty blue-jade aerial perspective
        float dist=length(cameraPosition - vWorld);
        float heightFade=exp(-max(0., vWorld.y - 60.)*.0015);
        float fogAmt=1.-exp(-dist*(.000090 + .000105*heightFade));
        vec3 V=normalize(cameraPosition - vWorld);
        float sunScatter=pow(max(dot(-V, normalize(uSun)), 1e-4), 6.0);
        vec3 scatterCol=mix(uAir, vec3(.93,.94,.88), sunScatter*.26);
        col=mix(col, scatterCol, clamp(fogAmt*.64, 0., .70));

        gl_FragColor=vec4(col, 1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    side:T.DoubleSide
  })
  return mat
}

export function laoshanErodedMassifMaterial(maps:SurfaceMaps, sun:T.Vector3, air:T.Color, sharedTime:{value:number}) {
  const mat=new T.ShaderMaterial({
    uniforms:{
      uNormalMap:{value:maps.laoshan.normal},
      uSplatAo:{value:maps.laoshan.splatAo},
      uRockMap:{value:maps.rock.map},
      uSun:{value:sun},
      uAir:{value:air},
      uTime:sharedTime
    },
    vertexShader:`
      attribute vec2 aRot;
      varying vec2 vUv;
      varying vec2 vRot;
      varying vec3 vWorld;
      void main(){
        vUv=uv;
        vRot=aRot;
        vec4 w=modelMatrix*vec4(position,1.);
        vWorld=w.xyz;
        gl_Position=projectionMatrix*viewMatrix*w;
      }
    `,
    fragmentShader:`
      uniform sampler2D uNormalMap, uSplatAo, uRockMap;
      uniform vec3 uSun, uAir;
      uniform float uTime;
      varying vec2 vUv;
      varying vec2 vRot;
      varying vec3 vWorld;
      ${shaderNoise}
      float csCloudShadow(vec2 xz, float t){
        vec2 p=xz*.00060 + vec2(t*.0044, t*.0022);
        float c=csFbm(p)*.62 + csNoise(p*2.3 + vec2(3.7,1.9))*.38;
        return mix(.76, 1.06, smoothstep(.34, .68, c));
      }
      void main(){
        vec3 nMap=texture2D(uNormalMap, vUv).rgb*2.-1.;
        float rx=nMap.x*vRot.x - nMap.z*vRot.y;
        float rz=nMap.x*vRot.y + nMap.z*vRot.x;
        vec3 N=normalize(vec3(rx, max(.08, nMap.y), rz));
        vec3 splat=texture2D(uSplatAo, vUv).rgb;
        float rockMask=splat.r;
        float pineMask=splat.g;
        float cavityAo=splat.b;

        vec2 wp=vWorld.xz*.009;
        vec3 microRock=texture2D(uRockMap, wp*2.4).rgb;
        float patchVar=csFbm(vWorld.xz*.018 + vWorld.y*.015);

        // Qingdao Laoshan iconic warm rose-ochre coastal granite crags + deep emerald Japanese black-pine ridges
        vec3 blackPine=mix(vec3(.042,.105,.046), vec3(.105,.185,.068), pineMask*.65 + patchVar*.35)*(.80+.36*microRock);
        vec3 laoshanGranite=mix(vec3(.44,.36,.28), vec3(.72,.58,.46), clamp(microRock.r*.58 + patchVar*.52, 0., 1.));
        vec3 albedo=mix(blackPine, laoshanGranite, smoothstep(.18, .60, rockMask));

        float ndl=max(dot(N, normalize(uSun)), 0.);
        float cloud=csCloudShadow(vWorld.xz, uTime);
        vec3 sunLight=vec3(1.52, 1.42, 1.26)*ndl*cloud;
        vec3 skyFill=mix(vec3(.16,.26,.40), vec3(.34,.54,.82), N.y*.5+.5);
        vec3 shadowTint=mix(vec3(.38,.52,.76), vec3(1.), smoothstep(0., .34, ndl));
        vec3 col=albedo*(sunLight + skyFill*.84*shadowTint)*mix(.36, 1.06, cavityAo);

        // Crisp Yellow Sea maritime aerial haze keeping granite peak silhouettes bold
        float dist=length(cameraPosition - vWorld);
        float heightFade=exp(-max(0., vWorld.y - 40.)*.0014);
        float fogAmt=1.-exp(-dist*(.000080 + .000095*heightFade));
        vec3 V=normalize(cameraPosition - vWorld);
        float sunScatter=pow(max(dot(-V, normalize(uSun)), 1e-4), 6.0);
        vec3 scatterCol=mix(uAir, vec3(.94,.92,.85), sunScatter*.26);
        col=mix(col, scatterCol, clamp(fogAmt*.58, 0., .64));

        gl_FragColor=vec4(col, 1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    side:T.DoubleSide
  })
  return mat
}

export function terrainMaterial(
  maps:SurfaceMaps,
  shore=false,
  longjing=false,
  dalusi=false,
  sayram=false,
  sharedTime?:{value:number},
  alpeDhuez=false,
  wuzhishan=false,
  beijing=false,
  tianhuangping=false,
  qiandaohu=false,
  laoshan=false,
  quality:SurfaceQuality = maps.quality ?? 'standard'
) {
  const mat=new T.MeshStandardMaterial({roughness:1,side:T.DoubleSide,envMapIntensity:.24})
  terrainSurfaces.add(mat)
  const baseCacheKey = laoshan?'laoshan-coastal-granite-v1':qiandaohu?'qiandaohu-emerald-lake-v1':tianhuangping?'tianhuangping-bamboo-sea-v1':beijing?'beijing-xishan-autumn-v1':wuzhishan?'wuzhishan-tropical-rainforest-v1':sayram?'sayram-highland-steppe-v2':alpeDhuez?'alpe-dhuez-alpine-v2':dalusi?'dalusi-bamboo-mountain-v1':longjing?'jiangnan-terraces-v1':shore?'alpine-shore-pbr-v3':'alpine-verge-pbr-v3'
  if (quality === 'low') {
    mat.customProgramCacheKey = () => `${baseCacheKey}-low`
    mat.onBeforeCompile = s => {
      s.uniforms.cs_meadow_map = { value: maps.meadow.map }
      s.uniforms.cs_aerial_map = { value: maps.aerial.map }
      s.uniforms.cs_rock_map = { value: maps.rock.map }
      s.uniforms.cs_rock_normalMap = { value: maps.rock.normalMap }
      const samplers =
        'uniform sampler2D cs_meadow_map, cs_aerial_map, cs_rock_map, cs_rock_normalMap;\n'
      s.vertexShader =
        'attribute float across; varying float csAcross; varying vec3 csWorld;\n' +
        s.vertexShader.replace(
          '#include <begin_vertex>',
          '#include <begin_vertex>\ncsWorld=(modelMatrix*vec4(transformed,1.0)).xyz;csAcross=across;'
        )
      const lowBiomeBranch = laoshan
        ? `
          float seaBank = 1.0 - smoothstep(2.8, 9.5, csWorld.y);
          vec3 coastalTurf = mix(vec3(0.048, 0.118, 0.048), vec3(0.112, 0.188, 0.068), csPatch) * (0.58 + aerialTex * 2.55);
          vec3 seaRockRim = vec3(0.44, 0.37, 0.29) * (0.78 + 0.36 * rocks);
          diffuseColor.rgb = mix(grass * vec3(0.48, 0.72, 0.40), coastalTurf, 0.80);
          diffuseColor.rgb = mix(diffuseColor.rgb, seaRockRim, seaBank * 0.84);
          diffuseColor.rgb = mix(diffuseColor.rgb, rocks * vec3(1.04, 0.86, 0.70), csCliff * 0.88);
          diffuseColor.rgb = max(diffuseColor.rgb, vec3(0.045, 0.058, 0.042));
        `
        : qiandaohu
          ? `
            float lakeBank = 1.0 - smoothstep(14.8, 19.0, csWorld.y);
            vec3 jadeSlope = mix(vec3(0.055, 0.152, 0.058), vec3(0.138, 0.258, 0.082), csPatch) * (0.60 + aerialTex * 2.65);
            vec3 shoreRim = vec3(0.46, 0.44, 0.35) * (0.78 + 0.36 * rocks);
            diffuseColor.rgb = mix(grass * vec3(0.58, 0.86, 0.46), jadeSlope, 0.76);
            diffuseColor.rgb = mix(diffuseColor.rgb, shoreRim, lakeBank * 0.80);
            diffuseColor.rgb = mix(diffuseColor.rgb, rocks * vec3(0.74, 0.76, 0.68), csCliff * 0.76);
            diffuseColor.rgb = max(diffuseColor.rgb, vec3(0.048, 0.068, 0.042));
          `
        : tianhuangping
          ? `
            vec3 bambooFloor = mix(vec3(0.036, 0.102, 0.034), vec3(0.095, 0.186, 0.056), csPatch) * (0.52 + aerialTex * 2.55);
            diffuseColor.rgb = mix(grass * vec3(0.42, 0.68, 0.32), bambooFloor, 0.82);
            diffuseColor.rgb = mix(diffuseColor.rgb, rocks * vec3(0.56, 0.58, 0.52), csCliff * 0.82);
            diffuseColor.rgb = max(diffuseColor.rgb, vec3(0.032, 0.052, 0.028));
          `
        : beijing
          ? `
            vec3 pineFloor = mix(vec3(0.052, 0.105, 0.042), vec3(0.145, 0.175, 0.068), csPatch) * (0.60 + aerialTex * 2.45);
            vec3 autumnTint = mix(vec3(0.46, 0.26, 0.075), vec3(0.48, 0.125, 0.052), smoothstep(0.35, 0.75, strata));
            vec3 woodland = mix(pineFloor, autumnTint * (0.68 + aerialTex * 2.0), smoothstep(0.40, 0.78, csPatch) * 0.62);
            diffuseColor.rgb = mix(woodland, rocks * vec3(0.84, 0.80, 0.72), csCliff * 0.86);
            diffuseColor.rgb = max(diffuseColor.rgb, vec3(0.052, 0.058, 0.042));
          `
        : wuzhishan
          ? `
            vec3 rainforestFloor = mix(vec3(0.048, 0.112, 0.038), vec3(0.112, 0.184, 0.056), csPatch) * (0.58 + aerialTex * 2.65);
            diffuseColor.rgb = mix(grass * vec3(0.56, 0.84, 0.42), rainforestFloor, 0.76);
            diffuseColor.rgb = mix(diffuseColor.rgb, rocks * vec3(0.68, 0.60, 0.48), csCliff * 0.84);
            diffuseColor.rgb = max(diffuseColor.rgb, vec3(0.036, 0.056, 0.032));
          `
        : sayram
          ? `
            vec3 prairieLush = mix(vec3(0.115, 0.205, 0.068), vec3(0.215, 0.262, 0.092), csPatch) * (0.58 + aerialTex * 2.65);
            float cobbleShore = 1.0 - smoothstep(0.0, 3.2, abs(csWorld.y - 8.2));
            diffuseColor.rgb = mix(grass * vec3(0.78, 0.95, 0.48), prairieLush, 0.72);
            diffuseColor.rgb = mix(diffuseColor.rgb, rocks * vec3(0.82, 0.80, 0.72), cobbleShore * 0.76);
            diffuseColor.rgb = mix(diffuseColor.rgb, rocks * vec3(0.78, 0.76, 0.68), csCliff * 0.74);
            diffuseColor.rgb = max(diffuseColor.rgb, vec3(0.062, 0.078, 0.048));
          `
        : alpeDhuez
          ? `
            float pastureZone = smoothstep(160.0, 520.0, csWorld.y);
            float tundraZone = smoothstep(740.0, 1080.0, csWorld.y);
            vec3 valleyTurf = mix(vec3(0.074, 0.142, 0.050), vec3(0.145, 0.208, 0.078), pastureZone) * (0.58 + aerialTex * 2.75);
            vec3 highTundra = mix(vec3(0.20, 0.22, 0.13) * (0.68 + aerialTex * 2.0), rocks * vec3(0.68, 0.67, 0.63), 0.62);
            diffuseColor.rgb = mix(grass * vec3(0.68, 0.88, 0.48), valleyTurf, 0.74);
            diffuseColor.rgb = mix(diffuseColor.rgb, highTundra, tundraZone * 0.84);
            diffuseColor.rgb = mix(diffuseColor.rgb, rocks * vec3(0.80, 0.82, 0.80), csCliff * 0.84);
            float snowLine = smoothstep(1035.0, 1220.0, csWorld.y) * smoothstep(0.60, 0.86, smoothSlope);
            diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.84, 0.88, 0.92), snowLine * 0.58);
            diffuseColor.rgb = max(diffuseColor.rgb, vec3(0.048, 0.056, 0.044));
          `
        : dalusi
          ? `
            vec3 bambooFloor = mix(vec3(0.078, 0.122, 0.052), vec3(0.145, 0.192, 0.082), csPatch) * (0.58 + aerialTex * 2.65);
            diffuseColor.rgb = mix(grass * vec3(0.62, 0.80, 0.46), bambooFloor, 0.72);
            diffuseColor.rgb = mix(diffuseColor.rgb, rocks * vec3(0.76, 0.72, 0.62), csCliff * 0.84);
            diffuseColor.rgb = max(diffuseColor.rgb, vec3(0.048, 0.058, 0.038));
          `
        : longjing
          ? `
            vec3 mountain = mix(vec3(0.024, 0.054, 0.012), vec3(0.034, 0.074, 0.021), csPatch) * (0.62 + grass * 3.4);
            diffuseColor.rgb = mix(grass * vec3(0.78, 1.02, 0.70), mountain, 0.58);
            diffuseColor.rgb = mix(diffuseColor.rgb, rocks * vec3(0.53, 0.60, 0.51), csCliff * 0.78);
          `
        : ''
      // Low quality: strictly <= 4 texture2D calls total (meadow_map, aerial_map, rock_map, rock_normalMap),
      // zero triplanar 9-tap cliff loops, zero per-pixel csFbm cloud shadows.
      const lowNoiseChunk = `
        float csHash(vec2 p){vec3 p3=fract(vec3(p.xyx)*0.1031);p3+=dot(p3,p3.yzx+33.33);return fract((p3.x+p3.y)*p3.z);}
        float csNoise(vec2 p){vec2 i=floor(p),u=fract(p);u=u*u*(3.0-2.0*u);return mix(mix(csHash(i),csHash(i+vec2(1.0,0.0)),u.x),mix(csHash(i+vec2(0.0,1.0)),csHash(i+vec2(1.0,1.0)),u.x),u.y);}
      `
      s.fragmentShader =
        'varying float csAcross; varying vec3 csWorld;\n' +
        samplers +
        lowNoiseChunk +
        s.fragmentShader
          .replace(
            '#include <color_fragment>',
            `
              #include <color_fragment>
              float smoothSlope = abs((normalize(vNormal) * mat3(viewMatrix)).y);
              float csCliff = 1.0 - smoothstep(0.54, 0.88, smoothSlope);
              float csPatch = csNoise(csWorld.xz * 0.08);
              float strata = csNoise(vec2(csWorld.x * 0.16 + csWorld.z * 0.12, csWorld.y * 0.62));
              float shoreBand = 1.0 - smoothstep(0.30, 2.40, abs(csWorld.y + 1.35));
              float gravel = ${shore ? '0.0' : '1.0 - smoothstep(0.38, 2.2 + csPatch, csAcross)'};
              float stone = clamp(max(max(csCliff * 0.85, shoreBand * 0.88), gravel * 0.68), 0.0, 1.0);
              vec2 p = csWorld.xz + vec2(0.29, 0.38) * csWorld.y;
              vec2 meadowUV = p * 0.53, meadowMacro = p * 0.081 + vec2(1.7, 3.2);
              vec2 rockUV = p * 0.31;
              float macro = smoothstep(0.27, 0.72, csPatch) * 0.66 + 0.14;
              vec3 aerialTex = texture2D(cs_aerial_map, meadowMacro).rgb;
              vec3 grass = mix(texture2D(cs_meadow_map, meadowUV).rgb * vec3(0.64, 0.85, 0.45),
                aerialTex * vec3(0.49, 0.70, 0.36), macro);
              vec3 rocks = texture2D(cs_rock_map, rockUV).rgb;
              diffuseColor.rgb *= mix(grass, rocks * mix(vec3(0.39, 0.39, 0.36), vec3(0.78, 0.64, 0.46), gravel), stone);
              diffuseColor.rgb *= 0.82 + 0.28 * csPatch;
              ${lowBiomeBranch}
            `
          )
          .replace(
            '#include <roughnessmap_fragment>',
            `
              float roughnessFactor = mix(0.88, 0.78, stone);
            `
          )
          .replace(
            '#include <normal_fragment_maps>',
            `
              vec3 tangentNormal = 2.0 * texture2D(cs_rock_normalMap, rockUV).xyz - 1.0;
              vec3 qx = dFdx(-vViewPosition), qy = dFdy(-vViewPosition);
              vec2 ux = dFdx(p), uy = dFdy(p);
              vec3 tx = cross(qy, normal) * ux.x + cross(normal, qx) * uy.x;
              vec3 bx = cross(qy, normal) * ux.y + cross(normal, qx) * uy.y;
              float inv = inversesqrt(max(max(dot(tx, tx), dot(bx, bx)), 1.0e-12));
              normal = normalize(normal * max(0.25, tangentNormal.z) + (tx * tangentNormal.x + bx * tangentNormal.y) * inv * (0.28 + 0.22 * stone));
            `
          )
    }
    return mat
  }

  mat.customProgramCacheKey=()=>baseCacheKey
  const jiangnan=longjing||dalusi||tianhuangping||qiandaohu
  const usesTriplanar=jiangnan||sayram||alpeDhuez||wuzhishan||beijing||laoshan
  const usesCloud=sayram||alpeDhuez||wuzhishan||beijing||tianhuangping||qiandaohu||laoshan
  mat.onBeforeCompile=s=>{
    if(usesCloud) s.uniforms.uCloudTime = sharedTime ?? { value: 0 }
    const bindings={meadow:maps.meadow,aerial:maps.aerial,rock:maps.rock}
    let samplers=usesCloud?'uniform float uCloudTime;\n':''
    for(const [set,group] of Object.entries(bindings)){
      for(const [channel,texture] of Object.entries(group)){
        const name='cs_'+set+'_'+channel
        s.uniforms[name]={value:texture}
        samplers+='uniform sampler2D '+name+';\n'
      }
    }
    s.vertexShader='attribute float across; varying float csAcross; varying vec3 csWorld;\n'+s.vertexShader
      .replace('#include <begin_vertex>','#include <begin_vertex>\ncsWorld=(modelMatrix*vec4(transformed,1.)).xyz;csAcross=across;')
    const triplanar=usesTriplanar?`
      vec3 csRockTriplanar(sampler2D tex, vec3 p, vec3 w) {
        return texture2D(tex,p.yz).rgb*w.x+texture2D(tex,p.xz).rgb*w.y+texture2D(tex,p.xy).rgb*w.z;
      }
    `:''
    s.fragmentShader='varying float csAcross; varying vec3 csWorld;\n'+samplers+shaderNoise+triplanar+s.fragmentShader
      .replace('#include <color_fragment>',`
        #include <color_fragment>
        vec3 faceN=normalize(cross(dFdx(csWorld),dFdy(csWorld)));
        float csPatch=csFbm(csWorld.xz*.12);
        float strata=csNoise(vec2(csWorld.x*.23+csWorld.z*.18,csWorld.y*.82));
        float steep=smoothstep(.080,.15,1.-abs(faceN.y)); // transition centered near 24 degrees
        float shoreBand=1.-smoothstep(.30,2.40,abs(csWorld.y+1.35));
        float gravel=${shore?'0.':'1.-smoothstep(.38,2.2+csPatch,csAcross)'};
        float stone=clamp(max(max(steep*(.70+.29*strata),shoreBand*.88),gravel*.68),0.,1.);
        vec2 p=csWorld.xz+vec2(.29,.38)*csWorld.y;
        vec2 meadowUV=p*.53, meadowMacro=p*.081+vec2(1.7,3.2);
        vec2 rockUV=p*.31, rockMacro=p*.071+vec2(2.2,1.3);
        float macro=smoothstep(.27,.72,csPatch)*.66+.14;
        vec3 grass=mix(texture2D(cs_meadow_map,meadowUV).rgb*vec3(.64,.85,.45),
          texture2D(cs_aerial_map,meadowMacro).rgb*vec3(.49,.70,.36),macro);
        vec3 rocks=mix(texture2D(cs_rock_map,rockUV).rgb,texture2D(cs_rock_map,rockMacro).rgb,macro);
        diffuseColor.rgb*=mix(grass,rocks*mix(vec3(.39,.39,.36),vec3(.78,.64,.46),gravel),stone);
        diffuseColor.rgb*=.79+.32*csPatch+.15*strata;
        ${laoshan?`
        // Qingdao Laoshan coastal warm rose-ochre granite cliff + deep coastal black-pine scrub (no flat beige beach)
        float smoothSlope=abs((normalize(vNormal)*mat3(viewMatrix)).y);
        float csCliff=1.-smoothstep(.48,.90,smoothSlope);
        float pinePatch=csFbm(csWorld.xz*.022+csWorld.y*.032);
        float brush=csFbm(csWorld.xz*.16+csWorld.y*.14);
        vec3 aerialTex=mix(texture2D(cs_aerial_map,p*.065+vec2(.4,.3)).rgb,
          texture2D(cs_aerial_map,p*.24+vec2(.8,.6)).rgb,.55);
        vec3 rockMacroTex=mix(texture2D(cs_rock_map,p*.085+vec2(1.1,.5)).rgb,
          texture2D(cs_rock_map,p*.28+vec2(.2,1.6)).rgb,.52);
        vec3 coastalTurf=mix(vec3(.048,.118,.048),vec3(.112,.188,.068),pinePatch)*(.54+aerialTex*2.75)*(.72+.52*brush);
        vec3 seaRockRim=mix(vec3(.48,.40,.32),vec3(.38,.32,.26),brush)*(.78+.38*rockMacroTex);
        float seaBank=1.-smoothstep(2.8,9.5,csWorld.y);
        diffuseColor.rgb=mix(grass*vec3(.48,.72,.40),coastalTurf,.82);
        diffuseColor.rgb=mix(diffuseColor.rgb,seaRockRim,seaBank*.86);
        vec3 cliffAxis=pow(max(abs(faceN),vec3(1e-4)),vec3(4.0));
        cliffAxis/=max(dot(cliffAxis,vec3(1.0)),1e-4);
        float bareRock=mix(.94,.66,pinePatch);
        if(csCliff>0.){
          vec3 rockLo=csRockTriplanar(cs_rock_map,csWorld*.095,cliffAxis);
          vec3 rockHi=csRockTriplanar(cs_rock_map,csWorld*.30,cliffAxis);
          vec3 cliffRock=mix(rockLo,rockHi,.52);
          float bedding=csFbm(vec2(csWorld.x+csWorld.z*.45,csWorld.y*2.6)*.14);
          cliffRock*=.68+.90*bedding;
          diffuseColor.rgb=mix(diffuseColor.rgb,cliffRock*vec3(1.06,.88,.72),csCliff*.94);
        }
        vec2 laoCloudP=csWorld.xz*.00060+vec2(uCloudTime*.0044,uCloudTime*.0022);
        float laoCloud=csFbm(laoCloudP)*.62+csNoise(laoCloudP*2.3+vec2(3.7,1.9))*.38;
        diffuseColor.rgb*=mix(.78,1.06,smoothstep(.34,.68,laoCloud));
        diffuseColor.rgb=max(diffuseColor.rgb,vec3(.045,.058,.042)*(.75+.50*rockMacroTex));
        `:qiandaohu?`
        // Qiandaohu lakeside emerald subtropical woodland + warm drawdown stone/pebble lakeshore rim
        float smoothSlope=abs((normalize(vNormal)*mat3(viewMatrix)).y);
        float csCliff=1.-smoothstep(.58,.94,smoothSlope);
        float lushPatch=csFbm(csWorld.xz*.024+csWorld.y*.04);
        float brush=csFbm(csWorld.xz*.18+csWorld.y*.14);
        vec3 aerialTex=mix(texture2D(cs_aerial_map,p*.068+vec2(.6,.2)).rgb,
          texture2D(cs_aerial_map,p*.25+vec2(.3,.9)).rgb,.56);
        vec3 rockMacroTex=mix(texture2D(cs_rock_map,p*.085+vec2(1.2,.4)).rgb,
          texture2D(cs_rock_map,p*.28+vec2(.4,1.5)).rgb,.52);
        vec3 jadeSlope=mix(vec3(.055,.152,.058),vec3(.138,.258,.082),lushPatch)*(.56+aerialTex*2.85)*(.74+.50*brush);
        vec3 shoreRim=mix(vec3(.50,.47,.38),vec3(.38,.40,.32),brush)*(.78+.38*rockMacroTex);
        float lakeBank=1.-smoothstep(14.8,19.0,csWorld.y);
        diffuseColor.rgb=mix(grass*vec3(.58,.86,.46),jadeSlope,.76);
        diffuseColor.rgb=mix(diffuseColor.rgb,shoreRim,lakeBank*.82);
        vec3 cliffAxis=pow(max(abs(faceN),vec3(1e-4)),vec3(4.0));
        cliffAxis/=max(dot(cliffAxis,vec3(1.0)),1e-4);
        float bareRock=mix(.84,.48,lushPatch);
        if(csCliff>0.){
          vec3 rockLo=csRockTriplanar(cs_rock_map,csWorld*.11,cliffAxis);
          vec3 rockHi=csRockTriplanar(cs_rock_map,csWorld*.34,cliffAxis);
          vec3 cliffRock=mix(rockLo,rockHi,.54);
          diffuseColor.rgb=mix(diffuseColor.rgb,cliffRock*vec3(.74,.76,.68),csCliff*.82);
        }
        vec2 qdhCloudP=csWorld.xz*.00058+vec2(uCloudTime*.0040,uCloudTime*.0020);
        float qdhCloud=csFbm(qdhCloudP)*.62+csNoise(qdhCloudP*2.3+vec2(3.7,1.9))*.38;
        diffuseColor.rgb*=mix(.78,1.05,smoothstep(.34,.68,qdhCloud));
        diffuseColor.rgb=max(diffuseColor.rgb,vec3(.048,.068,.042)*(.75+.50*rockMacroTex));
        `:tianhuangping?`
        // Anji Tianhuangping Moso bamboo sea loam + misty Jiangnan mossy slate cut-slopes
        float smoothSlope=abs((normalize(vNormal)*mat3(viewMatrix)).y);
        float csCliff=1.-smoothstep(.54,.92,smoothSlope);
        float bambooPatch=csFbm(csWorld.xz*.024+csWorld.y*.045);
        float brush=csFbm(csWorld.xz*.16+csWorld.y*.14);
        float canopyMottle=csFbm(csWorld.xz*.085+vec2(4.2,1.9));
        vec3 aerialTex=mix(texture2D(cs_aerial_map,p*.075+vec2(.7,.3)).rgb,
          texture2D(cs_aerial_map,p*.28+vec2(.4,.9)).rgb,.58);
        vec3 rockMacroTex=mix(texture2D(cs_rock_map,p*.095+vec2(1.3,.7)).rgb,
          texture2D(cs_rock_map,p*.32+vec2(.2,1.8)).rgb,.54);
        vec3 bambooFloor=mix(vec3(.036,.102,.034),vec3(.095,.186,.056),bambooPatch*.6+canopyMottle*.4)*(.46+aerialTex*2.65)*(.68+.56*brush);
        diffuseColor.rgb=mix(grass*vec3(.42,.68,.32),bambooFloor,.82);
        vec3 cliffAxis=pow(max(abs(faceN),vec3(1e-4)),vec3(4.0));
        cliffAxis/=max(dot(cliffAxis,vec3(1.0)),1e-4);
        float bareRock=mix(.88,.54,bambooPatch);
        if(csCliff>0.){
          vec3 rockLo=csRockTriplanar(cs_rock_map,csWorld*.11,cliffAxis);
          vec3 rockHi=csRockTriplanar(cs_rock_map,csWorld*.35,cliffAxis);
          vec3 cliffRock=mix(rockLo,rockHi,.55);
          float bedding=csFbm(vec2(csWorld.x+csWorld.z*.45,csWorld.y*3.4)*.15);
          cliffRock*=.54+.94*bedding;
          diffuseColor.rgb=mix(diffuseColor.rgb,mix(bambooFloor*1.15,cliffRock*vec3(.56,.58,.52),.80),csCliff*.92);
        }
        vec2 thpCloudP=csWorld.xz*.00058+vec2(uCloudTime*.0040,uCloudTime*.0020);
        float thpCloud=csFbm(thpCloudP)*.62+csNoise(thpCloudP*2.3+vec2(3.7,1.9))*.38;
        diffuseColor.rgb*=mix(.76,1.05,smoothstep(.34,.68,thpCloud));
        diffuseColor.rgb=max(diffuseColor.rgb,vec3(.032,.052,.028)*(.75+.50*rockMacroTex));
        `:beijing?`
        // Beijing Western Hills (Xishan) late-autumn mountain slope:
        // warm ochre dry-grass & pine-needle forest floor, vivid Cotinus crimson & amber foliage tapestry,
        // prominent horizontal stratified Taihang limestone rock bands & fractured outcrops + drifting cloud shadows
        float smoothSlope=abs((normalize(vNormal)*mat3(viewMatrix)).y);
        float csCliff=1.-smoothstep(.46,.88,smoothSlope);
        float xishanPatch=csFbm(csWorld.xz*.022+csWorld.y*.032);
        float brush=csFbm(csWorld.xz*.16+csWorld.y*.13);
        float litter=csNoise(csWorld.xz*1.45+csWorld.y*.38);
        float redLeafCluster=smoothstep(.36,.72,csFbm(csWorld.xz*.036+vec2(2.3,5.1)));
        float goldLeafCluster=smoothstep(.38,.74,csFbm(csWorld.xz*.044+vec2(7.4,1.8)));
        vec3 aerialTex=mix(texture2D(cs_aerial_map,p*.070+vec2(.5,.3)).rgb,
          texture2D(cs_aerial_map,p*.26+vec2(.9,.6)).rgb,.58);
        vec3 rockMacroTex=mix(texture2D(cs_rock_map,p*.090+vec2(1.2,.4)).rgb,
          texture2D(cs_rock_map,p*.30+vec2(.3,1.5)).rgb,.54);
        vec3 dryOchreGrass=mix(vec3(.20,.175,.082),vec3(.28,.225,.102),brush)*(.64+aerialTex*2.25)*(.80+.38*litter);
        vec3 pineFloor=mix(vec3(.052,.105,.042),vec3(.125,.170,.060),xishanPatch)*(.56+aerialTex*2.65)*(.74+.48*brush);
        vec3 autumnGold=vec3(.48,.275,.075)*(.68+aerialTex*2.15)*(.82+.34*litter);
        vec3 autumnCrimson=vec3(.48,.125,.052)*(.66+aerialTex*2.10)*(.82+.34*litter);
        vec3 woodland=mix(pineFloor,dryOchreGrass,smoothstep(.28,.74,xishanPatch*.6+brush*.4)*.62);
        woodland=mix(woodland,autumnGold,goldLeafCluster*.56);
        woodland=mix(woodland,autumnCrimson,redLeafCluster*.60);
        // Subtle stony scree pockets breaking up smooth mid-slopes near the road
        float screeMix=smoothstep(.54,.84,strata*.55+csPatch*.45)*(1.-smoothSlope*.45)*.42;
        diffuseColor.rgb=mix(woodland,rockMacroTex*vec3(.68,.64,.55)*(.76+.44*litter),screeMix);
        vec3 cliffAxis=pow(max(abs(faceN),vec3(1e-4)),vec3(4.0));
        cliffAxis/=max(dot(cliffAxis,vec3(1.0)),1e-4);
        float bareRock=mix(.96,.68,smoothstep(.24,.76,xishanPatch));
        if(csCliff>0.){
          vec3 rockLo=csRockTriplanar(cs_rock_map,csWorld*.11,cliffAxis);
          vec3 rockHi=csRockTriplanar(cs_rock_map,csWorld*.35,cliffAxis);
          vec3 cliffRock=mix(rockLo,rockHi,.56);
          // Crisp horizontal Xishan stratified limestone rock ledges + fracture joints
          float strataWave=sin(csWorld.y*1.55 + csFbm(csWorld.xz*.065)*4.4)*.5+.5;
          float strataBand=smoothstep(.26,.78,strataWave);
          float bedding=csFbm(vec2(csWorld.x+csWorld.z*.42,csWorld.y*3.8)*.16);
          cliffRock*=(.56+.78*bedding)*(.76+.42*strataBand);
          vec3 limestoneTint=mix(vec3(.74,.71,.65),vec3(.96,.92,.84),strataBand);
          diffuseColor.rgb=mix(diffuseColor.rgb,cliffRock*limestoneTint,csCliff*bareRock);
        }
        vec2 bjCloudP=csWorld.xz*.00060 + vec2(uCloudTime*.0042, uCloudTime*.0021);
        float bjCloud=csFbm(bjCloudP)*.62 + csNoise(bjCloudP*2.3 + vec2(3.7,1.9))*.38;
        diffuseColor.rgb*=mix(.76, 1.08, smoothstep(.34, .68, bjCloud));
        diffuseColor.rgb=max(diffuseColor.rgb,vec3(.052,.058,.042)*(.76+.48*rockMacroTex));
        `:wuzhishan?`
        // Hainan Wuzhishan tropical rainforest terrain: deep humid emerald jungle floor,
        // tropical laterite red-earth & mossy volcanic/granite cut-slopes + drifting cloud shadows
        float smoothSlope=abs((normalize(vNormal)*mat3(viewMatrix)).y);
        float csCliff=1.-smoothstep(.60,.94,smoothSlope);
        float junglePatch=csFbm(csWorld.xz*.026+csWorld.y*.05);
        float brush=csFbm(csWorld.xz*.18+csWorld.y*.14);
        float litter=csNoise(csWorld.xz*1.40+csWorld.y*.42);
        vec3 aerialTex=mix(texture2D(cs_aerial_map,p*.070+vec2(.7,.2)).rgb,
          texture2D(cs_aerial_map,p*.25+vec2(.3,.9)).rgb,.58);
        vec3 rockMacroTex=mix(texture2D(cs_rock_map,p*.090+vec2(1.1,.6)).rgb,
          texture2D(cs_rock_map,p*.30+vec2(.4,1.6)).rgb,.52);
        vec3 rainforestFloor=mix(vec3(.048,.112,.038),vec3(.112,.184,.056),smoothstep(.22,.76,junglePatch*.55+brush*.45))
          *(.54+aerialTex*2.80)*(.72+.50*brush);
        vec3 lateriteSoil=rockMacroTex*vec3(.62,.42,.29)*(.74+.48*litter);
        diffuseColor.rgb=mix(grass*vec3(.56,.84,.42),rainforestFloor,.76);
        diffuseColor.rgb=mix(diffuseColor.rgb,lateriteSoil,smoothstep(.50,.84,strata*.52+csPatch*.48)*.40);
        vec3 cliffAxis=pow(max(abs(faceN),vec3(1e-4)),vec3(4.0));
        cliffAxis/=max(dot(cliffAxis,vec3(1.0)),1e-4);
        float bareRock=mix(.92,.48,smoothstep(.25,.75,junglePatch));
        if(csCliff>0.){
          vec3 rockLo=csRockTriplanar(cs_rock_map,csWorld*.11,cliffAxis);
          vec3 rockHi=csRockTriplanar(cs_rock_map,csWorld*.34,cliffAxis);
          vec3 cliffRock=mix(rockLo,rockHi,.54);
          float bedding=csFbm(vec2(csWorld.x+csWorld.z*.42,csWorld.y*3.4)*.15);
          cliffRock*=.56+1.02*bedding;
          vec3 mossyVolcanic=mix(rainforestFloor*1.22,cliffRock*vec3(.70,.65,.54),bareRock);
          diffuseColor.rgb=mix(diffuseColor.rgb,mossyVolcanic,csCliff*.92);
        }
        vec2 wzCloudP=csWorld.xz*.00060 + vec2(uCloudTime*.0048, uCloudTime*.0024);
        float wzCloud=csFbm(wzCloudP)*.62 + csNoise(wzCloudP*2.3 + vec2(3.7,1.9))*.38;
        diffuseColor.rgb*=mix(.72, 1.08, smoothstep(.34, .68, wzCloud));
        diffuseColor.rgb=max(diffuseColor.rgb,vec3(.036,.056,.032)*(.75+.50*rockMacroTex));
        `:sayram?`
        // Sayram Lake Xinjiang Highland Steppe (高山草甸 + 金莲花草原斑块 + 暖灰石灰岩山坡)
        float smoothSlope=abs((normalize(vNormal)*mat3(viewMatrix)).y);
        float csCliff=1.-smoothstep(.64,.94,smoothSlope);
        float steppeMacro=csFbm(csWorld.xz*.014+csWorld.y*.018);
        float brush=csFbm(csWorld.xz*.14+csWorld.y*.10);
        float flowerPatch=smoothstep(.58,.82,csFbm(csWorld.xz*.048+vec2(4.1,2.7)));
        vec3 aerialTex=mix(texture2D(cs_aerial_map,p*.055+vec2(.3,.7)).rgb,
          texture2D(cs_aerial_map,p*.22+vec2(1.2,.4)).rgb,.54);
        vec3 rockMacroTex=mix(texture2D(cs_rock_map,p*.075+vec2(1.1,.5)).rgb,
          texture2D(cs_rock_map,p*.26+vec2(.2,1.6)).rgb,.50);
        vec3 prairieLush=mix(vec3(.115,.205,.068),vec3(.215,.262,.092),steppeMacro)*(.54+aerialTex*2.85)*(.74+.48*brush);
        vec3 goldenMeadow=mix(prairieLush,vec3(.42,.38,.12)*(.66+aerialTex*2.1),flowerPatch*.42);
        diffuseColor.rgb=mix(grass*vec3(.78,.95,.48),goldenMeadow,.72);
        // Pale cobblestone shoreline band right along lake level (worldY ~ 7.5..9.8)
        float cobbleShore=1.-smoothstep(.0,3.2,abs(csWorld.y-8.2));
        diffuseColor.rgb=mix(diffuseColor.rgb,rockMacroTex*vec3(.82,.80,.72),cobbleShore*.78);
        vec3 cliffAxis=pow(max(abs(faceN),vec3(1e-4)),vec3(4.0));
        cliffAxis/=max(dot(cliffAxis,vec3(1.0)),1e-4);
        float bareRock=.78;
        if(csCliff>0.){
          vec3 rockLo=csRockTriplanar(cs_rock_map,csWorld*.09,cliffAxis);
          vec3 rockHi=csRockTriplanar(cs_rock_map,csWorld*.28,cliffAxis);
          vec3 cliffRock=mix(rockLo,rockHi,.52)*vec3(.78,.76,.68);
          diffuseColor.rgb=mix(diffuseColor.rgb,cliffRock,csCliff*bareRock);
        }
        diffuseColor.rgb=max(diffuseColor.rgb,vec3(.062,.078,.048)*(.75+.50*rockMacroTex));
        // Drifting plateau cloud shadows across the golden-emerald steppe hills!
        vec2 cp=csWorld.xz*.00062+vec2(uCloudTime*.0045,uCloudTime*.0022);
        float cMask=csFbm(cp)*.62+csNoise(cp*2.3+vec2(3.7,1.9))*.38;
        diffuseColor.rgb*=mix(.76,1.05,smoothstep(.34,.68,cMask));
        `:alpeDhuez?`
        // Alpe d'Huez July Tour de France High-Alpine zonation
        float smoothSlope=abs((normalize(vNormal)*mat3(viewMatrix)).y);
        float csCliff=1.-smoothstep(.55,.94,smoothSlope);
        float alpineMacro=csFbm(csWorld.xz*.018+csWorld.y*.022);
        float brush=csFbm(csWorld.xz*.16+csWorld.y*.12);
        float screeNoise=csFbm(csWorld.xz*.065+csWorld.y*.08);
        vec3 aerialTex=mix(texture2D(cs_aerial_map,p*.065+vec2(.4,.8)).rgb,
          texture2D(cs_aerial_map,p*.25+vec2(1.1,.3)).rgb,.56);
        vec3 rockMacroTex=mix(texture2D(cs_rock_map,p*.085+vec2(1.4,.5)).rgb,
          texture2D(cs_rock_map,p*.30+vec2(.3,1.7)).rgb,.52);
        float pastureZone=smoothstep(160.,520.,csWorld.y+alpineMacro*105.);
        float tundraZone=smoothstep(740.,1080.,csWorld.y+alpineMacro*125.);
        vec3 valleyTurf=mix(vec3(.074,.142,.050),vec3(.145,.208,.078),pastureZone)*(.54+aerialTex*2.95)*(.72+.52*brush);
        vec3 screeBase=rockMacroTex*vec3(.68,.67,.63)*(.70+.52*screeNoise);
        vec3 highTundra=mix(vec3(.20,.22,.13)*(.66+aerialTex*2.2),screeBase,.62);
        diffuseColor.rgb=mix(grass*vec3(.68,.88,.48),valleyTurf,.74);
        diffuseColor.rgb=mix(diffuseColor.rgb,screeBase,smoothstep(.42,.80,screeNoise*.56+strata*.44)*.54);
        diffuseColor.rgb=mix(diffuseColor.rgb,highTundra,tundraZone*.86);
        vec3 cliffAxis=pow(max(abs(faceN),vec3(1e-4)),vec3(4.0));
        cliffAxis/=max(dot(cliffAxis,vec3(1.0)),1e-4);
        float bareRock=mix(.95,.72,1.-tundraZone);
        if(csCliff>0.){
          vec3 rockLo=csRockTriplanar(cs_rock_map,csWorld*.095,cliffAxis);
          vec3 rockHi=csRockTriplanar(cs_rock_map,csWorld*.32,cliffAxis);
          vec3 cliffRock=mix(rockLo,rockHi,.52);
          float bedding=csFbm(vec2(csWorld.x+csWorld.z*.42,csWorld.y*3.2)*.14);
          cliffRock*=.58+.98*bedding;
          diffuseColor.rgb=mix(diffuseColor.rgb,cliffRock*vec3(.80,.82,.80),csCliff*bareRock);
        }
        float snowPocket=smoothstep(.46,.76,alpineMacro*.65+brush*.35);
        float snowLine=smoothstep(1035.,1220.,csWorld.y+alpineMacro*120.-strata*55.);
        float snowSlope=smoothstep(.60,.86,smoothSlope);
        float snowAmt=snowLine*snowSlope*snowPocket*.68;
        diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.84,.88,.92)*(.88+.16*brush),snowAmt);
        vec2 alpeCloudP=csWorld.xz*.00058 + vec2(uCloudTime*.0042, uCloudTime*.0021);
        float alpeCloud=csFbm(alpeCloudP)*.62 + csNoise(alpeCloudP*2.3 + vec2(3.7,1.9))*.38;
        diffuseColor.rgb*=mix(.74, 1.07, smoothstep(.34, .68, alpeCloud));
        diffuseColor.rgb=max(diffuseColor.rgb,vec3(.048,.056,.044)*(.75+.50*rockMacroTex));
        `:dalusi?`
        // Dalusi bamboo mountain & rocky cut-slope blend: multi-scale aerial/rock PBR
        // starting early on moderate slopes so neither sunlit nor shaded hills read flat.
        float smoothSlope=abs((normalize(vNormal)*mat3(viewMatrix)).y);
        float csCliff=1.-smoothstep(.66,.965,smoothSlope);
        float scrubPatch=csFbm(csWorld.xz*.028+csWorld.y*.06);
        float brush=csFbm(csWorld.xz*.19+csWorld.y*.16);
        float litter=csNoise(csWorld.xz*1.45+csWorld.y*.45);
        float scrubCover=smoothstep(.22,.72,scrubPatch*.50+csPatch*.22+brush*.28);
        vec3 aerialFar=texture2D(cs_aerial_map,p*.075+vec2(.9,.3)).rgb;
        vec3 aerialMid=texture2D(cs_aerial_map,p*.24+vec2(.4,.9)).rgb;
        vec3 aerialTex=mix(aerialFar,aerialMid,.58);
        vec3 rockMacroTex=mix(texture2D(cs_rock_map,p*.085+vec2(1.3,.7)).rgb,
          texture2D(cs_rock_map,p*.28+vec2(.2,1.9)).rgb,.52);
        vec3 bambooFloor=mix(vec3(.078,.122,.052),vec3(.145,.192,.082),scrubCover)
          *(.54+aerialTex*2.85)*(.72+.50*brush);
        vec3 earthPatch=rockMacroTex*vec3(.56,.50,.39)*(.74+.48*litter);
        diffuseColor.rgb=mix(grass*vec3(.62,.80,.46),bambooFloor,.70);
        diffuseColor.rgb=mix(diffuseColor.rgb,earthPatch,smoothstep(.46,.82,strata*.52+csPatch*.48)*.46);
        vec3 cliffAxis=pow(max(abs(faceN),vec3(1e-4)),vec3(4.0));
        cliffAxis/=max(dot(cliffAxis,vec3(1.0)),1e-4);
        float bareRock=mix(.94,.46,scrubCover);
        if(csCliff>0.){
          vec3 rockLo=csRockTriplanar(cs_rock_map,csWorld*.11,cliffAxis);
          vec3 rockHi=csRockTriplanar(cs_rock_map,csWorld*.36,cliffAxis);
          vec3 cliffRock=mix(rockLo,rockHi,.56);
          float bedding=csFbm(vec2(csWorld.x+csWorld.z*.45,csWorld.y*3.6)*.16);
          cliffRock*=.56+1.02*bedding;
          vec3 mossRock=mix(bambooFloor*1.25,cliffRock*vec3(.78,.74,.64),bareRock);
          diffuseColor.rgb=mix(diffuseColor.rgb,mossRock,csCliff*.92);
        }
        // Lift minimum dark floor slightly so shadowed hillsides keep rocky/mossy readability
        diffuseColor.rgb=max(diffuseColor.rgb,vec3(.048,.058,.038)*(.75+.50*rockMacroTex));
        `:longjing?`
        // Drive biome color from the smooth heightfield normal; using the
        // face normal here would paint triangular hard edges on far hills.
        float smoothSlope=abs((normalize(vNormal)*mat3(viewMatrix)).y);
        float csCliff=1.-smoothstep(.56,.78,smoothSlope);
        float scrubPatch=csFbm(csWorld.xz*.038+csWorld.y*.08);
        float brush=csFbm(csWorld.xz*.22+csWorld.y*.18);
        float scrubCover=smoothstep(.29,.66,scrubPatch*.55+csPatch*.17+brush*.28);
        vec3 mountain=mix(vec3(.024,.054,.012),vec3(.034,.074,.021),scrubCover)
          *(.59+grass*3.7)*(.59+.80*brush);
        diffuseColor.rgb=mix(grass*vec3(.78,1.02,.70),mountain,.58);
        vec3 cliffAxis=pow(max(abs(faceN),vec3(1e-4)),vec3(4.0));
        cliffAxis/=max(dot(cliffAxis,vec3(1.0)),1e-4);
        float bareRock=mix(.98,.15,scrubCover);
        if(csCliff>0.){
          vec3 cliffRock=csRockTriplanar(cs_rock_map,csWorld*.54,cliffAxis);
          float bedding=csFbm(vec2(csWorld.x+csWorld.z*.4,csWorld.y*5.)*.19);
          cliffRock*=.36+1.21*bedding;
          diffuseColor.rgb=mix(diffuseColor.rgb,mix(mountain,cliffRock*vec3(.53,.60,.51),bareRock),csCliff);
        }
        `:''}
      `).replace('#include <roughnessmap_fragment>',`
        float roughnessFactor=mix(
          mix(texture2D(cs_meadow_roughnessMap,meadowUV).g,texture2D(cs_aerial_roughnessMap,meadowMacro).g,macro),
          mix(texture2D(cs_rock_roughnessMap,rockUV).g,texture2D(cs_rock_roughnessMap,rockMacro).g,macro),stone);
        roughnessFactor=clamp(.38+.62*roughnessFactor,.52,1.);
      `).replace('#include <normal_fragment_maps>',`
        vec3 grassN=mix(texture2D(cs_meadow_normalMap,meadowUV).xyz,
          texture2D(cs_aerial_normalMap,meadowMacro).xyz,macro);
        vec3 rockN=mix(texture2D(cs_rock_normalMap,rockUV).xyz,texture2D(cs_rock_normalMap,rockMacro).xyz,macro);
        vec3 tangentNormal=2.*mix(grassN,rockN,stone)-1.;
        vec3 qx=dFdx(-vViewPosition), qy=dFdy(-vViewPosition);
        vec2 ux=dFdx(p), uy=dFdy(p);
        vec3 tx=cross(qy,normal)*ux.x+cross(normal,qx)*uy.x;
        vec3 bx=cross(qy,normal)*ux.y+cross(normal,qx)*uy.y;
        float inv=inversesqrt(max(max(dot(tx,tx),dot(bx,bx)),1.e-12));
        normal=normalize(normal*max(.2,tangentNormal.z)+(tx*tangentNormal.x+bx*tangentNormal.y)*inv*.46);
        ${usesTriplanar?`
        if(csCliff>0.){
          // Reorient each tangent-space normal to the plane it came from.
          vec3 v=csWorld*${beijing?'.40':wuzhishan?'.42':sayram?'.36':alpeDhuez?'.38':dalusi?'.46':'.54'};
          vec2 nx=texture2D(cs_rock_normalMap,v.yz).xy*2.-1.;
          vec2 ny=texture2D(cs_rock_normalMap,v.xz).xy*2.-1.;
          vec2 nz=texture2D(cs_rock_normalMap,v.xy).xy*2.-1.;
          vec3 relief=cliffAxis.x*vec3(0.,nx.x,nx.y)+cliffAxis.y*vec3(ny.x,0.,ny.y)+cliffAxis.z*vec3(nz,0.);
          relief-=faceN*dot(relief,faceN);
          normal=normalize(normal+mat3(viewMatrix)*relief*bareRock*csCliff*${beijing?'1.36':wuzhishan?'1.16':sayram?'1.02':alpeDhuez?'1.12':dalusi?'1.18':'1.04'});
        }
        `:''}
      `)
  }
  return mat
}

export function rockUv(geometry:T.BufferGeometry){
  const uv:number[]=[],p=geometry.attributes.position
  for(let i=0;i<p.count;i++)uv.push(p.getX(i)+p.getY(i)*.41,p.getZ(i)+p.getY(i)*.64)
  geometry.setAttribute('uv',new T.Float32BufferAttribute(uv,2))
}

export function texturedRock(geometry:T.BufferGeometry,maps:SurfaceMaps,color:number){
  rockUv(geometry)
  return new T.MeshStandardMaterial({...maps.rock,color,normalScale:new T.Vector2(.52,.52),roughness:1,envMapIntensity:.28})
}

export function weatheredPaint(color=0xe9e4cc) {
  const mat=new T.MeshStandardMaterial({color,roughness:.76})
  paintedSurfaces.add(mat)
  mat.onBeforeCompile=s=>{
    s.vertexShader='varying vec3 csPosition;\n'+s.vertexShader.replace('#include <begin_vertex>','#include <begin_vertex>\ncsPosition=position;')
    s.fragmentShader='varying vec3 csPosition;\n'+shaderNoise+s.fragmentShader.replace('#include <color_fragment>',`
      #include <color_fragment>
      float wear=csNoise(csPosition.xz*26.)*.7+csNoise(csPosition.xz*8.)*.3;
      diffuseColor.rgb *= .70 + .31*wear;
    `)
  }
  return mat
}

export function waveNormal(maxAnisotropy=8) {
  const size=256, map=mapCanvas(size)
  for(let y=0;y<size;y++)for(let x=0;x<size;x++){
    const u=x/size*Math.PI*2,v=y/size*Math.PI*2
    const a=Math.cos(3*u+v), b=Math.cos(2*u-5*v+1.5), c=Math.cos(13*u+8*v+.4), d=Math.cos(u+11*v)
    const e=Math.cos(8*u-7*v+2.1), f=Math.cos(5*u+4*v+.8), g=Math.cos(u-3*v+2.6)
    const ripple=.75+.25*Math.cos(u+2*v)
    const nx=(.087*a+.076*b+.081*c+.058*d+.092*e+.068*f+.037*g)*ripple
    const nz=(.070*a-.080*b+.057*c+.095*d-.063*e+.062*f-.059*g)*ripple
    map.pixels.data.set([128+nx*127,128+nz*127,255,255],4*(y*size+x))
  }
  map.ctx.putImageData(map.pixels,0,0);map.texture.anisotropy=maxAnisotropy;map.texture.needsUpdate=true
  return map.texture
}

export function waterSurface(sun:T.Vector3,air:T.Color,maxAnisotropy=8) {
  const waves=waveNormal(maxAnisotropy)
  const mat=new T.ShaderMaterial({
    uniforms:{time:{value:0},sun:{value:sun},air:{value:air},waves:{value:waves}},
    vertexShader:`varying vec3 p; void main(){vec4 w=modelMatrix*vec4(position,1.);p=w.xyz;gl_Position=projectionMatrix*viewMatrix*w;}`,
    fragmentShader:`varying vec3 p; uniform float time;uniform vec3 sun;uniform vec3 air;uniform sampler2D waves;
    void main(){
      vec3 v=normalize(cameraPosition-p);
      vec2 uv=p.xz*.038;
      vec2 a=texture2D(waves,uv + vec2(time*.028,-time*.038)).rg-.5;
      vec2 b=texture2D(waves,mat2(.81,.59,-.59,.81)*uv*2.33 + vec2(-time*.044,time*.031)).rg-.5;
      vec3 n=normalize(vec3((a.x+b.x*.48)*.96,1.,(a.y+b.y*.48)*.96));
      vec3 r=reflect(-v,n);float facing=max(dot(v,n),0.);
      float fresnel=.021+.979*pow(max(1.0-facing,1e-4),4.4);
      vec3 sky=mix(vec3(.47,.60,.64),vec3(.14,.32,.48),clamp(r.y*1.8,0.,1.));
      float alignment=max(0.,dot(r,sun));
      float axial=max(0.,dot(normalize(vec3(r.x,0.,r.z)),normalize(vec3(sun.x,0.,sun.z))));
      float broad=pow(max(axial,1e-4),89.0)*pow(max(1.0-abs(r.y-sun.y),1e-4),3.0);
      float flash=pow(max(alignment,1e-4),205.0)*9.6 + pow(max(alignment,1e-4),49.0)*.9 + broad*.31;
      vec3 c=mix(vec3(.025,.115,.135)+vec3(.012,.034,.031)*(a.x+1.), sky,fresnel*.62+.11);
      c+=flash*vec3(1.,.79,.48);
      float dist=length(cameraPosition-p); c=mix(c,air,1.-exp(-dist*.00042));
      gl_FragColor=vec4(c,1.);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`
  })
  // Named separately so the engine also disposes the texture found in shader uniforms.
  const mesh=new T.Mesh(new T.PlaneGeometry(9000,9000),mat)
  mesh.rotation.x=-Math.PI/2;mesh.position.y=-1.35
  return {mesh,time:mat.uniforms.time,waves}
}

export type PlanarWaterPalette = {
  name?: string
  shallow: readonly [number, number, number]
  deep: readonly [number, number, number]
  pebble: readonly [number, number, number]
  foamStrength?: number
  rippleAmp?: number
}

type ShoreSample = { x: number; z: number; nx: number; nz: number; beachDist: number }

type ShoreSegment = {
  ax: number; az: number; bx: number; bz: number
  dx: number; dz: number; len2: number; len: number
  enx: number; enz: number; wing: boolean
}

type ShoreBvhNode = {
  x0: number; z0: number; x1: number; z1: number
  leaf?: number[]
  left?: ShoreBvhNode
  right?: ShoreBvhNode
}

function buildSingleLayerWaterGeometry(
  lakeY: number,
  shoreSamples: readonly ShoreSample[],
  closedCenter?: readonly [number, number]
): T.BufferGeometry {
  const isClosed = Boolean(closedCenter)
  const rawPts = shoreSamples.map(s => ({
    x: s.x + s.nx * s.beachDist,
    z: s.z + s.nz * s.beachDist,
    nx: s.nx,
    nz: s.nz,
    wing: false
  }))

  // Detect overall handedness between polyline progression and caller's water normal (nx, nz)
  // (+1 for standard right-hand scenes; -1 if a caller supplies samples running the opposite way).
  let handednessSum = 0
  for (let i = 1; i < rawPts.length; i++) {
    const prev = rawPts[i - 1], curr = rawPts[i]
    const dx = curr.x - prev.x, dz = curr.z - prev.z
    const d = Math.hypot(dx, dz)
    if (d < 1e-3) continue
    const avgNx = (prev.nx + curr.nx) * .5, avgNz = (prev.nz + curr.nz) * .5
    handednessSum += (-dz / d) * avgNx + (dx / d) * avgNz
  }
  const normalSign = handednessSum < 0 ? -1 : 1

  // Remove degenerate / backtracking shoreline knots caused by tight inner bends so the
  // shoreline curve stays simple, forward-moving, and free of local offset loops.
  const pts: typeof rawPts = []
  for (let i = 0; i < rawPts.length; i++) {
    const p = rawPts[i]
    if (pts.length > 0) {
      const prev = pts[pts.length - 1]
      const dx = p.x - prev.x, dz = p.z - prev.z
      const d = Math.hypot(dx, dz)
      if (d < 1.5) continue
      const segNx = normalSign * (-dz / d), segNz = normalSign * (dx / d)
      const avgNx = (prev.nx + p.nx) * .5, avgNz = (prev.nz + p.nz) * .5
      if (segNx * avgNx + segNz * avgNz < -.25) continue
    }
    pts.push(p)
  }

  let shoreMinX = Infinity, shoreMaxX = -Infinity, shoreMinZ = Infinity, shoreMaxZ = -Infinity
  for (const p of pts) {
    if (p.x < shoreMinX) shoreMinX = p.x
    if (p.x > shoreMaxX) shoreMaxX = p.x
    if (p.z < shoreMinZ) shoreMinZ = p.z
    if (p.z > shoreMaxZ) shoreMaxZ = p.z
  }

  const shoreExtent = Math.max(shoreMaxX - shoreMinX, shoreMaxZ - shoreMinZ)
  const pad = isClosed ? 400 : shoreExtent < 500 ? 450 : 18500
  const wingLen = pad + 12000

  // For open coastlines, extend straight wings from both shoreline ends so signed distance
  // cleanly partitions the entire water domain into land (< 0) vs water (>= 0).
  const poly: typeof rawPts = []
  if (!isClosed && pts.length >= 2) {
    const p0 = pts[0], pn = pts[pts.length - 1]
    // Forward tangent matching normalSign: when normalSign * (-tz, tx) = (nx, nz), tangent = normalSign * (nz, -nx).
    const t0x = normalSign * p0.nz, t0z = -normalSign * p0.nx
    const tnx = normalSign * pn.nz, tnz = -normalSign * pn.nx
    poly.push({ x: p0.x - t0x * wingLen, z: p0.z - t0z * wingLen, nx: p0.nx, nz: p0.nz, wing: true })
    for (const p of pts) poly.push(p)
    poly.push({ x: pn.x + tnx * wingLen, z: pn.z + tnz * wingLen, nx: pn.nx, nz: pn.nz, wing: true })
  } else {
    for (const p of pts) poly.push(p)
  }

  const segCount = isClosed ? poly.length : Math.max(0, poly.length - 1)
  if (segCount === 0) {
    const empty = new T.BufferGeometry()
      .setAttribute('position', new T.Float32BufferAttribute([], 3))
      .setAttribute('aWaterDepth', new T.Float32BufferAttribute([], 1))
    empty.setIndex([])
    return empty
  }
  const segs: ShoreSegment[] = []
  for (let i = 0; i < segCount; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length]
    const dx = b.x - a.x, dz = b.z - a.z
    const len2 = dx * dx + dz * dz, len = Math.sqrt(len2) || 1
    segs.push({
      ax: a.x, az: a.z, bx: b.x, bz: b.z,
      dx, dz, len2, len,
      enx: normalSign * (-dz / len), enz: normalSign * (dx / len),
      wing: a.wing || b.wing
    })
  }

  // Angle-weighted vertex pseudonormals for exact nearest-feature signed distance on open coastlines.
  const vNorms: [number, number][] = poly.map((_, i) => {
    const sPrev = isClosed ? segs[(i - 1 + segCount) % segCount] : (i > 0 ? segs[i - 1] : undefined)
    const sNext = isClosed ? segs[i % segCount] : (i < segCount ? segs[i] : undefined)
    const nx = (sPrev ? sPrev.enx : 0) + (sNext ? sNext.enx : 0)
    const nz = (sPrev ? sPrev.enz : 0) + (sNext ? sNext.enz : 0)
    const l = Math.hypot(nx, nz) || 1
    return [nx / l, nz / l]
  })

  function buildBvh(indices: number[]): ShoreBvhNode {
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity
    for (const idx of indices) {
      const s = segs[idx]
      if (s.ax < x0) x0 = s.ax
      if (s.bx < x0) x0 = s.bx
      if (s.ax > x1) x1 = s.ax
      if (s.bx > x1) x1 = s.bx
      if (s.az < z0) z0 = s.az
      if (s.bz < z0) z0 = s.bz
      if (s.az > z1) z1 = s.az
      if (s.bz > z1) z1 = s.bz
    }
    if (indices.length <= 6) return { x0, z0, x1, z1, leaf: indices }
    const splitX = (x1 - x0) >= (z1 - z0)
    indices.sort((a, b) => {
      const sa = segs[a], sb = segs[b]
      return splitX ? ((sa.ax + sa.bx) - (sb.ax + sb.bx)) : ((sa.az + sa.bz) - (sb.az + sb.bz))
    })
    const mid = indices.length >> 1
    return { x0, z0, x1, z1, left: buildBvh(indices.slice(0, mid)), right: buildBvh(indices.slice(mid)) }
  }

  const allIndices = segs.map((_, i) => i)
  const realIndices = segs.map((s, i) => s.wing ? -1 : i).filter(i => i >= 0)
  const bvhAll = buildBvh(allIndices)
  const bvhReal = realIndices.length > 0 ? buildBvh(realIndices) : bvhAll

  const pointToBoxDist2 = (px: number, pz: number, n: ShoreBvhNode) => {
    const dx = px < n.x0 ? n.x0 - px : px > n.x1 ? px - n.x1 : 0
    const dz = pz < n.z0 ? n.z0 - pz : pz > n.z1 ? pz - n.z1 : 0
    return dx * dx + dz * dz
  }

  const queryBvh = (root: ShoreBvhNode, px: number, pz: number) => {
    let bestD2 = Infinity, bestIdx = 0, bestT = 0
    const stack: ShoreBvhNode[] = [root]
    while (stack.length) {
      const node = stack.pop()!
      if (pointToBoxDist2(px, pz, node) >= bestD2) continue
      if (node.leaf) {
        for (const idx of node.leaf) {
          const s = segs[idx]
          const t = s.len2 > 0 ? Math.max(0, Math.min(1, ((px - s.ax) * s.dx + (pz - s.az) * s.dz) / s.len2)) : 0
          const dx = px - (s.ax + t * s.dx), dz = pz - (s.az + t * s.dz)
          const d2 = dx * dx + dz * dz
          if (d2 < bestD2) { bestD2 = d2; bestIdx = idx; bestT = t }
        }
      } else {
        const dl = pointToBoxDist2(px, pz, node.left!)
        const dr = pointToBoxDist2(px, pz, node.right!)
        if (dl < dr) {
          if (dr < bestD2) stack.push(node.right!)
          if (dl < bestD2) stack.push(node.left!)
        } else {
          if (dl < bestD2) stack.push(node.left!)
          if (dr < bestD2) stack.push(node.right!)
        }
      }
    }
    return { dist: Math.sqrt(bestD2), idx: bestIdx, t: bestT }
  }

  // Bucket closed-polygon segments by Z bands so point-in-polygon ray casting is O(1) instead of O(N).
  const polyBandCount = 64
  const polyMinZ = shoreMinZ - 1, polySpanZ = Math.max(1, shoreMaxZ - shoreMinZ + 2)
  const polyBands: number[][] = isClosed ? Array.from({ length: polyBandCount }, () => []) : []
  if (isClosed) {
    for (let i = 0; i < segCount; i++) {
      const s = segs[i]
      const b0 = Math.max(0, Math.min(polyBandCount - 1, Math.floor((Math.min(s.az, s.bz) - polyMinZ) / polySpanZ * polyBandCount)))
      const b1 = Math.max(0, Math.min(polyBandCount - 1, Math.floor((Math.max(s.az, s.bz) - polyMinZ) / polySpanZ * polyBandCount)))
      for (let b = b0; b <= b1; b++) polyBands[b].push(i)
    }
  }

  const pointInClosedPoly = (px: number, pz: number) => {
    if (pz < polyMinZ || pz > polyMinZ + polySpanZ) return false
    const band = polyBands[Math.max(0, Math.min(polyBandCount - 1, Math.floor((pz - polyMinZ) / polySpanZ * polyBandCount)))]
    let inside = false
    for (let k = 0; k < band.length; k++) {
      const s = segs[band[k]]
      if (((s.az > pz) !== (s.bz > pz)) && (px < (s.bx - s.ax) * (pz - s.az) / (s.bz - s.az) + s.ax)) {
        inside = !inside
      }
    }
    return inside
  }

  const signedShoreQuery = (px: number, pz: number) => {
    const q = queryBvh(bvhAll, px, pz)
    const s = segs[q.idx]
    if (isClosed) {
      return { sd: pointInClosedPoly(px, pz) ? q.dist : -q.dist, wing: false }
    }
    const [nx, nz] = q.t <= 1e-6 ? vNorms[q.idx] : q.t >= 1 - 1e-6 ? vNorms[q.idx + 1] : [s.enx, s.enz]
    const qx = s.ax + q.t * s.dx, qz = s.az + q.t * s.dz
    return { sd: ((px - qx) * nx + (pz - qz) * nz) >= 0 ? q.dist : -q.dist, wing: s.wing }
  }
  const signedShoreDist = (px: number, pz: number) => signedShoreQuery(px, pz).sd

  // Signed physical water depth: allowed to go negative on land (sd < -1.8 m) so linear
  // triangle interpolation + fragment `alpha < 0.01 discard` traces the exact curved shore lip!
  const depthFromSigned = (sd: number) => {
    if (sd <= 2.8) return (sd + 1.8) / 4.6 * .55
    if (sd <= 10.5) return .55 + (sd - 2.8) / 7.7 * 1.85
    if (sd <= 32.0) return 2.4 + (sd - 10.5) / 21.5 * 5.6
    if (sd <= 180.0) return 8.0 + (sd - 32.0) / 148.0 * 16.0
    return Math.min(60.0, 24.0 + (sd - 180.0) / 4000.0 * 36.0)
  }

  let domMinX = shoreMinX, domMaxX = shoreMaxX, domMinZ = shoreMinZ, domMaxZ = shoreMaxZ
  if (closedCenter) {
    domMinX = Math.min(domMinX, closedCenter[0]); domMaxX = Math.max(domMaxX, closedCenter[0])
    domMinZ = Math.min(domMinZ, closedCenter[1]); domMaxZ = Math.max(domMaxZ, closedCenter[1])
  }
  domMinX -= pad; domMaxX += pad; domMinZ -= pad; domMaxZ += pad

  const minLeaf = isClosed ? 24 : 8
  const maxLeaf = shoreExtent < 500 ? 128 : 2048
  const rootSpan = Math.max(domMaxX - domMinX, domMaxZ - domMinZ)
  let rootSize = minLeaf, maxDepth = 0
  while (rootSize < rootSpan) { rootSize *= 2; maxDepth += 1 }
  const originX = (domMinX + domMaxX) * .5 - rootSize * .5
  const originZ = (domMinZ + domMaxZ) * .5 - rootSize * .5

  // 1) Adaptive quadtree subdivision stored by (level, ix, iz) so we can run a 2:1 balance pass.
  type LeafNode = { level: number; ix: number; iz: number; x: number; z: number; s: number }
  const leafByKey = new Map<string, LeafNode>()
  const keyOf = (level: number, ix: number, iz: number) => `${level}/${ix}/${iz}`

  function subdivide(level: number, ix: number, iz: number, x: number, z: number, s: number) {
    if (x + s < domMinX || x > domMaxX || z + s < domMinZ || z > domMaxZ) return
    const cx = x + s * .5, cz = z + s * .5
    const halfDiag = s * Math.SQRT1_2
    const { sd, wing } = signedShoreQuery(cx, cz)
    // Entire subtree sits strictly on land well behind the -1.8 m feathered shoreline lip.
    if (sd < -(halfDiag + 2.2)) return
    const absD = Math.abs(sd)
    let shouldSplit = s > maxLeaf
    if (!shouldSplit && s > minLeaf) {
      if (!wing) {
        shouldSplit = absD < s * 1.25 + 6
      } else if (s > 512) {
        shouldSplit = absD < s * 1.25
      } else if (cx + s * 2 >= shoreMinX && cx - s * 2 <= shoreMaxX && cz + s * 2 >= shoreMinZ && cz - s * 2 <= shoreMaxZ) {
        shouldSplit = queryBvh(bvhReal, cx, cz).dist < s * 1.25 + 6
      }
    }
    if (shouldSplit) {
      const h = s * .5, nl = level + 1, nx = ix * 2, nz = iz * 2
      subdivide(nl, nx, nz, x, z, h)
      subdivide(nl, nx + 1, nz, x + h, z, h)
      subdivide(nl, nx, nz + 1, x, z + h, h)
      subdivide(nl, nx + 1, nz + 1, x + h, z + h, h)
    } else {
      leafByKey.set(keyOf(level, ix, iz), { level, ix, iz, x, z, s })
    }
  }
  subdivide(0, 0, 0, originX, originZ, rootSize)

  // 2) Bottom-up 2:1 balance pass: guarantees adjacent leaves differ by at most 1 subdivision
  // level so single-midpoint fan triangulation is 100% watertight with zero T-junctions.
  const buckets: LeafNode[][] = Array.from({ length: maxDepth + 1 }, () => [])
  for (const lf of leafByKey.values()) buckets[lf.level].push(lf)
  const splitLeaf = (target: LeafNode) => {
    const k = keyOf(target.level, target.ix, target.iz)
    if (!leafByKey.delete(k)) return
    const h = target.s * .5, nl = target.level + 1, nx = target.ix * 2, nz = target.iz * 2
    const children: LeafNode[] = [
      { level: nl, ix: nx, iz: nz, x: target.x, z: target.z, s: h },
      { level: nl, ix: nx + 1, iz: nz, x: target.x + h, z: target.z, s: h },
      { level: nl, ix: nx, iz: nz + 1, x: target.x, z: target.z + h, s: h },
      { level: nl, ix: nx + 1, iz: nz + 1, x: target.x + h, z: target.z + h, s: h }
    ]
    for (const ch of children) {
      const chCx = ch.x + h * .5, chCz = ch.z + h * .5
      if (signedShoreDist(chCx, chCz) < -(h * Math.SQRT1_2 + 2.2)) continue
      leafByKey.set(keyOf(ch.level, ch.ix, ch.iz), ch)
      buckets[nl].push(ch)
    }
  }
  for (let lv = maxDepth; lv >= 2; lv--) {
    for (const lf of buckets[lv]) {
      if (!leafByKey.has(keyOf(lf.level, lf.ix, lf.iz))) continue
      for (const [dx, dz] of [[-1, 0], [1, 0], [0, -1], [0, 1]] as const) {
        const nix = lf.ix + dx, niz = lf.iz + dz
        if (nix < 0 || niz < 0 || nix >= (1 << lv) || niz >= (1 << lv)) continue
        for (let ancLv = lv - 2; ancLv >= 0; ancLv--) {
          const shift = lv - ancLv
          const anc = leafByKey.get(keyOf(ancLv, nix >> shift, niz >> shift))
          if (anc) { splitLeaf(anc); break }
        }
      }
    }
  }

  // 3) Emit deduplicated vertices and watertight +Y-facing CCW triangles (zero overlap, zero back-faces).
  const vMap = new Map<string, number>()
  const p: number[] = [], depths: number[] = [], sdCache: number[] = []
  const invUnit = 2 / minLeaf
  const vKey = (vx: number, vz: number) => `${Math.round((vx - originX) * invUnit)},${Math.round((vz - originZ) * invUnit)}`
  const getVert = (vx: number, vz: number) => {
    const k = vKey(vx, vz)
    const existing = vMap.get(k)
    if (existing !== undefined) return existing
    const sd = signedShoreDist(vx, vz)
    const idx = p.length / 3
    p.push(vx, lakeY, vz)
    depths.push(depthFromSigned(sd))
    sdCache.push(sd)
    vMap.set(k, idx)
    return idx
  }

  const activeLeaves: { x: number; z: number; s: number; i00: number; i10: number; i11: number; i01: number }[] = []
  for (const lf of leafByKey.values()) {
    const i00 = getVert(lf.x, lf.z)
    const i10 = getVert(lf.x + lf.s, lf.z)
    const i11 = getVert(lf.x + lf.s, lf.z + lf.s)
    const i01 = getVert(lf.x, lf.z + lf.s)
    if (sdCache[i00] <= -1.8 && sdCache[i10] <= -1.8 && sdCache[i11] <= -1.8 && sdCache[i01] <= -1.8) {
      continue
    }
    activeLeaves.push({ x: lf.x, z: lf.z, s: lf.s, i00, i10, i11, i01 })
  }

  const ix: number[] = []
  for (const lf of activeLeaves) {
    const { x, z, s, i00, i10, i11, i01 } = lf
    const h = s * .5
    const mN = vMap.get(vKey(x + h, z))
    const mE = vMap.get(vKey(x + s, z + h))
    const mS = vMap.get(vKey(x + h, z + s))
    const mW = vMap.get(vKey(x, z + h))
    if (mN === undefined && mE === undefined && mS === undefined && mW === undefined) {
      ix.push(i00, i01, i11, i00, i11, i10)
    } else {
      const center = getVert(x + h, z + h)
      const ring = [i00]
      if (mW !== undefined) ring.push(mW)
      ring.push(i01)
      if (mS !== undefined) ring.push(mS)
      ring.push(i11)
      if (mE !== undefined) ring.push(mE)
      ring.push(i10)
      if (mN !== undefined) ring.push(mN)
      for (let k = 0; k < ring.length; k++) {
        ix.push(center, ring[k], ring[(k + 1) % ring.length])
      }
    }
  }

  const geo = new T.BufferGeometry()
    .setAttribute('position', new T.Float32BufferAttribute(p, 3))
    .setAttribute('aWaterDepth', new T.Float32BufferAttribute(depths, 1))
  geo.setIndex(ix)
  geo.computeVertexNormals()
  return geo
}

/** Luminous planar-reflection water surface with LIVE mirror reflection,
 *  Beer-Lambert shallow-to-deep depth absorption, alpha-feathered shoreline & lapping foam.
 *  Uses a 2:1 balanced watertight single-layer quadtree so coplanar self-overlap & back-faces are strictly 0. */
export function sayramWaterSurface(
  sun:T.Vector3,
  air:T.Color,
  lakeY:number,
  shoreSamples:readonly { x:number; z:number; nx:number; nz:number; beachDist:number }[],
  sharedTime:{value:number},
  palette?: PlanarWaterPalette,
  closedCenter?: readonly [number, number],
  maxAnisotropy=8
) {
  const shallowCol = palette?.shallow ?? [0.020, 0.315, 0.445]
  const deepCol = palette?.deep ?? [0.006, 0.078, 0.268]
  const pebbleCol = palette?.pebble ?? [0.68, 0.72, 0.64]
  const foamStrength = palette?.foamStrength ?? 0.58
  const rippleAmp = palette?.rippleAmp ?? 0.72
  const waves=waveNormal(maxAnisotropy)
  // Lazily allocated on the first renderReflection() call: when the host skips planar reflections
  // (mobile disableWaterReflection=true) the 512x288 target is never created (zero VRAM).
  let reflTarget:T.WebGLRenderTarget|null=null
  const ensureReflTarget=():T.WebGLRenderTarget=>{
    if(!reflTarget){
      reflTarget=new T.WebGLRenderTarget(512, 288, {
        minFilter:T.LinearFilter,
        magFilter:T.LinearFilter,
        depthBuffer:true
      })
      if(waterMaterial)waterMaterial.uniforms.uReflection.value=reflTarget.texture
    }
    return reflTarget
  }
  let waterMaterial:T.ShaderMaterial|null=null
  const reflCamera=new T.PerspectiveCamera()
  const clipPlane=new T.Plane(new T.Vector3(0, 1, 0), -lakeY + .18)
  const mainLook=new T.Vector3()
  const mirrorLook=new T.Vector3()

  // Single-layer 2:1 balanced watertight planar water mesh (1 Draw Call, 0% overlap, 0 back-faces).
  const geo = buildSingleLayerWaterGeometry(lakeY, shoreSamples, closedCenter)

  const mat=new T.ShaderMaterial({
    uniforms:{
      time:sharedTime,
      sun:{value:sun},
      air:{value:air},
      waves:{value:waves},
      uReflection:{value:null},
      uHasReflection:{value:0},
      uShallow:{value:new T.Vector3(shallowCol[0], shallowCol[1], shallowCol[2])},
      uDeep:{value:new T.Vector3(deepCol[0], deepCol[1], deepCol[2])},
      uPebble:{value:new T.Vector3(pebbleCol[0], pebbleCol[1], pebbleCol[2])},
      uFoamStrength:{value:foamStrength},
      uRippleAmp:{value:rippleAmp}
    },
    vertexShader:`
      attribute float aWaterDepth;
      varying vec3 p;
      varying vec4 vClipPos;
      varying float vDepth;
      void main(){
        vDepth=aWaterDepth;
        vec4 w=modelMatrix*vec4(position,1.);
        p=w.xyz;
        vClipPos=projectionMatrix*viewMatrix*w;
        gl_Position=vClipPos;
      }
    `,
    fragmentShader:`
      varying vec3 p;
      varying vec4 vClipPos;
      varying float vDepth;
      uniform float time;
      uniform vec3 sun, air, uShallow, uDeep, uPebble;
      uniform sampler2D waves, uReflection;
      uniform float uHasReflection, uFoamStrength, uRippleAmp;
      ${shaderNoise}
      void main(){
        // Smooth alpha feathering at shore edge (0..0.32m); discard invisible landward lip fragments
        // before shading so feathered water edges never pollute depth or leak inland!
        float alpha=smoothstep(0., .32, vDepth);
        if (alpha < 0.01) discard;
        float depth=max(vDepth, 0.0);

        vec3 v=normalize(cameraPosition-p);
        float dist=length(cameraPosition-p);
        vec2 uv=p.xz*.024;
        vec2 a=texture2D(waves,uv + vec2(time*.022,-time*.028)).rg-.5;
        vec2 b=texture2D(waves,mat2(.81,.59,-.59,.81)*uv*2.17 + vec2(-time*.034,time*.025)).rg-.5;
        float rippleFade=1.-smoothstep(180.,1650.,dist)*.82;
        vec3 n=normalize(vec3((a.x+b.x*.46)*uRippleAmp*rippleFade,1.,(a.y+b.y*.46)*uRippleAmp*rippleFade));
        vec3 r=reflect(-v,n);
        float facing=max(dot(v,n),0.);
        float fresnel=.025+.975*pow(max(1.0-facing,1e-4),4.2);

        // Live planar mirror reflection of peaks, islands, clouds & shoreline!
        vec2 screenUv=(vClipPos.xy / max(.001, vClipPos.w))*.5 + .5;
        vec2 reflUv=vec2(screenUv.x, 1.-screenUv.y) + n.xz*(.034*rippleFade + .006);
        reflUv=clamp(reflUv, vec2(.004), vec2(.996));
        vec3 fallbackSky=mix(vec3(.32,.60,.86),vec3(.08,.30,.68),clamp(r.y*1.6,0.,1.));
        vec3 reflCol=mix(fallbackSky, texture2D(uReflection, reflUv).rgb, uHasReflection);

        // Beer-Lambert exponential light absorption across water depth
        vec3 absorb=exp(-vec3(.52,.15,.055)*depth);
        vec3 bodyCol=mix(uDeep, uShallow, smoothstep(14., .4, depth));
        vec3 waterCol=mix(bodyCol, uPebble*vec3(.52,.78,.80), absorb.g*.48*smoothstep(2.8, .1, depth));

        // Drifting cloud shadows across the open water
        vec2 cp=p.xz*.00062+vec2(time*.0045,time*.0022);
        float cloud=mix(.82,1.04,smoothstep(.34,.68,csFbm(cp)*.62+csNoise(cp*2.3+vec2(3.7,1.9))*.38));
        waterCol*=cloud;

        // Combine transmitted water volume + crisp mirror reflection
        float reflWeight=clamp(fresnel*.68 + .14*smoothstep(1.2, 6., depth), .06, .84);
        vec3 c=mix(waterCol, reflCol, reflWeight);

        // Delicate animated shoreline lapping foam right along water depth 0.05..0.58 m
        float waveLap=sin(depth*14. - time*2.1 + csNoise(p.xz*.22)*4.5)*.5 + .5;
        float foamBand=(1.-smoothstep(.04,.64,depth))*smoothstep(.01,.08,depth);
        float foam=foamBand*smoothstep(.40,.84,waveLap + csNoise(p.xz*.85)*.35)*uFoamStrength;
        c=mix(c, vec3(.90,.95,.98), foam);

        // Sun sparkle glints
        float alignment=max(0.,dot(r,sun));
        float axial=max(0.,dot(normalize(vec3(r.x,0.,r.z)),normalize(vec3(sun.x,0.,sun.z))));
        float broad=pow(max(axial,1e-4),85.0)*pow(max(1.0-abs(r.y-sun.y),1e-4),3.0);
        float flash=(pow(max(alignment,1e-4),180.0)*7.0 + pow(max(alignment,1e-4),42.0)*.68 + broad*.24)*(.35+.65*rippleFade)*cloud;
        c+=flash*vec3(1.,.93,.76);

        // Subtle plateau aerial haze
        c=mix(c,air,1.-exp(-dist*.00013));
        gl_FragColor=vec4(c, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    transparent:true,
    depthWrite:false
  })

  waterMaterial=mat
  const mesh=new T.Mesh(geo, mat)
  mesh.name=palette?.name ?? 'Sayram Lake sapphire water'
  mesh.renderOrder=2

  const renderReflection=(renderer:T.WebGLRenderer, scene:T.Scene, mainCamera:T.PerspectiveCamera, hideObjects:readonly (T.Object3D | undefined)[])=>{
    if (mainCamera.position.y <= lakeY + .25) return
    reflCamera.fov=mainCamera.fov
    reflCamera.aspect=mainCamera.aspect
    reflCamera.near=mainCamera.near
    reflCamera.far=mainCamera.far
    reflCamera.updateProjectionMatrix()

    // Mirror camera cleanly across y = lakeY looking upward at the sky & snow-capped mountains
    reflCamera.position.set(mainCamera.position.x, 2 * lakeY - mainCamera.position.y, mainCamera.position.z)
    mainCamera.getWorldDirection(mainLook).add(mainCamera.position)
    mirrorLook.set(mainLook.x, 2 * lakeY - mainLook.y, mainLook.z)
    reflCamera.up.set(0, 1, 0)
    reflCamera.lookAt(mirrorLook)
    reflCamera.updateMatrixWorld()

    const prevTarget=renderer.getRenderTarget()
    const prevShadows=renderer.shadowMap.enabled
    const prevClipping=renderer.clippingPlanes
    const hidden:[T.Object3D, boolean][]=[[mesh, mesh.visible]]
    mesh.visible=false
    for (const obj of hideObjects) {
      if (obj) { hidden.push([obj, obj.visible]); obj.visible=false }
    }
    renderer.shadowMap.enabled=false
    renderer.clippingPlanes=[clipPlane]
    renderer.setRenderTarget(ensureReflTarget())
    renderer.clear()
    renderer.render(scene, reflCamera)
    renderer.setRenderTarget(prevTarget)
    renderer.clippingPlanes=prevClipping
    renderer.shadowMap.enabled=prevShadows
    for (const [obj, vis] of hidden) obj.visible=vis
    mat.uniforms.uHasReflection.value=1
  }

  const dispose=()=>{
    waves.dispose()
    reflTarget?.dispose()
  }

  return { mesh, time:sharedTime, waves, renderReflection, dispose }
}
