import { hasContinuousLoop, hasWorldTurnaround, resolveSegmentPortalLoop } from './worldSceneRegistry'
import { wrap } from './routeModel'
import { TURNAROUND_MARGIN_METERS } from './visualMotionModel'
import { memo, useId, useMemo } from 'react'
import type { CanonicalSegmentDefinition } from '../../../shared/segmentContracts'
import type { SquadRideKind } from '../../../shared/squadContracts'

export type SquadDockPeer = {
  readonly peerId?: string
  readonly slot: number
  readonly sMeters: number
  readonly activeSegmentId: string
  readonly rideKind: SquadRideKind
  readonly isSelf: boolean
  readonly stale: boolean
  readonly color: string
}

function wrapSignedLoop(delta: number, loopLength: number): number {
  const half = loopLength / 2
  let wrapped = ((delta + half) % loopLength + loopLength) % loopLength - half
  if (wrapped < -half) wrapped += loopLength
  return wrapped
}

function filterDockPeers(peers: readonly SquadDockPeer[] | undefined, segmentId: string): SquadDockPeer[] {
  if (!peers || peers.length === 0) return []
  return peers.filter(peer => !peer.isSelf && (!peer.activeSegmentId || peer.activeSegmentId === segmentId))
}

const colors = ['#38bdf8', '#22c55e', '#eab308', '#f97316', '#ef4444', '#c026d3']
const gradeBand = (grade: number) => grade < 0 ? 0 : grade < 3 ? 1 : grade < 6 ? 2 : grade < 9 ? 3 : grade < 12 ? 4 : 5
export const segmentGradeColor = (grade: number) => colors[gradeBand(grade)]

function mapShape(segment: CanonicalSegmentDefinition, stacked: boolean) {
  const { xMeters, zMeters, yAltitudeMeters, gradePercent, stepMeters } = segment.profileGrid
  const { segmentStartMeters, segmentEndMeters, totalTrackMeters } = segment.trackBounds
  const mapWidth = stacked ? 400 : 220
  const mapScale = Math.min((mapWidth - 36) / (Math.max(...xMeters) - Math.min(...xMeters) || 1), (stacked ? 74 : 86) / (Math.max(...zMeters) - Math.min(...zMeters) || 1))
  const centerX = (Math.max(...xMeters) + Math.min(...xMeters)) / 2
  const centerZ = (Math.max(...zMeters) + Math.min(...zMeters)) / 2
  const mx = xMeters.map(x => mapWidth / 2 + (x - centerX) * mapScale)
  const mz = zMeters.map(z => 56 + (z - centerZ) * mapScale)
  const point = (i: number) => `${mx[i].toFixed(2)},${mz[i].toFixed(2)}`
  const start = segmentStartMeters / stepMeters
  const finish = segmentEndMeters / stepMeters
  const path = (a: number, b: number) => mx.slice(a, b + 1).map((_, j) => point(j + a)).join(' ')
  return { mx, mz, start, finish, totalTrackMeters, stepMeters, yAltitudeMeters,
    paths: [path(0, start), path(start, finish), path(finish, mx.length - 1)] }
}

export function elevationDisplayEnd(segment: CanonicalSegmentDefinition, riderMeters = 0) {
  const { totalTrackMeters, segmentEndMeters } = segment.trackBounds
  if (hasWorldTurnaround(segment)) return totalTrackMeters
  return Math.min(totalTrackMeters, Math.max(segmentEndMeters + 300, Math.ceil(riderMeters / 100) * 100))
}

function profileShape(segment: CanonicalSegmentDefinition, end: number, width: number) {
  const { yAltitudeMeters, gradePercent, stepMeters } = segment.profileGrid
  const last = Math.ceil(end / stepMeters)
  const values = yAltitudeMeters.slice(0, last + 1)
  values[last] = yAltitudeMeters[last - 1] +
    (end / stepMeters - last + 1) * (yAltitudeMeters[last] - yAltitudeMeters[last - 1])
  const low = Math.min(...values)
  const range = Math.max(1, Math.max(...values) - low)
  const px = (s: number) => 12 + s / end * (width - 24)
  const py = (h: number) => 88 - (h - low) / range * 68
  const fills = colors.map(() => '')
  const line = values.map((h, i) => {
    const x = px(Math.min(end, i * stepMeters)), y = py(h)
    if (i > 0) {
      const prevX = px((i - 1) * stepMeters)
      fills[gradeBand(gradePercent[i - 1])] += `M${prevX},88V${py(values[i - 1])}L${x},${y}V88Z`
    }
    return `${x.toFixed(2)},${y.toFixed(2)}`
  }).join(' ')
  return { px, py, fills, line }
}

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n))

export function localElevationWindow(s: number, total: number) {
  const start = clamp(s - 180, 0, Math.max(0, total - 800))
  return { start, end: Math.min(total, start + 800) }
}

function distances(start: number, end: number, step: number) {
  const points = [start]
  for (let s = (Math.floor(start / step) + 1) * step; s < end; s += step) points.push(s)
  if (end > start) points.push(end)
  return points
}

function routeSample(values: number[], distance: number, step: number) {
  const index = Math.floor(distance / step)
  const value = values[index]
  return value + (distance / step - index) * ((values[index + 1] ?? value) - value)
}

const signedGrade = (grade: number) => `${grade >= 0 ? '+' : ''}${grade.toFixed(1)}%`

function LocalElevation({ segment, riderMeters, grade, peers }: {
  segment: CanonicalSegmentDefinition; riderMeters: number; grade?: number | null; peers?: readonly SquadDockPeer[]
}) {
  const glow = useId()
  const { stepMeters: step, yAltitudeMeters, xMeters, zMeters, gradePercent } = segment.profileGrid
  const { totalTrackMeters: total, segmentStartMeters: startGate, segmentEndMeters: finishGate } = segment.trackBounds
  const continuous = hasContinuousLoop(segment)
  const loopLength = Math.max(1, finishGate - startGate)
  const sampleS = (d: number) => continuous ? startGate + wrap(d - startGate, loopLength) : clamp(d, 0, total)
  const s = continuous ? sampleS(riderMeters) : clamp(riderMeters, 0, total)
  const { start, end } = continuous ? { start: s - 180, end: s + 620 } : localElevationWindow(s, total)
  const altitude = (d: number) => routeSample(yAltitudeMeters, sampleS(d), step)
  const points = distances(start, end, step)
  const heights = points.map(altitude)
  const low = Math.min(...heights), high = Math.max(...heights)
  const range = Math.max(high - low, 16)
  const x = (d: number) => 16 + (d - start) / (end - start) * 388
  const y = (h: number) => 108 - (h - (high + low - range) / 2) / range * 76
  const line = points.map((d, i) => `${x(d)},${y(heights[i])}`).join(' ')
  const cx = x(s), cy = y(altitude(s))
  const turn = hasWorldTurnaround(segment) ? total - TURNAROUND_MARGIN_METERS : null
  const portal = resolveSegmentPortalLoop(segment)
  const landmarks = [
    { d: startGate, label: 'START' },
    ...segment.sectors.slice(1).map(sector => ({ d: sector.startMeters, label: `S${sector.index + 1}` })),
    { d: finishGate, label: `FINISH ${Math.round(altitude(finishGate))}m` },
    ...(turn === null ? [] : [{ d: turn, label: '↻ 掉头' }]),
    ...(portal === null ? [] : [{ d: portal.entryArchMeters, label: '时空门' }])
  ]
  const average = (a: number, b: number) => b > a ? (altitude(b) - altitude(a)) * 100 / (b - a) : null
  const ahead = average(s, continuous ? s + 200 : Math.min(s + 200, total))
  const current = grade ?? gradePercent[Math.floor(sampleS(s) / step)]
  const markers = [150, 300, 450, 600].flatMap(delta => {
    const d = s + delta
    const slope = average(continuous ? d - 50 : Math.max(0, d - 50), continuous ? d + 50 : Math.min(total, d + 50))
    return d <= end && slope !== null ? [{ d, delta, slope }] : []
  })
  const track = (d: number) => [routeSample(xMeters, sampleS(d), step), routeSample(zMeters, sampleS(d), step)]
  const mapPoints = points.map(track)
  const xs = mapPoints.map(([a]) => a), zs = mapPoints.map(([, b]) => b)
  const minX = Math.min(...xs), maxX = Math.max(...xs)
  const minZ = Math.min(...zs), maxZ = Math.max(...zs)
  const midX = (minX + maxX) / 2, midZ = (minZ + maxZ) / 2
  const scale = Math.min(188 / Math.max(45, maxX - minX), 112 / Math.max(45, maxZ - minZ))
  const coords = (d: number) => {
    const [a, b] = track(d)
    return [110 + (a - midX) * scale, 70 + (b - midZ) * scale]
  }
  const mapPath = (a: number, b: number) => distances(a, b, step).map(d => coords(d).join(',')).join(' ')
  const [rx, ry] = coords(s)
  const [ax, ay] = coords(continuous ? s - 4 : Math.max(0, s - 4))
  const [bx, by] = coords(continuous ? s + 4 : Math.min(total, s + 4))
  const heading = Math.atan2(by - ay, bx - ax) * 180 / Math.PI

  const visiblePeers = filterDockPeers(peers, segment.id)
  const inWindowPeers: Array<{ peer: SquadDockPeer; d: number }> = []
  const behindWindowPeers: SquadDockPeer[] = []
  const aheadWindowPeers: SquadDockPeer[] = []
  for (const peer of visiblePeers) {
    const peerD = continuous
      ? s + wrapSignedLoop(peer.sMeters - s, loopLength)
      : clamp(peer.sMeters, 0, total)
    if (peerD < start) behindWindowPeers.push(peer)
    else if (peerD > end) aheadWindowPeers.push(peer)
    else inWindowPeers.push({ peer, d: peerD })
  }

  return <div className="segment-elevation segment-elevation--local" data-window-meters={end - start}>
    <svg viewBox="0 0 220 140" role="img" aria-label={`骑手周围 ${end - start} m 局部平面轨迹`}>
      <polyline points={mapPath(start, s)} fill="none" stroke="#cbd5e1" opacity=".56" strokeWidth="3.5" strokeLinejoin="round" />
      {continuous ? <polyline points={mapPath(s, end)} fill="none" stroke="#38bdf8" strokeWidth="5" strokeLinejoin="round" /> : <>
        {s < finishGate && <polyline points={mapPath(s, Math.min(end, finishGate))} fill="none" stroke="#38bdf8" strokeWidth="5" strokeLinejoin="round" />}
        {end > Math.max(s, finishGate) && <polyline points={mapPath(Math.max(s, finishGate), end)} fill="none" stroke="#60a5fa" strokeWidth="5" strokeDasharray="5 4" />}
      </>}
      {landmarks.filter(({d, label}) => d >= start && d <= end && !/^S[0-9]/.test(label)).map(({ d, label }) => {
        const [a, b] = coords(d)
        return <g key={d}><circle cx={a} cy={b} r="3" fill="#fff" />
          <text x={clamp(a, 26, 194)} y={b > 70 ? Math.min(135, b + 15) : Math.max(12, b - 13)} textAnchor="middle">{label.split(' ')[0] === 'FINISH' ? 'FINISH' : label}</text></g>
      })}
      {inWindowPeers.map(({ peer, d }) => {
        const [px, py] = coords(d)
        return (
          <circle
            key={peer.peerId ?? `slot-${peer.slot}`}
            data-squad-peer="map"
            data-peer-slot={peer.slot}
            cx={px}
            cy={py}
            r="4"
            fill={peer.color}
            stroke="#0e1a23"
            strokeWidth="1.5"
            opacity={peer.stale ? '.45' : undefined}
          />
        )
      })}
      <g data-rider="map" transform={`translate(${rx} ${ry})`}>
        <circle className="segment-map-pulse" r="10" fill="none" stroke="#fde047" opacity=".7" />
        <circle r="5" fill="#fde047" stroke="#152332" strokeWidth="2" />
        <path d="M 15 0 L 8 -4 L 8 4 Z" fill="#fde047" transform={`rotate(${heading})`} />
      </g>
    </svg>
    <div className="segment-local-profile">
      <div className="segment-local-heading"><strong>前方坡度（{Math.round(start - s)}m → +{Math.round(end - s)}m）</strong>
        <span>当前 <b style={{ color: segmentGradeColor(current) }}>{signedGrade(current)}</b> · 前方 200m 均坡 <b style={{ color: ahead === null ? undefined : segmentGradeColor(ahead) }}>{ahead === null ? '—' : signedGrade(ahead)}</b></span>
      </div>
      <svg viewBox="0 0 420 136" preserveAspectRatio="none" role="img" aria-label="ClimbPro 800 m 六色局部高程剖面">
        <defs><filter id={glow}><feGaussianBlur stdDeviation="2.5" /></filter></defs>
        {points.slice(1).flatMap((d, i) => {
          const a = points[i]
          const sections = a < s && s < d ? [[a, s], [s, d]] : [[a, d]]
          const color = segmentGradeColor(gradePercent[Math.floor(sampleS(a) / step)])
          return sections.map(([from, to]) => <path key={from} d={`M${x(from)},114V${y(altitude(from))}L${x(to)},${y(altitude(to))}V114Z`}
            fill={color} opacity={to <= s ? .28 : .86} />)
        })}
        <polyline points={line} fill="none" stroke="#f8fafc" strokeWidth="2.2" strokeLinejoin="round" />
        {landmarks.filter(({d}) => d >= start && d <= end).map(({d, label}) => <g key={d}>
          <line x1={x(d)} x2={x(d)} y1="16" y2="114" stroke="#fff" strokeDasharray="4 3" opacity=".8" />
          <text x={clamp(x(d), 43, 377)} y="13" textAnchor="middle">{label}</text>
        </g>)}
        {markers.map(({d, delta, slope}) => {
          const lx = clamp(x(d), 29, 391), ly = clamp(y(altitude(d)) - 13, 31, 101)
          return <g key={delta} textAnchor="middle">
            <rect x={lx - 24} y={ly - 15} width="48" height="20" rx="6" fill="#0e1a23" fillOpacity=".88" />
            <text x={lx} y={ly} style={{fill: segmentGradeColor(slope)}}>{signedGrade(slope)}</text>
            <text x={clamp(x(d), 25, 393)} y="131">+{delta}m</text>
          </g>
        })}
        {inWindowPeers.map(({ peer, d }) => (
          <circle
            key={peer.peerId ?? `slot-${peer.slot}`}
            data-squad-peer="profile"
            data-peer-slot={peer.slot}
            cx={x(d)}
            cy={y(altitude(d))}
            r="4"
            fill={peer.color}
            stroke="#0e1a23"
            strokeWidth="1.5"
            opacity={peer.stale ? '.45' : undefined}
          />
        ))}
        {behindWindowPeers.map((peer, idx) => (
          <g
            key={peer.peerId ?? `behind-${peer.slot}`}
            data-squad-edge="left"
            data-peer-slot={peer.slot}
            opacity={peer.stale ? '.45' : undefined}
          >
            <circle cx="8" cy={34 + idx * 14} r="3.5" fill={peer.color} stroke="#0e1a23" strokeWidth="1" />
            <text x="16" y={38 + idx * 14} style={{ fill: peer.color, fontSize: '11px' }}>&lt;</text>
          </g>
        ))}
        {aheadWindowPeers.map((peer, idx) => (
          <g
            key={peer.peerId ?? `ahead-${peer.slot}`}
            data-squad-edge="right"
            data-peer-slot={peer.slot}
            opacity={peer.stale ? '.45' : undefined}
          >
            <text x="404" y={38 + idx * 14} textAnchor="end" style={{ fill: peer.color, fontSize: '11px' }}>&gt;</text>
            <circle cx="412" cy={34 + idx * 14} r="3.5" fill={peer.color} stroke="#0e1a23" strokeWidth="1" />
          </g>
        ))}
        <g data-rider="profile" stroke="#fde047">
          <line x1={cx} x2={cx} y1="22" y2="116" strokeWidth="1.6" />
          <circle cx={cx} cy={cy} r="9" fill="#fde047" opacity=".6" filter={`url(#${glow})`} />
          <circle cx={cx} cy={cy} r="7" fill="#13212a" strokeWidth="1.6" />
          <circle cx={cx} cy={cy} r="3.5" fill="#fde047" />
          <text x={clamp(cx, 19, 401)} y="131" textAnchor="middle" style={{fill: '#fde047'}}>当前</text>
        </g>
      </svg>
    </div>
  </div>
}

function FullElevation({ segment, riderMeters, expanded = false, preview = false, stacked = false, peers }:
  { segment: CanonicalSegmentDefinition; riderMeters?: number; expanded?: boolean; preview?: boolean; stacked?: boolean; peers?: readonly SquadDockPeer[] }) {
  const base = useId()
  const g = useMemo(() => mapShape(segment, stacked), [segment, stacked])
  const end = stacked ? g.totalTrackMeters : elevationDisplayEnd(segment, riderMeters)
  const profileWidth = stacked ? 400 : 600
  const profile = useMemo(() => profileShape(segment, end, profileWidth), [segment, end, profileWidth])
  const s = Math.max(0, Math.min(g.totalTrackMeters, riderMeters ?? 0))
  const interpAt = (values: number[], dist: number) => {
    const clamped = Math.max(0, Math.min(g.totalTrackMeters, dist))
    const idx = Math.min(g.mx.length - 2, Math.floor(clamped / g.stepMeters))
    const frac = clamped / g.stepMeters - idx
    return values[idx] + frac * (values[idx + 1] - values[idx])
  }
  const interp = (values: number[]) => interpAt(values, s)
  const cursor = profile.px(s)
  const turn = hasWorldTurnaround(segment) ? g.totalTrackMeters - TURNAROUND_MARGIN_METERS : null
  const visiblePeers = filterDockPeers(peers, segment.id)
  return <div className={`segment-elevation${expanded ? ' segment-elevation--expanded' : ''}${preview ? ' segment-elevation--preview' : ''}${stacked ? ' segment-elevation--stacked' : ''}`}>
    {!stacked && preview && turn !== null && <span className="segment-overview-scale">全路线 {(g.totalTrackMeters / 1000).toFixed(2)} km</span>}
    <svg viewBox={stacked ? "0 0 400 112" : "0 0 220 112"} role="img" aria-label="赛段平面轨迹">
      {g.paths.map((points, n) => <polyline key={n} points={points} fill="none" stroke={n === 1 ? '#67e8f9' : '#94a3b8'} strokeWidth={3} strokeDasharray={n === 1 ? undefined : '3 3'} />)}
      {([g.start, g.finish]).map((j, n) => <g key={j}>
        <circle cx={g.mx[j]} cy={g.mz[j]} r="3" fill={n === 0 ? '#4ade80' : '#fb7185'} />
        {stacked && <line x1={g.mx[j]} x2={clamp(g.mx[j], 22, 378)} y1={g.mz[j]} y2={n === 0 ? 96 : 17}
          stroke={n === 0 ? '#4ade80' : '#fb7185'} opacity=".65" />}
        <text x={stacked ? clamp(g.mx[j], 22, 378) : g.mx[j]} y={stacked ? (n === 0 ? 106 : 14) : Math.max(10, g.mz[j] - 6)}
          textAnchor="middle">{n === 0 ? 'START' : 'FINISH'}</text>
      </g>)}
      {turn !== null && <text x={g.mx[turn / g.stepMeters]} y={Math.max(stacked ? 23 : 10, g.mz[turn / g.stepMeters] - 5)}
        textAnchor="middle" aria-label="坡底掉头点">↻</text>}
      {visiblePeers.map(peer => (
        <circle
          key={peer.peerId ?? `slot-${peer.slot}`}
          data-squad-peer="map"
          data-peer-slot={peer.slot}
          cx={interpAt(g.mx, peer.sMeters)}
          cy={interpAt(g.mz, peer.sMeters)}
          r="4"
          fill={peer.color}
          stroke="#0e1a23"
          strokeWidth="1.5"
          opacity={peer.stale ? '.45' : undefined}
        />
      ))}
      {riderMeters !== undefined && <circle data-rider="map" cx={interp(g.mx)} cy={interp(g.mz)} r="4" fill="#f8fafc" stroke="#0284c7" strokeWidth="2" />}
    </svg>
    <svg viewBox={`0 0 ${profileWidth} 112`} role="img" aria-label="ClimbPro 六色全路线高程剖面">
      <defs>
        <clipPath id={base}><rect x="12" y="0" width={cursor - 12} height="90" /></clipPath>
        {turn !== null && <clipPath id={`${base}-climb`}><rect x={profile.px(segment.trackBounds.segmentStartMeters)}
          y="0" width={profile.px(segment.trackBounds.segmentEndMeters) - profile.px(segment.trackBounds.segmentStartMeters)} height="90" /></clipPath>}
      </defs>
      {profile.fills.map((d, n) => <path key={n} d={d} fill={colors[n]} opacity={preview || expanded ? .66 : .38} />)}
      {turn !== null && <g clipPath={`url(#${base}-climb)`}>{profile.fills.map((d, n) =>
        <path key={n} d={d} fill={colors[n]} opacity=".72" />)}</g>}
      {riderMeters !== undefined && <g clipPath={`url(#${base})`}>{profile.fills.map((d, n) => <path key={n} d={d} fill={colors[n]} />)}</g>}
      <polyline points={profile.line} fill="none" stroke="#e2e8f0" strokeWidth="1" />
      {[segment.trackBounds.segmentStartMeters, ...segment.sectors.map(sector => sector.endMeters)].map((distance, n, all) =>
        <line key={distance} x1={profile.px(distance)} x2={profile.px(distance)} y1="15" y2="90" stroke="#e2e8f0" opacity={n === 0 || n === all.length - 1 ? .85 : .5} strokeDasharray="3 3" />)}
      <text x="12" y="104">200 m 引道{turn !== null && !preview && !stacked && ` · 全路线 ${(g.totalTrackMeters / 1000).toFixed(2)} km`}</text>
      {turn !== null && <text x={profile.px(turn)} y={profile.py(g.yAltitudeMeters[turn / g.stepMeters]) - 6}
        textAnchor="end" aria-label="坡底掉头点">↻</text>}
      <text x={profileWidth - 12} y="104" textAnchor="end">{turn !== null ? '真实下坡 · 坡底掉头' : g.totalTrackMeters > segment.trackBounds.segmentEndMeters + 300 ? '翻顶虚拟赛道冷身' : '300 m 冷身'}</text>
      {stacked && <g className="segment-profile-badge">
        <rect x="296" y="4" width="96" height="15" rx="4" fill="#0d1e27" />
        <text x="386" y="15" textAnchor="end">全路线 {(end / 1000).toFixed(2)} km</text>
      </g>}
      {visiblePeers.map(peer => {
        const peerS = clamp(peer.sMeters, 0, end)
        return (
          <circle
            key={peer.peerId ?? `slot-${peer.slot}`}
            data-squad-peer="profile"
            data-peer-slot={peer.slot}
            cx={profile.px(peerS)}
            cy={profile.py(interpAt(g.yAltitudeMeters, peerS))}
            r="4"
            fill={peer.color}
            stroke="#0e1a23"
            strokeWidth="1.5"
            opacity={peer.stale ? '.45' : undefined}
          />
        )
      })}
      {riderMeters !== undefined && <g data-rider="profile">
        <line x1={cursor} x2={cursor} y1="10" y2="90" stroke="#fff" />
        <circle cx={cursor} cy={profile.py(interp(g.yAltitudeMeters))} r="4" fill="#fff" stroke="#0284c7" />
      </g>}
    </svg>
  </div>
}

export const SegmentElevationDock = memo(function SegmentElevationDock(props: {
  segment: CanonicalSegmentDefinition; riderMeters?: number; expanded?: boolean; preview?: boolean; stacked?: boolean; grade?: number | null; peers?: readonly SquadDockPeer[]
}) {
  return props.preview || props.expanded || props.stacked
    ? <FullElevation {...props} />
    : <LocalElevation segment={props.segment} riderMeters={props.riderMeters ?? 0} grade={props.grade} peers={props.peers} />
})
