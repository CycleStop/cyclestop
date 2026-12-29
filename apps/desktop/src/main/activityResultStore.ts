import { unlink } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  HistoryDeleteResult,
  HistoryPage,
  HistoryPersistError,
  HistoryRecord,
  HistorySummary,
  OwnerScope
} from '../shared/contracts'
import { isIsoDate, object, readLocalJson, writeLocalJson } from './localJson'
import { ownerDirectory } from './ownerScope'

// Runtime-generated UUIDs. Reserve all other names, including index.json.
export const isActivityId = (id: unknown): id is string =>
  typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)

export type RecoveredRecordingFact = {
  status: 'recovered' | 'already_finalized' | 'incomplete' | 'failed'
  owner_scope: string
  activity_id: string
  sha256?: string
  size_bytes?: number
  record_count?: number
  started_at?: string | null
  ended_at?: string | null
  total_elapsed_seconds?: number
  total_timer_seconds?: number
  end_reason?: string
  reason?: string
  workout?: { id?: unknown; name?: unknown; revision?: unknown } | null
  setup?: {
    baselineFtpWatts?: unknown
    intensityPercent?: unknown
    globalControlMode?: unknown
  } | null
  created_at?: string | null
}

function isOwnerScope(value: unknown): value is OwnerScope {
  return value === 'guest' || (typeof value === 'string' && /^user:[0-9a-f]{64}$/.test(value))
}

function summary(record: HistoryRecord): HistorySummary {
  const { activityId, recordKind, workout, startedAt, endedAt, endReason, controlSafe } = record
  return { activityId, recordKind, workout, ...(record.segment ? { segment: record.segment } : {}), startedAt, endedAt, endReason, controlSafe }
}

const RECENTLY_DELETED_LIMIT = 256

export type DeleteActivityOptions = {
  isUploading?: () => boolean
  isRecording?: () => boolean
  isOwnerCurrent?: () => boolean
}

export class ActivityResultStore {
  private memory = new Map<OwnerScope, Map<string, HistoryRecord>>()
  private pending = new Map<OwnerScope, Promise<void>>()
  private errors = new Map<OwnerScope, HistoryPersistError>()
  private recentlyDeleted = new Set<string>()
  constructor(private readonly root: string) {}

  private dir(scope: OwnerScope) { return join(ownerDirectory(this.root, scope), 'activity-results') }

  private deletedKey(scope: OwnerScope, id: string) { return `${scope}|${id}` }

  private markDeleted(scope: OwnerScope, id: string) {
    const key = this.deletedKey(scope, id)
    this.recentlyDeleted.delete(key)
    this.recentlyDeleted.add(key)
    if (this.recentlyDeleted.size > RECENTLY_DELETED_LIMIT) {
      const oldest = this.recentlyDeleted.values().next().value
      if (oldest) this.recentlyDeleted.delete(oldest)
    }
  }

  private async index(scope: OwnerScope): Promise<HistorySummary[]> {
    const value = await readLocalJson(join(this.dir(scope), 'index.json'))
    return Array.isArray(value) ? value.filter(item => isActivityId(item?.activityId) && isIsoDate(item?.endedAt)) : []
  }

  async list(scope: OwnerScope, cursor?: unknown): Promise<HistoryPage> {
    if (cursor !== undefined && !isActivityId(cursor)) throw new Error('INVALID_HISTORY_CURSOR')
    const records = await this.index(scope)
    const byId = new Map(records.map(item => [item.activityId, item]))
    for (const [id, record] of this.memory.get(scope) ?? []) byId.set(id, summary(record))
    const sorted = [...byId.values()].sort((a, b) => Date.parse(b.endedAt) - Date.parse(a.endedAt)
      || a.activityId.localeCompare(b.activityId))
    const cursorIndex = cursor === undefined ? -1 : sorted.findIndex(item => item.activityId === cursor)
    const start = cursor !== undefined && cursorIndex < 0 ? sorted.length : cursorIndex + 1
    const items = sorted.slice(start, start + 25)
    return { items, nextCursor: start + items.length < sorted.length ? items.at(-1)!.activityId : null,
      lastPersistError: this.errors.get(scope) ?? null }
  }

  async get(scope: OwnerScope, id: unknown): Promise<HistoryRecord | null> {
    if (!isActivityId(id)) throw new Error('INVALID_ACTIVITY_ID')
    const inMemory = this.memory.get(scope)?.get(id)
    if (inMemory) return inMemory
    const value = object(await readLocalJson(join(this.dir(scope), id + '.json')))
    return value?.activityId === id && value.ownerScope === scope &&
      (value.recordKind === 'complete' || value.recordKind === 'desktop_fallback_incomplete') ? value as HistoryRecord : null
  }

  async save(record: HistoryRecord): Promise<HistoryPersistError | null> {
    const { ownerScope, activityId } = record
    if (!isActivityId(activityId)) throw new Error('INVALID_ACTIVITY_ID')
    this.recentlyDeleted.delete(this.deletedKey(ownerScope, activityId))
    const dir = this.dir(ownerScope)
    const records = this.memory.get(ownerScope) ?? new Map()
    records.set(activityId, record)
    this.memory.set(ownerScope, records)
    const write = (this.pending.get(ownerScope)?.catch(() => {}) ?? Promise.resolve()).then(async () => {
      await writeLocalJson(join(dir, activityId + '.json'), record)
      const items = (await this.index(ownerScope)).filter(item => item.activityId !== activityId)
      items.push(summary(record))
      items.sort((a, b) => Date.parse(b.endedAt) - Date.parse(a.endedAt) || a.activityId.localeCompare(b.activityId))
      await writeLocalJson(join(dir, 'index.json'), items)
      if (records.get(activityId) === record) records.delete(activityId)
      if (records.size === 0) this.memory.delete(ownerScope)
      if (this.errors.get(ownerScope)?.activityId === activityId) this.errors.delete(ownerScope)
    })
    this.pending.set(ownerScope, write)
    try { await write; return null } catch {
      const error = { activityId, code: 'HISTORY_PERSIST_FAILED' } as const
      this.errors.set(ownerScope, error)
      return error
    } finally {
      if (this.pending.get(ownerScope) === write) this.pending.delete(ownerScope)
    }
  }

  async saveRecovered(entry: RecoveredRecordingFact): Promise<boolean> {
    if (!isOwnerScope(entry.owner_scope) || !isActivityId(entry.activity_id)) return false
    if (entry.status !== 'recovered' && entry.status !== 'already_finalized' && entry.status !== 'incomplete') {
      return false
    }
    const existing = await this.get(entry.owner_scope, entry.activity_id)
    if (existing) return false

    const nowIso = new Date().toISOString()
    const createdAt = isIsoDate(entry.created_at) ? entry.created_at : nowIso
    const startedAt = isIsoDate(entry.started_at) ? entry.started_at : null
    const endedAt = isIsoDate(entry.ended_at) ? entry.ended_at : (startedAt ?? createdAt)
    const rawWorkout = object(entry.workout)
    const workout = {
      id: typeof rawWorkout?.id === 'string' && rawWorkout.id.length > 0 ? rawWorkout.id : 'recovered',
      revision: Number.isInteger(rawWorkout?.revision) && (rawWorkout?.revision as number) >= 1
        ? rawWorkout!.revision as number : 1,
      name: typeof rawWorkout?.name === 'string' && rawWorkout.name.length > 0
        ? rawWorkout.name : '已恢复的训练记录'
    }
    const rawSetup = object(entry.setup)
    const setup = {
      baselineFtpWatts: Number.isInteger(rawSetup?.baselineFtpWatts)
        && (rawSetup!.baselineFtpWatts as number) >= 100 && (rawSetup!.baselineFtpWatts as number) <= 500
        ? rawSetup!.baselineFtpWatts as number : 200,
      intensityPercent: Number.isInteger(rawSetup?.intensityPercent)
        && (rawSetup!.intensityPercent as number) >= 50 && (rawSetup!.intensityPercent as number) <= 125
        ? rawSetup!.intensityPercent as number : 100,
      globalControlMode: rawSetup?.globalControlMode === 'free_ride' ? 'free_ride' as const : 'erg' as const
    }
    const endReason = entry.status === 'incomplete'
      ? 'recovered_incomplete'
      : (typeof entry.end_reason === 'string' && entry.end_reason.length > 0 ? entry.end_reason : 'recovered_from_wal')

    const record: HistoryRecord = {
      activityId: entry.activity_id,
      ownerScope: entry.owner_scope,
      recordKind: 'desktop_fallback_incomplete',
      workout,
      setup,
      createdAt,
      startedAt,
      endedAt,
      savedAt: nowIso,
      endReason,
      controlSafe: false,
      endState: 'unconfirmed'
    }
    const err = await this.save(record)
    return err === null
  }

  /**
   * Idempotently and safely deletes a local activity record together with its
   * index entry, `.fit` file, `.fit.ready` marker, `.upload.json` sidecar, and
   * `.recording.ndjson` WAL (if any), while refusing in-flight upload or active
   * recording sessions.
   */
  async delete(
    scope: OwnerScope,
    id: unknown,
    options?: DeleteActivityOptions
  ): Promise<HistoryDeleteResult> {
    if (!isActivityId(id)) throw new Error('INVALID_ACTIVITY_ID')
    let outcome: HistoryDeleteResult = {
      status: 'not_found',
      activityId: id,
      code: 'ACTIVITY_NOT_FOUND',
      message: '未找到对应的本地活动记录。'
    }
    const work = (this.pending.get(scope)?.catch(() => {}) ?? Promise.resolve()).then(async () => {
      if (options?.isOwnerCurrent && !options.isOwnerCurrent()) {
        outcome = {
          status: 'blocked',
          activityId: id,
          code: 'LOCAL_OWNER_CHANGED',
          message: '账号范围已变更，删除操作已取消。'
        }
        return
      }
      if (options?.isRecording?.()) {
        outcome = {
          status: 'blocked',
          activityId: id,
          code: 'RECORDING_IN_PROGRESS',
          message: '该活动正在录制中，请先结束骑行后再删除。'
        }
        return
      }
      if (options?.isUploading?.()) {
        outcome = {
          status: 'blocked',
          activityId: id,
          code: 'UPLOAD_IN_PROGRESS',
          message: '该活动正在上传中，请等待上传完成后再删除。'
        }
        return
      }

      const dir = this.dir(scope)
      const memScope = this.memory.get(scope)
      const hadMemory = Boolean(memScope?.has(id))
      const indexItems = await this.index(scope)
      const hadIndex = indexItems.some(item => item.activityId === id)

      const candidateFiles = [
        `${id}.json`,
        `${id}.fit`,
        `${id}.fit.ready`,
        `${id}.upload.json`,
        `${id}.recording.ndjson`
      ]
      const removedFiles: string[] = []
      let removedJson = false
      let removedFit = false
      let unlinkFailed = false

      for (const fileName of candidateFiles) {
        try {
          await unlink(join(dir, fileName))
          removedFiles.push(fileName)
          if (fileName === `${id}.json`) removedJson = true
          if (fileName === `${id}.fit`) removedFit = true
        } catch (error) {
          const code = (error as NodeJS.ErrnoException | null)?.code
          if (code !== 'ENOENT') {
            unlinkFailed = true
          }
        }
      }

      if (hadMemory && memScope) {
        memScope.delete(id)
        if (memScope.size === 0) this.memory.delete(scope)
      }
      if (this.errors.get(scope)?.activityId === id) {
        this.errors.delete(scope)
      }

      if (hadIndex) {
        try {
          const remaining = indexItems.filter(item => item.activityId !== id)
          await writeLocalJson(join(dir, 'index.json'), remaining)
        } catch {
          outcome = {
            status: 'failed',
            activityId: id,
            code: 'DELETE_FAILED',
            message: '更新本地活动索引失败，请稍后重试。'
          }
          return
        }
      }

      if (unlinkFailed) {
        outcome = {
          status: 'failed',
          activityId: id,
          code: 'DELETE_FAILED',
          message: '删除本地文件失败，请检查文件占用或权限后重试。'
        }
        return
      }

      const removedRecord = hadMemory || hadIndex || removedJson
      if (removedRecord || removedFiles.length > 0) {
        this.markDeleted(scope, id)
        outcome = {
          status: 'deleted',
          activityId: id,
          removedRecord,
          removedFit,
          removedFiles
        }
        return
      }

      if (this.recentlyDeleted.has(this.deletedKey(scope, id))) {
        outcome = {
          status: 'already_deleted',
          activityId: id
        }
        return
      }

      outcome = {
        status: 'not_found',
        activityId: id,
        code: 'ACTIVITY_NOT_FOUND',
        message: '未找到对应的本地活动记录。'
      }
    })
    this.pending.set(scope, work)
    try {
      await work
      return outcome
    } finally {
      if (this.pending.get(scope) === work) this.pending.delete(scope)
    }
  }
}
