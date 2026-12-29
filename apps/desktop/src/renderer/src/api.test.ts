import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { afterEach, describe, expect, test, vi } from 'vitest'
import {
  ALPINE_LAKESIDE_ROUTE_IDENTITY,
  type SquadErrorCode
} from '../../shared/squadContracts'
import { SquadProtocolError } from '../../main/squadChannel'
import { toSquadIpcError } from '../../main/squadService'
import { formatSquadErrorMessage, parseSquadError, squadCreate, squadInspect, squadJoin } from './api'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('Renderer transport isolation', () => {
  test('Renderer and preload contain no Runtime token, port, direct HTTP, fetch, or EventSource fallback', async () => {
    const renderer = await Promise.all([
      'api.ts', 'main.tsx', 'App.tsx', 'sessionLifecycle.ts', 'workoutCatalog.ts',
      'ActivityPage.tsx', 'AgentPanel.tsx', 'activity/ActivityViewport.tsx', 'activity/telemetryStore.ts',
      'components/accountFacts.ts', 'components/TopBarAccount.tsx', 'components/HistoryPage.tsx', 'components/SettingsModal.tsx'
    ].map((name) => readFile(resolve(import.meta.dirname, name), 'utf8')))
    const preload = await readFile(resolve(import.meta.dirname, '../../preload/index.ts'), 'utf8')
    const source = [...renderer, preload].join('\n')
    expect(source).not.toMatch(/RuntimeApi|runtimeConnection|baseUrl|Bearer|Authorization|EventSource/)
    expect(source).not.toMatch(/\bfetch\s*\(/)
    expect(source).not.toMatch(/\btoken\b/i)
    expect(source).not.toContain('/activities/')
  })

  test('preload exports concrete typed operations and no generic request primitive', async () => {
    const preload = await readFile(resolve(import.meta.dirname, '../../preload/index.ts'), 'utf8')
    for (const operation of [
      'catalogQuery', 'catalogGet', 'catalogStatus', 'catalogSync', 'onCatalogUpdated', 'onCatalogStatus', 'activityWorkout', 'snapshot', 'deviceManagementState', 'scanDevices', 'connectDevice', 'createActivity',
      'disconnectDevice', 'retryClearBinding', 'retrySaveBinding',
      'clearOfflineHint', 'openExternalTarget', 'profileGet', 'profileRefresh', 'onProfileState',
      'preferencesGet', 'preferencesUpdate', 'historyList', 'historyGet', 'onHistoryUpdated', 'onHistoryPersistError',
      'setIntensity', 'setMode', 'pause', 'resume', 'skip', 'end', 'activityResult',
      'squadSetReady', 'squadUpsertPacer', 'squadKick', 'squadStartRide', 'squadHostSceneReady',
      'onSquadRideStarted', 'onSquadCountdown', 'onSquadKicked'
    ]) expect(preload).toContain(operation)
    expect(preload).not.toContain('runtime:connection')
    expect(preload).not.toContain('devices:save-binding')
  })

  test('formats new squad staging error codes clearly', () => {
    expect(parseSquadError(Object.assign(new Error('err'), { code: 'NOT_HOST' }))).toMatchObject({
      code: 'NOT_HOST',
      message: '仅房主可执行此操作。'
    })
    expect(parseSquadError(Object.assign(new Error('err'), { code: 'NOT_ALL_READY' }))).toMatchObject({
      code: 'NOT_ALL_READY',
      message: '仍有队友未就位，无法发车。'
    })
    expect(parseSquadError(Object.assign(new Error('err'), { code: 'PACER_NOT_ALLOWED' }))).toMatchObject({
      code: 'PACER_NOT_ALLOWED',
      message: '当前路线暂不支持配速兔子。'
    })
    expect(formatSquadErrorMessage('PROTOCOL_UNSUPPORTED')).toBe(
      '当前客户端版本与小队服务端协议不兼容，请升级 CycleStop。'
    )
    expect(formatSquadErrorMessage('PROTOCOL_UNSUPPORTED')).not.toContain('CycleKit')
  })

  test('preserves exact SquadErrorCode and retryAfterSec across simulated Electron IPC stripping for create/join/inspect', async () => {
    // Simulate Electron ipcMain.handle -> ipcRenderer.invoke: strips ALL custom properties on Error!
    const simulateElectronIpc = (channel: string, mainError: unknown): Error => {
      const ipcError = toSquadIpcError(mainError)
      return new Error(`Error invoking remote method '${channel}': ${ipcError.name}: ${ipcError.message}`)
    }

    const cases: Array<{
      code: SquadErrorCode
      rawMsg: string
      retryAfterSec?: number | null
      expectedSubstring: string
      mustNotBeNetworkError: boolean
    }> = [
      {
        code: 'INVALID_FRAME',
        rawMsg: "Unrecognized key(s) in object: 'trainerReady', 'rideKind'",
        expectedSubstring: '无法识别当前请求格式',
        mustNotBeNetworkError: true
      },
      {
        code: 'AUTH_REQUIRED',
        rawMsg: 'Sign in required',
        expectedSubstring: '请先登录',
        mustNotBeNetworkError: true
      },
      {
        code: 'AUTH_EXPIRED',
        rawMsg: 'HTTP 401 rejected',
        expectedSubstring: '登录状态已过期',
        mustNotBeNetworkError: true
      },
      {
        code: 'PROTOCOL_MISMATCH',
        rawMsg: 'Server expects protocol 2',
        expectedSubstring: '协议版本不匹配',
        mustNotBeNetworkError: true
      },
      {
        code: 'PROTOCOL_UNSUPPORTED',
        rawMsg: 'Unsupported version',
        expectedSubstring: '协议不兼容',
        mustNotBeNetworkError: true
      },
      {
        code: 'NOT_HOST',
        rawMsg: 'Host only',
        expectedSubstring: '仅房主',
        mustNotBeNetworkError: true
      },
      {
        code: 'NOT_ALL_READY',
        rawMsg: 'Wait for peers',
        expectedSubstring: '仍有队友未就位',
        mustNotBeNetworkError: true
      },
      {
        code: 'PACER_NOT_ALLOWED',
        rawMsg: 'Pacers forbidden',
        expectedSubstring: '暂不支持配速兔子',
        mustNotBeNetworkError: true
      },
      {
        code: 'RATE_LIMITED',
        rawMsg: 'Slow down',
        retryAfterSec: 45,
        expectedSubstring: '45 秒后重试',
        mustNotBeNetworkError: true
      },
      {
        code: 'REQUEST_TIMEOUT',
        rawMsg: 'Squad request timed out (squad.create)',
        expectedSubstring: '响应超时',
        mustNotBeNetworkError: true
      },
      {
        code: 'DISCONNECTED',
        rawMsg: 'Connection closed (1006)',
        expectedSubstring: '连接已断开',
        mustNotBeNetworkError: true
      },
      {
        code: 'CONNECTION_FAILED',
        rawMsg: 'Squad WebSocket connection failed (ECONNREFUSED)',
        expectedSubstring: '网络连接失败',
        mustNotBeNetworkError: false
      }
    ]

    for (const item of cases) {
      const stripped = simulateElectronIpc(
        'squad:create',
        new SquadProtocolError(item.code, item.rawMsg, item.retryAfterSec ?? null)
      )
      // Verify Electron IPC simulation really stripped custom properties
      expect((stripped as unknown as Record<string, unknown>).code).toBeUndefined()

      vi.stubGlobal('window', {
        cycleStopDesktop: {
          squadCreate: vi.fn().mockRejectedValue(stripped),
          squadInspect: vi.fn().mockRejectedValue(stripped),
          squadJoin: vi.fn().mockRejectedValue(stripped),
          squadLeave: vi.fn().mockResolvedValue({})
        }
      })

      for (const invoke of [
        () => squadCreate({ ...ALPINE_LAKESIDE_ROUTE_IDENTITY, trainerReady: false, rideKind: 'segment_sim' }),
        () => squadInspect('849201'),
        () => squadJoin({ roomCode: '849201', contentHash: ALPINE_LAKESIDE_ROUTE_IDENTITY.contentHash })
      ]) {
        let caught: unknown = null
        try {
          await invoke()
        } catch (err) {
          caught = err
        }
        expect(caught).toBeInstanceOf(Error)
        expect((caught as { code?: unknown }).code).toBe(item.code)
        expect((caught as { retryAfterSec?: unknown }).retryAfterSec).toBe(item.retryAfterSec ?? null)

        const parsed = parseSquadError(caught)
        expect(parsed.code).toBe(item.code)
        expect(parsed.retryAfterSec).toBe(item.retryAfterSec ?? null)
        expect(parsed.message).toContain(item.expectedSubstring)
        if (item.mustNotBeNetworkError) {
          expect(parsed.message).not.toContain('网络连接失败')
        }
      }
    }

    // Raw TIMEOUT alias & unknown real network error fallback
    expect(parseSquadError(new Error('TIMEOUT: server stalled'))).toMatchObject({
      code: 'REQUEST_TIMEOUT',
      message: formatSquadErrorMessage('REQUEST_TIMEOUT')
    })
    expect(parseSquadError(new Error('net::ERR_INTERNET_DISCONNECTED'))).toMatchObject({
      code: 'NETWORK_ERROR',
      message: '网络连接失败，请检查网络后重试。'
    })
  })

  test('Renderer returns only the Host-issued opaque generation on Desktop fallback', async () => {
    const renderer = await readFile(resolve(import.meta.dirname, 'main.tsx'), 'utf8')
    expect(renderer).toContain('runtimeGenerationId: statusRef.current.runtimeGenerationId')
    expect(renderer).not.toMatch(/runtimeGenerationId:\s*crypto\.randomUUID/)
  })
})
