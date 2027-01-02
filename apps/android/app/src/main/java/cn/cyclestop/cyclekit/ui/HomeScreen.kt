package cn.cyclestop.cyclekit.ui

import cn.cyclestop.cyclekit.Distribution

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import cn.cyclestop.cyclekit.catalog.CatalogRoute
import cn.cyclestop.cyclekit.catalog.CatalogWorkout
import cn.cyclestop.cyclekit.catalog.CatalogWorkoutStep
import cn.cyclestop.cyclekit.catalog.LocalRideRecord
import cn.cyclestop.cyclekit.catalog.PendingWalRecord
import cn.cyclestop.cyclekit.catalog.PlannedScheduleItem
import cn.cyclestop.cyclekit.catalog.SceneGroup
import cn.cyclestop.cyclekit.catalog.TodayStatusSnapshot
import cn.cyclestop.cyclekit.catalog.WellnessBaselineMetric
import cn.cyclestop.cyclekit.ride.RideUiSnapshot
import cn.cyclestop.cyclekit.ui.components.DesignV2AssetImage
import cn.cyclestop.cyclekit.ui.components.LaunchPreparationMath
import cn.cyclestop.cyclekit.ui.components.SceneVisualRegistry
import cn.cyclestop.cyclekit.ui.components.WorkbenchIcon
import cn.cyclestop.cyclekit.ui.components.WorkbenchIcons
import cn.cyclestop.cyclekit.ui.theme.CycleStopRadii
import cn.cyclestop.cyclekit.ui.theme.CycleStopTheme
import cn.cyclestop.cyclekit.ui.theme.CycleStopZones
import cn.cyclestop.cyclekit.ui.theme.CycleKitPreferencesState
import cn.cyclestop.cyclekit.ui.theme.tabularStyle
import kotlinx.coroutines.launch
import java.time.DayOfWeek
import java.time.LocalDate
import java.time.temporal.WeekFields
import java.util.Locale
import kotlin.math.abs
import kotlin.math.roundToInt

/**
 * Editorial Chinese date header matching design SSOT (`12月20日 · 周日 · 第 51 周`).
 */
internal fun formatHomeEyebrowDate(date: LocalDate = LocalDate.now()): String {
    val weekZh = when (date.dayOfWeek) {
        DayOfWeek.MONDAY -> "周一"
        DayOfWeek.TUESDAY -> "周二"
        DayOfWeek.WEDNESDAY -> "周三"
        DayOfWeek.THURSDAY -> "周四"
        DayOfWeek.FRIDAY -> "周五"
        DayOfWeek.SATURDAY -> "周六"
        DayOfWeek.SUNDAY -> "周日"
    }
    val week = date.get(WeekFields.ISO.weekOfWeekBasedYear())
    return "${date.monthValue}月${date.dayOfMonth}日 · $weekZh · 第 $week 周"
}

private fun formatDurationCompactZh(durationSeconds: Int): String {
    val mins = (durationSeconds / 60).coerceAtLeast(1)
    return "$mins 分"
}

private fun isRideActiveState(activityState: String): Boolean =
    activityState == "waiting_for_motion" || activityState == "running" || activityState == "paused"

/**
 * 1:1 Kinetic Editorial 「今日」Frontdoor (`960×640dp` tablet重心, aligned with
 * `riding-hub-demo/today-view.js` & `01-tablet-960x640-today-light.png`):
 * - Full-bleed Studio / Outdoor / Dawn Road hero artwork + warm directional scrim.
 * - Top-left clean Chinese editorial date (`M月d日 · 周X · 第 W 周`).
 * - Open sunlit editorial action stage floating directly on canvas (zero dark wrapper card):
 *   kicker provenance + `全部课程 ↗`, oversized title, `XX 分 · 负荷 XX` + `均功 XXXW · ERG 控阻`,
 *   standalone frosted-glass interactive scrubbable 7-zone waveform card with embedded `22dp` scene pill,
 *   multi-session pagination dots, and floating 3-button hub (`▶ 开始骑行` | `赛段探索` | `再次重温`).
 * - Bottom floating 7-day frosted schedule strip with right clearance for `D1`.
 */
@Composable
fun HomeScreen(
    rideState: RideUiSnapshot,
    featuredRoute: CatalogRoute?,
    scheduleItems: List<PlannedScheduleItem>,
    workouts: List<CatalogWorkout> = emptyList(),
    sceneGroups: List<SceneGroup> = emptyList(),
    localRecords: List<LocalRideRecord> = emptyList(),
    pendingWalRecords: List<PendingWalRecord>,
    pendingUploadCount: Int = 0,
    walRecoveryMessage: String?,
    preferencesState: CycleKitPreferencesState = CycleKitPreferencesState(),
    activeSkinPresentation: cn.cyclestop.cyclekit.hudv2.ResolvedSkinV2Presentation? = null,
    activeSkinIsLocalFile: Boolean = false,
    effectiveFtpWatts: Int = preferencesState.ftpWatts,
    effectiveRiderWeightKg: Double = preferencesState.riderWeightKg,
    todaySnapshot: TodayStatusSnapshot? = null,
    isOnline: Boolean = true,
    isAuthenticated: Boolean = false,
    selectedCompanionSceneId: String? = Distribution.FIRST_SCENE,
    onOpenCompanionScenes: () -> Unit = {},
    onRecoverPendingWal: () -> Unit,
    onResumeActiveRide: () -> Unit = {},
    onStartFeatured3d: () -> Unit,
    onStartWorkoutLaunch: (CatalogWorkout, companionSceneId: String?) -> Unit = { _, _ -> onStartFeatured3d() },
    onStartSegmentLaunch: (SceneGroup) -> Unit = { _ -> onStartFeatured3d() },
    onStartSessionLaunch: (TodaySessionCardItem, companionSceneId: String?) -> Unit = { _, _ -> onStartFeatured3d() },
    onOpenSegmentExplore: () -> Unit = {},
    onOpenRideAgain: () -> Unit = {},
    onUploadLatestPendingRide: () -> Unit = {},
    onOpenRecentReview: () -> Unit = {},
    onOpenCalendarForDate: (String) -> Unit = {},
    onNavigateToCatalog: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val cs = CycleStopTheme.colors
    val coroutineScope = rememberCoroutineScope()
    val heroArt = preferencesState.heroArt
    val skinHeroPath = activeSkinPresentation?.heroArtworkAssetPath?.takeIf { it.isNotBlank() }
    val heroAssetPath = skinHeroPath ?: SceneVisualRegistry.resolvePackAwareHomeHeroPath(heroArt)
    val heroIsLocalFile = skinHeroPath != null && activeSkinIsLocalFile
    val heroScrimBrush = remember(activeSkinPresentation, cs.heroScrimBrush) {
        val stops = activeSkinPresentation?.scrimStops
        if (stops != null && stops.size >= 2) {
            Brush.horizontalGradient(
                colorStops = stops.map { st ->
                    st.position.coerceIn(0f, 1f) to Color(
                        red = (st.rgba.r / 255.0).toFloat().coerceIn(0f, 1f),
                        green = (st.rgba.g / 255.0).toFloat().coerceIn(0f, 1f),
                        blue = (st.rgba.b / 255.0).toFloat().coerceIn(0f, 1f),
                        alpha = st.rgba.a.toFloat().coerceIn(0f, 1f),
                    )
                }.toTypedArray(),
            )
        } else {
            cs.heroScrimBrush
        }
    }
    val walCount = maxOf(pendingWalRecords.size, rideState.pendingWalCount)
    val isActivityActive = isRideActiveState(rideState.activityState)

    val today = remember { LocalDate.now() }
    val eyebrowDate = remember(today) { formatHomeEyebrowDate(today) }
    val todaySessions = remember(todaySnapshot, scheduleItems, today) {
        TodayHomeModel.buildTodaySessions(
            todaySnapshot = todaySnapshot,
            fallbackLocalSchedule = scheduleItems,
            today = today,
        )
    }
    val sevenDayStrip = remember(todaySnapshot, scheduleItems, today) {
        TodayHomeModel.buildSevenDayStrip(
            todaySnapshot = todaySnapshot,
            fallbackLocalSchedule = scheduleItems,
            today = today,
        )
    }
    val hasPendingUploadRide = pendingUploadCount > 0 && localRecords.isNotEmpty()
    val scenario = remember(todaySessions, hasPendingUploadRide, isOnline, isAuthenticated) {
        TodayHomeModel.resolveScenario(
            todaySessions = todaySessions,
            hasPendingUploadRide = hasPendingUploadRide,
            isOnline = isOnline,
            isAuthenticated = isAuthenticated,
        )
    }
    val latestRide = localRecords.firstOrNull()

    val activeCompanionGroup = remember(selectedCompanionSceneId, sceneGroups) {
        selectedCompanionSceneId?.let { id -> sceneGroups.firstOrNull { it.sceneId == id } }
            ?: sceneGroups.firstOrNull { it.sceneId == Distribution.FIRST_SCENE }
            ?: sceneGroups.firstOrNull()
    }
    val companionSceneId = activeCompanionGroup?.sceneId ?: Distribution.FIRST_SCENE
    val companionSceneName = activeCompanionGroup?.fullName ?: "精选短坡"

    val pagerState = rememberPagerState(
        initialPage = 0,
        pageCount = { todaySessions.size.coerceAtLeast(1) },
    )
    val currentPagedSession = todaySessions.getOrNull(pagerState.currentPage)

    val recommendedWorkout = remember(workouts) {
        workouts.firstOrNull { it.title.contains("甜区") }
            ?: workouts.firstOrNull { it.primaryZone in 3..4 }
            ?: workouts.firstOrNull()
    }
    val quickFeatured = remember(sceneGroups) {
        sceneGroups.firstOrNull { it.sceneId == Distribution.FIRST_SCENE } ?: sceneGroups.firstOrNull()
    }
    val quickClimb = remember(sceneGroups) {
        sceneGroups.firstOrNull { it.sceneId == Distribution.SECOND_SCENE } ?: sceneGroups.getOrNull(1)
    }

    Box(
        modifier = modifier
            .fillMaxSize()
            .background(cs.stage),
    ) {
        // Full-bleed Skin v0.2 or Design v2 Hero Artwork (unified 6-channel workbench shell)
        DesignV2AssetImage(
            assetPath = heroAssetPath,
            contentDescription = heroArt.labelZh,
            isLocalFile = heroIsLocalFile,
            contentScale = ContentScale.Crop,
            alignment = Alignment.CenterEnd,
            maxDimensionPx = 1600,
            placeholderColor = cs.stage,
            modifier = Modifier.fillMaxSize(),
        )

        // Smooth Directional Warm Ivory / Charcoal Scrim (or Skin v0.2 scrimStops)
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(heroScrimBrush),
        )

        // Layer 1 (Top-Left): Clean Editorial Chinese Date (No red dot, no English)
        Row(
            modifier = Modifier
                .align(Alignment.TopStart)
                .padding(start = 28.dp, top = 16.dp, end = 280.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text(
                text = eyebrowDate,
                style = tabularStyle(
                    TextStyle(
                        color = cs.ink,
                        fontSize = 14.sp,
                        fontWeight = FontWeight.SemiBold,
                        letterSpacing = 0.2.sp,
                    ),
                ),
                maxLines = 1,
            )
            if (!isOnline) {
                Surface(
                    color = cs.warnSoft,
                    shape = RoundedCornerShape(CycleStopRadii.pill),
                    border = BorderStroke(1.dp, cs.warnDot.copy(alpha = 0.4f)),
                ) {
                    Text(
                        text = "离线模式 · 本机可骑",
                        color = cs.warn,
                        fontSize = 10.5.sp,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp),
                    )
                }
            }
        }

        // Layer 2 & Layer 3: Left Open Editorial Action Stage + Floating 3-Button Hub (Zero Dark Wrapper!)
        Column(
            modifier = Modifier
                .align(Alignment.CenterStart)
                .widthIn(max = 516.dp)
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(start = 28.dp, end = 20.dp, top = 48.dp, bottom = 92.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            // Optional compact WAL crash-recovery banner
            if (walCount > 0) {
                Surface(
                    color = cs.warnSoft,
                    shape = RoundedCornerShape(CycleStopRadii.md),
                    border = BorderStroke(1.dp, cs.warnDot.copy(alpha = 0.55f)),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 12.dp, vertical = 7.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = "发现 $walCount 份未封盘记录 · 可一键恢复 .fit",
                            color = cs.warn,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Bold,
                            modifier = Modifier.weight(1f),
                        )
                        Spacer(modifier = Modifier.width(8.dp))
                        Button(
                            onClick = onRecoverPendingWal,
                            colors = ButtonDefaults.buttonColors(containerColor = cs.warnDot, contentColor = Color.White),
                            shape = RoundedCornerShape(CycleStopRadii.sm),
                            contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                            modifier = Modifier.heightIn(min = 34.dp),
                        ) {
                            Text("恢复 .fit", fontSize = 11.5.sp, fontWeight = FontWeight.Bold)
                        }
                    }
                }
            }

            if (!walRecoveryMessage.isNullOrBlank()) {
                Surface(
                    color = cs.okSoft,
                    shape = RoundedCornerShape(CycleStopRadii.sm),
                    border = BorderStroke(1.dp, cs.okDot.copy(alpha = 0.45f)),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text(
                        text = walRecoveryMessage,
                        color = cs.ok,
                        fontSize = 11.5.sp,
                        fontWeight = FontWeight.Medium,
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                    )
                }
            }

            when {
                isActivityActive -> {
                    EditorialKickerRow(
                        accentColor = cs.warnDot,
                        label = "训练进行中 · 基准 FTP $effectiveFtpWatts W",
                        onNavigateToCatalog = onNavigateToCatalog,
                    )
                    Text(
                        text = currentPagedSession?.title ?: "当前骑行会话进行中",
                        color = cs.ink,
                        fontSize = 33.sp,
                        fontWeight = FontWeight.Bold,
                        letterSpacing = (-0.8).sp,
                        lineHeight = 38.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Text(
                        text = "实时功率与记录已保持后台运行，可随时回到骑行座舱",
                        color = cs.ink2,
                        fontSize = 13.5.sp,
                        fontWeight = FontWeight.Medium,
                    )
                    Spacer(modifier = Modifier.height(4.dp))
                    TodayThreeButtonHub(
                        primaryLabel = "继续训练",
                        onPrimaryClick = onResumeActiveRide,
                        onExploreSegments = onOpenSegmentExplore,
                        onRevisit = onOpenRideAgain,
                    )
                }

                scenario == TodayScenarioState.SCHEDULED_PLANS -> {
                    HorizontalPager(
                        state = pagerState,
                        pageSpacing = 14.dp,
                        modifier = Modifier.fillMaxWidth(),
                    ) { page ->
                        val session = todaySessions[page]
                        val displayWorkout = remember(session, workouts, effectiveFtpWatts) {
                            TodayHomeModel.resolveDisplayWorkout(
                                session = session,
                                catalogWorkouts = workouts,
                                ftpWatts = effectiveFtpWatts,
                            )
                        }
                        val estAvgW = remember(displayWorkout, effectiveFtpWatts) {
                            LaunchPreparationMath.computeTargetAvgWatts(displayWorkout, effectiveFtpWatts, 100)
                        }
                        val pageOffset = abs(
                            (pagerState.currentPage - page) + pagerState.currentPageOffsetFraction,
                        ).coerceIn(0f, 1f)
                        val scale = 1f - 0.035f * pageOffset
                        val cardAlpha = 1f - 0.34f * pageOffset
                        val kickerText = if (todaySessions.size > 1) {
                            "${session.sourceLabel} · 第 ${page + 1}/${todaySessions.size} 节"
                        } else {
                            session.sourceLabel
                        }

                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .graphicsLayer {
                                    scaleX = scale
                                    scaleY = scale
                                    alpha = cardAlpha
                                },
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            EditorialKickerRow(
                                accentColor = cs.red,
                                label = kickerText,
                                onNavigateToCatalog = onNavigateToCatalog,
                            )

                            // Oversized Editorial Title directly on sunlit canvas
                            Text(
                                text = session.title,
                                color = cs.ink,
                                fontSize = 34.sp,
                                fontWeight = FontWeight.Bold,
                                letterSpacing = (-0.9).sp,
                                lineHeight = 40.sp,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )

                            // Bold primary metrics + subtle secondary metrics
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(12.dp),
                            ) {
                                Text(
                                    text = "${formatDurationCompactZh(displayWorkout.durationSeconds)} · 负荷 ${displayWorkout.estimatedLoadPoints}",
                                    style = tabularStyle(
                                        TextStyle(
                                            color = cs.ink,
                                            fontSize = 17.sp,
                                            fontWeight = FontWeight.Bold,
                                        ),
                                    ),
                                )
                                Text(
                                    text = "均功 ${estAvgW}W · ERG 控阻",
                                    style = tabularStyle(
                                        TextStyle(
                                            color = cs.ink2,
                                            fontSize = 13.5.sp,
                                            fontWeight = FontWeight.Medium,
                                        ),
                                    ),
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }

                            Spacer(modifier = Modifier.height(4.dp))

                            // Standalone Frosted Light-Glass Interactive Scrubbable Waveform Card
                            TodayGlassWaveformCard(
                                workout = displayWorkout,
                                effectiveFtpWatts = effectiveFtpWatts,
                                companionSceneId = companionSceneId,
                                companionSceneName = companionSceneName,
                                onOpenCompanionScenes = onOpenCompanionScenes,
                            )
                        }
                    }

                    // Multi-session pagination dots centered directly below waveform card
                    if (todaySessions.size > 1) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.Center,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            todaySessions.indices.forEach { idx ->
                                val active = idx == pagerState.currentPage
                                Box(
                                    modifier = Modifier
                                        .padding(horizontal = 3.dp)
                                        .size(width = if (active) 18.dp else 6.dp, height = 6.dp)
                                        .clip(CircleShape)
                                        .background(
                                            if (active) cs.red else cs.ink4.copy(alpha = 0.55f),
                                        )
                                        .clickable {
                                            coroutineScope.launch {
                                                pagerState.animateScrollToPage(idx)
                                            }
                                        },
                                )
                            }
                        }
                    }

                    // Floating 3-Button Hub directly below waveform card
                    TodayThreeButtonHub(
                        primaryLabel = "开始骑行",
                        onPrimaryClick = {
                            val session = currentPagedSession
                            if (session != null) {
                                onStartSessionLaunch(session, companionSceneId)
                            } else {
                                onStartFeatured3d()
                            }
                        },
                        onExploreSegments = onOpenSegmentExplore,
                        onRevisit = onOpenRideAgain,
                    )
                }

                scenario == TodayScenarioState.REST_DAY -> {
                    val tsbText = todaySnapshot?.formatTsbValue(asPercent = false) ?: "+7.4"
                    EditorialKickerRow(
                        accentColor = Color(0xFF22A86B),
                        label = currentPagedSession?.sourceLabel?.let { "$it · 恢复日" } ?: "今日计划 · 恢复日",
                        onNavigateToCatalog = onNavigateToCatalog,
                    )
                    Text(
                        text = "今日安排为恢复休息",
                        color = cs.ink,
                        fontSize = 33.sp,
                        fontWeight = FontWeight.Bold,
                        letterSpacing = (-0.8).sp,
                        lineHeight = 38.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        Text(
                            text = "计划 负荷 0",
                            style = tabularStyle(TextStyle(color = cs.ink, fontSize = 17.sp, fontWeight = FontWeight.Bold)),
                        )
                        Text(
                            text = "今日状态 $tsbText · ${todaySnapshot?.statusLabel ?: "恢复稳健"}",
                            style = tabularStyle(TextStyle(color = cs.ink2, fontSize = 13.5.sp, fontWeight = FontWeight.Medium)),
                        )
                    }

                    TodayRestWellnessGlassCard(todaySnapshot = todaySnapshot)

                    TodayThreeButtonHub(
                        primaryLabel = "开始骑行",
                        onPrimaryClick = {
                            val rec = recommendedWorkout
                            if (rec != null) onStartWorkoutLaunch(rec, companionSceneId) else onStartFeatured3d()
                        },
                        onExploreSegments = onOpenSegmentExplore,
                        onRevisit = onOpenRideAgain,
                    )
                }

                scenario == TodayScenarioState.POST_RIDE_COMPLETED -> {
                    val doneTitle = latestRide?.title ?: (todaySessions.firstOrNull()?.title ?: "今日训练已达标")
                    EditorialKickerRow(
                        accentColor = cs.okDot,
                        label = if (hasPendingUploadRide) {
                            "刚完赛 · $pendingUploadCount 条待上传 · ${companionSceneName}伴骑"
                        } else {
                            "今日排课已全部完成 ✓"
                        },
                        onNavigateToCatalog = onNavigateToCatalog,
                    )
                    Text(
                        text = doneTitle,
                        color = cs.ink,
                        fontSize = 33.sp,
                        fontWeight = FontWeight.Bold,
                        letterSpacing = (-0.8).sp,
                        lineHeight = 38.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    TodayPostRideGlassCard(
                        latestRide = latestRide,
                        todaySnapshot = todaySnapshot,
                        hasPendingUploadRide = hasPendingUploadRide,
                        pendingUploadCount = pendingUploadCount,
                    )
                    if (hasPendingUploadRide) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Button(
                                onClick = onUploadLatestPendingRide,
                                colors = ButtonDefaults.buttonColors(containerColor = cs.red, contentColor = cs.redInk),
                                shape = RoundedCornerShape(14.dp),
                                contentPadding = PaddingValues(horizontal = 20.dp, vertical = 12.dp),
                                modifier = Modifier
                                    .height(50.dp)
                                    .widthIn(min = 148.dp),
                            ) {
                                Text("上传至云端", fontSize = 14.5.sp, fontWeight = FontWeight.Bold, maxLines = 1)
                            }
                            TodaySecondaryGlassButton(
                                label = "查看活动复盘",
                                icon = WorkbenchIcons.ChannelActivities,
                                onClick = onOpenRecentReview,
                            )
                            TodaySecondaryGlassButton(
                                label = "再次重温",
                                icon = WorkbenchIcons.Refresh,
                                onClick = onOpenRideAgain,
                            )
                        }
                    } else {
                        TodayThreeButtonHub(
                            primaryLabel = "开始骑行",
                            onPrimaryClick = {
                                val rec = recommendedWorkout
                                if (rec != null) onStartWorkoutLaunch(rec, companionSceneId) else onStartFeatured3d()
                            },
                            onExploreSegments = onOpenSegmentExplore,
                            onRevisit = onOpenRideAgain,
                        )
                    }
                }

                else -> {
                    // UNSCHEDULED_FREE / OFFLINE_OR_GUEST: Open sunlit editorial decision cards (zero dark box)
                    val tsbText = todaySnapshot?.formatTsbValue(asPercent = false)
                    val kickerLabel = when {
                        !isOnline -> "离线模式 · 本地课程与赛段全量就绪"
                        !isAuthenticated -> "访客模式 · 登录即可同步云端排期"
                        tsbText != null && tsbText != "—" -> "今日未排课 · ${todaySnapshot.statusLabel} $tsbText"
                        else -> "今日未排课 · 自由训练就绪"
                    }
                    EditorialKickerRow(
                        accentColor = cs.red,
                        label = kickerLabel,
                        onNavigateToCatalog = onNavigateToCatalog,
                    )
                    Text(
                        text = "今天想怎么骑？",
                        color = cs.ink,
                        fontSize = 33.sp,
                        fontWeight = FontWeight.Bold,
                        letterSpacing = (-0.8).sp,
                        lineHeight = 38.sp,
                        maxLines = 1,
                    )

                    TodayUnplannedDecisionCards(
                        recommendedWorkout = recommendedWorkout,
                        effectiveFtpWatts = effectiveFtpWatts,
                        quickFeatured = quickFeatured,
                        quickClimb = quickClimb,
                        onSelectWorkout = { wk -> onStartWorkoutLaunch(wk, companionSceneId) },
                        onSelectSegment = onStartSegmentLaunch,
                    )

                    TodayThreeButtonHub(
                        primaryLabel = "开始骑行",
                        onPrimaryClick = {
                            val rec = recommendedWorkout
                            if (rec != null) onStartWorkoutLaunch(rec, companionSceneId) else onStartFeatured3d()
                        },
                        onExploreSegments = onOpenSegmentExplore,
                        onRevisit = onOpenRideAgain,
                    )
                }
            }
        }

        // Layer 4: Bottom Floating 7-Day Frosted Schedule Anchor Strip (Right clearance for D1 fan)
        Surface(
            color = cs.cardGlass,
            shape = RoundedCornerShape(15.dp),
            border = BorderStroke(1.dp, cs.border),
            shadowElevation = 6.dp,
            modifier = Modifier
                .align(Alignment.BottomStart)
                .fillMaxWidth()
                .padding(start = 28.dp, end = 88.dp, bottom = 12.dp)
                .height(68.dp),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(horizontal = 6.dp, vertical = 5.dp),
                horizontalArrangement = Arrangement.spacedBy(5.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                sevenDayStrip.forEach { day ->
                    val cellBg = when {
                        day.isToday -> cs.card
                        day.plannedCount > 0 -> cs.card.copy(alpha = 0.56f)
                        else -> Color.Transparent
                    }
                    val cellBorder = if (day.isToday) cs.redBorder else Color.Transparent
                    val dateHeadLeft = if (day.isToday) "今日" else "${day.month}/${day.dayOfMonth}"
                    val weekdayRight = if (day.isToday) {
                        when (today.dayOfWeek) {
                            DayOfWeek.MONDAY -> "周一"
                            DayOfWeek.TUESDAY -> "周二"
                            DayOfWeek.WEDNESDAY -> "周三"
                            DayOfWeek.THURSDAY -> "周四"
                            DayOfWeek.FRIDAY -> "周五"
                            DayOfWeek.SATURDAY -> "周六"
                            DayOfWeek.SUNDAY -> "周日"
                        }
                    } else {
                        day.weekdayLabelZh
                    }
                    val titleLine = when {
                        day.isRestDay -> "恢复休息"
                        !day.primaryTitle.isNullOrBlank() -> day.primaryTitle
                        else -> "未排课"
                    }
                    val subLine = when {
                        day.allCompleted -> "✓ 负荷 ${day.totalLoad}"
                        day.plannedCount > 0 && day.isToday && day.primaryDurationMinutes > 0 ->
                            "${day.primaryDurationMinutes}分 · 负荷 ${day.totalLoad}"
                        day.plannedCount > 0 -> "负荷 ${day.totalLoad}"
                        day.isRestDay -> "负荷 0"
                        else -> "自由"
                    }

                    Column(
                        modifier = Modifier
                            .weight(1f)
                            .fillMaxHeight()
                            .clip(RoundedCornerShape(10.dp))
                            .background(cellBg)
                            .border(1.dp, cellBorder, RoundedCornerShape(10.dp))
                            .clickable { onOpenCalendarForDate(day.dayIso) }
                            .padding(horizontal = 8.dp, vertical = 5.dp),
                        verticalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = dateHeadLeft,
                                style = tabularStyle(
                                    TextStyle(
                                        color = if (day.isToday) cs.red else cs.ink3,
                                        fontSize = 10.sp,
                                        fontWeight = FontWeight.Bold,
                                    ),
                                ),
                                maxLines = 1,
                            )
                            Text(
                                text = weekdayRight,
                                color = if (day.isToday) cs.red else cs.ink3,
                                fontSize = 10.sp,
                                fontWeight = if (day.isToday) FontWeight.Bold else FontWeight.Medium,
                                maxLines = 1,
                            )
                        }
                        Text(
                            text = titleLine,
                            color = if (day.plannedCount > 0 || day.isRestDay) cs.ink else cs.ink3,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.Bold,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Text(
                            text = subLine,
                            style = tabularStyle(
                                TextStyle(
                                    color = when {
                                        day.allCompleted -> cs.ok
                                        day.plannedCount > 0 -> cs.ink2
                                        else -> cs.ink4
                                    },
                                    fontSize = 10.sp,
                                    fontWeight = if (day.plannedCount > 0) FontWeight.SemiBold else FontWeight.Medium,
                                ),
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

@Composable
private fun EditorialKickerRow(
    accentColor: Color,
    label: String,
    onNavigateToCatalog: () -> Unit,
) {
    val cs = CycleStopTheme.colors
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Row(
            modifier = Modifier.weight(1f),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Box(
                modifier = Modifier
                    .size(width = 16.dp, height = 2.dp)
                    .background(accentColor, RoundedCornerShape(2.dp)),
            )
            Text(
                text = label,
                color = cs.ink2,
                fontSize = 13.sp,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        Spacer(modifier = Modifier.width(8.dp))
        Text(
            text = "全部课程 ↗",
            color = cs.ink2,
            fontSize = 12.5.sp,
            fontWeight = FontWeight.Medium,
            modifier = Modifier
                .clip(RoundedCornerShape(CycleStopRadii.xs))
                .clickable(onClick = onNavigateToCatalog)
                .padding(horizontal = 6.dp, vertical = 2.dp),
        )
    }
}

@Composable
private fun TodayGlassWaveformCard(
    workout: CatalogWorkout,
    effectiveFtpWatts: Int,
    companionSceneId: String,
    companionSceneName: String,
    onOpenCompanionScenes: () -> Unit,
) {
    val cs = CycleStopTheme.colors
    val steps = workout.steps
    val totalMin = (workout.durationSeconds / 60).coerceAtLeast(1)
    val midMin = (totalMin / 2).coerceAtLeast(1)
    val defaultZoneColor = CycleStopZones.zoneForId(workout.primaryZone).color
    val defaultZoneTitle = TodayHomeModel.zoneLabelZh(workout.primaryZone)

    var scrubFraction by remember(workout.id) { mutableStateOf<Float?>(null) }
    var scrubbedStepIdx by remember(workout.id) { mutableStateOf<Int?>(null) }

    val scrubbedStep: CatalogWorkoutStep? = scrubbedStepIdx?.let { steps.getOrNull(it) }
    val activeReadoutDotColor: Color
    val activeReadoutText: String
    if (scrubbedStep != null) {
        val ratio = when {
            scrubbedStep.rampStartFraction != null && scrubbedStep.rampEndFraction != null ->
                (scrubbedStep.rampStartFraction + scrubbedStep.rampEndFraction) / 2.0
            scrubbedStep.targetPowerFraction > 0.0 -> scrubbedStep.targetPowerFraction
            else -> 0.52
        }
        val zId = TodayHomeModel.zoneIdForRatio(ratio)
        activeReadoutDotColor = CycleStopZones.zoneForId(zId).color
        val watts = (ratio * effectiveFtpWatts).roundToInt()
        val pct = (ratio * 100.0).roundToInt()
        val cad = scrubbedStep.cadenceMinRpm?.let { mn ->
            val mx = scrubbedStep.cadenceMaxRpm ?: mn
            if (mx > mn) "$mn–$mx rpm" else "$mn rpm"
        } ?: "${TodayHomeModel.defaultCadenceForZone(zId)} rpm"
        val stepMins = (scrubbedStep.durationSeconds / 60).coerceAtLeast(1)
        activeReadoutText = "${scrubbedStep.name} · ${watts}W ($pct%) · $cad · ${stepMins}分"
    } else {
        activeReadoutDotColor = defaultZoneColor
        activeReadoutText = "$defaultZoneTitle · 滑动查看各段功率与踏频"
    }

    Surface(
        color = cs.cardGlass,
        shape = RoundedCornerShape(16.dp),
        border = BorderStroke(1.dp, if (cs.isDark) cs.borderStrong else cs.border),
        shadowElevation = 5.dp,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 14.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(9.dp),
        ) {
            // Top Meta Row: Left interactive readout pill + Right circular scene selector pill
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Surface(
                    color = cs.card,
                    shape = RoundedCornerShape(CycleStopRadii.pill),
                    border = BorderStroke(1.dp, cs.border),
                    shadowElevation = 2.dp,
                    modifier = Modifier.weight(1f, fill = false),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(7.dp),
                    ) {
                        Box(
                            modifier = Modifier
                                .size(7.dp)
                                .background(activeReadoutDotColor, CircleShape),
                        )
                        Text(
                            text = activeReadoutText,
                            style = tabularStyle(
                                TextStyle(
                                    color = cs.ink,
                                    fontSize = 11.5.sp,
                                    fontWeight = FontWeight.SemiBold,
                                ),
                            ),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }

                Spacer(modifier = Modifier.width(8.dp))

                // Embedded 28dp circular-thumb companion scenery micro pill (`精选短坡 ∨`)
                Surface(
                    color = cs.card,
                    shape = RoundedCornerShape(CycleStopRadii.pill),
                    border = BorderStroke(1.dp, cs.borderStrong),
                    shadowElevation = 2.dp,
                    modifier = Modifier
                        .height(28.dp)
                        .clip(RoundedCornerShape(CycleStopRadii.pill))
                        .clickable(onClick = onOpenCompanionScenes),
                ) {
                    Row(
                        modifier = Modifier.padding(start = 3.dp, end = 9.dp, top = 2.dp, bottom = 2.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        DesignV2AssetImage(
                            assetPath = SceneVisualRegistry.resolvePackAwareSceneArtPath(companionSceneId),
                            contentDescription = companionSceneName,
                            contentScale = ContentScale.Crop,
                            maxDimensionPx = 96,
                            modifier = Modifier
                                .size(22.dp)
                                .clip(CircleShape)
                                .border(1.dp, cs.border, CircleShape),
                        )
                        Text(
                            text = companionSceneName,
                            color = cs.ink,
                            fontSize = 11.5.sp,
                            fontWeight = FontWeight.SemiBold,
                            maxLines = 1,
                        )
                        WorkbenchIcon(
                            imageVector = WorkbenchIcons.ChevronDown,
                            size = 11.dp,
                            tint = cs.ink2,
                        )
                    }
                }
            }

            // Interactive Scrubbable Rounded-Top 7-Zone Power Bar Canvas
            TodayScrubbableWaveformCanvas(
                steps = steps,
                scrubFraction = scrubFraction,
                activeStepIdx = scrubbedStepIdx,
                onScrub = { frac, idx ->
                    scrubFraction = frac
                    scrubbedStepIdx = idx
                },
                onScrubEnd = {
                    scrubFraction = null
                    scrubbedStepIdx = null
                },
                modifier = Modifier
                    .fillMaxWidth()
                    .height(74.dp),
            )

            // Time Axis: 0m · mid · total
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text(
                    text = "0m",
                    style = tabularStyle(TextStyle(color = cs.ink3, fontSize = 10.5.sp, fontWeight = FontWeight.Medium)),
                )
                Text(
                    text = "${midMin}m",
                    style = tabularStyle(TextStyle(color = cs.ink3, fontSize = 10.5.sp, fontWeight = FontWeight.Medium)),
                )
                Text(
                    text = "${totalMin}m",
                    style = tabularStyle(TextStyle(color = cs.ink3, fontSize = 10.5.sp, fontWeight = FontWeight.Medium)),
                )
            }
        }
    }
}

@Composable
private fun TodayScrubbableWaveformCanvas(
    steps: List<CatalogWorkoutStep>,
    scrubFraction: Float?,
    activeStepIdx: Int?,
    onScrub: (Float, Int) -> Unit,
    onScrubEnd: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val cs = CycleStopTheme.colors
    val totalSec = remember(steps) { steps.sumOf { it.durationSeconds.coerceAtLeast(1) }.coerceAtLeast(1) }

    fun resolveIndex(frac: Float): Int {
        if (steps.isEmpty()) return 0
        val targetSec = frac.coerceIn(0f, 1f) * totalSec
        var acc = 0f
        for (i in steps.indices) {
            acc += steps[i].durationSeconds.coerceAtLeast(1)
            if (targetSec <= acc || i == steps.lastIndex) return i
        }
        return steps.lastIndex
    }

    Canvas(
        modifier = modifier.pointerInput(steps) {
            awaitEachGesture {
                val down = awaitFirstDown(requireUnconsumed = false)
                val w = size.width.toFloat().coerceAtLeast(1f)
                val startFrac = (down.position.x / w).coerceIn(0f, 1f)
                onScrub(startFrac, resolveIndex(startFrac))
                down.consume()

                while (true) {
                    val event = awaitPointerEvent()
                    val change = event.changes.firstOrNull { it.id == down.id } ?: break
                    if (!change.pressed) {
                        change.consume()
                        break
                    }
                    val nextFrac = (change.position.x / w).coerceIn(0f, 1f)
                    onScrub(nextFrac, resolveIndex(nextFrac))
                    change.consume()
                }
                onScrubEnd()
            }
        },
    ) {
        val w = size.width
        val h = size.height
        if (w <= 0f || h <= 0f || steps.isEmpty()) return@Canvas

        val gapPx = 2.dp.toPx()
        val cornerPx = 3.5.dp.toPx()
        val maxRatio = maxOf(
            1.18,
            steps.maxOfOrNull {
                maxOf(it.targetPowerFraction, it.rampStartFraction ?: 0.0, it.rampEndFraction ?: 0.0)
            } ?: 1.05,
        )

        var cursorX = 0f
        steps.forEachIndexed { idx, st ->
            val segW = (st.durationSeconds.coerceAtLeast(1).toFloat() / totalSec.toFloat()) * w
            val drawW = (segW - gapPx).coerceAtLeast(2.dp.toPx())
            val meanRatio = when {
                st.rampStartFraction != null && st.rampEndFraction != null ->
                    (st.rampStartFraction + st.rampEndFraction) / 2.0
                st.targetPowerFraction > 0.0 -> st.targetPowerFraction
                else -> 0.50
            }
            val barH = ((meanRatio / maxRatio).toFloat().coerceIn(0.20f, 0.96f)) * h
            val color = CycleStopZones.zoneForId(TodayHomeModel.zoneIdForRatio(meanRatio)).color
            val alpha = when {
                activeStepIdx == null -> 1f
                activeStepIdx == idx -> 1f
                else -> 0.42f
            }

            drawRoundRect(
                color = color.copy(alpha = alpha),
                topLeft = Offset(cursorX, h - barH),
                size = Size(drawW, barH),
                cornerRadius = CornerRadius(cornerPx, cornerPx),
            )
            cursorX += segW
        }

        // Scrubbing cursor line + top crimson dot
        if (scrubFraction != null) {
            val cx = scrubFraction.coerceIn(0f, 1f) * w
            drawLine(
                color = cs.red,
                start = Offset(cx, 0f),
                end = Offset(cx, h),
                strokeWidth = 2.dp.toPx(),
            )
            drawCircle(
                color = cs.redSoft,
                radius = 7.dp.toPx(),
                center = Offset(cx, 3.dp.toPx()),
            )
            drawCircle(
                color = cs.red,
                radius = 3.5.dp.toPx(),
                center = Offset(cx, 3.dp.toPx()),
            )
        }
    }
}

@Composable
private fun TodayThreeButtonHub(
    primaryLabel: String,
    onPrimaryClick: () -> Unit,
    onExploreSegments: () -> Unit,
    onRevisit: () -> Unit,
) {
    val cs = CycleStopTheme.colors
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Button(
            onClick = onPrimaryClick,
            colors = ButtonDefaults.buttonColors(containerColor = cs.red, contentColor = cs.redInk),
            shape = RoundedCornerShape(14.dp),
            elevation = ButtonDefaults.buttonElevation(defaultElevation = 4.dp, pressedElevation = 1.dp),
            contentPadding = PaddingValues(horizontal = 24.dp, vertical = 12.dp),
            modifier = Modifier
                .height(50.dp)
                .widthIn(min = 152.dp),
        ) {
            WorkbenchIcon(WorkbenchIcons.Play, size = 14.dp, tint = cs.redInk)
            Spacer(modifier = Modifier.width(8.dp))
            Text(
                text = primaryLabel,
                fontSize = 15.5.sp,
                fontWeight = FontWeight.Bold,
                maxLines = 1,
            )
        }

        TodaySecondaryGlassButton(
            label = "赛段探索",
            icon = WorkbenchIcons.ChannelSegments,
            onClick = onExploreSegments,
        )

        TodaySecondaryGlassButton(
            label = "再次重温",
            icon = WorkbenchIcons.Refresh,
            onClick = onRevisit,
        )
    }
}

@Composable
private fun TodaySecondaryGlassButton(
    label: String,
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    onClick: () -> Unit,
) {
    val cs = CycleStopTheme.colors
    Surface(
        color = cs.cardGlass,
        shape = RoundedCornerShape(13.dp),
        border = BorderStroke(1.dp, cs.borderStrong),
        shadowElevation = 3.dp,
        modifier = Modifier
            .height(48.dp)
            .clip(RoundedCornerShape(13.dp))
            .clickable(onClick = onClick),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 15.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            WorkbenchIcon(imageVector = icon, size = 15.dp, tint = cs.ink)
            Text(
                text = label,
                color = cs.ink,
                fontSize = 13.5.sp,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
            )
        }
    }
}

@Composable
private fun TodayRestWellnessGlassCard(todaySnapshot: TodayStatusSnapshot?) {
    val cs = CycleStopTheme.colors
    val hrv = todaySnapshot?.hrv ?: WellnessBaselineMetric()
    val rhr = todaySnapshot?.rhr ?: WellnessBaselineMetric()
    Surface(
        color = cs.cardGlass,
        shape = RoundedCornerShape(16.dp),
        border = BorderStroke(1.dp, cs.border),
        shadowElevation = 5.dp,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(
            modifier = Modifier.padding(horizontal = 16.dp, vertical = 14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text(
                text = todaySnapshot?.recoveryAdvice
                    ?: "让肌肉与神经系统充分超量恢复；若体感轻松，也可随时进入低强度恢复骑或风景赛段。",
                color = cs.ink2,
                fontSize = 12.5.sp,
                lineHeight = 18.sp,
            )
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(16.dp),
            ) {
                Text(
                    text = "今日状态 ${todaySnapshot?.formatTsbValue(false) ?: "—"}",
                    style = tabularStyle(TextStyle(color = cs.ink, fontSize = 12.sp, fontWeight = FontWeight.Bold)),
                )
                Text(
                    text = "夜间 HRV ${hrv.todayValue?.roundToInt()?.let { "$it ms" } ?: "—"}",
                    style = tabularStyle(TextStyle(color = cs.ink2, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)),
                )
                Text(
                    text = "静息心率 ${rhr.todayValue?.roundToInt()?.let { "$it bpm" } ?: "—"}",
                    style = tabularStyle(TextStyle(color = cs.ink2, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)),
                )
            }
        }
    }
}

@Composable
private fun TodayPostRideGlassCard(
    latestRide: LocalRideRecord?,
    todaySnapshot: TodayStatusSnapshot?,
    hasPendingUploadRide: Boolean,
    pendingUploadCount: Int,
) {
    val cs = CycleStopTheme.colors
    Surface(
        color = cs.cardGlass,
        shape = RoundedCornerShape(16.dp),
        border = BorderStroke(1.dp, cs.border),
        shadowElevation = 5.dp,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(
            modifier = Modifier.padding(horizontal = 16.dp, vertical = 14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                PostRideKpiCell(
                    label = "总时长",
                    value = latestRide?.let { formatDurationCompactZh(it.durationSeconds) } ?: "—",
                    modifier = Modifier.weight(1f),
                )
                PostRideKpiCell(
                    label = "平均功率",
                    value = latestRide?.avgPowerW?.takeIf { it > 0 }?.let { "$it W" } ?: "—",
                    modifier = Modifier.weight(1f),
                )
                PostRideKpiCell(
                    label = "训练量",
                    value = "负荷 ${latestRide?.loadPoints ?: (todaySnapshot?.todayRiddenLoad ?: 0)}",
                    modifier = Modifier.weight(1f),
                )
            }
            Surface(
                color = if (hasPendingUploadRide) cs.warnSoft else cs.okSoft,
                shape = RoundedCornerShape(10.dp),
                border = BorderStroke(
                    1.dp,
                    if (hasPendingUploadRide) cs.warnDot.copy(alpha = 0.36f) else cs.okDot.copy(alpha = 0.36f),
                ),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 12.dp, vertical = 8.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = if (hasPendingUploadRide) "仅保存本机 · 未自动上传" else "今日训练记录已完成同步",
                        color = if (hasPendingUploadRide) cs.warn else cs.ok,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                    Text(
                        text = if (hasPendingUploadRide) "$pendingUploadCount 条待确认" else "已同步",
                        color = if (hasPendingUploadRide) cs.warn else cs.ok,
                        fontSize = 11.5.sp,
                        fontWeight = FontWeight.Bold,
                    )
                }
            }
        }
    }
}

@Composable
private fun PostRideKpiCell(
    label: String,
    value: String,
    modifier: Modifier = Modifier,
) {
    val cs = CycleStopTheme.colors
    Surface(
        color = cs.subtle,
        shape = RoundedCornerShape(10.dp),
        border = BorderStroke(1.dp, cs.border),
        modifier = modifier,
    ) {
        Column(
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Text(label, color = cs.ink3, fontSize = 10.5.sp, fontWeight = FontWeight.SemiBold)
            Text(
                text = value,
                style = tabularStyle(TextStyle(color = cs.ink, fontSize = 15.sp, fontWeight = FontWeight.Bold)),
                maxLines = 1,
            )
        }
    }
}

@Composable
private fun TodayUnplannedDecisionCards(
    recommendedWorkout: CatalogWorkout?,
    effectiveFtpWatts: Int,
    quickFeatured: SceneGroup?,
    quickClimb: SceneGroup?,
    onSelectWorkout: (CatalogWorkout) -> Unit,
    onSelectSegment: (SceneGroup) -> Unit,
) {
    val cs = CycleStopTheme.colors
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        if (recommendedWorkout != null) {
            val mins = (recommendedWorkout.durationSeconds / 60).coerceAtLeast(1)
            val avgW = LaunchPreparationMath.computeTargetAvgWatts(recommendedWorkout, effectiveFtpWatts, 100)
            Surface(
                color = cs.cardGlass,
                shape = RoundedCornerShape(14.dp),
                border = BorderStroke(1.dp, cs.border),
                shadowElevation = 4.dp,
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(14.dp))
                    .clickable { onSelectWorkout(recommendedWorkout) },
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 14.dp, vertical = 12.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(
                        modifier = Modifier.weight(1f),
                        verticalArrangement = Arrangement.spacedBy(3.dp),
                    ) {
                        Text(
                            text = "精选课 · 今日无排课",
                            color = cs.red,
                            fontSize = 10.5.sp,
                            fontWeight = FontWeight.Bold,
                        )
                        Text(
                            text = recommendedWorkout.title,
                            color = cs.ink,
                            fontSize = 15.5.sp,
                            fontWeight = FontWeight.Bold,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Text(
                            text = "$mins 分 · 负荷 ${recommendedWorkout.estimatedLoadPoints} · 均功 ${avgW}W",
                            style = tabularStyle(TextStyle(color = cs.ink2, fontSize = 12.sp)),
                        )
                    }
                    Spacer(modifier = Modifier.width(12.dp))
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(8.dp))
                            .background(cs.subtle)
                            .padding(horizontal = 8.dp, vertical = 6.dp),
                    ) {
                        MiniWorkoutZoneBarStrip(
                            steps = recommendedWorkout.steps,
                            modifier = Modifier.size(width = 76.dp, height = 24.dp),
                        )
                    }
                }
            }
        }

        if (quickFeatured != null || quickClimb != null) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(9.dp),
            ) {
                quickFeatured?.let { g ->
                    QuickSegmentDecisionCard(
                        tag = "挑战赛段",
                        group = g,
                        onClick = { onSelectSegment(g) },
                        modifier = Modifier.weight(1f),
                    )
                }
                quickClimb?.let { g ->
                    QuickSegmentDecisionCard(
                        tag = "经典名山",
                        group = g,
                        onClick = { onSelectSegment(g) },
                        modifier = Modifier.weight(1f),
                    )
                }
            }
        }
    }
}

@Composable
private fun QuickSegmentDecisionCard(
    tag: String,
    group: SceneGroup,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val cs = CycleStopTheme.colors
    val seg = group.defaultSegment
    val km = String.format(Locale.US, "%.1f km", seg.distanceMeters / 1000.0)
    val avg = String.format(Locale.US, "%.1f%%", seg.avgGradePct)
    Box(
        modifier = modifier
            .height(84.dp)
            .clip(RoundedCornerShape(14.dp))
            .background(cs.anchor)
            .border(1.dp, cs.borderStrong, RoundedCornerShape(14.dp))
            .clickable(onClick = onClick),
    ) {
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
                        0f to Color(0x1A0F1218),
                        1f to Color(0xCC0F1218),
                    ),
                ),
        )
        Column(
            modifier = Modifier
                .align(Alignment.BottomStart)
                .padding(horizontal = 11.dp, vertical = 9.dp),
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Text(tag, color = Color.White.copy(alpha = 0.85f), fontSize = 10.sp, fontWeight = FontWeight.SemiBold)
            Text(
                text = group.fullName,
                color = Color.White,
                fontSize = 13.5.sp,
                fontWeight = FontWeight.Bold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                text = "$km · 均坡 $avg",
                style = tabularStyle(TextStyle(color = Color.White.copy(alpha = 0.88f), fontSize = 11.sp)),
            )
        }
    }
}
