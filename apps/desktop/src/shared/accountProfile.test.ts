import { describe, expect, it } from 'vitest'
import {
  ACCOUNT_NICKNAME_MAX_CODE_POINTS,
  ACCOUNT_NICKNAME_MAX_UTF8_BYTES,
  countCodePoints,
  countUtf8Bytes,
  formatAccountNicknameReason,
  formatAccountNicknameUpdateError,
  normalizeAccountNickname,
  validateAccountNickname
} from './accountProfile'

describe('shared/accountProfile nickname validation & normalization', () => {
  it('applies NFC normalization, trims edges, and collapses internal spaces to a single ASCII space', () => {
    // NFD "e" + combining acute accent -> NFC "é"
    const nfd = '  Caf\u0065\u0301   \u3000  Rider  '
    const res = validateAccountNickname(nfd)
    expect(res).toEqual({
      ok: true,
      normalized: 'Café Rider',
      codePoints: 10,
      utf8Bytes: 11
    })
    expect(normalizeAccountNickname(nfd)).toBe('Café Rider')
  })

  it('supports single-character Chinese nicknames and exact 24 code-point boundaries', () => {
    const oneZh = validateAccountNickname('风')
    expect(oneZh).toEqual({
      ok: true,
      normalized: '风',
      codePoints: 1,
      utf8Bytes: 3
    })

    const max24Zh = '骑'.repeat(ACCOUNT_NICKNAME_MAX_CODE_POINTS)
    const zhRes = validateAccountNickname(max24Zh)
    expect(zhRes).toEqual({
      ok: true,
      normalized: max24Zh,
      codePoints: 24,
      utf8Bytes: 72
    })

    // 24 four-byte emojis = exactly 24 code points and 96 UTF-8 bytes
    const max24Emoji = '🚴'.repeat(ACCOUNT_NICKNAME_MAX_CODE_POINTS)
    expect(countCodePoints(max24Emoji)).toBe(24)
    expect(countUtf8Bytes(max24Emoji)).toBe(ACCOUNT_NICKNAME_MAX_UTF8_BYTES)
    expect(validateAccountNickname(max24Emoji)).toEqual({
      ok: true,
      normalized: max24Emoji,
      codePoints: 24,
      utf8Bytes: 96
    })
  })

  it('rejects empty and whitespace-only nicknames with NICKNAME_EMPTY', () => {
    expect(validateAccountNickname('')).toMatchObject({ ok: false, reason: 'NICKNAME_EMPTY' })
    expect(validateAccountNickname('     ')).toMatchObject({ ok: false, reason: 'NICKNAME_EMPTY' })
    expect(validateAccountNickname('\u3000\u00A0 ')).toMatchObject({ ok: false, reason: 'NICKNAME_EMPTY' })
  })

  it('rejects nicknames exceeding 24 code points or 96 UTF-8 bytes with NICKNAME_TOO_LONG', () => {
    const over25Ascii = 'a'.repeat(25)
    expect(validateAccountNickname(over25Ascii)).toMatchObject({
      ok: false,
      reason: 'NICKNAME_TOO_LONG',
      codePoints: 25,
      utf8Bytes: 25
    })

    const over25Emoji = '🚴'.repeat(25)
    expect(validateAccountNickname(over25Emoji)).toMatchObject({
      ok: false,
      reason: 'NICKNAME_TOO_LONG',
      codePoints: 25,
      utf8Bytes: 100
    })

    // Whitespace trimming happens before length check: 24 chars with outer spaces is valid
    const paddedValid = `   ${'a'.repeat(24)}   `
    expect(validateAccountNickname(paddedValid)).toMatchObject({
      ok: true,
      normalized: 'a'.repeat(24),
      codePoints: 24
    })
  })

  it.each([
    ['angle bracket <', 'rider<1>'],
    ['angle bracket >', 'rider>1'],
    ['NUL control char', 'abc\u0000def'],
    ['TAB control char', 'abc\tdef'],
    ['LF control char', 'abc\ndef'],
    ['CR control char', 'abc\rdef'],
    ['DEL control char', 'abc\u007Fdef'],
    ['C1 control char', 'abc\u0085def'],
    ['line separator U+2028', 'abc\u2028def'],
    ['paragraph separator U+2029', 'abc\u2029def'],
    ['zero-width space U+200B', 'abc\u200Bdef'],
    ['ZWJ U+200D', 'abc\u200Ddef'],
    ['RLM U+200F', 'abc\u200Fdef'],
    ['LRE U+202A', 'abc\u202Adef'],
    ['RLO bidi spoof U+202E', 'abc\u202Edef'],
    ['word joiner U+2060', 'abc\u2060def'],
    ['invisible U+206F', 'abc\u206Fdef'],
    ['BOM U+FEFF', '\uFEFF骑手'],
    ['Arabic letter mark U+061C', 'abc\u061Cdef']
  ])('rejects forbidden character (%s) with NICKNAME_FORBIDDEN_CHARS', (_label, sample) => {
    expect(validateAccountNickname(sample)).toMatchObject({
      ok: false,
      reason: 'NICKNAME_FORBIDDEN_CHARS'
    })
  })

  it('formats clear Chinese error messages for every reason and server error code', () => {
    expect(formatAccountNicknameReason('NICKNAME_EMPTY')).toContain('不能为空')
    expect(formatAccountNicknameReason('NICKNAME_TOO_LONG')).toContain('24')
    expect(formatAccountNicknameReason('NICKNAME_FORBIDDEN_CHARS')).toContain('尖括号')
    expect(formatAccountNicknameReason('NICKNAME_RESERVED')).toContain('保留词')

    expect(formatAccountNicknameUpdateError({ code: 'INVALID_REQUEST', reason: 'NICKNAME_RESERVED' })).toContain('保留词')
    expect(formatAccountNicknameUpdateError({ code: 'CONFLICT' })).toContain('自动刷新')
    expect(formatAccountNicknameUpdateError({ code: 'RATE_LIMITED', retryAfterSec: 45 })).toContain('45 秒')
    expect(formatAccountNicknameUpdateError({ code: 'RATE_LIMITED' })).toContain('稍后再试')
    expect(formatAccountNicknameUpdateError({ code: 'UNAUTHENTICATED' })).toContain('重新登录')
    expect(formatAccountNicknameUpdateError({ code: 'ACCESS_DENIED' })).toContain('暂不支持')
    expect(formatAccountNicknameUpdateError({ code: 'UNAVAILABLE' })).toContain('云端服务')
  })
})
