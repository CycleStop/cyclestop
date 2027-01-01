import Foundation
import Testing
@testable import CycleStopCore

@Suite("Folded Peak gatesV1 iPadOS protocol tests")
struct GateProtocolTests {
    @Test("gatePlan encodes START, real SPLIT sectorEndsM, and FINISH")
    func testGatePlanEncoding() throws {
        let route = CatalogRoute(
            id: "test-climb",
            worldId: "test-world",
            segmentId: "test-climb-short",
            title: "Test Climb",
            region: "Test",
            distanceMeters: 2585,
            elevationGainMeters: 150,
            avgGradePct: 5.8,
            maxGradePct: 9.2,
            segmentStartMeters: 200,
            segmentEndMeters: 2785,
            totalTrackMeters: 5340,
            sectors: [
                CatalogSegmentSector(id: "s1", index: 0, name: "S1", startMeters: 200, endMeters: 1100, distanceMeters: 900, elevationGainMeters: 40, avgGradePercent: 4.4, maxGradePercent: 7.0),
                CatalogSegmentSector(id: "s2", index: 1, name: "S2", startMeters: 1100, endMeters: 2050, distanceMeters: 950, elevationGainMeters: 60, avgGradePercent: 6.3, maxGradePercent: 8.5),
                CatalogSegmentSector(id: "s3", index: 2, name: "S3", startMeters: 2050, endMeters: 2785, distanceMeters: 735, elevationGainMeters: 50, avgGradePercent: 6.8, maxGradePercent: 9.2)
            ],
            revision: 2
        )
        let msg = CycleKit3dGateProtocolBuilder.buildGatePlan(
            sessionEpoch: "epoch-1",
            seq: 1,
            route: route,
            leg: 0,
            effort: 1
        )
        #expect(msg.startM == 200)
        #expect(msg.endM == 2785)
        #expect(msg.sectorEndsM == [1100, 2050, 2785])

        let data = try #require(msg.toJsonString().data(using: .utf8))
        let json = try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
        #expect((json["v"] as? NSNumber)?.intValue == 1)
        #expect(json["type"] as? String == "gatePlan")
        #expect(json["routeId"] as? String == "test-climb-short")
        #expect((json["startM"] as? NSNumber)?.doubleValue == 200)
        #expect((json["endM"] as? NSNumber)?.doubleValue == 2785)
        #expect((json["sectorEndsM"] as? [NSNumber])?.map(\.doubleValue) == [1100, 2050, 2785])
    }

    @Test("gateStep encodes RAMP, FREE_RIDE, and final COMPLETE steps accurately")
    func testGateStepEncoding() throws {
        let steps: [CatalogWorkoutStep] = [
            CatalogWorkoutStep(id: "w1", name: "Warmup", durationSeconds: 60, targetPowerFraction: 0.6, phase: "WARMUP"),
            CatalogWorkoutStep(id: "w2", name: "Ramp", durationSeconds: 90, targetPowerFraction: 1.0, rampStartFraction: 0.85, rampEndFraction: 1.15, phase: "WORK"),
            CatalogWorkoutStep(id: "w3", name: "Free", durationSeconds: 60, targetPowerFraction: 0.0, modePreset: "free_ride", phase: "FREE_RIDE")
        ]

        let toRamp = try #require(CycleKit3dGateProtocolBuilder.buildGateStep(
            sessionEpoch: "wk-1",
            seq: 2,
            poseSeq: 50,
            workoutId: "wk-alpha",
            steps: steps,
            stepIndex: 0,
            remainingS: 9.5,
            running: true,
            intensityPercent: 100
        ))
        #expect(toRamp.nextKind == .target)
        #expect(toRamp.phase == .work)
        #expect(toRamp.targetRatio == 0.85)
        #expect(toRamp.rampEndRatio == 1.15)
        #expect(toRamp.remainingMs == 9500)

        let toFree = try #require(CycleKit3dGateProtocolBuilder.buildGateStep(
            sessionEpoch: "wk-1",
            seq: 3,
            poseSeq: 60,
            workoutId: "wk-alpha",
            steps: steps,
            stepIndex: 1,
            remainingS: 5.0,
            running: true
        ))
        #expect(toFree.nextKind == .free)
        #expect(toFree.phase == .free)
        #expect(toFree.targetRatio == nil)

        let toEnd = try #require(CycleKit3dGateProtocolBuilder.buildGateStep(
            sessionEpoch: "wk-1",
            seq: 4,
            poseSeq: 70,
            workoutId: "wk-alpha",
            steps: steps,
            stepIndex: 2,
            remainingS: 4.0,
            running: true,
            transitionId: "tr-1",
            transitionRideM: 880,
            cause: .advance
        ))
        #expect(toEnd.nextKind == .end)
        #expect(toEnd.phase == .complete)
        let data = try #require(toEnd.toJsonString().data(using: .utf8))
        let json = try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
        #expect(json["type"] as? String == "gateStep")
        #expect(json["nextKind"] as? String == "end")
        #expect(json["phase"] as? String == "complete")
        #expect(json["cause"] as? String == "advance")
        #expect(json["targetRatio"] is NSNull)
    }
}
