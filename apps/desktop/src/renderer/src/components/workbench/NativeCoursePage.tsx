import { useEffect, useState } from 'react'
import type { CatalogStatus, HistorySummary } from '../../../../shared/contracts'
import { workoutCatalogClient, type CatalogWorkout } from '../../workoutCatalog'
import { defaultWorkoutQuery } from '../WorkoutFilters'
import { CoursePlaza, type PlazaViewMode } from './CoursePlaza'
import { DEFAULT_PLAZA_LIST_FILTER, type PlazaListFilter } from './coursePlazaModel'
import type { LaunchDrawerTarget } from './workbenchTypes'
import { IconRefresh } from './WorkbenchIcons'

const EMPTY_FAVORITES: ReadonlySet<string> = new Set()

export type NativeCoursePageProps = {
  localHistory: HistorySummary[]
  online: boolean
  activeDrawer: LaunchDrawerTarget | null
  favoriteIds?: ReadonlySet<string>
  onToggleFavorite?(workoutId: string): void
  onSelectWorkout(workout: CatalogWorkout, chainWorkouts?: readonly CatalogWorkout[]): void
  onOpenPersonalCourses?(): void
  initialWorkouts?: readonly CatalogWorkout[]
  initialPlazaMode?: PlazaViewMode
  galleryPaused?: boolean
}

export function NativeCoursePage({
  localHistory,
  online,
  activeDrawer,
  favoriteIds = EMPTY_FAVORITES,
  onToggleFavorite,
  onSelectWorkout,
  onOpenPersonalCourses,
  initialWorkouts,
  initialPlazaMode = 'spatial',
  galleryPaused = false
}: NativeCoursePageProps) {
  const [workouts, setWorkouts] = useState<CatalogWorkout[]>(() => (initialWorkouts ? [...initialWorkouts] : []))
  const [catalogStatus, setCatalogStatus] = useState<CatalogStatus | null>(null)
  const [catalogChange, setCatalogChange] = useState(0)
  const [plazaViewMode, setPlazaViewMode] = useState<PlazaViewMode>(initialPlazaMode)
  const [listFilter, setListFilter] = useState<PlazaListFilter>(DEFAULT_PLAZA_LIST_FILTER)

  // Query full local workout catalog for Course Plaza (Spatial + List)
  useEffect(() => {
    if (initialWorkouts) return
    let active = true
    void workoutCatalogClient
      .query(defaultWorkoutQuery)
      .then(items => {
        if (active) setWorkouts(items)
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [catalogChange, initialWorkouts])

  // Subscribe to catalog sync status
  useEffect(() => {
    if (typeof window === 'undefined' || !window.cycleStopDesktop?.catalogStatus) return
    let active = true
    let seen = false
    const onStatus = (status: CatalogStatus) => {
      seen = true
      if (active) setCatalogStatus(status)
    }
    const stopStatus = workoutCatalogClient.onStatus(onStatus)
    const stopUpdated = workoutCatalogClient.onUpdated(status => {
      onStatus(status)
      if (active) setCatalogChange(v => v + 1)
    })
    void workoutCatalogClient
      .status()
      .then(status => {
        if (active && !seen) onStatus(status)
      })
      .catch(() => undefined)
    return () => {
      active = false
      stopStatus()
      stopUpdated()
    }
  }, [])

  const activeWorkoutId = activeDrawer?.kind === 'workout' ? activeDrawer.workout.id : null
  const favEntryActive = plazaViewMode === 'list' && listFilter.favoritesOnly

  const handleToggleFavEntry = () => {
    if (favEntryActive) {
      setListFilter(prev => ({ ...prev, favoritesOnly: false }))
    } else {
      setListFilter(prev => ({ ...prev, favoritesOnly: true }))
      setPlazaViewMode('list')
    }
  }

  const handleSelectPlazaMode = (mode: PlazaViewMode) => {
    setListFilter(prev => (prev.favoritesOnly ? { ...prev, favoritesOnly: false } : prev))
    setPlazaViewMode(mode)
  }

  return (
    <div className="wb-course wb-course--plaza cs-channel-courses" data-testid="native-course-page">
      <header className="wb-subbar cs-channel-subbar">
        <div className="cs-channel-subbar__left">
          <h1 className="cs-channel-title">课程</h1>

          <div
            className="wb-view-toggle"
            role="group"
            aria-label="课程浏览模式"
            data-testid="course-plaza-mode-switch"
          >
            <button
              type="button"
              className={plazaViewMode === 'spatial' ? 'wb-view-btn wb-view-btn--on' : 'wb-view-btn'}
              onClick={() => handleSelectPlazaMode('spatial')}
              aria-pressed={plazaViewMode === 'spatial'}
              data-testid="course-mode-spatial"
            >
              空间探索
            </button>
            <button
              type="button"
              className={plazaViewMode === 'list' ? 'wb-view-btn wb-view-btn--on' : 'wb-view-btn'}
              onClick={() => handleSelectPlazaMode('list')}
              aria-pressed={plazaViewMode === 'list'}
              data-testid="course-mode-list"
            >
              列表筛选
            </button>
          </div>
        </div>

        <div className="wb-subbar__right cs-channel-subbar__right">
          <button
            type="button"
            className={favEntryActive ? 'cp-fav-entry cp-fav-entry--on' : 'cp-fav-entry'}
            onClick={handleToggleFavEntry}
            aria-pressed={favEntryActive}
            data-testid="course-fav-entry-btn"
          >
            <span>★ 收藏</span>
            <em className="cp-count-badge" data-testid="course-fav-count">
              {favoriteIds.size}
            </em>
          </button>

          <button
            type="button"
            className="wb-btn-sm"
            disabled={!online || !catalogStatus?.canSync || catalogStatus.lastSyncStatus === 'syncing'}
            onClick={() => void workoutCatalogClient.sync().catch(() => undefined)}
            data-testid="course-catalog-sync-btn"
          >
            <IconRefresh size={12} />
            <span>{catalogStatus?.lastSyncStatus === 'syncing' ? '同步中…' : '检查更新'}</span>
          </button>
        </div>
      </header>

      <CoursePlaza
        workouts={workouts}
        localHistory={localHistory}
        viewMode={plazaViewMode}
        listFilter={listFilter}
        onListFilterChange={setListFilter}
        activeWorkoutId={activeWorkoutId}
        favoriteIds={favoriteIds}
        onToggleFavorite={id => onToggleFavorite?.(id)}
        onSelectWorkout={onSelectWorkout}
        onOpenPersonalCourses={onOpenPersonalCourses}
        galleryPaused={galleryPaused}
      />
    </div>
  )
}
