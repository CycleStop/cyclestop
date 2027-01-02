import type { HudProjectedMetric, HudWidgetSpec } from '../../../../shared/openPacks'
import {
  HUD_V2_DISCONNECTED_INK,
  HUD_V2_FIELD_LABELS,
  HUD_V2_MISSING_PLACEHOLDER,
  computeInclinometerAngleDeg,
  isMetricActive,
  resolveClimbProColor,
  type HudV2RenderContext
} from './hudV2Tokens'

export interface InclinometerWidgetProps {
  readonly widget: HudWidgetSpec
  readonly metric: HudProjectedMetric
  readonly context?: HudV2RenderContext
}

/**
 * Spec v0.2 `inclinometer` pure-SVG horizon grade inclinometer.
 * Uses ClimbPro-6 grade color scale, atan(gradePct / 100) saturated to ±20°,
 * optional vector horizon road bike silhouette, zero blur, and honest `—` degradation.
 */
export function InclinometerWidget({ widget, metric }: InclinometerWidgetProps) {
  const active = isMetricActive(metric)
  const minGrade = widget.minGrade ?? -12
  const maxGrade = widget.maxGrade ?? 16
  const showHorizonBike = widget.showHorizonBike ?? true
  const scrimMode = widget.scrimMode ?? 'radial'

  const rawGrade = active && metric.value !== null ? metric.value : 0
  const clampedGrade = Math.max(minGrade, Math.min(maxGrade, rawGrade))
  const tiltDeg = active ? -computeInclinometerAngleDeg(clampedGrade) : 0
  const gradeColor = active ? resolveClimbProColor(rawGrade) : HUD_V2_DISCONNECTED_INK

  const cx = 56
  const cy = 54

  return (
    <div
      className="cs-hudv2-widget cs-hudv2-inclinometer"
      data-widget-id={widget.id}
      data-widget-kind="inclinometer"
      data-field={metric.field}
      data-field-status={metric.status}
      data-active={active ? 'true' : 'false'}
      data-tilt-deg={tiltDeg.toFixed(2)}
      style={{ fontVariantNumeric: 'tabular-nums', backdropFilter: 'none', filter: 'none' }}
    >
      <svg className="cs-hudv2-inclinometer-svg" viewBox="0 0 180 100" role="img" aria-label={widget.label ?? HUD_V2_FIELD_LABELS[metric.field]}>
        {scrimMode !== 'none' && (
          <rect x="2" y="4" width="176" height="92" rx="12" fill="rgba(10, 14, 20, 0.72)" />
        )}

        {/* Fixed horizontal reference reticle (strictly left of grade readout for >= 8px clearance) */}
        <line
          x1="12"
          y1={cy}
          x2="98"
          y2={cy}
          stroke="rgba(226, 232, 240, 0.28)"
          strokeWidth="1.2"
          strokeDasharray="3 3"
        />

        {/* Open outer reference arcs */}
        <path d="M 22 26 A 40 40 0 0 0 22 82" fill="none" stroke="rgba(148, 163, 184, 0.35)" strokeWidth="2" />
        <path d="M 90 26 A 40 40 0 0 1 90 82" fill="none" stroke="rgba(148, 163, 184, 0.35)" strokeWidth="2" />

        {/* Dynamic horizon + optional minimalist road bike rotated by -atan(grade/100) */}
        <g data-role="horizon-group" transform={`rotate(${tiltDeg.toFixed(2)} ${cx} ${cy})`}>
          <line
            x1="18"
            y1={cy}
            x2="94"
            y2={cy}
            stroke={gradeColor}
            strokeWidth="2.4"
            strokeLinecap="round"
          />
          {showHorizonBike && (
            <g data-role="horizon-bike" stroke={active ? '#F8FAFC' : HUD_V2_DISCONNECTED_INK} strokeWidth="1.6" fill="none" strokeLinecap="round" strokeLinejoin="round">
              {/* Rear & front wheels */}
              <circle cx={cx - 11} cy={cy - 6} r="5" />
              <circle cx={cx + 11} cy={cy - 6} r="5" />
              {/* Minimal diamond road frame */}
              <path d={`M ${cx - 11} ${cy - 6} L ${cx - 2} ${cy - 6} L ${cx + 6} ${cy - 14} L ${cx - 5} ${cy - 14} Z`} />
              <path d={`M ${cx + 6} ${cy - 14} L ${cx + 11} ${cy - 6}`} />
            </g>
          )}
        </g>

        {/* Right-aligned tabular grade reading with guaranteed >= 8px clearance from inclinometer arc */}
        <text x="172" y="36" textAnchor="end" fill="#94A3B8" fontSize="11" fontWeight="600">
          {widget.label ?? HUD_V2_FIELD_LABELS[metric.field]}
        </text>
        <text
          x="172"
          y="64"
          textAnchor="end"
          fill={gradeColor}
          fontSize="21"
          fontWeight="700"
          style={{ fontVariantNumeric: 'tabular-nums' }}
        >
          {active ? `${metric.formatted}%` : HUD_V2_MISSING_PLACEHOLDER}
        </text>
      </svg>
    </div>
  )
}
