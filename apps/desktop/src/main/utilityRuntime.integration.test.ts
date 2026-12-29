import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterAll, describe, expect, it } from 'vitest'

import type { CatalogWorkout, RuntimeSnapshot } from '../shared/contracts'
import type { CatalogSegment } from '../shared/segmentContracts'
import type { TelemetryDelta } from '../shared/runtimeBridge'
import type { Snapshot } from '../renderer/src/api'
import { ActivityTelemetryStore } from '../renderer/src/activity/telemetryStore'
import { createDesktopAgentReadTools, createUtilityRuntimeAgentReadBridge } from './desktopIntegration'
import {
  attachToParentPort,
  loadNativeAddonFromPath,
  platformAddonFilename,
  type CycleKitNativeAddon,
  type WorkerMessageEventLike,
  type WorkerMessagePortLike,
  type WorkerParentPortLike
} from './runtimeWorker'
import {
  UtilityRuntimeSupervisor,
  type MessageChannelLike,
  type UtilityProcessLike,
  type UtilityProcessSpawner
} from './utilityRuntimeSupervisor'
import { UtilityRuntimeClient } from './utilityRuntimeClient'

class IntegrationMessagePort extends EventEmitter implements WorkerMessagePortLike {
  peer: IntegrationMessagePort | null = null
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
      if (target.started) target.emit('message', event)
      else target.queue.push(event)
    })
  }

  start(): void {
    if (this.started || this.closed) return
    this.started = true
    while (this.queue.length > 0 && !this.closed) {
      this.emit('message', this.queue.shift()!)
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

function createChannel(): MessageChannelLike {
  const port1 = new IntegrationMessagePort()
  const port2 = new IntegrationMessagePort()
  port1.peer = port2
  port2.peer = port1
  return { port1, port2 }
}

class InProcessUtilityProcess extends EventEmitter implements UtilityProcessLike {
  pid: number | undefined = 9001
  readonly stdout = new PassThrough()
  readonly stderr = new PassThrough()
  readonly parentPort: WorkerParentPortLike
  private readonly parentEmitter = new EventEmitter()
  private exited = false

  constructor() {
    super()
    this.parentPort = {
      on: (event, listener) => this.parentEmitter.on(event, listener),
      off: (event, listener) => this.parentEmitter.off(event, listener)
    }
  }

  postMessage(message: unknown, transfer?: unknown[]): void {
    queueMicrotask(() => {
      this.parentEmitter.emit('message', {
        data: message,
        ports: transfer as WorkerMessagePortLike[] | undefined
      })
    })
  }

  kill(): boolean {
    this.simulateExit(143)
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

const REPO_ROOT = resolve(import.meta.dirname, '../../../..')
const CONFIG_PATH = join(REPO_ROOT, 'config', 'cyclekit-runtime.json')
const BUILTIN_WORKOUTS_DIR = join(REPO_ROOT, 'apps', 'desktop', 'resources', 'workouts')
const NATIVE_MANIFEST_PATH = join(REPO_ROOT, 'native', 'Cargo.toml')
const ISOLATED_CARGO_TARGET_DIR = join(tmpdir(), 'cyclekit-target-electron-bridge')

function buildCargoEnv(targetDir: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, CARGO_TARGET_DIR: targetDir }
  const cargoBin = join(homedir(), '.cargo', 'bin')
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH'
  const currentPath = env[pathKey]
  env[pathKey] = currentPath ? `${cargoBin}${delimiter}${currentPath}` : cargoBin
  return env
}

function resolveRealAddonPath(tempFiles: string[]): string {
  const envPath = process.env.CYCLESTOP_NATIVE_ADDON_PATH?.trim()
  if (envPath && existsSync(envPath)) return envPath

  const stagedPath = join(REPO_ROOT, 'dist', 'native', platformAddonFilename())
  const stagedManifestPath = join(REPO_ROOT, 'dist', 'native', 'package-manifest.json')
  let stagedIsProduction = false
  if (existsSync(stagedManifestPath)) {
    try {
      const parsed = JSON.parse(readFileSync(stagedManifestPath, 'utf8')) as {
        fakeAdapterEnabled?: boolean
        fake_adapter_enabled?: boolean
      }
      stagedIsProduction = parsed.fakeAdapterEnabled === false || parsed.fake_adapter_enabled === false
    } catch {
      stagedIsProduction = false
    }
  }
  if (existsSync(stagedPath) && !stagedIsProduction) return stagedPath

  const libName =
    process.platform === 'darwin'
      ? 'libcyclekit_napi.dylib'
      : process.platform === 'win32'
        ? 'cyclekit_napi.dll'
        : 'libcyclekit_napi.so'
  const targetDir = process.env.CARGO_TARGET_DIR?.trim() || ISOLATED_CARGO_TARGET_DIR
  // Always invoke cargo build with default features (fake-adapter enabled) rather than blindly
  // reusing an existing debug dylib that may have been compiled with `--no-default-features` or
  // from stale Rust sources.
  execFileSync(
    'cargo',
    ['build', '--manifest-path', NATIVE_MANIFEST_PATH, '-p', 'cyclekit-napi', '--locked'],
    { cwd: REPO_ROOT, env: buildCargoEnv(targetDir), stdio: 'pipe' }
  )
  const builtLib = join(targetDir, 'debug', libName)
  const copied = join(tmpdir(), `cyclekit_napi_int_${randomUUID()}.node`)
  copyFileSync(builtLib, copied)
  tempFiles.push(copied)
  return copied
}

function createAddonSpawner(addon: CycleKitNativeAddon): UtilityProcessSpawner {
  return {
    fork() {
      const child = new InProcessUtilityProcess()
      const attached = attachToParentPort(child.parentPort, {
        addon,
        autoExitOnShutdown: true,
        onExit: (code) => child.simulateExit(code),
        onLog: () => {}
      })
      child.once('exit', () => attached.dispose())
      return child
    },
    createMessageChannel: createChannel
  }
}

describe('UtilityRuntime end-to-end integration against real cyclekit_napi .node (CYCLESTOP_ADAPTER=fake)', () => {
  const tempFiles: string[] = []
  const tempDirs: string[] = []

  afterAll(() => {
    for (const file of tempFiles) {
      try { rmSync(file, { force: true }) } catch { /* ignore Windows DLL lock */ }
    }
    for (const dir of tempDirs) {
      try { rmSync(dir, { recursive: true, force: true }) } catch {}
    }
  })

  it('executes full workout lifecycle with live TelemetryDelta push, zero mid-ride snapshot pulls, control commands, Agent read bridge, result, and safe shutdown', async () => {
    const addonPath = resolveRealAddonPath(tempFiles)
    const addon = loadNativeAddonFromPath(addonPath)
    const userDataDir = mkdtempSync(join(tmpdir(), 'cyclekit-int-workout-'))
    tempDirs.push(userDataDir)

    const supervisor = new UtilityRuntimeSupervisor({
      workerPath: '/app/out/main/runtimeWorker.js',
      addonPath,
      spawner: createAddonSpawner(addon),
      logger: () => {}
    })
    const client = new UtilityRuntimeClient({
      supervisor,
      initParams: {
        configPath: CONFIG_PATH,
        fixtureDir: BUILTIN_WORKOUTS_DIR,
        logPath: join(userDataDir, 'logs', 'runtime.jsonl'),
        trainingStatePath: join(userDataDir, 'training-state.json'),
        userDataDir,
        adapter: 'fake'
      }
    })

    const store = new ActivityTelemetryStore()
    const deltas: TelemetryDelta[] = []
    client.onSnapshot((snap) => store.push(snap as unknown as Snapshot))
    client.onTelemetryDelta((delta) => {
      deltas.push(delta)
      const merged = store.applyDelta(delta)
      expect(merged.needsResync).toBe(false)
    })

    await supervisor.start()
    const status = await client.handshake()
    expect(status.state).toBe('ready')
    expect(status.apiSchemaVersion).toBe(1)

    // 1. Scan & connect fake trainer
    const scanned = await client.scan()
    const scanState = (scanned.devices as { scan: { generation: number; devices: Array<{ id: string; kind: string }> } }).scan
    expect(scanState.generation).toBeGreaterThanOrEqual(1)
    expect(scanState.devices.some((d) => d.id === 'fake-trainer')).toBe(true)

    const connected = await client.connectDevice('trainer', 'fake-trainer', scanState.generation)
    expect(connected.success).toBe(true)
    expect(connected.device_id).toBe('fake-trainer')
    expect(connected.label).toBe('Fake FTMS Trainer')

    // 2. Verify workouts.list command returns all 7 built-in workouts from Rust engine
    const workoutList = await client.command<{ workouts: Array<{ id: string }> }>('workouts.list' as never)
    expect(Array.isArray(workoutList.workouts)).toBe(true)
    expect(workoutList.workouts.length).toBeGreaterThanOrEqual(7)

    // 3. Create and start a real built-in workout
    const workoutRaw = JSON.parse(
      readFileSync(join(REPO_ROOT, 'apps/desktop/resources/workouts/csp-test-ride-5.json'), 'utf8')
    ) as CatalogWorkout
    const workout: CatalogWorkout = { ...workoutRaw, contentHash: 'sha256:test' }

    const started = await client.createActivity(
      {
        accountScopeEpoch: 0,
        workout: { id: workout.id, revision: workout.revision },
        setup: { baselineFtpWatts: 250, intensityPercent: 100, globalControlMode: 'erg' }
      },
      () => workout,
      undefined,
      'guest',
      70
    )
    expect(started.activity?.state).toBe('running')

    // 4. Observe live 10Hz TelemetryDelta stream with ZERO runtime.snapshot pulls!
    const snapshotPullsBeforeRide = client.getSnapshotPullCount()
    const baseStoreSnapshot = store.readLatest()!.snapshot
    const baseDevicesRef = baseStoreSnapshot.devices
    const baseOpLogRef = baseStoreSnapshot.operation_log

    const deadline = Date.now() + 3_000
    while (deltas.length < 3 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 40))
    }
    expect(deltas.length).toBeGreaterThanOrEqual(3)
    expect(client.getSnapshotPullCount()).toBe(snapshotPullsBeforeRide)

    const afterDeltas = store.readLatest()!.snapshot
    expect(afterDeltas.runtime.sequence).toBeGreaterThan(baseStoreSnapshot.runtime.sequence)
    expect(afterDeltas.devices).toBe(baseDevicesRef)
    expect(afterDeltas.operation_log).toBe(baseOpLogRef)

    // 5. Intensity & mode control commands settle over MessagePort
    const afterIntensity = await client.intensity(105)
    expect(afterIntensity.activity?.intensity_percent).toBe(105)

    const afterFreeRide = await client.mode('free_ride')
    expect(afterFreeRide.activity?.global_mode).toBe('free_ride')

    const afterErg = await client.mode('erg')
    expect(afterErg.activity?.global_mode).toBe('erg')

    // 6. Agent read bridge reads live state over MessagePort with zero HTTP
    const agentTools = createDesktopAgentReadTools({
      runtimeReadBridge: () => createUtilityRuntimeAgentReadBridge(client)
    })
    const trainingState = (await agentTools.readState()) as { version: number; status: string }
    expect(trainingState.version).toBe(1)
    expect(trainingState.status).toBe('active')

    // 7. End activity -> fetch ActivityResult -> safe shutdown
    const ended = await client.end(randomUUID())
    expect(ended.activity?.state).toBe('ended')

    const result = await client.result()
    expect(result.schemaVersion).toBe(1)
    expect(typeof result.activityId).toBe('string')
    expect(result.activityId.length).toBeGreaterThan(0)

    const shutdownFacts = await client.shutdown()
    expect(shutdownFacts.safe).toBe(true)
    expect(shutdownFacts.shutdown?.trainer_disconnect_confirmed).toBe(true)

    client.retire()
  }, 30_000)

  it('streams 20Hz TelemetryDelta frames in segment_sim mode with zero mid-ride snapshot pulls', async () => {
    const addonPath = resolveRealAddonPath(tempFiles)
    const addon = loadNativeAddonFromPath(addonPath)
    const userDataDir = mkdtempSync(join(tmpdir(), 'cyclekit-int-segment-'))
    tempDirs.push(userDataDir)

    const supervisor = new UtilityRuntimeSupervisor({
      workerPath: '/app/out/main/runtimeWorker.js',
      addonPath,
      spawner: createAddonSpawner(addon),
      logger: () => {}
    })
    const client = new UtilityRuntimeClient({
      supervisor,
      initParams: {
        configPath: CONFIG_PATH,
        fixtureDir: BUILTIN_WORKOUTS_DIR,
        userDataDir,
        trainingStatePath: join(userDataDir, 'training-state.json'),
        adapter: 'fake'
      }
    })

    const store = new ActivityTelemetryStore()
    const deltas: TelemetryDelta[] = []
    client.onSnapshot((snap) => store.push(snap as unknown as Snapshot))
    client.onTelemetryDelta((delta) => {
      deltas.push(delta)
      store.applyDelta(delta)
    })

    await supervisor.start()
    await client.handshake()
    const scanned = await client.scan()
    const gen = (scanned.devices as { scan: { generation: number } }).scan.generation
    await client.connectDevice('trainer', 'fake-trainer', gen)

    const segment = JSON.parse(
      readFileSync(join(REPO_ROOT, 'apps/desktop/resources/segments/csp-synth-short-climb.json'), 'utf8')
    ) as CatalogSegment
    const paired = JSON.parse(
      readFileSync(join(REPO_ROOT, 'apps/desktop/resources/segments/csp-synth-short-climb.json'), 'utf8')
    ) as CatalogSegment

    const createdSnapshots: RuntimeSnapshot[] = []
    const started = await client.createSegmentActivity(
      {
        accountScopeEpoch: 0,
        segmentId: segment.id,
        contentHash: segment.contentHash,
        warmupEnabled: false,
        trainerDifficultyPercent: 100,
        baselineFtpWatts: 250,
        mode: 'sim'
      },
      segment,
      (snap) => createdSnapshots.push(snap),
      'guest',
      70,
      paired
    )
    expect(createdSnapshots).toHaveLength(1)
    expect(started.activity?.state).toBe('running')

    const snapshotPullsBeforeRide = client.getSnapshotPullCount()
    const deadline = Date.now() + 3_000
    while (deltas.length < 5 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 30))
    }
    expect(deltas.length).toBeGreaterThanOrEqual(5)
    expect(client.getSnapshotPullCount()).toBe(snapshotPullsBeforeRide)
    expect(deltas.some((d) => Boolean(d.segment_clock))).toBe(true)

    const afterDifficulty = await client.trainerDifficulty(80)
    expect(afterDifficulty.segment_session?.trainer_difficulty_percent).toBe(80)

    const ended = await client.end(randomUUID())
    expect(ended.activity?.state).toBe('ended')

    const shutdownFacts = await client.shutdown()
    expect(shutdownFacts.safe).toBe(true)
    client.retire()
  }, 30_000)
})
