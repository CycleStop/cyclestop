package cn.cyclestop.cyclekit.viewport

/**
 * Single weather choice rendered by the launch-modal weather selector.
 */
data class SceneWeatherOption(
    val id: String,
    val labelZh: String,
)

/**
 * Extensible world-driven weather specification aligned with open asset scene packs.
 */
data class WorldWeatherSpec(
    val worldId: String,
    val wireKey: String,
    val defaultOptionId: String,
    val options: List<SceneWeatherOption>,
)

/**
 * Resolved 3D engine wire parameters for cold-start URL query & InitMessage/ConfigMessage.
 */
data class SceneWeatherWireParams(
    val coastalSummer: String? = null,
    val hillSpring: String? = null,
) {
    companion object {
        val EMPTY = SceneWeatherWireParams()
    }
}

/**
 * Open-source world weather catalog (zero proprietary official world IDs).
 * Single-weather demo scenes return `null` so the launch modal hides the weather row cleanly.
 */
object SceneWeatherCatalog {
    val SPECS_BY_WORLD_ID: Map<String, WorldWeatherSpec> = emptyMap()

    fun specForWorld(worldOrSegmentId: String?): WorldWeatherSpec? = null

    fun availableOptions(worldOrSegmentId: String?): List<SceneWeatherOption> = emptyList()

    fun defaultWeatherId(worldOrSegmentId: String?): String? = null

    fun resolveWeatherIdForWorld(worldOrSegmentId: String?, selectedWeatherId: String?): String? = null

    fun resolveWireParams(worldOrSegmentId: String?, selectedWeatherId: String?): SceneWeatherWireParams =
        SceneWeatherWireParams.EMPTY
}
