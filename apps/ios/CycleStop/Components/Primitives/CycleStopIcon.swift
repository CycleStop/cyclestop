import CycleStopCore
import SwiftUI

/// Unified 1.85pt round-cap vector icon set matching Desktop `WorkbenchIcons.tsx` & Android `WorkbenchIcons.kt`.
/// Eliminates mixed SF Symbols + Emoji + ASCII pseudo-icons across the shell, channels, and 3D ride cockpit.
public enum CSIconName: String, Sendable, CaseIterable {
    // 6 Primary Channels
    case channelToday
    case channelCourses
    case channelSegments
    case channelCalendar
    case channelActivities
    case channelPerformance

    // Hardware & Shell Utilities
    case bike
    case heartPulse
    case heartFilled
    case bluetooth
    case sun
    case moon
    case settings
    case camera
    case sparkles

    // Diana Delta Spec v2: Standard / Minimal Dual-Icon View Switch
    case viewStandard
    case viewMinimal

    // Transport & Ride Controls
    case play
    case pause
    case stop
    case skipNext
    case sliders
    case pacerBolt
    case turnaround
    case flagCheckered

    // Navigation & UI Actions
    case close
    case check
    case checkCircle
    case chevronLeft
    case chevronRight
    case chevronDown
    case arrowRight
    case arrowUpRight
    case search
    case refresh
    case clock
    case copy
    case star
    case starFilled
    case award
    case cloudUpload
    case download
    case share
    case alertTriangle
    case shieldCheck
    case shieldOff
    case plus
    case minus
    case logOut
    case logIn
    case info
    case flame

    // Ergonomic aliases so callers stay concise and readable
    public static var trainer: CSIconName { .bike }
    public static var stopSquare: CSIconName { .stop }
    public static var skipForward: CSIconName { .skipNext }
    public static var rotateCcw: CSIconName { .turnaround }
    public static var upload: CSIconName { .cloudUpload }
    public static var activities: CSIconName { .channelActivities }

    public static func channel(_ channel: CycleKitChannel) -> CSIconName {
        forChannel(channel)
    }

    public static func forChannel(_ channel: CycleKitChannel) -> CSIconName {
        switch channel {
        case .today: return .channelToday
        case .courses: return .channelCourses
        case .segments: return .channelSegments
        case .calendar: return .channelCalendar
        case .activities: return .channelActivities
        case .performance: return .channelPerformance
        }
    }
}

/// Pure SwiftUI Canvas/Path vector renderer on a 24×24 coordinate space (1:1 with Desktop SVG paths).
public struct CycleStopIcon: View {
    public let name: CSIconName
    public var size: CGFloat
    public var strokeWidth: CGFloat
    public var color: Color?

    public init(_ name: CSIconName, size: CGFloat = 17, strokeWidth: CGFloat = 1.85, color: Color? = nil) {
        self.name = name
        self.size = size
        self.strokeWidth = strokeWidth
        self.color = color
    }

    public var body: some View {
        iconCanvas
            .frame(width: size, height: size)
            .modifier(OptionalForegroundColorModifier(color: color))
            .accessibilityHidden(true)
    }

    private var iconCanvas: some View {
        Canvas { ctx, canvasSize in
            let s = min(canvasSize.width, canvasSize.height) / 24.0
            let ox = (canvasSize.width - 24.0 * s) * 0.5
            let oy = (canvasSize.height - 24.0 * s) * 0.5
            let scaledStroke = strokeWidth * max(0.75, s)
            let style = StrokeStyle(lineWidth: scaledStroke, lineCap: .round, lineJoin: .round)

            func p(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
                CGPoint(x: ox + x * s, y: oy + y * s)
            }

            func strokePath(_ build: (inout Path) -> Void) {
                var path = Path()
                build(&path)
                ctx.stroke(path, with: .foreground, style: style)
            }

            func fillPath(_ build: (inout Path) -> Void) {
                var path = Path()
                build(&path)
                ctx.fill(path, with: .foreground)
            }

            func circleStroke(_ cx: CGFloat, _ cy: CGFloat, _ r: CGFloat) {
                let rect = CGRect(x: ox + (cx - r) * s, y: oy + (cy - r) * s, width: r * 2 * s, height: r * 2 * s)
                ctx.stroke(Path(ellipseIn: rect), with: .foreground, style: style)
            }

            func circleFill(_ cx: CGFloat, _ cy: CGFloat, _ r: CGFloat) {
                let rect = CGRect(x: ox + (cx - r) * s, y: oy + (cy - r) * s, width: r * 2 * s, height: r * 2 * s)
                ctx.fill(Path(ellipseIn: rect), with: .foreground)
            }

            func rectStroke(_ x: CGFloat, _ y: CGFloat, _ w: CGFloat, _ h: CGFloat, _ r: CGFloat) {
                let rect = CGRect(x: ox + x * s, y: oy + y * s, width: w * s, height: h * s)
                ctx.stroke(Path(roundedRect: rect, cornerRadius: r * s), with: .foreground, style: style)
            }

            switch name {
            case .channelToday:
                strokePath { path in
                    path.move(to: p(3.5, 16.8)); path.addLine(to: p(20.5, 16.8))
                    path.addArc(center: p(12, 16.8), radius: 4.8 * s, startAngle: .degrees(180), endAngle: .degrees(0), clockwise: false)
                    path.move(to: p(12, 6.8)); path.addLine(to: p(12, 9.0))
                    path.move(to: p(6.8, 9.2)); path.addLine(to: p(8.2, 10.6))
                    path.move(to: p(17.2, 9.2)); path.addLine(to: p(15.8, 10.6))
                }
                circleFill(12, 14.2, 1.4)

            case .channelCourses:
                strokePath { path in
                    path.move(to: p(4.5, 18.2)); path.addLine(to: p(19.5, 18.2))
                }
                rectStroke(5.5, 12.2, 3, 6, 1)
                rectStroke(10.5, 6.8, 3, 11.4, 1)
                rectStroke(15.5, 9.8, 3, 8.4, 1)

            case .channelSegments:
                strokePath { path in
                    path.move(to: p(3.5, 17.8))
                    path.addLine(to: p(9.0, 9.2))
                    path.addLine(to: p(13.1, 14.3))
                    path.addLine(to: p(16.0, 10.7))
                    path.addLine(to: p(20.5, 17.8))
                    path.closeSubpath()
                }
                circleFill(16.8, 6.6, 1.7)

            case .channelCalendar:
                rectStroke(4, 5.5, 16, 14.5, 2.5)
                strokePath { path in
                    path.move(to: p(4, 10)); path.addLine(to: p(20, 10))
                    path.move(to: p(8.5, 3.6)); path.addLine(to: p(8.5, 6.6))
                    path.move(to: p(15.5, 3.6)); path.addLine(to: p(15.5, 6.6))
                }
                circleFill(12, 14.6, 1.5)

            case .channelActivities:
                strokePath { path in
                    path.move(to: p(3.2, 13))
                    path.addLine(to: p(7.2, 13))
                    path.addLine(to: p(9.6, 7.2))
                    path.addLine(to: p(13.5, 17.8))
                    path.addLine(to: p(16.0, 13))
                    path.addLine(to: p(20.8, 13))
                }

            case .channelPerformance:
                strokePath { path in
                    path.move(to: p(4, 18.5)); path.addLine(to: p(20, 18.5))
                    path.move(to: p(5.5, 15.2))
                    path.addLine(to: p(9.7, 10.8))
                    path.addLine(to: p(13.1, 13.4))
                    path.addLine(to: p(18.5, 7.0))
                }
                circleFill(18.5, 7.0, 1.6)

            case .bike:
                circleStroke(18.5, 17.5, 3.5)
                circleStroke(5.5, 17.5, 3.5)
                circleFill(15, 5, 1.2)
                strokePath { path in
                    path.move(to: p(12, 17.5))
                    path.addLine(to: p(12, 14))
                    path.addLine(to: p(9, 11))
                    path.addLine(to: p(13, 8))
                    path.addLine(to: p(15, 11))
                    path.addLine(to: p(17, 11))
                }

            case .heartPulse:
                strokePath { path in
                    path.move(to: p(12, 20.5))
                    path.addCurve(to: p(3, 9.2), control1: p(6.5, 16.5), control2: p(3, 13.0))
                    path.addCurve(to: p(7.8, 4.0), control1: p(3, 6.0), control2: p(5.2, 4.0))
                    path.addCurve(to: p(12, 6.4), control1: p(9.7, 4.0), control2: p(11.1, 5.0))
                    path.addCurve(to: p(16.2, 4.0), control1: p(12.9, 5.0), control2: p(14.3, 4.0))
                    path.addCurve(to: p(21, 9.2), control1: p(18.8, 4.0), control2: p(21, 6.0))
                    path.addCurve(to: p(12, 20.5), control1: p(21, 13.0), control2: p(17.5, 16.5))
                    path.move(to: p(4.5, 12.2))
                    path.addLine(to: p(9.2, 12.2))
                    path.addLine(to: p(10.8, 9.4))
                    path.addLine(to: p(13.0, 15.0))
                    path.addLine(to: p(14.8, 12.2))
                    path.addLine(to: p(19.5, 12.2))
                }

            case .heartFilled:
                fillPath { path in
                    path.move(to: p(12, 20.8))
                    path.addCurve(to: p(2.6, 9.2), control1: p(6.2, 16.6), control2: p(2.6, 13.0))
                    path.addCurve(to: p(7.6, 3.8), control1: p(2.6, 5.8), control2: p(4.9, 3.8))
                    path.addCurve(to: p(12, 6.6), control1: p(9.6, 3.8), control2: p(11.2, 5.0))
                    path.addCurve(to: p(16.4, 3.8), control1: p(12.8, 5.0), control2: p(14.4, 3.8))
                    path.addCurve(to: p(21.4, 9.2), control1: p(19.1, 3.8), control2: p(21.4, 5.8))
                    path.addCurve(to: p(12, 20.8), control1: p(21.4, 13.0), control2: p(17.8, 16.6))
                    path.closeSubpath()
                }

            case .bluetooth:
                strokePath { path in
                    path.move(to: p(7.5, 7.5))
                    path.addLine(to: p(16.5, 16.5))
                    path.addLine(to: p(12, 21))
                    path.addLine(to: p(12, 3))
                    path.addLine(to: p(16.5, 7.5))
                    path.addLine(to: p(7.5, 16.5))
                }

            case .sun:
                circleStroke(12, 12, 4)
                strokePath { path in
                    path.move(to: p(12, 2.5)); path.addLine(to: p(12, 4.5))
                    path.move(to: p(12, 19.5)); path.addLine(to: p(12, 21.5))
                    path.move(to: p(2.5, 12)); path.addLine(to: p(4.5, 12))
                    path.move(to: p(19.5, 12)); path.addLine(to: p(21.5, 12))
                    path.move(to: p(5.2, 5.2)); path.addLine(to: p(6.7, 6.7))
                    path.move(to: p(17.3, 17.3)); path.addLine(to: p(18.8, 18.8))
                    path.move(to: p(18.8, 5.2)); path.addLine(to: p(17.3, 6.7))
                    path.move(to: p(6.7, 17.3)); path.addLine(to: p(5.2, 18.8))
                }

            case .moon:
                strokePath { path in
                    path.move(to: p(14.5, 3.6))
                    path.addCurve(to: p(20.4, 14.5), control1: p(12.2, 8.2), control2: p(15.8, 13.4))
                    path.addCurve(to: p(12.0, 20.5), control1: p(19.0, 18.2), control2: p(15.8, 20.5))
                    path.addCurve(to: p(3.5, 12.0), control1: p(7.3, 20.5), control2: p(3.5, 16.7))
                    path.addCurve(to: p(14.5, 3.6), control1: p(3.5, 7.4), control2: p(7.5, 3.6))
                }

            case .settings:
                circleStroke(12, 12, 3.2)
                strokePath { path in
                    for idx in 0..<8 {
                        let a = Double(idx) * .pi / 4.0
                        let r1: Double = 6.2
                        let r2: Double = 9.0
                        path.move(to: p(12 + CGFloat(cos(a) * r1), 12 + CGFloat(sin(a) * r1)))
                        path.addLine(to: p(12 + CGFloat(cos(a) * r2), 12 + CGFloat(sin(a) * r2)))
                    }
                }
                circleStroke(12, 12, 6.4)

            case .camera:
                rectStroke(3, 7, 18, 12.5, 2.6)
                strokePath { path in
                    path.move(to: p(8.2, 7))
                    path.addLine(to: p(9.6, 4.5))
                    path.addLine(to: p(14.4, 4.5))
                    path.addLine(to: p(15.8, 7))
                }
                circleStroke(12, 13.2, 3.1)

            case .sparkles:
                strokePath { path in
                    path.move(to: p(12, 3.2))
                    path.addLine(to: p(14.2, 9.8))
                    path.addLine(to: p(20.8, 12))
                    path.addLine(to: p(14.2, 14.2))
                    path.addLine(to: p(12, 20.8))
                    path.addLine(to: p(9.8, 14.2))
                    path.addLine(to: p(3.2, 12))
                    path.addLine(to: p(9.8, 9.8))
                    path.closeSubpath()
                }

            case .viewStandard:
                // Diana Delta Spec v2: Rounded viewport with top-left info strip + right gauge circle + bottom progress bar
                rectStroke(3, 4, 18, 16, 2.8)
                strokePath { path in
                    // Top-left info strip
                    path.move(to: p(6.2, 8.2)); path.addLine(to: p(11.4, 8.2))
                    path.move(to: p(6.2, 11.2)); path.addLine(to: p(9.6, 11.2))
                    // Bottom progress bar
                    path.move(to: p(6.2, 16.4)); path.addLine(to: p(17.8, 16.4))
                }
                // Right-side DualRing gauge circle
                circleStroke(15.8, 10.6, 2.5)

            case .viewMinimal:
                // Diana Delta Spec v2: Clean focus brackets with single central light ring (Scan/Focus)
                strokePath { path in
                    // Top-left corner bracket
                    path.move(to: p(3.8, 8.2)); path.addLine(to: p(3.8, 5.4))
                    path.addQuadCurve(to: p(5.4, 3.8), control: p(3.8, 3.8))
                    path.addLine(to: p(8.2, 3.8))
                    // Top-right corner bracket
                    path.move(to: p(15.8, 3.8)); path.addLine(to: p(18.6, 3.8))
                    path.addQuadCurve(to: p(20.2, 5.4), control: p(20.2, 3.8))
                    path.addLine(to: p(20.2, 8.2))
                    // Bottom-right corner bracket
                    path.move(to: p(20.2, 15.8)); path.addLine(to: p(20.2, 18.6))
                    path.addQuadCurve(to: p(18.6, 20.2), control: p(20.2, 20.2))
                    path.addLine(to: p(15.8, 20.2))
                    // Bottom-left corner bracket
                    path.move(to: p(8.2, 20.2)); path.addLine(to: p(5.4, 20.2))
                    path.addQuadCurve(to: p(3.8, 18.6), control: p(3.8, 20.2))
                    path.addLine(to: p(3.8, 15.8))
                }
                circleStroke(12, 12, 3.2)

            case .play:
                fillPath { path in
                    path.move(to: p(6.5, 4.5))
                    path.addLine(to: p(19.5, 12))
                    path.addLine(to: p(6.5, 19.5))
                    path.closeSubpath()
                }

            case .pause:
                fillPath { path in
                    path.addRoundedRect(in: CGRect(x: ox + 6.2 * s, y: oy + 5 * s, width: 3.6 * s, height: 14 * s), cornerSize: CGSize(width: 1.2 * s, height: 1.2 * s))
                    path.addRoundedRect(in: CGRect(x: ox + 14.2 * s, y: oy + 5 * s, width: 3.6 * s, height: 14 * s), cornerSize: CGSize(width: 1.2 * s, height: 1.2 * s))
                }

            case .stop:
                fillPath { path in
                    path.addRoundedRect(in: CGRect(x: ox + 5.5 * s, y: oy + 5.5 * s, width: 13 * s, height: 13 * s), cornerSize: CGSize(width: 2.2 * s, height: 2.2 * s))
                }

            case .skipNext:
                fillPath { path in
                    path.move(to: p(5.5, 5.5))
                    path.addLine(to: p(14.8, 12))
                    path.addLine(to: p(5.5, 18.5))
                    path.closeSubpath()
                }
                strokePath { path in
                    path.move(to: p(18, 5.8)); path.addLine(to: p(18, 18.2))
                }

            case .sliders:
                strokePath { path in
                    path.move(to: p(4, 7)); path.addLine(to: p(20, 7))
                    path.move(to: p(4, 12)); path.addLine(to: p(20, 12))
                    path.move(to: p(4, 17)); path.addLine(to: p(20, 17))
                }
                circleFill(9, 7, 2.0)
                circleFill(15, 12, 2.0)
                circleFill(10, 17, 2.0)

            case .pacerBolt:
                fillPath { path in
                    path.move(to: p(13.2, 2.8))
                    path.addLine(to: p(5.2, 13.2))
                    path.addLine(to: p(11.4, 13.2))
                    path.addLine(to: p(10.6, 21.2))
                    path.addLine(to: p(18.8, 10.6))
                    path.addLine(to: p(12.6, 10.6))
                    path.closeSubpath()
                }

            case .turnaround:
                strokePath { path in
                    path.move(to: p(9, 14))
                    path.addLine(to: p(9, 8.5))
                    path.addArc(center: p(13, 8.5), radius: 4 * s, startAngle: .degrees(180), endAngle: .degrees(0), clockwise: false)
                    path.addLine(to: p(17, 18))
                    path.move(to: p(6, 11.2)); path.addLine(to: p(9, 14.2)); path.addLine(to: p(12, 11.2))
                }

            case .flagCheckered:
                strokePath { path in
                    path.move(to: p(5, 21)); path.addLine(to: p(5, 4))
                    path.move(to: p(5, 4.5))
                    path.addLine(to: p(19, 4.5))
                    path.addLine(to: p(19, 14))
                    path.addLine(to: p(5, 14))
                    path.move(to: p(12, 4.5)); path.addLine(to: p(12, 14))
                    path.move(to: p(5, 9.25)); path.addLine(to: p(19, 9.25))
                }

            case .close:
                strokePath { path in
                    path.move(to: p(6, 6)); path.addLine(to: p(18, 18))
                    path.move(to: p(18, 6)); path.addLine(to: p(6, 18))
                }

            case .check:
                strokePath { path in
                    path.move(to: p(4.5, 12.5))
                    path.addLine(to: p(9.5, 17.5))
                    path.addLine(to: p(19.5, 6.5))
                }

            case .checkCircle:
                circleStroke(12, 12, 9.2)
                strokePath { path in
                    path.move(to: p(8.5, 12.2))
                    path.addLine(to: p(11, 14.8))
                    path.addLine(to: p(16, 9.5))
                }

            case .chevronLeft:
                strokePath { path in
                    path.move(to: p(15, 6)); path.addLine(to: p(9, 12)); path.addLine(to: p(15, 18))
                }

            case .chevronRight:
                strokePath { path in
                    path.move(to: p(9, 6)); path.addLine(to: p(15, 12)); path.addLine(to: p(9, 18))
                }

            case .chevronDown:
                strokePath { path in
                    path.move(to: p(6, 9)); path.addLine(to: p(12, 15)); path.addLine(to: p(18, 9))
                }

            case .arrowRight:
                strokePath { path in
                    path.move(to: p(5, 12)); path.addLine(to: p(19, 12))
                    path.move(to: p(12.5, 5.5)); path.addLine(to: p(19, 12)); path.addLine(to: p(12.5, 18.5))
                }

            case .arrowUpRight:
                strokePath { path in
                    path.move(to: p(7, 17)); path.addLine(to: p(17, 7))
                    path.move(to: p(8, 7)); path.addLine(to: p(17, 7)); path.addLine(to: p(17, 16))
                }

            case .search:
                circleStroke(11, 11, 7.2)
                strokePath { path in
                    path.move(to: p(16.4, 16.4)); path.addLine(to: p(20.8, 20.8))
                }

            case .refresh:
                strokePath { path in
                    path.addArc(center: p(12, 12), radius: 8 * s, startAngle: .degrees(200), endAngle: .degrees(330), clockwise: false)
                    path.move(to: p(19.5, 4.5)); path.addLine(to: p(19.5, 9)); path.addLine(to: p(15, 9))
                    path.addArc(center: p(12, 12), radius: 8 * s, startAngle: .degrees(20), endAngle: .degrees(150), clockwise: false)
                    path.move(to: p(4.5, 19.5)); path.addLine(to: p(4.5, 15)); path.addLine(to: p(9, 15))
                }

            case .clock:
                strokePath { path in
                    path.addArc(center: p(12, 12), radius: 8.5 * s, startAngle: .degrees(215), endAngle: .degrees(530), clockwise: false)
                    path.move(to: p(4, 5.8)); path.addLine(to: p(4, 9.6)); path.addLine(to: p(7.8, 9.6))
                    path.move(to: p(12, 7.5)); path.addLine(to: p(12, 12.2)); path.addLine(to: p(15.2, 14.2))
                }

            case .copy:
                rectStroke(8.5, 8.5, 12.5, 12.5, 2)
                strokePath { path in
                    path.move(to: p(5.5, 15.5))
                    path.addLine(to: p(4.5, 15.5))
                    path.addQuadCurve(to: p(3, 14), control: p(3, 15.5))
                    path.addLine(to: p(3, 4.5))
                    path.addQuadCurve(to: p(4.5, 3), control: p(3, 3))
                    path.addLine(to: p(14, 3))
                    path.addQuadCurve(to: p(15.5, 4.5), control: p(15.5, 3))
                    path.addLine(to: p(15.5, 5.5))
                }

            case .star:
                strokePath { path in
                    let pts = Self.starPoints(cx: 12, cy: 12, outerR: 9.2, innerR: 4.3)
                    for (idx, pt) in pts.enumerated() {
                        if idx == 0 { path.move(to: p(pt.x, pt.y)) } else { path.addLine(to: p(pt.x, pt.y)) }
                    }
                    path.closeSubpath()
                }

            case .starFilled:
                fillPath { path in
                    let pts = Self.starPoints(cx: 12, cy: 12, outerR: 9.2, innerR: 4.3)
                    for (idx, pt) in pts.enumerated() {
                        if idx == 0 { path.move(to: p(pt.x, pt.y)) } else { path.addLine(to: p(pt.x, pt.y)) }
                    }
                    path.closeSubpath()
                }

            case .award:
                circleStroke(12, 8.5, 5.6)
                strokePath { path in
                    path.move(to: p(8.8, 13.4)); path.addLine(to: p(7.4, 21.2)); path.addLine(to: p(12, 18.6)); path.addLine(to: p(16.6, 21.2)); path.addLine(to: p(15.2, 13.4))
                }

            case .cloudUpload:
                strokePath { path in
                    path.move(to: p(12, 12.5)); path.addLine(to: p(12, 20.5))
                    path.move(to: p(8.5, 15.8)); path.addLine(to: p(12, 12.2)); path.addLine(to: p(15.5, 15.8))
                    path.move(to: p(7.2, 17.5))
                    path.addCurve(to: p(4, 13.5), control1: p(5.0, 17.2), control2: p(4, 15.5))
                    path.addCurve(to: p(10.5, 6.2), control1: p(4, 9.2), control2: p(7.2, 6.2))
                    path.addCurve(to: p(16.8, 9.4), control1: p(13.8, 6.2), control2: p(16.2, 7.6))
                    path.addCurve(to: p(20.5, 13.8), control1: p(19.2, 9.5), control2: p(20.5, 11.4))
                    path.addCurve(to: p(17.5, 17.5), control1: p(20.5, 16.0), control2: p(19.2, 17.3))
                }

            case .download:
                strokePath { path in
                    path.move(to: p(12, 4)); path.addLine(to: p(12, 15))
                    path.move(to: p(7.5, 10.8)); path.addLine(to: p(12, 15.2)); path.addLine(to: p(16.5, 10.8))
                    path.move(to: p(4, 16)); path.addLine(to: p(4, 19)); path.addLine(to: p(20, 19)); path.addLine(to: p(20, 16))
                }

            case .share:
                strokePath { path in
                    path.move(to: p(12, 15)); path.addLine(to: p(12, 4))
                    path.move(to: p(7.5, 8.2)); path.addLine(to: p(12, 3.8)); path.addLine(to: p(16.5, 8.2))
                    path.move(to: p(4, 13)); path.addLine(to: p(4, 19)); path.addLine(to: p(20, 19)); path.addLine(to: p(20, 13))
                }

            case .alertTriangle:
                strokePath { path in
                    path.move(to: p(12, 3.6))
                    path.addLine(to: p(21.2, 19.6))
                    path.addLine(to: p(2.8, 19.6))
                    path.closeSubpath()
                    path.move(to: p(12, 9.2)); path.addLine(to: p(12, 13.6))
                }
                circleFill(12, 16.7, 1.05)

            case .shieldCheck:
                strokePath { path in
                    path.move(to: p(12, 3))
                    path.addLine(to: p(19.5, 6.2))
                    path.addLine(to: p(19.5, 12.2))
                    path.addCurve(to: p(12, 21), control1: p(19.5, 16.5), control2: p(16.2, 19.5))
                    path.addCurve(to: p(4.5, 12.2), control1: p(7.8, 19.5), control2: p(4.5, 16.5))
                    path.addLine(to: p(4.5, 6.2))
                    path.closeSubpath()
                    path.move(to: p(8.8, 12.2)); path.addLine(to: p(11.1, 14.5)); path.addLine(to: p(15.6, 9.8))
                }

            case .shieldOff:
                strokePath { path in
                    path.move(to: p(12, 3))
                    path.addLine(to: p(19.5, 6.2))
                    path.addLine(to: p(19.5, 12.2))
                    path.addCurve(to: p(12, 21), control1: p(19.5, 16.5), control2: p(16.2, 19.5))
                    path.addCurve(to: p(4.5, 12.2), control1: p(7.8, 19.5), control2: p(4.5, 16.5))
                    path.addLine(to: p(4.5, 6.2))
                    path.closeSubpath()
                    path.move(to: p(9, 9)); path.addLine(to: p(15, 15))
                    path.move(to: p(15, 9)); path.addLine(to: p(9, 15))
                }

            case .plus:
                strokePath { path in
                    path.move(to: p(12, 5)); path.addLine(to: p(12, 19))
                    path.move(to: p(5, 12)); path.addLine(to: p(19, 12))
                }

            case .minus:
                strokePath { path in
                    path.move(to: p(5, 12)); path.addLine(to: p(19, 12))
                }

            case .logOut:
                strokePath { path in
                    path.move(to: p(9, 20)); path.addLine(to: p(5, 20)); path.addLine(to: p(5, 4)); path.addLine(to: p(9, 4))
                    path.move(to: p(15.5, 16.5)); path.addLine(to: p(20, 12)); path.addLine(to: p(15.5, 7.5))
                    path.move(to: p(20, 12)); path.addLine(to: p(9.5, 12))
                }

            case .logIn:
                strokePath { path in
                    path.move(to: p(15, 4)); path.addLine(to: p(19, 4)); path.addLine(to: p(19, 20)); path.addLine(to: p(15, 20))
                    path.move(to: p(10.5, 16.5)); path.addLine(to: p(15, 12)); path.addLine(to: p(10.5, 7.5))
                    path.move(to: p(15, 12)); path.addLine(to: p(4, 12))
                }

            case .info:
                circleStroke(12, 12, 9)
                strokePath { path in
                    path.move(to: p(12, 11)); path.addLine(to: p(12, 16.5))
                }
                circleFill(12, 7.8, 1.0)

            case .flame:
                strokePath { path in
                    path.move(to: p(12, 3))
                    path.addCurve(to: p(18, 13.5), control1: p(15.5, 6.2), control2: p(18, 9.5))
                    path.addCurve(to: p(12, 20.5), control1: p(18, 17.5), control2: p(15.4, 20.5))
                    path.addCurve(to: p(6, 13.5), control1: p(8.6, 20.5), control2: p(6, 17.5))
                    path.addCurve(to: p(12, 3), control1: p(6, 9.5), control2: p(8.5, 6.2))
                    path.closeSubpath()
                }
            }
        }
    }

    private struct OptionalForegroundColorModifier: ViewModifier {
        let color: Color?
        func body(content: Content) -> some View {
            if let color {
                content.foregroundStyle(color)
            } else {
                content
            }
        }
    }

    private static func starPoints(cx: CGFloat, cy: CGFloat, outerR: CGFloat, innerR: CGFloat) -> [CGPoint] {
        var pts: [CGPoint] = []
        pts.reserveCapacity(10)
        for i in 0..<10 {
            let angle = (Double(i) * 36.0 - 90.0) * .pi / 180.0
            let r = (i % 2 == 0) ? outerR : innerR
            pts.append(CGPoint(x: cx + CGFloat(cos(angle)) * r, y: cy + CGFloat(sin(angle)) * r))
        }
        return pts
    }
}
