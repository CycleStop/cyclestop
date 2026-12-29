package cn.cyclestop.cyclekit.ui

import android.net.Uri
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import cn.cyclestop.cyclekit.ride.RideUiSnapshot
import cn.cyclestop.cyclekit.viewport.DisplayRefreshAndThermalController

val isDebugLabAvailable: Boolean = false

@Composable
fun DebugLabScreen(
    rideState: RideUiSnapshot,
    deviceBaseline: DeviceDisplayBaseline,
    thermalController: DisplayRefreshAndThermalController,
    pendingOAuthUri: Uri? = null,
    onConsumeOAuthUri: () -> Unit = {},
    onRequestPermissions: () -> Unit,
    onStartScan: () -> Unit,
    onStopScan: () -> Unit,
    onConnectTrainer: (String) -> Unit,
    onConnectHr: (String) -> Unit,
    onSetErgWatts: (Int) -> Unit,
    onReleaseGraceful: () -> Unit,
    onEndRideAndRelease: () -> Unit,
    onMarkScreenOffStart: () -> Unit,
    onRefreshDiagnostics: () -> Unit,
    onExecuteDebugHook: (String) -> String,
    onDispatchCommandJson: (String) -> Unit,
    onCloseLab: () -> Unit,
    modifier: Modifier = Modifier
) = Unit
