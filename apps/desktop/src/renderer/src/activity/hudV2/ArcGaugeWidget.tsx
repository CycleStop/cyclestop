import type { HudProjectedMetric, HudWidgetSpec } from '../../../../shared/openPacks'
import {
  HUD_V2_DISCONNECTED_INK,
  HUD_V2_FIELD_LABELS,
  HUD_V2_MISSING_PLACEHOLDER,
  HUD_V2_POWER_ZONES,
  HUD_V2_WARM_GOLD,
  describeArcPath,
  isMetricActive,
  polarPoint,
  resolveMetricZoneColor,
  resolveSafeColor,
  type HudV2RenderContext
} from './hudV2Tokens'

const POWER_ZONE_BANDS = [
  { start: 0, end: 0.55 / 1.8, color: HUD_V2_POWER_ZONES[0].color },
  { start: 0.55 / 1.8, end: 0.75 / 1.8, color: HUD_V2_POWER_ZONES[1].color },
  { start: 0.75 / 1.8, end: 0.90 / 1.8, color: HUD_V2_POWER_ZONES[2].color },
  { start: 0.90 / 1.8, end: 1.05 / 1.8, color: HUD_V2_POWER_ZONES[3].color },
  { start: 1.05 / 1.8, end: 1.20 / 1.8, color: HUD_V2_POWER_ZONES[4].color },
  { start: 1.20 / 1.8, end: 1.50 / 1.8, color: HUD_V2_POWER_ZONES[5].color },
  { start: 1.50 / 1.8, end: 1.0, color: HUD_V2_POWER_ZONES[6].color }
] as const

export interface ArcGaugeWidgetProps {
  readonly widget: HudWidgetSpec
  readonly metric: HudProjectedMetric
  readonly context?: HudV2RenderContext
}

/**
 * Spec v0.2 `arc-gauge` pure-SVG vector gauge (open wing arc / radial ticks).
 * Supports sweepDeg allowlist {180, 224, 243, 270}, tickCount <= 91, Z1–Z7 segmented arc,
 * target bracket, and needle styles. Strictly zero blur; extinguishes needle & active arc on stale/disconnected.
 */
export function ArcGaugeWidget({ widget, metric, context = {} }: ArcGaugeWidgetProps) {
  const active = isMetricActive(metric)
  const sweepDeg = widget.sweepDeg ?? 224
  const startAngleDeg = widget.startAngleDeg ?? (360 - sweepDeg / 2) % 360
  const tickCount = Math.max(0, Math.min(91, widget.tickCount ?? 28))
  const zoneSegmented = widget.zoneSegmented ?? metric.field === 'powerW'
  const showTargetBracket = widget.targetBracket ?? false
  const needleStyle = widget.needleStyle ?? 'wing'

  const ftpW = context.ftpW && context.ftpW > 0 ? context.ftpW : 260
  const scaleMax =
    metric.field === 'powerW'
      ? Math.round(ftpW * 1.8)
      : metric.field === 'cadenceRpm'
        ? 130
        : 65
  const ratio = active && metric.value !== null ? Math.max(0, Math.min(1, metric.value / scaleMax)) : 0
  const activeAngle = startAngleDeg + sweepDeg * ratio

  const cx = 100
  const cy = 104
  const outerR = 76
  const trackColor = resolveSafeColor(context.trackColor, 'rgba(148, 163, 184, 0.34)')
  const activeColor = resolveMetricZoneColor(metric, context, context.accentColor ?? HUD_V2_WARM_GOLD)
  const textColor = active
    ? (metric.field === 'powerW' ? HUD_V2_WARM_GOLD : resolveSafeColor(widget.foregroundColor, context.textColor ?? '#F8FAFC'))
    : HUD_V2_DISCONNECTED_INK

  // Compute target bracket span when provided
  let bracketPath = ''
  if (showTargetBracket && context.targetRange && scaleMax > 0) {
    const [lo, hi] = context.targetRange
    const rLo = Math.max(0, Math.min(1, lo / scaleMax))
    const rHi = Math.max(rLo, Math.min(1, hi / scaleMax))
    if (rHi > rLo) {
      bracketPath = describeArcPath(cx, cy, outerR + 8, startAngleDeg + sweepDeg * rLo, startAngleDeg + sweepDeg * rHi)
    }
  }

  const zoneBands = POWER_ZONE_BANDS

  const ticks: Array<{ x1: number; y1: number; x2: number; y2: number; lit: boolean; major: boolean }> = []
  if (tickCount > 1) {
    for (let i = 0; i < tickCount; i++) {
      const frac = i / (tickCount - 1)
      const deg = startAngleDeg + sweepDeg * frac
      const major = i % 5 === 0
      const p1 = polarPoint(cx, cy, outerR - (major ? 10 : 6), deg)
      const p2 = polarPoint(cx, cy, outerR - 1, deg)
      ticks.push({ x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y, lit: active && frac <= ratio, major })
    }
  }

  const needleTip = polarPoint(cx, cy, outerR + 3, activeAngle)
  const needleBaseL = polarPoint(cx, cy, outerR - 14, activeAngle - 3.5)
  const needleBaseR = polarPoint(cx, cy, outerR - 14, activeAngle + 3.5)

  return (
    <div
      className="cs-hudv2-widget cs-hudv2-arc-gauge"
      data-widget-id={widget.id}
      data-widget-kind="arc-gauge"
      data-field={metric.field}
      data-field-status={metric.status}
      data-active={active ? 'true' : 'false'}
      data-sweep-deg={sweepDeg}
      style={{ fontVariantNumeric: 'tabular-nums', backdropFilter: 'none', filter: 'none' }}
    >
      <svg className="cs-hudv2-arc-svg" viewBox="0 0 200 180" role="img" aria-label={widget.label ?? HUD_V2_FIELD_LABELS[metric.field]}>
        {/* Unblurred dark radial scrim behind center typography */}
        <circle cx={cx} cy={cy} r="64" fill="rgba(10, 14, 20, 0.72)" />

        {/* Base track or Z1–Z7 segmented track */}
        {zoneSegmented && metric.field === 'powerW' ? (
          zoneBands.map((band, idx) => (
            <path
              key={idx}
              d={describeArcPath(cx, cy, outerR, startAngleDeg + sweepDeg * band.start, startAngleDeg + sweepDeg * band.end - 1.2)}
              fill="none"
              stroke={active ? band.color : trackColor}
              strokeWidth="6"
              strokeOpacity={active ? 0.34 : 0.22}
              strokeLinecap="butt"
            />
          ))
        ) : (
          <path
            d={describeArcPath(cx, cy, outerR, startAngleDeg, startAngleDeg + sweepDeg)}
            fill="none"
            stroke={trackColor}
            strokeWidth="6"
            strokeLinecap="round"
          />
        )}

        {/* Active value arc — completely extinguished when disconnected/stale */}
        {active && ratio > 0 && (
          <path
            data-role="active-arc"
            d={describeArcPath(cx, cy, outerR, startAngleDeg, activeAngle)}
            fill="none"
            stroke={activeColor}
            strokeWidth="6"
            strokeLinecap="round"
          />
        )}

        {/* Radial precision ticks (<= 91) */}
        {ticks.map((t, idx) => (
          <line
            key={idx}
            x1={t.x1.toFixed(1)}
            y1={t.y1.toFixed(1)}
            x2={t.x2.toFixed(1)}
            y2={t.y2.toFixed(1)}
            stroke={t.lit ? activeColor : 'rgba(226, 232, 240, 0.26)'}
            strokeWidth={t.major ? '1.8' : '1.1'}
          />
        ))}

        {/* Target range bracket */}
        {bracketPath && (
          <path
            data-role="target-bracket"
            d={bracketPath}
            fill="none"
            stroke={HUD_V2_WARM_GOLD}
            strokeWidth="2.5"
            strokeLinecap="round"
          />
        )}

        {/* Needle — extinguished on disconnected/stale */}
        {active && needleStyle !== 'none' && (
          needleStyle === 'dot' ? (
            <circle
              data-role="needle"
              cx={needleTip.x.toFixed(1)}
              cy={needleTip.y.toFixed(1)}
              r="4.5"
              fill={activeColor}
              stroke="#0A0E14"
              strokeWidth="1.5"
            />
          ) : (
            <polygon
              data-role="needle"
              points={`${needleTip.x.toFixed(1)},${needleTip.y.toFixed(1)} ${needleBaseL.x.toFixed(1)},${needleBaseL.y.toFixed(1)} ${needleBaseR.x.toFixed(1)},${needleBaseR.y.toFixed(1)}`}
              fill={HUD_V2_WARM_GOLD}
              stroke="#0A0E14"
              strokeWidth="1"
            />
          )
        )}

        {/* Center tabular numeral reading */}
        <text
          x={cx}
          y={cy - 18}
          textAnchor="middle"
          fill="#94A3B8"
          fontSize="11"
          fontWeight="600"
        >
          {widget.label ?? HUD_V2_FIELD_LABELS[metric.field]}
        </text>
        <text
          x={cx}
          y={cy + 16}
          textAnchor="middle"
          fill={textColor}
          fontSize="36"
          fontWeight="800"
          style={{ fontVariantNumeric: 'tabular-nums' }}
        >
          {active ? metric.formatted : HUD_V2_MISSING_PLACEHOLDER}
        </text>
        {metric.unit && (
          <text x={cx} y={cy + 34} textAnchor="middle" fill="#94A3B8" fontSize="12" fontWeight="600">
            {metric.unit}
          </text>
        )}
      </svg>
    </div>
  )
}
