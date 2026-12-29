import CycleStopCore
import SwiftUI

/// Community vector emblem for open-source CycleStop iPadOS builds (pure SwiftUI geometry,
/// zero dependency on proprietary brand art or external image assets).
public struct CycleStopBrandMark: View {
    public var size: CGFloat
    @Environment(\.cycleStopPalette) private var palette

    nonisolated public static func assetName(isDark: Bool) -> String {
        if !CycleKitAuthConstants.community { return isDark ? "CycleStopBrandMarkDark" : "CycleStopBrandMark" }
        return isDark ? "CycleStopCommunityMarkDark" : "CycleStopCommunityMark"
    }

    public init(size: CGFloat = 28) {
        self.size = size
    }

    public var body: some View {
        Group {
            if CycleKitAuthConstants.community {
                emblem
            } else {
                Image(Self.assetName(isDark: palette.isDark)).resizable().scaledToFit()
            }
        }
        .frame(width: size, height: size)
        .accessibilityLabel("CycleStop")
    }

    private var emblem: some View {
        ZStack {
            Circle()
                .stroke(palette.red, lineWidth: max(2, size * 0.11))
            Circle()
                .fill(palette.ink)
                .frame(width: size * 0.34, height: size * 0.34)
        }
        .frame(width: size, height: size)
        .accessibilityLabel("CycleStop")
    }
}
