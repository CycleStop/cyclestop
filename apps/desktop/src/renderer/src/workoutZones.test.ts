import { describe, expect, test } from 'vitest'
import { buildZoneColorStops, FTP_ZONES, getFtpZone, gradeColor, HR_ZONES } from './workoutZones'

describe('workoutZones Design v2 palette', () => {
  test('FTP_ZONES uses authoritative Z1–Z7 colors and thresholds', () => {
    expect(FTP_ZONES).toEqual([
      { id: 1, maxRatio: 0.55, color: '#8C98A4' },
      { id: 2, maxRatio: 0.75, color: '#2B90D9' },
      { id: 3, maxRatio: 0.9, color: '#22A86B' },
      { id: 4, maxRatio: 1.05, color: '#E5B217' },
      { id: 5, maxRatio: 1.2, color: '#F06D2F' },
      { id: 6, maxRatio: 1.5, color: '#DC3545' },
      { id: 7, maxRatio: Number.POSITIVE_INFINITY, color: '#8A56C2' },
    ])
  })

  test('getFtpZone resolves boundary ratios and rejects invalid inputs', () => {
    expect(getFtpZone(0).id).toBe(1)
    expect(getFtpZone(0.55)).toMatchObject({ id: 1, color: '#8C98A4' })
    expect(getFtpZone(0.551)).toMatchObject({ id: 2, color: '#2B90D9' })
    expect(getFtpZone(0.75)).toMatchObject({ id: 2, color: '#2B90D9' })
    expect(getFtpZone(0.9)).toMatchObject({ id: 3, color: '#22A86B' })
    expect(getFtpZone(1.05)).toMatchObject({ id: 4, color: '#E5B217' })
    expect(getFtpZone(1.2)).toMatchObject({ id: 5, color: '#F06D2F' })
    expect(getFtpZone(1.5)).toMatchObject({ id: 6, color: '#DC3545' })
    expect(getFtpZone(1.51)).toMatchObject({ id: 7, color: '#8A56C2' })
    expect(() => getFtpZone(-0.1)).toThrow()
    expect(() => getFtpZone(Number.NaN)).toThrow()
    expect(() => getFtpZone(Number.POSITIVE_INFINITY)).toThrow()
  })

  test('buildZoneColorStops produces Design v2 stops for steady and ramp intervals', () => {
    expect(buildZoneColorStops(0.7, 0.7)).toEqual([
      { offset: 0, color: '#2B90D9' },
      { offset: 1, color: '#2B90D9' },
    ])

    const rampStops = buildZoneColorStops(0.5, 1.0)
    expect(rampStops[0]).toEqual({ offset: 0, color: '#8C98A4' })
    expect(rampStops.at(-1)).toEqual({ offset: 1, color: '#E5B217' })
    expect(rampStops.map(stop => stop.color)).toContain('#2B90D9')
    expect(rampStops.map(stop => stop.color)).toContain('#22A86B')
  })

  test('HR_ZONES exposes authoritative HR0–HR5 palette', () => {
    expect(HR_ZONES).toEqual([
      { id: 0, code: 'HR0', name: '基础', color: '#9AA5B1' },
      { id: 1, code: 'HR1', name: '恢复', color: '#629CD1' },
      { id: 2, code: 'HR2', name: '有氧', color: '#22A86B' },
      { id: 3, code: 'HR3', name: '节奏', color: '#E5B217' },
      { id: 4, code: 'HR4', name: '阈值', color: '#F06D2F' },
      { id: 5, code: 'HR5', name: '极限', color: '#E03A2D' },
    ])
  })

  test('gradeColor maps slope percentages to unified grade thresholds', () => {
    expect(gradeColor(-3)).toBe('#2B90D9')
    expect(gradeColor(0)).toBe('#2B90D9')
    expect(gradeColor(1.49)).toBe('#2B90D9')
    expect(gradeColor(1.5)).toBe('#22A86B')
    expect(gradeColor(3.99)).toBe('#22A86B')
    expect(gradeColor(4)).toBe('#E5B217')
    expect(gradeColor(6.49)).toBe('#E5B217')
    expect(gradeColor(6.5)).toBe('#F06D2F')
    expect(gradeColor(8.99)).toBe('#F06D2F')
    expect(gradeColor(9)).toBe('#DC3545')
    expect(gradeColor(14)).toBe('#DC3545')
  })
})
