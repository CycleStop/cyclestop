import { platformOriginDefault, apiOriginDefault } from '../shared/buildIdentity'
export const EMBEDDED_WEB_PARTITION = 'persist:cyclestop-web'

export const DEFAULT_EMBED_WEB_ORIGINS = [platformOriginDefault] as const
export const DEFAULT_EMBED_API_ORIGINS = [apiOriginDefault] as const

export type AllowedEmbedAuthOrigins = {
  webOrigins?: readonly string[]
  apiOrigins?: readonly string[]
  devOrigins?: readonly string[]
}

export type BeforeSendHeadersDetailsLike = {
  url: string
  requestHeaders: Record<string, string>
}

export type BeforeSendHeadersResponseLike = {
  cancel?: boolean
  requestHeaders?: Record<string, string>
}

export interface EmbeddedWebSessionLike {
  webRequest: {
    onBeforeSendHeaders(
      listener:
        | ((
            details: BeforeSendHeadersDetailsLike,
            callback: (response: BeforeSendHeadersResponseLike) => void
          ) => void)
        | null
    ): void
  }
  clearStorageData(): Promise<void>
  clearAuthCache(): Promise<void>
}

const WEB_API_PATH_RE = /^\/(?:platform\/api\/v1|agent)(?:\/|$)/
const CORE_API_PATH_RE = /^\/v1(?:\/|$)/
const LOOPBACK_ORIGIN_RE = /^http:\/\/(?:127\.0\.0\.1|localhost)(?::[0-9]+)?$/i

function normalizeAllowedOrigin(raw: string, allowLoopbackHttp: boolean): string | null {
  try {
    const parsed = new URL(raw)
    if (parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) {
      return null
    }
    if (parsed.protocol === 'https:') {
      return parsed.origin
    }
    if (allowLoopbackHttp && parsed.protocol === 'http:' && LOOPBACK_ORIGIN_RE.test(parsed.origin)) {
      return parsed.origin
    }
    return null
  } catch {
    return null
  }
}

function resolveOriginSets(allowedOrigins?: AllowedEmbedAuthOrigins | readonly string[]): {
  webOrigins: Set<string>
  apiOrigins: Set<string>
  devOrigins: Set<string>
} {
  const webOrigins = new Set<string>()
  const apiOrigins = new Set<string>()
  const devOrigins = new Set<string>()

  if (Array.isArray(allowedOrigins)) {
    for (const raw of allowedOrigins) {
      const normalized = normalizeAllowedOrigin(raw, true)
      if (!normalized) continue
      const parsed = new URL(normalized)
      if (parsed.protocol === 'http:') {
        devOrigins.add(normalized)
      } else if (parsed.hostname.startsWith('api.')) {
        apiOrigins.add(normalized)
      } else {
        webOrigins.add(normalized)
      }
    }
    return { webOrigins, apiOrigins, devOrigins }
  }

  const config = allowedOrigins as AllowedEmbedAuthOrigins | undefined
  for (const raw of config?.webOrigins ?? DEFAULT_EMBED_WEB_ORIGINS) {
    const normalized = normalizeAllowedOrigin(raw, false)
    if (normalized) webOrigins.add(normalized)
  }
  for (const raw of config?.apiOrigins ?? DEFAULT_EMBED_API_ORIGINS) {
    const normalized = normalizeAllowedOrigin(raw, false)
    if (normalized) apiOrigins.add(normalized)
  }
  for (const raw of config?.devOrigins ?? []) {
    const normalized = normalizeAllowedOrigin(raw, true)
    if (normalized) devOrigins.add(normalized)
  }
  return { webOrigins, apiOrigins, devOrigins }
}

/**
 * Pure origin + path allowlist check for 1A WebContentsView Authorization header injection.
 * Only allows exact origins and API path prefixes:
 * - webOrigins (e.g. https://example.invalid): /platform/api/v1/* and /agent/*
 * - apiOrigins (e.g. https://example.invalid): /v1/*
 * - explicit local devOrigins: /platform/api/v1/*, /agent/*, and /v1/*
 * Never allows third-party domains, subdomains, credentials-in-URL, or static assets.
 */
export function isAllowedEmbedAuthTarget(
  urlString: string,
  allowedOrigins?: AllowedEmbedAuthOrigins | readonly string[]
): boolean {
  if (typeof urlString !== 'string' || urlString.length === 0) return false
  let parsed: URL
  try {
    parsed = new URL(urlString)
  } catch {
    return false
  }
  if (parsed.username || parsed.password) return false
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false

  const { webOrigins, apiOrigins, devOrigins } = resolveOriginSets(allowedOrigins)

  if (webOrigins.has(parsed.origin) && WEB_API_PATH_RE.test(parsed.pathname)) {
    return true
  }
  if (apiOrigins.has(parsed.origin) && CORE_API_PATH_RE.test(parsed.pathname)) {
    return true
  }
  if (
    devOrigins.has(parsed.origin) &&
    (WEB_API_PATH_RE.test(parsed.pathname) || CORE_API_PATH_RE.test(parsed.pathname))
  ) {
    return true
  }
  return false
}

function isSafeToken(token: unknown): token is string {
  return typeof token === 'string' && token.length > 0 && !/[\r\n\u0000]/.test(token)
}

/**
 * Attaches network-layer Authorization header injection to the dedicated embedded WebView partition.
 * Raw tokens never enter renderer JS or DOM storage.
 */
export function attachEmbeddedWebSession(
  targetSession: EmbeddedWebSessionLike,
  getAccessToken: () => Promise<string | null> | string | null,
  allowedOrigins?: AllowedEmbedAuthOrigins | readonly string[]
): () => void {
  targetSession.webRequest.onBeforeSendHeaders((details, callback) => {
    if (!isAllowedEmbedAuthTarget(details.url, allowedOrigins)) {
      callback({ requestHeaders: details.requestHeaders })
      return
    }
    void Promise.resolve()
      .then(() => getAccessToken())
      .then(
        (token) => {
          if (!isSafeToken(token)) {
            callback({ requestHeaders: details.requestHeaders })
            return
          }
          const nextHeaders: Record<string, string> = {}
          for (const [key, value] of Object.entries(details.requestHeaders)) {
            if (key.toLowerCase() !== 'authorization') {
              nextHeaders[key] = value
            }
          }
          nextHeaders.Authorization = `Bearer ${token}`
          callback({ requestHeaders: nextHeaders })
        },
        () => {
          callback({ requestHeaders: details.requestHeaders })
        }
      )
  })

  return () => {
    targetSession.webRequest.onBeforeSendHeaders(null)
  }
}

/**
 * Atomically clears embedded WebView storage and HTTP auth cache on logout.
 */
export async function clearEmbeddedWebSession(targetSession: EmbeddedWebSessionLike): Promise<void> {
  await Promise.all([
    targetSession.clearStorageData(),
    targetSession.clearAuthCache()
  ])
}
