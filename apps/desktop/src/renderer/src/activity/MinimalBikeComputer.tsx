import { useId, useMemo, type CSSProperties } from 'react'
import { BRAND_ASSETS } from '../assets/design-v2/sceneVisualRegistry'
import type { MinimalLayout } from '../../../shared/contracts'
import type { CatalogSegment } from '../../../shared/segmentContracts'
import type { ActivitySession, WorkoutSession } from '../ActivityPage'
import type { Snapshot } from '../api'
import type { WorkoutPowerTarget } from '../workoutTypes'
import { buildZoneColorStops, FTP_ZONES, getFtpZone } from '../workoutZones'
import { segmentGradeColor } from './SegmentElevationDock'
import { segmentClock } from './SegmentHud'
import { liveMetric } from './telemetryStore'
import './MinimalBikeComputer.css'

export type MinimalBikeComputerProps = {
  session: ActivitySession
  snapshot: Snapshot
  displaySnapshot: Snapshot
  ready: boolean
  layout: MinimalLayout
  pinned: boolean
  safetyAlert: string | null
  notice?: string | null
  busy: boolean
  freeRide: boolean
  canIntensity: boolean
  canDifficulty: boolean
  canPause: boolean
  canSkip: boolean
  difficulty: number
  activeSegment?: CatalogSegment | null
  onToggleLayout(): void
  onTogglePinned(): void
  onExpand(): void
  onChangeIntensity(delta: -1 | 1): void
  onChangeDifficulty(delta: number): void
  onTogglePause(): void
  onSkip(): void
  onEnterSegment?(): void
}

const ZONE_LABELS: Record<1 | 2 | 3 | 4 | 5 | 6 | 7, string> = {
  1: 'Z1 RECOVERY',
  2: 'Z2 ENDURANCE',
  3: 'Z3 TEMPO',
  4: 'Z4 THRESHOLD',
  5: 'Z5 VO2 MAX',
  6: 'Z6 ANAEROBIC',
  7: 'Z7 SPRINT'
}

const ZONE_BOUNDS = [0, ...FTP_ZONES.slice(0, 6).map(z => z.maxRatio), 1.8]
const ARC_START_DEG = 148
const ARC_SPAN_DEG = 244

function arcRad(ratio: number): number {
  return ((ARC_START_DEG + ARC_SPAN_DEG * Math.max(0, Math.min(1, ratio))) * Math.PI) / 180
}

function arcPoint(cx: number, cy: number, r: number, ratio: number): [number, number] {
  const a = arcRad(ratio)
  return [cx + Math.cos(a) * r, cy + Math.sin(a) * r]
}

function arcPath(cx: number, cy: number, r: number, a: number, b: number): string {
  const [x1, y1] = arcPoint(cx, cy, r, a)
  const [x2, y2] = arcPoint(cx, cy, r, b)
  const large = (b - a) * ARC_SPAN_DEG > 180 ? 1 : 0
  return `M ${x1.toFixed(1)} ${y1.toFixed(1)} A ${r} ${r} 0 ${large} 1 ${x2.toFixed(1)} ${y2.toFixed(1)}`
}

function formatCompactDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00'
  const rounded = Math.round(seconds)
  const hours = Math.floor(rounded / 3600)
  const minutes = Math.floor((rounded % 3600) / 60)
  const secs = rounded % 60
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
  }
  return `${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
}

function targetRange(target: WorkoutPowerTarget): [number, number] {
  return target.shape === 'STEADY' ? [target.value, target.value] : [target.start, target.end]
}

function safeRatio(ratio: number): number {
  return Number.isFinite(ratio) && ratio >= 0 ? ratio : 0
}

function stripHeightPercent(ratio: number, scaleMax: number): number {
  const floor = 0.25
  const span = Math.max(0.5, scaleMax - floor)
  const normalized = (safeRatio(ratio) - floor) / span
  return Math.max(24, Math.min(96, 24 + normalized * 72))
}

function MinimalDualRingArc({
  layout,
  ftp,
  watts,
  target,
  cadence,
  cadenceTarget
}: {
  layout: MinimalLayout
  ftp: number
  watts: number | null
  target: number | null
  cadence: number | null
  cadenceTarget: readonly [number, number] | null
}) {
  const isCompact = layout === 'compact'
  const viewBox = isCompact ? '0 0 164 134' : '0 0 220 166'
  const cx = isCompact ? 82 : 110
  const cy = isCompact ? 74 : 94
  const outerR = isCompact ? 59 : 80
  const innerR = isCompact ? 48 : 66
  const maxPower = Math.max(ftp * 1.8, (target ?? 0) + 10)
  const pRatio = (w: number) => Math.max(0, Math.min(1, w / maxPower))
  const cRatio = (rpm: number) => Math.max(0, Math.min(1, (rpm - 50) / 70))
  const [targetLow, targetHigh] = target !== null ? [Math.max(0, target - 10), target + 10] : [0, 0]
  const cadenceOut = cadence !== null && cadenceTarget !== null && (cadence < cadenceTarget[0] || cadence > cadenceTarget[1])
  const [kx, ky] = arcPoint(cx, cy, innerR, cRatio(cadence ?? 50))

  return (
    <svg viewBox={viewBox} role="img" aria-label="功率区间与踏频弧形仪表">
      {FTP_ZONES.map((zone, i) => {
        const lo = pRatio(ftp * ZONE_BOUNDS[i]) + 0.008
        const hi = (i === 6 ? 1 : pRatio(ftp * ZONE_BOUNDS[i + 1])) - 0.008
        if (hi <= lo) return null
        return (
          <g key={zone.id}>
            <path d={arcPath(cx, cy, outerR, lo, hi)} stroke={zone.color} strokeWidth={isCompact ? 4.8 : 5.4} strokeLinecap="round" fill="none" opacity="0.25" />
            {watts !== null && pRatio(watts) > lo && (
              <path d={arcPath(cx, cy, outerR, lo, Math.min(hi, pRatio(watts)))} stroke={zone.color} strokeWidth={isCompact ? 4.8 : 5.4} strokeLinecap="round" fill="none" opacity="0.96" />
            )}
          </g>
        )
      })}

      {target !== null && (
        <path
          d={arcPath(cx, cy, outerR + (isCompact ? 5.5 : 6.5), pRatio(targetLow), pRatio(targetHigh))}
          stroke="#ffe39a"
          strokeWidth={isCompact ? 2.1 : 2.4}
          strokeLinecap="round"
          fill="none"
          opacity={watts === null ? 0.38 : 0.94}
          data-arc="power-target"
        />
      )}

      {watts !== null && (() => {
        const t = pRatio(watts)
        const [nx, ny] = arcPoint(cx, cy, outerR, t)
        const rot = (arcRad(t) * 180) / Math.PI
        return (
          <g transform={`translate(${nx.toFixed(1)} ${ny.toFixed(1)}) rotate(${rot.toFixed(1)})`}>
            <line x1="-5.5" y1="0" x2="5.5" y2="0" stroke="#dfaf51" strokeWidth="6" strokeLinecap="round" opacity="0.45" />
            <line x1="-4.5" y1="0" x2="4.5" y2="0" stroke="#fff6d6" strokeWidth="2.4" strokeLinecap="round" />
          </g>
        )
      })()}

      <path d={arcPath(cx, cy, innerR, 0, 1)} stroke="#8ab8be" strokeWidth="1.35" fill="none" opacity="0.34" />
      {cadenceTarget && (
        <path
          d={arcPath(cx, cy, innerR, cRatio(cadenceTarget[0]), cRatio(cadenceTarget[1]))}
          stroke="#65e9e1"
          strokeWidth="2.8"
          strokeLinecap="round"
          fill="none"
          opacity={cadence === null ? 0.38 : 0.92}
          data-arc="cadence-target"
        />
      )}
      {cadence !== null && !cadenceTarget && (
        <path
          d={arcPath(cx, cy, innerR, 0, cRatio(cadence))}
          stroke="#65e9e1"
          strokeWidth="2"
          strokeLinecap="round"
          fill="none"
          opacity="0.72"
        />
      )}
      {cadence !== null && (
        <circle cx={kx.toFixed(1)} cy={ky.toFixed(1)} r={isCompact ? 3 : 3.4} fill={cadenceOut ? '#ffaf70' : '#91fff5'} />
      )}
    </svg>
  )
}

function MinimalWorkoutStrip({ session, snapshot }: { session: WorkoutSession; snapshot: Snapshot }) {
  const activity = snapshot.activity!
  const svgScope = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const steps = session.workout.steps
  const sumDuration = steps.reduce((sum, step) => sum + Math.max(0, step.durationSeconds), 0)
  const totalSeconds = Math.max(1, activity.duration_seconds || sumDuration)
  const timelineSeconds = Math.max(0, Math.min(totalSeconds, activity.timeline_seconds))
  const intensityScale = Number.isFinite(activity.intensity_percent) && activity.intensity_percent > 0
    ? activity.intensity_percent / 100
    : 1
  const maxEffRatio = steps.reduce((max, step) => {
    if (!step.powerTarget) return max
    const [a, b] = targetRange(step.powerTarget)
    return Math.max(max, safeRatio(a) * intensityScale, safeRatio(b) * intensityScale)
  }, 0)
  const scaleMax = Math.min(1.55, Math.max(1.0, maxEffRatio * 1.08))
  const playheadPct = Math.max(0, Math.min(100, (timelineSeconds / totalSeconds) * 100))

  let cursor = 0
  return (
    <div className="minimal-profile" aria-label="迷你课程功率轮廓">
      <ol className="minimal-profile__steps">
        {steps.map((step, index) => {
          const target = step.powerTarget
          const [a, b] = target ? targetRange(target) : [0, 0]
          const startEff = safeRatio(a) * intensityScale
          const endEff = safeRatio(b) * intensityScale
          const colors = target
            ? buildZoneColorStops(startEff, endEff)
            : [{ offset: 0, color: '#76c9c4' }, { offset: 1, color: '#76c9c4' }]
          const stepStart = cursor
          cursor += step.durationSeconds
          const current = index === activity.step.index
          const phase = current ? 'current' : index < activity.step.index ? 'complete' : 'upcoming'
          const stepProgress = step.durationSeconds > 0
            ? Math.max(0, Math.min(1, (timelineSeconds - stepStart) / step.durationSeconds))
            : 0
          const fillPct = phase === 'complete' ? 100 : phase === 'current' ? stepProgress * 100 : 0
          const startHeight = target ? stripHeightPercent(startEff, scaleMax) : 36
          const endHeight = target ? stripHeightPercent(endEff, scaleMax) : 36
          const isRamp = Boolean(target?.shape === 'RAMP' && Math.abs(startHeight - endHeight) > 0.5)
          const gradId = `mp-grad-${svgScope}-${index}`
          const clipId = `mp-clip-${svgScope}-${index}`
          const topL = (100 - startHeight).toFixed(1)
          const topR = (100 - endHeight).toFixed(1)
          const polygon = `0,${topL} 100,${topR} 100,100 0,100`
          const stepFill = `linear-gradient(90deg, ${colors.map(stop => `${stop.color} ${(stop.offset * 100).toFixed(1)}%`).join(', ')})`
          return (
            <li
              key={step.id}
              data-phase={phase}
              style={{ flexGrow: Math.max(1, step.durationSeconds), '--step-color': colors[0].color, '--step-fill': stepFill } as CSSProperties}
            >
              {isRamp ? (
                <div className="minimal-profile__bar minimal-profile__bar--ramp">
                  <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
                    <defs>
                      <linearGradient id={gradId} x1="0" y1="0" x2="1" y2="0">
                        {colors.map((stop, idx) => <stop key={idx} offset={`${(stop.offset * 100).toFixed(1)}%`} stopColor={stop.color} />)}
                      </linearGradient>
                      {fillPct > 0 && <clipPath id={clipId}><rect x="0" y="0" width={fillPct.toFixed(2)} height="100" /></clipPath>}
                    </defs>
                    <polygon points={polygon} fill={`url(#${gradId})`} fillOpacity="0.24" />
                    {fillPct > 0 && <polygon points={polygon} fill={`url(#${gradId})`} fillOpacity="0.88" clipPath={`url(#${clipId})`} />}
                  </svg>
                </div>
              ) : (
                <div className="minimal-profile__bar" style={{ height: `${startHeight.toFixed(1)}%` }}>
                  <span className="minimal-profile__fill" style={{ width: `${fillPct.toFixed(2)}%` }} />
                </div>
              )}
            </li>
          )
        })}
      </ol>
      <span className="minimal-profile__playhead" style={{ left: `${playheadPct.toFixed(2)}%` }} aria-hidden="true" />
    </div>
  )
}

function MinimalSegmentStrip({ segment, riderMeters = 0 }: { segment: CatalogSegment; riderMeters?: number }) {
  const { totalTrackMeters } = segment.trackBounds
  const clamped = Math.max(0, Math.min(totalTrackMeters, riderMeters))
  const playheadPct = totalTrackMeters > 0 ? (clamped / totalTrackMeters) * 100 : 0
  const shape = useMemo(() => {
    const { yAltitudeMeters, gradePercent, stepMeters } = segment.profileGrid
    const low = Math.min(...yAltitudeMeters)
    const range = Math.max(1, Math.max(...yAltitudeMeters) - low)
    const count = Math.min(60, yAltitudeMeters.length - 1)
    const stride = Math.max(1, Math.floor((yAltitudeMeters.length - 1) / count))
    const bars: Array<{ x: number; w: number; h: number; color: string }> = []
    for (let i = 0; i < yAltitudeMeters.length - 1; i += stride) {
      const next = Math.min(yAltitudeMeters.length - 1, i + stride)
      const x = (i * stepMeters) / totalTrackMeters * 100
      const w = ((next - i) * stepMeters) / totalTrackMeters * 100
      const alt = (yAltitudeMeters[i] + yAltitudeMeters[next]) / 2
      const h = Math.max(20, 18 + ((alt - low) / range) * 78)
      bars.push({ x, w: Math.max(0.8, w), h, color: segmentGradeColor(gradePercent[i] ?? 0) })
    }
    return bars
  }, [segment, totalTrackMeters])

  return (
    <div className="minimal-profile minimal-profile--segment" aria-label="迷你赛段高程轮廓">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        {shape.map((bar, i) => (
          <rect
            key={i}
            x={bar.x.toFixed(2)}
            y={(100 - bar.h).toFixed(2)}
            width={bar.w.toFixed(2)}
            height={bar.h.toFixed(2)}
            fill={bar.color}
            opacity={bar.x <= playheadPct ? 0.92 : 0.34}
          />
        ))}
      </svg>
      <span className="minimal-profile__playhead" style={{ left: `${playheadPct.toFixed(2)}%` }} aria-hidden="true" />
    </div>
  )
}

export function MinimalBikeComputer({
  session,
  snapshot,
  displaySnapshot,
  ready,
  layout,
  pinned,
  safetyAlert,
  notice,
  busy,
  freeRide,
  canIntensity,
  canDifficulty,
  canPause,
  canSkip,
  difficulty,
  activeSegment,
  onToggleLayout,
  onTogglePinned,
  onExpand,
  onChangeIntensity,
  onChangeDifficulty,
  onTogglePause,
  onSkip,
  onEnterSegment
}: MinimalBikeComputerProps) {
  const isSegment = session.kind === 'segment_sim'
  const activity = snapshot.activity!
  const step = isSegment ? undefined : session.workout.steps[activity.step.index] ?? session.workout.steps[0]
  const segmentLive = isSegment ? snapshot.segment_session : null
  const routeFacts = snapshot.virtual_kinematics
  const watts = liveMetric(displaySnapshot.telemetry.power)
  const cadence = liveMetric(displaySnapshot.telemetry.cadence)
  const hr = liveMetric(displaySnapshot.telemetry.heart_rate)
  const target = isSegment || freeRide || !step?.powerTarget ? null : activity.resolved_intent_target_watts
  const isRamp = !isSegment && step?.powerTarget?.shape === 'RAMP'
  const cadenceTarget: readonly [number, number] | null = step?.cadenceTarget
    ? [step.cadenceTarget.minRpm, step.cadenceTarget.maxRpm]
    : null

  const zone = useMemo(() => {
    const ratio = watts !== null && session.ftp > 0
      ? watts / session.ftp
      : target !== null && session.ftp > 0
        ? target / session.ftp
        : 0.65
    return getFtpZone(Math.max(0, ratio))
  }, [session.ftp, target, watts])

  const paused = activity.state === 'paused'
  const waiting = activity.state === 'waiting_for_motion'
  const climbing = segmentLive?.phase === 'in_segment'
  const grade = ready ? routeFacts?.grade_percent ?? null : null
  const title = isSegment ? (segmentLive?.segment_name ?? session.segment.name) : session.workout.name
  const modeChip = paused
    ? '已暂停'
    : waiting
      ? '踩踏启动'
      : isSegment
        ? (freeRide ? '自由骑' : `SIM ${difficulty}%`)
        : (freeRide ? 'FREE' : 'ERG')

  const primaryTimerLabel = isSegment
    ? (climbing ? '赛段用时' : '本圈用时')
    : '阶段剩余'
  const primaryTimerValue = isSegment
    ? segmentClock(climbing ? segmentLive.segment_timer_seconds : snapshot.current_lap?.timer_seconds ?? activity.elapsed_seconds, true)
    : formatCompactDuration(activity.step.remaining_seconds)

  const secondaryLabel = isSegment
    ? (climbing ? '距终点' : '已骑时长')
    : '已骑 / 总计'
  const secondaryValue = isSegment
    ? (climbing
      ? `${Math.ceil(segmentLive.segment_distance_remaining_meters)} m`
      : formatCompactDuration(activity.elapsed_seconds))
    : formatCompactDuration(activity.elapsed_seconds)
  const secondarySuffix = isSegment ? '' : `/${formatCompactDuration(activity.duration_seconds)}`

  const headunitStyle = {
    '--minimal-zone-color': zone.color
  } as CSSProperties

  const controlsPinned = paused || waiting || Boolean(notice)
  const targetLabelText = isSegment
    ? (grade === null ? '坡度 —' : `坡度 ${grade >= 0 ? '+' : ''}${grade.toFixed(1)}%`)
    : freeRide
      ? 'FREE RIDE'
      : target === null
        ? '— W'
        : isRamp
          ? `↗ ${target} W`
          : `${target} W`

  return (
    <section
      className={`minimal-headunit minimal-headunit--${layout}`}
      data-minimal-layout={layout}
      data-controls-pinned={controlsPinned || undefined}
      style={headunitStyle}
      aria-label="CycleStop 极简虚拟码表"
    >
      <div className="minimal-win-drag-bar" aria-hidden="true">
        <span className="minimal-win-drag-bar__label">CYCLESTOP MINI</span>
      </div>

      <div className="minimal-oled">
        <header className="minimal-oled__top">
          <div className="minimal-oled__identity">
            <span className="minimal-oled__dot" aria-hidden="true" />
            <span className="minimal-oled__title" title={title}>{title}</span>
            <span className={`minimal-oled__chip${paused ? ' minimal-oled__chip--paused' : ''}`}>{modeChip}</span>
          </div>
          <div className="minimal-oled__actions">
            <button
              type="button"
              className="minimal-icon-btn"
              onClick={onToggleLayout}
              aria-label={layout === 'portrait' ? '切换紧凑方盒码表样式' : '切换竖屏经典码表样式'}
              title={layout === 'portrait' ? '切换样式 B（紧凑方盒）' : '切换样式 A（竖屏码表）'}
            >
              <svg viewBox="0 0 14 14" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                {layout === 'portrait' ? (
                  <>
                    <rect x="1.5" y="3.2" width="11" height="7.6" rx="1.6" />
                    <line x1="6.2" y1="3.4" x2="6.2" y2="10.6" />
                  </>
                ) : (
                  <>
                    <rect x="3.4" y="1.5" width="7.2" height="11" rx="1.6" />
                    <line x1="3.6" y1="7.4" x2="10.4" y2="7.4" />
                  </>
                )}
              </svg>
            </button>
            <button
              type="button"
              className="minimal-icon-btn"
              aria-pressed={pinned}
              onClick={onTogglePinned}
              aria-label={pinned ? '取消窗口置顶' : '开启窗口置顶'}
              title={pinned ? '已置顶（点击取消）' : '窗口置顶'}
            >
              <svg viewBox="0 0 14 14" width="12" height="12" fill={pinned ? 'currentColor' : 'none'} fillOpacity={pinned ? '0.25' : '0'} stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M5 2.2h4l-.6 3.1 1.8 1.9v1.1H3.8V7.2l1.8-1.9L5 2.2Z" />
                <line x1="7" y1="8.3" x2="7" y2="12.2" />
              </svg>
            </button>
            <button
              type="button"
              className="minimal-icon-btn minimal-icon-btn--expand"
              onClick={onExpand}
              aria-label="还原常规视图"
              title="还原大窗 (M)"
            >
              <svg viewBox="0 0 14 14" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <polyline points="8.5 2.2 11.8 2.2 11.8 5.5" />
                <polyline points="5.5 11.8 2.2 11.8 2.2 8.5" />
                <line x1="11.6" y1="2.4" x2="7.8" y2="6.2" />
                <line x1="2.4" y1="11.6" x2="6.2" y2="7.8" />
              </svg>
            </button>
          </div>
        </header>

        {safetyAlert && (
          <div className="minimal-alert" role="alert">
            <span>{safetyAlert}</span>
            <button type="button" onClick={onExpand}>展开处理</button>
          </div>
        )}

        {layout === 'portrait' ? (
          <>
            <div className="minimal-gauge minimal-gauge--portrait">
              <MinimalDualRingArc
                layout="portrait"
                ftp={session.ftp}
                watts={watts}
                target={target}
                cadence={cadence}
                cadenceTarget={cadenceTarget}
              />
              <div className="minimal-gauge__center">
                <span className="minimal-gauge__zone">{ZONE_LABELS[zone.id]}</span>
                <strong className="minimal-gauge__watts" data-reading="power">{watts === null ? '—' : Math.round(watts)}</strong>
                <span className="minimal-gauge__unit">WATTS</span>
                <div className="minimal-gauge__pill">
                  {isSegment ? (
                    <b style={{ color: grade === null ? undefined : segmentGradeColor(grade) }}>{targetLabelText}</b>
                  ) : (
                    <>
                      {!freeRide && <span>目标</span>}
                      <b>{targetLabelText}</b>
                      {!freeRide && <span>· {activity.intensity_percent}%</span>}
                    </>
                  )}
                </div>
              </div>
            </div>

            <div className="minimal-tiles">
              <div className="minimal-tile">
                <span className="minimal-tile__k"><span><i className="minimal-heart">♥</i> 心率</span><span>BPM</span></span>
                <span className="minimal-tile__v minimal-tile__v--hr" data-reading="heart-rate">{hr === null ? '—' : Math.round(hr)}</span>
              </div>
              <div className="minimal-tile">
                <span className="minimal-tile__k"><span>踏频</span><span>RPM</span></span>
                <span className="minimal-tile__v minimal-tile__v--cad" data-reading="cadence">{cadence === null ? '—' : Math.round(cadence)}</span>
              </div>
              <div className="minimal-tile">
                <span className="minimal-tile__k"><span>{primaryTimerLabel}</span></span>
                <span className="minimal-tile__v minimal-tile__v--time" data-reading="step-remaining">{primaryTimerValue}</span>
              </div>
              <div className="minimal-tile">
                <span className="minimal-tile__k"><span>{secondaryLabel}</span></span>
                <span className="minimal-tile__v minimal-tile__v--sub">
                  {secondaryValue}
                  {secondarySuffix && <small>{secondarySuffix}</small>}
                </span>
              </div>
            </div>
          </>
        ) : (
          <div className="minimal-compact-body">
            <div className="minimal-gauge minimal-gauge--compact">
              <MinimalDualRingArc
                layout="compact"
                ftp={session.ftp}
                watts={watts}
                target={target}
                cadence={cadence}
                cadenceTarget={cadenceTarget}
              />
              <div className="minimal-gauge__center">
                <span className="minimal-gauge__zone">Z{zone.id}</span>
                <strong className="minimal-gauge__watts" data-reading="power">{watts === null ? '—' : Math.round(watts)}</strong>
                <div className="minimal-gauge__pill">
                  {isSegment ? (
                    <b style={{ color: grade === null ? undefined : segmentGradeColor(grade) }}>{targetLabelText}</b>
                  ) : (
                    <>
                      {!freeRide && <span>目标</span>}
                      <b>{targetLabelText}</b>
                    </>
                  )}
                </div>
              </div>
            </div>

            <div className="minimal-compact-stack">
              <div className="minimal-tile minimal-tile--banner">
                <span className="minimal-tile__k">{primaryTimerLabel}</span>
                <span className="minimal-tile__v minimal-tile__v--gold" data-reading="step-remaining">{primaryTimerValue}</span>
              </div>
              <div className="minimal-compact-pair">
                <div className="minimal-tile">
                  <span className="minimal-tile__k"><span><i className="minimal-heart">♥</i> 心率</span></span>
                  <span className="minimal-tile__v minimal-tile__v--hr" data-reading="heart-rate">{hr === null ? '—' : Math.round(hr)}</span>
                </div>
                <div className="minimal-tile">
                  <span className="minimal-tile__k">踏频</span>
                  <span className="minimal-tile__v minimal-tile__v--cad" data-reading="cadence">{cadence === null ? '—' : Math.round(cadence)}</span>
                </div>
              </div>
            </div>
          </div>
        )}

        <div className="minimal-oled__footer">
          {isSegment && activeSegment ? (
            <MinimalSegmentStrip segment={activeSegment} riderMeters={segmentLive?.route_s_meters} />
          ) : !isSegment ? (
            <MinimalWorkoutStrip session={session} snapshot={snapshot} />
          ) : null}

          <div className="minimal-quick-bar" role="toolbar" aria-label="极简快捷控制" aria-busy={busy}>
            {isSegment ? (
              <div className="minimal-stepper">
                <button
                  type="button"
                  aria-label="坡度感减少 5%"
                  disabled={!canDifficulty || difficulty <= 30}
                  onClick={() => onChangeDifficulty(-5)}
                >−</button>
                <output>{difficulty}%</output>
                <button
                  type="button"
                  aria-label="坡度感增加 5%"
                  disabled={!canDifficulty || difficulty >= 100}
                  onClick={() => onChangeDifficulty(5)}
                >＋</button>
              </div>
            ) : (
              <div className="minimal-stepper">
                <button
                  type="button"
                  aria-label="Intensity 减少 1%"
                  disabled={!canIntensity || activity.intensity_percent <= 50}
                  onClick={() => onChangeIntensity(-1)}
                >−</button>
                <output>{activity.intensity_percent}%</output>
                <button
                  type="button"
                  aria-label="Intensity 增加 1%"
                  disabled={!canIntensity || activity.intensity_percent >= 125}
                  onClick={() => onChangeIntensity(1)}
                >＋</button>
              </div>
            )}

            <button type="button" disabled={!canPause} onClick={onTogglePause}>
              {paused ? '继续' : '暂停'}
            </button>

            {isSegment ? (
              segmentLive?.phase === 'warmup' && onEnterSegment ? (
                <button type="button" disabled={busy} onClick={onEnterSegment}>进引道</button>
              ) : null
            ) : (
              <button type="button" disabled={!canSkip} onClick={onSkip}>跳步</button>
            )}

            <button type="button" className="minimal-quick-bar__expand" onClick={onExpand}>展开</button>
          </div>
        </div>

        {notice && <div className="minimal-notice" role="status">{notice}</div>}
      </div>

      <footer className="minimal-chin" aria-label="CycleStop 标识">
        <div className="minimal-chin__brand">
          <img className="minimal-chin__mark" src={BRAND_ASSETS.markA1} alt="" />
          <span className="minimal-chin__word">CycleStop</span>
        </div>
      </footer>
    </section>
  )
}
