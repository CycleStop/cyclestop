package cn.cyclestop.cyclekit.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import cn.cyclestop.cyclekit.ui.theme.CycleStopCockpitColors
import cn.cyclestop.cyclekit.ui.theme.CycleStopRadii
import cn.cyclestop.cyclekit.ui.theme.FpsPillTone
import cn.cyclestop.cyclekit.ui.theme.GraphicsSettingsResolver
import cn.cyclestop.cyclekit.ui.theme.tabularStyle
import kotlin.math.roundToInt

/**
 * Ultra-light cockpit corner FPS pill (Diana v1.1.1 §4.3–4.5):
 * - Zero blur / zero RenderEffect (strictly solid dark glass + 1dp border)
 * - Non-clickable / zero pointer handlers
 * - Tabular digits, 500ms-throttled upstream stats
 * - Target-30 steady tone (>= 28 FPS neutral)
 */
@Composable
fun CockpitFpsPill(
    measuredFps: Double?,
    effectiveFpsCap: Int?,
    effectiveEngine: String?,
    modifier: Modifier = Modifier
) {
    val tone = GraphicsSettingsResolver.resolveFpsPillTone(measuredFps, effectiveFpsCap)
    val engineTag = GraphicsSettingsResolver.formatEngineHudTag(effectiveEngine)
    val fpsText = if (measuredFps != null && measuredFps.isFinite() && measuredFps > 0.5) {
        measuredFps.roundToInt().toString()
    } else {
        "--"
    }

    val dotColor = when (tone) {
        FpsPillTone.STEADY -> Color(0x8CF3F2ED)
        FpsPillTone.WARN -> Color(0xFFFBBF24)
        FpsPillTone.LOW -> Color(0xFFFF8C82)
    }
    val valueColor = when (tone) {
        FpsPillTone.STEADY -> CycleStopCockpitColors.ink
        FpsPillTone.WARN -> Color(0xFFFBBF24)
        FpsPillTone.LOW -> Color(0xFFFF8C82)
    }

    Row(
        modifier = modifier
            .alpha(0.88f)
            .height(24.dp)
            .background(CycleStopCockpitColors.glass, RoundedCornerShape(CycleStopRadii.pill))
            .border(1.dp, CycleStopCockpitColors.border, RoundedCornerShape(CycleStopRadii.pill))
            .padding(horizontal = 9.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(5.dp)
    ) {
        Box(
            modifier = Modifier
                .size(5.dp)
                .background(dotColor, CircleShape)
        )
        Text(
            text = fpsText,
            style = tabularStyle(TextStyle(fontSize = 11.sp, fontWeight = FontWeight.SemiBold, color = valueColor)),
            maxLines = 1,
            softWrap = false
        )
        Text(
            text = "FPS · $engineTag",
            style = tabularStyle(TextStyle(fontSize = 11.sp, fontWeight = FontWeight.SemiBold, color = CycleStopCockpitColors.muted)),
            maxLines = 1,
            softWrap = false
        )
    }
}
