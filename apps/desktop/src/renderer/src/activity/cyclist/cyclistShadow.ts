import * as T from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import type { BikeTemplateId } from './cyclistTextures'
import {
  barClamp, bottomBracket, frontAxle, headTubeBottom, headTubeTop, hoodGrip,
  rearAxle, saddleTop, seatCluster, wheelRadius
} from '../cyclistKinematics'

// Three r187 honours the shadow camera's explicit layer mask. Keep layer 0
// for the world and the moving skinned body. Never draw these hulls in colour.
export const CYCLIST_SHADOW_LAYER = 1

function bikeSilhouette(model: BikeTemplateId) {
  const aero = model === 'aero-ssr-lite' || model === 'pacer-aero-standard'
  const seat = aero ? new T.Vector3(0, .779, -.197) : seatCluster
  const stay = bottomBracket.clone().lerp(seatCluster, aero ? .61 : model === 'pacer-cyan-aero' ? .72 : .9)
  const Y = new T.Vector3(0, 1, 0)
  const tube = (a: T.Vector3, b: T.Vector3, radius: number) => {
    const direction = b.clone().sub(a)
    const mid = a.clone().lerp(b, .5)
    const geo = new T.CylinderGeometry(radius, radius, direction.length(), 6, 1, true)
    geo.applyQuaternion(new T.Quaternion().setFromUnitVectors(Y, direction.normalize()))
    return geo.translate(mid.x, mid.y, mid.z)
  }
  const parts: T.BufferGeometry[] = [
    tube(bottomBracket, saddleTop, aero ? .024 : .016), tube(seat, headTubeTop, aero ? .012 : .02),
    tube(bottomBracket, headTubeBottom, .031), tube(headTubeBottom, headTubeTop, .028),
    tube(headTubeTop, barClamp, .018),
    new T.BoxGeometry(.14, .035, .24).translate(saddleTop.x, saddleTop.y - .018, saddleTop.z),
    new T.CylinderGeometry(.10, .10, .018, 16).rotateZ(Math.PI / 2).translate(-.052, bottomBracket.y, bottomBracket.z),
    tube(new T.Vector3(0, .39, .01), new T.Vector3(0, .54, .18), .036)
  ]
  if (model === 'aero-ssr-lite') {
    parts.push(tube(headTubeBottom.clone().add(new T.Vector3(0, 0, -.052)),
      headTubeTop.clone().add(new T.Vector3(0, 0, -.052)), .032))
  }
  for (const sign of [-1, 1]) {
    const front = frontAxle.clone().setX(.05 * sign)
    const rear = rearAxle.clone().setX(.064 * sign)
    const bend = barClamp.clone().setX(.196 * sign)
    const drop = bend.clone().add(new T.Vector3(0, -.12, -.02))
    const hook = bend.clone().add(new T.Vector3(0, -.08, .1))
    parts.push(tube(front, headTubeBottom, aero ? .022 : .015), tube(rear, stay, .01),
      tube(rear, bottomBracket, .013), tube(barClamp, bend, .015), tube(bend, hoodGrip(sign), .02),
      tube(hoodGrip(sign), hook, .015), tube(hook, drop, .015))
  }
  for (const axle of [frontAxle, rearAxle]) {
    const radius = aero ? .044 : .033
    const rim = new T.TorusGeometry(wheelRadius - radius, radius, 6, 40)
    rim.rotateY(Math.PI / 2).scale(.015 / radius, 1, 1).translate(axle.x, axle.y, axle.z)
    parts.push(rim)
  }
  const merged = mergeGeometries(parts)!
  for (const part of parts) part.dispose()
  return merged
}

/** Only rigid silhouettes are approximated. Legs, arms and torso still cast
 * from the animated body; the helmet follows the actual head bone. */
export function attachCyclistShadow(bike: T.Object3D, head: T.Object3D, model: BikeTemplateId) {
  const material = new T.MeshBasicMaterial({ colorWrite: false, depthWrite: false, shadowSide: T.DoubleSide })
  const frame = new T.Mesh(bikeSilhouette(model), material)
  frame.name = 'Bike shadow'
  const helmet = new T.Mesh(new T.SphereGeometry(1, 12, 8), material)
  helmet.name = 'Helmet shadow'
  helmet.scale.set(.096, .062, .118)
  helmet.position.set(0, .113, -.005)
  for (const mesh of [frame, helmet]) {
    mesh.castShadow = true
    mesh.layers.set(CYCLIST_SHADOW_LAYER)
    mesh.userData.skipReflection = true
  }
  bike.add(frame)
  head.add(helmet)
  function setBike(next: BikeTemplateId) {
    if (model === next) return
    frame.geometry.dispose()
    frame.geometry = bikeSilhouette(next)
    model = next
  }
  return { frame, helmet, setBike }
}
