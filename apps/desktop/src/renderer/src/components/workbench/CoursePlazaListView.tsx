import { useMemo } from 'react'
import type { RecommendedTrainerMode, WorkoutStructureProfile } from '../../../../shared/contracts'
import {
  DEFAULT_PLAZA_LIST_FILTER,
  filterPlazaWorkouts,
  STRUCTURE_PROFILE_OPTIONS,
  type PlazaDifficultyFilter,
  type PlazaDurationFilter,
  type PlazaListFilter,
  type PlazaThemeItem,
  type PlazaWorkout
} from './coursePlazaModel'
import { CoursePlazaWorkoutCard } from './CoursePlazaWorkoutCard'

type Props = {
  workouts: readonly PlazaWorkout[]
  themes: readonly PlazaThemeItem[]
  filter: PlazaListFilter
  onFilterChange(next: PlazaListFilter): void
  activeWorkoutId: string | null
  favoriteIds: ReadonlySet<string>
  completedCounts: ReadonlyMap<string, number>
  onSelectWorkout(workout: PlazaWorkout, chainList: readonly PlazaWorkout[]): void
  onToggleFavorite(workoutId: string): void
}

export function CoursePlazaListView({
  workouts,
  themes,
  filter,
  onFilterChange,
  activeWorkoutId,
  favoriteIds,
  completedCounts,
  onSelectWorkout,
  onToggleFavorite
}: Props) {
  const filtered = useMemo(
    () => filterPlazaWorkouts(workouts, filter, { favoriteIds, completedCounts }),
    [workouts, filter, favoriteIds, completedCounts]
  )

  const patch = (partial: Partial<PlazaListFilter>) => onFilterChange({ ...filter, ...partial })

  return (
    <section className="cp-ls-root" data-testid="plaza-mode-list">
      <div className="cp-ls-controls">
        <div className="cp-ls-cat-rail" role="tablist" aria-label="课程分类">
          <button
            type="button"
            role="tab"
            aria-selected={filter.sectionId === 'ALL'}
            className={filter.sectionId === 'ALL' ? 'cp-ls-cat-chip cp-ls-cat-chip--on' : 'cp-ls-cat-chip'}
            onClick={() => patch({ sectionId: 'ALL' })}
            data-testid="plaza-list-cat-ALL"
          >
            全部<em>{workouts.length}</em>
          </button>
          {themes.map(theme => (
            <button
              key={theme.id}
              type="button"
              role="tab"
              aria-selected={filter.sectionId === theme.id}
              className={filter.sectionId === theme.id ? 'cp-ls-cat-chip cp-ls-cat-chip--on' : 'cp-ls-cat-chip'}
              onClick={() => patch({ sectionId: theme.id })}
              data-testid={`plaza-list-cat-${theme.id}`}
            >
              {theme.name}
              <em>{theme.count}</em>
            </button>
          ))}
        </div>

        <div className="cp-ls-filter-bar">
          <div className="cp-ls-search-wrap">
            <input
              type="search"
              placeholder="课程名 / 30/15 / 爬坡 / 踏频"
              value={filter.search}
              onChange={e => patch({ search: e.target.value })}
              data-testid="course-workout-search"
              aria-label="搜索训练课程"
            />
          </div>

          <select
            className="cp-ls-select"
            value={filter.duration}
            onChange={e => patch({ duration: e.target.value as PlazaDurationFilter })}
            aria-label="按时长筛选"
            data-testid="plaza-filter-duration"
          >
            <option value="">时长</option>
            <option value="le35">≤ 35 分钟</option>
            <option value="m36_60">36–60 分钟</option>
            <option value="m61_90">61–90 分钟</option>
            <option value="gt90">&gt; 90 分钟</option>
          </select>

          <select
            className="cp-ls-select"
            value={filter.difficulty}
            onChange={e => patch({ difficulty: e.target.value as PlazaDifficultyFilter })}
            aria-label="按难度筛选"
            data-testid="plaza-filter-difficulty"
          >
            <option value="">难度</option>
            <option value="1-2">Lv1–2</option>
            <option value="3">Lv3</option>
            <option value="4-5">Lv4–5</option>
          </select>

          <select
            className="cp-ls-select"
            value={filter.trainerMode}
            onChange={e => patch({ trainerMode: e.target.value as '' | RecommendedTrainerMode })}
            aria-label="按控台模式筛选"
            data-testid="plaza-filter-mode"
          >
            <option value="">控台模式</option>
            <option value="erg">ERG</option>
            <option value="resistance">FreeRide</option>
            <option value="either">皆可</option>
          </select>

          <select
            className="cp-ls-select"
            value={filter.structureProfile}
            onChange={e => patch({ structureProfile: e.target.value as '' | WorkoutStructureProfile })}
            aria-label="按结构形态筛选"
            data-testid="plaza-filter-structure"
          >
            <option value="">结构形态</option>
            {STRUCTURE_PROFILE_OPTIONS.map(opt => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>

          <button
            type="button"
            className={filter.unriddenOnly ? 'cp-ls-toggle-chip cp-ls-toggle-chip--on' : 'cp-ls-toggle-chip'}
            onClick={() => patch({ unriddenOnly: !filter.unriddenOnly })}
            aria-pressed={filter.unriddenOnly}
            data-testid="plaza-filter-unridden"
          >
            未骑
          </button>

          <button
            type="button"
            className={filter.favoritesOnly ? 'cp-ls-toggle-chip cp-ls-toggle-chip--on' : 'cp-ls-toggle-chip'}
            onClick={() => patch({ favoritesOnly: !filter.favoritesOnly })}
            aria-pressed={filter.favoritesOnly}
            data-testid="plaza-filter-favorites"
          >
            ★ 收藏
          </button>

          <span className="cp-ls-count" data-testid="plaza-list-count">
            {filtered.length} / {workouts.length}
          </span>
        </div>
      </div>

      <div className="cp-ls-grid" data-testid="course-workout-grid">
        {filtered.length > 0 ? (
          filtered.map(w => (
            <CoursePlazaWorkoutCard
              key={w.id}
              workout={w}
              contextSectionId={filter.sectionId === 'ALL' ? null : filter.sectionId}
              selected={activeWorkoutId === w.id}
              isFavorite={favoriteIds.has(w.id)}
              completedCount={completedCounts.get(w.id) ?? 0}
              onSelect={() => onSelectWorkout(w, filtered)}
              onToggleFavorite={() => onToggleFavorite(w.id)}
            />
          ))
        ) : (
          <div className="cp-empty-state cp-empty-state--grid">
            <span>无匹配课程</span>
            <button
              type="button"
              className="wb-btn-sm"
              onClick={() => onFilterChange(DEFAULT_PLAZA_LIST_FILTER)}
              data-testid="plaza-filter-reset"
            >
              重置筛选
            </button>
          </div>
        )}
      </div>
    </section>
  )
}
