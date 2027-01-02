package cn.cyclestop.cyclekit.hudv2

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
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
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import cn.cyclestop.cyclekit.ui.theme.CycleStopFontFamilies
import java.util.Locale
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.tan

private object HudCompStyle {
    val ink = Color(0xFFF5F7FA)
    val muted = Color(0xFF98A4B8)
    val warmGold = Color(0xFFFFE39A)
    val chronoGold = Color(0xFFF5C451)
    val cyan = Color(0xFF65E9E1)
    val panelBg = Color(0xE00A0F18)
    val panelBgSoft = Color(0xC40B111C)
    val border = Color(0x28FFFFFF)
    val track = Color(0x3898A4B8)
    val zoneRatios = doubleArrayOf(0.0, 0.55, 0.75, 0.90, 1.05, 1.20, 1.50, 1.80)

    fun tnum(
        sizeSp: Float,
        weight: FontWeight = FontWeight.Bold,
        color: Color = ink,
        italic: Boolean = false,
        letterSpacingSp: Float = 0f,
    ): TextStyle = TextStyle(
        fontFamily = CycleStopFontFamilies.NumericTabular,
        fontSize = sizeSp.sp,
        fontWeight = weight,
        fontStyle = if (italic) FontStyle.Italic else FontStyle.Normal,
        color = color,
        letterSpacing = letterSpacingSp.sp,
        fontFeatureSettings = "tnum",
    )

    fun liveNumber(frame: HudV2TelemetryFrame, field: String): Double? {
        val m = frame.metric(field)
        return if (m.isActive) m.value else null
    }

    fun polar(cx: Float, cy: Float, radius: Float, deg: Double): Offset {
        val rad = deg * PI / 180.0
        return Offset(
            x = cx + (radius * cos(rad)).toFloat(),
            y = cy + (radius * sin(rad)).toFloat(),
        )
    }

    fun powerModeSublabel(ctx: HudV2RenderContext): String = when {
        ctx.isFreeRide -> "自由骑"
        ctx.isCourseMode && ctx.targetWatts != null && ctx.targetWatts > 0 ->
            "ERG 目标 ${ctx.targetWatts.roundToInt()} W"
        ctx.isCourseMode -> "ERG ${ctx.intensityPercent}%"
        else -> "SIM 控阻"
    }
}

data class DualRingScaleLabel(
    val watts: Int,
    val ratio: Double,
    val deg: Double,
    val xPx: Float,
    val yPx: Float,
    val minEdgeMarginPx: Float,
)

/**
 * Pure deterministic geometry for Android Dual-Ring Sport HUDs (`watchmaker-dual-ring` & `chrono-dual-ring`),
 * 1:1 aligned with iPadOS `DualRingSportHudView` (unified 270° sweep, FTP wattage labels, anti-collision ticks).
 */
object DualRingScaleGeometry {
    const val START_DEG: Double = 135.0
    const val SWEEP_DEG: Double = 270.0
    const val DESIGN_UNIT: Float = 290.0f
    const val OUTER_RADIUS_UNITS: Float = 96.0f
    const val INNER_RADIUS_UNITS: Float = 76.0f
    const val TICK_INNER_MAJOR_UNITS: Float = 101.0f
    const val TICK_INNER_MINOR_UNITS: Float = 102.0f
    const val TICK_OUTER_MAJOR_UNITS: Float = 106.5f
    const val TICK_OUTER_MAJOR_NEAR_LABEL_UNITS: Float = 105.0f
    const val TICK_OUTER_MINOR_UNITS: Float = 104.5f
    const val TICK_STROKE_MAJOR_UNITS: Float = 1.8f
    const val LABEL_RADIUS_UNITS: Float = 122.0f
    const val LABEL_TEXT_SIZE_UNITS: Float = 9.0f

    /**
     * Pure pixel font size proportional to [canvasSizePx] (`scale = canvasSizePx / DESIGN_UNIT`).
     * Never multiplies by `density` a second time because Compose Canvas sizes are already in px
     * (Codex R2 P1-3), ensuring identical glyph-to-tick proportions across 1.0x–4.0x densities.
     */
    fun computeLabelTextSizePx(canvasSizePx: Float): Float {
        val scale = canvasSizePx / DESIGN_UNIT
        return LABEL_TEXT_SIZE_UNITS * scale
    }

    /**
     * Conservative outer tip radius (in px) of a major tick near a scale label, including its
     * round stroke cap (`strokeWidth * 0.5`).
     */
    fun tickOuterCapRadiusNearLabelPx(canvasSizePx: Float): Float {
        val scale = canvasSizePx / DESIGN_UNIT
        return (TICK_OUTER_MAJOR_NEAR_LABEL_UNITS + TICK_STROKE_MAJOR_UNITS * 0.5f) * scale
    }

    fun labelRatios(isChrono: Boolean): List<Double> =
        if (isChrono) listOf(0.0, 0.3, 0.6, 0.9, 1.2, 1.5, 1.8)
        else listOf(0.55, 0.75, 0.9, 1.05, 1.2, 1.5)

    fun isNearLabelAngle(deg: Double, isChrono: Boolean, toleranceDeg: Double = 3.5): Boolean {
        return labelRatios(isChrono).any { ratio ->
            val labelDeg = START_DEG + (ratio / 1.8) * SWEEP_DEG
            abs(deg - labelDeg) <= toleranceDeg
        }
    }

    fun computeLabels(isChrono: Boolean, ftpW: Double, canvasSizePx: Float): List<DualRingScaleLabel> {
        val safeFtp = max(80.0, ftpW)
        val cx = canvasSizePx * 0.5f
        val cy = canvasSizePx * 0.5f
        val scale = canvasSizePx / DESIGN_UNIT
        val labelR = LABEL_RADIUS_UNITS * scale
        return labelRatios(isChrono).map { ratio ->
            val deg = START_DEG + (ratio / 1.8) * SWEEP_DEG
            val pt = HudCompStyle.polar(cx, cy, labelR, deg)
            val edgeMargin = min(
                min(pt.x, canvasSizePx - pt.x),
                min(pt.y, canvasSizePx - pt.y),
            )
            DualRingScaleLabel(
                watts = (ratio * safeFtp).roundToInt(),
                ratio = ratio,
                deg = deg,
                xPx = pt.x,
                yPx = pt.y,
                minEdgeMarginPx = edgeMargin,
            )
        }
    }
}

// ============================================================================
// 1 & 2. Dual-Ring Sport HUDs (`watchmaker-dual-ring` & `chrono-dual-ring`)
// ============================================================================

@Composable
fun DualRingSportHudCompose(
    isChrono: Boolean,
    frame: HudV2TelemetryFrame,
    ctx: HudV2RenderContext,
    compact: Boolean = false,
    modifier: Modifier = Modifier,
) {
    val power = HudCompStyle.liveNumber(frame, "powerW")
    val cadence = HudCompStyle.liveNumber(frame, "cadenceRpm")
    val hr = HudCompStyle.liveNumber(frame, "heartRateBpm")
    val speed = HudCompStyle.liveNumber(frame, "speedKmh")
    val grade = HudCompStyle.liveNumber(frame, "gradePct")

    val ftp = max(80.0, ctx.ftpW)
    val weight = max(35.0, ctx.weightKg)
    val zone = power?.let { HudV2ColorScales.powerZone(it, ftp) }
    val zoneColor = zone?.let { Color(it.colorArgb) } ?: HudCompStyle.muted
    val hrZone = hr?.let { HudV2ColorScales.hrZone(it, ctx.maxHrBpm) }
    val hrColor = hrZone?.let { Color(it.colorArgb) } ?: HudCompStyle.muted
    val gradeColor = grade?.let { Color(HudV2ColorScales.climbProColorArgb(it)) } ?: HudCompStyle.muted

    val dialSize: Dp = if (compact) 196.dp else 232.dp
    val accentColor = if (isChrono) HudCompStyle.chronoGold else HudCompStyle.warmGold

    Column(
        modifier = modifier
            .clip(RoundedCornerShape(16.dp))
            .background(HudCompStyle.panelBg)
            .border(1.dp, if (isChrono) accentColor.copy(alpha = 0.28f) else HudCompStyle.border, RoundedCornerShape(16.dp))
            .padding(horizontal = 10.dp, vertical = 8.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        // P1-1: Course target capsule sits cleanly above the dial with >=8dp spacing
        if (!compact && ctx.isCourseMode) {
            val targetText = if (!ctx.isFreeRide && ctx.targetWatts != null && ctx.targetWatts > 0.0) {
                val lo = max(0, (ctx.targetWatts - 10.0).roundToInt())
                val hi = (ctx.targetWatts + 10.0).roundToInt()
                "目标 $lo–$hi W · ERG ${ctx.intensityPercent}%"
            } else if (ctx.isFreeRide) {
                "自由骑行 · 实时功率"
            } else {
                "课程模式 · ERG ${ctx.intensityPercent}%"
            }
            Box(
                modifier = Modifier
                    .clip(RoundedCornerShape(999.dp))
                    .background(Color(0xD60B1018))
                    .border(1.dp, Color(0x24FFFFFF), RoundedCornerShape(999.dp))
                    .padding(horizontal = 10.dp, vertical = 4.dp),
            ) {
                Text(
                    text = targetText,
                    style = HudCompStyle.tnum(10.5f, FontWeight.Bold, HudCompStyle.warmGold),
                    maxLines = 1,
                    softWrap = false,
                )
            }
        }

        Box(
            modifier = Modifier.size(dialSize),
            contentAlignment = Alignment.Center,
        ) {
            Canvas(modifier = Modifier.fillMaxSize()) {
                val canvasMin = min(size.width, size.height)
                val cx = size.width * 0.5f
                val cy = size.height * 0.5f
                // P1-3: 1:1 with iPad DualRingSportHudView — unified 270° sweep, safe-inset scale,
                // FTP wattage scale labels, and shortened ticks near labels so lines never pierce digits.
                val scale = canvasMin / DualRingScaleGeometry.DESIGN_UNIT
                val outerR = DualRingScaleGeometry.OUTER_RADIUS_UNITS * scale
                val innerR = DualRingScaleGeometry.INNER_RADIUS_UNITS * scale
                val startDeg = DualRingScaleGeometry.START_DEG
                val sweepDeg = DualRingScaleGeometry.SWEEP_DEG
                val maxPower = ftp * 1.8

                // Subtle radial face shading (zero blur)
                drawCircle(
                    brush = Brush.radialGradient(
                        colors = listOf(Color(0xFF141B29), Color(0xFF0A0F18)),
                        center = Offset(cx, cy),
                        radius = 114f * scale,
                    ),
                    radius = 112f * scale,
                    center = Offset(cx, cy),
                )

                // Outer 7-zone segmented power track
                val strokeW = (if (isChrono) 8.5f else 7.5f) * scale
                val arcTopLeft = Offset(cx - outerR, cy - outerR)
                val arcSize = Size(outerR * 2f, outerR * 2f)
                for (i in 0 until HudV2ColorScales.POWER_ZONES.size) {
                    val r0 = HudCompStyle.zoneRatios[i] / 1.8
                    val r1 = HudCompStyle.zoneRatios[i + 1] / 1.8
                    val segStart = (startDeg + r0 * sweepDeg).toFloat()
                    val segSweep = ((r1 - r0) * sweepDeg - 1.2).toFloat().coerceAtLeast(2f)
                    val zCol = Color(HudV2ColorScales.POWER_ZONES[i].colorArgb)
                    drawArc(
                        color = zCol.copy(alpha = if (isChrono) 0.30f else 0.24f),
                        startAngle = segStart,
                        sweepAngle = segSweep,
                        useCenter = false,
                        topLeft = arcTopLeft,
                        size = arcSize,
                        style = Stroke(width = strokeW, cap = StrokeCap.Butt),
                    )
                }

                // Outer ticks (Chrono 36 colored ticks vs Watchmaker 27 fine ticks), cleared from labels
                val tickCount = if (isChrono) 36 else 27
                val majorStep = if (isChrono) 6 else 3
                for (i in 0..tickCount) {
                    val frac = i.toDouble() / tickCount.toDouble()
                    val deg = startDeg + frac * sweepDeg
                    val isMajor = (i % majorStep == 0)
                    val nearLabel = isMajor && DualRingScaleGeometry.isNearLabelAngle(deg, isChrono)
                    val rIn = (if (isMajor) DualRingScaleGeometry.TICK_INNER_MAJOR_UNITS else DualRingScaleGeometry.TICK_INNER_MINOR_UNITS) * scale
                    val rOut = when {
                        nearLabel -> DualRingScaleGeometry.TICK_OUTER_MAJOR_NEAR_LABEL_UNITS * scale
                        isMajor -> DualRingScaleGeometry.TICK_OUTER_MAJOR_UNITS * scale
                        else -> DualRingScaleGeometry.TICK_OUTER_MINOR_UNITS * scale
                    }
                    val p0 = HudCompStyle.polar(cx, cy, rIn, deg)
                    val p1 = HudCompStyle.polar(cx, cy, rOut, deg)
                    val tickCol = if (isChrono) {
                        val z = HudV2ColorScales.powerZone(frac * maxPower, ftp)
                        Color(z.colorArgb).copy(alpha = if (isMajor) 0.90f else 0.45f)
                    } else {
                        HudCompStyle.ink.copy(alpha = if (isMajor) 0.60f else 0.24f)
                    }
                    drawLine(
                        color = tickCol,
                        start = p0,
                        end = p1,
                        strokeWidth = (if (isMajor) 1.8f else 1.0f) * scale,
                        cap = StrokeCap.Round,
                    )
                }

                // FTP-scaled wattage dial labels (single pixel scale, zero density double-multiply,
                // zero clipping, zero tick intersection across 1.0x–4.0x densities — Codex R2 P1-3).
                val labels = DualRingScaleGeometry.computeLabels(isChrono, ftp, canvasMin)
                val textPaint = android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG).apply {
                    color = android.graphics.Color.parseColor("#CBD5E1")
                    textAlign = android.graphics.Paint.Align.CENTER
                    textSize = DualRingScaleGeometry.computeLabelTextSizePx(canvasMin)
                    isFakeBoldText = true
                    fontFeatureSettings = "tnum"
                }
                val fm = textPaint.fontMetrics
                val baselineShift = -(fm.ascent + fm.descent) * 0.5f
                val offsetX = (size.width - canvasMin) * 0.5f
                val offsetY = (size.height - canvasMin) * 0.5f
                for (lbl in labels) {
                    drawContext.canvas.nativeCanvas.drawText(
                        lbl.watts.toString(),
                        offsetX + lbl.xPx,
                        offsetY + lbl.yPx + baselineShift,
                        textPaint,
                    )
                }

                // Active power sweep + needle
                if (power != null && power > 0.0) {
                    val pFrac = (power / maxPower).coerceIn(0.0, 1.0)
                    val pSweep = (pFrac * sweepDeg).toFloat()
                    drawArc(
                        color = zoneColor,
                        startAngle = startDeg.toFloat(),
                        sweepAngle = pSweep,
                        useCenter = false,
                        topLeft = arcTopLeft,
                        size = arcSize,
                        style = Stroke(width = strokeW * 1.12f, cap = StrokeCap.Round),
                    )
                    val needleDeg = startDeg + pFrac * sweepDeg
                    val tip = HudCompStyle.polar(cx, cy, outerR + strokeW * 0.2f, needleDeg)
                    val base = HudCompStyle.polar(cx, cy, outerR - strokeW * 1.85f, needleDeg)
                    drawLine(
                        color = if (isChrono) Color(0xFFEF4444) else accentColor,
                        start = base,
                        end = tip,
                        strokeWidth = if (isChrono) 3.4f else 4.2f,
                        cap = StrokeCap.Round,
                    )
                }

                // ERG Target bracket marker (when in Course ERG mode)
                if (!ctx.isFreeRide && ctx.targetWatts != null && ctx.targetWatts > 0.0) {
                    val tFrac = (ctx.targetWatts / maxPower).coerceIn(0.0, 1.0)
                    val tDeg = startDeg + tFrac * sweepDeg
                    val m0 = HudCompStyle.polar(cx, cy, outerR + strokeW * 0.55f, tDeg)
                    val m1 = HudCompStyle.polar(cx, cy, outerR - strokeW * 0.65f, tDeg)
                    drawLine(
                        color = HudCompStyle.warmGold,
                        start = m0,
                        end = m1,
                        strokeWidth = 3.0f,
                        cap = StrokeCap.Round,
                    )
                }

                // Inner cadence ring (`0..120 rpm`)
                val cadStrokeW = strokeW * 0.62f
                val innerTopLeft = Offset(cx - innerR, cy - innerR)
                val innerSize = Size(innerR * 2f, innerR * 2f)
                drawArc(
                    color = HudCompStyle.track,
                    startAngle = startDeg.toFloat(),
                    sweepAngle = sweepDeg.toFloat(),
                    useCenter = false,
                    topLeft = innerTopLeft,
                    size = innerSize,
                    style = Stroke(width = cadStrokeW, cap = StrokeCap.Round),
                )
                if (cadence != null && cadence > 0.0) {
                    val cFrac = (cadence / 120.0).coerceIn(0.0, 1.0)
                    val cSweep = (cFrac * sweepDeg).toFloat()
                    drawArc(
                        color = HudCompStyle.cyan,
                        startAngle = startDeg.toFloat(),
                        sweepAngle = cSweep,
                        useCenter = false,
                        topLeft = innerTopLeft,
                        size = innerSize,
                        style = Stroke(width = cadStrokeW, cap = StrokeCap.Round),
                    )
                    val dotPos = HudCompStyle.polar(cx, cy, innerR, startDeg + cFrac * sweepDeg)
                    drawCircle(color = Color.White, radius = cadStrokeW * 0.72f, center = dotPos)
                }
            }

            // Center Power + Zone + W/kg + Cadence readout
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(1.dp),
            ) {
                Text(
                    text = zone?.let { "${it.code} · ${it.nameZh}" } ?: HudCompStyle.powerModeSublabel(ctx),
                    style = HudCompStyle.tnum(10.5f, FontWeight.ExtraBold, zoneColor),
                    maxLines = 1,
                )
                Row(
                    verticalAlignment = Alignment.Bottom,
                    horizontalArrangement = Arrangement.spacedBy(2.dp),
                ) {
                    Text(
                        text = power?.roundToInt()?.toString() ?: HudV2ColorScales.MISSING_PLACEHOLDER,
                        style = HudCompStyle.tnum(if (compact) 34f else 40f, FontWeight.Black, HudCompStyle.ink, letterSpacingSp = -1f),
                        maxLines = 1,
                    )
                    Text(
                        text = "W",
                        style = HudCompStyle.tnum(12f, FontWeight.Bold, HudCompStyle.muted),
                        modifier = Modifier.padding(bottom = 5.dp),
                    )
                }
                val wkgText = power?.let { String.format(Locale.US, "%.2f W/kg", it / weight) } ?: "— W/kg"
                Text(
                    text = wkgText,
                    style = HudCompStyle.tnum(10.5f, FontWeight.SemiBold, HudCompStyle.muted),
                    maxLines = 1,
                )
                Spacer(Modifier.height(2.dp))
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                    modifier = Modifier
                        .clip(RoundedCornerShape(999.dp))
                        .background(Color(0x2265E9E1))
                        .padding(horizontal = 8.dp, vertical = 2.dp),
                ) {
                    Text(
                        text = cadence?.roundToInt()?.toString() ?: HudV2ColorScales.MISSING_PLACEHOLDER,
                        style = HudCompStyle.tnum(12f, FontWeight.ExtraBold, HudCompStyle.cyan),
                    )
                    Text(
                        text = "rpm",
                        style = HudCompStyle.tnum(9.5f, FontWeight.SemiBold, HudCompStyle.muted),
                    )
                }
            }
        }

        // Compact single-line mode chip + 3-metric footer (HR | Speed | Grade/Mode)
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(10.dp))
                .background(Color(0x22FFFFFF))
                .padding(horizontal = 8.dp, vertical = 5.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            CompactMetricCell(
                label = "心率",
                value = hr?.roundToInt()?.toString() ?: HudV2ColorScales.MISSING_PLACEHOLDER,
                unit = "bpm",
                valueColor = hrColor,
                modifier = Modifier.weight(1f),
            )
            CompactMetricCell(
                label = "速度",
                value = speed?.let { String.format(Locale.US, "%.1f", it) } ?: HudV2ColorScales.MISSING_PLACEHOLDER,
                unit = "km/h",
                valueColor = HudCompStyle.ink,
                modifier = Modifier.weight(1f),
            )
            CompactMetricCell(
                label = if (ctx.isCourseMode) "模式" else "坡度",
                value = if (ctx.isCourseMode) {
                    if (ctx.isFreeRide) "自由骑" else "${ctx.intensityPercent}%"
                } else {
                    grade?.let { String.format(Locale.US, "%+.1f%%", it) } ?: HudV2ColorScales.MISSING_PLACEHOLDER
                },
                unit = "",
                valueColor = if (ctx.isCourseMode) accentColor else gradeColor,
                modifier = Modifier.weight(1f),
            )
        }
    }
}

@Composable
private fun CompactMetricCell(
    label: String,
    value: String,
    unit: String,
    valueColor: Color,
    modifier: Modifier = Modifier,
) {
    Column(
        modifier = modifier,
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(1.dp),
    ) {
        Text(
            text = label,
            style = HudCompStyle.tnum(9.5f, FontWeight.SemiBold, HudCompStyle.muted),
            maxLines = 1,
        )
        Row(
            verticalAlignment = Alignment.Bottom,
            horizontalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Text(
                text = value,
                style = HudCompStyle.tnum(13.5f, FontWeight.ExtraBold, valueColor),
                maxLines = 1,
                softWrap = false,
                overflow = TextOverflow.Visible,
            )
            if (unit.isNotEmpty()) {
                Text(
                    text = unit,
                    style = HudCompStyle.tnum(8.5f, FontWeight.Medium, HudCompStyle.muted),
                    maxLines = 1,
                    softWrap = false,
                    modifier = Modifier.padding(bottom = 1.dp),
                )
            }
        }
    }
}

// ============================================================================
// 3 & 4. Kinetic Digits HUDs (`digits-stealth` & `digits-problock`)
// ============================================================================

@Composable
fun KineticDigitsHudCompose(
    isProBlock: Boolean,
    frame: HudV2TelemetryFrame,
    ctx: HudV2RenderContext,
    compact: Boolean = false,
    modifier: Modifier = Modifier,
) {
    val power = HudCompStyle.liveNumber(frame, "powerW")
    val cadence = HudCompStyle.liveNumber(frame, "cadenceRpm")
    val hr = HudCompStyle.liveNumber(frame, "heartRateBpm")
    val speed = HudCompStyle.liveNumber(frame, "speedKmh")
    val grade = HudCompStyle.liveNumber(frame, "gradePct")

    val ftp = max(80.0, ctx.ftpW)
    val weight = max(35.0, ctx.weightKg)
    val zone = power?.let { HudV2ColorScales.powerZone(it, ftp) }
    val zoneColor = zone?.let { Color(it.colorArgb) } ?: HudCompStyle.muted
    val hrZone = hr?.let { HudV2ColorScales.hrZone(it, ctx.maxHrBpm) }
    val hrColor = hrZone?.let { Color(it.colorArgb) } ?: HudCompStyle.muted
    val gradeColor = grade?.let { Color(HudV2ColorScales.climbProColorArgb(it)) } ?: HudCompStyle.muted
    val sublabel = HudCompStyle.powerModeSublabel(ctx)

    if (!isProBlock) {
        // `digits-stealth`: high-contrast frameless stealth numerals with Z-zone bar & Diana P2-1 live mode sublabel
        Column(
            modifier = modifier
                .clip(RoundedCornerShape(14.dp))
                .background(Color(0xB8080D16))
                .border(1.dp, Color(0x1EFFFFFF), RoundedCornerShape(14.dp))
                .padding(horizontal = 12.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Box(
                    modifier = Modifier
                        .width(4.dp)
                        .height(54.dp)
                        .clip(RoundedCornerShape(2.dp))
                        .background(zoneColor),
                )
                Column(modifier = Modifier.weight(1f)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = zone?.let { "${it.code} · ${it.nameZh}" } ?: "功率",
                            style = HudCompStyle.tnum(10.5f, FontWeight.ExtraBold, zoneColor),
                            maxLines = 1,
                        )
                        Text(
                            text = sublabel,
                            style = HudCompStyle.tnum(10.5f, FontWeight.Bold, HudCompStyle.warmGold),
                            maxLines = 1,
                        )
                    }
                    Row(
                        verticalAlignment = Alignment.Bottom,
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        Text(
                            text = power?.roundToInt()?.toString() ?: HudV2ColorScales.MISSING_PLACEHOLDER,
                            style = HudCompStyle.tnum(if (compact) 40f else 48f, FontWeight.Black, HudCompStyle.ink, italic = true, letterSpacingSp = -1.2f),
                            maxLines = 1,
                        )
                        Text(
                            text = "W",
                            style = HudCompStyle.tnum(13f, FontWeight.Bold, HudCompStyle.muted),
                            modifier = Modifier.padding(bottom = 7.dp),
                        )
                        Spacer(Modifier.weight(1f))
                        Text(
                            text = power?.let { String.format(Locale.US, "%.2f W/kg", it / weight) } ?: "—",
                            style = HudCompStyle.tnum(11.5f, FontWeight.SemiBold, HudCompStyle.muted),
                            modifier = Modifier.padding(bottom = 7.dp),
                        )
                    }
                }
            }

            // 16-segment power ratio strip
            val pFrac = power?.let { (it / (ftp * 1.5)).coerceIn(0.0, 1.0) } ?: 0.0
            Canvas(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(7.dp),
            ) {
                val segs = 16
                val gap = 3f
                val w = (size.width - gap * (segs - 1)) / segs
                val lit = (pFrac * segs).roundToInt()
                for (i in 0 until segs) {
                    val x = i * (w + gap)
                    drawRect(
                        color = if (i < lit) zoneColor else HudCompStyle.track,
                        topLeft = Offset(x, 0f),
                        size = Size(w, size.height),
                    )
                }
            }

            // 4-metric clean single-row bar (HR | CAD | SPD | GRD)
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                CompactMetricCell("心率", hr?.roundToInt()?.toString() ?: "—", "bpm", hrColor, Modifier.weight(1f))
                CompactMetricCell("踏频", cadence?.roundToInt()?.toString() ?: "—", "rpm", HudCompStyle.cyan, Modifier.weight(1f))
                CompactMetricCell("速度", speed?.let { String.format(Locale.US, "%.1f", it) } ?: "—", "km/h", HudCompStyle.ink, Modifier.weight(1f))
                CompactMetricCell("坡度", grade?.let { String.format(Locale.US, "%+.1f%%", it) } ?: "—", "", gradeColor, Modifier.weight(1f))
            }
        }
    } else {
        // `digits-problock`: solid Z-zone header power card + 2x2 crisp tabular metric tiles
        val headerBg = if (power != null) zoneColor.copy(alpha = 0.88f) else Color(0xFF1F2937)
        val headerInk = if (zone?.id == 4) Color(0xFF111827) else Color.White

        Column(
            modifier = modifier
                .clip(RoundedCornerShape(14.dp))
                .background(HudCompStyle.panelBg)
                .border(1.dp, HudCompStyle.border, RoundedCornerShape(14.dp))
                .padding(8.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            // Solid Z-zone Hero Power Block
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(10.dp))
                    .background(headerBg)
                    .padding(horizontal = 12.dp, vertical = 8.dp),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = zone?.let { "${it.code} · ${it.nameZh}" } ?: "POWER",
                        style = HudCompStyle.tnum(10.5f, FontWeight.ExtraBold, headerInk.copy(alpha = 0.90f)),
                    )
                    Text(
                        text = sublabel,
                        style = HudCompStyle.tnum(10.5f, FontWeight.Bold, headerInk.copy(alpha = 0.92f)),
                    )
                }
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.Bottom,
                ) {
                    Row(verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(3.dp)) {
                        Text(
                            text = power?.roundToInt()?.toString() ?: HudV2ColorScales.MISSING_PLACEHOLDER,
                            style = HudCompStyle.tnum(if (compact) 38f else 44f, FontWeight.Black, headerInk, letterSpacingSp = -1f),
                        )
                        Text(
                            text = "W",
                            style = HudCompStyle.tnum(13f, FontWeight.Bold, headerInk.copy(alpha = 0.82f)),
                            modifier = Modifier.padding(bottom = 6.dp),
                        )
                    }
                    Text(
                        text = power?.let { String.format(Locale.US, "%.2f W/kg", it / weight) } ?: "—",
                        style = HudCompStyle.tnum(12f, FontWeight.Bold, headerInk.copy(alpha = 0.90f)),
                        modifier = Modifier.padding(bottom = 6.dp),
                    )
                }
            }

            // 2x2 crisp metric blocks
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                ProBlockTile(
                    label = "心率",
                    value = hr?.roundToInt()?.toString() ?: "—",
                    unit = "bpm",
                    accent = hrColor,
                    modifier = Modifier.weight(1f),
                )
                ProBlockTile(
                    label = "踏频",
                    value = cadence?.roundToInt()?.toString() ?: "—",
                    unit = "rpm",
                    accent = HudCompStyle.cyan,
                    modifier = Modifier.weight(1f),
                )
            }
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                ProBlockTile(
                    label = "速度",
                    value = speed?.let { String.format(Locale.US, "%.1f", it) } ?: "—",
                    unit = "km/h",
                    accent = HudCompStyle.ink,
                    modifier = Modifier.weight(1f),
                )
                ProBlockTile(
                    label = "坡度",
                    value = grade?.let { String.format(Locale.US, "%+.1f%%", it) } ?: "—",
                    unit = "",
                    accent = gradeColor,
                    modifier = Modifier.weight(1f),
                )
            }
        }
    }
}

@Composable
private fun ProBlockTile(
    label: String,
    value: String,
    unit: String,
    accent: Color,
    modifier: Modifier = Modifier,
) {
    Column(
        modifier = modifier
            .clip(RoundedCornerShape(9.dp))
            .background(Color(0xFF141C2B))
            .border(1.dp, Color(0x1EFFFFFF), RoundedCornerShape(9.dp))
            .padding(horizontal = 10.dp, vertical = 6.dp),
    ) {
        Text(
            text = label,
            style = HudCompStyle.tnum(10f, FontWeight.SemiBold, HudCompStyle.muted),
            maxLines = 1,
        )
        Row(
            verticalAlignment = Alignment.Bottom,
            horizontalArrangement = Arrangement.spacedBy(3.dp),
        ) {
            Text(
                text = value,
                style = HudCompStyle.tnum(19f, FontWeight.ExtraBold, accent),
                maxLines = 1,
                softWrap = false,
            )
            if (unit.isNotEmpty()) {
                Text(
                    text = unit,
                    style = HudCompStyle.tnum(10f, FontWeight.Medium, HudCompStyle.muted),
                    modifier = Modifier.padding(bottom = 2.dp),
                    maxLines = 1,
                    softWrap = false,
                )
            }
        }
    }
}

// ============================================================================
// 5. Action-Wing Multi-Corner Frameless HUD (`action-wing`)
// ============================================================================

@Composable
fun ActionWingRightGaugeCompose(
    frame: HudV2TelemetryFrame,
    ctx: HudV2RenderContext,
    compact: Boolean = false,
    modifier: Modifier = Modifier,
) {
    val power = HudCompStyle.liveNumber(frame, "powerW")
    val cadence = HudCompStyle.liveNumber(frame, "cadenceRpm")
    val ftp = max(80.0, ctx.ftpW)
    val weight = max(35.0, ctx.weightKg)
    val zone = power?.let { HudV2ColorScales.powerZone(it, ftp) }
    val zoneColor = zone?.let { Color(it.colorArgb) } ?: HudCompStyle.muted
    val gaugeSize = if (compact) 186.dp else 214.dp

    Box(
        modifier = modifier.size(gaugeSize),
        contentAlignment = Alignment.Center,
    ) {
        Canvas(modifier = Modifier.fillMaxSize()) {
            val cx = size.width * 0.52f
            val cy = size.height * 0.52f
            val r = min(size.width, size.height) * 0.43f
            val startDeg = 148.0
            val sweepDeg = 224.0
            val maxPower = ftp * 1.8

            drawCircle(
                brush = Brush.radialGradient(
                    colors = listOf(Color(0xC2080C12), Color(0x88080C12), Color.Transparent),
                    center = Offset(cx, cy),
                    radius = r * 1.15f,
                ),
                radius = r * 1.15f,
                center = Offset(cx, cy),
            )

            val strokeW = r * 0.11f
            val topLeft = Offset(cx - r, cy - r)
            val arcSize = Size(r * 2f, r * 2f)
            for (i in 0 until HudV2ColorScales.POWER_ZONES.size) {
                val r0 = HudCompStyle.zoneRatios[i] / 1.8
                val r1 = HudCompStyle.zoneRatios[i + 1] / 1.8
                drawArc(
                    color = Color(HudV2ColorScales.POWER_ZONES[i].colorArgb).copy(alpha = 0.28f),
                    startAngle = (startDeg + r0 * sweepDeg).toFloat(),
                    sweepAngle = ((r1 - r0) * sweepDeg - 1.5).toFloat().coerceAtLeast(2f),
                    useCenter = false,
                    topLeft = topLeft,
                    size = arcSize,
                    style = Stroke(width = strokeW, cap = StrokeCap.Butt),
                )
            }

            if (power != null && power > 0.0) {
                val pFrac = (power / maxPower).coerceIn(0.0, 1.0)
                drawArc(
                    color = zoneColor,
                    startAngle = startDeg.toFloat(),
                    sweepAngle = (pFrac * sweepDeg).toFloat(),
                    useCenter = false,
                    topLeft = topLeft,
                    size = arcSize,
                    style = Stroke(width = strokeW * 1.15f, cap = StrokeCap.Round),
                )
                val deg = startDeg + pFrac * sweepDeg
                val tip = HudCompStyle.polar(cx, cy, r + strokeW * 0.55f, deg)
                val tail = HudCompStyle.polar(cx, cy, r - strokeW * 1.6f, deg)
                drawLine(HudCompStyle.warmGold, tail, tip, strokeWidth = 4.2f, cap = StrokeCap.Round)
            }

            // Inner cadence arc
            val rIn = r * 0.72f
            val inTL = Offset(cx - rIn, cy - rIn)
            val inSz = Size(rIn * 2f, rIn * 2f)
            drawArc(
                color = HudCompStyle.track,
                startAngle = startDeg.toFloat(),
                sweepAngle = sweepDeg.toFloat(),
                useCenter = false,
                topLeft = inTL,
                size = inSz,
                style = Stroke(width = strokeW * 0.55f, cap = StrokeCap.Round),
            )
            if (cadence != null && cadence > 0.0) {
                val cFrac = (cadence / 120.0).coerceIn(0.0, 1.0)
                drawArc(
                    color = HudCompStyle.cyan,
                    startAngle = startDeg.toFloat(),
                    sweepAngle = (cFrac * sweepDeg).toFloat(),
                    useCenter = false,
                    topLeft = inTL,
                    size = inSz,
                    style = Stroke(width = strokeW * 0.55f, cap = StrokeCap.Round),
                )
            }
        }

        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(1.dp),
        ) {
            Text(
                text = zone?.let { "${it.code} · ${it.nameZh}" } ?: HudCompStyle.powerModeSublabel(ctx),
                style = HudCompStyle.tnum(10f, FontWeight.ExtraBold, zoneColor),
            )
            Row(verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    text = power?.roundToInt()?.toString() ?: HudV2ColorScales.MISSING_PLACEHOLDER,
                    style = HudCompStyle.tnum(if (compact) 34f else 40f, FontWeight.Black, HudCompStyle.ink, italic = true),
                )
                Text(
                    text = "W",
                    style = HudCompStyle.tnum(12f, FontWeight.Bold, HudCompStyle.muted),
                    modifier = Modifier.padding(bottom = 5.dp),
                )
            }
            Text(
                text = power?.let { String.format(Locale.US, "%.2f W/kg", it / weight) } ?: "—",
                style = HudCompStyle.tnum(10.5f, FontWeight.SemiBold, HudCompStyle.muted),
            )
            Text(
                text = cadence?.let { "${it.roundToInt()} rpm" } ?: "— rpm",
                style = HudCompStyle.tnum(11.5f, FontWeight.ExtraBold, HudCompStyle.cyan),
            )
        }
    }
}

@Composable
fun ActionWingLeftStackCompose(
    frame: HudV2TelemetryFrame,
    ctx: HudV2RenderContext,
    widthDp: Dp = 236.dp,
    modifier: Modifier = Modifier,
) {
    val grade = HudCompStyle.liveNumber(frame, "gradePct")
    val hr = HudCompStyle.liveNumber(frame, "heartRateBpm")
    val hrReading = frame.metric("heartRateBpm")
    val gradeColor = grade?.let { Color(HudV2ColorScales.climbProColorArgb(it)) } ?: HudCompStyle.muted
    val hrZone = hr?.let { HudV2ColorScales.hrZone(it, ctx.maxHrBpm) }
    val hrColor = hrZone?.let { Color(it.colorArgb) } ?: HudCompStyle.muted
    val sparkPts = HudV2ColorScales.normalizedSparklinePoints(
        reading = hrReading,
        history = ctx.historyByField["heartRateBpm"].orEmpty(),
        maxSamples = 24,
    )

    Column(
        modifier = modifier.width(widthDp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        // ClimbPro-6 Inclinometer with >= 6dp clearance between grade value and tilted ramp
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(10.dp))
                .background(HudCompStyle.panelBgSoft)
                .border(1.dp, HudCompStyle.border, RoundedCornerShape(10.dp))
                .padding(horizontal = 10.dp, vertical = 7.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text("坡度", style = HudCompStyle.tnum(9.5f, FontWeight.SemiBold, HudCompStyle.muted))
                Text(
                    text = grade?.let { String.format(Locale.US, "%+.1f%%", it) } ?: HudV2ColorScales.MISSING_PLACEHOLDER,
                    style = HudCompStyle.tnum(18f, FontWeight.Black, gradeColor),
                    maxLines = 1,
                    softWrap = false,
                )
            }
            Canvas(modifier = Modifier.size(width = 76.dp, height = 34.dp)) {
                val tiltDeg = -HudV2ColorScales.inclinometerAngleDeg(grade ?: 0.0).toFloat()
                // Baseline horizon
                drawLine(
                    color = HudCompStyle.track,
                    start = Offset(4f, size.height * 0.78f),
                    end = Offset(size.width - 4f, size.height * 0.78f),
                    strokeWidth = 1.5f,
                )
                rotate(degrees = tiltDeg, pivot = Offset(size.width * 0.5f, size.height * 0.65f)) {
                    drawLine(
                        color = gradeColor,
                        start = Offset(6f, size.height * 0.65f),
                        end = Offset(size.width - 6f, size.height * 0.65f),
                        strokeWidth = 3.5f,
                        cap = StrokeCap.Round,
                    )
                    // Minimal bike wheels on ramp
                    val wy = size.height * 0.65f - 6f
                    drawCircle(HudCompStyle.ink, radius = 4.5f, center = Offset(size.width * 0.36f, wy), style = Stroke(1.8f))
                    drawCircle(HudCompStyle.ink, radius = 4.5f, center = Offset(size.width * 0.64f, wy), style = Stroke(1.8f))
                    drawLine(HudCompStyle.ink, Offset(size.width * 0.36f, wy), Offset(size.width * 0.50f, wy - 7f), strokeWidth = 1.8f)
                    drawLine(HudCompStyle.ink, Offset(size.width * 0.64f, wy), Offset(size.width * 0.50f, wy - 7f), strokeWidth = 1.8f)
                }
            }
        }

        // Live HR Sparkline (extinguishes cleanly when stale/disconnected)
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(10.dp))
                .background(HudCompStyle.panelBgSoft)
                .border(1.dp, HudCompStyle.border, RoundedCornerShape(10.dp))
                .padding(horizontal = 10.dp, vertical = 7.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = hrZone?.let { "心率 · ${it.code} ${it.nameZh}" } ?: "心率",
                    style = HudCompStyle.tnum(9.5f, FontWeight.SemiBold, HudCompStyle.muted),
                )
                Row(verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(
                        text = hr?.roundToInt()?.toString() ?: HudV2ColorScales.MISSING_PLACEHOLDER,
                        style = HudCompStyle.tnum(16f, FontWeight.ExtraBold, hrColor),
                    )
                    Text("bpm", style = HudCompStyle.tnum(9.5f, FontWeight.Medium, HudCompStyle.muted), modifier = Modifier.padding(bottom = 1.dp))
                }
            }
            Canvas(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(26.dp),
            ) {
                if (sparkPts.size >= 2) {
                    val linePath = Path()
                    val fillPath = Path()
                    sparkPts.forEachIndexed { idx, (nx, ny) ->
                        val px = nx * size.width
                        val py = size.height - (0.12f + ny * 0.76f) * size.height
                        if (idx == 0) {
                            linePath.moveTo(px, py)
                            fillPath.moveTo(px, size.height)
                            fillPath.lineTo(px, py)
                        } else {
                            linePath.lineTo(px, py)
                            fillPath.lineTo(px, py)
                        }
                    }
                    fillPath.lineTo(size.width, size.height)
                    fillPath.close()
                    drawPath(fillPath, color = hrColor.copy(alpha = 0.22f))
                    drawPath(linePath, color = hrColor, style = Stroke(width = 2.4f, cap = StrokeCap.Round))
                } else {
                    drawLine(
                        color = HudCompStyle.track,
                        start = Offset(0f, size.height * 0.65f),
                        end = Offset(size.width, size.height * 0.65f),
                        strokeWidth = 1.5f,
                    )
                }
            }
        }
    }
}

@Composable
fun ActionWingVelocityBarCompose(
    frame: HudV2TelemetryFrame,
    widthDp: Dp = 286.dp,
    modifier: Modifier = Modifier,
) {
    val speedReading = frame.metric("speedKmh")
    val speed = HudCompStyle.liveNumber(frame, "speedKmh")
    val lit = HudV2ColorScales.litDiagonalSegments(speedReading, scaleMax = 55.0, segments = 16)

    // Diana P2-2: generous horizontal clearance between `55` scale cap and speed numeric readout
    Row(
        modifier = modifier
            .width(widthDp)
            .clip(RoundedCornerShape(10.dp))
            .background(HudCompStyle.panelBgSoft)
            .border(1.dp, HudCompStyle.border, RoundedCornerShape(10.dp))
            .padding(horizontal = 10.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Canvas(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(14.dp),
            ) {
                val segs = 16
                val skewPx = (size.height * tan(18.0 * PI / 180.0)).toFloat()
                val usableW = (size.width - skewPx).coerceAtLeast(32f)
                val gap = 3f
                val segW = (usableW - gap * (segs - 1)) / segs
                for (i in 0 until segs) {
                    val x0 = skewPx + i * (segW + gap)
                    val p = Path().apply {
                        moveTo(x0, 0f)
                        lineTo(x0 + segW, 0f)
                        lineTo(x0 + segW - skewPx, size.height)
                        lineTo(x0 - skewPx, size.height)
                        close()
                    }
                    val activeCol = when {
                        i >= 12 -> Color(0xFFF06D2F)
                        i >= 8 -> Color(0xFFE5B217)
                        else -> HudCompStyle.cyan
                    }
                    drawPath(p, color = if (i < lit) activeCol else HudCompStyle.track)
                }
            }
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text("0", style = HudCompStyle.tnum(8.5f, FontWeight.SemiBold, HudCompStyle.muted))
                Text("28", style = HudCompStyle.tnum(8.5f, FontWeight.SemiBold, HudCompStyle.muted))
                Text("55", style = HudCompStyle.tnum(8.5f, FontWeight.SemiBold, HudCompStyle.muted))
            }
        }

        // Separated right speed readout (zero overlap with `55` tick)
        Row(
            verticalAlignment = Alignment.Bottom,
            horizontalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Text(
                text = speed?.let { String.format(Locale.US, "%.1f", it) } ?: HudV2ColorScales.MISSING_PLACEHOLDER,
                style = HudCompStyle.tnum(18f, FontWeight.Black, HudCompStyle.ink, italic = true),
                maxLines = 1,
                softWrap = false,
            )
            Text(
                text = "km/h",
                style = HudCompStyle.tnum(9.5f, FontWeight.SemiBold, HudCompStyle.muted),
                modifier = Modifier.padding(bottom = 2.dp),
                maxLines = 1,
                softWrap = false,
            )
        }
    }
}

// ============================================================================
// 6. Action-Aero Multi-Corner Frameless HUD (`action-aero`)
// ============================================================================

@Composable
fun ActionAeroRightGaugeCompose(
    frame: HudV2TelemetryFrame,
    ctx: HudV2RenderContext,
    compact: Boolean = false,
    modifier: Modifier = Modifier,
) {
    val power = HudCompStyle.liveNumber(frame, "powerW")
    val cadence = HudCompStyle.liveNumber(frame, "cadenceRpm")
    val ftp = max(80.0, ctx.ftpW)
    val weight = max(35.0, ctx.weightKg)
    val zone = power?.let { HudV2ColorScales.powerZone(it, ftp) }
    val zoneColor = zone?.let { Color(it.colorArgb) } ?: HudCompStyle.muted
    val gaugeSize = if (compact) 178.dp else 204.dp

    Column(
        modifier = modifier
            .clip(RoundedCornerShape(14.dp))
            .background(HudCompStyle.panelBgSoft)
            .border(1.dp, HudCompStyle.border, RoundedCornerShape(14.dp))
            .padding(horizontal = 8.dp, vertical = 6.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Box(modifier = Modifier.size(gaugeSize), contentAlignment = Alignment.Center) {
            Canvas(modifier = Modifier.fillMaxSize()) {
                val cx = size.width * 0.5f
                val cy = size.height * 0.5f
                val r = min(size.width, size.height) * 0.43f
                val startDeg = 138.0
                val sweepDeg = 244.0
                val maxPower = ftp * 1.8
                val strokeW = r * 0.105f
                val tl = Offset(cx - r, cy - r)
                val sz = Size(r * 2f, r * 2f)

                drawArc(
                    color = HudCompStyle.track,
                    startAngle = startDeg.toFloat(),
                    sweepAngle = sweepDeg.toFloat(),
                    useCenter = false,
                    topLeft = tl,
                    size = sz,
                    style = Stroke(width = strokeW, cap = StrokeCap.Round),
                )
                if (power != null && power > 0.0) {
                    val pFrac = (power / maxPower).coerceIn(0.0, 1.0)
                    drawArc(
                        color = zoneColor,
                        startAngle = startDeg.toFloat(),
                        sweepAngle = (pFrac * sweepDeg).toFloat(),
                        useCenter = false,
                        topLeft = tl,
                        size = sz,
                        style = Stroke(width = strokeW, cap = StrokeCap.Round),
                    )
                    val deg = startDeg + pFrac * sweepDeg
                    val p0 = HudCompStyle.polar(cx, cy, r - strokeW * 1.3f, deg)
                    val p1 = HudCompStyle.polar(cx, cy, r + strokeW * 0.45f, deg)
                    drawLine(HudCompStyle.warmGold, p0, p1, strokeWidth = 3.5f, cap = StrokeCap.Round)
                }
            }
            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                Text(
                    text = zone?.let { "${it.code} · ${it.nameZh}" } ?: HudCompStyle.powerModeSublabel(ctx),
                    style = HudCompStyle.tnum(10f, FontWeight.ExtraBold, zoneColor),
                )
                Row(verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(
                        text = power?.roundToInt()?.toString() ?: HudV2ColorScales.MISSING_PLACEHOLDER,
                        style = HudCompStyle.tnum(if (compact) 34f else 38f, FontWeight.Black, HudCompStyle.ink),
                    )
                    Text("W", style = HudCompStyle.tnum(11.5f, FontWeight.Bold, HudCompStyle.muted), modifier = Modifier.padding(bottom = 5.dp))
                }
                Text(
                    text = power?.let { String.format(Locale.US, "%.2f W/kg", it / weight) } ?: "—",
                    style = HudCompStyle.tnum(10f, FontWeight.SemiBold, HudCompStyle.muted),
                )
            }
        }

        // Single deduplicated Cadence diagonal strip
        val cadReading = frame.metric("cadenceRpm")
        val cadLit = HudV2ColorScales.litDiagonalSegments(cadReading, scaleMax = 120.0, segments = 12)
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text("踏频", style = HudCompStyle.tnum(10f, FontWeight.SemiBold, HudCompStyle.muted), maxLines = 1, softWrap = false)
            Canvas(modifier = Modifier.weight(1f).height(8.dp)) {
                val segs = 12
                val gap = 2.5f
                val w = (size.width - gap * (segs - 1)) / segs
                for (i in 0 until segs) {
                    drawRect(
                        color = if (i < cadLit) HudCompStyle.cyan else HudCompStyle.track,
                        topLeft = Offset(i * (w + gap), 0f),
                        size = Size(w, size.height),
                    )
                }
            }
            Text(
                text = cadence?.let { "${it.roundToInt()} rpm" } ?: "— rpm",
                style = HudCompStyle.tnum(11.5f, FontWeight.ExtraBold, HudCompStyle.cyan),
                maxLines = 1,
                softWrap = false,
            )
        }
    }
}

@Composable
fun ActionAeroLeftWingCompose(
    frame: HudV2TelemetryFrame,
    ctx: HudV2RenderContext,
    widthDp: Dp = 228.dp,
    modifier: Modifier = Modifier,
) {
    val speed = HudCompStyle.liveNumber(frame, "speedKmh")
    val speedReading = frame.metric("speedKmh")
    val hr = HudCompStyle.liveNumber(frame, "heartRateBpm")
    val hrReading = frame.metric("heartRateBpm")
    val grade = HudCompStyle.liveNumber(frame, "gradePct")

    val hrZone = hr?.let { HudV2ColorScales.hrZone(it, ctx.maxHrBpm) }
    val hrColor = hrZone?.let { Color(it.colorArgb) } ?: HudCompStyle.muted
    val gradeColor = grade?.let { Color(HudV2ColorScales.climbProColorArgb(it)) } ?: HudCompStyle.muted
    val spdLit = HudV2ColorScales.litDiagonalSegments(speedReading, scaleMax = 55.0, segments = 12)
    val sparkPts = HudV2ColorScales.normalizedSparklinePoints(
        reading = hrReading,
        history = ctx.historyByField["heartRateBpm"].orEmpty(),
        maxSamples = 24,
    )

    Column(
        modifier = modifier
            .width(widthDp)
            // P2-1: Soft feathered frameless scrim (zero rectangular card border) matching Desktop/iPadOS
            .background(
                brush = Brush.radialGradient(
                    colorStops = arrayOf(
                        0.0f to Color(0xAD07101B),
                        0.48f to Color(0x6E07101B),
                        0.76f to Color(0x2407101B),
                        0.98f to Color(0x0007101B),
                    ),
                ),
            )
            .padding(horizontal = 14.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(7.dp),
    ) {
        // Speed row + compact bar (zero duplicate)
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text("速度", style = HudCompStyle.tnum(10f, FontWeight.SemiBold, HudCompStyle.muted))
            Row(verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    text = speed?.let { String.format(Locale.US, "%.1f", it) } ?: HudV2ColorScales.MISSING_PLACEHOLDER,
                    style = HudCompStyle.tnum(16f, FontWeight.Black, HudCompStyle.ink),
                    maxLines = 1,
                    softWrap = false,
                )
                Text("km/h", style = HudCompStyle.tnum(9.5f, FontWeight.Medium, HudCompStyle.muted), modifier = Modifier.padding(bottom = 1.dp))
            }
        }
        Canvas(modifier = Modifier.fillMaxWidth().height(7.dp)) {
            val segs = 12
            val gap = 2.5f
            val w = (size.width - gap * (segs - 1)) / segs
            for (i in 0 until segs) {
                drawRect(
                    color = if (i < spdLit) HudCompStyle.cyan else HudCompStyle.track,
                    topLeft = Offset(i * (w + gap), 0f),
                    size = Size(w, size.height),
                )
            }
        }

        // HR + Sparkline
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text("心率", style = HudCompStyle.tnum(10f, FontWeight.SemiBold, HudCompStyle.muted))
            Row(verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    text = hr?.roundToInt()?.toString() ?: HudV2ColorScales.MISSING_PLACEHOLDER,
                    style = HudCompStyle.tnum(15.5f, FontWeight.ExtraBold, hrColor),
                )
                Text("bpm", style = HudCompStyle.tnum(9.5f, FontWeight.Medium, HudCompStyle.muted), modifier = Modifier.padding(bottom = 1.dp))
            }
        }
        Canvas(modifier = Modifier.fillMaxWidth().height(20.dp)) {
            if (sparkPts.size >= 2) {
                val p = Path()
                sparkPts.forEachIndexed { idx, (nx, ny) ->
                    val px = nx * size.width
                    val py = size.height - (0.14f + ny * 0.72f) * size.height
                    if (idx == 0) p.moveTo(px, py) else p.lineTo(px, py)
                }
                drawPath(p, color = hrColor, style = Stroke(width = 2.2f, cap = StrokeCap.Round))
            } else {
                drawLine(HudCompStyle.track, Offset(0f, size.height * 0.6f), Offset(size.width, size.height * 0.6f), strokeWidth = 1.5f)
            }
        }

        // Aero Horizon Grade with >= 6dp clearance
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column {
                Text("坡度", style = HudCompStyle.tnum(9.5f, FontWeight.SemiBold, HudCompStyle.muted))
                Text(
                    text = grade?.let { String.format(Locale.US, "%+.1f%%", it) } ?: HudV2ColorScales.MISSING_PLACEHOLDER,
                    style = HudCompStyle.tnum(15.5f, FontWeight.Black, gradeColor),
                    maxLines = 1,
                    softWrap = false,
                )
            }
            Spacer(Modifier.width(8.dp))
            Canvas(modifier = Modifier.size(width = 64.dp, height = 24.dp)) {
                val tiltDeg = -HudV2ColorScales.inclinometerAngleDeg(grade ?: 0.0).toFloat()
                drawLine(HudCompStyle.track, Offset(2f, size.height * 0.72f), Offset(size.width - 2f, size.height * 0.72f), 1.4f)
                rotate(degrees = tiltDeg, pivot = Offset(size.width * 0.5f, size.height * 0.58f)) {
                    drawLine(gradeColor, Offset(4f, size.height * 0.58f), Offset(size.width - 4f, size.height * 0.58f), 3.0f, StrokeCap.Round)
                }
            }
        }
    }
}
