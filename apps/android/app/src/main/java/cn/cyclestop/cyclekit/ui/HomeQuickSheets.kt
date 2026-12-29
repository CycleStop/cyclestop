package cn.cyclestop.cyclekit.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.lazy.items
import cn.cyclestop.cyclekit.ui.components.CycleStopBottomSheet
import cn.cyclestop.cyclekit.ui.components.SheetViewportMath
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.IconButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import cn.cyclestop.cyclekit.catalog.CatalogWorkout
import cn.cyclestop.cyclekit.catalog.CatalogWorkoutStep
import cn.cyclestop.cyclekit.catalog.LocalRideRecord
import cn.cyclestop.cyclekit.catalog.PlannedScheduleItem
import cn.cyclestop.cyclekit.catalog.SceneCatalogMetadata
import cn.cyclestop.cyclekit.catalog.SceneGroup
import cn.cyclestop.cyclekit.catalog.TodayStatusSnapshot
import cn.cyclestop.cyclekit.ui.components.DesignV2AssetImage
import cn.cyclestop.cyclekit.ui.components.LaunchPreparationMath
import cn.cyclestop.cyclekit.ui.components.MiniElevationProfileCanvas
import cn.cyclestop.cyclekit.ui.components.SceneVisualRegistry
import cn.cyclestop.cyclekit.ui.components.WorkbenchIcon
import cn.cyclestop.cyclekit.ui.components.WorkbenchIcons
import cn.cyclestop.cyclekit.ui.theme.CycleStopRadii
import cn.cyclestop.cyclekit.ui.theme.CycleStopTheme
import cn.cyclestop.cyclekit.ui.theme.CycleStopTypography
import cn.cyclestop.cyclekit.ui.theme.CycleStopZones
import cn.cyclestop.cyclekit.ui.theme.tabularStyle
import org.json.JSONArray
import org.json.JSONObject
import java.time.DayOfWeek
import java.time.LocalDate
import java.util.Locale
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sqrt

/**
 * 5 authoritative Today Frontdoor scenarios (Blueprint §3.1 & Spec 03-today-frontdoor-ia-and-hero-spec).
 */
enum class TodayScenarioState {
    /** Scheduled workout(s) for today (1 or multi-session horizontal pager). */
    SCHEDULED_PLANS,
    /** Explicit rest day scheduled for today. */
    REST_DAY,
    /** No scheduled plan today; presents editorial decision cards & recommended rides. */
    UNSCHEDULED_FREE,
    /** Just finished a ride with pending local upload OR all of today's planned workouts completed. */
    POST_RIDE_COMPLETED,
    /** Offline or unauthenticated guest mode (all local courses/segments remain 100% rideable). */
    OFFLINE_OR_GUEST,
}

@Immutable
data class TodaySessionCardItem(
    val id: String,
    val title: String,
    val durationSeconds: Int,
    val estimatedLoad: Int,
    val workoutId: String?,
    val completed: Boolean,
    val isRestDay: Boolean,
    val sourceLabel: String,
    val intensityFactor: Double? = null,
    val primaryZone: Int? = null,
    val steps: List<CatalogWorkoutStep> = emptyList(),
)

@Immutable
data class SevenDayAnchorItem(
    val dayIso: String,
    val month: Int,
    val dayOfMonth: Int,
    val weekdayLabelZh: String,
    val isToday: Boolean,
    val totalLoad: Int,
    val plannedCount: Int,
    val isRestDay: Boolean,
    val allCompleted: Boolean,
    val primaryTitle: String? = null,
    val primaryDurationMinutes: Int = 0,
)

/**
 * Pure JVM model builder for the Today 4-layer HomeScreen, 7-day schedule strip,
 * and structured cloud workout resolution.
 */
object TodayHomeModel {

    fun buildTodaySessions(
        todaySnapshot: TodayStatusSnapshot?,
        fallbackLocalSchedule: List<PlannedScheduleItem>,
        today: LocalDate = LocalDate.now(),
    ): List<TodaySessionCardItem> {
        val todayIso = today.toString()
        val cloudToday = todaySnapshot?.schedule14d
            ?.filter { it.dayIso == todayIso }
            .orEmpty()
        if (cloudToday.isNotEmpty()) {
            return cloudToday.map { item ->
                val resolvedSource = item.planLabel
                    ?: if (todaySnapshot?.fromOfflineCache == true) "离线缓存排期" else "今日已排期"
                TodaySessionCardItem(
                    id = item.id,
                    title = item.title,
                    durationSeconds = item.durationSeconds,
                    estimatedLoad = item.estimatedLoad,
                    workoutId = item.workoutId,
                    completed = item.completed,
                    isRestDay = item.isRestDay,
                    sourceLabel = resolvedSource,
                    intensityFactor = item.intensityFactor,
                    primaryZone = item.primaryZone,
                    steps = item.steps,
                )
            }
        }
        val localToday = fallbackLocalSchedule.filter { it.dateIso == todayIso }
        return localToday.mapIndexed { idx, item ->
            TodaySessionCardItem(
                id = "${item.dateIso}:${item.workoutId}:$idx",
                title = item.title,
                durationSeconds = item.durationSeconds,
                estimatedLoad = item.estimatedLoadPoints,
                workoutId = item.workoutId,
                completed = item.completed,
                isRestDay = item.title.contains("休息"),
                sourceLabel = "本地缓存课表",
            )
        }
    }

    fun resolveScenario(
        todaySessions: List<TodaySessionCardItem>,
        hasPendingUploadRide: Boolean,
        isOnline: Boolean,
        isAuthenticated: Boolean,
    ): TodayScenarioState {
        if (hasPendingUploadRide) {
            return TodayScenarioState.POST_RIDE_COMPLETED
        }
        if (todaySessions.isNotEmpty()) {
            if (todaySessions.all { it.isRestDay }) {
                return TodayScenarioState.REST_DAY
            }
            if (todaySessions.filterNot { it.isRestDay }.all { it.completed }) {
                return TodayScenarioState.POST_RIDE_COMPLETED
            }
            return TodayScenarioState.SCHEDULED_PLANS
        }
        if (!isOnline || !isAuthenticated) {
            return TodayScenarioState.OFFLINE_OR_GUEST
        }
        return TodayScenarioState.UNSCHEDULED_FREE
    }

    fun buildSevenDayStrip(
        todaySnapshot: TodayStatusSnapshot?,
        fallbackLocalSchedule: List<PlannedScheduleItem>,
        today: LocalDate = LocalDate.now(),
    ): List<SevenDayAnchorItem> {
        val cloudByDay = todaySnapshot?.schedule14d?.groupBy { it.dayIso }.orEmpty()
        val localByDay = fallbackLocalSchedule.groupBy { it.dateIso }

        return (0L..6L).map { offset ->
            val date = today.plusDays(offset)
            val iso = date.toString()
            val cloudItems = cloudByDay[iso].orEmpty()
            if (cloudItems.isNotEmpty()) {
                val activeWorkouts = cloudItems.filterNot { it.isRestDay }
                val lead = activeWorkouts.firstOrNull() ?: cloudItems.firstOrNull()
                val leadTitle = when {
                    activeWorkouts.size > 1 && lead != null -> "${lead.title} 等${activeWorkouts.size}节"
                    lead != null -> lead.title
                    else -> null
                }
                val leadDurMin = activeWorkouts.sumOf { it.durationSeconds.coerceAtLeast(0) } / 60
                SevenDayAnchorItem(
                    dayIso = iso,
                    month = date.monthValue,
                    dayOfMonth = date.dayOfMonth,
                    weekdayLabelZh = if (offset == 0L) "今天" else weekdayShortZh(date.dayOfWeek),
                    isToday = offset == 0L,
                    totalLoad = activeWorkouts.sumOf { it.estimatedLoad.coerceAtLeast(0) },
                    plannedCount = activeWorkouts.size,
                    isRestDay = activeWorkouts.isEmpty() && cloudItems.any { it.isRestDay },
                    allCompleted = activeWorkouts.isNotEmpty() && activeWorkouts.all { it.completed },
                    primaryTitle = leadTitle,
                    primaryDurationMinutes = leadDurMin,
                )
            } else {
                val localItems = localByDay[iso].orEmpty()
                val activeLocal = localItems.filterNot { it.title.contains("休息") }
                val lead = activeLocal.firstOrNull() ?: localItems.firstOrNull()
                SevenDayAnchorItem(
                    dayIso = iso,
                    month = date.monthValue,
                    dayOfMonth = date.dayOfMonth,
                    weekdayLabelZh = if (offset == 0L) "今天" else weekdayShortZh(date.dayOfWeek),
                    isToday = offset == 0L,
                    totalLoad = activeLocal.sumOf { it.estimatedLoadPoints.coerceAtLeast(0) },
                    plannedCount = activeLocal.size,
                    isRestDay = activeLocal.isEmpty() && localItems.isNotEmpty(),
                    allCompleted = activeLocal.isNotEmpty() && activeLocal.all { it.completed },
                    primaryTitle = lead?.title,
                    primaryDurationMinutes = activeLocal.sumOf { it.durationSeconds.coerceAtLeast(0) } / 60,
                )
            }
        }
    }

    /**
     * Resolves a runnable & renderable [CatalogWorkout] for any Today planned session:
     * 1. Uses real cloud inline `body.steps` when present (preserving `sourceWorkoutId` if matched).
     * 2. Falls back to catalog lookup by `workoutId` or exact title match.
     * 3. Synthesizes a clean multi-block profile from duration & load so the waveform never disappears.
     */
    fun resolveDisplayWorkout(
        session: TodaySessionCardItem,
        catalogWorkouts: List<CatalogWorkout>,
        ftpWatts: Int = 250,
    ): CatalogWorkout {
        val byId = session.workoutId?.let { wid ->
            catalogWorkouts.firstOrNull { it.id == wid }
        }
        val byTitle = if (byId == null) {
            catalogWorkouts.firstOrNull { it.title.equals(session.title, ignoreCase = true) }
        } else {
            null
        }
        val catalogHit = byId ?: byTitle

        // If cloud sent explicit inline steps, build a faithful workout (edited or custom)
        if (session.steps.isNotEmpty()) {
            val totalSec = session.durationSeconds.takeIf { it > 0 }
                ?: session.steps.sumOf { it.durationSeconds.coerceAtLeast(1) }
            val computedIf = session.intensityFactor ?: computeIntensityFactor(session.steps)
            val estLoad = session.estimatedLoad.takeIf { it > 0 }
                ?: ((totalSec / 3600.0) * computedIf * computedIf * 100.0).roundToInt().coerceAtLeast(1)
            val primaryZone = session.primaryZone ?: zoneIdForRatio(computedIf)
            val effectiveId = if (catalogHit != null && catalogHit.steps.size == session.steps.size) {
                catalogHit.id
            } else {
                "planned:${session.id}"
            }
            val rawJson = if (effectiveId.startsWith("planned:")) {
                buildInlineEngineWorkoutJson(
                    id = effectiveId,
                    title = session.title,
                    steps = session.steps,
                    durationSeconds = totalSec,
                    estimatedLoad = estLoad,
                    intensityFactor = computedIf,
                    ftpWatts = ftpWatts,
                )
            } else {
                catalogHit!!.rawJson
            }
            return CatalogWorkout(
                id = effectiveId,
                title = session.title,
                category = catalogHit?.category ?: zoneLabelZh(primaryZone),
                description = catalogHit?.description ?: session.sourceLabel,
                durationSeconds = totalSec,
                estimatedLoadPoints = estLoad,
                primaryZone = primaryZone,
                intensityFactor = computedIf,
                steps = session.steps,
                rawJson = rawJson,
                keyStructure = catalogHit?.keyStructure ?: session.sourceLabel,
                plazaProjection = catalogHit?.plazaProjection,
            )
        }

        // Exact catalog match (official workout without inline steps)
        if (catalogHit != null && catalogHit.steps.isNotEmpty()) {
            return catalogHit.copy(
                title = session.title.ifBlank { catalogHit.title },
                durationSeconds = session.durationSeconds.takeIf { it > 0 } ?: catalogHit.durationSeconds,
                estimatedLoadPoints = session.estimatedLoad.takeIf { it > 0 } ?: catalogHit.estimatedLoadPoints,
            )
        }

        // Clean structured fallback preview for external/manual sessions without steps
        val totalSec = session.durationSeconds.takeIf { it >= 300 } ?: 3600
        val estIf = session.intensityFactor
            ?: if (session.estimatedLoad > 0 && totalSec > 0) {
                sqrt((session.estimatedLoad / 100.0) / (totalSec / 3600.0)).coerceIn(0.52, 1.15)
            } else {
                0.78
            }
        val syntheticSteps = buildSyntheticPreviewSteps(totalSec, estIf)
        val estLoad = session.estimatedLoad.takeIf { it > 0 }
            ?: ((totalSec / 3600.0) * estIf * estIf * 100.0).roundToInt().coerceAtLeast(1)
        val primaryZone = session.primaryZone ?: zoneIdForRatio(estIf)
        val effectiveId = "planned:${session.id}"
        return CatalogWorkout(
            id = effectiveId,
            title = session.title,
            category = zoneLabelZh(primaryZone),
            description = session.sourceLabel,
            durationSeconds = totalSec,
            estimatedLoadPoints = estLoad,
            primaryZone = primaryZone,
            intensityFactor = (estIf * 100.0).roundToInt() / 100.0,
            steps = syntheticSteps,
            rawJson = buildInlineEngineWorkoutJson(
                id = effectiveId,
                title = session.title,
                steps = syntheticSteps,
                durationSeconds = totalSec,
                estimatedLoad = estLoad,
                intensityFactor = estIf,
                ftpWatts = ftpWatts,
            ),
            keyStructure = session.sourceLabel,
        )
    }

    private fun buildSyntheticPreviewSteps(totalSeconds: Int, intensityFactor: Double): List<CatalogWorkoutStep> {
        val warm = (totalSeconds * 0.14).roundToInt().coerceAtLeast(180)
        val cool = (totalSeconds * 0.12).roundToInt().coerceAtLeast(180)
        val rec = (totalSeconds * 0.10).roundToInt().coerceAtLeast(120)
        val workEach = ((totalSeconds - warm - cool - rec) / 2).coerceAtLeast(240)
        val workRatio = (intensityFactor * 1.04).coerceIn(0.58, 1.18)
        return listOf(
            CatalogWorkoutStep(
                id = "syn-warmup",
                name = "渐进热身",
                durationSeconds = warm,
                targetPowerFraction = 0.58,
                rampStartFraction = 0.48,
                rampEndFraction = 0.68,
                modePreset = "erg",
                phase = "WARMUP",
                cadenceMinRpm = 84,
                cadenceMaxRpm = 90,
            ),
            CatalogWorkoutStep(
                id = "syn-work-1",
                name = "主训练段 1",
                durationSeconds = workEach,
                targetPowerFraction = workRatio,
                modePreset = "erg",
                phase = "WORK",
                cadenceMinRpm = 88,
                cadenceMaxRpm = 94,
            ),
            CatalogWorkoutStep(
                id = "syn-rec-1",
                name = "组间恢复",
                durationSeconds = rec,
                targetPowerFraction = 0.56,
                modePreset = "erg",
                phase = "RECOVERY",
                cadenceMinRpm = 82,
                cadenceMaxRpm = 88,
            ),
            CatalogWorkoutStep(
                id = "syn-work-2",
                name = "主训练段 2",
                durationSeconds = workEach,
                targetPowerFraction = (workRatio + 0.02).coerceAtMost(1.20),
                modePreset = "erg",
                phase = "WORK",
                cadenceMinRpm = 88,
                cadenceMaxRpm = 94,
            ),
            CatalogWorkoutStep(
                id = "syn-cooldown",
                name = "冷身放松",
                durationSeconds = cool,
                targetPowerFraction = 0.50,
                rampStartFraction = 0.58,
                rampEndFraction = 0.44,
                modePreset = "erg",
                phase = "COOLDOWN",
                cadenceMinRpm = 80,
                cadenceMaxRpm = 86,
            ),
        )
    }

    private fun computeIntensityFactor(steps: List<CatalogWorkoutStep>): Double {
        var total = 0
        var pow4 = 0.0
        for (st in steps) {
            val dur = st.durationSeconds.coerceAtLeast(1)
            val ratio = when {
                st.rampStartFraction != null && st.rampEndFraction != null ->
                    (st.rampStartFraction + st.rampEndFraction) / 2.0
                st.targetPowerFraction > 0.0 -> st.targetPowerFraction
                else -> 0.55
            }
            total += dur
            pow4 += dur * ratio.pow(4.0)
        }
        if (total <= 0) return 0.72
        return ((pow4 / total).pow(0.25) * 100.0).roundToInt() / 100.0
    }

    fun zoneIdForRatio(ratio: Double): Int = when {
        ratio < 0.56 -> 1
        ratio < 0.76 -> 2
        ratio < 0.90 -> 3
        ratio < 1.05 -> 4
        ratio < 1.20 -> 5
        ratio < 1.50 -> 6
        else -> 7
    }

    fun zoneLabelZh(zoneId: Int): String = when (zoneId) {
        1 -> "主动恢复"
        2 -> "有氧耐力"
        3 -> "节奏强化"
        4 -> "阈值核心"
        5 -> "最大摄氧"
        6 -> "无氧冲刺"
        7 -> "神经爆发"
        else -> "结构训练"
    }

    fun defaultCadenceForZone(zoneId: Int): Int = when (zoneId) {
        1 -> 84
        2 -> 88
        3 -> 90
        4 -> 93
        5 -> 96
        6 -> 100
        7 -> 108
        else -> 88
    }

    private fun buildInlineEngineWorkoutJson(
        id: String,
        title: String,
        steps: List<CatalogWorkoutStep>,
        durationSeconds: Int,
        estimatedLoad: Int,
        intensityFactor: Double,
        ftpWatts: Int,
    ): String {
        val stepsArr = JSONArray()
        for (st in steps) {
            val powerTarget = when {
                st.modePreset == "free_ride" && st.targetPowerFraction <= 0.0 -> JSONObject.NULL
                st.rampStartFraction != null && st.rampEndFraction != null -> JSONObject().apply {
                    put("basis", "FTP_RATIO")
                    put("shape", "RAMP")
                    put("start", st.rampStartFraction)
                    put("end", st.rampEndFraction)
                }
                else -> JSONObject().apply {
                    put("basis", "FTP_RATIO")
                    put("shape", "STEADY")
                    put("value", st.targetPowerFraction.coerceIn(0.25, 2.2))
                }
            }
            val cadTarget = if (st.cadenceMinRpm != null && st.cadenceMaxRpm != null) {
                JSONObject().apply {
                    put("minRpm", st.cadenceMinRpm)
                    put("maxRpm", st.cadenceMaxRpm)
                }
            } else {
                JSONObject.NULL
            }
            stepsArr.put(
                JSONObject().apply {
                    put("id", st.id)
                    put("name", st.name)
                    put("phase", st.phase)
                    put("durationSeconds", st.durationSeconds.coerceAtLeast(1))
                    put("powerTarget", powerTarget)
                    put("cadenceTarget", cadTarget)
                    put("controlModePreset", if (st.modePreset == "free_ride") "FREE_RIDE" else "ERG")
                    put("cues", JSONArray())
                },
            )
        }
        return JSONObject().apply {
            put("schemaVersion", 1)
            put("id", id)
            put("revision", 1)
            put("name", title)
            put("keyStructure", "${steps.size} 段结构化课表")
            put("description", "云端计划课表")
            put(
                "classification",
                JSONObject().apply {
                    put("workoutFocus", JSONArray().put("THRESHOLD"))
                    put("kind", "TRAINING")
                    put("catalogRank", 999)
                },
            )
            put(
                "provenance",
                JSONObject().apply {
                    put("source", "CLOUD_OFFICIAL")
                    put("sourceId", id)
                    put("author", "CycleStop")
                },
            )
            put(
                "executionDefaults",
                JSONObject().apply {
                    put("baselineFtpWatts", ftpWatts.coerceIn(80, 500))
                    put("intensityPercent", 100)
                    put("controlMode", "ERG")
                },
            )
            put(
                "metrics",
                JSONObject().apply {
                    put("durationSeconds", durationSeconds)
                    put("stepCount", steps.size)
                    put("trainingLoad", estimatedLoad)
                    put("intensityFactor", intensityFactor)
                },
            )
            put("steps", stepsArr)
        }.toString()
    }

    private fun weekdayShortZh(dow: DayOfWeek): String = when (dow) {
        DayOfWeek.MONDAY -> "周一"
        DayOfWeek.TUESDAY -> "周二"
        DayOfWeek.WEDNESDAY -> "周三"
        DayOfWeek.THURSDAY -> "周四"
        DayOfWeek.FRIDAY -> "周五"
        DayOfWeek.SATURDAY -> "周六"
        DayOfWeek.SUNDAY -> "周日"
    }
}

enum class HomeQuickSheetKind {
    SEGMENT_EXPLORE,
    RIDE_AGAIN,
    COMPANION_SCENES,
}

/**
 * Vaul-style Bottom Sheet for 「赛段探索」 (1:1 aligned with `riding-hub-demo` `explore-segments`):
 * Full-bleed scenic cover cards with gradient scrim, CAT grade pill, region/distance/climb/load metrics,
 * slim 5-color mini elevation profile, and restrained `全部赛段 ↗` header link.
 */
@Composable
fun SegmentExploreBottomSheet(
    sceneGroups: List<SceneGroup>,
    earnedSceneIds: Set<String>,
    onSelectSegment: (SceneGroup) -> Unit,
    onNavigateAllSegments: () -> Unit,
    onDismiss: () -> Unit,
) {
    val cs = CycleStopTheme.colors
    val gridState = rememberLazyGridState()

    CycleStopBottomSheet(
        onDismiss = onDismiss,
        maxWidth = 880.dp,
        widthFraction = 0.92f,
        maxHeightFraction = 0.86f,
    ) { dismissSheet ->
        val gridViewportHeight = remember(safeViewportHeight, contentMaxHeight) {
            SheetViewportMath.resolveSegmentExploreGridHeightDp(
                safeContentHeightDp = safeViewportHeight.value,
                contentMaxHeightDp = contentMaxHeight.value,
                cardHeightDp = 116f,
                verticalGapDp = 12f,
                topPaddingDp = 14f,
                thirdRowPeekFraction = 0.38f,
                chromeReserveDp = 76f,
            ).dp
        }
        // Header with restrained 全部赛段 ↗
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 20.dp, vertical = 4.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text("赛段探索", style = CycleStopTypography.cardTitle, color = cs.ink)
                Text(
                    text = "${sceneGroups.size} 条经典风景路线 · 上滑浏览全部",
                    color = cs.ink3,
                    fontSize = 11.5.sp,
                    fontWeight = FontWeight.Medium,
                )
            }
            Row(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = "全部赛段 ↗",
                    color = cs.ink2,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier
                        .clip(RoundedCornerShape(CycleStopRadii.xs))
                        .clickable {
                            onDismiss()
                            onNavigateAllSegments()
                        }
                        .padding(horizontal = 8.dp, vertical = 6.dp),
                )
                IconButton(onClick = dismissSheet, modifier = Modifier.size(40.dp)) {
                    WorkbenchIcon(WorkbenchIcons.X, contentDescription = "关闭", tint = cs.ink2, size = 18.dp)
                }
            }
        }
        HorizontalDivider(color = cs.divider)

        Box(
            modifier = Modifier
                .fillMaxWidth()
                .weight(1f, fill = false)
                .heightIn(max = gridViewportHeight),
        ) {
            LazyVerticalGrid(
                state = gridState,
                columns = GridCells.Fixed(3),
                contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 14.dp, bottom = 24.dp),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
                modifier = Modifier.fillMaxWidth(),
            ) {
                items(sceneGroups, key = { it.sceneId }) { group ->
                    val seg = group.defaultSegment
                    val km = String.format(Locale.US, "%.1f km", seg.distanceMeters / 1000.0)
                    val ascent = "+${seg.elevationGainMeters.roundToInt()} m"
                    val avg = String.format(Locale.US, "%.1f%%", seg.avgGradePct)
                    val estLoad = estimateSegmentLoad(seg.distanceMeters, seg.elevationGainMeters)
                    val earned = SceneCatalogMetadata.isSceneMedalEarned(group.sceneId, earnedSceneIds)

                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(116.dp)
                            .clip(RoundedCornerShape(13.dp))
                            .background(cs.anchor)
                            .clickable { onSelectSegment(group) },
                    ) {
                        DesignV2AssetImage(
                            assetPath = SceneVisualRegistry.resolvePackAwareSceneArtPath(group),
                            isLocalFile = group.previewIsLocalFile,
                            contentDescription = group.fullName,
                            contentScale = ContentScale.Crop,
                            maxDimensionPx = 420,
                            modifier = Modifier.fillMaxSize(),
                        )
                        Box(
                            modifier = Modifier
                                .fillMaxSize()
                                .background(
                                    Brush.verticalGradient(
                                        0f to Color(0x240F1218),
                                        0.45f to Color(0x520F1218),
                                        1f to Color(0xDB0F1218),
                                    ),
                                ),
                        )
                        // Top row: CAT badge + Earned indicator
                        Row(
                            modifier = Modifier
                                .align(Alignment.TopStart)
                                .fillMaxWidth()
                                .padding(8.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Surface(
                                color = Color(0xB814181F),
                                shape = RoundedCornerShape(CycleStopRadii.pill),
                            ) {
                                Text(
                                    text = group.climbCategoryLabel,
                                    color = Color.White,
                                    fontSize = 9.5.sp,
                                    fontWeight = FontWeight.Bold,
                                    modifier = Modifier.padding(horizontal = 7.dp, vertical = 2.dp),
                                )
                            }
                            if (earned) {
                                Surface(
                                    color = cs.ok.copy(alpha = 0.90f),
                                    shape = RoundedCornerShape(CycleStopRadii.pill),
                                ) {
                                    Text(
                                        text = "✦ 已完赛",
                                        color = Color.White,
                                        fontSize = 9.sp,
                                        fontWeight = FontWeight.Bold,
                                        modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
                                    )
                                }
                            }
                        }

                        // Bottom scrim content matching .explore-seg-scrim
                        Column(
                            modifier = Modifier
                                .align(Alignment.BottomStart)
                                .fillMaxWidth()
                                .padding(horizontal = 10.dp, vertical = 8.dp),
                            verticalArrangement = Arrangement.spacedBy(3.dp),
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    text = group.fullName,
                                    color = Color.White,
                                    fontSize = 13.5.sp,
                                    fontWeight = FontWeight.Bold,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f),
                                )
                                Spacer(modifier = Modifier.width(4.dp))
                                Surface(
                                    color = Color.White.copy(alpha = 0.22f),
                                    shape = RoundedCornerShape(CycleStopRadii.pill),
                                ) {
                                    Text(
                                        text = "启程 →",
                                        color = Color.White,
                                        fontSize = 9.5.sp,
                                        fontWeight = FontWeight.Bold,
                                        modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
                                    )
                                }
                            }
                            Text(
                                text = "$km · $ascent · 均坡 $avg · 负荷 $estLoad",
                                style = tabularStyle(
                                    TextStyle(color = Color.White.copy(alpha = 0.88f), fontSize = 10.sp),
                                ),
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            MiniElevationProfileCanvas(
                                route = seg,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .height(14.dp),
                            )
                        }
                    }
                }
            }

            // Soft bottom scroll fade cue when more rows exist below the peeking 3rd row
            if (gridState.canScrollForward) {
                Box(
                    modifier = Modifier
                        .align(Alignment.BottomCenter)
                        .fillMaxWidth()
                        .height(24.dp)
                        .background(
                            Brush.verticalGradient(
                                0f to Color.Transparent,
                                1f to cs.card.copy(alpha = 0.90f),
                            ),
                        ),
                )
            }
        }
    }
}

/**
 * Vaul-style Bottom Sheet for 「再次重温」 (1:1 aligned with `riding-hub-demo` `revisit`):
 * Dual-column recent Workouts (left, with mini multi-zone power bar strip) & recent Segments (right,
 * with 64×46dp real scenic cover thumbnails), each with restrained `全部课程 ↗` / `全部赛段 ↗` links.
 */
@Composable
fun RideAgainBottomSheet(
    localRecords: List<LocalRideRecord>,
    workouts: List<CatalogWorkout>,
    sceneGroups: List<SceneGroup>,
    effectiveFtpWatts: Int = 250,
    onSelectWorkout: (CatalogWorkout) -> Unit,
    onSelectSegment: (SceneGroup) -> Unit,
    onNavigateAllWorkouts: () -> Unit,
    onNavigateAllSegments: () -> Unit,
    onDismiss: () -> Unit,
) {
    val cs = CycleStopTheme.colors
    var downDrag by remember { mutableFloatStateOf(0f) }

    val hasRealHistory = localRecords.isNotEmpty()
    val recentWorkouts = remember(localRecords, workouts) {
        val matchedIds = linkedSetOf<String>()
        val result = mutableListOf<Pair<CatalogWorkout, LocalRideRecord?>>()
        for (rec in localRecords) {
            val hit = workouts.firstOrNull { wk ->
                (rec.workoutId.isNotBlank() && wk.id == rec.workoutId) ||
                    wk.title.equals(rec.title, ignoreCase = true)
            }
            if (hit != null && matchedIds.add(hit.id)) {
                result.add(hit to rec)
            }
        }
        if (result.size < 4) {
            for (wk in workouts) {
                if (result.size >= 4) break
                if (matchedIds.add(wk.id)) result.add(wk to null)
            }
        }
        result.take(6)
    }

    val recentSegments = remember(localRecords, sceneGroups) {
        val matchedIds = linkedSetOf<String>()
        val result = mutableListOf<Pair<SceneGroup, LocalRideRecord?>>()
        for (rec in localRecords) {
            val hit = sceneGroups.firstOrNull { g ->
                rec.id.contains(g.sceneId, ignoreCase = true) ||
                    rec.title.contains(g.fullName, ignoreCase = true) ||
                    g.segments.any {
                        rec.title.contains(it.title, ignoreCase = true) ||
                            rec.id.contains(it.segmentId, ignoreCase = true)
                    }
            }
            if (hit != null && matchedIds.add(hit.sceneId)) {
                result.add(hit to rec)
            }
        }
        if (result.size < 4) {
            for (g in sceneGroups) {
                if (result.size >= 4) break
                if (matchedIds.add(g.sceneId)) result.add(g to null)
            }
        }
        result.take(6)
    }

    CycleStopBottomSheet(
        onDismiss = onDismiss,
        maxWidth = 860.dp,
        widthFraction = 0.90f,
        maxHeightFraction = 0.86f,
    ) { dismissSheet ->
                    // Header
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 20.dp, vertical = 4.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Row(
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text("再次重温", style = CycleStopTypography.cardTitle, color = cs.ink)
                            Text(
                                text = if (hasRealHistory) "基于本机最近骑行与精选推荐" else "暂无历史骑行 · 为你推荐精选课与经典赛段",
                                color = cs.ink3,
                                fontSize = 11.5.sp,
                                fontWeight = FontWeight.Medium,
                            )
                        }
                        IconButton(onClick = dismissSheet, modifier = Modifier.size(40.dp)) {
                            WorkbenchIcon(WorkbenchIcons.X, contentDescription = "关闭", tint = cs.ink2, size = 18.dp)
                        }
                    }
                    HorizontalDivider(color = cs.divider)

                    // Dual columns: Left 课程 | Right 赛段
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .weight(1f, fill = false)
                            .padding(16.dp),
                        horizontalArrangement = Arrangement.spacedBy(16.dp),
                    ) {
                        // Left Column: 课程 (with mini multi-zone bar strip)
                        Column(
                            modifier = Modifier.weight(1f),
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(bottom = 4.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text("课程", color = cs.ink2, fontSize = 12.5.sp, fontWeight = FontWeight.Bold)
                                Text(
                                    text = "全部课程 ↗",
                                    color = cs.ink2,
                                    fontSize = 11.5.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(CycleStopRadii.xs))
                                        .clickable {
                                            onDismiss()
                                            onNavigateAllWorkouts()
                                        }
                                        .padding(horizontal = 6.dp, vertical = 2.dp),
                                )
                            }
                            HorizontalDivider(color = cs.divider)
                            LazyColumn(
                                verticalArrangement = Arrangement.spacedBy(9.dp),
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                items(recentWorkouts, key = { it.first.id }) { (wk, rec) ->
                                    val mins = (wk.durationSeconds / 60).coerceAtLeast(1)
                                    val avgW = rec?.avgPowerW?.takeIf { it > 0 }
                                        ?: LaunchPreparationMath.computeTargetAvgWatts(wk, effectiveFtpWatts, 100)
                                    val metaPrefix = rec?.startedAtIso?.take(10) ?: wk.category
                                    Surface(
                                        color = cs.subtle,
                                        shape = RoundedCornerShape(13.dp),
                                        border = BorderStroke(1.dp, cs.border),
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .clip(RoundedCornerShape(13.dp))
                                            .clickable { onSelectWorkout(wk) },
                                    ) {
                                        Row(
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .padding(horizontal = 12.dp, vertical = 10.dp),
                                            horizontalArrangement = Arrangement.SpaceBetween,
                                            verticalAlignment = Alignment.CenterVertically,
                                        ) {
                                            Column(
                                                modifier = Modifier.weight(1f),
                                                verticalArrangement = Arrangement.spacedBy(5.dp),
                                            ) {
                                                Text(
                                                    text = wk.title,
                                                    color = cs.ink,
                                                    fontSize = 13.5.sp,
                                                    fontWeight = FontWeight.Bold,
                                                    maxLines = 1,
                                                    overflow = TextOverflow.Ellipsis,
                                                )
                                                Text(
                                                    text = "$metaPrefix · $mins 分 · 负荷 ${wk.estimatedLoadPoints} · 均功 ${avgW}W",
                                                    style = tabularStyle(TextStyle(color = cs.ink2, fontSize = 11.sp)),
                                                    maxLines = 1,
                                                    overflow = TextOverflow.Ellipsis,
                                                )
                                                MiniWorkoutZoneBarStrip(
                                                    steps = wk.steps,
                                                    modifier = Modifier
                                                        .widthIn(max = 164.dp)
                                                        .fillMaxWidth()
                                                        .height(16.dp),
                                                )
                                            }
                                            Spacer(modifier = Modifier.width(8.dp))
                                            Surface(
                                                color = cs.redSoft,
                                                shape = RoundedCornerShape(8.dp),
                                            ) {
                                                Text(
                                                    text = "启程 →",
                                                    color = cs.red,
                                                    fontSize = 11.5.sp,
                                                    fontWeight = FontWeight.Bold,
                                                    modifier = Modifier.padding(horizontal = 8.dp, vertical = 5.dp),
                                                )
                                            }
                                        }
                                    }
                                }
                            }
                        }

                        // Right Column: 赛段 (with 64x46dp scenic cover thumbnail)
                        Column(
                            modifier = Modifier.weight(1f),
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(bottom = 4.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text("赛段", color = cs.ink2, fontSize = 12.5.sp, fontWeight = FontWeight.Bold)
                                Text(
                                    text = "全部赛段 ↗",
                                    color = cs.ink2,
                                    fontSize = 11.5.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(CycleStopRadii.xs))
                                        .clickable {
                                            onDismiss()
                                            onNavigateAllSegments()
                                        }
                                        .padding(horizontal = 6.dp, vertical = 2.dp),
                                )
                            }
                            HorizontalDivider(color = cs.divider)
                            LazyColumn(
                                verticalArrangement = Arrangement.spacedBy(9.dp),
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                items(recentSegments, key = { it.first.sceneId }) { (group, rec) ->
                                    val seg = group.defaultSegment
                                    val km = String.format(Locale.US, "%.1f km", seg.distanceMeters / 1000.0)
                                    val ascent = "+${seg.elevationGainMeters.roundToInt()} m"
                                    val avg = String.format(Locale.US, "%.1f%%", seg.avgGradePct)
                                    Surface(
                                        color = cs.subtle,
                                        shape = RoundedCornerShape(13.dp),
                                        border = BorderStroke(1.dp, cs.border),
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .clip(RoundedCornerShape(13.dp))
                                            .clickable { onSelectSegment(group) },
                                    ) {
                                        Row(
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .padding(horizontal = 10.dp, vertical = 9.dp),
                                            horizontalArrangement = Arrangement.SpaceBetween,
                                            verticalAlignment = Alignment.CenterVertically,
                                        ) {
                                            Row(
                                                modifier = Modifier.weight(1f),
                                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                                                verticalAlignment = Alignment.CenterVertically,
                                            ) {
                                                DesignV2AssetImage(
                                                    assetPath = SceneVisualRegistry.resolvePackAwareSceneArtPath(group),
                                                    isLocalFile = group.previewIsLocalFile,
                                                    contentDescription = group.fullName,
                                                    contentScale = ContentScale.Crop,
                                                    maxDimensionPx = 256,
                                                    modifier = Modifier
                                                        .size(width = 64.dp, height = 46.dp)
                                                        .clip(RoundedCornerShape(9.dp)),
                                                )
                                                Column(
                                                    modifier = Modifier.weight(1f),
                                                    verticalArrangement = Arrangement.spacedBy(3.dp),
                                                ) {
                                                    Text(
                                                        text = group.fullName,
                                                        color = cs.ink,
                                                        fontSize = 13.5.sp,
                                                        fontWeight = FontWeight.Bold,
                                                        maxLines = 1,
                                                        overflow = TextOverflow.Ellipsis,
                                                    )
                                                    Text(
                                                        text = if (rec != null) {
                                                            "${rec.startedAtIso.take(10)} · $km · $ascent"
                                                        } else {
                                                            "$km · $ascent · 均坡 $avg"
                                                        },
                                                        style = tabularStyle(TextStyle(color = cs.ink2, fontSize = 11.sp)),
                                                        maxLines = 1,
                                                        overflow = TextOverflow.Ellipsis,
                                                    )
                                                }
                                            }
                                            Spacer(modifier = Modifier.width(8.dp))
                                            Surface(
                                                color = cs.redSoft,
                                                shape = RoundedCornerShape(8.dp),
                                            ) {
                                                Text(
                                                    text = "启程 →",
                                                    color = cs.red,
                                                    fontSize = 11.5.sp,
                                                    fontWeight = FontWeight.Bold,
                                                    modifier = Modifier.padding(horizontal = 8.dp, vertical = 5.dp),
                                                )
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
    }
}

/**
 * Vaul-style Bottom Sheet for in-place companion scenery selection (triggered by tapping `精选短坡 ∨`
 * inside Today's frosted power waveform card, matching `riding-hub-demo` `scenes` bottom sheet).
 */
@Composable
fun CompanionSceneQuickSheet(
    sceneGroups: List<SceneGroup>,
    selectedSceneId: String?,
    onSelectSceneId: (String?) -> Unit,
    onDismiss: () -> Unit,
) {
    val cs = CycleStopTheme.colors

    CycleStopBottomSheet(
        onDismiss = onDismiss,
        maxWidth = 860.dp,
        widthFraction = 0.90f,
        maxHeightFraction = 0.78f,
    ) { dismissSheet ->
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 20.dp, vertical = 4.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column {
                            Text("伴骑场景", style = CycleStopTypography.cardTitle, color = cs.ink)
                            Text("为今日课表选择 3D 伴骑风景", color = cs.ink3, fontSize = 11.5.sp)
                        }
                        IconButton(onClick = dismissSheet, modifier = Modifier.size(40.dp)) {
                            WorkbenchIcon(WorkbenchIcons.X, contentDescription = "关闭", tint = cs.ink2, size = 18.dp)
                        }
                    }
                    HorizontalDivider(color = cs.divider)

                    LazyVerticalGrid(
                        columns = GridCells.Fixed(3),
                        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 14.dp, bottom = 22.dp),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                        modifier = Modifier
                            .fillMaxWidth()
                            .weight(1f, fill = false),
                    ) {
                        items(sceneGroups, key = { it.sceneId }) { group ->
                            val selected = group.sceneId == selectedSceneId
                            val seg = group.defaultSegment
                            val km = String.format(Locale.US, "%.1f km", seg.distanceMeters / 1000.0)
                            val avg = String.format(Locale.US, "%.1f%%", seg.avgGradePct)
                            Surface(
                                color = cs.anchor,
                                shape = RoundedCornerShape(13.dp),
                                border = BorderStroke(if (selected) 2.dp else 1.dp, if (selected) cs.red else cs.border),
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .height(106.dp)
                                    .clip(RoundedCornerShape(13.dp))
                                    .clickable {
                                        onSelectSceneId(group.sceneId)
                                        dismissSheet()
                                    },
                            ) {
                                Box(modifier = Modifier.fillMaxSize()) {
                                    DesignV2AssetImage(
                                        assetPath = SceneVisualRegistry.resolvePackAwareSceneArtPath(group),
                                        isLocalFile = group.previewIsLocalFile,
                                        contentDescription = group.fullName,
                                        contentScale = ContentScale.Crop,
                                        maxDimensionPx = 384,
                                        modifier = Modifier.fillMaxSize(),
                                    )
                                    Box(
                                        modifier = Modifier
                                            .fillMaxSize()
                                            .background(
                                                Brush.verticalGradient(
                                                    0f to Color(0x140F1218),
                                                    1f to Color(0xD40F1218),
                                                ),
                                            ),
                                    )
                                    if (selected) {
                                        Surface(
                                            color = cs.red,
                                            shape = RoundedCornerShape(CycleStopRadii.pill),
                                            modifier = Modifier
                                                .align(Alignment.TopEnd)
                                                .padding(8.dp),
                                        ) {
                                            Text(
                                                text = "当前伴骑",
                                                color = Color.White,
                                                fontSize = 9.5.sp,
                                                fontWeight = FontWeight.Bold,
                                                modifier = Modifier.padding(horizontal = 7.dp, vertical = 2.dp),
                                            )
                                        }
                                    }
                                    Column(
                                        modifier = Modifier
                                            .align(Alignment.BottomStart)
                                            .padding(horizontal = 10.dp, vertical = 8.dp),
                                        verticalArrangement = Arrangement.spacedBy(2.dp),
                                    ) {
                                        Text(
                                            text = group.fullName,
                                            color = Color.White,
                                            fontSize = 13.sp,
                                            fontWeight = FontWeight.Bold,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                        Text(
                                            text = "${group.region} · $km · 均坡 $avg",
                                            style = tabularStyle(
                                                TextStyle(color = Color.White.copy(alpha = 0.88f), fontSize = 10.sp),
                                            ),
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                    }
                                }
                            }
                        }
                    }
    }
}

/**
 * Compact multi-zone rounded-top power bar strip matching `.recent-zone-bar` in `riding-hub-demo`.
 */
@Composable
internal fun MiniWorkoutZoneBarStrip(
    steps: List<CatalogWorkoutStep>,
    modifier: Modifier = Modifier,
) {
    val displaySteps = remember(steps) {
        if (steps.isEmpty()) {
            listOf(0.50, 0.68, 0.84, 0.96, 0.60, 0.96, 0.78, 0.48)
        } else {
            val sampled = if (steps.size <= 14) {
                steps
            } else {
                val stride = steps.size.toFloat() / 14f
                List(14) { idx -> steps[(idx * stride).toInt().coerceIn(0, steps.lastIndex)] }
            }
            sampled.map { st ->
                when {
                    st.rampStartFraction != null && st.rampEndFraction != null ->
                        (st.rampStartFraction + st.rampEndFraction) / 2.0
                    st.targetPowerFraction > 0.0 -> st.targetPowerFraction
                    else -> 0.52
                }
            }
        }
    }

    Canvas(modifier = modifier) {
        val w = size.width
        val h = size.height
        if (w <= 0f || h <= 0f || displaySteps.isEmpty()) return@Canvas
        val gap = 2.dp.toPx()
        val count = displaySteps.size
        val barW = ((w - gap * (count - 1)) / count).coerceAtLeast(3f)
        val radius = CornerRadius(2.dp.toPx(), 2.dp.toPx())
        displaySteps.forEachIndexed { idx, ratio ->
            val normH = ((ratio / 1.25).toFloat().coerceIn(0.24f, 1.0f)) * h
            val color = CycleStopZones.zoneForId(TodayHomeModel.zoneIdForRatio(ratio)).color
            drawRoundRect(
                color = color,
                topLeft = Offset(idx * (barW + gap), h - normH),
                size = Size(barW, normH),
                cornerRadius = radius,
            )
        }
    }
}

internal fun estimateSegmentLoad(distanceMeters: Double, elevationGainMeters: Double): Int {
    val km = (distanceMeters / 1000.0).coerceAtLeast(1.0)
    val climb = elevationGainMeters.coerceAtLeast(0.0)
    return (km * 2.4 + climb * 0.095).roundToInt().coerceIn(12, 195)
}
