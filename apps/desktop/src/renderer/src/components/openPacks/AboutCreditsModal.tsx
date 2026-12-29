import { communityLabel } from '../../../../shared/buildIdentity'
import { useEffect, useState } from 'react'
import { OPEN_PACK_TYPES, type PackType } from '../../../../shared/openPacks'
import type { OpenPacksHostController } from '../../openPacks/useOpenPacksHost'
import { IconX } from '../workbench/WorkbenchIcons'
import { PackAttributionDetail } from './PackAttributionBlock'

const DOMAIN_LABELS: Readonly<Record<PackType, string>> = {
  scene: '场景 Scene 资产包',
  rider: '车手 Rider 资产包',
  skin: '皮肤 Skin 资产包',
  hud: '座舱 HUD 资产包'
}

export function AboutCreditsContent({
  openPacks,
  appVersion = '0.9.0',
  defaultNoticesExpanded = true
}: {
  openPacks: OpenPacksHostController
  appVersion?: string
  defaultNoticesExpanded?: boolean
}) {
  const [noticesOpen, setNoticesOpen] = useState(defaultNoticesExpanded)
  const allPacks = openPacks.loaded.allVerified
  const rawNotices = openPacks.thirdPartyNoticesText
  const noticesLoaded = rawNotices.trim().length > 0
  const noticesByteLength = noticesLoaded ? new TextEncoder().encode(rawNotices).byteLength : 0
  const noticesText = noticesLoaded
    ? rawNotices
    : '未加载到 open-packs/THIRD_PARTY_NOTICES.generated.txt，请先运行示范包准备流程。'

  return (
    <div className="cs-about-credits" data-testid="about-credits-view">
      <section className="wb-settings-card cs-about-hero-card">
        <div className="wb-settings-card__head">
          <div>
            <h3>CycleStop · 开放资产与贡献者致谢</h3>
            {communityLabel && <p>{communityLabel}</p>}
            <p className="wb-settings-hint">
              CycleStop v{appVersion} · 运行模式：{openPacks.mode === 'demo' ? '公开示范模式 (demo)' : '官方模式 (official)'} · 联系入口：support@cyclestop.cn
            </p>
          </div>
          <span className="wb-settings-pill wb-settings-pill--ok">Apache-2.0 规范</span>
        </div>
        <p className="cs-about-lead">
          以下署名与权利声明全部直接读取自经宿主校验通过的资产包原始 <code>manifest.json</code>，原样保留作者、贡献者、贡献说明、许可协议与外链信息，绝不覆盖或剥离原作者署名。
        </p>
      </section>

      {OPEN_PACK_TYPES.map(domain => {
        const domainPacks = allPacks.filter(p => p.type === domain)
        return (
          <section
            key={domain}
            className="wb-settings-card cs-about-domain-section"
            data-testid={`about-credits-domain-${domain}`}
          >
            <div className="wb-settings-card__head">
              <h3>{DOMAIN_LABELS[domain]}</h3>
              <span className="wb-settings-scope">{domainPacks.length} 项</span>
            </div>
            {domainPacks.length === 0 ? (
              <p className="wb-settings-hint">当前未加载该域开放资产包。</p>
            ) : (
              <div className="cs-about-pack-list">
                {domainPacks.map(pack => (
                  <PackAttributionDetail
                    key={`${pack.source}:${pack.manifest.id}:${pack.manifest.version}:${pack.digest}`}
                    pack={pack}
                  />
                ))}
              </div>
            )}
          </section>
        )
      })}

      <section className="wb-settings-card cs-about-notices-card" data-testid="third-party-notices-section">
        <div className="wb-settings-card__head">
          <div>
            <h3>第三方许可与声明（THIRD_PARTY_NOTICES）</h3>
            <p className="wb-settings-hint" data-testid="third-party-notices-meta">
              来源：{openPacks.thirdPartyNoticesSource ?? 'open-packs/THIRD_PARTY_NOTICES.generated.txt'}
              {noticesLoaded ? ` · 原始全文 ${(noticesByteLength / 1024).toFixed(1)} KB（${noticesByteLength.toLocaleString('en-US')} 字节）` : ' · 未加载'}
            </p>
          </div>
          <button
            type="button"
            className="wb-btn-sm"
            aria-expanded={noticesOpen}
            onClick={() => setNoticesOpen(v => !v)}
            data-testid="toggle-third-party-notices-btn"
          >
            {noticesOpen ? '收起正文' : '展开第三方声明正文'}
          </button>
        </div>
        {noticesOpen && (
          <pre
            className="cs-about-notices-pre"
            tabIndex={0}
            aria-label="第三方许可与声明全文"
            data-testid="third-party-notices-body"
          >
            {noticesText}
          </pre>
        )}
      </section>
    </div>
  )
}

export function AboutCreditsModal({
  open,
  openPacks,
  appVersion = '0.9.0',
  onClose
}: {
  open: boolean
  openPacks: OpenPacksHostController
  appVersion?: string
  onClose(): void
}) {
  useEffect(() => {
    if (!open || typeof window === 'undefined') return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  if (!open) return null

  return (
    <div
      className="wb-modal-overlay cs-about-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="about-credits-modal-title"
      data-testid="about-credits-modal"
      onClick={onClose}
    >
      <div className="cs-about-modal" onClick={e => e.stopPropagation()}>
        <header className="wb-settings-modal__head">
          <h2 id="about-credits-modal-title">关于、致谢与第三方许可</h2>
          <button
            type="button"
            className="wb-icon-btn"
            onClick={onClose}
            aria-label="关闭关于与致谢"
            data-testid="about-credits-close"
          >
            <IconX size={15} />
          </button>
        </header>
        <div className="cs-about-modal__body">
          <AboutCreditsContent openPacks={openPacks} appVersion={appVersion} defaultNoticesExpanded />
        </div>
      </div>
    </div>
  )
}
