import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { RiderAppearancePreference } from '../../shared/contracts'
import type { CatalogSegment, SegmentSessionSnapshot } from '../../shared/segmentContracts'
import {
  getSceneChoiceSpec,
  getWorldAtmosphereSpec,
  resolveSceneChoiceWireParams,
  resolveWorldAtmospherePreset,
  type SceneAtmospherePreferences,
  type SceneChoiceId,
  type WorldAtmosphereSpec
} from '../../shared/sceneWeather'
import { useSceneAtmospherePreferences } from './atmospherePreferences'
import { AtmosphereIcon, SceneAtmospherePicker } from './components/workbench/SceneAtmospherePicker'
import { createIdleSquadViewSnapshot } from '../../shared/squadContracts'
import type { Snapshot } from './api'
import { cameraModes } from './activity/cameraModes'
import { DualRingGauge } from './activity/DualRingGauge'
import { SegmentElevationDock } from './activity/SegmentElevationDock'
import { SectorRail, SegmentHeader } from './activity/SegmentHud'
import { ThreeSceneLayer, type CameraMode, type QualityPreset, type SceneStats } from './activity/ThreeSceneLayer'
import { cyclekitRoute, fromCanonicalSegment, wrap, type SceneRoute } from './activity/routeModel'
import { createSquadPeerStore, type LocalPacerPeerInput, type SquadPeerStore } from './activity/squadPeerStore'
import { createActivityTelemetryStore } from './activity/telemetryStore'
import { TURNAROUND_EXIT_KMH, TURNAROUND_MARGIN_METERS, TURNAROUND_SECONDS } from './activity/visualMotionModel'
import {
  getWorldWalkthroughLandmarks,
  hasContinuousLoop,
  resolveSegmentPortalLoop,
  type WalkthroughLandmark
} from './activity/worldSceneRegistry'
import { findPairedSegment } from './sessionLifecycle'
import './SceneDebugWalkthrough.css'

const speeds = [
  [0, '定格 (0×)'],
  [15, '慢速 (15 km/h)'],
  [25, '常规 (25 km/h)'],
  [60, '快速 (60 km/h)'],
  [150, '极速 (150 km/h)'],
  [600, '超速 (600 km/h)']
] as const

const cameraLabels: Record<CameraMode, string> = {
  auto: '自动跟拍',
  chase: '追尾 (chase)',
  cockpit: '第一视角 (cockpit)',
  scenic: '全景 (scenic)'
}

const qualities = [
  ['low', '低 (low)'],
  ['standard', '标准 (standard)'],
  ['high', '高 (high)']
] as const

export type PelotonPreviewMode = 'solo' | 'pacer' | 'peloton6'
const pelotonModes: readonly [PelotonPreviewMode, string][] = [
  ['solo', '独骑'],
  ['pacer', '兔子并排 (2人)'],
  ['peloton6', '6人小队矩阵']
]

const phaseLabels = {
  warmup: '热身平路',
  lead_in: '200m 引道',
  in_segment: '赛段计时段',
  descent: '下坡恢复',
  turnaround: '路口掉头',
  cooldown: '赛后冷身段'
} as const

const disconnected = {
  id: null,
  label: null,
  connection: 'disconnected' as const,
  operation: null,
  connection_generation: 0
}

const devices: Snapshot['devices'] = {
  trainer_connection: 'disconnected',
  hr_connection: 'disconnected',
  trainer: disconnected,
  heart_rate: disconnected,
  scan: { generation: 0, status: 'idle', started_at: null, deadline: null, devices: [] },
  control_acquired: false,
  control_uncertain: false,
  recovery_required: false,
  capabilities: {},
  applied_control: {
    mode: null,
    target_watts: null,
    parameters: {},
    status: 'idle',
    applied_at: null,
    previous_confirmed: { mode: null, target_watts: null, parameters: {}, confirmed_at: null }
  }
}

export function syncPreviewPeerStore(
  peerStore: SquadPeerStore,
  mode: PelotonPreviewMode,
  segmentId: string,
  sMeters: number,
  speedKmh: number,
  pedaling: boolean,
  seq: number,
  options?: { snapReset?: boolean }
): void {
  if (mode === 'solo') {
    if (peerStore.readPeers().length > 0 || peerStore.readSquadView().roomCode !== null) {
      peerStore.clear()
    }
    return
  }
  const now = Date.now()
  const speedMps = speedKmh / 3.6
  const cadence = pedaling ? 90 : 0
  const pacer: LocalPacerPeerInput = {
    peerId: 'debug-pacer-1',
    displayName: '3.2 W/kg 兔子',
    targetWkg: 3.2,
    slot: mode === 'pacer' ? 1 : 5,
    activeSegmentId: segmentId,
    sMeters: sMeters + 2.8,
    speedMps,
    powerWatts: pedaling ? 224 : 0,
    wkg: 3.2,
    cadenceRpm: cadence,
    isCoasting: !pedaling,
    phase: 'in_segment',
    activityState: 'running',
    segmentElapsedSec: 0,
    completed: false,
    finalSegmentSec: null,
    seq,
    lastStateAtMs: now
  }
  if (mode === 'pacer') {
    if (options?.snapReset || peerStore.readSquadView().roomCode !== null) {
      peerStore.clear()
    }
    peerStore.setLocalPacers([pacer])
    return
  }
  if (options?.snapReset) {
    peerStore.clear()
  }
  const members = [
    { userId: 'debug-self', displayName: '房主', slot: 0, deltaS: 0, wkg: 3.4, power: 246 },
    { userId: 'debug-xiaoyu', displayName: '小鱼', slot: 1, deltaS: 4.2, wkg: 2.8, power: 168 },
    { userId: 'debug-akai', displayName: '阿凯', slot: 2, deltaS: 1.4, wkg: 3.5, power: 294 },
    { userId: 'debug-qinglan', displayName: '青岚', slot: 3, deltaS: 7.4, wkg: 3.0, power: 174 },
    { userId: 'debug-zhuifeng', displayName: '追风', slot: 4, deltaS: 10.6, wkg: 3.6, power: 210 }
  ].map(m => ({
    userId: m.userId,
    displayName: m.displayName,
    slot: m.slot,
    online: true,
    stale: false,
    ready: true,
    trainerReady: true,
    rideKind: 'segment_sim' as const,
    activeSegmentId: segmentId,
    sMeters: sMeters + m.deltaS,
    speedMps,
    powerWatts: pedaling ? m.power : 0,
    wkg: m.wkg,
    cadenceRpm: cadence,
    isCoasting: !pedaling,
    phase: 'in_segment' as const,
    activityState: 'running' as const,
    segmentElapsedSec: 0,
    completed: false,
    finalSegmentSec: null,
    cleanEffort: true,
    seq,
    lastStateAtMs: now
  }))
  peerStore.applySquadState({
    ...createIdleSquadViewSnapshot(),
    roomCode: 'DEBUG6',
    connectionState: 'connected',
    selfUserId: 'debug-self',
    selfSlot: 0,
    hostUserId: 'debug-self',
    roomPhase: 'riding',
    goAtServerMs: null,
    pacers: [],
    members,
    lastServerTsMs: now,
    clockOffsetMs: 0,
    errorCode: null,
    errorMessage: null
  })
  peerStore.setLocalPacers([pacer])
}

export function sceneDebugLandmarks(segment: CatalogSegment | null, route: SceneRoute): WalkthroughLandmark[] {
  if (!segment) {
    return [0, 0.25, 0.5, 0.75].map((fraction, i) => ({
      s: Math.round(route.totalLengthMeters * fraction),
      label: ['环线起点', '高山远景', '林区入口', '湖岸回程'][i]
    }))
  }
  return getWorldWalkthroughLandmarks(segment)
}

function segmentProjection(segment: CatalogSegment, s: number): SegmentSessionSnapshot {
  const { segmentStartMeters: start, segmentEndMeters: end, totalTrackMeters: total } = segment.trackBounds
  const phase = s < 0 ? 'warmup' : s < start ? 'lead_in' : s < end ? 'in_segment' : 'cooldown'
  const covered = Math.min(end - start, Math.max(0, s - start))
  const currentSector = segment.sectors.find(sector => s >= sector.startMeters && s < sector.endMeters)
  const timer = covered / 5
  const finish =
    covered === end - start
      ? {
          timer_seconds: timer,
          elapsed_seconds: timer,
          avg_power_watts: 232,
          max_power_watts: 276,
          avg_heart_rate_bpm: 164,
          avg_cadence_rpm: 88,
          avg_speed_kmh: 18,
          vam_m_per_h: 842,
          clean_effort: true,
          total_ascent_meters: segment.metrics.totalAscentMeters,
          trainer_difficulty_percent: 100,
          min_trainer_difficulty_percent: 100
        }
      : null
  return {
    segment_id: segment.id,
    segment_name: segment.name,
    phase,
    warmup_enabled: true,
    trainer_difficulty_percent: 100,
    min_trainer_difficulty_percent: 100,
    route_s_meters: s,
    segment_start_meters: start,
    segment_end_meters: end,
    total_track_meters: total,
    distance_to_start_meters: phase === 'lead_in' ? start - s : null,
    segment_distance_covered_meters: covered,
    segment_distance_remaining_meters: end - start - covered,
    segment_timer_seconds: timer,
    segment_elapsed_seconds: timer,
    vam_rolling_10s_m_per_h: 842,
    clean_effort: true,
    segment_avg_power_watts: 232,
    segment_avg_heart_rate_bpm: 164,
    current_sector_index: currentSector?.index ?? null,
    locked_finish: finish,
    loop_enabled: false,
    next_segment_id: null,
    next_segment_name: null,
    turnaround_meters: null,
    distance_to_turnaround_meters: null,
    turnaround_progress: null,
    turnaround_count: 0,
    active_effort_number: 1,
    completed_efforts: [],
    sectors: segment.sectors.map(sector => ({
      id: sector.id,
      name: sector.name,
      index: sector.index,
      start_meters: sector.startMeters,
      end_meters: sector.endMeters,
      distance_meters: sector.distanceMeters,
      avg_grade_percent: sector.avgGradePercent,
      status: s >= sector.endMeters ? 'completed' : s >= sector.startMeters ? 'active' : 'upcoming',
      timer_seconds: s >= sector.startMeters ? Math.min(s, sector.endMeters) - sector.startMeters : null,
      elapsed_seconds: s >= sector.startMeters ? Math.min(s, sector.endMeters) - sector.startMeters : null,
      avg_power_watts: s >= sector.startMeters ? 236 : null,
      avg_heart_rate_bpm: s >= sector.startMeters ? 162 : null,
      avg_speed_kmh: s >= sector.startMeters ? 18.4 : null,
      vam_m_per_h: s >= sector.startMeters ? 840 : null
    }))
  }
}

export function createSceneDebugController(initialSegment: CatalogSegment | null) {
  let segment = initialSegment
  let pair: CatalogSegment | null = null
  let route: SceneRoute = segment ? fromCanonicalSegment(segment) : cyclekitRoute
  let pairedRoute: SceneRoute | null = null
  const store = createActivityTelemetryStore()
  const continuousLoop = Boolean(segment && hasContinuousLoop(segment))
  const portalLoop = segment ? resolveSegmentPortalLoop(segment) : null
  const loopStart = segment ? segment.trackBounds.segmentStartMeters : 0
  const loopEnd = segment ? segment.trackBounds.segmentEndMeters : route.totalLengthMeters
  const loopLength = Math.max(1, loopEnd - loopStart)
  const min = continuousLoop ? loopStart : segment ? 0 : 0
  const max = continuousLoop ? loopEnd : route.totalLengthMeters
  let s = segment ? Math.min(max, Math.max(min, segment.trackBounds.segmentStartMeters - 120)) : 0
  let distanceMeters = Math.max(0, s - min)
  let seek = 0
  let sequence = 0
  let turns = 0
  let turning: number | null = null
  let entrySpeed = 25
  let portalExitPreviewActive = false
  const priorEfforts: SegmentSessionSnapshot['completed_efforts'] = []
  const metric = (value: number) => ({
    value,
    source: 'scene_debug',
    received_at: new Date().toISOString(),
    received_age_seconds: 0,
    current: true
  })

  function publish(speed: number, pedaling: boolean): Snapshot {
    const geometry = route.sample(s)
    const altitude = geometry.position[1] + (segment ? segment.geoAnchor.originAltitudeMeters - 18 : 0)
    const baseSegment = segment ? segmentProjection(segment, s) : null
    const turnS = route.totalLengthMeters - TURNAROUND_MARGIN_METERS
    const segSession: SegmentSessionSnapshot | null = baseSegment
      ? {
          ...baseSegment,
          phase:
            turning !== null
              ? 'turnaround'
              : pair && baseSegment.phase === 'cooldown'
                ? 'descent'
                : baseSegment.phase,
          loop_enabled: Boolean(pair || continuousLoop || portalLoop),
          next_segment_id: pair?.id ?? null,
          next_segment_name: pair?.name ?? null,
          turnaround_meters: pair ? turnS : null,
          distance_to_turnaround_meters: pair ? Math.max(0, turnS - s) : null,
          turnaround_progress: turning !== null ? Math.min(1, turning / TURNAROUND_SECONDS) : null,
          turnaround_count: turns,
          active_effort_number: turns + 1,
          completed_efforts: [...priorEfforts]
        }
      : null

    const motionState = speed === 0 ? 'stopped' : pedaling ? 'pedaling' : 'coasting'
    const lapStart =
      segSession?.phase === 'in_segment'
        ? segSession.segment_start_meters
        : segSession && ['descent', 'turnaround', 'cooldown'].includes(segSession.phase)
          ? segSession.segment_end_meters
          : segSession?.phase === 'warmup'
            ? min
            : 0
    const lapDistance = Math.max(0, s - lapStart)
    const lapIndex = segSession
      ? { warmup: 1, lead_in: 1, in_segment: 2, descent: 3, turnaround: 4, cooldown: 3 }[segSession.phase] + turns * 3
      : 1
    const showPedal = pedaling && speed > 0
    const snapshot: Snapshot = {
      runtime: {
        sequence: ++sequence,
        ready: false
      },
      devices,
      diagnostics: {
        session_id: `scene-debug-${seek}`,
        anomaly_count: 0,
        report_ready: false
      },
      in_flight_command: null,
      last_command: null,
      last_release: null,
      last_error: null,
      last_end: null,
      telemetry: {
        power: metric(showPedal ? 245 : 0),
        cadence: metric(showPedal ? 90 : 0),
        heart_rate: metric(148),
        speed: metric(speed)
      },
      activity: {
        state: 'running',
        diagnostic: true,
        session_kind: segment ? 'segment_sim' : 'workout',
        workout_id: segment?.id ?? 'scene-debug-loop',
        elapsed_seconds: distanceMeters / Math.max(1, 25 / 3.6),
        timeline_seconds: distanceMeters / Math.max(1, 25 / 3.6),
        duration_seconds: 0,
        remaining_seconds: 0,
        global_mode: segment ? 'sim' : 'free_ride',
        intensity_percent: 100,
        resolved_intent_mode: segment ? 'sim' : 'free_ride',
        resolved_intent_target_watts: null,
        intent_source: 'scene-debug',
        step: {
          index: -1,
          id: 'scene-debug',
          elapsed_seconds: 0,
          remaining_seconds: 0,
          duration_seconds: 0,
          raw_target_watts: null,
          raw_target_ratio: null,
          target_shape: 'none',
          ramp_progress: null
        },
        setup: null,
        ...(segment
          ? {
              segment_setup: {
                segment_id: segment.id,
                baseline_ftp_watts: 220,
                rider_weight_kg: 70,
                trainer_difficulty_percent: 100,
                warmup_enabled: true,
                global_control_mode: 'sim' as const
              }
            }
          : {})
      },
      current_lap: segSession
        ? {
            lap_index: lapIndex,
            label: phaseLabels[segSession.phase],
            phase: segSession.phase,
            distance_meters: lapDistance,
            timer_seconds: lapDistance / (segSession.phase === 'descent' ? 11 : 5),
            ascent_meters: 0,
            avg_power_watts: segSession.phase === 'descent' ? 87 : 232,
            avg_heart_rate_bpm: segSession.phase === 'descent' ? 147 : 164,
            avg_cadence_rpm: 88,
            avg_speed_kmh: segSession.phase === 'descent' ? 39.6 : 18
          }
        : null,
      segment_session: segSession,
      result: { state: 'none' },
      fit_recording: null,
      virtual_kinematics: {
        enabled: true,
        route_id: route.routeId,
        speed_kmh: speed,
        speed_mps: speed / 3.6,
        motion_state: motionState,
        distance_meters: distanceMeters,
        route_s_meters: s,
        altitude_meters: altitude,
        grade_ratio: geometry.visualGrade,
        grade_percent: geometry.visualGrade * 100,
        total_ascent_meters: 0,
        total_descent_meters: 0
      }
    }
    store.push(snapshot)
    return snapshot
  }

  function update(position: number, speed: number, pedaling: boolean, options?: { portalExitPreview?: boolean }) {
    seek++
    turning = null
    if (continuousLoop) {
      s = position === loopEnd ? loopEnd : loopStart + wrap(position - loopStart, loopLength)
    } else if (portalLoop && position >= portalLoop.warpFromMeters) {
      const portalSpan = Math.max(1, portalLoop.warpFromMeters - portalLoop.warpToMeters)
      s = portalLoop.warpToMeters + ((position - portalLoop.warpFromMeters) % portalSpan)
      portalExitPreviewActive = true
    } else {
      s = Math.min(max, Math.max(min, position))
      if (portalLoop) {
        if (options?.portalExitPreview) {
          portalExitPreviewActive = true
        } else if (s <= 10 || s >= 950) {
          portalExitPreviewActive = false
        }
      }
    }
    distanceMeters = Math.max(0, s - min)
    return publish(speed, pedaling)
  }

  function cruise(seconds: number, speed: number, pedaling: boolean) {
    if (continuousLoop && segment) {
      const ds = (speed / 3.6) * seconds
      distanceMeters += ds
      const nextS = s + ds
      if (nextS >= loopEnd) {
        const laps = Math.floor((nextS - loopStart) / loopLength)
        const completed = segmentProjection(segment, loopEnd)
        for (let lap = 0; lap < laps; lap++) {
          if (completed.locked_finish) {
            priorEfforts.push({
              effort_index: turns + 1,
              segment_id: segment.id,
              segment_name: segment.name,
              locked_finish: completed.locked_finish,
              sectors: completed.sectors
            })
          }
          turns++
        }
      }
      s = loopStart + wrap(nextS - loopStart, loopLength)
      return publish(speed, pedaling)
    }
    if (portalLoop && segment && !pair) {
      const ds = (speed / 3.6) * seconds
      distanceMeters += ds
      const nextS = s + ds
      if (nextS >= portalLoop.warpFromMeters) {
        const portalSpan = Math.max(1, portalLoop.warpFromMeters - portalLoop.warpToMeters)
        const wraps = Math.floor((nextS - portalLoop.warpFromMeters) / portalSpan) + 1
        const completed = segmentProjection(segment, segment.trackBounds.segmentEndMeters)
        for (let lap = 0; lap < wraps; lap++) {
          if (completed.locked_finish) {
            priorEfforts.push({
              effort_index: turns + 1,
              segment_id: segment.id,
              segment_name: segment.name,
              locked_finish: completed.locked_finish,
              sectors: completed.sectors
            })
          }
          turns++
        }
        s = portalLoop.warpToMeters + ((nextS - portalLoop.warpFromMeters) % portalSpan)
      } else {
        s = nextS
      }
      return publish(speed, pedaling)
    }
    const turnS = route.totalLengthMeters - TURNAROUND_MARGIN_METERS
    if (segment && pair && pairedRoute && (turning !== null || s + (speed / 3.6) * seconds >= turnS)) {
      if (turning === null) {
        distanceMeters += Math.max(0, turnS - s)
        s = turnS
        turning = 0
        entrySpeed = speed
        return publish(speed, false)
      }
      const previous = turning
      turning = Math.min(TURNAROUND_SECONDS, turning + seconds)
      const kmh = (at: number) => {
        const p = at / TURNAROUND_SECONDS
        return entrySpeed + (TURNAROUND_EXIT_KMH - entrySpeed) * p * p * (3 - 2 * p)
      }
      const slowed = kmh(turning)
      distanceMeters += ((kmh(previous) + slowed) / 7.2) * (turning - previous)
      if (turning < TURNAROUND_SECONDS) return publish(slowed, false)
      const completed = segmentProjection(segment, turnS)
      if (completed.locked_finish) {
        priorEfforts.push({
          effort_index: turns + 1,
          segment_id: segment.id,
          segment_name: segment.name,
          locked_finish: completed.locked_finish,
          sectors: completed.sectors
        })
      }
      ;[segment, pair] = [pair, segment]
      ;[route, pairedRoute] = [pairedRoute, route]
      s = TURNAROUND_MARGIN_METERS
      turning = null
      turns++
      return publish(TURNAROUND_EXIT_KMH, pedaling)
    }
    if (segment && pair) {
      const prior = store.readLatest()?.snapshot.virtual_kinematics?.speed_kmh ?? speed
      const accelerating = prior > 0 && turns > 0
      const next = accelerating ? speed + (prior - speed) * Math.exp(-seconds / 0.8) : speed
      s = Math.min(s + (next / 3.6) * seconds, max)
      distanceMeters += (next / 3.6) * seconds
      return publish(next, pedaling)
    }
    distanceMeters += (speed / 3.6) * seconds
    if (segment) distanceMeters = Math.min(max - min, distanceMeters)
    s = segment ? distanceMeters + min : distanceMeters % max
    return publish(segment && s >= max ? 0 : speed, pedaling)
  }

  update(s, 25, true)

  return {
    store,
    min,
    max,
    continuousLoop,
    portalLoop,
    get portalExitPreviewActive() {
      return portalExitPreviewActive
    },
    update,
    cruise,
    setCruiseSpeed(speed: number, pedaling: boolean) {
      const previousSpeed = store.readLatest()?.snapshot.virtual_kinematics?.speed_kmh ?? speed
      return publish(
        turning === null ? speed : speed ? previousSpeed || TURNAROUND_EXIT_KMH : 0,
        turning === null && pedaling
      )
    },
    get route() {
      return route
    },
    get landmarks() {
      return sceneDebugLandmarks(segment, route)
    },
    enablePair(candidate: CatalogSegment | null) {
      if (!candidate || pair?.id === candidate.id || segment?.id === candidate.id) return
      pair = candidate
      pairedRoute = fromCanonicalSegment(candidate)
      publish(store.readLatest()?.snapshot.virtual_kinematics?.speed_kmh ?? 25, true)
    }
  }
}

export type SceneDebugWalkthroughProps = {
  segment: CatalogSegment | null
  segments?: CatalogSegment[]
  loadSegments?(): Promise<CatalogSegment[]>
  weightKg: number
  initialQuality?: QualityPreset
  initialAtmosphereId?: string | null
  atmospherePreferences?: Readonly<SceneAtmospherePreferences> | null
  onPersistAtmospherePreferences?(next: SceneAtmospherePreferences): void
  riderAppearance?: RiderAppearancePreference
  onLaunchSegment?(segment: CatalogSegment, atmosphereId?: string | null): void
  onExit(): void
}

export function SceneDebugWalkthrough({
  segment: initialSegment,
  segments = [],
  loadSegments,
  weightKg,
  initialQuality = 'high',
  initialAtmosphereId = null,
  atmospherePreferences,
  onPersistAtmospherePreferences,
  riderAppearance,
  onLaunchSegment,
  onExit
}: SceneDebugWalkthroughProps) {
  const [{ segment, controller, generation }, setScene] = useState(() => ({
    segment: initialSegment,
    controller: createSceneDebugController(initialSegment),
    generation: 0
  }))
  const [catalog, setCatalog] = useState<CatalogSegment[]>(segments)
  useEffect(() => {
    if (segments.length > 0) setCatalog(segments)
  }, [segments])
  useEffect(() => {
    let alive = true
    void loadSegments?.()
      .then(rows => {
        if (alive && rows.length > 0) setCatalog(rows)
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [loadSegments])

  const choices = useMemo(() => {
    const map = new Map<string, CatalogSegment>()
    for (const row of catalog) map.set(row.id, row)
    if (segment) map.set(segment.id, segment)
    return map
  }, [catalog, segment])

  const [snapshot, setSnapshot] = useState(() => controller.store.readLatest()!.snapshot)
  const pair = useMemo(() => (segment ? findPairedSegment(segment, catalog) : null), [segment, catalog])
  useEffect(() => {
    controller.enablePair(pair)
    setSnapshot(controller.store.readLatest()!.snapshot)
  }, [controller, pair])

  const activeSegment = pair?.id === snapshot.segment_session?.segment_id ? pair : segment
  const inactiveSegment = activeSegment === pair ? segment : pair

  // Unified atmosphere spec & persisted preference (falls back cleanly to mocked getSceneChoiceSpec in tests)
  const { preferences: atmoPrefs, setWorldAtmosphere } = useSceneAtmospherePreferences(
    atmospherePreferences,
    onPersistAtmospherePreferences
  )
  const choiceWorldInput = activeSegment?.worldBinding?.worldId ?? activeSegment?.id ?? null
  const choiceSpec = useMemo(() => getSceneChoiceSpec(choiceWorldInput), [choiceWorldInput])
  const atmosphereSpec = useMemo<WorldAtmosphereSpec | null>(() => {
    const rich = getWorldAtmosphereSpec(choiceWorldInput)
    if (rich) return rich
    if (!choiceSpec || choiceSpec.options.length < 2) return null
    const isSeason = choiceSpec.wireKey === 'sayramSeason'
    return {
      worldId: choiceSpec.worldId ?? (choiceWorldInput ?? 'world'),
      kind: isSeason ? 'season' : 'weather',
      dimensionTitle: isSeason ? '场景季节' : '场景天气',
      defaultId: choiceSpec.defaultId,
      l1BadgeSummary: choiceSpec.options.map(o => o.label).join(' · '),
      presets: choiceSpec.options.map(opt => ({
        id: opt.id,
        kind: isSeason ? 'season' : 'weather',
        label: opt.label,
        shortLabel: opt.label,
        caption: '',
        iconId: isSeason ? (opt.id === 'winter' ? 'snowflake' : 'sprout') : (opt.id === 'clear' || opt.id === 'sunny' ? 'sun' : 'rain_shower'),
        accentTone: opt.id === 'winter' ? 'sky' : 'jade',
        wireKey: choiceSpec.wireKey,
        wireValue: opt.id
      }))
    }
  }, [choiceSpec, choiceWorldInput])

  const choiceKey = atmosphereSpec?.worldId ?? choiceSpec?.worldId ?? choiceWorldInput ?? ''
  const [selectedChoice, setSelectedChoice] = useState<{ key: string; id: SceneChoiceId } | null>(() =>
    initialAtmosphereId && choiceKey ? { key: choiceKey, id: initialAtmosphereId as SceneChoiceId } : null
  )
  const [switchingLabel, setSwitchingLabel] = useState<string | null>(null)
  const switchingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => {
    if (switchingTimerRef.current) clearTimeout(switchingTimerRef.current)
  }, [])

  const resolvedAtmospherePreset = useMemo(() => {
    if (!atmosphereSpec) return null
    const override = selectedChoice && selectedChoice.key === choiceKey ? selectedChoice.id : null
    const rich = resolveWorldAtmospherePreset(choiceWorldInput, override, atmoPrefs)
    if (rich) return rich
    const candidate = override ?? atmoPrefs[atmosphereSpec.worldId] ?? atmosphereSpec.defaultId
    return atmosphereSpec.presets.find(p => p.id === candidate) ?? atmosphereSpec.presets[0] ?? null
  }, [atmosphereSpec, choiceKey, choiceWorldInput, selectedChoice, atmoPrefs])

  const effectiveChoice: SceneChoiceId | null = atmosphereSpec
    ? ((resolvedAtmospherePreset?.id as SceneChoiceId | undefined) ?? (atmosphereSpec.defaultId as SceneChoiceId))
    : null
  const sceneChoiceWire = useMemo(
    () => resolveSceneChoiceWireParams(choiceWorldInput, effectiveChoice),
    [choiceWorldInput, effectiveChoice]
  )

  const handleSelectAtmosphere = useCallback(
    (presetId: string, presetLabel: string) => {
      if (presetId === effectiveChoice) return
      setFallback('')
      setStats(undefined)
      setSelectedChoice({ key: choiceKey, id: presetId as SceneChoiceId })
      setWorldAtmosphere(choiceWorldInput, presetId)
      setSwitchingLabel(`正在切换为「${presetLabel}」…`)
      if (switchingTimerRef.current) clearTimeout(switchingTimerRef.current)
      switchingTimerRef.current = setTimeout(() => setSwitchingLabel(null), 900)
    },
    [choiceKey, choiceWorldInput, effectiveChoice, setWorldAtmosphere]
  )

  const [speed, setSpeed] = useState<number>(25)
  const cruiseSpeed = useRef<number>(25)
  const [pedaling, setPedaling] = useState(true)
  const cameras: readonly CameraMode[] = useMemo(() => cameraModes(segment), [segment])
  const [camera, setCamera] = useState<CameraMode>(() => cameras[0] ?? 'chase')
  const [quality, setQuality] = useState<QualityPreset>(initialQuality)
  const [pelotonMode, setPelotonMode] = useState<PelotonPreviewMode>('solo')
  const pelotonModeRef = useRef<PelotonPreviewMode>('solo')
  pelotonModeRef.current = pelotonMode
  const [pacerSeed, setPacerSeed] = useState<number | undefined>(undefined)
  const peerStoreRef = useRef<SquadPeerStore | null>(null)
  if (!peerStoreRef.current) peerStoreRef.current = createSquadPeerStore()
  const previewSeqRef = useRef(0)
  const [stats, setStats] = useState<SceneStats>()
  const [fallback, setFallback] = useState('')
  const handleFallback = useCallback((reason: string) => setFallback(reason), [])
  const [pure, setPure] = useState(true)
  const [controlsOpen, setControlsOpen] = useState(false)

  const syncPeersFromSnapshot = useCallback(
    (
      snap: Snapshot,
      ctrl: ReturnType<typeof createSceneDebugController>,
      isPedaling: boolean,
      modeOverride?: PelotonPreviewMode,
      options?: { snapReset?: boolean }
    ) => {
      const kin = snap.virtual_kinematics
      if (!kin) return
      const segId = snap.segment_session?.segment_id ?? ctrl.route.routeId
      syncPreviewPeerStore(
        peerStoreRef.current!,
        modeOverride ?? pelotonModeRef.current,
        segId,
        kin.route_s_meters,
        kin.speed_kmh,
        isPedaling,
        ++previewSeqRef.current,
        options
      )
    },
    []
  )

  const currentS = useCallback(
    () => controller.store.readLatest()!.snapshot.virtual_kinematics!.route_s_meters,
    [controller]
  )

  const chooseScene = (next: CatalogSegment | null) => {
    const nextController = createSceneDebugController(next)
    const nextCameras = cameraModes(next)
    const nextSnap = nextController.setCruiseSpeed(speed, pedaling)
    setScene(prev => ({ segment: next, controller: nextController, generation: prev.generation + 1 }))
    setSnapshot(nextSnap)
    setCamera(prev => (nextCameras.includes(prev) ? prev : nextCameras[0]))
    setFallback('')
    setStats(undefined)
    syncPeersFromSnapshot(nextSnap, nextController, pedaling, undefined, { snapReset: true })
  }

  const scrub = useCallback(
    (nextS: number, options?: { portalExitPreview?: boolean }) => {
      const nextSnap = controller.update(nextS, speed, pedaling, options)
      syncPeersFromSnapshot(nextSnap, controller, pedaling, undefined, { snapReset: true })
      setSnapshot(nextSnap)
    },
    [controller, speed, pedaling, syncPeersFromSnapshot]
  )

  const changeSpeed = useCallback(
    (nextSpeed: number) => {
      if (nextSpeed > 0) cruiseSpeed.current = nextSpeed
      setSpeed(nextSpeed)
      const nextSnap = controller.setCruiseSpeed(nextSpeed, pedaling)
      syncPeersFromSnapshot(nextSnap, controller, pedaling)
      setSnapshot(nextSnap)
    },
    [controller, pedaling, syncPeersFromSnapshot]
  )

  // Cruise timer (20Hz telemetry ticks matching live runtime cadence)
  useEffect(() => {
    if (speed <= 0) return
    let last = performance.now()
    const timer = setInterval(() => {
      const now = performance.now()
      const dt = Math.min(0.2, Math.max(0.01, (now - last) / 1000))
      last = now
      const nextSnap = controller.cruise(dt, speed, pedaling)
      syncPeersFromSnapshot(nextSnap, controller, pedaling)
      setSnapshot(nextSnap)
    }, 50)
    return () => clearInterval(timer)
  }, [controller, speed, pedaling, syncPeersFromSnapshot])

  // Keyboard shortcuts: Esc exit, Space toggle cruise, Left/Right scrub, C camera, H HUD
  useEffect(() => {
    if (typeof window === 'undefined') return
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      const tag = target?.tagName
      if (event.key === 'Escape') {
        event.preventDefault()
        onExit()
        return
      }
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return
      if (event.key === ' ') {
        event.preventDefault()
        changeSpeed(speed > 0 ? 0 : cruiseSpeed.current || 25)
      } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault()
        const stepM = event.shiftKey ? 5 : 20
        scrub(currentS() + (event.key === 'ArrowRight' ? stepM : -stepM))
      } else if (event.key === 'c' || event.key === 'C') {
        event.preventDefault()
        setCamera(prev => cameras[(cameras.indexOf(prev) + 1) % cameras.length])
      } else if (event.key === 'h' || event.key === 'H') {
        event.preventDefault()
        setPure(prev => !prev)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [cameras, changeSpeed, currentS, onExit, scrub, speed])

  const v = snapshot.virtual_kinematics!
  const s = v.route_s_meters
  const grade = v.grade_percent ?? 0
  const curvature = Math.abs(controller.route.sample(s).curvature || 0)
  const phase = snapshot.segment_session?.phase
  const sceneName = activeSegment?.name ?? '沿湖示范环线'
  const sceneRenderKey = `${generation}:${activeSegment?.id ?? 'default'}:${effectiveChoice ?? 'default'}:${quality}`

  return (
    <div
      className="scene-debug"
      role="dialog"
      aria-modal="true"
      aria-label="3D 场景漫游"
      data-testid="scene-debug-walkthrough"
    >
      <div className="scene-debug__stage activity-page">
        {!fallback && (
          <ThreeSceneLayer
            key={sceneRenderKey}
            store={controller.store}
            peerStore={peerStoreRef.current}
            weightKg={weightKg}
            cameraMode={camera}
            quality={quality}
            exactDistance={speed === 0}
            riderAppearance={riderAppearance}
            pacerAppearanceSeed={pacerSeed}
            workout={null}
            segment={activeSegment}
            pairedSegment={inactiveSegment}
            {...sceneChoiceWire}
            onFallbackTo2D={handleFallback}
            onStats={setStats}
          />
        )}

        {!pure && (
          <div className="scene-debug__hud">
            {activeSegment && snapshot.segment_session && (
              <>
                <SegmentHeader
                  name={sceneName}
                  live={snapshot.segment_session}
                  currentLap={snapshot.current_lap}
                  elapsed={0}
                  blocked={false}
                  enter={() => scrub(0)}
                />
                <SectorRail live={snapshot.segment_session} />
                <div className="scene-debug__elevation activity-glass">
                  <SegmentElevationDock segment={activeSegment} riderMeters={s} grade={grade} />
                </div>
              </>
            )}
            <DualRingGauge
              ftp={250}
              telemetry={snapshot.telemetry}
              target={null}
              cadenceTarget={null}
              ramp={false}
              freeRide
              speedStore={controller.store}
              segment={activeSegment ? { grade, altitude: v.altitude_meters, difficulty: 100, freeRide: true } : undefined}
            />
          </div>
        )}

        {/* Top minimal 0-blur info & quick conversion bar */}
        <header className="scene-roam__topbar" data-testid="scene-roam-topbar">
          <div className="scene-roam__top-left">
            <button
              type="button"
              className="scene-roam__back-btn"
              onClick={onExit}
              data-testid="scene-debug-exit"
            >
              ← 返回赛段详情
            </button>
            <div className="scene-roam__info-pill">
              <strong className="scene-roam__route-title">{sceneName}</strong>
              <span className="scene-roam__station">
                桩号 {(s / 1000).toFixed(2)} km · 坡度 {grade >= 0 ? '+' : ''}
                {grade.toFixed(1)}%
              </span>
              {resolvedAtmospherePreset && atmosphereSpec && atmosphereSpec.presets.length >= 2 && (
                <span className={`scene-roam__atmo-tag is-tone-${resolvedAtmospherePreset.accentTone}`} data-testid="scene-roam-active-atmosphere">
                  <AtmosphereIcon iconId={resolvedAtmospherePreset.iconId} size={13} />
                  <span>{resolvedAtmospherePreset.label}</span>
                </span>
              )}
            </div>
            {switchingLabel && (
              <span className="scene-roam__switching-toast" role="status" data-testid="scene-roam-switching-toast">
                {switchingLabel}
              </span>
            )}
          </div>

          <div className="scene-roam__top-right">
            <button
              type="button"
              className="scene-roam__chip-btn"
              onClick={() => setPure(prev => !prev)}
              aria-pressed={!pure}
              data-testid="scene-debug-toggle-hud"
            >
              {pure ? '显示仪表' : '纯净视野'}
            </button>
            <button
              type="button"
              className="scene-roam__chip-btn"
              onClick={() => setControlsOpen(prev => !prev)}
              aria-expanded={controlsOpen}
              data-testid="scene-debug-toggle-controls"
            >
              {controlsOpen ? '收起高级' : '路线与细节'}
            </button>
            {activeSegment && onLaunchSegment && (
              <button
                type="button"
                className="scene-roam__launch-btn"
                onClick={() => onLaunchSegment(activeSegment, effectiveChoice)}
                data-testid="scene-roam-launch"
              >
                发车准备 →
              </button>
            )}
          </div>
        </header>

        {fallback && (
          <div className="scene-debug__error scene-roam__error" role="status">
            3D 画面不可用 · {fallback}
            <button type="button" onClick={() => setFallback('')}>
              重试
            </button>
          </div>
        )}

        {/* Collapsible advanced walkthrough controls (0-blur charcoal drawer) */}
        {controlsOpen && (
          <div className="scene-roam__advanced" data-testid="scene-debug-advanced-panel">
            <div className="scene-debug__row">
              <span className="scene-debug__phase">{phase ? phaseLabels[phase] : '沿湖示范环线'}</span>
              <output aria-live="off">
                轨道 s: {Math.round(s)} m
                {activeSegment &&
                  ` | 赛段内里程: ${((snapshot.segment_session?.segment_distance_covered_meters ?? 0) / 1000).toFixed(2)} / ${(activeSegment.metrics.distanceMeters / 1000).toFixed(2)} km`}
                {' | 坡度: '}
                {grade >= 0 ? '+' : ''}
                {grade.toFixed(1)}%{' | 海拔: '}
                {Math.round(v.altitude_meters ?? 0)} m{' | 弯道半径: '}
                {curvature > 0.002 ? `${Math.round(1 / curvature)} m` : '直道'}
              </output>
            </div>

            <input
              type="range"
              aria-label="漫游里程滑块"
              data-testid="scene-debug-scrub"
              min={controller.min}
              max={controller.max}
              step="1"
              value={Math.round(s)}
              onChange={event => scrub(event.currentTarget.valueAsNumber)}
            />

            <div className="scene-debug__row">
              <label>
                姿态{' '}
                <select
                  aria-label="骑行姿态"
                  value={pedaling ? 'pedal' : 'coast'}
                  onChange={event => {
                    const pedal = event.currentTarget.value === 'pedal'
                    setPedaling(pedal)
                    const nextSnap = controller.setCruiseSpeed(speed, pedal)
                    syncPeersFromSnapshot(nextSnap, controller, pedal)
                    setSnapshot(nextSnap)
                  }}
                >
                  <option value="pedal">踩踏姿态 (245W / 90rpm)</option>
                  <option value="coast">滑行压弯 (0W / 0rpm)</option>
                </select>
              </label>

              <label>
                画质{' '}
                <select
                  aria-label="漫游画质"
                  data-testid="scene-debug-quality-select"
                  value={quality}
                  onChange={event => {
                    setFallback('')
                    setStats(undefined)
                    setQuality(event.currentTarget.value as QualityPreset)
                  }}
                >
                  {qualities.map(([id, label]) => (
                    <option key={id} value={id}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>

              <label>
                车队预览{' '}
                <select
                  aria-label="车队预览"
                  value={pelotonMode}
                  onChange={event => {
                    const nextMode = event.currentTarget.value as PelotonPreviewMode
                    pelotonModeRef.current = nextMode
                    setPelotonMode(nextMode)
                    const latest = controller.store.readLatest()?.snapshot
                    if (latest) syncPeersFromSnapshot(latest, controller, pedaling, nextMode, { snapReset: true })
                  }}
                >
                  {pelotonModes.map(([id, label]) => (
                    <option key={id} value={id}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>

              {pelotonMode !== 'solo' && (
                <button
                  type="button"
                  onClick={() =>
                    setPacerSeed(prev => ((prev ?? Math.floor(Math.random() * 1_000_000)) + 1) >>> 0)
                  }
                >
                  重随兔子造型
                </button>
              )}

              <small className="scene-debug__stats">
                {stats
                  ? `${stats.fps.toFixed(1)} FPS · P95 ${stats.p95FrameTimeMs.toFixed(1)} ms · ${stats.drawCalls} DrawCalls · ${stats.triangles.toLocaleString()} Triangles`
                  : 'FPS · P95 ms · DrawCalls · Triangles'}
              </small>
            </div>
            <small>← / → ±20 m · Shift ±5 m · Space 巡航 · C 机位 · H 仪表 · Esc 返回</small>
          </div>
        )}

        {/* Bottom centered 0-blur charcoal Roam Control Dock (max-width: 1120px) */}
        <footer className="scene-roam__dock" data-testid="scene-roam-dock">
          <div className="scene-roam__dock-left">
            <button
              type="button"
              className="scene-roam__dock-btn is-accent"
              onClick={() => changeSpeed(speed > 0 ? 0 : cruiseSpeed.current || 25)}
              aria-pressed={speed > 0}
              data-testid="scene-roam-play-toggle"
            >
              {speed > 0 ? '暂停巡航' : '继续巡航'}
            </button>

            <select
              aria-label="巡航速度"
              data-testid="scene-debug-speed-select"
              className="scene-roam__dock-select"
              value={speed}
              onChange={event => changeSpeed(Number(event.currentTarget.value))}
            >
              {speeds.map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>

            <select
              aria-label="漫游机位"
              data-testid="scene-debug-camera-select"
              className="scene-roam__dock-select"
              value={camera}
              onChange={event => setCamera(event.currentTarget.value as CameraMode)}
            >
              {cameras.map(id => (
                <option key={id} value={id}>
                  {cameraLabels[id]}
                </option>
              ))}
            </select>

            <select
              aria-label="切换漫游路线"
              data-testid="scene-debug-route-select"
              className="scene-roam__dock-select scene-roam__dock-select--route"
              value={segment?.id ?? ''}
              onChange={e => {
                const nextId = e.currentTarget.value
                chooseScene(nextId ? choices.get(nextId) ?? null : null)
              }}
            >
              <option value="">沿湖示范环线 (默认)</option>
              {[...choices.values()].map(item => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>

            <div className="scene-roam__landmarks" aria-label="地标快跳">
              {controller.landmarks.slice(0, 4).map(({ s: landmarkS, label, turnaroundPreview, portalExitPreview }) => (
                <button
                  key={label}
                  type="button"
                  className="scene-roam__landmark-btn"
                  onClick={() => {
                    if (turnaroundPreview && pair && !speed) {
                      setSpeed(cruiseSpeed.current)
                      const nextSnap = controller.update(landmarkS, cruiseSpeed.current, pedaling)
                      syncPeersFromSnapshot(nextSnap, controller, pedaling, undefined, { snapReset: true })
                      setSnapshot(nextSnap)
                    } else {
                      scrub(landmarkS, portalExitPreview ? { portalExitPreview: true } : undefined)
                    }
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {atmosphereSpec && atmosphereSpec.presets.length >= 2 && (
            <div className="scene-roam__dock-right" data-testid="scene-debug-weather-row">
              <SceneAtmospherePicker
                spec={atmosphereSpec}
                selectedId={effectiveChoice}
                onSelect={preset => handleSelectAtmosphere(preset.id, preset.label)}
                variant="cockpitPill"
                testIdPrefix="scene-debug-weather"
              />
            </div>
          )}
        </footer>
      </div>
    </div>
  )
}
