import { useEffect, useMemo, useRef, useState } from 'react'
import type { HistorySummary, HomeHeroArtPreference, PlannedWorkoutItem } from '../../../../shared/contracts'
import type { CatalogSegment } from '../../../../shared/segmentContracts'
import { resolveEffectiveFtp } from '../../../../shared/effectiveFtp'
import { buildInlineCatalogWorkout } from '../../../../shared/plannedWorkoutInline'
import type { useAccountFacts } from '../accountFacts'
import {
  BRAND_ASSETS,
  getSceneArt,
  resolveSceneVisualId,
  type SceneBadgeId
} from '../../assets/design-v2/sceneVisualRegistry'
import { formatDuration } from '../../formatDuration'
import { WorkoutThumbnail } from '../../WorkoutThumbnail'
import { toCatalogWorkoutView, workoutCatalogClient, type CatalogWorkout } from '../../workoutCatalog'
import { defaultWorkoutQuery } from '../WorkoutFilters'
import {
  buildSevenDaySchedule,
  formatHomeChineseDate,
  formatNextPlanPreviewLine,
  formatWeightLabel,
  groupSegmentsByScene,
  isPlannedItemCompleted,
  isPlannedItemReplacedGroupRide,
  localTodayDateKey,
  normalizeHomeHeroArt,
  resolveHomeSlotBadge,
  SCENE_METADATA,
  selectNextUpcomingTrainingPlanWorkout,
  selectTodayPlannedWorkouts,
  type CourseSubTab,
  type WorkbenchTab
} from './workbenchTypes'
import {
  IconArrowRight,
  IconArrowUpRight,
  IconChevronLeft,
  IconChevronRight,
  IconClock,
  IconMountain,
  IconPlay,
  IconX
} from './WorkbenchIcons'

const HOME_ART_STORAGE_KEY = 'cyclestop.homeHeroArt'
const FOCUS_SYNC_COOLDOWN_MS = 3_000
const REVISIT_FALLBACK_SCENES: readonly SceneBadgeId[] = ['longjing', 'sayram', 'miaofengshan', 'alpe-dhuez']

function readStoredHeroArt(): HomeHeroArtPreference {
  try {
    const v = typeof localStorage !== 'undefined' ? localStorage.getItem(HOME_ART_STORAGE_KEY) : null
    return normalizeHomeHeroArt(v)
  } catch {
    return 'studio-v2'
  }
}

function resolveHeroImage(pref: HomeHeroArtPreference): { src: string; alt: string } {
  if (pref === 'dawn-road') {
    return { src: BRAND_ASSETS.homeDawnRoadHero, alt: '云海盘山拂晓' }
  }
  if (pref === 'studio-classic') {
    return { src: BRAND_ASSETS.homeStudioHero, alt: '经典骑手画室' }
  }
  return { src: BRAND_ASSETS.homeStudioV2Hero, alt: '建筑日光画室' }
}

function formatShortHistoryDate(iso: string): string {
  const ts = Date.parse(iso)
  if (!Number.isFinite(ts)) return '近期骑行'
  const dt = new Date(ts)
  return `${dt.getMonth() + 1}月${dt.getDate()}日`
}

export function formatPlanProgressEyebrow(item: PlannedWorkoutItem): string | null {
  const tp = item.trainingPlan
  if (!tp) return null
  const title = tp.planTitle.trim()
  const progress = `第 ${tp.weekIndex}/${tp.totalWeeks} 周`
  return title ? `${title} · ${progress}` : progress
}

export type TodayQuickDrawerKind = null | 'segments' | 'revisit'

export type NativeHomePageProps = {
  account: ReturnType<typeof useAccountFacts>
  online: boolean
  isActivityActive: boolean
  localHistory: HistorySummary[]
  pendingUploadCount: number
  planRefreshToken: number
  segments?: CatalogSegment[]
  onResumeActivity(): void
  onOpenWorkoutDrawer(workout: CatalogWorkout, plannedWorkoutId?: string): void
  onOpenSegmentLaunch?(sceneId: SceneBadgeId, initialSegmentId?: string): void
  onOpenLocalHistory?(): void
  onRequestLogin?(): void
  onQuickDrawerOpenChange?(open: boolean): void
  onNavigateTab(tab: WorkbenchTab, subPath?: string): void
  onNavigateCourse(subTab: CourseSubTab): void
  initialPlannedItems?: PlannedWorkoutItem[]
  initialMatchedWorkout?: CatalogWorkout | null
  todayKey?: string
  skinHeroUrl?: string | null
  skinScrimGradient?: string | null
  skinHeroAlt?: string | null
  skinHeroTone?: 'light' | 'dark'
  skinPackId?: string | null
}

export function NativeHomePage({
  account,
  online,
  isActivityActive,
  localHistory,
  pendingUploadCount,
  planRefreshToken,
  segments = [],
  onResumeActivity,
  onOpenWorkoutDrawer,
  onOpenSegmentLaunch,
  onOpenLocalHistory,
  onRequestLogin,
  onQuickDrawerOpenChange,
  onNavigateTab,
  onNavigateCourse,
  initialPlannedItems,
  initialMatchedWorkout,
  todayKey,
  skinHeroUrl = null,
  skinScrimGradient = null,
  skinHeroAlt = null,
  skinHeroTone,
  skinPackId = null
}: NativeHomePageProps) {
  const [plannedItems, setPlannedItems] = useState<PlannedWorkoutItem[]>(() => initialPlannedItems ?? [])
  const [matchedMap, setMatchedMap] = useState<Record<string, CatalogWorkout>>(() => {
    if (!initialMatchedWorkout || !initialPlannedItems?.length) return {}
    const first = selectTodayPlannedWorkouts(initialPlannedItems, todayKey ?? localTodayDateKey())[0]
    return first ? { [first.id]: initialMatchedWorkout } : {}
  })
  const [quickDrawer, setQuickDrawer] = useState<TodayQuickDrawerKind>(null)
  const [featuredWorkouts, setFeaturedWorkouts] = useState<CatalogWorkout[]>([])
  const [slideIndex, setSlideIndex] = useState(0)
  const [dragOffsetPx, setDragOffsetPx] = useState(0)
  const [isDraggingDeck, setIsDraggingDeck] = useState(false)

  const lastFocusSyncAtRef = useRef(0)
  const deckViewportRef = useRef<HTMLDivElement | null>(null)
  const wheelLockRef = useRef(false)
  const dragRef = useRef<{
    pointerId: number
    startX: number
    startY: number
    lastX: number
    lastTime: number
    velocityX: number
    dragging: boolean
    lockedVertical: boolean
  } | null>(null)

  const resolvedTodayKey = todayKey ?? localTodayDateKey()
  const todayPlans = useMemo(
    () => selectTodayPlannedWorkouts(plannedItems, resolvedTodayKey),
    [plannedItems, resolvedTodayKey]
  )
  const clampedSlideIndex = todayPlans.length > 0 ? Math.min(slideIndex, todayPlans.length - 1) : 0
  const activeTodayPlan = todayPlans[clampedSlideIndex] ?? null

  const nextUpcomingPlan = useMemo(
    () => (todayPlans.length > 0 ? null : selectNextUpcomingTrainingPlanWorkout(plannedItems, resolvedTodayKey)),
    [plannedItems, todayPlans.length, resolvedTodayKey]
  )
  const sevenDaySchedule = useMemo(
    () => buildSevenDaySchedule(plannedItems, resolvedTodayKey),
    [plannedItems, resolvedTodayKey]
  )

  const heroArtPref: HomeHeroArtPreference = useMemo(
    () =>
      account.preferences.homeHeroArt
        ? normalizeHomeHeroArt(account.preferences.homeHeroArt)
        : readStoredHeroArt(),
    [account.preferences.homeHeroArt]
  )
  const fallbackHeroVisual = resolveHeroImage(heroArtPref)
  const heroVisual = skinHeroUrl
    ? { src: skinHeroUrl, alt: skinHeroAlt || fallbackHeroVisual.alt }
    : fallbackHeroVisual

  // Notify parent shell when quick-pick drawers open so D1 radial fab fades cleanly
  useEffect(() => {
    onQuickDrawerOpenChange?.(quickDrawer !== null)
    return () => {
      if (quickDrawer !== null) onQuickDrawerOpenChange?.(false)
    }
  }, [quickDrawer, onQuickDrawerOpenChange])

  // Close quick drawer on Escape
  useEffect(() => {
    if (!quickDrawer || typeof window === 'undefined') return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault()
        setQuickDrawer(null)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [quickDrawer])

  // 0ms local cache first, silent background sync when logged in & online, plus window focus refresh
  useEffect(() => {
    let active = true
    const desktop = typeof window !== 'undefined' ? window.cycleStopDesktop : undefined
    if (!desktop?.plannedWorkoutsGetCached) return

    const syncFromCloud = () => {
      if (account.identity.status !== 'ready' || !online || !desktop.plannedWorkoutsSync) return
      void desktop
        .plannedWorkoutsSync()
        .then(snapshot => {
          if (!active || !snapshot) return
          setPlannedItems(snapshot.items)
        })
        .catch(() => {
          // Silent failure on 403 or offline network errors
        })
    }

    void desktop
      .plannedWorkoutsGetCached()
      .then(snapshot => {
        if (!active) return
        setPlannedItems(snapshot?.items ?? [])
      })
      .catch(() => undefined)

    syncFromCloud()

    const handleFocus = () => {
      const now = Date.now()
      if (now - lastFocusSyncAtRef.current < FOCUS_SYNC_COOLDOWN_MS) return
      lastFocusSyncAtRef.current = now
      syncFromCloud()
    }
    window.addEventListener('focus', handleFocus)

    return () => {
      active = false
      window.removeEventListener('focus', handleFocus)
    }
  }, [account.identity.status, account.scope, online, planRefreshToken])

  // Resolve matching catalog workouts for ALL today's planned sessions (0ms offline lookup)
  useEffect(() => {
    let active = true
    if (todayPlans.length === 0) return
    void Promise.all(
      todayPlans.map(async item => {
        const isBodyEdited = Boolean(item.trainingPlan?.overrideFlags.includes('BODY_EDITED'))
        if (!item.workoutId || (isBodyEdited && item.inlineBody)) {
          return [item.id, null] as const
        }
        const wk = await workoutCatalogClient.getWorkout(item.workoutId).catch(() => null)
        return [item.id, wk] as const
      })
    ).then(entries => {
      if (!active) return
      setMatchedMap(prev => {
        const next: Record<string, CatalogWorkout> = { ...prev }
        for (const [id, wk] of entries) {
          if (wk) next[id] = wk
        }
        return next
      })
    })
    return () => {
      active = false
    }
  }, [todayPlans])

  // Load featured fallback workouts when Revisit drawer opens
  useEffect(() => {
    if (quickDrawer !== 'revisit' || featuredWorkouts.length > 0) return
    let active = true
    void workoutCatalogClient
      .query(defaultWorkoutQuery)
      .then(items => {
        if (active) setFeaturedWorkouts(items.slice(0, 6))
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [quickDrawer, featuredWorkouts.length])

  const baseFtp = resolveEffectiveFtp({ ...account, workout: {} })

  const resolveExecutableForItem = (item: PlannedWorkoutItem): CatalogWorkout | null => {
    const isBodyEdited = Boolean(item.trainingPlan?.overrideFlags.includes('BODY_EDITED'))
    const catalogMatch = matchedMap[item.id] ?? (item.id === todayPlans[0]?.id ? initialMatchedWorkout ?? null : null)
    const itemFtp = resolveEffectiveFtp({ ...account, workout: catalogMatch ?? {} }).watts
    if (isBodyEdited && item.inlineBody) {
      const inline = buildInlineCatalogWorkout(item, itemFtp)
      return inline ? toCatalogWorkoutView(inline) : catalogMatch
    }
    if (catalogMatch) return catalogMatch
    if (item.inlineBody) {
      const inline = buildInlineCatalogWorkout(item, itemFtp)
      return inline ? toCatalogWorkoutView(inline) : null
    }
    return null
  }

  const activeExecutableWorkout = activeTodayPlan ? resolveExecutableForItem(activeTodayPlan) : null
  const ftp = resolveEffectiveFtp({ ...account, workout: activeExecutableWorkout ?? {} })
  const activeCompleted = activeTodayPlan ? isPlannedItemCompleted(activeTodayPlan) : false
  const activeReplacedGroupRide = activeTodayPlan
    ? !activeCompleted && isPlannedItemReplacedGroupRide(activeTodayPlan)
    : false

  const sceneGroups = useMemo(() => groupSegmentsByScene(segments), [segments])

  // Revisit history lists (deduplicated recent courses & segments)
  const revisitCourses = useMemo(() => {
    const seen = new Set<string>()
    const list: Array<{ workoutId: string; title: string; dateLabel: string }> = []
    for (const item of localHistory) {
      if (item.segment?.id) continue
      const id = item.workout?.id
      const name = item.workout?.name
      if (!id || !name || seen.has(id)) continue
      seen.add(id)
      list.push({ workoutId: id, title: name, dateLabel: formatShortHistoryDate(item.endedAt) })
      if (list.length >= 4) break
    }
    return list
  }, [localHistory])

  const revisitSegments = useMemo(() => {
    const seen = new Set<string>()
    const list: Array<{ sceneId: SceneBadgeId; segmentId?: string; title: string; dateLabel: string }> = []
    for (const item of localHistory) {
      const segId = item.segment?.id
      if (!segId) continue
      const resolved = resolveSceneVisualId(segId)
      if (resolved === 'default-loop' || seen.has(resolved)) continue
      seen.add(resolved)
      list.push({
        sceneId: resolved,
        segmentId: segId,
        title: item.segment?.name || SCENE_METADATA[resolved].fullName,
        dateLabel: formatShortHistoryDate(item.endedAt)
      })
      if (list.length >= 4) break
    }
    return list
  }, [localHistory])

  // 1:1 Horizontal swipe deck handlers for same-day multi-workout
  const goToSlide = (nextIdx: number) => {
    const clamped = Math.max(0, Math.min(todayPlans.length - 1, nextIdx))
    setSlideIndex(clamped)
    setDragOffsetPx(0)
    setIsDraggingDeck(false)
  }

  const handleDeckPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (todayPlans.length < 2) return
    if (e.button !== 0 && e.pointerType === 'mouse') return
    if ((e.target as HTMLElement | null)?.closest('button')) return
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastTime: performance.now(),
      velocityX: 0,
      dragging: false,
      lockedVertical: false
    }
  }

  const handleDeckPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current
    if (!d || e.pointerId !== d.pointerId) return
    const rawDx = e.clientX - d.startX
    const rawDy = e.clientY - d.startY
    if (!d.dragging) {
      if (d.lockedVertical) return
      if (Math.abs(rawDy) > 10 && Math.abs(rawDy) > Math.abs(rawDx)) {
        d.lockedVertical = true
        return
      }
      if (Math.abs(rawDx) > 6) {
        d.dragging = true
        setIsDraggingDeck(true)
        e.currentTarget.setPointerCapture?.(e.pointerId)
      } else {
        return
      }
    }
    const now = performance.now()
    const dt = Math.max(1, now - d.lastTime)
    d.velocityX = d.velocityX * 0.4 + ((e.clientX - d.lastX) / dt) * 0.6
    d.lastX = e.clientX
    d.lastTime = now

    const width = deckViewportRef.current?.clientWidth || 520
    const atStart = clampedSlideIndex === 0 && rawDx > 0
    const atEnd = clampedSlideIndex === todayPlans.length - 1 && rawDx < 0
    let effective = rawDx
    if (atStart || atEnd) {
      effective = rawDx * 0.24
    } else if (Math.abs(rawDx) > width) {
      effective = Math.sign(rawDx) * (width + (Math.abs(rawDx) - width) * 0.24)
    }
    setDragOffsetPx(effective)
  }

  const finishDeckDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current
    if (!d || e.pointerId !== d.pointerId) return
    dragRef.current = null
    if (!d.dragging) return
    try {
      e.currentTarget.releasePointerCapture?.(e.pointerId)
    } catch {
      // Ignore capture errors
    }
    const width = deckViewportRef.current?.clientWidth || 520
    let nextIdx = clampedSlideIndex
    if (clampedSlideIndex < todayPlans.length - 1 && (dragOffsetPx < -width * 0.22 || d.velocityX < -0.35)) {
      nextIdx = clampedSlideIndex + 1
    } else if (clampedSlideIndex > 0 && (dragOffsetPx > width * 0.22 || d.velocityX > 0.35)) {
      nextIdx = clampedSlideIndex - 1
    }
    goToSlide(nextIdx)
  }

  const handleDeckWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (todayPlans.length < 2) return
    if (Math.abs(e.deltaX) > 26 && Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      if (wheelLockRef.current) return
      wheelLockRef.current = true
      if (e.deltaX > 0 && clampedSlideIndex < todayPlans.length - 1) {
        goToSlide(clampedSlideIndex + 1)
      } else if (e.deltaX < 0 && clampedSlideIndex > 0) {
        goToSlide(clampedSlideIndex - 1)
      }
      setTimeout(() => {
        wheelLockRef.current = false
      }, 360)
    }
  }

  const handlePrimaryRideAction = () => {
    if (isActivityActive) {
      onResumeActivity()
      return
    }
    if (activeTodayPlan && !activeCompleted && !activeReplacedGroupRide && activeExecutableWorkout) {
      onOpenWorkoutDrawer(activeExecutableWorkout, activeTodayPlan.id)
      return
    }
    onNavigateCourse('workouts')
  }

  const handlePickSegment = (sceneId: SceneBadgeId, initialSegmentId?: string) => {
    setQuickDrawer(null)
    if (onOpenSegmentLaunch) {
      onOpenSegmentLaunch(sceneId, initialSegmentId)
    } else {
      onNavigateCourse('segments')
    }
  }

  const handlePickRevisitWorkout = async (workoutId: string) => {
    const wk = await workoutCatalogClient.getWorkout(workoutId).catch(() => null)
    setQuickDrawer(null)
    if (wk) {
      onOpenWorkoutDrawer(wk)
    } else {
      onNavigateCourse('workouts')
    }
  }

  const signedIn = account.identity.status === 'ready'
  const scenarioKey = !online
    ? 'offline'
    : !signedIn
      ? 'guest'
      : todayPlans.length > 1
        ? 'multi-workout'
        : activeTodayPlan
          ? activeCompleted
            ? 'completed'
            : activeReplacedGroupRide
              ? 'group-ride'
              : 'scheduled'
          : nextUpcomingPlan
            ? 'rest'
            : 'unplanned'

  const nextPlanEyebrow = nextUpcomingPlan ? formatPlanProgressEyebrow(nextUpcomingPlan) : null

  return (
    <section
      className="cs-today-stage"
      aria-label="CycleStop 今日"
      data-testid="native-home-page"
      data-scenario={scenarioKey}
      data-hero={heroArtPref}
      data-skin-pack-id={skinPackId ?? undefined}
      data-skin-hero-tone={skinHeroTone}
    >
      {/* Full-Bleed Architectural Studio Hero + Skin v0.2 / Light-Dark T1 Token Scrim */}
      <div className="cs-today-backdrop" aria-hidden="true">
        <img
          className="cs-today-hero-img"
          src={heroVisual.src}
          alt={heroVisual.alt}
          data-testid="today-hero-image"
        />
        <div
          className="cs-today-scrim-dir"
          style={skinScrimGradient ? { background: skinScrimGradient } : undefined}
        />
        <div className="cs-today-scrim-edge" />
      </div>

      {/* 4-Layer Foreground Architecture */}
      <div className="cs-today-canvas">
        {/* Layer 1: Restrained Top Date & Offline/Guest Status Strip */}
        <header className="cs-today-top-strip">
          <div className="cs-today-date-cluster">
            <span className="cs-today-red-dot" aria-hidden="true" />
            <span className="cs-today-date-text" data-testid="today-date-label">
              {formatHomeChineseDate(resolvedTodayKey)}
            </span>
            {signedIn && (
              <span className="cs-today-rider-meta">
                {[
                  `基准 FTP ${ftp.watts} W`,
                  formatWeightLabel(account.profile?.effectiveWeightKg)
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            )}
          </div>

          <div className="cs-today-status-pills">
            {!online && (
              <span className="cs-today-state-pill cs-today-state-pill--warn" data-testid="today-offline-pill">
                <i className="cs-today-state-dot" aria-hidden="true" />
                <span>离线模式 · 本地课表就绪</span>
              </span>
            )}
            {online && !signedIn && (
              <span className="cs-today-state-pill" data-testid="today-guest-pill">
                <span>访客模式 · 登录后同步云端排课</span>
                {onRequestLogin && (
                  <button
                    type="button"
                    className="cs-today-inline-login"
                    onClick={onRequestLogin}
                    data-testid="today-inline-login-btn"
                  >
                    登录
                  </button>
                )}
              </span>
            )}
          </div>
        </header>

        {/* Layer 2 & 3: Context-Adaptive Hero Action Stage + Strict 3-Button Hub */}
        <div className="cs-today-hero-column" data-testid="home-focus-card">
          {todayPlans.length > 0 ? (
            <div className="cs-today-deck-shell" data-testid="today-session-deck">
              <div
                ref={deckViewportRef}
                className={isDraggingDeck ? 'cs-today-deck-viewport is-dragging' : 'cs-today-deck-viewport'}
                onPointerDown={handleDeckPointerDown}
                onPointerMove={handleDeckPointerMove}
                onPointerUp={finishDeckDrag}
                onPointerCancel={finishDeckDrag}
                onWheel={handleDeckWheel}
                data-testid="today-deck-viewport"
              >
                <div
                  className="cs-today-deck-track"
                  style={{
                    transform: `translate3d(calc(${-clampedSlideIndex * 100}% + ${dragOffsetPx}px), 0, 0)`,
                    transition: isDraggingDeck ? 'none' : 'transform 380ms cubic-bezier(0.22, 1, 0.36, 1)'
                  }}
                  data-testid="today-deck-track"
                  data-active-slide={clampedSlideIndex}
                >
                  {todayPlans.map((planItem, idx) => {
                    const isCompleted = isPlannedItemCompleted(planItem)
                    const isReplaced = !isCompleted && isPlannedItemReplacedGroupRide(planItem)
                    const slotBadge = !isCompleted && !isReplaced ? resolveHomeSlotBadge(planItem) : null
                    const planEyebrow = formatPlanProgressEyebrow(planItem)
                    const isBodyEdited = Boolean(planItem.trainingPlan?.overrideFlags.includes('BODY_EDITED'))
                    const catalogMatch = matchedMap[planItem.id] ?? (idx === 0 ? initialMatchedWorkout ?? null : null)
                    const execWorkout = resolveExecutableForItem(planItem)
                    const slideFtp = resolveEffectiveFtp({ ...account, workout: execWorkout ?? {} }).watts
                    const durationSec = planItem.durationSeconds ?? execWorkout?.metrics.durationSeconds ?? null
                    const loadVal =
                      !isBodyEdited && catalogMatch
                        ? Math.round(catalogMatch.metrics.trainingLoad)
                        : planItem.trainingLoad != null
                          ? Math.round(planItem.trainingLoad)
                          : execWorkout?.metrics.trainingLoad != null
                            ? Math.round(execWorkout.metrics.trainingLoad)
                            : null
                    const isActiveSlide = idx === clampedSlideIndex

                    return (
                      <article
                        key={planItem.id}
                        className={isActiveSlide ? 'cs-today-slide is-active' : 'cs-today-slide'}
                        data-testid={`today-slide-${idx}`}
                      >
                        <div className="cs-today-slide__top">
                          <span className="cs-today-provenance" data-testid={isActiveSlide ? 'home-anchor-eyebrow' : undefined}>
                            <span className="cs-today-provenance__bar" aria-hidden="true" />
                            <span>{planEyebrow ?? (isCompleted ? '已完成' : '今日排课')}</span>
                          </span>
                          <div className="cs-today-slide__top-right">
                            {todayPlans.length > 1 && (
                              <span className="cs-today-slide-count" data-testid="today-multi-count">
                                {idx + 1} / {todayPlans.length} 课
                              </span>
                            )}
                            <button
                              type="button"
                              className="cs-subtle-jump"
                              onClick={() => onNavigateCourse('workouts')}
                              data-testid={isActiveSlide ? 'today-all-courses-link' : undefined}
                            >
                              <span>全部课程</span>
                              <IconArrowUpRight size={12} />
                            </button>
                          </div>
                        </div>

                        {isCompleted && (
                          <div className="cs-today-badge-row">
                            <span
                              className="cs-today-pill cs-today-pill--done"
                              data-testid="home-plan-completed-badge"
                            >
                              {planItem.trainingPlan ? '今日计划课已完成 ✓' : '今日排课已完成 ✓'}
                            </span>
                            {pendingUploadCount > 0 && onOpenLocalHistory && (
                              <button
                                type="button"
                                className="cs-today-pill cs-today-pill--warn"
                                onClick={onOpenLocalHistory}
                                data-testid="today-pending-upload-pill"
                              >
                                {pendingUploadCount} 条本地记录待上传 ›
                              </button>
                            )}
                          </div>
                        )}

                        {isReplaced && (
                          <div className="cs-today-badge-row">
                            <span
                              className="cs-today-pill cs-today-pill--warm"
                              data-testid="home-group-ride-badge"
                            >
                              今日已换户外团骑
                            </span>
                          </div>
                        )}

                        <h1 className="cs-today-title">{planItem.title}</h1>

                        <div className="cs-today-metrics-row">
                          {slotBadge && (
                            <span
                              className={`cs-today-pill cs-today-pill--${slotBadge.tone}`}
                              data-testid="home-plan-slot-pill"
                            >
                              {slotBadge.label}
                            </span>
                          )}
                          <span className="cs-today-metrics-text">
                            {isReplaced
                              ? '已切换为户外团骑，同步骑行记录后将自动回填计划完课。'
                              : [
                                  durationSec ? formatDuration(durationSec) : '结构化课表',
                                  loadVal != null ? `负荷 ${loadVal}` : null,
                                  `基准 FTP ${slideFtp} W`,
                                  'ERG 控阻'
                                ]
                                  .filter(Boolean)
                                  .join(' · ')}
                          </span>
                        </div>

                        {execWorkout && !isReplaced && (
                          <div className="cs-today-waveform-card">
                            <WorkoutThumbnail workout={execWorkout} />
                          </div>
                        )}
                      </article>
                    )
                  })}
                </div>
              </div>

              {/* Minimal pagination dots + prev/next buttons for same-day multi-workout */}
              {todayPlans.length > 1 && (
                <div className="cs-today-deck-nav" data-testid="today-deck-dots">
                  <button
                    type="button"
                    className="cs-today-deck-arrow"
                    disabled={clampedSlideIndex <= 0}
                    onClick={() => goToSlide(clampedSlideIndex - 1)}
                    aria-label="上一节今日课程"
                    data-testid="today-deck-prev"
                  >
                    <IconChevronLeft size={14} />
                  </button>
                  <div className="cs-today-dots" role="tablist" aria-label="今日多课切换">
                    {todayPlans.map((item, idx) => (
                      <button
                        key={item.id}
                        type="button"
                        role="tab"
                        aria-selected={idx === clampedSlideIndex}
                        aria-label={`切换到第 ${idx + 1} 课：${item.title}`}
                        className={idx === clampedSlideIndex ? 'cs-today-dot is-active' : 'cs-today-dot'}
                        onClick={() => goToSlide(idx)}
                        data-testid={`today-deck-dot-${idx}`}
                      />
                    ))}
                  </div>
                  <button
                    type="button"
                    className="cs-today-deck-arrow"
                    disabled={clampedSlideIndex >= todayPlans.length - 1}
                    onClick={() => goToSlide(clampedSlideIndex + 1)}
                    aria-label="下一节今日课程"
                    data-testid="today-deck-next"
                  >
                    <IconChevronRight size={14} />
                  </button>
                </div>
              )}
            </div>
          ) : nextUpcomingPlan ? (
            /* Scenario: Rest day within active training plan */
            <div className="cs-today-slide is-active" data-testid="today-rest-card">
              <div className="cs-today-slide__top">
                <span className="cs-today-provenance" data-testid="home-anchor-eyebrow">
                  <span className="cs-today-provenance__bar" aria-hidden="true" />
                  <span>{nextPlanEyebrow ?? '恢复休息日'}</span>
                </span>
                <button
                  type="button"
                  className="cs-subtle-jump"
                  onClick={() => onNavigateCourse('workouts')}
                  data-testid="today-all-courses-link"
                >
                  <span>全部课程</span>
                  <IconArrowUpRight size={12} />
                </button>
              </div>
              <h1 className="cs-today-title">今日休息</h1>
              <p className="cs-today-sub">
                身体在恢复中完成超量补偿，也可轻踩一节低强度恢复课或探索风景赛段。
              </p>
              <button
                type="button"
                className="cs-today-next-plan-btn"
                onClick={() => onNavigateTab('calendar', '/performance/plan')}
                data-testid="home-next-plan-preview"
              >
                <span>{formatNextPlanPreviewLine(nextUpcomingPlan, resolvedTodayKey)}</span>
                <IconArrowUpRight size={13} />
              </button>
            </div>
          ) : (
            /* Scenario: No scheduled workout today / Guest / Offline free-ride */
            <div className="cs-today-slide is-active" data-testid="today-unplanned-card">
              <div className="cs-today-slide__top">
                <span className="cs-today-provenance" data-testid="home-anchor-eyebrow">
                  <span className="cs-today-provenance__bar" aria-hidden="true" />
                  <span>自由开骑</span>
                </span>
                <button
                  type="button"
                  className="cs-subtle-jump"
                  onClick={() => onNavigateCourse('workouts')}
                  data-testid="today-all-courses-link"
                >
                  <span>全部课程</span>
                  <IconArrowUpRight size={12} />
                </button>
              </div>
              <h1 className="cs-today-title">准备好骑下一程？</h1>
              <p className="cs-today-sub">
                随时上台，自由开骑 · 挑选结构化课程或直接挑战西湖龙井、赛里木湖等风景名坡。
              </p>
              {pendingUploadCount > 0 && onOpenLocalHistory && (
                <button
                  type="button"
                  className="cs-today-pill cs-today-pill--warn"
                  onClick={onOpenLocalHistory}
                  data-testid="today-pending-upload-pill"
                >
                  {pendingUploadCount} 条本地记录待上传至云端 ›
                </button>
              )}
            </div>
          )}

          {/* Layer 3: Strict 3-Button Quick-Entry Hub */}
          <div className="cs-today-hub" data-testid="today-action-hub">
            <button
              type="button"
              className="cs-today-btn-primary"
              onClick={handlePrimaryRideAction}
              data-testid={isActivityActive ? 'home-resume-activity' : 'home-start-course'}
            >
              <IconPlay size={15} />
              <span>{isActivityActive ? '继续当前训练' : '开始骑行'}</span>
            </button>

            <button
              type="button"
              className="cs-today-btn-secondary"
              onClick={() => setQuickDrawer('segments')}
              data-testid="home-explore-segments"
            >
              <IconMountain size={15} />
              <span>赛段探索</span>
            </button>

            <button
              type="button"
              className="cs-today-btn-secondary"
              onClick={() => setQuickDrawer('revisit')}
              data-testid="home-revisit"
            >
              <IconClock size={15} />
              <span>再次重温</span>
            </button>
          </div>
        </div>

        {/* Layer 4: Bottom 7-Day Lightweight Schedule Liquid-Glass Strip */}
        <footer className="cs-week-strip-wrap" aria-label="未来七日轻排期" data-testid="today-week-strip">
          <div className="cs-week-strip" role="list">
            {sevenDaySchedule.map((day, idx) => (
              <button
                key={day.dateKey}
                type="button"
                role="listitem"
                className={`cs-week-cell${day.isToday ? ' is-today' : ''} is-${day.state}`}
                onClick={() => onNavigateTab('calendar', `/performance/calendar?date=${day.dateKey}`)}
                title={`${day.fullDateLabel} · ${day.title} · 点击前往日历定位`}
                data-testid={`week-day-${idx}`}
                data-date={day.dateKey}
              >
                <div className="cs-week-cell__head">
                  <span className="cs-week-cell__date">{day.isToday ? '今日' : day.dateLabel}</span>
                  <span className="cs-week-cell__wk">周{day.weekdayShort}</span>
                </div>
                <div className="cs-week-cell__title">{day.title}</div>
                <div className="cs-week-cell__load">{day.loadText}</div>
              </button>
            ))}
          </div>
        </footer>
      </div>

      {/* Quick-Pick Drawer 1: 赛段探索 (Header right: 全部赛段 ↗) */}
      {quickDrawer === 'segments' && (
        <div
          className="cs-quick-drawer-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="赛段探索"
          data-testid="home-segments-drawer"
          onClick={() => setQuickDrawer(null)}
        >
          <div className="cs-quick-drawer" onClick={e => e.stopPropagation()}>
            <div className="cs-quick-drawer__head">
              <div>
                <strong>赛段探索</strong>
                <span>挑选一座风景名坡，直接进入发车准备</span>
              </div>
              <div className="cs-quick-drawer__head-right">
                <button
                  type="button"
                  className="cs-subtle-jump"
                  onClick={() => {
                    setQuickDrawer(null)
                    onNavigateCourse('segments')
                  }}
                  data-testid="drawer-all-segments"
                >
                  <span>全部赛段</span>
                  <IconArrowUpRight size={12} />
                </button>
                <button
                  type="button"
                  className="wb-icon-btn"
                  onClick={() => setQuickDrawer(null)}
                  aria-label="关闭赛段探索"
                >
                  <IconX size={15} />
                </button>
              </div>
            </div>

            <div className="cs-quick-drawer__body">
              <div className="cs-quick-seg-grid">
                {sceneGroups.length > 0
                  ? sceneGroups.map(sc => {
                      const seg = sc.defaultSegment
                      return (
                        <button
                          key={sc.sceneId}
                          type="button"
                          className="cs-quick-seg-card"
                          onClick={() => handlePickSegment(sc.sceneId, seg.id)}
                          data-testid={`quick-seg-${sc.sceneId}`}
                        >
                          <div className="cs-quick-seg-card__img-wrap">
                            <img src={getSceneArt(sc.sceneId)} alt={sc.fullName} />
                            {sc.isFree && <span className="cs-quick-seg-card__free">免费</span>}
                          </div>
                          <div className="cs-quick-seg-card__info">
                            <strong>{sc.fullName}</strong>
                            <span>
                              {(seg.metrics.distanceMeters / 1000).toFixed(1)} km · +{Math.round(seg.metrics.totalAscentMeters)} m · 均坡 {seg.metrics.avgGradePercent.toFixed(1)}%
                            </span>
                            <em className="cs-quick-seg-card__go">
                              启程 <IconArrowRight size={12} />
                            </em>
                          </div>
                        </button>
                      )
                    })
                  : (Object.keys(SCENE_METADATA) as SceneBadgeId[]).map(sceneId => {
                      const meta = SCENE_METADATA[sceneId]
                      return (
                        <button
                          key={sceneId}
                          type="button"
                          className="cs-quick-seg-card"
                          onClick={() => handlePickSegment(sceneId)}
                          data-testid={`quick-seg-${sceneId}`}
                        >
                          <div className="cs-quick-seg-card__img-wrap">
                            <img src={getSceneArt(sceneId)} alt={meta.fullName} />
                            {meta.isFree && <span className="cs-quick-seg-card__free">免费</span>}
                          </div>
                          <div className="cs-quick-seg-card__info">
                            <strong>{meta.fullName}</strong>
                            <span>{meta.biome} · {meta.region}</span>
                            <em className="cs-quick-seg-card__go">
                              启程 <IconArrowRight size={12} />
                            </em>
                          </div>
                        </button>
                      )
                    })}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Quick-Pick Drawer 2: 再次重温 (Two Columns: 课程 + 全部课程 ↗ | 赛段 + 全部赛段 ↗) */}
      {quickDrawer === 'revisit' && (
        <div
          className="cs-quick-drawer-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="再次重温"
          data-testid="home-revisit-drawer"
          onClick={() => setQuickDrawer(null)}
        >
          <div className="cs-quick-drawer" onClick={e => e.stopPropagation()}>
            <div className="cs-quick-drawer__head">
              <div>
                <strong>再次重温</strong>
                <span>重骑近期课程或熟悉赛段 · 基准 FTP {baseFtp.watts} W</span>
              </div>
              <button
                type="button"
                className="wb-icon-btn"
                onClick={() => setQuickDrawer(null)}
                aria-label="关闭再次重温"
              >
                <IconX size={15} />
              </button>
            </div>

            <div className="cs-quick-drawer__body">
              <div className="cs-revisit-grid">
                {/* Left Column: Courses */}
                <section className="cs-revisit-col" aria-label="历史课程">
                  <div className="cs-revisit-col__head">
                    <strong>课程</strong>
                    <button
                      type="button"
                      className="cs-subtle-jump"
                      onClick={() => {
                        setQuickDrawer(null)
                        onNavigateCourse('workouts')
                      }}
                      data-testid="revisit-all-courses"
                    >
                      <span>全部课程</span>
                      <IconArrowUpRight size={12} />
                    </button>
                  </div>
                  <div className="cs-revisit-list">
                    {revisitCourses.length > 0 ? (
                      revisitCourses.map(item => (
                        <button
                          key={item.workoutId}
                          type="button"
                          className="cs-revisit-item"
                          onClick={() => void handlePickRevisitWorkout(item.workoutId)}
                          data-testid={`revisit-course-${item.workoutId}`}
                        >
                          <div>
                            <strong>{item.title}</strong>
                            <span>{item.dateLabel} · 结构化课程</span>
                          </div>
                          <span className="cs-revisit-item__go">
                            启程 <IconArrowRight size={12} />
                          </span>
                        </button>
                      ))
                    ) : featuredWorkouts.length > 0 ? (
                      featuredWorkouts.slice(0, 4).map(wk => (
                        <button
                          key={wk.id}
                          type="button"
                          className="cs-revisit-item"
                          onClick={() => {
                            setQuickDrawer(null)
                            onOpenWorkoutDrawer(wk)
                          }}
                          data-testid={`revisit-featured-${wk.id}`}
                        >
                          <div>
                            <strong>{wk.name}</strong>
                            <span>
                              {formatDuration(wk.metrics.durationSeconds)} · 负荷 {Math.round(wk.metrics.trainingLoad)}
                            </span>
                          </div>
                          <span className="cs-revisit-item__go">
                            启程 <IconArrowRight size={12} />
                          </span>
                        </button>
                      ))
                    ) : (
                      <div className="cs-revisit-empty">暂无历史课程记录，前往课程库挑选首堂训练课。</div>
                    )}
                  </div>
                </section>

                {/* Right Column: Segments */}
                <section className="cs-revisit-col" aria-label="历史赛段">
                  <div className="cs-revisit-col__head">
                    <strong>赛段</strong>
                    <button
                      type="button"
                      className="cs-subtle-jump"
                      onClick={() => {
                        setQuickDrawer(null)
                        onNavigateCourse('segments')
                      }}
                      data-testid="revisit-all-segments"
                    >
                      <span>全部赛段</span>
                      <IconArrowUpRight size={12} />
                    </button>
                  </div>
                  <div className="cs-revisit-list">
                    {revisitSegments.length > 0
                      ? revisitSegments.map(item => (
                          <button
                            key={item.sceneId}
                            type="button"
                            className="cs-revisit-item cs-revisit-item--scene"
                            onClick={() => handlePickSegment(item.sceneId, item.segmentId)}
                            data-testid={`revisit-seg-${item.sceneId}`}
                          >
                            <img src={getSceneArt(item.sceneId)} alt={item.title} className="cs-revisit-thumb" />
                            <div className="cs-revisit-item__text">
                              <strong>{item.title}</strong>
                              <span>{item.dateLabel} · 风景赛段</span>
                            </div>
                            <span className="cs-revisit-item__go">
                              启程 <IconArrowRight size={12} />
                            </span>
                          </button>
                        ))
                      : REVISIT_FALLBACK_SCENES.map(sceneId => {
                          const group = sceneGroups.find(g => g.sceneId === sceneId)
                          const meta = SCENE_METADATA[sceneId]
                          return (
                            <button
                              key={sceneId}
                              type="button"
                              className="cs-revisit-item cs-revisit-item--scene"
                              onClick={() => handlePickSegment(sceneId, group?.defaultSegment.id)}
                              data-testid={`revisit-seg-${sceneId}`}
                            >
                              <img src={getSceneArt(sceneId)} alt={meta.fullName} className="cs-revisit-thumb" />
                              <div className="cs-revisit-item__text">
                                <strong>{meta.fullName}</strong>
                                <span>
                                  {group
                                    ? `${(group.defaultSegment.metrics.distanceMeters / 1000).toFixed(1)} km · +${Math.round(group.defaultSegment.metrics.totalAscentMeters)} m`
                                    : meta.biome}
                                </span>
                              </div>
                              <span className="cs-revisit-item__go">
                                启程 <IconArrowRight size={12} />
                              </span>
                            </button>
                          )
                        })}
                  </div>
                </section>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  )
}
