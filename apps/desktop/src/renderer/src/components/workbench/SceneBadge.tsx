import { getSceneBadge } from '../../assets/design-v2/sceneVisualRegistry'

export type BadgeDisplayVariant = 'card' | 'medal'

export function SceneBadge({
  sceneId,
  size = 58,
  variant = 'card',
  stamped = false,
  locked = false
}: {
  sceneId: string
  size?: number
  variant?: BadgeDisplayVariant
  stamped?: boolean
  locked?: boolean
}) {
  const media = getSceneBadge(sceneId)
  const isMedal = variant === 'medal'
  const useMedalAsset = isMedal || size > 80
  const webpSrc = useMedalAsset ? media.medalWebp : media.cardWebp
  const pngFallback = useMedalAsset ? media.medalPng : media.cardPng
  const fullLabel = `${media.label} · ${media.topInscription}`

  const classNames = ['wb-badge']
  if (locked) {
    classNames.push('wb-badge--locked')
  } else if (isMedal) {
    classNames.push('wb-badge--medal')
  } else {
    classNames.push('wb-badge--card')
    if (stamped) classNames.push('wb-badge--stamped')
  }

  return (
    <picture
      className={classNames.join(' ')}
      style={{ width: `${size}px`, height: `${size}px` }}
      title={locked ? `完赛即可解锁「${fullLabel}」完赛勋章` : `已获「${fullLabel}」完赛勋章`}
      data-testid={`scene-badge-${sceneId}`}
    >
      <source srcSet={webpSrc} type="image/webp" />
      <img
        className="wb-badge__img"
        src={pngFallback}
        alt={fullLabel}
        width={size}
        height={size}
        loading={isMedal ? 'eager' : 'lazy'}
        decoding="async"
        draggable={false}
      />
    </picture>
  )
}
