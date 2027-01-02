import type { HudProjectedMetric, HudWidgetSpec } from '../../../../shared/openPacks'
import {
  HUD_V2_DISCONNECTED_INK,
  HUD_V2_FIELD_LABELS,
  HUD_V2_MISSING_PLACEHOLDER,
  HUD_V2_WARM_GOLD,
  isMetricActive,
  resolveMetricZoneColor,
  resolveSafeColor,
  type HudV2RenderContext
} from './hudV2Tokens'

export interface SparklineWidgetProps {
  readonly widget: HudWidgetSpec
  readonly metric: HudProjectedMetric
  readonly context?: HudV2RenderContext
}

/**
 * Spec v0.2 `sparkline` pure-SVG rolling telemetry trend ribbon (HR / power / speed).
 * Enforces samples ∈ [8, 32], strokeWidthPx ∈ [1.5, 3], fillAlpha ∈ [0, 0.35],
 * zero blur, tabular-nums, and extinguishes curve + live dot on disconnected/stale.
 */
export function SparklineWidget({ widget, metric, context = {} }: SparklineWidgetProps) {
  const active = isMetricActive(metric)
  const maxSamples = Math.max(8, Math.min(32, Math.round(widget.samples ?? 24)))
  const strokeWidthPx = Math.max(1.5, Math.min(3, widget.strokeWidthPx ?? 2))
  const fillAlpha = Math.max(0, Math.min(0.35, widget.fillAlpha ?? 0.22))
  const zoneColored = widget.zoneColored ?? true

  const accentFallback = resolveSafeColor(widget.foregroundColor, context.accentColor ?? HUD_V2_WARM_GOLD)
  const strokeColor = !active
    ? HUD_V2_DISCONNECTED_INK
    : zoneColored
      ? resolveMetricZoneColor(metric, context, accentFallback)
      : accentFallback

  const textColor = active
    ? resolveSafeColor(widget.foregroundColor, context.textColor ?? '#F8FAFC')
    : HUD_V2_DISCONNECTED_INK

  const rawHistory = active ? (context.historySamples ?? (metric.value !== null ? [metric.value] : [])) : []
  const finiteSamples = rawHistory.filter(v => Number.isFinite(v)).slice(-maxSamples)

  const width = 200
  const height = 52
  const padX = 6
  const padY = 6
  const innerW = width - padX * 2
  const innerH = height - padY * 2

  let polylinePoints = ''
  let areaPath = ''
  let lastPt: { x: number; y: number } | null = null

  if (active && finiteSamples.length >= 2) {
    const minVal = Math.min(...finiteSamples)
    const maxVal = Math.max(...finiteSamples)
    const span = Math.max(1, maxVal - minVal)
    const pts = finiteSamples.map((val, idx) => {
      const x = padX + (idx / (finiteSamples.length - 1)) * innerW
      const norm = (val - minVal) / span
      const y = padY + innerH - norm * innerH
      return { x, y }
    })
    polylinePoints = pts.map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')
    const first = pts[0]
    const last = pts[pts.length - 1]
    lastPt = last
    areaPath = `M ${first.x.toFixed(1)} ${(padY + innerH).toFixed(1)} L ${pts.map(p => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' L ')} L ${last.x.toFixed(1)} ${(padY + innerH).toFixed(1)} Z`
  }

  return (
    <div
      className="cs-hudv2-widget cs-hudv2-sparkline"
      data-widget-id={widget.id}
      data-widget-kind="sparkline"
      data-field={metric.field}
      data-field-status={metric.status}
      data-active={active ? 'true' : 'false'}
      style={{ fontVariantNumeric: 'tabular-nums', backdropFilter: 'none', filter: 'none' }}
    >
      <div className="cs-hudv2-row-head">
        <span className="cs-hudv2-label">{widget.label ?? HUD_V2_FIELD_LABELS[metric.field]}</span>
        <strong className="cs-hudv2-reading-inline" style={{ color: textColor }}>
          {active ? metric.formatted : HUD_V2_MISSING_PLACEHOLDER}
          {metric.unit ? <small className="cs-hudv2-unit"> {metric.unit}</small> : null}
        </strong>
      </div>
      <svg className="cs-hudv2-sparkline-svg" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={widget.label ?? HUD_V2_FIELD_LABELS[metric.field]}>
        {/* Subtle horizontal baseline */}
        <line x1={padX} y1={padY + innerH} x2={width - padX} y2={padY + innerH} stroke="rgba(148, 163, 184, 0.22)" strokeWidth="1" />
        {/* Area fill & trend polyline — extinguished when disconnected/stale */}
        {active && areaPath && fillAlpha > 0 && (
          <path data-role="sparkline-area" d={areaPath} fill={strokeColor} fillOpacity={fillAlpha} />
        )}
        {active && polylinePoints && (
          <polyline
            data-role="sparkline-line"
            points={polylinePoints}
            fill="none"
            stroke={strokeColor}
            strokeWidth={strokeWidthPx}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}
        {active && lastPt && (
          <circle
            data-role="sparkline-dot"
            cx={lastPt.x.toFixed(1)}
            cy={lastPt.y.toFixed(1)}
            r="3"
            fill="#F8FAFC"
            stroke={strokeColor}
            strokeWidth="1.5"
          />
        )}
      </svg>
    </div>
  )
}
