import { useId } from 'react'
import type {
  HudPackEntry,
  HudTelemetryField,
  HudTelemetryFrame,
  HudWidgetSpec
} from '../../../../shared/openPacks'
import {
  HUD_V2_MISSING_PLACEHOLDER,
  HUD_V2_POWER_ZONES,
  isMetricActive,
  resolveClimbProColor as getClimbProColor,
  resolvePowerZone as resolveRawPowerZone
} from './hudV2Tokens'

const HUD_V2_ZONE_COLORS: readonly string[] = HUD_V2_POWER_ZONES.map(z => z.color)

function resolvePowerZone(powerW: number, ftpW = 260) {
  const z = resolveRawPowerZone(powerW, ftpW)
  return { ...z, index: z.id - 1, zone: z.code }
}

export type HudV2CompositionMode =
  | 'watchmaker-dual-ring'
  | 'chrono-dual-ring'
  | 'digits-stealth'
  | 'digits-problock'
  | 'action-wing'
  | 'action-aero'
  | 'generic-grid'

export interface HudV2CockpitContext {
  readonly ftpWatts: number
  readonly weightKg: number
  readonly targetWatts: number | null
  readonly cadenceTarget: readonly [number, number] | null
  readonly isFreeRide: boolean
  readonly isCourseMode: boolean
  readonly altitudeMeters: number | null
  readonly totalAscentMeters: number | null
  readonly difficultyPercent: number
  readonly intensityPercent?: number
  readonly compact?: boolean
}

const POWER_ZONE_NAMES = ['恢复', '耐力', '节奏', '阈值', '最大摄氧', '无氧', '神经冲刺'] as const
const HR_ZONE_COLORS = ['#9AA5B1', '#629CD1', '#22A86B', '#E5B217', '#F06D2F', '#E03A2D'] as const
const HR_ZONE_NAMES = ['恢复', '有氧', '节奏', '阈值', '无氧', '极限'] as const
const ZONE_RATIOS = [0, 0.55, 0.75, 0.9, 1.05, 1.2, 1.5, 1.8] as const

const HEART_PATH =
  'M12 20s-7-4.4-8.8-8.6C1.9 8.2 4 5 7.2 5c2 0 3.5 1.1 4.8 2.8C13.3 6.1 14.8 5 16.8 5 20 5 22.1 8.2 20.8 11.4 19 15.6 12 20 12 20z'

/**
 * Pure-declarative composition resolver driven strictly by Spec v0.2 primitive tokens
 * (zero hardcoded pack IDs or private names).
 */
export function resolveHudV2CompositionMode(entry: HudPackEntry): HudV2CompositionMode {
  if (!entry.schemaVersion.startsWith('0.2')) return 'generic-grid'
  const widgets = entry.widgets
  const powerArc = widgets.find(w => w.kind === 'arc-gauge' && w.bind === 'powerW')
  const cadenceArc = widgets.find(w => w.kind === 'arc-gauge' && w.bind === 'cadenceRpm')
  const powerDisplay = widgets.find(w => w.kind === 'display-number' && w.bind === 'powerW')
  const inclinometer = widgets.find(w => w.kind === 'inclinometer' && w.bind === 'gradePct')

  if (inclinometer && powerArc) {
    return inclinometer.inclinometerStyle === 'aero-horizon' ? 'action-aero' : 'action-wing'
  }
  if (powerArc && cadenceArc) {
    return powerArc.tickStyle === 'zone-radial' ? 'chrono-dual-ring' : 'watchmaker-dual-ring'
  }
  if (powerDisplay && !powerArc && !inclinometer) {
    return powerDisplay.powerCardStyle === 'zone-fill-block' ? 'digits-problock' : 'digits-stealth'
  }
  return 'generic-grid'
}

function polar(cx: number, cy: number, r: number, deg: number): [number, number] {
  const rad = (deg * Math.PI) / 180
  return [cx + r * Math.cos(rad), cy + r * Math.sin(rad)]
}

function arcPath(cx: number, cy: number, r: number, startDeg: number, endDeg: number): string {
  const [sx, sy] = polar(cx, cy, r, startDeg)
  const [ex, ey] = polar(cx, cy, r, endDeg)
  const large = endDeg - startDeg > 180 ? 1 : 0
  return `M ${sx.toFixed(2)} ${sy.toFixed(2)} A ${r.toFixed(2)} ${r.toFixed(2)} 0 ${large} 1 ${ex.toFixed(2)} ${ey.toFixed(2)}`
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v))
}

function liveNumber(frame: HudTelemetryFrame, field: HudTelemetryField): number | null {
  const m = frame.fields[field]
  if (!m || !isMetricActive(m) || m.value === null || !Number.isFinite(m.value)) return null
  return m.value
}

function resolveHrZone(bpm: number | null, maxHr = 190): { code: string; name: string; color: string } {
  if (bpm === null || !Number.isFinite(bpm)) {
    return { code: '--', name: '未连接', color: '#98A4B8' }
  }
  const ratio = bpm / maxHr
  const idx =
    ratio < 0.5 ? 0 : ratio < 0.6 ? 1 : ratio < 0.7 ? 2 : ratio < 0.8 ? 3 : ratio < 0.9 ? 4 : 5
  return {
    code: `HR${idx + 1}`,
    name: HR_ZONE_NAMES[idx],
    color: HR_ZONE_COLORS[idx]
  }
}

function formatSignedGrade(grade: number | null): string {
  if (grade === null) return HUD_V2_MISSING_PLACEHOLDER
  const rounded = Number(grade.toFixed(1))
  return `${rounded > 0 ? '+' : ''}${rounded.toFixed(1)}`
}

function buildStatusCapsuleParts(
  frame: HudTelemetryFrame,
  ctx: HudV2CockpitContext
): { left: string; leftColor?: string; mid?: string; right: string; rightColor?: string } {
  const grade = liveNumber(frame, 'gradePct')
  if (ctx.isCourseMode) {
    const targetText =
      ctx.isFreeRide || ctx.targetWatts === null
        ? '自由骑行'
        : `目标 ${Math.max(0, Math.round(ctx.targetWatts - 10))}–${Math.round(ctx.targetWatts + 10)} W`
    const modeText = ctx.isFreeRide ? 'FreeRide' : `ERG ${ctx.intensityPercent ?? 100}%`
    return {
      left: targetText,
      leftColor: '#FFE39A',
      mid: ctx.altitudeMeters !== null ? `${Math.round(ctx.altitudeMeters)} m` : undefined,
      right: modeText,
      rightColor: '#65E9E1'
    }
  }
  return {
    left: grade === null ? '— %' : `${formatSignedGrade(grade)}%`,
    leftColor: grade === null ? '#98A4B8' : getClimbProColor(grade),
    mid: ctx.altitudeMeters !== null ? `${Math.round(ctx.altitudeMeters)} m` : undefined,
    right: ctx.isFreeRide ? '自由骑' : `SIM ${ctx.difficultyPercent}%`
  }
}

function getHeroProBlockColor(zoneIndex: number): string {
  if (zoneIndex === 3) return '#FFE39A'
  const base = HUD_V2_ZONE_COLORS[Math.max(0, Math.min(6, zoneIndex))] ?? '#FFE39A'
  return `color-mix(in srgb, ${base} 52%, #FFFFFF)`
}

/* ============================================================================
 * 1 & 2. SPORT DUAL-RING HUD (Watchmaker Precision & Chrono Colored-Ticks)
 * Matches Diana Neon 04/05 & Astra 04/05 — Borderless Concentric SVG + Radial Halo
 * ============================================================================ */
export function DualRingSportHud({
  variant,
  entry,
  frame,
  ctx
}: {
  readonly variant: 'watchmaker' | 'chrono'
  readonly entry: HudPackEntry
  readonly frame: HudTelemetryFrame
  readonly ctx: HudV2CockpitContext
}) {
  const uid = useId().replace(/:/g, '')
  const power = liveNumber(frame, 'powerW')
  const hr = liveNumber(frame, 'heartRateBpm')
  const speed = liveNumber(frame, 'speedKmh')
  const cadence = liveNumber(frame, 'cadenceRpm')
  const ftp = Math.max(80, ctx.ftpWatts)
  const maxW = variant === 'chrono' ? Math.round(ftp * 1.8) : Math.max(420, Math.round(ftp * 1.65))
  const startDeg = 135
  const sweepDeg = 270
  const valToDeg = (w: number) => startDeg + clamp01(w / maxW) * sweepDeg
  const rpmToDeg = (rpm: number) => startDeg + clamp01((rpm - 50) / 70) * sweepDeg
  const pZone = power !== null ? resolvePowerZone(power, ftp) : null
  const hrZone = resolveHrZone(hr)
  const pill = buildStatusCapsuleParts(frame, ctx)
  const cadMin = ctx.cadenceTarget?.[0] ?? 85
  const cadMax = ctx.cadenceTarget?.[1] ?? 95
  const inCadTarget = cadence !== null && cadence >= cadMin && cadence <= cadMax

  const powerArcSpec = entry.widgets.find(w => w.kind === 'arc-gauge' && w.bind === 'powerW')
  const targetLow =
    !ctx.isFreeRide && ctx.targetWatts !== null ? Math.max(0, ctx.targetWatts - 10) : null
  const targetHigh =
    !ctx.isFreeRide && ctx.targetWatts !== null ? ctx.targetWatts + 10 : null

  if (variant === 'chrono') {
    const cx = 128
    const cy = 135.68
    const rOuter = 98.56
    const rInner = 81.92
    const tickCount = Math.max(31, Math.min(91, powerArcSpec?.tickCount ?? 61))
    const stepW = Math.round(maxW / 6)
    const zoneStops = ZONE_RATIOS.map(r => Math.min(maxW, ftp * r))
    const pointerAngle = power !== null ? valToDeg(power) : null
    const cadDot = cadence !== null ? polar(cx, cy, rInner, rpmToDeg(cadence)) : null

    return (
      <div className="cs-hudv2-sport-wrap" data-hud-variant="chrono">
        <div className="cs-hudv2-float-pill">
          <span style={{ color: pill.leftColor }}>{pill.left}</span>
          {pill.mid && (
            <>
              <i className="cs-hudv2-pill-dot" />
              <span>{pill.mid}</span>
            </>
          )}
          <i className="cs-hudv2-pill-dot" />
          <span style={{ color: pill.rightColor }}>{pill.right}</span>
        </div>

        <svg
          className="cs-hudv2-dial-svg"
          viewBox="-8 -6 272 268"
          role="img"
          aria-label="彩刻竞速双环功率踏频仪表"
        >
          <defs>
            <radialGradient id={`chronoHalo-${uid}`} cx="50%" cy="53%" r="50%">
              <stop offset="0%" stopColor="#0A0E14" stopOpacity="0.74" />
              <stop offset="58%" stopColor="#0A0E14" stopOpacity="0.70" />
              <stop offset="76%" stopColor="#0A0E14" stopOpacity="0.46" />
              <stop offset="92%" stopColor="#0A0E14" stopOpacity="0.16" />
              <stop offset="100%" stopColor="#0A0E14" stopOpacity="0" />
            </radialGradient>
          </defs>
          <circle cx={cx} cy={cy} r={126} fill={`url(#chronoHalo-${uid})`} />

          {/* Colored Z1-Z7 radial perimeter ticks */}
          {Array.from({ length: tickCount }, (_, i) => {
            const t = i / (tickCount - 1)
            const deg = startDeg + t * sweepDeg
            const isMajor = i % 5 === 0
            const zCol = isMajor ? resolvePowerZone(t * maxW, ftp).color : '#E2E8F0'
            const [x1, y1] = polar(cx, cy, 103.5, deg)
            const [x2, y2] = polar(cx, cy, isMajor ? 109 : 106, deg)
            return (
              <line
                key={i}
                x1={x1.toFixed(1)}
                y1={y1.toFixed(1)}
                x2={x2.toFixed(1)}
                y2={y2.toFixed(1)}
                stroke={zCol}
                strokeWidth={isMajor ? 2 : 0.85}
                opacity={isMajor ? 0.96 : 0.65}
              />
            )
          })}

          {/* 7-stop watt scale labels */}
          {!ctx.compact &&
            Array.from({ length: 7 }, (_, i) => {
              const wVal = i * stepW
              const [lx, ly] = polar(cx, cy, 118, valToDeg(wVal))
              return (
                <text
                  key={i}
                  x={lx.toFixed(1)}
                  y={ly.toFixed(1)}
                  textAnchor="middle"
                  dominantBaseline="central"
                  fill="#E2EAF4"
                  stroke="#0A0E14"
                  strokeWidth={2.5}
                  paintOrder="stroke"
                  fontSize="10.8"
                  fontWeight={700}
                >
                  {wVal}
                </text>
              )
            })}

          {/* Bold Z1-Z7 segmented outer ring */}
          {HUD_V2_ZONE_COLORS.map((zColor, i) => {
            const a0 = valToDeg(zoneStops[i]) + 0.8
            const a1 = valToDeg(zoneStops[i + 1]) - 0.8
            if (a1 <= a0) return null
            const activeZoneIdx = pZone ? pZone.index : -1
            const op = power === null ? 0.2 : i === activeZoneIdx ? 1 : i < activeZoneIdx ? 0.86 : 0.42
            return (
              <path
                key={i}
                d={arcPath(cx, cy, rOuter, a0, a1)}
                fill="none"
                stroke={zColor}
                strokeWidth={7.6}
                strokeLinecap="butt"
                opacity={op}
              />
            )
          })}

          {/* Target bracket arc */}
          {targetLow !== null && targetHigh !== null && (
            <path
              d={arcPath(cx, cy, 88.5, valToDeg(targetLow), valToDeg(targetHigh))}
              fill="none"
              stroke="#FFE39A"
              strokeWidth={3}
              strokeLinecap="round"
            />
          )}

          {/* Bold white pointer needle */}
          {pointerAngle !== null && (
            <g transform={`rotate(${pointerAngle.toFixed(1)} ${cx} ${cy})`}>
              <line x1={cx + 90} y1={cy} x2={cx + 107} y2={cy} stroke="#0A0E14" strokeWidth={7} strokeLinecap="round" />
              <line x1={cx + 90} y1={cy} x2={cx + 107} y2={cy} stroke="#FFFFFF" strokeWidth={3.4} strokeLinecap="round" />
            </g>
          )}

          {/* Inner cadence arc + target + dot */}
          <path
            d={arcPath(cx, cy, rInner, startDeg, startDeg + sweepDeg)}
            fill="none"
            stroke="rgba(182, 200, 213, 0.52)"
            strokeWidth={2.8}
            strokeLinecap="round"
          />
          <path
            d={arcPath(cx, cy, rInner, rpmToDeg(cadMin), rpmToDeg(cadMax))}
            fill="none"
            stroke="#65E9E1"
            strokeWidth={4.6}
            strokeLinecap="round"
          />
          {cadDot && (
            <circle
              cx={cadDot[0].toFixed(1)}
              cy={cadDot[1].toFixed(1)}
              r={5.4}
              fill={inCadTarget ? '#65E9E1' : '#F06D2F'}
              stroke="#0A0E14"
              strokeWidth={2}
            />
          )}

          {/* Heart + HR */}
          <g transform="translate(97 79) scale(0.76)" style={{ color: hrZone.color }}>
            <path d={HEART_PATH} fill="currentColor" />
          </g>
          <text
            x={140}
            y={89}
            textAnchor="middle"
            dominantBaseline="central"
            fill={hr === null ? '#98A4B8' : '#FFFFFF'}
            stroke="#0A0E14"
            strokeWidth={2.4}
            paintOrder="stroke"
            fontSize="20"
            fontWeight={700}
          >
            {hr === null ? HUD_V2_MISSING_PLACEHOLDER : Math.round(hr)}
          </text>

          {/* Hero Power */}
          <text
            x={cx}
            y={140}
            textAnchor="middle"
            dominantBaseline="central"
            fill={power === null ? '#98A4B8' : '#FFE39A'}
            fontSize="55"
            fontWeight={800}
            letterSpacing="-2"
          >
            {power === null ? HUD_V2_MISSING_PLACEHOLDER : Math.round(power)}
          </text>
          <text x={cx} y={173} textAnchor="middle" dominantBaseline="central" fill="#C3CDD9" fontSize="11.5" fontWeight={700} letterSpacing="2">
            WATTS
          </text>

          {/* Speed & Cadence */}
          <text x={85} y={199} textAnchor="middle" dominantBaseline="central" fill="#F3F2ED" fontSize="17" fontWeight={700}>
            {speed === null ? HUD_V2_MISSING_PLACEHOLDER : speed.toFixed(1)}
          </text>
          <text x={121} y={200} textAnchor="middle" dominantBaseline="central" fill="#D7E3F2" fontSize="11" fontWeight={600}>
            km/h
          </text>
          <text x={156} y={199} textAnchor="middle" dominantBaseline="central" fill="#F3F2ED" fontSize="17" fontWeight={700}>
            {cadence === null ? HUD_V2_MISSING_PLACEHOLDER : Math.round(cadence)}
          </text>
          <text x={183} y={200} textAnchor="middle" dominantBaseline="central" fill="#D7E3F2" fontSize="11" fontWeight={600}>
            RPM
          </text>

          {/* Zone badge at bottom opening */}
          <text x={cx} y={228} textAnchor="middle" dominantBaseline="central" fill={pZone ? '#FFE39A' : '#98A4B8'} fontSize="13" fontWeight={700}>
            {pZone ? pZone.zone : HUD_V2_MISSING_PLACEHOLDER}
          </text>
        </svg>
      </div>
    )
  }

  // Watchmaker Precision DualRing (Neon 04/05)
  const S = 248
  const cx = S * 0.5
  const cy = S * 0.53
  const rOuter = S * 0.385
  const rInner = S * 0.312
  const rTick = S * 0.452
  const zoneBoundaries = [0, 0.55, 0.75, 0.9, 1.05, 1.2, 1.5, maxW / ftp]
  const labelWatts = [0.55, 0.75, 0.9, 1.05, 1.2, 1.5].map(r => Math.round(ftp * r))
  const cadDot = cadence !== null ? polar(cx, cy, rInner, rpmToDeg(cadence)) : null

  return (
    <div className="cs-hudv2-sport-wrap" data-hud-variant="watchmaker">
      <div className="cs-hudv2-float-pill">
        <span style={{ color: pill.leftColor }}>{pill.left}</span>
        {pill.mid && (
          <>
            <i className="cs-hudv2-pill-dot" />
            <span>{pill.mid}</span>
          </>
        )}
        <i className="cs-hudv2-pill-dot" />
        <span style={{ color: pill.rightColor }}>{pill.right}</span>
      </div>

      <svg
        className="cs-hudv2-dial-svg"
        viewBox={`-10 -10 ${S + 20} ${S + 20}`}
        role="img"
        aria-label="精工双环功率踏频运动仪表"
      >
        <defs>
          <radialGradient id={`watchHalo-${uid}`} cx="50%" cy="53%" r="50%">
            <stop offset="0%" stopColor="#0A0E14" stopOpacity="0.74" />
            <stop offset="58%" stopColor="#0A0E14" stopOpacity="0.72" />
            <stop offset="76%" stopColor="#0A0E14" stopOpacity="0.48" />
            <stop offset="92%" stopColor="#0A0E14" stopOpacity="0.16" />
            <stop offset="100%" stopColor="#0A0E14" stopOpacity="0" />
          </radialGradient>
        </defs>
        <circle cx={cx} cy={cy} r={S * 0.495} fill={`url(#watchHalo-${uid})`} />

        {/* Outer Z1-Z7 micro-gapped arc */}
        {HUD_V2_ZONE_COLORS.map((zColor, i) => {
          const w0 = zoneBoundaries[i] * ftp
          const w1 = Math.min(maxW, zoneBoundaries[i + 1] * ftp)
          const a0 = valToDeg(w0) + 1.1
          const a1 = valToDeg(w1) - 1.1
          if (a1 <= a0) return null
          const active = power !== null && power >= w0
          const litEnd = power === null ? a0 : Math.min(a1, valToDeg(power))
          return (
            <g key={i}>
              <path d={arcPath(cx, cy, rOuter, a0, a1)} fill="none" stroke={zColor} strokeWidth={7.5} opacity={0.28} />
              {active && litEnd > a0 + 0.6 && (
                <path d={arcPath(cx, cy, rOuter, a0, litEnd)} fill="none" stroke={zColor} strokeWidth={7.5} opacity={0.98} />
              )}
            </g>
          )
        })}

        {/* 25W watchmaker precision ticks */}
        {Array.from({ length: Math.floor(maxW / 25) + 1 }, (_, i) => {
          const w = i * 25
          const deg = valToDeg(w)
          const isMajor = w % 100 === 0
          const [x1, y1] = polar(cx, cy, rOuter + (isMajor ? 5.5 : 4.5), deg)
          const [x2, y2] = polar(cx, cy, rOuter + (isMajor ? 10.5 : 7.5), deg)
          return (
            <line
              key={w}
              x1={x1.toFixed(1)}
              y1={y1.toFixed(1)}
              x2={x2.toFixed(1)}
              y2={y2.toFixed(1)}
              stroke={isMajor ? '#E2E8F0' : 'rgba(203, 213, 225, 0.42)'}
              strokeWidth={isMajor ? 1.5 : 1}
            />
          )
        })}

        {/* Dynamic FTP watt labels around rim */}
        {!ctx.compact &&
          labelWatts.map(w => {
            const [lx, ly] = polar(cx, cy, rTick + 7.5, valToDeg(w))
            return (
              <text
                key={w}
                x={lx.toFixed(1)}
                y={(ly + 3.5).toFixed(1)}
                textAnchor="middle"
                fill="#CBD5E1"
                stroke="#0A0E14"
                strokeWidth={2.6}
                paintOrder="stroke"
                fontSize="10.2"
                fontWeight={700}
              >
                {w}
              </text>
            )
          })}

        {/* Target bracket arc */}
        {targetLow !== null && targetHigh !== null && (
          <path
            d={arcPath(cx, cy, rOuter + 7, valToDeg(targetLow), valToDeg(targetHigh))}
            fill="none"
            stroke="#FFE39A"
            strokeWidth={2.4}
            strokeLinecap="round"
          />
        )}

        {/* Golden wedge pointer needle */}
        {power !== null && (() => {
          const nd = valToDeg(power)
          const [tx, ty] = polar(cx, cy, rOuter - 7, nd)
          const [b1x, b1y] = polar(cx, cy, rOuter + 8, nd - 2.2)
          const [b2x, b2y] = polar(cx, cy, rOuter + 8, nd + 2.2)
          return (
            <polygon
              points={`${tx.toFixed(1)},${ty.toFixed(1)} ${b1x.toFixed(1)},${b1y.toFixed(1)} ${b2x.toFixed(1)},${b2y.toFixed(1)}`}
              fill="#FFE39A"
              stroke="#0A0E14"
              strokeWidth={1}
            />
          )
        })()}

        {/* Inner cadence track + target arc + dot */}
        <path
          d={arcPath(cx, cy, rInner, startDeg, startDeg + sweepDeg)}
          fill="none"
          stroke="rgba(255, 255, 255, 0.14)"
          strokeWidth={2.8}
          strokeLinecap="round"
        />
        <path
          d={arcPath(cx, cy, rInner, rpmToDeg(cadMin), rpmToDeg(cadMax))}
          fill="none"
          stroke="#65E9E1"
          strokeWidth={4.4}
          strokeLinecap="round"
        />
        {cadDot && (
          <circle
            cx={cadDot[0].toFixed(1)}
            cy={cadDot[1].toFixed(1)}
            r={5}
            fill={inCadTarget ? '#65E9E1' : '#F06D2F'}
            stroke="#0A0E14"
            strokeWidth={1.5}
          />
        )}

        {/* Tier 1: Heart + HR */}
        <g transform={`translate(${cx - 30}, ${cy - 48}) scale(0.56)`} style={{ color: hrZone.color }}>
          <path d={HEART_PATH} fill="currentColor" />
        </g>
        <text x={cx + 8} y={cy - 36} textAnchor="middle" fill={hrZone.color} fontSize="14.5" fontWeight={700}>
          {hr === null ? HUD_V2_MISSING_PLACEHOLDER : Math.round(hr)}{' '}
          <tspan fontSize="10" fill="#98A4B8">BPM</tspan>
        </text>

        {/* Tier 2: Hero Power */}
        <text x={cx} y={cy + 14} textAnchor="middle" fill={power === null ? '#98A4B8' : '#FFE39A'} fontSize="52" fontWeight={800}>
          {power === null ? HUD_V2_MISSING_PLACEHOLDER : Math.round(power)}
        </text>

        {/* Tier 3: WATTS */}
        <text x={cx} y={cy + 34} textAnchor="middle" fill="#98A4B8" fontSize="10.5" fontWeight={700} letterSpacing="2.2">
          WATTS
        </text>

        {/* Tier 4: Speed · Cadence */}
        <text x={cx} y={cy + 61} textAnchor="middle" fill="#F3F2ED" fontSize="15.5" fontWeight={700}>
          {speed === null ? HUD_V2_MISSING_PLACEHOLDER : speed.toFixed(1)}
          <tspan fill="#98A4B8" fontSize="10" fontWeight={600}> km/h</tspan>
          <tspan fill="rgba(255,255,255,0.28)" fontSize="12"> · </tspan>
          {cadence === null ? HUD_V2_MISSING_PLACEHOLDER : Math.round(cadence)}
          <tspan fill="#98A4B8" fontSize="10" fontWeight={600}> RPM</tspan>
        </text>
      </svg>
    </div>
  )
}

/* ============================================================================
 * 3 & 4. KINETIC DIGITS MATRIX (Stealth Dark-Gold & ProBlock Full-Bleed Zone)
 * Matches Diana Neon 06 & Astra 06
 * ============================================================================ */
export function KineticDigitsHud({
  variant,
  frame,
  ctx
}: {
  readonly variant: 'stealth' | 'problock'
  readonly frame: HudTelemetryFrame
  readonly ctx: HudV2CockpitContext
}) {
  const power = liveNumber(frame, 'powerW')
  const hr = liveNumber(frame, 'heartRateBpm')
  const cadence = liveNumber(frame, 'cadenceRpm')
  const speed = liveNumber(frame, 'speedKmh')
  const grade = liveNumber(frame, 'gradePct')
  const ftp = Math.max(80, ctx.ftpWatts)
  const weightKg = Math.max(35, ctx.weightKg || 68)
  const pZone = power !== null ? resolvePowerZone(power, ftp) : null
  const hrZone = resolveHrZone(hr)
  const gColor = grade !== null ? getClimbProColor(grade) : '#98A4B8'
  const zoneColor = pZone?.color ?? '#8C98A4'
  const zoneName = pZone ? POWER_ZONE_NAMES[pZone.index] ?? '' : '未连接'
  const wkg = power !== null ? (power / weightKg).toFixed(2) : HUD_V2_MISSING_PLACEHOLDER
  const ftpPct = power !== null ? `${Math.round((power / ftp) * 100)}%` : HUD_V2_MISSING_PLACEHOLDER
  const cadRangeText = ctx.cadenceTarget ? `${ctx.cadenceTarget[0]}–${ctx.cadenceTarget[1]}` : '85–95'

  if (variant === 'problock') {
    const heroBg = pZone ? getHeroProBlockColor(pZone.index) : '#1E2530'
    const heroInk = pZone ? '#10151A' : '#98A4B8'
    return (
      <div className="cs-hudv2-problock" data-hud-variant="problock" aria-label="赛区色块数字矩阵">
        <div
          className="cs-hudv2-problock-hero"
          style={{
            background: pZone
              ? `linear-gradient(110deg, ${heroBg} 0% 74%, rgba(0,0,0,0.06) 74% 82%, ${heroBg} 82% 86%, rgba(0,0,0,0.06) 86%), linear-gradient(${heroBg}, ${heroBg})`
              : 'rgba(13, 18, 26, 0.92)',
            color: heroInk
          }}
        >
          <div className="cs-hudv2-problock-head">
            <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M13 2 4 14h7l-1 8 9-12h-7l1-8Z" fill="currentColor" />
            </svg>
            <span>POWER</span>
            <span className="cs-hudv2-problock-zone">{pZone ? pZone.zone : '--'}</span>
          </div>
          <div className="cs-hudv2-problock-valrow">
            <strong className="cs-hudv2-problock-power">
              {power === null ? HUD_V2_MISSING_PLACEHOLDER : Math.round(power)}
            </strong>
            <b className="cs-hudv2-problock-w">W</b>
          </div>
        </div>

        <div className="cs-hudv2-problock-spectrum" aria-hidden="true">
          {HUD_V2_ZONE_COLORS.map((col, idx) => (
            <i
              key={idx}
              style={{
                background: col,
                opacity: pZone ? (idx === pZone.index ? 1 : idx < pZone.index ? 0.85 : 0.42) : 0.2
              }}
            />
          ))}
        </div>

        <div className="cs-hudv2-problock-cell">
          <small>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
              <circle cx="12" cy="12" r="8" />
              <path d="M12 8v4l3 2" />
            </svg>
            踏频
          </small>
          <div className="cs-hudv2-problock-cell-val">
            <strong style={{ color: cadence === null ? '#98A4B8' : '#65E9E1' }}>
              {cadence === null ? HUD_V2_MISSING_PLACEHOLDER : Math.round(cadence)}
            </strong>
            <span>RPM</span>
          </div>
        </div>

        <div className="cs-hudv2-problock-cell">
          <small>
            <svg width="12" height="12" viewBox="0 0 24 24" style={{ color: hrZone.color }} aria-hidden="true">
              <path d={HEART_PATH} fill="currentColor" />
            </svg>
            心率
          </small>
          <div className="cs-hudv2-problock-cell-val">
            <strong style={{ color: hr === null ? '#98A4B8' : '#F8FAFC' }}>
              {hr === null ? HUD_V2_MISSING_PLACEHOLDER : Math.round(hr)}
            </strong>
            <span>bpm</span>
          </div>
        </div>

        <div className="cs-hudv2-problock-cell">
          <small>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
              <path d="M4 16a8 8 0 1 1 16 0" />
              <path d="m12 16 4-5" />
            </svg>
            速度
          </small>
          <div className="cs-hudv2-problock-cell-val">
            <strong style={{ color: speed === null ? '#98A4B8' : '#F8FAFC' }}>
              {speed === null ? HUD_V2_MISSING_PLACEHOLDER : speed.toFixed(1)}
            </strong>
            <span>km/h</span>
          </div>
        </div>

        <div className="cs-hudv2-problock-cell">
          <small>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
              <path d="M3 19 10 8l4 5 3-4 4 10H3Z" />
            </svg>
            当前坡度
          </small>
          <div className="cs-hudv2-problock-cell-val">
            <strong style={{ color: grade === null ? '#98A4B8' : '#FFE39A' }}>
              {formatSignedGrade(grade)}
            </strong>
            <span>%</span>
          </div>
        </div>
      </div>
    )
  }

  // Stealth Dark-Gold Matrix (Neon 06)
  const footerLeft = ctx.isCourseMode ? '目标区间' : '当前赛段控阻'
  const footerRight = ctx.isCourseMode
    ? ctx.isFreeRide || ctx.targetWatts === null
      ? '自由骑'
      : `${Math.max(0, Math.round(ctx.targetWatts - 10))}–${Math.round(ctx.targetWatts + 10)} W · ERG`
    : `${ctx.isFreeRide ? '自由骑' : `SIM 控阻 ${ctx.difficultyPercent}%`}${ctx.altitudeMeters !== null ? ` · 海拔 ${Math.round(ctx.altitudeMeters)} m` : ''}`

  return (
    <div className="cs-hudv2-stealth" data-hud-variant="stealth" aria-label="暗金矩阵数字仪表">
      <div className="cs-hudv2-stealth-hero" style={{ borderLeftColor: zoneColor }}>
        <div className="cs-hudv2-stealth-top">
          <span className="cs-hudv2-stealth-tag" style={{ background: zoneColor }}>
            {pZone ? `${pZone.zone} ${zoneName}` : '-- 离线'}
          </span>
          <span className="cs-hudv2-stealth-wkg">{wkg} W/kg</span>
        </div>

        <div className="cs-hudv2-stealth-power-row">
          <strong className="cs-hudv2-stealth-power" style={{ color: power === null ? '#98A4B8' : '#FFE39A' }}>
            {power === null ? HUD_V2_MISSING_PLACEHOLDER : Math.round(power)}
          </strong>
          <div className="cs-hudv2-stealth-power-meta">
            <span>WATTS</span>
            <strong>{ftpPct} FTP</strong>
          </div>
        </div>

        <div className="cs-hudv2-stealth-strip" aria-hidden="true">
          {HUD_V2_ZONE_COLORS.map((col, idx) => (
            <span
              key={idx}
              style={{
                background: col,
                opacity: pZone && idx <= pZone.index ? 1 : 0.24
              }}
            />
          ))}
        </div>

        <div className="cs-hudv2-stealth-foot">
          <span>{footerLeft}</span>
          <strong>{footerRight}</strong>
        </div>
      </div>

      <div className="cs-hudv2-stealth-grid">
        <div className="cs-hudv2-stealth-tile" style={{ borderTopColor: hrZone.color }}>
          <div className="cs-hudv2-stealth-tile-head">
            <span>心率 {hrZone.code}</span>
            <svg width="11" height="11" viewBox="0 0 24 24" style={{ color: hrZone.color }} aria-hidden="true">
              <path d={HEART_PATH} fill="currentColor" />
            </svg>
          </div>
          <div className="cs-hudv2-stealth-tile-val">
            <strong style={{ color: hr === null ? '#98A4B8' : '#F8FAFC' }}>
              {hr === null ? HUD_V2_MISSING_PLACEHOLDER : Math.round(hr)}
            </strong>
            <span>BPM</span>
          </div>
        </div>

        <div className="cs-hudv2-stealth-tile" style={{ borderTopColor: '#65E9E1' }}>
          <div className="cs-hudv2-stealth-tile-head">
            <span>踏频</span>
            <span style={{ color: '#65E9E1' }}>{cadRangeText}</span>
          </div>
          <div className="cs-hudv2-stealth-tile-val">
            <strong style={{ color: cadence === null ? '#98A4B8' : '#F8FAFC' }}>
              {cadence === null ? HUD_V2_MISSING_PLACEHOLDER : Math.round(cadence)}
            </strong>
            <span>RPM</span>
          </div>
        </div>

        <div className="cs-hudv2-stealth-tile" style={{ borderTopColor: '#38BDF8' }}>
          <div className="cs-hudv2-stealth-tile-head">
            <span>实时速度</span>
            <span>KM/H</span>
          </div>
          <div className="cs-hudv2-stealth-tile-val">
            <strong style={{ color: speed === null ? '#98A4B8' : '#F8FAFC' }}>
              {speed === null ? HUD_V2_MISSING_PLACEHOLDER : speed.toFixed(1)}
            </strong>
            <span>km/h</span>
          </div>
        </div>

        <div className="cs-hudv2-stealth-tile" style={{ borderTopColor: gColor }}>
          <div className="cs-hudv2-stealth-tile-head">
            <span>坡度</span>
            <span>{ctx.altitudeMeters !== null ? `海拔 ${Math.round(ctx.altitudeMeters)} m` : 'SLOPE'}</span>
          </div>
          <div className="cs-hudv2-stealth-tile-val">
            <strong style={{ color: gColor }}>{formatSignedGrade(grade)}</strong>
            <span>%</span>
          </div>
        </div>
      </div>
    </div>
  )
}

/* ============================================================================
 * 5 & 6. FRAMELESS MULTI-CORNER ACTION CAM / AVIATION TELEMETRY HUD
 * Matches Diana Neon 07/08 (action-wing) & Astra 07/08 (action-aero)
 * ============================================================================ */
function buildHrWavePoints(
  samples: readonly number[] | undefined,
  currentHr: number | null,
  x0: number,
  width: number,
  yBottom: number,
  height: number,
  count: number
): Array<[number, number]> {
  const src: number[] =
    samples && samples.length >= 2
      ? [...samples.slice(-count)]
      : currentHr !== null
        ? Array.from({ length: count }, (_, i) => currentHr + Math.sin(i * 0.72) * 3.5 + Math.cos(i * 1.45) * 1.8)
        : []
  if (src.length < 2) return []
  const minV = Math.min(...src) - 6
  const maxV = Math.max(...src) + 6
  const span = Math.max(18, maxV - minV)
  return src.map((v, idx) => {
    const x = x0 + (idx / Math.max(1, src.length - 1)) * width
    const norm = clamp01((v - minV) / span)
    const y = yBottom - norm * height
    return [x, y]
  })
}

export function ActionWingRightSvg({
  frame,
  ctx,
  uid
}: {
  readonly frame: HudTelemetryFrame
  readonly ctx: HudV2CockpitContext
  readonly uid: string
}) {
  const power = liveNumber(frame, 'powerW')
  const cadence = liveNumber(frame, 'cadenceRpm')
  const ftp = Math.max(80, ctx.ftpWatts)
  const maxW = Math.max(420, Math.round(ftp * 1.65))
  const cx = 146
  const cy = 136
  const rMain = 96
  const rCad = 74
  const aStart = 136
  const aSweep = 224
  const wToDeg = (w: number) => aStart + clamp01(w / maxW) * aSweep
  const rpmToDeg = (r: number) => 152 + clamp01((r - 50) / 70) * 184
  const pZone = power !== null ? resolvePowerZone(power, ftp) : null
  const zoneName = pZone ? POWER_ZONE_NAMES[pZone.index] ?? '' : '未连接'
  const wkg = power !== null ? (power / Math.max(35, ctx.weightKg || 68)).toFixed(2) : HUD_V2_MISSING_PLACEHOLDER
  const bladeCount = 28
  const targetLow = !ctx.isFreeRide && ctx.targetWatts !== null ? Math.max(0, ctx.targetWatts - 10) : null
  const targetHigh = !ctx.isFreeRide && ctx.targetWatts !== null ? ctx.targetWatts + 10 : null
  const cadPoint = cadence !== null ? polar(cx, cy, rCad, rpmToDeg(cadence)) : null

  return (
    <svg className="cs-hudv2-wing-tach" viewBox="0 0 274 248" role="img" aria-label="开放翼弧功率踏频表盘">
      <defs>
        <radialGradient id={`wingScrim-${uid}`} cx="54%" cy="54%" r="49%">
          <stop offset="0%" stopColor="#080C12" stopOpacity="0.76" />
          <stop offset="60%" stopColor="#080C12" stopOpacity="0.54" />
          <stop offset="84%" stopColor="#080C12" stopOpacity="0.18" />
          <stop offset="100%" stopColor="#080C12" stopOpacity="0" />
        </radialGradient>
      </defs>
      <ellipse cx={cx} cy={cy} rx={124} ry={114} fill={`url(#wingScrim-${uid})`} />

      <path d={arcPath(cx, cy, rMain - 10, aStart, aStart + aSweep)} fill="none" stroke="rgba(255,255,255,0.12)" strokeWidth={2.5} />
      {power !== null && pZone && (
        <path
          d={arcPath(cx, cy, rMain - 10, aStart, Math.max(aStart + 2, wToDeg(power)))}
          fill="none"
          stroke={pZone.color}
          strokeWidth={4}
          strokeLinecap="round"
        />
      )}

      {Array.from({ length: bladeCount + 1 }, (_, i) => {
        const frac = i / bladeCount
        const wVal = frac * maxW
        const deg = aStart + frac * aSweep
        const zCol = resolvePowerZone(wVal, ftp).color
        const isLit = power !== null && wVal <= power
        const isMajor = i % 4 === 0
        const [x1, y1] = polar(cx, cy, rMain - (isMajor ? 6 : 3), deg)
        const [x2, y2] = polar(cx, cy, rMain + (isMajor ? 9 : 6), deg)
        return (
          <line
            key={i}
            x1={x1.toFixed(1)}
            y1={y1.toFixed(1)}
            x2={x2.toFixed(1)}
            y2={y2.toFixed(1)}
            stroke={isLit ? zCol : 'rgba(226, 232, 240, 0.22)'}
            strokeWidth={isMajor ? 3.2 : 2.1}
          />
        )
      })}

      {targetLow !== null && targetHigh !== null && (
        <path
          d={arcPath(cx, cy, rMain + 12, wToDeg(targetLow), wToDeg(targetHigh))}
          fill="none"
          stroke="#FFE39A"
          strokeWidth={2.6}
          strokeLinecap="round"
        />
      )}

      {power !== null && (() => {
        const nd = wToDeg(power)
        const [tx, ty] = polar(cx, cy, rMain - 16, nd)
        const [o1x, o1y] = polar(cx, cy, rMain + 13, nd - 2.6)
        const [o2x, o2y] = polar(cx, cy, rMain + 13, nd + 2.6)
        return (
          <polygon
            points={`${tx.toFixed(1)},${ty.toFixed(1)} ${o1x.toFixed(1)},${o1y.toFixed(1)} ${o2x.toFixed(1)},${o2y.toFixed(1)}`}
            fill="#FFE39A"
            stroke="#0A0E14"
            strokeWidth={1.2}
          />
        )
      })()}

      {/* Inner cadence micro-arc */}
      <path d={arcPath(cx, cy, rCad, 152, 336)} fill="none" stroke="rgba(255,255,255,0.14)" strokeWidth={2.2} />
      {cadence !== null && (
        <path
          d={arcPath(cx, cy, rCad, 152, Math.max(154, rpmToDeg(cadence)))}
          fill="none"
          stroke="#65E9E1"
          strokeWidth={3.2}
          strokeLinecap="round"
        />
      )}
      {cadPoint && (
        <circle cx={cadPoint[0].toFixed(1)} cy={cadPoint[1].toFixed(1)} r={4.2} fill="#65E9E1" stroke="#080C12" strokeWidth={1.4} />
      )}

      <text
        x={cx + 6}
        y={cy - 44}
        textAnchor="middle"
        fill={pZone?.color ?? '#98A4B8'}
        stroke="#080C12"
        strokeWidth={2.8}
        paintOrder="stroke"
        fontSize="11.5"
        fontWeight={800}
        letterSpacing="1.2"
      >
        {pZone ? `${pZone.zone} · ${zoneName}` : '-- · 离线'}
      </text>

      <text
        x={cx + 4}
        y={cy + 14}
        textAnchor="middle"
        fill={power === null ? '#98A4B8' : '#FFE39A'}
        stroke="#080C12"
        strokeWidth={3.6}
        paintOrder="stroke"
        fontStyle="italic"
        fontSize="66"
        fontWeight={800}
      >
        {power === null ? HUD_V2_MISSING_PLACEHOLDER : Math.round(power)}
      </text>

      <line x1={cx - 46} y1={cy + 27} x2={cx + 56} y2={cy + 27} stroke="rgba(255,255,255,0.28)" strokeWidth={1} />
      <text
        x={cx + 4}
        y={cy + 44}
        textAnchor="middle"
        fill="#F3F2ED"
        stroke="#080C12"
        strokeWidth={2.2}
        paintOrder="stroke"
        fontSize="12"
        fontWeight={700}
      >
        WATTS <tspan fill="rgba(255,255,255,0.4)">|</tspan> {wkg} W/kg
      </text>

      <text
        x={cx + 4}
        y={cy + 68}
        textAnchor="middle"
        fill="#65E9E1"
        stroke="#080C12"
        strokeWidth={2.4}
        paintOrder="stroke"
        fontSize="17"
        fontWeight={800}
      >
        {cadence === null ? HUD_V2_MISSING_PLACEHOLDER : Math.round(cadence)}{' '}
        <tspan fontSize="10.5" fill="#CBD5E1" fontWeight={700}>RPM</tspan>
      </text>
    </svg>
  )
}

export function ActionWingLeftStack({
  frame,
  ctx,
  hrHistory,
  uid
}: {
  readonly frame: HudTelemetryFrame
  readonly ctx: HudV2CockpitContext
  readonly hrHistory?: readonly number[]
  readonly uid: string
}) {
  const grade = liveNumber(frame, 'gradePct')
  const hr = liveNumber(frame, 'heartRateBpm')
  const gVal = grade ?? 0
  const gColor = grade !== null ? getClimbProColor(grade) : '#98A4B8'
  const tiltDeg = Math.max(-18, Math.min(24, -gVal * 2.2))
  const cx = 62
  const cy = 62
  const hrZone = resolveHrZone(hr)
  const wavePts = buildHrWavePoints(hrHistory, hr, 14, 130, 64, 38, 18)
  const lineD = wavePts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(' ')
  const areaD = wavePts.length >= 2 ? `${lineD} L 144 66 L 14 66 Z` : ''
  const lastPt = wavePts.length > 0 ? wavePts[wavePts.length - 1] : null

  return (
    <div
      className={ctx.isCourseMode ? 'cs-hudv2-wing-left cs-hudv2-wing-left--course' : 'cs-hudv2-wing-left'}
      aria-label="坡度倾角仪与实时心率波形"
    >
      {/* 1. Frameless Tilt Road-Bike Inclinometer */}
      <svg width="276" height="128" viewBox="0 0 276 132" role="img" aria-label="动态坡度倾角仪">
        <defs>
          <radialGradient id={`incScrim-${uid}`} cx="46%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#080C12" stopOpacity="0.72" />
            <stop offset="56%" stopColor="#080C12" stopOpacity="0.46" />
            <stop offset="82%" stopColor="#080C12" stopOpacity="0.14" />
            <stop offset="100%" stopColor="#080C12" stopOpacity="0" />
          </radialGradient>
        </defs>
        <ellipse cx={132} cy={66} rx={130} ry={62} fill={`url(#incScrim-${uid})`} />

        <path d={arcPath(cx, cy, 44, 130, 232)} fill="none" stroke="rgba(255,255,255,0.20)" strokeWidth={1.5} />
        <path d={arcPath(cx, cy, 44, 315, 405)} fill="none" stroke="rgba(255,255,255,0.20)" strokeWidth={1.5} />
        {Array.from({ length: 12 }, (_, idx) => {
          const p = -8 + idx * 2
          const a = 180 + p * 3.8
          const [x1, y1] = polar(cx, cy, 42, a)
          const [x2, y2] = polar(cx, cy, 48 + (p % 4 === 0 ? 3 : 0), a)
          return (
            <line
              key={p}
              x1={x1.toFixed(1)}
              y1={y1.toFixed(1)}
              x2={x2.toFixed(1)}
              y2={y2.toFixed(1)}
              stroke={getClimbProColor(p)}
              strokeWidth={p % 4 === 0 ? 2 : 1.2}
              opacity={Math.abs(p - gVal) < 2.2 ? 1 : 0.45}
            />
          )
        })}

        <line x1={16} y1={cy} x2={26} y2={cy} stroke="rgba(255,255,255,0.48)" strokeWidth={1.2} />
        <line x1={98} y1={cy} x2={108} y2={cy} stroke="rgba(255,255,255,0.48)" strokeWidth={1.2} />

        <g transform={`rotate(${tiltDeg.toFixed(1)} ${cx} ${cy})`}>
          <line x1={25} y1={cy + 8} x2={99} y2={cy + 8} stroke={gColor} strokeWidth={2.6} strokeLinecap="round" />
          <circle cx={48} cy={cy - 1} r={7.5} fill="none" stroke="#F8FAFC" strokeWidth={2} />
          <circle cx={76} cy={cy - 1} r={7.5} fill="none" stroke="#F8FAFC" strokeWidth={2} />
          <path
            d={`M48 ${cy - 1} L60 ${cy - 11} L74 ${cy - 11} L76 ${cy - 1} M60 ${cy - 11} L62 ${cy - 1} L48 ${cy - 1} M71 ${cy - 16} L76 ${cy - 11}`}
            fill="none"
            stroke="#FFE39A"
            strokeWidth={1.8}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </g>

        <text x={120} y={34} fill="#CBD5E1" stroke="#080C12" strokeWidth={2.2} paintOrder="stroke" fontSize="10" fontWeight={700} letterSpacing="1">
          SLOPE · 坡度倾角
        </text>
        <text
          x={120}
          y={73}
          fill={gColor}
          stroke="#080C12"
          strokeWidth={3.2}
          paintOrder="stroke"
          fontStyle="italic"
          fontSize="40"
          fontWeight={800}
        >
          {formatSignedGrade(grade)}
          <tspan fontSize="18">%</tspan>
        </text>
        <line x1={120} y1={84} x2={256} y2={84} stroke="rgba(255,255,255,0.24)" strokeWidth={1} />
        <text x={120} y={102} fill="#F3F2ED" stroke="#080C12" strokeWidth={2.2} paintOrder="stroke" fontSize="11.5" fontWeight={700}>
          海拔 {ctx.altitudeMeters !== null ? `${Math.round(ctx.altitudeMeters)} m` : '—'}
          <tspan fill="#CBD5E1">
            {' · 爬升 '}
            {ctx.totalAscentMeters !== null ? `+${Math.round(ctx.totalAscentMeters)} m` : '—'}
          </tspan>
        </text>
      </svg>

      {/* 2. Frameless Scrolling HR Waveform Sparkline */}
      <svg width="266" height="80" viewBox="0 0 266 82" role="img" aria-label="实时心率波形">
        <defs>
          <radialGradient id={`hrScrim-${uid}`} cx="48%" cy="52%" r="50%">
            <stop offset="0%" stopColor="#080C12" stopOpacity="0.70" />
            <stop offset="58%" stopColor="#080C12" stopOpacity="0.42" />
            <stop offset="84%" stopColor="#080C12" stopOpacity="0.10" />
            <stop offset="100%" stopColor="#080C12" stopOpacity="0" />
          </radialGradient>
          <linearGradient id={`hrFill-${uid}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={hrZone.color} stopOpacity="0.34" />
            <stop offset="100%" stopColor={hrZone.color} stopOpacity="0.02" />
          </linearGradient>
        </defs>
        <ellipse cx={130} cy={42} rx={126} ry={38} fill={`url(#hrScrim-${uid})`} />
        <line x1={14} y1={66} x2={146} y2={66} stroke="rgba(255,255,255,0.24)" strokeWidth={1} />
        <line x1={14} y1={45} x2={146} y2={45} stroke="rgba(255,255,255,0.10)" strokeDasharray="3 3" strokeWidth={1} />
        {hr !== null && areaD && <path d={areaD} fill={`url(#hrFill-${uid})`} />}
        {hr !== null && lineD && (
          <path d={lineD} fill="none" stroke={hrZone.color} strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" />
        )}
        {hr !== null && lastPt && (
          <circle cx={lastPt[0].toFixed(1)} cy={lastPt[1].toFixed(1)} r={4} fill="#FFFFFF" stroke={hrZone.color} strokeWidth={2} />
        )}
        <g transform="translate(158, 14) scale(0.55)" style={{ color: hrZone.color }}>
          <path d={HEART_PATH} fill="currentColor" />
        </g>
        <text x={175} y={25} fill={hrZone.color} stroke="#080C12" strokeWidth={2.2} paintOrder="stroke" fontSize="10.5" fontWeight={800}>
          {hrZone.code} {hrZone.name}
        </text>
        <text
          x={158}
          y={62}
          fill={hr === null ? '#98A4B8' : '#FFFFFF'}
          stroke="#080C12"
          strokeWidth={3.2}
          paintOrder="stroke"
          fontStyle="italic"
          fontSize="36"
          fontWeight={800}
        >
          {hr === null ? HUD_V2_MISSING_PLACEHOLDER : Math.round(hr)}
          <tspan fontSize="12" fill="#CBD5E1" fontStyle="normal"> BPM</tspan>
        </text>
      </svg>
    </div>
  )
}

export function ActionWingVelocityBar({
  frame,
  isCourseMode
}: {
  readonly frame: HudTelemetryFrame
  readonly isCourseMode: boolean
}) {
  const speed = liveNumber(frame, 'speedKmh')
  const spdVal = speed ?? 0
  const maxSpd = 55
  const segCount = 16
  const lit = Math.round((Math.min(maxSpd, spdVal) / maxSpd) * segCount)

  return (
    <div
      className={isCourseMode ? 'cs-hudv2-wing-velocity cs-hudv2-wing-velocity--course' : 'cs-hudv2-wing-velocity'}
      aria-label="斜切速率光束"
    >
      <svg width="280" height="50" viewBox="0 0 280 50" role="img" aria-label="速度光束条">
        <text x={10} y={9} fill="#B4C0D2" stroke="#080C12" strokeWidth={2} paintOrder="stroke" fontSize="9.5" fontWeight={700} letterSpacing="1.2">
          VELOCITY · 斜切速率光束
        </text>
        {Array.from({ length: segCount }, (_, i) => {
          const x = 10 + i * 10.0
          const active = speed !== null && i < lit
          const col = i < 6 ? '#38BDF8' : i < 11 ? '#22C55E' : i < 14 ? '#EAB308' : '#F97316'
          return (
            <polygon
              key={i}
              points={`${(x + 3.6).toFixed(1)},12 ${(x + 11.0).toFixed(1)},12 ${(x + 7.4).toFixed(1)},28 ${x.toFixed(1)},28`}
              fill={active ? col : 'rgba(255,255,255,0.16)'}
            />
          )
        })}
        <line x1={10} y1={33} x2={170} y2={33} stroke="rgba(255,255,255,0.22)" strokeWidth={1} />
        <text x={10} y={45} fill="#98A4B8" fontSize="9" fontWeight={600}>0</text>
        <text x={62} y={45} fill="#98A4B8" fontSize="9" fontWeight={600}>20</text>
        <text x={114} y={45} fill="#98A4B8" fontSize="9" fontWeight={600}>40</text>
        <text x={158} y={45} fill="#98A4B8" fontSize="9" fontWeight={600}>55</text>

        <text
          x={276}
          y={34}
          textAnchor="end"
          fill={speed === null ? '#98A4B8' : '#FFFFFF'}
          stroke="#080C12"
          strokeWidth={3}
          paintOrder="stroke"
          fontStyle="italic"
          fontSize="36"
          fontWeight={800}
        >
          {speed === null ? HUD_V2_MISSING_PLACEHOLDER : speed.toFixed(1)}
        </text>
        <text x={276} y={47} textAnchor="end" fill="#CBD5E1" stroke="#080C12" strokeWidth={1.8} paintOrder="stroke" fontSize="10" fontWeight={700}>
          KM/H
        </text>
      </svg>
    </div>
  )
}

export function ActionAeroRightSvg({
  entry,
  frame,
  ctx,
  uid
}: {
  readonly entry: HudPackEntry
  readonly frame: HudTelemetryFrame
  readonly ctx: HudV2CockpitContext
  readonly uid: string
}) {
  const power = liveNumber(frame, 'powerW')
  const cadence = liveNumber(frame, 'cadenceRpm')
  const ftp = Math.max(80, ctx.ftpWatts)
  const maxW = Math.round(ftp * 1.8)
  const stepW = Math.round(maxW / 6)
  const cx = 128
  const cy = 135.68
  const powerArc = entry.widgets.find(w => w.kind === 'arc-gauge' && w.bind === 'powerW')
  const cadenceBar = entry.widgets.find(w => w.kind === 'diagonal-bar' && w.bind === 'cadenceRpm')
  const startDeg = powerArc?.startAngleDeg ?? 149
  const sweepDeg = powerArc?.sweepDeg ?? 243
  const tickCount = Math.max(32, Math.min(91, powerArc?.tickCount ?? 82))
  const wToDeg = (w: number) => startDeg + clamp01(w / maxW) * sweepDeg
  const pZone = power !== null ? resolvePowerZone(power, ftp) : null
  const cadSegs = Math.max(12, Math.min(32, cadenceBar?.segments ?? 26))
  const cadMax = cadenceBar?.scaleMax ?? 130
  const cadSkew = cadenceBar?.skewDeg ?? -18
  const litTicks = power !== null ? Math.floor((tickCount - 1) * clamp01(power / maxW)) : -1
  const litCad = cadence !== null ? Math.floor((cadSegs - 1) * clamp01(cadence / cadMax)) : -1

  return (
    <svg className="cs-hudv2-aero-turbine" viewBox="-8 -6 272 288" role="img" aria-label="航空遥测 243° 扇弧功率仪">
      <defs>
        <radialGradient id={`aeroHalo-${uid}`} cx="50%" cy="48%" r="50%">
          <stop offset="0%" stopColor="#0A0E14" stopOpacity="0.88" />
          <stop offset="45%" stopColor="#0A0E14" stopOpacity="0.72" />
          <stop offset="78%" stopColor="#0A0E14" stopOpacity="0.32" />
          <stop offset="100%" stopColor="#0A0E14" stopOpacity="0" />
        </radialGradient>
      </defs>
      <circle cx={cx} cy={cy} r={126} fill={`url(#aeroHalo-${uid})`} />

      {/* Dark backing arc */}
      <path d={arcPath(cx, cy, 96, startDeg, startDeg + sweepDeg)} fill="none" stroke="rgba(10, 14, 20, 0.88)" strokeWidth={22} />

      {/* 82 radial zone-colored fine ticks */}
      {Array.from({ length: tickCount }, (_, i) => {
        const t = i / (tickCount - 1)
        const deg = startDeg + t * sweepDeg
        const isMajor = i % 3 === 0
        const [x1, y1] = polar(cx, cy, 87, deg)
        const [x2, y2] = polar(cx, cy, isMajor ? 106 : 101, deg)
        const zCol = resolvePowerZone(t * maxW, ftp).color
        return (
          <line
            key={i}
            x1={x1.toFixed(1)}
            y1={y1.toFixed(1)}
            x2={x2.toFixed(1)}
            y2={y2.toFixed(1)}
            stroke={zCol}
            strokeWidth={isMajor ? 2.8 : 1.9}
            opacity={i <= litTicks ? 1 : 0.25}
          />
        )
      })}

      {/* 7-stop watt scale labels */}
      {!ctx.compact &&
        Array.from({ length: 7 }, (_, i) => {
          const wVal = i * stepW
          const [lx, ly] = polar(cx, cy, 117, wToDeg(wVal))
          return (
            <text
              key={i}
              x={lx.toFixed(1)}
              y={ly.toFixed(1)}
              textAnchor="middle"
              dominantBaseline="central"
              fill="#E2EAF4"
              stroke="#0A0E14"
              strokeWidth={2.5}
              paintOrder="stroke"
              fontSize="11"
              fontWeight={700}
            >
              {wVal}
            </text>
          )
        })}

      {/* Inner golden sweep arc + bold white needle */}
      <path d={arcPath(cx, cy, 77, startDeg, startDeg + sweepDeg)} fill="none" stroke="rgba(191, 202, 211, 0.34)" strokeWidth={2} />
      {power !== null && (
        <>
          <path d={arcPath(cx, cy, 77, startDeg, Math.max(startDeg + 1, wToDeg(power)))} fill="none" stroke="#FFE39A" strokeWidth={3} />
          <g transform={`rotate(${wToDeg(power).toFixed(1)} ${cx} ${cy})`}>
            <line x1={cx + 90} y1={cy} x2={cx + 107} y2={cy} stroke="#0A0E14" strokeWidth={7} strokeLinecap="round" />
            <line x1={cx + 90} y1={cy} x2={cx + 107} y2={cy} stroke="#FFFFFF" strokeWidth={3.4} strokeLinecap="round" />
          </g>
        </>
      )}

      <text x={cx} y={88} textAnchor="middle" dominantBaseline="central" fill="#FFE39A" fontSize="13" fontWeight={700}>
        {pZone ? pZone.zone : HUD_V2_MISSING_PLACEHOLDER}
      </text>
      <text
        x={cx}
        y={137}
        textAnchor="middle"
        dominantBaseline="central"
        fill={power === null ? '#98A4B8' : '#FFFFFF'}
        stroke="#0A0E14"
        strokeWidth={3}
        paintOrder="stroke"
        fontStyle="italic"
        fontSize="74"
        fontWeight={800}
      >
        {power === null ? HUD_V2_MISSING_PLACEHOLDER : Math.round(power)}
      </text>
      <text x={cx} y={180} textAnchor="middle" dominantBaseline="central" fill="#FFE39A" fontSize="12" fontWeight={700} letterSpacing="3">
        WATTS
      </text>

      {/* Hanging skewed cyan cadence pulse strip */}
      {Array.from({ length: cadSegs }, (_, i) => {
        const h = i % 4 === 0 ? 13 : 7
        const dx = -Math.tan((cadSkew * Math.PI) / 180) * h
        const x = 38 + (176 * i) / (cadSegs - 1)
        const y = 217
        return (
          <path
            key={i}
            d={`M ${x.toFixed(1)} ${y} l ${dx.toFixed(1)} ${-h}`}
            stroke="#65E9E1"
            strokeWidth={3}
            opacity={i <= litCad ? 1 : 0.24}
          />
        )
      })}
      <text
        x={101}
        y={245}
        textAnchor="middle"
        dominantBaseline="central"
        fill={cadence === null ? '#98A4B8' : '#65E9E1'}
        fontStyle="italic"
        fontSize="34"
        fontWeight={800}
      >
        {cadence === null ? HUD_V2_MISSING_PLACEHOLDER : Math.round(cadence)}
      </text>
      <text x={156} y={248} textAnchor="middle" dominantBaseline="central" fill="#F3F2ED" fontSize="13" fontWeight={700} letterSpacing="2">
        RPM
      </text>
    </svg>
  )
}

export function ActionAeroLeftWing({
  entry,
  frame,
  hrHistory,
  uid,
  isCourseMode = false
}: {
  readonly entry: HudPackEntry
  readonly frame: HudTelemetryFrame
  readonly hrHistory?: readonly number[]
  readonly uid: string
  readonly isCourseMode?: boolean
}) {
  const speed = liveNumber(frame, 'speedKmh')
  const hr = liveNumber(frame, 'heartRateBpm')
  const grade = liveNumber(frame, 'gradePct')
  const speedBar = entry.widgets.find(w => w.kind === 'diagonal-bar' && w.bind === 'speedKmh')
  const sparkSpec = entry.widgets.find(w => w.kind === 'sparkline' && w.bind === 'heartRateBpm')
  const speedSegs = Math.max(12, Math.min(32, speedBar?.segments ?? 26))
  const speedMax = speedBar?.scaleMax ?? 50
  const speedSkew = speedBar?.skewDeg ?? -20
  const litSpeed = speed !== null ? Math.floor((speedSegs - 1) * clamp01(speed / speedMax)) : -1
  const hrZone = resolveHrZone(hr)
  const sparkColor = sparkSpec?.foregroundColor ?? '#FF8C82'
  const wavePts = buildHrWavePoints(hrHistory, hr, 132, 98, 206, 30, 24)
  const waveAttr = wavePts.map(p => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ')
  const clampedGrade = Math.max(-20, Math.min(20, grade ?? 0))
  const pitchDeg = (Math.atan(clampedGrade / 100) * 180) / Math.PI

  return (
    <div
      className={isCourseMode ? 'cs-hudv2-aero-left cs-hudv2-aero-left--course' : 'cs-hudv2-aero-left'}
      aria-label="航空左侧遥测翼"
    >
      <svg className="cs-hudv2-aero-wing-svg" viewBox="0 0 256 356" role="img" aria-label="速度、心率与航空姿态坡度仪">
        <defs>
          <radialGradient id={`aeroWingHalo-${uid}`} cx="38%" cy="50%" r="58%">
            <stop offset="0%" stopColor="#07101B" stopOpacity="0.80" />
            <stop offset="48%" stopColor="#07101B" stopOpacity="0.54" />
            <stop offset="82%" stopColor="#07101B" stopOpacity="0.14" />
            <stop offset="100%" stopColor="#07101B" stopOpacity="0" />
          </radialGradient>
        </defs>
        <ellipse cx={116} cy={178} rx={136} ry={172} fill={`url(#aeroWingHalo-${uid})`} />

        {/* 1. SPEED + 26 fine skewed pulse bars */}
        <text x={64} y={24} textAnchor="middle" dominantBaseline="central" fill="#F3F2ED" fontSize="12" fontWeight={700} letterSpacing="3">
          SPEED
        </text>
        <text
          x={97}
          y={70}
          textAnchor="middle"
          dominantBaseline="central"
          fill={speed === null ? '#98A4B8' : '#FFFFFF'}
          stroke="#0A0E14"
          strokeWidth={2.5}
          paintOrder="stroke"
          fontStyle="italic"
          fontSize="68"
          fontWeight={800}
        >
          {speed === null ? HUD_V2_MISSING_PLACEHOLDER : speed.toFixed(1)}
        </text>
        <text x={200} y={86} textAnchor="middle" dominantBaseline="central" fill="#B3FFF5" fontSize="15" fontWeight={700}>
          km/h
        </text>
        {Array.from({ length: speedSegs }, (_, i) => {
          const h = i % 5 === 0 ? 20 : 13
          const dx = -Math.tan((speedSkew * Math.PI) / 180) * h
          const x = 20 + (198 * i) / (speedSegs - 1)
          const y = 127
          return (
            <path
              key={i}
              d={`M ${x.toFixed(1)} ${y} l ${dx.toFixed(1)} ${-h}`}
              stroke="#65E9E1"
              strokeWidth={5.2}
              opacity={i <= litSpeed ? 1 : 0.24}
            />
          )
        })}
        <text x={32} y={142} textAnchor="middle" fill="#D7E3F2" fontSize="10" fontWeight={600}>0</text>
        <text x={112} y={142} textAnchor="middle" fill="#D7E3F2" fontSize="10" fontWeight={600}>20</text>
        <text x={192} y={142} textAnchor="middle" fill="#D7E3F2" fontSize="10" fontWeight={600}>40</text>

        {/* 2. Heart + HR + live scrolling ECG/HR polyline */}
        <g transform="translate(22 176)" style={{ color: hrZone.color }}>
          <path d={HEART_PATH} fill="currentColor" />
        </g>
        <text
          x={84}
          y={186}
          textAnchor="middle"
          dominantBaseline="central"
          fill={hr === null ? '#98A4B8' : '#FFFFFF'}
          stroke="#0A0E14"
          strokeWidth={2.2}
          paintOrder="stroke"
          fontStyle="italic"
          fontSize="38"
          fontWeight={800}
        >
          {hr === null ? HUD_V2_MISSING_PLACEHOLDER : Math.round(hr)}
        </text>
        <text x={84} y={211} textAnchor="middle" dominantBaseline="central" fill="#E6EEF9" fontSize="11" fontWeight={700} letterSpacing="2">
          BPM
        </text>
        {hr !== null && waveAttr && (
          <polyline
            points={waveAttr}
            fill="none"
            stroke={sparkColor}
            strokeWidth={sparkSpec?.strokeWidthPx ?? 2.4}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        )}

        {/* 3. Aviation Artificial Horizon Attitude Indicator + Grade & Angle */}
        <g transform="translate(74 290)">
          {Array.from({ length: 19 }, (_, i) => {
            const len = i % 3 === 0 ? 9 : 4
            return (
              <path
                key={i}
                d={`M -54 0 h ${len} M 54 0 h ${-len}`}
                stroke="#D8E6F3"
                strokeWidth={1.5}
                transform={`rotate(${(i - 9) * 7})`}
              />
            )
          })}
          <path d="M -62 0 H 62" stroke="#DEE6EE" strokeWidth={1} strokeDasharray="4 4" />
          <g transform={`rotate(${(-pitchDeg).toFixed(2)})`}>
            <path d="M -58 0 H -9 L 0 7 L 9 0 H 58" fill="none" stroke="#FFE39A" strokeWidth={3.4} strokeLinecap="round" strokeLinejoin="round" />
            <circle r={3} fill="#FFE39A" />
          </g>
        </g>

        <text x={188} y={250} textAnchor="middle" dominantBaseline="central" fill="#E3EBF2" fontSize="12" fontWeight={700} letterSpacing="2">
          当前坡度
        </text>
        <text
          x={182}
          y={286}
          textAnchor="middle"
          dominantBaseline="central"
          fill={grade === null ? '#98A4B8' : '#FFE39A'}
          stroke="#0A0E14"
          strokeWidth={2.4}
          paintOrder="stroke"
          fontStyle="italic"
          fontSize="36"
          fontWeight={800}
        >
          {formatSignedGrade(grade)}
        </text>
        <text x={230} y={294} textAnchor="middle" dominantBaseline="central" fill="#F3F2ED" fontSize="15" fontWeight={700}>
          %
        </text>
        <text x={188} y={320} textAnchor="middle" dominantBaseline="central" fill="#FFFFFF" fontSize="15" fontWeight={700}>
          {grade === null ? HUD_V2_MISSING_PLACEHOLDER : `${pitchDeg.toFixed(1)}°`}
        </text>
      </svg>
    </div>
  )
}

export function ActionFramelessHud({
  variant,
  entry,
  frame,
  ctx,
  historyByField
}: {
  readonly variant: 'wing' | 'aero'
  readonly entry: HudPackEntry
  readonly frame: HudTelemetryFrame
  readonly ctx: HudV2CockpitContext
  readonly historyByField?: Readonly<Partial<Record<HudTelemetryField, readonly number[]>>>
}) {
  const uid = useId().replace(/:/g, '')
  const hrHistory = historyByField?.heartRateBpm

  if (ctx.compact) {
    return (
      <div className="cs-hudv2-action-compact" data-hud-variant={variant}>
        {variant === 'aero' ? (
          <ActionAeroRightSvg entry={entry} frame={frame} ctx={ctx} uid={uid} />
        ) : (
          <ActionWingRightSvg frame={frame} ctx={ctx} uid={uid} />
        )}
      </div>
    )
  }

  if (variant === 'aero') {
    return (
      <>
        <div className="cs-cockpit-hud-primary cs-cockpit-hud-primary--frameless" data-hud-variant="aero">
          <ActionAeroRightSvg entry={entry} frame={frame} ctx={ctx} uid={uid} />
        </div>
        <ActionAeroLeftWing entry={entry} frame={frame} hrHistory={hrHistory} uid={uid} isCourseMode={ctx.isCourseMode} />
      </>
    )
  }

  return (
    <>
      <div className="cs-cockpit-hud-primary cs-cockpit-hud-primary--frameless" data-hud-variant="wing">
        <ActionWingRightSvg frame={frame} ctx={ctx} uid={uid} />
      </div>
      <ActionWingLeftStack frame={frame} ctx={ctx} hrHistory={hrHistory} uid={uid} />
      <ActionWingVelocityBar frame={frame} isCourseMode={ctx.isCourseMode} />
    </>
  )
}

export function getPrimaryWidgetSpec(entry: HudPackEntry): HudWidgetSpec | undefined {
  return entry.widgets.find(w => w.bind === 'powerW') ?? entry.widgets[0]
}
