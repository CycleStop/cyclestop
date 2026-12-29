package cn.cyclestop.cyclekit.ui.overlay

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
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
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import cn.cyclestop.cyclekit.ui.components.WorkbenchIcon
import cn.cyclestop.cyclekit.ui.components.WorkbenchIcons
import cn.cyclestop.cyclekit.ui.components.climbProGradeColor
import cn.cyclestop.cyclekit.ui.theme.CycleStopCockpitColors
import cn.cyclestop.cyclekit.ui.theme.CycleStopRadii
import cn.cyclestop.cyclekit.ui.theme.CycleStopZones
import cn.cyclestop.cyclekit.ui.theme.tabularStyle
import kotlinx.coroutines.delay
import java.util.Locale
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.roundToInt

private val OVERLAY_SURFACE_BG = Color(0xEB0D121A)
private val OVERLAY_BUTTON_BG = Color(0xCC161E2B)
private val OVERLAY_BORDER = Color(0x26FFFFFF)
private val OVERLAY_GOLD_BG = Color(0x24FFE39A)
private val OVERLAY_GOLD_BORDER = Color(0x8CFFE39A)
private val OVERLAY_HEART_CORAL = Color(0xFFFF807C)
private val OVERLAY_FREE_COLOR = Color(0xFF76C9C4)

/**
 * Compact, draggable Always-Dark floating bike computer card rendered inside `RideForegroundService`'s
 * `TYPE_APPLICATION_OVERLAY` window (Design v2 `cockpitAlwaysDark` + warm gold `#FFE39A`).
 *
 * - Collapsed: compact horizontal capsule (`336dp` wide) showing active zone stripe, live warm-gold
 *   power, coral-red heart rate, cadence, target/grade, step-remaining/elapsed clock, quick restore
 *   button, and thin 4dp 7-zone progress bar.
 * - Tap capsule body to toggle wet-hand action row: `[−]` `[+]` `[暂停/继续]` `[还原 3D 座舱]`.
 * - Drag anywhere on the top capsule to move freely; snaps smoothly to nearest safe horizontal edge.
 */
@Composable
fun FloatingBikeComputerCard(
    snapshot: FloatingBikeComputerSnapshot,
    onDragDeltaPx: (dx: Float, dy: Float) -> Unit,
    onDragEnd: () -> Unit,
    onStepControlDelta: (deltaPercent: Int) -> Unit,
    onTogglePause: () -> Unit,
    onRestoreCockpit: () -> Unit,
    modifier: Modifier = Modifier
) {
    var expanded by remember { mutableStateOf(false) }
    var interactNonce by remember { mutableIntStateOf(0) }

    LaunchedEffect(expanded, interactNonce, snapshot.isPaused) {
        if (expanded && !snapshot.isPaused) {
            delay(5000L)
            expanded = false
        }
    }

    val safeFtp = snapshot.ftpWatts.coerceAtLeast(80)
    val zoneRatio = when {
        snapshot.powerWatts != null -> snapshot.powerWatts.toDouble() / safeFtp.toDouble()
        snapshot.targetWatts != null && snapshot.targetWatts > 0 -> snapshot.targetWatts.toDouble() / safeFtp.toDouble()
        else -> 0.50
    }
    val activeZoneColor = if (snapshot.isSimMode && snapshot.gradePct != null) {
        climbProGradeColor(snapshot.gradePct)
    } else if (snapshot.powerWatts != null || (snapshot.targetWatts ?: 0) > 0) {
        CycleStopZones.zoneColorForFtpRatio(zoneRatio)
    } else {
        CycleStopCockpitColors.muted
    }

    val targetOrGradeText = if (snapshot.isSimMode) {
        val gStr = snapshot.gradePct?.let { String.format(Locale.US, "%+.1f%%", it) } ?: "—"
        if (snapshot.isFreeRide) "坡度 $gStr · 自由" else "坡度 $gStr · ${snapshot.trainerDifficultyPercent}%"
    } else {
        when {
            snapshot.isFreeRide -> "自由骑"
            snapshot.targetWatts != null && snapshot.targetWatts > 0 ->
                "目标 ${snapshot.targetWatts}W · ${snapshot.intensityPercent}%"
            else -> "强度 ${snapshot.intensityPercent}%"
        }
    }
    val targetOrGradeColor = when {
        snapshot.isSimMode && snapshot.gradePct != null -> climbProGradeColor(snapshot.gradePct)
        snapshot.isFreeRide -> CycleStopCockpitColors.cyan
        else -> CycleStopCockpitColors.gold
    }

    val clockPrimary = if (!snapshot.isSimMode && snapshot.stepRemainingSeconds != null && snapshot.workoutTotalSeconds > 0) {
        "剩余 ${FloatingOverlayBoundsCalculator.formatDurationMmSs(snapshot.stepRemainingSeconds)}"
    } else if (snapshot.isSimMode && snapshot.segmentRemainingMeters != null && snapshot.segmentRemainingMeters > 0.0) {
        "距终 ${ceil(snapshot.segmentRemainingMeters).toInt()}m"
    } else {
        FloatingOverlayBoundsCalculator.formatDurationMmSs(snapshot.elapsedSeconds)
    }
    val clockSecondary = FloatingOverlayBoundsCalculator.formatDurationMmSs(snapshot.elapsedSeconds)

    Surface(
        color = OVERLAY_SURFACE_BG,
        shape = RoundedCornerShape(CycleStopRadii.lg),
        border = BorderStroke(
            width = 1.dp,
            color = if (snapshot.isPaused || expanded) OVERLAY_GOLD_BORDER else OVERLAY_BORDER
        ),
        shadowElevation = 6.dp,
        modifier = modifier.width(340.dp)
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .pointerInput(Unit) {
                    detectDragGestures(
                        onDragEnd = { onDragEnd() },
                        onDragCancel = { onDragEnd() },
                        onDrag = { change, dragAmount ->
                            change.consume()
                            onDragDeltaPx(dragAmount.x, dragAmount.y)
                        }
                    )
                }
        ) {
            // Compact primary readout row (tap to expand/collapse controls)
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable {
                        expanded = !expanded
                        interactNonce += 1
                    }
                    .padding(start = 10.dp, end = 8.dp, top = 8.dp, bottom = 7.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                // Active zone / grade vertical stripe
                Box(
                    modifier = Modifier
                        .width(3.5.dp)
                        .height(38.dp)
                        .clip(RoundedCornerShape(2.dp))
                        .background(activeZoneColor)
                )

                // Power hero (warm gold #FFE39A)
                Column(
                    modifier = Modifier.widthIn(min = 66.dp),
                    verticalArrangement = Arrangement.spacedBy(1.dp)
                ) {
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(2.dp),
                        verticalAlignment = Alignment.Bottom
                    ) {
                        Text(
                            text = snapshot.powerWatts?.toString() ?: "—",
                            style = tabularStyle(
                                TextStyle(
                                    color = if (snapshot.powerWatts != null) CycleStopCockpitColors.gold else CycleStopCockpitColors.muted,
                                    fontSize = 24.sp,
                                    fontWeight = FontWeight.ExtraBold,
                                    lineHeight = 24.sp
                                )
                            ),
                            maxLines = 1
                        )
                        Text(
                            text = "W",
                            color = CycleStopCockpitColors.muted,
                            fontSize = 10.sp,
                            fontWeight = FontWeight.Bold,
                            modifier = Modifier.padding(bottom = 2.dp)
                        )
                    }
                    Text(
                        text = targetOrGradeText,
                        style = tabularStyle(
                            TextStyle(
                                color = targetOrGradeColor,
                                fontSize = 10.sp,
                                fontWeight = FontWeight.SemiBold
                            )
                        ),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }

                // HR + Cadence column
                Column(
                    modifier = Modifier.weight(1f),
                    verticalArrangement = Arrangement.spacedBy(3.dp)
                ) {
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Row(
                            horizontalArrangement = Arrangement.spacedBy(3.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            WorkbenchIcon(
                                imageVector = WorkbenchIcons.HeartFilled,
                                contentDescription = null,
                                tint = OVERLAY_HEART_CORAL.copy(alpha = if (snapshot.heartRateBpm != null) 1f else 0.75f),
                                size = 11.dp
                            )
                            Text(
                                text = snapshot.heartRateBpm?.toString() ?: "—",
                                style = tabularStyle(
                                    TextStyle(
                                        color = if (snapshot.heartRateBpm != null) CycleStopCockpitColors.ink else CycleStopCockpitColors.muted,
                                        fontSize = 13.sp,
                                        fontWeight = FontWeight.Bold
                                    )
                                ),
                                maxLines = 1
                            )
                        }
                        Row(
                            horizontalArrangement = Arrangement.spacedBy(2.dp),
                            verticalAlignment = Alignment.Bottom
                        ) {
                            Text(
                                text = snapshot.cadenceRpm?.toString() ?: "—",
                                style = tabularStyle(
                                    TextStyle(
                                        color = if (snapshot.cadenceRpm != null) CycleStopCockpitColors.ink else CycleStopCockpitColors.muted,
                                        fontSize = 13.sp,
                                        fontWeight = FontWeight.Bold
                                    )
                                ),
                                maxLines = 1
                            )
                            Text(
                                text = "RPM",
                                color = CycleStopCockpitColors.muted,
                                fontSize = 9.sp,
                                fontWeight = FontWeight.SemiBold,
                                modifier = Modifier.padding(bottom = 1.dp)
                            )
                        }
                    }

                    Row(
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            text = if (snapshot.isPaused) "已暂停" else clockPrimary,
                            style = tabularStyle(
                                TextStyle(
                                    color = if (snapshot.isPaused) CycleStopCockpitColors.gold else CycleStopCockpitColors.ink.copy(alpha = 0.90f),
                                    fontSize = 11.sp,
                                    fontWeight = FontWeight.Bold
                                )
                            ),
                            maxLines = 1
                        )
                        if (clockPrimary != clockSecondary) {
                            Text(
                                text = "· $clockSecondary",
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

                // Expand/Collapse chevron + quick Restore 3D button
                Row(
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Box(
                        modifier = Modifier
                            .size(36.dp)
                            .clip(RoundedCornerShape(CycleStopRadii.sm))
                            .background(if (expanded) OVERLAY_GOLD_BG else OVERLAY_BUTTON_BG)
                            .border(
                                1.dp,
                                if (expanded) OVERLAY_GOLD_BORDER else OVERLAY_BORDER,
                                RoundedCornerShape(CycleStopRadii.sm)
                            )
                            .clickable {
                                expanded = !expanded
                                interactNonce += 1
                            },
                        contentAlignment = Alignment.Center
                    ) {
                        WorkbenchIcon(
                            imageVector = if (expanded) WorkbenchIcons.ChevronDown else WorkbenchIcons.Sliders,
                            contentDescription = if (expanded) "收起控制栏" else "展开控制栏",
                            tint = if (expanded) CycleStopCockpitColors.gold else CycleStopCockpitColors.ink,
                            size = 15.dp
                        )
                    }

                    Box(
                        modifier = Modifier
                            .size(36.dp)
                            .clip(RoundedCornerShape(CycleStopRadii.sm))
                            .background(OVERLAY_GOLD_BG)
                            .border(1.dp, OVERLAY_GOLD_BORDER, RoundedCornerShape(CycleStopRadii.sm))
                            .clickable(onClick = onRestoreCockpit),
                        contentAlignment = Alignment.Center
                    ) {
                        WorkbenchIcon(
                            imageVector = WorkbenchIcons.HudStandardView,
                            contentDescription = "还原 3D 座舱",
                            tint = CycleStopCockpitColors.gold,
                            size = 16.dp
                        )
                    }
                }
            }

            // Optional ColorOS fallback status hint if BAL was blocked
            if (!snapshot.statusHint.isNullOrBlank()) {
                Text(
                    text = snapshot.statusHint,
                    color = CycleStopCockpitColors.gold,
                    fontSize = 10.sp,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 2.dp)
                )
            }

            // Expanded wet-hand control row (>= 48dp touch height, 40dp visual capsules)
            if (expanded) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 8.dp, vertical = 2.dp),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    val stepEnabled = snapshot.canAdjustControl && !snapshot.isFreeRide
                    OverlayWetHandButton(
                        label = "−",
                        enabled = stepEnabled,
                        selected = false,
                        modifier = Modifier.width(48.dp),
                        onClick = {
                            interactNonce += 1
                            onStepControlDelta(-5)
                        }
                    )
                    OverlayWetHandButton(
                        label = "+",
                        enabled = stepEnabled,
                        selected = false,
                        modifier = Modifier.width(48.dp),
                        onClick = {
                            interactNonce += 1
                            onStepControlDelta(5)
                        }
                    )
                    OverlayWetHandButton(
                        label = if (snapshot.isPaused) "继续" else "暂停",
                        enabled = true,
                        selected = snapshot.isPaused,
                        modifier = Modifier.weight(1f),
                        onClick = {
                            interactNonce += 1
                            onTogglePause()
                        }
                    )
                    OverlayWetHandButton(
                        label = "还原 3D 座舱",
                        enabled = true,
                        selected = true,
                        modifier = Modifier.weight(1.35f),
                        onClick = onRestoreCockpit
                    )
                }
            }

            // Bottom thin 4dp 7-zone progress strip
            FloatingOverlayProgressStrip(
                snapshot = snapshot,
                activeColor = activeZoneColor,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 10.dp)
                    .padding(top = 2.dp, bottom = 7.dp)
            )
        }
    }
}

@Composable
private fun OverlayWetHandButton(
    label: String,
    enabled: Boolean,
    selected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    val shape = RoundedCornerShape(CycleStopRadii.sm)
    Box(
        modifier = modifier
            .heightIn(min = 48.dp)
            .clickable(enabled = enabled, onClick = onClick)
            .padding(vertical = 4.dp),
        contentAlignment = Alignment.Center
    ) {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .height(40.dp)
                .clip(shape)
                .background(if (selected) OVERLAY_GOLD_BG else OVERLAY_BUTTON_BG)
                .border(
                    width = 1.dp,
                    color = when {
                        !enabled -> OVERLAY_BORDER.copy(alpha = 0.4f)
                        selected -> OVERLAY_GOLD_BORDER
                        else -> OVERLAY_BORDER
                    },
                    shape = shape
                )
                .padding(horizontal = 6.dp),
            contentAlignment = Alignment.Center
        ) {
            Text(
                text = label,
                color = when {
                    !enabled -> CycleStopCockpitColors.muted.copy(alpha = 0.45f)
                    selected -> CycleStopCockpitColors.gold
                    else -> CycleStopCockpitColors.ink
                },
                fontSize = 12.sp,
                fontWeight = FontWeight.Bold,
                maxLines = 1,
                softWrap = false
            )
        }
    }
}

@Composable
private fun FloatingOverlayProgressStrip(
    snapshot: FloatingBikeComputerSnapshot,
    activeColor: Color,
    modifier: Modifier = Modifier
) {
    val intensityScale = snapshot.intensityPercent.coerceIn(50, 150) / 100.0
    Canvas(modifier = modifier.height(4.dp)) {
        val w = size.width
        val h = size.height
        if (w <= 2f || h <= 1f) return@Canvas
        val r = CornerRadius(h / 2f)

        drawRoundRect(
            color = Color.White.copy(alpha = 0.12f),
            size = Size(w, h),
            cornerRadius = r
        )

        if (!snapshot.isSimMode && snapshot.workoutSteps.isNotEmpty() && snapshot.workoutTotalSeconds > 0) {
            val totalDur = snapshot.workoutSteps.sumOf { max(1, it.durationSeconds) }.toFloat().coerceAtLeast(1f)
            val gap = 1.5.dp.toPx()
            var acc = 0f
            snapshot.workoutSteps.forEach { step ->
                val dur = max(1, step.durationSeconds).toFloat()
                val x = (acc / totalDur) * w
                val segW = ((dur / totalDur) * w - gap).coerceAtLeast(1f)
                val isFree = step.startFtpRatio == null && step.endFtpRatio == null
                val ratio = max(step.startFtpRatio ?: 0.0, step.endFtpRatio ?: 0.0) * intensityScale
                val col = if (isFree) OVERLAY_FREE_COLOR else CycleStopZones.zoneColorForFtpRatio(ratio)
                drawRoundRect(
                    color = col.copy(alpha = 0.86f),
                    topLeft = Offset(x, 0f),
                    size = Size(segW, h),
                    cornerRadius = CornerRadius(1.5.dp.toPx())
                )
                acc += dur
            }
            val progress = (snapshot.timelineSeconds / snapshot.workoutTotalSeconds.toDouble())
                .toFloat()
                .coerceIn(0f, 1f)
            val px = (progress * w).coerceIn(2.dp.toPx(), (w - 2.dp.toPx()).coerceAtLeast(2.dp.toPx()))
            drawLine(
                color = CycleStopCockpitColors.gold,
                start = Offset(px, -1.dp.toPx()),
                end = Offset(px, h + 1.dp.toPx()),
                strokeWidth = 2.dp.toPx()
            )
        } else {
            val frac = snapshot.segmentProgressFraction.coerceIn(0f, 1f)
            if (frac > 0.005f) {
                drawRoundRect(
                    color = activeColor,
                    size = Size(w * frac, h),
                    cornerRadius = r
                )
            }
        }
    }
}
