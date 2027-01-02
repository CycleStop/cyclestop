import type { HudProjectedMetric, HudWidgetSpec } from '../../../../shared/openPacks'
import {
  HUD_V2_DISCONNECTED_INK,
  HUD_V2_FIELD_LABELS,
  HUD_V2_MISSING_PLACEHOLDER,
  HUD_V2_POWER_ZONES,
  HUD_V2_WARM_GOLD,
  isMetricActive,
  resolveSafeColor,
  type HudV2RenderContext
} from './hudV2Tokens'

export interface DiagonalBarWidgetProps {
  readonly widget: HudWidgetSpec
  readonly metric: HudProjectedMetric
  readonly context?: HudV2RenderContext
}

function segmentColorForRamp(
  ramp: NonNullable<HudWidgetSpec['colorRamp']>,
  fraction: number,
  fallback: string
): string {
  if (ramp === 'speed-spectrum') {
    if (fraction < 0.35) return '#38BDF8'
    if (fraction < 0.65) return '#22A86B'
    if (fraction < 0.85) return '#E5B217'
    return '#F06D2F'
  }
  if (ramp === 'power-zone') {
    const idx = Math.min(HUD_V2_POWER_ZONES.length - 1, Math.floor(fraction * HUD_V2_POWER_ZONES.length))
    return HUD_V2_POWER_ZONES[idx].color
  }
  if (ramp === 'cadence-cyan') return '#91FFF5'
  if (ramp === 'warm-gold') return HUD_V2_WARM_GOLD
  return fallback
}

/**
 * Spec v0.2 `diagonal-bar` pure-SVG skewed pulse/speed beam.
 * Enforces skewDeg ∈ [-24, 0], segments ∈ [8, 32], zero blur, tabular-nums,
 * and extinguishes all lit segments when disconnected or stale.
 */
export function DiagonalBarWidget({ widget, metric, context = {} }: DiagonalBarWidgetProps) {
  const active = isMetricActive(metric)
  const skewDeg = Math.max(-24, Math.min(0, widget.skewDeg ?? -18))
  const segments = Math.max(8, Math.min(32, Math.round(widget.segments ?? 16)))
  const scaleMax =
    widget.scaleMax && widget.scaleMax > 0
      ? widget.scaleMax
      : metric.field === 'speedKmh'
        ? 55
        : metric.field === 'powerW'
          ? 450
          : metric.field === 'cadenceRpm'
            ? 120
            : 1
  const colorRamp = widget.colorRamp ?? 'speed-spectrum'
  const ratio = active && metric.value !== null ? Math.max(0, Math.min(1, metric.value / scaleMax)) : 0
  const litCount = active ? Math.round(ratio * segments) : 0

  const width = 220
  const height = 42
  const padX = 12
  const gap = 3
  const availW = width - padX * 2
  const segW = Math.max(2, (availW - gap * (segments - 1)) / segments)
  const skewDx = Math.tan((-skewDeg * Math.PI) / 180) * 20
  const textColor = active
    ? resolveSafeColor(widget.foregroundColor, context.textColor ?? '#F8FAFC')
    : HUD_V2_DISCONNECTED_INK
  const monoColor = resolveSafeColor(widget.foregroundColor, context.accentColor ?? HUD_V2_WARM_GOLD)

  return (
    <div
      className="cs-hudv2-widget cs-hudv2-diagonal-bar"
      data-widget-id={widget.id}
      data-widget-kind="diagonal-bar"
      data-field={metric.field}
      data-field-status={metric.status}
      data-active={active ? 'true' : 'false'}
      data-lit-segments={litCount}
      style={{ fontVariantNumeric: 'tabular-nums', backdropFilter: 'none', filter: 'none' }}
    >
      <div className="cs-hudv2-row-head">
        <span className="cs-hudv2-label">{widget.label ?? HUD_V2_FIELD_LABELS[metric.field]}</span>
        <strong className="cs-hudv2-reading-inline" style={{ color: textColor }}>
          {active ? (metric.unit === '%' ? `${metric.formatted}%` : metric.formatted) : HUD_V2_MISSING_PLACEHOLDER}
          {metric.unit && metric.unit !== '%' ? <small className="cs-hudv2-unit"> {metric.unit}</small> : null}
        </strong>
      </div>
      <svg className="cs-hudv2-diag-svg" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={widget.label ?? HUD_V2_FIELD_LABELS[metric.field]}>
        {Array.from({ length: segments }).map((_, i) => {
          const x = padX + i * (segW + gap)
          const isLit = i < litCount
          const frac = (i + 0.5) / segments
          const fill = isLit ? segmentColorForRamp(colorRamp, frac, monoColor) : 'rgba(148, 163, 184, 0.24)'
          const topY = 8
          const botY = 30
          const pts = `${(x + skewDx).toFixed(1)},${topY} ${(x + segW + skewDx).toFixed(1)},${topY} ${(x + segW).toFixed(1)},${botY} ${x.toFixed(1)},${botY}`
          return (
            <polygon
              key={i}
              data-lit={isLit ? 'true' : 'false'}
              points={pts}
              fill={fill}
            />
          )
        })}
      </svg>
    </div>
  )
}
