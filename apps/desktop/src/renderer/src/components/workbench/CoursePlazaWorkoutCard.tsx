import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react'
import {
  formatPlazaDuration,
  getThemeName,
  TRAINER_MODE_LABELS,
  type PlazaWorkout
} from './coursePlazaModel'
import { CoursePlazaProfileSvg } from './CoursePlazaProfileSvg'

type Props = {
  workout: PlazaWorkout
  contextSectionId: string | null
  selected: boolean
  isFavorite: boolean
  completedCount: number
  onSelect(): void
  onToggleFavorite(): void
}

export function CoursePlazaWorkoutCard({
  workout,
  contextSectionId,
  selected,
  isFavorite,
  completedCount,
  onSelect,
  onToggleFavorite
}: Props) {
  const isDual = Boolean(contextSectionId && workout.primarySectionId !== contextSectionId)
  const modeLabel = TRAINER_MODE_LABELS[workout.recommendedTrainerMode]

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const el = e.currentTarget
    const r = el.getBoundingClientRect()
    if (!r.width || !r.height) return
    const x = (e.clientX - r.left) / r.width - 0.5
    const y = (e.clientY - r.top) / r.height - 0.5
    el.style.transform = `perspective(700px) rotateX(${(-y * 5).toFixed(2)}deg) rotateY(${(x * 6).toFixed(2)}deg) translateY(-2.5px)`
  }

  const handlePointerLeave = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.currentTarget.style.transform = ''
  }

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      onSelect()
    }
  }

  return (
    <div
      className={selected ? 'cp-wk-card cp-wk-card--selected' : 'cp-wk-card'}
      role="button"
      tabIndex={0}
      onClick={onSelect}
      onKeyDown={handleKeyDown}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      data-testid={`workout-card-${workout.id}`}
    >
      <div className="cp-wk-card__top">
        <div className="cp-wk-card__badges">
          <span className={workout.goldenTier ? 'cp-badge-lv cp-badge-lv--tier' : 'cp-badge-lv'}>
            {workout.goldenTier ?? `Lv${workout.difficultyLevel}`}
          </span>
          {isDual && <span className="cp-badge-src">{getThemeName(workout.primarySectionId)}</span>}
        </div>
        <div className="cp-wk-card__actions">
          {completedCount > 0 && (
            <span className="cp-done-pill" data-testid={`workout-done-${workout.id}`}>
              ✓ {completedCount}
            </span>
          )}
          <button
            type="button"
            className={isFavorite ? 'cp-fav-btn cp-fav-btn--on' : 'cp-fav-btn'}
            aria-label={isFavorite ? '取消收藏' : '收藏课程'}
            aria-pressed={isFavorite}
            data-testid={`workout-fav-${workout.id}`}
            onClick={e => {
              e.stopPropagation()
              onToggleFavorite()
            }}
          >
            <svg
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill={isFavorite ? 'currentColor' : 'none'}
              stroke="currentColor"
              strokeWidth="2.1"
              aria-hidden="true"
            >
              <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
            </svg>
          </button>
        </div>
      </div>

      <div className="cp-wk-card__thumb">
        <CoursePlazaProfileSvg steps={workout.steps} width={300} height={76} showFtpLine />
      </div>

      <div className="cp-wk-card__name" title={workout.displayName}>
        {workout.displayName}
      </div>

      <div className="cp-wk-card__foot">
        <span>
          {formatPlazaDuration(workout.durationSeconds)} · 负荷 {Math.round(workout.trainingLoad)}
        </span>
        <span
          className={
            workout.recommendedTrainerMode === 'resistance'
              ? 'cp-mode-pill cp-mode-pill--res'
              : 'cp-mode-pill'
          }
        >
          {modeLabel}
        </span>
      </div>
    </div>
  )
}
