import { CONTINUOUS_LOOP_WORLD_IDS, PORTAL_LOOP_BY_WORLD_ID } from './sceneWeather'
import type { CanonicalSegmentDefinition } from './segmentContracts'

export type WorkoutScenerySegment = Pick<CanonicalSegmentDefinition, 'id' | 'worldBinding' | 'trackBounds'>

export type WorkoutPortalLoopSpec = {
  readonly entryArchMeters: number
  readonly warpFromMeters: number
  readonly warpToMeters: number
  readonly exitArchMeters: number
}

export type WorkoutSceneryTopology =
  | { readonly kind: 'continuous_loop'; readonly startMeters: number; readonly endMeters: number }
  | { readonly kind: 'portal_loop'; readonly startMeters: number; readonly portal: WorkoutPortalLoopSpec }
  | { readonly kind: 'turnaround'; readonly startMeters: number; readonly endMeters: number }
  | { readonly kind: 'standard_loop'; readonly startMeters: number; readonly endMeters: number }

export type WorkoutSceneryProjection = {
  readonly activeSegmentId: string
  readonly sMeters: number
  readonly reversed: boolean
}

function resolveWorldKey(segment: WorkoutScenerySegment): string {
  return segment.worldBinding?.worldId ?? segment.id
}

export function resolveWorkoutPortalLoop(segment: WorkoutScenerySegment): WorkoutPortalLoopSpec | null {
  const portal = PORTAL_LOOP_BY_WORLD_ID.get(resolveWorldKey(segment))
  if (!portal || segment.trackBounds.totalTrackMeters < portal.warpFromMeters) return null
  return portal
}

export function isContinuousLoopSegment(segment: WorkoutScenerySegment): boolean {
  return CONTINUOUS_LOOP_WORLD_IDS.has(resolveWorldKey(segment))
}

function isValidOppositeSegment(
  primary: WorkoutScenerySegment,
  opposite: WorkoutScenerySegment | null | undefined
): opposite is WorkoutScenerySegment {
  if (!opposite || !primary.worldBinding || !opposite.worldBinding) return false
  return (
    opposite.worldBinding.worldId === primary.worldBinding.worldId &&
    opposite.worldBinding.direction !== primary.worldBinding.direction
  )
}

function toWorldMeters(segment: WorkoutScenerySegment, sMeters: number): number {
  const binding = segment.worldBinding
  if (!binding) return sMeters
  return binding.leadInWorldMeters + binding.direction * sMeters
}

export function resolveScenicTurnEnd(segment: WorkoutScenerySegment): number {
  if (isContinuousLoopSegment(segment)) return segment.trackBounds.segmentEndMeters
  const portal = resolveWorkoutPortalLoop(segment)
  if (portal) return portal.warpFromMeters
  return Math.max(segment.trackBounds.segmentStartMeters, segment.trackBounds.totalTrackMeters - 100)
}

export function resolveWorkoutSceneryTopology(
  primary: WorkoutScenerySegment,
  opposite?: WorkoutScenerySegment | null
): WorkoutSceneryTopology {
  const startMeters = primary.trackBounds.segmentStartMeters
  if (isContinuousLoopSegment(primary)) {
    return { kind: 'continuous_loop', startMeters, endMeters: primary.trackBounds.segmentEndMeters }
  }
  const portal = resolveWorkoutPortalLoop(primary)
  if (portal) {
    return { kind: 'portal_loop', startMeters, portal }
  }
  const endMeters = resolveScenicTurnEnd(primary)
  if (isValidOppositeSegment(primary, opposite)) {
    return { kind: 'turnaround', startMeters, endMeters }
  }
  return { kind: 'standard_loop', startMeters, endMeters }
}

export function projectWorkoutSceneryDistance(
  primary: WorkoutScenerySegment,
  opposite: WorkoutScenerySegment | null | undefined,
  distanceMeters: number
): WorkoutSceneryProjection {
  const safeDistance = Number.isFinite(distanceMeters) && distanceMeters > 0 ? distanceMeters : 0
  const start = primary.trackBounds.segmentStartMeters
  const portal = resolveWorkoutPortalLoop(primary)

  if (isContinuousLoopSegment(primary)) {
    const end = primary.trackBounds.segmentEndMeters
    const length = end - start
    const raw = start + safeDistance
    const sMeters = raw >= end && length > 0 ? start + ((raw - end) % length) : raw
    return { activeSegmentId: primary.id, sMeters, reversed: false }
  }

  if (portal) {
    const raw = start + safeDistance
    const span = portal.warpFromMeters - portal.warpToMeters
    const sMeters = raw >= portal.warpFromMeters
      ? portal.warpToMeters + (span > 0 ? (raw - portal.warpFromMeters) % span : 0)
      : raw
    return { activeSegmentId: primary.id, sMeters, reversed: false }
  }

  const primaryEnd = resolveScenicTurnEnd(primary)
  if (isValidOppositeSegment(primary, opposite)) {
    const oppositeEnd = resolveScenicTurnEnd(opposite)
    const firstLegDistance = Math.max(0, primaryEnd - start)
    if (safeDistance < firstLegDistance || firstLegDistance === 0) {
      return {
        activeSegmentId: primary.id,
        sMeters: Math.min(primaryEnd, start + safeDistance),
        reversed: false
      }
    }

    const oppositeStart = (toWorldMeters(primary, primaryEnd) - toWorldMeters(opposite, 0)) * opposite.worldBinding!.direction
    const returnPrimaryStart = (toWorldMeters(opposite, oppositeEnd) - toWorldMeters(primary, 0)) * primary.worldBinding!.direction
    const reverseLegDistance = Math.max(0, oppositeEnd - oppositeStart)
    const forwardLegDistance = Math.max(0, primaryEnd - returnPrimaryStart)
    const cycleDistance = reverseLegDistance + forwardLegDistance

    if (cycleDistance <= 0) {
      return { activeSegmentId: opposite.id, sMeters: oppositeStart, reversed: true }
    }

    const offset = (safeDistance - firstLegDistance) % cycleDistance
    if (offset < reverseLegDistance) {
      return {
        activeSegmentId: opposite.id,
        sMeters: oppositeStart + offset,
        reversed: true
      }
    }
    return {
      activeSegmentId: primary.id,
      sMeters: returnPrimaryStart + (offset - reverseLegDistance),
      reversed: false
    }
  }

  const length = primaryEnd - start
  const raw = start + safeDistance
  const sMeters = raw >= primaryEnd && length > 0 ? start + ((raw - primaryEnd) % length) : raw
  return { activeSegmentId: primary.id, sMeters, reversed: false }
}
