import Foundation

/// Zero-PII analytics normalization for `ui_skin_id` and `cockpit_hud_id`.
/// Built-in official and public demo IDs pass through verbatim; any local/community
/// pack or unknown/unsafe string is normalized to `community_custom` so local file names,
/// paths, or creator names are never leaked in diagnostics or telemetry.
public enum PackTelemetryAnalytics {
    public static let defaultId = "default"
    public static let communityCustomId = "community_custom"

    public static let uiSkinIdAllowlist: Set<String> = [
        defaultId,
        "cn.cyclestop.demo.skin.slate",
        // Build 904 canonical official.* 6 skins
        "official.skin.daylight-studio",
        "official.skin.daylight-sprint",
        "official.skin.obsidian-dusk",
        "official.skin.night-pavilion",
        "official.skin.fresh-terrace",
        "official.skin.fresh-road",
        // Backward-compatible legacy candidate IDs
        "cn.cyclestop.skin.daylight-studio",
        "cn.cyclestop.skin.obsidian-dusk",
        "cn.cyclestop.skin.night-pavilion",
        "cn.cyclestop.skin.fresh-mountain"
    ]

    public static let cockpitHudIdAllowlist: Set<String> = [
        defaultId,
        "cn.cyclestop.demo.hud.minimal",
        // Build 904 canonical official.* 6 HUDs
        "official.hud.sport-precision",
        "official.hud.sport-chrono",
        "official.hud.digits-stealth",
        "official.hud.digits-problock",
        "official.hud.action-wing",
        "official.hud.action-aero",
        // Backward-compatible legacy candidate IDs
        "cn.cyclestop.hud.sport-gauge",
        "cn.cyclestop.hud.kinetic-digits",
        "cn.cyclestop.hud.action-sculpted"
    ]

    public struct SelectionPayload: Sendable, Equatable, Codable {
        public let uiSkinId: String
        public let cockpitHudId: String

        enum CodingKeys: String, CodingKey {
            case uiSkinId = "ui_skin_id"
            case cockpitHudId = "cockpit_hud_id"
        }

        public init(uiSkinId: String, cockpitHudId: String) {
            self.uiSkinId = uiSkinId
            self.cockpitHudId = cockpitHudId
        }
    }

    public static func normalizeUiSkinId(
        _ packId: String?,
        source: OpenPackSource? = nil
    ) -> String {
        if source == .local { return communityCustomId }
        guard let raw = packId?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else {
            return defaultId
        }
        guard !containsUnsafePiiCharacters(raw) else {
            return communityCustomId
        }
        return uiSkinIdAllowlist.contains(raw) ? raw : communityCustomId
    }

    public static func normalizeCockpitHudId(
        _ packId: String?,
        source: OpenPackSource? = nil
    ) -> String {
        if source == .local { return communityCustomId }
        guard let raw = packId?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else {
            return defaultId
        }
        guard !containsUnsafePiiCharacters(raw) else {
            return communityCustomId
        }
        return cockpitHudIdAllowlist.contains(raw) ? raw : communityCustomId
    }

    public static func buildPayload(
        skinId: String?,
        skinSource: OpenPackSource? = nil,
        hudId: String?,
        hudSource: OpenPackSource? = nil
    ) -> SelectionPayload {
        SelectionPayload(
            uiSkinId: normalizeUiSkinId(skinId, source: skinSource),
            cockpitHudId: normalizeCockpitHudId(hudId, source: hudSource)
        )
    }

    private static func containsUnsafePiiCharacters(_ value: String) -> Bool {
        for scalar in value.unicodeScalars {
            if scalar == "/" || scalar == "\\" || scalar.value < 0x20 || scalar.value == 0x7F
                || CharacterSet.whitespacesAndNewlines.contains(scalar) {
                return true
            }
        }
        return false
    }
}
