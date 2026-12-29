package cn.cyclestop.cyclekit.ui.components

import cn.cyclestop.cyclekit.Distribution

import android.graphics.Paint
import android.graphics.Typeface
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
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
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import cn.cyclestop.cyclekit.catalog.CatalogRoute
import cn.cyclestop.cyclekit.squad.SquadPeer3d
import cn.cyclestop.cyclekit.ui.parseHexColorOrDefault
import cn.cyclestop.cyclekit.ui.theme.CycleStopCockpitColors
import cn.cyclestop.cyclekit.ui.theme.CycleStopRadii
import cn.cyclestop.cyclekit.ui.theme.tabularStyle
import kotlinx.coroutines.delay
import java.util.Locale
import kotlin.math.PI
import kotlin.math.atan2
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

private val CLIMB_PRO_COLORS = arrayOf(
    Color(0xFF38BDF8), // < 0% descent
    Color(0xFF22C55E), // 0..3%
    Color(0xFFEAB308), // 3..6%
    Color(0xFFF97316), // 6..9%
    Color(0xFFEF4444), // 9..12%
    Color(0xFFC026D3)  // >= 12%
)

private const val LOCAL_WINDOW_METERS = 800.0
private const val LOCAL_BEHIND_METERS = 180.0
private const val LOCAL_AHEAD_METERS = 620.0
private const val TURNAROUND_MARGIN_METERS = 40.0

fun climbProGradeColor(gradePct: Double): Color {
    val band = when {
        gradePct < 0.0 -> 0
        gradePct < 3.0 -> 1
        gradePct < 6.0 -> 2
        gradePct < 9.0 -> 3
        gradePct < 12.0 -> 4
        else -> 5
    }
    return CLIMB_PRO_COLORS[band]
}

private fun formatSignedGrade(grade: Double): String =
    String.format(Locale.US, "%+.1f%%", grade)

private fun wrapLoopDistance(value: Double, length: Double): Double {
    if (length <= 0.0) return 0.0
    val mod = value % length
    return if (mod < 0.0) mod + length else mod
}

private fun wrapSignedLoopDelta(delta: Double, loopLength: Double): Double {
    if (loopLength <= 0.0) return delta
    val half = loopLength / 2.0
    var wrapped = ((delta + half) % loopLength + loopLength) % loopLength - half
    if (wrapped < -half) wrapped += loopLength
    return wrapped
}

private fun isContinuousLoopRoute(route: CatalogRoute): Boolean {
    return route.worldId.equals(Distribution.LOOP, ignoreCase = true) ||
        route.segmentId.contains(Distribution.LOOP, ignoreCase = true)
}

private fun sampleArrayAtDistance(values: FloatArray, distanceMeters: Double, stepMeters: Double): Double {
    if (values.isEmpty()) return 0.0
    if (values.size == 1 || stepMeters <= 0.0) return values[0].toDouble()
    val rawIdx = (distanceMeters / stepMeters).coerceIn(0.0, (values.size - 1).toDouble())
    val idx = floor(rawIdx).toInt().coerceIn(0, values.size - 1)
    val nextIdx = (idx + 1).coerceAtMost(values.size - 1)
    val frac = rawIdx - idx
    return values[idx] + frac * (values[nextIdx] - values[idx])
}

private fun buildSampleDistances(start: Double, end: Double, step: Double): DoubleArray {
    val safeStep = step.coerceAtLeast(5.0)
    val list = ArrayList<Double>(96)
    list.add(start)
    var d = (floor(start / safeStep) + 1.0) * safeStep
    while (d < end) {
        list.add(d)
        d += safeStep
    }
    if (end > start) {
        list.add(end)
    }
    return DoubleArray(list.size) { list[it] }
}

/**
 * 1:1 Compose port of Desktop `SegmentElevationDock` (`LocalElevation` 800m ClimbPro + local 2D plan map).
 * Includes +150/+300/+450/+600m slope markers, out-of-window peer `<`/`>` edge arrows,
 * and continuous loop wrap sampling (Lake Loop).
 */
@Composable
fun SegmentElevationDockCanvas(
    route: CatalogRoute?,
    riderMeters: Double,
    currentGradePct: Double,
    totalAscentM: Double,
    modifier: Modifier = Modifier,
    peerMarkers: List<SquadPeer3d> = emptyList(),
    compactWidth: Boolean = false,
    fullWidthMode: Boolean = false,
) {
    if (route == null || route.profileY.size < 2 || route.totalTrackMeters <= 0.0) {
        Surface(
            color = CycleStopCockpitColors.glassStrong,
            shape = RoundedCornerShape(CycleStopRadii.lg),
            border = BorderStroke(1.dp, CycleStopCockpitColors.border),
            modifier = modifier
        ) {
            Row(
                modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = "当前坡度 ${formatSignedGrade(currentGradePct)}",
                    style = tabularStyle(
                        TextStyle(
                            color = climbProGradeColor(currentGradePct),
                            fontSize = 14.sp,
                            fontWeight = FontWeight.ExtraBold
                        )
                    )
                )
                Text(
                    text = String.format(Locale.US, "累计爬升 %.0fm", totalAscentM),
                    style = tabularStyle(TextStyle(color = CycleStopCockpitColors.ink, fontSize = 12.sp))
                )
            }
        }
        return
    }

    val step = route.stepMeters.coerceAtLeast(1.0)
    val total = route.totalTrackMeters.coerceAtLeast(1.0)
    val startGate = route.segmentStartMeters.coerceIn(0.0, total)
    val finishGate = route.segmentEndMeters.coerceIn(startGate, total)
    val continuous = isContinuousLoopRoute(route)
    val loopLength = (finishGate - startGate).coerceAtLeast(1.0)

    fun sampleS(d: Double): Double = if (continuous) {
        startGate + wrapLoopDistance(d - startGate, loopLength)
    } else {
        d.coerceIn(0.0, total)
    }

    val s = if (continuous) sampleS(riderMeters) else riderMeters.coerceIn(0.0, total)
    val winStart = if (continuous) {
        s - LOCAL_BEHIND_METERS
    } else {
        (s - LOCAL_BEHIND_METERS).coerceIn(0.0, max(0.0, total - LOCAL_WINDOW_METERS))
    }
    val winEnd = if (continuous) {
        s + LOCAL_AHEAD_METERS
    } else {
        min(total, winStart + LOCAL_WINDOW_METERS)
    }
    val winSpan = (winEnd - winStart).coerceAtLeast(1.0)

    val altAt: (Double) -> Double = { d ->
        sampleArrayAtDistance(route.profileY, sampleS(d), step)
    }
    val gradeAt: (Double) -> Double = { d ->
        if (route.profileGrade.isNotEmpty()) {
            sampleArrayAtDistance(route.profileGrade, sampleS(d), step)
        } else {
            currentGradePct
        }
    }
    val avgSlopeBetween: (Double, Double) -> Double? = { a, b ->
        if (b > a + 0.5) ((altAt(b) - altAt(a)) * 100.0) / (b - a) else null
    }

    val ahead200Avg = avgSlopeBetween(s, if (continuous) s + 200.0 else min(s + 200.0, total))
    val displayedGrade = if (currentGradePct.isFinite()) currentGradePct else gradeAt(s)

    // Partition peers into in-window vs behind/ahead edge indicators
    val inWindowPeers = ArrayList<Pair<SquadPeer3d, Double>>()
    val behindPeers = ArrayList<SquadPeer3d>()
    val aheadPeers = ArrayList<SquadPeer3d>()
    for (peer in peerMarkers) {
        if (peer.isSelf) continue
        val peerD = if (continuous) {
            s + wrapSignedLoopDelta(peer.sMeters - s, loopLength)
        } else {
            peer.sMeters.coerceIn(0.0, total)
        }
        when {
            peerD < winStart -> behindPeers.add(peer)
            peerD > winEnd -> aheadPeers.add(peer)
            else -> inWindowPeers.add(peer to peerD)
        }
    }

    val labelPaint = remember {
        Paint(Paint.ANTI_ALIAS_FLAG).apply {
            textSize = 22f
            typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
            textAlign = Paint.Align.CENTER
        }
    }
    val smallPaint = remember {
        Paint(Paint.ANTI_ALIAS_FLAG).apply {
            textSize = 20f
            typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
            textAlign = Paint.Align.CENTER
        }
    }
    val edgePaint = remember {
        Paint(Paint.ANTI_ALIAS_FLAG).apply {
            textSize = 22f
            typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
        }
    }

    val density = LocalDensity.current
    var tappedDistance by remember(route.segmentId) { mutableStateOf<Double?>(null) }
    var tappedAnchorX by remember { mutableFloatStateOf(0f) }
    var tapNonce by remember { mutableIntStateOf(0) }
    var profileWidthPx by remember { mutableIntStateOf(1) }

    LaunchedEffect(tappedDistance, tapNonce) {
        if (tappedDistance != null) {
            delay(3000L)
            tappedDistance = null
        }
    }

    // Diana delta spec v2 Section 3: <1080dp locked 356dp x 128dp (112dp map + 8dp gap + 220dp ClimbPro + 8dp*2 pad)
    val mapWidthDp = if (compactWidth) 112.dp else 136.dp
    val mapHeightDp = if (compactWidth) 112.dp else 94.dp
    val outerModifier = if (!fullWidthMode && compactWidth) {
        modifier.size(width = 356.dp, height = 128.dp)
    } else {
        modifier
    }

    Surface(
        color = CycleStopCockpitColors.glassStrong,
        shape = RoundedCornerShape(12.dp),
        border = BorderStroke(0.8.dp, Color.White.copy(alpha = 0.10f)),
        modifier = outerModifier
    ) {
        Row(
            modifier = Modifier
                .then(if (!fullWidthMode && compactWidth) Modifier.fillMaxSize() else Modifier)
                .padding(horizontal = if (compactWidth) 8.dp else 10.dp, vertical = if (compactWidth) 8.dp else 7.dp),
            horizontalArrangement = Arrangement.spacedBy(if (compactWidth) 8.dp else 10.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            // Left: local 2D plan map with yellow heading arrow
            if (route.profileX.size >= 2 && route.profileZ.size >= 2) {
                Box(
                    modifier = Modifier
                        .size(width = mapWidthDp, height = mapHeightDp)
                        .clip(RoundedCornerShape(CycleStopRadii.sm))
                        .background(Color(0xFF0B131D))
                        .border(1.dp, Color.White.copy(alpha = 0.08f), RoundedCornerShape(CycleStopRadii.sm))
                ) {
                    Canvas(modifier = Modifier.fillMaxSize()) {
                        val pts = buildSampleDistances(winStart, winEnd, max(step, 10.0))
                        if (pts.size < 2) return@Canvas

                        var minX = Double.POSITIVE_INFINITY
                        var maxX = Double.NEGATIVE_INFINITY
                        var minZ = Double.POSITIVE_INFINITY
                        var maxZ = Double.NEGATIVE_INFINITY
                        for (i in pts.indices) {
                            val px = sampleArrayAtDistance(route.profileX, sampleS(pts[i]), step)
                            val pz = sampleArrayAtDistance(route.profileZ, sampleS(pts[i]), step)
                            if (px < minX) minX = px
                            if (px > maxX) maxX = px
                            if (pz < minZ) minZ = pz
                            if (pz > maxZ) maxZ = pz
                        }
                        val midX = (minX + maxX) / 2.0
                        val midZ = (minZ + maxZ) / 2.0
                        val pad = 14.dp.toPx()
                        val availW = (size.width - pad * 2f).coerceAtLeast(10f)
                        val availH = (size.height - pad * 2f).coerceAtLeast(10f)
                        val scale = min(
                            availW / max(45.0, maxX - minX),
                            availH / max(45.0, maxZ - minZ)
                        )
                        val cxCenter = size.width / 2f
                        val cyCenter = size.height / 2f

                        fun mapPt(d: Double): Offset {
                            val mx = sampleArrayAtDistance(route.profileX, sampleS(d), step)
                            val mz = sampleArrayAtDistance(route.profileZ, sampleS(d), step)
                            return Offset(
                                x = cxCenter + ((mx - midX) * scale).toFloat(),
                                y = cyCenter + ((mz - midZ) * scale).toFloat()
                            )
                        }

                        fun buildMapPath(a: Double, b: Double): Path {
                            val p = Path()
                            if (b <= a) return p
                            val segPts = buildSampleDistances(a, b, max(step, 10.0))
                            segPts.forEachIndexed { idx, dist ->
                                val o = mapPt(dist)
                                if (idx == 0) p.moveTo(o.x, o.y) else p.lineTo(o.x, o.y)
                            }
                            return p
                        }

                        // Ridden behind segment
                        if (s > winStart) {
                            drawPath(
                                path = buildMapPath(winStart, s),
                                color = Color(0xFFCBD5E1).copy(alpha = 0.56f),
                                style = Stroke(width = 2.6.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round)
                            )
                        }
                        // Upcoming climb / loop segment
                        if (continuous) {
                            drawPath(
                                path = buildMapPath(s, winEnd),
                                color = Color(0xFF38BDF8),
                                style = Stroke(width = 3.6.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round)
                            )
                        } else {
                            if (s < finishGate) {
                                drawPath(
                                    path = buildMapPath(s, min(winEnd, finishGate)),
                                    color = Color(0xFF38BDF8),
                                    style = Stroke(width = 3.6.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round)
                                )
                            }
                            val postStart = max(s, finishGate)
                            if (winEnd > postStart) {
                                drawPath(
                                    path = buildMapPath(postStart, winEnd),
                                    color = Color(0xFF60A5FA),
                                    style = Stroke(
                                        width = 3.dp.toPx(),
                                        cap = StrokeCap.Round,
                                        join = StrokeJoin.Round,
                                        pathEffect = PathEffect.dashPathEffect(floatArrayOf(8f, 6f), 0f)
                                    )
                                )
                            }
                        }

                        // Start / Finish landmark dots
                        if (startGate in winStart..winEnd) {
                            drawCircle(Color(0xFF4ADE80), radius = 3.dp.toPx(), center = mapPt(startGate))
                        }
                        if (finishGate in winStart..winEnd) {
                            drawCircle(Color(0xFFFB7185), radius = 3.dp.toPx(), center = mapPt(finishGate))
                        }

                        // Squad peers / solo local pacer markers on 2D plan map
                        for ((peer, peerD) in inWindowPeers) {
                            val pPos = mapPt(peerD)
                            val pColor = parseHexColorOrDefault(peer.color, Color(0xFF06B6D4))
                            val alpha = if (peer.stale) 0.45f else 1f
                            drawCircle(Color(0xFF0B131D), radius = 4.2.dp.toPx(), center = pPos, alpha = alpha)
                            drawCircle(pColor, radius = 2.9.dp.toPx(), center = pPos, alpha = alpha)
                        }

                        // Yellow rider dot + heading arrow
                        val riderPos = mapPt(s)
                        val prevPos = mapPt(if (continuous) s - 4.0 else max(0.0, s - 4.0))
                        val nextPos = mapPt(if (continuous) s + 4.0 else min(total, s + 4.0))
                        val headingDeg = (atan2(
                            (nextPos.y - prevPos.y).toDouble(),
                            (nextPos.x - prevPos.x).toDouble()
                        ) * 180.0 / PI).toFloat()

                        drawCircle(
                            color = Color(0xFFFDE047).copy(alpha = 0.35f),
                            radius = 8.dp.toPx(),
                            center = riderPos,
                            style = Stroke(width = 1.4.dp.toPx())
                        )
                        drawCircle(
                            color = Color(0xFF152332),
                            radius = 4.8.dp.toPx(),
                            center = riderPos
                        )
                        drawCircle(
                            color = Color(0xFFFDE047),
                            radius = 3.4.dp.toPx(),
                            center = riderPos
                        )
                        rotate(degrees = headingDeg, pivot = riderPos) {
                            val arrow = Path().apply {
                                moveTo(riderPos.x + 11.dp.toPx(), riderPos.y)
                                lineTo(riderPos.x + 5.5.dp.toPx(), riderPos.y - 3.2.dp.toPx())
                                lineTo(riderPos.x + 5.5.dp.toPx(), riderPos.y + 3.2.dp.toPx())
                                close()
                            }
                            drawPath(path = arrow, color = Color(0xFFFDE047))
                        }
                    }
                }
            }

            // Right: 800m ClimbPro 6-color elevation profile (supports tap for 3s read-only slope/altitude bubble)
            Column(
                modifier = if (fullWidthMode) {
                    Modifier.weight(1f)
                } else if (compactWidth) {
                    Modifier
                        .width(220.dp)
                        .fillMaxHeight()
                } else {
                    Modifier.widthIn(min = 248.dp, max = 350.dp)
                },
                verticalArrangement = Arrangement.spacedBy(4.dp)
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            text = "当前坡度 ${formatSignedGrade(displayedGrade)}",
                            style = tabularStyle(
                                TextStyle(
                                    color = climbProGradeColor(displayedGrade),
                                    fontSize = 11.sp,
                                    fontWeight = FontWeight.ExtraBold
                                )
                            )
                        )
                        if (ahead200Avg != null) {
                            Text(
                                text = "前方坡度 ${formatSignedGrade(ahead200Avg)}",
                                style = tabularStyle(
                                    TextStyle(
                                        color = climbProGradeColor(ahead200Avg),
                                        fontSize = 10.sp,
                                        fontWeight = FontWeight.Bold
                                    )
                                )
                            )
                        }
                    }
                    Text(
                        text = String.format(Locale.US, "爬升 %.0fm", totalAscentM),
                        style = tabularStyle(
                            TextStyle(
                                color = CycleStopCockpitColors.muted,
                                fontSize = 10.sp,
                                fontWeight = FontWeight.SemiBold
                            )
                        )
                    )
                }

                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .then(if (!fullWidthMode && compactWidth) Modifier.weight(1f) else Modifier.height(76.dp))
                ) {
                    Canvas(
                        modifier = Modifier
                            .fillMaxSize()
                            .clip(RoundedCornerShape(CycleStopRadii.xs))
                            .background(Color(0xFF0B131D))
                            .onSizeChanged { profileWidthPx = it.width.coerceAtLeast(1) }
                            .pointerInput(winStart, winEnd, winSpan) {
                                detectTapGestures { offset ->
                                    val padPx = 10.dp.toPx()
                                    val usableW = (size.width.toFloat() - padPx * 2f).coerceAtLeast(1f)
                                    val frac = ((offset.x - padPx) / usableW).coerceIn(0f, 1f)
                                    val d = winStart + frac * winSpan
                                    tappedDistance = d
                                    tappedAnchorX = offset.x
                                    tapNonce += 1
                                }
                            }
                    ) {
                    val w = size.width
                    val h = size.height
                    if (w <= 4f || h <= 4f) return@Canvas

                    val pts = buildSampleDistances(winStart, winEnd, max(step, 10.0))
                    if (pts.size < 2) return@Canvas

                    val alts = DoubleArray(pts.size) { altAt(pts[it]) }
                    var low = Double.POSITIVE_INFINITY
                    var high = Double.NEGATIVE_INFINITY
                    for (v in alts) {
                        if (v < low) low = v
                        if (v > high) high = v
                    }
                    val range = max(high - low, 16.0)
                    val midAlt = (high + low) / 2.0

                    val padX = 10.dp.toPx()
                    val plotTop = 14.dp.toPx()
                    val plotBottom = h - 14.dp.toPx()
                    val plotH = (plotBottom - plotTop).coerceAtLeast(10f)

                    fun px(d: Double): Float = padX + (((d - winStart) / winSpan).toFloat() * (w - padX * 2f))
                    fun py(alt: Double): Float {
                        val norm = ((alt - (midAlt - range / 2.0)) / range).toFloat().coerceIn(0f, 1f)
                        return plotBottom - norm * plotH
                    }

                    // 6-color trapezoids (dimmed behind rider, bright ahead)
                    for (i in 0 until pts.size - 1) {
                        val a = pts[i]
                        val b = pts[i + 1]
                        val segColor = climbProGradeColor(gradeAt(a))

                        fun drawTrapezoid(from: Double, to: Double, alpha: Float) {
                            val path = Path().apply {
                                moveTo(px(from), plotBottom)
                                lineTo(px(from), py(altAt(from)))
                                lineTo(px(to), py(altAt(to)))
                                lineTo(px(to), plotBottom)
                                close()
                            }
                            drawPath(path = path, color = segColor.copy(alpha = alpha))
                        }

                        if (a < s && s < b) {
                            drawTrapezoid(a, s, 0.28f)
                            drawTrapezoid(s, b, 0.86f)
                        } else {
                            drawTrapezoid(a, b, if (b <= s) 0.28f else 0.86f)
                        }
                    }

                    // Top white contour line
                    val contour = Path().apply {
                        pts.forEachIndexed { idx, d ->
                            val xPos = px(d)
                            val yPos = py(alts[idx])
                            if (idx == 0) moveTo(xPos, yPos) else lineTo(xPos, yPos)
                        }
                    }
                    drawPath(
                        path = contour,
                        color = Color(0xFFF8FAFC),
                        style = Stroke(width = 1.8.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round)
                    )

                    // Landmarks: START, S2.., FINISH XXXm, turnaround
                    val landmarks = buildList<Pair<Double, String>> {
                        add(startGate to "START")
                        route.sectors.drop(1).forEach { sec ->
                            add(sec.startMeters to "S${sec.index + 1}")
                        }
                        add(finishGate to "FINISH ${altAt(finishGate).roundToInt()}m")
                        if (route.hasTurnaround) {
                            add((total - TURNAROUND_MARGIN_METERS).coerceAtLeast(finishGate) to "↻ 掉头")
                        }
                    }
                    val dashEffect = PathEffect.dashPathEffect(floatArrayOf(6f, 4f), 0f)
                    labelPaint.textSize = 8.5.sp.toPx()
                    smallPaint.textSize = 7.8.sp.toPx()
                    edgePaint.textSize = 9.5.sp.toPx()

                    for ((dist, label) in landmarks) {
                        if (dist in winStart..winEnd) {
                            val lx = px(dist)
                            drawLine(
                                color = Color.White.copy(alpha = 0.78f),
                                start = Offset(lx, plotTop - 2.dp.toPx()),
                                end = Offset(lx, plotBottom),
                                strokeWidth = 1.dp.toPx(),
                                pathEffect = dashEffect
                            )
                            drawIntoCanvas { canvas ->
                                labelPaint.color = Color.White.toArgb()
                                val clampedX = lx.coerceIn(22.dp.toPx(), w - 22.dp.toPx())
                                canvas.nativeCanvas.drawText(label, clampedX, 10.dp.toPx(), labelPaint)
                            }
                        }
                    }

                    // +150m / +300m / +450m / +600m ahead markers (with minimum X spacing on compactWidth)
                    var lastAheadBadgeX = Float.NEGATIVE_INFINITY
                    val minAheadGapPx = 38.dp.toPx()
                    for (delta in intArrayOf(150, 300, 450, 600)) {
                        val d = s + delta.toDouble()
                        if (d <= winEnd) {
                            val aStart = if (continuous) d - 50.0 else max(0.0, d - 50.0)
                            val aEnd = if (continuous) d + 50.0 else min(total, d + 50.0)
                            val slope = avgSlopeBetween(aStart, aEnd) ?: continue
                            val mx = px(d).coerceIn(20.dp.toPx(), w - 20.dp.toPx())
                            if (mx - lastAheadBadgeX < minAheadGapPx) continue
                            lastAheadBadgeX = mx
                            val my = (py(altAt(d)) - 8.dp.toPx()).coerceIn(plotTop + 8.dp.toPx(), plotBottom - 8.dp.toPx())
                            val badgeW = 32.dp.toPx()
                            val badgeH = 12.dp.toPx()
                            drawRoundRect(
                                color = Color(0xE00E1A23),
                                topLeft = Offset(mx - badgeW / 2f, my - badgeH + 2.dp.toPx()),
                                size = Size(badgeW, badgeH),
                                cornerRadius = CornerRadius(4.dp.toPx())
                            )
                            drawIntoCanvas { canvas ->
                                smallPaint.color = climbProGradeColor(slope).toArgb()
                                canvas.nativeCanvas.drawText(formatSignedGrade(slope), mx, my, smallPaint)
                                smallPaint.color = Color(0xFF98A4B8).toArgb()
                                canvas.nativeCanvas.drawText("+${delta}m", mx, h - 3.dp.toPx(), smallPaint)
                            }
                        }
                    }

                    // Squad peers inside window on elevation profile
                    for ((peer, peerD) in inWindowPeers) {
                        val pxPeer = px(peerD)
                        val pyPeer = py(altAt(peerD))
                        val pColor = parseHexColorOrDefault(peer.color, Color(0xFF06B6D4))
                        val alpha = if (peer.stale) 0.45f else 1f
                        drawCircle(Color(0xFF13212A), radius = 4.0.dp.toPx(), center = Offset(pxPeer, pyPeer), alpha = alpha)
                        drawCircle(pColor, radius = 2.6.dp.toPx(), center = Offset(pxPeer, pyPeer), alpha = alpha)
                    }

                    // Out-of-window peers behind (<) on left edge
                    behindPeers.take(4).forEachIndexed { idx, peer ->
                        val pColor = parseHexColorOrDefault(peer.color, Color(0xFF06B6D4))
                        val alpha = if (peer.stale) 0.45f else 1f
                        val cyEdge = (plotTop + 8.dp.toPx() + idx * 11.dp.toPx()).coerceAtMost(plotBottom - 4.dp.toPx())
                        drawCircle(Color(0xFF0E1A23), radius = 3.8.dp.toPx(), center = Offset(6.dp.toPx(), cyEdge), alpha = alpha)
                        drawCircle(pColor, radius = 2.6.dp.toPx(), center = Offset(6.dp.toPx(), cyEdge), alpha = alpha)
                        drawIntoCanvas { canvas ->
                            edgePaint.textAlign = Paint.Align.LEFT
                            edgePaint.color = pColor.copy(alpha = alpha).toArgb()
                            canvas.nativeCanvas.drawText("<", 11.dp.toPx(), cyEdge + 3.dp.toPx(), edgePaint)
                        }
                    }

                    // Out-of-window peers ahead (>) on right edge
                    aheadPeers.take(4).forEachIndexed { idx, peer ->
                        val pColor = parseHexColorOrDefault(peer.color, Color(0xFF06B6D4))
                        val alpha = if (peer.stale) 0.45f else 1f
                        val cyEdge = (plotTop + 8.dp.toPx() + idx * 11.dp.toPx()).coerceAtMost(plotBottom - 4.dp.toPx())
                        drawCircle(Color(0xFF0E1A23), radius = 3.8.dp.toPx(), center = Offset(w - 6.dp.toPx(), cyEdge), alpha = alpha)
                        drawCircle(pColor, radius = 2.6.dp.toPx(), center = Offset(w - 6.dp.toPx(), cyEdge), alpha = alpha)
                        drawIntoCanvas { canvas ->
                            edgePaint.textAlign = Paint.Align.RIGHT
                            edgePaint.color = pColor.copy(alpha = alpha).toArgb()
                            canvas.nativeCanvas.drawText(">", w - 11.dp.toPx(), cyEdge + 3.dp.toPx(), edgePaint)
                        }
                    }

                    // Rider cursor vertical line + glowing yellow dot
                    val rx = px(s)
                    val ry = py(altAt(s))
                    drawLine(
                        color = Color(0xFFFDE047),
                        start = Offset(rx, plotTop),
                        end = Offset(rx, plotBottom),
                        strokeWidth = 1.5.dp.toPx()
                    )
                    drawCircle(Color(0xFFFDE047).copy(alpha = 0.42f), radius = 6.5.dp.toPx(), center = Offset(rx, ry))
                    drawCircle(Color(0xFF13212A), radius = 4.2.dp.toPx(), center = Offset(rx, ry))
                    drawCircle(Color(0xFFFDE047), radius = 2.4.dp.toPx(), center = Offset(rx, ry))
                }

                    // 3-second read-only slope/altitude inspection bubble on tap (A-P1-4 zero-hover parity)
                    val inspectD = tappedDistance
                    if (inspectD != null) {
                        val relM = (inspectD - s).roundToInt()
                        val relLabel = when {
                            relM > 5 -> "前方 +${relM}m"
                            relM < -5 -> "后方 ${relM}m"
                            else -> "当前位置"
                        }
                        val inspectAlt = altAt(inspectD).roundToInt()
                        val inspectSlope = avgSlopeBetween(
                            if (continuous) inspectD - 25.0 else max(0.0, inspectD - 25.0),
                            if (continuous) inspectD + 25.0 else min(total, inspectD + 25.0)
                        ) ?: gradeAt(inspectD)
                        val bubbleW = with(density) { 154.dp.toPx() }
                        val bubbleX = (tappedAnchorX - bubbleW / 2f)
                            .coerceIn(0f, (profileWidthPx - bubbleW).coerceAtLeast(0f))
                            .roundToInt()
                        val bubbleOffsetY = with(density) { (-46).dp.roundToPx() }

                        Surface(
                            color = CycleStopCockpitColors.glassStrong,
                            shape = RoundedCornerShape(CycleStopRadii.sm),
                            border = BorderStroke(1.dp, CycleStopCockpitColors.gold.copy(alpha = 0.55f)),
                            modifier = Modifier
                                .align(Alignment.TopStart)
                                .offset { IntOffset(bubbleX, bubbleOffsetY) }
                                .widthIn(min = 140.dp, max = 168.dp)
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 8.dp, vertical = 5.dp),
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text(
                                    text = relLabel,
                                    style = tabularStyle(TextStyle(color = CycleStopCockpitColors.muted, fontSize = 10.sp, fontWeight = FontWeight.SemiBold))
                                )
                                Text(
                                    text = formatSignedGrade(inspectSlope),
                                    style = tabularStyle(TextStyle(color = climbProGradeColor(inspectSlope), fontSize = 11.sp, fontWeight = FontWeight.ExtraBold))
                                )
                                Text(
                                    text = "${inspectAlt}m",
                                    style = tabularStyle(TextStyle(color = CycleStopCockpitColors.ink, fontSize = 10.sp, fontWeight = FontWeight.Bold))
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

/**
 * Full-route 6-tier ClimbPro elevation strip for the 2D Pro Bike Computer footer (`全路线高程` chip).
 */
@Composable
fun MinimalSegmentStrip(
    route: CatalogRoute,
    riderMeters: Double,
    gradePct: Double,
    totalAscentM: Double,
    turnaroundState: String = "",
    modifier: Modifier = Modifier
) {
    val total = route.totalTrackMeters.coerceAtLeast(1.0)
    val clampedS = riderMeters.coerceIn(0.0, total)
    val playheadFrac = (clampedS / total).toFloat().coerceIn(0f, 1f)
    val gradeColor = climbProGradeColor(gradePct)

    Box(
        modifier = modifier
            .fillMaxWidth()
            .height(62.dp)
            .clip(RoundedCornerShape(CycleStopRadii.md))
            .background(Color(0xFF0C121B))
            .border(1.dp, CycleStopCockpitColors.border, RoundedCornerShape(CycleStopRadii.md))
    ) {
        Canvas(modifier = Modifier.fillMaxSize()) {
            val yAlt = route.profileY
            val grades = route.profileGrade
            if (yAlt.size < 2) return@Canvas

            val w = size.width
            val h = size.height
            var low = Float.POSITIVE_INFINITY
            var high = Float.NEGATIVE_INFINITY
            for (v in yAlt) {
                if (v < low) low = v
                if (v > high) high = v
            }
            val range = max(1f, high - low)
            val count = min(80, yAlt.size - 1)
            val stride = max(1, (yAlt.size - 1) / count)
            val step = route.stepMeters.coerceAtLeast(1.0)

            var i = 0
            while (i < yAlt.size - 1) {
                val next = min(yAlt.size - 1, i + stride)
                val xFrac = ((i * step) / total).toFloat().coerceIn(0f, 1f)
                val wFrac = (((next - i) * step) / total).toFloat().coerceAtLeast(0.008f)
                val alt = (yAlt[i] + yAlt[next]) / 2f
                val barHFrac = (0.18f + ((alt - low) / range) * 0.72f).coerceIn(0.18f, 0.92f)
                val barColor = climbProGradeColor(if (i < grades.size) grades[i].toDouble() else gradePct)
                val alpha = if (xFrac <= playheadFrac) 0.90f else 0.30f

                drawRect(
                    color = barColor.copy(alpha = alpha),
                    topLeft = Offset(xFrac * w, h * (1f - barHFrac)),
                    size = Size(wFrac * w + 0.8f, h * barHFrac)
                )
                i += stride
            }

            // Start & Finish dashed markers
            val dashEffect = PathEffect.dashPathEffect(floatArrayOf(5f, 4f), 0f)
            val startX = (route.segmentStartMeters / total).toFloat().coerceIn(0f, 1f) * w
            val finishX = (route.segmentEndMeters / total).toFloat().coerceIn(0f, 1f) * w
            drawLine(
                color = Color(0xFF4ADE80).copy(alpha = 0.7f),
                start = Offset(startX, 0f),
                end = Offset(startX, h),
                strokeWidth = 1.dp.toPx(),
                pathEffect = dashEffect
            )
            drawLine(
                color = Color(0xFFFB7185).copy(alpha = 0.7f),
                start = Offset(finishX, 0f),
                end = Offset(finishX, h),
                strokeWidth = 1.dp.toPx(),
                pathEffect = dashEffect
            )

            // Gold playhead line
            val px = playheadFrac * w
            drawLine(
                color = CycleStopCockpitColors.gold,
                start = Offset(px, 0f),
                end = Offset(px, h),
                strokeWidth = 2.dp.toPx()
            )
            drawCircle(
                color = CycleStopCockpitColors.gold,
                radius = 3.dp.toPx(),
                center = Offset(px, 4.dp.toPx())
            )
        }

        // Compact overlay metadata at top corners
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 8.dp, vertical = 4.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Box(
                modifier = Modifier
                    .background(Color(0xC80C121B), RoundedCornerShape(4.dp))
                    .padding(horizontal = 6.dp, vertical = 1.dp)
            ) {
                Text(
                    text = "当前坡度 ${formatSignedGrade(gradePct)}",
                    style = tabularStyle(TextStyle(color = gradeColor, fontSize = 11.sp, fontWeight = FontWeight.ExtraBold))
                )
            }
            Row(
                modifier = Modifier
                    .background(Color(0xC80C121B), RoundedCornerShape(4.dp))
                    .padding(horizontal = 6.dp, vertical = 1.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                if (turnaroundState.isNotBlank()) {
                    Text(
                        text = "↻ 掉头",
                        color = CycleStopCockpitColors.gold,
                        fontSize = 10.sp,
                        fontWeight = FontWeight.Bold
                    )
                }
                Text(
                    text = String.format(
                        Locale.US,
                        "爬升 %.0fm · %.2f / %.2f km",
                        totalAscentM,
                        clampedS / 1000.0,
                        total / 1000.0
                    ),
                    style = tabularStyle(TextStyle(color = CycleStopCockpitColors.ink, fontSize = 10.sp, fontWeight = FontWeight.SemiBold))
                )
            }
        }
    }
}
