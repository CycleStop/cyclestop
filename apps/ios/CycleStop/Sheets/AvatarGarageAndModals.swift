import CycleStopCore
import SwiftUI
import UIKit

// MARK: - Avatar & Account Sheet (Strictly zero "切换账号" — only standard Login / Logout)

struct AvatarAccountSheet: View {
    @ObservedObject var authManager: OAuthSessionManager
    @ObservedObject var preferences: CycleKitPreferencesStore
    @ObservedObject var shellStore: AppShellStore
    var pendingUploadCount: Int = 0
    var localRecordCount: Int = 0
    var onOpenLocalRideHistory: () -> Void = {}
    var onOpenPacks: () -> Void = {}
    var onOpenAbout: () -> Void = {}
    let onOpenRiderGarage: () -> Void
    let onOpenSettings: () -> Void
    let onOpenPrivacyFeedback: () -> Void
    let onOpenMeSubRoute: (String) -> Void
    let onClearWebState: () -> Void
    let onDismiss: () -> Void

    @Environment(\.cycleStopPalette) private var palette
    @State private var copiedVersion: Bool = false
    @State private var copyResetTask: Task<Void, Never>?

    private var versionBundleInfo: (version: String, build: String?) {
        CycleStopVersionFormatter.bundleVersionInfo()
    }

    private var fullVersionText: String {
        let info = versionBundleInfo
        return formatCycleStopVersion(info.version, build: info.build, format: .full, platform: "iPadOS")
    }

    private var compactVersionText: String {
        let info = versionBundleInfo
        return formatCycleStopVersion(info.version, build: info.build, format: .compact, platform: "iPadOS")
    }

    private var copyableVersionText: String {
        let info = versionBundleInfo
        return formatCycleStopVersion(info.version, build: info.build, format: .copyable, platform: "iPadOS")
    }

    private func triggerCopyVersion() {
        UIPasteboard.general.string = copyableVersionText
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        copiedVersion = true
        copyResetTask?.cancel()
        copyResetTask = Task { @MainActor in
            try? await Task.sleep(nanoseconds: 1_800_000_000)
            guard !Task.isCancelled else { return }
            copiedVersion = false
        }
    }

    var body: some View {
        let buildMode = OpenPackStore.detectBundlePackMode()
        let kit = RiderGarageCatalogSpec.kit(for: preferences.riderAppearance.kitId, buildMode: buildMode)

        return CycleStopBottomSheet(
            maxWidth: 640,
            widthFraction: 0.90,
            maxHeightFraction: 0.88,
            onDismiss: onDismiss
        ) { _, requestDismiss in
            VStack(alignment: .leading, spacing: 0) {
                CSSheetHeader(
                    title: "账号与偏好",
                    useEditorialTitle: true,
                    onDismiss: requestDismiss
                )

                VStack(alignment: .leading, spacing: 14) {
                    // 1. Identity Card
                    HStack(spacing: 12) {
                        Circle()
                            .fill(palette.anchor)
                            .frame(width: 46, height: 46)
                            .overlay(
                                Text(authManager.avatarInitials)
                                    .csFont(.ui(16, weight: .bold))
                                    .foregroundStyle(palette.anchorInk)
                            )
                        VStack(alignment: .leading, spacing: 3) {
                            if CycleKitAuthConstants.community && !authManager.isAuthenticated {
                                Text(CycleKitAuthConstants.disclosure).font(.caption)
                                Toggle("允许手动上传 FIT", isOn: $authManager.requestFitUpload)
                                    .disabled(authManager.isSigningIn)
                            }
                            Text(authManager.isAuthenticated ? authManager.displayName : "未登录 · 离线模式")
                                .csFont(.ui(16, weight: .bold))
                                .foregroundStyle(palette.ink)
                            Text("FTP \(preferences.ftpWatts) W · \(String(format: "%.1f", preferences.riderWeightKg)) kg")
                                .csFont(.metric(12, weight: .bold))
                                .foregroundStyle(palette.ink2)
                        }
                        Spacer()
                        if authManager.isAuthenticated {
                            CSButton(title: "退出登录", icon: .logOut, variant: .danger, size: .compact) {
                                Task {
                                    await authManager.logout()
                                    onClearWebState()
                                }
                            }
                        } else if authManager.isCloudConfigured || CycleKitAuthConstants.community {
                            CSButton(title: "登录 CycleStop", icon: .logIn, variant: .primary, size: .compact) {
                                Task { await authManager.signIn() }
                            }
                        } else {
                            CSBadge(text: "离线访客", tone: .info, fontSize: 11)
                        }
                    }
                    .padding(14)
                    .csCardSurface(.subtle, radius: CycleStopRadii.lg)

                    if let err = authManager.lastErrorMessage {
                        CSInlineBanner(message: err, tone: .error)
                    }

                    // 2. Highlight Card: Rider Garage
                    Button {
                        onOpenRiderGarage()
                    } label: {
                        HStack(spacing: 12) {
                            HStack(spacing: 0) {
                                Color(csHex: kit.primaryHex)
                                Color(csHex: kit.accentHex)
                            }
                            .frame(width: 36, height: 36)
                            .clipShape(Circle())
                            .overlay(Circle().stroke(palette.anchorLine, lineWidth: 1.5))

                            VStack(alignment: .leading, spacing: 2) {
                                Text("我的形象与战车")
                                    .csFont(.ui(15, weight: .bold))
                                    .foregroundStyle(palette.anchorInk)
                                Text(RiderGarageCatalogSpec.formatSummary(preferences.riderAppearance, buildMode: buildMode))
                                    .csFont(.ui(12, weight: .medium))
                                    .foregroundStyle(palette.anchorMuted)
                            }
                            Spacer()
                            CycleStopIcon(.chevronRight, size: 14, color: palette.anchorMuted)
                        }
                        .padding(14)
                        .background(palette.anchor)
                        .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.lg))
                    }
                    .buttonStyle(CSPressableButtonStyle())

                    // 3. Action Rows (Local Data Sovereignty + Preferences + Diagnostics + Cloud Profile)
                    VStack(spacing: 8) {
                        accountActionRow(
                            title: "本地骑行记录与 FIT",
                            subtitle: pendingUploadCount > 0
                                ? "本机 \(max(localRecordCount, pendingUploadCount)) 条记录 · \(pendingUploadCount) 条待上传 · 离线可导出 .FIT"
                                : "查看离线骑行记录、导出本地 .FIT 与显式云端上传",
                            icon: .download,
                            badgeText: pendingUploadCount > 0 ? "\(pendingUploadCount) 待传" : nil
                        ) {
                            onOpenLocalRideHistory()
                        }
                        accountActionRow(title: "训练偏好与外观设置", subtitle: "浅/暗主题 · 皮肤/HUD 资产包 · FTP 与体重", icon: .sliders) {
                            onOpenSettings()
                        }
                        HStack(spacing: 8) {
                            compactAccountPill(title: "开放资产包", subtitle: "场景 · 车手 · 皮肤 · HUD", icon: .sparkles) {
                                onOpenPacks()
                            }
                            compactAccountPill(title: "关于与致谢", subtitle: "署名 · 第三方声明", icon: .award) {
                                onOpenAbout()
                            }
                        }
                        accountActionRow(title: "隐私与诊断调试", subtitle: "隐私声明 · 诊断调试 · 提交反馈 · 导出离线诊断包", icon: .shieldCheck) {
                            onOpenPrivacyFeedback()
                        }
                        if !CycleKitAuthConstants.community && authManager.isAuthenticated {
                            accountActionRow(title: "个人主页与账号资料", subtitle: "查看云端同步的个人资料与训练档案", icon: .channelPerformance) {
                                onOpenMeSubRoute("/me/basic")
                            }
                        }
                    }

                    #if DEBUG
                    Rectangle().fill(palette.divider).frame(height: 1)
                    Toggle("本地 5173 联调模式（Debug）", isOn: $shellStore.local5173Enabled)
                        .csFont(.ui(13, weight: .semibold))
                        .tint(palette.red)
                    if shellStore.local5173Enabled {
                        TextField("http://127.0.0.1:5173", text: $shellStore.customDebugOrigin)
                            .textFieldStyle(.roundedBorder)
                            .csFont(.metric(12, weight: .medium))
                    }
                    #endif
                }
                .padding(.horizontal, 20)
                .padding(.top, 14)
                .padding(.bottom, 14)

                // 4. Footer Version Row (Diana CS-VERSION-BUILD-2026-12-31)
                Rectangle().fill(palette.divider).frame(height: 1)
                HStack(spacing: 20) {
                    Button {
                        triggerCopyVersion()
                    } label: {
                        HStack(spacing: 6) {
                            if copiedVersion {
                                Text("已复制版本号 ✓")
                                    .csFont(.ui(12, weight: .medium))
                                    .monospacedDigit()
                                    .foregroundStyle(palette.ok)
                                    .lineLimit(1)
                            } else {
                                ViewThatFits(in: .horizontal) {
                                    Text(fullVersionText)
                                        .csFont(.ui(12, weight: .medium))
                                        .monospacedDigit()
                                        .foregroundStyle(palette.ink3)
                                        .lineLimit(1)
                                    Text(compactVersionText)
                                        .csFont(.ui(12, weight: .medium))
                                        .monospacedDigit()
                                        .foregroundStyle(palette.ink3)
                                        .lineLimit(1)
                                        .minimumScaleFactor(0.9)
                                }
                                CycleStopIcon(.copy, size: 12, color: palette.ink3.opacity(0.50))
                            }
                        }
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("复制版本号 \(fullVersionText)")
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 20)
                .frame(minHeight: 48)
                .onDisappear {
                    copyResetTask?.cancel()
                }
            }
        }
    }

    private func accountActionRow(
        title: String,
        subtitle: String,
        icon: CSIconName,
        badgeText: String? = nil,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            HStack(spacing: 12) {
                CycleStopIcon(icon, size: 16, color: palette.ink)
                    .frame(width: 34, height: 34)
                    .background(palette.subtle)
                    .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.sm))
                VStack(alignment: .leading, spacing: 2) {
                    Text(title)
                        .csFont(.ui(14, weight: .bold))
                        .foregroundStyle(palette.ink)
                    Text(subtitle)
                        .csFont(.ui(11.5, weight: .medium))
                        .foregroundStyle(palette.ink2)
                        .lineLimit(1)
                }
                Spacer()
                if let badgeText, !badgeText.isEmpty {
                    CSBadge(text: badgeText, tone: .warn, fontSize: 10.5)
                }
                CycleStopIcon(.chevronRight, size: 13, color: palette.ink3)
            }
            .padding(11)
            .frame(minHeight: CSSpacing.minTouchTarget)
            .csCardSurface(.subtle, radius: CycleStopRadii.md)
        }
        .buttonStyle(CSPressableButtonStyle(pressedScale: 0.99))
    }

    private func compactAccountPill(
        title: String,
        subtitle: String,
        icon: CSIconName,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            HStack(spacing: 9) {
                CycleStopIcon(icon, size: 15, color: palette.ink)
                    .frame(width: 30, height: 30)
                    .background(palette.subtle)
                    .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.sm))
                VStack(alignment: .leading, spacing: 1) {
                    Text(title)
                        .csFont(.ui(13.5, weight: .bold))
                        .foregroundStyle(palette.ink)
                        .lineLimit(1)
                    Text(subtitle)
                        .csFont(.ui(10.5, weight: .medium))
                        .foregroundStyle(palette.ink2)
                        .lineLimit(1)
                }
                Spacer(minLength: 2)
                CycleStopIcon(.chevronRight, size: 12, color: palette.ink3)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity, minHeight: CSSpacing.minTouchTarget)
            .csCardSurface(.subtle, radius: CycleStopRadii.md)
        }
        .buttonStyle(CSPressableButtonStyle(pressedScale: 0.99))
    }
}

// MARK: - Rider Garage Sheet

struct RiderGarageSheet: View {
    let currentAppearance: RiderAppearanceState
    let openPackStore: OpenPackStore?
    let onSave: (RiderAppearanceState) -> Void
    let onDismiss: () -> Void

    @Environment(\.cycleStopPalette) private var palette
    @State private var draft: RiderAppearanceState

    init(
        currentAppearance: RiderAppearanceState,
        openPackStore: OpenPackStore? = nil,
        onSave: @escaping (RiderAppearanceState) -> Void,
        onDismiss: @escaping () -> Void
    ) {
        self.currentAppearance = currentAppearance
        self.openPackStore = openPackStore
        self.onSave = onSave
        self.onDismiss = onDismiss
        _draft = State(initialValue: currentAppearance)
    }

    var body: some View {
        let buildMode = openPackStore?.buildMode ?? OpenPackStore.detectBundlePackMode()
        let availableKits = RiderGarageCatalogSpec.kits(for: buildMode)
        let availableBikes = RiderGarageCatalogSpec.bikes(for: buildMode)
        let availableHelmets = RiderGarageCatalogSpec.helmets(for: buildMode)
        let selectedKit = RiderGarageCatalogSpec.kit(for: draft.kitId, buildMode: buildMode)
        let selectedBike = RiderGarageCatalogSpec.bike(for: draft.bikeModelId, buildMode: buildMode)

        return CycleStopBottomSheet(
            maxWidth: 740,
            widthFraction: 0.90,
            maxHeightFraction: 0.88,
            onDismiss: onDismiss
        ) { _, requestDismiss in
            VStack(alignment: .leading, spacing: 0) {
                CSSheetHeader(
                    title: "我的形象与战车",
                    subtitle: "保存后将同步透传至 3D 骑行座舱与多人团骑形象",
                    useEditorialTitle: true,
                    onDismiss: requestDismiss
                )

                VStack(alignment: .leading, spacing: 14) {
                    // Live Rider Pack + Kit/Frame Preview Banner
                    HStack(spacing: 14) {
                        if let riderPreviewURL = openPackStore?.activeRiderPack?.previewImageURL {
                            OpenPackLocalPreviewImage(
                                fileURL: riderPreviewURL,
                                accentColor: Color(csHex: selectedKit.accentHex),
                                contentMode: .fill
                            )
                            .frame(width: 96, height: 72)
                            .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.md))
                            .overlay(
                                RoundedRectangle(cornerRadius: CycleStopRadii.md)
                                    .stroke(palette.anchorLine, lineWidth: 1.2)
                            )
                        } else {
                            HStack(spacing: 0) {
                                Color(csHex: selectedKit.primaryHex)
                                Color(csHex: selectedKit.accentHex)
                            }
                            .frame(width: 48, height: 48)
                            .clipShape(Circle())
                            .overlay(Circle().stroke(palette.anchorLine, lineWidth: 2))
                        }

                        VStack(alignment: .leading, spacing: 3) {
                            HStack(spacing: 6) {
                                Text(openPackStore?.activeRiderPack?.displayName ?? selectedKit.label)
                                    .csFont(.ui(16, weight: .bold))
                                    .foregroundStyle(palette.anchorInk)
                                if let source = openPackStore?.activeRiderPack?.source {
                                    Text(source.hostZoneBadgeZh)
                                        .csFont(.ui(10, weight: .bold))
                                        .foregroundStyle(palette.anchorInk)
                                        .padding(.horizontal, 6)
                                        .padding(.vertical, 2)
                                        .background(Color.white.opacity(0.16))
                                        .clipShape(Capsule())
                                }
                            }
                            Text("\(selectedKit.label) · \(selectedBike.label)（\(selectedBike.tag)）")
                                .csFont(.ui(12, weight: .medium))
                                .foregroundStyle(palette.anchorMuted)
                            if let author = openPackStore?.activeRiderPack?.manifest.author.name {
                                Text("车手包作者：\(author)")
                                    .csFont(.ui(11, weight: .medium))
                                    .foregroundStyle(palette.anchorMuted.opacity(0.88))
                            }
                        }
                        Spacer()
                        VStack(spacing: 4) {
                            HStack(spacing: 0) {
                                Color(csHex: selectedKit.primaryHex)
                                Color(csHex: selectedKit.accentHex)
                            }
                            .frame(width: 32, height: 32)
                            .clipShape(Circle())
                            .overlay(Circle().stroke(palette.anchorLine, lineWidth: 1.2))
                            RoundedRectangle(cornerRadius: 4)
                                .fill(Color(csHex: selectedBike.frameHex))
                                .frame(width: 44, height: 14)
                                .overlay(RoundedRectangle(cornerRadius: 4).stroke(palette.anchorLine, lineWidth: 1))
                        }
                    }
                    .padding(14)
                    .background(palette.anchor)
                    .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.lg))

                    // Rider Open Asset Pack Registry Selector (with verbatim attribution)
                    if let packStore = openPackStore {
                        RiderPackSelectorSection(openPackStore: packStore)
                    }

                    // Kits
                    VStack(alignment: .leading, spacing: 6) {
                        Text(buildMode == .demo ? "几何涂装配色" : "骑行服涂装")
                            .csFont(.ui(12, weight: .bold))
                            .foregroundStyle(palette.ink2)
                        LazyVGrid(columns: [GridItem(.adaptive(minimum: 140), spacing: 8)], spacing: 8) {
                            ForEach(availableKits) { kit in
                                let sel = draft.kitId == kit.id
                                Button { draft.kitId = kit.id } label: {
                                    HStack(spacing: 8) {
                                        HStack(spacing: 0) {
                                            Color(csHex: kit.primaryHex)
                                            Color(csHex: kit.accentHex)
                                        }
                                        .frame(width: 22, height: 22)
                                        .clipShape(Circle())
                                        Text(kit.label)
                                            .csFont(.ui(12.5, weight: sel ? .bold : .medium))
                                            .foregroundStyle(palette.ink)
                                        Spacer()
                                    }
                                    .padding(9)
                                    .background(sel ? palette.redSoft : palette.bg)
                                    .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.sm))
                                    .overlay(RoundedRectangle(cornerRadius: CycleStopRadii.sm).stroke(sel ? palette.redBorder : palette.border, lineWidth: sel ? 1.4 : 1))
                                }
                                .buttonStyle(CSPressableButtonStyle())
                            }
                        }
                    }

                    // Bikes
                    VStack(alignment: .leading, spacing: 6) {
                        Text(buildMode == .demo ? "示范几何车架" : "公路战车")
                            .csFont(.ui(12, weight: .bold))
                            .foregroundStyle(palette.ink2)
                        LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), spacing: 8)], spacing: 8) {
                            ForEach(availableBikes) { bike in
                                let sel = draft.bikeModelId == bike.id
                                Button { draft.bikeModelId = bike.id } label: {
                                    HStack(spacing: 8) {
                                        RoundedRectangle(cornerRadius: 4)
                                            .fill(Color(csHex: bike.frameHex))
                                            .frame(width: 18, height: 18)
                                        VStack(alignment: .leading, spacing: 1) {
                                            Text(bike.label)
                                                .csFont(.ui(12.5, weight: .bold))
                                                .foregroundStyle(palette.ink)
                                            Text(bike.tag)
                                                .csFont(.ui(10.5, weight: .medium))
                                                .foregroundStyle(palette.ink3)
                                        }
                                        Spacer()
                                    }
                                    .padding(9)
                                    .background(sel ? palette.redSoft : palette.bg)
                                    .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.sm))
                                    .overlay(RoundedRectangle(cornerRadius: CycleStopRadii.sm).stroke(sel ? palette.redBorder : palette.border, lineWidth: sel ? 1.4 : 1))
                                }
                                .buttonStyle(CSPressableButtonStyle())
                            }
                        }
                    }

                    VStack(alignment: .leading, spacing: 10) {
                        optionStrip(title: "体型", options: RiderGarageCatalogSpec.bodyProfiles, selected: draft.bodyProfileId) {
                            draft.bodyProfileId = $0
                        }
                        optionStrip(title: "头盔", options: availableHelmets, selected: draft.helmetId) {
                            draft.helmetId = $0
                        }
                    }

                    HStack(spacing: 10) {
                        CSButton(title: "随机搭配", icon: .sparkles, variant: .secondary, size: .regular) {
                            if let rk = availableKits.randomElement(),
                               let rb = availableBikes.randomElement() {
                                draft.kitId = rk.id
                                draft.bikeModelId = rb.id
                            }
                        }
                        Spacer()
                        CSButton(title: "保存形象", icon: .check, variant: .primary, size: .regular) {
                            onSave(draft)
                            requestDismiss()
                        }
                    }
                }
                .padding(.horizontal, 20)
                .padding(.top, 14)
                .padding(.bottom, 18)
            }
        }
    }

    private func optionStrip(
        title: String,
        options: [(id: String, label: String)],
        selected: String,
        onSelect: @escaping (String) -> Void
    ) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(title).csFont(.ui(12, weight: .bold)).foregroundStyle(palette.ink2)
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    ForEach(options, id: \.id) { opt in
                        CSFilterChip(title: opt.label, isSelected: opt.id == selected) {
                            onSelect(opt.id)
                        }
                    }
                }
            }
            .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

// MARK: - Native iPadOS System Share Sheet Presenter

struct ExportedShareFile: Identifiable {
    let id = UUID()
    let url: URL
}

struct ActivityShareSheet: UIViewControllerRepresentable {
    let activityItems: [Any]

    func makeUIViewController(context: Context) -> UIActivityViewController {
        let vc = UIActivityViewController(activityItems: activityItems, applicationActivities: nil)
        if let popover = vc.popoverPresentationController,
           let window = UIApplication.shared.connectedScenes
            .compactMap({ $0 as? UIWindowScene })
            .flatMap(\.windows)
            .first(where: \.isKeyWindow) {
            popover.sourceView = window
            popover.sourceRect = CGRect(
                x: window.bounds.midX,
                y: window.bounds.midY,
                width: 1,
                height: 1
            )
            popover.permittedArrowDirections = []
        }
        return vc
    }

    func updateUIViewController(_ uiViewController: UIActivityViewController, context: Context) {}
}

// MARK: - Settings, Privacy & Feedback Centered Modal

struct SettingsPrivacyFeedbackModal: View {
    enum Tab: String, CaseIterable {
        case settings
        case graphics
        case privacyFeedback

        var labelZh: String {
            switch self {
            case .settings: return "训练与外观"
            case .graphics: return "画面与渲染"
            case .privacyFeedback: return "诊断与反馈"
            }
        }
    }

    @ObservedObject var preferences: CycleKitPreferencesStore
    @ObservedObject var shellStore: AppShellStore
    let authManager: OAuthSessionManager?
    let uploadStore: PendingFitUploadStore?
    let openPackStore: OpenPackStore?
    let webDiagnosticsProvider: (() -> WebBridgeDiagnosticSnapshot)?
    let feedbackClientOverride: SupportFeedbackClient?
    let initialTab: Tab
    let onOpenAbout: (() -> Void)?
    let onStartSceneRoam: (() -> Void)?
    let onDismiss: () -> Void

    @Environment(\.cycleStopPalette) private var palette
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @State private var tab: Tab
    @State private var formState = SupportFeedbackFormState()
    @State private var isSubmittingFeedback: Bool = false
    @State private var exportedDiagnosticFile: ExportedShareFile?

    init(
        preferences: CycleKitPreferencesStore,
        shellStore: AppShellStore,
        authManager: OAuthSessionManager? = nil,
        uploadStore: PendingFitUploadStore? = nil,
        openPackStore: OpenPackStore? = nil,
        webDiagnosticsProvider: (() -> WebBridgeDiagnosticSnapshot)? = nil,
        feedbackClientOverride: SupportFeedbackClient? = nil,
        initialTab: Tab = .settings,
        onOpenAbout: (() -> Void)? = nil,
        onStartSceneRoam: (() -> Void)? = nil,
        onDismiss: @escaping () -> Void
    ) {
        self.preferences = preferences
        self.shellStore = shellStore
        self.authManager = authManager
        self.uploadStore = uploadStore
        self.openPackStore = openPackStore
        self.webDiagnosticsProvider = webDiagnosticsProvider
        self.feedbackClientOverride = feedbackClientOverride
        self.initialTab = initialTab
        self.onOpenAbout = onOpenAbout
        self.onStartSceneRoam = onStartSceneRoam
        self.onDismiss = onDismiss
        _tab = State(initialValue: initialTab)
    }

    var body: some View {
        CycleStopCenteredModal(
            maxWidth: 760,
            widthFraction: 0.88,
            maxHeightFraction: 0.86,
            onDismiss: onDismiss
        ) { containerWidth, requestDismiss in
            VStack(alignment: .leading, spacing: 14) {
                HStack {
                    CSSegmentedControl(
                        options: Tab.allCases.map {
                            CSSegmentedOption(
                                value: $0,
                                title: $0.labelZh,
                                icon: $0 == .settings ? .sliders : ($0 == .graphics ? .viewStandard : .shieldCheck)
                            )
                        },
                        selection: $tab,
                        style: .workbenchPill
                    )
                    Spacer()
                    CSCloseButton(action: requestDismiss)
                }

                Rectangle().fill(palette.divider).frame(height: 1)

                if tab == .settings {
                    settingsContent
                } else if tab == .graphics {
                    GraphicsRenderSettingsView(
                        preferences: preferences,
                        isRideActive: shellStore.activeRideSession != nil,
                        containerWidth: containerWidth
                    )
                } else {
                    privacyFeedbackContent
                }
            }
            .padding(20)
        }
        .sheet(item: $exportedDiagnosticFile) { exported in
            ActivityShareSheet(activityItems: [exported.url])
        }
    }

    private var settingsContent: some View {
        VStack(alignment: .leading, spacing: 14) {
            Toggle("深色外观模式", isOn: $shellStore.isDarkTheme)
                .csFont(.ui(14, weight: .semibold))
                .tint(palette.red)
                .padding(12)
                .csCardSurface(.subtle, radius: CycleStopRadii.md)

            if openPackStore?.buildMode != .demo {
                VStack(alignment: .leading, spacing: 8) {
                    Text("首页视觉场景").csFont(.ui(12, weight: .bold)).foregroundStyle(palette.ink2)
                    HStack(spacing: 10) {
                        ForEach(HomeHeroArt.allCases) { art in
                            let sel = preferences.heroArt == art
                            Button { preferences.heroArt = art } label: {
                                VStack(spacing: 6) {
                                    DesignV2AssetImage(subpath: art.assetSubpath)
                                        .frame(height: 64)
                                        .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.sm))
                                    Text(art.labelZh)
                                        .csFont(.ui(12, weight: sel ? .bold : .medium))
                                        .foregroundStyle(sel ? palette.red : palette.ink)
                                }
                                .padding(8)
                                .frame(maxWidth: .infinity)
                                .background(sel ? palette.redSoft : palette.bg)
                                .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.md))
                                .overlay(RoundedRectangle(cornerRadius: CycleStopRadii.md).stroke(sel ? palette.redBorder : palette.border, lineWidth: sel ? 1.5 : 1))
                            }
                            .buttonStyle(CSPressableButtonStyle())
                        }
                    }
                }
            }

            if let packStore = openPackStore {
                SkinPackSelectorSection(openPackStore: packStore, isDarkTheme: shellStore.isDarkTheme)
                HudPackSelectorSection(openPackStore: packStore)
            }

            if let onOpenAbout {
                let versionInfo = CycleStopVersionFormatter.bundleVersionInfo()
                let compactVersion = formatCycleStopVersion(
                    versionInfo.version,
                    build: versionInfo.build,
                    format: .compact,
                    platform: "iPadOS"
                )
                HStack(spacing: 10) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("关于与致谢 · 第三方声明")
                            .csFont(.ui(13, weight: .bold))
                            .foregroundStyle(palette.ink)
                        Text("查阅全部四域资产包作者署名、贡献者与 THIRD_PARTY_NOTICES")
                            .csFont(.ui(11, weight: .medium))
                            .foregroundStyle(palette.ink2)
                    }
                    Spacer()
                    Text(compactVersion)
                        .csFont(.ui(12, weight: .medium))
                        .monospacedDigit()
                        .foregroundStyle(palette.ink3)
                        .lineLimit(1)
                    CSButton(title: "打开致谢", icon: .award, variant: .secondary, size: .compact) {
                        onOpenAbout()
                    }
                }
                .padding(12)
                .csCardSurface(.subtle, radius: CycleStopRadii.md)
            }

            if horizontalSizeClass == .compact {
                VStack(spacing: 10) {
                    ftpStepperCard
                    riderWeightStepperCard
                }
            } else {
                HStack(spacing: 12) {
                    ftpStepperCard
                    riderWeightStepperCard
                }
            }
        }
    }

    private var ftpStepperCard: some View {
        HStack {
            Text("基准 FTP").csFont(.ui(13.5, weight: .bold)).foregroundStyle(palette.ink)
            Spacer()
            CSStepper(
                valueText: "\(preferences.ftpWatts) W",
                style: .workbenchCard,
                canDecrement: preferences.ftpWatts > 80,
                canIncrement: preferences.ftpWatts < 500,
                valueMinWidth: 58,
                onStep: { dir in
                    preferences.ftpWatts = LaunchPreparationMath.clampFtpWatts(preferences.ftpWatts + dir * 5)
                }
            )
        }
        .padding(12)
        .csCardSurface(.subtle, radius: CycleStopRadii.md)
    }

    private var riderWeightStepperCard: some View {
        HStack {
            Text("车手体重").csFont(.ui(13.5, weight: .bold)).foregroundStyle(palette.ink)
            Spacer()
            CSStepper(
                valueText: String(format: "%.1f kg", preferences.riderWeightKg),
                style: .workbenchCard,
                canDecrement: preferences.riderWeightKg > 35.0,
                canIncrement: preferences.riderWeightKg < 150.0,
                valueMinWidth: 64,
                onStep: { dir in
                    let next = min(max((preferences.riderWeightKg + Double(dir) * 0.5) * 2.0, 70.0), 300.0).rounded() / 2.0
                    preferences.riderWeightKg = next
                }
            )
        }
        .padding(12)
        .csCardSurface(.subtle, radius: CycleStopRadii.md)
    }

    private var privacyFeedbackContent: some View {
        let versionInfo = CycleStopVersionFormatter.bundleVersionInfo()
        let compactVersion = formatCycleStopVersion(
            versionInfo.version,
            build: versionInfo.build,
            format: .compact,
            platform: "iPadOS"
        )
        return VStack(alignment: .leading, spacing: 12) {
            sceneRoamDiagnosticsCard
            privacyCommitmentCard
            feedbackCategorySection
            feedbackInputFieldsSection
            feedbackDiagnosticsToggleCard
            Text("iPadOS · \(compactVersion)")
                .csFont(.ui(12, weight: .medium))
                .monospacedDigit()
                .foregroundStyle(palette.ink3)
                .lineLimit(1)
                .padding(.horizontal, 4)

            if !CycleKitAuthConstants.community, let auth = authManager, !auth.isAuthenticated {
                CSInlineBanner(
                    message: "当前未登录，登录后可直接提交云端反馈；未登录也可一键导出离线脱敏诊断包。",
                    tone: .info,
                    actionTitle: auth.isSigningIn ? "登录中…" : "立即登录"
                ) {
                    Task { await auth.signIn() }
                }
            }

            if let message = formState.noticeMessage, let kind = formState.noticeKind {
                let tone: CSBannerTone = {
                    switch kind {
                    case .ok: return .ok
                    case .warn: return .warn
                    case .error: return .error
                    }
                }()
                CSInlineBanner(message: message, tone: tone)
            }

            feedbackActionRow
        }
    }

    private var sceneRoamDiagnosticsCard: some View {
        let isRideActive = shellStore.activeRideSession != nil
        return VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("启用 3D 场景漫游调试入口")
                        .csFont(.ui(13.5, weight: .bold))
                        .foregroundStyle(palette.ink)
                    Text("开启后在赛段详情页显示 3D 漫游入口（免连接骑行台，不控阻、不记录）")
                        .csFont(.ui(11.5, weight: .medium))
                        .foregroundStyle(palette.ink2)
                }
                Spacer(minLength: 8)
                Toggle("", isOn: $preferences.sceneRoamEnabled)
                    .labelsHidden()
                    .tint(palette.red)
            }
            if preferences.sceneRoamEnabled, let onStartSceneRoam {
                HStack(spacing: 10) {
                    Text(isRideActive ? "骑行进行中暂不可切换漫游" : "快捷进入默认 3D 场景自由巡航与氛围切换")
                        .csFont(.ui(11.5, weight: .medium))
                        .foregroundStyle(palette.ink2)
                    Spacer()
                    CSButton(
                        title: "进入 3D 漫游",
                        icon: .sparkles,
                        variant: .secondary,
                        size: .compact,
                        isDisabled: isRideActive
                    ) {
                        onStartSceneRoam()
                    }
                }
            }
        }
        .padding(12)
        .csCardSurface(.subtle, radius: CycleStopRadii.md)
    }

    private var privacyCommitmentCard: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("数据安全与隐私承诺")
                .csFont(.ui(14, weight: .bold))
                .foregroundStyle(palette.ink)
            Text("CycleStop 仅在您主动授权时通过标准 OAuth 2.1 PKCE 访问云端训练记录，登录凭据严格存于本机硬件 Keychain（禁止 iCloud 跨设备明文迁移）；云端反馈与离线诊断包默认 100% 脱敏，零 Token 与个人凭据泄露。")
                .csFont(.ui(12, weight: .medium))
                .foregroundStyle(palette.ink2)
        }
        .padding(12)
        .csCardSurface(.subtle, radius: CycleStopRadii.md)
    }

    private var feedbackCategorySection: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("问题分类").csFont(.ui(12, weight: .bold)).foregroundStyle(palette.ink2)
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    ForEach(SupportFeedbackCategory.allCases) { cat in
                        CSFilterChip(title: cat.labelZh, isSelected: formState.category == cat) {
                            formState.category = cat
                        }
                    }
                }
                .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private var feedbackInputFieldsSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            VStack(alignment: .leading, spacing: 4) {
                HStack {
                    Text("问题摘要（必填）")
                        .csFont(.ui(12, weight: .bold))
                        .foregroundStyle(palette.ink2)
                    Spacer()
                    Text("\(formState.summary.unicodeScalars.count)/\(SupportFeedbackConstants.summaryMaxChars)")
                        .csFont(.metric(11, weight: .semibold))
                        .foregroundStyle(palette.ink3)
                }
                TextField("简要描述遇到的问题或建议…", text: $formState.summary)
                    .csFont(.ui(13.5, weight: .medium))
                    .textFieldStyle(.roundedBorder)
                    .disabled(isSubmittingFeedback)
                    .onChange(of: formState.summary) { _, next in
                        if next.unicodeScalars.count > SupportFeedbackConstants.summaryMaxChars {
                            formState.summary = SupportFeedbackPayloadBuilder.truncateUnicodeScalars(
                                next,
                                maxScalars: SupportFeedbackConstants.summaryMaxChars
                            )
                        }
                    }
            }

            VStack(alignment: .leading, spacing: 4) {
                HStack {
                    Text("详细描述与复现步骤（选填）")
                        .csFont(.ui(12, weight: .bold))
                        .foregroundStyle(palette.ink2)
                    Spacer()
                    Text("\(formState.description.unicodeScalars.count)/\(SupportFeedbackConstants.descriptionMaxChars)")
                        .csFont(.metric(11, weight: .semibold))
                        .foregroundStyle(palette.ink3)
                }
                ZStack(alignment: .topLeading) {
                    if formState.description.isEmpty {
                        Text("可补充触发时间、所在页面、骑行台型号或异常现象，帮助快速定位…")
                            .csFont(.ui(12.5, weight: .medium))
                            .foregroundStyle(palette.ink3)
                            .padding(.horizontal, 10)
                            .padding(.vertical, 9)
                            .allowsHitTesting(false)
                    }
                    TextEditor(text: $formState.description)
                        .csFont(.ui(13, weight: .medium))
                        .foregroundStyle(palette.ink)
                        .scrollContentBackground(.hidden)
                        .frame(minHeight: 74, maxHeight: 110)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 4)
                        .disabled(isSubmittingFeedback)
                        .onChange(of: formState.description) { _, next in
                            if next.unicodeScalars.count > SupportFeedbackConstants.descriptionMaxChars {
                                formState.description = SupportFeedbackPayloadBuilder.truncateUnicodeScalars(
                                    next,
                                    maxScalars: SupportFeedbackConstants.descriptionMaxChars
                                )
                            }
                        }
                }
                .background(palette.bg)
                .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.sm))
                .overlay(
                    RoundedRectangle(cornerRadius: CycleStopRadii.sm)
                        .stroke(palette.border, lineWidth: 1)
                )
            }
        }
    }

    private var feedbackDiagnosticsToggleCard: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text("附带脱敏诊断日志")
                    .csFont(.ui(13.5, weight: .bold))
                    .foregroundStyle(palette.ink)
                Text("含认证/Keychain 状态码、网页桥接摘要、蓝牙与待上传队列状态，不含任何个人凭据")
                    .csFont(.ui(11.5, weight: .medium))
                    .foregroundStyle(palette.ink2)
            }
            Spacer(minLength: 8)
            Toggle("", isOn: $formState.includeDiagnostics)
                .labelsHidden()
                .tint(palette.red)
                .disabled(isSubmittingFeedback)
        }
        .padding(11)
        .csCardSurface(.subtle, radius: CycleStopRadii.md)
    }

    private var feedbackActionRow: some View {
        let trimmedSummary = formState.summary.trimmingCharacters(in: .whitespacesAndNewlines)
        return HStack(spacing: 10) {
            CSButton(
                title: "导出脱敏诊断包",
                icon: .share,
                variant: .secondary,
                size: .regular,
                isDisabled: isSubmittingFeedback
            ) {
                exportSanitizedDiagnosticBundle()
            }
            Spacer()
            if !CycleKitAuthConstants.community {
                CSButton(
                title: isSubmittingFeedback ? "提交中…" : "提交反馈",
                icon: .check,
                variant: .primary,
                size: .regular,
                isLoading: isSubmittingFeedback,
                isDisabled: isSubmittingFeedback || trimmedSummary.isEmpty
            ) {
                Task { await submitFeedbackToCloud() }
                }
            }
        }
    }

    private func collectDiagnosticsInput() -> CycleKitDiagnosticBundleInput {
        SanitizedDiagnosticsCollector.collect(
            authManager: authManager,
            shellStore: shellStore,
            uploadStore: uploadStore,
            webDiagnostics: webDiagnosticsProvider?()
        )
    }

    private func submitFeedbackToCloud() async {
        guard !CycleKitAuthConstants.community else {
            formState.noticeKind = .warn
            formState.noticeMessage = "社区版仅支持导出离线诊断包"
            return
        }
        guard !isSubmittingFeedback else { return }
        let trimmedSummary = formState.summary.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedSummary.isEmpty else {
            formState.noticeKind = .warn
            formState.noticeMessage = "请先填写问题摘要，或直接导出离线脱敏诊断包。"
            return
        }

        if let auth = authManager, !auth.isAuthenticated {
            _ = auth.reconcileSessionFromVault(trigger: "feedback_submit")
        }

        guard let client = resolveFeedbackClient() else {
            formState.applySubmitOutcome(
                .failed(
                    code: .unauthenticated,
                    message: SupportFeedbackPayloadBuilder.formatErrorMessage(code: .unauthenticated)
                )
            )
            return
        }

        if let auth = authManager, !auth.isAuthenticated {
            formState.applySubmitOutcome(
                .failed(
                    code: .unauthenticated,
                    message: SupportFeedbackPayloadBuilder.formatErrorMessage(code: .unauthenticated)
                )
            )
            return
        }

        isSubmittingFeedback = true
        defer { isSubmittingFeedback = false }

        let diagnosticsInput = collectDiagnosticsInput()
        let payloadData: Data
        do {
            payloadData = try SupportFeedbackPayloadBuilder.buildSubmitPayloadData(
                category: formState.category,
                summary: trimmedSummary,
                description: formState.description,
                includeDiagnostics: formState.includeDiagnostics,
                diagnosticsInput: diagnosticsInput
            )
        } catch SupportFeedbackBuilderError.payloadExceedsBudget {
            formState.applySubmitOutcome(
                .failed(
                    code: .payloadTooLarge,
                    message: SupportFeedbackPayloadBuilder.formatErrorMessage(code: .payloadTooLarge)
                )
            )
            return
        } catch {
            formState.applySubmitOutcome(
                .failed(
                    code: .invalidRequest,
                    message: SupportFeedbackPayloadBuilder.formatErrorMessage(code: .invalidRequest)
                )
            )
            return
        }

        let outcome = await client.submit(payloadData: payloadData, hasDiagnostics: formState.includeDiagnostics)
        formState.applySubmitOutcome(outcome)
    }

    private func resolveFeedbackClient() -> SupportFeedbackClient? {
        if let override = feedbackClientOverride {
            return override
        }
        guard let auth = authManager else { return nil }
        return SupportFeedbackClient(
            tokenRefresher: auth.tokenRefresher,
            platformOrigin: shellStore.platformOriginConfig.apiUpstreamOrigin,
            onSessionRevoked: {
                Task { @MainActor in
                    auth.handleSessionRevoked()
                }
            }
        )
    }

    private func exportSanitizedDiagnosticBundle() {
        let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        let file = docs.appendingPathComponent("cyclestop-ios-diagnostics.json")
        let diagnosticsInput = collectDiagnosticsInput()
        do {
            let data = try SupportFeedbackPayloadBuilder.buildOfflineExportJsonData(
                category: formState.category,
                summary: formState.summary.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                    ? "离线诊断包导出"
                    : formState.summary,
                description: formState.description,
                diagnosticsInput: diagnosticsInput
            )
            try data.write(to: file, options: .atomic)
            formState.noticeKind = .ok
            formState.noticeMessage = "已导出脱敏诊断包：\(file.lastPathComponent)（可通过系统分享保存到「文件」或发送）"
            exportedDiagnosticFile = ExportedShareFile(url: file)
        } catch {
            formState.noticeKind = .error
            formState.noticeMessage = "导出脱敏诊断包失败：\(TokenRedactor.redactLogText(error.localizedDescription))"
        }
    }
}

// MARK: - Home Quick Sheets (Segment Explore, Companion Scene Picker, Ride Again)

struct SegmentExploreQuickSheet: View {
    let sceneGroups: [SceneGroup]
    let onSelectGroup: (SceneGroup) -> Void
    let onDismiss: () -> Void

    @Environment(\.cycleStopPalette) private var palette
    @State private var measuredWidth: CGFloat = 880

    var body: some View {
        CycleStopBottomSheet(
            maxWidth: 880,
            widthFraction: 0.92,
            maxHeightFraction: 0.84,
            onDismiss: onDismiss
        ) { budget, requestDismiss in
            let scrollBudget = SheetViewportMath.resolveScrollableContentMaxHeight(
                surfaceBudgetHeight: budget.contentMaxHeight,
                chromeReserve: 18
            )
            let cols = SheetViewportMath.resolveGridColumnCount(
                containerWidth: Double(measuredWidth),
                horizontalPadding: 40,
                minItemWidth: 220,
                spacing: 12
            )
            let gridH = SheetViewportMath.resolveSegmentExploreGridHeight(
                safeContentHeight: budget.safeContentHeight,
                contentMaxHeight: scrollBudget,
                itemCount: sceneGroups.count,
                columns: cols,
                cardHeight: 116,
                verticalGap: 12,
                topPadding: 10,
                bottomPadding: 10
            )
            let gridItems = Array(repeating: GridItem(.flexible(), spacing: 12), count: cols)

            VStack(alignment: .leading, spacing: 0) {
                CSSheetHeader(
                    title: "赛段探索",
                    badgeText: "\(sceneGroups.count) 大官方世界",
                    useEditorialTitle: true,
                    onDismiss: requestDismiss
                )

                ScrollView {
                    LazyVGrid(columns: gridItems, spacing: 12) {
                        ForEach(sceneGroups) { group in
                            Button {
                                onSelectGroup(group)
                            } label: {
                                HStack(spacing: 8) {
                                    DesignV2AssetImage(subpath: SceneVisualRegistry.sceneArtSubpath(for: group.sceneId))
                                        .frame(width: 74, height: 92)
                                        .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.sm))
                                    VStack(alignment: .leading, spacing: 4) {
                                        Text(group.fullName)
                                            .csFont(.ui(13.5, weight: .bold))
                                            .foregroundStyle(palette.ink)
                                            .lineLimit(1)
                                            .minimumScaleFactor(0.88)
                                        Text(group.biome)
                                            .csFont(.ui(11, weight: .medium))
                                            .foregroundStyle(palette.ink2)
                                            .lineLimit(1)
                                        MiniElevationProfileCanvas(route: group.defaultSegment)
                                            .frame(height: 24)
                                        Text(
                                            String(
                                                format: "%.1fkm · +%dm · %@",
                                                group.defaultSegment.distanceMeters / 1000.0,
                                                Int(group.defaultSegment.elevationGainMeters.rounded()),
                                                SegmentsCatalogModel.formatEstimatedLoad(group.defaultSegment.estimatedLoad)
                                            )
                                        )
                                        .csFont(.metric(10.5, weight: .semibold))
                                        .foregroundStyle(palette.ink2)
                                        .lineLimit(1)
                                        .minimumScaleFactor(0.82)
                                        .allowsTightening(true)
                                    }
                                    Spacer(minLength: 0)
                                }
                                .padding(10)
                                .frame(height: 116)
                                .csCardSurface(.subtle, radius: CycleStopRadii.md)
                            }
                            .buttonStyle(CSPressableButtonStyle(pressedScale: 0.99))
                        }
                    }
                    .padding(.horizontal, 20)
                    .padding(.vertical, 10)
                }
                .frame(height: gridH)
                .padding(.bottom, 10)
            }
            .onGeometryChange(for: CGFloat.self) { proxy in
                proxy.size.width
            } action: { newWidth in
                if newWidth > 100, abs(newWidth - measuredWidth) > 1 {
                    measuredWidth = newWidth
                }
            }
        }
    }
}

struct CompanionScenePickerSheet: View {
    let sceneGroups: [SceneGroup]
    let selectedSceneId: String
    let onSelect: (String) -> Void
    let onDismiss: () -> Void

    @Environment(\.cycleStopPalette) private var palette

    var body: some View {
        CycleStopBottomSheet(
            maxWidth: 760,
            widthFraction: 0.90,
            maxHeightFraction: 0.78,
            onDismiss: onDismiss
        ) { _, requestDismiss in
            VStack(alignment: .leading, spacing: 0) {
                CSSheetHeader(
                    title: "选择伴随骑行场景",
                    useEditorialTitle: true,
                    onDismiss: requestDismiss
                )

                LazyVGrid(columns: [GridItem(.adaptive(minimum: 190), spacing: 10)], spacing: 10) {
                    ForEach(sceneGroups) { g in
                        let sel = g.sceneId == selectedSceneId
                        Button {
                            onSelect(g.sceneId)
                            requestDismiss()
                        } label: {
                            HStack(spacing: 8) {
                                DesignV2AssetImage(subpath: SceneVisualRegistry.sceneArtSubpath(for: g.sceneId))
                                    .frame(width: 48, height: 38)
                                    .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.xs))
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(g.fullName)
                                        .csFont(.ui(13, weight: .bold))
                                        .foregroundStyle(palette.ink)
                                        .lineLimit(1)
                                    Text(g.biome)
                                        .csFont(.ui(11, weight: .medium))
                                        .foregroundStyle(palette.ink2)
                                }
                                Spacer()
                                if sel {
                                    CycleStopIcon(.checkCircle, size: 16, color: palette.red)
                                }
                            }
                            .padding(9)
                            .background(sel ? palette.redSoft : palette.bg)
                            .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.md))
                            .overlay(RoundedRectangle(cornerRadius: CycleStopRadii.md).stroke(sel ? palette.redBorder : palette.border, lineWidth: sel ? 1.4 : 1))
                        }
                        .buttonStyle(CSPressableButtonStyle())
                    }
                }
                .padding(.horizontal, 20)
                .padding(.vertical, 14)
            }
        }
    }
}

struct RideAgainQuickSheet: View {
    let localRecords: [LocalRideRecord]
    let fallbackWorkouts: [CatalogWorkout]
    let onLaunchWorkout: (CatalogWorkout) -> Void
    let onDismiss: () -> Void

    @Environment(\.cycleStopPalette) private var palette

    var body: some View {
        CycleStopBottomSheet(
            maxWidth: 680,
            widthFraction: 0.88,
            maxHeightFraction: 0.78,
            onDismiss: onDismiss
        ) { _, requestDismiss in
            VStack(alignment: .leading, spacing: 0) {
                CSSheetHeader(
                    title: "再次重温",
                    subtitle: "最近骑行与常用基础课程",
                    useEditorialTitle: true,
                    onDismiss: requestDismiss
                )

                VStack(alignment: .leading, spacing: 10) {
                    if !localRecords.isEmpty {
                        ForEach(localRecords.prefix(5)) { rec in
                            HStack {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(rec.title)
                                        .csFont(.ui(14, weight: .bold))
                                        .foregroundStyle(palette.ink)
                                    Text("\(max(1, rec.durationSeconds / 60)) 分 · 负荷 \(rec.loadPoints) · 均功 \(rec.avgPowerW)W")
                                        .csFont(.metric(12, weight: .medium))
                                        .foregroundStyle(palette.ink2)
                                }
                                Spacer()
                                CSButton(title: "再次挑战", icon: .play, variant: .primary, size: .compact) {
                                    if let match = fallbackWorkouts.first(where: { $0.id == rec.workoutId }) ?? fallbackWorkouts.first {
                                        onLaunchWorkout(match)
                                    }
                                }
                            }
                            .padding(12)
                            .csCardSurface(.subtle, radius: CycleStopRadii.md)
                        }
                    } else {
                        Text("本机尚无历史骑行记录，可快速重温以下精选基础课程：")
                            .csFont(.ui(12, weight: .medium))
                            .foregroundStyle(palette.ink2)
                        ForEach(fallbackWorkouts.prefix(4)) { wk in
                            Button {
                                onLaunchWorkout(wk)
                            } label: {
                                HStack {
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(wk.title)
                                            .csFont(.ui(14, weight: .bold))
                                            .foregroundStyle(palette.ink)
                                        Text("\(max(1, wk.durationSeconds / 60)) 分 · 负荷 \(wk.loadPoints)")
                                            .csFont(.metric(12, weight: .medium))
                                            .foregroundStyle(palette.ink2)
                                    }
                                    Spacer()
                                    CycleStopIcon(.play, size: 16, color: palette.red)
                                        .frame(width: 34, height: 34)
                                        .background(palette.redSoft)
                                        .clipShape(Circle())
                                }
                                .padding(12)
                                .csCardSurface(.subtle, radius: CycleStopRadii.md)
                            }
                            .buttonStyle(CSPressableButtonStyle(pressedScale: 0.99))
                        }
                    }
                }
                .padding(.horizontal, 20)
                .padding(.vertical, 14)
            }
        }
    }
}
