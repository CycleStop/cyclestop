export const ACCOUNT_NICKNAME_MIN_CODE_POINTS = 1
export const ACCOUNT_NICKNAME_MAX_CODE_POINTS = 24
export const ACCOUNT_NICKNAME_MAX_UTF8_BYTES = 96
export const ACCOUNT_PROFILE_MAX_REQUEST_BYTES = 32_768

export type AccountNicknameValidationErrorReason =
  | 'NICKNAME_EMPTY'
  | 'NICKNAME_TOO_LONG'
  | 'NICKNAME_FORBIDDEN_CHARS'

export type AccountNicknameReason =
  | AccountNicknameValidationErrorReason
  | 'NICKNAME_RESERVED'

export type AccountProfileUpdateErrorCode =
  | 'INVALID_REQUEST'
  | 'UNAUTHENTICATED'
  | 'ACCESS_DENIED'
  | 'CONFLICT'
  | 'RATE_LIMITED'
  | 'UNAVAILABLE'

export type AccountProfileUser = {
  id: string
  nickname: string | null
  version?: number
}

export type AccountNicknameUpdateResult =
  | {
      ok: true
      user: AccountProfileUser
      changed: boolean
    }
  | {
      ok: false
      code: AccountProfileUpdateErrorCode
      reason?: AccountNicknameReason
      retryAfterSec?: number
      message?: string
    }

export type AccountNicknameValidationResult =
  | {
      ok: true
      normalized: string
      codePoints: number
      utf8Bytes: number
    }
  | {
      ok: false
      reason: AccountNicknameValidationErrorReason
      normalized: string
      codePoints: number
      utf8Bytes: number
    }

// Control characters (C0/DEL/C1 + Unicode line/paragraph separators),
// invisible / zero-width / bidi spoof characters, and angle brackets `<` `>`.
const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F-\u009F\u2028\u2029]/
const INVISIBLE_OR_BIDI_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\u061C]/
const ANGLE_BRACKET_RE = /[<>]/
const ALLOWED_REASON_SET = new Set<AccountNicknameReason>([
  'NICKNAME_EMPTY',
  'NICKNAME_TOO_LONG',
  'NICKNAME_FORBIDDEN_CHARS',
  'NICKNAME_RESERVED'
])

const utf8Encoder = new TextEncoder()

export function isAccountNicknameReason(value: unknown): value is AccountNicknameReason {
  return typeof value === 'string' && ALLOWED_REASON_SET.has(value as AccountNicknameReason)
}

export function countUtf8Bytes(value: string): number {
  return utf8Encoder.encode(value).length
}

export function countCodePoints(value: string): number {
  return Array.from(value).length
}

export function hasForbiddenAccountNicknameChars(raw: string): boolean {
  const nfc = raw.normalize('NFC')
  return CONTROL_CHAR_RE.test(nfc) || INVISIBLE_OR_BIDI_RE.test(nfc) || ANGLE_BRACKET_RE.test(nfc)
}

export function normalizeAccountNickname(raw: string): string {
  return raw.normalize('NFC').trim().replace(/\s+/g, ' ')
}

export function validateAccountNickname(raw: string): AccountNicknameValidationResult {
  if (typeof raw !== 'string') {
    return {
      ok: false,
      reason: 'NICKNAME_EMPTY',
      normalized: '',
      codePoints: 0,
      utf8Bytes: 0
    }
  }
  const nfc = raw.normalize('NFC')
  const normalized = nfc.trim().replace(/\s+/g, ' ')
  const codePoints = countCodePoints(normalized)
  const utf8Bytes = countUtf8Bytes(normalized)

  if (CONTROL_CHAR_RE.test(nfc) || INVISIBLE_OR_BIDI_RE.test(nfc) || ANGLE_BRACKET_RE.test(nfc)) {
    return {
      ok: false,
      reason: 'NICKNAME_FORBIDDEN_CHARS',
      normalized,
      codePoints,
      utf8Bytes
    }
  }

  if (codePoints < ACCOUNT_NICKNAME_MIN_CODE_POINTS) {
    return {
      ok: false,
      reason: 'NICKNAME_EMPTY',
      normalized,
      codePoints,
      utf8Bytes
    }
  }

  if (codePoints > ACCOUNT_NICKNAME_MAX_CODE_POINTS || utf8Bytes > ACCOUNT_NICKNAME_MAX_UTF8_BYTES) {
    return {
      ok: false,
      reason: 'NICKNAME_TOO_LONG',
      normalized,
      codePoints,
      utf8Bytes
    }
  }

  return {
    ok: true,
    normalized,
    codePoints,
    utf8Bytes
  }
}

export function formatAccountNicknameReason(reason: AccountNicknameReason): string {
  switch (reason) {
    case 'NICKNAME_EMPTY':
      return '昵称不能为空'
    case 'NICKNAME_TOO_LONG':
      return `昵称最多 ${ACCOUNT_NICKNAME_MAX_CODE_POINTS} 个字符（且不超过 ${ACCOUNT_NICKNAME_MAX_UTF8_BYTES} 字节）`
    case 'NICKNAME_FORBIDDEN_CHARS':
      return '昵称不能包含尖括号（< >）、控制字符或不可见字符'
    case 'NICKNAME_RESERVED':
      return '该昵称包含平台保留词，请更换其他昵称'
  }
}

export function formatAccountNicknameUpdateError(error: {
  code: AccountProfileUpdateErrorCode
  reason?: AccountNicknameReason
  retryAfterSec?: number
  message?: string
}): string {
  if (error.code === 'INVALID_REQUEST') {
    if (error.reason && isAccountNicknameReason(error.reason)) {
      return formatAccountNicknameReason(error.reason)
    }
    return '昵称格式不符合要求，请调整后重试'
  }
  if (error.code === 'UNAUTHENTICATED') {
    return '登录状态已过期，请重新登录后再修改昵称'
  }
  if (error.code === 'ACCESS_DENIED') {
    return '当前账号暂不支持修改昵称，请确认账号状态'
  }
  if (error.code === 'CONFLICT') {
    return '账号信息已在其他设备更新，已自动刷新版本，请重新保存'
  }
  if (error.code === 'RATE_LIMITED') {
    if (typeof error.retryAfterSec === 'number' && Number.isFinite(error.retryAfterSec) && error.retryAfterSec > 0) {
      return `修改过于频繁，请在 ${Math.ceil(error.retryAfterSec)} 秒后重试`
    }
    return '修改过于频繁，请稍后再试'
  }
  return '暂时无法连接云端服务，请检查网络后重试'
}
