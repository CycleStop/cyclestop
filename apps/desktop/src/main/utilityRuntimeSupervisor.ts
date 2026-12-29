import { buildIdentity } from '../shared/buildIdentity'
import { randomUUID } from 'node:crypto'

import {
  BEFORE_QUIT_BUDGET_MS,
  type WorkerAddonInfo,
  type WorkerRequest,
  type WorkerResponse
} from '../shared/runtimeBridge'
import type {
  WorkerAttachPortEnvelope,
  WorkerMessageEventLike,
  WorkerMessagePortLike
} from './runtimeWorker'

export type ShutdownFacts = {
  safe: boolean
  release?: { attempted?: boolean; status?: string }
  disconnect?: {
    success?: boolean
    trainer?: { success?: boolean }
    heart_rate?: { success?: boolean }
  }
  shutdown?: {
    trainer_disconnect_confirmed?: boolean
    heart_rate_disconnect_confirmed?: boolean
  }
}

const ALLOWED_OS_ENV_KEYS_UPPER = new Set<string>([
  'PATH',
  'HOME',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'APPDATA',
  'LOCALAPPDATA',
  'TMPDIR',
  'TEMP',
  'TMP',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TZ',
  'SYSTEMROOT',
  'WINDIR'
])

const ALLOWED_CYCLESTOP_ENV_KEYS = new Set<string>([
  'CYCLESTOP_ADAPTER',
  'CYCLESTOP_RUNTIME_CONFIG',
  'CYCLESTOP_RUNTIME_LOG',
  'CYCLESTOP_FIXTURE_DIR',
  'CYCLESTOP_TRAINING_STATE_PATH',
  'CYCLESTOP_USER_DATA_DIR',
  'CYCLESTOP_FAKE_FAILURES',
  'CYCLESTOP_FAKE_DELAYS',
  'CYCLESTOP_NATIVE_ADDON_PATH',
  'CYCLESTOP_PACKAGED',
  'CYCLEKIT_BLE_MAX_ERG_WATTS'
])

const DEV_ONLY_CYCLESTOP_ENV_KEYS = new Set<string>([
  'CYCLESTOP_ADAPTER',
  'CYCLESTOP_FAKE_FAILURES',
  'CYCLESTOP_FAKE_DELAYS',
  'CYCLESTOP_NATIVE_ADDON_PATH'
])

export const CYCLEKIT_BLE_MAX_ERG_WATTS_RANGE = {
  min: 1,
  max: 2_000
} as const

/**
 * Validates `CYCLEKIT_BLE_MAX_ERG_WATTS` (`AUD-03` / `R2-01`): accepts ONLY strict
 * ASCII integer digits (`^\d+$`) within `1..=2000` watts so TS and Rust
 * (`BleSafetyLimits::from_env`) enforce an identical 1:1 contract.
 */
export function parseValidBleMaxErgWatts(raw: string): string | null {
  const trimmed = raw.trim()
  if (!/^\d+$/.test(trimmed)) return null
  const value = Number.parseInt(trimmed, 10)
  if (
    !Number.isSafeInteger(value) ||
    value < CYCLEKIT_BLE_MAX_ERG_WATTS_RANGE.min ||
    value > CYCLEKIT_BLE_MAX_ERG_WATTS_RANGE.max
  ) {
    return null
  }
  return String(value)
}

export const ALLOWED_WORKER_ENV_KEYS: ReadonlySet<string> = new Set<string>([
  ...ALLOWED_OS_ENV_KEYS_UPPER,
  ...ALLOWED_CYCLESTOP_ENV_KEYS
])

function isAllowedWorkerEnvKey(key: string, isPackaged = false): boolean {
  if (isPackaged && DEV_ONLY_CYCLESTOP_ENV_KEYS.has(key)) return false
  if (ALLOWED_CYCLESTOP_ENV_KEYS.has(key)) return true
  return ALLOWED_OS_ENV_KEYS_UPPER.has(key.toUpperCase())
}

/**
 * Pure strict allowlist sanitizer for the UtilityProcess environment (`P2-10` / `P0-7` / `AUD-03`).
 * Never inherits arbitrary `process.env` entries or secret tokens/keys.
 * When `isPackaged: true`, strips dev-only addon/adapter override variables and sets `CYCLESTOP_PACKAGED=1`,
 * while still forwarding validated non-secret Human Safety Gate caps (`CYCLEKIT_BLE_MAX_ERG_WATTS`).
 */
export function buildSanitizedWorkerEnv(
  sourceEnv: NodeJS.ProcessEnv = process.env,
  extraEnv?: Record<string, string | undefined>,
  options?: { isPackaged?: boolean; legacyLimitVariable?: string }
): Record<string, string> {
  const isPackaged = options?.isPackaged === true
  const sanitized: Record<string, string> = {}

  const apply = (entries: Record<string, string | undefined> | undefined): void => {
    if (!entries) return
    for (const [key, value] of Object.entries(entries)) {
      if (typeof value !== 'string') continue
      if (!isAllowedWorkerEnvKey(key, isPackaged)) continue
      if (key === 'CYCLEKIT_BLE_MAX_ERG_WATTS') continue
      const upper = key.toUpperCase()
      if (ALLOWED_OS_ENV_KEYS_UPPER.has(upper)) {
        for (const existingKey of Object.keys(sanitized)) {
          if (existingKey !== key && existingKey.toUpperCase() === upper) {
            delete sanitized[existingKey]
          }
        }
      }
      sanitized[key] = value
    }
  }

  apply(sourceEnv)
  apply(extraEnv)

  // R2-01 fail-closed contract: when CYCLEKIT_BLE_MAX_ERG_WATTS is unset or blank,
  // omit it (Rust defaults to 2000W); when explicitly set to any invalid value
  // (e.g. "250.0", "250.5", "0", "-5", "2001", "abc"), THROW instead of
  // silently dropping and widening the hardware safety cap to 2000W.
  const limitKey = 'CYCLEKIT_BLE_MAX_ERG_WATTS'
  for (const capKey of [limitKey, options?.legacyLimitVariable]) {
    if (!capKey) continue
    const hasExtraCap =
      extraEnv !== undefined &&
      Object.prototype.hasOwnProperty.call(extraEnv, capKey) &&
      typeof extraEnv[capKey] === 'string'
    const rawCap = hasExtraCap
      ? extraEnv[capKey]
      : typeof sourceEnv?.[capKey] === 'string'
        ? sourceEnv[capKey]
        : undefined
    if (typeof rawCap === 'string') {
      const trimmed = rawCap.trim()
      if (trimmed.length > 0) {
        const validated = parseValidBleMaxErgWatts(trimmed)
        if (validated === null) {
          throw new Error(
            `INVALID_SAFETY_LIMIT: Invalid ${capKey}=${JSON.stringify(rawCap)} — expected integer ${CYCLEKIT_BLE_MAX_ERG_WATTS_RANGE.min}..=${CYCLEKIT_BLE_MAX_ERG_WATTS_RANGE.max}`
          )
        }
        // Preserve the primary key precedence and send only the validated native key.
        sanitized[limitKey] ??= validated
      }
    }
  }

  if (isPackaged) {
    sanitized.CYCLESTOP_PACKAGED = '1'
  }
  return sanitized
}

export interface UtilityProcessLike {
  readonly pid?: number
  readonly stdout: NodeJS.ReadableStream | null
  readonly stderr: NodeJS.ReadableStream | null
  postMessage(message: unknown, transfer?: unknown[]): void
  kill(): boolean
  on(event: 'exit', listener: (code: number) => void): unknown
  once(event: 'exit', listener: (code: number) => void): unknown
  off?(event: 'exit', listener: (code: number) => void): unknown
  on(event: 'spawn', listener: () => void): unknown
  once(event: 'spawn', listener: () => void): unknown
  on(event: 'error', listener: (type: string, location: string, report: string) => void): unknown
}

export interface MessageChannelLike {
  port1: WorkerMessagePortLike
  port2: WorkerMessagePortLike
}

export interface UtilityProcessForkOptions {
  stdio: 'pipe'
  env: Record<string, string>
  serviceName: string
  cwd?: string
  disclaim?: boolean
}

export interface UtilityProcessSpawner {
  fork(modulePath: string, args: string[], options: UtilityProcessForkOptions): UtilityProcessLike
  createMessageChannel(): MessageChannelLike
}

export type UtilityRuntimeStatusState = 'stopped' | 'starting' | 'ready' | 'lost' | 'failed'

export type UtilityRuntimeStatus = {
  state: UtilityRuntimeStatusState
  runtimeGenerationId: string
  code?: string
  detail?: string
}

export class UtilityRuntimeBootstrapError extends Error {
  readonly code: string
  readonly addonPath?: string
  readonly addonExists?: boolean

  constructor(params: {
    code: string
    message: string
    addonPath?: string
    addonExists?: boolean
  }) {
    super(params.message)
    this.name = 'UtilityRuntimeBootstrapError'
    this.code = params.code
    this.addonPath = params.addonPath
    this.addonExists = params.addonExists
  }
}

export type UtilityRuntimeLogEntry = {
  stream: 'stdout' | 'stderr' | 'lifecycle'
  level: 'info' | 'warn' | 'error'
  message: string
  timestamp: number
  generationId: string
}

export type UtilityRuntimeFatalCrashReason =
  | 'active_ride_crash'
  | 'post_fallback_crash'
  | 'restart_limit_exceeded'
  | 'restart_failed'

export type UtilityRuntimeFatalCrashEvent = {
  reason: UtilityRuntimeFatalCrashReason
  exitCode: number | null
  runtimeGenerationId: string
  safe: false
  releaseConfirmed: false
  trainerDisconnectConfirmed: false
  restartBlocked: true
  message: string
  occurredAt: number
}

export type UtilityRuntimeSessionHandle = {
  port: WorkerMessagePortLike
  generationId: string
  addonInfo: WorkerAddonInfo
}

export type RuntimeGenerationChangeEvent = {
  previousGenerationId: string | null
  generationId: string
  port: WorkerMessagePortLike
  addonInfo: WorkerAddonInfo
  reason: 'initial_start' | 'idle_crash_restart'
}

export type UtilityStopOptions = {
  totalBudgetMs?: number
  nativeShutdownMs?: number
  workerExitWaitMs?: number
  hardKillMs?: number
  requestId?: string
  endOperationId?: string | null
}

export type UtilityStopResult = {
  facts: ShutdownFacts
  processExited: boolean
  hardKilled: boolean
  timedOut: boolean
  elapsedMs: number
}

export type UtilityRuntimeSupervisorOptions = {
  workerPath: string
  args?: string[]
  cwd?: string
  serviceName?: string
  addonPath?: string
  isPackaged?: boolean
  sourceEnv?: NodeJS.ProcessEnv
  extraEnv?: Record<string, string | undefined>
  startupTimeoutMs?: number
  restartBackoffMs?: number[]
  maxRestartsInWindow?: number
  restartWindowMs?: number
  isActiveRideOrFallback?: () => boolean
  spawner?: UtilityProcessSpawner
  logger?: (entry: UtilityRuntimeLogEntry) => void
  generateId?: () => string
  now?: () => number
}

export function makeUnconfirmedShutdownFacts(reason?: string, budgetMs?: number): ShutdownFacts & {
  reason?: string
  budget_ms?: number
} {
  return {
    safe: false,
    ...(reason ? { reason } : {}),
    ...(budgetMs !== undefined ? { budget_ms: budgetMs } : {}),
    release: { status: 'unconfirmed' },
    disconnect: {
      success: false,
      trainer: { success: false },
      heart_rate: { success: false }
    },
    shutdown: {
      trainer_disconnect_confirmed: false,
      heart_rate_disconnect_confirmed: false
    }
  }
}

function isShutdownFactsObject(value: unknown): value is ShutdownFacts {
  return Boolean(
    value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      typeof (value as Record<string, unknown>).safe === 'boolean'
  )
}

async function loadDefaultElectronSpawner(): Promise<UtilityProcessSpawner> {
  const electron = await import('electron')
  return {
    fork(modulePath, args, options) {
      return electron.utilityProcess.fork(modulePath, args, {
        stdio: options.stdio,
        env: options.env,
        serviceName: options.serviceName,
        ...(options.cwd ? { cwd: options.cwd } : {}),
        disclaim: options.disclaim ?? false
      })
    },
    createMessageChannel() {
      return new electron.MessageChannelMain()
    }
  }
}

function defaultSupervisorLogger(entry: UtilityRuntimeLogEntry): void {
  try {
    process.stderr.write(
      `[utility-runtime:${entry.stream}:${entry.level}] (${entry.generationId}) ${entry.message}\n`
    )
  } catch {
    // Best-effort diagnostic logging only.
  }
}

const DEFAULT_RESTART_BACKOFF_MS = [500, 1_500, 3_000]
const DEFAULT_MAX_RESTARTS_IN_WINDOW = 3
const DEFAULT_RESTART_WINDOW_MS = 60_000
const DEFAULT_STARTUP_TIMEOUT_MS = 10_000
const DEFAULT_SERVICE_NAME = 'CycleStop Runtime'

/**
 * Supervises the Electron `UtilityProcess` hosting `cyclekit-napi`.
 *
 * Enforces:
 * - Strict environment allowlist (`buildSanitizedWorkerEnv`)
 * - Structured stdout/stderr redirection
 * - 5s `before-quit` budget (`3800ms` async shutdown + `700ms` exit wait + `500ms` hard kill)
 * - Honest safety reporting (never fabricates `safe: true` or `trainer_disconnect_confirmed: true`)
 * - Crash isolation: bounded idle restart with fresh `runtimeGenerationId` vs zero auto-restart
 *   during active ride or after `fallbackEnd`.
 */
export class UtilityRuntimeSupervisor {
  private readonly workerPath: string
  private readonly args: string[]
  private readonly cwd?: string
  private readonly serviceName: string
  private readonly addonPath?: string
  private readonly isPackaged: boolean
  private readonly sourceEnv?: NodeJS.ProcessEnv
  private readonly extraEnv?: Record<string, string | undefined>
  private readonly startupTimeoutMs: number
  private readonly restartBackoffMs: number[]
  private readonly maxRestartsInWindow: number
  private readonly restartWindowMs: number
  private readonly isActiveRideOrFallbackCallback?: () => boolean
  private readonly logger: (entry: UtilityRuntimeLogEntry) => void
  private readonly generateId: () => string
  private readonly now: () => number

  private spawner: UtilityProcessSpawner | null
  private child: UtilityProcessLike | null = null
  private childExited = true
  private port: WorkerMessagePortLike | null = null
  private addonInfo: WorkerAddonInfo | null = null
  private generationId: string
  private status: UtilityRuntimeStatus
  private stopping = false
  private rideActive = false
  private fallbackEnded = false
  private terminalCrashLock = false
  private hasLaunchedOnce = false
  private restartTimer: ReturnType<typeof setTimeout> | null = null
  private readonly restartTimestamps: number[] = []
  private readonly statusListeners = new Set<(status: UtilityRuntimeStatus) => void>()
  private readonly fatalCrashListeners = new Set<(event: UtilityRuntimeFatalCrashEvent) => void>()
  private readonly generationListeners = new Set<(event: RuntimeGenerationChangeEvent) => void>()

  constructor(options: UtilityRuntimeSupervisorOptions) {
    this.workerPath = options.workerPath
    this.args = options.args ? [...options.args] : []
    this.cwd = options.cwd
    this.serviceName = options.serviceName ?? DEFAULT_SERVICE_NAME
    this.addonPath = options.addonPath
    this.isPackaged = options.isPackaged === true
    this.sourceEnv = options.sourceEnv
    this.extraEnv = options.extraEnv
    this.startupTimeoutMs = options.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS
    this.restartBackoffMs =
      options.restartBackoffMs && options.restartBackoffMs.length > 0
        ? [...options.restartBackoffMs]
        : [...DEFAULT_RESTART_BACKOFF_MS]
    this.maxRestartsInWindow = options.maxRestartsInWindow ?? DEFAULT_MAX_RESTARTS_IN_WINDOW
    this.restartWindowMs = options.restartWindowMs ?? DEFAULT_RESTART_WINDOW_MS
    this.isActiveRideOrFallbackCallback = options.isActiveRideOrFallback
    this.spawner = options.spawner ?? null
    this.logger = options.logger ?? defaultSupervisorLogger
    this.generateId = options.generateId ?? randomUUID
    this.now = options.now ?? (() => Date.now())

    this.generationId = this.generateId()
    this.status = { state: 'stopped', runtimeGenerationId: this.generationId }
  }

  setRideActive(active: boolean): void {
    this.rideActive = active
    if (active && this.restartTimer) {
      clearTimeout(this.restartTimer)
      this.restartTimer = null
    }
  }

  markFallbackEnded(): void {
    this.fallbackEnded = true
    if (this.restartTimer) {
      clearTimeout(this.restartTimer)
      this.restartTimer = null
    }
  }

  isActiveRideOrFallback(): boolean {
    return this.rideActive || this.fallbackEnded || Boolean(this.isActiveRideOrFallbackCallback?.())
  }

  getStatus(): UtilityRuntimeStatus {
    return { ...this.status }
  }

  getGenerationId(): string {
    return this.generationId
  }

  getPort(): WorkerMessagePortLike | null {
    return this.port
  }

  getAddonInfo(): WorkerAddonInfo | null {
    return this.addonInfo ? { ...this.addonInfo } : null
  }

  isRestartBlocked(): boolean {
    return this.terminalCrashLock
  }

  onStatus(listener: (status: UtilityRuntimeStatus) => void): () => void {
    this.statusListeners.add(listener)
    return () => this.statusListeners.delete(listener)
  }

  onFatalCrash(listener: (event: UtilityRuntimeFatalCrashEvent) => void): () => void {
    this.fatalCrashListeners.add(listener)
    return () => this.fatalCrashListeners.delete(listener)
  }

  onGenerationChanged(listener: (event: RuntimeGenerationChangeEvent) => void): () => void {
    this.generationListeners.add(listener)
    return () => this.generationListeners.delete(listener)
  }

  async start(): Promise<UtilityRuntimeSessionHandle> {
    if (this.terminalCrashLock) {
      throw new Error(
        'UtilityProcess restart is blocked after an unconfirmed active-ride or post-fallback crash; restart the application'
      )
    }
    if (this.child && !this.childExited && this.port && this.addonInfo) {
      return {
        port: this.port,
        generationId: this.generationId,
        addonInfo: this.addonInfo
      }
    }
    this.stopping = false
    this.clearRestartTimer()
    return this.launchWorker('initial_start', null)
  }

  /**
   * Executes graceful `before-quit` shutdown within `BEFORE_QUIT_BUDGET_MS`
   * (`3800ms` native async shutdown + `700ms` exit wait + `500ms` hard kill = `5000ms`).
   * Never fabricates `safe: true` or `trainer_disconnect_confirmed: true`.
   */
  async stop(options?: UtilityStopOptions): Promise<UtilityStopResult> {
    const startedAt = this.now()
    this.stopping = true
    this.clearRestartTimer()

    const totalBudgetMs = Math.max(1, options?.totalBudgetMs ?? BEFORE_QUIT_BUDGET_MS.total)
    const configuredNativeMs = Math.max(
      1,
      Math.min(options?.nativeShutdownMs ?? BEFORE_QUIT_BUDGET_MS.runtimeShutdown, totalBudgetMs)
    )
    const configuredExitWaitMs = Math.max(
      0,
      options?.workerExitWaitMs ?? BEFORE_QUIT_BUDGET_MS.workerExitWait
    )
    const configuredHardKillMs = Math.max(
      0,
      options?.hardKillMs ?? BEFORE_QUIT_BUDGET_MS.hardKill
    )
    const totalDeadline = startedAt + totalBudgetMs

    const child = this.child
    const port = this.port
    const wasReady = this.status.state === 'ready'

    if (!child || this.childExited) {
      this.cleanupActiveHandles()
      this.emitStatus({ state: 'stopped', runtimeGenerationId: this.generationId })
      return {
        facts: makeUnconfirmedShutdownFacts('worker_not_running', configuredNativeMs),
        processExited: true,
        hardKilled: false,
        timedOut: false,
        elapsedMs: Math.max(0, this.now() - startedAt)
      }
    }

    let exited: boolean = this.childExited
    let resolveExit: (() => void) | null = null
    const exitPromise = new Promise<void>((resolve) => {
      if (exited) {
        resolve()
        return
      }
      resolveExit = resolve
    })
    const onExit = () => {
      exited = true
      this.childExited = true
      resolveExit?.()
      resolveExit = null
    }
    child.once('exit', onExit)

    let facts: ShutdownFacts | null = null
    let timedOut = false
    let hardKilled = false

    try {
      // Phase 1: Async native shutdown over MessagePort (up to 3,800ms).
      if (port && wasReady) {
        const remainingForNative = Math.max(
          1,
          Math.min(configuredNativeMs, totalDeadline - this.now())
        )
        const shutdownAttempt = await this.sendShutdownRequest(
          port,
          remainingForNative,
          exitPromise,
          options?.requestId,
          options?.endOperationId ?? null
        )
        if (shutdownAttempt.timedOut) {
          timedOut = true
          facts = makeUnconfirmedShutdownFacts('shutdown_timeout', remainingForNative)
        } else if (shutdownAttempt.facts) {
          facts = shutdownAttempt.facts
        } else {
          facts = makeUnconfirmedShutdownFacts(
            shutdownAttempt.reason ?? 'shutdown_unconfirmed',
            remainingForNative
          )
        }
      } else {
        // Safety invariant: never fabricate device-safe facts before readiness.
        facts = makeUnconfirmedShutdownFacts('worker_not_ready', configuredNativeMs)
      }

      // Phase 2: Wait for clean worker exit (up to 700ms, leaving room for hard kill budget).
      if (!exited) {
        const remainingBeforeHardKill = Math.max(
          0,
          totalDeadline - this.now() - configuredHardKillMs
        )
        const exitWaitMs = Math.min(configuredExitWaitMs, remainingBeforeHardKill)
        if (exitWaitMs > 0) {
          await this.waitForExitWithTimeout(exitPromise, exitWaitMs)
        }
      }

      // Phase 3: Hard kill fallback within remaining budget (up to 500ms, total <= 5,000ms).
      if (!exited) {
        timedOut = true
        hardKilled = true
        this.log('warn', 'lifecycle', 'worker did not exit cleanly within budget; invoking hard kill')
        try {
          child.kill()
        } catch (error) {
          this.log('error', 'lifecycle', `child.kill() failed: ${String(error)}`)
        }
        const remainingForKill = Math.max(0, totalDeadline - this.now())
        const killWaitMs = Math.min(configuredHardKillMs, remainingForKill)
        if (killWaitMs > 0) {
          await this.waitForExitWithTimeout(exitPromise, killWaitMs)
        }
      }

      // If we timed out or had to hard-kill without a confirmed native shutdown, guarantee safe=false.
      if (!facts || timedOut || hardKilled) {
        facts = makeUnconfirmedShutdownFacts(
          hardKilled ? 'hard_kill_after_timeout' : 'shutdown_timeout',
          configuredNativeMs
        )
      }

      return {
        facts,
        processExited: exited,
        hardKilled,
        timedOut,
        elapsedMs: Math.max(0, this.now() - startedAt)
      }
    } finally {
      child.off?.('exit', onExit)
      this.cleanupActiveHandles()
      this.emitStatus({ state: 'stopped', runtimeGenerationId: this.generationId })
    }
  }

  private async launchWorker(
    reason: 'initial_start' | 'idle_crash_restart',
    previousGenerationId: string | null
  ): Promise<UtilityRuntimeSessionHandle> {
    const spawner = this.spawner ?? (await loadDefaultElectronSpawner())
    this.spawner = spawner

    const generationId = this.hasLaunchedOnce ? this.generateId() : this.generationId
    this.hasLaunchedOnce = true
    this.generationId = generationId
    this.emitStatus({ state: 'starting', runtimeGenerationId: generationId })

    let sanitizedEnv: Record<string, string>
    try {
      sanitizedEnv = buildSanitizedWorkerEnv(this.sourceEnv ?? process.env, this.extraEnv, {
        legacyLimitVariable: buildIdentity?.legacyLimitVariable,
        isPackaged: this.isPackaged
      })
    } catch (error) {
      this.emitStatus({
        state: 'failed',
        runtimeGenerationId: generationId,
        detail: error instanceof Error ? error.message : String(error)
      })
      throw error
    }
    const child = spawner.fork(this.workerPath, this.args, {
      stdio: 'pipe',
      env: sanitizedEnv,
      serviceName: this.serviceName,
      ...(this.cwd ? { cwd: this.cwd } : {}),
      disclaim: false
    })
    const channel = spawner.createMessageChannel()

    this.child = child
    this.childExited = false
    this.port = channel.port1
    this.addonInfo = null

    this.pipeStreamToLogger(child.stdout, 'stdout', generationId)
    this.pipeStreamToLogger(child.stderr, 'stderr', generationId)

    child.on('error', (type, location, report) => {
      this.log('error', 'lifecycle', `UtilityProcess fatal error (${type} @ ${location}): ${report}`)
    })

    const attachEnvelope: WorkerAttachPortEnvelope = {
      kind: 'attach-port',
      ...(!this.isPackaged && this.addonPath ? { addonPath: this.addonPath } : {})
    }
    channel.port1.start?.()
    child.postMessage(attachEnvelope, [channel.port2])

    let addonInfo: WorkerAddonInfo
    try {
      addonInfo = await this.waitForReady(child, channel.port1, this.startupTimeoutMs)
    } catch (error) {
      if (this.child === child) {
        try {
          child.kill()
        } catch {
          // Best-effort cleanup on startup failure.
        }
        this.cleanupActiveHandles()
        const errorCode =
          error instanceof UtilityRuntimeBootstrapError
            ? error.code
            : error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string'
              ? (error as { code: string }).code
              : undefined
        this.emitStatus({
          state: 'failed',
          runtimeGenerationId: generationId,
          ...(errorCode ? { code: errorCode } : {}),
          detail: error instanceof Error ? error.message : String(error)
        })
      }
      throw error
    }

    if (this.child !== child || this.stopping) {
      try {
        child.kill()
      } catch {
        // Cancelled concurrently during stop().
      }
      channel.port1.close?.()
      throw new Error('UtilityProcess startup cancelled')
    }

    this.addonInfo = addonInfo
    this.emitStatus({ state: 'ready', runtimeGenerationId: generationId })

    child.once('exit', (code: number) => {
      this.handleChildExit(child, generationId, code)
    })

    const changeEvent: RuntimeGenerationChangeEvent = {
      previousGenerationId,
      generationId,
      port: channel.port1,
      addonInfo,
      reason
    }
    for (const listener of this.generationListeners) {
      listener(changeEvent)
    }

    return {
      port: channel.port1,
      generationId,
      addonInfo
    }
  }

  private waitForReady(
    child: UtilityProcessLike,
    port: WorkerMessagePortLike,
    timeoutMs: number
  ): Promise<WorkerAddonInfo> {
    return new Promise<WorkerAddonInfo>((resolve, reject) => {
      let settled = false
      const cleanup = () => {
        clearTimeout(timer)
        if (port.off) port.off('message', onMessage)
        else port.removeListener?.('message', onMessage)
        child.off?.('exit', onEarlyExit)
      }
      const finish = (err: Error | null, info?: WorkerAddonInfo) => {
        if (settled) return
        settled = true
        cleanup()
        if (err) reject(err)
        else resolve(info!)
      }

      const timer = setTimeout(() => {
        const timeoutErr = Object.assign(
          new Error(`UtilityProcess readiness timeout after ${timeoutMs}ms`),
          { code: 'RUNTIME_START_TIMEOUT' }
        )
        finish(timeoutErr)
      }, timeoutMs)

      const onEarlyExit = (code: number) => {
        this.childExited = true
        const exitErr = Object.assign(
          new Error(`UtilityProcess exited before ready with code ${code}`),
          { code: 'WORKER_EARLY_EXIT' }
        )
        finish(exitErr)
      }

      const onMessage = (event: WorkerMessageEventLike) => {
        const msg = event.data as Record<string, unknown> | null | undefined
        if (!msg || typeof msg !== 'object') return
        if (msg.kind === 'ready' && msg.addon && typeof msg.addon === 'object') {
          finish(null, msg.addon as WorkerAddonInfo)
          return
        }
        if (msg.kind === 'bootstrap-error') {
          const code =
            typeof msg.code === 'string' && msg.code.trim().length > 0
              ? msg.code.trim()
              : 'BOOTSTRAP_ERROR'
          const rawMessage =
            typeof msg.message === 'string' && msg.message.trim().length > 0
              ? msg.message.trim()
              : 'Failed to bootstrap native addon'
          const addonPath = typeof msg.addonPath === 'string' ? msg.addonPath : undefined
          const addonExists = typeof msg.addonExists === 'boolean' ? msg.addonExists : undefined
          const missingSuffix =
            addonExists === false
              ? ` (addon missing: ${addonPath && addonPath.length > 0 ? addonPath : 'unknown'})`
              : ''
          const detail = `${code}: ${rawMessage}${missingSuffix}`
          this.log(
            'error',
            'lifecycle',
            `bootstrap-error code=${code} addonExists=${String(addonExists)} addonPath=${addonPath ?? ''} message=${rawMessage}`
          )
          finish(
            new UtilityRuntimeBootstrapError({
              code,
              message: detail,
              addonPath,
              addonExists
            })
          )
        }
      }

      port.on('message', onMessage)
      child.once('exit', onEarlyExit)
    })
  }

  private sendShutdownRequest(
    port: WorkerMessagePortLike,
    budgetMs: number,
    exitPromise: Promise<void>,
    requestId?: string,
    endOperationId?: string | null
  ): Promise<{ facts: ShutdownFacts | null; timedOut: boolean; reason?: string }> {
    return new Promise((resolve) => {
      let settled = false
      const id = randomUUID()

      const cleanup = () => {
        clearTimeout(timer)
        if (port.off) port.off('message', onMessage)
        else port.removeListener?.('message', onMessage)
      }
      const finish = (result: { facts: ShutdownFacts | null; timedOut: boolean; reason?: string }) => {
        if (settled) return
        settled = true
        cleanup()
        resolve(result)
      }

      const timer = setTimeout(() => {
        finish({ facts: null, timedOut: true, reason: 'shutdown_timeout' })
      }, budgetMs)

      const onMessage = (event: WorkerMessageEventLike) => {
        const msg = event.data as Partial<WorkerResponse> | null | undefined
        if (!msg || typeof msg !== 'object' || msg.kind !== 'response' || msg.id !== id) {
          return
        }
        if (msg.ok === true && isShutdownFactsObject(msg.result)) {
          finish({ facts: msg.result, timedOut: false })
        } else if (msg.ok === false) {
          finish({
            facts: null,
            timedOut: false,
            reason: msg.error?.code ?? 'shutdown_error'
          })
        } else {
          finish({ facts: null, timedOut: false, reason: 'invalid_shutdown_response' })
        }
      }

      void exitPromise.then(() => {
        finish({ facts: null, timedOut: false, reason: 'worker_exited_before_shutdown_reply' })
      })

      port.on('message', onMessage)
      const request: WorkerRequest = {
        kind: 'request',
        id,
        method: 'runtime.shutdown',
        params: {
          budgetMs,
          ...(requestId ? { request_id: requestId } : {}),
          ...(endOperationId !== undefined ? { end_operation_id: endOperationId } : {})
        },
        timeoutMs: budgetMs
      }
      try {
        port.postMessage(request)
      } catch {
        finish({ facts: null, timedOut: false, reason: 'shutdown_post_failed' })
      }
    })
  }

  private waitForExitWithTimeout(exitPromise: Promise<void>, timeoutMs: number): Promise<boolean> {
    if (timeoutMs <= 0) return Promise.resolve(this.childExited)
    return new Promise<boolean>((resolve) => {
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        resolve(false)
      }, timeoutMs)

      void exitPromise.then(() => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(true)
      })
    })
  }

  private handleChildExit(child: UtilityProcessLike, exitedGenerationId: string, code: number): void {
    if (this.child !== child) return
    this.childExited = true
    this.cleanupActiveHandles()

    if (this.stopping) return

    const detail = `UtilityProcess exited unexpectedly with code ${code}`
    this.log('error', 'lifecycle', detail)
    this.emitStatus({
      state: 'lost',
      runtimeGenerationId: exitedGenerationId,
      detail
    })

    // P1-6 Crash Isolation Invariant:
    // Active ride OR post-fallbackEnd crashes NEVER auto-restart; UI must prompt user to
    // verify physical trainer resistance and restart the App.
    if (this.fallbackEnded || this.rideActive || Boolean(this.isActiveRideOrFallbackCallback?.())) {
      this.terminalCrashLock = true
      const reason: UtilityRuntimeFatalCrashReason = this.fallbackEnded
        ? 'post_fallback_crash'
        : 'active_ride_crash'
      this.emitFatalCrash({
        reason,
        exitCode: Number.isFinite(code) ? code : null,
        runtimeGenerationId: exitedGenerationId,
        safe: false,
        releaseConfirmed: false,
        trainerDisconnectConfirmed: false,
        restartBlocked: true,
        message:
          reason === 'post_fallback_crash'
            ? 'Runtime crashed after fallback end; safety release is unconfirmed and auto-restart is disabled.'
            : 'Runtime crashed during an active ride; safety release is unconfirmed and auto-restart is disabled.',
        occurredAt: this.now()
      })
      return
    }

    this.scheduleIdleRestart(exitedGenerationId, Number.isFinite(code) ? code : null)
  }

  private scheduleIdleRestart(previousGenerationId: string, exitCode: number | null): void {
    const currentNow = this.now()
    while (
      this.restartTimestamps.length > 0 &&
      currentNow - this.restartTimestamps[0] > this.restartWindowMs
    ) {
      this.restartTimestamps.shift()
    }

    if (this.restartTimestamps.length >= this.maxRestartsInWindow) {
      this.terminalCrashLock = true
      const detail = `UtilityProcess exceeded max ${this.maxRestartsInWindow} idle restarts within ${this.restartWindowMs}ms`
      this.log('error', 'lifecycle', detail)
      this.emitStatus({
        state: 'failed',
        runtimeGenerationId: previousGenerationId,
        detail
      })
      this.emitFatalCrash({
        reason: 'restart_limit_exceeded',
        exitCode,
        runtimeGenerationId: previousGenerationId,
        safe: false,
        releaseConfirmed: false,
        trainerDisconnectConfirmed: false,
        restartBlocked: true,
        message: detail,
        occurredAt: currentNow
      })
      return
    }

    const attemptIndex = this.restartTimestamps.length
    const delayMs =
      this.restartBackoffMs[Math.min(attemptIndex, this.restartBackoffMs.length - 1)] ?? 500
    this.restartTimestamps.push(currentNow)

    this.log(
      'warn',
      'lifecycle',
      `scheduling idle UtilityProcess restart #${attemptIndex + 1} in ${delayMs}ms`
    )

    this.clearRestartTimer()
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null
      if (this.stopping) return
      if (this.isActiveRideOrFallback()) {
        this.terminalCrashLock = true
        this.emitFatalCrash({
          reason: this.fallbackEnded ? 'post_fallback_crash' : 'active_ride_crash',
          exitCode,
          runtimeGenerationId: previousGenerationId,
          safe: false,
          releaseConfirmed: false,
          trainerDisconnectConfirmed: false,
          restartBlocked: true,
          message: 'Auto-restart cancelled because ride or fallback became active.',
          occurredAt: this.now()
        })
        return
      }
      void this.launchWorker('idle_crash_restart', previousGenerationId).catch((error) => {
        if (this.stopping) return
        const msg = error instanceof Error ? error.message : String(error)
        this.log('error', 'lifecycle', `idle restart failed: ${msg}`)
        this.scheduleIdleRestart(this.generationId, null)
      })
    }, delayMs)
  }

  private pipeStreamToLogger(
    stream: NodeJS.ReadableStream | null,
    streamName: 'stdout' | 'stderr',
    generationId: string
  ): void {
    if (!stream) return
    let buffer = ''
    const emitLine = (line: string) => {
      const trimmed = line.replace(/\r$/, '')
      if (!trimmed) return
      this.logger({
        stream: streamName,
        level: streamName === 'stderr' ? 'warn' : 'info',
        message: trimmed,
        timestamp: this.now(),
        generationId
      })
    }
    stream.on('data', (chunk: Buffer | string) => {
      buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) emitLine(line)
    })
    stream.on('end', () => {
      if (buffer) {
        emitLine(buffer)
        buffer = ''
      }
    })
  }

  private cleanupActiveHandles(): void {
    const port = this.port
    this.port = null
    this.child = null
    this.addonInfo = null
    try {
      port?.close?.()
    } catch {
      // Ignore already closed port errors.
    }
  }

  private clearRestartTimer(): void {
    if (this.restartTimer) {
      clearTimeout(this.restartTimer)
      this.restartTimer = null
    }
  }

  private emitStatus(status: UtilityRuntimeStatus): void {
    this.status = status
    for (const listener of this.statusListeners) {
      listener({ ...status })
    }
  }

  private emitFatalCrash(event: UtilityRuntimeFatalCrashEvent): void {
    for (const listener of this.fatalCrashListeners) {
      listener(event)
    }
  }

  private log(level: 'info' | 'warn' | 'error', stream: 'stdout' | 'stderr' | 'lifecycle', message: string): void {
    this.logger({
      stream,
      level,
      message,
      timestamp: this.now(),
      generationId: this.generationId
    })
  }
}
