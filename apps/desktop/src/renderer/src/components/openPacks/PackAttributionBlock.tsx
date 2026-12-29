import {
  formatPackAuthorSummary,
  getLocalizedPackName,
  isSafeHttpsUrl,
  type PackSource,
  type VerifiedPack
} from '../../../../shared/openPacks'
import { openPackAttributionUrl } from '../../openPacks/virtualOpenPacks'

export function packSourceBadgeLabel(source: PackSource, hostTrustedOfficial: boolean): {
  label: string
  tone: 'demo' | 'local' | 'official'
} {
  if (source === 'official' && hostTrustedOfficial) {
    return { label: '官方精选', tone: 'official' }
  }
  if (source === 'local') {
    return { label: '社区本地', tone: 'local' }
  }
  return { label: '内置示范', tone: 'demo' }
}

export function PackSourceBadge({
  source,
  hostTrustedOfficial
}: {
  source: PackSource
  hostTrustedOfficial: boolean
}) {
  const meta = packSourceBadgeLabel(source, hostTrustedOfficial)
  return (
    <span
      className={`cs-pack-source-badge cs-pack-source-badge--${meta.tone}`}
      data-pack-source={meta.tone}
    >
      {meta.label}
    </span>
  )
}

export function PackCardAttributionRow({ pack }: { pack: VerifiedPack }) {
  return (
    <div className="cs-pack-card-attr" data-testid={`pack-card-attr-${pack.manifest.id}`}>
      <span className="cs-pack-card-attr__author" title={pack.manifest.author.name}>
        作者：{formatPackAuthorSummary(pack.manifest)}
      </span>
      <span className="cs-pack-card-attr__license">{pack.manifest.license}</span>
      <PackSourceBadge source={pack.source} hostTrustedOfficial={pack.hostTrustedOfficial} />
    </div>
  )
}

function SafeExternalLink({
  href,
  label,
  onOpenUrl
}: {
  href?: string
  label: string
  onOpenUrl?: (url: string) => void
}) {
  if (!href || !isSafeHttpsUrl(href)) return null
  return (
    <button
      type="button"
      className="cs-pack-ext-link"
      onClick={e => {
        e.stopPropagation()
        if (onOpenUrl) onOpenUrl(href)
        else void openPackAttributionUrl(href)
      }}
      title={href}
    >
      {label} ↗
    </button>
  )
}

export function PackAttributionDetail({
  pack,
  compact = false,
  onOpenUrl
}: {
  pack: VerifiedPack
  compact?: boolean
  onOpenUrl?: (url: string) => void
}) {
  const { manifest } = pack
  const title = getLocalizedPackName(manifest.name, manifest.id)
  const primaryHomepage = manifest.author.homepage ?? manifest.homepage
  const primaryRepo = manifest.author.repository ?? manifest.repository

  return (
    <section
      className={compact ? 'cs-pack-attr-detail cs-pack-attr-detail--compact' : 'cs-pack-attr-detail'}
      aria-label={`${title} 署名与许可信息`}
      data-testid={`pack-attribution-${manifest.id}`}
    >
      <div className="cs-pack-attr-detail__head">
        <div className="cs-pack-attr-detail__title-row">
          <strong>{title}</strong>
          <span className="cs-pack-attr-detail__ver">v{manifest.version}</span>
          <PackSourceBadge source={pack.source} hostTrustedOfficial={pack.hostTrustedOfficial} />
        </div>
        <span className="cs-pack-attr-detail__license-pill">{manifest.license}</span>
      </div>

      <dl className="cs-pack-attr-detail__grid">
        <div>
          <dt>作者</dt>
          <dd>
            <span>{manifest.author.name}</span>
            {manifest.author.role && <small>（{manifest.author.role}）</small>}
            <SafeExternalLink href={primaryHomepage} label="主页" onOpenUrl={onOpenUrl} />
            <SafeExternalLink href={primaryRepo} label="仓库" onOpenUrl={onOpenUrl} />
          </dd>
        </div>

        {manifest.contributors.length > 0 && (
          <div>
            <dt>贡献者</dt>
            <dd className="cs-pack-attr-detail__contributors">
              {manifest.contributors.map((c, idx) => (
                <span key={`${c.id ?? c.name}-${idx}`} className="cs-pack-contributor-chip">
                  <strong>{c.name}</strong>
                  <small>· {c.role}</small>
                  {c.contributionNote && <em>（{c.contributionNote}）</em>}
                  <SafeExternalLink href={c.homepage} label="主页" onOpenUrl={onOpenUrl} />
                  <SafeExternalLink href={c.repository} label="仓库" onOpenUrl={onOpenUrl} />
                </span>
              ))}
            </dd>
          </div>
        )}

        {manifest.contributionNote && (
          <div>
            <dt>贡献说明</dt>
            <dd>{manifest.contributionNote}</dd>
          </div>
        )}

        <div>
          <dt>权利声明</dt>
          <dd className="cs-pack-attr-detail__rights">
            {manifest.rights.map(r => (
              <div key={r.id} className="cs-pack-rights-row">
                <span>
                  {r.holder} · {r.license} · {r.source}
                </span>
                {r.attributionText && <small>{r.attributionText}</small>}
              </div>
            ))}
          </dd>
        </div>
      </dl>
    </section>
  )
}
