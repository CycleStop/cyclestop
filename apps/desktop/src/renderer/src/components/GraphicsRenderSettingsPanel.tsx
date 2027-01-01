import { useEffect, useMemo, useState } from 'react'
import type { GraphicsPreferences, GraphicsRuntimeSnapshot } from '../../../shared/contracts'
import {
  UI_TARGET_FPS_OPTIONS,
  applyEffectToggle,
  applyPresetSelection,
  applySceneDetailChange,
  computeResolutionTierEstimates,
  defaultGraphicsRuntimeSnapshot,
  formatEngineLabelZh,
  formatRestrictionReasonZh,
  normalizeGraphicsPreferences,
  normalizeGraphicsRuntimeSnapshot,
  normalizeRenderEngine,
  presetEffectDefaults,
  presetLabelZh,
  resetAllGraphicsToAuto,
  resetEffectsToBasePreset,
  resetPresetGroupToAuto,
  resolutionPresetLabelZh,
  resolveActiveBasePreset,
  resolveEffectInterlock,
  type BaseGraphicsPreset,
  type GraphicsEffects,
  type GraphicsPreset,
  type KnownRenderEngine,
  type ResolutionPreset,
  type SceneDetailPreference
} from '../../../shared/graphicsPreferences'
import { observeDevicePixelRatioChanges } from '../activity/displayScale'
import type { useAccountFacts } from './accountFacts'

const PRESET_OPTIONS: ReadonlyArray<{ id: Exclude<GraphicsPreset, 'custom'>; label: string }> = [
  { id: 'auto', label: '自动' },
  { id: 'low', label: '流畅' },
  { id: 'standard', label: '标准' },
  { id: 'high', label: '高画质' }
]

const SCENE_DETAIL_OPTIONS: ReadonlyArray<{ id: SceneDetailPreference; label: string }> = [
  { id: 'follow_preset', label: '跟随预设' },
  { id: 'low', label: '低' },
  { id: 'medium', label: '中' },
  { id: 'high', label: '高' }
]

const RENDER_ENGINE_OPTIONS: ReadonlyArray<{
  id: KnownRenderEngine
  title: string
  subtitle: string
}> = [
  {
    id: 'auto',
    title: '自动（推荐 · WebGPU 优先）',
    subtitle: '硬件支持时优先使用 WebGPU，无法取得适配器时自动保留 WebGL2'
  },
  {
    id: 'webgpu_compat',
    title: 'WebGPU 兼容',
    subtitle: '精简图形特性集，适用于旧款显卡或兼容性排查（暂不支持阴影、水面反射与抗锯齿）'
  },
  {
    id: 'webgl2',
    title: 'WebGL2（传统）',
    subtitle: '传统图形保底模式，用于低兼容环境自救与画面对照'
  }
]

const EFFECT_ROWS: ReadonlyArray<{
  key: keyof GraphicsEffects
  title: string
  subtitle: string
}> = [
  { key: 'shadows', title: '实时阴影', subtitle: '呈现车手、道路与沿途树木的动态光影层次' },
  { key: 'windParticles', title: '风场与粒子特效', subtitle: '开启飘叶、树冠风摆与沿途环境微粒动态' },
  { key: 'waterReflections', title: '水面反射', subtitle: '渲染湖面与海面的实时天空倒影及景物镜像' },
  { key: 'msaa', title: '抗锯齿（MSAA）', subtitle: '平滑车架、护栏与远景道路的几何边缘锯齿' }
]

function formatTimeHHMM(iso: string | null): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  return `${hh}:${mm}`
}

function NextRideBadge() {
  return <span className="wb-gfx-next-ride-pill">下次骑行生效</span>
}

function InfoGlyph() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="8" cy="8" r="6.5" stroke="currentColor" strokeWidth="1.5" />
      <path d="M8 7.2V11.2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      <circle cx="8" cy="4.8" r="0.9" fill="currentColor" />
    </svg>
  )
}

function ChevronGlyph({ open }: { open: boolean }) {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      style={{ transform: open ? 'rotate(180deg)' : 'rotate(0deg)', transition: 'transform 160ms ease' }}
    >
      <path d="M3.5 6L8 10.5L12.5 6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

export function GraphicsRenderSettingsPanel({
  account,
  activityActive = false,
  liveRuntime = null
}: {
  account: ReturnType<typeof useAccountFacts>
  activityActive?: boolean
  liveRuntime?: GraphicsRuntimeSnapshot | null
}) {
  const [busy, setBusy] = useState(false)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [confirmResetAll, setConfirmResetAll] = useState(false)
  const [nextRideNotice, setNextRideNotice] = useState(false)
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const [viewport, setViewport] = useState(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth || 1440 : 1440,
    height: typeof window !== 'undefined' ? window.innerHeight || 900 : 900,
    dpr: typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1
  }))

  useEffect(() => {
    if (typeof window === 'undefined') return
    const onResize = () => {
      setViewport({
        width: window.innerWidth || 1440,
        height: window.innerHeight || 900,
        dpr: window.devicePixelRatio || 1
      })
    }
    window.addEventListener('resize', onResize)
    const stopDpr = observeDevicePixelRatioChanges(onResize)
    return () => {
      window.removeEventListener('resize', onResize)
      stopDpr()
    }
  }, [])

  const runtime = useMemo<GraphicsRuntimeSnapshot>(() => {
    if (liveRuntime) return normalizeGraphicsRuntimeSnapshot(liveRuntime, 'high')
    if (account.preferences.graphicsRuntime) {
      return normalizeGraphicsRuntimeSnapshot(account.preferences.graphicsRuntime, 'high')
    }
    return defaultGraphicsRuntimeSnapshot('high')
  }, [liveRuntime, account.preferences.graphicsRuntime])

  const resolvedAutoPreset: BaseGraphicsPreset = runtime.resolvedAutoPreset
  const graphics = useMemo(
    () =>
      normalizeGraphicsPreferences(
        account.preferences.graphics,
        account.preferences.qualityPreset,
        resolvedAutoPreset
      ),
    [account.preferences.graphics, account.preferences.qualityPreset, resolvedAutoPreset]
  )

  const activeBasePreset = resolveActiveBasePreset(graphics, resolvedAutoPreset)
  const interlock = useMemo(() => resolveEffectInterlock(graphics, runtime), [graphics, runtime])
  const resolutionEstimates = useMemo(
    () =>
      computeResolutionTierEstimates({
        viewportWidth: viewport.width,
        viewportHeight: viewport.height,
        devicePixelRatio: viewport.dpr,
        platform: 'desktop',
        activeBasePreset
      }),
    [viewport.width, viewport.height, viewport.dpr, activeBasePreset]
  )

  const saveGraphics = async (next: GraphicsPreferences, marksNextRide = false, toast?: string) => {
    if (busy) return
    setBusy(true)
    setStatusMessage(null)
    try {
      await account.updatePreferences({ graphics: next })
      if (marksNextRide) setNextRideNotice(true)
      if (toast) setStatusMessage(toast)
    } catch {
      setStatusMessage('画面与渲染偏好保存失败，请稍后重试。')
    } finally {
      setBusy(false)
    }
  }

  const presetSubtitle = (() => {
    if (graphics.preset === 'custom') {
      return '已按你的单项细节与特效偏好生效，点击上方任意画质档位可复位预设组'
    }
    if (graphics.preset === 'auto') {
      return `根据当前设备性能自动匹配（当前：${presetLabelZh(resolvedAutoPreset)}）`
    }
    if (graphics.preset === 'low') {
      return '降低场景细节并关闭高耗能光影，优先保障稳定帧率与低发热'
    }
    if (graphics.preset === 'high') {
      return '开启完整场景细节、动态光影与水面反射，推荐性能充裕的桌面与新款平板'
    }
    return '兼顾流畅帧率与细腻光影，默认关闭水面反射，推荐日常训练使用'
  })()

  const duplicateResTiers = (['balanced', 'crisp'] as const).filter(id => resolutionEstimates[id].disabled)
  const duplicateResNote = (() => {
    if (duplicateResTiers.length === 0) return null
    if (duplicateResTiers.length === 2) {
      return '受本机像素安全上限与当前窗口尺寸约束，「均衡」与「清晰」与「省电」绘制尺寸一致，更高档位已自动锁定。'
    }
    const tier = duplicateResTiers[0]
    const dupOf = resolutionEstimates[tier].duplicateOf ?? 'balanced'
    return `受本机像素安全上限约束，当前「${resolutionPresetLabelZh(tier)}」与「${resolutionPresetLabelZh(dupOf)}」绘制尺寸一致，更高档位已自动锁定。`
  })()

  const baseDefaults = presetEffectDefaults(activeBasePreset)
  const effectsDifferFromBase =
    graphics.shadows !== baseDefaults.shadows ||
    graphics.windParticles !== baseDefaults.windParticles ||
    graphics.waterReflections !== baseDefaults.waterReflections ||
    graphics.msaa !== baseDefaults.msaa

  const normalizedEngine = normalizeRenderEngine(graphics.renderEngine)
  const engineSummaryLabel =
    normalizedEngine === 'webgpu_compat'
      ? 'WebGPU 兼容'
      : normalizedEngine === 'webgl2'
        ? 'WebGL2'
        : '自动'

  return (
    <div className="wb-gfx-page" data-testid="settings-graphics-page">
      {/* 区块 1 · 画质预设 */}
      <section className="wb-settings-card wb-gfx-card" data-testid="graphics-preset-section">
        <div className="wb-settings-card__head">
          <div className="wb-gfx-head-left">
            <h3>画质预设</h3>
            {graphics.preset === 'custom' && (
              <span className="wb-gfx-custom-pill" data-testid="graphics-custom-pill">自定义</span>
            )}
          </div>
          {graphics.preset !== 'auto' && (
            <button
              type="button"
              className="wb-gfx-inline-reset"
              disabled={busy}
              onClick={() => void saveGraphics(resetPresetGroupToAuto(graphics, resolvedAutoPreset), false)}
              data-testid="graphics-reset-preset"
            >
              恢复自动
            </button>
          )}
        </div>
        <div className="wb-gfx-seg-4" role="radiogroup" aria-label="画质预设">
          {PRESET_OPTIONS.map(opt => {
            const active = graphics.preset === opt.id
            return (
              <button
                key={opt.id}
                type="button"
                role="radio"
                aria-checked={active}
                disabled={busy}
                className={active ? 'wb-gfx-seg-btn is-active' : 'wb-gfx-seg-btn'}
                onClick={() => void saveGraphics(applyPresetSelection(graphics, opt.id, resolvedAutoPreset), false)}
                data-testid={`graphics-preset-${opt.id}`}
              >
                {opt.label}
              </button>
            )
          })}
        </div>
        <p className="wb-gfx-subtext">{presetSubtitle}</p>
      </section>

      {/* 区块 2 · 帧率与 3D 分辨率 */}
      <section className="wb-settings-card wb-gfx-card" data-testid="graphics-budget-section">
        <div className="wb-settings-card__head">
          <h3>帧率与 3D 分辨率</h3>
        </div>

        {/* 目标帧率 */}
        <div className="wb-gfx-group">
          <div className="wb-gfx-row-head">
            <div className="wb-gfx-title-wrap">
              <span className="wb-gfx-label">目标帧率</span>
              <NextRideBadge />
            </div>
            {graphics.targetFps !== 'auto' && (
              <button
                type="button"
                className="wb-gfx-inline-reset"
                disabled={busy}
                onClick={() => void saveGraphics({ ...graphics, targetFps: 'auto' }, true)}
                data-testid="graphics-reset-fps"
              >
                恢复自动
              </button>
            )}
          </div>
          <div className="wb-gfx-seg-3" role="radiogroup" aria-label="目标帧率">
            {UI_TARGET_FPS_OPTIONS.map(opt => {
              const active = graphics.targetFps === opt
              const label = opt === 'auto' ? '自动 · 优先 60' : `${opt} FPS`
              return (
                <button
                  key={String(opt)}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  disabled={busy}
                  className={active ? 'wb-gfx-seg-btn is-active' : 'wb-gfx-seg-btn'}
                  onClick={() => void saveGraphics({ ...graphics, targetFps: opt }, true)}
                  data-testid={`graphics-fps-${opt}`}
                >
                  {label}
                </button>
              )
            })}
          </div>
          <p className="wb-gfx-subtext">选择上限不保证每帧达到目标，高负载或高热时受设备性能与温控上限约束。</p>
        </div>

        {/* 3D 渲染分辨率 */}
        <div className="wb-gfx-group wb-gfx-divider-top">
          <div className="wb-gfx-row-head">
            <div className="wb-gfx-title-wrap">
              <span className="wb-gfx-label">3D 渲染分辨率</span>
              <NextRideBadge />
            </div>
            {graphics.resolutionPreset !== 'auto' && (
              <button
                type="button"
                className="wb-gfx-inline-reset"
                disabled={busy}
                onClick={() => void saveGraphics({ ...graphics, resolutionPreset: 'auto' }, true)}
                data-testid="graphics-reset-resolution"
              >
                恢复自动
              </button>
            )}
          </div>
          <p className="wb-gfx-subtext">仅调整 3D 骑行画布分辨率，仪表 HUD、字幕、设置与触控区域始终保持原生清晰度。</p>
          <div className="wb-gfx-seg-4" role="radiogroup" aria-label="3D 渲染分辨率">
            {(['auto', 'power_saver', 'balanced', 'crisp'] as ResolutionPreset[]).map(presetId => {
              const est = resolutionEstimates[presetId]
              const active = graphics.resolutionPreset === presetId
              return (
                <button
                  key={presetId}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  disabled={busy || est.disabled}
                  className={
                    active
                      ? 'wb-gfx-res-btn is-active'
                      : est.disabled
                        ? 'wb-gfx-res-btn is-disabled'
                        : 'wb-gfx-res-btn'
                  }
                  onClick={() => void saveGraphics({ ...graphics, resolutionPreset: presetId }, true)}
                  data-testid={`graphics-res-${presetId}`}
                >
                  <span className="wb-gfx-res-btn__name">{resolutionPresetLabelZh(presetId)}</span>
                  <span className="wb-gfx-res-btn__dims">{est.width} × {est.height}</span>
                </button>
              )
            })}
          </div>
          {duplicateResNote && (
            <p className="wb-gfx-muted-note" data-testid="graphics-res-duplicate-note">
              <InfoGlyph />
              <span>{duplicateResNote}</span>
            </p>
          )}
          {graphics.resolutionPreset !== 'auto' && resolutionEstimates[graphics.resolutionPreset].disabled && (
            <p className="wb-gfx-muted-note">
              <InfoGlyph />
              <span>已保留你的「{resolutionPresetLabelZh(graphics.resolutionPreset)}」偏好，当前窗口将按安全上限尺寸运行。</span>
            </p>
          )}
        </div>

        {/* 动态分辨率 */}
        <div className="wb-gfx-group wb-gfx-divider-top">
          <div className="wb-gfx-switch-row">
            <div className="wb-gfx-switch-copy">
              <div className="wb-gfx-title-wrap">
                <span className="wb-gfx-label">动态分辨率</span>
                <NextRideBadge />
                {!graphics.dynamicResolution && (
                  <button
                    type="button"
                    className="wb-gfx-inline-reset"
                    disabled={busy}
                    onClick={() => void saveGraphics({ ...graphics, dynamicResolution: true }, true)}
                    data-testid="graphics-reset-dynamic-res"
                  >
                    恢复默认
                  </button>
                )}
              </div>
              <p className="wb-gfx-subtext">开启后以所选 3D 分辨率为上限，持续掉帧时自动逐级微调稳帧；关闭后固定目标画布，仍保留温控与内存安全保护。</p>
            </div>
            <label className="wb-gfx-switch">
              <input
                type="checkbox"
                checked={graphics.dynamicResolution}
                disabled={busy}
                onChange={e => void saveGraphics({ ...graphics, dynamicResolution: e.currentTarget.checked }, true)}
                aria-label="动态分辨率"
                data-testid="graphics-toggle-dynamic-res"
              />
              <span className="wb-gfx-switch__track" />
            </label>
          </div>
        </div>
      </section>

      {/* 区块 3 · 场景细节与画面特效 */}
      <section className="wb-settings-card wb-gfx-card" data-testid="graphics-effects-section">
        <div className="wb-settings-card__head">
          <h3>场景细节与画面特效</h3>
        </div>

        {/* 场景细节 */}
        <div className="wb-gfx-group">
          <div className="wb-gfx-row-head">
            <div className="wb-gfx-title-wrap">
              <span className="wb-gfx-label">场景细节</span>
              <NextRideBadge />
            </div>
            {graphics.sceneDetail !== 'follow_preset' && (
              <button
                type="button"
                className="wb-gfx-inline-reset"
                disabled={busy}
                onClick={() => void saveGraphics(applySceneDetailChange(graphics, 'follow_preset', resolvedAutoPreset), true)}
                data-testid="graphics-reset-scene-detail"
              >
                恢复跟随
              </button>
            )}
          </div>
          <div className="wb-gfx-seg-4" role="radiogroup" aria-label="场景细节">
            {SCENE_DETAIL_OPTIONS.map(opt => {
              const active = graphics.sceneDetail === opt.id
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  disabled={busy}
                  className={active ? 'wb-gfx-seg-btn is-active' : 'wb-gfx-seg-btn'}
                  onClick={() => void saveGraphics(applySceneDetailChange(graphics, opt.id, resolvedAutoPreset), true)}
                  data-testid={`graphics-detail-${opt.id}`}
                >
                  {opt.label}
                </button>
              )
            })}
          </div>
          <p className="wb-gfx-subtext">仅调整植被密度、远景可视距离与模型细节层级，不影响 3D 分辨率、特效开关与目标帧率。</p>
        </div>

        {/* 画面特效 4 项 */}
        <div className="wb-gfx-group wb-gfx-divider-top">
          <div className="wb-gfx-row-head">
            <span className="wb-gfx-label">画面特效</span>
            {effectsDifferFromBase && (
              <button
                type="button"
                className="wb-gfx-inline-reset"
                disabled={busy}
                onClick={() => void saveGraphics(resetEffectsToBasePreset(graphics, resolvedAutoPreset), false)}
                data-testid="graphics-reset-effects"
              >
                恢复预设默认
              </button>
            )}
          </div>

          {interlock.compatRestricted && (
            <div className="wb-gfx-info-bar" data-testid="graphics-compat-notice">
              <InfoGlyph />
              <span>
                当前「WebGPU 兼容」模式或设备图形能力受限，已暂停实时阴影、水面反射与抗锯齿（风场与粒子仍可独立使用），切回「自动」或「WebGL2」后自动恢复原有设置。
              </span>
            </div>
          )}

          <div className="wb-gfx-effect-list">
            {EFFECT_ROWS.map(row => {
              const blocked =
                (row.key === 'shadows' && interlock.shadowsBlocked) ||
                (row.key === 'windParticles' && interlock.windParticlesBlocked) ||
                (row.key === 'waterReflections' && interlock.waterReflectionsBlocked) ||
                (row.key === 'msaa' && interlock.msaaBlocked)
              const visualChecked = blocked ? false : graphics[row.key]
              const extraNote =
                row.key === 'msaa' && interlock.msaaBlockReason === 'preset_low'
                  ? '「流畅」画质预设下自动关闭抗锯齿，切换至其他画质档位或自定义细节/特效后可开启。'
                  : blocked
                    ? '当前图形引擎暂不支持，已保留你的开关偏好'
                    : null

              return (
                <div
                  key={row.key}
                  className={blocked ? 'wb-gfx-switch-row is-blocked' : 'wb-gfx-switch-row'}
                  data-testid={`graphics-effect-row-${row.key}`}
                >
                  <div className="wb-gfx-switch-copy">
                    <span className="wb-gfx-label">{row.title}</span>
                    <p className="wb-gfx-subtext">{extraNote ?? row.subtitle}</p>
                  </div>
                  <label className="wb-gfx-switch">
                    <input
                      type="checkbox"
                      checked={visualChecked}
                      disabled={busy || blocked}
                      onChange={e =>
                        void saveGraphics(
                          applyEffectToggle(graphics, row.key, e.currentTarget.checked, resolvedAutoPreset),
                          false
                        )
                      }
                      aria-label={row.title}
                      data-testid={`graphics-effect-${row.key}`}
                    />
                    <span className="wb-gfx-switch__track" />
                  </label>
                </div>
              )
            })}
          </div>
        </div>
      </section>

      {/* 区块 4 · 性能显示与渲染实况 */}
      <section className="wb-settings-card wb-gfx-card" data-testid="graphics-runtime-section">
        <div className="wb-settings-card__head">
          <h3>性能显示与渲染实况</h3>
        </div>

        <div className="wb-gfx-switch-row">
          <div className="wb-gfx-switch-copy">
            <span className="wb-gfx-label">帧率显示</span>
            <p className="wb-gfx-subtext">在 3D 骑行画面边角以轻量胶囊显示实测帧率与实际图形引擎</p>
          </div>
          <label className="wb-gfx-switch">
            <input
              type="checkbox"
              checked={graphics.showFps}
              disabled={busy}
              onChange={e => void saveGraphics({ ...graphics, showFps: e.currentTarget.checked }, false)}
              aria-label="帧率显示"
              data-testid="graphics-toggle-show-fps"
            />
            <span className="wb-gfx-switch__track" />
          </label>
        </div>

        <div className="wb-gfx-runtime-box" data-testid="graphics-runtime-details">
          <div className="wb-gfx-runtime-box__head">
            <span>渲染实况详情</span>
            {runtime.sessionActive ? (
              <span className="wb-gfx-runtime-badge is-live" data-testid="graphics-runtime-badge">● 实时</span>
            ) : runtime.snapshotType === 'last_trial' ? (
              <span className="wb-gfx-runtime-badge is-trial" data-testid="graphics-runtime-badge">
                上次试骑{formatTimeHHMM(runtime.sampledAt) ? ` · ${formatTimeHHMM(runtime.sampledAt)}` : ''}
              </span>
            ) : null}
          </div>

          {runtime.snapshotType === 'none' && !runtime.sessionActive ? (
            <p className="wb-gfx-subtext">暂无骑行渲染记录，首次进入 3D 骑行后将自动记录实际画布与帧率</p>
          ) : (
            <dl className="wb-gfx-runtime-grid">
              <div>
                <dt>3D 绘制缓冲（目标 / 实际）</dt>
                <dd>
                  目标 {runtime.targetBufferWidth ?? '--'} × {runtime.targetBufferHeight ?? '--'} ｜ 实际{' '}
                  {runtime.actualBufferWidth ?? '--'} × {runtime.actualBufferHeight ?? '--'}
                </dd>
              </div>
              <div>
                <dt>帧率（生效上限 / 实测）</dt>
                <dd>
                  上限 {runtime.effectiveFpsCap ?? '--'} FPS ｜ 实测{' '}
                  {runtime.measuredFps !== null ? `${runtime.measuredFps.toFixed(1)} FPS` : '-- FPS'}
                </dd>
              </div>
              <div>
                <dt>实际渲染引擎</dt>
                <dd>{formatEngineLabelZh(runtime.effectiveEngine, runtime.engineFallbackTriggered)}</dd>
              </div>
              <div>
                <dt>长帧统计（&gt;100 ms）</dt>
                <dd className={runtime.longFrameCountOver100ms > 0 ? 'is-warn' : ''}>
                  长帧（&gt;100 ms）：{runtime.longFrameCountOver100ms} 帧
                  {runtime.p95FrameMs !== null ? ` · P95 ${runtime.p95FrameMs} ms` : ''}
                </dd>
              </div>
              <div className="wb-gfx-runtime-grid__wide">
                <dt>受限与保护原因</dt>
                <dd>
                  {runtime.restrictionReasons.length === 0 ? (
                    '无限制'
                  ) : (
                    <span className="wb-gfx-warn-pill">
                      {runtime.restrictionReasons.map(formatRestrictionReasonZh).join(' · ')}
                    </span>
                  )}
                </dd>
              </div>
            </dl>
          )}
        </div>
      </section>

      {/* 区块 5 · 高级与兼容性（默认折叠、视觉弱化） */}
      <section className="wb-gfx-advanced" data-testid="graphics-advanced-section">
        <button
          type="button"
          className="wb-gfx-advanced__head"
          aria-expanded={advancedOpen}
          onClick={() => setAdvancedOpen(v => !v)}
          data-testid="graphics-advanced-toggle"
        >
          <span className="wb-gfx-advanced__title">高级与兼容性</span>
          <span className="wb-gfx-advanced__meta">
            <span>{engineSummaryLabel}</span>
            <ChevronGlyph open={advancedOpen} />
          </span>
        </button>

        {advancedOpen && (
          <div className="wb-gfx-advanced__body">
            <div className="wb-gfx-row-head">
              <div className="wb-gfx-title-wrap">
                <span className="wb-gfx-label">渲染引擎</span>
                <NextRideBadge />
              </div>
              {normalizedEngine !== 'auto' && (
                <button
                  type="button"
                  className="wb-gfx-inline-reset"
                  disabled={busy}
                  onClick={() => void saveGraphics({ ...graphics, renderEngine: 'auto' }, true)}
                  data-testid="graphics-reset-engine"
                >
                  恢复自动
                </button>
              )}
            </div>

            <div className="wb-gfx-radio-list" role="radiogroup" aria-label="渲染引擎">
              {RENDER_ENGINE_OPTIONS.map(opt => {
                const active = normalizedEngine === opt.id
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    disabled={busy}
                    className={active ? 'wb-gfx-radio-row is-active' : 'wb-gfx-radio-row'}
                    onClick={() => void saveGraphics({ ...graphics, renderEngine: opt.id }, true)}
                    data-testid={`graphics-engine-${opt.id}`}
                  >
                    <span className="wb-gfx-radio-dot" aria-hidden="true" />
                    <span className="wb-gfx-radio-copy">
                      <strong>{opt.title}</strong>
                      <small>{opt.subtitle}</small>
                    </span>
                  </button>
                )
              })}
            </div>

            <div className="wb-gfx-info-bar">
              <InfoGlyph />
              <span>切换渲染引擎将在下次进入骑行时生效</span>
            </div>

            <p
              className={runtime.engineFallbackTriggered ? 'wb-gfx-engine-status is-warn' : 'wb-gfx-engine-status'}
              data-testid="graphics-engine-status"
            >
              当前生效：{formatEngineLabelZh(runtime.effectiveEngine, runtime.engineFallbackTriggered)}
              {runtime.engineFallbackTriggered && runtime.restrictionReasons.includes('NO_HW_ADAPTER')
                ? '（无硬件 WebGPU 适配器）'
                : ''}
            </p>
          </div>
        )}
      </section>

      {(nextRideNotice || activityActive) && (
        <div className="wb-gfx-info-bar" role="status" data-testid="graphics-next-ride-notice">
          <InfoGlyph />
          <span>已保存设置，带有「下次骑行生效」标记的选项将在下次进入 3D 骑行时生效。</span>
        </div>
      )}

      {statusMessage && <p className="wb-settings-notice" role="status">{statusMessage}</p>}

      {/* 页面底部 · 全局复位行 */}
      <div className="wb-gfx-global-reset" data-testid="graphics-global-reset-row">
        <span className="wb-gfx-subtext">将全部画面与渲染配置恢复为设备自动推荐值</span>
        {!confirmResetAll ? (
          <button
            type="button"
            className="wb-btn-sm"
            disabled={busy}
            onClick={() => setConfirmResetAll(true)}
            data-testid="graphics-reset-all-btn"
          >
            全部恢复自动
          </button>
        ) : (
          <div className="wb-gfx-confirm-box" role="alertdialog" aria-label="全部恢复自动确认" data-testid="graphics-reset-all-confirm">
            <strong>全部恢复自动？</strong>
            <p>
              将把画质预设、目标帧率、3D 渲染分辨率、动态分辨率、场景细节、画面特效、帧率显示与渲染引擎全部重置为默认自动基线（不影响账号与历史骑行数据）。
            </p>
            <div className="wb-gfx-confirm-actions">
              <button
                type="button"
                className="wb-btn-sm"
                disabled={busy}
                onClick={() => setConfirmResetAll(false)}
                data-testid="graphics-reset-all-cancel"
              >
                取消
              </button>
              <button
                type="button"
                className="wb-btn-sm wb-btn-sm--danger"
                disabled={busy}
                onClick={() => {
                  setConfirmResetAll(false)
                  void saveGraphics(
                    resetAllGraphicsToAuto(resolvedAutoPreset),
                    true,
                    '已全部恢复为自动推荐配置，部分设置将在下次进入骑行时生效。'
                  )
                }}
                data-testid="graphics-reset-all-confirm-btn"
              >
                确认恢复
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
