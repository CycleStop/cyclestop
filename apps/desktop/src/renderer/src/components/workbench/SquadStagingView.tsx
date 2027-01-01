import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  ALPINE_LAKESIDE_ROUTE_IDENTITY,
  MAX_ROOM_MEMBERS,
  SQUAD_SLOT_COLORS,
  type SquadMemberWire,
  type SquadPacerWire,
  type SquadRideKind,
  type SquadViewSnapshot
} from '../../../../shared/squadContracts'
import type { CatalogSegment } from '../../../../shared/segmentContracts'
import { LOCAL_PACER_COLOR } from '../../activity/squadPeerStore'
import { PACER_MAX_WKG, PACER_MIN_WKG } from '../../activity/localPacerController'
import {
  parseSquadError,
  squadKick,
  squadSetReady,
  squadStartRide,
  squadUpsertPacer
} from '../../api'
import { formatDuration } from '../../formatDuration'
import type { CatalogWorkout } from '../../workoutCatalog'
import {
  clampPacerWkg,
  computePacerWatts,
  nextDefaultPacerWkg,
  resolveEffectivePacerWeightKg
} from './PacerCardList'
import { formatSquadRoomCode } from './workbenchTypes'
import { IconCheck, IconChevronLeft, IconPlay } from './WorkbenchIcons'

export const PACER_UPSERT_DEBOUNCE_MS = 150

export type SquadSlotEntry =
  | { slot: number; kind: 'member'; member: SquadMemberWire }
  | { slot: number; kind: 'pacer'; pacer: SquadPacerWire }
  | { slot: number; kind: 'empty' }

export function buildSixSlotView(
  members: readonly SquadMemberWire[],
  pacers: readonly SquadPacerWire[]
): SquadSlotEntry[] {
  const memberBySlot = new Map<number, SquadMemberWire>()
  for (const m of members) {
    if (m.slot >= 0 && m.slot < MAX_ROOM_MEMBERS) {
      memberBySlot.set(m.slot, m)
    }
  }
  const pacerBySlot = new Map<number, SquadPacerWire>()
  for (const p of pacers) {
    if (p.slot >= 0 && p.slot < MAX_ROOM_MEMBERS && !memberBySlot.has(p.slot)) {
      pacerBySlot.set(p.slot, p)
    }
  }
  const slots: SquadSlotEntry[] = []
  for (let slot = 0; slot < MAX_ROOM_MEMBERS; slot += 1) {
    const member = memberBySlot.get(slot)
    if (member) {
      slots.push({ slot, kind: 'member', member })
      continue
    }
    const pacer = pacerBySlot.get(slot)
    if (pacer) {
      slots.push({ slot, kind: 'pacer', pacer })
      continue
    }
    slots.push({ slot, kind: 'empty' })
  }
  return slots
}

export type SquadLaunchReadiness = {
  isSelfHost: boolean
  canStart: boolean
  onlineMembers: SquadMemberWire[]
  nonHostOnlineMembers: SquadMemberWire[]
  readyNonHostCount: number
  unreadyNonHostCount: number
  disabledReason: string | null
}

export function evaluateSquadLaunchReadiness(params: {
  view: Pick<SquadViewSnapshot, 'connectionState' | 'roomPhase' | 'hostUserId' | 'selfUserId' | 'members'>
  localTrainerReady: boolean
  trainerConnected: boolean
  simSupported: boolean
  rideKind: SquadRideKind
  actionBusy: boolean
  workoutInvalid?: boolean
}): SquadLaunchReadiness {
  const { view, localTrainerReady, trainerConnected, simSupported, rideKind, actionBusy, workoutInvalid = false } = params
  const isSelfHost = Boolean(view.hostUserId && view.selfUserId && view.hostUserId === view.selfUserId)
  const onlineMembers = view.members.filter(m => m.online)
  const nonHostOnlineMembers = onlineMembers.filter(m => m.userId !== view.hostUserId)
  const readyNonHostCount = nonHostOnlineMembers.filter(m => m.ready && m.trainerReady).length
  const unreadyNonHostCount = nonHostOnlineMembers.length - readyNonHostCount

  let disabledReason: string | null = null
  if (!isSelfHost) {
    disabledReason = '仅房主可发车'
  } else if (view.connectionState !== 'connected') {
    disabledReason = '正在连接小队服务器…'
  } else if (view.roomPhase !== 'staging') {
    disabledReason = '发车进行中…'
  } else if (!trainerConnected) {
    disabledReason = '请先连接骑行台'
  } else if (rideKind === 'segment_sim' && !simSupported) {
    disabledReason = '当前骑行台不支持 SIM 变坡'
  } else if (!localTrainerReady) {
    disabledReason = '请先连接骑行台'
  } else if (workoutInvalid) {
    disabledReason = '请先选择有效训练课与 FTP'
  } else if (unreadyNonHostCount > 0) {
    disabledReason = `等待全员就位（${readyNonHostCount}/${nonHostOnlineMembers.length}）`
  } else if (actionBusy) {
    disabledReason = '正在发车…'
  }

  return {
    isSelfHost,
    canStart: disabledReason === null,
    onlineMembers,
    nonHostOnlineMembers,
    readyNonHostCount,
    unreadyNonHostCount,
    disabledReason
  }
}

type PendingKickTarget =
  | { targetKind: 'member'; targetId: string; displayName: string }
  | { targetKind: 'pacer'; targetId: string; targetWkg: number }

export type SquadStagingViewProps = {
  view: SquadViewSnapshot
  roomSegment: CatalogSegment | null
  roomRouteLabel: string
  weightKg: number
  trainerConnected: boolean
  trainerName: string
  hrConnected: boolean
  simSupported: boolean
  rideKind: SquadRideKind
  onRideKindChange(next: SquadRideKind): void
  difficulty: number
  onDifficultyChange(next: number): void
  workouts: readonly CatalogWorkout[]
  selectedWorkout: CatalogWorkout | null
  onSelectWorkout(workout: CatalogWorkout): void
  ftpWatts: number
  invalidFtp: boolean
  intensity: number
  onIntensityChange(next: number): void
  workoutMode: 'ERG' | 'FREE_RIDE'
  onWorkoutModeChange(next: 'ERG' | 'FREE_RIDE'): void
  weatherSlot?: ReactNode
  onRequestLeave(): void
  onOpenDevicePopover(): void
}

export function SquadStagingView({
  view,
  roomSegment,
  roomRouteLabel,
  weightKg,
  trainerConnected,
  trainerName,
  hrConnected,
  simSupported,
  rideKind,
  onRideKindChange,
  difficulty,
  onDifficultyChange,
  workouts,
  selectedWorkout,
  onSelectWorkout,
  ftpWatts,
  invalidFtp,
  intensity,
  onIntensityChange,
  workoutMode,
  onWorkoutModeChange,
  weatherSlot,
  onRequestLeave,
  onOpenDevicePopover
}: SquadStagingViewProps) {
  const [copied, setCopied] = useState(false)
  const [actionBusy, setActionBusy] = useState(false)
  const [errorText, setErrorText] = useState<string | null>(null)
  const [infoNotice, setInfoNotice] = useState<string | null>(null)
  const [pendingKick, setPendingKick] = useState<PendingKickTarget | null>(null)
  const [optimisticWkg, setOptimisticWkg] = useState<Record<string, number>>({})

  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const infoTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const pacerDebounceRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map())
  const prevCountsRef = useRef<{ members: number; pacers: number; selfKick: boolean }>({
    members: view.members.length,
    pacers: view.pacers.length,
    selfKick: false
  })
  const prevConfigRef = useRef<{ rideKind: SquadRideKind; workoutId: string | null }>({
    rideKind,
    workoutId: selectedWorkout?.id ?? null
  })

  useEffect(() => {
    return () => {
      clearTimeout(copyTimerRef.current)
      clearTimeout(infoTimerRef.current)
      for (const timer of pacerDebounceRef.current.values()) clearTimeout(timer)
      pacerDebounceRef.current.clear()
    }
  }, [])

  // Clear optimistic W/kg overrides when server pacers list updates
  useEffect(() => {
    setOptimisticWkg(prev => {
      const keys = Object.keys(prev)
      if (keys.length === 0) return prev
      const next: Record<string, number> = {}
      const byId = new Map(view.pacers.map(p => [p.id, p.targetWkg]))
      let changed = false
      for (const id of keys) {
        if (!byId.has(id) || Math.abs((byId.get(id) ?? 0) - prev[id]) < 0.05) {
          changed = true
        } else if (pacerDebounceRef.current.has(id)) {
          next[id] = prev[id]
        } else {
          changed = true
        }
      }
      return changed ? next : prev
    })
  }, [view.pacers])

  // Detect auto-eviction of tail pacer when a new real rider joins
  useEffect(() => {
    const prev = prevCountsRef.current
    if (view.members.length > prev.members && view.pacers.length < prev.pacers && !prev.selfKick) {
      setInfoNotice('新队友加入，已自动移出末尾兔子')
      clearTimeout(infoTimerRef.current)
      infoTimerRef.current = setTimeout(() => setInfoNotice(null), 4000)
    }
    prevCountsRef.current = { members: view.members.length, pacers: view.pacers.length, selfKick: false }
  }, [view.members.length, view.pacers.length])

  const effectiveWeight = resolveEffectivePacerWeightKg(weightKg)
  const isAlpineRoom = view.routeId === ALPINE_LAKESIDE_ROUTE_IDENTITY.routeId
  const effectiveRideKind: SquadRideKind = isAlpineRoom ? 'workout' : rideKind
  const localTrainerReady = effectiveRideKind === 'segment_sim' ? trainerConnected && simSupported : trainerConnected
  const selfMember = view.members.find(m => m.userId === view.selfUserId) ?? null
  const hostMember = view.members.find(m => m.userId === view.hostUserId) ?? null
  const hostDisplayName = hostMember?.displayName || '房主'

  const readiness = evaluateSquadLaunchReadiness({
    view,
    localTrainerReady,
    trainerConnected,
    simSupported,
    rideKind: effectiveRideKind,
    actionBusy,
    workoutInvalid: effectiveRideKind === 'workout' && (!selectedWorkout || invalidFtp)
  })
  const isSelfHost = readiness.isSelfHost
  const canAddPacerInRoom = isSelfHost && !isAlpineRoom && view.roomPhase === 'staging' && view.connectionState === 'connected'

  // Auto-unready and sync trainerReady / rideKind to server while in staging
  useEffect(() => {
    if (view.roomPhase !== 'staging' || view.connectionState !== 'connected' || !selfMember) {
      prevConfigRef.current = { rideKind: effectiveRideKind, workoutId: selectedWorkout?.id ?? null }
      return
    }
    const prevCfg = prevConfigRef.current
    const workoutChanged = prevCfg.workoutId !== (selectedWorkout?.id ?? null)
    const rideKindChanged = prevCfg.rideKind !== effectiveRideKind
    prevConfigRef.current = { rideKind: effectiveRideKind, workoutId: selectedWorkout?.id ?? null }

    const needsAutoUnready =
      !isSelfHost && selfMember.ready && (!localTrainerReady || rideKindChanged || workoutChanged)
    const needsMetaSync =
      selfMember.trainerReady !== localTrainerReady || selfMember.rideKind !== effectiveRideKind

    if (needsAutoUnready || needsMetaSync) {
      const nextReady = needsAutoUnready ? false : (!isSelfHost && selfMember.ready && localTrainerReady)
      void squadSetReady({
        ready: nextReady,
        trainerReady: localTrainerReady,
        rideKind: effectiveRideKind
      }).catch(() => undefined)
    }
  }, [
    view.roomPhase,
    view.connectionState,
    selfMember?.ready,
    selfMember?.trainerReady,
    selfMember?.rideKind,
    isSelfHost,
    localTrainerReady,
    effectiveRideKind,
    selectedWorkout?.id
  ])

  const slots = buildSixSlotView(view.members, view.pacers)

  const handleCopyCode = () => {
    if (!view.roomCode) return
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(view.roomCode).catch(() => undefined)
    }
    setCopied(true)
    clearTimeout(copyTimerRef.current)
    copyTimerRef.current = setTimeout(() => setCopied(false), 1500)
  }

  const handleToggleReady = async () => {
    if (isSelfHost || !localTrainerReady || view.connectionState !== 'connected' || actionBusy) return
    const nextReady = !(selfMember?.ready ?? false)
    setActionBusy(true)
    setErrorText(null)
    try {
      await squadSetReady({
        ready: nextReady,
        trainerReady: localTrainerReady,
        rideKind: effectiveRideKind
      })
    } catch (err) {
      setErrorText(parseSquadError(err).message)
    } finally {
      setActionBusy(false)
    }
  }

  const handleAddPacerAtSlot = async (slot: number) => {
    if (!canAddPacerInRoom || actionBusy) return
    setActionBusy(true)
    setErrorText(null)
    try {
      const targetWkg = nextDefaultPacerWkg(view.pacers)
      await squadUpsertPacer({ slot, targetWkg })
    } catch (err) {
      setErrorText(parseSquadError(err).message)
    } finally {
      setActionBusy(false)
    }
  }

  const handleStepPacerWkg = (pacer: SquadPacerWire, delta: number) => {
    if (!isSelfHost || view.roomPhase !== 'staging' || view.connectionState !== 'connected') return
    const base = optimisticWkg[pacer.id] ?? pacer.targetWkg
    const nextWkg = clampPacerWkg(base + delta)
    if (Math.abs(nextWkg - base) < 0.01) return
    setOptimisticWkg(prev => ({ ...prev, [pacer.id]: nextWkg }))
    setErrorText(null)

    const existingTimer = pacerDebounceRef.current.get(pacer.id)
    if (existingTimer) clearTimeout(existingTimer)
    const timer = setTimeout(() => {
      pacerDebounceRef.current.delete(pacer.id)
      void squadUpsertPacer({ id: pacer.id, slot: pacer.slot, targetWkg: nextWkg }).catch(err => {
        setErrorText(parseSquadError(err).message)
        setOptimisticWkg(prev => {
          const copy = { ...prev }
          delete copy[pacer.id]
          return copy
        })
      })
    }, PACER_UPSERT_DEBOUNCE_MS)
    pacerDebounceRef.current.set(pacer.id, timer)
  }

  const handleConfirmKick = async () => {
    if (!pendingKick || actionBusy) return
    const target = pendingKick
    setPendingKick(null)
    setActionBusy(true)
    setErrorText(null)
    prevCountsRef.current.selfKick = true
    try {
      await squadKick({ targetKind: target.targetKind, targetId: target.targetId })
    } catch (err) {
      setErrorText(parseSquadError(err).message)
    } finally {
      setActionBusy(false)
    }
  }

  const handleStartRide = async () => {
    if (!readiness.canStart) return
    setActionBusy(true)
    setErrorText(null)
    try {
      await squadStartRide()
    } catch (err) {
      setErrorText(parseSquadError(err).message)
    } finally {
      setActionBusy(false)
    }
  }

  const isReconnecting = view.connectionState === 'reconnecting' || view.connectionState === 'connecting'

  return (
    <div className="wb-staging" data-testid="squad-staging-view">
      <div className="wb-staging__head">
        <button
          type="button"
          className="wb-btn-sm"
          onClick={onRequestLeave}
          data-testid="squad-staging-leave-btn"
        >
          <IconChevronLeft size={13} />
          <span>退出房间</span>
        </button>

        <div className="wb-staging__head-title">
          <strong>联机集训 · {roomRouteLabel}</strong>
          {isReconnecting && <span className="wb-staging__reconn-pill">重连中…</span>}
        </div>

        <div className="wb-staging__code-pill">
          <span>口令</span>
          <strong data-testid="squad-staging-room-code">
            {view.roomCode ? formatSquadRoomCode(view.roomCode) : '------'}
          </strong>
          <button
            type="button"
            className="wb-btn-sm"
            onClick={handleCopyCode}
            data-testid="squad-staging-copy-code"
          >
            {copied ? '已复制' : '复制'}
          </button>
        </div>
      </div>

      <div className="wb-staging__body">
        <div className="wb-staging__route-bar">
          <div>
            <strong>共享路线：{roomRouteLabel}</strong>
            {roomSegment && (
              <span className="wb-staging__route-metrics">
                （{(roomSegment.metrics.distanceMeters / 1000).toFixed(1)} km · +{Math.round(roomSegment.metrics.totalAscentMeters)} m · 均坡 {roomSegment.metrics.avgGradePercent.toFixed(1)}%）
              </span>
            )}
          </div>
          <div className="wb-staging__progress" data-testid="squad-staging-progress">
            真人 {readiness.onlineMembers.length} 人 · 配速兔子 {view.pacers.length} 只 · 其余成员就位{' '}
            {readiness.readyNonHostCount} / {readiness.nonHostOnlineMembers.length}
          </div>
        </div>

        {infoNotice && (
          <div className="wb-staging__notice wb-staging__notice--info" role="status" data-testid="squad-staging-info">
            {infoNotice}
          </div>
        )}

        <div className="wb-staging__slots-head">
          <span className="wb-param-title">车手席位（上限 6 人 · 真人进房自动顶替末尾兔子）</span>
        </div>

        <div className="wb-staging__grid" data-testid="squad-staging-grid">
          {slots.map(entry => {
            if (entry.kind === 'member') {
              const { member, slot } = entry
              const isSelf = member.userId === view.selfUserId
              const isHost = member.userId === view.hostUserId
              const slotColor = SQUAD_SLOT_COLORS[slot] ?? SQUAD_SLOT_COLORS[0]
              const statusText = isHost
                ? member.trainerReady
                  ? '★ 房主就绪'
                  : '⚠ 请先连接骑行台'
                : !member.online
                  ? '离线重连中'
                  : member.ready && member.trainerReady
                    ? '✓ 已就位'
                    : !member.trainerReady
                      ? '等待连接骑行台'
                      : '未就位'
              const statusTone = isHost
                ? member.trainerReady
                  ? 'ready'
                  : 'warn'
                : member.online && member.ready && member.trainerReady
                  ? 'ready'
                  : 'pending'

              return (
                <div
                  key={`slot-${slot}`}
                  className={`wb-slot-card wb-slot-card--member${isSelf ? ' wb-slot-card--self' : ''}`}
                  data-testid={`staging-slot-${slot}`}
                  data-slot-kind="member"
                >
                  <div className="wb-slot-card__top">
                    <div className="wb-slot-card__id">
                      <span className="wb-slot-dot" style={{ backgroundColor: slotColor }} aria-hidden="true" />
                      <span className="wb-slot-num">{slot + 1}号</span>
                      <strong className="wb-slot-name">{member.displayName}</strong>
                      {isSelf && <span className="wb-slot-tag">我</span>}
                      {isHost && <span className="wb-slot-tag wb-slot-tag--host">房主</span>}
                    </div>
                    {isSelfHost && !isSelf && (
                      <button
                        type="button"
                        className="wb-slot-kick-btn"
                        disabled={actionBusy}
                        onClick={() =>
                          setPendingKick({
                            targetKind: 'member',
                            targetId: member.userId,
                            displayName: member.displayName
                          })
                        }
                        data-testid={`staging-kick-member-${member.userId}`}
                      >
                        踢出
                      </button>
                    )}
                  </div>
                  <div className="wb-slot-card__meta">
                    <span>{member.rideKind === 'workout' ? '训练课' : 'SIM 赛段'}</span>
                    <span>·</span>
                    <span>{member.trainerReady ? '🟢 骑行台已连' : '⚠ 未连骑行台'}</span>
                  </div>
                  <div className={`wb-slot-card__status wb-slot-card__status--${statusTone}`} data-testid={`staging-slot-${slot}-status`}>
                    {statusText}
                  </div>
                </div>
              )
            }

            if (entry.kind === 'pacer') {
              const { pacer, slot } = entry
              const displayWkg = optimisticWkg[pacer.id] ?? pacer.targetWkg
              const watts = computePacerWatts(displayWkg, effectiveWeight)

              return (
                <div
                  key={`slot-${slot}`}
                  className="wb-slot-card wb-slot-card--pacer"
                  data-testid={`staging-slot-${slot}`}
                  data-slot-kind="pacer"
                >
                  <div className="wb-slot-card__top">
                    <div className="wb-slot-card__id">
                      <span style={{ color: LOCAL_PACER_COLOR, fontWeight: 700 }} aria-hidden="true">⚡</span>
                      <span className="wb-slot-num">{slot + 1}号</span>
                      <strong className="wb-slot-name">配速兔子</strong>
                    </div>
                    {isSelfHost && (
                      <button
                        type="button"
                        className="wb-slot-kick-btn"
                        disabled={actionBusy}
                        onClick={() =>
                          setPendingKick({
                            targetKind: 'pacer',
                            targetId: pacer.id,
                            targetWkg: displayWkg
                          })
                        }
                        data-testid={`staging-remove-pacer-${pacer.id}`}
                      >
                        移除
                      </button>
                    )}
                  </div>

                  {isSelfHost ? (
                    <div className="wb-slot-pacer__ctrl">
                      <div className="wb-stepper wb-stepper--compact">
                        <button
                          type="button"
                          className="wb-step-btn"
                          disabled={displayWkg <= PACER_MIN_WKG}
                          onClick={() => handleStepPacerWkg(pacer, -0.1)}
                          aria-label={`降低 ${slot + 1}号配速兔子功体比`}
                          data-testid={`staging-pacer-dec-${pacer.id}`}
                        >
                          −
                        </button>
                        <span data-testid={`staging-pacer-wkg-${pacer.id}`}>{displayWkg.toFixed(1)} W/kg</span>
                        <button
                          type="button"
                          className="wb-step-btn"
                          disabled={displayWkg >= PACER_MAX_WKG}
                          onClick={() => handleStepPacerWkg(pacer, 0.1)}
                          aria-label={`提高 ${slot + 1}号配速兔子功体比`}
                          data-testid={`staging-pacer-inc-${pacer.id}`}
                        >
                          +
                        </button>
                      </div>
                      <span className="wb-slot-pacer__watts">≈ {watts} W（房主可调）</span>
                    </div>
                  ) : (
                    <div className="wb-slot-pacer__readonly" data-testid={`staging-pacer-readonly-${pacer.id}`}>
                      <strong>{displayWkg.toFixed(1)} W/kg</strong>
                      <span>≈ {watts} W（按你的体重折算）</span>
                    </div>
                  )}
                </div>
              )
            }

            // Empty virtual slot
            const { slot } = entry
            if (canAddPacerInRoom) {
              return (
                <button
                  key={`slot-${slot}`}
                  type="button"
                  className="wb-slot-card wb-slot-card--empty wb-slot-card--clickable"
                  disabled={actionBusy}
                  onClick={() => void handleAddPacerAtSlot(slot)}
                  data-testid={`staging-slot-${slot}`}
                  data-slot-kind="empty"
                >
                  <strong>＋ {slot + 1}号 虚拟空位</strong>
                  <span>点击添加配速兔子 / 等好友</span>
                </button>
              )
            }

            return (
              <div
                key={`slot-${slot}`}
                className="wb-slot-card wb-slot-card--empty"
                data-testid={`staging-slot-${slot}`}
                data-slot-kind="empty"
              >
                <strong>{slot + 1}号 空位</strong>
                <span>等待好友加入</span>
              </div>
            )
          })}
        </div>

        {/* My ride setup bar */}
        <div className="wb-staging__setup">
          {weatherSlot}
          <div className="wb-staging__setup-row">
            <div>
              <div className="wb-param-title">我的本次骑法</div>
              <div className="wb-param-hint">
                {isAlpineRoom
                  ? '沿湖默认路线仅支持结构化训练课伴骑'
                  : '发车前可切换，已就位时切换会自动取消就位需重新确认'}
              </div>
            </div>

            {!isAlpineRoom && (
              <div className="wb-seg-ctrl" role="group" aria-label="我的骑行方式">
                <button
                  type="button"
                  className={effectiveRideKind === 'segment_sim' ? 'wb-seg-opt wb-seg-opt--on' : 'wb-seg-opt'}
                  onClick={() => onRideKindChange('segment_sim')}
                  data-testid="staging-ride-kind-sim"
                >
                  SIM 赛段挑战
                </button>
                <button
                  type="button"
                  className={effectiveRideKind === 'workout' ? 'wb-seg-opt wb-seg-opt--on' : 'wb-seg-opt'}
                  onClick={() => onRideKindChange('workout')}
                  data-testid="staging-ride-kind-workout"
                >
                  踩我的训练课
                </button>
              </div>
            )}
          </div>

          {effectiveRideKind === 'segment_sim' ? (
            <div className="wb-staging__sim-row">
              <span>坡度模拟难度：<strong>{difficulty}%</strong></span>
              <input
                type="range"
                min={0}
                max={100}
                step={5}
                value={difficulty}
                onChange={e => onDifficultyChange(Number(e.target.value))}
                aria-label="联机坡度模拟难度"
              />
              <small className="wb-param-hint">联机齐发统一从 200 m 引道起跑</small>
            </div>
          ) : (
            <div className="wb-staging__workout-row">
              <select
                className="wb-select"
                value={selectedWorkout?.id ?? ''}
                onChange={e => {
                  const found = workouts.find(w => w.id === e.target.value)
                  if (found) onSelectWorkout(found)
                }}
                aria-label="选择联机训练课"
                data-testid="staging-workout-select"
              >
                {workouts.map(wk => (
                  <option key={wk.id} value={wk.id}>
                    {wk.name}（{formatDuration(wk.metrics.durationSeconds)} · 负荷 {Math.round(wk.metrics.trainingLoad)}）
                  </option>
                ))}
              </select>
              <span className="wb-staging__wk-meta">FTP {ftpWatts} W · 强度 {intensity}%</span>
              <div className="wb-stepper wb-stepper--compact">
                <button type="button" className="wb-step-btn" onClick={() => onIntensityChange(Math.max(50, intensity - 5))} aria-label="降低强度">−</button>
                <span>{intensity}%</span>
                <button type="button" className="wb-step-btn" onClick={() => onIntensityChange(Math.min(150, intensity + 5))} aria-label="提高强度">+</button>
              </div>
              <div className="wb-seg-ctrl" role="group" aria-label="课程控阻模式">
                <button
                  type="button"
                  className={workoutMode === 'ERG' ? 'wb-seg-opt wb-seg-opt--on' : 'wb-seg-opt'}
                  onClick={() => onWorkoutModeChange('ERG')}
                >
                  ERG
                </button>
                <button
                  type="button"
                  className={workoutMode === 'FREE_RIDE' ? 'wb-seg-opt wb-seg-opt--on' : 'wb-seg-opt'}
                  onClick={() => onWorkoutModeChange('FREE_RIDE')}
                >
                  FreeRide
                </button>
              </div>
            </div>
          )}

          <button
            type="button"
            className={localTrainerReady ? 'wb-hw-strip' : 'wb-hw-strip wb-hw-strip--warn'}
            onClick={onOpenDevicePopover}
            data-testid="staging-hw-strip"
          >
            <span>
              {!trainerConnected
                ? '智能骑行台未连接（点击此处一键连接）'
                : effectiveRideKind === 'segment_sim' && !simSupported
                  ? '当前骑行台不支持 SIM 实时变坡'
                  : `${effectiveRideKind === 'segment_sim' ? 'SIM 变坡已就绪' : '骑行台已就绪'} · ${trainerName}${hrConnected ? ' · 心率已连' : ''}`}
            </span>
            <span>设备 ›</span>
          </button>
        </div>

        {errorText && (
          <div className="wb-squad-modal__error" role="alert" data-testid="squad-staging-error">
            {errorText}
          </div>
        )}
      </div>

      {/* Host vs Non-Host Footer */}
      <div className="wb-staging__foot">
        {isSelfHost ? (
          <>
            <span className="wb-staging__foot-status" data-testid="staging-host-status">
              {readiness.canStart
                ? readiness.nonHostOnlineMembers.length === 0
                  ? '硬件已就绪 · 可直接发车'
                  : `硬件已就绪 · 全员已就位（${readiness.readyNonHostCount}/${readiness.nonHostOnlineMembers.length}）`
                : readiness.disabledReason}
            </span>
            <button
              type="button"
              className="wb-drawer__launch-btn wb-staging__cta"
              disabled={!readiness.canStart}
              onClick={() => void handleStartRide()}
              data-testid="staging-start-ride-btn"
            >
              <IconPlay size={15} />
              <span>
                {readiness.canStart
                  ? '全体发车'
                  : readiness.disabledReason ?? '等待就位'}
              </span>
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              className={
                selfMember?.ready
                  ? 'wb-staging__ready-btn wb-staging__ready-btn--on'
                  : 'wb-staging__ready-btn'
              }
              disabled={!localTrainerReady || view.connectionState !== 'connected' || actionBusy || view.roomPhase !== 'staging'}
              onClick={() => void handleToggleReady()}
              data-testid="staging-toggle-ready-btn"
            >
              {selfMember?.ready ? (
                <>
                  <IconCheck size={14} />
                  <span>已就位（点击取消）</span>
                </>
              ) : !localTrainerReady ? (
                <span>{!trainerConnected ? '请先连接骑行台' : '当前骑行台不支持 SIM 变坡'}</span>
              ) : (
                <span>我已就位</span>
              )}
            </button>
            <span className="wb-staging__foot-status" data-testid="staging-member-wait-text">
              等待房主「{hostDisplayName}」发车…
            </span>
          </>
        )}
      </div>

      {/* Host Kick / Pacer Remove Confirmation Dialog */}
      {pendingKick && (
        <div
          className="wb-confirm-backdrop"
          role="alertdialog"
          aria-modal="true"
          aria-label={pendingKick.targetKind === 'member' ? '移出成员' : '移除配速兔子'}
          data-testid="staging-kick-confirm-modal"
          onClick={() => setPendingKick(null)}
        >
          <div className="wb-confirm-dialog" onClick={e => e.stopPropagation()}>
            <h3 className="wb-confirm-dialog__title">
              {pendingKick.targetKind === 'member' ? '移出成员' : '移除配速兔子'}
            </h3>
            <p className="wb-confirm-dialog__desc">
              {pendingKick.targetKind === 'member'
                ? `确认将「${pendingKick.displayName}」移出本房间？对方将退出集结。`
                : `确认移除「${pendingKick.targetWkg.toFixed(1)} W/kg 配速兔子」？`}
            </p>
            <div className="wb-confirm-dialog__actions">
              <button
                type="button"
                className="wb-btn-sm"
                onClick={() => setPendingKick(null)}
                data-testid="staging-kick-cancel"
              >
                取消
              </button>
              <button
                type="button"
                className="wb-btn-danger"
                onClick={() => void handleConfirmKick()}
                data-testid="staging-kick-confirm"
              >
                {pendingKick.targetKind === 'member' ? '确认移出' : '确认移除'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
