package cn.cyclestop.cyclekit.ui.shell

import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Outline
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import cn.cyclestop.cyclekit.ui.components.WorkbenchIcon
import cn.cyclestop.cyclekit.ui.components.WorkbenchIcons
import cn.cyclestop.cyclekit.ui.theme.CycleStopTheme
import kotlin.math.PI
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.roundToInt
import kotlin.math.sin

enum class RadialD1State {
    IDLE,
    HOLD_DRAG,
    OPEN_TAP,
}

data class D1BezelSegment(
    val channel: CycleKitChannel,
    val startDeg: Double,
    val endDeg: Double,
) {
    /** Compose `drawArc` angles are clockwise from +X (3 o'clock), whereas math angles are CCW from +X. */
    val composeStartAngleDeg: Float
        get() = (360.0 - endDeg).toFloat()

    val composeSweepAngleDeg: Float
        get() = (endDeg - startDeg).toFloat()
}

data class D1NodeSpec(
    val channel: CycleKitChannel,
    val angleDeg: Double,
    val captureMinDeg: Double,
    val captureMaxDeg: Double,
)

/**
 * Pure JVM polar geometry & hit-testing model for the 6-segment `D1` bezel arc fan.
 * Locked 1:1 to `cyclestop-6ch-master-demo/app.js` (Codex R3 verified zero-clipping, zero-overlap).
 */
object RadialD1Geometry {
    const val IDLE_PIE_SIZE_DP = 64f
    const val EXPANDED_RADIUS_DP = 205f
    const val EXPANDED_ORIGIN_INSET_DP = 14f
    const val NODE_SIZE_DP = 48f
    const val CANCEL_RADIUS_DP = 62f
    const val DRAG_THRESHOLD_DP = 12f
    const val HOLD_DRAG_TRIGGER_MS = 0L
    const val TAP_MAX_DURATION_MS = 240L

    /**
     * Pure gesture-release state resolution shared by [RadialD1Navigation] and unit tests:
     * - Short tap (`<= 240ms && <= 12dp`): toggles between `IDLE` and `OPEN_TAP` without committing.
     * - Hold-drag release outside deadzone: commits [hoveredChannel] and collapses to `IDLE`.
     * - Hold-drag release inside `62dp` cancel circle (`hoveredChannel == null`): cancels to `IDLE`.
     */
    fun resolveReleaseOutcome(
        wasOpenTap: Boolean,
        elapsedMs: Long,
        movedPx: Float,
        dragThresholdPx: Float,
        hoveredChannel: CycleKitChannel?,
    ): Pair<RadialD1State, CycleKitChannel?> {
        val isTap = elapsedMs <= TAP_MAX_DURATION_MS && movedPx <= dragThresholdPx
        if (isTap) {
            val nextState = if (wasOpenTap) RadialD1State.IDLE else RadialD1State.OPEN_TAP
            return nextState to null
        }
        return RadialD1State.IDLE to hoveredChannel
    }

    val BEZEL_SEGMENTS: List<D1BezelSegment> = listOf(
        D1BezelSegment(CycleKitChannel.TODAY, 165.4, 176.6),
        D1BezelSegment(CycleKitChannel.COURSES, 151.1, 162.3),
        D1BezelSegment(CycleKitChannel.SEGMENTS, 136.8, 148.0),
        D1BezelSegment(CycleKitChannel.CALENDAR, 122.5, 133.7),
        D1BezelSegment(CycleKitChannel.ACTIVITIES, 108.2, 119.4),
        D1BezelSegment(CycleKitChannel.PERFORMANCE, 93.9, 105.1),
    )

    val NODE_SPECS: List<D1NodeSpec> = listOf(
        D1NodeSpec(CycleKitChannel.TODAY, 172.0, 164.6, 210.0),
        D1NodeSpec(CycleKitChannel.COURSES, 157.2, 149.8, 164.6),
        D1NodeSpec(CycleKitChannel.SEGMENTS, 142.4, 135.0, 149.8),
        D1NodeSpec(CycleKitChannel.CALENDAR, 127.6, 120.2, 135.0),
        D1NodeSpec(CycleKitChannel.ACTIVITIES, 112.8, 105.4, 120.2),
        D1NodeSpec(CycleKitChannel.PERFORMANCE, 98.0, 55.0, 105.4),
    )

    /**
     * Exact quarter-pie hit test anchored at the bottom-right corner `(boxWidth, boxHeight)`.
     * Returns `false` for the transparent upper-left triangle so underlying WebView / cards receive
     * 100% of clicks untouched.
     */
    fun isInsideQuarterPie(
        localX: Float,
        localY: Float,
        boxWidth: Float,
        boxHeight: Float,
        radiusPx: Float,
    ): Boolean {
        if (radiusPx <= 0f) return false
        val dx = boxWidth - localX
        val dy = boxHeight - localY
        if (dx < 0f || dy < 0f) return false
        return hypot(dx.toDouble(), dy.toDouble()) <= radiusPx.toDouble()
    }

    /**
     * Computes standard mathematical polar angle in degrees `[0, 360)` from the fan origin
     * (`originX, originY`) to pointer (`pointerX, pointerY`) in screen coordinates (Y grows down).
     *
     * Straight up -> `90°`, upper-left -> `135°`, straight left -> `180°`.
     */
    fun computePolarAngleDeg(
        pointerX: Float,
        pointerY: Float,
        originX: Float,
        originY: Float,
    ): Double {
        val dx = (pointerX - originX).toDouble()
        val dy = (originY - pointerY).toDouble()
        var deg = atan2(dy, dx) * 180.0 / PI
        if (deg < 0.0) deg += 360.0
        return deg
    }

    /**
     * Resolves which channel sector a drag pointer targets, or `null` when inside the cancel circle
     * (`dist <= cancelRadiusPx`) or outside all capture sectors.
     */
    fun resolveHoveredChannel(
        pointerX: Float,
        pointerY: Float,
        originX: Float,
        originY: Float,
        cancelRadiusPx: Float,
    ): CycleKitChannel? {
        val dist = hypot((pointerX - originX).toDouble(), (originY - pointerY).toDouble())
        if (dist <= cancelRadiusPx.toDouble()) return null
        val angle = computePolarAngleDeg(pointerX, pointerY, originX, originY)
        return NODE_SPECS.firstOrNull { spec ->
            angle >= spec.captureMinDeg && angle <= spec.captureMaxDeg
        }?.channel
    }

    /**
     * Computes the `(dx, dy)` screen-space offset from fan origin to a node center at [angleDeg]
     * and [radiusPx]. Negative `dx` moves left; negative `dy` moves up.
     */
    fun nodeCenterOffsetFromOrigin(angleDeg: Double, radiusPx: Float): Pair<Float, Float> {
        val rad = angleDeg * PI / 180.0
        val dx = (cos(rad) * radiusPx).toFloat()
        val dy = (-sin(rad) * radiusPx).toFloat()
        return dx to dy
    }

    /**
     * Minimum center-to-center distance in dp between any two adjacent nodes at [EXPANDED_RADIUS_DP].
     * Guaranteed `>= 50dp` (~52.8dp) so `48dp` wet-hand nodes never overlap.
     */
    fun minAdjacentNodeDistanceDp(): Float {
        var minDist = Float.MAX_VALUE
        for (i in 0 until NODE_SPECS.lastIndex) {
            val (x1, y1) = nodeCenterOffsetFromOrigin(NODE_SPECS[i].angleDeg, EXPANDED_RADIUS_DP)
            val (x2, y2) = nodeCenterOffsetFromOrigin(NODE_SPECS[i + 1].angleDeg, EXPANDED_RADIUS_DP)
            val dist = hypot((x2 - x1).toDouble(), (y2 - y1).toDouble()).toFloat()
            if (dist < minDist) minDist = dist
        }
        return minDist
    }
}

internal fun channelIconFor(channel: CycleKitChannel): ImageVector = when (channel) {
    CycleKitChannel.TODAY -> WorkbenchIcons.ChannelToday
    CycleKitChannel.COURSES -> WorkbenchIcons.ChannelCourses
    CycleKitChannel.SEGMENTS -> WorkbenchIcons.ChannelSegments
    CycleKitChannel.CALENDAR -> WorkbenchIcons.ChannelCalendar
    CycleKitChannel.ACTIVITIES -> WorkbenchIcons.ChannelActivities
    CycleKitChannel.PERFORMANCE -> WorkbenchIcons.ChannelPerformance
}

private object BottomRightQuarterPieShape : Shape {
    override fun createOutline(
        size: Size,
        layoutDirection: LayoutDirection,
        density: Density,
    ): Outline {
        val radius = minOf(size.width, size.height)
        val path = Path().apply {
            moveTo(size.width, size.height)
            lineTo(size.width - radius, size.height)
            arcTo(
                rect = Rect(
                    left = size.width - radius,
                    top = size.height - radius,
                    right = size.width + radius,
                    bottom = size.height + radius,
                ),
                startAngleDegrees = 180f,
                sweepAngleDegrees = 90f,
                forceMoveTo = false,
            )
            close()
        }
        return Outline.Generic(path)
    }
}

/**
 * Z2 bottom-right 6-segment bezel arc fan (`D1`).
 *
 * - Idle state: `64×64dp` quarter-pie anchored to bottom-right with exact polar hit testing
 *   (transparent upper-left triangle passes clicks straight through to WebView / native content).
 * - Dual gesture mode: Hold-drag with haptic sector ticks + Tap-to-open spring scrim & 6 nodes.
 * - Overlay discipline: When [hidden] is `true` (driven by [OverlayStackState.isD1Hidden]),
 *   immediately collapses to [RadialD1State.IDLE], fades to `alpha = 0f`, detaches gesture handling,
 *   clears semantics, and disables focus (`canFocus = false`).
 */
@Composable
fun RadialD1Navigation(
    activeChannel: CycleKitChannel,
    hidden: Boolean,
    onSelectChannel: (CycleKitChannel) -> Unit,
    onStateChanged: (RadialD1State) -> Unit = {},
    modifier: Modifier = Modifier,
) {
    val cs = CycleStopTheme.colors
    val density = LocalDensity.current
    val haptic = LocalHapticFeedback.current

    var radialState by remember { mutableStateOf(RadialD1State.IDLE) }
    var hoveredChannel by remember { mutableStateOf<CycleKitChannel?>(null) }

    LaunchedEffect(hidden) {
        if (hidden && radialState != RadialD1State.IDLE) {
            radialState = RadialD1State.IDLE
            hoveredChannel = null
        }
    }

    LaunchedEffect(radialState) {
        onStateChanged(radialState)
    }

    val containerAlpha by animateFloatAsState(
        targetValue = if (hidden) 0f else 1f,
        animationSpec = tween(durationMillis = 160),
        label = "d1VisibilityAlpha",
    )
    val isExpanded = !hidden && radialState != RadialD1State.IDLE
    val expandProgress by animateFloatAsState(
        targetValue = if (isExpanded) 1f else 0f,
        animationSpec = spring(
            dampingRatio = 0.72f,
            stiffness = 360f,
        ),
        label = "d1ExpandProgress",
    )

    val idlePieSizePx = with(density) { RadialD1Geometry.IDLE_PIE_SIZE_DP.dp.toPx() }
    val expandedRadiusPx = with(density) { RadialD1Geometry.EXPANDED_RADIUS_DP.dp.toPx() }
    val originInsetPx = with(density) { RadialD1Geometry.EXPANDED_ORIGIN_INSET_DP.dp.toPx() }
    val cancelRadiusPx = with(density) { RadialD1Geometry.CANCEL_RADIUS_DP.dp.toPx() }
    val dragThresholdPx = with(density) { RadialD1Geometry.DRAG_THRESHOLD_DP.dp.toPx() }
    val nodeSizePx = with(density) { RadialD1Geometry.NODE_SIZE_DP.dp.toPx() }

    val rootAccessibilityModifier = if (hidden) {
        Modifier
            .clearAndSetSemantics {}
            .focusProperties { canFocus = false }
    } else {
        Modifier
    }

    BoxWithConstraints(
        modifier = modifier
            .fillMaxSize()
            .alpha(containerAlpha)
            .then(rootAccessibilityModifier),
    ) {
        val stageWidthPx = constraints.maxWidth.toFloat()
        val stageHeightPx = constraints.maxHeight.toFloat()
        val originX = stageWidthPx - originInsetPx
        val originY = stageHeightPx - originInsetPx

        val currentRadialState by rememberUpdatedState(radialState)
        val currentOnSelectChannel by rememberUpdatedState(onSelectChannel)
        val currentStageWidthPx by rememberUpdatedState(stageWidthPx)
        val currentStageHeightPx by rememberUpdatedState(stageHeightPx)
        val currentOriginX by rememberUpdatedState(originX)
        val currentOriginY by rememberUpdatedState(originY)
        val currentCancelRadiusPx by rememberUpdatedState(cancelRadiusPx)
        val currentDragThresholdPx by rememberUpdatedState(dragThresholdPx)
        val currentIdlePieSizePx by rememberUpdatedState(idlePieSizePx)

        // Transparent tap-dismiss scrim (OPEN_TAP only) + corner radial fan veil (matches master demo; no heavy full-screen dark scrim)
        if (!hidden && (isExpanded || expandProgress > 0.01f)) {
            if (radialState == RadialD1State.OPEN_TAP) {
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .clickable(
                            interactionSource = remember { MutableInteractionSource() },
                            indication = null,
                        ) {
                            radialState = RadialD1State.IDLE
                            hoveredChannel = null
                        },
                )
            }

            // Corner-anchored radial fan veil (R + 46dp) keeping underlying page crisp & readable
            Canvas(modifier = Modifier.fillMaxSize()) {
                val veilRadius = (expandedRadiusPx + 46.dp.toPx()) * expandProgress.coerceAtLeast(0.05f)
                val veilCenter = Offset(originX, originY)
                drawCircle(
                    brush = Brush.radialGradient(
                        0.0f to cs.bg.copy(alpha = (if (cs.isDark) 0.90f else 0.88f) * expandProgress),
                        0.68f to cs.bg.copy(alpha = (if (cs.isDark) 0.56f else 0.52f) * expandProgress),
                        1.0f to Color.Transparent,
                        center = veilCenter,
                        radius = veilRadius,
                    ),
                    radius = veilRadius,
                    center = veilCenter,
                )
            }

            // 6 glass nodes along R = 205dp arc
            for (spec in RadialD1Geometry.NODE_SPECS) {
                val (dx, dy) = RadialD1Geometry.nodeCenterOffsetFromOrigin(
                    angleDeg = spec.angleDeg,
                    radiusPx = expandedRadiusPx * expandProgress,
                )
                val centerX = originX + dx
                val centerY = originY + dy
                val isSelected = spec.channel == activeChannel
                val isHovered = spec.channel == hoveredChannel
                val nodeScale by animateFloatAsState(
                    targetValue = if (isHovered) 1.14f else 1f,
                    animationSpec = spring(stiffness = Spring.StiffnessMediumLow),
                    label = "d1NodeScale_${spec.channel.id}",
                )

                Box(
                    modifier = Modifier
                        .offset {
                            IntOffset(
                                x = (centerX - nodeSizePx / 2f).roundToInt(),
                                y = (centerY - nodeSizePx / 2f).roundToInt(),
                            )
                        }
                        .size(RadialD1Geometry.NODE_SIZE_DP.dp)
                        .graphicsLayer {
                            scaleX = nodeScale * (0.4f + 0.6f * expandProgress)
                            scaleY = nodeScale * (0.4f + 0.6f * expandProgress)
                            alpha = expandProgress.coerceIn(0f, 1f)
                        }
                        .clip(CircleShape)
                        .background(
                            when {
                                isHovered -> cs.red
                                isSelected -> cs.anchor
                                else -> cs.cardGlass
                            },
                        )
                        .border(
                            width = if (isSelected || isHovered) 1.5.dp else 1.dp,
                            color = when {
                                isHovered -> cs.red
                                isSelected -> cs.red
                                else -> cs.borderStrong
                            },
                            shape = CircleShape,
                        )
                        .then(
                            if (radialState == RadialD1State.OPEN_TAP) {
                                Modifier.clickable {
                                    radialState = RadialD1State.IDLE
                                    hoveredChannel = null
                                    onSelectChannel(spec.channel)
                                }
                            } else {
                                Modifier
                            },
                        )
                        .semantics { contentDescription = "切换至${spec.channel.label}" },
                    contentAlignment = Alignment.Center,
                ) {
                    Column(
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(1.dp),
                    ) {
                        WorkbenchIcon(
                            imageVector = channelIconFor(spec.channel),
                            size = 16.dp,
                            tint = when {
                                isHovered -> cs.redInk
                                isSelected -> cs.anchorInk
                                else -> cs.ink
                            },
                        )
                        Text(
                            text = spec.channel.label,
                            fontSize = 9.5.sp,
                            fontWeight = FontWeight.Bold,
                            color = when {
                                isHovered -> cs.redInk
                                isSelected -> cs.anchorInk
                                else -> cs.ink2
                            },
                            maxLines = 1,
                        )
                    }
                }
            }
        }

        // Bottom-right quarter-pie bezel trigger (exact polar hit zone, stable pointerInput(Unit) coroutine)
        if (!hidden) {
            val pieModifier = Modifier
                .align(Alignment.BottomEnd)
                .size(RadialD1Geometry.IDLE_PIE_SIZE_DP.dp)
                .pointerInput(Unit) {
                    awaitEachGesture {
                        val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
                        val insidePie = RadialD1Geometry.isInsideQuarterPie(
                            localX = down.position.x,
                            localY = down.position.y,
                            boxWidth = size.width.toFloat(),
                            boxHeight = size.height.toFloat(),
                            radiusPx = currentIdlePieSizePx,
                        )
                        if (!insidePie) {
                            // Never consume pointer events in the transparent upper-left triangle!
                            return@awaitEachGesture
                        }

                        down.consume()

                        val wasOpenTap = currentRadialState == RadialD1State.OPEN_TAP
                        val downTimeMs = down.uptimeMillis
                        val startPos = down.position
                        var lastHovered: CycleKitChannel? = null
                        var finishedNormally = false

                        // 0ms immediate fan expansion on press (matches cyclestop-6ch-master-demo)
                        if (!wasOpenTap) {
                            radialState = RadialD1State.HOLD_DRAG
                            hoveredChannel = null
                            haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                        }

                        try {
                            while (true) {
                                val event = awaitPointerEvent(PointerEventPass.Initial)
                                val change = event.changes.firstOrNull { it.id == down.id } ?: break
                                change.consume()

                                val movedPx = hypot(
                                    (change.position.x - startPos.x).toDouble(),
                                    (change.position.y - startPos.y).toDouble(),
                                ).toFloat()
                                val elapsedMs = change.uptimeMillis - downTimeMs

                                if (wasOpenTap && movedPx > currentDragThresholdPx && currentRadialState != RadialD1State.HOLD_DRAG) {
                                    radialState = RadialD1State.HOLD_DRAG
                                }

                                if (currentRadialState == RadialD1State.HOLD_DRAG || movedPx > currentDragThresholdPx) {
                                    val stagePointerX = (currentStageWidthPx - size.width) + change.position.x
                                    val stagePointerY = (currentStageHeightPx - size.height) + change.position.y
                                    val nextHovered = RadialD1Geometry.resolveHoveredChannel(
                                        pointerX = stagePointerX,
                                        pointerY = stagePointerY,
                                        originX = currentOriginX,
                                        originY = currentOriginY,
                                        cancelRadiusPx = currentCancelRadiusPx,
                                    )
                                    if (nextHovered != lastHovered) {
                                        lastHovered = nextHovered
                                        hoveredChannel = nextHovered
                                        if (nextHovered != null) {
                                            haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                        }
                                    }
                                }

                                if (!change.pressed) {
                                    val (nextState, committedChannel) = RadialD1Geometry.resolveReleaseOutcome(
                                        wasOpenTap = wasOpenTap,
                                        elapsedMs = elapsedMs,
                                        movedPx = movedPx,
                                        dragThresholdPx = currentDragThresholdPx,
                                        hoveredChannel = lastHovered,
                                    )
                                    finishedNormally = true
                                    radialState = nextState
                                    hoveredChannel = null
                                    if (committedChannel != null) {
                                        currentOnSelectChannel(committedChannel)
                                    }
                                    break
                                }
                            }
                        } finally {
                            if (!finishedNormally && currentRadialState == RadialD1State.HOLD_DRAG) {
                                radialState = RadialD1State.IDLE
                                hoveredChannel = null
                            }
                        }
                    }
                }

            val shellScale = 1f + 0.06f * expandProgress
            Box(
                modifier = pieModifier
                    .graphicsLayer {
                        scaleX = shellScale
                        scaleY = shellScale
                    }
                    .clip(BottomRightQuarterPieShape)
                    .background(if (isExpanded) cs.anchor else cs.cardGlass)
                    .semantics {
                        contentDescription = if (isExpanded) {
                            "取消频道切换"
                        } else {
                            "频道轮盘，当前${activeChannel.label}"
                        }
                    },
            ) {
                val activeColor = cs.red
                val inactiveArcColor = cs.ink.copy(alpha = if (cs.isDark) 0.26f else 0.20f)
                val borderColor = if (isExpanded) cs.red else cs.borderStrong

                Canvas(modifier = Modifier.fillMaxSize()) {
                    val radius = minOf(size.width, size.height)
                    val arcInset = 4.dp.toPx()
                    val arcRadius = radius - arcInset
                    val arcRect = Rect(
                        left = size.width - arcRadius,
                        top = size.height - arcRadius,
                        right = size.width + arcRadius,
                        bottom = size.height + arcRadius,
                    )

                    // Subtle quarter-pie inner rim
                    drawArc(
                        color = borderColor,
                        startAngle = 180f,
                        sweepAngle = 90f,
                        useCenter = false,
                        topLeft = Offset(size.width - radius + 0.75.dp.toPx(), size.height - radius + 0.75.dp.toPx()),
                        size = Size((radius - 0.75.dp.toPx()) * 2f, (radius - 0.75.dp.toPx()) * 2f),
                        style = Stroke(width = if (isExpanded) 1.5.dp.toPx() else 1.dp.toPx()),
                    )

                    // 6 bezel micro-arcs
                    val highlightedChannel = hoveredChannel ?: activeChannel
                    for (seg in RadialD1Geometry.BEZEL_SEGMENTS) {
                        val isSegActive = seg.channel == highlightedChannel
                        drawArc(
                            color = if (isSegActive) activeColor else inactiveArcColor,
                            startAngle = seg.composeStartAngleDeg,
                            sweepAngle = seg.composeSweepAngleDeg,
                            useCenter = false,
                            topLeft = arcRect.topLeft,
                            size = arcRect.size,
                            style = Stroke(
                                width = if (isSegActive) 2.6.dp.toPx() else 1.6.dp.toPx(),
                                cap = StrokeCap.Round,
                            ),
                        )
                    }
                }

                // Dynamic corner openHub (matches cyclestop-6ch-master-demo):
                // Idle -> active channel icon; Hold-drag hovered -> target icon + label;
                // Hold-drag deadzone -> × 取消; Open-tap -> × 收起.
                Box(
                    modifier = Modifier
                        .align(Alignment.BottomEnd)
                        .padding(end = 9.dp, bottom = 9.dp)
                        .size(34.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    if (isExpanded) {
                        val target = hoveredChannel
                        Column(
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(1.dp),
                        ) {
                            WorkbenchIcon(
                                imageVector = if (target != null) channelIconFor(target) else WorkbenchIcons.X,
                                size = 14.dp,
                                tint = if (target != null) cs.red else cs.anchorInk,
                            )
                            Text(
                                text = when {
                                    target != null -> target.label
                                    radialState == RadialD1State.OPEN_TAP -> "收起"
                                    else -> "取消"
                                },
                                color = cs.anchorInk,
                                fontSize = 8.5.sp,
                                lineHeight = 10.sp,
                                fontWeight = FontWeight.Bold,
                                maxLines = 1,
                            )
                        }
                    } else {
                        WorkbenchIcon(
                            imageVector = channelIconFor(activeChannel),
                            size = 18.dp,
                            tint = cs.ink,
                        )
                    }
                }
            }
        }
    }
}
