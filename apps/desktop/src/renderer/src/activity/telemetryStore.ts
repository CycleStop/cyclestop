import type { RuntimeSnapshot } from '../../../shared/contracts'
import { mergeTelemetryDelta } from '../../../shared/mergeTelemetryDelta'
import type { TelemetryDelta } from '../../../shared/runtimeBridge'
import type { Snapshot } from '../api'

export type Metric = 'power' | 'cadence' | 'heart_rate'
export type TelemetrySample = Readonly<Record<Metric, number | null> & {
  elapsedSeconds: number
  targetPower: number | null
  fresh: Readonly<Record<Metric, boolean>>
}>
export type ActivityTelemetryFrame = Readonly<{
  snapshot: Snapshot
  sessionId: string | null
  sample: TelemetrySample | null
}>
// Existing 2D metrics bypass throttling on freshness changes. Visual-only speed does not.
const metrics: readonly Metric[] = ['power', 'cadence', 'heart_rate']

type Subscriber = { notify(): void; interval: number; last: number; timer?: ReturnType<typeof setTimeout> }

export function liveMetric(observation: Snapshot['telemetry'][string] | undefined): number | null {
  return observation?.current && observation.value !== null && Number.isFinite(observation.value)
    ? observation.value : null
}

const NO_SPEED = '—'
type SpeedSubscriber = Subscriber & { text: string }

export function formatSpeedDisplay(speed: Snapshot['telemetry']['speed']): string {
  const value = speed?.current === true ? liveMetric(speed) : null
  return value !== null && value >= 0 ? value.toFixed(1) : NO_SPEED
}

export function snapshotSpeedDisplay(snapshot?: Snapshot): string {
  const virtual = snapshot?.virtual_kinematics
  if (!virtual?.enabled) return formatSpeedDisplay(snapshot?.telemetry.raw_trainer_speed ?? snapshot?.telemetry.speed)
  const state = snapshot?.activity?.state
  if (!state || state === 'created' || state === 'waiting_for_motion' ||
      (virtual.motion_state === 'sensor_dropout_braking' && virtual.speed_mps <= 0)) return NO_SPEED
  return Number.isFinite(virtual.speed_kmh) ? virtual.speed_kmh.toFixed(1) : NO_SPEED
}

// Snapshots are JSON data and arrive as new objects across IPC.
function sameJson(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false
  const left = a as Record<string, unknown>, right = b as Record<string, unknown>
  const keys = Object.keys(left)
  return keys.length === Object.keys(right).length &&
    keys.every(key => Object.hasOwn(right, key) && sameJson(left[key], right[key]))
}

function telemetry2dProjection(telemetry: Snapshot['telemetry']): Record<string, unknown> {
  const { speed: _speed, raw_trainer_speed: _rawSpeed, ...visible } = telemetry
  const projection: Record<string, unknown> = visible
  for (const metric of metrics) {
    const observation = telemetry[metric]
    if (observation) {
      // Match the age label in ActivityPage without rounding the raw snapshot.
      projection[metric] = {
        ...observation,
        received_age_seconds: observation.received_age_seconds?.toFixed(1) ?? null
      }
    }
  }
  return projection
}

function same2dProjection(a: Snapshot, b: Snapshot): boolean {
  const { runtime: runtimeA, telemetry: telemetryA, virtual_kinematics: _kinematicsA, ...restA } = a
  const { runtime: runtimeB, telemetry: telemetryB, virtual_kinematics: _kinematicsB, ...restB } = b
  const { sequence: _sequenceA, ...visibleRuntimeA } = runtimeA
  const { sequence: _sequenceB, ...visibleRuntimeB } = runtimeB
  return sameJson(restA, restB) && sameJson(visibleRuntimeA, visibleRuntimeB) &&
    sameJson(telemetry2dProjection(telemetryA), telemetry2dProjection(telemetryB))
}

function semanticChange(a: Snapshot, b: Snapshot): boolean {
  const x = a.activity, y = b.activity
  const d = a.devices, e = b.devices
  const alerts = a.runtime.active_alerts ?? [], nextAlerts = b.runtime.active_alerts ?? []
  const seg = a.segment_session, nextSeg = b.segment_session
  return seg?.segment_id !== nextSeg?.segment_id || seg?.phase !== nextSeg?.phase || seg?.clean_effort !== nextSeg?.clean_effort ||
    seg?.current_sector_index !== nextSeg?.current_sector_index ||
    seg?.trainer_difficulty_percent !== nextSeg?.trainer_difficulty_percent || x?.state !== y?.state || x?.step?.index !== y?.step?.index ||
    x?.global_mode !== y?.global_mode || x?.resolved_intent_mode !== y?.resolved_intent_mode ||
    x?.resolved_intent_target_watts !== y?.resolved_intent_target_watts ||
    x?.intensity_percent !== y?.intensity_percent ||
    d.trainer_connection !== e.trainer_connection || d.hr_connection !== e.hr_connection ||
    d.control_uncertain !== e.control_uncertain || d.control_blocked !== e.control_blocked ||
    d.recovery_required !== e.recovery_required || d.control_acquired !== e.control_acquired ||
    d.applied_control?.status !== e.applied_control?.status ||
    d.applied_control?.mode !== e.applied_control?.mode ||
    d.applied_control?.target_watts !== e.applied_control?.target_watts ||
    a.in_flight_command?.id !== b.in_flight_command?.id ||
    a.in_flight_command?.status !== b.in_flight_command?.status || a.runtime.ready !== b.runtime.ready ||
    metrics.some(metric => a.telemetry[metric]?.current !== b.telemetry[metric]?.current) ||
    a.last_end?.safe !== b.last_end?.safe || alerts.length !== nextAlerts.length ||
    alerts.some((alert, index) => {
      const next = nextAlerts[index]
      return alert.id !== next.id || alert.code !== next.code || alert.priority !== next.priority ||
        alert.message_key !== next.message_key || alert.blocks_control !== next.blocks_control
    })
}

export class ActivityTelemetryStore {
  private latest: ActivityTelemetryFrame | null = null
  private ring: TelemetrySample[]
  private steps = new Map<number, Partial<Record<Metric, { sum: number; count: number }>>>()
  private count = 0
  private cursor = 0
  private subscribers = new Set<Subscriber>()
  private speedSubscribers = new Set<SpeedSubscriber>()
  private sceneLoading = false
  private deferredLoadingPublish = false

  constructor(private readonly capacity = 1800) {
    if (!Number.isSafeInteger(capacity) || capacity < 1) throw new RangeError('Invalid telemetry capacity')
    this.ring = new Array(capacity)
  }

  /**
   * While the 3D scene is actively loading (`sceneReady === false`), skip redundant
   * 20Hz deep 2D projection comparisons and non-semantic HUD re-renders while still
   * keeping `latest` up-to-date and immediately propagating semantic/safety state edges.
   */
  setSceneLoading(loading: boolean): void {
    const next = Boolean(loading)
    if (this.sceneLoading === next) return
    this.sceneLoading = next
    if (!next && this.deferredLoadingPublish) {
      this.deferredLoadingPublish = false
      this.publish(true)
      this.publishSpeedDisplay()
    }
  }

  isSceneLoading(): boolean {
    return this.sceneLoading
  }

  push(snapshot: Snapshot): void {
    const previous = this.latest
    const sessionId = snapshot.activity ? snapshot.diagnostics?.session_id ?? snapshot.result.activityId ?? null : null
    const reset = sessionId !== previous?.sessionId || Boolean(previous?.snapshot.activity) !== Boolean(snapshot.activity)
    if (reset) this.clearHistory()
    const { power, cadence, heart_rate } = snapshot.telemetry
    const sample = snapshot.activity ? {
      elapsedSeconds: snapshot.activity.elapsed_seconds,
      targetPower: snapshot.activity.resolved_intent_target_watts,
      power: liveMetric(power), cadence: liveMetric(cadence), heart_rate: liveMetric(heart_rate),
      fresh: { power: power?.current === true, cadence: cadence?.current === true, heart_rate: heart_rate?.current === true }
    } : null
    // Retain optional FTMS speed (and its timestamps) in the raw frame for direct scene reads.
    this.latest = { snapshot, sessionId, sample }
    const append = sample && (reset || (snapshot.runtime.sequence !== previous?.snapshot.runtime.sequence &&
      !sameJson(previous?.sample, sample)))
    const activity = snapshot.activity
    if (sample && activity?.state === 'running' && activity.step && !snapshot.segment_session &&
        (reset || snapshot.runtime.sequence !== previous?.snapshot.runtime.sequence)) {
      const index = activity.step.index
      const totals = this.steps.get(index) ?? {}
      for (const metric of metrics) {
        const value = sample[metric]
        if (value === null || value < 0 || (metric === 'heart_rate' && value === 0)) continue
        const stat = totals[metric] ??= { sum: 0, count: 0 }
        stat.sum += value
        stat.count++
      }
      this.steps.set(index, totals)
    }
    if (append) {
      this.ring[this.cursor] = sample
      this.cursor = (this.cursor + 1) % this.capacity
      this.count = Math.min(this.count + 1, this.capacity)
    }
    const immediate = reset || !previous || semanticChange(previous.snapshot, snapshot)
    if (this.sceneLoading && !immediate) {
      // Defer non-semantic 20Hz 2D HUD diffing & re-renders while 3D pipelines are compiling.
      this.deferredLoadingPublish = true
      return
    }
    if (immediate || append || !same2dProjection(previous.snapshot, snapshot)) this.publish(immediate)
    this.publishSpeedDisplay()
  }

  /**
   * Immutably merges a high-frequency 20Hz/10Hz `TelemetryDelta` frame into the latest
   * snapshot without mutating untouched subtrees or issuing any `runtime.snapshot` pull.
   */
  applyDelta(delta: TelemetryDelta): { applied: boolean; dropped: boolean; needsResync: boolean } {
    const base = this.latest?.snapshot
    if (!base) {
      return { applied: false, dropped: true, needsResync: true }
    }
    const merged = mergeTelemetryDelta(base as unknown as RuntimeSnapshot, delta)
    if (merged.applied) {
      this.push(merged.snapshot as unknown as Snapshot)
    }
    return {
      applied: merged.applied,
      dropped: merged.dropped,
      needsResync: merged.needsResync
    }
  }

  clear(): void {
    this.latest = null
    this.clearHistory()
    this.publish(true)
    this.publishSpeedDisplay()
  }

  private clearHistory(): void {
    this.ring = new Array(this.capacity)
    this.cursor = this.count = 0
    this.steps.clear()
  }

  readLatest = (): ActivityTelemetryFrame | null => this.latest

  readStepAverage(index: number, metric: Metric): number | null {
    const stat = this.steps.get(index)?.[metric]
    return stat ? stat.sum / stat.count : null
  }

  readHistory(): readonly TelemetrySample[] {
    const start = (this.cursor - this.count + this.capacity) % this.capacity
    return Array.from({ length: this.count }, (_, index) => this.ring[(start + index) % this.capacity])
  }

  subscribeThrottled = (listener: () => void, intervalMs = 200): (() => void) => {
    const subscriber: Subscriber = { notify: listener, interval: intervalMs, last: -Infinity }
    this.subscribers.add(subscriber)
    return () => {
      clearTimeout(subscriber.timer)
      this.subscribers.delete(subscriber)
    }
  }

  readSpeedDisplay = (): string => snapshotSpeedDisplay(this.latest?.snapshot)

  readSpeedLabel = (): string => this.latest?.snapshot.virtual_kinematics?.enabled ? '虚拟速度' : '骑行台速度'
  private speedKey = (): string => this.readSpeedDisplay() + ' ' + this.readSpeedLabel()

  // Speed-only frames never wake the HUD or feed the chart history.
  subscribeSpeedDisplay = (listener: () => void, intervalMs = 200): (() => void) => {
    const subscriber: SpeedSubscriber = { notify: listener, interval: intervalMs, last: -Infinity, text: this.speedKey() }
    this.speedSubscribers.add(subscriber)
    return () => {
      clearTimeout(subscriber.timer)
      this.speedSubscribers.delete(subscriber)
    }
  }

  private publishSpeedDisplay(): void {
    if (!this.speedSubscribers.size) return
    const text = this.speedKey()
    for (const subscriber of this.speedSubscribers) {
      if (subscriber.text === text) {
        clearTimeout(subscriber.timer)
        subscriber.timer = undefined
        continue
      }
      const emit = () => {
        subscriber.text = this.speedKey()
        this.emit(subscriber)
      }
      const remaining = subscriber.interval - (Date.now() - subscriber.last)
      if (text.startsWith(NO_SPEED) || subscriber.text.startsWith(NO_SPEED) || remaining <= 0) emit()
      else subscriber.timer ??= setTimeout(emit, remaining)
    }
  }

  private emit(subscriber: Subscriber): void {
    clearTimeout(subscriber.timer)
    subscriber.timer = undefined
    subscriber.last = Date.now()
    subscriber.notify()
  }

  private publish(immediate: boolean): void {
    for (const subscriber of this.subscribers) {
      const remaining = subscriber.interval - (Date.now() - subscriber.last)
      if (immediate || remaining <= 0) this.emit(subscriber)
      else subscriber.timer ??= setTimeout(() => this.emit(subscriber), remaining)
    }
  }
}

export function createActivityTelemetryStore(capacity?: number): ActivityTelemetryStore {
  return new ActivityTelemetryStore(capacity)
}
