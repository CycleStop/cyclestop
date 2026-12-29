import { coastalWorld } from '../../../shared/sceneWeather'
import type { Vector3 } from 'three'
import type { SceneRoute } from './routeModel'

export type RouteCamera = (route: SceneRoute, s: number, anchor: Vector3, eye: Vector3, aim: Vector3) => number

type BoundSegment = { worldBinding?: { worldId: string; direction: number } | null }

const manual = ['chase', 'cockpit', 'scenic'] as const
const laoshan = ['auto', ...manual] as const
export type CameraMode = typeof laoshan[number]

export function cameraModes(segment?: BoundSegment | null): readonly CameraMode[] {
  const world = segment?.worldBinding
  return import.meta.env.CYCLESTOP_PACK_MODE !== 'demo' && world?.worldId === coastalWorld && world.direction === 1 ? laoshan : manual
}
