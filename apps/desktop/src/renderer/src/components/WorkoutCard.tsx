import { workoutFocusLabels } from '../../../shared/workoutLabels'
import { formatDuration } from '../formatDuration'
import type { CatalogWorkout } from '../workoutCatalog'
import { WorkoutThumbnail } from '../WorkoutThumbnail'

export function WorkoutCard({
  workout,
  selected,
  onSelect
}: {
  workout: CatalogWorkout
  selected: boolean
  onSelect(): void
}) {
  return (
    <button
      className="workout-card"
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      data-workout-id={workout.id}
    >
      <WorkoutThumbnail workout={workout} />
      <span className="workout-card__profile">{workout.profile}</span>
      <strong>{workout.name}</strong>
      <span className="workout-card__structure">{workout.keyStructure}</span>
      <span className="workout-card__badges">
        {workout.workoutFocus.slice(0, 2).map(focus =>
          <span key={focus} data-focus={focus}>{workoutFocusLabels[focus]}</span>
        )}
        {workout.executionDefaults.controlMode === 'FREE_RIDE' && <span>FreeRide</span>}
      </span>
      <span className="workout-card__metrics">
        <span><i aria-hidden="true">◷</i>{formatDuration(workout.metrics.durationSeconds)}</span>
        <span>负荷 {Math.round(workout.metrics.trainingLoad)}</span>
        <span>IF {workout.metrics.intensityFactor.toFixed(2)}</span>
      </span>
    </button>
  )
}
