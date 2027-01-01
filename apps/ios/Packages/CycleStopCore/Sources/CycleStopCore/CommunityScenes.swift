import Foundation

/// Open-source scene metadata registry (zero proprietary world IDs; open demo & local scenes
/// are loaded dynamically from validated `SceneRegistry` packs).
public enum SceneCatalogMetadata {
    public static let sceneOrder: [String] = []
    public static let medalSceneOrder: [String] = []
    public static let metadataBySceneId: [String: SceneMetadataSpec] = [:]

    private static let aliasToSceneId: [String: String] = [
        "default": "csp-synth-short-climb",
        "default-loop": "csp-synth-short-climb",
        "short-climb": "csp-synth-short-climb",
        "synthetic-short-climb": "csp-synth-short-climb",
        "csp-synth-short-climb": "csp-synth-short-climb",
        "hairpins": "csp-synth-alpine-hairpins",
        "synthetic-alpine-hairpins": "csp-synth-alpine-hairpins",
        "csp-synth-alpine-hairpins": "csp-synth-alpine-hairpins"
    ]

    public static func resolveSceneId(_ raw: String?) -> String {
        let norm = raw?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
        return aliasToSceneId[norm] ?? norm
    }

    public static func resolveMedalSceneId(_ sceneId: String?) -> String {
        resolveSceneId(sceneId)
    }

    public static func isSceneMedalEarned(_ sceneId: String, earnedSceneIds: Set<String>) -> Bool {
        let target = resolveMedalSceneId(sceneId)
        return earnedSceneIds.contains { resolveMedalSceneId($0) == target }
    }

    public static func countEarnedMedals(earnedSceneIds: Set<String>) -> Int {
        let normalized = Set(earnedSceneIds.map { resolveMedalSceneId($0) })
        return medalSceneOrder.filter { normalized.contains($0) }.count
    }
}

enum SceneDefaults {
    static let summer = "csp-synth-short-climb"
    static let spring = "csp-synth-alpine-hairpins"
    static let primary = summer
    static let featured = [primary]
    static let turnaround: String? = nil
    static let worldAliases: [String: String] = [:]
    static let extraWeatherSpecs: [String: WorldWeatherSpec] = [:]
    static let canonicalWorldMap: [String: String] = [
        "short-climb": "csp-synth-short-climb",
        "synthetic-short-climb": "csp-synth-short-climb",
        "csp-synth-short-climb": "csp-synth-short-climb",
        "hairpins": "csp-synth-alpine-hairpins",
        "synthetic-alpine-hairpins": "csp-synth-alpine-hairpins",
        "csp-synth-alpine-hairpins": "csp-synth-alpine-hairpins"
    ]
    static let fallback = "csp-synth-short-climb"
    static func usesForwardCamera(_ w: String) -> Bool { false }
}
