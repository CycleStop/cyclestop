/**
 * Maps Electron IPC errors thrown by `identity:login` to clear user-facing copy.
 * Returns `null` when the user cancelled login (no toast should be shown).
 *
 * Strictly distinguishes HTTP 429 rate limiting, genuine timeouts, auth callback
 * validation errors, and general 5xx/service unavailability so non-timeout failures
 * are never misreported as timeouts.
 */
export function formatIdentityLoginError(error: unknown): string | null {
  const msg = error instanceof Error ? error.message : String(error ?? '')
  if (msg.includes('OAUTH_CALLBACK_CANCELLED')) {
    return null
  }
  if (msg.includes('ACTIVITY_IN_PROGRESS')) {
    return '骑行进行中暂不支持切换账号，请结束骑行后再登录'
  }
  if (msg.includes('IDENTITY_LOGOUT_IN_PROGRESS')) {
    return '正在退出当前账号，请稍候片刻再登录'
  }
  if (
    msg.includes('OAUTH_RATE_LIMITED') ||
    /\bHTTP\s*429\b/i.test(msg) ||
    /\btoo\s+many\s+requests\b/i.test(msg)
  ) {
    return '登录请求过于频繁，请稍候片刻重试'
  }
  if (msg.includes('OAUTH_CALLBACK_TIMEOUT')) {
    return '登录授权等待超时，请重新点击登录完成授权'
  }
  if (
    /\bTimeoutError\b/i.test(msg) ||
    /\b(?:ETIMEDOUT|ERR_TIMED_OUT)\b/i.test(msg) ||
    /aborted due to timeout|timed?\s*out/i.test(msg)
  ) {
    return '登录服务连接超时，请检查网络后重试'
  }
  if (
    msg.includes('OAUTH_STATE_MISMATCH') ||
    msg.includes('OAUTH_CALLBACK_ERROR') ||
    msg.includes('OAUTH_REDIRECT_REFUSED')
  ) {
    return '登录授权校验失败，请重新尝试登录'
  }
  return '登录服务暂时不可用，请稍后重试'
}
