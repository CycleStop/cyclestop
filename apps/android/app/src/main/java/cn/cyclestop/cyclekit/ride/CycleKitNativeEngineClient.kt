package cn.cyclestop.cyclekit.ride

import cn.cyclestop.cyclekit.ble.DiscoveredGattCharacteristic
import org.json.JSONObject

data class SafetyLimitsConfig(
    val maxErgWatts: Int = DEFAULT_M0_MAX_ERG_WATTS,
    val minSimGradePercent: Double = DEFAULT_MIN_SIM_GRADE_PERCENT,
    val maxSimGradePercent: Double = DEFAULT_MAX_SIM_GRADE_PERCENT
) {
    companion object {
        const val DEFAULT_M0_MAX_ERG_WATTS: Int = 400
        const val DEFAULT_MIN_SIM_GRADE_PERCENT: Double = -10.0
        const val DEFAULT_MAX_SIM_GRADE_PERCENT: Double = 20.0
    }
}

data class NativeTickMetrics(
    val sampleCount: Long = 0L,
    val p50Us: Long = 0L,
    val p95Us: Long = 0L,
    val p99Us: Long = 0L,
    val maxUs: Long = 0L,
    val lastWalFsyncUs: Long = 0L,
    val maxWalFsyncUs: Long = 0L
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("sampleCount", sampleCount)
        put("p50Us", p50Us)
        put("p95Us", p95Us)
        put("p99Us", p99Us)
        put("maxUs", maxUs)
        put("lastWalFsyncUs", lastWalFsyncUs)
        put("maxWalFsyncUs", maxWalFsyncUs)
    }
}

/**
 * Structured outcome of an epoch-guarded ERG target write (P0-A).
 */
data class ErgCommandOutcome(
    val ok: Boolean,
    val targetWatts: Int,
    val outcome: String,
    val blocked: Boolean = false,
    val code: String? = null,
    val resultCode: Int? = null,
    val detail: String? = null,
    val rawJson: String? = null
)

/**
 * Structured confirmation outcome of a graceful FTMS trainer release (P1-1).
 * Only `confirmationLevel == "confirmed"` sets [confirmed] to `true`.
 */
data class ReleaseOutcome(
    val confirmed: Boolean,
    val confirmationLevel: String,
    val detail: String
)

/**
 * DIS (0x180A) brand fingerprint and quirk metadata for the connected trainer.
 */
data class TrainerQuirkInfo(
    val brand: String = "Standard",
    val manufacturer: String? = null,
    val model: String? = null,
    val firmware: String? = null
)

/**
 * Outbound BLE I/O operations requested by the Rust cyclekit-mobile orchestrator (MobileBleIoPort).
 */
interface NativeBleIoBridge {
    fun startScan(serviceUuids: List<String>)
    fun stopScan()
    fun connect(address: String)
    fun requestMtu(address: String, mtu: Int)
    fun discoverServices(address: String)
    fun readCharacteristic(address: String, characteristicUuid: String)
    fun writeCharacteristic(address: String, characteristicUuid: String, payload: ByteArray, withResponse: Boolean)
    fun subscribeCharacteristic(address: String, characteristicUuid: String, useIndication: Boolean = false)
    fun unsubscribeCharacteristic(address: String, characteristicUuid: String)
    fun disconnect(address: String)
}

interface NativeRuntimeCallbacks {
    fun onTelemetryDeltaJson(deltaJson: String)
    fun onRuntimeError(code: String, message: String)
}

/**
 * Abstraction over Rust native/cyclekit-mobile CycleKitMobileSession.
 * Aligned 1:1 with `native/cyclekit-mobile/src/uniffi_api.rs` (`cn.cyclestop.cyclekit.mobile.uniffi.*`).
 */
interface CycleKitNativeEngineClient {
    val backendName: String
    val isNativeRustActive: Boolean

    fun start(
        configJson: String,
        userDataDir: String,
        bleIo: NativeBleIoBridge,
        callbacks: NativeRuntimeCallbacks
    )

    fun startWithLimits(
        configJson: String,
        userDataDir: String,
        bleIo: NativeBleIoBridge,
        callbacks: NativeRuntimeCallbacks,
        limits: SafetyLimitsConfig = SafetyLimitsConfig()
    ) {
        start(configJson, userDataDir, bleIo, callbacks)
    }

    fun onScanResult(address: String, name: String?, rssi: Int, serviceUuids: List<String>)
    fun onConnected(address: String)
    fun onMtuChanged(address: String, mtu: Int, ok: Boolean)
    fun onServicesDiscovered(address: String, characteristics: List<DiscoveredGattCharacteristic>)
    fun onCharacteristicRead(
        address: String,
        characteristicUuid: String,
        value: ByteArray,
        ok: Boolean,
        error: String? = null
    )
    fun onCharacteristicWrite(
        address: String,
        characteristicUuid: String,
        ok: Boolean,
        error: String? = null
    )
    fun onCharacteristicChanged(address: String, characteristicUuid: String, value: ByteArray)
    fun onSubscribeResult(
        address: String,
        characteristicUuid: String,
        ok: Boolean,
        error: String? = null
    )
    fun onDisconnected(address: String, statusCode: Int)

    fun dispatchCommandJson(commandJson: String): String
    fun connectFtmsTrainer(address: String, label: String? = null)
    fun connectHrSensor(address: String, label: String? = null)
    fun connectCpsSensor(address: String, label: String? = null) {
        throw UnsupportedOperationException("connectCpsSensor not implemented")
    }
    fun connectCscSensor(address: String, label: String? = null) {
        throw UnsupportedOperationException("connectCscSensor not implemented")
    }

    fun advanceControlEpoch(minEpoch: Long): Long

    fun currentControlEpoch(): Long

    /**
     * Dispatches an epoch-guarded ERG target wattage through Rust safety guards (P0-A).
     * `CycleKitMobileException.ControlBlocked` is converted into a structured [ErgCommandOutcome].
     */
    fun setErgTargetWatts(targetWatts: Int, controlEpoch: Long): ErgCommandOutcome

    /**
     * Legacy compatibility overload dispatching ERG target wattage using the current control epoch.
     */
    fun setErgTargetWatts(watts: Int): String

    fun setSimGradePercent(gradePercent: Double): String {
        throw UnsupportedOperationException("setSimGradePercent not implemented")
    }

    fun setSimGradePercentGuarded(gradePercent: Double, controlEpoch: Long): String {
        return setSimGradePercent(gradePercent)
    }

    fun setManualLevel(level: Int): String {
        throw UnsupportedOperationException("setManualLevel not implemented")
    }

    fun setManualLevelGuarded(level: Int, controlEpoch: Long): String {
        return setManualLevel(level)
    }

    fun setScanActive(active: Boolean) = Unit

    fun setControllableEnabled(enabled: Boolean): Boolean = enabled

    fun isControllableEnabled(): Boolean = true

    fun setSafetyMaxErgWatts(watts: Int): SafetyLimitsConfig =
        SafetyLimitsConfig(maxErgWatts = watts.coerceIn(1, 2000))

    fun trainerQuirkProfile(): TrainerQuirkInfo? = null

    fun getEngineSnapshotJson(): String = "{}"

    fun recoverPendingWalJson(): String = """{"recovered":[]}"""

    fun releaseTrainerControlGraceful(budgetMs: Long = 3_800L): ReleaseOutcome
    fun pollTelemetryDeltaJson(): String?
    fun tickMetricsSnapshot(): NativeTickMetrics
    fun healthSummaryJson(): String
    fun shutdown(budgetMs: Long = 3_800L)
}
