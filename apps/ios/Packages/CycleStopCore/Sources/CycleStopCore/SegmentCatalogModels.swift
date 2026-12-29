import Foundation

public struct SceneMetadataSpec: Sendable, Equatable, Identifiable {
    public let sceneId: String
    public let fullName: String
    public let region: String
    public let biome: String
    public let tagline: String
    public let isFree: Bool
    public let isLoop: Bool
    public let terrain: String
    public let description: String
    public let keyClimbHighlight: String
    public let accentHex: UInt32

    public var id: String { sceneId }
}

public enum MedalsWallFilter: String, Sendable, Equatable, CaseIterable {
    case all
    case earned
    case locked

    public var labelZh: String {
        switch self {
        case .all: return "全部"
        case .earned: return "已点亮"
        case .locked: return "待解锁"
        }
    }
}

public enum MedalsWallModel {
    public static func filterSceneIds(
        allSceneIds: [String] = SceneCatalogMetadata.medalSceneOrder,
        earnedSceneIds: Set<String>,
        filter: MedalsWallFilter
    ) -> [String] {
        switch filter {
        case .all:
            return allSceneIds
        case .earned:
            return allSceneIds.filter { SceneCatalogMetadata.isSceneMedalEarned($0, earnedSceneIds: earnedSceneIds) }
        case .locked:
            return allSceneIds.filter { !SceneCatalogMetadata.isSceneMedalEarned($0, earnedSceneIds: earnedSceneIds) }
        }
    }

    public static func formatEntryLabel(
        earnedCount: Int,
        totalCount: Int = SceneCatalogMetadata.medalSceneOrder.count
    ) -> String {
        let clamped = min(max(earnedCount, 0), totalCount)
        return "\(clamped)/\(totalCount)"
    }
}
