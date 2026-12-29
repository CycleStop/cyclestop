package org.cyclestop.rigsim.service

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Binder
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import org.cyclestop.rigsim.MainActivity
import org.cyclestop.rigsim.R
import org.cyclestop.rigsim.ble.AndroidGattSpecPlanner
import org.cyclestop.rigsim.ble.AndroidPeripheralHost
import org.cyclestop.rigsim.ble.BleHostStatus
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import uniffi.rigsim_core.DeviceRole
import uniffi.rigsim_core.LogDirection
import uniffi.rigsim_core.ProtocolLogEntry
import uniffi.rigsim_core.RigSimSession
import uniffi.rigsim_core.ScriptPreset
import uniffi.rigsim_core.ScriptStep
import uniffi.rigsim_core.SimCommand
import uniffi.rigsim_core.SimProfile
import uniffi.rigsim_core.SimUiSnapshot
import uniffi.rigsim_core.TrainerControlMode

data class RigSimUiState(
    val hostStatus: BleHostStatus = BleHostStatus(),
    val snapshot: SimUiSnapshot? = null,
    val availableRoles: List<DeviceRole> = listOf(
        DeviceRole.TRAINER_ONLY,
        DeviceRole.HR_ONLY,
        DeviceRole.POWER_METER_ONLY,
        DeviceRole.CSC_ONLY,
        DeviceRole.FEC_TRAINER_ONLY,
        DeviceRole.COMPOSITE,
    ),
    val logs: List<ProtocolLogEntry> = emptyList(),
    val logsPaused: Boolean = false,
    val cadenceSettingRpm: Int = 85,
    val basePowerSettingWatts: Int = 125,
    val manualHrSettingBpm: Int = 135,
    val resetUnsupportedEnabled: Boolean = false,
    val activeScript: ScriptPreset = ScriptPreset.NONE,
    val scriptName: String = "",
    val scriptSteps: List<ScriptStep> = emptyList(),
    val scriptStepIndex: Int = 0,
    val scriptStepTotal: Int = 0,
    val scriptStepElapsedMs: Long = 0L,
    val scriptTotalElapsedMs: Long = 0L,
    val scriptTotalDurationMs: Long = 0L,
    val ergOverrideWatts: Int? = null,
    val hrSpeedMultiplier: Double = 1.0,
    val cpsCrankRevs: Int = 0,
    val cscWheelRevs: Long = 0L,
    val counterRolloverEnabled: Boolean = false,
    val negativePowerDriftEnabled: Boolean = false,
    val hrContactLostEnabled: Boolean = false,
    val hr16BitEnabled: Boolean = false,
    val hrIncludeRrEnabled: Boolean = false,
)

/**
 * Lock-screen and background keep-alive Foreground Service (`connectedDevice`) owning
 * the [RigSimSession], [AndroidPeripheralHost], 250ms tick loop, and `PARTIAL_WAKE_LOCK`.
 */
class RigSimForegroundService : Service() {

    companion object {
        private const val TAG = "RigSimService"
        const val ACTION_STOP_BROADCAST = "org.cyclestop.rigsim.action.STOP_BROADCAST"
        private const val CHANNEL_ID = "rigsim_ble_peripheral"
        private const val NOTIFICATION_ID = 17826
        private const val TICK_INTERVAL_MS = 250L
        private const val MAX_UI_LOGS = 200
        private const val DEFAULT_NEGATIVE_POWER_DRIFT_WATTS: Short = -8
    }

    inner class LocalBinder : Binder() {
        fun getService(): RigSimForegroundService = this@RigSimForegroundService
    }

    private val binder = LocalBinder()
    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    private lateinit var session: RigSimSession
    private lateinit var peripheralHost: AndroidPeripheralHost

    private var wakeLock: PowerManager.WakeLock? = null
    private var tickJob: Job? = null
    private var isInForeground: Boolean = false
    private var lastLogSeq: ULong = 0UL
    private var tickCount: Long = 0L

    private val _uiState = MutableStateFlow(RigSimUiState())
    val uiState: StateFlow<RigSimUiState> = _uiState.asStateFlow()

    override fun onCreate() {
        super.onCreate()
        createNotificationChannel()
        session = RigSimSession.newDefault()
        peripheralHost = AndroidPeripheralHost(
            context = applicationContext,
            session = session,
            onStatusChanged = { status ->
                _uiState.update { it.copy(hostStatus = status) }
                if (isInForeground) {
                    updateNotification()
                }
            },
            onSessionEvent = {
                refreshSnapshotAndLogs()
            },
        )
        _uiState.update { it.copy(hostStatus = peripheralHost.currentStatus()) }
        refreshSnapshotAndLogs()
        startTickLoop()
    }

    override fun onBind(intent: Intent?): IBinder = binder

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP_BROADCAST) {
            stopBroadcast()
            return START_NOT_STICKY
        }
        return START_STICKY
    }

    override fun onDestroy() {
        tickJob?.cancel()
        peripheralHost.shutdown()
        releaseWakeLock()
        runCatching { session.close() }
        serviceScope.cancel()
        super.onDestroy()
    }

    fun refreshBluetoothAvailability() {
        _uiState.update { it.copy(hostStatus = peripheralHost.currentStatus()) }
    }

    fun startBroadcast(): Boolean {
        val current = peripheralHost.currentStatus()
        if (!current.bluetoothAvailable || !current.bluetoothEnabled || !current.multipleAdvertisementSupported) {
            peripheralHost.startBroadcasting()
            _uiState.update { it.copy(hostStatus = peripheralHost.currentStatus()) }
            return false
        }

        // Promote to connectedDevice Foreground Service BEFORE starting BLE advertising
        // so denied FGS promotion never leaves background BLE advertising running.
        acquireWakeLock()
        if (!promoteToForeground()) {
            val fgsError = "前台蓝牙服务启动被系统拒绝（缺少蓝牙权限），请授权后重试"
            releaseWakeLock()
            peripheralHost.stopBroadcasting(
                reasonStatus = "前台服务启动失败",
                failureError = fgsError,
            )
            stopSelf()
            _uiState.update {
                it.copy(
                    hostStatus = peripheralHost.currentStatus().copy(
                        isBroadcastingRequested = false,
                        isAdvertisingActive = false,
                        statusMessage = "前台服务启动失败",
                        errorMessage = fgsError,
                    ),
                )
            }
            refreshSnapshotAndLogs()
            return false
        }

        val started = peripheralHost.startBroadcasting()
        if (!started) {
            releaseWakeLock()
            demoteFromForeground()
            _uiState.update { it.copy(hostStatus = peripheralHost.currentStatus()) }
            return false
        }

        refreshSnapshotAndLogs()
        return true
    }

    fun stopBroadcast() {
        peripheralHost.stopBroadcasting()
        releaseWakeLock()
        demoteFromForeground()
        refreshSnapshotAndLogs()
    }

    fun setRole(role: DeviceRole) {
        applyCommand(SimCommand.SetRole(role))
    }

    fun setProfile(profile: SimProfile) {
        val resetDefault = profile == SimProfile.MAGENE_STRICT
        _uiState.update { it.copy(resetUnsupportedEnabled = resetDefault) }
        applyCommand(SimCommand.SetProfile(profile))
    }

    fun setCadence(rpm: Int) {
        val clamped = rpm.coerceIn(0, 160)
        _uiState.update { it.copy(cadenceSettingRpm = clamped) }
        applyCommand(SimCommand.SetCadence(clamped.toDouble()))
    }

    fun setBasePower(watts: Int) {
        val clamped = watts.coerceIn(40, 600)
        _uiState.update { it.copy(basePowerSettingWatts = clamped) }
        applyCommand(SimCommand.SetBasePower(clamped.toDouble()))
    }

    fun setHeartRateManual(bpm: Int) {
        val clamped = bpm.coerceIn(45, 210)
        _uiState.update { it.copy(manualHrSettingBpm = clamped) }
        applyCommand(SimCommand.SetHeartRateManual(clamped.toUShort()))
    }

    fun setHeartRatePowerLinked(enabled: Boolean) {
        if (enabled) {
            val currentMultiplier = _uiState.value.hrSpeedMultiplier.takeIf { it > 0.0 } ?: 1.0
            applyCommand(
                SimCommand.SetHeartRatePowerLinked(
                    hrRest = 60.0,
                    hrMax = 190.0,
                    pRef = 250.0,
                    speedMultiplier = currentMultiplier,
                ),
            )
        } else {
            val bpm = _uiState.value.manualHrSettingBpm
            applyCommand(SimCommand.SetHeartRateManual(bpm.toUShort()))
        }
    }

    fun selectScriptPreset(preset: ScriptPreset) {
        applyCommand(SimCommand.SetScriptPreset(preset))
    }

    fun loadCustomScriptJson(json: String) {
        applyCommand(SimCommand.LoadCustomScriptJson(json))
    }

    fun setHrSpeedMultiplier(multiplier: Double) {
        val clamped = multiplier.coerceIn(0.1, 50.0)
        _uiState.update { it.copy(hrSpeedMultiplier = clamped) }
        applyCommand(SimCommand.SetHrSpeedMultiplier(clamped))
    }

    fun togglePedaling() {
        val currentlyPedaling = _uiState.value.snapshot?.isPedaling ?: true
        applyCommand(SimCommand.SetPedaling(!currentlyPedaling))
    }

    fun setFaultTimeout(enabled: Boolean) {
        applyCommand(SimCommand.SetFaultTimeout(enabled))
    }

    fun setFaultZombie(enabled: Boolean) {
        applyCommand(SimCommand.SetFaultZombie(enabled))
    }

    fun setFaultGuard4(enabled: Boolean) {
        applyCommand(SimCommand.SetFaultGuard4(enabled))
    }

    fun setFaultResetUnsupported(enabled: Boolean) {
        val currentProfile = _uiState.value.snapshot?.profile ?: SimProfile.STANDARD
        _uiState.update { it.copy(resetUnsupportedEnabled = enabled) }
        if (currentProfile == SimProfile.MAGENE_STRICT) {
            if (enabled) {
                applyCommand(
                    SimCommand.SetFaultOpcodeOverride(
                        opcode = 0x01u.toUByte(),
                        resultCode = null,
                    ),
                )
            } else {
                applyCommand(
                    SimCommand.SetFaultOpcodeOverride(
                        opcode = 0x01u.toUByte(),
                        resultCode = 0x01u.toUByte(),
                    ),
                )
            }
        } else {
            applyCommand(SimCommand.SetFaultResetUnsupported(enabled))
        }
    }

    fun toggleCounterRollover(enabled: Boolean) {
        _uiState.update { it.copy(counterRolloverEnabled = enabled) }
        applyCommand(SimCommand.SetFaultCounterRollover(enabled))
    }

    fun toggleNegativePowerDrift(
        enabled: Boolean,
        driftWatts: Short = DEFAULT_NEGATIVE_POWER_DRIFT_WATTS,
    ) {
        _uiState.update { it.copy(negativePowerDriftEnabled = enabled) }
        applyCommand(SimCommand.SetFaultNegativePowerDrift(if (enabled) driftWatts else null))
    }

    fun toggleHrContactLost(enabled: Boolean) {
        _uiState.update { it.copy(hrContactLostEnabled = enabled) }
        applyCommand(SimCommand.SetFaultHrContactLost(enabled))
    }

    fun toggleHr16Bit(enabled: Boolean) {
        _uiState.update { it.copy(hr16BitEnabled = enabled) }
        applyCommand(SimCommand.SetFaultHr16Bit(enabled))
    }

    fun toggleHrIncludeRr(enabled: Boolean) {
        _uiState.update { it.copy(hrIncludeRrEnabled = enabled) }
        applyCommand(SimCommand.SetFaultHrIncludeRr(enabled))
    }

    fun emitControlPermissionLost() {
        applyCommand(SimCommand.EmitControlPermissionLost)
    }

    fun dropConnection(resumeAfterMs: Long = 2_000L) {
        applyCommand(SimCommand.DropConnection(resumeAfterMs.toULong()))
    }

    fun clearFaults() {
        val isMageneStrict = _uiState.value.snapshot?.profile == SimProfile.MAGENE_STRICT
        _uiState.update {
            it.copy(
                resetUnsupportedEnabled = isMageneStrict,
                counterRolloverEnabled = false,
                negativePowerDriftEnabled = false,
                hrContactLostEnabled = false,
                hr16BitEnabled = false,
                hrIncludeRrEnabled = false,
            )
        }
        applyCommand(SimCommand.ClearFaults)
    }

    fun toggleLogsPaused() {
        _uiState.update { it.copy(logsPaused = !it.logsPaused) }
    }

    fun clearLogs() {
        _uiState.update { it.copy(logs = emptyList()) }
    }

    fun formatLogsForExport(controlOnly: Boolean): String {
        val entries = _uiState.value.logs.filter { entry ->
            if (!controlOnly) {
                true
            } else {
                entry.direction == LogDirection.SYS ||
                    AndroidGattSpecPlanner.isControlLogCharacteristic(entry.characteristic)
            }
        }
        return entries.joinToString("\n") { entry ->
            val dir = when (entry.direction) {
                LogDirection.RX -> "RX"
                LogDirection.TX -> "TX"
                LogDirection.SYS -> "SYS"
            }
            if (entry.hex.isBlank()) {
                "[#${entry.seq} +${entry.timestampMs}ms] [$dir] [${entry.characteristic}] ${entry.decoded}"
            } else {
                "[#${entry.seq} +${entry.timestampMs}ms] [$dir] [${entry.characteristic}] ${entry.hex} | ${entry.decoded}"
            }
        }
    }

    private fun applyCommand(command: SimCommand) {
        val effects = runCatching { session.applyCommand(command) }.getOrElse { err ->
            Log.w(TAG, "applyCommand($command) failed", err)
            emptyList()
        }
        peripheralHost.applyEffects(effects)
        refreshSnapshotAndLogs()
        if (isInForeground) {
            updateNotification()
        }
    }

    private fun startTickLoop() {
        tickJob?.cancel()
        tickJob = serviceScope.launch {
            while (isActive) {
                delay(TICK_INTERVAL_MS)
                tickCount += 1L
                val effects = runCatching { session.onTick(TICK_INTERVAL_MS.toUInt()) }.getOrElse { err ->
                    Log.w(TAG, "session.onTick failed", err)
                    emptyList()
                }
                if (effects.isNotEmpty()) {
                    peripheralHost.applyEffects(effects)
                }
                refreshSnapshotAndLogs()
                if (isInForeground && tickCount % 4L == 0L) {
                    updateNotification()
                }
            }
        }
    }

    private fun refreshSnapshotAndLogs() {
        val snap = runCatching { session.snapshot() }.getOrNull() ?: return
        val newEntries = runCatching { session.logsSince(lastLogSeq) }.getOrDefault(emptyList())
        if (newEntries.isNotEmpty()) {
            lastLogSeq = newEntries.last().seq
        }
        val faults = snap.activeFaults
        val resetOverride = faults.opcodeOverrides[0x01u.toUByte()]
        val resetUnsupportedEffective =
            resetOverride?.toInt() == 0x02 ||
                (snap.profile == SimProfile.MAGENE_STRICT && resetOverride == null)
        val ergOverrideWatts = (snap.controlMode as? TrainerControlMode.Erg)?.targetWatts?.toInt()

        _uiState.update { prev ->
            val mergedLogs = if (prev.logsPaused || newEntries.isEmpty()) {
                prev.logs
            } else {
                (prev.logs + newEntries).takeLast(MAX_UI_LOGS)
            }
            prev.copy(
                snapshot = snap,
                logs = mergedLogs,
                resetUnsupportedEnabled = resetUnsupportedEffective,
                activeScript = snap.activeScript,
                scriptName = snap.scriptName,
                scriptSteps = snap.scriptSteps,
                scriptStepIndex = snap.scriptStepIndex.toInt(),
                scriptStepTotal = snap.scriptStepTotal.toInt(),
                scriptStepElapsedMs = snap.scriptStepElapsedMs.toLong(),
                scriptTotalElapsedMs = snap.scriptTotalElapsedMs.toLong(),
                scriptTotalDurationMs = snap.scriptTotalDurationMs.toLong(),
                ergOverrideWatts = ergOverrideWatts,
                hrSpeedMultiplier = snap.hrSpeedMultiplier,
                cpsCrankRevs = snap.cpsCrankRevs.toInt(),
                cscWheelRevs = snap.cscWheelRevs.toLong(),
                counterRolloverEnabled = faults.counterRolloverTest,
                negativePowerDriftEnabled = faults.negativePowerDriftWatts != null,
                hrContactLostEnabled = faults.hrContactLost,
                hr16BitEnabled = faults.hr16bitFormat,
                hrIncludeRrEnabled = faults.hrIncludeRr,
            )
        }
    }

    private fun promoteToForeground(): Boolean {
        val notification = buildNotification()
        return try {
            ContextCompat.startForegroundService(
                applicationContext,
                Intent(applicationContext, RigSimForegroundService::class.java),
            )
            ServiceCompat.startForeground(
                this,
                NOTIFICATION_ID,
                notification,
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE
                } else {
                    0
                },
            )
            isInForeground = true
            true
        } catch (e: SecurityException) {
            Log.e(TAG, "Failed to start connectedDevice foreground service (SecurityException)", e)
            isInForeground = false
            false
        } catch (e: IllegalStateException) {
            Log.e(TAG, "Failed to start connectedDevice foreground service (IllegalStateException)", e)
            isInForeground = false
            false
        }
    }

    private fun demoteFromForeground() {
        if (isInForeground) {
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
            isInForeground = false
        }
        stopSelf()
    }

    private fun updateNotification() {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        nm.notify(NOTIFICATION_ID, buildNotification())
    }

    private fun buildNotification(): Notification {
        val state = _uiState.value
        val snap = state.snapshot
        val roleLabel = when (snap?.role ?: DeviceRole.TRAINER_ONLY) {
            DeviceRole.TRAINER_ONLY -> "功率台"
            DeviceRole.HR_ONLY -> "心率带"
            DeviceRole.POWER_METER_ONLY -> "CPS 功率计"
            DeviceRole.CSC_ONLY -> "CSC 踏频速度"
            DeviceRole.FEC_TRAINER_ONLY -> "FE-C 功率台"
            DeviceRole.COMPOSITE -> "复合外设"
        }
        val advName = state.hostStatus.effectiveAdvertisingName.ifBlank {
            snap?.advertisingName ?: "CS-RigSim"
        }
        val power = snap?.instantPowerWatts?.toInt() ?: 0
        val hr = snap?.heartRateBpm?.toInt() ?: 0
        val connected = state.hostStatus.connectedDeviceCount

        val openIntent = PendingIntent.getActivity(
            this,
            1,
            Intent(this, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        val stopIntent = PendingIntent.getService(
            this,
            2,
            Intent(this, RigSimForegroundService::class.java).apply {
                action = ACTION_STOP_BROADCAST
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_ble)
            .setContentTitle("CycleStop RigSim · $roleLabel")
            .setContentText("$advName · ${power}W · ${hr}bpm · ${connected}台连接")
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(openIntent)
            .addAction(
                R.drawable.ic_stat_ble,
                getString(R.string.notification_action_stop),
                stopIntent,
            )
            .build()
    }

    private fun createNotificationChannel() {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        val channel = NotificationChannel(
            CHANNEL_ID,
            getString(R.string.notification_channel_name),
            NotificationManager.IMPORTANCE_LOW,
        ).apply {
            description = getString(R.string.notification_channel_desc)
            setShowBadge(false)
        }
        nm.createNotificationChannel(channel)
    }

    private fun acquireWakeLock() {
        if (wakeLock?.isHeld == true) return
        val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
        val wl = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "CycleStopRigSim::BlePeripheral")
        wl.setReferenceCounted(false)
        runCatching { wl.acquire(12L * 60L * 60L * 1000L) }
            .onFailure { Log.w(TAG, "WakeLock acquire failed", it) }
        wakeLock = wl
    }

    private fun releaseWakeLock() {
        val wl = wakeLock ?: return
        if (wl.isHeld) {
            runCatching { wl.release() }
        }
        wakeLock = null
    }
}
