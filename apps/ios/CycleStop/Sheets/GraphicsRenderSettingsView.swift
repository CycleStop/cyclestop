import CycleStopCore
import SwiftUI
import UIKit

/// Dedicated "画面与渲染" settings tab extracted as an isolated SwiftUI struct
/// to preserve iPadOS 1MB main-thread stack budget while delivering 1:1 Diana v1.1.1 fidelity.
struct GraphicsRenderSettingsView: View {
    @ObservedObject var preferences: CycleKitPreferencesStore
    let isRideActive: Bool
    let containerWidth: CGFloat

    @Environment(\.cycleStopPalette) private var palette
    @Environment(\.displayScale) private var displayScale
    @State private var measuredWindowSize: CGSize?
    @State private var measuredWindowScale: Double?
    @State private var advancedExpanded: Bool = false
    @State private var showResetAllAlert: Bool = false
    @State private var showNextRideSavedHint: Bool = false
    @State private var statusBanner: String?

    private var graphics: GraphicsPreferences { preferences.graphics }
    private var runtime: GraphicsRuntimeSnapshot { preferences.graphicsRuntime }
    private var resolvedAuto: BaseGraphicsPreset { preferences.resolvedAutoPreset }
    private var activeBase: BaseGraphicsPreset {
        GraphicsSettingsResolver.activeBasePreset(for: graphics, resolvedAutoPreset: resolvedAuto)
    }
    private var interlock: EffectInterlockState {
        GraphicsSettingsResolver.resolveEffectInterlock(graphics: graphics, runtime: runtime)
    }

    private var screenViewport: (width: Double, height: Double, scale: Double) {
        if let size = measuredWindowSize, size.width > 100, size.height > 100 {
            let sc = measuredWindowScale ?? Double(max(1.0, displayScale))
            return (Double(size.width), Double(size.height), sc)
        }
        if let scene = UIApplication.shared.connectedScenes
            .compactMap({ $0 as? UIWindowScene })
            .first(where: { $0.activationState == .foregroundActive })
            ?? UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first {
            let bounds = scene.keyWindow?.bounds ?? scene.screen.bounds
            return (Double(bounds.width), Double(bounds.height), Double(scene.screen.scale))
        }
        return (1180, 820, Double(max(1.0, displayScale)))
    }

    private var resolutionEstimates: [ResolutionPreset: ResolutionTierEstimate] {
        let vp = screenViewport
        return GraphicsSettingsResolver.computeResolutionEstimates(
            viewportWidth: vp.width,
            viewportHeight: vp.height,
            scale: vp.scale,
            deviceMaxPixels: preferences.deviceMaxPixels,
            activeBasePreset: activeBase
        )
    }

    private var useTwoByTwoGrid: Bool {
        containerWidth < 540
    }

    private var presetSubtitle: String {
        switch graphics.preset {
        case .custom:
            return "已按你的单项细节与特效偏好生效，点击上方任意画质档位可复位预设组"
        case .auto:
            return "根据当前设备性能自动匹配（当前：\(resolvedAuto.labelZh)）"
        case .low:
            return "降低场景细节并关闭高耗能光影，优先保障稳定帧率与低发热"
        case .standard:
            return "兼顾流畅帧率与细腻光影，默认关闭水面反射，推荐日常训练使用"
        case .high:
            return "开启完整场景细节、动态光影与水面反射，推荐性能充裕的桌面与新款平板"
        }
    }

    private var duplicateResolutionNote: String? {
        let balDisabled = resolutionEstimates[.balanced]?.disabled == true
        let crispDisabled = resolutionEstimates[.crisp]?.disabled == true
        if balDisabled && crispDisabled {
            return "受本机像素安全上限约束，当前「均衡」与「清晰」均与「省电」绘制尺寸一致，更高档位已自动锁定。"
        }
        if crispDisabled {
            let dupOf = resolutionEstimates[.crisp]?.duplicateOf?.labelZh ?? "均衡"
            return "受本机像素安全上限约束，当前「清晰」与「\(dupOf)」绘制尺寸一致，更高档位已自动锁定。"
        }
        return nil
    }

    private var effectsDifferFromBase: Bool {
        let defs = GraphicsSettingsResolver.effectDefaults(for: activeBase)
        return graphics.shadows != defs.shadows
            || graphics.windParticles != defs.windParticles
            || graphics.waterReflections != defs.waterReflections
            || graphics.msaa != defs.msaa
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            presetSection
            budgetSection
            detailAndEffectsSection
            runtimeAndFpsSection
            advancedSection

            if showNextRideSavedHint || isRideActive {
                infoBar("已保存设置，带有「下次骑行生效」标记的选项将在下次进入 3D 骑行时生效。")
            }

            if let msg = statusBanner {
                Text(msg)
                    .csFont(.ui(12, weight: .semibold))
                    .foregroundStyle(palette.ok)
            }

            globalResetRow
        }
        .background(
            CurrentWindowMetricsObserver { winSize, winScale in
                if winSize.width > 100, winSize.height > 100 {
                    measuredWindowSize = winSize
                    measuredWindowScale = winScale
                }
            }
            .frame(width: 0, height: 0)
        )
        .alert("全部恢复自动？", isPresented: $showResetAllAlert) {
            Button("取消", role: .cancel) {}
            Button("确认恢复", role: .destructive) {
                preferences.graphics = GraphicsSettingsResolver.resetAllToAuto(resolvedAutoPreset: resolvedAuto)
                showNextRideSavedHint = true
                statusBanner = "已全部恢复为自动推荐配置，部分设置将在下次进入骑行时生效。"
            }
        } message: {
            Text("将把画质预设、目标帧率、3D 渲染分辨率、动态分辨率、场景细节、画面特效、帧率显示与渲染引擎全部重置为默认自动基线（不影响账号与历史骑行数据）。")
        }
    }

    // MARK: - Section 1: 画质预设

    private var presetSection: some View {
        sectionCard {
            HStack {
                HStack(spacing: 6) {
                    Text("画质预设")
                        .csFont(.ui(14, weight: .bold))
                        .foregroundStyle(palette.ink)
                    if graphics.preset == .custom {
                        Text("自定义")
                            .csFont(.ui(11, weight: .semibold))
                            .foregroundStyle(palette.ink)
                            .padding(.horizontal, 7)
                            .frame(height: 20)
                            .background(palette.subtle)
                            .clipShape(Capsule())
                            .overlay(Capsule().stroke(palette.borderStrong, lineWidth: 1))
                    }
                }
                Spacer()
                if graphics.preset != .auto {
                    inlineResetButton("恢复自动") {
                        preferences.graphics = GraphicsSettingsResolver.resetPresetGroupToAuto(
                            graphics,
                            resolvedAutoPreset: resolvedAuto
                        )
                    }
                }
            }

            let items: [GraphicsPreset] = [.auto, .low, .standard, .high]
            fourOptionGrid(items: items) { item in
                optionChip(
                    title: item.labelZh,
                    subtitle: nil,
                    selected: graphics.preset == item,
                    disabled: false
                ) {
                    preferences.graphics = GraphicsSettingsResolver.applyPresetSelection(
                        graphics,
                        next: item,
                        resolvedAutoPreset: resolvedAuto
                    )
                }
            }

            Text(presetSubtitle)
                .csFont(.ui(12, weight: .medium))
                .foregroundStyle(palette.ink2)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    // MARK: - Section 2: 帧率与 3D 分辨率

    private var budgetSection: some View {
        sectionCard {
            Text("帧率与 3D 分辨率")
                .csFont(.ui(14, weight: .bold))
                .foregroundStyle(palette.ink)

            // 目标帧率
            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    titleWithNextRide("目标帧率")
                    Spacer()
                    if graphics.targetFps != .auto {
                        inlineResetButton("恢复自动") {
                            var next = graphics
                            next.targetFps = .auto
                            preferences.graphics = next
                            showNextRideSavedHint = true
                        }
                    }
                }

                HStack(spacing: 8) {
                    ForEach(TargetFpsPreference.uiOptions, id: \.self) { opt in
                        optionChip(
                            title: opt.labelZh,
                            subtitle: nil,
                            selected: graphics.targetFps == opt,
                            disabled: false
                        ) {
                            var next = graphics
                            next.targetFps = opt
                            preferences.graphics = next
                            showNextRideSavedHint = true
                        }
                    }
                }

                Text("选择上限不保证每帧达到目标，高负载或高热时受设备性能与温控上限约束。")
                    .csFont(.ui(12, weight: .medium))
                    .foregroundStyle(palette.ink2)
            }

            Rectangle().fill(palette.divider).frame(height: 1)

            // 3D 渲染分辨率
            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    titleWithNextRide("3D 渲染分辨率")
                    Spacer()
                    if graphics.resolutionPreset != .auto {
                        inlineResetButton("恢复自动") {
                            var next = graphics
                            next.resolutionPreset = .auto
                            preferences.graphics = next
                            showNextRideSavedHint = true
                        }
                    }
                }

                Text("仅调整 3D 骑行画布分辨率，仪表 HUD、字幕、设置与触控区域始终保持原生清晰度。")
                    .csFont(.ui(12, weight: .medium))
                    .foregroundStyle(palette.ink2)

                fourOptionGrid(items: ResolutionPreset.allCases) { preset in
                    let est = resolutionEstimates[preset]
                    let dims = est.map { "\($0.width) × \($0.height)" } ?? "-- × --"
                    let isDisabled = est?.disabled == true
                    optionChip(
                        title: preset.labelZh,
                        subtitle: dims,
                        selected: graphics.resolutionPreset == preset,
                        disabled: isDisabled
                    ) {
                        var next = graphics
                        next.resolutionPreset = preset
                        preferences.graphics = next
                        showNextRideSavedHint = true
                    }
                }

                if let note = duplicateResolutionNote {
                    HStack(alignment: .top, spacing: 6) {
                        CycleStopIcon(.info, size: 12, color: palette.ink3)
                            .padding(.top, 2)
                        Text(note)
                            .csFont(.ui(12, weight: .medium))
                            .foregroundStyle(palette.ink3)
                    }
                }
            }

            Rectangle().fill(palette.divider).frame(height: 1)

            // 动态分辨率
            HStack(alignment: .center, spacing: 12) {
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 6) {
                        titleWithNextRide("动态分辨率")
                        if !graphics.dynamicResolution {
                            inlineResetButton("恢复默认") {
                                var next = graphics
                                next.dynamicResolution = true
                                preferences.graphics = next
                                showNextRideSavedHint = true
                            }
                        }
                    }
                    Text("开启后以所选 3D 分辨率为上限，持续掉帧时自动逐级微调稳帧；关闭后固定目标画布，仍保留温控与内存安全保护。")
                        .csFont(.ui(12, weight: .medium))
                        .foregroundStyle(palette.ink2)
                }
                Spacer(minLength: 8)
                Toggle(
                    "动态分辨率",
                    isOn: Binding(
                        get: { graphics.dynamicResolution },
                        set: { value in
                            var next = graphics
                            next.dynamicResolution = value
                            preferences.graphics = next
                            showNextRideSavedHint = true
                        }
                    )
                )
                .labelsHidden()
                .tint(palette.red)
            }
            .frame(minHeight: CSSpacing.minTouchTarget)
        }
    }

    // MARK: - Section 3: 场景细节与画面特效

    private var detailAndEffectsSection: some View {
        sectionCard {
            Text("场景细节与画面特效")
                .csFont(.ui(14, weight: .bold))
                .foregroundStyle(palette.ink)

            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    titleWithNextRide("场景细节")
                    Spacer()
                    if graphics.sceneDetail != .followPreset {
                        inlineResetButton("恢复跟随") {
                            preferences.graphics = GraphicsSettingsResolver.applySceneDetail(
                                graphics,
                                detail: .followPreset,
                                resolvedAutoPreset: resolvedAuto
                            )
                            showNextRideSavedHint = true
                        }
                    }
                }

                fourOptionGrid(items: SceneDetailPreference.allCases) { item in
                    optionChip(
                        title: item.labelZh,
                        subtitle: nil,
                        selected: graphics.sceneDetail == item,
                        disabled: false
                    ) {
                        preferences.graphics = GraphicsSettingsResolver.applySceneDetail(
                            graphics,
                            detail: item,
                            resolvedAutoPreset: resolvedAuto
                        )
                        showNextRideSavedHint = true
                    }
                }

                Text("仅调整植被密度、远景可视距离与模型细节层级，不影响 3D 分辨率、特效开关与目标帧率。")
                    .csFont(.ui(12, weight: .medium))
                    .foregroundStyle(palette.ink2)
            }

            Rectangle().fill(palette.divider).frame(height: 1)

            HStack {
                Text("画面特效")
                    .csFont(.ui(13, weight: .semibold))
                    .foregroundStyle(palette.ink)
                Spacer()
                if effectsDifferFromBase {
                    inlineResetButton("恢复预设默认") {
                        preferences.graphics = GraphicsSettingsResolver.resetEffectsToBasePreset(
                            graphics,
                            resolvedAutoPreset: resolvedAuto
                        )
                    }
                }
            }

            if interlock.compatRestricted {
                infoBar("当前「WebGPU 兼容」模式或设备图形能力受限，已暂停实时阴影、水面反射与抗锯齿（风场与粒子仍可独立使用），切回「自动」或「WebGL2」后自动恢复原有设置。")
            }

            VStack(spacing: 0) {
                effectRow(
                    key: .shadows,
                    title: "实时阴影",
                    subtitle: interlock.shadowsBlocked
                        ? "当前图形引擎暂不支持，已保留你的开关偏好"
                        : "呈现车手、道路与沿途树木的动态光影层次",
                    value: graphics.shadows,
                    blocked: interlock.shadowsBlocked
                )
                Rectangle().fill(palette.divider).frame(height: 1)
                effectRow(
                    key: .windParticles,
                    title: "风场与粒子特效",
                    subtitle: "开启飘叶、树冠风摆与沿途环境微粒动态",
                    value: graphics.windParticles,
                    blocked: interlock.windParticlesBlocked
                )
                Rectangle().fill(palette.divider).frame(height: 1)
                effectRow(
                    key: .waterReflections,
                    title: "水面反射",
                    subtitle: interlock.waterReflectionsBlocked
                        ? "当前图形引擎暂不支持，已保留你的开关偏好"
                        : "渲染湖面与海面的实时天空倒影及景物镜像",
                    value: graphics.waterReflections,
                    blocked: interlock.waterReflectionsBlocked
                )
                Rectangle().fill(palette.divider).frame(height: 1)
                effectRow(
                    key: .msaa,
                    title: "抗锯齿（MSAA）",
                    subtitle: {
                        if interlock.msaaBlockReason == .presetLow {
                            return "「流畅」画质预设下自动关闭抗锯齿，切换至其他画质档位或自定义细节/特效后可开启。"
                        }
                        if interlock.msaaBlocked {
                            return "当前图形引擎暂不支持，已保留你的开关偏好"
                        }
                        return "平滑车架、护栏与远景道路的几何边缘锯齿"
                    }(),
                    value: graphics.msaa,
                    blocked: interlock.msaaBlocked
                )
            }
        }
    }

    // MARK: - Section 4: 性能显示与渲染实况

    private var runtimeAndFpsSection: some View {
        sectionCard {
            Text("性能显示与渲染实况")
                .csFont(.ui(14, weight: .bold))
                .foregroundStyle(palette.ink)

            HStack(alignment: .center, spacing: 12) {
                VStack(alignment: .leading, spacing: 3) {
                    Text("帧率显示")
                        .csFont(.ui(13, weight: .semibold))
                        .foregroundStyle(palette.ink)
                    Text("在 3D 骑行画面边角以轻量胶囊显示实测帧率与实际图形引擎")
                        .csFont(.ui(12, weight: .medium))
                        .foregroundStyle(palette.ink2)
                }
                Spacer(minLength: 8)
                Toggle(
                    "帧率显示",
                    isOn: Binding(
                        get: { graphics.showFps },
                        set: { value in
                            var next = graphics
                            next.showFps = value
                            preferences.graphics = next
                        }
                    )
                )
                .labelsHidden()
                .tint(palette.red)
            }
            .frame(minHeight: CSSpacing.minTouchTarget)

            // 渲染实况详情
            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    Text("渲染实况详情")
                        .csFont(.ui(12, weight: .semibold))
                        .foregroundStyle(palette.ink2)
                    Spacer()
                    if runtime.sessionActive {
                        Text("● 实时")
                            .csFont(.ui(11, weight: .semibold))
                            .foregroundStyle(palette.info)
                            .padding(.horizontal, 8)
                            .frame(height: 20)
                            .background(palette.infoSoft)
                            .clipShape(Capsule())
                    } else if runtime.snapshotType == .lastTrial {
                        Text(lastTrialBadgeText)
                            .csFont(.ui(11, weight: .semibold))
                            .foregroundStyle(palette.ink2)
                            .padding(.horizontal, 8)
                            .frame(height: 20)
                            .background(palette.offSoft)
                            .clipShape(Capsule())
                    }
                }

                if runtime.snapshotType == .none && !runtime.sessionActive {
                    Text("暂无骑行渲染记录，首次进入 3D 骑行后将自动记录实际画布与帧率")
                        .csFont(.ui(12, weight: .medium))
                        .foregroundStyle(palette.ink2)
                } else {
                    runtimeMetricRow(
                        label: "3D 绘制缓冲（目标 / 实际）",
                        value: "目标 \(runtime.targetBufferWidth.map(String.init) ?? "--") × \(runtime.targetBufferHeight.map(String.init) ?? "--") ｜ 实际 \(runtime.actualBufferWidth.map(String.init) ?? "--") × \(runtime.actualBufferHeight.map(String.init) ?? "--")"
                    )
                    runtimeMetricRow(
                        label: "帧率（生效上限 / 实测）",
                        value: "上限 \(runtime.effectiveFpsCap.map(String.init) ?? "--") FPS ｜ 实测 \(runtime.measuredFps.map { String(format: "%.1f FPS", $0) } ?? "-- FPS")"
                    )
                    runtimeMetricRow(
                        label: "实际渲染引擎",
                        value: GraphicsSettingsResolver.formatEngineLabelZh(
                            runtime.effectiveEngine,
                            fallbackTriggered: runtime.engineFallbackTriggered
                        )
                    )
                    runtimeMetricRow(
                        label: "长帧统计（>100 ms）",
                        value: "长帧（>100 ms）：\(runtime.longFrameCountOver100ms) 帧" + (runtime.p95FrameMs.map { " · P95 \($0) ms" } ?? ""),
                        highlightWarn: runtime.longFrameCountOver100ms > 0
                    )
                    runtimeMetricRow(
                        label: "受限与保护原因",
                        value: runtime.restrictionReasons.isEmpty
                            ? "无限制"
                            : runtime.restrictionReasons.map(GraphicsSettingsResolver.formatRestrictionReasonZh).joined(separator: " · "),
                        highlightWarn: !runtime.restrictionReasons.isEmpty
                    )
                }
            }
            .padding(12)
            .background(palette.subtle)
            .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.sm))
            .overlay(
                RoundedRectangle(cornerRadius: CycleStopRadii.sm)
                    .stroke(palette.border, lineWidth: 1)
            )
        }
    }

    // MARK: - Section 5: 高级与兼容性（折叠弱化）

    private var advancedSection: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button {
                withAnimation(.easeInOut(duration: 0.16)) {
                    advancedExpanded.toggle()
                }
            } label: {
                HStack {
                    Text("高级与兼容性")
                        .csFont(.ui(13, weight: .semibold))
                        .foregroundStyle(palette.ink2)
                    Spacer()
                    HStack(spacing: 6) {
                        Text(graphics.renderEngine.summaryLabelZh)
                            .csFont(.ui(12, weight: .medium))
                            .foregroundStyle(palette.ink3)
                        CycleStopIcon(.chevronDown, size: 12, color: palette.ink3)
                            .rotationEffect(.degrees(advancedExpanded ? 180 : 0))
                    }
                }
                .padding(.horizontal, 14)
                .frame(minHeight: CSSpacing.minTouchTarget)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)

            if advancedExpanded {
                Rectangle().fill(palette.divider).frame(height: 1)
                VStack(alignment: .leading, spacing: 10) {
                    HStack {
                        titleWithNextRide("渲染引擎")
                        Spacer()
                        if graphics.renderEngine != .auto {
                            inlineResetButton("恢复自动") {
                                var next = graphics
                                next.renderEngine = .auto
                                preferences.graphics = next
                                showNextRideSavedHint = true
                            }
                        }
                    }

                    engineOptionRow(
                        engine: .auto,
                        title: "自动（推荐 · WebGPU 优先）",
                        subtitle: "硬件支持时优先使用 WebGPU，无法取得适配器时自动保留 WebGL2"
                    )
                    engineOptionRow(
                        engine: .webgpuCompat,
                        title: "WebGPU 兼容",
                        subtitle: "精简图形特性集，适用于旧款显卡或兼容性排查（暂不支持阴影、水面反射与抗锯齿）"
                    )
                    engineOptionRow(
                        engine: .webgl2,
                        title: "WebGL2（传统）",
                        subtitle: "传统图形保底模式，用于低兼容环境自救与画面对照"
                    )

                    infoBar("切换渲染引擎将在下次进入骑行时生效")

                    let engineStatus = "当前生效：\(GraphicsSettingsResolver.formatEngineLabelZh(runtime.effectiveEngine, fallbackTriggered: runtime.engineFallbackTriggered))"
                    Text(engineStatus)
                        .csFont(.ui(12, weight: runtime.engineFallbackTriggered ? .semibold : .medium))
                        .foregroundStyle(runtime.engineFallbackTriggered ? palette.warn : palette.ink3)
                        .padding(.horizontal, runtime.engineFallbackTriggered ? 10 : 0)
                        .padding(.vertical, runtime.engineFallbackTriggered ? 6 : 0)
                        .background(runtime.engineFallbackTriggered ? palette.warnSoft : Color.clear)
                        .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.sm))
                }
                .padding(14)
            }
        }
        .background(palette.subtle)
        .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.md))
        .overlay(
            RoundedRectangle(cornerRadius: CycleStopRadii.md)
                .stroke(palette.border, lineWidth: 1)
        )
    }

    // MARK: - Global Reset Row

    private var globalResetRow: some View {
        HStack(spacing: 12) {
            Text("将全部画面与渲染配置恢复为设备自动推荐值")
                .csFont(.ui(12, weight: .medium))
                .foregroundStyle(palette.ink2)
            Spacer()
            Button {
                showResetAllAlert = true
            } label: {
                Text("全部恢复自动")
                    .csFont(.ui(12.5, weight: .semibold))
                    .foregroundStyle(palette.ink)
                    .padding(.horizontal, 14)
                    .frame(minHeight: CSSpacing.minTouchTarget)
                    .background(palette.card)
                    .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.sm))
                    .overlay(
                        RoundedRectangle(cornerRadius: CycleStopRadii.sm)
                            .stroke(palette.borderStrong, lineWidth: 1)
                    )
            }
            .buttonStyle(CSPressableButtonStyle())
        }
        .padding(.top, 2)
    }

    // MARK: - Helpers

    private var lastTrialBadgeText: String {
        guard let iso = runtime.sampledAt,
              let date = ISO8601DateFormatter().date(from: iso) else {
            return "上次试骑"
        }
        let f = DateFormatter()
        f.dateFormat = "HH:mm"
        return "上次试骑 · \(f.string(from: date))"
    }

    private func sectionCard<Content: View>(@ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            content()
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .csCardSurface(.solid, radius: CycleStopRadii.lg)
    }

    private func titleWithNextRide(_ title: String) -> some View {
        HStack(spacing: 6) {
            Text(title)
                .csFont(.ui(13, weight: .semibold))
                .foregroundStyle(palette.ink)
            Text("下次骑行生效")
                .csFont(.ui(11, weight: .medium))
                .foregroundStyle(palette.info)
                .padding(.horizontal, 7)
                .frame(height: 20)
                .background(palette.infoSoft)
                .clipShape(Capsule())
        }
    }

    private func inlineResetButton(_ title: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .csFont(.ui(12, weight: .semibold))
                .foregroundStyle(palette.info)
                .frame(minHeight: 32)
                .padding(.horizontal, 4)
        }
        .buttonStyle(.plain)
    }

    private func infoBar(_ text: String) -> some View {
        HStack(alignment: .top, spacing: 7) {
            CycleStopIcon(.info, size: 12, color: palette.info)
                .padding(.top, 2)
            Text(text)
                .csFont(.ui(12, weight: .medium))
                .foregroundStyle(palette.info)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.infoSoft)
        .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.sm))
    }

    private func fourOptionGrid<Item: Hashable, Cell: View>(
        items: [Item],
        @ViewBuilder cell: @escaping (Item) -> Cell
    ) -> some View {
        let cols = Array(repeating: GridItem(.flexible(), spacing: 8), count: useTwoByTwoGrid ? 2 : 4)
        return LazyVGrid(columns: cols, spacing: 8) {
            ForEach(items, id: \.self) { item in
                cell(item)
            }
        }
    }

    private func optionChip(
        title: String,
        subtitle: String?,
        selected: Bool,
        disabled: Bool,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            VStack(spacing: 2) {
                Text(title)
                    .csFont(.ui(13, weight: .semibold))
                    .foregroundStyle(disabled ? palette.ink3 : (selected ? palette.red : palette.ink))
                if let subtitle {
                    Text(subtitle)
                        .csFont(.metric(11, weight: .medium))
                        .monospacedDigit()
                        .foregroundStyle(disabled ? palette.ink3 : (selected ? palette.red : palette.ink2))
                }
            }
            .frame(maxWidth: .infinity)
            .frame(minHeight: subtitle == nil ? CSSpacing.minTouchTarget : 52)
            .background(disabled ? palette.offSoft : (selected ? palette.card : palette.subtle))
            .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.sm))
            .overlay(
                RoundedRectangle(cornerRadius: CycleStopRadii.sm)
                    .stroke(selected && !disabled ? palette.red : palette.border, lineWidth: selected && !disabled ? 1.5 : 1)
            )
        }
        .buttonStyle(CSPressableButtonStyle())
        .disabled(disabled)
    }

    private func effectRow(
        key: GraphicsEffectKey,
        title: String,
        subtitle: String,
        value: Bool,
        blocked: Bool
    ) -> some View {
        HStack(alignment: .center, spacing: 12) {
            VStack(alignment: .leading, spacing: 3) {
                Text(title)
                    .csFont(.ui(13, weight: .semibold))
                    .foregroundStyle(blocked ? palette.ink3 : palette.ink)
                Text(subtitle)
                    .csFont(.ui(12, weight: .medium))
                    .foregroundStyle(blocked ? palette.ink3 : palette.ink2)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 8)
            Toggle(
                title,
                isOn: Binding(
                    get: { blocked ? false : value },
                    set: { nextVal in
                        preferences.graphics = GraphicsSettingsResolver.applyEffectToggle(
                            graphics,
                            key: key,
                            enabled: nextVal,
                            resolvedAutoPreset: resolvedAuto
                        )
                    }
                )
            )
            .labelsHidden()
            .tint(palette.red)
            .disabled(blocked)
        }
        .padding(.vertical, 8)
        .frame(minHeight: 52)
    }

    private func runtimeMetricRow(label: String, value: String, highlightWarn: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label)
                .csFont(.ui(11, weight: .medium))
                .foregroundStyle(palette.ink3)
            Text(value)
                .csFont(.metric(12, weight: .semibold))
                .monospacedDigit()
                .foregroundStyle(highlightWarn ? palette.warn : palette.ink)
        }
    }

    private func engineOptionRow(engine: RenderEnginePreference, title: String, subtitle: String) -> some View {
        let selected = graphics.renderEngine == engine
        return Button {
            var next = graphics
            next.renderEngine = engine
            preferences.graphics = next
            showNextRideSavedHint = true
        } label: {
            HStack(alignment: .top, spacing: 10) {
                Circle()
                    .stroke(selected ? palette.red : palette.borderStrong, lineWidth: 2)
                    .overlay(
                        Circle()
                            .fill(selected ? palette.red : Color.clear)
                            .padding(3)
                    )
                    .frame(width: 18, height: 18)
                    .padding(.top, 2)
                VStack(alignment: .leading, spacing: 2) {
                    Text(title)
                        .csFont(.ui(13, weight: .semibold))
                        .foregroundStyle(palette.ink)
                    Text(subtitle)
                        .csFont(.ui(12, weight: .medium))
                        .foregroundStyle(palette.ink2)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
            }
            .padding(10)
            .frame(maxWidth: .infinity, minHeight: 52, alignment: .leading)
            .background(palette.card)
            .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.sm))
            .overlay(
                RoundedRectangle(cornerRadius: CycleStopRadii.sm)
                    .stroke(selected ? palette.red : palette.border, lineWidth: 1)
            )
        }
        .buttonStyle(CSPressableButtonStyle())
    }
}

/// P1-04: Observes the actual current `UIWindow`'s available bounds & `windowScene.screen.scale`
/// so Split View / Slide Over / external display resolution estimates match the live window.
private struct CurrentWindowMetricsObserver: UIViewRepresentable {
    let onChange: (CGSize, Double) -> Void

    func makeUIView(context: Context) -> ObserverView {
        let view = ObserverView()
        view.onChange = onChange
        return view
    }

    func updateUIView(_ uiView: ObserverView, context: Context) {
        uiView.onChange = onChange
        uiView.reportIfReady()
    }

    final class ObserverView: UIView {
        var onChange: ((CGSize, Double) -> Void)?
        private var lastSize: CGSize = .zero
        private var lastScale: Double = 0

        override func didMoveToWindow() {
            super.didMoveToWindow()
            reportIfReady()
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            reportIfReady()
        }

        func reportIfReady() {
            guard let window else { return }
            let size = window.bounds.size
            let scale = Double(window.windowScene?.screen.scale ?? window.traitCollection.displayScale)
            guard size.width > 100, size.height > 100 else { return }
            if abs(size.width - lastSize.width) > 1 || abs(size.height - lastSize.height) > 1 || abs(scale - lastScale) > 0.01 {
                lastSize = size
                lastScale = scale
                let cb = onChange
                DispatchQueue.main.async {
                    cb?(size, scale)
                }
            }
        }
    }
}
