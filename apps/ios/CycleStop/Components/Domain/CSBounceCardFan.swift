import CycleStopCore
import SwiftUI
import UIKit

/// Descriptor for an overlapping fan card in the Courses Plaza bottom corners
/// (Left 4 dark charcoal special tracks, Right 5 warm light curated collections).
struct CSBounceFanItem: Identifiable, Equatable {
    let id: String
    let num: String
    let title: String
    let count: Int
    let accentHex: UInt32
}

enum CSBounceFanStyle {
    /// Left bottom corner: 4 dark charcoal fan cards (Special training themes).
    case darkSpecial
    /// Right bottom corner: 5 warm ivory/glass fan cards (Curated collections).
    case lightCollection
}

/// Desktop `BounceCards.tsx` 1:1 overlapping spring fan:
/// - 1st tap pops the card upright (`0°`, lifted `-18pt`) and pushes sibling cards horizontally apart.
/// - 2nd tap on the already-popped card opens its L2 course deck.
struct CSBounceCardFan: View {
    let items: [CSBounceFanItem]
    let style: CSBounceFanStyle
    let sectionLabel: String
    @Binding var poppedId: String?
    let onOpenItem: (CSBounceFanItem) -> Void

    @Environment(\.cycleStopPalette) private var palette

    private var poppedIndex: Int? {
        guard let poppedId else { return nil }
        return items.firstIndex(where: { $0.id == poppedId })
    }

    var body: some View {
        VStack(alignment: style == .darkSpecial ? .leading : .trailing, spacing: 6) {
            Text(sectionLabel)
                .csFont(.ui(10, weight: .bold))
                .tracking(0.8)
                .foregroundStyle(palette.ink3)

            ZStack(alignment: style == .darkSpecial ? .bottomLeading : .bottomTrailing) {
                ForEach(Array(items.enumerated()), id: \.element.id) { idx, item in
                    let isPopped = (poppedId == item.id)
                    let baseCount = max(1, items.count)
                    let mid = Double(baseCount - 1) / 2.0
                    let relFromMid = Double(idx) - mid
                    let baseAngle = relFromMid * (style == .darkSpecial ? 6.5 : 5.5)
                    let baseStep: CGFloat = style == .darkSpecial ? 42 : 38

                    let pushOffset: CGFloat = {
                        guard let pIdx = poppedIndex else { return 0 }
                        if idx < pIdx { return -20 }
                        if idx > pIdx { return 20 }
                        return 0
                    }()

                    let xOffset = CGFloat(idx) * baseStep + pushOffset
                    let yOffset: CGFloat = isPopped ? -20 : CGFloat(abs(relFromMid)) * 2.2 - 8

                    fanCardView(item: item, isPopped: isPopped)
                        .contentShape(Rectangle())
                        .onTapGesture {
                            if isPopped {
                                UIImpactFeedbackGenerator(style: .medium).impactOccurred()
                                poppedId = nil
                                onOpenItem(item)
                            } else {
                                UISelectionFeedbackGenerator().selectionChanged()
                                poppedId = item.id
                            }
                        }
                        .rotationEffect(.degrees(isPopped ? 0 : baseAngle), anchor: .bottom)
                        .offset(x: style == .darkSpecial ? xOffset : -CGFloat(baseCount - 1 - idx) * baseStep + pushOffset, y: yOffset)
                        .scaleEffect(isPopped ? 1.07 : 1.0)
                        .zIndex(isPopped ? 50 : Double(idx))
                        .animation(.spring(response: 0.28, dampingFraction: 0.72), value: poppedId)
                }
            }
            .frame(
                width: CGFloat(max(1, items.count - 1)) * (style == .darkSpecial ? 42 : 38) + 92,
                height: 112,
                alignment: style == .darkSpecial ? .bottomLeading : .bottomTrailing
            )
        }
    }

    private func fanCardView(item: CSBounceFanItem, isPopped: Bool) -> some View {
        let accent = Color(csHex: item.accentHex)
        let isDark = (style == .darkSpecial)
        let bg: Color = isDark ? Color(csHex: 0x1A212E) : palette.card
        let fg: Color = isDark ? CycleStopCockpitColors.ink : palette.ink
        let subFg: Color = isDark ? CycleStopCockpitColors.muted : palette.ink2
        let border: Color = isPopped ? accent : (isDark ? Color.white.opacity(0.16) : palette.borderStrong)

        return VStack(alignment: .leading, spacing: 4) {
            Rectangle()
                .fill(accent)
                .frame(height: 3)

            VStack(alignment: .leading, spacing: 3) {
                Text(item.num)
                    .csFont(.metric(9, weight: .heavy))
                    .foregroundStyle(accent)

                Text(item.title)
                    .csFont(.ui(11, weight: .bold))
                    .foregroundStyle(fg)
                    .lineLimit(2)
                    .fixedSize(horizontal: false, vertical: true)

                Spacer(minLength: 2)

                HStack(spacing: 3) {
                    Text("\(item.count) 门")
                        .csFont(.metric(9.5, weight: .semibold))
                        .foregroundStyle(subFg)
                    if isPopped {
                        Spacer()
                        CycleStopIcon(.chevronRight, size: 10, color: accent)
                    }
                }
            }
            .padding(.horizontal, 8)
            .padding(.bottom, 7)
        }
        .frame(width: 84, height: 96)
        .background(bg)
        .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.md))
        .overlay(
            RoundedRectangle(cornerRadius: CycleStopRadii.md)
                .stroke(border, lineWidth: isPopped ? 1.6 : 1)
        )
        .csShadow(isPopped ? .md : .sm)
    }
}
