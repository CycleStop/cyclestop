export type FramePacerSnapshot = Readonly<{
  fpsCap: number
  paused: boolean
  renderedFrames: number
  skippedFrames: number
}>

export type FramePacer = {
  shouldRender(nowMs: number): boolean
  setFpsCap(fpsCap: number): void
  setPaused(paused: boolean): void
  reset(): void
  snapshot(): FramePacerSnapshot
}

/**
 * JS-side frame-step pacer paired with Android Surface.setFrameRate(60).
 * Keeps a small VSync jitter tolerance so a 60fps cap on a 60Hz panel never halves to 30fps,
 * while a 144Hz OLED panel is paced cleanly to 60fps (Tier 2-3) or 30fps (Tier 1).
 */
export function createFramePacer(initialFpsCap = 60, initialPaused = false): FramePacer {
  let fpsCap = sanitizeFpsCap(initialFpsCap)
  let paused = initialPaused
  let lastVsyncMs: number | null = null
  let deadlineMs = 0
  let renderedFrames = 0
  let skippedFrames = 0

  function sanitizeFpsCap(value: number): number {
    if (!Number.isFinite(value) || value <= 0) return 60
    return Math.max(15, Math.min(120, Math.round(value)))
  }

  return {
    shouldRender(nowMs: number): boolean {
      if (paused) {
        skippedFrames += 1
        return false
      }
      if (!Number.isFinite(nowMs)) {
        renderedFrames += 1
        return true
      }
      const intervalMs = 1000 / fpsCap
      const gap = lastVsyncMs === null ? Infinity : nowMs - lastVsyncMs
      lastVsyncMs = nowMs
      // Keep fractional VSync periods (e.g. 2.4 at 144 -> 60). Discard missed
      // deadlines after stalls rather than rendering a burst to repay them.
      if (gap < 0 || gap > 500 || nowMs >= deadlineMs + intervalMs) deadlineMs = nowMs
      const toleranceMs = Math.min(3, intervalMs * .2)
      if (nowMs + toleranceMs < deadlineMs) {
        skippedFrames += 1
        return false
      }
      // At native or half refresh, absorb sub-ms clock skew (14.6 + 18.7
      // vs 33.333 ms) without discarding fractional periods on faster panels.
      const nearCadence = Math.min(Math.abs(gap - intervalMs), Math.abs(2 * gap - intervalMs)) < intervalMs * .15
      if (nearCadence && nowMs < deadlineMs) {
        deadlineMs = Math.max(nowMs, deadlineMs - .05)
      }
      deadlineMs += intervalMs
      renderedFrames += 1
      return true
    },

    setFpsCap(nextFpsCap: number): void {
      const next = sanitizeFpsCap(nextFpsCap)
      if (next !== fpsCap) lastVsyncMs = null
      fpsCap = next
    },

    setPaused(nextPaused: boolean): void {
      if (paused && !nextPaused) {
        // Render immediately on the first VSync after resume.
        lastVsyncMs = null
      }
      paused = nextPaused
    },

    reset(): void {
      lastVsyncMs = null
      renderedFrames = 0
      skippedFrames = 0
    },

    snapshot(): FramePacerSnapshot {
      return Object.freeze({
        fpsCap,
        paused,
        renderedFrames,
        skippedFrames
      })
    }
  }
}
