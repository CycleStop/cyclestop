import CycleStopCore
import SwiftUI

/// Single-pass adaptive scroll container replacing `ViewThatFits(in: .vertical)`.
/// Measures the content's natural height once via `onGeometryChange` so compact sheets
/// hug their content cleanly while taller sheets cap at `maxHeight` and scroll vertically,
/// without duplicating the generic `Content` value type on the 1MB iOS main-thread stack.
///
/// Critically applies a single concrete `.frame(height: resolvedHeight, alignment: .top)`
/// rather than chaining `.frame(maxHeight: maxHeight)` after it — chaining a greedy finite
/// `maxHeight` expands the container to `maxHeight` and vertically centers shorter content,
/// producing large empty voids above and below compact sheets.
private struct AdaptiveSheetScrollContainer<Content: View>: View {
    let maxHeight: CGFloat
    @ViewBuilder let content: () -> Content

    @State private var measuredContentHeight: CGFloat?

    var body: some View {
        let clampedMaxHeight = max(1, maxHeight)
        let resolvedHeight = CGFloat(
            SheetViewportMath.resolveAdaptiveScrollHeight(
                measuredContentHeight: measuredContentHeight.map(Double.init),
                maxHeight: Double(clampedMaxHeight)
            )
        )
        let needsScroll = SheetViewportMath.shouldShowVerticalScrollIndicators(
            measuredContentHeight: measuredContentHeight.map(Double.init),
            maxHeight: Double(clampedMaxHeight)
        )

        ScrollView(.vertical, showsIndicators: needsScroll) {
            content()
                .frame(maxWidth: .infinity, alignment: .topLeading)
                .fixedSize(horizontal: false, vertical: true)
                .onGeometryChange(for: CGFloat.self) { proxy in
                    proxy.size.height
                } action: { newHeight in
                    let clamped = newHeight.isFinite ? newHeight : 0
                    if clamped > 1, abs(clamped - (measuredContentHeight ?? 0)) > 0.5 {
                        if measuredContentHeight == nil {
                            var tx = Transaction()
                            tx.disablesAnimations = true
                            withTransaction(tx) {
                                measuredContentHeight = clamped
                            }
                        } else {
                            measuredContentHeight = clamped
                        }
                    }
                }
        }
        .contentMargins(.vertical, 0, for: .scrollContent)
        .scrollBounceBehavior(.basedOnSize)
        .frame(height: resolvedHeight, alignment: .top)
    }
}

/// Unified CycleStop bottom sheet container driven by `SheetViewportMath` percentage + clamped sizing
/// and 1:1 finger-tracking spring drag-to-dismiss (eliminates ad-hoc modal clipping across 8–13" iPads
/// and compact iPhone widths).
struct CycleStopBottomSheet<Content: View>: View {
    let maxWidth: CGFloat
    let widthFraction: CGFloat
    let maxHeightFraction: Double
    let onBeforeDismiss: (() -> Bool)?
    let onDismiss: () -> Void
    @ViewBuilder let content: (_ budget: SheetHeightBudget, _ requestDismiss: @escaping () -> Void) -> Content

    @Environment(\.cycleStopPalette) private var palette
    @State private var dragOffset: CGFloat = 0
    @State private var presented: Bool = false
    @State private var isDismissing: Bool = false

    init(
        maxWidth: CGFloat = 880,
        widthFraction: CGFloat = 0.92,
        maxHeightFraction: Double = 0.88,
        onBeforeDismiss: (() -> Bool)? = nil,
        onDismiss: @escaping () -> Void,
        @ViewBuilder content: @escaping (_ budget: SheetHeightBudget, _ requestDismiss: @escaping () -> Void) -> Content
    ) {
        self.maxWidth = maxWidth
        self.widthFraction = widthFraction
        self.maxHeightFraction = maxHeightFraction
        self.onBeforeDismiss = onBeforeDismiss
        self.onDismiss = onDismiss
        self.content = content
    }

    init(
        maxWidth: CGFloat = 880,
        widthFraction: CGFloat = 0.92,
        maxHeightFraction: Double = 0.88,
        onDismiss: @escaping () -> Void,
        @ViewBuilder content: @escaping (_ budget: SheetHeightBudget) -> Content
    ) {
        self.maxWidth = maxWidth
        self.widthFraction = widthFraction
        self.maxHeightFraction = maxHeightFraction
        self.onBeforeDismiss = nil
        self.onDismiss = onDismiss
        self.content = { budget, _ in content(budget) }
    }

    var body: some View {
        GeometryReader { proxy in
            let bottomInset = proxy.safeAreaInsets.bottom
            let budget = SheetViewportMath.resolveBottomSheetBudget(
                availableHeight: proxy.size.height + bottomInset,
                bottomSafeInset: bottomInset,
                maxHeightFraction: maxHeightFraction
            )
            let grabberChromeHeight: CGFloat = 18 // 10pt top + 4pt capsule + 4pt bottom
            let scrollMaxHeight = CGFloat(
                SheetViewportMath.resolveScrollableContentMaxHeight(
                    surfaceBudgetHeight: budget.contentMaxHeight,
                    chromeReserve: Double(grabberChromeHeight)
                )
            )
            let sheetWidth = min(proxy.size.width * widthFraction, maxWidth)

            ZStack(alignment: .bottom) {
                palette.overlay
                    .opacity(presented ? 1 : 0)
                    .ignoresSafeArea()
                    .onTapGesture { requestAnimatedDismiss() }

                VStack(spacing: 0) {
                    Capsule()
                        .fill(palette.borderStrong)
                        .frame(width: 40, height: 4)
                        .padding(.top, 10)
                        .padding(.bottom, 4)

                    AdaptiveSheetScrollContainer(maxHeight: scrollMaxHeight) {
                        content(budget, requestAnimatedDismiss)
                    }
                }
                .frame(width: sheetWidth)
                .padding(.bottom, bottomInset)
                .background(palette.card)
                .clipShape(
                    UnevenRoundedRectangle(
                        topLeadingRadius: CycleStopRadii.xl,
                        bottomLeadingRadius: 0,
                        bottomTrailingRadius: 0,
                        topTrailingRadius: CycleStopRadii.xl
                    )
                )
                .overlay(
                    UnevenRoundedRectangle(
                        topLeadingRadius: CycleStopRadii.xl,
                        bottomLeadingRadius: 0,
                        bottomTrailingRadius: 0,
                        topTrailingRadius: CycleStopRadii.xl
                    )
                    .stroke(palette.borderStrong, lineWidth: 1)
                )
                .shadow(color: palette.overlaySoft, radius: 22, y: -4)
                .offset(y: presented ? max(-14, dragOffset) : budget.surfaceMaxHeight + 48)
                .gesture(
                    DragGesture()
                        .onChanged { value in
                            if value.translation.height < 0 {
                                dragOffset = max(-14, value.translation.height * 0.14)
                            } else {
                                dragOffset = value.translation.height
                            }
                        }
                        .onEnded { value in
                            let shouldDismiss = SheetViewportMath.shouldDismissOnDragRelease(
                                offset: value.translation.height,
                                sheetHeight: budget.surfaceMaxHeight,
                                velocityPerSec: value.velocity.height
                            )
                            if shouldDismiss {
                                requestAnimatedDismiss()
                            } else {
                                withAnimation(.spring(response: 0.28, dampingFraction: 0.84)) {
                                    dragOffset = 0
                                }
                            }
                        }
                )
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
            .ignoresSafeArea(.container, edges: .bottom)
        }
        .onAppear {
            isDismissing = false
            withAnimation(.spring(response: 0.30, dampingFraction: 0.88)) {
                presented = true
            }
        }
        .accessibilityAction(.escape) {
            requestAnimatedDismiss()
        }
    }

    private func requestAnimatedDismiss() {
        guard !isDismissing else { return }
        if let onBeforeDismiss, !onBeforeDismiss() {
            withAnimation(.spring(response: 0.28, dampingFraction: 0.84)) {
                dragOffset = 0
            }
            return
        }
        isDismissing = true
        withAnimation(.easeOut(duration: 0.18)) {
            presented = false
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.19) {
            onDismiss()
        }
    }
}

/// Unified CycleStop top pull-down sheet (Today Pulse & BLE Devices) with 1:1 swipe-up dismiss.
struct CycleStopTopSheet<Content: View>: View {
    let maxWidth: CGFloat
    let widthFraction: CGFloat
    let maxHeightFraction: Double
    let onDismiss: () -> Void
    @ViewBuilder let content: (_ requestDismiss: @escaping () -> Void) -> Content

    @Environment(\.cycleStopPalette) private var palette
    @State private var dragOffset: CGFloat = 0
    @State private var presented: Bool = false
    @State private var isDismissing: Bool = false

    init(
        maxWidth: CGFloat = 820,
        widthFraction: CGFloat = 0.84,
        maxHeightFraction: Double = 0.80,
        onDismiss: @escaping () -> Void,
        @ViewBuilder content: @escaping (_ requestDismiss: @escaping () -> Void) -> Content
    ) {
        self.maxWidth = maxWidth
        self.widthFraction = widthFraction
        self.maxHeightFraction = maxHeightFraction
        self.onDismiss = onDismiss
        self.content = content
    }

    init(
        maxWidth: CGFloat = 820,
        widthFraction: CGFloat = 0.84,
        maxHeightFraction: Double = 0.80,
        onDismiss: @escaping () -> Void,
        @ViewBuilder content: @escaping () -> Content
    ) {
        self.maxWidth = maxWidth
        self.widthFraction = widthFraction
        self.maxHeightFraction = maxHeightFraction
        self.onDismiss = onDismiss
        self.content = { _ in content() }
    }

    var body: some View {
        GeometryReader { proxy in
            let topMargin: CGFloat = 10
            let grabberChromeHeight: CGFloat = 16 // 2pt top + 4pt capsule + 10pt bottom
            let maxH = SheetViewportMath.resolveTopSheetMaxHeight(
                availableHeight: proxy.size.height,
                maxHeightFraction: maxHeightFraction
            )
            let scrollMaxHeight = CGFloat(
                SheetViewportMath.resolveScrollableContentMaxHeight(
                    surfaceBudgetHeight: maxH,
                    chromeReserve: Double(topMargin + grabberChromeHeight)
                )
            )
            let sheetWidth = min(proxy.size.width * widthFraction, maxWidth)

            ZStack(alignment: .top) {
                palette.overlay
                    .opacity(presented ? 0.85 : 0)
                    .ignoresSafeArea()
                    .onTapGesture { requestAnimatedDismiss() }

                VStack(spacing: 0) {
                    AdaptiveSheetScrollContainer(maxHeight: scrollMaxHeight) {
                        content(requestAnimatedDismiss)
                    }

                    Capsule()
                        .fill(palette.borderStrong)
                        .frame(width: 36, height: 4)
                        .padding(.top, 2)
                        .padding(.bottom, 10)
                        .contentShape(Rectangle())
                        .onTapGesture { requestAnimatedDismiss() }
                }
                .frame(width: sheetWidth)
                .background(palette.card)
                .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.xl))
                .overlay(
                    RoundedRectangle(cornerRadius: CycleStopRadii.xl)
                        .stroke(palette.borderStrong, lineWidth: 1)
                )
                .shadow(color: palette.overlaySoft, radius: 22, y: 8)
                .padding(.top, topMargin)
                .offset(y: presented ? min(0, dragOffset) : -(maxH + proxy.safeAreaInsets.top + 64))
                .gesture(
                    DragGesture()
                        .onChanged { value in
                            dragOffset = min(0, value.translation.height)
                        }
                        .onEnded { value in
                            if -value.translation.height > maxH * 0.20 || value.velocity.height < -800 {
                                requestAnimatedDismiss()
                            } else {
                                withAnimation(.spring(response: 0.28, dampingFraction: 0.84)) {
                                    dragOffset = 0
                                }
                            }
                        }
                )
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        }
        .onAppear {
            isDismissing = false
            withAnimation(.spring(response: 0.30, dampingFraction: 0.88)) {
                presented = true
            }
        }
        .accessibilityAction(.escape) {
            requestAnimatedDismiss()
        }
    }

    private func requestAnimatedDismiss() {
        guard !isDismissing else { return }
        isDismissing = true
        withAnimation(.easeOut(duration: 0.18)) {
            presented = false
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.19) {
            onDismiss()
        }
    }
}

/// Unified CycleStop centered adaptive modal (Settings, Privacy & Feedback) driven by
/// `SheetViewportMath.resolveCenteredModalMaxHeight`.
struct CycleStopCenteredModal<Content: View>: View {
    let maxWidth: CGFloat
    let widthFraction: CGFloat
    let maxHeightFraction: Double
    let onDismiss: () -> Void
    @ViewBuilder let content: (_ maxHeight: CGFloat, _ requestDismiss: @escaping () -> Void) -> Content

    @Environment(\.cycleStopPalette) private var palette
    @State private var presented: Bool = false
    @State private var isDismissing: Bool = false

    init(
        maxWidth: CGFloat = 760,
        widthFraction: CGFloat = 0.86,
        maxHeightFraction: Double = 0.84,
        onDismiss: @escaping () -> Void,
        @ViewBuilder content: @escaping (_ maxHeight: CGFloat, _ requestDismiss: @escaping () -> Void) -> Content
    ) {
        self.maxWidth = maxWidth
        self.widthFraction = widthFraction
        self.maxHeightFraction = maxHeightFraction
        self.onDismiss = onDismiss
        self.content = content
    }

    var body: some View {
        GeometryReader { proxy in
            let maxH = SheetViewportMath.resolveCenteredModalMaxHeight(
                availableHeight: proxy.size.height,
                maxHeightFraction: maxHeightFraction
            )
            let modalWidth = min(proxy.size.width * widthFraction, maxWidth)

            ZStack {
                palette.overlay
                    .opacity(presented ? 1 : 0)
                    .ignoresSafeArea()
                    .onTapGesture { requestAnimatedDismiss() }

                VStack(spacing: 0) {
                    AdaptiveSheetScrollContainer(maxHeight: maxH) {
                        content(maxH, requestAnimatedDismiss)
                    }
                }
                .frame(width: modalWidth)
                .background(palette.card)
                .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.xl))
                .overlay(
                    RoundedRectangle(cornerRadius: CycleStopRadii.xl)
                        .stroke(palette.borderStrong, lineWidth: 1)
                )
                .shadow(color: palette.overlaySoft, radius: 24, y: 10)
                .padding(.vertical, 12)
                .scaleEffect(presented ? 1.0 : 0.95)
                .opacity(presented ? 1.0 : 0.0)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .onAppear {
            isDismissing = false
            withAnimation(.spring(response: 0.28, dampingFraction: 0.88)) {
                presented = true
            }
        }
        .accessibilityAction(.escape) {
            requestAnimatedDismiss()
        }
    }

    private func requestAnimatedDismiss() {
        guard !isDismissing else { return }
        isDismissing = true
        withAnimation(.easeOut(duration: 0.15)) {
            presented = false
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.16) {
            onDismiss()
        }
    }
}

/// Unified header bar for all CycleStop Bottom / Top / Centered Sheets, enforcing
/// Design v2 `NotoSerifSC` / `Inter` title hierarchy, optional eyebrow/badge, and `44×44pt` close button.
struct CSSheetHeader<Trailing: View>: View {
    let title: String
    var subtitle: String? = nil
    var eyebrow: String? = nil
    var badgeText: String? = nil
    var useEditorialTitle: Bool = false
    let onDismiss: () -> Void
    @ViewBuilder let trailing: () -> Trailing

    @Environment(\.cycleStopPalette) private var palette

    init(
        title: String,
        subtitle: String? = nil,
        eyebrow: String? = nil,
        badgeText: String? = nil,
        useEditorialTitle: Bool = false,
        onDismiss: @escaping () -> Void,
        @ViewBuilder trailing: @escaping () -> Trailing
    ) {
        self.title = title
        self.subtitle = subtitle
        self.eyebrow = eyebrow
        self.badgeText = badgeText
        self.useEditorialTitle = useEditorialTitle
        self.onDismiss = onDismiss
        self.trailing = trailing
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack(alignment: .center, spacing: 10) {
                VStack(alignment: .leading, spacing: 2) {
                    if let eyebrow, !eyebrow.isEmpty {
                        Text(eyebrow)
                            .csFont(.ui(10.5, weight: .bold))
                            .tracking(0.8)
                            .foregroundStyle(palette.ink3)
                    }
                    HStack(spacing: 8) {
                        Text(title)
                            .csFont(useEditorialTitle ? .editorialDisplay(20) : .ui(17, weight: .bold))
                            .foregroundStyle(palette.ink)
                            .lineLimit(1)
                        if let badgeText, !badgeText.isEmpty {
                            CSBadge(text: badgeText, tone: .neutral)
                        }
                    }
                    if let subtitle, !subtitle.isEmpty {
                        Text(subtitle)
                            .csFont(.ui(12, weight: .medium))
                            .foregroundStyle(palette.ink2)
                            .lineLimit(2)
                    }
                }

                Spacer(minLength: 8)

                trailing()

                CSCloseButton(action: onDismiss)
            }
            .padding(.horizontal, 18)
            .padding(.vertical, 10)

            Rectangle()
                .fill(palette.divider)
                .frame(height: 1)
        }
    }
}

extension CSSheetHeader where Trailing == EmptyView {
    init(
        title: String,
        subtitle: String? = nil,
        eyebrow: String? = nil,
        badgeText: String? = nil,
        useEditorialTitle: Bool = false,
        onDismiss: @escaping () -> Void
    ) {
        self.init(
            title: title,
            subtitle: subtitle,
            eyebrow: eyebrow,
            badgeText: badgeText,
            useEditorialTitle: useEditorialTitle,
            onDismiss: onDismiss,
            trailing: { EmptyView() }
        )
    }
}
