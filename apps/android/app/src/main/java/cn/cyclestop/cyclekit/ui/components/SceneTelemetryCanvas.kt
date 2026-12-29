package cn.cyclestop.cyclekit.ui.components

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import cn.cyclestop.cyclekit.catalog.CatalogRoute
import cn.cyclestop.cyclekit.ui.theme.CycleStopCockpitColors
import cn.cyclestop.cyclekit.ui.theme.CycleStopRadii
import cn.cyclestop.cyclekit.ui.theme.CycleStopZones
import cn.cyclestop.cyclekit.ui.theme.tabularStyle
import java.util.Locale
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.roundToInt

private const val MAX_PROFILE_SAMPLES = 48

private fun sliceGradeColor(gradePercent: Float): Color {
    if (gradePercent < -0.5f) return Color(0xFF3B82C4)
    return CycleStopZones.gradeColorForPercent(gradePercent.toDouble())
}

private fun sampleIndices(count: Int, maxSamples: Int): IntArray {
    if (count <= 0) return IntArray(0)
    if (count <= maxSamples) return IntArray(count) { it }
    val step = (count - 1).toDouble() / (maxSamples - 1).toDouble()
    return IntArray(maxSamples) { i -> (i * step).roundToInt().coerceIn(0, count - 1) }
}

/**
 * Interpolated route telemetry reading for a single-finger horizontal scrub position along the
 * elevation profile (Blueprint §3.3).
 */
@Immutable
data class SceneScrubSample(
    val fraction: Float,
    val distanceKm: Double,
    val elevationMeters: Double,
    val gradePercent: Double,
    val elevNorm: Float,
)

/**
 * Pure JVM scrubber math for [SceneTelemetryCanvas] so cursor interpolation is 100% unit-testable.
 */
object SceneTelemetryScrubber {
    fun sampleAtFraction(route: CatalogRoute, rawFraction: Float): SceneScrubSample? {
        val count = route.profilePointCount
        if (count < 2 || route.profileY.size < count || route.profileGrade.size < count) {
            return null
        }
        val f = if (rawFraction.isFinite()) rawFraction.coerceIn(0f, 1f) else 0f
        val exactIdx = f * (count - 1)
        val lo = exactIdx.toInt().coerceIn(0, count - 1)
        val hi = (lo + 1).coerceIn(0, count - 1)
        val t = (exactIdx - lo).coerceIn(0f, 1f)

        val yVal = route.profileY[lo] + (route.profileY[hi] - route.profileY[lo]) * t
        val gradeVal = route.profileGrade[lo] + (route.profileGrade[hi] - route.profileGrade[lo]) * t

        var minY = Float.POSITIVE_INFINITY
        var maxY = Float.NEGATIVE_INFINITY
        for (i in 0 until count) {
            val y = route.profileY[i]
            if (y < minY) minY = y
            if (y > maxY) maxY = y
        }
        val spanY = max(10f, maxY - minY)
        val elevNorm = (((yVal - minY) / spanY) * 0.86f + 0.08f).coerceIn(0.04f, 0.98f)
        val distMeters = (route.distanceMeters.coerceAtLeast(0.0)) * f.toDouble()

        return SceneScrubSample(
            fraction = f,
            distanceKm = distMeters / 1000.0,
            elevationMeters = yVal.toDouble(),
            gradePercent = gradeVal.toDouble(),
            elevNorm = elevNorm,
        )
    }

    fun formatScrubBadgeText(sample: SceneScrubSample): String {
        val sign = if (sample.gradePercent > 0.05) "+" else ""
        return String.format(
            Locale.US,
            "%.1f km · %.0f m · %s%.1f%%",
            sample.distanceKm,
            sample.elevationMeters,
            sign,
            sample.gradePercent,
        )
    }
}

private data class SampledTelemetryGeometry(
    val normX: FloatArray, // 0f..1f in normalized minimap space
    val normZ: FloatArray, // 0f..1f in normalized minimap space
    val elevNorm: FloatArray, // 0.08f..0.94f
    val grades: FloatArray,
    val isClosedLoop: Boolean,
)

private fun buildTelemetryGeometry(route: CatalogRoute): SampledTelemetryGeometry {
    val count = route.profilePointCount
    if (count <= 1) {
        return SampledTelemetryGeometry(
            normX = FloatArray(0),
            normZ = FloatArray(0),
            elevNorm = FloatArray(0),
            grades = FloatArray(0),
            isClosedLoop = route.segmentId.contains("loop"),
        )
    }
    val indices = sampleIndices(count, MAX_PROFILE_SAMPLES)
    val n = indices.size

    var minX = Float.POSITIVE_INFINITY
    var maxX = Float.NEGATIVE_INFINITY
    var minZ = Float.POSITIVE_INFINITY
    var maxZ = Float.NEGATIVE_INFINITY
    var minY = Float.POSITIVE_INFINITY
    var maxY = Float.NEGATIVE_INFINITY

    for (idx in indices) {
        val x = route.profileX[idx]
        val y = route.profileY[idx]
        val z = route.profileZ[idx]
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (z < minZ) minZ = z
        if (z > maxZ) maxZ = z
        if (y < minY) minY = y
        if (y > maxY) maxY = y
    }

    val spanXZ = max(1f, max(maxX - minX, maxZ - minZ))
    val offsetX = (1f - (maxX - minX) / spanXZ) / 2f
    val offsetZ = (1f - (maxZ - minZ) / spanXZ) / 2f
    val spanY = max(10f, maxY - minY)

    val normX = FloatArray(n)
    val normZ = FloatArray(n)
    val elevNorm = FloatArray(n)
    val grades = FloatArray(n)

    for (i in 0 until n) {
        val idx = indices[i]
        normX[i] = offsetX + (route.profileX[idx] - minX) / spanXZ
        normZ[i] = offsetZ + (route.profileZ[idx] - minZ) / spanXZ
        elevNorm[i] = (((route.profileY[idx] - minY) / spanY) * 0.86f + 0.08f).coerceIn(0.04f, 0.98f)
        grades[i] = route.profileGrade[idx]
    }

    val dx = (normX.last() - normX.first()).toDouble()
    val dz = (normZ.last() - normZ.first()).toDouble()
    val isClosedLoop = route.segmentId.contains("loop") || hypot(dx, dz) < 0.08

    return SampledTelemetryGeometry(
        normX = normX,
        normZ = normZ,
        elevNorm = elevNorm,
        grades = grades,
        isClosedLoop = isClosedLoop,
    )
}

/**
 * 1:1 Compose Canvas port of `SceneTelemetryVisual` with optional single-finger horizontal scrub
 * cursor (`interactiveScrub = true`, Blueprint §3.3).
 *
 * When scrubbing, a high-contrast floating readout pill renders above the cursor line (clamped
 * inside canvas bounds) displaying distance (`km`), elevation (`m`), and instant grade (`%`) so
 * the user's finger never occludes telemetry values.
 */
@Composable
fun SceneTelemetryCanvas(
    route: CatalogRoute,
    modifier: Modifier = Modifier,
    compact: Boolean = false,
    height: Dp = if (compact) 92.dp else 116.dp,
    hideEndLabel: Boolean = false,
    interactiveScrub: Boolean = false,
    showMinimap: Boolean = true,
    onScrubSampleChanged: ((SceneScrubSample?) -> Unit)? = null,
) {
    val geom = remember(route.segmentId, route.profilePointCount) {
        buildTelemetryGeometry(route)
    }
    var scrubFraction by remember(route.segmentId, interactiveScrub) { mutableStateOf<Float?>(null) }
    val scrubSample = remember(route.segmentId, scrubFraction) {
        scrubFraction?.let { SceneTelemetryScrubber.sampleAtFraction(route, it) }
    }
    LaunchedEffect(scrubSample) {
        onScrubSampleChanged?.invoke(scrubSample)
    }

    val badgeTextPaint = remember {
        android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG).apply {
            typeface = android.graphics.Typeface.create(android.graphics.Typeface.DEFAULT, android.graphics.Typeface.BOLD)
            textAlign = android.graphics.Paint.Align.CENTER
        }
    }

    val distanceKm = String.format(Locale.US, "%.1f", route.distanceMeters / 1000.0)
    val ascentM = route.elevationGainMeters.roundToInt()
    val startLabel = route.sectors.firstOrNull()?.name ?: "起点"
    val endLabel = route.sectors.lastOrNull()?.name ?: "终点"

    Row(
        modifier = modifier
            .fillMaxWidth()
            .height(height)
            .background(Color(0xFF0C121B), RoundedCornerShape(CycleStopRadii.sm))
            .padding(horizontal = if (compact) 8.dp else 10.dp, vertical = if (compact) 6.dp else 8.dp),
        horizontalArrangement = Arrangement.spacedBy(if (compact) 8.dp else 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        // Optional Left: 2D Route Minimap (highlights scrubbed position dot when active)
        if (showMinimap) {
            Canvas(
                modifier = Modifier
                    .width(if (compact) 74.dp else 94.dp)
                    .fillMaxHeight(),
            ) {
                val w = size.width
                val h = size.height
                if (w <= 0f || h <= 0f || geom.normX.size < 2) return@Canvas

                val pad = (minOf(w, h) * 0.12f).coerceAtLeast(6f)
                val innerW = (w - pad * 2f).coerceAtLeast(1f)
                val innerH = (h - pad * 2f).coerceAtLeast(1f)

                val path = Path()
                for (i in geom.normX.indices) {
                    val px = pad + geom.normX[i] * innerW
                    val py = pad + geom.normZ[i] * innerH
                    if (i == 0) path.moveTo(px, py) else path.lineTo(px, py)
                }

                drawPath(
                    path = path,
                    color = CycleStopCockpitColors.cyan.copy(alpha = 0.25f),
                    style = Stroke(width = 5.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round),
                )
                drawPath(
                    path = path,
                    color = CycleStopCockpitColors.cyan,
                    style = Stroke(width = 2.2.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round),
                )

                val startPt = Offset(pad + geom.normX.first() * innerW, pad + geom.normZ.first() * innerH)
                val endPt = Offset(pad + geom.normX.last() * innerW, pad + geom.normZ.last() * innerH)
                val dotRadius = if (compact) 3.4.dp.toPx() else 4.dp.toPx()

                drawCircle(color = CycleStopCockpitColors.bg, radius = dotRadius + 1.3.dp.toPx(), center = startPt)
                drawCircle(color = Color(0xFF22C55E), radius = dotRadius, center = startPt)

                if (!geom.isClosedLoop) {
                    drawCircle(color = CycleStopCockpitColors.bg, radius = dotRadius + 1.3.dp.toPx(), center = endPt)
                    drawCircle(color = CycleStopCockpitColors.red, radius = dotRadius, center = endPt)
                }

                // Highlight scrubbed position on minimap
                val f = scrubFraction
                if (f != null) {
                    val idx = ((geom.normX.size - 1) * f).roundToInt().coerceIn(0, geom.normX.lastIndex)
                    val pt = Offset(pad + geom.normX[idx] * innerW, pad + geom.normZ[idx] * innerH)
                    drawCircle(color = Color.White, radius = 5.dp.toPx(), center = pt)
                    drawCircle(color = Color(0xFFFDE047), radius = 3.2.dp.toPx(), center = pt)
                }
            }
        }

        // Right: Meta header + 5-grade elevation profile + optional scrub readout + foot labels
        Column(
            modifier = Modifier
                .weight(1f)
                .fillMaxHeight(),
            verticalArrangement = Arrangement.SpaceBetween,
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
                        color = Color.White.copy(alpha = 0.10f),
                        shape = RoundedCornerShape(CycleStopRadii.xs),
                    ) {
                        Text(
                            text = route.climbCategoryLabel,
                            color = CycleStopCockpitColors.gold,
                            fontSize = if (compact) 9.sp else 10.sp,
                            fontWeight = FontWeight.Bold,
                            modifier = Modifier.padding(horizontal = 5.dp, vertical = 1.dp),
                        )
                    }
                    if (interactiveScrub) {
                        Text(
                            text = if (scrubSample != null) {
                                SceneTelemetryScrubber.formatScrubBadgeText(scrubSample)
                            } else {
                                "单指横向拖扫查看坡度"
                            },
                            style = tabularStyle(
                                TextStyle(
                                    color = if (scrubSample != null) {
                                        sliceGradeColor(scrubSample.gradePercent.toFloat())
                                    } else {
                                        CycleStopCockpitColors.muted
                                    },
                                    fontSize = 10.5.sp,
                                    fontWeight = FontWeight.Bold,
                                ),
                            ),
                            maxLines = 1,
                        )
                    }
                }
                Text(
                    text = "全程 $distanceKm km · +${ascentM} m",
                    style = tabularStyle(
                        TextStyle(
                            color = CycleStopCockpitColors.muted,
                            fontSize = if (compact) 10.sp else 11.sp,
                            fontWeight = FontWeight.Medium,
                        ),
                    ),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }

            val scrubModifier = if (interactiveScrub) {
                Modifier
                    .pointerInput(route.segmentId) {
                        detectTapGestures { offset ->
                            if (size.width > 0) {
                                scrubFraction = (offset.x / size.width.toFloat()).coerceIn(0f, 1f)
                            }
                        }
                    }
                    .pointerInput(route.segmentId) {
                        detectHorizontalDragGestures(
                            onDragStart = { offset ->
                                if (size.width > 0) {
                                    scrubFraction = (offset.x / size.width.toFloat()).coerceIn(0f, 1f)
                                }
                            },
                            onHorizontalDrag = { change, _ ->
                                change.consume()
                                if (size.width > 0) {
                                    scrubFraction = (change.position.x / size.width.toFloat()).coerceIn(0f, 1f)
                                }
                            },
                        )
                    }
            } else {
                Modifier
            }

            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .weight(1f)
                    .padding(vertical = 2.dp)
                    .then(scrubModifier),
            ) {
                Canvas(modifier = Modifier.fillMaxSize()) {
                    val w = size.width
                    val h = size.height
                    if (w <= 0f || h <= 0f) return@Canvas

                    val padTop = if (interactiveScrub) (h * 0.24f).coerceAtLeast(22.dp.toPx()) else (h * 0.14f).coerceAtLeast(4f)
                    val padBottom = 3f
                    val usableH = (h - padTop - padBottom).coerceAtLeast(1f)
                    val dashEffect = PathEffect.dashPathEffect(floatArrayOf(6f, 6f), 0f)

                    drawLine(
                        color = Color.White.copy(alpha = 0.08f),
                        start = Offset(0f, padTop + usableH * 0.25f),
                        end = Offset(w, padTop + usableH * 0.25f),
                        strokeWidth = 1f,
                        pathEffect = dashEffect,
                    )
                    drawLine(
                        color = Color.White.copy(alpha = 0.08f),
                        start = Offset(0f, padTop + usableH * 0.60f),
                        end = Offset(w, padTop + usableH * 0.60f),
                        strokeWidth = 1f,
                        pathEffect = dashEffect,
                    )
                    drawLine(
                        color = Color.White.copy(alpha = 0.16f),
                        start = Offset(0f, h - padBottom),
                        end = Offset(w, h - padBottom),
                        strokeWidth = 1f,
                    )

                    val n = geom.elevNorm.size
                    if (n < 2) return@Canvas

                    val segCount = (n - 1).coerceAtLeast(1)
                    val dx = w / segCount.toFloat()
                    fun yOf(norm: Float): Float = (h - padBottom) - norm.coerceIn(0f, 1f) * usableH

                    val outline = Path()
                    for (i in 0 until segCount) {
                        val x1 = i * dx
                        val x2 = (i + 1) * dx
                        val y1 = yOf(geom.elevNorm[i])
                        val y2 = yOf(geom.elevNorm[i + 1])

                        val poly = Path().apply {
                            moveTo(x1, h - padBottom)
                            lineTo(x1, y1)
                            lineTo(x2, y2)
                            lineTo(x2, h - padBottom)
                            close()
                        }
                        drawPath(
                            path = poly,
                            color = sliceGradeColor(geom.grades[i + 1]).copy(alpha = 0.88f),
                        )
                        drawLine(
                            color = Color(0x730A0E14),
                            start = Offset(x2, y2),
                            end = Offset(x2, h - padBottom),
                            strokeWidth = 0.7f,
                        )

                        if (i == 0) outline.moveTo(x1, y1)
                        outline.lineTo(x2, y2)
                    }

                    drawPath(
                        path = outline,
                        color = Color(0xD9F6F5F0),
                        style = Stroke(width = 1.5.dp.toPx(), join = StrokeJoin.Round, cap = StrokeCap.Round),
                    )

                    // Single-finger horizontal scrub cursor + top anti-occlusion floating badge
                    val sample = scrubSample
                    if (interactiveScrub && sample != null) {
                        val cx = (sample.fraction * w).coerceIn(2f, w - 2f)
                        val cy = yOf(sample.elevNorm)
                        val gradeColor = sliceGradeColor(sample.gradePercent.toFloat())

                        drawLine(
                            color = Color.White.copy(alpha = 0.86f),
                            start = Offset(cx, padTop - 4.dp.toPx()),
                            end = Offset(cx, h - padBottom),
                            strokeWidth = 1.5.dp.toPx(),
                        )
                        drawCircle(color = Color(0xFF0C121B), radius = 5.5.dp.toPx(), center = Offset(cx, cy))
                        drawCircle(color = gradeColor, radius = 3.6.dp.toPx(), center = Offset(cx, cy))

                        val label = SceneTelemetryScrubber.formatScrubBadgeText(sample)
                        badgeTextPaint.textSize = 10.sp.toPx()
                        val textW = badgeTextPaint.measureText(label)
                        val pillW = textW + 14.dp.toPx()
                        val pillH = 18.dp.toPx()
                        val pillLeft = (cx - pillW / 2f).coerceIn(2f, (w - pillW - 2f).coerceAtLeast(2f))
                        val pillTop = 1.dp.toPx()

                        drawRoundRect(
                            color = Color(0xF0151C28),
                            topLeft = Offset(pillLeft, pillTop),
                            size = Size(pillW, pillH),
                            cornerRadius = CornerRadius(6.dp.toPx()),
                        )
                        drawRoundRect(
                            color = gradeColor.copy(alpha = 0.75f),
                            topLeft = Offset(pillLeft, pillTop),
                            size = Size(pillW, pillH),
                            cornerRadius = CornerRadius(6.dp.toPx()),
                            style = Stroke(width = 1.dp.toPx()),
                        )
                        drawIntoCanvas { canvas ->
                            badgeTextPaint.color = Color(0xFFF6F5F0).toArgb()
                            canvas.nativeCanvas.drawText(
                                label,
                                pillLeft + pillW / 2f,
                                pillTop + pillH * 0.72f,
                                badgeTextPaint,
                            )
                        }
                    }
                }
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = startLabel,
                    color = CycleStopCockpitColors.muted,
                    fontSize = if (compact) 9.sp else 10.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                if (!hideEndLabel) {
                    Text(
                        text = endLabel,
                        color = CycleStopCockpitColors.muted,
                        fontSize = if (compact) 9.sp else 10.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
    }
}

/**
 * Full-width, zero-clip 5-grade interactive elevation profile for the Segment Launch Preparation
 * dark chart card (`.cd-chart-card`, aligned 1:1 with `04-tablet-960x640-segments-l2-and-launch.png`).
 *
 * Unlike [SceneTelemetryCanvas], this renders ONLY the pure elevation curve (no minimap, no
 * duplicate internal header/footer) so the entire height is dedicated to the route profile with
 * generous top/bottom headroom and crisp 1:1 horizontal finger scrubbing.
 */
@Composable
fun SegmentLaunchProfileCanvas(
    route: CatalogRoute,
    modifier: Modifier = Modifier,
    height: Dp = 84.dp,
    onScrubSampleChanged: ((SceneScrubSample?) -> Unit)? = null,
) {
    val geom = remember(route.segmentId, route.profilePointCount) {
        buildTelemetryGeometry(route)
    }
    var scrubFraction by remember(route.segmentId) { mutableStateOf<Float?>(null) }
    val scrubSample = remember(route.segmentId, scrubFraction) {
        scrubFraction?.let { SceneTelemetryScrubber.sampleAtFraction(route, it) }
    }
    LaunchedEffect(scrubSample) {
        onScrubSampleChanged?.invoke(scrubSample)
    }

    Canvas(
        modifier = modifier
            .fillMaxWidth()
            .height(height)
            .pointerInput(route.segmentId) {
                awaitEachGesture {
                    val down = awaitFirstDown(requireUnconsumed = false)
                    val w = size.width.toFloat().coerceAtLeast(1f)
                    scrubFraction = (down.position.x / w).coerceIn(0f, 1f)
                    down.consume()
                    while (true) {
                        val ev = awaitPointerEvent()
                        val ch = ev.changes.firstOrNull { it.id == down.id } ?: break
                        if (!ch.pressed) {
                            ch.consume()
                            break
                        }
                        scrubFraction = (ch.position.x / w).coerceIn(0f, 1f)
                        ch.consume()
                    }
                    scrubFraction = null
                }
            },
    ) {
        val w = size.width
        val h = size.height
        val n = geom.elevNorm.size
        if (w <= 0f || h <= 0f || n < 2) return@Canvas

        // Generous vertical headroom so peak crests & baseline never clip
        val padTop = 10.dp.toPx()
        val padBottom = 4.dp.toPx()
        val usableH = (h - padTop - padBottom).coerceAtLeast(1f)
        val dashEffect = PathEffect.dashPathEffect(floatArrayOf(6f, 6f), 0f)

        drawLine(
            color = Color.White.copy(alpha = 0.08f),
            start = Offset(0f, padTop + usableH * 0.25f),
            end = Offset(w, padTop + usableH * 0.25f),
            strokeWidth = 1f,
            pathEffect = dashEffect,
        )
        drawLine(
            color = Color.White.copy(alpha = 0.08f),
            start = Offset(0f, padTop + usableH * 0.62f),
            end = Offset(w, padTop + usableH * 0.62f),
            strokeWidth = 1f,
            pathEffect = dashEffect,
        )
        drawLine(
            color = Color.White.copy(alpha = 0.18f),
            start = Offset(0f, h - padBottom),
            end = Offset(w, h - padBottom),
            strokeWidth = 1f,
        )

        val segCount = (n - 1).coerceAtLeast(1)
        val dx = w / segCount.toFloat()
        fun yOf(norm: Float): Float = (h - padBottom) - norm.coerceIn(0f, 1f) * usableH

        for (i in 0 until segCount) {
            val x1 = i * dx
            val x2 = (i + 1) * dx
            val y1 = yOf(geom.elevNorm[i])
            val y2 = yOf(geom.elevNorm[i + 1])
            val col = sliceGradeColor(geom.grades[i + 1])

            val poly = Path().apply {
                moveTo(x1, h - padBottom)
                lineTo(x1, y1)
                lineTo(x2, y2)
                lineTo(x2, h - padBottom)
                close()
            }
            drawPath(path = poly, color = col.copy(alpha = 0.44f))
            drawLine(
                color = col,
                start = Offset(x1, y1),
                end = Offset(x2, y2),
                strokeWidth = 2.4.dp.toPx(),
                cap = StrokeCap.Round,
            )
        }

        val sample = scrubSample
        if (sample != null) {
            val cx = (sample.fraction * w).coerceIn(2f, w - 2f)
            val cy = yOf(sample.elevNorm)
            val gradeColor = sliceGradeColor(sample.gradePercent.toFloat())
            drawLine(
                color = CycleStopCockpitColors.red,
                start = Offset(cx, 2.dp.toPx()),
                end = Offset(cx, h - padBottom),
                strokeWidth = 2.dp.toPx(),
            )
            drawCircle(color = Color(0xFF14181F), radius = 5.5.dp.toPx(), center = Offset(cx, cy))
            drawCircle(color = gradeColor, radius = 3.6.dp.toPx(), center = Offset(cx, cy))
        }
    }
}

/**
 * Compact 5-tier slope color elevation silhouette for L1 segment cards & list cards.
 */
@Composable
fun MiniElevationProfileCanvas(
    route: CatalogRoute,
    modifier: Modifier = Modifier,
) {
    val geom = remember(route.segmentId, route.profilePointCount) {
        buildTelemetryGeometry(route)
    }
    Canvas(modifier = modifier) {
        val w = size.width
        val h = size.height
        val n = geom.elevNorm.size
        if (w <= 0f || h <= 0f || n < 2) return@Canvas
        val padTop = 3f
        val padBottom = 2f
        val usableH = (h - padTop - padBottom).coerceAtLeast(1f)
        val segCount = (n - 1).coerceAtLeast(1)
        val dx = w / segCount.toFloat()
        fun yOf(norm: Float): Float = (h - padBottom) - norm.coerceIn(0f, 1f) * usableH

        val outline = Path()
        for (i in 0 until segCount) {
            val x1 = i * dx
            val x2 = (i + 1) * dx
            val y1 = yOf(geom.elevNorm[i])
            val y2 = yOf(geom.elevNorm[i + 1])
            val poly = Path().apply {
                moveTo(x1, h - padBottom)
                lineTo(x1, y1)
                lineTo(x2, y2)
                lineTo(x2, h - padBottom)
                close()
            }
            drawPath(
                path = poly,
                color = sliceGradeColor(geom.grades[i + 1]).copy(alpha = 0.78f),
            )
            if (i == 0) outline.moveTo(x1, y1)
            outline.lineTo(x2, y2)
        }
        drawPath(
            path = outline,
            color = Color(0xE6F6F5F0),
            style = Stroke(width = 1.25.dp.toPx(), join = StrokeJoin.Round, cap = StrokeCap.Round),
        )
    }
}
