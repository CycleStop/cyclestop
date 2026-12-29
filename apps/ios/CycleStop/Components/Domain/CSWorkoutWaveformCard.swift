import CycleStopCore
import SwiftUI

/// Desktop & Android 1:1 interactive workout power waveform card for Today Hero & Launch Preparation:
/// - Header row with active scrub readout pill (zone color dot + watts + duration) and optional `28pt` circular scene photo button.
/// - Interactive `WorkoutProfileCanvas` with FTP 100% dashed reference line.
/// - Bottom `0m / mid / total` time axis ticks.
struct CSWorkoutWaveformCard: View {
    let steps: [CatalogWorkoutStep]
    let ftpWatts: Int
    var intensityPercent: Int = 100
    var companionSceneId: String? = nil
    var companionSceneName: String? = nil
    var waveformHeight: CGFloat = 112
    var onTapScenePicker: (() -> Void)? = nil

    @Environment(\.cycleStopPalette) private var palette
    @State private var inspectedIndex: Int? = nil

    private var totalSeconds: Int {
        max(60, steps.reduce(0) { $0 + max(1, $1.durationSeconds) })
    }

    private var totalMinutes: Int {
        max(1, Int((Double(totalSeconds) / 60.0).rounded()))
    }

    private var scale: Double {
        Double(LaunchPreparationMath.clampIntensityPercent(intensityPercent)) / 100.0
    }

    private var inspectedStep: CatalogWorkoutStep? {
        guard let idx = inspectedIndex, idx >= 0, idx < steps.count else { return nil }
        return steps[idx]
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            // Header: Scrub Readout Pill | Companion Scene Pill
            HStack(spacing: 8) {
                if let st = inspectedStep {
                    let ratio = ((st.rampStartFraction ?? st.targetPowerFraction) + (st.rampEndFraction ?? st.targetPowerFraction)) / 2.0 * scale
                    let z = CycleStopZones.zone(forFtpRatio: ratio)
                    let watts = Int((ratio * Double(ftpWatts)).rounded())
                    HStack(spacing: 6) {
                        Circle()
                            .fill(z.color)
                            .frame(width: 7, height: 7)
                        Text(st.name)
                            .csFont(.ui(11.5, weight: .bold))
                            .foregroundStyle(palette.ink)
                            .lineLimit(1)
                        Text("\(watts)W · \(SegmentsCatalogModel.formatDurationClock(st.durationSeconds))")
                            .csFont(.metric(11, weight: .semibold))
                            .foregroundStyle(palette.ink2)
                    }
                    .padding(.horizontal, 10)
                    .padding(.vertical, 4)
                    .background(palette.subtle)
                    .clipShape(Capsule())
                } else {
                    Text("功率阶梯 · 按住滑览区间")
                        .csFont(.ui(11, weight: .semibold))
                        .foregroundStyle(palette.ink3)
                }

                Spacer(minLength: 4)

                if let sceneId = companionSceneId, let sceneName = companionSceneName {
                    Button {
                        onTapScenePicker?()
                    } label: {
                        HStack(spacing: 6) {
                            DesignV2AssetImage(subpath: SceneVisualRegistry.sceneArtSubpath(for: sceneId))
                                .frame(width: 24, height: 24)
                                .clipShape(Circle())
                                .overlay(Circle().stroke(palette.borderStrong, lineWidth: 1))
                            Text(sceneName)
                                .csFont(.ui(11.5, weight: .bold))
                                .foregroundStyle(palette.ink)
                                .lineLimit(1)
                            if onTapScenePicker != nil {
                                CycleStopIcon(.chevronRight, size: 11, color: palette.ink3)
                            }
                        }
                        .padding(.leading, 4)
                        .padding(.trailing, 10)
                        .frame(height: 30)
                        .background(palette.subtle)
                        .clipShape(Capsule())
                        .overlay(Capsule().stroke(palette.border, lineWidth: 1))
                    }
                    .buttonStyle(CSPressableButtonStyle())
                    .disabled(onTapScenePicker == nil)
                }
            }

            // Interactive Waveform Canvas
            GeometryReader { geo in
                WorkoutProfileCanvas(
                    steps: steps,
                    ftpWatts: ftpWatts,
                    intensityPercent: intensityPercent,
                    interactive: false,
                    showFtpLine: true,
                    cockpitMode: false,
                    activeStepIndex: inspectedIndex
                )
                .contentShape(Rectangle())
                .gesture(
                    DragGesture(minimumDistance: 0)
                        .onChanged { val in
                            guard !steps.isEmpty, geo.size.width > 10 else { return }
                            let frac = min(max(Double(val.location.x / geo.size.width), 0), 1)
                            let targetS = frac * Double(totalSeconds)
                            var acc = 0.0
                            for (i, st) in steps.enumerated() {
                                acc += Double(max(1, st.durationSeconds))
                                if targetS <= acc || i == steps.count - 1 {
                                    inspectedIndex = i
                                    break
                                }
                            }
                        }
                        .onEnded { _ in
                            inspectedIndex = nil
                        }
                )
            }
            .frame(height: waveformHeight)

            // Bottom Time Axis (`0m / mid / total`)
            HStack {
                Text("0m")
                Spacer()
                Text("\(max(1, totalMinutes / 2))m")
                Spacer()
                Text("\(totalMinutes)m")
            }
            .csFont(.metric(10, weight: .semibold))
            .foregroundStyle(palette.ink3)
        }
        .padding(12)
        .csCardSurface(.solid, radius: CycleStopRadii.lg)
    }
}
