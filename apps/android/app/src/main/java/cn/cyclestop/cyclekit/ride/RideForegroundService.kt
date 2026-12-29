package cn.cyclestop.cyclekit.ride

import cn.cyclestop.cyclekit.Distribution

import android.Manifest
import android.annotation.SuppressLint
import android.app.NotificationManager
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.content.res.Configuration
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.os.Process
import androidx.core.content.ContextCompat
import cn.cyclestop.cyclekit.BuildConfig
import cn.cyclestop.cyclekit.ble.AndroidGattEventListener
import cn.cyclestop.cyclekit.ble.BleTransportFactory
import cn.cyclestop.cyclekit.ble.BleTransportFailure
import cn.cyclestop.cyclekit.ble.BleTransportPort
import cn.cyclestop.cyclekit.ble.BleUuidConstants
import cn.cyclestop.cyclekit.ble.DiscoveredGattCharacteristic
import cn.cyclestop.cyclekit.ble.FtmsFeatureCapabilities
import cn.cyclestop.cyclekit.ble.FtmsFeatureParser
import cn.cyclestop.cyclekit.ble.NoOpRigSimBleIoSentinel
import cn.cyclestop.cyclekit.ble.RigSimContract
import cn.cyclestop.cyclekit.ble.RigSimNoOpBleTransport
import cn.cyclestop.cyclekit.ble.ScreenOffObserverLogger
import cn.cyclestop.cyclekit.cloud.AndroidCloudConfigResolver
import cn.cyclestop.cyclekit.cloud.AndroidRuntimeAdapter
import cn.cyclestop.cyclekit.mobile.uniffi.MobileBleIoException
import cn.cyclestop.cyclekit.mobile.uniffi.CycleKitMobileException
import cn.cyclestop.cyclekit.packs.AndroidPackBinaryAssetSource
import cn.cyclestop.cyclekit.packs.PackLoader
import cn.cyclestop.cyclekit.packs.SceneRegistry
import cn.cyclestop.cyclekit.ride.aidl.IRideCallback
import cn.cyclestop.cyclekit.ride.aidl.IRideService
import cn.cyclestop.cyclekit.ui.overlay.FloatingBikeComputerOverlayController
import cn.cyclestop.cyclekit.ui.overlay.FloatingBikeComputerSnapshot
import cn.cyclestop.cyclekit.ui.overlay.FloatingOverlayLaunchConfig
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference

/**
 * Isolated background service running in `android:process=":ride"`.
 *
 * Hosts:
 * - CycleKitNativeEngineClient (Rust cyclekit-mobile via UniFFI JNA; fail-closed if `.so` unavailable)
 * - AndroidGattTransport (dedicated HandlerThread, single-flight GATT queue, 133 cooldown)
 * - Dedicated single-threaded RideCallbackBroadcaster (P0-3)
 * - High-priority releaseExecutor preempting normal service commands (P0-5)
 * - Latest-wins ErgCommandCoalescer (P0-5)
 * - Screen-off observation logger & PARTIAL_WAKE_LOCK
 * - Ongoing connectedDevice foreground notification with one-tap "结束并卸阻"
 */
open class RideForegroundService : Service() {

    private val broadcaster = RideCallbackBroadcaster.forAidl()

    private val serviceExecutor = Executors.newSingleThreadExecutor { r ->
        Thread(r, "cyclekit-ride-service").apply { isDaemon = true }
    }

    /**
     * P0-5: Dedicated high-priority executor for graceful trainer release & emergency stop
     * so release never waits behind a slow scan/connect/ERG task on [serviceExecutor].
     */
    private val releaseExecutor = Executors.newSingleThreadExecutor { r ->
        Thread(r, "cyclekit-ride-release").apply {
            isDaemon = true
            priority = Thread.MAX_PRIORITY
        }
    }

    private lateinit var ergCoalescer: ErgCommandCoalescer
    private lateinit var cyclekitDataDir: File
    private lateinit var commandAssembler: RideSessionCommandAssembler
    private lateinit var screenOffLogger: ScreenOffObserverLogger
    private lateinit var gattTransport: BleTransportPort
    private val runtimeAdapterMode: AndroidRuntimeAdapter by lazy {
        AndroidCloudConfigResolver.resolve(
            packMode = BuildConfig.PACK_MODE,
            cloudModeOverride = BuildConfig.CLOUD_MODE,
            adapterOverride = BuildConfig.RUNTIME_ADAPTER,
        ).adapter
    }
    private val rigSimBleIoSentinel = NoOpRigSimBleIoSentinel()
    @Volatile
    private lateinit var engineClient: CycleKitNativeEngineClient

    private var wakeLock: PowerManager.WakeLock? = null
    private val isForegroundActive = AtomicBoolean(false)
    private val isRidingOrConnected = AtomicBoolean(false)
    private val engineShutdownDone = AtomicBoolean(false)
    private val controlEpoch = AtomicLong(1L)
    /**
     * M1: Ref-counted release barrier (`> 0` means release in progress), eliminating any
     * rapid double-tap microsecond window where a first release clears the flag while a second
     * release is still active.
     */
    private val releasingCount = AtomicInteger(0)

    private val latestTelemetryJson = AtomicReference("{}")
    private val latestParsedTelemetry = AtomicReference(ParsedTelemetryDelta())
    private val lastBroadcastMs = AtomicLong(0L)
    private val lastNotificationUpdateMs = AtomicLong(0L)
    private val lastOverlayPushMs = AtomicLong(0L)
    @Volatile
    private var isScreenInteractive: Boolean = true
    @Volatile
    private var lastNotifiedActivityState: String = ""
    private lateinit var floatingOverlayController: FloatingBikeComputerOverlayController
    @Volatile
    private var floatingOverlayConfig: FloatingOverlayLaunchConfig? = null
    @Volatile
    private var floatingOverlayActive: Boolean = false
    @Volatile
    private var floatingOverlayIntensityPct: Int = 100
    @Volatile
    private var floatingOverlayDifficultyPct: Int = 100

    @Volatile
    private var activeMaxErgWatts: Int = SafetyLimitsConfig.DEFAULT_M0_MAX_ERG_WATTS
    @Volatile
    private var controllableEnabled: Boolean = true
    @Volatile
    private var controlDisabledReason: String? = null
    @Volatile
    private var connectedTrainerAddress: String? = null
    @Volatile
    private var connectedHrAddress: String? = null
    @Volatile
    private var connectedCpsAddress: String? = null
    @Volatile
    private var connectedCscAddress: String? = null
    @Volatile
    private var trainerQuirkLabel: String = "Standard"
    @Volatile
    private var trainerManufacturer: String? = null
    @Volatile
    private var trainerModel: String? = null
    @Volatile
    private var trainerFirmware: String? = null
    @Volatile
    private var trainerSimSupported: Boolean = true
    @Volatile
    private var trainerSimFeatureKnown: Boolean = false
    @Volatile
    private var pendingWalCount: Int = 0
    @Volatile
    private var lastFinishedRideJson: String? = null
    @Volatile
    private var lastActivityState: String = "idle"
    @Volatile
    private var lastActiveRouteId: String? = null
    @Volatile
    private var lastActiveWorkoutId: String? = null
    @Volatile
    private var lastErgTargetWatts: Int = 0
    @Volatile
    private var lastManualSimGradePct: Double? = null
    private val rideSessionNonce = AtomicLong(0L)
    @Volatile
    private var lastPowerW: Int = 0
    @Volatile
    private var lastHrBpm: Int = 0
    @Volatile
    private var lastElapsedS: Long = 0L
    @Volatile
    private var lastLoadPoints: Double = 0.0
    @Volatile
    private var lastWarning: String = ""

    private val screenStateReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            when (intent?.action) {
                Intent.ACTION_SCREEN_OFF -> {
                    isScreenInteractive = false
                    screenOffLogger.recordScreenState(false, "broadcast_ACTION_SCREEN_OFF")
                    broadcastServiceState()
                }
                Intent.ACTION_SCREEN_ON -> {
                    isScreenInteractive = true
                    screenOffLogger.recordScreenState(true, "broadcast_ACTION_SCREEN_ON")
                    broadcastServiceState()
                }
            }
        }
    }

    private val aidlBinder = object : IRideService.Stub() {
        override fun registerCallback(callback: IRideCallback?) {
            if (callback == null) return
            broadcaster.register(callback) {
                // Millisecond state restoration when UI binds or rebinds after a crash
                callback.onServiceStateChanged(buildServiceStateJson())
                val snap = latestTelemetryJson.get()
                if (snap.length > 2) {
                    callback.onTelemetryDelta(snap)
                }
            }
        }

        override fun unregisterCallback(callback: IRideCallback?) {
            if (callback != null) {
                broadcaster.unregister(callback)
            }
        }

        override fun dispatchCommandJson(commandJson: String?) {
            val payload = commandJson ?: return
            serviceExecutor.execute {
                if (!isControlEnabled()) {
                    reportControlBlocked("dispatchCommandJson")
                    return@execute
                }
                val parsed = runCatching { JSONObject(payload) }.getOrNull()
                val method = parsed?.optString("method", "").orEmpty().ifBlank {
                    parsed?.optString("type", "").orEmpty()
                }
                val paramDeviceId = parsed?.optJSONObject("params")?.optString("device_id", "")
                    ?.takeIf { it.isNotBlank() }
                val guardViolation = RigSimContract.validateCommandAndDeviceGuard(
                    adapter = runtimeAdapterMode,
                    method = method,
                    deviceAddress = paramDeviceId,
                )
                if (guardViolation != null) {
                    val (code, detail) = guardViolation
                    lastWarning = "$code: $detail"
                    broadcaster.broadcastRuntimeError(code, detail)
                    broadcastServiceState()
                    return@execute
                }
                try {
                    val resp = engineClient.dispatchCommandJson(payload)
                    if (runtimeAdapterMode == AndroidRuntimeAdapter.RIGSIM) {
                        syncRigSimAddressesFromCommand(method, parsed?.optJSONObject("params"), resp)
                    }
                    refreshEngineMetadataAndWalSummary()
                } catch (t: Throwable) {
                    val msg = t.message ?: t.javaClass.simpleName
                    lastWarning = "COMMAND_FAILED: $msg"
                    broadcaster.broadcastRuntimeError("COMMAND_FAILED", msg)
                }
                broadcastServiceState()
            }
        }

        override fun startScan(serviceUuids: Array<String>?) {
            runCatching { engineClient.setScanActive(true) }
            serviceExecutor.execute {
                if (runtimeAdapterMode == AndroidRuntimeAdapter.RIGSIM) {
                    // In-process Rust RigSim discovery: zero physical BLE adapter or permission calls.
                    runCatching {
                        engineClient.dispatchCommandJson("""{"method":"devices.scan","params":{"timeout":15}}""")
                    }
                    broadcaster.broadcastScanResult(
                        JSONObject().apply {
                            put("address", RigSimContract.TRAINER_DEVICE_ID)
                            put("name", RigSimContract.TRAINER_DEFAULT_LABEL)
                            put("rssi", -42)
                            put("serviceUuids", JSONArray(listOf(BleUuidConstants.FTMS_SERVICE_UUID.toString())))
                        }.toString()
                    )
                    broadcaster.broadcastScanResult(
                        JSONObject().apply {
                            put("address", RigSimContract.HR_DEVICE_ID)
                            put("name", RigSimContract.HR_DEFAULT_LABEL)
                            put("rssi", -44)
                            put("serviceUuids", JSONArray(listOf(BleUuidConstants.HEART_RATE_SERVICE_UUID.toString())))
                        }.toString()
                    )
                    broadcastServiceState()
                    return@execute
                }
                val list = serviceUuids?.filter { it.isNotBlank() }.orEmpty()
                gattTransport.startScan(
                    serviceUuids = if (list.isEmpty()) {
                        listOf(
                            BleUuidConstants.FTMS_SERVICE_UUID.toString(),
                            BleUuidConstants.FEC_SERVICE_UUID.toString(),
                            BleUuidConstants.HEART_RATE_SERVICE_UUID.toString(),
                            BleUuidConstants.CPS_SERVICE_UUID.toString(),
                            BleUuidConstants.CSC_SERVICE_UUID.toString()
                        )
                    } else {
                        list
                    }
                )
                broadcastServiceState()
            }
        }

        override fun stopScan() {
            runCatching { engineClient.setScanActive(false) }
            if (runtimeAdapterMode == AndroidRuntimeAdapter.RIGSIM) return
            serviceExecutor.execute {
                gattTransport.stopScan()
            }
        }

        override fun connectFtmsTrainer(address: String?) {
            val addr = RigSimContract.normalizeDeviceAddress(address)
            if (addr.isEmpty()) return
            serviceExecutor.execute {
                if (!isControlEnabled()) {
                    reportControlBlocked("connectFtmsTrainer")
                    return@execute
                }
                val guardViolation = RigSimContract.validateCommandAndDeviceGuard(
                    adapter = runtimeAdapterMode,
                    deviceAddress = addr,
                )
                if (guardViolation != null) {
                    lastWarning = "${guardViolation.first}: ${guardViolation.second}"
                    broadcaster.broadcastRuntimeError(guardViolation.first, guardViolation.second)
                    broadcastServiceState()
                    return@execute
                }
                ensureConnectedDeviceForeground("正在连接骑行台", addr)
                connectedTrainerAddress = addr
                try {
                    engineClient.connectFtmsTrainer(addr)
                    refreshTrainerQuirkMetadata()
                } catch (t: Throwable) {
                    connectedTrainerAddress = null
                    val msg = t.message ?: t.javaClass.simpleName
                    lastWarning = "CONNECT_TRAINER_FAILED: $msg"
                    broadcaster.broadcastRuntimeError("CONNECT_TRAINER_FAILED", msg)
                }
                broadcastServiceState()
            }
        }

        override fun connectHrSensor(address: String?) {
            val addr = RigSimContract.normalizeDeviceAddress(address)
            if (addr.isEmpty()) return
            serviceExecutor.execute {
                if (!isControlEnabled()) {
                    reportControlBlocked("connectHrSensor")
                    return@execute
                }
                val guardViolation = RigSimContract.validateCommandAndDeviceGuard(
                    adapter = runtimeAdapterMode,
                    deviceAddress = addr,
                )
                if (guardViolation != null) {
                    lastWarning = "${guardViolation.first}: ${guardViolation.second}"
                    broadcaster.broadcastRuntimeError(guardViolation.first, guardViolation.second)
                    broadcastServiceState()
                    return@execute
                }
                ensureConnectedDeviceForeground("正在连接心率带", addr)
                connectedHrAddress = addr
                try {
                    engineClient.connectHrSensor(addr)
                } catch (t: Throwable) {
                    connectedHrAddress = null
                    val msg = t.message ?: t.javaClass.simpleName
                    lastWarning = "CONNECT_HR_FAILED: $msg"
                    broadcaster.broadcastRuntimeError("CONNECT_HR_FAILED", msg)
                }
                broadcastServiceState()
            }
        }

        override fun setErgTargetWatts(watts: Int) {
            if (!isControlEnabled()) {
                reportControlBlocked("setErgTargetWatts")
                return
            }
            if (!controllableEnabled) {
                reportControllableDisabled("setErgTargetWatts($watts)")
                return
            }
            if (isReleasing()) {
                reportErgBlockedDuringRelease(watts)
                return
            }
            val clamped = watts.coerceIn(0, activeMaxErgWatts)
            val epoch = controlEpoch.get()
            // P0-5 + P0-A: Epoch-tagged latest-wins coalescing; stale epoch is rejected immediately.
            val accepted = ergCoalescer.submit(clamped, epoch)
            if (!accepted) {
                reportErgBlockedDuringRelease(clamped)
            }
        }

        override fun releaseTrainerControlGraceful() {
            submitReleaseWithBarrier {
                performGracefulRelease(stopServiceAfter = false)
            }
        }

        override fun endRideAndRelease() {
            submitReleaseWithBarrier {
                performGracefulRelease(stopServiceAfter = true)
            }
        }

        override fun getLatestTelemetryDeltaJson(): String = latestTelemetryJson.get()

        override fun getServiceStateJson(): String = buildServiceStateJson()

        override fun getTickMetricsJson(): String = engineClient.tickMetricsSnapshot().toJson().toString()

        override fun getScreenOffLogSummaryJson(): String = screenOffLogger.summaryJson()

        override fun recordScreenStateEvent(screenOn: Boolean, note: String?) {
            screenOffLogger.recordScreenState(screenOn, note.orEmpty())
            broadcastServiceState()
        }

        override fun disconnectAll() {
            submitReleaseWithBarrier {
                try {
                    performGracefulRelease(stopServiceAfter = false, releaseBarrierOnExit = false)
                    gattTransport.disconnectAll()
                    connectedTrainerAddress = null
                    connectedHrAddress = null
                    connectedCpsAddress = null
                    connectedCscAddress = null
                    trainerSimSupported = true
                    trainerSimFeatureKnown = false
                    isRidingOrConnected.set(false)
                    releaseWakeLock()
                } finally {
                    finishReleaseBarrier()
                    broadcastServiceState()
                }
            }
        }

        override fun disconnectDevice(address: String?) {
            val norm = RigSimContract.normalizeDeviceAddress(address)
            if (norm.isEmpty()) return
            val isTrainer = connectedTrainerAddress == norm
            if (isTrainer) {
                submitReleaseWithBarrier {
                    try {
                        performGracefulRelease(stopServiceAfter = false, releaseBarrierOnExit = false)
                        gattTransport.disconnect(norm)
                        connectedTrainerAddress = null
                        trainerSimSupported = true
                        trainerSimFeatureKnown = false
                        if (connectedHrAddress == null && connectedCpsAddress == null && connectedCscAddress == null) {
                            isRidingOrConnected.set(false)
                            releaseWakeLock()
                        }
                    } finally {
                        finishReleaseBarrier()
                        broadcastServiceState()
                    }
                }
            } else {
                serviceExecutor.execute {
                    gattTransport.disconnect(norm)
                    if (connectedHrAddress == norm) connectedHrAddress = null
                    if (connectedCpsAddress == norm) connectedCpsAddress = null
                    if (connectedCscAddress == norm) connectedCscAddress = null
                    if (connectedTrainerAddress == null &&
                        connectedHrAddress == null &&
                        connectedCpsAddress == null &&
                        connectedCscAddress == null
                    ) {
                        isRidingOrConnected.set(false)
                        releaseWakeLock()
                    }
                    broadcastServiceState()
                }
            }
        }

        override fun executeDebugHookJson(requestJson: String?): String {
            if (!BuildConfig.DEBUG) {
                return """{"supported":false,"error":"RELEASE_BUILD_DISABLED"}"""
            }
            return runCatching {
                gattTransport.executeDebugHookJson(requestJson.orEmpty())
            }.getOrElse { t ->
                JSONObject().apply {
                    put("supported", false)
                    put("error", t.message ?: t.javaClass.simpleName)
                }.toString()
            }
        }

        override fun connectCpsSensor(address: String?) {
            val addr = RigSimContract.normalizeDeviceAddress(address)
            if (addr.isEmpty()) return
            serviceExecutor.execute {
                if (!isControlEnabled()) {
                    reportControlBlocked("connectCpsSensor")
                    return@execute
                }
                val guardViolation = RigSimContract.validateCommandAndDeviceGuard(
                    adapter = runtimeAdapterMode,
                    deviceAddress = addr,
                )
                if (guardViolation != null) {
                    lastWarning = "${guardViolation.first}: ${guardViolation.second}"
                    broadcaster.broadcastRuntimeError(guardViolation.first, guardViolation.second)
                    broadcastServiceState()
                    return@execute
                }
                ensureConnectedDeviceForeground("正在连接功率计", addr)
                connectedCpsAddress = addr
                try {
                    engineClient.connectCpsSensor(addr)
                } catch (t: Throwable) {
                    connectedCpsAddress = null
                    val msg = t.message ?: t.javaClass.simpleName
                    lastWarning = "CONNECT_CPS_FAILED: $msg"
                    broadcaster.broadcastRuntimeError("CONNECT_CPS_FAILED", msg)
                }
                broadcastServiceState()
            }
        }

        override fun connectCscSensor(address: String?) {
            val addr = RigSimContract.normalizeDeviceAddress(address)
            if (addr.isEmpty()) return
            serviceExecutor.execute {
                if (!isControlEnabled()) {
                    reportControlBlocked("connectCscSensor")
                    return@execute
                }
                val guardViolation = RigSimContract.validateCommandAndDeviceGuard(
                    adapter = runtimeAdapterMode,
                    deviceAddress = addr,
                )
                if (guardViolation != null) {
                    lastWarning = "${guardViolation.first}: ${guardViolation.second}"
                    broadcaster.broadcastRuntimeError(guardViolation.first, guardViolation.second)
                    broadcastServiceState()
                    return@execute
                }
                ensureConnectedDeviceForeground("正在连接踏频/速度传感器", addr)
                connectedCscAddress = addr
                try {
                    engineClient.connectCscSensor(addr)
                } catch (t: Throwable) {
                    connectedCscAddress = null
                    val msg = t.message ?: t.javaClass.simpleName
                    lastWarning = "CONNECT_CSC_FAILED: $msg"
                    broadcaster.broadcastRuntimeError("CONNECT_CSC_FAILED", msg)
                }
                broadcastServiceState()
            }
        }

        override fun setSimGradePercent(gradePercent: Double) {
            if (!isControlEnabled()) {
                reportControlBlocked("setSimGradePercent")
                return
            }
            if (!controllableEnabled) {
                reportControllableDisabled("setSimGradePercent($gradePercent)")
                return
            }
            if (isReleasing()) {
                lastWarning = "SIM_BLOCKED_DURING_RELEASE"
                broadcaster.broadcastRuntimeError("SIM_BLOCKED_DURING_RELEASE", "卸阻进行中，已拦截 SIM 坡度写入")
                broadcastServiceState()
                return
            }
            val epoch = controlEpoch.get()
            serviceExecutor.execute {
                if (!isControlEnabled()) {
                    reportControlBlocked("setSimGradePercent")
                    return@execute
                }
                if (!controllableEnabled) {
                    reportControllableDisabled("setSimGradePercent($gradePercent)")
                    return@execute
                }
                if (isReleasing() || epoch < controlEpoch.get()) {
                    lastWarning = "SIM_BLOCKED_DURING_RELEASE"
                    broadcaster.broadcastRuntimeError(
                        "SIM_BLOCKED_DURING_RELEASE",
                        "卸阻进行中或控制 epoch 已过期，已拦截 SIM 坡度写入"
                    )
                    broadcastServiceState()
                    return@execute
                }
                try {
                    val rawSettlement = engineClient.setSimGradePercentGuarded(gradePercent, epoch)
                    val settledObj = runCatching { JSONObject(rawSettlement) }.getOrNull()
                    val outcome = settledObj?.optString("outcome", "").orEmpty()
                    val confirmed = outcome == "confirmed" || outcome == "accepted" || outcome.isEmpty()
                    if (confirmed && epoch >= controlEpoch.get() && !isReleasing()) {
                        val effectiveGrade = settledObj
                            ?.optDouble("grade_percent", gradePercent)
                            ?.takeIf { it.isFinite() }
                            ?: gradePercent
                        lastManualSimGradePct = effectiveGrade.coerceIn(
                            SafetyLimitsConfig.DEFAULT_MIN_SIM_GRADE_PERCENT,
                            SafetyLimitsConfig.DEFAULT_MAX_SIM_GRADE_PERCENT
                        )
                    } else if (!confirmed) {
                        val detail = "SIM 坡度 ${String.format(java.util.Locale.US, "%+.1f%%", gradePercent)} 未生效 (outcome=$outcome)"
                        lastWarning = "SIM_SET_REJECTED: $detail"
                        broadcaster.broadcastRuntimeError("SIM_SET_REJECTED", detail)
                    }
                } catch (e: CycleKitMobileException.ControlBlocked) {
                    val code = e.code.ifBlank { "SIM_BLOCKED_DURING_RELEASE" }
                    lastWarning = "$code: ${e.detail}"
                    broadcaster.broadcastRuntimeError(code, e.detail)
                } catch (t: Throwable) {
                    val msg = t.message ?: t.javaClass.simpleName
                    lastWarning = "SIM_SET_FAILED: $msg"
                    broadcaster.broadcastRuntimeError("SIM_SET_FAILED", msg)
                }
                broadcastServiceState()
            }
        }

        override fun setManualLevel(level: Int) {
            if (!isControlEnabled()) {
                reportControlBlocked("setManualLevel")
                return
            }
            if (!controllableEnabled) {
                reportControllableDisabled("setManualLevel($level)")
                return
            }
            if (isReleasing()) {
                lastWarning = "MANUAL_BLOCKED_DURING_RELEASE"
                broadcaster.broadcastRuntimeError("MANUAL_BLOCKED_DURING_RELEASE", "卸阻进行中，已拦截手动阻力写入")
                broadcastServiceState()
                return
            }
            val epoch = controlEpoch.get()
            serviceExecutor.execute {
                if (!isControlEnabled()) {
                    reportControlBlocked("setManualLevel")
                    return@execute
                }
                if (!controllableEnabled) {
                    reportControllableDisabled("setManualLevel($level)")
                    return@execute
                }
                if (isReleasing() || epoch < controlEpoch.get()) {
                    lastWarning = "MANUAL_BLOCKED_DURING_RELEASE"
                    broadcaster.broadcastRuntimeError(
                        "MANUAL_BLOCKED_DURING_RELEASE",
                        "卸阻进行中或控制 epoch 已过期，已拦截手动阻力写入"
                    )
                    broadcastServiceState()
                    return@execute
                }
                try {
                    engineClient.setManualLevelGuarded(level, epoch)
                } catch (e: CycleKitMobileException.ControlBlocked) {
                    val code = e.code.ifBlank { "MANUAL_BLOCKED_DURING_RELEASE" }
                    lastWarning = "$code: ${e.detail}"
                    broadcaster.broadcastRuntimeError(code, e.detail)
                } catch (t: Throwable) {
                    val msg = t.message ?: t.javaClass.simpleName
                    lastWarning = "MANUAL_SET_FAILED: $msg"
                    broadcaster.broadcastRuntimeError("MANUAL_SET_FAILED", msg)
                }
                broadcastServiceState()
            }
        }

        override fun setControllableEnabled(enabled: Boolean) {
            // P0-3: Synchronous Binder-thread gate; engineClient.setControllableEnabled is lock-free AtomicBool::store.
            val effective = runCatching {
                engineClient.setControllableEnabled(enabled)
            }.getOrDefault(enabled)
            controllableEnabled = effective
            if (!effective) {
                ergCoalescer.clear()
            }
            screenOffLogger.recordCustomEvent(
                "controllable_switch_changed",
                mapOf("enabled" to controllableEnabled)
            )
            broadcastServiceState()
        }

        override fun setSafetyMaxErgWatts(watts: Int) {
            serviceExecutor.execute {
                if (!isControlEnabled()) {
                    reportControlBlocked("setSafetyMaxErgWatts")
                    return@execute
                }
                if (watts !in MIN_SAFETY_MAX_ERG_WATTS..MAX_SAFETY_MAX_ERG_WATTS) {
                    val msg = "安全功率上限需在 ${MIN_SAFETY_MAX_ERG_WATTS}..${MAX_SAFETY_MAX_ERG_WATTS}W 之间，收到 ${watts}W"
                    lastWarning = "INVALID_SAFETY_MAX_ERG_WATTS: $msg"
                    broadcaster.broadcastRuntimeError("INVALID_SAFETY_MAX_ERG_WATTS", msg)
                    broadcastServiceState()
                    return@execute
                }
                try {
                    val updated = engineClient.setSafetyMaxErgWatts(watts)
                    activeMaxErgWatts = updated.maxErgWatts.coerceIn(MIN_SAFETY_MAX_ERG_WATTS, MAX_SAFETY_MAX_ERG_WATTS)
                } catch (t: Throwable) {
                    val msg = t.message ?: t.javaClass.simpleName
                    lastWarning = "SET_SAFETY_MAX_ERG_FAILED: $msg"
                    broadcaster.broadcastRuntimeError("SET_SAFETY_MAX_ERG_FAILED", msg)
                }
                broadcastServiceState()
            }
        }

        override fun getEngineSnapshotJson(): String {
            return runCatching { engineClient.getEngineSnapshotJson() }.getOrElse { "{}" }
        }

        override fun recoverPendingWalJson(): String {
            val result = runCatching { engineClient.recoverPendingWalJson() }.getOrElse { t ->
                JSONObject().apply {
                    put("recovered", JSONArray())
                    put("error", t.message ?: t.javaClass.simpleName)
                }.toString()
            }
            refreshWalAndFinishedRideSummary()
            broadcastServiceState()
            return result
        }

        override fun startRideSessionJson(launchConfigJson: String?): String {
            val rawConfig = launchConfigJson.orEmpty()
            return try {
                serviceExecutor.submit(Callable {
                    executeStartRideSession(rawConfig)
                }).get(15_000L, TimeUnit.MILLISECONDS)
            } catch (t: Throwable) {
                val msg = t.message ?: t.javaClass.simpleName
                lastWarning = "START_RIDE_FAILED: $msg"
                broadcaster.broadcastRuntimeError("START_RIDE_FAILED", msg)
                broadcastServiceState()
                JSONObject().apply {
                    put("ok", false)
                    put("error", "START_RIDE_FAILED")
                    put("detail", msg)
                }.toString()
            }
        }

        override fun finishActiveRideAndReleaseJson(reason: String?): String {
            floatingOverlayController.hide()
            val safeReason = reason?.trim()?.takeIf { it.isNotBlank() } ?: "user_end"
            return executeFinishActiveRideAndRelease(safeReason)
        }

        override fun showFloatingBikeComputerJson(overlayConfigJson: String?): Boolean {
            val cfg = FloatingOverlayLaunchConfig.fromJsonString(overlayConfigJson)
            floatingOverlayConfig = cfg
            floatingOverlayIntensityPct = cfg.intensityPercent
            floatingOverlayDifficultyPct = cfg.trainerDifficultyPercent
            val snapshot = buildFloatingOverlaySnapshot(latestParsedTelemetry.get())
            return floatingOverlayController.show(snapshot)
        }

        override fun hideFloatingBikeComputer() {
            floatingOverlayController.hide()
        }
    }

    override fun onCreate() {
        super.onCreate()
        floatingOverlayController = FloatingBikeComputerOverlayController(
            serviceContext = this,
            onStepControlDelta = { delta -> handleOverlayStepControlDelta(delta) },
            onTogglePause = { handleOverlayTogglePause() },
            onOverlayVisibilityChanged = { active ->
                floatingOverlayActive = active
                if (isForegroundActive.get()) {
                    val note = if (active) "悬浮码表运行中 · 点击还原 3D 座舱" else "骑行控阻运行中"
                    updateForegroundNotification(note)
                }
                broadcastServiceState()
            }
        )
        cyclekitDataDir = File(filesDir, Distribution.DATA).apply { mkdirs() }
        // Validate bundled open-packs in :ride with the exact same PackLoader + SceneRegistry pipeline
        // as MainActivity/OfflineCatalogRepository so open-pack segments are read strictly from
        // validated open-packs FIRST and NEVER fall back to stale legacy cyclekit-catalog copies.
        val bundledOpenPacksSnap = PackLoader(
            bundledOpenPacks = AndroidPackBinaryAssetSource(assets, rootPath = "open-packs"),
            localPacksRootDir = null,
            demoMode = BuildConfig.IS_DEMO_PACK_MODE,
        ).loadAll()
        val bundledOpenPackSceneRegistry = SceneRegistry(
            packs = bundledOpenPacksSnap.scenes,
            quarantinedSegmentIds = bundledOpenPacksSnap.quarantinedSegmentIds,
        )
        commandAssembler = RideSessionCommandAssembler(
            assetReader = if (BuildConfig.IS_DEMO_PACK_MODE) {
                RideCatalogAssetReader { null }
            } else {
                AndroidRideCatalogAssetReader(assets, rootPath = "cyclekit-catalog", fallbackRoots = emptyList())
            },
            cyclekitDataDir = cyclekitDataDir,
            openPackSceneRegistry = bundledOpenPackSceneRegistry,
        )
        screenOffLogger = ScreenOffObserverLogger(
            logFile = File(File(cyclekitDataDir, "logs"), "screen-off-m0.jsonl")
        )
        screenOffLogger.recordCustomEvent(
            "ride_service_created",
            mapOf("pid" to Process.myPid())
        )

        ergCoalescer = ErgCommandCoalescer { targetWatts, epoch ->
            executeErgTargetWatts(targetWatts, epoch)
        }

        gattTransport = if (runtimeAdapterMode == AndroidRuntimeAdapter.RIGSIM) {
            RigSimNoOpBleTransport()
        } else {
            BleTransportFactory.create(
                context = applicationContext,
                listener = gattEventListener,
                screenOffLogger = screenOffLogger
            )
        }

        // P0-1 & P0-2: Load native Rust engine (fail-closed if unavailable) and start with
        // authoritative assets/cyclekit-runtime.json + M0 400W safety limits. Never throw out of
        // onCreate() (prevents START_STICKY crash loops) and never fall back to JVM FTMS writes
        // or physical BLE when adapter == "rigsim".
        val createdClient = CycleKitEngineClientFactory.create(cyclekitDataDir)
        engineClient = createdClient
        if (!createdClient.isNativeRustActive) {
            val reason = (createdClient as? FailClosedCycleKitEngineClient)?.reason
                ?: "Rust native engine unavailable"
            enterFailClosed("NATIVE_ENGINE_UNAVAILABLE", reason)
        } else {
            val limits = SafetyLimitsConfig(
                maxErgWatts = activeMaxErgWatts,
                minSimGradePercent = SafetyLimitsConfig.DEFAULT_MIN_SIM_GRADE_PERCENT,
                maxSimGradePercent = SafetyLimitsConfig.DEFAULT_MAX_SIM_GRADE_PERCENT
            )
            try {
                val rawConfigJson = assets.open(RUNTIME_CONFIG_ASSET_NAME)
                    .bufferedReader(Charsets.UTF_8)
                    .use { it.readText() }
                val effectiveConfigJson = RigSimContract.injectRuntimeAdapterConfig(
                    rawRuntimeConfigJson = rawConfigJson,
                    adapter = runtimeAdapterMode,
                )
                val effectiveBleIo = if (runtimeAdapterMode == AndroidRuntimeAdapter.RIGSIM) {
                    rigSimBleIoSentinel
                } else {
                    nativeBleIoBridge
                }
                createdClient.startWithLimits(
                    configJson = effectiveConfigJson,
                    userDataDir = cyclekitDataDir.absolutePath,
                    bleIo = effectiveBleIo,
                    callbacks = nativeRuntimeCallbacks,
                    limits = limits
                )
            } catch (t: Throwable) {
                val detail = t.message ?: t.javaClass.simpleName
                engineClient = FailClosedCycleKitEngineClient("Engine start failed: $detail")
                enterFailClosed("ENGINE_START_FAILED", detail)
            }
        }
        refreshWalAndFinishedRideSummary()

        val filter = IntentFilter().apply {
            addAction(Intent.ACTION_SCREEN_OFF)
            addAction(Intent.ACTION_SCREEN_ON)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            registerReceiver(screenStateReceiver, filter, RECEIVER_NOT_EXPORTED)
        } else {
            registerReceiver(screenStateReceiver, filter)
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            RideNotificationHelper.ACTION_END_AND_RELEASE -> {
                floatingOverlayController.hide()
                submitReleaseWithBarrier {
                    screenOffLogger.recordCustomEvent("notification_end_and_release_clicked")
                    performGracefulRelease(stopServiceAfter = true)
                }
                return START_NOT_STICKY
            }
            RideNotificationHelper.ACTION_HIDE_FLOATING_OVERLAY -> {
                floatingOverlayController.hide()
                return START_STICKY
            }
        }
        return START_STICKY
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        if (::floatingOverlayController.isInitialized) {
            floatingOverlayController.onConfigurationChanged()
        }
    }

    override fun onBind(intent: Intent?): IBinder = aidlBinder

    override fun onTaskRemoved(rootIntent: Intent?) {
        // Adhere strictly to android:stopWithTask="false": continue BLE control & WAL recording
        // while logging task removal for ColorOS / Android M0 behavioral telemetry.
        val active = isRidingOrConnected.get() || isForegroundActive.get()
        screenOffLogger.recordTaskRemoved(stillRiding = active)
        broadcastServiceState()
        super.onTaskRemoved(rootIntent)
    }

    override fun onDestroy() {
        if (::floatingOverlayController.isInitialized) {
            runCatching { floatingOverlayController.hide() }
        }
        runCatching { unregisterReceiver(screenStateReceiver) }
        releaseWakeLock()
        ergCoalescer.shutdown()
        // P1-7: Never block the main thread during onDestroy() (prevents ANR while engine
        // executes up to 3.8s FTMS release + WAL flush). Offload teardown to a high-priority thread.
        val teardownThread = Thread({
            runCatching { shutdownEngineOnce(3_800L) }
            runCatching { gattTransport.shutdown() }
            runCatching { broadcaster.shutdown() }
            runCatching { serviceExecutor.shutdownNow() }
            runCatching {
                releaseExecutor.shutdown()
                releaseExecutor.awaitTermination(500L, TimeUnit.MILLISECONDS)
            }
        }, "cyclekit-ride-destroy").apply {
            priority = Thread.MAX_PRIORITY
            isDaemon = false
        }
        teardownThread.start()
        super.onDestroy()
    }

    private fun isReleasing(): Boolean = releasingCount.get() > 0

    private fun beginReleaseBarrier(): Long {
        releasingCount.incrementAndGet()
        val nextEpoch = controlEpoch.incrementAndGet()
        ergCoalescer.invalidateBefore(nextEpoch)
        runCatching { engineClient.advanceControlEpoch(nextEpoch) }
        return nextEpoch
    }

    private fun finishReleaseBarrier() {
        val nativeEpoch = runCatching { engineClient.currentControlEpoch() }
            .getOrDefault(controlEpoch.get())
        val synced = controlEpoch.updateAndGet { cur -> maxOf(cur, nativeEpoch) }
        ergCoalescer.syncMinEpoch(synced)
        releasingCount.updateAndGet { cur -> (cur - 1).coerceAtLeast(0) }
    }

    private fun submitReleaseWithBarrier(task: () -> Unit): Future<*>? {
        beginReleaseBarrier()
        return try {
            releaseExecutor.submit {
                task()
            }
        } catch (e: RejectedExecutionException) {
            releasingCount.updateAndGet { cur -> (cur - 1).coerceAtLeast(0) }
            val msg = e.message ?: "releaseExecutor rejected"
            lastWarning = "RELEASE_REJECTED: $msg"
            broadcaster.broadcastRuntimeError("RELEASE_REJECTED", msg)
            broadcastServiceState()
            null
        }
    }

    private fun executeStartRideSession(launchConfigJson: String): String {
        if (!isControlEnabled()) {
            reportControlBlocked("startRideSessionJson")
            return JSONObject().apply {
                put("ok", false)
                put("error", "CONTROL_DISABLED")
                put("detail", controlDisabledReason ?: "Native Rust engine inactive (fail-closed)")
            }.toString()
        }

        // Clear any stale warning (e.g. FTMS_STOPPED_BY_USER from prior ride release) on new ride launch
        lastWarning = ""

        val orchestrator = RideStartOrchestrator(
            commandAssembler = commandAssembler,
            getEngineSnapshotJson = { engineClient.getEngineSnapshotJson() },
            dispatchCommandJson = { cmd -> engineClient.dispatchCommandJson(cmd) }
        )
        val result = orchestrator.execute(launchConfigJson)
        if (!result.ok) {
            val code = result.errorCode ?: "START_RIDE_FAILED"
            val detail = result.errorDetail ?: result.responseJson
            lastWarning = "$code: $detail"
            broadcaster.broadcastRuntimeError(code, detail)
            refreshEngineMetadataAndWalSummary()
            broadcastServiceState()
            return result.responseJson
        }

        lastWarning = ""
        lastActiveWorkoutId = result.activeWorkoutId
        lastActiveRouteId = result.activeRouteId
        lastManualSimGradePct = null
        latestParsedTelemetry.set(ParsedTelemetryDelta())
        latestTelemetryJson.set("{}")
        rideSessionNonce.incrementAndGet()
        refreshEngineMetadataAndWalSummary()
        broadcastServiceState()
        return result.responseJson
    }

    /**
     * P0-5: Ends the active ride, waits synchronously for Rust to seal the `.fit` file and
     * return the exact `activityId` / `fitFilePath`, then executes a graceful trainer release
     * (`stopServiceAfter = false`) while keeping `CycleKitMobileSession` and BLE peripherals alive
     * for immediate consecutive rides.
     */
    private fun executeFinishActiveRideAndRelease(reason: String): String {
        var endResp: String? = null
        var resultResp: String? = null
        var endError: String? = null

        try {
            serviceExecutor.submit(Callable {
                if (isControlEnabled()) {
                    val reqId = "cyclekit-end-${System.currentTimeMillis()}"
                    val endCmd = JSONObject().apply {
                        put("method", "activity.end")
                        put("requestId", reqId)
                        put(
                            "params",
                            JSONObject().apply {
                                put("request_id", reqId)
                                put("reason", reason)
                            }
                        )
                    }.toString()
                    endResp = runCatching { engineClient.dispatchCommandJson(endCmd) }
                        .onFailure { endError = it.message ?: it.javaClass.simpleName }
                        .getOrNull()

                    val resultCmd = JSONObject().apply {
                        put("method", "activity.result")
                        put("params", JSONObject())
                    }.toString()
                    resultResp = runCatching { engineClient.dispatchCommandJson(resultCmd) }.getOrNull()
                }
            }).get(12_000L, TimeUnit.MILLISECONDS)
        } catch (t: Throwable) {
            endError = t.message ?: t.javaClass.simpleName
        }

        val releaseOutcomeRef = AtomicReference(
            ReleaseOutcome(confirmed = false, confirmationLevel = "unconfirmed", detail = "not_run")
        )
        val releaseFuture = submitReleaseWithBarrier {
            val outcome = performGracefulRelease(stopServiceAfter = false, releaseBarrierOnExit = true)
            releaseOutcomeRef.set(outcome)
        }
        runCatching { releaseFuture?.get(5_000L, TimeUnit.MILLISECONDS) }

        val payload = RideSessionCommandAssembler.extractFinishedRidePayload(endResp, resultResp)
        if (payload.optString("fitFilePath", "").isBlank()) {
            val actId = payload.optString("activityId", "").trim()
            val exactFit = resolveFitPathByActivityId(cyclekitDataDir, actId)
            if (exactFit != null) {
                payload.put("fitFilePath", exactFit.absolutePath)
                payload.put("fitPath", exactFit.absolutePath)
            }
        }
        val releaseOutcome = releaseOutcomeRef.get()
        payload.put("ok", endError == null)
        if (endError != null) {
            payload.put("error", endError)
        }
        payload.put("releaseConfirmed", releaseOutcome.confirmed)
        payload.put("releaseConfirmationLevel", releaseOutcome.confirmationLevel)
        payload.put("releaseDetail", releaseOutcome.detail)

        val finishedJson = payload.toString()
        lastFinishedRideJson = finishedJson
        refreshEngineMetadataAndWalSummary()
        // Keep the exact finished ride payload from this session rather than overwriting with an older scan
        if (payload.optString("fitFilePath", "").isNotBlank() || payload.optString("activityId", "").isNotBlank()) {
            lastFinishedRideJson = finishedJson
        }
        broadcastServiceState()
        return finishedJson
    }

    private fun reportControllableDisabled(operation: String) {
        val msg = "$operation blocked: 骑行台处于只读遥测模式（可控阻力开关已关闭）"
        lastWarning = "CONTROLLABLE_DISABLED: $msg"
        broadcaster.broadcastRuntimeError("CONTROLLABLE_DISABLED", msg)
        broadcastServiceState()
    }

    private fun syncRigSimAddressesFromCommand(method: String, params: JSONObject?, responseJson: String) {
        val normMethod = method.trim().lowercase()
        val parsedResp = runCatching { JSONObject(responseJson) }.getOrNull()
        val ok = parsedResp?.optBoolean("ok", true) != false && parsedResp?.optJSONObject("error") == null
        if (!ok) return
        when (normMethod) {
            RigSimContract.METHOD_AUTO_CONNECT -> {
                connectedTrainerAddress = RigSimContract.TRAINER_DEVICE_ID
                if (params?.optBoolean("include_hr", true) != false) {
                    connectedHrAddress = RigSimContract.HR_DEVICE_ID
                }
            }
            "devices.connect", "devices.reconnect" -> {
                val kind = params?.optString("kind", "")?.trim()?.lowercase().orEmpty()
                val devId = RigSimContract.normalizeDeviceAddress(params?.optString("device_id", ""))
                if (kind == "trainer" || devId == RigSimContract.TRAINER_DEVICE_ID) {
                    connectedTrainerAddress = devId.ifEmpty { RigSimContract.TRAINER_DEVICE_ID }
                } else if (kind == "heart_rate" || devId == RigSimContract.HR_DEVICE_ID) {
                    connectedHrAddress = devId.ifEmpty { RigSimContract.HR_DEVICE_ID }
                }
            }
            "devices.disconnect" -> {
                val kind = params?.optString("kind", "")?.trim()?.lowercase().orEmpty()
                if (kind == "trainer") connectedTrainerAddress = null
                if (kind == "heart_rate") connectedHrAddress = null
            }
        }
    }

    private fun refreshTrainerQuirkMetadata() {
        val quirk = runCatching { engineClient.trainerQuirkProfile() }.getOrNull()
        if (quirk != null) {
            trainerQuirkLabel = quirk.brand.ifBlank { "Standard" }
            trainerManufacturer = quirk.manufacturer
            trainerModel = quirk.model
            trainerFirmware = quirk.firmware
            if (!trainerSimFeatureKnown) {
                trainerSimSupported = FtmsFeatureParser.fallbackSimSupportForDeviceName(quirk.model)
            }
        }
    }

    private fun refreshEngineMetadataAndWalSummary() {
        val snap = runCatching { JSONObject(engineClient.getEngineSnapshotJson()) }.getOrNull()
        if (snap != null) {
            val activity = snap.optJSONObject("activity")
            val state = activity?.optString("state")?.takeIf { it.isNotBlank() && it != "null" }
                ?: "idle"
            lastActivityState = state
            lastActiveWorkoutId = activity?.optString("workout_id")
                ?.takeIf { it.isNotBlank() && it != "null" }
            val vk = snap.optJSONObject("virtual_kinematics")
            lastActiveRouteId = vk?.optString("route_id")
                ?.takeIf { it.isNotBlank() && it != "null" }
                ?: lastActiveRouteId
        }
        refreshWalAndFinishedRideSummary()
    }

    private fun refreshWalAndFinishedRideSummary() {
        pendingWalCount = scanPendingWalCount(cyclekitDataDir)
        lastFinishedRideJson = scanLastFinishedRideJson(cyclekitDataDir)
    }

    private fun reportErgBlockedDuringRelease(watts: Int) {
        val msg = "卸阻进行中，已拦截 ERG ${watts}W 写入"
        lastWarning = "ERG_BLOCKED_DURING_RELEASE: $msg"
        screenOffLogger.recordCustomEvent(
            "erg_blocked_during_release",
            mapOf("requestedWatts" to watts, "epoch" to controlEpoch.get())
        )
        broadcaster.broadcastRuntimeError("ERG_BLOCKED_DURING_RELEASE", msg)
        broadcastServiceState()
    }

    private fun isControlEnabled(): Boolean {
        return engineClient.isNativeRustActive && controlDisabledReason == null
    }

    private fun enterFailClosed(code: String, detail: String) {
        controlDisabledReason = "$code: $detail"
        lastWarning = "$code: $detail"
        lastErgTargetWatts = 0
        ergCoalescer.clear()
        screenOffLogger.recordCustomEvent(
            "fail_closed_entered",
            mapOf("code" to code, "detail" to detail)
        )
        broadcaster.broadcastRuntimeError(code, detail)
        broadcastServiceState()
    }

    private fun reportControlBlocked(operation: String) {
        val reason = controlDisabledReason ?: "Native Rust engine inactive (fail-closed)"
        val msg = "$operation blocked: $reason"
        lastWarning = "CONTROL_DISABLED: $msg"
        broadcaster.broadcastRuntimeError("CONTROL_DISABLED", msg)
        broadcastServiceState()
    }

    private fun executeErgTargetWatts(clampedWatts: Int, epoch: Long) {
        if (!isControlEnabled()) {
            reportControlBlocked("setErgTargetWatts($clampedWatts)")
            return
        }
        if (!controllableEnabled) {
            reportControllableDisabled("setErgTargetWatts($clampedWatts)")
            return
        }
        if (isReleasing() || epoch < controlEpoch.get()) {
            reportErgBlockedDuringRelease(clampedWatts)
            return
        }
        try {
            val outcome = engineClient.setErgTargetWatts(clampedWatts, epoch)
            if (outcome.blocked) {
                val code = outcome.code?.takeIf { it.isNotBlank() } ?: "ERG_BLOCKED_DURING_RELEASE"
                val detail = outcome.detail ?: "ERG ${clampedWatts}W 已被 epoch 栅栏拦截"
                lastWarning = "$code: $detail"
                screenOffLogger.recordCustomEvent(
                    "erg_target_blocked",
                    mapOf("requestedWatts" to clampedWatts, "epoch" to epoch, "code" to code)
                )
                broadcaster.broadcastRuntimeError(code, detail)
            } else if (outcome.ok) {
                // P0-A: Re-verify epoch & release state before updating cached targetWatts
                if (epoch >= controlEpoch.get() && !isReleasing()) {
                    lastErgTargetWatts = outcome.targetWatts
                    screenOffLogger.recordCustomEvent(
                        "erg_target_confirmed",
                        mapOf(
                            "watts" to outcome.targetWatts,
                            "epoch" to epoch,
                            "outcome" to outcome.outcome
                        )
                    )
                } else {
                    screenOffLogger.recordCustomEvent(
                        "erg_target_stale_post_release_ignored",
                        mapOf("watts" to outcome.targetWatts, "epoch" to epoch)
                    )
                }
            } else {
                val detail = buildString {
                    append("ERG ${clampedWatts}W 未生效 (outcome=${outcome.outcome}")
                    if (outcome.resultCode != null) append(", resultCode=${outcome.resultCode}")
                    if (outcome.detail != null) append(", error=${outcome.detail}")
                    append(")")
                }
                lastWarning = "ERG_SET_REJECTED: $detail"
                screenOffLogger.recordCustomEvent(
                    "erg_target_rejected",
                    mapOf(
                        "requestedWatts" to clampedWatts,
                        "outcome" to outcome.outcome,
                        "resultCode" to (outcome.resultCode ?: -1)
                    )
                )
                broadcaster.broadcastRuntimeError("ERG_SET_REJECTED", detail)
            }
        } catch (t: Throwable) {
            val detail = t.message ?: t.javaClass.simpleName
            lastWarning = "ERG_SET_FAILED: $detail"
            screenOffLogger.recordCustomEvent(
                "erg_target_failed",
                mapOf("requestedWatts" to clampedWatts, "error" to detail)
            )
            broadcaster.broadcastRuntimeError("ERG_SET_FAILED", detail)
        }
        broadcastServiceState()
    }

    private val nativeBleIoBridge: NativeBleIoBridge by lazy {
        createStrictBleIoBridge(gattTransport)
    }

    private val gattEventListener = object : AndroidGattEventListener {
        override fun onScanResult(address: String, name: String?, rssi: Int, serviceUuids: List<String>) {
            engineClient.onScanResult(address, name, rssi, serviceUuids)
            val json = JSONObject().apply {
                put("address", address)
                put("name", name ?: "Unknown BLE Device")
                put("rssi", rssi)
                put("serviceUuids", JSONArray(serviceUuids))
            }.toString()
            broadcaster.broadcastScanResult(json)
        }

        override fun onConnected(address: String) {
            isRidingOrConnected.set(true)
            ensureConnectedDeviceForeground("已连接外设", address)
            acquireWakeLock()
            engineClient.onConnected(address)
            broadcastServiceState()
        }

        override fun onMtuChanged(address: String, mtu: Int, ok: Boolean) {
            engineClient.onMtuChanged(address, mtu, ok)
        }

        override fun onServicesDiscovered(
            address: String,
            characteristics: List<DiscoveredGattCharacteristic>,
            ok: Boolean,
            status: Int
        ) {
            if (!ok) {
                lastWarning = "SERVICES_DISCOVERY_ERROR: status=$status"
                engineClient.onServicesDiscovered(address, emptyList())
                broadcastServiceState()
                return
            }
            engineClient.onServicesDiscovered(address, characteristics)
        }

        override fun onCharacteristicRead(
            address: String,
            characteristicUuid: String,
            value: ByteArray,
            ok: Boolean
        ) {
            if (ok && BleUuidConstants.normalizeUuid(characteristicUuid) ==
                BleUuidConstants.normalizeUuid(BleUuidConstants.FTMS_FEATURE_UUID.toString())
            ) {
                FtmsFeatureParser.parse(value)?.let { caps ->
                    applyTrainerFtmsFeatures(address, caps)
                }
            }
            engineClient.onCharacteristicRead(address, characteristicUuid, value, ok, if (ok) null else "read_failed")
        }

        override fun onFtmsFeatureCapabilitiesChanged(
            address: String,
            capabilities: FtmsFeatureCapabilities
        ) {
            applyTrainerFtmsFeatures(address, capabilities)
        }

        override fun onCharacteristicWrite(
            address: String,
            characteristicUuid: String,
            ok: Boolean,
            status: Int
        ) {
            engineClient.onCharacteristicWrite(
                address,
                characteristicUuid,
                ok,
                if (ok) null else "gatt_write_status=$status"
            )
        }

        override fun onCharacteristicChanged(
            address: String,
            characteristicUuid: String,
            value: ByteArray
        ) {
            val norm = BleUuidConstants.normalizeUuid(characteristicUuid)
            if (norm == BleUuidConstants.normalizeUuid(BleUuidConstants.FTMS_INDOOR_BIKE_DATA_UUID.toString())) {
                screenOffLogger.recordFtmsPacket(powerWatts = lastPowerW)
            } else if (norm == BleUuidConstants.normalizeUuid(BleUuidConstants.HEART_RATE_MEASUREMENT_UUID.toString())) {
                screenOffLogger.recordHrPacket(bpm = lastHrBpm)
            }
            engineClient.onCharacteristicChanged(address, characteristicUuid, value)
        }

        override fun onSubscribeResult(
            address: String,
            characteristicUuid: String,
            ok: Boolean,
            status: Int
        ) {
            engineClient.onSubscribeResult(
                address,
                characteristicUuid,
                ok,
                if (ok) null else "gatt_subscribe_status=$status"
            )
            broadcastServiceState()
        }

        override fun onDisconnected(
            address: String,
            status: Int,
            cooldownApplied: Boolean,
            reason: String
        ) {
            val norm = address.trim().uppercase()
            if (connectedTrainerAddress == norm) {
                connectedTrainerAddress = null
                trainerSimSupported = true
                trainerSimFeatureKnown = false
            }
            if (connectedHrAddress == norm) connectedHrAddress = null
            if (connectedCpsAddress == norm) connectedCpsAddress = null
            if (connectedCscAddress == norm) connectedCscAddress = null
            engineClient.onDisconnected(address, status)
            // P2-6: Release WakeLock immediately once no active BLE connections remain.
            if (connectedTrainerAddress == null &&
                connectedHrAddress == null &&
                connectedCpsAddress == null &&
                connectedCscAddress == null
            ) {
                isRidingOrConnected.set(false)
                releaseWakeLock()
            }
            broadcastServiceState()
        }

        override fun onTransportWarning(code: String, message: String) {
            lastWarning = "$code: $message"
            screenOffLogger.recordCustomEvent("ble_warning", mapOf("code" to code, "message" to message))
            broadcaster.broadcastRuntimeError(code, message)
            broadcastServiceState()
        }
    }

    private val nativeRuntimeCallbacks = object : NativeRuntimeCallbacks {
        override fun onTelemetryDeltaJson(deltaJson: String) {
            latestTelemetryJson.set(deltaJson)
            val now = System.currentTimeMillis()
            // 20Hz throttle (50ms window) over AIDL
            val prev = lastBroadcastMs.get()
            if (now - prev >= 45L && lastBroadcastMs.compareAndSet(prev, now)) {
                parseSummaryFields(deltaJson)
                broadcaster.broadcastTelemetry(deltaJson)
                // Throttle ongoing notification updates while screen is interactive (5s) to cut
                // ColorOS SystemUI binder churn during 3D riding; update immediately on state change
                // or at 1Hz when screen is off / backgrounded.
                val notifIntervalMs = if (isScreenInteractive) 5_000L else 1_000L
                val stateChanged = lastActivityState != lastNotifiedActivityState
                val prevNotif = lastNotificationUpdateMs.get()
                if (isForegroundActive.get() && (stateChanged || now - prevNotif >= notifIntervalMs) &&
                    lastNotificationUpdateMs.compareAndSet(prevNotif, now)
                ) {
                    lastNotifiedActivityState = lastActivityState
                    updateForegroundNotification()
                }
            }
        }

        override fun onRuntimeError(code: String, message: String) {
            // P1-2: #11 auto-reconnect backfill for trainer address so UI recovers immediately.
            if (code.equals("TRAINER_RECONNECTED", ignoreCase = true)) {
                val reconnectedAddr = message.trim().uppercase().takeIf { it.isNotEmpty() }
                if (reconnectedAddr != null) {
                    connectedTrainerAddress = reconnectedAddr
                }
                isRidingOrConnected.set(true)
                refreshTrainerQuirkMetadata()
                screenOffLogger.recordCustomEvent(
                    "trainer_reconnected",
                    mapOf("address" to (reconnectedAddr ?: ""))
                )
                broadcastServiceState()
                return
            }

            // Expected FTMS 0x2ADA:0x02 echo while releasing or after a session ended should not
            // pollute lastWarning and bleed into the next ride's safety alert banner.
            val isExpectedStopEcho = code.equals("FTMS_STOPPED_BY_USER", ignoreCase = true) && (
                isReleasing() ||
                    lastActivityState.equals("idle", ignoreCase = true) ||
                    lastActivityState.equals("ended", ignoreCase = true) ||
                    lastActivityState.equals("ending", ignoreCase = true)
                )
            if (isExpectedStopEcho) {
                screenOffLogger.recordCustomEvent(
                    "ftms_stopped_during_release_ignored",
                    mapOf("code" to code, "activityState" to lastActivityState)
                )
                return
            }

            lastWarning = "$code: $message"
            screenOffLogger.recordCustomEvent("runtime_error", mapOf("code" to code, "message" to message))
            broadcaster.broadcastRuntimeError(code, message)

            // P0-4 + P2-4: On BLE orchestrator panic / worker stop / unrecoverable engine panic,
            // immediately disconnect physical GATT links as a hardware safety fallback and
            // disable control until service restart, clearing all 4 peripheral slots.
            if (isFatalPanicErrorCode(code)) {
                enterFailClosed(code, message)
                runCatching {
                    releaseExecutor.execute {
                        runCatching { gattTransport.disconnectAll() }
                        connectedTrainerAddress = null
                        connectedHrAddress = null
                        connectedCpsAddress = null
                        connectedCscAddress = null
                        isRidingOrConnected.set(false)
                        releaseWakeLock()
                        broadcastServiceState()
                    }
                }
            }
        }
    }

    private fun parseSummaryFields(deltaJson: String) {
        val previous = latestParsedTelemetry.get()
        val parsed = TelemetryDeltaParser.parse(deltaJson, previous)
        latestParsedTelemetry.set(parsed)
        if (lastManualSimGradePct != null && kotlin.math.abs(parsed.gradePct - previous.gradePct) >= 0.05) {
            lastManualSimGradePct = null
            broadcastServiceState()
        }
        lastPowerW = parsed.powerW
        if (parsed.targetWatts > 0 && !isReleasing()) {
            lastErgTargetWatts = parsed.targetWatts
        }
        lastHrBpm = parsed.heartRateBpm
        lastElapsedS = parsed.elapsedS.toLong()
        lastLoadPoints = parsed.loadPoints
        val prevState = lastActivityState
        if (parsed.activityState.isNotBlank()) {
            lastActivityState = parsed.activityState
        }
        if (parsed.activeRouteId != null) {
            lastActiveRouteId = parsed.activeRouteId
        }
        if (parsed.activeWorkoutId != null) {
            lastActiveWorkoutId = parsed.activeWorkoutId
        }
        if (prevState != lastActivityState && lastActivityState == "ended") {
            if (::floatingOverlayController.isInitialized) {
                floatingOverlayController.hide()
            }
            refreshWalAndFinishedRideSummary()
        }
        if (floatingOverlayActive && ::floatingOverlayController.isInitialized) {
            val nowMs = System.currentTimeMillis()
            val prevPush = lastOverlayPushMs.get()
            if (prevState != lastActivityState || (nowMs - prevPush >= 100L && lastOverlayPushMs.compareAndSet(prevPush, nowMs))) {
                floatingOverlayController.updateSnapshot(buildFloatingOverlaySnapshot(parsed))
            }
        }
    }

    private fun handleOverlayStepControlDelta(deltaPercent: Int) {
        val cfg = floatingOverlayConfig ?: return
        if (!isControlEnabled() || !controllableEnabled || cfg.isFreeRide) return
        val cmdJson = if (cfg.isSimMode) {
            val next = (floatingOverlayDifficultyPct + deltaPercent).coerceIn(30, 100)
            floatingOverlayDifficultyPct = next
            JSONObject().apply {
                put("method", "activity.trainer_difficulty")
                put("params", JSONObject().apply { put("percent", next) })
            }.toString()
        } else {
            val next = (floatingOverlayIntensityPct + deltaPercent).coerceIn(50, 125)
            floatingOverlayIntensityPct = next
            JSONObject().apply {
                put("method", "activity.intensity")
                put("params", JSONObject().apply { put("percent", next) })
            }.toString()
        }
        floatingOverlayController.updateSnapshot(buildFloatingOverlaySnapshot(latestParsedTelemetry.get()))
        serviceExecutor.execute {
            runCatching { engineClient.dispatchCommandJson(cmdJson) }
            broadcastServiceState()
        }
    }

    private fun handleOverlayTogglePause() {
        val currentlyPaused = lastActivityState.equals("paused", ignoreCase = true)
        val method = if (currentlyPaused) "activity.resume" else "activity.pause"
        lastActivityState = if (currentlyPaused) "running" else "paused"
        floatingOverlayController.updateSnapshot(buildFloatingOverlaySnapshot(latestParsedTelemetry.get()))
        val cmdJson = """{"method":"$method","params":{}}"""
        serviceExecutor.execute {
            runCatching { engineClient.dispatchCommandJson(cmdJson) }
            refreshEngineMetadataAndWalSummary()
            broadcastServiceState()
        }
    }

    private fun buildFloatingOverlaySnapshot(parsed: ParsedTelemetryDelta): FloatingBikeComputerSnapshot {
        val cfg = floatingOverlayConfig ?: FloatingOverlayLaunchConfig(
            title = "骑行训练",
            isSimMode = false,
            isFreeRide = false,
            ftpWatts = 250,
            intensityPercent = floatingOverlayIntensityPct,
            trainerDifficultyPercent = floatingOverlayDifficultyPct,
            workoutTotalSeconds = 0,
            segmentLengthMeters = 0.0
        )
        val powerFresh = parsed.powerCurrent && (parsed.powerAgeSec == null || parsed.powerAgeSec <= 2.5)
        val cadenceFresh = parsed.cadenceCurrent && (parsed.cadenceAgeSec == null || parsed.cadenceAgeSec <= 2.5)
        val hrFresh = parsed.hrCurrent && (parsed.hrAgeSec == null || parsed.hrAgeSec <= 5.0)
        val effectiveElapsed = parsed.elapsedS
        val effectiveTimeline = maxOf(parsed.timelineS, effectiveElapsed)
        val segLen = cfg.segmentLengthMeters.coerceAtLeast(1.0)
        val segProgress = if (cfg.isSimMode && cfg.segmentLengthMeters > 0.0) {
            val covered = if (parsed.segmentCoveredM > 0.0) {
                parsed.segmentCoveredM
            } else if (parsed.segmentRemainingM != null) {
                (segLen - parsed.segmentRemainingM).coerceAtLeast(0.0)
            } else {
                parsed.distanceM
            }
            (covered / segLen).toFloat().coerceIn(0f, 1f)
        } else {
            0f
        }
        val paused = parsed.activityState.equals("paused", ignoreCase = true) ||
            lastActivityState.equals("paused", ignoreCase = true)
        return FloatingBikeComputerSnapshot(
            title = cfg.title,
            isSimMode = cfg.isSimMode,
            isFreeRide = cfg.isFreeRide,
            isPaused = paused,
            ftpWatts = cfg.ftpWatts,
            powerWatts = if (powerFresh) parsed.powerW else null,
            targetWatts = (parsed.targetWatts.takeIf { it > 0 } ?: lastErgTargetWatts.takeIf { it > 0 }),
            heartRateBpm = if (hrFresh) parsed.heartRateBpm else null,
            cadenceRpm = if (cadenceFresh) parsed.cadenceRpm else null,
            gradePct = if (cfg.isSimMode) (lastManualSimGradePct ?: parsed.gradePct) else null,
            elapsedSeconds = effectiveElapsed,
            timelineSeconds = effectiveTimeline,
            stepRemainingSeconds = parsed.stepRemainingS,
            workoutTotalSeconds = cfg.workoutTotalSeconds,
            segmentRemainingMeters = parsed.segmentRemainingM,
            segmentProgressFraction = segProgress,
            intensityPercent = floatingOverlayIntensityPct,
            trainerDifficultyPercent = floatingOverlayDifficultyPct,
            canAdjustControl = isControlEnabled() && controllableEnabled,
            workoutSteps = cfg.workoutSteps
        )
    }

    private fun ensureConnectedDeviceForeground(statusNote: String, address: String? = null) {
        if (isForegroundActive.get()) {
            updateForegroundNotification(statusNote)
            return
        }
        // Android 14+ requires BLUETOOTH_CONNECT permission before starting FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val granted = ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.BLUETOOTH_CONNECT
            ) == PackageManager.PERMISSION_GRANTED
            if (!granted) {
                if (address != null && !gattTransport.requiresAndroidBluetoothConnectForForeground(address)) {
                    screenOffLogger.recordCustomEvent(
                        "fgs_skipped_no_bt_connect_for_local_transport",
                        mapOf("address" to address)
                    )
                    return
                }
                lastWarning = "FGS_MISSING_BLUETOOTH_CONNECT"
                broadcaster.broadcastRuntimeError(
                    "FGS_MISSING_BLUETOOTH_CONNECT",
                    "Cannot start connectedDevice foreground service without BLUETOOTH_CONNECT"
                )
                return
            }
        }

        val notification = RideNotificationHelper.buildNotification(
            context = this,
            powerW = lastPowerW,
            targetW = lastErgTargetWatts,
            heartRateBpm = lastHrBpm,
            elapsedSeconds = lastElapsedS,
            loadPoints = lastLoadPoints,
            statusNote = statusNote
        )

        try {
            startForeground(
                RideNotificationHelper.NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE
            )
            isForegroundActive.set(true)
            acquireWakeLock()
        } catch (t: Throwable) {
            lastWarning = "START_FOREGROUND_FAILED: ${t.message}"
            broadcaster.broadcastRuntimeError("START_FOREGROUND_FAILED", t.message ?: "startForeground threw")
        }
    }

    private fun updateForegroundNotification(statusNote: String = "骑行控阻运行中") {
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        val notification = RideNotificationHelper.buildNotification(
            context = this,
            powerW = lastPowerW,
            targetW = lastErgTargetWatts,
            heartRateBpm = lastHrBpm,
            elapsedSeconds = lastElapsedS,
            loadPoints = lastLoadPoints,
            statusNote = statusNote
        )
        runCatching {
            manager.notify(RideNotificationHelper.NOTIFICATION_ID, notification)
        }
    }

    private fun performGracefulRelease(
        stopServiceAfter: Boolean,
        releaseBarrierOnExit: Boolean = true
    ): ReleaseOutcome {
        val startMs = System.currentTimeMillis()
        ergCoalescer.clear()
        lastErgTargetWatts = 0
        lastManualSimGradePct = null

        if (stopServiceAfter) {
            if (::floatingOverlayController.isInitialized) {
                floatingOverlayController.hide()
            }
            // P1-8 + P1-7: Shutdown Rust engine FIRST (graceful FTMS release + WAL flush/seal while
            // GATT transport is still connected), THEN transition explicitly into closed terminal
            // state (controlDisabledReason != null, isReleasing stays true) and disconnect GATT.
            val ok = runCatching {
                shutdownEngineOnce(3_800L)
                true
            }.getOrDefault(false)
            controlDisabledReason = ENGINE_SHUTDOWN_COMPLETED_REASON
            val elapsedMs = System.currentTimeMillis() - startMs
            screenOffLogger.recordCustomEvent(
                "graceful_release_completed",
                mapOf("ok" to ok, "elapsedMs" to elapsedMs, "stopAfter" to true)
            )
            gattTransport.disconnectAll()
            connectedTrainerAddress = null
            connectedHrAddress = null
            connectedCpsAddress = null
            connectedCscAddress = null
            isRidingOrConnected.set(false)
            releaseWakeLock()
            refreshWalAndFinishedRideSummary()
            if (isForegroundActive.compareAndSet(true, false)) {
                stopForeground(STOP_FOREGROUND_REMOVE)
            }
            broadcastServiceState()
            stopSelf()
            return ReleaseOutcome(
                confirmed = ok,
                confirmationLevel = if (ok) "confirmed" else "unconfirmed",
                detail = if (ok) "shutdown_completed" else "shutdown_failed"
            )
        } else {
            var outcome = ReleaseOutcome(
                confirmed = false,
                confirmationLevel = "unconfirmed",
                detail = "not_executed"
            )
            try {
                outcome = runCatching {
                    engineClient.releaseTrainerControlGraceful(3_800L)
                }.getOrElse { t ->
                    ReleaseOutcome(
                        confirmed = false,
                        confirmationLevel = "unconfirmed",
                        detail = t.message ?: t.javaClass.simpleName
                    )
                }
                val elapsedMs = System.currentTimeMillis() - startMs
                screenOffLogger.recordCustomEvent(
                    "graceful_release_completed",
                    mapOf(
                        "ok" to outcome.confirmed,
                        "confirmation" to outcome.confirmationLevel,
                        "elapsedMs" to elapsedMs,
                        "stopAfter" to false
                    )
                )
                // P1-1: Never silently report ok=true when release is unconfirmed or shallow_stop.
                if (!outcome.confirmed) {
                    val detail = formatReleaseUnconfirmedDetail(outcome)
                    lastWarning = "RELEASE_UNCONFIRMED: $detail"
                    broadcaster.broadcastRuntimeError("RELEASE_UNCONFIRMED", detail)
                }
            } finally {
                if (releaseBarrierOnExit) {
                    finishReleaseBarrier()
                    refreshWalAndFinishedRideSummary()
                    broadcastServiceState()
                }
            }
            return outcome
        }
    }

    private fun shutdownEngineOnce(budgetMs: Long) {
        if (engineShutdownDone.compareAndSet(false, true)) {
            engineClient.shutdown(budgetMs)
        }
    }

    @SuppressLint("WakelockTimeout")
    private fun acquireWakeLock() {
        if (wakeLock?.isHeld == true) return
        val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "CycleStopCycleKit:RideWakeLock").apply {
            setReferenceCounted(false)
            // Bounded 4-hour safety cap, renewed on reconnect if needed
            acquire(4L * 60L * 60L * 1_000L)
        }
    }

    private fun releaseWakeLock() {
        runCatching {
            if (wakeLock?.isHeld == true) {
                wakeLock?.release()
            }
        }
        wakeLock = null
    }

    private fun buildServiceStateJson(): String = JSONObject().apply {
        put("rideProcessPid", Process.myPid())
        put("backend", engineClient.backendName)
        put("nativeRustActive", engineClient.isNativeRustActive)
        put("controlEnabled", isControlEnabled())
        put("controlDisabledReason", controlDisabledReason ?: JSONObject.NULL)
        put("controllableEnabled", controllableEnabled)
        put("maxErgWatts", activeMaxErgWatts)
        put("foregroundActive", isForegroundActive.get())
        put("trainerAddress", connectedTrainerAddress ?: JSONObject.NULL)
        put("hrAddress", connectedHrAddress ?: JSONObject.NULL)
        put("cpsAddress", connectedCpsAddress ?: JSONObject.NULL)
        put("cscAddress", connectedCscAddress ?: JSONObject.NULL)
        put("trainerQuirkLabel", trainerQuirkLabel)
        put("trainerManufacturer", trainerManufacturer ?: JSONObject.NULL)
        put("trainerModel", trainerModel ?: JSONObject.NULL)
        put("trainerFirmware", trainerFirmware ?: JSONObject.NULL)
        put("trainerSimSupported", trainerSimSupported)
        put("trainerSimFeatureKnown", trainerSimFeatureKnown)
        put("activityState", lastActivityState)
        put("activeRouteId", lastActiveRouteId ?: JSONObject.NULL)
        put("activeWorkoutId", lastActiveWorkoutId ?: JSONObject.NULL)
        put("pendingWalCount", pendingWalCount)
        put("lastFinishedRideJson", lastFinishedRideJson ?: JSONObject.NULL)
        put("targetWatts", lastErgTargetWatts)
        put("manualSimGradePct", lastManualSimGradePct ?: JSONObject.NULL)
        put("rideSessionNonce", rideSessionNonce.get())
        put("legacyLocationDisabled", gattTransport.isLegacyLocationToggleRequiredAndDisabled())
        put("lastWarning", lastWarning)
        put("floatingOverlayActive", floatingOverlayActive)
        put("tickMetrics", engineClient.tickMetricsSnapshot().toJson())
        put("screenOffSnapshot", screenOffLogger.snapshot().toJson())
    }.toString()

    private fun applyTrainerFtmsFeatures(address: String, capabilities: FtmsFeatureCapabilities) {
        val norm = address.trim().uppercase()
        if (connectedTrainerAddress != null && connectedTrainerAddress != norm) return
        val changed = !trainerSimFeatureKnown || trainerSimSupported != capabilities.simParametersSupported
        trainerSimSupported = capabilities.simParametersSupported
        trainerSimFeatureKnown = true
        if (changed) {
            broadcastServiceState()
        }
    }

    private fun broadcastServiceState() {
        broadcaster.broadcastServiceState(buildServiceStateJson())
    }

    companion object {
        const val RUNTIME_CONFIG_ASSET_NAME: String = "cyclekit-runtime.json"
        const val MIN_SAFETY_MAX_ERG_WATTS: Int = 1
        const val MAX_SAFETY_MAX_ERG_WATTS: Int = 2000
        const val ENGINE_SHUTDOWN_COMPLETED_REASON: String =
            "ENGINE_SHUTDOWN_COMPLETED: 骑行已结束，请重新启动服务或重连"

        private val FATAL_PANIC_CODES = setOf(
            "BLE_ORCHESTRATOR_PANIC",
            "BLE_WORKER_STOPPED",
            "ENGINE_PANIC_RECOVERED",
            "ENGINE_WORKER_PANIC"
        )

        internal fun isFatalPanicErrorCode(code: String): Boolean {
            val normalized = code.trim().uppercase()
            return normalized in FATAL_PANIC_CODES || normalized.contains("PANIC")
        }

        internal fun formatReleaseUnconfirmedDetail(outcome: ReleaseOutcome): String {
            return "卸阻未获骑行台完全确认 (${outcome.confirmationLevel}): ${outcome.detail}"
        }

        /**
         * Scans [rootDir] recursively for unsealed FIT WAL `.recording.ndjson` files.
         */
        internal fun scanPendingWalCount(rootDir: File): Int {
            if (!rootDir.exists()) return 0
            return runCatching {
                rootDir.walkTopDown()
                    .filter { it.isFile && it.name.endsWith(".recording.ndjson") }
                    .count()
            }.getOrDefault(0)
        }

        /**
         * Resolves the exact sealed `.fit` file matching [activityId] inside [rootDir]
         * (`guest/activity-results/<activityId>.fit` or `users/<64hex>/activity-results/<activityId>.fit`).
         * Never falls back to an unrelated older `.fit` file.
         */
        internal fun resolveFitPathByActivityId(rootDir: File, activityId: String): File? {
            val safeId = activityId.trim()
            if (safeId.isEmpty() || !RideSessionCommandAssembler.isSafeAssetId(safeId) || !rootDir.exists()) {
                return null
            }
            val targetName = "$safeId.fit"
            return runCatching {
                rootDir.walkTopDown()
                    .firstOrNull { it.isFile && it.name == targetName }
            }.getOrNull()
        }

        /**
         * Scans [rootDir] recursively for the most recently modified sealed `.fit` file
         * (with optional `.fit.ready` marker) and returns a compact summary JSON string.
         */
        internal fun scanLastFinishedRideJson(rootDir: File): String? {
            if (!rootDir.exists()) return null
            val latestFit = runCatching {
                rootDir.walkTopDown()
                    .filter { it.isFile && it.name.endsWith(".fit") }
                    .maxByOrNull { it.lastModified() }
            }.getOrNull() ?: return null
            val readyMarker = File("${latestFit.absolutePath}.ready")
            val activityId = latestFit.name.removeSuffix(".fit")
            return JSONObject().apply {
                put("activityId", activityId)
                put("fitFilePath", latestFit.absolutePath)
                put("fitPath", latestFit.absolutePath)
                put("fileName", latestFit.name)
                put("sizeBytes", latestFit.length())
                put("lastModifiedMs", latestFit.lastModified())
                put("hasReadyMarker", readyMarker.exists())
                put("readyMarkerPath", if (readyMarker.exists()) readyMarker.absolutePath else JSONObject.NULL)
            }.toString()
        }

        /**
         * P1-4: Converts a synchronous `false` return from `BleTransportPort.startScan()` or
         * `connect()` into a typed [MobileBleIoException] so Rust fails fast instead of waiting 10s.
         */
        internal fun mapTransportFailureToBleIoException(
            operation: String,
            address: String?,
            failure: BleTransportFailure?
        ): MobileBleIoException {
            val code = failure?.code?.trim()?.uppercase().orEmpty()
            val detail = failure?.detail?.takeIf { it.isNotBlank() }
                ?: "$operation returned false"
            return when (code) {
                "BLE_SCAN_PERMISSION_DENIED",
                "BLE_CONNECT_PERMISSION_DENIED" -> MobileBleIoException.PermissionDenied(detail)

                "ANDROID_10_11_LOCATION_DISABLED",
                "BLE_ADAPTER_UNAVAILABLE",
                "BLE_ADAPTER_DISABLED" -> MobileBleIoException.AdapterUnavailable(detail)

                "GATT_COOLDOWN_ACTIVE" -> MobileBleIoException.Busy(detail)

                "INVALID_BLE_ADDRESS" -> MobileBleIoException.DeviceNotFound(address ?: detail)

                else -> MobileBleIoException.GattFailed(-1, "$code: $detail".trimStart(':', ' '))
            }
        }

        internal fun createStrictBleIoBridge(transport: BleTransportPort): NativeBleIoBridge {
            return object : NativeBleIoBridge {
                override fun startScan(serviceUuids: List<String>) {
                    val started = transport.startScan(serviceUuids)
                    if (!started) {
                        throw mapTransportFailureToBleIoException(
                            operation = "startScan",
                            address = null,
                            failure = transport.lastFailureReason()
                        )
                    }
                }

                override fun stopScan() {
                    transport.stopScan()
                }

                override fun connect(address: String) {
                    val started = transport.connect(address)
                    if (!started) {
                        throw mapTransportFailureToBleIoException(
                            operation = "connect",
                            address = address,
                            failure = transport.lastFailureReason()
                        )
                    }
                }

                override fun requestMtu(address: String, mtu: Int) {
                    transport.requestMtu(address, mtu)
                }

                override fun discoverServices(address: String) {
                    transport.discoverServices(address)
                }

                override fun readCharacteristic(address: String, characteristicUuid: String) {
                    transport.readCharacteristic(address, characteristicUuid)
                }

                override fun writeCharacteristic(
                    address: String,
                    characteristicUuid: String,
                    payload: ByteArray,
                    withResponse: Boolean
                ) {
                    transport.writeCharacteristic(address, characteristicUuid, payload, withResponse)
                }

                override fun subscribeCharacteristic(
                    address: String,
                    characteristicUuid: String,
                    useIndication: Boolean
                ) {
                    transport.subscribeCharacteristic(address, characteristicUuid, requireIndication = useIndication)
                }

                override fun unsubscribeCharacteristic(address: String, characteristicUuid: String) {
                    transport.unsubscribeCharacteristic(address, characteristicUuid)
                }

                override fun disconnect(address: String) {
                    transport.disconnect(address)
                }
            }
        }
    }
}
