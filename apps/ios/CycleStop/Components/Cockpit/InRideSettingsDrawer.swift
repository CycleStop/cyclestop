import CycleStopCore
import SwiftUI

/// In-ride settings drawer opened from the top-right `⚙•` toolbar button (zero blur, Diana v1.1.1 §1.5):
/// - Sticky Header (`骑行设置` + `×`) + Scrollable Body + Sticky Footer (`紧急优雅 3 步卸阻`)
/// - Lightweight controls: 4-preset quick switcher (with `自定义` tag), independent `帧率显示` toggle,
///   compact read-only runtime summary, device status, effective baseline, and sticky emergency release.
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
    let onSelectPreset: (GraphicsPreset) -> Void
    let onToggleShowFps: (Bool) -> Void
    let onEmergencyRelease: () async -> Bool
    let onFocusEndButton: () -> Void
    let onDismiss: () -> Void

    @State private var confirmReleaseStep: Bool = false
    @State private var isReleasing: Bool = false
    @State private var releaseFeedback: String?
    @State private var measuredBodyHeight: CGFloat?

    private let presetOptions: [GraphicsPreset] = [.auto, .low, .standard, .high]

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
            // 1. Sticky Header (never scrolls out of view)
            HStack {
                HStack(spacing: 6) {
                    CycleStopIcon(.settings, size: 15, color: CycleStopCockpitColors.ink)
                    Text("骑行设置")
                        .csFont(.ui(14, weight: .bold))
                        .foregroundStyle(CycleStopCockpitColors.ink)
                }
                Spacer()
                CSCloseButton(cockpitStyle: true, accessibilityLabel: "关闭骑行设置", action: onDismiss)
            }
            .padding(.horizontal, 14)
            .padding(.top, 12)
            .padding(.bottom, 10)

            Rectangle().fill(CockpitVisualTokens.divider).frame(height: 1)

            // 2. Adaptive Content-Hugging Scrollable Middle Body (hugs compact content, scrolls ONLY on overflow; P1-08 zero minHeight floor overflow)
            let bodyMaxHeight = maxHeight.map { max(0, $0 - 122) } ?? 420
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
                drawerBodyContent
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
    }

    private var drawerBodyContent: some View {
        VStack(alignment: .leading, spacing: 10) {
            // 3D Quality Preset Quick Switcher (4-preset + Custom read-only tag)
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 6) {
                    Text("3D 画质")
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

            // Optional World-Driven Scene Atmosphere Switcher (hidden on single-atmosphere worlds & 2D mode)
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

            // Independent FPS Pill Toggle (never alters preset)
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

            // Compact Read-Only Runtime Summary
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
                    Text("设备状态")
                        .csFont(.ui(11, weight: .medium))
                        .foregroundStyle(CycleStopCockpitColors.muted)
                    Spacer()
                    Text(thermalStatusLabel)
                        .csFont(.ui(11, weight: .semibold))
                        .foregroundStyle(CycleStopCockpitColors.muted)
                }
                if !runtimeSnapshot.restrictionReasons.isEmpty {
                    Text(runtimeSnapshot.restrictionReasons.map(GraphicsSettingsResolver.formatRestrictionReasonZh).joined(separator: " · "))
                        .csFont(.ui(10, weight: .semibold))
                        .foregroundStyle(CycleStopPalette.dark.warn)
                        .lineLimit(2)
                }
            }
            .padding(9)
            .background(CockpitVisualTokens.subtleFill)
            .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.sm))

            // Device Connection & Freshness Status
            VStack(alignment: .leading, spacing: 6) {
                Text("设备与传感信号")
                    .csFont(.ui(11, weight: .semibold))
                    .foregroundStyle(CycleStopCockpitColors.muted)

                deviceStatusRow(
                    title: trainerName ?? "智能骑行台",
                    connected: trainerConnected,
                    fresh: trainerFresh
                )
                deviceStatusRow(
                    title: hrName ?? "心率带",
                    connected: hrConnected,
                    fresh: hrFresh
                )

                if !trainerConnected {
                    Button {
                        onDismiss()
                        onFocusEndButton()
                    } label: {
                        HStack(spacing: 6) {
                            CycleStopIcon(.alertTriangle, size: 13, color: CockpitVisualTokens.safetyAlertInk)
                            Text("设备已锁定，结束骑行后可重连")
                                .csFont(.ui(11.5, weight: .semibold))
                        }
                        .foregroundStyle(CockpitVisualTokens.safetyAlertInk)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 8)
                        .csCockpitSurface(.alert, radius: CycleStopRadii.sm)
                    }
                    .buttonStyle(CSPressableButtonStyle())
                }
            }

            Text("更多分辨率、帧率、细节特效与渲染引擎设置请于「设置 › 画面与渲染」调整（下次骑行生效）")
                .csFont(.ui(10.5, weight: .medium))
                .foregroundStyle(CycleStopCockpitColors.muted)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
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

    private func deviceStatusRow(title: String, connected: Bool, fresh: Bool) -> some View {
        let dotColor: Color = {
            if !connected { return CycleStopCockpitColors.red }
            return fresh ? CycleStopCockpitColors.green : CockpitVisualTokens.goldActive
        }()
        let statusText: String = {
            if !connected { return "未连接" }
            return fresh ? "已连接 · 正常" : "已连接 · 等待信号"
        }()

        return HStack(spacing: 8) {
            Circle()
                .fill(dotColor)
                .frame(width: 8, height: 8)
            Text(title)
                .csFont(.ui(12, weight: .semibold))
                .foregroundStyle(CycleStopCockpitColors.ink)
                .lineLimit(1)
            Spacer()
            Text(statusText)
                .csFont(.ui(11, weight: .semibold))
                .foregroundStyle(dotColor)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 7)
        .background(CockpitVisualTokens.subtleFill)
        .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.sm))
    }
}
