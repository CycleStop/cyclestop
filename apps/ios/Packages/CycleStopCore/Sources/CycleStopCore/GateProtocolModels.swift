import Foundation

/// Versioned `gatesV1` next-step kind matching `mobile-3d/protocol.ts` and Folded Peak spec §3.
public enum CycleKit3dGateNextKind: String, Sendable, Equatable {
    case target
    case free
    case end
    case unknown
}

/// Versioned `gatesV1` workout phase matching `mobile-3d/protocol.ts` and Folded Peak spec §3.
public enum CycleKit3dGatePhase: String, Sendable, Equatable {
    case warmup
    case work
    case recovery
    case free
    case cooldown
    case complete
    case unknown
}

/// Versioned `gatesV1` step transition cause matching `mobile-3d/protocol.ts` and Folded Peak spec §3.
public enum CycleKit3dGateTransitionCause: String, Sendable, Equatable {
    case advance
    case skip
    case restore
    case cancel
}

/// Authoritative segment gate plan (`START`, `SPLIT S2..Sn`, `FINISH`) sent by native host to 3D viewport.
public struct CycleKit3dGatePlanMessage: Sendable, Equatable {
    public let v: Int = 1
    public let sessionEpoch: String
    public let seq: Int
    public let routeId: String
    public let routeRevision: String
    public let leg: Int
    public let effort: Int
    public let startM: Double
    public let endM: Double
    public let sectorEndsM: [Double]

    public init(
        sessionEpoch: String,
        seq: Int,
        routeId: String,
        routeRevision: String,
        leg: Int = 0,
        effort: Int = 1,
        startM: Double,
        endM: Double,
        sectorEndsM: [Double]
    ) {
        self.sessionEpoch = sessionEpoch
        self.seq = max(0, seq)
        self.routeId = routeId
        self.routeRevision = routeRevision
        self.leg = max(0, leg)
        self.effort = max(1, effort)
        self.startM = max(0, startM)
        self.endM = max(self.startM + 1.0, endM)
        var cleanSectors: [Double] = []
        var prev = self.startM
        for s in sectorEndsM where s.isFinite && s > prev + 0.5 && s <= self.endM + 0.5 {
            cleanSectors.append(s)
            prev = s
        }
        self.sectorEndsM = cleanSectors
    }

    public func toJsonString() -> String {
        let dict: [String: Any] = [
            "v": v,
            "type": "gatePlan",
            "sessionEpoch": sessionEpoch,
            "seq": seq,
            "routeId": routeId,
            "routeRevision": routeRevision,
            "leg": leg,
            "effort": effort,
            "startM": startM,
            "endM": endM,
            "sectorEndsM": sectorEndsM
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: dict),
              let json = String(data: data, encoding: .utf8) else {
            return "{}"
        }
        return json
    }
}

/// Authoritative workout step state sent by native host to 3D viewport (`>= 5 Hz` + step transitions).
public struct CycleKit3dGateStepMessage: Sendable, Equatable {
    public let v: Int = 1
    public let sessionEpoch: String
    public let seq: Int
    public let poseSeq: Int64
    public let ageMs: Int
    public let workoutRevision: String
    public let stepOrdinal: Int
    public let occurrence: Int
    public let durationMs: Int
    public let remainingMs: Int
    public let running: Bool
    public let nextKind: CycleKit3dGateNextKind
    public let phase: CycleKit3dGatePhase
    public let targetRatio: Double?
    public let rampEndRatio: Double?
    public let transitionId: String?
    public let transitionRideM: Double?
    public let cause: CycleKit3dGateTransitionCause?

    public init(
        sessionEpoch: String,
        seq: Int,
        poseSeq: Int64,
        ageMs: Int = 0,
        workoutRevision: String,
        stepOrdinal: Int,
        occurrence: Int = 0,
        durationMs: Int,
        remainingMs: Int,
        running: Bool,
        nextKind: CycleKit3dGateNextKind,
        phase: CycleKit3dGatePhase,
        targetRatio: Double?,
        rampEndRatio: Double? = nil,
        transitionId: String? = nil,
        transitionRideM: Double? = nil,
        cause: CycleKit3dGateTransitionCause? = nil
    ) {
        self.sessionEpoch = sessionEpoch
        self.seq = max(0, seq)
        self.poseSeq = max(0, poseSeq)
        self.ageMs = max(0, ageMs)
        self.workoutRevision = workoutRevision
        self.stepOrdinal = max(0, stepOrdinal)
        self.occurrence = max(0, occurrence)
        self.durationMs = max(0, durationMs)
        self.remainingMs = max(0, remainingMs)
        self.running = running
        self.nextKind = nextKind
        self.phase = phase
        self.targetRatio = targetRatio
        self.rampEndRatio = rampEndRatio
        self.transitionId = transitionId
        self.transitionRideM = transitionRideM
        self.cause = cause
    }

    public func toJsonString() -> String {
        var dict: [String: Any] = [
            "v": v,
            "type": "gateStep",
            "sessionEpoch": sessionEpoch,
            "seq": seq,
            "poseSeq": poseSeq,
            "ageMs": ageMs,
            "workoutRevision": workoutRevision,
            "stepOrdinal": stepOrdinal,
            "occurrence": occurrence,
            "durationMs": durationMs,
            "remainingMs": remainingMs,
            "running": running,
            "nextKind": nextKind.rawValue,
            "phase": phase.rawValue,
            "targetRatio": targetRatio as Any
        ]
        if targetRatio == nil {
            dict["targetRatio"] = NSNull()
        }
        if let rampEndRatio {
            dict["rampEndRatio"] = rampEndRatio
        }
        if let transitionId, !transitionId.isEmpty {
            dict["transitionId"] = transitionId
        }
        if let transitionRideM, transitionRideM.isFinite && transitionRideM >= 0 {
            dict["transitionRideM"] = transitionRideM
        }
        if let cause {
            dict["cause"] = cause.rawValue
        }
        guard let data = try? JSONSerialization.data(withJSONObject: dict),
              let json = String(data: data, encoding: .utf8) else {
            return "{}"
        }
        return json
    }
}

public enum CycleKit3dGateProtocolBuilder {
    public static func buildGatePlan(
        sessionEpoch: String,
        seq: Int,
        route: CatalogRoute,
        leg: Int = 0,
        effort: Int = 1
    ) -> CycleKit3dGatePlanMessage {
        let startM = max(0, route.segmentStartMeters)
        let endM = route.segmentEndMeters > startM
            ? route.segmentEndMeters
            : startM + max(100, route.distanceMeters)
        let sortedSectors = route.sectors.sorted { $0.index < $1.index }
        let sectorEnds = sortedSectors.map(\.endMeters)
        return CycleKit3dGatePlanMessage(
            sessionEpoch: sessionEpoch,
            seq: seq,
            routeId: route.segmentId.isEmpty ? route.id : route.segmentId,
            routeRevision: String(max(1, route.revision)),
            leg: leg,
            effort: effort,
            startM: startM,
            endM: endM,
            sectorEndsM: sectorEnds
        )
    }

    public static func inferGatePhase(
        rawPhase: String,
        name: String,
        stepIndex: Int,
        totalSteps: Int,
        startRatio: Double,
        endRatio: Double
    ) -> CycleKit3dGatePhase {
        let p = rawPhase.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let n = name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if p.contains("warm") || n.contains("warm") || n.contains("热身") { return .warmup }
        if p.contains("cool") || n.contains("cool") || n.contains("冷身") || n.contains("放松") { return .cooldown }
        if p.contains("free") || n.contains("free") || n.contains("自由") { return .free }
        if p.contains("recover") || p.contains("rest") || n.contains("recover") || n.contains("rest") || n.contains("恢复") {
            return .recovery
        }
        if stepIndex == 0 && endRatio > startRatio + 0.05 { return .warmup }
        if stepIndex == totalSteps - 1 && endRatio < startRatio - 0.05 { return .cooldown }
        return (startRatio <= 0.62 && endRatio <= 0.62) ? .recovery : .work
    }

    public static func buildGateStep(
        sessionEpoch: String,
        seq: Int,
        poseSeq: Int64,
        workoutId: String,
        steps: [CatalogWorkoutStep],
        stepIndex: Int,
        remainingS: Double,
        running: Bool,
        intensityPercent: Int = 100,
        ageMs: Int = 0,
        transitionId: String? = nil,
        transitionRideM: Double? = nil,
        cause: CycleKit3dGateTransitionCause? = nil
    ) -> CycleKit3dGateStepMessage? {
        guard stepIndex >= 0, stepIndex < steps.count else { return nil }
        let current = steps[stepIndex]
        let durSec = max(1, current.durationSeconds)
        let clampedRem = max(0.0, min(Double(durSec), remainingS.isFinite ? remainingS : 0.0))
        let scale = intensityPercent > 0 ? Double(intensityPercent) / 100.0 : 1.0
        let rev = workoutId.isEmpty ? "workout:1" : "\(workoutId):1"

        if stepIndex + 1 >= steps.count {
            return CycleKit3dGateStepMessage(
                sessionEpoch: sessionEpoch,
                seq: seq,
                poseSeq: poseSeq,
                ageMs: ageMs,
                workoutRevision: rev,
                stepOrdinal: stepIndex,
                durationMs: durSec * 1000,
                remainingMs: Int((clampedRem * 1000.0).rounded()),
                running: running,
                nextKind: .end,
                phase: .complete,
                targetRatio: nil,
                transitionId: transitionId,
                transitionRideM: transitionRideM,
                cause: cause
            )
        }

        let next = steps[stepIndex + 1]
        let mode = (next.modePreset ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let isFree = mode == "free_ride" || mode == "free" || next.phase.uppercased() == "FREE_RIDE"
        if isFree {
            return CycleKit3dGateStepMessage(
                sessionEpoch: sessionEpoch,
                seq: seq,
                poseSeq: poseSeq,
                ageMs: ageMs,
                workoutRevision: rev,
                stepOrdinal: stepIndex,
                durationMs: durSec * 1000,
                remainingMs: Int((clampedRem * 1000.0).rounded()),
                running: running,
                nextKind: .free,
                phase: .free,
                targetRatio: nil,
                transitionId: transitionId,
                transitionRideM: transitionRideM,
                cause: cause
            )
        }

        let startRaw = next.rampStartFraction ?? next.targetPowerFraction
        let endRaw = next.rampEndFraction ?? startRaw
        let startRatio = max(0.0, startRaw * scale)
        let endRatio = max(0.0, endRaw * scale)
        let hasRamp = abs(endRatio - startRatio) > 0.005
        let phase = inferGatePhase(
            rawPhase: next.phase,
            name: next.name,
            stepIndex: stepIndex + 1,
            totalSteps: steps.count,
            startRatio: startRatio,
            endRatio: endRatio
        )

        return CycleKit3dGateStepMessage(
            sessionEpoch: sessionEpoch,
            seq: seq,
            poseSeq: poseSeq,
            ageMs: ageMs,
            workoutRevision: rev,
            stepOrdinal: stepIndex,
            durationMs: durSec * 1000,
            remainingMs: Int((clampedRem * 1000.0).rounded()),
            running: running,
            nextKind: .target,
            phase: phase,
            targetRatio: startRatio,
            rampEndRatio: hasRamp ? endRatio : nil,
            transitionId: transitionId,
            transitionRideM: transitionRideM,
            cause: cause
        )
    }
}
