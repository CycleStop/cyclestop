import CycleStopCore
import SwiftUI

/// Reusable 7-zone SwiftUI Canvas power profile renderer.
/// Supports:
/// 1) Catalog / Launch Sheet preview & touch scrub mode (`cockpitMode == false`),
/// 2) Full-width Cockpit Timeline mode (`cockpitMode == true`): completed solid vs upcoming dimmed,
///    multi-zone horizontal RAMP gradient, warm gold `#FFE39A` active step frame & glowing Playhead,
///    in-block `Zx`/`FREE` labels, and tap-any-step 3-second read-only info bubble (replaces desktop Hover).
struct WorkoutProfileCanvas: View {
    let steps: [CatalogWorkoutStep]
    var ftpWatts: Int = 250
    var intensityPercent: Int = 100
    var interactive: Bool = false
    var showFtpLine: Bool = true
    var cornerRadius: CGFloat = 3

    // Cockpit full-width timeline extensions
    var cockpitMode: Bool = false
    var progressFraction: Double? = nil
    var activeStepIndex: Int? = nil
    var timelineSeconds: Double = 0

    @Environment(\.cycleStopPalette) private var palette
    @State private var scrubFraction: Double?
    @State private var tappedBubbleInfo: TappedStepBubble?
    @State private var dismissBubbleTask: Task<Void, Never>?

    private struct TappedStepBubble: Equatable {
        let index: Int
        let step: CatalogWorkoutStep
        let targetText: String
        let ftpPctText: String
        let cadenceText: String
        let anchorFraction: Double
    }

    private var safeSteps: [CatalogWorkoutStep] {
        steps.isEmpty
            ? [
                CatalogWorkoutStep(id: "d1", name: "热身", durationSeconds: 300, targetPowerFraction: 0.55, rampStartFraction: 0.45, rampEndFraction: 0.65, phase: "WARMUP"),
                CatalogWorkoutStep(id: "d2", name: "主段", durationSeconds: 1800, targetPowerFraction: 0.85, phase: "WORK"),
                CatalogWorkoutStep(id: "d3", name: "冷身", durationSeconds: 300, targetPowerFraction: 0.50, rampStartFraction: 0.60, rampEndFraction: 0.42, phase: "COOLDOWN")
            ]
            : steps
    }

    private var totalDurationSeconds: Int {
        max(1, safeSteps.reduce(0) { $0 + max(1, $1.durationSeconds) })
    }

    private var scale: Double {
        Double(LaunchPreparationMath.clampIntensityPercent(intensityPercent)) / 100.0
    }

    private var resolvedActiveIndex: Int? {
        if let idx = activeStepIndex, idx >= 0, idx < safeSteps.count {
            return idx
        }
        guard cockpitMode, let prog = progressFraction else { return nil }
        let targetSec = min(max(prog, 0), 1) * Double(totalDurationSeconds)
        var acc = 0.0
        for (i, st) in safeSteps.enumerated() {
            let dur = Double(max(1, st.durationSeconds))
            if targetSec <= acc + dur || i == safeSteps.count - 1 {
                return i
            }
            acc += dur
        }
        return nil
    }

    private var scrubbedStep: (step: CatalogWorkoutStep, elapsedSec: Int, watts: Int, pct: Int)? {
        guard let frac = scrubFraction, !safeSteps.isEmpty else { return nil }
        let targetSec = Int((min(max(frac, 0), 1) * Double(totalDurationSeconds)).rounded())
        var acc = 0
        for st in safeSteps {
            let dur = max(1, st.durationSeconds)
            if targetSec <= acc + dur || st.id == safeSteps.last?.id {
                let ratio: Double
                if let rs = st.rampStartFraction, let re = st.rampEndFraction {
                    let local = min(max(Double(targetSec - acc) / Double(dur), 0), 1)
                    ratio = rs + (re - rs) * local
                } else {
                    ratio = st.targetPowerFraction
                }
                let scaledRatio = ratio * scale
                let w = st.modePreset == "free_ride" && ratio <= 0 ? 0 : Int((scaledRatio * Double(ftpWatts)).rounded())
                let pct = st.modePreset == "free_ride" && ratio <= 0 ? 0 : Int((scaledRatio * 100.0).rounded())
                return (st, targetSec, w, pct)
            }
            acc += dur
        }
        return nil
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if !cockpitMode, interactive, let info = scrubbedStep {
                HStack(spacing: 10) {
                    Text(info.step.name)
                        .font(.caption.bold())
                        .foregroundStyle(palette.ink)
                        .lineLimit(1)
                    Spacer()
                    Text(info.watts > 0 ? "\(info.watts) W · \(info.pct)% FTP" : "FreeRide 自由踩踏")
                        .font(.caption.bold().monospacedDigit())
                        .foregroundStyle(palette.red)
                    Text(SegmentsCatalogModel.formatDurationClock(info.elapsedSec))
                        .font(.caption2.monospacedDigit())
                        .foregroundStyle(palette.ink2)
                }
                .padding(.horizontal, 8)
                .padding(.vertical, 4)
                .background(palette.subtle)
                .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.xs))
            }

            GeometryReader { geo in
                ZStack(alignment: .topLeading) {
                    timelineCanvas
                        .contentShape(Rectangle())
                        .gesture(
                            DragGesture(minimumDistance: 0)
                                .onChanged { value in
                                    guard !cockpitMode, interactive, geo.size.width > 1 else { return }
                                    scrubFraction = Double(value.location.x / geo.size.width)
                                }
                                .onEnded { value in
                                    if cockpitMode, geo.size.width > 1 {
                                        let frac = min(max(Double(value.location.x / geo.size.width), 0), 1)
                                        showTapBubble(atFraction: frac)
                                    } else if interactive {
                                        scrubFraction = nil
                                    }
                                }
                        )

                    // 3-second Read-Only Step Bubble on Tap (Cockpit Mode, replaces Desktop Hover)
                    if cockpitMode, let bubble = tappedBubbleInfo {
                        let bubbleWidth: CGFloat = min(280, max(190, geo.size.width * 0.42))
                        let rawX = CGFloat(bubble.anchorFraction) * geo.size.width - bubbleWidth / 2
                        let clampedX = min(max(rawX, 4), max(4, geo.size.width - bubbleWidth - 4))
                        VStack(alignment: .leading, spacing: 2) {
                            HStack(spacing: 6) {
                                Text(bubble.step.name)
                                    .csFont(.ui(11.5, weight: .bold))
                                    .foregroundStyle(CycleStopCockpitColors.ink)
                                    .lineLimit(1)
                                Spacer(minLength: 4)
                                Text(SegmentsCatalogModel.formatDurationClock(bubble.step.durationSeconds))
                                    .csFont(.metric(10.5, weight: .semibold))
                                    .foregroundStyle(CockpitVisualTokens.goldActive)
                            }
                            Text("\(bubble.targetText) · \(bubble.ftpPctText) · \(bubble.cadenceText)")
                                .csFont(.metric(10.5, weight: .medium))
                                .foregroundStyle(CycleStopCockpitColors.muted)
                                .lineLimit(1)
                        }
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .frame(width: bubbleWidth, alignment: .leading)
                        .cockpitGlassCard(strong: true, radius: CycleStopRadii.sm, borderColor: CockpitVisualTokens.goldActiveBorder)
                        .offset(x: clampedX, y: -46)
                        .allowsHitTesting(false)
                        .transition(.opacity)
                    }
                }
            }
        }
        .onDisappear {
            dismissBubbleTask?.cancel()
            dismissBubbleTask = nil
        }
    }

    // MARK: - Canvas Renderer

    private var timelineCanvas: some View {
        let paletteInk3 = palette.ink3
        return Canvas { ctx, size in
            let w = size.width
            let h = size.height
            guard w > 2, h > 2 else { return }

            let maxRatio: Double = {
                var m = 1.20
                for st in safeSteps {
                    let r1 = (st.rampStartFraction ?? st.targetPowerFraction) * scale
                    let r2 = (st.rampEndFraction ?? st.targetPowerFraction) * scale
                    m = max(m, r1, r2)
                }
                return min(max(m * 1.08, 1.25), 2.2)
            }()

            if showFtpLine {
                let ftpY = h - CGFloat(1.0 / maxRatio) * (h - 6) - 2
                var ftpPath = Path()
                ftpPath.move(to: CGPoint(x: 0, y: ftpY))
                ftpPath.addLine(to: CGPoint(x: w, y: ftpY))
                let lineColor = cockpitMode ? Color.white.opacity(0.18) : paletteInk3.opacity(0.32)
                ctx.stroke(
                    ftpPath,
                    with: .color(lineColor),
                    style: StrokeStyle(lineWidth: 1, dash: [4, 4])
                )
            }

            let total = Double(totalDurationSeconds)
            let gap: CGFloat = safeSteps.count > 28 ? 0.6 : 1.8
            let activeIdx = resolvedActiveIndex
            let playheadFraction = cockpitMode ? min(max(progressFraction ?? (timelineSeconds / total), 0), 1) : nil
            let playheadX = playheadFraction.map { CGFloat($0) * w }

            var cursorX: CGFloat = 0
            var elapsedCursor: Double = 0

            for (index, st) in safeSteps.enumerated() {
                let dur = Double(max(1, st.durationSeconds))
                let blockW = max(1.4, CGFloat(dur / total) * w - gap)
                let isFree = st.modePreset == "free_ride" && st.targetPowerFraction <= 0
                let rStart = isFree ? 0.36 : max(0.20, (st.rampStartFraction ?? st.targetPowerFraction) * scale)
                let rEnd = isFree ? 0.36 : max(0.20, (st.rampEndFraction ?? st.targetPowerFraction) * scale)
                let isRamp = !isFree && st.rampStartFraction != nil && st.rampEndFraction != nil && abs(rStart - rEnd) > 0.01

                let yStart = h - CGFloat(rStart / maxRatio) * (h - 6) - 2
                let yEnd = h - CGFloat(rEnd / maxRatio) * (h - 6) - 2

                var path = Path()
                if !isRamp && abs(yStart - yEnd) < 0.8 {
                    let rect = CGRect(x: cursorX, y: yStart, width: blockW, height: max(2, h - yStart))
                    path.addRoundedRect(
                        in: rect,
                        cornerRadii: RectangleCornerRadii(
                            topLeading: min(cornerRadius, blockW / 2),
                            bottomLeading: 0,
                            bottomTrailing: 0,
                            topTrailing: min(cornerRadius, blockW / 2)
                        )
                    )
                } else {
                    path.move(to: CGPoint(x: cursorX, y: h))
                    path.addLine(to: CGPoint(x: cursorX, y: yStart))
                    path.addLine(to: CGPoint(x: cursorX + blockW, y: yEnd))
                    path.addLine(to: CGPoint(x: cursorX + blockW, y: h))
                    path.closeSubpath()
                }

                func shading(opacity: Double) -> GraphicsContext.Shading {
                    if isFree {
                        let base = cockpitMode ? Color(csHex: 0x76C9C4) : paletteInk3.opacity(0.45)
                        return .color(base.opacity(opacity))
                    }
                    if isRamp {
                        let stops = CockpitVisualTokens.rampGradientStops(
                            startRatio: rStart,
                            endRatio: rEnd,
                            opacity: opacity
                        )
                        return .linearGradient(
                            Gradient(stops: stops),
                            startPoint: CGPoint(x: cursorX, y: h / 2),
                            endPoint: CGPoint(x: cursorX + blockW, y: h / 2)
                        )
                    }
                    return .color(CycleStopZones.zoneColor(forFtpRatio: (rStart + rEnd) / 2.0).opacity(opacity))
                }

                if cockpitMode {
                    let isCurrent = activeIdx == index
                    let isComplete = (activeIdx.map { index < $0 } ?? false)
                    let stepFillFrac: CGFloat = {
                        if isComplete { return 1.0 }
                        if isCurrent, let px = playheadX {
                            return min(max((px - cursorX) / max(1, blockW), 0), 1)
                        }
                        if let px = playheadX, px >= cursorX + blockW { return 1.0 }
                        return 0.0
                    }()

                    // Direct zero-offscreen fill for upcoming backdrop (0.24)
                    ctx.fill(path, with: shading(opacity: 0.24))

                    // Completed / partial solid fill using value-copied GraphicsContext clip (zero drawLayer offscreen buffers)
                    if stepFillFrac > 0.005 {
                        let fillOpacity = isCurrent ? 0.90 : 0.84
                        if stepFillFrac >= 0.995 {
                            ctx.fill(path, with: shading(opacity: fillOpacity))
                        } else {
                            var clipped = ctx
                            clipped.clip(to: Path(CGRect(x: cursorX, y: 0, width: blockW * stepFillFrac, height: h)))
                            clipped.fill(path, with: shading(opacity: fillOpacity))
                        }
                    }

                    // Stroke: Warm gold `#FFE39A` border for current step, subtle zone outline for others
                    if isCurrent {
                        ctx.stroke(
                            path,
                            with: .color(CockpitVisualTokens.goldActive),
                            style: StrokeStyle(lineWidth: 1.8, lineJoin: .round)
                        )
                    } else {
                        ctx.stroke(
                            path,
                            with: shading(opacity: isComplete ? 0.65 : 0.45),
                            style: StrokeStyle(lineWidth: 0.9, lineJoin: .round)
                        )
                    }

                    // In-block zone label (`Z1..Z7` / `Z2→Z4` / `FREE`)
                    let blockHeight = h - min(yStart, yEnd)
                    if blockW >= 24 && blockHeight >= 18 {
                        let tag = CockpitVisualTokens.stepZoneTag(step: st, intensityScale: scale)
                        let tagColor = isCurrent ? CockpitVisualTokens.goldActive : CycleStopCockpitColors.ink.opacity(isComplete ? 0.92 : 0.72)
                        let resolved = ctx.resolve(
                            Text(tag)
                                .font(CSFont.metric(blockW >= 42 ? 10 : 8.5, weight: .bold))
                                .foregroundStyle(tagColor)
                        )
                        let labelY = max(min(yStart, yEnd) + 10, h - 10)
                        ctx.draw(resolved, at: CGPoint(x: cursorX + blockW / 2, y: labelY), anchor: .center)
                    }
                } else {
                    ctx.fill(path, with: shading(opacity: 0.90))
                }

                cursorX += blockW + gap
                elapsedCursor += dur
            }

            // Glowing Warm Gold Playhead in Cockpit Mode (D1)
            if let px = playheadX {
                let clampedPx = min(max(px, 2), w - 2)
                var glowLine = Path()
                glowLine.move(to: CGPoint(x: clampedPx, y: 2))
                glowLine.addLine(to: CGPoint(x: clampedPx, y: h))
                ctx.stroke(glowLine, with: .color(CockpitVisualTokens.goldActive.opacity(0.32)), lineWidth: 5.5)
                ctx.stroke(glowLine, with: .color(CockpitVisualTokens.goldActive), lineWidth: 1.8)

                let dotRect = CGRect(x: clampedPx - 3.5, y: 1, width: 7, height: 7)
                ctx.fill(Path(ellipseIn: dotRect), with: .color(CockpitVisualTokens.goldActive))
            } else if let frac = scrubFraction {
                let sx = CGFloat(min(max(frac, 0), 1)) * w
                var line = Path()
                line.move(to: CGPoint(x: sx, y: 0))
                line.addLine(to: CGPoint(x: sx, y: h))
                ctx.stroke(line, with: .color(palette.red), lineWidth: 1.5)
            }
        }
    }

    private func showTapBubble(atFraction frac: Double) {
        let targetSec = frac * Double(totalDurationSeconds)
        var acc = 0.0
        for (idx, st) in safeSteps.enumerated() {
            let dur = Double(max(1, st.durationSeconds))
            if targetSec <= acc + dur || idx == safeSteps.count - 1 {
                let isFree = st.modePreset == "free_ride" && st.targetPowerFraction <= 0
                let rs = (st.rampStartFraction ?? st.targetPowerFraction) * scale
                let re = (st.rampEndFraction ?? st.targetPowerFraction) * scale
                let w1 = Int((rs * Double(ftpWatts)).rounded())
                let w2 = Int((re * Double(ftpWatts)).rounded())
                let p1 = Int((rs * 100.0).rounded())
                let p2 = Int((re * 100.0).rounded())

                let targetText = isFree ? "FreeRide 自由踩踏" : (w1 == w2 ? "\(w1) W" : "RAMP \(w1)–\(w2) W")
                let ftpPctText = isFree ? "自主配速" : (p1 == p2 ? "\(p1)% FTP" : "\(p1)–\(p2)% FTP")
                let cadenceText: String = {
                    if let lo = st.cadenceMinRpm, let hi = st.cadenceMaxRpm {
                        return lo == hi ? "\(lo) rpm" : "\(lo)–\(hi) rpm"
                    }
                    return "自主踏频"
                }()

                let centerFrac = (acc + dur / 2.0) / Double(totalDurationSeconds)
                withAnimation(.easeOut(duration: 0.14)) {
                    tappedBubbleInfo = TappedStepBubble(
                        index: idx,
                        step: st,
                        targetText: targetText,
                        ftpPctText: ftpPctText,
                        cadenceText: cadenceText,
                        anchorFraction: centerFrac
                    )
                }

                dismissBubbleTask?.cancel()
                dismissBubbleTask = Task { @MainActor in
                    try? await Task.sleep(for: .seconds(3))
                    guard !Task.isCancelled else { return }
                    withAnimation(.easeIn(duration: 0.18)) {
                        tappedBubbleInfo = nil
                    }
                }
                return
            }
            acc += dur
        }
    }
}

/// Lightweight profile bar renderer from `PlazaProfileStep` (used inside Course Plaza cards).
struct PlazaMiniProfileCanvas: View {
    let steps: [PlazaProfileStep]

    @Environment(\.cycleStopPalette) private var palette

    var body: some View {
        Canvas { ctx, size in
            let w = size.width
            let h = size.height
            guard w > 2, h > 2 else { return }
            let list = steps.isEmpty
                ? [
                    PlazaProfileStep(name: "W", phase: "WARMUP", durationSeconds: 300, startRatio: 0.50, endRatio: 0.65),
                    PlazaProfileStep(name: "M", phase: "WORK", durationSeconds: 1200, startRatio: 0.88, endRatio: 0.88),
                    PlazaProfileStep(name: "C", phase: "COOLDOWN", durationSeconds: 300, startRatio: 0.60, endRatio: 0.45)
                ]
                : steps
            let total = Double(max(1, list.reduce(0) { $0 + max(1, $1.durationSeconds) }))
            let maxR = max(1.25, list.compactMap { max($0.startRatio ?? 0.5, $0.endRatio ?? 0.5) }.max() ?? 1.1)
            let gap: CGFloat = list.count > 24 ? 0.5 : 1.2
            var x: CGFloat = 0
            for st in list {
                let bw = max(1.2, CGFloat(Double(max(1, st.durationSeconds)) / total) * w - gap)
                let rs = st.startRatio ?? 0.35
                let re = st.endRatio ?? rs
                let y1 = h - CGFloat(rs / maxR) * (h - 4) - 2
                let y2 = h - CGFloat(re / maxR) * (h - 4) - 2
                let color = st.isFreeRide ? palette.ink3.opacity(0.45) : CycleStopZones.zoneColor(forFtpRatio: (rs + re) / 2.0)
                var p = Path()
                p.move(to: CGPoint(x: x, y: h))
                p.addLine(to: CGPoint(x: x, y: y1))
                p.addLine(to: CGPoint(x: x + bw, y: y2))
                p.addLine(to: CGPoint(x: x + bw, y: h))
                p.closeSubpath()
                ctx.fill(p, with: .color(color.opacity(0.92)))
                x += bw + gap
            }
        }
    }
}
