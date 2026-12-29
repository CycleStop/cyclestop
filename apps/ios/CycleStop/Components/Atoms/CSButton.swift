import SwiftUI

/// Unified button hierarchy for CycleStop Workbench (Light/Dark) and 3D Ride Cockpit (Always-Dark).
/// Enforces `>= 44pt` touch targets on wet-hand / primary controls and subtle tactile press feedback.
enum CSButtonStyleVariant {
    case primary
    case secondary
    case ghost
    case danger
    case cockpitGold
    case cockpitSurface
}

enum CSButtonSize {
    case compact   // visual 34pt, hit target 44pt
    case regular   // visual 42pt, hit target 44pt
    case prominent // visual 48pt, hit target 48pt

    var visualHeight: CGFloat {
        switch self {
        case .compact: return 34
        case .regular: return 42
        case .prominent: return 48
        }
    }

    var horizontalPadding: CGFloat {
        switch self {
        case .compact: return 12
        case .regular: return 16
        case .prominent: return 20
        }
    }

    var fontSize: CGFloat {
        switch self {
        case .compact: return 12
        case .regular: return 13.5
        case .prominent: return 15
        }
    }

    var iconSize: CGFloat {
        switch self {
        case .compact: return 13.5
        case .regular: return 15
        case .prominent: return 16.5
        }
    }
}

struct CSPressableButtonStyle: ButtonStyle {
    var pressedScale: CGFloat = 0.97

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed ? pressedScale : 1.0)
            .opacity(configuration.isPressed ? 0.90 : 1.0)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}

struct CSButton: View {
    let title: String
    var icon: CSIconName? = nil
    var trailingIcon: CSIconName? = nil
    var variant: CSButtonStyleVariant = .primary
    var size: CSButtonSize = .regular
    var fullWidth: Bool = false
    var isLoading: Bool = false
    var isDisabled: Bool = false
    var radius: CGFloat = CycleStopRadii.md
    let action: () -> Void

    @Environment(\.cycleStopPalette) private var palette

    private var foregroundColor: Color {
        switch variant {
        case .primary: return palette.redInk
        case .secondary: return palette.ink
        case .ghost: return palette.ink2
        case .danger: return palette.red
        case .cockpitGold: return CockpitVisualTokens.goldActive
        case .cockpitSurface: return CycleStopCockpitColors.ink
        }
    }

    private var backgroundColor: Color {
        switch variant {
        case .primary: return palette.red
        case .secondary: return palette.card
        case .ghost: return Color.clear
        case .danger: return palette.redSoft
        case .cockpitGold: return CockpitVisualTokens.goldActiveBg
        case .cockpitSurface: return Color.white.opacity(0.06)
        }
    }

    private var borderColor: Color {
        switch variant {
        case .primary: return Color.clear
        case .secondary: return palette.borderStrong
        case .ghost: return Color.clear
        case .danger: return palette.red.opacity(0.35)
        case .cockpitGold: return CockpitVisualTokens.goldActiveBorder
        case .cockpitSurface: return CockpitVisualTokens.borderSoft
        }
    }

    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                if isLoading {
                    ProgressView()
                        .scaleEffect(0.76)
                        .tint(foregroundColor)
                } else if let icon {
                    CycleStopIcon(icon, size: size.iconSize, color: foregroundColor)
                }

                Text(title)
                    .csFont(.ui(size.fontSize, weight: .bold))
                    .lineLimit(1)

                if let trailingIcon, !isLoading {
                    CycleStopIcon(trailingIcon, size: size.iconSize - 1, color: foregroundColor)
                }
            }
            .foregroundStyle(foregroundColor)
            .padding(.horizontal, size.horizontalPadding)
            .frame(maxWidth: fullWidth ? .infinity : nil)
            .frame(height: size.visualHeight)
            .background(backgroundColor)
            .clipShape(RoundedRectangle(cornerRadius: radius))
            .overlay(
                RoundedRectangle(cornerRadius: radius)
                    .stroke(borderColor, lineWidth: borderColor == .clear ? 0 : 1)
            )
            .frame(minHeight: CSSpacing.minTouchTarget)
            .contentShape(Rectangle())
        }
        .buttonStyle(CSPressableButtonStyle())
        .disabled(isDisabled || isLoading)
        .opacity(isDisabled ? 0.45 : 1.0)
    }
}

/// Square or circular icon button enforcing a `44×44pt` minimum touch target.
struct CSIconButton: View {
    enum Surface {
        case workbenchGlass
        case workbenchSubtle
        case cockpitGlass
        case cockpitGold
        case plain
    }

    let icon: CSIconName
    let accessibilityLabel: String
    var iconSize: CGFloat = 17
    var visualSize: CGFloat = 36
    var surface: Surface = .workbenchGlass
    var isCircular: Bool = true
    var cornerRadius: CGFloat = CycleStopRadii.md
    var foregroundColor: Color? = nil
    var isDisabled: Bool = false
    let action: () -> Void

    @Environment(\.cycleStopPalette) private var palette

    private var resolvedForeground: Color {
        if let foregroundColor { return foregroundColor }
        switch surface {
        case .workbenchGlass, .workbenchSubtle, .plain:
            return palette.ink
        case .cockpitGlass:
            return CycleStopCockpitColors.ink
        case .cockpitGold:
            return CockpitVisualTokens.goldActive
        }
    }

    private var resolvedBackground: Color {
        switch surface {
        case .workbenchGlass: return palette.cardGlass
        case .workbenchSubtle: return palette.subtle
        case .cockpitGlass: return CockpitVisualTokens.glassStrong
        case .cockpitGold: return CockpitVisualTokens.goldActiveBg
        case .plain: return Color.clear
        }
    }

    private var resolvedBorder: Color {
        switch surface {
        case .workbenchGlass: return palette.borderStrong
        case .workbenchSubtle: return palette.border
        case .cockpitGlass: return CockpitVisualTokens.borderSoft
        case .cockpitGold: return CockpitVisualTokens.goldActiveBorder
        case .plain: return Color.clear
        }
    }

    var body: some View {
        Button(action: action) {
            CycleStopIcon(icon, size: iconSize, color: resolvedForeground)
                .frame(width: visualSize, height: visualSize)
                .background(resolvedBackground)
                .clipShape(isCircular ? AnyShape(Circle()) : AnyShape(RoundedRectangle(cornerRadius: cornerRadius)))
                .overlay(
                    isCircular
                        ? AnyShape(Circle()).stroke(resolvedBorder, lineWidth: resolvedBorder == .clear ? 0 : 1)
                        : AnyShape(RoundedRectangle(cornerRadius: cornerRadius)).stroke(resolvedBorder, lineWidth: resolvedBorder == .clear ? 0 : 1)
                )
                .frame(minWidth: CSSpacing.minTouchTarget, minHeight: CSSpacing.minTouchTarget)
                .contentShape(Rectangle())
        }
        .buttonStyle(CSPressableButtonStyle(pressedScale: 0.94))
        .disabled(isDisabled)
        .opacity(isDisabled ? 0.45 : 1.0)
        .accessibilityLabel(accessibilityLabel)
    }
}

/// Standard sheet/modal dismiss button (`44×44pt` hit target, `32×32pt` circular surface).
struct CSCloseButton: View {
    var cockpitStyle: Bool = false
    var accessibilityLabel: String = "关闭"
    let action: () -> Void

    var body: some View {
        CSIconButton(
            icon: .close,
            accessibilityLabel: accessibilityLabel,
            iconSize: 13.5,
            visualSize: 32,
            surface: cockpitStyle ? .cockpitGlass : .workbenchSubtle,
            isCircular: true,
            action: action
        )
    }
}
