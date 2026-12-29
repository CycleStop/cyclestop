import { segmentGradeColor } from './SegmentElevationDock'
import { memo, useSyncExternalStore } from 'react'
import { formatSpeedDisplay, liveMetric, type ActivityTelemetryStore } from './telemetryStore'
import type { Snapshot } from '../api'
import { FTP_ZONES } from '../workoutZones'

// Golden 0621b46 precision concentric geometry (S = 256)
const CANVAS_S = 256
const CX = CANVAS_S * 0.50 // 128
const CY = CANVAS_S * 0.53 // 135.68
const R_OUTER = CANVAS_S * 0.385 // 98.56
const STROKE_OUTER = CANVAS_S * 0.021 // 5.376
const R_TARGET = R_OUTER + CANVAS_S * 0.026 // 105.216
const STROKE_TARGET = CANVAS_S * 0.009 // 2.304
const R_TICK = CANVAS_S * 0.455 // 116.48
const R_INNER = CANVAS_S * 0.320 // 81.92
const STROKE_INNER_TRACK = CANVAS_S * 0.006 // 1.536
const STROKE_INNER_TARGET = CANVAS_S * 0.014 // 3.584
const R_DOT = CANVAS_S * 0.016 // 4.096

const angle = (ratio: number) => (135 + 270 * Math.max(0, Math.min(1, ratio))) * Math.PI / 180
function point(r: number, p: number) {
  const a = angle(p)
  return [CX + Math.cos(a) * r, CY + Math.sin(a) * r] as const
}
function arc(r: number, a: number, b: number) {
  const largeArc = (b - a) * 270 > 180 ? 1 : 0
  return `M ${point(r, a).join(' ')} A ${r} ${r} 0 ${largeArc} 1 ${point(r, b).join(' ')}`
}
const range = [0, ...FTP_ZONES.slice(0, 6).map(z => z.maxRatio), 1.8]
type Props = {
  ftp: number
  telemetry: Snapshot['telemetry']
  target: number | null
  cadenceTarget: readonly [number, number] | null
  ramp: boolean
  freeRide: boolean
  speedStore?: ActivityTelemetryStore
  segment?: { grade: number | null; altitude: number | null; difficulty: number; freeRide: boolean }
}

const unsubscribeNothing = () => () => {}
const SpeedReading = memo(function SpeedReading({ store, fallback }: { store?: ActivityTelemetryStore; fallback: string }) {
  const read = store?.readSpeedDisplay ?? (() => fallback)
  const text = useSyncExternalStore(store?.subscribeSpeedDisplay ?? unsubscribeNothing, read, read)
  const readLabel = store?.readSpeedLabel ?? (() => '骑行台速度')
  const label = useSyncExternalStore(store?.subscribeSpeedDisplay ?? unsubscribeNothing, readLabel, readLabel)
  return <span role="group" aria-label={label} title={label} className="gauge-base-item" style={{ fontVariantNumeric: 'tabular-nums' }}>
    <span data-reading="speed">{text} <small>km/h</small></span>
  </span>
})

function HeartVectorIcon() {
  return <svg className="gauge-heart-icon" viewBox="0 0 24 24" width="12" height="12" aria-hidden="true">
    <path d="M12 20.4c-.3 0-.6-.1-.8-.3C6.1 15.7 3 12.6 3 8.8 3 6.1 5.1 4 7.7 4c1.6 0 3.1.8 4.3 2.2C13.2 4.8 14.7 4 16.3 4 18.9 4 21 6.1 21 8.8c0 3.8-3.1 6.9-8.2 11.3-.2.2-.5.3-.8.3Z" fill="currentColor" />
  </svg>
}

export function DualRingGauge({ ftp, telemetry, target: intent, cadenceTarget, ramp, freeRide, speedStore, segment }: Props) {
  const target = freeRide || segment ? null : intent
  const watts = liveMetric(telemetry.power)
  const cadence = liveMetric(telemetry.cadence)
  const hr = liveMetric(telemetry.heart_rate)
  const maxPower = Math.max(ftp * 1.8, (target ?? 0) + 10)
  const power = (n: number) => Math.min(1, n / maxPower)
  const rpm = (n: number) => (n - 50) / 70
  const [a, b] = target !== null ? [Math.max(0, target - 10), target + 10] : [0, 0]
  const [dotX, dotY] = point(R_INNER, rpm(cadence ?? 0))
  const cadenceOut = cadence !== null && cadenceTarget && (cadence < cadenceTarget[0] || cadence > cadenceTarget[1])
  return <section className="dual-ring-gauge" aria-label="实时双环仪表">
    <div className="gauge-target">{segment ? <>
      <span style={{ color: segment.grade === null ? undefined : segmentGradeColor(segment.grade) }}>坡度 {segment.grade === null ? '—' : `${segment.grade >= 0 ? '+' : ''}${segment.grade.toFixed(1)}%`}</span>
      {' · 海拔 '}{segment.altitude === null ? '—' : `${Math.round(segment.altitude)} m`}
      {' · '}<small>{segment.freeRide ? '自由骑' : `SIM ${segment.difficulty}%`}</small>
    </> : freeRide ? 'FREE RIDE' : target === null ? '— W' : ramp ? `↗ RAMP  ·  ${target} W` : `${a}–${b} W`}</div>
    <div className="gauge-ring-frame">
      <svg viewBox="0 0 256 256" role="img" aria-label="功率区间及踏频">
        {FTP_ZONES.map((z, i) => {
          const low = power(ftp * range[i]) + .007
          const high = (i === 6 ? 1 : power(ftp * range[i + 1])) - .007
          const [x, y] = point(R_TICK, high + .006)
          return <g key={z.id}>
            <path d={arc(R_OUTER, low, high)} stroke={z.color} opacity={watts === null ? '.24' : '.48'} strokeWidth={STROKE_OUTER} strokeLinecap="butt" />
            {watts !== null && power(watts) > low && <path d={arc(R_OUTER, low, Math.min(high, power(watts)))} stroke={z.color} strokeWidth={STROKE_OUTER} strokeLinecap="butt" />}
            {i < 6 && <text x={x} y={y + 3.5} className="gauge-tick">{Math.round(ftp * range[i + 1])}</text>}
          </g>
        })}
        {target !== null && <path d={arc(R_TARGET, power(a), power(b))} stroke="#ffe39a" strokeWidth={STROKE_TARGET} strokeLinecap="round" opacity={watts === null ? .38 : 1} data-arc="power-target" />}
        {watts !== null && (() => {
          const t = power(watts), [x, y] = point(R_OUTER, t), rotation = angle(t) * 180 / Math.PI
          return <g transform={`translate(${x} ${y}) rotate(${rotation})`}>
            <path d="M -6.2 0 H 6.2" stroke="#dfaf51" strokeWidth="5.2" strokeLinecap="round" opacity=".45" />
            <path d="M -6.2 0 H 6.2" stroke="#fff3c7" strokeWidth="2.5" strokeLinecap="round" />
          </g>
        })()}
        <path d={arc(R_INNER, 0, 1)} stroke="#b9d8db" strokeWidth={STROKE_INNER_TRACK} strokeLinecap="round" opacity=".65" />
        {cadenceTarget && <path d={arc(R_INNER, rpm(cadenceTarget[0]), rpm(cadenceTarget[1]))} stroke="#65e9e1" strokeWidth={STROKE_INNER_TARGET} strokeLinecap="round" opacity={cadence === null ? .38 : 1} data-arc="cadence-target" />}
        {cadence !== null && <>
          <circle cx={dotX} cy={dotY} r={R_DOT * 1.65} fill={cadenceOut ? '#F06D2F' : '#91fff5'} opacity=".30" />
          <circle cx={dotX} cy={dotY} r={R_DOT} fill={cadenceOut ? '#F06D2F' : '#91fff5'} />
        </>}
      </svg>
      <div className="gauge-data">
        <div className={`gauge-heart${hr === null ? ' gauge-heart--stale' : ''}`}>
          <HeartVectorIcon /><span>{hr === null ? '—' : Math.round(hr)}</span><small>HR</small>
        </div>
        <strong className={watts === null ? 'gauge-stale' : undefined} data-reading="power">{watts === null ? '—' : Math.round(watts)}</strong>
        <small className="gauge-unit">WATTS</small>
        <div className="gauge-base">
          <SpeedReading store={speedStore} fallback={speedStore ? '—' : formatSpeedDisplay(telemetry.raw_trainer_speed ?? telemetry.speed)} />
          <span className="gauge-base-item">{cadence === null ? '—' : Math.round(cadence)} <small>RPM</small></span>
        </div>
      </div>
    </div>
  </section>
}
