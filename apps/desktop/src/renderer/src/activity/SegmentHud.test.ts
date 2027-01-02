import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import type { SegmentSessionSnapshot } from '../../../shared/segmentContracts'
import { ClimbEffortDetails } from '../components/ClimbEffortDetails'
import { SegmentHeader, SectorRail } from './SegmentHud'

const finish = {
  timer_seconds: 242.5,
  avg_power_watts: 214,
  avg_heart_rate_bpm: 164,
  avg_cadence_rpm: 88,
  max_power_watts: 421,
  vam_m_per_h: 935,
  total_ascent_meters: 176,
  avg_speed_kmh: 18.7,
  clean_effort: true
}
const first = { effort_index: 1, segment_id: 'csp-synth-short-climb', segment_name: '龙井北坡', locked_finish: finish }

test('descent highlights the locked previous result with zero VAM, turnaround shows the next direction, and lead-in keeps the recap', () => {
  const render = (phase: SegmentSessionSnapshot['phase']) => renderToStaticMarkup(createElement(SegmentHeader, {
    name: '龙井', elapsed: 250, blocked: false, enter() {},
    live: { phase, loop_enabled: true, active_effort_number: 2, completed_efforts: [first],
      distance_to_turnaround_meters: 411.3, distance_to_start_meters: 70, next_segment_name: '龙井南坡'
    } as SegmentSessionSnapshot
  }))
  const descentHtml = render('descent')
  for (const text of [
    'segment-capsule--finish', '第 2 趟', '第 1 趟锁定 04:02.5',
    '均功 214 W', '164 bpm', '88 rpm', '累计爬升 +176 m', '距坡底掉头 412 m'
  ]) expect(descentHtml).toContain(text)
  expect(descentHtml).not.toMatch(/\bVAM\b/i)
  for (const text of ['↻ 坡底路口减速掉头中', '即将进入 龙井南坡']) expect(render('turnaround')).toContain(text)
  expect(render('lead_in')).toContain('上趟 04:02.5')
})

test('the shared result and history table renders both climbed directions without VAM terminology', () => {
  const lockedFinish = { ...finish, elapsed_seconds: 250, avg_cadence_rpm: 86,
    total_ascent_meters: 119, trainer_difficulty_percent: 100, min_trainer_difficulty_percent: 100 }
  const html = renderToStaticMarkup(createElement(ClimbEffortDetails, { efforts: [
    { effortIndex: 1, segmentId: 'csp-synth-short-climb', segmentName: '龙井北坡', lockedFinish, sectors: [] },
    { effortIndex: 2, segmentId: 'csp-synth-short-climb', segmentName: '龙井南坡', lockedFinish: { ...lockedFinish, clean_effort: false }, sectors: [] }
  ] }))
  expect(html.indexOf('第 1 趟 · 龙井北坡')).toBeLessThan(html.indexOf('第 2 趟 · 龙井南坡'))
  for (const text of ['爬坡趟次明细', '均心率', '164 bpm', '04:02.5', '214 W', '421 W', '爬升率', '935 m/h', '18.7 km/h', '>纯净<', '>非纯净<']) expect(html).toContain(text)
  expect(html).not.toMatch(/\bVAM\b/i)
})

test('completed and active sectors unify power, heart rate, and cadence with zero VAM', () => {
  const sectors = ['completed', 'active', 'upcoming'].map((status, index) => ({
    status, index, id: String(index), avg_grade_percent: 5, timer_seconds: 62.5,
    avg_power_watts: 246, avg_heart_rate_bpm: 161 + index, avg_cadence_rpm: 88 + index, vam_m_per_h: 842
  }))
  const html = renderToStaticMarkup(createElement(SectorRail, { live: { sectors } as SegmentSessionSnapshot }))
  expect(html).toContain('246 W')
  expect(html).toContain('class="segment-heart">161 bpm')
  expect(html).toContain('88 rpm')
  expect(html).toContain('class="segment-heart">162 bpm')
  expect(html).toContain('89 rpm')
  expect(html).not.toContain('163 bpm')
  expect(html).not.toMatch(/\bVAM\b/i)
})
