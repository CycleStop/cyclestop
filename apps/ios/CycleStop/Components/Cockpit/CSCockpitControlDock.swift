import CycleStopCore
import SwiftUI

/// Unified bottom-left 3D Cockpit control dock (`>= 44pt` wet-hand targets, warm gold `#FFE39A` active states,
/// continuous long-press `CSStepper`, `>= 12pt` safety isolation gap before `CSHoldToEndButton`, zero blur).
/// Adapts seamlessly to compact widths (`< 1080pt` in segment mode) without horizontal clipping.
struct CSCockpitControlDock: View {
    let isSegmentSim: Bool
    let isSegmentClimbing: Bool
    let isFreeRide: Bool
    let simSupported: Bool
    let intensityPercent: Int
    let difficultyPercent: Int
    let isPaused: Bool
    let isFinishing: Bool
    let skipCoolingDown: Bool
    let isOnLastWorkoutStep: Bool
    let isPreStartGate: Bool
    let highlightEndButton: Bool
    let availableWidth: CGFloat
    let onAdjustIntensity: (Int) -> Void
    let onAdjustDifficulty: (Int) -> Void
    let onSelectMode: (Bool) -> Void // true = FreeRide, false = ERG / SIM
    let onTogglePause: () -> Void
    let onSkipStep: () -> Void
    let onCancelPreStartGate: () -> Void
    let onEndConfirmed: () -> Void
    var onUserInteraction: (() -> Void)? = nil

    private var useWideIntensitySteppers: Bool {
        availableWidth >= 820
    }

    private var isCompactDock: Bool {
        availableWidth < 560
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if isSegmentSim && isSegmentClimbing && !isFreeRide {
                HStack(spacing: 5) {
                    CycleStopIcon(.info, size: 12, color: CockpitVisualTokens.goldActive)
                    Text("切自由骑将失去纯净成绩")
                        .csFont(.ui(11, weight: .semibold))
                }
                .foregroundStyle(CockpitVisualTokens.goldActive)
                .padding(.horizontal, 10)
                .padding(.vertical, 4)
                .csCockpitSurface(.controlDock, radius: CycleStopRadii.pill, borderColor: CockpitVisualTokens.goldActiveBorder)
            }

            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: isCompactDock ? 6 : 8) {
                    // 1. Intensity (Workout) or Trainer Grade Difficulty (Segment)
                    if isSegmentSim {
                        CSStepper(
                            valueText: "\(difficultyPercent)%",
                            label: isCompactDock ? "坡度" : "坡度感",
                            style: .cockpitCompact,
                            canDecrement: difficultyPercent > 30,
                            canIncrement: difficultyPercent < 100,
                            isDisabled: isFreeRide || !simSupported || isFinishing,
                            valueMinWidth: 42,
                            onStep: { dir in
                                onUserInteraction?()
                                onAdjustDifficulty(dir * 5)
                            }
                        )
                    } else {
                        CSStepper(
                            valueText: "\(intensityPercent)%",
                            // Codex P2-3: Always retain recognizable Chinese "强度" label even at compact widths.
                            label: "强度",
                            style: useWideIntensitySteppers ? .cockpitWide : .cockpitCompact,
                            canDecrement: intensityPercent > 50,
                            canIncrement: intensityPercent < 125,
                            isDisabled: isFreeRide || isFinishing,
                            valueMinWidth: 44,
                            onStep: { dir in
                                onUserInteraction?()
                                onAdjustIntensity(dir)
                            },
                            onLargeStep: { dir in
                                onUserInteraction?()
                                onAdjustIntensity(dir * 5)
                            }
                        )
                    }

                    dockDivider

                    // 2. Mode Switch (`ERG | FreeRide` or `SIM 控阻 | 自由骑`)
                    CSSegmentedControl(
                        options: [
                            CSSegmentedOption(
                                value: false,
                                title: isSegmentSim ? (isCompactDock ? "SIM" : "SIM 控阻") : "ERG",
                                disabled: (isSegmentSim && !simSupported) || isFinishing
                            ),
                            CSSegmentedOption(
                                value: true,
                                title: isSegmentSim ? "自由骑" : "FreeRide",
                                disabled: isFinishing
                            )
                        ],
                        selection: Binding(
                            get: { isFreeRide },
                            set: { next in
                                onUserInteraction?()
                                onSelectMode(next)
                            }
                        ),
                        style: .cockpitGold
                    )

                    dockDivider

                    // 3. Non-Blocking Pause / Resume (Warm Gold active when paused)
                    Button {
                        onUserInteraction?()
                        onTogglePause()
                    } label: {
                        HStack(spacing: 5) {
                            CycleStopIcon(
                                isPaused ? .play : .pause,
                                size: 13,
                                color: isPaused ? CockpitVisualTokens.goldActive : CycleStopCockpitColors.ink
                            )
                            Text(isPaused ? "继续" : "暂停")
                                .csFont(.ui(13, weight: .bold))
                        }
                        .foregroundStyle(isPaused ? CockpitVisualTokens.goldActive : CycleStopCockpitColors.ink)
                        .padding(.horizontal, isCompactDock ? 10 : 14)
                        .frame(minWidth: isCompactDock ? 68 : 78, minHeight: CSSpacing.minTouchTarget)
                        .background(isPaused ? CockpitVisualTokens.goldActiveBg : Color.white.opacity(0.06))
                        .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.md))
                        .overlay(
                            RoundedRectangle(cornerRadius: CycleStopRadii.md)
                                .stroke(isPaused ? CockpitVisualTokens.goldActiveBorder : CockpitVisualTokens.borderSoft, lineWidth: 1)
                        )
                    }
                    .buttonStyle(CSPressableButtonStyle())
                    .disabled(isFinishing)
                    .accessibilityLabel(isPaused ? "继续骑行" : "暂停骑行")

                    // 4. Workout Skip Step (1s cooldown + disabled on last step)
                    if !isSegmentSim {
                        let skipDisabled = skipCoolingDown || isOnLastWorkoutStep || isFinishing
                        Button {
                            onUserInteraction?()
                            onSkipStep()
                        } label: {
                            HStack(spacing: 4) {
                                CycleStopIcon(
                                    .skipForward,
                                    size: 13,
                                    color: skipDisabled ? CycleStopCockpitColors.muted.opacity(0.5) : CycleStopCockpitColors.ink
                                )
                                Text("跳步")
                                    .csFont(.ui(13, weight: .bold))
                            }
                            .foregroundStyle(skipDisabled ? CycleStopCockpitColors.muted.opacity(0.5) : CycleStopCockpitColors.ink)
                            .padding(.horizontal, 12)
                            .frame(minHeight: CSSpacing.minTouchTarget)
                            .background(Color.white.opacity(0.06))
                            .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.md))
                            .overlay(RoundedRectangle(cornerRadius: CycleStopRadii.md).stroke(CockpitVisualTokens.borderSoft, lineWidth: 1))
                        }
                        .buttonStyle(CSPressableButtonStyle())
                        .disabled(skipDisabled)
                    }

                    // >= 12pt safety isolation gap between Pause/Skip and HoldToEndButton (D4)
                    Spacer().frame(width: 6)

                    // 5. Hold-to-End (2000ms crimson fill bar + haptics)
                    CSHoldToEndButton(
                        isPreStartGate: isPreStartGate,
                        isEnding: isFinishing,
                        isHighlightedForFocus: highlightEndButton,
                        compactWidth: isCompactDock,
                        onCancelPreStartGate: {
                            onUserInteraction?()
                            onCancelPreStartGate()
                        },
                        onEndConfirmed: {
                            onUserInteraction?()
                            onEndConfirmed()
                        }
                    )
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
            }
            .csCockpitSurface(.controlDock, radius: CycleStopRadii.xl)
            .frame(maxWidth: availableWidth)
        }
    }

    private var dockDivider: some View {
        Rectangle()
            .fill(CockpitVisualTokens.divider)
            .frame(width: 1, height: 28)
    }
}

/// Diana Delta Spec v2 §1.2 Minimal Mode collapsed bottom-left `[控制]` pill.
/// Expands full `CSCockpitControlDock` on tap, auto-collapses after 4s of inactivity,
/// and remains force-expanded whenever paused or a safety alert is active.
struct CSCockpitMinimalControlHost: View {
    let forceExpanded: Bool
    let isSegmentSim: Bool
    let isSegmentClimbing: Bool
    let isFreeRide: Bool
    let simSupported: Bool
    let intensityPercent: Int
    let difficultyPercent: Int
    let isPaused: Bool
    let isFinishing: Bool
    let skipCoolingDown: Bool
    let isOnLastWorkoutStep: Bool
    let isPreStartGate: Bool
    let highlightEndButton: Bool
    let availableWidth: CGFloat
    let onAdjustIntensity: (Int) -> Void
    let onAdjustDifficulty: (Int) -> Void
    let onSelectMode: (Bool) -> Void
    let onTogglePause: () -> Void
    let onSkipStep: () -> Void
    let onCancelPreStartGate: () -> Void
    let onEndConfirmed: () -> Void

    @State private var isExpanded: Bool = false
    @State private var autoCollapseTask: Task<Void, Never>?

    private var effectiveExpanded: Bool {
        forceExpanded || isExpanded
    }

    var body: some View {
        Group {
            if effectiveExpanded {
                HStack(alignment: .bottom, spacing: 8) {
                    CSCockpitControlDock(
                        isSegmentSim: isSegmentSim,
                        isSegmentClimbing: isSegmentClimbing,
                        isFreeRide: isFreeRide,
                        simSupported: simSupported,
                        intensityPercent: intensityPercent,
                        difficultyPercent: difficultyPercent,
                        isPaused: isPaused,
                        isFinishing: isFinishing,
                        skipCoolingDown: skipCoolingDown,
                        isOnLastWorkoutStep: isOnLastWorkoutStep,
                        isPreStartGate: isPreStartGate,
                        highlightEndButton: highlightEndButton,
                        availableWidth: max(280, availableWidth - (forceExpanded ? 0 : 52)),
                        onAdjustIntensity: onAdjustIntensity,
                        onAdjustDifficulty: onAdjustDifficulty,
                        onSelectMode: onSelectMode,
                        onTogglePause: onTogglePause,
                        onSkipStep: onSkipStep,
                        onCancelPreStartGate: onCancelPreStartGate,
                        onEndConfirmed: onEndConfirmed,
                        onUserInteraction: { scheduleAutoCollapse() }
                    )

                    if !forceExpanded {
                        CSIconButton(
                            icon: .close,
                            accessibilityLabel: "收起控制条",
                            iconSize: 13,
                            visualSize: 44,
                            surface: .cockpitGlass,
                            isCircular: true
                        ) {
                            collapseNow()
                        }
                    }
                }
                .transition(.move(edge: .bottom).combined(with: .opacity))
            } else {
                Button {
                    withAnimation(.spring(response: 0.24, dampingFraction: 0.84)) {
                        isExpanded = true
                    }
                    scheduleAutoCollapse()
                } label: {
                    HStack(spacing: 6) {
                        CycleStopIcon(.sliders, size: 15, color: CockpitVisualTokens.goldActive)
                        Text("控制")
                            .csFont(.ui(13, weight: .bold))
                            .foregroundStyle(CycleStopCockpitColors.ink)
                    }
                    .padding(.horizontal, 16)
                    .frame(minWidth: 88, minHeight: CSSpacing.minTouchTarget)
                    .background(CockpitVisualTokens.targetCapsuleBg)
                    .clipShape(Capsule())
                    .overlay(Capsule().stroke(CockpitVisualTokens.border, lineWidth: 1))
                }
                .buttonStyle(CSPressableButtonStyle())
                .accessibilityLabel("展开骑行控制条")
                .transition(.opacity)
            }
        }
        .onChange(of: forceExpanded) { _, forced in
            if forced {
                autoCollapseTask?.cancel()
            } else if isExpanded {
                scheduleAutoCollapse()
            }
        }
        .onDisappear {
            autoCollapseTask?.cancel()
        }
    }

    private func scheduleAutoCollapse() {
        autoCollapseTask?.cancel()
        guard !forceExpanded else { return }
        autoCollapseTask = Task { @MainActor in
            try? await Task.sleep(for: .seconds(4))
            guard !Task.isCancelled, !forceExpanded else { return }
            withAnimation(.easeInOut(duration: 0.18)) {
                isExpanded = false
            }
        }
    }

    private func collapseNow() {
        autoCollapseTask?.cancel()
        withAnimation(.easeInOut(duration: 0.16)) {
            isExpanded = false
        }
    }
}
