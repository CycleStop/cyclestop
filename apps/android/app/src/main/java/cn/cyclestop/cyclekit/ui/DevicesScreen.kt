package cn.cyclestop.cyclekit.ui

import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import cn.cyclestop.cyclekit.ble.BleUuidConstants
import cn.cyclestop.cyclekit.ble.FtmsFeatureParser
import cn.cyclestop.cyclekit.ride.RideUiSnapshot
import cn.cyclestop.cyclekit.ride.ScannedBleDevice
import cn.cyclestop.cyclekit.ui.components.WorkbenchIcon
import cn.cyclestop.cyclekit.ui.components.WorkbenchIcons
import cn.cyclestop.cyclekit.ui.theme.CycleStopRadii
import cn.cyclestop.cyclekit.ui.theme.CycleStopTheme
import cn.cyclestop.cyclekit.ui.theme.CycleStopZones
import cn.cyclestop.cyclekit.ui.theme.tabularStyle
import kotlinx.coroutines.delay
import kotlin.math.roundToInt

enum class BleDeviceRole(val label: String, val badge: String) {
    TRAINER("智能骑行台", "骑行台"),
    HEART_RATE("心率带", "心率"),
    POWER_METER("功率计", "功率计"),
    SPEED_CADENCE("速踏传感器", "速踏"),
}

/**
 * Infers supported BLE peripheral roles ordered by strict priority (`TRAINER` > `HEART_RATE` >
 * `POWER_METER` > `SPEED_CADENCE`) from exact standard GATT service UUIDs and trainer-specific
 * model prefixes.
 *
 * Safeguards:
 * - Uses exact canonical 16-bit / 128-bit GATT UUID matching (never bare substring `.contains`).
 * - Fixes multi-UUID trainers such as Wahoo KICKR ROLLR advertising `0x1818` before `0x1826`
 *   (or omitting `0x1826` in the compact 31-byte ADV payload).
 * - Never promotes pure Heart Rate (`0x180D`) or Speed/Cadence (`0x1816`) accessories or
 *   non-trainer power meters (e.g. Magene P715/P505, CYCPLUS H1/C3) to `TRAINER`.
 */
internal fun detectBleDeviceRoles(
    serviceUuids: List<String>,
    deviceName: String = "",
): List<BleDeviceRole> {
    var hasTrainer = false
    var hasHr = false
    var hasPower = false
    var hasCsc = false
    for (rawUuid in serviceUuids) {
        when (canonicalizeStandardBleUuid(rawUuid)) {
            FTMS_UUID_CANONICAL, FEC_UUID_CANONICAL -> hasTrainer = true
            HR_UUID_CANONICAL -> hasHr = true
            CPS_UUID_CANONICAL -> hasPower = true
            CSC_UUID_CANONICAL -> hasCsc = true
        }
    }
    // Name heuristic is strictly limited to non-HR / non-CSC-only devices so HR straps and
    // speed/cadence pods (even from trainer brands) are never misclassified as smart trainers.
    val isPureHrOrCscAccessory = (hasHr || hasCsc) && !hasPower && !hasTrainer
    if (!hasTrainer && !isPureHrOrCscAccessory && isKnownSmartTrainerName(deviceName)) {
        hasTrainer = true
    }
    return buildList {
        if (hasTrainer) add(BleDeviceRole.TRAINER)
        if (hasHr) add(BleDeviceRole.HEART_RATE)
        if (hasPower) add(BleDeviceRole.POWER_METER)
        if (hasCsc) add(BleDeviceRole.SPEED_CADENCE)
    }
}

private val FTMS_UUID_CANONICAL: String = BleUuidConstants.normalizeUuid(BleUuidConstants.FTMS_SERVICE_UUID.toString())
private val FEC_UUID_CANONICAL: String = BleUuidConstants.normalizeUuid(BleUuidConstants.FEC_SERVICE_UUID.toString())
private val HR_UUID_CANONICAL: String = BleUuidConstants.normalizeUuid(BleUuidConstants.HEART_RATE_SERVICE_UUID.toString())
private val CPS_UUID_CANONICAL: String = BleUuidConstants.normalizeUuid(BleUuidConstants.CPS_SERVICE_UUID.toString())
private val CSC_UUID_CANONICAL: String = BleUuidConstants.normalizeUuid(BleUuidConstants.CSC_SERVICE_UUID.toString())

private val SHORT_16BIT_UUID_RE = Regex("^(?:0x)?([0-9a-f]{4})$")

private fun canonicalizeStandardBleUuid(raw: String): String {
    val norm = BleUuidConstants.normalizeUuid(raw)
    val shortMatch = SHORT_16BIT_UUID_RE.matchEntire(norm)
    return if (shortMatch != null) {
        "0000${shortMatch.groupValues[1]}-0000-1000-8000-00805f9b34fb"
    } else {
        norm
    }
}

private val KNOWN_SMART_TRAINER_KEYWORDS = listOf(
    "kickr",
    "rollr",
    "tacx",
    "magene t",
    "gravat",
    "thinkrider",
    "cycplus t",
    "cycplus r",
    "direto",
    "suito",
    "justo",
    "saris",
    "hammer",
    "jetblack",
    "zwift hub",
    "xplova",
    "noza",
    "ftms",
    "trainer",
    "virtual-ftms",
)

private fun isKnownSmartTrainerName(deviceName: String): Boolean {
    val lower = deviceName.trim().lowercase()
    if (lower.isEmpty()) return false
    return KNOWN_SMART_TRAINER_KEYWORDS.any { keyword -> lower.contains(keyword) }
}

/**
 * Global G1 hardware popover dialog (1:1 Desktop `DevicePopover.tsx` parity).
 * Opens from the topbar G1 trigger or LaunchModal pending-launch gate on any page.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun DevicePopoverDialog(
    rideState: RideUiSnapshot,
    pendingLaunch: PendingLaunchRequest? = null,
    isScanning: Boolean = false,
    onRequestPermissions: () -> Unit,
    onStartScan: () -> Unit,
    onStopScan: () -> Unit,
    onConnectTrainer: (String) -> Unit,
    onConnectHr: (String) -> Unit,
    onConnectCps: (String) -> Unit,
    onConnectCsc: (String) -> Unit,
    onSetControllableEnabled: (Boolean) -> Unit,
    onSetSafetyMaxErgWatts: (Int) -> Unit,
    onDisconnectAll: () -> Unit,
    onContinuePendingLaunch: (ActiveRideConfig) -> Unit = {},
    onClearPendingLaunch: () -> Unit = {},
    onDismiss: () -> Unit,
) {
    val cs = CycleStopTheme.colors
    val trainerConnected = rideState.trainerAddress != null
    val hrConnected = rideState.hrAddress != null
    val cpsConnected = rideState.cpsAddress != null
    val cscConnected = rideState.cscAddress != null
    val simControlReady = pendingLaunch?.kind != RideLaunchKind.ROUTE_SIM || rideState.controlEnabled
    val readyToContinue = pendingLaunch != null && trainerConnected && simControlReady

    var confirmDisconnectTrainer by remember { mutableStateOf(false) }
    var auxExpanded by rememberSaveable { mutableStateOf(cpsConnected || cscConnected) }
    var safetyExpanded by rememberSaveable { mutableStateOf(false) }
    var maxWattsSlider by remember(rideState.maxErgWatts) {
        mutableFloatStateOf(rideState.maxErgWatts.coerceIn(100, 2000).toFloat())
    }

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false),
    ) {
        Surface(
            color = cs.card,
            shape = RoundedCornerShape(CycleStopRadii.xl),
            border = BorderStroke(1.dp, cs.borderStrong),
            shadowElevation = 16.dp,
            modifier = Modifier
                .padding(horizontal = 20.dp, vertical = 16.dp)
                .widthIn(max = 560.dp)
                .heightIn(max = 560.dp)
                .fillMaxWidth(),
        ) {
            Column(modifier = Modifier.fillMaxWidth()) {
                // Optional Pending Launch Banner (Desktop wb-device-popover__pending)
                if (pendingLaunch != null) {
                    val kindLabel = when (pendingLaunch.kind) {
                        RideLaunchKind.WORKOUT_ERG -> "结构化课程"
                        RideLaunchKind.ROUTE_SIM -> "赛段挑战"
                        RideLaunchKind.FREE_RIDE -> "自由骑行"
                    }
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .background(cs.anchor)
                            .padding(horizontal = 18.dp, vertical = 12.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text(
                                text = "待发车 · $kindLabel",
                                color = cs.red,
                                fontSize = 11.sp,
                                fontWeight = FontWeight.ExtraBold,
                            )
                            Text(
                                text = pendingLaunch.title,
                                color = cs.anchorInk,
                                fontSize = 14.sp,
                                fontWeight = FontWeight.ExtraBold,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            if (pendingLaunch.sceneLabel.isNotBlank()) {
                                Text(
                                    text = pendingLaunch.sceneLabel,
                                    color = cs.anchorMuted,
                                    fontSize = 11.sp,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                        Surface(
                            color = if (readyToContinue) cs.okSoft else cs.warnSoft,
                            shape = RoundedCornerShape(CycleStopRadii.pill),
                        ) {
                            Text(
                                text = if (readyToContinue) "已就绪" else "差骑行台",
                                color = if (readyToContinue) cs.ok else cs.warn,
                                fontSize = 11.sp,
                                fontWeight = FontWeight.ExtraBold,
                                modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
                            )
                        }
                    }
                }

                // Header (NO :ride PID developer jargon!)
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 18.dp, vertical = 12.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(
                            text = "训练设备",
                            color = cs.ink,
                            fontSize = 17.sp,
                            fontWeight = FontWeight.ExtraBold,
                        )
                        Text(
                            text = "FTMS/FE-C 骑行台 · BLE 心率 · 功率/踏频",
                            color = cs.ink2,
                            fontSize = 11.sp,
                        )
                    }
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        OutlinedButton(
                            onClick = if (isScanning) onStopScan else onStartScan,
                            shape = RoundedCornerShape(CycleStopRadii.sm),
                            modifier = Modifier.heightIn(min = 40.dp),
                        ) {
                            WorkbenchIcon(WorkbenchIcons.Radio, tint = cs.ink, size = 14.dp)
                            Spacer(Modifier.width(5.dp))
                            Text(
                                text = if (isScanning) "停止扫描" else "扫描附近",
                                fontSize = 12.sp,
                                fontWeight = FontWeight.Bold,
                            )
                        }
                        OutlinedButton(
                            onClick = onDismiss,
                            shape = RoundedCornerShape(CycleStopRadii.sm),
                            modifier = Modifier.heightIn(min = 40.dp),
                        ) {
                            WorkbenchIcon(WorkbenchIcons.X, tint = cs.ink, size = 15.dp)
                        }
                    }
                }

                HorizontalDivider(color = cs.divider)

                // Scrollable device cards & scan list
                Column(
                    modifier = Modifier
                        .weight(1f, fill = false)
                        .fillMaxWidth()
                        .verticalScroll(rememberScrollState())
                        .padding(horizontal = 16.dp, vertical = 12.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    if (!rideState.controlEnabled) {
                        Surface(
                            color = cs.redSoft,
                            shape = RoundedCornerShape(CycleStopRadii.md),
                            border = BorderStroke(1.dp, cs.redBorder),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Text(
                                text = "控阻安全门禁已生效：${rideState.controlDisabledReason ?: "控阻引擎未就绪"}",
                                color = cs.red,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.Bold,
                                modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                            )
                        }
                    }

                    // Card 1: Smart Trainer (wb-dev-card)
                    Surface(
                        color = cs.bg,
                        shape = RoundedCornerShape(CycleStopRadii.lg),
                        border = BorderStroke(1.dp, if (trainerConnected) cs.okDot.copy(alpha = 0.55f) else cs.border),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Column(
                            modifier = Modifier.padding(12.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Row(
                                    modifier = Modifier.weight(1f),
                                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Surface(
                                        color = if (trainerConnected) cs.okSoft else cs.offSoft,
                                        shape = RoundedCornerShape(CycleStopRadii.sm),
                                        modifier = Modifier.size(34.dp),
                                    ) {
                                        Box(contentAlignment = Alignment.Center) {
                                            WorkbenchIcon(
                                                imageVector = WorkbenchIcons.Bike,
                                                tint = if (trainerConnected) cs.ok else cs.off,
                                                size = 18.dp,
                                            )
                                        }
                                    }
                                    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                        Row(
                                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                                            verticalAlignment = Alignment.CenterVertically,
                                        ) {
                                            Text(
                                                text = "智能骑行台",
                                                color = cs.ink,
                                                fontSize = 14.sp,
                                                fontWeight = FontWeight.ExtraBold,
                                            )
                                            StatusTagPill(
                                                label = if (trainerConnected) "已连接" else if (isScanning) "扫描中" else "未连接",
                                                bgColor = if (trainerConnected) cs.okSoft else cs.offSoft,
                                                textColor = if (trainerConnected) cs.ok else cs.off,
                                            )
                                            if (trainerConnected) {
                                                StatusTagPill(
                                                    label = if (rideState.controllableEnabled) "ERG / SIM" else "只读",
                                                    bgColor = if (rideState.controllableEnabled) cs.infoSoft else cs.warnSoft,
                                                    textColor = if (rideState.controllableEnabled) cs.info else cs.warn,
                                                )
                                            }
                                        }
                                        val disSubtitle = listOfNotNull(
                                            rideState.trainerManufacturer?.takeIf { it.isNotBlank() },
                                            rideState.trainerModel?.takeIf { it.isNotBlank() },
                                            rideState.trainerFirmware?.takeIf { it.isNotBlank() }?.let { "FW $it" },
                                        ).joinToString(" · ").ifBlank {
                                            if (trainerConnected) {
                                                rideState.trainerAddress.orEmpty()
                                            } else {
                                                "FTMS / FE-C 智能直驱台"
                                            }
                                        }
                                        Text(
                                            text = disSubtitle,
                                            color = cs.ink2,
                                            fontSize = 11.sp,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                        if (trainerConnected) {
                                            Text(
                                                text = "${rideState.powerW} W · ${rideState.cadenceRpm} rpm",
                                                style = tabularStyle(
                                                    TextStyle(
                                                        color = cs.ok,
                                                        fontSize = 12.sp,
                                                        fontWeight = FontWeight.Bold,
                                                    ),
                                                ),
                                            )
                                        }
                                    }
                                }

                                if (trainerConnected) {
                                    OutlinedButton(
                                        onClick = {
                                            if (!confirmDisconnectTrainer) {
                                                confirmDisconnectTrainer = true
                                            } else {
                                                confirmDisconnectTrainer = false
                                                onDisconnectAll()
                                            }
                                        },
                                        border = BorderStroke(
                                            1.dp,
                                            if (confirmDisconnectTrainer) cs.red else cs.borderStrong,
                                        ),
                                        shape = RoundedCornerShape(CycleStopRadii.sm),
                                        modifier = Modifier.heightIn(min = 40.dp),
                                    ) {
                                        Text(
                                            text = if (confirmDisconnectTrainer) "确认断开全部" else "断开全部",
                                            color = if (confirmDisconnectTrainer) cs.red else cs.ink,
                                            fontSize = 12.sp,
                                            fontWeight = FontWeight.Bold,
                                        )
                                    }
                                } else {
                                    Button(
                                        onClick = onStartScan,
                                        colors = ButtonDefaults.buttonColors(
                                            containerColor = cs.anchor,
                                            contentColor = cs.anchorInk,
                                        ),
                                        shape = RoundedCornerShape(CycleStopRadii.sm),
                                        modifier = Modifier.heightIn(min = 40.dp),
                                    ) {
                                        Text("发现", fontSize = 12.sp, fontWeight = FontWeight.Bold)
                                    }
                                }
                            }
                        }
                    }

                    // Card 2: Heart Rate Monitor (wb-dev-card)
                    Surface(
                        color = cs.bg,
                        shape = RoundedCornerShape(CycleStopRadii.lg),
                        border = BorderStroke(1.dp, if (hrConnected) cs.okDot.copy(alpha = 0.5f) else cs.border),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(12.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Row(
                                modifier = Modifier.weight(1f),
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Surface(
                                    color = if (hrConnected) cs.okSoft else cs.offSoft,
                                    shape = RoundedCornerShape(CycleStopRadii.sm),
                                    modifier = Modifier.size(34.dp),
                                ) {
                                    Box(contentAlignment = Alignment.Center) {
                                        WorkbenchIcon(
                                            imageVector = WorkbenchIcons.HeartPulse,
                                            tint = if (hrConnected) cs.ok else cs.off,
                                            size = 18.dp,
                                        )
                                    }
                                }
                                Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                    Row(
                                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        Text("心率监测器", color = cs.ink, fontSize = 14.sp, fontWeight = FontWeight.ExtraBold)
                                        StatusTagPill(
                                            label = if (hrConnected) "已连接" else "未连接",
                                            bgColor = if (hrConnected) cs.okSoft else cs.offSoft,
                                            textColor = if (hrConnected) cs.ok else cs.off,
                                        )
                                    }
                                    Text(
                                        text = rideState.hrAddress ?: "BLE HR · 0x180D",
                                        color = cs.ink2,
                                        fontSize = 11.sp,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                            }
                            Text(
                                text = if (rideState.heartRateBpm > 0) "${rideState.heartRateBpm} bpm" else "—",
                                style = tabularStyle(
                                    TextStyle(
                                        color = if (rideState.heartRateBpm > 0) cs.red else cs.ink3,
                                        fontSize = 15.sp,
                                        fontWeight = FontWeight.ExtraBold,
                                    ),
                                ),
                            )
                        }
                    }

                    // Collapsible Aux Sensors (CPS Power Meter & CSC Speed/Cadence)
                    Surface(
                        color = cs.bg,
                        shape = RoundedCornerShape(CycleStopRadii.lg),
                        border = BorderStroke(1.dp, cs.border),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Column(
                            modifier = Modifier.padding(12.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable { auxExpanded = !auxExpanded }
                                    .padding(vertical = 2.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    text = "独立功率计 / 速踏传感器${if (cpsConnected || cscConnected) "（已连）" else ""}",
                                    color = cs.ink,
                                    fontSize = 13.sp,
                                    fontWeight = FontWeight.Bold,
                                )
                                Text(
                                    text = if (auxExpanded) "收起 ▲" else "展开 ▼",
                                    color = cs.info,
                                    fontSize = 11.sp,
                                    fontWeight = FontWeight.Bold,
                                )
                            }
                            if (auxExpanded) {
                                AuxSensorRowCompact(
                                    title = "独立功率计 (CPS)",
                                    address = rideState.cpsAddress,
                                    liveValue = if (cpsConnected) "${rideState.powerW} W" else "未连接",
                                    valueColor = if (cpsConnected) cs.info else cs.ink3,
                                )
                                AuxSensorRowCompact(
                                    title = "速度踏频 (CSC)",
                                    address = rideState.cscAddress,
                                    liveValue = if (cscConnected) "${rideState.cadenceRpm} rpm" else "未连接",
                                    valueColor = if (cscConnected) cs.ok else cs.ink3,
                                )
                            }
                        }
                    }

                    // Nearby Scanned BLE Devices (auto-detected primary role + single clear Connect button)
                    if (rideState.scannedDevices.isNotEmpty() || isScanning) {
                        Surface(
                            color = cs.bg,
                            shape = RoundedCornerShape(CycleStopRadii.lg),
                            border = BorderStroke(1.dp, cs.border),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Column(
                                modifier = Modifier.padding(12.dp),
                                verticalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(
                                        text = "附近设备（${rideState.scannedDevices.size}）",
                                        color = cs.ink,
                                        fontSize = 13.sp,
                                        fontWeight = FontWeight.ExtraBold,
                                    )
                                    Text(
                                        text = "蓝牙权限",
                                        color = cs.info,
                                        fontSize = 11.sp,
                                        fontWeight = FontWeight.Bold,
                                        modifier = Modifier.clickable(onClick = onRequestPermissions),
                                    )
                                }
                                if (rideState.scannedDevices.isEmpty()) {
                                    Text(
                                        text = "正在扫描附近 BLE 骑行台、心率带与传感器，请轻踩曲柄唤醒设备…",
                                        color = cs.ink2,
                                        fontSize = 12.sp,
                                    )
                                } else {
                                    val connectedAddresses = remember(
                                        rideState.trainerAddress,
                                        rideState.hrAddress,
                                        rideState.cpsAddress,
                                        rideState.cscAddress,
                                    ) {
                                        setOfNotNull(
                                            rideState.trainerAddress?.uppercase(),
                                            rideState.hrAddress?.uppercase(),
                                            rideState.cpsAddress?.uppercase(),
                                            rideState.cscAddress?.uppercase(),
                                        )
                                    }
                                    rideState.scannedDevices.forEach { device ->
                                        SmartScannedDeviceRow(
                                            device = device,
                                            isAlreadyConnected = connectedAddresses.contains(device.address.uppercase()),
                                            onConnectTrainer = { onConnectTrainer(device.address) },
                                            onConnectHr = { onConnectHr(device.address) },
                                            onConnectCps = { onConnectCps(device.address) },
                                            onConnectCsc = { onConnectCsc(device.address) },
                                        )
                                    }
                                }
                            }
                        }
                    }

                    // Collapsible Hardware Safety Guardrails
                    Surface(
                        color = cs.bg,
                        shape = RoundedCornerShape(CycleStopRadii.lg),
                        border = BorderStroke(1.dp, cs.border),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Column(
                            modifier = Modifier.padding(12.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable { safetyExpanded = !safetyExpanded }
                                    .padding(vertical = 2.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    text = "硬件安全护栏 · ${if (rideState.controllableEnabled) "可控阻" else "只读"} · 上限 ${rideState.maxErgWatts}W",
                                    color = cs.ink,
                                    fontSize = 13.sp,
                                    fontWeight = FontWeight.Bold,
                                )
                                Text(
                                    text = if (safetyExpanded) "收起 ▲" else "展开 ▼",
                                    color = cs.info,
                                    fontSize = 11.sp,
                                    fontWeight = FontWeight.Bold,
                                )
                            }
                            if (safetyExpanded) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text("可控阻力开关", color = cs.ink, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                                        Text(
                                            text = if (rideState.controllableEnabled) "允许 ERG / SIM 控阻写入" else "已阻断全部控阻写入",
                                            color = cs.ink2,
                                            fontSize = 11.sp,
                                        )
                                    }
                                    Switch(
                                        checked = rideState.controllableEnabled,
                                        onCheckedChange = onSetControllableEnabled,
                                    )
                                }
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text("安全功率上限 (100–2000W)", color = cs.ink, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                                    Text(
                                        text = "${maxWattsSlider.roundToInt()} W",
                                        style = tabularStyle(TextStyle(color = cs.red, fontSize = 14.sp, fontWeight = FontWeight.ExtraBold)),
                                    )
                                }
                                Slider(
                                    value = maxWattsSlider,
                                    onValueChange = { maxWattsSlider = (it / 25f).roundToInt() * 25f },
                                    onValueChangeFinished = {
                                        onSetSafetyMaxErgWatts(maxWattsSlider.roundToInt().coerceIn(100, 2000))
                                    },
                                    valueRange = 100f..2000f,
                                )
                            }
                        }
                    }

                    // Compact ColorOS Keepalive Guide
                    ColorOsKeepaliveCard()
                }

                HorizontalDivider(color = cs.divider)

                // Footer (Pending Launch CTA or status note)
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(cs.subtle)
                        .padding(horizontal = 18.dp, vertical = 12.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    if (pendingLaunch != null) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = if (trainerConnected) {
                                    "骑行台已就绪，点击下方按钮立即发车"
                                } else {
                                    "请先连接智能骑行台，连接成功后即可立即发车"
                                },
                                color = cs.ink2,
                                fontSize = 12.sp,
                                modifier = Modifier.weight(1f),
                            )
                            OutlinedButton(
                                onClick = onClearPendingLaunch,
                                shape = RoundedCornerShape(CycleStopRadii.sm),
                                modifier = Modifier.heightIn(min = 38.dp),
                            ) {
                                Text("取消", fontSize = 12.sp)
                            }
                        }
                        Button(
                            onClick = {
                                val config = pendingLaunch.config
                                onDismiss()
                                onContinuePendingLaunch(config)
                            },
                            enabled = readyToContinue,
                            colors = ButtonDefaults.buttonColors(
                                containerColor = cs.red,
                                contentColor = cs.redInk,
                            ),
                            shape = RoundedCornerShape(CycleStopRadii.md),
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = 48.dp),
                        ) {
                            WorkbenchIcon(WorkbenchIcons.Play, tint = cs.redInk, size = 15.dp)
                            Spacer(Modifier.width(6.dp))
                            Text("立即开始骑行", fontSize = 15.sp, fontWeight = FontWeight.ExtraBold)
                        }
                    } else {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = if (isScanning) {
                                    "正在扫描附近 BLE 设备…"
                                } else {
                                    "已绑定设备启动时自动回连 · 骑行中亦可随时重连硬件"
                                },
                                color = cs.ink2,
                                fontSize = 11.sp,
                                modifier = Modifier.weight(1f),
                            )
                            if (rideState.scannedDevices.isEmpty() && !isScanning) {
                                Text(
                                    text = "权限设置",
                                    color = cs.info,
                                    fontSize = 11.sp,
                                    fontWeight = FontWeight.Bold,
                                    modifier = Modifier.clickable(onClick = onRequestPermissions),
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

/**
 * Full-state BLE Device Connection tab content hosted inside [cn.cyclestop.cyclekit.ui.shell.TopPullDownSheet]:
 * - 15s BLE scan countdown state machine (`scanWindowSeconds = 15`) with auto-stop
 * - FTMS `0x2ACC` SIM grade capability indicator (`SIM 变坡支持` vs amber `不支持 SIM`)
 * - In-place per-device 2-step disconnect confirmation (`确认断开 | 取消`)
 * - `pendingLaunch` continuation banner turning emerald (`✓ 骑行台已就绪 · 立即继续发车 →`) once ready
 * - Bottom quiet auto-reconnect reminder + collapsible aux sensors / safety guardrails / ColorOS guide
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun DevicesTopSheetContent(
    rideState: RideUiSnapshot,
    pendingLaunch: PendingLaunchRequest? = null,
    isScanning: Boolean = false,
    scanWindowSeconds: Int = 15,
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
    onContinuePendingLaunch: (ActiveRideConfig) -> Unit = {},
    onClearPendingLaunch: () -> Unit = {},
    modifier: Modifier = Modifier,
) {
    val cs = CycleStopTheme.colors
    val trainerConnected = rideState.trainerAddress != null
    val hrConnected = rideState.hrAddress != null
    val cpsConnected = rideState.cpsAddress != null
    val cscConnected = rideState.cscAddress != null
    val requiresSim = pendingLaunch?.kind == RideLaunchKind.ROUTE_SIM
    val simControlReady = !requiresSim || (rideState.controlEnabled && rideState.trainerSimSupported)
    val readyToContinue = pendingLaunch != null && trainerConnected && simControlReady

    var scanRemainingSec by remember { mutableIntStateOf(scanWindowSeconds.coerceAtLeast(5)) }
    LaunchedEffect(isScanning, scanWindowSeconds) {
        if (isScanning) {
            var remaining = scanWindowSeconds.coerceAtLeast(5)
            scanRemainingSec = remaining
            while (remaining > 0) {
                delay(1_000L)
                remaining -= 1
                scanRemainingSec = remaining
            }
            onStopScan()
        } else {
            scanRemainingSec = scanWindowSeconds.coerceAtLeast(5)
        }
    }

    var confirmingDisconnectAddress by remember { mutableStateOf<String?>(null) }
    var confirmDisconnectAll by remember { mutableStateOf(false) }
    var auxExpanded by rememberSaveable { mutableStateOf(cpsConnected || cscConnected) }
    var safetyExpanded by rememberSaveable { mutableStateOf(false) }
    var maxWattsSlider by remember(rideState.maxErgWatts) {
        mutableFloatStateOf(rideState.maxErgWatts.coerceIn(100, 2000).toFloat())
    }

    Column(
        modifier = modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        // Pending Launch Continuation Banner
        if (pendingLaunch != null) {
            Surface(
                color = if (readyToContinue) cs.okSoft else cs.anchor,
                shape = RoundedCornerShape(CycleStopRadii.lg),
                border = BorderStroke(
                    1.dp,
                    if (readyToContinue) cs.okDot else if (trainerConnected && !simControlReady) cs.warnDot else cs.anchorLine,
                ),
                modifier = Modifier
                    .fillMaxWidth()
                    .then(
                        if (readyToContinue) {
                            Modifier.clickable { onContinuePendingLaunch(pendingLaunch.config) }
                        } else {
                            Modifier
                        },
                    ),
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 14.dp, vertical = 12.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(
                            text = when {
                                readyToContinue -> "✓ 骑行台已就绪 · 立即继续发车 →"
                                trainerConnected && !simControlReady -> "待发车：${pendingLaunch.title} · 当前骑行台不支持 SIM 变坡"
                                else -> "待发车：${pendingLaunch.title} · 请先连接智能骑行台"
                            },
                            color = if (readyToContinue) cs.ok else cs.anchorInk,
                            fontSize = 13.5.sp,
                            fontWeight = FontWeight.ExtraBold,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                        if (!readyToContinue && pendingLaunch.sceneLabel.isNotBlank()) {
                            Text(
                                text = pendingLaunch.sceneLabel,
                                color = cs.anchorMuted,
                                fontSize = 11.sp,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                    Spacer(Modifier.width(8.dp))
                    if (readyToContinue) {
                        Button(
                            onClick = { onContinuePendingLaunch(pendingLaunch.config) },
                            colors = ButtonDefaults.buttonColors(
                                containerColor = cs.okDot,
                                contentColor = Color.White,
                            ),
                            shape = RoundedCornerShape(CycleStopRadii.sm),
                            modifier = Modifier.heightIn(min = 38.dp),
                        ) {
                            Text("继续发车", fontSize = 12.sp, fontWeight = FontWeight.ExtraBold)
                        }
                    } else {
                        OutlinedButton(
                            onClick = onClearPendingLaunch,
                            shape = RoundedCornerShape(CycleStopRadii.sm),
                            modifier = Modifier.heightIn(min = 36.dp),
                        ) {
                            Text("取消", color = cs.anchorInk, fontSize = 11.5.sp)
                        }
                    }
                }
            }
        }

        // Top Action Bar: 15s BLE Scan Countdown + Permissions + Disconnect All fallback
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Button(
                    onClick = if (isScanning) onStopScan else onStartScan,
                    colors = ButtonDefaults.buttonColors(
                        containerColor = if (isScanning) cs.subtle else cs.anchor,
                        contentColor = if (isScanning) cs.ink else cs.anchorInk,
                    ),
                    shape = RoundedCornerShape(CycleStopRadii.sm),
                    modifier = Modifier.heightIn(min = 42.dp),
                ) {
                    WorkbenchIcon(
                        imageVector = WorkbenchIcons.Radio,
                        tint = if (isScanning) cs.red else cs.anchorInk,
                        size = 14.dp,
                    )
                    Spacer(Modifier.width(6.dp))
                    Text(
                        text = if (isScanning) "扫描中 ${scanRemainingSec}s…" else "扫描附近设备",
                        style = tabularStyle(TextStyle(fontSize = 12.5.sp, fontWeight = FontWeight.Bold)),
                    )
                }

                OutlinedButton(
                    onClick = onRequestPermissions,
                    shape = RoundedCornerShape(CycleStopRadii.sm),
                    modifier = Modifier.heightIn(min = 42.dp),
                ) {
                    Text("蓝牙权限", fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                }
            }

            if (trainerConnected || hrConnected || cpsConnected || cscConnected) {
                if (confirmDisconnectAll) {
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        OutlinedButton(
                            onClick = { confirmDisconnectAll = false },
                            shape = RoundedCornerShape(CycleStopRadii.sm),
                            modifier = Modifier.heightIn(min = 38.dp),
                        ) {
                            Text("取消", fontSize = 11.5.sp)
                        }
                        Button(
                            onClick = {
                                confirmDisconnectAll = false
                                confirmingDisconnectAddress = null
                                onDisconnectAll()
                            },
                            colors = ButtonDefaults.buttonColors(containerColor = cs.red, contentColor = cs.redInk),
                            shape = RoundedCornerShape(CycleStopRadii.sm),
                            modifier = Modifier.heightIn(min = 38.dp),
                        ) {
                            Text("确认全断", fontSize = 11.5.sp, fontWeight = FontWeight.Bold)
                        }
                    }
                } else {
                    OutlinedButton(
                        onClick = { confirmDisconnectAll = true },
                        shape = RoundedCornerShape(CycleStopRadii.sm),
                        modifier = Modifier.heightIn(min = 38.dp),
                    ) {
                        Text("断开全部", fontSize = 11.5.sp, color = cs.ink2)
                    }
                }
            }
        }

        if (!rideState.controlEnabled) {
            Surface(
                color = cs.redSoft,
                shape = RoundedCornerShape(CycleStopRadii.md),
                border = BorderStroke(1.dp, cs.redBorder),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(
                    text = "控阻安全门禁已生效：${rideState.controlDisabledReason ?: "控阻引擎未就绪"}",
                    color = cs.red,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Bold,
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                )
            }
        }

        // Card 1: Smart Trainer with FTMS 0x2ACC SIM indicator + Per-Device 2-step Disconnect
        Surface(
            color = cs.bg,
            shape = RoundedCornerShape(CycleStopRadii.lg),
            border = BorderStroke(
                1.dp,
                when {
                    trainerConnected && !rideState.trainerSimSupported -> cs.warnDot.copy(alpha = 0.7f)
                    trainerConnected -> cs.okDot.copy(alpha = 0.55f)
                    else -> cs.border
                },
            ),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(
                modifier = Modifier.padding(12.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Row(
                        modifier = Modifier.weight(1f),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Surface(
                            color = if (trainerConnected) cs.okSoft else cs.offSoft,
                            shape = RoundedCornerShape(CycleStopRadii.sm),
                            modifier = Modifier.size(34.dp),
                        ) {
                            Box(contentAlignment = Alignment.Center) {
                                WorkbenchIcon(
                                    imageVector = WorkbenchIcons.Bike,
                                    tint = if (trainerConnected) cs.ok else cs.off,
                                    size = 18.dp,
                                )
                            }
                        }
                        Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                            FlowRow(
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                                verticalArrangement = Arrangement.spacedBy(4.dp),
                            ) {
                                Text(
                                    text = "智能骑行台",
                                    color = cs.ink,
                                    fontSize = 14.sp,
                                    fontWeight = FontWeight.ExtraBold,
                                )
                                StatusTagPill(
                                    label = if (trainerConnected) "已连接" else if (isScanning) "扫描中" else "未连接",
                                    bgColor = if (trainerConnected) cs.okSoft else cs.offSoft,
                                    textColor = if (trainerConnected) cs.ok else cs.off,
                                )
                                if (trainerConnected) {
                                    if (!rideState.controllableEnabled) {
                                        StatusTagPill(
                                            label = "只读遥测",
                                            bgColor = cs.warnSoft,
                                            textColor = cs.warn,
                                        )
                                    } else if (rideState.trainerSimSupported) {
                                        StatusTagPill(
                                            label = "SIM 变坡支持",
                                            bgColor = cs.infoSoft,
                                            textColor = cs.info,
                                        )
                                    } else {
                                        StatusTagPill(
                                            label = "不支持 SIM",
                                            bgColor = cs.warnSoft,
                                            textColor = cs.warn,
                                        )
                                    }
                                }
                            }
                            val disSubtitle = listOfNotNull(
                                rideState.trainerManufacturer?.takeIf { it.isNotBlank() },
                                rideState.trainerModel?.takeIf { it.isNotBlank() },
                                rideState.trainerFirmware?.takeIf { it.isNotBlank() }?.let { "FW $it" },
                            ).joinToString(" · ").ifBlank {
                                if (trainerConnected) rideState.trainerAddress.orEmpty() else "FTMS / FE-C 智能骑行台"
                            }
                            Text(
                                text = disSubtitle,
                                color = cs.ink2,
                                fontSize = 11.sp,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            if (trainerConnected) {
                                Text(
                                    text = "${rideState.powerW} W · ${rideState.cadenceRpm} rpm",
                                    style = tabularStyle(
                                        TextStyle(color = cs.ok, fontSize = 12.sp, fontWeight = FontWeight.Bold),
                                    ),
                                )
                            }
                        }
                    }

                    val trainerAddr = rideState.trainerAddress
                    if (trainerAddr != null) {
                        InlineDisconnectConfirmControl(
                            isConfirming = confirmingDisconnectAddress == trainerAddr,
                            onRequestConfirm = { confirmingDisconnectAddress = trainerAddr },
                            onCancel = { confirmingDisconnectAddress = null },
                            onConfirmDisconnect = {
                                confirmingDisconnectAddress = null
                                onDisconnectDevice(trainerAddr)
                            },
                        )
                    } else {
                        Button(
                            onClick = onStartScan,
                            colors = ButtonDefaults.buttonColors(
                                containerColor = cs.anchor,
                                contentColor = cs.anchorInk,
                            ),
                            shape = RoundedCornerShape(CycleStopRadii.sm),
                            modifier = Modifier.heightIn(min = 38.dp),
                        ) {
                            Text("发现", fontSize = 12.sp, fontWeight = FontWeight.Bold)
                        }
                    }
                }
                if (trainerConnected && !rideState.trainerSimSupported) {
                    Text(
                        text = "检测到该设备未开启 FTMS SIM 变坡能力（仅支持 ERG 课程模式，赛段沿坡模式将被拦截）。",
                        color = cs.warn,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
            }
        }

        // Card 2: Heart Rate Monitor with Per-Device 2-step Disconnect
        Surface(
            color = cs.bg,
            shape = RoundedCornerShape(CycleStopRadii.lg),
            border = BorderStroke(1.dp, if (hrConnected) cs.okDot.copy(alpha = 0.5f) else cs.border),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(12.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Row(
                    modifier = Modifier.weight(1f),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Surface(
                        color = if (hrConnected) cs.okSoft else cs.offSoft,
                        shape = RoundedCornerShape(CycleStopRadii.sm),
                        modifier = Modifier.size(34.dp),
                    ) {
                        Box(contentAlignment = Alignment.Center) {
                            WorkbenchIcon(
                                imageVector = WorkbenchIcons.HeartPulse,
                                tint = if (hrConnected) cs.ok else cs.off,
                                size = 18.dp,
                            )
                        }
                    }
                    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Row(
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text("心率监测器", color = cs.ink, fontSize = 14.sp, fontWeight = FontWeight.ExtraBold)
                            StatusTagPill(
                                label = if (hrConnected) "已连接" else "未连接",
                                bgColor = if (hrConnected) cs.okSoft else cs.offSoft,
                                textColor = if (hrConnected) cs.ok else cs.off,
                            )
                        }
                        Text(
                            text = rideState.hrAddress ?: "BLE HR · 0x180D",
                            color = cs.ink2,
                            fontSize = 11.sp,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Text(
                        text = if (rideState.heartRateBpm > 0) "${rideState.heartRateBpm} bpm" else "—",
                        style = tabularStyle(
                            TextStyle(
                                color = if (rideState.heartRateBpm > 0) cs.red else cs.ink3,
                                fontSize = 14.5.sp,
                                fontWeight = FontWeight.ExtraBold,
                            ),
                        ),
                    )
                    val hrAddr = rideState.hrAddress
                    if (hrAddr != null) {
                        InlineDisconnectConfirmControl(
                            isConfirming = confirmingDisconnectAddress == hrAddr,
                            onRequestConfirm = { confirmingDisconnectAddress = hrAddr },
                            onCancel = { confirmingDisconnectAddress = null },
                            onConfirmDisconnect = {
                                confirmingDisconnectAddress = null
                                onDisconnectDevice(hrAddr)
                            },
                        )
                    }
                }
            }
        }

        // Nearby Scanned Devices List
        if (rideState.scannedDevices.isNotEmpty() || isScanning) {
            Surface(
                color = cs.bg,
                shape = RoundedCornerShape(CycleStopRadii.lg),
                border = BorderStroke(1.dp, cs.border),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(
                    modifier = Modifier.padding(12.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(
                        text = "附近候选设备（${rideState.scannedDevices.size}）",
                        color = cs.ink,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.ExtraBold,
                    )
                    if (rideState.scannedDevices.isEmpty()) {
                        Text(
                            text = "正在扫描附近 BLE 骑行台、心率带与传感器，请轻踩曲柄唤醒设备…",
                            color = cs.ink2,
                            fontSize = 12.sp,
                        )
                    } else {
                        val connectedAddresses = remember(
                            rideState.trainerAddress,
                            rideState.hrAddress,
                            rideState.cpsAddress,
                            rideState.cscAddress,
                        ) {
                            setOfNotNull(
                                rideState.trainerAddress?.uppercase(),
                                rideState.hrAddress?.uppercase(),
                                rideState.cpsAddress?.uppercase(),
                                rideState.cscAddress?.uppercase(),
                            )
                        }
                        rideState.scannedDevices.forEach { device ->
                            SmartScannedDeviceRow(
                                device = device,
                                isAlreadyConnected = connectedAddresses.contains(device.address.uppercase()),
                                onConnectTrainer = { onConnectTrainer(device.address) },
                                onConnectHr = { onConnectHr(device.address) },
                                onConnectCps = { onConnectCps(device.address) },
                                onConnectCsc = { onConnectCsc(device.address) },
                            )
                        }
                    }
                }
            }
        }

        // Collapsible Aux Sensors (with per-device disconnect)
        Surface(
            color = cs.bg,
            shape = RoundedCornerShape(CycleStopRadii.lg),
            border = BorderStroke(1.dp, cs.border),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(
                modifier = Modifier.padding(12.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable { auxExpanded = !auxExpanded }
                        .padding(vertical = 2.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = "独立功率计 / 速踏传感器${if (cpsConnected || cscConnected) "（已连）" else ""}",
                        color = cs.ink,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.Bold,
                    )
                    Text(
                        text = if (auxExpanded) "收起 ▲" else "展开 ▼",
                        color = cs.info,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Bold,
                    )
                }
                if (auxExpanded) {
                    AuxSensorRowCompact(
                        title = "独立功率计 (CPS)",
                        address = rideState.cpsAddress,
                        liveValue = if (cpsConnected) "${rideState.powerW} W" else "未连接",
                        valueColor = if (cpsConnected) cs.info else cs.ink3,
                        confirmingAddress = confirmingDisconnectAddress,
                        onRequestDisconnect = { confirmingDisconnectAddress = it },
                        onCancelDisconnect = { confirmingDisconnectAddress = null },
                        onConfirmDisconnect = {
                            confirmingDisconnectAddress = null
                            onDisconnectDevice(it)
                        },
                    )
                    AuxSensorRowCompact(
                        title = "速度踏频 (CSC)",
                        address = rideState.cscAddress,
                        liveValue = if (cscConnected) "${rideState.cadenceRpm} rpm" else "未连接",
                        valueColor = if (cscConnected) cs.ok else cs.ink3,
                        confirmingAddress = confirmingDisconnectAddress,
                        onRequestDisconnect = { confirmingDisconnectAddress = it },
                        onCancelDisconnect = { confirmingDisconnectAddress = null },
                        onConfirmDisconnect = {
                            confirmingDisconnectAddress = null
                            onDisconnectDevice(it)
                        },
                    )
                }
            }
        }

        // Collapsible Hardware Safety Guardrails
        Surface(
            color = cs.bg,
            shape = RoundedCornerShape(CycleStopRadii.lg),
            border = BorderStroke(1.dp, cs.border),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(
                modifier = Modifier.padding(12.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable { safetyExpanded = !safetyExpanded }
                        .padding(vertical = 2.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = "硬件安全护栏 · ${if (rideState.controllableEnabled) "可控阻" else "只读"} · 上限 ${rideState.maxErgWatts}W",
                        color = cs.ink,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.Bold,
                    )
                    Text(
                        text = if (safetyExpanded) "收起 ▲" else "展开 ▼",
                        color = cs.info,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Bold,
                    )
                }
                if (safetyExpanded) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text("可控阻力开关", color = cs.ink, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                            Text(
                                text = if (rideState.controllableEnabled) "允许 ERG / SIM 控阻写入" else "已阻断全部控阻写入",
                                color = cs.ink2,
                                fontSize = 11.sp,
                            )
                        }
                        Switch(
                            checked = rideState.controllableEnabled,
                            onCheckedChange = onSetControllableEnabled,
                        )
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text("安全功率上限 (100–2000W)", color = cs.ink, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                        Text(
                            text = "${maxWattsSlider.roundToInt()} W",
                            style = tabularStyle(TextStyle(color = cs.red, fontSize = 14.sp, fontWeight = FontWeight.ExtraBold)),
                        )
                    }
                    Slider(
                        value = maxWattsSlider,
                        onValueChange = { maxWattsSlider = (it / 25f).roundToInt() * 25f },
                        onValueChangeFinished = {
                            onSetSafetyMaxErgWatts(maxWattsSlider.roundToInt().coerceIn(100, 2000))
                        },
                        valueRange = 100f..2000f,
                    )
                }
            }
        }

        ColorOsKeepaliveCard()

        // Bottom quiet reminder (Blueprint §1.4B)
        Text(
            text = "已绑定设备将在下次启动时自动回连",
            color = cs.ink3,
            fontSize = 11.5.sp,
            modifier = Modifier.padding(horizontal = 4.dp, vertical = 2.dp),
        )
    }
}

@Composable
private fun InlineDisconnectConfirmControl(
    isConfirming: Boolean,
    onRequestConfirm: () -> Unit,
    onCancel: () -> Unit,
    onConfirmDisconnect: () -> Unit,
) {
    val cs = CycleStopTheme.colors
    if (isConfirming) {
        Row(
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Button(
                onClick = onConfirmDisconnect,
                colors = ButtonDefaults.buttonColors(containerColor = cs.red, contentColor = cs.redInk),
                shape = RoundedCornerShape(CycleStopRadii.sm),
                modifier = Modifier.heightIn(min = 36.dp),
            ) {
                Text("确认断开", fontSize = 11.5.sp, fontWeight = FontWeight.Bold)
            }
            OutlinedButton(
                onClick = onCancel,
                shape = RoundedCornerShape(CycleStopRadii.sm),
                modifier = Modifier.heightIn(min = 36.dp),
            ) {
                Text("取消", fontSize = 11.5.sp)
            }
        }
    } else {
        OutlinedButton(
            onClick = onRequestConfirm,
            shape = RoundedCornerShape(CycleStopRadii.sm),
            modifier = Modifier.heightIn(min = 36.dp),
        ) {
            Text("断开", color = cs.ink, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
        }
    }
}

@Composable
private fun StatusTagPill(
    label: String,
    bgColor: Color,
    textColor: Color,
) {
    Surface(
        color = bgColor,
        shape = RoundedCornerShape(CycleStopRadii.pill),
    ) {
        Text(
            text = label,
            color = textColor,
            fontSize = 10.sp,
            fontWeight = FontWeight.ExtraBold,
            modifier = Modifier.padding(horizontal = 7.dp, vertical = 2.dp),
        )
    }
}

@Composable
private fun AuxSensorRowCompact(
    title: String,
    address: String?,
    liveValue: String,
    valueColor: Color,
    confirmingAddress: String? = null,
    onRequestDisconnect: ((String) -> Unit)? = null,
    onCancelDisconnect: (() -> Unit)? = null,
    onConfirmDisconnect: ((String) -> Unit)? = null,
) {
    val cs = CycleStopTheme.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .background(cs.subtle, RoundedCornerShape(CycleStopRadii.sm))
            .padding(horizontal = 10.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(title, color = cs.ink, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
            if (address != null) {
                Text(address, color = cs.ink3, fontSize = 10.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                text = liveValue,
                style = tabularStyle(TextStyle(color = valueColor, fontSize = 13.sp, fontWeight = FontWeight.Bold)),
            )
            if (address != null && onRequestDisconnect != null && onCancelDisconnect != null && onConfirmDisconnect != null) {
                InlineDisconnectConfirmControl(
                    isConfirming = confirmingAddress == address,
                    onRequestConfirm = { onRequestDisconnect(address) },
                    onCancel = onCancelDisconnect,
                    onConfirmDisconnect = { onConfirmDisconnect(address) },
                )
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun SmartScannedDeviceRow(
    device: ScannedBleDevice,
    isAlreadyConnected: Boolean = false,
    onConnectTrainer: () -> Unit,
    onConnectHr: () -> Unit,
    onConnectCps: () -> Unit,
    onConnectCsc: () -> Unit,
) {
    val cs = CycleStopTheme.colors
    val detectedRoles = remember(device.serviceUuids, device.name) {
        detectBleDeviceRoles(device.serviceUuids, device.name)
    }
    val primaryRole = detectedRoles.firstOrNull() ?: BleDeviceRole.TRAINER
    val extraRoles = if (detectedRoles.size > 1) detectedRoles.drop(1) else emptyList()

    fun connectFor(role: BleDeviceRole) {
        when (role) {
            BleDeviceRole.TRAINER -> onConnectTrainer()
            BleDeviceRole.HEART_RATE -> onConnectHr()
            BleDeviceRole.POWER_METER -> onConnectCps()
            BleDeviceRole.SPEED_CADENCE -> onConnectCsc()
        }
    }

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .background(cs.subtle, RoundedCornerShape(CycleStopRadii.md))
            .padding(horizontal = 10.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = device.name.ifBlank { "未知 BLE 设备" },
                    color = cs.ink,
                    fontSize = 13.sp,
                    fontWeight = FontWeight.Bold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
                StatusTagPill(
                    label = primaryRole.badge,
                    bgColor = cs.infoSoft,
                    textColor = cs.info,
                )
                if (primaryRole == BleDeviceRole.TRAINER) {
                    val simHint = FtmsFeatureParser.fallbackSimSupportForDeviceName(device.name)
                    StatusTagPill(
                        label = if (simHint) "SIM" else "仅 ERG",
                        bgColor = if (simHint) cs.okSoft else cs.warnSoft,
                        textColor = if (simHint) cs.ok else cs.warn,
                    )
                }
            }
            Text(
                text = "${device.address} · ${device.rssi} dBm",
                style = tabularStyle(TextStyle(color = cs.ink3, fontSize = 10.sp)),
            )
        }
        if (isAlreadyConnected) {
            StatusTagPill(
                label = "已连接",
                bgColor = cs.okSoft,
                textColor = cs.ok,
            )
        } else {
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Button(
                    onClick = { connectFor(primaryRole) },
                    colors = ButtonDefaults.buttonColors(
                        containerColor = cs.anchor,
                        contentColor = cs.anchorInk,
                    ),
                    shape = RoundedCornerShape(CycleStopRadii.sm),
                    modifier = Modifier.heightIn(min = 40.dp),
                ) {
                    Text("连接", fontSize = 12.sp, fontWeight = FontWeight.Bold)
                }
                extraRoles.forEach { role ->
                    OutlinedButton(
                        onClick = { connectFor(role) },
                        shape = RoundedCornerShape(CycleStopRadii.sm),
                        modifier = Modifier.heightIn(min = 40.dp),
                    ) {
                        Text(role.badge, fontSize = 11.sp)
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun DevicesScreen(
    rideState: RideUiSnapshot,
    onRequestPermissions: () -> Unit,
    onStartScan: () -> Unit,
    onStopScan: () -> Unit,
    onConnectTrainer: (String) -> Unit,
    onConnectHr: (String) -> Unit,
    onConnectCps: (String) -> Unit,
    onConnectCsc: (String) -> Unit,
    onSetControllableEnabled: (Boolean) -> Unit,
    onSetSafetyMaxErgWatts: (Int) -> Unit,
    onDisconnectAll: () -> Unit,
    modifier: Modifier = Modifier
) {
    val cs = CycleStopTheme.colors
    val isWide = LocalConfiguration.current.screenWidthDp >= 600
    var confirmDisconnectAll by remember { mutableStateOf(false) }
    var maxWattsSlider by remember(rideState.maxErgWatts) {
        mutableFloatStateOf(rideState.maxErgWatts.coerceIn(100, 2000).toFloat())
    }

    Column(
        modifier = modifier
            .fillMaxSize()
            .background(cs.bg)
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 20.dp, vertical = 16.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp)
    ) {
        // Header + BLE scan toolbar (>= 48dp touch height)
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column {
                Text("训练设备", color = cs.ink, fontSize = 20.sp, fontWeight = FontWeight.ExtraBold)
                Text(
                    text = "FTMS/FE-C 骑行台 · BLE 心率 · 功率/踏频",
                    color = cs.ink2,
                    fontSize = 12.sp
                )
            }
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(onClick = onRequestPermissions, modifier = Modifier.heightIn(min = 48.dp)) {
                    Text("蓝牙权限")
                }
                Button(
                    onClick = onStartScan,
                    colors = ButtonDefaults.buttonColors(containerColor = cs.red, contentColor = cs.redInk),
                    modifier = Modifier.heightIn(min = 48.dp)
                ) {
                    Text("扫描附近", fontWeight = FontWeight.Bold)
                }
                OutlinedButton(onClick = onStopScan, modifier = Modifier.heightIn(min = 48.dp)) {
                    Text("停止扫描")
                }
                OutlinedButton(
                    onClick = {
                        if (confirmDisconnectAll) {
                            confirmDisconnectAll = false
                            onDisconnectAll()
                        } else {
                            confirmDisconnectAll = true
                        }
                    },
                    border = BorderStroke(1.dp, if (confirmDisconnectAll) cs.redBorder else cs.border),
                    modifier = Modifier.heightIn(min = 48.dp)
                ) {
                    Text(
                        text = if (confirmDisconnectAll) "确认断开全部" else "全部断开",
                        color = if (confirmDisconnectAll) cs.red else cs.ink
                    )
                }
            }
        }

        if (!rideState.controlEnabled) {
            Surface(
                color = cs.redSoft,
                shape = RoundedCornerShape(CycleStopRadii.md),
                border = BorderStroke(1.dp, cs.redBorder),
                modifier = Modifier.fillMaxWidth()
            ) {
                Text(
                    text = "Fail-Closed 安全门禁已生效：${rideState.controlDisabledReason ?: "Rust 原生控阻引擎未激活"}",
                    color = cs.red,
                    fontSize = 13.sp,
                    fontWeight = FontWeight.Bold,
                    modifier = Modifier.padding(12.dp)
                )
            }
        }

        // 4 Peripheral Slot Cards (Desktop G1 isomorphic)
        if (isWide) {
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                TrainerSlotCard(
                    rideState = rideState,
                    maxWattsSlider = maxWattsSlider,
                    onSliderChange = { maxWattsSlider = it },
                    onSliderCommit = { onSetSafetyMaxErgWatts(it) },
                    onSetControllableEnabled = onSetControllableEnabled,
                    modifier = Modifier.weight(1.3f)
                )
                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    AuxSensorSlotCard(
                        title = "心率带（HR · 0x180D）",
                        address = rideState.hrAddress,
                        liveMetric = if (rideState.heartRateBpm > 0) "${rideState.heartRateBpm} BPM" else "未连接 / 待机",
                        metricColor = if (rideState.heartRateBpm > 0) CycleStopZones.hrColorForBpm(rideState.heartRateBpm) else cs.ink2,
                        subtitle = "只读订阅 0x2A37 · 0 控制写入"
                    )
                    AuxSensorSlotCard(
                        title = "功率计（CPS · 0x1818）",
                        address = rideState.cpsAddress,
                        liveMetric = if (rideState.cpsAddress != null) "${rideState.powerW} W" else "未连接",
                        metricColor = cs.info,
                        subtitle = "只读订阅 0x2A63 · 0 控制写入"
                    )
                    AuxSensorSlotCard(
                        title = "速度踏频（CSC · 0x1816）",
                        address = rideState.cscAddress,
                        liveMetric = if (rideState.cscAddress != null) "${rideState.cadenceRpm} RPM" else "未连接",
                        metricColor = cs.ok,
                        subtitle = "只读订阅 0x2A5B · 0 控制写入"
                    )
                }
            }
        } else {
            TrainerSlotCard(
                rideState = rideState,
                maxWattsSlider = maxWattsSlider,
                onSliderChange = { maxWattsSlider = it },
                onSliderCommit = { onSetSafetyMaxErgWatts(it) },
                onSetControllableEnabled = onSetControllableEnabled,
                modifier = Modifier.fillMaxWidth()
            )
            AuxSensorSlotCard(
                title = "心率带（HR · 0x180D）",
                address = rideState.hrAddress,
                liveMetric = if (rideState.heartRateBpm > 0) "${rideState.heartRateBpm} BPM" else "未连接",
                metricColor = if (rideState.heartRateBpm > 0) CycleStopZones.hrColorForBpm(rideState.heartRateBpm) else cs.ink2,
                subtitle = "只读订阅 0x2A37 · 0 控制写入"
            )
            AuxSensorSlotCard(
                title = "功率计（CPS · 0x1818）",
                address = rideState.cpsAddress,
                liveMetric = if (rideState.cpsAddress != null) "${rideState.powerW} W" else "未连接",
                metricColor = cs.info,
                subtitle = "只读订阅 0x2A63 · 0 控制写入"
            )
            AuxSensorSlotCard(
                title = "速度踏频（CSC · 0x1816）",
                address = rideState.cscAddress,
                liveMetric = if (rideState.cscAddress != null) "${rideState.cadenceRpm} RPM" else "未连接",
                metricColor = cs.ok,
                subtitle = "只读订阅 0x2A5B · 0 控制写入"
            )
        }

        // Scanned BLE Devices List
        Surface(
            color = cs.card,
            shape = RoundedCornerShape(CycleStopRadii.lg),
            border = BorderStroke(1.dp, cs.border),
            modifier = Modifier.fillMaxWidth()
        ) {
            Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(
                    text = "附近可连接 BLE 外设（${rideState.scannedDevices.size}）",
                    color = cs.ink,
                    fontSize = 15.sp,
                    fontWeight = FontWeight.Bold
                )
                if (rideState.scannedDevices.isEmpty()) {
                    Text(
                        text = "点击右上角「扫描附近」以发现 FTMS / FE-C 智能骑行台、心率带、功率计与速度踏频传感器。",
                        color = cs.ink2,
                        fontSize = 13.sp
                    )
                } else {
                    val connectedAddresses = remember(
                        rideState.trainerAddress,
                        rideState.hrAddress,
                        rideState.cpsAddress,
                        rideState.cscAddress,
                    ) {
                        setOfNotNull(
                            rideState.trainerAddress?.uppercase(),
                            rideState.hrAddress?.uppercase(),
                            rideState.cpsAddress?.uppercase(),
                            rideState.cscAddress?.uppercase(),
                        )
                    }
                    rideState.scannedDevices.forEach { device ->
                        SmartScannedDeviceRow(
                            device = device,
                            isAlreadyConnected = connectedAddresses.contains(device.address.uppercase()),
                            onConnectTrainer = { onConnectTrainer(device.address) },
                            onConnectHr = { onConnectHr(device.address) },
                            onConnectCps = { onConnectCps(device.address) },
                            onConnectCsc = { onConnectCsc(device.address) }
                        )
                    }
                }
            }
        }

        // Collapsible ColorOS Keepalive Guide Card
        ColorOsKeepaliveCard()
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun TrainerSlotCard(
    rideState: RideUiSnapshot,
    maxWattsSlider: Float,
    onSliderChange: (Float) -> Unit,
    onSliderCommit: (Int) -> Unit,
    onSetControllableEnabled: (Boolean) -> Unit,
    modifier: Modifier = Modifier
) {
    val cs = CycleStopTheme.colors
    val connected = rideState.trainerAddress != null
    Surface(
        color = cs.card,
        shape = RoundedCornerShape(CycleStopRadii.lg),
        border = BorderStroke(1.dp, if (connected) cs.okDot.copy(alpha = 0.55f) else cs.border),
        modifier = modifier
    ) {
        Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Box(
                        modifier = Modifier
                            .size(10.dp)
                            .background(if (connected) cs.okDot else cs.off, CircleShape)
                    )
                    Text("智能骑行台（FTMS / FE-C）", color = cs.ink, fontSize = 16.sp, fontWeight = FontWeight.Bold)
                }
                Surface(
                    color = cs.infoSoft,
                    shape = RoundedCornerShape(CycleStopRadii.pill),
                    border = BorderStroke(1.dp, cs.infoBorder.copy(alpha = 0.45f))
                ) {
                    Text(
                        text = "Quirk: ${rideState.trainerQuirkLabel.ifBlank { "Standard" }}",
                        color = cs.info,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 3.dp)
                    )
                }
            }

            // DIS Manufacturer / Model / Firmware info
            val disSummary = listOfNotNull(
                rideState.trainerManufacturer?.takeIf { it.isNotBlank() }?.let { "厂商: $it" },
                rideState.trainerModel?.takeIf { it.isNotBlank() }?.let { "型号: $it" },
                rideState.trainerFirmware?.takeIf { it.isNotBlank() }?.let { "固件: $it" }
            ).joinToString(" · ").ifBlank {
                if (connected) "已连接 ${rideState.trainerAddress}（DIS 读取就绪）" else "尚未连接骑行台"
            }
            Text(text = disSummary, color = cs.ink2, fontSize = 12.sp)

            // Independent controllable resistance switch
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(cs.subtle, RoundedCornerShape(CycleStopRadii.md))
                    .padding(horizontal = 12.dp, vertical = 10.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text("可控阻力（独立开关）", color = cs.ink, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                    Text(
                        text = if (rideState.controllableEnabled) {
                            "已启用：允许 ERG / SIM / Manual 控制写入"
                        } else {
                            "已关闭：骑行台仅作为只读遥测源，阻断全部控阻写入"
                        },
                        color = cs.ink2,
                        fontSize = 11.sp
                    )
                }
                Switch(
                    checked = rideState.controllableEnabled,
                    onCheckedChange = onSetControllableEnabled
                )
            }

            // Safety max ERG watts control (100-2000W, default 400W)
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text("安全功率上限（默认 400W）", color = cs.ink, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                    Text(
                        text = "${maxWattsSlider.roundToInt()} W",
                        style = tabularStyle(TextStyle(color = cs.red, fontSize = 16.sp, fontWeight = FontWeight.ExtraBold))
                    )
                }
                Slider(
                    value = maxWattsSlider,
                    onValueChange = { onSliderChange((it / 25f).roundToInt() * 25f) },
                    onValueChangeFinished = { onSliderCommit(maxWattsSlider.roundToInt().coerceIn(100, 2000)) },
                    valueRange = 100f..2000f,
                    colors = SliderDefaults.colors(
                        thumbColor = cs.red,
                        activeTrackColor = cs.red,
                        inactiveTrackColor = cs.subtleHover,
                        activeTickColor = Color.Transparent,
                        inactiveTickColor = Color.Transparent,
                    )
                )
                val presetChipColors = FilterChipDefaults.filterChipColors(
                    containerColor = cs.card,
                    labelColor = cs.ink2,
                    selectedContainerColor = if (cs.isDark) Color(0xFFE03A2D) else Color(0xFF14181F),
                    selectedLabelColor = Color.White,
                    selectedLeadingIconColor = Color.White
                )
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    listOf(250, 400, 600, 1000, 1500, 2000).forEach { preset ->
                        FilterChip(
                            selected = rideState.maxErgWatts == preset,
                            onClick = {
                                onSliderChange(preset.toFloat())
                                onSliderCommit(preset)
                            },
                            label = { Text(if (preset == 400) "400W (默认)" else "${preset}W") },
                            colors = presetChipColors,
                            modifier = Modifier.heightIn(min = 48.dp)
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun AuxSensorSlotCard(
    title: String,
    address: String?,
    liveMetric: String,
    metricColor: Color,
    subtitle: String
) {
    val cs = CycleStopTheme.colors
    val connected = address != null
    Surface(
        color = cs.card,
        shape = RoundedCornerShape(CycleStopRadii.lg),
        border = BorderStroke(1.dp, if (connected) cs.okDot.copy(alpha = 0.45f) else cs.border),
        modifier = Modifier.fillMaxWidth()
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(14.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Box(
                        modifier = Modifier
                            .size(8.dp)
                            .background(if (connected) cs.okDot else cs.off, CircleShape)
                    )
                    Text(title, color = cs.ink, fontSize = 14.sp, fontWeight = FontWeight.Bold)
                }
                Text(address ?: subtitle, color = cs.ink2, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            Text(
                text = liveMetric,
                style = tabularStyle(TextStyle(color = metricColor, fontSize = 16.sp, fontWeight = FontWeight.Bold))
            )
        }
    }
}

/**
 * Collapsible one-time setup guide for ColorOS background keepalive (recent-tasks lock + battery unrestricted).
 */
@Composable
fun ColorOsKeepaliveCard(modifier: Modifier = Modifier) {
    val cs = CycleStopTheme.colors
    val context = LocalContext.current
    var expanded by rememberSaveable { mutableStateOf(false) }

    Surface(
        color = cs.card,
        shape = RoundedCornerShape(CycleStopRadii.lg),
        border = BorderStroke(1.dp, cs.border),
        modifier = modifier.fillMaxWidth()
    ) {
        Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 44.dp)
                    .clickable { expanded = !expanded },
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = "OPPO / ColorOS 息屏保活与防误杀实操引导",
                        color = cs.ink,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.Bold
                    )
                    Text(
                        text = "一次设置，保障长距离室内骑行息屏与切后台不断控阻、不断 WAL 落盘",
                        color = cs.ink2,
                        fontSize = 11.sp
                    )
                }
                Text(
                    text = if (expanded) "收起 ▲" else "展开 ▼",
                    color = cs.info,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Bold
                )
            }

            if (expanded) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(cs.subtle, RoundedCornerShape(CycleStopRadii.md))
                        .padding(12.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    Text("1. 最近任务下拉加锁：上滑进入多任务卡片 → 点击 CycleStop 右上角「⋮」→ 选择「锁定」。", color = cs.ink, fontSize = 12.sp)
                    Text("2. 电池无限制：进入应用信息 → 耗电管理 → 开启「允许完全后台行为」与「允许应用自启动」。", color = cs.ink, fontSize = 12.sp)
                    Text("3. 关闭睡眠待机优化：系统设置 → 电池 → 更多设置 → 关闭针对 CycleStop 的深度省电。", color = cs.ink, fontSize = 12.sp)
                }
                OutlinedButton(
                    onClick = {
                        runCatching {
                            val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                                data = Uri.fromParts("package", context.packageName, null)
                                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                            }
                            context.startActivity(intent)
                        }
                    },
                    modifier = Modifier.heightIn(min = 44.dp)
                ) {
                    Text("前往应用详情设置电池无限制")
                }
            }
        }
    }
}
