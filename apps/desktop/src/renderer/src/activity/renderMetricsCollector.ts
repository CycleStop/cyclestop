import type {
  BaseGraphicsPreset,
  EffectiveSceneDetail,
  GraphicsEffects,
  GraphicsPreset,
  ResolutionPreset,
  RestrictionReason,
  RideRenderSummary
} from '../../../shared/graphicsPreferences'

export type RideRenderSummaryMeta = {
  requestedEngine: string
  actualEngine: string
  fallbackReason?: string | null
  qualityPreset: GraphicsPreset
  basePreset: BaseGraphicsPreset
  sceneDetail: EffectiveSceneDetail
  resolutionPreset: ResolutionPreset
  dynamicResolution: boolean
  effects: GraphicsEffects
  worldId: string
  platform: 'macos' | 'windows' | 'ipados' | 'android'
  appVersion?: string
  buildNumber?: string
  gpuTier?: string
  targetBufferWidth?: number | null
  targetBufferHeight?: number | null
  actualBufferWidth?: number | null
  actualBufferHeight?: number | null
  effectiveFpsCap?: number | null
  dynamicScaleActive?: boolean
  restrictionReasons?: RestrictionReason[]
}

const SLEEP_SPIKE_THRESHOLD_MS = 10_000
const BELOW_30_FPS_FRAME_MS = 1000 / 30

// 64 fixed histogram buckets (256 bytes total, zero per-frame allocation):
// 0..39: 0..40ms (1ms step)
// 40..51: 40..100ms (5ms step)
// 52..59: 100..300ms (25ms step)
// 60..62: 300..1500ms (400ms step)
// 63: >= 1500ms
function bucketForFrameMs(dtMs: number): number {
  if (dtMs <= 0) return 0
  if (dtMs < 40) return Math.floor(dtMs)
  if (dtMs < 100) return 40 + Math.floor((dtMs - 40) / 5)
  if (dtMs < 300) return 52 + Math.floor((dtMs - 100) / 25)
  if (dtMs < 1500) return 60 + Math.floor((dtMs - 300) / 400)
  return 63
}

function bucketUpperBoundMs(bucket: number): number {
  if (bucket < 40) return bucket + 1
  if (bucket < 52) return 40 + (bucket - 40 + 1) * 5
  if (bucket < 60) return 100 + (bucket - 52 + 1) * 25
  if (bucket < 63) return 300 + (bucket - 60 + 1) * 400
  return 1500
}

function round1(value: number): number {
  return Math.round(value * 10) / 10
}

type CollectorState = 'IDLE' | 'SUPPRESSING' | 'ACTIVE' | 'FINALIZED'

export class RideRenderMetricsCollector {
  private readonly hist = new Uint32Array(64)
  private readonly topDistM = new Float64Array(3)
  private readonly topDtMs = new Float64Array(3)
  private readonly topGapMs = new Float64Array(3)
  private topCount = 0

  private state: CollectorState = 'IDLE'
  private suppressRemaining = 0
  private paused = false
  private visible = true
  private ready = false
  private prevFrameAt = 0

  private lastTelemetrySeq = -1
  private lastTelemetryChangeAtMs = 0

  private totalFrames = 0
  private below30Frames = 0
  private longFrame100msCount = 0
  private longFrame250msCount = 0
  private maxFrameMs = 0
  private worstLongFrameRouteSMeters: number | null = null
  private worstLongFrameMs: number | null = null

  private meta: RideRenderSummaryMeta

  constructor(initialMeta: RideRenderSummaryMeta) {
    this.meta = {
      ...initialMeta,
      effects: { ...initialMeta.effects },
      restrictionReasons: [...(initialMeta.restrictionReasons ?? [])]
    }
  }

  updateMeta(patch: Partial<RideRenderSummaryMeta>): void {
    this.meta = {
      ...this.meta,
      ...patch,
      effects: patch.effects ? { ...patch.effects } : this.meta.effects,
      restrictionReasons: patch.restrictionReasons
        ? Array.from(new Set(patch.restrictionReasons))
        : this.meta.restrictionReasons
    }
  }

  recordBackendTransition(actualEngine: string, fallbackReason: string | null): void {
    this.meta.actualEngine = actualEngine
    if (fallbackReason) this.meta.fallbackReason = fallbackReason
    this.suspend(2)
  }

  markReady(): void {
    if (this.state === 'FINALIZED') return
    this.ready = true
    if (!this.paused && this.visible) {
      this.enterSuppressing(2)
    }
  }

  suspend(frames = 2): void {
    if (this.state === 'FINALIZED') return
    this.prevFrameAt = 0
    if (this.ready && !this.paused && this.visible) {
      this.enterSuppressing(frames)
    } else {
      this.state = 'IDLE'
      this.suppressRemaining = 0
    }
  }

  setPaused(paused: boolean): void {
    if (this.state === 'FINALIZED' || this.paused === paused) return
    this.paused = paused
    if (paused) {
      this.prevFrameAt = 0
      this.state = 'IDLE'
      this.suppressRemaining = 0
    } else if (this.ready && this.visible) {
      this.enterSuppressing(2)
    }
  }

  setVisible(visible: boolean): void {
    if (this.state === 'FINALIZED' || this.visible === visible) return
    this.visible = visible
    if (!visible) {
      this.prevFrameAt = 0
      this.state = 'IDLE'
      this.suppressRemaining = 0
    } else if (this.ready && !this.paused) {
      this.enterSuppressing(2)
    }
  }

  private enterSuppressing(frames: number): void {
    this.prevFrameAt = 0
    this.state = 'SUPPRESSING'
    this.suppressRemaining = Math.max(1, frames)
  }

  onFrame(nowMs: number, routeSMeters: number, telemetrySeq?: number): void {
    if (this.state === 'FINALIZED') return
    if (telemetrySeq !== undefined && telemetrySeq !== this.lastTelemetrySeq) {
      this.lastTelemetrySeq = telemetrySeq
      this.lastTelemetryChangeAtMs = nowMs
    }
    if (this.state === 'IDLE' || !this.ready || this.paused || !this.visible) {
      return
    }
    if (this.state === 'SUPPRESSING') {
      this.suppressRemaining -= 1
      if (this.suppressRemaining <= 0) {
        this.prevFrameAt = nowMs
        this.state = 'ACTIVE'
      }
      return
    }

    if (this.prevFrameAt <= 0) {
      this.prevFrameAt = nowMs
      return
    }

    const dtMs = nowMs - this.prevFrameAt
    this.prevFrameAt = nowMs

    if (!Number.isFinite(dtMs) || dtMs <= 0) return

    // Guard against unannounced OS sleep / background freeze > 10s
    if (dtMs > SLEEP_SPIKE_THRESHOLD_MS) {
      this.enterSuppressing(1)
      return
    }

    this.totalFrames += 1
    this.hist[bucketForFrameMs(dtMs)] += 1
    if (dtMs > BELOW_30_FPS_FRAME_MS) {
      this.below30Frames += 1
    }
    if (dtMs > this.maxFrameMs) {
      this.maxFrameMs = dtMs
    }

    if (dtMs > 100) {
      this.longFrame100msCount += 1
      if (dtMs > 250) {
        this.longFrame250msCount += 1
      }
      const dist = Number.isFinite(routeSMeters) ? round1(routeSMeters) : 0
      const gap = this.lastTelemetryChangeAtMs > 0 ? Math.max(0, Math.round(nowMs - this.lastTelemetryChangeAtMs)) : -1
      if (this.worstLongFrameMs === null || dtMs > this.worstLongFrameMs) {
        this.worstLongFrameMs = round1(dtMs)
        this.worstLongFrameRouteSMeters = dist
      }
      this.insertTopLongFrame(dist, round1(dtMs), gap)
    }
  }

  private insertTopLongFrame(distM: number, dtMs: number, gapMs: number): void {
    if (this.topCount < 3) {
      let idx = this.topCount
      this.topCount += 1
      while (idx > 0 && dtMs > this.topDtMs[idx - 1]) {
        this.topDistM[idx] = this.topDistM[idx - 1]
        this.topDtMs[idx] = this.topDtMs[idx - 1]
        this.topGapMs[idx] = this.topGapMs[idx - 1]
        idx -= 1
      }
      this.topDistM[idx] = distM
      this.topDtMs[idx] = dtMs
      this.topGapMs[idx] = gapMs
      return
    }
    if (dtMs <= this.topDtMs[2]) return
    let idx = 2
    while (idx > 0 && dtMs > this.topDtMs[idx - 1]) {
      this.topDistM[idx] = this.topDistM[idx - 1]
      this.topDtMs[idx] = this.topDtMs[idx - 1]
      this.topGapMs[idx] = this.topGapMs[idx - 1]
      idx -= 1
    }
    this.topDistM[idx] = distM
    this.topDtMs[idx] = dtMs
    this.topGapMs[idx] = gapMs
  }

  private percentileFrameMs(ratio: number): number {
    if (this.totalFrames <= 0) return 0
    const target = Math.max(1, Math.ceil(this.totalFrames * ratio))
    let acc = 0
    for (let i = 0; i < 64; i += 1) {
      acc += this.hist[i]
      if (acc >= target) {
        return bucketUpperBoundMs(i)
      }
    }
    return bucketUpperBoundMs(63)
  }

  getLiveDiagnostics(): {
    totalFrames: number
    p95FrameMs: number | null
    longFrameCountOver100ms: number
    longFrameCountOver250ms: number
  } {
    return {
      totalFrames: this.totalFrames,
      p95FrameMs: this.totalFrames > 0 ? this.percentileFrameMs(0.95) : null,
      longFrameCountOver100ms: this.longFrame100msCount,
      longFrameCountOver250ms: this.longFrame250msCount
    }
  }

  buildSummary(nowIso: string = new Date().toISOString()): RideRenderSummary {
    const p50Ms = this.percentileFrameMs(0.5)
    const p90Ms = this.percentileFrameMs(0.9)
    const p95Ms = this.percentileFrameMs(0.95)
    const fpsP50 = p50Ms > 0 ? Math.min(240, round1(1000 / Math.max(1, p50Ms))) : 0
    const fpsP10 = p90Ms > 0 ? Math.min(240, round1(1000 / Math.max(1, p90Ms))) : 0
    const below30FpsRatio =
      this.totalFrames > 0 ? Math.round((this.below30Frames / this.totalFrames) * 10000) / 10000 : 0

    const topLongFrames: { distM: number; dtMs: number; telemetryGapMs: number }[] = []
    for (let i = 0; i < this.topCount; i += 1) {
      topLongFrames.push({
        distM: this.topDistM[i],
        dtMs: this.topDtMs[i],
        telemetryGapMs: this.topGapMs[i]
      })
    }

    return {
      schemaVersion: 1,
      eventName: 'ride_render_summary',
      recordedAtIso: nowIso,
      requestedEngine: this.meta.requestedEngine,
      actualEngine: this.meta.actualEngine,
      fallbackReason: this.meta.fallbackReason ?? null,
      qualityPreset: this.meta.qualityPreset,
      basePreset: this.meta.basePreset,
      sceneDetail: this.meta.sceneDetail,
      resolutionPreset: this.meta.resolutionPreset,
      dynamicResolution: this.meta.dynamicResolution,
      effects: { ...this.meta.effects },
      worldId: this.meta.worldId,
      platform: this.meta.platform,
      appVersion: this.meta.appVersion ?? '0.9.0',
      buildNumber: this.meta.buildNumber ?? '0',
      gpuTier: this.meta.gpuTier ?? 'unknown',
      totalFrames: this.totalFrames,
      fpsP50,
      fpsP10,
      p95FrameMs: p95Ms,
      below30FpsRatio,
      longFrameCountOver100ms: this.longFrame100msCount,
      longFrameCountOver250ms: this.longFrame250msCount,
      maxFrameMs: round1(this.maxFrameMs),
      worstLongFrameRouteSMeters: this.worstLongFrameRouteSMeters,
      worstLongFrameMs: this.worstLongFrameMs,
      topLongFrames,
      targetBufferWidth: this.meta.targetBufferWidth ?? null,
      targetBufferHeight: this.meta.targetBufferHeight ?? null,
      actualBufferWidth: this.meta.actualBufferWidth ?? null,
      actualBufferHeight: this.meta.actualBufferHeight ?? null,
      effectiveFpsCap: this.meta.effectiveFpsCap ?? null,
      dynamicScaleActive: Boolean(this.meta.dynamicScaleActive),
      restrictionReasons: [...(this.meta.restrictionReasons ?? [])]
    }
  }

  finalize(nowIso?: string): RideRenderSummary {
    const summary = this.buildSummary(nowIso)
    this.state = 'FINALIZED'
    return summary
  }
}
