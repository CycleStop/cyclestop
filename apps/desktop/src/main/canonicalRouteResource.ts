import { createHash } from 'node:crypto'

export const idPattern = /^[a-z0-9-]{1,256}$/
export const hashPattern = /^sha256:[a-f0-9]{64}$/
export const arrayKeys = ['xMeters', 'yAltitudeMeters', 'zMeters', 'gradePercent', 'curvature']

export function exact(value: unknown, keys: string[], label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).length !== keys.length || !keys.every(key => Object.hasOwn(value, key))) {
    throw new Error(`${label} has unknown or missing fields`)
  }
  return value as Record<string, unknown>
}

export function text(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim() || /[\uD800-\uDFFF]/u.test(value)) {
    throw new Error(`Invalid ${label}`)
  }
  return value
}

export function finite(value: unknown, label: string, min = -Infinity, max = Infinity): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new Error(`Invalid ${label}`)
  }
  return value
}

export function integer(value: unknown, label: string, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  const n = finite(value, label, min, max)
  if (!Number.isSafeInteger(n)) throw new Error(`Invalid ${label}`)
  return n
}

// Match officialCatalogSync's RFC 8785 serialization, including UTF-16 key order.
export function canonicalize(value: unknown): string {
  if (typeof value === 'number') finite(value, 'canonical number')
  if (typeof value === 'string' && /[\uD800-\uDFFF]/u.test(value)) throw new Error('Invalid canonical string')
  if (Array.isArray(value)) return '[' + value.map(canonicalize).join(',') + ']'
  if (value !== null && typeof value === 'object') {
    const obj = value as Record<string, unknown>
    return '{' + Object.keys(obj).sort().map(key => canonicalize(key) + ':' + canonicalize(obj[key])).join(',') + '}'
  }
  return JSON.stringify(value)
}

export function hashResource(value: unknown): string {
  return 'sha256:' + createHash('sha256').update(canonicalize(value), 'utf8').digest('hex')
}
