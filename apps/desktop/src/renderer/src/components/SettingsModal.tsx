import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type {
  DiagnosticsExportRequest,
  DiagnosticsExportResult,
  DiagnosticsRevealRequest,
  DiagnosticsRevealResult,
  GraphicsRuntimeSnapshot,
  HomeHeroArtPreference,
  UpdateCheckState,
  UpdateDownloadMode
} from '../../../shared/contracts'
import {
  formatPackAuthorSummary,
  getLocalizedPackName,
  inferSkinPackPolarity,
  packSelectionKeyEquals,
  type SkinPackEntry,
  type VerifiedPack
} from '../../../shared/openPacks'
import type { OpenPacksHostController } from '../openPacks/useOpenPacksHost'
import { PackSourceBadge } from './openPacks/PackAttributionBlock'
import { appBuildNumber, formatCycleStopVersion } from '../../../shared/buildIdentity'
import type { DesktopTheme, DesktopThemeMode } from '../styles/theme'
import { OpenPacksSettingsPanel } from './openPacks/OpenPacksSettingsPanel'
import { AboutCreditsContent } from './openPacks/AboutCreditsModal'
import { GraphicsRenderSettingsPanel } from './GraphicsRenderSettingsPanel'
import { formatArtifactBytes, type DesktopSigningState } from '../../../shared/desktopReleaseContract'
import type { ProductRuntime } from '../App'
import {
  exportDiagnosticsBundle,
  revealDiagnosticsFile,
  type DiagnosticEvent
} from '../api'
import type { ActivityTelemetryStore } from '../activity/telemetryStore'
import { isValidFtp } from '../../../shared/effectiveFtp'
import { localAccountId, type useAccountFacts } from './accountFacts'
import {
  RIDER_KIT_SHORT_LABELS,
  RIDER_KIT_SWATCHES,
  formatRiderAppearanceSummary,
  resolveRiderAppearancePreference
} from '../../../shared/riderAppearance'
import {
  IconBike,
  IconDownload,
  IconEdit,
  IconFolderOpen,
  IconMessageSquare,
  IconX
} from './workbench/WorkbenchIcons'
import { normalizeHomeHeroArt, type FeedbackModalPreset } from './workbench/workbenchTypes'

export function AccountProfileSettingsCard({
  account,
  online = true,
  activityActive = false,
  onOpenNicknameEdit
}: {
  account: ReturnType<typeof useAccountFacts>
  online?: boolean
  activityActive?: boolean
  onOpenNicknameEdit?: () => void
}) {
  const { identity } = account
  const isReady = identity.status === 'ready'
  const isOffline = identity.status === 'unavailable' || !online
  const displayName = isReady
    ? identity.user?.nickname || 'CycleStop 骑手'
    : identity.offlineAccountHint?.nickname || '未登录 · 本地模式'
  const initial = Array.from(displayName.trim())[0]?.toUpperCase() || 'C'
  const canEdit = Boolean(isReady && online && !activityActive && onOpenNicknameEdit)

  const statusPill =
    isReady && online
      ? { text: '已登录', cls: 'wb-settings-pill wb-settings-pill--ok' }
      : isOffline
        ? { text: '离线模式', cls: 'wb-settings-pill wb-settings-pill--warn' }
        : { text: '未登录', cls: 'wb-settings-pill' }

  const hintText =
    isReady && online
      ? '昵称将同步展示于桌面端、CycleStop 主站与小队集结室名牌。'
      : isOffline
        ? '当前处于离线模式，恢复网络连接后即可修改昵称。'
        : '登录 CycleStop 账号后即可设置并同步个人昵称。'

  return (
    <section className="wb-settings-card" data-testid="settings-account-card">
      <div className="wb-settings-card__head">
        <h3>账号与个人资料</h3>
        <span className={statusPill.cls} data-testid="settings-account-status-pill">
          {statusPill.text}
        </span>
      </div>
      <div className="wb-settings-account-row">
        <div className="wb-settings-account-info">
          <span
            className={isOffline ? 'wb-settings-avatar wb-settings-avatar--offline' : 'wb-settings-avatar'}
            aria-hidden="true"
          >
            {isReady ? initial : isOffline ? '离' : '登'}
          </span>
          <div className="wb-settings-account-text">
            <strong data-testid="settings-account-nickname">{displayName}</strong>
            <p className="wb-settings-hint">{hintText}</p>
          </div>
        </div>
        <button
          type="button"
          className="wb-btn-sm"
          disabled={!canEdit}
          onClick={() => onOpenNicknameEdit?.()}
          title={!isReady ? '请先登录账号' : !online ? '离线暂不可用' : '修改昵称'}
          data-testid="settings-edit-nickname"
        >
          <IconEdit size={13} />
          <span>修改昵称</span>
        </button>
      </div>
    </section>
  )
}

const HOME_HERO_ART_OPTIONS: ReadonlyArray<{ id: HomeHeroArtPreference; label: string }> = [
  { id: 'studio-v2', label: '建筑日光画室' },
  { id: 'dawn-road', label: '云海盘山拂晓' },
  { id: 'studio-classic', label: '经典骑手画室' }
]

const THEME_MODE_OPTIONS: ReadonlyArray<{ id: DesktopThemeMode; label: string }> = [
  { id: 'system', label: '跟随系统' },
  { id: 'light', label: '亮色' },
  { id: 'dark', label: '暗色' }
]

export function AppearanceAndVisualPreferencesCard({
  account,
  activityActive = false,
  openPacks,
  theme = 'light',
  themeMode = theme,
  onSelectThemeMode,
  onToggleTheme
}: {
  account: ReturnType<typeof useAccountFacts>
  activityActive?: boolean
  openPacks?: OpenPacksHostController
  theme?: DesktopTheme
  themeMode?: DesktopThemeMode
  onSelectThemeMode?: (mode: DesktopThemeMode) => void
  onToggleTheme?: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const currentHero = normalizeHomeHeroArt(account.preferences.homeHeroArt)
  const availableSkins = openPacks?.loaded.themes.list() ?? []
  const activeSkin = openPacks?.selections.skin ?? null
  const boundLightSkin = openPacks?.selections.lightSkin ?? null
  const boundDarkSkin = openPacks?.selections.darkSkin ?? null

  const { lightSlotSkins, darkSlotSkins } = useMemo(() => {
    const light: VerifiedPack<'skin'>[] = []
    const dark: VerifiedPack<'skin'>[] = []
    for (const pack of availableSkins) {
      const pol = inferSkinPackPolarity(pack)
      if (pol === 'light') {
        light.push(pack)
      } else if (pol === 'dark') {
        dark.push(pack)
      } else {
        light.push(pack)
        dark.push(pack)
      }
    }
    return {
      lightSlotSkins: light.length > 0 ? light : availableSkins,
      darkSlotSkins: dark.length > 0 ? dark : availableSkins
    }
  }, [availableSkins])

  const saveHero = async (next: HomeHeroArtPreference) => {
    if (busy || next === currentHero) return
    setBusy(true)
    setNotice(null)
    try {
      await account.updatePreferences({ homeHeroArt: next })
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem('cyclestop.homeHeroArt', next)
        }
      } catch {
        // Ignore storage restrictions
      }
      setNotice('已切换今日画室氛围背景。')
    } catch {
      setNotice('偏好保存失败，请稍后重试。')
    } finally {
      setBusy(false)
    }
  }

  const handleModeChange = (nextMode: DesktopThemeMode) => {
    setNotice(null)
    if (onSelectThemeMode) {
      onSelectThemeMode(nextMode)
      return
    }
    if (onToggleTheme && nextMode !== theme) {
      onToggleTheme()
    }
  }

  const selectSkinPackForSlot = async (slot: 'light' | 'dark', pack: VerifiedPack<'skin'>) => {
    if (!openPacks || busy || activityActive) return
    setBusy(true)
    setNotice(null)
    const shouldSwitchTheme = themeMode !== 'system' && theme !== slot
    try {
      const res = await openPacks.selectSkinForSlot(slot, pack.key, {
        switchThemeToSlot: shouldSwitchTheme
      })
      if (res.ok) {
        const displayName = getLocalizedPackName(pack.manifest.name, pack.manifest.id)
        const slotLabel = slot === 'dark' ? '暗色模式' : '亮色模式'
        if (theme === slot || shouldSwitchTheme) {
          setNotice(`已绑定并应用${slotLabel}皮肤：${displayName}`)
        } else {
          setNotice(
            `已绑定${slotLabel}皮肤：${displayName}（当前跟随系统处于${theme === 'dark' ? '暗色' : '亮色'}，切至${slotLabel}时自动生效）`
          )
        }
      } else if (res.reason) {
        setNotice(res.reason)
      }
    } finally {
      setBusy(false)
    }
  }

  const renderSkinCardGrid = (
    slot: 'light' | 'dark',
    packs: readonly VerifiedPack<'skin'>[],
    boundPack: VerifiedPack<'skin'> | null
  ) => {
    const isSlotActive = theme === slot
    return (
      <div className="cs-skin-slot-section" data-testid={`settings-skin-slot-${slot}`}>
        <div className="cs-skin-slot-header">
          <span className="wb-settings-pref-label">
            {slot === 'light' ? '亮色模式绑定皮肤' : '暗色模式绑定皮肤'}
            <small className={isSlotActive ? 'cs-skin-slot-badge is-active' : 'cs-skin-slot-badge'}>
              {isSlotActive ? '当前生效槽位' : '备用槽位'}
            </small>
          </span>
          {!isSlotActive && onSelectThemeMode && (
            <button
              type="button"
              className="wb-btn-sm"
              onClick={() => handleModeChange(slot)}
              data-testid={`settings-switch-to-${slot}`}
            >
              切至{slot === 'dark' ? '暗色' : '亮色'}预览
            </button>
          )}
        </div>
        <div
          className="cs-pack-card-grid"
          role="radiogroup"
          aria-label={slot === 'light' ? '亮色模式外观皮肤' : '暗色模式外观皮肤'}
        >
          {packs.map(pack => {
            const isBound = Boolean(boundPack) && packSelectionKeyEquals(boundPack!.key, pack.key)
            const isCurrentlyActive = isSlotActive && Boolean(activeSkin) && packSelectionKeyEquals(activeSkin!.key, pack.key)
            const entry = pack.entry as SkinPackEntry
            const palette = slot === 'dark' ? entry.modes.dark : entry.modes.light
            const swatches = [
              palette['window.background'],
              palette['surface.primary'],
              palette['text.primary'],
              palette['control.fill'] ?? palette['accent.primary']
            ].filter((c): c is string => Boolean(c))
            const name = getLocalizedPackName(pack.manifest.name, pack.manifest.id)
            return (
              <button
                key={`${slot}:${pack.source}:${pack.manifest.id}:${pack.manifest.version}`}
                type="button"
                role="radio"
                aria-checked={isBound}
                disabled={busy || activityActive}
                className={isBound ? 'cs-pack-select-card is-selected' : 'cs-pack-select-card'}
                onClick={() => void selectSkinPackForSlot(slot, pack)}
                data-testid={`appearance-skin-${pack.manifest.id}`}
                data-skin-slot={slot}
              >
                <div className="cs-pack-select-card__top">
                  <strong>{name}</strong>
                  <PackSourceBadge source={pack.source} hostTrustedOfficial={pack.hostTrustedOfficial} />
                </div>
                <div className="cs-pack-select-card__author">
                  <span>作者：{formatPackAuthorSummary(pack.manifest)}</span>
                  <small>{pack.manifest.license}</small>
                </div>
                <div className="cs-pack-spec-row">
                  <span className="cs-pack-swatches" aria-hidden="true">
                    {swatches.map((hex, i) => (
                      <i key={i} style={{ background: hex }} />
                    ))}
                  </span>
                  <span>
                    {isCurrentlyActive ? '✓ 当前生效' : isBound ? '✓ 已绑定槽位' : '点击选用'}
                  </span>
                </div>
              </button>
            )
          })}
        </div>
      </div>
    )
  }

  return (
    <section className="wb-settings-card" data-testid="settings-appearance-card">
      <div className="wb-settings-card__head">
        <h3>外观模式与全应用皮肤</h3>
        <span className="wb-settings-scope">
          当前生效：{theme === 'dark' ? '暗色' : '亮色'} · 窗口与弹窗同步换肤
        </span>
      </div>

      <div className="wb-settings-pref-row" style={{ marginBottom: 12 }}>
        <span className="wb-settings-pref-label">
          外观模式（亮 / 暗分别绑定一套皮肤，自动或手动切换）
        </span>
        <div className="wb-settings-seg" role="radiogroup" aria-label="外观模式" data-testid="settings-theme-mode-group">
          {THEME_MODE_OPTIONS.map(opt => (
            <button
              key={opt.id}
              type="button"
              role="radio"
              aria-checked={themeMode === opt.id}
              className={themeMode === opt.id ? 'wb-settings-seg__btn is-active' : 'wb-settings-seg__btn'}
              onClick={() => handleModeChange(opt.id)}
              data-testid={`settings-theme-mode-${opt.id}`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {availableSkins.length > 0 && openPacks ? (
        <div className="wb-settings-skin-picker" data-testid="settings-skin-picker">
          {renderSkinCardGrid('light', lightSlotSkins, boundLightSkin)}
          {renderSkinCardGrid('dark', darkSlotSkins, boundDarkSkin)}
        </div>
      ) : (
        <div className="wb-settings-pref-row">
          <span className="wb-settings-pref-label">今日画室氛围背景</span>
          <div className="wb-settings-seg" role="radiogroup" aria-label="今日画室氛围背景">
            {HOME_HERO_ART_OPTIONS.map(opt => (
              <button
                key={opt.id}
                type="button"
                role="radio"
                aria-checked={currentHero === opt.id}
                disabled={busy}
                className={currentHero === opt.id ? 'wb-settings-seg__btn is-active' : 'wb-settings-seg__btn'}
                onClick={() => void saveHero(opt.id)}
                data-testid={`settings-hero-${opt.id}`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {notice && <p className="wb-settings-notice" role="status">{notice}</p>}
    </section>
  )
}

function LocalPreferences({ account }: { account: ReturnType<typeof useAccountFacts> }) {
  const [edit, setEdit] = useState<string | null>(null)
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const input = edit ?? String(account.preferences.manualFtpWatts ?? '')
  const watts = input === '' ? null : Number(input)
  const invalid = watts !== null && !isValidFtp(watts)
  const save = async () => {
    if (busy || invalid) return
    setBusy(true)
    try {
      await account.updatePreferences({ manualFtpWatts: watts })
      setEdit(null)
      setNotice(watts === null ? '已清除本地 FTP 设置。' : '已保存本地 FTP。')
    } catch { setNotice('设置未保存，请确认当前账号后重试。') }
    finally { setBusy(false) }
  }
  return (
    <section className="wb-settings-card">
      <div className="wb-settings-card__head">
        <h3>本地训练偏好</h3>
        <span className="wb-settings-scope">保存范围 · {localAccountId(account.identity) ? '当前账号' : '访客'}</span>
      </div>
      <form className="wb-settings-ftp-form" onSubmit={event => { event.preventDefault(); void save() }}>
        <label className="wb-settings-field">
          <span>手动 FTP（W）</span>
          <input
            className={invalid ? 'wb-settings-input wb-settings-input--invalid' : 'wb-settings-input'}
            type="number"
            min="100"
            max="500"
            step="1"
            placeholder="例如 240"
            value={input}
            onChange={event => setEdit(event.target.value)}
          />
        </label>
        <div className="wb-settings-form-actions">
          <button type="button" className="wb-btn-sm" disabled={busy} onClick={() => setEdit('')}>清空</button>
          <button type="submit" className="wb-btn-red wb-btn-xs" disabled={busy || invalid || edit === null}>保存</button>
        </div>
      </form>
      <p className="wb-settings-hint">填写 100–500 W 的整数，或留空后保存。设置仅保存在本机。</p>
      {notice && <p className="wb-settings-notice" role="status">{notice}</p>}
    </section>
  )
}

function channelLabel(channel: UpdateCheckState['channel']): string {
  if (channel === 'preview') return 'preview 内部预览'
  if (channel === 'stable') return 'stable 正式通道'
  return 'beta 公测通道'
}

function signingStateMeta(signingState: DesktopSigningState): { label: string; tone: 'warn' | 'ok' } {
  if (signingState === 'signed_notarized') return { label: '已获 Apple 签名公证', tone: 'ok' }
  if (signingState === 'signed_authenticode') return { label: '已获代码签名认证', tone: 'ok' }
  return { label: '预览测试版 · 待代码签名', tone: 'warn' }
}

function formatCheckedAt(iso: string | null): string {
  if (!iso) return '尚未检查'
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? '尚未检查' : date.toLocaleString('zh-CN')
}

export function AppVersionAndUpdatesCard({
  updateState,
  focusOnMount = false,
  onCheckNow,
  onDismissVersion,
  onOpenDownload
}: {
  updateState: UpdateCheckState | null
  focusOnMount?: boolean
  onCheckNow?: () => Promise<void> | void
  onDismissVersion?: (version: string) => Promise<void> | void
  onOpenDownload?: (mode: UpdateDownloadMode) => Promise<void> | void
}) {
  const cardRef = useRef<HTMLElement>(null)
  const [actionBusy, setActionBusy] = useState(false)
  const [actionNotice, setActionNotice] = useState<string | null>(null)

  useEffect(() => {
    if (focusOnMount) {
      cardRef.current?.scrollIntoView?.({ block: 'nearest' })
    }
  }, [focusOnMount])

  const state: UpdateCheckState = updateState ?? {
    currentVersion: '0.9.0',
    platformTarget: '—',
    channel: 'beta',
    status: 'idle',
    lastCheckedAt: null,
    dismissedVersion: null,
    available: null
  }
  const checking = state.status === 'checking' || actionBusy
  const available = state.status === 'update_available' ? state.available : null
  const isDismissed = Boolean(available && state.dismissedVersion === available.version)
  const signingMeta = available ? signingStateMeta(available.signingState) : null

  const statusPill =
    state.status === 'checking'
      ? { text: '检查中…', cls: 'wb-settings-pill' }
      : state.status === 'update_available' && available
        ? { text: `新版本 v${available.version}`, cls: 'wb-settings-pill wb-settings-pill--accent' }
        : state.status === 'up_to_date'
          ? { text: '已是最新', cls: 'wb-settings-pill wb-settings-pill--ok' }
          : state.status === 'error'
            ? { text: '暂未连上', cls: 'wb-settings-pill' }
            : { text: '待检查', cls: 'wb-settings-pill' }

  const handleCheck = async () => {
    if (!onCheckNow || checking) return
    setActionNotice(null)
    setActionBusy(true)
    try {
      await onCheckNow()
    } finally {
      setActionBusy(false)
    }
  }

  const handleDownload = async (mode: UpdateDownloadMode) => {
    if (!onOpenDownload) return
    setActionNotice(null)
    try {
      await onOpenDownload(mode)
    } catch {
      setActionNotice('未能打开下载链接，请稍后重试。')
    }
  }

  const handleDismiss = async () => {
    if (!onDismissVersion || !available || isDismissed) return
    setActionNotice(null)
    try {
      await onDismissVersion(available.version)
      setActionNotice(`已暂不提醒 v${available.version}，你仍可随时在此页下载。`)
    } catch {
      setActionNotice('操作未保存，请稍后重试。')
    }
  }

  return (
    <section
      ref={cardRef}
      className="wb-settings-card"
      data-testid="settings-updates-card"
    >
      <div className="wb-settings-card__head">
        <h3>应用版本与更新</h3>
        <span className={statusPill.cls} data-testid="settings-update-status-pill">
          {statusPill.text}
        </span>
      </div>

      <div className="wb-settings-update-summary">
        <div className="wb-settings-update-current">
          <strong className="tnum" data-testid="settings-current-version">
            {formatCycleStopVersion(state.currentVersion, appBuildNumber, { format: 'compact' })}
          </strong>
          <span>{state.platformTarget} · {channelLabel(state.channel)}</span>
          <small>上次检查：{formatCheckedAt(state.lastCheckedAt)}</small>
        </div>
        <button
          type="button"
          className="wb-btn-sm"
          disabled={checking || !onCheckNow}
          onClick={() => void handleCheck()}
          data-testid="settings-check-update-btn"
        >
          {state.status === 'checking' ? '检查中…' : '检查更新'}
        </button>
      </div>

      {available && (
        <div className="wb-settings-update-box" data-testid="settings-update-available-box">
          <div className="wb-settings-update-meta">
            <strong>v{available.version}</strong>
            <span>{formatArtifactBytes(available.sizeBytes)}</span>
            {signingMeta && (
              <span
                className={
                  signingMeta.tone === 'ok'
                    ? 'wb-settings-pill wb-settings-pill--ok'
                    : 'wb-settings-pill wb-settings-pill--warn'
                }
                data-testid="settings-update-signing-pill"
              >
                {signingMeta.label}
              </span>
            )}
            {available.recommended && (
              <span className="wb-settings-pill wb-settings-pill--accent">建议升级</span>
            )}
          </div>

          {available.releaseNotes.length > 0 && (
            <ul className="wb-settings-update-notes">
              {available.releaseNotes.map((line, index) => (
                <li key={index}>{line}</li>
              ))}
            </ul>
          )}

          <div className="wb-settings-update-actions">
            <button
              type="button"
              className="wb-btn-red wb-btn-xs"
              onClick={() => void handleDownload('page')}
              data-testid="settings-update-open-page"
            >
              前往官网下载（推荐）
            </button>
            <button
              type="button"
              className="wb-btn-sm"
              onClick={() => void handleDownload('direct')}
              data-testid="settings-update-open-direct"
            >
              浏览器直接下载
            </button>
            <button
              type="button"
              className="wb-btn-sm"
              disabled={isDismissed || !onDismissVersion}
              onClick={() => void handleDismiss()}
              data-testid="settings-update-dismiss"
            >
              {isDismissed ? '已暂不提醒此版本' : '暂不提醒此版本'}
            </button>
          </div>
        </div>
      )}

      {state.status === 'error' && (
        <p className="wb-settings-hint" role="status" data-testid="settings-update-error">
          暂无法连接更新服务，请稍后重试。
        </p>
      )}
      {actionNotice && (
        <p className="wb-settings-hint" role="status">{actionNotice}</p>
      )}
    </section>
  )
}

export function DiagnosticsDashboard({
  runtime,
  telemetryStore,
  onOpenFeedback,
  onExportBundle = exportDiagnosticsBundle,
  onRevealFile = revealDiagnosticsFile
}: {
  runtime: ProductRuntime
  telemetryStore: ActivityTelemetryStore
  onOpenFeedback?: (preset?: FeedbackModalPreset) => void
  onExportBundle?: (request?: DiagnosticsExportRequest) => Promise<DiagnosticsExportResult>
  onRevealFile?: (request: DiagnosticsRevealRequest) => Promise<DiagnosticsRevealResult>
}) {
  const snapshot = useSyncExternalStore(telemetryStore.subscribeThrottled, telemetryStore.readLatest, telemetryStore.readLatest)?.snapshot
  const sessionId = snapshot?.diagnostics?.session_id
  const [report, setReport] = useState<{ sessionId: string; events: DiagnosticEvent[] }>()
  const [diagBusy, setDiagBusy] = useState(false)
  const [diagNotice, setDiagNotice] = useState<{ kind: 'ok' | 'err'; message: string; filePath?: string } | null>(null)
  const anomalyCount = snapshot?.diagnostics?.anomaly_count
  useEffect(() => {
    if (!sessionId || runtime.status.state !== 'ready') return
    let live = true
    void window.cycleStopDesktop.runtimeDiagnostics(sessionId).then(value => {
      if (live) setReport({ sessionId, events: value.events })
    }).catch(() => {})
    return () => { live = false }
  }, [sessionId, anomalyCount, runtime.status.state])
  const events = new Map((report?.sessionId === sessionId ? report?.events ?? [] : [])
    .concat(runtime.desktopEnd?.diagnostics.events ?? []).map(event => [event.event_id, event]))

  const handleExport = async () => {
    if (diagBusy) return
    setDiagBusy(true)
    setDiagNotice(null)
    try {
      const result = await onExportBundle({})
      if (result.ok) {
        setDiagNotice({
          kind: 'ok',
          message: `已导出本地诊断包：${result.fileName}`,
          filePath: result.filePath
        })
      } else if (!result.canceled) {
        setDiagNotice({ kind: 'err', message: result.message })
      }
    } catch {
      setDiagNotice({ kind: 'err', message: '导出失败，请检查目标目录权限或磁盘空间后重试。' })
    } finally {
      setDiagBusy(false)
    }
  }

  const handleOpenLogsDir = async () => {
    if (diagBusy) return
    setDiagNotice(null)
    try {
      const result = await onRevealFile({ target: 'logs_dir' })
      if (!result.ok) {
        setDiagNotice({ kind: 'err', message: result.message })
      }
    } catch {
      setDiagNotice({ kind: 'err', message: '未能打开日志目录，请稍后重试。' })
    }
  }

  const handleRevealExported = async (filePath: string) => {
    try {
      const result = await onRevealFile({ target: 'exported_file', filePath })
      if (!result.ok) {
        setDiagNotice({ kind: 'err', message: result.message })
      }
    } catch {
      setDiagNotice({ kind: 'err', message: '未能打开导出文件所在文件夹。' })
    }
  }

  return (
    <section className="wb-settings-card" data-testid="settings-diagnostics-card">
      <div className="wb-settings-card__head">
        <h3>运行状态与诊断</h3>
        <span className={runtime.status.state === 'ready' ? 'wb-settings-pill wb-settings-pill--ok' : 'wb-settings-pill'}>
          {runtime.status.state}
        </span>
      </div>
      <div className="wb-settings-diag-actions" data-testid="settings-diag-actions">
        {onOpenFeedback && (
          <button
            type="button"
            className="wb-btn-red wb-btn-xs"
            disabled={diagBusy}
            onClick={() => onOpenFeedback()}
            data-testid="settings-diag-submit-feedback"
          >
            <IconMessageSquare size={13} />
            <span>提交问题反馈</span>
          </button>
        )}
        <button
          type="button"
          className="wb-btn-sm"
          disabled={diagBusy}
          onClick={() => void handleExport()}
          data-testid="settings-diag-export-bundle"
        >
          <IconDownload size={13} />
          <span>{diagBusy ? '正在导出…' : '导出诊断日志'}</span>
        </button>
        <button
          type="button"
          className="wb-btn-sm"
          disabled={diagBusy}
          onClick={() => void handleOpenLogsDir()}
          data-testid="settings-diag-open-logs"
        >
          <IconFolderOpen size={13} />
          <span>打开日志目录</span>
        </button>
      </div>
      {diagNotice && (
        <div
          className={
            diagNotice.kind === 'ok'
              ? 'wb-settings-diag-notice wb-settings-diag-notice--ok'
              : 'wb-settings-diag-notice wb-settings-diag-notice--err'
          }
          role="status"
          data-testid="settings-diag-notice"
        >
          <span>{diagNotice.message}</span>
          {diagNotice.kind === 'ok' && diagNotice.filePath && (
            <button
              type="button"
              className="wb-btn-sm"
              onClick={() => void handleRevealExported(diagNotice.filePath!)}
              data-testid="settings-diag-reveal-exported"
            >
              <IconFolderOpen size={13} />
              <span>打开所在文件夹</span>
            </button>
          )}
        </div>
      )}
      <dl className="wb-settings-diag">
        <div><dt>Session Runtime</dt><dd>{runtime.status.state} · {runtime.status.detail ?? 'Electron UtilityProcess + Rust N-API'}</dd></div>
        <div><dt>适配器</dt><dd>{runtime.health?.adapter ?? '—'}</dd></div>
        <div><dt>运行版本</dt><dd>{runtime.health?.runtime_version ?? '—'} · API {runtime.health?.api_schema_version ?? '—'}</dd></div>
        <div><dt>骑行台 / 心率</dt><dd>{snapshot?.devices.trainer_connection ?? '—'} / {snapshot?.devices.hr_connection ?? '—'}</dd></div>
        <div><dt>训练会话</dt><dd>{sessionId ?? '—'} · {snapshot?.activity?.state ?? '未创建'}</dd></div>
        <div><dt>控制意图 / 已应用</dt><dd>{snapshot?.activity?.resolved_intent_mode ?? '—'} / {snapshot?.devices.applied_control.mode ?? '—'} · {snapshot?.devices.applied_control.status ?? '—'}</dd></div>
        {runtime.desktopEnd && <div><dt>后备结束</dt><dd>{runtime.desktopEnd.status === 'safe' ? '安全释放已确认' : '安全释放未确认'}</dd></div>}
      </dl>
      {runtime.error && <p className="wb-settings-notice wb-settings-notice--err" role="status">{runtime.error}</p>}
      <div className="wb-settings-events">
        <h4>诊断事件</h4>
        {events.size ? (
          <ul>
            {[...events.values()].map(event => (
              <li key={event.event_id}>
                <time>{new Date(event.occurred_at * 1000).toLocaleTimeString('zh-CN')}</time>
                <span className="wb-settings-event-code">{event.code}</span>
                <span>{event.message}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="wb-settings-hint">暂无可显示的诊断事件。</p>
        )}
      </div>
    </section>
  )
}

export function SceneDebugPreferences({ account, active, onWalkthrough }: {
  account: ReturnType<typeof useAccountFacts>
  active: boolean
  onWalkthrough(): void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const enabled = account.preferences.sceneDebugEnabled === true
  return (
    <section className="wb-settings-card" data-testid="settings-scene-debug-card">
      <div className="wb-settings-card__head">
        <h3>场景与开发者调试</h3>
      </div>
      <label className="wb-settings-check">
        <input
          type="checkbox"
          checked={enabled}
          disabled={busy}
          data-testid="settings-scene-debug-toggle"
          onChange={async event => {
            const checked = event.currentTarget.checked
            setBusy(true)
            setError(false)
            try { await account.updatePreferences({ sceneDebugEnabled: checked }) }
            catch { setError(true) }
            finally { setBusy(false) }
          }}
        />
        <span>启用 3D 场景漫游调试入口（免设备走查，不控阻/不记录）</span>
      </label>
      {error && <p className="wb-settings-notice wb-settings-notice--err" role="alert">场景调试偏好未能保存，请重试。</p>}
      {enabled && (
        <div className="wb-settings-form-actions">
          <button type="button" className="wb-btn-sm" data-testid="settings-scene-debug-launch" onClick={onWalkthrough} disabled={active}>漫游沿湖公路（alpine-lakeside）</button>
        </div>
      )}
    </section>
  )
}

export type SettingsModalTab = 'general' | 'packs' | 'graphics' | 'updates' | 'diagnostics' | 'about'

function DisplayIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="2" y="2.5" width="12" height="8.5" rx="1.6" stroke="currentColor" strokeWidth="1.5" />
      <path d="M5.5 13.5H10.5M8 11V13.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  )
}

const SETTINGS_TABS: ReadonlyArray<{ id: SettingsModalTab; label: string }> = [
  { id: 'general', label: '常规与账号' },
  { id: 'packs', label: '开放资源包' },
  { id: 'graphics', label: '画面与渲染' },
  { id: 'updates', label: '版本与更新' },
  { id: 'diagnostics', label: '诊断与调试' },
  { id: 'about', label: '关于与致谢' }
]

export function SettingsModal({
  account,
  online = true,
  runtime,
  telemetryStore,
  openPacks,
  theme = 'light',
  themeMode = theme,
  onSelectThemeMode,
  onToggleTheme,
  onClose,
  activityActive,
  escapeDisabled = false,
  onSceneDebug,
  onOpenRiderGarage,
  onOpenNicknameEdit,
  onOpenFeedback,
  updateState = null,
  focusUpdates = false,
  initialTab,
  liveGraphicsRuntime = null,
  onCheckUpdate,
  onDismissUpdate,
  onOpenUpdateDownload
}: {
  account: ReturnType<typeof useAccountFacts>
  online?: boolean
  runtime: ProductRuntime
  telemetryStore: ActivityTelemetryStore
  openPacks?: OpenPacksHostController
  theme?: DesktopTheme
  themeMode?: DesktopThemeMode
  onSelectThemeMode?: (mode: DesktopThemeMode) => void
  onToggleTheme?: () => void
  activityActive: boolean
  escapeDisabled?: boolean
  onSceneDebug(): void
  onOpenRiderGarage?: () => void
  onOpenNicknameEdit?: () => void
  onOpenFeedback?: (preset?: FeedbackModalPreset) => void
  onClose(): void
  updateState?: UpdateCheckState | null
  focusUpdates?: boolean
  initialTab?: SettingsModalTab
  liveGraphicsRuntime?: GraphicsRuntimeSnapshot | null
  onCheckUpdate?: () => Promise<void> | void
  onDismissUpdate?: (version: string) => Promise<void> | void
  onOpenUpdateDownload?: (mode: UpdateDownloadMode) => Promise<void> | void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { ref.current?.showModal?.() }, [])
  const [activeTab, setActiveTab] = useState<SettingsModalTab>(
    initialTab ?? (focusUpdates ? 'updates' : 'general')
  )
  const riderAppearance = useMemo(
    () => resolveRiderAppearancePreference(account.preferences.riderAppearance),
    [account.preferences.riderAppearance]
  )
  const [kitPrimary, kitSecondary] = RIDER_KIT_SWATCHES[riderAppearance.kitId]
  return (
    <dialog
      className="wb-settings-modal wb-settings-modal--tabbed"
      ref={ref}
      aria-labelledby="settings-title"
      data-testid="settings-modal"
      onCancel={event => {
        if (escapeDisabled) {
          event.preventDefault()
          return
        }
        onClose()
      }}
      onClick={event => {
        if (event.target === ref.current && !escapeDisabled) onClose()
      }}
    >
      <header className="wb-settings-modal__head">
        <h2 id="settings-title">设置与系统诊断</h2>
        <button type="button" className="wb-icon-btn" onClick={onClose} aria-label="关闭设置" data-testid="settings-modal-close">
          <IconX size={15} />
        </button>
      </header>
      <div className="wb-settings-layout">
        <nav className="wb-settings-nav" role="tablist" aria-label="设置分栏">
          {SETTINGS_TABS.map(tab => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.id}
              className={activeTab === tab.id ? 'wb-settings-nav__btn is-active' : 'wb-settings-nav__btn'}
              onClick={() => setActiveTab(tab.id)}
              data-testid={`settings-tab-${tab.id}`}
            >
              {tab.id === 'graphics' && <DisplayIcon />}
              <span>{tab.label}</span>
            </button>
          ))}
        </nav>
        <div className="wb-settings-modal__body" role="tabpanel">
          {activeTab === 'general' && (
            <>
              <AccountProfileSettingsCard
                account={account}
                online={online}
                activityActive={activityActive}
                onOpenNicknameEdit={onOpenNicknameEdit}
              />
              <LocalPreferences key={account.scope} account={account} />
              <AppearanceAndVisualPreferencesCard
                key={`visual-${account.scope}`}
                account={account}
                activityActive={activityActive}
                openPacks={openPacks}
                theme={theme}
                themeMode={themeMode}
                onSelectThemeMode={onSelectThemeMode}
                onToggleTheme={onToggleTheme}
              />
              {onOpenRiderGarage && (
                <section className="wb-settings-card" data-testid="settings-rider-garage-card">
                  <div className="wb-settings-card__head">
                    <h3>自定义车手形象与战车</h3>
                    <span className="wb-settings-scope">3D 实时预览</span>
                  </div>
                  <div className="wb-settings-garage-row">
                    <div className="wb-settings-garage-info">
                      <span className="wb-garage-swatch wb-garage-swatch--sm" aria-hidden="true">
                        <i style={{ background: kitPrimary }} />
                        <i style={{ background: kitSecondary }} />
                      </span>
                      <div>
                        <strong>{formatRiderAppearanceSummary(riderAppearance)}</strong>
                        <p className="wb-settings-hint">
                          当前队服：{RIDER_KIT_SHORT_LABELS[riderAppearance.kitId]} · 支持 6 种男女体型、6 套队服与 4 款公路车
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      className="wb-btn-sm"
                      disabled={activityActive}
                      onClick={onOpenRiderGarage}
                      data-testid="settings-open-rider-garage"
                    >
                      <IconBike size={13} />
                      <span>打开车库</span>
                    </button>
                  </div>
                </section>
              )}
            </>
          )}
          {activeTab === 'packs' && openPacks && (
            <OpenPacksSettingsPanel
              openPacks={openPacks}
              theme={theme}
              themeMode={themeMode}
              onSelectThemeMode={onSelectThemeMode}
              onToggleTheme={onToggleTheme}
              onOpenAboutCredits={() => setActiveTab('about')}
            />
          )}
          {activeTab === 'graphics' && (
            <GraphicsRenderSettingsPanel
              key={`gfx-${account.scope}`}
              account={account}
              activityActive={activityActive}
              liveRuntime={liveGraphicsRuntime}
            />
          )}
          {activeTab === 'updates' && (
            <AppVersionAndUpdatesCard
              updateState={updateState}
              focusOnMount={focusUpdates}
              onCheckNow={onCheckUpdate}
              onDismissVersion={onDismissUpdate}
              onOpenDownload={onOpenUpdateDownload}
            />
          )}
          {activeTab === 'diagnostics' && (
            <>
              <SceneDebugPreferences key={account.scope} account={account} active={activityActive} onWalkthrough={onSceneDebug} />
              <DiagnosticsDashboard
                runtime={runtime}
                telemetryStore={telemetryStore}
                onOpenFeedback={onOpenFeedback}
              />
            </>
          )}
          {activeTab === 'about' && openPacks && (
            <AboutCreditsContent
              openPacks={openPacks}
              appVersion={updateState?.currentVersion ?? '0.9.0'}
            />
          )}
        </div>
      </div>
    </dialog>
  )
}
