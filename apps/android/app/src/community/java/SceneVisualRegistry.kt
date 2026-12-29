package cn.cyclestop.cyclekit.ui.components
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.getValue
import cn.cyclestop.cyclekit.BuildConfig
import cn.cyclestop.cyclekit.R
import cn.cyclestop.cyclekit.catalog.SceneGroup
import cn.cyclestop.cyclekit.ui.theme.HomeHeroArt

enum class SceneVisualId(val id: String) {
    DEFAULT_LOOP("default-loop"),
}

@Immutable
data class SceneBadgeMedia(
    val sceneId: SceneVisualId,
    val slug: String,
    val label: String,
    val topInscription: String,
    val metalTier: String,
    val cardWebpAsset: String,
    val medalWebpAsset: String
)

object SceneVisualRegistry {
    const val ASSETS_ROOT = "design-v2"
    const val HOME_STUDIO_V2_HERO_ASSET = "$ASSETS_ROOT/home-studio-v2-hero.jpg"
    const val HOME_DAWN_ROAD_HERO_ASSET = "$ASSETS_ROOT/home-dawn-road-hero.jpg"
    const val HOME_STUDIO_HERO_ASSET = HOME_STUDIO_V2_HERO_ASSET
    const val HOME_STUDIO_CLASSIC_HERO_ASSET = "$ASSETS_ROOT/home-studio-hero.jpg"
    const val HOME_OUTDOOR_HERO_ASSET = "$ASSETS_ROOT/home-outdoor-hero.jpg"
    const val ALPINE_HERO_ASSET = "$ASSETS_ROOT/art-alpine-hero.jpg"

    val CANONICAL_SCENE_ORDER = emptyList<SceneVisualId>()
    fun resolveSceneVisualId(worldOrSceneId: String?) = SceneVisualId.DEFAULT_LOOP
    fun getSceneArtAssetPath(worldOrSceneId: String?) = ""
    fun getSceneBadge(worldOrSceneId: String?) =
        SceneBadgeMedia(SceneVisualId.DEFAULT_LOOP, "", "", "", "", "", "")
    fun allSceneBadges() = emptyList<SceneBadgeMedia>()

    fun homeHeroAssetPath(heroArt: HomeHeroArt): String = when (heroArt) {
        HomeHeroArt.OUTDOOR -> HOME_OUTDOOR_HERO_ASSET
        HomeHeroArt.ALPINE -> HOME_DAWN_ROAD_HERO_ASSET
        HomeHeroArt.STUDIO -> HOME_STUDIO_V2_HERO_ASSET
    }

    /**
     * Pack-aware artwork resolver:
     * 1. Any open-pack scene (including demo `scene/hairpins` / `scene/short-climb` or local scenes)
     *    ALWAYS resolves its own manifest `preview.thumbnailPath` — NEVER binding hairpins to
     *    official curated `design-v2/art-alpine-hero.jpg`.
     * 2. In `demo` pack mode (`BuildConfig.IS_DEMO_PACK_MODE == true`), NEVER returns `design-v2/` assets.
     * 3. In `official` mode, preserves official Design v2 poster artwork for the 11 official worlds.
     */
    fun resolvePackAwareSceneArtPath(
        sceneGroup: SceneGroup?,
        isDemoMode: Boolean = BuildConfig.IS_DEMO_PACK_MODE,
    ): String? {
        val packPreview = sceneGroup?.previewAssetPath?.trim()?.takeIf { it.isNotEmpty() }
        if (packPreview != null) return packPreview
        if (sceneGroup?.packManifest != null || isDemoMode) return null
        return getSceneArtAssetPath(sceneGroup?.sceneId)
    }

    fun resolvePackAwareSceneArtPath(
        worldOrSceneId: String?,
        packPreviewPath: String? = null,
        isDemoMode: Boolean = BuildConfig.IS_DEMO_PACK_MODE,
    ): String? {
        val cleanPreview = packPreviewPath?.trim()?.takeIf { it.isNotEmpty() }
        if (cleanPreview != null) return cleanPreview
        if (isDemoMode) return null
        return getSceneArtAssetPath(worldOrSceneId)
    }

    fun resolvePackAwareHomeHeroPath(
        heroArt: HomeHeroArt,
        isDemoMode: Boolean = BuildConfig.IS_DEMO_PACK_MODE,
    ): String? = if (isDemoMode) null else homeHeroAssetPath(heroArt)

    fun resolvePackAwareSceneBadge(
        sceneGroup: SceneGroup?,
        isDemoMode: Boolean = BuildConfig.IS_DEMO_PACK_MODE,
    ): SceneBadgeMedia? {
        if (isDemoMode || sceneGroup?.packManifest != null) return null
        return getSceneBadge(sceneGroup?.sceneId)
    }

    fun resolvePackAwareSceneBadge(
        worldOrSceneId: String?,
        isDemoMode: Boolean = BuildConfig.IS_DEMO_PACK_MODE,
    ): SceneBadgeMedia? = if (isDemoMode) null else getSceneBadge(worldOrSceneId)
}
