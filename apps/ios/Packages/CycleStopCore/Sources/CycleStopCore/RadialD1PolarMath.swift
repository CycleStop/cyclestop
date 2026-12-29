import Foundation

/// Navigation group for the 6-channel CycleStop tablet/desktop architecture.
public enum ChannelGroup: String, Sendable, Equatable, Hashable, CaseIterable {
    case rideDeparture
    case trainAnalyze
}

/// Authoritative 6-channel navigation model (`今日 · 课程 · 赛段 ｜ 日历 · 活动 · 功率`).
public enum CycleKitChannel: String, Sendable, Equatable, Hashable, CaseIterable, Identifiable {
    case today
    case courses
    case segments
    case calendar
    case activities
    case performance

    public var id: String { rawValue }

    public var label: String {
        switch self {
        case .today: return "今日"
        case .courses: return "课程"
        case .segments: return "赛段"
        case .calendar: return "日历"
        case .activities: return "活动"
        case .performance: return "功率"
        }
    }

    public var group: ChannelGroup {
        switch self {
        case .today, .courses, .segments:
            return .rideDeparture
        case .calendar, .activities, .performance:
            return .trainAnalyze
        }
    }

    public var isEmbeddedCloud: Bool {
        group == .trainAnalyze
    }

    public static func from(id rawId: String?) -> CycleKitChannel? {
        guard let normalized = rawId?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
              !normalized.isEmpty else {
            return nil
        }
        return CycleKitChannel(rawValue: normalized)
    }
}

public enum RadialD1State: String, Sendable, Equatable {
    case idle
    case holdDrag
    case openTap
}

public struct D1BezelSegment: Sendable, Equatable {
    public let channel: CycleKitChannel
    public let startDeg: Double
    public let endDeg: Double

    public init(channel: CycleKitChannel, startDeg: Double, endDeg: Double) {
        self.channel = channel
        self.startDeg = startDeg
        self.endDeg = endDeg
    }

    /// SwiftUI / CoreGraphics clockwise angle from +X (3 o'clock), matching Compose `drawArc`.
    public var clockwiseStartAngleDeg: Double { 360.0 - endDeg }
    public var clockwiseSweepAngleDeg: Double { endDeg - startDeg }
}

public struct D1NodeSpec: Sendable, Equatable {
    public let channel: CycleKitChannel
    public let angleDeg: Double
    public let captureMinDeg: Double
    public let captureMaxDeg: Double

    public init(channel: CycleKitChannel, angleDeg: Double, captureMinDeg: Double, captureMaxDeg: Double) {
        self.channel = channel
        self.angleDeg = angleDeg
        self.captureMinDeg = captureMinDeg
        self.captureMaxDeg = captureMaxDeg
    }
}

public struct D1ReleaseOutcome: Sendable, Equatable {
    public let nextState: RadialD1State
    public let committedChannel: CycleKitChannel?

    public init(nextState: RadialD1State, committedChannel: CycleKitChannel?) {
        self.nextState = nextState
        self.committedChannel = committedChannel
    }
}

/// Pure polar geometry & hit-testing model for the 6-segment `D1` bezel arc fan.
/// Locked 1:1 with `RadialD1Navigation.kt` & Design v2 (`cyclestop-6ch-master-demo`),
/// scaled ergonomically for iPadOS physical display corners (`92pt` idle quarter-pie).
public enum RadialD1Geometry {
    public static let idlePieSize: Double = 92
    public static let expandedRadius: Double = 216
    public static let expandedOriginInset: Double = 18
    public static let nodeSize: Double = 50
    public static let cancelRadius: Double = 62
    public static let dragThreshold: Double = 12
    public static let holdDragTriggerMs: Int64 = 0
    public static let tapMaxDurationMs: Int64 = 240

    public static let bezelSegments: [D1BezelSegment] = [
        D1BezelSegment(channel: .today, startDeg: 165.4, endDeg: 176.6),
        D1BezelSegment(channel: .courses, startDeg: 151.1, endDeg: 162.3),
        D1BezelSegment(channel: .segments, startDeg: 136.8, endDeg: 148.0),
        D1BezelSegment(channel: .calendar, startDeg: 122.5, endDeg: 133.7),
        D1BezelSegment(channel: .activities, startDeg: 108.2, endDeg: 119.4),
        D1BezelSegment(channel: .performance, startDeg: 93.9, endDeg: 105.1)
    ]

    public static let nodeSpecs: [D1NodeSpec] = [
        D1NodeSpec(channel: .today, angleDeg: 172.0, captureMinDeg: 164.6, captureMaxDeg: 210.0),
        D1NodeSpec(channel: .courses, angleDeg: 157.2, captureMinDeg: 149.8, captureMaxDeg: 164.6),
        D1NodeSpec(channel: .segments, angleDeg: 142.4, captureMinDeg: 135.0, captureMaxDeg: 149.8),
        D1NodeSpec(channel: .calendar, angleDeg: 127.6, captureMinDeg: 120.2, captureMaxDeg: 135.0),
        D1NodeSpec(channel: .activities, angleDeg: 112.8, captureMinDeg: 105.4, captureMaxDeg: 120.2),
        D1NodeSpec(channel: .performance, angleDeg: 98.0, captureMinDeg: 55.0, captureMaxDeg: 105.4)
    ]

    /// Pure gesture-release state resolution:
    /// - Short tap (`<= 240ms && <= 12pt`): toggles between `.idle` and `.openTap` without committing.
    /// - Hold-drag release outside `62pt` deadzone: commits `hoveredChannel` and collapses to `.idle`.
    /// - Hold-drag release inside `62pt` cancel circle (`hoveredChannel == nil`): cancels cleanly to `.idle`.
    public static func resolveReleaseOutcome(
        wasOpenTap: Bool,
        elapsedMs: Int64,
        movedPoints: Double,
        dragThresholdPoints: Double = dragThreshold,
        hoveredChannel: CycleKitChannel?
    ) -> D1ReleaseOutcome {
        let isTap = elapsedMs <= tapMaxDurationMs && movedPoints <= dragThresholdPoints
        if isTap {
            return D1ReleaseOutcome(nextState: wasOpenTap ? .idle : .openTap, committedChannel: nil)
        }
        return D1ReleaseOutcome(nextState: .idle, committedChannel: hoveredChannel)
    }

    /// Exact quarter-pie hit test anchored at the bottom-right corner `(boxWidth, boxHeight)`.
    /// Returns `false` for the transparent upper-left triangle so underlying WebView / cards receive
    /// 100% of clicks untouched.
    public static func isInsideQuarterPie(
        localX: Double,
        localY: Double,
        boxWidth: Double,
        boxHeight: Double,
        radius: Double
    ) -> Bool {
        guard radius > 0 else { return false }
        let dx = boxWidth - localX
        let dy = boxHeight - localY
        guard dx >= 0, dy >= 0 else { return false }
        return hypot(dx, dy) <= radius
    }

    /// Computes standard mathematical polar angle in degrees `[0, 360)` from fan origin
    /// `(originX, originY)` to pointer `(pointerX, pointerY)` in screen coordinates (Y grows down).
    /// Straight up -> `90°`, upper-left -> `135°`, straight left -> `180°`.
    public static func computePolarAngleDeg(
        pointerX: Double,
        pointerY: Double,
        originX: Double,
        originY: Double
    ) -> Double {
        let dx = pointerX - originX
        let dy = originY - pointerY
        var deg = atan2(dy, dx) * 180.0 / .pi
        if deg < 0 { deg += 360.0 }
        return deg
    }

    /// Resolves which channel sector a drag pointer targets, or `nil` when inside the `62pt` cancel
    /// deadzone or outside all capture sectors.
    public static func resolveHoveredChannel(
        pointerX: Double,
        pointerY: Double,
        originX: Double,
        originY: Double,
        cancelRadius: Double = cancelRadius
    ) -> CycleKitChannel? {
        let dist = hypot(pointerX - originX, originY - pointerY)
        if dist <= cancelRadius { return nil }
        let angle = computePolarAngleDeg(pointerX: pointerX, pointerY: pointerY, originX: originX, originY: originY)
        return nodeSpecs.first { angle >= $0.captureMinDeg && angle <= $0.captureMaxDeg }?.channel
    }

    /// Screen-space `(dx, dy)` offset from fan origin to a node center at `angleDeg` and `radius`.
    public static func nodeCenterOffsetFromOrigin(angleDeg: Double, radius: Double) -> (dx: Double, dy: Double) {
        let rad = angleDeg * .pi / 180.0
        return (cos(rad) * radius, -sin(rad) * radius)
    }

    /// Minimum center-to-center distance in points between adjacent nodes at `expandedRadius`.
    /// Guaranteed `>= 50pt` (~52.8pt) so `48pt` wet-hand targets never overlap.
    public static func minAdjacentNodeDistance() -> Double {
        var minDist = Double.greatestFiniteMagnitude
        for idx in 0..<(nodeSpecs.count - 1) {
            let p1 = nodeCenterOffsetFromOrigin(angleDeg: nodeSpecs[idx].angleDeg, radius: expandedRadius)
            let p2 = nodeCenterOffsetFromOrigin(angleDeg: nodeSpecs[idx + 1].angleDeg, radius: expandedRadius)
            let d = hypot(p2.dx - p1.dx, p2.dy - p1.dy)
            if d < minDist { minDist = d }
        }
        return minDist
    }
}
