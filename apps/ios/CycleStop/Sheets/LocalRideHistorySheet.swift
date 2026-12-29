import CycleStopCore
import SwiftUI
import UIKit

/// Native offline-capable Local Ride History & `.fit` Export/Upload Sheet (P1-04).
/// Available regardless of authentication or network state, hosted inside `SheetPresentationStack`:
/// - Lists all locally persisted rides (merging `PendingFitUploadStore` & `CycleKitPreferencesStore.localRecords`).
/// - Supports per-ride native `.fit` export via `UIActivityViewController` (with iPad popover anchor).
/// - Supports explicit user-initiated cloud upload when authenticated (never auto-uploads).
struct LocalRideHistorySheet: View {
    @ObservedObject var preferences: CycleKitPreferencesStore
    @ObservedObject var uploadStore: PendingFitUploadStore
    let isAuthenticated: Bool
    let isSigningIn: Bool
    let onExplicitUpload: (_ activityId: String) -> Void
    let onSignIn: () -> Void
    let onViewDeepReview: (_ cloudActivityId: String) -> Void
    let onDismiss: () -> Void

    @Environment(\.cycleStopPalette) private var palette
    @State private var sharedFitFile: ExportedShareFile?
    @State private var statusBanner: String?

    private static let isoWithFractional: ISO8601DateFormatter = {
        let fmt = ISO8601DateFormatter()
        fmt.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return fmt
    }()

    private static let isoStandard = ISO8601DateFormatter()

    private static let displayDateFormatter: DateFormatter = {
        let fmt = DateFormatter()
        fmt.locale = Locale(identifier: "zh_CN")
        fmt.dateFormat = "MM-dd HH:mm"
        return fmt
    }()

    private func buildCurrentEntries() -> [LocalRideHistoryEntry] {
        LocalRideHistoryBuilder.buildEntries(
            localRecords: preferences.localRecords,
            uploadItems: uploadStore.items,
            fitExists: { path in
                uploadStore.resolveValidatedFitFileURL(path) != nil
            }
        )
    }

    var body: some View {
        let currentEntries = buildCurrentEntries()

        return CycleStopBottomSheet(
            maxWidth: 780,
            widthFraction: 0.90,
            maxHeightFraction: 0.86,
            onDismiss: onDismiss
        ) { _, requestDismiss in
            VStack(alignment: .leading, spacing: 0) {
                CSSheetHeader(
                    title: "本地骑行记录与 FIT",
                    subtitle: headerSubtitle(for: currentEntries),
                    eyebrow: "本机数据主权 · 离线可用",
                    badgeText: currentEntries.isEmpty ? nil : "\(currentEntries.count) 条",
                    useEditorialTitle: true,
                    onDismiss: requestDismiss
                )

                VStack(alignment: .leading, spacing: 12) {
                    if !isAuthenticated && uploadStore.pendingCount > 0 {
                        if CycleKitAuthConstants.community { Text(CycleKitAuthConstants.disclosure).font(.caption) }
                        CSInlineBanner(
                            message: "当前未登录，您仍可随时导出本地 .FIT 文件；登录后可手动上传至云端同步复盘。",
                            tone: .info,
                            actionTitle: isSigningIn ? "登录中…" : "登录并授权上传"
                        ) {
                            onSignIn()
                        }
                    }

                    if let note = statusBanner, !note.isEmpty {
                        CSInlineBanner(message: note, tone: .info)
                    }

                    if currentEntries.isEmpty {
                        CSEmptyStateView(
                            icon: .download,
                            title: "本机暂无已保存的骑行记录",
                            subtitle: "完成任意课程或赛段骑行后，系统将自动在本机落盘标准 .FIT 文件并在此展示，随时可离线导出或手动上传云端。"
                        )
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 24)
                    } else {
                        LazyVStack(spacing: 10) {
                            ForEach(currentEntries) { entry in
                                historyRowCard(entry)
                            }
                        }
                    }
                }
                .padding(.horizontal, 20)
                .padding(.top, 14)
                .padding(.bottom, 18)
            }
        }
        .sheet(item: $sharedFitFile) { exported in
            ActivityShareSheet(activityItems: [exported.url])
        }
    }

    private func headerSubtitle(for currentEntries: [LocalRideHistoryEntry]) -> String {
        if currentEntries.isEmpty {
            return "所有骑行记录均优先落盘本机，离线也可随时导出标准 .FIT 文件"
        }
        let pending = uploadStore.pendingCount
        if pending > 0 {
            return "本机共保存 \(currentEntries.count) 条记录（\(pending) 条待手动上传），支持离线导出 .FIT"
        }
        return "本机共保存 \(currentEntries.count) 条记录，支持随时导出 .FIT 或查看云端复盘"
    }

    private func historyRowCard(_ entry: LocalRideHistoryEntry) -> some View {
        let validCloudId: String? = {
            guard entry.uploadStatus == .uploaded,
                  let cid = entry.cloudActivityId,
                  PendingFitUploadContract.isValidCloudActivityId(cid) else {
                return nil
            }
            return cid
        }()

        return VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .top, spacing: 10) {
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 8) {
                        Text(entry.title)
                            .csFont(.ui(14.5, weight: .bold))
                            .foregroundStyle(palette.ink)
                            .lineLimit(1)
                        uploadStatusBadge(for: entry.uploadStatus, hasFit: entry.hasLocalFitFile)
                    }

                    HStack(spacing: 8) {
                        Text(formatRecordedTime(entry.recordedAtIso))
                        if entry.durationSeconds > 0 {
                            Text("·")
                            Text(SegmentsCatalogModel.formatDurationClock(entry.durationSeconds))
                        }
                        if entry.distanceMeters > 0 {
                            Text("·")
                            Text(String(format: "%.2f km", entry.distanceMeters / 1000.0))
                        }
                        if entry.avgPowerW > 0 {
                            Text("·")
                            Text("均功 \(entry.avgPowerW)W")
                        }
                        if entry.loadPoints > 0 {
                            Text("·")
                            Text("负荷 \(entry.loadPoints)")
                                .foregroundStyle(palette.red)
                        }
                    }
                    .csFont(.metric(11.5, weight: .semibold))
                    .foregroundStyle(palette.ink2)
                    .lineLimit(1)

                    if let msg = entry.statusMessage, !msg.isEmpty {
                        Text(msg + (entry.fitByteSize > 0 ? " · \(formatByteSize(entry.fitByteSize))" : ""))
                            .csFont(.ui(11, weight: .medium))
                            .foregroundStyle(palette.ink3)
                            .lineLimit(2)
                    }
                }

                Spacer(minLength: 8)

                HStack(spacing: 8) {
                    if entry.hasLocalFitFile {
                        CSButton(
                            title: "导出 .FIT",
                            icon: .download,
                            variant: .secondary,
                            size: .compact
                        ) {
                            if let resolvedURL = uploadStore.resolveValidatedFitFileURL(entry.fitFilePath) {
                                sharedFitFile = ExportedShareFile(url: resolvedURL)
                                statusBanner = nil
                            } else {
                                statusBanner = "未找到可读的本地 .FIT 文件"
                            }
                        }
                    }

                    if let cloudId = validCloudId {
                        CSButton(
                            title: "深度复盘",
                            icon: .activities,
                            variant: .secondary,
                            size: .compact
                        ) {
                            onViewDeepReview(cloudId)
                        }
                    } else if entry.uploadStatus == .uploading {
                        CSButton(
                            title: "上传中…",
                            icon: .upload,
                            variant: .primary,
                            size: .compact,
                            isLoading: true,
                            isDisabled: true,
                            action: {}
                        )
                    } else if isAuthenticated && entry.hasLocalFitFile {
                        CSButton(
                            title: "上传至云端",
                            icon: .upload,
                            variant: .primary,
                            size: .compact
                        ) {
                            onExplicitUpload(entry.activityId)
                        }
                    }
                }
            }
        }
        .padding(13)
        .csCardSurface(.subtle, radius: CycleStopRadii.md)
    }

    private func uploadStatusBadge(for status: FitUploadStatus, hasFit: Bool) -> some View {
        switch status {
        case .uploaded:
            return CSBadge(text: "已同步云端", icon: .check, tone: .ok, fontSize: 10.5)
        case .uploading:
            return CSBadge(text: "上传中", tone: .info, fontSize: 10.5)
        case .failed:
            return CSBadge(text: "待重试", icon: .alertTriangle, tone: .warn, fontSize: 10.5)
        case .pendingLocal:
            return CSBadge(text: hasFit ? "本地待传" : "本机记录", icon: .check, tone: .neutral, fontSize: 10.5)
        }
    }

    private func formatRecordedTime(_ iso: String) -> String {
        guard !iso.isEmpty else { return "本机骑行" }
        let date = Self.isoWithFractional.date(from: iso) ?? Self.isoStandard.date(from: iso)
        guard let date else { return String(iso.prefix(16)).replacingOccurrences(of: "T", with: " ") }
        return Self.displayDateFormatter.string(from: date)
    }

    private func formatByteSize(_ bytes: Int) -> String {
        if bytes >= 1024 {
            return String(format: "%.1f KB", Double(bytes) / 1024.0)
        }
        return "\(bytes) B"
    }
}
