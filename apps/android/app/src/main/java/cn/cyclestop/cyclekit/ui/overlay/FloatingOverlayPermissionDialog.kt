package cn.cyclestop.cyclekit.ui.overlay

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import cn.cyclestop.cyclekit.ui.components.WorkbenchIcon
import cn.cyclestop.cyclekit.ui.components.WorkbenchIcons
import cn.cyclestop.cyclekit.ui.theme.CycleStopCockpitColors
import cn.cyclestop.cyclekit.ui.theme.CycleStopRadii

object FloatingOverlayPermissionHelper {
    fun canDrawOverlays(context: Context): Boolean =
        runCatching { Settings.canDrawOverlays(context) }.getOrDefault(false)

    fun buildManageOverlayPermissionIntent(packageName: String): Intent =
        Intent(
            Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
            Uri.parse("package:$packageName")
        ).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
}

/**
 * Concise Chinese permission guidance dialog shown ONLY when the user explicitly taps the
 * floating bike computer toolbar button without `SYSTEM_ALERT_WINDOW` permission.
 */
@Composable
fun FloatingOverlayPermissionDialog(
    onDismiss: () -> Unit,
    onOpenSettings: () -> Unit
) {
    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(dismissOnBackPress = true, dismissOnClickOutside = true)
    ) {
        Surface(
            color = CycleStopCockpitColors.glassStrong,
            shape = RoundedCornerShape(CycleStopRadii.xl),
            border = BorderStroke(1.dp, Color(0x66FFE39A)),
            modifier = Modifier.widthIn(min = 320.dp, max = 420.dp)
        ) {
            Column(
                modifier = Modifier.padding(horizontal = 20.dp, vertical = 18.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    WorkbenchIcon(
                        imageVector = WorkbenchIcons.HudMinimalView,
                        contentDescription = null,
                        tint = CycleStopCockpitColors.gold,
                        size = 20.dp
                    )
                    Text(
                        text = "开启悬浮码表权限",
                        color = CycleStopCockpitColors.ink,
                        fontSize = 16.sp,
                        fontWeight = FontWeight.Bold
                    )
                }

                Text(
                    text = "开启「显示在其他应用上层」权限后，可在看视频或切换其他应用时将码表缩小为置顶浮窗；3D 画面自动休眠省电，骑行控阻与记录全程不断。",
                    color = CycleStopCockpitColors.ink.copy(alpha = 0.88f),
                    fontSize = 13.sp,
                    lineHeight = 19.sp
                )

                Text(
                    text = "授权完成后返回本应用，再次点击右上角悬浮码表图标即可一键进入。",
                    color = CycleStopCockpitColors.muted,
                    fontSize = 12.sp,
                    lineHeight = 17.sp
                )

                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(top = 4.dp),
                    horizontalArrangement = Arrangement.spacedBy(10.dp, Alignment.End),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    OutlinedButton(
                        onClick = onDismiss,
                        colors = ButtonDefaults.outlinedButtonColors(contentColor = CycleStopCockpitColors.ink),
                        border = BorderStroke(1.dp, CycleStopCockpitColors.border),
                        shape = RoundedCornerShape(CycleStopRadii.md),
                        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 10.dp),
                        modifier = Modifier.heightIn(min = 48.dp)
                    ) {
                        Text("暂不开启", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                    }
                    Button(
                        onClick = onOpenSettings,
                        colors = ButtonDefaults.buttonColors(
                            containerColor = CycleStopCockpitColors.gold,
                            contentColor = Color(0xFF0A0E14)
                        ),
                        shape = RoundedCornerShape(CycleStopRadii.md),
                        contentPadding = PaddingValues(horizontal = 18.dp, vertical = 10.dp),
                        modifier = Modifier.heightIn(min = 48.dp)
                    ) {
                        Text("去开启", fontSize = 13.sp, fontWeight = FontWeight.ExtraBold)
                    }
                }
            }
        }
    }
}
