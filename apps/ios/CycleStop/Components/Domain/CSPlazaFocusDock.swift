import CycleStopCore
import SwiftUI

/// Desktop Courses Plaza bottom-center focus dock:
/// - `3pt` active series accent top bar.
/// - 5 equal-width `V1–V5` progression ladder tiles (tap launches directly into LaunchPreparationSheet).
/// - Centered pagination dots + "查看完整系列" entry button.
struct CSPlazaFocusDock: View {
    let theme: PlazaThemeItem
    let ladder: PlazaLadderResult?
    let totalThemes: Int
    let activeThemeIndex: Int
    let onSelectThemeIndex: (Int) -> Void
    let onOpenDeck: () -> Void
    let onSelectWorkout: (CatalogWorkout) -> Void

    @Environment(\.cycleStopPalette) private var palette

    private var accentColor: Color { Color(csHex: theme.accentHex) }

    private var ladderItems: [PlazaWorkout] {
        ladder?.ladder ?? []
    }

    var body: some View {
        VStack(spacing: 0) {
            Rectangle()
                .fill(accentColor)
                .frame(height: 3)

            VStack(spacing: 10) {
                // Header Row
                HStack(alignment: .center, spacing: 8) {
                    Text(theme.num)
                        .csFont(.metric(11, weight: .heavy))
                        .foregroundStyle(accentColor)
                    Text(theme.name)
                        .csFont(.ui(14, weight: .bold))
                        .foregroundStyle(palette.ink)
                        .lineLimit(1)
                    CSBadge(text: "\(theme.count) 门课", tone: .neutral)
                    Spacer()
                    Button(action: onOpenDeck) {
                        HStack(spacing: 4) {
                            Text("查看完整系列")
                                .csFont(.ui(11.5, weight: .bold))
                            CycleStopIcon(.chevronRight, size: 12, color: accentColor)
                        }
                        .foregroundStyle(accentColor)
                        .padding(.horizontal, 10)
                        .frame(minHeight: 32)
                    }
                    .buttonStyle(CSPressableButtonStyle())
                }

                // 5 Equal-Width V1–V5 Ladder Tiles
                if !ladderItems.isEmpty {
                    HStack(spacing: 8) {
                        ForEach(Array(ladderItems.prefix(5).enumerated()), id: \.element.id) { idx, item in
                            Button {
                                onSelectWorkout(item.raw)
                            } label: {
                                VStack(alignment: .leading, spacing: 4) {
                                    HStack {
                                        Text("V\(idx + 1)")
                                            .csFont(.metric(10, weight: .heavy))
                                            .foregroundStyle(accentColor)
                                        Spacer()
                                        Text("\(max(1, item.durationSeconds / 60))m")
                                            .csFont(.metric(10, weight: .semibold))
                                            .foregroundStyle(palette.ink3)
                                    }

                                    Text(item.displayName)
                                        .csFont(.ui(11.5, weight: .bold))
                                        .foregroundStyle(palette.ink)
                                        .lineLimit(1)

                                    Text("负荷 \(item.loadPoints)")
                                        .csFont(.metric(10, weight: .semibold))
                                        .foregroundStyle(palette.ink2)
                                }
                                .padding(.horizontal, 9)
                                .padding(.vertical, 8)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .background(palette.subtle)
                                .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.sm))
                                .overlay(
                                    RoundedRectangle(cornerRadius: CycleStopRadii.sm)
                                        .stroke(palette.border, lineWidth: 1)
                                )
                            }
                            .buttonStyle(CSPressableButtonStyle())
                        }
                    }
                } else {
                    Text("点击「查看完整系列」浏览该主题全部课程")
                        .csFont(.ui(12, weight: .medium))
                        .foregroundStyle(palette.ink2)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.vertical, 6)
                }

                // Centered Pagination Dots
                if totalThemes > 1 {
                    HStack(spacing: 6) {
                        ForEach(0..<totalThemes, id: \.self) { idx in
                            let selected = (idx == activeThemeIndex)
                            Button {
                                onSelectThemeIndex(idx)
                            } label: {
                                Capsule()
                                    .fill(selected ? accentColor : palette.borderStrong)
                                    .frame(width: selected ? 18 : 6, height: 6)
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    .padding(.top, 2)
                }
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
        }
        .csCardSurface(.glass, radius: CycleStopRadii.lg)
        .csShadow(.md)
    }
}
