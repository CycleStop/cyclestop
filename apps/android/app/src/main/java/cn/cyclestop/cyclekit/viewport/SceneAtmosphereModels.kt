package cn.cyclestop.cyclekit.viewport

enum class AtmosphereKind {
    WEATHER,
    SEASON,
    TIME_OF_DAY,
    COMPOSITE,
}

enum class AtmosphereIconId {
    SUN,
    SUN_CLOUD_RAIN,
    RAIN_SHOWER,
    SPROUT,
    SNOWFLAKE,
    SUNRISE,
    SUNSET,
    MOON_STARS,
    FOG_MIST,
}

enum class AtmosphereAccentTone {
    AMBER,
    JADE,
    SKY,
    SLATE,
}

enum class AtmosphereQualityRecommendation {
    ANY,
    STANDARD_OR_HIGH,
    HIGH_RECOMMENDED,
}

/**
 * Unified declarative atmosphere preset (100% source-compatible with previous `SceneWeatherOption(id, labelZh)`).
 */
data class SceneWeatherOption(
    val id: String,
    val labelZh: String,
    val shortLabelZh: String = labelZh,
    val captionZh: String = "",
    val iconId: AtmosphereIconId = AtmosphereIconId.SUN,
    val accentTone: AtmosphereAccentTone = AtmosphereAccentTone.SKY,
    val highlightTagZh: String? = null,
    val qualityRecommendation: AtmosphereQualityRecommendation = AtmosphereQualityRecommendation.ANY,
    val lowQualityHintZh: String? = null,
)

/**
 * Extensible world-driven atmosphere specification aligned 1:1 across Desktop, iPadOS, and Android.
 */
data class WorldWeatherSpec(
    val worldId: String,
    val wireKey: String,
    val defaultOptionId: String,
    val options: List<SceneWeatherOption>,
    val kind: AtmosphereKind = AtmosphereKind.WEATHER,
    val dimensionTitleZh: String = when (kind) {
        AtmosphereKind.SEASON -> "场景季节"
        AtmosphereKind.TIME_OF_DAY -> "昼夜时段"
        AtmosphereKind.COMPOSITE -> "场景氛围"
        AtmosphereKind.WEATHER -> "场景天气"
    },
    val l1BadgeSummaryZh: String = options.joinToString(" · ") { it.shortLabelZh },
    val highlightOptionId: String? = null,
)

/**
 * Resolved 3D engine wire parameters for cold-start URL query & `InitMessage`/`ConfigMessage`.
 */
data class SceneWeatherWireParams(
    val coastalSummer: String? = null,
    val hillSpring: String? = null,
    val lakeSeason: String? = null,
) {
    companion object {
        val EMPTY = SceneWeatherWireParams()
    }
}

object SceneAtmosphereQualityHints {
    fun resolve(option: SceneWeatherOption?, isLowQuality: Boolean): String? {
        if (option == null || !isLowQuality) return null
        if (option.qualityRecommendation == AtmosphereQualityRecommendation.ANY) return null
        if (!option.lowQualityHintZh.isNullOrBlank()) return option.lowQualityHintZh
        return "当前为「流畅」画质，在「设置 › 画面与渲染」调高画质可呈现更细腻的天气与光影层次"
    }
}
