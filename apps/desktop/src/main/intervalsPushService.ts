import type {
  IdentityState,
  IntervalsPushReason,
  IntervalsPushResult,
  IntervalsPushStatus,
  IntervalsSyncStatus
} from '../shared/contracts'
import { AccountHintClearError } from './accountHintStore'
import { validatePlatformOrigin } from './externalLinks'
import type { IdentityService } from './identityService'
import { parseCloudActivityId } from './ipcValidation'
import { canonicalUserId, object } from './localJson'

export const INTERVALS_STATUS_TIMEOUT_MS = 8_000
export const INTERVALS_PUSH_TIMEOUT_MS = 15_000
const RESPONSE_MAX_BYTES = 65_536

const VALID_REASONS = new Set<IntervalsPushReason>([
  'OK',
  'NOT_CONNECTED',
  'AUTH_REVOKED',
  'MISSING_SCOPE',
  'SOURCE_DISABLED'
])

const VALID_SYNC_STATUSES = new Set<IntervalsSyncStatus>(['SYNCED', 'FAILED', 'DELETED'])

type IdentityPort = Pick<
  IdentityService,
  'snapshot' | 'withAuthorization' | 'check' | 'invalidateOnlineSession' | 'platformAccessDenied' | 'subscribe'
>

type ActiveRequest = {
  userId: string
  epoch: number
  controller: AbortController
}

const PUSH_ERROR_MAP: Record<string, { message: string; retryable: boolean }> = {
  INTERVALS_NOT_CONNECTED: {
    message: '尚未连接 Intervals.icu，可在「我的 → 数据源」一键连接后补推。',
    retryable: false
  },
  INTERVALS_AUTH_REVOKED: {
    message: 'Intervals.icu 授权已失效，请前往「我的 → 数据源」重新连接。',
    retryable: false
  },
  INTERVALS_SOURCE_DISABLED: {
    message: 'Intervals.icu 数据源当前已停用，请前往「我的 → 数据源」重新启用。',
    retryable: false
  },
  INTERVALS_SCOPE_MISSING: {
    message: 'Intervals.icu 缺少上传活动权限，请前往「我的 → 数据源」重新授权。',
    retryable: false
  },
  FIT_ENCODING_UNAVAILABLE: {
    message: '当前活动暂不支持同步至 Intervals.icu。',
    retryable: false
  },
  RATE_LIMITED: {
    message: '同步请求过于频繁，请稍后重试。',
    retryable: true
  },
  UPSTREAM_UNAVAILABLE: {
    message: 'Intervals.icu 服务暂时不可用，请稍后重试。',
    retryable: true
  }
}

export function intervalsPushPath(cloudActivityId: string): string {
  const validId = parseCloudActivityId(cloudActivityId)
  return `/platform/api/v1/main/activities/${validId}/push/intervals`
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

function extractErrorCode(body: Record<string, unknown> | null): string | null {
  const nested = object(body?.error)
  const code = nested?.code ?? body?.code
  return typeof code === 'string' && code.trim().length > 0 ? code.trim() : null
}

function sanitizeNullableString(value: unknown, maxLen = 128): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed.slice(0, maxLen) : null
}

function parseStatusPayload(
  fallbackActivityId: string,
  body: Record<string, unknown>
): IntervalsPushStatus | null {
  if (
    typeof body.connected !== 'boolean' ||
    typeof body.canPush !== 'boolean' ||
    typeof body.synced !== 'boolean' ||
    typeof body.reason !== 'string' ||
    !VALID_REASONS.has(body.reason as IntervalsPushReason)
  ) {
    return null
  }
  const syncStatusRaw = body.syncStatus
  let syncStatus: IntervalsSyncStatus | null = null
  if (syncStatusRaw !== null && syncStatusRaw !== undefined) {
    if (typeof syncStatusRaw !== 'string' || !VALID_SYNC_STATUSES.has(syncStatusRaw as IntervalsSyncStatus)) {
      return null
    }
    syncStatus = syncStatusRaw as IntervalsSyncStatus
  }
  const activityId =
    typeof body.activityId === 'string' && body.activityId.trim().length > 0
      ? body.activityId.trim().slice(0, 64)
      : fallbackActivityId
  return {
    activityId,
    connected: body.connected,
    canPush: body.canPush,
    reason: body.reason as IntervalsPushReason,
    synced: body.synced,
    syncStatus,
    externalId: sanitizeNullableString(body.externalId, 128),
    intervalsActivityId: sanitizeNullableString(body.intervalsActivityId, 128),
    syncedAt: sanitizeNullableString(body.syncedAt, 64)
  }
}

/**
 * Main-process proxy for Intervals.icu activity push status & manual push.
 * Uses `identity.withAuthorization(...)` so OAuth tokens never enter the renderer.
 */
export class IntervalsPushService {
  private identity: IdentityPort | null = null
  private origin: URL | null = null
  private unsubscribe?: () => void
  private stopping = false
  private readonly activeRequests = new Set<ActiveRequest>()
  private readonly inFlightPushes = new Map<string, Promise<IntervalsPushResult>>()

  constructor(private readonly options: {
    fetch?: typeof fetch
    statusTimeoutMs?: number
    pushTimeoutMs?: number
    diagnostic?(code: string): void
  } = {}) {}

  connect(identity: IdentityPort, coreOrigin: string, allowLoopback: boolean): void {
    this.disconnect()
    this.origin = validatePlatformOrigin(coreOrigin, allowLoopback)
    this.identity = identity
    this.stopping = false
    let lastScopeKey = this.identityScopeKey(identity.snapshot())
    this.unsubscribe = identity.subscribe(state => {
      const nextKey = this.identityScopeKey(state)
      if (nextKey !== lastScopeKey) {
        lastScopeKey = nextKey
        this.abortStaleRequests(state)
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
    for (const req of this.activeRequests) {
      req.controller.abort()
    }
    this.disconnect()
    await Promise.allSettled([...this.inFlightPushes.values()])
  }

  private identityScopeKey(state: IdentityState): string {
    return JSON.stringify([state.status, state.epoch, state.user?.id ?? null])
  }

  private abortStaleRequests(state: IdentityState): void {
    for (const req of this.activeRequests) {
      if (state.status !== 'ready' || state.epoch !== req.epoch || state.user?.id !== req.userId) {
        req.controller.abort()
      }
    }
  }

  private resolveReadyContext(): { identity: IdentityPort; origin: URL; userId: string; epoch: number } | null {
    if (this.stopping || !this.identity || !this.origin) return null
    const snap = this.identity.snapshot()
    if (snap.status !== 'ready' || !canonicalUserId(snap.user?.id)) return null
    return {
      identity: this.identity,
      origin: this.origin,
      userId: snap.user!.id,
      epoch: snap.epoch
    }
  }

  async getStatus(cloudActivityId: unknown): Promise<IntervalsPushStatus | null> {
    const validId = parseCloudActivityId(cloudActivityId)
    const ctx = this.resolveReadyContext()
    if (!ctx) return null

    const { identity, origin, userId, epoch } = ctx
    const controller = new AbortController()
    const activeReq: ActiveRequest = { userId, epoch, controller }
    this.activeRequests.add(activeReq)

    const isCurrent = () => {
      if (this.stopping || controller.signal.aborted || this.identity !== identity) return false
      const snap = identity.snapshot()
      return snap.status === 'ready' && snap.epoch === epoch && snap.user?.id === userId
    }

    const endpoint = new URL(intervalsPushPath(validId), origin).href
    const timeoutMs = this.options.statusTimeoutMs ?? INTERVALS_STATUS_TIMEOUT_MS
    const fetcher = this.options.fetch ?? fetch

    const sendOnce = () => identity.withAuthorization(async (authorization, authorized) => {
      if (!isCurrent() || authorized.epoch !== epoch || authorized.user?.id !== userId) {
        throw new Error('IDENTITY_CHANGED')
      }
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)])
      const response = await fetcher(endpoint, {
        method: 'GET',
        headers: { authorization, accept: 'application/json' },
        redirect: 'error',
        signal
      })
      if (response.redirected || (response.status >= 300 && response.status < 400)) {
        void response.body?.cancel().catch(() => {})
        throw new Error('PLATFORM_REDIRECT_REFUSED')
      }
      const { okJson, body } = await readBoundedJson(response)
      return { status: response.status, okJson, body }
    })

    try {
      let result = await sendOnce()
      if (result.status === 401 && isCurrent()) {
        await identity.check(true)
        if (!isCurrent()) return null
        result = await sendOnce()
      }
      if (!isCurrent()) return null
      if (result.status === 401) {
        identity.invalidateOnlineSession(epoch)
        return null
      }
      if (result.status === 200 && result.okJson && result.body) {
        return parseStatusPayload(validId, result.body)
      }
      return null
    } catch {
      return null
    } finally {
      this.activeRequests.delete(activeReq)
    }
  }

  async pushActivity(cloudActivityId: unknown): Promise<IntervalsPushResult> {
    const validId = parseCloudActivityId(cloudActivityId)
    const ctx = this.resolveReadyContext()
    if (!ctx) {
      return {
        status: 'failed',
        code: 'IDENTITY_UNAVAILABLE',
        message: '请先在线登录 CycleStop 账号后再同步至 Intervals.icu。',
        retryable: true
      }
    }

    const flightKey = `${ctx.origin.origin}|${ctx.userId}|${validId}`
    const existing = this.inFlightPushes.get(flightKey)
    if (existing) return existing

    const work = this.executePush(validId, ctx)
    this.inFlightPushes.set(flightKey, work)
    try {
      return await work
    } finally {
      if (this.inFlightPushes.get(flightKey) === work) {
        this.inFlightPushes.delete(flightKey)
      }
    }
  }

  private async executePush(
    validId: string,
    ctx: { identity: IdentityPort; origin: URL; userId: string; epoch: number }
  ): Promise<IntervalsPushResult> {
    const { identity, origin, userId, epoch } = ctx
    const controller = new AbortController()
    const activeReq: ActiveRequest = { userId, epoch, controller }
    this.activeRequests.add(activeReq)

    const isCurrent = () => {
      if (this.stopping || controller.signal.aborted || this.identity !== identity) return false
      const snap = identity.snapshot()
      return snap.status === 'ready' && snap.epoch === epoch && snap.user?.id === userId
    }

    const endpoint = new URL(intervalsPushPath(validId), origin).href
    const timeoutMs = this.options.pushTimeoutMs ?? INTERVALS_PUSH_TIMEOUT_MS
    const fetcher = this.options.fetch ?? fetch

    const sendOnce = () => identity.withAuthorization(async (authorization, authorized) => {
      if (!isCurrent() || authorized.epoch !== epoch || authorized.user?.id !== userId) {
        throw new Error('IDENTITY_CHANGED')
      }
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)])
      const response = await fetcher(endpoint, {
        method: 'POST',
        headers: {
          authorization,
          accept: 'application/json',
          'content-type': 'application/json'
        },
        body: '{}',
        redirect: 'error',
        signal
      })
      if (response.redirected || (response.status >= 300 && response.status < 400)) {
        void response.body?.cancel().catch(() => {})
        throw new Error('PLATFORM_REDIRECT_REFUSED')
      }
      const { okJson, body } = await readBoundedJson(response)
      return { status: response.status, okJson, body }
    })

    try {
      let result = await sendOnce()
      if (result.status === 401 && isCurrent()) {
        await identity.check(true)
        if (!isCurrent()) {
          return {
            status: 'failed',
            code: 'PUSH_ABORTED',
            message: '同步已因账号变更而中断，请稍后重试。',
            retryable: true
          }
        }
        result = await sendOnce()
      }

      if (!isCurrent()) {
        return {
          status: 'failed',
          code: 'PUSH_ABORTED',
          message: '同步已因账号变更或应用退出而中断，请稍后重试。',
          retryable: true
        }
      }

      if (result.status === 200 && result.okJson && result.body) {
        const externalId = sanitizeNullableString(result.body.externalId, 128)
        const syncedAt = sanitizeNullableString(result.body.syncedAt, 64)
        if (result.body.status === 'SYNCED' && externalId && syncedAt) {
          return {
            status: 'synced',
            deduplicated: result.body.deduplicated === true,
            externalId,
            intervalsActivityId: sanitizeNullableString(result.body.intervalsActivityId, 128),
            syncedAt
          }
        }
        return {
          status: 'failed',
          code: 'INVALID_SERVER_RESPONSE',
          message: '同步结果解析异常，请稍后重试。',
          retryable: true
        }
      }

      const errorCode = extractErrorCode(result.body)

      if (result.status === 401) {
        identity.invalidateOnlineSession(epoch)
        return {
          status: 'failed',
          code: errorCode ?? 'UNAUTHENTICATED',
          message: '登录状态已失效，请重新登录后再同步至 Intervals.icu。',
          retryable: true
        }
      }

      if (result.status === 403 && result.okJson && (errorCode === 'ACCESS_DENIED' || errorCode === 'PLATFORM_ACCESS_DENIED')) {
        try {
          identity.platformAccessDenied(epoch)
        } catch (error) {
          if (!(error instanceof AccountHintClearError)) throw error
          this.options.diagnostic?.(error.code)
        }
        return {
          status: 'failed',
          code: errorCode,
          message: '当前账号无权访问 CycleStop 平台，无法同步至 Intervals.icu。',
          retryable: false
        }
      }

      if (errorCode && Object.hasOwn(PUSH_ERROR_MAP, errorCode)) {
        const mapped = PUSH_ERROR_MAP[errorCode]
        return {
          status: 'failed',
          code: errorCode,
          message: mapped.message,
          retryable: mapped.retryable
        }
      }

      if (result.status === 429) {
        return {
          status: 'failed',
          code: 'RATE_LIMITED',
          message: PUSH_ERROR_MAP.RATE_LIMITED.message,
          retryable: true
        }
      }

      if (result.status === 502 || result.status === 503 || result.status === 504) {
        return {
          status: 'failed',
          code: 'UPSTREAM_UNAVAILABLE',
          message: PUSH_ERROR_MAP.UPSTREAM_UNAVAILABLE.message,
          retryable: true
        }
      }

      if (result.status === 422) {
        return {
          status: 'failed',
          code: errorCode ?? 'FIT_ENCODING_UNAVAILABLE',
          message: PUSH_ERROR_MAP.FIT_ENCODING_UNAVAILABLE.message,
          retryable: false
        }
      }

      if (result.status === 403) {
        return {
          status: 'failed',
          code: errorCode ?? 'FORBIDDEN',
          message: '同步请求被拒绝，请检查 Intervals.icu 授权状态后重试。',
          retryable: false
        }
      }

      return {
        status: 'failed',
        code: errorCode ?? (result.okJson ? `HTTP_${result.status}` : 'INVALID_SERVER_RESPONSE'),
        message: '同步至 Intervals.icu 失败，请稍后重试。',
        retryable: true
      }
    } catch (error) {
      const errName = error instanceof Error ? error.name : ''
      const errMsg = error instanceof Error ? error.message : String(error)
      if (errMsg === 'IDENTITY_UNAVAILABLE' && !controller.signal.aborted && !this.stopping) {
        return {
          status: 'failed',
          code: 'IDENTITY_UNAVAILABLE',
          message: '登录状态不可用，请重新登录后再同步至 Intervals.icu。',
          retryable: true
        }
      }
      if (!isCurrent() || controller.signal.aborted) {
        return {
          status: 'failed',
          code: 'PUSH_ABORTED',
          message: '同步已因账号变更或应用退出而中断，请稍后重试。',
          retryable: true
        }
      }
      if (errMsg === 'PLATFORM_REDIRECT_REFUSED') {
        return {
          status: 'failed',
          code: 'PLATFORM_REDIRECT_REFUSED',
          message: '同步目标发生异常重定向，已中止请求。',
          retryable: false
        }
      }
      const isTimeout = errName === 'TimeoutError' || errName === 'AbortError'
      return {
        status: 'failed',
        code: isTimeout ? 'PUSH_TIMEOUT' : 'NETWORK_UNAVAILABLE',
        message: isTimeout
          ? '同步至 Intervals.icu 超时，请检查网络后重试。'
          : '网络连接不可用，恢复网络后可重试同步至 Intervals.icu。',
        retryable: true
      }
    } finally {
      this.activeRequests.delete(activeReq)
    }
  }
}
