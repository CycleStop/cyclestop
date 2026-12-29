package cn.cyclestop.cyclekit.ride

import cn.cyclestop.cyclekit.ble.BleUuidConstants
import cn.cyclestop.cyclekit.ble.DiscoveredGattCharacteristic
import cn.cyclestop.cyclekit.mobile.uniffi.MobileBleIoException
import cn.cyclestop.cyclekit.mobile.uniffi.MobileBleIoPort
import cn.cyclestop.cyclekit.mobile.uniffi.MobileDiscoveredCharacteristic
import cn.cyclestop.cyclekit.mobile.uniffi.MobileRuntimeListener
import cn.cyclestop.cyclekit.mobile.uniffi.MobileSafetyLimits
import cn.cyclestop.cyclekit.mobile.uniffi.CycleKitMobileException
import cn.cyclestop.cyclekit.mobile.uniffi.CycleKitMobileSession
import org.json.JSONObject
import java.io.File
import java.util.concurrent.atomic.AtomicLong

/**
 * Factory selecting the real UniFFI JNA binding (`cn.cyclestop.cyclekit.mobile.uniffi.CycleKitMobileSession`)
 * whenever `libcyclekit_mobile.so` is loadable at runtime.
 *
 * P0-1 Fail-Closed Invariant:
 * If `libcyclekit_mobile.so` cannot be loaded, production code MUST fail closed via
 * [FailClosedCycleKitEngineClient] — NEVER fall back to an unguarded JVM FTMS writer.
 */
object CycleKitEngineClientFactory {
    fun create(
        cyclekitDataDir: File,
        nativeLoader: () -> UniFfiCycleKitEngineClient = { UniFfiCycleKitEngineClient.loadNativeOrThrow() }
    ): CycleKitNativeEngineClient {
        return try {
            nativeLoader()
        } catch (t: Throwable) {
            val detail = t.message ?: t.javaClass.simpleName
            FailClosedCycleKitEngineClient("libcyclekit_mobile.so unavailable: $detail")
        }
    }
}

/**
 * Fail-closed engine client returned when Rust `libcyclekit_mobile.so` cannot be loaded or
 * fails to start (P0-1 / P0-2). Blocks all BLE control writes and alerts the UI.
 */
class FailClosedCycleKitEngineClient(
    val reason: String
) : CycleKitNativeEngineClient {

    override val backendName: String = "fail-closed-native-unavailable"
    override val isNativeRustActive: Boolean = false
    private val epoch = AtomicLong(1L)

    override fun start(
        configJson: String,
        userDataDir: String,
        bleIo: NativeBleIoBridge,
        callbacks: NativeRuntimeCallbacks
    ) {
        callbacks.onRuntimeError("NATIVE_ENGINE_UNAVAILABLE", reason)
    }

    override fun startWithLimits(
        configJson: String,
        userDataDir: String,
        bleIo: NativeBleIoBridge,
        callbacks: NativeRuntimeCallbacks,
        limits: SafetyLimitsConfig
    ) {
        callbacks.onRuntimeError("NATIVE_ENGINE_UNAVAILABLE", reason)
    }

    override fun onScanResult(address: String, name: String?, rssi: Int, serviceUuids: List<String>) = Unit
    override fun onConnected(address: String) = Unit
    override fun onMtuChanged(address: String, mtu: Int, ok: Boolean) = Unit
    override fun onServicesDiscovered(address: String, characteristics: List<DiscoveredGattCharacteristic>) = Unit
    override fun onCharacteristicRead(
        address: String,
        characteristicUuid: String,
        value: ByteArray,
        ok: Boolean,
        error: String?
    ) = Unit

    override fun onCharacteristicWrite(
        address: String,
        characteristicUuid: String,
        ok: Boolean,
        error: String?
    ) = Unit

    override fun onCharacteristicChanged(address: String, characteristicUuid: String, value: ByteArray) = Unit
    override fun onSubscribeResult(
        address: String,
        characteristicUuid: String,
        ok: Boolean,
        error: String?
    ) = Unit

    override fun onDisconnected(address: String, statusCode: Int) = Unit

    override fun dispatchCommandJson(commandJson: String): String {
        throw IllegalStateException("Fail-closed: $reason")
    }

    override fun connectFtmsTrainer(address: String, label: String?) {
        throw IllegalStateException("Fail-closed: $reason")
    }

    override fun connectHrSensor(address: String, label: String?) {
        throw IllegalStateException("Fail-closed: $reason")
    }

    override fun connectCpsSensor(address: String, label: String?) {
        throw IllegalStateException("Fail-closed: $reason")
    }

    override fun connectCscSensor(address: String, label: String?) {
        throw IllegalStateException("Fail-closed: $reason")
    }

    override fun advanceControlEpoch(minEpoch: Long): Long {
        return epoch.updateAndGet { cur -> maxOf(cur, minEpoch) }
    }

    override fun currentControlEpoch(): Long = epoch.get()

    override fun setErgTargetWatts(targetWatts: Int, controlEpoch: Long): ErgCommandOutcome {
        return ErgCommandOutcome(
            ok = false,
            targetWatts = targetWatts,
            outcome = "fail_closed",
            blocked = true,
            code = "NATIVE_ENGINE_UNAVAILABLE",
            detail = "Fail-closed: $reason"
        )
    }

    override fun setErgTargetWatts(watts: Int): String {
        throw IllegalStateException("Fail-closed: $reason")
    }

    override fun setSimGradePercent(gradePercent: Double): String {
        throw IllegalStateException("Fail-closed: $reason")
    }

    override fun setSimGradePercentGuarded(gradePercent: Double, controlEpoch: Long): String {
        throw IllegalStateException("Fail-closed: $reason")
    }

    override fun setManualLevel(level: Int): String {
        throw IllegalStateException("Fail-closed: $reason")
    }

    override fun setManualLevelGuarded(level: Int, controlEpoch: Long): String {
        throw IllegalStateException("Fail-closed: $reason")
    }

    override fun setScanActive(active: Boolean) = Unit

    override fun setControllableEnabled(enabled: Boolean): Boolean = false

    override fun isControllableEnabled(): Boolean = false

    override fun setSafetyMaxErgWatts(watts: Int): SafetyLimitsConfig {
        throw IllegalStateException("Fail-closed: $reason")
    }

    override fun trainerQuirkProfile(): TrainerQuirkInfo? = null

    override fun getEngineSnapshotJson(): String = JSONObject().apply {
        put("failClosed", true)
        put("reason", reason)
    }.toString()

    override fun recoverPendingWalJson(): String = JSONObject().apply {
        put("recovered", org.json.JSONArray())
        put("failClosed", true)
        put("reason", reason)
    }.toString()

    override fun releaseTrainerControlGraceful(budgetMs: Long): ReleaseOutcome {
        return ReleaseOutcome(
            confirmed = false,
            confirmationLevel = "unconfirmed",
            detail = "Fail-closed: $reason"
        )
    }

    override fun pollTelemetryDeltaJson(): String? = null

    override fun tickMetricsSnapshot(): NativeTickMetrics = NativeTickMetrics()

    override fun healthSummaryJson(): String = JSONObject().apply {
        put("backend", backendName)
        put("nativeRust", false)
        put("failClosed", true)
        put("reason", reason)
    }.toString()

    override fun shutdown(budgetMs: Long) = Unit
}

/**
 * Direct, compile-time type-safe adapter over `cn.cyclestop.cyclekit.mobile.uniffi.CycleKitMobileSession`
 * generated from `native/cyclekit-mobile/src/uniffi_api.rs` via JNA.
 */
class UniFfiCycleKitEngineClient private constructor() : CycleKitNativeEngineClient {

    override val backendName: String = "rust-cyclekit-mobile-uniffi"
    override val isNativeRustActive: Boolean = true

    @Volatile
    private var session: CycleKitMobileSession? = null

    override fun start(
        configJson: String,
        userDataDir: String,
        bleIo: NativeBleIoBridge,
        callbacks: NativeRuntimeCallbacks
    ) {
        startWithLimits(
            configJson = configJson,
            userDataDir = userDataDir,
            bleIo = bleIo,
            callbacks = callbacks,
            limits = SafetyLimitsConfig()
        )
    }

    override fun startWithLimits(
        configJson: String,
        userDataDir: String,
        bleIo: NativeBleIoBridge,
        callbacks: NativeRuntimeCallbacks,
        limits: SafetyLimitsConfig
    ) {
        val foreignBleIo = createGuardedBleIoPort(bleIo)
        val foreignListener = object : MobileRuntimeListener {
            override fun onTelemetryDeltaJson(deltaJson: String) {
                callbacks.onTelemetryDeltaJson(deltaJson)
            }

            override fun onRuntimeError(code: String, message: String) {
                callbacks.onRuntimeError(code, message)
            }
        }

        session = CycleKitMobileSession.startWithLimits(
            configJson = configJson,
            userDataDir = userDataDir,
            safetyLimits = MobileSafetyLimits(
                maxErgWatts = limits.maxErgWatts,
                minSimGradePercent = limits.minSimGradePercent,
                maxSimGradePercent = limits.maxSimGradePercent
            ),
            bleIo = foreignBleIo,
            listener = foreignListener
        )
    }

    override fun onScanResult(address: String, name: String?, rssi: Int, serviceUuids: List<String>) {
        session?.onScanResult(address, name, rssi, serviceUuids)
    }

    override fun onConnected(address: String) {
        session?.onConnected(address)
    }

    override fun onMtuChanged(address: String, mtu: Int, ok: Boolean) {
        session?.onMtuChanged(address, mtu.coerceAtLeast(0).toUInt(), ok)
    }

    override fun onServicesDiscovered(address: String, characteristics: List<DiscoveredGattCharacteristic>) {
        val converted = characteristics.map { c ->
            val p = c.properties
            MobileDiscoveredCharacteristic(
                serviceUuid = c.serviceUuid,
                characteristicUuid = c.characteristicUuid,
                canRead = (p and BleUuidConstants.PROPERTY_READ) != 0,
                canWrite = (p and BleUuidConstants.PROPERTY_WRITE) != 0,
                canWriteWithoutResponse = (p and BleUuidConstants.PROPERTY_WRITE_NO_RESPONSE) != 0,
                canNotify = (p and BleUuidConstants.PROPERTY_NOTIFY) != 0,
                canIndicate = (p and BleUuidConstants.PROPERTY_INDICATE) != 0
            )
        }
        session?.onServicesDiscovered(address, converted)
    }

    override fun onCharacteristicRead(
        address: String,
        characteristicUuid: String,
        value: ByteArray,
        ok: Boolean,
        error: String?
    ) {
        session?.onCharacteristicRead(address, characteristicUuid, value, ok, error)
    }

    override fun onCharacteristicWrite(
        address: String,
        characteristicUuid: String,
        ok: Boolean,
        error: String?
    ) {
        session?.onCharacteristicWrite(address, characteristicUuid, ok, error)
    }

    override fun onCharacteristicChanged(address: String, characteristicUuid: String, value: ByteArray) {
        session?.onCharacteristicChanged(address, characteristicUuid, value)
    }

    override fun onSubscribeResult(
        address: String,
        characteristicUuid: String,
        ok: Boolean,
        error: String?
    ) {
        session?.onSubscribeResult(address, characteristicUuid, ok, error)
    }

    override fun onDisconnected(address: String, statusCode: Int) {
        session?.onDisconnected(address, statusCode)
    }

    override fun dispatchCommandJson(commandJson: String): String {
        val active = session ?: throw IllegalStateException("session_not_started")
        val parsed = runCatching { JSONObject(commandJson) }.getOrNull()
        val method = parsed?.optString("method")?.takeIf { it.isNotBlank() }
            ?: parsed?.optString("type")?.takeIf { it.isNotBlank() }
            ?: "noop"
        val paramsJson = parsed?.optJSONObject("params")?.toString() ?: commandJson
        val requestId = parsed?.optString("requestId")?.takeIf { it.isNotBlank() }
        return active.dispatchCommandJson(method, paramsJson, requestId)
    }

    override fun connectFtmsTrainer(address: String, label: String?) {
        val active = session ?: throw IllegalStateException("session_not_started")
        active.connectFtmsTrainer(address, label)
    }

    override fun connectHrSensor(address: String, label: String?) {
        val active = session ?: throw IllegalStateException("session_not_started")
        active.connectHrSensor(address, label)
    }

    override fun connectCpsSensor(address: String, label: String?) {
        val active = session ?: throw IllegalStateException("session_not_started")
        active.connectCpsSensor(address, label)
    }

    override fun connectCscSensor(address: String, label: String?) {
        val active = session ?: throw IllegalStateException("session_not_started")
        active.connectCscSensor(address, label)
    }

    override fun advanceControlEpoch(minEpoch: Long): Long {
        val active = session ?: return minEpoch
        return active.advanceControlEpoch(minEpoch.coerceAtLeast(0L).toULong()).toLong()
    }

    override fun currentControlEpoch(): Long {
        val active = session ?: return 1L
        return active.currentControlEpoch().toLong()
    }

    override fun setErgTargetWatts(targetWatts: Int, controlEpoch: Long): ErgCommandOutcome {
        val active = session ?: return ErgCommandOutcome(
            ok = false,
            targetWatts = targetWatts,
            outcome = "session_not_started",
            blocked = true,
            code = "SESSION_NOT_STARTED",
            detail = "session_not_started"
        )
        return try {
            val raw = active.setErgTargetWattsGuarded(
                targetWatts,
                controlEpoch.coerceAtLeast(0L).toULong()
            )
            parseErgCommandOutcome(raw, targetWatts)
        } catch (e: CycleKitMobileException.ControlBlocked) {
            ErgCommandOutcome(
                ok = false,
                targetWatts = targetWatts,
                outcome = "control_blocked",
                blocked = true,
                code = e.code,
                detail = e.detail
            )
        }
    }

    override fun setErgTargetWatts(watts: Int): String {
        val active = session ?: throw IllegalStateException("session_not_started")
        return active.setErgTargetWatts(watts)
    }

    override fun setSimGradePercent(gradePercent: Double): String {
        val active = session ?: throw IllegalStateException("session_not_started")
        return active.setSimGradePercent(gradePercent)
    }

    override fun setSimGradePercentGuarded(gradePercent: Double, controlEpoch: Long): String {
        val active = session ?: throw IllegalStateException("session_not_started")
        return active.setSimGradePercentGuarded(
            gradePercent,
            controlEpoch.coerceAtLeast(0L).toULong()
        )
    }

    override fun setManualLevel(level: Int): String {
        val active = session ?: throw IllegalStateException("session_not_started")
        return active.setManualLevel(level)
    }

    override fun setManualLevelGuarded(level: Int, controlEpoch: Long): String {
        val active = session ?: throw IllegalStateException("session_not_started")
        return active.setManualLevelGuarded(
            level,
            controlEpoch.coerceAtLeast(0L).toULong()
        )
    }

    override fun setScanActive(active: Boolean) {
        session?.setScanActive(active)
    }

    override fun setControllableEnabled(enabled: Boolean): Boolean {
        val active = session ?: return false
        return active.setControllableEnabled(enabled)
    }

    override fun isControllableEnabled(): Boolean {
        val active = session ?: return false
        return active.isControllableEnabled()
    }

    override fun setSafetyMaxErgWatts(watts: Int): SafetyLimitsConfig {
        val active = session ?: throw IllegalStateException("session_not_started")
        val updated = active.setSafetyMaxErgWatts(watts)
        return SafetyLimitsConfig(
            maxErgWatts = updated.maxErgWatts,
            minSimGradePercent = updated.minSimGradePercent,
            maxSimGradePercent = updated.maxSimGradePercent
        )
    }

    override fun trainerQuirkProfile(): TrainerQuirkInfo? {
        val p = runCatching { session?.trainerQuirkProfile() }.getOrNull() ?: return null
        return TrainerQuirkInfo(
            brand = p.brand,
            manufacturer = p.manufacturer,
            model = p.model,
            firmware = p.firmware
        )
    }

    override fun getEngineSnapshotJson(): String {
        val active = session ?: return "{}"
        return active.getEngineSnapshotJson()
    }

    override fun recoverPendingWalJson(): String {
        val active = session ?: return """{"recovered":[]}"""
        return active.recoverPendingWalJson()
    }

    override fun releaseTrainerControlGraceful(budgetMs: Long): ReleaseOutcome {
        val active = session ?: return ReleaseOutcome(
            confirmed = false,
            confirmationLevel = "unconfirmed",
            detail = "session_not_started"
        )
        return try {
            val rawJson = active.releaseTrainerControlGraceful(budgetMs.coerceAtLeast(100L).toULong())
            parseReleaseOutcome(rawJson)
        } catch (t: Throwable) {
            ReleaseOutcome(
                confirmed = false,
                confirmationLevel = "unconfirmed",
                detail = t.message ?: t.javaClass.simpleName
            )
        }
    }

    override fun pollTelemetryDeltaJson(): String? {
        return runCatching { session?.pollTelemetryDeltaJson() }.getOrNull()
    }

    override fun tickMetricsSnapshot(): NativeTickMetrics {
        val m = runCatching { session?.tickMetricsSnapshot() }.getOrNull() ?: return NativeTickMetrics()
        return NativeTickMetrics(
            sampleCount = m.sampleCount.toLong(),
            p50Us = m.p50Us.toLong(),
            p95Us = m.p95Us.toLong(),
            p99Us = m.p99Us.toLong(),
            maxUs = m.maxUs.toLong()
        )
    }

    override fun healthSummaryJson(): String {
        return runCatching { session?.healthSummaryJson() }.getOrNull()
            ?: JSONObject().put("backend", backendName).put("nativeRust", true).toString()
    }

    override fun shutdown(budgetMs: Long) {
        val active = session
        session = null
        if (active != null) {
            runCatching { active.shutdown(budgetMs.coerceAtLeast(100L).toULong()) }
            runCatching { active.close() }
        }
    }

    companion object {
        fun loadNativeOrThrow(): UniFfiCycleKitEngineClient {
            System.loadLibrary("cyclekit_mobile")
            return UniFfiCycleKitEngineClient()
        }

        internal fun parseErgCommandOutcome(rawJson: String, requestedWatts: Int): ErgCommandOutcome {
            val settlement = TelemetryDeltaParser.parseErgSettlement(rawJson, requestedWatts)
            return ErgCommandOutcome(
                ok = settlement.ok,
                targetWatts = settlement.targetWatts,
                outcome = settlement.outcome,
                blocked = false,
                code = null,
                resultCode = settlement.resultCode,
                detail = settlement.error,
                rawJson = rawJson
            )
        }

        /**
         * P1-1: Strictly parses Rust `release_trainer_control_graceful` JSON summary.
         * Only `confirmation == "confirmed"` (and `release_confirmed != false`) counts as confirmed.
         * Distinguishes `"confirmed"`, `"shallow_stop"`, `"partial_confirmed"`, and `"unconfirmed"`.
         */
        internal fun parseReleaseOutcome(rawJson: String): ReleaseOutcome {
            if (rawJson.isBlank()) {
                return ReleaseOutcome(
                    confirmed = false,
                    confirmationLevel = "unconfirmed",
                    detail = "Empty release response JSON"
                )
            }
            val obj = runCatching { JSONObject(rawJson) }.getOrNull()
                ?: return ReleaseOutcome(
                    confirmed = false,
                    confirmationLevel = "unconfirmed",
                    detail = "Malformed release response JSON: ${rawJson.take(120)}"
                )

            val confirmationField = obj.optString("confirmation", "").trim().lowercase()
            val statusField = obj.optString("status", "").trim().lowercase()
            val hasReleaseConfirmed = obj.has("release_confirmed") && !obj.isNull("release_confirmed")
            val releaseConfirmedFlag = if (hasReleaseConfirmed) {
                obj.optBoolean("release_confirmed", false)
            } else {
                null
            }

            val rawLevel = when {
                confirmationField.isNotBlank() && confirmationField != "null" -> confirmationField
                statusField.isNotBlank() && statusField != "null" -> statusField
                releaseConfirmedFlag == true -> "confirmed"
                else -> "unconfirmed"
            }

            val normalizedLevel = if (rawLevel == "confirmed" && releaseConfirmedFlag == false) {
                "unconfirmed"
            } else {
                rawLevel
            }
            val confirmed = (normalizedLevel == "confirmed") && (releaseConfirmedFlag != false)

            val explicitDetail = obj.optString("detail", "").takeIf { it.isNotBlank() && it != "null" }
                ?: obj.optString("error", "").takeIf { it.isNotBlank() && it != "null" }
                ?: obj.optString("message", "").takeIf { it.isNotBlank() && it != "null" }

            val detail = explicitDetail ?: buildString {
                append("confirmation=$normalizedLevel")
                if (statusField.isNotBlank() && statusField != "null" && statusField != normalizedLevel) {
                    append(", status=$statusField")
                }
                if (obj.has("pruned_for_budget")) {
                    append(", pruned_for_budget=${obj.optBoolean("pruned_for_budget", false)}")
                }
            }

            return ReleaseOutcome(
                confirmed = confirmed,
                confirmationLevel = normalizedLevel,
                detail = detail
            )
        }

        /**
         * Wraps every outbound [MobileBleIoPort] method in `try/catch(Throwable)` so an
         * unexpected JVM exception never crosses the UniFFI foreign callback boundary as an
         * unmapped panic (P0-4).
         */
        internal fun createGuardedBleIoPort(bleIo: NativeBleIoBridge): MobileBleIoPort {
            return object : MobileBleIoPort {
                override fun startScan(serviceUuids: List<String>) = guardBleIo {
                    bleIo.startScan(serviceUuids)
                }

                override fun stopScan() = guardBleIo {
                    bleIo.stopScan()
                }

                override fun connect(deviceId: String) = guardBleIo {
                    bleIo.connect(deviceId)
                }

                override fun requestMtu(deviceId: String, mtu: UInt) = guardBleIo {
                    bleIo.requestMtu(deviceId, mtu.toInt())
                }

                override fun discoverServices(deviceId: String) = guardBleIo {
                    bleIo.discoverServices(deviceId)
                }

                override fun readCharacteristic(deviceId: String, characteristicUuid: String) = guardBleIo {
                    bleIo.readCharacteristic(deviceId, characteristicUuid)
                }

                override fun writeCharacteristic(
                    deviceId: String,
                    characteristicUuid: String,
                    payload: ByteArray,
                    withResponse: Boolean
                ) = guardBleIo {
                    bleIo.writeCharacteristic(deviceId, characteristicUuid, payload, withResponse)
                }

                override fun subscribeCharacteristic(
                    deviceId: String,
                    characteristicUuid: String,
                    useIndication: Boolean
                ) = guardBleIo {
                    bleIo.subscribeCharacteristic(deviceId, characteristicUuid, useIndication)
                }

                override fun unsubscribeCharacteristic(deviceId: String, characteristicUuid: String) = guardBleIo {
                    bleIo.unsubscribeCharacteristic(deviceId, characteristicUuid)
                }

                override fun disconnect(deviceId: String) = guardBleIo {
                    bleIo.disconnect(deviceId)
                }
            }
        }

        private inline fun <T> guardBleIo(block: () -> T): T {
            return try {
                block()
            } catch (e: MobileBleIoException) {
                throw e
            } catch (t: Throwable) {
                throw MobileBleIoException.GattFailed(-1, t.message ?: t.javaClass.simpleName)
            }
        }
    }
}
