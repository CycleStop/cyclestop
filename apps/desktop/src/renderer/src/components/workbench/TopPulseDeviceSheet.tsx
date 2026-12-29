import { useEffect, useState } from 'react'
import type {
  EmbeddedTopSheetTab,
  TodayStatusRangeBand,
  TodayStatusSnapshot,
  TodayStatusTone
} from '../../../../shared/contracts'
import type { ProductRuntime } from '../../App'
import type { DeviceBindings, DeviceIssue, DeviceKind, RuntimeDevice } from '../../api'
import type { useAccountFacts } from '../accountFacts'
import {
  formatRuntimeStatusReason,
  formatScanErrorMessage,
  resolveScanButtonDisabledTitle
} from './deviceSheetHelpers'
import type { FeedbackModalPreset, PendingLaunchRequest } from './workbenchTypes'
import {
  IconAlertTriangle,
  IconBike,
  IconCheckCircle,
  IconHeartPulse,
  IconPlay,
  IconRadio,
  IconRefresh,
  IconX
} from './WorkbenchIcons'

function orderedDevices(devices: RuntimeDevice[], kind: DeviceKind, bindings: DeviceBindings | null) {
  const binding = bindings?.[kind]
  return devices
    .filter(device => device.kind === kind)
    .sort((left, right) => Number(right.id === binding?.id) - Number(left.id === binding?.id))
}

function issueText(issue: DeviceIssue): string | null {
  if (issue === 'clear_failed') return '自动连接记录清理失败'
  if (issue === 'save_failed') return '自动连接未保存'
  if (issue === 'disconnect_failed') return '断开连接失败'
  if (issue === 'connect_failed') return '连接失败'
  return null
}

function formatMonthDay(day: string): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day.slice(5).replace('-', '/') : day
}

function formatSigned(value: number | null, suffix = ''): string {
  if (value === null || !Number.isFinite(value)) return '—'
  const sign = value > 0 ? '+' : ''
  return `${sign}${value.toFixed(1)}${suffix}`
}

function formatSleepSeconds(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds <= 0) return '—'
  const totalMins = Math.round(seconds / 60)
  const h = Math.floor(totalMins / 60)
  const m = totalMins % 60
  return `${h}h${String(m).padStart(2, '0')}m`
}

function formatSleepHours(hours: number | null): string {
  if (hours === null || !Number.isFinite(hours) || hours <= 0) return '—'
  return formatSleepSeconds(Math.round(hours * 3600))
}

function mapRangePct(val: number | null, band: TodayStatusRangeBand | null): number | null {
  if (val === null || !band || !Number.isFinite(val)) return null
  const span = Math.max(1, band.high - band.low)
  const ratio = (val - band.low) / span
  return Math.min(95, Math.max(5, 26 + ratio * 48))
}

function toneClass(tone: TodayStatusTone): string {
  if (tone === 'ok') return 'is-ok'
  if (tone === 'warn') return 'is-warn'
  if (tone === 'danger') return 'is-danger'
  return 'is-neutral'
}

function RecoveryRangeCard({
  title,
  valueToday,
  value7d,
  band,
  sampleCount,
  decimals = 0
}: {
  title: string
  valueToday: number | null
  value7d: number | null
  band: TodayStatusRangeBand | null
  sampleCount: number
  decimals?: number
}) {
  const fmt = (v: number | null) => (v === null ? '—' : decimals > 0 ? v.toFixed(decimals) : String(Math.round(v)))
  const dot7dPct = mapRangePct(value7d, band)
  const dotTodayPct = mapRangePct(valueToday, band)
  const lowTick = band ? Math.round(band.low) : null
  const highTick = band ? Math.round(band.high) : null

  return (
    <div className="ts-range-card">
      <div className="ts-range-head">
        <span className="ts-range-title">{title}</span>
        <span className="ts-range-sub">
          {band
            ? band.state === 'provisional'
              ? `校准中 ${band.n}/14天`
              : '60日个人区间'
            : sampleCount > 0
              ? `建立中 ${sampleCount}/14天`
              : '60日个人区间'}
        </span>
      </div>
      <div className="ts-range-vals">
        <span className="ts-today-val">
          今日 <strong className="tnum">{fmt(valueToday)}</strong>
        </span>
        <span className="ts-7d-val">
          <span className="ts-diamond-glyph" aria-hidden="true">◆</span>{' '}
          <strong className="tnum">{fmt(value7d)}</strong> <em>7日</em>
        </span>
      </div>
      {band && lowTick !== null && highTick !== null ? (
        <>
          <div className="ts-slider-track" aria-label={`${title} 60日个人区间 ${lowTick} 至 ${highTick}`}>
            <div className="ts-slider-rail" />
            <div
              className={band.state === 'provisional' ? 'ts-slider-band is-provisional' : 'ts-slider-band'}
              style={{ left: '26%', width: '48%' }}
            />
            {dot7dPct !== null && (
              <div
                className="ts-slider-diamond"
                style={{ left: `${dot7dPct.toFixed(1)}%` }}
                title={`7日均值 ${fmt(value7d)}`}
              />
            )}
            {dotTodayPct !== null && (
              <div
                className="ts-slider-today-dot"
                style={{ left: `${dotTodayPct.toFixed(1)}%` }}
                title={`今日 ${fmt(valueToday)}`}
              />
            )}
          </div>
          <div className="ts-slider-scale tnum">
            <span style={{ left: '26%' }}>{lowTick}</span>
            <span style={{ left: '74%' }}>{highTick}</span>
          </div>
        </>
      ) : (
        <div className="ts-range-empty">持续记录满 7 天后显示个人正常区间标尺</div>
      )}
    </div>
  )
}

export function TopPulseDeviceSheet({
  open,
  activeTab,
  onTabChange,
  runtime,
  account,
  todayStatus,
  online,
  scanRequested,
  scanError,
  pendingLaunch,
  onDiscover,
  onOpenFeedback,
  onRefreshTodayStatus,
  onClose,
  onClearPendingLaunch
}: {
  open: boolean
  activeTab: EmbeddedTopSheetTab
  onTabChange(tab: EmbeddedTopSheetTab): void
  runtime: ProductRuntime
  account: ReturnType<typeof useAccountFacts>
  todayStatus: TodayStatusSnapshot | null
  online: boolean
  scanRequested: boolean
  scanError?: string | null
  pendingLaunch: PendingLaunchRequest | null
  onDiscover(): void
  onOpenFeedback?(preset?: FeedbackModalPreset): void
  onRefreshTodayStatus?(): void
  onClose(): void
  onClearPendingLaunch(): void
}) {
  const [unitMode, setUnitMode] = useState<'abs' | 'pct'>('abs')
  const [confirmDisconnect, setConfirmDisconnect] = useState<DeviceKind | null>(null)

  useEffect(() => {
    if (!open) {
      setConfirmDisconnect(null)
      return
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [open, onClose])

  if (!open) return null

  const scan = runtime.snapshot?.devices.scan
  const scanning = scanRequested && scan?.status === 'scanning'
  const blocked = Boolean(runtime.snapshot?.activity && runtime.snapshot.activity.state !== 'ended' && !runtime.desktopEnd)
  const operationBlocked = blocked || runtime.busy
  const statusState = runtime.status?.state ?? (runtime.ready ? 'ready' : 'failed')
  const runtimeStarting = !runtime.ready && statusState === 'starting'
  const runtimeFailed = !runtime.ready && !runtimeStarting
  const runtimeErrorReason = runtimeFailed
    ? formatRuntimeStatusReason(runtime.status ?? { state: statusState }, runtime.error)
    : null
  const scanDisabledTitle = resolveScanButtonDisabledTitle({
    ready: runtime.ready,
    statusState,
    blocked,
    busy: runtime.busy,
    scanning
  })
  const activeScanError = runtime.ready
    ? scanError ??
      (scanRequested && scan?.status === 'failed'
        ? formatScanErrorMessage(runtime.error ?? '扫描附近设备失败，请确认系统蓝牙已开启后重试')
        : null)
    : null
  const trainerConnected = runtime.snapshot?.devices.trainer_connection === 'connected'
  const simSupported = runtime.snapshot?.devices.capabilities?.supports_simulation === true
  const simBlocked = pendingLaunch?.kind === 'segment' && trainerConnected && !simSupported
  const readyToContinue = Boolean(
    pendingLaunch && !operationBlocked && runtime.ready && trainerConnected && (pendingLaunch.kind === 'workout' || simSupported)
  )

  const tel = runtime.snapshot?.telemetry
  const powerW = tel?.power?.current && tel.power.value != null ? `${Math.round(tel.power.value)} W` : null
  const cadenceRpm = tel?.cadence?.current && tel.cadence.value != null ? `${Math.round(tel.cadence.value)} rpm` : null
  const hrBpm = tel?.heart_rate?.current && tel.heart_rate.value != null ? `${Math.round(tel.heart_rate.value)} bpm` : null

  const sections: Array<{ kind: DeviceKind; title: string; protocol: string }> = [
    { kind: 'trainer', title: '智能骑行台', protocol: 'FTMS / FE-C' },
    { kind: 'heart_rate', title: '心率监测器', protocol: 'BLE HR' }
  ]

  const isPct = unitMode === 'pct'
  const tsbPrimary = todayStatus?.hasActivityData
    ? isPct
      ? formatSigned(todayStatus.tsbPercent, '%')
      : formatSigned(todayStatus.tsb)
    : '—'
  const tsbSecondary = todayStatus?.hasActivityData
    ? isPct
      ? `${formatSigned(todayStatus.tsb)} 状态平衡`
      : `${formatSigned(todayStatus.tsbPercent, '%')} 状态平衡`
    : '状态平衡 待同步'
  const displayWeightKg = todayStatus?.weightTodayKg ?? account.profile.athlete?.basicState.weightKg ?? null

  return (
    <>
      <div
        className="cs-sheet-backdrop"
        onClick={e => {
          e.stopPropagation()
          onClose()
        }}
        aria-hidden="true"
        data-testid="top-sheet-backdrop"
      />
      <aside
        className="cs-top-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={activeTab === 'pulse' ? '今日状态' : '设备连接'}
        data-testid="top-pulse-device-sheet"
      >
        <div className="cs-top-sheet__head">
          <div className="cs-top-sheet__switcher" role="tablist" aria-label="顶部抽屉视图">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'pulse'}
              className={activeTab === 'pulse' ? 'cs-top-switch-btn is-active' : 'cs-top-switch-btn'}
              onClick={() => onTabChange('pulse')}
              data-testid="top-sheet-tab-pulse"
            >
              今日状态
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'devices'}
              className={activeTab === 'devices' ? 'cs-top-switch-btn is-active' : 'cs-top-switch-btn'}
              onClick={() => onTabChange('devices')}
              data-testid="top-sheet-tab-devices"
            >
              设备连接
            </button>
          </div>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            {activeTab === 'pulse' && online && onRefreshTodayStatus && (
              <button
                type="button"
                className="wb-icon-btn"
                onClick={onRefreshTodayStatus}
                title="刷新今日状态"
                aria-label="刷新今日状态"
                data-testid="top-sheet-refresh-pulse"
              >
                <IconRefresh size={14} />
              </button>
            )}
            <button
              type="button"
              className="wb-icon-btn"
              onClick={onClose}
              aria-label="关闭顶部抽屉"
              data-testid="top-sheet-close"
            >
              <IconX size={15} />
            </button>
          </div>
        </div>

        <div className="cs-top-sheet__body">
          {activeTab === 'pulse' ? (
            <div className="ts-status-shell" data-testid="top-sheet-pulse-panel">
              <div className="ts-top-row">
                <div className="ts-date-pill">
                  <span className={`ts-live-dot ${!online || todayStatus?.stale ? 'is-warn' : 'is-ok'}`} aria-hidden="true" />
                  <span>今日 · {formatMonthDay(todayStatus?.day ?? new Date().toISOString().slice(0, 10))}</span>
                  {(!online || todayStatus?.stale) && todayStatus?.syncedAt && (
                    <span className="ts-cache-note">离线缓存</span>
                  )}
                </div>

                <div className="ts-unit-seg" role="tablist" aria-label="状态显示单位">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={!isPct}
                    className={!isPct ? 'ts-unit-btn is-active' : 'ts-unit-btn'}
                    onClick={() => setUnitMode('abs')}
                    data-testid="pulse-unit-abs"
                  >
                    绝对值
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={isPct}
                    className={isPct ? 'ts-unit-btn is-active' : 'ts-unit-btn'}
                    onClick={() => setUnitMode('pct')}
                    data-testid="pulse-unit-pct"
                  >
                    %
                  </button>
                </div>
              </div>

              <div className="ts-hero-row">
                <div className="ts-hero-values">
                  <strong className="ts-hero-primary tnum" data-testid="pulse-hero-primary">
                    {tsbPrimary}
                  </strong>
                  <span className="ts-hero-secondary tnum" data-testid="pulse-hero-secondary">
                    {tsbSecondary}
                  </span>
                </div>
                <span className={`ts-state-badge ${toneClass(todayStatus?.statusTone ?? 'neutral')}`}>
                  {todayStatus?.statusLabel ?? '待记录'}
                </span>
              </div>

              <div className="ts-trio-grid">
                <div className="ts-trio-card">
                  <span className="ts-trio-label">长期体能</span>
                  <strong className="ts-trio-val tnum">
                    {todayStatus?.ctl != null ? todayStatus.ctl.toFixed(1) : '—'}
                  </strong>
                </div>
                <div className="ts-trio-card">
                  <span className="ts-trio-label">短期疲劳</span>
                  <strong className="ts-trio-val tnum">
                    {todayStatus?.atl != null ? todayStatus.atl.toFixed(1) : '—'}
                  </strong>
                </div>
                <div className="ts-trio-card">
                  <span className="ts-trio-label">今日负荷</span>
                  <div className="ts-trio-val-row">
                    <strong className="ts-trio-val tnum" data-testid="pulse-ridden-load">
                      负荷 {todayStatus?.riddenLoad ?? 0}
                    </strong>
                    <span className="ts-trio-sub tnum" data-testid="pulse-planned-load">
                      计划待练 负荷 {todayStatus?.plannedRemainingLoad ?? 0}
                    </span>
                  </div>
                </div>
              </div>

              <div className="ts-range-grid">
                <RecoveryRangeCard
                  title="HRV (ms)"
                  valueToday={todayStatus?.hrvToday ?? null}
                  value7d={todayStatus?.hrv7d ?? null}
                  band={todayStatus?.hrvBand ?? null}
                  sampleCount={todayStatus?.hrvSampleCount ?? 0}
                  decimals={0}
                />
                <RecoveryRangeCard
                  title="静息心率 (bpm)"
                  valueToday={todayStatus?.rhrToday ?? null}
                  value7d={todayStatus?.rhr7d ?? null}
                  band={todayStatus?.rhrBand ?? null}
                  sampleCount={todayStatus?.rhrSampleCount ?? 0}
                  decimals={1}
                />
              </div>

              <div className="ts-lite-grid">
                <div className="ts-lite-card">
                  <span className="ts-lite-label">睡眠</span>
                  <div className="ts-lite-vals">
                    <span className="ts-today-val">
                      今日 <strong className="tnum">{formatSleepSeconds(todayStatus?.sleepTodaySeconds ?? null)}</strong>
                    </span>
                    <span className="ts-7d-val">
                      <span className="ts-diamond-glyph" aria-hidden="true">◆</span>{' '}
                      <strong className="tnum">{formatSleepHours(todayStatus?.sleep7dHours ?? null)}</strong> <em>7日</em>
                    </span>
                  </div>
                </div>
                <div className="ts-lite-card">
                  <span className="ts-lite-label">体重 (kg)</span>
                  <div className="ts-lite-vals">
                    <strong className="ts-weight-val tnum">
                      {displayWeightKg != null ? displayWeightKg.toFixed(1) : '—'}
                    </strong>
                  </div>
                </div>
              </div>

              <div className={`ts-advice-card ${toneClass(todayStatus?.advice.tone ?? 'neutral')}`}>
                <span className="ts-advice-bar" aria-hidden="true" />
                <div className="ts-advice-head">
                  <strong className="ts-advice-title">{todayStatus?.advice.title ?? '开始追踪训练与恢复'}</strong>
                  <span className="ts-advice-pill">{todayStatus?.advice.badge ?? '待记录'}</span>
                </div>
                <p className="ts-advice-body">
                  {todayStatus?.advice.body ?? '完成骑行上传或在日历记录恢复数据后，即可查看每日状态与 60 日个人区间对照。'}
                </p>
              </div>
            </div>
          ) : (
            <div className="cs-dev-panel" data-testid="device-manager-popover">
              {pendingLaunch && (
                <div
                  className={`cs-dev-pending ${readyToContinue ? 'is-ready' : simBlocked ? 'is-sim-warn' : ''}`}
                  data-testid="device-pending-strip"
                >
                  <div>
                    <div className="cs-dev-pending__eyebrow">
                      待发车 · {pendingLaunch.kind === 'workout' ? '结构化课程' : '赛段挑战'}
                    </div>
                    <div className="cs-dev-pending__title">{pendingLaunch.title}</div>
                    <div className="cs-dev-pending__sub">{pendingLaunch.sceneLabel}</div>
                  </div>
                  <span
                    className="wb-dev-tag"
                    style={
                      readyToContinue
                        ? { background: 'var(--cs-ok-soft)', color: 'var(--cs-ok)' }
                        : simBlocked
                          ? { background: 'var(--cs-red-soft)', color: 'var(--cs-red)' }
                          : { background: 'var(--cs-warn-soft)', color: 'var(--cs-warn)' }
                    }
                  >
                    {!trainerConnected ? '差骑行台' : simBlocked ? '不支持 SIM' : '已就绪'}
                  </span>
                </div>
              )}

              {!runtime.ready && (
                <div
                  className={`cs-dev-runtime-banner ${runtimeStarting ? 'is-starting' : 'is-failed'}`}
                  role={runtimeStarting ? 'status' : 'alert'}
                  data-testid="device-runtime-status-banner"
                >
                  <div className="cs-dev-runtime-banner__main">
                    <IconAlertTriangle size={15} className="cs-dev-runtime-banner__icon" />
                    <div className="cs-dev-runtime-banner__copy">
                      <div className="cs-dev-runtime-banner__title">
                        {runtimeStarting
                          ? '训练引擎正在启动，请稍候几秒…'
                          : '训练引擎启动失败，常见原因：安全软件拦截或缺少系统运行库'}
                      </div>
                      {runtimeFailed && runtimeErrorReason && (
                        <div className="cs-dev-runtime-banner__detail" data-testid="device-runtime-error-detail">
                          {runtimeErrorReason}
                        </div>
                      )}
                    </div>
                  </div>
                  {runtimeFailed && onOpenFeedback && (
                    <button
                      type="button"
                      className="wb-btn-sm wb-btn-sm--danger cs-dev-runtime-banner__btn"
                      onClick={() =>
                        onOpenFeedback({
                          category: 'ble_connection',
                          summary: '训练引擎启动失败，扫描按钮不可用',
                          ...(runtimeErrorReason ? { description: `错误摘要：${runtimeErrorReason}` } : {})
                        })
                      }
                      data-testid="device-runtime-feedback-btn"
                    >
                      反馈并导出诊断日志
                    </button>
                  )}
                </div>
              )}

              <div className="cs-dev-scan-bar">
                <button
                  type="button"
                  className="wb-btn-sm"
                  disabled={blocked || !runtime.ready || runtime.busy || scanning}
                  title={scanDisabledTitle}
                  onClick={onDiscover}
                  data-testid="device-popover-scan"
                >
                  <IconRadio size={13} />
                  <span>{scanning ? '正在扫描附近设备…' : '扫描附近设备'}</span>
                </button>
                {runtime.health?.adapter === 'rigsim' && !trainerConnected && (
                  <button
                    type="button"
                    className="wb-btn-sm wb-btn-sm--primary"
                    disabled={blocked || !runtime.ready || runtime.busy}
                    onClick={() => {
                      const desktop = typeof window !== 'undefined' ? window.cycleStopDesktop : undefined
                      void desktop?.rigsimAutoConnect?.(true)
                    }}
                    data-testid="device-popover-rigsim-autoconnect"
                  >
                    <IconPlay size={12} />
                    <span>一键连接虚拟设备</span>
                  </button>
                )}
                <span className="cs-dev-scan-hint">
                  {runtime.health?.adapter === 'rigsim'
                    ? '进程内 RigSim 虚拟 FTMS 骑行台 + 心率带（离线无硬件）'
                    : scanning
                      ? `请轻踩曲柄唤醒传感器 · 最长 ${runtime.health?.scan_window_seconds ?? 15} 秒`
                      : 'FTMS/FE-C 智能骑行台 · BLE 心率带'}
                </span>
              </div>

              {activeScanError && (
                <div className="cs-dev-scan-error" role="alert" data-testid="device-scan-error-banner">
                  <div className="cs-dev-scan-error__main">
                    <IconAlertTriangle size={14} className="cs-dev-scan-error__icon" />
                    <span>{activeScanError}</span>
                  </div>
                  {onOpenFeedback && (
                    <button
                      type="button"
                      className="wb-btn-sm"
                      onClick={() =>
                        onOpenFeedback({
                          category: 'ble_connection',
                          summary: '蓝牙扫描设备失败',
                          description: activeScanError
                        })
                      }
                      data-testid="device-scan-error-feedback-btn"
                    >
                      反馈诊断
                    </button>
                  )}
                </div>
              )}

              <div className="cs-dev-grid">
                {sections.map(section => {
                  const projection =
                    section.kind === 'trainer' ? runtime.snapshot?.devices.trainer : runtime.snapshot?.devices.heart_rate
                  const retainedBinding = runtime.bindings?.[section.kind] ?? null
                  const issue = runtime.deviceIssues[section.kind]
                  const connected = projection?.connection === 'connected' && Boolean(projection.id)
                  const disconnectRecovery = issue === 'disconnect_failed'
                  const hasCurrent =
                    (Boolean(projection?.id) && projection?.connection !== 'disconnected') || disconnectRecovery
                  const candidates = hasCurrent ? [] : orderedDevices(runtime.devices, section.kind, runtime.bindings)
                  const labelIssue = issueText(issue)

                  return (
                    <div className="wb-dev-card" key={section.kind} data-device-kind={section.kind}>
                      <div className="wb-dev-card__top">
                        <div className="wb-dev-card__id">
                          <span
                            className={`wb-dev-card__icon ${
                              connected ? 'wb-state--ok' : issue ? 'wb-state--err' : scanning ? 'wb-state--warn' : 'wb-state--off'
                            }`}
                          >
                            {section.kind === 'trainer' ? <IconBike size={17} /> : <IconHeartPulse size={17} />}
                          </span>
                          <div style={{ minWidth: 0 }}>
                            <div className="wb-dev-card__kind">
                              <span>{section.title}</span>
                              <span
                                className="wb-dev-tag"
                                style={
                                  connected
                                    ? { background: 'var(--cs-ok-soft)', color: 'var(--cs-ok)' }
                                    : issue
                                      ? { background: 'var(--cs-red-soft)', color: 'var(--cs-red)' }
                                      : { background: 'var(--cs-off-soft)', color: 'var(--cs-off)' }
                                }
                              >
                                {issue === 'disconnect_failed' ? '断开失败' : connected ? '已连接' : scanning ? '扫描中' : '未连接'}
                              </span>
                            </div>
                            <div className="wb-dev-card__name">
                              {hasCurrent
                                ? projection?.label ?? projection?.id ?? retainedBinding?.label ?? `${section.title}（断开未确认）`
                                : `${section.protocol}${retainedBinding?.label ? ` · 上次：${retainedBinding.label}` : ''}`}
                            </div>
                            {connected && section.kind === 'trainer' && (powerW || cadenceRpm) && (
                              <div style={{ fontSize: 11, color: 'var(--cs-ok)', fontWeight: 700, marginTop: 2 }}>
                                {[powerW, cadenceRpm].filter(Boolean).join(' · ')}
                              </div>
                            )}
                            {connected && section.kind === 'heart_rate' && hrBpm && (
                              <div style={{ fontSize: 11, color: 'var(--cs-red)', fontWeight: 700, marginTop: 2 }}>
                                {hrBpm}
                              </div>
                            )}
                          </div>
                        </div>

                        <div style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>
                          {hasCurrent ? (
                            confirmDisconnect === section.kind ? (
                              <>
                                <button
                                  type="button"
                                  className="wb-btn-sm wb-btn-sm--danger"
                                  disabled={operationBlocked}
                                  onClick={() => {
                                    setConfirmDisconnect(null)
                                    void runtime.disconnectDevice(section.kind).catch(() => undefined)
                                  }}
                                  data-testid={`device-confirm-disconnect-${section.kind}`}
                                >
                                  {issue === 'disconnect_failed' ? '确认重试' : '确认断开'}
                                </button>
                                <button
                                  type="button"
                                  className="wb-btn-sm"
                                  onClick={() => setConfirmDisconnect(null)}
                                >
                                  取消
                                </button>
                              </>
                            ) : (
                              <button
                                type="button"
                                className="wb-btn-sm"
                                disabled={operationBlocked}
                                onClick={() => setConfirmDisconnect(section.kind)}
                                data-testid={`device-disconnect-${section.kind}`}
                              >
                                {issue === 'disconnect_failed' ? '重试断开' : '断开'}
                              </button>
                            )
                          ) : (
                            <button
                              type="button"
                              className="wb-btn-sm wb-btn-sm--primary"
                              disabled={operationBlocked || !runtime.ready || scanning}
                              title={scanDisabledTitle}
                              onClick={onDiscover}
                              data-testid={`device-discover-${section.kind}`}
                            >
                              发现
                            </button>
                          )}
                        </div>
                      </div>

                      {section.kind === 'trainer' && connected && (
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 6,
                            fontSize: 11,
                            fontWeight: 700,
                            color: simSupported ? 'var(--cs-ok)' : 'var(--cs-warn)'
                          }}
                          data-testid="trainer-sim-capability"
                        >
                          {simSupported ? <IconCheckCircle size={13} /> : <IconAlertTriangle size={13} />}
                          <span>{simSupported ? '支持 ERG 控阻与 SIM 实时变坡' : '当前骑行台仅支持 ERG（不支持赛段 SIM）'}</span>
                        </div>
                      )}

                      {labelIssue && (
                        <div
                          role="status"
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            fontSize: 12,
                            color: 'var(--cs-red)',
                            background: 'var(--cs-red-soft)',
                            padding: '6px 8px',
                            borderRadius: 'var(--cs-rad-xs)'
                          }}
                        >
                          <span>{labelIssue}</span>
                          {issue === 'clear_failed' && (
                            <button
                              type="button"
                              className="wb-btn-sm"
                              disabled={operationBlocked}
                              onClick={() => void runtime.retryClearBinding(section.kind).catch(() => undefined)}
                            >
                              重试清理
                            </button>
                          )}
                          {issue === 'save_failed' && (
                            <button
                              type="button"
                              className="wb-btn-sm"
                              disabled={operationBlocked}
                              onClick={() => void runtime.retrySaveBinding(section.kind).catch(() => undefined)}
                            >
                              重试保存
                            </button>
                          )}
                        </div>
                      )}

                      {!hasCurrent && scanRequested && candidates.length > 0 && (
                        <div className="wb-dev-candidates">
                          {candidates.map(dev => {
                            const connecting =
                              projection?.operation?.status === 'connecting' && projection.operation.device_id === dev.id
                            return (
                              <div className="wb-dev-candidate-row" key={`${section.kind}:${dev.id}`}>
                                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                  {dev.label}
                                </span>
                                <button
                                  type="button"
                                  className="wb-btn-sm wb-btn-sm--primary"
                                  disabled={operationBlocked || connecting || issue === 'clear_failed'}
                                  onClick={() => void runtime.connectDevice(section.kind, dev.id).catch(() => undefined)}
                                >
                                  {connecting ? '连接中…' : '连接'}
                                </button>
                              </div>
                            )
                          })}
                        </div>
                      )}

                      {!hasCurrent && scanRequested && !scanning && candidates.length === 0 && issue !== 'clear_failed' && (
                        <div style={{ fontSize: 12, color: 'var(--cs-ink-3)' }}>
                          未发现附近{section.title}，请确认设备已唤醒。
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>

              <div className="cs-dev-foot">
                {pendingLaunch ? (
                  <>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <span>
                        {!trainerConnected
                          ? '请先连接智能骑行台，连接成功后即可立即发车'
                          : simBlocked
                            ? '挑战风景赛段需要骑行台支持 SIM 变坡'
                            : '骑行台已就绪，点击下方按钮立即发车'}
                      </span>
                      <button type="button" className="wb-btn-sm" onClick={onClearPendingLaunch}>
                        取消
                      </button>
                    </div>
                    <button
                      type="button"
                      className="wb-drawer__launch-btn"
                      disabled={!readyToContinue}
                      onClick={() => {
                        const continueLaunch = pendingLaunch.onContinue
                        onClose()
                        continueLaunch()
                      }}
                      data-testid="device-continue-launch"
                    >
                      <IconPlay size={14} />
                      <span>立即继续发车</span>
                    </button>
                  </>
                ) : (
                  <span className="cs-dev-foot__hint">
                    已绑定设备将在下次启动时自动回连 · 骑行中亦可随时重连硬件
                  </span>
                )}
              </div>
            </div>
          )}
        </div>

        <div className="cs-top-sheet__handle-wrap" onClick={onClose} title="收起顶部抽屉">
          <span className="cs-sheet-handle" />
        </div>
      </aside>
    </>
  )
}
