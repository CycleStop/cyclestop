import CycleStopCore
import SwiftUI

enum TopSheetTab: String, CaseIterable {
    case pulse
    case devices

    var labelZh: String {
        switch self {
        case .pulse: return "今日状态"
        case .devices: return "设备连接"
        }
    }
}

struct DiscoveredBleDeviceItem: Identifiable, Equatable {
    let id: String
    let name: String
    let rssi: Int
    let roles: [BleDeviceRole]
    let isConnected: Bool
    let isSimulated: Bool
}

/// Unified Top Pull-Down Sheet hosting both 「今日状态」 and 「设备连接」
/// reassembled on `CSSegmentedControl`, `CSButton`, `CSBadge`, `CSSliderRow`, `CycleStopIcon`, and `CSFont`.
struct TopPulseAndDevicesSheet: View {
    @Binding var selectedTab: TopSheetTab
    let todaySnapshot: TodayStatusSnapshot?
    let isAuthenticated: Bool
    let effectiveFtpWatts: Int
    let riderWeightKg: Double
    let rustHealth: RustRuntimeHealthSnapshot?
    let bleAdapterStatus: BleAdapterStatus
    let bleReconnectStatusNote: String?
    var trainerHandshakeWarning: String? = nil
    var trainerCapabilities: TrainerCapabilityState? = nil
    let isScanning: Bool
    let discoveredDevices: [DiscoveredBleDeviceItem]
    let trainerConnectedName: String?
    let hrConnectedName: String?
    let simSupported: Bool
    @Binding var safetyMaxErgWatts: Int
    @Binding var fakeTrainerEnabled: Bool
    let onRefreshToday: () -> Void
    let onSignIn: () -> Void
    let onToggleScan: () -> Void
    let onConnectDevice: (DiscoveredBleDeviceItem) -> Void
    let onDisconnectAll: () -> Void
    let onDismiss: () -> Void

    @Environment(\.cycleStopPalette) private var palette
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass

    var body: some View {
        CycleStopTopSheet(
            maxWidth: 820,
            widthFraction: 0.86,
            maxHeightFraction: 0.82,
            onDismiss: onDismiss
        ) { requestDismiss in
            VStack(alignment: .leading, spacing: 14) {
                // Header: Unified Segmented Tabs + Refresh + Close
                HStack(spacing: 10) {
                    CSSegmentedControl(
                        options: TopSheetTab.allCases.map {
                            CSSegmentedOption(
                                value: $0,
                                title: $0.labelZh,
                                icon: $0 == .pulse ? .channelToday : .bluetooth
                            )
                        },
                        selection: $selectedTab,
                        style: .workbenchPill
                    )

                    Spacer()

                    if selectedTab == .pulse && isAuthenticated {
                        CSButton(
                            title: "刷新",
                            icon: .refresh,
                            variant: .secondary,
                            size: .compact,
                            action: onRefreshToday
                        )
                    }

                    CSCloseButton(action: requestDismiss)
                }

                Rectangle().fill(palette.divider).frame(height: 1)

                if selectedTab == .pulse {
                    todayPulseBody
                } else {
                    devicesBody
                }
            }
            .padding(.horizontal, 20)
            .padding(.top, 14)
            .padding(.bottom, 10)
        }
    }

    // MARK: - Today Pulse Body

    private var todayPulseBody: some View {
        VStack(alignment: .leading, spacing: 14) {
            if !isAuthenticated {
                HStack(spacing: 12) {
                    VStack(alignment: .leading, spacing: 4) {
                        if CycleKitAuthConstants.community { Text(CycleKitAuthConstants.disclosure).font(.caption) }
                        Text(CycleKitAuthConstants.community ? "登录同步训练日程" : "登录同步个人体能与 60 日恢复基线")
                            .csFont(.ui(15, weight: .bold))
                            .foregroundStyle(palette.ink)
                        Text("未登录状态下仍可离线畅骑全部课程与赛段，当前基准 FTP \(effectiveFtpWatts)W · 体重 \(String(format: "%.1f", riderWeightKg)) kg。")
                            .csFont(.metric(12, weight: .medium))
                            .foregroundStyle(palette.ink2)
                    }
                    Spacer()
                    CSButton(title: "登录 CycleStop", icon: .logIn, variant: .primary, size: .compact, action: onSignIn)
                }
                .padding(14)
                .csCardSurface(.subtle, radius: CycleStopRadii.lg)
            }

            let snap = todaySnapshot ?? TodayStatusSnapshot()
            if horizontalSizeClass == .compact {
                VStack(spacing: 10) {
                    HStack(spacing: 10) {
                        pulseMetricCard(
                            title: "体能状态",
                            value: snap.statusLabel,
                            sub: "状态平衡 \(snap.formatTsbValue())",
                            accent: snap.statusTone == "warn" ? palette.warn : palette.ok
                        )
                        pulseMetricCard(
                            title: "今日负荷",
                            value: "负荷 \(snap.todayRiddenLoad)",
                            sub: "待练 负荷 \(snap.todayPlannedRemainingLoad)",
                            accent: palette.red
                        )
                    }
                    .fixedSize(horizontal: false, vertical: true)
                    HStack(spacing: 10) {
                        pulseMetricCard(
                            title: "HRV 基线",
                            value: snap.hrv.todayValue.map { "\(Int($0.rounded())) ms" } ?? "—",
                            sub: snap.hrv.avg7d.map { "7日均 \(Int($0.rounded())) ms" } ?? "待积累",
                            accent: palette.info
                        )
                        pulseMetricCard(
                            title: "静息心率",
                            value: snap.rhr.todayValue.map { "\(Int($0.rounded())) bpm" } ?? "—",
                            sub: snap.rhr.avg7d.map { "7日均 \(Int($0.rounded())) bpm" } ?? "待积累",
                            accent: palette.ink2
                        )
                    }
                    .fixedSize(horizontal: false, vertical: true)
                }
            } else {
                HStack(spacing: 10) {
                    pulseMetricCard(
                        title: "体能状态",
                        value: snap.statusLabel,
                        sub: "状态平衡 \(snap.formatTsbValue())",
                        accent: snap.statusTone == "warn" ? palette.warn : palette.ok
                    )
                    pulseMetricCard(
                        title: "今日负荷",
                        value: "负荷 \(snap.todayRiddenLoad)",
                        sub: "待练 负荷 \(snap.todayPlannedRemainingLoad)",
                        accent: palette.red
                    )
                    pulseMetricCard(
                        title: "HRV 基线",
                        value: snap.hrv.todayValue.map { "\(Int($0.rounded())) ms" } ?? "—",
                        sub: snap.hrv.avg7d.map { "7日均 \(Int($0.rounded())) ms" } ?? "待积累",
                        accent: palette.info
                    )
                    pulseMetricCard(
                        title: "静息心率",
                        value: snap.rhr.todayValue.map { "\(Int($0.rounded())) bpm" } ?? "—",
                        sub: snap.rhr.avg7d.map { "7日均 \(Int($0.rounded())) bpm" } ?? "待积累",
                        accent: palette.ink2
                    )
                }
                .fixedSize(horizontal: false, vertical: true)
            }

            CSInlineBanner(message: snap.recoveryAdvice, tone: .info)
        }
    }

    private func pulseMetricCard(title: String, value: String, sub: String, accent: Color) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title)
                .csFont(.ui(11, weight: .semibold))
                .foregroundStyle(palette.ink3)
            Text(value)
                .csFont(.metric(18, weight: .bold))
                .foregroundStyle(accent)
                .lineLimit(1)
            Text(sub)
                .csFont(.metric(11, weight: .medium))
                .foregroundStyle(palette.ink2)
                .lineLimit(1)
        }
        .padding(12)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .csCardSurface(.solid, radius: CycleStopRadii.md)
    }

    // MARK: - BLE Devices Body

    private var trainerCapabilityBadgeText: String {
        guard trainerConnectedName != nil else { return "未连接" }
        guard let caps = trainerCapabilities else {
            return "握手验证中"
        }
        switch (caps.ergSupported, caps.simSupported) {
        case (false, false):
            return "仅传感 · 无控阻"
        case (false, true):
            return "仅 SIM 就绪"
        case (true, true):
            return "ERG · SIM 就绪"
        case (true, false):
            return "ERG 就绪"
        default:
            return "握手验证中"
        }
    }

    private var devicesBody: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let adapterWarning = bleAdapterStatus.userFriendlyWarningZh {
                CSInlineBanner(message: adapterWarning, tone: .warn)
            }
            if let handshakeWarning = trainerHandshakeWarning, !handshakeWarning.isEmpty {
                CSInlineBanner(message: handshakeWarning, tone: .warn)
            }
            if let reconnectNote = bleReconnectStatusNote, !reconnectNote.isEmpty {
                CSInlineBanner(message: reconnectNote, tone: .info)
            }

            if horizontalSizeClass == .compact {
                VStack(spacing: 10) {
                    deviceSlotTile(
                        title: "智能骑行台",
                        deviceName: trainerConnectedName,
                        badge: trainerCapabilityBadgeText,
                        icon: .trainer
                    )
                    deviceSlotTile(
                        title: "心率传感器",
                        deviceName: hrConnectedName,
                        badge: hrConnectedName != nil ? "心率实时同步" : "未连接",
                        icon: .heartFilled
                    )
                }
            } else {
                HStack(spacing: 10) {
                    deviceSlotTile(
                        title: "智能骑行台",
                        deviceName: trainerConnectedName,
                        badge: trainerCapabilityBadgeText,
                        icon: .trainer
                    )
                    deviceSlotTile(
                        title: "心率传感器",
                        deviceName: hrConnectedName,
                        badge: hrConnectedName != nil ? "心率实时同步" : "未连接",
                        icon: .heartFilled
                    )
                }
            }

            HStack(spacing: 10) {
                CSButton(
                    title: isScanning ? "停止蓝牙扫描" : "扫描蓝牙设备",
                    icon: .bluetooth,
                    variant: .primary,
                    size: .compact,
                    isLoading: isScanning,
                    action: onToggleScan
                )

                if trainerConnectedName != nil || hrConnectedName != nil {
                    CSButton(
                        title: "全部断开",
                        variant: .secondary,
                        size: .compact,
                        action: onDisconnectAll
                    )
                }

                Spacer()

                if let health = rustHealth {
                    CSBadge(
                        text: health.isReady ? "蓝牙连接就绪" : "引擎待初始化",
                        icon: health.isReady ? .check : .info,
                        tone: health.isReady ? .ok : .warn
                    )
                }
            }

            if discoveredDevices.isEmpty {
                CSInlineBanner(
                    message: isScanning
                        ? "正在搜索周边 FTMS / FE-C 智能骑行台与心率带…"
                        : "点击「扫描蓝牙设备」配对您的骑行台与传感器",
                    tone: .info
                )
            } else {
                VStack(spacing: 6) {
                    ForEach(discoveredDevices) { dev in
                        HStack(spacing: 10) {
                            VStack(alignment: .leading, spacing: 3) {
                                HStack(spacing: 6) {
                                    Text(dev.name)
                                        .csFont(.ui(13.5, weight: .bold))
                                        .foregroundStyle(palette.ink)
                                    ForEach(dev.roles, id: \.self) { role in
                                        CSBadge(text: role.badgeZh, tone: .info, fontSize: 10)
                                    }
                                }
                                Text("信号 \(dev.rssi) dBm\(dev.isSimulated ? " · Debug 模拟设备" : "")")
                                    .csFont(.metric(11, weight: .medium))
                                    .foregroundStyle(palette.ink3)
                            }
                            Spacer()
                            CSButton(
                                title: dev.isConnected ? "已连接" : "连接",
                                icon: dev.isConnected ? .check : nil,
                                variant: dev.isConnected ? .secondary : .primary,
                                size: .compact
                            ) {
                                onConnectDevice(dev)
                            }
                        }
                        .padding(10)
                        .csCardSurface(.solid, radius: CycleStopRadii.sm)
                    }
                }
            }

            // Safety Max ERG Watts Slider
            CSSliderRow(
                title: "硬件安全护栏 · ERG 功率软上限",
                valueLabel: "\(safetyMaxErgWatts) W",
                value: Binding(
                    get: { Double(safetyMaxErgWatts) },
                    set: { safetyMaxErgWatts = Int(($0 / 25.0).rounded()) * 25 }
                ),
                range: 200...2000,
                step: 25
            )
            .padding(12)
            .csCardSurface(.subtle, radius: CycleStopRadii.md)

            #if DEBUG
            Rectangle().fill(palette.divider).frame(height: 1)
            Toggle(isOn: $fakeTrainerEnabled) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Fake 模拟骑行台与心率带（仅 Debug）")
                        .csFont(.ui(13, weight: .bold))
                        .foregroundStyle(palette.ink)
                    Text("无实体蓝牙设备时模拟 FTMS 控阻与心率连接，用于模拟器发车与座舱链路验证")
                        .csFont(.ui(11, weight: .medium))
                        .foregroundStyle(palette.ink2)
                }
            }
            .tint(palette.warnDot)
            #endif
        }
    }

    private func deviceSlotTile(title: String, deviceName: String?, badge: String, icon: CSIconName) -> some View {
        let connected = deviceName != nil
        return HStack(spacing: 10) {
            CycleStopIcon(icon, size: 18, color: connected ? palette.ok : palette.ink3)
                .frame(width: 36, height: 36)
                .background(connected ? palette.okSoft : palette.subtle)
                .clipShape(Circle())
            VStack(alignment: .leading, spacing: 2) {
                Text(deviceName ?? title)
                    .csFont(.ui(13.5, weight: .bold))
                    .foregroundStyle(palette.ink)
                    .lineLimit(1)
                Text(badge)
                    .csFont(.ui(11, weight: .bold))
                    .foregroundStyle(connected ? palette.ok : palette.ink3)
            }
            Spacer()
        }
        .padding(11)
        .frame(maxWidth: .infinity)
        .background(palette.bg)
        .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.md))
        .overlay(
            RoundedRectangle(cornerRadius: CycleStopRadii.md)
                .stroke(connected ? palette.okDot.opacity(0.45) : palette.border, lineWidth: 1)
        )
    }
}
