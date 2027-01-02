package cn.cyclestop.cyclekit.packs

import org.json.JSONObject

/**
 * Zero-PII analytics normalization for `ui_skin_id` and `cockpit_hud_id`.
 * Built-in official and public demo IDs pass through verbatim; any local/community pack,
 * path, author name, or unrecognized string is normalized to `community_custom`.
 */
object PackTelemetryAnalytics {
    const val DEFAULT_ID = "default"
    const val COMMUNITY_CUSTOM_ID = "community_custom"

    val UI_SKIN_ID_ALLOWLIST: Set<String> = setOf(
        DEFAULT_ID,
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
        "cn.cyclestop.skin.fresh-mountain",
    )

    val COCKPIT_HUD_ID_ALLOWLIST: Set<String> = setOf(
        DEFAULT_ID,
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
        "cn.cyclestop.hud.action-sculpted",
    )

    data class SelectionPayload(
        val uiSkinId: String,
        val cockpitHudId: String,
    ) {
        fun toJson(): JSONObject = JSONObject().apply {
            put("ui_skin_id", uiSkinId)
            put("cockpit_hud_id", cockpitHudId)
        }
    }

    fun normalizeUiSkinId(packId: String?, source: PackSource? = null): String {
        if (source == PackSource.LOCAL) return COMMUNITY_CUSTOM_ID
        val trimmed = packId?.trim().orEmpty()
        if (trimmed.isEmpty()) return DEFAULT_ID
        if (hasUnsafePiiChars(trimmed)) return COMMUNITY_CUSTOM_ID
        return if (trimmed in UI_SKIN_ID_ALLOWLIST) trimmed else COMMUNITY_CUSTOM_ID
    }

    fun normalizeCockpitHudId(packId: String?, source: PackSource? = null): String {
        if (source == PackSource.LOCAL) return COMMUNITY_CUSTOM_ID
        val trimmed = packId?.trim().orEmpty()
        if (trimmed.isEmpty()) return DEFAULT_ID
        if (hasUnsafePiiChars(trimmed)) return COMMUNITY_CUSTOM_ID
        return if (trimmed in COCKPIT_HUD_ID_ALLOWLIST) trimmed else COMMUNITY_CUSTOM_ID
    }

    fun buildPayload(
        skinId: String?,
        skinSource: PackSource? = null,
        hudId: String?,
        hudSource: PackSource? = null,
    ): SelectionPayload = SelectionPayload(
        uiSkinId = normalizeUiSkinId(skinId, skinSource),
        cockpitHudId = normalizeCockpitHudId(hudId, hudSource),
    )

    private fun hasUnsafePiiChars(value: String): Boolean =
        value.any { ch -> ch == '/' || ch == '\\' || ch.code < 0x20 || ch.code == 0x7F || ch.isWhitespace() }
}
