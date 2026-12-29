package cn.cyclestop.cyclekit.ui

import androidx.compose.runtime.Composable
import cn.cyclestop.cyclekit.ride.RideUiSnapshot

@Composable
fun DebugMockTrainerSection(
    rideState: RideUiSnapshot,
    onExecuteDebugHook: (String) -> String,
    onConnectTrainer: (String) -> Unit,
    onConnectHr: (String) -> Unit,
    onConnectCps: (String) -> Unit,
    onConnectCsc: (String) -> Unit,
) = Unit
