import type { QualityPreset } from '../sceneLandscape'

export const viewportLimits = {
  low: { dprCap: 0.8, maxPixels: 960_000 },
  standard: { dprCap: 1.2, maxPixels: 1_650_000 },
  high: { dprCap: 1.42, maxPixels: 2_400_000 }
} as const

// Legacy helper kept compatible for existing callers and unit tests.
export function createRideResolutionPolicy(initial: QualityPreset) {
  let tier = initial, slow = 0
  return (fps: number, uninterrupted: boolean) => {
    slow = uninterrupted && fps > 0 && fps < 30 ? slow + 1 : 0
    if (slow >= 4 && tier !== 'low') {
      tier = tier === 'high' ? 'standard' : 'low'
      slow = 0
    }
    return tier
  }
}

export type DynamicResolutionOptions = {
  enabled: boolean
  targetFps: number
  scaleSteps?: readonly number[]
  downscaleHoldMs?: number
  recoveryHoldMs?: number
  recoveryCooldownMs?: number
}

export const DEFAULT_DYNAMIC_SCALE_STEPS = Object.freeze([1.0, 0.88, 0.78, 0.68] as const)

/**
 * Target-aware dynamic resolution controller:
 * - Tracks effective continuous riding time (ms), completely decoupled from 500ms FPS pill updates.
 * - Excludes pauses, backgrounding, and loading via `uninterrupted === false` or `resetTimers()`.
 * - Prevents 29.9 FPS jitter from downscaling at 30 FPS target (downscale threshold = target - 4.5).
 * - Steps down gradually after >= 4000ms sustained drop; recovers slowly with hysteresis + cooldown.
 * - When disabled, keeps scale locked at 1.0 (hard thermal/memory/pixel caps still apply outside).
 */
export function createDynamicResolutionController(initial: DynamicResolutionOptions) {
  const steps = initial.scaleSteps && initial.scaleSteps.length > 0
    ? initial.scaleSteps
    : DEFAULT_DYNAMIC_SCALE_STEPS
  const downscaleHoldMs = initial.downscaleHoldMs ?? 4_000
  const recoveryHoldMs = initial.recoveryHoldMs ?? 12_000
  const recoveryCooldownMs = initial.recoveryCooldownMs ?? 8_000

  let enabled = initial.enabled
  let targetFps = Math.max(15, Math.min(120, Math.round(initial.targetFps || 60)))
  let stepIndex = 0
  let lowAccumMs = 0
  let stableAccumMs = 0
  let sinceDownscaleMs = recoveryCooldownMs

  function downscaleThreshold(): number {
    // At 30 FPS target, 29.9 / 28 / 27 FPS sampling jitter must never trigger downscale.
    if (targetFps <= 35) return Math.max(15, targetFps - 4.5)
    return Math.max(30, targetFps * 0.78)
  }

  function recoveryThreshold(): number {
    if (targetFps <= 35) return Math.max(18, targetFps - 1.5)
    return Math.max(36, targetFps * 0.92)
  }

  return {
    get scale(): number {
      return enabled ? steps[stepIndex] : 1.0
    },
    get stepIndex(): number {
      return enabled ? stepIndex : 0
    },
    get isDownscaled(): boolean {
      return enabled && stepIndex > 0
    },
    get enabled(): boolean {
      return enabled
    },
    get targetFps(): number {
      return targetFps
    },
    setEnabled(next: boolean) {
      enabled = next
      if (!enabled) {
        stepIndex = 0
        lowAccumMs = 0
        stableAccumMs = 0
      }
    },
    setTargetFps(nextFps: number) {
      if (!Number.isFinite(nextFps) || nextFps <= 0) return
      targetFps = Math.max(15, Math.min(120, Math.round(nextFps)))
      lowAccumMs = 0
      stableAccumMs = 0
    },
    resetTimers() {
      lowAccumMs = 0
      stableAccumMs = 0
    },
    sample(fps: number, uninterrupted: boolean, dtMs: number): { scale: number; changed: boolean; isDownscaled: boolean } {
      if (!enabled) {
        return { scale: 1.0, changed: false, isDownscaled: false }
      }
      if (!uninterrupted || !Number.isFinite(fps) || fps <= 0 || !Number.isFinite(dtMs) || dtMs <= 0) {
        lowAccumMs = 0
        stableAccumMs = 0
        return { scale: steps[stepIndex], changed: false, isDownscaled: stepIndex > 0 }
      }

      sinceDownscaleMs += dtMs
      const lowLimit = downscaleThreshold()
      const highLimit = recoveryThreshold()
      let changed = false

      if (fps < lowLimit) {
        lowAccumMs += dtMs
        stableAccumMs = 0
        if (lowAccumMs >= downscaleHoldMs && stepIndex < steps.length - 1) {
          stepIndex += 1
          lowAccumMs = 0
          sinceDownscaleMs = 0
          changed = true
        }
      } else if (fps >= highLimit && stepIndex > 0) {
        lowAccumMs = 0
        if (sinceDownscaleMs >= recoveryCooldownMs) {
          stableAccumMs += dtMs
          if (stableAccumMs >= recoveryHoldMs) {
            stepIndex -= 1
            stableAccumMs = 0
            changed = true
          }
        }
      } else {
        // Hysteresis deadband: neither drop nor recover
        lowAccumMs = Math.max(0, lowAccumMs - dtMs * 0.5)
        stableAccumMs = 0
      }

      return { scale: steps[stepIndex], changed, isDownscaled: stepIndex > 0 }
    }
  }
}
