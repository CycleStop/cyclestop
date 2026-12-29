package org.cyclestop.rigsim.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ElevatedCard
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Slider
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.cyclestop.rigsim.ble.AndroidGattSpecPlanner
import org.cyclestop.rigsim.service.RigSimUiState
import uniffi.rigsim_core.DeviceRole
import uniffi.rigsim_core.LogDirection
import uniffi.rigsim_core.ProtocolLogEntry
import uniffi.rigsim_core.ScriptPreset
import uniffi.rigsim_core.ScriptStep
import uniffi.rigsim_core.SimProfile
import kotlin.math.abs
import kotlin.math.roundToInt

interface RigSimConsoleActions {
    fun onToggleBroadcast(enabled: Boolean)
    fun onRequestPermissions()
    fun onSelectRole(role: DeviceRole)
    fun onSelectProfile(profile: SimProfile)
    fun onCadenceChanged(rpm: Int)
    fun onBasePowerChanged(watts: Int)
    fun onManualHrChanged(bpm: Int)
    fun onToggleHrPowerLinked(enabled: Boolean)
    fun onSelectScriptPreset(preset: ScriptPreset)
    fun onSelectHrSpeedMultiplier(multiplier: Double)
    fun onTogglePedaling()
    fun onToggleFaultTimeout(enabled: Boolean)
    fun onToggleFaultZombie(enabled: Boolean)
    fun onToggleFaultGuard4(enabled: Boolean)
    fun onToggleFaultResetUnsupported(enabled: Boolean)
    fun onToggleFaultCounterRollover(enabled: Boolean)
    fun onToggleFaultNegativePowerDrift(enabled: Boolean)
    fun onToggleFaultHrContactLost(enabled: Boolean)
    fun onToggleFaultHr16Bit(enabled: Boolean)
    fun onToggleFaultHrIncludeRr(enabled: Boolean)
    fun onEmitControlPermissionLost()
    fun onDropConnection()
    fun onClearFaults()
    fun onToggleLogsPaused()
    fun onClearLogs()
    fun onShareLogs(controlOnly: Boolean)
}

/**
 * Lightweight single-screen 3-section Material 3 engineering console:
 * 1. Top bar: Role chips, Broadcast Switch, Permission banner, live advertising info
 * 2. Middle card: Control mode badge, live metrics, cadence/power/HR sliders, coast/pedal button
 * 3. Bottom card: Vendor profile chips, one-tap fault toggles, collapsible protocol log viewer
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun RigSimConsoleScreen(
    uiState: RigSimUiState,
    missingBlePermissions: List<String>,
    missingNotificationPermission: Boolean,
    actions: RigSimConsoleActions,
) {
    val scrollState = rememberScrollState()
    val snap = uiState.snapshot
    val host = uiState.hostStatus

    var logsExpanded by rememberSaveable { mutableStateOf(false) }
    var controlLogsOnly by rememberSaveable { mutableStateOf(false) }

    Surface(
        modifier = Modifier.fillMaxSize(),
        color = MaterialTheme.colorScheme.background,
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .systemBarsPadding()
                .verticalScroll(scrollState)
                .padding(horizontal = 14.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            // =====================================================================
            // Section 1: Top Bar — Role, Broadcast Switch, Permissions & Link Info
            // =====================================================================
            ElevatedCard(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(16.dp),
            ) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(14.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            modifier = Modifier.weight(1f),
                        ) {
                            val dotColor = when {
                                host.isAdvertisingActive -> Color(0xFF16A34A)
                                host.isBroadcastingRequested -> Color(0xFFD97706)
                                else -> MaterialTheme.colorScheme.outline
                            }
                            Box(
                                modifier = Modifier
                                    .size(11.dp)
                                    .clip(CircleShape)
                                    .background(dotColor),
                            )
                            Column {
                                Text(
                                    text = "CycleStop RigSim",
                                    style = MaterialTheme.typography.titleMedium,
                                    fontWeight = FontWeight.Bold,
                                )
                                Text(
                                    text = host.statusMessage,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }

                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Text(
                                text = if (host.isBroadcastingRequested) "广播开" else "广播关",
                                style = MaterialTheme.typography.labelLarge,
                                fontWeight = FontWeight.SemiBold,
                            )
                            Switch(
                                checked = host.isBroadcastingRequested,
                                onCheckedChange = { enabled ->
                                    if (enabled && missingBlePermissions.isNotEmpty()) {
                                        actions.onRequestPermissions()
                                    } else {
                                        actions.onToggleBroadcast(enabled)
                                    }
                                },
                            )
                        }
                    }

                    // Permission / Bluetooth banners
                    if (missingBlePermissions.isNotEmpty() || missingNotificationPermission) {
                        Surface(
                            modifier = Modifier.fillMaxWidth(),
                            shape = RoundedCornerShape(12.dp),
                            color = MaterialTheme.colorScheme.errorContainer,
                        ) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 12.dp, vertical = 10.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Text(
                                    text = if (missingBlePermissions.isNotEmpty()) {
                                        "需要蓝牙广播与连接权限后方可启动外设"
                                    } else {
                                        "建议授予通知权限以显示锁屏保活状态"
                                    },
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onErrorContainer,
                                    modifier = Modifier.weight(1f),
                                )
                                Spacer(modifier = Modifier.width(8.dp))
                                Button(
                                    onClick = actions::onRequestPermissions,
                                    modifier = Modifier.heightIn(min = 48.dp),
                                ) {
                                    Text("授予权限")
                                }
                            }
                        }
                    }

                    host.errorMessage?.let { err ->
                        Surface(
                            modifier = Modifier.fillMaxWidth(),
                            shape = RoundedCornerShape(10.dp),
                            color = MaterialTheme.colorScheme.errorContainer,
                        ) {
                            Text(
                                text = err,
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onErrorContainer,
                                modifier = Modifier.padding(10.dp),
                            )
                        }
                    }

                    // Role Selector Chips (all 6 roles)
                    val currentRole = snap?.role ?: DeviceRole.TRAINER_ONLY
                    FlowRow(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        val roleItems = listOf(
                            DeviceRole.TRAINER_ONLY to "功率台",
                            DeviceRole.HR_ONLY to "心率带",
                            DeviceRole.POWER_METER_ONLY to "CPS",
                            DeviceRole.CSC_ONLY to "CSC",
                            DeviceRole.FEC_TRAINER_ONLY to "FE-C",
                            DeviceRole.COMPOSITE to "复合",
                        )
                        for ((role, label) in roleItems) {
                            RoleOptionChip(
                                label = label,
                                selected = currentRole == role,
                                onClick = { actions.onSelectRole(role) },
                            )
                        }
                    }

                    // Advertising Name & Connected Count Strip
                    val displayAdvName = host.effectiveAdvertisingName.ifBlank {
                        snap?.advertisingName ?: "CS-RigSim"
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = "广播名: $displayAdvName",
                            style = MaterialTheme.typography.bodyMedium,
                            fontFamily = FontFamily.Monospace,
                            fontWeight = FontWeight.Medium,
                        )
                        Text(
                            text = "已连接: ${host.connectedDeviceCount}",
                            style = MaterialTheme.typography.bodyMedium,
                            fontWeight = FontWeight.SemiBold,
                            color = if (host.connectedDeviceCount > 0) {
                                Color(0xFF16A34A)
                            } else {
                                MaterialTheme.colorScheme.onSurfaceVariant
                            },
                        )
                    }
                }
            }

            // =====================================================================
            // Section 2: Middle Card — Control Mode, Metrics & Rider Controls
            // =====================================================================
            ElevatedCard(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(16.dp),
            ) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(14.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    // Control Mode Badge & Control Indicator
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        val modeLabel = snap?.controlModeLabel ?: "FREE_RIDE"
                        val hasControl = snap?.hasControl == true
                        Surface(
                            shape = RoundedCornerShape(8.dp),
                            color = MaterialTheme.colorScheme.secondaryContainer,
                        ) {
                            Text(
                                text = modeLabel,
                                style = MaterialTheme.typography.labelLarge,
                                fontFamily = FontFamily.Monospace,
                                fontWeight = FontWeight.Bold,
                                color = MaterialTheme.colorScheme.onSecondaryContainer,
                                modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        Surface(
                            shape = RoundedCornerShape(8.dp),
                            color = if (hasControl) {
                                Color(0xFF16A34A).copy(alpha = 0.16f)
                            } else {
                                MaterialTheme.colorScheme.surfaceVariant
                            },
                        ) {
                            Text(
                                text = if (hasControl) "已获控权" else "未控权",
                                style = MaterialTheme.typography.labelMedium,
                                fontWeight = FontWeight.SemiBold,
                                color = if (hasControl) {
                                    Color(0xFF15803D)
                                } else {
                                    MaterialTheme.colorScheme.onSurfaceVariant
                                },
                                modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                            )
                        }
                    }

                    // 2x2 Large Numeric Metrics Grid
                    val powerW = snap?.instantPowerWatts?.toInt() ?: 0
                    val ergTarget = uiState.ergOverrideWatts
                    val cadenceRpm = snap?.instantCadenceRpm?.roundToInt() ?: 0
                    val speedKmh = snap?.instantSpeedKmh ?: 0.0
                    val hrBpm = snap?.heartRateBpm?.toInt() ?: 0

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        MetricTile(
                            title = "功率",
                            value = "$powerW",
                            unit = "W",
                            subLabel = ergTarget?.let { "ERG 目标 ${it}W" },
                            modifier = Modifier.weight(1f),
                        )
                        MetricTile(
                            title = "踏频",
                            value = "$cadenceRpm",
                            unit = "RPM",
                            subLabel = null,
                            modifier = Modifier.weight(1f),
                        )
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        MetricTile(
                            title = "车速",
                            value = String.format("%.1f", speedKmh),
                            unit = "km/h",
                            subLabel = null,
                            modifier = Modifier.weight(1f),
                        )
                        MetricTile(
                            title = "心率",
                            value = "$hrBpm",
                            unit = "BPM",
                            subLabel = if (snap?.heartRatePowerLinked == true) "功率联动" else "手动",
                            modifier = Modifier.weight(1f),
                        )
                    }

                    // Compact revolution counter readout for CPS / CSC roles
                    val activeRole = snap?.role ?: DeviceRole.TRAINER_ONLY
                    if (activeRole == DeviceRole.POWER_METER_ONLY || activeRole == DeviceRole.CSC_ONLY) {
                        Surface(
                            modifier = Modifier.fillMaxWidth(),
                            shape = RoundedCornerShape(10.dp),
                            color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.6f),
                        ) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 12.dp, vertical = 8.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                if (activeRole == DeviceRole.POWER_METER_ONLY) {
                                    Text(
                                        text = "CPS 计数器",
                                        style = MaterialTheme.typography.labelMedium,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                    Text(
                                        text = "曲柄转数: ${uiState.cpsCrankRevs}",
                                        style = MaterialTheme.typography.bodyMedium,
                                        fontFamily = FontFamily.Monospace,
                                        fontWeight = FontWeight.SemiBold,
                                    )
                                } else {
                                    Text(
                                        text = "CSC 计数器",
                                        style = MaterialTheme.typography.labelMedium,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                    Text(
                                        text = "轮转数: ${uiState.cscWheelRevs} · 曲柄转数: ${uiState.cpsCrankRevs}",
                                        style = MaterialTheme.typography.bodyMedium,
                                        fontFamily = FontFamily.Monospace,
                                        fontWeight = FontWeight.SemiBold,
                                    )
                                }
                            }
                        }
                    }

                    // Compact Pedal Script Preset Row
                    val activeScript = uiState.activeScript
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = "踩踏剧本",
                            style = MaterialTheme.typography.bodyMedium,
                            fontWeight = FontWeight.Medium,
                        )
                        if (activeScript != ScriptPreset.NONE && uiState.scriptStepTotal > 0) {
                            Surface(
                                shape = RoundedCornerShape(6.dp),
                                color = MaterialTheme.colorScheme.primaryContainer,
                            ) {
                                Text(
                                    text = "步骤 ${uiState.scriptStepIndex + 1}/${uiState.scriptStepTotal}",
                                    style = MaterialTheme.typography.labelMedium,
                                    fontFamily = FontFamily.Monospace,
                                    fontWeight = FontWeight.SemiBold,
                                    color = MaterialTheme.colorScheme.onPrimaryContainer,
                                    modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                                )
                            }
                        }
                    }
                    FlowRow(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        val scriptPresets = listOf(
                            ScriptPreset.NONE to "关",
                            ScriptPreset.RAMP_STEP to "阶梯",
                            ScriptPreset.SPRINT_INTERVALS to "冲刺",
                            ScriptPreset.COAST_PAUSE_RESUME to "停脚测试",
                        )
                        for ((preset, label) in scriptPresets) {
                            FilterChip(
                                selected = activeScript == preset,
                                onClick = { actions.onSelectScriptPreset(preset) },
                                label = { Text(label) },
                                modifier = Modifier.heightIn(min = 48.dp),
                            )
                        }
                    }

                    // Inline Script Timeline Card (visible only when a script is active with steps)
                    if (activeScript != ScriptPreset.NONE && uiState.scriptSteps.isNotEmpty()) {
                        ScriptTimelineCard(
                            scriptName = uiState.scriptName.ifBlank { "自定义剧本" },
                            steps = uiState.scriptSteps,
                            stepIndex = uiState.scriptStepIndex,
                            stepTotal = uiState.scriptStepTotal.coerceAtLeast(uiState.scriptSteps.size),
                            stepElapsedMs = uiState.scriptStepElapsedMs,
                            totalElapsedMs = uiState.scriptTotalElapsedMs,
                            totalDurationMs = uiState.scriptTotalDurationMs,
                        )
                    }

                    // Sliders: Cadence (0-160), Rider Power (40-600), HR (45-210) + Power Linked Switch
                    val scriptActive = activeScript != ScriptPreset.NONE
                    val ergOverrideWatts = uiState.ergOverrideWatts
                    val isDarkTheme = MaterialTheme.colorScheme.background.luminance() < 0.5f

                    LabeledSliderRow(
                        label = "目标踏频",
                        valueText = "${uiState.cadenceSettingRpm} RPM",
                        value = uiState.cadenceSettingRpm.toFloat(),
                        valueRange = 0f..160f,
                        enabled = !scriptActive,
                        disabledCaption = if (scriptActive) "剧本控制中" else null,
                        onValueChange = { actions.onCadenceChanged(it.roundToInt()) },
                    )

                    val powerBadge: (@Composable () -> Unit)? = when {
                        ergOverrideWatts != null -> {
                            {
                                ErgOverrideBadge(
                                    targetWatts = ergOverrideWatts,
                                    isDarkTheme = isDarkTheme,
                                )
                            }
                        }
                        else -> null
                    }
                    LabeledSliderRow(
                        label = "骑手功率",
                        valueText = "${uiState.basePowerSettingWatts} W",
                        value = uiState.basePowerSettingWatts.toFloat(),
                        valueRange = 40f..600f,
                        enabled = !scriptActive && ergOverrideWatts == null,
                        disabledCaption = if (scriptActive && ergOverrideWatts == null) "剧本控制中" else null,
                        statusBadge = powerBadge,
                        onValueChange = { actions.onBasePowerChanged(it.roundToInt()) },
                    )

                    val hrPowerLinked = snap?.heartRatePowerLinked == true
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = "心率设定 (${if (hrPowerLinked) "${hrBpm} BPM" else "${uiState.manualHrSettingBpm} BPM"})",
                            style = MaterialTheme.typography.bodyMedium,
                            fontWeight = FontWeight.Medium,
                        )
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            Text(
                                text = "功率联动",
                                style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            Switch(
                                checked = hrPowerLinked,
                                onCheckedChange = actions::onToggleHrPowerLinked,
                            )
                        }
                    }
                    if (hrPowerLinked) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = "滞后倍速",
                                style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            val speedOptions = listOf(1.0 to "1x", 5.0 to "5x", 10.0 to "10x")
                            for ((mult, label) in speedOptions) {
                                FilterChip(
                                    selected = abs(uiState.hrSpeedMultiplier - mult) < 0.05,
                                    onClick = { actions.onSelectHrSpeedMultiplier(mult) },
                                    label = { Text(label) },
                                    modifier = Modifier.heightIn(min = 48.dp),
                                )
                            }
                        }
                    }
                    Slider(
                        value = uiState.manualHrSettingBpm.toFloat(),
                        onValueChange = { actions.onManualHrChanged(it.roundToInt()) },
                        valueRange = 45f..210f,
                        enabled = !hrPowerLinked,
                        modifier = Modifier.fillMaxWidth(),
                    )

                    // Prominent Coast / Resume Pedaling Button
                    val isPedaling = snap?.isPedaling ?: true
                    Button(
                        onClick = actions::onTogglePedaling,
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(52.dp),
                        shape = RoundedCornerShape(12.dp),
                        colors = if (isPedaling) {
                            ButtonDefaults.buttonColors(
                                containerColor = MaterialTheme.colorScheme.primary,
                            )
                        } else {
                            ButtonDefaults.buttonColors(
                                containerColor = Color(0xFFDC2626),
                                contentColor = Color.White,
                            )
                        },
                    ) {
                        Text(
                            text = if (isPedaling) "停脚（功率归零）" else "恢复蹬踏",
                            style = MaterialTheme.typography.titleSmall,
                            fontWeight = FontWeight.Bold,
                        )
                    }
                }
            }

            // =====================================================================
            // Section 3: Bottom Card — Profiles, Fault Toggles & Protocol Log
            // =====================================================================
            ElevatedCard(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(16.dp),
            ) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(14.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Text(
                        text = "品牌档案",
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.Bold,
                    )

                    val activeProfile = snap?.profile ?: SimProfile.STANDARD
                    FlowRow(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        val profiles = listOf(
                            SimProfile.STANDARD to "标准",
                            SimProfile.MAGENE_STRICT to "迈金严格",
                            SimProfile.WAHOO_ROLLR to "Wahoo",
                            SimProfile.TACX_NEO to "Tacx",
                            SimProfile.POLAR_H10 to "Polar H10",
                        )
                        for ((profile, label) in profiles) {
                            FilterChip(
                                selected = activeProfile == profile,
                                onClick = { actions.onSelectProfile(profile) },
                                label = { Text(label) },
                                modifier = Modifier.heightIn(min = 48.dp),
                            )
                        }
                    }

                    HorizontalDivider()

                    Text(
                        text = "故障注入",
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.Bold,
                    )

                    val faults = snap?.activeFaults
                    FlowRow(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        FilterChip(
                            selected = faults?.timeout == true,
                            onClick = { actions.onToggleFaultTimeout(faults?.timeout != true) },
                            label = { Text("超时") },
                            modifier = Modifier.heightIn(min = 48.dp),
                        )
                        FilterChip(
                            selected = faults?.zombieSilent == true,
                            onClick = { actions.onToggleFaultZombie(faults?.zombieSilent != true) },
                            label = { Text("僵尸静默") },
                            modifier = Modifier.heightIn(min = 48.dp),
                        )
                        FilterChip(
                            selected = faults?.guard4NotifyOnly == true,
                            onClick = { actions.onToggleFaultGuard4(faults?.guard4NotifyOnly != true) },
                            label = { Text("护栏 #4") },
                            modifier = Modifier.heightIn(min = 48.dp),
                        )
                        FilterChip(
                            selected = uiState.resetUnsupportedEnabled,
                            onClick = { actions.onToggleFaultResetUnsupported(!uiState.resetUnsupportedEnabled) },
                            label = { Text("Reset 拒") },
                            modifier = Modifier.heightIn(min = 48.dp),
                        )
                        FilterChip(
                            selected = uiState.counterRolloverEnabled,
                            onClick = { actions.onToggleFaultCounterRollover(!uiState.counterRolloverEnabled) },
                            label = { Text("16-bit 回绕") },
                            modifier = Modifier.heightIn(min = 48.dp),
                        )
                        FilterChip(
                            selected = uiState.negativePowerDriftEnabled,
                            onClick = { actions.onToggleFaultNegativePowerDrift(!uiState.negativePowerDriftEnabled) },
                            label = { Text("负功率漂移") },
                            modifier = Modifier.heightIn(min = 48.dp),
                        )
                        FilterChip(
                            selected = uiState.hrContactLostEnabled,
                            onClick = { actions.onToggleFaultHrContactLost(!uiState.hrContactLostEnabled) },
                            label = { Text("HR 接触丢失") },
                            modifier = Modifier.heightIn(min = 48.dp),
                        )
                        FilterChip(
                            selected = uiState.hr16BitEnabled,
                            onClick = { actions.onToggleFaultHr16Bit(!uiState.hr16BitEnabled) },
                            label = { Text("HR 16-bit") },
                            modifier = Modifier.heightIn(min = 48.dp),
                        )
                        FilterChip(
                            selected = uiState.hrIncludeRrEnabled,
                            onClick = { actions.onToggleFaultHrIncludeRr(!uiState.hrIncludeRrEnabled) },
                            label = { Text("RR 间期") },
                            modifier = Modifier.heightIn(min = 48.dp),
                        )
                        AssistChip(
                            onClick = actions::onEmitControlPermissionLost,
                            label = { Text("失权 0xFF") },
                            modifier = Modifier.heightIn(min = 48.dp),
                        )
                        AssistChip(
                            onClick = actions::onDropConnection,
                            label = { Text("闪断 Drop") },
                            modifier = Modifier.heightIn(min = 48.dp),
                        )
                        AssistChip(
                            onClick = actions::onClearFaults,
                            label = { Text("清除全部") },
                            modifier = Modifier.heightIn(min = 48.dp),
                        )
                    }

                    HorizontalDivider()

                    // Collapsible Protocol Log Viewer
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = "协议日志 (${uiState.logs.size})",
                            style = MaterialTheme.typography.titleSmall,
                            fontWeight = FontWeight.Bold,
                        )
                        TextButton(
                            onClick = { logsExpanded = !logsExpanded },
                            modifier = Modifier.heightIn(min = 48.dp),
                        ) {
                            Text(if (logsExpanded) "收起" else "展开")
                        }
                    }

                    if (logsExpanded) {
                        FlowRow(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            FilterChip(
                                selected = !controlLogsOnly,
                                onClick = { controlLogsOnly = false },
                                label = { Text("全部") },
                                modifier = Modifier.heightIn(min = 48.dp),
                            )
                            FilterChip(
                                selected = controlLogsOnly,
                                onClick = { controlLogsOnly = true },
                                label = { Text("仅控制") },
                                modifier = Modifier.heightIn(min = 48.dp),
                            )
                            OutlinedButton(
                                onClick = actions::onToggleLogsPaused,
                                modifier = Modifier.heightIn(min = 48.dp),
                            ) {
                                Text(if (uiState.logsPaused) "继续" else "暂停")
                            }
                            OutlinedButton(
                                onClick = { actions.onShareLogs(controlLogsOnly) },
                                modifier = Modifier.heightIn(min = 48.dp),
                            ) {
                                Text("复制/分享")
                            }
                            OutlinedButton(
                                onClick = actions::onClearLogs,
                                modifier = Modifier.heightIn(min = 48.dp),
                            ) {
                                Text("清空")
                            }
                        }

                        val visibleLogs = uiState.logs
                            .filter { entry ->
                                if (!controlLogsOnly) {
                                    true
                                } else {
                                    entry.direction == LogDirection.SYS ||
                                        AndroidGattSpecPlanner.isControlLogCharacteristic(entry.characteristic)
                                }
                            }
                            .takeLast(60)
                            .asReversed()

                        Surface(
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = 120.dp, max = 260.dp),
                            shape = RoundedCornerShape(10.dp),
                            color = MaterialTheme.colorScheme.surfaceVariant,
                        ) {
                            if (visibleLogs.isEmpty()) {
                                Box(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(16.dp),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    Text(
                                        text = "暂无协议帧记录",
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                            } else {
                                Column(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .verticalScroll(rememberScrollState())
                                        .padding(10.dp),
                                    verticalArrangement = Arrangement.spacedBy(4.dp),
                                ) {
                                    for (entry in visibleLogs) {
                                        ProtocolLogRow(entry)
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun RoleOptionChip(
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    FilterChip(
        selected = selected,
        onClick = onClick,
        label = {
            Text(
                text = label,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        },
        modifier = modifier.heightIn(min = 48.dp),
    )
}

@Composable
private fun MetricTile(
    title: String,
    value: String,
    unit: String,
    subLabel: String?,
    modifier: Modifier = Modifier,
) {
    Surface(
        modifier = modifier,
        shape = RoundedCornerShape(12.dp),
        color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.6f),
    ) {
        Column(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Text(
                text = title,
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Row(
                verticalAlignment = Alignment.Bottom,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Text(
                    text = value,
                    fontSize = 26.sp,
                    fontWeight = FontWeight.Bold,
                    fontFamily = FontFamily.Monospace,
                )
                Text(
                    text = unit,
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(bottom = 3.dp),
                )
            }
            if (subLabel != null) {
                Text(
                    text = subLabel,
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.primary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

@Composable
private fun ErgOverrideBadge(
    targetWatts: Int,
    isDarkTheme: Boolean,
) {
    val containerColor = if (isDarkTheme) {
        Color(0xFFF59E0B).copy(alpha = 0.22f)
    } else {
        Color(0xFFF59E0B).copy(alpha = 0.16f)
    }
    val borderColor = if (isDarkTheme) {
        Color(0xFFFBBF24).copy(alpha = 0.65f)
    } else {
        Color(0xFFD97706).copy(alpha = 0.55f)
    }
    val contentColor = if (isDarkTheme) {
        Color(0xFFFCD34D)
    } else {
        Color(0xFFB45309)
    }

    Surface(
        shape = RoundedCornerShape(6.dp),
        color = containerColor,
        border = BorderStroke(1.dp, borderColor),
    ) {
        Text(
            text = "由 ERG 接管 (${targetWatts}W)",
            style = MaterialTheme.typography.labelSmall,
            fontWeight = FontWeight.SemiBold,
            color = contentColor,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.padding(horizontal = 7.dp, vertical = 2.dp),
        )
    }
}

@Composable
private fun ScriptTimelineCard(
    scriptName: String,
    steps: List<ScriptStep>,
    stepIndex: Int,
    stepTotal: Int,
    stepElapsedMs: Long,
    totalElapsedMs: Long,
    totalDurationMs: Long,
    modifier: Modifier = Modifier,
) {
    val isDarkTheme = MaterialTheme.colorScheme.background.luminance() < 0.5f
    val safeIndex = stepIndex.coerceIn(0, steps.lastIndex)
    val currentStep = steps[safeIndex]
    val effectiveTotalDurationMs = if (totalDurationMs > 0L) {
        totalDurationMs
    } else {
        steps.sumOf { it.durationMs.toLong() }
    }
    val maxPower = ScriptTimelineFormatter.maxPedalingPowerWatts(steps)
    val stageSummary = ScriptTimelineFormatter.formatStageSummary(safeIndex, stepTotal, currentStep)
    val liveTimer = ScriptTimelineFormatter.formatLiveTimer(
        totalElapsedMs = totalElapsedMs,
        totalDurationMs = effectiveTotalDurationMs,
        stepElapsedMs = stepElapsedMs,
        stepDurationMs = currentStep.durationMs.toLong(),
    )

    val cardBg = if (isDarkTheme) {
        MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.55f)
    } else {
        MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.48f)
    }
    val cardBorder = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.75f)
    val accentColor = if (isDarkTheme) Color(0xFF38BDF8) else Color(0xFF2563EB)
    val activeBorderColor = if (isDarkTheme) Color(0xFFBAE6FD) else Color(0xFF1D4ED8)
    val coastColor = if (isDarkTheme) Color(0xFF94A3B8) else Color(0xFF64748B)

    Surface(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(12.dp),
        color = cardBg,
        border = BorderStroke(1.dp, cardBorder),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            // Header: script title, current stage summary, and live timer
            Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Box(
                        modifier = Modifier
                            .size(8.dp)
                            .clip(CircleShape)
                            .background(accentColor),
                    )
                    Text(
                        text = "正在播放：$scriptName",
                        style = MaterialTheme.typography.labelLarge,
                        fontWeight = FontWeight.Bold,
                        color = MaterialTheme.colorScheme.onSurface,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }

                Text(
                    text = stageSummary,
                    style = MaterialTheme.typography.bodySmall,
                    fontWeight = FontWeight.SemiBold,
                    color = if (currentStep.isPedaling) {
                        accentColor
                    } else {
                        MaterialTheme.colorScheme.onSurfaceVariant
                    },
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )

                Text(
                    text = liveTimer,
                    style = MaterialTheme.typography.labelSmall,
                    fontFamily = FontFamily.Monospace,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }

            // Proportional segmented timeline bar (~48.dp bar height + micro-caption row)
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(3.dp),
                verticalAlignment = Alignment.Bottom,
            ) {
                steps.forEachIndexed { idx, step ->
                    val weight = step.durationMs.toFloat().coerceAtLeast(1f)
                    val isPast = idx < safeIndex
                    val isCurrent = idx == safeIndex
                    val barHeightFraction = ScriptTimelineFormatter.stepBarHeightFraction(step, maxPower)
                    val progressFraction = if (isCurrent) {
                        ScriptTimelineFormatter.stepProgressFraction(
                            stepElapsedMs = stepElapsedMs,
                            stepDurationMs = step.durationMs.toLong(),
                        )
                    } else {
                        0f
                    }
                    val baseColor = if (step.isPedaling) accentColor else coastColor
                    val caption = ScriptTimelineFormatter.formatSegmentCaption(step)

                    Column(
                        modifier = Modifier.weight(weight),
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(48.dp),
                            contentAlignment = Alignment.BottomCenter,
                        ) {
                            val barShape = RoundedCornerShape(
                                topStart = 5.dp,
                                topEnd = 5.dp,
                                bottomStart = 2.dp,
                                bottomEnd = 2.dp,
                            )
                            val borderModifier = when {
                                isCurrent -> Modifier.border(
                                    width = 1.5.dp,
                                    color = if (step.isPedaling) activeBorderColor else coastColor,
                                    shape = barShape,
                                )
                                !isPast -> Modifier.border(
                                    width = 0.75.dp,
                                    color = baseColor.copy(alpha = 0.28f),
                                    shape = barShape,
                                )
                                else -> Modifier
                            }
                            Box(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .fillMaxHeight(barHeightFraction)
                                    .clip(barShape)
                                    .then(borderModifier),
                                contentAlignment = Alignment.Center,
                            ) {
                                Canvas(modifier = Modifier.fillMaxSize()) {
                                    when {
                                        isPast -> {
                                            drawRect(
                                                color = baseColor.copy(alpha = if (step.isPedaling) 0.58f else 0.36f),
                                            )
                                        }
                                        isCurrent -> {
                                            // Unfilled portion of current step
                                            drawRect(
                                                color = baseColor.copy(alpha = if (step.isPedaling) 0.24f else 0.20f),
                                            )
                                            // Real-time horizontal progress fill
                                            val fillWidth = (size.width * progressFraction).coerceIn(0f, size.width)
                                            if (fillWidth > 0f) {
                                                drawRect(
                                                    color = baseColor.copy(alpha = if (step.isPedaling) 0.90f else 0.70f),
                                                    topLeft = Offset.Zero,
                                                    size = Size(fillWidth, size.height),
                                                )
                                            }
                                            // Crisp vertical white playhead line with subtle contrast halo
                                            val playheadStroke = 2.dp.toPx()
                                            val haloStroke = 3.5.dp.toPx()
                                            val halfStroke = playheadStroke / 2f
                                            val playheadX = fillWidth.coerceIn(
                                                halfStroke,
                                                (size.width - halfStroke).coerceAtLeast(halfStroke),
                                            )
                                            drawLine(
                                                color = Color.Black.copy(alpha = 0.28f),
                                                start = Offset(playheadX, 0f),
                                                end = Offset(playheadX, size.height),
                                                strokeWidth = haloStroke,
                                            )
                                            drawLine(
                                                color = Color.White,
                                                start = Offset(playheadX, 0f),
                                                end = Offset(playheadX, size.height),
                                                strokeWidth = playheadStroke,
                                            )
                                        }
                                        else -> {
                                            // Future step: dim translucent block
                                            drawRect(
                                                color = baseColor.copy(alpha = 0.16f),
                                            )
                                        }
                                    }
                                }

                                if (!step.isPedaling) {
                                    val coastLabelColor = when {
                                        isCurrent && (isDarkTheme || progressFraction >= 0.5f) -> Color.White
                                        isCurrent -> MaterialTheme.colorScheme.onSurface
                                        else -> MaterialTheme.colorScheme.onSurfaceVariant
                                    }
                                    Text(
                                        text = "停脚",
                                        fontSize = 9.sp,
                                        lineHeight = 11.sp,
                                        fontWeight = if (isCurrent) FontWeight.Bold else FontWeight.Medium,
                                        color = coastLabelColor,
                                        maxLines = 1,
                                        overflow = TextOverflow.Clip,
                                    )
                                }
                            }
                        }

                        Spacer(modifier = Modifier.height(4.dp))

                        Text(
                            text = caption,
                            fontSize = 10.sp,
                            lineHeight = 12.sp,
                            fontFamily = FontFamily.Monospace,
                            fontWeight = if (isCurrent) FontWeight.Bold else FontWeight.Normal,
                            color = if (isCurrent) {
                                MaterialTheme.colorScheme.onSurface
                            } else {
                                MaterialTheme.colorScheme.onSurfaceVariant
                            },
                            textAlign = TextAlign.Center,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun LabeledSliderRow(
    label: String,
    valueText: String,
    value: Float,
    valueRange: ClosedFloatingPointRange<Float>,
    onValueChange: (Float) -> Unit,
    enabled: Boolean = true,
    disabledCaption: String? = null,
    statusBadge: (@Composable () -> Unit)? = null,
) {
    Column(modifier = Modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Row(
                modifier = Modifier.weight(1f),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Text(
                    text = label,
                    style = MaterialTheme.typography.bodyMedium,
                    fontWeight = FontWeight.Medium,
                    color = if (enabled) {
                        MaterialTheme.colorScheme.onSurface
                    } else {
                        MaterialTheme.colorScheme.onSurfaceVariant
                    },
                )
                if (statusBadge != null) {
                    statusBadge()
                } else if (!enabled && !disabledCaption.isNullOrBlank()) {
                    Text(
                        text = disabledCaption,
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.primary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
            Spacer(modifier = Modifier.width(8.dp))
            Text(
                text = valueText,
                style = MaterialTheme.typography.bodyMedium,
                fontFamily = FontFamily.Monospace,
                fontWeight = FontWeight.SemiBold,
                color = if (enabled) {
                    MaterialTheme.colorScheme.onSurface
                } else {
                    MaterialTheme.colorScheme.onSurfaceVariant
                },
            )
        }
        Slider(
            value = value.coerceIn(valueRange.start, valueRange.endInclusive),
            onValueChange = onValueChange,
            valueRange = valueRange,
            enabled = enabled,
            modifier = Modifier.fillMaxWidth(),
        )
    }
}

@Composable
private fun ProtocolLogRow(entry: ProtocolLogEntry) {
    val dirLabel = when (entry.direction) {
        LogDirection.RX -> "RX"
        LogDirection.TX -> "TX"
        LogDirection.SYS -> "SYS"
    }
    val dirColor = when (entry.direction) {
        LogDirection.RX -> Color(0xFF2563EB)
        LogDirection.TX -> Color(0xFF16A34A)
        LogDirection.SYS -> Color(0xFFD97706)
    }
    val line = if (entry.hex.isBlank()) {
        "[#${entry.seq}] [$dirLabel] [${entry.characteristic}] ${entry.decoded}"
    } else {
        "[#${entry.seq}] [$dirLabel] [${entry.characteristic}] ${entry.hex} | ${entry.decoded}"
    }
    Text(
        text = line,
        fontFamily = FontFamily.Monospace,
        fontSize = 11.sp,
        lineHeight = 15.sp,
        color = dirColor,
    )
}
