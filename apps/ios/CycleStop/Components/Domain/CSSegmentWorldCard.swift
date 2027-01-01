import CycleStopCore
import SwiftUI

/// Desktop & Android 1:1 Official World Card for Segments L1 Spatial Gallery & Grid:
/// - Full-bleed world photography (`DesignV2AssetImage`) + dark bottom scrim.
/// - Top climb category badge + `32pt` earned medal thumbnail.
/// - Compact elevation sparkline + distance / ascent / avg grade metrics.
struct CSSegmentWorldCard: View {
    let group: SceneGroup
    let isEarned: Bool
    let isCenter: Bool

    private var accentColor: Color { Color(csHex: group.accentHex) }

    var body: some View {
        ZStack(alignment: .bottomLeading) {
            if let previewURL = group.previewImageURL {
                OpenPackLocalPreviewImage(fileURL: previewURL, accentColor: accentColor)
                    .clipped()
            } else if group.packSource == .demo || group.packSource == .local {
                OpenPackLocalPreviewImage(fileURL: nil, accentColor: accentColor)
                    .clipped()
            } else {
                DesignV2AssetImage(
                    subpath: SceneVisualRegistry.sceneArtSubpath(for: group.sceneId),
                    sizeBucket: .card
                )
                .clipped()
            }

            LinearGradient(
                stops: [
                    .init(color: Color.black.opacity(0.08), location: 0.0),
                    .init(color: Color.black.opacity(0.32), location: 0.45),
                    .init(color: Color.black.opacity(0.86), location: 1.0)
                ],
                startPoint: .top,
                endPoint: .bottom
            )

            VStack(alignment: .leading, spacing: 0) {
                // Top Row: Climb Category Badge + Optional Multi-Atmosphere Light Discovery Badge + Earned Medal Thumbnail
                HStack(alignment: .top, spacing: 6) {
                    CSBadge(
                        text: group.climbCategoryLabel,
                        tone: .cockpitGold,
                        fontSize: 10
                    )
                    if let spec = SceneWeatherCatalog.spec(forWorldId: group.sceneId),
                       spec.options.count >= 2 {
                        let highlightOpt = spec.options.first(where: { $0.id == spec.highlightOptionId }) ?? spec.options[0]
                        HStack(spacing: 4) {
                            AtmosphereVectorIcon(iconId: highlightOpt.iconId, size: 11, color: CycleStopCockpitColors.ink)
                            Text(spec.l1BadgeSummaryZh)
                                .csFont(.ui(10, weight: .bold))
                                .foregroundStyle(CycleStopCockpitColors.ink)
                                .lineLimit(1)
                        }
                        .padding(.horizontal, 7)
                        .frame(height: 22)
                        .background(Color(red: 15 / 255, green: 18 / 255, blue: 24 / 255).opacity(0.74))
                        .clipShape(Capsule())
                        .overlay(Capsule().stroke(Color.white.opacity(0.18), lineWidth: 1))
                    }
                    Spacer()
                    if isEarned {
                        let badge = SceneVisualRegistry.badgeMedia(for: group.sceneId)
                        DesignV2AssetImage(
                            subpath: badge.cardWebpSubpath,
                            sizeBucket: .badge,
                            contentMode: .fit
                        )
                        .frame(width: 32, height: 32)
                    }
                }

                Spacer(minLength: 10)

                // World Name & Region
                Text(group.region)
                    .csFont(.ui(10.5, weight: .semibold))
                    .foregroundStyle(CycleStopCockpitColors.muted)
                    .lineLimit(1)

                Text(group.fullName)
                    .csFont(.editorialDisplay(20))
                    .foregroundStyle(CycleStopCockpitColors.ink)
                    .lineLimit(1)

                Text(group.tagline)
                    .csFont(.ui(11, weight: .medium))
                    .foregroundStyle(CycleStopCockpitColors.ink.opacity(0.80))
                    .lineLimit(1)
                    .padding(.top, 2)

                if let attribution = group.attribution {
                    OpenPackCardAttributionRow(attribution: attribution, cockpitContrast: true)
                        .padding(.top, 4)
                }

                // Mini elevation sparkline
                elevationSparkline(route: group.defaultSegment)
                    .frame(height: 28)
                    .padding(.top, 8)

                // Bottom Stats Row
                HStack(spacing: 10) {
                    Text(String(format: "%.1f km", group.defaultSegment.distanceMeters / 1000.0))
                    Text("·")
                        .foregroundStyle(CycleStopCockpitColors.muted)
                    Text("+\(Int(group.defaultSegment.elevationGainMeters.rounded()))m")
                    Text("·")
                        .foregroundStyle(CycleStopCockpitColors.muted)
                    Text(CockpitVisualTokens.signedGradeText(group.defaultSegment.avgGradePct))
                        .foregroundStyle(CockpitVisualTokens.climbProColor(forGradePercent: group.defaultSegment.avgGradePct))
                }
                .csFont(.metric(11, weight: .bold))
                .foregroundStyle(CycleStopCockpitColors.ink)
                .padding(.top, 6)
            }
            .padding(14)
        }
        .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.xl))
        .overlay(
            RoundedRectangle(cornerRadius: CycleStopRadii.xl)
                .stroke(isCenter ? accentColor.opacity(0.80) : Color.white.opacity(0.18), lineWidth: isCenter ? 1.8 : 1)
        )
        .overlay(
            // Zero-offscreen depth rim replacing per-frame 18pt Gaussian shadow blur during 120Hz 3D arc drag
            RoundedRectangle(cornerRadius: CycleStopRadii.xl - 1)
                .inset(by: 1.5)
                .stroke(Color.black.opacity(isCenter ? 0.38 : 0.22), lineWidth: 1.0)
        )
    }

    private func elevationSparkline(route: CatalogRoute) -> some View {
        Canvas { ctx, size in
            let elev = route.profileElevation.count >= 2 ? route.profileElevation : route.trackElevation
            guard elev.count >= 2, size.width > 12, size.height > 8 else { return }
            let lo = elev.min() ?? 0
            let hi = elev.max() ?? (lo + 1)
            let span = max(10.0, hi - lo)

            var fill = Path()
            var line = Path()
            for (i, e) in elev.enumerated() {
                let x = CGFloat(i) / CGFloat(elev.count - 1) * size.width
                let y = size.height - CGFloat((e - lo) / span) * (size.height - 4) - 2
                if i == 0 {
                    fill.move(to: CGPoint(x: x, y: size.height))
                    fill.addLine(to: CGPoint(x: x, y: y))
                    line.move(to: CGPoint(x: x, y: y))
                } else {
                    fill.addLine(to: CGPoint(x: x, y: y))
                    line.addLine(to: CGPoint(x: x, y: y))
                }
            }
            fill.addLine(to: CGPoint(x: size.width, y: size.height))
            fill.closeSubpath()

            ctx.fill(fill, with: .color(accentColor.opacity(0.28)))
            ctx.stroke(line, with: .color(accentColor), style: StrokeStyle(lineWidth: 1.6, lineJoin: .round))
        }
    }
}
