import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import {
  formatPlazaDuration,
  getChapterGroups,
  getLadderWorkouts,
  getPocketTierLabel,
  getSeriesHeading,
  getWorkoutsForDeck,
  zoneColorForRatio,
  type PlazaDeckItem,
  type PlazaDeckKind,
  type PlazaWorkout
} from './coursePlazaModel'
import { CoursePlazaProfileSvg } from './CoursePlazaProfileSvg'
import { CoursePlazaWorkoutCard } from './CoursePlazaWorkoutCard'

type Props = {
  item: PlazaDeckItem
  kind: PlazaDeckKind
  workouts: readonly PlazaWorkout[]
  activeWorkoutId: string | null
  favoriteIds: ReadonlySet<string>
  completedCounts: ReadonlyMap<string, number>
  anchorHidden?: boolean
  anchorRef?: RefObject<HTMLButtonElement | null>
  onBack(): void
  onSelectWorkout(workout: PlazaWorkout, chainList: readonly PlazaWorkout[]): void
  onToggleFavorite(workoutId: string): void
}

export function CoursePlazaLayer2({
  item,
  kind,
  workouts,
  activeWorkoutId,
  favoriteIds,
  completedCounts,
  anchorHidden = false,
  anchorRef,
  onBack,
  onSelectWorkout,
  onToggleFavorite
}: Props) {
  const [activeGroup, setActiveGroup] = useState('ALL')
  const [pocketHover, setPocketHover] = useState(-1)
  const [pocketDeckHeight, setPocketDeckHeight] = useState(360)
  const pocketRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    setActiveGroup('ALL')
    setPocketHover(-1)
  }, [item.id, kind])

  useEffect(() => {
    const el = pocketRef.current
    if (!el) return
    const sync = () => {
      if (el.clientHeight > 0) setPocketDeckHeight(el.clientHeight)
    }
    sync()
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(sync)
      ro.observe(el)
      return () => ro.disconnect()
    }
    window.addEventListener('resize', sync)
    return () => window.removeEventListener('resize', sync)
  }, [])

  const allWorkouts = useMemo(
    () => getWorkoutsForDeck(workouts, item.id, kind),
    [workouts, item.id, kind]
  )

  const { ladder, isRealLadder } = useMemo(
    () => getLadderWorkouts(item, kind, allWorkouts),
    [item, kind, allWorkouts]
  )

  const rightPool = useMemo(() => {
    if (!isRealLadder) return allWorkouts
    const ladderIds = new Set(ladder.map(w => w.id))
    return allWorkouts.filter(w => !ladderIds.has(w.id))
  }, [allWorkouts, isRealLadder, ladder])

  const chapters = useMemo(
    () => getChapterGroups(item, kind, rightPool),
    [item, kind, rightPool]
  )

  const visibleChapters = useMemo(
    () => (activeGroup === 'ALL' ? chapters : chapters.filter(ch => ch.name === activeGroup)),
    [activeGroup, chapters]
  )

  const flatVisibleWorkouts = useMemo(
    () => visibleChapters.flatMap(ch => ch.workouts),
    [visibleChapters]
  )

  const drawnIdx = useMemo(
    () => (activeWorkoutId ? ladder.findIndex(w => w.id === activeWorkoutId) : -1),
    [activeWorkoutId, ladder]
  )

  const doneCount = ladder.filter(w => (completedCounts.get(w.id) ?? 0) > 0).length
  const pitch =
    ladder.length > 1
      ? Math.min(52, Math.max(36, Math.floor((pocketDeckHeight - 138) / (ladder.length - 1))))
      : 52
  const activeFocus = drawnIdx >= 0 ? drawnIdx : pocketHover

  return (
    <div className="cp-l2" data-testid="plaza-layer2">
      <aside className="cp-left-col">
        <button
          ref={anchorRef}
          type="button"
          className="cp-anchor-card"
          style={{
            '--theme-accent': item.accent,
            opacity: anchorHidden ? 0 : 1
          } as React.CSSProperties}
          onClick={onBack}
          data-testid="plaza-l2-anchor-back"
        >
          <div className="cp-anchor-card__bar" />
          <div className="cp-anchor-card__top">
            <span className="cp-anchor-card__back">← 广场</span>
            <span>{allWorkouts.length} 节</span>
          </div>
          <div className="cp-anchor-card__row">
            <span className="cp-anchor-card__name">{item.name}</span>
            <span className="cp-anchor-card__wave">
              <CoursePlazaProfileSvg steps={item.repSteps} width={110} height={32} compact showFtpLine={false} />
            </span>
          </div>
        </button>

        <div className="cp-pocket-head" data-testid="plaza-pocket-head">
          <span>{getSeriesHeading(item)}</span>
          <span>
            {doneCount} / {ladder.length}
          </span>
        </div>

        <div
          className="cp-pocket-deck"
          ref={pocketRef}
          onPointerLeave={() => setPocketHover(-1)}
          data-testid="plaza-pocket-deck"
        >
          {ladder.length === 0 ? (
            <div className="cp-pocket-empty">暂无课程</div>
          ) : (
            ladder.map((w, idx) => {
              const done = (completedCounts.get(w.id) ?? 0) > 0
              const tierLabel = getPocketTierLabel(item, isRealLadder, w, idx)
              const isDrawn = idx === drawnIdx
              const isPeek = !isDrawn && idx === pocketHover
              const isBottom = idx === ladder.length - 1
              const isDimmed = drawnIdx >= 0 && !isDrawn && !isPeek

              let y = idx * pitch
              let x = 0
              let z = idx * 2
              let ry = 0
              let sc = 1
              if (isDrawn) {
                x = 24
                y -= 10
                z = 42
                ry = -5.5
                sc = 1.035
              } else if (isPeek) {
                y -= 16
                z = 22
                sc = 1.015
              } else if (activeFocus >= 0 && idx > activeFocus) {
                y += 52
              } else if (drawnIdx >= 0 && idx < drawnIdx) {
                z = -12
                sc = 0.985
              }

              return (
                <button
                  key={w.id}
                  type="button"
                  className={[
                    'cp-pocket-card',
                    isDrawn ? 'is-drawn' : '',
                    isPeek ? 'is-peek' : '',
                    isBottom ? 'is-bottom' : '',
                    isDimmed ? 'is-dimmed' : ''
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  style={{
                    '--tier-color': zoneColorForRatio(w.intensityFactor),
                    zIndex: isDrawn ? 40 : isPeek ? 30 : idx + 2,
                    transform: `translate3d(${x}px, ${y}px, ${z}px) rotateY(${ry}deg) scale(${sc})`
                  } as React.CSSProperties}
                  onPointerEnter={() => setPocketHover(idx)}
                  onClick={() => onSelectWorkout(w, ladder)}
                  data-testid={`plaza-pocket-card-${w.id}`}
                >
                  <div className="cp-pocket-card__flash" />
                  <div className="cp-pocket-card__top">
                    <span className="cp-tier-tag">{tierLabel}</span>
                    <span className="cp-pocket-card__stat-wrap">
                      {done && <span className="cp-tier-check">✓</span>}
                      <span className="cp-pocket-card__stat">
                        {formatPlazaDuration(w.durationSeconds)} · 负荷 {Math.round(w.trainingLoad)}
                      </span>
                    </span>
                  </div>
                  <div className="cp-pocket-card__reveal">
                    <div className="cp-pocket-card__title">{w.displayName}</div>
                    <div className="cp-pocket-card__bottom">
                      <div className="cp-pocket-card__wave">
                        <CoursePlazaProfileSvg steps={w.steps} width={170} height={28} compact showFtpLine={false} />
                      </div>
                      {w.coreStructure && <span className="cp-pocket-card__core">{w.coreStructure}</span>}
                    </div>
                  </div>
                </button>
              )
            })
          )}
        </div>
      </aside>

      <div className="cp-right-col">
        <div className="cp-right-bar">
          <div className="cp-group-pills" role="tablist" aria-label="子课组">
            <button
              type="button"
              role="tab"
              aria-selected={activeGroup === 'ALL'}
              className={activeGroup === 'ALL' ? 'cp-grp-pill cp-grp-pill--on' : 'cp-grp-pill'}
              onClick={() => setActiveGroup('ALL')}
              data-testid="plaza-group-pill-ALL"
            >
              全部<em>{rightPool.length}</em>
            </button>
            {chapters.map(ch => (
              <button
                key={ch.name}
                type="button"
                role="tab"
                aria-selected={activeGroup === ch.name}
                className={activeGroup === ch.name ? 'cp-grp-pill cp-grp-pill--on' : 'cp-grp-pill'}
                onClick={() => setActiveGroup(ch.name)}
                data-testid={`plaza-group-pill-${ch.name}`}
              >
                {ch.name}
                <em>{ch.workouts.length}</em>
              </button>
            ))}
          </div>
        </div>

        <div className="cp-right-scroll" data-testid="plaza-l2-chapters">
          {visibleChapters.length === 0 ? (
            <div className="cp-empty-state">
              <span>{allWorkouts.length === 0 ? '当前目录暂无此分类课程' : '全部课程已收录于左侧精选阶梯'}</span>
            </div>
          ) : (
            visibleChapters.map(ch => (
              <section key={ch.name} className="cp-chapter">
                <div className="cp-chapter__head">
                  <span className="cp-chapter__title">
                    {ch.name}
                    <em>{ch.workouts.length}</em>
                  </span>
                </div>
                <div className="cp-card-grid">
                  {ch.workouts.map(w => (
                    <CoursePlazaWorkoutCard
                      key={w.id}
                      workout={w}
                      contextSectionId={kind === 'themes' ? item.id : null}
                      selected={activeWorkoutId === w.id}
                      isFavorite={favoriteIds.has(w.id)}
                      completedCount={completedCounts.get(w.id) ?? 0}
                      onSelect={() => onSelectWorkout(w, flatVisibleWorkouts)}
                      onToggleFavorite={() => onToggleFavorite(w.id)}
                    />
                  ))}
                </div>
              </section>
            ))
          )}
        </div>
      </div>
    </div>
  )
}
