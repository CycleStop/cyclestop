import SwiftUI

/// Workbench surface styles derived 100% from `CycleStopPalette`.
public enum CSCardSurfaceStyle: Sendable {
    case solid
    case glass
    case subtle
    case dashed
    case anchor
}

/// Always-Dark Cockpit surface styles (Diana D1 + 2026-12-23 Delta Spec v2).
/// Strictly zero real-time blur / zero `.ultraThinMaterial` inside the 3D viewport for 60fps composition.
public enum CSCockpitSurfaceStyle: Sendable {
    /// Light translucent HUD panel over 3D canvas (`rgba(15, 21, 30, 0.76)` + subtle hairline border).
    case lightGlass
    /// High-contrast floating control dock (`rgba(13, 18, 26, 0.86)`).
    case controlDock
    /// Strong interactive drawer / toolbar / target capsule (`rgba(13, 18, 26, 0.90)`).
    case drawer
    /// Top Safety Alert Strip (`rgba(82, 38, 25, 0.94)` + crimson `0.65` border).
    case alert
}

private struct CSCardSurfaceModifier: ViewModifier {
    let style: CSCardSurfaceStyle
    let radius: CGFloat
    let borderOverride: Color?
    let borderWidth: CGFloat
    let elevation: CSElevationLevel?

    @Environment(\.cycleStopPalette) private var palette

    func body(content: Content) -> some View {
        let fillColor: Color = {
            switch style {
            case .solid: return palette.card
            case .glass: return palette.cardGlass
            case .subtle: return palette.subtle
            case .dashed: return palette.cardDashed
            case .anchor: return palette.anchor
            }
        }()

        let strokeColor: Color = borderOverride ?? {
            switch style {
            case .solid, .subtle: return palette.border
            case .glass: return palette.borderStrong
            case .dashed: return palette.borderDashed
            case .anchor: return palette.anchorLine
            }
        }()

        let base = content
            .background(fillColor)
            .clipShape(RoundedRectangle(cornerRadius: radius))
            .overlay(
                Group {
                    if style == .dashed {
                        RoundedRectangle(cornerRadius: radius)
                            .stroke(strokeColor, style: StrokeStyle(lineWidth: borderWidth, dash: [5, 4]))
                    } else {
                        RoundedRectangle(cornerRadius: radius)
                            .stroke(strokeColor, lineWidth: borderWidth)
                    }
                }
            )

        if let elevation {
            base.csShadow(elevation)
        } else {
            base
        }
    }
}

private struct CSCockpitSurfaceModifier: ViewModifier {
    let style: CSCockpitSurfaceStyle
    let radius: CGFloat
    let borderOverride: Color?

    func body(content: Content) -> some View {
        let fill: Color
        let stroke: Color
        let lineWidth: CGFloat
        switch style {
        case .lightGlass:
            fill = CockpitVisualTokens.glassLight
            stroke = borderOverride ?? CockpitVisualTokens.borderSoft
            lineWidth = 1.0
        case .controlDock:
            fill = CockpitVisualTokens.controlDockBg
            stroke = borderOverride ?? CockpitVisualTokens.border
            lineWidth = 1.0
        case .drawer:
            fill = CockpitVisualTokens.glassStrong
            stroke = borderOverride ?? CockpitVisualTokens.border
            lineWidth = 1.0
        case .alert:
            fill = CockpitVisualTokens.safetyAlertBg
            stroke = borderOverride ?? CockpitVisualTokens.safetyAlertBorder
            lineWidth = 1.2
        }

        return content
            .background(fill)
            .clipShape(RoundedRectangle(cornerRadius: radius))
            .overlay(
                RoundedRectangle(cornerRadius: radius)
                    .stroke(stroke, lineWidth: lineWidth)
            )
    }
}

extension View {
    public func csCardSurface(
        _ style: CSCardSurfaceStyle = .solid,
        radius: CGFloat = CycleStopRadii.lg,
        borderColor: Color? = nil,
        borderWidth: CGFloat = 1,
        elevation: CSElevationLevel? = nil
    ) -> some View {
        modifier(
            CSCardSurfaceModifier(
                style: style,
                radius: radius,
                borderOverride: borderColor,
                borderWidth: borderWidth,
                elevation: elevation
            )
        )
    }

    public func csCockpitSurface(
        _ style: CSCockpitSurfaceStyle = .lightGlass,
        radius: CGFloat = CycleStopRadii.lg,
        borderColor: Color? = nil
    ) -> some View {
        modifier(
            CSCockpitSurfaceModifier(
                style: style,
                radius: radius,
                borderOverride: borderColor
            )
        )
    }
}
