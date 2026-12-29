import CycleStopCore
import SwiftUI

/// Shared top-right quiet glass status pills (`30pt` visual height inside `44pt` touch targets)
/// matching Desktop & Android headers 1:1. Uses unified `CycleStopIcon` & `CSFont.metric`
/// and strictly enforces `负荷 <数值>` copy redline.
struct TopRightLightPills: View {
    let todaySnapshot: TodayStatusSnapshot?
    let isAuthenticated: Bool
    let effectiveFtpWatts: Int
    let trainerConnected: Bool
    let hrConnected: Bool
    let isFakeTrainerActive: Bool
    let onOpenPulseTab: () -> Void
    let onOpenDevicesTab: () -> Void

    @Environment(\.cycleStopPalette) private var palette

    private var statusDotColor: Color {
        guard isAuthenticated else { return palette.off }
        switch todaySnapshot?.statusTone {
        case "warn": return palette.warnDot
        case "ok": return palette.okDot
        default: return palette.off
        }
    }

    private var statusSummaryText: String {
        if isAuthenticated, let snap = todaySnapshot {
            let tsb = snap.formatTsbValue(asPercent: false)
            return "\(snap.statusLabel) \(tsb) ｜ 已骑 负荷 \(snap.todayRiddenLoad) · 待练 负荷 \(snap.todayPlannedRemainingLoad)"
        }
        return "离线可骑 ｜ FTP \(effectiveFtpWatts)W"
    }

    var body: some View {
        HStack(spacing: CSSpacing.xs) {
            Button(action: onOpenPulseTab) {
                HStack(spacing: 6) {
                    Circle()
                        .fill(statusDotColor)
                        .frame(width: 7, height: 7)
                    Text(statusSummaryText)
                        .csFont(.metric(11.5, weight: .semibold))
                        .foregroundStyle(palette.ink)
                        .lineLimit(1)
                }
                .padding(.horizontal, 11)
                .frame(height: 30)
                .background(palette.cardGlass)
                .clipShape(Capsule())
                .overlay(Capsule().stroke(palette.borderStrong, lineWidth: 1))
                .csShadow(.sm)
                .frame(minWidth: CSSpacing.minTouchTarget, minHeight: CSSpacing.minTouchTarget)
                .background(Color.black.opacity(0.001))
                .contentShape(Rectangle())
            }
            .buttonStyle(CSPressableButtonStyle(pressedScale: 0.97))
            .accessibilityLabel("今日状态")

            Button(action: onOpenDevicesTab) {
                HStack(spacing: 8) {
                    hardwareSlot(
                        icon: .trainer,
                        connected: trainerConnected,
                        simulated: isFakeTrainerActive
                    )
                    hardwareSlot(
                        icon: .heartFilled,
                        connected: hrConnected,
                        simulated: isFakeTrainerActive
                    )
                }
                .padding(.horizontal, 10)
                .frame(height: 30)
                .background(palette.cardGlass)
                .clipShape(Capsule())
                .overlay(Capsule().stroke(palette.borderStrong, lineWidth: 1))
                .csShadow(.sm)
                .frame(minWidth: CSSpacing.minTouchTarget, minHeight: CSSpacing.minTouchTarget)
                .background(Color.black.opacity(0.001))
                .contentShape(Rectangle())
            }
            .buttonStyle(CSPressableButtonStyle(pressedScale: 0.97))
            .accessibilityLabel("设备连接")
        }
    }

    private func hardwareSlot(icon: CSIconName, connected: Bool, simulated: Bool) -> some View {
        let iconColor: Color = connected ? (simulated ? palette.warn : palette.ok) : palette.off
        let dotColor: Color = connected ? (simulated ? palette.warnDot : palette.okDot) : palette.off
        return ZStack(alignment: .bottomTrailing) {
            CycleStopIcon(icon, size: 14, strokeWidth: 1.75, color: iconColor)
                .frame(width: 20, height: 20)
            Circle()
                .fill(dotColor)
                .frame(width: 6, height: 6)
                .overlay(Circle().stroke(palette.card, lineWidth: 1))
                .offset(x: 1, y: 1)
        }
    }
}
