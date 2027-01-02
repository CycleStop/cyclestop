import CycleStopCore
import SwiftUI

// MARK: - Build 904 Pixel-Faithful 6-HUD Native SwiftUI/Canvas Compositions
// Pure declarative (zero hardcoded pack IDs), strictly zero blur / zero Material,
// forced `.monospacedDigit()`, `.allowsHitTesting(false)`, flat 1 MiB stack-safe views.

private enum HudCompMath {
    static let zoneRatios: [Double] = [0, 0.55, 0.75, 0.90, 1.05, 1.20, 1.50, 1.80]
    static let hrZoneColors: [UInt32] = [0x9AA5B1, 0x629CD1, 0x22A86B, 0xE5B217, 0xF06D2F, 0xE03A2D]
    static let hrZoneNames: [String] = ["恢复", "有氧", "节奏", "阈值", "无氧", "极限"]
    static let warmGold = Color(csHex: 0xFFE39A)
    static let cyan = Color(csHex: 0x91FFF5)
    static let muted = Color(csHex: 0x98A4B8)
    static let ink = Color(csHex: 0xF3F2ED)

    static func polar(cx: CGFloat, cy: CGFloat, r: CGFloat, deg: Double) -> CGPoint {
        let rad = deg * .pi / 180.0
        return CGPoint(x: cx + r * CGFloat(cos(rad)), y: cy + r * CGFloat(sin(rad)))
    }

    static func liveNumber(_ snapshot: HudTelemetrySnapshot, field: String) -> Double? {
        guard case .value(let v) = snapshot.state(forField: field), v.isFinite else { return nil }
        return v
    }

    static func formatSignedGrade(_ grade: Double?) -> String {
        guard let grade, grade.isFinite else { return HudV2ColorScales.missingPlaceholder }
        let rounded = (grade * 10.0).rounded() / 10.0
        let sign = rounded > 0 ? "+" : ""
        return String(format: "%@%.1f", sign, rounded)
    }

    static func hrDisplayZone(bpm: Double?, maxHr: Double = 190) -> (code: String, name: String, color: Color) {
        guard let bpm, bpm.isFinite else {
            return ("--", "未连接", muted)
        }
        let ratio = bpm / max(120, maxHr)
        let idx: Int
        if ratio < 0.50 { idx = 0 }
        else if ratio < 0.60 { idx = 1 }
        else if ratio < 0.70 { idx = 2 }
        else if ratio < 0.80 { idx = 3 }
        else if ratio < 0.90 { idx = 4 }
        else { idx = 5 }
        return ("HR\(idx + 1)", hrZoneNames[idx], Color(csHex: hrZoneColors[idx]))
    }

    static func heroProBlockColor(zoneId: Int) -> Color {
        if zoneId == 4 { return warmGold }
        let idx = max(0, min(HudV2ColorScales.powerZones.count - 1, zoneId - 1))
        return Color(csHex: HudV2ColorScales.powerZones[idx].colorHex)
    }

    static func heroProBlockInk(zoneId: Int) -> Color {
        if zoneId == 6 || zoneId == 7 { return .white }
        return Color(csHex: 0x0E141E)
    }

    static func statusCapsuleParts(
        snapshot: HudTelemetrySnapshot,
        ctx: HudV2RenderContext
    ) -> (left: String, leftColor: Color, mid: String?, right: String, rightColor: Color) {
        let grade = liveNumber(snapshot, field: "gradePct")
        if ctx.isCourseMode {
            let targetText: String
            if ctx.isFreeRide || ctx.targetWatts == nil {
                targetText = "自由骑行"
            } else {
                let tw = ctx.targetWatts ?? 0
                targetText = "目标 \(max(0, Int((tw - 10).rounded())))–\(Int((tw + 10).rounded())) W"
            }
            let modeText = ctx.isFreeRide ? "FreeRide" : "ERG \(ctx.intensityPercent)%"
            return (
                left: targetText,
                leftColor: warmGold,
                mid: ctx.altitudeMeters.map { "\(Int($0.rounded())) m" },
                right: modeText,
                rightColor: cyan
            )
        }
        let gradeText = grade.map { "\(formatSignedGrade($0))%" } ?? "— %"
        let gradeColor = grade.map { Color(csHex: HudV2ColorScales.climbProColorHex(for: $0)) } ?? muted
        return (
            left: gradeText,
            leftColor: gradeColor,
            mid: ctx.altitudeMeters.map { "\(Int($0.rounded())) m" },
            right: ctx.isFreeRide ? "自由骑" : "SIM \(ctx.difficultyPercent)%",
            rightColor: cyan
        )
    }

    static func buildHrWavePoints(
        history: [Double],
        liveHr: Double?,
        xStart: CGFloat,
        width: CGFloat,
        yBottom: CGFloat,
        height: CGFloat,
        maxPoints: Int = 20
    ) -> [CGPoint] {
        var samples = history.filter { $0.isFinite && $0 > 0 }
        if samples.isEmpty, let liveHr, liveHr > 0 {
            samples = [liveHr - 1, liveHr, liveHr]
        } else if samples.count == 1 {
            samples.append(samples[0])
        }
        guard !samples.isEmpty else { return [] }
        let slice = Array(samples.suffix(maxPoints))
        let lo = min((slice.min() ?? 90) - 6, 85)
        let hi = max((slice.max() ?? 160) + 6, lo + 24)
        let denom = CGFloat(max(1, slice.count - 1))
        return slice.enumerated().map { idx, val in
            let x = xStart + (CGFloat(idx) / denom) * width
            let norm = min(1, max(0, (val - lo) / (hi - lo)))
            let y = yBottom - CGFloat(norm) * height
            return CGPoint(x: x, y: y)
        }
    }
}

// MARK: - 1 & 2. Dual-Ring Sport HUDs (`watchmaker-dual-ring` & `chrono-dual-ring`)

struct DualRingSportHudView: View {
    let isChrono: Bool
    let snapshot: HudTelemetrySnapshot
    let ctx: HudV2RenderContext
    var compact: Bool = false

    var body: some View {
        let power = HudCompMath.liveNumber(snapshot, field: "powerW")
        let cadence = HudCompMath.liveNumber(snapshot, field: "cadenceRpm")
        let hr = HudCompMath.liveNumber(snapshot, field: "heartRateBpm")
        let speed = HudCompMath.liveNumber(snapshot, field: "speedKmh")
        let ftp = max(100, ctx.ftpW)
        let pZone = power.map { HudV2ColorScales.powerZone(for: $0, ftpW: ftp) }
        let capsule = HudCompMath.statusCapsuleParts(snapshot: snapshot, ctx: ctx)
        let dialSize: CGFloat = compact ? 200 : 260

        VStack(alignment: .trailing, spacing: compact ? 6 : 8) {
            if !compact {
                HStack(spacing: 5) {
                    Text(capsule.left)
                        .foregroundStyle(capsule.leftColor)
                    if let mid = capsule.mid {
                        Text("·").foregroundStyle(HudCompMath.muted)
                        Text(mid).foregroundStyle(HudCompMath.ink)
                    }
                    Text("·").foregroundStyle(HudCompMath.muted)
                    Text(capsule.right)
                        .foregroundStyle(capsule.rightColor)
                }
                .csFont(.metric(10.5, weight: .bold))
                .monospacedDigit()
                .padding(.horizontal, 10)
                .padding(.vertical, 4)
                .background(Color(csHex: 0x0B1018).opacity(0.84))
                .clipShape(Capsule())
                .overlay(Capsule().stroke(Color.white.opacity(0.14), lineWidth: 1))
                .lineLimit(1)
            }

            ZStack {
                Canvas { gc, size in
                    let cx = size.width / 2
                    let cy = size.height / 2
                    // P1-1 + P2-1: Keep >=14pt safe margin around 375/390/450/468 labels AND
                    // sufficient radial gap between major ticks and label text so ticks never pierce digits.
                    let scale = min(size.width, size.height) / 290.0
                    let rOuter: CGFloat = 96 * scale
                    let rInner: CGFloat = 76 * scale
                    let startDeg: Double = 135
                    let sweepDeg: Double = 270
                    let maxPower = ftp * 1.8

                    // Frameless radial dark scrim (zero blur)
                    let bgGradient = Gradient(stops: [
                        .init(color: Color(csHex: 0x080C12).opacity(0.76), location: 0.0),
                        .init(color: Color(csHex: 0x080C12).opacity(0.62), location: 0.62),
                        .init(color: Color(csHex: 0x080C12).opacity(0.18), location: 0.84),
                        .init(color: Color(csHex: 0x080C12).opacity(0.0), location: 1.0)
                    ])
                    let bgRect = CGRect(x: cx - 118 * scale, y: cy - 118 * scale, width: 236 * scale, height: 236 * scale)
                    gc.fill(
                        Path(ellipseIn: bgRect),
                        with: .radialGradient(bgGradient, center: CGPoint(x: cx, y: cy), startRadius: 0, endRadius: 118 * scale)
                    )

                    // Outer track
                    var trackPath = Path()
                    trackPath.addArc(
                        center: CGPoint(x: cx, y: cy),
                        radius: rOuter,
                        startAngle: .degrees(startDeg),
                        endAngle: .degrees(startDeg + sweepDeg),
                        clockwise: false
                    )
                    gc.stroke(trackPath, with: .color(Color.white.opacity(0.14)), style: StrokeStyle(lineWidth: (isChrono ? 9 : 8) * scale, lineCap: .round))

                    // Z1-Z7 colored arc segments
                    for idx in 0..<HudV2ColorScales.powerZones.count {
                        let zInfo = HudV2ColorScales.powerZones[idx]
                        let a0 = startDeg + (HudCompMath.zoneRatios[idx] / 1.8) * sweepDeg
                        let a1 = startDeg + (HudCompMath.zoneRatios[idx + 1] / 1.8) * sweepDeg
                        let activeIdx = (pZone?.id ?? 0) - 1
                        let op: Double = pZone == nil ? 0.20 : (idx < activeIdx ? 0.86 : (idx == activeIdx ? 1.0 : 0.26))
                        var zPath = Path()
                        zPath.addArc(center: CGPoint(x: cx, y: cy), radius: rOuter, startAngle: .degrees(a0), endAngle: .degrees(a1), clockwise: false)
                        gc.stroke(zPath, with: .color(Color(csHex: zInfo.colorHex).opacity(op)), style: StrokeStyle(lineWidth: (isChrono ? 9 : 8) * scale, lineCap: .butt))
                    }

                    // Course ERG target bracket arc
                    if ctx.isCourseMode, !ctx.isFreeRide, let tw = ctx.targetWatts, tw > 0 {
                        let loDeg = startDeg + min(1, max(0, (tw - 10) / maxPower)) * sweepDeg
                        let hiDeg = startDeg + min(1, max(0, (tw + 10) / maxPower)) * sweepDeg
                        var targetArc = Path()
                        targetArc.addArc(center: CGPoint(x: cx, y: cy), radius: rOuter, startAngle: .degrees(loDeg), endAngle: .degrees(hiDeg), clockwise: false)
                        gc.stroke(targetArc, with: .color(HudCompMath.warmGold), style: StrokeStyle(lineWidth: 11 * scale, lineCap: .round))
                    }

                    // Scale label angles computed upfront so adjacent major ticks shorten cleanly (P2-1).
                    let labelRatios: [Double] = isChrono ? [0, 0.3, 0.6, 0.9, 1.2, 1.5, 1.8] : [0.55, 0.75, 0.9, 1.05, 1.2, 1.5]
                    let labelAngles: [Double] = labelRatios.map { startDeg + ($0 / 1.8) * sweepDeg }

                    // Outer ticks (Chrono 36 radial colored ticks vs Watchmaker fine ticks)
                    if isChrono {
                        for t in 0...36 {
                            let ratio = Double(t) / 36.0
                            let deg = startDeg + ratio * sweepDeg
                            let wattAtTick = ratio * maxPower
                            let tz = HudV2ColorScales.powerZone(for: wattAtTick, ftpW: ftp)
                            let major = t % 6 == 0
                            let nearLabel = major && labelAngles.contains(where: { abs($0 - deg) <= 3.5 })
                            let p1 = HudCompMath.polar(cx: cx, cy: cy, r: (major ? 101 : 102) * scale, deg: deg)
                            let rOut: CGFloat = nearLabel ? 105.5 : (major ? 107.0 : 105.0)
                            let p2 = HudCompMath.polar(cx: cx, cy: cy, r: rOut * scale, deg: deg)
                            var tick = Path()
                            tick.move(to: p1)
                            tick.addLine(to: p2)
                            gc.stroke(tick, with: .color(Color(csHex: tz.colorHex).opacity(major ? 0.92 : 0.45)), lineWidth: (major ? 1.8 : 1.0) * scale)
                        }
                    } else {
                        for t in 0...27 {
                            let deg = startDeg + (Double(t) / 27.0) * sweepDeg
                            let major = t % 3 == 0
                            let nearLabel = major && labelAngles.contains(where: { abs($0 - deg) <= 3.5 })
                            let p1 = HudCompMath.polar(cx: cx, cy: cy, r: 102 * scale, deg: deg)
                            let rOut: CGFloat = nearLabel ? 105.5 : (major ? 107.5 : 105.5)
                            let p2 = HudCompMath.polar(cx: cx, cy: cy, r: rOut * scale, deg: deg)
                            var tick = Path()
                            tick.move(to: p1)
                            tick.addLine(to: p2)
                            gc.stroke(tick, with: .color(Color.white.opacity(major ? 0.55 : 0.22)), lineWidth: (major ? 1.5 : 1.0) * scale)
                        }
                    }

                    // Scale labels (r = 120*scale leaves >=14.5*scale radial air gap from shortened ticks & >=13pt edge margin)
                    for r in labelRatios {
                        let deg = startDeg + (r / 1.8) * sweepDeg
                        let pt = HudCompMath.polar(cx: cx, cy: cy, r: 120 * scale, deg: deg)
                        let wVal = Int((r * ftp).rounded())
                        let text = Text("\(wVal)")
                            .font(.system(size: max(8, 9.2 * scale), weight: .semibold).monospacedDigit())
                            .foregroundStyle(Color(csHex: 0xCBD5E1))
                        gc.draw(text, at: pt, anchor: .center)
                    }

                    // Power pointer / needle
                    if let power {
                        let deg = startDeg + min(1, max(0, power / maxPower)) * sweepDeg
                        if isChrono {
                            let p1 = HudCompMath.polar(cx: cx, cy: cy, r: 84 * scale, deg: deg)
                            let p2 = HudCompMath.polar(cx: cx, cy: cy, r: 106 * scale, deg: deg)
                            var needle = Path()
                            needle.move(to: p1)
                            needle.addLine(to: p2)
                            gc.stroke(needle, with: .color(.white), style: StrokeStyle(lineWidth: 3.0 * scale, lineCap: .round))
                        } else {
                            let tip = HudCompMath.polar(cx: cx, cy: cy, r: 90 * scale, deg: deg)
                            let b1 = HudCompMath.polar(cx: cx, cy: cy, r: 104 * scale, deg: deg - 3.2)
                            let b2 = HudCompMath.polar(cx: cx, cy: cy, r: 104 * scale, deg: deg + 3.2)
                            var tri = Path()
                            tri.move(to: tip)
                            tri.addLine(to: b1)
                            tri.addLine(to: b2)
                            tri.closeSubpath()
                            gc.fill(tri, with: .color(HudCompMath.warmGold))
                        }
                    }

                    // Inner cadence arc (165..375 deg, 0..130 rpm)
                    let cadStart: Double = 165
                    let cadSweep: Double = 210
                    var cadTrack = Path()
                    cadTrack.addArc(center: CGPoint(x: cx, y: cy), radius: rInner, startAngle: .degrees(cadStart), endAngle: .degrees(cadStart + cadSweep), clockwise: false)
                    gc.stroke(cadTrack, with: .color(Color.white.opacity(0.12)), style: StrokeStyle(lineWidth: 4.5 * scale, lineCap: .round))

                    if let cadence {
                        let cadFrac = min(1, max(0, cadence / 130.0))
                        let cadEnd = cadStart + cadFrac * cadSweep
                        var cadArc = Path()
                        cadArc.addArc(center: CGPoint(x: cx, y: cy), radius: rInner, startAngle: .degrees(cadStart), endAngle: .degrees(cadEnd), clockwise: false)
                        gc.stroke(cadArc, with: .color(HudCompMath.cyan), style: StrokeStyle(lineWidth: 4.5 * scale, lineCap: .round))
                        let dot = HudCompMath.polar(cx: cx, cy: cy, r: rInner, deg: cadEnd)
                        gc.fill(Path(ellipseIn: CGRect(x: dot.x - 4 * scale, y: dot.y - 4 * scale, width: 8 * scale, height: 8 * scale)), with: .color(HudCompMath.cyan))
                    }
                }
                .frame(width: dialSize, height: dialSize)

                // Crisp SwiftUI centered telemetry stack
                VStack(spacing: compact ? 1 : 2) {
                    HStack(spacing: 3) {
                        Image(systemName: "heart.fill")
                            .font(.system(size: compact ? 8 : 10))
                            .foregroundStyle(HudCompMath.hrDisplayZone(bpm: hr, maxHr: ctx.maxHrBpm).color)
                        Text(hr.map { "\(Int($0.rounded()))" } ?? HudV2ColorScales.missingPlaceholder)
                            .csFont(.metric(compact ? 11 : 13, weight: .bold))
                            .foregroundStyle(HudCompMath.warmGold)
                        if !isChrono {
                            Text("BPM")
                                .csFont(.ui(compact ? 8 : 9, weight: .bold))
                                .foregroundStyle(HudCompMath.muted)
                        }
                    }

                    Text(power.map { "\(Int($0.rounded()))" } ?? HudV2ColorScales.missingPlaceholder)
                        .csFont(.metric(compact ? 31 : 43, weight: .heavy))
                        .monospacedDigit()
                        .foregroundStyle(power == nil ? HudCompMath.muted : HudCompMath.warmGold)
                        .lineLimit(1)

                    Text("WATTS")
                        .csFont(.ui(compact ? 8 : 9.5, weight: .bold))
                        .tracking(1.4)
                        .foregroundStyle(HudCompMath.muted)

                    HStack(spacing: 4) {
                        Text(speed.map { String(format: "%.1f", $0) } ?? HudV2ColorScales.missingPlaceholder)
                            .foregroundStyle(HudCompMath.ink)
                        Text("km/h")
                            .foregroundStyle(HudCompMath.muted)
                        Text("·")
                            .foregroundStyle(HudCompMath.muted)
                        Text(cadence.map { "\(Int($0.rounded()))" } ?? HudV2ColorScales.missingPlaceholder)
                            .foregroundStyle(HudCompMath.cyan)
                        Text("RPM")
                            .foregroundStyle(HudCompMath.muted)
                    }
                    .csFont(.metric(compact ? 9 : 10.5, weight: .bold))
                    .monospacedDigit()
                    .lineLimit(1)

                    if isChrono {
                        Text(pZone?.code ?? HudV2ColorScales.missingPlaceholder)
                            .csFont(.metric(compact ? 9.5 : 11, weight: .heavy))
                            .foregroundStyle(pZone.map { Color(csHex: $0.colorHex) } ?? HudCompMath.muted)
                            .padding(.top, 2)
                    }
                }
                .offset(y: compact ? 2 : 4)
            }
        }
        .allowsHitTesting(false)
    }
}

// MARK: - 3 & 4. Kinetic Digits HUDs (`digits-stealth` & `digits-problock`)

struct KineticDigitsHudView: View {
    let isProblock: Bool
    let snapshot: HudTelemetrySnapshot
    let ctx: HudV2RenderContext
    var compact: Bool = false

    var body: some View {
        let power = HudCompMath.liveNumber(snapshot, field: "powerW")
        let cadence = HudCompMath.liveNumber(snapshot, field: "cadenceRpm")
        let hr = HudCompMath.liveNumber(snapshot, field: "heartRateBpm")
        let speed = HudCompMath.liveNumber(snapshot, field: "speedKmh")
        let grade = HudCompMath.liveNumber(snapshot, field: "gradePct")
        let ftp = max(100, ctx.ftpW)
        let pZone = power.map { HudV2ColorScales.powerZone(for: $0, ftpW: ftp) }
        let hrZone = HudCompMath.hrDisplayZone(bpm: hr, maxHr: ctx.maxHrBpm)
        let wkgText = power.map { String(format: "%.2f W/kg", $0 / max(30, ctx.weightKg)) } ?? "— W/kg"
        let ftpPctText = power.map { "\(Int((($0 / ftp) * 100).rounded()))% FTP" } ?? "—% FTP"

        if isProblock {
            problockView(power: power, cadence: cadence, hr: hr, speed: speed, grade: grade, pZone: pZone)
        } else {
            stealthView(power: power, cadence: cadence, hr: hr, speed: speed, grade: grade, pZone: pZone, hrZone: hrZone, wkgText: wkgText, ftpPctText: ftpPctText)
        }
    }

    private func problockView(
        power: Double?,
        cadence: Double?,
        hr: Double?,
        speed: Double?,
        grade: Double?,
        pZone: HudV2PowerZoneInfo?
    ) -> some View {
        let heroBg = pZone.map { HudCompMath.heroProBlockColor(zoneId: $0.id) } ?? Color(csHex: 0x1A2230)
        let heroInk = pZone.map { HudCompMath.heroProBlockInk(zoneId: $0.id) } ?? HudCompMath.muted
        let activeIdx = (pZone?.id ?? 0) - 1

        return VStack(spacing: 0) {
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 4) {
                    Image(systemName: "bolt.fill")
                        .font(.system(size: compact ? 9 : 10.5, weight: .bold))
                    Text("POWER \(pZone?.code ?? HudV2ColorScales.missingPlaceholder)")
                        .csFont(.metric(compact ? 10 : 11.5, weight: .heavy))
                        .tracking(0.8)
                    Spacer()
                }
                .foregroundStyle(heroInk.opacity(0.82))

                HStack(alignment: .lastTextBaseline, spacing: 4) {
                    Text(power.map { "\(Int($0.rounded()))" } ?? HudV2ColorScales.missingPlaceholder)
                        .font(.system(size: compact ? 44 : 58, weight: .black, design: .default).italic().monospacedDigit())
                        .foregroundStyle(heroInk)
                        .lineLimit(1)
                    Spacer()
                    Text("W")
                        .font(.system(size: compact ? 18 : 22, weight: .black).italic())
                        .foregroundStyle(heroInk.opacity(0.85))
                }
            }
            .padding(.horizontal, compact ? 10 : 14)
            .padding(.vertical, compact ? 8 : 11)
            .background(heroBg)

            // 7-Zone Strip
            HStack(spacing: 2) {
                ForEach(Array(HudV2ColorScales.powerZones.enumerated()), id: \.offset) { idx, z in
                    Rectangle()
                        .fill(Color(csHex: z.colorHex).opacity(pZone == nil ? 0.20 : (idx == activeIdx ? 1.0 : (idx < activeIdx ? 0.85 : 0.36))))
                        .frame(height: 5)
                }
            }
            .padding(.horizontal, 6)
            .padding(.vertical, 4)
            .background(Color(csHex: 0x0D131D))

            // Seamless 2x2 Secondary Metric Grid
            VStack(spacing: 1) {
                HStack(spacing: 1) {
                    problockCell(title: "踏频", value: cadence.map { "\(Int($0.rounded()))" } ?? "—", unit: "RPM", valueColor: HudCompMath.cyan)
                    problockCell(title: "心率", value: hr.map { "\(Int($0.rounded()))" } ?? "—", unit: "bpm", valueColor: .white)
                }
                HStack(spacing: 1) {
                    problockCell(title: "速度", value: speed.map { String(format: "%.1f", $0) } ?? "—", unit: "km/h", valueColor: .white)
                    problockCell(
                        title: "当前坡度",
                        value: HudCompMath.formatSignedGrade(grade),
                        unit: "%",
                        valueColor: grade.map { Color(csHex: HudV2ColorScales.climbProColorHex(for: $0)) } ?? HudCompMath.muted
                    )
                }
            }
            .background(Color.white.opacity(0.08))
        }
        .background(Color(csHex: 0x0E141E).opacity(0.92))
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(Color.white.opacity(0.14), lineWidth: 1))
        .allowsHitTesting(false)
    }

    private func problockCell(title: String, value: String, unit: String, valueColor: Color) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title)
                .csFont(.ui(compact ? 9.5 : 10.5, weight: .bold))
                .foregroundStyle(HudCompMath.muted)
            HStack(alignment: .lastTextBaseline, spacing: 3) {
                Text(value)
                    .font(.system(size: compact ? 20 : 24, weight: .heavy).italic().monospacedDigit())
                    .foregroundStyle(valueColor)
                    .lineLimit(1)
                    .minimumScaleFactor(0.75)
                Text(unit)
                    .csFont(.ui(compact ? 9 : 10, weight: .bold))
                    .foregroundStyle(HudCompMath.muted)
            }
        }
        .padding(.horizontal, compact ? 8 : 11)
        .padding(.vertical, compact ? 7 : 9)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(csHex: 0x0E141E).opacity(0.92))
    }

    private func stealthView(
        power: Double?,
        cadence: Double?,
        hr: Double?,
        speed: Double?,
        grade: Double?,
        pZone: HudV2PowerZoneInfo?,
        hrZone: (code: String, name: String, color: Color),
        wkgText: String,
        ftpPctText: String
    ) -> some View {
        let zoneColor = pZone.map { Color(csHex: $0.colorHex) } ?? HudCompMath.muted
        let activeIdx = (pZone?.id ?? 0) - 1
        // Diana P2-1: Live control-mode binding (SIM 控阻 / ERG / 自由骑)
        let footerLeft = ctx.isCourseMode ? "目标区间" : "当前赛段控阻"
        let footerRight: String = {
            if ctx.isCourseMode {
                if ctx.isFreeRide || ctx.targetWatts == nil {
                    return "自由骑"
                }
                let tw = ctx.targetWatts ?? 0
                return "\(max(0, Int((tw - 10).rounded())))–\(Int((tw + 10).rounded())) W · ERG"
            }
            let modeStr = ctx.isFreeRide ? "自由骑" : "SIM 控阻 \(ctx.difficultyPercent)%"
            if let alt = ctx.altitudeMeters {
                return "\(modeStr) · 海拔 \(Int(alt.rounded())) m"
            }
            return modeStr
        }()

        return VStack(spacing: 6) {
            // Hero Dark-Gold Power Card with 5pt Left Zone Edge
            HStack(spacing: 0) {
                Rectangle().fill(zoneColor).frame(width: 5)
                VStack(alignment: .leading, spacing: 5) {
                    HStack {
                        Text(pZone.map { "\($0.code) \($0.nameZh)" } ?? "-- 离线")
                            .csFont(.ui(compact ? 9.5 : 10.5, weight: .heavy))
                            .foregroundStyle(Color(csHex: 0x0E141E))
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(zoneColor)
                            .clipShape(RoundedRectangle(cornerRadius: 4, style: .continuous))
                        Spacer()
                        Text(wkgText)
                            .csFont(.metric(compact ? 10 : 11, weight: .bold))
                            .foregroundStyle(HudCompMath.ink.opacity(0.88))
                    }

                    HStack(alignment: .lastTextBaseline) {
                        Text(power.map { "\(Int($0.rounded()))" } ?? HudV2ColorScales.missingPlaceholder)
                            .csFont(.metric(compact ? 42 : 52, weight: .heavy))
                            .foregroundStyle(power == nil ? HudCompMath.muted : HudCompMath.warmGold)
                            .lineLimit(1)
                        Spacer()
                        VStack(alignment: .trailing, spacing: 1) {
                            Text("WATTS")
                                .csFont(.ui(compact ? 9 : 10, weight: .bold))
                                .foregroundStyle(HudCompMath.muted)
                            Text(ftpPctText)
                                .csFont(.metric(compact ? 10 : 11, weight: .bold))
                                .foregroundStyle(HudCompMath.ink)
                        }
                    }

                    HStack(spacing: 3) {
                        ForEach(Array(HudV2ColorScales.powerZones.enumerated()), id: \.offset) { idx, z in
                            RoundedRectangle(cornerRadius: 2)
                                .fill(Color(csHex: z.colorHex).opacity(pZone != nil && idx <= activeIdx ? 1.0 : 0.24))
                                .frame(height: 4)
                        }
                    }

                    HStack(spacing: 6) {
                        Text(footerLeft)
                            .csFont(.ui(compact ? 9 : 10, weight: .semibold))
                            .foregroundStyle(HudCompMath.muted)
                            .lineLimit(1)
                        Spacer(minLength: 4)
                        Text(footerRight)
                            .csFont(.metric(compact ? 9.5 : 10.5, weight: .bold))
                            .foregroundStyle(HudCompMath.warmGold)
                            .lineLimit(1)
                            .minimumScaleFactor(0.8)
                    }
                }
                .padding(.horizontal, compact ? 8 : 11)
                .padding(.vertical, compact ? 7 : 9)
            }
            .fixedSize(horizontal: false, vertical: true)
            .background(Color(csHex: 0x0E141E).opacity(0.90))
            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(Color.white.opacity(0.14), lineWidth: 1))

            // 2x2 Compact Secondary Cards
            HStack(spacing: 6) {
                stealthSubCard(
                    title: "心率 \(hrZone.code)",
                    topBadge: nil,
                    value: hr.map { "\(Int($0.rounded()))" } ?? "—",
                    unit: "BPM",
                    accentBar: hrZone.color,
                    valueColor: .white
                )
                stealthSubCard(
                    title: "踏频",
                    topBadge: ctx.cadenceTarget.map { "\(Int($0.lowerBound))–\(Int($0.upperBound))" } ?? "85–95",
                    value: cadence.map { "\(Int($0.rounded()))" } ?? "—",
                    unit: "RPM",
                    accentBar: HudCompMath.cyan,
                    valueColor: .white
                )
            }
            HStack(spacing: 6) {
                stealthSubCard(
                    title: "实时速度",
                    topBadge: "KM/H",
                    value: speed.map { String(format: "%.1f", $0) } ?? "—",
                    unit: "km/h",
                    accentBar: Color(csHex: 0x38BDF8),
                    valueColor: .white
                )
                stealthSubCard(
                    title: "坡度",
                    topBadge: ctx.altitudeMeters.map { "海拔 \(Int($0.rounded())) m" },
                    value: HudCompMath.formatSignedGrade(grade),
                    unit: "%",
                    accentBar: grade.map { Color(csHex: HudV2ColorScales.climbProColorHex(for: $0)) } ?? HudCompMath.muted,
                    valueColor: grade.map { Color(csHex: HudV2ColorScales.climbProColorHex(for: $0)) } ?? HudCompMath.muted
                )
            }
        }
        .allowsHitTesting(false)
    }

    private func stealthSubCard(
        title: String,
        topBadge: String?,
        value: String,
        unit: String,
        accentBar: Color,
        valueColor: Color
    ) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Rectangle().fill(accentBar).frame(height: 2.5)
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 4) {
                    Text(title)
                        .csFont(.ui(compact ? 9 : 10, weight: .bold))
                        .foregroundStyle(HudCompMath.muted)
                        .lineLimit(1)
                    Spacer(minLength: 2)
                    if let topBadge {
                        Text(topBadge)
                            .csFont(.metric(compact ? 8.5 : 9.5, weight: .semibold))
                            .foregroundStyle(HudCompMath.muted)
                            .lineLimit(1)
                    }
                }
                HStack(alignment: .lastTextBaseline, spacing: 3) {
                    Text(value)
                        .csFont(.metric(compact ? 20 : 24, weight: .heavy))
                        .foregroundStyle(valueColor)
                        .lineLimit(1)
                        .minimumScaleFactor(0.75)
                    Spacer(minLength: 2)
                    Text(unit)
                        .csFont(.ui(compact ? 8.5 : 9.5, weight: .bold))
                        .foregroundStyle(HudCompMath.muted)
                }
            }
            .padding(.horizontal, compact ? 7 : 9)
            .padding(.bottom, compact ? 6 : 8)
            .padding(.top, 2)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(csHex: 0x0E141E).opacity(0.88))
        .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(Color.white.opacity(0.12), lineWidth: 1))
    }
}

// MARK: - 5. Action Wing Frameless Multi-Corner HUD (`action-wing` / Neon 07-08)

struct ActionWingRightGaugeView: View {
    let snapshot: HudTelemetrySnapshot
    let ctx: HudV2RenderContext
    var compact: Bool = false

    var body: some View {
        let power = HudCompMath.liveNumber(snapshot, field: "powerW")
        let cadence = HudCompMath.liveNumber(snapshot, field: "cadenceRpm")
        let ftp = max(100, ctx.ftpW)
        let pZone = power.map { HudV2ColorScales.powerZone(for: $0, ftpW: ftp) }
        let wkg = power.map { String(format: "%.2f W/kg", $0 / max(30, ctx.weightKg)) } ?? "— W/kg"
        let gaugeW: CGFloat = compact ? 186 : 244
        let gaugeH: CGFloat = compact ? 168 : 220

        ZStack {
            Canvas { gc, size in
                let cx = size.width * 0.50
                let cy = size.height * 0.54
                let scale = min(size.width / 244.0, size.height / 220.0)
                let startDeg: Double = 148
                let sweepDeg: Double = 224
                let maxPower = ftp * 1.8

                let bgGrad = Gradient(stops: [
                    .init(color: Color(csHex: 0x080C12).opacity(0.76), location: 0.0),
                    .init(color: Color(csHex: 0x080C12).opacity(0.54), location: 0.60),
                    .init(color: Color(csHex: 0x080C12).opacity(0.0), location: 1.0)
                ])
                gc.fill(
                    Path(ellipseIn: CGRect(x: cx - 116 * scale, y: cy - 102 * scale, width: 232 * scale, height: 204 * scale)),
                    with: .radialGradient(bgGrad, center: CGPoint(x: cx, y: cy), startRadius: 0, endRadius: 112 * scale)
                )

                // 24 Wing-blade radial ticks
                let litBlades = power.map { Int(min(1, max(0, $0 / maxPower)) * 24.0) } ?? 0
                for i in 0..<24 {
                    let frac = Double(i) / 23.0
                    let deg = startDeg + frac * sweepDeg
                    let p1 = HudCompMath.polar(cx: cx, cy: cy, r: 84 * scale, deg: deg)
                    let p2 = HudCompMath.polar(cx: cx, cy: cy, r: (i % 4 == 0 ? 104 : 98) * scale, deg: deg)
                    let tz = HudV2ColorScales.powerZone(for: frac * maxPower, ftpW: ftp)
                    var blade = Path()
                    blade.move(to: p1)
                    blade.addLine(to: p2)
                    gc.stroke(blade, with: .color(i <= litBlades && power != nil ? Color(csHex: tz.colorHex) : Color.white.opacity(0.18)), lineWidth: (i % 4 == 0 ? 3.2 : 2.2) * scale)
                }

                // Inner cadence cyan arc
                var cadTrack = Path()
                cadTrack.addArc(center: CGPoint(x: cx, y: cy), radius: 72 * scale, startAngle: .degrees(165), endAngle: .degrees(355), clockwise: false)
                gc.stroke(cadTrack, with: .color(Color.white.opacity(0.12)), style: StrokeStyle(lineWidth: 4 * scale, lineCap: .round))
                if let cadence {
                    let cadEnd = 165.0 + min(1, max(0, cadence / 130.0)) * 190.0
                    var cadArc = Path()
                    cadArc.addArc(center: CGPoint(x: cx, y: cy), radius: 72 * scale, startAngle: .degrees(165), endAngle: .degrees(cadEnd), clockwise: false)
                    gc.stroke(cadArc, with: .color(HudCompMath.cyan), style: StrokeStyle(lineWidth: 4 * scale, lineCap: .round))
                }

                // Wing pointer wedge
                if let power {
                    let deg = startDeg + min(1, max(0, power / maxPower)) * sweepDeg
                    let tip = HudCompMath.polar(cx: cx, cy: cy, r: 82 * scale, deg: deg)
                    let b1 = HudCompMath.polar(cx: cx, cy: cy, r: 108 * scale, deg: deg - 3.5)
                    let b2 = HudCompMath.polar(cx: cx, cy: cy, r: 108 * scale, deg: deg + 3.5)
                    var wedge = Path()
                    wedge.move(to: tip)
                    wedge.addLine(to: b1)
                    wedge.addLine(to: b2)
                    wedge.closeSubpath()
                    gc.fill(wedge, with: .color(HudCompMath.warmGold))
                }
            }
            .frame(width: gaugeW, height: gaugeH)

            VStack(spacing: compact ? 1 : 2) {
                Text(pZone.map { "\($0.code) · \($0.nameZh)" } ?? "-- · 离线")
                    .csFont(.ui(compact ? 9.5 : 11, weight: .bold))
                    .foregroundStyle(pZone.map { Color(csHex: $0.colorHex) } ?? HudCompMath.muted)
                Text(power.map { "\(Int($0.rounded()))" } ?? HudV2ColorScales.missingPlaceholder)
                    .font(.system(size: compact ? 38 : 50, weight: .black).italic().monospacedDigit())
                    .foregroundStyle(power == nil ? HudCompMath.muted : HudCompMath.warmGold)
                    .lineLimit(1)
                Text("WATTS | \(wkg)")
                    .csFont(.metric(compact ? 9 : 10.5, weight: .bold))
                    .foregroundStyle(HudCompMath.ink.opacity(0.86))
                    .lineLimit(1)
                HStack(spacing: 3) {
                    Text(cadence.map { "\(Int($0.rounded()))" } ?? HudV2ColorScales.missingPlaceholder)
                        .csFont(.metric(compact ? 14 : 17, weight: .heavy))
                        .foregroundStyle(HudCompMath.cyan)
                    Text("RPM")
                        .csFont(.ui(compact ? 8.5 : 9.5, weight: .bold))
                        .foregroundStyle(HudCompMath.muted)
                }
            }
            .offset(y: compact ? 8 : 12)
        }
        .allowsHitTesting(false)
    }
}

struct ActionWingLeftStackView: View {
    let snapshot: HudTelemetrySnapshot
    let ctx: HudV2RenderContext
    var width: CGFloat = 248

    var body: some View {
        let grade = HudCompMath.liveNumber(snapshot, field: "gradePct")
        let hr = HudCompMath.liveNumber(snapshot, field: "heartRateBpm")
        let gVal = grade ?? 0
        let tiltDeg = -HudV2ColorScales.inclinometerAngleDeg(for: gVal)
        let gColor = grade.map { Color(csHex: HudV2ColorScales.climbProColorHex(for: $0)) } ?? HudCompMath.muted
        let hrZone = HudCompMath.hrDisplayZone(bpm: hr, maxHr: ctx.maxHrBpm)
        let incHeight = width * (114.0 / 260.0)
        let hrHeight = width * (68.0 / 260.0)

        VStack(alignment: .leading, spacing: 2) {
            // 1. Frameless Tilt Road-Bike Inclinometer
            ZStack(alignment: .leading) {
                Canvas { gc, size in
                    let sx = size.width / 260.0
                    let sy = size.height / 114.0
                    let cx: CGFloat = 54 * sx
                    let cy: CGFloat = 57 * sy
                    let scrim = Gradient(stops: [
                        .init(color: Color(csHex: 0x080C12).opacity(0.74), location: 0.0),
                        .init(color: Color(csHex: 0x080C12).opacity(0.44), location: 0.62),
                        .init(color: Color(csHex: 0x080C12).opacity(0.0), location: 1.0)
                    ])
                    gc.fill(
                        Path(ellipseIn: CGRect(x: 0, y: 0, width: size.width, height: size.height)),
                        with: .radialGradient(scrim, center: CGPoint(x: size.width * 0.45, y: size.height * 0.5), startRadius: 0, endRadius: size.width * 0.52)
                    )

                    // Grade ticks on left arc
                    for idx in 0..<11 {
                        let p = Double(-8 + idx * 2)
                        let a = 180.0 + p * 3.8
                        let p1 = HudCompMath.polar(cx: cx, cy: cy, r: 36 * sx, deg: a)
                        let p2 = HudCompMath.polar(cx: cx, cy: cy, r: (idx % 2 == 0 ? 44 : 41) * sx, deg: a)
                        var tk = Path()
                        tk.move(to: p1)
                        tk.addLine(to: p2)
                        gc.stroke(tk, with: .color(Color(csHex: HudV2ColorScales.climbProColorHex(for: p)).opacity(abs(p - gVal) < 2.2 ? 1.0 : 0.42)), lineWidth: 1.6)
                    }

                    // Tilted road-bike + slope line
                    gc.drawLayer { layer in
                        layer.translateBy(x: cx, y: cy)
                        layer.rotate(by: .degrees(tiltDeg))
                        layer.translateBy(x: -cx, y: -cy)
                        var slopeLine = Path()
                        slopeLine.move(to: CGPoint(x: 20 * sx, y: cy + 8 * sy))
                        slopeLine.addLine(to: CGPoint(x: 88 * sx, y: cy + 8 * sy))
                        layer.stroke(slopeLine, with: .color(gColor), style: StrokeStyle(lineWidth: 2.5, lineCap: .round))
                        let rWheel: CGFloat = 6.8 * sx
                        layer.stroke(Path(ellipseIn: CGRect(x: 41 * sx - rWheel, y: cy - rWheel, width: rWheel * 2, height: rWheel * 2)), with: .color(.white), lineWidth: 1.8)
                        layer.stroke(Path(ellipseIn: CGRect(x: 67 * sx - rWheel, y: cy - rWheel, width: rWheel * 2, height: rWheel * 2)), with: .color(.white), lineWidth: 1.8)
                        var frame = Path()
                        frame.move(to: CGPoint(x: 41 * sx, y: cy))
                        frame.addLine(to: CGPoint(x: 52 * sx, y: cy - 9 * sy))
                        frame.addLine(to: CGPoint(x: 65 * sx, y: cy - 9 * sy))
                        frame.addLine(to: CGPoint(x: 67 * sx, y: cy))
                        layer.stroke(frame, with: .color(HudCompMath.warmGold), style: StrokeStyle(lineWidth: 1.7, lineCap: .round, lineJoin: .round))
                    }
                }
                .frame(width: width, height: incHeight)

                VStack(alignment: .leading, spacing: 1) {
                    Text("SLOPE · 坡度倾角")
                        .csFont(.ui(9.5, weight: .bold))
                        .foregroundStyle(Color(csHex: 0xCBD5E1))
                    HStack(alignment: .lastTextBaseline, spacing: 1) {
                        Text(HudCompMath.formatSignedGrade(grade))
                            .font(.system(size: min(34, width * 0.135), weight: .black).italic().monospacedDigit())
                            .foregroundStyle(gColor)
                            .lineLimit(1)
                        Text("%")
                            .font(.system(size: 14, weight: .heavy).italic())
                            .foregroundStyle(gColor)
                    }
                    Text("海拔 \(ctx.altitudeMeters.map { "\(Int($0.rounded())) m" } ?? "—") · 爬升 \(ctx.totalAscentMeters.map { "+\(Int($0.rounded())) m" } ?? "—")")
                        .csFont(.metric(10, weight: .bold))
                        .foregroundStyle(HudCompMath.ink)
                        .lineLimit(1)
                        .minimumScaleFactor(0.8)
                }
                .padding(.leading, width * 0.42)
            }

            // 2. Frameless Live HR Waveform Sparkline
            ZStack(alignment: .trailing) {
                Canvas { gc, size in
                    let scrim = Gradient(stops: [
                        .init(color: Color(csHex: 0x080C12).opacity(0.70), location: 0.0),
                        .init(color: Color(csHex: 0x080C12).opacity(0.38), location: 0.62),
                        .init(color: Color(csHex: 0x080C12).opacity(0.0), location: 1.0)
                    ])
                    gc.fill(
                        Path(ellipseIn: CGRect(x: 0, y: 0, width: size.width, height: size.height)),
                        with: .radialGradient(scrim, center: CGPoint(x: size.width * 0.48, y: size.height * 0.5), startRadius: 0, endRadius: size.width * 0.50)
                    )
                    let pts = HudCompMath.buildHrWavePoints(
                        history: ctx.historyByField["heartRateBpm"] ?? [],
                        liveHr: hr,
                        xStart: 12,
                        width: size.width * 0.48,
                        yBottom: size.height - 12,
                        height: size.height * 0.56
                    )
                    if pts.count >= 2 {
                        var line = Path()
                        line.move(to: pts[0])
                        for p in pts.dropFirst() { line.addLine(to: p) }
                        var area = line
                        area.addLine(to: CGPoint(x: pts.last!.x, y: size.height - 10))
                        area.addLine(to: CGPoint(x: pts.first!.x, y: size.height - 10))
                        area.closeSubpath()
                        gc.fill(area, with: .color(hrZone.color.opacity(0.22)))
                        gc.stroke(line, with: .color(hrZone.color), style: StrokeStyle(lineWidth: 2.2, lineCap: .round, lineJoin: .round))
                        let last = pts.last!
                        gc.fill(Path(ellipseIn: CGRect(x: last.x - 3.5, y: last.y - 3.5, width: 7, height: 7)), with: .color(HudCompMath.warmGold))
                    }
                }
                .frame(width: width, height: hrHeight)

                VStack(alignment: .trailing, spacing: 0) {
                    HStack(spacing: 3) {
                        Image(systemName: "heart.fill")
                            .font(.system(size: 8.5))
                            .foregroundStyle(hrZone.color)
                        Text("\(hrZone.code) \(hrZone.name)")
                            .csFont(.ui(9.5, weight: .bold))
                            .foregroundStyle(HudCompMath.warmGold)
                    }
                    HStack(alignment: .lastTextBaseline, spacing: 3) {
                        Text(hr.map { "\(Int($0.rounded()))" } ?? HudV2ColorScales.missingPlaceholder)
                            .csFont(.metric(min(28, width * 0.115), weight: .heavy))
                            .foregroundStyle(.white)
                        Text("BPM")
                            .csFont(.ui(9, weight: .bold))
                            .foregroundStyle(HudCompMath.muted)
                    }
                }
                .padding(.trailing, 10)
            }
        }
        .frame(width: width, alignment: .leading)
        .allowsHitTesting(false)
    }
}

struct ActionWingVelocityBarView: View {
    let snapshot: HudTelemetrySnapshot
    var width: CGFloat = 276

    var body: some View {
        let speed = HudCompMath.liveNumber(snapshot, field: "speedKmh")
        let segCount = 16
        let lit = speed.map { Int(min(1, max(0, $0 / 55.0)) * Double(segCount)) } ?? 0

        Canvas { gc, size in
            let sx = size.width / 280.0
            let sy = size.height / 50.0
            let scrim = Gradient(stops: [
                .init(color: Color(csHex: 0x080C12).opacity(0.74), location: 0.0),
                .init(color: Color(csHex: 0x080C12).opacity(0.36), location: 0.60),
                .init(color: Color(csHex: 0x080C12).opacity(0.0), location: 1.0)
            ])
            gc.fill(
                Path(CGRect(origin: .zero, size: size)),
                with: .radialGradient(scrim, center: CGPoint(x: size.width * 0.62, y: size.height * 0.55), startRadius: 0, endRadius: size.width * 0.56)
            )

            gc.draw(
                Text("VELOCITY · 斜切速率光束").font(.system(size: 9.5 * sx, weight: .bold)).foregroundStyle(Color(csHex: 0xB4C0D2)),
                at: CGPoint(x: 10 * sx, y: 7 * sy),
                anchor: .leading
            )

            // 16 skewed segments inside x=10..170 (Diana P2-2: wide >=18pt gap before right-aligned speed at x=276)
            for i in 0..<segCount {
                let x = (10.0 + Double(i) * 10.0) * sx
                let active = speed != nil && i < lit
                let col: Color = i < 6 ? Color(csHex: 0x38BDF8) : (i < 11 ? Color(csHex: 0x22C55E) : (i < 14 ? Color(csHex: 0xEAB308) : Color(csHex: 0xF97316)))
                var poly = Path()
                poly.move(to: CGPoint(x: x + 3.6 * sx, y: 12 * sy))
                poly.addLine(to: CGPoint(x: x + 11.0 * sx, y: 12 * sy))
                poly.addLine(to: CGPoint(x: x + 7.4 * sx, y: 28 * sy))
                poly.addLine(to: CGPoint(x: x, y: 28 * sy))
                poly.closeSubpath()
                gc.fill(poly, with: .color(active ? col : Color.white.opacity(0.16)))
            }

            var baseLine = Path()
            baseLine.move(to: CGPoint(x: 10 * sx, y: 33 * sy))
            baseLine.addLine(to: CGPoint(x: 170 * sx, y: 33 * sy))
            gc.stroke(baseLine, with: .color(Color.white.opacity(0.22)), lineWidth: 1)

            for (label, tx) in [("0", 10.0), ("20", 62.0), ("40", 114.0), ("55", 156.0)] {
                gc.draw(
                    Text(label).font(.system(size: 9 * sx, weight: .semibold).monospacedDigit()).foregroundStyle(HudCompMath.muted),
                    at: CGPoint(x: tx * sx, y: 42 * sy),
                    anchor: .leading
                )
            }

            let speedStr = speed.map { String(format: "%.1f", $0) } ?? HudV2ColorScales.missingPlaceholder
            gc.draw(
                Text(speedStr).font(.system(size: 32 * sx, weight: .black).italic().monospacedDigit()).foregroundStyle(speed == nil ? HudCompMath.muted : .white),
                at: CGPoint(x: 276 * sx, y: 22 * sy),
                anchor: .trailing
            )
            gc.draw(
                Text("KM/H").font(.system(size: 9.5 * sx, weight: .bold)).foregroundStyle(Color(csHex: 0xCBD5E1)),
                at: CGPoint(x: 276 * sx, y: 42 * sy),
                anchor: .trailing
            )
        }
        .frame(width: width, height: width * (50.0 / 280.0))
        .allowsHitTesting(false)
    }
}

// MARK: - 6. Action Aero Aviation Multi-Corner HUD (`action-aero` / Astra 07-08)

struct ActionAeroRightGaugeView: View {
    let snapshot: HudTelemetrySnapshot
    let ctx: HudV2RenderContext
    var compact: Bool = false

    var body: some View {
        let power = HudCompMath.liveNumber(snapshot, field: "powerW")
        let cadence = HudCompMath.liveNumber(snapshot, field: "cadenceRpm")
        let ftp = max(100, ctx.ftpW)
        let pZone = power.map { HudV2ColorScales.powerZone(for: $0, ftpW: ftp) }
        let dialSize: CGFloat = compact ? 184 : 236

        VStack(spacing: 2) {
            ZStack {
                Canvas { gc, size in
                    let cx = size.width / 2
                    let cy = size.height / 2
                    let scale = min(size.width, size.height) / 236.0
                    let startDeg: Double = 148.5
                    let sweepDeg: Double = 243.0
                    let maxPower = ftp * 1.8

                    let halo = Gradient(stops: [
                        .init(color: Color(csHex: 0x07101B).opacity(0.80), location: 0.0),
                        .init(color: Color(csHex: 0x07101B).opacity(0.56), location: 0.58),
                        .init(color: Color(csHex: 0x07101B).opacity(0.0), location: 1.0)
                    ])
                    gc.fill(
                        Path(ellipseIn: CGRect(x: cx - 114 * scale, y: cy - 114 * scale, width: 228 * scale, height: 228 * scale)),
                        with: .radialGradient(halo, center: CGPoint(x: cx, y: cy), startRadius: 0, endRadius: 114 * scale)
                    )

                    let litIdx = power.map { Int(min(1, max(0, $0 / maxPower)) * 48.0) } ?? -1
                    for i in 0...48 {
                        let frac = Double(i) / 48.0
                        let deg = startDeg + frac * sweepDeg
                        let major = i % 8 == 0
                        let p1 = HudCompMath.polar(cx: cx, cy: cy, r: (major ? 78 : 82) * scale, deg: deg)
                        let p2 = HudCompMath.polar(cx: cx, cy: cy, r: (major ? 102 : 95) * scale, deg: deg)
                        let tz = HudV2ColorScales.powerZone(for: frac * maxPower, ftpW: ftp)
                        var seg = Path()
                        seg.move(to: p1)
                        seg.addLine(to: p2)
                        let active = i <= litIdx && power != nil
                        gc.stroke(seg, with: .color(active ? Color(csHex: tz.colorHex) : Color.white.opacity(major ? 0.34 : 0.16)), lineWidth: (major ? 2.4 : 1.5) * scale)
                    }

                    for r in [0.0, 0.3, 0.6, 0.9, 1.2, 1.5, 1.8] {
                        let deg = startDeg + (r / 1.8) * sweepDeg
                        let pt = HudCompMath.polar(cx: cx, cy: cy, r: 110 * scale, deg: deg)
                        gc.draw(
                            Text("\(Int((r * ftp).rounded()))").font(.system(size: max(8, 9 * scale), weight: .semibold).monospacedDigit()).foregroundStyle(Color(csHex: 0xCBD5E1)),
                            at: pt,
                            anchor: .center
                        )
                    }
                }
                .frame(width: dialSize, height: dialSize)

                VStack(spacing: 1) {
                    Text(pZone?.code ?? "--")
                        .csFont(.metric(compact ? 10 : 11.5, weight: .heavy))
                        .foregroundStyle(pZone.map { Color(csHex: $0.colorHex) } ?? HudCompMath.muted)
                    Text(power.map { "\(Int($0.rounded()))" } ?? HudV2ColorScales.missingPlaceholder)
                        .font(.system(size: compact ? 38 : 48, weight: .black).italic().monospacedDigit())
                        .foregroundStyle(power == nil ? HudCompMath.muted : .white)
                        .lineLimit(1)
                    Text("WATTS")
                        .csFont(.ui(compact ? 8.5 : 10, weight: .bold))
                        .tracking(1.4)
                        .foregroundStyle(HudCompMath.muted)
                }
            }

            // Hanging diagonal cadence bar + RPM
            VStack(spacing: 3) {
                Canvas { gc, size in
                    let bars = 24
                    let lit = cadence.map { Int(min(1, max(0, $0 / 130.0)) * Double(bars)) } ?? 0
                    let step = size.width / CGFloat(bars)
                    for i in 0..<bars {
                        let x = CGFloat(i) * step + 1
                        let h: CGFloat = i % 4 == 0 ? size.height : size.height * 0.64
                        let rect = CGRect(x: x, y: size.height - h, width: max(2, step * 0.55), height: h)
                        gc.fill(Path(roundedRect: rect, cornerRadius: 1), with: .color(i < lit && cadence != nil ? HudCompMath.cyan : Color.white.opacity(0.18)))
                    }
                }
                .frame(width: compact ? 140 : 176, height: 12)

                HStack(alignment: .lastTextBaseline, spacing: 4) {
                    Text(cadence.map { "\(Int($0.rounded()))" } ?? HudV2ColorScales.missingPlaceholder)
                        .font(.system(size: compact ? 18 : 22, weight: .black).italic().monospacedDigit())
                        .foregroundStyle(HudCompMath.cyan)
                    Text("RPM")
                        .csFont(.ui(compact ? 9 : 10.5, weight: .bold))
                        .foregroundStyle(HudCompMath.muted)
                }
            }
        }
        .allowsHitTesting(false)
    }
}

struct ActionAeroLeftWingView: View {
    let snapshot: HudTelemetrySnapshot
    let ctx: HudV2RenderContext
    var width: CGFloat = 228

    var body: some View {
        let speed = HudCompMath.liveNumber(snapshot, field: "speedKmh")
        let hr = HudCompMath.liveNumber(snapshot, field: "heartRateBpm")
        let grade = HudCompMath.liveNumber(snapshot, field: "gradePct")
        let hrZone = HudCompMath.hrDisplayZone(bpm: hr, maxHr: ctx.maxHrBpm)
        let gVal = grade ?? 0
        let pitchDeg = HudV2ColorScales.inclinometerAngleDeg(for: gVal)
        let gColor = grade.map { Color(csHex: HudV2ColorScales.climbProColorHex(for: $0)) } ?? HudCompMath.muted

        VStack(alignment: .leading, spacing: 10) {
            // 1. SPEED + 24 fine skewed pulse bars
            VStack(alignment: .leading, spacing: 3) {
                Text("SPEED")
                    .csFont(.ui(9.5, weight: .bold))
                    .tracking(2.2)
                    .foregroundStyle(HudCompMath.ink)
                HStack(alignment: .lastTextBaseline, spacing: 4) {
                    Text(speed.map { String(format: "%.1f", $0) } ?? HudV2ColorScales.missingPlaceholder)
                        .font(.system(size: 32, weight: .black).italic().monospacedDigit())
                        .foregroundStyle(speed == nil ? HudCompMath.muted : .white)
                    Text("km/h")
                        .csFont(.ui(11, weight: .bold))
                        .foregroundStyle(HudCompMath.muted)
                }
                Canvas { gc, size in
                    let bars = 24
                    let lit = speed.map { Int(min(1, max(0, $0 / 50.0)) * Double(bars)) } ?? 0
                    let pitch = size.width / CGFloat(bars)
                    for i in 0..<bars {
                        let x = CGFloat(i) * pitch
                        var poly = Path()
                        poly.move(to: CGPoint(x: x + 2.5, y: 0))
                        poly.addLine(to: CGPoint(x: x + pitch * 0.68 + 2.5, y: 0))
                        poly.addLine(to: CGPoint(x: x + pitch * 0.68, y: size.height))
                        poly.addLine(to: CGPoint(x: x, y: size.height))
                        poly.closeSubpath()
                        let col = i < 10 ? HudCompMath.cyan : (i < 18 ? Color(csHex: 0x38BDF8) : .white)
                        gc.fill(poly, with: .color(i < lit && speed != nil ? col : Color.white.opacity(0.16)))
                    }
                }
                .frame(width: min(172, width - 20), height: 11)
            }

            // 2. Live HR + Sparkline
            HStack(alignment: .center, spacing: 8) {
                VStack(alignment: .leading, spacing: 0) {
                    HStack(spacing: 4) {
                        Image(systemName: "heart.fill")
                            .font(.system(size: 11))
                            .foregroundStyle(hrZone.color)
                        Text(hr.map { "\(Int($0.rounded()))" } ?? HudV2ColorScales.missingPlaceholder)
                            .csFont(.metric(24, weight: .heavy))
                            .foregroundStyle(.white)
                    }
                    Text("BPM")
                        .csFont(.ui(9, weight: .bold))
                        .foregroundStyle(HudCompMath.muted)
                }
                Canvas { gc, size in
                    let pts = HudCompMath.buildHrWavePoints(
                        history: ctx.historyByField["heartRateBpm"] ?? [],
                        liveHr: hr,
                        xStart: 2,
                        width: size.width - 4,
                        yBottom: size.height - 4,
                        height: size.height - 8
                    )
                    if pts.count >= 2 {
                        var path = Path()
                        path.move(to: pts[0])
                        for p in pts.dropFirst() { path.addLine(to: p) }
                        gc.stroke(path, with: .color(Color(csHex: 0xFF8C82)), style: StrokeStyle(lineWidth: 2, lineCap: .round, lineJoin: .round))
                    }
                }
                .frame(width: max(76, width - 110), height: 32)
            }

            // 3. Aviation Artificial Horizon Inclinometer (+X.X% and X.X° cleanly separated)
            HStack(alignment: .center, spacing: 10) {
                Canvas { gc, size in
                    let cx = size.width / 2
                    let cy = size.height / 2
                    let r = min(cx, cy) - 3
                    for i in 0..<18 {
                        let deg = Double(i) * 20.0
                        let p1 = HudCompMath.polar(cx: cx, cy: cy, r: r - 5, deg: deg)
                        let p2 = HudCompMath.polar(cx: cx, cy: cy, r: r, deg: deg)
                        var tk = Path()
                        tk.move(to: p1)
                        tk.addLine(to: p2)
                        gc.stroke(tk, with: .color(Color.white.opacity(i % 3 == 0 ? 0.55 : 0.24)), lineWidth: 1.2)
                    }
                    gc.drawLayer { layer in
                        layer.translateBy(x: cx, y: cy)
                        layer.rotate(by: .degrees(-pitchDeg))
                        layer.translateBy(x: -cx, y: -cy)
                        var horizon = Path()
                        horizon.move(to: CGPoint(x: 6, y: cy))
                        horizon.addLine(to: CGPoint(x: size.width - 6, y: cy))
                        layer.stroke(horizon, with: .color(HudCompMath.warmGold), style: StrokeStyle(lineWidth: 2.2, lineCap: .round))
                        layer.fill(Path(ellipseIn: CGRect(x: cx - 3.5, y: cy - 3.5, width: 7, height: 7)), with: .color(gColor))
                    }
                }
                .frame(width: 66, height: 66)

                VStack(alignment: .leading, spacing: 2) {
                    Text("当前坡度")
                        .csFont(.ui(9.5, weight: .bold))
                        .foregroundStyle(HudCompMath.muted)
                    HStack(alignment: .lastTextBaseline, spacing: 1) {
                        Text(HudCompMath.formatSignedGrade(grade))
                            .font(.system(size: 24, weight: .black).italic().monospacedDigit())
                            .foregroundStyle(gColor)
                            .lineLimit(1)
                        Text("%")
                            .csFont(.ui(11, weight: .bold))
                            .foregroundStyle(HudCompMath.ink)
                    }
                    Text(grade == nil ? HudV2ColorScales.missingPlaceholder : String(format: "%.1f°", pitchDeg))
                        .csFont(.metric(11, weight: .bold))
                        .foregroundStyle(.white)
                }
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .frame(width: width, alignment: .leading)
        .background(
            // P2-1: Pure feathered elliptical scrim whose alpha reaches 0.0 inside the bounds
            // so `action-aero` left wing stays genuinely frameless with zero rectangular box edges.
            GeometryReader { _ in
                Canvas { gc, sz in
                    let w = max(1, sz.width)
                    let h = max(1, sz.height)
                    let grad = Gradient(stops: [
                        .init(color: Color(csHex: 0x07101B).opacity(0.68), location: 0.0),
                        .init(color: Color(csHex: 0x07101B).opacity(0.42), location: 0.46),
                        .init(color: Color(csHex: 0x07101B).opacity(0.14), location: 0.74),
                        .init(color: Color(csHex: 0x07101B).opacity(0.0), location: 0.98)
                    ])
                    gc.scaleBy(x: 1.0, y: h / w)
                    let r = w * 0.5
                    gc.fill(
                        Path(ellipseIn: CGRect(x: 0, y: 0, width: w, height: w)),
                        with: .radialGradient(grad, center: CGPoint(x: r, y: r), startRadius: 0, endRadius: r)
                    )
                }
            }
            .padding(-18)
        )
        .allowsHitTesting(false)
    }
}
