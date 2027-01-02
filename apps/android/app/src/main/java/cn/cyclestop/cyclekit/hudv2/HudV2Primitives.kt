package cn.cyclestop.cyclekit.hudv2

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import cn.cyclestop.cyclekit.packs.HudWidgetDescriptor
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.tan

private val TabularStyle = TextStyle(fontFeatureSettings = "tnum")

/**
 * Spec v0.2 `display-number` zero-blur Jetpack Compose kinetic numeral primitive.
 */
@Composable
fun HudV2DisplayNumber(
    widget: HudWidgetDescriptor,
    reading: HudV2MetricReading,
    context: HudV2RenderContext = HudV2RenderContext(),
    modifier: Modifier = Modifier,
) {
    val active = reading.isActive
    val fontSize = when (widget.size) {
        "L" -> 30.sp
        "S" -> 16.sp
        else -> 20.sp
    }
    val isRace = widget.face == "race" || widget.fontRole == "condensed-italic"
    val zoneColor = Color(
        when {
            !active || reading.value == null -> HudV2ColorScales.DISCONNECTED_INK_ARGB
            reading.field == "powerW" -> HudV2ColorScales.powerZone(reading.value, context.ftpW).colorArgb
            reading.field == "heartRateBpm" -> HudV2ColorScales.hrZone(reading.value, context.maxHrBpm).colorArgb
            reading.field == "gradePct" -> HudV2ColorScales.climbProColorArgb(reading.value)
            else -> HudV2ColorScales.WARM_GOLD_ARGB
        }
    )
    val labelZh = when (reading.field) {
        "powerW" -> "功率"
        "heartRateBpm" -> "心率"
        "cadenceRpm" -> "踏频"
        "speedKmh" -> "速度"
        "gradePct" -> "坡度"
        "elapsedSec" -> "用时"
        "progress01" -> "进度"
        else -> reading.field
    }
    val zoneCode = if (active && reading.field == "powerW" && reading.value != null) {
        HudV2ColorScales.powerZone(reading.value, context.ftpW).code
    } else null

    Row(
        modifier = modifier
            .clip(RoundedCornerShape(8.dp))
            .background(Color(0xC70D121A)),
    ) {
        if (widget.zoneEdge == "left") {
            Box(
                modifier = Modifier
                    .width(4.dp)
                    .height(54.dp)
                    .background(zoneColor),
            )
        }
        Column(modifier = Modifier.padding(horizontal = 8.dp, vertical = 6.dp).fillMaxWidth()) {
            if (widget.zoneEdge == "top") {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(3.dp)
                        .background(zoneColor),
                )
                Spacer(modifier = Modifier.height(2.dp))
            }
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = labelZh,
                    color = Color(0xFFCBD5E1),
                    fontSize = 10.sp,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                )
                if (reading.status == HudV2FieldStatus.DISCONNECTED || reading.status == HudV2FieldStatus.STALE) {
                    Text(
                        text = if (reading.status == HudV2FieldStatus.DISCONNECTED) "断连" else "过期",
                        color = Color(0xFFF87171),
                        fontSize = 9.sp,
                        fontWeight = FontWeight.Bold,
                        maxLines = 1,
                    )
                } else if (zoneCode != null) {
                    Text(
                        text = zoneCode,
                        color = Color(0xFF0A0E14),
                        fontSize = 9.sp,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier
                            .clip(RoundedCornerShape(4.dp))
                            .background(zoneColor)
                            .padding(horizontal = 5.dp, vertical = 1.dp),
                    )
                }
            }
            Row(
                verticalAlignment = Alignment.Bottom,
                horizontalArrangement = Arrangement.spacedBy(3.dp),
            ) {
                Text(
                    text = if (active) reading.formatted else HudV2ColorScales.MISSING_PLACEHOLDER,
                    color = if (active) {
                        Color(if (reading.field == "powerW") HudV2ColorScales.WARM_GOLD_ARGB else 0xFFF8FAFCL)
                    } else {
                        Color(HudV2ColorScales.DISCONNECTED_INK_ARGB)
                    },
                    fontSize = fontSize,
                    fontWeight = FontWeight.Bold,
                    fontStyle = if (isRace) FontStyle.Italic else FontStyle.Normal,
                    maxLines = 1,
                    softWrap = false,
                    style = TabularStyle,
                )
                if (reading.unit.isNotEmpty() && !reading.formatted.endsWith(reading.unit)) {
                    Text(
                        text = reading.unit,
                        color = Color(0xFF94A3B8),
                        fontSize = 10.sp,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 1,
                        softWrap = false,
                    )
                }
            }
        }
    }
}

/**
 * Spec v0.2 `arc-gauge` zero-blur Jetpack Compose Canvas open wing/radial tick arc primitive.
 */
@Composable
fun HudV2ArcGauge(
    widget: HudWidgetDescriptor,
    reading: HudV2MetricReading,
    context: HudV2RenderContext = HudV2RenderContext(),
    modifier: Modifier = Modifier,
) {
    val active = reading.isActive
    val sweepDeg = (widget.sweepDeg ?: 224).toFloat()
    val startDeg = (widget.startAngleDeg ?: (360.0 - sweepDeg / 2.0)).toFloat()
    val tickCount = (widget.tickCount ?: 28).coerceIn(0, 91)
    val scaleMax = when (reading.field) {
        "powerW" -> (context.ftpW * 1.8).coerceAtLeast(1.0)
        "cadenceRpm" -> 130.0
        else -> 65.0
    }
    val ratio = if (active && reading.value != null) (reading.value / scaleMax).coerceIn(0.0, 1.0).toFloat() else 0f
    val activeColor = Color(
        when {
            !active || reading.value == null -> HudV2ColorScales.DISCONNECTED_INK_ARGB
            reading.field == "powerW" -> HudV2ColorScales.powerZone(reading.value, context.ftpW).colorArgb
            else -> HudV2ColorScales.WARM_GOLD_ARGB
        }
    )

    Box(modifier = modifier.height(98.dp).fillMaxWidth(), contentAlignment = Alignment.Center) {
        Canvas(modifier = Modifier.matchParentSize()) {
            val center = Offset(size.width / 2f, size.height * 0.54f)
            val radius = min(size.width, size.height) * 0.40f
            val topLeft = Offset(center.x - radius, center.y - radius)
            val arcSize = Size(radius * 2f, radius * 2f)

            // Zero-blur translucent dark scrim circle
            drawCircle(color = Color(0xB80A0E14), radius = radius * 0.84f, center = center)

            // Base arc track
            drawArc(
                color = Color(0x5794A3B8),
                startAngle = startDeg - 90f,
                sweepAngle = sweepDeg,
                useCenter = false,
                topLeft = topLeft,
                size = arcSize,
                style = Stroke(width = 6.dp.toPx(), cap = StrokeCap.Round),
            )

            // Active arc (extinguished when disconnected/stale)
            if (active && ratio > 0f) {
                drawArc(
                    color = activeColor,
                    startAngle = startDeg - 90f,
                    sweepAngle = sweepDeg * ratio,
                    useCenter = false,
                    topLeft = topLeft,
                    size = arcSize,
                    style = Stroke(width = 6.dp.toPx(), cap = StrokeCap.Round),
                )
            }

            if (tickCount > 1) {
                for (i in 0 until tickCount) {
                    val frac = i.toFloat() / (tickCount - 1).toFloat()
                    val rad = ((startDeg + sweepDeg * frac - 90f) * PI / 180.0)
                    val major = i % 5 == 0
                    val innerR = radius - (if (major) 10.dp.toPx() else 6.dp.toPx())
                    val p1 = Offset(center.x + (cos(rad) * innerR).toFloat(), center.y + (sin(rad) * innerR).toFloat())
                    val p2 = Offset(center.x + (cos(rad) * (radius - 1f)).toFloat(), center.y + (sin(rad) * (radius - 1f)).toFloat())
                    val lit = active && frac <= ratio
                    drawLine(
                        color = if (lit) activeColor else Color(0x3DFFFFFF),
                        start = p1,
                        end = p2,
                        strokeWidth = if (major) 1.8.dp.toPx() else 1.1.dp.toPx(),
                    )
                }
            }
        }
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Text(
                text = if (active) reading.formatted else HudV2ColorScales.MISSING_PLACEHOLDER,
                color = Color(if (active) (if (reading.field == "powerW") HudV2ColorScales.WARM_GOLD_ARGB else 0xFFF8FAFCL) else HudV2ColorScales.DISCONNECTED_INK_ARGB),
                fontSize = 22.sp,
                fontWeight = FontWeight.Bold,
                maxLines = 1,
                style = TabularStyle,
            )
            if (reading.unit.isNotEmpty()) {
                Text(text = reading.unit, color = Color(0xFF94A3B8), fontSize = 10.sp, fontWeight = FontWeight.SemiBold)
            }
        }
    }
}

/**
 * Spec v0.2 `diagonal-bar` zero-blur Jetpack Compose Canvas skewed speed/power pulse beam.
 */
@Composable
fun HudV2DiagonalBar(
    widget: HudWidgetDescriptor,
    reading: HudV2MetricReading,
    modifier: Modifier = Modifier,
) {
    val active = reading.isActive
    val segments = (widget.segments ?: 16).coerceIn(8, 32)
    val skewDeg = (widget.skewDeg ?: -18.0).coerceIn(-24.0, 0.0)
    val scaleMax = (widget.scaleMax ?: if (reading.field == "speedKmh") 55.0 else 400.0).coerceAtLeast(1.0)
    val litCount = HudV2ColorScales.litDiagonalSegments(reading, scaleMax, segments)

    Column(
        modifier = modifier
            .clip(RoundedCornerShape(8.dp))
            .background(Color(0xB80D121A))
            .padding(8.dp),
    ) {
        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            Text(text = reading.unit.ifEmpty { reading.field }, color = Color(0xFFCBD5E1), fontSize = 11.sp)
            Text(
                text = if (active) reading.formatted else HudV2ColorScales.MISSING_PLACEHOLDER,
                color = Color(if (active) 0xFFF8FAFCL else HudV2ColorScales.DISCONNECTED_INK_ARGB),
                fontSize = 18.sp,
                fontWeight = FontWeight.ExtraBold,
                style = TabularStyle,
            )
        }
        Spacer(modifier = Modifier.height(4.dp))
        Canvas(modifier = Modifier.fillMaxWidth().height(20.dp)) {
            val gap = 3.dp.toPx()
            val segW = ((size.width - gap * (segments - 1) - 10f) / segments).coerceAtLeast(2f)
            val skewDx = (tan(-skewDeg * PI / 180.0) * size.height).toFloat()
            for (i in 0 until segments) {
                val x = i * (segW + gap)
                val path = Path().apply {
                    moveTo(x + skewDx, 0f)
                    lineTo(x + segW + skewDx, 0f)
                    lineTo(x + segW, size.height)
                    lineTo(x, size.height)
                    close()
                }
                val isLit = i < litCount
                val frac = (i + 1f) / segments.toFloat()
                val litColor = Color(
                    when {
                        frac < 0.35f -> 0xFF38BDF8L
                        frac < 0.65f -> 0xFF22A86BL
                        frac < 0.85f -> 0xFFE5B217L
                        else -> 0xFFF06D2FL
                    }
                )
                drawPath(path = path, color = if (isLit) litColor else Color(0x3D94A3B8))
            }
        }
    }
}

/**
 * Spec v0.2 `inclinometer` zero-blur Jetpack Compose Canvas horizon grade inclinometer.
 */
@Composable
fun HudV2Inclinometer(
    widget: HudWidgetDescriptor,
    reading: HudV2MetricReading,
    modifier: Modifier = Modifier,
) {
    val active = reading.isActive
    val grade = reading.value ?: 0.0
    val tiltDeg = if (active) -HudV2ColorScales.inclinometerAngleDeg(grade).toFloat() else 0f
    val gradeColor = Color(if (active) HudV2ColorScales.climbProColorArgb(grade) else HudV2ColorScales.DISCONNECTED_INK_ARGB)

    Row(
        modifier = modifier
            .clip(RoundedCornerShape(10.dp))
            .background(Color(0xB80A0E14))
            .padding(horizontal = 8.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        Canvas(modifier = Modifier.size(width = 64.dp, height = 44.dp)) {
            val center = Offset(size.width * 0.5f, size.height * 0.62f)
            drawLine(
                color = Color(0x47E2E8F0),
                start = Offset(4f, center.y),
                end = Offset(size.width - 4f, center.y),
                strokeWidth = 1.dp.toPx(),
                pathEffect = PathEffect.dashPathEffect(floatArrayOf(5f, 5f)),
            )
            rotate(degrees = tiltDeg, pivot = center) {
                drawLine(
                    color = gradeColor,
                    start = Offset(center.x - size.width * 0.40f, center.y),
                    end = Offset(center.x + size.width * 0.40f, center.y),
                    strokeWidth = 2.2.dp.toPx(),
                    cap = StrokeCap.Round,
                )
                val bikeColor = Color(if (active) 0xFFF8FAFCL else HudV2ColorScales.DISCONNECTED_INK_ARGB)
                val wr = 4.dp.toPx()
                val wx = 10.dp.toPx()
                val wy = 5.dp.toPx()
                drawCircle(color = bikeColor, radius = wr, center = Offset(center.x - wx, center.y - wy), style = Stroke(width = 1.4.dp.toPx()))
                drawCircle(color = bikeColor, radius = wr, center = Offset(center.x + wx, center.y - wy), style = Stroke(width = 1.4.dp.toPx()))
                val frame = Path().apply {
                    moveTo(center.x - wx, center.y - wy)
                    lineTo(center.x - 1.dp.toPx(), center.y - wy)
                    lineTo(center.x + 5.dp.toPx(), center.y - 12.dp.toPx())
                    lineTo(center.x - 4.dp.toPx(), center.y - 12.dp.toPx())
                    close()
                    moveTo(center.x + 5.dp.toPx(), center.y - 12.dp.toPx())
                    lineTo(center.x + wx, center.y - wy)
                }
                drawPath(path = frame, color = bikeColor, style = Stroke(width = 1.4.dp.toPx(), cap = StrokeCap.Round))
            }
        }
        Spacer(modifier = Modifier.width(8.dp))
        Column(horizontalAlignment = Alignment.End) {
            Text(text = "坡度", color = Color(0xFF94A3B8), fontSize = 10.sp, fontWeight = FontWeight.SemiBold)
            Text(
                text = if (active) "${reading.formatted}%" else HudV2ColorScales.MISSING_PLACEHOLDER,
                color = gradeColor,
                fontSize = 17.sp,
                fontWeight = FontWeight.Bold,
                maxLines = 1,
                softWrap = false,
                style = TabularStyle,
            )
        }
    }
}

/**
 * Spec v0.2 `sparkline` zero-blur Jetpack Compose Canvas rolling telemetry trend ribbon.
 */
@Composable
fun HudV2Sparkline(
    widget: HudWidgetDescriptor,
    reading: HudV2MetricReading,
    context: HudV2RenderContext = HudV2RenderContext(),
    modifier: Modifier = Modifier,
) {
    val active = reading.isActive
    val maxSamples = (widget.samples ?: 24).coerceIn(8, 32)
    val strokeWidthDp = (widget.strokeWidthPx ?: 2.0).coerceIn(1.5, 3.0).toFloat()
    val fillAlpha = (widget.fillAlpha ?: 0.22).coerceIn(0.0, 0.35).toFloat()
    val pts = HudV2ColorScales.normalizedSparklinePoints(
        reading = reading,
        history = context.historyByField[reading.field].orEmpty(),
        maxSamples = maxSamples,
    )
    val strokeColor = Color(
        when {
            !active || reading.value == null -> HudV2ColorScales.DISCONNECTED_INK_ARGB
            reading.field == "heartRateBpm" -> HudV2ColorScales.hrZone(reading.value, context.maxHrBpm).colorArgb
            reading.field == "powerW" -> HudV2ColorScales.powerZone(reading.value, context.ftpW).colorArgb
            else -> 0xFF38BDF8L
        }
    )

    Column(
        modifier = modifier
            .clip(RoundedCornerShape(8.dp))
            .background(Color(0xB80D121A))
            .padding(8.dp),
    ) {
        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            Text(text = reading.unit.ifEmpty { reading.field }, color = Color(0xFFCBD5E1), fontSize = 11.sp)
            Text(
                text = if (active) reading.formatted else HudV2ColorScales.MISSING_PLACEHOLDER,
                color = Color(if (active) 0xFFF8FAFCL else HudV2ColorScales.DISCONNECTED_INK_ARGB),
                fontSize = 18.sp,
                fontWeight = FontWeight.ExtraBold,
                style = TabularStyle,
            )
        }
        Spacer(modifier = Modifier.height(4.dp))
        Canvas(modifier = Modifier.fillMaxWidth().height(36.dp)) {
            if (!active || pts.size < 2) return@Canvas
            val linePath = Path()
            val areaPath = Path()
            pts.forEachIndexed { idx, (nx, ny) ->
                val px = nx * size.width
                val py = size.height - ny * size.height
                if (idx == 0) {
                    linePath.moveTo(px, py)
                    areaPath.moveTo(px, size.height)
                    areaPath.lineTo(px, py)
                } else {
                    linePath.lineTo(px, py)
                    areaPath.lineTo(px, py)
                }
            }
            val lastX = pts.last().first * size.width
            areaPath.lineTo(lastX, size.height)
            areaPath.close()
            if (fillAlpha > 0f) {
                drawPath(path = areaPath, color = strokeColor.copy(alpha = fillAlpha))
            }
            drawPath(
                path = linePath,
                color = strokeColor,
                style = Stroke(width = strokeWidthDp.dp.toPx(), cap = StrokeCap.Round),
            )
        }
    }
}

/**
 * Unified declarative Compose dispatcher for all 5 Spec v0.2 HUD primitives.
 */
@Composable
fun HudV2PrimitiveRenderer(
    widget: HudWidgetDescriptor,
    frame: HudV2TelemetryFrame,
    context: HudV2RenderContext = HudV2RenderContext(),
    modifier: Modifier = Modifier,
) {
    val reading = frame.metric(widget.bind ?: "powerW")
    when (widget.kind) {
        "display-number" -> HudV2DisplayNumber(widget, reading, context, modifier)
        "arc-gauge" -> HudV2ArcGauge(widget, reading, context, modifier)
        "diagonal-bar" -> HudV2DiagonalBar(widget, reading, modifier)
        "inclinometer" -> HudV2Inclinometer(widget, reading, modifier)
        "sparkline" -> HudV2Sparkline(widget, reading, context, modifier)
        else -> HudV2DisplayNumber(widget, reading, context, modifier)
    }
}
