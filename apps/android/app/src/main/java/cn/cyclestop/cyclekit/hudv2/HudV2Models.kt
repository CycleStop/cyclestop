package cn.cyclestop.cyclekit.hudv2

import cn.cyclestop.cyclekit.packs.LoadedPack
import cn.cyclestop.cyclekit.packs.OpenPackValidator
import cn.cyclestop.cyclekit.packs.SkinPackEntry
import kotlin.math.atan
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

enum class HudV2FieldStatus {
    LIVE,
    ZERO,
    MISSING,
    STALE,
    DISCONNECTED,
}

data class HudV2MetricReading(
    val field: String,
    val value: Double?,
    val formatted: String,
    val unit: String,
    val status: HudV2FieldStatus,
) {
    val isActive: Boolean
        get() = (status == HudV2FieldStatus.LIVE || status == HudV2FieldStatus.ZERO) && value != null && value.isFinite()
}

data class HudV2TelemetryFrame(
    val fields: Map<String, HudV2MetricReading>,
) {
    fun metric(field: String): HudV2MetricReading = fields[field] ?: HudV2MetricReading(
        field = field,
        value = null,
        formatted = HudV2ColorScales.MISSING_PLACEHOLDER,
        unit = "",
        status = HudV2FieldStatus.MISSING,
    )
}

data class HudV2RenderContext(
    val ftpW: Double = 260.0,
    val maxHrBpm: Double = 190.0,
    val weightKg: Double = 70.0,
    val targetWatts: Double? = null,
    val targetRange: ClosedFloatingPointRange<Double>? = null,
    val cadenceTarget: ClosedFloatingPointRange<Double>? = null,
    val isFreeRide: Boolean = false,
    val isCourseMode: Boolean = false,
    val altitudeMeters: Double? = null,
    val totalAscentMeters: Double? = null,
    val difficultyPercent: Int = 100,
    val intensityPercent: Int = 100,
    val historyByField: Map<String, List<Double>> = emptyMap(),
)

/**
 * Pure-declarative Spec v0.2 HUD composition mode (1:1 parity with Desktop & iPadOS;
 * driven strictly by widget primitive tokens, zero hardcoded pack IDs or private names).
 */
enum class HudV2CompositionMode(val wireValue: String) {
    WATCHMAKER_DUAL_RING("watchmaker-dual-ring"),
    CHRONO_DUAL_RING("chrono-dual-ring"),
    DIGITS_STEALTH("digits-stealth"),
    DIGITS_PROBLOCK("digits-problock"),
    ACTION_WING("action-wing"),
    ACTION_AERO("action-aero"),
    GENERIC_GRID("generic-grid");

    val isMultiCornerFrameless: Boolean
        get() = this == ACTION_WING || this == ACTION_AERO

    companion object {
        fun resolve(hud: cn.cyclestop.cyclekit.packs.HudPackEntry): HudV2CompositionMode {
            if (!hud.schemaVersion.startsWith("0.2")) return GENERIC_GRID
            val widgets = hud.widgets
            val powerArc = widgets.firstOrNull { it.kind == "arc-gauge" && it.bind == "powerW" }
            val cadenceArc = widgets.firstOrNull { it.kind == "arc-gauge" && it.bind == "cadenceRpm" }
            val powerDisplay = widgets.firstOrNull { it.kind == "display-number" && it.bind == "powerW" }
            val inclinometer = widgets.firstOrNull { it.kind == "inclinometer" && it.bind == "gradePct" }

            if (inclinometer != null && powerArc != null) {
                return if (inclinometer.inclinometerStyle == "aero-horizon") ACTION_AERO else ACTION_WING
            }
            if (powerArc != null && cadenceArc != null) {
                return if (powerArc.tickStyle == "zone-radial") CHRONO_DUAL_RING else WATCHMAKER_DUAL_RING
            }
            if (powerDisplay != null && powerArc == null && inclinometer == null) {
                return if (powerDisplay.powerCardStyle == "zone-fill-block") DIGITS_PROBLOCK else DIGITS_STEALTH
            }
            return GENERIC_GRID
        }
    }
}

/**
 * Pure-declarative skin polarity inferred from scrim/window background luminance (zero hardcoded IDs).
 */
enum class SkinPackPolarity {
    LIGHT,
    DARK,
    DUAL;

    val supportsLight: Boolean get() = this == LIGHT || this == DUAL
    val supportsDark: Boolean get() = this == DARK || this == DUAL

    companion object {
        fun infer(skin: SkinPackEntry): SkinPackPolarity {
            val firstStop = skin.scrimStops?.stops?.firstOrNull()?.color
            if (!firstStop.isNullOrBlank()) {
                val parsed = OpenPackValidator.parseColorRgba(firstStop)
                if (parsed != null) {
                    val luma = 0.2126 * parsed.r + 0.7152 * parsed.g + 0.0722 * parsed.b
                    return if (luma < 0.35) DARK else LIGHT
                }
            }
            if (!skin.heroArtworkRef.isNullOrBlank()) {
                val bgRaw = skin.tokensForMode(darkTheme = false)["window.background"]
                val parsed = bgRaw?.let { OpenPackValidator.parseColorRgba(it) }
                if (parsed != null) {
                    val luma = 0.2126 * parsed.r + 0.7152 * parsed.g + 0.0722 * parsed.b
                    return if (luma < 0.35) DARK else LIGHT
                }
            }
            val lightBg = skin.tokensForMode(darkTheme = false)["window.background"]?.let { OpenPackValidator.parseColorRgba(it) }
            val darkBg = skin.tokensForMode(darkTheme = true)["window.background"]?.let { OpenPackValidator.parseColorRgba(it) }
            if (lightBg != null && darkBg != null) {
                val lightLuma = 0.2126 * lightBg.r + 0.7152 * lightBg.g + 0.0722 * lightBg.b
                val darkLuma = 0.2126 * darkBg.r + 0.7152 * darkBg.g + 0.0722 * darkBg.b
                if (lightLuma < 0.35 && darkLuma < 0.35) return DARK
                if (lightLuma >= 0.35 && darkLuma >= 0.35) return LIGHT
            }
            return DUAL
        }

        fun infer(pack: LoadedPack<SkinPackEntry>): SkinPackPolarity = infer(pack.entry)
    }
}

/**
 * 3-way appearance mode shared across Desktop, iPadOS, and Android.
 */
enum class AppThemeMode(val wireValue: String, val labelZh: String) {
    SYSTEM("system", "跟随系统"),
    LIGHT("light", "亮色"),
    DARK("dark", "暗色");

    fun resolveIsDark(systemIsDark: Boolean): Boolean = when (this) {
        SYSTEM -> systemIsDark
        LIGHT -> false
        DARK -> true
    }

    companion object {
        fun fromStorageValue(raw: String?, legacyDarkTheme: Boolean? = null): AppThemeMode =
            entries.firstOrNull { it.wireValue.equals(raw?.trim(), ignoreCase = true) }
                ?: when (legacyDarkTheme) {
                    true -> DARK
                    false -> LIGHT
                    null -> SYSTEM
                }
    }
}

data class HudV2ZoneInfo(
    val id: Int,
    val code: String,
    val nameZh: String,
    val colorArgb: Long,
)

/**
 * Pure-Kotlin authoritative Z1–Z7, HR0–HR5, ClimbPro-6 color scales and zero-blur geometry math
 * for Open Asset Pack Spec v0.2 HUD primitives.
 */
object HudV2ColorScales {
    const val WARM_GOLD_ARGB: Long = 0xFFFFE39AL
    const val DISCONNECTED_INK_ARGB: Long = 0xFF98A4B8L
    const val MISSING_PLACEHOLDER: String = "—"

    val POWER_ZONES: List<HudV2ZoneInfo> = listOf(
        HudV2ZoneInfo(1, "Z1", "恢复", 0xFF8C98A4L),
        HudV2ZoneInfo(2, "Z2", "耐力", 0xFF2B90D9L),
        HudV2ZoneInfo(3, "Z3", "节奏", 0xFF22A86BL),
        HudV2ZoneInfo(4, "Z4", "阈值", 0xFFE5B217L),
        HudV2ZoneInfo(5, "Z5", "VO2", 0xFFF06D2FL),
        HudV2ZoneInfo(6, "Z6", "无氧", 0xFFDC3545L),
        HudV2ZoneInfo(7, "Z7", "冲刺", 0xFF8A56C2L),
    )

    val HR_ZONES: List<HudV2ZoneInfo> = listOf(
        HudV2ZoneInfo(0, "HR0", "基础", 0xFF9AA5B1L),
        HudV2ZoneInfo(1, "HR1", "恢复", 0xFF629CD1L),
        HudV2ZoneInfo(2, "HR2", "有氧", 0xFF22A86BL),
        HudV2ZoneInfo(3, "HR3", "节奏", 0xFFE5B217L),
        HudV2ZoneInfo(4, "HR4", "阈值", 0xFFF06D2FL),
        HudV2ZoneInfo(5, "HR5", "极限", 0xFFE03A2DL),
    )

    val CLIMBPRO_6_ARGB: List<Long> = listOf(
        0xFF38BDF8L,
        0xFF22C55EL,
        0xFFEAB308L,
        0xFFF97316L,
        0xFFEF4444L,
        0xFFC026D3L,
    )

    fun powerZone(powerW: Double, ftpW: Double = 260.0): HudV2ZoneInfo {
        val safeFtp = if (ftpW.isFinite() && ftpW > 0.0) ftpW else 260.0
        val ratio = max(0.0, powerW) / safeFtp
        return when {
            ratio <= 0.55 -> POWER_ZONES[0]
            ratio <= 0.75 -> POWER_ZONES[1]
            ratio <= 0.90 -> POWER_ZONES[2]
            ratio <= 1.05 -> POWER_ZONES[3]
            ratio <= 1.20 -> POWER_ZONES[4]
            ratio <= 1.50 -> POWER_ZONES[5]
            else -> POWER_ZONES[6]
        }
    }

    fun hrZone(bpm: Double, maxHrBpm: Double = 190.0): HudV2ZoneInfo {
        val safeMax = if (maxHrBpm.isFinite() && maxHrBpm > 0.0) maxHrBpm else 190.0
        val ratio = max(0.0, bpm) / safeMax
        return when {
            ratio <= 0.55 -> HR_ZONES[0]
            ratio <= 0.65 -> HR_ZONES[1]
            ratio <= 0.75 -> HR_ZONES[2]
            ratio <= 0.85 -> HR_ZONES[3]
            ratio <= 0.93 -> HR_ZONES[4]
            else -> HR_ZONES[5]
        }
    }

    fun climbProColorArgb(gradePct: Double): Long = when {
        gradePct < 0.0 -> CLIMBPRO_6_ARGB[0]
        gradePct < 3.0 -> CLIMBPRO_6_ARGB[1]
        gradePct < 6.0 -> CLIMBPRO_6_ARGB[2]
        gradePct < 9.0 -> CLIMBPRO_6_ARGB[3]
        gradePct < 12.0 -> CLIMBPRO_6_ARGB[4]
        else -> CLIMBPRO_6_ARGB[5]
    }

    /** Converts grade percentage to visual tilt angle via atan(gradePct / 100), saturated to ±20°. */
    fun inclinometerAngleDeg(gradePct: Double): Double {
        val deg = Math.toDegrees(atan(gradePct / 100.0))
        return deg.coerceIn(-20.0, 20.0)
    }

    /** Computes lit segments count for `diagonal-bar`; returns 0 on stale/disconnected. */
    fun litDiagonalSegments(reading: HudV2MetricReading, scaleMax: Double, segments: Int): Int {
        if (!reading.isActive || reading.value == null || scaleMax <= 0.0) return 0
        val clamped = segments.coerceIn(8, 32)
        val ratio = (reading.value / scaleMax).coerceIn(0.0, 1.0)
        return (ratio * clamped).roundToInt()
    }

    /** Computes normalized `(x, y)` sparkline coordinates in `[0, 1] x [0, 1]`; empty when inactive. */
    fun normalizedSparklinePoints(
        reading: HudV2MetricReading,
        history: List<Double>,
        maxSamples: Int,
    ): List<Pair<Float, Float>> {
        if (!reading.isActive) return emptyList()
        val cap = maxSamples.coerceIn(8, 32)
        val finite = history.filter { it.isFinite() }.takeLast(cap)
        if (finite.size < 2) return emptyList()
        val lo = finite.min()
        val hi = finite.max()
        val span = max(1.0, hi - lo)
        val denom = (finite.size - 1).toDouble()
        return finite.mapIndexed { idx, v ->
            val x = (idx / denom).toFloat()
            val y = ((v - lo) / span).toFloat()
            x to y
        }
    }
}

data class ResolvedSkinV2ScrimStop(
    val position: Float,
    val rgba: OpenPackValidator.RgbaColor,
)

data class ResolvedSkinV2Presentation(
    val heroArtworkRelativeRef: String?,
    val heroArtworkAssetPath: String?,
    val heroArtworkMediaType: String?,
    val scrimAngleDeg: Float?,
    val scrimStops: List<ResolvedSkinV2ScrimStop>,
)

/**
 * Pure-Kotlin Skin v0.2 `heroArtworkRef` + `scrimStops` resolver for Android ThemeRegistry consumers.
 */
object SkinV2PresentationResolver {
    fun resolve(pack: LoadedPack<SkinPackEntry>): ResolvedSkinV2Presentation {
        val skin = pack.entry
        val heroFile = skin.heroArtworkRef?.let { ref ->
            pack.manifest.files.firstOrNull {
                it.path == ref &&
                    it.mediaType in OpenPackValidator.SKIN_V2_HERO_MEDIA_TYPES &&
                    it.bytes <= OpenPackValidator.SKIN_V2_HERO_MAX_BYTES &&
                    OpenPackValidator.isSafePackRelativePath(ref)
            }
        }
        val scrim = skin.scrimStops
        var validAngle: Float? = null
        val parsedStops = mutableListOf<ResolvedSkinV2ScrimStop>()
        if (scrim != null && scrim.angleDeg.isFinite() && scrim.angleDeg in 0.0..360.0 && scrim.stops.size in 2..6) {
            var prev = -1.0
            var allOk = true
            for (st in scrim.stops) {
                val col = OpenPackValidator.parseColorRgba(st.color)
                if (!st.position.isFinite() || st.position !in 0.0..1.0 || st.position < prev || col == null) {
                    allOk = false
                    break
                }
                prev = st.position
                parsedStops.add(ResolvedSkinV2ScrimStop(position = st.position.toFloat(), rgba = col))
            }
            if (allOk) {
                validAngle = scrim.angleDeg.toFloat()
            } else {
                parsedStops.clear()
            }
        }
        return ResolvedSkinV2Presentation(
            heroArtworkRelativeRef = heroFile?.path,
            heroArtworkAssetPath = heroFile?.let { pack.resolvePackAssetPath(it.path) },
            heroArtworkMediaType = heroFile?.mediaType,
            scrimAngleDeg = validAngle,
            scrimStops = parsedStops,
        )
    }
}

data class CockpitHudProjectedRow(
    val rowIndex: Int,
    val widgets: List<cn.cyclestop.cyclekit.packs.HudWidgetDescriptor>,
)

/**
 * Shared Build 904 right-dock HUD grid projection (1:1 parity with Desktop & iPadOS):
 * - Strips descriptive top-strip `label` widgets & sparse full-canvas top-bar duplicates (`elapsedSec`/`progress01`).
 * - Deduplicates repeated telemetry fields within one top-right HUD card (preferring signature v0.2 primitives).
 * - Preserves v0.1 packs (e.g. `demo/hud/minimal`) untouched.
 */
object CockpitHudGridProjection {
    private fun richnessScore(w: cn.cyclestop.cyclekit.packs.HudWidgetDescriptor): Int = when (w.kind) {
        "arc-gauge" -> 100
        "inclinometer" -> 95
        "sparkline" -> 90
        "display-number" -> {
            val styled = (!w.zoneEdge.isNullOrBlank() && w.zoneEdge != "none") ||
                (!w.headerFillMode.isNullOrBlank() && w.headerFillMode != "none") ||
                (!w.powerCardStyle.isNullOrBlank() && w.powerCardStyle != "standard")
            if (styled) 88 else 50
        }
        "diagonal-bar" -> 80
        "ring" -> 60
        "bar" -> 45
        "number" -> 40
        else -> 10
    }

    private fun deduplicateByField(
        widgets: List<cn.cyclestop.cyclekit.packs.HudWidgetDescriptor>,
    ): List<cn.cyclestop.cyclekit.packs.HudWidgetDescriptor> {
        val bestByField = LinkedHashMap<String, cn.cyclestop.cyclekit.packs.HudWidgetDescriptor>()
        for (w in widgets) {
            val field = w.bind ?: continue
            val existing = bestByField[field]
            if (existing == null || richnessScore(w) > richnessScore(existing)) {
                bestByField[field] = w
            }
        }
        val chosenIds = bestByField.values.mapTo(HashSet()) { it.id }
        return widgets.filter { it.bind == null || it.id in chosenIds }
    }

    fun resolveRows(hud: cn.cyclestop.cyclekit.packs.HudPackEntry): List<CockpitHudProjectedRow> {
        val isV2 = hud.schemaVersion.startsWith("0.2")
        val widgets = hud.widgets
        if (!isV2) {
            val grouped = widgets.sortedWith(compareBy({ it.grid.row }, { it.grid.col })).groupBy { it.grid.row }
            return grouped.keys.sorted().mapIndexed { idx, rowKey ->
                CockpitHudProjectedRow(idx, grouped[rowKey].orEmpty())
            }
        }

        val cols = hud.columns
        val rows = hud.rows
        val hasRightFlank = widgets.any { it.grid.row >= 1 && it.grid.col >= max(8, cols - 4) }
        val hasCenterLower = widgets.any {
            it.grid.row >= 2 && it.grid.col < max(8, cols - 4) && (it.grid.col + it.grid.colSpan) > 3
        }
        val isSparseFullCanvas = cols >= 12 && rows >= 8 && hasRightFlank && !hasCenterLower

        val stripped = widgets.filter { w ->
            if (w.kind == "label") return@filter false
            if (isSparseFullCanvas) {
                if (w.grid.row == 0 && (w.bind == "elapsedSec" || w.slot == "upper" || w.slot == "aux")) {
                    return@filter false
                }
                if (w.grid.row == 1 && w.bind == "progress01" && w.grid.col >= 2 && (w.grid.col + w.grid.colSpan) <= cols - 2) {
                    return@filter false
                }
            }
            true
        }

        val unique = deduplicateByField(stripped)
        val arcs = unique.filter { it.kind == "arc-gauge" }
        val heroPower = unique.filter { w ->
            w.kind == "display-number" && w.bind == "powerW" && arcs.none { it.bind == "powerW" }
        }
        val visualAux = unique.filter { it.kind == "inclinometer" || it.kind == "sparkline" }
        val diagBars = unique.filter { it.kind == "diagonal-bar" && it.bind != "progress01" }
        val completionBars = unique.filter { it.bind == "progress01" }
        val usedIds = (arcs + heroPower + visualAux + diagBars + completionBars).mapTo(HashSet()) { it.id }
        val scalarMetrics = unique
            .filter { it.id !in usedIds }
            .sortedWith(compareBy({ it.grid.row }, { it.grid.col }))

        val out = mutableListOf<CockpitHudProjectedRow>()
        fun appendChunked(items: List<cn.cyclestop.cyclekit.packs.HudWidgetDescriptor>, perRow: Int = 2) {
            items.chunked(perRow).forEach { chunk ->
                out.add(CockpitHudProjectedRow(out.size, chunk))
            }
        }
        appendChunked(arcs, 2)
        heroPower.forEach { out.add(CockpitHudProjectedRow(out.size, listOf(it))) }
        appendChunked(visualAux, 2)
        appendChunked(scalarMetrics, 2)
        appendChunked(diagBars, 2)
        completionBars.forEach { out.add(CockpitHudProjectedRow(out.size, listOf(it))) }
        return out
    }
}
