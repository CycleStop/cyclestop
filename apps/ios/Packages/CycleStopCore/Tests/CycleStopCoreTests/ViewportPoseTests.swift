import Foundation
import Testing
@testable import CycleStopCore

@Test func viewportPosePreservesTurnAndRejectsBadIds() throws {
    func pose(_ segment: String?, _ progress: Double?) -> String {
        CycleKit3dProtocolBuilder.buildFastPoseJsCall(
            seq: 5, speedMps: 9, powerW: 201, cadenceRpm: 83, gradePct: 3, distanceM: 8000,
            routeSMeters: 5280, elapsedS: 650, tsMs: 123, segmentId: segment, turnaroundProgress: progress
        )
    }
    #expect(pose("csp-synth-alpine-hairpins", 0).hasSuffix(",123,'csp-synth-alpine-hairpins',0.0000);"))
    #expect(pose("csp-synth-short-climb", 1.5).hasSuffix(",123,'csp-synth-short-climb',1.0000);"))
    #expect(pose("csp-synth-short-climb", .nan).hasSuffix(",123,'csp-synth-short-climb');"))
    #expect(pose("x'\\\n", 0.1) == pose(nil, nil))
    let json = CycleKit3dProtocolBuilder.buildPoseMessageJson(
        seq: 5, speedMps: 9, powerW: 201, cadenceRpm: 83, gradePct: 3, distanceM: 8000,
        routeSMeters: 5280, elapsedS: 650, tsMs: 123, segmentId: "csp-synth-alpine-hairpins", turnaroundProgress: 0.4
    )
    let row = try #require(JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any])
    #expect(row["segmentId"] as? String == "csp-synth-alpine-hairpins")
    #expect(row["turnaroundProgress"] as? Double == 0.4)
}

@Test func viewportPoseKeepsLeadInZeroOnlyForSegment() throws {
    for id: String? in ["csp-synth-alpine-hairpins", nil] {
        let js = CycleKit3dProtocolBuilder.buildFastPoseJsCall(
            seq: 6, speedMps: 9, powerW: 201, cadenceRpm: 83, gradePct: 3, distanceM: 4000,
            routeSMeters: 0, elapsedS: 400, tsMs: 124, segmentId: id
        )
        #expect(js.contains(id == nil ? ",4000.000,null," : ",4000.000,0.000,"))
        let payload = CycleKit3dProtocolBuilder.buildPoseMessageJson(
            seq: 6, speedMps: 9, powerW: 201, cadenceRpm: 83, gradePct: 3, distanceM: 4000,
            routeSMeters: 0, elapsedS: 400, tsMs: 124, segmentId: id
        )
        let row = try #require(JSONSerialization.jsonObject(with: Data(payload.utf8)) as? [String: Any])
        #expect((row["routeSMeters"] as? Double) == (id == nil ? nil : 0))
    }
}

@Test func squadPeerSegmentIsAlwaysAString() throws {
    let rider = SquadLiveRankEntry(
        id: "1", displayName: "Rider", slot: 1, isSelf: false, isPacer: false,
        powerWatts: 180, wkg: 3, speedMps: 8, sMeters: 10, gapMeters: 1, colorHex: 0x123456
    )
    for segment: String? in [nil, "csp-synth-short-climb"] {
        let json = CycleKit3dProtocolBuilder.buildSquadPeersJson(
            selfSlot: 0, active: true, peers: [rider], localSegmentId: segment
        )
        let object = try #require(JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any])
        let peers = try #require(object["peers"] as? [[String: Any]])
        #expect(peers.first?["activeSegmentId"] as? String == (segment ?? ""))
        #expect(object["localSegmentId"] as? String == segment)
    }
}
