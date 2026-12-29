import type { Snapshot } from '../renderer/src/api'
import type { ActivityTelemetryFrame } from '../renderer/src/activity/telemetryStore'
import { wrap, type SceneRoute } from '../renderer/src/activity/routeModel'
import { TURNAROUND_MARGIN_METERS } from '../renderer/src/activity/visualMotionModel'
import { resolveRoutePortalLoop } from '../renderer/src/activity/worldSceneRegistry'
import type { PoseMessage } from './protocol'

export type PosePipeStats = Readonly<{
  receivedCount: number
  overwrittenCount: number
  droppedStaleCount: number
  lastSeq: number | null
}>

export type PosePipe = {
  pushPose(pose: PoseMessage): boolean
  pushRawPose(
    seq: number,
    speedMps: number,
    powerW: number,
    cadenceRpm: number,
    gradePct: number,
    distanceM: number,
    routeS: number | null | undefined,
    elapsedSec: number,
    tsMs: number,
    segmentId?: string,
    turnaroundProgress?: number | null
  ): boolean
  readLatest(): ActivityTelemetryFrame | null
  latestPose(): PoseMessage | null
  setRoute(route: SceneRoute, resolve?: (id?: string) => SceneRoute, paired?: SceneRoute, distanceScenery?: boolean): void
  setPaused(paused: boolean): void
  resetSession(sessionId?: string): void
  stats(): PosePipeStats
}

const STATIC_RECEIVED_AT = '1970-01-01T00:00:00.000Z'

function emptyDeviceProjection(connection: string) {
  return {
    id: null,
    label: null,
    connection,
    operation: null,
    connection_generation: 0
  }
}

export function projectRouteDistanceMeters(distanceM: number, route: SceneRoute): number {
  const safeDistance = Number.isFinite(distanceM) ? Math.max(0, distanceM) : 0
  if (route.closedLoop) {
    return wrap(safeDistance, route.totalLengthMeters)
  }
  if (route.periodicLoop) {
    const span = route.segmentEndMeters - route.segmentStartMeters
    if (span > 0) {
      return route.segmentStartMeters + wrap(safeDistance, span)
    }
  }
  const portal = resolveRoutePortalLoop(route)
  if (portal) {
    const portalSpan = portal.warpFromMeters - portal.warpToMeters
    if (portalSpan > 0) {
      const startOffset = Math.max(0, route.segmentStartMeters - portal.warpToMeters)
      return portal.warpToMeters + wrap(startOffset + safeDistance, portalSpan)
    }
  }
  const start = Math.max(0, route.segmentStartMeters)
  const safeEnd = Math.max(route.segmentEndMeters, route.totalLengthMeters - 120)
  const loopSpan = safeEnd - start
  if (loopSpan > 0) {
    return start + wrap(safeDistance, loopSpan)
  }
  return safeDistance
}

type MutableMetric = {
  value: number
  source: string
  current: boolean
  stale: boolean
  received_at: string
  received_age_seconds: number
}

function createMutableMetric(value = 0): MutableMetric {
  return {
    value,
    source: 'mobile-host',
    current: true,
    stale: false,
    received_at: STATIC_RECEIVED_AT,
    received_age_seconds: 0
  }
}

type MutableTelemetryFrame = {
  snapshot: Snapshot
  sessionId: string | null
  sample: {
    elapsedSeconds: number
    targetPower: number | null
    power: number | null
    cadence: number | null
    heart_rate: number | null
    fresh: { power: boolean; cadence: boolean; heart_rate: boolean }
  }
}

function createReusableTelemetryFrame(sessionId: string): MutableTelemetryFrame {
  const powerMetric = createMutableMetric(0)
  const cadenceMetric = createMutableMetric(0)
  const speedMetric = createMutableMetric(0)
  const rawSpeedMetric = createMutableMetric(0)

  const snapshot: Snapshot = {
    runtime: { ready: true, sequence: 0 },
    activity: {
      state: 'running',
      workout_id: 'mobile-3d-viewport',
      diagnostic: false,
      session_kind: 'segment_sim',
      elapsed_seconds: 0,
      timeline_seconds: 0,
      duration_seconds: 3600,
      remaining_seconds: 3600,
      step: {
        index: 0,
        id: 'mobile-ride',
        elapsed_seconds: 0,
        remaining_seconds: 3600,
        duration_seconds: 3600,
        raw_target_watts: 0,
        raw_target_ratio: null,
        target_shape: 'steady',
        ramp_progress: null
      },
      setup: null,
      intensity_percent: 100,
      global_mode: 'sim',
      resolved_intent_mode: 'sim',
      intent_source: 'mobile-host',
      resolved_intent_target_watts: 0
    },
    devices: {
      trainer_connection: 'connected',
      hr_connection: 'disconnected',
      trainer: emptyDeviceProjection('connected'),
      heart_rate: emptyDeviceProjection('disconnected'),
      scan: { generation: 0, status: 'idle', started_at: null, deadline: null, devices: [] },
      control_acquired: true,
      control_uncertain: false,
      recovery_required: false,
      capabilities: {},
      applied_control: {
        mode: 'sim',
        target_watts: null,
        parameters: { grade_percent: 0 },
        status: 'confirmed',
        applied_at: 0,
        previous_confirmed: {
          mode: null,
          target_watts: null,
          parameters: {},
          confirmed_at: null
        }
      }
    },
    telemetry: {
      power: powerMetric,
      cadence: cadenceMetric,
      speed: speedMetric,
      raw_trainer_speed: rawSpeedMetric
    },
    virtual_kinematics: {
      enabled: true,
      route_id: null,
      motion_state: 'stopped',
      speed_mps: 0,
      speed_kmh: 0,
      distance_meters: 0,
      route_s_meters: 0,
      route_offset_meters: 0,
      altitude_meters: null,
      grade_ratio: 0,
      grade_percent: 0,
      total_ascent_meters: 0,
      total_descent_meters: 0
    },
    segment_session: null,
    in_flight_command: null,
    last_command: null,
    last_release: null,
    last_error: null,
    last_end: null,
    result: { state: 'none' },
    diagnostics: { session_id: sessionId, anomaly_count: 0, report_ready: false }
  }

  return {
    snapshot,
    sessionId,
    sample: {
      elapsedSeconds: 0,
      targetPower: 0,
      power: 0,
      cadence: 0,
      heart_rate: null,
      fresh: { power: true, cadence: true, heart_rate: false }
    }
  }
}

// 仅用于画面投影，不能回写 Runtime 或参与比赛计时。分配一次后复用，掉头进度为 0 也有效。
function emptySegment(): NonNullable<Snapshot['segment_session']> {
  return {
    segment_id: '', segment_name: '', phase: 'lead_in', loop_enabled: false,
    next_segment_id: null, next_segment_name: null, turnaround_meters: null, turnaround_progress: null,
    distance_to_turnaround_meters: null, turnaround_count: 0, active_effort_number: 1, completed_efforts: [],
    warmup_enabled: false, trainer_difficulty_percent: 100, min_trainer_difficulty_percent: 0,
    route_s_meters: 0, segment_start_meters: 0, segment_end_meters: 0, total_track_meters: 0,
    distance_to_start_meters: null, segment_distance_covered_meters: 0, segment_distance_remaining_meters: 0,
    segment_timer_seconds: 0, segment_elapsed_seconds: 0, segment_avg_power_watts: null,
    segment_avg_heart_rate_bpm: null, vam_rolling_10s_m_per_h: 0, clean_effort: false,
    current_sector_index: null, sectors: [], locked_finish: null
  }
}

function updateTelemetryFrameInPlace(
  frame: MutableTelemetryFrame,
  pose: PoseMessage,
  route: SceneRoute | null,
  sessionId: string,
  paused: boolean,
  opposite?: SceneRoute,
  distanceScenery = false
): void {
  const speedMps = pose.speedMps
  const speedKmh = speedMps * 3.6
  const routeSMeters = distanceScenery ? pose.distanceM :
    pose.routeSMeters !== undefined && Number.isFinite(pose.routeSMeters) &&
    (pose.routeSMeters > 0 || (pose.routeSMeters === 0 && pose.segmentId))
      ? pose.routeSMeters
      : route
        ? projectRouteDistanceMeters(pose.distanceM, route)
        : pose.distanceM
  const motionState = paused
    ? 'stopped'
    : speedMps <= 0.05
      ? 'stopped'
      : pose.cadenceRpm >= 5
        ? 'pedaling'
        : 'coasting'

  const snapshot = frame.snapshot
  snapshot.runtime.sequence = pose.seq
  if (!distanceScenery && route && !route.closedLoop && pose.segmentId) {
    const segment = snapshot.segment_session ??= emptySegment()
    const progress = opposite ? pose.turnaroundProgress : undefined
    segment.segment_id = route.routeId
    segment.segment_name = route.name
    segment.loop_enabled = !!opposite
    segment.next_segment_id = opposite?.routeId ?? null
    segment.next_segment_name = opposite?.name ?? null
    segment.route_s_meters = routeSMeters
    segment.segment_start_meters = route.segmentStartMeters
    segment.segment_end_meters = route.segmentEndMeters
    segment.total_track_meters = route.totalLengthMeters
    segment.phase = progress != null ? 'turnaround' : routeSMeters < route.segmentStartMeters ? 'lead_in'
      : routeSMeters < route.segmentEndMeters ? 'in_segment' : 'descent'
    segment.turnaround_progress = progress ?? null
    segment.turnaround_meters = opposite ? route.totalLengthMeters - TURNAROUND_MARGIN_METERS : null
  } else snapshot.segment_session = null

  const activity = snapshot.activity!
  activity.state = paused ? 'paused' : 'running'
  activity.elapsed_seconds = pose.elapsedS
  activity.timeline_seconds = pose.elapsedS
  const remaining = pose.elapsedS < 3600 ? 3600 - pose.elapsedS : 0
  activity.remaining_seconds = remaining
  activity.resolved_intent_target_watts = pose.powerW

  const step = activity.step!
  step.elapsed_seconds = pose.elapsedS
  step.remaining_seconds = remaining
  step.raw_target_watts = pose.powerW

  const applied = snapshot.devices.applied_control!
  applied.parameters.grade_percent = pose.gradePct
  applied.applied_at = pose.tsMs * 0.001

  const telemetry = snapshot.telemetry
  ;(telemetry.power as MutableMetric).value = pose.powerW
  ;(telemetry.cadence as MutableMetric).value = pose.cadenceRpm
  ;(telemetry.speed as MutableMetric).value = speedKmh
  ;(telemetry.raw_trainer_speed as MutableMetric).value = speedKmh

  const vk = snapshot.virtual_kinematics!
  vk.route_id = route ? route.routeId : null
  vk.motion_state = motionState
  vk.speed_mps = paused ? 0 : speedMps
  vk.speed_kmh = paused ? 0 : speedKmh
  vk.distance_meters = pose.distanceM
  vk.route_s_meters = routeSMeters
  vk.route_offset_meters = routeSMeters - pose.distanceM
  vk.grade_ratio = pose.gradePct * 0.01
  vk.grade_percent = pose.gradePct

  snapshot.diagnostics!.session_id = sessionId
  frame.sessionId = sessionId

  const sample = frame.sample
  sample.elapsedSeconds = pose.elapsedS
  sample.targetPower = pose.powerW
  sample.power = pose.powerW
  sample.cadence = pose.cadenceRpm
}

export function poseToTelemetryFrame(
  pose: PoseMessage,
  route: SceneRoute | null,
  sessionId: string,
  paused: boolean
): ActivityTelemetryFrame {
  const frame = createReusableTelemetryFrame(sessionId)
  updateTelemetryFrameInPlace(frame, pose, route, sessionId, paused)
  return frame
}

/**
 * Latest-wins 20Hz zero-GC pose pipe bridging iOS direct scalar calls (`window.__p3dPose`)
 * and Android WebMessagePort JSON frames to `threeSceneEngine`.
 * Unread intermediate frames overwrite a pre-allocated reusable `ActivityTelemetryFrame`
 * in-place with zero heap allocations, zero `Object.freeze()`, and zero `Date.toISOString()`.
 */
export function createLatestWinsPosePipe(initialSessionId = 'mobile-3d-session-1'): PosePipe {
  let hasPose = false
  let dirtySinceRead = false
  let needsFrameSync = false
  let activeRoute: SceneRoute | null = null
  let resolver: ((id?: string) => SceneRoute) | undefined
  let pairedRoute: SceneRoute | undefined
  let distanceScenery = false
  let paused = false
  let sessionId = initialSessionId
  let sessionSeq = 1
  let receivedCount = 0
  let overwrittenCount = 0
  let droppedStaleCount = 0
  let lastSeq: number | null = null

  const latestSlot: PoseMessage = {
    type: 'pose',
    seq: 0,
    speedMps: 0,
    powerW: 0,
    cadenceRpm: 0,
    gradePct: 0,
    distanceM: 0,
    routeSMeters: undefined,
    elapsedS: 0,
    tsMs: 0
  }

  const reusableFrame = createReusableTelemetryFrame(initialSessionId)

  function acceptScalars(
    seq: number,
    speedMps: number,
    powerW: number,
    cadenceRpm: number,
    gradePct: number,
    distanceM: number,
    routeS: number | null | undefined,
    elapsedSec: number,
    tsMs: number,
    segmentId?: string,
    turnaroundProgress?: number | null
  ): boolean {
    if (
      !Number.isFinite(seq) ||
      !Number.isFinite(speedMps) ||
      !Number.isFinite(powerW) ||
      !Number.isFinite(cadenceRpm) ||
      !Number.isFinite(gradePct) ||
      !Number.isFinite(distanceM) ||
      !Number.isFinite(elapsedSec) ||
      !Number.isFinite(tsMs)
    ) {
      return false
    }
    const clampedElapsed = elapsedSec > 0 ? elapsedSec : 0
    // Allow explicit sequence reset when a new ride starts at seq 0/1 after a higher seq.
    const isReset = lastSeq !== null && seq <= 1 && lastSeq > 10 && clampedElapsed < 2
    if (!isReset && lastSeq !== null && seq < lastSeq) {
      droppedStaleCount += 1
      return false
    }
    if (isReset) {
      sessionSeq += 1
      sessionId = `mobile-3d-session-${sessionSeq}-${Date.now()}`
    }
    if (dirtySinceRead) {
      overwrittenCount += 1
    }
    latestSlot.seq = seq
    latestSlot.speedMps = speedMps > 0 ? speedMps : 0
    latestSlot.powerW = powerW > 0 ? powerW : 0
    latestSlot.cadenceRpm = cadenceRpm > 0 ? cadenceRpm : 0
    latestSlot.gradePct = gradePct
    latestSlot.distanceM = distanceM > 0 ? distanceM : 0
    latestSlot.segmentId = typeof segmentId === 'string' && /^[a-z0-9-]{1,96}$/.test(segmentId) ? segmentId : undefined
    // 带赛段的 0 是引道第一米。老版无赛段九参数桥仍以 0 表示没有定位。
    latestSlot.routeSMeters = typeof routeS === 'number' && Number.isFinite(routeS) &&
      (routeS > 0 || (routeS === 0 && latestSlot.segmentId)) ? routeS : undefined
    latestSlot.turnaroundProgress = typeof turnaroundProgress === 'number' && Number.isFinite(turnaroundProgress)
      ? Math.min(1, Math.max(0, turnaroundProgress)) : undefined
    latestSlot.elapsedS = clampedElapsed
    latestSlot.tsMs = tsMs

    hasPose = true
    lastSeq = seq
    receivedCount += 1
    dirtySinceRead = true
    needsFrameSync = true
    return true
  }

  return {
    pushPose(pose: PoseMessage): boolean {
      return acceptScalars(
        pose.seq,
        pose.speedMps,
        pose.powerW,
        pose.cadenceRpm,
        pose.gradePct,
        pose.distanceM,
        pose.routeSMeters,
        pose.elapsedS,
        pose.tsMs,
        pose.segmentId,
        pose.turnaroundProgress
      )
    },

    pushRawPose(
      seq: number,
      speedMps: number,
      powerW: number,
      cadenceRpm: number,
      gradePct: number,
      distanceM: number,
      routeS: number | null | undefined,
      elapsedSec: number,
      tsMs: number,
      segmentId?: string,
      turnaroundProgress?: number | null
    ): boolean {
      return acceptScalars(
        seq,
        speedMps,
        powerW,
        cadenceRpm,
        gradePct,
        distanceM,
        routeS,
        elapsedSec,
        tsMs,
        segmentId,
        turnaroundProgress
      )
    },

    readLatest(): ActivityTelemetryFrame | null {
      dirtySinceRead = false
      if (!hasPose) return null
      if (needsFrameSync) {
        // 课程模式由共享骑行引擎按累计米数转向或回卷，避免视口提前回卷一次。
        const route = distanceScenery ? activeRoute : resolver?.(latestSlot.segmentId) ?? activeRoute
        const opposite = pairedRoute && route === pairedRoute ? activeRoute ?? undefined : pairedRoute
        updateTelemetryFrameInPlace(reusableFrame, latestSlot, route, sessionId, paused, opposite, distanceScenery)
        needsFrameSync = false
      }
      return reusableFrame
    },

    latestPose(): PoseMessage | null {
      return hasPose ? latestSlot : null
    },

    setRoute(route: SceneRoute, resolve?: (id?: string) => SceneRoute, paired?: SceneRoute, scenery = false): void {
      if (activeRoute !== route || resolver !== resolve || pairedRoute !== paired || distanceScenery !== scenery) {
        distanceScenery = scenery
        resolver = resolve
        pairedRoute = paired
        activeRoute = route
        if (hasPose) needsFrameSync = true
      }
    },

    setPaused(nextPaused: boolean): void {
      if (paused !== nextPaused) {
        paused = nextPaused
        if (hasPose) needsFrameSync = true
      }
    },

    resetSession(nextSessionId?: string): void {
      sessionSeq += 1
      sessionId = nextSessionId ?? `mobile-3d-session-${sessionSeq}-${Date.now()}`
      hasPose = false
      dirtySinceRead = false
      needsFrameSync = false
      lastSeq = null
    },

    stats(): PosePipeStats {
      return {
        receivedCount,
        overwrittenCount,
        droppedStaleCount,
        lastSeq
      }
    }
  }
}

export function createSyntheticPreviewPose(seq: number, elapsedS: number, tsMs: number): PoseMessage {
  const speedMps = 8.4 + Math.sin(elapsedS * 0.25) * 0.8
  return {
    type: 'pose',
    seq,
    speedMps,
    powerW: Math.round(215 + Math.sin(elapsedS * 0.3) * 25),
    cadenceRpm: Math.round(84 + Math.sin(elapsedS * 0.2) * 4),
    gradePct: Number((3.5 + Math.sin(elapsedS * 0.15) * 2.0).toFixed(1)),
    distanceM: elapsedS * 8.4,
    elapsedS,
    tsMs
  }
}
