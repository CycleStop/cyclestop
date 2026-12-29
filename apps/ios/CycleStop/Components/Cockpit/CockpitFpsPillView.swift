import CycleStopCore
import SwiftUI

/// Ultra-light cockpit corner FPS pill (Diana v1.1.1 §4.3–4.5):
/// - Zero blur / zero Material (strictly solid dark glass + 1pt border)
/// - Hit-test transparent (`.allowsHitTesting(false)`)
/// - `.monospacedDigit()` tabular numbers, 500ms-throttled upstream updates
/// - Target-30 honest steady tone (>= 28 FPS neutral)
struct CockpitFpsPillView: View {
    let measuredFps: Double?
    let effectiveFpsCap: Int?
    let effectiveEngine: String?

    private var tone: FpsPillTone {
        GraphicsSettingsResolver.resolveFpsPillTone(
            measuredFps: measuredFps,
            effectiveFpsCap: effectiveFpsCap
        )
    }

    private var engineTag: String {
        GraphicsSettingsResolver.formatEngineHudTag(effectiveEngine)
    }

    private var fpsText: String {
        if let fps = measuredFps, fps.isFinite, fps > 0.5 {
            return String(format: "%.0f", fps.rounded())
        }
        return "--"
    }

    private var dotColor: Color {
        switch tone {
        case .steady: return Color(red: 243 / 255, green: 242 / 255, blue: 237 / 255).opacity(0.55)
        case .warn: return CycleStopPalette.dark.warn
        case .low: return Color(red: 1.0, green: 140 / 255, blue: 130 / 255)
        }
    }

    private var valueColor: Color {
        switch tone {
        case .steady: return CycleStopCockpitColors.ink.opacity(0.88)
        case .warn: return CycleStopPalette.dark.warn
        case .low: return Color(red: 1.0, green: 140 / 255, blue: 130 / 255)
        }
    }

    var body: some View {
        HStack(spacing: 5) {
            Circle()
                .fill(dotColor)
                .frame(width: 5, height: 5)
            Text(fpsText)
                .csFont(.metric(11, weight: .semibold))
                .monospacedDigit()
                .foregroundStyle(valueColor)
            Text("FPS · \(engineTag)")
                .csFont(.metric(11, weight: .semibold))
                .monospacedDigit()
                .foregroundStyle(CycleStopCockpitColors.muted)
        }
        .padding(.horizontal, 9)
        .frame(height: 24)
        .background(CycleStopCockpitColors.glass)
        .clipShape(Capsule())
        .overlay(
            Capsule()
                .stroke(CycleStopCockpitColors.border, lineWidth: 1)
        )
        .opacity(0.88)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}
