import { describe, expect, it } from 'vitest'
import { formatIdentityLoginError } from './identityLoginError'

describe('formatIdentityLoginError', () => {
  it('returns null for user-cancelled login so no error toast is shown', () => {
    expect(formatIdentityLoginError(new Error("Error invoking remote method 'identity:login': OAuthError: OAUTH_CALLBACK_CANCELLED"))).toBeNull()
  })

  it('distinguishes HTTP 429 / OAUTH_RATE_LIMITED from timeouts', () => {
    expect(
      formatIdentityLoginError(
        new Error("Error invoking remote method 'identity:login': OAuthError: OAUTH_RATE_LIMITED: DCR failed with HTTP 429")
      )
    ).toBe('登录请求过于频繁，请稍候片刻重试')

    expect(
      formatIdentityLoginError(
        new Error("Error invoking remote method 'identity:login': OAuthError: DCR failed with HTTP 429")
      )
    ).toBe('登录请求过于频繁，请稍候片刻重试')
  })

  it('reports timeout copy only for genuine network or callback timeouts', () => {
    expect(
      formatIdentityLoginError(
        new Error("Error invoking remote method 'identity:login': OAuthError: OAUTH_CALLBACK_TIMEOUT")
      )
    ).toBe('登录授权等待超时，请重新点击登录完成授权')

    expect(
      formatIdentityLoginError(
        new Error("Error invoking remote method 'identity:login': OAuthError: OAUTH_DCR_FAILED: DCR request failed (TimeoutError: The operation was aborted due to timeout)")
      )
    ).toBe('登录服务连接超时，请检查网络后重试')
  })

  it('does not misreport 5xx or non-timeout OAuth errors as timeouts', () => {
    const msg503 = formatIdentityLoginError(
      new Error("Error invoking remote method 'identity:login': OAuthError: OAUTH_DCR_FAILED: DCR failed with HTTP 503")
    )
    expect(msg503).toBe('登录服务暂时不可用，请稍后重试')
    expect(msg503).not.toContain('超时')

    const msgToken = formatIdentityLoginError(
      new Error("Error invoking remote method 'identity:login': OAuthError: OAUTH_TOKEN_EXCHANGE_FAILED: Token exchange failed with HTTP 500")
    )
    expect(msgToken).toBe('登录服务暂时不可用，请稍后重试')
    expect(msgToken).not.toContain('超时')

    expect(
      formatIdentityLoginError(
        new Error("Error invoking remote method 'identity:login': OAuthError: OAUTH_STATE_MISMATCH")
      )
    ).toBe('登录授权校验失败，请重新尝试登录')
  })

  it('reports active ride and logout-in-progress locks clearly', () => {
    expect(formatIdentityLoginError(new Error('ACTIVITY_IN_PROGRESS'))).toBe(
      '骑行进行中暂不支持切换账号，请结束骑行后再登录'
    )
    expect(formatIdentityLoginError(new Error('IDENTITY_LOGOUT_IN_PROGRESS'))).toBe(
      '正在退出当前账号，请稍候片刻再登录'
    )
  })
})
