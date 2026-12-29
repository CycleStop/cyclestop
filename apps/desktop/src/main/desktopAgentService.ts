import { sessionSource } from '../shared/buildIdentity'
import { randomUUID } from 'node:crypto'

export type AgentView = {
  state: 'off' | 'starting' | 'ready' | 'running' | 'disconnected' | 'stopping' | 'close_pending' | 'error'
  sessionId: string | null
  messages: Array<{ role: 'user' | 'assistant'; content: string }>
  error?: string
}
export interface DesktopAgentChannel {
  create(signal: AbortSignal): Promise<string>
  bind(sessionId: string, activationId: string, signal: AbortSignal): Promise<void>
  turn(text: string, context: unknown, signal: AbortSignal): Promise<string>
  closeSession(sessionId: string): Promise<void>
  disconnect(): void
}
export type PendingAgentSession = { version: 1; source: string; generation: string; sessionId: string | null }
export interface AgentSessionJournal {
 owner(): Promise<string>
 read(owner: string): Promise<PendingAgentSession | null>
 write(owner: string, value: PendingAgentSession | null): Promise<void>
}
export interface DesktopAgentOptions {
  journal?: AgentSessionJournal
  channel: DesktopAgentChannel
  authorized(): Promise<boolean>
  readContext(): Promise<unknown>
  onState(state: AgentView): void
  stopIo(): void
}

/** Host-owned lifecycle. Views subscribe; mounting/unmounting never starts or stops it. */
export class DesktopAgentService {
  private view: AgentView = { state: 'off', sessionId: null, messages: [] }
  private activation: AbortController | null = null
  private opening: Promise<void> | null = null
  private stopping: Promise<void> | null = null
  private creationUnconfirmed = false
  private owner: string | null = null
  private privateProjectionRevoked = false
  private generation = ''
  private recovery: Promise<void> | null = null
  constructor(private readonly options: DesktopAgentOptions) {}
  snapshot(): AgentView {
    const value=structuredClone(this.view)
    if(this.privateProjectionRevoked){value.messages=[];value.sessionId=null}
    return value
  }
  /** Identity revocation hides private UI immediately; internal close/journal retain their IDs. */
  revokeIdentity(): void {
    this.privateProjectionRevoked=true
    this.view.messages=[]
    this.options.onState(this.snapshot())
  }
  private set(patch: Partial<AgentView>) { this.view = { ...this.view, ...patch }; this.options.onState(this.snapshot()) }

  /** Reconcile only this authenticated owner's prior generation. Never resume a Turn. */
  recover(): Promise<void> {
    if (this.stopping) return this.stopping.then(() => this.recover())
    if (!this.options.journal || this.activation) return Promise.resolve()
    if (this.recovery) return this.recovery
    const journal = this.options.journal
    const task = (async () => {
      const owner = await journal.owner()
      const record = await journal.read(owner)
      if(await journal.owner()!==owner)return
      if (!record) {this.owner=owner;this.creationUnconfirmed=false;this.set({state:'off',sessionId:null,error:undefined});return}
      this.owner = owner; this.generation = record.generation
      this.creationUnconfirmed = !record.sessionId
      this.set({state:'close_pending',sessionId:record.sessionId,error:'SESSION_CLOSE_UNCONFIRMED'})
      if (!record.sessionId) return
      try {
        if (await journal.owner() !== owner) throw new Error('IDENTITY_CHANGED')
        await this.options.channel.closeSession(record.sessionId)
        await journal.write(owner,null)
        if(await journal.owner()!==owner)return
        this.set({state:'off',sessionId:null,error:undefined})
      } catch { /* Preserve the intent for later explicit stop/reconciliation. */ }
    })()
    this.recovery = task.catch(()=>{this.set({state:'close_pending',error:'SESSION_RECONCILIATION_REQUIRED'})}).finally(()=>{this.recovery=null})
    return this.recovery
  }
  private async savePending(sessionId: string | null) {
    if(this.options.journal && this.owner) await this.options.journal.write(this.owner,{version:1,source:sessionSource,generation:this.generation,sessionId})
  }
  private async clearPending() {
    if(this.options.journal && this.owner) await this.options.journal.write(this.owner,null)
  }

  start(): Promise<void> {
    if (this.opening) return this.opening
    if (this.stopping || this.view.state === 'close_pending') return Promise.reject(new Error('SESSION_CLOSE_PENDING'))
    if (this.activation) return Promise.resolve()
    const activation = new AbortController()
    this.activation = activation
    this.set({ state: 'starting', sessionId: null, messages: [], error: undefined })
    const task = (async () => {
      try {
        await this.recovery
        if (!await this.options.authorized()) throw new Error('LOGIN_REQUIRED')
        activation.signal.throwIfAborted()
        if(this.options.journal){
          this.owner=await this.options.journal.owner()
          const previous=await this.options.journal.read(this.owner)
          if(previous){this.creationUnconfirmed=!previous.sessionId;this.set({sessionId:previous.sessionId,state:'close_pending'});throw new Error('SESSION_CLOSE_PENDING')}
        }
        this.privateProjectionRevoked=false
        this.generation=randomUUID()
        await this.savePending(null)
        if(activation.signal.aborted){await this.clearPending();activation.signal.throwIfAborted()}
        this.creationUnconfirmed = true
        const sessionId = await this.options.channel.create(activation.signal)
        this.creationUnconfirmed = false
        // Retain a late create result so explicit stop can still close its session.
        this.set({ sessionId })
        await this.savePending(sessionId)
        activation.signal.throwIfAborted()
        await this.options.channel.bind(sessionId, randomUUID(), activation.signal)
        activation.signal.throwIfAborted()
        this.set({ state: 'ready' })
      } catch (error) {
        // Admission/input rejection proves creation did not happen. Transport
        // loss and server errors do not, so they must remain close_pending.
        if (error instanceof Error && /^(AGENT_HTTP_(400|401|403|404|405|409|413|422|429)|IDENTITY_UNAVAILABLE|IDENTITY_CHANGED|PLATFORM_ACCESS_DENIED)$/.test(error.message) && !this.view.sessionId) { await this.clearPending().catch(()=>{}); this.creationUnconfirmed = false }
        if (!activation.signal.aborted) {
          this.set({ state: this.view.sessionId || this.creationUnconfirmed ? 'close_pending' : 'error', error: this.creationUnconfirmed ? 'SESSION_CREATE_UNCONFIRMED' : error instanceof Error && error.message === 'LOGIN_REQUIRED' ? 'LOGIN_REQUIRED' : 'AGENT_START_FAILED' })
          this.options.channel.disconnect()
          this.activation = null
        }
      }
    })()
    this.opening = task.finally(() => { this.opening = null })
    return this.opening
  }

  async send(text: string): Promise<void> {
    if (!text.trim() || Buffer.byteLength(text) > 4096) throw new Error('INVALID_INPUT')
    if (this.view.state !== 'ready' || !this.activation) throw new Error('AGENT_NOT_READY')
    const activation = this.activation
    this.set({ state: 'running', error: undefined })
    let submitted = false
    try {
      if (!await this.options.authorized()) throw new Error('LOGIN_REQUIRED')
      activation.signal.throwIfAborted()
      const context = await this.options.readContext().catch(() => ({ version: 1, status: 'unavailable', error_code: 'STATE_UNAVAILABLE' }))
      activation.signal.throwIfAborted()
      this.set({ messages: [...this.view.messages, { role: 'user', content: text }] })
      submitted = true
      const result = await this.options.channel.turn(text, context, activation.signal)
      activation.signal.throwIfAborted()
      this.set({ state: 'ready', messages: [...this.view.messages, { role: 'assistant', content: result }] })
    } catch (error) {
      // Revoke local I/O on admission failure; never replay submitted work.
      if (!activation.signal.aborted) {
        this.options.stopIo()
        this.options.channel.disconnect()
        this.set({ state: 'disconnected', error: submitted ? 'TURN_RESULT_UNCONFIRMED' : error instanceof Error && error.message === 'LOGIN_REQUIRED' ? 'LOGIN_REQUIRED' : 'TURN_NOT_SUBMITTED' })
      }
    }
  }

  disconnected(): void {
    if (this.activation && this.view.state !== 'stopping') this.set({ state: 'disconnected', error: 'CONNECTION_LOST' })
  }

  stop(closeRevoked?: { sessionId: string; done: Promise<boolean> }): Promise<void> {
    if (this.stopping) return this.stopping
    this.activation?.abort()
    this.options.stopIo()
    this.set({ state: 'stopping' })
    const task = (async () => {
      await this.recovery
      await this.opening
      const sessionId = this.view.sessionId
      try {
        if (this.creationUnconfirmed) throw new Error('SESSION_CREATE_UNCONFIRMED')
        if (sessionId) {
          if (closeRevoked?.sessionId === sessionId) {
            if (!await closeRevoked.done) throw new Error('SESSION_CLOSE_UNCONFIRMED')
          } else {
            if(this.options.journal && await this.options.journal.owner()!==this.owner)throw new Error('IDENTITY_CHANGED')
            await this.options.channel.closeSession(sessionId)
          }
        }
        await this.clearPending()
        this.set({ state: 'off', sessionId: null, error: undefined })
      } catch {
        this.set({ state: 'close_pending', error: 'SESSION_CLOSE_UNCONFIRMED' })
      } finally {
        this.options.channel.disconnect()
        this.activation = null
      }
    })()
    this.stopping = task.finally(() => { this.stopping = null })
    return this.stopping
  }
}
