import CycleStopCore
import SwiftUI

/// Desktop `CircularGallery.tsx` & Android `CoursePosterCard` 1:1 Always-Dark vertical course series poster:
/// - Vertical `0.80:1` deep obsidian slate card (`#1A212E -> #0D1117`) regardless of Light/Dark app theme.
/// - `4pt` series accent top bar + radial accent aura + subtle `18pt` blueprint engineering grid.
/// - Representative 7-zone FTP stepped terrain Canvas + `V1–V5` level indicator dots.
struct CSCoursePosterCard: View {
    let theme: PlazaThemeItem
    let isCenter: Bool
    var ladderCount: Int = 5

    private var accentColor: Color {
        Color(csHex: theme.accentHex)
    }

    var body: some View {
        ZStack(alignment: .topLeading) {
            // 1. Always-Dark obsidian poster base
            LinearGradient(
                colors: [Color(csHex: 0x1A212E), Color(csHex: 0x0D1117)],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )

            // 2. Radial series glow + subtle 18pt engineering blueprint grid
            Canvas { ctx, size in
                let glowCenter = CGPoint(x: size.width * 0.5, y: size.height * 0.24)
                let glowR = max(size.width, size.height) * 0.65
                ctx.fill(
                    Path(CGRect(origin: .zero, size: size)),
                    with: .radialGradient(
                        Gradient(stops: [
                            .init(color: accentColor.opacity(isCenter ? 0.24 : 0.14), location: 0.0),
                            .init(color: accentColor.opacity(0.0), location: 1.0)
                        ]),
                        center: glowCenter,
                        startRadius: 8,
                        endRadius: glowR
                    )
                )

                let step: CGFloat = 18
                var grid = Path()
                var x: CGFloat = step
                while x < size.width {
                    grid.move(to: CGPoint(x: x, y: 0))
                    grid.addLine(to: CGPoint(x: x, y: size.height))
                    x += step
                }
                var y: CGFloat = step
                while y < size.height {
                    grid.move(to: CGPoint(x: 0, y: y))
                    grid.addLine(to: CGPoint(x: size.width, y: y))
                    y += step
                }
                ctx.stroke(grid, with: .color(Color.white.opacity(0.045)), lineWidth: 0.7)
            }

            // 3. Content stack
            VStack(alignment: .leading, spacing: 0) {
                // 4pt top series accent bar
                Rectangle()
                    .fill(accentColor)
                    .frame(height: 4)

                VStack(alignment: .leading, spacing: 8) {
                    // Header: Series Number + Course Count
                    HStack {
                        Text(theme.num)
                            .csFont(.metric(11, weight: .heavy))
                            .tracking(1.0)
                            .foregroundStyle(accentColor)
                        Spacer()
                        Text("\(theme.count) 门课程")
                            .csFont(.metric(10.5, weight: .bold))
                            .foregroundStyle(CycleStopCockpitColors.ink.opacity(0.82))
                            .padding(.horizontal, 8)
                            .padding(.vertical, 3)
                            .background(Color.white.opacity(0.08))
                            .clipShape(Capsule())
                    }

                    // Editorial Series Title
                    VStack(alignment: .leading, spacing: 3) {
                        Text(theme.seriesName)
                            .csFont(.ui(11, weight: .semibold))
                            .foregroundStyle(CycleStopCockpitColors.muted)
                            .lineLimit(1)

                        Text(theme.name)
                            .csFont(.editorialDisplay(21))
                            .foregroundStyle(CycleStopCockpitColors.ink)
                            .lineLimit(2)
                    }

                    Spacer(minLength: 8)

                    // 7-Zone Representative Workout Terrain Canvas
                    posterTerrainCanvas
                        .frame(height: 76)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 6)
                        .background(Color.black.opacity(0.28))
                        .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.sm))
                        .overlay(
                            RoundedRectangle(cornerRadius: CycleStopRadii.sm)
                                .stroke(Color.white.opacity(0.08), lineWidth: 1)
                        )

                    // Footer: V1–V5 Ladder Dots + Enter cue
                    HStack(spacing: 6) {
                        HStack(spacing: 4) {
                            ForEach(0..<max(1, min(ladderCount, 5)), id: \.self) { idx in
                                Circle()
                                    .fill(idx < min(theme.count, 5) ? accentColor : Color.white.opacity(0.18))
                                    .frame(width: 6, height: 6)
                            }
                        }

                        Spacer()

                        if isCenter {
                            HStack(spacing: 3) {
                                Text("进入系列")
                                    .csFont(.ui(10.5, weight: .bold))
                                CycleStopIcon(.chevronRight, size: 11, color: accentColor)
                            }
                            .foregroundStyle(accentColor)
                        }
                    }
                    .padding(.top, 4)
                }
                .padding(14)
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.xl))
        .overlay(
            RoundedRectangle(cornerRadius: CycleStopRadii.xl)
                .stroke(
                    isCenter ? accentColor.opacity(0.72) : Color.white.opacity(0.16),
                    lineWidth: isCenter ? 1.8 : 1.0
                )
        )
        .overlay(
            // Zero-offscreen inner specular rim replacing expensive CoreAnimation shadow blur during 3D drag
            RoundedRectangle(cornerRadius: CycleStopRadii.xl - 1)
                .inset(by: 1.5)
                .stroke(
                    Color.black.opacity(isCenter ? 0.35 : 0.20),
                    lineWidth: 1.0
                )
        )
    }

    private var posterTerrainCanvas: some View {
        Canvas { ctx, size in
            let steps = theme.repSteps
            guard !steps.isEmpty, size.width > 12, size.height > 12 else { return }
            let totalDur = max(1.0, steps.reduce(0.0) { $0 + Double(max(1, $1.durationSeconds)) })
            let maxRatio = max(1.25, steps.compactMap { max($0.startRatio ?? 0.5, $0.endRatio ?? 0.5) }.max() ?? 1.25)

            // Subtle FTP 100% dashed reference line
            let ftpY = size.height * (1.0 - CGFloat(1.0 / maxRatio))
            var ftpLine = Path()
            ftpLine.move(to: CGPoint(x: 0, y: ftpY))
            ftpLine.addLine(to: CGPoint(x: size.width, y: ftpY))
            ctx.stroke(ftpLine, with: .color(Color.white.opacity(0.18)), style: StrokeStyle(lineWidth: 0.8, dash: [3, 3]))

            var cursorX: CGFloat = 0
            for step in steps {
                let frac = CGFloat(Double(max(1, step.durationSeconds)) / totalDur)
                let w = max(2, frac * size.width - 1.2)
                let r1 = step.startRatio ?? 0.55
                let r2 = step.endRatio ?? r1
                let h1 = max(6, CGFloat(r1 / maxRatio) * size.height)
                let h2 = max(6, CGFloat(r2 / maxRatio) * size.height)
                let zoneColor = step.isFreeRide
                    ? CycleStopCockpitColors.cyan
                    : CycleStopZones.zone(forFtpRatio: (r1 + r2) / 2.0).color

                var bar = Path()
                bar.move(to: CGPoint(x: cursorX, y: size.height))
                bar.addLine(to: CGPoint(x: cursorX, y: size.height - h1))
                bar.addLine(to: CGPoint(x: cursorX + w, y: size.height - h2))
                bar.addLine(to: CGPoint(x: cursorX + w, y: size.height))
                bar.closeSubpath()
                ctx.fill(bar, with: .color(zoneColor.opacity(0.90)))
                cursorX += frac * size.width
            }
        }
    }
}
