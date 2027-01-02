import type { CSSProperties } from 'react'
import type { HudProjectedMetric, HudWidgetSpec } from '../../../../shared/openPacks'
import {
  HUD_V2_DISCONNECTED_INK,
  HUD_V2_FIELD_LABELS,
  HUD_V2_MISSING_PLACEHOLDER,
  HUD_V2_WARM_GOLD,
  isMetricActive,
  resolveMetricZoneColor,
  resolvePowerZone,
  resolveSafeColor,
  type HudV2RenderContext
} from './hudV2Tokens'

export interface DisplayNumberWidgetProps {
  readonly widget: HudWidgetSpec
  readonly metric: HudProjectedMetric
  readonly context?: HudV2RenderContext
}

const SIZE_FONT_CSS: Readonly<Record<'S' | 'M' | 'L', string>> = {
  S: 'clamp(13px, 16cqi, 20px)',
  M: 'clamp(15px, 20cqi, 24px)',
  L: 'clamp(22px, 26cqi, 42px)'
}

/**
 * Spec v0.2 `display-number` pure declarative kinetic/race numeral widget.
 * Strictly zero blur, forced tabular-nums, honest `—` degradation on stale/disconnected.
 */
export function DisplayNumberWidget({ widget, metric, context = {} }: DisplayNumberWidgetProps) {
  const active = isMetricActive(metric)
  const sizeKey = widget.size ?? (widget.slot === 'primary' ? 'L' : 'M')
  const face = widget.face ?? (widget.fontRole === 'condensed-italic' || widget.fontRole === 'race' ? 'race' : 'upright')
  const isItalic = face === 'race' || widget.fontRole === 'condensed-italic'
  const zoneEdge = widget.zoneEdge ?? 'none'
  const headerFillMode = widget.headerFillMode ?? 'none'
  const keylinePx = Math.max(0, Math.min(3, widget.keylinePx ?? 0))

  const baseTextColor = resolveSafeColor(widget.foregroundColor, context.textColor ?? '#F8FAFC')
  const zoneColor = resolveMetricZoneColor(metric, context, context.accentColor ?? HUD_V2_WARM_GOLD)
  const readingColor = !active
    ? HUD_V2_DISCONNECTED_INK
    : headerFillMode === 'solid-gold'
      ? '#0A0E14'
      : metric.field === 'powerW' && widget.slot === 'primary'
        ? HUD_V2_WARM_GOLD
        : baseTextColor

  const containerStyle: CSSProperties = {
    fontVariantNumeric: 'tabular-nums',
    backdropFilter: 'none',
    filter: 'none',
    borderLeft: zoneEdge === 'left' ? `4px solid ${active ? zoneColor : HUD_V2_DISCONNECTED_INK}` : undefined,
    borderTop: zoneEdge === 'top' ? `3px solid ${active ? zoneColor : HUD_V2_DISCONNECTED_INK}` : undefined,
    backgroundColor:
      headerFillMode === 'solid-gold'
        ? (active ? HUD_V2_WARM_GOLD : 'rgba(15, 21, 30, 0.84)')
        : headerFillMode === 'zone-band'
          ? 'rgba(15, 21, 30, 0.86)'
          : headerFillMode === 'dark-tint'
            ? 'rgba(13, 18, 26, 0.82)'
            : 'rgba(13, 18, 26, 0.72)'
  }

  const effectiveKeylinePx = keylinePx > 0 ? Math.min(keylinePx, sizeKey === 'L' ? 1.5 : 0.7) : 0
  const valueStyle: CSSProperties = {
    fontSize: SIZE_FONT_CSS[sizeKey],
    fontStyle: isItalic ? 'italic' : 'normal',
    fontVariantNumeric: 'tabular-nums',
    color: readingColor,
    WebkitTextStrokeWidth: effectiveKeylinePx > 0 ? `${effectiveKeylinePx}px` : undefined,
    WebkitTextStrokeColor: effectiveKeylinePx > 0 ? '#0A0E14' : undefined,
    paintOrder: effectiveKeylinePx > 0 ? 'stroke fill' : undefined
  }

  const zoneBadge =
    active && metric.field === 'powerW' && metric.value !== null
      ? resolvePowerZone(metric.value, context.ftpW).code
      : null

  const statusBadge =
    metric.status === 'disconnected' ? '断连' : metric.status === 'stale' ? '过期' : null

  return (
    <div
      className={`cs-hudv2-widget cs-hudv2-display-number cs-hudv2-display-number--${sizeKey.toLowerCase()}`}
      data-widget-id={widget.id}
      data-widget-kind="display-number"
      data-field={metric.field}
      data-field-status={metric.status}
      data-active={active ? 'true' : 'false'}
      style={containerStyle}
    >
      <div className="cs-hudv2-display-head">
        <span
          className="cs-hudv2-label"
          style={{ color: headerFillMode === 'solid-gold' && active ? '#0A0E14' : '#CBD5E1' }}
        >
          {widget.label ?? HUD_V2_FIELD_LABELS[metric.field]}
        </span>
        {statusBadge && <em className="cs-hudv2-status">{statusBadge}</em>}
        {zoneBadge && (
          <span
            className="cs-hudv2-zone-pill"
            data-zone-code={zoneBadge}
            style={{ backgroundColor: zoneColor, color: '#0A0E14' }}
          >
            {zoneBadge}
          </span>
        )}
      </div>
      <div className="cs-hudv2-display-reading">
        <strong className="cs-hudv2-value" style={valueStyle}>
          {active ? metric.formatted : HUD_V2_MISSING_PLACEHOLDER}
        </strong>
        {metric.unit && (
          <small
            className="cs-hudv2-unit"
            style={{ color: headerFillMode === 'solid-gold' && active ? '#1E293B' : '#94A3B8' }}
          >
            {metric.unit}
          </small>
        )}
      </div>
    </div>
  )
}
