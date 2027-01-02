import { useState } from 'react'
import {
  formatPackAuthorSummary,
  getLocalizedPackName,
  inferSkinPackPolarity,
  packSelectionKeyEquals,
  type HudPackEntry,
  type PackType,
  type RiderPackEntry,
  type ScenePackEntry,
  type SkinPackEntry,
  type VerifiedPack
} from '../../../../shared/openPacks'
import type { OpenPacksHostController } from '../../openPacks/useOpenPacksHost'
import { checkRiderPackDesktop3dSupport } from '../../openPacks/riderPackSelection'
import type { DesktopTheme, DesktopThemeMode } from '../../styles/theme'
import { PackAttributionDetail, PackSourceBadge } from './PackAttributionBlock'

const DOMAIN_META: ReadonlyArray<{ type: PackType; title: string; subtitle: string }> = [
  { type: 'scene', title: '场景 Scene', subtitle: '路线几何、天气预设与可解析渲染资产' },
  { type: 'rider', title: '车手 Rider', subtitle: '标准骨架、车架锚点与多车手并发 LOD' },
  { type: 'skin', title: '皮肤 Skin', subtitle: '语义色板 Token、系统字体与无障碍热区底线' },
  { type: 'hud', title: '座舱 HUD', subtitle: '骑行中可实时切换的运动仪表与数字布局' }
]

function renderPackSummaryMeta(pack: VerifiedPack, theme: DesktopTheme) {
  if (pack.type === 'scene') {
    const entry = pack.entry as ScenePackEntry
    const seg = entry.segments[0]
    const distKm = seg ? (seg.endDistanceMm / 1_000_000).toFixed(1) : '—'
    const ascentM = seg ? Math.round(seg.totalAscentMm / 1000) : 0
    return (
      <div className="cs-pack-spec-row">
        <span>{distKm} km · +{ascentM} m</span>
        <span>相对坐标 · FIT 无地理输出</span>
      </div>
    )
  }
  if (pack.type === 'rider') {
    const entry = pack.entry as RiderPackEntry
    return (
      <div className="cs-pack-spec-row">
        <span>{entry.bones.length} 骨骼 · {entry.lods.length} 级 LOD</span>
        <span>6 人并发 · 宿主传动</span>
      </div>
    )
  }
  if (pack.type === 'skin') {
    const entry = pack.entry as SkinPackEntry
    const pol = inferSkinPackPolarity(pack as VerifiedPack<'skin'>)
    const palette =
      pol === 'dark' ? entry.modes.dark : pol === 'light' ? entry.modes.light : theme === 'dark' ? entry.modes.dark : entry.modes.light
    const swatches = [
      palette['window.background'],
      palette['surface.primary'],
      palette['text.primary'],
      palette['accent.primary']
    ].filter((c): c is string => Boolean(c))
    const polLabel = pol === 'dark' ? '暗色皮肤' : pol === 'light' ? '亮色皮肤' : '自适应'
    return (
      <div className="cs-pack-spec-row">
        <span className="cs-pack-swatches" aria-hidden="true">
          {swatches.map((hex, i) => (
            <i key={i} style={{ background: hex }} />
          ))}
        </span>
        <span>{polLabel} · 热区 ≥{entry.touchTargets.desktopMinPx}px</span>
      </div>
    )
  }
  const entry = pack.entry as HudPackEntry
  return (
    <div className="cs-pack-spec-row">
      <span>{entry.widgets.length} 项仪表组件</span>
      <span>骑行中可实时切换</span>
    </div>
  )
}

export function OpenPacksSettingsPanel({
  openPacks,
  theme = 'light',
  themeMode = theme,
  onSelectThemeMode,
  onToggleTheme,
  onOpenAboutCredits
}: {
  openPacks: OpenPacksHostController
  theme?: DesktopTheme
  themeMode?: DesktopThemeMode
  onSelectThemeMode?: (mode: DesktopThemeMode) => void
  onToggleTheme?: () => void
  onOpenAboutCredits?: () => void
}) {
  const [busyDomain, setBusyDomain] = useState<PackType | null>(null)
  const [statusMsg, setStatusMsg] = useState<string | null>(null)

  const listForDomain = (type: PackType): readonly VerifiedPack[] => {
    if (type === 'scene') return openPacks.loaded.scenes.list()
    if (type === 'rider') return openPacks.loaded.riders.list()
    if (type === 'skin') return openPacks.loaded.themes.list()
    return openPacks.loaded.huds.list()
  }

  const activeForDomain = (type: PackType): VerifiedPack | null => {
    if (type === 'scene') return openPacks.selections.scene
    if (type === 'rider') return openPacks.selections.rider
    if (type === 'skin') return openPacks.selections.skin
    return openPacks.selections.hud
  }

  const handleSelect = async (type: PackType, pack: VerifiedPack) => {
    if (busyDomain) return
    if (type === 'rider') {
      const support = checkRiderPackDesktop3dSupport(pack as VerifiedPack<'rider'>)
      if (!support.supported) {
        setStatusMsg(support.unsupportedReason)
        return
      }
    }
    setBusyDomain(type)
    setStatusMsg(null)
    try {
      if (type === 'skin') {
        const pol = inferSkinPackPolarity(pack as VerifiedPack<'skin'>)
        const targetSlot: 'light' | 'dark' = pol === 'dark' ? 'dark' : pol === 'light' ? 'light' : theme
        const shouldSwitch = themeMode !== 'system' && theme !== targetSlot
        const res = await openPacks.selectSkinForSlot(targetSlot, pack.key, {
          switchThemeToSlot: shouldSwitch
        })
        if (res.ok) {
          const slotLabel = targetSlot === 'dark' ? '暗色槽位' : '亮色槽位'
          setStatusMsg(`已绑定${slotLabel}皮肤：${getLocalizedPackName(pack.manifest.name, pack.manifest.id)}`)
        } else if (res.reason) {
          setStatusMsg(res.reason)
        }
        return
      }
      const res = await openPacks.selectPack(type, pack.key)
      if (res.ok) {
        setStatusMsg(`已切换 ${type} 资源包：${getLocalizedPackName(pack.manifest.name, pack.manifest.id)}`)
      } else if (res.reason) {
        setStatusMsg(res.reason)
      }
    } finally {
      setBusyDomain(null)
    }
  }

  return (
    <div className="cs-open-packs-panel" data-testid="open-packs-settings-panel">
      <section className="wb-settings-card cs-pack-overview-card">
        <div className="wb-settings-card__head">
          <h3>开放资源包</h3>
          <span className="wb-settings-pill wb-settings-pill--ok" data-testid="open-packs-mode-pill">
            {openPacks.mode === 'demo' ? '公开示范模式 (demo)' : '官方模式 (official)'}
          </span>
        </div>
        <p className="wb-settings-hint">
          支持场景、车手、皮肤与座舱仪表四类资源包独立切换，并保留官方默认与安全回退机制。
        </p>
        <div className="cs-pack-overview-actions">
          <button
            type="button"
            className="wb-btn-sm"
            disabled={openPacks.frozen}
            onClick={() => void openPacks.reloadPacks()}
            data-testid="open-packs-reload-btn"
          >
            重新扫描本地资源包
          </button>
          {onSelectThemeMode ? (
            <button
              type="button"
              className="wb-btn-sm"
              onClick={() => onSelectThemeMode(theme === 'dark' ? 'light' : 'dark')}
              data-testid="open-packs-toggle-theme-btn"
            >
              切换明暗模式（当前：{themeMode === 'system' ? `跟随系统·${theme === 'dark' ? '暗' : '亮'}` : theme === 'dark' ? '暗色' : '亮色'}）
            </button>
          ) : onToggleTheme ? (
            <button
              type="button"
              className="wb-btn-sm"
              onClick={onToggleTheme}
              data-testid="open-packs-toggle-theme-btn"
            >
              切换明暗模式（当前：{theme === 'dark' ? '深色' : '浅色'}）
            </button>
          ) : null}
          {onOpenAboutCredits && (
            <button
              type="button"
              className="wb-btn-sm"
              onClick={onOpenAboutCredits}
              data-testid="open-packs-open-credits-btn"
            >
              查看关于 / 致谢与第三方许可
            </button>
          )}
        </div>
        {openPacks.frozen && (
          <p className="cs-pack-freeze-banner" role="status" data-testid="open-packs-frozen-banner">
            骑行进行中已冻结全部资产包切换，结束当前骑行后即可调整。
          </p>
        )}
        {(statusMsg || openPacks.notice) && (
          <p className="wb-settings-notice" role="status" data-testid="open-packs-status-notice">
            {statusMsg ?? openPacks.notice}
          </p>
        )}
        {openPacks.diagnostics.length > 0 && (
          <div className="cs-pack-diag-box" role="status" data-testid="open-packs-diagnostics">
            <strong>宿主校验与回退诊断（{openPacks.diagnostics.length}）</strong>
            <ul>
              {openPacks.diagnostics.map((d, i) => (
                <li key={`${d.code}-${i}`} data-severity={d.severity}>
                  <code>{d.code}</code> {d.message}
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>

      {DOMAIN_META.map(domain => {
        const list = listForDomain(domain.type)
        const active = activeForDomain(domain.type)
        return (
          <section
            key={domain.type}
            className="wb-settings-card cs-pack-domain-card"
            data-testid={`open-packs-domain-${domain.type}`}
          >
            <div className="wb-settings-card__head">
              <div>
                <h3>{domain.title}</h3>
                <p className="wb-settings-hint">{domain.subtitle}</p>
              </div>
              <span className="wb-settings-scope">{list.length} 个已校验包</span>
            </div>

            {list.length === 0 ? (
              <p className="wb-settings-hint" data-testid={`open-packs-empty-${domain.type}`}>
                当前未加载该域开放资源包（默认使用宿主内置配置）。
              </p>
            ) : (
              <div className="cs-pack-card-grid" role="radiogroup" aria-label={domain.title}>
                {list.map(pack => {
                  const riderSupport =
                    domain.type === 'rider'
                      ? checkRiderPackDesktop3dSupport(pack as VerifiedPack<'rider'>)
                      : { supported: true, unsupportedReason: null }
                  const isLightBound =
                    domain.type === 'skin' &&
                    Boolean(openPacks.selections.lightSkin) &&
                    packSelectionKeyEquals(openPacks.selections.lightSkin!.key, pack.key)
                  const isDarkBound =
                    domain.type === 'skin' &&
                    Boolean(openPacks.selections.darkSkin) &&
                    packSelectionKeyEquals(openPacks.selections.darkSkin!.key, pack.key)
                  const selected =
                    riderSupport.supported &&
                    ((Boolean(active) && packSelectionKeyEquals(active!.key, pack.key)) || isLightBound || isDarkBound)
                  const isActiveNow =
                    riderSupport.supported &&
                    Boolean(active) &&
                    packSelectionKeyEquals(active!.key, pack.key)
                  const name = getLocalizedPackName(pack.manifest.name, pack.manifest.id)
                  const statusLabel = !riderSupport.supported
                    ? '暂不支持渲染'
                    : isActiveNow
                      ? '✓ 当前生效'
                      : isLightBound
                        ? '✓ 亮色槽位'
                        : isDarkBound
                          ? '✓ 暗色槽位'
                          : '点击选用'
                  return (
                    <button
                      key={`${pack.source}:${pack.manifest.id}:${pack.manifest.version}:${pack.digest}`}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      disabled={openPacks.frozen || busyDomain === domain.type || !riderSupport.supported}
                      className={selected ? 'cs-pack-select-card is-selected' : 'cs-pack-select-card'}
                      onClick={() => void handleSelect(domain.type, pack)}
                      data-testid={`open-pack-card-${domain.type}-${pack.manifest.id}`}
                    >
                      <div className="cs-pack-select-card__top">
                        <strong>{name}</strong>
                        <PackSourceBadge source={pack.source} hostTrustedOfficial={pack.hostTrustedOfficial} />
                      </div>
                      <div className="cs-pack-select-card__author">
                        <span>作者：{formatPackAuthorSummary(pack.manifest)}</span>
                        <small>{pack.manifest.license}</small>
                      </div>
                      {renderPackSummaryMeta(pack, theme)}
                      <div className="cs-pack-select-card__foot">
                        <code>{pack.manifest.id}@{pack.manifest.version}</code>
                        <span>{statusLabel}</span>
                      </div>
                    </button>
                  )
                })}
              </div>
            )}

            {active && <PackAttributionDetail pack={active} compact />}
          </section>
        )
      })}
    </div>
  )
}
