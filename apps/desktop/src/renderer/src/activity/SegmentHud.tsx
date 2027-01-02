import type { CurrentLapSnapshot } from '../../../shared/contracts'
import { useState } from 'react'
import type { SegmentSessionSnapshot } from '../../../shared/segmentContracts'

export function segmentClock(seconds: number, decimal = false) {
  const ticks = Math.floor(Math.max(0, seconds) * 10)
  const whole = Math.floor(ticks / 10)
  return `${String(Math.floor(whole / 60)).padStart(2, '0')}:${String(whole % 60).padStart(2, '0')}${decimal ? '.' + ticks % 10 : ''}`
}

export const segmentPower = (watts: number | null) => watts === null ? '— W' : `${Math.round(watts)} W`

export const segmentHeart = (bpm?: number | null) => bpm == null ? '— bpm' : `${Math.round(bpm)} bpm`

export const segmentCadence = (rpm?: number | null) => rpm == null ? '— rpm' : `${Math.round(rpm)} rpm`

export function SegmentHeader({ name, live, currentLap, elapsed, blocked, enter }:
  { name: string; live?: SegmentSessionSnapshot | null; currentLap?: CurrentLapSnapshot | null;
    elapsed: number; blocked: boolean; enter(): void }) {
  const lastEffort = live?.completed_efforts?.at(-1)
  const last = lastEffort?.locked_finish
  const finish = live?.locked_finish
  const climbing = live?.phase === 'in_segment'
  const distance = currentLap?.distance_meters ?? 0
  const speed = currentLap?.avg_speed_kmh
  const ascentMeters = Math.round(currentLap?.ascent_meters ?? 0)
  const cleanLabel = (clean: boolean, label: string) =>
    <span className="segment-status" data-clean={clean}>{clean ? label : '非纯净'}</span>
  let status, recap
  let progress = 0
  if (live) switch (live.phase) {
    case 'warmup':
      status = <>赛前热身 · 0% 平路 <button type="button" className="segment-enter" disabled={blocked} onClick={enter}>进入赛段引道 (200m)</button></>
      break
    case 'lead_in': {
      const start = live.turnaround_count > 0 ? 140 : live.segment_start_meters
      progress = 1 - (live.distance_to_start_meters ?? start) / start
      status = <>距起点门 {Math.ceil(live.distance_to_start_meters ?? 0)} m{last && ` · 上趟 ${segmentClock(last.timer_seconds, true)}`}</>
      break
    }
    case 'in_segment':
      progress = live.segment_distance_covered_meters / (live.segment_end_meters - live.segment_start_meters)
      status = <>距终点 {Math.ceil(live.segment_distance_remaining_meters)} m {cleanLabel(live.clean_effort, '纯净挑战')}</>
      break
    case 'descent':
      progress = 1 - (live.distance_to_turnaround_meters ?? 0) / ((live.turnaround_meters ?? live.total_track_meters) - live.segment_end_meters)
      status = <>距坡底掉头 {Math.ceil(live.distance_to_turnaround_meters ?? 0)} m</>
      if (last && lastEffort) recap = <><strong>FINISH · 第 {lastEffort.effort_index} 趟锁定 {segmentClock(last.timer_seconds, true)}</strong>
        <small>均功 {segmentPower(last.avg_power_watts)} · <span className="segment-heart">{segmentHeart(last.avg_heart_rate_bpm)}</span> · {segmentCadence(last.avg_cadence_rpm)}{Number.isFinite(last.total_ascent_meters) ? ` · 累计爬升 +${Math.round(last.total_ascent_meters)} m` : ''}</small></>
      break
    case 'turnaround':
      progress = live.turnaround_progress ?? 0
      status = <>↻ 坡底路口减速掉头中 · 即将进入 {live.next_segment_name}</>
      break
    case 'cooldown':
      progress = 1
      if (finish) status = <>FINISH · 成绩已锁定 {segmentClock(finish.timer_seconds, true)} {cleanLabel(finish.clean_effort, '纯净完赛')}</>
      break
  }
  const stats = [
    [climbing ? '赛段用时' : '本圈用时', segmentClock(climbing ? live.segment_timer_seconds : currentLap?.timer_seconds ?? elapsed, true)],
    ['本圈距离', distance >= 1000 ? `${(distance / 1000).toFixed(2)} km` : `${Math.round(distance)} m`],
    ['本圈均功', segmentPower((climbing ? live.segment_avg_power_watts : null) ?? currentLap?.avg_power_watts ?? null)],
    ['本圈均心率', <span className="segment-heart">{segmentHeart((climbing ? live.segment_avg_heart_rate_bpm : null) ?? currentLap?.avg_heart_rate_bpm)}</span>],
    [climbing ? `均速 ${speed?.toFixed(1) ?? '—'} km/h` : '累计爬升',
      `+${ascentMeters} m`]
  ] as const
  return <header className={`activity-header activity-glass segment-capsule segment-capsule--unified${recap || (finish && live?.phase === 'cooldown') ? ' segment-capsule--finish' : ''}`}>
    <div className="segment-cycle-top">
      <span className="segment-lap-badge">LAP {currentLap?.lap_index ?? 1}</span>
      <h1 title={live?.segment_name ?? name}>{live?.segment_name ?? name}</h1>
      {live?.loop_enabled && (lastEffort || live.active_effort_number > 1) && <span className="segment-effort-badge">第 {live.active_effort_number} 趟</span>}
      <div className="segment-cycle-recap">{recap}</div>
      <div className="segment-cycle-status">{status ?? '等待赛段状态'}</div>
    </div>
    <div className="segment-cycle-progress" aria-hidden="true">
      <i style={{ transform: `scaleX(${Math.max(0, Math.min(1, progress || 0)).toFixed(4)})`, transformOrigin: 'left center' }} />
    </div>
    <dl className="segment-cycle-stats">{stats.map(([label, value]) =>
      <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
  </header>
}

export function SectorRail({ live }: { live?: SegmentSessionSnapshot | null }) {
  const [open, setOpen] = useState(true)
  if (!live) return null
  return <aside className="segment-rail activity-glass" aria-label="赛段分段">
    <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
      {open ? '⌄' : '›'} 分段队列 · {live.sectors.filter(sector => sector.status === 'completed').length}/{live.sectors.length}
    </button>
    {open && <ol>{live.sectors.map(sector => <li key={sector.id} data-status={sector.status}>
      <strong>S{sector.index + 1} {sector.name}</strong>
      <small>{sector.distance_meters} m · {sector.avg_grade_percent.toFixed(1)}% · {{ completed: '已完成', active: '进行中', upcoming: '待进入' }[sector.status]}</small>
      {sector.status !== 'upcoming' && (
        <small className="segment-sector-metrics">
          {sector.timer_seconds == null ? '—' : segmentClock(sector.timer_seconds, true)} · {segmentPower(sector.avg_power_watts)} · <span className="segment-heart">{segmentHeart(sector.avg_heart_rate_bpm)}</span> · {segmentCadence(sector.avg_cadence_rpm)}
        </small>
      )}
    </li>)}</ol>}
  </aside>
}
