import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import tls from 'node:tls'
import { describe, expect, it, vi } from 'vitest'
import { parseCustomCloudConfig, resolveDesktopCloudConfig } from './cloudConfig'
import { buildSanitizedWorkerEnv } from './utilityRuntimeSupervisor'
import { RuntimeWorkerController, type CycleKitNativeAddon } from './runtimeWorker'
import { stageOpenPacksToOut } from '../../openPacksStagingPlugin'
import { OpenPacksHostService } from './openPacksHost'
import { loadSegmentCatalogWithOpenPacks } from './segmentCatalogService'
import { CatalogService } from './catalogService'

const DESKTOP_DIR = resolve(import.meta.dirname, '../..')

function makeFakePortPair() {
  const listenersA = new Set<(event: { data: unknown }) => void>()
  const listenersB = new Set<(event: { data: unknown }) => void>()
  const portA = {
    postMessage(msg: unknown) {
      for (const fn of listenersB) fn({ data: msg })
    },
    on(event: 'message' | 'close', listener: (ev: { data: unknown }) => void) {
      if (event === 'message') listenersA.add(listener)
    },
    off(event: 'message' | 'close', listener: (ev: { data: unknown }) => void) {
      if (event === 'message') listenersA.delete(listener)
    },
    start() {},
    close() {}
  }
  const portB = {
    postMessage(msg: unknown) {
      for (const fn of listenersA) fn({ data: msg })
    },
    on(event: 'message' | 'close', listener: (ev: { data: unknown }) => void) {
      if (event === 'message') listenersB.add(listener)
    },
    off(event: 'message' | 'close', listener: (ev: { data: unknown }) => void) {
      if (event === 'message') listenersB.delete(listener)
    },
    start() {},
    close() {}
  }
  return { portA, portB }
}

describe('M1-C Desktop NoCloud, Custom Cloud Config, RigSim isolation, Network Probe & License Bundle', () => {
  it('defaults demo mode to offline NoCloud + rigsim, preserves official default ble + official cloud, and validates custom cloud port', () => {
    // 1. Demo default (zero env vars) -> offline + rigsim
    const demoDefault = resolveDesktopCloudConfig({
      packMode: 'demo',
      isPackaged: false,
      env: {}
    })
    expect(demoDefault.cloudMode).toBe('offline')
    expect(demoDefault.adapter).toBe('rigsim')
    expect(demoDefault.state.capabilities).toEqual({
      oauthLogin: false,
      fitUpload: false,
      plannedWorkoutsSync: false,
      embeddedWeb: false,
      updateCheck: false,
      squad: false,
      voiceAssistant: false,
      rigsimAutoConnect: true
    })

    // 2. Official default -> official cloud + ble (NEVER auto-selects rigsim)
    const officialDefault = resolveDesktopCloudConfig({
      packMode: 'official',
      isPackaged: false,
      env: {}
    })
    expect(officialDefault.cloudMode).toBe('official')
    expect(officialDefault.adapter).toBe('ble')
    expect(officialDefault.state.capabilities.oauthLogin).toBe(true)
    expect(officialDefault.state.capabilities.rigsimAutoConnect).toBe(false)

    // 3. Packaged official ignores dev CYCLESTOP_ADAPTER=rigsim/fake overrides
    const packagedOfficial = resolveDesktopCloudConfig({
      packMode: 'official',
      isPackaged: true,
      env: { CYCLESTOP_ADAPTER: 'rigsim', CYCLESTOP_CLOUD_MODE: 'offline' }
    })
    expect(packagedOfficial.adapter).toBe('ble')
    expect(packagedOfficial.cloudMode).toBe('official')

    // 4. Valid custom cloud config enables ONLY explicit PKCE/FIT/planned-workout ports
    const customJson = JSON.stringify({
      issuerOrigin: 'https://example.org',
      apiOrigin: 'https://example.org',
      clientId: 'community-desktop-client',
      redirectUri: 'http://127.0.0.1:49210/oauth/callback',
      scopes: ['read:profile', 'write:activities', 'read:workouts'],
      fitUploadEnabled: true,
      plannedWorkoutsSyncEnabled: true
    })
    const customResolved = resolveDesktopCloudConfig({
      packMode: 'demo',
      isPackaged: false,
      env: { CYCLESTOP_CLOUD_CONFIG_JSON: customJson }
    })
    expect(customResolved.cloudMode).toBe('custom')
    expect(customResolved.state.capabilities.oauthLogin).toBe(true)
    expect(customResolved.state.capabilities.fitUpload).toBe(true)
    expect(customResolved.state.capabilities.plannedWorkoutsSync).toBe(true)
    expect(customResolved.state.capabilities.embeddedWeb).toBe(false)
    expect(customResolved.state.capabilities.updateCheck).toBe(false)
    expect(customResolved.state.customCloudSummary?.clientId).toBe('community-desktop-client')

    // 5. Incomplete / invalid custom cloud config fails closed to offline (never falls back to official)
    expect(parseCustomCloudConfig('{"issuerOrigin":"http://example.org"}')).toBeNull()
    expect(
      parseCustomCloudConfig({
        issuerOrigin: 'https://example.org',
        apiOrigin: 'https://example.org',
        clientId: 'bad client id with spaces',
        redirectUri: 'http://127.0.0.1/cb',
        scopes: ['read:profile']
      })
    ).toBeNull()
    const invalidFallback = resolveDesktopCloudConfig({
      packMode: 'demo',
      isPackaged: false,
      env: { CYCLESTOP_CLOUD_CONFIG_JSON: '{"issuerOrigin":"https://broken.example"}' }
    })
    expect(invalidFallback.cloudMode).toBe('offline')
    expect(invalidFallback.customCloud).toBeNull()
  })

  it('executes offline demo host boot with ZERO outbound network calls (fetch/http/https/net/tls probe = 0)', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const httpSpy = vi.spyOn(http, 'request')
    const httpsSpy = vi.spyOn(https, 'request')
    const netSpy = vi.spyOn(net, 'connect')
    const tlsSpy = vi.spyOn(tls, 'connect')

    const work = await mkdtemp(join(tmpdir(), 'cs-m1c-offline-probe-'))
    try {
      const stagedDir = join(work, 'out', 'open-packs')
      stageOpenPacksToOut({ packMode: 'demo', outOpenPacksDir: stagedDir })

      // Verify bundled licenses in out/open-packs/licenses/
      const licensesDir = join(stagedDir, 'licenses')
      expect(existsSync(join(licensesDir, 'LICENSE'))).toBe(true)
      expect(existsSync(join(licensesDir, 'NOTICE'))).toBe(true)
      expect(existsSync(join(licensesDir, 'THIRD_PARTY_NOTICES.generated.txt'))).toBe(true)
      if (existsSync(join(DESKTOP_DIR, 'node_modules/electron/dist/LICENSE'))) {
        expect(existsSync(join(licensesDir, 'LICENSE.electron.txt'))).toBe(true)
      }
      if (existsSync(join(DESKTOP_DIR, 'node_modules/electron/dist/LICENSES.chromium.html'))) {
        expect(existsSync(join(licensesDir, 'LICENSES.chromium.html'))).toBe(true)
      }

      const host = await OpenPacksHostService.create({
        openPacksDir: stagedDir,
        localPacksRoot: join(work, 'packs', 'local'),
        mode: 'demo'
      })
      const segCatalog = await loadSegmentCatalogWithOpenPacks({
        officialDirectory: join(work, 'absent-official-segments'),
        openPackSegments: host.getSegments(),
        packMode: 'demo'
      })
      const emptyWorkouts = CatalogService.empty()
      const demoWorkouts = CatalogService.demoDefault()

      expect(host.getSnapshot().packs).toHaveLength(5)
      expect(segCatalog.query().map(s => s.id).sort()).toEqual([
        'csp-synth-alpine-hairpins',
        'csp-synth-short-climb'
      ])
      expect(emptyWorkouts.activeMetadata().workoutCount).toBe(0)
      expect(demoWorkouts.activeMetadata().workoutCount).toBe(1)
      expect(demoWorkouts.get('demo-erg-basics')?.executionDefaults.controlMode).toBe('ERG')

      // Strict 0-network-call guarantee
      expect(fetchSpy).toHaveBeenCalledTimes(0)
      expect(httpSpy).toHaveBeenCalledTimes(0)
      expect(httpsSpy).toHaveBeenCalledTimes(0)
      expect(netSpy).toHaveBeenCalledTimes(0)
      expect(tlsSpy).toHaveBeenCalledTimes(0)
    } finally {
      fetchSpy.mockRestore()
      httpSpy.mockRestore()
      httpsSpy.mockRestore()
      netSpy.mockRestore()
      tlsSpy.mockRestore()
      await rm(work, { recursive: true, force: true })
    }
  })

  it('enforces rigsim/ble strict mutual exclusion in RuntimeWorkerController and validates CYCLEKIT_BLE_MAX_ERG_WATTS', async () => {
    // 1. Env sanitizer forwards valid CYCLEKIT_BLE_MAX_ERG_WATTS and fails closed on invalid floats
    const envOk = buildSanitizedWorkerEnv({ CYCLEKIT_BLE_MAX_ERG_WATTS: '400' }, undefined, { isPackaged: true })
    expect(envOk.CYCLEKIT_BLE_MAX_ERG_WATTS).toBe('400')
    expect(() => buildSanitizedWorkerEnv({ CYCLEKIT_BLE_MAX_ERG_WATTS: '400.5' })).toThrow('INVALID_SAFETY_LIMIT')

    // 2. RuntimeWorkerController enforces rigsim isolation vs physical BLE
    const calls: Array<{ method: string; payload: string }> = []
    const mockAddon: CycleKitNativeAddon = {
      addonInfo: () => ({
        runtimeVersion: '0.9.0',
        apiSchemaVersion: 1,
        configSchemaVersion: 2,
        platform: process.platform,
        arch: process.arch,
        antPlusSupported: false
      }),
      CycleKitNativeHost: class {
        async init(optionsJson: string) {
          calls.push({ method: 'init', payload: optionsJson })
          return JSON.stringify({ ready: true, runtime_api_schema_version: 1, runtime_version: '0.9.0' })
        }
        async ping() {
          return 'pong'
        }
        async health() {
          return JSON.stringify({ ready: true })
        }
        async command(method: string, payloadJson: string) {
          calls.push({ method, payload: payloadJson })
          return JSON.stringify({ ok: true, method })
        }
        async shutdown() {
          return JSON.stringify({ safe: true })
        }
        setPushCallback() {}
      }
    }

    const { portA, portB } = makeFakePortPair()
    new RuntimeWorkerController({
      port: portB,
      addon: mockAddon,
      allowAddonOverride: true
    })

    const sendRpc = (id: string, method: string, params?: Record<string, unknown>) =>
      new Promise<{ ok: boolean; result?: unknown; error?: { code: string } }>(resolveRpc => {
        const onMsg = (ev: { data: unknown }) => {
          const msg = ev.data as { kind?: string; id?: string; ok?: boolean; result?: unknown; error?: { code: string } }
          if (msg.kind === 'response' && msg.id === id) {
            portA.off('message', onMsg)
            resolveRpc({ ok: Boolean(msg.ok), result: msg.result, error: msg.error })
          }
        }
        portA.on('message', onMsg)
        portA.postMessage({ kind: 'request', id, method, params })
      })

    // Initialize with adapter='ble' -> rigsim.* and rigsim:* device_id MUST be rejected!
    const initBle = await sendRpc('1', 'runtime.init', { configPath: 'config/cyclekit-runtime.json', adapter: 'ble' })
    expect(initBle.ok).toBe(true)
    const rigsimOnBle = await sendRpc('2', 'rigsim.auto_connect', { include_hr: true })
    expect(rigsimOnBle.ok).toBe(false)
    expect(rigsimOnBle.error?.code).toBe('RIGSIM_NOT_ACTIVE')
    const rigsimIdOnBle = await sendRpc('3', 'devices.connect', {
      kind: 'trainer',
      device_id: 'rigsim:ftms-trainer-01'
    })
    expect(rigsimIdOnBle.ok).toBe(false)
    expect(rigsimIdOnBle.error?.code).toBe('RIGSIM_DEVICE_ID_FORBIDDEN_ON_BLE')

    // Initialize with adapter='rigsim' -> rigsim.auto_connect forwards cleanly
    const initRigsim = await sendRpc('4', 'runtime.init', {
      configPath: 'config/cyclekit-runtime.json',
      adapter: 'rigsim',
      rigsimOptions: { seed: 1, isPedaling: true, cadenceRpm: 85 }
    })
    expect(initRigsim.ok).toBe(true)
    const autoConn = await sendRpc('5', 'rigsim.auto_connect', { include_hr: true })
    expect(autoConn.ok).toBe(true)
    expect(calls.some(c => c.method === 'rigsim.auto_connect' && c.payload.includes('"include_hr":true'))).toBe(true)
  })
})
