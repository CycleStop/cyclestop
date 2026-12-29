import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  DEFAULT_DESKTOP_LOG_MAX_BYTES,
  DesktopJsonlLogger,
  sanitizeLogFields,
  sanitizeUrlForLog,
  type DesktopLogRecord
} from './desktopLogger'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cyclekit-desktop-logger-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('DesktopJsonlLogger', () => {
  it('writes structured JSONL records, creates log directories, and strips secrets/audio/transcripts', () => {
    const dir = makeTempDir()
    const logPath = join(dir, 'logs', 'desktop.jsonl')
    const logger = new DesktopJsonlLogger({
      logPath,
      now: () => '2026-12-12T01:40:00.000Z'
    })

    expect(logger.maxBytes).toBe(DEFAULT_DESKTOP_LOG_MAX_BYTES)

    logger.info('app.boot', {
      isPackaged: true,
      version: '0.5.1',
      adapter: 'ble',
      // Forbidden keys that MUST be stripped at top-level and nested levels:
      OPENAI_API_KEY: 'sk-secret-openai',
      authToken: 'bearer-secret-token',
      cookie: 'sid=supersecret',
      authorization: 'Bearer xyz',
      pcmBase64: 'AAAA////BBBB',
      transcript: 'private voice transcript',
      nested: {
        keepMe: 'ok',
        api_key: 'sk-nested-secret',
        password: 'hunter2',
        pcm_base64: 'CCCCDDDD'
      }
    })

    const raw = readFileSync(logPath, 'utf8')
    expect(raw).not.toContain('sk-secret-openai')
    expect(raw).not.toContain('bearer-secret-token')
    expect(raw).not.toContain('supersecret')
    expect(raw).not.toContain('Bearer xyz')
    expect(raw).not.toContain('AAAA////BBBB')
    expect(raw).not.toContain('private voice transcript')
    expect(raw).not.toContain('sk-nested-secret')
    expect(raw).not.toContain('hunter2')
    expect(raw).not.toContain('CCCCDDDD')

    const lines = raw.trim().split('\n')
    expect(lines).toHaveLength(1)
    const parsed = JSON.parse(lines[0]!) as DesktopLogRecord
    expect(parsed).toEqual({
      ts: '2026-12-12T01:40:00.000Z',
      level: 'info',
      source: 'desktop-main',
      event: 'app.boot',
      fields: {
        isPackaged: true,
        version: '0.5.1',
        adapter: 'ble',
        nested: {
          keepMe: 'ok'
        }
      }
    })
  })

  it('rotates desktop.jsonl -> desktop.jsonl.1 when file size reaches maxBytes and overwrites old .1', () => {
    const dir = makeTempDir()
    const logPath = join(dir, 'logs', 'desktop.jsonl')
    const rotatedPath = `${logPath}.1`
    const logger = new DesktopJsonlLogger({
      logPath,
      maxBytes: 220,
      now: () => '2026-12-12T01:40:00.000Z'
    })

    // First batch exceeds 220 bytes across 3 lines -> triggers rotation on subsequent write
    logger.info('event.one', { seq: 1, detail: 'a'.repeat(80) })
    logger.info('event.two', { seq: 2, detail: 'b'.repeat(80) })
    expect(existsSync(rotatedPath)).toBe(false)

    logger.info('event.three', { seq: 3, detail: 'c'.repeat(80) })
    expect(existsSync(rotatedPath)).toBe(true)

    const rotatedFirst = readFileSync(rotatedPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as DesktopLogRecord)
    const activeFirst = readFileSync(logPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as DesktopLogRecord)
    expect(rotatedFirst.map((r) => r.event)).toEqual(['event.one', 'event.two'])
    expect(activeFirst.map((r) => r.event)).toEqual(['event.three'])

    // Trigger a second rotation -> overwrites .1 cleanly with the newer batch
    logger.info('event.four', { seq: 4, detail: 'd'.repeat(120) })
    logger.info('event.five', { seq: 5, detail: 'e'.repeat(40) })

    const rotatedSecond = readFileSync(rotatedPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as DesktopLogRecord)
    const activeSecond = readFileSync(logPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as DesktopLogRecord)
    expect(rotatedSecond.map((r) => r.event)).toEqual(['event.three', 'event.four'])
    expect(activeSecond.map((r) => r.event)).toEqual(['event.five'])
  })

  it('bridges UtilityRuntimeSupervisor logs to desktop.jsonl and mirrors stderr only when enabled', () => {
    const dir = makeTempDir()
    const logPath = join(dir, 'logs', 'desktop.jsonl')
    const stderrLines: string[] = []
    const loggerWithMirror = new DesktopJsonlLogger({
      logPath,
      mirrorToStderr: true,
      now: () => '2026-12-12T01:41:00.000Z',
      writeStderr: (line) => stderrLines.push(line)
    })

    loggerWithMirror.supervisorLogger()({
      level: 'warn',
      stream: 'stderr',
      generationId: 'gen-12345678-abcd',
      message: 'worker warning line',
      timestamp: 1_700_000_000_000
    })

    expect(stderrLines).toEqual(['[utility-runtime:stderr:gen-1234] worker warning line\n'])

    const stderrSilent = vi.fn()
    const loggerPackaged = new DesktopJsonlLogger({
      logPath,
      mirrorToStderr: false,
      now: () => '2026-12-12T01:41:01.000Z',
      writeStderr: stderrSilent
    })
    loggerPackaged.supervisorLogger()({
      level: 'info',
      stream: 'lifecycle',
      generationId: 'gen-12345678-abcd',
      message: 'worker ready',
      timestamp: 1_700_000_001_000
    })
    expect(stderrSilent).not.toHaveBeenCalled()

    const records = readFileSync(logPath, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as DesktopLogRecord)
    expect(records).toHaveLength(2)
    expect(records[0]).toMatchObject({
      level: 'warn',
      source: 'supervisor',
      event: 'runtime.worker_log',
      fields: { stream: 'stderr', generationId: 'gen-12345678-abcd', message: 'worker warning line' }
    })
    expect(records[1]).toMatchObject({
      level: 'info',
      source: 'supervisor',
      event: 'runtime.worker_log',
      fields: { stream: 'lifecycle', generationId: 'gen-12345678-abcd', message: 'worker ready' }
    })
  })

  it('sanitizes URLs to scheme/origin only and never throws on unwritable log paths', () => {
    expect(sanitizeUrlForLog('file:///sandbox/user/CycleStop.app/Contents/Resources/index.html?x=1')).toBe('file:///')
    expect(sanitizeUrlForLog('file:///')).toBe('file:///')
    expect(sanitizeUrlForLog('https://example.invalid/agent?token=secret123#frag')).toBe('https://example.invalid')
    expect(sanitizeUrlForLog('http://127.0.0.1:5173/training?code=abc')).toBe('http://127.0.0.1:5173')
    expect(sanitizeUrlForLog('   ')).toBeNull()
    expect(sanitizeUrlForLog(undefined)).toBeNull()
    expect(sanitizeUrlForLog('not a valid url')).toBe('[invalid-url]')

    expect(sanitizeLogFields({ token: 'x', pcmBase64: 'y' })).toBeUndefined()

    // Parent path is a regular file -> mkdirSync/appendFileSync fails, MUST be swallowed cleanly.
    const dir = makeTempDir()
    const blockerFile = join(dir, 'not-a-directory')
    writeFileSync(blockerFile, 'occupied', 'utf8')
    const logger = new DesktopJsonlLogger({ logPath: join(blockerFile, 'desktop.jsonl') })
    expect(() => logger.error('before_quit', { safe: false })).not.toThrow()
  })
})
