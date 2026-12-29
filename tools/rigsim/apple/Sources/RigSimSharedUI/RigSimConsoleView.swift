import Foundation
import RigSimAppleHost
import RigSimCoreSwift
import SwiftUI
#if os(macOS)
import AppKit
#elseif os(iOS)
import UIKit
#endif

/// Single-screen 3-section engineering console shared across macOS 13+ and iOS/iPadOS 16+.
///
/// Layout:
/// 1. Top Bar: Role segmented picker, Broadcast toggle, live advertising name, Bluetooth state,
///    connected central count, and iOS keep-awake / OLED dim veil controls.
/// 2. Telemetry & Quick Controls: Compact numeric grid (Power/ERG, Cadence, Speed, HR),
///    control mode + control-acquired lamp, 3 smooth sliders, and prominent Stop/Resume Pedaling button.
/// 3. Profiles, Fault Lab & Collapsible Log: Vendor profile chips, fault toggle buttons with red
///    active highlight, and collapsible `DisclosureGroup` protocol log viewer.
public struct RigSimConsoleView: View {
    @ObservedObject private var controller: RigSimAppController

    @State private var isEditingName = false
    @State private var isLogExpanded = false
    @State private var copiedFeedback = false

    public init(controller: RigSimAppController) {
        self.controller = controller
    }

    public var body: some View {
        ZStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    topBarSection
                    telemetryAndControlsSection
                    profilesFaultsAndLogSection
                }
                .padding(14)
            }
            .background(platformWindowBackground)

            #if os(iOS)
            if controller.dimOverlayEnabled {
                oledDimVeilOverlay
                    .transition(.opacity)
                    .zIndex(10)
            }
            #endif
        }
        .animation(.easeInOut(duration: 0.16), value: controller.displayState.isAdvertising)
    }

    // MARK: - Section 1: Top Bar

    private var topBarSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 10) {
                HStack(spacing: 7) {
                    Circle()
                        .fill(statusLampColor)
                        .frame(width: 9, height: 9)
                    Text("CycleStop RigSim")
                        .font(.headline.weight(.semibold))
                }

                Spacer()

                HStack(spacing: 8) {
                    Text(broadcastStatusLabel)
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(broadcastStatusColor)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 3)
                        .background(broadcastStatusColor.opacity(0.14), in: Capsule())

                    Toggle("广播", isOn: Binding(
                        get: { controller.isBroadcastRequested },
                        set: { controller.setAdvertisingEnabled($0) }
                    ))
                    .labelsHidden()
                    .toggleStyle(.switch)
                    .tint(.green)
                    .accessibilityLabel("蓝牙外设广播开关")
                }
            }

            // 2-row compact role pills for all 6 device roles
            LazyVGrid(
                columns: [
                    GridItem(.flexible(), spacing: 6),
                    GridItem(.flexible(), spacing: 6),
                    GridItem(.flexible(), spacing: 6),
                ],
                spacing: 6
            ) {
                rolePill("功率台", role: .trainerOnly)
                rolePill("心率带", role: .hrOnly)
                rolePill("CPS", role: .powerMeterOnly)
                rolePill("CSC", role: .cscOnly)
                rolePill("FE-C", role: .fecTrainerOnly)
                rolePill("复合", role: .composite)
            }

            // Broadcast name + Bluetooth radio + connected centrals
            HStack(spacing: 8) {
                if isEditingName {
                    TextField("广播名 (<=16B)", text: $controller.advertisingNameInput)
                        .textFieldStyle(.roundedBorder)
                        .font(.system(.caption, design: .monospaced))
                        .onSubmit {
                            applyEditedName()
                        }

                    Button("应用") {
                        applyEditedName()
                    }
                    .buttonStyle(.borderedProminent)
                    .controlSize(.small)

                    Button("取消") {
                        controller.advertisingNameInput = controller.snapshot.advertisingName
                        isEditingName = false
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                } else {
                    Button {
                        controller.advertisingNameInput = controller.snapshot.advertisingName
                        isEditingName = true
                    } label: {
                        HStack(spacing: 4) {
                            Image(systemName: "antenna.radiowaves.left.and.right")
                                .font(.caption2)
                            Text(controller.displayState.broadcastName)
                                .font(.system(.caption, design: .monospaced).weight(.semibold))
                            if controller.snapshot.advertisingNameTruncated {
                                Text("已截断")
                                    .font(.caption2)
                                    .foregroundStyle(.orange)
                            }
                            Image(systemName: "pencil")
                                .font(.caption2)
                                .foregroundStyle(.secondary)
                        }
                    }
                    .buttonStyle(.plain)
                    .help("点击修改 BLE 广播名称（UTF-8 上限 16 字节）")
                }

                Spacer()

                statusPill(
                    icon: controller.displayState.isPoweredOn ? "dot.radiowaves.left.and.right" : "exclamationmark.triangle.fill",
                    text: controller.displayState.bluetoothStateText,
                    tint: controller.displayState.isPoweredOn ? .blue : .orange
                )

                statusPill(
                    icon: "link",
                    text: "已连 \(controller.displayState.connectedCentralCount)",
                    tint: controller.displayState.connectedCentralCount > 0 ? .green : .secondary
                )
            }

            if let warning = controller.displayState.lastWarning, !warning.isEmpty {
                warningBanner(text: warning, tint: .red)
            }

            #if os(iOS)
            HStack(spacing: 12) {
                Toggle(isOn: $controller.keepScreenAwake) {
                    Label("前台常亮", systemImage: "sun.max.fill")
                        .font(.caption)
                }
                .toggleStyle(.switch)
                .controlSize(.small)

                Spacer()

                Button {
                    withAnimation {
                        controller.dimOverlayEnabled = true
                    }
                } label: {
                    Label("暗屏省电", systemImage: "moon.fill")
                        .font(.caption.weight(.medium))
                }
                .buttonStyle(.bordered)
                .controlSize(.small)
            }

            if controller.isInBackground {
                warningBanner(text: RigSimAppController.iosBackgroundWarningText, tint: .orange)
            }
            #endif
        }
        .padding(12)
        .background(platformCardBackground, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .stroke(Color.primary.opacity(0.08), lineWidth: 1)
        )
    }

    // MARK: - Section 2: Telemetry & Quick Controls

    private var telemetryAndControlsSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            // Control mode + acquired lamp + 0x2AD9 indicate state
            HStack(spacing: 8) {
                Text(controller.snapshot.controlModeLabel)
                    .font(.system(.caption, design: .monospaced).weight(.bold))
                    .foregroundStyle(.white)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .background(controlModeBadgeColor, in: RoundedRectangle(cornerRadius: 6, style: .continuous))

                HStack(spacing: 5) {
                    Circle()
                        .fill(controller.snapshot.hasControl ? Color.green : Color.secondary.opacity(0.45))
                        .frame(width: 7, height: 7)
                    Text(controller.snapshot.hasControl ? "控权已获取" : "未控权")
                        .font(.caption.weight(.medium))
                        .foregroundStyle(controller.snapshot.hasControl ? .primary : .secondary)
                }

                if controller.snapshot.isRunning {
                    statusPill(icon: "play.fill", text: "运行中", tint: .green)
                }

                Spacer()

                if !controller.snapshot.controlPointIndicate {
                    statusPill(icon: "shield.slash.fill", text: "2AD9 仅Notify", tint: .red)
                } else {
                    Text("\(controller.snapshot.powerRange.minimum)-\(controller.snapshot.powerRange.maximum)W/\(controller.snapshot.powerRange.increment)W")
                        .font(.system(.caption2, design: .monospaced))
                        .foregroundStyle(.secondary)
                }
            }

            // 4-tile compact numeric grid
            LazyVGrid(
                columns: [
                    GridItem(.flexible(), spacing: 8),
                    GridItem(.flexible(), spacing: 8),
                ],
                spacing: 8
            ) {
                telemetryTile(
                    title: "功率",
                    value: "\(controller.snapshot.instantPowerWatts)",
                    unit: "W",
                    accent: .orange,
                    badge: powerControlBadge
                )

                telemetryTile(
                    title: "踏频",
                    value: String(format: "%.0f", controller.snapshot.instantCadenceRpm),
                    unit: "RPM",
                    accent: .cyan,
                    badge: controller.snapshot.isPedaling ? nil : "已停脚"
                )

                telemetryTile(
                    title: "速度",
                    value: String(format: "%.1f", controller.snapshot.instantSpeedKmh),
                    unit: "km/h",
                    accent: .blue,
                    badge: "\(controller.snapshot.totalDistanceMeters) m"
                )

                telemetryTile(
                    title: "心率",
                    value: "\(controller.snapshot.heartRateBpm)",
                    unit: "BPM",
                    accent: .pink,
                    badge: controller.snapshot.heartRatePowerLinked
                        ? String(format: "联动 %.0fx", controller.snapshot.hrSpeedMultiplier)
                        : "手动"
                )
            }

            if controller.snapshot.role == .powerMeterOnly || controller.snapshot.role == .cscOnly {
                sensorCounterStrip
            }

            Divider()

            // 3 smooth sliders
            let isScriptActive = controller.snapshot.activeScript != .none
            let ergTargetWatts = controller.ergTargetWatts
            let isPowerLocked = isScriptActive || ergTargetWatts != nil
            let powerStatusTag: String? = {
                if isScriptActive {
                    return "剧本控制中"
                }
                if let targetWatts = ergTargetWatts {
                    return "由 ERG 接管 (\(targetWatts)W)"
                }
                return nil
            }()
            let powerStatusTagColor: Color = isScriptActive ? .teal : .orange

            VStack(spacing: 8) {
                sliderRow(
                    title: "踏频",
                    valueText: "\(Int((isScriptActive ? controller.snapshot.instantCadenceRpm : controller.targetCadenceRpm).rounded())) rpm",
                    value: Binding(
                        get: {
                            let raw = isScriptActive ? controller.snapshot.instantCadenceRpm : controller.targetCadenceRpm
                            return min(max(raw, 0), 160)
                        },
                        set: {
                            guard !isScriptActive else { return }
                            controller.setCadence($0)
                        }
                    ),
                    range: 0...160,
                    step: 1,
                    tint: .cyan,
                    disabled: isScriptActive,
                    statusTag: isScriptActive ? "剧本控制中" : nil,
                    statusTagColor: .teal
                )

                sliderRow(
                    title: "骑手功率",
                    valueText: "\(Int((isScriptActive ? Double(controller.snapshot.instantPowerWatts) : controller.targetBasePowerWatts).rounded())) W",
                    value: Binding(
                        get: {
                            let raw = isScriptActive ? Double(controller.snapshot.instantPowerWatts) : controller.targetBasePowerWatts
                            return min(max(raw, 40), 600)
                        },
                        set: {
                            guard !isPowerLocked else { return }
                            controller.setBasePower($0)
                        }
                    ),
                    range: 40...600,
                    step: 5,
                    tint: .orange,
                    disabled: isPowerLocked,
                    statusTag: powerStatusTag,
                    statusTagColor: powerStatusTagColor
                )

                VStack(spacing: 4) {
                    HStack(spacing: 8) {
                        Text("心率")
                            .font(.caption.weight(.medium))
                            .frame(width: 56, alignment: .leading)

                        Slider(
                            value: Binding(
                                get: { controller.targetHeartRateBpm },
                                set: { controller.setHeartRate(UInt16($0.rounded())) }
                            ),
                            in: 45...210,
                            step: 1
                        )
                        .tint(.pink)
                        .disabled(controller.snapshot.heartRatePowerLinked)

                        Text("\(controller.snapshot.heartRateBpm) bpm")
                            .font(.system(.caption, design: .monospaced).weight(.semibold))
                            .frame(width: 68, alignment: .trailing)

                        Toggle("功率联动", isOn: Binding(
                            get: { controller.snapshot.heartRatePowerLinked },
                            set: { controller.setHeartRatePowerLinked($0) }
                        ))
                        .toggleStyle(.checkboxOrSwitchCompact)
                        .font(.caption2)
                        .fixedSize()
                    }

                    if controller.snapshot.heartRatePowerLinked {
                        HStack(spacing: 6) {
                            Text("联动倍速")
                                .font(.caption2)
                                .foregroundStyle(.secondary)
                                .frame(width: 56, alignment: .leading)

                            ForEach([1.0, 5.0, 10.0], id: \.self) { mult in
                                hrSpeedChip(mult)
                            }

                            Spacer()
                        }
                    }
                }
            }

            // Prominent Stop / Resume Pedaling button
            Button {
                controller.togglePedaling()
            } label: {
                HStack(spacing: 8) {
                    Image(systemName: controller.snapshot.isPedaling ? "pause.circle.fill" : "play.circle.fill")
                        .font(.body.weight(.semibold))
                    Text(controller.snapshot.isPedaling ? "停脚（输出归 0W / 0rpm）" : "恢复蹬踏")
                        .font(.subheadline.weight(.semibold))
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 8)
            }
            .buttonStyle(.borderedProminent)
            .tint(controller.snapshot.isPedaling ? .orange : .green)

            // Compact 1-line Pedal Script strip
            pedalScriptStrip

            // Inline Script Timeline card (visible only when a script with steps is active)
            if controller.snapshot.activeScript != .none && !controller.snapshot.scriptSteps.isEmpty {
                scriptTimelineCard
            }
        }
        .padding(12)
        .background(platformCardBackground, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .stroke(Color.primary.opacity(0.08), lineWidth: 1)
        )
    }

    // MARK: - Section 3: Profiles, Fault Lab & Collapsible Log

    private var profilesFaultsAndLogSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            // Profile quick chips
            VStack(alignment: .leading, spacing: 6) {
                Text("品牌档案")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary)

                LazyVGrid(
                    columns: [GridItem(.adaptive(minimum: 84), spacing: 6)],
                    spacing: 6
                ) {
                    profileChip("标准", profile: .standard)
                    profileChip("迈金严格", profile: .mageneStrict)
                    profileChip("Wahoo", profile: .wahooRollr)
                    profileChip("Tacx", profile: .tacxNeo)
                    profileChip("Polar H10", profile: .polarH10)
                }
            }

            Divider()

            // Fault injection lab
            VStack(alignment: .leading, spacing: 6) {
                HStack {
                    Text("故障注入")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                    Spacer()
                    if controller.hasAnyActiveFault {
                        Text(RigSimFormatting.formatActiveFaults(controller.snapshot.activeFaults))
                            .font(.system(.caption2, design: .monospaced))
                            .foregroundStyle(.red)
                            .lineLimit(1)
                    }
                }

                LazyVGrid(
                    columns: [GridItem(.adaptive(minimum: 94), spacing: 6)],
                    spacing: 6
                ) {
                    faultToggleButton("超时", isActive: controller.snapshot.activeFaults.timeout) {
                        controller.toggleTimeoutFault()
                    }
                    faultToggleButton("僵尸静默", isActive: controller.snapshot.activeFaults.zombieSilent) {
                        controller.toggleZombieFault()
                    }
                    faultToggleButton("护栏 #4", isActive: controller.snapshot.activeFaults.guard4NotifyOnly) {
                        controller.toggleGuard4Fault()
                    }
                    faultToggleButton("Reset 拒", isActive: controller.isResetUnsupportedActive) {
                        controller.toggleResetUnsupportedFault()
                    }
                    faultToggleButton("16-bit 回绕", isActive: controller.snapshot.activeFaults.counterRolloverTest) {
                        controller.toggleCounterRollover()
                    }
                    faultToggleButton("负功率漂移", isActive: controller.snapshot.activeFaults.negativePowerDriftWatts != nil) {
                        controller.toggleNegativePowerDrift()
                    }
                    faultToggleButton("HR 接触丢失", isActive: controller.snapshot.activeFaults.hrContactLost) {
                        controller.toggleHrContactLost()
                    }
                    faultToggleButton("HR 16-bit", isActive: controller.snapshot.activeFaults.hr16bitFormat) {
                        controller.toggleHr16Bit()
                    }
                    faultToggleButton("RR 间期", isActive: controller.snapshot.activeFaults.hrIncludeRr) {
                        controller.toggleHrIncludeRr()
                    }
                    actionFaultButton("失权 0xFF", icon: "bolt.slash") {
                        controller.emitControlLost()
                    }
                    actionFaultButton("闪断 Drop", icon: "wifi.slash") {
                        controller.triggerDrop(resumeAfterMs: 2000)
                    }
                    Button {
                        controller.clearAllFaults()
                    } label: {
                        Text("清除全部")
                            .font(.caption.weight(.semibold))
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 6)
                    }
                    .buttonStyle(.bordered)
                    .disabled(!controller.hasAnyActiveFault)
                }
            }

            Divider()

            // Collapsible Protocol Log Viewer
            DisclosureGroup(isExpanded: $isLogExpanded) {
                VStack(alignment: .leading, spacing: 8) {
                    HStack(spacing: 8) {
                        Picker("日志过滤", selection: $controller.logFilter) {
                            ForEach(ProtocolLogFilter.allCases, id: \.self) { mode in
                                Text(mode.rawValue).tag(mode)
                            }
                        }
                        .pickerStyle(.segmented)
                        .labelsHidden()
                        .frame(maxWidth: 160)

                        Spacer()

                        Button {
                            controller.isLogPaused.toggle()
                        } label: {
                            Label(controller.isLogPaused ? "继续" : "暂停", systemImage: controller.isLogPaused ? "play.fill" : "pause.fill")
                                .font(.caption2)
                        }
                        .buttonStyle(.bordered)
                        .controlSize(.small)

                        Button {
                            copyLogsToClipboard()
                        } label: {
                            Label(copiedFeedback ? "已复制" : "复制", systemImage: copiedFeedback ? "checkmark" : "doc.on.doc")
                                .font(.caption2)
                        }
                        .buttonStyle(.bordered)
                        .controlSize(.small)

                        Button {
                            controller.clearLogs()
                        } label: {
                            Label("清空", systemImage: "trash")
                                .font(.caption2)
                        }
                        .buttonStyle(.bordered)
                        .controlSize(.small)
                    }

                    let entries = controller.filteredLogs
                    if entries.isEmpty {
                        Text("暂无协议日志")
                            .font(.system(.caption, design: .monospaced))
                            .foregroundStyle(.secondary)
                            .frame(maxWidth: .infinity, alignment: .center)
                            .padding(.vertical, 16)
                    } else {
                        ScrollView {
                            LazyVStack(alignment: .leading, spacing: 3) {
                                ForEach(entries.reversed(), id: \.seq) { entry in
                                    logRow(entry)
                                }
                            }
                            .padding(8)
                        }
                        .frame(minHeight: 140, maxHeight: 220)
                        .background(Color.black.opacity(0.06), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                    }
                }
                .padding(.top, 6)
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "terminal")
                        .font(.caption)
                    Text("协议日志")
                        .font(.caption.weight(.semibold))
                    Text("\(controller.filteredLogs.count)")
                        .font(.system(.caption2, design: .monospaced).weight(.semibold))
                        .padding(.horizontal, 6)
                        .padding(.vertical, 1)
                        .background(Color.secondary.opacity(0.16), in: Capsule())
                    if controller.isLogPaused {
                        Text("已暂停")
                            .font(.caption2)
                            .foregroundStyle(.orange)
                    }
                }
            }
        }
        .padding(12)
        .background(platformCardBackground, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .stroke(Color.primary.opacity(0.08), lineWidth: 1)
        )
    }

    // MARK: - Subcomponents

    private func rolePill(_ label: String, role: DeviceRole) -> some View {
        let selected = controller.snapshot.role == role
        return Button {
            controller.selectRole(role)
        } label: {
            Text(label)
                .font(.caption.weight(.semibold))
                .lineLimit(1)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 5)
                .padding(.horizontal, 6)
                .foregroundStyle(selected ? .white : .primary)
                .background(
                    selected ? Color.accentColor : Color.primary.opacity(0.06),
                    in: RoundedRectangle(cornerRadius: 7, style: .continuous)
                )
        }
        .buttonStyle(.plain)
    }

    private var sensorCounterStrip: some View {
        HStack(spacing: 12) {
            if controller.snapshot.role == .powerMeterOnly {
                HStack(spacing: 5) {
                    Text("曲柄转数")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(.secondary)
                    Text("\(controller.snapshot.cpsCrankRevs)")
                        .font(.system(.caption, design: .monospaced).weight(.bold))
                        .foregroundStyle(.primary)
                }
            }
            if controller.snapshot.role == .cscOnly {
                HStack(spacing: 5) {
                    Text("轮转数")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(.secondary)
                    Text("\(controller.snapshot.cscWheelRevs)")
                        .font(.system(.caption, design: .monospaced).weight(.bold))
                        .foregroundStyle(.primary)
                }
                HStack(spacing: 5) {
                    Text("曲柄转数")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(.secondary)
                    Text("\(controller.snapshot.cpsCrankRevs)")
                        .font(.system(.caption, design: .monospaced).weight(.bold))
                        .foregroundStyle(.primary)
                }
            }
            Spacer()
            if controller.snapshot.activeFaults.counterRolloverTest {
                Text("近溢出")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(.red)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(Color.red.opacity(0.14), in: Capsule())
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .background(Color.primary.opacity(0.04), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
    }

    private func hrSpeedChip(_ multiplier: Double) -> some View {
        let selected = abs(controller.snapshot.hrSpeedMultiplier - multiplier) < 0.05
        return Button {
            controller.setHrSpeedMultiplier(multiplier)
        } label: {
            Text("\(Int(multiplier))x")
                .font(.system(.caption2, design: .monospaced).weight(.semibold))
                .padding(.horizontal, 8)
                .padding(.vertical, 3)
                .foregroundStyle(selected ? .white : .primary)
                .background(
                    selected ? Color.pink : Color.primary.opacity(0.08),
                    in: Capsule()
                )
        }
        .buttonStyle(.plain)
    }

    private var pedalScriptStrip: some View {
        HStack(spacing: 6) {
            Text("踩踏剧本")
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)
                .fixedSize()

            scriptChip("关", preset: .none)
            scriptChip("阶梯", preset: .rampStep)
            scriptChip("冲刺", preset: .sprintIntervals)
            scriptChip("停脚测试", preset: .coastPauseResume)

            Spacer(minLength: 2)

            if controller.snapshot.activeScript != .none,
               controller.snapshot.scriptSteps.isEmpty,
               controller.snapshot.scriptStepTotal > 0 {
                let stepNum = min(controller.snapshot.scriptStepIndex + 1, controller.snapshot.scriptStepTotal)
                Text("步 \(stepNum)/\(controller.snapshot.scriptStepTotal)")
                    .font(.system(.caption2, design: .monospaced).weight(.semibold))
                    .foregroundStyle(.teal)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(Color.teal.opacity(0.14), in: Capsule())
                    .fixedSize()
            }
        }
    }

    private var scriptTimelineCard: some View {
        let snap = controller.snapshot
        let steps = snap.scriptSteps
        let stepTotal = max(Int(snap.scriptStepTotal), steps.count)
        let currentIdx = min(Int(snap.scriptStepIndex), max(0, steps.count - 1))
        let currentStep = steps[currentIdx]
        let sumDurationMs = steps.reduce(UInt32(0)) { $0 &+ $1.durationMs }
        let totalDurationMs = snap.scriptTotalDurationMs > 0 ? snap.scriptTotalDurationMs : max(sumDurationMs, 1)
        let maxStepPower = max(steps.map(\.basePowerWatts).max() ?? 100.0, 100.0)

        let remainingInStepMs = currentStep.durationMs > snap.scriptStepElapsedMs
            ? currentStep.durationMs - snap.scriptStepElapsedMs
            : 0
        let remainingInStepSec = Int((remainingInStepMs + 999) / 1000)
        let stepBadgeText: String = {
            if currentStep.isPedaling {
                return "第 \(currentIdx + 1)/\(stepTotal) 段 · \(Int(currentStep.basePowerWatts.rounded()))W / \(Int(currentStep.cadenceRpm.rounded()))rpm"
            } else {
                return "第 \(currentIdx + 1)/\(stepTotal) 段 · 停脚滑行 0W"
            }
        }()
        let stepBadgeColor: Color = currentStep.isPedaling ? .teal : .orange
        let timerText = "已播 \(formatMinutesSeconds(ms: snap.scriptTotalElapsedMs)) / \(formatMinutesSeconds(ms: totalDurationMs)) · 本段剩 \(remainingInStepSec)s"

        return VStack(alignment: .leading, spacing: 8) {
            // Header: Playing title + live timer, plus current step badge
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text("正在播放：\(snap.scriptName)")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.primary)
                    .lineLimit(1)

                Spacer(minLength: 4)

                Text(timerText)
                    .font(.system(.caption2, design: .monospaced).weight(.medium))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }

            HStack(spacing: 6) {
                HStack(spacing: 5) {
                    Circle()
                        .fill(stepBadgeColor)
                        .frame(width: 6, height: 6)
                    Text(stepBadgeText)
                        .font(.system(.caption2, design: .monospaced).weight(.semibold))
                        .foregroundStyle(stepBadgeColor)
                        .lineLimit(1)
                }
                .padding(.horizontal, 7)
                .padding(.vertical, 2.5)
                .background(stepBadgeColor.opacity(0.14), in: Capsule())
                .overlay(
                    Capsule()
                        .stroke(stepBadgeColor.opacity(0.30), lineWidth: 0.75)
                )

                Spacer()
            }

            // Segmented visual power-profile timeline (~48pt bar plot + micro-labels)
            GeometryReader { geo in
                let gap: CGFloat = 3
                let barHeight: CGFloat = 48
                let totalGap = gap * CGFloat(max(0, steps.count - 1))
                let usableWidth = max(1, geo.size.width - totalGap)

                HStack(alignment: .bottom, spacing: gap) {
                    ForEach(Array(steps.enumerated()), id: \.offset) { idx, step in
                        let fraction = CGFloat(step.durationMs) / CGFloat(totalDurationMs)
                        let segWidth = max(1, usableWidth * fraction)
                        let isPast = idx < currentIdx
                        let isCurrent = idx == currentIdx
                        let stepDurationSec = max(1, Int((step.durationMs + 500) / 1000))
                        let stepProgress: CGFloat = {
                            guard isCurrent, step.durationMs > 0 else { return 0 }
                            return min(max(CGFloat(snap.scriptStepElapsedMs) / CGFloat(step.durationMs), 0), 1)
                        }()

                        let normalizedPower = step.isPedaling
                            ? min(max(step.basePowerWatts / maxStepPower, 0.18), 1.0)
                            : 0.22
                        let computedBarHeight = max(10, barHeight * CGFloat(normalizedPower))
                        let microLabel = step.isPedaling
                            ? "\(Int(step.basePowerWatts.rounded()))W · \(stepDurationSec)s"
                            : "停脚 · \(stepDurationSec)s"

                        VStack(spacing: 3) {
                            ZStack(alignment: .bottomLeading) {
                                // Track backdrop
                                RoundedRectangle(cornerRadius: 4, style: .continuous)
                                    .fill(Color.primary.opacity(isCurrent ? 0.08 : 0.04))
                                    .frame(width: segWidth, height: barHeight)

                                // Power bar (past / current / future / coasting)
                                Group {
                                    if isCurrent {
                                        ZStack(alignment: .leading) {
                                            RoundedRectangle(cornerRadius: 4, style: .continuous)
                                                .fill(step.isPedaling ? Color.teal.opacity(0.24) : Color.secondary.opacity(0.18))
                                            Rectangle()
                                                .fill(step.isPedaling ? Color.teal.opacity(0.85) : Color.orange.opacity(0.55))
                                                .frame(width: max(0, segWidth * stepProgress))
                                        }
                                        .clipShape(RoundedRectangle(cornerRadius: 4, style: .continuous))
                                    } else if isPast {
                                        RoundedRectangle(cornerRadius: 4, style: .continuous)
                                            .fill(step.isPedaling ? Color.teal.opacity(0.48) : Color.secondary.opacity(0.28))
                                    } else {
                                        RoundedRectangle(cornerRadius: 4, style: .continuous)
                                            .fill(step.isPedaling ? Color.teal.opacity(0.14) : Color.secondary.opacity(0.12))
                                    }
                                }
                                .frame(width: segWidth, height: computedBarHeight)
                                .overlay(alignment: .center) {
                                    if !step.isPedaling && segWidth >= 28 {
                                        Text("停脚")
                                            .font(.system(size: 8, weight: .bold))
                                            .foregroundStyle(isCurrent ? .primary : .secondary)
                                            .lineLimit(1)
                                    }
                                }

                                // Highlighted border & crisp vertical white playhead on current step
                                if isCurrent {
                                    RoundedRectangle(cornerRadius: 4, style: .continuous)
                                        .stroke(step.isPedaling ? Color.teal : Color.orange, lineWidth: 1.5)
                                        .frame(width: segWidth, height: barHeight)

                                    let playheadX = min(max(segWidth * stepProgress, 1), max(1, segWidth - 1))
                                    Rectangle()
                                        .fill(Color.white)
                                        .frame(width: 2, height: barHeight - 2)
                                        .shadow(color: Color.black.opacity(0.55), radius: 1.5, x: 0, y: 0)
                                        .offset(x: playheadX - 1, y: -1)
                                }
                            }
                            .frame(width: segWidth, height: barHeight)

                            Text(microLabel)
                                .font(.system(size: 9, weight: isCurrent ? .semibold : .medium, design: .monospaced))
                                .foregroundStyle(isCurrent ? .primary : .secondary)
                                .lineLimit(1)
                                .minimumScaleFactor(0.65)
                                .frame(width: segWidth, alignment: .center)
                        }
                        .frame(width: segWidth)
                    }
                }
            }
            .frame(height: 64)
        }
        .padding(10)
        .background(Color.primary.opacity(0.04), in: RoundedRectangle(cornerRadius: 9, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 9, style: .continuous)
                .stroke(Color.teal.opacity(0.28), lineWidth: 1)
        )
    }

    private func formatMinutesSeconds(ms: UInt32) -> String {
        let totalSeconds = Int(ms / 1000)
        let minutes = totalSeconds / 60
        let seconds = totalSeconds % 60
        return String(format: "%d:%02d", minutes, seconds)
    }

    private func scriptChip(_ label: String, preset: ScriptPreset) -> some View {
        let selected = controller.snapshot.activeScript == preset
        return Button {
            controller.selectScriptPreset(preset)
        } label: {
            Text(label)
                .font(.caption2.weight(.semibold))
                .lineLimit(1)
                .padding(.horizontal, 8)
                .padding(.vertical, 4)
                .foregroundStyle(selected ? .white : .primary)
                .background(
                    selected ? Color.teal : Color.primary.opacity(0.07),
                    in: Capsule()
                )
        }
        .buttonStyle(.plain)
    }

    private func telemetryTile(
        title: String,
        value: String,
        unit: String,
        accent: Color,
        badge: String?
    ) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 4) {
                Text(title)
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(.secondary)
                Spacer()
                if let badge {
                    Text(badge)
                        .font(.system(.caption2, design: .monospaced).weight(.semibold))
                        .foregroundStyle(accent)
                        .padding(.horizontal, 5)
                        .padding(.vertical, 1)
                        .background(accent.opacity(0.14), in: Capsule())
                        .lineLimit(1)
                }
            }

            HStack(alignment: .firstTextBaseline, spacing: 4) {
                Text(value)
                    .font(.system(size: 26, weight: .bold, design: .monospaced))
                    .foregroundStyle(.primary)
                    .minimumScaleFactor(0.75)
                    .lineLimit(1)
                Text(unit)
                    .font(.caption.weight(.medium))
                    .foregroundStyle(.secondary)
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(accent.opacity(0.06), in: RoundedRectangle(cornerRadius: 9, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 9, style: .continuous)
                .stroke(accent.opacity(0.18), lineWidth: 1)
        )
    }

    private func sliderRow(
        title: String,
        valueText: String,
        value: Binding<Double>,
        range: ClosedRange<Double>,
        step: Double,
        tint: Color,
        disabled: Bool = false,
        statusTag: String? = nil,
        statusTagColor: Color = .teal
    ) -> some View {
        HStack(spacing: 8) {
            Text(title)
                .font(.caption.weight(.medium))
                .frame(width: 56, alignment: .leading)

            Slider(value: value, in: range, step: step)
                .tint(tint)
                .disabled(disabled)

            Text(valueText)
                .font(.system(.caption, design: .monospaced).weight(.semibold))
                .frame(width: 68, alignment: .trailing)

            if let statusTag {
                Text(statusTag)
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(statusTagColor)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(statusTagColor.opacity(0.14), in: Capsule())
                    .overlay(
                        Capsule()
                            .stroke(statusTagColor.opacity(0.32), lineWidth: 0.75)
                    )
                    .fixedSize()
            }
        }
    }

    private func profileChip(_ label: String, profile: SimProfile) -> some View {
        let selected = controller.snapshot.profile == profile
        return Button {
            controller.selectProfile(profile)
        } label: {
            Text(label)
                .font(.caption.weight(.semibold))
                .frame(maxWidth: .infinity)
                .padding(.vertical, 6)
                .padding(.horizontal, 6)
                .foregroundStyle(selected ? .white : .primary)
                .background(
                    selected ? Color.accentColor : Color.primary.opacity(0.06),
                    in: RoundedRectangle(cornerRadius: 7, style: .continuous)
                )
        }
        .buttonStyle(.plain)
    }

    private func faultToggleButton(_ label: String, isActive: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 4) {
                Circle()
                    .fill(isActive ? Color.white : Color.red.opacity(0.45))
                    .frame(width: 6, height: 6)
                Text(label)
                    .font(.caption.weight(.semibold))
                    .lineLimit(1)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 6)
            .padding(.horizontal, 6)
            .foregroundStyle(isActive ? .white : .primary)
            .background(
                isActive ? Color.red : Color.primary.opacity(0.06),
                in: RoundedRectangle(cornerRadius: 7, style: .continuous)
            )
            .overlay(
                RoundedRectangle(cornerRadius: 7, style: .continuous)
                    .stroke(isActive ? Color.red : Color.primary.opacity(0.12), lineWidth: 1)
            )
        }
        .buttonStyle(.plain)
    }

    private func actionFaultButton(_ label: String, icon: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 4) {
                Image(systemName: icon)
                    .font(.caption2)
                Text(label)
                    .font(.caption.weight(.semibold))
                    .lineLimit(1)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 6)
            .padding(.horizontal, 6)
            .foregroundStyle(.orange)
            .background(Color.orange.opacity(0.12), in: RoundedRectangle(cornerRadius: 7, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 7, style: .continuous)
                    .stroke(Color.orange.opacity(0.32), lineWidth: 1)
            )
        }
        .buttonStyle(.plain)
    }

    private func logRow(_ entry: ProtocolLogEntry) -> some View {
        let dirLabel: String
        let dirColor: Color
        switch entry.direction {
        case .rx:
            dirLabel = "RX"
            dirColor = .cyan
        case .tx:
            dirLabel = "TX"
            dirColor = .green
        case .sys:
            dirLabel = "SYS"
            dirColor = .orange
        }

        return HStack(alignment: .firstTextBaseline, spacing: 5) {
            Text("#\(entry.seq)")
                .foregroundStyle(.secondary)
            Text(dirLabel)
                .fontWeight(.bold)
                .foregroundStyle(dirColor)
            Text("[\(entry.characteristic)]")
                .foregroundStyle(.secondary)
            if !entry.hex.isEmpty {
                Text(entry.hex)
                    .foregroundStyle(.primary)
            }
            Text(entry.decoded)
                .foregroundStyle(.secondary)
        }
        .font(.system(size: 11, design: .monospaced))
        .textSelection(.enabled)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func statusPill(icon: String, text: String, tint: Color) -> some View {
        HStack(spacing: 4) {
            Image(systemName: icon)
                .font(.caption2)
            Text(text)
                .font(.caption2.weight(.medium))
                .lineLimit(1)
        }
        .foregroundStyle(tint)
        .padding(.horizontal, 7)
        .padding(.vertical, 3)
        .background(tint.opacity(0.12), in: Capsule())
    }

    private func warningBanner(text: String, tint: Color) -> some View {
        HStack(alignment: .top, spacing: 6) {
            Image(systemName: "exclamationmark.triangle.fill")
                .font(.caption)
                .foregroundStyle(tint)
            Text(text)
                .font(.caption)
                .foregroundStyle(.primary)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        .padding(8)
        .background(tint.opacity(0.14), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 8, style: .continuous)
                .stroke(tint.opacity(0.35), lineWidth: 1)
        )
    }

    #if os(iOS)
    private var oledDimVeilOverlay: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            VStack(spacing: 14) {
                HStack(spacing: 6) {
                    Circle()
                        .fill(controller.displayState.isAdvertising ? Color.green : Color.gray)
                        .frame(width: 8, height: 8)
                    Text(controller.displayState.broadcastName)
                        .font(.system(.caption, design: .monospaced))
                        .foregroundStyle(.white.opacity(0.55))
                }
                Text("\(controller.snapshot.instantPowerWatts) W  ·  \(controller.snapshot.heartRateBpm) BPM")
                    .font(.system(.title3, design: .monospaced).weight(.semibold))
                    .foregroundStyle(.white.opacity(0.45))
                Text("暗屏省电运行中 · 轻点任意位置恢复控制台")
                    .font(.caption2)
                    .foregroundStyle(.white.opacity(0.35))
            }
        }
        .contentShape(Rectangle())
        .onTapGesture {
            withAnimation {
                controller.dimOverlayEnabled = false
            }
        }
    }
    #endif

    // MARK: - Helpers

    private var statusLampColor: Color {
        if controller.displayState.isAdvertising {
            return .green
        }
        if !controller.displayState.isAuthorized || !controller.displayState.isPoweredOn {
            return .orange
        }
        return .secondary
    }

    private var broadcastStatusLabel: String {
        if controller.displayState.isAdvertising {
            return "广播中"
        }
        if controller.isBroadcastRequested {
            return "准备中"
        }
        return "未广播"
    }

    private var broadcastStatusColor: Color {
        if controller.displayState.isAdvertising {
            return .green
        }
        if controller.isBroadcastRequested {
            return .orange
        }
        return .secondary
    }

    private var controlModeBadgeColor: Color {
        switch controller.snapshot.controlMode {
        case .freeRide: return .gray
        case .erg: return .orange
        case .sim: return .blue
        case .resistance: return .purple
        }
    }

    private var powerControlBadge: String? {
        if let erg = controller.ergTargetWatts {
            return "ERG \(erg)W"
        }
        if let grade = controller.simGradePercent {
            return String(format: "SIM %.1f%%", grade)
        }
        if let level = controller.resistanceLevel {
            return "RES \(level)"
        }
        return nil
    }

    private var platformWindowBackground: Color {
        #if os(macOS)
        return Color(nsColor: .windowBackgroundColor)
        #else
        return Color(uiColor: .systemGroupedBackground)
        #endif
    }

    private var platformCardBackground: Color {
        #if os(macOS)
        return Color(nsColor: .controlBackgroundColor)
        #else
        return Color(uiColor: .secondarySystemGroupedBackground)
        #endif
    }

    private func applyEditedName() {
        controller.setAdvertisingName(controller.advertisingNameInput)
        isEditingName = false
    }

    private func copyLogsToClipboard() {
        let text = controller.exportLogsText()
        #if os(macOS)
        let pb = NSPasteboard.general
        pb.clearContents()
        pb.setString(text, forType: .string)
        #elseif os(iOS)
        UIPasteboard.general.string = text
        #endif
        copiedFeedback = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.4) {
            copiedFeedback = false
        }
    }
}

private extension ToggleStyle where Self == SwitchToggleStyle {
    static var checkboxOrSwitchCompact: SwitchToggleStyle { .switch }
}
