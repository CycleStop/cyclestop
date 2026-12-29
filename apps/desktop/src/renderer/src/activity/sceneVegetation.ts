import * as T from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { random as r, texturedRock, type SurfaceMaps } from './sceneSurfaces'
import { crossedLeaves, foliageBatch, foliageMaterial, bindPlantLighting } from './sceneTea'
import type { Prop } from './sceneAssets'

type Spot = {x:number;y:number;z:number;height:number;width:number;angle:number;variation:number;detail?:boolean;avenue?:boolean;hero?:boolean;lean?:number}
type VegOptions = {trees:Spot[]; scrub:Spot[]; vergeGrass?:Spot[]; boulders:Spot[]; quality:'low'|'standard'|'high'; props:Prop[];maps:SurfaceMaps; longjing?:boolean;treeGround?(x:number,y:number,z:number,avenue:boolean):{y:number;normal:T.Vector3}|undefined}

const v3=(x:number,y:number,z:number)=>new T.Vector3(x,y,z)

class CanopyCards {
  private positions:number[]=[]
  private normals:number[]=[]
  private colors:number[]=[]
  private uv:number[]=[]
  private indices:number[]=[]

  constructor(private center:T.Vector3,private skirtY=-Infinity){}

  // Place the base of each quad at the supporting branch or culm.
  spray(anchor:T.Vector3,yaw:number,width:number,length:number,pitch:number,seed:number,twist=0){
    const x=Math.cos(yaw),z=Math.sin(yaw)
    const tangent=v3(-z,twist,x).normalize()
    const up=v3(x*Math.cos(pitch),Math.sin(pitch),z*Math.cos(pitch)).multiplyScalar(length)
    const first=this.positions.length/3
    for(const [u,v] of [[0,0],[1,0],[1,1],[0,1]]){
      const point=anchor.clone().addScaledVector(tangent,(u-.5)*width).addScaledVector(up,v)
      point.y=Math.max(point.y,this.skirtY)
      const delta=point.clone().sub(this.center)
      const n=delta.clone().normalize()
      const light=T.MathUtils.lerp(.58,1.08,T.MathUtils.smoothstep(delta.length()+delta.y*.38,.08,.58))
      this.positions.push(point.x,point.y,point.z)
      this.normals.push(n.x,n.y,n.z)
      this.uv.push(seed%2?1-u:u,v)
      this.colors.push(light,light,light)
    }
    this.indices.push(first,first+1,first+2,first,first+2,first+3)
  }

  geometry(){
    return new T.BufferGeometry().setIndex(this.indices)
      .setAttribute('position',new T.Float32BufferAttribute(this.positions,3))
      .setAttribute('normal',new T.Float32BufferAttribute(this.normals,3))
      .setAttribute('uv',new T.Float32BufferAttribute(this.uv,2))
      .setAttribute('color',new T.Float32BufferAttribute(this.colors,3))
  }
}

function conifer(variant:number,detail:boolean){
  const crown=new CanopyCards(v3(0,.48,0)), tiers=detail?6:5
  for(let tier=0;tier<tiers;tier++){
    const t=tier/(tiers-1),y=.17+t*.76
    const spread=(.61-variant*.024)*(1-t)**1.13+.064
    const count=detail?6:4
    for(let j=0;j<count;j++){
      const seed=variant*131+tier*19+j
      const yaw=tier*1.7+variant+j*2*Math.PI/count+(r(seed)-.5)*.4
      crown.spray(v3(0,y,0),yaw,spread*(.69+r(seed+4)*.25),spread*(.87+r(seed+2)*.22),
        .34+r(seed+5)*.82,seed,(r(seed+8)-.5)*.45)
    }
  }
  return crown.geometry()
}
function limb(a:T.Vector3,b:T.Vector3,bottom:number,top:number,sides:number,overlap=0){
  const axis=b.clone().sub(a)
  const length=axis.length()
  const g=new T.CylinderGeometry(top,bottom,length+2*overlap,sides,1,true)
  const uv=g.attributes.uv
  for(let i=0;i<uv.count;i++)uv.setY(i,uv.getY(i)*length*5+a.y*5)
  g.applyQuaternion(new T.Quaternion().setFromUnitVectors(v3(0,1,0),axis.normalize()))
  g.translate((a.x+b.x)/2,(a.y+b.y)/2,(a.z+b.z)/2)
  return g
}
function merge(parts:T.BufferGeometry[]){
  const g=mergeGeometries(parts)!
  parts.forEach(part=>part.dispose())
  return g
}

function camphorBoughs(variant:number){
  return Array.from({length:variant===1?4:5},(_,i)=>{
    const a=i*2.399+variant*.64, spread=.32+r(i+variant*23)*.07
    const at=(d:number,y:number,bend=0)=>v3(Math.cos(a+bend)*d,y,Math.sin(a+bend)*d)
    return {fork:at(.018,.375+r(i+variant)*.045),elbow:at(spread*.50,.62),
      end:at(spread,.75),tips:[at(spread*1.08,.82,-.24),at(spread*.82,.88,.37)]}
  })
}
export function camphorTrunk(variant:number,detail=true){
  // The whitewash shares the straight taper below the first bend.
  const split=v3(0,.34,0),bend=v3((variant-1)*.04,.54,.018),sides=detail?10:5
  const parts=[limb(v3(0,0,0),split,.033,.025,sides,.005),
    limb(split,bend,.025,.017,sides,.013),limb(bend,v3(.025,.84,-.021),.017,.004,8,.011)]
  for(const {fork,elbow,end,tips} of camphorBoughs(variant)){
    if(detail){
      parts.push(limb(fork,elbow,.016,.0085,7,.009),limb(elbow,end,.009,.0045,6,.010))
      tips.forEach((tip,i)=>parts.push(limb(i?elbow:end,tip,.007,.0028,5,.007)))
    }else parts.push(limb(fork,end,.015,.0045,4))
  }
  return merge(parts)
}
// Conservative local foliage bounds used when sizing road-edge camphors.
export const camphorSkirtY=.47, camphorCrownRadius=.99
export function camphorCrown(variant:number,detail:boolean){
  const crown=new CanopyCards(v3(0,.73,0),camphorSkirtY)
  camphorBoughs(variant).forEach(({fork,elbow,end,tips},i)=>{
    const seed=variant*103+i*19
    const angle=Math.atan2(end.z,end.x)
    const sites=detail?[elbow,end,...tips]:[end]
    sites.forEach((p,j)=>{
      const base=seed+j*41
      const width=(detail?.50:.66)+r(base)*.12
      const length=(detail?.38:.48)+r(base+7)*.08
      // One longer spray from the elbow fills the lower crown. The other
      // cards fan out non-coplanarly, leaving gaps between leaf clusters.
      const low=detail && j===0
      crown.spray(p,angle-.68+r(base+4)*.37,width,low?length*1.26:length,
        low?.38:.62+r(base+11)*.73,base,(r(base+6)-.5)*.5)
      crown.spray(p,angle+.87+r(base+5)*.75,width*.95,length,
        low?.03:.18+r(base+12)*.75,base+1,(r(base+8)-.5)*.55)
    })
    const lower=fork.clone().lerp(elbow,.53+r(seed+13)*.13)
    crown.spray(lower,angle+.38,.63,.57,.18,seed+5,-.23)
    if(detail){
      crown.spray(lower,angle-1.08,.61,.51,.24,seed+6,.19)
      crown.spray(fork.clone().lerp(elbow,.79),angle+1.77,.52,.38,.39,seed+8,-.14)
    }
  })
  const top=v3(.025,.84,-.021),count=6
  for(let i=0;i<count;i++)
    crown.spray(top,i*2*Math.PI/count+variant,.58,.42,.42+r(i+86)*.51,i,(r(i+92)-.5)*.43)
  return crown.geometry()
}

export function bambooClump(){
  const stems:T.BufferGeometry[]=[], foliage=new CanopyCards(v3(0,.42,0))
  for(let i=0;i<5;i++){
    const a=i*2.399,h=.72+r(i+830)*.28,dx=Math.cos(a),dz=Math.sin(a)
    const at=(t:number)=>v3(dx*(.16+.52*t*t),h*t,dz*(.16+.52*t*t))
    for(let j=0;j<7;j++){
      const t=j/7,next=(j+1)/7
      stems.push(limb(at(t),at(next),.026-t*.013,.026-next*.013,5))
    }
    for(let j=0;j<5;j++){
      const origin=at(.44+j*.124),yaw=a+j*1.96,seed=i*19+j
      foliage.spray(origin,yaw,.46,.51,.39,seed,.25)
      foliage.spray(origin,yaw+1.28,.44,.48,.51,seed+1,-.21)
    }
  }
  const nodes:T.BufferGeometry[]=[]
  for(let i=0;i<5;i++){
    const a=i*2.399,h=.72+r(i+830)*.28
    for(let j=1;j<7;j++){
      const t=j/7,d=.16+.52*t*t,radius=.030-t*.013
      const node=new T.CylinderGeometry(radius,radius,.012,5,1,true)
      node.translate(Math.cos(a)*d,h*t,Math.sin(a)*d);nodes.push(node)
    }
  }
  return {culms:merge(stems),nodes:merge(nodes),foliage:foliage.geometry()}
}

function whitewashMaterial(bark:T.Texture){
  const material=new T.MeshStandardMaterial({color:0xcfd3ce,roughness:.92,metalness:0,
    normalMap:bark,normalScale:new T.Vector2(.9,.9)})
  material.onBeforeCompile=shader=>{
    shader.vertexShader='varying float csWashHeight;\n'+shader.vertexShader.replace('#include <begin_vertex>',`
      #include <begin_vertex>
      csWashHeight=position.y*length(instanceMatrix[1].xyz)-.035;
    `)
    shader.fragmentShader='varying float csWashHeight;\n'+shader.fragmentShader.replace('#include <color_fragment>',`
      #include <color_fragment>
      vec3 mud=mix(vec3(.24,.15,.095),vec3(1.),smoothstep(0.,.20,csWashHeight));
      diffuseColor.rgb*=mud;
    `)
  }
  return material
}

export function treeContactShadows(scene:T.Scene,ground:Map<Spot,{y:number;normal:T.Vector3}>){
  if(!ground.size || typeof document === 'undefined')return
  const canvas=document.createElement('canvas');canvas.width=canvas.height=64
  const ctx=canvas.getContext('2d')!, falloff=ctx.createRadialGradient(32,32,1,32,32,31)
  falloff.addColorStop(0,'rgba(255,255,255,.72)');falloff.addColorStop(.35,'rgba(255,255,255,.40)')
  falloff.addColorStop(.7,'rgba(255,255,255,.13)');falloff.addColorStop(1,'rgba(255,255,255,0)')
  ctx.fillStyle=falloff;ctx.fillRect(0,0,64,64)
  const texture=new T.CanvasTexture(canvas)
  const material=new T.MeshBasicMaterial({color:0x222324,map:texture,transparent:true,depthWrite:false,
    polygonOffset:true,polygonOffsetFactor:-1,polygonOffsetUnits:-2})
  const mesh=new T.InstancedMesh(new T.PlaneGeometry(),material,ground.size)
  mesh.name='Roadside tree root contact shadows'
  const pose=new T.Object3D(),forward=v3(0,0,1)
  let i=0
  for(const [tree,{y,normal}] of ground){
    const diameter=T.MathUtils.clamp(tree.width*.18,.58,1.75)
    pose.scale.set(diameter,diameter,1)
    pose.position.set(tree.x,y+.014,tree.z)
    pose.quaternion.setFromUnitVectors(forward,normal);pose.updateMatrix()
    mesh.setMatrixAt(i++,pose.matrix)
  }
  mesh.computeBoundingSphere();scene.add(mesh)
}

export function vegetation(scene:T.Scene, {trees,scrub,vergeGrass=[],boulders,quality,props,maps,longjing=false,treeGround}:VegOptions){
  const stand=new T.Object3D(), tint=new T.Color(), yaw=new T.Quaternion(), yAxis=v3(0,1,0)
  const forestTint=new T.Color().setRGB(.56,.76,.44),sunTint=new T.Color().setRGB(.92,1.02,.56)
  const seeds=new Map<Spot,number>([...trees,...scrub,...vergeGrass].map((p,i)=>[p,i+862]))
  const contacts=new Map<Spot,{y:number;normal:T.Vector3}>()
  if(treeGround)for(const p of trees){
    if(!p.detail)continue
    const floor=treeGround(p.x,p.y,p.z,!!p.avenue)
    if(floor)contacts.set(p,floor)
  }
  const install=(geometry:T.BufferGeometry,mat:T.Material,spots:Spot[], shadow:boolean,parent:T.Object3D=scene,originX=0,originZ=0)=>{
    if (!spots.length) return
    const mesh=new T.InstancedMesh(geometry,mat,spots.length)
    mesh.castShadow=shadow;mesh.receiveShadow=false
    spots.forEach((p,i)=>{
      const seed=seeds.get(p),floor=contacts.get(p)
      stand.position.set(p.x-originX,p.avenue&&floor?floor.y-.035:p.y,p.z-originZ)
      if(seed===undefined)stand.rotation.set(0,p.angle,0,'YXZ')
      else if(p.avenue){
        // Local spin leaves the road-relative outward lean intact.
        stand.rotation.set(0,p.angle,p.lean??0,'YXZ')
        stand.quaternion.multiply(yaw.setFromAxisAngle(yAxis,r(seed+42)*Math.PI*2))
      }else stand.rotation.set((r(seed+73)*2-1)*.052,r(seed+42)*Math.PI*2,0,'YXZ')
      stand.scale.set(p.width,p.height,p.width);stand.updateMatrix()
      mesh.setMatrixAt(i,stand.matrix)
      mesh.setColorAt(i,(mat as T.MeshStandardMaterial).vertexColors && seed!==undefined
        ? tint.copy(forestTint).lerp(sunTint,r(seed+114)).multiplyScalar(.94+r(seed+182)*.12)
        : tint.setRGB(.90+p.variation*.13,.89+p.variation*.13,.87+p.variation*.14))
    })
    mesh.computeBoundingSphere();parent.add(mesh)
  }
  // Batch by route-sector footprint, not a single world-sized bounding box.
  // This allows off-camera stands to be rejected before their vertices run.
  const batches=(geo:T.BufferGeometry,mat:T.Material,spots:Spot[],size:number,shadow=false)=>{
    const sectors=new Map<string,Spot[]>()
    for(const spot of spots){
      const key=Math.floor(spot.x/size)+'/'+Math.floor(spot.z/size)
      const bucket=sectors.get(key)
      if(bucket)bucket.push(spot);else sectors.set(key,[spot])
    }
    if (!sectors.size) { geo.dispose(); mat.dispose(); return }
    for(const bucket of sectors.values())install(geo,mat,bucket,shadow)
  }
  const barkMaterial=new T.MeshStandardMaterial({...maps.bark,color:0xb0a18c,roughness:1,envMapIntensity:.24,
    normalScale:new T.Vector2(.85,.85)})
  bindPlantLighting(barkMaterial)
  if(longjing && trees.length){
    const canopy=foliageMaterial(maps.foliage.broadleaf,{vertexColors:true,specularIntensity:.24},quality)
    const sectors=new Map<string,{x:number;z:number;slots:Spot[][]}>()
    trees.forEach((spot,i)=>{
      if(spot.hero)return
      const x=Math.floor(spot.x/70)*70+35,z=Math.floor(spot.z/70)*70+35,key=x+'/'+z
      let sector=sectors.get(key)
      if(!sector){sector={x,z,slots:[[],[],[]]};sectors.set(key,sector)}
      sector.slots[i%3].push(spot)
    })
    const coarse=Array.from({length:3},(_,i)=>[camphorCrown(i,false),camphorTrunk(i,false)])
    const fine=quality==='low'?coarse:Array.from({length:3},(_,i)=>[camphorCrown(i,true),camphorTrunk(i,true)])
    for(const {x,z,slots} of sectors.values()){
      const lod=new T.LOD(), near=new T.Group(),far=new T.Group()
      const plants=slots.flat(),y=plants.reduce((sum,p)=>sum+p.y,0)/plants.length
      lod.position.set(x,y,z);near.position.y=far.position.y=-y
      const plant=(parts:T.BufferGeometry[],spots:Spot[],group:T.Group)=>{
        install(parts[0],canopy,spots,false,group,x,z)
        install(parts[1],barkMaterial,spots,false,group,x,z)
      }
      slots.forEach((spots,i)=>{
        const detail=spots.filter(p=>p.detail)
        plant(fine[i],detail,near)
        plant(coarse[i],spots.filter(p=>!p.detail),near)
        plant(coarse[i],spots,far)
      })
      lod.addLevel(near,0);lod.addLevel(far,77,.12)
      lod.addLevel(new T.Group(),680,.1)
      scene.add(lod)
    }
    // Keep the handful of scenic shade trees in full detail across the
    // valley, independent of the woodland sector's near/far LOD switch.
    const heroes=trees.filter(p=>p.hero)
    heroes.forEach((_,i)=>{
      if(i>=3)return
      const spots=heroes.filter((_,j)=>j%3===i)
      const parts=quality==='low'?[camphorCrown(i,true),camphorTrunk(i,true)]:fine[i]
      install(parts[0],canopy,spots,false)
      install(parts[1],barkMaterial,spots,false)
    })
    // Every variant is shared across occupied sectors. Tiny routes can leave
    // a fine variant unused, so dispose those allocations here.
    if(fine!==coarse)fine.forEach((parts,i)=>{
      if(i>=heroes.length && ![...sectors.values()].some(v=>v.slots[i].some(p=>p.detail)))parts.forEach(g=>g.dispose())
    })
    const avenue=trees.filter(p=>p.avenue)
    for(const [bottom,top,color] of [[0,.329,0xcfd3ce],[.329,.34,0x9e472a]]){
      const radius=(y:number)=>.034-.008*y/.34
      if(avenue.length)batches(limb(v3(0,bottom,0),v3(0,top,0),radius(bottom),radius(top),10),
        bottom===0?whitewashMaterial(maps.bark.normalMap):new T.MeshStandardMaterial({color,roughness:.92,metalness:0,normalMap:maps.bark.normalMap,normalScale:new T.Vector2(.9,.9)}),avenue,110)
    }
  }else{
    for(let i=0;i<4;i++){
      const forest=trees.filter((_,n)=>n%4===i)
      const mat=foliageMaterial(maps.foliage.conifer,{vertexColors:true},quality)
      const near=forest.filter(p=>p.detail && quality!=='low')
      const distant=forest.filter(p=>!p.detail || quality==='low')
      if(near.length)batches(conifer(i,true),mat,near,450)
      if(distant.length)batches(conifer(i,false),mat,distant,650)
      if(!forest.length)mat.dispose()
    }
    const trunk=limb(v3(0,0,0),v3(0,.91,0),.049,.013,6)
    batches(trunk,barkMaterial,trees,650)
  }
  foliageBatch(scene,'Scattered leaf scrub',scrub.filter((p,i)=>p.height>.49&&i%3!==0&&i%7!==0)
    .map(p=>({...p,tint:p.variation})),maps.foliage.shrub,false,quality)
  batches(crossedLeaves(3),foliageMaterial(maps.foliage.grass,{},quality),
    [...scrub.filter((p,i)=>(p.height<=.49||i%3===0)&&i%7!==0),...vergeGrass],450)
  batches(crossedLeaves(3),foliageMaterial(maps.foliage.fern,{},quality),
    scrub.filter((_,i)=>i%7===0),650)
  const rugged=new T.IcosahedronGeometry(.62,1)
  const attr=rugged.attributes.position
  for(let i=0;i<attr.count;i++){
    const x=attr.getX(i),y=attr.getY(i),z=attr.getZ(i)
    const scale=.75+.28*Math.sin(x*12+y*8)*Math.cos(z*7-x*8)
    attr.setXYZ(i,x*scale,Math.max(-.29,y*scale)*.82+.24,z*scale)
  }
  rugged.computeVertexNormals()
  const roughSpots=boulders.filter((_,i)=>!props.length||i%3!==0)
  if(roughSpots.length) install(rugged,texturedRock(rugged,maps,0x797e63),roughSpots,false)
  else rugged.dispose()
  // Retain a loaded CC0 source-mesh path with a new scene-specific granite material.
  props.forEach(({geometry},i)=>{
    const sites=boulders.filter((_,n)=>n%3===0)
    if(sites.length) install(geometry,texturedRock(geometry,maps,i===0?0x8e887d:0x697b4e),sites,false)
  })
  treeContactShadows(scene,contacts)
}
