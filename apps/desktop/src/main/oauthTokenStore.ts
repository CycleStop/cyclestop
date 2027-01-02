import { randomUUID } from 'node:crypto'
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { atomicRenameWithRetry } from './platformPaths'
import { object } from './localJson'

export const OAUTH_SESSION_FILENAME = 'oauth-session.enc.json'
export const OAUTH_DCR_CLIENTS_FILENAME = 'oauth-dcr-clients.json'

type DcrClientCacheFile = {
  version: 1
  clients: Record<string, string>
}

export interface SecretStorage {
  isEncryptionAvailable(): boolean
  encryptString(plainText: string): Buffer
  decryptString(encrypted: Buffer): string
}

export type OAuthSessionRecord = {
  clientId: string
  redirectUriBase?: string
  accessToken: string
  refreshToken: string
  expiresAt: number
  scopes: string[]
  issuer: string
}

type EncryptedEnvelope = {
  version: 1
  encrypted: string
}

function isNonEmptySafeToken(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && !/[\r\n\u0000]/.test(value)
}

function parseSessionRecord(raw: unknown): OAuthSessionRecord | null {
  const item = object(raw)
  if (!item) return null
  if (
    !isNonEmptySafeToken(item.clientId) ||
    !isNonEmptySafeToken(item.accessToken) ||
    !isNonEmptySafeToken(item.refreshToken) ||
    typeof item.expiresAt !== 'number' ||
    !Number.isFinite(item.expiresAt) ||
    item.expiresAt <= 0 ||
    !Array.isArray(item.scopes) ||
    !item.scopes.every((s): s is string => typeof s === 'string' && s.length > 0) ||
    !isNonEmptySafeToken(item.issuer)
  ) {
    return null
  }
  if (item.redirectUriBase !== undefined && typeof item.redirectUriBase !== 'string') {
    return null
  }
  return {
    clientId: item.clientId,
    ...(item.redirectUriBase !== undefined ? { redirectUriBase: item.redirectUriBase } : {}),
    accessToken: item.accessToken,
    refreshToken: item.refreshToken,
    expiresAt: item.expiresAt,
    scopes: [...item.scopes],
    issuer: item.issuer
  }
}

function cloneRecord(record: OAuthSessionRecord): OAuthSessionRecord {
  return {
    ...record,
    scopes: [...record.scopes]
  }
}

async function writeAtomicMode600(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const tempPath = `${path}.${randomUUID()}.tmp`
  try {
    await writeFile(tempPath, content, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
    await atomicRenameWithRetry(tempPath, path)
  } finally {
    await unlink(tempPath).catch(() => {})
  }
}

/**
 * Encrypted OAuth session persistence backed by Electron safeStorage (or an injected SecretStorage).
 * Fail-closed: when OS encryption is unavailable, tokens remain memory-only and are never written in plaintext.
 */
export class OAuthTokenStore {
  readonly filePath: string
  readonly dcrCacheFilePath: string
  private memoryCache: OAuthSessionRecord | null = null
  private loadedFromDisk = false
  private dcrClientsCache: Map<string, string> | null = null

  constructor(
    userData: string,
    private readonly secretStorage: SecretStorage
  ) {
    this.filePath = join(userData, OAUTH_SESSION_FILENAME)
    this.dcrCacheFilePath = join(userData, OAUTH_DCR_CLIENTS_FILENAME)
  }

  private async loadDcrClients(): Promise<Map<string, string>> {
    if (this.dcrClientsCache) return this.dcrClientsCache
    const loaded = new Map<string, string>()
    try {
      const rawText = await readFile(this.dcrCacheFilePath, 'utf8')
      const parsed = object(JSON.parse(rawText)) as Partial<DcrClientCacheFile> | null
      const clients = object(parsed?.clients)
      if (parsed?.version === 1 && clients) {
        for (const [key, value] of Object.entries(clients)) {
          if (isNonEmptySafeToken(key) && isNonEmptySafeToken(value)) {
            loaded.set(key, value)
          }
        }
      }
    } catch {
      // Missing or corrupt cache file is non-fatal; starts with an empty map.
    }
    this.dcrClientsCache = loaded
    return loaded
  }

  async readClientId(cacheKey: string): Promise<string | null> {
    if (!isNonEmptySafeToken(cacheKey)) return null
    const clients = await this.loadDcrClients()
    return clients.get(cacheKey) ?? null
  }

  async writeClientId(cacheKey: string, clientId: string): Promise<void> {
    if (!isNonEmptySafeToken(cacheKey) || !isNonEmptySafeToken(clientId)) {
      throw new Error('INVALID_OAUTH_DCR_CLIENT_CACHE_ENTRY')
    }
    const clients = await this.loadDcrClients()
    clients.set(cacheKey, clientId)
    const payload: DcrClientCacheFile = {
      version: 1,
      clients: Object.fromEntries(clients.entries())
    }
    await writeAtomicMode600(this.dcrCacheFilePath, JSON.stringify(payload))
  }

  async clearClientId(cacheKey: string): Promise<void> {
    if (!isNonEmptySafeToken(cacheKey)) return
    const clients = await this.loadDcrClients()
    if (!clients.delete(cacheKey)) return
    if (clients.size === 0) {
      await unlink(this.dcrCacheFilePath).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
      })
      return
    }
    const payload: DcrClientCacheFile = {
      version: 1,
      clients: Object.fromEntries(clients.entries())
    }
    await writeAtomicMode600(this.dcrCacheFilePath, JSON.stringify(payload))
  }

  async read(): Promise<OAuthSessionRecord | null> {
    if (this.memoryCache) return cloneRecord(this.memoryCache)
    if (this.loadedFromDisk) return null
    if (!this.secretStorage.isEncryptionAvailable()) {
      return null
    }
    this.loadedFromDisk = true
    let rawText: string
    try {
      rawText = await readFile(this.filePath, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      return null
    }
    try {
      const envelope = object(JSON.parse(rawText)) as Partial<EncryptedEnvelope> | null
      if (envelope?.version !== 1 || typeof envelope.encrypted !== 'string' || envelope.encrypted.length === 0) {
        return null
      }
      const decrypted = this.secretStorage.decryptString(Buffer.from(envelope.encrypted, 'base64'))
      const parsed = parseSessionRecord(JSON.parse(decrypted))
      if (!parsed) return null
      this.memoryCache = parsed
      return cloneRecord(parsed)
    } catch {
      return null
    }
  }

  async write(record: OAuthSessionRecord): Promise<void> {
    const validated = parseSessionRecord(record)
    if (!validated) {
      throw new Error('INVALID_OAUTH_SESSION_RECORD')
    }
    this.memoryCache = validated
    this.loadedFromDisk = true
    if (!this.secretStorage.isEncryptionAvailable()) {
      // Fail-closed: never write plaintext tokens to disk.
      return
    }
    const encrypted = this.secretStorage.encryptString(JSON.stringify(validated)).toString('base64')
    const envelope: EncryptedEnvelope = { version: 1, encrypted }
    await writeAtomicMode600(this.filePath, JSON.stringify(envelope))
  }

  async clear(): Promise<void> {
    this.memoryCache = null
    this.loadedFromDisk = true
    await unlink(this.filePath).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
    })
  }
}
