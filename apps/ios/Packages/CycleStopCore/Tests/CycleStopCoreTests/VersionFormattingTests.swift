import XCTest
@testable import CycleStopCore

final class VersionFormattingTests: XCTestCase {
    func testFormatsFullCompactAndCopyableWithValidBuild() {
        XCTAssertEqual(
            formatCycleStopVersion("0.9.0", build: "903", format: .full, platform: "iPadOS"),
            "CycleStop v0.9.0 (903)"
        )
        XCTAssertEqual(
            formatCycleStopVersion("0.9.0", build: "903", format: .compact, platform: "iPadOS"),
            "v0.9.0 (903)"
        )
        XCTAssertEqual(
            formatCycleStopVersion("0.9.0", build: "903", format: .copyable, platform: "iPadOS"),
            "CycleStop v0.9.0 (903) · iPadOS"
        )
        XCTAssertEqual(
            formatCycleStopVersion("v0.9.0", build: " 903 ", format: .full, platform: "iPadOS"),
            "CycleStop v0.9.0 (903)"
        )
    }

    func testGracefullyDegradesOnMissingZeroOrInvalidBuild() {
        let invalidBuilds: [String?] = [nil, "", "   ", "0", "903 bad", String(repeating: "a", count: 33), "903/beta"]
        for raw in invalidBuilds {
            XCTAssertNil(CycleStopVersionFormatter.normalizeBuildNumber(raw))
            let full = formatCycleStopVersion("0.9.0", build: raw, format: .full, platform: "iPadOS")
            let compact = formatCycleStopVersion("0.9.0", build: raw, format: .compact, platform: "iPadOS")
            let copyable = formatCycleStopVersion("0.9.0", build: raw, format: .copyable, platform: "iPadOS")
            XCTAssertEqual(full, "CycleStop v0.9.0")
            XCTAssertEqual(compact, "v0.9.0")
            XCTAssertEqual(copyable, "CycleStop v0.9.0 · iPadOS")
            XCTAssertFalse(full.contains("()"))
            XCTAssertFalse(full.contains("(0)"))
        }
    }

    func testRespectsShowBuildToggle() {
        XCTAssertEqual(
            formatCycleStopVersion("0.9.0", build: "903", format: .full, platform: "iPadOS", showBuild: false),
            "CycleStop v0.9.0"
        )
        XCTAssertEqual(
            formatCycleStopVersion("0.9.0", build: "903", format: .compact, platform: "iPadOS", showBuild: false),
            "v0.9.0"
        )
        XCTAssertEqual(
            formatCycleStopVersion("0.9.0", build: "903", format: .copyable, platform: "iPadOS", showBuild: false),
            "CycleStop v0.9.0 · iPadOS"
        )
    }
}
