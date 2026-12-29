import CycleStopCore
import SwiftUI

struct SegmentScrubReadout: Sendable, Equatable {
    let distanceKm: Double
    let elevationM: Double
    let gradePct: Double
    let sectorName: String?
}

/// 5-tier grade-colored mini elevation silhouette for world cards & segment explore cards.
struct MiniElevationProfileCanvas: View {
    let route: CatalogRoute

    var body: some View {
        Canvas { ctx, size in
            let w = size.width
            let h = size.height
            guard w > 4, h > 4 else { return }
            let ys = route.profileElevation
            let gs = route.profileGrade
            let count = min(ys.count, gs.count)
            guard count >= 2 else { return }

            let minY = ys.min() ?? 0
            let maxY = ys.max() ?? (minY + 1)
            let span = max(8.0, maxY - minY)
            let topPad: CGFloat = 4
            let bottomPad: CGFloat = 2
            let plotH = max(4, h - topPad - bottomPad)

            func point(_ idx: Int) -> CGPoint {
                let x = CGFloat(idx) / CGFloat(count - 1) * w
                let norm = (ys[idx] - minY) / span
                let y = h - bottomPad - CGFloat(norm) * plotH
                return CGPoint(x: x, y: y)
            }

            for i in 0..<(count - 1) {
                let p0 = point(i)
                let p1 = point(i + 1)
                let color = Color(csHex: ClimbProGradeScale.colorHex(forGradePercent: gs[i]))

                var fillPath = Path()
                fillPath.move(to: CGPoint(x: p0.x, y: h))
                fillPath.addLine(to: p0)
                fillPath.addLine(to: p1)
                fillPath.addLine(to: CGPoint(x: p1.x, y: h))
                fillPath.closeSubpath()
                ctx.fill(fillPath, with: .color(color.opacity(0.28)))

                var strokePath = Path()
                strokePath.move(to: p0)
                strokePath.addLine(to: p1)
                ctx.stroke(strokePath, with: .color(color), lineWidth: 1.8)
            }
        }
    }
}

/// Unclipped interactive 5-tier grade-colored hero elevation chart with climb/landmark markers,
/// peak elevation callout, and live touch scrub readout.
struct SegmentHeroElevationCanvas: View {
    let route: CatalogRoute
    var showLandmarks: Bool = true
    var interactive: Bool = true
    var onScrubChanged: ((SegmentScrubReadout?) -> Void)? = nil

    @Environment(\.cycleStopPalette) private var palette
    @State private var scrubFraction: Double?

    var body: some View {
        GeometryReader { geo in
            let ys = route.profileElevation
            let gs = route.profileGrade
            let count = min(ys.count, gs.count)
            let minY = ys.min() ?? 0
            let maxY = ys.max() ?? (minY + 1)
            let span = max(12.0, maxY - minY)
            // Generous vertical padding ensures climb peaks & landmark labels are NEVER clipped
            let topPad: CGFloat = showLandmarks ? 30 : 14
            let bottomPad: CGFloat = showLandmarks ? 22 : 10
            let sidePad: CGFloat = 10

            ZStack(alignment: .topLeading) {
                Canvas { ctx, size in
                    let w = size.width
                    let h = size.height
                    guard w > 24, h > 30, count >= 2 else { return }

                    let plotW = max(10, w - sidePad * 2)
                    let plotH = max(10, h - topPad - bottomPad)

                    // Subtle horizontal elevation reference grid lines
                    for step in 0...2 {
                        let gy = topPad + CGFloat(step) * (plotH / 2)
                        var gridPath = Path()
                        gridPath.move(to: CGPoint(x: sidePad, y: gy))
                        gridPath.addLine(to: CGPoint(x: sidePad + plotW, y: gy))
                        ctx.stroke(
                            gridPath,
                            with: .color(palette.divider.opacity(0.8)),
                            style: StrokeStyle(lineWidth: 0.8, dash: [3, 4])
                        )
                    }

                    func pt(_ idx: Int) -> CGPoint {
                        let x = sidePad + CGFloat(idx) / CGFloat(count - 1) * plotW
                        let norm = (ys[idx] - minY) / span
                        let y = topPad + (1.0 - CGFloat(norm)) * plotH
                        return CGPoint(x: x, y: y)
                    }

                    // Grade-colored filled bands + crisp top ridge line
                    for i in 0..<(count - 1) {
                        let p0 = pt(i)
                        let p1 = pt(i + 1)
                        let color = Color(csHex: ClimbProGradeScale.colorHex(forGradePercent: gs[i]))

                        var band = Path()
                        band.move(to: CGPoint(x: p0.x, y: topPad + plotH))
                        band.addLine(to: p0)
                        band.addLine(to: p1)
                        band.addLine(to: CGPoint(x: p1.x, y: topPad + plotH))
                        band.closeSubpath()
                        ctx.fill(band, with: .color(color.opacity(0.28)))

                        var seg = Path()
                        seg.move(to: p0)
                        seg.addLine(to: p1)
                        ctx.stroke(seg, with: .color(color), lineWidth: 2.2)
                    }

                    // Sector landmark vertical dividers & dots
                    if showLandmarks, !route.sectors.isEmpty, route.distanceMeters > 10 {
                        let segOrigin = route.segmentStartMeters
                        for sector in route.sectors {
                            let relM = max(0, min(route.distanceMeters, sector.endMeters - segOrigin))
                            let frac = relM / route.distanceMeters
                            let idx = min(count - 1, max(0, Int((frac * Double(count - 1)).rounded())))
                            let p = pt(idx)

                            var vLine = Path()
                            vLine.move(to: CGPoint(x: p.x, y: topPad))
                            vLine.addLine(to: CGPoint(x: p.x, y: topPad + plotH))
                            ctx.stroke(
                                vLine,
                                with: .color(palette.ink3.opacity(0.32)),
                                style: StrokeStyle(lineWidth: 0.9, dash: [3, 3])
                            )

                            let dotRect = CGRect(x: p.x - 3.5, y: p.y - 3.5, width: 7, height: 7)
                            ctx.fill(Path(ellipseIn: dotRect), with: .color(palette.card))
                            ctx.stroke(Path(ellipseIn: dotRect), with: .color(palette.red), lineWidth: 1.6)
                        }
                    }

                    // Interactive scrub crosshair
                    if let frac = scrubFraction {
                        let idx = min(count - 1, max(0, Int((frac * Double(count - 1)).rounded())))
                        let p = pt(idx)
                        var v = Path()
                        v.move(to: CGPoint(x: p.x, y: topPad - 6))
                        v.addLine(to: CGPoint(x: p.x, y: topPad + plotH))
                        ctx.stroke(v, with: .color(palette.red), lineWidth: 1.5)

                        let halo = CGRect(x: p.x - 5, y: p.y - 5, width: 10, height: 10)
                        ctx.fill(Path(ellipseIn: halo), with: .color(palette.red))
                        ctx.stroke(Path(ellipseIn: halo), with: .color(palette.card), lineWidth: 2)
                    }
                }

                // Unclipped Top Landmark & Peak Chips
                if showLandmarks && count >= 2 {
                    HStack(spacing: 6) {
                        HStack(spacing: 4) {
                            CycleStopIcon(.arrowUpRight, size: 10.5, color: palette.ink)
                            Text("+\(Int(route.elevationGainMeters.rounded()))m 爬升")
                                .csFont(.metric(10.5, weight: .bold))
                        }
                        .foregroundStyle(palette.ink)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 3)
                        .background(palette.cardGlass)
                        .clipShape(Capsule())
                        .overlay(Capsule().stroke(palette.border, lineWidth: 0.8))

                        Text("最高海拔 \(Int(maxY.rounded()))m")
                            .csFont(.metric(10.5, weight: .semibold))
                            .foregroundStyle(palette.ink2)
                            .padding(.horizontal, 7)
                            .padding(.vertical, 3)
                            .background(palette.cardGlass)
                            .clipShape(Capsule())
                            .overlay(Capsule().stroke(palette.border, lineWidth: 0.8))

                        if let firstSector = route.sectors.last {
                            Text("地标 · \(firstSector.name)")
                                .csFont(.ui(10.5, weight: .medium))
                                .foregroundStyle(palette.red)
                                .lineLimit(1)
                                .padding(.horizontal, 7)
                                .padding(.vertical, 3)
                                .background(palette.redSoft)
                                .clipShape(Capsule())
                        }
                    }
                    .padding(.leading, sidePad)
                    .padding(.top, 4)

                    // Bottom distance / sector axis labels
                    VStack {
                        Spacer()
                        HStack {
                            Text("0.0 km")
                            Spacer()
                            if let midSector = route.sectors.dropFirst().first ?? route.sectors.first {
                                Text(midSector.name)
                                    .lineLimit(1)
                                Spacer()
                            }
                            Text(String(format: "%.1f km", route.distanceMeters / 1000.0))
                        }
                        .csFont(.metric(10, weight: .medium))
                        .foregroundStyle(palette.ink3)
                        .padding(.horizontal, sidePad)
                        .padding(.bottom, 3)
                    }
                }
            }
            .contentShape(Rectangle())
            .gesture(
                DragGesture(minimumDistance: 0)
                    .onChanged { value in
                        guard interactive, count >= 2, geo.size.width > sidePad * 2 else { return }
                        let plotW = geo.size.width - sidePad * 2
                        let frac = min(max(Double((value.location.x - sidePad) / plotW), 0), 1)
                        scrubFraction = frac
                        let idx = min(count - 1, max(0, Int((frac * Double(count - 1)).rounded())))
                        let distMeters = frac * route.distanceMeters
                        let absDist = route.segmentStartMeters + distMeters
                        let sector = route.sectors.first { absDist >= $0.startMeters && absDist <= $0.endMeters }
                        onScrubChanged?(
                            SegmentScrubReadout(
                                distanceKm: distMeters / 1000.0,
                                elevationM: ys[idx],
                                gradePct: gs[idx],
                                sectorName: sector?.name
                            )
                        )
                    }
                    .onEnded { _ in
                        guard interactive else { return }
                        scrubFraction = nil
                        onScrubChanged?(nil)
                    }
            )
        }
    }
}
