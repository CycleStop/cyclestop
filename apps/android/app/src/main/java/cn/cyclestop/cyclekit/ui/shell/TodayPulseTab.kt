package cn.cyclestop.cyclekit.ui.shell

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import cn.cyclestop.cyclekit.catalog.TodayStatusSnapshot
import cn.cyclestop.cyclekit.catalog.WellnessBaselineMetric
import cn.cyclestop.cyclekit.ui.components.WorkbenchIcon
import cn.cyclestop.cyclekit.ui.components.WorkbenchIcons
import cn.cyclestop.cyclekit.ui.theme.CycleStopRadii
import cn.cyclestop.cyclekit.ui.theme.CycleStopTheme
import cn.cyclestop.cyclekit.ui.theme.CycleStopTypography
import cn.cyclestop.cyclekit.ui.theme.tabularStyle
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

internal fun formatSleepDurationZh(seconds: Int?): String {
    if (seconds == null || seconds <= 0) return "—"
    val totalMin = seconds / 60
    val h = totalMin / 60
    val m = totalMin % 60
    return "${h}h${String.format(Locale.US, "%02d", m)}m"
}

internal fun formatMonthDayLabel(dayIso: String?): String {
    val date = runCatching { if (!dayIso.isNullOrBlank()) LocalDate.parse(dayIso) else LocalDate.now() }
        .getOrElse { LocalDate.now() }
    return date.format(DateTimeFormatter.ofPattern("MM/dd", Locale.US))
}

internal fun formatCacheTimestampLabel(epochMs: Long): String {
    if (epochMs <= 0L) return "离线缓存"
    return runCatching {
        val dt = Instant.ofEpochMilli(epochMs).atZone(ZoneId.systemDefault())
        "缓存于 ${dt.format(DateTimeFormatter.ofPattern("MM-dd HH:mm", Locale.US))}"
    }.getOrDefault("离线缓存")
}

/**
 * Top Sheet Tab 1: Full-field Today Pulse card (fitness / fatigue / form balance, absolute/% unit switch,
 * 60-day HRV & RHR micro-rulers with 7d diamond markers, sleep/weight, and recovery guidance).
 *
 * Strictly uses Chinese `负荷 <数值>` copy for all load readouts.
 */
@Composable
fun TodayPulseTabContent(
    snapshot: TodayStatusSnapshot?,
    isAuthenticated: Boolean,
    isOnline: Boolean,
    isRefreshing: Boolean,
    effectiveFtpWatts: Int,
    effectiveRiderWeightKg: Double,
    onRefresh: () -> Unit,
    onSignIn: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val cs = CycleStopTheme.colors
    var showPercentUnit by rememberSaveable { mutableStateOf(false) }

    Column(
        modifier = modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        if (!isAuthenticated && snapshot == null) {
            // Unauthenticated guest fallback card
            Surface(
                color = cs.bg,
                shape = RoundedCornerShape(CycleStopRadii.lg),
                border = BorderStroke(1.dp, cs.border),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(
                    modifier = Modifier.padding(18.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Box(
                            modifier = Modifier
                                .size(8.dp)
                                .background(cs.off, CircleShape),
                        )
                        Text(
                            text = "离线模式 · 本机体能基线",
                            color = cs.ink,
                            fontSize = 15.sp,
                            fontWeight = FontWeight.ExtraBold,
                        )
                    }
                    Text(
                        text = "当前使用本机基准 FTP $effectiveFtpWatts W · 体重 ${String.format(Locale.US, "%.1f", effectiveRiderWeightKg)} kg。登录 CycleStop 账号后即可同步云端健康、疲劳、状态平衡与 60 日 HRV/静息心率恢复区间。",
                        color = cs.ink2,
                        fontSize = 12.5.sp,
                        lineHeight = 19.sp,
                    )
                    Button(
                        onClick = onSignIn,
                        colors = ButtonDefaults.buttonColors(
                            containerColor = cs.red,
                            contentColor = cs.redInk,
                        ),
                        shape = RoundedCornerShape(CycleStopRadii.md),
                        modifier = Modifier.heightIn(min = 44.dp),
                    ) {
                        WorkbenchIcon(WorkbenchIcons.LogIn, tint = cs.redInk, size = 15.dp)
                        Spacer(Modifier.width(6.dp))
                        Text("登录同步今日状态", fontWeight = FontWeight.Bold)
                    }
                }
            }
            return
        }

        val dayLabel = formatMonthDayLabel(snapshot?.dayIso)
        val statusLabel = snapshot?.statusLabel ?: if (isOnline) "积累基线" else "离线模式"
        val statusTone = snapshot?.statusTone ?: "neutral"
        val statusDotColor = when (statusTone) {
            "ok" -> cs.okDot
            "warn" -> cs.warnDot
            else -> cs.off
        }
        val statusBgColor = when (statusTone) {
            "ok" -> cs.okSoft
            "warn" -> cs.warnSoft
            else -> cs.subtle
        }
        val statusTextColor = when (statusTone) {
            "ok" -> cs.ok
            "warn" -> cs.warn
            else -> cs.ink2
        }

        // Row 1: Date + Cache note + Absolute | % Unit Toggle + Refresh
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(7.dp),
            ) {
                Box(
                    modifier = Modifier
                        .size(8.dp)
                        .background(statusDotColor, CircleShape),
                )
                Text(
                    text = "今日 · $dayLabel",
                    style = tabularStyle(TextStyle(color = cs.ink, fontSize = 13.5.sp, fontWeight = FontWeight.Bold)),
                )
                if (snapshot?.fromOfflineCache == true || !isOnline) {
                    Surface(
                        color = cs.subtle,
                        shape = RoundedCornerShape(CycleStopRadii.pill),
                    ) {
                        Text(
                            text = if (!isOnline) "离线缓存" else formatCacheTimestampLabel(snapshot?.syncedAtEpochMs ?: 0L),
                            color = cs.ink3,
                            fontSize = 10.sp,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp),
                        )
                    }
                }
            }

            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                // Absolute | % unit toggle
                Surface(
                    color = cs.subtle,
                    shape = RoundedCornerShape(CycleStopRadii.sm),
                    border = BorderStroke(1.dp, cs.border),
                ) {
                    Row(modifier = Modifier.padding(2.dp)) {
                        UnitSegmentChip(
                            label = "绝对值",
                            selected = !showPercentUnit,
                            onClick = { showPercentUnit = false },
                        )
                        UnitSegmentChip(
                            label = "%",
                            selected = showPercentUnit,
                            onClick = { showPercentUnit = true },
                        )
                    }
                }
                OutlinedButton(
                    onClick = onRefresh,
                    enabled = !isRefreshing && isOnline,
                    shape = RoundedCornerShape(CycleStopRadii.sm),
                    modifier = Modifier.heightIn(min = 34.dp),
                ) {
                    WorkbenchIcon(WorkbenchIcons.Refresh, size = 13.dp, tint = cs.ink2)
                    Spacer(Modifier.width(4.dp))
                    Text(
                        text = if (isRefreshing) "刷新中" else "刷新",
                        fontSize = 11.5.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = cs.ink,
                    )
                }
            }
        }

        // Row 2: Main Form Balance Hero Value + Status Badge
        Surface(
            color = cs.bg,
            shape = RoundedCornerShape(CycleStopRadii.lg),
            border = BorderStroke(1.dp, cs.border),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 12.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Row(
                    verticalAlignment = Alignment.Bottom,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(
                        text = snapshot?.formatTsbValue(asPercent = showPercentUnit) ?: "—",
                        style = CycleStopTypography.metricLarge,
                        color = cs.ink,
                    )
                    Text(
                        text = if (showPercentUnit) "状态平衡相对比例" else "状态平衡指数",
                        color = cs.ink3,
                        fontSize = 11.5.sp,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier.padding(bottom = 4.dp),
                    )
                }
                Surface(
                    color = statusBgColor,
                    shape = RoundedCornerShape(CycleStopRadii.pill),
                ) {
                    Text(
                        text = statusLabel,
                        color = statusTextColor,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.ExtraBold,
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 5.dp),
                    )
                }
            }
        }

        // Row 3: 3-Column Metrics (Fitness / Fatigue / Today Load)
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            PulseMetricCard(
                label = "健康",
                value = snapshot?.ctl?.let { String.format(Locale.US, "%.1f", it) } ?: "—",
                subLabel = "42 日长期体能",
                accentColor = cs.info,
                modifier = Modifier.weight(1f),
            )
            PulseMetricCard(
                label = "疲劳",
                value = snapshot?.atl?.let { String.format(Locale.US, "%.1f", it) } ?: "—",
                subLabel = "7 日短期疲劳",
                accentColor = cs.warn,
                modifier = Modifier.weight(1f),
            )
            val ridden = snapshot?.todayRiddenLoad ?: 0
            val planned = snapshot?.todayPlannedRemainingLoad ?: 0
            PulseMetricCard(
                label = "今日负荷",
                value = "负荷 ${ridden + planned}",
                subLabel = "已骑 $ridden · 待练 $planned",
                accentColor = cs.red,
                modifier = Modifier.weight(1.25f),
            )
        }

        // Row 4: Dual Direct-Scale Micro-Ruler Cards (HRV & Resting HR 60-day range + 7d diamond)
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            WellnessMicroRulerCard(
                title = "HRV",
                unit = "ms",
                metric = snapshot?.hrv ?: WellnessBaselineMetric(),
                higherIsBetter = true,
                modifier = Modifier.weight(1f),
            )
            WellnessMicroRulerCard(
                title = "静息心率",
                unit = "bpm",
                metric = snapshot?.rhr ?: WellnessBaselineMetric(),
                higherIsBetter = false,
                modifier = Modifier.weight(1f),
            )
        }

        // Row 5: Sleep & Weight compact strip
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Surface(
                color = cs.bg,
                shape = RoundedCornerShape(CycleStopRadii.md),
                border = BorderStroke(1.dp, cs.border),
                modifier = Modifier.weight(1f),
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 12.dp, vertical = 10.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text("睡眠", color = cs.ink3, fontSize = 11.sp, fontWeight = FontWeight.Bold)
                        Text(
                            text = formatSleepDurationZh(snapshot?.sleepTodaySeconds),
                            style = CycleStopTypography.metricMedium,
                            color = cs.ink,
                        )
                    }
                    Text(
                        text = "7日 ${formatSleepDurationZh(snapshot?.sleep7dAvgSeconds)}",
                        style = CycleStopTypography.metricSmall,
                        color = cs.ink2,
                    )
                }
            }

            val displayWeight = snapshot?.weightKg ?: effectiveRiderWeightKg
            Surface(
                color = cs.bg,
                shape = RoundedCornerShape(CycleStopRadii.md),
                border = BorderStroke(1.dp, cs.border),
                modifier = Modifier.weight(1f),
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 12.dp, vertical = 10.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text("体重", color = cs.ink3, fontSize = 11.sp, fontWeight = FontWeight.Bold)
                        Text(
                            text = String.format(Locale.US, "%.1f kg", displayWeight),
                            style = CycleStopTypography.metricMedium,
                            color = cs.ink,
                        )
                    }
                    Text(
                        text = "FTP $effectiveFtpWatts W",
                        style = CycleStopTypography.metricSmall,
                        color = cs.ink2,
                    )
                }
            }
        }

        // Row 6: Emerald Left-Accent Bar Recovery Advice Card
        Surface(
            color = cs.okSoft.copy(alpha = if (cs.isDark) 0.16f else 0.12f),
            shape = RoundedCornerShape(CycleStopRadii.md),
            border = BorderStroke(1.dp, cs.okDot.copy(alpha = 0.35f)),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 12.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Box(
                    modifier = Modifier
                        .width(3.dp)
                        .height(28.dp)
                        .background(cs.okDot, RoundedCornerShape(2.dp)),
                )
                Text(
                    text = snapshot?.recoveryAdvice ?: "保持规律有氧与恢复节奏，结合体感安排今日强度。",
                    color = cs.ink,
                    fontSize = 12.5.sp,
                    lineHeight = 18.sp,
                )
            }
        }
    }
}

@Composable
private fun UnitSegmentChip(
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
) {
    val cs = CycleStopTheme.colors
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(CycleStopRadii.xs))
            .background(if (selected) cs.card else Color.Transparent)
            .clickable(onClick = onClick)
            .padding(horizontal = 10.dp, vertical = 5.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = label,
            fontSize = 11.sp,
            fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium,
            color = if (selected) cs.ink else cs.ink2,
        )
    }
}

@Composable
private fun PulseMetricCard(
    label: String,
    value: String,
    subLabel: String,
    accentColor: Color,
    modifier: Modifier = Modifier,
) {
    val cs = CycleStopTheme.colors
    Surface(
        color = cs.bg,
        shape = RoundedCornerShape(CycleStopRadii.md),
        border = BorderStroke(1.dp, cs.border),
        modifier = modifier,
    ) {
        Column(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(3.dp),
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(5.dp),
            ) {
                Box(
                    modifier = Modifier
                        .size(6.dp)
                        .background(accentColor, CircleShape),
                )
                Text(
                    text = label,
                    color = cs.ink2,
                    fontSize = 11.sp,
                    fontWeight = FontWeight.Bold,
                )
            }
            Text(
                text = value,
                style = CycleStopTypography.metricMedium,
                color = cs.ink,
            )
            Text(
                text = subLabel,
                style = CycleStopTypography.metricSmall,
                color = cs.ink3,
                fontSize = 10.5.sp,
            )
        }
    }
}

@Composable
private fun WellnessMicroRulerCard(
    title: String,
    unit: String,
    metric: WellnessBaselineMetric,
    higherIsBetter: Boolean,
    modifier: Modifier = Modifier,
) {
    val cs = CycleStopTheme.colors
    val todayText = metric.todayValue?.let {
        if (it % 1.0 == 0.0) "${it.toInt()}" else String.format(Locale.US, "%.1f", it)
    } ?: "—"
    val avg7Text = metric.avg7d?.let { String.format(Locale.US, "%.1f", it) } ?: "—"
    val rangeText = if (metric.normalLow60d != null && metric.normalHigh60d != null) {
        "60日正常 ${metric.normalLow60d.toInt()}–${metric.normalHigh60d.toInt()}"
    } else {
        "60日基线积累中"
    }

    Surface(
        color = cs.bg,
        shape = RoundedCornerShape(CycleStopRadii.md),
        border = BorderStroke(1.dp, cs.border),
        modifier = modifier,
    ) {
        Column(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.Bottom,
            ) {
                Row(
                    verticalAlignment = Alignment.Bottom,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Text(
                        text = title,
                        color = cs.ink2,
                        fontSize = 11.5.sp,
                        fontWeight = FontWeight.Bold,
                    )
                    Text(
                        text = todayText,
                        style = CycleStopTypography.metricMedium,
                        color = cs.ink,
                    )
                    Text(
                        text = unit,
                        color = cs.ink3,
                        fontSize = 10.5.sp,
                        modifier = Modifier.padding(bottom = 2.dp),
                    )
                }
                Text(
                    text = "◆ 7日 $avg7Text",
                    style = CycleStopTypography.metricSmall,
                    color = cs.info,
                    fontSize = 10.5.sp,
                )
            }

            // Direct-scale Canvas micro-ruler with 60-day normal band, 7d diamond, and today dot
            val trackColor = cs.subtleHover
            val normalBandColor = cs.okSoft
            val normalBandBorder = cs.okDot.copy(alpha = 0.45f)
            val diamondColor = cs.info
            val todayDotColor = run {
                val t = metric.todayValue
                val lo = metric.normalLow60d
                val hi = metric.normalHigh60d
                when {
                    t == null || lo == null || hi == null -> cs.ink
                    higherIsBetter && t < lo -> cs.warnDot
                    !higherIsBetter && t > hi -> cs.warnDot
                    else -> cs.okDot
                }
            }

            Canvas(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(18.dp),
            ) {
                val trackY = size.height / 2f
                val trackH = 6.dp.toPx()
                drawRoundRect(
                    color = trackColor,
                    topLeft = Offset(0f, trackY - trackH / 2f),
                    size = Size(size.width, trackH),
                    cornerRadius = CornerRadius(trackH / 2f, trackH / 2f),
                )

                val lo = metric.normalLow60d
                val hi = metric.normalHigh60d
                if (lo != null && hi != null && hi > lo) {
                    val span = hi - lo
                    val scaleMin = lo - span * 0.45
                    val scaleMax = hi + span * 0.45
                    fun normX(v: Double): Float {
                        val frac = ((v - scaleMin) / (scaleMax - scaleMin)).coerceIn(0.04, 0.96)
                        return (frac * size.width).toFloat()
                    }
                    val bandLeft = normX(lo)
                    val bandRight = normX(hi)
                    drawRoundRect(
                        color = normalBandColor,
                        topLeft = Offset(bandLeft, trackY - trackH * 0.85f),
                        size = Size((bandRight - bandLeft).coerceAtLeast(4f), trackH * 1.7f),
                        cornerRadius = CornerRadius(4.dp.toPx(), 4.dp.toPx()),
                    )
                    drawLine(
                        color = normalBandBorder,
                        start = Offset(bandLeft, trackY - trackH * 0.9f),
                        end = Offset(bandLeft, trackY + trackH * 0.9f),
                        strokeWidth = 1.dp.toPx(),
                    )
                    drawLine(
                        color = normalBandBorder,
                        start = Offset(bandRight, trackY - trackH * 0.9f),
                        end = Offset(bandRight, trackY + trackH * 0.9f),
                        strokeWidth = 1.dp.toPx(),
                    )

                    metric.avg7d?.let { avg7 ->
                        val dx = normX(avg7)
                        val r = 4.5.dp.toPx()
                        val diamond = Path().apply {
                            moveTo(dx, trackY - r)
                            lineTo(dx + r, trackY)
                            lineTo(dx, trackY + r)
                            lineTo(dx - r, trackY)
                            close()
                        }
                        drawPath(diamond, color = diamondColor)
                    }

                    metric.todayValue?.let { today ->
                        val tx = normX(today)
                        drawCircle(
                            color = todayDotColor,
                            radius = 4.8.dp.toPx(),
                            center = Offset(tx, trackY),
                        )
                    }
                }
            }

            Text(
                text = rangeText,
                style = CycleStopTypography.metricSmall,
                color = cs.ink3,
                fontSize = 10.sp,
            )
        }
    }
}
