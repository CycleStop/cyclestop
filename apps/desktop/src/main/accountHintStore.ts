import { randomUUID } from 'node:crypto'
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { atomicRenameSyncWithRetry } from './platformPaths'
import type { OfflineAccountHint } from '../shared/contracts'
import { canonicalUserId, isIsoDate, object } from './localJson'

export class AccountHintClearError extends Error {
  readonly code = 'ACCOUNT_HINT_CLEAR_FAILED'
  constructor() { super('ACCOUNT_HINT_CLEAR_FAILED') }
}

function parse(value: unknown): OfflineAccountHint | null {
  const item = object(value)
  if (item?.revoked === true) return null
  if (!item || Object.keys(item).length !== 4 || item.version !== 1 || !canonicalUserId(item.userId)
      || (item.nickname !== null && typeof item.nickname !== 'string') || !isIsoDate(item.updatedAt)) return null
  return { userId: item.userId, nickname: item.nickname, updatedAt: item.updatedAt }
}

/** This tiny file is read before the first identity snapshot and changed synchronously with identity. */
export class AccountHintStore {
  private readonly path: string
  constructor(userData: string) { this.path = join(userData, 'account-hint.json') }

  read(): OfflineAccountHint | null {
    try { return parse(JSON.parse(readFileSync(this.path, 'utf8'))) } catch { return null }
  }

  write(hint: OfflineAccountHint): void {
    const data = parse({ version: 1, userId: hint.userId, nickname: hint.nickname, updatedAt: hint.updatedAt })
    if (!data) throw new Error('INVALID_ACCOUNT_HINT')
    this.replace(JSON.stringify({ version: 1, ...data }))
  }

  private replace(data: string): void {
    const temp = this.path + '.' + randomUUID() + '.tmp'
    try {
      writeFileSync(temp, data, { mode: 0o600, flag: 'wx', flush: true })
      atomicRenameSyncWithRetry(temp, this.path)
    } finally {
      try { unlinkSync(temp) } catch {}
    }
  }

  clear(): void {
    try { unlinkSync(this.path); return } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    }
    const tombstone = JSON.stringify({ version: 1, revoked: true, updatedAt: new Date().toISOString() })
    try { this.replace(tombstone); return } catch { /* Directory permissions may prevent rename. */ }
    try {
      writeFileSync(this.path, tombstone, { mode: 0o600, flush: true })
    } catch { throw new AccountHintClearError() }
  }
}
