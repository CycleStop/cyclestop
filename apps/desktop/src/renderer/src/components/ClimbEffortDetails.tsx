import type { SegmentCompletedEffort } from '../../../shared/segmentContracts'
import { segmentClock, segmentHeart, segmentPower } from '../activity/SegmentHud'

export function fastestClimb(efforts: readonly SegmentCompletedEffort[]) {
  return efforts.reduce<SegmentCompletedEffort | undefined>((best, effort) =>
    !best || effort.lockedFinish.timer_seconds < best.lockedFinish.timer_seconds ? effort : best, undefined)
}

export function ClimbEffortDetails({ efforts }: { efforts?: readonly SegmentCompletedEffort[] }) {
  if (!efforts?.length) return null
  return <section className="climb-efforts" aria-label="爬坡趟次明细">
    <h2>爬坡趟次明细</h2>
    <div className="climb-efforts__scroll" role="region" aria-label="爬坡成绩表" tabIndex={0}>
      <table>
        <thead><tr>{['趟次', '净用时', '均功', '均心率', '最大功率', 'VAM', '均速', '纯净'].map(label =>
          <th key={label} scope="col">{label}</th>)}</tr></thead>
        <tbody>{efforts.map(({ effortIndex, segmentName, lockedFinish: finish }) => <tr key={effortIndex}>
          <th scope="row">第 {effortIndex} 趟 · {segmentName}</th>
          <td>{segmentClock(finish.timer_seconds, true)}</td>
          <td>{segmentPower(finish.avg_power_watts)}</td>
          <td className="segment-heart">{finish.avg_heart_rate_bpm == null ? '—' : `${segmentHeart(finish.avg_heart_rate_bpm)} bpm`}</td>
          <td>{segmentPower(finish.max_power_watts)}</td>
          <td>{Math.round(finish.vam_m_per_h)} m/h</td>
          <td>{finish.avg_speed_kmh.toFixed(1)} km/h</td>
          <td>{finish.clean_effort ? '纯净' : '非纯净'}</td>
        </tr>)}</tbody>
      </table>
    </div>
  </section>
}
