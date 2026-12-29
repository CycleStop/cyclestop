import CycleStopCore
import SwiftUI
import UIKit

// MARK: - Upgraded Desktop/Android Parity Squad Card (Pure Vector Icons & CSFont)

struct SquadCard: View {
    let roomCode: String
    let isConnected: Bool
    let entries: [SquadLiveRankEntry]
    var maxListHeight: CGFloat = 148.0
    @Binding var isCollapsed: Bool
    let onLeaveRoom: () -> Void

    @State private var copiedToast: Bool = false
    @State private var confirmingLeave: Bool = false

    init(
        roomCode: String,
        isConnected: Bool,
        entries: [SquadLiveRankEntry],
        maxListHeight: CGFloat = 148.0,
        isCollapsed: Binding<Bool>? = nil,
        onLeaveRoom: @escaping () -> Void
    ) {
        self.roomCode = roomCode
        self.isConnected = isConnected
        self.entries = entries
        self.maxListHeight = maxListHeight
        self._isCollapsed = isCollapsed ?? .constant(false)
        self.onLeaveRoom = onLeaveRoom
    }

    private var formattedCode: String {
        let digits = SquadStagingMath.normalizeRoomCode(roomCode)
        guard digits.count == 6 else { return "" }
        let mid = digits.index(digits.startIndex, offsetBy: 3)
        return "\(digits[..<mid])-\(digits[mid...])"
    }

    private var sortedEntries: [SquadLiveRankEntry] {
        entries.sorted { a, b in
            if a.isCompleted != b.isCompleted { return a.isCompleted }
            if a.isCompleted, let ta = a.finishTimerSeconds, let tb = b.finishTimerSeconds, abs(ta - tb) > 0.05 {
                return ta < tb
            }
            return a.sMeters > b.sMeters
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Circle()
                    .fill(isConnected ? CycleStopCockpitColors.green : (formattedCode.isEmpty ? CycleStopCockpitColors.cyan : CockpitVisualTokens.goldActive))
                    .frame(width: 7, height: 7)

                if !formattedCode.isEmpty {
                    Text(formattedCode)
                        .csFont(.metric(11.5, weight: .heavy))
                        .foregroundStyle(CockpitVisualTokens.goldActive)

                    Button {
                        UIPasteboard.general.string = SquadStagingMath.normalizeRoomCode(roomCode)
                        copiedToast = true
                        Task { @MainActor in
                            try? await Task.sleep(for: .milliseconds(1500))
                            copiedToast = false
                        }
                    } label: {
                        Text(copiedToast ? "已复制" : "复制")
                            .csFont(.ui(10, weight: .bold))
                            .foregroundStyle(copiedToast ? CycleStopCockpitColors.green : CycleStopCockpitColors.ink)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 3)
                            .background(Color.white.opacity(0.08))
                            .clipShape(Capsule())
                            .frame(minWidth: CSSpacing.minTouchTarget, minHeight: CSSpacing.minTouchTarget)
                            .background(Color.white.opacity(0.001))
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("复制房间口令")
                } else {
                    Text("本地配速")
                        .csFont(.ui(11.5, weight: .bold))
                        .foregroundStyle(CycleStopCockpitColors.cyan)
                }

                Spacer(minLength: 4)

                Text("\(min(entries.count, 6))/6")
                    .csFont(.metric(10.5, weight: .bold))
                    .foregroundStyle(CycleStopCockpitColors.muted)

                Button {
                    withAnimation(.easeInOut(duration: 0.15)) {
                        isCollapsed.toggle()
                    }
                } label: {
                    CycleStopIcon(
                        isCollapsed ? .chevronRight : .chevronDown,
                        size: 13,
                        color: CycleStopCockpitColors.muted
                    )
                    .frame(minWidth: CSSpacing.minTouchTarget, minHeight: CSSpacing.minTouchTarget)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(isCollapsed ? "展开小队" : "折叠小队")
            }

            if !isCollapsed {
                ScrollView(.vertical, showsIndicators: false) {
                    VStack(spacing: 4) {
                        ForEach(Array(sortedEntries.prefix(6).enumerated()), id: \.element.id) { _, entry in
                            squadRow(entry)
                        }
                    }
                }
                .frame(maxHeight: min(CGFloat(min(sortedEntries.count, 6)) * 28.0 + 4.0, maxListHeight))

                if !formattedCode.isEmpty {
                    Rectangle().fill(CockpitVisualTokens.divider).frame(height: 1)
                    if confirmingLeave {
                        HStack(spacing: 8) {
                            Button {
                                confirmingLeave = false
                            } label: {
                                Text("取消")
                                    .csFont(.ui(12, weight: .bold))
                                    .foregroundStyle(CycleStopCockpitColors.muted)
                                    .frame(maxWidth: .infinity)
                                    .frame(height: CSSpacing.minTouchTarget)
                                    .background(CockpitVisualTokens.buttonSurface)
                                    .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.sm))
                            }
                            .buttonStyle(CSPressableButtonStyle())

                            Button {
                                confirmingLeave = false
                                onLeaveRoom()
                            } label: {
                                Text("确认离开")
                                    .csFont(.ui(12, weight: .bold))
                                    .foregroundStyle(CockpitVisualTokens.safetyAlertInk)
                                    .frame(maxWidth: .infinity)
                                    .frame(height: CSSpacing.minTouchTarget)
                                    .csCockpitSurface(.alert, radius: CycleStopRadii.sm)
                            }
                            .buttonStyle(CSPressableButtonStyle())
                        }
                    } else {
                        Button {
                            confirmingLeave = true
                        } label: {
                            Text("离开小队房间")
                                .csFont(.ui(11.5, weight: .semibold))
                                .foregroundStyle(CycleStopCockpitColors.muted)
                                .frame(maxWidth: .infinity, minHeight: CSSpacing.minTouchTarget)
                                .background(Color.white.opacity(0.001))
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("离开小队房间")
                    }
                }
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .frame(width: 248)
        .csCockpitSurface(.lightGlass, radius: CycleStopRadii.md)
    }

    private func squadRow(_ entry: SquadLiveRankEntry) -> some View {
        HStack(spacing: 6) {
            if entry.isPacer {
                CycleStopIcon(.pacerBolt, size: 11, color: CycleStopCockpitColors.cyan)
                    .frame(width: 11)
            } else {
                Circle()
                    .fill(Color(csHex: entry.colorHex))
                    .frame(width: 7, height: 7)
            }

            Text(entry.displayName)
                .csFont(.ui(11.5, weight: entry.isSelf ? .bold : .medium))
                .foregroundStyle(entry.isOnline ? CycleStopCockpitColors.ink : CycleStopCockpitColors.muted)
                .lineLimit(1)

            if let badge = entry.rideKindLabel ?? (entry.isPacer ? "配速" : nil) {
                Text(badge)
                    .csFont(.ui(9, weight: .bold))
                    .foregroundStyle(entry.isPacer ? CycleStopCockpitColors.cyan : CockpitVisualTokens.goldActive)
                    .padding(.horizontal, 4)
                    .padding(.vertical, 1)
                    .background(Color.white.opacity(0.08))
                    .clipShape(Capsule())
            }

            Spacer(minLength: 4)

            Text(String(format: "%.1f", entry.wkg))
                .csFont(.metric(10.5, weight: .semibold))
                .foregroundStyle(CycleStopCockpitColors.cyan)
                .fixedSize(horizontal: true, vertical: false)

            rightStatusView(for: entry)
                .frame(minWidth: 48, alignment: .trailing)
        }
        .padding(.horizontal, 7)
        .padding(.vertical, 4)
        .background(entry.isSelf ? CockpitVisualTokens.goldActiveBg : Color.clear)
        .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.xs))
        .overlay(
            RoundedRectangle(cornerRadius: CycleStopRadii.xs)
                .stroke(entry.isSelf ? CockpitVisualTokens.goldActiveBorder : Color.clear, lineWidth: 0.8)
        )
        .opacity(entry.isStale ? 0.55 : 1.0)
    }

    @ViewBuilder
    private func rightStatusView(for entry: SquadLiveRankEntry) -> some View {
        if entry.isCompleted, let t = entry.finishTimerSeconds {
            HStack(spacing: 2) {
                CycleStopIcon(.check, size: 9.5, strokeWidth: 2.2, color: CycleStopCockpitColors.green)
                Text(CockpitVisualTokens.formatSegmentClock(t, decimal: true))
                    .csFont(.metric(10.5, weight: .bold))
                    .foregroundStyle(CycleStopCockpitColors.green)
            }
        } else if !entry.isOnline {
            Text("离线")
                .csFont(.ui(10.5, weight: .bold))
                .foregroundStyle(CycleStopCockpitColors.muted)
        } else if entry.isTurnaround {
            HStack(spacing: 2) {
                CycleStopIcon(.rotateCcw, size: 9.5, color: CockpitVisualTokens.goldActive)
                Text("已掉头")
                    .csFont(.ui(10, weight: .bold))
                    .foregroundStyle(CockpitVisualTokens.goldActive)
            }
        } else {
            let txt: String = {
                if entry.isSelf { return "我" }
                if let gs = entry.gapSeconds, abs(gs) >= 1.0 {
                    return String(format: "%+.0fs", gs)
                }
                if abs(entry.gapMeters) < 3.0 { return "并排" }
                return String(format: "%+.0fm", entry.gapMeters)
            }()
            Text(txt)
                .csFont(.metric(10.5, weight: .bold))
                .foregroundStyle(rightStatusColor(for: entry))
        }
    }

    private func rightStatusColor(for entry: SquadLiveRankEntry) -> Color {
        if entry.isCompleted { return CycleStopCockpitColors.green }
        if !entry.isOnline { return CycleStopCockpitColors.muted }
        if entry.isSelf { return CockpitVisualTokens.goldActive }
        return entry.gapMeters >= 0 ? CycleStopCockpitColors.green : CycleStopCockpitColors.muted
    }
}

// MARK: - Squad Pre-Start Gate & 8→1→GO! Countdown Overlay (Zero Blur)

enum SquadStartGateState: Equatable {
    case waitingHostReady(roomCode: String, readyCount: Int, totalCount: Int)
    case countdown(secondsRemaining: Int) // 8...1, 0 = GO!
}

struct SquadStartCountdownOverlay: View {
    let gate: SquadStartGateState
    let onCancelStartGate: () -> Void

    var body: some View {
        ZStack {
            CycleStopCockpitColors.bg.opacity(0.74).ignoresSafeArea()

            VStack(spacing: 16) {
                switch gate {
                case .waitingHostReady(let code, let ready, let total):
                    HStack(spacing: 8) {
                        ProgressView()
                            .tint(CockpitVisualTokens.goldActive)
                        Text("已进入起跑线")
                            .csFont(.ui(13, weight: .bold))
                            .foregroundStyle(CockpitVisualTokens.goldActive)
                    }

                    Text("等待房主加载完成…")
                        .csFont(.editorialDisplay(24))
                        .foregroundStyle(CycleStopCockpitColors.ink)

                    Text("小队口令 \(SquadStagingMath.formatRoomCode(code)) · 就绪 \(ready)/\(max(1, total))")
                        .csFont(.metric(13, weight: .semibold))
                        .foregroundStyle(CycleStopCockpitColors.muted)

                case .countdown(let sec):
                    Text("齐发倒计时")
                        .csFont(.ui(13, weight: .bold))
                        .foregroundStyle(CockpitVisualTokens.goldActive)

                    Text(sec > 0 ? "\(sec)" : "GO!")
                        .csFont(.metric(72, weight: .heavy))
                        .foregroundStyle(sec > 0 ? CockpitVisualTokens.goldActive : CycleStopCockpitColors.green)

                    Text(sec > 0 ? "准备踩踏，倒数结束同步放行" : "全员出发！")
                        .csFont(.ui(13, weight: .semibold))
                        .foregroundStyle(CycleStopCockpitColors.muted)
                }

                Button(action: onCancelStartGate) {
                    Text("退出起跑线")
                        .csFont(.ui(13.5, weight: .bold))
                        .foregroundStyle(CockpitVisualTokens.safetyAlertInk)
                        .padding(.horizontal, 22)
                        .frame(height: CSSpacing.minTouchTarget)
                        .csCockpitSurface(.alert, radius: CycleStopRadii.md)
                }
                .buttonStyle(CSPressableButtonStyle())
                .padding(.top, 4)
            }
            .padding(.horizontal, 32)
            .padding(.vertical, 26)
            .frame(minWidth: 320, maxWidth: 420)
            .csCockpitSurface(.drawer, radius: CycleStopRadii.xl, borderColor: CockpitVisualTokens.goldActiveBorder)
        }
    }
}
