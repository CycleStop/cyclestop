import Foundation

// MARK: - Read-Only Immutable HUD Telemetry Projection (<= 10Hz, Zero BLE Write Access)

/// Explicit freshness & validity state for each read-only HUD telemetry field.
/// Distinguishes legitimate `0` values from missing, stale, and disconnected sensors.
public enum HudFieldValueState: Sendable, Equatable {
    case value(Double)
    case missing
    case stale
    case disconnected

    public var numericValue: Double? {
        if case .value(let v) = self { return v }
        return nil
    }
}

/// Immutable read-only snapshot projected strictly for Cockpit HUD widgets.
/// Strictly limited to the 7 whitelisted fields:
/// `elapsedSec` (required), `powerW`, `heartRateBpm`, `cadenceRpm`, `gradePct`, `progress01`,
/// and optional `speedKmh`. Never holds BLE write handles, device IDs, or account info.
public struct HudTelemetrySnapshot: Sendable, Equatable {
    public let sampleTimestampMs: Int64
    public let elapsedSec: HudFieldValueState
    public let powerW: HudFieldValueState
    public let heartRateBpm: HudFieldValueState
    public let cadenceRpm: HudFieldValueState
    public let gradePct: HudFieldValueState
    public let progress01: HudFieldValueState
    public let speedKmh: HudFieldValueState

    public static let emptyDisconnected = HudTelemetrySnapshot(
        sampleTimestampMs: 0,
        elapsedSec: .value(0),
        powerW: .disconnected,
        heartRateBpm: .disconnected,
        cadenceRpm: .disconnected,
        gradePct: .missing,
        progress01: .value(0),
        speedKmh: .disconnected
    )

    public init(
        sampleTimestampMs: Int64,
        elapsedSec: HudFieldValueState,
        powerW: HudFieldValueState,
        heartRateBpm: HudFieldValueState,
        cadenceRpm: HudFieldValueState,
        gradePct: HudFieldValueState,
        progress01: HudFieldValueState,
        speedKmh: HudFieldValueState
    ) {
        self.sampleTimestampMs = sampleTimestampMs
        self.elapsedSec = elapsedSec
        self.powerW = powerW
        self.heartRateBpm = heartRateBpm
        self.cadenceRpm = cadenceRpm
        self.gradePct = gradePct
        self.progress01 = progress01
        self.speedKmh = speedKmh
    }

    public func state(forField field: String) -> HudFieldValueState {
        switch field {
        case "elapsedSec": return elapsedSec
        case "powerW": return powerW
        case "heartRateBpm": return heartRateBpm
        case "cadenceRpm": return cadenceRpm
        case "gradePct": return gradePct
        case "progress01": return progress01
        case "speedKmh": return speedKmh
        default: return .missing
        }
    }

    public func formattedDisplayValue(
        forField field: String,
        emptyFallback: String = "--"
    ) -> String {
        let st = state(forField: field)
        switch st {
        case .missing, .stale, .disconnected:
            return emptyFallback
        case .value(let raw):
            guard raw.isFinite else { return emptyFallback }
            switch field {
            case "elapsedSec":
                return SegmentsCatalogModel.formatDurationClock(Int(max(0, raw).rounded(.down)))
            case "powerW":
                return "\(Int(max(0, raw).rounded()))"
            case "heartRateBpm":
                return "\(Int(max(0, raw).rounded()))"
            case "cadenceRpm":
                return "\(Int(max(0, raw).rounded()))"
            case "gradePct":
                let rounded = (raw * 10.0).rounded() / 10.0
                if rounded == 0 { return "0.0%" }
                return String(format: "%+.1f%%", rounded)
            case "progress01":
                let pct = min(max(raw, 0.0), 1.0) * 100.0
                return "\(Int(pct.rounded()))%"
            case "speedKmh":
                return String(format: "%.1f", max(0, raw))
            default:
                return emptyFallback
            }
        }
    }

    public static func unitLabel(forField field: String) -> String {
        switch field {
        case "elapsedSec": return "用时"
        case "powerW": return "W"
        case "heartRateBpm": return "BPM"
        case "cadenceRpm": return "RPM"
        case "gradePct": return "坡度"
        case "progress01": return "进度"
        case "speedKmh": return "km/h"
        default: return ""
        }
    }
}

/// Deterministic <=10Hz projector converting raw upstream telemetry into immutable `HudTelemetrySnapshot`s.
/// - Drops out-of-order / regressing timestamps without affecting raw upstream state
/// - Enforces hard refresh ceiling <= 10Hz (`minIntervalMs >= 100`)
/// - Separates zero values (`0 W`, `0 RPM`, `0.0%`) from missing / stale / disconnected sensors
public struct HudTelemetryProjector: Sendable, Equatable {
    public let maxRefreshHz: Double
    public let minIntervalMs: Int64
    public private(set) var lastSampleTimestampMs: Int64
    public private(set) var lastPublishedTimestampMs: Int64
    public private(set) var currentSnapshot: HudTelemetrySnapshot

    public init(maxRefreshHz: Double = 10.0) {
        let clampedHz = min(max(maxRefreshHz.isFinite ? maxRefreshHz : 10.0, 1.0), 10.0)
        self.maxRefreshHz = clampedHz
        self.minIntervalMs = max(100, Int64((1000.0 / clampedHz).rounded(.up)))
        self.lastSampleTimestampMs = -1
        self.lastPublishedTimestampMs = -1
        self.currentSnapshot = .emptyDisconnected
    }

    public mutating func reset() {
        lastSampleTimestampMs = -1
        lastPublishedTimestampMs = -1
        currentSnapshot = .emptyDisconnected
    }

    /// Projects an upstream tick. Returns `true` if `currentSnapshot` was updated,
    /// `false` if dropped due to monotonic regression or <=10Hz throttle.
    @discardableResult
    public mutating func project(
        delta: ParsedTelemetryDelta,
        sampleTimestampMs: Int64,
        localElapsedSec: Int,
        totalDurationSec: Int,
        segmentTotalMeters: Double?,
        trainerConnected: Bool,
        hrConnected: Bool,
        isSegmentSim: Bool
    ) -> Bool {
        // Drop timestamp regressions strictly without mutating upstream state
        if lastSampleTimestampMs >= 0 && sampleTimestampMs < lastSampleTimestampMs {
            return false
        }
        lastSampleTimestampMs = sampleTimestampMs

        let next = Self.buildSnapshot(
            delta: delta,
            sampleTimestampMs: sampleTimestampMs,
            localElapsedSec: localElapsedSec,
            totalDurationSec: totalDurationSec,
            segmentTotalMeters: segmentTotalMeters,
            trainerConnected: trainerConnected,
            hrConnected: hrConnected,
            isSegmentSim: isSegmentSim
        )

        // Allow immediate publish on first sample or connection/freshness state change; otherwise enforce <=10Hz
        let connectionChanged = (currentSnapshot.powerW == .disconnected) != (next.powerW == .disconnected)
            || (currentSnapshot.heartRateBpm == .disconnected) != (next.heartRateBpm == .disconnected)
            || (currentSnapshot.powerW == .stale) != (next.powerW == .stale)
            || (currentSnapshot.heartRateBpm == .stale) != (next.heartRateBpm == .stale)
        if lastPublishedTimestampMs >= 0
            && !connectionChanged
            && (sampleTimestampMs - lastPublishedTimestampMs) < minIntervalMs {
            return false
        }

        lastPublishedTimestampMs = sampleTimestampMs
        currentSnapshot = next
        return true
    }

    public static func buildSnapshot(
        delta: ParsedTelemetryDelta,
        sampleTimestampMs: Int64,
        localElapsedSec: Int,
        totalDurationSec: Int,
        segmentTotalMeters: Double?,
        trainerConnected: Bool,
        hrConnected: Bool,
        isSegmentSim: Bool
    ) -> HudTelemetrySnapshot {
        let elapsed = max(delta.elapsedS.isFinite ? delta.elapsedS : 0, Double(max(0, localElapsedSec)))

        let powerState: HudFieldValueState = {
            if !trainerConnected { return .disconnected }
            if delta.seq == 0 { return .missing }
            if !delta.powerIsFresh { return .stale }
            return .value(Double(max(0, delta.powerW)))
        }()

        let cadenceState: HudFieldValueState = {
            if !trainerConnected { return .disconnected }
            if delta.seq == 0 { return .missing }
            if !delta.cadenceIsFresh { return .stale }
            return .value(Double(max(0, delta.cadenceRpm)))
        }()

        let hrState: HudFieldValueState = {
            if !hrConnected && delta.heartRateBpm <= 0 { return .disconnected }
            if delta.seq == 0 { return hrConnected ? .missing : .disconnected }
            if !delta.hrIsFresh { return .stale }
            return .value(Double(max(0, delta.heartRateBpm)))
        }()

        let speedState: HudFieldValueState = {
            if !trainerConnected { return .disconnected }
            if delta.seq == 0 { return .missing }
            if !delta.powerIsFresh && !delta.cadenceIsFresh { return .stale }
            let kmh = max(0, delta.speedMps * 3.6)
            return .value(kmh)
        }()

        let gradeState: HudFieldValueState = {
            if delta.seq == 0 && !isSegmentSim { return .value(0) }
            if !delta.gradePct.isFinite { return .missing }
            return .value(delta.gradePct)
        }()

        let progressVal: Double = {
            if isSegmentSim, let totalM = segmentTotalMeters, totalM > 1.0 {
                let s = delta.routeSMeters > 0 ? delta.routeSMeters : delta.distanceM
                return min(max(s / totalM, 0.0), 1.0)
            }
            let denom = Double(max(1, totalDurationSec))
            let t = max(delta.timelineS, elapsed)
            return min(max(t / denom, 0.0), 1.0)
        }()

        return HudTelemetrySnapshot(
            sampleTimestampMs: sampleTimestampMs,
            elapsedSec: .value(elapsed),
            powerW: powerState,
            heartRateBpm: hrState,
            cadenceRpm: cadenceState,
            gradePct: gradeState,
            progress01: .value(progressVal),
            speedKmh: speedState
        )
    }

    public static func formatWidgetLabel(
        _ widget: HudWidgetSpec,
        maxLength: Int = 24
    ) -> String {
        let raw = widget.text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let fallback = widget.emptyFallback?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let safeFallback = OpenAssetPackLoader.isSafeHudEmptyFallback(fallback) ? fallback : "DEMO"
        let base = OpenAssetPackLoader.isSafeHudStaticLabel(raw) ? raw : safeFallback
        guard widget.hostTruncate == true, base.count > maxLength, maxLength > 1 else {
            return base
        }
        return String(base.prefix(maxLength - 1)) + "…"
    }
}
