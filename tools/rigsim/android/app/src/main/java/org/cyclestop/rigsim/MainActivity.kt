package org.cyclestop.rigsim

import android.content.ClipData
import android.content.ClipboardManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.os.IBinder
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.core.content.ContextCompat
import org.cyclestop.rigsim.ble.AndroidGattSpecPlanner
import org.cyclestop.rigsim.service.RigSimForegroundService
import org.cyclestop.rigsim.service.RigSimUiState
import org.cyclestop.rigsim.ui.RigSimConsoleActions
import org.cyclestop.rigsim.ui.RigSimConsoleScreen
import uniffi.rigsim_core.DeviceRole
import uniffi.rigsim_core.ScriptPreset
import uniffi.rigsim_core.SimProfile

class MainActivity : ComponentActivity() {

    private var boundService by mutableStateOf<RigSimForegroundService?>(null)
    private var isBound = false
    private var missingBlePermissions by mutableStateOf<List<String>>(emptyList())
    private var missingNotificationPermission by mutableStateOf(false)

    private val permissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions(),
    ) {
        refreshPermissionState()
        boundService?.refreshBluetoothAvailability()
    }

    private val serviceConnection = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName?, service: IBinder?) {
            val localBinder = service as? RigSimForegroundService.LocalBinder ?: return
            boundService = localBinder.getService()
            isBound = true
            boundService?.refreshBluetoothAvailability()
        }

        override fun onServiceDisconnected(name: ComponentName?) {
            boundService = null
            isBound = false
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        refreshPermissionState()

        val actions = object : RigSimConsoleActions {
            override fun onToggleBroadcast(enabled: Boolean) {
                val svc = boundService ?: return
                if (enabled) {
                    if (missingBlePermissions.isNotEmpty()) {
                        requestRequiredPermissions()
                        return
                    }
                    svc.startBroadcast()
                } else {
                    svc.stopBroadcast()
                }
            }

            override fun onRequestPermissions() {
                requestRequiredPermissions()
            }

            override fun onSelectRole(role: DeviceRole) {
                boundService?.setRole(role)
            }

            override fun onSelectProfile(profile: SimProfile) {
                boundService?.setProfile(profile)
            }

            override fun onCadenceChanged(rpm: Int) {
                boundService?.setCadence(rpm)
            }

            override fun onBasePowerChanged(watts: Int) {
                boundService?.setBasePower(watts)
            }

            override fun onManualHrChanged(bpm: Int) {
                boundService?.setHeartRateManual(bpm)
            }

            override fun onToggleHrPowerLinked(enabled: Boolean) {
                boundService?.setHeartRatePowerLinked(enabled)
            }

            override fun onSelectScriptPreset(preset: ScriptPreset) {
                boundService?.selectScriptPreset(preset)
            }

            override fun onSelectHrSpeedMultiplier(multiplier: Double) {
                boundService?.setHrSpeedMultiplier(multiplier)
            }

            override fun onTogglePedaling() {
                boundService?.togglePedaling()
            }

            override fun onToggleFaultTimeout(enabled: Boolean) {
                boundService?.setFaultTimeout(enabled)
            }

            override fun onToggleFaultZombie(enabled: Boolean) {
                boundService?.setFaultZombie(enabled)
            }

            override fun onToggleFaultGuard4(enabled: Boolean) {
                boundService?.setFaultGuard4(enabled)
            }

            override fun onToggleFaultResetUnsupported(enabled: Boolean) {
                boundService?.setFaultResetUnsupported(enabled)
            }

            override fun onToggleFaultCounterRollover(enabled: Boolean) {
                boundService?.toggleCounterRollover(enabled)
            }

            override fun onToggleFaultNegativePowerDrift(enabled: Boolean) {
                boundService?.toggleNegativePowerDrift(enabled)
            }

            override fun onToggleFaultHrContactLost(enabled: Boolean) {
                boundService?.toggleHrContactLost(enabled)
            }

            override fun onToggleFaultHr16Bit(enabled: Boolean) {
                boundService?.toggleHr16Bit(enabled)
            }

            override fun onToggleFaultHrIncludeRr(enabled: Boolean) {
                boundService?.toggleHrIncludeRr(enabled)
            }

            override fun onEmitControlPermissionLost() {
                boundService?.emitControlPermissionLost()
            }

            override fun onDropConnection() {
                boundService?.dropConnection(2_000L)
            }

            override fun onClearFaults() {
                boundService?.clearFaults()
            }

            override fun onToggleLogsPaused() {
                boundService?.toggleLogsPaused()
            }

            override fun onClearLogs() {
                boundService?.clearLogs()
            }

            override fun onShareLogs(controlOnly: Boolean) {
                shareAndCopyLogs(controlOnly)
            }
        }

        setContent {
            val colors = if (isSystemInDarkTheme()) darkColorScheme() else lightColorScheme()
            val svc = boundService
            val uiState = if (svc != null) {
                svc.uiState.collectAsState().value
            } else {
                RigSimUiState()
            }

            MaterialTheme(colorScheme = colors) {
                RigSimConsoleScreen(
                    uiState = uiState,
                    missingBlePermissions = missingBlePermissions,
                    missingNotificationPermission = missingNotificationPermission,
                    actions = actions,
                )
            }
        }
    }

    override fun onStart() {
        super.onStart()
        refreshPermissionState()
        val intent = Intent(this, RigSimForegroundService::class.java)
        bindService(intent, serviceConnection, Context.BIND_AUTO_CREATE)
    }

    override fun onResume() {
        super.onResume()
        refreshPermissionState()
        boundService?.refreshBluetoothAvailability()
    }

    override fun onStop() {
        if (isBound) {
            unbindService(serviceConnection)
            isBound = false
            boundService = null
        }
        super.onStop()
    }

    private fun refreshPermissionState() {
        val sdkInt = Build.VERSION.SDK_INT
        missingBlePermissions = AndroidGattSpecPlanner.requiredBlePermissions(sdkInt).filter { perm ->
            ContextCompat.checkSelfPermission(this, perm) != PackageManager.PERMISSION_GRANTED
        }
        missingNotificationPermission = if (sdkInt >= 33) {
            ContextCompat.checkSelfPermission(
                this,
                AndroidGattSpecPlanner.PERMISSION_POST_NOTIFICATIONS,
            ) != PackageManager.PERMISSION_GRANTED
        } else {
            false
        }
    }

    private fun requestRequiredPermissions() {
        val allNeeded = AndroidGattSpecPlanner.requiredRuntimePermissions(Build.VERSION.SDK_INT)
            .filter { perm ->
                ContextCompat.checkSelfPermission(this, perm) != PackageManager.PERMISSION_GRANTED
            }
        if (allNeeded.isNotEmpty()) {
            permissionLauncher.launch(allNeeded.toTypedArray())
        }
    }

    private fun shareAndCopyLogs(controlOnly: Boolean) {
        val text = boundService?.formatLogsForExport(controlOnly).orEmpty()
        if (text.isBlank()) {
            Toast.makeText(this, "暂无可导出的协议日志", Toast.LENGTH_SHORT).show()
            return
        }
        val clipboard = getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
        clipboard?.setPrimaryClip(ClipData.newPlainText("CycleStop RigSim Logs", text))

        val shareIntent = Intent(Intent.ACTION_SEND).apply {
            type = "text/plain"
            putExtra(Intent.EXTRA_SUBJECT, "CycleStop RigSim Protocol Log")
            putExtra(Intent.EXTRA_TEXT, text)
        }
        startActivity(Intent.createChooser(shareIntent, "分享协议日志（已复制到剪贴板）"))
    }
}
