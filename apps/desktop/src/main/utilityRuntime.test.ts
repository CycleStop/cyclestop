import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { copyFileSync, existsSync, readFileSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import {
  BEFORE_QUIT_BUDGET_MS,
  isValidWorkerPushMessage,
  type CommandSettledPush,
  type TelemetryDelta,
  type WorkerAddonInfo,
  type WorkerPushMessage
} from '../shared/runtimeBridge'
import type { RuntimeSnapshot } from '../shared/contracts'
import {
  attachToParentPort,
  loadNativeAddonFromPath,
  platformAddonFilename,
  resolveNativeAddonPath,
  RuntimeWorkerController,
  type CycleKitNativeAddon,
  type CycleKitNativeHostLike,
  type WorkerDeviceEventPush,
  type WorkerMessageEventLike,
  type WorkerMessagePortLike,
  type WorkerParentPortLike,
  type WorkerWarningPush
} from './runtimeWorker'
import {
  buildSanitizedWorkerEnv,
  parseValidBleMaxErgWatts,
  UtilityRuntimeBootstrapError,
  UtilityRuntimeSupervisor,
  type MessageChannelLike,
  type RuntimeGenerationChangeEvent,
  type UtilityProcessForkOptions,
  type UtilityProcessLike,
  type UtilityProcessSpawner,
  type UtilityRuntimeFatalCrashEvent,
  type UtilityRuntimeLogEntry
} from './utilityRuntimeSupervisor'
import { UtilityRuntimeClient, UtilityRuntimeError } from './utilityRuntimeClient'

class InMemoryMessagePort extends EventEmitter implements WorkerMessagePortLike {
  peer: InMemoryMessagePort | null = null
  private started = false
  private closed = false
  private readonly queue: WorkerMessageEventLike[] = []

  postMessage(message: unknown, transfer?: unknown[]): void {
    if (this.closed || !this.peer || this.peer.closed) return
    const payload = structuredClone(message)
    const event: WorkerMessageEventLike = {
      data: payload,
      ports: transfer as WorkerMessagePortLike[] | undefined
    }
    const target = this.peer
    queueMicrotask(() => {
      if (target.closed) return
      if (target.started) {
        target.emit('message', event)
      } else {
        target.queue.push(event)
      }
    })
  }

  start(): void {
    if (this.started || this.closed) return
    this.started = true
    while (this.queue.length > 0 && !this.closed) {
      const next = this.queue.shift()!
      this.emit('message', next)
    }
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    const peer = this.peer
    this.peer = null
    this.queue.length = 0
    if (peer && !peer.closed) {
      peer.peer = null
      queueMicrotask(() => peer.emit('close'))
    }
  }
}

function createInMemoryChannel(): MessageChannelLike {
  const port1 = new InMemoryMessagePort()
  const port2 = new InMemoryMessagePort()
  port1.peer = port2
  port2.peer = port1
  return { port1, port2 }
}

class FakeUtilityProcess extends EventEmitter implements UtilityProcessLike {
  pid: number | undefined = 4242
  readonly stdout = new PassThrough()
  readonly stderr = new PassThrough()
  readonly parentPort: WorkerParentPortLike
  killed = false
  exited = false
  exitOnKill = true

  constructor(private readonly onKillHook?: () => void) {
    super()
    const parentEmitter = new EventEmitter()
    this.parentPort = {
      on: (event, listener) => parentEmitter.on(event, listener),
      off: (event, listener) => parentEmitter.off(event, listener)
    }
    this._parentEmitter = parentEmitter
  }

  private readonly _parentEmitter: EventEmitter

  postMessage(message: unknown, transfer?: unknown[]): void {
    queueMicrotask(() => {
      this._parentEmitter.emit('message', {
        data: message,
        ports: transfer as WorkerMessagePortLike[] | undefined
      })
    })
  }

  kill(): boolean {
    this.killed = true
    this.onKillHook?.()
    if (this.exitOnKill && !this.exited) {
      this.simulateExit(143)
    }
    return true
  }

  simulateExit(code: number): void {
    if (this.exited) return
    this.exited = true
    this.pid = undefined
    this.stdout.end()
    this.stderr.end()
    this.emit('exit', code)
  }
}

const DEFAULT_MOCK_ADDON_INFO: WorkerAddonInfo = {
  runtimeVersion: '1.0.0',
  apiSchemaVersion: 1,
  configSchemaVersion: 2,
  platform: process.platform,
  arch: process.arch,
  antPlusSupported: false
}

function createMockAddon(
  overrides?: Partial<CycleKitNativeHostLike>,
  info: WorkerAddonInfo = DEFAULT_MOCK_ADDON_INFO
): CycleKitNativeAddon {
  return {
    addonInfo: () => ({ ...info }),
    CycleKitNativeHost: class MockNativeHost implements CycleKitNativeHostLike {
      ping(): string {
        return overrides?.ping ? (overrides.ping() as string) : 'pong'
      }
      init(optionsJson?: string | null): Promise<string> | string {
        if (overrides?.init) return overrides.init(optionsJson)
        return Promise.resolve(
          JSON.stringify({
            ready: true,
            runtime_api_schema_version: 1,
            runtime_version: '1.0.0',
            config_schema_version: 2,
            config_hash: 'sha256:mock',
            start_timeout_seconds: 3600,
            dashboard_enabled: false,
            end_operation_timeout_seconds: 5,
            response_timeout_seconds: 1,
            ramp_update_interval_seconds: 1,
            device_scan_window_seconds: 15,
            enabled_safety_policies: [
              'disable_automatic_control_retry',
              'block_new_control_when_uncertain'
            ]
          })
        )
      }
      health(): Promise<string> | string {
        if (overrides?.health) return overrides.health()
        return this.init()
      }
      command(method: string, paramsJson?: string | null): Promise<string> | string {
        if (overrides?.command) return overrides.command(method, paramsJson)
        return Promise.resolve(JSON.stringify({ ok: true, method, params: JSON.parse(paramsJson ?? '{}') }))
      }
      shutdown(budgetMs?: number | null): Promise<string> | string {
        if (overrides?.shutdown) return overrides.shutdown(budgetMs)
        return Promise.resolve(
          JSON.stringify({
            safe: false,
            budget_ms: budgetMs ?? BEFORE_QUIT_BUDGET_MS.runtimeShutdown,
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
          })
        )
      }
    }
  }
}

type HarnessSpawnRecord = {
  modulePath: string
  args: string[]
  options: UtilityProcessForkOptions
  child: FakeUtilityProcess
  getController: () => RuntimeWorkerController | null
}

function createFakeSpawner(options?: {
  addonFactory?: (spawnIndex: number) => CycleKitNativeAddon
  autoExitOnShutdown?: boolean
  exitOnKill?: boolean
}): {
  spawner: UtilityProcessSpawner
  spawns: HarnessSpawnRecord[]
} {
  const spawns: HarnessSpawnRecord[] = []
  const spawner: UtilityProcessSpawner = {
    fork(modulePath, args, forkOptions) {
      const spawnIndex = spawns.length
      const child = new FakeUtilityProcess()
      child.exitOnKill = options?.exitOnKill ?? true
      const addon = options?.addonFactory ? options.addonFactory(spawnIndex) : createMockAddon()
      const attached = attachToParentPort(child.parentPort, {
        addon,
        autoExitOnShutdown: options?.autoExitOnShutdown ?? true,
        onExit: (code) => child.simulateExit(code),
        onLog: () => {}
      })
      child.once('exit', () => attached.dispose())
      spawns.push({
        modulePath,
        args,
        options: forkOptions,
        child,
        getController: attached.getController
      })
      return child
    },
    createMessageChannel: createInMemoryChannel
  }
  return { spawner, spawns }
}

const REPO_ROOT = resolve(import.meta.dirname, '../../../..')
const NATIVE_MANIFEST_PATH = join(REPO_ROOT, 'native/Cargo.toml')
const ISOLATED_CARGO_TARGET_DIR = join(tmpdir(), 'cyclekit-target-electron-bridge')

function buildCargoEnv(targetDir: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, CARGO_TARGET_DIR: targetDir }
  const cargoBin = join(homedir(), '.cargo', 'bin')
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH'
  const currentPath = env[pathKey]
  env[pathKey] = currentPath ? `${cargoBin}${delimiter}${currentPath}` : cargoBin
  return env
}

function isProductionDistNativeManifest(manifestPath: string): boolean {
  if (!existsSync(manifestPath)) return false
  try {
    const parsed = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      fakeAdapterEnabled?: boolean
      fake_adapter_enabled?: boolean
    }
    return parsed.fakeAdapterEnabled === false || parsed.fake_adapter_enabled === false
  } catch {
    return false
  }
}

function addonSupportsFakeAdapter(addonPath: string): boolean {
  try {
    const loaded = loadNativeAddonFromPath(addonPath)
    return typeof loaded.contractSamplePushFramesJson === 'function'
  } catch {
    return false
  }
}

let cachedCargoDebugAddonPath: string | null = null

function resolveBuiltNativeAddonBinary(options?: { requireFakeAdapter?: boolean }): string {
  const requireFake = options?.requireFakeAdapter ?? true
  const envPath = process.env.CYCLESTOP_NATIVE_ADDON_PATH?.trim()
  if (envPath && existsSync(envPath)) return envPath

  const ciBuiltAddonPath = join(REPO_ROOT, 'dist', 'native', platformAddonFilename())
  const ciManifestPath = join(REPO_ROOT, 'dist', 'native', 'package-manifest.json')
  if (
    existsSync(ciBuiltAddonPath) &&
    (!requireFake || (!isProductionDistNativeManifest(ciManifestPath) && addonSupportsFakeAdapter(ciBuiltAddonPath)))
  ) {
    return ciBuiltAddonPath
  }

  if (cachedCargoDebugAddonPath && existsSync(cachedCargoDebugAddonPath)) {
    return cachedCargoDebugAddonPath
  }

  const libName =
    process.platform === 'darwin'
      ? 'libcyclekit_napi.dylib'
      : process.platform === 'win32'
        ? 'cyclekit_napi.dll'
        : 'libcyclekit_napi.so'

  const buildTargetDir = process.env.CARGO_TARGET_DIR?.trim() || ISOLATED_CARGO_TARGET_DIR
  const builtLibPath = join(buildTargetDir, 'debug', libName)
  // Always invoke cargo build with default features (fake-adapter enabled) rather than blindly
  // reusing an existing debug dylib that may have been compiled with `--no-default-features` or
  // from stale Rust sources. Cargo's incremental check is ~0.2s when already up to date.
  execFileSync(
    'cargo',
    ['build', '--manifest-path', NATIVE_MANIFEST_PATH, '-p', 'cyclekit-napi', '--locked'],
    {
      cwd: REPO_ROOT,
      env: buildCargoEnv(buildTargetDir),
      stdio: 'pipe'
    }
  )

  cachedCargoDebugAddonPath = builtLibPath
  return builtLibPath
}

describe('buildSanitizedWorkerEnv & UtilityRuntimeSupervisor isolation', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('strips secret keys and unknown variables while retaining safe OS and CYCLESTOP runtime flags', () => {
    const dirtyEnv: NodeJS.ProcessEnv = {
      PATH: '/usr/bin:/bin',
      HOME: '/Users/tester',
      USERPROFILE: 'C:\\Users\\tester',
      APPDATA: 'C:\\Users\\tester\\AppData\\Roaming',
      LOCALAPPDATA: 'C:\\Users\\tester\\AppData\\Local',
      TMPDIR: '/tmp',
      TEMP: '/tmp',
      TMP: '/tmp',
      LANG: 'en_US.UTF-8',
      LC_ALL: 'en_US.UTF-8',
      TZ: 'UTC',
      SYSTEMROOT: 'C:\\Windows',
      WINDIR: 'C:\\Windows',
      CYCLESTOP_ADAPTER: 'fake',
      CYCLESTOP_RUNTIME_CONFIG: '/app/config/cyclekit-runtime.json',
      CYCLESTOP_RUNTIME_LOG: '/tmp/runtime.jsonl',
      CYCLESTOP_FAKE_FAILURES: 'none',
      CYCLESTOP_FAKE_DELAYS: '0',
      // Secrets and arbitrary keys that MUST be stripped:
      OPENAI_API_KEY: 'sk-openai-secret',
      ANTHROPIC_API_KEY: 'sk-ant-secret',
      DEEPSEEK_API_KEY: 'sk-ds-secret',
      DASHSCOPE_API_KEY: 'sk-dash-secret',
      CLOUDBASE_APIKEY: 'cb-secret',
      AWS_ACCESS_KEY_ID: 'AKIAEXAMPLE',
      AWS_SECRET_ACCESS_KEY: 'aws-secret',
      GITHUB_TOKEN: 'ghp_secret_token',
      AUTH_TOKEN: 'bearer-secret',
      COOKIE: 'sid=supersecret',
      SESSION_SECRET: 'session-secret',
      CYCLESTOP_API_TOKEN: 'secret-cyclestop-token',
      ARBITRARY_UNKNOWN_KEY: 'should-not-leak'
    }

    const sanitized = buildSanitizedWorkerEnv(dirtyEnv, {
      CYCLESTOP_NATIVE_ADDON_PATH: '/opt/native/cyclekit_napi.node',
      OPENAI_API_KEY: 'injected-secret-must-still-be-stripped',
      CUSTOM_LEAK: 'nope'
    })

    // Whitelisted OS & safe runtime vars preserved
    expect(sanitized.PATH).toBe('/usr/bin:/bin')
    expect(sanitized.HOME).toBe('/Users/tester')
    expect(sanitized.USERPROFILE).toBe('C:\\Users\\tester')
    expect(sanitized.APPDATA).toBe('C:\\Users\\tester\\AppData\\Roaming')
    expect(sanitized.LOCALAPPDATA).toBe('C:\\Users\\tester\\AppData\\Local')
    expect(sanitized.TMPDIR).toBe('/tmp')
    expect(sanitized.TEMP).toBe('/tmp')
    expect(sanitized.TMP).toBe('/tmp')
    expect(sanitized.LANG).toBe('en_US.UTF-8')
    expect(sanitized.LC_ALL).toBe('en_US.UTF-8')
    expect(sanitized.TZ).toBe('UTC')
    expect(sanitized.SYSTEMROOT).toBe('C:\\Windows')
    expect(sanitized.WINDIR).toBe('C:\\Windows')
    expect(sanitized.CYCLESTOP_ADAPTER).toBe('fake')
    expect(sanitized.CYCLESTOP_RUNTIME_CONFIG).toBe('/app/config/cyclekit-runtime.json')
    expect(sanitized.CYCLESTOP_RUNTIME_LOG).toBe('/tmp/runtime.jsonl')
    expect(sanitized.CYCLESTOP_FAKE_FAILURES).toBe('none')
    expect(sanitized.CYCLESTOP_FAKE_DELAYS).toBe('0')
    expect(sanitized.CYCLESTOP_NATIVE_ADDON_PATH).toBe('/opt/native/cyclekit_napi.node')

    // All secrets and unknown keys stripped
    for (const forbidden of [
      'OPENAI_API_KEY',
      'ANTHROPIC_API_KEY',
      'DEEPSEEK_API_KEY',
      'DASHSCOPE_API_KEY',
      'CLOUDBASE_APIKEY',
      'AWS_ACCESS_KEY_ID',
      'AWS_SECRET_ACCESS_KEY',
      'GITHUB_TOKEN',
      'AUTH_TOKEN',
      'COOKIE',
      'SESSION_SECRET',
      'CYCLESTOP_API_TOKEN',
      'ARBITRARY_UNKNOWN_KEY',
      'CUSTOM_LEAK'
    ]) {
      expect(sanitized).not.toHaveProperty(forbidden)
    }
  })

  it('forks with sanitized env, pipe stdio, serviceName, and redirects stdout/stderr to structured logger', async () => {
    const logs: UtilityRuntimeLogEntry[] = []
    const { spawner, spawns } = createFakeSpawner()
    const supervisor = new UtilityRuntimeSupervisor({
      workerPath: '/app/out/main/runtimeWorker.js',
      sourceEnv: {
        PATH: '/usr/bin',
        HOME: '/Users/rider',
        OPENAI_API_KEY: 'sk-should-be-stripped',
        GITHUB_TOKEN: 'ghp_should_be_stripped',
        CYCLESTOP_ADAPTER: 'fake'
      },
      spawner,
      logger: (entry) => logs.push(entry)
    })

    const session = await supervisor.start()
    expect(spawns).toHaveLength(1)
    expect(spawns[0].options.stdio).toBe('pipe')
    expect(spawns[0].options.serviceName).toBe('CycleStop Runtime')
    expect(spawns[0].options.env).toEqual({
      PATH: '/usr/bin',
      HOME: '/Users/rider',
      CYCLESTOP_ADAPTER: 'fake'
    })

    spawns[0].child.stdout.write('worker stdout line\n')
    spawns[0].child.stderr.write('worker stderr line\n')

    expect(logs.some((e) => e.stream === 'stdout' && e.message === 'worker stdout line' && e.generationId === session.generationId)).toBe(true)
    expect(logs.some((e) => e.stream === 'stderr' && e.message === 'worker stderr line' && e.generationId === session.generationId)).toBe(true)

    await supervisor.stop()
  })

  it('resolves the target ABI of the native desktop addon', () => {
    expect(platformAddonFilename('linux', 'x64')).toBe('cyclekit_napi.linux-x64-gnu.node')
    expect(platformAddonFilename('win32', 'x64')).toBe('cyclekit_napi.win32-x64-msvc.node')
    expect(platformAddonFilename('win32', 'arm64')).toBe('cyclekit_napi.win32-arm64-msvc.node')
    expect(platformAddonFilename('darwin', 'arm64')).toBe('cyclekit_napi.darwin-arm64.node')
  })

  it('P0-7: locks packaged worker env, ignores addon path overrides, and rejects fake adapter in packaged mode', async () => {
    const sanitized = buildSanitizedWorkerEnv(
      {
        PATH: '/usr/bin',
        HOME: '/Users/rider',
        CYCLESTOP_ADAPTER: 'fake',
        CYCLESTOP_FAKE_FAILURES: 'write_timeout',
        CYCLESTOP_FAKE_DELAYS: '200',
        CYCLESTOP_NATIVE_ADDON_PATH: '/tmp/injected.node',
        OPENAI_API_KEY: 'sk-secret'
      },
      {
        CYCLESTOP_NATIVE_ADDON_PATH: '/tmp/extra-injected.node',
        CYCLESTOP_ADAPTER: 'fake'
      },
      { isPackaged: true }
    )
    expect(sanitized.CYCLESTOP_PACKAGED).toBe('1')
    expect(sanitized.PATH).toBe('/usr/bin')
    expect(sanitized).not.toHaveProperty('CYCLESTOP_NATIVE_ADDON_PATH')
    expect(sanitized).not.toHaveProperty('CYCLESTOP_ADAPTER')
    expect(sanitized).not.toHaveProperty('CYCLESTOP_FAKE_FAILURES')
    expect(sanitized).not.toHaveProperty('CYCLESTOP_FAKE_DELAYS')
    expect(sanitized).not.toHaveProperty('OPENAI_API_KEY')

    // resolveNativeAddonPath ignores explicit & env overrides when allowAddonOverride is false
    const lockedPath = resolveNativeAddonPath({
      addonPath: '/tmp/evil.node',
      allowAddonOverride: false,
      env: { CYCLESTOP_NATIVE_ADDON_PATH: '/tmp/evil-env.node', CYCLESTOP_PACKAGED: '1' },
      resourcesPath: '/Applications/CycleStop.app/Contents/Resources',
      platform: 'darwin',
      arch: 'arm64'
    })
    expect(lockedPath).toBe(
      join('/Applications/CycleStop.app/Contents/Resources', 'native', 'cyclekit_napi.darwin-arm64.node')
    )

    // RuntimeWorkerController rejects adapter='fake' and ignores request.params.addonPath in packaged mode
    const loadedPaths: string[] = []
    const channel = createInMemoryChannel()
    const worker = new RuntimeWorkerController({
      port: channel.port2,
      allowAddonOverride: false,
      resourcesPath: '/Applications/CycleStop.app/Contents/Resources',
      platform: 'darwin',
      arch: 'arm64',
      loadAddon: (resolvedPath) => {
        loadedPaths.push(resolvedPath)
        return createMockAddon()
      },
      onLog: () => {}
    })
    const client = new UtilityRuntimeClient({ port: channel.port1 })
    worker.bootstrap()

    await expect(
      client.command('runtime.init', {
        configPath: '/app/config/cyclekit-runtime.json',
        adapter: 'fake',
        addonPath: '/tmp/evil-rpc.node'
      })
    ).rejects.toMatchObject({
      name: 'UtilityRuntimeError',
      code: 'FAKE_ADAPTER_DISABLED',
      stage: 'runtime'
    })
    expect(loadedPaths).toEqual([
      join('/Applications/CycleStop.app/Contents/Resources', 'native', 'cyclekit_napi.darwin-arm64.node')
    ])

    client.retire()
    worker.dispose()
  })

  it('P0-2: UtilityRuntimeClient.scan() uses scan-window timeout >= 15s instead of 5s default RPC timeout', async () => {
    const channel = createInMemoryChannel()
    const seenTimeouts: number[] = []
    const port1 = channel.port1
    const origPost = port1.postMessage.bind(port1)
    port1.postMessage = (msg, transfer) => {
      const req = msg as { kind?: string; method?: string; timeoutMs?: number }
      if (req?.kind === 'request' && req.method === 'devices.scan' && typeof req.timeoutMs === 'number') {
        seenTimeouts.push(req.timeoutMs)
      }
      origPost(msg, transfer)
    }

    const worker = new RuntimeWorkerController({
      port: channel.port2,
      addon: createMockAddon({
        command(method) {
          if (method === 'runtime.snapshot') {
            return Promise.resolve(JSON.stringify({ runtime: { ready: true, sequence: 1 }, activity: null, devices: { scan: { generation: 1 } } }))
          }
          return Promise.resolve(JSON.stringify({ devices: [] }))
        }
      }),
      onLog: () => {}
    })
    const client = new UtilityRuntimeClient({ port: port1, requestTimeoutMs: 5_000 })
    worker.bootstrap()

    await client.scan()
    expect(seenTimeouts).toEqual([20_000])

    client.retire()
    worker.dispose()
  })

  it('AUD-03 / R2-01: enforces strict integer-only fail-closed CYCLEKIT_BLE_MAX_ERG_WATTS in dev and packaged modes while stripping secrets', async () => {
    expect(parseValidBleMaxErgWatts('250')).toBe('250')
    expect(parseValidBleMaxErgWatts(' 400 ')).toBe('400')
    expect(parseValidBleMaxErgWatts('0250')).toBe('250')
    expect(parseValidBleMaxErgWatts('1')).toBe('1')
    expect(parseValidBleMaxErgWatts('2000')).toBe('2000')
    for (const invalid of ['', ' ', '0', '-5', '2001', '99999', '250.0', '250.5', '+250', 'abc', '250W', '1e3', 'NaN', 'Infinity']) {
      expect(parseValidBleMaxErgWatts(invalid)).toBeNull()
    }

    for (const isPackaged of [false, true]) {
      const sanitized = buildSanitizedWorkerEnv(
        {
          PATH: '/usr/bin',
          CYCLEKIT_BLE_MAX_ERG_WATTS: ' 250 ',
          OPENAI_API_KEY: 'sk-x',
          CYCLESTOP_ADAPTER: 'fake'
        },
        undefined,
        { isPackaged }
      )
      expect(sanitized.CYCLEKIT_BLE_MAX_ERG_WATTS).toBe('250')
      expect(sanitized).not.toHaveProperty('OPENAI_API_KEY')
      if (isPackaged) {
        expect(sanitized.CYCLESTOP_PACKAGED).toBe('1')
        expect(sanitized).not.toHaveProperty('CYCLESTOP_ADAPTER')
      }

      // Unset or blank/whitespace MUST omit cleanly (falling back to Native 2000W default)
      for (const blank of [undefined, '', '   ']) {
        const omitted = buildSanitizedWorkerEnv(
          { PATH: '/usr/bin', CYCLEKIT_BLE_MAX_ERG_WATTS: blank, OPENAI_API_KEY: 'sk-x' },
          undefined,
          { isPackaged }
        )
        expect(omitted).not.toHaveProperty('CYCLEKIT_BLE_MAX_ERG_WATTS')
        expect(omitted).not.toHaveProperty('OPENAI_API_KEY')
      }

      // R2-01 fail-closed: ANY explicitly set invalid value (including floats like "250.0"/"250.5")
      // MUST THROW INVALID_SAFETY_LIMIT instead of silently dropping and widening to 2000W!
      for (const bad of ['250.0', '250.5', 'abc', '-5', '0', '2001', '99999', '250W']) {
        expect(() =>
          buildSanitizedWorkerEnv(
            { CYCLEKIT_BLE_MAX_ERG_WATTS: bad, OPENAI_API_KEY: 'sk-x' },
            undefined,
            { isPackaged }
          )
        ).toThrow(/INVALID_SAFETY_LIMIT/)
      }
    }

    // UtilityRuntimeSupervisor.start() MUST fail closed before spawning worker on invalid cap (e.g. "250.0")
    for (const isPackaged of [false, true]) {
      const { spawner, spawns } = createFakeSpawner()
      const supervisor = new UtilityRuntimeSupervisor({
        workerPath: '/app/out/main/runtimeWorker.js',
        isPackaged,
        sourceEnv: {
          PATH: process.env.PATH,
          CYCLEKIT_BLE_MAX_ERG_WATTS: '250.0'
        },
        spawner,
        logger: () => {}
      })
      await expect(supervisor.start()).rejects.toThrow(/INVALID_SAFETY_LIMIT/)
      expect(spawns).toHaveLength(0)
      expect(supervisor.getStatus().state).toBe('failed')
    }

    // Real supervisor -> real spawned child Node process verifies integer cap reaches worker process.env cleanly
    for (const isPackaged of [false, true]) {
      const { spawner, spawns } = createFakeSpawner()
      const supervisor = new UtilityRuntimeSupervisor({
        workerPath: '/app/out/main/runtimeWorker.js',
        isPackaged,
        sourceEnv: {
          PATH: process.env.PATH,
          CYCLEKIT_BLE_MAX_ERG_WATTS: '250',
          OPENAI_API_KEY: 'sk-secret-must-strip'
        },
        spawner,
        logger: () => {}
      })
      await supervisor.start()
      const workerEnv = spawns[0].options.env
      expect(workerEnv.CYCLEKIT_BLE_MAX_ERG_WATTS).toBe('250')
      expect(workerEnv).not.toHaveProperty('OPENAI_API_KEY')

      // Spawn a real Node child with the exact sanitized supervisor env and assert process.env visibility
      const observed = execFileSync(
        process.execPath,
        ['-e', 'process.stdout.write(JSON.stringify({ cap: process.env.CYCLEKIT_BLE_MAX_ERG_WATTS ?? null, secret: process.env.OPENAI_API_KEY ?? null }))'],
        { env: workerEnv, encoding: 'utf8' }
      )
      expect(JSON.parse(observed)).toEqual({ cap: '250', secret: null })
      await supervisor.stop()
    }
  })

  it('supports immediate streaming devices.scan response followed by live state_snapshot pushes', async () => {
    const channel = createInMemoryChannel()
    const worker = new RuntimeWorkerController({
      port: channel.port2,
      addon: createMockAddon({
        command(method) {
          if (method === 'devices.scan') {
            return Promise.resolve(JSON.stringify({ status: 'scanning', generation: 1 }))
          }
          if (method === 'runtime.snapshot') {
            return Promise.resolve(JSON.stringify({
              runtime: { ready: true, sequence: 1 },
              activity: null,
              devices: { scan: { generation: 1, status: 'scanning', devices: [] } }
            }))
          }
          return Promise.resolve(JSON.stringify({ ok: true }))
        }
      }),
      onLog: () => {}
    })
    const client = new UtilityRuntimeClient({ port: channel.port1 })
    worker.bootstrap()

    const pushed: RuntimeSnapshot[] = []
    client.onStateSnapshot((snap) => pushed.push(snap))

    const initial = await client.scan()
    expect((initial.devices as { scan: { status: string; devices: unknown[] } }).scan).toMatchObject({
      status: 'scanning',
      devices: []
    })

    // Simulate streaming DeviceDiscovered push frame arriving 15ms later
    expect(worker.emitPush({
      kind: 'state_snapshot',
      snapshot: {
        runtime: { ready: true, sequence: 2 },
        activity: null,
        devices: { scan: { generation: 1, status: 'scanning', devices: [{ id: 'ftms-1', kind: 'trainer', label: 'KICKR' }] } }
      }
    })).toBe(true)

    await vi.waitFor(() => {
      expect(pushed.some((s) => ((s.devices as { scan?: { devices?: unknown[] } })?.scan?.devices?.length ?? 0) === 1)).toBe(true)
    })
    expect((client.currentSnapshot()?.devices as { scan: { devices: Array<{ id: string }> } }).scan.devices[0].id).toBe('ftms-1')

    client.retire()
    worker.dispose()
  })

  it('Item 211 P0-2: runtimeWorker emits bootstrap-error immediately on ERR_DLOPEN_FAILED and supervisor rejects without 10s timeout', async () => {
    const existingAddonPath = join(tmpdir(), `cyclekit_napi_present_${randomUUID()}.node`)
    const missingAddonPath = join(tmpdir(), `cyclekit_napi_missing_${randomUUID()}.node`)
    const { writeFileSync } = await import('node:fs')
    writeFileSync(existingAddonPath, 'fake-binary')

    try {
      for (const scenario of [
        {
          label: 'existing addon missing VCRUNTIME140.dll',
          addonPath: existingAddonPath,
          expectedExists: true,
          code: 'ERR_DLOPEN_FAILED',
          message: 'The specified module could not be found.'
        },
        {
          label: 'missing addon quarantined by AV',
          addonPath: missingAddonPath,
          expectedExists: false,
          code: 'MODULE_NOT_FOUND',
          message: `Cannot find module '${missingAddonPath}'`
        }
      ]) {
        const logs: UtilityRuntimeLogEntry[] = []
        const workerExitCodes: number[] = []
        const spawner: UtilityProcessSpawner = {
          fork() {
            const child = new FakeUtilityProcess()
            attachToParentPort(child.parentPort, {
              addonPath: scenario.addonPath,
              loadAddon: () => {
                const err = Object.assign(new Error(scenario.message), { code: scenario.code })
                throw err
              },
              onExit: (code) => {
                workerExitCodes.push(code)
                child.simulateExit(code)
              },
              onLog: () => {}
            })
            return child
          },
          createMessageChannel: createInMemoryChannel
        }

        const supervisor = new UtilityRuntimeSupervisor({
          workerPath: '/app/out/main/runtimeWorker.js',
          addonPath: scenario.addonPath,
          startupTimeoutMs: 10_000,
          spawner,
          logger: (entry) => logs.push(entry)
        })

        const startedAt = Date.now()
        let thrown: unknown = null
        try {
          await supervisor.start()
        } catch (error) {
          thrown = error
        }
        const elapsedMs = Date.now() - startedAt

        // Must fail immediately (well under 10s startup timeout!)
        expect(elapsedMs, scenario.label).toBeLessThan(2_000)
        expect(thrown, scenario.label).toBeInstanceOf(UtilityRuntimeBootstrapError)
        const bootErr = thrown as UtilityRuntimeBootstrapError
        expect(bootErr.code).toBe(scenario.code)
        expect(bootErr.addonPath).toBe(scenario.addonPath)
        expect(bootErr.addonExists).toBe(scenario.expectedExists)
        expect(bootErr.message).toContain(scenario.code)
        expect(bootErr.message).toContain(scenario.message)
        expect(bootErr.message).not.toContain('readiness timeout')
        if (!scenario.expectedExists) {
          expect(bootErr.message).toContain('addon missing')
        }

        // Supervisor status reflects real error code & detail
        const status = supervisor.getStatus()
        expect(status.state).toBe('failed')
        expect(status.code).toBe(scenario.code)
        expect(status.detail).toContain(scenario.code)
        expect(status.detail).not.toContain('readiness timeout')

        // Structured lifecycle log written (feeds desktop.jsonl)
        expect(
          logs.some(
            (entry) =>
              entry.stream === 'lifecycle' &&
              entry.level === 'error' &&
              entry.message.includes('bootstrap-error') &&
              entry.message.includes(`code=${scenario.code}`) &&
              entry.message.includes(`addonExists=${String(scenario.expectedExists)}`)
          )
        ).toBe(true)

        // Worker also triggers non-zero immediate exit
        await vi.waitFor(() => {
          expect(workerExitCodes).toEqual([1])
        })
      }
    } finally {
      rmSync(existingAddonPath, { force: true })
    }
  })
})

describe('UtilityRuntimeClient structured errors & push frames', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('propagates structured native errors (code, stage, message, details, settlement) and handles timeouts', async () => {
    const channel = createInMemoryChannel()
    const addon = createMockAddon({
      command(method) {
        if (method === 'activity.intensity') {
          return Promise.reject(
            new Error(
              JSON.stringify({
                code: 'CONTROL_UNCERTAIN',
                stage: 'device',
                message: 'trainer control state is uncertain',
                details: { opcode: '0x05' },
                settlement: {
                  request_id: 'req-42',
                  outcome: 'rejected',
                  error_code: 'CONTROL_UNCERTAIN',
                  detail: 'ambiguous indication'
                }
              })
            )
          )
        }
        if (method === 'devices.scan') {
          return Promise.reject(new Error('raw non-json native failure'))
        }
        if (method === 'devices.discover') {
          return new Promise<string>(() => {
            // Intentionally never resolves to test timeout.
          })
        }
        return Promise.resolve(JSON.stringify({ ok: true }))
      }
    })

    const worker = new RuntimeWorkerController({ port: channel.port2, addon, onLog: () => {} })
    const client = new UtilityRuntimeClient({ port: channel.port1, requestTimeoutMs: 40 })
    worker.bootstrap()

    await expect(client.command('activity.intensity', { percent: 110 })).rejects.toMatchObject({
      name: 'UtilityRuntimeError',
      code: 'CONTROL_UNCERTAIN',
      stage: 'device',
      message: 'trainer control state is uncertain',
      details: { opcode: '0x05' },
      settlement: {
        request_id: 'req-42',
        outcome: 'rejected',
        error_code: 'CONTROL_UNCERTAIN',
        detail: 'ambiguous indication'
      }
    })

    await expect(client.command('devices.scan')).rejects.toMatchObject({
      name: 'UtilityRuntimeError',
      code: 'NATIVE_ERROR',
      stage: 'runtime',
      message: 'raw non-json native failure'
    })

    await expect(client.command('devices.discover')).rejects.toMatchObject({
      name: 'UtilityRuntimeError',
      code: 'REQUEST_TIMEOUT',
      stage: 'runtime'
    })

    client.retire()
    worker.dispose()
  })

  it('validates push frames, drops malformed frames, and immutably merges telemetry_delta', async () => {
    const channel = createInMemoryChannel()
    const worker = new RuntimeWorkerController({
      port: channel.port2,
      addon: createMockAddon(),
      onLog: () => {}
    })
    const client = new UtilityRuntimeClient({ port: channel.port1 })
    worker.bootstrap()

    const snapshots: RuntimeSnapshot[] = []
    const deltas: TelemetryDelta[] = []
    const settlements: CommandSettledPush[] = []
    const deviceEvents: WorkerDeviceEventPush[] = []
    const warnings: WorkerWarningPush[] = []

    client.onStateSnapshot((s) => snapshots.push(s))
    client.onTelemetryDelta((d) => deltas.push(d))
    client.onCommandSettled((c) => settlements.push(c))
    client.onDeviceEvent((e) => deviceEvents.push(e))
    client.onWarning((w) => warnings.push(w))

    // Malformed nested telemetry_delta MUST be dropped by worker.
    expect(worker.emitPush({ kind: 'telemetry_delta', delta: { seq: 1 } })).toBe(false)

    // Valid state_snapshot, telemetry_delta, command_settled, device_event, warning MUST pass.
    expect(
      worker.emitPush({
        kind: 'state_snapshot',
        snapshot: {
          runtime: { ready: true, sequence: 10 },
          telemetry: {
            power: { value: 180, source: 'trainer', received_at: null, received_age_seconds: 0.1, current: true }
          },
          activity: null
        }
      })
    ).toBe(true)

    expect(
      worker.emitPush({
        kind: 'telemetry_delta',
        seq: 11,
        baseStateSeq: 10,
        monotonicMs: 11_000,
        telemetry: {
          power: { value: 245, source: 'trainer', received_at: null, received_age_seconds: 0.05, current: true }
        }
      })
    ).toBe(true)

    expect(
      worker.emitPush({
        kind: 'command_settled',
        settlement: { request_id: 'req-9', outcome: 'confirmed' }
      })
    ).toBe(true)

    expect(
      worker.emitPush({
        kind: 'device_event',
        event: { kind: 'trainer', status: 'connected' }
      })
    ).toBe(true)

    expect(
      worker.emitPush({
        kind: 'warning',
        code: 'BLE_THROTTLED',
        message: 'notification queue high'
      })
    ).toBe(true)

    await new Promise((r) => setTimeout(r, 15))

    expect(snapshots).toHaveLength(1)
    expect(deltas).toHaveLength(1)
    expect(deltas[0].seq).toBe(11)
    expect(settlements).toHaveLength(1)
    expect(settlements[0].settlement.request_id).toBe('req-9')
    expect(deviceEvents).toHaveLength(1)
    expect(warnings).toHaveLength(1)

    // Client's merged snapshot reflects telemetry_delta immutably.
    const merged = client.currentSnapshot()
    expect(merged?.runtime.sequence).toBe(11)
    expect(merged?.telemetry.power?.value).toBe(245)

    client.retire()
    worker.dispose()
  })
})

describe('Crash isolation & bounded restart policy (P1-6)', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('restarts idle crashes with backoff, refreshes runtimeGenerationId, and stops after max restarts', async () => {
    vi.useFakeTimers()
    let idSeq = 0
    const { spawner, spawns } = createFakeSpawner()
    const supervisor = new UtilityRuntimeSupervisor({
      workerPath: '/app/runtimeWorker.js',
      spawner,
      logger: () => {},
      generateId: () => `gen-${++idSeq}`,
      restartBackoffMs: [500, 1_500, 3_000],
      maxRestartsInWindow: 3,
      restartWindowMs: 60_000
    })
    const client = new UtilityRuntimeClient({ supervisor })

    const genEvents: RuntimeGenerationChangeEvent[] = []
    const fatalEvents: UtilityRuntimeFatalCrashEvent[] = []
    client.onGenerationChanged((e) => genEvents.push(e))
    client.onFatalCrash((e) => fatalEvents.push(e))

    const initial = await supervisor.start()
    expect(initial.generationId).toBe('gen-1')
    expect(client.getGenerationId()).toBe('gen-1')

    // Crash #1 while idle -> restarts after 500ms with fresh gen-2 and client remains functional
    spawns[0].child.simulateExit(1)
    expect(spawns).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(499)
    expect(spawns).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(spawns).toHaveLength(2)
    expect(supervisor.getGenerationId()).toBe('gen-2')
    expect(client.getGenerationId()).toBe('gen-2')
    await expect(client.ping()).resolves.toEqual({ pong: true, reply: 'pong' })

    // Crash #2 while idle -> restarts after 1500ms with fresh gen-3
    spawns[1].child.simulateExit(1)
    await vi.advanceTimersByTimeAsync(1_499)
    expect(spawns).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(spawns).toHaveLength(3)
    expect(supervisor.getGenerationId()).toBe('gen-3')

    // Crash #3 while idle -> restarts after 3000ms with fresh gen-4
    spawns[2].child.simulateExit(1)
    await vi.advanceTimersByTimeAsync(2_999)
    expect(spawns).toHaveLength(3)
    await vi.advanceTimersByTimeAsync(1)
    expect(spawns).toHaveLength(4)
    expect(supervisor.getGenerationId()).toBe('gen-4')
    expect(fatalEvents).toHaveLength(0)

    // Crash #4 within 60s window -> exceeds max 3 restarts; NO 5th spawn, emits fatal crash.
    spawns[3].child.simulateExit(139)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(spawns).toHaveLength(4)
    expect(supervisor.getStatus().state).toBe('failed')
    expect(supervisor.isRestartBlocked()).toBe(true)
    expect(fatalEvents).toHaveLength(1)
    expect(fatalEvents[0]).toMatchObject({
      reason: 'restart_limit_exceeded',
      exitCode: 139,
      runtimeGenerationId: 'gen-4',
      safe: false,
      releaseConfirmed: false,
      trainerDisconnectConfirmed: false,
      restartBlocked: true
    })

    // Confirm distinct generation IDs across every start/restart.
    expect(genEvents.map((e) => e.generationId)).toEqual(['gen-1', 'gen-2', 'gen-3', 'gen-4'])
    expect(genEvents.slice(1).every((e) => e.reason === 'idle_crash_restart')).toBe(true)

    client.retire()
  })

  it('NEVER auto-restarts on crash during an active ride and emits unconfirmed fatal crash', async () => {
    vi.useFakeTimers()
    const { spawner, spawns } = createFakeSpawner({
      addonFactory: () =>
        createMockAddon({
          command() {
            return new Promise<string>(() => {})
          }
        })
    })
    const supervisor = new UtilityRuntimeSupervisor({
      workerPath: '/app/runtimeWorker.js',
      spawner,
      logger: () => {}
    })
    const client = new UtilityRuntimeClient({ supervisor, requestTimeoutMs: 10_000 })

    const fatalEvents: UtilityRuntimeFatalCrashEvent[] = []
    client.onFatalCrash((e) => fatalEvents.push(e))

    await supervisor.start()
    supervisor.setRideActive(true)

    const inFlight = client.command('activity.intensity', { percent: 105 })

    // Simulate SIGKILL / native abort during active ride.
    spawns[0].child.simulateExit(137)

    await expect(inFlight).rejects.toBeInstanceOf(UtilityRuntimeError)
    await vi.advanceTimersByTimeAsync(120_000)

    // ZERO auto-restart!
    expect(spawns).toHaveLength(1)
    expect(supervisor.isRestartBlocked()).toBe(true)
    expect(fatalEvents).toHaveLength(1)
    expect(fatalEvents[0]).toMatchObject({
      reason: 'active_ride_crash',
      exitCode: 137,
      safe: false,
      releaseConfirmed: false,
      trainerDisconnectConfirmed: false,
      restartBlocked: true
    })

    // Manual start is also refused after active-ride crash.
    await expect(supervisor.start()).rejects.toThrow(/restart is blocked/i)

    client.retire()
  })

  it('NEVER auto-restarts on crash after fallbackEnd and emits post_fallback_crash fatal event', async () => {
    vi.useFakeTimers()
    const { spawner, spawns } = createFakeSpawner()
    const supervisor = new UtilityRuntimeSupervisor({
      workerPath: '/app/runtimeWorker.js',
      spawner,
      logger: () => {}
    })
    const client = new UtilityRuntimeClient({ supervisor })

    const fatalEvents: UtilityRuntimeFatalCrashEvent[] = []
    client.onFatalCrash((e) => fatalEvents.push(e))

    await supervisor.start()
    supervisor.markFallbackEnded()

    spawns[0].child.simulateExit(1)
    await vi.advanceTimersByTimeAsync(120_000)

    expect(spawns).toHaveLength(1)
    expect(supervisor.isRestartBlocked()).toBe(true)
    expect(fatalEvents).toHaveLength(1)
    expect(fatalEvents[0]).toMatchObject({
      reason: 'post_fallback_crash',
      exitCode: 1,
      safe: false,
      releaseConfirmed: false,
      trainerDisconnectConfirmed: false,
      restartBlocked: true
    })

    client.retire()
  })
  it('NEVER auto-restarts when dynamic isActiveRideOrFallback callback returns true', async () => {
    vi.useFakeTimers()
    let activeRideFromArchive = false
    const { spawner, spawns } = createFakeSpawner()
    const supervisor = new UtilityRuntimeSupervisor({
      workerPath: '/app/runtimeWorker.js',
      spawner,
      logger: () => {},
      isActiveRideOrFallback: () => activeRideFromArchive
    })
    const fatalEvents: UtilityRuntimeFatalCrashEvent[] = []
    supervisor.onFatalCrash((e) => fatalEvents.push(e))

    await supervisor.start()
    activeRideFromArchive = true
    spawns[0].child.simulateExit(134)
    await vi.advanceTimersByTimeAsync(60_000)

    expect(spawns).toHaveLength(1)
    expect(supervisor.isRestartBlocked()).toBe(true)
    expect(fatalEvents).toHaveLength(1)
    expect(fatalEvents[0].reason).toBe('active_ride_crash')
    expect(fatalEvents[0].safe).toBe(false)
    expect(fatalEvents[0].restartBlocked).toBe(true)
  })
})

describe('before-quit 5s budget (3800ms + 700ms + 500ms = 5000ms)', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('enforces 3800ms shutdown timeout -> 700ms exit wait -> hard kill within 5000ms and never fabricates safe=true', async () => {
    vi.useFakeTimers()
    let receivedShutdownBudget: number | null | undefined
    const { spawner, spawns } = createFakeSpawner({
      autoExitOnShutdown: false,
      exitOnKill: true,
      addonFactory: () =>
        createMockAddon({
          shutdown(budgetMs) {
            receivedShutdownBudget = budgetMs
            // Simulate hung native shutdown that never resolves.
            return new Promise<string>(() => {})
          }
        })
    })
    const supervisor = new UtilityRuntimeSupervisor({
      workerPath: '/app/runtimeWorker.js',
      spawner,
      logger: () => {}
    })

    await supervisor.start()
    const stopPromise = supervisor.stop()

    // Phase 1: 3,800ms native shutdown budget
    await vi.advanceTimersByTimeAsync(BEFORE_QUIT_BUDGET_MS.runtimeShutdown - 1)
    expect(receivedShutdownBudget).toBe(BEFORE_QUIT_BUDGET_MS.runtimeShutdown)
    expect(spawns[0].child.killed).toBe(false)

    // Phase 2: 700ms worker exit wait
    await vi.advanceTimersByTimeAsync(1 + BEFORE_QUIT_BUDGET_MS.workerExitWait - 1)
    expect(spawns[0].child.killed).toBe(false)

    // At 3800 + 700 = 4500ms -> Phase 3 invokes hard kill
    await vi.advanceTimersByTimeAsync(1)
    const result = await stopPromise

    expect(spawns[0].child.killed).toBe(true)
    expect(result.hardKilled).toBe(true)
    expect(result.timedOut).toBe(true)
    expect(result.processExited).toBe(true)
    expect(result.elapsedMs).toBeLessThanOrEqual(BEFORE_QUIT_BUDGET_MS.total)
    expect(result.facts.safe).toBe(false)
    expect(result.facts.release?.status).toBe('unconfirmed')
    expect(result.facts.shutdown?.trainer_disconnect_confirmed).toBe(false)
    expect(result.facts.shutdown?.heart_rate_disconnect_confirmed).toBe(false)
  })

  it('caps total elapsed time at 5000ms even if child ignores kill()', async () => {
    vi.useFakeTimers()
    const { spawner, spawns } = createFakeSpawner({
      autoExitOnShutdown: false,
      exitOnKill: false,
      addonFactory: () =>
        createMockAddon({
          shutdown() {
            return new Promise<string>(() => {})
          }
        })
    })
    const supervisor = new UtilityRuntimeSupervisor({
      workerPath: '/app/runtimeWorker.js',
      spawner,
      logger: () => {}
    })

    await supervisor.start()
    const stopPromise = supervisor.stop()

    await vi.advanceTimersByTimeAsync(BEFORE_QUIT_BUDGET_MS.total)
    const result = await stopPromise

    expect(spawns[0].child.killed).toBe(true)
    expect(result.hardKilled).toBe(true)
    expect(result.timedOut).toBe(true)
    expect(result.processExited).toBe(false)
    expect(result.elapsedMs).toBe(BEFORE_QUIT_BUDGET_MS.total)
    expect(result.facts.safe).toBe(false)
    expect(result.facts.release?.status).toBe('unconfirmed')
    expect(result.facts.shutdown?.trainer_disconnect_confirmed).toBe(false)
  })

  it('completes graceful shutdown cleanly within budget and preserves native facts verbatim', async () => {
    const { spawner, spawns } = createFakeSpawner({
      autoExitOnShutdown: true,
      addonFactory: () =>
        createMockAddon({
          shutdown(budgetMs) {
            return Promise.resolve(
              JSON.stringify({
                safe: false,
                budget_ms: budgetMs,
                release: { status: 'unconfirmed' },
                shutdown: {
                  trainer_disconnect_confirmed: false,
                  heart_rate_disconnect_confirmed: false
                }
              })
            )
          }
        })
    })
    const supervisor = new UtilityRuntimeSupervisor({
      workerPath: '/app/runtimeWorker.js',
      spawner,
      logger: () => {}
    })

    await supervisor.start()
    const result = await supervisor.stop()

    expect(spawns[0].child.killed).toBe(false)
    expect(result.hardKilled).toBe(false)
    expect(result.timedOut).toBe(false)
    expect(result.processExited).toBe(true)
    expect(result.elapsedMs).toBeLessThan(1_000)
    expect(result.facts.safe).toBe(false)
    expect(result.facts.release?.status).toBe('unconfirmed')
    expect(result.facts.shutdown?.trainer_disconnect_confirmed).toBe(false)
  })
})

describe('Real native cyclekit_napi .node handshake', () => {
  const tempNodeFiles: string[] = []

  // Cold CI runners (especially windows-latest) may take >60s to compile debug `cyclekit-napi`
  // from scratch before the first handshake test runs; pre-build inside `beforeAll` so
  // compilation latency never triggers the per-test 30s execution timeout.
  beforeAll(() => {
    resolveBuiltNativeAddonBinary()
  }, 300_000)

  afterAll(() => {
    for (const file of tempNodeFiles) {
      try {
        rmSync(file, { force: true })
      } catch {
        // Windows keeps loaded native .node DLLs locked until process exit.
      }
    }
  })

  it('loads real cyclekit_napi .node through runtimeWorker + UtilityRuntimeClient, validates unsupported adapter rejection, fake init/ping/health/push frames, and terminal shutdown', async () => {
    const builtBinary = resolveBuiltNativeAddonBinary()
    let addonPathToLoad = builtBinary
    if (!builtBinary.endsWith('.node')) {
      const tempAddonPath = join(tmpdir(), `cyclekit_napi_test_${randomUUID()}.node`)
      copyFileSync(builtBinary, tempAddonPath)
      tempNodeFiles.push(tempAddonPath)
      addonPathToLoad = tempAddonPath
    }

    const realAddon = loadNativeAddonFromPath(addonPathToLoad)
    const configPath = join(REPO_ROOT, 'config/cyclekit-runtime.json')

    // Wire real `.node` addon through RuntimeWorkerController + MessagePort + UtilityRuntimeSupervisor + UtilityRuntimeClient.
    // Disable auto-exit on shutdown for this worker so we can verify terminal `RUNTIME_STOPPED` rejection on the same host.
    const { spawner, spawns } = createFakeSpawner({
      addonFactory: () => realAddon,
      autoExitOnShutdown: false
    })
    const supervisor = new UtilityRuntimeSupervisor({
      workerPath: '/app/runtimeWorker.js',
      addonPath: addonPathToLoad,
      spawner,
      logger: () => {}
    })
    const client = new UtilityRuntimeClient({ supervisor })

    const session = await supervisor.start()
    expect(session.addonInfo).toMatchObject({
      apiSchemaVersion: 1,
      configSchemaVersion: 2,
      antPlusSupported: false
    })
    expect(client.getAddonInfo()).toEqual(session.addonInfo)

    // 1. Unknown adapters must fail closed with UNSUPPORTED_ADAPTER (`stage: 'runtime'`).
    await expect(
      client.init({
        configPath,
        adapter: 'unsupported-test' as never
      })
    ).rejects.toMatchObject({
      name: 'UtilityRuntimeError',
      code: 'UNSUPPORTED_ADAPTER',
      stage: 'runtime'
    })

    // 2. Fake adapter init with real `config/cyclekit-runtime.json` succeeds and returns valid HealthSummary.
    const initHealth = await client.init({
      configPath,
      adapter: 'fake'
    })
    expect(initHealth.ready).toBe(true)
    expect(initHealth.runtime_api_schema_version).toBe(1)
    expect(initHealth.config_schema_version).toBe(2)
    expect(initHealth.config_hash).toMatch(/^sha256:[0-9a-f]{64}$/)

    // 3. Ping and Health RPCs succeed across MessagePort -> real cyclekit-napi.
    const pong = await client.ping()
    expect(pong).toEqual({ pong: true, reply: 'pong' })

    const health = await client.health()
    expect(health).toEqual(initHealth)
    expect(client.publicHealth()).toMatchObject({
      config_hash: initHealth.config_hash,
      config_schema_version: 2,
      api_schema_version: 1
    })

    // 4. Real Rust `contractSamplePushFramesJson()` frames pass `isValidWorkerPushMessage`
    //    and propagate across runtimeWorker -> MessagePort -> UtilityRuntimeClient subscribers.
    expect(typeof realAddon.contractSamplePushFramesJson).toBe('function')
    const sampleFrames = JSON.parse(realAddon.contractSamplePushFramesJson!()) as WorkerPushMessage[]
    expect(sampleFrames.length).toBeGreaterThanOrEqual(3)

    const receivedSnapshots: RuntimeSnapshot[] = []
    const receivedDeltas: TelemetryDelta[] = []
    const receivedSettlements: CommandSettledPush[] = []
    client.onStateSnapshot((s) => receivedSnapshots.push(s))
    client.onTelemetryDelta((d) => receivedDeltas.push(d))
    client.onCommandSettled((c) => receivedSettlements.push(c))

    const workerController = spawns[0].getController()
    expect(workerController).not.toBeNull()
    for (const frame of sampleFrames) {
      expect(isValidWorkerPushMessage(frame)).toBe(true)
      expect(workerController!.emitPush(frame)).toBe(true)
    }

    await new Promise((r) => setTimeout(r, 20))
    expect(receivedSnapshots.length).toBeGreaterThanOrEqual(1)
    expect(receivedDeltas).toHaveLength(1)
    expect(receivedDeltas[0].seq).toBe(11)
    expect(receivedDeltas[0].baseStateSeq).toBe(10)
    expect(receivedSettlements).toHaveLength(1)
    expect(receivedSettlements[0].settlement).toEqual({
      request_id: 'req-100',
      outcome: 'confirmed'
    })

    // 5. Terminal `runtime.shutdown` returns honest unconfirmed facts (`safe: false`, `release.status === 'unconfirmed'`)
    //    and subsequent `ping()` on the shut-down host rejects with `RUNTIME_STOPPED`.
    const shutdownFacts = await client.command<{
      safe: boolean
      release?: { status?: string }
      shutdown?: {
        trainer_disconnect_confirmed?: boolean
        heart_rate_disconnect_confirmed?: boolean
      }
    }>('runtime.shutdown', { budgetMs: BEFORE_QUIT_BUDGET_MS.runtimeShutdown })

    expect(shutdownFacts.safe).toBe(false)
    expect(shutdownFacts.release?.status).toBe('unconfirmed')
    expect(shutdownFacts.shutdown?.trainer_disconnect_confirmed).toBe(false)
    expect(shutdownFacts.shutdown?.heart_rate_disconnect_confirmed).toBe(false)

    await expect(client.ping()).rejects.toMatchObject({
      name: 'UtilityRuntimeError',
      code: 'RUNTIME_STOPPED',
      stage: 'runtime'
    })

    // Re-init after shutdown is also forbidden.
    await expect(
      client.init({
        configPath,
        adapter: 'fake'
      })
    ).rejects.toMatchObject({
      name: 'UtilityRuntimeError',
      code: 'RUNTIME_STOPPED',
      stage: 'runtime'
    })

    client.retire()
    await supervisor.stop({ totalBudgetMs: 100, nativeShutdownMs: 20, workerExitWaitMs: 20, hardKillMs: 20 })
  }, 30_000)

  it('initializes lazy adapter="ble" through runtimeWorker + UtilityRuntimeClient and shuts down honestly without touching OS BLE hardware', async () => {
    const builtBinary = resolveBuiltNativeAddonBinary()
    let addonPathToLoad = builtBinary
    if (!builtBinary.endsWith('.node')) {
      const tempAddonPath = join(tmpdir(), `cyclekit_napi_ble_test_${randomUUID()}.node`)
      copyFileSync(builtBinary, tempAddonPath)
      tempNodeFiles.push(tempAddonPath)
      addonPathToLoad = tempAddonPath
    }

    const realAddon = loadNativeAddonFromPath(addonPathToLoad)
    const configPath = join(REPO_ROOT, 'config/cyclekit-runtime.json')

    const { spawner } = createFakeSpawner({
      addonFactory: () => realAddon,
      autoExitOnShutdown: false
    })
    const supervisor = new UtilityRuntimeSupervisor({
      workerPath: '/app/runtimeWorker.js',
      addonPath: addonPathToLoad,
      spawner,
      logger: () => {}
    })
    const client = new UtilityRuntimeClient({ supervisor })

    await supervisor.start()

    // Lazy BLE init MUST succeed without triggering CoreBluetooth/WinRT or macOS TCC.
    const initHealth = await client.init({
      configPath,
      adapter: 'ble'
    })
    expect(initHealth.ready).toBe(true)
    expect(initHealth.runtime_api_schema_version).toBe(1)
    expect(initHealth.config_schema_version).toBe(2)
    expect(initHealth.config_hash).toMatch(/^sha256:[0-9a-f]{64}$/)

    await expect(client.ping()).resolves.toEqual({ pong: true, reply: 'pong' })
    await expect(client.health()).resolves.toEqual(initHealth)

    // Idle terminal shutdown never touches hardware and never fabricates safe/confirmed flags.
    const shutdownFacts = await client.command<{
      safe: boolean
      release?: { status?: string }
      shutdown?: {
        trainer_disconnect_confirmed?: boolean
        heart_rate_disconnect_confirmed?: boolean
      }
    }>('runtime.shutdown', { budgetMs: BEFORE_QUIT_BUDGET_MS.runtimeShutdown })

    expect(shutdownFacts.safe).toBe(false)
    expect(shutdownFacts.release?.status).toBe('unconfirmed')
    expect(shutdownFacts.shutdown?.trainer_disconnect_confirmed).toBe(false)
    expect(shutdownFacts.shutdown?.heart_rate_disconnect_confirmed).toBe(false)

    await expect(client.ping()).rejects.toMatchObject({
      name: 'UtilityRuntimeError',
      code: 'RUNTIME_STOPPED',
      stage: 'runtime'
    })
    await expect(
      client.init({
        configPath,
        adapter: 'ble'
      })
    ).rejects.toMatchObject({
      name: 'UtilityRuntimeError',
      code: 'RUNTIME_STOPPED',
      stage: 'runtime'
    })

    client.retire()
    await supervisor.stop({ totalBudgetMs: 100, nativeShutdownMs: 20, workerExitWaitMs: 20, hardKillMs: 20 })
  }, 30_000)

  it('R2-01: forwards validated integer CYCLEKIT_BLE_MAX_ERG_WATTS into real .node child process (ble lazy init) and fails closed on "250.0"', () => {
    const builtBinary = resolveBuiltNativeAddonBinary({ requireFakeAdapter: false })
    let addonPathToLoad = builtBinary
    if (!builtBinary.endsWith('.node')) {
      const tempAddonPath = join(tmpdir(), `cyclekit_napi_r201_test_${randomUUID()}.node`)
      copyFileSync(builtBinary, tempAddonPath)
      tempNodeFiles.push(tempAddonPath)
      addonPathToLoad = tempAddonPath
    }
    const configPath = join(REPO_ROOT, 'config/cyclekit-runtime.json')

    // 1. Float/invalid cap ("250.0") MUST fail closed in buildSanitizedWorkerEnv before spawning worker
    expect(() =>
      buildSanitizedWorkerEnv(
        { PATH: process.env.PATH, CYCLEKIT_BLE_MAX_ERG_WATTS: '250.0' },
        undefined,
        { isPackaged: true }
      )
    ).toThrow(/INVALID_SAFETY_LIMIT/)

    // 2. Valid integer cap ("250") MUST pass through buildSanitizedWorkerEnv (packaged mode) into a real
    //    Node child process that loads the real .node addon and initializes lazy adapter="ble" (zero OS BLE calls).
    const sanitizedEnv = buildSanitizedWorkerEnv(
      {
        PATH: process.env.PATH,
        CYCLEKIT_BLE_MAX_ERG_WATTS: ' 250 ',
        OPENAI_API_KEY: 'sk-must-not-leak'
      },
      undefined,
      { isPackaged: true }
    )
    expect(sanitizedEnv.CYCLEKIT_BLE_MAX_ERG_WATTS).toBe('250')
    expect(sanitizedEnv.CYCLESTOP_PACKAGED).toBe('1')
    expect(sanitizedEnv).not.toHaveProperty('OPENAI_API_KEY')

    const childScript = `
      const addon = require(process.argv[1]);
      const configPath = process.argv[2];
      (async () => {
        const host = new addon.CycleKitNativeHost();
        const health = JSON.parse(await host.init(JSON.stringify({ configPath, adapter: 'ble' })));
        const shutdown = JSON.parse(await host.shutdown(500));
        process.stdout.write(JSON.stringify({
          cap: process.env.CYCLEKIT_BLE_MAX_ERG_WATTS ?? null,
          secret: process.env.OPENAI_API_KEY ?? null,
          ready: health.ready,
          safe: shutdown.safe
        }));
      })().catch((err) => {
        console.error(err);
        process.exit(1);
      });
    `
    const output = execFileSync(process.execPath, ['-e', childScript, addonPathToLoad, configPath], {
      env: sanitizedEnv,
      encoding: 'utf8'
    })
    expect(JSON.parse(output)).toEqual({
      cap: '250',
      secret: null,
      ready: true,
      safe: false
    })
  }, 30_000)
})
