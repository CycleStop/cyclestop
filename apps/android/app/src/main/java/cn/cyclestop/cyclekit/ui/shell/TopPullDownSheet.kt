package cn.cyclestop.cyclekit.ui.shell

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import cn.cyclestop.cyclekit.catalog.TodayStatusSnapshot
import cn.cyclestop.cyclekit.ride.RideUiSnapshot
import cn.cyclestop.cyclekit.ui.ActiveRideConfig
import cn.cyclestop.cyclekit.ui.DeviceDotState
import cn.cyclestop.cyclekit.ui.DevicesTopSheetContent
import cn.cyclestop.cyclekit.ui.PendingLaunchRequest
import cn.cyclestop.cyclekit.ui.components.CycleStopTopSheet
import cn.cyclestop.cyclekit.ui.components.WorkbenchIcon
import cn.cyclestop.cyclekit.ui.components.WorkbenchIcons
import cn.cyclestop.cyclekit.ui.resolveHrDotState
import cn.cyclestop.cyclekit.ui.resolveTrainerDotState
import cn.cyclestop.cyclekit.ui.theme.CycleStopColors
import cn.cyclestop.cyclekit.ui.theme.CycleStopRadii
import cn.cyclestop.cyclekit.ui.theme.CycleStopTheme
import cn.cyclestop.cyclekit.ui.theme.tabularStyle

enum class TopSheetTab(val wireId: String, val label: String) {
    PULSE("pulse", "今日状态"),
    DEVICES("devices", "设备连接");

    companion object {
        fun fromWire(raw: String?): TopSheetTab =
            if (raw.equals("devices", ignoreCase = true)) DEVICES else PULSE
    }
}

/**
 * Shared top-right quiet glass pills (30dp visual height inside 44dp touch targets) for native
 * channels, matching the Platform Web embedded top-right pills 1:1.
 */
@Composable
fun TopRightLightPills(
    todaySnapshot: TodayStatusSnapshot?,
    rideState: RideUiSnapshot,
    isAuthenticated: Boolean,
    isOnline: Boolean,
    effectiveFtpWatts: Int,
    onOpenPulseTab: () -> Unit,
    onOpenDevicesTab: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val cs = CycleStopTheme.colors
    val trainerDot = resolveTrainerDotState(rideState)
    val hrDot = resolveHrDotState(rideState)

    val statusDotColor = when {
        !isAuthenticated || !isOnline -> cs.off
        todaySnapshot?.statusTone == "warn" -> cs.warnDot
        todaySnapshot?.statusTone == "ok" -> cs.okDot
        else -> cs.off
    }

    val statusSummaryText = if (isAuthenticated && todaySnapshot != null) {
        val tsb = todaySnapshot.formatTsbValue(asPercent = false)
        "${todaySnapshot.statusLabel} $tsb ｜ 已骑 ${todaySnapshot.todayRiddenLoad} · 待练 ${todaySnapshot.todayPlannedRemainingLoad}"
    } else if (!isOnline || !isAuthenticated) {
        "离线模式 ｜ 本机 FTP ${effectiveFtpWatts}W"
    } else {
        "今日状态 ｜ FTP ${effectiveFtpWatts}W"
    }

    Row(
        modifier = modifier,
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        // Pill 1: Today Status Light Pill
        Box(
            modifier = Modifier
                .heightIn(min = 44.dp)
                .clickable(onClick = onOpenPulseTab),
            contentAlignment = Alignment.Center,
        ) {
            Surface(
                color = cs.cardGlass,
                shape = RoundedCornerShape(CycleStopRadii.pill),
                border = BorderStroke(1.dp, cs.borderStrong),
                shadowElevation = 2.dp,
            ) {
                Row(
                    modifier = Modifier
                        .height(30.dp)
                        .padding(horizontal = 11.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Box(
                        modifier = Modifier
                            .size(7.dp)
                            .background(statusDotColor, CircleShape),
                    )
                    Text(
                        text = statusSummaryText,
                        style = tabularStyle(
                            TextStyle(
                                color = cs.ink,
                                fontSize = 11.5.sp,
                                fontWeight = FontWeight.SemiBold,
                            ),
                        ),
                        maxLines = 1,
                    )
                }
            }
        }

        // Pill 2: Dual Hardware Icon Pill (Trainer + Heart Rate)
        Box(
            modifier = Modifier
                .heightIn(min = 44.dp)
                .clickable(onClick = onOpenDevicesTab),
            contentAlignment = Alignment.Center,
        ) {
            Surface(
                color = cs.cardGlass,
                shape = RoundedCornerShape(CycleStopRadii.pill),
                border = BorderStroke(1.dp, cs.borderStrong),
                shadowElevation = 2.dp,
            ) {
                Row(
                    modifier = Modifier
                        .height(30.dp)
                        .padding(horizontal = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    HardwarePillIconSlot(
                        icon = WorkbenchIcons.Bike,
                        state = trainerDot,
                        cs = cs,
                    )
                    HardwarePillIconSlot(
                        icon = WorkbenchIcons.HeartPulse,
                        state = hrDot,
                        cs = cs,
                    )
                }
            }
        }
    }
}

@Composable
private fun HardwarePillIconSlot(
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    state: DeviceDotState,
    cs: CycleStopColors,
) {
    val iconTint = when (state) {
        DeviceDotState.OK -> cs.ok
        DeviceDotState.WARN -> cs.warn
        DeviceDotState.ERR -> cs.red
        DeviceDotState.OFF -> cs.off
    }
    val dotColor = when (state) {
        DeviceDotState.OK -> cs.okDot
        DeviceDotState.WARN -> cs.warnDot
        DeviceDotState.ERR -> cs.red
        DeviceDotState.OFF -> cs.off
    }
    Box(
        modifier = Modifier.size(20.dp),
        contentAlignment = Alignment.Center,
    ) {
        WorkbenchIcon(imageVector = icon, size = 15.dp, tint = iconTint)
        Box(
            modifier = Modifier
                .align(Alignment.BottomEnd)
                .offset(x = 1.dp, y = 1.dp)
                .size(6.dp)
                .background(dotColor, CircleShape)
                .border(1.dp, cs.card, CircleShape),
        )
    }
}

/**
 * Authoritative Top Pull-Down Sheet hosting both `今日状态` (TodayPulseTab) and `设备连接`
 * (full BLE state machine + FTMS 0x2ACC SIM indicator + pendingLaunch continuation).
 *
 * Triggered identically from native top-right pills, Rail Bluetooth icon, pending launch redirects,
 * and embedded WebView Bridge v2 `openTopSheet('pulse' | 'devices')`.
 */
@Composable
fun TopPullDownSheet(
    selectedTab: TopSheetTab,
    onSelectTab: (TopSheetTab) -> Unit,
    todaySnapshot: TodayStatusSnapshot?,
    isAuthenticated: Boolean,
    isOnline: Boolean,
    isRefreshingToday: Boolean,
    effectiveFtpWatts: Int,
    effectiveRiderWeightKg: Double,
    rideState: RideUiSnapshot,
    pendingLaunch: PendingLaunchRequest?,
    isScanning: Boolean,
    onRefreshToday: () -> Unit,
    onSignIn: () -> Unit,
    onRequestPermissions: () -> Unit,
    onStartScan: () -> Unit,
    onStopScan: () -> Unit,
    onConnectTrainer: (String) -> Unit,
    onConnectHr: (String) -> Unit,
    onConnectCps: (String) -> Unit,
    onConnectCsc: (String) -> Unit,
    onSetControllableEnabled: (Boolean) -> Unit,
    onSetSafetyMaxErgWatts: (Int) -> Unit,
    onDisconnectDevice: (String) -> Unit,
    onDisconnectAll: () -> Unit,
    onContinuePendingLaunch: (ActiveRideConfig) -> Unit,
    onClearPendingLaunch: () -> Unit,
    onDismiss: () -> Unit,
) {
    val cs = CycleStopTheme.colors
    var cumulativeUpDrag by remember { mutableFloatStateOf(0f) }

    CycleStopTopSheet(
        onDismiss = onDismiss,
        maxWidth = 820.dp,
        widthFraction = 0.78f,
        maxHeightFraction = 0.80f,
    ) { dismissSheet ->
                    // Header: Segmented Tab Switch (今日状态 | 设备连接) + Close button
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 16.dp, vertical = 10.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Surface(
                            color = cs.subtle,
                            shape = RoundedCornerShape(CycleStopRadii.md),
                            border = BorderStroke(1.dp, cs.border),
                        ) {
                            Row(
                                modifier = Modifier.padding(3.dp),
                                horizontalArrangement = Arrangement.spacedBy(2.dp),
                            ) {
                                TopSheetTab.entries.forEach { tab ->
                                    val active = selectedTab == tab
                                    Box(
                                        modifier = Modifier
                                            .heightIn(min = 38.dp)
                                            .clip(RoundedCornerShape(CycleStopRadii.sm))
                                            .background(if (active) cs.card else Color.Transparent)
                                            .clickable { onSelectTab(tab) }
                                            .padding(horizontal = 16.dp, vertical = 7.dp),
                                        contentAlignment = Alignment.Center,
                                    ) {
                                        Text(
                                            text = tab.label,
                                            color = if (active) cs.ink else cs.ink2,
                                            fontSize = 13.5.sp,
                                            fontWeight = if (active) FontWeight.ExtraBold else FontWeight.SemiBold,
                                        )
                                    }
                                }
                            }
                        }

                        OutlinedButton(
                            onClick = dismissSheet,
                            shape = RoundedCornerShape(CycleStopRadii.sm),
                            modifier = Modifier.heightIn(min = 40.dp),
                        ) {
                            WorkbenchIcon(WorkbenchIcons.X, tint = cs.ink, size = 15.dp)
                        }
                    }

                    HorizontalDivider(color = cs.divider)

                    // Scrollable Tab Body
                    Column(
                        modifier = Modifier
                            .weight(1f, fill = false)
                            .fillMaxWidth()
                            .verticalScroll(rememberScrollState())
                            .padding(horizontal = 16.dp, vertical = 14.dp),
                    ) {
                        when (selectedTab) {
                            TopSheetTab.PULSE -> TodayPulseTabContent(
                                snapshot = todaySnapshot,
                                isAuthenticated = isAuthenticated,
                                isOnline = isOnline,
                                isRefreshing = isRefreshingToday,
                                effectiveFtpWatts = effectiveFtpWatts,
                                effectiveRiderWeightKg = effectiveRiderWeightKg,
                                onRefresh = onRefreshToday,
                                onSignIn = {
                                    onDismiss()
                                    onSignIn()
                                },
                            )

                            TopSheetTab.DEVICES -> DevicesTopSheetContent(
                                rideState = rideState,
                                pendingLaunch = pendingLaunch,
                                isScanning = isScanning,
                                onRequestPermissions = onRequestPermissions,
                                onStartScan = onStartScan,
                                onStopScan = onStopScan,
                                onConnectTrainer = onConnectTrainer,
                                onConnectHr = onConnectHr,
                                onConnectCps = onConnectCps,
                                onConnectCsc = onConnectCsc,
                                onSetControllableEnabled = onSetControllableEnabled,
                                onSetSafetyMaxErgWatts = onSetSafetyMaxErgWatts,
                                onDisconnectDevice = onDisconnectDevice,
                                onDisconnectAll = onDisconnectAll,
                                onContinuePendingLaunch = { cfg ->
                                    onDismiss()
                                    onContinuePendingLaunch(cfg)
                                },
                                onClearPendingLaunch = onClearPendingLaunch,
                            )
                        }
                    }
    }
}
