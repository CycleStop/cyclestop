import CycleStopCore
import SwiftUI

// MARK: - Verbatim Attribution Building Blocks (Card & Full Detail)

struct OpenPackCardAttributionRow: View {
    let attribution: OpenPackAttributionSummary
    var cockpitContrast: Bool = false

    @Environment(\.cycleStopPalette) private var palette

    var body: some View {
        HStack(spacing: 6) {
            Text(attribution.source.hostZoneBadgeZh)
                .csFont(.ui(9.5, weight: .bold))
                .foregroundStyle(cockpitContrast ? CycleStopCockpitColors.ink : palette.red)
                .padding(.horizontal, 6)
                .padding(.vertical, 2)
                .background(cockpitContrast ? Color.white.opacity(0.16) : palette.redSoft)
                .clipShape(Capsule())

            Text("作者：\(attribution.cardAuthorLine)")
                .csFont(.ui(10.5, weight: .semibold))
                .foregroundStyle(cockpitContrast ? CycleStopCockpitColors.ink.opacity(0.92) : palette.ink2)
                .lineLimit(1)

            Spacer(minLength: 4)

            Text(attribution.license)
                .csFont(.metric(9.5, weight: .bold))
                .foregroundStyle(cockpitContrast ? CycleStopCockpitColors.muted : palette.ink3)
                .lineLimit(1)
        }
    }
}

struct OpenPackFullAttributionCard: View {
    let attribution: OpenPackAttributionSummary
    let packId: String?
    let version: String?
    let digest: String?
    var isActive: Bool = false

    @Environment(\.cycleStopPalette) private var palette

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Text(attribution.packName)
                    .csFont(.ui(14, weight: .bold))
                    .foregroundStyle(palette.ink)
                CSBadge(text: attribution.source.hostZoneBadgeZh, tone: attribution.source == .local ? .info : .anchor, fontSize: 10)
                if isActive {
                    CSBadge(text: "当前启用", tone: .ok, fontSize: 10)
                }
                Spacer()
                CSBadge(text: attribution.license, tone: .neutral, fontSize: 10.5)
            }

            // Primary Author verbatim
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text("主要作者：\(attribution.author.name)")
                        .csFont(.ui(12.5, weight: .semibold))
                        .foregroundStyle(palette.ink)
                    if let role = attribution.author.role, !role.isEmpty {
                        Text("(\(role))")
                            .csFont(.ui(11, weight: .medium))
                            .foregroundStyle(palette.ink3)
                    }
                }
                if let home = attribution.homepage, !home.isEmpty {
                    Text("主页：\(home)")
                        .csFont(.metric(11, weight: .medium))
                        .foregroundStyle(palette.info)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
                if let repo = attribution.repository, !repo.isEmpty {
                    Text("仓库：\(repo)")
                        .csFont(.metric(11, weight: .medium))
                        .foregroundStyle(palette.info)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
            }

            // Contributors verbatim
            if !attribution.contributors.isEmpty {
                VStack(alignment: .leading, spacing: 3) {
                    Text("贡献者（\(attribution.contributors.count)）")
                        .csFont(.ui(11.5, weight: .bold))
                        .foregroundStyle(palette.ink2)
                    ForEach(attribution.contributors, id: \.stableId) { contrib in
                        VStack(alignment: .leading, spacing: 1) {
                            Text("• \(contrib.name) — \(contrib.role)")
                                .csFont(.ui(11.5, weight: .semibold))
                                .foregroundStyle(palette.ink)
                            if let note = contrib.contributionNote, !note.isEmpty {
                                Text("  \(note)")
                                    .csFont(.ui(11, weight: .medium))
                                    .foregroundStyle(palette.ink2)
                            }
                        }
                    }
                }
            }

            // Contribution Note verbatim
            if let note = attribution.contributionNote, !note.isEmpty {
                Text("贡献附注：\(note)")
                    .csFont(.ui(11.5, weight: .medium))
                    .foregroundStyle(palette.ink2)
            }

            // Rights Summary verbatim
            if !attribution.rights.isEmpty {
                VStack(alignment: .leading, spacing: 2) {
                    Text("权利声明（\(attribution.rights.count)）")
                        .csFont(.ui(11, weight: .bold))
                        .foregroundStyle(palette.ink2)
                    ForEach(attribution.rights) { r in
                        let attr = r.attributionText.map { " · \($0)" } ?? ""
                        Text("[\(r.id)] \(r.holder) · \(r.license) · \(r.source)\(attr)")
                            .csFont(.ui(10.5, weight: .medium))
                            .foregroundStyle(palette.ink3)
                    }
                }
            }

            if let packId, let version {
                let shortDigest = digest.map { String($0.prefix(23)) + "…" } ?? ""
                Text("\(packId)@\(version)  \(shortDigest)")
                    .csFont(.metric(10, weight: .medium))
                    .foregroundStyle(palette.ink3)
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .csCardSurface(.subtle, radius: CycleStopRadii.md)
    }
}

/// Compact single-line attribution summary with accessible expand/collapse disclosure and
/// height-capped internal ScrollView so full author, contributors, links, contributionNote,
/// and rights are always viewable without pushing or clipping the L2 bottom launch bar on 11" iPad.
struct OpenPackCollapsibleAttributionDisclosure: View {
    let attribution: OpenPackAttributionSummary
    let packId: String?
    let version: String?
    let digest: String?
    var isActive: Bool = true
    var expandedMaxHeight: CGFloat = 152
    @Binding var isExpanded: Bool

    @Environment(\.cycleStopPalette) private var palette

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button {
                withAnimation(.easeInOut(duration: 0.18)) {
                    isExpanded.toggle()
                }
            } label: {
                HStack(spacing: 8) {
                    CSBadge(
                        text: attribution.source.hostZoneBadgeZh,
                        tone: attribution.source == .local ? .info : .anchor,
                        fontSize: 10
                    )
                    Text("作者：\(attribution.cardAuthorLine)")
                        .csFont(.ui(12, weight: .semibold))
                        .foregroundStyle(palette.ink)
                        .lineLimit(1)
                    Text("· \(attribution.license)")
                        .csFont(.metric(11, weight: .bold))
                        .foregroundStyle(palette.ink2)
                        .lineLimit(1)
                    Spacer(minLength: 6)
                    HStack(spacing: 4) {
                        Text(isExpanded ? "收起署名详情" : "展开署名详情")
                            .csFont(.ui(11.5, weight: .bold))
                            .foregroundStyle(palette.info)
                        CycleStopIcon(isExpanded ? .close : .chevronRight, size: 11, color: palette.info)
                    }
                    .fixedSize(horizontal: true, vertical: false)
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 9)
                .frame(maxWidth: .infinity, minHeight: CSSpacing.minTouchTarget, alignment: .leading)
                .csCardSurface(.subtle, radius: CycleStopRadii.md)
            }
            .buttonStyle(CSPressableButtonStyle(pressedScale: 0.99))
            .accessibilityLabel(isExpanded ? "收起资产包署名与权利详情" : "展开资产包署名与权利详情")

            if isExpanded {
                ScrollView(.vertical, showsIndicators: true) {
                    OpenPackFullAttributionCard(
                        attribution: attribution,
                        packId: packId,
                        version: version,
                        digest: digest,
                        isActive: isActive
                    )
                }
                .frame(maxHeight: expandedMaxHeight)
                .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.md))
                .transition(.opacity)
            }
        }
    }
}

// MARK: - Domain Selection Sections (Rider / Skin / HUD)

struct RiderPackSelectorSection: View {
    @ObservedObject var openPackStore: OpenPackStore

    @Environment(\.cycleStopPalette) private var palette

    var body: some View {
        let packs = openPackStore.riderRegistry.packs
        if !packs.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    Text("车手资产包（RiderRegistry）")
                        .csFont(.ui(12.5, weight: .bold))
                        .foregroundStyle(palette.ink2)
                    Spacer()
                    if openPackStore.isSelectionFrozenForRide {
                        CSBadge(text: "骑行中已冻结", tone: .warn, fontSize: 10)
                    }
                }

                if openPackStore.buildMode == .official {
                    let isOfficialDefault = openPackStore.activeRiderPack == nil
                    Button {
                        openPackStore.clearSelection(for: .rider)
                    } label: {
                        HStack(spacing: 8) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text("官方默认车手模型")
                                    .csFont(.ui(13.5, weight: .bold))
                                    .foregroundStyle(palette.ink)
                                Text("保留官方车手与战车 3D 装配，不加载开放车手包覆盖")
                                    .csFont(.ui(11, weight: .medium))
                                    .foregroundStyle(palette.ink2)
                            }
                            Spacer()
                            if isOfficialDefault {
                                CSBadge(text: "当前默认", tone: .ok, fontSize: 10)
                            }
                        }
                        .padding(11)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(isOfficialDefault ? palette.redSoft : palette.bg)
                        .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.md))
                        .overlay(
                            RoundedRectangle(cornerRadius: CycleStopRadii.md)
                                .stroke(isOfficialDefault ? palette.redBorder : palette.border, lineWidth: isOfficialDefault ? 1.5 : 1)
                        )
                    }
                    .buttonStyle(CSPressableButtonStyle(pressedScale: 0.99))
                    .disabled(openPackStore.isSelectionFrozenForRide)
                }

                ForEach(packs) { pack in
                    let binding = openPackStore.manager.resolveRiderPackRuntimeBinding(for: pack)
                    let isSupported = binding?.isViewportAssemblySupported ?? false
                    let selected = isSupported && openPackStore.activeRiderPack?.selectionKey == pack.selectionKey
                    Button {
                        openPackStore.selectPack(pack.selectionKey)
                    } label: {
                        VStack(alignment: .leading, spacing: 6) {
                            HStack(spacing: 8) {
                                Text(pack.displayName)
                                    .csFont(.ui(13.5, weight: .bold))
                                    .foregroundStyle(palette.ink)
                                Spacer()
                                if !isSupported {
                                    CSBadge(text: "暂不支持 3D 装配（不可选用）", tone: .warn, fontSize: 10)
                                } else if selected {
                                    CSBadge(text: "已选用 · 3D 就绪", tone: .ok, fontSize: 10)
                                }
                            }
                            OpenPackCardAttributionRow(attribution: pack.attribution)
                            if let rider = pack.riderEntry {
                                Text("骨架 \(rider.skeletonVersion) · \(rider.bones.count) 骨骼 · \(rider.slots.count) 装备槽 · Draw Calls ≤\(rider.budget.singleRiderDrawCalls) · 宿主控制传动")
                                    .csFont(.metric(10.5, weight: .medium))
                                    .foregroundStyle(palette.ink3)
                            }
                            if let unsupported = binding?.unsupportedReason {
                                Text(unsupported)
                                    .csFont(.ui(11, weight: .semibold))
                                    .foregroundStyle(palette.warn)
                            }
                            if let note = pack.manifest.contributionNote, !note.isEmpty {
                                Text(note)
                                    .csFont(.ui(11, weight: .medium))
                                    .foregroundStyle(palette.ink2)
                                    .lineLimit(2)
                            }
                        }
                        .padding(11)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(selected ? palette.redSoft : palette.bg)
                        .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.md))
                        .overlay(
                            RoundedRectangle(cornerRadius: CycleStopRadii.md)
                                .stroke(selected ? palette.redBorder : palette.border, lineWidth: selected ? 1.5 : 1)
                        )
                        .opacity(isSupported ? 1.0 : 0.72)
                    }
                    .buttonStyle(CSPressableButtonStyle(pressedScale: 0.99))
                    .disabled(!isSupported || openPackStore.isSelectionFrozenForRide)
                }
            }
        }
    }
}

struct SkinPackSelectorSection: View {
    @ObservedObject var openPackStore: OpenPackStore
    let isDarkTheme: Bool

    @Environment(\.cycleStopPalette) private var palette

    var body: some View {
        let packs = openPackStore.themeRegistry.packs
        if !packs.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    Text("界面皮肤与主题包（ThemeRegistry · 系统字体）")
                        .csFont(.ui(12.5, weight: .bold))
                        .foregroundStyle(palette.ink2)
                    Spacer()
                    if openPackStore.isSelectionFrozenForRide {
                        CSBadge(text: "骑行中已冻结", tone: .warn, fontSize: 10)
                    }
                }

                if openPackStore.buildMode == .official {
                    let isOfficialDefault = openPackStore.activeSkinPack == nil
                    Button {
                        openPackStore.clearSelection(for: .skin)
                    } label: {
                        HStack(spacing: 8) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text("官方默认主题与字体")
                                    .csFont(.ui(13.5, weight: .bold))
                                    .foregroundStyle(palette.ink)
                                Text("保留官方配色体系与 Inter / 思源宋体排版，不被示范皮肤覆盖")
                                    .csFont(.ui(11, weight: .medium))
                                    .foregroundStyle(palette.ink2)
                            }
                            Spacer()
                            if isOfficialDefault {
                                CSBadge(text: "当前默认", tone: .ok, fontSize: 10)
                            }
                        }
                        .padding(11)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(isOfficialDefault ? palette.redSoft : palette.bg)
                        .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.md))
                        .overlay(
                            RoundedRectangle(cornerRadius: CycleStopRadii.md)
                                .stroke(isOfficialDefault ? palette.redBorder : palette.border, lineWidth: isOfficialDefault ? 1.5 : 1)
                        )
                    }
                    .buttonStyle(CSPressableButtonStyle(pressedScale: 0.99))
                    .disabled(openPackStore.isSelectionFrozenForRide)
                }

                LazyVGrid(columns: [GridItem(.adaptive(minimum: 320), spacing: 10)], spacing: 10) {
                    ForEach(packs) { pack in
                        let selected = openPackStore.activeSkinPack?.selectionKey == pack.selectionKey
                        let tokens = pack.skinEntry?.tokens(forDarkMode: isDarkTheme) ?? [:]
                        let swatchColors: [Color] = [
                            "window.background", "surface.primary", "accent.primary", "text.primary"
                        ].compactMap { tokens[$0].flatMap(PackRgbaColor.parse).map(Color.init(packRgba:)) }

                        Button {
                            openPackStore.selectPack(pack.selectionKey)
                        } label: {
                            VStack(alignment: .leading, spacing: 6) {
                                HStack(spacing: 8) {
                                    HStack(spacing: 3) {
                                        ForEach(Array(swatchColors.enumerated()), id: \.offset) { _, col in
                                            RoundedRectangle(cornerRadius: 4)
                                                .fill(col)
                                                .frame(width: 16, height: 16)
                                                .overlay(
                                                    RoundedRectangle(cornerRadius: 4)
                                                        .stroke(palette.borderStrong, lineWidth: 0.8)
                                                )
                                        }
                                    }
                                    Text(pack.displayName)
                                        .csFont(.ui(13.5, weight: .bold))
                                        .foregroundStyle(palette.ink)
                                        .lineLimit(1)
                                    Spacer()
                                    if selected {
                                        CSBadge(text: "已启用", tone: .ok, fontSize: 10)
                                    }
                                }

                                OpenPackCardAttributionRow(attribution: pack.attribution)

                                if let skin = pack.skinEntry {
                                    Text("字体角色：\(skin.typography.systemFontRole) · iPad 热区 ≥\(Int(skin.touchTargets.ipadosMinPt))pt · 暂停/结束间距 ≥\(Int(skin.touchTargets.pauseEndSpacingDp))dp")
                                        .csFont(.metric(10.5, weight: .medium))
                                        .foregroundStyle(palette.ink3)
                                        .lineLimit(1)
                                }
                                if let note = pack.manifest.contributionNote, !note.isEmpty {
                                    Text(note)
                                        .csFont(.ui(11, weight: .medium))
                                        .foregroundStyle(palette.ink2)
                                        .lineLimit(2)
                                }
                            }
                            .padding(11)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(selected ? palette.redSoft : palette.bg)
                            .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.md))
                            .overlay(
                                RoundedRectangle(cornerRadius: CycleStopRadii.md)
                                    .stroke(selected ? palette.redBorder : palette.border, lineWidth: selected ? 1.5 : 1)
                            )
                        }
                        .buttonStyle(CSPressableButtonStyle(pressedScale: 0.99))
                        .disabled(openPackStore.isSelectionFrozenForRide)
                    }
                }
            }
        }
    }
}

struct HudPackSelectorSection: View {
    @ObservedObject var openPackStore: OpenPackStore

    @Environment(\.cycleStopPalette) private var palette

    var body: some View {
        let packs = openPackStore.hudRegistry.packs
        if !packs.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    Text("座舱 HUD 仪表包（HudRegistry · 只读零模糊）")
                        .csFont(.ui(12.5, weight: .bold))
                        .foregroundStyle(palette.ink2)
                    Spacer()
                    if openPackStore.isSelectionFrozenForRide {
                        CSBadge(text: "骑行中已冻结", tone: .warn, fontSize: 10)
                    }
                }

                if openPackStore.buildMode == .official {
                    let isOfficialDefault = openPackStore.activeHudPack == nil
                    Button {
                        openPackStore.clearSelection(for: .hud)
                    } label: {
                        HStack(spacing: 8) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text("官方默认座舱 HUD")
                                    .csFont(.ui(13.5, weight: .bold))
                                    .foregroundStyle(palette.ink)
                                Text("保留官方骑行座舱仪表布局，不自动启用示范 HUD 覆盖")
                                    .csFont(.ui(11, weight: .medium))
                                    .foregroundStyle(palette.ink2)
                            }
                            Spacer()
                            if isOfficialDefault {
                                CSBadge(text: "当前默认", tone: .ok, fontSize: 10)
                            }
                        }
                        .padding(11)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(isOfficialDefault ? palette.redSoft : palette.bg)
                        .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.md))
                        .overlay(
                            RoundedRectangle(cornerRadius: CycleStopRadii.md)
                                .stroke(isOfficialDefault ? palette.redBorder : palette.border, lineWidth: isOfficialDefault ? 1.5 : 1)
                        )
                    }
                    .buttonStyle(CSPressableButtonStyle(pressedScale: 0.99))
                    .disabled(openPackStore.isSelectionFrozenForRide)
                }

                ForEach(packs) { pack in
                    let selected = openPackStore.activeHudPack?.selectionKey == pack.selectionKey
                    Button {
                        openPackStore.selectPack(pack.selectionKey)
                    } label: {
                        VStack(alignment: .leading, spacing: 8) {
                            HStack(spacing: 8) {
                                Text(pack.displayName)
                                    .csFont(.ui(13.5, weight: .bold))
                                    .foregroundStyle(palette.ink)
                                if let hud = pack.hudEntry {
                                    CSBadge(text: "≤\(Int(hud.performance.refreshHz))Hz · 零模糊", tone: .info, fontSize: 10)
                                }
                                Spacer()
                                if selected {
                                    CSBadge(text: "已启用", tone: .ok, fontSize: 10)
                                }
                            }

                            OpenPackCardAttributionRow(attribution: pack.attribution)

                            if let hud = pack.hudEntry {
                                HudPackMiniPreviewView(pack: pack, hud: hud)
                                Text("图元 \(hud.widgets.count)/16 · 安全顶层宿主锁定不可覆盖 · 协同 \(hud.viewportCoordination.settingsDrawerMode) 抽屉与 FPS 胶囊")
                                    .csFont(.metric(10.5, weight: .medium))
                                    .foregroundStyle(palette.ink3)
                            }
                            if let note = pack.manifest.contributionNote, !note.isEmpty {
                                Text(note)
                                    .csFont(.ui(11, weight: .medium))
                                    .foregroundStyle(palette.ink2)
                                    .lineLimit(2)
                            }
                        }
                        .padding(11)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(selected ? palette.redSoft : palette.bg)
                        .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.md))
                        .overlay(
                            RoundedRectangle(cornerRadius: CycleStopRadii.md)
                                .stroke(selected ? palette.redBorder : palette.border, lineWidth: selected ? 1.5 : 1)
                        )
                    }
                    .buttonStyle(CSPressableButtonStyle(pressedScale: 0.99))
                    .disabled(openPackStore.isSelectionFrozenForRide)
                }
            }
        }
    }
}

// MARK: - Unified 4-Domain Open Asset Pack Manager Sheet

struct OpenPackManagerSheet: View {
    @ObservedObject var openPackStore: OpenPackStore
    let isDarkTheme: Bool
    let onOpenAbout: () -> Void
    let onDismiss: () -> Void

    @Environment(\.cycleStopPalette) private var palette
    @State private var selectedDomain: OpenPackType = .skin

    init(
        openPackStore: OpenPackStore,
        isDarkTheme: Bool,
        initialDomain: OpenPackType = .skin,
        onOpenAbout: @escaping () -> Void,
        onDismiss: @escaping () -> Void
    ) {
        self.openPackStore = openPackStore
        self.isDarkTheme = isDarkTheme
        self.onOpenAbout = onOpenAbout
        self.onDismiss = onDismiss
        _selectedDomain = State(initialValue: initialDomain)
    }

    var body: some View {
        CycleStopCenteredModal(
            maxWidth: 820,
            widthFraction: 0.90,
            maxHeightFraction: 0.88,
            onDismiss: onDismiss
        ) { _, requestDismiss in
            VStack(alignment: .leading, spacing: 14) {
                HStack(spacing: 10) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("开放资产包管理")
                            .csFont(.editorialDisplay(22))
                            .foregroundStyle(palette.ink)
                        Text("四域独立注册 · 内容摘要校验 · 失效单域回退 · 骑行中冻结选择")
                            .csFont(.ui(12, weight: .medium))
                            .foregroundStyle(palette.ink2)
                    }
                    Spacer()
                    CSButton(title: "关于与致谢", icon: .shieldCheck, variant: .secondary, size: .compact) {
                        onOpenAbout()
                    }
                    CSCloseButton(accessibilityLabel: "关闭开放资产包管理", action: requestDismiss)
                }

                CSSegmentedControl(
                    options: OpenPackType.allCases.map {
                        CSSegmentedOption(
                            value: $0,
                            title: "\($0.labelZh) (\(openPackStore.manager.registry(for: $0).packs.count))"
                        )
                    },
                    selection: $selectedDomain,
                    style: .workbenchPill
                )

                if let notice = openPackStore.lastSelectionNotice {
                    CSInlineBanner(message: notice, tone: .warn)
                }

                switch selectedDomain {
                case .scene:
                    sceneSelectionSection
                case .rider:
                    RiderPackSelectorSection(openPackStore: openPackStore)
                case .skin:
                    SkinPackSelectorSection(openPackStore: openPackStore, isDarkTheme: isDarkTheme)
                case .hud:
                    HudPackSelectorSection(openPackStore: openPackStore)
                }

                if !openPackStore.diagnostics.isEmpty {
                    let uniqueDiags: [OpenPackDiagnostic] = {
                        var seen = Set<String>()
                        return openPackStore.diagnostics.filter { seen.insert("\($0.code):\($0.domain?.rawValue ?? "all")").inserted }
                    }()
                    VStack(alignment: .leading, spacing: 6) {
                        Text("资产校验与状态提示（\(uniqueDiags.count)）")
                            .csFont(.ui(12, weight: .bold))
                            .foregroundStyle(palette.ink2)
                        ForEach(uniqueDiags.prefix(6)) { diag in
                            CSInlineBanner(
                                message: "\(diag.localizedCategoryLabelZh)：\(diag.messageZh)",
                                tone: diag.severity == .error ? .error : (diag.severity == .warning ? .warn : .info)
                            )
                        }
                    }
                }
            }
            .padding(20)
        }
    }

    private var sceneSelectionSection: some View {
        let packs = openPackStore.sceneRegistry.packs
        return VStack(alignment: .leading, spacing: 8) {
            Text("场景资产包（SceneRegistry）")
                .csFont(.ui(12.5, weight: .bold))
                .foregroundStyle(palette.ink2)
            ForEach(packs) { pack in
                let selected = openPackStore.activeScenePack?.selectionKey == pack.selectionKey
                Button {
                    openPackStore.selectPack(pack.selectionKey)
                } label: {
                    VStack(alignment: .leading, spacing: 6) {
                        HStack {
                            Text(pack.displayName)
                                .csFont(.ui(14, weight: .bold))
                                .foregroundStyle(palette.ink)
                            if let segId = pack.segmentId {
                                CSBadge(text: segId, tone: .neutral, fontSize: 10)
                            }
                            Spacer()
                            if selected {
                                CSBadge(text: "当前选中", tone: .ok, fontSize: 10)
                            }
                        }
                        OpenPackCardAttributionRow(attribution: pack.attribution)
                        if let note = pack.manifest.contributionNote, !note.isEmpty {
                            Text(note)
                                .csFont(.ui(11.5, weight: .medium))
                                .foregroundStyle(palette.ink2)
                        }
                    }
                    .padding(11)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(selected ? palette.redSoft : palette.bg)
                    .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.md))
                    .overlay(
                        RoundedRectangle(cornerRadius: CycleStopRadii.md)
                            .stroke(selected ? palette.redBorder : palette.border, lineWidth: selected ? 1.5 : 1)
                    )
                }
                .buttonStyle(CSPressableButtonStyle(pressedScale: 0.99))
                .disabled(openPackStore.isSelectionFrozenForRide)
            }
        }
    }
}
