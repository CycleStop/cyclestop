import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AccountHintStore } from './accountHintStore'
import { IdentityService, type IdentityBrowserPort } from './identityService'
import { createIntervalsPushIpcHandlers } from './ipcHandlers'
import { parseCloudActivityId } from './ipcValidation'
import { IntervalsPushService, intervalsPushPath } from './intervalsPushService'

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'cyclekit-intervals-push-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function makeIdentity(options: {
  userId?: string
  token?: () => Promise<string>
  restore?: (refresh: boolean) => Promise<boolean>
} = {}) {
  let activeUserId = options.userId ?? '42'
  let tokenCount = 0
  const port: IdentityBrowserPort = {
    restore: vi.fn(options.restore ?? (async () => true)),
    bootstrap: vi.fn(async () => ({
      session: { status: 'READY' },
      sites: { main: { access: true } },
      user: { userId: activeUserId, nickname: '测试骑手', status: 'ACTIVE' }
    })),
    authorization: vi.fn(options.token ?? (async () => `Bearer secret-tok-${++tokenCount}`)),
    logout: vi.fn(async () => {})
  }
  const identity = new IdentityService(port, () => {}, new AccountHintStore(root))
  return {
    identity,
    port,
    setUserId(next: string) {
      activeUserId = next
    }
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

describe('parseCloudActivityId & createIntervalsPushIpcHandlers', () => {
  it('accepts valid positive integer cloudActivityId strings', () => {
    expect(parseCloudActivityId('1')).toBe('1')
    expect(parseCloudActivityId('9876543210')).toBe('9876543210')
    expect(intervalsPushPath('987654')).toBe('/platform/api/v1/main/activities/987654/push/intervals')
  })

  it('rejects path traversal, control characters, non-positive IDs, and non-strings', () => {
    const badInputs: unknown[] = [
      '',
      '0',
      '0123',
      '-42',
      '../123',
      '123/../456',
      '123/push',
      '123\\push',
      '123\n',
      '123\u0000',
      '123 456',
      'abc',
      '123456789012345678901', // 21 digits
      123,
      null,
      undefined,
      {}
    ]
    for (const input of badInputs) {
      expect(() => parseCloudActivityId(input)).toThrow('INVALID_CLOUD_ACTIVITY_ID')
    }
  })

  it('validates cloudActivityId at IPC handler boundary before invoking service', async () => {
    const getStatus = vi.fn(async () => null)
    const pushActivity = vi.fn(async () => ({
      status: 'failed' as const,
      code: 'TEST',
      message: 'test',
      retryable: false
    }))
    const handlers = createIntervalsPushIpcHandlers({ getStatus, pushActivity })

    expect(() => handlers.getStatus('../etc/passwd')).toThrow('INVALID_CLOUD_ACTIVITY_ID')
    expect(() => handlers.pushActivity('123\r\n')).toThrow('INVALID_CLOUD_ACTIVITY_ID')
    expect(getStatus).not.toHaveBeenCalled()
    expect(pushActivity).not.toHaveBeenCalled()

    await handlers.getStatus('10086')
    await handlers.pushActivity('10086')
    expect(getStatus).toHaveBeenCalledWith('10086')
    expect(pushActivity).toHaveBeenCalledWith('10086')
  })
})

describe('IntervalsPushService', () => {
  it('fetches Intervals push status with Bearer authorization and sanitizes DTO', async () => {
    const received: Array<{ method?: string; url?: string; auth?: string }> = []
    const server = await startLoopbackServer((req, _body, res) => {
      received.push({ method: req.method, url: req.url, auth: req.headers.authorization })
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          activityId: '987654',
          connected: true,
          canPush: true,
          reason: 'OK',
          synced: false,
          syncStatus: null,
          externalId: null,
          intervalsActivityId: null,
          syncedAt: null,
          extraInternalField: 'should-not-leak'
        })
      )
    })
    try {
      const { identity } = makeIdentity()
      await identity.check()
      const service = new IntervalsPushService()
      service.connect(identity, server.origin, true)

      const status = await service.getStatus('987654')
      expect(received).toHaveLength(1)
      expect(received[0]).toEqual({
        method: 'GET',
        url: '/platform/api/v1/main/activities/987654/push/intervals',
        auth: 'Bearer secret-tok-1'
      })
      expect(status).toEqual({
        activityId: '987654',
        connected: true,
        canPush: true,
        reason: 'OK',
        synced: false,
        syncStatus: null,
        externalId: null,
        intervalsActivityId: null,
        syncedAt: null
      })
      expect(JSON.stringify(status)).not.toContain('secret-tok')
      expect(JSON.stringify(status)).not.toContain('should-not-leak')
      await service.stop()
    } finally {
      await server.close()
    }
  })

  it('pushes activity: handles 200 newly created and 200 deduplicated', async () => {
    let call = 0
    const received: Array<{ method?: string; url?: string; body: string }> = []
    const server = await startLoopbackServer((req, rawBody, res) => {
      call++
      received.push({ method: req.method, url: req.url, body: rawBody.toString('utf8') })
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          status: 'SYNCED',
          deduplicated: call === 2,
          externalId: 'ext-101',
          intervalsActivityId: 'i12345',
          syncedAt: '2026-12-15T10:00:00.000Z'
        })
      )
    })
    try {
      const { identity } = makeIdentity()
      await identity.check()
      const service = new IntervalsPushService()
      service.connect(identity, server.origin, true)

      const first = await service.pushActivity('987654')
      expect(first).toEqual({
        status: 'synced',
        deduplicated: false,
        externalId: 'ext-101',
        intervalsActivityId: 'i12345',
        syncedAt: '2026-12-15T10:00:00.000Z'
      })

      const second = await service.pushActivity('987654')
      expect(second).toEqual({
        status: 'synced',
        deduplicated: true,
        externalId: 'ext-101',
        intervalsActivityId: 'i12345',
        syncedAt: '2026-12-15T10:00:00.000Z'
      })

      expect(received[0]).toEqual({
        method: 'POST',
        url: '/platform/api/v1/main/activities/987654/push/intervals',
        body: '{}'
      })
      await service.stop()
    } finally {
      await server.close()
    }
  })

  it('maps 409 NOT_CONNECTED, 409 AUTH_REVOKED, 403 SCOPE_MISSING, 429 RATE_LIMITED, and 503 UPSTREAM_UNAVAILABLE cleanly', async () => {
    const scenarios: Array<{
      httpStatus: number
      errorCode: string
      expectedRetryable: boolean
      expectedSubstring: string
    }> = [
      {
        httpStatus: 409,
        errorCode: 'INTERVALS_NOT_CONNECTED',
        expectedRetryable: false,
        expectedSubstring: '尚未连接 Intervals.icu'
      },
      {
        httpStatus: 409,
        errorCode: 'INTERVALS_AUTH_REVOKED',
        expectedRetryable: false,
        expectedSubstring: '授权已失效'
      },
      {
        httpStatus: 403,
        errorCode: 'INTERVALS_SCOPE_MISSING',
        expectedRetryable: false,
        expectedSubstring: '缺少上传活动权限'
      },
      {
        httpStatus: 429,
        errorCode: 'RATE_LIMITED',
        expectedRetryable: true,
        expectedSubstring: '过于频繁'
      },
      {
        httpStatus: 503,
        errorCode: 'UPSTREAM_UNAVAILABLE',
        expectedRetryable: true,
        expectedSubstring: '暂时不可用'
      }
    ]

    let idx = 0
    const server = await startLoopbackServer((_req, _body, res) => {
      const current = scenarios[idx++]
      res.writeHead(current.httpStatus, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          error: {
            code: current.errorCode,
            message: 'internal stack trace secret-tok-1'
          }
        })
      )
    })

    try {
      const { identity } = makeIdentity()
      await identity.check()
      const platformDeniedSpy = vi.spyOn(identity, 'platformAccessDenied')
      const service = new IntervalsPushService()
      service.connect(identity, server.origin, true)

      for (const scenario of scenarios) {
        const res = await service.pushActivity('987654')
        expect(res.status).toBe('failed')
        if (res.status === 'failed') {
          expect(res.code).toBe(scenario.errorCode)
          expect(res.retryable).toBe(scenario.expectedRetryable)
          expect(res.message).toContain(scenario.expectedSubstring)
          expect(res.message).not.toContain('secret-tok')
          expect(res.message).not.toContain('stack trace')
        }
      }
      // INTERVALS_SCOPE_MISSING (403) must NOT revoke CycleStop platform identity
      expect(platformDeniedSpy).not.toHaveBeenCalled()
      expect(identity.snapshot().status).toBe('ready')
      await service.stop()
    } finally {
      await server.close()
    }
  })

  it('performs single forced refresh & retry on 401 for both status and push', async () => {
    const seenAuths: string[] = []
    let attempt = 0
    const server = await startLoopbackServer((req, _body, res) => {
      attempt++
      seenAuths.push(String(req.headers.authorization ?? ''))
      if (attempt === 1 || attempt === 3) {
        res.writeHead(401, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { code: 'UNAUTHENTICATED' } }))
        return
      }
      if (req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            activityId: '987654',
            connected: true,
            canPush: true,
            reason: 'OK',
            synced: false,
            syncStatus: null,
            externalId: null,
            intervalsActivityId: null,
            syncedAt: null
          })
        )
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          status: 'SYNCED',
          deduplicated: false,
          externalId: 'ext-retry-ok',
          intervalsActivityId: 'i999',
          syncedAt: '2026-12-15T10:05:00.000Z'
        })
      )
    })

    try {
      const { identity, port } = makeIdentity()
      await identity.check()
      const service = new IntervalsPushService()
      service.connect(identity, server.origin, true)

      const status = await service.getStatus('987654')
      expect(status?.canPush).toBe(true)

      const push = await service.pushActivity('987654')
      expect(push.status).toBe('synced')
      expect(seenAuths).toEqual([
        'Bearer secret-tok-1',
        'Bearer secret-tok-2',
        'Bearer secret-tok-3',
        'Bearer secret-tok-4'
      ])
      expect(port.restore).toHaveBeenCalledWith(true)
      await service.stop()
    } finally {
      await server.close()
    }
  })

  it('gracefully degrades getStatus to null on server error or timeout', async () => {
    const server = await startLoopbackServer((_req, _body, res) => {
      res.writeHead(502, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { code: 'UPSTREAM_UNAVAILABLE' } }))
    })
    try {
      const { identity } = makeIdentity()
      await identity.check()
      const service = new IntervalsPushService({ statusTimeoutMs: 500 })
      service.connect(identity, server.origin, true)

      const status = await service.getStatus('987654')
      expect(status).toBeNull()
      await service.stop()
    } finally {
      await server.close()
    }
  })
})
