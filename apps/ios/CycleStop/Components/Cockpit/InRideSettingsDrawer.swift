import CycleStopCore
import SwiftUI

enum InRideSettingsTab: String, CaseIterable, Identifiable {
    case cockpit
    case devices

    var id: String { rawValue }
    var titleZh: String {
        switch self {
        case .cockpit: return "座舱与画面"
        case .devices: return "设备与重连"
        }
    }
}

struct InRideHrScanCandidate: Identifiable, Equatable {
    let id: String
    let name: String
    let rssi: Int?
    let isLastUsed: Bool
}

/// Build 904 2-Tab In-Ride Settings Drawer (`v2.0.1` · zero blur · `A2+A1` coexistence):
/// - Sticky Header (`骑行设置` + optional single-line squad badge + `×`) + 2-Tab bar (`座舱与画面 | 设备与重连`)
/// - Tab 1 (`座舱与画面`): 6-HUD 2×3 live hot-switch (zero WKWebView reload) + 4-preset 3D quality + atmosphere + FPS + perf summary
/// - Tab 2 (`设备与重连`): single-line squad protection banner + FTMS trainer reconnect (3s soft ramp) + BLE HR 12s inline scan & zero-exit hot-connect
/// - Sticky Footer: `紧急优雅 3 步卸阻` (>= 44pt touch target, always reachable)
struct InRideSettingsDrawer: View {
    let graphics: GraphicsPreferences
    let resolvedAutoPreset: BaseGraphicsPreset
    let runtimeSnapshot: GraphicsRuntimeSnapshot
    let qualityTier: Int
    let trainerConnected: Bool
    let trainerName: String?
    let trainerFresh: Bool
    let hrConnected: Bool
    let hrName: String?
    let hrFresh: Bool
    let ftpWatts: Int
    let riderWeightKg: Double
    let currentFps: Double
    let rendererName: String
    let drawerWidth: CGFloat
    let maxHeight: CGFloat?
    var weatherSpec: WorldWeatherSpec? = nil
    var selectedWeatherId: String? = nil
    var onSelectWeather: ((String) -> Void)? = nil
    var hudPacks: [ValidatedOpenPack] = []
    var activeHudPackId: String? = nil
    var onSelectHudPack: ((OpenPackSelectionKey) -> Void)? = nil
    var squadPeerCount: Int = 0
    var livePowerW: Int? = nil
    var liveCadenceRpm: Int? = nil
    var liveHeartRateBpm: Int? = nil
    var isScanningHr: Bool = false
    var hrCandidates: [InRideHrScanCandidate] = []
    var isReconnectingTrainer: Bool = false
    var deviceActionNotice: String? = nil
    var initialTab: InRideSettingsTab = .cockpit
    var onReconnectTrainer: (() async -> Bool)? = nil
    var onStartHrScan: (() -> Void)? = nil
    var onHotConnectHr: ((InRideHrScanCandidate) async -> Bool)? = nil
    let onSelectPreset: (GraphicsPreset) -> Void
    let onToggleShowFps: (Bool) -> Void
    let onEmergencyRelease: () async -> Bool
    let onFocusEndButton: () -> Void
    let onDismiss: () -> Void

    @State private var selectedTab: InRideSettingsTab = .cockpit
    @State private var confirmReleaseStep: Bool = false
    @State private var isReleasing: Bool = false
    @State private var releaseFeedback: String?
    @State private var measuredBodyHeight: CGFloat?
    @State private var connectingHrId: String?
    @State private var initializedTab: Bool = false

    private let presetOptions: [GraphicsPreset] = [.auto, .low, .standard, .high]

    private var hasDeviceAlertDot: Bool {
        !trainerConnected || !hrConnected
    }

    private var engineTag: String {
        if let eng = runtimeSnapshot.effectiveEngine, !eng.isEmpty {
            return GraphicsSettingsResolver.formatEngineHudTag(eng)
        }
        if rendererName.lowercased().contains("compat") { return "WGPU-C" }
        if rendererName.lowercased().contains("webgpu") { return "WGPU" }
        if !rendererName.isEmpty { return "GL2" }
        return "--"
    }

    private var bufferSummaryText: String {
        if let w = runtimeSnapshot.actualBufferWidth, let h = runtimeSnapshot.actualBufferHeight, w > 0, h > 0 {
            return "\(w)×\(h)"
        }
        return "--×--"
    }

    private var fpsSummaryText: String {
        let fps = runtimeSnapshot.measuredFps ?? (currentFps > 1 ? currentFps : nil)
        let cap = runtimeSnapshot.effectiveFpsCap
        let fpsStr = fps.map { String(format: "%.0f FPS", $0.rounded()) } ?? "初始化中"
        if let cap { return "\(fpsStr) / \(cap)" }
        return fpsStr
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            // 1. Sticky Header + 2-Tab Bar
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 6) {
                    HStack(spacing: 6) {
                        CycleStopIcon(.settings, size: 15, color: CycleStopCockpitColors.ink)
                        Text("骑行设置")
                            .csFont(.ui(14, weight: .bold))
                            .foregroundStyle(CycleStopCockpitColors.ink)
                    }
                    if squadPeerCount > 0 {
                        HStack(spacing: 4) {
                            Circle()
                                .fill(CycleStopCockpitColors.green)
                                .frame(width: 6, height: 6)
                            Text(drawerWidth < 316 ? "\(squadPeerCount)席·不断房" : "\(squadPeerCount) 席小队房 · 不断房")
                                .csFont(.ui(9.5, weight: .bold))
                                .foregroundStyle(CycleStopCockpitColors.green)
                                .lineLimit(1)
                                .fixedSize(horizontal: true, vertical: false)
                        }
                        .padding(.horizontal, 6)
                        .padding(.vertical, 3)
                        .background(CycleStopCockpitColors.green.opacity(0.14))
                        .clipShape(Capsule())
                    }
                    Spacer(minLength: 4)
                    CSCloseButton(cockpitStyle: true, accessibilityLabel: "关闭骑行设置", action: onDismiss)
                }

                HStack(spacing: 6) {
                    ForEach(InRideSettingsTab.allCases) { tab in
                        let isSelected = selectedTab == tab
                        Button {
                            selectedTab = tab
                        } label: {
                            HStack(spacing: 5) {
                                Text(tab.titleZh)
                                    .csFont(.ui(12, weight: .bold))
                                    .foregroundStyle(isSelected ? CockpitVisualTokens.goldActive : CycleStopCockpitColors.muted)
                                if tab == .devices && hasDeviceAlertDot {
                                    Circle()
                                        .fill(!trainerConnected ? CycleStopCockpitColors.red : Color(csHex: 0xF59E0B))
                                        .frame(width: 6, height: 6)
                                }
                            }
                            .frame(maxWidth: .infinity)
                            .frame(height: 36)
                            .background(isSelected ? CockpitVisualTokens.goldActiveBg : CockpitVisualTokens.subtleFill)
                            .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.sm))
                            .overlay(
                                RoundedRectangle(cornerRadius: CycleStopRadii.sm)
                                    .stroke(isSelected ? CockpitVisualTokens.goldActiveBorder : Color.white.opacity(0.08), lineWidth: 1)
                            )
                        }
                        .buttonStyle(CSPressableButtonStyle())
                    }
                }
            }
            .padding(.horizontal, 14)
            .padding(.top, 12)
            .padding(.bottom, 10)

            Rectangle().fill(CockpitVisualTokens.divider).frame(height: 1)

            // 2. Adaptive Content-Hugging Scrollable Middle Body
            let bodyMaxHeight = maxHeight.map { max(0, $0 - 164) } ?? 420
            let resolvedBodyHeight = CGFloat(
                SheetViewportMath.resolveAdaptiveScrollHeight(
                    measuredContentHeight: measuredBodyHeight.map(Double.init),
                    maxHeight: Double(bodyMaxHeight)
                )
            )
            let needsScroll = SheetViewportMath.shouldShowVerticalScrollIndicators(
                measuredContentHeight: measuredBodyHeight.map(Double.init),
                maxHeight: Double(bodyMaxHeight)
            )
            ScrollView(.vertical, showsIndicators: needsScroll) {
                Group {
                    if selectedTab == .cockpit {
                        cockpitTabContent
                    } else {
                        devicesTabContent
                    }
                }
                .frame(maxWidth: .infinity, alignment: .topLeading)
                .fixedSize(horizontal: false, vertical: true)
                .onGeometryChange(for: CGFloat.self) { proxy in
                    proxy.size.height
                } action: { newHeight in
                    let clamped = newHeight.isFinite ? newHeight : 0
                    if clamped > 1, abs(clamped - (measuredBodyHeight ?? 0)) > 0.5 {
                        var tx = Transaction()
                        tx.disablesAnimations = true
                        withTransaction(tx) {
                            measuredBodyHeight = clamped
                        }
                    }
                }
            }
            .scrollBounceBehavior(.basedOnSize)
            .frame(height: resolvedBodyHeight)

            Rectangle().fill(CockpitVisualTokens.divider).frame(height: 1)

            // 3. Sticky Safety Footer (Emergency 3-Step Release ALWAYS pinned & reachable)
            VStack(alignment: .leading, spacing: 6) {
                if confirmReleaseStep {
                    HStack(spacing: 8) {
                        Button {
                            confirmReleaseStep = false
                        } label: {
                            Text("取消")
                                .csFont(.ui(12.5, weight: .bold))
                                .foregroundStyle(CycleStopCockpitColors.muted)
                                .frame(maxWidth: .infinity)
                                .frame(height: CSSpacing.minTouchTarget)
                                .background(CockpitVisualTokens.buttonSurface)
                                .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.sm))
                        }
                        .buttonStyle(CSPressableButtonStyle())

                        Button {
                            guard !isReleasing else { return }
                            isReleasing = true
                            Task { @MainActor in
                                let ok = await onEmergencyRelease()
                                isReleasing = false
                                confirmReleaseStep = false
                                releaseFeedback = ok ? "已发送 3 步安全卸阻指令" : "卸阻指令未确认，请检查骑行台"
                            }
                        } label: {
                            Text(isReleasing ? "正在卸阻…" : "确认立即卸阻")
                                .csFont(.ui(12.5, weight: .bold))
                                .foregroundStyle(CycleStopCockpitColors.ink)
                                .frame(maxWidth: .infinity)
                                .frame(height: CSSpacing.minTouchTarget)
                                .background(CycleStopCockpitColors.red)
                                .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.sm))
                        }
                        .buttonStyle(CSPressableButtonStyle())
                        .disabled(isReleasing)
                    }
                } else {
                    Button {
                        confirmReleaseStep = true
                        releaseFeedback = nil
                    } label: {
                        HStack(spacing: 6) {
                            CycleStopIcon(.shieldOff, size: 14, color: CockpitVisualTokens.safetyAlertInk)
                            Text("紧急优雅 3 步卸阻")
                                .csFont(.ui(12.5, weight: .bold))
                        }
                        .foregroundStyle(CockpitVisualTokens.safetyAlertInk)
                        .frame(maxWidth: .infinity)
                        .frame(height: CSSpacing.minTouchTarget)
                        .csCockpitSurface(.alert, radius: CycleStopRadii.sm)
                    }
                    .buttonStyle(CSPressableButtonStyle())
                }

                if let feedback = releaseFeedback {
                    Text(feedback)
                        .csFont(.ui(11, weight: .semibold))
                        .foregroundStyle(CockpitVisualTokens.goldActive)
                }
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
        }
        .frame(width: drawerWidth)
        .csCockpitSurface(.drawer, radius: CycleStopRadii.lg)
        .onAppear {
            if !initializedTab {
                selectedTab = initialTab
                initializedTab = true
            }
        }
    }

    // MARK: - Tab 1: 座舱与画面 (6-HUD Live Hot-Switch + 3D Quality + FPS + Perf)

    private var cockpitTabContent: some View {
        VStack(alignment: .leading, spacing: 10) {
            if !hudPacks.isEmpty, let onSelectHudPack {
                VStack(alignment: .leading, spacing: 6) {
                    Text("座舱 HUD（\(hudPacks.count) 套一键热切）")
                        .csFont(.ui(11, weight: .semibold))
                        .foregroundStyle(CycleStopCockpitColors.muted)

                    let cols = [GridItem(.flexible(), spacing: 6), GridItem(.flexible(), spacing: 6)]
                    LazyVGrid(columns: cols, spacing: 6) {
                        ForEach(hudPacks) { pack in
                            let selected = pack.packId == activeHudPackId
                            let parts = pack.displayName.split(separator: "·").map { $0.trimmingCharacters(in: .whitespaces) }
                            let title = parts.count >= 2 ? parts[1] : pack.displayName
                            let category = parts.count >= 2 ? parts[0] : pack.manifest.author.name

                            Button {
                                onSelectHudPack(pack.selectionKey)
                            } label: {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(title)
                                        .csFont(.ui(11.5, weight: .bold))
                                        .foregroundStyle(selected ? CockpitVisualTokens.goldActive : CycleStopCockpitColors.ink)
                                        .lineLimit(1)
                                    Text(category)
                                        .csFont(.ui(10, weight: .medium))
                                        .foregroundStyle(CycleStopCockpitColors.muted)
                                        .lineLimit(1)
                                }
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(.horizontal, 8)
                                .padding(.vertical, 7)
                                .frame(minHeight: CSSpacing.minTouchTarget)
                                .background(selected ? CockpitVisualTokens.goldActiveBg : CockpitVisualTokens.subtleFill)
                                .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.sm))
                                .overlay(
                                    RoundedRectangle(cornerRadius: CycleStopRadii.sm)
                                        .stroke(selected ? CockpitVisualTokens.goldActiveBorder : Color.white.opacity(0.08), lineWidth: 1)
                                )
                            }
                            .buttonStyle(CSPressableButtonStyle())
                        }
                    }
                }
            }

            // 3D Quality Preset Quick Switcher
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 6) {
                    Text("3D 画质预设")
                        .csFont(.ui(11, weight: .semibold))
                        .foregroundStyle(CycleStopCockpitColors.muted)
                    if graphics.preset == .custom {
                        Text("自定义")
                            .csFont(.ui(10, weight: .semibold))
                            .foregroundStyle(CycleStopCockpitColors.ink)
                            .padding(.horizontal, 6)
                            .frame(height: 18)
                            .background(CockpitVisualTokens.subtleFill)
                            .clipShape(Capsule())
                    }
                }

                HStack(spacing: 4) {
                    ForEach(presetOptions, id: \.self) { opt in
                        let selected = graphics.preset == opt
                        Button {
                            onSelectPreset(opt)
                        } label: {
                            Text(opt.labelZh)
                                .csFont(.ui(11.5, weight: .bold))
                                .foregroundStyle(selected ? CockpitVisualTokens.goldActive : CycleStopCockpitColors.muted)
                                .frame(maxWidth: .infinity)
                                .frame(height: 36)
                                .background(selected ? CockpitVisualTokens.goldActiveBg : CockpitVisualTokens.subtleFill)
                                .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.sm))
                                .overlay(
                                    RoundedRectangle(cornerRadius: CycleStopRadii.sm)
                                        .stroke(selected ? CockpitVisualTokens.goldActiveBorder : Color.clear, lineWidth: 1)
                                )
                        }
                        .buttonStyle(CSPressableButtonStyle())
                    }
                }
            }

            if let weatherSpec, weatherSpec.options.count >= 2, let onSelectWeather {
                let effectiveWeatherId = SceneWeatherCatalog.resolvedWeatherId(
                    forWorldId: weatherSpec.worldId,
                    selectedWeatherId: selectedWeatherId
                ) ?? weatherSpec.defaultOptionId
                VStack(alignment: .leading, spacing: 6) {
                    Text(weatherSpec.dimensionTitleZh)
                        .csFont(.ui(11, weight: .semibold))
                        .foregroundStyle(CycleStopCockpitColors.muted)
                    HStack(spacing: 4) {
                        ForEach(weatherSpec.options) { opt in
                            let selected = effectiveWeatherId == opt.id
                            Button {
                                if effectiveWeatherId != opt.id {
                                    onSelectWeather(opt.id)
                                }
                            } label: {
                                HStack(spacing: 5) {
                                    AtmosphereVectorIcon(
                                        iconId: opt.iconId,
                                        size: 13,
                                        color: selected ? CockpitVisualTokens.goldActive : CycleStopCockpitColors.muted
                                    )
                                    Text(opt.labelZh)
                                        .csFont(.ui(11.5, weight: .bold))
                                        .foregroundStyle(selected ? CockpitVisualTokens.goldActive : CycleStopCockpitColors.muted)
                                        .lineLimit(1)
                                }
                                .frame(maxWidth: .infinity)
                                .frame(minHeight: CSSpacing.minTouchTarget)
                                .background(selected ? CockpitVisualTokens.goldActiveBg : CockpitVisualTokens.subtleFill)
                                .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.sm))
                                .overlay(
                                    RoundedRectangle(cornerRadius: CycleStopRadii.sm)
                                        .stroke(selected ? CockpitVisualTokens.goldActiveBorder : Color.clear, lineWidth: 1)
                                )
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(CSPressableButtonStyle())
                        }
                    }
                }
            }

            HStack {
                Text("帧率显示")
                    .csFont(.ui(12, weight: .semibold))
                    .foregroundStyle(CycleStopCockpitColors.ink)
                Spacer()
                Toggle(
                    "帧率显示",
                    isOn: Binding(
                        get: { graphics.showFps },
                        set: { onToggleShowFps($0) }
                    )
                )
                .labelsHidden()
                .tint(CockpitVisualTokens.goldActive)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .background(CockpitVisualTokens.subtleFill)
            .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.sm))

            VStack(alignment: .leading, spacing: 5) {
                HStack {
                    Text("有效基准")
                        .csFont(.ui(11, weight: .medium))
                        .foregroundStyle(CycleStopCockpitColors.muted)
                    Spacer()
                    Text("FTP \(ftpWatts) W · \(String(format: "%.1f", riderWeightKg)) kg")
                        .csFont(.metric(11.5, weight: .bold))
                        .monospacedDigit()
                        .foregroundStyle(CycleStopCockpitColors.ink)
                }
                HStack {
                    Text("3D 实时性能")
                        .csFont(.ui(11, weight: .medium))
                        .foregroundStyle(CycleStopCockpitColors.muted)
                    Spacer()
                    Text("\(bufferSummaryText) · \(fpsSummaryText) · \(engineTag)")
                        .csFont(.metric(11, weight: .bold))
                        .monospacedDigit()
                        .foregroundStyle(CycleStopCockpitColors.ink)
                        .lineLimit(1)
                }
                HStack {
                    Text("温控状态")
                        .csFont(.ui(11, weight: .medium))
                        .foregroundStyle(CycleStopCockpitColors.muted)
                    Spacer()
                    Text(thermalStatusLabel)
                        .csFont(.ui(11, weight: .semibold))
                        .foregroundStyle(CycleStopCockpitColors.muted)
                }
            }
            .padding(9)
            .background(CockpitVisualTokens.subtleFill)
            .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.sm))

            Text("更多分辨率、细节特效与渲染引擎请前往「设置 › 画面与渲染」（下次骑行生效）")
                .csFont(.ui(10.5, weight: .medium))
                .foregroundStyle(CycleStopCockpitColors.muted)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
    }

    // MARK: - Tab 2: 设备与重连 (In-Ride Trainer Reconnect + Zero-Exit HR Hot-Connect)

    private var devicesTabContent: some View {
        VStack(alignment: .leading, spacing: 10) {
            if squadPeerCount > 0 {
                // P2-2: Concise single-line squad room protection banner
                Text("当前处于 \(squadPeerCount) 席小队房，补连重连传感器不会退房")
                    .csFont(.ui(11, weight: .semibold))
                    .foregroundStyle(CycleStopCockpitColors.green)
                    .lineLimit(1)
                    .minimumScaleFactor(0.85)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 7)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(CycleStopCockpitColors.green.opacity(0.12))
                    .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.sm))
                    .overlay(
                        RoundedRectangle(cornerRadius: CycleStopRadii.sm)
                            .stroke(CycleStopCockpitColors.green.opacity(0.32), lineWidth: 1)
                    )
            }

            // Trainer Card (P2-2: metric text strictly non-wrapping)
            VStack(alignment: .leading, spacing: 7) {
                HStack(spacing: 6) {
                    Circle()
                        .fill(trainerConnected ? (trainerFresh ? CycleStopCockpitColors.green : CockpitVisualTokens.goldActive) : CycleStopCockpitColors.red)
                        .frame(width: 8, height: 8)
                    Text(trainerName ?? "智能骑行台")
                        .csFont(.ui(12, weight: .bold))
                        .foregroundStyle(CycleStopCockpitColors.ink)
                        .lineLimit(1)
                    Spacer(minLength: 4)
                    Text(trainerMetricText)
                        .csFont(.metric(11.5, weight: .bold))
                        .monospacedDigit()
                        .foregroundStyle(trainerConnected ? CockpitVisualTokens.goldActive : CycleStopCockpitColors.muted)
                        .lineLimit(1)
                        .fixedSize(horizontal: true, vertical: false)
                }

                Text(trainerConnected ? "FTMS 控阻在线 · 遥测实时刷新" : "骑行台已断连 · 一键重连后将以 3 秒软爬坡恢复目标阻力")
                    .csFont(.ui(11, weight: .medium))
                    .foregroundStyle(CycleStopCockpitColors.muted)

                if !trainerConnected {
                    if let onReconnectTrainer {
                        Button {
                            Task { @MainActor in
                                _ = await onReconnectTrainer()
                            }
                        } label: {
                            Text(isReconnectingTrainer ? "正在重连骑行台…" : "重新连接骑行台")
                                .csFont(.ui(12, weight: .bold))
                                .foregroundStyle(Color(csHex: 0x0A0E14))
                                .frame(maxWidth: .infinity)
                                .frame(height: 38)
                                .background(CockpitVisualTokens.goldActive)
                                .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.sm))
                        }
                        .buttonStyle(CSPressableButtonStyle())
                        .disabled(isReconnectingTrainer)
                    } else {
                        Button {
                            onDismiss()
                            onFocusEndButton()
                        } label: {
                            Text("结束骑行后重连")
                                .csFont(.ui(11.5, weight: .bold))
                                .foregroundStyle(CockpitVisualTokens.safetyAlertInk)
                                .frame(maxWidth: .infinity)
                                .frame(height: 36)
                                .csCockpitSurface(.alert, radius: CycleStopRadii.sm)
                        }
                        .buttonStyle(CSPressableButtonStyle())
                    }
                }
            }
            .padding(10)
            .background(CockpitVisualTokens.subtleFill)
            .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.sm))
            .overlay(
                RoundedRectangle(cornerRadius: CycleStopRadii.sm)
                    .stroke(trainerConnected ? Color.white.opacity(0.08) : CycleStopCockpitColors.red.opacity(0.45), lineWidth: 1)
            )

            // Heart Rate Strap Card (Supports zero-exit in-ride 12s scan & hot-connect)
            VStack(alignment: .leading, spacing: 7) {
                HStack(spacing: 6) {
                    Circle()
                        .fill(hrConnected ? (hrFresh ? CycleStopCockpitColors.green : CockpitVisualTokens.goldActive) : Color(csHex: 0xF59E0B))
                        .frame(width: 8, height: 8)
                    Text(hrConnected ? (hrName ?? "心率带") : "心率带 · 未连接")
                        .csFont(.ui(12, weight: .bold))
                        .foregroundStyle(CycleStopCockpitColors.ink)
                        .lineLimit(1)
                    Spacer(minLength: 4)
                    Text(hrConnected ? (liveHeartRateBpm.map { "\($0) bpm" } ?? "— bpm") : "— bpm")
                        .csFont(.metric(11.5, weight: .bold))
                        .monospacedDigit()
                        .foregroundStyle(hrConnected ? CockpitVisualTokens.goldActive : CycleStopCockpitColors.muted)
                        .lineLimit(1)
                        .fixedSize(horizontal: true, vertical: false)
                }

                Text(
                    hrConnected
                        ? "只读 BLE 心率信号在线，可随时原地更换心率带（不中断控阻与 3D 渲染）"
                        : "支持骑行中原地扫描热补连，不中断 3D 画面与控阻，不退出房间，连上后 1 秒内恢复显示。"
                )
                .csFont(.ui(11, weight: .medium))
                .foregroundStyle(CycleStopCockpitColors.muted)
                .fixedSize(horizontal: false, vertical: true)

                if let onStartHrScan {
                    Button(action: onStartHrScan) {
                        Text(isScanningHr ? "扫描中 (12s)…" : (hrConnected ? "扫描更换心率带" : "扫描并补连心率带"))
                            .csFont(.ui(12, weight: .bold))
                            .foregroundStyle(isScanningHr ? CockpitVisualTokens.goldActive : Color(csHex: 0x0A0E14))
                            .frame(maxWidth: .infinity)
                            .frame(height: 38)
                            .background(isScanningHr ? CockpitVisualTokens.goldActiveBg : CockpitVisualTokens.goldActive)
                            .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.sm))
                            .overlay(
                                RoundedRectangle(cornerRadius: CycleStopRadii.sm)
                                    .stroke(CockpitVisualTokens.goldActiveBorder, lineWidth: isScanningHr ? 1 : 0)
                            )
                    }
                    .buttonStyle(CSPressableButtonStyle())
                    .disabled(isScanningHr)
                }

                if !hrCandidates.isEmpty, let onHotConnectHr {
                    VStack(spacing: 6) {
                        ForEach(hrCandidates) { cand in
                            HStack(spacing: 8) {
                                VStack(alignment: .leading, spacing: 1) {
                                    Text(cand.name)
                                        .csFont(.ui(11.5, weight: .bold))
                                        .foregroundStyle(CycleStopCockpitColors.ink)
                                        .lineLimit(1)
                                    Text("\(cand.isLastUsed ? "上次使用 · " : "")BLE HR\(cand.rssi.map { " · \($0) dBm" } ?? "")")
                                        .csFont(.metric(10, weight: .medium))
                                        .foregroundStyle(CycleStopCockpitColors.muted)
                                        .lineLimit(1)
                                }
                                Spacer(minLength: 4)
                                Button {
                                    guard connectingHrId == nil else { return }
                                    connectingHrId = cand.id
                                    Task { @MainActor in
                                        _ = await onHotConnectHr(cand)
                                        connectingHrId = nil
                                    }
                                } label: {
                                    Text(connectingHrId == cand.id ? "连接中…" : "连接")
                                        .csFont(.ui(11.5, weight: .bold))
                                        .foregroundStyle(Color(csHex: 0x0A0E14))
                                        .padding(.horizontal, 12)
                                        .frame(height: 32)
                                        .background(CockpitVisualTokens.goldActive)
                                        .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.sm))
                                }
                                .buttonStyle(CSPressableButtonStyle())
                                .disabled(connectingHrId != nil)
                            }
                            .padding(.horizontal, 9)
                            .padding(.vertical, 6)
                            .background(Color.black.opacity(0.24))
                            .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.sm))
                        }
                    }
                }
            }
            .padding(10)
            .background(CockpitVisualTokens.subtleFill)
            .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.sm))
            .overlay(
                RoundedRectangle(cornerRadius: CycleStopRadii.sm)
                    .stroke(hrConnected ? Color.white.opacity(0.08) : Color(csHex: 0xF59E0B).opacity(0.45), lineWidth: 1)
            )

            if let notice = deviceActionNotice, !notice.isEmpty {
                Text(notice)
                    .csFont(.ui(11, weight: .semibold))
                    .foregroundStyle(CockpitVisualTokens.goldActive)
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
    }

    private var trainerMetricText: String {
        guard trainerConnected else { return "已断连" }
        let p = livePowerW.map { "\($0) W" } ?? "— W"
        let c = liveCadenceRpm.map { "\($0) rpm" } ?? "— rpm"
        return "\(p) · \(c)"
    }

    private var thermalStatusLabel: String {
        switch ProcessInfo.processInfo.thermalState {
        case .nominal: return "温控正常"
        case .fair: return "轻微温热"
        case .serious: return "温度偏高"
        case .critical: return "降频保护"
        @unknown default: return "温控正常"
        }
    }
}
