import CycleStopCore
import SwiftUI

/// Locked Build 904 Option A Native Layer 0.5 3D Loading Cover:
/// 「东方宽银幕 · 画卷破雾推镜」（Cinema Letterbox & Dawn Veil）.
///
/// Strict iron-law invariants (Build 904 + Diana P1-3/P1-4/P2-1):
/// - Zero `<video>` / `AVPlayer`, zero `.ultraThinMaterial` / full-screen blur.
/// - 2.39:1 top/bottom cinema letterbox bars driven purely by GPU `scaleEffect(y:)`.
/// - Dual-track: Official single verified scene still (<= 14 MB) + zero-blur dawn mist;
///   Public (`demo`) mode renders 100% pure procedural SwiftUI Canvas East Asian ink-wash
///   layered mountains + vermilion rising sun (< 4 MB, zero external photos).
/// - Bottom-left foreground typography plate so upper 2.39:1 sky & sun breathe cleanly.
/// - Single canonical overall percentage (strips any embedded per-stage `%` from label).
/// - Zero internal engineering jargon in user-facing text.
/// - 4-stage transition: 0-2s calm veil -> 2-8s hairline `scaleEffect(x:)` -> >8s/cold_heavy
///   route/workout elevation filmstrip -> >=15s highlighted minimal-view escape hatch.
struct CycleKit3dLoadingCoverView: View {
    let sceneId: String
    let sceneName: String
    let routeBriefLine: String?
    let loadState: CycleKit3dViewportLoadState
    let loadingStatus: CycleKit3dLoadingStatus?
    let loadExpectation: CycleKit3dLoadExpectationSignal
    let loadStartedAt: Date
    let trainerConnected: Bool
    let hasRuntimeWarning: Bool
    let escapeLabel: String
    let onEscapeAction: () -> Void
    var packMode: PackBuildMode = .official
    var isOutdoorMode: Bool = true
    var coordinateSeal: String? = nil
    var settingsOpen: Bool = false
    var onReturnToPrep: (() -> Void)? = nil
    var previewElapsedMsOverride: Int? = nil
    var previewProgressOverride: Double? = nil

    @State private var elapsedMs: Int = 0
    @State private var displayProgress: Double = 0.03
    @State private var kenBurnsExpanded: Bool = false

    private var effectiveElapsedMs: Int {
        previewElapsedMsOverride ?? elapsedMs
    }

    private var effectiveDisplayProgress: Double {
        min(max(previewProgressOverride ?? displayProgress, 0.0), 1.0)
    }

    private var machine: CycleKit3dLoadingStateMachineSnapshot {
        CycleKit3dLoadingFoundation.resolveStateMachine(
            elapsedMs: effectiveElapsedMs,
            expectedLoadTier: loadExpectation.expectedLoadTier,
            isReady: false
        )
    }

    private var useOfficialStill: Bool {
        packMode != .demo
    }

    /// P1-3: Strip any embedded per-stage percentage so only ONE canonical overall percentage appears.
    private var cleanStageLabel: String {
        let raw: String = {
            if let detail = loadState.detailMessageZh, !detail.isEmpty { return detail }
            if let label = loadingStatus?.labelZh, !label.isEmpty { return label }
            return loadState.statusHeadlineZh
        }()
        return raw.replacingOccurrences(
            of: #"\s*[·•]\s*\d+%\s*$"#,
            with: "",
            options: .regularExpression
        ).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var eyebrowText: String {
        if !useOfficialStill {
            return "OPEN TRACK · 晨雾山谷"
        }
        return isOutdoorMode ? "OUTDOOR SEGMENT · 山野赛道" : "INDOOR WORKOUT · 结构化课程"
    }

    private var subtitleLine: String {
        if !useOfficialStill {
            return "东方水墨层峦 · 晨光渐启"
        }
        if !trainerConnected || hasRuntimeWarning {
            return "控制栏与安全操作随时可用"
        }
        return isOutdoorMode ? "晨露薄雾微光 · 沿途光影预热中" : "正在准备结构化训练座舱视口"
    }

    private var routeBriefPills: [String] {
        guard let brief = routeBriefLine, !brief.isEmpty else { return [] }
        return brief
            .split(separator: "·")
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
    }

    private var warmupExplanation: String {
        if loadExpectation.cacheWarmth == .cold {
            return "首次进入当前画质与场景，正在为设备编译高清光影缓存，后续进入将显著提速。"
        }
        return "正在完成沿途光影与首帧预热，以确保进入赛道后全程流畅。"
    }

    private var topLeftSeal: String {
        if let seal = coordinateSeal, !seal.isEmpty { return seal }
        if !useOfficialStill { return "OPEN TRACK · VALLEY" }
        return isOutdoorMode ? "30.21°N · 120.11°E" : "CYCLESTOP · STUDIO"
    }

    var body: some View {
        let state = machine
        let showEscape = state.showMinimalEscape || loadState != .loading
        let pct = Int((effectiveDisplayProgress * 100.0).rounded())

        GeometryReader { geo in
            let barH = min(max(geo.size.height * 0.105, 50), 96)

            ZStack {
                // 2.39:1 Stage Backdrop: Official single still OR Public pure procedural East Asian ink mountains
                ZStack {
                    if useOfficialStill {
                        DesignV2AssetImage(
                            subpath: SceneVisualRegistry.sceneArtSubpath(for: sceneId),
                            contentMode: .fill
                        )
                        .frame(width: geo.size.width, height: geo.size.height)
                        .scaleEffect(kenBurnsExpanded ? 1.055 : 1.0)
                        .animation(.easeOut(duration: 12.0), value: kenBurnsExpanded)
                        .clipped()
                    } else {
                        ProceduralInkMountainBackdropView()
                            .frame(width: geo.size.width, height: geo.size.height)
                            .scaleEffect(kenBurnsExpanded ? 1.04 : 1.0)
                            .animation(.easeOut(duration: 12.0), value: kenBurnsExpanded)
                            .clipped()
                    }

                    // Zero-blur directional cinema scrim (darker bottom-left foreground for crisp editorial legibility)
                    LinearGradient(
                        colors: [
                            Color(csHex: 0x080C13).opacity(state.showRouteBriefing ? 0.34 : 0.22),
                            Color(csHex: 0x080C13).opacity(state.showRouteBriefing ? 0.42 : 0.26),
                            Color(csHex: 0x080C13).opacity(state.showRouteBriefing ? 0.84 : 0.72)
                        ],
                        startPoint: .top,
                        endPoint: .bottom
                    )
                }
                .ignoresSafeArea()
                .allowsHitTesting(false)

                // Full-height 2.39:1 Cinema Letterbox Frame
                VStack(spacing: 0) {
                    // Top 2.39:1 Cinema Letterbox Bar
                    HStack {
                        HStack(spacing: 8) {
                            Circle()
                                .fill(Color(csHex: 0xE03A2D))
                                .frame(width: 7, height: 7)
                            Text(topLeftSeal)
                                .csFont(.metric(11, weight: .semibold))
                                .tracking(1.6)
                                .foregroundStyle(Color(csHex: 0xF4F2EC).opacity(0.78))
                        }
                        Spacer()
                        Text(useOfficialStill ? "CINEMA · 2.39:1" : "OPEN TRACK · 2.39:1")
                            .csFont(.metric(11, weight: .semibold))
                            .tracking(1.4)
                            .foregroundStyle(CockpitVisualTokens.goldActive.opacity(0.78))
                    }
                    .padding(.horizontal, 28)
                    .frame(height: barH)
                    .frame(maxWidth: .infinity)
                    .background(Color(csHex: 0x06090F))
                    .overlay(alignment: .bottom) {
                        Rectangle().fill(Color.white.opacity(0.08)).frame(height: 1)
                    }

                    // Middle 2.39:1 Open Stage — P2-1: Bottom-left dark foreground typography plate
                    VStack(alignment: .leading, spacing: 0) {
                        Spacer(minLength: 16)

                        VStack(alignment: .leading, spacing: 8) {
                            Text(eyebrowText)
                                .csFont(.metric(11, weight: .bold))
                                .tracking(1.8)
                                .foregroundStyle(CockpitVisualTokens.goldActive)

                            Text(sceneName)
                                .csFont(.editorialDisplay(geo.size.width >= 960 ? 36 : 28))
                                .foregroundStyle(Color(csHex: 0xF8F6F0))
                                .lineLimit(2)

                            Text(subtitleLine)
                                .csFont(.ui(13.5, weight: .medium))
                                .foregroundStyle(Color(csHex: 0xEBF0F8).opacity(0.86))
                                .lineLimit(2)

                            if !routeBriefPills.isEmpty {
                                HStack(spacing: 8) {
                                    ForEach(routeBriefPills, id: \.self) { pill in
                                        Text(pill)
                                            .csFont(.metric(11.5, weight: .semibold))
                                            .foregroundStyle(Color(csHex: 0xF4F2EC).opacity(0.92))
                                            .padding(.horizontal, 11)
                                            .padding(.vertical, 4)
                                            .background(Color(csHex: 0x080C13).opacity(0.72))
                                            .clipShape(Capsule())
                                            .overlay(Capsule().stroke(Color.white.opacity(0.16), lineWidth: 1))
                                    }
                                }
                                .padding(.top, 2)
                            }
                        }
                        .frame(maxWidth: 620, alignment: .leading)
                        .padding(.horizontal, 32)
                        .padding(.bottom, 22)
                        .opacity(settingsOpen ? 0.14 : 1.0)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomLeading)

                    // Bottom 2.39:1 Cinema Letterbox Bar + Stage 2 Hairline + Stage 3 Filmstrip + Stage 4 Escape
                    VStack(spacing: 0) {
                        if state.showProgressBar {
                            GeometryReader { barGeo in
                                ZStack(alignment: .leading) {
                                    Rectangle().fill(Color.white.opacity(0.10))
                                    LinearGradient(
                                        colors: [CockpitVisualTokens.goldActive, Color(csHex: 0xE03A2D)],
                                        startPoint: .leading,
                                        endPoint: .trailing
                                    )
                                    .frame(width: barGeo.size.width)
                                    .scaleEffect(x: max(0.02, effectiveDisplayProgress), y: 1.0, anchor: .leading)
                                    .animation(.easeOut(duration: 0.18), value: effectiveDisplayProgress)
                                }
                            }
                            .frame(height: 2.5)
                        } else {
                            Rectangle().fill(Color.white.opacity(0.08)).frame(height: 1)
                        }

                        if state.showRouteBriefing {
                            HStack(alignment: .center, spacing: 18) {
                                VStack(alignment: .leading, spacing: 4) {
                                    FilmstripElevationMiniCanvas(isOutdoorMode: isOutdoorMode)
                                        .frame(width: 240, height: 38)
                                    HStack(spacing: 12) {
                                        ForEach(
                                            isOutdoorMode
                                                ? ["S1 林间引道", "S2 发卡爬坡", "S3 山脊冲刺", "S4 终点门"]
                                                : ["Z2 热身", "Z4 阈值", "Z2 恢复", "Z4 巡航"],
                                            id: \.self
                                        ) { tag in
                                            Text(tag)
                                                .csFont(.ui(10, weight: .medium))
                                                .foregroundStyle(CycleStopCockpitColors.muted)
                                        }
                                    }
                                }

                                VStack(alignment: .leading, spacing: 3) {
                                    Text(isOutdoorMode ? "赛前路线预热胶片条 · 正在预热" : "赛前课程预热胶片条 · 正在预热")
                                        .csFont(.ui(12, weight: .bold))
                                        .foregroundStyle(CockpitVisualTokens.goldActive)
                                    Text(warmupExplanation)
                                        .csFont(.ui(11.5, weight: .medium))
                                        .foregroundStyle(CycleStopCockpitColors.muted)
                                        .lineLimit(2)
                                }
                                Spacer(minLength: 8)
                            }
                            .padding(.horizontal, 28)
                            .padding(.top, 12)
                            .padding(.bottom, 6)
                            .opacity(settingsOpen ? 0.14 : 1.0)
                        }

                        HStack(spacing: 12) {
                            if state.showProgressBar {
                                Text(cleanStageLabel)
                                    .csFont(.ui(12.5, weight: .semibold))
                                    .foregroundStyle(Color(csHex: 0xF4F2EC).opacity(0.92))
                                    .lineLimit(1)
                                Text("\(pct)%")
                                    .csFont(.metric(12.5, weight: .bold))
                                    .monospacedDigit()
                                    .foregroundStyle(CockpitVisualTokens.goldActive)
                            } else {
                                Text("画卷破雾 · 正在准备起点视口")
                                    .csFont(.ui(12.5, weight: .semibold))
                                    .foregroundStyle(Color(csHex: 0xF4F2EC).opacity(0.84))
                            }

                            Spacer(minLength: 8)

                            if state.showProgressBar || showEscape {
                                Text(String(format: "已预热 %.1fs", Double(effectiveElapsedMs) / 1000.0))
                                    .csFont(.metric(11.5, weight: .medium))
                                    .monospacedDigit()
                                    .foregroundStyle(CycleStopCockpitColors.muted)
                            }

                            if showEscape, let onReturnToPrep {
                                Button(action: onReturnToPrep) {
                                    Text("返回准备页")
                                        .csFont(.ui(12, weight: .bold))
                                        .foregroundStyle(Color(csHex: 0xF4F2EC))
                                        .padding(.horizontal, 14)
                                        .frame(minHeight: CSSpacing.minTouchTarget)
                                        .background(Color.white.opacity(0.08))
                                        .clipShape(Capsule())
                                        .overlay(Capsule().stroke(Color.white.opacity(0.18), lineWidth: 1))
                                }
                                .buttonStyle(CSPressableButtonStyle())
                            }

                            if showEscape {
                                Button(action: onEscapeAction) {
                                    HStack(spacing: 6) {
                                        CycleStopIcon(.viewMinimal, size: 14, color: Color(csHex: 0x101622))
                                        Text(escapeLabel)
                                            .csFont(.ui(12.5, weight: .bold))
                                            .foregroundStyle(Color(csHex: 0x101622))
                                    }
                                    .padding(.horizontal, 16)
                                    .frame(minHeight: CSSpacing.minTouchTarget)
                                    .background(CockpitVisualTokens.goldActive)
                                    .clipShape(Capsule())
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(CSPressableButtonStyle())
                                .accessibilityLabel(escapeLabel)
                            }
                        }
                        .padding(.horizontal, 28)
                        .frame(minHeight: max(barH, 58))
                    }
                    .frame(maxWidth: .infinity)
                    .background(Color(csHex: 0x06090F))
                }
            }
        }
        .onAppear {
            kenBurnsExpanded = true
        }
        .onChange(of: loadingStatus) { _, next in
            if let next {
                displayProgress = max(displayProgress, next.overallProgress)
            }
        }
        .task(id: loadStartedAt) {
            guard previewElapsedMsOverride == nil else { return }
            elapsedMs = max(0, Int(Date().timeIntervalSince(loadStartedAt) * 1000))
            displayProgress = max(0.03, loadingStatus?.overallProgress ?? 0.03)
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(100))
                guard !Task.isCancelled else { break }
                elapsedMs = max(0, Int(Date().timeIntervalSince(loadStartedAt) * 1000))
                displayProgress = CycleKit3dLoadingFoundation.stepAsymptoticDisplayProgress(
                    currentDisplay: displayProgress,
                    realStatus: loadingStatus,
                    isReady: false
                )
            }
        }
    }
}

/// Public-First 100% pure procedural SwiftUI Canvas East Asian ink-wash mountain layers + vermilion rising sun (< 4 MB, 0 photos).
private struct ProceduralInkMountainBackdropView: View {
    var body: some View {
        Canvas { ctx, size in
            let w = size.width
            let h = size.height

            let skyGrad = Gradient(colors: [
                Color(csHex: 0x121C2C),
                Color(csHex: 0x1D2C3F),
                Color(csHex: 0x2A3848),
                Color(csHex: 0x0C121B)
            ])
            ctx.fill(
                Path(CGRect(origin: .zero, size: size)),
                with: .linearGradient(skyGrad, startPoint: .zero, endPoint: CGPoint(x: 0, y: h))
            )

            // Vermilion Rising Sun Disc & subtle gold halo
            let sunCenter = CGPoint(x: w * 0.74, y: h * 0.34)
            let sunR = min(w, h) * 0.072
            let haloGrad = Gradient(colors: [
                Color(csHex: 0xE03A2D).opacity(0.28),
                Color(csHex: 0xF3B664).opacity(0.10),
                Color.clear
            ])
            ctx.fill(
                Path(ellipseIn: CGRect(x: sunCenter.x - sunR * 3.2, y: sunCenter.y - sunR * 3.2, width: sunR * 6.4, height: sunR * 6.4)),
                with: .radialGradient(haloGrad, center: sunCenter, startRadius: sunR * 0.5, endRadius: sunR * 3.2)
            )
            ctx.fill(
                Path(ellipseIn: CGRect(x: sunCenter.x - sunR, y: sunCenter.y - sunR, width: sunR * 2, height: sunR * 2)),
                with: .color(Color(csHex: 0xD93829).opacity(0.90))
            )
            ctx.stroke(
                Path(ellipseIn: CGRect(x: sunCenter.x - sunR * 1.38, y: sunCenter.y - sunR * 1.38, width: sunR * 2.76, height: sunR * 2.76)),
                with: .color(Color(csHex: 0xFFE39A).opacity(0.18)),
                lineWidth: 1.5
            )

            // Distant ink ridge
            var far = Path()
            far.move(to: CGPoint(x: 0, y: h * 0.58))
            far.addQuadCurve(to: CGPoint(x: w * 0.28, y: h * 0.52), control: CGPoint(x: w * 0.14, y: h * 0.45))
            far.addQuadCurve(to: CGPoint(x: w * 0.62, y: h * 0.49), control: CGPoint(x: w * 0.46, y: h * 0.57))
            far.addQuadCurve(to: CGPoint(x: w, y: h * 0.50), control: CGPoint(x: w * 0.82, y: h * 0.41))
            far.addLine(to: CGPoint(x: w, y: h))
            far.addLine(to: CGPoint(x: 0, y: h))
            far.closeSubpath()
            ctx.fill(far, with: .color(Color(csHex: 0x253548).opacity(0.90)))

            // Mid-ground terraced ridge
            var mid = Path()
            mid.move(to: CGPoint(x: 0, y: h * 0.67))
            mid.addQuadCurve(to: CGPoint(x: w * 0.36, y: h * 0.62), control: CGPoint(x: w * 0.18, y: h * 0.55))
            mid.addQuadCurve(to: CGPoint(x: w * 0.74, y: h * 0.58), control: CGPoint(x: w * 0.56, y: h * 0.68))
            mid.addQuadCurve(to: CGPoint(x: w, y: h * 0.60), control: CGPoint(x: w * 0.88, y: h * 0.54))
            mid.addLine(to: CGPoint(x: w, y: h))
            mid.addLine(to: CGPoint(x: 0, y: h))
            mid.closeSubpath()
            ctx.fill(mid, with: .color(Color(csHex: 0x172230).opacity(0.95)))

            // Foreground mountain & dashed winding road hint
            var near = Path()
            near.move(to: CGPoint(x: 0, y: h * 0.77))
            near.addQuadCurve(to: CGPoint(x: w * 0.48, y: h * 0.73), control: CGPoint(x: w * 0.24, y: h * 0.68))
            near.addQuadCurve(to: CGPoint(x: w, y: h * 0.72), control: CGPoint(x: w * 0.76, y: h * 0.78))
            near.addLine(to: CGPoint(x: w, y: h))
            near.addLine(to: CGPoint(x: 0, y: h))
            near.closeSubpath()
            ctx.fill(near, with: .color(Color(csHex: 0x0E1520)))

            var road = Path()
            road.move(to: CGPoint(x: w * 0.12, y: h * 0.86))
            road.addCurve(
                to: CGPoint(x: w * 0.82, y: h * 0.61),
                control1: CGPoint(x: w * 0.36, y: h * 0.79),
                control2: CGPoint(x: w * 0.60, y: h * 0.71)
            )
            ctx.stroke(
                road,
                with: .color(Color(csHex: 0xFFE39A).opacity(0.28)),
                style: StrokeStyle(lineWidth: 2, dash: [6, 8])
            )
        }
    }
}

private struct FilmstripElevationMiniCanvas: View {
    let isOutdoorMode: Bool

    var body: some View {
        Canvas { ctx, size in
            let w = size.width
            let h = size.height
            if isOutdoorMode {
                var line = Path()
                line.move(to: CGPoint(x: 0, y: h * 0.90))
                line.addLine(to: CGPoint(x: w * 0.18, y: h * 0.80))
                line.addLine(to: CGPoint(x: w * 0.40, y: h * 0.62))
                line.addLine(to: CGPoint(x: w * 0.68, y: h * 0.36))
                line.addLine(to: CGPoint(x: w, y: h * 0.14))

                var fill = line
                fill.addLine(to: CGPoint(x: w, y: h))
                fill.addLine(to: CGPoint(x: 0, y: h))
                fill.closeSubpath()

                let grad = Gradient(colors: [
                    Color(csHex: 0x22A86B),
                    Color(csHex: 0xE5B217),
                    Color(csHex: 0xF06D2F),
                    Color(csHex: 0xE03A2D)
                ])
                ctx.fill(fill, with: .linearGradient(grad, startPoint: .zero, endPoint: CGPoint(x: w, y: 0)))
                ctx.opacity = 0.25
                ctx.stroke(line, with: .linearGradient(grad, startPoint: .zero, endPoint: CGPoint(x: w, y: 0)), style: StrokeStyle(lineWidth: 2.4, lineCap: .round, lineJoin: .round))
            } else {
                let bars: [(CGFloat, UInt32)] = [
                    (0.35, 0x2B90D9), (0.50, 0x22A86B), (0.82, 0xE5B217),
                    (0.35, 0x2B90D9), (0.88, 0xF06D2F), (0.42, 0x22A86B)
                ]
                let gap: CGFloat = 4
                let bw = (w - gap * CGFloat(bars.count - 1)) / CGFloat(bars.count)
                for (i, item) in bars.enumerated() {
                    let bh = h * item.0
                    let rect = CGRect(x: CGFloat(i) * (bw + gap), y: h - bh, width: bw, height: bh)
                    ctx.fill(Path(roundedRect: rect, cornerRadius: 3), with: .color(Color(csHex: item.1).opacity(0.84)))
                }
            }
        }
    }
}
