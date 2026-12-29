import CycleStopCore
import SwiftUI

/// 5×2 Medals Wall Bottom Sheet reassembled on `CSSheetHeader`, `CSSegmentedControl`,
/// `CSMedalBadgeCard` (3D interactive drag-tilt), and `CSEmptyStateView`.
struct MedalsWallSheet: View {
    let sceneGroups: [SceneGroup]
    let earnedSceneIds: Set<String>
    let onSelectScene: (SceneGroup) -> Void
    let onDismiss: () -> Void

    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @State private var filter: MedalsWallFilter = .all

    private var visibleIds: [String] {
        MedalsWallModel.filterSceneIds(earnedSceneIds: earnedSceneIds, filter: filter)
    }

    private var earnedCount: Int {
        SceneCatalogMetadata.countEarnedMedals(earnedSceneIds: earnedSceneIds)
    }

    private func chunkedRows(columns: Int) -> [[String]] {
        guard columns > 0 else { return [] }
        var rows: [[String]] = []
        var idx = 0
        while idx < visibleIds.count {
            let end = min(idx + columns, visibleIds.count)
            rows.append(Array(visibleIds[idx..<end]))
            idx = end
        }
        return rows
    }

    var body: some View {
        let cols = horizontalSizeClass == .compact ? 2 : 5
        let rows = chunkedRows(columns: cols)

        CycleStopBottomSheet(
            maxWidth: 880,
            widthFraction: 0.92,
            maxHeightFraction: 0.86,
            onDismiss: onDismiss
        ) { _, requestDismiss in
            VStack(alignment: .leading, spacing: 12) {
                CSSheetHeader(
                    title: "赛段勋章墙",
                    badgeText: "\(earnedCount)/\(SceneCatalogMetadata.medalSceneOrder.count)",
                    useEditorialTitle: true,
                    onDismiss: requestDismiss
                ) {
                    CSSegmentedControl(
                        options: MedalsWallFilter.allCases.map {
                            CSSegmentedOption(value: $0, title: $0.labelZh)
                        },
                        selection: $filter,
                        style: .workbenchPill
                    )
                }

                if rows.isEmpty {
                    CSEmptyStateView(
                        icon: .award,
                        title: filter == .earned ? "尚未点亮赛段勋章" : "全部勋章均已点亮",
                        subtitle: filter == .earned
                            ? "完成任意一座官方风景赛段挑战，即可点亮对应赛段勋章。"
                            : "恭喜你已完成全部 10 座官方风景赛段挑战！"
                    )
                    .padding(.horizontal, 20)
                    .padding(.vertical, 16)
                } else {
                    VStack(spacing: 10) {
                        ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                            HStack(spacing: 10) {
                                ForEach(row, id: \.self) { sceneId in
                                    let badge = SceneVisualRegistry.badgeMedia(for: sceneId)
                                    let earned = SceneCatalogMetadata.isSceneMedalEarned(sceneId, earnedSceneIds: earnedSceneIds)
                                    let targetGroup = sceneGroups.first { $0.sceneId == sceneId }
                                        ?? (sceneId == "sayram" ? sceneGroups.first { $0.sceneId == "sayram-lake" || $0.sceneId == "sayram-loop" } : nil)

                                    CSMedalBadgeCard(media: badge, isEarned: earned) {
                                        if let group = targetGroup {
                                            requestDismiss()
                                            onSelectScene(group)
                                        }
                                    }
                                }
                                if row.count < cols {
                                    ForEach(0..<(cols - row.count), id: \.self) { _ in
                                        Color.clear
                                            .frame(maxWidth: .infinity)
                                            .frame(height: 1)
                                    }
                                }
                            }
                        }
                    }
                    .padding(.horizontal, 20)
                    .padding(.bottom, 18)
                }
            }
        }
    }
}
