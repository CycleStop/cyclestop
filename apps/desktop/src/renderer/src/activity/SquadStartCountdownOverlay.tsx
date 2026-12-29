import { useEffect, useRef, useState } from 'react'
import { SQUAD_START_COUNTDOWN_SECONDS } from '../../../shared/squadContracts'

export type SquadStartGate =
  | {
      readonly phase: 'waiting_host_ready'
      readonly roomCode: string
      readonly launchAtLocalMs: number
    }
  | {
      readonly phase: 'countdown'
      readonly roomCode: string
      readonly goAtServerMs: number
      readonly durationSec: number
    }

export function computeCountdownRemainingMs(
  goAtServerMs: number,
  clockOffsetMs: number,
  nowMs = Date.now()
): number {
  return goAtServerMs - (nowMs + clockOffsetMs)
}

export function resolveCountdownDisplayStep(remainingMs: number): number | 'GO' {
  if (remainingMs <= 0) return 'GO'
  return Math.ceil(remainingMs / 1000)
}

export function nextCountdownTickDelayMs(remainingMs: number): number {
  if (remainingMs <= 0) return 0
  const mod = remainingMs % 1000
  return mod === 0 ? 1000 : mod
}

export type SquadStartCountdownOverlayProps = {
  gate: SquadStartGate
  getClockOffsetMs: () => number
  onGo(): void
  onCancel(): void
  nowMs?: () => number
}

/**
 * In-ride pre-start gate overlay rendered over the 3D start line (s = 0).
 * Performance invariant: ZERO backdrop-filter and ZERO 60Hz animations;
 * uses discrete integer-second timers (8 -> 7 -> ... -> 1 -> GO!) plus one
 * exact GO! deadline timer.
 */
export function SquadStartCountdownOverlay({
  gate,
  getClockOffsetMs,
  onGo,
  onCancel,
  nowMs = () => Date.now()
}: SquadStartCountdownOverlayProps) {
  const [displayStep, setDisplayStep] = useState<number | 'GO'>(() => {
    if (gate.phase !== 'countdown') return SQUAD_START_COUNTDOWN_SECONDS
    const rem = computeCountdownRemainingMs(gate.goAtServerMs, getClockOffsetMs(), nowMs())
    return resolveCountdownDisplayStep(rem)
  })

  const onGoRef = useRef(onGo)
  onGoRef.current = onGo
  const getOffsetRef = useRef(getClockOffsetMs)
  getOffsetRef.current = getClockOffsetMs
  const nowMsRef = useRef(nowMs)
  nowMsRef.current = nowMs
  const firedRef = useRef(false)

  useEffect(() => {
    firedRef.current = false
    if (gate.phase !== 'countdown') return

    let disposed = false
    let stepTimer: ReturnType<typeof setTimeout> | undefined
    let goTimer: ReturnType<typeof setTimeout> | undefined
    let rafId: number | undefined

    const triggerGo = () => {
      if (disposed || firedRef.current) return
      firedRef.current = true
      setDisplayStep('GO')
      onGoRef.current()
    }

    const scheduleStep = () => {
      if (disposed || firedRef.current) return
      const rem = computeCountdownRemainingMs(gate.goAtServerMs, getOffsetRef.current(), nowMsRef.current())
      if (rem <= 0) {
        triggerGo()
        return
      }
      setDisplayStep(resolveCountdownDisplayStep(rem))
      const delay = nextCountdownTickDelayMs(rem)
      stepTimer = setTimeout(scheduleStep, Math.max(16, Math.min(delay + 4, 1000)))
    }

    const initialRem = computeCountdownRemainingMs(gate.goAtServerMs, getOffsetRef.current(), nowMsRef.current())
    if (initialRem <= 0) {
      triggerGo()
      return
    }

    setDisplayStep(resolveCountdownDisplayStep(initialRem))
    const firstStepDelay = nextCountdownTickDelayMs(initialRem)
    stepTimer = setTimeout(scheduleStep, Math.max(16, Math.min(firstStepDelay + 4, 1000)))

    goTimer = setTimeout(() => {
      if (disposed || firedRef.current) return
      const checkAndFire = () => {
        if (disposed || firedRef.current) return
        const rem = computeCountdownRemainingMs(gate.goAtServerMs, getOffsetRef.current(), nowMsRef.current())
        if (rem <= 8) {
          triggerGo()
        } else {
          goTimer = setTimeout(triggerGo, rem)
        }
      }
      if (typeof requestAnimationFrame === 'function') {
        rafId = requestAnimationFrame(checkAndFire)
      } else {
        checkAndFire()
      }
    }, Math.max(0, initialRem))

    return () => {
      disposed = true
      clearTimeout(stepTimer)
      clearTimeout(goTimer)
      if (rafId !== undefined && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId)
      }
    }
  }, [gate.phase, gate.phase === 'countdown' ? gate.goAtServerMs : 0])

  return (
    <div
      className="squad-start-overlay"
      role="status"
      aria-live="assertive"
      data-testid="squad-start-overlay"
      data-gate-phase={gate.phase}
    >
      <div className="squad-start-overlay__card">
        {gate.phase === 'waiting_host_ready' ? (
          <>
            <div className="squad-start-overlay__eyebrow">起跑线集结 · s = 0 m</div>
            <div className="squad-start-overlay__title" data-testid="squad-start-waiting-title">
              已进入起跑线 · 等待房主加载完成…
            </div>
            <div className="squad-start-overlay__hint">
              可提前轻踩热腿，发车倒数归零后解锁位移并开始计时
            </div>
          </>
        ) : (
          <>
            <div className="squad-start-overlay__eyebrow">齐发同步倒数</div>
            <div
              className={
                displayStep === 'GO'
                  ? 'squad-start-overlay__count squad-start-overlay__count--go'
                  : 'squad-start-overlay__count'
              }
              data-testid="squad-start-countdown-value"
            >
              {displayStep === 'GO' ? 'GO!' : displayStep}
            </div>
            <div className="squad-start-overlay__hint">
              {gate.durationSec} 秒后解锁出发，可提前轻踩热腿
            </div>
          </>
        )}

        <button
          type="button"
          className="squad-start-overlay__exit"
          onClick={onCancel}
          data-testid="squad-gate-exit-btn"
        >
          退出起跑线
        </button>
      </div>
    </div>
  )
}
