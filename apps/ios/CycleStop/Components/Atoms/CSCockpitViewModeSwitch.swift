import CycleStopCore
import SwiftUI
import UIKit

/// Diana Delta Spec v2 (2026-12-23) §1.1–1.2:
/// Unified `[标准视图 | 极简视图]` dual-icon segmented switch replacing legacy `[3D | 2D]`.
/// Both modes stay over the live 100% full-bleed 3D ride viewport; active state uses warm gold `#FFE39A`.
struct CSCockpitViewModeSwitch: View {
    @Binding var mode: CockpitViewMode
    var isLockedMinimalBySplitView: Bool = false
    var onModeChanged: ((CockpitViewMode) -> Void)? = nil

    var body: some View {
        HStack(spacing: 2) {
            modeButton(
                target: .standard,
                icon: .viewStandard,
                accessibilityLabel: "标准视图",
                disabled: isLockedMinimalBySplitView
            )
            modeButton(
                target: .minimal,
                icon: .viewMinimal,
                accessibilityLabel: "极简视图",
                disabled: false
            )
        }
        .padding(3)
        .background(CockpitVisualTokens.glassStrong)
        .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.md))
        .overlay(
            RoundedRectangle(cornerRadius: CycleStopRadii.md)
                .stroke(CockpitVisualTokens.border, lineWidth: 1)
        )
    }

    private func modeButton(
        target: CockpitViewMode,
        icon: CSIconName,
        accessibilityLabel: String,
        disabled: Bool
    ) -> some View {
        let selected = (mode == target)
        return Button {
            guard !disabled else { return }
            if mode != target {
                UIImpactFeedbackGenerator(style: .light).impactOccurred()
                withAnimation(.easeInOut(duration: 0.16)) {
                    mode = target
                }
                onModeChanged?(target)
            }
        } label: {
            CycleStopIcon(
                icon,
                size: 18,
                strokeWidth: 1.6,
                color: selected ? CockpitVisualTokens.goldActive : CycleStopCockpitColors.muted
            )
            .frame(width: CSSpacing.minTouchTarget, height: CSSpacing.minTouchTarget)
            .background(selected ? CockpitVisualTokens.goldActiveBg : Color.clear)
            .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.sm))
            .overlay(
                RoundedRectangle(cornerRadius: CycleStopRadii.sm)
                    .stroke(selected ? CockpitVisualTokens.goldActiveBorder : Color.clear, lineWidth: 1)
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(CSPressableButtonStyle(pressedScale: 0.94))
        .disabled(disabled)
        .opacity(disabled ? 0.38 : 1.0)
        .accessibilityLabel(accessibilityLabel)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}
