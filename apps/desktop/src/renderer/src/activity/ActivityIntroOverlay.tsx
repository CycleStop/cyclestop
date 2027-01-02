import { useEffect, useMemo, useRef, useState, type ComponentType } from 'react'
import type { CatalogSegment } from '../../../shared/segmentContracts'
import type { PackMode } from '../../../shared/openPacks'
import {
  DEFAULT_STAGE_LABELS_ZH,
  LOADING_PHASE_TIMINGS,
  predictLoadExpectation,
  resolveLoadingStateMachine,
  stepAsymptoticDisplayProgress,
  type ExpectedLoadTier,
  type LoadExpectationSignal,
  type LoadingPhase,
  type LoadingStatusMessage
} from '../../../shared/loadingProtocol'
import { getSceneArt, resolveSceneVisualId } from '../assets/design-v2/sceneVisualRegistry'
import type { ActivityViewMode } from './ActivityViewport'
import { hasOutdoorIntroProfile } from './worldSceneRegistry'
import { getCachedIntroAssets, loadIntroAssets } from './introAssetCache'
import './ActivityIntroOverlay.css'

type IntroSegment = Pick<CatalogSegment, 'id'> & {
  geoAnchor: Pick<CatalogSegment['geoAnchor'], 'hasRealGeoPath'>
  worldBinding?: { worldId?: string | null } | null
  distanceMeters?: number
  elevationGainMeters?: number
  avgGradePercent?: number
}

export type LoadingRouteBrief = {
  distanceText?: string
  elevationGainText?: string
  avgGradeText?: string
  weatherHint?: string
  coordinateSeal?: string
  sectorTags?: readonly string[]
}

// Build 904 Owner lock: only Option A (variant_a) is implemented in production.
// Variant union preserves Track B pluggable slot typing for tests.
export type LoadingVisualShellVariant = 'default' | 'variant_a' | 'variant_b' | 'variant_c'

export type LoadingVisualShellProps = {
  variant: LoadingVisualShellVariant
  phase: LoadingPhase
  expectedLoadTier: ExpectedLoadTier
  expectation: LoadExpectationSignal
  loadingStatus: LoadingStatusMessage | null
  displayProgress: number
  elapsedMs: number
  revealing: boolean
  showProgressBar: boolean
  showRouteBriefing: boolean
  showMinimalEscape: boolean
  mode: 'indoor' | 'outdoor'
  packMode?: PackMode
  settingsOpen?: boolean
  badge: string
  title: string
  subtitle: string
  posterUrl: string | null
  routeBrief?: LoadingRouteBrief | null
  onSwitchToMinimal?: () => void
  onReturnToPrep?: () => void
}

export function introPresentation(segment: IntroSegment | null) {
  if (!segment) return { mode: 'indoor', badge: 'INDOOR WORKOUT · 结构化课程' } as const
  return hasOutdoorIntroProfile(segment.id) || segment.geoAnchor.hasRealGeoPath
    ? { mode: 'outdoor', badge: 'OUTDOOR SEGMENT · 虚拟赛道' } as const
    : { mode: 'indoor', badge: 'INDOOR CLIMB · 虚拟爬坡' } as const
}

/**
 * Pure reveal predicate for the Build 904 Loading State Machine.
 * Strictly NEVER force-reveals an unready black 3D canvas on timeout;
 * only reveals once the 3D scene has truly submitted its first frame (`sceneReady && activityMounted`)
 * and the minimal anti-flicker hold has elapsed.
 */
export function shouldRevealIntro(
  elapsedMs: number,
  expectedLoadTier: ExpectedLoadTier,
  activityMounted: boolean,
  sceneReady: boolean
): boolean {
  return resolveLoadingStateMachine({
    elapsedMs,
    expectedLoadTier,
    activityMounted,
    sceneReady
  }).canRevealNow
}

export type IntroPresentation = {
  segment: IntroSegment | null
  title: string
  subtitle: string
  posterUrl?: string | null
  routeBrief?: LoadingRouteBrief | null
  expectation?: LoadExpectationSignal
}

export type IntroLaunch = {
  presentation: IntroPresentation
  activityMounted: boolean
  sceneReady: boolean
  loadingStatus: LoadingStatusMessage | null
}

export function mountIntroView(launch: IntroLaunch | null, view: ActivityViewMode): IntroLaunch | null {
  return launch && view === '3d' ? { ...launch, activityMounted: true, sceneReady: false } : null
}

export type BeginIntro = (presentation: IntroPresentation) => () => void

// The abort runs before the drawer handles the error (including asynchronous catalog refresh).
export async function startWithIntro(start: () => Promise<void>, begin?: () => () => void) {
  const abort = begin?.()
  try {
    await start()
  } catch (error) {
    abort?.()
    throw error
  }
}

/**
 * Public-First pure procedural East Asian ink-wash mountain range + crimson sun SVG (< 4 MB, 0 external assets).
 */
function ProceduralInkMountainBackdrop() {
  return (
    <svg
      className="cinema-public-ink-svg"
      viewBox="0 0 1440 900"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
      data-testid="loading-public-ink-backdrop"
    >
      <defs>
        <linearGradient id="cs-ink-sky" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#121c2c" />
          <stop offset="48%" stopColor="#1d2c3f" />
          <stop offset="78%" stopColor="#2a3848" />
          <stop offset="100%" stopColor="#0c121b" />
        </linearGradient>
        <radialGradient id="cs-ink-sun-halo" cx="74%" cy="32%" r="34%">
          <stop offset="0%" stopColor="#e03a2d" stopOpacity="0.30" />
          <stop offset="42%" stopColor="#f3b664" stopOpacity="0.12" />
          <stop offset="100%" stopColor="#121c2c" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="cs-ink-far" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#2c3e52" stopOpacity="0.88" />
          <stop offset="100%" stopColor="#162130" stopOpacity="0.96" />
        </linearGradient>
        <linearGradient id="cs-ink-mid" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#1d2a3a" stopOpacity="0.94" />
          <stop offset="100%" stopColor="#0f1722" stopOpacity="0.98" />
        </linearGradient>
        <linearGradient id="cs-ink-near" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#121b26" />
          <stop offset="100%" stopColor="#070b11" />
        </linearGradient>
      </defs>
      <rect width="1440" height="900" fill="url(#cs-ink-sky)" />
      <rect width="1440" height="900" fill="url(#cs-ink-sun-halo)" />
      {/* Vermilion Rising Sun Disc */}
      <circle cx="1064" cy="286" r="64" fill="#d93829" fillOpacity="0.90" />
      <circle cx="1064" cy="286" r="88" fill="none" stroke="#ffe39a" strokeOpacity="0.18" strokeWidth="1.5" />
      {/* Distant ink-wash peaks */}
      <path
        d="M0 540 Q180 430 370 486 T760 448 T1150 402 T1440 462 L1440 900 L0 900 Z"
        fill="url(#cs-ink-far)"
      />
      {/* Mid-ground terraced ridges */}
      <path
        d="M0 618 Q210 510 460 568 T920 512 T1260 554 L1440 526 L1440 900 L0 900 Z"
        fill="url(#cs-ink-mid)"
      />
      {/* Foreground ridge & winding climb road line */}
      <path
        d="M0 710 Q280 622 590 676 T1120 620 T1440 658 L1440 900 L0 900 Z"
        fill="url(#cs-ink-near)"
      />
      <path
        d="M160 792 C360 734, 520 718, 720 674 C880 638, 1010 598, 1184 548"
        fill="none"
        stroke="#ffe39a"
        strokeOpacity="0.28"
        strokeWidth="2"
        strokeDasharray="6 8"
      />
    </svg>
  )
}

function FilmstripProfileGraphic({ mode }: { mode: 'indoor' | 'outdoor' }) {
  if (mode === 'indoor') {
    const blocks = [
      { x: 4, w: 34, h: 14, color: '#2B90D9' },
      { x: 42, w: 28, h: 20, color: '#22A86B' },
      { x: 74, w: 60, h: 30, color: '#E5B217' },
      { x: 138, w: 24, h: 14, color: '#2B90D9' },
      { x: 166, w: 60, h: 32, color: '#F06D2F' },
      { x: 230, w: 34, h: 16, color: '#22A86B' },
      { x: 268, w: 28, h: 12, color: '#8C98A4' }
    ]
    return (
      <svg className="cinema-filmstrip__svg" viewBox="0 0 300 44" aria-hidden="true">
        {blocks.map((b, i) => (
          <rect
            key={i}
            x={b.x}
            y={42 - b.h}
            width={b.w}
            height={b.h}
            rx="3"
            fill={b.color}
            fillOpacity="0.82"
          />
        ))}
      </svg>
    )
  }
  return (
    <svg className="cinema-filmstrip__svg" viewBox="0 0 300 44" aria-hidden="true">
      <defs>
        <linearGradient id="cs-filmstrip-climb" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="#22A86B" />
          <stop offset="45%" stopColor="#E5B217" />
          <stop offset="78%" stopColor="#F06D2F" />
          <stop offset="100%" stopColor="#E03A2D" />
        </linearGradient>
      </defs>
      <path
        d="M0 40 L48 36 L104 28 L168 20 L236 11 L300 6 L300 44 L0 44 Z"
        fill="url(#cs-filmstrip-climb)"
        fillOpacity="0.24"
      />
      <path
        d="M0 40 L48 36 L104 28 L168 20 L236 11 L300 6"
        fill="none"
        stroke="url(#cs-filmstrip-climb)"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/**
 * Locked Build 904 Option A Visual Shell:
 * 「东方宽银幕 · 画卷破雾推镜」（Cinema Letterbox & Dawn Veil）.
 * - 2.39:1 top/bottom letterbox bars driven purely by `scaleY`.
 * - Official track renders single verified scene still (<= 14 MB) + zero-blur dawn mist;
 *   Public track renders pure procedural East Asian ink-wash mountains (< 4 MB, 0 external assets).
 * - 4-stage monotonic transition: 0-2s calm veil -> 2-8s scaleX hairline -> >8s / cold_heavy filmstrip -> >=15s minimal escape.
 */
export function DefaultLoadingVisualShell(props: LoadingVisualShellProps) {
  const {
    variant,
    phase,
    expectation,
    loadingStatus,
    displayProgress,
    elapsedMs,
    revealing,
    showProgressBar,
    showRouteBriefing,
    showMinimalEscape,
    mode,
    packMode = 'official',
    settingsOpen = false,
    badge,
    title,
    subtitle,
    posterUrl,
    routeBrief,
    onSwitchToMinimal,
    onReturnToPrep
  } = props

  const [stillFailed, setStillFailed] = useState(false)
  useEffect(() => {
    setStillFailed(false)
  }, [posterUrl])

  const useOfficialStill =
    packMode !== 'demo' &&
    Boolean(posterUrl) &&
    !stillFailed &&
    !posterUrl!.startsWith('data:image/svg+xml')

  const clampedProgress = Math.max(0, Math.min(1, displayProgress))
  const percentText = `${Math.round(clampedProgress * 100)}%`
  const rawStageLabel = loadingStatus?.labelZh || DEFAULT_STAGE_LABELS_ZH.boot
  // P1-3: Strip any embedded per-stage percentage so only one canonical overall percentage is shown
  const stageLabel = rawStageLabel.replace(/\s*[·•]\s*\d+%\s*$/, '').trim()
  const elapsedSec = (elapsedMs / 1000).toFixed(1)
  const warmupExplanation =
    expectation.cacheWarmth === 'cold'
      ? '首次进入本场景，正在为当前设备编译高清光影缓存，后续进入将显著提速。'
      : '正在完成沿途光影与首帧预热，以确保进入赛道后全程流畅不卡顿。'
  const coordSeal = routeBrief?.coordinateSeal ?? (mode === 'outdoor' ? '30.21°N · 120.11°E' : 'CYCLESTOP · STUDIO')
  const sectorTags = routeBrief?.sectorTags ?? (mode === 'indoor' ? ['Z2 热身', 'Z4 阈值', 'Z2 恢复', 'Z4 巡航'] : ['S1 林间引道', 'S2 发卡爬坡', 'S3 山脊冲刺', 'S4 终点门'])

  return (
    <div
      className="activity-intro"
      data-revealing={revealing}
      data-mode={mode}
      data-phase={phase}
      data-load-tier={expectation.expectedLoadTier}
      data-visual-variant={variant === 'default' ? 'variant_a' : variant}
      data-loading-track={useOfficialStill ? 'official' : 'public'}
      data-settings-open={settingsOpen}
    >
      {/* 2.39:1 Stage Backdrop: Official single still OR Public pure procedural East Asian ink mountains */}
      <div className="activity-intro__backdrop" aria-hidden="true">
        {useOfficialStill && posterUrl ? (
          <img
            className="activity-intro__still"
            src={posterUrl}
            alt=""
            onError={() => setStillFailed(true)}
          />
        ) : (
          <ProceduralInkMountainBackdrop />
        )}
        <div className="cinema-mist-layer cinema-mist-layer--a" />
        <div className="cinema-mist-layer cinema-mist-layer--b" />
        <div className="activity-intro__scrim" />
      </div>

      {/* Top 2.39:1 Cinema Letterbox Bar (pure scaleY reveal) */}
      <div className="cinema-bar cinema-bar--top" data-testid="loading-cinema-bar-top">
        <span className="cinema-bar__coord">
          <span className="cinema-bar__seal-dot" aria-hidden="true" />
          <span>{coordSeal}</span>
        </span>
        <span className="cinema-bar__track-tag">
          {useOfficialStill ? 'CINEMA · 2.39:1' : 'OPEN TRACK · 2.39:1'}
        </span>
      </div>

      {/* Eastern Architectural Typography Plate */}
      <div className="activity-intro__plate">
        <span className="activity-intro__badge">{badge}</span>
        <strong className="activity-intro__title">{title}</strong>
        <small className="activity-intro__subtitle">{subtitle}</small>

        {routeBrief && (
          <div className="activity-intro__metrics-row">
            {routeBrief.distanceText && <span className="activity-intro__metric-pill">{routeBrief.distanceText}</span>}
            {routeBrief.elevationGainText && (
              <span className="activity-intro__metric-pill">累计爬升 {routeBrief.elevationGainText}</span>
            )}
            {routeBrief.avgGradeText && (
              <span className="activity-intro__metric-pill">平均坡度 {routeBrief.avgGradeText}</span>
            )}
            {routeBrief.weatherHint && <span className="activity-intro__metric-pill">{routeBrief.weatherHint}</span>}
          </div>
        )}
      </div>

      {/* Bottom 2.39:1 Cinema Letterbox Bar + Stage 2 Hairline + Stage 3 Filmstrip + Stage 4 Escape */}
      <div className="cinema-bar cinema-bar--bottom" data-testid="loading-cinema-bar-bottom">
        {showProgressBar && (
          <div className="activity-intro__progress" data-testid="loading-progress-bar" aria-hidden="true">
            <i style={{ transform: `scaleX(${clampedProgress.toFixed(4)})` }} />
          </div>
        )}

        {showRouteBriefing && (
          <section className="cinema-filmstrip-dock" data-testid="loading-route-briefing">
            <div className="cinema-filmstrip__profile">
              <FilmstripProfileGraphic mode={mode} />
              <div className="cinema-filmstrip__sectors">
                {sectorTags.slice(0, 4).map(tag => (
                  <span key={tag}>{tag}</span>
                ))}
              </div>
            </div>
            <div className="activity-intro__briefing">
              <span className="activity-intro__briefing-title">
                {mode === 'indoor' ? '赛前课程预热胶片条 · 正在预热' : '赛前路线预热胶片条 · 正在预热'}
              </span>
              <p className="activity-intro__briefing-note">{warmupExplanation}</p>
            </div>
          </section>
        )}

        <div className="cinema-bottom-row">
          <div className="activity-intro__progress-head">
            {showProgressBar ? (
              <>
                <span data-testid="loading-stage-label">{stageLabel}</span>
                <span className="activity-intro__progress-pct">{percentText}</span>
              </>
            ) : (
              <span data-testid="loading-stage-label">画卷破雾 · 正在准备起点视口</span>
            )}
          </div>

          <div className="activity-intro__actions">
            {(showProgressBar || showMinimalEscape) && (
              <span className="activity-intro__elapsed">已预热 {elapsedSec}s</span>
            )}
            {showMinimalEscape && onReturnToPrep && (
              <button
                type="button"
                className="activity-intro__return-btn"
                aria-label="返回骑行准备页"
                data-testid="loading-return-prep"
                onClick={onReturnToPrep}
              >
                返回准备页
              </button>
            )}
            {showMinimalEscape && onSwitchToMinimal && (
              <button
                type="button"
                className="activity-intro__escape-btn"
                aria-label="切换极简视图立即开始骑行"
                data-testid="loading-minimal-escape"
                onClick={onSwitchToMinimal}
              >
                切换极简视图
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

export type ActivityIntroOverlayProps = IntroPresentation & {
  packMode?: PackMode
  settingsOpen?: boolean
  activityMounted: boolean
  sceneReady: boolean
  loadingStatus?: LoadingStatusMessage | null
  escapeBlocked?: boolean
  visualVariant?: LoadingVisualShellVariant
  visualShell?: ComponentType<LoadingVisualShellProps>
  onSwitchToMinimal?: () => void
  onReturnToPrep?: () => void
  onDismiss(): void
}

export function ActivityIntroOverlay({
  segment,
  title,
  subtitle,
  posterUrl: explicitPosterUrl,
  routeBrief,
  expectation: explicitExpectation,
  packMode = 'official',
  settingsOpen = false,
  activityMounted,
  sceneReady,
  loadingStatus = null,
  visualVariant = 'variant_a',
  visualShell: VisualShell = DefaultLoadingVisualShell,
  onSwitchToMinimal,
  onReturnToPrep,
  onDismiss
}: ActivityIntroOverlayProps) {
  const [assets, setAssets] = useState(getCachedIntroAssets)
  const [elapsedMs, setElapsedMs] = useState(0)
  const [displayProgress, setDisplayProgress] = useState(0.02)
  const [readyFillSettled, setReadyFillSettled] = useState(false)
  const startedAtRef = useRef<number>(Date.now())
  const latestStatusRef = useRef<LoadingStatusMessage | null>(loadingStatus)
  latestStatusRef.current = loadingStatus
  const lastGenerationRef = useRef<number | null>(loadingStatus?.generation ?? null)

  const { mode, badge } = introPresentation(segment)
  const expectation = useMemo(
    () =>
      explicitExpectation ??
      predictLoadExpectation({
        sceneComplexity: 'medium',
        cacheWarmth: 'warm',
        isMobile: false
      }),
    [explicitExpectation]
  )

  useEffect(() => {
    if (packMode === 'demo') return
    let active = true
    void loadIntroAssets()
      .then(introAssets => {
        if (active) setAssets(introAssets)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [packMode])

  // Reset display progress only when a new generation rebuild begins.
  useEffect(() => {
    if (!loadingStatus) return
    if (lastGenerationRef.current !== null && loadingStatus.generation > lastGenerationRef.current) {
      setDisplayProgress(loadingStatus.overallProgress)
    } else {
      setDisplayProgress(prev => Math.max(prev, loadingStatus.overallProgress))
    }
    lastGenerationRef.current = loadingStatus.generation
  }, [loadingStatus])

  // Drive monotonic elapsed clock and gentle within-stage asymptotic progress smoothing at 10Hz.
  useEffect(() => {
    const timer = setInterval(() => {
      const nextElapsed = Math.max(0, Date.now() - startedAtRef.current)
      setElapsedMs(nextElapsed)
      setDisplayProgress(prev =>
        stepAsymptoticDisplayProgress({
          currentDisplay: prev,
          realStatus: latestStatusRef.current,
          sceneReady
        })
      )
    }, 100)
    return () => clearInterval(timer)
  }, [sceneReady])

  const state = resolveLoadingStateMachine({
    elapsedMs,
    expectedLoadTier: expectation.expectedLoadTier,
    activityMounted,
    sceneReady
  })

  // When scene becomes ready in Phase 2/3, fill progress to 100% over 180ms before 350ms reveal fade.
  useEffect(() => {
    if (!state.canRevealNow) {
      setReadyFillSettled(false)
      return
    }
    setDisplayProgress(1)
    if (state.phase === 'phase1_intro') {
      setReadyFillSettled(true)
      return
    }
    const fillTimer = setTimeout(() => setReadyFillSettled(true), LOADING_PHASE_TIMINGS.readyFillDurationMs)
    return () => clearTimeout(fillTimer)
  }, [state.canRevealNow, state.phase])

  const revealing = state.canRevealNow && readyFillSettled

  useEffect(() => {
    if (!revealing) return
    const timer = setTimeout(onDismiss, LOADING_PHASE_TIMINGS.revealFadeDurationMs)
    return () => clearTimeout(timer)
  }, [onDismiss, revealing])

  // Official track resolves the world's single high-res artwork (<= 14 MB) or intro still;
  // Public demo track strictly passes null so the pure procedural East Asian ink-wash backdrop renders.
  const resolvedWorldArt = useMemo(() => {
    if (packMode === 'demo') return null
    if (explicitPosterUrl) return explicitPosterUrl
    const sceneKey = segment?.worldBinding?.worldId ?? segment?.id
    if (sceneKey) {
      const art = getSceneArt(resolveSceneVisualId(sceneKey))
      if (art && !art.startsWith('data:image/svg+xml')) return art
    }
    return assets?.[mode]?.frames?.[0] ?? null
  }, [packMode, explicitPosterUrl, segment?.worldBinding?.worldId, segment?.id, assets, mode])

  return (
    <VisualShell
      variant={visualVariant}
      phase={state.phase}
      expectedLoadTier={expectation.expectedLoadTier}
      expectation={expectation}
      loadingStatus={loadingStatus}
      displayProgress={displayProgress}
      elapsedMs={elapsedMs}
      revealing={revealing}
      showProgressBar={state.showProgressBar}
      showRouteBriefing={state.showRouteBriefing}
      showMinimalEscape={state.showMinimalEscape}
      mode={mode}
      packMode={packMode}
      settingsOpen={settingsOpen}
      badge={badge}
      title={title}
      subtitle={subtitle}
      posterUrl={resolvedWorldArt}
      routeBrief={routeBrief}
      onSwitchToMinimal={onSwitchToMinimal}
      onReturnToPrep={onReturnToPrep}
    />
  )
}
