import CycleStopCore
import SwiftUI

/// Desktop (`NativeHomePage.tsx` / `shell6ch.css`) & Android (`HomeScreen.kt`) 1:1 bottom 7-day
/// liquid-glass schedule anchor strip:
/// - True frosted-glass outer pill (`62pt` compact height) with subtle sheen, crisp border, and soft elevation.
/// - 7 clean, airy left-aligned 2-row editorial tiles (`6pt` spacing, zero crude vertical dividers):
///   - Row 1 (Split Header): Leading `• 今日` (crimson bold) or `M/d` (bold tabular metric) + Trailing weekday (`周五`..`周四`).
///   - Row 2 (Primary Line): Planned workout title (with status dot / green check + load when scheduled), `恢复休息`, or clean `未排课` (no redundant `自由` subtitle).
/// - Today cell elevated with warm `palette.redSoft` fill + crisp `1pt` `palette.redBorder` stroke.
struct CSTodayScheduleStrip: View {
    let days: [SevenDayAnchorItem]
    let onTapCalendar: () -> Void

    @Environment(\.cycleStopPalette) private var palette

    var body: some View {
        Button(action: onTapCalendar) {
            HStack(spacing: 6) {
                ForEach(Array(days.prefix(7))) { day in
                    dayCell(day)
                }
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 6)
            .frame(height: 62)
            .background {
                ZStack {
                    RoundedRectangle(cornerRadius: CycleStopRadii.lg)
                        .fill(.ultraThinMaterial)
                    RoundedRectangle(cornerRadius: CycleStopRadii.lg)
                        .fill(palette.cardGlass.opacity(palette.isDark ? 0.68 : 0.78))
                    RoundedRectangle(cornerRadius: CycleStopRadii.lg)
                        .fill(
                            LinearGradient(
                                stops: [
                                    .init(color: Color.white.opacity(palette.isDark ? 0.06 : 0.36), location: 0.0),
                                    .init(color: Color.clear, location: 0.45)
                                ],
                                startPoint: .top,
                                endPoint: .bottom
                            )
                        )
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.lg))
            .overlay(
                RoundedRectangle(cornerRadius: CycleStopRadii.lg)
                    .stroke(palette.borderStrong, lineWidth: 1)
            )
            .shadow(
                color: Color.black.opacity(palette.isDark ? 0.36 : 0.09),
                radius: 14,
                x: 0,
                y: 4
            )
        }
        .buttonStyle(CSPressableButtonStyle(pressedScale: 0.992))
        .accessibilityLabel("未来 7 日训练排期，点击打开日历")
    }

    private func dayCell(_ day: SevenDayAnchorItem) -> some View {
        let isCompleted = day.allCompleted && day.plannedCount > 0
        let isPlanned = day.plannedCount > 0 && !isCompleted
        let dateHeadLeft = day.isToday ? "今日" : "\(day.month)/\(day.dayOfMonth)"
        let weekdayRight = resolvedWeekdayLabel(for: day)

        let cellFill: Color = {
            if day.isToday {
                return palette.redSoft
            }
            if isCompleted {
                return palette.okSoft.opacity(palette.isDark ? 0.48 : 0.55)
            }
            if isPlanned {
                return palette.card.opacity(palette.isDark ? 0.44 : 0.72)
            }
            return palette.card.opacity(palette.isDark ? 0.16 : 0.38)
        }()

        let cellBorder: Color = {
            if day.isToday {
                return palette.redBorder
            }
            if isCompleted {
                return palette.ok.opacity(0.28)
            }
            if isPlanned {
                return palette.border
            }
            return palette.border.opacity(palette.isDark ? 0.40 : 0.55)
        }()

        return VStack(alignment: .leading, spacing: 5) {
            // Row 1: Split Header (Left: • 今日 / 12/26 · Right: 周五 / 周六)
            HStack(alignment: .firstTextBaseline, spacing: 4) {
                HStack(spacing: 4) {
                    if day.isToday {
                        Circle()
                            .fill(palette.red)
                            .frame(width: 5, height: 5)
                    }
                    Text(dateHeadLeft)
                        .csFont(day.isToday ? .ui(11, weight: .bold) : .metric(11, weight: .bold))
                        .foregroundStyle(day.isToday ? palette.red : palette.ink2)
                        .lineLimit(1)
                }

                Spacer(minLength: 2)

                Text(weekdayRight)
                    .csFont(.ui(10, weight: day.isToday ? .semibold : .medium))
                    .foregroundStyle(day.isToday ? palette.red.opacity(0.78) : palette.ink3)
                    .lineLimit(1)
            }

            // Row 2: Crisp Single Status/Title Row (Workout title + optional load / 恢复休息 / 未排课)
            HStack(alignment: .center, spacing: 5) {
                if isCompleted {
                    CycleStopIcon(.check, size: 10.5, strokeWidth: 2.3, color: palette.ok)
                } else if isPlanned {
                    Circle()
                        .fill(day.isToday ? palette.red : palette.info)
                        .frame(width: 5.5, height: 5.5)
                } else if day.isRestDay {
                    Capsule()
                        .fill(palette.ink4)
                        .frame(width: 8, height: 2.5)
                }

                Text(titleText(for: day))
                    .csFont(.ui(12, weight: (isPlanned || isCompleted) ? .bold : .semibold))
                    .foregroundStyle(
                        (isPlanned || isCompleted)
                            ? palette.ink
                            : (day.isToday ? palette.ink2 : palette.ink3)
                    )
                    .lineLimit(1)
                    .truncationMode(.tail)

                if (isPlanned || isCompleted), day.totalLoad > 0 {
                    Spacer(minLength: 2)
                    Text("负荷 \(day.totalLoad)")
                        .csFont(.metric(10, weight: .bold))
                        .foregroundStyle(isCompleted ? palette.ok : palette.ink3)
                        .lineLimit(1)
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        .padding(.horizontal, 10)
        .padding(.vertical, 7)
        .background(
            RoundedRectangle(cornerRadius: 11)
                .fill(cellFill)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 11)
                .stroke(cellBorder, lineWidth: day.isToday ? 1.1 : 0.75)
        )
    }

    private func titleText(for day: SevenDayAnchorItem) -> String {
        if day.isRestDay { return "恢复休息" }
        if let title = day.primaryTitle?.trimmingCharacters(in: .whitespacesAndNewlines), !title.isEmpty {
            return title
        }
        return "未排课"
    }

    private func resolvedWeekdayLabel(for day: SevenDayAnchorItem) -> String {
        if !day.isToday && day.weekdayLabelZh != "今天" {
            return day.weekdayLabelZh
        }
        let parts = day.dayIso.split(separator: "-")
        if parts.count == 3,
           let year = Int(parts[0]),
           let month = Int(parts[1]),
           let dom = Int(parts[2]) {
            var comps = DateComponents()
            comps.year = year
            comps.month = month
            comps.day = dom
            if let date = Calendar.current.date(from: comps) {
                switch Calendar.current.component(.weekday, from: date) {
                case 2: return "周一"
                case 3: return "周二"
                case 4: return "周三"
                case 5: return "周四"
                case 6: return "周五"
                case 7: return "周六"
                default: return "周日"
                }
            }
        }
        return day.weekdayLabelZh
    }
}
