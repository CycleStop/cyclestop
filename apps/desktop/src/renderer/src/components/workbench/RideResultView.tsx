import { useEffect, useRef, useState } from 'react'
import type {
  FitExportResult,
  FitRecordingSnapshot,
  FitUploadState,
  IdentityState,
  IntervalsPushResult,
  IntervalsPushStatus,
  LocalFitStatus
} from '../../../../shared/contracts'
import type { ActivityResult, DesktopEndResult } from '../../api'
import { getSceneArt, resolveSceneVisualId } from '../../assets/design-v2/sceneVisualRegistry'
import { ClimbEffortDetails, fastestClimb } from '../ClimbEffortDetails'
import { formatDuration } from '../../formatDuration'
import { segmentClock, segmentHeart, segmentPower } from '../../activity/SegmentHud'
import { SceneBadge } from './SceneBadge'
import { IconArrowRight, IconCheckCircle, IconCloudUpload, IconHardDrive, IconMessageSquare } from './WorkbenchIcons'
import type { PackSelectionAnalyticsPayload } from '../../../../shared/openPacks'
import type { FeedbackModalPreset } from './workbenchTypes'

export function RideResultView({
  result,
  activityId,
  plannedWorkoutId,
  sceneId,
  packSelectionAnalytics,
  fitRecording,
  identity,
  fallback,
  unavailable,
  persistWarning,
  pendingUploadCount,
  backToSegments,
  onOpenCloudDetail,
  onFitUploaded,
  onOpenLocalHistory,
  onOpenFeedback,
  onDiscarded,
  onBack,
  onHome
}: {
  result: ActivityResult | null
  activityId: string | null
  plannedWorkoutId?: string | null
  sceneId?: string | null
  packSelectionAnalytics?: PackSelectionAnalyticsPayload
  fitRecording: FitRecordingSnapshot | null
  identity: IdentityState
  unavailable: boolean
  fallback: DesktopEndResult | null
  persistWarning: boolean
  pendingUploadCount: number
  backToSegments: boolean
  onOpenCloudDetail(cloudActivityId: string): void
  onFitUploaded?: (cloudActivityId: string) => void
  onOpenLocalHistory(): void
  onOpenFeedback?: (preset: FeedbackModalPreset) => void
  onDiscarded?: () => void
  onBack(): void
  onHome(): void
}) {
  const [diskStatus, setDiskStatus] = useState<LocalFitStatus | null>(null)
  const [uploadState, setUploadState] = useState<FitUploadState | null>(null)
  const [exporting, setExporting] = useState(false)
  const [exportResult, setExportResult] = useState<FitExportResult | null>(null)
  const [syncToIntervals, setSyncToIntervals] = useState(false)
  const [intervalsStatus, setIntervalsStatus] = useState<IntervalsPushStatus | null>(null)
  const [intervalsPushing, setIntervalsPushing] = useState(false)
  const [intervalsPushResult, setIntervalsPushResult] = useState<IntervalsPushResult | null>(null)
  const [discardConfirming, setDiscardConfirming] = useState(false)
  const [discarding, setDiscarding] = useState(false)
  const [discardError, setDiscardError] = useState<string | null>(null)
  const skipStatusFetchCloudIdRef = useRef<string | null>(null)

  const matchingRecording =
    fitRecording && (!activityId || fitRecording.activity_id === activityId) ? fitRecording : null

  useEffect(() => {
    setExportResult(null)
    setSyncToIntervals(false)
    setIntervalsStatus(null)
    setIntervalsPushResult(null)
    setIntervalsPushing(false)
    setDiscardConfirming(false)
    setDiscarding(false)
    setDiscardError(null)
    skipStatusFetchCloudIdRef.current = null
    if (!activityId) {
      setDiskStatus(null)
      setUploadState(null)
      return
    }
    const api = typeof window !== 'undefined' ? window.cycleStopDesktop : undefined
    let active = true
    if (typeof api?.historyFitStatus === 'function') {
      void api
        .historyFitStatus(activityId)
        .then(status => {
          if (active) setDiskStatus(status)
        })
        .catch(() => {
          if (active) setDiskStatus(null)
        })
    }
    if (typeof api?.historyUploadStatus === 'function') {
      void api
        .historyUploadStatus(activityId)
        .then(status => {
          if (active) setUploadState(status)
        })
        .catch(() => {
          if (active) setUploadState(null)
        })
    }
    const stopUpload =
      typeof api?.onHistoryUploadUpdated === 'function'
        ? api.onHistoryUploadUpdated(next => {
            if (active && next.activityId === activityId) setUploadState(next)
          })
        : undefined
    return () => {
      active = false
      stopUpload?.()
    }
  }, [activityId, matchingRecording?.state, matchingRecording?.fit_available, identity.epoch, identity.status, identity.user?.id])

  const uploadedCloudId = uploadState?.status === 'uploaded' ? uploadState.cloudActivityId : null
  const isOnlineReady = !identity.community && identity.status === 'ready'

  useEffect(() => {
    if (!uploadedCloudId || !isOnlineReady) {
      setIntervalsStatus(null)
      return
    }
    if (skipStatusFetchCloudIdRef.current === uploadedCloudId) {
      skipStatusFetchCloudIdRef.current = null
      return
    }
    const statusFetcher = typeof window !== 'undefined' ? window.cycleStopDesktop?.intervalsPushStatus : undefined
    if (typeof statusFetcher !== 'function') return
    let active = true
    void statusFetcher(uploadedCloudId)
      .then(status => {
        if (active) setIntervalsStatus(status)
      })
      .catch(() => {
        if (active) setIntervalsStatus(null)
      })
    return () => {
      active = false
    }
  }, [uploadedCloudId, isOnlineReady, identity.epoch, identity.user?.id])

  const fitAvailable =
    diskStatus !== null
      ? Boolean(diskStatus.available && (!matchingRecording || matchingRecording.fit_available))
      : Boolean(matchingRecording?.fit_available)

  const suggestedName = result?.workout.name ?? undefined

  const handleIntervalsPush = async (cloudActivityId: string) => {
    if (intervalsPushing) return
    const pusher = typeof window !== 'undefined' ? window.cycleStopDesktop?.intervalsPushActivity : undefined
    if (typeof pusher !== 'function') return
    setIntervalsPushing(true)
    setIntervalsPushResult(null)
    try {
      const outcome = await pusher(cloudActivityId)
      setIntervalsPushResult(outcome)
      if (outcome.status === 'synced') {
        setIntervalsStatus(prev => ({
          activityId: prev?.activityId ?? cloudActivityId,
          connected: true,
          canPush: true,
          reason: 'OK',
          synced: true,
          syncStatus: 'SYNCED',
          externalId: outcome.externalId,
          intervalsActivityId: outcome.intervalsActivityId,
          syncedAt: outcome.syncedAt
        }))
      }
    } catch {
      setIntervalsPushResult({
        status: 'failed',
        code: 'PUSH_INVOKE_FAILED',
        message: '同步至 Intervals.icu 失败，请稍后重试。',
        retryable: true
      })
    } finally {
      setIntervalsPushing(false)
    }
  }

  const handleExport = async () => {
    if (!activityId || exporting) return
    const exporter = window.cycleStopDesktop?.historyExportFit
    if (typeof exporter !== 'function') return
    setExporting(true)
    setExportResult(null)
    try {
      const outcome = await exporter(activityId, suggestedName)
      setExportResult(outcome)
      if (outcome.status === 'unavailable') setDiskStatus({ activityId, available: false, sizeBytes: null })
    } catch {
      setExportResult({
        status: 'failed',
        code: 'FIT_EXPORT_WRITE_FAILED',
        message: '导出失败，请检查目标目录权限或磁盘空间后重试。'
      })
    } finally {
      setExporting(false)
    }
  }

  // Strict 100% explicit manual upload — NEVER auto-upload!
  const handleManualUpload = async () => {
    if (!activityId || uploadState?.status === 'uploading') return
    const uploader = window.cycleStopDesktop?.historyUploadFit
    if (typeof uploader !== 'function') return
    const shouldAlsoPushIntervals = syncToIntervals
    setIntervalsPushResult(null)
    setUploadState({
      activityId,
      status: 'uploading',
      targetOrigin: uploadState?.targetOrigin ?? '',
      startedAt: new Date().toISOString(),
      fileSha256Prefix: null
    })
    try {
      const next = await uploader(
        activityId,
        suggestedName,
        plannedWorkoutId ?? undefined,
        packSelectionAnalytics
      )
      if (shouldAlsoPushIntervals && next.status === 'uploaded' && next.cloudActivityId) {
        skipStatusFetchCloudIdRef.current = next.cloudActivityId
      }
      setUploadState(next)
      if (next.status === 'uploaded' && next.cloudActivityId) {
        onFitUploaded?.(next.cloudActivityId)
      }
      if (shouldAlsoPushIntervals && next.status === 'uploaded' && next.cloudActivityId) {
        await handleIntervalsPush(next.cloudActivityId)
      }
    } catch {
      setUploadState({
        activityId,
        status: 'failed',
        targetOrigin: uploadState?.targetOrigin ?? '',
        code: 'UPLOAD_INVOKE_FAILED',
        message: '无法发起上传，本地 FIT 文件已保留，请稍后重试。',
        retryable: true,
        requestId: null,
        fileSha256Prefix: null,
        updatedAt: new Date().toISOString()
      })
    }
  }

  const handleDiscardRide = async () => {
    if (!activityId || discarding || uploadState?.status === 'uploaded' || uploadState?.status === 'uploading') return
    const deleter = typeof window !== 'undefined' ? window.cycleStopDesktop?.historyDelete : undefined
    if (typeof deleter !== 'function') {
      setDiscardError('当前环境不支持删除本地记录。')
      return
    }
    setDiscarding(true)
    setDiscardError(null)
    try {
      const outcome = await deleter(activityId)
      if (outcome.status === 'deleted' || outcome.status === 'already_deleted') {
        setDiscardConfirming(false)
        if (onDiscarded) {
          onDiscarded()
        } else {
          onHome()
        }
      } else {
        setDiscardError(outcome.message || '删除本次本地活动失败，请稍后重试。')
      }
    } catch {
      setDiscardError('删除本次本地活动失败，请稍后重试。')
    } finally {
      setDiscarding(false)
    }
  }

  const resolvedScene = resolveSceneVisualId(
    sceneId ?? (result?.sessionKind === 'segment_sim' ? result.segmentSummary?.segmentId : undefined)
  )
  const heroArt = getSceneArt(resolvedScene)

  if (unavailable) {
    return (
      <section className="wb-result" aria-label="训练结果不可用" data-testid="ride-result-unavailable">
        <div className="wb-result__wrap">
          <div className="wb-result__card">
            <div className="wb-result__kicker">RIDE COMPLETED · 训练结算</div>
            <h1 className="wb-result__title" style={{ color: 'var(--cs-ink)' }}>
              训练已结束，但本次结果暂不可用
            </h1>
            <p style={{ margin: 0, fontSize: 13, color: 'var(--cs-ink-2)' }}>
              本次未生成完整总结，可在右上角设置查看运行状态。
            </p>
            {fallback && (
              <div className="wb-result__unsafe-row" role={fallback.status === 'safe' ? 'status' : 'alert'}>
                <span style={{ fontSize: 13, color: 'var(--cs-warn)' }}>
                  {fallback.status === 'safe'
                    ? '骑行台控制已安全收口。重启应用后可开始新训练。'
                    : '骑行台安全释放未确认，请检查设备。重启应用前无法开始新训练。'}
                </span>
                {fallback.status !== 'safe' && onOpenFeedback && (
                  <button
                    type="button"
                    className="wb-btn-sm wb-result__unsafe-report-btn"
                    onClick={() =>
                      onOpenFeedback({
                        category: 'hardware_control',
                        summary: '骑行台安全释放未确认'
                      })
                    }
                    data-testid="result-unsafe-report-feedback"
                  >
                    <IconMessageSquare size={13} />
                    <span>上报诊断日志</span>
                  </button>
                )}
              </div>
            )}
            {persistWarning && <p role="status" style={{ color: 'var(--cs-warn)', margin: 0 }}>本次记录未能保存到本机。</p>}
            <div style={{ display: 'flex', gap: 10, marginTop: 6 }}>
              {fitAvailable && (
                <button type="button" className="wb-btn-sm" disabled={exporting} onClick={() => void handleExport()}>
                  <IconHardDrive size={13} />
                  <span>{exporting ? '正在导出 FIT…' : '导出本地 FIT'}</span>
                </button>
              )}
              <button type="button" className="wb-btn-red" onClick={onHome}>
                返回首页
              </button>
              <button type="button" className="wb-btn-sm" onClick={onBack}>
                {backToSegments ? '返回赛段' : '返回课程'}
              </button>
            </div>
          </div>
        </div>
      </section>
    )
  }

  if (!result) return null

  const efforts = result.sessionKind === 'segment_sim' ? result.segmentSummary?.completedEfforts ?? [] : []
  const best = fastestClimb(efforts)
  const recent = efforts.at(-1)
  const isUploaded = uploadState?.status === 'uploaded'
  const isUploading = uploadState?.status === 'uploading'
  const canDiscardRide = Boolean(activityId) && !isUploaded && !isUploading &&
    typeof (typeof window !== 'undefined' ? window.cycleStopDesktop?.historyDelete : undefined) === 'function'
  const canOfferIntervalsCheckbox =
    isOnlineReady &&
    fitAvailable &&
    !isUploaded &&
    ((uploadState?.status === 'not_uploaded' && uploadState.canUpload) ||
      (uploadState?.status === 'failed' && uploadState.retryable) ||
      uploadState?.status === 'uploading')
  const intervalsSynced = intervalsPushResult?.status === 'synced' || intervalsStatus?.synced === true
  const intervalsDeduplicated = intervalsPushResult?.status === 'synced' && intervalsPushResult.deduplicated
  const intervalsFailed = intervalsPushResult?.status === 'failed' ? intervalsPushResult : null
  const canShowManualIntervalsButton =
    isUploaded &&
    isOnlineReady &&
    !intervalsSynced &&
    !intervalsFailed &&
    Boolean(intervalsStatus?.canPush)
  const intervalsNoticeText: string | null = (() => {
    if (!isUploaded || !isOnlineReady || intervalsSynced) return null
    if (intervalsFailed) {
      return `已保存至 CycleStop；${intervalsFailed.message}`
    }
    if (intervalsStatus?.reason === 'AUTH_REVOKED') {
      return 'Intervals.icu 授权已失效，请前往「我的 → 数据源」重新连接。'
    }
    if (intervalsStatus?.reason === 'MISSING_SCOPE') {
      return 'Intervals.icu 缺少上传活动权限，请前往「我的 → 数据源」重新授权。'
    }
    if (intervalsStatus?.reason === 'SOURCE_DISABLED') {
      return 'Intervals.icu 数据源当前已停用，请前往「我的 → 数据源」重新启用。'
    }
    if (intervalsStatus?.reason === 'NOT_CONNECTED' && syncToIntervals) {
      return '已保存至 CycleStop；尚未连接 Intervals.icu，可在「我的 → 数据源」一键连接后补推。'
    }
    return null
  })()

  return (
    <section className="wb-result" aria-label="训练结果" data-testid="ride-result-page">
      <div className="wb-result__wrap">
        <div className="wb-result__hero">
          <img className="wb-result__hero-img" src={heroArt} alt="" />
          <div className="wb-result__hero-content">
            <div>
              <div className="wb-result__kicker">RIDE COMPLETED · 骑行结算</div>
              <h1 className="wb-result__title">{result.workout.name}</h1>
              <div style={{ fontSize: 13, color: 'var(--cs-anchor-muted)' }}>
                {new Date(result.timing.endedAt).toLocaleString('zh-CN')} ·{' '}
                {result.closeout.controlSafe ? '骑行台已安全收口' : '安全收口未确认'}
                {plannedWorkoutId ? ' · 已关联今日排课' : ''}
              </div>
            </div>
            {resolvedScene !== 'default-loop' && (
              <SceneBadge sceneId={resolvedScene} size={96} variant="medal" />
            )}
          </div>
        </div>

        {!result.closeout.controlSafe && (
          <div className="wb-result__card wb-result__unsafe-banner" role="alert" data-testid="result-unsafe-release-banner">
            <span>本次训练的骑行台安全释放未确认，请检查设备阻力。</span>
            {onOpenFeedback && (
              <button
                type="button"
                className="wb-btn-sm wb-result__unsafe-report-btn"
                onClick={() =>
                  onOpenFeedback({
                    category: 'hardware_control',
                    summary: '骑行台安全释放未确认'
                  })
                }
                data-testid="result-unsafe-report-feedback"
              >
                <IconMessageSquare size={13} />
                <span>上报诊断日志</span>
              </button>
            )}
          </div>
        )}
        {persistWarning && (
          <div className="wb-result__card" role="status" style={{ borderColor: 'var(--cs-warn-dot)', color: 'var(--cs-warn)' }}>
            本次记录未能保存到本机，离开前仍可查看总结。
          </div>
        )}

        {(() => {
          const avgPower = result.telemetry.power.average
          const maxPower = result.telemetry.power.maximum
          const avgCadence = result.telemetry.cadence.average
          const maxCadence = result.telemetry.cadence.maximum
          const baselineFtp = result.initialSetup?.baselineFtpWatts ?? 0
          const effectiveSec = result.timing.effectiveDurationSeconds
          const estimatedLoad =
            avgPower != null && Number.isFinite(avgPower) && avgPower > 0 && baselineFtp > 0 && effectiveSec > 0
              ? Math.max(0, Math.round((effectiveSec / 3600) * Math.pow(avgPower / baselineFtp, 2) * 100))
              : null
          const segmentSectors = result.segmentSummary?.sectors ?? []
          const segmentDistanceM = segmentSectors.reduce((sum, s) => sum + (s.distance_meters ?? 0), 0)
          const segmentAscentM = result.segmentSummary?.lockedFinish?.total_ascent_meters ?? null
          const durationSub =
            segmentDistanceM > 0 || segmentAscentM != null
              ? `${segmentDistanceM > 0 ? `${(segmentDistanceM / 1000).toFixed(2)} km` : '— km'} · ${segmentAscentM != null ? `+${Math.round(segmentAscentM)} m` : '— m'}`
              : result.timing.plannedDurationSeconds != null
                ? `计划 ${formatDuration(result.timing.plannedDurationSeconds)}`
                : '里程 — · 爬升 —'
          const powerSub = `峰值 ${maxPower == null ? '—' : `${Math.round(maxPower)} W`} · 标准功率 —`
          const cadenceSub = `峰值 ${maxCadence == null ? '—' : `${Math.round(maxCadence)} rpm`}`
          const hrSub = `负荷 ${estimatedLoad == null ? '—' : estimatedLoad}`
          return (
            <div className="wb-result__kpi-grid">
              <div className="wb-result__kpi">
                <span className="wb-result__kpi-lbl">有效时长</span>
                <span className="wb-result__kpi-val">{formatDuration(effectiveSec)}</span>
                <span className="wb-result__kpi-sub">{durationSub}</span>
              </div>
              <div className="wb-result__kpi">
                <span className="wb-result__kpi-lbl">平均功率</span>
                <span className="wb-result__kpi-val">
                  {avgPower == null ? '—' : `${Math.round(avgPower)} W`}
                </span>
                <span className="wb-result__kpi-sub">{powerSub}</span>
              </div>
              <div className="wb-result__kpi">
                <span className="wb-result__kpi-lbl">平均踏频</span>
                <span className="wb-result__kpi-val">
                  {avgCadence == null ? '—' : `${Math.round(avgCadence)} rpm`}
                </span>
                <span className="wb-result__kpi-sub">{cadenceSub}</span>
              </div>
              <div className="wb-result__kpi">
                <span className="wb-result__kpi-lbl">平均心率</span>
                <span className="wb-result__kpi-val" style={{ color: 'var(--cs-red)' }}>
                  {result.telemetry.heart_rate.average == null
                    ? '—'
                    : `${Math.round(result.telemetry.heart_rate.average)} bpm`}
                </span>
                <span className="wb-result__kpi-sub">{hrSub}</span>
              </div>
            </div>
          )
        })()}

        {result.sessionKind === 'segment_sim' && (
          <div className="wb-result__card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong>{efforts.length >= 2 ? `双向连刷 · 完成 ${efforts.length} 趟爬坡` : '赛段净成绩'}</strong>
              <strong style={{ fontSize: 18 }}>
                {efforts.length >= 2 && best && recent
                  ? `最快 ${segmentClock(best.lockedFinish.timer_seconds, true)}`
                  : result.segmentSummary?.lockedFinish
                    ? segmentClock(result.segmentSummary.lockedFinish.timer_seconds)
                    : '未完赛'}
              </strong>
            </div>
            {result.segmentSummary?.lockedFinish && (
              <div style={{ fontSize: 13, color: 'var(--cs-ink-2)' }}>
                {segmentPower(result.segmentSummary.lockedFinish.avg_power_watts)} ·{' '}
                {segmentHeart(result.segmentSummary.lockedFinish.avg_heart_rate_bpm)} ·{' '}
                {Math.round(result.segmentSummary.lockedFinish.vam_m_per_h)} m/h
              </div>
            )}
            <ClimbEffortDetails efforts={efforts} />
          </div>
        )}

        {/* Explicit Manual FIT Upload & Export Card */}
        <div className="wb-result__card" aria-label="本地 FIT 文件与手动上传" data-testid="result-upload-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <strong style={{ fontSize: 15 }}>保存与上传</strong>
            {isUploaded && (
              <div className="wb-result__status-badges">
                <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--cs-ok)', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <IconCheckCircle size={14} />
                  <span>{uploadState.alreadyImported ? '已关联云端记录（去重）' : '已成功上传至 CycleStop 云端'}</span>
                </span>
                {isOnlineReady && intervalsSynced && (
                  <span className="wb-result__intervals-badge" data-testid="result-intervals-synced-badge">
                    <IconCheckCircle size={13} />
                    <span>{intervalsDeduplicated ? '已同步至 Intervals.icu（已去重）' : '已同步至 Intervals.icu'}</span>
                  </span>
                )}
              </div>
            )}
          </div>

          {fitAvailable ? (
            <>
              <div style={{ fontSize: 13, color: 'var(--cs-ink-2)' }}>
                .FIT 文件已保存至本机
                {diskStatus?.sizeBytes ? `（${Math.max(1, Math.round(diskStatus.sizeBytes / 1024))} KB）` : ''}
                {pendingUploadCount > 0 ? ` · 本机另有 ${pendingUploadCount} 份待上传队列` : ''}
              </div>

              <div className="wb-result__upload-actions">
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
                  {isUploaded && identity.community ? <span>已上传至 CycleStop</span> : isUploaded ? (
                    <button
                      type="button"
                      className="wb-btn-red"
                      onClick={() => onOpenCloudDetail(uploadState.cloudActivityId)}
                      data-testid="result-open-deep-review"
                    >
                      <span>查看深度复盘</span>
                      <IconArrowRight size={15} />
                    </button>
                  ) : uploadState?.status === 'uploading' ? (
                    <button type="button" className="wb-btn-red" disabled>
                      <IconCloudUpload size={15} />
                      <span>正在上传到 CycleStop…</span>
                    </button>
                  ) : uploadState?.status === 'not_uploaded' && uploadState.canUpload ? (
                    <button
                      type="button"
                      className="wb-btn-red"
                      onClick={() => void handleManualUpload()}
                      data-testid="result-manual-upload-btn"
                    >
                      <IconCloudUpload size={15} />
                      <span>保存并上传至 CycleStop</span>
                    </button>
                  ) : uploadState?.status === 'failed' && uploadState.retryable ? (
                    <button
                      type="button"
                      className="wb-btn-red"
                      onClick={() => void handleManualUpload()}
                      data-testid="result-retry-upload-btn"
                    >
                      <IconCloudUpload size={15} />
                      <span>重试上传至 CycleStop</span>
                    </button>
                  ) : null}

                  {isUploaded && isOnlineReady && (intervalsPushing || canShowManualIntervalsButton) && (
                    <button
                      type="button"
                      className="wb-btn-sm wb-result__intervals-btn"
                      disabled={intervalsPushing}
                      onClick={() => void handleIntervalsPush(uploadState.cloudActivityId)}
                      data-testid="result-intervals-push-btn"
                    >
                      <IconCloudUpload size={14} />
                      <span>{intervalsPushing ? '正在同步至 Intervals.icu…' : '同步至 Intervals.icu'}</span>
                    </button>
                  )}

                  <button
                    type="button"
                    className="wb-btn-sm"
                    style={{ padding: '9px 14px', fontSize: 13 }}
                    disabled={exporting}
                    onClick={() => void handleExport()}
                  >
                    <IconHardDrive size={14} />
                    <span>{exporting ? '正在导出 FIT…' : '导出本地 FIT'}</span>
                  </button>

                  {pendingUploadCount > 0 && (
                    <button
                      type="button"
                      className="wb-btn-sm"
                      style={{ padding: '9px 14px', fontSize: 13 }}
                      onClick={onOpenLocalHistory}
                    >
                      <span>查看本地待传队列 ({pendingUploadCount})</span>
                    </button>
                  )}
                </div>

                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                  {canDiscardRide && !discardConfirming && (
                    <button
                      type="button"
                      className="wb-btn-sm wb-result__discard-btn"
                      onClick={() => {
                        setDiscardError(null)
                        setDiscardConfirming(true)
                      }}
                      data-testid="result-discard-btn"
                    >
                      放弃本次活动
                    </button>
                  )}
                  <button
                    type="button"
                    className="wb-btn-sm"
                    style={{ padding: '9px 14px', fontSize: 13 }}
                    onClick={onBack}
                  >
                    {backToSegments ? '返回赛段' : '返回课程'}
                  </button>
                  <button
                    type="button"
                    className="wb-btn-sm"
                    style={{ padding: '9px 14px', fontSize: 13 }}
                    onClick={onHome}
                  >
                    返回首页
                  </button>
                </div>
              </div>

              {canDiscardRide && discardConfirming && (
                <div className="wb-result__discard-confirm" role="alert" data-testid="result-discard-confirm">
                  <span className="wb-result__discard-text">
                    确认放弃本次活动？将永久删除本机 .FIT 文件与本地记录，且不可恢复。
                  </span>
                  <div className="wb-result__discard-actions">
                    <button
                      type="button"
                      className="wb-btn-sm wb-result__discard-confirm-btn"
                      disabled={discarding}
                      onClick={() => void handleDiscardRide()}
                      data-testid="result-discard-confirm-btn"
                    >
                      {discarding ? '正在删除…' : '确认放弃'}
                    </button>
                    <button
                      type="button"
                      className="wb-btn-sm"
                      disabled={discarding}
                      onClick={() => {
                        setDiscardConfirming(false)
                        setDiscardError(null)
                      }}
                      data-testid="result-discard-cancel-btn"
                    >
                      取消
                    </button>
                  </div>
                </div>
              )}

              {discardError && (
                <p role="alert" style={{ margin: 0, fontSize: 13, color: 'var(--cs-red)' }} data-testid="result-discard-error">
                  {discardError}
                </p>
              )}

              {canOfferIntervalsCheckbox && (
                <label className="wb-result__intervals-opt" data-testid="result-intervals-checkbox-label">
                  <input
                    type="checkbox"
                    className="wb-result__intervals-checkbox"
                    checked={syncToIntervals}
                    disabled={uploadState?.status === 'uploading'}
                    onChange={event => setSyncToIntervals(event.target.checked)}
                    data-testid="result-intervals-checkbox"
                  />
                  <span>同时同步至 Intervals.icu</span>
                </label>
              )}

              {intervalsNoticeText && (
                <div className="wb-result__intervals-notice" role="status" data-testid="result-intervals-notice">
                  <span>{intervalsNoticeText}</span>
                  {intervalsFailed?.retryable && uploadedCloudId && (
                    <button
                      type="button"
                      className="wb-btn-sm wb-result__intervals-retry"
                      disabled={intervalsPushing}
                      onClick={() => void handleIntervalsPush(uploadedCloudId)}
                      data-testid="result-intervals-retry-btn"
                    >
                      {intervalsPushing ? '正在重试…' : '重试同步'}
                    </button>
                  )}
                </div>
              )}

              {uploadState?.status === 'not_uploaded' && uploadState.blockedReason === 'GUEST_RECORD' && (
                <p role="status" style={{ margin: 0, fontSize: 13, color: 'var(--cs-ink-2)' }}>
                  访客本地记录不支持直传，请先离线导出 FIT 文件，登录 CycleStop 后上传。
                </p>
              )}
              {uploadState?.status === 'not_uploaded' && uploadState.blockedReason === 'IDENTITY_NOT_READY' && (
                <p role="status" style={{ margin: 0, fontSize: 13, color: 'var(--cs-ink-2)' }}>
                  当前未在线登录，本地 FIT 已保留；在线登录后可随时手动上传至 CycleStop。
                </p>
              )}
              {uploadState?.status === 'failed' && (
                <p role="status" style={{ margin: 0, fontSize: 13, color: 'var(--cs-red)' }}>
                  {uploadState.message}（错误码：{uploadState.code}）
                </p>
              )}
            </>
          ) : (
            <div style={{ display: 'grid', gap: 10 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                <p role="status" style={{ margin: 0, fontSize: 13, color: 'var(--cs-ink-2)' }}>
                  {matchingRecording?.state === 'incomplete'
                    ? '本次训练未形成有效时长，未生成 FIT 文件。'
                    : '本次记录暂无可导出的 FIT 文件。'}
                </p>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                  {canDiscardRide && !discardConfirming && (
                    <button
                      type="button"
                      className="wb-btn-sm wb-result__discard-btn"
                      onClick={() => {
                        setDiscardError(null)
                        setDiscardConfirming(true)
                      }}
                      data-testid="result-discard-btn"
                    >
                      放弃本次活动
                    </button>
                  )}
                  <button type="button" className="wb-btn-sm" onClick={onBack}>
                    {backToSegments ? '返回赛段' : '返回课程'}
                  </button>
                  <button type="button" className="wb-btn-red" onClick={onHome}>
                    返回首页
                  </button>
                </div>
              </div>
              {canDiscardRide && discardConfirming && (
                <div className="wb-result__discard-confirm" role="alert" data-testid="result-discard-confirm">
                  <span className="wb-result__discard-text">
                    确认放弃本次活动？将永久删除本机 .FIT 文件与本地记录，且不可恢复。
                  </span>
                  <div className="wb-result__discard-actions">
                    <button
                      type="button"
                      className="wb-btn-sm wb-result__discard-confirm-btn"
                      disabled={discarding}
                      onClick={() => void handleDiscardRide()}
                      data-testid="result-discard-confirm-btn"
                    >
                      {discarding ? '正在删除…' : '确认放弃'}
                    </button>
                    <button
                      type="button"
                      className="wb-btn-sm"
                      disabled={discarding}
                      onClick={() => {
                        setDiscardConfirming(false)
                        setDiscardError(null)
                      }}
                      data-testid="result-discard-cancel-btn"
                    >
                      取消
                    </button>
                  </div>
                </div>
              )}
              {discardError && (
                <p role="alert" style={{ margin: 0, fontSize: 13, color: 'var(--cs-red)' }} data-testid="result-discard-error">
                  {discardError}
                </p>
              )}
            </div>
          )}

          {exportResult?.status === 'exported' && (
            <p role="status" style={{ margin: 0, fontSize: 13, color: 'var(--cs-ok)' }}>
              已导出 FIT 文件：{exportResult.fileName}
            </p>
          )}
          {(exportResult?.status === 'failed' || exportResult?.status === 'unavailable') && (
            <p role="status" style={{ margin: 0, fontSize: 13, color: 'var(--cs-red)' }}>
              {exportResult.message}
            </p>
          )}
        </div>
      </div>
    </section>
  )
}
