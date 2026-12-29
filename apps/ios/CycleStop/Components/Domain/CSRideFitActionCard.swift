import CycleStopCore
import SwiftUI

/// Unified FIT local persistence receipt + explicit cloud upload action card for Ride Result Settlement.
struct CSRideFitActionCard: View {
    let summary: RideResultSummary
    let uploadItem: PendingFitUploadItem?
    let pendingUploadCount: Int
    let isAuthenticated: Bool
    let onExplicitUpload: () -> Void
    let onSignIn: () -> Void
    let onViewDeepReview: (_ cloudActivityId: String) -> Void
    let onViewActivityList: () -> Void
    var onDiscardRide: (() -> Void)? = nil

    @Environment(\.cycleStopPalette) private var palette
    @State private var isConfirmingDiscard: Bool = false

    private var status: FitUploadStatus {
        uploadItem?.status ?? .pendingLocal
    }

    private var validCloudActivityId: String? {
        guard status == .uploaded,
              let cloudId = uploadItem?.cloudActivityId,
              PendingFitUploadContract.isValidCloudActivityId(cloudId) else {
            return nil
        }
        return cloudId
    }

    private var canDiscard: Bool {
        onDiscardRide != nil && LocalRideDeletionPolicy.canDiscardFromResult(status: status)
    }

    private var fitSizeText: String {
        if summary.fitByteSize >= 1024 {
            return String(format: "%.1f KB", Double(summary.fitByteSize) / 1024.0)
        }
        return "\(summary.fitByteSize) B"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if CycleKitAuthConstants.community && !isAuthenticated { Text(CycleKitAuthConstants.disclosure).font(.caption) }
            HStack(spacing: 14) {
                // Left: FIT Persistence Status
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 8) {
                        Text("FIT 骑行记录")
                            .csFont(.ui(14, weight: .bold))
                            .foregroundStyle(palette.ink)
                        statusBadge
                    }

                    Text(statusSubtitle)
                        .csFont(.ui(12, weight: .medium))
                        .foregroundStyle(palette.ink2)
                        .lineLimit(2)

                    HStack(spacing: 8) {
                        Text("文件大小 \(fitSizeText)")
                        Text("·")
                        Text(summary.trainerSafelyReleased ? "骑行台已安全卸阻" : "请确认骑行台阻力状态")
                    }
                    .csFont(.metric(11, weight: .semibold))
                    .foregroundStyle(palette.ink3)
                }

                Spacer(minLength: 8)

                // Right: Action CTA
                if let cloudId = validCloudActivityId {
                    CSButton(
                        title: "深度复盘",
                        icon: .activities,
                        variant: .primary,
                        size: .regular
                    ) {
                        onViewDeepReview(cloudId)
                    }
                } else if status == .uploaded {
                    CSButton(
                        title: "查看活动列表",
                        icon: .activities,
                        variant: .primary,
                        size: .regular,
                        action: onViewActivityList
                    )
                } else if status == .uploading {
                    CSButton(
                        title: "正在上传…",
                        icon: .upload,
                        variant: .primary,
                        size: .regular,
                        isLoading: true,
                        isDisabled: true,
                        action: {}
                    )
                } else if isAuthenticated {
                    CSButton(
                        title: "上传到云端",
                        icon: .upload,
                        variant: .primary,
                        size: .regular,
                        action: onExplicitUpload
                    )
                } else {
                    CSButton(
                        title: "登录并授权上传",
                        icon: .logIn,
                        variant: .primary,
                        size: .regular,
                        action: onSignIn
                    )
                }
            }

            // Low-intrusion secondary danger action for unuploaded rides (2-step inline confirm)
            if canDiscard {
                Rectangle()
                    .fill(palette.divider)
                    .frame(height: 1)

                if isConfirmingDiscard {
                    HStack(spacing: 12) {
                        CycleStopIcon(.alertTriangle, size: 16, color: palette.red)

                        Text("将彻底删除本次本地 .fit 文件与待传记录，删除后无法恢复。")
                            .csFont(.ui(12, weight: .semibold))
                            .foregroundStyle(palette.ink)
                            .lineLimit(2)

                        Spacer(minLength: 8)

                        CSButton(
                            title: "取消",
                            variant: .secondary,
                            size: .compact
                        ) {
                            withAnimation(.easeOut(duration: 0.16)) {
                                isConfirmingDiscard = false
                            }
                        }

                        CSButton(
                            title: "确认放弃",
                            icon: .close,
                            variant: .danger,
                            size: .compact
                        ) {
                            isConfirmingDiscard = false
                            onDiscardRide?()
                        }
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    .background(palette.redSoft)
                    .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.md))
                    .overlay(
                        RoundedRectangle(cornerRadius: CycleStopRadii.md)
                            .stroke(palette.redBorder, lineWidth: 1)
                    )
                    .transition(.opacity)
                } else {
                    HStack(spacing: 10) {
                        Text("如本次为误触或测试骑行，可直接放弃并清理本地文件。")
                            .csFont(.ui(11.5, weight: .medium))
                            .foregroundStyle(palette.ink3)
                            .lineLimit(1)

                        Spacer(minLength: 8)

                        CSButton(
                            title: "放弃本次活动",
                            icon: .close,
                            variant: .danger,
                            size: .compact
                        ) {
                            withAnimation(.easeOut(duration: 0.16)) {
                                isConfirmingDiscard = true
                            }
                        }
                    }
                }
            }
        }
        .padding(14)
        .csCardSurface(.solid, radius: CycleStopRadii.lg)
        .onChange(of: status) { _, nextStatus in
            if !LocalRideDeletionPolicy.canDiscardFromResult(status: nextStatus) {
                isConfirmingDiscard = false
            }
        }
    }

    private var statusBadge: some View {
        switch status {
        case .uploaded:
            return CSBadge(text: "已同步云端", icon: .check, tone: .ok)
        case .uploading:
            return CSBadge(text: "上传中", tone: .info)
        case .failed:
            return CSBadge(text: "待重试", icon: .alertTriangle, tone: .warn)
        case .pendingLocal:
            return CSBadge(text: "本地已落盘", icon: .check, tone: .neutral)
        }
    }

    private var statusSubtitle: String {
        if let msg = uploadItem?.statusMessage, !msg.isEmpty {
            return msg
        }
        switch status {
        case .uploaded:
            return "已上传至 CycleStop 云端活动库，可在「活动」频道查看完整功率与分段分析。"
        case .uploading:
            return "正在加密传输 .fit 文件至云端，请稍候。"
        case .failed:
            return "上次上传未完成，本地 FIT 文件已安全保留，可随时重新上传。"
        case .pendingLocal:
            if isAuthenticated {
                return "本次骑行已安全写入本地 FIT 文件（当前待同步 \(max(1, pendingUploadCount)) 条），点击右侧即可上传云端。"
            }
            return "当前为离线/未登录模式，本地 FIT 记录已安全保存，登录后可一键同步。"
        }
    }
}
