import SwiftUI
import UIKit

/// Unified numeric stepper supporting Workbench cards, 6-Seat Squad W/kg adjustments, and 3D Ride Cockpit
/// wet-hand controls (`>= 44pt` touch targets, tactile haptics, and true continuous long-press repeat).
enum CSStepperStyle {
    case workbenchCard
    case cockpitCompact
    case cockpitWide
}

struct CSStepper: View {
    let valueText: String
    var label: String? = nil
    var style: CSStepperStyle = .workbenchCard
    var canDecrement: Bool = true
    var canIncrement: Bool = true
    var isDisabled: Bool = false
    var valueMinWidth: CGFloat = 46
    var onStep: (Int) -> Void
    var onLargeStep: ((Int) -> Void)? = nil

    @Environment(\.cycleStopPalette) private var palette

    var body: some View {
        HStack(spacing: style == .workbenchCard ? 6 : 5) {
            if let label, !label.isEmpty {
                Text(label)
                    .csFont(.ui(11, weight: .bold))
                    .foregroundStyle(style == .workbenchCard ? palette.ink2 : CycleStopCockpitColors.muted)
                    .lineLimit(1)
            }

            if style == .cockpitWide, let onLargeStep {
                repeatingButton(title: "−5%", enabled: !isDisabled && canDecrement, onTap: { onLargeStep(-1) }, onRepeat: { onLargeStep(-1) })
                repeatingButton(title: "−1%", enabled: !isDisabled && canDecrement, onTap: { onStep(-1) }, onRepeat: { onLargeStep(-1) })
            } else {
                repeatingButton(
                    icon: .minus,
                    accessibilityLabel: "减小",
                    enabled: !isDisabled && canDecrement,
                    onTap: { onStep(-1) },
                    onRepeat: { (onLargeStep ?? onStep)(-1) }
                )
            }

            Text(valueText)
                .csFont(.metric(style == .workbenchCard ? 13.5 : 13.5, weight: .heavy))
                .foregroundStyle(valueForeground)
                .frame(minWidth: valueMinWidth)
                .multilineTextAlignment(.center)
                .lineLimit(1)

            if style == .cockpitWide, let onLargeStep {
                repeatingButton(title: "+1%", enabled: !isDisabled && canIncrement, onTap: { onStep(1) }, onRepeat: { onLargeStep(1) })
                repeatingButton(title: "+5%", enabled: !isDisabled && canIncrement, onTap: { onLargeStep(1) }, onRepeat: { onLargeStep(1) })
            } else {
                repeatingButton(
                    icon: .plus,
                    accessibilityLabel: "增大",
                    enabled: !isDisabled && canIncrement,
                    onTap: { onStep(1) },
                    onRepeat: { (onLargeStep ?? onStep)(1) }
                )
            }
        }
    }

    private var valueForeground: Color {
        if isDisabled {
            return style == .workbenchCard ? palette.ink3 : CycleStopCockpitColors.muted
        }
        return style == .workbenchCard ? palette.ink : CockpitVisualTokens.goldActive
    }

    private func repeatingButton(
        title: String? = nil,
        icon: CSIconName? = nil,
        accessibilityLabel: String? = nil,
        enabled: Bool,
        onTap: @escaping () -> Void,
        onRepeat: @escaping () -> Void
    ) -> some View {
        CSContinuousStepButton(
            title: title,
            icon: icon,
            accessibilityLabel: accessibilityLabel ?? title ?? "调整",
            isCockpit: style != .workbenchCard,
            enabled: enabled,
            onTap: onTap,
            onRepeat: onRepeat
        )
    }
}

/// Internal button using `DragGesture(minimumDistance: 0)` + `Task` so holding for 400ms triggers
/// continuous repeating adjustments every 180ms with crisp tactile feedback.
private struct CSContinuousStepButton: View {
    let title: String?
    let icon: CSIconName?
    let accessibilityLabel: String
    let isCockpit: Bool
    let enabled: Bool
    let onTap: () -> Void
    let onRepeat: () -> Void

    @Environment(\.cycleStopPalette) private var palette
    @State private var isPressed: Bool = false
    @State private var didRepeat: Bool = false
    @State private var repeatTask: Task<Void, Never>?

    var body: some View {
        Group {
            if let title {
                Text(title)
                    .csFont(.metric(12, weight: .bold))
            } else if let icon {
                CycleStopIcon(icon, size: 14, strokeWidth: 2.0, color: foreground)
            }
        }
        .foregroundStyle(foreground)
        .frame(minWidth: CSSpacing.minTouchTarget, minHeight: CSSpacing.minTouchTarget)
        .background(background)
        .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.sm))
        .overlay(RoundedRectangle(cornerRadius: CycleStopRadii.sm).stroke(border, lineWidth: 1))
        .scaleEffect(isPressed ? 0.94 : 1.0)
        .animation(.easeOut(duration: 0.10), value: isPressed)
        .contentShape(Rectangle())
        .gesture(
            DragGesture(minimumDistance: 0)
                .onChanged { value in
                    guard enabled else { return }
                    let outside = abs(value.translation.width) > 36 || abs(value.translation.height) > 36
                    if outside {
                        cancelPress()
                        return
                    }
                    if !isPressed {
                        beginPress()
                    }
                }
                .onEnded { _ in
                    if isPressed && !didRepeat && enabled {
                        UIImpactFeedbackGenerator(style: .light).impactOccurred()
                        onTap()
                    }
                    cancelPress()
                }
        )
        .opacity(enabled ? 1.0 : 0.42)
        .accessibilityElement()
        .accessibilityLabel(accessibilityLabel)
        .accessibilityAddTraits(.isButton)
        .onDisappear { cancelPress() }
    }

    private var foreground: Color {
        if isCockpit {
            return enabled ? CycleStopCockpitColors.ink : CycleStopCockpitColors.muted.opacity(0.45)
        }
        return enabled ? palette.ink : palette.ink3
    }

    private var background: Color {
        if isCockpit {
            return isPressed ? CockpitVisualTokens.goldActiveBg : Color.white.opacity(0.06)
        }
        return isPressed ? palette.card : palette.subtle
    }

    private var border: Color {
        if isCockpit {
            return isPressed ? CockpitVisualTokens.goldActiveBorder : CockpitVisualTokens.borderSoft
        }
        return palette.border
    }

    private func beginPress() {
        isPressed = true
        didRepeat = false
        repeatTask?.cancel()
        repeatTask = Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(400))
            while !Task.isCancelled && isPressed && enabled {
                didRepeat = true
                UIImpactFeedbackGenerator(style: .rigid).impactOccurred()
                onRepeat()
                try? await Task.sleep(for: .milliseconds(180))
            }
        }
    }

    private func cancelPress() {
        repeatTask?.cancel()
        repeatTask = nil
        isPressed = false
    }
}
