import type { EmbeddedWebStatus, EmbeddedWebTab } from '../../../../shared/contracts'
import { ASSISTANT_CLIENT_ENABLED } from '../../../../shared/featureFlags'
import { IconArrowRight, IconRefresh, IconWifiOff } from './WorkbenchIcons'

const TAB_COPY: Readonly<Record<EmbeddedWebTab, { title: string; subtitle: string }>> = {
  calendar: {
    title: '训练日历与体能趋势暂不可连接',
    subtitle: '云端排课日历与体能恢复趋势需要联网加载。你的本机已骑记录与 .FIT 文件均已安全保存在本机。'
  },
  activities: {
    title: '云端活动账本暂不可连接',
    subtitle: '当前处于离线状态或云端暂不可达。你可立即管理本机未上传的 .FIT 记录，待联网后手动同步。'
  },
  performance: {
    title: '功率曲线与生理基准暂不可连接',
    subtitle: '周期功率建模与生理分区分析需要联网获取云端数据。离线时仍可使用原生课程与赛段训练。'
  },
  training: {
    title: '训练分析与日历暂不可连接',
    subtitle: '云端训练日历与深度分析需要联网。你的本地已骑记录与 .FIT 文件均已安全保存在本机。'
  },
  assistant: {
    title: 'Assistant 云端教练暂不可连接',
    subtitle: '当前处于离线状态或云端暂不可达。你可以先使用原生首页与离线课程库继续训练。'
  },
  me: {
    title: '个人中心与云端同步暂不可连接',
    subtitle: '账户云端设置与第三方数据同步需要网络连接，本地设备与离线骑行不受影响。'
  }
}

export function EmbeddedOfflineFallback({
  tab,
  status,
  localRideCount,
  pendingUploadCount,
  onReload,
  onGoHome,
  onGoCourse,
  onOpenLocalHistory
}: {
  tab: EmbeddedWebTab
  status: EmbeddedWebStatus
  localRideCount: number
  pendingUploadCount: number
  onReload(): void
  onGoHome(): void
  onGoCourse(): void
  onOpenLocalHistory(): void
}) {
  if (!ASSISTANT_CLIENT_ENABLED && tab === 'assistant') {
    return null
  }
  const copy = TAB_COPY[tab] ?? TAB_COPY.calendar

  return (
    <section className="wb-offline-fallback" aria-label="云端页面离线兜底" data-testid="embedded-offline-fallback">
      <div className="wb-offline-card">
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <span className="wb-offline-icon">
            <IconWifiOff size={20} />
          </span>
          <div>
            <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--cs-warn)', letterSpacing: '0.08em' }}>
              离线状态
            </div>
            <h2 style={{ margin: '2px 0 0', fontSize: 19, fontWeight: 700, color: 'var(--cs-ink)' }}>{copy.title}</h2>
          </div>
        </div>

        <p style={{ margin: 0, fontSize: 13, lineHeight: 1.6, color: 'var(--cs-ink-2)' }}>{copy.subtitle}</p>
        {status.errorDescription && (
          <div style={{ fontSize: 12, color: 'var(--cs-ink-3)', fontFamily: 'var(--cs-font-mono)' }}>
            状态详情：{status.errorDescription}
          </div>
        )}

        <div className="wb-offline-stats">
          <div>
            <div style={{ fontSize: 11, color: 'var(--cs-ink-3)', fontWeight: 700 }}>本机已完赛记录</div>
            <div style={{ fontSize: 22, fontWeight: 700, color: 'var(--cs-ink)', marginTop: 2 }}>{localRideCount} 次</div>
          </div>
          <div>
            <div style={{ fontSize: 11, color: 'var(--cs-ink-3)', fontWeight: 700 }}>本地待上传 .FIT 队列</div>
            <div style={{ fontSize: 22, fontWeight: 700, color: pendingUploadCount > 0 ? 'var(--cs-warn)' : 'var(--cs-ok)', marginTop: 2 }}>
              {pendingUploadCount} 份
            </div>
          </div>
        </div>

        <div className="wb-offline-actions">
          <button type="button" className="wb-btn-red" onClick={onReload} data-testid="offline-reload-btn">
            <IconRefresh size={14} />
            <span>重新连接</span>
          </button>
          <button type="button" className="wb-btn-sm" style={{ padding: '9px 14px', fontSize: 13 }} onClick={onGoHome}>
            <span>返回今日</span>
          </button>
          <button type="button" className="wb-btn-sm" style={{ padding: '9px 14px', fontSize: 13 }} onClick={onGoCourse}>
            <span>浏览课程库</span>
            <IconArrowRight size={13} />
          </button>
          {(localRideCount > 0 || tab === 'activities') && (
            <button
              type="button"
              className="wb-btn-sm"
              style={{ padding: '9px 14px', fontSize: 13 }}
              onClick={onOpenLocalHistory}
              data-testid="offline-open-local-history"
            >
              <span>管理本地 FIT</span>
            </button>
          )}
        </div>
      </div>
    </section>
  )
}
