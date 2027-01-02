package cn.cyclestop.cyclekit.ui.components

import android.graphics.Paint
import android.graphics.Typeface
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import cn.cyclestop.cyclekit.ui.theme.CycleStopCockpitColors
import cn.cyclestop.cyclekit.ui.theme.CycleStopRadii
import cn.cyclestop.cyclekit.ui.theme.CycleStopTheme
import cn.cyclestop.cyclekit.ui.theme.CycleStopZones
import cn.cyclestop.cyclekit.ui.theme.tabularStyle
import kotlinx.coroutines.delay
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Lightweight, immutable step descriptor for rendering 1:1 desktop WorkoutThumbnail profiles.
 * Supports STEADY (ERG rectangle), RAMP (trapezoid with multi-zone gradient), and FREE_RIDE.
 */
@Immutable
data class WorkoutProfileStep(
    val id: String,
    val durationSeconds: Int,
    val startFtpRatio: Double? = null,
    val endFtpRatio: Double? = null,
    val isRamp: Boolean = false,
    val name: String = "",
    val cadenceMinRpm: Int? = null,
    val cadenceMaxRpm: Int? = null
)

private const val FREE_RIDE_RATIO = 0.48

private fun timelineZoneTag(step: WorkoutProfileStep, intensityScale: Double): String {
    if (step.startFtpRatio == null && step.endFtpRatio == null) return "FREE"
    val sRatio = (step.startFtpRatio ?: step.endFtpRatio ?: 0.5) * intensityScale
    val eRatio = (step.endFtpRatio ?: step.startFtpRatio ?: sRatio) * intensityScale
    val zStart = CycleStopZones.zoneForFtpRatio(sRatio).id
    val zEnd = CycleStopZones.zoneForFtpRatio(eRatio).id
    return if (step.isRamp && zStart != zEnd) "Z$zStart→Z$zEnd" else "Z$zStart"
}

/**
 * 1:1 Compose Canvas port of `apps/desktop/src/renderer/src/WorkoutThumbnail.tsx` +
 * Desktop `FullWorkoutOverview` cockpit timeline mode.
 *
 * When [cockpitTimelineMode] is true, draws zone tags (`Z1..Z7`/`FREE`) inside step bars,
 * warm gold `#FFE39A` active step highlight border, glowing gold playhead, and supports
 * tapping any step to display a 3-second read-only info bubble (touch replacement for Desktop hover).
 */
@Composable
fun WorkoutThumbnailCanvas(
    steps: List<WorkoutProfileStep>,
    modifier: Modifier = Modifier
        .fillMaxWidth()
        .height(72.dp),
    maxFtpRatio: Double = 1.5,
    progressFraction: Float? = null,
    cockpitStyle: Boolean = false,
    cockpitTimelineMode: Boolean = false,
    activeStepIndex: Int? = null,
    ftpWatts: Int = 250,
    intensityPercent: Int = 100
) {
    val cs = CycleStopTheme.colors
    val density = LocalDensity.current
    val backdropColor = if (cockpitStyle || cockpitTimelineMode) {
        Color(0xFF0C121B)
    } else if (cs.isDark) {
        Color(0xFF121721)
    } else {
        Color(0xFF14181F)
    }
    val freeRideFill = Color(0xFF76C9C4).copy(alpha = 0.28f)
    val freeRideEdge = Color(0xFF76C9C4).copy(alpha = 0.72f)
    val topEdgeColor = Color.White.copy(alpha = 0.36f)
    val stepEdgeDark = Color.Black.copy(alpha = 0.42f)
    val stepEdgeHighlight = Color.White.copy(alpha = 0.14f)
    val baselineColor = Color.White.copy(alpha = 0.16f)

    val intensityScale = intensityPercent.coerceIn(50, 150) / 100.0
    val safeFtp = ftpWatts.coerceAtLeast(80)

    var tappedStepIdx by remember(steps) { mutableStateOf<Int?>(null) }
    var tappedAnchorX by remember { mutableFloatStateOf(0f) }
    var tapNonce by remember { mutableIntStateOf(0) }
    var canvasWidthPx by remember { mutableIntStateOf(1) }

    LaunchedEffect(tappedStepIdx, tapNonce) {
        if (tappedStepIdx != null) {
            delay(3000L)
            tappedStepIdx = null
        }
    }

    val zoneLabelPaint = remember {
        Paint(Paint.ANTI_ALIAS_FLAG).apply {
            typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
            textAlign = Paint.Align.CENTER
            setShadowLayer(2f, 0f, 1f, android.graphics.Color.argb(210, 5, 12, 18))
        }
    }

    val totalDuration = remember(steps) {
        steps.sumOf { max(1, it.durationSeconds) }.toFloat().coerceAtLeast(1f)
    }

    val effectiveMaxRatio = remember(steps, maxFtpRatio, intensityScale, cockpitTimelineMode) {
        if (!cockpitTimelineMode) {
            maxFtpRatio.coerceAtLeast(0.6)
        } else {
            val peak = steps.fold(0.0) { acc, st ->
                val a = (st.startFtpRatio ?: 0.0) * intensityScale
                val b = (st.endFtpRatio ?: st.startFtpRatio ?: 0.0) * intensityScale
                max(acc, max(a, b))
            }
            (peak * 1.08).coerceIn(1.0, 1.55)
        }
    }

    val tapModifier = if (cockpitTimelineMode && steps.isNotEmpty()) {
        Modifier
            .onSizeChanged { canvasWidthPx = it.width.coerceAtLeast(1) }
            .pointerInput(steps, totalDuration) {
                detectTapGestures { offset ->
                    val w = size.width.toFloat().coerceAtLeast(1f)
                    val tapFrac = (offset.x / w).coerceIn(0f, 1f)
                    var acc = 0f
                    var foundIdx = steps.lastIndex
                    for (i in steps.indices) {
                        val dur = max(1, steps[i].durationSeconds).toFloat()
                        val endFrac = (acc + dur) / totalDuration
                        if (tapFrac <= endFrac) {
                            foundIdx = i
                            break
                        }
                        acc += dur
                    }
                    tappedStepIdx = foundIdx
                    tappedAnchorX = offset.x
                    tapNonce += 1
                }
            }
    } else {
        Modifier
    }

    Box(modifier = modifier) {
        Canvas(
            modifier = Modifier
                .matchParentSize()
                .then(tapModifier)
        ) {
            val w = size.width
            val h = size.height
            if (w <= 0f || h <= 0f) return@Canvas

            val corner = CornerRadius(10.dp.toPx().coerceAtMost(h * 0.2f))
            drawRoundRect(
                color = backdropColor,
                size = Size(w, h),
                cornerRadius = corner
            )

            if (steps.isEmpty()) return@Canvas

            val plotTop = if (cockpitTimelineMode) h * 0.12f else h * (14f / 180f)
            val plotBottom = if (cockpitTimelineMode) h * 0.92f else h * (164f / 180f)
            val plotHeight = (plotBottom - plotTop).coerceAtLeast(1f)
            val safeMaxRatio = effectiveMaxRatio.coerceAtLeast(0.6)

            fun ratioToY(ratio: Double): Float {
                val clamped = ratio.coerceIn(0.0, safeMaxRatio)
                val normalized = if (cockpitTimelineMode) {
                    val floor = 0.22
                    val span = max(0.5, safeMaxRatio - floor)
                    ((clamped - floor) / span).coerceIn(0.0, 1.0) * 0.78 + 0.22
                } else {
                    clamped / safeMaxRatio
                }
                return plotBottom - (normalized.toFloat() * plotHeight)
            }

            val playheadX = progressFraction?.let { it.coerceIn(0f, 1f) * w }

            data class ComputedSeg(
                val idx: Int,
                val step: WorkoutProfileStep,
                val x: Float,
                val segW: Float,
                val yStart: Float,
                val yEnd: Float,
                val isFreeRide: Boolean,
                val startRatio: Double,
                val endRatio: Double
            )

            val computed = ArrayList<ComputedSeg>(steps.size)
            var elapsed = 0f
            steps.forEachIndexed { idx, step ->
                val dur = max(1, step.durationSeconds).toFloat()
                val x = (elapsed / totalDuration) * w
                val segW = (dur / totalDuration) * w
                val isFreeRide = step.startFtpRatio == null && step.endFtpRatio == null
                val sRatio = if (isFreeRide) FREE_RIDE_RATIO else ((step.startFtpRatio ?: step.endFtpRatio ?: 0.5) * intensityScale)
                val eRatio = if (isFreeRide) FREE_RIDE_RATIO else ((step.endFtpRatio ?: step.startFtpRatio ?: sRatio) * intensityScale)
                computed.add(
                    ComputedSeg(
                        idx = idx,
                        step = step,
                        x = x,
                        segW = segW,
                        yStart = ratioToY(sRatio),
                        yEnd = ratioToY(eRatio),
                        isFreeRide = isFreeRide,
                        startRatio = sRatio,
                        endRatio = eRatio
                    )
                )
                elapsed += dur
            }

            val surfaceOverlayBrush = Brush.verticalGradient(
                0.0f to Color(0xFFFFF8DC).copy(alpha = 0.12f),
                0.38f to Color(0xFFFFF8DC).copy(alpha = 0.025f),
                1.0f to Color(0xFF001A17).copy(alpha = 0.12f),
                startY = plotTop,
                endY = plotBottom
            )

            zoneLabelPaint.textSize = 9.sp.toPx()
            val barGapPx = if (cockpitTimelineMode) 2.dp.toPx() else 0f
            val topCornerPx = if (cockpitTimelineMode) 3.dp.toPx() else 0f

            for (seg in computed) {
                if (seg.segW <= 0.2f) continue
                val isCurrent = activeStepIndex == seg.idx
                val isComplete = activeStepIndex != null && seg.idx < activeStepIndex
                val inset = if (cockpitTimelineMode && seg.segW > barGapPx + 2f) barGapPx / 2f else 0f
                val drawX = seg.x + inset
                val drawW = (seg.segW - inset * 2f).coerceAtLeast(1f)
                val drawRight = drawX + drawW

                val path = Path().apply {
                    moveTo(drawX, plotBottom)
                    if (cockpitTimelineMode && topCornerPx > 0f && drawW > topCornerPx * 2.5f &&
                        plotBottom - max(seg.yStart, seg.yEnd) > topCornerPx * 2f
                    ) {
                        lineTo(drawX, seg.yStart + topCornerPx)
                        quadraticTo(drawX, seg.yStart, drawX + topCornerPx, seg.yStart)
                        lineTo(drawRight - topCornerPx, seg.yEnd)
                        quadraticTo(drawRight, seg.yEnd, drawRight, seg.yEnd + topCornerPx)
                    } else {
                        lineTo(drawX, seg.yStart)
                        lineTo(drawRight, seg.yEnd)
                    }
                    lineTo(drawRight, plotBottom)
                    close()
                }

                if (seg.isFreeRide) {
                    val rectH = (plotBottom - seg.yStart).coerceAtLeast(0f)
                    drawRoundRect(
                        color = freeRideFill,
                        topLeft = Offset(drawX, seg.yStart),
                        size = Size(drawW, rectH),
                        cornerRadius = CornerRadius(3.dp.toPx())
                    )
                    drawLine(
                        color = if (isCurrent) CycleStopCockpitColors.gold else freeRideEdge,
                        start = Offset(drawX, seg.yStart),
                        end = Offset(drawRight, seg.yEnd),
                        strokeWidth = if (isCurrent) 2.2f else 1.5f
                    )
                } else {
                    val stops = CycleStopZones.buildZoneColorStops(seg.startRatio, seg.endRatio)
                        .map { it.offset to it.color }
                        .toTypedArray()
                    val segBrush = Brush.horizontalGradient(
                        colorStops = stops,
                        startX = drawX,
                        endX = drawRight.coerceAtLeast(drawX + 1f)
                    )

                    if (playheadX != null) {
                        drawPath(path = path, brush = segBrush, alpha = 0.28f)
                        val clipRight = playheadX.coerceIn(drawX, drawRight)
                        if (clipRight > drawX) {
                            clipRect(left = drawX, top = 0f, right = clipRight, bottom = h) {
                                drawPath(path = path, brush = segBrush, alpha = if (isCurrent) 0.92f else 0.86f)
                                drawPath(path = path, brush = surfaceOverlayBrush)
                            }
                        }
                    } else {
                        drawPath(path = path, brush = segBrush)
                        drawPath(path = path, brush = surfaceOverlayBrush)
                    }

                    drawLine(
                        color = if (isCurrent) CycleStopCockpitColors.gold else topEdgeColor,
                        start = Offset(drawX, seg.yStart),
                        end = Offset(drawRight, seg.yEnd),
                        strokeWidth = if (isCurrent) 2.2f else 1.4f
                    )
                }

                // Current step warm gold highlight frame (Desktop D1 / FullWorkoutOverview parity)
                if (cockpitTimelineMode && isCurrent) {
                    drawPath(
                        path = path,
                        color = CycleStopCockpitColors.gold.copy(alpha = 0.34f),
                        style = Stroke(width = 4.dp.toPx())
                    )
                    drawPath(
                        path = path,
                        color = CycleStopCockpitColors.gold,
                        style = Stroke(width = 1.6.dp.toPx())
                    )
                }

                // In-bar Zx / Zx→Zy / FREE tag
                if (cockpitTimelineMode && drawW >= 20.dp.toPx()) {
                    val tag = timelineZoneTag(seg.step, intensityScale)
                    val labelX = drawX + drawW / 2f
                    val barH = plotBottom - max(seg.yStart, seg.yEnd)
                    if (barH >= 13.dp.toPx()) {
                        drawIntoCanvas { canvas ->
                            zoneLabelPaint.color = if (isCurrent || isComplete) {
                                Color.White.toArgb()
                            } else {
                                Color(0xD8F3F2ED).toArgb()
                            }
                            canvas.nativeCanvas.drawText(
                                tag,
                                labelX,
                                plotBottom - 4.dp.toPx(),
                                zoneLabelPaint
                            )
                        }
                    }
                }
            }

            // Step vertical dividers (only in non-gapped thumbnail mode; cockpit timeline uses 2dp breathing gaps)
            if (!cockpitTimelineMode) {
                for (i in 1 until computed.size) {
                    val prev = computed[i - 1]
                    val curr = computed[i]
                    val boundaryTop = min(prev.yEnd, curr.yStart)
                    drawLine(
                        color = stepEdgeDark,
                        start = Offset(curr.x, boundaryTop),
                        end = Offset(curr.x, plotBottom),
                        strokeWidth = 1.1f
                    )
                    drawLine(
                        color = stepEdgeHighlight,
                        start = Offset(curr.x + 1f, boundaryTop),
                        end = Offset(curr.x + 1f, plotBottom),
                        strokeWidth = 0.9f
                    )
                }
            }

            // Baseline
            drawLine(
                color = baselineColor,
                start = Offset(0f, plotBottom),
                end = Offset(w, plotBottom),
                strokeWidth = 1.2f
            )

            // Glowing gold Playhead indicator
            if (playheadX != null) {
                val topY = plotTop * 0.45f
                if (cockpitTimelineMode) {
                    drawLine(
                        color = CycleStopCockpitColors.gold.copy(alpha = 0.35f),
                        start = Offset(playheadX, topY),
                        end = Offset(playheadX, plotBottom),
                        strokeWidth = 6.dp.toPx()
                    )
                }
                drawLine(
                    color = CycleStopCockpitColors.gold,
                    start = Offset(playheadX, topY),
                    end = Offset(playheadX, plotBottom),
                    strokeWidth = 2.2.dp.toPx()
                )
                if (cockpitTimelineMode) {
                    drawCircle(
                        color = CycleStopCockpitColors.gold.copy(alpha = 0.38f),
                        radius = 6.5.dp.toPx(),
                        center = Offset(playheadX, topY)
                    )
                }
                drawCircle(
                    color = CycleStopCockpitColors.gold,
                    radius = 3.5.dp.toPx(),
                    center = Offset(playheadX, topY)
                )
            }
        }

        // Read-only 3s info bubble when user taps a step on tablet (replaces Desktop hover tooltip)
        val inspectIdx = tappedStepIdx
        if (cockpitTimelineMode && inspectIdx != null && inspectIdx in steps.indices) {
            val step = steps[inspectIdx]
            val isFree = step.startFtpRatio == null && step.endFtpRatio == null
            val targetText = if (isFree) {
                "FREE RIDE"
            } else {
                val sRaw = step.startFtpRatio ?: step.endFtpRatio ?: 0.5
                val eRaw = step.endFtpRatio ?: step.startFtpRatio ?: sRaw
                val sW = (safeFtp * sRaw * intensityScale).roundToInt()
                val eW = (safeFtp * eRaw * intensityScale).roundToInt()
                val pctStr = if (sRaw != eRaw) "${(sRaw * 100).roundToInt()}–${(eRaw * 100).roundToInt()}% FTP" else "${(sRaw * 100).roundToInt()}% FTP"
                val wStr = if (sW != eW) "$sW–$eW W" else "$sW W"
                "${if (step.isRamp) "RAMP · " else ""}$wStr · $pctStr"
            }
            val cadStr = when {
                step.cadenceMinRpm != null && step.cadenceMaxRpm != null && step.cadenceMinRpm != step.cadenceMaxRpm ->
                    "${step.cadenceMinRpm}–${step.cadenceMaxRpm} rpm"
                step.cadenceMinRpm != null -> "${step.cadenceMinRpm} rpm"
                else -> "自主踏频"
            }
            val bubbleW = with(density) { 210.dp.toPx() }
            val bubbleX = (tappedAnchorX - bubbleW / 2f)
                .coerceIn(0f, (canvasWidthPx - bubbleW).coerceAtLeast(0f))
                .roundToInt()
            val bubbleOffsetY = with(density) { (-62).dp.roundToPx() }

            Surface(
                color = CycleStopCockpitColors.glassStrong,
                shape = RoundedCornerShape(CycleStopRadii.md),
                border = BorderStroke(1.dp, CycleStopCockpitColors.gold.copy(alpha = 0.55f)),
                modifier = Modifier
                    .align(Alignment.TopStart)
                    .offset { IntOffset(bubbleX, bubbleOffsetY) }
                    .widthIn(min = 168.dp, max = 228.dp)
            ) {
                Column(
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                    verticalArrangement = Arrangement.spacedBy(2.dp)
                ) {
                    Text(
                        text = step.name.ifBlank { "阶段 ${inspectIdx + 1}" },
                        color = CycleStopCockpitColors.ink,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Bold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                    Text(
                        text = targetText,
                        style = tabularStyle(
                            TextStyle(
                                color = CycleStopCockpitColors.gold,
                                fontSize = 10.sp,
                                fontWeight = FontWeight.Bold
                            )
                        ),
                        maxLines = 1
                    )
                    Text(
                        text = "${formatRideDuration(step.durationSeconds.toDouble())} · $cadStr",
                        style = tabularStyle(
                            TextStyle(
                                color = CycleStopCockpitColors.muted,
                                fontSize = 10.sp
                            )
                        ),
                        maxLines = 1
                    )
                }
            }
        }
    }
}

/**
 * Full-width Desktop-parity `FullWorkoutOverview` bar for the 3D & 2D course cockpit.
 *
 * Height measurement convention (Codex P2-3, unified with iPadOS `CockpitWorkoutHudLayout`):
 * - [barHeightDp] specifies the **inner zone-bar canvas height** (`68dp` standard for
 *   viewport height >= `700dp`, `56dp` compact fallback for `< 700dp`).
 * - The outer card adds `~34dp` chrome (`WORKOUT / PROFILE` header row + 5dp spacing + 14dp
 *   vertical padding), matching iPadOS `timelineCanvasHeight + timelineChromeOverhead`.
 */
@Composable
fun FullWorkoutOverviewBar(
    steps: List<WorkoutProfileStep>,
    elapsedSeconds: Double,
    totalSeconds: Int,
    activeStepIndex: Int?,
    ftpWatts: Int,
    intensityPercent: Int,
    modifier: Modifier = Modifier,
    barHeightDp: Int = 68
) {
    if (steps.isEmpty()) return
    val safeTotal = totalSeconds.coerceAtLeast(1)
    val progress = (elapsedSeconds / safeTotal.toDouble()).toFloat().coerceIn(0f, 1f)
    Surface(
        color = CycleStopCockpitColors.glassStrong,
        shape = RoundedCornerShape(CycleStopRadii.lg),
        border = BorderStroke(1.dp, CycleStopCockpitColors.border),
        modifier = modifier.fillMaxWidth()
    ) {
        Column(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp),
            verticalArrangement = Arrangement.spacedBy(5.dp)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = "WORKOUT / PROFILE",
                    color = CycleStopCockpitColors.muted,
                    fontSize = 10.sp,
                    fontWeight = FontWeight.Bold,
                    letterSpacing = 1.4.sp
                )
                Text(
                    text = "${formatRideDuration(elapsedSeconds)} / ${formatRideDuration(safeTotal.toDouble())}",
                    style = tabularStyle(
                        TextStyle(
                            color = CycleStopCockpitColors.gold,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.Bold
                        )
                    )
                )
            }
            WorkoutThumbnailCanvas(
                steps = steps,
                progressFraction = progress,
                cockpitStyle = true,
                cockpitTimelineMode = true,
                activeStepIndex = activeStepIndex,
                ftpWatts = ftpWatts,
                intensityPercent = intensityPercent,
                modifier = Modifier
                    .fillMaxWidth()
                    .height(barHeightDp.dp)
            )
        }
    }
}

/**
 * Ultra-thin 7dp 7-zone micro progress strip for Minimal HUD mode (Diana delta spec v2 Section 1.3).
 * Shows ONLY proportional zone color segments and glowing gold Playhead — zero header text or Zx labels.
 */
@Composable
fun MicroWorkoutProgressStrip(
    steps: List<WorkoutProfileStep>,
    elapsedSeconds: Double,
    totalSeconds: Int,
    intensityPercent: Int,
    modifier: Modifier = Modifier
) {
    if (steps.isEmpty()) return
    val safeTotal = totalSeconds.coerceAtLeast(1)
    val progress = (elapsedSeconds / safeTotal.toDouble()).toFloat().coerceIn(0f, 1f)
    val intensityScale = intensityPercent.coerceIn(50, 150) / 100.0
    val totalDuration = remember(steps) {
        steps.sumOf { max(1, it.durationSeconds) }.toFloat().coerceAtLeast(1f)
    }

    Canvas(
        modifier = modifier
            .fillMaxWidth()
            .height(7.dp)
    ) {
        val w = size.width
        val h = size.height
        if (w <= 2f || h <= 1f) return@Canvas
        val radius = CornerRadius(h / 2f)

        drawRoundRect(
            color = Color(0xE00D121A),
            size = Size(w, h),
            cornerRadius = radius
        )

        var acc = 0f
        val gap = 1.5.dp.toPx()
        steps.forEach { step ->
            val dur = max(1, step.durationSeconds).toFloat()
            val x = (acc / totalDuration) * w
            val segW = ((dur / totalDuration) * w - gap).coerceAtLeast(1f)
            val isFree = step.startFtpRatio == null && step.endFtpRatio == null
            val ratio = max(step.startFtpRatio ?: 0.0, step.endFtpRatio ?: 0.0) * intensityScale
            val color = if (isFree) Color(0xFF76C9C4) else CycleStopZones.zoneColorForFtpRatio(ratio)
            drawRoundRect(
                color = color.copy(alpha = 0.88f),
                topLeft = Offset(x, 0.5.dp.toPx()),
                size = Size(segW, (h - 1.dp.toPx()).coerceAtLeast(1f)),
                cornerRadius = CornerRadius(2.dp.toPx())
            )
            acc += dur
        }

        drawRoundRect(
            color = Color.White.copy(alpha = 0.12f),
            size = Size(w, h),
            cornerRadius = radius,
            style = Stroke(width = 0.8.dp.toPx())
        )

        val playheadX = (progress * w).coerceIn(2.dp.toPx(), (w - 2.dp.toPx()).coerceAtLeast(2.dp.toPx()))
        drawLine(
            color = CycleStopCockpitColors.gold.copy(alpha = 0.45f),
            start = Offset(playheadX, -2.dp.toPx()),
            end = Offset(playheadX, h + 2.dp.toPx()),
            strokeWidth = 5.dp.toPx()
        )
        drawLine(
            color = CycleStopCockpitColors.gold,
            start = Offset(playheadX, -2.5.dp.toPx()),
            end = Offset(playheadX, h + 2.5.dp.toPx()),
            strokeWidth = 2.2.dp.toPx()
        )
    }
}
