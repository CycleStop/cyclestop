import type {
  CatalogQuery,
  CatalogStatus,
  CatalogWorkout as HostCatalogWorkout,
  DurationBucket,
  WorkoutFocus,
  WorkoutKind,
  WorkoutSort
} from '../../shared/contracts'

import { workoutFocusLabels } from '../../shared/workoutLabels'

export type { CatalogQuery, DurationBucket, WorkoutFocus, WorkoutKind, WorkoutSort }

export type CatalogWorkout = HostCatalogWorkout & {
  profile: string
  workoutFocus: WorkoutFocus[]
  kind: WorkoutKind
  catalogRank: number
}

export function drawerRevision(selected: CatalogWorkout, latest: CatalogWorkout | null) {
  if (!latest) return 'removed'
  return selected.revision === latest.revision && selected.contentHash === latest.contentHash ? null : 'stale'
}

export function toCatalogWorkoutView(workout: HostCatalogWorkout): CatalogWorkout {
  return {
    ...workout,
    profile: workoutFocusLabels[workout.classification.workoutFocus[0]],
    workoutFocus: workout.classification.workoutFocus,
    kind: workout.classification.kind,
    catalogRank: workout.classification.catalogRank
  }
}

export class WorkoutCatalogClient {
  status() { return window.cycleStopDesktop.catalogStatus() }
  sync() { return window.cycleStopDesktop.catalogSync() }
  onUpdated(listener: (status: CatalogStatus) => void) { return window.cycleStopDesktop.onCatalogUpdated(listener) }
  onStatus(listener: (status: CatalogStatus) => void) { return window.cycleStopDesktop.onCatalogStatus(listener) }

  async getActivityWorkout(activityId: string): Promise<CatalogWorkout | null> {
    const workout = await window.cycleStopDesktop.activityWorkout(activityId)
    return workout ? toCatalogWorkoutView(workout) : null
  }

  async query(query: CatalogQuery): Promise<CatalogWorkout[]> {
    return (await window.cycleStopDesktop.catalogQuery(query)).map(toCatalogWorkoutView)
  }

  async getWorkout(id: string): Promise<CatalogWorkout | null> {
    const workout = await window.cycleStopDesktop.catalogGet(id)
    return workout ? toCatalogWorkoutView(workout) : null
  }
}

export const workoutCatalogClient = new WorkoutCatalogClient()
