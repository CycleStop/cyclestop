import CycleStopCore
import SwiftUI

/// Golden `0621b46` & Desktop `DualRingGauge.tsx` 1:1 frameless circular dual-ring power/cadence gauge:
/// - **Zero rectangular outer card / zero box border** over the 3D scene.
/// - Independent top target/grade capsule (`rgba(13,18,26,0.88)` + `1pt rgba(255,255,255,0.12)`).
/// - Soft full-circle translucent vignette (`0%: 0.56 -> 56%: 0.44 -> 80%: 0.24 -> 96%: 0.08 -> 100%: 0.00`).
/// - Outer Z1–Z7 flat-cap ring (`lineWidth = 0.021*S`) with crisp segment gaps & translucent pure white watt ticks (no harsh outline).
/// - Slender inner cadence silver rail (`lineWidth = 0.006*S`) + cyan target arc + lightweight live dot (`r = 0.017*S`).
/// - Constant coral red heart icon (dims opacity when HR disconnected/stale instead of turning gray) + constant warm gold WATTS
///   + 2-column × 2-row centered stacked Speed (`km/h`) & Cadence (`RPM`) in the lower half of the dial.
struct DualRingPowerCadenceGauge: View {
    struct SegmentReadout: Equatable {
        let gradePercent: Double?
        let altitudeMeters: Double?
        let difficultyPercent: Int
        let isFreeRide: Bool
    }

    let ftpWatts: Int
    let livePowerW: Int?
    let liveCadenceRpm: Int?
    let liveHeartRateBpm: Int?
    let speedKmh: Double?
    let targetWatts: Int?
    let cadenceTargetRange: ClosedRange<Int>?
    let isRampStep: Bool
    let isFreeRide: Bool
    let segment: SegmentReadout?
    var gaugeWidth: CGFloat = 236
    var maxHrBpm: Int = 190

    private nonisolated static let startDeg: Double = 135.0
    private nonisolated static let sweepDeg: Double = 270.0
    private nonisolated static let zoneBoundaries: [Double] = [0.0, 0.55, 0.75, 0.90, 1.05, 1.20, 1.50, 1.80]

    private var effectiveTarget: Int? {
        (isFreeRide || segment != nil) ? nil : targetWatts
    }

    private var safeFtp: Double {
        Double(max(80, ftpWatts))
    }

    private var maxPowerScale: Double {
        max(safeFtp * 1.8, Double(effectiveTarget ?? 0) + 10.0)
    }

    private func powerRatio(_ watts: Double) -> Double {
        min(max(watts / maxPowerScale, 0.0), 1.0)
    }

    private func rpmRatio(_ rpm: Double) -> Double {
        min(max((rpm - 50.0) / 70.0, 0.0), 1.0)
    }

    var body: some View {
        let s = gaugeWidth
        let cx = 0.50 * s
        let cy = 0.53 * s

        VStack(spacing: 10) {
            targetCapsule

            ZStack {
                // Soft full-circle dark translucent backdrop (`0%: 0.56 -> 100%: 0.00`)
                Circle()
                    .fill(
                        RadialGradient(
                            stops: CockpitVisualTokens.gaugeVignetteStops,
                            center: .center,
                            startRadius: 0,
                            endRadius: 0.50 * s
                        )
                    )
                    .frame(width: s, height: s)
                    .position(x: cx, y: cy)

                // Outer Z1–Z7 + Pure White FTP Ticks + Target Bracket + Pointer + Slender Inner Cadence Ring
                ringCanvas(sizeS: s)
                    .frame(width: s, height: s)

                // Interior Readouts: Coral Red Heart HR / Constant Warm Gold WATTS / 2x2 Stacked Speed & Cadence
                interiorReadouts(sizeS: s, cx: cx, cy: cy)
            }
            .frame(width: s, height: s)
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel("实时双环功率与踏频仪表")
    }

    // MARK: - Independent Top Target / Grade Capsule

    private var targetCapsule: some View {
        HStack(spacing: 5) {
            if let seg = segment {
                let gradeColor = seg.gradePercent.map { CockpitVisualTokens.climbProColor(forGradePercent: $0) } ?? CycleStopCockpitColors.muted
                let gradeStr = seg.gradePercent.map { CockpitVisualTokens.signedGradeText($0) } ?? "—"
                let altStr = seg.altitudeMeters.map { "\(Int($0.rounded()))m" } ?? "—"

                Text("坡度 \(gradeStr)")
                    .foregroundStyle(gradeColor)
                    .fontWeight(.bold)
                Text("·")
                    .foregroundStyle(CycleStopCockpitColors.muted)
                Text("海拔 \(altStr)")
                    .foregroundStyle(CycleStopCockpitColors.ink)
                Text("·")
                    .foregroundStyle(CycleStopCockpitColors.muted)
                Text(seg.isFreeRide ? "自由骑" : "SIM \(seg.difficultyPercent)%")
                    .foregroundStyle(CockpitVisualTokens.goldActive)
                    .fontWeight(.bold)
            } else if isFreeRide {
                Text("FREE RIDE")
                    .foregroundStyle(CycleStopCockpitColors.cyan)
                    .fontWeight(.bold)
            } else if let tgt = effectiveTarget, tgt > 0 {
                if isRampStep {
                    CycleStopIcon(.arrowUpRight, size: 11, color: CockpitVisualTokens.goldActive)
                    Text("RAMP · \(tgt) W")
                        .foregroundStyle(CockpitVisualTokens.goldActive)
                        .fontWeight(.bold)
                } else {
                    let lo = max(0, tgt - 10)
                    let hi = tgt + 10
                    Text("\(lo)–\(hi) W")
                        .foregroundStyle(CockpitVisualTokens.goldActive)
                        .fontWeight(.bold)
                }
            } else {
                Text("— W")
                    .foregroundStyle(CycleStopCockpitColors.muted)
            }
        }
        .csFont(.metric(max(10.5, gaugeWidth * 0.047), weight: .semibold))
        .lineLimit(1)
        .minimumScaleFactor(0.82)
        .padding(.horizontal, 12)
        .frame(height: 25)
        .background(CockpitVisualTokens.targetCapsuleBg)
        .clipShape(Capsule())
        .overlay(Capsule().stroke(CockpitVisualTokens.border, lineWidth: 1))
    }

    // MARK: - Normalized Golden Dual-Ring Canvas (`135° → 405°`, `270°` Sweep)

    private func ringCanvas(sizeS: CGFloat) -> some View {
        Canvas { ctx, size in
            let s = min(size.width, size.height)
            let cx = 0.50 * s
            let cy = 0.53 * s
            let center = CGPoint(x: cx, y: cy)

            let rOuter = 0.384 * s
            let outerStroke = max(3.6, 0.021 * s) // Golden 0.020–0.022*S flat-cap precision
            let rTick = 0.446 * s
            let rTarget = 0.412 * s
            let rInner = 0.324 * s
            let innerTrackStroke = max(1.2, 0.006 * s) // Slender 0.006*S silver cadence rail
            let innerTargetStroke = max(2.2, 0.012 * s)
            let dotR = max(3.0, 0.017 * s)

            func angleRad(_ t: Double) -> Double {
                (Self.startDeg + Self.sweepDeg * min(max(t, 0.0), 1.0)) * .pi / 180.0
            }

            func pt(radius: CGFloat, ratio: Double) -> CGPoint {
                let a = angleRad(ratio)
                return CGPoint(x: cx + CGFloat(cos(a)) * radius, y: cy + CGFloat(sin(a)) * radius)
            }

            func arcPath(radius: CGFloat, from a: Double, to b: Double) -> Path {
                var p = Path()
                let clampedA = min(max(a, 0), 1)
                let clampedB = min(max(b, 0), 1)
                guard clampedB > clampedA + 0.001 else { return p }
                p.addArc(
                    center: center,
                    radius: radius,
                    startAngle: .degrees(Self.startDeg + Self.sweepDeg * clampedA),
                    endAngle: .degrees(Self.startDeg + Self.sweepDeg * clampedB),
                    clockwise: false
                )
                return p
            }

            let zones = CycleStopZones.ftpZones

            // 1. Outer Z1–Z7 Flat-Cap Segments with Crisp Zone Gaps + Pure Translucent White Ticks
            for i in 0..<zones.count {
                let z = zones[i]
                let gap = 0.0085
                let low = powerRatio(safeFtp * Self.zoneBoundaries[i]) + (i == 0 ? 0.0 : gap)
                let high = (i == zones.count - 1 ? 1.0 : powerRatio(safeFtp * Self.zoneBoundaries[i + 1]) - gap)

                if high > low {
                    let bgArc = arcPath(radius: rOuter, from: low, to: high)
                    let baseOpacity = livePowerW == nil ? 0.22 : 0.38
                    ctx.stroke(
                        bgArc,
                        with: .color(z.color.opacity(baseOpacity)),
                        style: StrokeStyle(lineWidth: outerStroke, lineCap: .butt)
                    )

                    if let watts = livePowerW {
                        let pRatio = powerRatio(Double(watts))
                        if pRatio > low {
                            let activeArc = arcPath(radius: rOuter, from: low, to: min(high, pRatio))
                            ctx.stroke(
                                activeArc,
                                with: .color(z.color),
                                style: StrokeStyle(lineWidth: outerStroke, lineCap: .butt)
                            )
                        }
                    }
                }

                // Pure translucent white FTP ticks (no harsh stroke outline)
                if i < 6 {
                    let tickRatio = powerRatio(safeFtp * Self.zoneBoundaries[i + 1])
                    let tickPos = pt(radius: rTick, ratio: tickRatio)
                    let wattTick = Int((safeFtp * Self.zoneBoundaries[i + 1]).rounded())
                    let tickFontSize = max(8.5, 0.042 * s)
                    let mainText = Text("\(wattTick)")
                        .font(.custom(CSFont.interSemiBold, size: tickFontSize).monospacedDigit())
                        .foregroundStyle(CockpitVisualTokens.gaugeTickInk)
                    ctx.draw(ctx.resolve(mainText), at: tickPos, anchor: .center)
                }
            }

            // 2. Warm Gold Target Bracket Arc (`#FFE39A`)
            if let tgt = effectiveTarget, tgt > 0 {
                let a = powerRatio(Double(max(0, tgt - 10)))
                let b = powerRatio(Double(tgt + 10))
                let targetArc = arcPath(radius: rTarget, from: a, to: b)
                ctx.stroke(
                    targetArc,
                    with: .color(CockpitVisualTokens.goldActive.opacity(livePowerW == nil ? 0.38 : 1.0)),
                    style: StrokeStyle(lineWidth: max(2.0, 0.010 * s), lineCap: .round)
                )
            }

            // 3. Glowing Radial Power Pointer
            if let watts = livePowerW {
                let t = powerRatio(Double(watts))
                let a = angleRad(t)
                let innerPt = CGPoint(x: cx + CGFloat(cos(a)) * (rOuter - outerStroke * 1.15), y: cy + CGFloat(sin(a)) * (rOuter - outerStroke * 1.15))
                let outerPt = CGPoint(x: cx + CGFloat(cos(a)) * (rOuter + outerStroke * 1.15), y: cy + CGFloat(sin(a)) * (rOuter + outerStroke * 1.15))
                var ptr = Path()
                ptr.move(to: innerPt)
                ptr.addLine(to: outerPt)
                ctx.stroke(
                    ptr,
                    with: .color(CockpitVisualTokens.gaugePointerGlow),
                    style: StrokeStyle(lineWidth: max(4.6, 0.022 * s), lineCap: .round)
                )
                ctx.stroke(
                    ptr,
                    with: .color(CockpitVisualTokens.gaugePointerCore),
                    style: StrokeStyle(lineWidth: max(2.2, 0.010 * s), lineCap: .round)
                )
            }

            // 4. Slender Inner Cadence Silver Rail (`0.006*S`, 50–120 RPM)
            let railArc = arcPath(radius: rInner, from: 0, to: 1)
            ctx.stroke(
                railArc,
                with: .color(CockpitVisualTokens.cadenceTrack),
                style: StrokeStyle(lineWidth: innerTrackStroke, lineCap: .round)
            )

            // Cyan Cadence Target Arc
            if let range = cadenceTargetRange {
                let cArc = arcPath(
                    radius: rInner,
                    from: rpmRatio(Double(range.lowerBound)),
                    to: rpmRatio(Double(range.upperBound))
                )
                ctx.stroke(
                    cArc,
                    with: .color(CycleStopCockpitColors.cyan.opacity(liveCadenceRpm == nil ? 0.35 : 0.92)),
                    style: StrokeStyle(lineWidth: innerTargetStroke, lineCap: .round)
                )
            }

            // Lightweight Live Cadence Dot (`r_dot = 0.017*S`)
            if let cad = liveCadenceRpm {
                let dotPos = pt(radius: rInner, ratio: rpmRatio(Double(cad)))
                let outOfRange = cadenceTargetRange.map { cad < $0.lowerBound || cad > $0.upperBound } ?? false
                let dotColor = outOfRange ? CockpitVisualTokens.cadenceDotOutOfRange : CockpitVisualTokens.cadenceDotInRange
                let dotRect = CGRect(x: dotPos.x - dotR, y: dotPos.y - dotR, width: dotR * 2, height: dotR * 2)
                ctx.fill(Path(ellipseIn: dotRect), with: .color(dotColor))
            }
        }
    }

    // MARK: - Interior Readouts (Coral Red Heart / Warm Gold Power / 2-Col × 2-Row Stacked Speed & Cadence)

    private func interiorReadouts(sizeS s: CGFloat, cx: CGFloat, cy: CGFloat) -> some View {
        let hrNumberColor: Color = {
            if let hr = liveHeartRateBpm {
                return CycleStopZones.hrColor(forBpm: hr, maxHrBpm: maxHrBpm)
            }
            return CycleStopCockpitColors.muted
        }()

        return ZStack {
            // Line 1: Heart Rate (`y = cy - 0.190*S`) — Constant Coral Red Heart (dims opacity when stale, never gray)
            HStack(alignment: .center, spacing: 3.5) {
                CycleStopIcon(
                    .heartFilled,
                    size: max(11, 0.050 * s),
                    color: CycleStopCockpitColors.red.opacity(liveHeartRateBpm == nil ? 0.38 : 1.0)
                )
                Text(liveHeartRateBpm.map(String.init) ?? "—")
                    .csFont(.metric(max(13, 0.068 * s), weight: .bold))
                    .foregroundStyle(hrNumberColor)
                Text("HR")
                    .csFont(.ui(max(8.5, 0.038 * s), weight: .semibold))
                    .foregroundStyle(CycleStopCockpitColors.muted)
            }
            .position(x: cx, y: cy - 0.190 * s)

            // Line 2: Live Power (`y = cy - 0.005*S`, constant warm gold `#FFE39A`)
            Text(livePowerW.map(String.init) ?? "—")
                .csFont(.metric(max(36, 0.210 * s), weight: .heavy))
                .foregroundStyle(livePowerW == nil ? CycleStopCockpitColors.muted : CockpitVisualTokens.goldActive)
                .lineLimit(1)
                .minimumScaleFactor(0.75)
                .frame(width: 0.56 * s)
                .position(x: cx, y: cy - 0.005 * s)

            // Line 3: Unit `WATTS` (`y = cy + 0.118*S`)
            Text("WATTS")
                .csFont(.ui(max(8.5, 0.042 * s), weight: .bold))
                .tracking(1.1)
                .foregroundStyle(CycleStopCockpitColors.muted)
                .position(x: cx, y: cy + 0.118 * s)

            // Line 4: 2-Column × 2-Row Centered Stacked Speed (`km/h`) & Cadence (`RPM`) (`y = cy + 0.255*S`)
            HStack(spacing: max(18, 0.115 * s)) {
                VStack(spacing: 1) {
                    Text(speedKmh.map { String(format: "%.1f", $0) } ?? "—")
                        .csFont(.metric(max(13, 0.072 * s), weight: .bold))
                        .foregroundStyle(speedKmh == nil ? CycleStopCockpitColors.muted : CycleStopCockpitColors.ink)
                    Text("km/h")
                        .csFont(.ui(max(8, 0.040 * s), weight: .semibold))
                        .foregroundStyle(CycleStopCockpitColors.muted)
                }
                .frame(minWidth: 0.20 * s)

                VStack(spacing: 1) {
                    Text(liveCadenceRpm.map(String.init) ?? "—")
                        .csFont(.metric(max(13, 0.072 * s), weight: .bold))
                        .foregroundStyle(liveCadenceRpm == nil ? CycleStopCockpitColors.muted : CycleStopCockpitColors.ink)
                    Text("RPM")
                        .csFont(.ui(max(8, 0.040 * s), weight: .semibold))
                        .foregroundStyle(CycleStopCockpitColors.muted)
                }
                .frame(minWidth: 0.20 * s)
            }
            .position(x: cx, y: cy + 0.255 * s)
        }
    }
}
