#if canImport(SwiftUI)
import SwiftUI

private extension Color {
    init(hudV2Hex hex: UInt32, opacity: Double = 1.0) {
        let r = Double((hex >> 16) & 0xFF) / 255.0
        let g = Double((hex >> 8) & 0xFF) / 255.0
        let b = Double(hex & 0xFF) / 255.0
        self.init(.sRGB, red: r, green: g, blue: b, opacity: opacity)
    }
}

/// Spec v0.2 `display-number` zero-blur SwiftUI kinetic numeral primitive.
public struct HudV2DisplayNumberView: View {
    public let widget: HudWidgetSpec
    public let snapshot: HudTelemetrySnapshot
    public let context: HudV2RenderContext

    public init(widget: HudWidgetSpec, snapshot: HudTelemetrySnapshot, context: HudV2RenderContext = HudV2RenderContext()) {
        self.widget = widget
        self.snapshot = snapshot
        self.context = context
    }

    public var body: some View {
        let field = widget.bind ?? "powerW"
        let state = snapshot.state(forField: field)
        let active = state.numericValue != nil
        let formatted = snapshot.formattedDisplayValue(forField: field, emptyFallback: HudV2ColorScales.missingPlaceholder)
        let fontSize: CGFloat = widget.size == "L" ? 32 : (widget.size == "S" ? 16 : 20)
        let isRace = widget.face == "race" || widget.fontRole == "condensed-italic"
        let accentHex: UInt32 = {
            guard case .value(let val) = state else { return HudV2ColorScales.disconnectedInkHex }
            if field == "powerW" { return HudV2ColorScales.powerZone(for: val, ftpW: context.ftpW).colorHex }
            if field == "heartRateBpm" { return HudV2ColorScales.hrZone(for: val, maxHrBpm: context.maxHrBpm).colorHex }
            if field == "gradePct" { return HudV2ColorScales.climbProColorHex(for: val) }
            return HudV2ColorScales.warmGoldHex
        }()
        let zoneCode: String? = {
            guard case .value(let val) = state, field == "powerW" else { return nil }
            return HudV2ColorScales.powerZone(for: val, ftpW: context.ftpW).code
        }()
        let unitShort: String = {
            switch field {
            case "powerW": return "W"
            case "heartRateBpm": return "bpm"
            case "cadenceRpm": return "rpm"
            case "speedKmh": return "km/h"
            case "gradePct": return "%"
            default: return ""
            }
        }()

        let fieldTitleZh: String = {
            switch field {
            case "powerW": return "功率"
            case "heartRateBpm": return "心率"
            case "cadenceRpm": return "踏频"
            case "speedKmh": return "速度"
            case "gradePct": return "坡度"
            case "elapsedSec": return "用时"
            case "progress01": return "进度"
            default: return HudTelemetrySnapshot.unitLabel(forField: field)
            }
        }()

        VStack(alignment: .leading, spacing: 2) {
            if widget.zoneEdge == "top" {
                Rectangle()
                    .fill(Color(hudV2Hex: accentHex))
                    .frame(height: 3)
            }
            HStack(spacing: 4) {
                Text(fieldTitleZh)
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(Color(hudV2Hex: 0xCBD5E1))
                    .lineLimit(1)
                Spacer(minLength: 2)
                if state == .disconnected || state == .stale {
                    Text(state == .disconnected ? "断连" : "过期")
                        .font(.system(size: 9, weight: .bold))
                        .foregroundStyle(Color(hudV2Hex: 0xF87171))
                } else if let zoneCode {
                    Text(zoneCode)
                        .font(.system(size: 9, weight: .bold).monospacedDigit())
                        .foregroundStyle(Color(hudV2Hex: 0x0A0E14))
                        .padding(.horizontal, 5)
                        .padding(.vertical, 1)
                        .background(Color(hudV2Hex: accentHex))
                        .clipShape(RoundedRectangle(cornerRadius: 4, style: .continuous))
                }
            }
            HStack(alignment: .firstTextBaseline, spacing: 3) {
                Text(formatted)
                    .font(.system(size: fontSize, weight: .bold).monospacedDigit())
                    .italic(isRace)
                    .foregroundStyle(
                        active
                            ? Color(hudV2Hex: field == "powerW" ? HudV2ColorScales.warmGoldHex : 0xF8FAFC)
                            : Color(hudV2Hex: HudV2ColorScales.disconnectedInkHex)
                    )
                    .lineLimit(1)
                    .minimumScaleFactor(0.72)
                if !unitShort.isEmpty && !formatted.hasSuffix(unitShort) {
                    Text(unitShort)
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(Color(hudV2Hex: 0x94A3B8))
                        .lineLimit(1)
                        .fixedSize(horizontal: true, vertical: false)
                }
            }
        }
        .padding(.leading, widget.zoneEdge == "left" ? 12 : 8)
        .padding(.trailing, 8)
        .padding(.vertical, 6)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(hudV2Hex: 0x0D121A, opacity: 0.78))
        .overlay(alignment: .leading) {
            if widget.zoneEdge == "left" {
                Rectangle()
                    .fill(Color(hudV2Hex: accentHex))
                    .frame(width: 4)
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
        .allowsHitTesting(false)
    }
}

/// Spec v0.2 `arc-gauge` zero-blur SwiftUI Canvas open wing/radial tick arc primitive.
public struct HudV2ArcGaugeView: View {
    public let widget: HudWidgetSpec
    public let snapshot: HudTelemetrySnapshot
    public let context: HudV2RenderContext

    public init(widget: HudWidgetSpec, snapshot: HudTelemetrySnapshot, context: HudV2RenderContext = HudV2RenderContext()) {
        self.widget = widget
        self.snapshot = snapshot
        self.context = context
    }

    public var body: some View {
        let field = widget.bind ?? "powerW"
        let state = snapshot.state(forField: field)
        let active = state.numericValue != nil
        let sweepDeg = Double(widget.sweepDeg ?? 224)
        let startDeg = widget.startAngleDeg ?? (360.0 - sweepDeg / 2.0)
        let tickCount = min(max(widget.tickCount ?? 28, 0), 91)
        let scaleMax: Double = field == "powerW" ? max(1, context.ftpW * 1.8) : (field == "cadenceRpm" ? 130 : 65)
        let ratio = active ? min(max((state.numericValue ?? 0) / scaleMax, 0), 1) : 0
        let activeHex: UInt32 = {
            guard case .value(let v) = state else { return HudV2ColorScales.disconnectedInkHex }
            if field == "powerW" { return HudV2ColorScales.powerZone(for: v, ftpW: context.ftpW).colorHex }
            return HudV2ColorScales.warmGoldHex
        }()

        ZStack {
            Canvas { ctx, size in
                let center = CGPoint(x: size.width / 2, y: size.height * 0.54)
                let radius = min(size.width, size.height) * 0.40

                // Zero-blur dark translucent scrim circle
                let scrimRect = CGRect(x: center.x - radius * 0.84, y: center.y - radius * 0.84, width: radius * 1.68, height: radius * 1.68)
                ctx.fill(Path(ellipseIn: scrimRect), with: .color(Color(hudV2Hex: 0x0A0E14, opacity: 0.72)))

                // Base arc track
                var track = Path()
                track.addArc(
                    center: center,
                    radius: radius,
                    startAngle: .degrees(startDeg - 90),
                    endAngle: .degrees(startDeg + sweepDeg - 90),
                    clockwise: false
                )
                ctx.stroke(track, with: .color(Color(hudV2Hex: 0x94A3B8, opacity: 0.34)), style: StrokeStyle(lineWidth: 6, lineCap: .round))

                // Active arc & needle (extinguished when disconnected/stale)
                if active && ratio > 0 {
                    var activeArc = Path()
                    activeArc.addArc(
                        center: center,
                        radius: radius,
                        startAngle: .degrees(startDeg - 90),
                        endAngle: .degrees(startDeg + sweepDeg * ratio - 90),
                        clockwise: false
                    )
                    ctx.stroke(activeArc, with: .color(Color(hudV2Hex: activeHex)), style: StrokeStyle(lineWidth: 6, lineCap: .round))
                }

                if tickCount > 1 {
                    for idx in 0..<tickCount {
                        let frac = Double(idx) / Double(tickCount - 1)
                        let rad = (startDeg + sweepDeg * frac - 90.0) * .pi / 180.0
                        let major = idx % 5 == 0
                        let innerR = radius - (major ? 10 : 6)
                        let p1 = CGPoint(x: center.x + CGFloat(cos(rad)) * innerR, y: center.y + CGFloat(sin(rad)) * innerR)
                        let p2 = CGPoint(x: center.x + CGFloat(cos(rad)) * (radius - 1), y: center.y + CGFloat(sin(rad)) * (radius - 1))
                        var tick = Path()
                        tick.move(to: p1)
                        tick.addLine(to: p2)
                        let lit = active && frac <= ratio
                        ctx.stroke(tick, with: .color(lit ? Color(hudV2Hex: activeHex) : Color.white.opacity(0.24)), lineWidth: major ? 1.8 : 1.1)
                    }
                }
            }
            VStack(spacing: 1) {
                Text(snapshot.formattedDisplayValue(forField: field, emptyFallback: HudV2ColorScales.missingPlaceholder))
                    .font(.system(size: 22, weight: .bold).monospacedDigit())
                    .foregroundStyle(active ? Color(hudV2Hex: field == "powerW" ? HudV2ColorScales.warmGoldHex : 0xF8FAFC) : Color(hudV2Hex: HudV2ColorScales.disconnectedInkHex))
                    .lineLimit(1)
                    .minimumScaleFactor(0.75)
                Text(HudTelemetrySnapshot.unitLabel(forField: field))
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(Color(hudV2Hex: 0x94A3B8))
            }
        }
        .frame(height: 98)
        .frame(maxWidth: .infinity)
        .allowsHitTesting(false)
    }
}

/// Spec v0.2 `diagonal-bar` zero-blur SwiftUI Canvas skewed speed/power beam.
public struct HudV2DiagonalBarView: View {
    public let widget: HudWidgetSpec
    public let snapshot: HudTelemetrySnapshot

    public init(widget: HudWidgetSpec, snapshot: HudTelemetrySnapshot) {
        self.widget = widget
        self.snapshot = snapshot
    }

    public var body: some View {
        let field = widget.bind ?? "speedKmh"
        let state = snapshot.state(forField: field)
        let active = state.numericValue != nil
        let segments = min(max(widget.segments ?? 16, 8), 32)
        let skewDeg = min(max(widget.skewDeg ?? -18, -24), 0)
        let scaleMax = (widget.scaleMax ?? 0) > 0 ? widget.scaleMax! : (field == "speedKmh" ? 55 : 400)
        let litCount = HudV2ColorScales.litDiagonalSegments(state: state, scaleMax: scaleMax, segments: segments)

        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(HudTelemetrySnapshot.unitLabel(forField: field))
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(Color(hudV2Hex: 0xCBD5E1))
                Spacer()
                Text(snapshot.formattedDisplayValue(forField: field, emptyFallback: HudV2ColorScales.missingPlaceholder))
                    .font(.system(size: 18, weight: .heavy).monospacedDigit())
                    .foregroundStyle(active ? Color.white : Color(hudV2Hex: HudV2ColorScales.disconnectedInkHex))
            }
            Canvas { ctx, size in
                let gap: CGFloat = 3
                let segW = max(2, (size.width - gap * CGFloat(segments - 1) - 10) / CGFloat(segments))
                let skewDx = CGFloat(tan(-skewDeg * .pi / 180.0)) * size.height
                for idx in 0..<segments {
                    let x = CGFloat(idx) * (segW + gap)
                    var poly = Path()
                    poly.move(to: CGPoint(x: x + skewDx, y: 0))
                    poly.addLine(to: CGPoint(x: x + segW + skewDx, y: 0))
                    poly.addLine(to: CGPoint(x: x + segW, y: size.height))
                    poly.addLine(to: CGPoint(x: x, y: size.height))
                    poly.closeSubpath()
                    let isLit = idx < litCount
                    let frac = Double(idx + 1) / Double(segments)
                    let hex: UInt32 = frac < 0.35 ? 0x38BDF8 : (frac < 0.65 ? 0x22A86B : (frac < 0.85 ? 0xE5B217 : 0xF06D2F))
                    ctx.fill(poly, with: .color(isLit ? Color(hudV2Hex: hex) : Color(hudV2Hex: 0x94A3B8, opacity: 0.24)))
                }
            }
            .frame(height: 20)
        }
        .padding(8)
        .background(Color(hudV2Hex: 0x0D121A, opacity: 0.72))
        .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
        .allowsHitTesting(false)
    }
}

/// Spec v0.2 `inclinometer` zero-blur SwiftUI Canvas horizon grade inclinometer.
public struct HudV2InclinometerView: View {
    public let widget: HudWidgetSpec
    public let snapshot: HudTelemetrySnapshot

    public init(widget: HudWidgetSpec, snapshot: HudTelemetrySnapshot) {
        self.widget = widget
        self.snapshot = snapshot
    }

    public var body: some View {
        let state = snapshot.state(forField: "gradePct")
        let active = state.numericValue != nil
        let grade = state.numericValue ?? 0
        let tiltDeg = active ? -HudV2ColorScales.inclinometerAngleDeg(for: grade) : 0
        let gradeHex = active ? HudV2ColorScales.climbProColorHex(for: grade) : HudV2ColorScales.disconnectedInkHex

        HStack(spacing: 8) {
            Canvas { ctx, size in
                let center = CGPoint(x: size.width * 0.5, y: size.height * 0.60)
                var refLine = Path()
                refLine.move(to: CGPoint(x: 4, y: center.y))
                refLine.addLine(to: CGPoint(x: size.width - 4, y: center.y))
                ctx.stroke(refLine, with: .color(Color.white.opacity(0.28)), style: StrokeStyle(lineWidth: 1, dash: [3, 3]))

                var rotated = ctx
                rotated.translateBy(x: center.x, y: center.y)
                rotated.rotate(by: .degrees(tiltDeg))
                var horizon = Path()
                horizon.move(to: CGPoint(x: -size.width * 0.40, y: 0))
                horizon.addLine(to: CGPoint(x: size.width * 0.40, y: 0))
                rotated.stroke(horizon, with: .color(Color(hudV2Hex: gradeHex)), style: StrokeStyle(lineWidth: 2.2, lineCap: .round))

                // Minimal road bike silhouette on horizon (strictly inside left canvas with >=8pt gap to text)
                let bikeColor = active ? Color(hudV2Hex: 0xF8FAFC) : Color(hudV2Hex: HudV2ColorScales.disconnectedInkHex)
                let wheelR: CGFloat = 4.2
                rotated.stroke(Path(ellipseIn: CGRect(x: -10 - wheelR, y: -5 - wheelR, width: wheelR * 2, height: wheelR * 2)), with: .color(bikeColor), lineWidth: 1.4)
                rotated.stroke(Path(ellipseIn: CGRect(x: 10 - wheelR, y: -5 - wheelR, width: wheelR * 2, height: wheelR * 2)), with: .color(bikeColor), lineWidth: 1.4)
                var frame = Path()
                frame.move(to: CGPoint(x: -10, y: -5))
                frame.addLine(to: CGPoint(x: -1, y: -5))
                frame.addLine(to: CGPoint(x: 5, y: -12))
                frame.addLine(to: CGPoint(x: -4, y: -12))
                frame.closeSubpath()
                frame.move(to: CGPoint(x: 5, y: -12))
                frame.addLine(to: CGPoint(x: 10, y: -5))
                rotated.stroke(frame, with: .color(bikeColor), style: StrokeStyle(lineWidth: 1.4, lineCap: .round, lineJoin: .round))
            }
            .frame(width: 66, height: 48)

            Spacer(minLength: 4)

            VStack(alignment: .trailing, spacing: 1) {
                Text("坡度")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(Color(hudV2Hex: 0x94A3B8))
                Text(snapshot.formattedDisplayValue(forField: "gradePct", emptyFallback: HudV2ColorScales.missingPlaceholder))
                    .font(.system(size: 17, weight: .bold).monospacedDigit())
                    .foregroundStyle(Color(hudV2Hex: gradeHex))
                    .lineLimit(1)
                    .fixedSize(horizontal: true, vertical: false)
            }
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 6)
        .frame(maxWidth: .infinity)
        .background(Color(hudV2Hex: 0x0A0E14, opacity: 0.74))
        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
        .allowsHitTesting(false)
    }
}

/// Spec v0.2 `sparkline` zero-blur SwiftUI Canvas rolling telemetry trend ribbon.
public struct HudV2SparklineView: View {
    public let widget: HudWidgetSpec
    public let snapshot: HudTelemetrySnapshot
    public let context: HudV2RenderContext

    public init(widget: HudWidgetSpec, snapshot: HudTelemetrySnapshot, context: HudV2RenderContext = HudV2RenderContext()) {
        self.widget = widget
        self.snapshot = snapshot
        self.context = context
    }

    public var body: some View {
        let field = widget.bind ?? "heartRateBpm"
        let state = snapshot.state(forField: field)
        let active = state.numericValue != nil
        let maxSamples = min(max(widget.samples ?? 24, 8), 32)
        let strokeW = CGFloat(min(max(widget.strokeWidthPx ?? 2.0, 1.5), 3.0))
        let fillAlpha = min(max(widget.fillAlpha ?? 0.22, 0.0), 0.35)
        let pts = HudV2ColorScales.normalizedSparklinePoints(
            state: state,
            history: context.historyByField[field] ?? [],
            maxSamples: maxSamples
        )
        let strokeHex: UInt32 = {
            guard case .value(let v) = state else { return HudV2ColorScales.disconnectedInkHex }
            if field == "heartRateBpm" { return HudV2ColorScales.hrZone(for: v, maxHrBpm: context.maxHrBpm).colorHex }
            if field == "powerW" { return HudV2ColorScales.powerZone(for: v, ftpW: context.ftpW).colorHex }
            return 0x38BDF8
        }()

        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(HudTelemetrySnapshot.unitLabel(forField: field))
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(Color(hudV2Hex: 0xCBD5E1))
                Spacer()
                Text(snapshot.formattedDisplayValue(forField: field, emptyFallback: HudV2ColorScales.missingPlaceholder))
                    .font(.system(size: 18, weight: .heavy).monospacedDigit())
                    .foregroundStyle(active ? Color.white : Color(hudV2Hex: HudV2ColorScales.disconnectedInkHex))
            }
            Canvas { ctx, size in
                guard active, pts.count >= 2 else { return }
                var line = Path()
                var area = Path()
                for (idx, pt) in pts.enumerated() {
                    let cgPt = CGPoint(x: CGFloat(pt.x) * size.width, y: size.height - CGFloat(pt.y) * size.height)
                    if idx == 0 {
                        line.move(to: cgPt)
                        area.move(to: CGPoint(x: cgPt.x, y: size.height))
                        area.addLine(to: cgPt)
                    } else {
                        line.addLine(to: cgPt)
                        area.addLine(to: cgPt)
                    }
                }
                if let last = pts.last {
                    area.addLine(to: CGPoint(x: CGFloat(last.x) * size.width, y: size.height))
                    area.closeSubpath()
                    if fillAlpha > 0 {
                        ctx.fill(area, with: .color(Color(hudV2Hex: strokeHex, opacity: fillAlpha)))
                    }
                }
                ctx.stroke(line, with: .color(Color(hudV2Hex: strokeHex)), style: StrokeStyle(lineWidth: strokeW, lineCap: .round, lineJoin: .round))
            }
            .frame(height: 36)
        }
        .padding(8)
        .background(Color(hudV2Hex: 0x0D121A, opacity: 0.72))
        .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
        .allowsHitTesting(false)
    }
}

/// Unified declarative SwiftUI dispatcher for all 5 Spec v0.2 HUD primitives (zero blur, passthrough).
public struct HudV2PrimitiveRendererView: View {
    public let widget: HudWidgetSpec
    public let snapshot: HudTelemetrySnapshot
    public let context: HudV2RenderContext

    public init(widget: HudWidgetSpec, snapshot: HudTelemetrySnapshot, context: HudV2RenderContext = HudV2RenderContext()) {
        self.widget = widget
        self.snapshot = snapshot
        self.context = context
    }

    public var body: some View {
        switch widget.kind {
        case "display-number":
            HudV2DisplayNumberView(widget: widget, snapshot: snapshot, context: context)
        case "arc-gauge":
            HudV2ArcGaugeView(widget: widget, snapshot: snapshot, context: context)
        case "diagonal-bar":
            HudV2DiagonalBarView(widget: widget, snapshot: snapshot)
        case "inclinometer":
            HudV2InclinometerView(widget: widget, snapshot: snapshot)
        case "sparkline":
            HudV2SparklineView(widget: widget, snapshot: snapshot, context: context)
        default:
            HudV2DisplayNumberView(widget: widget, snapshot: snapshot, context: context)
        }
    }
}
#endif
