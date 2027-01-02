import { ClimbEffortDetails, fastestClimb } from './ClimbEffortDetails'
import { segmentClock, segmentHeart, segmentPower } from '../activity/SegmentHud'
import { useEffect, useState } from 'react'
import type { FitExportResult, FitUploadState, HistoryRecord, HistorySummary, IdentityState, LocalFitStatus } from '../../../shared/contracts'
import type { PackSelectionAnalyticsPayload } from '../../../shared/openPacks'
import type { ActivityResult } from '../api'
import { localAccountId } from './accountFacts'

export function historyScopeLabel(identity: IdentityState) {
  if (!localAccountId(identity)) return '访客本地记录'
  return identity.status === 'unavailable' ? '离线账号缓存视图' : '当前账号记录'
}

export function formatFitStatusLabel(fit: LocalFitStatus | null) {
  if (fit?.pendingPersistence) return 'FIT 文件落盘未确认（原件与本地缓存已保留，重启恢复后可导出或上传）'
  if (!fit?.available) return '暂无本地 FIT 文件（旧版本或不完整记录）'
  const kb = fit.sizeBytes ? `${Math.max(1, Math.round(fit.sizeBytes / 1024))} KB` : ''
  return kb ? `标准 FIT v2.0 已就绪（${kb}，离线可导出）` : '标准 FIT v2.0 已就绪（离线可导出）'
}

export function uploadBadgeLabel(upload: FitUploadState | null, fitAvailable: boolean): string | null {
  if (!fitAvailable) return null
  if (!upload) return null
  if (upload.status === 'uploaded') return upload.alreadyImported ? '已同步（去重）' : '已上传'
  if (upload.status === 'uploading') return '上传中…'
  if (upload.status === 'failed') return upload.retryable ? '上传失败（可重试）' : '上传失败'
  if (upload.blockedReason === 'UPLOAD_NOT_GRANTED') return '只读登录，未授权上传'
  if (upload.blockedReason === 'GUEST_RECORD') return '访客仅本地导出'
  if (upload.blockedReason === 'IDENTITY_NOT_READY') return '离线未上传'
  return '未上传'
}

export function describeHistoryRecord(record: HistorySummary, detail: HistoryRecord | null) {
  if (record.recordKind === 'desktop_fallback_incomplete') {
    return record.endReason === 'recovered_from_wal'
      ? '已从异常退出恢复 · 安全释放未确认'
      : '部分记录 · 安全释放未确认'
  }
  if (detail?.recordKind !== 'complete') return '完整记录 · 时长与功率暂不可读取'
  const { timing, telemetry, sessionKind, segmentSummary } = detail.result as ActivityResult
  if (record.segment || sessionKind === 'segment_sim') {
    const finish = segmentSummary?.completed ? segmentSummary.lockedFinish : null
    const duration = timing && Number.isFinite(timing.effectiveDurationSeconds)
      ? ` · 活动总时长 ${segmentClock(timing.effectiveDurationSeconds)}（含热身与冷身）` : ''
    const efforts = segmentSummary?.completedEfforts ?? []
    const best = fastestClimb(efforts)
    if (efforts.length >= 2 && best) return `连刷 ${efforts.length} 趟爬坡 · 最快 ${segmentClock(best.lockedFinish.timer_seconds, true)} · ${best.segmentName} · 均心率 ${segmentHeart(best.lockedFinish.avg_heart_rate_bpm)}${duration}`
    return finish
      ? `赛段净成绩 ${segmentClock(finish.timer_seconds)} · 赛段均功 ${segmentPower(finish.avg_power_watts)} · 均心率 ${segmentHeart(finish.avg_heart_rate_bpm)} · 爬升率 ${Math.round(finish.vam_m_per_h)} m/h · ${finish.clean_effort ? '纯净完赛' : '非纯净'}${duration}`
      : `赛段未完赛${duration}`
  }
  if (!timing || !telemetry?.power) return '完整记录 · 时长与功率暂不可读取'
  const seconds = Math.round(timing.effectiveDurationSeconds)
  return `完整记录 · ${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒 · 平均功率 ${telemetry.power.average == null ? '—' : `${Math.round(telemetry.power.average)} W`}`
}

type Row = { summary: HistorySummary; detail: HistoryRecord | null; fit: LocalFitStatus | null; upload: FitUploadState | null }
export function HistoryPage({
  identity,
  embeddedInModal = false,
  packSelectionAnalytics,
  onOpenCloudDetail,
  onFitUploaded
}: {
  identity: IdentityState
  embeddedInModal?: boolean
  packSelectionAnalytics?: PackSelectionAnalyticsPayload
  onOpenCloudDetail?: (cloudActivityId: string) => void
  onFitUploaded?: (cloudActivityId: string) => void
}) {
  const [rows, setRows] = useState<Row[]>([])
  const [selected, setSelected] = useState<string | null>(null)
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [cursor, setCursor] = useState<string | undefined>()
  const [revision, setRevision] = useState(0)
  const [loading, setLoading] = useState(true)
  const [unreadable, setUnreadable] = useState(false)
  const [persistWarning, setPersistWarning] = useState(false)
  const [exportingId, setExportingId] = useState<string | null>(null)
  const [exportFeedback, setExportFeedback] = useState<Record<string, FitExportResult>>({})
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [deleteErrorById, setDeleteErrorById] = useState<Record<string, string>>({})
  const [openError, setOpenError] = useState<string | null>(null)
  const api = window.cycleStopDesktop

  useEffect(() => {
    const refresh = () => { setCursor(undefined); setRevision(value => value + 1) }
    const stopUpdated = api.onHistoryUpdated(refresh)
    const stopError = api.onHistoryPersistError(refresh)
    const stopUpload = typeof api.onHistoryUploadUpdated === 'function'
      ? api.onHistoryUploadUpdated(next => {
        setRows(current => current.map(row => row.summary.activityId === next.activityId ? { ...row, upload: next } : row))
      })
      : undefined
    return () => { stopUpdated(); stopError(); stopUpload?.() }
  }, [api])
  useEffect(() => {
    let live = true
    setLoading(true)
    setUnreadable(false)
    void api.historyList(cursor).then(async page => {
      // The list IPC intentionally exposes an index only. Detail provides the
      // authoritative duration and average, including for pre-upgrade records.
      if (!live) return
      const items = await Promise.all(page.items.map(async summary => ({
        summary,
        detail: await api.historyGet(summary.activityId).catch(() => null),
        fit: typeof api.historyFitStatus === 'function'
          ? await api.historyFitStatus(summary.activityId).catch(() => null)
          : null,
        upload: typeof api.historyUploadStatus === 'function'
          ? await api.historyUploadStatus(summary.activityId).catch(() => null)
          : null
      })))
      if (!live) return
      setRows(previous => cursor ? [...previous, ...items.filter(item => !previous.some(row => row.summary.activityId === item.summary.activityId))] : items)
      setNextCursor(page.nextCursor)
      setPersistWarning(Boolean(page.lastPersistError))
    }).catch(() => { if (live) setUnreadable(true) }).finally(() => { if (live) setLoading(false) })
    return () => { live = false }
  }, [api, cursor, revision, identity.epoch, identity.status])

  const handleExportFit = async (summary: HistorySummary) => {
    if (exportingId || typeof api.historyExportFit !== 'function') return
    const id = summary.activityId
    setExportingId(id)
    try {
      const outcome = await api.historyExportFit(id, summary.segment?.name ?? summary.workout.name)
      setExportFeedback(current => ({ ...current, [id]: outcome }))
      if (outcome.status === 'unavailable') {
        setRows(current => current.map(row => row.summary.activityId === id
          ? { ...row, fit: { activityId: id, available: false, sizeBytes: null } }
          : row))
      }
    } catch {
      setExportFeedback(current => ({
        ...current,
        [id]: { status: 'failed', code: 'FIT_EXPORT_WRITE_FAILED', message: '导出失败，请检查目标目录权限或磁盘空间后重试。' }
      }))
    } finally {
      setExportingId(null)
    }
  }

  const handleUploadFit = async (summary: HistorySummary) => {
    if (typeof api.historyUploadFit !== 'function') return
    const id = summary.activityId
    setOpenError(null)
    const existing = rows.find(row => row.summary.activityId === id)?.upload
    if (existing?.status === 'uploading') return
    setRows(current => current.map(row => row.summary.activityId === id
      ? { ...row, upload: { activityId: id, status: 'uploading', targetOrigin: row.upload?.targetOrigin ?? '', startedAt: new Date().toISOString(), fileSha256Prefix: null } }
      : row))
    try {
      const next = await api.historyUploadFit(
        id,
        summary.segment?.name ?? summary.workout.name,
        undefined,
        packSelectionAnalytics
      )
      setRows(current => current.map(row => row.summary.activityId === id ? { ...row, upload: next } : row))
      if (next.status === 'uploaded' && next.cloudActivityId) {
        onFitUploaded?.(next.cloudActivityId)
      }
    } catch {
      const failed: FitUploadState = {
        activityId: id,
        status: 'failed',
        targetOrigin: existing?.targetOrigin ?? '',
        code: 'UPLOAD_INVOKE_FAILED',
        message: '无法发起上传，本地 FIT 文件已保留，请稍后重试。',
        retryable: true,
        requestId: null,
        fileSha256Prefix: null,
        updatedAt: new Date().toISOString()
      }
      setRows(current => current.map(row => row.summary.activityId === id ? { ...row, upload: failed } : row))
    }
  }

  const handleOpenCloud = async (activityId: string, cloudActivityId?: string) => {
    setOpenError(null)
    if (onOpenCloudDetail && cloudActivityId) {
      onOpenCloudDetail(cloudActivityId)
      return
    }
    if (typeof api.historyOpenCloudActivity !== 'function') return
    try {
      await api.historyOpenCloudActivity(activityId)
    } catch {
      setOpenError('暂时无法打开活动详情，请稍后重试。')
    }
  }

  const handleDeleteRecord = async (summary: HistorySummary) => {
    if (deletingId || typeof api.historyDelete !== 'function') return
    const id = summary.activityId
    setDeletingId(id)
    setDeleteErrorById(current => {
      if (!(id in current)) return current
      const next = { ...current }
      delete next[id]
      return next
    })
    try {
      const outcome = await api.historyDelete(id)
      if (outcome.status === 'deleted' || outcome.status === 'already_deleted') {
        setConfirmDeleteId(current => (current === id ? null : current))
        setSelected(current => (current === id ? null : current))
        setRows(current => current.filter(row => row.summary.activityId !== id))
      } else {
        setConfirmDeleteId(null)
        setDeleteErrorById(current => ({
          ...current,
          [id]: outcome.message || '删除本地记录失败，请稍后重试。'
        }))
      }
    } catch {
      setConfirmDeleteId(null)
      setDeleteErrorById(current => ({
        ...current,
        [id]: '删除本地记录失败，请稍后重试。'
      }))
    } finally {
      setDeletingId(null)
    }
  }

  const selectedRow = rows.find(row => row.summary.activityId === selected) ?? null
  const detail = selectedRow?.detail ?? null
  const result = detail?.recordKind === 'complete' ? detail.result as ActivityResult : null
  const selectedFeedback = selected ? exportFeedback[selected] : undefined
  const selectedUpload = selectedRow?.upload ?? null

  return <section className={embeddedInModal ? 'wb-history wb-history--modal' : 'wb-history'} aria-label="本地记录" data-testid="local-history-page">
    <div className="wb-history__header">
      {!embeddedInModal && <h1 className="wb-history__title" data-page-title>本地记录</h1>}
      <div className="wb-history__scope-bar">
        <span className="wb-history__scope-pill">{historyScopeLabel(identity)}</span>
        {!loading && rows.length > 0 && <span className="wb-history__count">共 {rows.length} 条记录</span>}
      </div>
    </div>

    {loading && <div className="wb-history__notice" role="status">正在读取本地记录…</div>}
    {unreadable && (
      <div className="wb-history__notice wb-history__notice--warn" role="status">
        <span>暂时无法读取本地记录。</span>
        <button type="button" className="wb-btn-sm" onClick={() => setRevision(value => value + 1)}>重试</button>
      </div>
    )}
    {persistWarning && <div className="wb-history__notice wb-history__notice--warn" role="status">部分记录未能保存到磁盘，本次运行中仍可查看。</div>}
    {!loading && !unreadable && !rows.length && (
      <div className="wb-history__empty">当前范围暂无训练记录。完成一次训练后，会在这里看到总结。</div>
    )}

    {rows.length > 0 && (
      <ul className="wb-history__list">
        {rows.map(({ summary, detail, fit, upload }) => {
          const feedback = exportFeedback[summary.activityId]
          const busy = exportingId === summary.activityId
          const badge = uploadBadgeLabel(upload, Boolean(fit?.available))
          const isSegment = Boolean(summary.segment || (detail?.recordKind === 'complete' && detail.result.sessionKind === 'segment_sim'))
          const canTriggerUpload = Boolean(fit?.available) && (
            (upload?.status === 'not_uploaded' && upload.canUpload)
            || (upload?.status === 'failed' && upload.retryable)
          )
          const badgeTone = upload?.status === 'uploaded'
            ? 'ok'
            : upload?.status === 'failed'
              ? 'err'
              : upload?.status === 'uploading' || upload?.blockedReason
                ? 'warn'
                : 'muted'

          return (
            <li
              key={summary.activityId}
              className={selected === summary.activityId ? 'wb-history__card wb-history__card--selected' : 'wb-history__card'}
            >
              <div className="wb-history__row">
                <button
                  type="button"
                  className="wb-history__main"
                  aria-pressed={selected === summary.activityId}
                  onClick={() => { setOpenError(null); setSelected(summary.activityId) }}
                >
                  <div className="wb-history__name-row">
                    <strong className="wb-history__name">{summary.segment?.name ?? summary.workout.name}</strong>
                    <span className={isSegment ? 'wb-history__kind wb-history__kind--seg' : 'wb-history__kind'}>
                      {isSegment ? '赛段挑战' : '训练课程'}
                    </span>
                  </div>
                  <time className="wb-history__time" dateTime={summary.endedAt}>
                    {new Date(summary.endedAt).toLocaleString('zh-CN')}
                  </time>
                  <small className="wb-history__summary">{describeHistoryRecord(summary, detail)}</small>
                </button>

                <div className="wb-history__actions">
                  <div className="wb-history__badges">
                    {badge && (
                      <span className={`wb-history__badge wb-history__badge--${badgeTone}`}>{badge}</span>
                    )}
                    {!fit?.available && (
                      <span className="wb-history__badge wb-history__badge--muted">
                        {fit?.pendingPersistence ? '待恢复' : '无 FIT'}
                      </span>
                    )}
                  </div>
                  <div className="wb-history__btn-row">
                    {fit?.available && (
                      <button
                        type="button"
                        className="wb-btn-sm"
                        disabled={busy || exportingId !== null}
                        onClick={() => void handleExportFit(summary)}
                      >
                        {busy ? '导出中…' : feedback?.status === 'failed' ? '重试导出 FIT' : '导出 FIT'}
                      </button>
                    )}
                    {canTriggerUpload && (
                      <button
                        type="button"
                        className="wb-btn-red wb-btn-xs"
                        data-testid={`history-row-upload-${summary.activityId}`}
                        onClick={() => void handleUploadFit(summary)}
                      >
                        {upload?.status === 'failed' ? '重试上传' : '上传至 CycleStop'}
                      </button>
                    )}
                    {upload?.status === 'uploading' && (
                      <button type="button" className="wb-btn-sm" disabled>上传中…</button>
                    )}
                    {!identity.community && upload?.status === 'uploaded' && (
                      <button
                        type="button"
                        className="wb-btn-sm"
                        data-testid={`history-row-open-detail-${summary.activityId}`}
                        onClick={() => void handleOpenCloud(summary.activityId, upload.cloudActivityId)}
                      >
                        查看详情
                      </button>
                    )}
                    {typeof api.historyDelete === 'function' && upload?.status !== 'uploading' && (
                      confirmDeleteId === summary.activityId ? (
                        <>
                          <button
                            type="button"
                            className="wb-btn-red wb-btn-xs"
                            data-testid={`history-row-delete-confirm-${summary.activityId}`}
                            disabled={deletingId !== null}
                            onClick={() => void handleDeleteRecord(summary)}
                          >
                            {deletingId === summary.activityId ? '删除中…' : '确认删除'}
                          </button>
                          <button
                            type="button"
                            className="wb-btn-sm"
                            data-testid={`history-row-delete-cancel-${summary.activityId}`}
                            disabled={deletingId !== null}
                            onClick={() => setConfirmDeleteId(null)}
                          >
                            取消
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="wb-btn-sm"
                          data-testid={`history-row-delete-${summary.activityId}`}
                          disabled={deletingId !== null}
                          onClick={() => setConfirmDeleteId(summary.activityId)}
                        >
                          删除
                        </button>
                      )
                    )}
                  </div>
                </div>
              </div>

              {deleteErrorById[summary.activityId] && (
                <div className="wb-history__feedback wb-history__feedback--err" role="alert">
                  {deleteErrorById[summary.activityId]}
                </div>
              )}

              {feedback?.status === 'exported' && (
                <div className="wb-history__feedback wb-history__feedback--ok" role="status">
                  已导出：{feedback.fileName}
                </div>
              )}
              {(feedback?.status === 'failed' || feedback?.status === 'unavailable') && (
                <div className="wb-history__feedback wb-history__feedback--err" role="status">
                  {feedback.message}
                </div>
              )}
            </li>
          )
        })}
      </ul>
    )}

    {nextCursor && (
      <div className="wb-history__more">
        <button type="button" className="wb-btn-sm" disabled={loading} onClick={() => setCursor(nextCursor)}>
          加载更多
        </button>
      </div>
    )}

    {selected && selectedRow && (
      <aside className="wb-history__detail" aria-label="单次训练总结">
        <div className="wb-history__detail-head">
          <h2>{detail ? (detail.segment?.name ?? detail.workout.name) : '单次训练总结'}</h2>
          <button type="button" className="wb-btn-sm" onClick={() => { setOpenError(null); setSelected(null) }}>
            关闭总结
          </button>
        </div>

        {detail ? (
          <div className="wb-history__detail-meta">
            <p>{describeHistoryRecord(detail, detail)}</p>
            <p>
              基准 FTP {detail.setup.baselineFtpWatts} W ·{' '}
              {!detail.segment && result?.sessionKind !== 'segment_sim' && `强度 ${detail.setup.intensityPercent}% · `}
              {detail.controlSafe ? '安全释放已确认' : '安全释放未确认'}
            </p>
            {(detail.segment || result?.sessionKind === 'segment_sim') ? null : result?.steps && result.dataGaps
              ? <p>已完成 {result.steps.filter(step => step.status === 'completed').length}/{result.steps.length} 个阶段 · 数据空窗 {result.dataGaps.length} 处</p>
              : <p>没有可读的完整训练总结。</p>}
          </div>
        ) : (
          <p className="wb-history__detail-empty">暂时无法读取这次训练的总结。</p>
        )}

        <ClimbEffortDetails efforts={result?.segmentSummary?.completedEfforts} />

        <div className="wb-history__detail-sections">
          <section className="wb-history__subcard" aria-label="FIT 文件导出">
            <p className="wb-history__subcard-text">{formatFitStatusLabel(selectedRow.fit)}</p>
            <div className="wb-history__btn-row">
              <button
                type="button"
                className="wb-btn-sm"
                disabled={!selectedRow.fit?.available || exportingId !== null}
                onClick={() => void handleExportFit(selectedRow.summary)}
              >
                {exportingId === selected
                  ? '正在导出 FIT…'
                  : selectedFeedback?.status === 'failed'
                    ? '重试导出 FIT'
                    : '导出 FIT 文件'}
              </button>
            </div>
            {selectedFeedback?.status === 'exported' && (
              <p className="wb-history__feedback wb-history__feedback--ok" role="status">
                已导出 FIT 文件：{selectedFeedback.fileName}
              </p>
            )}
            {(selectedFeedback?.status === 'failed' || selectedFeedback?.status === 'unavailable') && (
              <p className="wb-history__feedback wb-history__feedback--err" role="status">
                {selectedFeedback.message}
              </p>
            )}
          </section>

          <section className="wb-history__subcard" aria-label="CycleStop 云端上传">
            {selectedRow.fit?.available ? (
              <>
                {selectedUpload?.status === 'uploaded' && (
                  <>
                    <p className="wb-history__subcard-text" role="status">
                      {selectedUpload.alreadyImported ? '该活动已存在于 CycleStop（已完成去重关联）。' : '已上传并导入 CycleStop。'}
                    </p>
                    {!identity.community && <div className="wb-history__btn-row">
                      <button
                        type="button"
                        className="wb-btn-sm"
                        data-testid="history-detail-open-cloud"
                        onClick={() => void handleOpenCloud(selectedRow.summary.activityId, selectedUpload.cloudActivityId)}
                      >
                        查看活动详情
                      </button>
                    </div>}
                    <details className="wb-history__details">
                      <summary>排障信息</summary>
                      <p>云端活动 ID：{selectedUpload.cloudActivityId} · 文件哈希前缀：{selectedUpload.fileSha256.slice(0, 12)} · 目标环境：{selectedUpload.targetOrigin}</p>
                    </details>
                  </>
                )}
                {selectedUpload?.status === 'uploading' && (
                  <button type="button" className="wb-btn-sm" disabled>正在上传到 CycleStop…</button>
                )}
                {selectedUpload?.status === 'not_uploaded' && selectedUpload.canUpload && (
                  <div className="wb-history__btn-row">
                    <button
                      type="button"
                      className="wb-btn-red wb-btn-xs"
                      data-testid="history-detail-upload-btn"
                      onClick={() => void handleUploadFit(selectedRow.summary)}
                    >
                      上传到 CycleStop
                    </button>
                  </div>
                )}
                {selectedUpload?.status === 'not_uploaded' && selectedUpload.blockedReason === 'GUEST_RECORD' && (
                  <p className="wb-history__subcard-text" role="status">
                    访客本地记录不支持直传，请先离线导出 FIT 文件，登录 CycleStop 主站后在网页端上传。
                  </p>
                )}
                {selectedUpload?.status === 'not_uploaded' && selectedUpload.blockedReason === 'IDENTITY_NOT_READY' && (
                  <p className="wb-history__subcard-text" role="status">
                    当前未在线登录，可先离线导出 FIT 文件；在线登录后可主动上传到 CycleStop。
                  </p>
                )}
                {selectedUpload?.status === 'failed' && (
                  <>
                    <p className="wb-history__feedback wb-history__feedback--err" role="status">{selectedUpload.message}</p>
                    {selectedUpload.retryable && (
                      <div className="wb-history__btn-row">
                        <button type="button" className="wb-btn-red wb-btn-xs" onClick={() => void handleUploadFit(selectedRow.summary)}>
                          重试上传
                        </button>
                      </div>
                    )}
                    <details className="wb-history__details">
                      <summary>排障信息</summary>
                      <p>错误码：{selectedUpload.code}{selectedUpload.requestId ? ` · 请求 ID：${selectedUpload.requestId}` : ''}{selectedUpload.fileSha256Prefix ? ` · 文件哈希前缀：${selectedUpload.fileSha256Prefix}` : ''}{selectedUpload.targetOrigin ? ` · 目标环境：${selectedUpload.targetOrigin}` : ''}</p>
                    </details>
                  </>
                )}
                {openError && <p className="wb-history__feedback wb-history__feedback--err" role="status">{openError}</p>}
              </>
            ) : (
              <p className="wb-history__subcard-text">
                {selectedRow.fit?.pendingPersistence
                  ? 'FIT 文件落盘未确认，原件与本地缓存已保留，重启恢复确认后可上传到 CycleStop。'
                  : '无本地 FIT 文件，暂不可上传到 CycleStop。'}
              </p>
            )}
          </section>
        </div>
      </aside>
    )}
  </section>
}
