import SwiftUI

enum CSBadgeTone {
    case neutral
    case crimson
    case ok
    case warn
    case info
    case anchor
    case cockpitGold
    case cockpitGreen
    case cockpitCyan
    case cockpitNeutral
}

/// Unified capsule badge across Workbench & Cockpit.
struct CSBadge: View {
    let text: String
    var icon: CSIconName? = nil
    var dotColor: Color? = nil
    var tone: CSBadgeTone = .neutral
    var fontSize: CGFloat = 10.5

    @Environment(\.cycleStopPalette) private var palette

    private var fg: Color {
        switch tone {
        case .neutral: return palette.ink2
        case .crimson: return palette.red
        case .ok: return palette.ok
        case .warn: return palette.warn
        case .info: return palette.info
        case .anchor: return palette.anchorInk
        case .cockpitGold: return CockpitVisualTokens.goldActive
        case .cockpitGreen: return CycleStopCockpitColors.green
        case .cockpitCyan: return CycleStopCockpitColors.cyan
        case .cockpitNeutral: return CycleStopCockpitColors.muted
        }
    }

    private var bg: Color {
        switch tone {
        case .neutral: return palette.subtle
        case .crimson: return palette.redSoft
        case .ok: return palette.okSoft
        case .warn: return palette.warnSoft
        case .info: return palette.infoSoft
        case .anchor: return palette.anchor
        case .cockpitGold: return CockpitVisualTokens.goldActiveBg
        case .cockpitGreen: return CycleStopCockpitColors.greenSoft
        case .cockpitCyan: return CycleStopCockpitColors.cyan.opacity(0.14)
        case .cockpitNeutral: return Color.white.opacity(0.08)
        }
    }

    private var border: Color {
        switch tone {
        case .cockpitGold: return CockpitVisualTokens.goldActiveBorder
        case .cockpitGreen: return CockpitVisualTokens.completedBorder
        case .neutral: return palette.border
        default: return Color.clear
        }
    }

    var body: some View {
        HStack(spacing: 4) {
            if let dotColor {
                Circle()
                    .fill(dotColor)
                    .frame(width: 6, height: 6)
            }
            if let icon {
                CycleStopIcon(icon, size: fontSize + 1, color: fg)
            }
            Text(text)
                .csFont(.metric(fontSize, weight: .bold))
                .lineLimit(1)
        }
        .foregroundStyle(fg)
        .padding(.horizontal, 8)
        .padding(.vertical, 3)
        .background(bg)
        .clipShape(Capsule())
        .overlay(Capsule().stroke(border, lineWidth: border == .clear ? 0 : 1))
    }
}

/// Redline-enforced training load badge (`负荷 <数值>`, strictly neutral load label).
struct CSLoadBadge: View {
    let load: Int
    var prefix: String? = nil
    var cockpitStyle: Bool = false

    var body: some View {
        let label = prefix.map { "\($0) 负荷 \(load)" } ?? "负荷 \(load)"
        CSBadge(
            text: label,
            tone: cockpitStyle ? .cockpitGold : .neutral
        )
    }
}

/// Interactive filter chip used in Courses Catalog & Segments filters.
struct CSFilterChip: View {
    let title: String
    var count: Int? = nil
    var icon: CSIconName? = nil
    let isSelected: Bool
    let action: () -> Void

    @Environment(\.cycleStopPalette) private var palette

    var body: some View {
        Button(action: action) {
            HStack(spacing: 5) {
                if let icon {
                    CycleStopIcon(icon, size: 12.5, color: isSelected ? palette.redInk : palette.ink2)
                }
                Text(title)
                    .csFont(.ui(12, weight: isSelected ? .bold : .semibold))
                if let count {
                    Text("\(count)")
                        .csFont(.metric(10.5, weight: .bold))
                        .foregroundStyle(isSelected ? palette.redInk.opacity(0.85) : palette.ink3)
                }
            }
            .foregroundStyle(isSelected ? palette.redInk : palette.ink2)
            .padding(.horizontal, 12)
            .frame(height: 32)
            .background(isSelected ? palette.red : palette.card)
            .clipShape(Capsule())
            .overlay(Capsule().stroke(isSelected ? palette.red : palette.borderStrong, lineWidth: 1))
            .frame(minHeight: CSSpacing.minTouchTarget)
            .contentShape(Rectangle())
        }
        .buttonStyle(CSPressableButtonStyle(pressedScale: 0.96))
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }
}
