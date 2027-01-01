package cn.cyclestop.cyclekit.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import cn.cyclestop.cyclekit.ui.theme.CycleStopCockpitColors
import cn.cyclestop.cyclekit.ui.theme.CycleStopRadii
import cn.cyclestop.cyclekit.ui.theme.CycleStopTheme
import cn.cyclestop.cyclekit.viewport.AtmosphereAccentTone
import cn.cyclestop.cyclekit.viewport.AtmosphereIconId
import cn.cyclestop.cyclekit.viewport.SceneAtmosphereQualityHints
import cn.cyclestop.cyclekit.viewport.SceneWeatherOption
import cn.cyclestop.cyclekit.viewport.WorldWeatherSpec

enum class SceneAtmospherePickerVariant {
    COMPACT,
    COCKPIT_PILL,
    READONLY_BADGE,
}

object SceneAtmosphereTonePalette {
    fun accentColor(tone: AtmosphereAccentTone, isDark: Boolean, cockpit: Boolean = false): Color {
        if (cockpit) {
            return when (tone) {
                AtmosphereAccentTone.AMBER -> Color(0xFFFFE39A)
                AtmosphereAccentTone.JADE -> Color(0xFF34D399)
                AtmosphereAccentTone.SKY -> Color(0xFF65E9E1)
                AtmosphereAccentTone.SLATE -> Color(0xFF98A4B8)
            }
        }
        if (isDark) {
            return when (tone) {
                AtmosphereAccentTone.AMBER -> Color(0xFFFBBF24)
                AtmosphereAccentTone.JADE -> Color(0xFF4ADE80)
                AtmosphereAccentTone.SKY -> Color(0xFF60A5FA)
                AtmosphereAccentTone.SLATE -> Color(0xFFA3ACBC)
            }
        }
        return when (tone) {
            AtmosphereAccentTone.AMBER -> Color(0xFFC26B06)
            AtmosphereAccentTone.JADE -> Color(0xFF15803D)
            AtmosphereAccentTone.SKY -> Color(0xFF1D6FA8)
            AtmosphereAccentTone.SLATE -> Color(0xFF5A6270)
        }
    }

    fun posterMoodVeil(option: SceneWeatherOption): Brush = when {
        option.id == "winter" -> Brush.linearGradient(
            listOf(Color(0x5238BDF8), Color(0x2E1D4ED8), Color(0x8F0C182C)),
        )
        option.id == "after" -> Brush.linearGradient(
            listOf(Color(0x3D34D399), Color(0x1F10B981), Color(0x7A0F1816)),
        )
        option.accentTone == AtmosphereAccentTone.SLATE -> Brush.linearGradient(
            listOf(Color(0x4D64748B), Color(0x2E334155), Color(0x8F0F172A)),
        )
        option.accentTone == AtmosphereAccentTone.AMBER -> Brush.linearGradient(
            listOf(Color(0x24FBBF24), Color(0x14000000), Color(0x70000000)),
        )
        else -> Brush.linearGradient(
            listOf(Color(0x2434D399), Color(0x14000000), Color(0x6B000000)),
        )
    }
}

/**
 * Pure vector 16dp line icon (1.6dp stroke, round caps, 0 Emoji).
 */
@Composable
fun AtmosphereVectorIcon(
    iconId: AtmosphereIconId,
    tint: Color,
    size: Dp = 15.dp,
    modifier: Modifier = Modifier,
) {
    Canvas(modifier = modifier.size(size)) {
        val s = this.size.minDimension / 16f
        val stroke = Stroke(width = 1.6f * s, cap = StrokeCap.Round, join = StrokeJoin.Round)
        fun p(x: Float, y: Float) = Offset(x * s, y * s)

        when (iconId) {
            AtmosphereIconId.SUN -> {
                drawCircle(color = tint, radius = 3f * s, center = p(8f, 8f), style = stroke)
                listOf(
                    p(8f, 1.8f) to p(8f, 3.3f),
                    p(8f, 12.7f) to p(8f, 14.2f),
                    p(1.8f, 8f) to p(3.3f, 8f),
                    p(12.7f, 8f) to p(14.2f, 8f),
                    p(3.6f, 3.6f) to p(4.7f, 4.7f),
                    p(11.3f, 11.3f) to p(12.4f, 12.4f),
                    p(12.4f, 3.6f) to p(11.3f, 4.7f),
                    p(4.7f, 11.3f) to p(3.6f, 12.4f),
                ).forEach { (a, b) -> drawLine(tint, a, b, strokeWidth = 1.6f * s, cap = StrokeCap.Round) }
            }
            AtmosphereIconId.SUN_CLOUD_RAIN -> {
                drawRoundRect(
                    color = tint,
                    topLeft = p(3f, 6.2f),
                    size = Size(10f * s, 4.8f * s),
                    cornerRadius = CornerRadius(2.4f * s, 2.4f * s),
                    style = stroke,
                )
                drawLine(tint, p(6.2f, 12.6f), p(5.6f, 14.3f), strokeWidth = 1.6f * s, cap = StrokeCap.Round)
                drawLine(tint, p(9.8f, 12.6f), p(9.2f, 14.3f), strokeWidth = 1.6f * s, cap = StrokeCap.Round)
                drawLine(tint, p(6f, 3.2f), p(6f, 4.6f), strokeWidth = 1.6f * s, cap = StrokeCap.Round)
                drawLine(tint, p(10f, 3.6f), p(11.1f, 4.6f), strokeWidth = 1.6f * s, cap = StrokeCap.Round)
            }
            AtmosphereIconId.RAIN_SHOWER -> {
                drawRoundRect(
                    color = tint,
                    topLeft = p(2.8f, 4.8f),
                    size = Size(10.4f * s, 5.0f * s),
                    cornerRadius = CornerRadius(2.5f * s, 2.5f * s),
                    style = stroke,
                )
                drawLine(tint, p(5.5f, 11.8f), p(4.7f, 14.2f), strokeWidth = 1.6f * s, cap = StrokeCap.Round)
                drawLine(tint, p(8.4f, 11.8f), p(7.6f, 14.2f), strokeWidth = 1.6f * s, cap = StrokeCap.Round)
                drawLine(tint, p(11.3f, 11.8f), p(10.5f, 14.2f), strokeWidth = 1.6f * s, cap = StrokeCap.Round)
            }
            AtmosphereIconId.SPROUT -> {
                val path = Path().apply {
                    moveTo(8f * s, 14f * s)
                    lineTo(8f * s, 6.8f * s)
                    moveTo(8f * s, 9.2f * s)
                    quadraticTo(3.6f * s, 8.8f * s, 3.2f * s, 4.6f * s)
                    quadraticTo(7.0f * s, 4.4f * s, 8f * s, 7.6f * s)
                    quadraticTo(12.4f * s, 7.2f * s, 12.8f * s, 3.2f * s)
                    quadraticTo(9.0f * s, 3.0f * s, 8f * s, 6.0f * s)
                }
                drawPath(path, color = tint, style = stroke)
            }
            AtmosphereIconId.SNOWFLAKE -> {
                drawLine(tint, p(8f, 1.8f), p(8f, 14.2f), strokeWidth = 1.6f * s, cap = StrokeCap.Round)
                drawLine(tint, p(2.6f, 4.9f), p(13.4f, 11.1f), strokeWidth = 1.6f * s, cap = StrokeCap.Round)
                drawLine(tint, p(13.4f, 4.9f), p(2.6f, 11.1f), strokeWidth = 1.6f * s, cap = StrokeCap.Round)
                drawLine(tint, p(6.6f, 3.0f), p(8f, 4.3f), strokeWidth = 1.5f * s, cap = StrokeCap.Round)
                drawLine(tint, p(9.4f, 3.0f), p(8f, 4.3f), strokeWidth = 1.5f * s, cap = StrokeCap.Round)
                drawLine(tint, p(6.6f, 13.0f), p(8f, 11.7f), strokeWidth = 1.5f * s, cap = StrokeCap.Round)
                drawLine(tint, p(9.4f, 13.0f), p(8f, 11.7f), strokeWidth = 1.5f * s, cap = StrokeCap.Round)
            }
            AtmosphereIconId.SUNRISE, AtmosphereIconId.SUNSET -> {
                drawLine(tint, p(2f, 12.2f), p(14f, 12.2f), strokeWidth = 1.6f * s, cap = StrokeCap.Round)
                drawArc(
                    color = tint,
                    startAngle = 180f,
                    sweepAngle = 180f,
                    useCenter = false,
                    topLeft = p(4.4f, 8.6f),
                    size = Size(7.2f * s, 7.2f * s),
                    style = stroke,
                )
                drawLine(tint, p(8f, 3.2f), p(8f, 6.4f), strokeWidth = 1.6f * s, cap = StrokeCap.Round)
            }
            AtmosphereIconId.MOON_STARS -> {
                drawArc(
                    color = tint,
                    startAngle = 35f,
                    sweepAngle = 255f,
                    useCenter = false,
                    topLeft = p(3.8f, 3.8f),
                    size = Size(8.8f * s, 8.8f * s),
                    style = stroke,
                )
            }
            AtmosphereIconId.FOG_MIST -> {
                drawLine(tint, p(3f, 6f), p(13f, 6f), strokeWidth = 1.6f * s, cap = StrokeCap.Round)
                drawLine(tint, p(2f, 9f), p(14f, 9f), strokeWidth = 1.6f * s, cap = StrokeCap.Round)
                drawLine(tint, p(4f, 12f), p(12f, 12f), strokeWidth = 1.6f * s, cap = StrokeCap.Round)
            }
        }
    }
}

/**
 * Unique reusable cross-entry `SceneAtmospherePicker` for Android tablets (Jetpack Compose).
 * Strictly enforces >= 48dp touch targets and collapses to 0dp on single-atmosphere worlds.
 */
@Composable
fun SceneAtmospherePicker(
    spec: WorldWeatherSpec?,
    selectedId: String?,
    variant: SceneAtmospherePickerVariant = SceneAtmospherePickerVariant.COMPACT,
    isLowQuality: Boolean = false,
    readOnlySuffix: String? = null,
    showMemoryHint: Boolean = false,
    onSelect: ((SceneWeatherOption) -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    if (spec == null || spec.options.size < 2) return
    val cs = CycleStopTheme.colors
    val isDark = cs.bg.red < 0.3f
    val activeOption = spec.options.firstOrNull { it.id == selectedId }
        ?: spec.options.firstOrNull { it.id == spec.defaultOptionId }
        ?: spec.options.first()

    when (variant) {
        SceneAtmospherePickerVariant.READONLY_BADGE -> {
            val tone = SceneAtmosphereTonePalette.accentColor(activeOption.accentTone, isDark = isDark)
            Surface(
                color = cs.subtle,
                shape = RoundedCornerShape(CycleStopRadii.pill),
                border = BorderStroke(1.dp, tone.copy(alpha = 0.38f)),
                modifier = modifier.height(24.dp),
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 9.dp),
                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    AtmosphereVectorIcon(iconId = activeOption.iconId, tint = tone, size = 13.dp)
                    Text(
                        text = if (readOnlySuffix.isNullOrBlank()) activeOption.labelZh else "${activeOption.labelZh}（$readOnlySuffix）",
                        color = tone,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Bold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }

        SceneAtmospherePickerVariant.COCKPIT_PILL -> {
            Row(
                modifier = modifier,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = spec.dimensionTitleZh,
                    color = CycleStopCockpitColors.muted,
                    fontSize = 11.5.sp,
                    fontWeight = FontWeight.Bold,
                    maxLines = 1,
                )
                Row(
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                    modifier = Modifier
                        .background(Color.White.copy(alpha = 0.06f), RoundedCornerShape(10.dp))
                        .border(1.dp, Color.White.copy(alpha = 0.14f), RoundedCornerShape(10.dp))
                        .padding(2.dp),
                ) {
                    spec.options.forEach { opt ->
                        val selected = opt.id == activeOption.id
                        val gold = Color(0xFFFFE39A)
                        Surface(
                            color = if (selected) gold.copy(alpha = 0.16f) else Color.Transparent,
                            shape = RoundedCornerShape(8.dp),
                            border = if (selected) BorderStroke(1.dp, gold.copy(alpha = 0.56f)) else null,
                            modifier = Modifier
                                .heightIn(min = 48.dp)
                                .clip(RoundedCornerShape(8.dp))
                                .clickable { onSelect?.invoke(opt) },
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 12.dp),
                                horizontalArrangement = Arrangement.spacedBy(5.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                AtmosphereVectorIcon(
                                    iconId = opt.iconId,
                                    tint = if (selected) gold else CycleStopCockpitColors.muted,
                                    size = 15.dp,
                                )
                                Text(
                                    text = opt.labelZh,
                                    color = if (selected) gold else CycleStopCockpitColors.ink,
                                    fontSize = 12.sp,
                                    fontWeight = FontWeight.Bold,
                                    maxLines = 1,
                                )
                            }
                        }
                    }
                }
            }
        }

        SceneAtmospherePickerVariant.COMPACT -> {
            val isScrollable = spec.options.size >= 4
            val hint = SceneAtmosphereQualityHints.resolve(activeOption, isLowQuality)
            Column(
                modifier = modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = spec.dimensionTitleZh,
                        color = cs.ink,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Bold,
                        maxLines = 1,
                    )
                    if (showMemoryHint) {
                        Text(
                            text = "自动记忆偏好",
                            color = cs.ink3,
                            fontSize = 10.5.sp,
                            maxLines = 1,
                        )
                    }
                }

                val trackModifier = Modifier
                    .fillMaxWidth()
                    .background(cs.subtle, RoundedCornerShape(10.dp))
                    .border(1.dp, cs.border, RoundedCornerShape(10.dp))
                    .padding(2.dp)
                    .let { if (isScrollable) it.horizontalScroll(rememberScrollState()) else it }

                Row(
                    modifier = trackModifier,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    spec.options.forEach { opt ->
                        val selected = opt.id == activeOption.id
                        val tone = SceneAtmosphereTonePalette.accentColor(opt.accentTone, isDark = isDark)
                        Surface(
                            color = if (selected) cs.card else Color.Transparent,
                            shape = RoundedCornerShape(8.dp),
                            border = if (selected) BorderStroke(1.dp, cs.borderStrong) else null,
                            shadowElevation = if (selected) 1.dp else 0.dp,
                            modifier = (if (isScrollable) Modifier else Modifier.weight(1f))
                                .heightIn(min = 48.dp)
                                .clip(RoundedCornerShape(8.dp))
                                .clickable {
                                    if (!selected) onSelect?.invoke(opt)
                                },
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                                horizontalArrangement = Arrangement.spacedBy(5.dp, Alignment.CenterHorizontally),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                AtmosphereVectorIcon(
                                    iconId = opt.iconId,
                                    tint = if (selected) tone else cs.ink2,
                                    size = 15.dp,
                                )
                                Text(
                                    text = opt.labelZh,
                                    color = if (selected) cs.ink else cs.ink2,
                                    fontSize = 12.sp,
                                    fontWeight = if (selected) FontWeight.Bold else FontWeight.SemiBold,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                if (!opt.highlightTagZh.isNullOrBlank()) {
                                    Surface(
                                        color = tone.copy(alpha = 0.14f),
                                        shape = RoundedCornerShape(CycleStopRadii.pill),
                                    ) {
                                        Text(
                                            text = opt.highlightTagZh,
                                            color = tone,
                                            fontSize = 9.5.sp,
                                            fontWeight = FontWeight.Bold,
                                            maxLines = 1,
                                            modifier = Modifier.padding(horizontal = 5.dp, vertical = 1.dp),
                                        )
                                    }
                                }
                            }
                        }
                    }
                }

                if (!hint.isNullOrBlank()) {
                    Text(
                        text = hint,
                        color = cs.ink3,
                        fontSize = 11.5.sp,
                        lineHeight = 15.sp,
                    )
                }
            }
        }
    }
}
