import { useState, type PointerEvent as ReactPointerEvent } from 'react'
import {
  computeScrubTelemetry,
  zoneColorForRatio,
  type PlazaProfileStep,
  type ScrubTelemetry
} from './coursePlazaModel'

type ProfileSvgProps = {
  steps: readonly PlazaProfileStep[]
  width?: number
  height?: number
  compact?: boolean
  showFtpLine?: boolean
  activeStepIndex?: number | null
  className?: string
}

export function CoursePlazaProfileSvg({
  steps,
  width = 340,
  height = 84,
  compact = false,
  showFtpLine = true,
  activeStepIndex = null,
  className = 'cp-svg-profile'
}: ProfileSvgProps) {
  const top = compact ? 4 : 7
  const bot = height - (compact ? 3 : 6)
  const total = steps.reduce((sum, s) => sum + Math.max(0, s.durationSeconds), 0) || 1
  const yOf = (ratio: number) => bot - (Math.max(0.06, Math.min(ratio, 1.5)) / 1.5) * (bot - top)

  let x = 0
  const shapes = steps.map((st, idx) => {
    const w = (Math.max(0, st.durationSeconds) / total) * width
    const curX = x
    x += w
    const isActive = activeStepIndex !== null && activeStepIndex === idx
    const isDimmed = activeStepIndex !== null && activeStepIndex !== idx

    if (st.powerRatio === null) {
      const y = yOf(0.5)
      return (
        <rect
          key={idx}
          x={curX.toFixed(1)}
          y={y.toFixed(1)}
          width={Math.max(0.8, w).toFixed(1)}
          height={Math.max(0, bot - y).toFixed(1)}
          fill="rgba(140,152,164,0.38)"
          opacity={isDimmed ? 0.45 : 1}
          data-step={idx}
        />
      )
    }

    const r1 = st.powerRatio[0]
    const r2 = st.powerRatio[1] ?? r1
    const color = zoneColorForRatio((r1 + r2) / 2)
    const points = `${curX.toFixed(1)},${bot} ${curX.toFixed(1)},${yOf(r1).toFixed(1)} ${(curX + w).toFixed(1)},${yOf(r2).toFixed(1)} ${(curX + w).toFixed(1)},${bot}`
    return (
      <polygon
        key={idx}
        points={points}
        fill={color}
        fillOpacity={isActive ? 1 : isDimmed ? 0.48 : 0.92}
        data-step={idx}
      />
    )
  })

  return (
    <svg className={className} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden="true">
      {shapes}
      {showFtpLine && (
        <line
          x1={0}
          x2={width}
          y1={yOf(1.0).toFixed(1)}
          y2={yOf(1.0).toFixed(1)}
          stroke="currentColor"
          strokeOpacity="0.24"
          strokeWidth="1"
          strokeDasharray="3 3"
        />
      )}
    </svg>
  )
}

export type ScrubbablePowerCurveProps = {
  steps: readonly PlazaProfileStep[]
  ftpWatts: number
  intensityPercent: number
  onActiveStepChange?(stepIndex: number | null): void
}

export function ScrubbablePowerCurve({
  steps,
  ftpWatts,
  intensityPercent,
  onActiveStepChange
}: ScrubbablePowerCurveProps) {
  const [scrub, setScrub] = useState<ScrubTelemetry | null>(null)

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    if (!rect || rect.width <= 0) return
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
    const next = computeScrubTelemetry(steps, ratio, ftpWatts, intensityPercent)
    setScrub(next)
    onActiveStepChange?.(next?.stepIndex ?? null)
  }

  const handlePointerLeave = () => {
    setScrub(null)
    onActiveStepChange?.(null)
  }

  return (
    <div className="cp-scrub-box" data-testid="launch-scrubbable-curve">
      <div className="cp-scrub-hud" data-testid="launch-scrub-hud">
        {scrub ? (
          <>
            <strong className="cp-scrub-hud__seg">
              <span className="cp-scrub-hud__dot" style={{ background: scrub.zoneColor }} />
              {scrub.stepName} · {scrub.durationLabel}
            </strong>
            <span className="cp-scrub-hud__watts">
              {scrub.wattsLabel}
              {scrub.cadenceLabel ? ` · ${scrub.cadenceLabel}` : ''}
            </span>
          </>
        ) : (
          <>
            <span>{steps.length} 段</span>
            <span className="cp-scrub-hud__watts">
              FTP {ftpWatts} W{intensityPercent !== 100 ? ` · ${intensityPercent}%` : ''}
            </span>
          </>
        )}
      </div>
      <div
        className="cp-scrub-chart"
        onPointerMove={handlePointerMove}
        onPointerLeave={handlePointerLeave}
        data-testid="launch-scrub-surface"
      >
        <CoursePlazaProfileSvg
          steps={steps}
          width={420}
          height={108}
          showFtpLine
          activeStepIndex={scrub?.stepIndex ?? null}
        />
        {scrub && (
          <div
            className="cp-scrub-cursor"
            style={{ left: `${(scrub.ratio * 100).toFixed(2)}%` }}
            data-testid="launch-scrub-cursor"
          />
        )}
      </div>
    </div>
  )
}
