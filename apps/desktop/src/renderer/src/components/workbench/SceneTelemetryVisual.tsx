import { useMemo, useState } from 'react'
import { climbCategoryLabels, type CatalogSegment } from '../../../../shared/segmentContracts'
import { gradeColor } from '../../workoutZones'

function sliceGradeColor(grade: number): string {
  if (grade < -0.5) return '#3B82C4'
  return gradeColor(grade)
}

function sampleIndices(count: number, maxSamples: number): number[] {
  if (count <= 0) return []
  if (count <= maxSamples) return Array.from({ length: count }, (_, i) => i)
  const indices: number[] = []
  const step = (count - 1) / (maxSamples - 1)
  for (let i = 0; i < maxSamples; i++) {
    indices.push(Math.round(i * step))
  }
  return indices
}

export type SceneTelemetryScrubSample = {
  readonly fraction: number
  readonly distanceKm: number
  readonly altitudeMeters: number
  readonly grade: number
}

export function MiniElevationSvg({ segment }: { segment: CatalogSegment }) {
  const { slices } = useMemo(() => {
    const grid = segment.profileGrid
    const n = grid.pointCount
    const indices = sampleIndices(n, 32)
    let minY = Infinity
    let maxY = -Infinity
    for (const idx of indices) {
      const y = grid.yAltitudeMeters[idx] ?? 0
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
    const span = Math.max(10, maxY - minY)
    return {
      slices: indices.map(idx => ({
        elev: (((grid.yAltitudeMeters[idx] ?? minY) - minY) / span) * 82 + 10,
        grade: grid.gradePercent[idx] ?? 0
      }))
    }
  }, [segment])

  if (slices.length < 2) return null
  const pw = 220
  const ph = 32
  const segCount = Math.max(1, slices.length - 1)
  const dx = pw / segCount
  const yOf = (elev: number) => ph - 2 - (Math.max(0, Math.min(100, elev)) / 100) * (ph - 5)
  const outlineD = slices
    .map((pt, idx) => `${idx === 0 ? 'M' : 'L'} ${(idx * dx).toFixed(1)} ${yOf(pt.elev).toFixed(1)}`)
    .join(' ')

  return (
    <svg
      className="cs-seg-mini-elev"
      viewBox={`0 0 ${pw} ${ph}`}
      preserveAspectRatio="none"
      aria-hidden="true"
      data-testid={`mini-elev-${segment.id}`}
    >
      {slices.slice(0, -1).map((pt, idx) => {
        const next = slices[idx + 1]
        if (!next) return null
        const x1 = idx * dx
        const x2 = (idx + 1) * dx
        return (
          <polygon
            key={idx}
            points={`${x1.toFixed(1)},${ph - 2} ${x1.toFixed(1)},${yOf(pt.elev).toFixed(1)} ${x2.toFixed(1)},${yOf(next.elev).toFixed(1)} ${x2.toFixed(1)},${ph - 2}`}
            fill={sliceGradeColor(next.grade)}
            opacity="0.82"
          />
        )
      })}
      <path d={outlineD} fill="none" stroke="rgba(246, 245, 240, 0.9)" strokeWidth="1.4" strokeLinejoin="round" />
    </svg>
  )
}

export function SceneTelemetryVisual({
  segment,
  compact = false,
  height,
  hideEndLabel = false,
  scrubbable = false,
  onScrubChange
}: {
  segment: CatalogSegment
  compact?: boolean
  height?: number
  hideEndLabel?: boolean
  scrubbable?: boolean
  onScrubChange?: (sample: SceneTelemetryScrubSample | null) => void
}) {
  const [scrubIndex, setScrubIndex] = useState<number | null>(null)

  const { routePoints, slices, isClosedLoop } = useMemo(() => {
    const grid = segment.profileGrid
    const n = grid.pointCount
    const indices = sampleIndices(n, scrubbable ? 64 : 36)

    // 2D Route Minimap from real xMeters / zMeters
    let minX = Infinity
    let maxX = -Infinity
    let minZ = Infinity
    let maxZ = -Infinity
    for (const idx of indices) {
      const x = grid.xMeters[idx] ?? 0
      const z = grid.zMeters[idx] ?? 0
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (z < minZ) minZ = z
      if (z > maxZ) maxZ = z
    }
    const span = Math.max(1, Math.max(maxX - minX, maxZ - minZ))
    const pad = 12
    const innerW = 100 - pad * 2
    const innerH = 96 - pad * 2
    const offsetX = pad + (innerW - ((maxX - minX) / span) * innerW) / 2
    const offsetY = pad + (innerH - ((maxZ - minZ) / span) * innerH) / 2

    const pts: Array<[number, number]> = indices.map(idx => {
      const nx = offsetX + (((grid.xMeters[idx] ?? 0) - minX) / span) * innerW
      const ny = offsetY + (((grid.zMeters[idx] ?? 0) - minZ) / span) * innerH
      return [Number(nx.toFixed(1)), Number(ny.toFixed(1))]
    })

    // Elevation profile from real yAltitudeMeters / gradePercent
    let minY = Infinity
    let maxY = -Infinity
    for (const idx of indices) {
      const y = grid.yAltitudeMeters[idx] ?? 0
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
    const elevSpan = Math.max(10, maxY - minY)
    const stepMeters = grid.stepMeters || 5
    const profSlices = indices.map((idx, samplePos) => ({
      elev: (((grid.yAltitudeMeters[idx] ?? minY) - minY) / elevSpan) * 86 + 8,
      altitudeMeters: Math.round(grid.yAltitudeMeters[idx] ?? minY),
      distanceKm:
        indices.length > 1
          ? (samplePos / (indices.length - 1)) * (segment.metrics.distanceMeters / 1000)
          : (idx * stepMeters) / 1000,
      grade: grid.gradePercent[idx] ?? 0
    }))

    const first = pts[0]
    const last = pts[pts.length - 1]
    const closed =
      segment.id.includes('loop') ||
      (Boolean(first && last) && Math.hypot((last?.[0] ?? 0) - (first?.[0] ?? 0), (last?.[1] ?? 0) - (first?.[1] ?? 0)) < 6)

    return { routePoints: pts, slices: profSlices, isClosedLoop: closed }
  }, [segment, scrubbable])

  const routeD = routePoints.map(([x, y], i) => `${i === 0 ? 'M' : 'L'} ${x} ${y}`).join(' ')
  const startPt = routePoints[0] ?? [16, 76]
  const endPt = routePoints[routePoints.length - 1] ?? [84, 20]

  const pw = scrubbable ? 440 : 220
  const ph = scrubbable ? 116 : 72
  const padTop = 12
  const padBottom = 4
  const usableH = ph - padTop - padBottom
  const segCount = Math.max(1, slices.length - 1)
  const dx = pw / segCount
  const yOf = (elev: number) => ph - padBottom - (Math.max(0, Math.min(100, elev)) / 100) * usableH
  const outlineD = slices
    .map((pt, idx) => `${idx === 0 ? 'M' : 'L'} ${(idx * dx).toFixed(1)} ${yOf(pt.elev).toFixed(1)}`)
    .join(' ')

  const distanceKm = (segment.metrics.distanceMeters / 1000).toFixed(1)
  const startLabel = segment.sectors[0]?.name ?? '起点'
  const endLabel = segment.sectors[segment.sectors.length - 1]?.name ?? '终点'

  const activeSlice = scrubbable && scrubIndex !== null ? slices[scrubIndex] ?? null : null
  const activeRoutePt = scrubbable && scrubIndex !== null ? routePoints[scrubIndex] ?? null : null

  const handleScrubMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!scrubbable || slices.length === 0) return
    const rect = e.currentTarget.getBoundingClientRect()
    if (rect.width <= 0) return
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
    const idx = Math.round(ratio * (slices.length - 1))
    setScrubIndex(idx)
    const target = slices[idx]
    if (target && onScrubChange) {
      onScrubChange({
        fraction: slices.length > 1 ? idx / (slices.length - 1) : 0,
        distanceKm: target.distanceKm,
        altitudeMeters: target.altitudeMeters,
        grade: target.grade
      })
    }
  }

  return (
    <div
      className={
        scrubbable
          ? 'wb-telemetry wb-telemetry--scrubbable'
          : compact
            ? 'wb-telemetry wb-telemetry--compact'
            : 'wb-telemetry'
      }
      style={height ? { height: `${height}px` } : undefined}
      data-testid={`telemetry-visual-${segment.id}`}
      data-scrubbable={scrubbable ? 'true' : undefined}
    >
      <div className="wb-telemetry__map">
        <svg
          viewBox="0 0 100 96"
          style={{ width: '100%', height: '100%', maxHeight: compact ? '68px' : scrubbable ? '132px' : '92px', display: 'block' }}
          aria-label="2D 路线缩略图"
        >
          <path d={routeD} fill="none" stroke="rgba(101, 233, 225, 0.25)" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" />
          <path d={routeD} fill="none" stroke="#65E9E1" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx={startPt[0]} cy={startPt[1]} r="4" fill="#22C55E" stroke="#0A0E14" strokeWidth="1.4" />
          {!isClosedLoop && (
            <circle cx={endPt[0]} cy={endPt[1]} r="4" fill="#E03A2D" stroke="#0A0E14" strokeWidth="1.4" />
          )}
          {activeRoutePt && (
            <circle cx={activeRoutePt[0]} cy={activeRoutePt[1]} r="4.5" fill="#F6F5F0" stroke="#E03A2D" strokeWidth="1.8" />
          )}
        </svg>
      </div>

      <div className="wb-telemetry__profile">
        <div className="wb-telemetry__meta">
          <span className="wb-telemetry__cat">{climbCategoryLabels[segment.metrics.climbCategory]}</span>
          {activeSlice ? (
            <span className="wb-telemetry__scrub-readout" data-testid="telemetry-scrub-readout">
              <i
                className="wb-telemetry__grade-dot"
                style={{ backgroundColor: sliceGradeColor(activeSlice.grade) }}
                aria-hidden="true"
              />
              <span>
                {activeSlice.distanceKm.toFixed(1)} km · 海拔 {activeSlice.altitudeMeters} m · 坡度{' '}
                {activeSlice.grade >= 0 ? `+${activeSlice.grade.toFixed(1)}%` : `${activeSlice.grade.toFixed(1)}%`}
              </span>
            </span>
          ) : (
            <span>
              全程 {distanceKm} km · +{Math.round(segment.metrics.totalAscentMeters)} m · 均坡{' '}
              {segment.metrics.avgGradePercent.toFixed(1)}%
              {scrubbable ? ' · 滑动扫频查看坡度' : ''}
            </span>
          )}
        </div>
        <svg
          viewBox={`0 0 ${pw} ${ph}`}
          preserveAspectRatio="none"
          style={{
            width: '100%',
            height: compact ? '52px' : scrubbable ? '116px' : '72px',
            display: 'block',
            cursor: scrubbable ? 'crosshair' : undefined
          }}
          aria-label="5 档坡度色标爬坡剖面图"
          onPointerMove={handleScrubMove}
          onPointerLeave={() => {
            if (!scrubbable) return
            setScrubIndex(null)
            onScrubChange?.(null)
          }}
          data-testid={scrubbable ? 'telemetry-scrub-svg' : undefined}
        >
          <line x1="0" y1={padTop + usableH * 0.25} x2={pw} y2={padTop + usableH * 0.25} stroke="rgba(255,255,255,0.08)" strokeDasharray="3 3" />
          <line x1="0" y1={padTop + usableH * 0.6} x2={pw} y2={padTop + usableH * 0.6} stroke="rgba(255,255,255,0.08)" strokeDasharray="3 3" />
          <line x1="0" y1={ph - padBottom} x2={pw} y2={ph - padBottom} stroke="rgba(255,255,255,0.16)" />
          {slices.slice(0, -1).map((pt, idx) => {
            const next = slices[idx + 1]
            if (!next) return null
            const x1 = idx * dx
            const x2 = (idx + 1) * dx
            const y1 = yOf(pt.elev)
            const y2 = yOf(next.elev)
            const hot = scrubIndex !== null && (idx === scrubIndex || idx + 1 === scrubIndex)
            return (
              <polygon
                key={idx}
                points={`${x1.toFixed(1)},${(ph - padBottom).toFixed(1)} ${x1.toFixed(1)},${y1.toFixed(1)} ${x2.toFixed(1)},${y2.toFixed(1)} ${x2.toFixed(1)},${(ph - padBottom).toFixed(1)}`}
                fill={sliceGradeColor(next.grade)}
                opacity={hot ? '1' : '0.88'}
                stroke="rgba(10,14,20,0.45)"
                strokeWidth="0.6"
              />
            )
          })}
          <path d={outlineD} fill="none" stroke="rgba(246, 245, 240, 0.85)" strokeWidth="1.5" strokeLinejoin="round" />
          {activeSlice && scrubIndex !== null && (
            <>
              <line
                x1={(scrubIndex * dx).toFixed(1)}
                y1={padTop}
                x2={(scrubIndex * dx).toFixed(1)}
                y2={ph - padBottom}
                stroke="#F6F5F0"
                strokeWidth="1.2"
                strokeDasharray="3 2"
              />
              <circle
                cx={(scrubIndex * dx).toFixed(1)}
                cy={yOf(activeSlice.elev).toFixed(1)}
                r="4"
                fill={sliceGradeColor(activeSlice.grade)}
                stroke="#F6F5F0"
                strokeWidth="1.5"
              />
            </>
          )}
        </svg>
        <div className="wb-telemetry__foot">
          <span>{startLabel}</span>
          {!hideEndLabel && <span>{endLabel}</span>}
        </div>
      </div>
    </div>
  )
}
