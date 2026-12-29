import { projectWorkoutSceneryDistance, type WorkoutScenerySegment } from '../../../shared/workoutSceneryProjection'
import type { ActivityTelemetryFrame } from './telemetryStore'
import type { SceneRoute } from './routeModel'
import { resolveRoutePortalLoop } from './worldSceneRegistry'
import { initialMotion, TURNAROUND_SECONDS, type Motion } from './visualMotionModel'

type OpenScene = Extract<SceneRoute, { closedLoop: false }>

// 移动端只带世界网格。仅在课程首次收到里程或宿主重入时组装投影所需的少量字段。
// 不需要载入全部赛段，也不为每条姿态分配临时对象。
export function resumeDistanceScenery(primary: OpenScene, paired: OpenScene | null, frame: ActivityTelemetryFrame) {
  const describe = (route: OpenScene): WorkoutScenerySegment => ({
    id: route.routeId,
    trackBounds: {
      totalTrackMeters: route.totalLengthMeters,
      segmentStartMeters: route.segmentStartMeters,
      segmentEndMeters: route.segmentEndMeters
    },
    worldBinding: route.world && {
      worldId: route.world.route.routeId,
      direction: route.world.direction,
      leadInWorldMeters: route.world.toWorld(0),
      startWorldMeters: route.world.toWorld(route.segmentStartMeters),
      endWorldMeters: route.world.toWorld(route.segmentEndMeters)
    }
  })
  const motion = resumeWorkoutScenery(describe(primary), paired && describe(paired), frame)
  const portal = resolveRoutePortalLoop(primary)
  if (portal && motion.scenic && (motion.virtualDistance ?? 0) + primary.segmentStartMeters >= portal.warpFromMeters) {
    motion.scenic.portalWarped = true
  }
  return motion
}

// 课程中途打开 3D 时，使用与小队广播相同的累计里程投影，忽略室内环线的局部坐标。
export function resumeWorkoutScenery(primary: WorkoutScenerySegment, paired: WorkoutScenerySegment | null | undefined,
  frame: ActivityTelemetryFrame | null): Motion {
  const virtual = frame?.snapshot.virtual_kinematics
  if (!frame || !virtual?.enabled || !(virtual.distance_meters > 0)) return initialMotion()
  const { sMeters, reversed } = projectWorkoutSceneryDistance(primary, paired, virtual.distance_meters)
  return {
    ...initialMotion(sMeters), frame, frameSessionId: frame.sessionId, virtualDistance: virtual.distance_meters,
    scenic: { reversed }
  }
}

export function scenicTurnEnd(route: OpenScene): number {
  if (route.periodicLoop) return route.segmentEndMeters
  const portal = resolveRoutePortalLoop(route)
  if (portal) return portal.warpFromMeters
  return Math.max(route.segmentStartMeters, route.totalLengthMeters - 100)
}

// Runtime distance remains authoritative for the ride. Only the local scene
// coordinates wrap or turn. In particular, the default loop's route_s_meters
// must never be used as a position in the selected outdoor world.
export function projectWorkoutScenery(before: Motion, motion: Motion, route: OpenScene, opposite: OpenScene | null, dt: number) {
  const sameSession = before.frame?.sessionId === motion.frame?.sessionId
  const scenic = sameSession ? before.scenic : undefined
  const delta = motion.virtualDistance !== undefined
    ? before.virtualDistance === undefined ? 0 : Math.max(0, motion.virtualDistance - before.virtualDistance)
    : Math.max(0, motion.s - before.s)
  const end = scenicTurnEnd(route)
  const portal = resolveRoutePortalLoop(route)
  let s = scenic ? before.s + delta : route.segmentStartMeters
  let progress: number | null = null
  let flipped = false
  let turnElapsed = scenic?.turnElapsed
  let portalWarped = Boolean(scenic?.portalWarped)
  if (opposite && route.world && opposite.world && (turnElapsed !== undefined || s >= end)) {
    turnElapsed = (turnElapsed ?? 0) + (motion.frame?.snapshot.activity?.state === 'running' ? Math.min(.1, dt) : 0)
    progress = Math.min(1, turnElapsed / TURNAROUND_SECONDS)
    s = end
    if (progress >= 1) {
      s = (route.world.toWorld(end) - opposite.world.toWorld(0)) * opposite.world.direction
      flipped = true
      turnElapsed = undefined
      progress = null
    }
  } else if (portal && s >= portal.warpFromMeters) {
    const span = portal.warpFromMeters - portal.warpToMeters
    s = portal.warpToMeters + (span > 0 ? (s - portal.warpFromMeters) % span : 0)
    portalWarped = true
  } else if (s >= end) {
    const length = end - route.segmentStartMeters
    s = route.segmentStartMeters + (length > 0 ? (s - end) % length : 0)
  }
  return {
    motion: {
      ...motion,
      s,
      scenic: {
        reversed: Boolean(scenic?.reversed) !== flipped,
        turnElapsed,
        ...(portalWarped ? { portalWarped: true } : {})
      }
    },
    progress,
    flipped
  }
}
