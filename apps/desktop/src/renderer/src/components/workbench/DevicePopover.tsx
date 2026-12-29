import { useEffect, useState } from 'react'
import { ASSISTANT_CLIENT_ENABLED } from '../../../../shared/featureFlags'
import type { ProductRuntime } from '../../App'
import type { DeviceBindings, DeviceIssue, DeviceKind, RuntimeDevice } from '../../api'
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
  IconMic,
  IconPlay,
  IconRadio,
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

export function DevicePopover({
  open,
  runtime,
  scanRequested,
  scanError,
  pendingLaunch,
  onDiscover,
  onOpenFeedback,
  onClose,
  onClearPendingLaunch
}: {
  open: boolean
  runtime: ProductRuntime
  scanRequested: boolean
  scanError?: string | null
  pendingLaunch: PendingLaunchRequest | null
  onDiscover(): void
  onOpenFeedback?(preset?: FeedbackModalPreset): void
  onClose(): void
  onClearPendingLaunch(): void
}) {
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

  const { assistant } = runtime
  const voiceDevices = [...assistant.devices]
  if (
    assistant.status.state === 'connected' &&
    assistant.status.id &&
    assistant.status.label &&
    !voiceDevices.some(d => d.id === assistant.status.id)
  ) {
    voiceDevices.push({ id: assistant.status.id, label: assistant.status.label })
  }
  const voiceActionBlocked = blocked || Boolean(assistant.operation) || assistant.status.state === 'connecting'

  return (
    <>
      <div
        className="wb-popover-backdrop"
        onClick={e => {
          e.stopPropagation()
          onClose()
        }}
        aria-hidden="true"
      />
      <section
        className="wb-device-popover"
        role="dialog"
        aria-modal="true"
        aria-label="训练设备管理"
        data-testid="device-manager-popover"
      >
        {pendingLaunch && (
          <div className="wb-device-popover__pending" data-testid="device-pending-strip">
            <div>
              <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--cs-red)' }}>
                待发车 · {pendingLaunch.kind === 'workout' ? '结构化课程' : '虚拟赛道挑战'}
              </div>
              <div style={{ fontSize: 14, fontWeight: 700, marginTop: 2 }}>{pendingLaunch.title}</div>
              <div style={{ fontSize: 12, color: 'var(--cs-anchor-muted)' }}>{pendingLaunch.sceneLabel}</div>
            </div>
            <span
              className="wb-dev-tag"
              style={
                readyToContinue
                  ? { background: 'var(--cs-ok-soft)', color: 'var(--cs-ok-bright)' }
                  : { background: 'var(--cs-warn-soft)', color: 'var(--cs-warn-bright)' }
              }
            >
              {!trainerConnected ? '差骑行台' : simBlocked ? '不支持 SIM' : '已就绪'}
            </span>
          </div>
        )}

        {!runtime.ready && (
          <div
            className={`cs-dev-runtime-banner ${runtimeStarting ? 'is-starting' : 'is-failed'}`}
            style={{ margin: '10px 14px 0' }}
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

        <div className="wb-device-popover__head">
          <div>
            <div className="wb-device-popover__title">训练设备</div>
            <div className="wb-device-popover__sub">
              {ASSISTANT_CLIENT_ENABLED ? 'FTMS/FE-C 骑行台 · BLE 心率 · 本地语音外设' : 'FTMS/FE-C 骑行台 · BLE 心率'}
            </div>
          </div>
          <div style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
            <button
              type="button"
              className="wb-btn-sm"
              disabled={blocked || !runtime.ready || runtime.busy || scanning}
              title={scanDisabledTitle}
              onClick={onDiscover}
              data-testid="device-popover-scan"
            >
              <IconRadio size={13} />
              <span>{scanning ? '扫描中…' : '扫描附近'}</span>
            </button>
            <button
              type="button"
              className="wb-icon-btn"
              onClick={onClose}
              aria-label="关闭设备管理"
              data-testid="device-popover-close"
            >
              <IconX size={15} />
            </button>
          </div>
        </div>

        {activeScanError && (
          <div
            className="cs-dev-scan-error"
            style={{ margin: '0 14px 8px' }}
            role="alert"
            data-testid="device-scan-error-banner"
          >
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

        <div className="wb-device-popover__list">
          {sections.map(section => {
            const projection =
              section.kind === 'trainer' ? runtime.snapshot?.devices.trainer : runtime.snapshot?.devices.heart_rate
            const retainedBinding = runtime.bindings?.[section.kind] ?? null
            const issue = runtime.deviceIssues[section.kind]
            const connected = projection?.connection === 'connected' && Boolean(projection.id)
            const disconnectRecovery = issue === 'disconnect_failed'
            const hasCurrent = (Boolean(projection?.id) && projection?.connection !== 'disconnected') || disconnectRecovery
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
                        <div style={{ fontSize: 11, color: 'var(--cs-red)', fontWeight: 700, marginTop: 2 }}>{hrBpm}</div>
                      )}
                    </div>
                  </div>

                  <div>
                    {hasCurrent ? (
                      <button
                        type="button"
                        className="wb-btn-sm"
                        disabled={operationBlocked}
                        onClick={() => {
                          if (confirmDisconnect !== section.kind) {
                            setConfirmDisconnect(section.kind)
                            return
                          }
                          setConfirmDisconnect(null)
                          void runtime.disconnectDevice(section.kind).catch(() => undefined)
                        }}
                      >
                        {confirmDisconnect === section.kind
                          ? issue === 'disconnect_failed'
                            ? '确认重试'
                            : '确认断开'
                          : issue === 'disconnect_failed'
                            ? '重试断开'
                            : '断开'}
                      </button>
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
                  <div style={{ fontSize: 12, color: 'var(--cs-ink-3)' }}>未发现附近{section.title}，请确认设备已唤醒。</div>
                )}
              </div>
            )
          })}

          {/* Voice / Assistant Audio Peripheral */}
          {ASSISTANT_CLIENT_ENABLED && (
            <div className="wb-dev-card" data-testid="device-voice-card">
              <div className="wb-dev-card__top">
                <div className="wb-dev-card__id">
                  <span
                    className={`wb-dev-card__icon ${
                      assistant.status.state === 'connected'
                        ? 'wb-state--ok'
                        : assistant.status.state === 'error'
                          ? 'wb-state--err'
                          : 'wb-state--off'
                    }`}
                  >
                    <IconMic size={16} />
                  </span>
                  <div>
                    <div className="wb-dev-card__kind">
                      <span>本地语音外设</span>
                      <span
                        className="wb-dev-tag"
                        style={
                          assistant.status.state === 'connected'
                            ? { background: 'var(--cs-ok-soft)', color: 'var(--cs-ok)' }
                            : { background: 'var(--cs-off-soft)', color: 'var(--cs-off)' }
                        }
                      >
                        {assistant.status.state === 'connected'
                          ? assistant.status.voiceActive
                            ? '已激活'
                            : '已连接'
                          : '未连接'}
                      </span>
                    </div>
                    <div className="wb-dev-card__name">
                      {assistant.status.state === 'connected'
                        ? assistant.status.label || '已连接外设'
                        : '骑行中按住空格键 Space 对话 Assistant'}
                    </div>
                  </div>
                </div>
              </div>

              {voiceDevices.length > 0 && (
                <div className="wb-dev-candidates">
                  {voiceDevices.map(dev => {
                    const isConnected = assistant.status.state === 'connected' && assistant.status.id === dev.id
                    return (
                      <div className="wb-dev-candidate-row" key={dev.id}>
                        <span>{dev.label}</span>
                        <button
                          type="button"
                          className={isConnected ? 'wb-btn-sm' : 'wb-btn-sm wb-btn-sm--primary'}
                          disabled={voiceActionBlocked || (assistant.status.state === 'connected' && !isConnected)}
                          onClick={() => void (isConnected ? assistant.disconnect() : assistant.connect(dev.id))}
                        >
                          {isConnected ? '断开' : '连接'}
                        </button>
                      </div>
                    )
                  })}
                </div>
              )}
              {assistant.error && (
                <div style={{ fontSize: 12, color: 'var(--cs-red)' }} role="status">
                  {assistant.error}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="wb-device-popover__foot">
          {pendingLaunch ? (
            <>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <span>
                  {!trainerConnected
                    ? '请先连接智能骑行台，连接成功后即可立即发车'
                    : simBlocked
                      ? '挑战虚拟赛道需要骑行台支持 SIM 变坡'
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
                <span>立即开始骑行</span>
              </button>
            </>
          ) : (
            <span>
              {scanning
                ? `正在扫描附近 BLE 设备 · 最长 ${runtime.health?.scan_window_seconds ?? 15} 秒`
                : '已绑定设备启动时自动回连 · 骑行中亦可随时重连硬件'}
            </span>
          )}
        </div>
      </section>
    </>
  )
}
