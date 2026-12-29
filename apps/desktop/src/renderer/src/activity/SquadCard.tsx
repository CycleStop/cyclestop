import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { MAX_ROOM_MEMBERS } from '../../../shared/squadContracts'
import { formatSquadRoomCode } from '../components/workbench/workbenchTypes'
import type { SquadPeer, SquadPeerStore } from './squadPeerStore'

export type SquadCardProps = {
  peerStore: SquadPeerStore
  localSegmentId?: string | null
  selfSMeters?: number | null
  selfSpeedMps?: number | null
  loopLengthMeters?: number | null
  collapsed?: boolean
  onCollapsedChange?(collapsed: boolean): void
  userExpanded?: boolean
  onUserExpandedChange?(expanded: boolean): void
}

export function formatFinishTime(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0)
  const totalTenths = Math.round(safe * 10)
  const tenths = totalTenths % 10
  const totalSecs = Math.floor(totalTenths / 10)
  const mins = Math.floor(totalSecs / 60)
  const secs = totalSecs % 60
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${tenths}`
}

export function signedLoopDelta(peerS: number, selfS: number, loopLengthMeters?: number | null): number {
  const raw = peerS - selfS
  if (!loopLengthMeters || loopLengthMeters <= 0) return raw
  const half = loopLengthMeters / 2
  let wrapped = ((raw + half) % loopLengthMeters + loopLengthMeters) % loopLengthMeters - half
  if (wrapped < -half) wrapped += loopLengthMeters
  return wrapped
}

export function formatRelativeGap(
  peer: SquadPeer,
  selfSMeters: number,
  selfSpeedMps: number,
  loopLengthMeters?: number | null
): string {
  const deltaMeters = signedLoopDelta(peer.sMeters, selfSMeters, loopLengthMeters)
  const absMeters = Math.abs(deltaMeters)
  if (absMeters < 3) return '并排'
  const sign = deltaMeters > 0 ? '+' : '-'

  // For workout companions, always show calm distance delta without race time pressure.
  if (peer.rideKind === 'workout' && !peer.isLocalPacer) {
    return `${sign}${Math.round(absMeters)}m`
  }

  const refSpeed = Math.max(peer.speedMps, selfSpeedMps)
  if (refSpeed >= 2.5 && absMeters >= 15) {
    const gapSec = Math.round(absMeters / refSpeed)
    if (gapSec >= 1 && gapSec <= 599) {
      return `${sign}${gapSec}s`
    }
  }
  return `${sign}${Math.round(absMeters)}m`
}

export function sortSquadCardRiders(
  riders: readonly SquadPeer[],
  selfSMeters: number,
  loopLengthMeters?: number | null
): SquadPeer[] {
  return [...riders]
    .sort((a, b) => {
      const aFinisher = a.rideKind === 'segment_sim' && !a.isLocalPacer && a.completed && a.finalSegmentSec !== null
      const bFinisher = b.rideKind === 'segment_sim' && !b.isLocalPacer && b.completed && b.finalSegmentSec !== null
      if (aFinisher && bFinisher) {
        return (a.finalSegmentSec ?? Infinity) - (b.finalSegmentSec ?? Infinity)
      }
      if (aFinisher) return -1
      if (bFinisher) return 1

      if (loopLengthMeters && loopLengthMeters > 0) {
        const da = signedLoopDelta(a.sMeters, selfSMeters, loopLengthMeters)
        const db = signedLoopDelta(b.sMeters, selfSMeters, loopLengthMeters)
        if (Math.abs(db - da) > 0.01) return db - da
      } else if (Math.abs(b.sMeters - a.sMeters) > 0.01) {
        return b.sMeters - a.sMeters
      }
      return a.slot - b.slot
    })
    .slice(0, MAX_ROOM_MEMBERS)
}

export function SquadCard({
  peerStore,
  localSegmentId = null,
  selfSMeters = null,
  selfSpeedMps = null,
  loopLengthMeters = null,
  collapsed: controlledCollapsed,
  onCollapsedChange,
  userExpanded: controlledUserExpanded,
  onUserExpandedChange
}: SquadCardProps) {
  const versionRef = useRef(0)
  useSyncExternalStore(
    onStoreChange =>
      peerStore.subscribeThrottled(() => {
        versionRef.current += 1
        onStoreChange()
      }, 250),
    () => versionRef.current,
    () => versionRef.current
  )

  const [uncontrolledCollapsed, setUncontrolledCollapsed] = useState(false)
  const [uncontrolledUserExpanded, setUncontrolledUserExpanded] = useState(false)
  const collapsed = controlledCollapsed ?? uncontrolledCollapsed
  const setCollapsed = (next: boolean | ((prev: boolean) => boolean)) => {
    const resolved = typeof next === 'function' ? next(collapsed) : next
    if (onCollapsedChange) onCollapsedChange(resolved)
    else setUncontrolledCollapsed(resolved)
  }
  const userExpanded = controlledUserExpanded ?? uncontrolledUserExpanded
  const setUserExpanded = (next: boolean | ((prev: boolean) => boolean)) => {
    const resolved = typeof next === 'function' ? next(userExpanded) : next
    if (onUserExpandedChange) onUserExpandedChange(resolved)
    else setUncontrolledUserExpanded(resolved)
  }
  const [copied, setCopied] = useState(false)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => () => clearTimeout(copyTimerRef.current), [])

  const view = peerStore.readSquadView()
  const riders = peerStore.readAllRiders()
  const inRoom = view.roomCode !== null
  const hasPacers = riders.some(r => r.isLocalPacer)

  if (!inRoom && !hasPacers) return null

  const selfPeer = riders.find(r => r.isSelf)
  const effectiveSelfS = selfSMeters ?? selfPeer?.sMeters ?? 0
  const effectiveSelfSpeed = selfSpeedMps ?? selfPeer?.speedMps ?? 0
  const sortedRiders = sortSquadCardRiders(riders, effectiveSelfS, loopLengthMeters)
  const realMemberCount = inRoom ? view.members.length : 0
  const maxMembers = view.maxMembers || MAX_ROOM_MEMBERS
  const reconnecting = inRoom && (view.connectionState === 'reconnecting' || view.connectionState === 'connecting')
  const connDotState: 'connected' | 'reconnecting' | 'offline' = !inRoom
    ? 'connected'
    : view.connectionState === 'connected'
      ? 'connected'
      : reconnecting
        ? 'reconnecting'
        : 'offline'

  const handleCopyCode = () => {
    if (!view.roomCode) return
    const text = view.roomCode
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text).catch(() => undefined)
    }
    setCopied(true)
    clearTimeout(copyTimerRef.current)
    copyTimerRef.current = setTimeout(() => setCopied(false), 1500)
  }

  const toggleCollapse = () => {
    setCollapsed(prev => {
      const next = !prev
      setUserExpanded(!next)
      return next
    })
  }

  return (
    <section
      className="squad-card activity-glass"
      aria-label={inRoom ? '小队伴骑成员' : '本地配速兔子'}
      data-testid="squad-card"
      data-collapsed={collapsed ? 'true' : 'false'}
      data-user-expanded={userExpanded ? 'true' : 'false'}
      data-reconnecting={reconnecting ? 'true' : 'false'}
    >
      <header className="squad-card__head">
        <span
          className={`squad-card__dot squad-card__dot--${connDotState}`}
          aria-hidden="true"
          data-testid="squad-card-conn-dot"
        />
        {inRoom && view.roomCode ? (
          <>
            <strong className="squad-card__code" data-testid="squad-card-room-code">
              {reconnecting ? '重连小队中…' : formatSquadRoomCode(view.roomCode)}
            </strong>
            <button
              type="button"
              className="squad-card__copy"
              onClick={handleCopyCode}
              aria-label="复制 6 位小队口令"
              data-testid="squad-card-copy"
            >
              {copied ? '已复制' : '复制'}
            </button>
            <span className="squad-card__count" data-testid="squad-card-count">
              {realMemberCount}/{maxMembers}
            </span>
          </>
        ) : (
          <strong className="squad-card__code" data-testid="squad-card-pacer-title">
            本地配速
          </strong>
        )}
        <button
          type="button"
          className="squad-card__toggle"
          aria-expanded={!collapsed}
          aria-label={collapsed ? '展开小队列表' : '收起小队列表'}
          onClick={toggleCollapse}
          data-testid="squad-card-toggle"
        >
          {collapsed ? '▸' : '▾'}
        </button>
      </header>

      {!collapsed && (
        <ul className="squad-card__list" data-testid="squad-card-list">
          {sortedRiders.map(rider => {
            const isReversedSegment =
              !rider.isSelf &&
              !rider.isLocalPacer &&
              Boolean(localSegmentId) &&
              Boolean(rider.activeSegmentId) &&
              rider.activeSegmentId !== localSegmentId
            const isSimFinisher =
              rider.rideKind === 'segment_sim' &&
              !rider.isLocalPacer &&
              rider.completed &&
              rider.finalSegmentSec !== null
            const isPacerFinisher =
              rider.isLocalPacer &&
              rider.completed &&
              rider.finalSegmentSec !== null

            let trailingText: string
            if (isSimFinisher || isPacerFinisher) {
              trailingText = `✓ ${formatFinishTime(rider.finalSegmentSec!)}`
            } else if (rider.stale) {
              trailingText = '离线'
            } else if (isReversedSegment) {
              trailingText = '↻ 已掉头'
            } else if (rider.isSelf) {
              trailingText = '我'
            } else {
              trailingText = formatRelativeGap(rider, effectiveSelfS, effectiveSelfSpeed, loopLengthMeters)
            }

            return (
              <li
                key={rider.peerId}
                className="squad-card__row"
                data-self={rider.isSelf ? 'true' : undefined}
                data-stale={rider.stale ? 'true' : undefined}
                data-pacer={rider.isLocalPacer ? 'true' : undefined}
                data-testid={`squad-row-${rider.peerId}`}
              >
                <span className="squad-card__identity">
                  {rider.isLocalPacer ? (
                    <span className="squad-card__bolt" style={{ color: rider.color }} aria-hidden="true">
                      ⚡
                    </span>
                  ) : (
                    <span
                      className="squad-card__slot-dot"
                      style={{ backgroundColor: rider.color }}
                      aria-hidden="true"
                    />
                  )}
                  <span className="squad-card__name">{rider.displayName}</span>
                  {rider.isLocalPacer ? (
                    <span className="squad-card__badge squad-card__badge--pacer">配速</span>
                  ) : rider.rideKind === 'workout' ? (
                    <span className="squad-card__badge squad-card__badge--workout">课程</span>
                  ) : null}
                </span>

                <span className="squad-card__metrics">
                  <span className="squad-card__wkg">
                    {(rider.isLocalPacer ? rider.targetWkg ?? rider.wkg : rider.wkg).toFixed(1)} W/kg
                  </span>
                  <span className="squad-card__gap">{trailingText}</span>
                </span>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
