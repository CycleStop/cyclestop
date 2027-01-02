import CycleStopCore
import Foundation
import Observation

/// 4–5Hz deduplicated fast-gauge slice observed ONLY by `DualRingPowerCadenceGauge`.
/// Splitting this from `AppShellStore` prevents 20Hz Rust telemetry from invalidating
/// `MainShellView`, `CycleKitRailShell`, `CycleKit3dWebViewHost`, or static HUD chrome.
@MainActor
@Observable
final class CockpitGaugeTelemetry {
    var seq: Int64 = 0
    var livePowerW: Int? = nil
    var liveCadenceRpm: Int? = nil
    var liveHeartRateBpm: Int? = nil
    var liveSpeedKmh: Double? = nil
    var gradePct: Double = 0
    var altitudeM: Double? = nil
    var targetWatts: Int = 0
    var powerIsFresh: Bool = false
    var hrIsFresh: Bool = false

    func reset() {
        seq = 0
        livePowerW = nil
        liveCadenceRpm = nil
        liveHeartRateBpm = nil
        liveSpeedKmh = nil
        gradePct = 0
        altitudeM = nil
        targetWatts = 0
        powerIsFresh = false
        hrIsFresh = false
    }

    func applyIfChanged(from delta: ParsedTelemetryDelta) {
        let nextPower = delta.livePowerW
        let nextCad = delta.liveCadenceRpm
        let nextHr = delta.liveHeartRateBpm
        let nextSpeed = delta.liveSpeedKmh.map { ($0 * 10.0).rounded() / 10.0 }
        let nextGrade = (delta.gradePct * 10.0).rounded() / 10.0
        let nextAlt = delta.altitudeM.map { $0.rounded() }
        let nextTarget = delta.targetWatts
        let nextPowerFresh = delta.powerIsFresh
        let nextHrFresh = delta.hrIsFresh

        if livePowerW != nextPower { livePowerW = nextPower }
        if liveCadenceRpm != nextCad { liveCadenceRpm = nextCad }
        if liveHeartRateBpm != nextHr { liveHeartRateBpm = nextHr }
        if liveSpeedKmh != nextSpeed { liveSpeedKmh = nextSpeed }
        if gradePct != nextGrade { gradePct = nextGrade }
        if altitudeM != nextAlt { altitudeM = nextAlt }
        if targetWatts != nextTarget { targetWatts = nextTarget }
        if powerIsFresh != nextPowerFresh { powerIsFresh = nextPowerFresh }
        if hrIsFresh != nextHrFresh { hrIsFresh = nextHrFresh }
        if (seq == 0) != (delta.seq == 0) { seq = delta.seq }
    }
}

/// 1Hz slow-clock & phase-transition slice observed by Cockpit headers, rails, timelines,
/// elevation dock, and squad overlay.
@MainActor
@Observable
final class CockpitClockTelemetry {
    var delta = ParsedTelemetryDelta()
    var localElapsedSec: Int = 0
    var completedStepAverages: [Int: CompletedStepAverage] = [:]
    var completedSectors: [Int: CompletedSectorRecord] = [:]
    var completedEfforts: [SegmentCompletedEffortSummary] = []
    var cleanEffortMaintained: Bool = true
    var squadRanks: [SquadLiveRankEntry] = []

    func reset() {
        delta = ParsedTelemetryDelta()
        localElapsedSec = 0
        completedStepAverages = [:]
        completedSectors = [:]
        completedEfforts = []
        cleanEffortMaintained = true
        squadRanks = []
    }
}

/// Stratified telemetry hub isolating 20Hz Rust telemetry from SwiftUI's global view tree:
/// - **Layer 0 (20Hz, zero UI)**: Direct `onFastPose` callback to `CycleKit3dViewportController.sendPose`
///   and non-`@State` O(1) `RideSessionAccumulator` ingestion.
/// - **Layer 1 (4–5Hz deduplicated)**: `gauge` (`@Observable`), read only by `DualRingPowerCadenceGauge`.
/// - **Layer 2 (1Hz + immediate transitions)**: `clock` (`@Observable`), read by headers/timelines/rails.
/// - **Idle Gate**: When neither riding nor viewing the Devices sheet, high-frequency BLE updates
///   drop before touching any `@Observable` UI property (0 SwiftUI body invalidations).
@MainActor
final class CycleKitTelemetryHub {
    let gauge = CockpitGaugeTelemetry()
    let clock = CockpitClockTelemetry()

    private(set) var latestDelta = ParsedTelemetryDelta()
    private(set) var accumulator = RideSessionAccumulator()

    /// Direct 20Hz zero-UI fast path wired to `CycleKit3dViewportController.sendPose`.
    var onFastPose: ((ParsedTelemetryDelta) -> Void)?
    /// Throttled 4Hz (250ms) callback for Squad peer sync (`rebuildSquadRanks` + `updateSquadPeers`).
    var onSquadSyncTick: ((ParsedTelemetryDelta) -> Void)?
    /// Callback invoked on ride-state transitions (step/sector/finish gate) without touching SwiftUI `@State`.
    var onRideTransitionSample: ((_ previous: ParsedTelemetryDelta, _ next: ParsedTelemetryDelta) -> Void)?

    private var isRideActive: Bool = false
    private var isDeviceSheetVisible: Bool = false
    private var isPaused: Bool = false
    private(set) var recentHrBpm: [Double] = []

    private var lastGaugePublishMs: Int64 = 0
    private var lastClockPublishMs: Int64 = 0
    private var lastSquadSyncMs: Int64 = 0

    private let gaugeMinIntervalMs: Int64 = 200 // 5Hz ceiling
    private let clockMinIntervalMs: Int64 = 950 // 1Hz ceiling
    private let squadMinIntervalMs: Int64 = 250 // 4Hz ceiling

    func setRideActive(_ active: Bool) {
        isRideActive = active
        if !active {
            onFastPose = nil
            onSquadSyncTick = nil
            onRideTransitionSample = nil
            isPaused = false
        }
    }

    func setDeviceSheetVisible(_ visible: Bool) {
        isDeviceSheetVisible = visible
    }

    func setPaused(_ paused: Bool) {
        isPaused = paused
    }

    func resetForNewRide() {
        latestDelta = ParsedTelemetryDelta()
        accumulator = RideSessionAccumulator()
        recentHrBpm.removeAll(keepingCapacity: true)
        gauge.reset()
        clock.reset()
        lastGaugePublishMs = 0
        lastClockPublishMs = 0
        lastSquadSyncMs = 0
        isPaused = false
    }

    func advanceLocalClockIfRunning() {
        guard isRideActive, !isPaused else { return }
        clock.localElapsedSec += 1
    }

    func finalizeActiveStepAverages(forStepIndex idx: Int) {
        let summary = accumulator.finalizeActiveStepAverages()
        clock.completedStepAverages[idx] = CompletedStepAverage(
            avgPowerW: summary.avgPowerW,
            avgHrBpm: summary.avgHrBpm,
            avgCadenceRpm: summary.avgCadenceRpm
        )
    }

    func resetActiveStepCounters() {
        accumulator.resetActiveStepCounters()
    }

    func ingestFromRuntime(_ next: ParsedTelemetryDelta) {
        let previous = latestDelta
        latestDelta = next

        // Idle gate: when not riding and devices sheet is closed, ignore background BLE ticks completely.
        guard isRideActive || isDeviceSheetVisible else { return }

        let nowMs = Int64(Date().timeIntervalSince1970 * 1000)

        if isRideActive {
            if let hr = next.liveHeartRateBpm, hr > 0 {
                recentHrBpm.append(Double(hr))
                if recentHrBpm.count > 30 {
                    recentHrBpm.removeFirst(recentHrBpm.count - 30)
                }
            }
            if !isPaused {
                let secBucket = max(Int(next.elapsedS.rounded(.down)), clock.localElapsedSec)
                accumulator.ingest(
                    secondBucket: secBucket,
                    livePowerW: next.livePowerW,
                    liveHeartRateBpm: next.liveHeartRateBpm,
                    liveCadenceRpm: next.liveCadenceRpm
                )
                if !next.cleanEffort && clock.cleanEffortMaintained {
                    clock.cleanEffortMaintained = false
                }
                onRideTransitionSample?(previous, next)
                onFastPose?(next)

                if nowMs - lastSquadSyncMs >= squadMinIntervalMs {
                    lastSquadSyncMs = nowMs
                    onSquadSyncTick?(next)
                }
            }
        }

        // Layer 1: 4–5Hz deduplicated gauge update
        let freshnessChanged = (previous.powerIsFresh != next.powerIsFresh)
            || (previous.hrIsFresh != next.hrIsFresh)
            || (previous.targetWatts != next.targetWatts)
            || (previous.seq == 0 && next.seq > 0)
        if freshnessChanged || (nowMs - lastGaugePublishMs >= gaugeMinIntervalMs) {
            lastGaugePublishMs = nowMs
            gauge.applyIfChanged(from: next)
        }

        // Layer 2: 1Hz slow clock update (or immediate on state/phase/step/sector transitions)
        let structuralTransition = (previous.activityState != next.activityState)
            || (previous.activeStepIndex != next.activeStepIndex)
            || (previous.activeSectorIndex != next.activeSectorIndex)
            || (previous.lapPhase != next.lapPhase)
            || (previous.lapIndex != next.lapIndex)
            || (previous.cleanEffort != next.cleanEffort)
            || (previous.seq == 0 && next.seq > 0)
        if structuralTransition || (nowMs - lastClockPublishMs >= clockMinIntervalMs) {
            lastClockPublishMs = nowMs
            clock.delta = next
        }
    }
}
