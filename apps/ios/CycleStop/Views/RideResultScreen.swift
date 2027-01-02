import CycleStopCore
import SwiftUI
import UniformTypeIdentifiers

/// Exportable `.fit` binary document wrapper for iPadOS `.fileExporter` (User Data Sovereignty — D6).
struct FitRideFileDocument: FileDocument {
    static var readableContentTypes: [UTType] { [.data] }

    let data: Data

    init(data: Data) {
        self.data = data
    }

    init(configuration: ReadConfiguration) throws {
        self.data = configuration.file.regularFileContents ?? Data()
    }

    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper {
        FileWrapper(regularFileWithContents: data)
    }
}

/// Design v2 / Diana D6 Editorial Ride Settlement Screen (Reassembled on C1+C2 Unified Components):
/// - Pure Chinese editorial hero banner (zero English kicker) + scene medal.
/// - Crimson safety release failure alert card with diagnostic report CTA.
/// - Unified `CSRideResultKpiGrid` (4 primary KPI cards + secondary telemetry row).
/// - Multi-effort segment climb breakdown with pure vector `CycleStopIcon(.heartFilled)`.
/// - Unified `CSRideFitActionCard` + `syncToIntervalsIcu` opt-in + `.fit` export (`fileExporter` & `ShareLink`).
struct RideResultScreen: View {
    let summary: RideResultSummary
    let uploadItem: PendingFitUploadItem?
    let pendingUploadCount: Int
    let isAuthenticated: Bool
    let onExplicitUpload: (_ syncToIntervalsIcu: Bool) -> Void
    let onSignIn: () -> Void
    let onDiscardRide: () -> Void
    let onViewDeepReview: (_ cloudActivityId: String) -> Void
    let onViewActivityList: () -> Void
    let onReturnToCatalog: () -> Void
    let onReportDiagnostics: () -> Void
    let onBackHome: () -> Void

    @Environment(\.cycleStopPalette) private var palette
    @State private var showFileExporter: Bool = false
    @State private var exportDocument: FitRideFileDocument?
    @State private var sharedFitFile: ExportedShareFile?
    @State private var exportStatusNote: String?
    @State private var syncToIntervalsIcu: Bool = false

    private var fitFileURL: URL? {
        let candidates = [summary.fitFilePath, uploadItem?.fitFilePath ?? ""]
        for path in candidates {
            if let resolved = PendingFitUploadStore.resolveReadableFitFilePath(path) {
                return URL(fileURLWithPath: resolved)
            }
        }
        return nil
    }

    private var fitFileName: String {
        let name = (summary.fitFilePath as NSString).lastPathComponent
        return name.isEmpty ? "\(summary.activityId).fit" : name
    }

    private var bestEffort: SegmentCompletedEffortSummary? {
        summary.completedEfforts.min(by: { $0.timerSeconds < $1.timerSeconds })
    }

    var body: some View {
        let badge = SceneVisualRegistry.badgeMedia(for: summary.sceneId)

        GeometryReader { geo in
            let isNarrow = geo.size.width < 700
            let layout = ViewportLayoutMath.resolveRideResultLayout(
                viewportHeight: Double(geo.size.height),
                bottomSafeInset: Double(geo.safeAreaInsets.bottom),
                isSegmentRide: summary.isSegmentRide,
                effortCount: summary.completedEfforts.count,
                hasSafetyAlert: !summary.trainerSafelyReleased
            )

            ZStack {
                palette.bg.ignoresSafeArea()

                ScrollView {
                    VStack(alignment: .leading, spacing: CGFloat(layout.sectionSpacing)) {
                        // 1. Editorial Hero Banner with Scene Art + Medal (scales gracefully on 13" Pro)
                        heroBanner(badge: badge, height: CGFloat(layout.heroBannerHeight))

                        // 2. Crimson Safety Release Failure Alert Card
                        if !summary.trainerSafelyReleased {
                            unsafeReleaseAlertCard
                        }

                        // 3. Unified 4-Card KPI Grid + Secondary Telemetry Row
                        CSRideResultKpiGrid(summary: summary)

                        // 4. Segment Net Result & Multi-Effort Breakdown
                        if summary.isSegmentRide {
                            segmentEffortCard
                        }

                        // 5. Unified FIT Persistence + Explicit Upload + Intervals.icu Opt-In + Export
                        fitReceiptAndNavigationSection
                    }
                    .frame(maxWidth: 960)
                    .padding(.horizontal, isNarrow ? 16 : 28)
                    .padding(.top, CGFloat(layout.topPadding))
                    .padding(.bottom, CGFloat(layout.bottomPadding))
                    .frame(maxWidth: .infinity)
                    .frame(
                        minHeight: layout.shouldCenterVertically ? geo.size.height : nil,
                        alignment: layout.shouldCenterVertically ? .center : .top
                    )
                }
                .scrollBounceBehavior(.basedOnSize)
            }
        }
        .sheet(item: $sharedFitFile) { exported in
            ActivityShareSheet(activityItems: [exported.url])
        }
        .fileExporter(
            isPresented: $showFileExporter,
            document: exportDocument,
            contentType: .data,
            defaultFilename: fitFileName
        ) { result in
            switch result {
            case .success(let url):
                exportStatusNote = "已导出本地 .fit 文件：\(url.lastPathComponent)"
            case .failure:
                exportStatusNote = "已取消导出本地 .fit 文件"
            }
        }
    }

    // MARK: - Hero Banner

    private func heroBanner(badge: SceneBadgeMedia, height: CGFloat) -> some View {
        ZStack(alignment: .leading) {
            DesignV2AssetImage(subpath: SceneVisualRegistry.sceneArtSubpath(for: summary.sceneId))
                .frame(height: height)
                .clipped()

            LinearGradient(
                colors: [
                    palette.anchor.opacity(0.95),
                    palette.anchor.opacity(0.80),
                    palette.anchor.opacity(0.32)
                ],
                startPoint: .leading,
                endPoint: .trailing
            )

            HStack(spacing: 18) {
                VStack(alignment: .leading, spacing: 6) {
                    Text(summary.isSegmentRide ? "赛段骑行结算" : "课程骑行结算")
                        .csFont(.ui(12, weight: .bold))
                        .foregroundStyle(palette.red)

                    Text(summary.title)
                        .csFont(.editorialDisplay(28))
                        .foregroundStyle(palette.anchorInk)
                        .lineLimit(2)

                    HStack(spacing: 10) {
                        HStack(spacing: 5) {
                            CycleStopIcon(
                                summary.trainerSafelyReleased ? .shieldCheck : .alertTriangle,
                                size: 13.5,
                                color: summary.trainerSafelyReleased ? palette.okBright : palette.red
                            )
                            Text(summary.trainerSafelyReleased ? "骑行台阻力已安全释放" : "骑行台阻力释放未确认")
                                .csFont(.ui(12, weight: .bold))
                                .foregroundStyle(summary.trainerSafelyReleased ? palette.okBright : palette.red)
                        }

                        if summary.isSegmentRide {
                            Text(summary.segmentCompleted ? "赛段完赛 · 勋章已点亮" : "赛段未满全程 · 已记录本地数据")
                                .csFont(.ui(12, weight: .bold))
                                .foregroundStyle(summary.segmentCompleted ? palette.warnBright : palette.anchorMuted)
                        }
                    }
                }
                Spacer()
                VStack(spacing: 4) {
                    DesignV2AssetImage(
                        subpath: badge.medalWebpSubpath,
                        contentMode: .fit,
                        grayscale: !summary.medalUnlocked
                    )
                    .frame(width: 82, height: 82)
                    Text(summary.medalUnlocked ? "\(badge.label) · 已点亮" : badge.label)
                        .csFont(.ui(10.5, weight: .bold))
                        .foregroundStyle(palette.anchorInk)
                }
            }
            .padding(.horizontal, 24)
        }
        .frame(height: height)
        .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.xl))
        .overlay(RoundedRectangle(cornerRadius: CycleStopRadii.xl).stroke(palette.anchorLine, lineWidth: 1))
    }

    // MARK: - Crimson Safety Release Failure Alert Card

    private var unsafeReleaseAlertCard: some View {
        HStack(spacing: 12) {
            CycleStopIcon(.alertTriangle, size: 20, color: palette.red)

            VStack(alignment: .leading, spacing: 2) {
                Text("骑行台阻力安全释放未确认")
                    .csFont(.ui(14, weight: .bold))
                    .foregroundStyle(palette.red)
                Text("请检查骑行台当前阻力状态；如持续异常，可一键上报诊断日志协助排查。")
                    .csFont(.ui(12, weight: .medium))
                    .foregroundStyle(palette.ink2)
            }

            Spacer(minLength: 8)

            CSButton(
                title: "上报诊断日志",
                icon: .alertTriangle,
                variant: .primary,
                size: .regular,
                action: onReportDiagnostics
            )
        }
        .padding(14)
        .background(palette.redSoft)
        .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.lg))
        .overlay(RoundedRectangle(cornerRadius: CycleStopRadii.lg).stroke(palette.redBorder, lineWidth: 1.2))
    }

    // MARK: - Segment Net Result & Multi-Effort Breakdown Card

    private var segmentEffortCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .center, spacing: 10) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(summary.completedEfforts.count >= 2
                         ? "双向连刷 · 完成 \(summary.completedEfforts.count) 趟爬坡"
                         : "赛段净成绩")
                        .csFont(.ui(15, weight: .bold))
                        .foregroundStyle(palette.ink)
                    if let best = bestEffort {
                        Text("均功 \(best.avgPowerWatts.map { "\($0) W" } ?? "—") · 心率 \(best.avgHeartRateBpm.map { "\($0) bpm" } ?? "—") · 踏频 \(best.avgCadenceRpm.map { "\($0) rpm" } ?? "—")")
                            .csFont(.metric(12, weight: .medium))
                            .foregroundStyle(palette.ink2)
                    } else {
                        Text("未达到赛段终点门，本次骑行全程数据已完整保存。")
                            .csFont(.ui(12, weight: .medium))
                            .foregroundStyle(palette.ink2)
                    }
                }
                Spacer()
                if let best = bestEffort {
                    VStack(alignment: .trailing, spacing: 4) {
                        Text(summary.completedEfforts.count >= 2
                             ? "最快 \(CockpitVisualTokens.formatSegmentClock(best.timerSeconds, decimal: true))"
                             : CockpitVisualTokens.formatSegmentClock(best.timerSeconds, decimal: true))
                            .csFont(.metric(20, weight: .heavy))
                            .foregroundStyle(palette.ink)
                        CSBadge(
                            text: best.cleanEffort ? "纯净完赛" : "非纯净",
                            tone: best.cleanEffort ? .ok : .warn,
                            fontSize: 10
                        )
                    }
                } else {
                    CSBadge(text: "未完赛", tone: .neutral, fontSize: 11)
                }
            }

            if !summary.completedEfforts.isEmpty {
                Rectangle().fill(palette.divider).frame(height: 1)
                VStack(spacing: 6) {
                    ForEach(summary.completedEfforts) { effort in
                        HStack(spacing: 10) {
                            Text("第 \(effort.effortIndex) 趟")
                                .csFont(.metric(12, weight: .bold))
                                .foregroundStyle(palette.ink2)
                                .frame(width: 48, alignment: .leading)
                            Text(effort.segmentName)
                                .csFont(.ui(12, weight: .bold))
                                .foregroundStyle(palette.ink)
                                .lineLimit(1)
                            Spacer()
                            Text(CockpitVisualTokens.formatSegmentClock(effort.timerSeconds, decimal: true))
                                .csFont(.metric(12, weight: .bold))
                                .foregroundStyle(palette.ink)
                            Text(effort.avgPowerWatts.map { "\($0) W" } ?? "— W")
                                .csFont(.metric(12, weight: .medium))
                                .foregroundStyle(palette.ink2)
                                .frame(width: 54, alignment: .trailing)
                            HStack(spacing: 3) {
                                CycleStopIcon(.heartFilled, size: 10, color: palette.red)
                                Text(effort.avgHeartRateBpm.map(String.init) ?? "—")
                                    .csFont(.metric(12, weight: .semibold))
                                    .foregroundStyle(palette.red)
                            }
                            .frame(width: 48, alignment: .trailing)
                            Text(effort.avgCadenceRpm.map { "\($0) rpm" } ?? "— rpm")
                                .csFont(.metric(12, weight: .semibold))
                                .foregroundStyle(palette.info)
                                .frame(width: 68, alignment: .trailing)
                        }
                        .padding(.horizontal, 10)
                        .padding(.vertical, 7)
                        .background(palette.subtle)
                        .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.sm))
                    }
                }
            }
        }
        .padding(16)
        .csCardSurface(.solid, radius: CycleStopRadii.lg)
    }

    // MARK: - FIT Action Card + Intervals.icu Sync Opt-In + Export & Navigation

    private var uploadedCloudActivityId: String? {
        guard uploadItem?.status == .uploaded,
              let cloudId = uploadItem?.cloudActivityId,
              PendingFitUploadContract.isValidCloudActivityId(cloudId) else {
            return nil
        }
        return cloudId
    }

    private var fitReceiptAndNavigationSection: some View {
        VStack(alignment: .leading, spacing: 12) {
            CSRideFitActionCard(
                summary: summary,
                uploadItem: uploadItem,
                pendingUploadCount: pendingUploadCount,
                isAuthenticated: isAuthenticated,
                onExplicitUpload: {
                    onExplicitUpload(syncToIntervalsIcu)
                },
                onSignIn: onSignIn,
                onViewDeepReview: onViewDeepReview,
                onViewActivityList: onViewActivityList,
                onDiscardRide: onDiscardRide
            )

            // Explicit Third-Party Sync Opt-In (Intervals.icu)
            if !CycleKitAuthConstants.community {
                Toggle(isOn: $syncToIntervalsIcu) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("上传时同时同步至 Intervals.icu")
                            .csFont(.ui(13, weight: .semibold))
                            .foregroundStyle(palette.ink)
                        Text(isAuthenticated ? "仅在您点击手动上传后随云端记录同步，可在「我的 → 数据源」管理授权。" : "登录后上传时将按此选项同步。")
                            .csFont(.ui(11, weight: .medium))
                            .foregroundStyle(palette.ink3)
                    }
                }
                .tint(palette.red)
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                .csCardSurface(.solid, radius: CycleStopRadii.md)
            }

            if let note = exportStatusNote {
                CSInlineBanner(message: note, tone: .info)
            }

            // Local Export (always visible regardless of login state once .fit exists) + Deep Review + Navigation Bar
            HStack(spacing: 10) {
                if let url = fitFileURL {
                    CSButton(
                        title: "导出本地 .FIT",
                        icon: .download,
                        variant: .secondary,
                        size: .regular
                    ) {
                        if let data = try? Data(contentsOf: url), !data.isEmpty {
                            exportDocument = FitRideFileDocument(data: data)
                            showFileExporter = true
                        } else {
                            exportStatusNote = "本地 .fit 文件不可读取或为空，无法导出"
                        }
                    }

                    Button {
                        sharedFitFile = ExportedShareFile(url: url)
                    } label: {
                        CycleStopIcon(.share, size: 16, color: palette.ink)
                            .frame(width: CSSpacing.minTouchTarget, height: CSSpacing.minTouchTarget)
                            .background(palette.card)
                            .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.md))
                            .overlay(RoundedRectangle(cornerRadius: CycleStopRadii.md).stroke(palette.borderStrong, lineWidth: 1))
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(CSPressableButtonStyle())
                    .accessibilityLabel("分享本地 .FIT 文件")
                }

                if let cloudId = uploadedCloudActivityId {
                    CSButton(
                        title: "查看深度复盘",
                        icon: .activities,
                        variant: .secondary,
                        size: .regular
                    ) {
                        onViewDeepReview(cloudId)
                    }
                } else {
                    CSButton(
                        title: "查看活动列表",
                        icon: .activities,
                        variant: .secondary,
                        size: .regular,
                        action: onViewActivityList
                    )
                }

                Spacer(minLength: 8)

                CSButton(
                    title: summary.isSegmentRide ? "返回赛段" : "返回课程",
                    variant: .secondary,
                    size: .regular,
                    action: onReturnToCatalog
                )

                CSButton(
                    title: "返回今日主页",
                    variant: .ghost,
                    size: .regular,
                    action: onBackHome
                )
            }
        }
    }
}
