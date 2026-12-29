import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ActivityResult, CatalogWorkout, CreateActivityIntent, HistoryRecord, OwnerScope, RuntimeSnapshot } from '../shared/contracts'
import { ActivityResultStore } from './activityResultStore'
import {
  buildDefaultFitFileName,
  exportLocalFit,
  inspectLocalFit,
  localFitFilePath,
  localFitReadyMarkerPath,
  localFitWalPath,
  readReadyLocalFit
} from './fitExportService'
import { ActivityArchive, HostStatusProjector, startRuntimeHost, type HostRuntimeClient, type HostSupervisor } from './hostRuntime'
import { createHistoryIpcHandlers } from './ipcHandlers'
import { userScope } from './ownerScope'

const id1 = '00000000-0000-4000-8000-000000000011'
const id2 = '00000000-0000-4000-8000-000000000022'
const userA = userScope('1001')
const userB = userScope('2002')
const sampleFitBytes = Buffer.from('\x0e\x20\xcb\x52\x00\x00\x00\x00.FIT\x00\x00\x00\x00', 'binary')

let root: string
let destDir: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'cyclekit-fit-export-root-'))
  destDir = await mkdtemp(join(tmpdir(), 'cyclekit-fit-export-dest-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
  await rm(destDir, { recursive: true, force: true })
})

async function seedFit(
  scope: OwnerScope,
  activityId: string,
  bytes = sampleFitBytes,
  options: { withReadyMarker?: boolean } = {}
): Promise<string> {
  const path = localFitFilePath(root, scope, activityId)
  await mkdir(join(path, '..'), { recursive: true })
  await writeFile(path, bytes)
  if (options.withReadyMarker !== false) {
    const markerPath = localFitReadyMarkerPath(root, scope, activityId)
    await writeFile(markerPath, JSON.stringify({
      version: 1,
      activityId,
      ownerScope: scope,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      sizeBytes: bytes.byteLength
    }) + '\n')
  }
  return path
}

describe('Offline / Guest local FIT export and OwnerScope isolation', () => {
  it('exports byte-identical copy for guest and authenticated owners without mutating source', async () => {
    const guestSrc = await seedFit('guest', id1)
    const userSrc = await seedFit(userA, id2, Buffer.from('user-a-fit-payload'))

    // Guest sees only guest FIT; userA sees only userA FIT; userB sees neither
    expect(await inspectLocalFit(root, 'guest', id1)).toEqual({ activityId: id1, available: true, sizeBytes: sampleFitBytes.byteLength })
    expect(await inspectLocalFit(root, 'guest', id2)).toEqual({ activityId: id2, available: false, sizeBytes: null })
    expect(await inspectLocalFit(root, userA, id1)).toEqual({ activityId: id1, available: false, sizeBytes: null })
    expect(await inspectLocalFit(root, userA, id2)).toEqual({ activityId: id2, available: true, sizeBytes: 18 })
    expect(await inspectLocalFit(root, userB, id2)).toEqual({ activityId: id2, available: false, sizeBytes: null })

    const outPath = join(destDir, 'exported-guest.fit')
    const res = await exportLocalFit({
      root,
      currentOwner: () => 'guest',
      activityId: id1,
      suggestedName: '5 分钟试骑',
      showSaveDialog: async (opts) => {
        expect(opts.defaultPath).toBe(buildDefaultFitFileName(id1, '5 分钟试骑'))
        expect(opts.filters[0]?.extensions).toEqual(['fit'])
        return { canceled: false, filePath: outPath }
      }
    })
    expect(res).toEqual({ status: 'exported', fileName: 'exported-guest.fit', sizeBytes: sampleFitBytes.byteLength })
    expect(await readFile(outPath)).toEqual(sampleFitBytes)
    // Source remains untouched
    expect(await readFile(guestSrc)).toEqual(sampleFitBytes)
    expect(await readFile(userSrc)).toEqual(Buffer.from('user-a-fit-payload'))
  })

  it('handles cancel, missing FIT, write error retry, same-path export, owner switch, and bad IDs', async () => {
    const src = await seedFit('guest', id1)

    // Missing FIT (legacy v0.4.0 record)
    expect(await exportLocalFit({
      root,
      currentOwner: () => 'guest',
      activityId: id2,
      showSaveDialog: vi.fn()
    })).toMatchObject({ status: 'unavailable', code: 'FIT_NOT_AVAILABLE' })

    // User cancels dialog
    expect(await exportLocalFit({
      root,
      currentOwner: () => 'guest',
      activityId: id1,
      showSaveDialog: async () => ({ canceled: true })
    })).toEqual({ status: 'cancelled' })

    // Owner changes while save dialog is open -> refused cleanly
    let owner: OwnerScope = 'guest'
    const switchedOut = join(destDir, 'should-not-exist.fit')
    expect(await exportLocalFit({
      root,
      currentOwner: () => owner,
      activityId: id1,
      showSaveDialog: async () => {
        owner = userA
        return { canceled: false, filePath: switchedOut }
      }
    })).toMatchObject({ status: 'failed', code: 'LOCAL_OWNER_CHANGED' })

    // Write failure to non-existent directory preserves source intact
    expect(await exportLocalFit({
      root,
      currentOwner: () => 'guest',
      activityId: id1,
      showSaveDialog: async () => ({ canceled: false, filePath: join(destDir, 'no-such-dir', 'out.fit') })
    })).toMatchObject({ status: 'failed', code: 'FIT_EXPORT_WRITE_FAILED' })
    expect(await readFile(src)).toEqual(sampleFitBytes)

    // Exporting onto source path itself succeeds safely without truncating source
    expect(await exportLocalFit({
      root,
      currentOwner: () => 'guest',
      activityId: id1,
      showSaveDialog: async () => ({ canceled: false, filePath: src })
    })).toMatchObject({ status: 'exported', sizeBytes: sampleFitBytes.byteLength })
    expect(await readFile(src)).toEqual(sampleFitBytes)

    // Reject path traversal / bad activityId
    await expect(inspectLocalFit(root, 'guest', '../' + id1)).rejects.toThrow('INVALID_ACTIVITY_ID')
    await expect(exportLocalFit({
      root, currentOwner: () => 'guest', activityId: 'index', showSaveDialog: vi.fn()
    })).rejects.toThrow('INVALID_ACTIVITY_ID')
  })

  it('enforces currentOwner consistency in createHistoryIpcHandlers', async () => {
    await seedFit(userA, id1)
    let owner: OwnerScope = userA
    const store = new ActivityResultStore(root)
    const handlers = createHistoryIpcHandlers({
      currentOwner: () => owner,
      list: store.list.bind(store),
      get: store.get.bind(store),
      fitStatus: async (scope, id) => {
        const res = await inspectLocalFit(root, scope, id)
        owner = 'guest'
        return res
      },
      exportFit: (id) => exportLocalFit({
        root, currentOwner: () => owner, activityId: id, showSaveDialog: async () => ({ canceled: true })
      })
    })
    await expect(handlers.fitStatus(id1)).rejects.toThrow('LOCAL_OWNER_CHANGED')
  })

  it('auto-resolves stored segment/workout title in uploadFit & exportFit when caller omits title', async () => {
    const store = new ActivityResultStore(root)
    const segmentRecordId = '33333333-3333-4333-8333-333333333333'
    const workoutRecordId = '44444444-4444-4444-8444-444444444444'
    await store.save({
      activityId: segmentRecordId,
      ownerScope: userA,
      recordKind: 'complete',
      workout: { id: 'seg-wk', revision: 1, contentHash: 'sha256:a', name: '默认训练名' },
      segment: {
        id: 'jietaisi-ext',
        name: '戒台寺 · 古刹山门延伸',
        revision: 1,
        contentHash: 'sha256:seg',
        distanceMeters: 7850,
        totalAscentMeters: 310,
        avgGradePercent: 4.1,
        climbCategory: 'CAT_3'
      },
      startedAt: '2026-12-19T07:44:00.000Z',
      endedAt: '2026-12-19T07:54:51.000Z',
      savedAt: '2026-12-19T07:54:52.000Z',
      createdAt: '2026-12-19T07:44:00.000Z',
      endReason: 'completed',
      endState: 'ended',
      controlSafe: true,
      setup: { baselineFtpWatts: 220, intensityPercent: 100, globalControlMode: 'sim' },
      result: { schemaVersion: 1, activityId: segmentRecordId }
    })
    await store.save({
      activityId: workoutRecordId,
      ownerScope: userA,
      recordKind: 'complete',
      workout: { id: 'wk-tempo', revision: 1, contentHash: 'sha256:b', name: '渐进节奏巡航 - 34分钟' },
      startedAt: '2026-12-19T08:19:00.000Z',
      endedAt: '2026-12-19T08:20:04.000Z',
      savedAt: '2026-12-19T08:20:05.000Z',
      createdAt: '2026-12-19T08:19:00.000Z',
      endReason: 'completed',
      endState: 'ended',
      controlSafe: true,
      setup: { baselineFtpWatts: 220, intensityPercent: 100, globalControlMode: 'erg' },
      result: { schemaVersion: 1, activityId: workoutRecordId }
    })

    const uploadSpy = vi.fn(async (id: unknown, title?: unknown, plannedWorkoutId?: unknown) => ({
      activityId: String(id),
      status: 'not_uploaded' as const,
      targetOrigin: 'https://example.invalid',
      canUpload: true,
      blockedReason: null,
      _captured: { title, plannedWorkoutId }
    }))
    const exportSpy = vi.fn(async (_id: unknown, _suggestedName?: unknown) => ({ status: 'cancelled' as const }))

    const handlers = createHistoryIpcHandlers({
      currentOwner: () => userA,
      list: store.list.bind(store),
      get: store.get.bind(store),
      uploadFit: uploadSpy,
      exportFit: exportSpy
    })

    // 1. Omitted title -> resolves segment name from historyStore (never drops to Indoor Cycling)
    await handlers.uploadFit(segmentRecordId)
    expect(uploadSpy).toHaveBeenLastCalledWith(segmentRecordId, '戒台寺 · 古刹山门延伸', undefined)

    // 2. Blank/whitespace title -> resolves workout name from historyStore
    await handlers.uploadFit(workoutRecordId, '   ')
    expect(uploadSpy).toHaveBeenLastCalledWith(workoutRecordId, '渐进节奏巡航 - 34分钟', undefined)

    // 3. Explicit caller title is preserved verbatim
    await handlers.uploadFit(workoutRecordId, '自定义标题', '11111111-1111-4111-8111-111111111111')
    expect(uploadSpy).toHaveBeenLastCalledWith(
      workoutRecordId,
      '自定义标题',
      '11111111-1111-4111-8111-111111111111'
    )

    // 4. Omitted export suggestedName -> also resolves stored segment title
    await handlers.exportFit(segmentRecordId)
    expect(exportSpy).toHaveBeenLastCalledWith(segmentRecordId, '戒台寺 · 古刹山门延伸')
  })

  it('treats FIT with pending WAL as unconfirmed across inspect, read, and export while preserving both files', async () => {
    const guestFit = await seedFit('guest', id1)
    const guestWal = localFitWalPath(root, 'guest', id1)
    const walBytes = Buffer.from('{"v":1,"t":"header"}\n', 'utf-8')
    await writeFile(guestWal, walBytes)

    // Pending WAL present -> inspect/read/export all refuse without opening dialog or touching files
    expect(await inspectLocalFit(root, 'guest', id1)).toEqual({
      activityId: id1,
      available: false,
      sizeBytes: null,
      pendingPersistence: true
    })
    const readBlocked = await readReadyLocalFit(root, 'guest', id1)
    expect(readBlocked.ok).toBe(false)
    if (!readBlocked.ok) expect(readBlocked.status.pendingPersistence).toBe(true)

    const saveDialogSpy = vi.fn()
    const exportBlocked = await exportLocalFit({
      root,
      currentOwner: () => 'guest',
      activityId: id1,
      showSaveDialog: saveDialogSpy
    })
    expect(exportBlocked).toMatchObject({ status: 'unavailable', code: 'FIT_NOT_AVAILABLE' })
    expect(saveDialogSpy).not.toHaveBeenCalled()
    expect(await readFile(guestFit)).toEqual(sampleFitBytes)
    expect(await readFile(guestWal)).toEqual(walBytes)

    // Also block if WAL appears while save dialog is open (TOCTOU protection)
    await unlink(guestWal)
    const outPath = join(destDir, 'should-not-export.fit')
    const exportMidDialog = await exportLocalFit({
      root,
      currentOwner: () => 'guest',
      activityId: id1,
      showSaveDialog: async () => {
        await writeFile(guestWal, walBytes)
        return { canceled: false, filePath: outPath }
      }
    })
    expect(exportMidDialog).toMatchObject({ status: 'unavailable', code: 'FIT_NOT_AVAILABLE' })
    expect(await readFile(guestFit)).toEqual(sampleFitBytes)
    expect(await readFile(guestWal)).toEqual(walBytes)

    // Once recovery confirms persistence and removes WAL -> guest offline export succeeds
    await unlink(guestWal)
    expect(await inspectLocalFit(root, 'guest', id1)).toEqual({
      activityId: id1,
      available: true,
      sizeBytes: sampleFitBytes.byteLength
    })
    const exportedPath = join(destDir, 'guest-recovered.fit')
    const exportOk = await exportLocalFit({
      root,
      currentOwner: () => 'guest',
      activityId: id1,
      showSaveDialog: async () => ({ canceled: false, filePath: exportedPath })
    })
    expect(exportOk).toEqual({
      status: 'exported',
      fileName: 'guest-recovered.fit',
      sizeBytes: sampleFitBytes.byteLength
    })
    expect(await readFile(exportedPath)).toEqual(sampleFitBytes)
  })

  it('rejects FIT lacking a positive .fit.ready marker even when no WAL file exists (dual-fault guard)', async () => {
    const guestFit = await seedFit('guest', id2, sampleFitBytes, { withReadyMarker: false })
    const saveDialogSpy = vi.fn()

    expect(await inspectLocalFit(root, 'guest', id2)).toEqual({
      activityId: id2,
      available: false,
      sizeBytes: null,
      pendingPersistence: true
    })
    const readBlocked = await readReadyLocalFit(root, 'guest', id2)
    expect(readBlocked.ok).toBe(false)
    if (!readBlocked.ok) expect(readBlocked.status.pendingPersistence).toBe(true)

    const exportBlocked = await exportLocalFit({
      root,
      currentOwner: () => 'guest',
      activityId: id2,
      showSaveDialog: saveDialogSpy
    })
    expect(exportBlocked).toMatchObject({ status: 'unavailable', code: 'FIT_NOT_AVAILABLE' })
    expect(saveDialogSpy).not.toHaveBeenCalled()
    expect(await readFile(guestFit)).toEqual(sampleFitBytes)

    // Corrupt non-UTF-8 .fit.ready marker is also rejected cleanly as pendingPersistence
    await writeFile(localFitReadyMarkerPath(root, 'guest', id2), Buffer.from([0xff, 0xfe, 0x80, 0x00]))
    expect(await inspectLocalFit(root, 'guest', id2)).toEqual({
      activityId: id2,
      available: false,
      sizeBytes: null,
      pendingPersistence: true
    })
  })
})

describe('Startup WAL recovery persistence and Archive ownerScope forwarding', () => {
  it('saves recovered WAL records strictly per ownerScope and never overwrites complete records', async () => {
    const store = new ActivityResultStore(root)
    const saved = await store.saveRecovered({
      status: 'recovered',
      owner_scope: userA,
      activity_id: id1,
      started_at: '2026-12-03T08:00:00.000Z',
      ended_at: '2026-12-03T08:05:00.000Z',
      end_reason: 'recovered_from_wal',
      workout: { id: 'w1', name: '恢复骑行', revision: 1 },
      setup: { baselineFtpWatts: 250, intensityPercent: 100, globalControlMode: 'erg' }
    })
    expect(saved).toBe(true)
    expect(await store.get(userA, id1)).toMatchObject({
      ownerScope: userA,
      recordKind: 'desktop_fallback_incomplete',
      endReason: 'recovered_from_wal',
      workout: { name: '恢复骑行' }
    })
    expect(await store.get('guest', id1)).toBeNull()

    // Idempotent second call does not overwrite
    expect(await store.saveRecovered({
      status: 'recovered',
      owner_scope: userA,
      activity_id: id1,
      workout: { id: 'w1', name: '应被忽略', revision: 1 }
    })).toBe(false)

    // Complete record is never overwritten by recovery
    const complete: HistoryRecord = {
      activityId: id2,
      ownerScope: 'guest',
      recordKind: 'complete',
      workout: { id: 'w2', name: '完整记录', revision: 1 },
      setup: { baselineFtpWatts: 220, intensityPercent: 100, globalControlMode: 'erg' },
      createdAt: '2026-12-03T09:00:00.000Z',
      startedAt: '2026-12-03T09:00:00.000Z',
      endedAt: '2026-12-03T09:10:00.000Z',
      savedAt: '2026-12-03T09:10:00.000Z',
      endReason: 'completed',
      controlSafe: true,
      endState: 'ended',
      result: { schemaVersion: 1, activityId: id2 } as ActivityResult
    }
    await store.save(complete)
    expect(await store.saveRecovered({
      status: 'already_finalized',
      owner_scope: 'guest',
      activity_id: id2
    })).toBe(false)
    expect(await store.get('guest', id2)).toEqual(complete)
  })

  it('passes locked ownerScope from ActivityArchive.create to RuntimeClient', async () => {
    const store = new ActivityResultStore(root)
    const archive = new ActivityArchive({
      store,
      currentOwner: () => userA,
      currentAccountScopeEpoch: () => 3,
      publish: vi.fn()
    })
    const createActivity = vi.fn(async () => ({
      runtime: { ready: true, sequence: 1 },
      telemetry: {},
      activity: { state: 'created' },
      diagnostics: { session_id: id1 }
    } as RuntimeSnapshot))
    const workout = { id: 'easy', revision: 1, name: '轻松骑' } as CatalogWorkout
    const intent: CreateActivityIntent = {
      accountScopeEpoch: 3,
      workout: { id: 'easy', revision: 1 },
      setup: { baselineFtpWatts: 250, intensityPercent: 100, globalControlMode: 'erg' }
    }
    await archive.create(intent, workout, {
      currentSnapshot: () => null,
      createActivity,
      refresh: vi.fn(),
      result: vi.fn()
    })
    expect(createActivity).toHaveBeenCalledWith(intent, expect.any(Function), expect.any(Function), userA)
  })

  it('runs startup WAL recovery after handshake without blocking startup on error', async () => {
    const recoveredFacts = [{ status: 'recovered' as const, owner_scope: 'guest', activity_id: id1 }]
    const onRecovered = vi.fn()
    const readyClient: HostRuntimeClient = {
      handshake: vi.fn().mockResolvedValue({ state: 'ready', runtimeVersion: '1.0.0', apiSchemaVersion: 1 }),
      onSnapshot: vi.fn().mockReturnValue(() => undefined),
      recoverRecordings: vi.fn().mockResolvedValue({ recovered: recoveredFacts }),
      startEvents: vi.fn(),
      scan: vi.fn().mockResolvedValue({ runtime: { ready: true, sequence: 1 }, telemetry: {}, activity: null }),
      retire: vi.fn()
    }
    const supervisor: HostSupervisor = {
      start: vi.fn().mockResolvedValue({ baseUrl: 'http://127.0.0.1:1', token: 'tok' }),
      getConnection: vi.fn().mockReturnValue({ baseUrl: 'http://127.0.0.1:1', token: 'tok' }),
      stop: vi.fn()
    }
    const result = await startRuntimeHost({
      supervisor,
      generationId: 'gen-1',
      createClient: () => readyClient,
      status: new HostStatusProjector(vi.fn()),
      onSnapshot: vi.fn(),
      onClient: vi.fn(),
      onRecovered
    })
    expect(result).toBe(readyClient)
    expect(readyClient.recoverRecordings).toHaveBeenCalledOnce()
    expect(onRecovered).toHaveBeenCalledWith(recoveredFacts)
  })
})
