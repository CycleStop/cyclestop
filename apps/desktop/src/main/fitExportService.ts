import { createHash, randomUUID } from 'node:crypto'
import { readFile, stat, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { atomicRenameWithRetry } from './platformPaths'
import type { FitExportResult, LocalFitStatus, OwnerScope } from '../shared/contracts'
import { isActivityId } from './activityResultStore'
import { ownerDirectory } from './ownerScope'

export type SaveDialogResult = {
  canceled: boolean
  filePath?: string
}

export type SaveDialogRunner = (options: {
  title: string
  defaultPath: string
  filters: Array<{ name: string; extensions: string[] }>
}) => Promise<SaveDialogResult>

export function buildDefaultFitFileName(
  activityId: string,
  suggestedName?: string | null
): string {
  const shortId = activityId.slice(0, 8)
  const rawBase = typeof suggestedName === 'string' ? suggestedName.trim() : ''
  const cleaned = rawBase
    .replace(/\.fit$/i, '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 64)
  return cleaned ? `${cleaned}-${shortId}.fit` : `cyclestop-cyclekit-${shortId}.fit`
}

export const FIT_WAL_SUFFIX = '.recording.ndjson'
export const FIT_READY_SUFFIX = '.fit.ready'

const SHA256_HEX_RE = /^[0-9a-f]{64}$/

export type FitReadyMarker = {
  version: 1
  activityId: string
  ownerScope: OwnerScope
  sha256: string
  sizeBytes: number
}

export function localFitFilePath(root: string, scope: OwnerScope, activityId: unknown): string {
  if (!isActivityId(activityId)) throw new Error('INVALID_ACTIVITY_ID')
  return join(ownerDirectory(root, scope), 'activity-results', `${activityId}.fit`)
}

export function localFitWalPath(root: string, scope: OwnerScope, activityId: unknown): string {
  if (!isActivityId(activityId)) throw new Error('INVALID_ACTIVITY_ID')
  return join(ownerDirectory(root, scope), 'activity-results', `${activityId}${FIT_WAL_SUFFIX}`)
}

export function localFitReadyMarkerPath(root: string, scope: OwnerScope, activityId: unknown): string {
  if (!isActivityId(activityId)) throw new Error('INVALID_ACTIVITY_ID')
  return join(ownerDirectory(root, scope), 'activity-results', `${activityId}${FIT_READY_SUFFIX}`)
}

async function isPendingWalAbsent(walPath: string): Promise<boolean> {
  try {
    await stat(walPath)
    // Pending WAL exists -> Runtime has not confirmed durable FIT persistence yet.
    return false
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code
    // Fail closed on EACCES/EIO/etc.; only confirmed ENOENT means WAL is absent.
    return code === 'ENOENT'
  }
}

async function readValidFitReadyMarker(
  root: string,
  scope: OwnerScope,
  activityId: string
): Promise<FitReadyMarker | null> {
  const markerPath = localFitReadyMarkerPath(root, scope, activityId)
  try {
    const raw = await readFile(markerPath, 'utf-8')
    const parsed = JSON.parse(raw) as Partial<FitReadyMarker> | null
    if (!parsed || typeof parsed !== 'object') return null
    if (parsed.version !== 1) return null
    if (parsed.activityId !== activityId || parsed.ownerScope !== scope) return null
    if (typeof parsed.sha256 !== 'string' || !SHA256_HEX_RE.test(parsed.sha256)) return null
    if (!Number.isInteger(parsed.sizeBytes) || (parsed.sizeBytes as number) <= 0) return null
    return {
      version: 1,
      activityId,
      ownerScope: scope,
      sha256: parsed.sha256,
      sizeBytes: parsed.sizeBytes as number
    }
  } catch {
    return null
  }
}

export async function inspectLocalFit(
  root: string,
  scope: OwnerScope,
  activityId: unknown
): Promise<LocalFitStatus> {
  const path = localFitFilePath(root, scope, activityId)
  const walPath = localFitWalPath(root, scope, activityId)
  const id = activityId as string
  const walAbsent = await isPendingWalAbsent(walPath)
  if (!walAbsent) {
    return { activityId: id, available: false, sizeBytes: null, pendingPersistence: true }
  }
  let fitSize: number | null = null
  try {
    const info = await stat(path)
    if (info.isFile() && info.size > 0) fitSize = info.size
  } catch {
    // Missing or unreadable FIT file is reported cleanly as unavailable.
  }
  if (fitSize === null) {
    return { activityId: id, available: false, sizeBytes: null }
  }
  // Positive durability requirement: never treat "WAL absent" alone as proof of persistence.
  const marker = await readValidFitReadyMarker(root, scope, id)
  if (!marker || marker.sizeBytes !== fitSize) {
    return { activityId: id, available: false, sizeBytes: null, pendingPersistence: true }
  }
  return { activityId: id, available: true, sizeBytes: fitSize }
}

export type ReadReadyLocalFitResult =
  | { ok: true; path: string; bytes: Buffer; status: LocalFitStatus }
  | { ok: false; status: LocalFitStatus; message: string }

function unavailableFitMessage(status: LocalFitStatus): string {
  return status.pendingPersistence
    ? '本次 FIT 文件落盘尚未确认，原件与本地缓存已保留，请重启恢复后再导出或上传。'
    : '本次记录暂无可用的 FIT 文件。'
}

export async function readReadyLocalFit(
  root: string,
  scope: OwnerScope,
  activityId: unknown
): Promise<ReadReadyLocalFitResult> {
  const status = await inspectLocalFit(root, scope, activityId)
  if (!status.available) {
    return { ok: false, status, message: unavailableFitMessage(status) }
  }
  const path = localFitFilePath(root, scope, activityId)
  const walPath = localFitWalPath(root, scope, activityId)
  const marker = await readValidFitReadyMarker(root, scope, status.activityId)
  if (!marker) {
    const pending: LocalFitStatus = {
      activityId: status.activityId,
      available: false,
      sizeBytes: null,
      pendingPersistence: true
    }
    return { ok: false, status: pending, message: unavailableFitMessage(pending) }
  }
  let bytes: Buffer
  try {
    bytes = await readFile(path)
  } catch {
    const missing: LocalFitStatus = { activityId: status.activityId, available: false, sizeBytes: null }
    return { ok: false, status: missing, message: unavailableFitMessage(missing) }
  }
  const walAbsent = await isPendingWalAbsent(walPath)
  if (!walAbsent) {
    const pending: LocalFitStatus = {
      activityId: status.activityId,
      available: false,
      sizeBytes: null,
      pendingPersistence: true
    }
    return { ok: false, status: pending, message: unavailableFitMessage(pending) }
  }
  if (bytes.byteLength === 0 || bytes.byteLength !== marker.sizeBytes) {
    const pending: LocalFitStatus = {
      activityId: status.activityId,
      available: false,
      sizeBytes: null,
      pendingPersistence: true
    }
    return { ok: false, status: pending, message: unavailableFitMessage(pending) }
  }
  const actualSha256 = createHash('sha256').update(bytes).digest('hex')
  if (actualSha256 !== marker.sha256) {
    const pending: LocalFitStatus = {
      activityId: status.activityId,
      available: false,
      sizeBytes: null,
      pendingPersistence: true
    }
    return { ok: false, status: pending, message: unavailableFitMessage(pending) }
  }
  return {
    ok: true,
    path,
    bytes,
    status: { activityId: status.activityId, available: true, sizeBytes: bytes.byteLength }
  }
}

export async function exportLocalFit(options: {
  root: string
  currentOwner(): OwnerScope
  activityId: unknown
  suggestedName?: unknown
  showSaveDialog: SaveDialogRunner
}): Promise<FitExportResult> {
  const { root, currentOwner, activityId, suggestedName, showSaveDialog } = options
  if (!isActivityId(activityId)) throw new Error('INVALID_ACTIVITY_ID')
  const owner = currentOwner()

  const status = await inspectLocalFit(root, owner, activityId)
  if (!status.available) {
    return {
      status: 'unavailable',
      code: 'FIT_NOT_AVAILABLE',
      message: status.pendingPersistence
        ? '本次 FIT 文件落盘尚未确认，原件与本地缓存已保留，请重启恢复后再导出。'
        : '本次记录暂无可导出的 FIT 文件。'
    }
  }

  const defaultPath = buildDefaultFitFileName(
    activityId,
    typeof suggestedName === 'string' ? suggestedName : null
  )
  const dialogResult = await showSaveDialog({
    title: '导出 FIT 文件',
    defaultPath,
    filters: [{ name: 'FIT 活动文件', extensions: ['fit'] }]
  })

  if (dialogResult.canceled || !dialogResult.filePath) {
    return { status: 'cancelled' }
  }
  if (currentOwner() !== owner) {
    return {
      status: 'failed',
      code: 'LOCAL_OWNER_CHANGED',
      message: '账号范围已变更，导出已取消。'
    }
  }

  const destinationPath = dialogResult.filePath
  const ready = await readReadyLocalFit(root, owner, activityId)
  if (!ready.ok) {
    return {
      status: 'unavailable',
      code: 'FIT_NOT_AVAILABLE',
      message: ready.status.pendingPersistence
        ? '本次 FIT 文件落盘尚未确认，原件与本地缓存已保留，请重启恢复后再导出。'
        : '本次记录暂无可导出的 FIT 文件。'
    }
  }
  const sourcePath = ready.path
  const sourceBytes = ready.bytes

  if (resolve(destinationPath) === resolve(sourcePath)) {
    return {
      status: 'exported',
      fileName: basename(destinationPath),
      sizeBytes: sourceBytes.byteLength
    }
  }

  const tempPath = join(
    dirname(destinationPath),
    `.${basename(destinationPath)}.${randomUUID()}.tmp`
  )
  try {
    await writeFile(tempPath, sourceBytes, { mode: 0o600, flag: 'wx' })
    await atomicRenameWithRetry(tempPath, destinationPath)
    return {
      status: 'exported',
      fileName: basename(destinationPath),
      sizeBytes: sourceBytes.byteLength
    }
  } catch {
    await unlink(tempPath).catch(() => {})
    return {
      status: 'failed',
      code: 'FIT_EXPORT_WRITE_FAILED',
      message: '导出失败，请检查目标目录权限或磁盘空间后重试。'
    }
  }
}
