import { useEffect, useRef, useState } from 'react'
import { appBuildNumber, formatCycleStopVersion } from '../../../../shared/buildIdentity'
import {
  FEEDBACK_CATEGORIES,
  FEEDBACK_CATEGORY_LABELS,
  FEEDBACK_DESCRIPTION_MAX_LENGTH,
  FEEDBACK_SUMMARY_MAX_LENGTH,
  type DiagnosticsExportRequest,
  type DiagnosticsExportResult,
  type DiagnosticsRevealRequest,
  type DiagnosticsRevealResult,
  type FeedbackCategory,
  type FeedbackSubmitRequest,
  type FeedbackSubmitResult
} from '../../../../shared/feedbackDiagnostics'
import {
  exportDiagnosticsBundle,
  revealDiagnosticsFile,
  submitSupportFeedback
} from '../../api'
import type { FeedbackModalPreset } from './workbenchTypes'
import {
  IconCheck,
  IconCheckCircle,
  IconCloudUpload,
  IconCopy,
  IconDownload,
  IconFolderOpen,
  IconMessageSquare,
  IconX
} from './WorkbenchIcons'

export function formatDiagnosticsPlatformLabel(platform: string): string {
  if (platform === 'darwin') return 'macOS'
  if (platform === 'win32') return 'Windows'
  if (platform === 'linux') return 'Linux'
  return platform || 'Desktop'
}

export type FeedbackModalProps = {
  online: boolean
  isReady: boolean
  platform: string
  appVersion: string
  devicePreview: string
  initialPreset?: FeedbackModalPreset | null
  onSubmitFeedback?: (request: FeedbackSubmitRequest) => Promise<FeedbackSubmitResult>
  onExportBundle?: (request: DiagnosticsExportRequest) => Promise<DiagnosticsExportResult>
  onRevealFile?: (request: DiagnosticsRevealRequest) => Promise<DiagnosticsRevealResult>
  onCopyText?: (text: string) => Promise<void> | void
  onClose(): void
}

async function defaultCopyText(text: string): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text)
  }
}

export function FeedbackModal({
  online,
  isReady,
  platform,
  appVersion,
  devicePreview,
  initialPreset,
  onSubmitFeedback = submitSupportFeedback,
  onExportBundle = exportDiagnosticsBundle,
  onRevealFile = revealDiagnosticsFile,
  onCopyText = defaultCopyText,
  onClose
}: FeedbackModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const summaryRef = useRef<HTMLInputElement>(null)
  const [category, setCategory] = useState<FeedbackCategory>(initialPreset?.category ?? 'hardware_control')
  const [summary, setSummary] = useState(initialPreset?.summary ?? '')
  const [description, setDescription] = useState(initialPreset?.description ?? '')
  const [includeDiagnostics, setIncludeDiagnostics] = useState(true)
  const [touched, setTouched] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [submitted, setSubmitted] = useState<{
    feedbackId: string
    reportCode: string
    createdAt: string
    hasDiagnostics: boolean
  } | null>(null)
  const [copiedCode, setCopiedCode] = useState(false)
  const [exportNotice, setExportNotice] = useState<{
    kind: 'ok' | 'err'
    message: string
    filePath?: string
  } | null>(null)

  useEffect(() => {
    const dialog = dialogRef.current
    if (dialog && !dialog.open) {
      dialog.showModal?.()
    }
    summaryRef.current?.focus?.()
  }, [])

  const trimmedSummary = summary.trim()
  const trimmedDescription = description.trim()
  const summaryLen = trimmedSummary.length
  const descriptionLen = description.length
  const summaryOverLimit = summaryLen > FEEDBACK_SUMMARY_MAX_LENGTH
  const descriptionOverLimit = descriptionLen > FEEDBACK_DESCRIPTION_MAX_LENGTH
  const summaryEmpty = summaryLen === 0

  const localValidationError =
    touched && summaryEmpty
      ? '请填写一句话问题概述（1–120 字）。'
      : summaryOverLimit
        ? `问题概述不能超过 ${FEEDBACK_SUMMARY_MAX_LENGTH} 字。`
        : descriptionOverLimit
          ? `补充说明不能超过 ${FEEDBACK_DESCRIPTION_MAX_LENGTH} 字。`
          : null

  const displayError = submitError ?? localValidationError
  const canSubmitOnline = isReady && online
  const busy = submitting || exporting
  const submitDisabled =
    busy ||
    !canSubmitOnline ||
    summaryOverLimit ||
    descriptionOverLimit ||
    (touched && summaryEmpty)

  const envPreviewText = `${formatDiagnosticsPlatformLabel(platform)} · ${formatCycleStopVersion(appVersion, appBuildNumber, { format: 'compact' })} · ${devicePreview}`

  const handleSubmit = async () => {
    if (busy) return
    setTouched(true)
    setSubmitError(null)
    if (!canSubmitOnline) return
    if (summaryEmpty || summaryOverLimit || descriptionOverLimit) return

    setSubmitting(true)
    try {
      const result = await onSubmitFeedback({
        category,
        summary: trimmedSummary,
        ...(trimmedDescription.length > 0 ? { description: trimmedDescription } : {}),
        includeDiagnostics
      })
      if (result.ok) {
        setSubmitted({
          feedbackId: result.feedbackId,
          reportCode: result.reportCode,
          createdAt: result.createdAt,
          hasDiagnostics: result.hasDiagnostics
        })
        setCopiedCode(false)
        return
      }
      setSubmitError(result.message)
    } catch {
      setSubmitError('上传失败，已保留你的描述，可重试或改用导出本地诊断包。')
    } finally {
      setSubmitting(false)
    }
  }

  const handleExport = async () => {
    if (busy) return
    setExporting(true)
    setExportNotice(null)
    try {
      const safeSummary = trimmedSummary.slice(0, FEEDBACK_SUMMARY_MAX_LENGTH)
      const safeDescription = trimmedDescription.slice(0, FEEDBACK_DESCRIPTION_MAX_LENGTH)
      const result = await onExportBundle({
        category,
        ...(safeSummary.length > 0 ? { summary: safeSummary } : {}),
        ...(safeDescription.length > 0 ? { description: safeDescription } : {})
      })
      if (result.ok) {
        setExportNotice({
          kind: 'ok',
          message: `已导出本地诊断包：${result.fileName}`,
          filePath: result.filePath
        })
        return
      }
      if (!result.canceled) {
        setExportNotice({
          kind: 'err',
          message: result.message
        })
      }
    } catch {
      setExportNotice({
        kind: 'err',
        message: '导出失败，请检查目标目录权限或磁盘空间后重试。'
      })
    } finally {
      setExporting(false)
    }
  }

  const handleRevealExported = async (filePath: string) => {
    try {
      const res = await onRevealFile({ target: 'exported_file', filePath })
      if (!res.ok) {
        setExportNotice({ kind: 'err', message: res.message })
      }
    } catch {
      setExportNotice({ kind: 'err', message: '未能打开导出文件所在文件夹。' })
    }
  }

  const handleCopyCode = async () => {
    if (!submitted) return
    try {
      await onCopyText(submitted.reportCode)
      setCopiedCode(true)
    } catch {
      setCopiedCode(false)
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className="wb-feedback-modal"
      aria-modal="true"
      aria-labelledby="feedback-modal-title"
      data-testid="feedback-modal"
      onCancel={event => {
        event.preventDefault()
        if (!busy) onClose()
      }}
      onClick={event => {
        if (event.target === dialogRef.current && !busy) onClose()
      }}
    >
      <header className="wb-feedback-modal__head">
        <div className="wb-feedback-modal__title-wrap">
          <span className="wb-feedback-modal__icon" aria-hidden="true">
            <IconMessageSquare size={15} />
          </span>
          <div>
            <h2 id="feedback-modal-title">问题反馈与诊断日志</h2>
            <p className="wb-feedback-modal__subtitle">
              一键上报运行异常或导出已脱敏本地诊断包，便于快速定位问题
            </p>
          </div>
        </div>
        <button
          type="button"
          className="wb-icon-btn"
          disabled={busy}
          onClick={onClose}
          aria-label="关闭问题反馈"
          data-testid="feedback-modal-close"
        >
          <IconX size={15} />
        </button>
      </header>

      {submitted ? (
        <div className="wb-feedback-modal__body" data-testid="feedback-success-view">
          <div className="wb-feedback-success-card">
            <div className="wb-feedback-success-card__head">
              <span className="wb-feedback-success-card__icon" aria-hidden="true">
                <IconCheckCircle size={18} />
              </span>
              <strong>反馈提交成功</strong>
            </div>
            <p className="wb-feedback-success-card__copy">
              {submitted.hasDiagnostics
                ? '已收到你的反馈与脱敏诊断日志，如需跟进可直接提供上方编号。'
                : '已收到你的反馈，如需跟进可直接提供上方编号。'}
            </p>
            <div className="wb-feedback-code-box">
              <div className="wb-feedback-code-box__meta">
                <span>反馈编号</span>
                <strong data-testid="feedback-report-code">{submitted.reportCode}</strong>
              </div>
              <button
                type="button"
                className="wb-btn-sm"
                onClick={() => void handleCopyCode()}
                data-testid="feedback-copy-code-btn"
              >
                {copiedCode ? <IconCheck size={13} /> : <IconCopy size={13} />}
                <span>{copiedCode ? '已复制' : '复制反馈编号'}</span>
              </button>
            </div>
          </div>

          {exportNotice && (
            <div
              className={
                exportNotice.kind === 'ok'
                  ? 'wb-feedback-export-banner wb-feedback-export-banner--ok'
                  : 'wb-feedback-export-banner wb-feedback-export-banner--err'
              }
              role="status"
              data-testid="feedback-export-notice"
            >
              <span>{exportNotice.message}</span>
              {exportNotice.kind === 'ok' && exportNotice.filePath && (
                <button
                  type="button"
                  className="wb-btn-sm"
                  onClick={() => void handleRevealExported(exportNotice.filePath!)}
                  data-testid="feedback-reveal-exported-btn"
                >
                  <IconFolderOpen size={13} />
                  <span>打开所在文件夹</span>
                </button>
              )}
            </div>
          )}

          <footer className="wb-feedback-modal__foot">
            <button
              type="button"
              className="wb-btn-sm"
              disabled={busy}
              onClick={() => void handleExport()}
              data-testid="feedback-export-btn"
            >
              <IconDownload size={13} />
              <span>{exporting ? '正在导出…' : '导出本地诊断包 (.json)'}</span>
            </button>
            <button
              type="button"
              className="wb-feedback-submit-btn"
              onClick={onClose}
              data-testid="feedback-done-btn"
            >
              <span>完成</span>
            </button>
          </footer>
        </div>
      ) : (
        <form
          className="wb-feedback-modal__body"
          onSubmit={event => {
            event.preventDefault()
            void handleSubmit()
          }}
        >
          {!isReady && (
            <div className="wb-feedback-banner wb-feedback-banner--warn" role="status" data-testid="feedback-offline-banner">
              <span>当前未登录 CycleStop 账号，暂无法在线提交；你仍可直接点击下方「导出本地诊断包 (.json)」离线保存日志。</span>
            </div>
          )}
          {isReady && !online && (
            <div className="wb-feedback-banner wb-feedback-banner--warn" role="status" data-testid="feedback-offline-banner">
              <span>当前处于离线状态，暂无法在线提交；你仍可直接点击下方「导出本地诊断包 (.json)」保存并发送给支持团队。</span>
            </div>
          )}

          <div className="wb-feedback-field">
            <span className="wb-feedback-field__label">问题分类</span>
            <div className="wb-feedback-pills" role="radiogroup" aria-label="问题分类">
              {FEEDBACK_CATEGORIES.map(cat => (
                <button
                  key={cat}
                  type="button"
                  role="radio"
                  aria-checked={category === cat}
                  disabled={busy}
                  className={
                    category === cat
                      ? 'wb-feedback-pill wb-feedback-pill--active'
                      : 'wb-feedback-pill'
                  }
                  onClick={() => {
                    setCategory(cat)
                    setSubmitError(null)
                  }}
                  data-testid={`feedback-cat-${cat}`}
                >
                  {FEEDBACK_CATEGORY_LABELS[cat]}
                </button>
              ))}
            </div>
          </div>

          <label className="wb-feedback-field" htmlFor="feedback-summary-input">
            <span className="wb-feedback-field__top">
              <span className="wb-feedback-field__label">问题概述（必填）</span>
              <span
                className={summaryOverLimit ? 'wb-feedback-counter wb-feedback-counter--err' : 'wb-feedback-counter'}
                data-testid="feedback-summary-count"
              >
                {summaryLen} / {FEEDBACK_SUMMARY_MAX_LENGTH}
              </span>
            </span>
            <input
              ref={summaryRef}
              id="feedback-summary-input"
              type="text"
              className={
                (touched && summaryEmpty) || summaryOverLimit
                  ? 'wb-feedback-input wb-feedback-input--invalid'
                  : 'wb-feedback-input'
              }
              value={summary}
              disabled={busy}
              placeholder="用一句话说明遇到的问题，如：ERG 模式下目标功率未跟随"
              aria-invalid={Boolean((touched && summaryEmpty) || summaryOverLimit)}
              onChange={event => {
                setSummary(event.target.value)
                setTouched(true)
                setSubmitError(null)
              }}
              onBlur={() => setTouched(true)}
              data-testid="feedback-summary-input"
            />
          </label>

          <label className="wb-feedback-field" htmlFor="feedback-description-input">
            <span className="wb-feedback-field__top">
              <span className="wb-feedback-field__label">详细说明（选填）</span>
              <span
                className={descriptionOverLimit ? 'wb-feedback-counter wb-feedback-counter--err' : 'wb-feedback-counter'}
                data-testid="feedback-description-count"
              >
                {descriptionLen} / {FEEDBACK_DESCRIPTION_MAX_LENGTH}
              </span>
            </span>
            <textarea
              id="feedback-description-input"
              className={
                descriptionOverLimit
                  ? 'wb-feedback-textarea wb-feedback-input--invalid'
                  : 'wb-feedback-textarea'
              }
              rows={4}
              value={description}
              disabled={busy}
              placeholder="如骑行台型号、操作步骤、发生时间等"
              aria-invalid={Boolean(descriptionOverLimit)}
              onChange={event => {
                setDescription(event.target.value)
                setSubmitError(null)
              }}
              data-testid="feedback-description-input"
            />
          </label>

          <div className="wb-feedback-diag-box">
            <label className="wb-feedback-check" htmlFor="feedback-include-diag">
              <input
                id="feedback-include-diag"
                type="checkbox"
                checked={includeDiagnostics}
                disabled={busy}
                onChange={event => setIncludeDiagnostics(event.target.checked)}
                data-testid="feedback-include-diag-checkbox"
              />
              <span>附带本次运行与设备诊断日志（已自动脱敏，不含密码与登录令牌）</span>
            </label>
            <div className="wb-feedback-env-badge" data-testid="feedback-env-preview">
              {envPreviewText}
            </div>
          </div>

          {displayError && (
            <p className="wb-feedback-alert wb-feedback-alert--err" role="alert" data-testid="feedback-error">
              {displayError}
            </p>
          )}

          {exportNotice && (
            <div
              className={
                exportNotice.kind === 'ok'
                  ? 'wb-feedback-export-banner wb-feedback-export-banner--ok'
                  : 'wb-feedback-export-banner wb-feedback-export-banner--err'
              }
              role="status"
              data-testid="feedback-export-notice"
            >
              <span>{exportNotice.message}</span>
              {exportNotice.kind === 'ok' && exportNotice.filePath && (
                <button
                  type="button"
                  className="wb-btn-sm"
                  onClick={() => void handleRevealExported(exportNotice.filePath!)}
                  data-testid="feedback-reveal-exported-btn"
                >
                  <IconFolderOpen size={13} />
                  <span>打开所在文件夹</span>
                </button>
              )}
            </div>
          )}

          <footer className="wb-feedback-modal__foot">
            <button
              type="button"
              className="wb-btn-sm"
              disabled={busy}
              onClick={() => void handleExport()}
              data-testid="feedback-export-btn"
            >
              <IconDownload size={13} />
              <span>{exporting ? '正在导出…' : '导出本地诊断包 (.json)'}</span>
            </button>

            <div className="wb-feedback-modal__foot-right">
              <button
                type="button"
                className="wb-btn-sm"
                disabled={busy}
                onClick={onClose}
                data-testid="feedback-cancel-btn"
              >
                取消
              </button>
              <button
                type="submit"
                className="wb-feedback-submit-btn"
                disabled={submitDisabled}
                title={
                  !isReady
                    ? '请先登录 CycleStop 账号后再在线提交，或使用导出本地诊断包'
                    : !online
                      ? '当前处于离线模式，可改用导出本地诊断包'
                      : undefined
                }
                data-testid="feedback-submit-btn"
              >
                <IconCloudUpload size={14} />
                <span>{submitting ? '正在提交…' : '提交反馈'}</span>
              </button>
            </div>
          </footer>
        </form>
      )}
    </dialog>
  )
}
