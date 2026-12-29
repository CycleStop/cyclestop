import CycleStopCore
import SwiftUI

/// Unified empty state block with pure vector icon, title, subtitle, and optional CTA.
struct CSEmptyStateView: View {
    let icon: CSIconName
    let title: String
    let subtitle: String
    var actionTitle: String? = nil
    var onAction: (() -> Void)? = nil

    @Environment(\.cycleStopPalette) private var palette

    var body: some View {
        VStack(spacing: 10) {
            CycleStopIcon(icon, size: 28, color: palette.ink3)
                .frame(width: 52, height: 52)
                .background(palette.subtle)
                .clipShape(Circle())

            Text(title)
                .csFont(.ui(15, weight: .bold))
                .foregroundStyle(palette.ink)

            Text(subtitle)
                .csFont(.ui(12.5, weight: .medium))
                .foregroundStyle(palette.ink2)
                .multilineTextAlignment(.center)
                .frame(maxWidth: 360)

            if let actionTitle, let onAction {
                CSButton(title: actionTitle, variant: .primary, size: .compact, action: onAction)
                    .padding(.top, 4)
            }
        }
        .padding(.vertical, 24)
        .padding(.horizontal, 18)
        .frame(maxWidth: .infinity)
        .csCardSurface(.dashed, radius: CycleStopRadii.lg)
    }
}

enum CSBannerTone {
    case info
    case ok
    case warn
    case error
}

/// Inline status banner for Workbench cards & sheets.
struct CSInlineBanner: View {
    let message: String
    var tone: CSBannerTone = .info
    var actionTitle: String? = nil
    var onAction: (() -> Void)? = nil

    @Environment(\.cycleStopPalette) private var palette

    private var icon: CSIconName {
        switch tone {
        case .info: return .info
        case .ok: return .check
        case .warn, .error: return .alertTriangle
        }
    }

    private var fg: Color {
        switch tone {
        case .info: return palette.info
        case .ok: return palette.ok
        case .warn: return palette.warn
        case .error: return palette.red
        }
    }

    private var bg: Color {
        switch tone {
        case .info: return palette.infoSoft
        case .ok: return palette.okSoft
        case .warn: return palette.warnSoft
        case .error: return palette.redSoft
        }
    }

    var body: some View {
        HStack(spacing: 8) {
            CycleStopIcon(icon, size: 15, color: fg)
            Text(message)
                .csFont(.ui(12, weight: .semibold))
                .foregroundStyle(palette.ink)
                .frame(maxWidth: .infinity, alignment: .leading)
            if let actionTitle, let onAction {
                Button(action: onAction) {
                    Text(actionTitle)
                        .csFont(.ui(11.5, weight: .bold))
                        .foregroundStyle(fg)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 5)
                        .background(palette.card)
                        .clipShape(Capsule())
                }
                .buttonStyle(.plain)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 9)
        .background(bg)
        .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.md))
        .overlay(
            RoundedRectangle(cornerRadius: CycleStopRadii.md)
                .stroke(fg.opacity(0.28), lineWidth: 1)
        )
    }
}

/// Cockpit top safety alert strip (Diana Redline 5 + Delta Spec v2 friendly Chinese copy mapping).
/// Never exposes raw protocol tokens like `FTMS_STOPPED_BY_USER` or `0x2ADA`.
struct CSCockpitAlertStrip: View {
    let rawMessage: String
    let actionLabel: String
    let onAction: () -> Void

    var body: some View {
        let friendly = SplitScreenCockpitPolicy.mapFriendlyCockpitAlert(rawMessage) ?? rawMessage
        HStack(spacing: 10) {
            CycleStopIcon(.alertTriangle, size: 14, color: CycleStopCockpitColors.red)

            Text(friendly)
                .csFont(.ui(12, weight: .bold))
                .foregroundStyle(CockpitVisualTokens.safetyAlertInk)
                .lineLimit(2)

            Button(action: onAction) {
                Text(actionLabel)
                    .csFont(.ui(12, weight: .bold))
                    .foregroundStyle(CockpitVisualTokens.safetyAlertInk)
                    .padding(.horizontal, 12)
                    .frame(minHeight: CSSpacing.minTouchTarget)
                    .background(Color.white.opacity(0.12))
                    .clipShape(Capsule())
            }
            .buttonStyle(CSPressableButtonStyle())
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 5)
        .csCockpitSurface(.alert, radius: CycleStopRadii.md)
    }
}
