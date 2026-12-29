import CycleStopCore
import SwiftUI

/// Desktop & Android 1:1 4-card Editorial KPI Grid + secondary telemetry row for Ride Result Settlement.
/// Uses `CSFont.metric` tabular numerals and strictly enforces `负荷 <数值>` copy redline.
struct CSRideResultKpiGrid: View {
    let summary: RideResultSummary

    @Environment(\.cycleStopPalette) private var palette

    var body: some View {
        VStack(spacing: 10) {
            // Primary 4-Card KPI Row
            HStack(spacing: 10) {
                kpiTile(
                    label: "骑行时长",
                    value: SegmentsCatalogModel.formatDurationClock(summary.durationSeconds),
                    unit: nil,
                    accent: palette.ink
                )
                kpiTile(
                    label: "总里程",
                    value: String(format: "%.2f", summary.distanceMeters / 1000.0),
                    unit: "km",
                    accent: palette.ink
                )
                kpiTile(
                    label: "累计爬升",
                    value: "+\(Int(summary.totalAscentMeters.rounded()))",
                    unit: "m",
                    accent: palette.ink
                )
                kpiTile(
                    label: "训练负荷",
                    value: "负荷 \(summary.estimatedLoad)",
                    unit: nil,
                    accent: palette.red
                )
            }

            // Secondary Telemetry Row (Avg Power / Standard Power / Peak Power / Avg HR / Avg Cadence)
            HStack(spacing: 12) {
                secondaryMetric(label: "平均功率", value: summary.avgPowerWatts > 0 ? "\(summary.avgPowerWatts) W" : "—")
                divider
                secondaryMetric(label: "标准功率", value: summary.normalizedPowerWatts > 0 ? "\(summary.normalizedPowerWatts) W" : "—")
                divider
                secondaryMetric(label: "峰值功率", value: summary.peakPowerWatts > 0 ? "\(summary.peakPowerWatts) W" : "—")
                divider
                secondaryMetric(label: "平均心率", value: summary.avgHeartRateBpm > 0 ? "\(summary.avgHeartRateBpm) bpm" : "—")
                divider
                secondaryMetric(label: "平均踏频", value: summary.avgCadenceRpm > 0 ? "\(summary.avgCadenceRpm) rpm" : "—")
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .csCardSurface(.subtle, radius: CycleStopRadii.md)
        }
    }

    private func kpiTile(label: String, value: String, unit: String?, accent: Color) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(label)
                .csFont(.ui(11, weight: .semibold))
                .foregroundStyle(palette.ink3)

            HStack(alignment: .firstTextBaseline, spacing: 3) {
                Text(value)
                    .csFont(.metric(24, weight: .heavy))
                    .foregroundStyle(accent)
                    .lineLimit(1)
                    .minimumScaleFactor(0.72)
                if let unit {
                    Text(unit)
                        .csFont(.ui(11.5, weight: .semibold))
                        .foregroundStyle(palette.ink2)
                }
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .csCardSurface(.solid, radius: CycleStopRadii.lg)
    }

    private func secondaryMetric(label: String, value: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label)
                .csFont(.ui(10, weight: .semibold))
                .foregroundStyle(palette.ink3)
            Text(value)
                .csFont(.metric(13, weight: .bold))
                .foregroundStyle(palette.ink)
                .lineLimit(1)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var divider: some View {
        Rectangle()
            .fill(palette.divider)
            .frame(width: 1, height: 26)
    }
}
