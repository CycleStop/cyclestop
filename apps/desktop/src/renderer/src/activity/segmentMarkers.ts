import * as T from 'three'
import type { RouteSample, SceneRoute } from './routeModel'

export function move(object:T.Object3D, sample:RouteSample, orientation = true, lateral = 0) {
  lanePosition(object.position,sample,lateral)
  if (orientation) {
    object.up.set(...sample.up)
    const [x,y,z]=sample.tangent
    object.lookAt(object.position.x+x,object.position.y+y,object.position.z+z)
  }
}
// forward × world-up points right. Use the horizontal normal so an
// uphill grade cannot narrow the lane offset or lift the tires.
export function lanePosition(out: T.Vector3, sample: RouteSample, lateral: number) {
  const [tx, , tz] = sample.tangent, h = Math.hypot(tx, tz) || 1
  out.set(...sample.position)
  out.x -= tz / h * lateral
  out.z += tx / h * lateral
  return out
}

export function archMesh(scene:T.Object3D, embankment = false) {
  const root=new T.Group(), metal=new T.MeshStandardMaterial({color:0x1a2427,roughness:.58})
  const light=new T.MeshStandardMaterial({color:0x53dfda,emissive:0x53dfda,emissiveIntensity:1.04})
  function box(w:number,h:number,d:number,x:number,y:number,m:T.Material){
    const mesh=new T.Mesh(new T.BoxGeometry(w,h,d),m);mesh.position.set(x,y,0);root.add(mesh)
  }
  for(const x of [-4.47,4.47]){
    box(.62,.30,.75,x,.15,metal);box(.31,4.9,.36,x,2.6,metal)
    box(.22,4.4,.42,x,2.62,light)
    if(embankment)box(.34,3.8,.40,x,-1.8,metal)
  }
  box(9.28,1.48,.56,0,5.27,metal)
  box(9.12,.14,.61,0,5.997,light);box(9.12,.14,.61,0,4.54,light)
  const canvas=document.createElement('canvas');canvas.width=1024;canvas.height=180
  const ctx=canvas.getContext('2d')!
  const texture=new T.CanvasTexture(canvas);texture.colorSpace=T.SRGBColorSpace
  const graphic=new T.Mesh(new T.PlaneGeometry(9.09,1.32),new T.MeshBasicMaterial({map:texture, side:T.DoubleSide, toneMapped:false}))
  graphic.rotation.y=Math.PI
  graphic.position.set(0,5.27,-.309);root.add(graphic)
  root.visible=false;scene.add(root)
  return { root, set(label:string,color:string,finish:boolean) {
    light.color.set(color);light.emissive.set(color)
    ctx.fillStyle='#14212a';ctx.fillRect(0,0,1024,180)
    for (const x of [0,880]) for(let i=0;i<4;i++)for(let j=0;j<3;j++){
      ctx.fillStyle=finish ? ((i+j)%2 ? '#eee' : '#172126') : color
      if(finish || (i+j)%2) ctx.fillRect(x+i*36,j*60,36,60)
    }
    ctx.fillStyle='#fff7e5';ctx.font='700 129px system-ui, "Segoe UI", "Microsoft YaHei UI", sans-serif';ctx.textAlign='center';ctx.textBaseline='middle'
    ctx.fillText(label,512,94,690);texture.needsUpdate=true
  } }
}

function sectorSign(index: number) {
  const sign = new T.Group()
  const post = new T.Mesh(new T.BoxGeometry(.09, 4.4, .09), new T.MeshStandardMaterial({ color: 0x526165 }))
  post.position.y = -.35
  const canvas = document.createElement('canvas'); canvas.width = 192; canvas.height = 128
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#14212a'; ctx.fillRect(0, 0, 192, 128)
  ctx.strokeStyle = '#53dfda'; ctx.lineWidth = 8; ctx.strokeRect(4, 4, 184, 120)
  ctx.fillStyle = '#fff7e5'; ctx.font = '700 76px system-ui, "Segoe UI", "Microsoft YaHei UI", sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
  ctx.fillText('S' + (index + 1), 96, 67, 160)
  const texture = new T.CanvasTexture(canvas); texture.colorSpace = T.SRGBColorSpace
  const plate = new T.Mesh(new T.PlaneGeometry(.9, .6), new T.MeshBasicMaterial({ map: texture, side: T.DoubleSide }))
  plate.rotation.y = Math.PI; plate.position.set(0, 1.8, -.06)
  sign.add(post, plate)
  return sign
}

type SegmentRoute = SceneRoute & { closedLoop: false }

export function segmentMarkers(scene: T.Object3D, route: SegmentRoute) {
  const start = archMesh(scene, true)
  start.set('START', '#53dfda', false)
  const finish = archMesh(scene, true)
  finish.set('FINISH', '#ff6973', true)
  start.root.visible = finish.root.visible = true
  const signs = new Map<number, T.Group>()

  // 同一世界往返时只重设门与路牌的变换，按分段编号复用已绘制的纹理。
  function place(next: SegmentRoute) {
    move(start.root, next.sample(next.segmentStartMeters))
    move(finish.root, next.sample(next.segmentEndMeters))
    for (const sign of signs.values()) sign.visible = false
    for (const sector of next.sectors) {
      if (!sector.index) continue
      let sign = signs.get(sector.index)
      if (!sign) {
        sign = sectorSign(sector.index)
        scene.add(sign)
        signs.set(sector.index, sign)
      }
      const sample = next.sample(sector.startMeters), [x, y, z] = sample.position
      const [tx, , tz] = sample.tangent, h = Math.hypot(tx, tz) || 1
      const offset = scene.userData.coastRestore && sector.startMeters >= 21020 && sector.startMeters < 25430 ? 7.5 : 4.3
      sign.position.set(x - offset * tz / h, y, z + offset * tx / h)
      sign.rotation.y = Math.atan2(tx, tz)
      sign.visible = true
    }
  }
  place(route)
  return place
}
