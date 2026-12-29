import { useEffect, useRef, useState } from 'react'
import { ChannelGlyph } from './LeftRailShell'
import type { PrimaryChannelId } from './workbenchTypes'

type RadialNodeConfig = {
  readonly id: PrimaryChannelId
  readonly label: string
  readonly angle: number
  readonly captureMin: number
  readonly captureMax: number
  readonly segStart: number
  readonly segEnd: number
}

// Authoritative D1 geometry: R=205px, 172°→98° (14.8° step), chord >= 52.8px, 0 clip
export const RADIAL_D1_RADIUS = 205
export const RADIAL_D1_NODES: ReadonlyArray<RadialNodeConfig> = [
  { id: 'today', label: '今日', angle: 172.0, captureMin: 164.6, captureMax: 210, segStart: 165.4, segEnd: 176.6 },
  { id: 'courses', label: '课程', angle: 157.2, captureMin: 149.8, captureMax: 164.6, segStart: 151.1, segEnd: 162.3 },
  { id: 'segments', label: '赛段', angle: 142.4, captureMin: 135.0, captureMax: 149.8, segStart: 136.8, segEnd: 148.0 },
  { id: 'calendar', label: '日历', angle: 127.6, captureMin: 120.2, captureMax: 135.0, segStart: 122.5, segEnd: 133.7 },
  { id: 'activities', label: '活动', angle: 112.8, captureMin: 105.4, captureMax: 120.2, segStart: 108.2, segEnd: 119.4 },
  { id: 'performance', label: '功率', angle: 98.0, captureMin: 55, captureMax: 105.4, segStart: 93.9, segEnd: 105.1 }
]

export function polarToScreen(deg: number, r: number, cx = 0, cy = 0): { x: number; y: number } {
  const rad = (deg * Math.PI) / 180
  return { x: cx + Math.cos(rad) * r, y: cy - Math.sin(rad) * r }
}

function quarterArcPath(cx: number, cy: number, r: number, startDeg: number, endDeg: number): string {
  const p1 = polarToScreen(startDeg, r, cx, cy)
  const p2 = polarToScreen(endDeg, r, cx, cy)
  return `M ${p1.x.toFixed(2)} ${p1.y.toFixed(2)} A ${r.toFixed(2)} ${r.toFixed(2)} 0 0 0 ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`
}

export function RadialFabD1({
  activeChannel,
  hidden,
  onSelectChannel
}: {
  activeChannel: PrimaryChannelId
  hidden: boolean
  onSelectChannel(channel: PrimaryChannelId): void
}) {
  const [radialState, setRadialState] = useState<'idle' | 'dragging' | 'locked'>('idle')
  const [hoveredChannel, setHoveredChannel] = useState<PrimaryChannelId | null>(null)
  const hoveredChannelRef = useRef<PrimaryChannelId | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const originRef = useRef<HTMLDivElement>(null)
  const dragStartRef = useRef<{
    pointerId: number
    x: number
    y: number
    cx: number
    cy: number
    time: number
    wasLocked: boolean
  } | null>(null)

  const updateHoveredChannel = (next: PrimaryChannelId | null) => {
    hoveredChannelRef.current = next
    setHoveredChannel(next)
  }

  // Synchronize inert attribute & close radial whenever any overlay/sheet/modal opens
  useEffect(() => {
    if (hidden) {
      setRadialState('idle')
      updateHoveredChannel(null)
      dragStartRef.current = null
    }
    const el = rootRef.current as (HTMLDivElement & { inert?: boolean }) | null
    if (el && 'inert' in el) {
      el.inert = hidden
    }
  }, [hidden])

  useEffect(() => {
    if (radialState !== 'locked') return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setRadialState('idle')
        updateHoveredChannel(null)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [radialState])

  const activeNode = RADIAL_D1_NODES.find(n => n.id === activeChannel) ?? RADIAL_D1_NODES[0]!
  const highlightId = hoveredChannel ?? activeChannel
  const highlightNode = RADIAL_D1_NODES.find(n => n.id === highlightId) ?? activeNode

  const handlePointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (hidden) return
    if (e.pointerType === 'mouse' && e.button !== 0) return
    e.preventDefault()
    e.currentTarget.setPointerCapture?.(e.pointerId)
    const originRect = originRef.current?.getBoundingClientRect()
    dragStartRef.current = {
      pointerId: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      cx: originRect?.left ?? e.clientX,
      cy: originRect?.top ?? e.clientY,
      time: performance.now(),
      wasLocked: radialState === 'locked'
    }
    updateHoveredChannel(null)
    if (radialState === 'idle') {
      setRadialState('dragging')
    }
  }

  const handlePointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const start = dragStartRef.current
    if (!start || e.pointerId !== start.pointerId) return
    const dx = e.clientX - start.cx
    const dy = e.clientY - start.cy
    const dist = Math.hypot(dx, dy)
    if (dist > 12 && radialState !== 'dragging') {
      setRadialState('dragging')
    }
    if (dist < 62) {
      if (hoveredChannelRef.current !== null) updateHoveredChannel(null)
      return
    }
    let deg = (Math.atan2(-dy, dx) * 180) / Math.PI
    if (deg < 0) deg += 360
    const match = RADIAL_D1_NODES.find(n => deg >= n.captureMin && deg <= n.captureMax) ?? null
    const nextId = match ? match.id : null
    if (hoveredChannelRef.current !== nextId) {
      updateHoveredChannel(nextId)
    }
  }

  const finishDrag = (e: React.PointerEvent<HTMLButtonElement>) => {
    const start = dragStartRef.current
    if (!start || e.pointerId !== start.pointerId) return
    const elapsed = performance.now() - start.time
    const moveDist = Math.hypot(e.clientX - start.x, e.clientY - start.y)
    const isTap = elapsed <= 240 && moveDist <= 12
    const wasLocked = start.wasLocked
    const committedChannel = hoveredChannelRef.current
    dragStartRef.current = null

    if (isTap) {
      setRadialState(wasLocked ? 'idle' : 'locked')
      updateHoveredChannel(null)
      return
    }
    if (committedChannel) {
      onSelectChannel(committedChannel)
    }
    setRadialState('idle')
    updateHoveredChannel(null)
  }

  const cancelDrag = () => {
    dragStartRef.current = null
    setRadialState('idle')
    updateHoveredChannel(null)
  }

  return (
    <div
      ref={rootRef}
      className={hidden ? 'cs-radial-root is-hidden' : 'cs-radial-root'}
      data-state={radialState}
      data-hidden={String(hidden)}
      aria-hidden={hidden || undefined}
      data-testid="radial-fab-d1"
    >
      <div
        className="cs-radial-scrim"
        onClick={() => {
          setRadialState('idle')
          updateHoveredChannel(null)
        }}
      />

      <div ref={originRef} className="cs-radial-origin">
        <div className="cs-radial-fan-veil" aria-hidden="true" />
        <div className="cs-radial-nodes" role="menu" aria-label="圆弧快捷导航">
          {RADIAL_D1_NODES.map(node => {
            const pt = polarToScreen(node.angle, RADIAL_D1_RADIUS)
            const isActive = node.id === activeChannel
            const isHovered = node.id === hoveredChannel
            return (
              <button
                key={node.id}
                type="button"
                role="menuitem"
                tabIndex={hidden ? -1 : 0}
                className={`cs-radial-node${isActive ? ' is-active' : ''}${isHovered ? ' is-hovered' : ''}`}
                style={{ '--tx': `${pt.x.toFixed(1)}px`, '--ty': `${pt.y.toFixed(1)}px` } as React.CSSProperties}
                onPointerEnter={() => {
                  if (radialState === 'locked') updateHoveredChannel(node.id)
                }}
                onPointerLeave={() => {
                  if (radialState === 'locked') updateHoveredChannel(null)
                }}
                onClick={() => {
                  onSelectChannel(node.id)
                  setRadialState('idle')
                  updateHoveredChannel(null)
                }}
                data-testid={`radial-node-${node.id}`}
              >
                <ChannelGlyph channel={node.id} />
                <span>{node.label}</span>
              </button>
            )
          })}
        </div>
      </div>

      <div className="cs-radial-anchor">
        <button
          type="button"
          className="cs-fab-trigger"
          tabIndex={hidden ? -1 : 0}
          aria-label="快捷导航 · 6 段 D1 分段表圈弧光扇（按住划选或轻点展开）"
          aria-expanded={radialState !== 'idle'}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={finishDrag}
          onPointerCancel={cancelDrag}
          onKeyDown={e => {
            if (hidden) return
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              setRadialState(prev => (prev === 'locked' ? 'idle' : 'locked'))
            }
          }}
          data-testid="radial-fab-trigger"
        >
          <div className="cs-q-shell">
            <svg className="cs-q-rim-svg" viewBox="0 0 64 64" aria-hidden="true">
              {RADIAL_D1_NODES.map(node => (
                <path
                  key={node.id}
                  className={node.id === highlightId ? 'cs-d1-seg is-active' : 'cs-d1-seg'}
                  d={quarterArcPath(64, 64, 58.5, node.segStart, node.segEnd)}
                />
              ))}
            </svg>
            <div className="cs-q-center">
              <span className="cs-q-icon" aria-hidden="true">
                <ChannelGlyph channel={activeNode.id} />
              </span>
            </div>
            <div className="cs-q-open-hub">
              <span className="cs-q-open-icon" aria-hidden="true">
                {radialState === 'locked' && !hoveredChannel ? (
                  <svg viewBox="0 0 24 24">
                    <path d="M7 7l10 10M17 7L7 17" />
                  </svg>
                ) : (
                  <ChannelGlyph channel={highlightNode.id} />
                )}
              </span>
              <span className="cs-q-open-label">
                {radialState === 'locked' && !hoveredChannel
                  ? '收起'
                  : radialState === 'dragging' && !hoveredChannel
                    ? '取消'
                    : highlightNode.label}
              </span>
            </div>
          </div>
        </button>
      </div>
    </div>
  )
}
