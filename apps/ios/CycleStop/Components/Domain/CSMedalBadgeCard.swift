import CycleStopCore
import SwiftUI

/// Interactive 3D tilt medal card for Medals Wall & Ride Result unlock celebration.
/// Strictly omits internal material/craft copy (`金属` / `拉丝`) from user-facing UI.
struct CSMedalBadgeCard: View {
    let media: SceneBadgeMedia
    let isEarned: Bool
    let onTap: () -> Void

    @Environment(\.cycleStopPalette) private var palette
    @State private var tiltX: Double = 0
    @State private var tiltY: Double = 0

    var body: some View {
        VStack(spacing: 8) {
            ZStack {
                DesignV2AssetImage(
                    subpath: media.medalWebpSubpath,
                    contentMode: .fit,
                    grayscale: !isEarned
                )
                .frame(width: 86, height: 86)
                .rotation3DEffect(.degrees(tiltX), axis: (x: 1, y: 0, z: 0))
                .rotation3DEffect(.degrees(tiltY), axis: (x: 0, y: 1, z: 0))
                .gesture(
                    DragGesture(minimumDistance: 2)
                        .onChanged { value in
                            tiltY = min(max(Double(value.translation.width) * 0.24, -18), 18)
                            tiltX = min(max(-Double(value.translation.height) * 0.24, -18), 18)
                        }
                        .onEnded { _ in
                            withAnimation(.spring(response: 0.32, dampingFraction: 0.72)) {
                                tiltX = 0
                                tiltY = 0
                            }
                        }
                )
            }

            VStack(spacing: 3) {
                Text(media.label)
                    .csFont(.ui(13, weight: .bold))
                    .foregroundStyle(isEarned ? palette.ink : palette.ink2)
                    .lineLimit(1)

                Text(media.topInscription)
                    .csFont(.metric(10, weight: .semibold))
                    .foregroundStyle(palette.ink3)
                    .lineLimit(1)

                CSBadge(
                    text: isEarned ? "已点亮" : "未解锁",
                    icon: isEarned ? .check : nil,
                    tone: isEarned ? .ok : .neutral,
                    fontSize: 9.5
                )
                .padding(.top, 2)
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 12)
        .frame(maxWidth: .infinity)
        .csCardSurface(isEarned ? .solid : .subtle, radius: CycleStopRadii.lg)
        .contentShape(Rectangle())
        .onTapGesture(perform: onTap)
    }
}
