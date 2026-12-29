package cn.cyclestop.cyclekit.ui.plaza

import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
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
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.IconButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.zIndex
import cn.cyclestop.cyclekit.catalog.CatalogWorkout
import cn.cyclestop.cyclekit.ui.components.WorkbenchIcon
import cn.cyclestop.cyclekit.ui.components.WorkbenchIcons
import cn.cyclestop.cyclekit.ui.components.WorkoutThumbnailCanvas
import cn.cyclestop.cyclekit.ui.theme.CycleStopRadii
import cn.cyclestop.cyclekit.ui.theme.CycleStopTheme
import cn.cyclestop.cyclekit.ui.theme.tabularStyle

/**
 * Layer 2 Theme / Collection drill-in view ported 1:1 from Desktop `CoursePlazaLayer2.tsx`:
 * - Left column (~268dp): Back-to-plaza anchor card + overlapping V1–V5 Pocket Deck
 *   (tap to draw a card forward & reveal full profile + launch CTA; tap again or tap launch to open LaunchModal).
 * - Right column: Chapter filter pills + adaptive 2/3-column chapter workout grid.
 */
@Composable
fun CoursePlazaLayer2(
    item: PlazaDeckItem,
    kind: PlazaDeckKind,
    workouts: List<PlazaWorkout>,
    activeWorkoutId: String?,
    favoriteIds: Set<String>,
    completedCounts: Map<String, Int>,
    onBack: () -> Unit,
    onSelectWorkout: (CatalogWorkout) -> Unit,
    onToggleFavorite: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val cs = CycleStopTheme.colors
    var activeGroup by remember(item.id, kind) { mutableStateOf("ALL") }
    var drawnIdx by remember(item.id, kind) { mutableIntStateOf(-1) }

    val allWorkouts = remember(workouts, item.id, kind) {
        CoursePlazaModel.getWorkoutsForDeck(workouts, item.id, kind)
    }
    val ladderResult = remember(item.id, kind, allWorkouts) {
        CoursePlazaModel.getLadderWorkouts(item, kind, allWorkouts)
    }
    val ladder = ladderResult.ladder
    val isRealLadder = ladderResult.isRealLadder

    LaunchedEffect(activeWorkoutId, ladder) {
        if (activeWorkoutId != null) {
            val idx = ladder.indexOfFirst { it.id == activeWorkoutId }
            if (idx >= 0) drawnIdx = idx
        }
    }

    val rightPool = remember(allWorkouts, isRealLadder, ladder) {
        if (!isRealLadder) {
            allWorkouts
        } else {
            val ladderIds = ladder.map { it.id }.toSet()
            allWorkouts.filterNot { ladderIds.contains(it.id) }
        }
    }

    val chapters = remember(item.id, kind, rightPool) {
        CoursePlazaModel.getChapterGroups(item, kind, rightPool)
    }

    LaunchedEffect(chapters) {
        if (activeGroup != "ALL" && chapters.none { it.name == activeGroup }) {
            activeGroup = "ALL"
        }
    }

    val visibleChapters = remember(activeGroup, chapters) {
        if (activeGroup == "ALL") chapters else chapters.filter { it.name == activeGroup }
    }

    val doneCount = remember(ladder, completedCounts) {
        ladder.count { (completedCounts[it.id] ?: 0) > 0 }
    }

    val anchorSteps = remember(item.id, item.repSteps) {
        item.repSteps.mapIndexed { idx, s -> s.toWorkoutProfileStep(idx) }
    }

    Row(
        modifier = modifier
            .fillMaxSize()
            .background(cs.bg),
    ) {
        // Left Column: Anchor Card + V1-V5 Pocket Deck
        Column(
            modifier = Modifier
                .width(268.dp)
                .fillMaxHeight()
                .background(cs.topbar)
                .padding(horizontal = 12.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            // Top Anchor Card ("<- 广场")
            Surface(
                color = cs.anchor,
                shape = RoundedCornerShape(14.dp),
                border = BorderStroke(1.dp, cs.anchorLine),
                shadowElevation = 4.dp,
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(14.dp))
                    .clickable(onClick = onBack),
            ) {
                Box(modifier = Modifier.fillMaxWidth()) {
                    // Left 4dp theme accent bar
                    Box(
                        modifier = Modifier
                            .align(Alignment.CenterStart)
                            .width(4.dp)
                            .height(82.dp)
                            .background(item.accentColor),
                    )
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(start = 14.dp, end = 12.dp, top = 10.dp, bottom = 10.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Surface(
                                color = Color.White.copy(alpha = 0.12f),
                                shape = RoundedCornerShape(6.dp),
                            ) {
                                Text(
                                    text = "← 广场",
                                    color = cs.anchorInk,
                                    fontSize = 11.sp,
                                    fontWeight = FontWeight.ExtraBold,
                                    modifier = Modifier.padding(horizontal = 7.dp, vertical = 3.dp),
                                )
                            }
                            Text(
                                text = "${allWorkouts.size} 节",
                                style = tabularStyle(
                                    TextStyle(
                                        color = cs.anchorMuted,
                                        fontSize = 11.sp,
                                        fontWeight = FontWeight.Bold,
                                    ),
                                ),
                            )
                        }
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = item.name,
                                color = cs.anchorInk,
                                fontSize = 17.sp,
                                fontWeight = FontWeight.ExtraBold,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f),
                            )
                            Spacer(modifier = Modifier.width(8.dp))
                            WorkoutThumbnailCanvas(
                                steps = anchorSteps,
                                modifier = Modifier
                                    .width(78.dp)
                                    .height(26.dp),
                            )
                        }
                    }
                }
            }

            // Pocket Deck Header
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 4.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = CoursePlazaModel.getSeriesHeading(item),
                    color = cs.ink2,
                    fontSize = 11.5.sp,
                    fontWeight = FontWeight.ExtraBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                Spacer(modifier = Modifier.width(6.dp))
                Text(
                    text = "$doneCount / ${ladder.size}",
                    style = tabularStyle(
                        TextStyle(
                            color = cs.ink2,
                            fontSize = 11.5.sp,
                            fontWeight = FontWeight.ExtraBold,
                        ),
                    ),
                )
            }

            // Pocket Deck Tray (Overlapping V1–V5 Stack with top/bottom anti-clip budget for 960x640dp)
            BoxWithConstraints(
                modifier = Modifier
                    .fillMaxWidth()
                    .weight(1f)
                    .clip(RoundedCornerShape(15.dp))
                    .background(cs.stage)
                    .border(1.dp, cs.border.copy(alpha = 0.7f), RoundedCornerShape(15.dp))
                    .padding(start = 8.dp, end = 8.dp, top = 14.dp, bottom = 12.dp),
            ) {
                if (ladder.isEmpty()) {
                    Box(
                        modifier = Modifier.fillMaxSize(),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(
                            text = "暂无精选阶梯课程",
                            color = cs.ink3,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                } else {
                    val density = LocalDensity.current
                    val availableH = maxHeight
                    val cardHeight = 114.dp
                    val drawLift = 8.dp
                    val extraPush = 44.dp
                    val scaleBottomMargin = 4.dp
                    val hasLowerPushedCard = drawnIdx in 0 until ladder.lastIndex
                    val activeExtraPush = if (hasLowerPushedCard) extraPush else 0.dp
                    val basePitch = if (ladder.size > 1) {
                        val budget = (availableH - cardHeight - activeExtraPush - scaleBottomMargin)
                            .coerceAtLeast(24.dp * (ladder.size - 1))
                        (budget / (ladder.size - 1)).coerceIn(24.dp, 50.dp)
                    } else {
                        48.dp
                    }

                    ladder.forEachIndexed { idx, workout ->
                        val isDrawn = idx == drawnIdx
                        val isBottom = idx == ladder.lastIndex
                        val isDimmed = drawnIdx >= 0 && !isDrawn
                        val done = (completedCounts[workout.id] ?: 0) > 0
                        val tierLabel = CoursePlazaModel.getPocketTierLabel(item, isRealLadder, workout, idx)
                        val tierColor = CoursePlazaModel.zoneColorForRatio(workout.intensityFactor)

                        val targetY = (basePitch * idx) +
                            when {
                                isDrawn -> -drawLift
                                drawnIdx >= 0 && idx > drawnIdx -> extraPush
                                else -> 0.dp
                            }
                        val targetX = if (isDrawn) 10.dp else 0.dp
                        val targetScale = when {
                            isDrawn -> 1.03f
                            drawnIdx >= 0 && idx < drawnIdx -> 0.985f
                            else -> 1f
                        }
                        val targetRotY = if (isDrawn) -4.5f else 0f
                        val targetAlpha = if (isDimmed) 0.68f else 1f

                        val animY by animateDpAsState(
                            targetValue = targetY,
                            animationSpec = spring(
                                dampingRatio = Spring.DampingRatioLowBouncy,
                                stiffness = Spring.StiffnessMediumLow,
                            ),
                            label = "pocketY_$idx",
                        )
                        val animX by animateDpAsState(
                            targetValue = targetX,
                            animationSpec = spring(
                                dampingRatio = Spring.DampingRatioLowBouncy,
                                stiffness = Spring.StiffnessMediumLow,
                            ),
                            label = "pocketX_$idx",
                        )
                        val animScale by animateFloatAsState(
                            targetValue = targetScale,
                            animationSpec = spring(
                                dampingRatio = Spring.DampingRatioNoBouncy,
                                stiffness = Spring.StiffnessMedium,
                            ),
                            label = "pocketScale_$idx",
                        )
                        val animRotY by animateFloatAsState(
                            targetValue = targetRotY,
                            animationSpec = spring(
                                dampingRatio = Spring.DampingRatioNoBouncy,
                                stiffness = Spring.StiffnessMedium,
                            ),
                            label = "pocketRotY_$idx",
                        )
                        val animAlpha by animateFloatAsState(
                            targetValue = targetAlpha,
                            label = "pocketAlpha_$idx",
                        )

                        val steps = remember(workout.id) {
                            workout.steps.mapIndexed { sIdx, s -> s.toWorkoutProfileStep(sIdx) }
                        }

                        Surface(
                            color = cs.card,
                            shape = RoundedCornerShape(12.dp),
                            border = BorderStroke(
                                width = if (isDrawn) 1.5.dp else 1.dp,
                                color = if (isDrawn) cs.red else cs.borderStrong,
                            ),
                            shadowElevation = if (isDrawn) 12.dp else 3.dp,
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(cardHeight)
                                .zIndex(if (isDrawn) 40f else (idx + 2).toFloat())
                                .graphicsLayer {
                                    translationX = with(density) { animX.toPx() }
                                    translationY = with(density) { animY.toPx() }
                                    scaleX = animScale
                                    scaleY = animScale
                                    rotationY = animRotY
                                    alpha = animAlpha
                                    cameraDistance = 14f * density.density
                                }
                                .clip(RoundedCornerShape(12.dp))
                                .clickable {
                                    if (isDrawn) {
                                        onSelectWorkout(workout.raw)
                                    } else {
                                        drawnIdx = idx
                                    }
                                },
                        ) {
                            Column(modifier = Modifier.fillMaxSize()) {
                                // Top 3dp tier zone color strip
                                Box(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .height(3.dp)
                                        .background(tierColor),
                                )
                                Column(
                                    modifier = Modifier
                                        .fillMaxSize()
                                        .padding(horizontal = 10.dp, vertical = 7.dp),
                                    verticalArrangement = Arrangement.SpaceBetween,
                                ) {
                                    // Top row: tier badge + done check + duration/负荷
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        Surface(
                                            color = if (isDrawn) cs.red else cs.anchor,
                                            shape = RoundedCornerShape(6.dp),
                                        ) {
                                            Text(
                                                text = tierLabel,
                                                color = if (isDrawn) Color.White else cs.anchorInk,
                                                fontSize = 10.5.sp,
                                                fontWeight = FontWeight.ExtraBold,
                                                maxLines = 1,
                                                modifier = Modifier.padding(horizontal = 7.dp, vertical = 2.dp),
                                            )
                                        }
                                        Row(
                                            horizontalArrangement = Arrangement.spacedBy(4.dp),
                                            verticalAlignment = Alignment.CenterVertically,
                                        ) {
                                            if (done) {
                                                Box(
                                                    modifier = Modifier
                                                        .size(14.dp)
                                                        .clip(CircleShape)
                                                        .background(cs.okSoft),
                                                    contentAlignment = Alignment.Center,
                                                ) {
                                                    Text(
                                                        text = "✓",
                                                        color = cs.ok,
                                                        fontSize = 9.sp,
                                                        fontWeight = FontWeight.Black,
                                                    )
                                                }
                                            }
                                            Text(
                                                text = "${CoursePlazaModel.formatPlazaDuration(workout.durationSeconds)} · ${workout.loadPoints}",
                                                style = tabularStyle(
                                                    TextStyle(
                                                        color = cs.ink2,
                                                        fontSize = 10.5.sp,
                                                        fontWeight = FontWeight.Bold,
                                                    ),
                                                ),
                                            )
                                        }
                                    }

                                    // Reveal section: Title + Profile + Core Structure / Launch button
                                    val revealAlpha = if (isDrawn || isBottom) 1f else 0.62f
                                    Column(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .graphicsLayer { alpha = revealAlpha },
                                        verticalArrangement = Arrangement.spacedBy(5.dp),
                                    ) {
                                        Text(
                                            text = workout.displayName,
                                            color = cs.ink,
                                            fontSize = 12.sp,
                                            fontWeight = FontWeight.ExtraBold,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                        Row(
                                            modifier = Modifier.fillMaxWidth(),
                                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                                            verticalAlignment = Alignment.CenterVertically,
                                        ) {
                                            WorkoutThumbnailCanvas(
                                                steps = steps,
                                                modifier = Modifier
                                                    .weight(1f)
                                                    .height(30.dp),
                                            )
                                            if (isDrawn) {
                                                Surface(
                                                    color = cs.red,
                                                    shape = RoundedCornerShape(7.dp),
                                                    modifier = Modifier
                                                        .heightIn(min = 30.dp)
                                                        .clip(RoundedCornerShape(7.dp))
                                                        .clickable { onSelectWorkout(workout.raw) },
                                                ) {
                                                    Box(
                                                        modifier = Modifier.padding(horizontal = 9.dp, vertical = 5.dp),
                                                        contentAlignment = Alignment.Center,
                                                    ) {
                                                        Text(
                                                            text = "发车 ▶",
                                                            color = Color.White,
                                                            fontSize = 10.5.sp,
                                                            fontWeight = FontWeight.ExtraBold,
                                                        )
                                                    }
                                                }
                                            } else if (workout.coreStructure.isNotBlank()) {
                                                Surface(
                                                    color = cs.subtle,
                                                    shape = RoundedCornerShape(5.dp),
                                                ) {
                                                    Text(
                                                        text = workout.coreStructure,
                                                        color = cs.ink2,
                                                        fontSize = 10.sp,
                                                        fontWeight = FontWeight.Bold,
                                                        maxLines = 1,
                                                        modifier = Modifier.padding(horizontal = 6.dp, vertical = 3.dp),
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
            }
        }

        // Divider between Left Column & Right Chapter Wall
        Box(
            modifier = Modifier
                .width(1.dp)
                .fillMaxHeight()
                .background(cs.border),
        )

        // Right Column: Chapter Filter Chips + Grid
        Column(
            modifier = Modifier
                .weight(1f)
                .fillMaxHeight()
                .background(cs.bg),
        ) {
            // Chapter filter pills bar
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState())
                    .padding(horizontal = 16.dp, vertical = 10.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                ChapterFilterPill(
                    label = "全部",
                    count = rightPool.size,
                    selected = activeGroup == "ALL",
                    onClick = { activeGroup = "ALL" },
                )
                chapters.forEach { ch ->
                    ChapterFilterPill(
                        label = ch.name,
                        count = ch.workouts.size,
                        selected = activeGroup == ch.name,
                        onClick = { activeGroup = ch.name },
                    )
                }
            }
            HorizontalDivider(color = cs.border, thickness = 1.dp)

            if (visibleChapters.isEmpty()) {
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(24.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = if (allWorkouts.isEmpty()) {
                            "当前目录暂无此分类课程"
                        } else {
                            "全部课程已收录于左侧精选阶梯，点击左侧口袋叠牌即可抽牌发车"
                        },
                        color = cs.ink3,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
            } else {
                BoxWithConstraints(
                    modifier = Modifier
                        .fillMaxWidth()
                        .weight(1f),
                ) {
                    val cols = if (maxWidth >= 780.dp) 3 else 2
                    LazyVerticalGrid(
                        columns = GridCells.Fixed(cols),
                        modifier = Modifier.fillMaxSize(),
                        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 14.dp),
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        visibleChapters.forEach { chapter ->
                            item(
                                key = "chapter_head_${chapter.name}",
                                span = { GridItemSpan(maxLineSpan) },
                            ) {
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(top = 4.dp, bottom = 2.dp),
                                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(
                                        text = chapter.name,
                                        color = cs.ink,
                                        fontSize = 14.sp,
                                        fontWeight = FontWeight.ExtraBold,
                                    )
                                    Text(
                                        text = "${chapter.workouts.size}",
                                        style = tabularStyle(
                                            TextStyle(
                                                color = cs.ink3,
                                                fontSize = 11.5.sp,
                                                fontWeight = FontWeight.Bold,
                                            ),
                                        ),
                                    )
                                }
                            }
                            items(
                                items = chapter.workouts,
                                key = { "${chapter.name}_${it.id}" },
                            ) { workout ->
                                PlazaWorkoutCard(
                                    workout = workout,
                                    contextSectionId = if (kind == PlazaDeckKind.THEMES) item.id else null,
                                    selected = activeWorkoutId == workout.id,
                                    isFavorite = favoriteIds.contains(workout.id),
                                    completedCount = completedCounts[workout.id] ?: 0,
                                    onSelect = { onSelectWorkout(workout.raw) },
                                    onToggleFavorite = { onToggleFavorite(workout.id) },
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ChapterFilterPill(
    label: String,
    count: Int,
    selected: Boolean,
    onClick: () -> Unit,
) {
    val cs = CycleStopTheme.colors
    Surface(
        color = if (selected) cs.anchor else cs.card,
        shape = RoundedCornerShape(CycleStopRadii.pill),
        border = BorderStroke(1.dp, if (selected) cs.anchor else cs.border),
        modifier = Modifier
            .heightIn(min = 44.dp)
            .clip(RoundedCornerShape(CycleStopRadii.pill))
            .clickable(onClick = onClick),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 13.dp, vertical = 9.dp),
            horizontalArrangement = Arrangement.spacedBy(5.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = label,
                color = if (selected) cs.anchorInk else cs.ink2,
                fontSize = 12.sp,
                fontWeight = if (selected) FontWeight.Bold else FontWeight.SemiBold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.widthIn(max = 180.dp),
            )
            Text(
                text = "$count",
                style = tabularStyle(
                    TextStyle(
                        color = if (selected) cs.anchorInk.copy(alpha = 0.72f) else cs.ink3,
                        fontSize = 10.5.sp,
                        fontWeight = FontWeight.Bold,
                    ),
                ),
            )
        }
    }
}

@Composable
fun PlazaWorkoutCard(
    workout: PlazaWorkout,
    contextSectionId: String?,
    selected: Boolean,
    isFavorite: Boolean,
    completedCount: Int,
    onSelect: () -> Unit,
    onToggleFavorite: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val cs = CycleStopTheme.colors
    val isDual = contextSectionId != null && workout.primarySectionId != contextSectionId
    val modeLabel = CoursePlazaModel.TRAINER_MODE_LABELS[workout.recommendedTrainerMode] ?: "ERG"
    val steps = remember(workout.id) {
        workout.steps.mapIndexed { idx, s -> s.toWorkoutProfileStep(idx) }
    }

    Surface(
        color = cs.card,
        shape = RoundedCornerShape(13.dp),
        border = BorderStroke(
            width = if (selected) 1.5.dp else 1.dp,
            color = if (selected) cs.red else cs.border,
        ),
        shadowElevation = if (selected) 4.dp else 1.dp,
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(13.dp))
            .clickable(onClick = onSelect),
    ) {
        Column(
            modifier = Modifier.padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            // Top badges & actions
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    val isTier = !workout.goldenTier.isNullOrBlank()
                    Surface(
                        color = if (isTier) cs.anchor else cs.subtle,
                        shape = RoundedCornerShape(5.dp),
                    ) {
                        Text(
                            text = workout.goldenTier ?: "Lv${workout.difficultyLevel}",
                            color = if (isTier) cs.anchorInk else cs.ink2,
                            fontSize = 10.sp,
                            fontWeight = FontWeight.ExtraBold,
                            modifier = Modifier.padding(horizontal = 7.dp, vertical = 2.dp),
                        )
                    }
                    if (isDual) {
                        Surface(
                            color = cs.subtle,
                            shape = RoundedCornerShape(5.dp),
                        ) {
                            Text(
                                text = CoursePlazaModel.getThemeName(workout.primarySectionId),
                                color = cs.ink3,
                                fontSize = 10.sp,
                                fontWeight = FontWeight.Bold,
                                modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
                            )
                        }
                    }
                }

                Row(
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (completedCount > 0) {
                        Surface(
                            color = cs.okSoft,
                            shape = RoundedCornerShape(CycleStopRadii.pill),
                        ) {
                            Text(
                                text = "✓ $completedCount",
                                style = tabularStyle(
                                    TextStyle(
                                        color = cs.ok,
                                        fontSize = 10.sp,
                                        fontWeight = FontWeight.ExtraBold,
                                    ),
                                ),
                                modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
                            )
                        }
                    }
                    IconButton(
                        onClick = onToggleFavorite,
                        modifier = Modifier.size(36.dp),
                    ) {
                        WorkbenchIcon(
                            imageVector = if (isFavorite) WorkbenchIcons.StarFilled else WorkbenchIcons.Star,
                            contentDescription = if (isFavorite) "取消收藏" else "收藏课程",
                            tint = if (isFavorite) Color(0xFFE5B217) else cs.ink3,
                            size = 15.dp,
                        )
                    }
                }
            }

            // 7-zone power thumbnail
            WorkoutThumbnailCanvas(
                steps = steps,
                modifier = Modifier
                    .fillMaxWidth()
                    .height(66.dp),
            )

            // Title
            Text(
                text = workout.displayName,
                color = cs.ink,
                fontSize = 13.5.sp,
                fontWeight = FontWeight.ExtraBold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )

            // Footer
            HorizontalDivider(color = cs.divider, thickness = 1.dp)
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = "${CoursePlazaModel.formatPlazaDuration(workout.durationSeconds)} · 负荷 ${workout.loadPoints}",
                    style = tabularStyle(
                        TextStyle(
                            color = cs.ink2,
                            fontSize = 11.5.sp,
                            fontWeight = FontWeight.Bold,
                        ),
                    ),
                )
                val isRes = workout.recommendedTrainerMode == "resistance"
                Surface(
                    color = if (isRes) cs.warnSoft else cs.subtle,
                    shape = RoundedCornerShape(5.dp),
                ) {
                    Text(
                        text = modeLabel,
                        color = if (isRes) cs.warn else cs.ink2,
                        fontSize = 10.sp,
                        fontWeight = FontWeight.ExtraBold,
                        modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
                    )
                }
            }
        }
    }
}
