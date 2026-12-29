import type { SquadPeer } from './squadPeerStore'

export const SNAP_THRESHOLD_METERS = 25
export const HARD_SNAP_THRESHOLD_METERS = 80
export const INTERP_DELAY_MS = 280
export const OFFLINE_HIDE_GRACE_MS = 4_000
export const CATCHUP_TAU_SECONDS = 0.7
export const EXTRAPOLATE_TAPER_START_SECONDS = 0.8
export const MAX_EXTRAPOLATE_SECONDS = 1.2
export const ERROR_DECAY_TAU_SECONDS = 0.35
export const STALE_DECEL_TAU_SECONDS = 0.6
export const WHEEL_RADIUS_METERS = 0.34
const MAX_SAMPLE_BUFFER = 16
const CLOCK_OFFSET_EMA_UP = 0.05
const CLOCK_OFFSET_EMA_DOWN = 0.25
const CLOCK_OFFSET_SNAP_MS = 1_500
const MAX_LEAN_RAD = 0.19
const GRAVITY = 9.81
const TAU = Math.PI * 2

/**
 * Computes the shortest signed arc-length difference in `[-loopLength/2, loopLength/2)`.
 * Used for continuous closed loops (`csp-synth-alpine-hairpins`, `alpine-lakeside`).
 */
export function wrapSigned(delta: number, loopLength: number): number {
  if (!Number.isFinite(loopLength) || loopLength <= 0) return delta
  const mod = ((delta % loopLength) + loopLength) % loopLength
  return mod >= loopLength / 2 ? mod - loopLength : mod
}

function wrapPositive(s: number, loopLength: number): number {
  const mod = ((s % loopLength) + loopLength) % loopLength
  return mod >= loopLength ? 0 : mod
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

export type ExtrapolatorFrameContext = {
  /** Monotonic `performance.now()` timestamp in ms. */
  readonly nowPerfMs: number
  /** Frame delta time in seconds. */
  readonly dtSeconds: number
  /** Local rider's current route position `s` in meters. */
  readonly selfS: number
  /** Local rider's active segment ID (used to hide reverse-segment peers on Longjing). */
  readonly localSegmentId: string | null
  /** Positive loop length in meters for continuous/closed loops, or `null` for open routes. */
  readonly loopLengthMeters: number | null
  /** True on bidirectional turnaround loops (Longjing) where reverse-direction peers are hidden in 3D. */
  readonly isTurnaroundLoop: boolean
  /** Optional curvature sampler for lean angle calculation. */
  readonly sampleCurvature?: (s: number) => number
}

export type PeerVisualState = {
  readonly peerId: string
  slot: number
  sVis: number
  vVis: number
  sNet: number
  vNet: number
  errS: number
  crank: number
  wheel: number
  rpm: number
  lean: number
  isCoasting: boolean
  lastNetSeq: number
  lastPktPerfMs: number
  lastServerSampleMs: number
  offlineSincePerfMs: number | null
  visibleIn3D: boolean
  signedDeltaMeters: number
  snappedThisFrame: boolean
}

type PeerSample = {
  tMs: number
  sMeters: number
  speedMps: number
  cadenceRpm: number
  isCoasting: boolean
}

type RemotePeerTrack = {
  readonly samples: PeerSample[]
  head: number
  count: number
  lastSegmentId: string
  clockOffsetMs: number
  hasClockOffset: boolean
  lastSamplePerfMs: number
  wasBuffering: boolean
}

function createRemotePeerTrack(segmentId: string): RemotePeerTrack {
  const samples: PeerSample[] = new Array(MAX_SAMPLE_BUFFER)
  for (let i = 0; i < MAX_SAMPLE_BUFFER; i += 1) {
    samples[i] = { tMs: 0, sMeters: 0, speedMps: 0, cadenceRpm: 0, isCoasting: true }
  }
  return {
    samples,
    head: 0,
    count: 0,
    lastSegmentId: segmentId,
    clockOffsetMs: 0,
    hasClockOffset: false,
    lastSamplePerfMs: 0,
    wasBuffering: true
  }
}

function resetTrackBuffer(track: RemotePeerTrack): void {
  track.head = 0
  track.count = 0
  track.wasBuffering = true
}

function getSampleAt(track: RemotePeerTrack, index: number): PeerSample {
  return track.samples[(track.head + index) % MAX_SAMPLE_BUFFER]
}

function pushSample(
  track: RemotePeerTrack,
  tMs: number,
  sMeters: number,
  speedMps: number,
  cadenceRpm: number,
  isCoasting: boolean
): void {
  let slot: PeerSample
  if (track.count === MAX_SAMPLE_BUFFER) {
    slot = track.samples[track.head]
    track.head = (track.head + 1) % MAX_SAMPLE_BUFFER
  } else {
    slot = track.samples[(track.head + track.count) % MAX_SAMPLE_BUFFER]
    track.count += 1
  }
  slot.tMs = tMs
  slot.sMeters = sMeters
  slot.speedMps = speedMps
  slot.cadenceRpm = cadenceRpm
  slot.isCoasting = isCoasting
  track.lastSamplePerfMs = tMs
}

function dropOldestSamples(track: RemotePeerTrack, dropCount: number): void {
  const n = Math.min(dropCount, Math.max(0, track.count - 1))
  if (n <= 0) return
  track.head = (track.head + n) % MAX_SAMPLE_BUFFER
  track.count -= n
}

/**
 * 60 fps Dual-Mode Peer Visual Tracker:
 * - Remote squad peers (`!peer.isLocalPacer`): server-timestamped snapshot interpolation buffer
 *   (`INTERP_DELAY_MS = 280`) with monotone-safe Cubic Hermite interpolation, tapered bounded
 *   extrapolation, velocity-bounded smooth catch-up (zero micro-teleports / zero backward jitter),
 *   reconnect `seq`-reset safety, segment-switch reset, and 4 s offline hide grace window.
 * - Local pacers (`peer.isLocalPacer`): zero-latency direct dead-reckoning extrapolator.
 */
export class PeerExtrapolator {
  private readonly states = new Map<string, PeerVisualState>()
  private readonly tracks = new Map<string, RemotePeerTrack>()
  private readonly activeIds = new Set<string>()

  clear(): void {
    this.states.clear()
    this.tracks.clear()
    this.activeIds.clear()
  }

  getState(peerId: string): PeerVisualState | undefined {
    return this.states.get(peerId)
  }

  update(
    peers: readonly SquadPeer[],
    ctx: ExtrapolatorFrameContext
  ): ReadonlyMap<string, PeerVisualState> {
    const dt = Number.isFinite(ctx.dtSeconds) ? clamp(ctx.dtSeconds, 0, 0.1) : 0
    const loopLen =
      ctx.loopLengthMeters !== null && Number.isFinite(ctx.loopLengthMeters) && ctx.loopLengthMeters > 0
        ? ctx.loopLengthMeters
        : null

    this.activeIds.clear()

    for (let i = 0; i < peers.length; i += 1) {
      const peer = peers[i]
      this.activeIds.add(peer.peerId)

      let state = this.states.get(peer.peerId)
      let track = this.tracks.get(peer.peerId)
      let snapped = false
      let newlyCreated = false

      if (!state || !track) {
        const initS = loopLen ? wrapPositive(peer.sMeters, loopLen) : peer.sMeters
        const isLive = peer.online && !peer.stale && peer.activityState === 'running'
        const initV = isLive ? Math.max(0, peer.speedMps) : 0
        const initRpm = isLive ? Math.max(0, peer.cadenceRpm) : 0
        const initCoasting = !isLive || peer.isCoasting || initRpm < 2
        const offlineSincePerfMs = !peer.online && !peer.isLocalPacer ? ctx.nowPerfMs : null

        state = {
          peerId: peer.peerId,
          slot: peer.slot,
          sVis: initS,
          vVis: initV,
          sNet: initS,
          vNet: Math.max(0, peer.speedMps),
          errS: 0,
          crank: 0,
          wheel: 0,
          rpm: initRpm,
          lean: 0,
          isCoasting: initCoasting,
          lastNetSeq: peer.seq,
          lastPktPerfMs: ctx.nowPerfMs,
          lastServerSampleMs: peer.lastStateAtMs,
          offlineSincePerfMs,
          visibleIn3D: true,
          signedDeltaMeters: 0,
          snappedThisFrame: true
        }
        track = createRemotePeerTrack(peer.activeSegmentId)
        if (peer.lastStateAtMs > 0) {
          track.clockOffsetMs = ctx.nowPerfMs - peer.lastStateAtMs
          track.hasClockOffset = true
        }
        pushSample(
          track,
          ctx.nowPerfMs,
          initS,
          Math.max(0, peer.speedMps),
          Math.max(0, peer.cadenceRpm),
          initCoasting
        )
        this.states.set(peer.peerId, state)
        this.tracks.set(peer.peerId, track)
        snapped = true
        newlyCreated = true
      } else {
        state.slot = peer.slot
        state.snappedThisFrame = false

        // Track offline grace window transitions for remote peers.
        let wasOfflineHidden = false
        if (!peer.online && !peer.isLocalPacer) {
          if (state.offlineSincePerfMs === null) {
            state.offlineSincePerfMs = ctx.nowPerfMs
          }
        } else if (state.offlineSincePerfMs !== null) {
          wasOfflineHidden = ctx.nowPerfMs - state.offlineSincePerfMs >= OFFLINE_HIDE_GRACE_MS
          state.offlineSincePerfMs = null
        }

        const segmentSwitched =
          peer.activeSegmentId.length > 0 &&
          track.lastSegmentId.length > 0 &&
          peer.activeSegmentId !== track.lastSegmentId

        if (segmentSwitched || wasOfflineHidden) {
          const resetS = loopLen ? wrapPositive(peer.sMeters, loopLen) : peer.sMeters
          const isLive = peer.online && !peer.stale && peer.activityState === 'running'
          const resetV = isLive ? Math.max(0, peer.speedMps) : 0
          const resetRpm = isLive ? Math.max(0, peer.cadenceRpm) : 0
          const resetCoasting = !isLive || peer.isCoasting || resetRpm < 2

          resetTrackBuffer(track)
          track.lastSegmentId = peer.activeSegmentId
          if (peer.lastStateAtMs > 0) {
            track.clockOffsetMs = ctx.nowPerfMs - peer.lastStateAtMs
            track.hasClockOffset = true
          }
          pushSample(
            track,
            ctx.nowPerfMs,
            resetS,
            Math.max(0, peer.speedMps),
            Math.max(0, peer.cadenceRpm),
            resetCoasting
          )

          state.sVis = resetS
          state.vVis = resetV
          state.sNet = resetS
          state.vNet = Math.max(0, peer.speedMps)
          state.errS = 0
          state.rpm = resetRpm
          state.isCoasting = resetCoasting
          state.lastNetSeq = peer.seq
          state.lastServerSampleMs = peer.lastStateAtMs
          state.lastPktPerfMs = ctx.nowPerfMs
          state.snappedThisFrame = true
          snapped = true
        } else {
          if (track.lastSegmentId.length === 0 && peer.activeSegmentId.length > 0) {
            track.lastSegmentId = peer.activeSegmentId
          }

          // Accept new samples on seq change (including reconnect seq reset 300 -> 1) OR newer server timestamp.
          const isNewSample =
            peer.seq !== state.lastNetSeq || peer.lastStateAtMs > state.lastServerSampleMs

          if (peer.isLocalPacer) {
            if (isNewSample) {
              const nextNetS = loopLen ? wrapPositive(peer.sMeters, loopLen) : peer.sMeters
              // Evaluate the prior trajectory at ctx.nowPerfMs so constant-velocity updates
              // produce deltaE ≈ 0 instead of accumulating -v*dt frame lag.
              const prevDtPkt = Math.max(0, (ctx.nowPerfMs - state.lastPktPerfMs) / 1000)
              let visAtNow = state.sVis
              if (!peer.stale && peer.activityState === 'running' && prevDtPkt > 0) {
                const predictedAtNow =
                  state.sNet +
                  state.vNet * Math.min(prevDtPkt, MAX_EXTRAPOLATE_SECONDS) +
                  state.errS * Math.exp(-prevDtPkt / ERROR_DECAY_TAU_SECONDS)
                const forwardDelta = loopLen
                  ? wrapSigned(predictedAtNow - state.sVis, loopLen)
                  : predictedAtNow - state.sVis
                if (forwardDelta > 0) {
                  visAtNow = loopLen ? wrapPositive(predictedAtNow, loopLen) : predictedAtNow
                }
              }
              const deltaE = loopLen
                ? wrapSigned(visAtNow - nextNetS, loopLen)
                : visAtNow - nextNetS

              if (Math.abs(deltaE) > SNAP_THRESHOLD_METERS) {
                state.errS = 0
                state.sVis = nextNetS
                snapped = true
                state.snappedThisFrame = true
              } else {
                state.errS = deltaE
              }

              state.sNet = nextNetS
              state.vNet = Math.max(0, peer.speedMps)
              state.lastNetSeq = peer.seq
              state.lastServerSampleMs = peer.lastStateAtMs
              state.lastPktPerfMs = ctx.nowPerfMs
            }
          } else if (isNewSample && peer.online) {
            const nextNetS = loopLen ? wrapPositive(peer.sMeters, loopLen) : peer.sMeters
            const nextSpeed = Math.max(0, peer.speedMps)
            const nextRpm = Math.max(0, peer.cadenceRpm)
            const nextCoasting = peer.isCoasting || nextRpm < 2

            let samplePerfMs: number
            if (peer.lastStateAtMs > 0 && peer.lastStateAtMs > state.lastServerSampleMs) {
              const rawOffset = ctx.nowPerfMs - peer.lastStateAtMs
              if (!track.hasClockOffset || Math.abs(rawOffset - track.clockOffsetMs) > CLOCK_OFFSET_SNAP_MS) {
                track.clockOffsetMs = rawOffset
                track.hasClockOffset = true
              } else {
                const alpha = rawOffset < track.clockOffsetMs ? CLOCK_OFFSET_EMA_DOWN : CLOCK_OFFSET_EMA_UP
                track.clockOffsetMs += (rawOffset - track.clockOffsetMs) * alpha
              }
              const mapped = peer.lastStateAtMs + track.clockOffsetMs
              samplePerfMs = track.count > 0 ? Math.max(track.lastSamplePerfMs + 1, mapped) : mapped
            } else {
              samplePerfMs = track.count > 0 ? Math.max(track.lastSamplePerfMs + 1, ctx.nowPerfMs) : ctx.nowPerfMs
            }

            const prevLast = track.count > 0 ? getSampleAt(track, track.count - 1) : null
            const jumpDist = prevLast
              ? (loopLen ? wrapSigned(nextNetS - prevLast.sMeters, loopLen) : nextNetS - prevLast.sMeters)
              : 0

            if (prevLast && Math.abs(jumpDist) > HARD_SNAP_THRESHOLD_METERS) {
              // Portal warp or very large discontinuity: reset buffer and snap cleanly.
              resetTrackBuffer(track)
              pushSample(track, ctx.nowPerfMs, nextNetS, nextSpeed, nextRpm, nextCoasting)
              state.sVis = nextNetS
              state.vVis = peer.stale || peer.activityState !== 'running' ? 0 : nextSpeed
              state.errS = 0
              state.rpm = peer.stale || peer.activityState !== 'running' ? 0 : nextRpm
              state.isCoasting = peer.stale || peer.activityState !== 'running' || nextCoasting
              state.snappedThisFrame = true
              snapped = true
            } else {
              pushSample(track, samplePerfMs, nextNetS, nextSpeed, nextRpm, nextCoasting)
            }

            state.sNet = nextNetS
            state.vNet = nextSpeed
            state.lastNetSeq = peer.seq
            state.lastServerSampleMs = peer.lastStateAtMs
            state.lastPktPerfMs = ctx.nowPerfMs
          }
        }
      }

      if (!newlyCreated) {
        if (peer.isLocalPacer) {
          this.advanceLocalPacer(peer, state, ctx.nowPerfMs, dt, loopLen, snapped)
        } else if (!snapped) {
          this.advanceRemotePeer(peer, state, track, ctx.nowPerfMs, dt, loopLen)
        }
      }

      // Integrate wheel and crank rotation.
      if (dt > 0) {
        state.wheel += (state.vVis / WHEEL_RADIUS_METERS) * dt
        if (!state.isCoasting && state.rpm > 0) {
          state.crank += (state.rpm / 60) * TAU * dt
        }
        if (ctx.sampleCurvature) {
          const curv = ctx.sampleCurvature(state.sVis)
          const targetLean = clamp(-(state.vVis * state.vVis * curv) / GRAVITY, -MAX_LEAN_RAD, MAX_LEAN_RAD)
          state.lean += (targetLean - state.lean) * -Math.expm1(-dt / 0.22)
        } else {
          state.lean = 0
        }
      }

      // Determine 3D visibility:
      // - Longjing turnaroundLoop hides peers on the opposite segment.
      // - Offline remote peers remain visible during OFFLINE_HIDE_GRACE_MS (4 s) before hiding.
      const reverseSegmentHidden =
        ctx.isTurnaroundLoop &&
        ctx.localSegmentId !== null &&
        peer.activeSegmentId.length > 0 &&
        peer.activeSegmentId !== ctx.localSegmentId
      const offlineHidden =
        !peer.online &&
        !peer.isLocalPacer &&
        state.offlineSincePerfMs !== null &&
        ctx.nowPerfMs - state.offlineSincePerfMs >= OFFLINE_HIDE_GRACE_MS
      state.visibleIn3D = !reverseSegmentHidden && !offlineHidden

      state.signedDeltaMeters = loopLen
        ? wrapSigned(state.sVis - ctx.selfS, loopLen)
        : state.sVis - ctx.selfS
    }

    // Prune states for peers no longer present.
    for (const id of this.states.keys()) {
      if (!this.activeIds.has(id)) {
        this.states.delete(id)
        this.tracks.delete(id)
      }
    }

    return this.states
  }

  private advanceLocalPacer(
    peer: SquadPeer,
    state: PeerVisualState,
    nowPerfMs: number,
    dt: number,
    loopLen: number | null,
    snapped: boolean
  ): void {
    const dtPkt = Math.max(0, (nowPerfMs - state.lastPktPerfMs) / 1000)
    if (!peer.stale && peer.activityState === 'running') {
      const extrapolated =
        state.sNet +
        state.vNet * Math.min(dtPkt, MAX_EXTRAPOLATE_SECONDS) +
        state.errS * Math.exp(-dtPkt / ERROR_DECAY_TAU_SECONDS)

      if (!snapped && state.vNet >= 0) {
        const forwardDelta = loopLen
          ? wrapSigned(extrapolated - state.sVis, loopLen)
          : extrapolated - state.sVis
        if (forwardDelta >= 0) {
          state.sVis = loopLen ? wrapPositive(extrapolated, loopLen) : extrapolated
        }
      } else {
        state.sVis = loopLen ? wrapPositive(extrapolated, loopLen) : extrapolated
      }

      state.vVis = dtPkt <= MAX_EXTRAPOLATE_SECONDS ? state.vNet : 0
      state.rpm = Math.max(0, peer.cadenceRpm)
      state.isCoasting = peer.isCoasting || state.rpm < 2
    } else if (peer.stale) {
      state.vVis = state.vVis * Math.exp(-dt / STALE_DECEL_TAU_SECONDS)
      if (state.vVis < 0.05) state.vVis = 0
      state.rpm = 0
      state.isCoasting = true
    } else {
      state.vVis = 0
      state.rpm = 0
      state.isCoasting = true
    }
  }

  private advanceRemotePeer(
    peer: SquadPeer,
    state: PeerVisualState,
    track: RemotePeerTrack,
    nowPerfMs: number,
    dt: number,
    loopLen: number | null
  ): void {
    if (!peer.online) {
      // Glide smoothly with STALE_DECEL_TAU_SECONDS deceleration during the 4 s grace window.
      state.vVis = state.vVis * Math.exp(-dt / STALE_DECEL_TAU_SECONDS)
      if (state.vVis < 0.05) state.vVis = 0
      if (
        dt > 0 &&
        state.vVis > 0 &&
        (state.offlineSincePerfMs === null || nowPerfMs - state.offlineSincePerfMs < OFFLINE_HIDE_GRACE_MS)
      ) {
        const nextS = state.sVis + state.vVis * dt
        state.sVis = loopLen ? wrapPositive(nextS, loopLen) : nextS
      }
      state.rpm = 0
      state.isCoasting = true
      return
    }

    if (peer.stale) {
      // Hold sVis while smoothly decelerating visual wheel speed to 0 over 0.6 s.
      state.vVis = state.vVis * Math.exp(-dt / STALE_DECEL_TAU_SECONDS)
      if (state.vVis < 0.05) state.vVis = 0
      state.rpm = 0
      state.isCoasting = true
      return
    }

    if (peer.activityState !== 'running') {
      state.vVis = 0
      state.rpm = 0
      state.isCoasting = true
      return
    }

    if (track.count === 0) {
      state.vVis = 0
      state.rpm = 0
      state.isCoasting = true
      return
    }

    const renderPerfMs = nowPerfMs - INTERP_DELAY_MS
    const first = getSampleAt(track, 0)
    const last = getSampleAt(track, track.count - 1)

    let sTarget: number
    let vTarget: number
    let targetRpm: number
    let targetCoasting: boolean
    let hardSnap = false
    let dtMove = dt

    if (renderPerfMs <= first.tMs) {
      // Buffer warming up (< INTERP_DELAY_MS since initial sample): hold smoothly at initial sample.
      sTarget = first.sMeters
      vTarget = 0
      targetRpm = first.cadenceRpm
      targetCoasting = first.isCoasting
      track.wasBuffering = true
    } else if (renderPerfMs <= last.tMs && track.count >= 2) {
      // Case A: Interpolation — find bracket [a, b] containing renderPerfMs.
      let bracketIdx = 0
      for (let k = 0; k < track.count - 1; k += 1) {
        const nextSample = getSampleAt(track, k + 1)
        if (renderPerfMs <= nextSample.tMs) {
          bracketIdx = k
          break
        }
        bracketIdx = k
      }
      if (bracketIdx > 0) {
        dropOldestSamples(track, bracketIdx)
      }

      const a = getSampleAt(track, 0)
      const b = getSampleAt(track, 1)
      const spanMs = Math.max(1, b.tMs - a.tMs)
      const spanSec = spanMs / 1000
      const u = clamp((renderPerfMs - a.tMs) / spanMs, 0, 1)
      const ds = loopLen ? wrapSigned(b.sMeters - a.sMeters, loopLen) : b.sMeters - a.sMeters

      if (Math.abs(ds) > HARD_SNAP_THRESHOLD_METERS) {
        sTarget = loopLen ? wrapPositive(b.sMeters, loopLen) : b.sMeters
        vTarget = Math.max(0, b.speedMps)
        hardSnap = true
      } else if (ds > 0) {
        // Monotone-safe Fritsch-Carlson Cubic Hermite interpolation (zero overshoot, zero backward dip).
        let m0 = Math.max(0, a.speedMps * spanSec)
        let m1 = Math.max(0, b.speedMps * spanSec)
        const alpha = m0 / ds
        const beta = m1 / ds
        const hSq = alpha * alpha + beta * beta
        if (hSq > 9) {
          const tau = 3 / Math.sqrt(hSq)
          m0 *= tau
          m1 *= tau
        }
        const u2 = u * u
        const u3 = u2 * u
        const p = (-2 * u3 + 3 * u2) * ds + (u3 - 2 * u2 + u) * m0 + (u3 - u2) * m1
        const dp = (6 * u - 6 * u2) * ds + (3 * u2 - 4 * u + 1) * m0 + (3 * u2 - 2 * u) * m1
        sTarget = loopLen ? wrapPositive(a.sMeters + p, loopLen) : a.sMeters + p
        vTarget = Math.max(0, dp / spanSec)
      } else {
        sTarget = loopLen ? wrapPositive(a.sMeters + u * ds, loopLen) : a.sMeters + u * ds
        vTarget = Math.max(0, a.speedMps + (b.speedMps - a.speedMps) * u)
      }

      targetRpm = Math.max(0, a.cadenceRpm + (b.cadenceRpm - a.cadenceRpm) * u)
      targetCoasting = (u < 0.5 ? a.isCoasting : b.isCoasting) || targetRpm < 2
      dtMove = track.wasBuffering ? Math.min(dt, Math.max(0, (renderPerfMs - first.tMs) / 1000)) : dt
      track.wasBuffering = false
    } else {
      // Case B: Bounded Extrapolation (packet late/dropped) with smooth C1 speed taper after 0.8 s.
      if (track.count > 1) {
        dropOldestSamples(track, track.count - 1)
      }
      const extraSec = Math.max(0, (renderPerfMs - last.tMs) / 1000)
      const taperSpan = Math.max(0.05, MAX_EXTRAPOLATE_SECONDS - EXTRAPOLATE_TAPER_START_SECONDS)
      let effTime: number
      let vMult: number
      if (extraSec <= EXTRAPOLATE_TAPER_START_SECONDS) {
        effTime = extraSec
        vMult = 1
      } else if (extraSec < MAX_EXTRAPOLATE_SECONDS) {
        const t = extraSec - EXTRAPOLATE_TAPER_START_SECONDS
        effTime = EXTRAPOLATE_TAPER_START_SECONDS + t - (t * t) / (2 * taperSpan)
        vMult = 1 - t / taperSpan
      } else {
        effTime = EXTRAPOLATE_TAPER_START_SECONDS + taperSpan * 0.5
        vMult = 0
      }

      const rawTarget = last.sMeters + last.speedMps * effTime
      sTarget = loopLen ? wrapPositive(rawTarget, loopLen) : rawTarget
      vTarget = Math.max(0, last.speedMps * vMult)
      targetRpm = vMult > 0 ? Math.max(0, last.cadenceRpm * vMult) : 0
      targetCoasting = last.isCoasting || vMult <= 0 || targetRpm < 2
      dtMove = track.wasBuffering ? Math.min(dt, Math.max(0, (renderPerfMs - last.tMs) / 1000)) : dt
      track.wasBuffering = false
    }

    // Smooth visual convergence (velocity-bounded catch-up, zero backward jitter).
    const rawErr = loopLen ? wrapSigned(sTarget - state.sVis, loopLen) : sTarget - state.sVis
    if (hardSnap || Math.abs(rawErr) > HARD_SNAP_THRESHOLD_METERS) {
      state.sVis = loopLen ? wrapPositive(sTarget, loopLen) : sTarget
      state.vVis = vTarget
      state.errS = 0
      state.snappedThisFrame = true
    } else {
      const predictedVis = loopLen
        ? wrapPositive(state.sVis + vTarget * dtMove, loopLen)
        : state.sVis + vTarget * dtMove
      const err = loopLen ? wrapSigned(sTarget - predictedVis, loopLen) : sTarget - predictedVis
      const minV = Math.max(0, vTarget * 0.55)
      const maxV = Math.max(vTarget * 1.45, vTarget + 6.0)
      const vEff = clamp(vTarget + err / CATCHUP_TAU_SECONDS, minV, maxV)
      const nextS = state.sVis + vEff * dtMove
      state.sVis = loopLen ? wrapPositive(nextS, loopLen) : nextS
      state.vVis = vEff
      state.errS = loopLen ? wrapSigned(state.sVis - sTarget, loopLen) : state.sVis - sTarget
    }

    state.rpm = targetRpm
    state.isCoasting = targetCoasting
  }
}

export function createPeerExtrapolator(): PeerExtrapolator {
  return new PeerExtrapolator()
}
