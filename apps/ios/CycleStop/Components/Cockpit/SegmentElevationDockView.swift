import CycleStopCore
import SwiftUI

/// Precomputed immutable route geometry & landmarks cached per `route.id` so 1Hz/4Hz Canvas redraws
/// perform zero array allocations (`trackX`/`trackZ`/`landmarks`/`sampleDistances`).
private struct SegmentDockTrackCache {
    struct Landmark {
        let d: Double
        let label: String
        let isMajor: Bool
    }

    let routeId: String
    let isContinuousLoop: Bool
    let stepM: Double
    let trackElev: [Double]
    let trackGrade: [Double]
    let trackX: [Double]
    let trackZ: [Double]
    let totalMeters: Double
    let startGate: Double
    let finishGate: Double
    let loopLength: Double
    let minElev: Double
    let maxElev: Double
    let landmarks: [Landmark]

    init(route: CatalogRoute) {
        self.routeId = route.id
        self.isContinuousLoop = route.segmentId.lowercased().contains("loop")
            || route.worldId.lowercased().contains("loop")
        let safeStep = max(1.0, route.stepMeters)
        self.stepM = safeStep

        let elev = route.trackElevation.count >= 2 ? route.trackElevation : route.profileElevation
        let grade = route.trackGrade.count >= 2 ? route.trackGrade : route.profileGrade
        self.trackElev = elev
        self.trackGrade = grade

        if route.trackX.count == elev.count && route.trackX.count >= 2 {
            self.trackX = route.trackX
        } else {
            self.trackX = (0..<elev.count).map { Double($0) * safeStep }
        }

        if route.trackZ.count == elev.count && route.trackZ.count >= 2 {
            self.trackZ = route.trackZ
        } else {
            self.trackZ = (0..<elev.count).map { i in sin(Double(i) * 0.08) * 18.0 }
        }

        let fromGrid = Double(max(1, elev.count - 1)) * safeStep
        let total = max(route.totalTrackMeters, fromGrid)
        self.totalMeters = total

        let start = route.segmentStartMeters
        let finish = route.segmentEndMeters > 0 ? route.segmentEndMeters : route.distanceMeters
        self.startGate = start
        self.finishGate = finish
        self.loopLength = max(1.0, finish - start)

        var lo = Double.greatestFiniteMagnitude
        var hi = -Double.greatestFiniteMagnitude
        for e in elev {
            if e < lo { lo = e }
            if e > hi { hi = e }
        }
        self.minElev = elev.isEmpty ? 0 : lo
        self.maxElev = elev.isEmpty ? 1 : hi

        func interpElev(_ d: Double) -> Double {
            guard !elev.isEmpty else { return 0 }
            let clamped = min(max(d, 0), total)
            let exactIdx = clamped / safeStep
            let idxLo = min(max(Int(floor(exactIdx)), 0), elev.count - 1)
            let idxHi = min(idxLo + 1, elev.count - 1)
            return elev[idxLo] + (exactIdx - Double(idxLo)) * (elev[idxHi] - elev[idxLo])
        }

        var list: [Landmark] = [Landmark(d: start, label: "START", isMajor: true)]
        for sec in route.sectors.dropFirst() {
            list.append(Landmark(d: sec.startMeters, label: "S\(sec.index + 1)", isMajor: false))
        }
        let finishAlt = Int(interpElev(finish).rounded())
        list.append(Landmark(d: finish, label: "FINISH \(finishAlt)m", isMajor: true))
        if route.hasTurnaround && total > finish + 60 {
            list.append(Landmark(d: total - 25.0, label: "掉头点", isMajor: true))
        }
        self.landmarks = list
    }

    func wrapLoop(_ d: Double) -> Double {
        let r = d.truncatingRemainder(dividingBy: loopLength)
        return r < 0 ? r + loopLength : r
    }

    func wrapSignedLoop(_ delta: Double) -> Double {
        let half = loopLength / 2.0
        var w = (delta + half).truncatingRemainder(dividingBy: loopLength)
        if w < 0 { w += loopLength }
        w -= half
        return w
    }

    func sampleS(_ d: Double) -> Double {
        if isContinuousLoop {
            return startGate + wrapLoop(d - startGate)
        }
        return min(max(d, 0), totalMeters)
    }

    func interpolate(_ values: [Double], at distance: Double) -> Double {
        guard !values.isEmpty else { return 0 }
        let s = sampleS(distance)
        let exactIdx = s / stepM
        let lo = min(max(Int(floor(exactIdx)), 0), values.count - 1)
        let hi = min(lo + 1, values.count - 1)
        return values[lo] + (exactIdx - Double(lo)) * (values[hi] - values[lo])
    }

    func gradeAt(_ distance: Double) -> Double {
        guard !trackGrade.isEmpty else { return 0 }
        let s = sampleS(distance)
        let idx = min(max(Int(floor(s / stepM)), 0), trackGrade.count - 1)
        return trackGrade[idx]
    }

    func averageGrade(from a: Double, to b: Double) -> Double? {
        guard b > a else { return nil }
        return (interpolate(trackElev, at: b) - interpolate(trackElev, at: a)) * 100.0 / (b - a)
    }

    /// Zero-allocation distance iterator matching `sampleDistances(start:end:step:)` step points.
    @inline(__always)
    func forEachSampleDistance(from start: Double, to end: Double, step: Double, _ body: (Int, Double) -> Void) {
        body(0, start)
        guard end > start else { return }
        var idx = 1
        var d = (floor(start / step) + 1.0) * step
        while d < end {
            body(idx, d)
            idx += 1
            d += step
        }
        body(idx, end)
    }
}

/// Desktop 1:1 SwiftUI recreation of `SegmentElevationDock.tsx`:
/// - `.local800m` (3D Bottom-Right Dock): Left 34% 2D planar local trajectory + yellow heading arrow + teammates;
///   Right 66% 6-tier ClimbPro 800m profile (`-180m -> +620m`), ahead 200m avg grade, `+150/+300/+450/+600m` grade pills,
///   START / S2.. / FINISH / ↻掉头 landmarks, in-window teammate dots, and out-of-window `<` / `>` edge arrows.
/// - `.fullRoute` (2D Fullscreen Bike Computer mode): Full-route planar map + full-route 6-tier ClimbPro elevation.
struct SegmentElevationDockView: View {
    enum Mode {
        case local800m
        case fullRoute
    }

    let route: CatalogRoute
    let riderMeters: Double
    let currentGradePct: Double?
    let peers: [SquadLiveRankEntry]
    var mode: Mode = .local800m

    private struct TappedGradeBubble: Equatable {
        let deltaMeters: Int
        let altitudeMeters: Int
        let gradePct: Double
        let anchorFraction: Double
    }

    @State private var trackCache: SegmentDockTrackCache
    @State private var tappedBubble: TappedGradeBubble?
    @State private var dismissBubbleTask: Task<Void, Never>?

    init(
        route: CatalogRoute,
        riderMeters: Double,
        currentGradePct: Double?,
        peers: [SquadLiveRankEntry],
        mode: Mode = .local800m
    ) {
        self.route = route
        self.riderMeters = riderMeters
        self.currentGradePct = currentGradePct
        self.peers = peers
        self.mode = mode
        _trackCache = State(initialValue: SegmentDockTrackCache(route: route))
    }

    private var activeCache: SegmentDockTrackCache {
        trackCache.routeId == route.id ? trackCache : SegmentDockTrackCache(route: route)
    }

    var body: some View {
        Group {
            switch mode {
            case .local800m:
                local800mView(cache: activeCache)
            case .fullRoute:
                fullRouteView(cache: activeCache)
            }
        }
        .onChange(of: route.id) { _, _ in
            trackCache = SegmentDockTrackCache(route: route)
        }
    }

    // MARK: - 800m Local Dual-Column Dock (34% Planar Map | 66% ClimbPro)

    private func local800mView(cache: SegmentDockTrackCache) -> some View {
        let s = cache.isContinuousLoop ? cache.sampleS(riderMeters) : min(max(riderMeters, 0), cache.totalMeters)
        let winStart = cache.isContinuousLoop ? (s - 180.0) : min(max(s - 180.0, 0), max(0, cache.totalMeters - 800.0))
        let winEnd = cache.isContinuousLoop ? (s + 620.0) : min(cache.totalMeters, winStart + 800.0)
        let ahead200 = cache.averageGrade(from: s, to: cache.isContinuousLoop ? s + 200.0 : min(s + 200.0, cache.totalMeters))
        let curGrade = currentGradePct ?? cache.gradeAt(s)

        return GeometryReader { geo in
            let mapW = max(110, geo.size.width * 0.34)
            HStack(spacing: 0) {
                // Left 34%: 2D Planar Local Trajectory
                localPlanarMapCanvas(cache: cache, s: s, winStart: winStart, winEnd: winEnd)
                    .frame(width: mapW)

                Rectangle()
                    .fill(CockpitVisualTokens.divider)
                    .frame(width: 1)

                // Right 66%: ClimbPro 6-Tier Elevation Profile
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text("前方坡度")
                            .csFont(.ui(10.5, weight: .bold))
                            .foregroundStyle(CycleStopCockpitColors.ink)
                            .lineLimit(1)
                            .fixedSize(horizontal: true, vertical: false)
                        Spacer(minLength: 4)
                        climbProRightHeaderText(curGrade: curGrade, ahead200: ahead200)
                            .lineLimit(1)
                            .fixedSize(horizontal: true, vertical: false)
                            .layoutPriority(1)
                    }
                    .padding(.horizontal, 10)
                    .padding(.top, 6)

                    localClimbProInteractiveArea(cache: cache, s: s, winStart: winStart, winEnd: winEnd)
                }
            }
        }
        .cockpitGlassCard(strong: false, radius: CycleStopRadii.lg)
        .onDisappear {
            dismissBubbleTask?.cancel()
            dismissBubbleTask = nil
        }
    }

    private func climbProRightHeaderText(curGrade: Double, ahead200: Double?) -> Text {
        let curColor = CockpitVisualTokens.climbProColor(forGradePercent: curGrade)
        let aheadColor = ahead200.map { CockpitVisualTokens.climbProColor(forGradePercent: $0) } ?? CycleStopCockpitColors.muted
        let aheadStr = ahead200.map { CockpitVisualTokens.signedGradeText($0) } ?? "—"
        return (
            Text("当前 ").foregroundColor(CycleStopCockpitColors.muted)
            + Text(CockpitVisualTokens.signedGradeText(curGrade)).foregroundColor(curColor).fontWeight(.bold)
            + Text(" · 前方200m ").foregroundColor(CycleStopCockpitColors.muted)
            + Text(aheadStr).foregroundColor(aheadColor).fontWeight(.bold)
        )
        .font(CSFont.metric(10, weight: .semibold))
    }

    private func localClimbProInteractiveArea(cache: SegmentDockTrackCache, s: Double, winStart: Double, winEnd: Double) -> some View {
        GeometryReader { geo in
            ZStack(alignment: .topLeading) {
                localClimbProCanvas(cache: cache, s: s, winStart: winStart, winEnd: winEnd)
                    .contentShape(Rectangle())
                    .gesture(
                        DragGesture(minimumDistance: 0)
                            .onEnded { value in
                                guard geo.size.width > 28 else { return }
                                let frac = min(max(Double((value.location.x - 14) / max(1, geo.size.width - 28)), 0), 1)
                                let targetD = winStart + frac * max(1, winEnd - winStart)
                                let alt = Int(cache.interpolate(cache.trackElev, at: targetD).rounded())
                                let grd = cache.gradeAt(targetD)
                                let deltaM = Int((targetD - s).rounded())
                                withAnimation(.easeOut(duration: 0.14)) {
                                    tappedBubble = TappedGradeBubble(
                                        deltaMeters: deltaM,
                                        altitudeMeters: alt,
                                        gradePct: grd,
                                        anchorFraction: frac
                                    )
                                }
                                dismissBubbleTask?.cancel()
                                dismissBubbleTask = Task { @MainActor in
                                    try? await Task.sleep(for: .seconds(3))
                                    guard !Task.isCancelled else { return }
                                    withAnimation(.easeIn(duration: 0.16)) {
                                        tappedBubble = nil
                                    }
                                }
                            }
                    )

                if let bubble = tappedBubble {
                    let bubbleW: CGFloat = min(214, max(168, geo.size.width * 0.68))
                    let rawX = CGFloat(bubble.anchorFraction) * geo.size.width - bubbleW / 2
                    let clampedX = min(max(rawX, 6), max(6, geo.size.width - bubbleW - 6))
                    let deltaPrefix = bubble.deltaMeters >= 0 ? "+\(bubble.deltaMeters)m" : "\(bubble.deltaMeters)m"
                    HStack(spacing: 6) {
                        Text(deltaPrefix)
                            .foregroundStyle(CockpitVisualTokens.goldActive)
                            .fontWeight(.bold)
                        Text("海拔 \(bubble.altitudeMeters)m")
                            .foregroundStyle(CycleStopCockpitColors.ink)
                        Text(CockpitVisualTokens.signedGradeText(bubble.gradePct))
                            .foregroundStyle(CockpitVisualTokens.climbProColor(forGradePercent: bubble.gradePct))
                            .fontWeight(.bold)
                    }
                    .csFont(.metric(10.5, weight: .semibold))
                    .lineLimit(1)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5)
                    .frame(width: bubbleW)
                    .cockpitGlassCard(strong: true, radius: CycleStopRadii.sm, borderColor: CockpitVisualTokens.goldActiveBorder)
                    .offset(x: clampedX, y: 4)
                    .allowsHitTesting(false)
                    .transition(.opacity)
                }
            }
        }
    }

    private func localPlanarMapCanvas(cache: SegmentDockTrackCache, s: Double, winStart: Double, winEnd: Double) -> some View {
        let localPeers = peers
        return Canvas { ctx, size in
            let w = size.width
            let h = size.height
            guard w > 20, h > 20, cache.trackElev.count >= 2 else { return }

            let stepSample = max(cache.stepM, 5.0)
            var minX = Double.greatestFiniteMagnitude
            var maxX = -Double.greatestFiniteMagnitude
            var minZ = Double.greatestFiniteMagnitude
            var maxZ = -Double.greatestFiniteMagnitude

            cache.forEachSampleDistance(from: winStart, to: winEnd, step: stepSample) { _, d in
                let x = cache.interpolate(cache.trackX, at: d)
                let z = cache.interpolate(cache.trackZ, at: d)
                if x < minX { minX = x }
                if x > maxX { maxX = x }
                if z < minZ { minZ = z }
                if z > maxZ { maxZ = z }
            }
            if minX == Double.greatestFiniteMagnitude { minX = 0; maxX = 1; minZ = 0; maxZ = 1 }

            let midX = (minX + maxX) / 2.0
            let midZ = (minZ + maxZ) / 2.0
            let scale = min((w - 28.0) / max(45.0, maxX - minX), (h - 28.0) / max(45.0, maxZ - minZ))

            func mapPt(_ d: Double) -> CGPoint {
                let x = cache.interpolate(cache.trackX, at: d)
                let z = cache.interpolate(cache.trackZ, at: d)
                return CGPoint(x: w * 0.5 + CGFloat((x - midX) * scale), y: h * 0.5 + CGFloat((z - midZ) * scale))
            }

            func polyline(_ fromD: Double, _ toD: Double) -> Path {
                var p = Path()
                cache.forEachSampleDistance(from: fromD, to: toD, step: stepSample) { i, d in
                    let pt = mapPt(d)
                    if i == 0 { p.move(to: pt) } else { p.addLine(to: pt) }
                }
                return p
            }

            // Ridden behind (slate)
            if s > winStart {
                ctx.stroke(
                    polyline(winStart, s),
                    with: .color(Color(csHex: 0xCBD5E1, opacity: 0.56)),
                    style: StrokeStyle(lineWidth: 3.2, lineCap: .round, lineJoin: .round)
                )
            }

            // Ahead (sky blue up to finish, dashed after finish)
            if cache.isContinuousLoop {
                ctx.stroke(
                    polyline(s, winEnd),
                    with: .color(Color(csHex: 0x38BDF8)),
                    style: StrokeStyle(lineWidth: 4.5, lineCap: .round, lineJoin: .round)
                )
            } else {
                if s < cache.finishGate {
                    ctx.stroke(
                        polyline(s, min(winEnd, cache.finishGate)),
                        with: .color(Color(csHex: 0x38BDF8)),
                        style: StrokeStyle(lineWidth: 4.5, lineCap: .round, lineJoin: .round)
                    )
                }
                if winEnd > max(s, cache.finishGate) {
                    ctx.stroke(
                        polyline(max(s, cache.finishGate), winEnd),
                        with: .color(Color(csHex: 0x60A5FA)),
                        style: StrokeStyle(lineWidth: 4.0, lineCap: .round, lineJoin: .round, dash: [5, 4])
                    )
                }
            }

            // Major landmarks on map (START / FINISH / 掉头点)
            for lm in cache.landmarks where lm.d >= winStart && lm.d <= winEnd && lm.isMajor {
                let p = mapPt(lm.d)
                ctx.fill(Path(ellipseIn: CGRect(x: p.x - 3, y: p.y - 3, width: 6, height: 6)), with: .color(.white))
                let shortLabel = lm.label.hasPrefix("FINISH") ? "FINISH" : lm.label
                let label = ctx.resolve(Text(shortLabel).font(CSFont.ui(8.5, weight: .bold)).foregroundStyle(.white))
                let ly = p.y > h * 0.5 ? min(h - 9, p.y + 11) : max(9, p.y - 11)
                ctx.draw(label, at: CGPoint(x: min(max(p.x, 22), w - 22), y: ly), anchor: .center)
            }

            // Teammate dots
            for peer in localPeers where !peer.isSelf {
                let pd: Double = cache.isContinuousLoop
                    ? (s + cache.wrapSignedLoop(peer.sMeters - s))
                    : min(max(peer.sMeters, 0), cache.totalMeters)
                guard pd >= winStart && pd <= winEnd else { continue }
                let pp = mapPt(pd)
                let rect = CGRect(x: pp.x - 4, y: pp.y - 4, width: 8, height: 8)
                ctx.fill(Path(ellipseIn: rect), with: .color(Color(csHex: peer.colorHex).opacity(peer.isStale ? 0.45 : 1.0)))
                ctx.stroke(Path(ellipseIn: rect), with: .color(Color(csHex: 0x0E1A23)), lineWidth: 1.5)
            }

            // Rider yellow pulsing dot + heading arrow
            let rp = mapPt(s)
            let pA = mapPt(cache.isContinuousLoop ? s - 4 : max(0, s - 4))
            let pB = mapPt(cache.isContinuousLoop ? s + 4 : min(cache.totalMeters, s + 4))
            let headingRad = atan2(pB.y - pA.y, pB.x - pA.x)

            ctx.stroke(
                Path(ellipseIn: CGRect(x: rp.x - 9, y: rp.y - 9, width: 18, height: 18)),
                with: .color(Color(csHex: 0xFDE047, opacity: 0.65)),
                lineWidth: 1.4
            )
            let dotRect = CGRect(x: rp.x - 4.5, y: rp.y - 4.5, width: 9, height: 9)
            ctx.fill(Path(ellipseIn: dotRect), with: .color(Color(csHex: 0xFDE047)))
            ctx.stroke(Path(ellipseIn: dotRect), with: .color(Color(csHex: 0x152332)), lineWidth: 1.8)

            // Heading triangle ahead of dot
            let tipX = rp.x + cos(headingRad) * 14
            let tipY = rp.y + sin(headingRad) * 14
            let baseX = rp.x + cos(headingRad) * 7.5
            let baseY = rp.y + sin(headingRad) * 7.5
            let perpX = -sin(headingRad) * 3.8
            let perpY = cos(headingRad) * 3.8
            var arrow = Path()
            arrow.move(to: CGPoint(x: tipX, y: tipY))
            arrow.addLine(to: CGPoint(x: baseX + perpX, y: baseY + perpY))
            arrow.addLine(to: CGPoint(x: baseX - perpX, y: baseY - perpY))
            arrow.closeSubpath()
            ctx.fill(arrow, with: .color(Color(csHex: 0xFDE047)))
        }
    }

    private func localClimbProCanvas(cache: SegmentDockTrackCache, s: Double, winStart: Double, winEnd: Double) -> some View {
        let localPeers = peers
        return Canvas { ctx, size in
            let w = size.width
            let h = size.height
            guard w > 30, h > 30, cache.trackElev.count >= 2 else { return }

            let padL: CGFloat = 14
            let padR: CGFloat = 14
            let padTop: CGFloat = 18
            let padBot: CGFloat = 18
            let plotW = max(10, w - padL - padR)
            let plotH = max(10, h - padTop - padBot)
            let bottomY = padTop + plotH
            let stepSample = max(cache.stepM, 5.0)

            var low = Double.greatestFiniteMagnitude
            var high = -Double.greatestFiniteMagnitude
            cache.forEachSampleDistance(from: winStart, to: winEnd, step: stepSample) { _, d in
                let elev = cache.interpolate(cache.trackElev, at: d)
                if elev < low { low = elev }
                if elev > high { high = elev }
            }
            if low == Double.greatestFiniteMagnitude { low = 0; high = 1 }
            let range = max(high - low, 16.0)
            let midElev = (high + low) / 2.0
            let winSpan = max(1.0, winEnd - winStart)

            func xPos(_ d: Double) -> CGFloat {
                padL + CGFloat((d - winStart) / winSpan) * plotW
            }

            func yPos(_ elev: Double) -> CGFloat {
                let norm = (elev - (midElev - range / 2.0)) / range
                return bottomY - CGFloat(norm) * plotH
            }

            // 1 & 2. Single-pass 6-tier ClimbPro filled bands + crisp white ridge polyline (zero temporary arrays)
            var ridge = Path()
            var prevD: Double = winStart
            var prevElev: Double = cache.interpolate(cache.trackElev, at: winStart)
            cache.forEachSampleDistance(from: winStart, to: winEnd, step: stepSample) { i, d in
                let elev = cache.interpolate(cache.trackElev, at: d)
                let pt = CGPoint(x: xPos(d), y: yPos(elev))
                if i == 0 {
                    ridge.move(to: pt)
                } else {
                    ridge.addLine(to: pt)
                    let a = prevD
                    let b = d
                    let color = CockpitVisualTokens.climbProColor(forGradePercent: cache.gradeAt(a))

                    func fillTrapezoid(_ fromD: Double, _ fromE: Double, _ toD: Double, _ toE: Double) {
                        var fill = Path()
                        fill.move(to: CGPoint(x: xPos(fromD), y: bottomY))
                        fill.addLine(to: CGPoint(x: xPos(fromD), y: yPos(fromE)))
                        fill.addLine(to: CGPoint(x: xPos(toD), y: yPos(toE)))
                        fill.addLine(to: CGPoint(x: xPos(toD), y: bottomY))
                        fill.closeSubpath()
                        ctx.fill(fill, with: .color(color.opacity(toD <= s ? 0.28 : 0.86)))
                    }

                    if a < s && s < b {
                        let sElev = cache.interpolate(cache.trackElev, at: s)
                        fillTrapezoid(a, prevElev, s, sElev)
                        fillTrapezoid(s, sElev, b, elev)
                    } else {
                        fillTrapezoid(a, prevElev, b, elev)
                    }
                }
                prevD = d
                prevElev = elev
            }
            ctx.stroke(ridge, with: .color(Color(csHex: 0xF8FAFC)), style: StrokeStyle(lineWidth: 2.0, lineJoin: .round))

            // 3. Landmarks (START / S2.. / FINISH / 掉头点)
            for lm in cache.landmarks where lm.d >= winStart && lm.d <= winEnd {
                let lx = xPos(lm.d)
                var v = Path()
                v.move(to: CGPoint(x: lx, y: padTop))
                v.addLine(to: CGPoint(x: lx, y: bottomY))
                ctx.stroke(v, with: .color(.white.opacity(0.75)), style: StrokeStyle(lineWidth: 1, dash: [4, 3]))
                let txt = ctx.resolve(Text(lm.label).font(CSFont.ui(9, weight: .bold)).foregroundStyle(.white))
                ctx.draw(txt, at: CGPoint(x: min(max(lx, 36), w - 36), y: 9), anchor: .center)
            }

            // 4. +150m / +300m / +450m / +600m Grade Pills
            for delta in [150.0, 300.0, 450.0, 600.0] {
                let d = s + delta
                guard d <= winEnd else { continue }
                let loD = cache.isContinuousLoop ? d - 50 : max(0, d - 50)
                let hiD = cache.isContinuousLoop ? d + 50 : min(cache.totalMeters, d + 50)
                guard let slope = cache.averageGrade(from: loD, to: hiD) else { continue }

                let mx = min(max(xPos(d), 26), w - 26)
                let my = min(max(yPos(cache.interpolate(cache.trackElev, at: d)) - 14, padTop + 12), bottomY - 12)
                let pillRect = CGRect(x: mx - 21, y: my - 9, width: 42, height: 17)
                ctx.fill(Path(roundedRect: pillRect, cornerRadius: 5), with: .color(Color(csHex: 0x0E1A23, opacity: 0.90)))
                let gradeTxt = ctx.resolve(
                    Text(CockpitVisualTokens.signedGradeText(slope))
                        .font(CSFont.metric(9, weight: .bold))
                        .foregroundStyle(CockpitVisualTokens.climbProColor(forGradePercent: slope))
                )
                ctx.draw(gradeTxt, at: CGPoint(x: mx, y: my), anchor: .center)

                let distTxt = ctx.resolve(
                    Text("+\(Int(delta))m")
                        .font(CSFont.metric(8.5, weight: .semibold))
                        .foregroundStyle(CycleStopCockpitColors.muted)
                )
                ctx.draw(distTxt, at: CGPoint(x: mx, y: h - 7), anchor: .center)
            }

            // 5. In-window teammates + out-of-window `<` / `>` edge indicators
            var behindCount = 0
            var aheadCount = 0
            for peer in localPeers where !peer.isSelf {
                let pd = cache.isContinuousLoop
                    ? (s + cache.wrapSignedLoop(peer.sMeters - s))
                    : min(max(peer.sMeters, 0), cache.totalMeters)
                if pd < winStart {
                    if behindCount < 4 {
                        let cy = padTop + 14 + CGFloat(behindCount) * 14
                        let c = Color(csHex: peer.colorHex).opacity(peer.isStale ? 0.45 : 1.0)
                        ctx.fill(Path(ellipseIn: CGRect(x: 4, y: cy - 3.5, width: 7, height: 7)), with: .color(c))
                        let arrow = ctx.resolve(Text("<").font(CSFont.ui(10, weight: .heavy)).foregroundStyle(c))
                        ctx.draw(arrow, at: CGPoint(x: 16, y: cy), anchor: .center)
                        behindCount += 1
                    }
                } else if pd > winEnd {
                    if aheadCount < 4 {
                        let cy = padTop + 14 + CGFloat(aheadCount) * 14
                        let c = Color(csHex: peer.colorHex).opacity(peer.isStale ? 0.45 : 1.0)
                        let arrow = ctx.resolve(Text(">").font(CSFont.ui(10, weight: .heavy)).foregroundStyle(c))
                        ctx.draw(arrow, at: CGPoint(x: w - 16, y: cy), anchor: .center)
                        ctx.fill(Path(ellipseIn: CGRect(x: w - 11, y: cy - 3.5, width: 7, height: 7)), with: .color(c))
                        aheadCount += 1
                    }
                } else {
                    let px = xPos(pd)
                    let py = yPos(cache.interpolate(cache.trackElev, at: pd))
                    let rect = CGRect(x: px - 4, y: py - 4, width: 8, height: 8)
                    ctx.fill(Path(ellipseIn: rect), with: .color(Color(csHex: peer.colorHex).opacity(peer.isStale ? 0.45 : 1.0)))
                    ctx.stroke(Path(ellipseIn: rect), with: .color(Color(csHex: 0x0E1A23)), lineWidth: 1.5)
                }
            }

            // 6. Rider Cursor + Glow + "当前"
            let cx = xPos(s)
            let cy = yPos(cache.interpolate(cache.trackElev, at: s))
            var curLine = Path()
            curLine.move(to: CGPoint(x: cx, y: padTop + 2))
            curLine.addLine(to: CGPoint(x: cx, y: bottomY))
            ctx.stroke(curLine, with: .color(Color(csHex: 0xFDE047)), lineWidth: 1.6)

            ctx.fill(Path(ellipseIn: CGRect(x: cx - 8.5, y: cy - 8.5, width: 17, height: 17)), with: .color(Color(csHex: 0xFDE047, opacity: 0.35)))
            ctx.fill(Path(ellipseIn: CGRect(x: cx - 6, y: cy - 6, width: 12, height: 12)), with: .color(Color(csHex: 0x13212A)))
            ctx.stroke(Path(ellipseIn: CGRect(x: cx - 6, y: cy - 6, width: 12, height: 12)), with: .color(Color(csHex: 0xFDE047)), lineWidth: 1.6)
            ctx.fill(Path(ellipseIn: CGRect(x: cx - 3, y: cy - 3, width: 6, height: 6)), with: .color(Color(csHex: 0xFDE047)))

            let curTxt = ctx.resolve(Text("当前").font(CSFont.ui(8.5, weight: .bold)).foregroundStyle(CockpitVisualTokens.mapRiderYellow))
            ctx.draw(curTxt, at: CGPoint(x: min(max(cx, 18), w - 18), y: h - 7), anchor: .center)
        }
    }

    // MARK: - Full-Route Expanded View

    private func fullRouteView(cache: SegmentDockTrackCache) -> some View {
        let s = min(max(riderMeters, 0), cache.totalMeters)
        return HStack(spacing: 0) {
            localPlanarMapCanvas(cache: cache, s: s, winStart: 0, winEnd: cache.totalMeters)
                .frame(width: 180)
            Rectangle().fill(CockpitVisualTokens.divider).frame(width: 1)
            VStack(alignment: .leading, spacing: 2) {
                HStack {
                    Text("\(route.title) · 全路线 \(String(format: "%.2f km", cache.totalMeters / 1000.0))")
                        .csFont(.metric(10.5, weight: .bold))
                        .foregroundStyle(CycleStopCockpitColors.ink)
                    Spacer()
                    Text("累计爬升 +\(Int(route.elevationGainMeters.rounded()))m · 均坡 \(CockpitVisualTokens.signedGradeText(route.avgGradePct))")
                        .csFont(.metric(10, weight: .semibold))
                        .foregroundStyle(CycleStopCockpitColors.muted)
                }
                .padding(.horizontal, 10)
                .padding(.top, 6)

                fullRouteElevationCanvas(cache: cache, s: s)
            }
        }
        .cockpitGlassCard(strong: false, radius: CycleStopRadii.lg)
    }

    private func fullRouteElevationCanvas(cache: SegmentDockTrackCache, s: Double) -> some View {
        Canvas { ctx, size in
            let w = size.width
            let h = size.height
            guard w > 30, h > 24, cache.trackElev.count >= 2 else { return }

            let padL: CGFloat = 12
            let padR: CGFloat = 12
            let padTop: CGFloat = 12
            let padBot: CGFloat = 14
            let plotW = max(10, w - padL - padR)
            let plotH = max(10, h - padTop - padBot)
            let bottomY = padTop + plotH

            let sampleCount = min(cache.trackElev.count, 220)
            let minE = cache.minElev
            let spanE = max(12.0, cache.maxElev - minE)

            func xFor(_ d: Double) -> CGFloat {
                padL + CGFloat(min(max(d / max(1, cache.totalMeters), 0), 1)) * plotW
            }
            func yFor(_ elev: Double) -> CGFloat {
                bottomY - CGFloat((elev - minE) / spanE) * plotH
            }

            var ridge = Path()
            for i in 0..<sampleCount {
                let d0 = Double(i) / Double(max(1, sampleCount - 1)) * cache.totalMeters
                let e0 = cache.interpolate(cache.trackElev, at: d0)
                let p0 = CGPoint(x: xFor(d0), y: yFor(e0))
                if i == 0 { ridge.move(to: p0) } else { ridge.addLine(to: p0) }
                if i > 0 {
                    let dPrev = Double(i - 1) / Double(max(1, sampleCount - 1)) * cache.totalMeters
                    let pPrev = CGPoint(x: xFor(dPrev), y: yFor(cache.interpolate(cache.trackElev, at: dPrev)))
                    let color = Color(csHex: ClimbProGradeScale.colorHex(forGradePercent: cache.gradeAt(dPrev)))
                    var band = Path()
                    band.move(to: CGPoint(x: pPrev.x, y: bottomY))
                    band.addLine(to: pPrev)
                    band.addLine(to: p0)
                    band.addLine(to: CGPoint(x: p0.x, y: bottomY))
                    band.closeSubpath()
                    ctx.fill(band, with: .color(color.opacity(d0 <= s ? 0.90 : 0.36)))
                }
            }
            ctx.stroke(ridge, with: .color(Color(csHex: 0xE2E8F0)), lineWidth: 1.5)

            for lm in [cache.startGate, cache.finishGate] {
                let lx = xFor(lm)
                var line = Path()
                line.move(to: CGPoint(x: lx, y: padTop))
                line.addLine(to: CGPoint(x: lx, y: bottomY))
                ctx.stroke(line, with: .color(.white.opacity(0.65)), style: StrokeStyle(lineWidth: 1, dash: [3, 3]))
            }

            let rx = xFor(s)
            let ry = yFor(cache.interpolate(cache.trackElev, at: s))
            var v = Path()
            v.move(to: CGPoint(x: rx, y: padTop))
            v.addLine(to: CGPoint(x: rx, y: bottomY))
            ctx.stroke(v, with: .color(CockpitVisualTokens.goldActive), lineWidth: 1.8)
            ctx.fill(Path(ellipseIn: CGRect(x: rx - 4, y: ry - 4, width: 8, height: 8)), with: .color(CockpitVisualTokens.goldActive))
        }
    }
}
