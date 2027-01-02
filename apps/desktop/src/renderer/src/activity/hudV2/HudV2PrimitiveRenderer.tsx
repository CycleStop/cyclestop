import type { HudProjectedMetric, HudTelemetryField, HudTelemetryFrame, HudWidgetSpec } from '../../../../shared/openPacks'
import { ArcGaugeWidget } from './ArcGaugeWidget'
import { DiagonalBarWidget } from './DiagonalBarWidget'
import { DisplayNumberWidget } from './DisplayNumberWidget'
import { InclinometerWidget } from './InclinometerWidget'
import { SparklineWidget } from './SparklineWidget'
import {
  HUD_V2_DISCONNECTED_INK,
  HUD_V2_MISSING_PLACEHOLDER,
  isMetricActive,
  type HudV2RenderContext
} from './hudV2Tokens'
import './hudV2.css'

export interface HudV2PrimitiveRendererProps {
  readonly widget: HudWidgetSpec
  readonly frame: HudTelemetryFrame
  readonly context?: HudV2RenderContext
  readonly historyByField?: Readonly<Partial<Record<HudTelemetryField, readonly number[]>>>
}

function resolveWidgetMetric(widget: HudWidgetSpec, frame: HudTelemetryFrame): HudProjectedMetric | null {
  if (!widget.bind) return null
  return frame.fields[widget.bind] ?? null
}

/**
 * Unified pure-declarative dispatcher for Open Asset Pack Spec v0.2 HUD primitives.
 * - Zero blur / zero backdrop-filter / forced tabular-nums / input passthrough.
 * - Dispatches `display-number`, `arc-gauge`, `diagonal-bar`, `inclinometer`, and `sparkline`.
 * - Safely falls back to compact tabular rendering for v0.1 basic widgets if mixed in a v0.2 pack.
 */
export function HudV2PrimitiveRenderer({
  widget,
  frame,
  context = {},
  historyByField
}: HudV2PrimitiveRendererProps) {
  const metric = resolveWidgetMetric(widget, frame)
  const mergedContext: HudV2RenderContext =
    widget.bind && historyByField?.[widget.bind]
      ? { ...context, historySamples: historyByField[widget.bind] }
      : context

  if (widget.kind === 'label') {
    const labelText = (widget.text ?? '').trim() || (widget.emptyFallback ?? '--')
    return (
      <div
        className="cs-hudv2-widget cs-hudv2-label-only"
        data-widget-id={widget.id}
        data-widget-kind="label"
        style={{ fontVariantNumeric: 'tabular-nums', backdropFilter: 'none', filter: 'none' }}
      >
        <span className="cs-hudv2-label-text" title={labelText}>
          {labelText}
        </span>
      </div>
    )
  }

  if (!metric) {
    return (
      <div
        className="cs-hudv2-widget cs-hudv2-empty"
        data-widget-id={widget.id}
        data-widget-kind={widget.kind}
        data-active="false"
        style={{ fontVariantNumeric: 'tabular-nums', backdropFilter: 'none', filter: 'none', color: HUD_V2_DISCONNECTED_INK }}
      >
        {HUD_V2_MISSING_PLACEHOLDER}
      </div>
    )
  }

  switch (widget.kind) {
    case 'display-number':
      return <DisplayNumberWidget widget={widget} metric={metric} context={mergedContext} />
    case 'arc-gauge':
      return <ArcGaugeWidget widget={widget} metric={metric} context={mergedContext} />
    case 'diagonal-bar':
      return <DiagonalBarWidget widget={widget} metric={metric} context={mergedContext} />
    case 'inclinometer':
      return <InclinometerWidget widget={widget} metric={metric} context={mergedContext} />
    case 'sparkline':
      return <SparklineWidget widget={widget} metric={metric} context={mergedContext} />
    case 'ring':
      return (
        <ArcGaugeWidget
          widget={{ ...widget, kind: 'arc-gauge', sweepDeg: 270, tickCount: 0, needleStyle: 'dot' }}
          metric={metric}
          context={mergedContext}
        />
      )
    case 'bar':
      return (
        <DiagonalBarWidget
          widget={{ ...widget, kind: 'diagonal-bar', skewDeg: 0, segments: 12 }}
          metric={metric}
          context={mergedContext}
        />
      )
    case 'number':
    default: {
      const active = isMetricActive(metric)
      return (
        <DisplayNumberWidget
          widget={{ ...widget, kind: 'display-number', face: 'upright', size: 'M', zoneEdge: 'none' }}
          metric={active ? metric : { ...metric, formatted: HUD_V2_MISSING_PLACEHOLDER }}
          context={mergedContext}
        />
      )
    }
  }
}
