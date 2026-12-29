import type { CatalogSegment, CreateSegmentActivityIntent } from '../shared/segmentContracts'
import type { ActivityResult, ActivityState, CatalogWorkout, CreateActivityIntent, HistoryRecord, OwnerScope, RuntimePublicStatus, RuntimeSnapshot } from '../shared/contracts'
import type { TelemetryDelta } from '../shared/runtimeBridge'
import type { ShutdownFacts, UtilityRuntimeSessionHandle, UtilityRuntimeSupervisor } from './utilityRuntimeSupervisor'

import { isActivityId, type ActivityResultStore, type RecoveredRecordingFact } from './activityResultStore'
import { isIsoDate, object } from './localJson'

export function isActivityStateActive(state: ActivityState | null): boolean {
  return state !== null && state !== 'ended'
}

export const activityStateOf = (snapshot: RuntimeSnapshot | null): ActivityState | null =>
  (snapshot?.activity?.state ?? null) as ActivityState | null

function sessionId(snapshot: RuntimeSnapshot | null) {
  const id = object(snapshot?.diagnostics)?.session_id
  return isActivityId(id) ? id : null
}

const now = () => new Date().toISOString()
type ArchiveClient = {
  currentSnapshot(): RuntimeSnapshot | null
  createActivity(
    intent: CreateActivityIntent,
    resolveWorkout: () => CatalogWorkout,
    onCreated: (snapshot: RuntimeSnapshot) => void,
    ownerScope?: OwnerScope,
    riderWeightKg?: number
  ): Promise<RuntimeSnapshot>
  refresh(): Promise<RuntimeSnapshot>
  result(): Promise<ActivityResult>
}

export type HostRuntimeClient = {
  handshake(): Promise<RuntimePublicStatus>
  getGenerationId?(): string
  onSnapshot(listener: (snapshot: RuntimeSnapshot) => void): () => void
  onTelemetryDelta?(listener: (delta: TelemetryDelta) => void): () => void
  startEvents(onLost: (error: Error) => void): void
  scan?(): Promise<RuntimeSnapshot>
  recoverRecordings?(): Promise<{ recovered: RecoveredRecordingFact[] }>
  retire(): void
}

export type HostSupervisor<TConnection = UtilityRuntimeSessionHandle> = {
  start(): Promise<TConnection>
  stop(totalBudgetMs?: number): Promise<ShutdownFacts | undefined>
  getConnection(): TConnection | null
}

export function adaptUtilitySupervisorForHost(
  supervisor: UtilityRuntimeSupervisor
): HostSupervisor<UtilityRuntimeSessionHandle> {
  return {
    start: () => supervisor.start(),
    stop: async (totalBudgetMs?: number) => {
      const result = await supervisor.stop(totalBudgetMs !== undefined ? { totalBudgetMs } : undefined)
      return result.facts
    },
    getConnection: () => {
      const port = supervisor.getPort()
      const addonInfo = supervisor.getAddonInfo()
      if (!port || !addonInfo) return null
      return {
        port,
        generationId: supervisor.getGenerationId(),
        addonInfo
      }
    }
  }
}

export class HostStatusProjector {
  private preserved: RuntimePublicStatus | null = null

  constructor(private readonly publish: (status: RuntimePublicStatus) => void) {}

  host(status: RuntimePublicStatus): void {
    this.publish(status)
  }

  preserve(status: RuntimePublicStatus): void {
    this.preserved = status
    this.publish(status)
  }

  supervisor(status: RuntimePublicStatus): void {
    if (status.state === 'ready') return
    if (this.preserved && status.state === 'stopped') return
    this.publish(status)
  }

  clearPreserved(): void {
    this.preserved = null
  }
}

export async function startRuntimeHost<
  T extends HostRuntimeClient,
  TConnection = UtilityRuntimeSessionHandle
>(options: {
  supervisor: HostSupervisor<TConnection>
  generationId: string
  createClient: (connection: TConnection, generationId: string) => T
  status: HostStatusProjector
  onSnapshot: (snapshot: RuntimeSnapshot) => void
  onTelemetryDelta?: (delta: TelemetryDelta) => void
  onClient: (client: T | null) => void
  onRecovered?: (entries: RecoveredRecordingFact[]) => Promise<void> | void
  safeExitBudgetMs?: number
}): Promise<T | null> {
  options.status.clearPreserved()
  let client: T | null = null
  try {
    const connection = await options.supervisor.start()
    client = options.createClient(connection, options.generationId)
    options.onClient(client)
    client.onSnapshot(options.onSnapshot)
    if (options.onTelemetryDelta && client.onTelemetryDelta) {
      client.onTelemetryDelta(options.onTelemetryDelta)
    }
    const ready = await client.handshake()
    const readyStatus = {
      ...ready,
      runtimeGenerationId: ready.runtimeGenerationId ?? options.generationId
    }
    options.status.host(readyStatus)
    if (client.recoverRecordings) {
      try {
        const result = await client.recoverRecordings()
        if (result?.recovered?.length && options.onRecovered) {
          await options.onRecovered(result.recovered)
        }
      } catch {
        // Startup FIT WAL recovery failures must never prevent normal training startup.
      }
    }
    client.startEvents((error) => {
      options.status.host({
        state: 'lost',
        detail: error.message,
        runtimeGenerationId: client?.getGenerationId?.() ?? options.generationId
      })
    })
    return client
  } catch (error) {
    client?.retire()
    options.onClient(null)
    const detail = error instanceof Error ? error.message : String(error)
    const rawCode =
      error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string'
        ? (error as { code: string }).code.trim()
        : ''
    const incompatible = detail.includes('runtime_schema_incompatible')
    const terminal: RuntimePublicStatus = incompatible
      ? {
          state: 'incompatible',
          code: 'runtime_schema_incompatible',
          detail,
          runtimeGenerationId: options.generationId
        }
      : {
          state: 'failed',
          ...(rawCode.length > 0 ? { code: rawCode } : {}),
          detail,
          runtimeGenerationId: options.generationId
        }
    if (incompatible) options.status.preserve(terminal)
    if (options.supervisor.getConnection()) {
      try {
        await options.supervisor.stop(options.safeExitBudgetMs ?? 5_000)
      } catch (stopError) {
        terminal.detail = `${detail}; safe exit failed: ${String(stopError)}`
      }
    }
    if (incompatible) options.status.preserve(terminal)
    else options.status.host(terminal)
    return null
  }
}

/** Locks local ownership at acceptance, independently of subsequent identity snapshots. */
export class ActivityArchive {
  private active: {
    ownerScope: OwnerScope
    workout: HistoryRecord['workout']
    workoutDefinition: CatalogWorkout | null
    segment?: HistoryRecord['segment']
    setup: HistoryRecord['setup']
    previousId: string | null
    activityId: string | null
    startedAt: string | null
    acceptedAt: string
    seenState: ActivityState | null
    closeout: Promise<void> | null
    fallbackReason: string | null
  } | null = null
  private creating = false

  constructor(private readonly options: {
    store: ActivityResultStore
    currentOwner(): OwnerScope
    currentAccountScopeEpoch(): number
    currentRiderWeightKg?(): Promise<number>
    publish(channel: string, value: unknown): void
  }) {}

  get activeActivityOwnerScope() { return this.active?.ownerScope ?? null }

  get activeActivityId() { return this.active?.activityId ?? null }

  pinnedWorkout(id: string): CatalogWorkout | null {
    return this.active?.activityId === id ? structuredClone(this.active.workoutDefinition) : null
  }

  isActive(state: ActivityState | null) {
    return this.creating || (this.active !== null && this.active.closeout === null) || isActivityStateActive(state)
  }

  async create(intent: CreateActivityIntent, workout: CatalogWorkout, client: ArchiveClient) {
    return this.createWithOwner(intent.accountScopeEpoch, workout, undefined, intent.setup, client,
      (created, scope, weight) => client.createActivity(intent, () => workout, created, scope,
        ...(weight === undefined ? [] : [weight] as const)))
  }

  async createSegment(intent: CreateSegmentActivityIntent, segment: CatalogSegment,
    client: Pick<ArchiveClient, 'currentSnapshot' | 'refresh' | 'result'> & {
      createSegmentActivity(intent: CreateSegmentActivityIntent, segment: CatalogSegment,
        onCreated: (snapshot: RuntimeSnapshot) => void, scope: OwnerScope, weight?: number, pairedSegment?: CatalogSegment): Promise<RuntimeSnapshot>
    }, pairedSegment?: CatalogSegment) {
    const { id, name, revision, contentHash, metrics: { distanceMeters, totalAscentMeters, avgGradePercent, climbCategory } } = segment
    return this.createWithOwner(intent.accountScopeEpoch, null,
      { id, name, revision, contentHash, distanceMeters, totalAscentMeters, avgGradePercent, climbCategory },
      { baselineFtpWatts: intent.baselineFtpWatts, intensityPercent: 100, globalControlMode: intent.mode },
      client, (created, scope, weight) => client.createSegmentActivity(intent, segment, created, scope, weight,
        ...(pairedSegment ? [pairedSegment] as const : [])))
  }

  private async createWithOwner(epoch: number, workout: CatalogWorkout | null, segment: HistoryRecord['segment'],
    setup: HistoryRecord['setup'], client: Pick<ArchiveClient, 'currentSnapshot' | 'refresh' | 'result'>,
    start: (created: (snapshot: RuntimeSnapshot) => void, scope: OwnerScope, weight?: number) => Promise<RuntimeSnapshot>) {
    const route = (segment ?? workout)!
    if (this.creating || (this.active && !this.active.closeout && this.active.activityId)) throw new Error('ACTIVITY_IN_PROGRESS')
    if (epoch !== this.options.currentAccountScopeEpoch()) {
      throw Object.assign(new Error('ACCOUNT_SCOPE_CHANGED'), { code: 'ACCOUNT_SCOPE_CHANGED' })
    }
    const ownerScope = this.options.currentOwner()
    this.creating = true
    try {
      await this.active?.closeout
      let riderWeightKg: number | undefined
      if (this.options.currentRiderWeightKg) {
        riderWeightKg = await this.options.currentRiderWeightKg()
        if (epoch !== this.options.currentAccountScopeEpoch() || ownerScope !== this.options.currentOwner()) {
          throw Object.assign(new Error('ACCOUNT_SCOPE_CHANGED'), { code: 'ACCOUNT_SCOPE_CHANGED' })
        }
      }
      this.active = { ownerScope, workoutDefinition: workout, workout: { id: route.id, name: route.name, revision: route.revision },
        segment,
        setup: { ...setup }, previousId: sessionId(client.currentSnapshot()), activityId: null,
        startedAt: null, acceptedAt: now(), seenState: null, closeout: null, fallbackReason: null }
      try {
        const snapshot = await start(created => this.observe(created, client), ownerScope, riderWeightKg)
        this.observe(snapshot, client)
        return snapshot
      } catch (error) {
        // POST /activities may have succeeded even when /activities/start failed.
        if (!this.active?.activityId) {
          try { this.observe(await client.refresh(), client) } catch {}
        }
        if (this.active && !this.active.activityId) this.active = null
        throw error
      }
    } finally { this.creating = false }
  }

  observe(snapshot: RuntimeSnapshot, client: Pick<ArchiveClient, 'result'>) {
    const active = this.active
    const id = sessionId(snapshot)
    const state = activityStateOf(snapshot)
    if (!active || !state || !id || id === active.previousId || (active.activityId && active.activityId !== id)) return
    active.activityId = id
    active.seenState = state
    if (state === 'running') active.startedAt ??= now()
    if (state === 'ended') this.close('ended', typeof snapshot.activity?.end_reason === 'string'
      ? snapshot.activity.end_reason : 'activity_result_unavailable', () => client.result())
  }

  fallback(expectedId: string | null, reason = 'desktop_end_fallback') {
    if (!this.active?.activityId || (expectedId !== null && this.active.activityId !== expectedId)) return
    this.active.fallbackReason = reason
    return this.close(this.active.seenState === 'ended' ? 'ended' : 'unconfirmed', reason)
  }

  private close(endState: HistoryRecord['endState'], endReason: string, resultPromise?: () => Promise<ActivityResult>) {
    const active = this.active
    if (!active?.activityId) return
    if (active.closeout) return active.closeout
    const activityId = active.activityId
    const endedAt = now()
    const base = { activityId, ownerScope: active.ownerScope, workout: active.workout, ...(active.segment ? { segment: active.segment } : {}), setup: active.setup,
      createdAt: active.acceptedAt, startedAt: active.startedAt, endedAt, endReason, endState, savedAt: endedAt }
    const persist = async () => {
      let record: HistoryRecord = { ...base, recordKind: 'desktop_fallback_incomplete', controlSafe: false }
      if (resultPromise) {
        try {
          const result = await resultPromise()
          const timing = object(result.timing)
          if (!active.fallbackReason && result.activityId === activityId && result.schemaVersion === 1 && isIsoDate(timing?.endedAt)) {
            record = { ...base, recordKind: 'complete', result, endedAt: timing.endedAt,
              startedAt: isIsoDate(timing.startedAt) ? timing.startedAt : null,
              endReason: typeof timing.endReason === 'string' ? timing.endReason : endReason,
              controlSafe: object(result.closeout)?.controlSafe === true }
          }
        } catch {}
      }
      if (active.fallbackReason && record.recordKind === 'desktop_fallback_incomplete') {
        record = { ...record, endReason: active.fallbackReason }
      }
      const error = await this.options.store.save(record)
      if (this.options.currentOwner() === active.ownerScope) {
        this.options.publish('history:updated', { activityId })
        if (error) this.options.publish('history:persist-error', error)
      } else if (error) {
        // Current ResultPage still represents this ride even if identity changed during it.
        this.options.publish('history:persist-error', error)
      }
    }
    active.closeout = persist().finally(() => { if (this.active === active) this.active = null })
    return active.closeout
  }
}
