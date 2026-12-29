package cn.cyclestop.cyclekit.ui.plaza

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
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
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.IconButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.zIndex
import cn.cyclestop.cyclekit.catalog.CatalogWorkout
import cn.cyclestop.cyclekit.catalog.LocalRideRecord
import cn.cyclestop.cyclekit.ui.components.WorkbenchIcon
import cn.cyclestop.cyclekit.ui.components.WorkbenchIcons
import cn.cyclestop.cyclekit.ui.components.WorkoutThumbnailCanvas
import cn.cyclestop.cyclekit.ui.theme.CycleStopRadii
import cn.cyclestop.cyclekit.ui.theme.CycleStopTheme
import cn.cyclestop.cyclekit.ui.theme.tabularStyle
import kotlinx.coroutines.launch
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin

private data class ActivePlazaDeck(
    val id: String,
    val kind: PlazaDeckKind,
)

/**
 * 1:1 Jetpack Compose spatial exploration port of Desktop `CoursePlaza.tsx` +
 * `CoursePlazaWebGLGallery.tsx` + `CoursePlazaBounceFan.tsx`:
 * - Layer 1: Atmospheric halo + rotating chronometer dial + top-corner wings
 *   + 6-card 3D circular arc gallery (touch drag & spring snap) + 3-part base dock
 *   (Left Special Theme BounceFan | Center Live Focus Dock V1–V5 | Right Curated Collection BounceFan).
 * - Layer 2: Smooth animated drill-in to `CoursePlazaLayer2` with Pocket Deck & chapter wall.
 */
@Composable
fun CoursePlazaScreen(
    workouts: List<CatalogWorkout>,
    localRecords: List<LocalRideRecord> = emptyList(),
    activeWorkoutId: String? = null,
    favoriteIds: Set<String> = emptySet(),
    plazaSnapshot: PlazaCatalogSnapshot? = null,
    onToggleFavorite: (String) -> Unit = {},
    onSelectWorkout: (CatalogWorkout) -> Unit,
    onOpenPersonalCourses: (() -> Unit)? = null,
    onOverlayStateChanged: (Boolean) -> Unit = {},
    modifier: Modifier = Modifier,
) {
    val cs = CycleStopTheme.colors
    val scope = rememberCoroutineScope()

    val effectiveSnapshot = remember(plazaSnapshot, workouts) {
        if (plazaSnapshot != null && plazaSnapshot.sourceWorkouts === workouts) {
            plazaSnapshot
        } else {
            CoursePlazaModel.buildCatalogSnapshot(workouts)
        }
    }
    val plazaWorkouts = effectiveSnapshot.plazaWorkouts
    val historyStats = remember(localRecords, workouts) {
        CoursePlazaModel.aggregateWorkoutHistory(localRecords, workouts)
    }
    val themeById = effectiveSnapshot.themeById
    val collectionById = effectiveSnapshot.collectionById
    val coreItems = effectiveSnapshot.coreItems
    val leftBounceItems = effectiveSnapshot.leftBounceItems
    val rightBounceItems = effectiveSnapshot.rightBounceItems
    val ladderByThemeId = effectiveSnapshot.ladderByThemeId

    // Default centered on index 2 (甜区 / sweet_spot) matching Desktop prototype
    val scrollOffset = remember { Animatable(2f) }
    val activeCoreIndex by remember(coreItems.size) {
        derivedStateOf {
            val n = coreItems.size.coerceAtLeast(1)
            val rounded = scrollOffset.value.roundToInt()
            ((rounded % n) + n) % n
        }
    }

    var activeDeckRef by remember { mutableStateOf<ActivePlazaDeck?>(null) }
    var leftFanHotIdx by remember { mutableIntStateOf(-1) }
    var rightFanHotIdx by remember { mutableIntStateOf(-1) }

    val liveActiveDeck: Pair<PlazaDeckItem, PlazaDeckKind>? = remember(activeDeckRef, themeById, collectionById) {
        val ref = activeDeckRef ?: return@remember null
        val item: PlazaDeckItem? = when (ref.kind) {
            PlazaDeckKind.THEMES -> themeById[ref.id]
            PlazaDeckKind.COLLECTIONS -> collectionById[ref.id]
        }
        item?.let { it to ref.kind }
    }

    val plazaOverlayOpen = liveActiveDeck != null
    LaunchedEffect(plazaOverlayOpen) {
        onOverlayStateChanged(plazaOverlayOpen)
    }
    DisposableEffect(Unit) {
        onDispose { onOverlayStateChanged(false) }
    }
    BackHandler(enabled = activeDeckRef != null) {
        activeDeckRef = null
    }

    val activeCoreTheme = coreItems.getOrNull(activeCoreIndex) ?: coreItems.firstOrNull()
    val activeDockLadder = activeCoreTheme?.let { ladderByThemeId[it.id] } ?: PlazaLadderResult(emptyList(), false)

    fun snapGalleryToIndex(targetIdx: Int) {
        val n = coreItems.size.coerceAtLeast(1)
        val curSlot = scrollOffset.value.roundToInt()
        val curMod = ((curSlot % n) + n) % n
        var diff = targetIdx - curMod
        if (diff > n / 2) diff -= n
        if (diff < -n / 2) diff += n
        val dest = (curSlot + diff).toFloat()
        scope.launch {
            scrollOffset.animateTo(
                targetValue = dest,
                animationSpec = spring(
                    dampingRatio = 0.80f,
                    stiffness = 280f,
                ),
            )
        }
    }

    fun openDeck(item: PlazaDeckItem, kind: PlazaDeckKind) {
        leftFanHotIdx = -1
        rightFanHotIdx = -1
        activeDeckRef = ActivePlazaDeck(id = item.id, kind = kind)
    }

    Box(
        modifier = modifier
            .fillMaxSize()
            .background(cs.bg),
    ) {
        AnimatedContent(
            targetState = liveActiveDeck,
            transitionSpec = {
                if (targetState != null) {
                    (fadeIn(tween(240)) + scaleIn(initialScale = 0.94f, animationSpec = tween(260))) togetherWith
                        (fadeOut(tween(180)) + scaleOut(targetScale = 0.96f, animationSpec = tween(180)))
                } else {
                    (fadeIn(tween(240)) + scaleIn(initialScale = 1.04f, animationSpec = tween(260))) togetherWith
                        (fadeOut(tween(180)) + scaleOut(targetScale = 0.96f, animationSpec = tween(180)))
                }
            },
            label = "plazaLayerTransition",
            modifier = Modifier.fillMaxSize(),
        ) { deck ->
            if (deck != null) {
                CoursePlazaLayer2(
                    item = deck.first,
                    kind = deck.second,
                    workouts = plazaWorkouts,
                    activeWorkoutId = activeWorkoutId,
                    favoriteIds = favoriteIds,
                    completedCounts = historyStats.completedCounts,
                    onBack = { activeDeckRef = null },
                    onSelectWorkout = onSelectWorkout,
                    onToggleFavorite = onToggleFavorite,
                )
            } else {
                val haloAccent by animateColorAsState(
                    targetValue = activeCoreTheme?.accentColor ?: Color(0xFF2B90D9),
                    animationSpec = tween(380),
                    label = "plazaHaloAccent",
                )

                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .clipToBounds(),
                ) {
                    // 1. Atmospheric Halo & Rotating Chronometer Dial (reads scrollOffset only in Canvas draw phase)
                    ChronometerDialBackdrop(
                        accentColor = haloAccent,
                        scrollOffsetProvider = { scrollOffset.value },
                        isDark = cs.isDark,
                        inkColor = cs.ink,
                        modifier = Modifier.fillMaxSize(),
                    )

                    // 2. Main Vertical Composition: Central 3D Arc Gallery + 3-Part Base Dock
                    Column(
                        modifier = Modifier.fillMaxSize(),
                        verticalArrangement = Arrangement.SpaceBetween,
                    ) {
                        // Upper Stage: Pure Central 6-Core-Theme 3D Circular Arc Gallery (zero floating corner wings)
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .weight(1f)
                                .clipToBounds(),
                        ) {
                            if (coreItems.isNotEmpty()) {
                                SpatialArcGallery(
                                    items = coreItems,
                                    ladderByThemeId = ladderByThemeId,
                                    completedCounts = historyStats.completedCounts,
                                    scrollOffset = scrollOffset,
                                    scrollOffsetProvider = { scrollOffset.value },
                                    activeCoreIndex = activeCoreIndex,
                                    onSnapToIndex = ::snapGalleryToIndex,
                                    onDragStart = {
                                        leftFanHotIdx = -1
                                        rightFanHotIdx = -1
                                    },
                                    onSelectCenteredTheme = { item ->
                                        openDeck(item, PlazaDeckKind.THEMES)
                                    },
                                    modifier = Modifier
                                        .fillMaxSize()
                                        .padding(top = 6.dp),
                                )
                            }
                        }

                        // Unified 3-Part Base Dock: Left BounceFan | Center Live Focus Dock | Right BounceFan
                        // Right padding reserves >= 76dp clearance for bottom-right D1 bezel arc fan.
                        BoxWithConstraints(
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(148.dp)
                                .padding(start = 12.dp, end = 76.dp, bottom = 10.dp),
                        ) {
                            val dockWidth = (maxWidth * 0.34f).coerceIn(292.dp, 368.dp)
                            Row(
                                modifier = Modifier.fillMaxSize(),
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                                verticalAlignment = Alignment.Bottom,
                            ) {
                                // Left Bounce Fan (4 Special Themes - Deep Charcoal)
                                Box(
                                    modifier = Modifier
                                        .weight(1f)
                                        .fillMaxHeight()
                                        .clipToBounds(),
                                    contentAlignment = Alignment.BottomCenter,
                                ) {
                                    CoursePlazaBounceFan(
                                        items = leftBounceItems,
                                        kind = PlazaDeckKind.THEMES,
                                        lightVariant = false,
                                        hotIdx = leftFanHotIdx,
                                        spreadX = 56.dp,
                                        rotStepDeg = 7.2f,
                                        pushDist = 20.dp,
                                        onCardTap = { idx, item ->
                                            rightFanHotIdx = -1
                                            if (leftFanHotIdx == idx) {
                                                openDeck(item, PlazaDeckKind.THEMES)
                                            } else {
                                                leftFanHotIdx = idx
                                            }
                                        },
                                    )
                                }

                                // Center Live Focus Dock (V1-V5 Rungs + 6 Theme Dots)
                                if (activeCoreTheme != null) {
                                    FocusDockCard(
                                        theme = activeCoreTheme,
                                        ladder = activeDockLadder.ladder,
                                        completedCounts = historyStats.completedCounts,
                                        coreItems = coreItems,
                                        activeCoreIndex = activeCoreIndex,
                                        onEnterTheme = { openDeck(activeCoreTheme, PlazaDeckKind.THEMES) },
                                        onSelectWorkout = onSelectWorkout,
                                        onSelectCoreIndex = { idx ->
                                            leftFanHotIdx = -1
                                            rightFanHotIdx = -1
                                            snapGalleryToIndex(idx)
                                        },
                                        modifier = Modifier.width(dockWidth),
                                    )
                                }

                                // Right Bounce Fan (5 Curated Collections - Warm Light)
                                Box(
                                    modifier = Modifier
                                        .weight(1f)
                                        .fillMaxHeight()
                                        .clipToBounds(),
                                    contentAlignment = Alignment.BottomCenter,
                                ) {
                                    CoursePlazaBounceFan(
                                        items = rightBounceItems,
                                        kind = PlazaDeckKind.COLLECTIONS,
                                        lightVariant = true,
                                        hotIdx = rightFanHotIdx,
                                        spreadX = 42.dp,
                                        rotStepDeg = 6.2f,
                                        pushDist = 16.dp,
                                        onCardTap = { idx, item ->
                                            leftFanHotIdx = -1
                                            if (rightFanHotIdx == idx) {
                                                openDeck(item, PlazaDeckKind.COLLECTIONS)
                                            } else {
                                                rightFanHotIdx = idx
                                            }
                                        },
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

@Composable
private fun ChronometerDialBackdrop(
    accentColor: Color,
    scrollOffsetProvider: () -> Float,
    isDark: Boolean,
    inkColor: Color,
    modifier: Modifier = Modifier,
) {
    Canvas(modifier = modifier) {
        val w = size.width
        val h = size.height
        if (w <= 0f || h <= 0f) return@Canvas
        val dialAngleDeg = -(scrollOffsetProvider() * 5.2f)

        // Soft ambient radial halo centered behind the 3D gallery
        val haloCenter = Offset(w * 0.5f, h * 0.36f)
        val haloRadius = maxOf(w * 0.44f, h * 0.62f)
        drawCircle(
            brush = Brush.radialGradient(
                0.0f to accentColor.copy(alpha = if (isDark) 0.22f else 0.14f),
                0.48f to accentColor.copy(alpha = if (isDark) 0.07f else 0.045f),
                1.0f to Color.Transparent,
                center = haloCenter,
                radius = haloRadius,
            ),
            radius = haloRadius,
            center = haloCenter,
        )

        // Concentric chronometer arc dial rotating with gallery scroll
        val cx = w * 0.5f
        val cy = h * 1.56f
        val rOuter = h * 1.38f
        val rInner = rOuter * 0.84f

        rotate(degrees = dialAngleDeg, pivot = Offset(cx, cy)) {
            drawCircle(
                color = inkColor.copy(alpha = 0.08f),
                radius = rOuter,
                center = Offset(cx, cy),
                style = Stroke(width = 1.2f),
            )
            drawCircle(
                color = inkColor.copy(alpha = 0.06f),
                radius = rInner,
                center = Offset(cx, cy),
                style = Stroke(
                    width = 1.1f,
                    pathEffect = PathEffect.dashPathEffect(floatArrayOf(6f, 10f)),
                ),
            )
            var deg = -50
            while (deg <= 50) {
                val rad = (deg - 90.0) * PI / 180.0
                val major = deg % 10 == 0
                val tickLen = if (major) 14.dp.toPx() else 6.dp.toPx()
                val cosA = cos(rad).toFloat()
                val sinA = sin(rad).toFloat()
                drawLine(
                    color = inkColor.copy(alpha = if (major) 0.15f else 0.07f),
                    start = Offset(cx + cosA * (rOuter - tickLen), cy + sinA * (rOuter - tickLen)),
                    end = Offset(cx + cosA * rOuter, cy + sinA * rOuter),
                    strokeWidth = if (major) 1.6f else 1.0f,
                )
                deg += 2
            }
        }
    }
}

private fun wrappedSignedDistance(idx: Int, offset: Float, count: Int): Float {
    val n = count.coerceAtLeast(1)
    val halfN = n / 2f
    val rel = idx - offset
    return (((rel + halfN) % n) + n) % n - halfN
}

@Composable
private fun SpatialArcGallery(
    items: List<PlazaThemeItem>,
    ladderByThemeId: Map<String, PlazaLadderResult>,
    completedCounts: Map<String, Int>,
    scrollOffset: Animatable<Float, *>,
    scrollOffsetProvider: () -> Float,
    activeCoreIndex: Int,
    onSnapToIndex: (Int) -> Unit,
    onDragStart: () -> Unit,
    onSelectCenteredTheme: (PlazaThemeItem) -> Unit,
    modifier: Modifier = Modifier,
) {
    val cs = CycleStopTheme.colors
    val scope = rememberCoroutineScope()
    val density = LocalDensity.current
    val n = items.size

    BoxWithConstraints(
        modifier = modifier.clipToBounds(),
        contentAlignment = Alignment.Center,
    ) {
        val cardH = (maxHeight * 0.88f).coerceIn(220.dp, 276.dp)
        val cardW = (cardH * 0.80f).coerceIn(176.dp, 222.dp)
        val pitchDp = (cardW * 1.03f).coerceAtMost((maxWidth / 3.45f).coerceAtLeast(164.dp))
        val pitchPx = with(density) { pitchDp.toPx() }.coerceAtLeast(120f)
        val arcDropUnitPx = with(density) { 14.dp.toPx() }
        val focusLiftPx = with(density) { 8.dp.toPx() }

        Box(
            modifier = Modifier
                .fillMaxSize()
                .clipToBounds()
                .pointerInput(n, pitchPx) {
                    val velocityTracker = VelocityTracker()
                    var dragTarget = scrollOffset.value
                    detectHorizontalDragGestures(
                        onDragStart = {
                            velocityTracker.resetTracking()
                            onDragStart()
                            dragTarget = scrollOffset.value
                        },
                        onHorizontalDrag = { change, dragAmount ->
                            change.consume()
                            velocityTracker.addPosition(change.uptimeMillis, change.position)
                            dragTarget -= (dragAmount / pitchPx)
                            val target = dragTarget
                            scope.launch {
                                scrollOffset.snapTo(target)
                            }
                        },
                        onDragEnd = {
                            val vx = velocityTracker.calculateVelocity().x
                            val projected = dragTarget - (vx / pitchPx) * 0.17f
                            val snapped = projected.roundToInt().toFloat()
                            scope.launch {
                                scrollOffset.animateTo(
                                    targetValue = snapped,
                                    animationSpec = spring(
                                        dampingRatio = 0.78f,
                                        stiffness = 260f,
                                    ),
                                )
                            }
                        },
                        onDragCancel = {
                            val snapped = dragTarget.roundToInt().toFloat()
                            scope.launch {
                                scrollOffset.animateTo(
                                    targetValue = snapped,
                                    animationSpec = spring(
                                        dampingRatio = 0.80f,
                                        stiffness = 280f,
                                    ),
                                )
                            }
                        },
                    )
                },
            contentAlignment = Alignment.Center,
        ) {
            items.forEachIndexed { idx, item ->
                val discreteDist = abs(wrappedSignedDistance(idx, activeCoreIndex.toFloat(), n))
                val isFocused = idx == activeCoreIndex

                val ladder = ladderByThemeId[item.id]?.ladder.orEmpty()

                GalleryPosterCard(
                    item = item,
                    ladder = ladder,
                    completedCounts = completedCounts,
                    isFocused = isFocused,
                    cardWidth = cardW,
                    cardHeight = cardH,
                    onClick = {
                        val relNow = abs(wrappedSignedDistance(idx, scrollOffsetProvider(), n))
                        if (relNow < 0.35f) {
                            onSelectCenteredTheme(item)
                        } else {
                            onSnapToIndex(idx)
                        }
                    },
                    modifier = Modifier
                        .zIndex(22f - discreteDist * 4f)
                        .graphicsLayer {
                            // Continuous 60–120fps transforms evaluated purely in layer phase (zero recomposition)
                            val rel = wrappedSignedDistance(idx, scrollOffsetProvider(), n)
                            val absRel = abs(rel)
                            val focus = (1f - absRel / 1.45f).coerceIn(0f, 1f)
                            translationX = rel * pitchPx
                            translationY = (rel * rel * arcDropUnitPx) - (focus * focusLiftPx)
                            val scale = 0.90f + focus * 0.12f
                            scaleX = scale
                            scaleY = scale
                            rotationZ = (rel * 4.5f).coerceIn(-16f, 16f)
                            rotationY = (-rel * 6.0f).coerceIn(-18f, 18f)
                            alpha = if (absRel > 2.65f) 0f else (1f - absRel * 0.08f).coerceIn(0.82f, 1f)
                            cameraDistance = 18f * density.density
                        },
                )
            }

            // Left / Right frosted circular navigation arrows matching Desktop 02-tablet-960x640-courses-l1-light.png
            if (n > 1) {
                Surface(
                    color = cs.cardGlass,
                    shape = CircleShape,
                    border = BorderStroke(1.dp, cs.border),
                    shadowElevation = 4.dp,
                    modifier = Modifier
                        .align(Alignment.CenterStart)
                        .padding(start = 12.dp)
                        .size(36.dp)
                        .zIndex(30f)
                        .clip(CircleShape)
                        .clickable {
                            onDragStart()
                            onSnapToIndex((activeCoreIndex - 1 + n) % n)
                        },
                ) {
                    Box(contentAlignment = Alignment.Center) {
                        Text(
                            text = "‹",
                            color = cs.ink,
                            fontSize = 20.sp,
                            fontWeight = FontWeight.Bold,
                        )
                    }
                }
                Surface(
                    color = cs.cardGlass,
                    shape = CircleShape,
                    border = BorderStroke(1.dp, cs.border),
                    shadowElevation = 4.dp,
                    modifier = Modifier
                        .align(Alignment.CenterEnd)
                        .padding(end = 12.dp)
                        .size(36.dp)
                        .zIndex(30f)
                        .clip(CircleShape)
                        .clickable {
                            onDragStart()
                            onSnapToIndex((activeCoreIndex + 1) % n)
                        },
                ) {
                    Box(contentAlignment = Alignment.Center) {
                        Text(
                            text = "›",
                            color = cs.ink,
                            fontSize = 20.sp,
                            fontWeight = FontWeight.Bold,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun GalleryPosterCard(
    item: PlazaThemeItem,
    ladder: List<PlazaWorkout>,
    completedCounts: Map<String, Int>,
    isFocused: Boolean,
    cardWidth: Dp,
    cardHeight: Dp,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val borderColor = if (isFocused) {
        item.accentColor.copy(alpha = 0.92f)
    } else {
        Color.White.copy(alpha = 0.15f)
    }
    val profileSteps = remember(item.id, item.repSteps) {
        item.repSteps.mapIndexed { idx, s -> s.toWorkoutProfileStep(idx) }
    }
    val doneCount = remember(ladder, completedCounts) {
        ladder.count { (completedCounts[it.id] ?: 0) > 0 }
    }
    val totalSlots = maxOf(5, ladder.size)

    Surface(
        color = Color(0xFF131822),
        shape = RoundedCornerShape(16.dp),
        border = BorderStroke(if (isFocused) 2.dp else 1.dp, borderColor),
        shadowElevation = if (isFocused) 18.dp else 6.dp,
        modifier = modifier
            .width(cardWidth)
            .height(cardHeight)
            .clip(RoundedCornerShape(16.dp))
            .clickable(onClick = onClick),
    ) {
        Box(modifier = Modifier.fillMaxSize()) {
            // Deep poster gradient + accent radial glow + subtle blueprint grid (cached via drawWithCache)
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .drawWithCache {
                        val bgBrush = Brush.verticalGradient(
                            0f to Color(0xFF1A212E),
                            1f to Color(0xFF0D1117),
                        )
                        val glowCenter = Offset(size.width * 0.24f, size.height * 0.18f)
                        val glowRadius = size.width * 0.92f
                        val glowBrush = Brush.radialGradient(
                            0f to item.accentColor.copy(alpha = 0.34f),
                            0.58f to item.accentColor.copy(alpha = 0.08f),
                            1f to Color.Transparent,
                            center = glowCenter,
                            radius = glowRadius.coerceAtLeast(1f),
                        )
                        val gridStep = 18.dp.toPx()
                        val gridColor = Color.White.copy(alpha = 0.032f)
                        onDrawBehind {
                            drawRect(brush = bgBrush)
                            drawCircle(brush = glowBrush, radius = glowRadius, center = glowCenter)
                            var gx = gridStep
                            while (gx < size.width) {
                                drawLine(gridColor, Offset(gx, 0f), Offset(gx, size.height), strokeWidth = 1f)
                                gx += gridStep
                            }
                            var gy = gridStep
                            while (gy < size.height) {
                                drawLine(gridColor, Offset(0f, gy), Offset(size.width, gy), strokeWidth = 1f)
                                gy += gridStep
                            }
                        }
                    },
            )

            // Top solid theme color accent bar
            Box(
                modifier = Modifier
                    .align(Alignment.TopCenter)
                    .fillMaxWidth()
                    .height(4.dp)
                    .background(item.accentColor),
            )

            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(horizontal = 13.dp, vertical = 11.dp),
                verticalArrangement = Arrangement.SpaceBetween,
            ) {
                // Header: Index num + workout count pill
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = item.num,
                        style = tabularStyle(
                            TextStyle(
                                color = Color(0xFFF6F5F0).copy(alpha = 0.56f),
                                fontSize = 11.sp,
                                fontWeight = FontWeight.ExtraBold,
                            ),
                        ),
                    )
                    Surface(
                        color = Color.White.copy(alpha = 0.13f),
                        shape = RoundedCornerShape(CycleStopRadii.pill),
                    ) {
                        Text(
                            text = "${item.count} 节",
                            style = tabularStyle(
                                TextStyle(
                                    color = Color(0xFFF6F5F0),
                                    fontSize = 10.sp,
                                    fontWeight = FontWeight.Bold,
                                ),
                            ),
                            modifier = Modifier.padding(horizontal = 7.dp, vertical = 2.dp),
                        )
                    }
                }

                // Theme Title + Series Subtitle + Accent Bar
                Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                    Text(
                        text = item.name,
                        color = Color(0xFFF6F5F0),
                        fontSize = 20.sp,
                        fontWeight = FontWeight.ExtraBold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Box(
                            modifier = Modifier
                                .width(22.dp)
                                .height(2.5.dp)
                                .clip(RoundedCornerShape(2.dp))
                                .background(item.accentColor),
                        )
                        Text(
                            text = item.seriesName,
                            color = Color(0xFFF6F5F0).copy(alpha = 0.64f),
                            fontSize = 10.5.sp,
                            fontWeight = FontWeight.SemiBold,
                            maxLines = 1,
                        )
                    }
                }

                // Sculptural 7-Zone Power Terrain
                WorkoutThumbnailCanvas(
                    steps = profileSteps,
                    modifier = Modifier
                        .fillMaxWidth()
                        .height((cardHeight * 0.36f).coerceIn(66.dp, 88.dp)),
                )

                // Footer: V1-V5 Completion Dots + Ratio
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        var nextMarked = false
                        for (slot in 0 until 5) {
                            val w = ladder.getOrNull(slot)
                            val done = w != null && (completedCounts[w.id] ?: 0) > 0
                            val dotColor = when {
                                done -> Color(0xFF4ADE80)
                                !nextMarked && w != null -> {
                                    nextMarked = true
                                    Color(0xFFE84538)
                                }
                                else -> Color.White.copy(alpha = 0.22f)
                            }
                            Box(
                                modifier = Modifier
                                    .size(if (done || dotColor == Color(0xFFE84538)) 6.5.dp else 5.dp)
                                    .clip(CircleShape)
                                    .background(dotColor),
                            )
                        }
                    }
                    Text(
                        text = "V1–V5 · $doneCount/$totalSlots",
                        style = tabularStyle(
                            TextStyle(
                                color = Color(0xFFF6F5F0).copy(alpha = 0.62f),
                                fontSize = 10.sp,
                                fontWeight = FontWeight.Bold,
                            ),
                        ),
                    )
                }
            }
        }
    }
}

@Composable
private fun FocusDockCard(
    theme: PlazaThemeItem,
    ladder: List<PlazaWorkout>,
    completedCounts: Map<String, Int>,
    coreItems: List<PlazaThemeItem>,
    activeCoreIndex: Int,
    onEnterTheme: () -> Unit,
    onSelectWorkout: (CatalogWorkout) -> Unit,
    onSelectCoreIndex: (Int) -> Unit,
    modifier: Modifier = Modifier,
) {
    val cs = CycleStopTheme.colors
    val animatedAccent by animateColorAsState(
        targetValue = theme.accentColor,
        animationSpec = tween(260),
        label = "dockAccent",
    )

    Surface(
        color = cs.cardGlass,
        shape = RoundedCornerShape(16.dp),
        border = BorderStroke(1.dp, cs.borderStrong),
        shadowElevation = 6.dp,
        modifier = modifier,
    ) {
        Column(modifier = Modifier.fillMaxWidth()) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(3.dp)
                    .background(animatedAccent),
            )
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 11.dp, vertical = 9.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                // Header: Series Heading + "全部 N 节 ↗"
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = CoursePlazaModel.getSeriesHeading(theme),
                        color = cs.ink,
                        fontSize = 13.5.sp,
                        fontWeight = FontWeight.ExtraBold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    Spacer(modifier = Modifier.width(6.dp))
                    Surface(
                        color = cs.subtle,
                        shape = RoundedCornerShape(7.dp),
                        border = BorderStroke(1.dp, cs.border),
                        modifier = Modifier
                            .heightIn(min = 30.dp)
                            .clip(RoundedCornerShape(7.dp))
                            .clickable(onClick = onEnterTheme),
                    ) {
                        Box(
                            modifier = Modifier.padding(horizontal = 9.dp, vertical = 4.dp),
                            contentAlignment = Alignment.Center,
                        ) {
                            Text(
                                text = "全部 ${theme.count} 节 ↗",
                                style = tabularStyle(
                                    TextStyle(
                                        color = cs.ink,
                                        fontSize = 11.sp,
                                        fontWeight = FontWeight.ExtraBold,
                                    ),
                                ),
                            )
                        }
                    }
                }

                // V1–V5 Ladder Rungs
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                ) {
                    var nextAssigned = false
                    for (idx in 0 until 5) {
                        val w = ladder.getOrNull(idx)
                        val tierCode = w?.goldenTier ?: "V${idx + 1}"
                        val done = w != null && (completedCounts[w.id] ?: 0) > 0
                        val isNext = w != null && !done && !nextAssigned
                        if (isNext) nextAssigned = true

                        val dotColor = when {
                            done -> cs.ok
                            isNext -> cs.red
                            else -> cs.borderStrong
                        }

                        Surface(
                            color = if (isNext) cs.redSoft else cs.bg,
                            shape = RoundedCornerShape(9.dp),
                            border = BorderStroke(1.dp, if (isNext) cs.red else cs.border),
                            modifier = Modifier
                                .weight(1f)
                                .heightIn(min = 46.dp)
                                .graphicsLayer { alpha = if (w != null) 1f else 0.42f }
                                .clip(RoundedCornerShape(9.dp))
                                .clickable(enabled = w != null) {
                                    if (w != null) onSelectWorkout(w.raw)
                                },
                        ) {
                            Column(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 4.dp, vertical = 6.dp),
                                horizontalAlignment = Alignment.CenterHorizontally,
                                verticalArrangement = Arrangement.spacedBy(2.dp),
                            ) {
                                Row(
                                    horizontalArrangement = Arrangement.spacedBy(3.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Box(
                                        modifier = Modifier
                                            .size(6.dp)
                                            .clip(CircleShape)
                                            .background(dotColor),
                                    )
                                    Text(
                                        text = tierCode,
                                        style = tabularStyle(
                                            TextStyle(
                                                color = if (isNext) cs.red else cs.ink,
                                                fontSize = 11.sp,
                                                fontWeight = FontWeight.Black,
                                            ),
                                        ),
                                        maxLines = 1,
                                    )
                                }
                                Text(
                                    text = if (w != null) {
                                        w.coreStructure.ifBlank { CoursePlazaModel.formatPlazaDuration(w.durationSeconds) }
                                    } else {
                                        "—"
                                    },
                                    style = tabularStyle(
                                        TextStyle(
                                            color = cs.ink3,
                                            fontSize = 9.5.sp,
                                            fontWeight = FontWeight.Bold,
                                        ),
                                    ),
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                    }
                }

                // 6 Theme Indicator Dots
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterHorizontally),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    coreItems.forEachIndexed { idx, it ->
                        val isActive = idx == activeCoreIndex
                        val dotW by animateDpAsState(
                            targetValue = if (isActive) 22.dp else 7.dp,
                            animationSpec = spring(
                                dampingRatio = Spring.DampingRatioNoBouncy,
                                stiffness = Spring.StiffnessMedium,
                            ),
                            label = "dotW_$idx",
                        )
                        Box(
                            modifier = Modifier
                                .height(16.dp)
                                .widthIn(min = 16.dp)
                                .clickable { onSelectCoreIndex(idx) },
                            contentAlignment = Alignment.Center,
                        ) {
                            Box(
                                modifier = Modifier
                                    .width(dotW)
                                    .height(6.dp)
                                    .clip(RoundedCornerShape(CycleStopRadii.pill))
                                    .background(if (isActive) it.accentColor else cs.borderStrong),
                            )
                        }
                    }
                }
            }
        }
    }
}

/**
 * 1:1 Jetpack Compose port of `CoursePlazaBounceFan.tsx` tailored for touchscreen:
 * - Default state: overlapping playful fan.
 * - 1st tap on a card pops it upright (`rot = 0`, elevated, scaled up) and pushes neighbors outward.
 * - 2nd tap on the popped card drills straight into Layer 2.
 */
@Composable
private fun CoursePlazaBounceFan(
    items: List<PlazaDeckItem>,
    kind: PlazaDeckKind,
    lightVariant: Boolean,
    hotIdx: Int,
    spreadX: Dp,
    rotStepDeg: Float,
    pushDist: Dp,
    onCardTap: (Int, PlazaDeckItem) -> Unit,
    modifier: Modifier = Modifier,
) {
    val cs = CycleStopTheme.colors
    val density = LocalDensity.current
    val n = items.size
    if (n == 0) return

    BoxWithConstraints(
        modifier = modifier.fillMaxSize(),
        contentAlignment = Alignment.BottomCenter,
    ) {
        // Reserve >= 8dp inner horizontal clearance so outermost popped/rotated card never overlaps FocusDock
        val safetyMargin = 8.dp
        val rotationPad = 5.dp
        val cardW = (maxWidth * if (n >= 5) 0.30f else 0.33f).coerceIn(74.dp, 108.dp)
        val cardH = (maxHeight * 0.76f).coerceIn(104.dp, 124.dp)
        val halfCardHot = cardW * 0.545f + rotationPad
        val availableHalfTravel = (maxWidth / 2f - safetyMargin - halfCardHot).coerceAtLeast(14.dp)
        val maxHalfOffset = ((n - 1) / 2f).coerceAtLeast(1f)
        val effectivePush = min(pushDist.value, availableHalfTravel.value * 0.24f).coerceAtLeast(4f).dp
        val maxSpread = ((availableHalfTravel - effectivePush) / maxHalfOffset).coerceAtLeast(14.dp)
        val effectiveSpread = min(spreadX.value, maxSpread.value).dp

        items.forEachIndexed { idx, item ->
            val off = idx - (n - 1) / 2f
            val baseTx = effectiveSpread * off
            val baseTy = (abs(off) * abs(off) * 2.0f).dp
            val baseRot = off * rotStepDeg

            val isHot = idx == hotIdx
            val targetTx = when {
                hotIdx < 0 || isHot -> baseTx
                idx < hotIdx -> baseTx - effectivePush
                else -> baseTx + effectivePush
            }
            val targetTy = when {
                isHot -> (-18).dp
                hotIdx >= 0 -> baseTy + 4.dp
                else -> baseTy
            }
            val targetRot = if (isHot) 0f else baseRot
            val targetScale = if (isHot) 1.09f else 1f

            val animTx by animateDpAsState(
                targetValue = targetTx,
                animationSpec = spring(
                    dampingRatio = Spring.DampingRatioMediumBouncy,
                    stiffness = Spring.StiffnessMediumLow,
                ),
                label = "fanTx_${kind.name}_$idx",
            )
            val animTy by animateDpAsState(
                targetValue = targetTy,
                animationSpec = spring(
                    dampingRatio = Spring.DampingRatioMediumBouncy,
                    stiffness = Spring.StiffnessMediumLow,
                ),
                label = "fanTy_${kind.name}_$idx",
            )
            val animRot by animateFloatAsState(
                targetValue = targetRot,
                animationSpec = spring(
                    dampingRatio = Spring.DampingRatioMediumBouncy,
                    stiffness = Spring.StiffnessMediumLow,
                ),
                label = "fanRot_${kind.name}_$idx",
            )
            val animScale by animateFloatAsState(
                targetValue = targetScale,
                animationSpec = spring(
                    dampingRatio = Spring.DampingRatioMediumBouncy,
                    stiffness = Spring.StiffnessMediumLow,
                ),
                label = "fanScale_${kind.name}_$idx",
            )

            val cardBg = if (lightVariant) {
                if (cs.isDark) Color(0xFF1C2331) else cs.card
            } else {
                cs.anchor
            }
            val cardInk = if (lightVariant) cs.ink else cs.anchorInk
            val cardBorder = when {
                isHot -> item.accentColor
                lightVariant -> if (cs.isDark) Color(0xFF344056) else cs.borderStrong
                else -> if (cs.isDark) Color(0xFF2B3446) else cs.card
            }
            val repSteps = remember(item.id, item.repSteps) {
                item.repSteps.mapIndexed { sIdx, s -> s.toWorkoutProfileStep(sIdx) }
            }

            Surface(
                color = cardBg,
                shape = RoundedCornerShape(14.dp),
                border = BorderStroke(if (isHot) 2.dp else 2.dp, cardBorder),
                shadowElevation = if (isHot) 14.dp else 5.dp,
                modifier = Modifier
                    .padding(bottom = 12.dp)
                    .width(cardW)
                    .height(cardH)
                    .zIndex(if (isHot) 45f else (10 + idx).toFloat())
                    .graphicsLayer {
                        translationX = with(density) { animTx.toPx() }
                        translationY = with(density) { animTy.toPx() }
                        rotationZ = animRot
                        scaleX = animScale
                        scaleY = animScale
                    }
                    .clip(RoundedCornerShape(14.dp))
                    .clickable { onCardTap(idx, item) },
            ) {
                Box(modifier = Modifier.fillMaxSize()) {
                    // Subtle top-left accent glow
                    Canvas(modifier = Modifier.fillMaxSize()) {
                        drawCircle(
                            brush = Brush.radialGradient(
                                0f to item.accentColor.copy(alpha = 0.28f),
                                0.72f to Color.Transparent,
                                center = Offset(size.width * 0.22f, size.height * 0.16f),
                                radius = size.width * 0.9f,
                            ),
                            radius = size.width * 0.9f,
                            center = Offset(size.width * 0.22f, size.height * 0.16f),
                        )
                    }

                    // Top accent bar
                    Box(
                        modifier = Modifier
                            .align(Alignment.TopCenter)
                            .fillMaxWidth()
                            .height(3.5.dp)
                            .background(item.accentColor),
                    )

                    Column(
                        modifier = Modifier
                            .fillMaxSize()
                            .padding(horizontal = 8.dp, vertical = 8.dp),
                        verticalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = item.num,
                                style = tabularStyle(
                                    TextStyle(
                                        color = cardInk.copy(alpha = 0.72f),
                                        fontSize = 9.5.sp,
                                        fontWeight = FontWeight.ExtraBold,
                                    ),
                                ),
                            )
                            Surface(
                                color = if (lightVariant) cs.subtle else Color.White.copy(alpha = 0.14f),
                                shape = RoundedCornerShape(CycleStopRadii.pill),
                            ) {
                                Text(
                                    text = if (isHot) "进入 ↗" else "${item.count}",
                                    style = tabularStyle(
                                        TextStyle(
                                            color = if (isHot) item.accentColor else if (lightVariant) cs.ink2 else cardInk,
                                            fontSize = 9.sp,
                                            fontWeight = FontWeight.ExtraBold,
                                        ),
                                    ),
                                    modifier = Modifier.padding(horizontal = 5.dp, vertical = 1.dp),
                                )
                            }
                        }

                        Text(
                            text = item.displayShortName,
                            color = cardInk,
                            fontSize = 11.5.sp,
                            fontWeight = FontWeight.ExtraBold,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )

                        WorkoutThumbnailCanvas(
                            steps = repSteps,
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(32.dp),
                        )
                    }
                }
            }
        }
    }
}
