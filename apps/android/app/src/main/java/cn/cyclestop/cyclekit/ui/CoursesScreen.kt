package cn.cyclestop.cyclekit.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.IconButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import cn.cyclestop.cyclekit.catalog.CatalogWorkout
import cn.cyclestop.cyclekit.catalog.LocalRideRecord
import cn.cyclestop.cyclekit.ui.components.WorkbenchIcon
import cn.cyclestop.cyclekit.ui.components.WorkbenchIcons
import cn.cyclestop.cyclekit.ui.components.WorkoutThumbnailCanvas
import cn.cyclestop.cyclekit.ui.plaza.CoursePlazaModel
import cn.cyclestop.cyclekit.ui.plaza.CoursePlazaScreen
import cn.cyclestop.cyclekit.ui.plaza.PlazaCatalogSnapshot
import cn.cyclestop.cyclekit.ui.plaza.PlazaViewMode
import cn.cyclestop.cyclekit.ui.theme.CycleStopRadii
import cn.cyclestop.cyclekit.ui.theme.CycleStopTheme
import cn.cyclestop.cyclekit.ui.theme.CycleStopTypography
import cn.cyclestop.cyclekit.ui.theme.CycleStopZones
import cn.cyclestop.cyclekit.ui.theme.tabularStyle
import java.util.Locale

private enum class CourseDurationFilter(val label: String) {
    ALL("全部时长"),
    SHORT("≤30分"),
    MEDIUM("30–60分"),
    LONG(">60分"),
}

private enum class CourseLoadFilter(val label: String) {
    ALL("全部负荷"),
    LIGHT("负荷 ≤40"),
    MODERATE("负荷 40–75"),
    HARD("负荷 >75"),
}

private enum class CourseControlFilter(val label: String) {
    ALL("全部控阻"),
    ERG("ERG"),
    FREE_RIDE("FreeRide"),
}

private fun formatCourseCategoryZh(raw: String): String = when (raw.trim().uppercase(Locale.ROOT)) {
    "ALL", "全部" -> "全部"
    "RECOVERY" -> "恢复"
    "ENDURANCE" -> "耐力"
    "TEMPO" -> "节奏"
    "SWEET_SPOT", "SWEETSPOT" -> "甜区"
    "THRESHOLD" -> "阈值"
    "VO2_MAX", "VO2MAX" -> "VO2 Max"
    "ANAEROBIC" -> "无氧"
    "SPRINT" -> "冲刺"
    "CLIMBING" -> "爬坡"
    else -> raw
}

/**
 * Standalone Tier A Channel 2 · 「课程」 (Blueprint §3.2):
 * - Removes legacy 3-sub-tab switcher & standalone room-code button.
 * - Top bar left strip: `空间探索 | 列表筛选` toggle + `★ 收藏 N` + `个人课程 ↗` (routes to cloud
 *   Calendar CourseStudio) + compact `检查更新`; right side leaves clearance for shell `TopRightLightPills`.
 * - 100% reuses `CoursePlazaScreen` + `CoursePlazaLayer2` with bottom-right `D1` clearance and
 *   reports Layer-2 overlay open state via [onOverlayStateChanged].
 */
@Composable
fun CoursesScreen(
    workouts: List<CatalogWorkout>,
    localRecords: List<LocalRideRecord> = emptyList(),
    favoriteWorkoutIds: Set<String> = emptySet(),
    isOnline: Boolean = true,
    isAuthenticated: Boolean = false,
    isSyncingCatalog: Boolean = false,
    plazaSnapshot: PlazaCatalogSnapshot? = null,
    onToggleFavorite: (String) -> Unit = {},
    onSelectWorkout: (CatalogWorkout) -> Unit,
    onOpenPersonalCourses: () -> Unit = {},
    onSyncCloudCatalog: (() -> Unit)? = null,
    onOverlayStateChanged: (Boolean) -> Unit = {},
    modifier: Modifier = Modifier,
) {
    val cs = CycleStopTheme.colors
    val screenWidthDp = LocalConfiguration.current.screenWidthDp
    val gridCols = when {
        screenWidthDp >= 840 -> 3
        screenWidthDp >= 560 -> 2
        else -> 1
    }

    var plazaViewMode by rememberSaveable { mutableStateOf(PlazaViewMode.SPATIAL) }
    var selectedCategory by rememberSaveable { mutableStateOf("全部") }
    var durationFilter by rememberSaveable { mutableStateOf(CourseDurationFilter.ALL) }
    var loadFilter by rememberSaveable { mutableStateOf(CourseLoadFilter.ALL) }
    var controlFilter by rememberSaveable { mutableStateOf(CourseControlFilter.ALL) }
    var favoritesOnly by rememberSaveable { mutableStateOf(false) }

    val favEntryActive = plazaViewMode == PlazaViewMode.LIST && favoritesOnly

    val effectiveSnapshot = remember(plazaSnapshot, workouts) {
        if (plazaSnapshot != null && plazaSnapshot.sourceWorkouts === workouts) {
            plazaSnapshot
        } else {
            CoursePlazaModel.buildCatalogSnapshot(workouts)
        }
    }
    val categories = effectiveSnapshot.categories
    val enrichedModeById = effectiveSnapshot.modeById
    val filteredWorkouts = remember(
        workouts,
        selectedCategory,
        durationFilter,
        loadFilter,
        controlFilter,
        favoritesOnly,
        favoriteWorkoutIds,
        enrichedModeById,
    ) {
        workouts.filter { w ->
            val favOk = !favoritesOnly || favoriteWorkoutIds.contains(w.id)
            val catOk = selectedCategory == "全部" || w.category == selectedCategory
            val mins = w.durationSeconds / 60
            val durOk = when (durationFilter) {
                CourseDurationFilter.ALL -> true
                CourseDurationFilter.SHORT -> mins <= 30
                CourseDurationFilter.MEDIUM -> mins in 31..60
                CourseDurationFilter.LONG -> mins > 60
            }
            val loadOk = when (loadFilter) {
                CourseLoadFilter.ALL -> true
                CourseLoadFilter.LIGHT -> w.estimatedLoadPoints <= 40
                CourseLoadFilter.MODERATE -> w.estimatedLoadPoints in 41..75
                CourseLoadFilter.HARD -> w.estimatedLoadPoints > 75
            }
            val recMode = enrichedModeById[w.id] ?: "erg"
            val ctrlOk = when (controlFilter) {
                CourseControlFilter.ALL -> true
                CourseControlFilter.ERG -> recMode == "erg" || recMode == "either"
                CourseControlFilter.FREE_RIDE -> recMode == "resistance" || recMode == "either"
            }
            favOk && catOk && durOk && loadOk && ctrlOk
        }
    }

    val isSpatialActive = plazaViewMode == PlazaViewMode.SPATIAL

    Column(
        modifier = modifier
            .fillMaxSize()
            .background(cs.bg),
    ) {
        // Streamlined Top Bar (right clearance reserved for shell TopRightLightPills)
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .background(if (isSpatialActive) cs.topbar else cs.bg)
                .padding(start = 18.dp, end = 272.dp, top = 8.dp, bottom = 8.dp)
                .horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            // 空间探索 | 列表筛选 segmented toggle
            Surface(
                color = cs.subtle,
                shape = RoundedCornerShape(CycleStopRadii.md),
                border = BorderStroke(1.dp, cs.border),
            ) {
                Row(
                    modifier = Modifier.padding(3.dp),
                    horizontalArrangement = Arrangement.spacedBy(3.dp),
                ) {
                    CourseTopModePill(
                        label = "空间探索",
                        selected = plazaViewMode == PlazaViewMode.SPATIAL,
                        onClick = {
                            if (favoritesOnly) favoritesOnly = false
                            plazaViewMode = PlazaViewMode.SPATIAL
                        },
                    )
                    CourseTopModePill(
                        label = "列表筛选",
                        selected = plazaViewMode == PlazaViewMode.LIST,
                        onClick = {
                            if (favoritesOnly) favoritesOnly = false
                            plazaViewMode = PlazaViewMode.LIST
                        },
                    )
                }
            }

            // ★ 收藏 N
            Surface(
                color = if (favEntryActive) cs.anchor else cs.card,
                shape = RoundedCornerShape(CycleStopRadii.sm),
                border = BorderStroke(1.dp, if (favEntryActive) cs.anchor else cs.border),
                modifier = Modifier
                    .heightIn(min = 38.dp)
                    .clip(RoundedCornerShape(CycleStopRadii.sm))
                    .clickable {
                        if (favEntryActive) {
                            favoritesOnly = false
                        } else {
                            favoritesOnly = true
                            plazaViewMode = PlazaViewMode.LIST
                        }
                    },
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 7.dp),
                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    WorkbenchIcon(
                        imageVector = if (favEntryActive) WorkbenchIcons.StarFilled else WorkbenchIcons.Star,
                        tint = if (favEntryActive) Color(0xFFFCD34D) else cs.ink2,
                        size = 13.dp,
                    )
                    Text(
                        text = "收藏 ${favoriteWorkoutIds.size}",
                        style = tabularStyle(
                            TextStyle(
                                color = if (favEntryActive) cs.anchorInk else cs.ink,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.Bold,
                            ),
                        ),
                    )
                }
            }

            // 个人课程 ↗ -> Cloud Calendar CourseStudio
            Surface(
                color = cs.card,
                shape = RoundedCornerShape(CycleStopRadii.sm),
                border = BorderStroke(1.dp, cs.border),
                modifier = Modifier
                    .heightIn(min = 38.dp)
                    .clip(RoundedCornerShape(CycleStopRadii.sm))
                    .clickable(onClick = onOpenPersonalCourses),
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 7.dp),
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = "个人课程",
                        color = cs.ink,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Bold,
                    )
                    WorkbenchIcon(
                        imageVector = WorkbenchIcons.ArrowUpRight,
                        tint = cs.ink2,
                        size = 12.dp,
                    )
                }
            }

            // Compact 检查更新 button
            if (onSyncCloudCatalog != null) {
                val syncEnabled = isOnline && isAuthenticated && !isSyncingCatalog
                val syncLabel = when {
                    isSyncingCatalog -> "同步中…"
                    !isOnline -> "离线"
                    !isAuthenticated -> "登录后更新"
                    else -> "检查更新"
                }
                Surface(
                    color = if (syncEnabled) cs.card else cs.subtle,
                    shape = RoundedCornerShape(CycleStopRadii.sm),
                    border = BorderStroke(1.dp, cs.border),
                    modifier = Modifier
                        .heightIn(min = 38.dp)
                        .clip(RoundedCornerShape(CycleStopRadii.sm))
                        .clickable(enabled = syncEnabled, onClick = onSyncCloudCatalog),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 7.dp),
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        WorkbenchIcon(
                            imageVector = WorkbenchIcons.Refresh,
                            tint = if (syncEnabled) cs.ink2 else cs.ink4,
                            size = 13.dp,
                        )
                        Text(
                            text = syncLabel,
                            color = if (syncEnabled) cs.ink else cs.ink3,
                            fontSize = 11.5.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                }
            }
        }

        if (isSpatialActive) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(1.dp)
                    .background(cs.border),
            )
            CoursePlazaScreen(
                workouts = workouts,
                localRecords = localRecords,
                favoriteIds = favoriteWorkoutIds,
                plazaSnapshot = effectiveSnapshot,
                onToggleFavorite = onToggleFavorite,
                onSelectWorkout = onSelectWorkout,
                onOpenPersonalCourses = onOpenPersonalCourses,
                onOverlayStateChanged = onOverlayStateChanged,
                modifier = Modifier
                    .fillMaxWidth()
                    .weight(1f),
            )
        } else {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .weight(1f)
                    .padding(horizontal = 20.dp, vertical = 4.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                val filterChipColors = FilterChipDefaults.filterChipColors(
                    containerColor = cs.card,
                    labelColor = cs.ink2,
                    selectedContainerColor = if (cs.isDark) cs.red else cs.anchor,
                    selectedLabelColor = Color.White,
                )
                val mutedDefaultChipColors = FilterChipDefaults.filterChipColors(
                    containerColor = cs.card,
                    labelColor = cs.ink2,
                    selectedContainerColor = cs.subtle,
                    selectedLabelColor = cs.ink,
                )

                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    categories.forEach { cat ->
                        FilterChip(
                            selected = selectedCategory == cat,
                            onClick = { selectedCategory = cat },
                            label = { Text(formatCourseCategoryZh(cat), fontSize = 12.sp) },
                            colors = filterChipColors,
                            modifier = Modifier.heightIn(min = 40.dp),
                        )
                    }
                    Box(modifier = Modifier.width(1.dp).height(20.dp).background(cs.border))
                    CourseDurationFilter.entries.forEach { opt ->
                        FilterChip(
                            selected = durationFilter == opt,
                            onClick = { durationFilter = opt },
                            label = { Text(opt.label, fontSize = 12.sp) },
                            colors = if (opt == CourseDurationFilter.ALL) mutedDefaultChipColors else filterChipColors,
                            modifier = Modifier.heightIn(min = 40.dp),
                        )
                    }
                    Box(modifier = Modifier.width(1.dp).height(20.dp).background(cs.border))
                    CourseLoadFilter.entries.forEach { opt ->
                        FilterChip(
                            selected = loadFilter == opt,
                            onClick = { loadFilter = opt },
                            label = { Text(opt.label, fontSize = 12.sp) },
                            colors = if (opt == CourseLoadFilter.ALL) mutedDefaultChipColors else filterChipColors,
                            modifier = Modifier.heightIn(min = 40.dp),
                        )
                    }
                    Box(modifier = Modifier.width(1.dp).height(20.dp).background(cs.border))
                    CourseControlFilter.entries.forEach { opt ->
                        FilterChip(
                            selected = controlFilter == opt,
                            onClick = { controlFilter = opt },
                            label = { Text(opt.label, fontSize = 12.sp) },
                            colors = if (opt == CourseControlFilter.ALL) mutedDefaultChipColors else filterChipColors,
                            modifier = Modifier.heightIn(min = 40.dp),
                        )
                    }
                }

                if (filteredWorkouts.isEmpty()) {
                    Surface(
                        color = cs.card,
                        shape = RoundedCornerShape(CycleStopRadii.lg),
                        border = BorderStroke(1.dp, cs.border),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text(
                            text = if (favoritesOnly) {
                                "暂无收藏课程，点击课程卡片右上角星标即可收藏。"
                            } else {
                                "当前筛选条件下没有匹配的课程，请放宽分类、时长、负荷或控阻条件。"
                            },
                            color = cs.ink2,
                            fontSize = 13.sp,
                            modifier = Modifier.padding(20.dp),
                        )
                    }
                } else {
                    LazyVerticalGrid(
                        columns = GridCells.Fixed(gridCols),
                        modifier = Modifier
                            .fillMaxWidth()
                            .weight(1f),
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                        contentPadding = PaddingValues(bottom = 76.dp),
                    ) {
                        items(filteredWorkouts, key = { it.id }) { workout ->
                            CourseListCard(
                                workout = workout,
                                isFavorite = favoriteWorkoutIds.contains(workout.id),
                                onToggleFavorite = { onToggleFavorite(workout.id) },
                                onClick = { onSelectWorkout(workout) },
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun CourseTopModePill(
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
) {
    val cs = CycleStopTheme.colors
    Surface(
        color = if (selected) cs.card else Color.Transparent,
        shape = RoundedCornerShape(CycleStopRadii.sm),
        border = if (selected) BorderStroke(1.dp, cs.border) else null,
        modifier = Modifier
            .heightIn(min = 34.dp)
            .clip(RoundedCornerShape(CycleStopRadii.sm))
            .clickable(onClick = onClick),
    ) {
        Box(
            modifier = Modifier.padding(horizontal = 11.dp, vertical = 6.dp),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                text = label,
                color = if (selected) cs.ink else cs.ink2,
                fontSize = 12.sp,
                fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium,
            )
        }
    }
}

@Composable
private fun CourseListCard(
    workout: CatalogWorkout,
    isFavorite: Boolean,
    onToggleFavorite: () -> Unit,
    onClick: () -> Unit,
) {
    val cs = CycleStopTheme.colors
    val zoneSpec = CycleStopZones.zoneForId(workout.primaryZone)
    val steps = remember(workout.id) { workout.steps.map { it.toProfileStep() } }
    val durationMin = (workout.durationSeconds / 60).coerceAtLeast(1)

    Surface(
        color = cs.card,
        shape = RoundedCornerShape(CycleStopRadii.lg),
        border = BorderStroke(1.dp, cs.border),
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(CycleStopRadii.lg))
            .clickable(onClick = onClick),
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Surface(
                        color = zoneSpec.color.copy(alpha = 0.16f),
                        shape = RoundedCornerShape(CycleStopRadii.pill),
                        border = BorderStroke(1.dp, zoneSpec.color.copy(alpha = 0.5f)),
                    ) {
                        Text(
                            text = zoneSpec.code,
                            color = zoneSpec.color,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.Bold,
                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp),
                        )
                    }
                    Text(
                        text = formatCourseCategoryZh(workout.category),
                        color = cs.ink2,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                }

                IconButton(
                    onClick = onToggleFavorite,
                    modifier = Modifier.size(38.dp),
                ) {
                    WorkbenchIcon(
                        imageVector = if (isFavorite) WorkbenchIcons.StarFilled else WorkbenchIcons.Star,
                        contentDescription = if (isFavorite) "取消收藏" else "收藏课程",
                        tint = if (isFavorite) cs.red else cs.ink3,
                        size = 16.dp,
                    )
                }
            }

            Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Text(
                    text = workout.title,
                    style = CycleStopTypography.cardTitle,
                    color = cs.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = workout.description.ifBlank { "结构化功率训练课程 · 支持 ERG 与 FreeRide 模式" },
                    color = cs.ink2,
                    fontSize = 12.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }

            WorkoutThumbnailCanvas(
                steps = steps,
                modifier = Modifier
                    .fillMaxWidth()
                    .height(62.dp),
            )

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = "${durationMin} 分钟 · 负荷 ${workout.estimatedLoadPoints} · IF ${String.format(Locale.US, "%.2f", workout.intensityFactor)}",
                    style = tabularStyle(TextStyle(color = cs.ink2, fontSize = 12.sp, fontWeight = FontWeight.Medium)),
                )
                Row(
                    horizontalArrangement = Arrangement.spacedBy(2.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = "发车",
                        color = cs.red,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Bold,
                    )
                    WorkbenchIcon(
                        imageVector = WorkbenchIcons.ChevronRight,
                        tint = cs.red,
                        size = 13.dp,
                    )
                }
            }
        }
    }
}
