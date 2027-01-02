import { createHash } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { access, mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OwnerScope } from '../shared/contracts'
import { AccountHintStore } from './accountHintStore'
import { FIT_READY_SUFFIX, FIT_WAL_SUFFIX } from './fitExportService'
import { FIT_UPLOAD_MAX_BYTES, FIT_UPLOAD_PATH, FitUploadService, sanitizePlannedWorkoutId, sanitizeUploadTitle } from './fitUploadService'
import { IdentityService, type IdentityBrowserPort } from './identityService'
import { ownerDirectory, resolveLocalOwner, userScope } from './ownerScope'

const actId1 = '00000000-0000-4000-8000-000000000101'
const actId2 = '00000000-0000-4000-8000-000000000202'
const sampleFit = Buffer.from('\x0e\x20\xcb\x52\x00\x00\x00\x00.FIT\xaa\xbb\xcc\xdd', 'binary')
const sampleSha256 = createHash('sha256').update(sampleFit).digest('hex')

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'cyclekit-b4-upload-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

async function seedActivityFiles(
  scope: OwnerScope,
  activityId: string,
  fitBytes: Buffer = sampleFit,
  options: { withReadyMarker?: boolean } = {}
) {
  const dir = join(ownerDirectory(root, scope), 'activity-results')
  await mkdir(dir, { recursive: true })
  const jsonPath = join(dir, `${activityId}.json`)
  const fitPath = join(dir, `${activityId}.fit`)
  const jsonPayload = JSON.stringify({ activityId, ownerScope: scope, recordKind: 'complete' })
  await writeFile(jsonPath, jsonPayload)
  await writeFile(fitPath, fitBytes)
  if (options.withReadyMarker !== false) {
    await writeFile(join(dir, `${activityId}${FIT_READY_SUFFIX}`), JSON.stringify({
      version: 1,
      activityId,
      ownerScope: scope,
      sha256: createHash('sha256').update(fitBytes).digest('hex'),
      sizeBytes: fitBytes.byteLength
    }) + '\n')
  }
  return { dir, jsonPath, fitPath, jsonPayload }
}

function makeIdentity(options: { userId?: string; token?: () => Promise<string>; restore?: (refresh: boolean) => Promise<boolean> } = {}) {
  let activeUserId = options.userId ?? '42'
  let tokenCount = 0
  const port: IdentityBrowserPort = {
    restore: vi.fn(options.restore ?? (async () => true)),
    bootstrap: vi.fn(async () => ({
      session: { status: 'READY' },
      sites: { main: { access: true } },
      user: { userId: activeUserId, nickname: '测试骑手', status: 'ACTIVE' }
    })),
    authorization: vi.fn(options.token ?? (async () => `Bearer tok-${++tokenCount}`)),
    logout: vi.fn(async () => {})
  }
  const identity = new IdentityService(port, () => {}, new AccountHintStore(root))
  return {
    identity,
    port,
    setUserId(next: string) { activeUserId = next }
  }
}

async function startLoopbackServer(
  handler: (req: IncomingMessage, rawBody: Buffer, res: ServerResponse) => void | Promise<void>
) {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', chunk => chunks.push(Buffer.from(chunk)))
    req.on('end', () => {
      void Promise.resolve(handler(req, Buffer.concat(chunks), res))
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  return {
    origin: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>(resolve => server.close(() => resolve()))
  }
}

describe('B4 FitUploadService HTTP contract, sidecar isolation, and abort boundaries', () => {
  it('uploads via real loopback multipart/form-data (201 & 200), never sends planId, preserves immutable originals, and opens detail', async () => {
    const received: Array<{ url?: string; auth?: string; contentType?: string; bodyText: string; rawBody: Buffer }> = []
    let callNum = 0
    const server = await startLoopbackServer((req, rawBody, res) => {
      callNum++
      received.push({
        url: req.url,
        auth: req.headers.authorization,
        contentType: req.headers['content-type'],
        bodyText: rawBody.toString('utf8'),
        rawBody
      })
      if (callNum === 1) {
        res.writeHead(201, { 'content-type': 'application/json', 'x-cs-request-id': 'req-201' })
        res.end(JSON.stringify({ status: 'imported', activityId: '987654', fileSha256: sampleSha256, alreadyImported: false }))
      } else {
        res.writeHead(200, { 'content-type': 'application/json', 'x-cs-request-id': 'req-200' })
        res.end(JSON.stringify({ status: 'already_imported', activityId: '987654', fileSha256: sampleSha256, alreadyImported: true }))
      }
    })
    try {
      const { identity } = makeIdentity({ userId: '42' })
      await identity.check()
      const scope = userScope('42')
      const { jsonPath, fitPath, jsonPayload } = await seedActivityFiles(scope, actId1)
      await seedActivityFiles(scope, actId2)

      const openExternal = vi.fn(async () => {})
      const published: unknown[] = []
      const svc = new FitUploadService({
        root,
        currentOwner: () => resolveLocalOwner(identity.snapshot()),
        openExternal,
        publish: value => published.push(value)
      })
      svc.connect(identity, server.origin, true)

      // Connecting & checking identity must NEVER auto-upload!
      expect(received).toHaveLength(0)

      // Initial status is not_uploaded and uploadable
      expect(await svc.getStatus(actId1)).toEqual({
        activityId: actId1,
        status: 'not_uploaded',
        targetOrigin: server.origin,
        canUpload: true,
        blockedReason: null
      })

      // 1) User-initiated upload -> 201 imported
      const res1 = await svc.upload(actId1, '  阈值\x00训练\n测试  ')
      expect(res1).toMatchObject({
        activityId: actId1,
        status: 'uploaded',
        targetOrigin: server.origin,
        cloudActivityId: '987654',
        fileSha256: sampleSha256,
        alreadyImported: false
      })
      expect(received).toHaveLength(1)
      expect(received[0]!.url).toBe(FIT_UPLOAD_PATH)
      expect(received[0]!.auth).toBe('Bearer tok-1')
      expect(received[0]!.contentType).toContain('multipart/form-data')
      expect(received[0]!.bodyText).toContain('filename="activity.fit"')
      expect(received[0]!.bodyText).toContain('name="uploadSource"\r\n\r\ncyclekit')
      expect(received[0]!.bodyText).toContain(`name="clientActivityId"\r\n\r\n${actId1}`)
      expect(received[0]!.bodyText).toContain('name="title"\r\n\r\n阈值 训练 测试')
      expect(received[0]!.bodyText).not.toContain('name="planId"')
      expect(received[0]!.rawBody.includes(sampleFit)).toBe(true)

      // Immutable .json and .fit untouched
      expect(await readFile(jsonPath, 'utf8')).toBe(jsonPayload)
      expect(await readFile(fitPath)).toEqual(sampleFit)

      // Open main web activity detail
      await svc.openCloudActivity(actId1)
      expect(openExternal).toHaveBeenCalledExactlyOnceWith(`${server.origin}/performance/activity?activityId=987654`)

      // 2) Duplicate upload -> 200 already_imported (empty title omitted)
      const res2 = await svc.upload(actId2, '   \x00  ')
      expect(res2).toMatchObject({
        status: 'uploaded',
        cloudActivityId: '987654',
        alreadyImported: true
      })
      expect(received[1]!.bodyText).not.toContain('name="title"')
      expect(received[1]!.bodyText).not.toContain('name="planId"')

      await svc.stop()
    } finally {
      await server.close()
    }
  })

  it('isolates sidecar state by (ownerScope, userId, targetOrigin) and blocks guest uploads', async () => {
    const server = await startLoopbackServer((_req, _body, res) => {
      res.writeHead(201, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ status: 'imported', activityId: '555', fileSha256: sampleSha256, alreadyImported: false }))
    })
    try {
      const { identity } = makeIdentity({ userId: '42' })
      const scope42 = userScope('42')
      await seedActivityFiles('guest', actId1)
      await seedActivityFiles(scope42, actId1)

      const fetchSpy = vi.fn(fetch)
      const svc = new FitUploadService({
        root,
        currentOwner: () => resolveLocalOwner(identity.snapshot()),
        fetch: fetchSpy,
        openExternal: vi.fn(async () => {}),
        publish: vi.fn()
      })
      svc.connect(identity, server.origin, true)

      // Signed-out guest cannot upload; zero HTTP calls made
      expect(await svc.getStatus(actId1)).toEqual({
        activityId: actId1,
        status: 'not_uploaded',
        targetOrigin: server.origin,
        canUpload: false,
        blockedReason: 'GUEST_RECORD'
      })
      expect(await svc.upload(actId1)).toMatchObject({
        status: 'failed',
        code: 'GUEST_UPLOAD_NOT_ALLOWED',
        retryable: false
      })
      expect(fetchSpy).not.toHaveBeenCalled()

      // Sign in as user 42 -> upload on origin A succeeds
      await identity.check()
      const uploaded = await svc.upload(actId1)
      expect(uploaded).toMatchObject({ status: 'uploaded', targetOrigin: server.origin, cloudActivityId: '555' })

      // Reconnect to a different targetOrigin (e.g. prod vs local DEV) -> must NOT leak origin A's uploaded state!
      svc.connect(identity, 'https://example.org', false)
      expect(await svc.getStatus(actId1)).toEqual({
        activityId: actId1,
        status: 'not_uploaded',
        targetOrigin: 'https://example.org',
        canUpload: true,
        blockedReason: null
      })
      await expect(svc.openCloudActivity(actId1)).rejects.toThrow('CLOUD_ACTIVITY_NOT_UPLOADED')

      await svc.stop()
    } finally {
      await server.close()
    }
  })

  it('refreshes once on 401 and succeeds on retry, or invalidates session if retry still returns 401', async () => {
    const { identity, port } = makeIdentity({ userId: '42' })
    await identity.check()
    await seedActivityFiles(userScope('42'), actId1)
    await seedActivityFiles(userScope('42'), actId2)

    // Case A: 401 -> check(true) -> 201
    let callsA = 0
    const svcA = new FitUploadService({
      root,
      currentOwner: () => resolveLocalOwner(identity.snapshot()),
      fetch: async () => {
        callsA++
        if (callsA === 1) {
          return new Response(JSON.stringify({ error: { code: 'UNAUTHENTICATED' } }), {
            status: 401, headers: { 'content-type': 'application/json', 'x-request-id': 'req-401-a' }
          })
        }
        return new Response(JSON.stringify({ status: 'imported', activityId: '777', fileSha256: sampleSha256, alreadyImported: false }), {
          status: 201, headers: { 'content-type': 'application/json' }
        })
      },
      publish: vi.fn()
    })
    svcA.connect(identity, 'https://example.org', false)
    const ok = await svcA.upload(actId1)
    expect(ok).toMatchObject({ status: 'uploaded', cloudActivityId: '777' })
    expect(callsA).toBe(2)
    expect(port.restore).toHaveBeenCalledWith(true)
    expect(identity.snapshot().status).toBe('ready')
    await svcA.stop()

    // Case B: 401 -> check(true) -> still 401 -> invalidates session + retryable failed
    let callsB = 0
    const svcB = new FitUploadService({
      root,
      currentOwner: () => resolveLocalOwner(identity.snapshot()),
      fetch: async () => {
        callsB++
        return new Response(JSON.stringify({ error: { code: 'UNAUTHENTICATED' } }), {
          status: 401, headers: { 'content-type': 'application/json', 'x-cs-request-id': 'req-401-b' }
        })
      },
      publish: vi.fn()
    })
    svcB.connect(identity, 'https://example.org', false)
    const failed = await svcB.upload(actId2)
    expect(callsB).toBe(2)
    expect(failed).toMatchObject({
      status: 'failed',
      code: 'UNAUTHENTICATED',
      retryable: true,
      requestId: 'req-401-b',
      fileSha256Prefix: sampleSha256.slice(0, 12)
    })
    expect(identity.snapshot().status).toBe('unavailable')
    await svcB.stop()
  })

  it('calls platformAccessDenied only on JSON 403 ACCESS_DENIED, not on HTML gateway 403 or business 403', async () => {
    const { identity } = makeIdentity({ userId: '42' })
    await identity.check()
    const { fitPath } = await seedActivityFiles(userScope('42'), actId1)

    // Non-JSON HTML 403 from gateway/WAF/proxy must NOT trigger platformAccessDenied
    const svcHtml403 = new FitUploadService({
      root,
      currentOwner: () => resolveLocalOwner(identity.snapshot()),
      fetch: async () => new Response('<html><body>403 Forbidden by WAF</body></html>', {
        status: 403, headers: { 'content-type': 'text/html', 'x-request-id': 'req-waf-403' }
      }),
      publish: vi.fn()
    })
    svcHtml403.connect(identity, 'https://example.org', false)
    expect(await svcHtml403.upload(actId1)).toMatchObject({
      status: 'failed',
      code: 'GATEWAY_FORBIDDEN',
      retryable: true,
      requestId: 'req-waf-403',
      fileSha256Prefix: sampleSha256.slice(0, 12)
    })
    expect(identity.snapshot().status).toBe('ready')
    expect(await readFile(fitPath)).toEqual(sampleFit)
    await svcHtml403.stop()

    // Defensive check: unexpected non-access JSON 403 code must NOT kick user out
    const svcBiz = new FitUploadService({
      root,
      currentOwner: () => resolveLocalOwner(identity.snapshot()),
      fetch: async () => new Response(JSON.stringify({ error: { code: 'QUOTA_LOCKED' } }), {
        status: 403, headers: { 'content-type': 'application/json', 'x-request-id': 'req-403-biz' }
      }),
      publish: vi.fn()
    })
    svcBiz.connect(identity, 'https://example.org', false)
    expect(await svcBiz.upload(actId1)).toMatchObject({ status: 'failed', code: 'QUOTA_LOCKED', retryable: false })
    expect(identity.snapshot().status).toBe('ready')
    await svcBiz.stop()

    // JSON 403 ACCESS_DENIED -> calls platformAccessDenied and preserves local .fit
    const svcDenied = new FitUploadService({
      root,
      currentOwner: () => resolveLocalOwner(identity.snapshot()),
      fetch: async () => new Response(JSON.stringify({ error: { code: 'ACCESS_DENIED' } }), {
        status: 403, headers: { 'content-type': 'application/json', 'x-cs-request-id': 'req-403-denied' }
      }),
      publish: vi.fn()
    })
    svcDenied.connect(identity, 'https://example.org', false)
    expect(await svcDenied.upload(actId1)).toMatchObject({
      status: 'failed',
      code: 'ACCESS_DENIED',
      retryable: false,
      requestId: 'req-403-denied'
    })
    expect(identity.snapshot().status).toBe('unavailable')
    expect(identity.snapshot().offlineAccountHint).toBeNull()
    expect(await readFile(fitPath)).toEqual(sampleFit)
    await svcDenied.stop()
  })

  it.each([
    [400, 'INVALID_REQUEST', false],
    [413, 'PAYLOAD_TOO_LARGE', false],
    [422, 'FIT_INVALID', false],
    [422, 'FIT_ENCODING_UNSUPPORTED', false],
    [422, 'FIT_MULTISESSION_UNSUPPORTED', false],
    [422, 'FIT_SUMMARY_MISSING', false],
    [422, 'UNSUPPORTED_SPORT', false],
    [422, 'TIME_REVIEW_REQUIRED', false],
    [503, 'STORAGE_UNAVAILABLE', true],
    [503, 'DEPENDENCY_UNAVAILABLE', true]
  ] as const)('maps HTTP %i (%s) with retryable=%s while preserving local FIT', async (httpStatus, code, retryable) => {
    const { identity } = makeIdentity({ userId: '42' })
    await identity.check()
    const { fitPath } = await seedActivityFiles(userScope('42'), actId1)
    const svc = new FitUploadService({
      root,
      currentOwner: () => resolveLocalOwner(identity.snapshot()),
      fetch: async () => new Response(JSON.stringify({ error: { code } }), {
        status: httpStatus,
        headers: { 'content-type': 'application/json', 'x-cs-request-id': `req-${code}` }
      }),
      publish: vi.fn()
    })
    svc.connect(identity, 'https://example.org', false)
    const res = await svc.upload(actId1)
    expect(res).toMatchObject({
      status: 'failed',
      code,
      retryable,
      requestId: `req-${code}`,
      fileSha256Prefix: sampleSha256.slice(0, 12)
    })
    expect(await readFile(fitPath)).toEqual(sampleFit)
    await svc.stop()
  })

  it('handles non-JSON 502, network error, timeout, and >10 MiB local file safely', async () => {
    const { identity } = makeIdentity({ userId: '42' })
    await identity.check()
    const scope = userScope('42')
    await seedActivityFiles(scope, actId1)

    // Non-JSON 502 gateway page
    const svcHtml = new FitUploadService({
      root,
      currentOwner: () => resolveLocalOwner(identity.snapshot()),
      fetch: async () => new Response('<html>502 Bad Gateway</html>', { status: 502, headers: { 'content-type': 'text/html' } }),
      publish: vi.fn()
    })
    svcHtml.connect(identity, 'https://example.org', false)
    expect(await svcHtml.upload(actId1)).toMatchObject({ status: 'failed', code: 'INVALID_SERVER_RESPONSE', retryable: true })
    await svcHtml.stop()

    // Network offline error
    const svcNet = new FitUploadService({
      root,
      currentOwner: () => resolveLocalOwner(identity.snapshot()),
      fetch: async () => { throw new TypeError('fetch failed') },
      publish: vi.fn()
    })
    svcNet.connect(identity, 'https://example.org', false)
    expect(await svcNet.upload(actId1)).toMatchObject({ status: 'failed', code: 'NETWORK_UNAVAILABLE', retryable: true })
    await svcNet.stop()

    // Timeout error
    const svcTimeout = new FitUploadService({
      root,
      currentOwner: () => resolveLocalOwner(identity.snapshot()),
      timeoutMs: 30,
      fetch: (_url, init) => new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason ?? Object.assign(new Error('timeout'), { name: 'TimeoutError' })))
      }),
      publish: vi.fn()
    })
    svcTimeout.connect(identity, 'https://example.org', false)
    expect(await svcTimeout.upload(actId1)).toMatchObject({ status: 'failed', code: 'UPLOAD_TIMEOUT', retryable: true })
    await svcTimeout.stop()

    // Local > 10 MiB file rejected before sending HTTP
    await seedActivityFiles(scope, actId2, Buffer.alloc(FIT_UPLOAD_MAX_BYTES + 1, 0x41))
    const fetchSpy = vi.fn()
    const svcBig = new FitUploadService({
      root,
      currentOwner: () => resolveLocalOwner(identity.snapshot()),
      fetch: fetchSpy as unknown as typeof fetch,
      publish: vi.fn()
    })
    svcBig.connect(identity, 'https://example.org', false)
    expect(await svcBig.upload(actId2)).toMatchObject({ status: 'failed', code: 'PAYLOAD_TOO_LARGE', retryable: false })
    expect(fetchSpy).not.toHaveBeenCalled()
    await svcBig.stop()
  })

  it('aborts in-flight upload on logout/account switch, aborts on stop(), and normalizes stale uploading on restart', async () => {
    const { identity } = makeIdentity({ userId: '42' })
    await identity.check()
    const scope = userScope('42')
    const { dir } = await seedActivityFiles(scope, actId1)

    // 1) In-flight upload aborted immediately when user logs out
    let fetchStarted!: () => void
    const startedPromise = new Promise<void>(resolve => { fetchStarted = resolve })
    let aborted = false
    const svc1 = new FitUploadService({
      root,
      currentOwner: () => resolveLocalOwner(identity.snapshot()),
      fetch: (_url, init) => new Promise((_resolve, reject) => {
        fetchStarted()
        init?.signal?.addEventListener('abort', () => {
          aborted = true
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
        })
      }),
      publish: vi.fn()
    })
    svc1.connect(identity, 'https://example.org', false)
    const inFlight = svc1.upload(actId1)
    await startedPromise
    await identity.logout()
    const outcome = await inFlight
    expect(aborted).toBe(true)
    expect(outcome).toMatchObject({ status: 'failed', code: 'UPLOAD_ABORTED', retryable: true })
    await svc1.stop()

    // 2) Stale 'uploading' sidecar left on disk after crash/SIGKILL normalizes on next startup read
    await identity.check()
    const staleSidecar = join(dir, `${actId1}.upload.json`)
    await writeFile(staleSidecar, JSON.stringify({
      version: 1,
      activityId: actId1,
      ownerScope: scope,
      entries: {
        'https://example.org|42': {
          targetOrigin: 'https://example.org',
          userId: '42',
          status: 'uploading',
          startedAt: '2026-12-03T10:00:00.000Z',
          fileSha256Prefix: sampleSha256.slice(0, 12)
        }
      }
    }))
    const svc2 = new FitUploadService({
      root,
      currentOwner: () => resolveLocalOwner(identity.snapshot()),
      publish: vi.fn()
    })
    svc2.connect(identity, 'https://example.org', false)
    const normalized = await svc2.getStatus(actId1)
    expect(normalized).toMatchObject({
      status: 'failed',
      code: 'UPLOAD_INTERRUPTED',
      retryable: true,
      fileSha256Prefix: sampleSha256.slice(0, 12)
    })
    await svc2.stop()

    // 3) before-quit stop() aborts active in-flight upload cleanly
    let started2!: () => void
    const started2P = new Promise<void>(resolve => { started2 = resolve })
    let aborted2 = false
    const svc3 = new FitUploadService({
      root,
      currentOwner: () => resolveLocalOwner(identity.snapshot()),
      fetch: (_url, init) => new Promise((_resolve, reject) => {
        started2()
        init?.signal?.addEventListener('abort', () => {
          aborted2 = true
          reject(Object.assign(new Error('quit'), { name: 'AbortError' }))
        })
      }),
      publish: vi.fn()
    })
    svc3.connect(identity, 'https://example.org', false)
    const pendingQuit = svc3.upload(actId1)
    await started2P
    await svc3.stop()
    expect(aborted2).toBe(true)
    expect(await pendingQuit).toMatchObject({ status: 'failed', code: 'UPLOAD_ABORTED', retryable: true })
  })

  it('blocks getStatus and upload while pending WAL exists without sending HTTP or mutating files, then allows upload once WAL is cleared', async () => {
    const { identity } = makeIdentity({ userId: '42' })
    await identity.check()
    const scope = userScope('42')
    const { dir, fitPath } = await seedActivityFiles(scope, actId1)
    const walPath = join(dir, `${actId1}${FIT_WAL_SUFFIX}`)
    const walBytes = Buffer.from('{"v":1,"t":"header"}\n', 'utf-8')
    await writeFile(walPath, walBytes)

    const fetchSpy = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      activityId: '9001',
      fileSha256: sampleSha256,
      alreadyImported: false
    }), { status: 201, headers: { 'content-type': 'application/json' } }))

    const svc = new FitUploadService({
      root,
      currentOwner: () => resolveLocalOwner(identity.snapshot()),
      fetch: fetchSpy as unknown as typeof fetch,
      publish: vi.fn()
    })
    svc.connect(identity, 'https://example.org', false)

    // Unconfirmed FIT (pending WAL still present) -> blocked consistently
    expect(await svc.getStatus(actId1)).toEqual({
      activityId: actId1,
      status: 'not_uploaded',
      targetOrigin: 'https://example.org',
      canUpload: false,
      blockedReason: 'FIT_NOT_AVAILABLE'
    })
    const blocked = await svc.upload(actId1, '测试骑行')
    expect(blocked).toMatchObject({
      activityId: actId1,
      status: 'failed',
      code: 'FIT_NOT_AVAILABLE',
      retryable: true
    })
    expect(fetchSpy).not.toHaveBeenCalled()
    // Neither .fit nor WAL was modified, and .upload.json was NOT polluted with a permanent failure
    expect(await readFile(fitPath)).toEqual(sampleFit)
    expect(await readFile(walPath)).toEqual(walBytes)
    await expect(access(join(dir, `${actId1}.upload.json`))).rejects.toThrow()

    // Once recovery removes WAL -> getStatus becomes ready and upload succeeds cleanly
    await unlink(walPath)
    expect(await svc.getStatus(actId1)).toEqual({
      activityId: actId1,
      status: 'not_uploaded',
      targetOrigin: 'https://example.org',
      canUpload: true,
      blockedReason: null
    })
    const uploaded = await svc.upload(actId1, '测试骑行')
    expect(uploaded).toMatchObject({
      activityId: actId1,
      status: 'uploaded',
      cloudActivityId: '9001',
      fileSha256: sampleSha256
    })
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    await svc.stop()
  })

  it('blocks getStatus and upload when .fit.ready marker is missing even if no WAL exists', async () => {
    const { identity } = makeIdentity({ userId: '42' })
    await identity.check()
    const scope = userScope('42')
    const { dir, fitPath } = await seedActivityFiles(scope, actId2, sampleFit, { withReadyMarker: false })
    const fetchSpy = vi.fn()

    const svc = new FitUploadService({
      root,
      currentOwner: () => resolveLocalOwner(identity.snapshot()),
      fetch: fetchSpy as unknown as typeof fetch,
      publish: vi.fn()
    })
    svc.connect(identity, 'https://example.org', false)

    expect(await svc.getStatus(actId2)).toEqual({
      activityId: actId2,
      status: 'not_uploaded',
      targetOrigin: 'https://example.org',
      canUpload: false,
      blockedReason: 'FIT_NOT_AVAILABLE'
    })
    expect(await svc.upload(actId2, '双故障未确认')).toMatchObject({
      activityId: actId2,
      status: 'failed',
      code: 'FIT_NOT_AVAILABLE',
      retryable: true
    })
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(await readFile(fitPath)).toEqual(sampleFit)
    await expect(access(join(dir, `${actId2}.upload.json`))).rejects.toThrow()
    await svc.stop()
  })

  it('sanitizes title cleanly (strips control chars, trims, caps at 120 chars)', () => {
    expect(sanitizeUploadTitle(undefined)).toBeUndefined()
    expect(sanitizeUploadTitle('  \n\t\x00  ')).toBeUndefined()
    expect(sanitizeUploadTitle('A\x00B\r\nC')).toBe('A B C')
    expect(sanitizeUploadTitle('x'.repeat(200))?.length).toBe(120)
  })

  it('validates plannedWorkoutId UUID, forwards it in multipart form-data, and preserves it across offline retry', async () => {
    const planUuid = '12345678-90ab-4cde-8f01-234567890abc'
    expect(sanitizePlannedWorkoutId(undefined)).toBeUndefined()
    expect(sanitizePlannedWorkoutId(planUuid.toUpperCase())).toBe(planUuid)
    expect(() => sanitizePlannedWorkoutId('not-a-uuid')).toThrow('INVALID_PLANNED_WORKOUT_ID')

    let failNetwork = true
    const receivedBodies: string[] = []
    const server = await startLoopbackServer((_req, rawBody, res) => {
      receivedBodies.push(rawBody.toString('utf8'))
      if (failNetwork) {
        res.writeHead(503, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ code: 'DEPENDENCY_UNAVAILABLE' }))
        return
      }
      res.writeHead(201, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ status: 'imported', activityId: '555001', fileSha256: sampleSha256, alreadyImported: false }))
    })

    try {
      const { identity } = makeIdentity({ userId: '42' })
      await identity.check()
      const scope = userScope('42')
      const { dir } = await seedActivityFiles(scope, actId1)

      const svc = new FitUploadService({
        root,
        currentOwner: () => resolveLocalOwner(identity.snapshot()),
        publish: vi.fn()
      })
      svc.connect(identity, server.origin, true)

      await expect(svc.upload(actId1, '无效计划', 'bad-uuid')).rejects.toThrow('INVALID_PLANNED_WORKOUT_ID')

      // 1st attempt fails (503) -> plannedWorkoutId is persisted in sidecar
      const failed = await svc.upload(actId1, '计划训练', planUuid.toUpperCase())
      expect(failed.status).toBe('failed')
      const sidecar = JSON.parse(await readFile(join(dir, `${actId1}.upload.json`), 'utf8'))
      const entry = Object.values(sidecar.entries)[0] as { plannedWorkoutId?: string }
      expect(entry.plannedWorkoutId).toBe(planUuid)

      // 2nd attempt (retry without re-passing plannedWorkoutId) still sends persisted plannedWorkoutId
      failNetwork = false
      const retried = await svc.upload(actId1, '计划训练')
      expect(retried).toMatchObject({ status: 'uploaded', cloudActivityId: '555001' })
      expect(receivedBodies).toHaveLength(2)
      expect(receivedBodies[1]).toContain('name="plannedWorkoutId"')
      expect(receivedBodies[1]).toContain(planUuid)
      expect(receivedBodies[1]).not.toContain('name="planId"')

      await svc.stop()
    } finally {
      await server.close()
    }
  })
})

it('marks explicit community FIT uploads on the existing multipart route', async () => {
  const { identity } = makeIdentity()
  await identity.check()
  const scope = userScope('42')
  await seedActivityFiles(scope, actId1)
  const send = vi.fn(async (_input: unknown, _init?: RequestInit) =>
    Response.json({ status: 'imported', activityId: '987654', fileSha256: sampleSha256, alreadyImported: false }, { status: 201 }))
  const service = new FitUploadService({ root, currentOwner: () => scope, community: true, fetch: send, publish: () => {} })
  service.connect(identity, 'https://example.org', false)
  expect(send).not.toHaveBeenCalled()
  expect((await service.upload(actId1)).status).toBe('uploaded')
  const [url, request] = send.mock.calls[0]!
  expect(url).toBe('https://example.org' + FIT_UPLOAD_PATH)
  expect((request!.body as FormData).get('uploadSource')).toBe('community')
  await service.stop()
})

it('forwards allowlist-normalized ui_skin_id and cockpit_hud_id multipart fields and forces custom local packs to community_custom', async () => {
  const { identity } = makeIdentity()
  await identity.check()
  const scope = userScope('42')
  await seedActivityFiles(scope, actId1)
  const send = vi.fn(async (_input: unknown, _init?: RequestInit) =>
    Response.json({ status: 'imported', activityId: '987655', fileSha256: sampleSha256, alreadyImported: false }, { status: 201 }))
  const service = new FitUploadService({ root, currentOwner: () => scope, fetch: send, publish: () => {} })
  service.connect(identity, 'https://example.org', false)

  // Official curated IDs pass through verbatim
  expect((await service.upload(actId1, '龙井爬坡', undefined, {
    skinId: 'official.skin.daylight-studio',
    skinSource: 'official',
    hudId: 'official.hud.action-wing',
    hudSource: 'official'
  })).status).toBe('uploaded')
  const form1 = send.mock.calls[0]![1]!.body as FormData
  expect(form1.get('ui_skin_id')).toBe('official.skin.daylight-studio')
  expect(form1.get('cockpit_hud_id')).toBe('official.hud.action-wing')

  // Local / spoofed / arbitrary PII strings normalize strictly to community_custom
  await seedActivityFiles(scope, actId2)
  expect((await service.upload(actId2, '社区包测试', undefined, {
    skinId: 'official.skin.daylight-studio',
    skinSource: 'local',
    hudId: 'alice/custom-hud-pack',
    hudSource: 'local'
  })).status).toBe('uploaded')
  const form2 = send.mock.calls[1]![1]!.body as FormData
  expect(form2.get('ui_skin_id')).toBe('community_custom')
  expect(form2.get('cockpit_hud_id')).toBe('community_custom')
  await service.stop()
})

it('awaits async resolvePackSelection fallback and emits zero-PII structured diagnostic logs', async () => {
  const { identity } = makeIdentity()
  await identity.check()
  const scope = userScope('42')
  await seedActivityFiles(scope, actId1)
  const logs: Array<{ level: string; event: string; data?: Record<string, unknown> }> = []
  const send = vi.fn(async (_input: unknown, _init?: RequestInit) =>
    Response.json(
      { status: 'imported', activityId: '987656', fileSha256: sampleSha256, alreadyImported: false },
      { status: 201, headers: { 'x-cs-request-id': 'req-fit-diag-01' } }
    )
  )
  const service = new FitUploadService({
    root,
    currentOwner: () => scope,
    fetch: send,
    resolvePackSelection: async () => ({
      skinId: 'official.skin.obsidian-dusk',
      skinSource: 'official',
      hudId: 'official.hud.digits-stealth',
      hudSource: 'official'
    }),
    logger: {
      info: (event, data) => logs.push({ level: 'info', event, data }),
      warn: (event, data) => logs.push({ level: 'warn', event, data })
    },
    publish: () => {}
  })
  service.connect(identity, 'https://example.org', false)

  const state = await service.upload(actId1, '夜骑冲刺')
  expect(state.status).toBe('uploaded')
  const form = send.mock.calls[0]![1]!.body as FormData
  expect(form.get('ui_skin_id')).toBe('official.skin.obsidian-dusk')
  expect(form.get('cockpit_hud_id')).toBe('official.hud.digits-stealth')

  expect(logs.map(l => l.event)).toEqual(['fit.upload_started', 'fit.upload_succeeded'])
  expect(logs[0]!.data).toMatchObject({
    activityId: actId1,
    ui_skin_id: 'official.skin.obsidian-dusk',
    cockpit_hud_id: 'official.hud.digits-stealth'
  })
  expect(logs[1]!.data).toMatchObject({
    activityId: actId1,
    cloudActivityId: '987656',
    status: 201,
    requestId: 'req-fit-diag-01',
    ui_skin_id: 'official.skin.obsidian-dusk',
    cockpit_hud_id: 'official.hud.digits-stealth'
  })
  await service.stop()
})
