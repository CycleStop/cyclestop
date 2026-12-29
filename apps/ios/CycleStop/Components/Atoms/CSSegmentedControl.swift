import SwiftUI

/// Unified segmented control for both Workbench (`.workbenchPill`, `.workbenchBox`) and 3D Ride Cockpit (`.cockpitGold`).
struct CSSegmentedOption<Value: Hashable>: Identifiable {
    let value: Value
    let title: String
    var icon: CSIconName? = nil
    var disabled: Bool = false

    var id: Value { value }
}

enum CSSegmentedStyle {
    /// Pill capsule switch (Courses Gallery/Catalog, Sheet Tabs).
    case workbenchPill
    /// Rounded-rect control (Launch ERG | FreeRide, Settings options).
    case workbenchBox
    /// Always-Dark cockpit warm-gold active switch (ERG | FreeRide, SIM 控阻 | 自由骑, 3D Quality).
    case cockpitGold
}

struct CSSegmentedControl<Value: Hashable>: View {
    let options: [CSSegmentedOption<Value>]
    @Binding var selection: Value
    var style: CSSegmentedStyle = .workbenchPill
    var equalWidth: Bool = false
    var onSelect: ((Value) -> Void)? = nil

    @Environment(\.cycleStopPalette) private var palette

    var body: some View {
        HStack(spacing: style == .cockpitGold ? 4 : 3) {
            ForEach(options) { opt in
                let selected = (opt.value == selection)
                Button {
                    guard !opt.disabled else { return }
                    if selection != opt.value {
                        withAnimation(.easeInOut(duration: 0.14)) {
                            selection = opt.value
                        }
                        onSelect?(opt.value)
                    }
                } label: {
                    HStack(spacing: 5) {
                        if let icon = opt.icon {
                            CycleStopIcon(icon, size: 13.5, color: itemForeground(selected: selected))
                        }
                        Text(opt.title)
                            .csFont(.ui(style == .cockpitGold ? 12 : 12.5, weight: .bold))
                            .lineLimit(1)
                    }
                    .foregroundStyle(itemForeground(selected: selected))
                    .padding(.horizontal, style == .workbenchPill ? 12 : 11)
                    .frame(maxWidth: equalWidth ? .infinity : nil)
                    .frame(minWidth: style == .cockpitGold ? 60 : 50, minHeight: itemVisualHeight)
                    .background(itemBackground(selected: selected))
                    .clipShape(itemShape)
                    .overlay(
                        itemShape.stroke(itemBorder(selected: selected), lineWidth: itemBorder(selected: selected) == .clear ? 0 : 1)
                    )
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(opt.disabled)
                .opacity(opt.disabled ? 0.42 : 1.0)
                .accessibilityAddTraits(selected ? .isSelected : [])
            }
        }
        .padding(3)
        .background(containerBackground)
        .clipShape(containerShape)
        .overlay(containerShape.stroke(containerBorder, lineWidth: 1))
    }

    private var itemVisualHeight: CGFloat {
        switch style {
        case .workbenchPill: return 32
        case .workbenchBox: return 36
        case .cockpitGold: return 40
        }
    }

    private var containerShape: AnyShape {
        switch style {
        case .workbenchPill: return AnyShape(Capsule())
        case .workbenchBox, .cockpitGold: return AnyShape(RoundedRectangle(cornerRadius: CycleStopRadii.md))
        }
    }

    private var itemShape: AnyShape {
        switch style {
        case .workbenchPill: return AnyShape(Capsule())
        case .workbenchBox, .cockpitGold: return AnyShape(RoundedRectangle(cornerRadius: CycleStopRadii.sm))
        }
    }

    private var containerBackground: Color {
        switch style {
        case .workbenchPill: return palette.cardGlass
        case .workbenchBox: return palette.subtle
        case .cockpitGold: return CockpitVisualTokens.glassStrong
        }
    }

    private var containerBorder: Color {
        switch style {
        case .workbenchPill: return palette.borderStrong
        case .workbenchBox: return palette.border
        case .cockpitGold: return CockpitVisualTokens.borderSoft
        }
    }

    private func itemForeground(selected: Bool) -> Color {
        switch style {
        case .workbenchPill:
            return selected ? palette.anchorInk : palette.ink2
        case .workbenchBox:
            return selected ? palette.ink : palette.ink2
        case .cockpitGold:
            return selected ? CockpitVisualTokens.goldActive : CycleStopCockpitColors.muted
        }
    }

    private func itemBackground(selected: Bool) -> Color {
        guard selected else { return style == .cockpitGold ? Color.white.opacity(0.03) : Color.clear }
        switch style {
        case .workbenchPill: return palette.anchor
        case .workbenchBox: return palette.card
        case .cockpitGold: return CockpitVisualTokens.goldActiveBg
        }
    }

    private func itemBorder(selected: Bool) -> Color {
        switch style {
        case .workbenchPill: return Color.clear
        case .workbenchBox: return selected ? palette.borderStrong : Color.clear
        case .cockpitGold: return selected ? CockpitVisualTokens.goldActiveBorder : Color.clear
        }
    }
}
