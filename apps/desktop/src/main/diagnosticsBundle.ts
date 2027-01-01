import { randomUUID } from 'node:crypto'
import { mkdir, open, unlink, writeFile } from 'node:fs/promises'
import { release as osReleaseFn } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import {
  formatDiagnosticsAppVersion,
  normalizeCycleStopBuildNumber
} from '../shared/buildIdentity'
import {
  FEEDBACK_CLIENT_CONTEXT_LIMITS,
  FEEDBACK_DESKTOP_LOG_MAX_CHARS,
  FEEDBACK_MAX_UPLOAD_BYTES,
  FEEDBACK_RUNTIME_LOG_MAX_CHARS,
  FEEDBACK_SOURCE,
  FEEDBACK_STATE_SNAPSHOT_MAX_BYTES,
  formatFeedbackErrorMessage,
  type DiagnosticsExportBundle,
  type DiagnosticsExportRequest,
  type DiagnosticsExportResult,
  type DiagnosticsRevealRequest,
  type DiagnosticsRevealResult,
  type FeedbackClientContext,
  type FeedbackDiagnosticsPayload,
  type FeedbackSubmitPayload,
  type FeedbackSubmitRequest,
  type FeedbackSubmitResult
} from '../shared/feedbackDiagnostics'
import type { RuntimePublicStatus, RuntimeSnapshot } from '../shared/contracts'
import { sanitizeRideRenderSummary } from '../shared/graphicsPreferences'
import type { DeviceBindings } from './deviceBindingStore'
import type { SaveDialogRunner } from './fitExportService'
import { atomicRenameWithRetry } from './platformPaths'

const MAX_ALLOWLISTED_EXPORT_PATHS = 50
const MAX_SANITIZE_DEPTH = 5
const MAX_SANITIZE_ARRAY_LEN = 40
const MAX_SANITIZE_STRING_LEN = 2_048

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
  'email',
  'phone',
  'pcmbase64',
  'pcm_base64',
  'transcript',
  'audiopayload',
  'audio_payload'
] as const

const BEARER_RE = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{4,}/gi
const CS_TOKEN_RE = /\bcs_(?:oat|pat)_[A-Za-z0-9._-]+/gi
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g
const JSON_SECRET_RE =
  /(\\"|")(authorization|cookie|set-cookie|password|passwd|refresh_token|access_token|id_token|client_secret|api_key|apikey|x-api-key|secret)(\\"|")\s*:\s*(\\"|")(?:[^"\\]|\\.)*(\\"|")/gi
const HEADER_SECRET_RE =
  /\b(authorization|cookie|set-cookie)\b(\s*:\s*)([^"'\r\n}]+)/gi
const KV_SECRET_RE =
  /\b(authorization|cookie|set-cookie|password|passwd|refresh_token|access_token|id_token|client_secret|api_key|apikey|x-api-key)\b(\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;&}\]]+)/gi
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g
const MAC_USER_PATH_RE = /(\/Users\/)([^/\s"'\\]+)/g
const WIN_ESCAPED_USER_PATH_RE = /([A-Za-z]:\\\\Users\\\\)([^\\/\s"']+)/g
const WIN_USER_PATH_RE = /([A-Za-z]:\\Users\\)([^\\/\s"']+)/g

function isForbiddenKey(key: string): boolean {
  const lower = key.toLowerCase()
  return FORBIDDEN_KEY_FRAGMENTS.some(fragment => lower.includes(fragment))
}

function truncateText(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value
  return value.slice(0, maxChars)
}

/**
 * Defense-in-depth redaction over arbitrary log/text strings before export or cloud upload.
 */
export function redactSensitiveText(input: string): string {
  if (!input) return input
  return input
    .replace(BEARER_RE, '$1 [REDACTED]')
    .replace(CS_TOKEN_RE, '[REDACTED_TOKEN]')
    .replace(JWT_RE, '[REDACTED_JWT]')
    .replace(JSON_SECRET_RE, '$1$2$3:$4[REDACTED]$5')
    .replace(HEADER_SECRET_RE, '$1$2[REDACTED]')
    .replace(KV_SECRET_RE, '$1$2[REDACTED]')
    .replace(EMAIL_RE, '[REDACTED_EMAIL]')
    .replace(MAC_USER_PATH_RE, '$1[REDACTED]')
    .replace(WIN_ESCAPED_USER_PATH_RE, '$1[REDACTED]')
    .replace(WIN_USER_PATH_RE, '$1[REDACTED]')
}

export function sanitizeDiagnosticsValue(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string') {
    const redacted = redactSensitiveText(value)
    return redacted.length > MAX_SANITIZE_STRING_LEN
      ? `${redacted.slice(0, MAX_SANITIZE_STRING_LEN)}...[truncated]`
      : redacted
  }
  if (depth >= MAX_SANITIZE_DEPTH) return '[max-depth]'
  if (Array.isArray(value)) {
    return value.slice(0, MAX_SANITIZE_ARRAY_LEN).map(item => sanitizeDiagnosticsValue(item, depth + 1))
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (entry === undefined) continue
      if (isForbiddenKey(key)) continue
      out[key] = sanitizeDiagnosticsValue(entry, depth + 1)
    }
    return out
  }
  return redactSensitiveText(String(value))
}

/**
 * Trims a multi-line log string from the oldest lines first to stay within `maxChars`,
 * aligning cleanly to a newline boundary whenever a newline exists in the retained tail.
 */
export function trimLogTailToCharLimit(text: string, maxChars: number): string {
  if (maxChars <= 0 || text.length === 0) return ''
  if (text.length <= maxChars) return text
  const sliced = text.slice(text.length - maxChars)
  const firstNewline = sliced.indexOf('\n')
  if (firstNewline >= 0 && firstNewline < sliced.length - 1) {
    return sliced.slice(firstNewline + 1)
  }
  return sliced
}

/**
 * Reads up to `maxBytes` from the end of a log file, aligns cleanly to a newline boundary
 * when truncated from the front, applies defense-in-depth redaction, and caps length.
 * Gracefully returns `undefined` when the file is missing, empty, or unreadable.
 */
export async function readSanitizedLogTail(
  filePath: string,
  maxBytes: number,
  maxChars: number = maxBytes
): Promise<string | undefined> {
  if (maxBytes <= 0 || maxChars <= 0) return undefined
  let handle: Awaited<ReturnType<typeof open>> | null = null
  try {
    handle = await open(filePath, 'r')
    const info = await handle.stat()
    if (!info.isFile() || info.size <= 0) return undefined
    const readLength = Math.min(info.size, maxBytes)
    const startOffset = info.size - readLength
    const buffer = Buffer.alloc(readLength)
    const { bytesRead } = await handle.read(buffer, 0, readLength, startOffset)
    if (bytesRead <= 0) return undefined
    let text = buffer.subarray(0, bytesRead).toString('utf8')
    if (startOffset > 0) {
      const firstNewline = text.indexOf('\n')
      if (firstNewline >= 0) {
        text = text.slice(firstNewline + 1)
      } else {
        // Drop any replacement characters left by splitting a multi-byte UTF-8 sequence.
        text = text.replace(/^\uFFFD+/, '')
      }
    }
    const redacted = redactSensitiveText(text)
    const bounded = trimLogTailToCharLimit(redacted, maxChars)
    return bounded.length > 0 ? bounded : undefined
  } catch {
    return undefined
  } finally {
    await handle?.close().catch(() => {})
  }
}

export type DiagnosticsDesktopEnvelopeLike = {
  runtimeGenerationId: string
  sessionId: string | null
  events: Array<{ event_id: string; code: string; message: string; occurred_at: number }>
  runtimeStatus: RuntimePublicStatus
}

export type DiagnosticsRuntimeHealthLike = {
  adapter?: string
  runtime_version?: string
  api_schema_version?: number
  config_schema_version?: number
  scan_window_seconds?: number
  [key: string]: unknown
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function asBoolean(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null
}

function extractDeviceProtocols(capabilities: Record<string, unknown> | null): string[] {
  if (!capabilities) return []
  const tags: string[] = []
  const protocol = asString(capabilities.protocol ?? capabilities.control_protocol)
  if (protocol) tags.push(protocol)
  if (capabilities.supports_erg === true) tags.push('ERG')
  if (capabilities.supports_simulation === true) tags.push('SIM')
  if (capabilities.supports_resistance === true) tags.push('RES')
  if (capabilities.supports_ftms === true && !tags.includes('FTMS')) tags.push('FTMS')
  if (capabilities.supports_fec === true && !tags.includes('FE-C')) tags.push('FE-C')
  return tags
}

export function buildSanitizedDeviceSummary(
  snapshot: RuntimeSnapshot | null,
  bindings: DeviceBindings | null
): string | undefined {
  const devices = asRecord(snapshot?.devices)
  const trainer = asRecord(devices?.trainer)
  const hr = asRecord(devices?.heart_rate)
  const capabilities = asRecord(devices?.capabilities)

  const trainerConn = asString(trainer?.connection ?? devices?.trainer_connection) ?? 'unknown'
  const trainerLabel = asString(trainer?.label) ?? asString(bindings?.trainer?.label)
  const protocols = extractDeviceProtocols(capabilities)
  const trainerParts = [trainerConn]
  if (protocols.length > 0) trainerParts.push(protocols.join('/'))
  const trainerSegment = trainerLabel
    ? `trainer: ${trainerLabel} (${trainerParts.join(', ')})`
    : `trainer: ${trainerConn}`

  const hrConn = asString(hr?.connection ?? devices?.hr_connection) ?? 'unknown'
  const hrLabel = asString(hr?.label) ?? asString(bindings?.heart_rate?.label)
  const hrSegment = hrLabel ? `hr: ${hrLabel} (${hrConn})` : `hr: ${hrConn}`

  const combined = redactSensitiveText(`${trainerSegment}; ${hrSegment}`)
  return truncateText(combined, FEEDBACK_CLIENT_CONTEXT_LIMITS.deviceSummary)
}

export function buildSanitizedClientContext(options: {
  appVersion: string
  buildNumber?: string | null
  platform?: string
  arch?: string
  osRelease?: string
  snapshot: RuntimeSnapshot | null
  bindings: DeviceBindings | null
}): FeedbackClientContext {
  const normalizedBuild = normalizeCycleStopBuildNumber(options.buildNumber)
  const formattedVersion = options.appVersion
    ? formatDiagnosticsAppVersion(options.appVersion, normalizedBuild)
    : 'unknown'
  const appVersion = truncateText(
    redactSensitiveText(formattedVersion),
    FEEDBACK_CLIENT_CONTEXT_LIMITS.appVersion
  )
  const platform = truncateText(
    redactSensitiveText(options.platform ?? process.platform),
    FEEDBACK_CLIENT_CONTEXT_LIMITS.platform
  )
  const arch = truncateText(
    redactSensitiveText(options.arch ?? process.arch),
    FEEDBACK_CLIENT_CONTEXT_LIMITS.arch
  )
  const osRelease = truncateText(
    redactSensitiveText(options.osRelease ?? osReleaseFn()),
    FEEDBACK_CLIENT_CONTEXT_LIMITS.osRelease
  )
  const deviceSummary = buildSanitizedDeviceSummary(options.snapshot, options.bindings)

  return {
    appVersion,
    ...(normalizedBuild ? { buildNumber: normalizedBuild } : {}),
    platform,
    arch,
    osRelease,
    ...(deviceSummary ? { deviceSummary } : {})
  }
}

function projectSafeDevice(deviceObj: Record<string, unknown> | null): Record<string, unknown> | null {
  if (!deviceObj) return null
  const op = asRecord(deviceObj.operation)
  const out: Record<string, unknown> = {
    label: asString(deviceObj.label),
    connection: asString(deviceObj.connection) ?? 'unknown'
  }
  const gen = asNumber(deviceObj.connection_generation)
  if (gen !== null) out.connectionGeneration = gen
  if (op) {
    out.operation = {
      status: asString(op.status),
      error: asString(op.error),
      capabilityError: asString(op.capability_error)
    }
  }
  return out
}

function projectSafeCapabilities(capabilities: Record<string, unknown> | null): Record<string, unknown> | null {
  if (!capabilities) return null
  const out: Record<string, unknown> = {}
  for (const [key, val] of Object.entries(capabilities)) {
    if (isForbiddenKey(key)) continue
    if (typeof val === 'boolean' || typeof val === 'number' || typeof val === 'string') {
      out[key] = typeof val === 'string' ? truncateText(redactSensitiveText(val), 64) : val
    }
  }
  return Object.keys(out).length > 0 ? out : null
}

function projectSafeCommand(command: unknown): Record<string, unknown> | null {
  const obj = asRecord(command)
  if (!obj) return null
  return {
    operation: asString(obj.operation),
    status: asString(obj.status),
    protocolResult: asString(obj.protocol_result),
    error: asString(obj.error),
    attempted: asBoolean(obj.attempted)
  }
}

export function buildSanitizedStateSnapshot(options: {
  runtimeStatus: RuntimePublicStatus
  runtimeHealth: DiagnosticsRuntimeHealthLike | null
  snapshot: RuntimeSnapshot | null
  bindings: DeviceBindings | null
  desktopEnvelope: DiagnosticsDesktopEnvelopeLike | null
  addonPathExists?: boolean | null
  recentRenderSummaries?: readonly Record<string, unknown>[]
}): Record<string, unknown> {
  const {
    runtimeStatus,
    runtimeHealth,
    snapshot,
    bindings,
    desktopEnvelope,
    addonPathExists,
    recentRenderSummaries
  } = options
  const snapRecord = asRecord(snapshot)
  const runtimeObj = asRecord(snapRecord?.runtime)
  const devicesObj = asRecord(snapRecord?.devices)
  const scanObj = asRecord(devicesObj?.scan)
  const appliedObj = asRecord(devicesObj?.applied_control)
  const prevConfirmedObj = asRecord(appliedObj?.previous_confirmed)
  const activityObj = asRecord(snapRecord?.activity)
  const fitObj = asRecord(snapRecord?.fit_recording)
  const lastEndObj = asRecord(snapRecord?.last_end)
  const lastEndCloseout = asRecord(lastEndObj?.closeout)
  const lastErrorObj = asRecord(snapRecord?.last_error)
  const inFlightCommand = snapRecord ? projectSafeCommand(snapRecord.in_flight_command) : undefined
  const runtimeReady = runtimeStatus.state === 'ready' && asBoolean(runtimeObj?.ready) === true

  const rawAlerts = Array.isArray(runtimeObj?.active_alerts) ? runtimeObj.active_alerts : []
  const activeAlerts = rawAlerts.slice(0, 20).map(item => {
    const a = asRecord(item)
    return {
      code: asString(a?.code),
      priority: asNumber(a?.priority),
      messageKey: asString(a?.message_key),
      blocksControl: asBoolean(a?.blocks_control)
    }
  })

  const rawOpLog = Array.isArray(snapRecord?.operation_log) ? snapRecord.operation_log : []
  const rawEnvelopeEvents = Array.isArray(desktopEnvelope?.events) ? desktopEnvelope.events : []
  const combinedEvents = [
    ...rawOpLog.slice(-20).map(item => {
      const ev = asRecord(item)
      return {
        source: 'runtime',
        code: asString(ev?.code),
        message: asString(ev?.message),
        occurredAt: asNumber(ev?.occurred_at)
      }
    }),
    ...rawEnvelopeEvents.slice(-20).map(ev => ({
      source: 'desktop',
      code: asString(ev.code),
      message: asString(ev.message),
      occurredAt: asNumber(ev.occurred_at)
    }))
  ].slice(-30)

  const sanitizedSummaries = (recentRenderSummaries ?? [])
    .slice(-5)
    .map(item => sanitizeRideRenderSummary(item))
    .filter((item): item is NonNullable<typeof item> => item !== null)
  const MAX_RENDER_SUMMARIES_BYTES = 24 * 1024
  const boundedSummaries = [...sanitizedSummaries]
  while (
    boundedSummaries.length > 0 &&
    Buffer.byteLength(JSON.stringify(boundedSummaries), 'utf8') > MAX_RENDER_SUMMARIES_BYTES
  ) {
    boundedSummaries.shift()
  }

  const rawSnapshot: Record<string, unknown> = {
    runtimeReady,
    ...(typeof addonPathExists === 'boolean' ? { addonPathExists } : {}),
    runtimeStatus: {
      state: runtimeStatus.state,
      ...(runtimeStatus.code ? { code: runtimeStatus.code } : {}),
      ...(runtimeStatus.detail ? { detail: truncateText(runtimeStatus.detail, 256) } : {}),
      ...(runtimeStatus.runtimeVersion ? { runtimeVersion: runtimeStatus.runtimeVersion } : {}),
      ...(runtimeStatus.apiSchemaVersion !== undefined ? { apiSchemaVersion: runtimeStatus.apiSchemaVersion } : {}),
      ...(runtimeStatus.runtimeGenerationId ? { runtimeGenerationId: runtimeStatus.runtimeGenerationId } : {})
    },
    ...(scanObj
      ? {
          scan: {
            status: asString(scanObj.status),
            generation: asNumber(scanObj.generation),
            deviceCount: Array.isArray(scanObj.devices) ? scanObj.devices.length : 0
          }
        }
      : {}),
    ...(inFlightCommand !== undefined ? { inFlightCommand } : {}),
    ...(runtimeHealth
      ? {
          runtimeHealth: {
            adapter: asString(runtimeHealth.adapter),
            runtimeVersion: asString(runtimeHealth.runtime_version),
            apiSchemaVersion: asNumber(runtimeHealth.api_schema_version),
            configSchemaVersion: asNumber(runtimeHealth.config_schema_version),
            scanWindowSeconds: asNumber(runtimeHealth.scan_window_seconds)
          }
        }
      : {}),
    ...(devicesObj
      ? {
          devices: {
            trainerConnection: asString(devicesObj.trainer_connection),
            hrConnection: asString(devicesObj.hr_connection),
            trainer: projectSafeDevice(asRecord(devicesObj.trainer)),
            heartRate: projectSafeDevice(asRecord(devicesObj.heart_rate)),
            controlAcquired: asBoolean(devicesObj.control_acquired),
            controlUncertain: asBoolean(devicesObj.control_uncertain),
            recoveryRequired: asBoolean(devicesObj.recovery_required),
            controlBlocked: asBoolean(devicesObj.control_blocked),
            capabilities: projectSafeCapabilities(asRecord(devicesObj.capabilities)),
            appliedControl: appliedObj
              ? {
                  mode: asString(appliedObj.mode),
                  targetWatts: asNumber(appliedObj.target_watts),
                  status: asString(appliedObj.status),
                  appliedAt: asNumber(appliedObj.applied_at),
                  previousConfirmedMode: asString(prevConfirmedObj?.mode),
                  previousConfirmedTargetWatts: asNumber(prevConfirmedObj?.target_watts)
                }
              : null
          }
        }
      : {}),
    ...(bindings
      ? {
          boundDevices: {
            trainerLabel: asString(bindings.trainer?.label),
            heartRateLabel: asString(bindings.heart_rate?.label)
          }
        }
      : {}),
    ...(activityObj
      ? {
          activity: {
            state: asString(activityObj.state),
            sessionKind: asString(activityObj.session_kind),
            elapsedSeconds: asNumber(activityObj.elapsed_seconds),
            durationSeconds: asNumber(activityObj.duration_seconds),
            globalMode: asString(activityObj.global_mode),
            resolvedIntentMode: asString(activityObj.resolved_intent_mode),
            intentSource: asString(activityObj.intent_source),
            resolvedIntentTargetWatts: asNumber(activityObj.resolved_intent_target_watts),
            intensityPercent: asNumber(activityObj.intensity_percent),
            endOperationStatus: asString(asRecord(activityObj.end_operation)?.status),
            endOperationErrorCode: asString(asRecord(activityObj.end_operation)?.error_code)
          }
        }
      : {}),
    ...(fitObj
      ? {
          fitRecording: {
            state: asString(fitObj.state),
            walStatus: asString(fitObj.wal_status),
            recordCount: asNumber(fitObj.record_count),
            fitAvailable: asBoolean(fitObj.fit_available),
            incompleteReason: asString(fitObj.incomplete_reason),
            errorCode: asString(fitObj.error_code)
          }
        }
      : {}),
    ...(lastErrorObj
      ? {
          lastError: {
            event: asString(lastErrorObj.event),
            error: asString(lastErrorObj.error),
            at: asNumber(lastErrorObj.at)
          }
        }
      : {}),
    ...(lastEndObj
      ? {
          lastEnd: {
            reason: asString(lastEndObj.reason),
            safe: asBoolean(lastEndObj.safe),
            release: projectSafeCommand(lastEndObj.release),
            closeout: lastEndCloseout
              ? {
                  releaseRequired: asBoolean(lastEndCloseout.release_required),
                  releaseConfirmed: asBoolean(lastEndCloseout.release_confirmed),
                  controlSafe: asBoolean(lastEndCloseout.control_safe),
                  connectionsRetained: asBoolean(lastEndCloseout.connections_retained)
                }
              : null,
            connections: asRecord(lastEndObj.connections)
              ? {
                  trainer: asString(asRecord(lastEndObj.connections)?.trainer),
                  heartRate: asString(asRecord(lastEndObj.connections)?.heart_rate)
                }
              : null
          }
        }
      : {}),
    ...(activeAlerts.length > 0 ? { activeAlerts } : {}),
    ...(combinedEvents.length > 0 ? { recentEvents: combinedEvents } : {}),
    ...(boundedSummaries.length > 0 ? { recentRenderSummaries: boundedSummaries } : {})
  }

  const sanitized = sanitizeDiagnosticsValue(rawSnapshot) as Record<string, unknown>
  return enforceStateSnapshotSizeCap(sanitized, FEEDBACK_STATE_SNAPSHOT_MAX_BYTES)
}

function enforceStateSnapshotSizeCap(
  snapshot: Record<string, unknown>,
  maxBytes: number
): Record<string, unknown> {
  const clone: Record<string, unknown> = { ...snapshot }
  const byteSize = () => Buffer.byteLength(JSON.stringify(clone), 'utf8')
  if (byteSize() <= maxBytes) return clone

  if (Array.isArray(clone.recentEvents)) {
    const events = [...clone.recentEvents]
    while (events.length > 0 && byteSize() > maxBytes) {
      events.shift()
      if (events.length === 0) delete clone.recentEvents
      else clone.recentEvents = events
    }
  }
  if (byteSize() <= maxBytes) return clone

  if (Array.isArray(clone.recentRenderSummaries)) {
    const summaries = [...clone.recentRenderSummaries]
    while (summaries.length > 0 && byteSize() > maxBytes) {
      summaries.shift()
      if (summaries.length === 0) delete clone.recentRenderSummaries
      else clone.recentRenderSummaries = summaries
    }
  }
  if (byteSize() <= maxBytes) return clone

  for (const droppable of ['activeAlerts', 'lastEnd', 'lastError', 'fitRecording', 'activity', 'devices'] as const) {
    if (droppable in clone && byteSize() > maxBytes) {
      delete clone[droppable]
    }
  }
  return byteSize() <= maxBytes
    ? clone
    : {
        runtimeReady: clone.runtimeReady ?? false,
        ...(typeof clone.addonPathExists === 'boolean' ? { addonPathExists: clone.addonPathExists } : {}),
        runtimeStatus: clone.runtimeStatus ?? { state: 'unknown' }
      }
}

function trimLogTailToFitBudget(
  payload: FeedbackSubmitPayload,
  field: 'desktopLogTail' | 'runtimeLogTail',
  maxTotalBytes: number
): void {
  const diagnostics = payload.diagnostics
  const current = diagnostics?.[field]
  if (!diagnostics || typeof current !== 'string' || current.length === 0) return

  const currentBytes = Buffer.byteLength(JSON.stringify(payload), 'utf8')
  if (currentBytes <= maxTotalBytes) return

  // Verify whether deleting the entire field fits within budget.
  const withoutField: FeedbackSubmitPayload = {
    ...payload,
    diagnostics: { ...diagnostics }
  }
  delete withoutField.diagnostics![field]
  const baseBytes = Buffer.byteLength(JSON.stringify(withoutField), 'utf8')
  if (baseBytes >= maxTotalBytes) {
    delete diagnostics[field]
    return
  }

  // Binary search the longest suffix (aligned to clean newline boundaries) that fits.
  let lo = 0
  let hi = current.length
  let best = ''
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2)
    const candidate = trimLogTailToCharLimit(current, mid)
    diagnostics[field] = candidate
    const candidateBytes = Buffer.byteLength(JSON.stringify(payload), 'utf8')
    if (candidateBytes <= maxTotalBytes) {
      best = candidate
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }

  if (best.length > 0) {
    diagnostics[field] = best
  } else {
    delete diagnostics[field]
  }
}

/**
 * Enforces hard character caps on log tails and guarantees total serialized JSON UTF-8
 * payload size stays strictly <= `maxTotalBytes` (default 480,000 bytes, safely below 512 KB).
 * When `runtimeStatus.state !== 'ready'`, trims `runtimeLogTail` first to preserve `desktopLogTail`
 * startup/crash evidence; otherwise trims `desktopLogTail` first, then `runtimeLogTail`.
 */
export function enforceFeedbackPayloadBudget(
  payload: FeedbackSubmitPayload,
  maxTotalBytes: number = FEEDBACK_MAX_UPLOAD_BYTES
): FeedbackSubmitPayload {
  const copy: FeedbackSubmitPayload = {
    source: payload.source,
    category: payload.category,
    summary: payload.summary,
    ...(payload.description !== undefined ? { description: payload.description } : {}),
    ...(payload.clientContext ? { clientContext: { ...payload.clientContext } } : {}),
    ...(payload.diagnostics ? { diagnostics: { ...payload.diagnostics } } : {})
  }

  if (copy.diagnostics) {
    if (typeof copy.diagnostics.runtimeLogTail === 'string') {
      const capped = trimLogTailToCharLimit(copy.diagnostics.runtimeLogTail, FEEDBACK_RUNTIME_LOG_MAX_CHARS)
      if (capped.length > 0) copy.diagnostics.runtimeLogTail = capped
      else delete copy.diagnostics.runtimeLogTail
    }
    if (typeof copy.diagnostics.desktopLogTail === 'string') {
      const capped = trimLogTailToCharLimit(copy.diagnostics.desktopLogTail, FEEDBACK_DESKTOP_LOG_MAX_CHARS)
      if (capped.length > 0) copy.diagnostics.desktopLogTail = capped
      else delete copy.diagnostics.desktopLogTail
    }
  }

  const stateSnapshotObj = asRecord(copy.diagnostics?.stateSnapshot)
  const runtimeStatusObj = asRecord(stateSnapshotObj?.runtimeStatus)
  const runtimeState = asString(runtimeStatusObj?.state)
  const trimOrder: Array<'desktopLogTail' | 'runtimeLogTail'> =
    runtimeState !== null && runtimeState !== 'ready'
      ? ['runtimeLogTail', 'desktopLogTail']
      : ['desktopLogTail', 'runtimeLogTail']

  for (const field of trimOrder) {
    if (Buffer.byteLength(JSON.stringify(copy), 'utf8') > maxTotalBytes) {
      trimLogTailToFitBudget(copy, field, maxTotalBytes)
    }
  }
  if (
    copy.diagnostics &&
    Buffer.byteLength(JSON.stringify(copy), 'utf8') > maxTotalBytes &&
    copy.diagnostics.stateSnapshot
  ) {
    delete copy.diagnostics.stateSnapshot
  }
  if (copy.diagnostics && Object.keys(copy.diagnostics).length === 0) {
    delete copy.diagnostics
  }

  return copy
}

export function buildDiagnosticsBundleFileName(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  const y = now.getFullYear()
  const m = pad(now.getMonth() + 1)
  const d = pad(now.getDate())
  const hh = pad(now.getHours())
  const mm = pad(now.getMinutes())
  const ss = pad(now.getSeconds())
  return `CycleStop-CycleKit-Diagnostics-${y}${m}${d}-${hh}${mm}${ss}.json`
}

export type DiagnosticsBundleServiceOptions = {
  logsDir: string
  appVersion: string
  buildNumber?: string | null
  platform?: string
  arch?: string
  osRelease?: string
  getDefaultExportDir: () => string
  getRuntimeStatus: () => RuntimePublicStatus
  getRuntimeHealth: () => DiagnosticsRuntimeHealthLike | null
  getRuntimeSnapshot: () => RuntimeSnapshot | null
  getDesktopEnvelope: () => DiagnosticsDesktopEnvelopeLike | null
  getAddonPathExists?: () => boolean | null
  readBindings: () => Promise<DeviceBindings>
  showSaveDialog: SaveDialogRunner
  openPath: (dirPath: string) => Promise<string>
  showItemInFolder: (filePath: string) => void
  submitFeedback: (payload: FeedbackSubmitPayload) => Promise<FeedbackSubmitResult>
  now?: () => Date
  logger?: {
    info?: (event: string, fields?: Record<string, unknown>) => void
    warn?: (event: string, fields?: Record<string, unknown>) => void
  }
}

export class DiagnosticsBundleService {
  private readonly exportedPaths = new Set<string>()
  private readonly recentRenderSummaries: Record<string, unknown>[] = []
  private readonly now: () => Date

  constructor(private readonly options: DiagnosticsBundleServiceOptions) {
    this.now = options.now ?? (() => new Date())
  }

  recordRenderSummary(summary: unknown): void {
    const whitelisted = sanitizeRideRenderSummary(summary)
    if (!whitelisted) return
    this.recentRenderSummaries.push(whitelisted as unknown as Record<string, unknown>)
    while (this.recentRenderSummaries.length > 5) {
      this.recentRenderSummaries.shift()
    }
    while (
      this.recentRenderSummaries.length > 0 &&
      Buffer.byteLength(JSON.stringify(this.recentRenderSummaries), 'utf8') > 24 * 1024
    ) {
      this.recentRenderSummaries.shift()
    }
  }

  getRecentRenderSummaries(): readonly Record<string, unknown>[] {
    return this.recentRenderSummaries.slice()
  }

  private rememberExportedPath(filePath: string): void {
    const normalized = resolve(filePath)
    if (this.exportedPaths.has(normalized)) {
      this.exportedPaths.delete(normalized)
    }
    this.exportedPaths.add(normalized)
    if (this.exportedPaths.size > MAX_ALLOWLISTED_EXPORT_PATHS) {
      const oldest = this.exportedPaths.values().next().value
      if (oldest) this.exportedPaths.delete(oldest)
    }
  }

  isExportedPathAllowed(filePath: string): boolean {
    if (!filePath || typeof filePath !== 'string') return false
    return this.exportedPaths.has(resolve(filePath))
  }

  async collectDiagnostics(): Promise<{
    clientContext: FeedbackClientContext
    diagnostics: FeedbackDiagnosticsPayload
  }> {
    const snapshot = this.options.getRuntimeSnapshot()
    let bindings: DeviceBindings | null = null
    try {
      bindings = await this.options.readBindings()
    } catch {
      bindings = null
    }
    let runtimeHealth: DiagnosticsRuntimeHealthLike | null = null
    try {
      runtimeHealth = this.options.getRuntimeHealth()
    } catch {
      runtimeHealth = null
    }

    const clientContext = buildSanitizedClientContext({
      appVersion: this.options.appVersion,
      buildNumber: this.options.buildNumber,
      platform: this.options.platform,
      arch: this.options.arch,
      osRelease: this.options.osRelease,
      snapshot,
      bindings
    })

    const [runtimeLogTail, desktopLogTail] = await Promise.all([
      readSanitizedLogTail(
        join(this.options.logsDir, 'runtime.jsonl'),
        FEEDBACK_RUNTIME_LOG_MAX_CHARS,
        FEEDBACK_RUNTIME_LOG_MAX_CHARS
      ),
      readSanitizedLogTail(
        join(this.options.logsDir, 'desktop.jsonl'),
        FEEDBACK_DESKTOP_LOG_MAX_CHARS,
        FEEDBACK_DESKTOP_LOG_MAX_CHARS
      )
    ])

    let addonPathExists: boolean | null = null
    if (this.options.getAddonPathExists) {
      try {
        addonPathExists = this.options.getAddonPathExists()
      } catch {
        addonPathExists = false
      }
    }

    const normalizedBuild = normalizeCycleStopBuildNumber(this.options.buildNumber)
    const stateSnapshot = buildSanitizedStateSnapshot({
      runtimeStatus: this.options.getRuntimeStatus(),
      runtimeHealth,
      snapshot,
      bindings,
      desktopEnvelope: this.options.getDesktopEnvelope(),
      addonPathExists,
      recentRenderSummaries: this.recentRenderSummaries
    })
    if (normalizedBuild) {
      stateSnapshot.buildNumber = normalizedBuild
    }

    const diagnostics: FeedbackDiagnosticsPayload = {
      ...(runtimeLogTail !== undefined ? { runtimeLogTail } : {}),
      ...(desktopLogTail !== undefined ? { desktopLogTail } : {}),
      stateSnapshot
    }

    return { clientContext, diagnostics }
  }

  async submitFeedback(request: FeedbackSubmitRequest): Promise<FeedbackSubmitResult> {
    const snapshot = this.options.getRuntimeSnapshot()
    let bindings: DeviceBindings | null = null
    try {
      bindings = await this.options.readBindings()
    } catch {
      bindings = null
    }

    const clientContext = buildSanitizedClientContext({
      appVersion: this.options.appVersion,
      buildNumber: this.options.buildNumber,
      platform: this.options.platform,
      arch: this.options.arch,
      osRelease: this.options.osRelease,
      snapshot,
      bindings
    })

    let diagnostics: FeedbackDiagnosticsPayload | undefined
    if (request.includeDiagnostics) {
      const collected = await this.collectDiagnostics()
      diagnostics = collected.diagnostics
    }

    const rawPayload: FeedbackSubmitPayload = {
      source: FEEDBACK_SOURCE,
      category: request.category,
      summary: request.summary,
      ...(request.description && request.description.length > 0 ? { description: request.description } : {}),
      clientContext,
      ...(diagnostics ? { diagnostics } : {})
    }

    const boundedPayload = enforceFeedbackPayloadBudget(rawPayload, FEEDBACK_MAX_UPLOAD_BYTES)
    const payloadBytes = Buffer.byteLength(JSON.stringify(boundedPayload), 'utf8')

    let result: FeedbackSubmitResult
    try {
      result = await this.options.submitFeedback(boundedPayload)
    } catch {
      result = {
        ok: false,
        code: 'UNAVAILABLE',
        message: formatFeedbackErrorMessage('UNAVAILABLE')
      }
    }

    if (result.ok) {
      this.options.logger?.info?.('feedback.submitted', {
        category: request.category,
        includeDiagnostics: request.includeDiagnostics,
        hasDiagnostics: result.hasDiagnostics,
        payloadBytes,
        reportCode: result.reportCode
      })
    } else {
      this.options.logger?.warn?.('feedback.submit_failed', {
        category: request.category,
        includeDiagnostics: request.includeDiagnostics,
        payloadBytes,
        code: result.code
      })
    }
    return result
  }

  async exportBundle(request: DiagnosticsExportRequest = {}): Promise<DiagnosticsExportResult> {
    const now = this.now()
    const defaultDir = this.options.getDefaultExportDir()
    const defaultPath = join(defaultDir, buildDiagnosticsBundleFileName(now))

    let dialogResult: { canceled: boolean; filePath?: string }
    try {
      dialogResult = await this.options.showSaveDialog({
        title: '导出本地诊断包',
        defaultPath,
        filters: [{ name: 'CycleStop 诊断包 (JSON)', extensions: ['json'] }]
      })
    } catch {
      return {
        ok: false,
        code: 'EXPORT_UNAVAILABLE',
        message: '未能打开保存对话框，请重试。'
      }
    }

    if (dialogResult.canceled || !dialogResult.filePath) {
      return { ok: false, canceled: true }
    }

    const destinationPath = resolve(dialogResult.filePath)
    const { clientContext, diagnostics } = await this.collectDiagnostics()

    const userNote: DiagnosticsExportBundle['userNote'] = {}
    if (request.category) userNote.category = request.category
    if (request.summary && request.summary.length > 0) userNote.summary = request.summary
    if (request.description && request.description.length > 0) userNote.description = request.description

    const bundle: DiagnosticsExportBundle = {
      schemaVersion: 1,
      exportedAt: now.toISOString(),
      clientContext,
      userNote,
      diagnostics
    }

    const content = `${JSON.stringify(bundle, null, 2)}\n`
    const sizeBytes = Buffer.byteLength(content, 'utf8')
    const tempPath = join(
      dirname(destinationPath),
      `.${basename(destinationPath)}.${randomUUID()}.tmp`
    )

    try {
      await mkdir(dirname(destinationPath), { recursive: true })
      await writeFile(tempPath, content, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
      await atomicRenameWithRetry(tempPath, destinationPath)
      this.rememberExportedPath(destinationPath)
      this.options.logger?.info?.('diagnostics.bundle_exported', {
        fileName: basename(destinationPath),
        sizeBytes
      })
      return {
        ok: true,
        filePath: destinationPath,
        fileName: basename(destinationPath),
        sizeBytes
      }
    } catch {
      await unlink(tempPath).catch(() => {})
      this.options.logger?.warn?.('diagnostics.bundle_export_failed', {
        fileName: basename(destinationPath)
      })
      return {
        ok: false,
        code: 'EXPORT_WRITE_FAILED',
        message: '导出失败，请检查目标目录权限或磁盘空间后重试。'
      }
    }
  }

  async revealFile(request: DiagnosticsRevealRequest): Promise<DiagnosticsRevealResult> {
    if (request.target === 'logs_dir') {
      try {
        await mkdir(this.options.logsDir, { recursive: true })
        const errText = await this.options.openPath(this.options.logsDir)
        if (typeof errText === 'string' && errText.trim().length > 0) {
          return {
            ok: false,
            code: 'REVEAL_FAILED',
            message: '未能打开日志目录，请检查系统权限后重试。'
          }
        }
        return { ok: true, target: 'logs_dir' }
      } catch {
        return {
          ok: false,
          code: 'REVEAL_FAILED',
          message: '未能打开日志目录，请检查系统权限后重试。'
        }
      }
    }

    const normalized = resolve(request.filePath)
    if (!this.exportedPaths.has(normalized)) {
      return {
        ok: false,
        code: 'PATH_NOT_ALLOWED',
        message: '仅允许打开本次导出的诊断包文件。'
      }
    }

    try {
      this.options.showItemInFolder(normalized)
      return { ok: true, target: 'exported_file' }
    } catch {
      return {
        ok: false,
        code: 'REVEAL_FAILED',
        message: '未能打开导出文件所在文件夹。'
      }
    }
  }
}
