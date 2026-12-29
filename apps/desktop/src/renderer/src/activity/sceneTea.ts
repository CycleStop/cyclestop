import * as T from 'three'
import { noise, random, shaderNoise, smooth, type PbrMaps, type SurfaceQuality } from './sceneSurfaces'

export type TeaPoint = { x: number; z: number; s: number; nx: number; nz: number }
export type TeaRow = { points: TeaPoint[]; tuft: false | -1 | 1 }
export const teaHalfWidth = .745
export const teaMaxRadius = teaHalfWidth + .02
// Match the physical rows and their cards to the same depth-faded terrain handoff.
const teaDistanceFade=`
  float fadeDist=length(vViewPosition)+(csNoise(csTeaWorld.xz*.037)-.5)*58.;
  float teaFade=smoothstep(95.,215.,fadeDist);
  diffuseColor.a*=1.-teaFade;
`
type Height = (x: number, z: number) => number | undefined
type Foliage = { x: number; y: number; z: number; height: number; width: number; angle: number; tint: number }

export function crossedLeaves(quads: number) {
  const positions: number[] = [], normals: number[] = [], uv: number[] = [], indices: number[] = []
  const n = new T.Vector3()
  for (let i = 0; i < quads; i++) {
    const a = i * Math.PI / quads, c = Math.cos(a), s = Math.sin(a), k = i * 4
    for (const [u, y] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
      const x = (u - .5) * c - y * .14 * s, z = (u - .5) * s + y * .14 * c
      positions.push(x, y, z)
      n.set(x, y - .2, z).normalize(); normals.push(n.x, n.y, n.z); uv.push(u, y)
    }
    indices.push(k, k + 1, k + 2, k, k + 2, k + 3)
  }
  return new T.BufferGeometry().setIndex(indices)
    .setAttribute('position', new T.Float32BufferAttribute(positions, 3))
    .setAttribute('normal', new T.Float32BufferAttribute(normals, 3))
    .setAttribute('uv', new T.Float32BufferAttribute(uv, 2))
}

// Three's implicit scene environment uses scene.environmentIntensity instead
// of the material value. Override only the PBR IBL functions for these plants.
export function useLocalEnvironment(shader:Parameters<T.Material['onBeforeCompile']>[0], material:T.MeshStandardMaterial) {
  shader.uniforms.csLocalEnvironment={value:material.envMapIntensity}
  shader.fragmentShader=shader.fragmentShader.replace('#include <envmap_physical_pars_fragment>',`
    uniform float csLocalEnvironment;
    #define envMapIntensity csLocalEnvironment
    #include <envmap_physical_pars_fragment>
    #undef envMapIntensity
  `)
}

// 竹竿、棕榈和常规树干未必使用同一张贴图。显式保留原材质的环境光强度选择。
export const localPlantLighting = new WeakSet<T.MeshStandardMaterial>()
export function bindPlantLighting(material: T.MeshStandardMaterial) {
  localPlantLighting.add(material)
  material.onBeforeCompile = shader => useLocalEnvironment(shader, material)
}

export type FoliageMaterialResult = T.MeshStandardMaterial | T.MeshLambertMaterial

function resolveFoliageQuality(
  explicitQuality: SurfaceQuality | undefined,
  ...textures: (T.Texture | undefined)[]
): SurfaceQuality {
  if (explicitQuality) return explicitQuality
  for (const tex of textures) {
    const q = tex?.userData?.surfaceQuality as SurfaceQuality | undefined
    if (q) return q
  }
  return 'standard'
}

export const isFoliage = new WeakSet<T.Material>()

export function foliageMaterial(
  map:T.Texture,
  {specularIntensity,...options}:T.MeshPhysicalMaterialParameters = {},
  quality?: SurfaceQuality
): FoliageMaterialResult {
  const effectiveQuality = resolveFoliageQuality(quality, map)
  if (effectiveQuality === 'low') {
    const {
      roughness: _roughness,
      metalness: _metalness,
      envMapIntensity: _envMapIntensity,
      alphaHash: _alphaHash,
      ...lambertOptions
    } = options
    const mat = new T.MeshLambertMaterial({
      map,
      alphaTest: .5,
      transparent: false,
      alphaHash: false,
      side: T.DoubleSide,
      color: new T.Color().setRGB(.76, .90, .58),
      ...lambertOptions
    })
    mat.alphaHash = false
    isFoliage.add(mat)
    mat.customProgramCacheKey = () => 'foliage-lambert-low'
    mat.onBeforeCompile = shader => {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <normal_fragment_begin>',
        '#include <normal_fragment_begin>\nnormal *= faceDirection;\nnonPerturbedNormal = normal;'
      )
    }
    return mat
  }
  const params={map,alphaTest:.5,transparent:false,side:T.DoubleSide,
    roughness:.84,metalness:0,envMapIntensity:.22,color:new T.Color().setRGB(.76,.90,.58),...options}
  const mat=specularIntensity===undefined ? new T.MeshStandardMaterial(params)
    : new T.MeshPhysicalMaterial({...params,specularIntensity})
  isFoliage.add(mat)
  // Vertex normals represent a volume, not a plane. Undo the DoubleSide
  // sign flip so both faces use the same outward-facing radial normal.
  mat.onBeforeCompile=shader=>{
    useLocalEnvironment(shader,mat)
    shader.fragmentShader=shader.fragmentShader.replace('#include <normal_fragment_begin>',
      '#include <normal_fragment_begin>\nnormal *= faceDirection;\nnonPerturbedNormal = normal;')
  }
  return mat
}

export function foliageBatch(
  scene:T.Scene,
  name:string,
  sites:Foliage[],
  map:T.Texture,
  tuft=false,
  quality?: SurfaceQuality
) {
  if(!sites.length)return
  const effectiveQuality = resolveFoliageQuality(quality, map)
  const isLow = effectiveQuality === 'low'
  // The radial normals can face away from both the sky and the sun at
  // grazing angles. A mapped warm fill keeps those tips from going black.
  const mat=foliageMaterial(map,tuft?{
    alphaHash:!isLow,envMapIntensity:.22,color:new T.Color().setRGB(1.05,1.15,.68),specularIntensity:isLow?undefined:.24,
    emissiveMap:map,emissive:new T.Color().setRGB(.9,1,.46),emissiveIntensity:.55
  }:{},effectiveQuality)
  if(tuft && !isLow){
    const compile=mat.onBeforeCompile
    mat.onBeforeCompile=function(shader,renderer){
      compile.call(this,shader,renderer)
      const varying='varying vec3 csTeaWorld;\n'
      shader.vertexShader=varying+shader.vertexShader.replace('#include <project_vertex>',`
        csTeaWorld=(modelMatrix*instanceMatrix*vec4(transformed,1.)).xyz;
        #include <project_vertex>
      `)
      shader.fragmentShader=varying+shaderNoise+shader.fragmentShader.replace('#include <alphahash_fragment>',
        teaDistanceFade+'#include <alphahash_fragment>')
    }
  }
  const mesh=new T.InstancedMesh(crossedLeaves(tuft?2:4),mat,sites.length)
  const dummy=new T.Object3D(), c=new T.Color()
  sites.forEach((p,i)=>{
    dummy.position.set(p.x,p.y,p.z);dummy.rotation.y=p.angle
    dummy.scale.set(p.width,p.height,p.width);dummy.updateMatrix()
    mesh.setMatrixAt(i,dummy.matrix)
    const light=(tuft?.92:.82)+(tuft?.24:.20)*p.tint+.10*random(i+316)
    mesh.setColorAt(i,c.setRGB(light,light,light*(tuft?1:.96)))
  })
  mesh.name=name;mesh.receiveShadow=true;mesh.computeBoundingSphere();scene.add(mesh)
  return mesh
}

export function teaGeometry(rows: TeaRow[], ground: Height) {
  const pos: number[] = [], uv: number[] = [], tufts: Foliage[] = []
  const bins = new Map<number, number[]>()
  for (const {points, tuft} of rows) {
    const distance = [0]
    for (let i = 1; i < points.length; i++)
      distance.push(distance[i-1] + Math.hypot(points[i].x-points[i-1].x, points[i].z-points[i-1].z))
    const first = pos.length / 3
    let nextTuft = .42
    for (const [i,p] of points.entries()) {
      const arc = distance[i], cap = Math.sqrt(smooth(0, 1.05, Math.min(arc, distance.at(-1)! - arc)))
      const rise = .98 + .14 * (noise(p.x * .15, p.z * .15) - .5)
      for (let j = 0; j < 7; j++) {
        const u = j / 6, crown = Math.sin(Math.PI*u)
        const lateral = (teaHalfWidth + .04*(noise(p.x*.92+j,p.z*.92)-.5)) *
          -Math.cos(Math.PI*u) * (.22 + .78*cap)
        const x = p.x + lateral*p.nx, z = p.z + lateral*p.nz
        const lump = .10*(noise(x*.72,z*.72)-.5) + .04*(noise(x*1.9,z*1.9)-.5)
        pos.push(x, ground(x,z)! - .15 + (rise + .15+lump)*crown*cap, z); uv.push(u, arc)
      }
      if (!i) continue
      const k = first + 7 * i, key = Math.floor(p.s / 32)
      const indices = bins.get(key) ?? []; bins.set(key, indices)
      for (let j = 0; j < 6; j++) indices.push(k+j-7,k+j+1,k+j,k+j-7,k+j-6,k+j+1)
      // Anchor the crossed fans to the actual triangulated crown, not to an
      // analytical profile that can float over a capped or sloping strip.
      while (tuft && nextTuft <= arc && nextTuft < distance.at(-1)!-.32) {
        const seed = (first + nextTuft*17)*31, t = (nextTuft-distance[i-1])/(arc-distance[i-1])
        const capTuft = nextTuft < .75 || distance.at(-1)! - nextTuft < .75
        const across = capTuft ? tuft*(.55+.7*random(seed+3))
          : random(seed+6)<.46 ? (random(seed+5)-.5)*.9 : tuft*(1.12+.64*random(seed+3))
        const u = 3 + across
        const j = Math.floor(u), f=u-j
        const surface = (axis:number) => {
          const a=pos[3*(k+j-7)+axis], b=pos[3*(k+j)+axis]
          const c=pos[3*(k+j+1)+axis], d=pos[3*(k+j-6)+axis]
          return f<t ? a*(1-t)+b*(t-f)+c*f : a*(1-f)+c*t+d*(f-t)
        }
        tufts.push({x:surface(0),y:surface(1)-.045,z:surface(2),width:.29+.13*random(seed+8),
          height:.17+.085*random(seed+3),angle:random(seed+4)*Math.PI*2,tint:random(seed+19)})
        nextTuft += .31+.16*random(seed+11)
      }
    }
  }
  const indices: number[] = [], ranges: { s:number; offset:number; end:number }[] = []
  for (const [key, bin] of [...bins].sort(([a],[b])=>a-b)){
    const offset=indices.length
    for(const index of bin)indices.push(index)
    ranges.push({s:key*32,offset,end:indices.length})
  }
  const geometry = new T.BufferGeometry().setIndex(indices)
    .setAttribute('position', new T.Float32BufferAttribute(pos,3))
    .setAttribute('uv', new T.Float32BufferAttribute(uv,2))
  geometry.computeVertexNormals()
  return { geometry, ranges, tufts }
}

export function addTeaRows(
  scene: T.Scene,
  rows: TeaRow[],
  ground: Height,
  sun: T.Vector3,
  maps:PbrMaps,
  shrub:T.Texture,
  quality?: SurfaceQuality
) {
  if (!rows.length) return
  const effectiveQuality = resolveFoliageQuality(quality, maps.map, shrub)
  const {geometry,ranges,tufts}=teaGeometry(rows,ground)
  let material: T.MeshStandardMaterial | T.MeshLambertMaterial
  if (effectiveQuality === 'low') {
    const lowMat = new T.MeshLambertMaterial({
      map: maps.map,
      normalMap: maps.normalMap,
      normalScale: new T.Vector2(1.4, 1.4),
      alphaHash: false,
      transparent: false
    })
    lowMat.customProgramCacheKey = () => 'tea-hedgerows-low'
    lowMat.onBeforeCompile = shader => {
      shader.uniforms.csTeaSun = { value: sun }
      const vary = 'varying vec2 csTeaUv;\n'
      shader.vertexShader = vary + shader.vertexShader.replace('#include <begin_vertex>',
        '#include <begin_vertex>\ncsTeaUv=uv;')
      shader.fragmentShader = vary + 'uniform vec3 csTeaSun;\n' +
        shader.fragmentShader.replace('#include <color_fragment>', `
          #include <color_fragment>
          float ridgeHeight=sin(csTeaUv.x*3.14159265);
          vec3 furrow=mix(vec3(.22,.28,.16),vec3(1.),smoothstep(.06,.36,ridgeHeight));
          float shoots=smoothstep(.60,.98,ridgeHeight)*.55;
          diffuseColor.rgb*=furrow*(vec3(1.)+vec3(.35,.25,.04)*shoots);
        `)
    }
    material = lowMat
  } else {
    const stdMat=new T.MeshStandardMaterial({roughness:.90,metalness:0,alphaHash:true,...maps,
      envMapIntensity:.22,normalScale:new T.Vector2(1.85,1.85)})
    stdMat.onBeforeCompile=shader=>{
      useLocalEnvironment(shader,stdMat)
      shader.uniforms.csTeaSun={value:sun}
      const vary='varying vec2 csTeaUv; varying vec3 csTeaWorld;\n'
      shader.vertexShader=vary+shader.vertexShader.replace('#include <begin_vertex>',
        '#include <begin_vertex>\ncsTeaUv=uv; csTeaWorld=(modelMatrix*vec4(transformed,1.)).xyz;')
      shader.fragmentShader=vary+'uniform vec3 csTeaSun;\n'+shaderNoise+
        shader.fragmentShader.replace('#include <color_fragment>',`
          #include <color_fragment>
          float ridgeHeight=sin(csTeaUv.x*3.14159265);
          float n=csFbm(csTeaWorld.xz*.22);
          vec3 worldN=normalize(cross(dFdx(csTeaWorld),dFdy(csTeaWorld)));
          float sunlight=max(dot(worldN,csTeaSun),0.);
          diffuseColor.rgb=pow(max(diffuseColor.rgb,vec3(.001)),vec3(1.15));
          vec3 furrow=mix(vec3(.18,.24,.14),vec3(1.),smoothstep(.06,.36,ridgeHeight));
          float shoots=smoothstep(.60,.98,ridgeHeight)*(.52+.48*n)*sunlight;
          diffuseColor.rgb*=furrow*(vec3(1.)+vec3(.55,.38,.04)*shoots);
          ${teaDistanceFade}
        `).replace('#include <roughnessmap_fragment>',`
          // Converge toward the contour material before breaking up the silhouette.
          diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.035,.065,.020)*(.77+.45*n),
            smoothstep(0.,.82,teaFade));
          #include <roughnessmap_fragment>
        `)
    }
    material = stdMat
  }
  const mesh=new T.Mesh(geometry,material);mesh.name='Continuous arched tea hedgerows';mesh.receiveShadow=true
  scene.add(mesh)
  foliageBatch(scene,'Tea crest leaf tufts',tufts,shrub,true,effectiveQuality)
  // Draw a contiguous station window from one index buffer. Distant relief is
  // covered by the contour surface, including at tight switchbacks.
  return (station:number)=>{
    const first=ranges.find(r=>r.s>=station-860),last=ranges.findLast(r=>r.s<=station+920)
    geometry.setDrawRange(first?.offset ?? 0, first&&last ? Math.max(0,last.end-first.offset) : 0)
  }
}
