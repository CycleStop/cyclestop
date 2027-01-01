import CycleStopCore
import SwiftUI
import UIKit

/// Standalone 「关于 / 致谢与贡献者」 Sheet:
/// - Displays verbatim `author`, `contributors[]`, `contributionNote`, `license`, optional HTTPS links,
///   and `rights[]` from real validated manifests across all 4 domains (scene / rider / skin / hud).
/// - Provides explicit entry to view the full readable `THIRD_PARTY_NOTICES.generated.txt`正文.
/// - Uses public CycleStop terminology (`CycleStop`, `support@cyclestop.cn`, `训练负荷`, `标准功率 SP`, `ERG / FreeRide`).
struct AboutAcknowledgementsSheet: View {
    @ObservedObject var openPackStore: OpenPackStore
    let initialShowThirdPartyNotices: Bool
    let onDismiss: () -> Void

    @Environment(\.cycleStopPalette) private var palette
    @State private var showThirdPartyNotices: Bool
    @State private var copiedVersion: Bool = false
    @State private var copyResetTask: Task<Void, Never>?

    init(
        openPackStore: OpenPackStore,
        initialShowThirdPartyNotices: Bool = false,
        onDismiss: @escaping () -> Void
    ) {
        self.openPackStore = openPackStore
        self.initialShowThirdPartyNotices = initialShowThirdPartyNotices
        self.onDismiss = onDismiss
        _showThirdPartyNotices = State(initialValue: initialShowThirdPartyNotices)
    }

    private var versionBundleInfo: (version: String, build: String?) {
        CycleStopVersionFormatter.bundleVersionInfo()
    }

    private var fullVersionText: String {
        let info = versionBundleInfo
        return formatCycleStopVersion(info.version, build: info.build, format: .full, platform: "iPadOS")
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
        CycleStopCenteredModal(
            maxWidth: 820,
            widthFraction: 0.90,
            maxHeightFraction: 0.88,
            onDismiss: onDismiss
        ) { _, requestDismiss in
            VStack(alignment: .leading, spacing: 14) {
                HStack(alignment: .center, spacing: 10) {
                    VStack(alignment: .leading, spacing: 3) {
                        if CycleKitAuthConstants.community { Text(CycleKitAuthConstants.disclosure) }
                        Text("关于 CycleStop · 致谢与贡献者")
                            .csFont(.editorialDisplay(22))
                            .foregroundStyle(palette.ink)
                        HStack(spacing: 6) {
                            Button {
                                triggerCopyVersion()
                            } label: {
                                HStack(spacing: 5) {
                                    if copiedVersion {
                                        Text("已复制版本号 ✓")
                                            .csFont(.ui(12, weight: .semibold))
                                            .monospacedDigit()
                                            .foregroundStyle(palette.ok)
                                    } else {
                                        Text(fullVersionText)
                                            .csFont(.metric(12, weight: .semibold))
                                            .monospacedDigit()
                                            .foregroundStyle(palette.ink2)
                                        CycleStopIcon(.copy, size: 12, color: palette.ink3.opacity(0.50))
                                    }
                                }
                                .frame(minHeight: 32)
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("复制版本号 \(fullVersionText)")
                            Text("· \(openPackStore.buildMode.labelZh) · support@cyclestop.cn")
                                .csFont(.metric(12, weight: .semibold))
                                .foregroundStyle(palette.ink2)
                                .lineLimit(1)
                        }
                        .onDisappear {
                            copyResetTask?.cancel()
                        }
                    }
                    Spacer()
                    CSCloseButton(accessibilityLabel: "关闭关于与致谢", action: requestDismiss)
                }

                Rectangle().fill(palette.divider).frame(height: 1)

                // Third-Party Notices prominent entry bar
                HStack(spacing: 12) {
                    CycleStopIcon(.shieldCheck, size: 18, color: palette.red)
                        .frame(width: 36, height: 36)
                        .background(palette.redSoft)
                        .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.sm))
                    VStack(alignment: .leading, spacing: 2) {
                        Text("第三方开源与资产权利声明（THIRD_PARTY_NOTICES）")
                            .csFont(.ui(13.5, weight: .bold))
                            .foregroundStyle(palette.ink)
                        Text("查阅随包分发的开源组件、规范许可与资产权利完整正文")
                            .csFont(.ui(11.5, weight: .medium))
                            .foregroundStyle(palette.ink2)
                    }
                    Spacer()
                    CSButton(
                        title: showThirdPartyNotices ? "收起声明正文" : "查看声明正文",
                        icon: showThirdPartyNotices ? .close : .chevronRight,
                        variant: showThirdPartyNotices ? .secondary : .primary,
                        size: .compact
                    ) {
                        withAnimation(.easeInOut(duration: 0.16)) {
                            showThirdPartyNotices.toggle()
                        }
                    }
                }
                .padding(12)
                .csCardSurface(.subtle, radius: CycleStopRadii.md)

                if showThirdPartyNotices {
                    VStack(alignment: .leading, spacing: 6) {
                        HStack {
                            Text("THIRD_PARTY_NOTICES.generated.txt")
                                .csFont(.metric(11.5, weight: .bold))
                                .foregroundStyle(palette.ink)
                            Spacer()
                            CSBadge(text: "只读正文", tone: .info, fontSize: 10)
                        }
                        ScrollView(.vertical, showsIndicators: true) {
                            Text(openPackStore.thirdPartyNoticesText)
                                .font(.system(size: 11.5, weight: .regular, design: .monospaced))
                                .foregroundStyle(palette.ink)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .textSelection(.enabled)
                                .padding(10)
                        }
                        .frame(minHeight: 140, maxHeight: 220)
                        .background(palette.bg)
                        .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.sm))
                        .overlay(
                            RoundedRectangle(cornerRadius: CycleStopRadii.sm)
                                .stroke(palette.border, lineWidth: 1)
                        )
                    }
                    .padding(12)
                    .csCardSurface(.solid, radius: CycleStopRadii.md)
                }

                // All 4 Domains Verbatim Attribution Summary
                VStack(alignment: .leading, spacing: 10) {
                    HStack {
                        Text("开放资产包署名与权利清单（共 \(openPackStore.allValidatedPacks.count) 个已校验资产包）")
                            .csFont(.ui(13.5, weight: .bold))
                            .foregroundStyle(palette.ink)
                        Spacer()
                        CSBadge(
                            text: CSFont.isUsingSystemFontsOnly ? "系统字体渲染" : "标准字体渲染",
                            tone: .neutral,
                            fontSize: 10.5
                        )
                    }

                    if openPackStore.allValidatedPacks.isEmpty {
                        CSEmptyStateView(
                            icon: .shieldCheck,
                            title: "当前仅使用宿主内置配置",
                            subtitle: "未检测到额外的开放资产包；CycleStop 开放资产规范遵循 Apache-2.0。"
                        )
                    } else {
                        ForEach(OpenPackType.allCases, id: \.self) { domain in
                            let domainPacks = openPackStore.manager.registry(for: domain).packs
                            if !domainPacks.isEmpty {
                                VStack(alignment: .leading, spacing: 8) {
                                    Text("\(domain.labelZh)域（\(domainPacks.count)）")
                                        .csFont(.ui(12, weight: .bold))
                                        .foregroundStyle(palette.ink2)
                                    ForEach(domainPacks) { pack in
                                        let isActive = openPackStore.manager.registry(for: domain).activePack?.selectionKey == pack.selectionKey
                                        OpenPackFullAttributionCard(
                                            attribution: pack.attribution,
                                            packId: pack.packId,
                                            version: pack.version,
                                            digest: pack.digest,
                                            isActive: isActive
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }
            .padding(20)
        }
    }
}
