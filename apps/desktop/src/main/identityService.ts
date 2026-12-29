import type {
  AccountNicknameUpdateResult,
  FeedbackSubmitPayload,
  FeedbackSubmitResult,
  IdentityState,
  OfflineAccountHint
} from '../shared/contracts'
import { formatFeedbackErrorMessage } from '../shared/feedbackDiagnostics'
import { AccountHintClearError, type AccountHintStore } from './accountHintStore'
import { canonicalUserId, object } from './localJson'
export type { IdentityState } from '../shared/contracts'

/** Host-owned identity coordination. Browser SDK persistence stays behind this port. */
export interface IdentityBrowserPort {
  restore(refresh: boolean): Promise<boolean>
  bootstrap(): Promise<unknown>
  authorization(): Promise<string>
  logout(): Promise<void>
  updateAccountNickname?(input: { nickname: string; expectedVersion?: number }): Promise<AccountNicknameUpdateResult>
  submitFeedback?(payload: FeedbackSubmitPayload): Promise<FeedbackSubmitResult>
}

export class IdentityError extends Error {
  constructor(readonly code: 'IDENTITY_UNAVAILABLE' | 'IDENTITY_CHANGED' | 'PLATFORM_ACCESS_DENIED') {
    super(code)
  }
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function projection(value: unknown): NonNullable<IdentityState['user']> {
  const item = object(value)
  const session = object(item?.session)
  const user = object(item?.user)
  const main = object(object(item?.sites)?.main)
  if (!['READY', 'LOGIN_COMPLETE'].includes(String(session?.status)) || main?.access !== true ||
      !user || !canonicalUserId(user.userId) || user.status !== 'ACTIVE') {
    throw new IdentityError('PLATFORM_ACCESS_DENIED')
  }
  return {
    id: user.userId,
    nickname: typeof user.nickname === 'string' ? user.nickname : null,
    ...(isNonNegativeSafeInteger(user.version) ? { version: user.version } : {})
  }
}

/** No token, password, SDK user identifier or arbitrary bootstrap data enters UI snapshots. */
export class IdentityService {
  private state: IdentityState = { status: 'signed-out', user: null, epoch: 0, authOrigin: null, offlineAccountHint: null }
  private hint: OfflineAccountHint | null
  private hintWarning = false
  private listeners = new Set<(state: IdentityState) => void>()
  private pending: { refresh: boolean; work: Promise<IdentityState> } | null = null
  private queuedRefresh: { epoch: number; loginGeneration: number; work: Promise<IdentityState> } | null = null
  private interactiveLogin = false
  private loginGeneration = 0
  private logoutGeneration = 0
  private logoutWork: Promise<void> | null = null

  constructor(private readonly port: IdentityBrowserPort, private readonly revokeCloud: () => void,
    private readonly hints?: Pick<AccountHintStore, 'read' | 'write' | 'clear'>) {
    this.hint = hints?.read() ?? null
  }

  snapshot(): IdentityState {
    return { ...this.state, ...(this.hintWarning ? { warning: 'ACCOUNT_HINT_CLEAR_FAILED' as const } : {}), user: this.state.user ? { ...this.state.user } : null,
      offlineAccountHint: this.state.status === 'unavailable' && this.hint ? { ...this.hint } : null }
  }

  clearOfflineHint(): void {
    this.hint = null
    this.state = { ...this.state, epoch: this.state.epoch + 1 }
    try { this.clearPersistedHint() } finally { this.publish() }
  }

  private clearPersistedHint() {
    try {
      this.hints?.clear()
      this.hintWarning = false
    } catch {
      this.hintWarning = true
      throw new AccountHintClearError()
    }
  }

  private revokeAndClearHint(status: 'signed-out' | 'unavailable') {
    this.hint = null
    this.invalidate(status)
    try {
      const previouslyWarned = this.hintWarning
      this.clearPersistedHint()
      if (previouslyWarned) this.publish()
    } catch (error) {
      this.publish()
      throw error
    }
  }

  private persistHint(user: NonNullable<IdentityState['user']>) {
    const hint = { userId: user.id, nickname: user.nickname, updatedAt: new Date().toISOString() }
    this.hint = hint
    try { this.hints?.write(hint); this.hintWarning = false } catch { console.warn('ACCOUNT_HINT_WRITE_FAILED') }
  }

  private ready(user: NonNullable<IdentityState['user']>, origin: 'restored' | 'interactive', interactive: boolean) {
    const enteringReady = this.state.status !== 'ready' || this.state.user?.id !== user.id
    const switchingUser = this.state.user !== null && this.state.user.id !== user.id
    const nicknameChanged = this.state.status === 'ready' && this.state.user?.id === user.id && this.state.user.nickname !== user.nickname
    if (switchingUser) this.invalidate('checking')
    const epoch = this.state.epoch + (!switchingUser && (enteringReady || interactive) ? 1 : 0)
    this.state = { status: 'ready', user, epoch, authOrigin: origin, offlineAccountHint: null }
    if (!enteringReady && !nicknameChanged) return
    this.persistHint(user)
  }

  /** Zero-RTT local identity sync after a confirmed cloud profile update (e.g. nickname edit). */
  applyUpdatedProfile(profile: { id: string; nickname: string | null; version?: number }): IdentityState | null {
    if (this.state.status !== 'ready' || !this.state.user || this.state.user.id !== profile.id) {
      return null
    }
    const nextVersion = isNonNegativeSafeInteger(profile.version)
      ? profile.version
      : this.state.user.version
    const nextUser: NonNullable<IdentityState['user']> = {
      id: this.state.user.id,
      nickname: profile.nickname,
      ...(nextVersion !== undefined ? { version: nextVersion } : {})
    }
    this.state = { ...this.state, user: nextUser }
    this.persistHint(nextUser)
    this.publish()
    return this.snapshot()
  }

  /** Only invoked after the login window reaches the same-origin post-auth page. */
  async completeInteractiveLogin(canCommit: () => boolean): Promise<IdentityState> {
    if (this.logoutWork) throw new IdentityError('IDENTITY_UNAVAILABLE')
    if (this.interactiveLogin) throw new IdentityError('IDENTITY_CHANGED')
    const generation = this.logoutGeneration
    this.interactiveLogin = true
    this.loginGeneration++
    try {
      await this.pending?.work.catch(() => {})
      if (generation !== this.logoutGeneration || !canCommit()) throw new IdentityError('IDENTITY_CHANGED')
      return await this.runCheck(true, canCommit)
    } finally {
      this.interactiveLogin = false
    }
  }

  platformAccessDenied(epoch: number): void {
    if (this.state.epoch !== epoch || this.state.status !== 'ready') return
    this.revokeAndClearHint('unavailable')
  }

  invalidateOnlineSession(expectedEpoch: number): void {
    if (this.state.status === 'ready' && this.state.epoch === expectedEpoch) this.invalidate('unavailable')
  }

  subscribe(listener: (state: IdentityState) => void): () => void {
    this.listeners.add(listener)
    listener(this.snapshot())
    return () => { this.listeners.delete(listener) }
  }
  private publish() { for (const listener of this.listeners) listener(this.snapshot()) }
  private invalidate(status: IdentityState['status']) {
    this.state = { status, user: null, epoch: this.state.epoch + 1, authOrigin: null, offlineAccountHint: null }
    this.revokeCloud()
    this.publish()
  }

  /** Single-flight SDK restore/refresh, followed by canonical platform bootstrap. */
  check(refresh = false): Promise<IdentityState> {
    if (this.logoutWork) return Promise.reject(new IdentityError('IDENTITY_UNAVAILABLE'))
    const pending = this.pending
    if (this.interactiveLogin) {
      if (!refresh && pending) return pending.work
      return Promise.reject(new IdentityError('IDENTITY_CHANGED'))
    }
    const epoch = this.state.epoch
    const loginGeneration = this.loginGeneration
    const queued = this.queuedRefresh
    if (queued?.epoch === epoch && queued.loginGeneration === loginGeneration && (refresh || !pending)) return queued.work
    if (!pending) return this.runCheck(refresh)
    if (!refresh || pending.refresh) return pending.work

    // A normal restore cannot satisfy a forced refresh. Wait without transferring authority
    // to an identity that changed while the original check was in flight.
    const work = pending.work.catch(() => {}).then(() => {
      if (this.logoutWork || this.interactiveLogin || loginGeneration !== this.loginGeneration ||
        this.state.status !== 'ready' || this.state.epoch !== epoch) throw new IdentityError('IDENTITY_CHANGED')
      return this.runCheck(true)
    })
    this.queuedRefresh = { epoch, loginGeneration, work }
    void work.finally(() => { if (this.queuedRefresh?.work === work) this.queuedRefresh = null }).catch(() => {})
    return work
  }

  private runCheck(refresh: boolean, canCommit?: () => boolean): Promise<IdentityState> {
    const interactive = canCommit !== undefined
    if (!interactive && this.state.status !== 'ready') {
      const leavingOfflineOwner = this.state.status === 'unavailable' && this.hint !== null
      this.state = { ...this.state, status: 'checking', epoch: this.state.epoch + Number(leavingOfflineOwner) }
      this.publish()
    }
    const epoch = this.state.epoch
    const work = (async () => {
      try {
        if (!await this.port.restore(refresh)) {
          if (epoch !== this.state.epoch) throw new IdentityError('IDENTITY_CHANGED')
          if (interactive) throw new IdentityError('IDENTITY_UNAVAILABLE')
          this.revokeAndClearHint('signed-out')
        } else {
          const bootstrapped = await this.port.bootstrap()
          if (epoch !== this.state.epoch || (canCommit && !canCommit())) throw new IdentityError('IDENTITY_CHANGED')
          const user = projection(bootstrapped)
          const origin = interactive ? 'interactive' : this.state.user?.id === user.id
            ? this.state.authOrigin ?? 'restored' : 'restored'
          this.ready(user, origin, interactive)
        }
        this.publish()
        return this.snapshot()
      } catch (error) {
        if (epoch === this.state.epoch) {
          if (error instanceof IdentityError && error.code === 'PLATFORM_ACCESS_DENIED') {
            this.revokeAndClearHint('unavailable')
          } else if (!interactive) this.invalidate('unavailable')
        }
        throw error instanceof IdentityError || error instanceof AccountHintClearError ? error : new IdentityError('IDENTITY_UNAVAILABLE')
      }
    })()
    this.pending = { refresh, work }
    void work.finally(() => { if (this.pending?.work === work) this.pending = null }).catch(() => {})
    return work
  }

  /** Host-only capability: never expose this method through the ordinary UI bridge. */
  async withAuthorization<T>(operation: (authorization: string, identity: Pick<IdentityState, 'user' | 'epoch' | 'status'>) => Promise<T>): Promise<T> {
    if (this.state.status !== 'ready' || !this.state.user) throw new IdentityError('IDENTITY_UNAVAILABLE')
    const epoch = this.state.epoch
    let authorization: string
    try { authorization = await this.port.authorization() } catch {
      if (epoch === this.state.epoch) this.invalidate('unavailable')
      throw new IdentityError('IDENTITY_UNAVAILABLE')
    }
    if (epoch !== this.state.epoch || this.state.status !== 'ready') throw new IdentityError('IDENTITY_CHANGED')
    if (!/^Bearer [^\r\n]+$/.test(authorization)) {
      this.invalidate('unavailable')
      throw new IdentityError('IDENTITY_UNAVAILABLE')
    }
    const result = await operation(authorization, { status: 'ready', epoch, user: { ...this.state.user } })
    if (epoch !== this.state.epoch) throw new IdentityError('IDENTITY_CHANGED')
    return result
  }

  /** Host-only capability: submits sanitized support feedback using the active OAuth session. */
  async submitFeedback(payload: FeedbackSubmitPayload): Promise<FeedbackSubmitResult> {
    if (this.logoutWork || this.state.status !== 'ready' || !this.state.user) {
      return {
        ok: false,
        code: 'UNAUTHENTICATED',
        message: formatFeedbackErrorMessage('UNAUTHENTICATED')
      }
    }
    if (!this.port.submitFeedback) {
      return {
        ok: false,
        code: 'UNAVAILABLE',
        message: formatFeedbackErrorMessage('UNAVAILABLE')
      }
    }
    try {
      return await this.port.submitFeedback(payload)
    } catch {
      return {
        ok: false,
        code: 'UNAVAILABLE',
        message: formatFeedbackErrorMessage('UNAVAILABLE')
      }
    }
  }

  logout(): Promise<void> {
    if (this.logoutWork) return this.logoutWork
    this.logoutGeneration++
    let persistenceError: unknown
    try { this.revokeAndClearHint('signed-out') } catch (error) { persistenceError = error }
    const inFlight = this.pending?.work
    this.pending = null
    const work = (async () => {
      // A pending SDK restore must settle before signOut, otherwise it can recreate persistence.
      await inFlight?.catch(() => {})
      try { await this.port.logout() } catch { throw persistenceError ?? new IdentityError('IDENTITY_UNAVAILABLE') }
      if (persistenceError) throw persistenceError
    })()
    this.logoutWork = work
    void work.finally(() => { if (this.logoutWork === work) this.logoutWork = null }).catch(() => {})
    return work
  }

  /** Called when the dedicated auth host crashes; a UI panel closing must not call it. */
  hostUnavailable() { this.invalidate('unavailable') }
}
