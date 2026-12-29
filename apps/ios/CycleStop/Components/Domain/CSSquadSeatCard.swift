import CycleStopCore
import SwiftUI

/// Unified adaptive 6-seat Squad Staging Card (`3×2` grid) with `>= 44pt` `CSStepper` W/kg controls,
/// slot color strip, and crisp host / rider / pacer / empty seat states.
struct CSSquadSeatCard: View {
    let slotIndex: Int
    let entry: SquadSlotEntry
    let riderWeightKg: Double
    let isHost: Bool
    let onAdjustPacerWkg: ((String, Double) -> Void)?
    let onRemovePacer: ((String) -> Void)?
    let onAddPacerAtSlot: (() -> Void)?

    @Environment(\.cycleStopPalette) private var palette

    private var slotAccent: Color {
        Color(csHex: SquadStagingMath.slotColorHexes[slotIndex % SquadStagingMath.slotColorHexes.count])
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            // Top color strip + seat index
            HStack(spacing: 6) {
                Circle()
                    .fill(slotAccent)
                    .frame(width: 8, height: 8)
                Text("席位 \(slotIndex + 1)")
                    .csFont(.metric(10.5, weight: .bold))
                    .foregroundStyle(palette.ink3)
                Spacer()
                seatBadge
            }

            switch entry {
            case .member(_, let member):
                VStack(alignment: .leading, spacing: 4) {
                    Text(member.displayName)
                        .csFont(.ui(14, weight: .bold))
                        .foregroundStyle(palette.ink)
                        .lineLimit(1)
                    Text(member.isReady ? "已就绪 · 等待发车" : "准备中")
                        .csFont(.ui(11.5, weight: .semibold))
                        .foregroundStyle(member.isReady ? palette.ok : palette.ink2)
                }

            case .pacer(_, let pacer):
                let targetW = SquadStagingMath.computePacerWatts(targetWkg: pacer.targetWkg, riderWeightKg: riderWeightKg)
                VStack(alignment: .leading, spacing: 6) {
                    HStack {
                        Text(pacer.name)
                            .csFont(.ui(13.5, weight: .bold))
                            .foregroundStyle(palette.ink)
                            .lineLimit(1)
                        Spacer()
                        if isHost, let onRemovePacer {
                            CSIconButton(
                                icon: .close,
                                accessibilityLabel: "移除配速车手",
                                iconSize: 12,
                                visualSize: 28,
                                surface: .workbenchSubtle,
                                isCircular: true
                            ) {
                                onRemovePacer(pacer.id)
                            }
                        }
                    }

                    Text("目标功率约 \(targetW) W")
                        .csFont(.metric(11, weight: .semibold))
                        .foregroundStyle(palette.ink2)

                    if isHost, let onAdjustPacerWkg {
                        CSStepper(
                            valueText: String(format: "%.1f W/kg", pacer.targetWkg),
                            style: .workbenchCard,
                            canDecrement: pacer.targetWkg > 1.0,
                            canIncrement: pacer.targetWkg < 5.5,
                            valueMinWidth: 68,
                            onStep: { dir in
                                let next = min(max((pacer.targetWkg + Double(dir) * 0.1).roundedToTenth, 1.0), 5.5)
                                onAdjustPacerWkg(pacer.id, next)
                            },
                            onLargeStep: { dir in
                                let next = min(max((pacer.targetWkg + Double(dir) * 0.5).roundedToTenth, 1.0), 5.5)
                                onAdjustPacerWkg(pacer.id, next)
                            }
                        )
                    } else {
                        CSBadge(text: String(format: "%.1f W/kg", pacer.targetWkg), tone: .info)
                    }
                }

            case .empty:
                VStack(alignment: .leading, spacing: 8) {
                    Text("空闲席位")
                        .csFont(.ui(13, weight: .semibold))
                        .foregroundStyle(palette.ink3)
                    if isHost, let onAddPacerAtSlot {
                        CSButton(
                            title: "添加配速手",
                            icon: .plus,
                            variant: .secondary,
                            size: .compact,
                            fullWidth: true,
                            action: onAddPacerAtSlot
                        )
                    } else {
                        Text("等待队友通过房间码加入")
                            .csFont(.ui(11, weight: .medium))
                            .foregroundStyle(palette.ink3)
                    }
                }
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, minHeight: 112, alignment: .topLeading)
        .csCardSurface(entry.isEmptySeat ? .dashed : .solid, radius: CycleStopRadii.lg)
    }

    @ViewBuilder
    private var seatBadge: some View {
        switch entry {
        case .member(_, let m):
            CSBadge(text: m.isHost ? "房主" : "骑手", tone: m.isHost ? .crimson : .ok, fontSize: 9.5)
        case .pacer:
            CSBadge(text: "配速手", tone: .info, fontSize: 9.5)
        case .empty:
            CSBadge(text: "空位", tone: .neutral, fontSize: 9.5)
        }
    }
}

private extension SquadSlotEntry {
    var isEmptySeat: Bool {
        if case .empty = self { return true }
        return false
    }
}

private extension Double {
    var roundedToTenth: Double {
        (self * 10.0).rounded() / 10.0
    }
}
