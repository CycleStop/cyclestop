import SwiftUI
import UIKit

/// D4 Safety Hold-to-End Button (`2000ms` continuous press with left-to-right crimson fill,
/// automatic cancel when pointer leaves bounds, `>= 44pt` wet-hand hit target, haptic start/confirm).
/// In squad pre-start gate mode, switches cleanly to tap `"退出起跑线"`.
struct CSHoldToEndButton: View {
    let isPreStartGate: Bool
    let isEnding: Bool
    let isHighlightedForFocus: Bool
    var compactWidth: Bool = false
    let onCancelPreStartGate: (() -> Void)?
    let onEndConfirmed: () -> Void

    @State private var isPressing: Bool = false
    @State private var pressStartDate: Date?
    @State private var holdProgress: Double = 0.0
    @State private var holdTask: Task<Void, Never>?

    private let holdDurationSeconds: Double = 2.0

    var body: some View {
        if isPreStartGate {
            Button {
                UIImpactFeedbackGenerator(style: .medium).impactOccurred()
                onCancelPreStartGate?()
            } label: {
                HStack(spacing: 6) {
                    CycleStopIcon(.chevronLeft, size: 13, strokeWidth: 2.0, color: CockpitVisualTokens.safetyAlertInk)
                    Text("退出起跑线")
                        .csFont(.ui(13, weight: .bold))
                }
                .foregroundStyle(CockpitVisualTokens.safetyAlertInk)
                .padding(.horizontal, 14)
                .frame(minWidth: 112, minHeight: CSSpacing.minTouchTarget)
                .background(CockpitVisualTokens.safetyAlertBg)
                .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.md))
                .overlay(
                    RoundedRectangle(cornerRadius: CycleStopRadii.md)
                        .stroke(CockpitVisualTokens.safetyAlertBorder, lineWidth: 1.2)
                )
            }
            .buttonStyle(CSPressableButtonStyle())
            .accessibilityLabel("退出起跑线")
        } else {
            GeometryReader { geo in
                let w = geo.size.width
                let h = geo.size.height

                ZStack(alignment: .leading) {
                    // Base dark crimson-tinted pill from CockpitVisualTokens (zero hardcoded colors)
                    RoundedRectangle(cornerRadius: CycleStopRadii.md)
                        .fill(CockpitVisualTokens.holdEndBaseBg)

                    // Left-to-right crimson fill bar (D1: Crimson reserved exclusively for hold-to-end)
                    RoundedRectangle(cornerRadius: CycleStopRadii.md)
                        .fill(CycleStopCockpitColors.red)
                        .frame(width: max(0, w * CGFloat(holdProgress)))

                    HStack(spacing: 6) {
                        if isEnding {
                            ProgressView()
                                .scaleEffect(0.72)
                                .tint(CycleStopCockpitColors.ink)
                            Text("正在收口…")
                        } else if isPressing {
                            CycleStopIcon(.stopSquare, size: 12, color: CycleStopCockpitColors.ink)
                            Text(String(format: "按住 %.1fs", max(0, holdDurationSeconds * (1.0 - holdProgress))))
                        } else {
                            CycleStopIcon(.stopSquare, size: 11.5, color: CycleStopCockpitColors.ink)
                            Text(compactWidth ? "长按结束" : "按住 2 秒结束")
                        }
                    }
                    .csFont(.metric(12.5, weight: .bold))
                    .foregroundStyle(CycleStopCockpitColors.ink)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
                .overlay(
                    RoundedRectangle(cornerRadius: CycleStopRadii.md)
                        .stroke(
                            isHighlightedForFocus
                                ? CockpitVisualTokens.goldActive
                                : (isPressing ? CycleStopCockpitColors.red : CycleStopCockpitColors.red.opacity(0.62)),
                            lineWidth: isHighlightedForFocus ? 2.0 : 1.2
                        )
                )
                .contentShape(Rectangle())
                .gesture(
                    DragGesture(minimumDistance: 0)
                        .onChanged { value in
                            guard !isEnding else { return }
                            let bounds = CGRect(x: -10, y: -10, width: w + 20, height: h + 20)
                            if !bounds.contains(value.location) {
                                cancelHold()
                                return
                            }
                            if !isPressing {
                                startHold()
                            }
                        }
                        .onEnded { _ in
                            cancelHold()
                        }
                )
            }
            .frame(width: compactWidth ? 112 : 136, height: CSSpacing.minTouchTarget)
            .accessibilityLabel("按住 2 秒结束骑行")
            .onDisappear {
                cancelHold()
            }
        }
    }

    private func startHold() {
        holdTask?.cancel()
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        isPressing = true
        let start = Date()
        pressStartDate = start
        holdProgress = 0.02

        holdTask = Task { @MainActor in
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(33))
                guard isPressing, let origin = pressStartDate else { return }
                let elapsed = Date().timeIntervalSince(origin)
                let p = min(1.0, elapsed / holdDurationSeconds)
                holdProgress = p
                if p >= 1.0 {
                    UIImpactFeedbackGenerator(style: .heavy).impactOccurred()
                    isPressing = false
                    pressStartDate = nil
                    holdTask = nil
                    onEndConfirmed()
                    return
                }
            }
        }
    }

    private func cancelHold() {
        holdTask?.cancel()
        holdTask = nil
        isPressing = false
        pressStartDate = nil
        holdProgress = 0.0
    }
}
