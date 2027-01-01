package cn.cyclestop.cyclekit.viewport

/**
 * Open-source world atmosphere catalog (zero proprietary official world IDs).
 * Single-atmosphere demo scenes return `null` so all atmosphere pickers auto-hide cleanly.
 */
object SceneWeatherCatalog {
    val SPECS_BY_WORLD_ID: Map<String, WorldWeatherSpec> = emptyMap()

    fun canonicalWorldKey(worldOrSegmentId: String?): String? = null

    fun specForWorld(worldOrSegmentId: String?): WorldWeatherSpec? = null

    fun availableOptions(worldOrSegmentId: String?): List<SceneWeatherOption> = emptyList()

    fun defaultWeatherId(worldOrSegmentId: String?): String? = null

    fun resolveWeatherIdForWorld(
        worldOrSegmentId: String?,
        selectedWeatherId: String?,
        preferences: Map<String, String> = emptyMap(),
    ): String? = null

    fun resolveOptionForWorld(
        worldOrSegmentId: String?,
        selectedWeatherId: String? = null,
        preferences: Map<String, String> = emptyMap(),
    ): SceneWeatherOption? = null

    fun resolveWireParams(worldOrSegmentId: String?, selectedWeatherId: String?): SceneWeatherWireParams =
        SceneWeatherWireParams.EMPTY
}
