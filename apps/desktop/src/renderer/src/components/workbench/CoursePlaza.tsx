import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { HistorySummary } from '../../../../shared/contracts'
import type { CatalogWorkout } from '../../workoutCatalog'
import {
  aggregateWorkoutHistory,
  buildCollectionItems,
  buildThemeItems,
  CORE_THEME_IDS,
  enrichWorkoutForPlaza,
  formatPlazaDuration,
  getLadderWorkouts,
  getSeriesHeading,
  getWorkoutsForDeck,
  LEFT_BOUNCE_THEME_IDS,
  RIGHT_BOUNCE_COLLECTION_IDS,
  type PlazaCollectionItem,
  type PlazaDeckItem,
  type PlazaDeckKind,
  type PlazaListFilter,
  type PlazaThemeItem,
  type PlazaWorkout
} from './coursePlazaModel'
import { CoursePlazaBounceFan } from './CoursePlazaBounceFan'
import { CoursePlazaLayer2 } from './CoursePlazaLayer2'
import { CoursePlazaListView } from './CoursePlazaListView'
import { CoursePlazaProfileSvg } from './CoursePlazaProfileSvg'
import {
  CoursePlazaWebGLGallery,
  type GalleryScreenRect,
  type WebGLGalleryHandle
} from './CoursePlazaWebGLGallery'
import './coursePlaza.css'

export type PlazaViewMode = 'spatial' | 'list'

type FlipFlightState = {
  item: PlazaDeckItem
  rect: GalleryScreenRect
  landing: boolean
  endRect: GalleryScreenRect | null
}

type Props = {
  workouts: readonly CatalogWorkout[]
  localHistory: readonly HistorySummary[]
  viewMode: PlazaViewMode
  listFilter: PlazaListFilter
  onListFilterChange(next: PlazaListFilter): void
  activeWorkoutId: string | null
  favoriteIds: ReadonlySet<string>
  onToggleFavorite(workoutId: string): void
  onSelectWorkout(workout: CatalogWorkout, chainWorkouts?: readonly CatalogWorkout[]): void
  onOpenPersonalCourses?(): void
  galleryPaused?: boolean
}

const DIAL_TICKS = (() => {
  const cx = 720
  const cy = 1140
  const rOuter = 980
  const lines: Array<{ deg: number; x1: number; y1: number; x2: number; y2: number; major: boolean }> = []
  for (let deg = -48; deg <= 48; deg += 2) {
    const rad = ((deg - 90) * Math.PI) / 180
    const major = deg % 10 === 0
    const len = major ? 18 : 8
    lines.push({
      deg,
      x1: cx + Math.cos(rad) * (rOuter - len),
      y1: cy + Math.sin(rad) * (rOuter - len),
      x2: cx + Math.cos(rad) * rOuter,
      y2: cy + Math.sin(rad) * rOuter,
      major
    })
  }
  return lines
})()

export function CoursePlaza({
  workouts,
  localHistory,
  viewMode,
  listFilter,
  onListFilterChange,
  activeWorkoutId,
  favoriteIds,
  onToggleFavorite,
  onSelectWorkout,
  onOpenPersonalCourses,
  galleryPaused = false
}: Props) {
  const [activeCoreIndex, setActiveCoreIndex] = useState(2) // Default center on 甜区 (matches prototype 2 * STEP)
  const [activeDeck, setActiveDeck] = useState<{ item: PlazaDeckItem; kind: PlazaDeckKind } | null>(null)
  const [isExitingL1, setIsExitingL1] = useState(false)
  const [flyingKey, setFlyingKey] = useState<string | null>(null)
  const [flipFlight, setFlipFlight] = useState<FlipFlightState | null>(null)
  const [personalModalOpen, setPersonalModalOpen] = useState(false)

  const galleryRef = useRef<WebGLGalleryHandle | null>(null)
  const dialGroupRef = useRef<SVGGElement | null>(null)
  const focusDockRef = useRef<HTMLDivElement | null>(null)
  const l2AnchorRef = useRef<HTMLButtonElement | null>(null)
  const drillTimersRef = useRef<Array<ReturnType<typeof setTimeout>>>([])

  const clearDrillTimers = useCallback(() => {
    for (const timer of drillTimersRef.current) clearTimeout(timer)
    drillTimersRef.current = []
  }, [])

  useEffect(() => () => clearDrillTimers(), [clearDrillTimers])

  const plazaWorkouts = useMemo(
    () => workouts.map(enrichWorkoutForPlaza),
    [workouts]
  )

  const historyStats = useMemo(
    () => aggregateWorkoutHistory(localHistory),
    [localHistory]
  )

  const themeItems = useMemo(
    () => buildThemeItems(plazaWorkouts),
    [plazaWorkouts]
  )

  const collectionItems = useMemo(
    () => buildCollectionItems(plazaWorkouts),
    [plazaWorkouts]
  )

  const themeById = useMemo(
    () => new Map(themeItems.map(item => [item.id, item])),
    [themeItems]
  )
  const collectionById = useMemo(
    () => new Map(collectionItems.map(item => [item.id, item])),
    [collectionItems]
  )

  const coreItems = useMemo(
    () => CORE_THEME_IDS.map(id => themeById.get(id)).filter((item): item is PlazaThemeItem => Boolean(item)),
    [themeById]
  )

  const leftBounceItems = useMemo(
    () => LEFT_BOUNCE_THEME_IDS.map(id => themeById.get(id)).filter((item): item is PlazaThemeItem => Boolean(item)),
    [themeById]
  )

  const rightBounceItems = useMemo(
    () => RIGHT_BOUNCE_COLLECTION_IDS.map(id => collectionById.get(id)).filter((item): item is PlazaCollectionItem => Boolean(item)),
    [collectionById]
  )

  const activeCoreTheme = coreItems[activeCoreIndex] ?? coreItems[0]

  const recentWorkout = useMemo(() => {
    if (historyStats.lastRiddenWorkoutId) {
      const found = plazaWorkouts.find(w => w.id === historyStats.lastRiddenWorkoutId)
      if (found) return found
    }
    return plazaWorkouts[0] ?? null
  }, [historyStats.lastRiddenWorkoutId, plazaWorkouts])

  const activeDockData = useMemo(() => {
    if (!activeCoreTheme) return { ladder: [] as PlazaWorkout[], isRealLadder: false }
    const list = getWorkoutsForDeck(plazaWorkouts, activeCoreTheme.id, 'themes')
    return getLadderWorkouts(activeCoreTheme, 'themes', list)
  }, [activeCoreTheme, plazaWorkouts])

  // Keep activeDeck count/steps fresh if catalog sync updates while in Layer 2
  const liveActiveDeck = useMemo(() => {
    if (!activeDeck) return null
    const fresh =
      activeDeck.kind === 'themes'
        ? themeById.get(activeDeck.item.id)
        : collectionById.get(activeDeck.item.id)
    return { item: fresh ?? activeDeck.item, kind: activeDeck.kind }
  }, [activeDeck, themeById, collectionById])

  const handleDialAngleChange = useCallback((deg: number) => {
    dialGroupRef.current?.setAttribute('transform', `rotate(${deg.toFixed(2)} 720 1140)`)
  }, [])

  const handleSelectPlazaWorkout = useCallback(
    (workout: PlazaWorkout, chainList: readonly PlazaWorkout[]) => {
      onSelectWorkout(
        workout.raw,
        chainList.map(w => w.raw)
      )
    },
    [onSelectWorkout]
  )

  const drillIn = useCallback(
    (item: PlazaDeckItem, kind: PlazaDeckKind, startRect: GalleryScreenRect | null) => {
      if (activeDeck || isExitingL1) return
      clearDrillTimers()

      if (!startRect || startRect.width <= 0 || startRect.height <= 0) {
        setActiveDeck({ item, kind })
        return
      }

      setIsExitingL1(true)
      setFlyingKey(`${kind}:${item.id}`)
      setFlipFlight({ item, rect: startRect, landing: false, endRect: null })

      const t1 = setTimeout(() => {
        setIsExitingL1(false)
        setFlyingKey(null)
        setActiveDeck({ item, kind })

        const startLanding = () => {
          const anchor = l2AnchorRef.current
          if (!anchor) {
            setFlipFlight(null)
            return
          }
          const r = anchor.getBoundingClientRect()
          if (r.width <= 0 || r.height <= 0) {
            setFlipFlight(null)
            return
          }
          setFlipFlight(prev =>
            prev
              ? {
                  ...prev,
                  landing: true,
                  endRect: { left: r.left, top: r.top, width: r.width, height: r.height }
                }
              : null
          )
        }

        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(() => requestAnimationFrame(startLanding))
        } else {
          startLanding()
        }

        const t2 = setTimeout(() => {
          setFlipFlight(null)
        }, 440)
        drillTimersRef.current.push(t2)
      }, 85)
      drillTimersRef.current.push(t1)
    },
    [activeDeck, isExitingL1, clearDrillTimers]
  )

  const backToL1 = useCallback(() => {
    clearDrillTimers()
    setFlipFlight(null)
    setIsExitingL1(false)
    setFlyingKey(null)
    setActiveDeck(null)
  }, [clearDrillTimers])

  // Esc key returns Layer 2 -> Layer 1 (only when F2 LaunchModal is NOT open)
  useEffect(() => {
    if (typeof window === 'undefined') return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.key !== 'Escape') return
      if (personalModalOpen) {
        e.preventDefault()
        setPersonalModalOpen(false)
        return
      }
      if (!activeWorkoutId && viewMode === 'spatial' && activeDeck) {
        e.preventDefault()
        backToL1()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [personalModalOpen, activeWorkoutId, viewMode, activeDeck, backToL1])

  if (viewMode === 'list') {
    return (
      <div className="cp-root" data-testid="course-plaza-root" data-plaza-mode="list">
        <CoursePlazaListView
          workouts={plazaWorkouts}
          themes={themeItems}
          filter={listFilter}
          onFilterChange={onListFilterChange}
          activeWorkoutId={activeWorkoutId}
          favoriteIds={favoriteIds}
          completedCounts={historyStats.completedCounts}
          onSelectWorkout={handleSelectPlazaWorkout}
          onToggleFavorite={onToggleFavorite}
        />
      </div>
    )
  }

  let nextAssigned = false

  return (
    <div className="cp-root" data-testid="course-plaza-root" data-plaza-mode="spatial">
      {!liveActiveDeck ? (
        <div
          className={isExitingL1 ? 'cp-l1 is-exiting' : 'cp-l1'}
          data-testid="plaza-layer1"
        >
          {/* Atmospheric Halo & Concentric Chronometer Arc Dial */}
          <div
            className="cp-ambient-halo"
            style={{ '--halo-accent': activeCoreTheme?.accent ?? '#2B90D9' } as React.CSSProperties}
            aria-hidden="true"
          />
          <svg
            className="cp-dial-svg"
            viewBox="0 0 1440 720"
            preserveAspectRatio="xMidYMid slice"
            aria-hidden="true"
          >
            <g ref={dialGroupRef} transform="rotate(0 720 1140)">
              <circle
                cx={720}
                cy={1140}
                r={980}
                fill="none"
                stroke="currentColor"
                strokeOpacity={0.075}
                strokeWidth={1}
              />
              <circle
                cx={720}
                cy={1140}
                r={820}
                fill="none"
                stroke="currentColor"
                strokeOpacity={0.055}
                strokeWidth={1}
                strokeDasharray="4 8"
              />
              {DIAL_TICKS.map(tick => (
                <line
                  key={tick.deg}
                  x1={tick.x1.toFixed(1)}
                  y1={tick.y1.toFixed(1)}
                  x2={tick.x2.toFixed(1)}
                  y2={tick.y2.toFixed(1)}
                  stroke="currentColor"
                  strokeOpacity={tick.major ? 0.14 : 0.065}
                  strokeWidth={tick.major ? 1.5 : 1}
                />
              ))}
            </g>
          </svg>

          {/* Top-Left & Top-Right Lightweight Wings */}
          <div className="cp-wings">
            <button
              type="button"
              className="cp-wing-card cp-wing-card--left"
              onClick={() => {
                if (onOpenPersonalCourses) {
                  onOpenPersonalCourses()
                } else {
                  setPersonalModalOpen(true)
                }
              }}
              data-testid="plaza-wing-personal"
            >
              <span className="cp-wing-icon">＋</span>
              <div className="cp-wing-card__body">
                <div className="cp-wing-card__title">个人课程</div>
                <div className="cp-wing-tags">
                  <span>.ZWO</span>
                  <span>.ERG</span>
                  <span>.MRC</span>
                </div>
              </div>
            </button>

            {recentWorkout && (
              <button
                type="button"
                className="cp-wing-card cp-wing-card--right"
                onClick={() => handleSelectPlazaWorkout(recentWorkout, [recentWorkout])}
                data-testid="plaza-wing-recent"
              >
                <div className="cp-wing-wave">
                  <CoursePlazaProfileSvg
                    steps={recentWorkout.steps}
                    width={72}
                    height={28}
                    compact
                    showFtpLine={false}
                  />
                </div>
                <div className="cp-wing-card__body">
                  <div className="cp-wing-meta">
                    再次重温 · {formatPlazaDuration(recentWorkout.durationSeconds)}
                  </div>
                  <div className="cp-wing-card__title">{recentWorkout.displayName}</div>
                </div>
                <span className="cp-wing-play" aria-hidden="true">
                  ▶
                </span>
              </button>
            )}
          </div>

          {/* Central WebGL Circular Gallery (6 Core Energy Systems) */}
          <CoursePlazaWebGLGallery
            ref={galleryRef}
            items={coreItems}
            workouts={plazaWorkouts}
            completedCounts={historyStats.completedCounts}
            paused={Boolean(liveActiveDeck) || galleryPaused}
            activeIndex={activeCoreIndex}
            onActiveIndexChange={setActiveCoreIndex}
            onDialAngleChange={handleDialAngleChange}
            onSelectTheme={(item, rect) => drillIn(item, 'themes', rect)}
          />

          {/* Unified 3-Part Base: Left Bounce Fan | Center Live Focus Dock | Right Bounce Fan */}
          <div className="cp-base">
            <div className="cp-cluster cp-cluster--left">
              <CoursePlazaBounceFan
                items={leftBounceItems}
                kind="themes"
                lightVariant={false}
                spreadX={76}
                rotStep={8.2}
                pushDist={40}
                flyingId={flyingKey}
                onSelect={(item, kind, rect) => drillIn(item, kind, rect)}
              />
            </div>

            {activeCoreTheme && (
              <div
                className="cp-focus-dock"
                ref={focusDockRef}
                style={{ '--dock-accent': activeCoreTheme.accent } as React.CSSProperties}
                data-testid="plaza-focus-dock"
              >
                <div className="cp-focus-dock__bar" />
                <div className="cp-dock-head">
                  <span className="cp-dock-id">
                    <span className="cp-dock-name" data-testid="plaza-focus-dock-title">
                      {getSeriesHeading(activeCoreTheme)}
                    </span>
                  </span>
                  <button
                    type="button"
                    className="cp-dock-enter"
                    onClick={() => {
                      const rect =
                        galleryRef.current?.getCenterCardRect() ??
                        focusDockRef.current?.getBoundingClientRect() ??
                        null
                      drillIn(
                        activeCoreTheme,
                        'themes',
                        rect ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height } : null
                      )
                    }}
                    data-testid="plaza-focus-dock-enter"
                  >
                    全部 {activeCoreTheme.count} 节 ↗
                  </button>
                </div>

                <div className="cp-rungs" data-testid="plaza-focus-rungs">
                  {Array.from({ length: 5 }, (_, idx) => {
                    const w = activeDockData.ladder[idx]
                    const tierCode = w?.goldenTier ?? `V${idx + 1}`
                    const done = w ? (historyStats.completedCounts.get(w.id) ?? 0) > 0 : false
                    const isNext = Boolean(w) && !done && !nextAssigned
                    if (isNext) nextAssigned = true
                    const dotCls = done
                      ? 'cp-rung__dot cp-rung__dot--done'
                      : isNext
                        ? 'cp-rung__dot cp-rung__dot--next'
                        : 'cp-rung__dot'

                    return (
                      <button
                        key={w?.id ?? `slot-${idx}`}
                        type="button"
                        className={isNext ? 'cp-rung cp-rung--next' : 'cp-rung'}
                        disabled={!w}
                        onClick={() => {
                          if (w) handleSelectPlazaWorkout(w, activeDockData.ladder)
                        }}
                        data-testid={`plaza-focus-rung-${tierCode}`}
                      >
                        <span className="cp-rung__top">
                          <span className={dotCls} />
                          <span>{tierCode}</span>
                        </span>
                        <span className="cp-rung__sub">
                          {w ? w.coreStructure || formatPlazaDuration(w.durationSeconds) : '—'}
                        </span>
                      </button>
                    )
                  })}
                </div>

                <div className="cp-dock-dots" role="tablist" aria-label="核心能力切换">
                  {coreItems.map((it, idx) => (
                    <button
                      key={it.id}
                      type="button"
                      role="tab"
                      aria-selected={idx === activeCoreIndex}
                      className={idx === activeCoreIndex ? 'cp-gl-dot cp-gl-dot--on' : 'cp-gl-dot'}
                      style={{ '--dot-accent': it.accent } as React.CSSProperties}
                      aria-label={it.name}
                      onClick={() => {
                        setActiveCoreIndex(idx)
                        galleryRef.current?.snapToIndex(idx)
                      }}
                      data-testid={`plaza-dot-${it.id}`}
                    />
                  ))}
                </div>
              </div>
            )}

            <div className="cp-cluster cp-cluster--right">
              <CoursePlazaBounceFan
                items={rightBounceItems}
                kind="collections"
                lightVariant
                spreadX={64}
                rotStep={7.0}
                pushDist={38}
                flyingId={flyingKey}
                onSelect={(item, kind, rect) => drillIn(item, kind, rect)}
              />
            </div>
          </div>
        </div>
      ) : (
        <CoursePlazaLayer2
          item={liveActiveDeck.item}
          kind={liveActiveDeck.kind}
          workouts={plazaWorkouts}
          activeWorkoutId={activeWorkoutId}
          favoriteIds={favoriteIds}
          completedCounts={historyStats.completedCounts}
          anchorHidden={Boolean(flipFlight)}
          anchorRef={l2AnchorRef}
          onBack={backToL1}
          onSelectWorkout={handleSelectPlazaWorkout}
          onToggleFavorite={onToggleFavorite}
        />
      )}

      {/* Shared-Element FLIP Transition Ghost Layer (~430ms) */}
      {flipFlight && (
        <div className="cp-flip-layer" aria-hidden="true">
          <div
            className="cp-flip-poster-ghost"
            style={{
              '--theme-accent': flipFlight.item.accent,
              left: `${(flipFlight.landing && flipFlight.endRect ? flipFlight.endRect.left : flipFlight.rect.left).toFixed(1)}px`,
              top: `${(flipFlight.landing && flipFlight.endRect ? flipFlight.endRect.top : flipFlight.rect.top).toFixed(1)}px`,
              width: `${(flipFlight.landing && flipFlight.endRect ? flipFlight.endRect.width : flipFlight.rect.width).toFixed(1)}px`,
              height: `${(flipFlight.landing && flipFlight.endRect ? flipFlight.endRect.height : flipFlight.rect.height).toFixed(1)}px`,
              borderRadius: flipFlight.landing ? '14px' : '18px',
              transition: flipFlight.landing ? 'all 430ms cubic-bezier(0.22, 1, 0.36, 1)' : 'none'
            } as React.CSSProperties}
          >
            <div className="cp-flip-poster-ghost__bar" style={{ background: flipFlight.item.accent }} />
            <div className="cp-flip-poster-ghost__top">
              <span>{flipFlight.item.num}</span>
              <span>{flipFlight.item.count} 节</span>
            </div>
            <div className="cp-flip-poster-ghost__name">{flipFlight.item.name}</div>
            <div className="cp-flip-poster-ghost__wave">
              <CoursePlazaProfileSvg steps={flipFlight.item.repSteps} width={200} height={46} compact showFtpLine={false} />
            </div>
          </div>
        </div>
      )}

      {/* Personal Courses Modal (.ZWO / .ERG / .MRC Entry) */}
      {personalModalOpen && (
        <div
          className="cp-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="个人课程"
          onClick={() => setPersonalModalOpen(false)}
          data-testid="plaza-personal-modal"
        >
          <div className="cp-modal" onClick={e => e.stopPropagation()}>
            <div className="cp-modal__head">
              <span>个人课程</span>
              <button
                type="button"
                className="wb-icon-btn"
                onClick={() => setPersonalModalOpen(false)}
                aria-label="关闭个人课程"
                data-testid="plaza-personal-close"
              >
                ✕
              </button>
            </div>
            <div className="cp-modal__grid">
              <div className="cp-modal__card">
                <div className="cp-modal__icon">＋</div>
                <div className="cp-modal__title">自建结构化课程</div>
                <div className="cp-wing-tags">
                  <span>FTP 区间</span>
                  <span>踏频</span>
                  <span>ERG / FreeRide</span>
                </div>
              </div>
              <div className="cp-modal__card">
                <div className="cp-modal__icon">↑</div>
                <div className="cp-modal__title">导入外部文件</div>
                <div className="cp-wing-tags">
                  <span>.ZWO</span>
                  <span>.ERG</span>
                  <span>.MRC</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
