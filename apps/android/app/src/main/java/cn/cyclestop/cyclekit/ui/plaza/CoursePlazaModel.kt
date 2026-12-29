package cn.cyclestop.cyclekit.ui.plaza

import androidx.compose.runtime.Immutable
import androidx.compose.ui.graphics.Color
import cn.cyclestop.cyclekit.catalog.CatalogWorkout
import cn.cyclestop.cyclekit.catalog.CatalogWorkoutStep
import cn.cyclestop.cyclekit.catalog.LocalRideRecord
import cn.cyclestop.cyclekit.catalog.PlazaSectionMembership
import cn.cyclestop.cyclekit.ui.components.WorkoutProfileStep
import cn.cyclestop.cyclekit.ui.theme.CycleStopZones
import java.time.Instant
import kotlin.math.max
import kotlin.math.roundToInt

enum class PlazaDeckKind {
    THEMES,
    COLLECTIONS,
}

enum class PlazaThemeGroup {
    CORE,
    SPECIAL,
}

enum class PlazaViewMode {
    SPATIAL,
    LIST,
}

data class PlazaProfileStep(
    val name: String,
    val phase: String,
    val durationSeconds: Int,
    val startRatio: Double?,
    val endRatio: Double? = startRatio,
    val cadenceMin: Int? = null,
    val cadenceMax: Int? = null,
) {
    val isFreeRide: Boolean
        get() = startRatio == null && endRatio == null

    fun peakRatio(): Double {
        val s = startRatio ?: return 0.0
        val e = endRatio ?: s
        return max(s, e)
    }

    fun avgRatio(): Double {
        val s = startRatio ?: return 0.5
        val e = endRatio ?: s
        return (s + e) / 2.0
    }

    fun toWorkoutProfileStep(index: Int): WorkoutProfileStep =
        if (isFreeRide) {
            WorkoutProfileStep(
                id = "plaza-step-$index",
                durationSeconds = durationSeconds.coerceAtLeast(1),
                startFtpRatio = null,
                endFtpRatio = null,
                isRamp = false,
            )
        } else {
            val s = startRatio ?: 0.5
            val e = endRatio ?: s
            WorkoutProfileStep(
                id = "plaza-step-$index",
                durationSeconds = durationSeconds.coerceAtLeast(1),
                startFtpRatio = s,
                endFtpRatio = e,
                isRamp = s != e,
            )
        }
}

sealed interface PlazaDeckItem {
    val id: String
    val name: String
    val num: String
    val accentHex: String
    val accentColor: Color
    val count: Int
    val repSteps: List<PlazaProfileStep>
    val displayShortName: String
    val displaySeriesName: String
    val supportsLadder: Boolean
}

data class PlazaThemeConfig(
    val id: String,
    val name: String,
    val seriesName: String,
    val num: String,
    val accentHex: String,
    val accentColor: Color,
    val group: PlazaThemeGroup,
    val hasLadder: Boolean,
    val fallbackSteps: List<PlazaProfileStep>,
)

data class PlazaCollectionConfig(
    val id: String,
    val name: String,
    val shortName: String,
    val num: String,
    val accentHex: String,
    val accentColor: Color,
    val fallbackSteps: List<PlazaProfileStep>,
)

data class PlazaThemeItem(
    override val id: String,
    override val name: String,
    val seriesName: String,
    override val num: String,
    override val accentHex: String,
    override val accentColor: Color,
    val group: PlazaThemeGroup,
    val hasLadder: Boolean,
    val fallbackSteps: List<PlazaProfileStep>,
    override val count: Int,
    override val repSteps: List<PlazaProfileStep>,
) : PlazaDeckItem {
    override val displayShortName: String get() = name
    override val displaySeriesName: String get() = seriesName
    override val supportsLadder: Boolean get() = hasLadder
}

data class PlazaCollectionItem(
    override val id: String,
    override val name: String,
    val shortName: String,
    override val num: String,
    override val accentHex: String,
    override val accentColor: Color,
    val fallbackSteps: List<PlazaProfileStep>,
    override val count: Int,
    override val repSteps: List<PlazaProfileStep>,
) : PlazaDeckItem {
    override val displayShortName: String get() = shortName
    override val displaySeriesName: String get() = name
    override val supportsLadder: Boolean get() = false
}

data class PlazaWorkout(
    val id: String,
    val raw: CatalogWorkout,
    val displayName: String,
    val keyStructure: String,
    val coreStructure: String,
    val durationSeconds: Int,
    val loadPoints: Int,
    val intensityFactor: Double,
    val primarySectionId: String,
    val sections: List<PlazaSectionMembership>,
    val goldenTier: String?,
    val groupLabel: String,
    val recommendedTrainerMode: String,
    val difficultyLevel: Int,
    val structureProfile: String,
    val collections: List<String>,
    val steps: List<PlazaProfileStep>,
)

data class PlazaLadderResult(
    val ladder: List<PlazaWorkout>,
    val isRealLadder: Boolean,
)

data class PlazaChapterGroup(
    val name: String,
    val workouts: List<PlazaWorkout>,
)

data class AggregatedWorkoutHistory(
    val completedCounts: Map<String, Int>,
    val lastRiddenWorkoutId: String?,
)

/**
 * Immutable precomputed snapshot of the entire Course Plaza (245+ workouts enriched, indexed,
 * grouped into themes/collections, and V1–V5 ladders sorted once off the main thread).
 */
@Immutable
data class PlazaCatalogSnapshot(
    val sourceWorkouts: List<CatalogWorkout>,
    val plazaWorkouts: List<PlazaWorkout>,
    val modeById: Map<String, String>,
    val themeItems: List<PlazaThemeItem>,
    val collectionItems: List<PlazaCollectionItem>,
    val themeById: Map<String, PlazaThemeItem>,
    val collectionById: Map<String, PlazaCollectionItem>,
    val coreItems: List<PlazaThemeItem>,
    val leftBounceItems: List<PlazaThemeItem>,
    val rightBounceItems: List<PlazaCollectionItem>,
    val deckWorkoutsByThemeId: Map<String, List<PlazaWorkout>>,
    val ladderByThemeId: Map<String, PlazaLadderResult>,
    val categories: List<String>,
) {
    companion object {
        val EMPTY = PlazaCatalogSnapshot(
            sourceWorkouts = emptyList(),
            plazaWorkouts = emptyList(),
            modeById = emptyMap(),
            themeItems = emptyList(),
            collectionItems = emptyList(),
            themeById = emptyMap(),
            collectionById = emptyMap(),
            coreItems = emptyList(),
            leftBounceItems = emptyList(),
            rightBounceItems = emptyList(),
            deckWorkoutsByThemeId = emptyMap(),
            ladderByThemeId = emptyMap(),
            categories = listOf("全部"),
        )
    }
}

object CoursePlazaModel {

    val CORE_THEME_IDS: List<String> = listOf(
        "aerobic_base",
        "tempo",
        "sweet_spot",
        "threshold",
        "vo2max",
        "anaerobic_sprint",
    )

    val LEFT_BOUNCE_THEME_IDS: List<String> = listOf(
        "climbing",
        "technique",
        "recovery_prerace",
        "baseline",
    )

    val RIGHT_BOUNCE_COLLECTION_IDS: List<String> = listOf(
        "express_under_35m",
        "pure_z2_aerobic",
        "climbing_focus",
        "race_and_group_ride",
        "pro_and_grand_tour",
    )

    val SERIES_NAMES: Map<String, String> = mapOf(
        "aerobic_base" to "有氧基础",
        "tempo" to "节奏巡航",
        "sweet_spot" to "甜区持续",
        "threshold" to "乳酸阈值",
        "vo2max" to "最大摄氧",
        "anaerobic_sprint" to "无氧能力",
        "climbing" to "坡道爬坡",
        "technique" to "踏频与技巧",
        "recovery_prerace" to "恢复与赛前",
        "baseline" to "基线测试",
    )

    val TRAINER_MODE_LABELS: Map<String, String> = mapOf(
        "erg" to "ERG",
        "resistance" to "FreeRide",
        "either" to "ERG/FreeRide",
    )

    private fun makeStep(
        name: String,
        phase: String,
        durationSeconds: Int,
        startRatio: Double,
        endRatio: Double = startRatio,
        cadenceMin: Int? = null,
        cadenceMax: Int? = null,
    ): PlazaProfileStep = PlazaProfileStep(
        name = name,
        phase = phase,
        durationSeconds = durationSeconds,
        startRatio = startRatio,
        endRatio = endRatio,
        cadenceMin = cadenceMin,
        cadenceMax = cadenceMax,
    )

    val PLAZA_THEMES: List<PlazaThemeConfig> = listOf(
        PlazaThemeConfig(
            id = "aerobic_base",
            name = "有氧基础",
            seriesName = "有氧基础",
            num = "01",
            accentHex = "#2B90D9",
            accentColor = Color(0xFF2B90D9),
            group = PlazaThemeGroup.CORE,
            hasLadder = true,
            fallbackSteps = listOf(
                makeStep("渐进热身", "WARMUP", 600, 0.48, 0.64, 85, 85),
                makeStep("稳态主段", "WORK", 2700, 0.67, 0.67, 86, 86),
                makeStep("放松冷身", "COOLDOWN", 300, 0.55, 0.42, 82, 82),
            ),
        ),
        PlazaThemeConfig(
            id = "tempo",
            name = "节奏",
            seriesName = "节奏巡航",
            num = "02",
            accentHex = "#22A86B",
            accentColor = Color(0xFF22A86B),
            group = PlazaThemeGroup.CORE,
            hasLadder = true,
            fallbackSteps = listOf(
                makeStep("渐进热身", "WARMUP", 600, 0.48, 0.68, 85, 85),
                makeStep("间歇主段 1/2", "WORK", 720, 0.82, 0.82, 87, 87),
                makeStep("间歇恢复 1/2", "RECOVERY", 300, 0.55),
                makeStep("间歇主段 2/2", "WORK", 720, 0.82, 0.82, 87, 87),
                makeStep("间歇恢复 2/2", "RECOVERY", 300, 0.55),
                makeStep("稳态巡航", "WORK", 600, 0.64, 0.64, 85, 85),
                makeStep("放松冷身", "COOLDOWN", 360, 0.54, 0.40, 80, 80),
            ),
        ),
        PlazaThemeConfig(
            id = "sweet_spot",
            name = "甜区",
            seriesName = "甜区持续",
            num = "03",
            accentHex = "#84B81A",
            accentColor = Color(0xFF84B81A),
            group = PlazaThemeGroup.CORE,
            hasLadder = true,
            fallbackSteps = listOf(
                makeStep("渐进热身", "WARMUP", 600, 0.48, 0.72, 85, 85),
                makeStep("甜区主段 1/2", "WORK", 840, 0.90, 0.90, 88, 88),
                makeStep("间歇恢复 1/2", "RECOVERY", 300, 0.55),
                makeStep("甜区主段 2/2", "WORK", 840, 0.90, 0.90, 88, 88),
                makeStep("间歇恢复 2/2", "RECOVERY", 300, 0.55),
                makeStep("放松冷身", "COOLDOWN", 360, 0.52, 0.40, 80, 80),
            ),
        ),
        PlazaThemeConfig(
            id = "threshold",
            name = "阈值",
            seriesName = "乳酸阈值",
            num = "04",
            accentHex = "#E5B217",
            accentColor = Color(0xFFE5B217),
            group = PlazaThemeGroup.CORE,
            hasLadder = true,
            fallbackSteps = listOf(
                makeStep("渐进热身", "WARMUP", 600, 0.48, 0.74, 85, 85),
                makeStep("阈值主段 1/2", "WORK", 840, 0.98, 0.98, 88, 88),
                makeStep("间歇恢复 1/2", "RECOVERY", 300, 0.55),
                makeStep("阈值主段 2/2", "WORK", 840, 0.98, 0.98, 88, 88),
                makeStep("间歇恢复 2/2", "RECOVERY", 300, 0.55),
                makeStep("放松冷身", "COOLDOWN", 360, 0.52, 0.40, 80, 80),
            ),
        ),
        PlazaThemeConfig(
            id = "vo2max",
            name = "最大摄氧",
            seriesName = "最大摄氧",
            num = "05",
            accentHex = "#F06D2F",
            accentColor = Color(0xFFF06D2F),
            group = PlazaThemeGroup.CORE,
            hasLadder = true,
            fallbackSteps = listOf(
                makeStep("渐进热身", "WARMUP", 600, 0.48, 0.78, 88, 88),
                makeStep("高强主段 1/4", "WORK", 240, 1.14, 1.14, 94, 94),
                makeStep("间歇恢复 1/4", "RECOVERY", 180, 0.52),
                makeStep("高强主段 2/4", "WORK", 240, 1.14, 1.14, 94, 94),
                makeStep("间歇恢复 2/4", "RECOVERY", 180, 0.52),
                makeStep("高强主段 3/4", "WORK", 240, 1.14, 1.14, 94, 94),
                makeStep("间歇恢复 3/4", "RECOVERY", 180, 0.52),
                makeStep("高强主段 4/4", "WORK", 240, 1.14, 1.14, 94, 94),
                makeStep("放松冷身", "COOLDOWN", 420, 0.52, 0.40, 80, 80),
            ),
        ),
        PlazaThemeConfig(
            id = "anaerobic_sprint",
            name = "无氧与冲刺",
            seriesName = "无氧能力",
            num = "06",
            accentHex = "#DC3545",
            accentColor = Color(0xFFDC3545),
            group = PlazaThemeGroup.CORE,
            hasLadder = true,
            fallbackSteps = listOf(
                makeStep("渐进热身", "WARMUP", 600, 0.48, 0.78, 88, 88),
                makeStep("无氧冲刺 1/5", "WORK", 60, 1.34, 1.34, 96, 96),
                makeStep("间歇恢复 1/5", "RECOVERY", 210, 0.50),
                makeStep("无氧冲刺 2/5", "WORK", 60, 1.34, 1.34, 96, 96),
                makeStep("间歇恢复 2/5", "RECOVERY", 210, 0.50),
                makeStep("无氧冲刺 3/5", "WORK", 60, 1.34, 1.34, 96, 96),
                makeStep("间歇恢复 3/5", "RECOVERY", 210, 0.50),
                makeStep("无氧冲刺 4/5", "WORK", 60, 1.34, 1.34, 96, 96),
                makeStep("间歇恢复 4/5", "RECOVERY", 210, 0.50),
                makeStep("无氧冲刺 5/5", "WORK", 60, 1.34, 1.34, 96, 96),
                makeStep("放松冷身", "COOLDOWN", 420, 0.52, 0.40, 80, 80),
            ),
        ),
        PlazaThemeConfig(
            id = "climbing",
            name = "坡道",
            seriesName = "坡道爬坡",
            num = "07",
            accentHex = "#D97706",
            accentColor = Color(0xFFD97706),
            group = PlazaThemeGroup.SPECIAL,
            hasLadder = true,
            fallbackSteps = listOf(
                makeStep("渐进热身", "WARMUP", 480, 0.50, 0.75),
                makeStep("坡道节奏", "WORK", 360, 0.82, 0.82, 72, 78),
                makeStep("坡道阈值", "WORK", 240, 0.96, 0.96, 70, 76),
                makeStep("坡顶加速", "WORK", 90, 1.06, 1.06, 75, 80),
                makeStep("恢复段", "RECOVERY", 240, 0.55),
                makeStep("坡道节奏", "WORK", 360, 0.82, 0.82, 72, 78),
                makeStep("坡道阈值", "WORK", 240, 0.96, 0.96, 70, 76),
                makeStep("渐降冷身", "COOLDOWN", 300, 0.68, 0.46),
            ),
        ),
        PlazaThemeConfig(
            id = "technique",
            name = "技巧",
            seriesName = "踏频与技巧",
            num = "08",
            accentHex = "#1D6FA8",
            accentColor = Color(0xFF1D6FA8),
            group = PlazaThemeGroup.SPECIAL,
            hasLadder = true,
            fallbackSteps = listOf(
                makeStep("渐进热身", "WARMUP", 360, 0.50, 0.70),
                makeStep("高踏频练习", "WORK", 120, 0.76, 0.76, 100, 110),
                makeStep("恢复段", "RECOVERY", 120, 0.55),
                makeStep("低踏频踩踏", "WORK", 180, 0.84, 0.84, 60, 68),
                makeStep("恢复段", "RECOVERY", 120, 0.55),
                makeStep("高踏频练习", "WORK", 120, 0.76, 0.76, 100, 110),
                makeStep("恢复段", "RECOVERY", 120, 0.55),
                makeStep("低踏频踩踏", "WORK", 180, 0.84, 0.84, 60, 68),
                makeStep("放松冷身", "COOLDOWN", 300, 0.55, 0.44),
            ),
        ),
        PlazaThemeConfig(
            id = "recovery_prerace",
            name = "恢复与赛前",
            seriesName = "恢复与赛前",
            num = "09",
            accentHex = "#8C98A4",
            accentColor = Color(0xFF8C98A4),
            group = PlazaThemeGroup.SPECIAL,
            hasLadder = false,
            fallbackSteps = listOf(
                makeStep("渐进热身", "WARMUP", 300, 0.42, 0.50),
                makeStep("轻松恢复", "RECOVERY", 1200, 0.50),
                makeStep("放松冷身", "COOLDOWN", 300, 0.50, 0.40),
            ),
        ),
        PlazaThemeConfig(
            id = "baseline",
            name = "基线测试",
            seriesName = "基线测试",
            num = "10",
            accentHex = "#8A56C2",
            accentColor = Color(0xFF8A56C2),
            group = PlazaThemeGroup.SPECIAL,
            hasLadder = false,
            fallbackSteps = listOf(
                makeStep("热身", "WARMUP", 300, 0.46),
                makeStep("阶梯 1", "WORK", 120, 0.64),
                makeStep("阶梯 2", "WORK", 120, 0.76),
                makeStep("阶梯 3", "WORK", 120, 0.88),
                makeStep("阶梯 4", "WORK", 120, 1.00),
                makeStep("阶梯 5", "WORK", 120, 1.14),
                makeStep("阶梯 6", "WORK", 120, 1.28),
                makeStep("阶梯 7", "WORK", 120, 1.44),
                makeStep("放松冷身", "COOLDOWN", 360, 0.46),
            ),
        ),
    )

    val PLAZA_COLLECTIONS: List<PlazaCollectionConfig> = listOf(
        PlazaCollectionConfig(
            id = "express_under_35m",
            name = "≤35 分钟高效",
            shortName = "≤35m 高效",
            num = "S1",
            accentHex = "#F06D2F",
            accentColor = Color(0xFFF06D2F),
            fallbackSteps = listOf(
                makeStep("快速热身", "WARMUP", 300, 0.48, 0.72),
                makeStep("高效间歇 1/3", "WORK", 240, 0.94),
                makeStep("恢复", "RECOVERY", 90, 0.54),
                makeStep("高效间歇 2/3", "WORK", 240, 0.98),
                makeStep("恢复", "RECOVERY", 90, 0.54),
                makeStep("高效间歇 3/3", "WORK", 240, 1.05),
                makeStep("冷身", "COOLDOWN", 240, 0.52, 0.42),
            ),
        ),
        PlazaCollectionConfig(
            id = "pure_z2_aerobic",
            name = "纯有氧打底",
            shortName = "纯有氧打底",
            num = "S2",
            accentHex = "#2B90D9",
            accentColor = Color(0xFF2B90D9),
            fallbackSteps = listOf(
                makeStep("渐进热身", "WARMUP", 480, 0.45, 0.62),
                makeStep("稳定有氧", "WORK", 2400, 0.68),
                makeStep("放松冷身", "COOLDOWN", 360, 0.58, 0.42),
            ),
        ),
        PlazaCollectionConfig(
            id = "climbing_focus",
            name = "爬坡持续输出",
            shortName = "爬坡持续",
            num = "S3",
            accentHex = "#D97706",
            accentColor = Color(0xFFD97706),
            fallbackSteps = listOf(
                makeStep("渐进热身", "WARMUP", 480, 0.48, 0.74),
                makeStep("持续爬坡 1", "WORK", 600, 0.88),
                makeStep("缓坡过渡", "RECOVERY", 180, 0.60),
                makeStep("持续爬坡 2", "WORK", 600, 0.94),
                makeStep("坡顶拉扯", "WORK", 120, 1.06),
                makeStep("冷身", "COOLDOWN", 300, 0.62, 0.45),
            ),
        ),
        PlazaCollectionConfig(
            id = "race_and_group_ride",
            name = "团骑与竞赛模拟",
            shortName = "团骑竞赛",
            num = "S4",
            accentHex = "#DC3545",
            accentColor = Color(0xFFDC3545),
            fallbackSteps = listOf(
                makeStep("热身", "WARMUP", 360, 0.50, 0.74),
                makeStep("进攻拉扯", "WORK", 45, 1.26),
                makeStep("主集团巡航", "WORK", 300, 0.82),
                makeStep("进攻拉扯", "WORK", 45, 1.26),
                makeStep("主集团巡航", "WORK", 300, 0.84),
                makeStep("终点加速", "WORK", 60, 1.34),
                makeStep("冷身", "COOLDOWN", 300, 0.52, 0.42),
            ),
        ),
        PlazaCollectionConfig(
            id = "pro_and_grand_tour",
            name = "职业与环法同款",
            shortName = "环法同款",
            num = "S5",
            accentHex = "#E5B217",
            accentColor = Color(0xFFE5B217),
            fallbackSteps = listOf(
                makeStep("热身", "WARMUP", 420, 0.50, 0.76),
                makeStep("赛段前段节奏", "WORK", 540, 0.86),
                makeStep("短陡进攻", "WORK", 90, 1.16),
                makeStep("过渡", "RECOVERY", 180, 0.56),
                makeStep("长坡甜区", "WORK", 720, 0.91),
                makeStep("冷身", "COOLDOWN", 300, 0.55, 0.44),
            ),
        ),
    )

    private val THEME_BY_ID: Map<String, PlazaThemeConfig> = PLAZA_THEMES.associateBy { it.id }
    private val COLLECTION_BY_ID: Map<String, PlazaCollectionConfig> = PLAZA_COLLECTIONS.associateBy { it.id }

    private val LEGACY_LOAD_TOKEN = "T" + "S" + "S"
    private val LEGACY_LOAD_TOKEN_RE = Regex("\\b$LEGACY_LOAD_TOKEN\\b", RegexOption.IGNORE_CASE)
    private val LEGACY_LOAD_PHRASE_RE = Regex("training\\s*stress\\s*score", RegexOption.IGNORE_CASE)
    private val PHASE_B_REMARK_RE = Regex("长间歇\\s*[·・•\\-—]\\s*现有库可用", RegexOption.IGNORE_CASE)
    private val INTERNAL_REMARK_RE = Regex("现有库可用", RegexOption.IGNORE_CASE)
    private val GOLDEN_EN_RE = Regex("golden\\s*standard", RegexOption.IGNORE_CASE)
    private val PURE_AEROBIC_RE = Regex("纯\\s*Z2\\s*有氧(?:打底)?", RegexOption.IGNORE_CASE)
    private val SST_RE = Regex("\\bSST\\b", RegexOption.IGNORE_CASE)
    private val ZONE_RANGE_RE = Regex("\\bZ[1-7]\\s*[-–—~到至]\\s*Z?[1-7]\\s*", RegexOption.IGNORE_CASE)
    private val ZONE_TAG_RE = Regex("\\bZ[1-7]\\b(?:\\s*[-–—·/]\\s*)?", RegexOption.IGNORE_CASE)
    private val GROUP_PREFIX_RE = Regex("^(?:[A-Za-z]?\\d+[A-Za-z]?|坡道拓展)\\s*[·・•\\-—]\\s*")
    private val CORE_STRUCTURE_RE = Regex("\\d+\\s*[×xX]\\s*\\d+(?:\\.\\d+)?\\s*(?:min|m|s|sec|′)", RegexOption.IGNORE_CASE)
    private val BASELINE_NAME_RE = Regex("ftp\\s*测试|ramp|阶梯测试|试骑|评估|测试", RegexOption.IGNORE_CASE)
    private val TECHNIQUE_NAME_RE = Regex("踏频|技巧|单腿|cadence|torque", RegexOption.IGNORE_CASE)
    private val CLIMBING_TEXT_RE = Regex("爬坡|坡道|climb", RegexOption.IGNORE_CASE)
    private val RACE_TEXT_RE = Regex("团骑|竞赛|比赛|race|crit", RegexOption.IGNORE_CASE)
    private val PRO_TOUR_TEXT_RE = Regex("环法|职业|grand\\s*tour|tour\\s*de|pro\\b", RegexOption.IGNORE_CASE)
    private val EMPTY_PARENS_EN_RE = Regex("\\(\\s*\\)")
    private val EMPTY_PARENS_ZH_RE = Regex("（\\s*）")
    private val MULTI_SPACE_RE = Regex("\\s{2,}")
    private val EDGE_PUNCT_RE = Regex("^[·・•\\-–—\\s]+|[·・•\\-–—\\s]+$")
    private val WHITESPACE_RE = Regex("\\s+")
    private val UNIT_MIN_RE = Regex("min|′", RegexOption.IGNORE_CASE)
    private val UNIT_SEC_RE = Regex("sec", RegexOption.IGNORE_CASE)
    private val MULT_X_RE = Regex("[xX]")

    fun getThemeName(sectionId: String): String =
        THEME_BY_ID[sectionId]?.name ?: "精选课程"

    fun getSeriesName(item: PlazaDeckItem): String =
        SERIES_NAMES[item.id] ?: item.displaySeriesName

    fun getSeriesHeading(item: PlazaDeckItem): String =
        "${getSeriesName(item)} - 课程精选"

    fun getPocketTierLabel(
        item: PlazaDeckItem,
        isRealLadder: Boolean,
        workout: PlazaWorkout,
        index: Int,
    ): String {
        if (isRealLadder && !workout.goldenTier.isNullOrBlank()) {
            return "${getSeriesName(item)} ${workout.goldenTier}"
        }
        return "精选 ${(index + 1).toString().padStart(2, '0')}"
    }

    fun sanitizePlazaText(raw: String): String {
        if (raw.isBlank()) return ""
        var text = raw.trim()
        // Fast path: skip regex chains for clean short labels without any token triggers
        val hasAsciiAlpha = text.any { it in 'A'..'Z' || it in 'a'..'z' }
        val hasSpecialZh = text.contains("黄金") || text.contains("现有库") || text.contains("纯")
        if (hasSpecialZh) {
            text = PHASE_B_REMARK_RE.replace(text, "6–8 分钟长间歇")
            text = INTERNAL_REMARK_RE.replace(text, "")
            text = text.replace("黄金标准", "课程精选")
            text = PURE_AEROBIC_RE.replace(text, "纯有氧打底")
        }
        if (hasAsciiAlpha) {
            text = GOLDEN_EN_RE.replace(text, "课程精选")
            text = SST_RE.replace(text, "甜区")
            text = LEGACY_LOAD_PHRASE_RE.replace(text, "负荷")
            text = LEGACY_LOAD_TOKEN_RE.replace(text, "负荷")
            text = ZONE_RANGE_RE.replace(text, "")
            text = ZONE_TAG_RE.replace(text, "")
        }
        if (text.contains('(') || text.contains('（')) {
            text = EMPTY_PARENS_EN_RE.replace(text, "")
            text = EMPTY_PARENS_ZH_RE.replace(text, "")
        }
        text = MULTI_SPACE_RE.replace(text, " ")
        text = EDGE_PUNCT_RE.replace(text, "").trim()
        return text
    }

    fun sanitizeGroupLabel(
        rawLabel: String?,
        primarySectionId: String,
        goldenTier: String?,
    ): String {
        if (!goldenTier.isNullOrBlank() && primarySectionId == "anaerobic_sprint") {
            return "无氧能力"
        }
        if (!goldenTier.isNullOrBlank() && primarySectionId == "technique") {
            return "踏频与技巧"
        }
        if (rawLabel.isNullOrBlank()) {
            return "精选拓展"
        }
        var cleaned = rawLabel.trim()
        cleaned = GROUP_PREFIX_RE.replaceFirst(cleaned, "")
        cleaned = sanitizePlazaText(cleaned)
        return cleaned.ifEmpty { "精选拓展" }
    }

    fun zoneColorForRatio(ratio: Double): Color =
        CycleStopZones.zoneColorForFtpRatio(ratio)

    fun formatPlazaDuration(seconds: Int): String {
        val mins = max(1, (seconds / 60.0).roundToInt())
        if (mins >= 60) {
            val h = mins / 60
            val rem = mins % 60
            return if (rem > 0) "${h}h${rem}m" else "${h}h"
        }
        return "${mins}m"
    }

    fun toPlazaSteps(steps: List<CatalogWorkoutStep>): List<PlazaProfileStep> =
        steps.map { step ->
            val isFree = step.modePreset.equals("FREE_RIDE", ignoreCase = true) ||
                (step.rampStartFraction == null && step.rampEndFraction == null && step.targetPowerFraction <= 0.0)
            val phase = step.phase.ifBlank { "WORK" }.uppercase()
            val start = if (isFree) null else (step.rampStartFraction ?: step.targetPowerFraction)
            val end = if (isFree) null else (step.rampEndFraction ?: step.targetPowerFraction)
            PlazaProfileStep(
                name = sanitizePlazaText(step.name).ifEmpty { defaultPhaseLabel(phase) },
                phase = phase,
                durationSeconds = step.durationSeconds.coerceAtLeast(0),
                startRatio = start,
                endRatio = end,
                cadenceMin = step.cadenceMinRpm,
                cadenceMax = step.cadenceMaxRpm,
            )
        }

    private fun defaultPhaseLabel(phase: String): String = when (phase.uppercase()) {
        "WARMUP" -> "热身"
        "RECOVERY" -> "恢复段"
        "COOLDOWN" -> "冷身"
        else -> "训练主段"
    }

    private fun focusToSectionId(focus: String): String = when (focus.trim().uppercase()) {
        "RECOVERY" -> "recovery_prerace"
        "ENDURANCE" -> "aerobic_base"
        "TEMPO" -> "tempo"
        "SWEET_SPOT", "SWEETSPOT" -> "sweet_spot"
        "THRESHOLD" -> "threshold"
        "VO2_MAX", "VO2MAX" -> "vo2max"
        "ANAEROBIC", "SPRINT" -> "anaerobic_sprint"
        "CLIMBING" -> "climbing"
        "TECHNIQUE" -> "technique"
        "ASSESSMENT", "BASELINE" -> "baseline"
        else -> "aerobic_base"
    }

    private fun resolveFocusList(workout: CatalogWorkout): List<String> {
        if (workout.workoutFocus.isNotEmpty()) return workout.workoutFocus
        if (workout.category.isNotBlank()) return listOf(workout.category.trim().uppercase())
        return listOf("ENDURANCE")
    }

    private fun resolveRank(workout: CatalogWorkout): Int =
        if (workout.catalogRank > 0) workout.catalogRank else 9999

    private fun derivePrimarySectionId(workout: CatalogWorkout): String {
        val combined = "${workout.title} ${workout.keyStructure} ${workout.description}"
        val kind = workout.workoutKind.trim().uppercase()
        if (kind == "ASSESSMENT" || BASELINE_NAME_RE.containsMatchIn(workout.title)) {
            return "baseline"
        }
        if (kind == "TECHNIQUE" || TECHNIQUE_NAME_RE.containsMatchIn(workout.title)) {
            return "technique"
        }
        if (CLIMBING_TEXT_RE.containsMatchIn(combined)) {
            return "climbing"
        }
        return focusToSectionId(resolveFocusList(workout).firstOrNull() ?: "ENDURANCE")
    }

    private fun deriveSections(workout: CatalogWorkout, primarySectionId: String): List<PlazaSectionMembership> {
        val rank = resolveRank(workout)
        val seen = linkedSetOf(primarySectionId)
        val list = mutableListOf(
            PlazaSectionMembership(sectionId = primarySectionId, isPrimary = true, sortOrder = rank),
        )
        for (focus in resolveFocusList(workout)) {
            val sec = focusToSectionId(focus)
            if (seen.add(sec)) {
                list.add(PlazaSectionMembership(sectionId = sec, isPrimary = false, sortOrder = rank))
            }
        }
        return list
    }

    private fun deriveRecommendedTrainerMode(
        workout: CatalogWorkout,
        steps: List<PlazaProfileStep>,
        primarySectionId: String,
    ): String {
        if (steps.any { it.isFreeRide }) return "resistance"
        if (workout.steps.any { it.modePreset.equals("FREE_RIDE", ignoreCase = true) }) return "resistance"
        if (steps.any { it.phase == "WORK" && it.durationSeconds <= 45 && it.peakRatio() >= 1.25 }) {
            return "resistance"
        }
        if (primarySectionId == "recovery_prerace" || primarySectionId == "aerobic_base") {
            return "either"
        }
        return "erg"
    }

    private fun deriveDifficultyLevel(workout: CatalogWorkout): Int {
        val score = workout.intensityFactor * 2.6 + workout.estimatedLoadPoints / 75.0
        return when {
            score < 1.85 -> 1
            score < 2.55 -> 2
            score < 3.15 -> 3
            score < 3.65 -> 4
            else -> 5
        }
    }

    private fun deriveStructureProfile(steps: List<PlazaProfileStep>): String {
        if (steps.any { it.isFreeRide }) return "FREE_RIDE_MIXED"

        val workSteps = steps.filter { it.phase == "WORK" }
        if (workSteps.isEmpty()) return "STEADY"

        if (workSteps.size >= 6) {
            var ascending = 0
            for (i in 1 until workSteps.size) {
                if (workSteps[i].avgRatio() > workSteps[i - 1].avgRatio() + 0.02) ascending += 1
            }
            if (ascending >= workSteps.size * 0.7) return "RAMP_STEP"
        }

        val shortWork = workSteps.filter { it.durationSeconds <= 45 && it.peakRatio() >= 1.05 }
        if (shortWork.size >= 4) return "MICRO_INTERVALS"

        var overUnderTransitions = 0
        for (i in 1 until workSteps.size) {
            val a = workSteps[i - 1].avgRatio()
            val b = workSteps[i].avgRatio()
            if ((a >= 0.85 && a < 0.98 && b >= 1.02 && b <= 1.15) ||
                (b >= 0.85 && b < 0.98 && a >= 1.02 && a <= 1.15)
            ) {
                overUnderTransitions += 1
            }
        }
        if (overUnderTransitions >= 2) return "OVER_UNDER"

        val hasLongWork = workSteps.any { it.durationSeconds >= 180 && it.avgRatio() >= 0.7 }
        val hasSurge = workSteps.any { it.durationSeconds <= 60 && it.peakRatio() >= 1.2 }
        if (hasLongWork && hasSurge) return "SURGE_ATTACK"

        if (workSteps.size >= 2) return "INTERVALS"
        return "STEADY"
    }

    private fun deriveCollections(
        workout: CatalogWorkout,
        steps: List<PlazaProfileStep>,
        primarySectionId: String,
        structureProfile: String,
    ): List<String> {
        val cols = mutableListOf<String>()
        val text = "${workout.title} ${workout.keyStructure} ${workout.description}"
        if (workout.durationSeconds <= 35 * 60) {
            cols.add("express_under_35m")
        }
        val maxRatio = steps.fold(0.0) { mx, s -> max(mx, s.peakRatio()) }
        if (primarySectionId == "aerobic_base" && maxRatio <= 0.78) {
            cols.add("pure_z2_aerobic")
        }
        if (primarySectionId == "climbing" ||
            CLIMBING_TEXT_RE.containsMatchIn(text) ||
            steps.any { it.phase == "WORK" && it.durationSeconds >= 300 && it.cadenceMax != null && it.cadenceMax <= 75 }
        ) {
            cols.add("climbing_focus")
        }
        if (structureProfile == "OVER_UNDER" ||
            structureProfile == "SURGE_ATTACK" ||
            RACE_TEXT_RE.containsMatchIn(text)
        ) {
            cols.add("race_and_group_ride")
        }
        if (PRO_TOUR_TEXT_RE.containsMatchIn(text)) {
            cols.add("pro_and_grand_tour")
        }
        return cols
    }

    private fun extractCoreStructure(keyStructure: String, durationSeconds: Int): String {
        val match = CORE_STRUCTURE_RE.find(keyStructure)
        if (match != null) {
            var v = WHITESPACE_RE.replace(match.value, "")
            v = UNIT_MIN_RE.replace(v, "m")
            v = UNIT_SEC_RE.replace(v, "s")
            v = MULT_X_RE.replace(v, "×")
            return v
        }
        return formatPlazaDuration(durationSeconds)
    }

    private fun defaultGroupLabelForSection(sectionId: String, structureProfile: String): String = when {
        sectionId == "baseline" -> "经典测试"
        sectionId == "recovery_prerace" -> "积极恢复"
        structureProfile == "OVER_UNDER" -> "上下变速"
        structureProfile == "MICRO_INTERVALS" -> "高频微间歇"
        structureProfile == "SURGE_ATTACK" -> "稳态突击"
        structureProfile == "INTERVALS" -> "标准间歇"
        else -> "经典稳态"
    }

    fun enrichWorkoutForPlaza(workout: CatalogWorkout): PlazaWorkout {
        val proj = workout.plazaProjection
        val steps = toPlazaSteps(workout.steps)
        val primarySectionId = proj?.primarySectionId
            ?.takeIf { THEME_BY_ID.containsKey(it) }
            ?: derivePrimarySectionId(workout)

        val sections = (proj?.sections
            ?.filter { THEME_BY_ID.containsKey(it.sectionId) }
            ?.takeIf { it.isNotEmpty() }
            ?: deriveSections(workout, primarySectionId))
            .toMutableList()

        if (sections.none { it.sectionId == primarySectionId }) {
            sections.add(
                0,
                PlazaSectionMembership(
                    sectionId = primarySectionId,
                    isPrimary = true,
                    sortOrder = resolveRank(workout),
                ),
            )
        }

        val goldenTier = proj?.goldenTier?.takeIf { it.isNotBlank() }
        val structureProfile = proj?.structureProfile ?: deriveStructureProfile(steps)
        val recommendedTrainerMode = proj?.recommendedTrainerMode
            ?: deriveRecommendedTrainerMode(workout, steps, primarySectionId)
        val difficultyLevel = proj?.difficultyLevel?.coerceIn(1, 5)
            ?: deriveDifficultyLevel(workout)
        val collections = proj?.collections?.takeIf { it.isNotEmpty() }
            ?: deriveCollections(workout, steps, primarySectionId, structureProfile)

        val groupLabel = sanitizeGroupLabel(
            rawLabel = proj?.groupLabel ?: defaultGroupLabelForSection(primarySectionId, structureProfile),
            primarySectionId = primarySectionId,
            goldenTier = goldenTier,
        )
        val displayName = sanitizePlazaText(workout.title).ifEmpty { workout.title }
        val keyStructure = sanitizePlazaText(workout.keyStructure)
        val coreStructure = sanitizePlazaText(
            proj?.coreStructure ?: extractCoreStructure(workout.keyStructure, workout.durationSeconds),
        )

        return PlazaWorkout(
            id = workout.id,
            raw = workout,
            displayName = displayName,
            keyStructure = keyStructure,
            coreStructure = coreStructure,
            durationSeconds = workout.durationSeconds,
            loadPoints = workout.estimatedLoadPoints,
            intensityFactor = workout.intensityFactor,
            primarySectionId = primarySectionId,
            sections = sections,
            goldenTier = goldenTier,
            groupLabel = groupLabel,
            recommendedTrainerMode = recommendedTrainerMode,
            difficultyLevel = difficultyLevel,
            structureProfile = structureProfile,
            collections = collections,
            steps = steps,
        )
    }

    fun getWorkoutsForDeck(
        workouts: List<PlazaWorkout>,
        itemId: String,
        kind: PlazaDeckKind,
    ): List<PlazaWorkout> {
        if (kind == PlazaDeckKind.THEMES) {
            return workouts
                .filter { w -> w.sections.any { it.sectionId == itemId } }
                .sortedWith(
                    compareBy<PlazaWorkout> { w ->
                        val sec = w.sections.firstOrNull { it.sectionId == itemId }
                        if (sec?.isPrimary == true) 0 else 1
                    }.thenBy { w ->
                        val sec = w.sections.firstOrNull { it.sectionId == itemId }
                        sec?.sortOrder ?: resolveRank(w.raw)
                    }.thenBy { w ->
                        resolveRank(w.raw)
                    },
                )
        }
        return workouts.filter { w -> w.collections.contains(itemId) }
    }

    fun getLadderWorkouts(
        item: PlazaDeckItem,
        kind: PlazaDeckKind,
        deckWorkouts: List<PlazaWorkout>,
    ): PlazaLadderResult {
        if (kind == PlazaDeckKind.THEMES && item.supportsLadder) {
            val tiered = deckWorkouts
                .filter { it.primarySectionId == item.id && !it.goldenTier.isNullOrBlank() }
                .sortedBy { it.goldenTier.orEmpty() }
            if (tiered.isNotEmpty()) {
                return PlazaLadderResult(ladder = tiered.take(5), isRealLadder = true)
            }
        }
        return PlazaLadderResult(ladder = deckWorkouts.take(5), isRealLadder = false)
    }

    fun getChapterName(
        item: PlazaDeckItem,
        kind: PlazaDeckKind,
        workout: PlazaWorkout,
    ): String {
        if (kind == PlazaDeckKind.THEMES) {
            if (workout.primarySectionId != item.id && item.id == "technique") {
                return "跨类技巧拓展"
            }
            return workout.groupLabel.ifBlank { "精选拓展" }
        }
        return getThemeName(workout.primarySectionId)
    }

    fun getChapterGroups(
        item: PlazaDeckItem,
        kind: PlazaDeckKind,
        workouts: List<PlazaWorkout>,
    ): List<PlazaChapterGroup> {
        val grouped = LinkedHashMap<String, MutableList<PlazaWorkout>>()
        for (w in workouts) {
            val chapter = getChapterName(item, kind, w)
            grouped.getOrPut(chapter) { mutableListOf() }.add(w)
        }
        return grouped.entries
            .sortedWith(
                Comparator { a, b ->
                    when {
                        a.key == "跨类技巧拓展" && b.key != "跨类技巧拓展" -> 1
                        b.key == "跨类技巧拓展" && a.key != "跨类技巧拓展" -> -1
                        else -> 0
                    }
                },
            )
            .map { (name, list) -> PlazaChapterGroup(name = name, workouts = list) }
    }

    fun buildThemeItems(workouts: List<PlazaWorkout>): List<PlazaThemeItem> =
        PLAZA_THEMES.map { theme ->
            val list = getWorkoutsForDeck(workouts, theme.id, PlazaDeckKind.THEMES)
            val rep = list.firstOrNull { it.goldenTier == "V3" }
                ?: list.firstOrNull { it.goldenTier == "V2" }
                ?: list.firstOrNull()
            PlazaThemeItem(
                id = theme.id,
                name = theme.name,
                seriesName = theme.seriesName,
                num = theme.num,
                accentHex = theme.accentHex,
                accentColor = theme.accentColor,
                group = theme.group,
                hasLadder = theme.hasLadder,
                fallbackSteps = theme.fallbackSteps,
                count = list.size,
                repSteps = if (rep != null && rep.steps.isNotEmpty()) rep.steps else theme.fallbackSteps,
            )
        }

    fun buildCollectionItems(workouts: List<PlazaWorkout>): List<PlazaCollectionItem> =
        PLAZA_COLLECTIONS.map { col ->
            val list = getWorkoutsForDeck(workouts, col.id, PlazaDeckKind.COLLECTIONS)
            val rep = list.firstOrNull()
            PlazaCollectionItem(
                id = col.id,
                name = col.name,
                shortName = col.shortName,
                num = col.num,
                accentHex = col.accentHex,
                accentColor = col.accentColor,
                fallbackSteps = col.fallbackSteps,
                count = list.size,
                repSteps = if (rep != null && rep.steps.isNotEmpty()) rep.steps else col.fallbackSteps,
            )
        }

    fun aggregateWorkoutHistory(
        localRecords: List<LocalRideRecord>,
        workouts: List<CatalogWorkout> = emptyList(),
    ): AggregatedWorkoutHistory {
        if (localRecords.isEmpty()) {
            return AggregatedWorkoutHistory(emptyMap(), null)
        }
        val knownWorkoutIds = workouts.map { it.id }.toSet()
        val idByTitle = HashMap<String, String>()
        for (w in workouts) {
            val rawNorm = w.title.trim().lowercase()
            if (rawNorm.isNotEmpty()) idByTitle.putIfAbsent(rawNorm, w.id)
            val sanitizedNorm = sanitizePlazaText(w.title).lowercase()
            if (sanitizedNorm.isNotEmpty()) idByTitle.putIfAbsent(sanitizedNorm, w.id)
        }

        val completedCounts = LinkedHashMap<String, Int>()
        var lastRiddenWorkoutId: String? = null
        var latestEpochMs = Long.MIN_VALUE

        for (record in localRecords) {
            val resolvedWorkoutId = when {
                record.workoutId.isNotBlank() && (knownWorkoutIds.isEmpty() || knownWorkoutIds.contains(record.workoutId)) ->
                    record.workoutId
                knownWorkoutIds.contains(record.id) ->
                    record.id
                else -> {
                    val normTitle = record.title.trim().lowercase()
                    val sanTitle = sanitizePlazaText(record.title).lowercase()
                    idByTitle[normTitle] ?: idByTitle[sanTitle]
                }
            } ?: continue

            completedCounts[resolvedWorkoutId] = (completedCounts[resolvedWorkoutId] ?: 0) + 1

            val ts = runCatching { Instant.parse(record.startedAtIso).toEpochMilli() }.getOrNull()
            if (ts != null) {
                if (ts > latestEpochMs) {
                    latestEpochMs = ts
                    lastRiddenWorkoutId = resolvedWorkoutId
                }
            } else if (lastRiddenWorkoutId == null) {
                lastRiddenWorkoutId = resolvedWorkoutId
            }
        }

        return AggregatedWorkoutHistory(
            completedCounts = completedCounts,
            lastRiddenWorkoutId = lastRiddenWorkoutId,
        )
    }

    fun buildCatalogSnapshot(workouts: List<CatalogWorkout>): PlazaCatalogSnapshot {
        if (workouts.isEmpty()) return PlazaCatalogSnapshot.EMPTY
        val plazaWorkouts = ArrayList<PlazaWorkout>(workouts.size)
        val modeById = HashMap<String, String>(workouts.size)
        val categorySet = LinkedHashSet<String>()
        categorySet.add("全部")
        for (wk in workouts) {
            val enriched = enrichWorkoutForPlaza(wk)
            plazaWorkouts.add(enriched)
            modeById[wk.id] = enriched.recommendedTrainerMode
            if (wk.category.isNotBlank()) categorySet.add(wk.category)
        }

        val deckWorkoutsByThemeId = LinkedHashMap<String, List<PlazaWorkout>>(PLAZA_THEMES.size)
        val themeItems = ArrayList<PlazaThemeItem>(PLAZA_THEMES.size)
        val ladderByThemeId = LinkedHashMap<String, PlazaLadderResult>(PLAZA_THEMES.size)
        for (theme in PLAZA_THEMES) {
            val list = getWorkoutsForDeck(plazaWorkouts, theme.id, PlazaDeckKind.THEMES)
            deckWorkoutsByThemeId[theme.id] = list
            val rep = list.firstOrNull { it.goldenTier == "V3" }
                ?: list.firstOrNull { it.goldenTier == "V2" }
                ?: list.firstOrNull()
            val item = PlazaThemeItem(
                id = theme.id,
                name = theme.name,
                seriesName = theme.seriesName,
                num = theme.num,
                accentHex = theme.accentHex,
                accentColor = theme.accentColor,
                group = theme.group,
                hasLadder = theme.hasLadder,
                fallbackSteps = theme.fallbackSteps,
                count = list.size,
                repSteps = if (rep != null && rep.steps.isNotEmpty()) rep.steps else theme.fallbackSteps,
            )
            themeItems.add(item)
            ladderByThemeId[theme.id] = getLadderWorkouts(item, PlazaDeckKind.THEMES, list)
        }

        val collectionItems = buildCollectionItems(plazaWorkouts)
        val themeById = themeItems.associateBy { it.id }
        val collectionById = collectionItems.associateBy { it.id }

        return PlazaCatalogSnapshot(
            sourceWorkouts = workouts,
            plazaWorkouts = plazaWorkouts,
            modeById = modeById,
            themeItems = themeItems,
            collectionItems = collectionItems,
            themeById = themeById,
            collectionById = collectionById,
            coreItems = CORE_THEME_IDS.mapNotNull { themeById[it] },
            leftBounceItems = LEFT_BOUNCE_THEME_IDS.mapNotNull { themeById[it] },
            rightBounceItems = RIGHT_BOUNCE_COLLECTION_IDS.mapNotNull { collectionById[it] },
            deckWorkoutsByThemeId = deckWorkoutsByThemeId,
            ladderByThemeId = ladderByThemeId,
            categories = categorySet.toList(),
        )
    }

    fun isCollectionId(id: String): Boolean = COLLECTION_BY_ID.containsKey(id)
}
