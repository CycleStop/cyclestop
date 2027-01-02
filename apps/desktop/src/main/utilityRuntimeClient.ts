import { randomUUID } from 'node:crypto'

import { logControlTiming, type ControlTiming } from '../shared/controlTiming'
import type {
  ActivityResult,
  CatalogWorkout,
  CreateActivityIntent,
  OwnerScope,
  RuntimePublicStatus,
  RuntimeSnapshot
} from '../shared/contracts'
import type { CatalogSegment, CreateSegmentActivityIntent } from '../shared/segmentContracts'
import { mergeTelemetryDelta } from '../shared/mergeTelemetryDelta'
import {
  BEFORE_QUIT_BUDGET_MS,
  isValidWorkerPushMessage,
  parseNativeError,
  type CommandSettledPush,
  type TelemetryDelta,
  type WorkerAddonInfo,
  type WorkerCommandSettlement,
  type WorkerErrorPayload,
  type WorkerInitParams,
  type WorkerMethod,
  type WorkerRequest,
  type WorkerResponse
} from '../shared/runtimeBridge'
import type { RecoveredRecordingFact } from './activityResultStore'
import {
  isValidWorkerDiagnosticPush,
  parseStructuredNativeError,
  type WorkerDeviceEventPush,
  type WorkerExtendedErrorPayload,
  type WorkerMessageEventLike,
  type WorkerMessagePortLike,
  type WorkerWarningPush
} from './runtimeWorker'
import {
  makeUnconfirmedShutdownFacts,
  type RuntimeGenerationChangeEvent,
  type ShutdownFacts,
  type UtilityRuntimeFatalCrashEvent,
  type UtilityRuntimeSupervisor,
  type UtilityStopOptions
} from './utilityRuntimeSupervisor'

export type UtilityRuntimeHealthSummary = {
  ready: boolean
  runtime_api_schema_version: number
  runtime_version: string
  config_schema_version: number
  config_hash: string
  start_timeout_seconds: number
  dashboard_enabled: boolean
  end_operation_timeout_seconds: number
  response_timeout_seconds: number
  ramp_update_interval_seconds: number
  device_scan_window_seconds: number
  enabled_safety_policies: string[]
}

export type UtilityRuntimePingResult = {
  pong: boolean
  reply?: string
}

export type UtilityRuntimeInitOptions = WorkerInitParams & {
  utcOffsetSeconds?: number
}

export class UtilityRuntimeError extends Error {
  readonly code: string
  readonly stage: 'runtime' | 'device'
  readonly details?: unknown
  readonly settlement?: WorkerCommandSettlement

  constructor(payload: WorkerExtendedErrorPayload) {
    super(payload.message)
    this.name = 'UtilityRuntimeError'
    this.code = payload.code
    this.stage = payload.stage ?? 'runtime'
    this.details = payload.details
    this.settlement = payload.settlement
  }

  static fromPayload(payload: WorkerErrorPayload & { details?: unknown }): UtilityRuntimeError {
    return new UtilityRuntimeError({
      code: payload.code,
      message: payload.message,
      stage: payload.stage ?? 'runtime',
      ...(payload.details !== undefined ? { details: payload.details } : {}),
      ...(payload.settlement ? { settlement: payload.settlement } : {})
    })
  }

  static fromUnknown(error: unknown): UtilityRuntimeError {
    if (error instanceof UtilityRuntimeError) return error
    const base = parseNativeError(error)
    const extended = parseStructuredNativeError(error)
    return new UtilityRuntimeError({
      ...base,
      ...(extended.details !== undefined ? { details: extended.details } : {})
    })
  }
}

export type UtilityRuntimeClientOptions =
  | {
      supervisor: UtilityRuntimeSupervisor
      initParams?: UtilityRuntimeInitOptions
      requestTimeoutMs?: number
      initTimeoutMs?: number
      shutdownTimeoutMs?: number
      deviceConnectTimeoutMs?: number
    }
  | {
      port: WorkerMessagePortLike
      generationId?: string
      addonInfo?: WorkerAddonInfo | null
      initParams?: UtilityRuntimeInitOptions
      requestTimeoutMs?: number
      initTimeoutMs?: number
      shutdownTimeoutMs?: number
      deviceConnectTimeoutMs?: number
    }

type PendingRequest = {
  method: WorkerMethod
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

type PendingSettlement = {
  resolve: (event: CommandSettledPush) => void
  reject: (error: Error) => void
}

const DEFAULT_REQUEST_TIMEOUT_MS = 5_000
const DEFAULT_INIT_TIMEOUT_MS = 10_000
const DEFAULT_DEVICE_CONNECT_TIMEOUT_MS = 12_000
const SETTLED_PUSH_GRACE_MS = 80
const RUNTIME_VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/

/**
 * High-level typed Electron Main-process client communicating with the Rust
 * `UtilityProcess` over `MessagePort`.
 */
export class UtilityRuntimeClient {
  private readonly supervisor: UtilityRuntimeSupervisor | null
  private readonly defaultInitParams?: UtilityRuntimeInitOptions
  private readonly requestTimeoutMs: number
  private readonly initTimeoutMs: number
  private readonly shutdownTimeoutMs: number
  private readonly deviceConnectTimeoutMs: number

  private port: WorkerMessagePortLike | null = null
  private generationId: string
  private addonInfo: WorkerAddonInfo | null = null
  private healthSummary: UtilityRuntimeHealthSummary | null = null
  private snapshot: RuntimeSnapshot | null = null
  private refreshPromise: Promise<RuntimeSnapshot> | null = null
  private refreshDirty = false
  private snapshotPullCount = 0
  private retired = false
  private onLostCallback: ((error: Error) => void) | null = null

  private readonly pendingRequests = new Map<string, PendingRequest>()
  private readonly pendingSettlements = new Map<string, PendingSettlement>()
  private readonly telemetryDeltaListeners = new Set<(delta: TelemetryDelta) => void>()
  private readonly stateSnapshotListeners = new Set<(snapshot: RuntimeSnapshot) => void>()
  private readonly commandSettledListeners = new Set<(event: CommandSettledPush) => void>()
  private readonly deviceEventListeners = new Set<(event: WorkerDeviceEventPush) => void>()
  private readonly warningListeners = new Set<(event: WorkerWarningPush) => void>()
  private readonly fatalCrashListeners = new Set<(event: UtilityRuntimeFatalCrashEvent) => void>()
  private readonly generationChangedListeners = new Set<(event: RuntimeGenerationChangeEvent) => void>()
  private readonly supervisorUnsubscribers: Array<() => void> = []

  private readonly portMessageListener: (event: WorkerMessageEventLike) => void
  private readonly portCloseListener: () => void

  constructor(options: UtilityRuntimeClientOptions) {
    this.defaultInitParams = options.initParams
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
    this.initTimeoutMs = options.initTimeoutMs ?? DEFAULT_INIT_TIMEOUT_MS
    this.shutdownTimeoutMs = options.shutdownTimeoutMs ?? BEFORE_QUIT_BUDGET_MS.runtimeShutdown
    this.deviceConnectTimeoutMs = options.deviceConnectTimeoutMs ?? DEFAULT_DEVICE_CONNECT_TIMEOUT_MS

    this.portMessageListener = (event: WorkerMessageEventLike) => {
      this.handlePortMessage(event.data)
    }
    this.portCloseListener = () => {
      this.rejectAllPending(
        new UtilityRuntimeError({
          code: 'WORKER_PORT_CLOSED',
          stage: 'runtime',
          message: 'UtilityProcess MessagePort closed before request completed'
        })
      )
    }

    if ('supervisor' in options) {
      this.supervisor = options.supervisor
      this.generationId = options.supervisor.getGenerationId()
      this.addonInfo = options.supervisor.getAddonInfo()

      const existingPort = options.supervisor.getPort()
      if (existingPort) {
        this.attachPort(existingPort)
      }

      this.supervisorUnsubscribers.push(
        options.supervisor.onGenerationChanged((event) => {
          if (this.retired) return
          this.generationId = event.generationId
          this.addonInfo = event.addonInfo
          this.healthSummary = null
          this.snapshot = null
          this.attachPort(event.port)
          for (const listener of this.generationChangedListeners) {
            listener(event)
          }
        })
      )

      this.supervisorUnsubscribers.push(
        options.supervisor.onStatus((status) => {
          if (this.retired) return
          if (status.state === 'lost' || status.state === 'failed' || status.state === 'stopped') {
            this.detachPort()
            const err = new UtilityRuntimeError({
              code: status.state === 'lost' ? 'WORKER_CRASHED' : 'WORKER_UNAVAILABLE',
              stage: 'runtime',
              message: status.detail ?? `UtilityProcess entered ${status.state} state`
            })
            this.rejectAllPending(err)
            if (status.state === 'lost') {
              this.onLostCallback?.(err)
            }
          }
        })
      )

      this.supervisorUnsubscribers.push(
        options.supervisor.onFatalCrash((event) => {
          if (this.retired) return
          this.detachPort()
          const err = new UtilityRuntimeError({
            code: 'WORKER_FATAL_CRASH',
            stage: 'runtime',
            message: event.message,
            details: event
          })
          this.rejectAllPending(err)
          this.onLostCallback?.(err)
          for (const listener of this.fatalCrashListeners) {
            listener(event)
          }
        })
      )
    } else {
      this.supervisor = null
      this.generationId = options.generationId ?? randomUUID()
      this.addonInfo = options.addonInfo ?? null
      this.attachPort(options.port)
    }
  }

  getGenerationId(): string {
    return this.generationId
  }

  getAddonInfo(): WorkerAddonInfo | null {
    return this.addonInfo ? { ...this.addonInfo } : null
  }

  getHealth(): UtilityRuntimeHealthSummary | null {
    return this.healthSummary ? { ...this.healthSummary } : null
  }

  getSnapshotPullCount(): number {
    return this.snapshotPullCount
  }

  publicHealth(): Record<string, unknown> | null {
    if (!this.healthSummary) return null
    return {
      dashboard_enabled: this.healthSummary.dashboard_enabled,
      config_hash: this.healthSummary.config_hash,
      config_schema_version: this.healthSummary.config_schema_version,
      runtime_version: this.healthSummary.runtime_version,
      api_schema_version: this.healthSummary.runtime_api_schema_version,
      scan_window_seconds: this.healthSummary.device_scan_window_seconds
    }
  }

  currentSnapshot(): RuntimeSnapshot | null {
    return this.snapshot ? structuredClone(this.snapshot) : null
  }

  async handshake(initParams?: UtilityRuntimeInitOptions): Promise<RuntimePublicStatus> {
    const resolvedInit = initParams ?? this.defaultInitParams
    const health = resolvedInit ? await this.init(resolvedInit) : await this.health()
    await this.refresh()
    return {
      state: 'ready',
      runtimeVersion: health.runtime_version,
      apiSchemaVersion: 1,
      runtimeGenerationId: this.generationId
    }
  }

  async refresh(): Promise<RuntimeSnapshot> {
    if (this.refreshPromise) {
      this.refreshDirty = true
      return this.refreshPromise
    }
    this.refreshPromise = (async () => {
      do {
        this.refreshDirty = false
        this.snapshotPullCount += 1
        const candidate = await this.command<RuntimeSnapshot>('runtime.snapshot')
        this.applySnapshot(candidate)
      } while (this.refreshDirty)
      if (!this.snapshot) {
        throw new UtilityRuntimeError({
          code: 'INVALID_SNAPSHOT',
          stage: 'runtime',
          message: 'Runtime did not provide a valid Snapshot'
        })
      }
      return structuredClone(this.snapshot)
    })()
    try {
      return await this.refreshPromise
    } finally {
      this.refreshPromise = null
    }
  }

  startEvents(onLost: (error: Error) => void): void {
    this.onLostCallback = onLost
  }

  stopEvents(): void {
    this.onLostCallback = null
  }

  onSnapshot(listener: (snapshot: RuntimeSnapshot) => void): () => void {
    this.stateSnapshotListeners.add(listener)
    if (this.snapshot) {
      listener(structuredClone(this.snapshot))
    }
    return () => this.stateSnapshotListeners.delete(listener)
  }

  async init(
    params: UtilityRuntimeInitOptions,
    options?: { timeoutMs?: number }
  ): Promise<UtilityRuntimeHealthSummary> {
    const result = await this.command<UtilityRuntimeHealthSummary>(
      'runtime.init',
      params as unknown as Record<string, unknown>,
      { timeoutMs: options?.timeoutMs ?? this.initTimeoutMs }
    )
    this.validateHealthSummary(result)
    this.healthSummary = result
    return result
  }

  async ping(options?: { timeoutMs?: number }): Promise<UtilityRuntimePingResult> {
    return this.command<UtilityRuntimePingResult>('runtime.ping', undefined, {
      timeoutMs: options?.timeoutMs
    })
  }

  async health(options?: { timeoutMs?: number }): Promise<UtilityRuntimeHealthSummary> {
    const result = await this.command<UtilityRuntimeHealthSummary>('runtime.health', undefined, {
      timeoutMs: options?.timeoutMs
    })
    this.validateHealthSummary(result)
    this.healthSummary = result
    return result
  }

  async scan(options?: { kind?: 'trainer' | 'heart_rate'; timeoutSeconds?: number }): Promise<RuntimeSnapshot> {
    const prevSeq = this.snapshot?.runtime.sequence ?? -1
    const baseTimeout = this.healthSummary?.device_scan_window_seconds ?? 15
    const requestedTimeout = options?.timeoutSeconds ?? (options?.kind === 'heart_rate' ? 12 : baseTimeout)
    const timeoutSeconds = options?.kind === 'heart_rate'
      ? Math.max(1, Math.min(12, requestedTimeout))
      : Math.max(1, Math.min(baseTimeout, requestedTimeout))
    await this.command(
      'devices.scan',
      {
        timeout_seconds: timeoutSeconds,
        ...(options?.kind ? { kind: options.kind } : {})
      },
      { timeoutMs: Math.max(timeoutSeconds * 1000, 10_000) + 5_000 }
    )
    return this.waitForPushedSnapshotOrRefresh(prevSeq)
  }

  async connectDevice(
    kind: 'trainer' | 'heart_rate',
    deviceId: string,
    generation: number,
    scanWindowOnly = false
  ): Promise<Record<string, unknown>> {
    const prevSeq = this.snapshot?.runtime.sequence ?? -1
    const result = await this.command<Record<string, unknown>>(
      'devices.connect',
      {
        kind,
        device_id: deviceId,
        scan_generation: generation,
        scan_window_only: scanWindowOnly
      },
      { timeoutMs: this.deviceConnectTimeoutMs }
    )
    const snapshot = await this.waitForPushedSnapshotOrRefresh(prevSeq)
    const devices = snapshot.devices as
      | {
          trainer?: { label?: string | null }
          heart_rate?: { label?: string | null }
          scan?: { devices?: Array<{ id?: string; label?: string }> }
        }
      | undefined
    const projected = kind === 'trainer' ? devices?.trainer : devices?.heart_rate
    const scanned = devices?.scan?.devices?.find((item) => item.id === deviceId)
    const label =
      typeof result.label === 'string' && result.label.length > 0
        ? result.label
        : projected?.label ?? scanned?.label ?? deviceId
    return {
      ...result,
      label,
      capability_error: result.capability_error ?? null
    }
  }

  async disconnectDevice(kind: 'trainer' | 'heart_rate'): Promise<RuntimeSnapshot> {
    const prevSeq = this.snapshot?.runtime.sequence ?? -1
    const result = await this.command<Record<string, unknown>>('devices.disconnect', { kind })
    const snapshot = await this.waitForPushedSnapshotOrRefresh(prevSeq)
    const devices = snapshot.devices as
      | {
          trainer?: { connection?: string }
          heart_rate?: { connection?: string }
        }
      | undefined
    const projection = kind === 'trainer' ? devices?.trainer : devices?.heart_rate
    if (result.success !== true || projection?.connection !== 'disconnected') {
      throw new UtilityRuntimeError({
        code: 'RUNTIME_DISCONNECT_UNCONFIRMED',
        stage: 'device',
        message: `runtime_disconnect_unconfirmed: ${kind}`
      })
    }
    return snapshot
  }

  async reconnectDevice(
    kind: 'trainer' | 'heart_rate',
    deviceId?: string
  ): Promise<Record<string, unknown>> {
    const prevSeq = this.snapshot?.runtime.sequence ?? -1
    const result = await this.command<Record<string, unknown>>(
      'devices.reconnect',
      { kind, ...(deviceId ? { device_id: deviceId } : {}) },
      { timeoutMs: this.deviceConnectTimeoutMs }
    )
    await this.waitForPushedSnapshotOrRefresh(prevSeq)
    return result
  }

  async createActivity(
    intent: CreateActivityIntent,
    resolveWorkout: (id: string, revision: number) => CatalogWorkout,
    onCreated?: (snapshot: RuntimeSnapshot) => void,
    ownerScope?: OwnerScope,
    riderWeightKg = 70
  ): Promise<RuntimeSnapshot> {
    const workout = resolveWorkout(intent.workout.id, intent.workout.revision)
    const created = await this.command<RuntimeSnapshot>('activity.create', {
      workout,
      setup: {
        workout_id: workout.id,
        baseline_ftp_watts: intent.setup.baselineFtpWatts,
        intensity_percent: intent.setup.intensityPercent,
        global_control_mode: intent.setup.globalControlMode,
        rider_weight_kg:
          Number.isFinite(riderWeightKg) && riderWeightKg >= 30 && riderWeightKg <= 200
            ? riderWeightKg
            : 70
      },
      ...(ownerScope ? { owner_scope: ownerScope } : {})
    })
    this.applySnapshot(created)
    return this.startCreatedActivity(created, onCreated)
  }

  async createSegmentActivity(
    intent: CreateSegmentActivityIntent,
    segment: CatalogSegment,
    onCreated: (snapshot: RuntimeSnapshot) => void,
    ownerScope: OwnerScope,
    riderWeightKg = 70,
    pairedSegment?: CatalogSegment
  ): Promise<RuntimeSnapshot> {
    const created = await this.command<RuntimeSnapshot>('activity.create_segment', {
      session_kind: 'segment_sim',
      segment,
      owner_scope: ownerScope,
      ...(pairedSegment ? { paired_segment: pairedSegment } : {}),
      segment_setup: {
        segment_id: segment.id,
        baseline_ftp_watts: intent.baselineFtpWatts,
        rider_weight_kg:
          Number.isFinite(riderWeightKg) && riderWeightKg >= 30 && riderWeightKg <= 200
            ? riderWeightKg
            : 70,
        trainer_difficulty_percent: intent.trainerDifficultyPercent,
        warmup_enabled: intent.warmupEnabled,
        global_control_mode: intent.mode
      }
    })
    this.applySnapshot(created)
    return this.startCreatedActivity(created, onCreated)
  }

  async recoverRecordings(): Promise<{ recovered: RecoveredRecordingFact[] }> {
    return this.command<{ recovered: RecoveredRecordingFact[] }>(
      'activity.recover_recordings',
      undefined,
      { timeoutMs: 10_000 }
    )
  }

  intensity(percent: number, timing?: ControlTiming): Promise<RuntimeSnapshot> {
    return this.settledControlCommand('activity.intensity', { percent }, timing)
  }

  mode(mode: 'erg' | 'free_ride' | 'sim', timing?: ControlTiming): Promise<RuntimeSnapshot> {
    return this.settledControlCommand('activity.mode', { mode }, timing)
  }

  enterSegment(): Promise<RuntimeSnapshot> {
    return this.settledControlCommand('activity.segment_enter')
  }

  trainerDifficulty(percent: number): Promise<RuntimeSnapshot> {
    return this.settledControlCommand('activity.trainer_difficulty', { percent })
  }

  pause(): Promise<RuntimeSnapshot> {
    return this.settledControlCommand('activity.pause')
  }

  resume(): Promise<RuntimeSnapshot> {
    return this.settledControlCommand('activity.resume')
  }

  skip(): Promise<RuntimeSnapshot> {
    return this.settledControlCommand('activity.skip')
  }

  recoverControl(): Promise<RuntimeSnapshot> {
    return this.settledControlCommand('activity.recover_control')
  }

  async end(requestId: string): Promise<RuntimeSnapshot> {
    const prevSeq = this.snapshot?.runtime.sequence ?? -1
    await this.command('activity.end', { request_id: requestId })
    return this.waitForPushedSnapshotOrRefresh(prevSeq)
  }

  result(): Promise<ActivityResult> {
    return this.command<ActivityResult>('activity.result')
  }

  diagnostics(sessionId: string): Promise<Record<string, unknown>> {
    return this.command<Record<string, unknown>>('activity.diagnostics', { session_id: sessionId })
  }

  async command<T = unknown>(
    method: WorkerMethod,
    payload?: Record<string, unknown>,
    options?: { timeoutMs?: number; timingId?: string }
  ): Promise<T> {
    if (this.retired) {
      throw new UtilityRuntimeError({
        code: 'CLIENT_RETIRED',
        stage: 'runtime',
        message: `Runtime client generation ${this.generationId} is retired`
      })
    }
    const port = this.port
    if (!port) {
      throw new UtilityRuntimeError({
        code: 'WORKER_NOT_CONNECTED',
        stage: 'runtime',
        message: 'UtilityProcess MessagePort is not attached'
      })
    }

    const id = randomUUID()
    const timeoutMs = Math.max(1, options?.timeoutMs ?? this.requestTimeoutMs)
    const request: WorkerRequest = {
      kind: 'request',
      id,
      method,
      ...(payload !== undefined ? { params: payload } : {}),
      ...(options?.timingId ? { timingId: options.timingId } : {}),
      timeoutMs
    }

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRequests.delete(id)
        reject(
          new UtilityRuntimeError({
            code: 'REQUEST_TIMEOUT',
            stage: 'runtime',
            message: `Worker RPC ${method} timed out after ${timeoutMs}ms`
          })
        )
      }, timeoutMs)

      this.pendingRequests.set(id, {
        method,
        resolve: (value) => resolve(value as T),
        reject,
        timer
      })

      try {
        port.postMessage(request)
      } catch (error) {
        clearTimeout(timer)
        this.pendingRequests.delete(id)
        reject(UtilityRuntimeError.fromUnknown(error))
      }
    })
  }

  async shutdown(options?: UtilityStopOptions): Promise<ShutdownFacts> {
    if (this.supervisor) {
      const stopResult = await this.supervisor.stop(options)
      return stopResult.facts
    }

    const budgetMs = Math.max(
      1,
      Math.min(
        options?.nativeShutdownMs ?? this.shutdownTimeoutMs,
        BEFORE_QUIT_BUDGET_MS.runtimeShutdown
      )
    )
    try {
      const facts = await this.command<ShutdownFacts>(
        'runtime.shutdown',
        {
          budgetMs,
          ...(options?.requestId ? { request_id: options.requestId } : {}),
          ...(options?.endOperationId !== undefined
            ? { end_operation_id: options.endOperationId }
            : {})
        },
        { timeoutMs: budgetMs }
      )
      if (!facts || typeof facts !== 'object' || typeof facts.safe !== 'boolean') {
        return makeUnconfirmedShutdownFacts('invalid_shutdown_facts', budgetMs)
      }
      return facts
    } catch (error) {
      const parsed = UtilityRuntimeError.fromUnknown(error)
      return makeUnconfirmedShutdownFacts(parsed.code, budgetMs)
    }
  }

  onTelemetryDelta(listener: (delta: TelemetryDelta) => void): () => void {
    this.telemetryDeltaListeners.add(listener)
    return () => this.telemetryDeltaListeners.delete(listener)
  }

  onStateSnapshot(listener: (snapshot: RuntimeSnapshot) => void): () => void {
    this.stateSnapshotListeners.add(listener)
    return () => this.stateSnapshotListeners.delete(listener)
  }

  onCommandSettled(listener: (event: CommandSettledPush) => void): () => void {
    this.commandSettledListeners.add(listener)
    return () => this.commandSettledListeners.delete(listener)
  }

  onDeviceEvent(listener: (event: WorkerDeviceEventPush) => void): () => void {
    this.deviceEventListeners.add(listener)
    return () => this.deviceEventListeners.delete(listener)
  }

  onWarning(listener: (event: WorkerWarningPush) => void): () => void {
    this.warningListeners.add(listener)
    return () => this.warningListeners.delete(listener)
  }

  onFatalCrash(listener: (event: UtilityRuntimeFatalCrashEvent) => void): () => void {
    this.fatalCrashListeners.add(listener)
    return () => this.fatalCrashListeners.delete(listener)
  }

  onGenerationChanged(listener: (event: RuntimeGenerationChangeEvent) => void): () => void {
    this.generationChangedListeners.add(listener)
    return () => this.generationChangedListeners.delete(listener)
  }

  async rigsimAutoConnect(includeHr = true): Promise<unknown> {
    const result = await this.command(
      'rigsim.auto_connect',
      { include_hr: Boolean(includeHr) },
      { timeoutMs: this.deviceConnectTimeoutMs }
    )
    await this.refresh().catch(() => undefined)
    return result
  }

  async rigsimStatus(): Promise<unknown> {
    return this.command('rigsim.status', {})
  }

  async rigsimInjectFault(fault: Record<string, unknown>): Promise<unknown> {
    return this.command('rigsim.inject_fault', fault)
  }

  async rigsimSetRider(rider: Record<string, unknown>): Promise<unknown> {
    return this.command('rigsim.set_rider', rider)
  }

  async rigsimAdvanceClock(deltaMs: number): Promise<unknown> {
    return this.command('rigsim.advance_clock', { delta_ms: deltaMs })
  }

  retire(): void {
    if (this.retired) return
    this.retired = true
    this.onLostCallback = null
    for (const unsubscribe of this.supervisorUnsubscribers) {
      unsubscribe()
    }
    this.supervisorUnsubscribers.length = 0
    this.detachPort()
    this.rejectAllPending(
      new UtilityRuntimeError({
        code: 'CLIENT_RETIRED',
        stage: 'runtime',
        message: `Runtime client generation ${this.generationId} is retired`
      })
    )
    this.telemetryDeltaListeners.clear()
    this.stateSnapshotListeners.clear()
    this.commandSettledListeners.clear()
    this.deviceEventListeners.clear()
    this.warningListeners.clear()
    this.fatalCrashListeners.clear()
    this.generationChangedListeners.clear()
  }

  private async startCreatedActivity(
    created: RuntimeSnapshot,
    onCreated?: (snapshot: RuntimeSnapshot) => void
  ): Promise<RuntimeSnapshot> {
    onCreated?.(created)
    const prevSeq = created.runtime.sequence
    await this.command('activity.start', {
      clicked_at: new Date().toISOString(),
      request_id: randomUUID()
    })
    return this.waitForPushedSnapshotOrRefresh(prevSeq)
  }

  private async settledControlCommand(
    method: WorkerMethod,
    params?: Record<string, unknown>,
    timing?: ControlTiming
  ): Promise<RuntimeSnapshot> {
    const requestId = randomUUID()
    const traceId =
      method === 'activity.intensity' || method === 'activity.mode'
        ? timing?.requestId ?? requestId
        : undefined
    const prevSeq = this.snapshot?.runtime.sequence ?? -1

    const settledPromise = new Promise<CommandSettledPush>((resolve, reject) => {
      this.pendingSettlements.set(requestId, { resolve, reject })
    })
    // Prevent unhandled rejections if the RPC itself rejects before settlement arrives.
    void settledPromise.catch(() => undefined)

    try {
      logControlTiming(traceId, 't2_http_post')
      await this.command(
        method,
        { ...(params ?? {}), request_id: requestId },
        { timingId: traceId }
      )

      let timer: ReturnType<typeof setTimeout> | undefined
      const resolved = await (async (): Promise<CommandSettledPush | null> => {
        try {
          return await Promise.race([
            settledPromise,
            new Promise<null>((resolve) => {
              timer = setTimeout(() => resolve(null), SETTLED_PUSH_GRACE_MS)
            })
          ])
        } finally {
          if (timer) clearTimeout(timer)
        }
      })()

      if (resolved) {
        const { settlement } = resolved
        if (settlement.outcome !== 'confirmed' && settlement.outcome !== 'noop') {
          throw new UtilityRuntimeError({
            code: settlement.error_code ?? `command_${settlement.outcome}`,
            stage: 'device',
            message: settlement.detail ?? settlement.error_code ?? `command_${settlement.outcome}`,
            settlement
          })
        }
        if (resolved.snapshot) {
          this.applySnapshot(resolved.snapshot)
          return structuredClone(resolved.snapshot)
        }
      }

      return await this.waitForPushedSnapshotOrRefresh(prevSeq)
    } finally {
      logControlTiming(traceId, 't7_host_resolved')
      this.pendingSettlements.delete(requestId)
    }
  }

  private async waitForPushedSnapshotOrRefresh(previousSeq: number): Promise<RuntimeSnapshot> {
    if (this.snapshot && this.snapshot.runtime.sequence > previousSeq) {
      return structuredClone(this.snapshot)
    }
    // Give already-queued MessagePort push frames one brief turn to arrive before pulling.
    await new Promise<void>((resolve) => {
      let done = false
      const finish = () => {
        if (done) return
        done = true
        clearTimeout(timer)
        unsubscribe()
        resolve()
      }
      const unsubscribe = this.onStateSnapshot((snap) => {
        if (snap.runtime.sequence > previousSeq) finish()
      })
      const timer = setTimeout(finish, SETTLED_PUSH_GRACE_MS)
    })
    if (this.snapshot && this.snapshot.runtime.sequence > previousSeq) {
      return structuredClone(this.snapshot)
    }
    return this.refresh()
  }

  private applySnapshot(candidate: RuntimeSnapshot): boolean {
    if (!this.acceptSnapshot(candidate)) return false
    this.snapshot = candidate
    for (const listener of this.stateSnapshotListeners) {
      listener(structuredClone(candidate))
    }
    return true
  }

  private attachPort(nextPort: WorkerMessagePortLike): void {
    if (this.port === nextPort) return
    this.detachPort()
    this.port = nextPort
    nextPort.on('message', this.portMessageListener)
    nextPort.on('close', this.portCloseListener)
    nextPort.start?.()
  }

  private detachPort(): void {
    const current = this.port
    if (!current) return
    this.port = null
    if (current.off) {
      current.off('message', this.portMessageListener)
      current.off('close', this.portCloseListener)
    } else if (current.removeListener) {
      current.removeListener('message', this.portMessageListener)
      current.removeListener('close', this.portCloseListener)
    }
  }

  private handlePortMessage(raw: unknown): void {
    if (this.retired || !raw || typeof raw !== 'object' || Array.isArray(raw)) return
    const frame = raw as Record<string, unknown>

    if (frame.kind === 'response' && typeof frame.id === 'string') {
      this.handleResponse(frame as WorkerResponse)
      return
    }

    if (isValidWorkerPushMessage(frame)) {
      switch (frame.kind) {
        case 'ready':
          this.addonInfo = frame.addon
          return
        case 'state_snapshot':
          this.applySnapshot(frame.snapshot)
          return
        case 'telemetry_delta':
          if (this.snapshot) {
            const merged = mergeTelemetryDelta(this.snapshot, frame)
            if (merged.applied) {
              this.snapshot = merged.snapshot
            } else if (merged.needsResync && !this.refreshPromise) {
              void this.refresh().catch(() => undefined)
            }
          }
          for (const listener of this.telemetryDeltaListeners) {
            listener(frame)
          }
          return
        case 'command_settled': {
          if (frame.snapshot) {
            this.applySnapshot(frame.snapshot)
          }
          const waiter = this.pendingSettlements.get(frame.settlement.request_id)
          if (waiter) {
            this.pendingSettlements.delete(frame.settlement.request_id)
            waiter.resolve(frame)
          }
          for (const listener of this.commandSettledListeners) {
            listener(frame)
          }
          return
        }
      }
    }

    if (isValidWorkerDiagnosticPush(frame)) {
      if (frame.kind === 'device_event') {
        for (const listener of this.deviceEventListeners) {
          listener(frame)
        }
      } else if (frame.kind === 'warning') {
        for (const listener of this.warningListeners) {
          listener(frame)
        }
      }
    }
  }

  private handleResponse(response: WorkerResponse): void {
    const pending = this.pendingRequests.get(response.id)
    if (!pending) return
    this.pendingRequests.delete(response.id)
    clearTimeout(pending.timer)

    if (response.ok) {
      pending.resolve(response.result)
    } else {
      const errPayload = response.error as WorkerExtendedErrorPayload
      pending.reject(UtilityRuntimeError.fromPayload(errPayload))
    }
  }

  private validateHealthSummary(health: UtilityRuntimeHealthSummary): void {
    if (!health || typeof health !== 'object') {
      throw new UtilityRuntimeError({
        code: 'RUNTIME_SCHEMA_INCOMPATIBLE',
        stage: 'runtime',
        message: 'runtime_schema_incompatible: missing health summary object'
      })
    }
    if (health.runtime_api_schema_version !== 1) {
      throw new UtilityRuntimeError({
        code: 'RUNTIME_SCHEMA_INCOMPATIBLE',
        stage: 'runtime',
        message: `runtime_schema_incompatible: expected api schema 1, received ${String(health.runtime_api_schema_version)}`
      })
    }
    if (typeof health.runtime_version !== 'string' || !RUNTIME_VERSION_PATTERN.test(health.runtime_version)) {
      throw new UtilityRuntimeError({
        code: 'RUNTIME_SCHEMA_INCOMPATIBLE',
        stage: 'runtime',
        message: `runtime_schema_incompatible: invalid runtime version ${String(health.runtime_version)}`
      })
    }
    if (health.ready !== true) {
      throw new UtilityRuntimeError({
        code: 'RUNTIME_SCHEMA_INCOMPATIBLE',
        stage: 'runtime',
        message: `runtime_schema_incompatible: expected ready=true, received ${String(health.ready)}`
      })
    }
  }

  private acceptSnapshot(candidate: RuntimeSnapshot): boolean {
    if (!candidate?.runtime || typeof candidate.runtime.sequence !== 'number') return false
    if (!this.snapshot) return true
    if (candidate.runtime.sequence < this.snapshot.runtime.sequence) return false
    const candidateRev = candidate.activity?.activity_revision
    const currentRev = this.snapshot.activity?.activity_revision
    if (
      candidate.runtime.sequence === this.snapshot.runtime.sequence &&
      typeof candidateRev === 'number' &&
      typeof currentRev === 'number' &&
      candidateRev < currentRev
    ) {
      return false
    }
    return true
  }

  private rejectAllPending(error: Error): void {
    for (const [id, pending] of this.pendingRequests.entries()) {
      clearTimeout(pending.timer)
      this.pendingRequests.delete(id)
      pending.reject(error)
    }
    for (const [id, waiter] of this.pendingSettlements.entries()) {
      this.pendingSettlements.delete(id)
      waiter.reject(error)
    }
  }
}
