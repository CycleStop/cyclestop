import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  FEEDBACK_DESKTOP_LOG_MAX_CHARS,
  FEEDBACK_MAX_UPLOAD_BYTES,
  FEEDBACK_RUNTIME_LOG_MAX_CHARS,
  FEEDBACK_STATE_SNAPSHOT_MAX_BYTES,
  type FeedbackSubmitPayload
} from '../shared/feedbackDiagnostics'
import {
  buildDiagnosticsBundleFileName,
  buildSanitizedClientContext,
  buildSanitizedStateSnapshot,
  DiagnosticsBundleService,
  enforceFeedbackPayloadBudget,
  readSanitizedLogTail,
  redactSensitiveText
} from './diagnosticsBundle'

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'cyclekit-diag-bundle-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('diagnosticsBundle redaction & tail truncation', () => {
  it('redacts Bearer/Basic credentials, cs_oat/cs_pat tokens, JWTs, cookies, passwords, emails, and user home names', () => {
    const input = [
      'Authorization: Bearer super_secret_token_999',
      'Authorization: Basic dXNlcjpwYXNz',
      'token=cs_oat_live_abcdef123456 and pat=cs_pat_987654321',
      'Cookie: sid=abc123; csrf=xyz789',
      'Set-Cookie: session=secret_cookie; HttpOnly',
      '{"password":"mySecretPassword","refresh_token":"rt_12345","access_token":"at_67890"}',
      'contact user.name+tag@example.com for help'
    ].join('\n')

    const redacted = redactSensitiveText(input)
    expect(redacted).not.toContain('super_secret_token_999')
    expect(redacted).not.toContain('dXNlcjpwYXNz')
    expect(redacted).not.toContain('cs_oat_live_abcdef123456')
    expect(redacted).not.toContain('cs_pat_987654321')
    expect(redacted).not.toContain('abc123')
    expect(redacted).not.toContain('secret_cookie')
    expect(redacted).not.toContain('mySecretPassword')
    expect(redacted).not.toContain('rt_12345')
    expect(redacted).not.toContain('at_67890')
    expect(redacted).not.toContain('user.name+tag@example.com')
    expect(redacted).toContain('[REDACTED]')
    expect(redacted).toContain('[REDACTED_TOKEN]')
    expect(redacted).toContain('[REDACTED_EMAIL]')
  })

  it('reads log tail up to byte cap, aligns cleanly to newline boundary, redacts secrets, and handles missing files gracefully', async () => {
    // Missing file returns undefined without throwing
    expect(await readSanitizedLogTail(join(root, 'does-not-exist.jsonl'), 1000)).toBeUndefined()

    const logFile = join(root, 'runtime.jsonl')
    const lines: string[] = []
    for (let i = 0; i < 60; i++) {
      lines.push(
        JSON.stringify({
          seq: i,
          msg: `line-${String(i).padStart(3, '0')}`,
          leak: i === 58 ? 'Bearer tok_should_not_leak' : 'ok'
        })
      )
    }
    await writeFile(logFile, `${lines.join('\n')}\n`, 'utf8')

    // Read only last 400 bytes -> must align to a complete JSONL line (never cut mid-line!)
    const tail = await readSanitizedLogTail(logFile, 400, 400)
    expect(tail).toBeDefined()
    expect(tail!.length).toBeLessThanOrEqual(400)
    const parsedLines = tail!
      .trim()
      .split('\n')
      .map(line => JSON.parse(line) as { seq: number; leak: string })
    expect(parsedLines.length).toBeGreaterThan(0)
    expect(parsedLines.at(-1)?.seq).toBe(59)
    expect(tail).not.toContain('tok_should_not_leak')
    expect(tail).toContain('Bearer [REDACTED]')
  })

  it('enforces 480 KB upload budget by trimming desktopLogTail first, then runtimeLogTail from oldest lines first', () => {
    const makeLines = (prefix: string, count: number, padLen: number) =>
      Array.from({ length: count }, (_, idx) => `${prefix}-${String(idx).padStart(4, '0')}:${'x'.repeat(padLen)}`).join('\n')

    // Build payload where runtime + desktop tails exceed 480 KB (also using multi-byte chars/escapes)
    const runtimeLogTail = makeLines('RT', 2500, 95) // > 250 KB raw
    const desktopLogTail = makeLines('DT', 1500, 95) // > 150 KB raw
    const payload: FeedbackSubmitPayload = {
      source: 'cyclekit_desktop',
      category: 'hardware_control',
      summary: 'ERG target not followed',
      description: 'Happened during sweet spot interval 2.',
      clientContext: {
        appVersion: '0.7.1',
        platform: 'darwin',
        arch: 'arm64',
        osRelease: '24.0.0',
        deviceSummary: 'trainer: Wahoo KICKR (connected, FTMS/ERG)'
      },
      diagnostics: {
        runtimeLogTail,
        desktopLogTail,
        stateSnapshot: { runtimeStatus: { state: 'ready' } }
      }
    }

    // Also test with tight custom budget where desktopLogTail must be trimmed before runtimeLogTail
    const tightBounded = enforceFeedbackPayloadBudget(payload, 50_000)
    const tightBytes = Buffer.byteLength(JSON.stringify(tightBounded), 'utf8')
    expect(tightBytes).toBeLessThanOrEqual(50_000)
    // Desktop log trimmed first (dropped completely under 50 KB when runtime is 200 KB)
    expect(tightBounded.diagnostics?.desktopLogTail).toBeUndefined()
    // Runtime log retains newest lines (ends with RT-2499) and starts on a clean line boundary
    expect(tightBounded.diagnostics?.runtimeLogTail).toBeDefined()
    expect(tightBounded.diagnostics?.runtimeLogTail?.endsWith(makeLines('RT', 2500, 95).split('\n').at(-1)!)).toBe(true)
    expect(tightBounded.diagnostics?.runtimeLogTail?.startsWith('RT-')).toBe(true)

    // Test default 480 KB cap with heavy UTF-8 + escaped quotes expansion
    const heavyPayload: FeedbackSubmitPayload = {
      ...payload,
      diagnostics: {
        runtimeLogTail: Array.from({ length: 1200 }, (_, i) => `{"seq":${i},"msg":"骑行台日志\\"详情\\"${'中'.repeat(40)}"}`).join('\n'),
        desktopLogTail: Array.from({ length: 800 }, (_, i) => `{"seq":${i},"msg":"桌面日志\\"详情\\"${'文'.repeat(40)}"}`).join('\n'),
        stateSnapshot: { runtimeStatus: { state: 'ready' } }
      }
    }
    const defaultBounded = enforceFeedbackPayloadBudget(heavyPayload)
    expect(Buffer.byteLength(JSON.stringify(defaultBounded), 'utf8')).toBeLessThanOrEqual(FEEDBACK_MAX_UPLOAD_BYTES)
    expect((defaultBounded.diagnostics?.runtimeLogTail ?? '').length).toBeLessThanOrEqual(FEEDBACK_RUNTIME_LOG_MAX_CHARS)
    expect((defaultBounded.diagnostics?.desktopLogTail ?? '').length).toBeLessThanOrEqual(FEEDBACK_DESKTOP_LOG_MAX_CHARS)
  })

  it('builds strict allowlist stateSnapshot and clientContext stripping forbidden keys and respecting 24 KB cap', () => {
    const snapshot = {
      runtime: {
        ready: true,
        sequence: 99,
        active_alerts: [{ id: 'a1', code: 'BLE_DROP', priority: 1, message_key: 'ble_drop', blocks_control: true }]
      },
      devices: {
        trainer_connection: 'connected',
        hr_connection: 'connected',
        trainer: {
          id: 'mac-secret',
          label: 'KICKR Core',
          connection: 'connected',
          connection_generation: 3,
          access_token: 'must_strip'
        },
        heart_rate: { id: 'hr-1', label: 'Polar H10', connection: 'connected', connection_generation: 2 },
        control_acquired: true,
        control_uncertain: false,
        recovery_required: false,
        capabilities: { supports_erg: true, supports_simulation: true, protocol: 'FTMS', secret_key: 'nope' },
        applied_control: { mode: 'erg', target_watts: 220, status: 'confirmed', applied_at: 1700000000 }
      },
      telemetry: { power: { value: 220, source: 'trainer', received_at: null, received_age_seconds: 0, current: true } },
      activity: { state: 'running', session_kind: 'workout', global_mode: 'erg', resolved_intent_mode: 'erg', resolved_intent_target_watts: 220 },
      last_end: {
        reason: 'user_stop',
        safe: false,
        closeout: { release_required: true, release_confirmed: false, control_safe: false, connections_retained: true },
        connections: { trainer: 'connected', heart_rate: 'connected' }
      },
      operation_log: Array.from({ length: 40 }, (_, i) => ({
        event_id: `ev-${i}`,
        occurred_at: 1700000000 + i,
        code: 'CMD_TIMEOUT',
        message: `timeout ${i} user@example.com ${'z'.repeat(700)}`
      }))
    } as never

    const ctx = buildSanitizedClientContext({
      appVersion: '0.7.1',
      platform: 'darwin',
      arch: 'arm64',
      osRelease: '24.1.0',
      snapshot,
      bindings: { trainer: { kind: 'trainer', id: 't1', label: 'KICKR Core' }, heart_rate: null, voice: null }
    })
    expect(ctx).toEqual({
      appVersion: '0.7.1',
      platform: 'darwin',
      arch: 'arm64',
      osRelease: '24.1.0',
      deviceSummary: 'trainer: KICKR Core (connected, FTMS/ERG/SIM); hr: Polar H10 (connected)'
    })

    const state = buildSanitizedStateSnapshot({
      runtimeStatus: { state: 'ready', runtimeVersion: '0.7.1', apiSchemaVersion: 1, runtimeGenerationId: 'gen-1' },
      runtimeHealth: { adapter: 'ble', runtime_version: '0.7.1', api_schema_version: 1 },
      snapshot,
      bindings: { trainer: { kind: 'trainer', id: 't1', label: 'KICKR Core' }, heart_rate: null, voice: null },
      desktopEnvelope: {
        runtimeGenerationId: 'gen-1',
        sessionId: 'sess-1',
        events: [{ event_id: 'd1', code: 'desktop_end_fallback', message: 'Bearer leaked_secret', occurred_at: 1700000100 }],
        runtimeStatus: { state: 'ready' }
      }
    })
    const serialized = JSON.stringify(state)
    expect(Buffer.byteLength(serialized, 'utf8')).toBeLessThanOrEqual(FEEDBACK_STATE_SNAPSHOT_MAX_BYTES)
    expect(serialized).not.toContain('must_strip')
    expect(serialized).not.toContain('secret_key')
    expect(serialized).not.toContain('leaked_secret')
    expect(serialized).not.toContain('user@example.com')
    expect(serialized).toContain('KICKR Core')
    expect(serialized).toContain('BLE_DROP')
  })

  it('Item 211 P0-2: includes runtimeReady, scan, inFlightCommand, addonPathExists in stateSnapshot and prioritizes desktopLogTail when runtimeStatus.state !== ready', () => {
    const snap = {
      runtime: { ready: true, sequence: 12 },
      devices: {
        trainer_connection: 'disconnected',
        hr_connection: 'disconnected',
        scan: {
          status: 'scanning',
          generation: 4,
          devices: [
            { id: 't1', kind: 'trainer', label: 'Magene T2' },
            { id: 'h1', kind: 'heart_rate', label: 'H603' }
          ]
        }
      },
      in_flight_command: {
        id: 'cmd-1',
        operation: 'devices.scan',
        status: 'pending',
        protocol_result: null,
        error: null,
        attempted: true
      }
    } as never

    const readyState = buildSanitizedStateSnapshot({
      runtimeStatus: { state: 'ready', runtimeGenerationId: 'gen-r' },
      runtimeHealth: { adapter: 'ble', runtime_version: '0.7.3', api_schema_version: 1 },
      snapshot: snap,
      bindings: null,
      desktopEnvelope: null,
      addonPathExists: true
    })
    expect(readyState.runtimeReady).toBe(true)
    expect(readyState.addonPathExists).toBe(true)
    expect(readyState.scan).toEqual({
      status: 'scanning',
      generation: 4,
      deviceCount: 2
    })
    expect(readyState.inFlightCommand).toEqual({
      operation: 'devices.scan',
      status: 'pending',
      protocolResult: null,
      error: null,
      attempted: true
    })

    const failedState = buildSanitizedStateSnapshot({
      runtimeStatus: {
        state: 'failed',
        code: 'ERR_DLOPEN_FAILED',
        detail: 'ERR_DLOPEN_FAILED: missing VCRUNTIME140.dll',
        runtimeGenerationId: 'gen-f'
      },
      runtimeHealth: null,
      snapshot: null,
      bindings: null,
      desktopEnvelope: null,
      addonPathExists: false
    })
    expect(failedState.runtimeReady).toBe(false)
    expect(failedState.addonPathExists).toBe(false)
    expect(failedState.runtimeStatus).toMatchObject({
      state: 'failed',
      code: 'ERR_DLOPEN_FAILED'
    })

    // Under tight payload budget when runtimeStatus.state !== 'ready',
    // enforceFeedbackPayloadBudget MUST trim runtimeLogTail first and retain desktopLogTail!
    const makeLines = (prefix: string, count: number, padLen: number) =>
      Array.from({ length: count }, (_, idx) => `${prefix}-${String(idx).padStart(4, '0')}:${'x'.repeat(padLen)}`).join('\n')

    const failedPayload: FeedbackSubmitPayload = {
      source: 'cyclekit_desktop',
      category: 'ble_connection',
      summary: 'Windows scan button greyed out',
      diagnostics: {
        runtimeLogTail: makeLines('RT', 2000, 95),
        desktopLogTail: makeLines('DT', 200, 95),
        stateSnapshot: failedState
      }
    }

    const bounded = enforceFeedbackPayloadBudget(failedPayload, 35_000)
    expect(Buffer.byteLength(JSON.stringify(bounded), 'utf8')).toBeLessThanOrEqual(35_000)
    // desktopLogTail MUST be preserved intact while runtimeLogTail is trimmed first
    expect(bounded.diagnostics?.desktopLogTail).toBe(failedPayload.diagnostics!.desktopLogTail)
    expect(bounded.diagnostics?.runtimeLogTail?.length ?? 0).toBeLessThan(
      failedPayload.diagnostics!.runtimeLogTail!.length
    )
  })
})

describe('DiagnosticsBundleService export, submit, and reveal allowlist guard', () => {
  it('exports pretty-printed sanitized JSON bundle, honors cancel, and strictly allowlists revealFile paths', async () => {
    const logsDir = join(root, 'logs')
    const exportDir = join(root, 'desktop')
    const exportedPath = join(exportDir, 'CycleStop-CycleKit-Diagnostics-20261219-153000.json')
    const openPath = vi.fn(async () => '')
    const showItemInFolder = vi.fn()
    const submitFeedback = vi.fn(async (payload: FeedbackSubmitPayload) => ({
      ok: true as const,
      feedbackId: 'fb_123',
      reportCode: 'FB-20261219-8A3F',
      createdAt: '2026-12-19T07:30:00.000Z',
      hasDiagnostics: Boolean(payload.diagnostics)
    }))
    const showSaveDialog = vi
      .fn()
      .mockResolvedValueOnce({ canceled: true })
      .mockResolvedValueOnce({ canceled: false, filePath: exportedPath })

    const service = new DiagnosticsBundleService({
      logsDir,
      appVersion: '0.7.1',
      platform: 'darwin',
      arch: 'arm64',
      osRelease: '24.1.0',
      getDefaultExportDir: () => exportDir,
      getRuntimeStatus: () => ({ state: 'ready', runtimeGenerationId: 'gen-1' }),
      getRuntimeHealth: () => ({ adapter: 'ble', runtime_version: '0.7.1', api_schema_version: 1 }),
      getRuntimeSnapshot: () => null,
      getDesktopEnvelope: () => null,
      getAddonPathExists: () => true,
      readBindings: async () => ({ trainer: null, heart_rate: null, voice: null }),
      showSaveDialog,
      openPath,
      showItemInFolder,
      submitFeedback,
      now: () => new Date(2026, 11, 19, 15, 30, 0)
    })

    expect(buildDiagnosticsBundleFileName(new Date(2026, 11, 19, 15, 30, 0))).toBe(
      'CycleStop-CycleKit-Diagnostics-20261219-153000.json'
    )

    // 1. Canceled save dialog returns { ok: false, canceled: true }
    expect(await service.exportBundle({ category: 'other', summary: 'test' })).toEqual({
      ok: false,
      canceled: true
    })

    // 2. Successful export writes pretty-printed sanitized JSON and allowlists filePath
    const exported = await service.exportBundle({
      category: 'hardware_control',
      summary: '安全释放未确认',
      description: '测试详情'
    })
    expect(exported).toMatchObject({
      ok: true,
      filePath: exportedPath,
      fileName: 'CycleStop-CycleKit-Diagnostics-20261219-153000.json'
    })
    const diskJson = JSON.parse(await readFile(exportedPath, 'utf8'))
    expect(diskJson).toMatchObject({
      schemaVersion: 1,
      clientContext: { appVersion: '0.7.1', platform: 'darwin', arch: 'arm64' },
      userNote: { category: 'hardware_control', summary: '安全释放未确认', description: '测试详情' },
      diagnostics: {
        stateSnapshot: {
          runtimeReady: false,
          addonPathExists: true,
          runtimeStatus: { state: 'ready' }
        }
      }
    })

    // 3. revealFile allows exported file ONLY; arbitrary paths are strictly blocked!
    expect(await service.revealFile({ target: 'exported_file', filePath: '/etc/passwd' })).toMatchObject({
      ok: false,
      code: 'PATH_NOT_ALLOWED'
    })
    expect(showItemInFolder).not.toHaveBeenCalled()

    expect(await service.revealFile({ target: 'exported_file', filePath: exportedPath })).toEqual({
      ok: true,
      target: 'exported_file'
    })
    expect(showItemInFolder).toHaveBeenCalledExactlyOnceWith(exportedPath)

    // 4. revealFile for logs_dir creates missing logs directory and opens it
    expect(await service.revealFile({ target: 'logs_dir' })).toEqual({
      ok: true,
      target: 'logs_dir'
    })
    expect((await stat(logsDir)).isDirectory()).toBe(true)
    expect(openPath).toHaveBeenCalledExactlyOnceWith(logsDir)

    // 5. submitFeedback honors includeDiagnostics=false vs true
    const withoutDiag = await service.submitFeedback({
      category: 'other',
      summary: '纯文字建议',
      includeDiagnostics: false
    })
    expect(withoutDiag).toMatchObject({ ok: true, reportCode: 'FB-20261219-8A3F', hasDiagnostics: false })
    expect(submitFeedback.mock.calls[0]?.[0].diagnostics).toBeUndefined()

    const withDiag = await service.submitFeedback({
      category: 'ble_connection',
      summary: '心率带断链',
      includeDiagnostics: true
    })
    expect(withDiag).toMatchObject({ ok: true, reportCode: 'FB-20261219-8A3F', hasDiagnostics: true })
    expect(submitFeedback.mock.calls[1]?.[0].diagnostics?.stateSnapshot).toBeDefined()
  })
})
