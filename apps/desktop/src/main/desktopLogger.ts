import { appendFileSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { dirname } from 'node:path'

import type { UtilityRuntimeLogEntry } from './utilityRuntimeSupervisor'

export const DEFAULT_DESKTOP_LOG_MAX_BYTES = 10 * 1024 * 1024 // 10 MB

export type DesktopLogLevel = 'info' | 'warn' | 'error'

export type DesktopLogRecord = {
  ts: string
  level: DesktopLogLevel
  source: string
  event: string
  fields?: Record<string, unknown>
}

export type DesktopJsonlLoggerOptions = {
  logPath: string
  maxBytes?: number
  mirrorToStderr?: boolean
  source?: string
  now?: () => string
  writeStderr?: (line: string) => void
}

const MAX_LOG_STRING_LENGTH = 2_048
const MAX_SANITIZE_DEPTH = 4

// Case-insensitive forbidden field-name fragments: secrets, credentials, cookies,
// raw audio payloads, or ASR transcripts must NEVER be persisted to desktop.jsonl.
const FORBIDDEN_KEY_FRAGMENTS = [
  'token',
  'secret',
  'password',
  'passwd',
  'cookie',
  'authorization',
  'auth_header',
  'apikey',
  'api_key',
  'pcmbase64',
  'pcm_base64',
  'transcript',
  'audiopayload',
  'audio_payload'
] as const

function isForbiddenLogKey(key: string): boolean {
  const normalized = key.toLowerCase()
  return FORBIDDEN_KEY_FRAGMENTS.some((fragment) => normalized.includes(fragment))
}

function sanitizeValue(value: unknown, depth: number): unknown {
  if (value === null || value === undefined) return value
  if (typeof value === 'boolean' || typeof value === 'number') {
    return typeof value === 'number' && !Number.isFinite(value) ? null : value
  }
  if (typeof value === 'string') {
    return value.length > MAX_LOG_STRING_LENGTH
      ? `${value.slice(0, MAX_LOG_STRING_LENGTH)}...[truncated]`
      : value
  }
  if (value instanceof Error) {
    return {
      name: value.name,
      message: sanitizeValue(value.message, depth + 1)
    }
  }
  if (depth >= MAX_SANITIZE_DEPTH) {
    return '[max-depth]'
  }
  if (Array.isArray(value)) {
    return value.slice(0, 32).map((item) => sanitizeValue(item, depth + 1))
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (entry === undefined) continue
      if (isForbiddenLogKey(key)) continue
      out[key] = sanitizeValue(entry, depth + 1)
    }
    return out
  }
  return String(value)
}

/**
 * Strips any secret/credential/audio/transcript keys recursively before persisting
 * structured fields to `desktop.jsonl`.
 */
export function sanitizeLogFields(
  fields?: Record<string, unknown>
): Record<string, unknown> | undefined {
  if (!fields) return undefined
  const out: Record<string, unknown> = {}
  let count = 0
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue
    if (isForbiddenLogKey(key)) continue
    out[key] = sanitizeValue(value, 0)
    count += 1
  }
  return count > 0 ? out : undefined
}

/**
 * Sanitizes a URL to scheme/origin only so local user home paths, query tokens,
 * or sensitive path fragments are never written to `desktop.jsonl`.
 */
export function sanitizeUrlForLog(url: string | null | undefined): string | null {
  if (!url || typeof url !== 'string') return null
  const trimmed = url.trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol === 'file:') return 'file:///'
    if (
      parsed.protocol === 'http:' ||
      parsed.protocol === 'https:' ||
      parsed.protocol === 'ws:' ||
      parsed.protocol === 'wss:'
    ) {
      return parsed.origin
    }
    return `${parsed.protocol}//`
  } catch {
    return '[invalid-url]'
  }
}

/**
 * Zero-dependency persistent JSONL logger for Electron Main (`<stateRoot>/logs/desktop.jsonl`).
 *
 * - Rotates `.jsonl` -> `.jsonl.1` (overwriting prior `.1`) once file size reaches `maxBytes` (default 10 MB).
 * - Best-effort non-throwing I/O: logging errors never fail or interrupt app/runtime operations.
 * - Recursively strips secret/credential/cookie/raw-audio/transcript keys.
 */
export class DesktopJsonlLogger {
  readonly logPath: string
  readonly maxBytes: number
  private readonly mirrorToStderr: boolean
  private readonly source: string
  private readonly now: () => string
  private readonly writeStderr: (line: string) => void
  private dirEnsured = false

  constructor(options: DesktopJsonlLoggerOptions) {
    this.logPath = options.logPath
    this.maxBytes = Math.max(1, options.maxBytes ?? DEFAULT_DESKTOP_LOG_MAX_BYTES)
    this.mirrorToStderr = options.mirrorToStderr === true
    this.source = options.source ?? 'desktop-main'
    this.now = options.now ?? (() => new Date().toISOString())
    this.writeStderr = options.writeStderr ?? ((line) => {
      try {
        process.stderr.write(line)
      } catch {
        // Ignore broken stderr pipe.
      }
    })
  }

  log(
    level: DesktopLogLevel,
    event: string,
    fields?: Record<string, unknown>,
    sourceOverride?: string
  ): void {
    const sanitizedFields = sanitizeLogFields(fields)
    const record: DesktopLogRecord = {
      ts: this.now(),
      level,
      source: sourceOverride ?? this.source,
      event,
      ...(sanitizedFields ? { fields: sanitizedFields } : {})
    }
    let line: string
    try {
      line = `${JSON.stringify(record)}\n`
    } catch {
      return
    }
    this.appendBestEffort(line)
  }

  info(event: string, fields?: Record<string, unknown>): void {
    this.log('info', event, fields)
  }

  warn(event: string, fields?: Record<string, unknown>): void {
    this.log('warn', event, fields)
  }

  error(event: string, fields?: Record<string, unknown>): void {
    this.log('error', event, fields)
  }

  /**
   * Returns a `UtilityRuntimeSupervisor` `logger` callback that ALWAYS persists
   * worker lifecycle/stdout/stderr entries to `desktop.jsonl` and optionally mirrors
   * to `stderr` (e.g., in development builds).
   */
  supervisorLogger(): (entry: UtilityRuntimeLogEntry) => void {
    return (entry) => {
      this.log(
        entry.level,
        'runtime.worker_log',
        {
          stream: entry.stream,
          generationId: entry.generationId,
          message: entry.message
        },
        'supervisor'
      )
      if (this.mirrorToStderr) {
        const prefix = `[utility-runtime:${entry.stream}:${entry.generationId.slice(0, 8)}]`
        this.writeStderr(`${prefix} ${entry.message}\n`)
      }
    }
  }

  private appendBestEffort(line: string): void {
    try {
      if (!this.dirEnsured) {
        mkdirSync(dirname(this.logPath), { recursive: true })
        this.dirEnsured = true
      }
      this.rotateIfNeeded()
      appendFileSync(this.logPath, line, 'utf8')
    } catch {
      this.dirEnsured = false
      // Best-effort I/O only: never throw from production logger.
    }
  }

  private rotateIfNeeded(): void {
    let size = 0
    try {
      size = statSync(this.logPath).size
    } catch {
      return
    }
    if (size < this.maxBytes) return
    const rotatedPath = `${this.logPath}.1`
    try {
      renameSync(this.logPath, rotatedPath)
    } catch {
      try {
        rmSync(rotatedPath, { force: true })
        renameSync(this.logPath, rotatedPath)
      } catch {
        // Ignore rotation failure and allow best-effort append.
      }
    }
  }
}
