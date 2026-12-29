import { useId, type CSSProperties } from 'react'
import type { Workout, WorkoutPowerTarget } from './workoutTypes'
import { buildZoneColorStops } from './workoutZones'
import './WorkoutThumbnail.css'

const VIEWBOX_WIDTH = 720
const VIEWBOX_HEIGHT = 180
const PLOT_TOP = 14
const PLOT_BOTTOM = 164
const FREE_RIDE_RATIO = 0.48

type Props = {
  workout: Workout
  className?: string
  maxFtpRatio?: number
  style?: CSSProperties
}

function targetRange(target: WorkoutPowerTarget | null): [number, number] {
  if (!target) return [0, 0]
  return target.shape === 'STEADY' ? [target.value, target.value] : [target.start, target.end]
}

function ratioToY(ratio: number, maxFtpRatio: number) {
  const clamped = Math.max(0, Math.min(ratio, maxFtpRatio))
  return PLOT_BOTTOM - (clamped / maxFtpRatio) * (PLOT_BOTTOM - PLOT_TOP)
}

function buildSegments(workout: Workout, maxFtpRatio: number) {
  const duration = workout.steps.reduce((sum, step) => sum + step.durationSeconds, 0) || 1
  let elapsed = 0
  return workout.steps.map((step) => {
    const x = (elapsed / duration) * VIEWBOX_WIDTH
    const width = (step.durationSeconds / duration) * VIEWBOX_WIDTH
    const isFreeRide = step.powerTarget === null
    const [startRatio, endRatio] = isFreeRide ? [FREE_RIDE_RATIO, FREE_RIDE_RATIO] : targetRange(step.powerTarget)
    const yStart = ratioToY(startRatio, maxFtpRatio)
    const yEnd = ratioToY(endRatio, maxFtpRatio)
    elapsed += step.durationSeconds
    return {
      id: step.id,
      x,
      width,
      yStart,
      yEnd,
      isFreeRide,
      target: step.powerTarget,
      path: `M ${x} ${PLOT_BOTTOM} L ${x} ${yStart} L ${x + width} ${yEnd} L ${x + width} ${PLOT_BOTTOM} Z`,
    }
  })
}

export function WorkoutThumbnail({ workout, className = '', maxFtpRatio = 1.5, style }: Props) {
  const componentId = useId().replaceAll(':', '')
  const segments = buildSegments(workout, maxFtpRatio)
  const ariaLabel = `${workout.name}，${Math.round(workout.metrics.durationSeconds / 60)} 分钟，${workout.steps.length} 个训练阶段`

  return (
    <figure className={`workout-thumbnail ${className}`.trim()} style={style} aria-label={ariaLabel}>
      <svg className="workout-thumbnail__chart" viewBox="0 0 720 180" role="img" aria-label={ariaLabel} preserveAspectRatio="none">
        <defs>
          <linearGradient id={`${componentId}-surface`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#fff8dc" stopOpacity=".12" />
            <stop offset="38%" stopColor="#fff8dc" stopOpacity=".025" />
            <stop offset="100%" stopColor="#001a17" stopOpacity=".12" />
          </linearGradient>
          {segments.map((segment, index) => {
            const [start, end] = targetRange(segment.target)
            return (
              <linearGradient id={`${componentId}-segment-${index}`} key={`${segment.id}-gradient`} x1="0" y1="0" x2="1" y2="0">
                {buildZoneColorStops(start, end).map((stop, stopIndex) => (
                  <stop key={stopIndex} offset={`${stop.offset * 100}%`} stopColor={stop.color} />
                ))}
              </linearGradient>
            )
          })}
        </defs>
        <rect className="workout-thumbnail__backdrop" width="720" height="180" rx="10" />
        {segments.map((segment, index) => (
          segment.isFreeRide ? (
            <g key={segment.id} className="workout-thumbnail__segment workout-thumbnail__segment--freeride">
              <rect
                className="workout-thumbnail__freeride-band"
                x={segment.x}
                y={segment.yStart}
                width={segment.width}
                height={Math.max(0, PLOT_BOTTOM - segment.yStart)}
                rx="4"
              />
              <line
                className="workout-thumbnail__freeride-edge"
                x1={segment.x}
                x2={segment.x + segment.width}
                y1={segment.yStart}
                y2={segment.yEnd}
              />
            </g>
          ) : (
            <g key={segment.id} className="workout-thumbnail__segment">
              <path d={segment.path} fill={`url(#${componentId}-segment-${index})`} />
              <path d={segment.path} fill={`url(#${componentId}-surface)`} />
              <line className="workout-thumbnail__top-edge" x1={segment.x} x2={segment.x + segment.width} y1={segment.yStart} y2={segment.yEnd} />
            </g>
          )
        ))}
        {segments.slice(1).map((segment, index) => {
          const boundaryTop = Math.min(segments[index].yEnd, segment.yStart)
          return (
            <g key={`${segment.id}-boundary`}>
              <line className="workout-thumbnail__step-edge" x1={segment.x} x2={segment.x} y1={boundaryTop} y2={PLOT_BOTTOM} />
              <line className="workout-thumbnail__step-edge-highlight" x1={segment.x + .85} x2={segment.x + .85} y1={boundaryTop} y2={PLOT_BOTTOM} />
            </g>
          )
        })}
        <line className="workout-thumbnail__baseline" x1="0" x2="720" y1={PLOT_BOTTOM} y2={PLOT_BOTTOM} />
      </svg>
    </figure>
  )
}
