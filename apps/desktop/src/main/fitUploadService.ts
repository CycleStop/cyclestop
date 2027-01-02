import { platformOriginDefault, sessionSource } from '../shared/buildIdentity'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { atomicRenameWithRetry } from './platformPaths'
import type { FitUploadBlockedReason, FitUploadState, IdentityState, OwnerScope } from '../shared/contracts'
import { AccountHintClearError } from './accountHintStore'
import { isActivityId } from './activityResultStore'
import { isValidCloudActivityId, openExternalActivityDetail, validatePlatformOrigin } from './externalLinks'
import { inspectLocalFit, readReadyLocalFit } from './fitExportService'
import type { IdentityService } from './identityService'
import { canonicalUserId, isIsoDate, object, readLocalJson } from './localJson'
import { ownerDirectory, userScope } from './ownerScope'
import {
  buildPackSelectionAnalyticsPayload,
  type PackSelectionAnalyticsPayload,
  type PackSource
} from '../shared/openPacks'

export interface FitUploadPackSelectionInput {
  readonly skinId?: string | null
  readonly skinSource?: PackSource | null
  readonly hudId?: string | null
  readonly hudSource?: PackSource | null
}

export const FIT_UPLOAD_PATH = '/platform/api/v1/main/activity-fit-uploads'
export const FIT_UPLOAD_MAX_BYTES = 10 * 1024 * 1024 // 10 MiB (10,485,760 bytes)
export const FIT_UPLOAD_TIMEOUT_MS = 90_000
const RESPONSE_MAX_BYTES = 65_536
const SHA256_RE = /^[a-f0-9]{64}$/i
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type IdentityPort = Pick<
  IdentityService,
  'snapshot' | 'withAuthorization' | 'check' | 'invalidateOnlineSession' | 'platformAccessDenied' | 'subscribe'
>

type StoredEntry =
  | {
      targetOrigin: string
      userId: string
      status: 'uploading'
      startedAt: string
      fileSha256Prefix: string | null
      plannedWorkoutId?: string
    }
  | {
      targetOrigin: string
      userId: string
      status: 'uploaded'
      cloudActivityId: string
      fileSha256: string
      alreadyImported: boolean
      uploadedAt: string
      plannedWorkoutId?: string
    }
  | {
      targetOrigin: string
      userId: string
      status: 'failed'
      code: string
      message: string
      retryable: boolean
      requestId: string | null
      fileSha256Prefix: string | null
      updatedAt: string
      plannedWorkoutId?: string
    }

type SidecarDocument = {
  version: 1
  activityId: string
  ownerScope: OwnerScope
  entries: Record<string, StoredEntry>
}

type InFlightUpload = {
  key: string
  activityId: string
  ownerScope: OwnerScope
  userId: string
  epoch: number
  targetOrigin: string
  controller: AbortController
  promise: Promise<FitUploadState>
}

const NON_RETRYABLE_MESSAGES: Record<string, string> = {
  INVALID_REQUEST: '上传请求参数无效，请离线导出 FIT 文件后在主站网页端上传。',
  PAYLOAD_TOO_LARGE: 'FIT 文件超过 10 MiB 限制，无法上传。',
  FIT_INVALID: 'FIT 文件格式校验未通过，本地原件已保留，可离线导出检查。',
  FIT_ENCODING_UNSUPPORTED: 'FIT 编码格式暂不受平台支持，本地原件已保留，可离线导出。',
  FIT_MULTISESSION_UNSUPPORTED: '暂不支持多 Session 的 FIT 文件上传，本地原件已保留。',
  FIT_SUMMARY_MISSING: 'FIT 文件缺少活动摘要信息，无法导入，本地原件已保留。',
  UNSUPPORTED_SPORT: '当前活动运动类型暂不支持导入 CycleStop。',
  TIME_REVIEW_REQUIRED: '活动时间异常，平台要求人工复核；可先导出 FIT 文件在主站检查。'
}

const RETRYABLE_MESSAGES: Record<string, string> = {
  STORAGE_UNAVAILABLE: '平台对象存储暂时不可用，本地 FIT 文件已保留，请稍后重试。',
  DEPENDENCY_UNAVAILABLE: '平台依赖服务暂时不可用，本地 FIT 文件已保留，请稍后重试。'
}

export function sanitizeUploadTitle(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const cleaned = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 120)
  return cleaned.length > 0 ? cleaned : undefined
}

export function sanitizePlannedWorkoutId(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value !== 'string') throw new Error('INVALID_PLANNED_WORKOUT_ID')
  const trimmed = value.trim()
  if (!UUID_RE.test(trimmed)) throw new Error('INVALID_PLANNED_WORKOUT_ID')
  return trimmed.toLowerCase()
}

function parseOptionalStoredPlannedWorkoutId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return UUID_RE.test(trimmed) ? trimmed.toLowerCase() : undefined
}

function entryKey(targetOrigin: string, userId: string): string {
  return `${targetOrigin}|${userId}`
}

function sidecarPath(root: string, scope: OwnerScope, activityId: string): string {
  return join(ownerDirectory(root, scope), 'activity-results', `${activityId}.upload.json`)
}

async function writeAtomicFsyncJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const tempPath = `${path}.${randomUUID()}.tmp`
  const payload = Buffer.from(JSON.stringify(value), 'utf8')
  let handle: Awaited<ReturnType<typeof open>> | null = null
  try {
    handle = await open(tempPath, 'wx', 0o600)
    await handle.writeFile(payload)
    await handle.sync()
    await handle.close()
    handle = null
    await atomicRenameWithRetry(tempPath, path)
  } finally {
    if (handle) await handle.close().catch(() => {})
    await unlink(tempPath).catch(() => {})
  }
}

function parseStoredEntry(raw: unknown): StoredEntry | null {
  const item = object(raw)
  if (!item || typeof item.targetOrigin !== 'string' || !canonicalUserId(item.userId)) return null
  const plannedWorkoutId = parseOptionalStoredPlannedWorkoutId(item.plannedWorkoutId)
  if (item.status === 'uploading' && isIsoDate(item.startedAt)) {
    return {
      targetOrigin: item.targetOrigin,
      userId: item.userId,
      status: 'uploading',
      startedAt: item.startedAt,
      fileSha256Prefix: typeof item.fileSha256Prefix === 'string' ? item.fileSha256Prefix.slice(0, 16) : null,
      ...(plannedWorkoutId ? { plannedWorkoutId } : {})
    }
  }
  if (
    item.status === 'uploaded' &&
    isValidCloudActivityId(item.cloudActivityId) &&
    typeof item.fileSha256 === 'string' &&
    SHA256_RE.test(item.fileSha256) &&
    typeof item.alreadyImported === 'boolean' &&
    isIsoDate(item.uploadedAt)
  ) {
    return {
      targetOrigin: item.targetOrigin,
      userId: item.userId,
      status: 'uploaded',
      cloudActivityId: item.cloudActivityId,
      fileSha256: item.fileSha256.toLowerCase(),
      alreadyImported: item.alreadyImported,
      uploadedAt: item.uploadedAt,
      ...(plannedWorkoutId ? { plannedWorkoutId } : {})
    }
  }
  if (
    item.status === 'failed' &&
    typeof item.code === 'string' &&
    typeof item.message === 'string' &&
    typeof item.retryable === 'boolean' &&
    isIsoDate(item.updatedAt)
  ) {
    return {
      targetOrigin: item.targetOrigin,
      userId: item.userId,
      status: 'failed',
      code: item.code,
      message: item.message,
      retryable: item.retryable,
      requestId: typeof item.requestId === 'string' ? item.requestId.slice(0, 128) : null,
      fileSha256Prefix: typeof item.fileSha256Prefix === 'string' ? item.fileSha256Prefix.slice(0, 16) : null,
      updatedAt: item.updatedAt,
      ...(plannedWorkoutId ? { plannedWorkoutId } : {})
    }
  }
  return null
}

async function readSidecar(root: string, scope: OwnerScope, activityId: string): Promise<SidecarDocument> {
  const raw = object(await readLocalJson(sidecarPath(root, scope, activityId)))
  const entries: Record<string, StoredEntry> = {}
  if (raw?.version === 1 && raw.activityId === activityId && raw.ownerScope === scope) {
    const rawEntries = object(raw.entries)
    if (rawEntries) {
      for (const [key, value] of Object.entries(rawEntries)) {
        const parsed = parseStoredEntry(value)
        if (parsed && entryKey(parsed.targetOrigin, parsed.userId) === key) {
          entries[key] = parsed
        }
      }
    }
  }
  return { version: 1, activityId, ownerScope: scope, entries }
}

async function readBoundedJson(response: Response): Promise<{ okJson: boolean; body: Record<string, unknown> | null }> {
  const contentLength = Number(response.headers.get('content-length'))
  if (Number.isFinite(contentLength) && contentLength > RESPONSE_MAX_BYTES) {
    void response.body?.cancel().catch(() => {})
    return { okJson: false, body: null }
  }
  const reader = response.body?.getReader()
  if (!reader) return { okJson: false, body: null }
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > RESPONSE_MAX_BYTES) return { okJson: false, body: null }
      chunks.push(value)
    }
    const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size))
    const parsed = object(JSON.parse(text))
    return parsed ? { okJson: true, body: parsed } : { okJson: false, body: null }
  } catch {
    return { okJson: false, body: null }
  } finally {
    void reader.cancel().catch(() => {})
  }
}

function extractRequestId(response: Response): string | null {
  const raw = response.headers.get('x-cs-request-id') ?? response.headers.get('x-request-id')
  if (!raw) return null
  const trimmed = raw.trim()
  return trimmed.length > 0 ? trimmed.slice(0, 128) : null
}

function extractErrorCode(body: Record<string, unknown> | null): string | null {
  const nested = object(body?.error)
  const code = nested?.code ?? body?.code
  return typeof code === 'string' && code.trim().length > 0 ? code.trim() : null
}

function parseCloudActivityId(value: unknown): string | null {
  if (typeof value === 'string' && isValidCloudActivityId(value)) return value
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) {
    const str = String(value)
    return isValidCloudActivityId(str) ? str : null
  }
  return null
}

function projectEntry(activityId: string, entry: StoredEntry): FitUploadState {
  if (entry.status === 'uploading') {
    return {
      activityId,
      status: 'uploading',
      targetOrigin: entry.targetOrigin,
      startedAt: entry.startedAt,
      fileSha256Prefix: entry.fileSha256Prefix
    }
  }
  if (entry.status === 'uploaded') {
    return {
      activityId,
      status: 'uploaded',
      targetOrigin: entry.targetOrigin,
      cloudActivityId: entry.cloudActivityId,
      fileSha256: entry.fileSha256,
      alreadyImported: entry.alreadyImported,
      uploadedAt: entry.uploadedAt
    }
  }
  return {
    activityId,
    status: 'failed',
    targetOrigin: entry.targetOrigin,
    code: entry.code,
    message: entry.message,
    retryable: entry.retryable,
    requestId: entry.requestId,
    fileSha256Prefix: entry.fileSha256Prefix,
    updatedAt: entry.updatedAt
  }
}

/**
 * User-initiated direct FIT upload service (B4).
 * Never auto-uploads on ride end, startup recovery, login, or account switch.
 */
export class FitUploadService {
  private identity: IdentityPort | null = null
  private origin: URL | null = null
  private allowLoopback = false
  private unsubscribe?: () => void
  private stopping = false
  private readonly inFlight = new Map<string, InFlightUpload>()
  private readonly writeLocks = new Map<string, Promise<void>>()

  constructor(private readonly options: {
    root: string
    community?: boolean
    canUpload?(): boolean
    currentOwner(): OwnerScope
    resolvePackSelection?: () =>
      | FitUploadPackSelectionInput
      | PackSelectionAnalyticsPayload
      | null
      | undefined
      | Promise<FitUploadPackSelectionInput | PackSelectionAnalyticsPayload | null | undefined>
    fetch?: typeof fetch
    timeoutMs?: number
    openExternal?(url: string): Promise<void>
    publish(state: FitUploadState): void
    diagnostic?(code: string): void
    logger?: {
      info(event: string, data?: Record<string, unknown>): void
      warn(event: string, data?: Record<string, unknown>): void
    }
  }) {}

  connect(identity: IdentityPort, coreOrigin: string, allowLoopback: boolean): void {
    this.disconnect()
    this.origin = validatePlatformOrigin(coreOrigin, allowLoopback)
    this.allowLoopback = allowLoopback
    this.identity = identity
    this.stopping = false
    let lastScopeKey = this.identityScopeKey(identity.snapshot())
    this.unsubscribe = identity.subscribe(state => {
      const nextKey = this.identityScopeKey(state)
      if (nextKey !== lastScopeKey) {
        lastScopeKey = nextKey
        // Immediately abort any in-flight uploads whose identity/epoch is no longer current.
        this.abortStaleInFlight(state)
      }
    })
  }

  disconnect(): void {
    this.unsubscribe?.()
    this.unsubscribe = undefined
    this.identity = null
  }

  async stop(): Promise<void> {
    this.stopping = true
    const pending: Promise<unknown>[] = []
    for (const item of this.inFlight.values()) {
      item.controller.abort()
      pending.push(item.promise.catch(() => {}))
    }
    this.disconnect()
    await Promise.allSettled(pending)
    await Promise.allSettled([...this.writeLocks.values()])
  }

  get targetOrigin(): string {
    return this.origin?.origin ?? platformOriginDefault
  }

  isUploading(scope: OwnerScope, activityId: string): boolean {
    for (const item of this.inFlight.values()) {
      if (item.ownerScope === scope && item.activityId === activityId) {
        return true
      }
    }
    return false
  }

  private identityScopeKey(state: IdentityState): string {
    return JSON.stringify([state.status, state.epoch, state.user?.id ?? null])
  }

  private abortStaleInFlight(state: IdentityState): void {
    for (const item of this.inFlight.values()) {
      if (
        state.status !== 'ready' ||
        state.epoch !== item.epoch ||
        state.user?.id !== item.userId ||
        this.options.currentOwner() !== item.ownerScope
      ) {
        item.controller.abort()
      }
    }
  }

  private async serializeSidecarWrite(
    scope: OwnerScope,
    activityId: string,
    mutate: (doc: SidecarDocument) => void
  ): Promise<void> {
    const lockKey = `${scope}|${activityId}`
    const prev = this.writeLocks.get(lockKey)?.catch(() => {}) ?? Promise.resolve()
    const work = prev.then(async () => {
      const doc = await readSidecar(this.options.root, scope, activityId)
      mutate(doc)
      await writeAtomicFsyncJson(sidecarPath(this.options.root, scope, activityId), doc)
    })
    this.writeLocks.set(lockKey, work)
    try {
      await work
    } finally {
      if (this.writeLocks.get(lockKey) === work) this.writeLocks.delete(lockKey)
    }
  }

  private resolveAccountContext(): {
    owner: OwnerScope
    userId: string | null
    ready: boolean
    epoch: number
    blockedReason: FitUploadBlockedReason | null
  } {
    const owner = this.options.currentOwner()
    const state = this.identity?.snapshot()
    if (owner === 'guest') {
      return { owner, userId: null, ready: false, epoch: state?.epoch ?? 0, blockedReason: 'GUEST_RECORD' }
    }
    const readyUserId = state?.status === 'ready' && canonicalUserId(state.user?.id) ? state.user!.id : null
    const hintUserId = state?.status === 'unavailable' && canonicalUserId(state.offlineAccountHint?.userId)
      ? state.offlineAccountHint!.userId : null
    const userId = readyUserId ?? hintUserId
    if (!readyUserId) {
      return { owner, userId, ready: false, epoch: state?.epoch ?? 0, blockedReason: 'IDENTITY_NOT_READY' }
    }
    if (userScope(readyUserId) !== owner) {
      return { owner, userId: readyUserId, ready: false, epoch: state!.epoch, blockedReason: 'OWNER_MISMATCH' }
    }
    return { owner, userId: readyUserId, ready: true, epoch: state!.epoch, blockedReason: null }
  }

  async getStatus(activityId: unknown): Promise<FitUploadState> {
    if (!isActivityId(activityId)) throw new Error('INVALID_ACTIVITY_ID')
    const targetOrigin = this.targetOrigin
    const ctx = this.resolveAccountContext()
    const fitStatus = await inspectLocalFit(this.options.root, ctx.owner, activityId)
    if (this.options.currentOwner() !== ctx.owner) throw new Error('LOCAL_OWNER_CHANGED')

    if (ctx.ready && this.options.canUpload?.() === false) {
      return { activityId, status: 'not_uploaded', targetOrigin, canUpload: false, blockedReason: 'UPLOAD_NOT_GRANTED' }
    }
    if (!ctx.userId || ctx.owner === 'guest') {
      return {
        activityId,
        status: 'not_uploaded',
        targetOrigin,
        canUpload: false,
        blockedReason: fitStatus.available ? ctx.blockedReason : (ctx.owner === 'guest' ? 'GUEST_RECORD' : 'FIT_NOT_AVAILABLE')
      }
    }

    const key = entryKey(targetOrigin, ctx.userId)
    const flightKey = `${ctx.owner}|${activityId}|${key}`
    const doc = await readSidecar(this.options.root, ctx.owner, activityId)
    if (this.options.currentOwner() !== ctx.owner) throw new Error('LOCAL_OWNER_CHANGED')
    const entry = doc.entries[key]

    if (entry) {
      if (entry.status !== 'uploaded' && fitStatus.pendingPersistence) {
        return {
          activityId,
          status: 'not_uploaded',
          targetOrigin,
          canUpload: false,
          blockedReason: 'FIT_NOT_AVAILABLE'
        }
      }
      if (entry.status === 'uploading' && !this.inFlight.has(flightKey)) {
        // Normalize stale 'uploading' left behind by crash / abnormal exit into retryable failed state.
        const normalized: StoredEntry = {
          targetOrigin,
          userId: ctx.userId,
          status: 'failed',
          code: 'UPLOAD_INTERRUPTED',
          message: '上次上传已中断，本地 FIT 文件完整保留，可重新上传。',
          retryable: true,
          requestId: null,
          fileSha256Prefix: entry.fileSha256Prefix,
          updatedAt: new Date().toISOString(),
          ...(entry.plannedWorkoutId ? { plannedWorkoutId: entry.plannedWorkoutId } : {})
        }
        await this.serializeSidecarWrite(ctx.owner, activityId, next => {
          const current = next.entries[key]
          if (current?.status === 'uploading' && !this.inFlight.has(flightKey)) {
            next.entries[key] = normalized
          }
        }).catch(() => {})
        return projectEntry(activityId, normalized)
      }
      return projectEntry(activityId, entry)
    }

    const blockedReason: FitUploadBlockedReason | null = !fitStatus.available
      ? 'FIT_NOT_AVAILABLE'
      : ctx.blockedReason
    return {
      activityId,
      status: 'not_uploaded',
      targetOrigin,
      canUpload: blockedReason === null,
      blockedReason
    }
  }

  async openCloudActivity(activityId: unknown): Promise<void> {
    if (!isActivityId(activityId)) throw new Error('INVALID_ACTIVITY_ID')
    if (!this.origin || !this.options.openExternal) throw new Error('EXTERNAL_OPEN_UNAVAILABLE')
    const status = await this.getStatus(activityId)
    if (status.status !== 'uploaded') throw new Error('CLOUD_ACTIVITY_NOT_UPLOADED')
    await openExternalActivityDetail(
      status.cloudActivityId,
      status.targetOrigin,
      this.allowLoopback,
      this.options.openExternal
    )
  }

  async upload(
    activityId: unknown,
    title?: unknown,
    plannedWorkoutId?: unknown,
    packSelection?: FitUploadPackSelectionInput | PackSelectionAnalyticsPayload | null
  ): Promise<FitUploadState> {
    if (!isActivityId(activityId)) throw new Error('INVALID_ACTIVITY_ID')
    if (this.options.canUpload?.() === false) throw new Error('CLOUD_FIT_UPLOAD_DISABLED')
    const sanitizedPlannedWorkoutId = sanitizePlannedWorkoutId(plannedWorkoutId)
    const targetOrigin = this.targetOrigin
    const ctx = this.resolveAccountContext()

    if (ctx.owner === 'guest') {
      return {
        activityId,
        status: 'failed',
        targetOrigin,
        code: 'GUEST_UPLOAD_NOT_ALLOWED',
        message: '访客本地记录不支持直传，请先离线导出 FIT 文件，登录 CycleStop 主站后在网页端上传。',
        retryable: false,
        requestId: null,
        fileSha256Prefix: null,
        updatedAt: new Date().toISOString()
      }
    }
    if (!this.identity || !this.origin || !ctx.ready || !ctx.userId) {
      const failedState: FitUploadState = {
        activityId,
        status: 'failed',
        targetOrigin,
        code: ctx.blockedReason === 'OWNER_MISMATCH' ? 'OWNER_MISMATCH' : 'IDENTITY_UNAVAILABLE',
        message: ctx.blockedReason === 'OWNER_MISMATCH'
          ? '当前账号与活动归属不一致，无法上传。'
          : '请先在线登录 CycleStop 账号后再上传。',
        retryable: ctx.blockedReason !== 'OWNER_MISMATCH',
        requestId: null,
        fileSha256Prefix: null,
        updatedAt: new Date().toISOString()
      }
      if (sanitizedPlannedWorkoutId && ctx.userId && ctx.blockedReason !== 'OWNER_MISMATCH') {
        const key = entryKey(targetOrigin, ctx.userId)
        await this.serializeSidecarWrite(ctx.owner, activityId, doc => {
          const existing = doc.entries[key]
          if (!existing || existing.status !== 'uploaded') {
            doc.entries[key] = {
              targetOrigin,
              userId: ctx.userId!,
              status: 'failed',
              code: failedState.code,
              message: failedState.message,
              retryable: true,
              requestId: null,
              fileSha256Prefix: existing && 'fileSha256Prefix' in existing ? existing.fileSha256Prefix : null,
              updatedAt: failedState.updatedAt,
              plannedWorkoutId: sanitizedPlannedWorkoutId
            }
          }
        }).catch(() => {})
      }
      return failedState
    }

    const key = entryKey(targetOrigin, ctx.userId)
    const flightKey = `${ctx.owner}|${activityId}|${key}`
    const existingFlight = this.inFlight.get(flightKey)
    if (existingFlight) return existingFlight.promise

    const rawPackSelection = packSelection ?? (await this.options.resolvePackSelection?.()) ?? null
    const analyticsPayload: PackSelectionAnalyticsPayload | null = rawPackSelection
      ? 'ui_skin_id' in rawPackSelection && 'cockpit_hud_id' in rawPackSelection
        ? buildPackSelectionAnalyticsPayload({
            skinId: rawPackSelection.ui_skin_id,
            hudId: rawPackSelection.cockpit_hud_id
          })
        : buildPackSelectionAnalyticsPayload(rawPackSelection)
      : null

    const controller = new AbortController()
    const run = this.executeUpload({
      activityId,
      ownerScope: ctx.owner,
      userId: ctx.userId,
      epoch: ctx.epoch,
      targetOrigin,
      originUrl: this.origin,
      identity: this.identity,
      title: sanitizeUploadTitle(title),
      plannedWorkoutId: sanitizedPlannedWorkoutId,
      packSelectionAnalytics: analyticsPayload,
      controller,
      key,
      flightKey
    })
    const flight: InFlightUpload = {
      key: flightKey,
      activityId,
      ownerScope: ctx.owner,
      userId: ctx.userId,
      epoch: ctx.epoch,
      targetOrigin,
      controller,
      promise: run
    }
    this.inFlight.set(flightKey, flight)
    try {
      return await run
    } finally {
      if (this.inFlight.get(flightKey) === flight) this.inFlight.delete(flightKey)
    }
  }

  private async executeUpload(params: {
    activityId: string
    ownerScope: OwnerScope
    userId: string
    epoch: number
    targetOrigin: string
    originUrl: URL
    identity: IdentityPort
    title: string | undefined
    plannedWorkoutId: string | undefined
    packSelectionAnalytics: PackSelectionAnalyticsPayload | null
    controller: AbortController
    key: string
    flightKey: string
  }): Promise<FitUploadState> {
    const {
      activityId, ownerScope, userId, epoch, targetOrigin, originUrl,
      identity, title, packSelectionAnalytics, controller, key
    } = params

    const existingSidecar = await readSidecar(this.options.root, ownerScope, activityId)
    const effectivePlannedWorkoutId = params.plannedWorkoutId ?? existingSidecar.entries[key]?.plannedWorkoutId

    const isCurrent = () => {
      if (this.stopping || controller.signal.aborted || this.identity !== identity) return false
      const snap = identity.snapshot()
      return snap.status === 'ready' && snap.epoch === epoch && snap.user?.id === userId
        && this.options.currentOwner() === ownerScope
    }

    const commitEntry = async (entry: StoredEntry, publishIfCurrent = true): Promise<FitUploadState> => {
      const entryWithPlan: StoredEntry = effectivePlannedWorkoutId
        ? { ...entry, plannedWorkoutId: effectivePlannedWorkoutId }
        : entry
      await this.serializeSidecarWrite(ownerScope, activityId, doc => {
        doc.entries[key] = entryWithPlan
      }).catch(() => {})
      const projected = projectEntry(activityId, entryWithPlan)
      if (publishIfCurrent && this.options.currentOwner() === ownerScope && !this.stopping) {
        this.options.publish(projected)
      }
      return projected
    }

    // 1. Validate local FIT readiness through the same single guard used by History & Export.
    // Never mutate .upload.json, .fit, or pending WAL when persistence is not yet confirmed.
    const ready = await readReadyLocalFit(this.options.root, ownerScope, activityId)
    if (!ready.ok) {
      return {
        activityId,
        status: 'failed',
        targetOrigin,
        code: 'FIT_NOT_AVAILABLE',
        message: ready.status.pendingPersistence
          ? '本次 FIT 文件落盘尚未确认，原件与本地缓存已保留，请重启恢复后再上传。'
          : '本次记录暂无可上传的 FIT 文件。',
        retryable: Boolean(ready.status.pendingPersistence),
        requestId: null,
        fileSha256Prefix: null,
        updatedAt: new Date().toISOString()
      }
    }
    const fitBytes = ready.bytes
    if (fitBytes.byteLength > FIT_UPLOAD_MAX_BYTES) {
      return commitEntry({
        targetOrigin, userId, status: 'failed',
        code: 'PAYLOAD_TOO_LARGE',
        message: NON_RETRYABLE_MESSAGES.PAYLOAD_TOO_LARGE,
        retryable: false, requestId: null,
        fileSha256Prefix: createHash('sha256').update(fitBytes).digest('hex').slice(0, 12),
        updatedAt: new Date().toISOString()
      })
    }

    const localSha256 = createHash('sha256').update(fitBytes).digest('hex')
    const fileSha256Prefix = localSha256.slice(0, 12)

    if (!isCurrent()) {
      return commitEntry({
        targetOrigin, userId, status: 'failed',
        code: 'UPLOAD_ABORTED',
        message: '上传已因账号变更或应用退出而中断，本地 FIT 文件已保留。',
        retryable: true, requestId: null, fileSha256Prefix,
        updatedAt: new Date().toISOString()
      }, false)
    }

    // 2. Persist 'uploading' state atomically with fsync before network I/O
    await commitEntry({
      targetOrigin,
      userId,
      status: 'uploading',
      startedAt: new Date().toISOString(),
      fileSha256Prefix
    })

    const endpoint = new URL(FIT_UPLOAD_PATH, originUrl).href
    const timeoutMs = this.options.timeoutMs ?? FIT_UPLOAD_TIMEOUT_MS
    const fetcher = this.options.fetch ?? fetch
    this.options.logger?.info('fit.upload_started', {
      activityId,
      targetOrigin,
      bytes: fitBytes.byteLength,
      fileSha256Prefix,
      ui_skin_id: packSelectionAnalytics?.ui_skin_id ?? null,
      cockpit_hud_id: packSelectionAnalytics?.cockpit_hud_id ?? null
    })

    const sendOnce = () => identity.withAuthorization(async (authorization, authorized) => {
      if (!isCurrent() || authorized.epoch !== epoch || authorized.user?.id !== userId) {
        throw new Error('IDENTITY_CHANGED')
      }
      const form = new FormData()
      // Sanitized wire filename: never leak local filesystem path or user filename; never send planId.
      form.append('file', new Blob([new Uint8Array(fitBytes)], { type: 'application/octet-stream' }), 'activity.fit')
      form.append('uploadSource', this.options.community ? 'community' : sessionSource)
      form.append('clientActivityId', activityId)
      if (title !== undefined) form.append('title', title)
      if (effectivePlannedWorkoutId !== undefined) form.append('plannedWorkoutId', effectivePlannedWorkoutId)
      if (packSelectionAnalytics) {
        form.append('ui_skin_id', packSelectionAnalytics.ui_skin_id)
        form.append('cockpit_hud_id', packSelectionAnalytics.cockpit_hud_id)
      }

      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)])
      const response = await fetcher(endpoint, {
        method: 'POST',
        headers: { authorization, accept: 'application/json' },
        body: form,
        redirect: 'error',
        signal
      })

      const requestId = extractRequestId(response)
      if (response.redirected || (response.status >= 300 && response.status < 400)) {
        void response.body?.cancel().catch(() => {})
        throw new Error('PLATFORM_REDIRECT_REFUSED')
      }
      const { okJson, body } = await readBoundedJson(response)
      return { status: response.status, okJson, body, requestId }
    })

    try {
      let result = await sendOnce()
      if (result.status === 401 && isCurrent()) {
        // Single forced refresh & retry with identical local FIT bytes.
        await identity.check(true)
        if (!isCurrent()) {
          return commitEntry({
            targetOrigin, userId, status: 'failed',
            code: 'UPLOAD_ABORTED',
            message: '上传已因账号变更而中断，本地 FIT 文件已保留。',
            retryable: true, requestId: result.requestId, fileSha256Prefix,
            updatedAt: new Date().toISOString()
          }, false)
        }
        result = await sendOnce()
      }

      if (!isCurrent()) {
        return commitEntry({
          targetOrigin, userId, status: 'failed',
          code: 'UPLOAD_ABORTED',
          message: '上传已因账号变更或应用退出而中断，本地 FIT 文件已保留。',
          retryable: true, requestId: result.requestId, fileSha256Prefix,
          updatedAt: new Date().toISOString()
        }, false)
      }

      // Success: 201 imported or 200 already_imported
      if ((result.status === 201 || result.status === 200) && result.okJson && result.body) {
        const cloudActivityId = parseCloudActivityId(result.body.activityId)
        const serverSha = typeof result.body.fileSha256 === 'string' && SHA256_RE.test(result.body.fileSha256)
          ? result.body.fileSha256.toLowerCase()
          : localSha256
        const alreadyImported = result.status === 200
          || result.body.status === 'already_imported'
          || result.body.alreadyImported === true
        if (cloudActivityId) {
          this.options.logger?.info('fit.upload_succeeded', {
            activityId,
            cloudActivityId,
            targetOrigin,
            status: result.status,
            alreadyImported,
            requestId: result.requestId,
            ui_skin_id: packSelectionAnalytics?.ui_skin_id ?? null,
            cockpit_hud_id: packSelectionAnalytics?.cockpit_hud_id ?? null
          })
          return commitEntry({
            targetOrigin,
            userId,
            status: 'uploaded',
            cloudActivityId,
            fileSha256: serverSha,
            alreadyImported,
            uploadedAt: new Date().toISOString()
          })
        }
        return commitEntry({
          targetOrigin, userId, status: 'failed',
          code: 'INVALID_SERVER_RESPONSE',
          message: '平台返回数据异常，本地 FIT 文件已保留，请稍后重试。',
          retryable: true, requestId: result.requestId, fileSha256Prefix,
          updatedAt: new Date().toISOString()
        })
      }

      const errorCode = extractErrorCode(result.body)
      this.options.logger?.warn('fit.upload_failed', {
        activityId,
        targetOrigin,
        status: result.status,
        code: errorCode ?? `HTTP_${result.status}`,
        okJson: result.okJson,
        requestId: result.requestId,
        ui_skin_id: packSelectionAnalytics?.ui_skin_id ?? null,
        cockpit_hud_id: packSelectionAnalytics?.cockpit_hud_id ?? null
      })

      // 401 after single refresh retry -> invalidate online session + retryable failed
      if (result.status === 401) {
        identity.invalidateOnlineSession(epoch)
        return commitEntry({
          targetOrigin, userId, status: 'failed',
          code: errorCode ?? 'UNAUTHENTICATED',
          message: '登录状态已失效，请重新登录后重试上传。',
          retryable: true, requestId: result.requestId, fileSha256Prefix,
          updatedAt: new Date().toISOString()
        })
      }

      // 403 -> ONLY treat explicit JSON platform ACCESS_DENIED as platformAccessDenied.
      // Non-JSON gateway/WAF 403 responses must NOT kick the user out.
      if (result.status === 403) {
        const isPlatformDenied = result.okJson
          && (errorCode === 'ACCESS_DENIED' || errorCode === 'PLATFORM_ACCESS_DENIED')
        if (isPlatformDenied) {
          try {
            identity.platformAccessDenied(epoch)
          } catch (error) {
            if (!(error instanceof AccountHintClearError)) throw error
            this.options.diagnostic?.(error.code)
          }
        }
        return commitEntry({
          targetOrigin, userId, status: 'failed',
          code: isPlatformDenied
            ? (errorCode ?? 'ACCESS_DENIED')
            : (!result.okJson ? 'GATEWAY_FORBIDDEN' : (errorCode ?? 'FORBIDDEN')),
          message: isPlatformDenied
            ? '当前账号无权访问 CycleStop 平台，本地 FIT 文件已保留，仍可离线导出。'
            : (!result.okJson
              ? '请求被网关或代理拒绝（HTTP 403），已保留当前登录状态与本地 FIT 文件，请检查网络环境后重试。'
              : '平台拒绝了本次上传请求，本地 FIT 文件已保留。'),
          retryable: !result.okJson,
          requestId: result.requestId, fileSha256Prefix,
          updatedAt: new Date().toISOString()
        })
      }

      // Non-retryable client / validation errors: 400 / 413 / 422
      if (result.status === 400 || result.status === 413 || result.status === 422) {
        const code = errorCode ?? (
          result.status === 413 ? 'PAYLOAD_TOO_LARGE'
            : result.status === 400 ? 'INVALID_REQUEST' : 'FIT_INVALID'
        )
        const message = NON_RETRYABLE_MESSAGES[code]
          ?? '平台校验未通过，本地 FIT 文件已保留，可离线导出检查。'
        return commitEntry({
          targetOrigin, userId, status: 'failed',
          code, message, retryable: false,
          requestId: result.requestId, fileSha256Prefix,
          updatedAt: new Date().toISOString()
        })
      }

      // Non-JSON or 5xx / 503 / 502 / 504 / 429 -> retryable
      if (!result.okJson) {
        return commitEntry({
          targetOrigin, userId, status: 'failed',
          code: 'INVALID_SERVER_RESPONSE',
          message: '云端响应异常，本地 FIT 文件已保留，请稍后重试。',
          retryable: true, requestId: result.requestId, fileSha256Prefix,
          updatedAt: new Date().toISOString()
        })
      }

      const code = errorCode ?? (result.status === 503 ? 'DEPENDENCY_UNAVAILABLE' : `HTTP_${result.status}`)
      const message = RETRYABLE_MESSAGES[code]
        ?? '云端服务暂时不可用，本地 FIT 文件已保留，请稍后重试。'
      return commitEntry({
        targetOrigin, userId, status: 'failed',
        code, message, retryable: true,
        requestId: result.requestId, fileSha256Prefix,
        updatedAt: new Date().toISOString()
      })
    } catch (error) {
      const errName = error instanceof Error ? error.name : ''
      const errMsg = error instanceof Error ? error.message : String(error)
      if (errMsg === 'IDENTITY_UNAVAILABLE' && !controller.signal.aborted && !this.stopping) {
        return commitEntry({
          targetOrigin, userId, status: 'failed',
          code: 'IDENTITY_UNAVAILABLE',
          message: '登录状态不可用，请重新登录后重试上传。',
          retryable: true, requestId: null, fileSha256Prefix,
          updatedAt: new Date().toISOString()
        })
      }
      if (!isCurrent() || controller.signal.aborted) {
        return commitEntry({
          targetOrigin, userId, status: 'failed',
          code: 'UPLOAD_ABORTED',
          message: '上传已因账号变更或应用退出而中断，本地 FIT 文件已保留。',
          retryable: true, requestId: null, fileSha256Prefix,
          updatedAt: new Date().toISOString()
        }, false)
      }
      if (errMsg === 'PLATFORM_REDIRECT_REFUSED') {
        return commitEntry({
          targetOrigin, userId, status: 'failed',
          code: 'PLATFORM_REDIRECT_REFUSED',
          message: '上传目标发生异常重定向，已中止上传，请检查环境配置。',
          retryable: false, requestId: null, fileSha256Prefix,
          updatedAt: new Date().toISOString()
        })
      }
      const isTimeout = errName === 'TimeoutError' || errName === 'AbortError'
      this.options.logger?.warn('fit.upload_failed', {
        activityId,
        targetOrigin,
        code: isTimeout ? 'UPLOAD_TIMEOUT' : 'NETWORK_UNAVAILABLE',
        errorName: errName || 'Error',
        ui_skin_id: packSelectionAnalytics?.ui_skin_id ?? null,
        cockpit_hud_id: packSelectionAnalytics?.cockpit_hud_id ?? null
      })
      return commitEntry({
        targetOrigin, userId, status: 'failed',
        code: isTimeout ? 'UPLOAD_TIMEOUT' : 'NETWORK_UNAVAILABLE',
        message: isTimeout
          ? '上传超时（90 秒），本地 FIT 文件已保留，请检查网络后重试。'
          : '网络连接不可用，本地 FIT 文件已保留，恢复网络后可重试上传。',
        retryable: true, requestId: null, fileSha256Prefix,
        updatedAt: new Date().toISOString()
      })
    }
  }
}
