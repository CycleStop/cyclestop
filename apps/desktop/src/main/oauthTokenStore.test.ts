import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  OAUTH_DCR_CLIENTS_FILENAME,
  OAUTH_SESSION_FILENAME,
  OAuthTokenStore,
  type OAuthSessionRecord,
  type SecretStorage
} from './oauthTokenStore'

function createMockSecretStorage(available = true): SecretStorage {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plainText: string) => Buffer.from(`ENC:${Buffer.from(plainText, 'utf8').toString('base64')}`, 'utf8'),
    decryptString: (encrypted: Buffer) => {
      const text = encrypted.toString('utf8')
      if (!text.startsWith('ENC:')) throw new Error('DECRYPT_FAILED')
      return Buffer.from(text.slice(4), 'base64').toString('utf8')
    }
  }
}

const sampleRecord: OAuthSessionRecord = {
  clientId: 'client-desktop-123',
  redirectUriBase: 'http://127.0.0.1/oauth/callback',
  accessToken: 'at_secret_access_token_xyz',
  refreshToken: 'rt_secret_refresh_token_abc',
  expiresAt: Date.now() + 86_400_000,
  scopes: ['read:profile', 'desktop:embed'],
  issuer: 'https://example.invalid'
}

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'cyclekit-oauth-store-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('OAuthTokenStore', () => {
  it('encrypts and persists session to oauth-session.enc.json with mode 0600 and never stores plaintext tokens', async () => {
    const storage = createMockSecretStorage(true)
    const store = new OAuthTokenStore(root, storage)

    await store.write(sampleRecord)

    const diskPath = join(root, OAUTH_SESSION_FILENAME)
    const rawDisk = await readFile(diskPath, 'utf8')
    expect(rawDisk).not.toContain(sampleRecord.accessToken)
    expect(rawDisk).not.toContain(sampleRecord.refreshToken)
    expect(JSON.parse(rawDisk)).toMatchObject({ version: 1, encrypted: expect.any(String) })

    if (process.platform !== 'win32') {
      const info = await stat(diskPath)
      expect(info.mode & 0o777).toBe(0o600)
    }

    // Fresh store instance reads and decrypts from disk
    const reloaded = new OAuthTokenStore(root, storage)
    expect(await reloaded.read()).toEqual(sampleRecord)
  })

  it('fails closed when OS safeStorage encryption is unavailable: memory-only, zero disk writes', async () => {
    const unavailable = createMockSecretStorage(false)
    const store = new OAuthTokenStore(root, unavailable)

    await store.write(sampleRecord)
    expect(await store.read()).toEqual(sampleRecord)

    // No file created on disk
    await expect(readFile(join(root, OAUTH_SESSION_FILENAME), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })

    // A fresh instance cannot read plaintext from disk
    const fresh = new OAuthTokenStore(root, unavailable)
    expect(await fresh.read()).toBeNull()
  })

  it('clears memory and removes encrypted file atomically', async () => {
    const storage = createMockSecretStorage(true)
    const store = new OAuthTokenStore(root, storage)
    await store.write(sampleRecord)

    await store.clear()
    expect(await store.read()).toBeNull()
    await expect(readFile(join(root, OAUTH_SESSION_FILENAME), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('returns null safely on corrupt or undecryptable files', async () => {
    const storage = createMockSecretStorage(true)
    await writeFile(join(root, OAUTH_SESSION_FILENAME), JSON.stringify({ version: 1, encrypted: Buffer.from('BAD').toString('base64') }))
    const store = new OAuthTokenStore(root, storage)
    expect(await store.read()).toBeNull()
  })

  it('rejects malformed session records with CRLF injection', async () => {
    const storage = createMockSecretStorage(true)
    const store = new OAuthTokenStore(root, storage)
    await expect(store.write({ ...sampleRecord, accessToken: 'bad\r\ntoken' })).rejects.toThrow('INVALID_OAUTH_SESSION_RECORD')
  })

  it('persists DCR client_id cache across reloads, survives session clear, and supports targeted eviction', async () => {
    const storage = createMockSecretStorage(true)
    const store = new OAuthTokenStore(root, storage)
    const keyDev = 'https://api-staging.example.invalid|/oauth/callback|desktop:embed read:profile'
    const keyProd = 'https://api-prod.example.invalid|/oauth/callback|desktop:embed read:profile'

    await store.write(sampleRecord)
    await store.writeClientId(keyDev, 'cs_oc_dev_123')
    await store.writeClientId(keyProd, 'cs_oc_prod_456')

    const dcrPath = join(root, OAUTH_DCR_CLIENTS_FILENAME)
    if (process.platform !== 'win32') {
      const info = await stat(dcrPath)
      expect(info.mode & 0o777).toBe(0o600)
    }

    // Logging out clears encrypted tokens but preserves cached DCR client_ids
    await store.clear()
    expect(await store.read()).toBeNull()

    const reloaded = new OAuthTokenStore(root, storage)
    expect(await reloaded.readClientId(keyDev)).toBe('cs_oc_dev_123')
    expect(await reloaded.readClientId(keyProd)).toBe('cs_oc_prod_456')

    // Clearing one key leaves others intact
    await reloaded.clearClientId(keyDev)
    const reloaded2 = new OAuthTokenStore(root, storage)
    expect(await reloaded2.readClientId(keyDev)).toBeNull()
    expect(await reloaded2.readClientId(keyProd)).toBe('cs_oc_prod_456')

    // Clearing the final key cleans up the cache file
    await reloaded2.clearClientId(keyProd)
    await expect(readFile(dcrPath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
