import { useEffect, useRef, useState } from 'react'
import {
  ACCOUNT_NICKNAME_MAX_CODE_POINTS,
  ACCOUNT_NICKNAME_MAX_UTF8_BYTES,
  formatAccountNicknameReason,
  formatAccountNicknameUpdateError,
  normalizeAccountNickname,
  validateAccountNickname,
  type AccountNicknameUpdateResult,
  type AccountProfileUser
} from '../../../../shared/accountProfile'
import { updateAccountNickname } from '../../api'
import { IconCheck, IconEdit, IconX } from './WorkbenchIcons'

const UTF8_BYTE_WARNING_THRESHOLD = 72

export type AccountNicknameModalProps = {
  currentNickname: string | null
  online: boolean
  isReady: boolean
  onSubmit?: (nickname: string) => Promise<AccountNicknameUpdateResult>
  onSaved?: (user: AccountProfileUser) => void
  onClose(): void
}

export function AccountNicknameModal({
  currentNickname,
  online,
  isReady,
  onSubmit = updateAccountNickname,
  onSaved,
  onClose
}: AccountNicknameModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const [rawValue, setRawValue] = useState(currentNickname ?? '')
  const [touched, setTouched] = useState(false)
  const [saving, setSaving] = useState(false)
  const [serverError, setServerError] = useState<string | null>(null)
  const [unchangedHint, setUnchangedHint] = useState(false)

  useEffect(() => {
    const dialog = dialogRef.current
    if (dialog && !dialog.open) {
      dialog.showModal?.()
    }
    inputRef.current?.focus?.()
  }, [])

  const validation = validateAccountNickname(rawValue)
  const normalizedCurrent = currentNickname ? normalizeAccountNickname(currentNickname) : ''
  const isUnchanged = Boolean(
    normalizedCurrent.length > 0 && validation.ok && validation.normalized === normalizedCurrent
  )

  const canSubmitOnline = isReady && online
  const localValidationError = touched && !validation.ok ? formatAccountNicknameReason(validation.reason) : null
  const displayError = serverError ?? localValidationError
  const showByteCount =
    validation.utf8Bytes >= UTF8_BYTE_WARNING_THRESHOLD ||
    validation.utf8Bytes > ACCOUNT_NICKNAME_MAX_UTF8_BYTES
  const countOverLimit =
    validation.codePoints > ACCOUNT_NICKNAME_MAX_CODE_POINTS ||
    validation.utf8Bytes > ACCOUNT_NICKNAME_MAX_UTF8_BYTES

  const handleChange = (nextValue: string) => {
    setRawValue(nextValue)
    setTouched(true)
    setServerError(null)
    setUnchangedHint(false)
  }

  const handleBlur = () => {
    setTouched(true)
  }

  const handleSubmit = async () => {
    if (saving) return
    setTouched(true)
    setServerError(null)
    if (!canSubmitOnline) return
    if (!validation.ok) {
      setUnchangedHint(false)
      return
    }
    if (isUnchanged) {
      setUnchangedHint(true)
      return
    }

    setUnchangedHint(false)
    setSaving(true)
    try {
      const result = await onSubmit(validation.normalized)
      if (result.ok) {
        onSaved?.(result.user)
        onClose()
        return
      }
      setServerError(formatAccountNicknameUpdateError(result))
    } catch {
      setServerError(formatAccountNicknameUpdateError({ code: 'UNAVAILABLE' }))
    } finally {
      setSaving(false)
    }
  }

  const submitDisabled = saving || !canSubmitOnline || (touched && !validation.ok)

  return (
    <dialog
      ref={dialogRef}
      className="wb-nickname-modal"
      aria-modal="true"
      aria-labelledby="account-nickname-title"
      data-testid="account-nickname-modal"
      onCancel={event => {
        event.preventDefault()
        if (!saving) onClose()
      }}
      onClick={event => {
        if (event.target === dialogRef.current && !saving) onClose()
      }}
    >
      <header className="wb-nickname-modal__head">
        <div className="wb-nickname-modal__title-wrap">
          <span className="wb-nickname-modal__icon" aria-hidden="true">
            <IconEdit size={15} />
          </span>
          <div>
            <h2 id="account-nickname-title">修改昵称</h2>
            <p className="wb-nickname-modal__subtitle">
              同步展示于 CycleStop 桌面端、主站资料与小队集结室名牌
            </p>
          </div>
        </div>
        <button
          type="button"
          className="wb-icon-btn"
          disabled={saving}
          onClick={onClose}
          aria-label="关闭修改昵称"
          data-testid="nickname-modal-close"
        >
          <IconX size={15} />
        </button>
      </header>

      <form
        className="wb-nickname-modal__body"
        onSubmit={event => {
          event.preventDefault()
          void handleSubmit()
        }}
      >
        {!isReady && (
          <div className="wb-nickname-banner wb-nickname-banner--warn" role="status" data-testid="nickname-offline-banner">
            当前未登录 CycleStop 账号，请先登录后再修改昵称。
          </div>
        )}
        {isReady && !online && (
          <div className="wb-nickname-banner wb-nickname-banner--warn" role="status" data-testid="nickname-offline-banner">
            当前处于离线模式，恢复网络连接后即可保存昵称修改。
          </div>
        )}

        <label className="wb-nickname-field" htmlFor="account-nickname-input">
          <span className="wb-nickname-field__top">
            <span className="wb-nickname-field__label">新昵称</span>
            <span
              className={countOverLimit ? 'wb-nickname-counter wb-nickname-counter--err' : 'wb-nickname-counter'}
              data-testid="nickname-char-count"
            >
              {validation.codePoints} / {ACCOUNT_NICKNAME_MAX_CODE_POINTS}
            </span>
          </span>
          <input
            ref={inputRef}
            id="account-nickname-input"
            type="text"
            className={displayError ? 'wb-nickname-input wb-nickname-input--invalid' : 'wb-nickname-input'}
            value={rawValue}
            disabled={saving || !canSubmitOnline}
            placeholder="输入 1–24 个字符的骑手昵称"
            autoComplete="nickname"
            aria-invalid={Boolean(displayError)}
            aria-describedby={displayError ? 'account-nickname-error' : 'account-nickname-rule'}
            onChange={event => handleChange(event.target.value)}
            onBlur={handleBlur}
            data-testid="nickname-input"
          />
        </label>

        <div className="wb-nickname-meta-row">
          <span id="account-nickname-rule" className="wb-nickname-rule">
            支持中英文、数字与常用符号，首尾空白与连续空格将自动整理
          </span>
          {showByteCount && (
            <span
              className={
                validation.utf8Bytes > ACCOUNT_NICKNAME_MAX_UTF8_BYTES
                  ? 'wb-nickname-bytes wb-nickname-bytes--err'
                  : 'wb-nickname-bytes'
              }
              data-testid="nickname-byte-count"
            >
              UTF-8 {validation.utf8Bytes} / {ACCOUNT_NICKNAME_MAX_UTF8_BYTES} 字节
            </span>
          )}
        </div>

        {displayError && (
          <p
            id="account-nickname-error"
            className="wb-nickname-feedback wb-nickname-feedback--err"
            role="alert"
            data-testid="nickname-error"
          >
            {displayError}
          </p>
        )}

        {!displayError && (unchangedHint || (touched && isUnchanged)) && (
          <p
            className="wb-nickname-feedback wb-nickname-feedback--muted"
            role="status"
            data-testid="nickname-unchanged-hint"
          >
            昵称未发生变化
          </p>
        )}

        <footer className="wb-nickname-modal__foot">
          <button
            type="button"
            className="wb-btn-sm"
            disabled={saving}
            onClick={onClose}
            data-testid="nickname-cancel-btn"
          >
            取消
          </button>
          <button
            type="submit"
            className="wb-nickname-save-btn"
            disabled={submitDisabled}
            data-testid="nickname-save-btn"
          >
            <IconCheck size={14} />
            <span>{saving ? '保存中…' : '保存昵称'}</span>
          </button>
        </footer>
      </form>
    </dialog>
  )
}
