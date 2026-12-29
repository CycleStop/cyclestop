export type FtpZone = {
  id: 1 | 2 | 3 | 4 | 5 | 6 | 7
  maxRatio: number
  color: string
}

export const FTP_ZONES: readonly FtpZone[] = [
  { id: 1, maxRatio: 0.55, color: '#8C98A4' },
  { id: 2, maxRatio: 0.75, color: '#2B90D9' },
  { id: 3, maxRatio: 0.9, color: '#22A86B' },
  { id: 4, maxRatio: 1.05, color: '#E5B217' },
  { id: 5, maxRatio: 1.2, color: '#F06D2F' },
  { id: 6, maxRatio: 1.5, color: '#DC3545' },
  { id: 7, maxRatio: Number.POSITIVE_INFINITY, color: '#8A56C2' },
] as const

export type HrZone = {
  id: 0 | 1 | 2 | 3 | 4 | 5
  code: 'HR0' | 'HR1' | 'HR2' | 'HR3' | 'HR4' | 'HR5'
  name: string
  color: string
}

export const HR_ZONES: readonly HrZone[] = [
  { id: 0, code: 'HR0', name: '基础', color: '#9AA5B1' },
  { id: 1, code: 'HR1', name: '恢复', color: '#629CD1' },
  { id: 2, code: 'HR2', name: '有氧', color: '#22A86B' },
  { id: 3, code: 'HR3', name: '节奏', color: '#E5B217' },
  { id: 4, code: 'HR4', name: '阈值', color: '#F06D2F' },
  { id: 5, code: 'HR5', name: '极限', color: '#E03A2D' },
] as const

export function gradeColor(grade: number): string {
  if (grade >= 9) return '#DC3545'
  if (grade >= 6.5) return '#F06D2F'
  if (grade >= 4) return '#E5B217'
  if (grade >= 1.5) return '#22A86B'
  return '#2B90D9'
}

export function getFtpZone(ratio: number): FtpZone {
  if (!Number.isFinite(ratio) || ratio < 0) throw new Error(`Invalid FTP ratio: ${ratio}`)
  return FTP_ZONES.find((zone) => ratio <= zone.maxRatio) ?? FTP_ZONES[6]
}

export type ZoneColorStop = { offset: number; color: string }

export function buildZoneColorStops(startRatio: number, endRatio: number): ZoneColorStop[] {
  if (startRatio === endRatio) {
    const color = getFtpZone(startRatio).color
    return [{ offset: 0, color }, { offset: 1, color }]
  }

  const direction = Math.sign(endRatio - startRatio)
  const distance = Math.abs(endRatio - startRatio)
  const lower = Math.min(startRatio, endRatio)
  const upper = Math.max(startRatio, endRatio)
  const thresholds = FTP_ZONES.slice(0, -1)
    .map((zone) => zone.maxRatio)
    .filter((threshold) => threshold > lower && threshold < upper)
    .sort((a, b) => direction > 0 ? a - b : b - a)
  const stops: ZoneColorStop[] = [{ offset: 0, color: getFtpZone(startRatio).color }]

  thresholds.forEach((threshold) => {
    const offset = Math.abs(threshold - startRatio) / distance
    stops.push(
      { offset: Math.max(0, offset - 0.006), color: getFtpZone(Math.max(0, threshold - direction * 0.0001)).color },
      { offset: Math.min(1, offset + 0.006), color: getFtpZone(Math.max(0, threshold + direction * 0.0001)).color },
    )
  })
  stops.push({ offset: 1, color: getFtpZone(endRatio).color })
  return stops.sort((a, b) => a.offset - b.offset)
}
