import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

import {
  BEFORE_QUIT_BUDGET_MS,
  isValidWorkerPushMessage,
  parseNativeError,
  type WorkerAddonInfo,
  type WorkerErrorPayload,
  type WorkerInitParams,
  type WorkerMethod,
  type WorkerOutboundMessage,
  type WorkerPushMessage,
  type WorkerRequest,
  type WorkerResponse
} from '../shared/runtimeBridge'

export interface WorkerMessageEventLike {
  data: unknown
  ports?: WorkerMessagePortLike[]
}

export interface WorkerMessagePortLike {
  on(event: 'message', listener: (event: WorkerMessageEventLike) => void): unknown
  off?(event: 'message', listener: (event: WorkerMessageEventLike) => void): unknown
  removeListener?(event: 'message', listener: (event: WorkerMessageEventLike) => void): unknown
  on(event: 'close', listener: () => void): unknown
  off?(event: 'close', listener: () => void): unknown
  removeListener?(event: 'close', listener: () => void): unknown
  postMessage(message: unknown, transfer?: unknown[]): void
  start?(): void
  close?(): void
}

export interface WorkerParentPortLike {
  on(event: 'message', listener: (event: WorkerMessageEventLike) => void): unknown
  off?(event: 'message', listener: (event: WorkerMessageEventLike) => void): unknown
  postMessage?(message: unknown): void
}

export interface CycleKitNativeHostLike {
  ping(): string | Promise<string>
  init(optionsJson?: string | null): Promise<string> | string
  health(): Promise<string> | string
  command(method: string, paramsJson?: string | null): Promise<string> | string
  shutdown(budgetMs?: number | null): Promise<string> | string
  setPushCallback?(callback: (frameJson: string) => void): void
  clearPushCallback?(): void
  drainPushFramesJson?(): Promise<string> | string
}

export interface CycleKitNativeAddon {
  addonInfo(): WorkerAddonInfo
  CycleKitNativeHost: new () => CycleKitNativeHostLike
  contractSamplePushFramesJson?: () => string
}

export type WorkerDeviceEventPush = {
  kind: 'device_event'
  event: Record<string, unknown>
}

export type WorkerWarningPush = {
  kind: 'warning'
  code: string
  message: string
  details?: unknown
}

export type WorkerBootstrapErrorPush = {
  kind: 'bootstrap-error'
  code: string
  message: string
  addonPath: string
  addonExists: boolean
  details?: unknown
}

export type WorkerDiagnosticPushMessage =
  | WorkerDeviceEventPush
  | WorkerWarningPush
  | WorkerBootstrapErrorPush
export type WorkerAnyPushMessage = WorkerPushMessage | WorkerDiagnosticPushMessage

export type WorkerExtendedErrorPayload = WorkerErrorPayload & {
  details?: unknown
}

export type WorkerAttachPortEnvelope = {
  kind: 'attach-port'
  addonPath?: string
}

export type WorkerLogCallback = (level: 'info' | 'warn' | 'error', message: string, details?: unknown) => void

export type RuntimeWorkerOptions = {
  port: WorkerMessagePortLike
  addon?: CycleKitNativeAddon
  addonPath?: string
  allowAddonOverride?: boolean
  loadAddon?: (resolvedPath: string) => CycleKitNativeAddon
  resourcesPath?: string
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  arch?: string
  autoExitOnShutdown?: boolean
  onExit?: (code: number) => void
  onLog?: WorkerLogCallback
}

export function isValidWorkerDiagnosticPush(value: unknown): value is WorkerDiagnosticPushMessage {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const frame = value as Record<string, unknown>
  if (frame.kind === 'device_event') {
    return Boolean(frame.event && typeof frame.event === 'object' && !Array.isArray(frame.event))
  }
  if (frame.kind === 'warning') {
    return typeof frame.code === 'string' && typeof frame.message === 'string'
  }
  if (frame.kind === 'bootstrap-error') {
    return (
      typeof frame.code === 'string' &&
      typeof frame.message === 'string' &&
      typeof frame.addonPath === 'string' &&
      typeof frame.addonExists === 'boolean'
    )
  }
  return false
}

export function isValidAnyWorkerPushMessage(value: unknown): value is WorkerAnyPushMessage {
  return isValidWorkerPushMessage(value) || isValidWorkerDiagnosticPush(value)
}

export function platformAddonFilename(
  platform: string = process.platform,
  arch: string = process.arch
): string {
  if (platform === 'win32' && arch === 'x64') {
    return 'cyclekit_napi.win32-x64-msvc.node'
  }
  return `cyclekit_napi.${platform}-${arch}.node`
}

export function resolveNativeAddonPath(options?: {
  addonPath?: string
  allowAddonOverride?: boolean
  resourcesPath?: string
  env?: NodeJS.ProcessEnv
  platform?: string
  arch?: string
}): string {
  const env = options?.env ?? process.env
  const allowOverride = options?.allowAddonOverride ?? env.CYCLESTOP_PACKAGED !== '1'
  const platform = options?.platform ?? process.platform
  const arch = options?.arch ?? process.arch
  const resourcesPath = options?.resourcesPath ?? (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
  const filename = platformAddonFilename(platform, arch)

  if (!allowOverride) {
    if (!resourcesPath) {
      throw new Error(
        JSON.stringify({
          code: 'PACKAGED_RESOURCES_MISSING',
          stage: 'runtime',
          message: 'Packaged runtime cannot resolve native addon without process.resourcesPath'
        })
      )
    }
    return join(resourcesPath, 'native', filename)
  }

  const explicit = options?.addonPath?.trim()
  if (explicit) return explicit

  const envPath = env.CYCLESTOP_NATIVE_ADDON_PATH?.trim()
  if (envPath) return envPath

  const candidates: string[] = []
  if (resourcesPath) {
    candidates.push(join(resourcesPath, 'native', filename))
    candidates.push(join(resourcesPath, 'native', 'cyclekit_napi.node'))
  }
  candidates.push(join(process.cwd(), 'native', filename))
  candidates.push(join(process.cwd(), 'native', 'cyclekit_napi.node'))

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  return candidates[0] ?? filename
}

export function loadNativeAddonFromPath(resolvedPath: string): CycleKitNativeAddon {
  const requireFn = createRequire(import.meta.url)
  const loaded = requireFn(resolvedPath) as Partial<CycleKitNativeAddon> | null
  if (
    !loaded ||
    typeof loaded !== 'object' ||
    typeof loaded.addonInfo !== 'function' ||
    typeof loaded.CycleKitNativeHost !== 'function'
  ) {
    throw new Error(
      JSON.stringify({
        code: 'INVALID_NATIVE_ADDON',
        stage: 'runtime',
        message: `Native addon at ${resolvedPath} does not export addonInfo and CycleKitNativeHost`
      })
    )
  }
  return loaded as CycleKitNativeAddon
}

export function parseStructuredNativeError(error: unknown): WorkerExtendedErrorPayload {
  const base = parseNativeError(error)
  const rawMessage = error instanceof Error ? error.message : String(error)
  try {
    const parsed = JSON.parse(rawMessage) as Record<string, unknown>
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && 'details' in parsed) {
      return {
        ...base,
        details: parsed.details
      }
    }
  } catch {
    // Non-JSON native error string; preserve `parseNativeError` fallback.
  }
  let resolvedCode = base.code
  if (
    resolvedCode === 'NATIVE_ERROR' &&
    error &&
    typeof error === 'object' &&
    typeof (error as { code?: unknown }).code === 'string'
  ) {
    const rawCode = (error as { code: string }).code.trim()
    if (rawCode.length > 0) {
      resolvedCode = rawCode
    }
  }
  if (error && typeof error === 'object' && 'details' in error) {
    const details = (error as { details?: unknown }).details
    if (details !== undefined) {
      return { ...base, code: resolvedCode, details }
    }
  }
  return resolvedCode === base.code ? base : { ...base, code: resolvedCode }
}

function defaultWorkerLog(level: 'info' | 'warn' | 'error', message: string, details?: unknown): void {
  const entry = {
    source: 'runtime-worker',
    level,
    message,
    ...(details !== undefined ? { details } : {}),
    ts: Date.now()
  }
  try {
    process.stderr.write(`${JSON.stringify(entry)}\n`)
  } catch {
    // Best-effort diagnostic logging only.
  }
}

function parseJsonOrReturn<T = unknown>(raw: unknown): T {
  if (typeof raw !== 'string') return raw as T
  return JSON.parse(raw) as T
}

function extractWorkerInitParams(
  params: Record<string, unknown> | undefined
): WorkerInitParams & { utcOffsetSeconds?: number } {
  if (!params || typeof params !== 'object' || Array.isArray(params)) {
    throw new Error(
      JSON.stringify({
        code: 'INVALID_INIT_OPTIONS',
        stage: 'runtime',
        message: 'runtime.init requires an options object'
      })
    )
  }
  const initParams: WorkerInitParams & { utcOffsetSeconds?: number } = {
    configPath: typeof params.configPath === 'string' ? params.configPath : '',
    adapter: (params.adapter === 'ble' || params.adapter === 'fake' || params.adapter === 'rigsim'
      ? params.adapter
      : String(params.adapter ?? '')) as WorkerInitParams['adapter']
  }
  if (typeof params.fixtureDir === 'string') initParams.fixtureDir = params.fixtureDir
  if (typeof params.logPath === 'string') initParams.logPath = params.logPath
  if (typeof params.trainingStatePath === 'string') initParams.trainingStatePath = params.trainingStatePath
  if (typeof params.userDataDir === 'string') initParams.userDataDir = params.userDataDir
  if (typeof params.fakeFailures === 'string') initParams.fakeFailures = params.fakeFailures
  if (typeof params.fakeDelays === 'string') initParams.fakeDelays = params.fakeDelays
  if (
    initParams.adapter === 'rigsim' &&
    params.rigsimOptions &&
    typeof params.rigsimOptions === 'object' &&
    !Array.isArray(params.rigsimOptions)
  ) {
    initParams.rigsimOptions = params.rigsimOptions as WorkerInitParams['rigsimOptions']
  }
  if (typeof params.utcOffsetSeconds === 'number' && Number.isInteger(params.utcOffsetSeconds)) {
    initParams.utcOffsetSeconds = params.utcOffsetSeconds
  }
  return initParams
}

function resolveShutdownBudgetMs(params: Record<string, unknown> | undefined, timeoutMs: number | undefined): number {
  const candidate =
    typeof params?.budgetMs === 'number'
      ? params.budgetMs
      : typeof params?.timeoutMs === 'number'
        ? params.timeoutMs
        : typeof timeoutMs === 'number'
          ? timeoutMs
          : BEFORE_QUIT_BUDGET_MS.runtimeShutdown
  if (!Number.isFinite(candidate) || candidate <= 0) {
    return BEFORE_QUIT_BUDGET_MS.runtimeShutdown
  }
  return Math.min(Math.floor(candidate), BEFORE_QUIT_BUDGET_MS.runtimeShutdown)
}

function isWorkerRequest(value: unknown): value is WorkerRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const candidate = value as Record<string, unknown>
  return (
    candidate.kind === 'request' &&
    typeof candidate.id === 'string' &&
    candidate.id.length > 0 &&
    typeof candidate.method === 'string' &&
    candidate.method.length > 0
  )
}

/**
 * Controller executing inside Electron `UtilityProcess` (or an injected test harness).
 * Bridges `MessagePort` requests to `cyclekit-napi` and validates all outbound push frames.
 */
export class RuntimeWorkerController {
  private readonly port: WorkerMessagePortLike
  private readonly loadAddonFn: (resolvedPath: string) => CycleKitNativeAddon
  private readonly resourcesPath?: string
  private readonly env: NodeJS.ProcessEnv
  private readonly allowAddonOverride: boolean
  private readonly platform: NodeJS.Platform
  private readonly arch: string
  private readonly autoExitOnShutdown: boolean
  private readonly onExit: (code: number) => void
  private readonly onLog: WorkerLogCallback

  private addon: CycleKitNativeAddon | null = null
  private host: CycleKitNativeHostLike | null = null
  private addonInfoCache: WorkerAddonInfo | null = null
  private explicitAddonPath?: string
  private resolvedAddonPath: string | null = null
  private closed = false
  private activeAdapter: WorkerInitParams['adapter'] | null = null
  private readonly messageListener: (event: WorkerMessageEventLike) => void
  private readonly closeListener: () => void

  constructor(options: RuntimeWorkerOptions) {
    this.port = options.port
    this.loadAddonFn = options.loadAddon ?? loadNativeAddonFromPath
    this.resourcesPath = options.resourcesPath
    this.env = options.env ?? process.env
    this.allowAddonOverride = options.allowAddonOverride ?? this.env.CYCLESTOP_PACKAGED !== '1'
    this.platform = options.platform ?? process.platform
    this.arch = options.arch ?? process.arch
    this.autoExitOnShutdown = options.autoExitOnShutdown ?? false
    this.onExit = options.onExit ?? ((code: number) => process.exit(code))
    this.onLog = options.onLog ?? defaultWorkerLog
    this.explicitAddonPath = this.allowAddonOverride ? options.addonPath : undefined

    if (options.addon) {
      this.addon = options.addon
      this.host = new options.addon.CycleKitNativeHost()
      this.addonInfoCache = options.addon.addonInfo()
      this.attachNativePushCallback(this.host)
    }

    this.messageListener = (event: WorkerMessageEventLike) => {
      void this.handleIncomingMessage(event.data)
    }
    this.closeListener = () => {
      this.closed = true
    }

    this.port.on('message', this.messageListener)
    this.port.on('close', this.closeListener)
    this.port.start?.()
  }

  /**
   * Loads the native addon (if not pre-injected) and posts the initial `ready` push frame.
   */
  bootstrap(): WorkerAddonInfo {
    const info = this.ensureAddonLoaded(this.explicitAddonPath)
    this.emitPush({ kind: 'ready', addon: info })
    return info
  }

  getAddon(): CycleKitNativeAddon | null {
    return this.addon
  }

  getAddonInfo(): WorkerAddonInfo | null {
    return this.addonInfoCache
  }

  getResolvedAddonPath(): string | null {
    return this.resolvedAddonPath
  }

  resolveConfiguredAddonPath(): string {
    if (this.resolvedAddonPath) return this.resolvedAddonPath
    try {
      return resolveNativeAddonPath({
        addonPath: this.allowAddonOverride ? this.explicitAddonPath : undefined,
        allowAddonOverride: this.allowAddonOverride,
        resourcesPath: this.resourcesPath,
        env: this.env,
        platform: this.platform,
        arch: this.arch
      })
    } catch {
      return this.explicitAddonPath ?? ''
    }
  }

  /**
   * Validates and forwards a push frame over `MessagePort`.
   * Invalid frames are dropped and logged rather than sent across the boundary.
   */
  emitPush(frame: unknown): boolean {
    if (this.closed) return false
    if (!isValidAnyWorkerPushMessage(frame)) {
      this.onLog('warn', 'dropped invalid outbound push frame', {
        kind: frame && typeof frame === 'object' ? (frame as Record<string, unknown>).kind : typeof frame
      })
      return false
    }
    this.postOutbound(frame)
    return true
  }

  dispose(): void {
    if (this.closed) return
    this.closed = true
    this.clearNativePushCallback()
    if (this.port.off) {
      this.port.off('message', this.messageListener)
      this.port.off('close', this.closeListener)
    } else if (this.port.removeListener) {
      this.port.removeListener('message', this.messageListener)
      this.port.removeListener('close', this.closeListener)
    }
    this.port.close?.()
  }

  private attachNativePushCallback(host: CycleKitNativeHostLike): void {
    if (typeof host.setPushCallback !== 'function') return
    try {
      host.setPushCallback((frameJson: string) => {
        if (this.closed) return
        try {
          const parsed = JSON.parse(frameJson) as unknown
          this.emitPush(parsed)
        } catch (error) {
          this.onLog('warn', 'failed to parse native push frame JSON', parseStructuredNativeError(error))
        }
      })
    } catch (error) {
      this.onLog('warn', 'failed to register native push callback', parseStructuredNativeError(error))
    }
  }

  private clearNativePushCallback(): void {
    if (!this.host || typeof this.host.clearPushCallback !== 'function') return
    try {
      this.host.clearPushCallback()
    } catch {
      // Best-effort cleanup during shutdown/dispose.
    }
  }

  private ensureAddonLoaded(overridePath?: string): WorkerAddonInfo {
    if (this.addon && this.host && this.addonInfoCache) {
      return this.addonInfoCache
    }
    const resolvedPath = resolveNativeAddonPath({
      addonPath: this.allowAddonOverride ? (overridePath ?? this.explicitAddonPath) : undefined,
      allowAddonOverride: this.allowAddonOverride,
      resourcesPath: this.resourcesPath,
      env: this.env,
      platform: this.platform,
      arch: this.arch
    })
    this.resolvedAddonPath = resolvedPath
    const loaded = this.loadAddonFn(resolvedPath)
    this.addon = loaded
    this.host = new loaded.CycleKitNativeHost()
    this.addonInfoCache = loaded.addonInfo()
    this.attachNativePushCallback(this.host)
    return this.addonInfoCache
  }

  private postOutbound(message: WorkerOutboundMessage | WorkerDiagnosticPushMessage): void {
    if (this.closed) return
    try {
      this.port.postMessage(message)
    } catch (error) {
      this.onLog('error', 'failed to post message to parent port', parseStructuredNativeError(error))
    }
  }

  private async handleIncomingMessage(raw: unknown): Promise<void> {
    if (!isWorkerRequest(raw)) {
      this.onLog('warn', 'ignored malformed message on worker port')
      return
    }
    const request = raw
    try {
      const result = await this.dispatchRequest(request)
      const response: WorkerResponse = {
        kind: 'response',
        id: request.id,
        ok: true,
        result
      }
      this.postOutbound(response)

      if (request.method === 'runtime.shutdown' && this.autoExitOnShutdown) {
        setImmediate(() => {
          this.dispose()
          this.onExit(0)
        })
      }
    } catch (error) {
      const parsed = parseStructuredNativeError(error)
      const response: WorkerResponse = {
        kind: 'response',
        id: request.id,
        ok: false,
        error: parsed
      }
      this.postOutbound(response)
    }
  }

  private async dispatchRequest(request: WorkerRequest): Promise<unknown> {
    const method: WorkerMethod = request.method
    const requestedAddonPath =
      this.allowAddonOverride &&
      typeof request.params?.addonPath === 'string' &&
      request.params.addonPath.trim()
        ? request.params.addonPath.trim()
        : undefined
    this.ensureAddonLoaded(requestedAddonPath)
    const host = this.host!

    switch (method) {
      case 'runtime.init': {
        const initParams = extractWorkerInitParams(request.params)
        if (!this.allowAddonOverride) {
          const isDemoBuild =
            (import.meta as { env?: { CYCLESTOP_PACK_MODE?: string } }).env?.CYCLESTOP_PACK_MODE === 'demo'
          if (initParams.adapter === 'fake') {
            throw new Error(
              JSON.stringify({
                code: 'FAKE_ADAPTER_DISABLED',
                stage: 'runtime',
                message: 'Fake adapter is disabled in packaged runtime'
              })
            )
          }
          if (initParams.adapter === 'rigsim' && !isDemoBuild) {
            throw new Error(
              JSON.stringify({
                code: 'RIGSIM_ADAPTER_DISABLED',
                stage: 'runtime',
                message: 'RigSim adapter is disabled in packaged official runtime'
              })
            )
          }
          delete initParams.fakeFailures
          delete initParams.fakeDelays
        }
        const raw = await host.init(JSON.stringify(initParams))
        this.activeAdapter = initParams.adapter
        return parseJsonOrReturn(raw)
      }
      case 'runtime.ping': {
        const raw = await host.ping()
        return { pong: raw === 'pong', reply: raw }
      }
      case 'runtime.health': {
        const raw = await host.health()
        return parseJsonOrReturn(raw)
      }
      case 'runtime.shutdown': {
        this.clearNativePushCallback()
        const budgetMs = resolveShutdownBudgetMs(request.params, request.timeoutMs)
        const raw = await host.shutdown(budgetMs)
        const parsed = parseJsonOrReturn<Record<string, unknown>>(raw)
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error(
            JSON.stringify({
              code: 'INVALID_SHUTDOWN_FACTS',
              stage: 'runtime',
              message: 'native shutdown returned invalid settlement payload'
            })
          )
        }
        // Preserve native shutdown settlement verbatim without ever fabricating `safe: true`
        // or `trainer_disconnect_confirmed: true`.
        return parsed
      }
      default: {
        // Defense-in-depth: strictly reject rigsim.* commands when active adapter is not rigsim,
        // and strictly reject rigsim:* device IDs on physical BLE path.
        if (method.startsWith('rigsim.') && this.activeAdapter !== 'rigsim') {
          throw new Error(
            JSON.stringify({
              code: 'RIGSIM_NOT_ACTIVE',
              stage: 'device',
              message: 'rigsim commands are only available when adapter=rigsim'
            })
          )
        }
        if (
          this.activeAdapter === 'ble' &&
          typeof request.params?.device_id === 'string' &&
          request.params.device_id.startsWith('rigsim:')
        ) {
          throw new Error(
            JSON.stringify({
              code: 'RIGSIM_DEVICE_ID_FORBIDDEN_ON_BLE',
              stage: 'device',
              message: 'rigsim virtual device IDs are forbidden on physical BLE path'
            })
          )
        }
        const payloadJson = JSON.stringify(request.params ?? {})
        const raw = await host.command(method, payloadJson)
        return parseJsonOrReturn(raw)
      }
    }
  }
}

export function attachToParentPort(
  parentPort: WorkerParentPortLike,
  options?: Omit<RuntimeWorkerOptions, 'port'>
): { dispose(): void; getController(): RuntimeWorkerController | null } {
  let controller: RuntimeWorkerController | null = null
  const onLog = options?.onLog ?? defaultWorkerLog
  const onExit = options?.onExit ?? ((code: number) => process.exit(code))

  const onParentMessage = (event: WorkerMessageEventLike) => {
    const port = event.ports?.[0]
    if (!port) {
      onLog('warn', 'parentPort message received without transferred MessagePort')
      return
    }
    const envelope = event.data as Partial<WorkerAttachPortEnvelope> | null | undefined
    const addonPath = typeof envelope?.addonPath === 'string' ? envelope.addonPath : options?.addonPath

    controller?.dispose()
    controller = new RuntimeWorkerController({
      ...options,
      port,
      addonPath,
      autoExitOnShutdown: options?.autoExitOnShutdown ?? true,
      onExit,
      onLog
    })
    try {
      controller.bootstrap()
    } catch (error) {
      const parsed = parseStructuredNativeError(error)
      const resolvedAddonPath = controller.getResolvedAddonPath() ?? controller.resolveConfiguredAddonPath()
      let addonExists = false
      if (resolvedAddonPath) {
        try {
          addonExists = existsSync(resolvedAddonPath)
        } catch {
          addonExists = false
        }
      }
      onLog('error', 'failed to bootstrap native addon in runtime worker', {
        ...parsed,
        addonPath: resolvedAddonPath,
        addonExists
      })
      const failedController = controller
      failedController.emitPush({
        kind: 'bootstrap-error',
        code: parsed.code,
        message: parsed.message,
        addonPath: resolvedAddonPath,
        addonExists,
        ...(parsed.details !== undefined ? { details: parsed.details } : {})
      })
      setImmediate(() => {
        failedController.dispose()
        onExit(1)
      })
    }
  }

  parentPort.on('message', onParentMessage)

  return {
    getController: () => controller,
    dispose: () => {
      parentPort.off?.('message', onParentMessage)
      controller?.dispose()
      controller = null
    }
  }
}

function installProcessGuards(
  getController: () => RuntimeWorkerController | null,
  onLog: WorkerLogCallback = defaultWorkerLog
): void {
  process.on('unhandledRejection', (reason) => {
    const parsed = parseStructuredNativeError(reason)
    onLog('error', 'unhandledRejection in runtime worker', parsed)
    getController()?.emitPush({
      kind: 'warning',
      code: 'WORKER_UNHANDLED_REJECTION',
      message: parsed.message,
      details: parsed
    })
  })

  process.on('uncaughtException', (error) => {
    const parsed = parseStructuredNativeError(error)
    onLog('error', 'uncaughtException in runtime worker', parsed)
    getController()?.emitPush({
      kind: 'warning',
      code: 'WORKER_UNCAUGHT_EXCEPTION',
      message: parsed.message,
      details: parsed
    })
    process.exit(1)
  })
}

const electronParentPort = (process as NodeJS.Process & { parentPort?: WorkerParentPortLike }).parentPort
if (electronParentPort) {
  const attached = attachToParentPort(electronParentPort, {
    autoExitOnShutdown: true
  })
  installProcessGuards(() => attached.getController())
}
