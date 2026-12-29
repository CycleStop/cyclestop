package cn.cyclestop.cyclekit.ui.components

import android.graphics.Paint
import android.graphics.Typeface
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.Shadow
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import cn.cyclestop.cyclekit.catalog.CatalogRoute
import cn.cyclestop.cyclekit.ride.RideUiSnapshot
import cn.cyclestop.cyclekit.squad.SquadPeer3d
import cn.cyclestop.cyclekit.ui.theme.CycleStopCockpitColors
import cn.cyclestop.cyclekit.ui.theme.CycleStopRadii
import cn.cyclestop.cyclekit.ui.theme.CycleStopZones
import cn.cyclestop.cyclekit.ui.theme.tabularStyle
import java.util.Locale
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin

private const val ARC_START_DEG = 135f
private const val ARC_SPAN_DEG = 270f

private val GOLD_ACTIVE_BG = Color(0x24FFE39A)
private val GOLD_ACTIVE_BORDER = Color(0x8CFFE39A)
private val CADENCE_OUT_OF_ZONE = Color(0xFFF06D2F)
private val CADENCE_IN_ZONE_DOT = Color(0xFF91FFF5)
private val HR_HEART_TINT = Color(0xFFFF807C)
private val TARGET_PILL_BG = Color(0xE00D121A)
private val TICK_LABEL_ARGB = android.graphics.Color.WHITE
private val TICK_SHADOW_ARGB = android.graphics.Color.argb(215, 0, 0, 0)

@Immutable
data class LiveTelemetrySample(
    val elapsedS: Double,
    val powerW: Int?,
    val targetWatts: Int?,
    val cadenceRpm: Int?,
    val heartRateBpm: Int?
)

/**
 * Helper determining honest sensor freshness per Diana D2:
 * power/cadence stale > 2.5s or disconnected; HR stale > 5.0s or disconnected.
 */
fun isPowerFresh(rideState: RideUiSnapshot): Boolean {
    if (rideState.trainerAddress.isNullOrBlank() && rideState.cpsAddress.isNullOrBlank()) {
        // Allow fake/demo stream when seq > 0 & powerCurrent is explicitly true
        return rideState.seq > 0L && rideState.powerCurrent && (rideState.powerAgeSec ?: 0.0) <= 2.5
    }
    if (rideState.seq == 0L) return false
    if (rideState.powerAgeSec != null && rideState.powerAgeSec > 2.5) return false
    return rideState.powerCurrent
}

fun isCadenceFresh(rideState: RideUiSnapshot): Boolean {
    if (rideState.trainerAddress.isNullOrBlank() && rideState.cpsAddress.isNullOrBlank() && rideState.cscAddress.isNullOrBlank()) {
        return rideState.seq > 0L && rideState.cadenceCurrent && (rideState.cadenceAgeSec ?: 0.0) <= 2.5
    }
    if (rideState.seq == 0L) return false
    if (rideState.cadenceAgeSec != null && rideState.cadenceAgeSec > 2.5) return false
    return rideState.cadenceCurrent
}

fun isHrFresh(rideState: RideUiSnapshot): Boolean {
    if (rideState.heartRateBpm <= 0) return false
    if (rideState.hrAgeSec != null && rideState.hrAgeSec > 5.0) return false
    return rideState.hrCurrent
}

fun isSpeedFresh(rideState: RideUiSnapshot): Boolean {
    if (rideState.seq == 0L) return false
    if (rideState.activityState.equals("created", ignoreCase = true) ||
        rideState.activityState.equals("waiting_for_motion", ignoreCase = true)
    ) {
        return false
    }
    return rideState.speedCurrent || isPowerFresh(rideState)
}

/**
 * 1:1 Native Compose Always-Dark 2D Pro Bike Computer HUD (Diana D3).
 *
 * Landscape layout: left large DualRingPowerCadenceGauge + right 2×3 telemetry metric tiles
 * + bottom full-width module with two lightweight switcher chips:
 * - Course mode: `[全程轮廓 | 实时曲线]`
 * - Segment mode: `[800m 坡度 | 全路线高程]`
 */
@Composable
fun MinimalBikeComputerHud(
    rideState: RideUiSnapshot,
    sessionTitle: String,
    modeLabel: String,
    ftpWatts: Int = 250,
    maxHrBpm: Int = 190,
    isSimMode: Boolean = false,
    isFreeRide: Boolean = false,
    isRamp: Boolean = false,
    trainerDifficultyPct: Int = 100,
    intensityPercent: Int = 100,
    activeStepIndex: Int? = null,
    cadenceTargetRange: Pair<Int, Int>? = null,
    route: CatalogRoute? = null,
    workoutSteps: List<WorkoutProfileStep> = emptyList(),
    workoutTotalSeconds: Int = 0,
    telemetryHistory: List<LiveTelemetrySample> = emptyList(),
    peerMarkers: List<SquadPeer3d> = emptyList(),
    compactMode: Boolean = false,
    modifier: Modifier = Modifier
) {
    val safeFtp = ftpWatts.coerceAtLeast(80)
    val powerFresh = isPowerFresh(rideState)
    val cadenceFresh = isCadenceFresh(rideState)
    val hrFresh = isHrFresh(rideState)
    val speedFresh = isSpeedFresh(rideState)

    val watts = if (powerFresh) rideState.powerW else null
    val targetWatts = rideState.targetWatts.takeIf { !isSimMode && !isFreeRide && it > 0 }
    val cadence = if (cadenceFresh) rideState.cadenceRpm else null
    val hr = if (hrFresh) rideState.heartRateBpm else null
    val speedKmh = if (speedFresh) (rideState.speedMps * 3.6).coerceAtLeast(0.0) else null
    val distanceKm = rideState.distanceM / 1000.0
    val elapsedS = max(rideState.elapsedSeconds, rideState.elapsedS)
    val workoutTimelineS = max(rideState.timelineS, elapsedS)
    val effectiveGradePct = rideState.manualSimGradePct ?: rideState.gradePct

    val zoneRatio = when {
        watts != null -> watts.toDouble() / safeFtp.toDouble()
        targetWatts != null -> targetWatts.toDouble() / safeFtp.toDouble()
        else -> 0.50
    }
    val activeZone = CycleStopZones.zoneForFtpRatio(zoneRatio)
    val hrZone = hr?.let { CycleStopZones.hrZoneForBpm(it, maxHrBpm) }

    val lapAvgPowerW = (if (isSimMode && rideState.lapPhase == "in_segment") rideState.segmentAvgPowerW else null)
        ?: rideState.lapAvgPowerW
    val lapAvgHrBpm = (if (isSimMode && rideState.lapPhase == "in_segment") rideState.segmentAvgHrBpm else null)
        ?: rideState.lapAvgHrBpm
    val remainingDurationS: Double? = when {
        isSimMode -> null
        rideState.remainingS != null -> rideState.remainingS
        workoutTotalSeconds > 0 -> (workoutTotalSeconds.toDouble() - workoutTimelineS).coerceAtLeast(0.0)
        else -> null
    }
    val targetZoneSummary = when {
        isSimMode -> String.format(Locale.US, "%+.1f%%", effectiveGradePct)
        isFreeRide -> "自由骑"
        targetWatts != null -> "${CycleStopZones.zoneForFtpRatio(targetWatts.toDouble() / safeFtp.toDouble()).code} · ${targetWatts}W"
        else -> activeZone.code
    }
    val targetZoneColor = when {
        isSimMode -> climbProGradeColor(effectiveGradePct)
        isFreeRide -> CycleStopCockpitColors.cyan
        targetWatts != null -> CycleStopZones.zoneColorForFtpRatio(targetWatts.toDouble() / safeFtp.toDouble())
        else -> CycleStopCockpitColors.muted
    }

    // 0 = 全程轮廓 / 800m 坡度; 1 = 实时曲线 / 全路线高程
    var bottomTabIndex by rememberSaveable(sessionTitle, isSimMode) { mutableIntStateOf(0) }

    Box(
        modifier = modifier
            .fillMaxSize()
            .background(
                Brush.verticalGradient(
                    listOf(
                        CycleStopCockpitColors.oledTop,
                        CycleStopCockpitColors.oledMid,
                        CycleStopCockpitColors.oledBottom
                    )
                )
            )
            .padding(horizontal = if (compactMode) 12.dp else 20.dp, vertical = 10.dp)
    ) {
        Column(
            modifier = Modifier.fillMaxSize(),
            verticalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            // Identity header
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    modifier = Modifier.weight(1f)
                ) {
                    Box(
                        modifier = Modifier
                            .size(9.dp)
                            .background(
                                if (watts != null) activeZone.color else CycleStopCockpitColors.muted,
                                CircleShape
                            )
                    )
                    Text(
                        text = sessionTitle.ifBlank { "CycleStop 2D 专业码表" },
                        color = CycleStopCockpitColors.ink,
                        fontSize = if (compactMode) 14.sp else 16.sp,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Surface(
                        color = (if (watts != null) activeZone.color else CycleStopCockpitColors.muted).copy(alpha = 0.20f),
                        shape = RoundedCornerShape(CycleStopRadii.pill),
                        border = BorderStroke(
                            1.dp,
                            (if (watts != null) activeZone.color else CycleStopCockpitColors.muted).copy(alpha = 0.55f)
                        )
                    ) {
                        Text(
                            text = if (watts != null) activeZone.label else "信号等待",
                            color = if (watts != null) activeZone.color else CycleStopCockpitColors.muted,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.Bold,
                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp)
                        )
                    }
                    Surface(
                        color = GOLD_ACTIVE_BG,
                        shape = RoundedCornerShape(CycleStopRadii.pill),
                        border = BorderStroke(1.dp, GOLD_ACTIVE_BORDER)
                    ) {
                        Text(
                            text = modeLabel,
                            color = CycleStopCockpitColors.gold,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp)
                        )
                    }
                }
            }

            // Main telemetry body: landscape dual-column or compact stacked
            if (compactMode) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .weight(1f),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                    horizontalAlignment = Alignment.CenterHorizontally
                ) {
                    DualRingPowerCadenceGauge(
                        ftpWatts = safeFtp,
                        watts = watts,
                        targetWatts = targetWatts,
                        cadenceRpm = cadence,
                        cadenceTargetRange = cadenceTargetRange,
                        hrBpm = hr,
                        maxHrBpm = maxHrBpm,
                        speedKmh = speedKmh,
                        gradePct = if (isSimMode) effectiveGradePct else null,
                        altitudeM = if (isSimMode) rideState.altitudeM else null,
                        trainerDifficultyPct = trainerDifficultyPct,
                        isSimMode = isSimMode,
                        isFreeRide = isFreeRide,
                        isRamp = isRamp,
                        activeZoneLabel = activeZone.code,
                        activeZoneColor = activeZone.color,
                        desktopHudStyle = true,
                        modifier = Modifier
                            .weight(1f)
                            .widthIn(max = 260.dp)
                            .aspectRatio(1.06f)
                    )
                    TelemetryMetricsGrid(
                        isSimMode = isSimMode,
                        elapsedS = elapsedS,
                        remainingS = remainingDurationS,
                        segmentRemainingM = rideState.segmentRemainingM,
                        lapIndex = rideState.lapIndex.coerceAtLeast(1),
                        lapAvgPowerW = lapAvgPowerW,
                        lapAvgHrBpm = lapAvgHrBpm,
                        targetOrGradeLabel = if (isSimMode) "当前坡度" else "目标区间",
                        targetOrGradeValue = targetZoneSummary,
                        targetOrGradeColor = targetZoneColor,
                        distanceKm = distanceKm,
                        totalAscentM = rideState.totalAscentM,
                        loadPoints = rideState.loadPoints,
                        compact = true
                    )
                }
            } else {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .weight(1f)
                        .padding(vertical = 2.dp),
                    horizontalArrangement = Arrangement.spacedBy(18.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Box(
                        modifier = Modifier
                            .weight(1.05f)
                            .fillMaxHeight(),
                        contentAlignment = Alignment.Center
                    ) {
                        DualRingPowerCadenceGauge(
                            ftpWatts = safeFtp,
                            watts = watts,
                            targetWatts = targetWatts,
                            cadenceRpm = cadence,
                            cadenceTargetRange = cadenceTargetRange,
                            hrBpm = hr,
                            maxHrBpm = maxHrBpm,
                            speedKmh = speedKmh,
                            gradePct = if (isSimMode) effectiveGradePct else null,
                            altitudeM = if (isSimMode) rideState.altitudeM else null,
                            trainerDifficultyPct = trainerDifficultyPct,
                            isSimMode = isSimMode,
                            isFreeRide = isFreeRide,
                            isRamp = isRamp,
                            activeZoneLabel = activeZone.label,
                            activeZoneColor = activeZone.color,
                            desktopHudStyle = true,
                            modifier = Modifier
                                .fillMaxHeight(0.95f)
                                .aspectRatio(1.04f)
                        )
                    }
                    Column(
                        modifier = Modifier
                            .weight(1f)
                            .fillMaxHeight(),
                        verticalArrangement = Arrangement.Center
                    ) {
                        TelemetryMetricsGrid(
                            isSimMode = isSimMode,
                            elapsedS = elapsedS,
                            remainingS = remainingDurationS,
                            segmentRemainingM = rideState.segmentRemainingM,
                            lapIndex = rideState.lapIndex.coerceAtLeast(1),
                            lapAvgPowerW = lapAvgPowerW,
                            lapAvgHrBpm = lapAvgHrBpm,
                            targetOrGradeLabel = if (isSimMode) "当前坡度" else "目标区间",
                            targetOrGradeValue = targetZoneSummary,
                            targetOrGradeColor = targetZoneColor,
                            distanceKm = distanceKm,
                            totalAscentM = rideState.totalAscentM,
                            loadPoints = rideState.loadPoints,
                            compact = false
                        )
                    }
                }
            }

            // Bottom full-width module with D3 two-option switcher chips
            Column(
                modifier = Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(6.dp)
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = if (isSimMode) "路线与坡度" else "课程与曲线",
                        color = CycleStopCockpitColors.muted,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Bold
                    )
                    Row(
                        modifier = Modifier
                            .clip(RoundedCornerShape(CycleStopRadii.pill))
                            .background(Color.White.copy(alpha = 0.06f))
                            .border(1.dp, CycleStopCockpitColors.border, RoundedCornerShape(CycleStopRadii.pill))
                            .padding(2.dp),
                        horizontalArrangement = Arrangement.spacedBy(4.dp)
                    ) {
                        val chip0 = if (isSimMode) "800m 坡度" else "全程轮廓"
                        val chip1 = if (isSimMode) "全路线高程" else "实时曲线"
                        BottomModeChip(
                            label = chip0,
                            selected = bottomTabIndex == 0,
                            onClick = { bottomTabIndex = 0 }
                        )
                        BottomModeChip(
                            label = chip1,
                            selected = bottomTabIndex == 1,
                            onClick = { bottomTabIndex = 1 }
                        )
                    }
                }

                if (isSimMode) {
                    if (bottomTabIndex == 0 && route != null && route.profileY.size >= 2) {
                        SegmentElevationDockCanvas(
                            route = route,
                            riderMeters = rideState.routeSMeters,
                            currentGradePct = effectiveGradePct,
                            totalAscentM = rideState.totalAscentM,
                            peerMarkers = peerMarkers,
                            fullWidthMode = true,
                            modifier = Modifier.fillMaxWidth()
                        )
                    } else if (route != null && route.profileY.size >= 2) {
                        MinimalSegmentStrip(
                            route = route,
                            riderMeters = rideState.routeSMeters,
                            gradePct = effectiveGradePct,
                            totalAscentM = rideState.totalAscentM,
                            turnaroundState = rideState.turnaroundState,
                            modifier = Modifier.fillMaxWidth()
                        )
                    } else {
                        SimRouteElevationFooter(
                            gradePct = effectiveGradePct,
                            ascentM = rideState.totalAscentM,
                            routeSMeters = rideState.routeSMeters,
                            turnaroundState = rideState.turnaroundState
                        )
                    }
                } else {
                    if (bottomTabIndex == 0 && workoutSteps.isNotEmpty()) {
                        FullWorkoutOverviewBar(
                            steps = workoutSteps,
                            elapsedSeconds = workoutTimelineS,
                            totalSeconds = workoutTotalSeconds,
                            activeStepIndex = activeStepIndex,
                            ftpWatts = safeFtp,
                            intensityPercent = intensityPercent,
                            barHeightDp = if (compactMode) 42 else 52
                        )
                    } else {
                        RealtimeTelemetryCurvePanel(
                            history = telemetryHistory,
                            currentPowerW = watts,
                            currentHrBpm = hr,
                            currentCadenceRpm = cadence,
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(if (compactMode) 76.dp else 92.dp)
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun BottomModeChip(
    label: String,
    selected: Boolean,
    onClick: () -> Unit
) {
    Box(
        modifier = Modifier
            .heightIn(min = 48.dp)
            .clip(RoundedCornerShape(CycleStopRadii.pill))
            .background(if (selected) GOLD_ACTIVE_BG else Color.Transparent)
            .border(
                width = 1.dp,
                color = if (selected) GOLD_ACTIVE_BORDER else Color.Transparent,
                shape = RoundedCornerShape(CycleStopRadii.pill)
            )
            .clickable(onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 6.dp),
        contentAlignment = Alignment.Center
    ) {
        Text(
            text = label,
            color = if (selected) CycleStopCockpitColors.gold else CycleStopCockpitColors.muted,
            fontSize = 11.sp,
            fontWeight = FontWeight.Bold
        )
    }
}

/**
 * 3-line real-time telemetry curve panel for 2D mode's `实时曲线` chip (Cadence / HR / Power+Target).
 */
@Composable
private fun RealtimeTelemetryCurvePanel(
    history: List<LiveTelemetrySample>,
    currentPowerW: Int?,
    currentHrBpm: Int?,
    currentCadenceRpm: Int?,
    modifier: Modifier = Modifier
) {
    Surface(
        color = CycleStopCockpitColors.glass,
        shape = RoundedCornerShape(CycleStopRadii.lg),
        border = BorderStroke(1.dp, CycleStopCockpitColors.border),
        modifier = modifier
    ) {
        Row(
            modifier = Modifier
                .fillMaxSize()
                .padding(horizontal = 12.dp, vertical = 6.dp),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Canvas(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxHeight()
            ) {
                val w = size.width
                val h = size.height
                if (w <= 4f || h <= 4f) return@Canvas

                // Subtle 3 horizontal grid lines
                for (i in 1..2) {
                    val y = h * (i / 3f)
                    drawLine(
                        color = Color.White.copy(alpha = 0.08f),
                        start = Offset(0f, y),
                        end = Offset(w, y),
                        strokeWidth = 1f
                    )
                }

                if (history.size < 2) return@Canvas

                fun drawSeries(
                    values: List<Int?>,
                    minVal: Float,
                    maxVal: Float,
                    color: Color,
                    strokeWidth: Float,
                    dashed: Boolean = false
                ) {
                    val path = Path()
                    var started = false
                    val span = (maxVal - minVal).coerceAtLeast(1f)
                    values.forEachIndexed { idx, v ->
                        if (v == null) {
                            started = false
                            return@forEachIndexed
                        }
                        val x = (idx.toFloat() / (values.size - 1).coerceAtLeast(1).toFloat()) * w
                        val norm = ((v.toFloat() - minVal) / span).coerceIn(0f, 1f)
                        val y = h - 4f - norm * (h - 8f)
                        if (!started) {
                            path.moveTo(x, y)
                            started = true
                        } else {
                            path.lineTo(x, y)
                        }
                    }
                    drawPath(
                        path = path,
                        color = color,
                        style = Stroke(
                            width = strokeWidth,
                            cap = StrokeCap.Round,
                            join = StrokeJoin.Round,
                            pathEffect = if (dashed) PathEffect.dashPathEffect(floatArrayOf(8f, 6f), 0f) else null
                        )
                    )
                }

                drawSeries(history.map { it.targetWatts }, 0f, 480f, CycleStopCockpitColors.gold.copy(alpha = 0.42f), 2.2f, dashed = true)
                drawSeries(history.map { it.cadenceRpm }, 40f, 130f, CycleStopCockpitColors.cyan.copy(alpha = 0.85f), 2.0f)
                drawSeries(history.map { it.heartRateBpm }, 80f, 200f, HR_HEART_TINT.copy(alpha = 0.88f), 2.0f)
                drawSeries(history.map { it.powerW }, 0f, 480f, CycleStopCockpitColors.gold, 2.6f)
            }

            Column(
                verticalArrangement = Arrangement.spacedBy(3.dp),
                horizontalAlignment = Alignment.End,
                modifier = Modifier.widthIn(min = 84.dp)
            ) {
                Text(
                    text = "功率 ${currentPowerW?.let { "${it}W" } ?: "—"}",
                    style = tabularStyle(TextStyle(color = CycleStopCockpitColors.gold, fontSize = 11.sp, fontWeight = FontWeight.Bold))
                )
                Text(
                    text = "心率 ${currentHrBpm?.let { "$it" } ?: "—"}",
                    style = tabularStyle(TextStyle(color = HR_HEART_TINT, fontSize = 11.sp, fontWeight = FontWeight.Bold))
                )
                Text(
                    text = "踏频 ${currentCadenceRpm?.let { "$it" } ?: "—"}",
                    style = tabularStyle(TextStyle(color = CycleStopCockpitColors.cyan, fontSize = 11.sp, fontWeight = FontWeight.Bold))
                )
            }
        }
    }
}

/**
 * 1:1 Desktop `DualRingGauge.tsx` Compose port (Diana delta spec v2 Section 2):
 * - Independent floating top target/grade pill with >= 10dp clearance above wattage ticks
 * - Frameless 4-stop `#0A0E14` circular radial halo (0-58%: 0.72, 76%: 0.48, 92%: 0.16, 100%: 0.00)
 * - Normalized concentric geometry (`cx=0.50S, cy=0.53S`, `R_outer=0.385S`, `R_inner=0.320S`, `r_dot=0.022S`)
 * - 4 vertical anchor layers inside ring ensuring >= 0.079S clearance between cadence dot and HR row
 *   with pure vector heart icon (zero emoji) and single-line `km/h   RPM` readout.
 */
@Composable
fun DualRingPowerCadenceGauge(
    ftpWatts: Int,
    watts: Int?,
    targetWatts: Int?,
    cadenceRpm: Int?,
    gradePct: Double?,
    activeZoneLabel: String,
    activeZoneColor: Color,
    compact: Boolean = false,
    desktopHudStyle: Boolean = false,
    hrBpm: Int? = null,
    maxHrBpm: Int = 190,
    speedKmh: Double? = null,
    cadenceTargetRange: Pair<Int, Int>? = null,
    altitudeM: Double? = null,
    trainerDifficultyPct: Int = 100,
    isSimMode: Boolean = false,
    isFreeRide: Boolean = false,
    isRamp: Boolean = false,
    modifier: Modifier = Modifier
) {
    val safeFtp = ftpWatts.coerceAtLeast(80).toFloat()
    val effectiveTarget = if (isFreeRide || isSimMode) null else targetWatts?.takeIf { it > 0 }
    val hrZoneColor = hrBpm?.let { CycleStopZones.hrColorForBpm(it, maxHrBpm) } ?: CycleStopCockpitColors.muted

    Column(
        modifier = modifier,
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(6.dp)
    ) {
        if (desktopHudStyle) {
            DualRingTopTargetPill(
                isSimMode = isSimMode,
                isFreeRide = isFreeRide,
                isRamp = isRamp,
                effectiveTarget = effectiveTarget,
                gradePct = gradePct,
                altitudeM = altitudeM,
                trainerDifficultyPct = trainerDifficultyPct
            )
        }

        BoxWithConstraints(
            modifier = Modifier
                .fillMaxWidth()
                .aspectRatio(1f),
            contentAlignment = Alignment.TopCenter
        ) {
            val sideDp = minOf(maxWidth, maxHeight)

            DualRingArcCanvas(
                safeFtp = safeFtp,
                watts = watts,
                effectiveTarget = effectiveTarget,
                cadenceRpm = cadenceRpm,
                cadenceTargetRange = cadenceTargetRange,
                showFtpTicks = desktopHudStyle,
                modifier = Modifier.fillMaxSize()
            )

            if (desktopHudStyle) {
                DualRingCenterReadout(
                    sideDp = sideDp,
                    watts = watts,
                    hrBpm = hrBpm,
                    hrZoneColor = hrZoneColor,
                    speedKmh = speedKmh,
                    cadenceRpm = cadenceRpm
                )
            } else {
                DualRingLegacyCenterReadout(
                    watts = watts,
                    effectiveTarget = effectiveTarget,
                    gradePct = gradePct,
                    activeZoneLabel = activeZoneLabel,
                    activeZoneColor = activeZoneColor,
                    compact = compact,
                    modifier = Modifier.align(Alignment.Center)
                )
            }
        }
    }
}

@Composable
private fun DualRingTopTargetPill(
    isSimMode: Boolean,
    isFreeRide: Boolean,
    isRamp: Boolean,
    effectiveTarget: Int?,
    gradePct: Double?,
    altitudeM: Double?,
    trainerDifficultyPct: Int
) {
    Surface(
        color = TARGET_PILL_BG,
        shape = RoundedCornerShape(CycleStopRadii.pill),
        border = BorderStroke(1.dp, CycleStopCockpitColors.border),
        modifier = Modifier.heightIn(min = 24.dp)
    ) {
        if (isSimMode) {
            val gradeColor = gradePct?.let { climbProGradeColor(it) } ?: CycleStopCockpitColors.muted
            val gradeStr = gradePct?.let { String.format(Locale.US, "%+.1f%%", it) } ?: "—"
            val altStr = altitudeM?.takeIf { it.isFinite() }?.let { "${it.roundToInt()} m" } ?: "—"
            val simTail = if (isFreeRide) "自由骑" else "SIM $trainerDifficultyPct%"
            Row(
                modifier = Modifier.padding(horizontal = 10.dp, vertical = 3.dp),
                horizontalArrangement = Arrangement.spacedBy(4.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = "坡度 $gradeStr",
                    style = tabularStyle(TextStyle(color = gradeColor, fontSize = 11.sp, fontWeight = FontWeight.Bold)),
                    maxLines = 1,
                    softWrap = false
                )
                Text(
                    text = "· 海拔 $altStr · $simTail",
                    style = tabularStyle(TextStyle(color = CycleStopCockpitColors.ink, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)),
                    maxLines = 1,
                    softWrap = false
                )
            }
        } else {
            val targetStr = when {
                isFreeRide -> "FREE RIDE"
                effectiveTarget == null -> "— W"
                isRamp -> "RAMP · $effectiveTarget W"
                else -> "${max(0, effectiveTarget - 10)}–${effectiveTarget + 10} W"
            }
            Row(
                modifier = Modifier.padding(horizontal = 10.dp, vertical = 3.dp),
                horizontalArrangement = Arrangement.spacedBy(4.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                if (!isFreeRide && effectiveTarget != null && isRamp) {
                    WorkbenchIcon(
                        imageVector = WorkbenchIcons.ArrowUpRight,
                        contentDescription = null,
                        tint = CycleStopCockpitColors.gold,
                        size = 12.dp
                    )
                }
                Text(
                    text = targetStr,
                    style = tabularStyle(
                        TextStyle(
                            color = if (isFreeRide) CycleStopCockpitColors.cyan else CycleStopCockpitColors.gold,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.Bold
                        )
                    ),
                    maxLines = 1,
                    softWrap = false
                )
            }
        }
    }
}

@Composable
private fun DualRingArcCanvas(
    safeFtp: Float,
    watts: Int?,
    effectiveTarget: Int?,
    cadenceRpm: Int?,
    cadenceTargetRange: Pair<Int, Int>?,
    showFtpTicks: Boolean,
    modifier: Modifier = Modifier
) {
    val maxPower = max(safeFtp * 1.8f, ((effectiveTarget ?: 0) + 10).toFloat())
    val zoneBounds = remember { floatArrayOf(0f, 0.55f, 0.75f, 0.90f, 1.05f, 1.20f, 1.50f, 1.80f) }
    val cadenceOutOfZone = cadenceRpm != null && cadenceTargetRange != null &&
        (cadenceRpm < cadenceTargetRange.first || cadenceRpm > cadenceTargetRange.second)

    val tickFillPaint = remember {
        Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = TICK_LABEL_ARGB
            style = Paint.Style.FILL
            typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
            textAlign = Paint.Align.CENTER
            setShadowLayer(4f, 0f, 1.5f, TICK_SHADOW_ARGB)
        }
    }

    Canvas(modifier = modifier) {
        val side = min(size.width, size.height)
        if (side <= 4f) return@Canvas
        val cx = size.width * 0.50f
        val cy = size.height * 0.53f
        val haloR = side * 0.50f
        val outerR = side * 0.385f
        val outerStroke = side * 0.021f
        val tickR = side * 0.455f
        val innerR = side * 0.320f
        val innerTrackStroke = side * 0.006f
        val innerTargetStroke = side * 0.014f
        val dotRadius = side * 0.016f

        fun pRatio(w: Float): Float = (w / maxPower).coerceIn(0f, 1f)
        fun cRatio(rpm: Float): Float = ((rpm - 50f) / 70f).coerceIn(0f, 1f)

        // Golden 0621b46 translucent full-circle radial scrim (zero backdrop-filter)
        drawCircle(
            brush = Brush.radialGradient(
                0.00f to Color(0x8F0A0E14),
                0.56f to Color(0x700A0E14),
                0.80f to Color(0x3D0A0E14),
                0.96f to Color(0x140A0E14),
                1.00f to Color.Transparent,
                center = Offset(cx, cy),
                radius = haloR
            ),
            radius = haloR,
            center = Offset(cx, cy)
        )

        fun drawZoneArc(
            r: Float,
            a: Float,
            b: Float,
            color: Color,
            strokeWidth: Float,
            alpha: Float,
            cap: StrokeCap = StrokeCap.Butt
        ) {
            if (b <= a) return
            val startAngle = ARC_START_DEG + ARC_SPAN_DEG * a
            val sweepAngle = ARC_SPAN_DEG * (b - a)
            drawArc(
                color = color,
                startAngle = startAngle,
                sweepAngle = sweepAngle,
                useCenter = false,
                topLeft = Offset(cx - r, cy - r),
                size = Size(r * 2f, r * 2f),
                style = Stroke(width = strokeWidth, cap = cap),
                alpha = alpha
            )
        }

        fun arcPt(r: Float, ratio: Float): Offset {
            val rad = ((ARC_START_DEG + ARC_SPAN_DEG * ratio.coerceIn(0f, 1f)) * PI / 180.0)
            return Offset(
                x = cx + (cos(rad) * r).toFloat(),
                y = cy + (sin(rad) * r).toFloat()
            )
        }

        val tickTextSize = (side * 0.043f).coerceIn(16f, 29f)
        tickFillPaint.textSize = tickTextSize

        // Z1–Z7 outer power segments (flat Butt cap + ±0.007 crisp gaps) + clean white FTP ticks
        CycleStopZones.ftpZones.forEachIndexed { idx, zone ->
            val lo = pRatio(safeFtp * zoneBounds[idx]) + 0.007f
            val hi = (if (idx == 6) 1f else pRatio(safeFtp * zoneBounds[idx + 1])) - 0.007f
            if (hi > lo) {
                drawZoneArc(outerR, lo, hi, zone.color, outerStroke, if (watts == null) 0.24f else 0.48f, StrokeCap.Butt)
                if (watts != null) {
                    val currentR = pRatio(watts.toFloat())
                    if (currentR > lo) {
                        drawZoneArc(outerR, lo, min(hi, currentR), zone.color, outerStroke, 0.98f, StrokeCap.Butt)
                    }
                }
            }
            if (showFtpTicks && idx < 6) {
                val tickWatts = (safeFtp * zoneBounds[idx + 1]).roundToInt()
                val pt = arcPt(tickR, hi + 0.006f)
                drawIntoCanvas { canvas ->
                    val baselineY = pt.y + tickTextSize * 0.35f
                    canvas.nativeCanvas.drawText(tickWatts.toString(), pt.x, baselineY, tickFillPaint)
                }
            }
        }

        // Target power gold bracket arc (slim, cleanly outside outer ring)
        if (effectiveTarget != null && effectiveTarget > 0) {
            val tLow = pRatio(max(0f, (effectiveTarget - 10).toFloat()))
            val tHigh = pRatio((effectiveTarget + 10).toFloat())
            drawZoneArc(
                r = outerR + side * 0.026f,
                a = tLow,
                b = tHigh,
                color = CycleStopCockpitColors.gold,
                strokeWidth = side * 0.009f,
                alpha = if (watts == null) 0.38f else 1.0f,
                cap = StrokeCap.Round
            )
        }

        // Slim glowing power needle (matches golden 0621b46 Desktop needle)
        if (watts != null) {
            val t = pRatio(watts.toFloat())
            val innerNeedle = arcPt(outerR - side * 0.024f, t)
            val outerNeedle = arcPt(outerR + side * 0.024f, t)
            drawLine(
                color = Color(0xFFDFAF51).copy(alpha = 0.45f),
                start = innerNeedle,
                end = outerNeedle,
                strokeWidth = side * 0.020f,
                cap = StrokeCap.Round
            )
            drawLine(
                color = Color(0xFFFFF3C7),
                start = innerNeedle,
                end = outerNeedle,
                strokeWidth = side * 0.010f,
                cap = StrokeCap.Round
            )
        }

        // Inner 50–120 RPM cadence track (whisper-thin; target arc ONLY when cadenceTargetRange != null)
        drawZoneArc(innerR, 0f, 1f, Color(0xFFB9D8DB), innerTrackStroke, 0.65f, StrokeCap.Round)
        if (cadenceTargetRange != null) {
            val cLo = cRatio(cadenceTargetRange.first.toFloat())
            val cHi = cRatio(cadenceTargetRange.second.toFloat())
            if (cHi > cLo) {
                drawZoneArc(
                    r = innerR,
                    a = cLo,
                    b = cHi,
                    color = CycleStopCockpitColors.cyan,
                    strokeWidth = innerTargetStroke,
                    alpha = if (cadenceRpm == null) 0.38f else 0.95f,
                    cap = StrokeCap.Round
                )
            }
        }
        if (cadenceRpm != null) {
            val dot = arcPt(innerR, cRatio(cadenceRpm.toFloat()))
            val dotColor = if (cadenceOutOfZone) CADENCE_OUT_OF_ZONE else CADENCE_IN_ZONE_DOT
            drawCircle(
                color = dotColor.copy(alpha = 0.30f),
                radius = dotRadius * 1.65f,
                center = dot
            )
            drawCircle(
                color = dotColor,
                radius = dotRadius,
                center = dot
            )
        }
    }
}

@Composable
private fun DualRingCenterReadout(
    sideDp: androidx.compose.ui.unit.Dp,
    watts: Int?,
    hrBpm: Int?,
    hrZoneColor: Color,
    speedKmh: Double?,
    cadenceRpm: Int?
) {
    val sVal = sideDp.value.coerceAtLeast(140f)
    val hrSp = (sVal * 0.068f).coerceIn(11f, 16f).sp
    val hrUnitSp = (sVal * 0.044f).coerceIn(8f, 11f).sp
    val heartIconDp = (sVal * 0.056f).coerceIn(10f, 13f).dp
    val powerSp = (sVal * 0.215f).coerceIn(32f, 56f).sp
    val unitSp = (sVal * 0.044f).coerceIn(8f, 11.5f).sp
    val bottomNumSp = (sVal * 0.072f).coerceIn(12f, 17f).sp
    val bottomUnitSp = (sVal * 0.042f).coerceIn(8f, 10.5f).sp
    val textSoftShadow = remember {
        Shadow(color = Color(0xD8000000), offset = Offset(0f, 2.5f), blurRadius = 7f)
    }

    // Golden 0621b46 vertical layers inside ring with 2-line centered stacked speed & cadence columns
    Box(modifier = Modifier.fillMaxSize()) {
        Row(
            modifier = Modifier
                .align(Alignment.TopCenter)
                .offset(y = (sVal * 0.295f).dp),
            horizontalArrangement = Arrangement.spacedBy(3.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            WorkbenchIcon(
                imageVector = WorkbenchIcons.HeartFilled,
                contentDescription = null,
                tint = HR_HEART_TINT.copy(alpha = if (hrBpm != null) 1f else 0.78f),
                size = heartIconDp
            )
            Text(
                text = hrBpm?.toString() ?: "—",
                style = tabularStyle(
                    TextStyle(
                        color = if (hrBpm != null) hrZoneColor else CycleStopCockpitColors.muted,
                        fontSize = hrSp,
                        fontWeight = FontWeight.Bold,
                        shadow = textSoftShadow
                    )
                ),
                maxLines = 1
            )
            Text(
                text = "HR",
                color = CycleStopCockpitColors.muted,
                fontSize = hrUnitSp,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1
            )
        }

        Text(
            text = watts?.toString() ?: "—",
            style = tabularStyle(
                TextStyle(
                    color = if (watts != null) CycleStopCockpitColors.gold else CycleStopCockpitColors.muted,
                    fontSize = powerSp,
                    fontWeight = FontWeight.ExtraBold,
                    lineHeight = powerSp,
                    shadow = Shadow(color = Color(0xE0000000), offset = Offset(0f, 3f), blurRadius = 9f)
                )
            ),
            maxLines = 1,
            modifier = Modifier
                .align(Alignment.TopCenter)
                .offset(y = (sVal * 0.405f).dp)
        )

        Text(
            text = "WATTS",
            style = TextStyle(
                color = CycleStopCockpitColors.muted,
                fontSize = unitSp,
                fontWeight = FontWeight.Bold,
                letterSpacing = 0.9.sp,
                shadow = textSoftShadow
            ),
            maxLines = 1,
            modifier = Modifier
                .align(Alignment.TopCenter)
                .offset(y = (sVal * 0.618f).dp)
        )

        // Golden 0621b46 2-line centered stacked speed & cadence columns cleanly inside lower disk
        Row(
            modifier = Modifier
                .align(Alignment.TopCenter)
                .offset(y = (sVal * 0.695f).dp),
            horizontalArrangement = Arrangement.spacedBy(22.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(1.dp)
            ) {
                Text(
                    text = speedKmh?.let { String.format(Locale.US, "%.1f", it) } ?: "—",
                    style = tabularStyle(
                        TextStyle(
                            color = if (speedKmh != null) CycleStopCockpitColors.ink else CycleStopCockpitColors.muted,
                            fontSize = bottomNumSp,
                            fontWeight = FontWeight.Bold,
                            lineHeight = bottomNumSp,
                            shadow = textSoftShadow
                        )
                    ),
                    maxLines = 1
                )
                Text(
                    text = "km/h",
                    style = TextStyle(
                        color = CycleStopCockpitColors.muted,
                        fontSize = bottomUnitSp,
                        fontWeight = FontWeight.SemiBold,
                        lineHeight = bottomUnitSp,
                        shadow = textSoftShadow
                    ),
                    maxLines = 1
                )
            }
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(1.dp)
            ) {
                Text(
                    text = cadenceRpm?.toString() ?: "—",
                    style = tabularStyle(
                        TextStyle(
                            color = if (cadenceRpm != null) CycleStopCockpitColors.ink else CycleStopCockpitColors.muted,
                            fontSize = bottomNumSp,
                            fontWeight = FontWeight.Bold,
                            lineHeight = bottomNumSp,
                            shadow = textSoftShadow
                        )
                    ),
                    maxLines = 1
                )
                Text(
                    text = "RPM",
                    style = TextStyle(
                        color = CycleStopCockpitColors.muted,
                        fontSize = bottomUnitSp,
                        fontWeight = FontWeight.SemiBold,
                        lineHeight = bottomUnitSp,
                        shadow = textSoftShadow
                    ),
                    maxLines = 1
                )
            }
        }
    }
}

@Composable
private fun DualRingLegacyCenterReadout(
    watts: Int?,
    effectiveTarget: Int?,
    gradePct: Double?,
    activeZoneLabel: String,
    activeZoneColor: Color,
    compact: Boolean,
    modifier: Modifier = Modifier
) {
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(if (compact) 0.dp else 2.dp),
        modifier = modifier.padding(top = if (compact) 16.dp else 12.dp)
    ) {
        Text(
            text = activeZoneLabel,
            color = if (watts != null) activeZoneColor else CycleStopCockpitColors.muted,
            fontSize = if (compact) 9.sp else 11.sp,
            fontWeight = FontWeight.Bold,
            letterSpacing = if (compact) 0.5.sp else 0.8.sp
        )
        Text(
            text = watts?.toString() ?: "—",
            style = tabularStyle(
                TextStyle(
                    color = if (watts != null) CycleStopCockpitColors.gold else CycleStopCockpitColors.muted,
                    fontSize = if (compact) 28.sp else 54.sp,
                    fontWeight = FontWeight.ExtraBold,
                    lineHeight = if (compact) 30.sp else 56.sp
                )
            )
        )
        Text(
            text = "WATTS",
            color = CycleStopCockpitColors.muted,
            fontSize = if (compact) 8.sp else 11.sp,
            fontWeight = FontWeight.SemiBold,
            letterSpacing = if (compact) 1.0.sp else 1.4.sp
        )
        Spacer(modifier = Modifier.height(if (compact) 2.dp else 4.dp))
        val pillText = when {
            gradePct != null -> String.format(Locale.US, "%+.1f%%", gradePct)
            effectiveTarget != null -> if (compact) "目标 ${effectiveTarget}W" else "目标 $effectiveTarget W"
            else -> "FREE"
        }
        val pillColor = when {
            gradePct != null -> climbProGradeColor(gradePct)
            effectiveTarget != null -> CycleStopCockpitColors.gold
            else -> CycleStopCockpitColors.cyan
        }
        Surface(
            color = CycleStopCockpitColors.glassStrong,
            shape = RoundedCornerShape(CycleStopRadii.pill),
            border = BorderStroke(1.dp, pillColor.copy(alpha = 0.45f))
        ) {
            Text(
                text = pillText,
                style = tabularStyle(
                    TextStyle(
                        color = pillColor,
                        fontSize = if (compact) 10.sp else 12.sp,
                        fontWeight = FontWeight.Bold
                    )
                ),
                modifier = Modifier.padding(
                    horizontal = if (compact) 7.dp else 12.dp,
                    vertical = if (compact) 2.dp else 4.dp
                )
            )
        }
    }
}

/**
 * Non-duplicate 2×3 Pro Bike Computer metric tiles (Diana D3 / A-P1-5).
 * Left DualRingGauge owns live HR/Watts/Speed/Cadence; this grid displays high-value
 * session/interval aggregates with zero redundancy:
 * Row 1: 剩余时长 (or 距终点/用时) · STEP/LAP 均功 · STEP/LAP 均心率
 * Row 2: 目标区间/当前坡度 · 里程/爬升 · 负荷 <数值>
 */
@Composable
private fun TelemetryMetricsGrid(
    isSimMode: Boolean,
    elapsedS: Double,
    remainingS: Double?,
    segmentRemainingM: Double?,
    lapIndex: Int,
    lapAvgPowerW: Double?,
    lapAvgHrBpm: Double?,
    targetOrGradeLabel: String,
    targetOrGradeValue: String,
    targetOrGradeColor: Color,
    distanceKm: Double,
    totalAscentM: Double,
    loadPoints: Double,
    compact: Boolean
) {
    val gap = if (compact) 8.dp else 10.dp
    val timeTileLabel = when {
        isSimMode && segmentRemainingM != null && segmentRemainingM > 0.0 -> "距终点"
        remainingS != null -> "剩余时长"
        else -> "骑行时长"
    }
    val timeTileUnit = when {
        isSimMode && segmentRemainingM != null && segmentRemainingM > 0.0 -> "REMAIN"
        remainingS != null -> "已骑 ${formatRideDuration(elapsedS)}"
        else -> "TIME"
    }
    val timeTileValue = when {
        isSimMode && segmentRemainingM != null && segmentRemainingM > 0.0 ->
            if (segmentRemainingM >= 1000.0) String.format(Locale.US, "%.2f km", segmentRemainingM / 1000.0)
            else String.format(Locale.US, "%.0f m", segmentRemainingM)
        remainingS != null -> formatRideDuration(remainingS)
        else -> formatRideDuration(elapsedS)
    }

    Column(verticalArrangement = Arrangement.spacedBy(gap)) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(gap)
        ) {
            MetricTile(
                label = timeTileLabel,
                unit = timeTileUnit,
                value = timeTileValue,
                accentColor = CycleStopCockpitColors.gold,
                compact = compact,
                modifier = Modifier.weight(1f)
            )
            MetricTile(
                label = "STEP/LAP $lapIndex 均功",
                unit = "AVG W",
                value = lapAvgPowerW?.let { "${it.roundToInt()} W" } ?: "—",
                accentColor = if (lapAvgPowerW != null) CycleStopCockpitColors.ink else CycleStopCockpitColors.muted,
                compact = compact,
                modifier = Modifier.weight(1f)
            )
            MetricTile(
                label = "STEP/LAP 均心率",
                unit = "AVG BPM",
                value = lapAvgHrBpm?.let { "${it.roundToInt()}" } ?: "—",
                accentColor = if (lapAvgHrBpm != null) HR_HEART_TINT else CycleStopCockpitColors.muted,
                compact = compact,
                modifier = Modifier.weight(1f)
            )
        }
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(gap)
        ) {
            MetricTile(
                label = targetOrGradeLabel,
                unit = if (isSimMode) "GRADE" else "TARGET",
                value = targetOrGradeValue,
                accentColor = targetOrGradeColor,
                compact = compact,
                modifier = Modifier.weight(1f)
            )
            MetricTile(
                label = "里程 · 爬升",
                unit = "+${totalAscentM.roundToInt()} m",
                value = String.format(Locale.US, "%.2f km", distanceKm.coerceAtLeast(0.0)),
                accentColor = CycleStopCockpitColors.ink,
                compact = compact,
                modifier = Modifier.weight(1f)
            )
            MetricTile(
                label = "训练负荷",
                unit = "",
                value = "负荷 ${loadPoints.coerceAtLeast(0.0).roundToInt()}",
                accentColor = CycleStopCockpitColors.green,
                compact = compact,
                modifier = Modifier.weight(1f)
            )
        }
    }
}

@Composable
private fun MetricTile(
    label: String,
    unit: String,
    value: String,
    accentColor: Color,
    compact: Boolean,
    modifier: Modifier = Modifier
) {
    Column(
        modifier = modifier
            .background(CycleStopCockpitColors.glass, RoundedCornerShape(CycleStopRadii.md))
            .border(1.dp, CycleStopCockpitColors.border, RoundedCornerShape(CycleStopRadii.md))
            .padding(horizontal = if (compact) 10.dp else 14.dp, vertical = if (compact) 8.dp else 11.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp)
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = label,
                color = CycleStopCockpitColors.muted,
                fontSize = 11.sp,
                fontWeight = FontWeight.Medium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            if (unit.isNotEmpty()) {
                Text(
                    text = unit,
                    color = accentColor.copy(alpha = 0.8f),
                    fontSize = 10.sp,
                    fontWeight = FontWeight.Bold
                )
            }
        }
        Text(
            text = value,
            style = tabularStyle(
                TextStyle(
                    color = accentColor,
                    fontSize = if (compact) 20.sp else 26.sp,
                    fontWeight = FontWeight.Bold
                )
            ),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
    }
}

@Composable
private fun SimRouteElevationFooter(
    gradePct: Double,
    ascentM: Double,
    routeSMeters: Double,
    turnaroundState: String
) {
    val gradeColor = climbProGradeColor(gradePct)
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .background(CycleStopCockpitColors.glass, RoundedCornerShape(CycleStopRadii.md))
            .border(1.dp, CycleStopCockpitColors.border, RoundedCornerShape(CycleStopRadii.md))
            .padding(horizontal = 14.dp, vertical = 10.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(
            text = String.format(Locale.US, "当前坡度 %+.1f%%", gradePct),
            style = tabularStyle(TextStyle(color = gradeColor, fontSize = 14.sp, fontWeight = FontWeight.Bold))
        )
        Text(
            text = String.format(Locale.US, "累计爬升 %.0f m · 路线 %.2f km", ascentM, routeSMeters / 1000.0),
            style = tabularStyle(TextStyle(color = CycleStopCockpitColors.ink, fontSize = 13.sp))
        )
        if (turnaroundState.isNotBlank()) {
            Surface(
                color = GOLD_ACTIVE_BG,
                shape = RoundedCornerShape(CycleStopRadii.pill),
                border = BorderStroke(1.dp, GOLD_ACTIVE_BORDER)
            ) {
                Text(
                    text = "掉头湾 · $turnaroundState",
                    color = CycleStopCockpitColors.gold,
                    fontSize = 11.sp,
                    fontWeight = FontWeight.Bold,
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 3.dp)
                )
            }
        }
    }
}

fun formatRideDuration(seconds: Double): String {
    if (!seconds.isFinite() || seconds < 0.0) return "00:00"
    val total = seconds.toLong()
    val h = total / 3600
    val m = (total % 3600) / 60
    val s = total % 60
    return if (h > 0) {
        String.format(Locale.US, "%d:%02d:%02d", h, m, s)
    } else {
        String.format(Locale.US, "%02d:%02d", m, s)
    }
}
