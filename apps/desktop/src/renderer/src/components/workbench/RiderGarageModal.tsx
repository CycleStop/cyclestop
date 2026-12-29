import { useEffect, useState } from 'react'
import {
  DEFAULT_RIDER_APPEARANCE,
  RIDER_BIKE_SHORT_LABELS,
  RIDER_BIKE_SWATCHES,
  RIDER_KIT_SHORT_LABELS,
  RIDER_KIT_SWATCHES,
  createRandomRiderAppearance,
  formatRiderAppearanceSummary,
  resolveRiderAppearancePreference,
  riderAppearanceEqual,
  type RiderAppearancePreference,
  type RiderBikeModelId,
  type RiderBodyProfileId,
  type RiderHelmetId,
  type RiderKitId,
  type RiderLensId,
  type RiderShoeId,
  type RiderSockTone
} from '../../../../shared/riderAppearance'
import {
  formatPackAuthorSummary,
  getLocalizedPackName,
  packSelectionKeyEquals
} from '../../../../shared/openPacks'
import type { OpenPacksHostController } from '../../openPacks/useOpenPacksHost'
import {
  checkRiderPackDesktop3dSupport,
  resolveDesktopRiderPackSelection
} from '../../openPacks/riderPackSelection'
import type { DesktopTheme } from '../../styles/theme'
import type { useAccountFacts } from '../accountFacts'
import { PackAttributionDetail, PackSourceBadge } from '../openPacks/PackAttributionBlock'
import { RiderAppearancePreviewCanvas } from './RiderAppearancePreviewCanvas'
import { IconBike, IconCheck, IconEdit, IconRefresh, IconX } from './WorkbenchIcons'

type BodyOption = {
  readonly id: RiderBodyProfileId
  readonly title: string
  readonly meta: string
  readonly hairHint: string
}

const MALE_BODY_OPTIONS: readonly BodyOption[] = [
  { id: 'm1-climber', title: '男 · 爬坡', meta: '172cm · 58kg', hairHint: '短发' },
  { id: 'm2-standard', title: '男 · 标准', meta: '178cm · 70kg', hairHint: '短发' },
  { id: 'm3-sprinter', title: '男 · 冲刺', meta: '184cm · 84kg', hairHint: '短发' }
]

const FEMALE_BODY_OPTIONS: readonly BodyOption[] = [
  { id: 'f1-climber', title: '女 · 纤细', meta: '160cm · 48kg', hairHint: '黑马尾' },
  { id: 'f2-athletic', title: '女 · 运动', meta: '167cm · 56kg', hairHint: '棕低马尾' },
  { id: 'f3-tall', title: '女 · 高挑', meta: '174cm · 64kg', hairHint: '深麻花辫' }
]

type BikeOption = {
  readonly id: RiderBikeModelId
  readonly tag: string
}

const BIKE_OPTIONS: readonly BikeOption[] = [
  { id: 'aero-ssr-lite', tag: '62mm 深框 · 外置舵管' },
  { id: 'climbing-feather-sl', tag: '35mm 爬坡轮 · 轻量' },
  { id: 'endurance-roubaix-gt', tag: '42mm 耐力 · 复古棕边胎' },
  { id: 'pacer-cyan-aero', tag: '54mm 深框 · 电光青涂装' }
]

const DEMO_BIKE_LABELS: Readonly<Record<RiderBikeModelId, string>> = {
  'aero-ssr-lite': '基础气动车架',
  'climbing-feather-sl': '基础爬坡车架',
  'endurance-roubaix-gt': '基础耐力车架',
  'pacer-cyan-aero': '基础配速车架'
}

const DEMO_BIKE_TAGS: Readonly<Record<RiderBikeModelId, string>> = {
  'aero-ssr-lite': '程序化深框几何',
  'climbing-feather-sl': '程序化轻量几何',
  'endurance-roubaix-gt': '程序化耐力几何',
  'pacer-cyan-aero': '程序化高对比配色'
}

const DEMO_KIT_LABELS: Readonly<Record<RiderKitId, string>> = {
  'c2-white': '纯白素色',
  'pacer-cyan': '电光青素色',
  'team-navy': '深海蓝素色',
  'terracotta-red': '赤陶红素色',
  'pine-green': '松林绿素色',
  'sunset-orange': '落日橙素色'
}

const KIT_OPTIONS: readonly RiderKitId[] = [
  'c2-white',
  'pacer-cyan',
  'team-navy',
  'terracotta-red',
  'pine-green',
  'sunset-orange'
]

const HELMET_OPTIONS: ReadonlyArray<{ id: RiderHelmetId; label: string }> = [
  { id: 'white', label: '珍珠白' },
  { id: 'black', label: '哑光炭黑' },
  { id: 'pacer-cyan', label: '黑青气动' }
]

const LENS_OPTIONS: ReadonlyArray<{ id: RiderLensId; label: string; dot: string }> = [
  { id: 'dark-smoke', label: '深烟灰', dot: '#314242' },
  { id: 'iridium-cyan', label: '电光青', dot: '#18B8D4' },
  { id: 'amber-gold', label: '琥珀金', dot: '#C99238' }
]

const SHOE_OPTIONS: ReadonlyArray<{ id: RiderShoeId; label: string }> = [
  { id: 'white', label: '经典白' },
  { id: 'black', label: '哑光黑' }
]

const SOCK_OPTIONS: ReadonlyArray<{ id: RiderSockTone; label: string }> = [
  { id: 'white', label: '经典白' },
  { id: 'dark', label: '曜石黑' }
]

export type RiderGarageModalProps = {
  account: ReturnType<typeof useAccountFacts>
  openPacks?: OpenPacksHostController
  theme?: DesktopTheme
  online?: boolean
  escapeDisabled?: boolean
  onOpenNicknameEdit?: () => void
  onClose(): void
}

export function RiderGarageModal({
  account,
  openPacks,
  theme = 'light',
  online = true,
  escapeDisabled = false,
  onOpenNicknameEdit,
  onClose
}: RiderGarageModalProps) {
  const persisted = resolveRiderAppearancePreference(account.preferences.riderAppearance)
  const [draft, setDraft] = useState<RiderAppearancePreference>(persisted)
  const [saving, setSaving] = useState(false)
  const [savedNotice, setSavedNotice] = useState<string | null>(null)
  const [errorNotice, setErrorNotice] = useState<string | null>(null)

  useEffect(() => {
    if (escapeDisabled) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [escapeDisabled, onClose])

  const updateDraft = (patch: Partial<RiderAppearancePreference>) => {
    setDraft(prev => ({ ...prev, ...patch }))
    setSavedNotice(null)
    setErrorNotice(null)
  }

  const handleRandomize = () => {
    setDraft(prev => createRandomRiderAppearance(undefined, prev))
    setSavedNotice(null)
    setErrorNotice(null)
  }

  const handleResetDefault = () => {
    setDraft(DEFAULT_RIDER_APPEARANCE)
    setSavedNotice(null)
    setErrorNotice(null)
  }

  const handleSave = async () => {
    setSaving(true)
    setSavedNotice(null)
    setErrorNotice(null)
    try {
      await account.updatePreferences({ riderAppearance: draft })
      setSavedNotice('已保存形象与战车，将在 3D 骑行中生效')
    } catch {
      setErrorNotice('保存形象未能完成，请重试。')
    } finally {
      setSaving(false)
    }
  }

  const isDefault = riderAppearanceEqual(draft, DEFAULT_RIDER_APPEARANCE)
  const hasUnsavedChanges = !riderAppearanceEqual(draft, persisted)
  const isReady = account.identity.status === 'ready'
  const riderDisplayName = isReady
    ? account.identity.user?.nickname || 'CycleStop 骑手'
    : account.identity.offlineAccountHint?.nickname || '本地骑手'
  const riderInitial = Array.from(riderDisplayName.trim())[0]?.toUpperCase() || 'C'
  const canEditNickname = Boolean(isReady && online && onOpenNicknameEdit)
  const riderPackRuntime = openPacks
    ? resolveDesktopRiderPackSelection({
        mode: openPacks.mode,
        selectedPack: openPacks.selections.rider,
        explicitlySelected: Boolean(openPacks.persistedSelections.rider)
      })
    : null
  const isDemoMode = openPacks?.mode === 'demo'
  const activeRiderBoneCount = openPacks?.selections.rider?.entry.bones.length ?? 20
  const bodyLabel =
    [...MALE_BODY_OPTIONS, ...FEMALE_BODY_OPTIONS].find(b => b.id === draft.bodyProfileId)?.title ?? '男 · 标准'
  const subtitleText = isDemoMode
    ? `${bodyLabel} · ${DEMO_BIKE_LABELS[draft.bikeModelId]} · ${DEMO_KIT_LABELS[draft.kitId]}`
    : `${formatRiderAppearanceSummary(draft)} · ${RIDER_KIT_SHORT_LABELS[draft.kitId]}`

  return (
    <div
      className="wb-modal-overlay wb-modal-overlay--garage"
      role="dialog"
      aria-modal="true"
      aria-labelledby="rider-garage-title"
      data-testid="rider-garage-modal"
      onClick={onClose}
    >
      <div className="wb-garage-modal" onClick={e => e.stopPropagation()}>
        <header className="wb-garage-modal__head">
          <div className="wb-garage-modal__title-wrap">
            <span className="wb-garage-modal__icon" aria-hidden="true">
              <IconBike size={16} />
            </span>
            <div>
              <h2 id="rider-garage-title">我的形象与战车</h2>
              <p className="wb-garage-modal__subtitle">
                当前配置：{subtitleText}
              </p>
            </div>
          </div>
          <div className="wb-garage-modal__head-right">
            <div className="wb-garage-rider-pill" data-testid="garage-rider-identity">
              <span className="wb-garage-rider-pill__avatar" aria-hidden="true">{riderInitial}</span>
              <span className="wb-garage-rider-pill__name" data-testid="garage-rider-nickname">
                {riderDisplayName}
              </span>
              {onOpenNicknameEdit && (
                <button
                  type="button"
                  className="wb-garage-rider-pill__edit"
                  disabled={!canEditNickname}
                  onClick={onOpenNicknameEdit}
                  title={!isReady ? '登录 CycleStop 账号后可修改昵称' : !online ? '离线暂不可用' : '修改车手昵称'}
                  data-testid="garage-edit-nickname"
                >
                  <IconEdit size={12} />
                  <span>修改昵称</span>
                </button>
              )}
            </div>
            <button
              type="button"
              className="wb-icon-btn"
              onClick={onClose}
              aria-label="关闭我的形象与战车"
              data-testid="rider-garage-close"
            >
              <IconX size={15} />
            </button>
          </div>
        </header>

        <div className="wb-garage-modal__body">
          <section className="wb-garage-modal__preview" aria-label="3D 车手与战车实时预览">
            <RiderAppearancePreviewCanvas
              appearance={draft}
              riderPack={riderPackRuntime?.selection ?? undefined}
              theme={theme}
            />
            <div className="wb-garage-preview-meta">
              <span className="wb-garage-preview-badge">
                {isDemoMode ? '程序化几何预览 · 宿主实时驱动' : '所见即所得 · 6-DC 轻量化实车'}
              </span>
              <span className="wb-garage-preview-tip">
                {isDemoMode ? '同场配速兔子采用独立中性几何配色区分' : '同场领骑兔子将自动避开你的队服涂装'}
              </span>
            </div>
          </section>

          <section className="wb-garage-modal__controls" aria-label="形象与装备选择">
            {openPacks && openPacks.loaded.riders.list().length > 0 && (
              <div className="wb-garage-section cs-garage-open-pack-section" data-testid="garage-rider-packs-section">
                <div className="wb-garage-section__head">
                  <h3>车手资产包（Rider Pack）</h3>
                  <span>{openPacks.loaded.riders.list().length} 个已校验包 · 署名来自 manifest</span>
                </div>
                {openPacks.frozen && (
                  <p className="cs-pack-freeze-banner" role="status">
                    骑行进行中已冻结车手资产包切换。
                  </p>
                )}
                {riderPackRuntime?.unsupportedReason && (
                  <p className="cs-pack-freeze-banner" role="status" data-testid="garage-rider-pack-unsupported">
                    {riderPackRuntime.unsupportedReason}
                  </p>
                )}
                <div className="cs-pack-card-grid" role="radiogroup" aria-label="车手资产包选择">
                  {openPacks.loaded.riders.list().map(pack => {
                    const support = checkRiderPackDesktop3dSupport(pack)
                    const active =
                      support.supported &&
                      Boolean(riderPackRuntime?.activePack) &&
                      packSelectionKeyEquals(riderPackRuntime!.activePack!.key, pack.key)
                    return (
                      <button
                        key={`${pack.source}:${pack.manifest.id}:${pack.manifest.version}:${pack.digest}`}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        disabled={openPacks.frozen || !support.supported}
                        className={active ? 'cs-pack-select-card is-selected' : 'cs-pack-select-card'}
                        onClick={() => {
                          if (support.supported) void openPacks.selectPack('rider', pack.key)
                        }}
                        data-testid={`garage-rider-pack-${pack.manifest.id}`}
                      >
                        <div className="cs-pack-select-card__top">
                          <strong>{getLocalizedPackName(pack.manifest.name, pack.manifest.id)}</strong>
                          <PackSourceBadge source={pack.source} hostTrustedOfficial={pack.hostTrustedOfficial} />
                        </div>
                        <div className="cs-pack-select-card__author">
                          <span>作者：{formatPackAuthorSummary(pack.manifest)}</span>
                          <small>{pack.manifest.license}</small>
                        </div>
                        <div className="cs-pack-spec-row">
                          <span>{pack.entry.bones.length} 骨骼 · {pack.entry.lods.length} 级 LOD</span>
                          <span>{support.supported ? '宿主传动' : '暂不支持渲染'}</span>
                        </div>
                      </button>
                    )
                  })}
                </div>
                {openPacks.selections.rider && (
                  <PackAttributionDetail pack={openPacks.selections.rider} compact />
                )}
              </div>
            )}

            {/* 1. Gender & Body Type */}
            <div className="wb-garage-section">
              <div className="wb-garage-section__head">
                <h3>性别与体型</h3>
                <span>
                  {isDemoMode
                    ? `6 种身形 · 实时 ${activeRiderBoneCount} 骨骼 IK 适配`
                    : '6 种身形 · 实时 21 骨骼 IK 适配'}
                </span>
              </div>
              <div className="wb-garage-body-groups">
                <div className="wb-garage-body-row" role="radiogroup" aria-label="男性体型">
                  {MALE_BODY_OPTIONS.map(opt => {
                    const active = draft.bodyProfileId === opt.id
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        className={active ? 'wb-garage-card is-selected' : 'wb-garage-card'}
                        onClick={() => updateDraft({ bodyProfileId: opt.id })}
                        data-testid={`garage-body-${opt.id}`}
                      >
                        <strong>{opt.title}</strong>
                        <span>{opt.meta}</span>
                      </button>
                    )
                  })}
                </div>
                <div className="wb-garage-body-row" role="radiogroup" aria-label="女性体型">
                  {FEMALE_BODY_OPTIONS.map(opt => {
                    const active = draft.bodyProfileId === opt.id
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        className={active ? 'wb-garage-card is-selected' : 'wb-garage-card'}
                        onClick={() => updateDraft({ bodyProfileId: opt.id })}
                        data-testid={`garage-body-${opt.id}`}
                      >
                        <strong>{opt.title}</strong>
                        <span>{opt.meta} · {opt.hairHint}</span>
                      </button>
                    )
                  })}
                </div>
              </div>
            </div>

            {/* 2. Road Bikes */}
            <div className="wb-garage-section">
              <div className="wb-garage-section__head">
                <h3>{isDemoMode ? '几何车架' : '公路战车'}</h3>
                <span>{isDemoMode ? '4 款程序化基础车架' : '4 款 CycleStop 车型'}</span>
              </div>
              <div className="wb-garage-bike-grid" role="radiogroup" aria-label="公路战车选择">
                {BIKE_OPTIONS.map(bike => {
                  const active = draft.bikeModelId === bike.id
                  const [c1, c2] = RIDER_BIKE_SWATCHES[bike.id]
                  return (
                    <button
                      key={bike.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      className={active ? 'wb-garage-bike-card is-selected' : 'wb-garage-bike-card'}
                      onClick={() => updateDraft({ bikeModelId: bike.id })}
                      data-testid={`garage-bike-${bike.id}`}
                    >
                      <span className="wb-garage-swatch" aria-hidden="true">
                        <i style={{ background: c1 }} />
                        <i style={{ background: c2 }} />
                      </span>
                      <span className="wb-garage-bike-card__text">
                        <strong>{isDemoMode ? DEMO_BIKE_LABELS[bike.id] : RIDER_BIKE_SHORT_LABELS[bike.id]}</strong>
                        <small>{isDemoMode ? DEMO_BIKE_TAGS[bike.id] : bike.tag}</small>
                      </span>
                    </button>
                  )
                })}
              </div>
            </div>

            {/* 3. Peloton Kits */}
            <div className="wb-garage-section">
              <div className="wb-garage-section__head">
                <h3>{isDemoMode ? '骑行服配色' : '队服涂装'}</h3>
                <span>{isDemoMode ? '6 组中性素色方案' : '6 套哑光实感莱卡涂装'}</span>
              </div>
              <div className="wb-garage-kit-grid" role="radiogroup" aria-label="队服涂装选择">
                {KIT_OPTIONS.map(kitId => {
                  const active = draft.kitId === kitId
                  const [primary, secondary] = RIDER_KIT_SWATCHES[kitId]
                  return (
                    <button
                      key={kitId}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      className={active ? 'wb-garage-kit-chip is-selected' : 'wb-garage-kit-chip'}
                      onClick={() => updateDraft({ kitId })}
                      data-testid={`garage-kit-${kitId}`}
                    >
                      <span className="wb-garage-swatch wb-garage-swatch--sm" aria-hidden="true">
                        <i style={{ background: primary }} />
                        <i style={{ background: secondary }} />
                      </span>
                      <span>{isDemoMode ? DEMO_KIT_LABELS[kitId] : RIDER_KIT_SHORT_LABELS[kitId]}</span>
                    </button>
                  )
                })}
              </div>
            </div>

            {/* 4. Helmet / Lens / Shoe / Sock */}
            <div className="wb-garage-section">
              <div className="wb-garage-section__head">
                <h3>头盔与穿戴细节</h3>
              </div>
              <div className="wb-garage-accessories">
                <div className="wb-garage-pill-row">
                  <span className="wb-garage-pill-label">头盔</span>
                  <div className="wb-garage-pills" role="radiogroup" aria-label="头盔款式">
                    {HELMET_OPTIONS.map(opt => (
                      <button
                        key={opt.id}
                        type="button"
                        role="radio"
                        aria-checked={draft.helmetId === opt.id}
                        className={draft.helmetId === opt.id ? 'wb-garage-pill is-selected' : 'wb-garage-pill'}
                        onClick={() => updateDraft({ helmetId: opt.id })}
                        data-testid={`garage-helmet-${opt.id}`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="wb-garage-pill-row">
                  <span className="wb-garage-pill-label">风镜</span>
                  <div className="wb-garage-pills" role="radiogroup" aria-label="风镜镜片">
                    {LENS_OPTIONS.map(opt => (
                      <button
                        key={opt.id}
                        type="button"
                        role="radio"
                        aria-checked={draft.lensId === opt.id}
                        className={draft.lensId === opt.id ? 'wb-garage-pill is-selected' : 'wb-garage-pill'}
                        onClick={() => updateDraft({ lensId: opt.id })}
                        data-testid={`garage-lens-${opt.id}`}
                      >
                        <i className="wb-garage-dot" style={{ background: opt.dot }} aria-hidden="true" />
                        <span>{opt.label}</span>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="wb-garage-pill-row wb-garage-pill-row--split">
                  <div className="wb-garage-pill-group">
                    <span className="wb-garage-pill-label">锁鞋</span>
                    <div className="wb-garage-pills" role="radiogroup" aria-label="锁鞋颜色">
                      {SHOE_OPTIONS.map(opt => (
                        <button
                          key={opt.id}
                          type="button"
                          role="radio"
                          aria-checked={draft.shoeId === opt.id}
                          className={draft.shoeId === opt.id ? 'wb-garage-pill is-selected' : 'wb-garage-pill'}
                          onClick={() => updateDraft({ shoeId: opt.id })}
                          data-testid={`garage-shoe-${opt.id}`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="wb-garage-pill-group">
                    <span className="wb-garage-pill-label">骑行袜</span>
                    <div className="wb-garage-pills" role="radiogroup" aria-label="骑行袜颜色">
                      {SOCK_OPTIONS.map(opt => (
                        <button
                          key={opt.id}
                          type="button"
                          role="radio"
                          aria-checked={draft.sockTone === opt.id}
                          className={draft.sockTone === opt.id ? 'wb-garage-pill is-selected' : 'wb-garage-pill'}
                          onClick={() => updateDraft({ sockTone: opt.id })}
                          data-testid={`garage-sock-${opt.id}`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </section>
        </div>

        <footer className="wb-garage-modal__foot">
          <div className="wb-garage-modal__foot-left">
            <button
              type="button"
              className="wb-btn-sm"
              onClick={handleRandomize}
              disabled={saving}
              data-testid="garage-randomize-btn"
            >
              <IconRefresh size={13} />
              <span>随机搭配</span>
            </button>
            <button
              type="button"
              className="wb-btn-sm"
              onClick={handleResetDefault}
              disabled={saving || isDefault}
              data-testid="garage-reset-btn"
            >
              恢复默认
            </button>
            {savedNotice && (
              <span className="wb-garage-status wb-garage-status--ok" role="status" data-testid="garage-save-status">
                <IconCheck size={13} />
                <span>{savedNotice}</span>
              </span>
            )}
            {errorNotice && (
              <span className="wb-garage-status wb-garage-status--err" role="alert" data-testid="garage-save-error">
                {errorNotice}
              </span>
            )}
          </div>

          <div className="wb-garage-modal__foot-right">
            <button
              type="button"
              className="wb-btn-sm"
              onClick={onClose}
              disabled={saving}
              data-testid="garage-cancel-btn"
            >
              {savedNotice && !hasUnsavedChanges ? '完成' : '取消'}
            </button>
            <button
              type="button"
              className="wb-garage-save-btn"
              onClick={() => void handleSave()}
              disabled={saving}
              data-testid="garage-save-btn"
            >
              <IconCheck size={14} />
              <span>{saving ? '保存中…' : '保存形象'}</span>
            </button>
          </div>
        </footer>
      </div>
    </div>
  )
}
