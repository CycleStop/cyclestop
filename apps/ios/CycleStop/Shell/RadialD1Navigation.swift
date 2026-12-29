import CycleStopCore
import SwiftUI
import UIKit

/// Exact bottom-right quarter-pie hit shape so the transparent upper-left triangle passes
/// 100% of clicks through to underlying WebView / SwiftUI cards.
struct QuarterPieShape: Shape {
    func path(in rect: CGRect) -> Path {
        let radius = min(rect.width, rect.height)
        var path = Path()
        path.move(to: CGPoint(x: rect.maxX, y: rect.maxY))
        path.addLine(to: CGPoint(x: rect.maxX - radius, y: rect.maxY))
        path.addArc(
            center: CGPoint(x: rect.maxX, y: rect.maxY),
            radius: radius,
            startAngle: .degrees(180),
            endAngle: .degrees(270),
            clockwise: false
        )
        path.closeSubpath()
        return path
    }
}

/// Z2 physical bottom-right 6-segment bezel arc fan (`D1`), 1:1 with Desktop `RadialChannelNav.tsx`
/// & Android `RadialD1Navigation.kt`, tuned for iPadOS display corner ergonomics:
/// - Idle: unified single-piece `92×92pt` frosted-glass quarter-pie + soft elevation + `1.2pt` outer bezel rim
///   + 6 curved bezel arcs (crimson active arc with soft glow) + integrated active channel icon directly on the glass
///   (zero floating circular button frame or layered card).
/// - Expanded: unified deep charcoal `92×92pt` quarter-pie + corner-anchored radial fan veil + 6 spring-animated
///   `50×50pt` frosted glass icon+label nodes (`216pt` radius, `98°..172°`) + integrated corner status (`× 取消` / `× 收起` / hovered channel).
/// - Fixes `d1Stage` coordinate space placement on the outer full-stage `GeometryReader` so hold-drag hover hit-testing
///   maps accurately across the entire stage with tactile selection haptics.
struct RadialD1Navigation: View {
    let activeChannel: CycleKitChannel
    let hidden: Bool
    let initiallyOpenTap: Bool
    let onSelectChannel: (CycleKitChannel) -> Void
    let onStateChanged: (RadialD1State) -> Void

    @Environment(\.cycleStopPalette) private var palette
    @State private var radialState: RadialD1State = .idle
    @State private var hoveredChannel: CycleKitChannel?
    @State private var dragStartTime: Date?
    @State private var dragStartWasOpenTap: Bool = false

    init(
        activeChannel: CycleKitChannel,
        hidden: Bool,
        initiallyOpenTap: Bool = false,
        onSelectChannel: @escaping (CycleKitChannel) -> Void,
        onStateChanged: @escaping (RadialD1State) -> Void
    ) {
        self.activeChannel = activeChannel
        self.hidden = hidden
        self.initiallyOpenTap = initiallyOpenTap
        self.onSelectChannel = onSelectChannel
        self.onStateChanged = onStateChanged
        _radialState = State(initialValue: initiallyOpenTap ? .openTap : .idle)
    }

    private var isExpanded: Bool {
        radialState != .idle && !hidden
    }

    var body: some View {
        Group {
            if !hidden {
                GeometryReader { proxy in
                    let origin = CGPoint(
                        x: proxy.size.width - RadialD1Geometry.expandedOriginInset,
                        y: proxy.size.height - RadialD1Geometry.expandedOriginInset
                    )

                    ZStack(alignment: .bottomTrailing) {
                        if isExpanded {
                            // Transparent full-stage tap catcher + corner-anchored radial fan veil (Desktop/Android 1:1)
                            Color.black.opacity(0.001)
                                .ignoresSafeArea()
                                .onTapGesture { collapse() }

                            cornerFanVeil
                                .allowsHitTesting(false)
                                .transition(.opacity)

                            // 6-node polar arc fan (`216pt` radius, `50×50pt` frosted glass nodes with vector icon + label)
                            ForEach(Array(RadialD1Geometry.nodeSpecs.enumerated()), id: \.element.channel) { idx, spec in
                                let offset = RadialD1Geometry.nodeCenterOffsetFromOrigin(
                                    angleDeg: spec.angleDeg,
                                    radius: RadialD1Geometry.expandedRadius
                                )
                                let isHighlighted = (hoveredChannel == spec.channel)
                                let isCurrent = (activeChannel == spec.channel)
                                let nodeFg: Color = isHighlighted
                                    ? palette.redInk
                                    : (isCurrent ? palette.anchorInk : palette.ink)
                                let nodeBorder: Color = isHighlighted
                                    ? palette.red
                                    : (isCurrent ? palette.red : palette.borderStrong)

                                Button {
                                    UIImpactFeedbackGenerator(style: .light).impactOccurred()
                                    onSelectChannel(spec.channel)
                                    collapse()
                                } label: {
                                    VStack(spacing: 2) {
                                        CycleStopIcon(
                                            CSIconName.channel(spec.channel),
                                            size: 17,
                                            strokeWidth: (isHighlighted || isCurrent) ? 2.0 : 1.8,
                                            color: nodeFg
                                        )
                                        Text(spec.channel.label)
                                            .csFont(.ui(10, weight: .bold))
                                            .foregroundStyle(nodeFg)
                                            .lineLimit(1)
                                    }
                                    .frame(width: RadialD1Geometry.nodeSize, height: RadialD1Geometry.nodeSize)
                                    .background {
                                        if isHighlighted {
                                            Circle().fill(palette.red)
                                        } else if isCurrent {
                                            Circle().fill(palette.anchor)
                                        } else {
                                            ZStack {
                                                Circle().fill(.ultraThinMaterial)
                                                Circle().fill(palette.cardGlass.opacity(palette.isDark ? 0.68 : 0.80))
                                            }
                                        }
                                    }
                                    .overlay(
                                        Circle().stroke(nodeBorder, lineWidth: (isHighlighted || isCurrent) ? 1.6 : 1.0)
                                    )
                                    .shadow(
                                        color: Color.black.opacity(palette.isDark ? 0.42 : (isHighlighted ? 0.20 : 0.12)),
                                        radius: isHighlighted ? 14 : 9,
                                        x: 0,
                                        y: 4
                                    )
                                    .scaleEffect(isHighlighted ? 1.14 : 1.0)
                                    .animation(
                                        .spring(response: 0.24, dampingFraction: 0.76).delay(Double(idx) * 0.015),
                                        value: isHighlighted
                                    )
                                }
                                .buttonStyle(.plain)
                                .position(x: origin.x + offset.dx, y: origin.y + offset.dy)
                                .transition(.scale(scale: 0.4).combined(with: .opacity))
                            }
                        }

                        // Bottom-right physical corner `92×92pt` frosted-glass quarter-pie bezel trigger + `44×44pt` hub
                        idleBezelTrigger(origin: origin)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomTrailing)
                    .animation(.spring(response: 0.26, dampingFraction: 0.80), value: isExpanded)
                }
                .coordinateSpace(name: "d1Stage")
            }
        }
        .onChange(of: hidden) { _, shouldHide in
            if shouldHide && radialState != .idle {
                collapse()
            }
        }
        .onChange(of: radialState) { _, next in
            onStateChanged(next)
        }
    }

    /// Corner-anchored soft radial fan veil keeping the stage crisp and readable.
    private var cornerFanVeil: some View {
        let veilRadius: CGFloat = CGFloat(RadialD1Geometry.expandedRadius) + 54
        return Circle()
            .fill(
                RadialGradient(
                    stops: [
                        .init(color: palette.bg.opacity(palette.isDark ? 0.88 : 0.86), location: 0.0),
                        .init(color: palette.bg.opacity(palette.isDark ? 0.56 : 0.50), location: 0.62),
                        .init(color: palette.bg.opacity(0.0), location: 1.0)
                    ],
                    center: .center,
                    startRadius: 16,
                    endRadius: veilRadius
                )
            )
            .frame(width: veilRadius * 2, height: veilRadius * 2)
            .offset(x: veilRadius, y: veilRadius)
    }

    private func idleBezelTrigger(origin: CGPoint) -> some View {
        let pieSize = CGFloat(RadialD1Geometry.idlePieSize)
        return ZStack(alignment: .bottomTrailing) {
            // Layer 0: Unified single-piece frosted-glass quarter-pie (transitions to deep charcoal when expanded, 1:1 Android/Desktop)
            Group {
                if isExpanded {
                    QuarterPieShape()
                        .fill(palette.anchor)
                } else {
                    QuarterPieShape()
                        .fill(.ultraThinMaterial)
                        .overlay {
                            QuarterPieShape()
                                .fill(
                                    RadialGradient(
                                        stops: [
                                            .init(color: palette.card.opacity(palette.isDark ? 0.78 : 0.90), location: 0.0),
                                            .init(color: palette.cardGlass.opacity(palette.isDark ? 0.68 : 0.78), location: 0.68),
                                            .init(color: palette.card.opacity(palette.isDark ? 0.82 : 0.94), location: 1.0)
                                        ],
                                        center: .bottomTrailing,
                                        startRadius: 8,
                                        endRadius: pieSize
                                    )
                                )
                        }
                }
            }
            .shadow(
                color: Color.black.opacity(palette.isDark ? 0.45 : 0.14),
                radius: 14,
                x: -3,
                y: -3
            )

            // Layer 1: Precision outer bezel rim + 6 segmented curved channel arcs
            Canvas { ctx, size in
                let center = CGPoint(x: size.width, y: size.height)
                let radius = min(size.width, size.height)

                // Outer precision bezel rim
                var outerRim = Path()
                outerRim.addArc(
                    center: center,
                    radius: radius - 0.75,
                    startAngle: .degrees(180),
                    endAngle: .degrees(270),
                    clockwise: false
                )
                ctx.stroke(
                    outerRim,
                    with: .color(isExpanded ? palette.red : palette.borderStrong),
                    style: StrokeStyle(lineWidth: isExpanded ? 1.5 : 1.15)
                )

                // 6 curved bezel channel segments (`arcRadius = radius - 8.5`)
                let arcRadius = radius - 8.5
                let inactiveArcColor: Color = isExpanded
                    ? palette.anchorInk.opacity(0.28)
                    : palette.ink3.opacity(palette.isDark ? 0.44 : 0.36)
                for seg in RadialD1Geometry.bezelSegments {
                    var arc = Path()
                    arc.addArc(
                        center: center,
                        radius: arcRadius,
                        startAngle: .degrees(seg.clockwiseStartAngleDeg),
                        endAngle: .degrees(seg.clockwiseStartAngleDeg + seg.clockwiseSweepAngleDeg),
                        clockwise: false
                    )
                    let isHighlighted = (hoveredChannel == seg.channel) || (hoveredChannel == nil && seg.channel == activeChannel)
                    if isHighlighted {
                        ctx.stroke(
                            arc,
                            with: .color(palette.red.opacity(palette.isDark || isExpanded ? 0.36 : 0.22)),
                            style: StrokeStyle(lineWidth: 6.0, lineCap: .round)
                        )
                    }
                    ctx.stroke(
                        arc,
                        with: .color(isHighlighted ? palette.red : inactiveArcColor),
                        style: StrokeStyle(lineWidth: isHighlighted ? 3.5 : 2.1, lineCap: .round)
                    )
                }
            }
            .frame(width: pieSize, height: pieSize)

            // Layer 2: Directly integrated icon/status on the quarter-pie surface (zero floating circle frame)
            cornerHubContent
                .frame(width: 40, height: 40)
                .padding(.trailing, 18)
                .padding(.bottom, 18)
                .allowsHitTesting(false)
        }
        .frame(width: pieSize, height: pieSize)
        .scaleEffect(isExpanded ? 1.045 : 1.0, anchor: .bottomTrailing)
        .contentShape(QuarterPieShape())
        .gesture(
            DragGesture(minimumDistance: 0, coordinateSpace: .named("d1Stage"))
                .onChanged { value in
                    if dragStartTime == nil {
                        dragStartTime = Date()
                        dragStartWasOpenTap = (radialState == .openTap)
                        if radialState == .idle {
                            UIImpactFeedbackGenerator(style: .light).impactOccurred()
                            radialState = .holdDrag
                        }
                    }
                    let moved = hypot(value.translation.width, value.translation.height)
                    if moved > RadialD1Geometry.dragThreshold {
                        radialState = .holdDrag
                        let candidate = RadialD1Geometry.resolveHoveredChannel(
                            pointerX: value.location.x,
                            pointerY: value.location.y,
                            originX: origin.x,
                            originY: origin.y
                        )
                        if candidate != hoveredChannel {
                            if candidate != nil {
                                UISelectionFeedbackGenerator().selectionChanged()
                            }
                            hoveredChannel = candidate
                        }
                    }
                }
                .onEnded { value in
                    let elapsedMs = Int64(Date().timeIntervalSince(dragStartTime ?? Date()) * 1000)
                    let moved = hypot(value.translation.width, value.translation.height)
                    let outcome = RadialD1Geometry.resolveReleaseOutcome(
                        wasOpenTap: dragStartWasOpenTap,
                        elapsedMs: elapsedMs,
                        movedPoints: moved,
                        hoveredChannel: hoveredChannel
                    )
                    dragStartTime = nil
                    hoveredChannel = nil
                    radialState = outcome.nextState
                    if let committed = outcome.committedChannel {
                        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
                        onSelectChannel(committed)
                    }
                }
        )
        .accessibilityLabel("快速切换频道")
    }

    @ViewBuilder
    private var cornerHubContent: some View {
        let displayChannel = hoveredChannel ?? activeChannel
        if isExpanded {
            let showClose = hoveredChannel == nil
            VStack(spacing: 2) {
                if showClose {
                    CycleStopIcon(.close, size: 16, strokeWidth: 2.1, color: palette.anchorInk)
                } else {
                    CycleStopIcon(CSIconName.channel(displayChannel), size: 17, strokeWidth: 2.0, color: palette.red)
                }
                Text(
                    hoveredChannel != nil
                        ? displayChannel.label
                        : (radialState == .openTap ? "收起" : "取消")
                )
                .csFont(.ui(9.5, weight: .bold))
                .foregroundStyle(palette.anchorInk)
                .lineLimit(1)
            }
        } else {
            CycleStopIcon(CSIconName.channel(displayChannel), size: 22, strokeWidth: 1.9, color: palette.ink)
        }
    }

    private func collapse() {
        radialState = .idle
        hoveredChannel = nil
        dragStartTime = nil
    }
}
