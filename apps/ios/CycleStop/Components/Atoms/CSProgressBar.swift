import SwiftUI

/// Linear progress bar for both Workbench cards and 3D Ride Cockpit headers.
struct CSProgressBar: View {
    let progress: Double
    var tint: Color? = nil
    var trackColor: Color? = nil
    var height: CGFloat = 5
    var cockpitStyle: Bool = false

    @Environment(\.cycleStopPalette) private var palette

    private var clamped: Double { min(max(progress, 0), 1) }

    var body: some View {
        let resolvedTint = tint ?? (cockpitStyle ? CockpitVisualTokens.goldActive : palette.red)
        let resolvedTrack = trackColor ?? (cockpitStyle ? Color.white.opacity(0.10) : palette.subtle)

        GeometryReader { geo in
            ZStack(alignment: .leading) {
                Capsule().fill(resolvedTrack)
                Capsule()
                    .fill(resolvedTint)
                    .frame(width: clamped > 0 ? max(height, geo.size.width * CGFloat(clamped)) : 0)
            }
        }
        .frame(height: height)
    }
}

/// Labeled slider row with tabular numeric readout and Design v2 crimson/gold tint.
struct CSSliderRow: View {
    let title: String
    let valueLabel: String
    var subtitle: String? = nil
    @Binding var value: Double
    let range: ClosedRange<Double>
    var step: Double = 1
    var tint: Color? = nil

    @Environment(\.cycleStopPalette) private var palette

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline) {
                Text(title)
                    .csFont(.ui(13, weight: .semibold))
                    .foregroundStyle(palette.ink)
                Spacer(minLength: 8)
                Text(valueLabel)
                    .csFont(.metric(13, weight: .bold))
                    .foregroundStyle(tint ?? palette.red)
            }

            Slider(value: $value, in: range, step: step)
                .tint(tint ?? palette.red)

            if let subtitle, !subtitle.isEmpty {
                Text(subtitle)
                    .csFont(.ui(11, weight: .medium))
                    .foregroundStyle(palette.ink3)
            }
        }
    }
}
