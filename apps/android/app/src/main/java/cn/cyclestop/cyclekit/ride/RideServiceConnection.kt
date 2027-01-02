package cn.cyclestop.cyclekit.ride

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.Process
import cn.cyclestop.cyclekit.ride.aidl.IRideCallback
import cn.cyclestop.cyclekit.ride.aidl.IRideService
import cn.cyclestop.cyclekit.ui.overlay.FloatingOverlayLaunchConfig
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import org.json.JSONObject

data class ScannedBleDevice(
    val address: String,
    val name: String,
    val rssi: Int,
    val serviceUuids: List<String>
)

data class RideUiSnapshot(
    val bound: Boolean = false,
    val uiProcessPid: Int = Process.myPid(),
    val rideProcessPid: Int = -1,
    val backend: String = "connecting...",
    val nativeRustActive: Boolean = false,
    val controlEnabled: Boolean = false,
    val controlDisabledReason: String? = null,
    val controllableEnabled: Boolean = true,
    val maxErgWatts: Int = SafetyLimitsConfig.DEFAULT_M0_MAX_ERG_WATTS,
    val foregroundActive: Boolean = false,
    val trainerAddress: String? = null,
    val hrAddress: String? = null,
    val cpsAddress: String? = null,
    val cscAddress: String? = null,
    val trainerQuirkLabel: String = "Standard",
    val trainerManufacturer: String? = null,
    val trainerModel: String? = null,
    val trainerFirmware: String? = null,
    val trainerSimSupported: Boolean = true,
    val trainerSimFeatureKnown: Boolean = false,
    val powerW: Int = 0,
    val targetWatts: Int = 0,
    val cadenceRpm: Int = 0,
    val heartRateBpm: Int = 0,
    val speedMps: Double = 0.0,
    val gradePct: Double = 0.0,
    val manualSimGradePct: Double? = null,
    val distanceM: Double = 0.0,
    val totalAscentM: Double = 0.0,
    val routeSMeters: Double = 0.0,
    val turnaroundState: String = "",
    val lapPhase: String = "",
    val distanceToStartM: Double? = null,
    val segmentRemainingM: Double? = null,
    val rideSessionNonce: Long = 0L,
    val elapsedS: Double = 0.0,
    val elapsedSeconds: Double = 0.0,
    val loadPoints: Double = 0.0,
    val activityState: String = "idle",
    val activeRouteId: String? = null,
    val activeWorkoutId: String? = null,
    val pendingWalCount: Int = 0,
    val lastFinishedRideJson: String? = null,
    val seq: Long = 0L,
    val tickP50Us: Long = 0L,
    val tickP95Us: Long = 0L,
    val tickP99Us: Long = 0L,
    val tickMaxUs: Long = 0L,
    val walFsyncMaxUs: Long = 0L,
    val screenOffPacketsFtms: Long = 0L,
    val screenOffPacketsHr: Long = 0L,
    val screenOffMaxGapFtmsMs: Long = 0L,
    val screenOffMaxGapHrMs: Long = 0L,
    val screenOffTotalMs: Long = 0L,
    val taskRemovedCount: Int = 0,
    val legacyLocationDisabled: Boolean = false,
    val lastWarning: String = "",
    val scannedDevices: List<ScannedBleDevice> = emptyList(),
    val recentScreenOffLogs: List<String> = emptyList(),
    val lapIndex: Int = 0,
    val lapLabel: String = "",
    val lapTimerS: Double = 0.0,
    val lapDistanceM: Double = 0.0,
    val lapAscentM: Double = 0.0,
    val lapAvgPowerW: Double? = null,
    val lapAvgHrBpm: Double? = null,
    val lapAvgSpeedKmh: Double? = null,
    val segmentTimerS: Double = 0.0,
    val segmentCoveredM: Double = 0.0,
    val segmentAvgPowerW: Double? = null,
    val segmentAvgHrBpm: Double? = null,
    val vamMPerH: Double = 0.0,
    val distanceToTurnaroundM: Double? = null,
    val turnaroundProgress: Double? = null,
    val activeSectorIndex: Int? = null,
    val activeSectorTimerS: Double = 0.0,
    val activeSectorVam: Double = 0.0,
    val activeSectorAvgPowerW: Double? = null,
    val activeSectorAvgHrBpm: Double? = null,
    val activeSectorAvgCadenceRpm: Double? = null,
    val stepElapsedS: Double? = null,
    val stepRemainingS: Double? = null,
    val timelineS: Double = 0.0,
    val remainingS: Double? = null,
    val altitudeM: Double? = null,
    val powerCurrent: Boolean = false,
    val cadenceCurrent: Boolean = false,
    val hrCurrent: Boolean = false,
    val speedCurrent: Boolean = false,
    val powerAgeSec: Double? = null,
    val cadenceAgeSec: Double? = null,
    val hrAgeSec: Double? = null,
    val cleanEffort: Boolean = true,
    val segmentLoopEnabled: Boolean = false,
    val activeEffortNumber: Int = 1,
    val nextSegmentName: String? = null,
    val lastFinishTimerS: Double? = null,
    val lastFinishAvgPowerW: Double? = null,
    val lastFinishAvgHrBpm: Double? = null,
    val lastFinishAvgCadenceRpm: Double? = null,
    val lastFinishVamMPerH: Double? = null,
    val lastFinishCleanEffort: Boolean? = null,
    val lastFinishEffortIndex: Int? = null
)

/**
 * UI-process client managing AIDL binding to the isolated `:ride` service process.
 * Automatically rebinds on transient disconnection so UI restarts recover state in milliseconds.
 */
class RideServiceConnection(private val context: Context) {

    private val mainHandler = Handler(Looper.getMainLooper())
    private val _state = MutableStateFlow(RideUiSnapshot())
    val state: StateFlow<RideUiSnapshot> = _state.asStateFlow()

    private val _floatingOverlayActive = MutableStateFlow(false)
    val floatingOverlayActive: StateFlow<Boolean> = _floatingOverlayActive.asStateFlow()

    @Volatile
    private var service: IRideService? = null
    @Volatile
    private var shouldStayBound: Boolean = false

    private val discoveredMap = LinkedHashMap<String, ScannedBleDevice>()

    private val callback = object : IRideCallback.Stub() {
        override fun onTelemetryDelta(telemetryDeltaJson: String?) {
            val raw = telemetryDeltaJson ?: return
            _state.update { prev ->
                val parsed = TelemetryDeltaParser.parse(
                    deltaJson = raw,
                    previous = ParsedTelemetryDelta(
                        seq = prev.seq,
                        powerW = prev.powerW,
                        targetWatts = prev.targetWatts,
                        cadenceRpm = prev.cadenceRpm,
                        heartRateBpm = prev.heartRateBpm,
                        speedMps = prev.speedMps,
                        gradePct = prev.gradePct,
                        distanceM = prev.distanceM,
                        totalAscentM = prev.totalAscentM,
                        routeSMeters = prev.routeSMeters,
                        turnaroundState = prev.turnaroundState,
                        lapPhase = prev.lapPhase,
                        distanceToStartM = prev.distanceToStartM,
                        segmentRemainingM = prev.segmentRemainingM,
                        elapsedS = prev.elapsedS,
                        loadPoints = prev.loadPoints,
                        activityState = prev.activityState,
                        activeRouteId = prev.activeRouteId,
                        activeWorkoutId = prev.activeWorkoutId,
                        lapIndex = prev.lapIndex,
                        lapLabel = prev.lapLabel,
                        lapTimerS = prev.lapTimerS,
                        lapDistanceM = prev.lapDistanceM,
                        lapAscentM = prev.lapAscentM,
                        lapAvgPowerW = prev.lapAvgPowerW,
                        lapAvgHrBpm = prev.lapAvgHrBpm,
                        lapAvgSpeedKmh = prev.lapAvgSpeedKmh,
                        segmentTimerS = prev.segmentTimerS,
                        segmentCoveredM = prev.segmentCoveredM,
                        segmentAvgPowerW = prev.segmentAvgPowerW,
                        segmentAvgHrBpm = prev.segmentAvgHrBpm,
                        vamMPerH = prev.vamMPerH,
                        distanceToTurnaroundM = prev.distanceToTurnaroundM,
                        turnaroundProgress = prev.turnaroundProgress,
                        activeSectorIndex = prev.activeSectorIndex,
                        activeSectorTimerS = prev.activeSectorTimerS,
                        activeSectorVam = prev.activeSectorVam,
                        activeSectorAvgPowerW = prev.activeSectorAvgPowerW,
                        activeSectorAvgHrBpm = prev.activeSectorAvgHrBpm,
                        activeSectorAvgCadenceRpm = prev.activeSectorAvgCadenceRpm,
                        stepElapsedS = prev.stepElapsedS,
                        stepRemainingS = prev.stepRemainingS,
                        timelineS = prev.timelineS,
                        remainingS = prev.remainingS,
                        altitudeM = prev.altitudeM,
                        powerCurrent = prev.powerCurrent,
                        cadenceCurrent = prev.cadenceCurrent,
                        hrCurrent = prev.hrCurrent,
                        speedCurrent = prev.speedCurrent,
                        powerAgeSec = prev.powerAgeSec,
                        cadenceAgeSec = prev.cadenceAgeSec,
                        hrAgeSec = prev.hrAgeSec,
                        cleanEffort = prev.cleanEffort,
                        segmentLoopEnabled = prev.segmentLoopEnabled,
                        activeEffortNumber = prev.activeEffortNumber,
                        nextSegmentName = prev.nextSegmentName,
                        lastFinishTimerS = prev.lastFinishTimerS,
                        lastFinishAvgPowerW = prev.lastFinishAvgPowerW,
                        lastFinishAvgHrBpm = prev.lastFinishAvgHrBpm,
                        lastFinishAvgCadenceRpm = prev.lastFinishAvgCadenceRpm,
                        lastFinishVamMPerH = prev.lastFinishVamMPerH,
                        lastFinishCleanEffort = prev.lastFinishCleanEffort,
                        lastFinishEffortIndex = prev.lastFinishEffortIndex
                    )
                )
                prev.copy(
                    seq = parsed.seq,
                    powerW = parsed.powerW,
                    targetWatts = parsed.targetWatts,
                    cadenceRpm = parsed.cadenceRpm,
                    heartRateBpm = parsed.heartRateBpm,
                    speedMps = parsed.speedMps,
                    gradePct = parsed.gradePct,
                    distanceM = parsed.distanceM,
                    totalAscentM = parsed.totalAscentM,
                    routeSMeters = parsed.routeSMeters,
                    turnaroundState = parsed.turnaroundState,
                    lapPhase = parsed.lapPhase,
                    distanceToStartM = parsed.distanceToStartM,
                    segmentRemainingM = parsed.segmentRemainingM,
                    elapsedS = parsed.elapsedS,
                    elapsedSeconds = parsed.elapsedS,
                    loadPoints = parsed.loadPoints,
                    activityState = parsed.activityState,
                    activeRouteId = parsed.activeRouteId,
                    activeWorkoutId = parsed.activeWorkoutId,
                    lapIndex = parsed.lapIndex,
                    lapLabel = parsed.lapLabel,
                    lapTimerS = parsed.lapTimerS,
                    lapDistanceM = parsed.lapDistanceM,
                    lapAscentM = parsed.lapAscentM,
                    lapAvgPowerW = parsed.lapAvgPowerW,
                    lapAvgHrBpm = parsed.lapAvgHrBpm,
                    lapAvgSpeedKmh = parsed.lapAvgSpeedKmh,
                    segmentTimerS = parsed.segmentTimerS,
                    segmentCoveredM = parsed.segmentCoveredM,
                    segmentAvgPowerW = parsed.segmentAvgPowerW,
                    segmentAvgHrBpm = parsed.segmentAvgHrBpm,
                    vamMPerH = parsed.vamMPerH,
                    distanceToTurnaroundM = parsed.distanceToTurnaroundM,
                    turnaroundProgress = parsed.turnaroundProgress,
                    activeSectorIndex = parsed.activeSectorIndex,
                    activeSectorTimerS = parsed.activeSectorTimerS,
                    activeSectorVam = parsed.activeSectorVam,
                    activeSectorAvgPowerW = parsed.activeSectorAvgPowerW,
                    activeSectorAvgHrBpm = parsed.activeSectorAvgHrBpm,
                    activeSectorAvgCadenceRpm = parsed.activeSectorAvgCadenceRpm,
                    stepElapsedS = parsed.stepElapsedS,
                    stepRemainingS = parsed.stepRemainingS,
                    timelineS = parsed.timelineS,
                    remainingS = parsed.remainingS,
                    altitudeM = parsed.altitudeM,
                    powerCurrent = parsed.powerCurrent,
                    cadenceCurrent = parsed.cadenceCurrent,
                    hrCurrent = parsed.hrCurrent,
                    speedCurrent = parsed.speedCurrent,
                    powerAgeSec = parsed.powerAgeSec,
                    cadenceAgeSec = parsed.cadenceAgeSec,
                    hrAgeSec = parsed.hrAgeSec,
                    cleanEffort = parsed.cleanEffort,
                    segmentLoopEnabled = parsed.segmentLoopEnabled,
                    activeEffortNumber = parsed.activeEffortNumber,
                    nextSegmentName = parsed.nextSegmentName,
                    lastFinishTimerS = parsed.lastFinishTimerS,
                    lastFinishAvgPowerW = parsed.lastFinishAvgPowerW,
                    lastFinishAvgHrBpm = parsed.lastFinishAvgHrBpm,
                    lastFinishAvgCadenceRpm = parsed.lastFinishAvgCadenceRpm,
                    lastFinishVamMPerH = parsed.lastFinishVamMPerH,
                    lastFinishCleanEffort = parsed.lastFinishCleanEffort,
                    lastFinishEffortIndex = parsed.lastFinishEffortIndex
                )
            }
        }

        override fun onServiceStateChanged(serviceStateJson: String?) {
            val raw = serviceStateJson ?: return
            applyServiceStateJson(raw)
        }

        override fun onScanResult(scanResultJson: String?) {
            val raw = scanResultJson ?: return
            val obj = runCatching { JSONObject(raw) }.getOrNull() ?: return
            val address = obj.optString("address")
            if (address.isBlank()) return
            val uuidsArr = obj.optJSONArray("serviceUuids")
            val uuids = buildList {
                if (uuidsArr != null) {
                    for (i in 0 until uuidsArr.length()) {
                        add(uuidsArr.optString(i))
                    }
                }
            }
            val item = ScannedBleDevice(
                address = address,
                name = obj.optString("name", "Unknown BLE Device"),
                rssi = obj.optInt("rssi", -99),
                serviceUuids = uuids
            )
            synchronized(discoveredMap) {
                discoveredMap[address] = item
                val snapshotList = discoveredMap.values.sortedByDescending { it.rssi }
                _state.update { it.copy(scannedDevices = snapshotList) }
            }
        }

        override fun onRuntimeError(code: String?, message: String?) {
            _state.update {
                it.copy(lastWarning = "${code.orEmpty()}: ${message.orEmpty()}")
            }
        }
    }

    private val connection = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName?, binder: IBinder?) {
            val stub = IRideService.Stub.asInterface(binder) ?: return
            service = stub
            _state.update { it.copy(bound = true) }
            runCatching {
                stub.registerCallback(callback)
                stub.serviceStateJson?.let(::applyServiceStateJson)
                stub.tickMetricsJson?.let(::applyTickMetricsJson)
                stub.screenOffLogSummaryJson?.let(::applyScreenOffSummaryJson)
            }
        }

        override fun onServiceDisconnected(name: ComponentName?) {
            service = null
            _state.update { it.copy(bound = false) }
            scheduleRebind()
        }

        override fun onBindingDied(name: ComponentName?) {
            service = null
            _state.update { it.copy(bound = false) }
            scheduleRebind()
        }
    }

    fun bind() {
        shouldStayBound = true
        val intent = Intent().setClassName(context, "${cn.cyclestop.cyclekit.Distribution.PACKAGE}.ride.RideForegroundService")
        runCatching { context.startService(intent) }
        context.bindService(intent, connection, Context.BIND_AUTO_CREATE)
    }

    fun unbind() {
        shouldStayBound = false
        runCatching { service?.unregisterCallback(callback) }
        runCatching { context.unbindService(connection) }
        service = null
        _state.update { it.copy(bound = false) }
    }

    fun startScan() {
        synchronized(discoveredMap) { discoveredMap.clear() }
        _state.update { it.copy(scannedDevices = emptyList()) }
        runCatching { service?.startScan(emptyArray()) }
    }

    fun stopScan() {
        runCatching { service?.stopScan() }
    }

    fun connectFtmsTrainer(address: String) {
        runCatching { service?.connectFtmsTrainer(address) }
    }

    fun connectHrSensor(address: String) {
        runCatching { service?.connectHrSensor(address) }
    }

    fun connectCpsSensor(address: String) {
        runCatching { service?.connectCpsSensor(address) }
    }

    fun connectCscSensor(address: String) {
        runCatching { service?.connectCscSensor(address) }
    }

    fun setErgTargetWatts(watts: Int) {
        runCatching { service?.setErgTargetWatts(watts) }
    }

    fun setSimGradePercent(gradePercent: Double) {
        runCatching { service?.setSimGradePercent(gradePercent) }
    }

    fun setManualLevel(level: Int) {
        runCatching { service?.setManualLevel(level) }
    }

    fun setControllableEnabled(enabled: Boolean) {
        runCatching { service?.setControllableEnabled(enabled) }
    }

    fun setSafetyMaxErgWatts(watts: Int) {
        runCatching { service?.setSafetyMaxErgWatts(watts) }
    }

    fun getEngineSnapshotJson(): String {
        return runCatching { service?.engineSnapshotJson ?: "{}" }.getOrDefault("{}")
    }

    fun recoverPendingWalJson(): String {
        return runCatching {
            val res = service?.recoverPendingWalJson() ?: """{"recovered":[]}"""
            refreshDiagnostics()
            res
        }.getOrDefault("""{"recovered":[]}""")
    }

    fun releaseTrainerControlGraceful() {
        runCatching { service?.releaseTrainerControlGraceful() }
    }

    fun endRideAndRelease() {
        runCatching { service?.endRideAndRelease() }
    }

    fun startRideSession(launchConfigJson: String): String {
        _state.update { it.copy(lastWarning = "") }
        return runCatching {
            val res = service?.startRideSessionJson(launchConfigJson)
                ?: """{"ok":false,"error":"SERVICE_NOT_BOUND","detail":"骑行后台服务尚未连接"}"""
            refreshDiagnostics()
            res
        }.getOrElse { t ->
            JSONObject().apply {
                put("ok", false)
                put("error", "BINDER_ERROR")
                put("detail", t.message ?: t.javaClass.simpleName)
            }.toString()
        }
    }

    fun finishActiveRideAndRelease(reason: String = "user_end"): String {
        return runCatching {
            val res = service?.finishActiveRideAndReleaseJson(reason)
                ?: """{"ok":false,"error":"SERVICE_NOT_BOUND","detail":"骑行后台服务尚未连接"}"""
            refreshDiagnostics()
            res
        }.getOrElse { t ->
            JSONObject().apply {
                put("ok", false)
                put("error", "BINDER_ERROR")
                put("detail", t.message ?: t.javaClass.simpleName)
            }.toString()
        }
    }

    fun disconnectAll() {
        runCatching { service?.disconnectAll() }
    }

    fun disconnectDevice(address: String) {
        val trimmed = address.trim()
        if (trimmed.isEmpty()) return
        runCatching { service?.disconnectDevice(trimmed) }
    }

    fun dispatchCommandJson(commandJson: String) {
        runCatching { service?.dispatchCommandJson(commandJson) }
    }

    fun setActivityIntensity(percent: Int) {
        val clamped = percent.coerceIn(50, 150)
        val payload = JSONObject().apply {
            put("method", "activity.intensity")
            put("params", JSONObject().apply { put("percent", clamped) })
        }.toString()
        dispatchCommandJson(payload)
    }

    fun setTrainerDifficulty(percent: Int) {
        val clamped = percent.coerceIn(0, 100)
        val payload = JSONObject().apply {
            put("method", "activity.trainer_difficulty")
            put("params", JSONObject().apply { put("percent", clamped) })
        }.toString()
        dispatchCommandJson(payload)
    }

    fun skipWorkoutStep() {
        val payload = JSONObject().apply {
            put("method", "activity.skip")
            put("params", JSONObject())
        }.toString()
        dispatchCommandJson(payload)
    }

    fun showFloatingBikeComputer(config: FloatingOverlayLaunchConfig): Boolean {
        val ok = runCatching {
            service?.showFloatingBikeComputerJson(config.toJsonString()) ?: false
        }.getOrDefault(false)
        if (ok) {
            _floatingOverlayActive.value = true
        }
        return ok
    }

    fun hideFloatingBikeComputer() {
        _floatingOverlayActive.value = false
        val svc = service
        if (svc != null) {
            runCatching { svc.hideFloatingBikeComputer() }
        } else {
            val intent = Intent().setClassName(context, "${cn.cyclestop.cyclekit.Distribution.PACKAGE}.ride.RideForegroundService").apply {
                action = RideNotificationHelper.ACTION_HIDE_FLOATING_OVERLAY
            }
            runCatching { context.startService(intent) }
        }
    }

    fun executeDebugHookJson(requestJson: String): String {
        return runCatching {
            service?.executeDebugHookJson(requestJson)
                ?: """{"supported":false,"error":"SERVICE_NOT_BOUND"}"""
        }.getOrElse { t ->
            JSONObject().apply {
                put("supported", false)
                put("error", t.message ?: t.javaClass.simpleName)
            }.toString()
        }
    }

    fun refreshDiagnostics() {
        val svc = service ?: return
        runCatching {
            svc.serviceStateJson?.let(::applyServiceStateJson)
            svc.tickMetricsJson?.let(::applyTickMetricsJson)
            svc.screenOffLogSummaryJson?.let(::applyScreenOffSummaryJson)
        }
    }

    fun markScreenOffObservation(screenOn: Boolean, note: String) {
        runCatching {
            service?.recordScreenStateEvent(screenOn, note)
            refreshDiagnostics()
        }
    }

    private fun scheduleRebind() {
        if (!shouldStayBound) return
        mainHandler.postDelayed({
            if (shouldStayBound && service == null) {
                bind()
            }
        }, 300L)
    }

    private fun applyServiceStateJson(raw: String) {
        val obj = runCatching { JSONObject(raw) }.getOrNull() ?: return
        if (obj.has("floatingOverlayActive")) {
            _floatingOverlayActive.value = obj.optBoolean("floatingOverlayActive", false)
        }
        val tick = obj.optJSONObject("tickMetrics")
        val screenOff = obj.optJSONObject("screenOffSnapshot")
        val incomingNonce = obj.optLong("rideSessionNonce", 0L)
        val hasManualSimGrade = obj.has("manualSimGradePct")
        val parsedManualSimGrade = if (hasManualSimGrade && !obj.isNull("manualSimGradePct")) {
            obj.optDouble("manualSimGradePct", Double.NaN).takeIf { it.isFinite() }
        } else {
            null
        }
        _state.update { prev ->
            val isNewSession = incomingNonce > 0L && incomingNonce != prev.rideSessionNonce
            val base = if (isNewSession) {
                prev.copy(
                    gradePct = 0.0,
                    manualSimGradePct = null,
                    distanceM = 0.0,
                    totalAscentM = 0.0,
                    routeSMeters = 0.0,
                    turnaroundState = "",
                    lapPhase = "",
                    distanceToStartM = null,
                    segmentRemainingM = null,
                    elapsedS = 0.0,
                    elapsedSeconds = 0.0,
                    loadPoints = 0.0,
                    lapIndex = 0,
                    lapLabel = "",
                    lapTimerS = 0.0,
                    lapDistanceM = 0.0,
                    lapAvgPowerW = null,
                    lapAvgHrBpm = null,
                    lapAvgSpeedKmh = null,
                    segmentTimerS = 0.0,
                    segmentCoveredM = 0.0,
                    segmentAvgPowerW = null,
                    segmentAvgHrBpm = null,
                    vamMPerH = 0.0,
                    distanceToTurnaroundM = null,
                    turnaroundProgress = null,
                    activeSectorIndex = null,
                    activeSectorTimerS = 0.0,
                    activeSectorVam = 0.0,
                    stepElapsedS = null,
                    stepRemainingS = null,
                    timelineS = 0.0,
                    remainingS = null,
                    altitudeM = null,
                    lastWarning = "",
                    rideSessionNonce = incomingNonce
                )
            } else {
                prev
            }
            base.copy(
                rideProcessPid = obj.optInt("rideProcessPid", base.rideProcessPid),
                backend = obj.optString("backend", base.backend),
                nativeRustActive = obj.optBoolean("nativeRustActive", base.nativeRustActive),
                controlEnabled = obj.optBoolean("controlEnabled", obj.optBoolean("nativeRustActive", base.controlEnabled)),
                controlDisabledReason = obj.optString("controlDisabledReason").takeIf { it.isNotBlank() && it != "null" },
                controllableEnabled = obj.optBoolean("controllableEnabled", base.controllableEnabled),
                maxErgWatts = obj.optInt("maxErgWatts", base.maxErgWatts).coerceIn(1, 2000),
                foregroundActive = obj.optBoolean("foregroundActive", base.foregroundActive),
                trainerAddress = obj.optString("trainerAddress").takeIf { it.isNotBlank() && it != "null" },
                hrAddress = obj.optString("hrAddress").takeIf { it.isNotBlank() && it != "null" },
                cpsAddress = obj.optString("cpsAddress").takeIf { it.isNotBlank() && it != "null" },
                cscAddress = obj.optString("cscAddress").takeIf { it.isNotBlank() && it != "null" },
                trainerQuirkLabel = obj.optString("trainerQuirkLabel", base.trainerQuirkLabel).ifBlank { "Standard" },
                trainerManufacturer = obj.optString("trainerManufacturer").takeIf { it.isNotBlank() && it != "null" },
                trainerModel = obj.optString("trainerModel").takeIf { it.isNotBlank() && it != "null" },
                trainerFirmware = obj.optString("trainerFirmware").takeIf { it.isNotBlank() && it != "null" },
                trainerSimSupported = obj.optBoolean("trainerSimSupported", base.trainerSimSupported),
                trainerSimFeatureKnown = obj.optBoolean("trainerSimFeatureKnown", base.trainerSimFeatureKnown),
                activityState = obj.optString("activityState", base.activityState).ifBlank { base.activityState },
                activeRouteId = obj.optString("activeRouteId").takeIf { it.isNotBlank() && it != "null" } ?: base.activeRouteId,
                activeWorkoutId = obj.optString("activeWorkoutId").takeIf { it.isNotBlank() && it != "null" } ?: base.activeWorkoutId,
                pendingWalCount = obj.optInt("pendingWalCount", base.pendingWalCount),
                lastFinishedRideJson = obj.optString("lastFinishedRideJson").takeIf { it.isNotBlank() && it != "null" },
                targetWatts = obj.optInt("targetWatts", base.targetWatts),
                manualSimGradePct = if (hasManualSimGrade) parsedManualSimGrade else base.manualSimGradePct,
                rideSessionNonce = if (incomingNonce > 0L) incomingNonce else base.rideSessionNonce,
                legacyLocationDisabled = obj.optBoolean("legacyLocationDisabled", base.legacyLocationDisabled),
                lastWarning = obj.optString("lastWarning", base.lastWarning),
                tickP50Us = tick?.optLong("p50Us", base.tickP50Us) ?: base.tickP50Us,
                tickP95Us = tick?.optLong("p95Us", base.tickP95Us) ?: base.tickP95Us,
                tickP99Us = tick?.optLong("p99Us", base.tickP99Us) ?: base.tickP99Us,
                tickMaxUs = tick?.optLong("maxUs", base.tickMaxUs) ?: base.tickMaxUs,
                walFsyncMaxUs = tick?.optLong("maxWalFsyncUs", base.walFsyncMaxUs) ?: base.walFsyncMaxUs,
                screenOffPacketsFtms = screenOff?.optLong("ftmsPacketsWhileScreenOff", base.screenOffPacketsFtms)
                    ?: base.screenOffPacketsFtms,
                screenOffPacketsHr = screenOff?.optLong("hrPacketsWhileScreenOff", base.screenOffPacketsHr)
                    ?: base.screenOffPacketsHr,
                screenOffMaxGapFtmsMs = screenOff?.optLong("maxFtmsGapMsWhileScreenOff", base.screenOffMaxGapFtmsMs)
                    ?: base.screenOffMaxGapFtmsMs,
                screenOffMaxGapHrMs = screenOff?.optLong("maxHrGapMsWhileScreenOff", base.screenOffMaxGapHrMs)
                    ?: base.screenOffMaxGapHrMs,
                screenOffTotalMs = screenOff?.optLong("totalScreenOffMs", base.screenOffTotalMs)
                    ?: base.screenOffTotalMs,
                taskRemovedCount = screenOff?.optInt("taskRemovedCount", base.taskRemovedCount)
                    ?: base.taskRemovedCount
            )
        }
    }

    private fun applyTickMetricsJson(raw: String) {
        val tick = runCatching { JSONObject(raw) }.getOrNull() ?: return
        _state.update { prev ->
            prev.copy(
                tickP50Us = tick.optLong("p50Us", prev.tickP50Us),
                tickP95Us = tick.optLong("p95Us", prev.tickP95Us),
                tickP99Us = tick.optLong("p99Us", prev.tickP99Us),
                tickMaxUs = tick.optLong("maxUs", prev.tickMaxUs),
                walFsyncMaxUs = tick.optLong("maxWalFsyncUs", prev.walFsyncMaxUs)
            )
        }
    }

    private fun applyScreenOffSummaryJson(raw: String) {
        val obj = runCatching { JSONObject(raw) }.getOrNull() ?: return
        val recent = buildList {
            val arr = obj.optJSONArray("recentEvents")
            if (arr != null) {
                for (i in 0 until arr.length()) {
                    add(arr.optString(i))
                }
            }
        }
        _state.update { prev ->
            prev.copy(
                screenOffPacketsFtms = obj.optLong("ftmsPacketsWhileScreenOff", prev.screenOffPacketsFtms),
                screenOffPacketsHr = obj.optLong("hrPacketsWhileScreenOff", prev.screenOffPacketsHr),
                screenOffMaxGapFtmsMs = obj.optLong("maxFtmsGapMsWhileScreenOff", prev.screenOffMaxGapFtmsMs),
                screenOffMaxGapHrMs = obj.optLong("maxHrGapMsWhileScreenOff", prev.screenOffMaxGapHrMs),
                screenOffTotalMs = obj.optLong("totalScreenOffMs", prev.screenOffTotalMs),
                taskRemovedCount = obj.optInt("taskRemovedCount", prev.taskRemovedCount),
                recentScreenOffLogs = recent
            )
        }
    }
}
