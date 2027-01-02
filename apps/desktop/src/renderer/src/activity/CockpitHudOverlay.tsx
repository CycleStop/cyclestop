import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react'
import type { RuntimeSnapshot } from '../../../shared/contracts'
import {
  createHudTelemetryProjector,
  getLocalizedPackName,
  parseCssColor,
  projectHudTelemetry,
  type HudTelemetryField,
  type HudTelemetryFrame,
  type VerifiedPack
} from '../../../shared/openPacks'
import type { ActivityTelemetryStore } from './telemetryStore'
import { HudV2PrimitiveRenderer } from './hudV2/HudV2PrimitiveRenderer'
import {
  ActionFramelessHud,
  DualRingSportHud,
  KineticDigitsHud,
  resolveHudV2CompositionMode,
  type HudV2CockpitContext
} from './hudV2/HudV2Compositions'
import type { HudV2RenderContext } from './hudV2/hudV2Tokens'
import './CockpitHudOverlay.css'

const MAX_SPARKLINE_HISTORY = 32

import type { HudPackEntry, HudWidgetSpec } from '../../../shared/openPacks'

export interface CompactHudGridCell {
  readonly widget: HudWidgetSpec
  readonly col: number
  readonly colSpan: number
  readonly row: number
  readonly rowSpan: number
}

export interface CompactHudGridLayout {
  readonly columns: number
  readonly compacted: boolean
  readonly cells: readonly CompactHudGridCell[]
}

function widgetRichnessScore(w: HudWidgetSpec): number {
  switch (w.kind) {
    case 'arc-gauge':
      return 100
    case 'inclinometer':
      return 95
    case 'sparkline':
      return 90
    case 'display-number': {
      const styled =
        (w.zoneEdge && w.zoneEdge !== 'none') ||
        (w.headerFillMode && w.headerFillMode !== 'none') ||
        (w.powerCardStyle && w.powerCardStyle !== 'standard')
      return styled ? 88 : 50
    }
    case 'diagonal-bar':
      return 80
    case 'ring':
      return 60
    case 'bar':
      return 45
    case 'number':
      return 40
    default:
      return 10
  }
}

function deduplicateWidgetsByField(widgets: readonly HudWidgetSpec[]): HudWidgetSpec[] {
  const bestByField = new Map<string, HudWidgetSpec>()
  for (const w of widgets) {
    if (!w.bind) continue
    const existing = bestByField.get(w.bind)
    if (!existing || widgetRichnessScore(w) > widgetRichnessScore(existing)) {
      bestByField.set(w.bind, w)
    }
  }
  const chosenIds = new Set(Array.from(bestByField.values()).map(w => w.id))
  return widgets.filter(w => !w.bind || chosenIds.has(w.id))
}

/**
 * Pure geometric right-dock projection shared across Desktop / iPadOS / Android (Build 904):
 * - For v0.2 packs: strips descriptive top-strip labels & host-duplicated elapsed/progress headers
 *   on sparse 12×8 full-canvas packs, deduplicates repeated field bindings within a single card
 *   (preferring the signature v0.2 primitive per metric), and packs cleanly into a compact 6-column
 *   right-dock grid so all 6 official HUDs sit crisply in the top-right without colliding with ClimbPro.
 * - For v0.1 packs (e.g. demo/hud/minimal): preserves declared grid coordinates verbatim.
 */
export function resolveCockpitHudGridLayout(entry: HudPackEntry): CompactHudGridLayout {
  const { columns, rows } = entry.layout
  const widgets = entry.widgets
  const isV2 = entry.schemaVersion.startsWith('0.2')

  if (!isV2) {
    return {
      columns,
      compacted: false,
      cells: widgets.map(widget => ({
        widget,
        col: widget.grid.col,
        colSpan: widget.grid.colSpan,
        row: widget.grid.row,
        rowSpan: widget.grid.rowSpan
      }))
    }
  }

  const hasRightFlank = widgets.some(w => w.grid.row >= 1 && w.grid.col >= Math.max(8, columns - 4))
  const hasCenterLowerWidget = widgets.some(
    w => w.grid.row >= 2 && w.grid.col < Math.max(8, columns - 4) && w.grid.col + w.grid.colSpan > 3
  )
  const isSparseFullCanvas = columns >= 12 && rows >= 8 && hasRightFlank && !hasCenterLowerWidget

  // P1-1: strip purely descriptive top-strip labels and sparse top-bar elapsed/progress duplicates
  const stripped = widgets.filter(w => {
    if (w.kind === 'label') return false
    if (isSparseFullCanvas) {
      if (w.grid.row === 0 && (w.bind === 'elapsedSec' || w.slot === 'upper' || w.slot === 'aux')) return false
      if (w.grid.row === 1 && w.bind === 'progress01' && w.grid.col >= 2 && w.grid.col + w.grid.colSpan <= columns - 2) {
        return false
      }
    }
    return true
  })

  // P1-1 & P1-2: ensure each telemetry field appears at most once per top-right HUD card
  const unique = deduplicateWidgetsByField(stripped)

  // Partition into visual bands for balanced, zero-truncation 6-column right-dock composition:
  // 1) Primary arcs/hero power  2) Secondary visuals (inclinometer/sparkline)  3) Metric pairs  4) Bottom bars (speed/cadence/completion)
  const arcs = unique.filter(w => w.kind === 'arc-gauge')
  const heroPower = unique.filter(
    w => w.kind === 'display-number' && w.bind === 'powerW' && !arcs.some(a => a.bind === 'powerW')
  )
  const visualAux = unique.filter(w => w.kind === 'inclinometer' || w.kind === 'sparkline')
  const diagBars = unique.filter(w => w.kind === 'diagonal-bar' && w.bind !== 'progress01')
  const completionBars = unique.filter(w => w.bind === 'progress01')
  const usedIds = new Set([...arcs, ...heroPower, ...visualAux, ...diagBars, ...completionBars].map(w => w.id))
  const scalarMetrics = unique
    .filter(w => !usedIds.has(w.id))
    .sort((a, b) => a.grid.row - b.grid.row || a.grid.col - b.grid.col)

  const cells: CompactHudGridCell[] = []
  let nextRow = 0

  const placeRow = (items: readonly HudWidgetSpec[]) => {
    if (items.length === 0) return
    if (items.length === 1) {
      cells.push({ widget: items[0], col: 0, colSpan: 6, row: nextRow, rowSpan: 1 })
    } else if (items.length === 2) {
      cells.push({ widget: items[0], col: 0, colSpan: 3, row: nextRow, rowSpan: 1 })
      cells.push({ widget: items[1], col: 3, colSpan: 3, row: nextRow, rowSpan: 1 })
    } else {
      const span = Math.max(1, Math.floor(6 / items.length))
      items.forEach((w, idx) => {
        const col = idx * span
        const colSpan = idx === items.length - 1 ? 6 - col : span
        cells.push({ widget: w, col, colSpan, row: nextRow, rowSpan: 1 })
      })
    }
    nextRow += 1
  }

  // Row band 1: Hero power block or arc gauge(s)
  if (arcs.length === 1 && heroPower.length === 0 && visualAux.length === 0 && diagBars.length === 0) {
    placeRow(arcs)
  } else if (arcs.length === 2) {
    placeRow(arcs)
  } else if (arcs.length === 1) {
    placeRow(arcs)
  } else {
    for (let i = 0; i < arcs.length; i += 2) {
      placeRow(arcs.slice(i, i + 2))
    }
  }
  for (const hp of heroPower) {
    placeRow([hp])
  }

  // Row band 2: Inclinometer / Sparkline pair
  for (let i = 0; i < visualAux.length; i += 2) {
    placeRow(visualAux.slice(i, i + 2))
  }

  // Row band 3: Scalar metric tiles (2 per row so every cell gets >= 160px — zero unit truncation!)
  for (let i = 0; i < scalarMetrics.length; i += 2) {
    placeRow(scalarMetrics.slice(i, i + 2))
  }

  // Row band 4: Diagonal beams (speed / cadence)
  for (let i = 0; i < diagBars.length; i += 2) {
    placeRow(diagBars.slice(i, i + 2))
  }

  // Row band 5: Completion progress bar
  for (const cb of completionBars) {
    placeRow([cb])
  }

  return { columns: 6, compacted: true, cells }
}

function safeColorOrFallback(raw: string | undefined, fallback: string): string {
  if (raw && parseCssColor(raw)) return raw
  return fallback
}

function resolveScrimBackground(color: string, opacity: number): string {
  const rgb = parseCssColor(color) ?? { r: 10, g: 14, b: 20, a: 1 }
  const clamped = Math.max(0.35, Math.min(0.95, opacity))
  return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${clamped.toFixed(2)})`
}

export interface CockpitHudOverlayProps {
  readonly hudPack: VerifiedPack<'hud'>
  readonly telemetryStore?: Pick<ActivityTelemetryStore, 'readLatest' | 'subscribeThrottled'>
  readonly sessionId?: string | null
  readonly ftpWatts?: number
  readonly weightKg?: number
  readonly targetWatts?: number | null
  readonly cadenceTarget?: readonly [number, number] | null
  readonly isFreeRide?: boolean
  readonly isCourseMode?: boolean
  readonly altitudeMeters?: number | null
  readonly totalAscentMeters?: number | null
  readonly difficultyPercent?: number
  readonly intensityPercent?: number
  /** Optional deterministic frame for offline preview/replay tests. */
  readonly overrideFrame?: HudTelemetryFrame
  /** Optional deterministic rolling sample history for sparkline tests/screenshots. */
  readonly overrideHistoryByField?: Readonly<Partial<Record<HudTelemetryField, readonly number[]>>>
  readonly compact?: boolean
  /** Optional host-computed non-overlapping box (unified top-right anchor in both segment & course modes). */
  readonly placementStyle?: CSSProperties
}

/**
 * Declarative, strictly read-only Cockpit HUD Pack renderer (Spec v0.1 & v0.2).
 * - Projects immutable telemetry (<= 10 Hz) without mutating raw store or touching BLE write paths.
 * - Dispatches all 5 zero-blur v0.2 primitives (`arc-gauge`, `display-number`, `diagonal-bar`,
 *   `inclinometer`, `sparkline`) via `HudV2PrimitiveRenderer` and gracefully supports v0.1 packs.
 * - Zero blur / zero backdrop-filter / forced tabular-nums / input passthrough (`pointer-events: none`).
 * - Unified top-right anchor across both segment and course modes (Build 904 Owner lock).
 */
export function CockpitHudOverlay({
  hudPack,
  telemetryStore,
  sessionId = null,
  ftpWatts = 250,
  weightKg = 68,
  targetWatts = null,
  cadenceTarget = null,
  isFreeRide = false,
  isCourseMode = false,
  altitudeMeters = null,
  totalAscentMeters = null,
  difficultyPercent = 100,
  intensityPercent = 100,
  overrideFrame,
  overrideHistoryByField,
  compact = false,
  placementStyle
}: CockpitHudOverlayProps) {
  const { entry, manifest } = hudPack
  const refreshHz = Math.max(1, Math.min(10, entry.performance.refreshHz))
  const throttleMs = Math.max(100, Math.ceil(1000 / refreshHz))

  const projectorRef = useRef(createHudTelemetryProjector(refreshHz))
  const historyRef = useRef<Partial<Record<HudTelemetryField, number[]>>>({})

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

  const [historyVersion, setHistoryVersion] = useState(0)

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

    // Maintain rolling sparkline samples for live fields; clear immediately on disconnect/stale.
    const fieldsToTrack: readonly HudTelemetryField[] = ['heartRateBpm', 'powerW', 'speedKmh']
    let changed = false
    for (const field of fieldsToTrack) {
      const m = next.fields[field]
      if (!m || m.status !== 'live' || m.value === null || !Number.isFinite(m.value)) {
        if (historyRef.current[field]?.length) {
          historyRef.current[field] = []
          changed = true
        }
      } else {
        const list = historyRef.current[field] ?? []
        list.push(m.value)
        if (list.length > MAX_SPARKLINE_HISTORY) {
          list.splice(0, list.length - MAX_SPARKLINE_HISTORY)
        }
        historyRef.current[field] = list
        changed = true
      }
    }
    if (changed) setHistoryVersion(v => v + 1)
  }, [overrideFrame, storeFrame, sessionId])

  const activeFrame = overrideFrame ?? projectedFrame
  const historyByField = useMemo<Readonly<Partial<Record<HudTelemetryField, readonly number[]>>>>(() => {
    if (overrideHistoryByField) return overrideHistoryByField
    void historyVersion
    return {
      heartRateBpm: historyRef.current.heartRateBpm ? [...historyRef.current.heartRateBpm] : undefined,
      powerW: historyRef.current.powerW ? [...historyRef.current.powerW] : undefined,
      speedKmh: historyRef.current.speedKmh ? [...historyRef.current.speedKmh] : undefined
    }
  }, [overrideHistoryByField, historyVersion])

  const scrimBg = resolveScrimBackground(entry.scrim.color, entry.scrim.opacity)
  const textColor = safeColorOrFallback(entry.typography.textColor, '#F8FAFC')
  const accentColor = safeColorOrFallback(entry.typography.accentColor, '#FFE39A')
  const trackColor = safeColorOrFallback(entry.typography.trackColor, '#98A4B8')

  const renderContext = useMemo<HudV2RenderContext>(
    () => ({
      ftpW: Number.isFinite(ftpWatts) && ftpWatts > 0 ? ftpWatts : 250,
      targetRange:
        !isFreeRide && targetWatts !== null && Number.isFinite(targetWatts) && targetWatts > 0
          ? [Math.round(targetWatts * 0.95), Math.round(targetWatts * 1.05)]
          : cadenceTarget ?? null,
      textColor,
      accentColor,
      trackColor
    }),
    [ftpWatts, targetWatts, cadenceTarget, isFreeRide, textColor, accentColor, trackColor]
  )

  const compositionMode = useMemo(() => resolveHudV2CompositionMode(entry), [entry])
  const resolvedGrid = useMemo(() => resolveCockpitHudGridLayout(entry), [entry])

  const cockpitCtx = useMemo<HudV2CockpitContext>(
    () => ({
      ftpWatts: Number.isFinite(ftpWatts) && ftpWatts > 0 ? ftpWatts : 250,
      weightKg: Number.isFinite(weightKg) && weightKg > 0 ? weightKg : 68,
      targetWatts,
      cadenceTarget,
      isFreeRide,
      isCourseMode,
      altitudeMeters,
      totalAscentMeters,
      difficultyPercent,
      intensityPercent,
      compact
    }),
    [
      ftpWatts,
      weightKg,
      targetWatts,
      cadenceTarget,
      isFreeRide,
      isCourseMode,
      altitudeMeters,
      totalAscentMeters,
      difficultyPercent,
      intensityPercent,
      compact
    ]
  )

  if (compositionMode !== 'generic-grid') {
    const isAction = compositionMode === 'action-wing' || compositionMode === 'action-aero'
    const isFramelessPrimary =
      isAction || compositionMode === 'watchmaker-dual-ring' || compositionMode === 'chrono-dual-ring'
    const stageClass = compact
      ? 'cs-cockpit-hud-stage cs-cockpit-hud-stage--compact'
      : 'cs-cockpit-hud-stage'

    return (
      <section
        className={stageClass}
        aria-label={`座舱仪表包 · ${getLocalizedPackName(manifest.name, manifest.id)}`}
        data-testid="cockpit-hud-pack-overlay"
        data-hud-pack-id={manifest.id}
        data-hud-schema-version={entry.schemaVersion}
        data-hud-refresh-hz={refreshHz}
        data-hud-readonly="true"
        data-hud-blur-px="0"
        data-hud-composition={compositionMode}
        style={{
          color: textColor,
          backdropFilter: 'none',
          WebkitBackdropFilter: 'none',
          filter: 'none',
          boxShadow: 'none'
        }}
      >
        {isAction ? (
          <ActionFramelessHud
            variant={compositionMode === 'action-aero' ? 'aero' : 'wing'}
            entry={entry}
            frame={activeFrame}
            ctx={cockpitCtx}
            historyByField={historyByField}
          />
        ) : (
          <div
            className={
              isFramelessPrimary
                ? 'cs-cockpit-hud-primary cs-cockpit-hud-primary--frameless'
                : 'cs-cockpit-hud-primary cs-cockpit-hud-primary--digits'
            }
            style={placementStyle}
          >
            {compositionMode === 'watchmaker-dual-ring' || compositionMode === 'chrono-dual-ring' ? (
              <DualRingSportHud
                variant={compositionMode === 'chrono-dual-ring' ? 'chrono' : 'watchmaker'}
                entry={entry}
                frame={activeFrame}
                ctx={cockpitCtx}
              />
            ) : (
              <KineticDigitsHud
                variant={compositionMode === 'digits-problock' ? 'problock' : 'stealth'}
                frame={activeFrame}
                ctx={cockpitCtx}
              />
            )}
          </div>
        )}
      </section>
    )
  }

  const gridStyle: CSSProperties = {
    backgroundColor: scrimBg,
    color: textColor,
    gridTemplateColumns: `repeat(${resolvedGrid.columns}, minmax(0, 1fr))`,
    gridAutoRows: 'auto',
    backdropFilter: 'none',
    WebkitBackdropFilter: 'none',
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
      data-hud-schema-version={entry.schemaVersion}
      data-hud-refresh-hz={refreshHz}
      data-hud-readonly="true"
      data-hud-blur-px="0"
      data-hud-composition="generic-grid"
      data-hud-compacted={resolvedGrid.compacted ? 'true' : 'false'}
      style={gridStyle}
    >
      {resolvedGrid.cells.map(cell => {
        const cellStyle: CSSProperties = {
          gridColumn: `${cell.col + 1} / span ${cell.colSpan}`,
          gridRow: `${cell.row + 1} / span ${cell.rowSpan}`
        }

        return (
          <div key={cell.widget.id} className="cs-hud-cell" style={cellStyle}>
            <HudV2PrimitiveRenderer
              widget={cell.widget}
              frame={activeFrame}
              context={renderContext}
              historyByField={historyByField}
            />
          </div>
        )
      })}
    </section>
  )
}
