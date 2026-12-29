import SwiftUI

/// Unified spacing scale aligned with Design v2 workbench and tablet touch rhythm.
public enum CSSpacing {
    public static let xxs: CGFloat = 4
    public static let xs: CGFloat = 6
    public static let sm: CGFloat = 8
    public static let md: CGFloat = 12
    public static let lg: CGFloat = 16
    public static let xl: CGFloat = 20
    public static let xxl: CGFloat = 28

    /// Minimum wet-hand interactive touch target on iPadOS (`≥44pt`).
    public static let minTouchTarget: CGFloat = 44
    /// Mandatory bottom Home Indicator safety clearance inside fullscreen 3D ride cockpit (`≥21pt`).
    public static let cockpitBottomSafeFloor: CGFloat = 22
}

/// Unified 3-step elevation ladder mirroring Desktop `--cs-shadow-sm / md / lg`.
public enum CSElevationLevel: Sendable {
    case sm
    case md
    case lg
}

private struct CSElevationModifier: ViewModifier {
    let level: CSElevationLevel
    @Environment(\.cycleStopPalette) private var palette

    func body(content: Content) -> some View {
        let opacityScale: Double = palette.isDark ? 0.50 : 0.22
        switch level {
        case .sm:
            content.shadow(color: palette.overlaySoft.opacity(opacityScale), radius: 6, x: 0, y: 2)
        case .md:
            content.shadow(color: palette.overlaySoft.opacity(opacityScale * 1.25), radius: 14, x: 0, y: 5)
        case .lg:
            content.shadow(color: palette.overlaySoft.opacity(opacityScale * 1.5), radius: 24, x: 0, y: 10)
        }
    }
}

extension View {
    public func csShadow(_ level: CSElevationLevel) -> some View {
        modifier(CSElevationModifier(level: level))
    }
}
