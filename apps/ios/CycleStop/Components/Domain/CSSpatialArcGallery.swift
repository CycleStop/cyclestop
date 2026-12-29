import CycleStopCore
import SwiftUI
import UIKit

/// Chronometer radial tick dial rendered behind the Spatial Arc Gallery (`Courses` & `Segments`).
/// Conforms to `Equatable` so 120Hz horizontal drag gestures on cards never re-rasterize the 72-tick backdrop.
struct CSChronometerDialBackdrop: View, Equatable {
    let activeAccent: Color
    var tickCount: Int = 72
    var isDarkTheme: Bool = false

    nonisolated static func == (lhs: CSChronometerDialBackdrop, rhs: CSChronometerDialBackdrop) -> Bool {
        lhs.activeAccent == rhs.activeAccent
            && lhs.tickCount == rhs.tickCount
            && lhs.isDarkTheme == rhs.isDarkTheme
    }

    @Environment(\.cycleStopPalette) private var palette

    var body: some View {
        Canvas { ctx, size in
            let cx = size.width * 0.5
            let radius = max(size.width * 0.62, 520)
            let cy = size.height * 0.16 + radius

            // Soft radial accent aura
            let auraCenter = CGPoint(x: cx, y: size.height * 0.44)
            let auraR = min(size.width, size.height) * 0.62
            ctx.fill(
                Path(ellipseIn: CGRect(x: auraCenter.x - auraR, y: auraCenter.y - auraR, width: auraR * 2, height: auraR * 2)),
                with: .radialGradient(
                    Gradient(stops: [
                        .init(color: activeAccent.opacity(0.14), location: 0.0),
                        .init(color: activeAccent.opacity(0.04), location: 0.52),
                        .init(color: activeAccent.opacity(0.0), location: 1.0)
                    ]),
                    center: auraCenter,
                    startRadius: 10,
                    endRadius: auraR
                )
            )

            // Outer chronometer ring
            var ring = Path()
            ring.addArc(
                center: CGPoint(x: cx, y: cy),
                radius: radius,
                startAngle: .degrees(236),
                endAngle: .degrees(304),
                clockwise: false
            )
            ctx.stroke(ring, with: .color(palette.borderStrong.opacity(0.65)), lineWidth: 1)

            // Precision ticks along arc
            let startDeg = 238.0
            let endDeg = 302.0
            for i in 0...tickCount {
                let frac = Double(i) / Double(tickCount)
                let deg = startDeg + (endDeg - startDeg) * frac
                let rad = deg * .pi / 180.0
                let isMajor = (i % 6 == 0)
                let innerR = radius - (isMajor ? 10 : 5)
                let outerR = radius + (isMajor ? 2 : 0)

                var tick = Path()
                tick.move(to: CGPoint(x: cx + CGFloat(cos(rad)) * innerR, y: cy + CGFloat(sin(rad)) * innerR))
                tick.addLine(to: CGPoint(x: cx + CGFloat(cos(rad)) * outerR, y: cy + CGFloat(sin(rad)) * outerR))
                ctx.stroke(
                    tick,
                    with: .color(isMajor ? palette.ink3.opacity(0.55) : palette.borderStrong.opacity(0.5)),
                    lineWidth: isMajor ? 1.4 : 1.0
                )
            }
        }
        .allowsHitTesting(false)
    }
}

/// Reusable 3D spatial arc gallery (`rotationZ` + `rotation3DEffect Y` + velocity-projected spring snap
/// + 36pt frosted arrow buttons + `.clipped()` safe boundary) shared by Courses Plaza & Segments Worlds.
struct CSSpatialArcGallery<Item: Identifiable & Equatable, CardContent: View>: View {
    let items: [Item]
    @Binding var activeIndex: Int
    var cardWidth: CGFloat = 232
    var cardHeight: CGFloat = 290
    var horizontalStep: CGFloat = 212
    var showArrows: Bool = true
    var accentColor: ((Item) -> Color)? = nil
    var onTapActiveItem: ((Item) -> Void)? = nil
    @ViewBuilder let cardContent: (_ item: Item, _ isCenter: Bool, _ distanceFromCenter: Double) -> CardContent

    @Environment(\.cycleStopPalette) private var palette
    @State private var dragDeltaCards: Double = 0

    private var safeIndex: Int {
        guard !items.isEmpty else { return 0 }
        return min(max(activeIndex, 0), items.count - 1)
    }

    private var activeAccent: Color {
        guard !items.isEmpty else { return palette.red }
        return accentColor?(items[safeIndex]) ?? palette.red
    }

    var body: some View {
        GeometryReader { geo in
            let centerIndex = Double(safeIndex) + dragDeltaCards

            ZStack {
                CSChronometerDialBackdrop(
                    activeAccent: activeAccent,
                    isDarkTheme: palette.isDark
                )
                .equatable()

                // Visible cards sorted back-to-front by distance from center
                ForEach(visibleIndices(around: centerIndex), id: \.self) { idx in
                    let rel = Double(idx) - centerIndex
                    let absRel = abs(rel)
                    let isCenter = idx == safeIndex && abs(dragDeltaCards) < 0.22
                    let scale = max(0.76, 1.0 - absRel * 0.115)
                    let xOffset = CGFloat(rel) * horizontalStep * CGFloat(max(0.84, 1.0 - absRel * 0.05))
                    let yArcDrop = CGFloat(rel * rel) * 16.0
                    let zTiltDeg = rel * 4.5
                    let yPerspDeg = max(-24.0, min(24.0, -rel * 11.0))
                    let cardOpacity = max(0.18, 1.0 - absRel * 0.28)

                    cardContent(items[idx], isCenter, rel)
                        .frame(width: cardWidth, height: cardHeight)
                        .contentShape(Rectangle())
                        .onTapGesture {
                            if idx == safeIndex {
                                UIImpactFeedbackGenerator(style: .light).impactOccurred()
                                onTapActiveItem?(items[idx])
                            } else {
                                UISelectionFeedbackGenerator().selectionChanged()
                                withAnimation(.spring(response: 0.34, dampingFraction: 0.82)) {
                                    activeIndex = idx
                                }
                            }
                        }
                        .scaleEffect(scale)
                        .rotationEffect(.degrees(zTiltDeg))
                        .rotation3DEffect(.degrees(yPerspDeg), axis: (x: 0, y: 1, z: 0), perspective: 0.45)
                        .offset(x: xOffset, y: yArcDrop)
                        .opacity(cardOpacity)
                        .zIndex(100.0 - absRel * 10.0)
                }

                // Left / Right frosted 36pt navigation arrows (inside 44pt touch targets)
                if showArrows && items.count > 1 {
                    HStack {
                        CSIconButton(
                            icon: .chevronLeft,
                            accessibilityLabel: "上一项",
                            iconSize: 16,
                            visualSize: 36,
                            surface: .workbenchGlass,
                            isCircular: true,
                            isDisabled: safeIndex <= 0
                        ) {
                            stepIndex(by: -1)
                        }

                        Spacer()

                        CSIconButton(
                            icon: .chevronRight,
                            accessibilityLabel: "下一项",
                            iconSize: 16,
                            visualSize: 36,
                            surface: .workbenchGlass,
                            isCircular: true,
                            isDisabled: safeIndex >= items.count - 1
                        ) {
                            stepIndex(by: 1)
                        }
                    }
                    .padding(.horizontal, 12)
                    .zIndex(200)
                }
            }
            .frame(width: geo.size.width, height: geo.size.height)
            .contentShape(Rectangle())
            .simultaneousGesture(
                DragGesture(minimumDistance: 16)
                    .onChanged { value in
                        let rawDelta = -Double(value.translation.width / max(120, horizontalStep))
                        // Rubber-band at edges
                        let projected = Double(safeIndex) + rawDelta
                        if projected < 0 {
                            dragDeltaCards = -Double(safeIndex) + (projected * 0.28)
                        } else if projected > Double(max(0, items.count - 1)) {
                            let over = projected - Double(max(0, items.count - 1))
                            dragDeltaCards = Double(max(0, items.count - 1) - safeIndex) + over * 0.28
                        } else {
                            dragDeltaCards = rawDelta
                        }
                    }
                    .onEnded { value in
                        let velocityCards = -Double(value.velocity.width / max(320, horizontalStep * 3.2))
                        let target = Int((Double(safeIndex) + dragDeltaCards + velocityCards * 0.32).rounded())
                        let clamped = min(max(target, 0), max(0, items.count - 1))
                        if clamped != safeIndex {
                            UISelectionFeedbackGenerator().selectionChanged()
                        }
                        withAnimation(.spring(response: 0.34, dampingFraction: 0.82)) {
                            activeIndex = clamped
                            dragDeltaCards = 0
                        }
                    }
            )
            .clipped()
        }
    }

    private func visibleIndices(around center: Double) -> [Int] {
        guard !items.isEmpty else { return [] }
        let lo = max(0, Int(floor(center)) - 3)
        let hi = min(items.count - 1, Int(ceil(center)) + 3)
        guard lo <= hi else { return [] }
        return Array(lo...hi)
    }

    private func stepIndex(by delta: Int) {
        let next = min(max(safeIndex + delta, 0), max(0, items.count - 1))
        guard next != safeIndex else { return }
        UISelectionFeedbackGenerator().selectionChanged()
        withAnimation(.spring(response: 0.34, dampingFraction: 0.82)) {
            activeIndex = next
        }
    }
}
