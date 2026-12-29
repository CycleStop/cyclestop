import CycleStopCore
import SwiftUI

// MARK: - Course Header Capsule (Top-Left, Standard Workout Mode)

struct CourseHeaderCapsule: View {
    let title: String
    let elapsedSeconds: Int
    let totalDurationSeconds: Int
    let stepRemainingSeconds: Int?
    let lapIndex: Int
    let lapAvgPowerW: Double?
    let lapAvgHrBpm: Double?
    let loadPoints: Double
    let isWaitingForMotion: Bool
    var capsuleWidth: CGFloat = 236

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .center, spacing: 6) {
                Text(title)
                    .csFont(.ui(13.5, weight: .bold))
                    .foregroundStyle(CycleStopCockpitColors.ink)
                    .lineLimit(1)
                Spacer(minLength: 4)
                CSLoadBadge(load: Int(loadPoints.rounded()), cockpitStyle: true)
            }

            HStack(spacing: 10) {
                HStack(spacing: 3) {
                    Text("已骑")
                        .foregroundStyle(CycleStopCockpitColors.muted)
                    Text(SegmentsCatalogModel.formatDurationClock(elapsedSeconds))
                        .fontWeight(.bold)
                        .foregroundStyle(CycleStopCockpitColors.ink)
                    Text("/ \(SegmentsCatalogModel.formatDurationClock(totalDurationSeconds))")
                        .foregroundStyle(CycleStopCockpitColors.muted)
                }

                if let stepRem = stepRemainingSeconds {
                    HStack(spacing: 3) {
                        Text("阶段剩余")
                            .foregroundStyle(CycleStopCockpitColors.muted)
                        Text(SegmentsCatalogModel.formatDurationClock(stepRem))
                            .fontWeight(.bold)
                            .foregroundStyle(CockpitVisualTokens.goldActive)
                    }
                }
            }
            .csFont(.metric(11, weight: .medium))
            .lineLimit(1)
            .minimumScaleFactor(0.84)

            HStack(spacing: 5) {
                Text("LAP \(max(1, lapIndex))")
                    .foregroundStyle(CycleStopCockpitColors.muted)
                Text("·")
                    .foregroundStyle(CycleStopCockpitColors.muted)
                Text("均功 \(lapAvgPowerW.map { "\(Int($0.rounded())) W" } ?? "— W")")
                    .foregroundStyle(CycleStopCockpitColors.ink)
                Text("·")
                    .foregroundStyle(CycleStopCockpitColors.muted)
                let hrColor = lapAvgHrBpm.map { CycleStopZones.hrColor(forBpm: Int($0.rounded())) } ?? CycleStopCockpitColors.muted
                CycleStopIcon(.heartFilled, size: 9.5, color: hrColor)
                Text(lapAvgHrBpm.map { "\(Int($0.rounded()))" } ?? "—")
                    .foregroundStyle(hrColor)
            }
            .csFont(.metric(10.5, weight: .semibold))
            .lineLimit(1)
            .minimumScaleFactor(0.84)

            if isWaitingForMotion {
                HStack(spacing: 5) {
                    CycleStopIcon(.trainer, size: 11, color: CockpitVisualTokens.goldActive)
                    Text("开始踩踏自动计时")
                        .csFont(.ui(11, weight: .bold))
                }
                .foregroundStyle(CockpitVisualTokens.goldActive)
                .padding(.horizontal, 8)
                .padding(.vertical, 3)
                .background(CockpitVisualTokens.goldActiveBg)
                .clipShape(Capsule())
                .overlay(Capsule().stroke(CockpitVisualTokens.goldActiveBorder, lineWidth: 1))
                .padding(.top, 2)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 9)
        .frame(width: capsuleWidth, alignment: .leading)
        .csCockpitSurface(.lightGlass, radius: CycleStopRadii.md)
    }
}

// MARK: - Segment Header Capsule (Top-Center, Standard Segment SIM Mode)

struct SegmentHeaderCapsule: View {
    let segmentName: String
    let route: CatalogRoute?
    let telemetry: ParsedTelemetryDelta
    let elapsedSeconds: Int
    let completedEfforts: [SegmentCompletedEffortSummary]
    let nextSegmentName: String?
    let controlsBlocked: Bool
    let onEnterSegment: () -> Void

    private var effectivePhase: String {
        let raw = telemetry.lapPhase.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if !raw.isEmpty { return raw }
        if let route {
            let s = telemetry.routeSMeters > 0 ? telemetry.routeSMeters : telemetry.distanceM
            if s < route.segmentStartMeters { return "lead_in" }
            if s <= route.segmentEndMeters { return "in_segment" }
            if route.hasTurnaround && s < route.totalTrackMeters - 30 { return "descent" }
            return "cooldown"
        }
        return "in_segment"
    }

    private var isClimbing: Bool { effectivePhase == "in_segment" }

    private var activeEffortNumber: Int {
        max(1, completedEfforts.count + (effectivePhase == "descent" || effectivePhase == "cooldown" ? 0 : 1))
    }

    private var progressFraction: Double {
        guard let route else { return 0 }
        switch effectivePhase {
        case "warmup":
            return 0
        case "lead_in":
            let startM = max(1, route.segmentStartMeters)
            let distToStart = telemetry.distanceToStartM ?? max(0, startM - telemetry.routeSMeters)
            return min(max(1.0 - distToStart / startM, 0), 1)
        case "in_segment":
            let segLen = max(1, route.segmentEndMeters - route.segmentStartMeters)
            let covered = telemetry.segmentCoveredM > 0
                ? telemetry.segmentCoveredM
                : max(0, (telemetry.routeSMeters > 0 ? telemetry.routeSMeters : telemetry.distanceM) - route.segmentStartMeters)
            return min(max(covered / segLen, 0), 1)
        case "descent":
            let descLen = max(1, route.totalTrackMeters - route.segmentEndMeters)
            let rem = telemetry.distanceToTurnaroundM ?? max(0, route.totalTrackMeters - telemetry.routeSMeters)
            return min(max(1.0 - rem / descLen, 0), 1)
        case "turnaround":
            return min(max(telemetry.turnaroundProgress ?? 0, 0), 1)
        case "cooldown":
            return 1.0
        default:
            return 0
        }
    }

    private var lastEffort: SegmentCompletedEffortSummary? {
        completedEfforts.last
    }

    var body: some View {
        let isFinishHighlight = (effectivePhase == "cooldown" || (effectivePhase == "descent" && lastEffort != nil))
        let displayDistance = telemetry.lapDistanceM > 0 ? telemetry.lapDistanceM : telemetry.distanceM
        let displayTimer = isClimbing
            ? (telemetry.segmentTimerS > 0 ? telemetry.segmentTimerS : Double(elapsedSeconds))
            : (telemetry.lapTimerS > 0 ? telemetry.lapTimerS : Double(elapsedSeconds))
        let displayAvgPower = (isClimbing ? telemetry.segmentAvgPowerW : nil) ?? telemetry.lapAvgPowerW
        let displayAvgHr = (isClimbing ? telemetry.segmentAvgHrBpm : nil) ?? telemetry.lapAvgHrBpm
        let displayAvgSpeed = telemetry.lapAvgSpeedKmh ?? (telemetry.speedMps > 0 ? telemetry.speedKmh : nil)
        let displayAscent = telemetry.lapAscentM > 0 ? telemetry.lapAscentM : telemetry.totalAscentM

        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                Text("LAP \(max(1, telemetry.lapIndex))")
                    .csFont(.metric(10.5, weight: .heavy))
                    .foregroundStyle(CockpitVisualTokens.goldActive)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 3)
                    .background(CockpitVisualTokens.goldActiveBg)
                    .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.xs))
                    .overlay(RoundedRectangle(cornerRadius: CycleStopRadii.xs).stroke(CockpitVisualTokens.goldActiveBorder, lineWidth: 1))

                Text(segmentName)
                    .csFont(.ui(14, weight: .bold))
                    .foregroundStyle(CycleStopCockpitColors.ink)
                    .lineLimit(1)

                if (route?.hasTurnaround ?? false) && (!completedEfforts.isEmpty || activeEffortNumber > 1) {
                    CSBadge(text: "第 \(activeEffortNumber) 趟", tone: .cockpitCyan)
                }

                Spacer(minLength: 6)

                phaseStatusView
            }

            if effectivePhase == "descent", let last = lastEffort {
                HStack(spacing: 6) {
                    Text("FINISH · 第 \(last.effortIndex) 趟锁定 \(CockpitVisualTokens.formatSegmentClock(last.timerSeconds, decimal: true))")
                        .csFont(.metric(11.5, weight: .bold))
                        .foregroundStyle(CycleStopCockpitColors.green)
                    Text("均功 \(last.avgPowerWatts.map { "\($0) W" } ?? "— W") ·")
                        .csFont(.metric(11, weight: .medium))
                        .foregroundStyle(CycleStopCockpitColors.muted)
                    CycleStopIcon(.heartFilled, size: 9.5, color: CycleStopCockpitColors.muted)
                    Text("\(last.avgHeartRateBpm.map(String.init) ?? "—") · VAM \(Int(last.vamMPerH.rounded())) m/h")
                        .csFont(.metric(11, weight: .medium))
                        .foregroundStyle(CycleStopCockpitColors.muted)
                        .lineLimit(1)
                }
            }

            CSProgressBar(
                progress: progressFraction,
                tint: isFinishHighlight ? CycleStopCockpitColors.green : CockpitVisualTokens.goldActive,
                height: 4,
                cockpitStyle: true
            )

            HStack(spacing: 8) {
                statCell(
                    label: isClimbing ? "赛段用时" : "本圈用时",
                    value: CockpitVisualTokens.formatSegmentClock(displayTimer, decimal: true),
                    tint: CycleStopCockpitColors.ink
                )
                statCell(
                    label: "本圈距离",
                    value: displayDistance >= 1000
                        ? String(format: "%.2f km", displayDistance / 1000.0)
                        : "\(Int(displayDistance.rounded())) m",
                    tint: CycleStopCockpitColors.ink
                )
                statCell(
                    label: "本圈均功",
                    value: displayAvgPower.map { "\(Int($0.rounded())) W" } ?? "— W",
                    tint: CockpitVisualTokens.goldActive
                )
                hrStatCell(avgHr: displayAvgHr)
                statCell(
                    label: isClimbing
                        ? "均速 \(displayAvgSpeed.map { String(format: "%.1f", $0) } ?? "—") km/h"
                        : "均速 · +\(Int(displayAscent.rounded())) m",
                    value: isClimbing
                        ? "\(Int(telemetry.vamMPerH.rounded())) m/h"
                        : "\(displayAvgSpeed.map { String(format: "%.1f", $0) } ?? "—") km/h",
                    tint: CycleStopCockpitColors.cyan
                )
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 9)
        .csCockpitSurface(
            .lightGlass,
            radius: CycleStopRadii.md,
            borderColor: isFinishHighlight ? CycleStopCockpitColors.green.opacity(0.55) : CockpitVisualTokens.borderSoft
        )
    }

    @ViewBuilder
    private var phaseStatusView: some View {
        switch effectivePhase {
        case "warmup":
            HStack(spacing: 8) {
                Text("赛前热身 · 0% 平路")
                    .csFont(.ui(11, weight: .semibold))
                    .foregroundStyle(CycleStopCockpitColors.muted)
                Button(action: onEnterSegment) {
                    Text("进入赛段引道 (200m)")
                        .csFont(.ui(12, weight: .bold))
                        .foregroundStyle(CockpitVisualTokens.goldActive)
                        .padding(.horizontal, 12)
                        .frame(minHeight: CSSpacing.minTouchTarget)
                        .background(CockpitVisualTokens.goldActiveBg)
                        .clipShape(Capsule())
                        .overlay(Capsule().stroke(CockpitVisualTokens.goldActiveBorder, lineWidth: 1))
                }
                .buttonStyle(CSPressableButtonStyle())
                .disabled(controlsBlocked)
            }
        case "lead_in":
            let dist = Int(ceil(max(0, telemetry.distanceToStartM ?? max(0, (route?.segmentStartMeters ?? 200) - telemetry.routeSMeters))))
            HStack(spacing: 6) {
                Text("距起点门 \(dist) m")
                    .csFont(.metric(11.5, weight: .bold))
                    .foregroundStyle(CockpitVisualTokens.goldActive)
                if let last = lastEffort {
                    Text("· 上趟 \(CockpitVisualTokens.formatSegmentClock(last.timerSeconds, decimal: true))")
                        .csFont(.metric(11, weight: .semibold))
                        .foregroundStyle(CycleStopCockpitColors.muted)
                }
            }
        case "in_segment":
            let rem = Int(ceil(max(0, telemetry.segmentRemainingM ?? max(0, (route?.segmentEndMeters ?? 0) - telemetry.routeSMeters))))
            HStack(spacing: 6) {
                Text("距终点 \(rem) m")
                    .csFont(.metric(11.5, weight: .bold))
                    .foregroundStyle(CycleStopCockpitColors.ink)
                CSBadge(
                    text: telemetry.cleanEffort ? "纯净挑战" : "非纯净",
                    tone: telemetry.cleanEffort ? .cockpitGreen : .cockpitGold,
                    fontSize: 10
                )
            }
        case "descent":
            let rem = Int(ceil(max(0, telemetry.distanceToTurnaroundM ?? max(0, (route?.totalTrackMeters ?? 0) - telemetry.routeSMeters))))
            Text("距坡底掉头 \(rem) m")
                .csFont(.metric(11.5, weight: .bold))
                .foregroundStyle(CycleStopCockpitColors.cyan)
        case "turnaround":
            HStack(spacing: 4) {
                CycleStopIcon(.rotateCcw, size: 12, color: CockpitVisualTokens.goldActive)
                Text("坡底掉头中 · 即将进入 \(nextSegmentName ?? "下一趟")")
                    .csFont(.ui(11.5, weight: .bold))
                    .foregroundStyle(CockpitVisualTokens.goldActive)
                    .lineLimit(1)
            }
        case "cooldown":
            HStack(spacing: 6) {
                if let last = lastEffort {
                    Text("FINISH · 成绩已锁定 \(CockpitVisualTokens.formatSegmentClock(last.timerSeconds, decimal: true))")
                        .csFont(.metric(11.5, weight: .bold))
                        .foregroundStyle(CycleStopCockpitColors.green)
                    CSBadge(
                        text: last.cleanEffort ? "纯净完赛" : "非纯净",
                        tone: last.cleanEffort ? .cockpitGreen : .cockpitGold,
                        fontSize: 10
                    )
                } else {
                    Text("FINISH · 赛段已完成")
                        .csFont(.ui(11.5, weight: .bold))
                        .foregroundStyle(CycleStopCockpitColors.green)
                }
            }
        default:
            Text("赛段进行中")
                .csFont(.ui(11, weight: .semibold))
                .foregroundStyle(CycleStopCockpitColors.muted)
        }
    }

    private func hrStatCell(avgHr: Double?) -> some View {
        let tint = avgHr.map { CycleStopZones.hrColor(forBpm: Int($0.rounded())) } ?? CycleStopCockpitColors.muted
        return VStack(alignment: .leading, spacing: 1) {
            Text("本圈均心率")
                .csFont(.ui(9.5, weight: .medium))
                .foregroundStyle(CycleStopCockpitColors.muted)
                .lineLimit(1)
            HStack(spacing: 3) {
                CycleStopIcon(.heartFilled, size: 11, color: tint)
                Text(avgHr.map { "\(Int($0.rounded()))" } ?? "—")
                    .csFont(.metric(13.5, weight: .bold))
                    .foregroundStyle(tint)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func statCell(label: String, value: String, tint: Color) -> some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(label)
                .csFont(.ui(9.5, weight: .medium))
                .foregroundStyle(CycleStopCockpitColors.muted)
                .lineLimit(1)
            Text(value)
                .csFont(.metric(13.5, weight: .bold))
                .foregroundStyle(tint)
                .lineLimit(1)
                .minimumScaleFactor(0.8)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

// MARK: - Diana Delta Spec v2 §1.2 Minimal Mode Compact Status Capsule (`h: 34–36pt`)

struct MinimalCockpitStatusCapsule: View {
    let isSegmentSim: Bool
    let title: String
    let elapsedSeconds: Int
    let totalDurationSeconds: Int
    let stepRemainingSeconds: Int?
    let segmentDistanceText: String?
    let segmentTimerSeconds: Double
    let isAutoMinimalNarrow: Bool

    var body: some View {
        HStack(spacing: 10) {
            if isSegmentSim {
                Text(title)
                    .csFont(.ui(12, weight: .bold))
                    .foregroundStyle(CycleStopCockpitColors.ink)
                    .lineLimit(1)
                if let dist = segmentDistanceText {
                    Text("·")
                        .foregroundStyle(CycleStopCockpitColors.muted)
                    Text(dist)
                        .csFont(.metric(12, weight: .bold))
                        .foregroundStyle(CockpitVisualTokens.goldActive)
                }
                Text("·")
                    .foregroundStyle(CycleStopCockpitColors.muted)
                Text("本圈 \(CockpitVisualTokens.formatSegmentClock(segmentTimerSeconds, decimal: false))")
                    .csFont(.metric(12, weight: .semibold))
                    .foregroundStyle(CycleStopCockpitColors.ink)
            } else {
                if let rem = stepRemainingSeconds {
                    HStack(spacing: 4) {
                        Text("阶段剩余")
                            .foregroundStyle(CycleStopCockpitColors.muted)
                        Text(SegmentsCatalogModel.formatDurationClock(rem))
                            .foregroundStyle(CockpitVisualTokens.goldActive)
                            .fontWeight(.bold)
                    }
                    Text("·")
                        .foregroundStyle(CycleStopCockpitColors.muted)
                }
                HStack(spacing: 4) {
                    Text("已骑")
                        .foregroundStyle(CycleStopCockpitColors.muted)
                    Text(SegmentsCatalogModel.formatDurationClock(elapsedSeconds))
                        .foregroundStyle(CycleStopCockpitColors.ink)
                        .fontWeight(.bold)
                    Text("/ \(SegmentsCatalogModel.formatDurationClock(totalDurationSeconds))")
                        .foregroundStyle(CycleStopCockpitColors.muted)
                }
            }

            if isAutoMinimalNarrow {
                CSBadge(text: "窄分屏极简", tone: .cockpitGold, fontSize: 9.5)
            }
        }
        .csFont(.metric(12, weight: .medium))
        .lineLimit(1)
        .padding(.horizontal, 14)
        .frame(height: 35)
        .csCockpitSurface(.lightGlass, radius: CycleStopRadii.pill)
    }
}

// MARK: - Diana Delta Spec v2 §1.2 Minimal Mode Ultra-Thin Workout Progress Strip (`h: 7pt`)

struct MinimalWorkoutProgressStrip: View {
    let steps: [CatalogWorkoutStep]
    let progressFraction: Double

    var body: some View {
        GeometryReader { geo in
            let w = geo.size.width
            let h = geo.size.height
            let totalDuration = max(1.0, steps.reduce(0.0) { $0 + Double(max(1, $1.durationSeconds)) })
            let clamped = min(max(progressFraction, 0), 1)

            ZStack(alignment: .leading) {
                // 7-zone flat color blocks (zero header / zero Zx text)
                Canvas { ctx, size in
                    var cursorX: CGFloat = 0
                    for step in steps {
                        let frac = CGFloat(Double(max(1, step.durationSeconds)) / totalDuration)
                        let segW = max(2, frac * size.width - 1.5)
                        let ratio = step.rampStartFraction != nil && step.rampEndFraction != nil
                            ? ((step.rampStartFraction! + step.rampEndFraction!) / 2.0)
                            : step.targetPowerFraction
                        let zoneColor = CycleStopZones.zone(forFtpRatio: ratio).color
                        let rect = CGRect(x: cursorX, y: 0, width: segW, height: size.height)
                        let ridden = (cursorX + segW * 0.5) <= CGFloat(clamped) * size.width
                        ctx.fill(
                            Path(roundedRect: rect, cornerRadius: 2),
                            with: .color(zoneColor.opacity(ridden ? 0.92 : 0.42))
                        )
                        cursorX += frac * size.width
                    }
                }

                // Warm Gold `#FFE39A` vertical playhead
                RoundedRectangle(cornerRadius: 1.5)
                    .fill(CockpitVisualTokens.goldActive)
                    .frame(width: 2.5, height: h + 4)
                    .offset(x: max(0, min(w - 2.5, w * CGFloat(clamped) - 1.25)))
            }
        }
        .frame(height: 7)
        .padding(.horizontal, 4)
        .padding(.vertical, 3)
        .background(CockpitVisualTokens.glassLight)
        .clipShape(Capsule())
    }
}
