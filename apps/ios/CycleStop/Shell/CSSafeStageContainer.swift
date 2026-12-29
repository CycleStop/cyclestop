import SwiftUI

private struct CSBottomSafeInsetKey: EnvironmentKey {
    static let defaultValue: CGFloat = 0
}

private struct CSTopSafeInsetKey: EnvironmentKey {
    static let defaultValue: CGFloat = 0
}

extension EnvironmentValues {
    /// Physical bottom Home Indicator safe inset exposed to full-bleed stages so foreground
    /// interactive controls remain unobstructed while hero backgrounds reach the physical bottom edge.
    var csBottomSafeInset: CGFloat {
        get { self[CSBottomSafeInsetKey.self] }
        set { self[CSBottomSafeInsetKey.self] = newValue }
    }

    var csTopSafeInset: CGFloat {
        get { self[CSTopSafeInsetKey.self] }
        set { self[CSTopSafeInsetKey.self] = newValue }
    }
}

/// Dual-layer safe-area container solving the iPadOS Home Indicator bottom white strip defect:
/// - `background`: renders full-bleed all the way to the physical bottom/trailing edges (`.ignoresSafeArea(edges: .bottom)`).
/// - `foreground`: stays inside safe interactive margins with `csBottomSafeInset` / `csTopSafeInset` injected via Environment.
struct CSSafeStageContainer<Background: View, Foreground: View>: View {
    @ViewBuilder let background: () -> Background
    @ViewBuilder let foreground: (_ topSafeInset: CGFloat, _ bottomSafeInset: CGFloat) -> Foreground

    var body: some View {
        GeometryReader { geo in
            let topInset = geo.safeAreaInsets.top
            let bottomInset = geo.safeAreaInsets.bottom

            ZStack {
                background()
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .ignoresSafeArea(edges: .bottom)

                foreground(topInset, bottomInset)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .environment(\.csTopSafeInset, topInset)
                    .environment(\.csBottomSafeInset, bottomInset)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }
}
