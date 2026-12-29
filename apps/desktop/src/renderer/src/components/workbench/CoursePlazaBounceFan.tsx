import { useEffect, useRef, useState } from 'react'
import type { PlazaDeckItem, PlazaDeckKind } from './coursePlazaModel'
import type { GalleryScreenRect } from './CoursePlazaWebGLGallery'
import { CoursePlazaProfileSvg } from './CoursePlazaProfileSvg'

type Props = {
  items: readonly PlazaDeckItem[]
  kind: PlazaDeckKind
  lightVariant?: boolean
  spreadX?: number
  rotStep?: number
  pushDist?: number
  flyingId?: string | null
  onSelect(item: PlazaDeckItem, kind: PlazaDeckKind, rect: GalleryScreenRect): void
}

export function CoursePlazaBounceFan({
  items,
  kind,
  lightVariant = false,
  spreadX = 72,
  rotStep = 7.5,
  pushDist = 40,
  flyingId = null,
  onSelect
}: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const [hoverIdx, setHoverIdx] = useState(-1)
  const [containerWidth, setContainerWidth] = useState(360)

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const syncWidth = () => {
      if (el.clientWidth > 0) setContainerWidth(el.clientWidth)
    }
    syncWidth()
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(syncWidth)
      ro.observe(el)
      return () => ro.disconnect()
    }
    window.addEventListener('resize', syncWidth)
    return () => window.removeEventListener('resize', syncWidth)
  }, [])

  const n = items.length
  const cardEstimate = Math.min(134, Math.max(98, containerWidth * 0.34))
  const maxSpread = Math.max(28, (containerWidth - cardEstimate - 22) / Math.max(1, n - 1))
  const effectiveSpread = Math.min(spreadX, maxSpread)

  return (
    <div
      className="cp-bounce-fan"
      ref={containerRef}
      data-testid={lightVariant ? 'plaza-bounce-right' : 'plaza-bounce-left'}
    >
      {items.map((item, idx) => {
        const off = idx - (n - 1) / 2
        const baseTx = off * effectiveSpread
        const baseTy = Math.abs(off) * Math.abs(off) * 2.1
        const baseRot = off * rotStep

        const isHot = idx === hoverIdx
        const isFlying = flyingId === `${kind}:${item.id}`
        let tx = baseTx
        let ty = baseTy
        let rot = baseRot
        let sc = 1

        if (hoverIdx >= 0) {
          if (isHot) {
            rot = 0
            ty = -26
            sc = 1.1
          } else {
            tx += idx < hoverIdx ? -pushDist : pushDist
            ty += 4
          }
        }

        const label = item.shortName ?? item.name

        return (
          <button
            key={item.id}
            type="button"
            className={[
              'cp-bcard',
              'cp-bcard--pop',
              lightVariant ? 'cp-bcard--light' : '',
              isHot ? 'is-hot' : '',
              isFlying ? 'is-flying' : ''
            ]
              .filter(Boolean)
              .join(' ')}
            style={{
              '--card-accent': item.accent,
              animationDelay: `${20 + idx * 32}ms`,
              zIndex: isHot ? 45 : 10 + idx,
              transform: `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0) rotate(${rot.toFixed(1)}deg) scale(${sc})`
            } as React.CSSProperties}
            onPointerEnter={() => setHoverIdx(idx)}
            onPointerLeave={() => setHoverIdx(cur => (cur === idx ? -1 : cur))}
            onClick={e => {
              const r = e.currentTarget.getBoundingClientRect()
              onSelect(item, kind, { left: r.left, top: r.top, width: r.width, height: r.height })
            }}
            data-testid={`plaza-bounce-card-${item.id}`}
          >
            <div className="cp-bcard__glow" />
            <div className="cp-bcard__bar" />
            <div className="cp-bcard__top">
              <span>{item.num}</span>
              <span className="cp-bcard__cnt">{item.count}</span>
            </div>
            <div className="cp-bcard__name">{label}</div>
            <div className="cp-bcard__wave">
              <CoursePlazaProfileSvg steps={item.repSteps} width={140} height={40} compact showFtpLine={false} />
            </div>
          </button>
        )
      })}
    </div>
  )
}
