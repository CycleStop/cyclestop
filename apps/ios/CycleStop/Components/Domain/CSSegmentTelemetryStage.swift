import CycleStopCore
import SwiftUI

/// Desktop `SegmentDetailStage` 1:1 interactive telemetry preview stage for Segments L2 & Launch Preparation:
/// - Top 4-column live scrub HUD (Distance / Altitude / Instant Grade / Landmark).
/// - Left 2D planar Minimap with synced scrub cursor dot + Right interactive `SegmentElevationCanvas`.
struct CSSegmentTelemetryStage: View {
    let route: CatalogRoute
    var stageHeight: CGFloat = 188

    @Environment(\.cycleStopPalette) private var palette
    @State private var scrubFraction: Double? = nil

    private var trackElev: [Double] {
        route.trackElevation.count >= 2 ? route.trackElevation : route.profileElevation
    }

    private var trackGrade: [Double] {
        route.trackGrade.count >= 2 ? route.trackGrade : route.profileGrade
    }

    private var totalDistanceM: Double {
        max(route.totalTrackMeters, route.distanceMeters, 100)
    }

    private var activeDistanceM: Double {
        guard let frac = scrubFraction else { return 0 }
        return min(max(frac, 0), 1) * totalDistanceM
    }

    private var activeSampleIndex: Int {
        guard !trackElev.isEmpty else { return 0 }
        let frac = scrubFraction ?? 0
        return min(max(Int((frac * Double(trackElev.count - 1)).rounded()), 0), trackElev.count - 1)
    }

    private var activeAltitudeM: Int {
        guard !trackElev.isEmpty else { return 0 }
        return Int(trackElev[activeSampleIndex].rounded())
    }

    private var activeGradePct: Double {
        guard !trackGrade.isEmpty else { return route.avgGradePct }
        let idx = min(activeSampleIndex, trackGrade.count - 1)
        return trackGrade[idx]
    }

    private var activeSectorName: String {
        if let match = route.sectors.first(where: { activeDistanceM >= $0.startMeters && activeDistanceM <= $0.endMeters }) {
            return "S\(match.index + 1) \(match.name)"
        }
        return scrubFraction == nil ? "全赛段" : route.title
    }

    private var hasTrackBuffer: Bool {
        route.totalTrackMeters > route.distanceMeters + 10.0
    }

    var body: some View {
        VStack(spacing: 8) {
            // Top 4-Column Live Scrub HUD
            HStack(spacing: 8) {
                hudMetric(
                    label: scrubFraction == nil ? (hasTrackBuffer ? "全程(含引道/缓冲)" : "总距离") : "位置里程",
                    value: String(format: "%.2f km", (scrubFraction == nil ? totalDistanceM : activeDistanceM) / 1000.0),
                    tint: palette.ink
                )
                hudMetric(
                    label: scrubFraction == nil ? "累计爬升" : "当前海拔",
                    value: scrubFraction == nil ? "+\(Int(route.elevationGainMeters.rounded())) m" : "\(activeAltitudeM) m",
                    tint: palette.ink
                )
                hudMetric(
                    label: scrubFraction == nil ? "平均坡度" : "瞬时坡度",
                    value: CockpitVisualTokens.signedGradeText(scrubFraction == nil ? route.avgGradePct : activeGradePct),
                    tint: CockpitVisualTokens.climbProColor(forGradePercent: scrubFraction == nil ? route.avgGradePct : activeGradePct)
                )
                hudMetric(
                    label: "所在分段",
                    value: activeSectorName,
                    tint: palette.red
                )
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .csCardSurface(.subtle, radius: CycleStopRadii.md)

            // Left 2D Planar Minimap + Right Interactive Elevation Profile
            GeometryReader { geo in
                let mapW = min(max(132, geo.size.width * 0.28), 186)
                HStack(spacing: 10) {
                    planarMinimapCanvas
                        .frame(width: mapW)
                        .csCardSurface(.solid, radius: CycleStopRadii.md)

                    ZStack(alignment: .topLeading) {
                        SegmentHeroElevationCanvas(route: route, showLandmarks: true, interactive: false)

                        if let frac = scrubFraction {
                            let x = CGFloat(min(max(frac, 0), 1)) * max(1, geo.size.width - mapW - 10)
                            Rectangle()
                                .fill(palette.red)
                                .frame(width: 2)
                                .offset(x: x)
                                .allowsHitTesting(false)
                        }
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .contentShape(Rectangle())
                    .gesture(
                        DragGesture(minimumDistance: 0)
                            .onChanged { val in
                                let elevW = max(1, geo.size.width - mapW - 10)
                                scrubFraction = min(max(Double(val.location.x / elevW), 0), 1)
                            }
                            .onEnded { _ in
                                scrubFraction = nil
                            }
                    )
                    .csCardSurface(.solid, radius: CycleStopRadii.md)
                }
            }
            .frame(height: stageHeight)
        }
    }

    private var planarMinimapCanvas: some View {
        Canvas { ctx, size in
            let xs: [Double] = route.trackX.count >= 2
                ? route.trackX
                : (0..<max(2, trackElev.count)).map { Double($0) * max(1, route.stepMeters) }
            let zs: [Double] = route.trackZ.count == xs.count
                ? route.trackZ
                : (0..<xs.count).map { sin(Double($0) * 0.08) * 18.0 }

            let minX = xs.min() ?? 0
            let maxX = xs.max() ?? 1
            let minZ = zs.min() ?? 0
            let maxZ = zs.max() ?? 1
            let spanX = max(30, maxX - minX)
            let spanZ = max(30, maxZ - minZ)
            let scale = min((size.width - 26) / spanX, (size.height - 26) / spanZ)
            let midX = (minX + maxX) / 2.0
            let midZ = (minZ + maxZ) / 2.0

            func mapPoint(at idx: Int) -> CGPoint {
                let i = min(max(idx, 0), xs.count - 1)
                return CGPoint(
                    x: size.width * 0.5 + CGFloat((xs[i] - midX) * scale),
                    y: size.height * 0.5 + CGFloat((zs[i] - midZ) * scale)
                )
            }

            var path = Path()
            for i in 0..<xs.count {
                let pt = mapPoint(at: i)
                if i == 0 { path.move(to: pt) } else { path.addLine(to: pt) }
            }
            ctx.stroke(path, with: .color(palette.ink2.opacity(0.65)), style: StrokeStyle(lineWidth: 2.6, lineCap: .round, lineJoin: .round))

            // Start & Finish dots
            let startPt = mapPoint(at: 0)
            let endPt = mapPoint(at: xs.count - 1)
            ctx.fill(Path(ellipseIn: CGRect(x: startPt.x - 3.5, y: startPt.y - 3.5, width: 7, height: 7)), with: .color(palette.ok))
            ctx.fill(Path(ellipseIn: CGRect(x: endPt.x - 3.5, y: endPt.y - 3.5, width: 7, height: 7)), with: .color(palette.red))

            // Synced scrub cursor dot
            if let frac = scrubFraction {
                let sIdx = Int((min(max(frac, 0), 1) * Double(xs.count - 1)).rounded())
                let cur = mapPoint(at: sIdx)
                ctx.fill(Path(ellipseIn: CGRect(x: cur.x - 6, y: cur.y - 6, width: 12, height: 12)), with: .color(palette.red.opacity(0.25)))
                ctx.fill(Path(ellipseIn: CGRect(x: cur.x - 3.5, y: cur.y - 3.5, width: 7, height: 7)), with: .color(palette.red))
            }
        }
    }

    private func hudMetric(label: String, value: String, tint: Color) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label)
                .csFont(.ui(10, weight: .semibold))
                .foregroundStyle(palette.ink3)
            Text(value)
                .csFont(.metric(12.5, weight: .bold))
                .foregroundStyle(tint)
                .lineLimit(1)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
