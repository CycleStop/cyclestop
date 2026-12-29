import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react'
import type { RuntimeSnapshot } from '../../../shared/contracts'
import {
  createHudTelemetryProjector,
  getLocalizedPackName,
  parseCssColor,
  projectHudTelemetry,
  type HudFieldStatus,
  type HudProjectedMetric,
  type HudTelemetryField,
  type HudTelemetryFrame,
  type HudWidgetSpec,
  type VerifiedPack
} from '../../../shared/openPacks'
import type { ActivityTelemetryStore } from './telemetryStore'
import './CockpitHudOverlay.css'

const FIELD_LABELS: Readonly<Record<HudTelemetryField, string>> = {
  powerW: '功率',
  heartRateBpm: '心率',
  cadenceRpm: '踏频',
  gradePct: '坡度',
  elapsedSec: '用时',
  progress01: '进度',
  speedKmh: '速度'
}

const STATUS_BADGE: Readonly<Partial<Record<HudFieldStatus, string>>> = {
  disconnected: '断连',
  stale: '过期'
}

function safeColorOrFallback(raw: string | undefined, fallback: string): string {
  if (raw && parseCssColor(raw)) return raw
  return fallback
}

function resolveScrimBackground(color: string, opacity: number): string {
  const rgb = parseCssColor(color) ?? { r: 15, g: 23, b: 42, a: 1 }
  const clamped = Math.max(0.35, Math.min(0.95, opacity))
  return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${clamped.toFixed(2)})`
}

function RingWidget({
  widget,
  metric,
  accentColor,
  trackColor,
  textColor
}: {
  widget: HudWidgetSpec
  metric: HudProjectedMetric
  accentColor: string
  trackColor: string
  textColor: string
}) {
  const ratio =
    metric.value === null
      ? 0
      : metric.field === 'powerW'
        ? Math.max(0, Math.min(1, metric.value / 400))
        : metric.field === 'progress01'
          ? Math.max(0, Math.min(1, metric.value))
          : Math.max(0, Math.min(1, metric.value / 200))
  const r = 24
  const c = 2 * Math.PI * r
  const strokeDashoffset = c * (1 - ratio)
  const stroke = safeColorOrFallback(widget.foregroundColor, accentColor)
  const statusTag = STATUS_BADGE[metric.status]

  return (
    <div
      className="cs-hud-widget cs-hud-widget--ring"
      data-widget-id={widget.id}
      data-field={metric.field}
      data-field-status={metric.status}
    >
      <svg className="cs-hud-ring-svg" viewBox="0 0 64 64" aria-hidden="true">
        <circle cx="32" cy="32" r={r} fill="none" stroke={trackColor} strokeWidth="5" strokeOpacity="0.45" />
        <circle
          cx="32"
          cy="32"
          r={r}
          fill="none"
          stroke={stroke}
          strokeWidth="5"
          strokeLinecap="round"
          strokeDasharray={c.toFixed(1)}
          strokeDashoffset={strokeDashoffset.toFixed(1)}
          transform="rotate(-90 32 32)"
        />
      </svg>
      <div className="cs-hud-ring-text">
        <span className="cs-hud-widget__label">{widget.label ?? FIELD_LABELS[metric.field]}</span>
        <strong className="cs-hud-widget__value" style={{ color: textColor }}>
          {metric.formatted}
        </strong>
        {metric.unit && <small className="cs-hud-widget__unit">{metric.unit}</small>}
        {statusTag && <em className="cs-hud-widget__status">{statusTag}</em>}
      </div>
    </div>
  )
}

function BarWidget({
  widget,
  metric,
  accentColor,
  trackColor,
  textColor
}: {
  widget: HudWidgetSpec
  metric: HudProjectedMetric
  accentColor: string
  trackColor: string
  textColor: string
}) {
  const pct =
    metric.value === null
      ? 0
      : metric.field === 'progress01'
        ? Math.max(0, Math.min(100, metric.value * 100))
        : Math.max(0, Math.min(100, metric.value))
  const fill = safeColorOrFallback(widget.foregroundColor, accentColor)
  const statusTag = STATUS_BADGE[metric.status]

  return (
    <div
      className="cs-hud-widget cs-hud-widget--bar"
      data-widget-id={widget.id}
      data-field={metric.field}
      data-field-status={metric.status}
    >
      <div className="cs-hud-bar-head">
        <span className="cs-hud-widget__label">{widget.label ?? FIELD_LABELS[metric.field]}</span>
        <strong className="cs-hud-bar-val" style={{ color: textColor }}>
          {metric.formatted}
          {metric.value !== null && metric.unit ? metric.unit : ''}
          {statusTag ? ` · ${statusTag}` : ''}
        </strong>
      </div>
      <div className="cs-hud-bar-track" style={{ backgroundColor: trackColor }}>
        <span className="cs-hud-bar-fill" style={{ width: `${pct.toFixed(1)}%`, backgroundColor: fill }} />
      </div>
    </div>
  )
}

function NumberWidget({
  widget,
  metric,
  textColor
}: {
  widget: HudWidgetSpec
  metric: HudProjectedMetric
  textColor: string
}) {
  const fg = safeColorOrFallback(widget.foregroundColor, textColor)
  const statusTag = STATUS_BADGE[metric.status]
  const isPrimary = widget.slot === 'primary' || widget.grid.rowSpan >= 2

  return (
    <div
      className={isPrimary ? 'cs-hud-widget cs-hud-widget--number is-primary' : 'cs-hud-widget cs-hud-widget--number'}
      data-widget-id={widget.id}
      data-field={metric.field}
      data-field-status={metric.status}
    >
      <div className="cs-hud-widget__top">
        <span className="cs-hud-widget__label">{widget.label ?? FIELD_LABELS[metric.field]}</span>
        {statusTag && <em className="cs-hud-widget__status">{statusTag}</em>}
      </div>
      <div className="cs-hud-widget__reading">
        <strong className="cs-hud-widget__value" style={{ color: fg }}>
          {metric.formatted}
        </strong>
        {metric.unit && <small className="cs-hud-widget__unit">{metric.unit}</small>}
      </div>
    </div>
  )
}

function LabelWidget({
  widget,
  textColor
}: {
  widget: HudWidgetSpec
  textColor: string
}) {
  const fg = safeColorOrFallback(widget.foregroundColor, textColor)
  const rawText = (widget.text ?? '').trim()
  const display = rawText.length > 0 ? rawText : (widget.emptyFallback ?? '--')

  return (
    <div className="cs-hud-widget cs-hud-widget--label" data-widget-id={widget.id}>
      <span className="cs-hud-label-text" style={{ color: fg }} title={display}>
        {display}
      </span>
    </div>
  )
}

export interface CockpitHudOverlayProps {
  readonly hudPack: VerifiedPack<'hud'>
  readonly telemetryStore?: Pick<ActivityTelemetryStore, 'readLatest' | 'subscribeThrottled'>
  readonly sessionId?: string | null
  /** Optional deterministic frame for offline preview/replay tests. */
  readonly overrideFrame?: HudTelemetryFrame
  readonly compact?: boolean
  /** Optional host-computed non-overlapping box (respects left header, 3-tier settings drawer, toolbar, FPS pill, safety dock). */
  readonly placementStyle?: CSSProperties
}

/**
 * Declarative, strictly read-only Cockpit HUD Pack renderer.
 * - Projects immutable telemetry (<= 10 Hz) without mutating raw store or touching BLE write paths.
 * - Zero blur / zero backdrop-filter / tabular-nums / translucent dark scrim.
 * - Input passthrough (`pointer-events: none`) & respects top-right toolbar, 3-tier drawer, FPS pill, and host safety top layer.
 */
export function CockpitHudOverlay({
  hudPack,
  telemetryStore,
  sessionId = null,
  overrideFrame,
  compact = false,
  placementStyle
}: CockpitHudOverlayProps) {
  const { entry, manifest } = hudPack
  const refreshHz = Math.max(1, Math.min(10, entry.performance.refreshHz))
  const throttleMs = Math.max(100, Math.ceil(1000 / refreshHz))

  const projectorRef = useRef(createHudTelemetryProjector(refreshHz))
  useEffect(() => {
    projectorRef.current = createHudTelemetryProjector(refreshHz)
  }, [refreshHz, manifest.id, manifest.version])

  const subscribe = useMemo(() => {
    if (!telemetryStore || overrideFrame) return () => () => {}
    return (listener: () => void) => telemetryStore.subscribeThrottled(listener, throttleMs)
  }, [telemetryStore, overrideFrame, throttleMs])

  const storeFrame = useSyncExternalStore(
    subscribe,
    () => telemetryStore?.readLatest() ?? null,
    () => telemetryStore?.readLatest() ?? null
  )

  const [projectedFrame, setProjectedFrame] = useState<HudTelemetryFrame>(() =>
    overrideFrame ??
    projectHudTelemetry((storeFrame?.snapshot as unknown as RuntimeSnapshot) ?? null, Date.now())
  )

  useEffect(() => {
    if (overrideFrame) {
      setProjectedFrame(overrideFrame)
      return
    }
    const next = projectorRef.current.ingest(
      (storeFrame?.snapshot as unknown as RuntimeSnapshot) ?? null,
      Date.now(),
      sessionId ?? storeFrame?.sessionId ?? null
    )
    setProjectedFrame(next)
  }, [overrideFrame, storeFrame, sessionId])

  const activeFrame = overrideFrame ?? projectedFrame
  const scrimBg = resolveScrimBackground(entry.scrim.color, entry.scrim.opacity)
  const textColor = safeColorOrFallback(entry.typography.textColor, '#F8FAFC')
  const accentColor = safeColorOrFallback(entry.typography.accentColor, '#38BDF8')
  const trackColor = safeColorOrFallback(entry.typography.trackColor, '#94A3B8')

  const gridStyle: CSSProperties = {
    backgroundColor: scrimBg,
    color: textColor,
    gridTemplateColumns: `repeat(${entry.layout.columns}, minmax(0, 1fr))`,
    gridTemplateRows: `repeat(${entry.layout.rows}, minmax(0, auto))`,
    backdropFilter: 'none',
    filter: 'none',
    boxShadow: 'none',
    ...placementStyle
  }

  return (
    <section
      className={compact ? 'cs-cockpit-hud-pack cs-cockpit-hud-pack--compact' : 'cs-cockpit-hud-pack'}
      aria-label={`座舱仪表包 · ${getLocalizedPackName(manifest.name, manifest.id)}`}
      data-testid="cockpit-hud-pack-overlay"
      data-hud-pack-id={manifest.id}
      data-hud-refresh-hz={refreshHz}
      data-hud-readonly="true"
      data-hud-blur-px="0"
      style={gridStyle}
    >
      {entry.widgets.map(widget => {
        const cellStyle: CSSProperties = {
          gridColumn: `${widget.grid.col + 1} / span ${widget.grid.colSpan}`,
          gridRow: `${widget.grid.row + 1} / span ${widget.grid.rowSpan}`
        }

        if (widget.kind === 'label') {
          return (
            <div key={widget.id} className="cs-hud-cell" style={cellStyle}>
              <LabelWidget widget={widget} textColor={textColor} />
            </div>
          )
        }

        const bindField = widget.bind
        if (!bindField) return null
        const metric = activeFrame.fields[bindField]
        return (
          <div key={widget.id} className="cs-hud-cell" style={cellStyle}>
            {widget.kind === 'ring' ? (
              <RingWidget
                widget={widget}
                metric={metric}
                accentColor={accentColor}
                trackColor={trackColor}
                textColor={textColor}
              />
            ) : widget.kind === 'bar' ? (
              <BarWidget
                widget={widget}
                metric={metric}
                accentColor={accentColor}
                trackColor={trackColor}
                textColor={textColor}
              />
            ) : (
              <NumberWidget widget={widget} metric={metric} textColor={textColor} />
            )}
          </div>
        )
      })}
    </section>
  )
}
