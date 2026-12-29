import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ActivityResultStore } from './activityResultStore'
import { AccountHintStore } from './accountHintStore'
import { IdentityService } from './identityService'
import { ActivityArchive } from './hostRuntime'
import { parseCreateActivityIntent } from './ipcValidation'
import { createHistoryIpcHandlers } from './ipcHandlers'
import { ownerDirectory, resolveLocalOwner, userScope } from './ownerScope'
import type { ActivityResult, ActivityState, CatalogWorkout, CreateActivityIntent, HistoryRecord, OwnerScope, RuntimeSnapshot } from '../shared/contracts'

const id = '00000000-0000-4000-8000-000000000001'
const id2 = '00000000-0000-4000-8000-000000000002'
const endedAt = '2026-12-01T00:02:00Z'
const createdAt = '2026-12-01T00:00:00Z'
const workout = { id: 'easy', revision: 1, name: '轻松骑' } as CatalogWorkout
const intent: CreateActivityIntent = { accountScopeEpoch: 0, workout: { id: workout.id, revision: workout.revision }, setup: { baselineFtpWatts: 200, intensityPercent: 100, globalControlMode: 'erg' } }
const complete: ActivityResult = { activityId: id, schemaVersion: 1,
  timing: { startedAt: createdAt, endedAt, endReason: 'completed' }, closeout: { controlSafe: true } }
const entry = (activityId: string, ownerScope: OwnerScope, endedAtValue = endedAt): HistoryRecord => ({
  activityId, ownerScope, recordKind: 'complete', workout, setup: intent.setup, createdAt, startedAt: createdAt,
  endedAt: endedAtValue, savedAt: endedAtValue, endReason: 'completed', controlSafe: true,
  endState: 'ended', result: { ...complete, activityId }
})
const snapshot = (state: ActivityState, sessionId = id): RuntimeSnapshot => ({
  runtime: { ready: true, sequence: 1 }, telemetry: {}, activity: { state, end_reason: 'completed' }, diagnostics: { session_id: sessionId }
})

let root: string
let store: ActivityResultStore
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'cyclekit-history-')); store = new ActivityResultStore(root) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

it('atomically writes detail and newest-first index, serializes writes and paginates', async () => {
  const entries = Array.from({ length: 26 }, (_, i) => entry(id.slice(0, -2) + String(i).padStart(2, '0'), 'guest',
    new Date(Date.parse(endedAt) + i * 1000).toISOString()))
  await Promise.all(entries.map(record => store.save(record)))
  const fresh = new ActivityResultStore(root)
  const page = await fresh.list('guest')
  expect(page.items).toHaveLength(25)
  expect(page.items[0]?.activityId).toBe(entries[25]?.activityId)
  expect((await fresh.list('guest', page.nextCursor)).items).toMatchObject([{ activityId: entries[0]?.activityId }])
  expect(await fresh.get('guest', entries[0]?.activityId)).toEqual(entries[0])
  expect(JSON.parse(await readFile(join(root, 'guest', 'activity-results', 'index.json'), 'utf8'))).toHaveLength(26)
  for (const bad of ['../' + id, 'index', id + '.json', '/etc/passwd', null]) {
    await expect(fresh.get('guest', bad)).rejects.toThrow('INVALID_ACTIVITY_ID')
    await expect(fresh.list('guest', bad)).rejects.toThrow('INVALID_HISTORY_CURSOR')
  }
})

it.each(['logout', 'clearOfflineHint'] as const)('immediately scopes history back to guest after %s', async action => {
  const identity = new IdentityService({
    restore: async () => true, authorization: async () => 'Bearer synthetic', logout: async () => {},
    bootstrap: async () => ({ session: { status: 'READY' }, sites: { main: { access: true } }, user: { userId: '42', status: 'ACTIVE' } })
  }, () => {}, new AccountHintStore(root))
  await identity.check()
  const owner = userScope('42')
  await store.save(entry(id, owner))
  await store.save(entry(id2, 'guest'))
  const history = createHistoryIpcHandlers({
    currentOwner: () => resolveLocalOwner(identity.snapshot()), list: store.list.bind(store), get: store.get.bind(store)
  })
  expect(await history.list(undefined)).toMatchObject({ items: [{ activityId: id }] })
  expect(await history.get(id)).toMatchObject({ ownerScope: owner })
  expect(await history.get(id2)).toBeNull()
  if (action === 'clearOfflineHint') {
    identity.hostUnavailable()
    expect(await history.get(id)).toMatchObject({ ownerScope: owner })
  }
  const result = identity[action]()
  expect(await history.list(undefined)).toMatchObject({ items: [{ activityId: id2 }] })
  expect(await history.get(id)).toBeNull()
  await result
})

function archiveFixture(initial: OwnerScope, account?: Pick<IdentityService, 'snapshot'>) {
  let owner = initial
  const changeOwner = (scope: OwnerScope) => { owner = scope }
  const publish = vi.fn()
  const archive = new ActivityArchive({ store, currentOwner: () => account ? resolveLocalOwner(account.snapshot()) : owner,
    currentAccountScopeEpoch: () => account?.snapshot().epoch ?? 0, publish })
  const client = {
    currentSnapshot: () => null,
    createActivity: vi.fn(async () => snapshot('created')),
    refresh: vi.fn(async () => snapshot('created')),
    result: vi.fn(async () => complete)
  }
  return { archive, client, publish, changeOwner }
}

it.each(['logout', 'clearOfflineHint', 'restoreFromOffline', 'login'] as const)(
  'rejects a stale workout intent at Host admission after %s', async transition => {
    const identity = new IdentityService({
      restore: async () => true, authorization: async () => 'Bearer synthetic', logout: async () => {},
      bootstrap: async () => ({ session: { status: 'READY' }, sites: { main: { access: true } }, user: { userId: '42', status: 'ACTIVE' } })
    }, () => {}, new AccountHintStore(root))
    if (transition !== 'login') await identity.check()
    if (transition === 'clearOfflineHint' || transition === 'restoreFromOffline') identity.hostUnavailable()
    const epoch = identity.snapshot().epoch
    const stale = parseCreateActivityIntent({ ...intent, accountScopeEpoch: epoch,
      setup: { ...intent.setup, baselineFtpWatts: 270 } })
    const { archive, client } = archiveFixture('guest', identity)
    const transitionWork = transition === 'login' ? identity.completeInteractiveLogin(() => true)
      : transition === 'restoreFromOffline' ? identity.check() : identity[transition]()
    if (transition === 'login') await transitionWork
    expect(identity.snapshot().epoch).toBe(epoch + 1)
    await expect(archive.create(stale, workout, client)).rejects.toMatchObject({ code: 'ACCOUNT_SCOPE_CHANGED' })
    expect(client.createActivity).not.toHaveBeenCalled()
    expect(archive.activeActivityOwnerScope).toBeNull()
    await transitionWork
    const fresh = parseCreateActivityIntent({ ...intent, accountScopeEpoch: identity.snapshot().epoch })
    await archive.create(fresh, workout, client)
    const expectedScope = transition === 'login' || transition === 'restoreFromOffline' ? userScope('42') : 'guest'
    expect(archive.activeActivityOwnerScope).toBe(expectedScope)
    expect(client.createActivity).toHaveBeenCalledExactlyOnceWith(fresh, expect.any(Function), expect.any(Function), expectedScope)
  }
)

it.each([['guest', userScope('42')], [userScope('42'), 'guest']] as const)(
  'locks ownership at create (%s → %s) and saves a complete end only once', async (first, second) => {
    const { archive, client, changeOwner } = archiveFixture(first)
    const creating = archive.create(intent, workout, client)
    changeOwner(second)
    await creating
    expect(archive.activeActivityOwnerScope).toBe(first)
    archive.observe(snapshot('running'), client)
    const ended = snapshot('ended')
    ended.telemetry.speed = { value: 38.5, current: true, source: 'trainer',
      received_at: endedAt, received_age_seconds: 0 }
    archive.observe(ended, client)
    archive.observe(ended, client)
    await vi.waitFor(() => expect(archive.activeActivityOwnerScope).toBeNull())
    expect(client.result).toHaveBeenCalledOnce()
    expect(await store.get(first, id)).toMatchObject({ recordKind: 'complete', ownerScope: first, endedAt, controlSafe: true, result: complete })
    expect(await store.get(second, id)).toBeNull()
    expect(JSON.stringify(await store.get(first, id))).not.toContain('speed')
  }
)

it.each(['desktop_end_fallback', 'unavailable_result'] as const)('persists a partial session on %s', async reason => {
  const { archive, client, publish } = archiveFixture('guest')
  client.result.mockRejectedValueOnce(new Error('runtime lost'))
  await archive.create(intent, workout, client)
  archive.observe(snapshot('running'), client)
  if (reason === 'desktop_end_fallback') {
    await archive.fallback(id2)
    expect(archive.activeActivityOwnerScope).toBe('guest')
    await archive.fallback(id)
    expect(client.result).not.toHaveBeenCalled()
  } else {
    archive.observe(snapshot('ended'), client)
  }
  await vi.waitFor(() => expect(publish).toHaveBeenCalledWith('history:updated', { activityId: id }))
  expect(await store.get('guest', id)).toMatchObject({
    controlSafe: false, recordKind: 'desktop_fallback_incomplete', workout: { name: workout.name },
    startedAt: expect.any(String), endedAt: expect.any(String), endState: reason === 'unavailable_result' ? 'ended' : 'unconfirmed',
    endReason: reason === 'unavailable_result' ? 'completed' : 'desktop_end_fallback'
  })
})

it('keeps the summary and publishes a non-blocking I/O error if persisting fails', async () => {
  const { archive, client, publish } = archiveFixture('guest')
  await writeFile(ownerDirectory(root, 'guest'), 'intentionally not a directory')
  await archive.create(intent, workout, client)
  archive.observe(snapshot('ended'), client)
  const error = { activityId: id, code: 'HISTORY_PERSIST_FAILED' }
  await vi.waitFor(() => expect(publish).toHaveBeenCalledWith('history:persist-error', error))
  expect(await store.list('guest')).toMatchObject({ items: [{ activityId: id }], lastPersistError: error })
  expect(await store.get('guest', id)).toMatchObject({ recordKind: 'complete' })
  expect(archive.activeActivityOwnerScope).toBeNull()
})

it.each(['complete', 'desktop_fallback_incomplete'] as const)('archives segment metadata with %s records', async recordKind => {
  const { archive, client, publish } = archiveFixture('guest')
  const segment = { id: 'csp-synth-short-climb', name: '龙井北坡 · Longjing2', revision: 1, contentHash: 'sha256:catalog',
    metrics: { distanceMeters: 2585, totalAscentMeters: 136, avgGradePercent: 5.3, climbCategory: 'CAT_4' } } as
    import('../shared/segmentContracts').CatalogSegment
  const setup = { accountScopeEpoch: 0, segmentId: segment.id, contentHash: segment.contentHash,
    warmupEnabled: true, trainerDifficultyPercent: 55, baselineFtpWatts: 210, mode: 'sim' as const }
  const createSegmentActivity = vi.fn(async () => snapshot('created'))
  await archive.createSegment(setup, segment, { ...client, createSegmentActivity })
  expect(createSegmentActivity).toHaveBeenCalledWith(setup, segment, expect.any(Function), 'guest', undefined)
  expect(archive.pinnedWorkout(id)).toBeNull()
  const segmentSummary = { segmentId: segment.id, completed: true }
  if (recordKind === 'complete') {
    client.result.mockResolvedValueOnce({ ...complete, sessionKind: 'segment_sim', segmentSummary } as typeof complete)
    archive.observe(snapshot('ended'), client)
  } else await archive.fallback(id)
  await vi.waitFor(() => expect(publish).toHaveBeenCalledWith('history:updated', { activityId: id }))
  const item = { recordKind, workout: { name: segment.name }, segment: {
    id: segment.id, name: segment.name, contentHash: segment.contentHash, distanceMeters: 2585, climbCategory: 'CAT_4'
  } }
  expect((await store.list('guest')).items).toMatchObject([item])
  expect(await store.get('guest', id)).toMatchObject({ ...item,
    ...(recordKind === 'complete' ? { result: { sessionKind: 'segment_sim', segmentSummary } } : { controlSafe: false }) })
})

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

it('deletes local history record together with .fit, .fit.ready, .upload.json, and .recording.ndjson and updates index', async () => {
  const owner = userScope('42')
  await store.save(entry(id, owner))
  await store.save(entry(id2, owner, '2026-12-01T00:05:00Z'))
  const resultsDir = join(ownerDirectory(root, owner), 'activity-results')
  await writeFile(join(resultsDir, `${id}.fit`), Buffer.from('FAKE_FIT_DATA'))
  await writeFile(join(resultsDir, `${id}.fit.ready`), JSON.stringify({ version: 1 }))
  await writeFile(join(resultsDir, `${id}.upload.json`), JSON.stringify({ version: 1 }))
  await writeFile(join(resultsDir, `${id}.recording.ndjson`), '{"tick":1}\n')

  const deleted = await store.delete(owner, id)
  expect(deleted).toEqual({
    status: 'deleted',
    activityId: id,
    removedRecord: true,
    removedFit: true,
    removedFiles: [
      `${id}.json`,
      `${id}.fit`,
      `${id}.fit.ready`,
      `${id}.upload.json`,
      `${id}.recording.ndjson`
    ]
  })

  expect(await store.get(owner, id)).toBeNull()
  expect(await fileExists(join(resultsDir, `${id}.json`))).toBe(false)
  expect(await fileExists(join(resultsDir, `${id}.fit`))).toBe(false)
  expect(await fileExists(join(resultsDir, `${id}.fit.ready`))).toBe(false)
  expect(await fileExists(join(resultsDir, `${id}.upload.json`))).toBe(false)
  expect(await fileExists(join(resultsDir, `${id}.recording.ndjson`))).toBe(false)

  // Remaining record stays intact
  const page = await store.list(owner)
  expect(page.items).toHaveLength(1)
  expect(page.items[0]?.activityId).toBe(id2)

  // Repeat delete of the same activityId is idempotent
  const repeat = await store.delete(owner, id)
  expect(repeat).toEqual({ status: 'already_deleted', activityId: id })
})

it('deletes record cleanly when .fit file is already missing and deletes orphan .fit without .json', async () => {
  await store.save(entry(id, 'guest'))
  const noFit = await store.delete('guest', id)
  expect(noFit).toEqual({
    status: 'deleted',
    activityId: id,
    removedRecord: true,
    removedFit: false,
    removedFiles: [`${id}.json`]
  })

  const resultsDir = join(ownerDirectory(root, 'guest'), 'activity-results')
  await writeFile(join(resultsDir, `${id2}.fit`), Buffer.from('ORPHAN_FIT'))
  await writeFile(join(resultsDir, `${id2}.fit.ready`), JSON.stringify({ version: 1 }))
  const orphan = await store.delete('guest', id2)
  expect(orphan).toEqual({
    status: 'deleted',
    activityId: id2,
    removedRecord: false,
    removedFit: true,
    removedFiles: [`${id2}.fit`, `${id2}.fit.ready`]
  })
  expect(await fileExists(join(resultsDir, `${id2}.fit`))).toBe(false)
})

it('reports ACTIVITY_NOT_FOUND for unknown id, throws INVALID_ACTIVITY_ID for malformed id, and blocks uploading/recording', async () => {
  await store.save(entry(id, 'guest'))
  const resultsDir = join(ownerDirectory(root, 'guest'), 'activity-results')
  await writeFile(join(resultsDir, `${id}.fit`), Buffer.from('FIT_BYTES'))

  const blockedUpload = await store.delete('guest', id, { isUploading: () => true })
  expect(blockedUpload).toMatchObject({ status: 'blocked', activityId: id, code: 'UPLOAD_IN_PROGRESS' })
  expect(await fileExists(join(resultsDir, `${id}.fit`))).toBe(true)

  const blockedRecording = await store.delete('guest', id, { isRecording: () => true })
  expect(blockedRecording).toMatchObject({ status: 'blocked', activityId: id, code: 'RECORDING_IN_PROGRESS' })
  expect(await fileExists(join(resultsDir, `${id}.fit`))).toBe(true)

  const unknownId = '00000000-0000-4000-8000-000000000099'
  const notFound = await store.delete('guest', unknownId)
  expect(notFound).toMatchObject({ status: 'not_found', activityId: unknownId, code: 'ACTIVITY_NOT_FOUND' })

  for (const bad of ['../escape', 'index', '', null]) {
    await expect(store.delete('guest', bad)).rejects.toThrow('INVALID_ACTIVITY_ID')
  }
})
