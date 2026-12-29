import { describe, expect, it } from 'vitest'
import type { SegmentProfileSource } from '../../../shared/pacerPhysics'
import {
  createLocalPacerController
} from './localPacerController'
import { createSquadPeerStore } from './squadPeerStore'
import type { ActivityTelemetryFrame } from './telemetryStore'

function makeFlatSegment(totalTrackMeters = 1200): SegmentProfileSource {
  const step = 5
  const count = Math.floor(totalTrackMeters / step) + 1
  return {
    trackBounds: {
      totalTrackMeters,
      segmentStartMeters: 100,
      segmentEndMeters: 600
    },
    profileGrid: {
      stepMeters: step,
      pointCount: count,
      xMeters: Array.from({ length: count }, () => 0),
      zMeters: Array.from({ length: count }, (_, i) => i * step),
      yAltitudeMeters: Array.from({ length: count }, () => 100),
      gradePercent: Array.from({ length: count }, () => 0),
      curvature: Array.from({ length: count }, () => 0)
    }
  }
}

function makeTelemetryFrame(
  state: 'waiting_for_motion' | 'running' | 'paused',
  phase?: 'warmup' | 'lead_in' | 'in_segment',
  sessionId = 'sess-1'
): ActivityTelemetryFrame {
  return {
    sessionId,
    sample: null,
    snapshot: {
      activity: { state, elapsed_seconds: 10 },
      segment_session: phase ? { segment_id: 'test-seg', phase } : null,
      telemetry: {}
    } as unknown as ActivityTelemetryFrame['snapshot']
  }
}

describe('LocalPacerController', () => {
  it('holds at s = 0 during waiting_for_motion and warmup, then advances on running lead_in/in_segment', () => {
    let now = 1000
    let frame: ActivityTelemetryFrame | null = makeTelemetryFrame('waiting_for_motion', 'warmup')
    const peerStore = createSquadPeerStore()
    const controller = createLocalPacerController({
      telemetryStore: { readLatest: () => frame },
      peerStore,
      route: {
        kind: 'segment',
        segmentId: 'test-seg',
        segment: makeFlatSegment(),
        segmentStartMeters: 100,
        segmentEndMeters: 600
      },
      getRiderWeightKg: () => 75,
      targetWkg: 3.0,
      nowMs: () => now
    })

    // Hold during waiting_for_motion + warmup
    controller.tick(now)
    now += 1000
    controller.tick(now)
    expect(peerStore.readPeers()[0].sMeters).toBe(0)
    expect(peerStore.readPeers()[0].activityState).toBe('waiting')

    // Still holds during running warmup
    frame = makeTelemetryFrame('running', 'warmup')
    now += 1000
    controller.tick(now)
    expect(peerStore.readPeers()[0].sMeters).toBe(0)

    // Enters lead_in + running -> advances with weight-matched power (3.0 * 75 = 225 W)
    frame = makeTelemetryFrame('running', 'lead_in')
    for (let i = 0; i < 60; i += 1) {
      now += 50
      controller.tick(now)
    }
    const peer = peerStore.readPeers()[0]
    expect(peer.activityState).toBe('running')
    expect(peer.powerWatts).toBe(225)
    expect(peer.wkg).toBe(3.0)
    expect(peer.sMeters).toBeGreaterThan(5)
    expect(peer.speedMps).toBeGreaterThan(3)
  })

  it('freezes cleanly on pause and resumes without jumping, falling back to 70 kg for invalid weight', () => {
    let now = 1000
    let frame: ActivityTelemetryFrame | null = makeTelemetryFrame('running', 'in_segment')
    const peerStore = createSquadPeerStore()
    const controller = createLocalPacerController({
      telemetryStore: { readLatest: () => frame },
      peerStore,
      route: { kind: 'alpine-lakeside' },
      getRiderWeightKg: () => Number.NaN,
      targetWkg: 4.0,
      nowMs: () => now
    })

    controller.tick(now)
    for (let i = 0; i < 40; i += 1) {
      now += 50
      controller.tick(now)
    }
    const beforePause = peerStore.readPeers()[0]
    expect(beforePause.powerWatts).toBe(280) // 4.0 * 70 kg fallback
    const pausedDistance = beforePause.sMeters
    expect(pausedDistance).toBeGreaterThan(2)

    // Pause for 5 seconds
    frame = makeTelemetryFrame('paused', 'in_segment')
    now += 5000
    controller.tick(now)
    expect(peerStore.readPeers()[0].activityState).toBe('paused')
    expect(peerStore.readPeers()[0].sMeters).toBeCloseTo(pausedDistance, 6)
    expect(peerStore.readPeers()[0].speedMps).toBe(0)

    // Resume and advance 1 step (0.05 s)
    frame = makeTelemetryFrame('running', 'in_segment')
    now += 50
    controller.tick(now)
    const afterResume = peerStore.readPeers()[0]
    expect(afterResume.activityState).toBe('running')
    expect(afterResume.sMeters).toBeGreaterThan(pausedDistance)
    expect(afterResume.sMeters - pausedDistance).toBeLessThan(2)
  })

  it('records benchmark finish time when crossing segmentEndMeters', () => {
    let now = 1000
    const frame = makeTelemetryFrame('running', 'lead_in')
    const peerStore = createSquadPeerStore()
    const controller = createLocalPacerController({
      telemetryStore: { readLatest: () => frame },
      peerStore,
      route: {
        kind: 'segment',
        segmentId: 'sprint-seg',
        segment: makeFlatSegment(800),
        segmentStartMeters: 50,
        segmentEndMeters: 250
      },
      getRiderWeightKg: () => 70,
      targetWkg: 4.5,
      nowMs: () => now
    })

    controller.tick(now)
    // Simulate 40 seconds at 20 Hz (800 steps) — easily crosses 250 m at 4.5 W/kg on flat.
    for (let i = 0; i < 800; i += 1) {
      now += 50
      controller.tick(now)
    }
    const peer = peerStore.readPeers()[0]
    expect(peer.completed).toBe(true)
    expect(peer.finalSegmentSec).not.toBeNull()
    expect(peer.finalSegmentSec!).toBeGreaterThan(10)
    expect(peer.finalSegmentSec!).toBeLessThan(35)
  })

  it('supports up to 5 incremental pacers and caps requests above 5', () => {
    let now = 1000
    const frame = makeTelemetryFrame('running', 'in_segment')
    const peerStore = createSquadPeerStore()
    const controller = createLocalPacerController({
      telemetryStore: { readLatest: () => frame },
      peerStore,
      route: { kind: 'alpine-lakeside' },
      getRiderWeightKg: () => 70,
      targetWkgs: [2.5, 3.0, 3.5, 4.0, 4.5, 5.5], // 6 requested -> capped to 5
      nowMs: () => now
    })

    controller.tick(now)
    for (let i = 0; i < 40; i += 1) {
      now += 50
      controller.tick(now)
    }

    const peers = peerStore.readPeers()
    expect(peers).toHaveLength(5)
    expect(peerStore.readSelfSlot()).toBe(0)
    expect(peers.map(p => p.slot)).toEqual([1, 2, 3, 4, 5])
    // Higher W/kg pacers travel farther than lower W/kg pacers.
    for (let i = 1; i < peers.length; i += 1) {
      expect(peers[i].sMeters).toBeGreaterThan(peers[i - 1].sMeters)
    }
    controller.stop()
    expect(peerStore.readPeers()).toHaveLength(0)
    expect(peerStore.readSelfSlot()).toBeNull()
  })

  it('holds pacers frozen at s = 0 during pre-start gate (activity === null) and syncs slot-aligned room pacers without resetting surviving kinematics', () => {
    let now = 1000
    let frame: ActivityTelemetryFrame | null = {
      sessionId: null,
      sample: null,
      snapshot: {
        activity: null,
        segment_session: null,
        telemetry: {}
      } as unknown as ActivityTelemetryFrame['snapshot']
    }
    const peerStore = createSquadPeerStore()
    const controller = createLocalPacerController({
      telemetryStore: { readLatest: () => frame },
      peerStore,
      route: {
        kind: 'segment',
        segmentId: 'test-seg',
        segment: makeFlatSegment(),
        segmentStartMeters: 100,
        segmentEndMeters: 600
      },
      getRiderWeightKg: () => 70,
      pacers: [
        { id: 'pacer-1', slot: 2, targetWkg: 3.0 },
        { id: 'pacer-2', slot: 5, targetWkg: 4.0 }
      ],
      nowMs: () => now
    })
    controller.start()
    now += 2000
    controller.tick(now)
    expect(peerStore.readPeers().map(p => [p.peerId, p.slot, p.sMeters, p.activityState])).toEqual([
      ['pacer-1', 2, 0, 'waiting'],
      ['pacer-2', 5, 0, 'waiting']
    ])

    // Unlock on GO!
    frame = makeTelemetryFrame('running', 'lead_in')
    for (let i = 0; i < 40; i += 1) {
      now += 50
      controller.tick(now)
    }
    const beforeEvictDist = controller.getInstances().find(i => i.peerId === 'pacer-1')!.distanceMeters
    expect(beforeEvictDist).toBeGreaterThan(3)

    // Evict tail pacer-2 (slot 5) -> pacer-1 retains exact distance!
    controller.syncPacers([{ id: 'pacer-1', slot: 2, targetWkg: 3.0 }])
    expect(controller.getInstances()).toHaveLength(1)
    expect(controller.getInstances()[0].distanceMeters).toBeCloseTo(beforeEvictDist, 6)
    controller.stop()
  })
})
