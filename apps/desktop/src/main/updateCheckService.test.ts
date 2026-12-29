import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createUpdateIpcHandlers } from './ipcHandlers'
import { PreferencesStore } from './preferencesStore'
import {
  UPDATE_MANUAL_DEBOUNCE_MS,
  UPDATE_REQUEST_TIMEOUT_MS,
  UPDATE_STARTUP_DELAY_MS,
  UpdateCheckService
} from './updateCheckService'

const DIST_ORIGIN = 'https://example.invalid'
const COMMIT_SHA = 'c'.repeat(40)
const SHA256 = 'd'.repeat(64)

function makeValidManifest(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    product: 'cyclestop-cyclekit',
    channel: 'beta',
    version: '0.6.3',
    buildNumber: '20261217.2',
    commitSha: COMMIT_SHA,
    publishedAt: '2026-12-17T12:00:00.000Z',
    releaseNotes: ['纯 Rust 引擎性能优化', '新增端内轻量更新检查'],
    artifacts: {
      'darwin-arm64': {
        status: 'available',
        version: '0.6.3',
        commitSha: COMMIT_SHA,
        publishedAt: '2026-12-17T12:00:00.000Z',
        fileName: 'CycleStop-CycleKit-0.6.3-arm64-test.dmg',
        format: 'dmg',
        url: `${DIST_ORIGIN}/cyclekit/releases/v0.6.3/CycleStop-CycleKit-0.6.3-arm64-test.dmg`,
        sizeBytes: 167_772_160,
        sha256: SHA256,
        minOsVersion: 'macOS 14.0 (Apple Silicon)',
        signingState: 'unsigned_preview'
      },
      'win32-x64': {
        status: 'coming_soon',
        format: 'nsis-exe',
        minOsVersion: 'Windows 10 (21H2+) / Windows 11 (x64)',
        note: '即将开放'
      }
    },
    ...overrides
  }
}

function okJsonResponse(payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { 'Content-Type': 'application/json' }
  })
}

afterEach(() => {
  vi.useRealTimers()
})

describe('UpdateCheckService', () => {
  it('delays startup auto-check by 10 seconds and detects newer SemVer release', async () => {
    vi.useFakeTimers()
    const fetchImpl = vi.fn(async () => okJsonResponse(makeValidManifest()))
    const publish = vi.fn()
    const logger = { info: vi.fn(), warn: vi.fn() }

    const svc = new UpdateCheckService({
      currentVersion: '0.6.2',
      platformTarget: 'darwin-arm64',
      distOrigin: DIST_ORIGIN,
      channel: 'beta',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      openDownloadPage: vi.fn(async () => {}),
      openExternalUrl: vi.fn(async () => {}),
      publish,
      logger
    })

    svc.scheduleStartupCheck()

    // Must not fire before 10 seconds
    await vi.advanceTimersByTimeAsync(UPDATE_STARTUP_DELAY_MS - 100)
    expect(fetchImpl).not.toHaveBeenCalled()

    // Fires at 10 seconds
    await vi.advanceTimersByTimeAsync(150)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(fetchImpl).toHaveBeenCalledWith(
      `${DIST_ORIGIN}/cyclekit/channels/beta/latest.json`,
      expect.objectContaining({ method: 'GET', cache: 'no-store' })
    )

    const state = await svc.getState()
    expect(state.status).toBe('update_available')
    expect(state.available?.version).toBe('0.6.3')
    expect(state.available?.sizeBytes).toBe(167_772_160)
    expect(state.available?.signingState).toBe('unsigned_preview')
    expect(state.available?.recommended).toBe(false)
    expect(publish).toHaveBeenCalled()
    svc.stop()
  })

  it('silently logs and stays idle on auto-check 5s timeout or offline failure, but reports error on manual check', async () => {
    vi.useFakeTimers()
    const fetchImpl = vi.fn((_url: string, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(init.signal?.reason ?? new DOMException('Timed out', 'TimeoutError'))
        })
      })
    })
    const publish = vi.fn()
    const logger = { info: vi.fn(), warn: vi.fn() }

    const svc = new UpdateCheckService({
      currentVersion: '0.6.2',
      platformTarget: 'darwin-arm64',
      distOrigin: DIST_ORIGIN,
      channel: 'beta',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      openDownloadPage: vi.fn(async () => {}),
      openExternalUrl: vi.fn(async () => {}),
      publish,
      logger
    })

    // 1. Auto check times out after 5s -> silent log, status stays 'idle', zero error publish
    svc.scheduleStartupCheck()
    await vi.advanceTimersByTimeAsync(UPDATE_STARTUP_DELAY_MS)
    await vi.advanceTimersByTimeAsync(UPDATE_REQUEST_TIMEOUT_MS + 50)

    const afterAuto = await svc.getState()
    expect(afterAuto.status).toBe('idle')
    expect(afterAuto.errorCode).toBeUndefined()
    expect(publish).not.toHaveBeenCalled()
    expect(logger.info).toHaveBeenCalledWith(
      'update.check_skipped',
      expect.objectContaining({ reason: 'TIMEOUT' })
    )

    // 2. Manual check times out -> transitions to status='error' with errorCode='TIMEOUT'
    const manualPromise = svc.checkNow()
    await vi.advanceTimersByTimeAsync(UPDATE_REQUEST_TIMEOUT_MS + 50)
    const afterManual = await manualPromise
    expect(afterManual.status).toBe('error')
    expect(afterManual.errorCode).toBe('TIMEOUT')
    svc.stop()
  })

  it('enforces 3-second manual check debounce and flags recommended when below minSupportedVersion', async () => {
    let now = 1_700_000_000_000
    const fetchImpl = vi.fn(async () =>
      okJsonResponse(makeValidManifest({ minSupportedVersion: '0.6.3' }))
    )

    const svc = new UpdateCheckService({
      currentVersion: '0.6.2',
      platformTarget: 'darwin-arm64',
      distOrigin: DIST_ORIGIN,
      channel: 'beta',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      openDownloadPage: vi.fn(async () => {}),
      openExternalUrl: vi.fn(async () => {}),
      nowMs: () => now
    })

    const first = await svc.checkNow()
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(first.status).toBe('update_available')
    expect(first.available?.recommended).toBe(true)

    // Within 3s debounce window -> does NOT refetch
    now += UPDATE_MANUAL_DEBOUNCE_MS - 500
    await svc.checkNow()
    expect(fetchImpl).toHaveBeenCalledTimes(1)

    // Past 3s debounce window -> fetches again
    now += 600
    await svc.checkNow()
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('reports up_to_date when remote version <= currentVersion or target platform is coming_soon', async () => {
    const svcSame = new UpdateCheckService({
      currentVersion: '0.6.3',
      platformTarget: 'darwin-arm64',
      distOrigin: DIST_ORIGIN,
      channel: 'beta',
      fetchImpl: vi.fn(async () => okJsonResponse(makeValidManifest())) as unknown as typeof fetch,
      openDownloadPage: vi.fn(async () => {}),
      openExternalUrl: vi.fn(async () => {})
    })
    const sameState = await svcSame.checkNow()
    expect(sameState.status).toBe('up_to_date')
    expect(sameState.available).toBeNull()

    const svcComingSoon = new UpdateCheckService({
      currentVersion: '0.6.2',
      platformTarget: 'win32-x64',
      distOrigin: DIST_ORIGIN,
      channel: 'beta',
      fetchImpl: vi.fn(async () => okJsonResponse(makeValidManifest())) as unknown as typeof fetch,
      openDownloadPage: vi.fn(async () => {}),
      openExternalUrl: vi.fn(async () => {})
    })
    const winState = await svcComingSoon.checkNow()
    expect(winState.status).toBe('up_to_date')
    expect(winState.available).toBeNull()
  })

  it('persists dismissedVersion across restarts via PreferencesStore', async () => {
    const root = await mkdtemp(join(tmpdir(), 'cyclekit-update-dismiss-'))
    try {
      const store1 = new PreferencesStore(root)
      const svc1 = new UpdateCheckService({
        currentVersion: '0.6.2',
        platformTarget: 'darwin-arm64',
        distOrigin: DIST_ORIGIN,
        channel: 'beta',
        fetchImpl: vi.fn(async () => okJsonResponse(makeValidManifest())) as unknown as typeof fetch,
        readDismissedVersion: async () => (await store1.get('guest')).dismissedUpdateVersion ?? null,
        writeDismissedVersion: async version => {
          await store1.update('guest', { dismissedUpdateVersion: version })
        },
        openDownloadPage: vi.fn(async () => {}),
        openExternalUrl: vi.fn(async () => {})
      })

      await svc1.checkNow()
      const dismissed = await svc1.dismissVersion('0.6.3')
      expect(dismissed.dismissedVersion).toBe('0.6.3')

      // Simulate restart with fresh PreferencesStore & UpdateCheckService
      const store2 = new PreferencesStore(root)
      const svc2 = new UpdateCheckService({
        currentVersion: '0.6.2',
        platformTarget: 'darwin-arm64',
        distOrigin: DIST_ORIGIN,
        channel: 'beta',
        fetchImpl: vi.fn(async () => okJsonResponse(makeValidManifest())) as unknown as typeof fetch,
        readDismissedVersion: async () => (await store2.get('guest')).dismissedUpdateVersion ?? null,
        writeDismissedVersion: async version => {
          await store2.update('guest', { dismissedUpdateVersion: version })
        },
        openDownloadPage: vi.fn(async () => {}),
        openExternalUrl: vi.fn(async () => {})
      })

      const restored = await svc2.getState()
      expect(restored.dismissedVersion).toBe('0.6.3')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('rejects untrusted direct download origins and opens only verified trusted URLs or whitelisted page', async () => {
    const openDownloadPage = vi.fn(async () => {})
    const openExternalUrl = vi.fn(async () => {})

    // 1. Untrusted origin in manifest artifact.url MUST be rejected as INVALID_MANIFEST and block direct download
    const evilManifest = makeValidManifest()
    evilManifest.artifacts['darwin-arm64'].url =
      'https://example.org/cyclekit/releases/v0.6.3/CycleStop-CycleKit-0.6.3-arm64-test.dmg'

    const svcEvil = new UpdateCheckService({
      currentVersion: '0.6.2',
      platformTarget: 'darwin-arm64',
      distOrigin: DIST_ORIGIN,
      channel: 'beta',
      fetchImpl: vi.fn(async () => okJsonResponse(evilManifest)) as unknown as typeof fetch,
      openDownloadPage,
      openExternalUrl
    })
    const evilState = await svcEvil.checkNow()
    expect(evilState.status).toBe('error')
    expect(evilState.errorCode).toBe('INVALID_MANIFEST')
    await expect(svcEvil.openDownload('direct')).rejects.toThrow('UPDATE_DOWNLOAD_UNAVAILABLE')
    expect(openExternalUrl).not.toHaveBeenCalled()

    // 2. Trusted origin allows both page and direct download, strictly using main-process verified URL
    const svcTrusted = new UpdateCheckService({
      currentVersion: '0.6.2',
      platformTarget: 'darwin-arm64',
      distOrigin: DIST_ORIGIN,
      channel: 'beta',
      fetchImpl: vi.fn(async () => okJsonResponse(makeValidManifest())) as unknown as typeof fetch,
      openDownloadPage,
      openExternalUrl
    })
    await svcTrusted.checkNow()
    await svcTrusted.openDownload('page')
    expect(openDownloadPage).toHaveBeenCalledTimes(1)

    await svcTrusted.openDownload('direct')
    expect(openExternalUrl).toHaveBeenCalledWith(
      `${DIST_ORIGIN}/cyclekit/releases/v0.6.3/CycleStop-CycleKit-0.6.3-arm64-test.dmg`
    )
  })

  it('strictly validates IPC payloads for update:dismiss-version and update:open-download', async () => {
    const handlers = createUpdateIpcHandlers({
      getState: vi.fn(async () => ({
        currentVersion: '0.6.2',
        platformTarget: 'darwin-arm64',
        channel: 'beta' as const,
        status: 'idle' as const,
        lastCheckedAt: null,
        dismissedVersion: null,
        available: null
      })),
      checkNow: vi.fn(),
      dismissVersion: vi.fn(async (version: string) => ({
        currentVersion: '0.6.2',
        platformTarget: 'darwin-arm64',
        channel: 'beta' as const,
        status: 'idle' as const,
        lastCheckedAt: null,
        dismissedVersion: version,
        available: null
      })),
      openDownload: vi.fn(async () => {})
    })

    await expect(handlers.dismissVersion('0.6.3')).resolves.toMatchObject({ dismissedVersion: '0.6.3' })
    expect(() => handlers.dismissVersion('v0.6.3')).toThrow('INVALID_UPDATE_VERSION')
    expect(() => handlers.dismissVersion('https://example.org')).toThrow('INVALID_UPDATE_VERSION')
    expect(() => handlers.dismissVersion(null)).toThrow('INVALID_UPDATE_VERSION')

    await expect(handlers.openDownload('page')).resolves.toBeUndefined()
    await expect(handlers.openDownload('direct')).resolves.toBeUndefined()
    expect(() => handlers.openDownload('https://example.org/app.dmg')).toThrow('INVALID_UPDATE_DOWNLOAD_MODE')
    expect(() => handlers.openDownload(123)).toThrow('INVALID_UPDATE_DOWNLOAD_MODE')
  })

  it('accepts -alpha. unsigned_preview manifests and rejects -alpha. artifacts claiming signed_notarized', async () => {
    const validAlpha = makeValidManifest({ version: '0.7.0' })
    validAlpha.artifacts['darwin-arm64'] = {
      ...validAlpha.artifacts['darwin-arm64'],
      version: '0.7.0',
      fileName: 'CycleStop-CycleKit-0.7.0-arm64-alpha.dmg',
      url: `${DIST_ORIGIN}/cyclekit/releases/v0.7.0/CycleStop-CycleKit-0.7.0-arm64-alpha.dmg`,
      signingState: 'unsigned_preview'
    }

    const svcAlpha = new UpdateCheckService({
      currentVersion: '0.6.2',
      platformTarget: 'darwin-arm64',
      distOrigin: DIST_ORIGIN,
      channel: 'beta',
      fetchImpl: vi.fn(async () => okJsonResponse(validAlpha)) as unknown as typeof fetch,
      openDownloadPage: vi.fn(async () => {}),
      openExternalUrl: vi.fn(async () => {})
    })
    const alphaState = await svcAlpha.checkNow()
    expect(alphaState.status).toBe('update_available')
    expect(alphaState.available?.fileName).toBe('CycleStop-CycleKit-0.7.0-arm64-alpha.dmg')
    expect(alphaState.available?.signingState).toBe('unsigned_preview')

    const fakeSignedAlpha = structuredClone(validAlpha)
    fakeSignedAlpha.artifacts['darwin-arm64'].signingState = 'signed_notarized'
    const svcFakeSigned = new UpdateCheckService({
      currentVersion: '0.6.2',
      platformTarget: 'darwin-arm64',
      distOrigin: DIST_ORIGIN,
      channel: 'beta',
      fetchImpl: vi.fn(async () => okJsonResponse(fakeSignedAlpha)) as unknown as typeof fetch,
      openDownloadPage: vi.fn(async () => {}),
      openExternalUrl: vi.fn(async () => {})
    })
    const fakeState = await svcFakeSigned.checkNow()
    expect(fakeState.status).toBe('error')
    expect(fakeState.errorCode).toBe('INVALID_MANIFEST')
  })
})
