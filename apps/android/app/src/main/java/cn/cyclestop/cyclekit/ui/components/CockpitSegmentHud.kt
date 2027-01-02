package cn.cyclestop.cyclekit.ui.components

import androidx.compose.foundation.BorderStroke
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
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import cn.cyclestop.cyclekit.catalog.CatalogWorkoutStep
import cn.cyclestop.cyclekit.ride.RideUiSnapshot
import cn.cyclestop.cyclekit.ui.theme.CycleStopCockpitColors
import cn.cyclestop.cyclekit.ui.theme.CycleStopRadii
import cn.cyclestop.cyclekit.ui.theme.CycleStopZones
import cn.cyclestop.cyclekit.ui.theme.tabularStyle
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.util.Locale
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.roundToInt

const val END_HOLD_DURATION_MS: Long = 2000L

private val RAIL_GOLD_BG = Color(0x1AFFE39A)
private val RAIL_GOLD_BORDER = Color(0x7AFFE39A)
private val RAIL_THIN_BORDER = Color(0x1AFFFFFF)
private val RAIL_DONE_BORDER = Color(0x4734D399)
private val RAIL_HEART_COLOR = Color(0xFFFF807C)
private val SEGMENT_FINISH_BRUSH = Brush.linearGradient(
    colors = listOf(Color(0xEB10473C), Color(0xF00D121A))
)
private val GENERIC_STEP_NAME_RE = Regex("^阶段\\s*\\d+$")

private fun resolveSemanticStepName(
    step: CatalogWorkoutStep,
    index: Int,
    intensityScale: Double
): String {
    val raw = step.name.trim()
    val isGeneric = raw.isEmpty() || raw == "训练" || GENERIC_STEP_NAME_RE.matches(raw)
    if (!isGeneric) return raw
    val ratio = step.rampEndFraction ?: step.targetPowerFraction
    val isFree = step.modePreset.equals("free_ride", ignoreCase = true) || ratio <= 0.0
    if (isFree) return "自由骑行"
    val isRamp = step.rampStartFraction != null && step.rampEndFraction != null &&
        step.rampStartFraction != step.rampEndFraction
    val phaseLabel = when (step.phase.trim().uppercase(Locale.ROOT)) {
        "WARMUP" -> "热身"
        "RECOVERY" -> "恢复"
        "COOLDOWN" -> "冷身"
        else -> null
    }
    if (isRamp) {
        return if (phaseLabel != null) "$phaseLabel · 渐进坡" else "渐进坡 · RAMP"
    }
    val zone = CycleStopZones.zoneForFtpRatio(ratio * intensityScale)
    val zoneCn = when (zone.id) {
        1 -> "恢复"
        2 -> "耐力"
        3 -> "节奏"
        4 -> "阈值"
        5 -> "摄氧"
        6 -> "无氧"
        else -> "冲刺"
    }
    val pct = (ratio * intensityScale * 100.0).roundToInt()
    return when {
        phaseLabel != null -> "$phaseLabel · ${zone.code} $pct%"
        else -> "${zone.code} $zoneCn · $pct%"
    }
}

@Immutable
data class SectorSplitItem(
    val index: Int,
    val id: String,
    val name: String,
    val startMeters: Double,
    val endMeters: Double,
    val distanceMeters: Double,
    val avgGradePct: Double,
    val maxGradePct: Double
)

@Immutable
data class CompletedStepMetrics(
    val avgPowerW: Int? = null,
    val avgHrBpm: Int? = null,
    val avgCadenceRpm: Int? = null
)

@Immutable
data class CompletedSectorMetrics(
    val timerSeconds: Double? = null,
    val avgPowerW: Int? = null,
    val avgHrBpm: Int? = null,
    val avgCadenceRpm: Int? = null,
    val vamMPerH: Double? = null
)

/**
 * Formats seconds as MM:SS or MM:SS.d matching Desktop `SegmentHud.tsx`.
 */
fun formatSegmentClock(seconds: Double, decimal: Boolean = false): String {
    if (!seconds.isFinite() || seconds < 0.0) return if (decimal) "00:00.0" else "00:00"
    val ticks = floor(max(0.0, seconds) * 10.0).toLong()
    val whole = ticks / 10L
    val mins = whole / 60L
    val secs = whole % 60L
    return if (decimal) {
        String.format(Locale.US, "%02d:%02d.%d", mins, secs, ticks % 10L)
    } else {
        String.format(Locale.US, "%02d:%02d", mins, secs)
    }
}

/**
 * 1:1 Compose port of Desktop `SegmentHeader` (`apps/desktop/src/renderer/src/activity/SegmentHud.tsx`).
 * Anchored TopCenter in Segment SIM mode; uses warm gold `#FFE39A` for LAP badge (D1).
 */
@Composable
fun SegmentHeaderCapsule(
    segmentName: String,
    rideState: RideUiSnapshot,
    segmentLengthMeters: Double,
    segmentStartMeters: Double = 200.0,
    totalTrackMeters: Double = 0.0,
    isFreeRide: Boolean = false,
    onEnterSegment: () -> Unit = {},
    modifier: Modifier = Modifier
) {
    val phase = rideState.lapPhase
    val climbing = phase == "in_segment"
    val elapsedS = max(rideState.elapsedSeconds, rideState.elapsedS)
    val lapIndex = rideState.lapIndex.coerceAtLeast(1)
    val lapDistM = if (rideState.lapDistanceM > 0.0) rideState.lapDistanceM else rideState.distanceM
    val lapAscentM = if (rideState.lapAscentM > 0.0) rideState.lapAscentM else rideState.totalAscentM
    val cleanEffort = rideState.cleanEffort && !isFreeRide

    val progressFraction: Float = when (phase) {
        "lead_in" -> {
            val leadLen = segmentStartMeters.coerceAtLeast(1.0)
            val rem = rideState.distanceToStartM ?: leadLen
            (1.0 - rem / leadLen).toFloat().coerceIn(0f, 1f)
        }
        "in_segment" -> {
            val segLen = segmentLengthMeters.coerceAtLeast(1.0)
            val covered = if (rideState.segmentCoveredM > 0.0) {
                rideState.segmentCoveredM
            } else if (rideState.segmentRemainingM != null) {
                (segLen - rideState.segmentRemainingM).coerceAtLeast(0.0)
            } else {
                0.0
            }
            (covered / segLen).toFloat().coerceIn(0f, 1f)
        }
        "descent" -> {
            val descentSpan = (totalTrackMeters - (segmentStartMeters + segmentLengthMeters)).coerceAtLeast(1.0)
            val rem = rideState.distanceToTurnaroundM ?: descentSpan
            (1.0 - rem / descentSpan).toFloat().coerceIn(0f, 1f)
        }
        "turnaround" -> (rideState.turnaroundProgress ?: 0.0).toFloat().coerceIn(0f, 1f)
        "cooldown" -> 1f
        else -> 0f
    }

    val progressColor = when (phase) {
        "in_segment" -> CycleStopCockpitColors.gold
        "cooldown" -> CycleStopCockpitColors.green
        "turnaround", "descent" -> CycleStopCockpitColors.gold
        else -> CycleStopCockpitColors.cyan
    }

    val primaryClockS = when {
        climbing && rideState.segmentTimerS > 0.0 -> rideState.segmentTimerS
        rideState.lapTimerS > 0.0 -> rideState.lapTimerS
        else -> elapsedS
    }
    val avgPower = (if (climbing) rideState.segmentAvgPowerW else null) ?: rideState.lapAvgPowerW
    val avgHr = (if (climbing) rideState.segmentAvgHrBpm else null) ?: rideState.lapAvgHrBpm
    val avgSpeedKmh = rideState.lapAvgSpeedKmh ?: (rideState.speedMps * 3.6).takeIf { it > 0.0 }

    val distText = if (lapDistM >= 1000.0) {
        String.format(Locale.US, "%.2f km", lapDistM / 1000.0)
    } else {
        String.format(Locale.US, "%.0f m", lapDistM.coerceAtLeast(0.0))
    }
    val powerText = avgPower?.let { "${it.roundToInt()} W" } ?: "— W"
    val hrValText = avgHr?.let { "${it.roundToInt()}" } ?: "—"
    val speedStr = avgSpeedKmh?.let { String.format(Locale.US, "%.1f", it) } ?: "—"
    val fifthLabel = "均速 $speedStr km/h"
    val fifthValue = "+${lapAscentM.roundToInt()} m"

    val hasFinishRecap = phase == "descent" && rideState.lastFinishTimerS != null && rideState.lastFinishTimerS > 0.0
    val isFinishBanner = hasFinishRecap || phase == "cooldown"

    Surface(
        color = if (isFinishBanner) Color.Transparent else CycleStopCockpitColors.glassStrong,
        shape = RoundedCornerShape(CycleStopRadii.lg),
        border = BorderStroke(
            width = 1.dp,
            color = if (isFinishBanner) CycleStopCockpitColors.gold else CycleStopCockpitColors.border
        ),
        modifier = modifier.widthIn(min = 300.dp, max = 600.dp)
    ) {
        Column(
            modifier = Modifier
                .then(if (isFinishBanner) Modifier.background(SEGMENT_FINISH_BRUSH) else Modifier)
                .padding(horizontal = 10.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(5.dp)
        ) {
            // Top row: LAP badge + title + optional 第 N 趟 + phase status
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(7.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Surface(
                    color = RAIL_GOLD_BG,
                    shape = RoundedCornerShape(CycleStopRadii.xs),
                    border = BorderStroke(1.dp, RAIL_GOLD_BORDER)
                ) {
                    Text(
                        text = "LAP $lapIndex",
                        style = tabularStyle(
                            TextStyle(
                                color = CycleStopCockpitColors.gold,
                                fontSize = 10.sp,
                                fontWeight = FontWeight.ExtraBold
                            )
                        ),
                        modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp)
                    )
                }

                Text(
                    text = segmentName.ifBlank { "爬坡赛段" },
                    color = CycleStopCockpitColors.ink,
                    fontSize = 14.sp,
                    fontWeight = FontWeight.Bold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f)
                )

                if (rideState.segmentLoopEnabled && (rideState.activeEffortNumber > 1 || rideState.lastFinishEffortIndex != null)) {
                    Surface(
                        color = CycleStopCockpitColors.greenSoft,
                        shape = RoundedCornerShape(CycleStopRadii.pill),
                        border = BorderStroke(1.dp, CycleStopCockpitColors.green.copy(alpha = 0.45f))
                    ) {
                        Text(
                            text = "第 ${rideState.activeEffortNumber} 趟",
                            style = tabularStyle(
                                TextStyle(
                                    color = CycleStopCockpitColors.green,
                                    fontSize = 10.sp,
                                    fontWeight = FontWeight.Bold
                                )
                            ),
                            modifier = Modifier.padding(horizontal = 7.dp, vertical = 1.dp)
                        )
                    }
                }

                when (phase) {
                    "warmup" -> {
                        Row(
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(
                                text = "赛前热身 · 0% 平路",
                                color = CycleStopCockpitColors.cyan,
                                fontSize = 11.sp,
                                fontWeight = FontWeight.SemiBold
                            )
                            OutlinedButton(
                                onClick = onEnterSegment,
                                colors = ButtonDefaults.outlinedButtonColors(contentColor = CycleStopCockpitColors.gold),
                                border = BorderStroke(1.dp, RAIL_GOLD_BORDER),
                                contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                                shape = RoundedCornerShape(CycleStopRadii.sm),
                                modifier = Modifier.heightIn(min = 48.dp)
                            ) {
                                Text("进入赛段引道 (200m)", fontSize = 11.sp, fontWeight = FontWeight.Bold)
                            }
                        }
                    }
                    "lead_in" -> {
                        val rem = ceil((rideState.distanceToStartM ?: 0.0).coerceAtLeast(0.0)).toInt()
                        val prevTail = rideState.lastFinishTimerS?.takeIf { it > 0.0 }
                            ?.let { " · 上趟 ${formatSegmentClock(it, decimal = true)}" }
                            .orEmpty()
                        Text(
                            text = "距起点门 $rem m$prevTail",
                            style = tabularStyle(
                                TextStyle(
                                    color = CycleStopCockpitColors.cyan,
                                    fontSize = 11.sp,
                                    fontWeight = FontWeight.Bold
                                )
                            )
                        )
                    }
                    "in_segment" -> {
                        val rem = ceil((rideState.segmentRemainingM ?: 0.0).coerceAtLeast(0.0)).toInt()
                        Row(
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(
                                text = "距终点 $rem m",
                                style = tabularStyle(
                                    TextStyle(
                                        color = CycleStopCockpitColors.ink,
                                        fontSize = 11.sp,
                                        fontWeight = FontWeight.Bold
                                    )
                                )
                            )
                            val cleanColor = if (cleanEffort) CycleStopCockpitColors.green else CycleStopCockpitColors.gold
                            Surface(
                                color = cleanColor.copy(alpha = 0.16f),
                                shape = RoundedCornerShape(CycleStopRadii.pill),
                                border = BorderStroke(1.dp, cleanColor.copy(alpha = 0.45f))
                            ) {
                                Text(
                                    text = if (cleanEffort) "纯净挑战" else "非纯净",
                                    color = cleanColor,
                                    fontSize = 10.sp,
                                    fontWeight = FontWeight.Bold,
                                    modifier = Modifier.padding(horizontal = 6.dp, vertical = 1.dp)
                                )
                            }
                        }
                    }
                    "descent" -> {
                        val rem = ceil((rideState.distanceToTurnaroundM ?: 0.0).coerceAtLeast(0.0)).toInt()
                        Text(
                            text = "距坡底掉头 $rem m",
                            style = tabularStyle(
                                TextStyle(
                                    color = CycleStopCockpitColors.gold,
                                    fontSize = 11.sp,
                                    fontWeight = FontWeight.Bold
                                )
                            )
                        )
                    }
                    "turnaround" -> {
                        val nextLabel = rideState.nextSegmentName?.takeIf { it.isNotBlank() }
                            ?.let { " · 即将进入 $it" }
                            .orEmpty()
                        Row(
                            horizontalArrangement = Arrangement.spacedBy(4.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            WorkbenchIcon(
                                imageVector = WorkbenchIcons.Refresh,
                                contentDescription = null,
                                tint = CycleStopCockpitColors.gold,
                                size = 12.dp
                            )
                            Text(
                                text = "坡底路口掉头中$nextLabel",
                                color = CycleStopCockpitColors.gold,
                                fontSize = 11.sp,
                                fontWeight = FontWeight.Bold,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                        }
                    }
                    "cooldown" -> {
                        val lockedClock = rideState.lastFinishTimerS?.takeIf { it > 0.0 }
                            ?.let { " ${formatSegmentClock(it, decimal = true)}" }
                            .orEmpty()
                        val cleanTag = if (rideState.lastFinishCleanEffort ?: cleanEffort) "纯净完赛" else "非纯净"
                        Row(
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(
                                text = "FINISH · 成绩已锁定$lockedClock",
                                style = tabularStyle(
                                    TextStyle(
                                        color = CycleStopCockpitColors.green,
                                        fontSize = 11.sp,
                                        fontWeight = FontWeight.Bold
                                    )
                                )
                            )
                            Text(
                                text = cleanTag,
                                color = if (rideState.lastFinishCleanEffort ?: cleanEffort) {
                                    CycleStopCockpitColors.green
                                } else {
                                    CycleStopCockpitColors.gold
                                },
                                fontSize = 10.sp,
                                fontWeight = FontWeight.Bold
                            )
                        }
                    }
                    else -> {
                        Text(
                            text = if (rideState.activityState == "waiting_for_motion") "开始踩踏自动计时" else "赛段就绪",
                            color = CycleStopCockpitColors.cyan,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.Medium
                        )
                    }
                }
            }

            // Descent previous-effort FINISH recap strip
            if (hasFinishRecap) {
                val effortIdx = rideState.lastFinishEffortIndex ?: max(1, rideState.activeEffortNumber - 1)
                val fClock = formatSegmentClock(rideState.lastFinishTimerS ?: 0.0, decimal = true)
                val fPower = rideState.lastFinishAvgPowerW?.let { "${it.roundToInt()} W" } ?: "— W"
                val fHr = rideState.lastFinishAvgHrBpm?.let { "${it.roundToInt()}" } ?: "—"
                val fVam = rideState.lastFinishVamMPerH?.let { "${it.roundToInt()} m/h" } ?: "— m/h"
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(RAIL_GOLD_BG, RoundedCornerShape(CycleStopRadii.xs))
                        .padding(horizontal = 8.dp, vertical = 3.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = "FINISH · 第 $effortIdx 趟锁定 $fClock",
                        style = tabularStyle(TextStyle(color = CycleStopCockpitColors.gold, fontSize = 10.sp, fontWeight = FontWeight.ExtraBold))
                    )
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            text = "均功 $fPower ·",
                            style = tabularStyle(TextStyle(color = CycleStopCockpitColors.ink, fontSize = 10.sp, fontWeight = FontWeight.SemiBold))
                        )
                        WorkbenchIcon(
                            imageVector = WorkbenchIcons.HeartFilled,
                            contentDescription = null,
                            tint = RAIL_HEART_COLOR,
                            size = 10.dp
                        )
                        val fCad = rideState.lastFinishAvgCadenceRpm?.let { "${it.roundToInt()} rpm" } ?: "— rpm"
                        Text(
                            text = "$fHr bpm · $fCad",
                            style = tabularStyle(TextStyle(color = CycleStopCockpitColors.ink, fontSize = 10.sp, fontWeight = FontWeight.SemiBold))
                        )
                    }
                }
            }

            // Thin progress bar
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(3.dp)
                    .clip(RoundedCornerShape(CycleStopRadii.pill))
                    .background(Color.White.copy(alpha = 0.12f))
            ) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth(progressFraction.coerceIn(0f, 1f))
                        .fillMaxHeight()
                        .background(progressColor)
                )
            }

            // 5 compact tabular stats with 1dp vertical dividers (Desktop parity)
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically
            ) {
                HeaderStatCell(
                    label = if (climbing) "赛段用时" else "本圈用时",
                    value = formatSegmentClock(primaryClockS, decimal = true),
                    valueColor = CycleStopCockpitColors.gold,
                    modifier = Modifier.weight(1f)
                )
                SegmentStatDivider()
                HeaderStatCell(
                    label = "本圈距离",
                    value = distText,
                    valueColor = CycleStopCockpitColors.ink,
                    modifier = Modifier.weight(1f)
                )
                SegmentStatDivider()
                HeaderStatCell(
                    label = "本圈均功",
                    value = powerText,
                    valueColor = CycleStopCockpitColors.ink,
                    modifier = Modifier.weight(1f)
                )
                SegmentStatDivider()
                HeaderStatCell(
                    label = "本圈均心率",
                    value = hrValText,
                    valueColor = RAIL_HEART_COLOR,
                    showHeartIcon = true,
                    modifier = Modifier.weight(1f)
                )
                SegmentStatDivider()
                HeaderStatCell(
                    label = fifthLabel,
                    value = fifthValue,
                    valueColor = if (climbing) CycleStopCockpitColors.cyan else CycleStopCockpitColors.ink,
                    modifier = Modifier.weight(1f)
                )
            }
        }
    }
}

/**
 * Compact Desktop-parity workout / free-ride top-left capsule header (Diana delta spec v2 Section 3).
 * Matches exact width of `CollapsibleWorkoutStepRail` (`236dp` <1080dp, `252dp` >=1080dp) with flush right edges,
 * `12dp` radius, `0.8dp rgba(255,255,255,0.10)` thin border, pure vector icons (zero emoji), and `负荷 <数值>`.
 */
@Composable
fun CourseHeaderCapsule(
    title: String,
    rideState: RideUiSnapshot,
    workoutSteps: List<CatalogWorkoutStep>,
    workoutTotalSeconds: Int,
    ftpWatts: Int,
    intensityPercent: Int,
    isFreeRide: Boolean,
    cardWidthDp: Dp = 236.dp,
    modifier: Modifier = Modifier
) {
    val elapsedS = max(rideState.elapsedSeconds, rideState.elapsedS)
    val workoutTimelineS = max(rideState.timelineS, elapsedS)
    val totalS = workoutTotalSeconds.coerceAtLeast(0).toDouble()
    val progressFraction = if (totalS > 0.0) (workoutTimelineS / totalS).toFloat().coerceIn(0f, 1f) else 0f

    val stepInfo = remember(workoutSteps, workoutTimelineS, rideState.lapLabel) {
        resolveActiveWorkoutStep(
            steps = workoutSteps,
            elapsedS = workoutTimelineS,
            lapLabel = rideState.lapLabel
        )
    }
    val stepRemainingS = rideState.stepRemainingS ?: stepInfo.stepRemainingS
    val safeFtp = ftpWatts.coerceAtLeast(80)
    val targetW = rideState.targetWatts.takeIf { it > 0 && !isFreeRide }
    val zoneColor = if (targetW != null) {
        CycleStopZones.zoneColorForFtpRatio(targetW.toDouble() / safeFtp.toDouble())
    } else {
        CycleStopCockpitColors.cyan
    }

    val lapIndex = rideState.lapIndex.coerceAtLeast(1)
    val lapAvgP = rideState.lapAvgPowerW?.let { "${it.roundToInt()} W" } ?: "— W"
    val lapAvgHrVal = rideState.lapAvgHrBpm?.let { "${it.roundToInt()}" } ?: "—"
    val waitingForMotion = rideState.activityState.equals("waiting_for_motion", ignoreCase = true)

    Surface(
        color = CycleStopCockpitColors.glassStrong,
        shape = RoundedCornerShape(12.dp),
        border = BorderStroke(0.8.dp, RAIL_THIN_BORDER),
        modifier = modifier.width(cardWidthDp)
    ) {
        Column(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(5.dp)
        ) {
            // Row 1: Clean 15sp course title + 负荷 <数值> (Desktop parity: no redundant [ERG] badge)
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = title.ifBlank { "自由骑行" },
                    color = CycleStopCockpitColors.ink,
                    fontSize = 15.sp,
                    fontWeight = FontWeight.Bold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f)
                )

                Surface(
                    color = RAIL_GOLD_BG,
                    shape = RoundedCornerShape(CycleStopRadii.pill),
                    border = BorderStroke(0.8.dp, RAIL_GOLD_BORDER),
                    modifier = Modifier.height(20.dp)
                ) {
                    Box(
                        modifier = Modifier.padding(horizontal = 7.dp),
                        contentAlignment = Alignment.Center
                    ) {
                        Text(
                            text = "负荷 ${rideState.loadPoints.roundToInt()}",
                            style = tabularStyle(
                                TextStyle(
                                    color = CycleStopCockpitColors.gold,
                                    fontSize = 10.sp,
                                    fontWeight = FontWeight.Bold
                                )
                            ),
                            maxLines = 1
                        )
                    }
                }
            }

            // Row 2: Elapsed / Total on its own airy row (Desktop parity)
            Text(
                text = if (totalS > 0.0) {
                    "已骑 ${formatRideDuration(elapsedS)} / ${formatRideDuration(totalS)}"
                } else {
                    "已骑 ${formatRideDuration(elapsedS)}"
                },
                style = tabularStyle(TextStyle(color = CycleStopCockpitColors.ink, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)),
                maxLines = 1
            )

            // Row 3: Step remaining in warm gold (Desktop parity)
            if (workoutSteps.isNotEmpty()) {
                Text(
                    text = "当前阶段剩余 ${formatRideDuration(stepRemainingS)}",
                    style = tabularStyle(TextStyle(color = CycleStopCockpitColors.gold, fontSize = 11.sp, fontWeight = FontWeight.Bold)),
                    maxLines = 1
                )
            }

            // Row 4: STEP / LAP avg power & HR with pure vector heart (zero emoji)
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(4.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = "STEP/LAP $lapIndex · 均功 $lapAvgP ·",
                    style = tabularStyle(TextStyle(color = CycleStopCockpitColors.muted, fontSize = 10.sp, fontWeight = FontWeight.Medium)),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false)
                )
                WorkbenchIcon(
                    imageVector = WorkbenchIcons.HeartFilled,
                    contentDescription = null,
                    tint = RAIL_HEART_COLOR,
                    size = 11.dp
                )
                Text(
                    text = lapAvgHrVal,
                    style = tabularStyle(TextStyle(color = RAIL_HEART_COLOR, fontSize = 10.sp, fontWeight = FontWeight.Bold)),
                    maxLines = 1
                )
            }

            if (totalS > 0.0) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(2.5.dp)
                        .clip(RoundedCornerShape(CycleStopRadii.pill))
                        .background(Color.White.copy(alpha = 0.12f))
                ) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth(progressFraction)
                            .fillMaxHeight()
                            .background(zoneColor)
                    )
                }
            }

            if (waitingForMotion) {
                Text(
                    text = "开始踩踏自动计时",
                    color = CycleStopCockpitColors.cyan,
                    fontSize = 11.sp,
                    fontWeight = FontWeight.SemiBold
                )
            }
        }
    }
}

@Composable
private fun SegmentStatDivider() {
    Box(
        modifier = Modifier
            .width(1.dp)
            .height(26.dp)
            .background(Color.White.copy(alpha = 0.12f))
    )
}

@Composable
private fun HeaderStatCell(
    label: String,
    value: String,
    valueColor: Color,
    showHeartIcon: Boolean = false,
    modifier: Modifier = Modifier
) {
    Column(
        modifier = modifier.padding(horizontal = 4.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(1.dp)
    ) {
        Text(
            text = label,
            color = CycleStopCockpitColors.muted,
            fontSize = 10.sp,
            fontWeight = FontWeight.Medium,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
        Row(
            horizontalArrangement = Arrangement.spacedBy(3.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            if (showHeartIcon) {
                WorkbenchIcon(
                    imageVector = WorkbenchIcons.HeartFilled,
                    contentDescription = null,
                    tint = valueColor,
                    size = 11.dp
                )
            }
            Text(
                text = value,
                style = tabularStyle(
                    TextStyle(
                        color = valueColor,
                        fontSize = 14.sp,
                        fontWeight = FontWeight.Bold
                    )
                ),
                maxLines = 1,
                softWrap = false
            )
        }
    }
}

/**
 * Left-anchored responsive Sector Splits rail for Segment SIM mode (Diana D5).
 * - `< 1080dp` defaults to compact 2-line collapsed capsule (196–224dp wide, >=48dp touch target)
 *   showing `› 分段 x/N` and live next-sector preview `下一段：<名称> · <距离> · <均坡>`.
 * - `>= 1080dp` defaults to expanded showing completed sector observed time/power/HR/VAM.
 */
@Composable
fun CollapsibleSectorRail(
    sectors: List<SectorSplitItem>,
    activeSectorIndex: Int?,
    activeSectorTimerS: Double,
    activeSectorVam: Double,
    routeSMeters: Double,
    activeSectorAvgPowerW: Double? = null,
    activeSectorAvgHrBpm: Double? = null,
    activeSectorAvgCadenceRpm: Double? = null,
    completedSectorMetrics: Map<Int, CompletedSectorMetrics> = emptyMap(),
    initialExpanded: Boolean = false,
    modifier: Modifier = Modifier
) {
    if (sectors.isEmpty()) return
    var open by remember(initialExpanded) { mutableStateOf(initialExpanded) }

    val resolvedActiveIdx = activeSectorIndex
        ?: sectors.indexOfFirst { routeSMeters >= it.startMeters && routeSMeters < it.endMeters }
            .takeIf { it >= 0 }

    val completedCount = sectors.count { sector ->
        if (resolvedActiveIdx != null) {
            sector.index < resolvedActiveIdx
        } else {
            routeSMeters >= sector.endMeters
        }
    }

    val nextSector = when {
        resolvedActiveIdx != null && resolvedActiveIdx + 1 < sectors.size -> sectors[resolvedActiveIdx + 1]
        resolvedActiveIdx == null && completedCount < sectors.size -> sectors[completedCount]
        else -> null
    }
    val nextPreviewText = if (nextSector != null) {
        String.format(
            Locale.US,
            "下一段：%s · %.0fm · %.1f%%",
            nextSector.name,
            nextSector.distanceMeters,
            nextSector.avgGradePct
        )
    } else {
        "当前最终分段"
    }

    Surface(
        color = CycleStopCockpitColors.glassStrong,
        shape = RoundedCornerShape(12.dp),
        border = BorderStroke(0.8.dp, RAIL_THIN_BORDER),
        modifier = modifier.widthIn(min = 176.dp, max = if (open) 232.dp else 204.dp)
    ) {
        Column(modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp)) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 48.dp)
                    .clickable { open = !open },
                verticalArrangement = Arrangement.Center
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        WorkbenchIcon(
                            imageVector = if (open) WorkbenchIcons.ChevronDown else WorkbenchIcons.ChevronRight,
                            contentDescription = null,
                            tint = CycleStopCockpitColors.ink,
                            size = 13.dp
                        )
                        Text(
                            text = "分段",
                            color = CycleStopCockpitColors.ink,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.Bold
                        )
                    }
                    Text(
                        text = "$completedCount/${sectors.size}",
                        style = tabularStyle(
                            TextStyle(
                                color = CycleStopCockpitColors.gold,
                                fontSize = 11.sp,
                                fontWeight = FontWeight.Bold
                            )
                        )
                    )
                }
                if (!open) {
                    Text(
                        text = nextPreviewText,
                        style = tabularStyle(
                            TextStyle(
                                color = CycleStopCockpitColors.muted,
                                fontSize = 10.sp,
                                fontWeight = FontWeight.Medium
                            )
                        ),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
            }

            if (open) {
                Spacer(modifier = Modifier.height(4.dp))
                Column(
                    modifier = Modifier
                        .heightIn(max = 220.dp)
                        .verticalScroll(rememberScrollState()),
                    verticalArrangement = Arrangement.spacedBy(5.dp)
                ) {
                    sectors.forEach { sector ->
                        SectorRailItemRow(
                            sector = sector,
                            isActive = resolvedActiveIdx == sector.index,
                            isCompleted = if (resolvedActiveIdx != null) {
                                sector.index < resolvedActiveIdx
                            } else {
                                routeSMeters >= sector.endMeters
                            },
                            activeSectorTimerS = activeSectorTimerS,
                            activeSectorVam = activeSectorVam,
                            activeSectorAvgPowerW = activeSectorAvgPowerW,
                            activeSectorAvgHrBpm = activeSectorAvgHrBpm,
                            activeSectorAvgCadenceRpm = activeSectorAvgCadenceRpm,
                            saved = completedSectorMetrics[sector.index]
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun SectorRailItemRow(
    sector: SectorSplitItem,
    isActive: Boolean,
    isCompleted: Boolean,
    activeSectorTimerS: Double,
    activeSectorVam: Double,
    activeSectorAvgPowerW: Double?,
    activeSectorAvgHrBpm: Double?,
    activeSectorAvgCadenceRpm: Double?,
    saved: CompletedSectorMetrics?
) {
    val accentColor = when {
        isActive -> CycleStopCockpitColors.gold
        isCompleted -> CycleStopCockpitColors.green
        else -> CycleStopCockpitColors.muted
    }
    val statusLabel = when {
        isActive -> "进行中"
        isCompleted -> "已完成"
        else -> "待进入"
    }
    Column(modifier = Modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .background(
                    if (isActive) RAIL_GOLD_BG else Color.Transparent,
                    RoundedCornerShape(CycleStopRadii.xs)
                )
                .padding(horizontal = 6.dp, vertical = 5.dp),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Box(
                modifier = Modifier
                    .width(2.5.dp)
                    .height(24.dp)
                    .clip(RoundedCornerShape(2.dp))
                    .background(accentColor)
            )
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Row(
                        modifier = Modifier.weight(1f),
                        horizontalArrangement = Arrangement.spacedBy(3.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        if (isCompleted) {
                            WorkbenchIcon(
                                imageVector = WorkbenchIcons.Check,
                                contentDescription = null,
                                tint = CycleStopCockpitColors.green,
                                size = 11.dp
                            )
                        }
                        Text(
                            text = "S${sector.index + 1} ${sector.name}",
                            color = if (isActive) CycleStopCockpitColors.gold else CycleStopCockpitColors.ink.copy(alpha = 0.88f),
                            fontSize = 11.sp,
                            fontWeight = if (isActive) FontWeight.Bold else FontWeight.SemiBold,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f, fill = false)
                        )
                    }
                    Text(
                        text = statusLabel,
                        color = accentColor,
                        fontSize = 9.sp,
                        fontWeight = FontWeight.Bold
                    )
                }
                Text(
                    text = String.format(Locale.US, "%.0fm · %.1f%%", sector.distanceMeters, sector.avgGradePct),
                    style = tabularStyle(TextStyle(color = CycleStopCockpitColors.muted, fontSize = 10.sp))
                )
                if (isActive && (activeSectorTimerS > 0.0 || activeSectorAvgPowerW != null)) {
                    val pTxt = activeSectorAvgPowerW?.let { "${it.roundToInt()} W" } ?: "— W"
                    val hTxt = activeSectorAvgHrBpm?.let { "${it.roundToInt()} bpm" } ?: "— bpm"
                    val cTxt = activeSectorAvgCadenceRpm?.let { "${it.roundToInt()} rpm" } ?: "— rpm"
                    RailHeartMetricLine(
                        prefix = "${formatSegmentClock(activeSectorTimerS, decimal = true)} · $pTxt ·",
                        suffix = "$hTxt · $cTxt",
                        color = CycleStopCockpitColors.cyan,
                        fontSizeSp = 9f,
                        iconSizeDp = 9.dp
                    )
                } else if (isCompleted && saved != null) {
                    val tTxt = saved.timerSeconds?.let { formatSegmentClock(it, decimal = true) } ?: "—"
                    val pTxt = saved.avgPowerW?.let { "$it W" } ?: "— W"
                    val hTxt = saved.avgHrBpm?.let { "$it bpm" } ?: "— bpm"
                    val cTxt = saved.avgCadenceRpm?.let { "$it rpm" } ?: "— rpm"
                    RailHeartMetricLine(
                        prefix = "$tTxt · $pTxt ·",
                        suffix = "$hTxt · $cTxt",
                        color = CycleStopCockpitColors.green,
                        fontSizeSp = 9f,
                        iconSizeDp = 9.dp
                    )
                }
            }
        }
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .height(0.8.dp)
                .background(RAIL_THIN_BORDER)
        )
    }
}

@Composable
private fun RailHeartMetricLine(
    prefix: String,
    suffix: String,
    color: Color,
    fontSizeSp: Float,
    iconSizeDp: Dp
) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(3.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(
            text = prefix,
            style = tabularStyle(TextStyle(color = color, fontSize = fontSizeSp.sp, fontWeight = FontWeight.SemiBold)),
            maxLines = 1
        )
        WorkbenchIcon(
            imageVector = WorkbenchIcons.HeartFilled,
            contentDescription = null,
            tint = RAIL_HEART_COLOR,
            size = iconSizeDp
        )
        Text(
            text = suffix,
            style = tabularStyle(TextStyle(color = color, fontSize = fontSizeSp.sp, fontWeight = FontWeight.SemiBold)),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
    }
}

/**
 * Left-anchored responsive Workout Step rail for Course mode (Diana delta spec v2 Section 3).
 * Exact equal width with `CourseHeaderCapsule` (`236dp` <1080dp, `252dp` >=1080dp), flush right edge,
 * `12dp` radius, `0.8dp rgba(255,255,255,0.10)` thin border, `42–46dp` step rows, pure vector icons.
 */
@Composable
fun CollapsibleWorkoutStepRail(
    steps: List<CatalogWorkoutStep>,
    elapsedS: Double,
    ftpWatts: Int,
    intensityPercent: Int,
    lapLabel: String = "",
    stepRemainingOverrideS: Double? = null,
    completedStepMetrics: Map<Int, CompletedStepMetrics> = emptyMap(),
    initialExpanded: Boolean = false,
    cardWidthDp: Dp = 236.dp,
    modifier: Modifier = Modifier
) {
    if (steps.isEmpty()) return
    var open by remember(initialExpanded) { mutableStateOf(initialExpanded) }
    val stepInfo = remember(steps, elapsedS, lapLabel) {
        resolveActiveWorkoutStep(steps = steps, elapsedS = elapsedS, lapLabel = lapLabel)
    }
    val currentRemainingS = stepRemainingOverrideS ?: stepInfo.stepRemainingS
    val safeFtp = ftpWatts.coerceAtLeast(80)
    val scale = intensityPercent.coerceIn(50, 150) / 100.0

    fun formatStepTarget(step: CatalogWorkoutStep): String {
        val ratio = step.rampEndFraction ?: step.targetPowerFraction
        val isFree = step.modePreset.equals("free_ride", ignoreCase = true) || ratio <= 0.0
        return if (isFree) {
            "自由骑"
        } else if (step.rampStartFraction != null && step.rampEndFraction != null && step.rampStartFraction != step.rampEndFraction) {
            "${(safeFtp * step.rampStartFraction * scale).roundToInt()}–${(safeFtp * step.rampEndFraction * scale).roundToInt()}W"
        } else {
            "${(safeFtp * ratio * scale).roundToInt()} W"
        }
    }

    val nextStep = steps.getOrNull(stepInfo.index + 1)
    val nextPreviewText = if (nextStep != null) {
        val nextName = resolveSemanticStepName(nextStep, stepInfo.index + 1, scale)
        "下一段：$nextName · ${formatRideDuration(nextStep.durationSeconds.toDouble())} · ${formatStepTarget(nextStep)}"
    } else {
        "当前最终段 · 剩余 ${formatRideDuration(currentRemainingS)}"
    }

    Surface(
        color = CycleStopCockpitColors.glassStrong,
        shape = RoundedCornerShape(12.dp),
        border = BorderStroke(0.8.dp, RAIL_THIN_BORDER),
        modifier = modifier.width(cardWidthDp)
    ) {
        Column(modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp)) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 48.dp)
                    .clickable { open = !open },
                verticalArrangement = Arrangement.Center
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        WorkbenchIcon(
                            imageVector = if (open) WorkbenchIcons.ChevronDown else WorkbenchIcons.ChevronRight,
                            contentDescription = null,
                            tint = CycleStopCockpitColors.ink,
                            size = 13.dp
                        )
                        Text(
                            text = "阶段队列",
                            color = CycleStopCockpitColors.ink,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.Bold
                        )
                    }
                    Text(
                        text = "${stepInfo.index}/${steps.size}",
                        style = tabularStyle(
                            TextStyle(
                                color = CycleStopCockpitColors.gold,
                                fontSize = 11.sp,
                                fontWeight = FontWeight.Bold
                            )
                        )
                    )
                }
                if (!open) {
                    Text(
                        text = nextPreviewText,
                        style = tabularStyle(
                            TextStyle(
                                color = CycleStopCockpitColors.muted,
                                fontSize = 10.sp,
                                fontWeight = FontWeight.Medium
                            )
                        ),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
            }

            if (open) {
                Spacer(modifier = Modifier.height(4.dp))
                Column(
                    modifier = Modifier
                        .heightIn(max = 216.dp)
                        .verticalScroll(rememberScrollState()),
                    verticalArrangement = Arrangement.spacedBy(5.dp)
                ) {
                    steps.forEachIndexed { idx, step ->
                        val isActive = idx == stepInfo.index
                        val isDone = idx < stepInfo.index
                        val ratio = step.rampEndFraction ?: step.targetPowerFraction
                        val isFree = step.modePreset.equals("free_ride", ignoreCase = true) || ratio <= 0.0
                        val dotColor = if (isFree) CycleStopCockpitColors.cyan else CycleStopZones.zoneColorForFtpRatio(ratio * scale)
                        val saved = completedStepMetrics[idx]
                        val wattsLabel = if (isDone && saved?.avgPowerW != null) {
                            "${saved.avgPowerW} W"
                        } else {
                            formatStepTarget(step)
                        }
                        val timeText = formatRideDuration(if (isActive) currentRemainingS else step.durationSeconds.toDouble())
                        WorkoutStepRailItemRow(
                            stepName = resolveSemanticStepName(step, idx, scale),
                            isActive = isActive,
                            isDone = isDone,
                            dotColor = dotColor,
                            timeText = timeText,
                            wattsLabel = wattsLabel,
                            saved = saved
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun WorkoutStepRailItemRow(
    stepName: String,
    isActive: Boolean,
    isDone: Boolean,
    dotColor: Color,
    timeText: String,
    wattsLabel: String,
    saved: CompletedStepMetrics?
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 42.dp)
            .background(
                if (isActive) RAIL_GOLD_BG else Color.White.copy(alpha = 0.03f),
                RoundedCornerShape(8.dp)
            )
            .border(
                width = if (isActive) 1.dp else 0.8.dp,
                color = when {
                    isActive -> RAIL_GOLD_BORDER
                    isDone -> RAIL_DONE_BORDER
                    else -> Color.Transparent
                },
                shape = RoundedCornerShape(8.dp)
            )
            .padding(horizontal = 10.dp, vertical = 7.dp),
        horizontalArrangement = Arrangement.spacedBy(7.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        if (isDone) {
            WorkbenchIcon(
                imageVector = WorkbenchIcons.Check,
                contentDescription = null,
                tint = CycleStopCockpitColors.green,
                size = 12.dp
            )
        } else {
            Box(
                modifier = Modifier
                    .size(7.dp)
                    .background(dotColor, CircleShape)
            )
        }
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
                text = stepName,
                color = if (isActive) CycleStopCockpitColors.gold else if (isDone) CycleStopCockpitColors.ink.copy(alpha = 0.82f) else CycleStopCockpitColors.ink,
                fontSize = 11.sp,
                fontWeight = if (isActive) FontWeight.Bold else FontWeight.Medium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            if (isDone && saved != null) {
                val hrTxt = saved.avgHrBpm?.toString() ?: "—"
                val cadTxt = saved.avgCadenceRpm?.let { "${it}rpm" } ?: "—rpm"
                RailHeartMetricLine(
                    prefix = "$timeText · $wattsLabel ·",
                    suffix = "$hrTxt · $cadTxt",
                    color = CycleStopCockpitColors.muted,
                    fontSizeSp = 10f,
                    iconSizeDp = 10.dp
                )
            } else {
                Text(
                    text = "$timeText · $wattsLabel",
                    style = tabularStyle(
                        TextStyle(
                            color = if (isActive) CycleStopCockpitColors.gold else CycleStopCockpitColors.muted,
                            fontSize = 10.sp,
                            fontWeight = if (isActive) FontWeight.Bold else FontWeight.Normal
                        )
                    ),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
        }
    }
}

/**
 * 1:1 Compose port of Desktop `endHold.ts` (`END_HOLD_MS = 2000ms`).
 * Requires a continuous 2-second press within button bounds to prevent wet-hand accidental stops.
 * Crimson `#E03A2D` fill bar per Diana D1 & D4; pure vector StopSquare + single-line non-clipping text.
 */
@Composable
fun HoldToEndButton(
    onEndConfirmed: () -> Unit,
    enabled: Boolean = true,
    compactWidth: Boolean = false,
    holdDurationMs: Long = END_HOLD_DURATION_MS,
    modifier: Modifier = Modifier
) {
    val currentOnEnd by rememberUpdatedState(onEndConfirmed)
    val currentEnabled by rememberUpdatedState(enabled)
    var holdProgress by remember { mutableFloatStateOf(0f) }
    var isHolding by remember { mutableStateOf(false) }

    val shape = RoundedCornerShape(CycleStopRadii.md)

    Box(
        modifier = modifier
            .heightIn(min = 48.dp)
            .widthIn(min = if (compactWidth) 114.dp else 128.dp)
            .pointerInput(holdDurationMs) {
                coroutineScope {
                    awaitEachGesture {
                        val down = awaitFirstDown(requireUnconsumed = false)
                        if (!currentEnabled) return@awaitEachGesture
                        down.consume()

                        val startNs = System.nanoTime()
                        var completed = false
                        isHolding = true
                        holdProgress = 0.02f

                        val ticker = launch {
                            while (isHolding && !completed) {
                                val elapsedMs = (System.nanoTime() - startNs) / 1_000_000L
                                val frac = (elapsedMs.toFloat() / holdDurationMs.coerceAtLeast(100L).toFloat()).coerceIn(0f, 1f)
                                holdProgress = frac
                                if (elapsedMs >= holdDurationMs) {
                                    completed = true
                                    isHolding = false
                                    holdProgress = 0f
                                    currentOnEnd()
                                    break
                                }
                                delay(16L)
                            }
                        }

                        try {
                            while (isHolding && !completed) {
                                val event = awaitPointerEvent(PointerEventPass.Main)
                                val change = event.changes.firstOrNull { it.id == down.id }
                                if (change == null || !change.pressed) {
                                    break
                                }
                                val pos = change.position
                                val outOfBounds = pos.x < 0f || pos.y < 0f ||
                                    pos.x > size.width.toFloat() || pos.y > size.height.toFloat()
                                if (outOfBounds) {
                                    break
                                }
                            }
                        } finally {
                            isHolding = false
                            ticker.cancel()
                            if (!completed) {
                                holdProgress = 0f
                            }
                        }
                    }
                }
            }
            .padding(vertical = 4.dp),
        contentAlignment = Alignment.Center
    ) {
        Box(
            modifier = Modifier
                .height(40.dp)
                .widthIn(min = if (compactWidth) 114.dp else 128.dp)
                .clip(shape)
                .background(CycleStopCockpitColors.dangerSoft)
                .drawBehind {
                    if (holdProgress > 0f) {
                        drawRect(
                            color = CycleStopCockpitColors.red,
                            size = Size(
                                width = size.width * holdProgress.coerceIn(0f, 1f),
                                height = size.height
                            )
                        )
                    }
                }
                .border(
                    width = 1.dp,
                    color = if (isHolding) CycleStopCockpitColors.red else CycleStopCockpitColors.red.copy(alpha = 0.65f),
                    shape = shape
                ),
            contentAlignment = Alignment.Center
        ) {
            Row(
                modifier = Modifier.padding(
                    horizontal = if (compactWidth) 10.dp else 14.dp
                ),
                horizontalArrangement = Arrangement.spacedBy(5.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                WorkbenchIcon(
                    imageVector = WorkbenchIcons.StopSquare,
                    contentDescription = null,
                    tint = Color.White,
                    size = 11.dp
                )
                Text(
                    text = if (isHolding) "继续按住…" else "按住 2 秒结束",
                    color = Color.White,
                    fontSize = if (compactWidth) 11.sp else 12.sp,
                    fontWeight = FontWeight.ExtraBold,
                    maxLines = 1,
                    softWrap = false
                )
            }
        }
    }
}

internal data class ResolvedWorkoutStep(
    val index: Int,
    val stepRemainingS: Double
)

private val ENGINE_STEP_LABEL_RE = Regex("步骤\\s*(\\d+)\\s*/\\s*(\\d+)")

internal fun resolveActiveWorkoutStep(
    steps: List<CatalogWorkoutStep>,
    elapsedS: Double,
    lapLabel: String = ""
): ResolvedWorkoutStep {
    if (steps.isEmpty()) return ResolvedWorkoutStep(0, 0.0)
    val match = ENGINE_STEP_LABEL_RE.find(lapLabel)
    if (match != null) {
        val parsedOneBased = match.groupValues[1].toIntOrNull()
        if (parsedOneBased != null && parsedOneBased in 1..steps.size) {
            val idx = parsedOneBased - 1
            var accBefore = 0.0
            for (j in 0 until idx) {
                accBefore += steps[j].durationSeconds.coerceAtLeast(1).toDouble()
            }
            val dur = steps[idx].durationSeconds.coerceAtLeast(1).toDouble()
            val rem = (accBefore + dur - elapsedS).coerceIn(0.0, dur)
            return ResolvedWorkoutStep(idx, rem)
        }
    }
    var acc = 0.0
    for (i in steps.indices) {
        val dur = steps[i].durationSeconds.coerceAtLeast(1).toDouble()
        if (elapsedS < acc + dur) {
            return ResolvedWorkoutStep(i, (acc + dur - elapsedS).coerceAtLeast(0.0))
        }
        acc += dur
    }
    return ResolvedWorkoutStep(steps.lastIndex, 0.0)
}
