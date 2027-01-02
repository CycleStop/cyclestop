import { parseCssColor, type HudProjectedMetric, type HudTelemetryField } from '../../../../shared/openPacks'

export const HUD_V2_WARM_GOLD = '#FFE39A'
export const HUD_V2_DISCONNECTED_INK = '#98A4B8'
export const HUD_V2_MISSING_PLACEHOLDER = '—'

/** Authoritative CycleStop Z1–Z7 power zone colors (matching workoutZones.ts). */
export const HUD_V2_POWER_ZONES = [
  { id: 1, code: 'Z1', name: '恢复', maxRatio: 0.55, color: '#8C98A4' },
  { id: 2, code: 'Z2', name: '耐力', maxRatio: 0.75, color: '#2B90D9' },
  { id: 3, code: 'Z3', name: '节奏', maxRatio: 0.90, color: '#22A86B' },
  { id: 4, code: 'Z4', name: '阈值', maxRatio: 1.05, color: '#E5B217' },
  { id: 5, code: 'Z5', name: 'VO2', maxRatio: 1.20, color: '#F06D2F' },
  { id: 6, code: 'Z6', name: '无氧', maxRatio: 1.50, color: '#DC3545' },
  { id: 7, code: 'Z7', name: '冲刺', maxRatio: Number.POSITIVE_INFINITY, color: '#8A56C2' }
] as const

/** Authoritative CycleStop HR0–HR5 heart rate zone colors (matching workoutZones.ts). */
export const HUD_V2_HR_ZONES = [
  { id: 0, code: 'HR0', name: '基础', maxRatio: 0.55, color: '#9AA5B1' },
  { id: 1, code: 'HR1', name: '恢复', maxRatio: 0.65, color: '#629CD1' },
  { id: 2, code: 'HR2', name: '有氧', maxRatio: 0.75, color: '#22A86B' },
  { id: 3, code: 'HR3', name: '节奏', maxRatio: 0.85, color: '#E5B217' },
  { id: 4, code: 'HR4', name: '阈值', maxRatio: 0.93, color: '#F06D2F' },
  { id: 5, code: 'HR5', name: '极限', maxRatio: Number.POSITIVE_INFINITY, color: '#E03A2D' }
] as const

/** Authoritative CycleStop ClimbPro-6 grade colors (<0, 0-3, 3-6, 6-9, 9-12, >=12%). */
export const HUD_V2_CLIMBPRO_6_COLORS = [
  '#38BDF8',
  '#22C55E',
  '#EAB308',
  '#F97316',
  '#EF4444',
  '#C026D3'
] as const

export const HUD_V2_FIELD_LABELS: Readonly<Record<HudTelemetryField, string>> = {
  powerW: '功率',
  heartRateBpm: '心率',
  cadenceRpm: '踏频',
  gradePct: '坡度',
  elapsedSec: '用时',
  progress01: '进度',
  speedKmh: '速度'
}

export interface HudV2RenderContext {
  readonly ftpW?: number
  readonly maxHrBpm?: number
  readonly targetRange?: readonly [number, number] | null
  readonly historySamples?: readonly number[]
  readonly textColor?: string
  readonly accentColor?: string
  readonly trackColor?: string
}

export function isMetricActive(metric: HudProjectedMetric): boolean {
  return (metric.status === 'live' || metric.status === 'zero') && metric.value !== null && Number.isFinite(metric.value)
}

export function resolveSafeColor(raw: string | undefined, fallback: string): string {
  if (raw && parseCssColor(raw)) return raw
  return fallback
}

export function resolvePowerZone(powerW: number, ftpW = 260) {
  const safeFtp = ftpW > 0 && Number.isFinite(ftpW) ? ftpW : 260
  const ratio = Math.max(0, powerW) / safeFtp
  return HUD_V2_POWER_ZONES.find(z => ratio <= z.maxRatio) ?? HUD_V2_POWER_ZONES[6]
}

export function resolveHrZone(bpm: number, maxHrBpm = 190) {
  const safeMax = maxHrBpm > 0 && Number.isFinite(maxHrBpm) ? maxHrBpm : 190
  const ratio = Math.max(0, bpm) / safeMax
  return HUD_V2_HR_ZONES.find(z => ratio <= z.maxRatio) ?? HUD_V2_HR_ZONES[5]
}

export function resolveClimbProColor(gradePct: number): string {
  if (gradePct < 0) return HUD_V2_CLIMBPRO_6_COLORS[0]
  if (gradePct < 3) return HUD_V2_CLIMBPRO_6_COLORS[1]
  if (gradePct < 6) return HUD_V2_CLIMBPRO_6_COLORS[2]
  if (gradePct < 9) return HUD_V2_CLIMBPRO_6_COLORS[3]
  if (gradePct < 12) return HUD_V2_CLIMBPRO_6_COLORS[4]
  return HUD_V2_CLIMBPRO_6_COLORS[5]
}

export function resolveMetricZoneColor(
  metric: HudProjectedMetric,
  context: HudV2RenderContext,
  fallback: string
): string {
  if (!isMetricActive(metric) || metric.value === null) return HUD_V2_DISCONNECTED_INK
  if (metric.field === 'powerW') return resolvePowerZone(metric.value, context.ftpW).color
  if (metric.field === 'heartRateBpm') return resolveHrZone(metric.value, context.maxHrBpm).color
  if (metric.field === 'gradePct') return resolveClimbProColor(metric.value)
  if (metric.field === 'cadenceRpm') {
    if (context.targetRange) {
      const [lo, hi] = context.targetRange
      return metric.value >= lo && metric.value <= hi ? '#91FFF5' : '#F06D2F'
    }
    return '#91FFF5'
  }
  if (metric.field === 'speedKmh') return '#38BDF8'
  return fallback
}

/** Converts grade percentage to visual tilt angle via atan(gradePct / 100), saturated to ±20°. */
export function computeInclinometerAngleDeg(gradePct: number): number {
  const rad = Math.atan(gradePct / 100)
  const deg = (rad * 180) / Math.PI
  return Math.max(-20, Math.min(20, deg))
}

export function polarPoint(cx: number, cy: number, radius: number, angleDeg: number): { x: number; y: number } {
  const rad = ((angleDeg - 90) * Math.PI) / 180
  return {
    x: cx + radius * Math.cos(rad),
    y: cy + radius * Math.sin(rad)
  }
}

export function describeArcPath(
  cx: number,
  cy: number,
  radius: number,
  startAngleDeg: number,
  endAngleDeg: number
): string {
  const span = Math.abs(endAngleDeg - startAngleDeg)
  if (span < 0.01) return ''
  const clampedEnd = span >= 360 ? startAngleDeg + 359.9 : endAngleDeg
  const start = polarPoint(cx, cy, radius, startAngleDeg)
  const end = polarPoint(cx, cy, radius, clampedEnd)
  const largeArc = Math.abs(clampedEnd - startAngleDeg) > 180 ? 1 : 0
  const sweepFlag = clampedEnd >= startAngleDeg ? 1 : 0
  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${radius.toFixed(2)} ${radius.toFixed(2)} 0 ${largeArc} ${sweepFlag} ${end.x.toFixed(2)} ${end.y.toFixed(2)}`
}
