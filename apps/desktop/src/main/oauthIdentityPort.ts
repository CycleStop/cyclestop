import {
  ACCOUNT_PROFILE_MAX_REQUEST_BYTES,
  isAccountNicknameReason,
  validateAccountNickname,
  type AccountNicknameUpdateResult
} from '../shared/accountProfile'
import {
  FEEDBACK_SERVER_MAX_BYTES,
  formatFeedbackErrorMessage,
  type FeedbackSubmitPayload,
  type FeedbackSubmitResult
} from '../shared/feedbackDiagnostics'
import { validatePlatformOrigin } from './externalLinks'
import { IdentityError, type IdentityBrowserPort } from './identityService'
import { canonicalUserId, object } from './localJson'
import { DEFAULT_OAUTH_PLATFORM_ORIGIN, OAuthError, type OAuthAuthService } from './oauthAuthService'
import type { OAuthSessionRecord } from './oauthTokenStore'

export const SESSION_BOOTSTRAP_PATH = '/platform/api/v1/session/bootstrap'
export const ACCOUNT_PROFILE_PATH = '/platform/api/v1/main/account/profile'
export const SUPPORT_FEEDBACK_PATH = '/platform/api/v1/main/support/feedback'
const BOOTSTRAP_TIMEOUT_MS = 10_000
const FEEDBACK_DEFAULT_TIMEOUT_MS = 15_000
const BOOTSTRAP_MAX_BYTES = 65_536

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function parseRetryAfterSec(headerValue: string | null): number | undefined {
  if (!headerValue) return undefined
  const trimmed = headerValue.trim()
  if (/^\d+$/.test(trimmed)) {
    const sec = Number(trimmed)
    if (Number.isFinite(sec) && sec > 0) return Math.ceil(sec)
  }
  const timestamp = Date.parse(trimmed)
  if (Number.isFinite(timestamp)) {
    const diffSec = Math.ceil((timestamp - Date.now()) / 1000)
    if (diffSec > 0) return diffSec
  }
  return undefined
}

export type OAuthIdentityPortOptions = {
  oauth: Pick<OAuthAuthService, 'hasSession' | 'getValidAccessToken' | 'login' | 'logout' | 'dispose'>
  platformOrigin?: string
  allowLoopback?: boolean
  fetch?: typeof fetch
  timeoutMs?: number
  onLogout?: () => Promise<void> | void
}

export async function readBoundedBootstrapJson(response: Response): Promise<{ okJson: boolean; body: unknown }> {
  const contentLength = Number(response.headers.get('content-length'))
  if (Number.isFinite(contentLength) && contentLength > BOOTSTRAP_MAX_BYTES) {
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
      if (size > BOOTSTRAP_MAX_BYTES) return { okJson: false, body: null }
      chunks.push(value)
    }
    const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size))
    return { okJson: true, body: JSON.parse(text) }
  } catch {
    return { okJson: false, body: null }
  } finally {
    void reader.cancel().catch(() => {})
  }
}

/**
 * IdentityBrowserPort adapter backed by native OAuth 2.1 PKCE + encrypted token store.
 * Preserves IdentityService offlineAccountHint semantics when offline.
 */
export class OAuthIdentityPort implements IdentityBrowserPort {
  private readonly bootstrapUrl: string
  private readonly accountProfileUrl: string
  private readonly supportFeedbackUrl: string
  private readonly fetcher: typeof fetch
  private readonly timeoutMs: number
  private readonly feedbackTimeoutMs: number

  constructor(private readonly options: OAuthIdentityPortOptions) {
    const platform = validatePlatformOrigin(
      options.platformOrigin ?? DEFAULT_OAUTH_PLATFORM_ORIGIN,
      Boolean(options.allowLoopback)
    )
    this.bootstrapUrl = new URL(SESSION_BOOTSTRAP_PATH, platform).href
    this.accountProfileUrl = new URL(ACCOUNT_PROFILE_PATH, platform).href
    this.supportFeedbackUrl = new URL(SUPPORT_FEEDBACK_PATH, platform).href
    this.fetcher = options.fetch ?? fetch
    this.timeoutMs = options.timeoutMs ?? BOOTSTRAP_TIMEOUT_MS
    this.feedbackTimeoutMs = options.timeoutMs ?? FEEDBACK_DEFAULT_TIMEOUT_MS
  }

  async restore(_refresh: boolean): Promise<boolean> {
    if (!(await this.options.oauth.hasSession())) {
      return false
    }
    try {
      // Auto-refreshes when within refreshSkewMs; avoids burning an unnecessary refresh rotation
      // immediately after interactive login while bootstrap() still force-refreshes on 401/403.
      const token = await this.options.oauth.getValidAccessToken(false)
      return token !== null
    } catch (error) {
      if (error instanceof OAuthError && error.code === 'OAUTH_SESSION_REVOKED') {
        return false
      }
      throw new IdentityError('IDENTITY_UNAVAILABLE')
    }
  }

  async bootstrap(): Promise<unknown> {
    const callBootstrap = async (token: string) => {
      const response = await this.fetcher(this.bootstrapUrl, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/json'
        },
        redirect: 'error',
        signal: AbortSignal.timeout(this.timeoutMs)
      })
      if (response.redirected || (response.status >= 300 && response.status < 400)) {
        void response.body?.cancel().catch(() => {})
        throw new IdentityError('IDENTITY_UNAVAILABLE')
      }
      const { okJson, body } = await readBoundedBootstrapJson(response)
      return { status: response.status, ok: response.ok, okJson, body }
    }

    let token: string | null
    try {
      token = await this.options.oauth.getValidAccessToken(false)
    } catch {
      throw new IdentityError('IDENTITY_UNAVAILABLE')
    }
    if (!token) throw new IdentityError('IDENTITY_UNAVAILABLE')

    let result = await callBootstrap(token)
    if (result.status === 401 || result.status === 403) {
      try {
        const refreshed = await this.options.oauth.getValidAccessToken(true)
        if (refreshed) {
          token = refreshed
          result = await callBootstrap(token)
        }
      } catch (error) {
        if (result.status === 401) {
          throw new IdentityError('IDENTITY_UNAVAILABLE')
        }
        if (error instanceof OAuthError && error.code === 'OAUTH_SESSION_REVOKED') {
          throw new IdentityError('IDENTITY_UNAVAILABLE')
        }
      }
    }

    if (result.status === 403 && result.okJson) {
      const record = object(result.body)
      const nested = object(record?.error)
      const code = nested?.code ?? record?.code
      if (code === 'ACCESS_DENIED' || code === 'PLATFORM_ACCESS_DENIED') {
        throw new IdentityError('PLATFORM_ACCESS_DENIED')
      }
    }

    if (!result.ok || !result.okJson) {
      throw new IdentityError('IDENTITY_UNAVAILABLE')
    }
    const envelope = object(result.body)
    if (envelope && envelope.ok === true && 'data' in envelope) {
      return envelope.data
    }
    return result.body
  }

  async updateAccountNickname(input: {
    nickname: string
    expectedVersion?: number
  }): Promise<AccountNicknameUpdateResult> {
    const validated = validateAccountNickname(input.nickname)
    if (!validated.ok) {
      return {
        ok: false,
        code: 'INVALID_REQUEST',
        reason: validated.reason
      }
    }

    const requestBody: { nickname: string; expectedVersion?: number } = {
      nickname: validated.normalized
    }
    if (isNonNegativeSafeInteger(input.expectedVersion)) {
      requestBody.expectedVersion = input.expectedVersion
    }
    const serialized = JSON.stringify(requestBody)
    if (Buffer.byteLength(serialized, 'utf8') > ACCOUNT_PROFILE_MAX_REQUEST_BYTES) {
      return {
        ok: false,
        code: 'INVALID_REQUEST',
        reason: 'NICKNAME_TOO_LONG'
      }
    }

    const callPatch = async (token: string) => {
      try {
        const response = await this.fetcher(this.accountProfileUrl, {
          method: 'PATCH',
          headers: {
            authorization: `Bearer ${token}`,
            accept: 'application/json',
            'content-type': 'application/json'
          },
          body: serialized,
          redirect: 'error',
          signal: AbortSignal.timeout(this.timeoutMs)
        })
        if (response.redirected || (response.status >= 300 && response.status < 400)) {
          void response.body?.cancel().catch(() => {})
          return { networkError: true as const }
        }
        const retryAfterHeader = response.headers.get('retry-after')
        const { okJson, body } = await readBoundedBootstrapJson(response)
        return {
          networkError: false as const,
          status: response.status,
          ok: response.ok,
          okJson,
          body,
          retryAfterHeader
        }
      } catch {
        return { networkError: true as const }
      }
    }

    let token: string | null
    try {
      token = await this.options.oauth.getValidAccessToken(false)
    } catch (error) {
      if (error instanceof OAuthError && error.code === 'OAUTH_SESSION_REVOKED') {
        return { ok: false, code: 'UNAUTHENTICATED' }
      }
      return { ok: false, code: 'UNAVAILABLE' }
    }
    if (!token) {
      return { ok: false, code: 'UNAUTHENTICATED' }
    }

    let result = await callPatch(token)
    if (!result.networkError && result.status === 401) {
      try {
        const refreshed = await this.options.oauth.getValidAccessToken(true)
        if (!refreshed) {
          return { ok: false, code: 'UNAUTHENTICATED' }
        }
        result = await callPatch(refreshed)
      } catch (error) {
        if (error instanceof OAuthError && error.code === 'OAUTH_SESSION_REVOKED') {
          return { ok: false, code: 'UNAUTHENTICATED' }
        }
        return { ok: false, code: 'UNAVAILABLE' }
      }
    }

    if (result.networkError) {
      return { ok: false, code: 'UNAVAILABLE' }
    }

    const record = result.okJson ? object(result.body) : null
    const errObj = object(record?.error) ?? record
    const details = object(errObj?.details)
    const rawMessage = typeof errObj?.message === 'string' && errObj.message.length > 0
      ? errObj.message
      : undefined

    if (result.status === 200) {
      if (!result.okJson || !record) {
        return { ok: false, code: 'UNAVAILABLE' }
      }
      const data = record.ok === true && 'data' in record ? object(record.data) : record
      const userObj = object(data?.user)
      if (!userObj || !canonicalUserId(userObj.userId)) {
        return { ok: false, code: 'UNAVAILABLE' }
      }
      return {
        ok: true,
        user: {
          id: userObj.userId,
          nickname: typeof userObj.nickname === 'string' ? userObj.nickname : null,
          ...(isNonNegativeSafeInteger(userObj.version) ? { version: userObj.version } : {})
        },
        changed: typeof data?.changed === 'boolean' ? data.changed : true
      }
    }

    if (result.status === 400) {
      const rawReason = details?.reason ?? errObj?.reason
      const reason = isAccountNicknameReason(rawReason) ? rawReason : undefined
      return {
        ok: false,
        code: 'INVALID_REQUEST',
        ...(reason ? { reason } : {}),
        ...(rawMessage ? { message: rawMessage } : {})
      }
    }

    if (result.status === 401) {
      return {
        ok: false,
        code: 'UNAUTHENTICATED',
        ...(rawMessage ? { message: rawMessage } : {})
      }
    }

    if (result.status === 403) {
      return {
        ok: false,
        code: 'ACCESS_DENIED',
        ...(rawMessage ? { message: rawMessage } : {})
      }
    }

    if (result.status === 409) {
      return {
        ok: false,
        code: 'CONFLICT',
        ...(rawMessage ? { message: rawMessage } : {})
      }
    }

    if (result.status === 429) {
      const headerSec = parseRetryAfterSec(result.retryAfterHeader)
      const bodySec =
        typeof details?.retryAfterSec === 'number' && Number.isFinite(details.retryAfterSec) && details.retryAfterSec > 0
          ? Math.ceil(details.retryAfterSec)
          : undefined
      const retryAfterSec = headerSec ?? bodySec
      return {
        ok: false,
        code: 'RATE_LIMITED',
        ...(retryAfterSec !== undefined ? { retryAfterSec } : {}),
        ...(rawMessage ? { message: rawMessage } : {})
      }
    }

    return { ok: false, code: 'UNAVAILABLE' }
  }

  async submitFeedback(payload: FeedbackSubmitPayload): Promise<FeedbackSubmitResult> {
    const serialized = JSON.stringify(payload)
    if (Buffer.byteLength(serialized, 'utf8') > FEEDBACK_SERVER_MAX_BYTES) {
      return {
        ok: false,
        code: 'PAYLOAD_TOO_LARGE',
        message: formatFeedbackErrorMessage('PAYLOAD_TOO_LARGE')
      }
    }

    const callPost = async (token: string) => {
      try {
        const response = await this.fetcher(this.supportFeedbackUrl, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${token}`,
            accept: 'application/json',
            'content-type': 'application/json'
          },
          body: serialized,
          redirect: 'error',
          signal: AbortSignal.timeout(this.feedbackTimeoutMs)
        })
        if (response.redirected || (response.status >= 300 && response.status < 400)) {
          void response.body?.cancel().catch(() => {})
          return { networkError: true as const }
        }
        const retryAfterHeader = response.headers.get('retry-after')
        const { okJson, body } = await readBoundedBootstrapJson(response)
        return {
          networkError: false as const,
          status: response.status,
          ok: response.ok,
          okJson,
          body,
          retryAfterHeader
        }
      } catch {
        return { networkError: true as const }
      }
    }

    let token: string | null
    try {
      token = await this.options.oauth.getValidAccessToken(false)
    } catch (error) {
      if (error instanceof OAuthError && error.code === 'OAUTH_SESSION_REVOKED') {
        return {
          ok: false,
          code: 'UNAUTHENTICATED',
          message: formatFeedbackErrorMessage('UNAUTHENTICATED')
        }
      }
      return {
        ok: false,
        code: 'UNAVAILABLE',
        message: formatFeedbackErrorMessage('UNAVAILABLE')
      }
    }
    if (!token) {
      return {
        ok: false,
        code: 'UNAUTHENTICATED',
        message: formatFeedbackErrorMessage('UNAUTHENTICATED')
      }
    }

    let result = await callPost(token)
    if (!result.networkError && result.status === 401) {
      try {
        const refreshed = await this.options.oauth.getValidAccessToken(true)
        if (!refreshed) {
          return {
            ok: false,
            code: 'UNAUTHENTICATED',
            message: formatFeedbackErrorMessage('UNAUTHENTICATED')
          }
        }
        result = await callPost(refreshed)
      } catch (error) {
        if (error instanceof OAuthError && error.code === 'OAUTH_SESSION_REVOKED') {
          return {
            ok: false,
            code: 'UNAUTHENTICATED',
            message: formatFeedbackErrorMessage('UNAUTHENTICATED')
          }
        }
        return {
          ok: false,
          code: 'UNAVAILABLE',
          message: formatFeedbackErrorMessage('UNAVAILABLE')
        }
      }
    }

    if (result.networkError) {
      return {
        ok: false,
        code: 'UNAVAILABLE',
        message: formatFeedbackErrorMessage('UNAVAILABLE')
      }
    }

    const record = result.okJson ? object(result.body) : null
    const errObj = object(record?.error) ?? record
    const details = object(errObj?.details)

    if (result.status === 201 || result.status === 200) {
      if (!result.okJson || !record) {
        return {
          ok: false,
          code: 'UNAVAILABLE',
          message: formatFeedbackErrorMessage('UNAVAILABLE')
        }
      }
      const data = record.ok === true && 'data' in record ? object(record.data) : record
      const feedbackId = typeof data?.feedbackId === 'string' && data.feedbackId.trim().length > 0
        ? data.feedbackId.trim()
        : null
      const reportCode = typeof data?.reportCode === 'string' && data.reportCode.trim().length > 0
        ? data.reportCode.trim()
        : null
      const createdAt = typeof data?.createdAt === 'string' && data.createdAt.trim().length > 0
        ? data.createdAt.trim()
        : new Date().toISOString()
      const hasDiagnostics = typeof data?.hasDiagnostics === 'boolean'
        ? data.hasDiagnostics
        : Boolean(payload.diagnostics)
      if (!feedbackId || !reportCode) {
        return {
          ok: false,
          code: 'UNAVAILABLE',
          message: formatFeedbackErrorMessage('UNAVAILABLE')
        }
      }
      return {
        ok: true,
        feedbackId,
        reportCode,
        createdAt,
        hasDiagnostics
      }
    }

    if (result.status === 400) {
      return {
        ok: false,
        code: 'INVALID_REQUEST',
        message: formatFeedbackErrorMessage('INVALID_REQUEST')
      }
    }

    if (result.status === 401) {
      return {
        ok: false,
        code: 'UNAUTHENTICATED',
        message: formatFeedbackErrorMessage('UNAUTHENTICATED')
      }
    }

    if (result.status === 403) {
      return {
        ok: false,
        code: 'ACCESS_DENIED',
        message: formatFeedbackErrorMessage('ACCESS_DENIED')
      }
    }

    if (result.status === 413) {
      return {
        ok: false,
        code: 'PAYLOAD_TOO_LARGE',
        message: formatFeedbackErrorMessage('PAYLOAD_TOO_LARGE')
      }
    }

    if (result.status === 429) {
      const headerSec = parseRetryAfterSec(result.retryAfterHeader)
      const bodySec =
        typeof details?.retryAfterSec === 'number' && Number.isFinite(details.retryAfterSec) && details.retryAfterSec > 0
          ? Math.ceil(details.retryAfterSec)
          : undefined
      const retryAfterSec = headerSec ?? bodySec
      return {
        ok: false,
        code: 'RATE_LIMITED',
        ...(retryAfterSec !== undefined ? { retryAfterSec } : {}),
        message: formatFeedbackErrorMessage('RATE_LIMITED', retryAfterSec)
      }
    }

    return {
      ok: false,
      code: 'UNAVAILABLE',
      message: formatFeedbackErrorMessage('UNAVAILABLE')
    }
  }

  async authorization(signal?: AbortSignal): Promise<string> {
    signal?.throwIfAborted()
    let token: string | null
    try {
      token = await this.options.oauth.getValidAccessToken(false)
    } catch {
      throw new IdentityError('IDENTITY_UNAVAILABLE')
    }
    signal?.throwIfAborted()
    if (!token) throw new IdentityError('IDENTITY_UNAVAILABLE')
    return `Bearer ${token}`
  }

  async login(): Promise<OAuthSessionRecord> {
    return this.options.oauth.login()
  }

  async logout(): Promise<void> {
    try {
      await this.options.oauth.logout()
    } finally {
      await this.options.onLogout?.()
    }
  }

  dispose(): void {
    this.options.oauth.dispose()
  }
}
