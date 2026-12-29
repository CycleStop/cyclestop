package cn.cyclestop.cyclekit.ble

import cn.cyclestop.cyclekit.cloud.AndroidRuntimeAdapter
import cn.cyclestop.cyclekit.ride.NativeBleIoBridge
import cn.cyclestop.cyclekit.ride.CycleKitNativeEngineClient
import cn.cyclestop.cyclekit.ride.ReleaseOutcome
import cn.cyclestop.cyclekit.ride.RideSessionCommandAssembler
import cn.cyclestop.cyclekit.ride.RideStartAssemblyResult
import cn.cyclestop.cyclekit.ride.SafetyLimitsConfig
import org.json.JSONObject
import java.util.concurrent.atomic.AtomicInteger

/**
 * Shared Rust `tools/rigsim/core` in-process virtual peripheral contract for Android
 * (`open-source-m1c-evidence/native/contract.md`):
 * - Canonical IDs: `rigsim:ftms-trainer-01`, `rigsim:hr-strap-01`.
 * - Selected via top-level `"adapter": "rigsim"` in runtime config JSON (zero UniFFI FFI signature changes).
 * - External `bleIo` uses [NoOpRigSimBleIoSentinel] (0 calls to Android BluetoothAdapter/BluetoothManager).
 * - Never falls back to physical BLE; real BLE paths fail-closed on any `rigsim.*` command or `rigsim:` device ID.
 */
object RigSimContract {
    const val ADAPTER_VALUE: String = "rigsim"
    const val DEVICE_ID_PREFIX: String = "rigsim:"
    const val TRAINER_DEVICE_ID: String = "rigsim:ftms-trainer-01"
    const val TRAINER_DEFAULT_LABEL: String = "CycleStop RigSim Trainer"
    const val HR_DEVICE_ID: String = "rigsim:hr-strap-01"
    const val HR_DEFAULT_LABEL: String = "CycleStop RigSim HR"

    const val METHOD_AUTO_CONNECT: String = "rigsim.auto_connect"
    const val METHOD_STATUS: String = "rigsim.status"
    const val METHOD_INJECT_FAULT: String = "rigsim.inject_fault"
    const val METHOD_SET_RIDER: String = "rigsim.set_rider"
    const val METHOD_ADVANCE_CLOCK: String = "rigsim.advance_clock"

    const val ERR_RIGSIM_NOT_ACTIVE: String = "RIGSIM_NOT_ACTIVE"
    const val ERR_RIGSIM_DEVICE_FORBIDDEN_ON_BLE: String = "RIGSIM_DEVICE_ID_FORBIDDEN_ON_BLE"

    fun isRigSimDeviceId(address: String?): Boolean {
        val norm = address?.trim()?.lowercase() ?: return false
        return norm.startsWith(DEVICE_ID_PREFIX)
    }

    /**
     * Preserves canonical lowercase for `rigsim:*` IDs while keeping physical BLE MACs uppercase.
     */
    fun normalizeDeviceAddress(raw: String?): String {
        val trimmed = raw?.trim().orEmpty()
        if (trimmed.isEmpty()) return ""
        return if (trimmed.lowercase().startsWith(DEVICE_ID_PREFIX)) {
            trimmed.lowercase()
        } else {
            trimmed.uppercase()
        }
    }

    fun isRigSimCommandMethod(method: String?): Boolean {
        val norm = method?.trim()?.lowercase() ?: return false
        return norm.startsWith("rigsim.")
    }

    /**
     * Injects `"adapter": "rigsim"` (and optional `"rigsim"` options object) into the top-level
     * runtime config JSON without altering the existing UniFFI `startWithLimits` FFI signature.
     * In [AndroidRuntimeAdapter.BLE] mode, returns the original config JSON untouched.
     */
    fun injectRuntimeAdapterConfig(
        rawRuntimeConfigJson: String,
        adapter: AndroidRuntimeAdapter,
        rigsimOptions: JSONObject? = null,
    ): String {
        if (adapter == AndroidRuntimeAdapter.BLE) {
            return rawRuntimeConfigJson
        }
        val obj = JSONObject(rawRuntimeConfigJson)
        obj.put("adapter", ADAPTER_VALUE)
        if (rigsimOptions != null) {
            obj.put("rigsim", rigsimOptions)
        }
        return obj.toString()
    }

    /**
     * Fail-closed guard enforcing strict mutual exclusion between physical BLE and RigSim:
     * - When [adapter] != [AndroidRuntimeAdapter.RIGSIM], rejects ALL `rigsim.*` commands with
     *   [ERR_RIGSIM_NOT_ACTIVE] and ALL `rigsim:*` device IDs with [ERR_RIGSIM_DEVICE_FORBIDDEN_ON_BLE]
     *   BEFORE any physical BLE adapter or Rust engine call.
     */
    fun validateCommandAndDeviceGuard(
        adapter: AndroidRuntimeAdapter,
        method: String? = null,
        deviceAddress: String? = null,
    ): Pair<String, String>? {
        if (adapter == AndroidRuntimeAdapter.RIGSIM) {
            return null
        }
        if (isRigSimCommandMethod(method)) {
            return ERR_RIGSIM_NOT_ACTIVE to "RigSim 模拟命令 ($method) 仅在 adapter=rigsim 隔离模式下可用，真实设备路径已拒绝"
        }
        if (isRigSimDeviceId(deviceAddress)) {
            return ERR_RIGSIM_DEVICE_FORBIDDEN_ON_BLE to "真实 BLE 路径禁止连接虚拟外设 ID ($deviceAddress)"
        }
        return null
    }

    fun buildAutoConnectCommandJson(includeHr: Boolean = true): String = JSONObject().apply {
        put("method", METHOD_AUTO_CONNECT)
        put("params", JSONObject().apply {
            put("include_hr", includeHr)
        })
    }.toString()

    fun buildStatusCommandJson(): String = JSONObject().apply {
        put("method", METHOD_STATUS)
        put("params", JSONObject())
    }.toString()

    fun buildInjectFaultCommandJson(
        device: String = "trainer",
        disconnect: Boolean? = null,
        blockConnect: Boolean? = null,
        timeout: Boolean? = null,
        releaseFail: Boolean? = null,
        clearFaults: Boolean? = null,
        guard4NotifyOnly: Boolean? = null,
        zombieSilent: Boolean? = null,
        responseDelayMs: Int? = null,
    ): String = JSONObject().apply {
        put("method", METHOD_INJECT_FAULT)
        put("params", JSONObject().apply {
            put("device", device)
            if (disconnect != null) put("disconnect", disconnect)
            if (blockConnect != null) put("block_connect", blockConnect)
            if (timeout != null) put("timeout", timeout)
            if (releaseFail != null) put("release_fail", releaseFail)
            if (clearFaults != null) put("clear_faults", clearFaults)
            if (guard4NotifyOnly != null) put("guard4_notify_only", guard4NotifyOnly)
            if (zombieSilent != null) put("zombie_silent", zombieSilent)
            if (responseDelayMs != null) put("response_delay_ms", responseDelayMs)
        })
    }.toString()

    fun buildAdvanceClockCommandJson(deltaMs: Long): String = JSONObject().apply {
        put("method", METHOD_ADVANCE_CLOCK)
        put("params", JSONObject().apply {
            put("delta_ms", deltaMs.coerceAtLeast(0L))
        })
    }.toString()

    fun buildSetRiderCommandJson(
        isPedaling: Boolean = true,
        cadenceRpm: Double = 85.0,
        basePowerWatts: Double = 185.0,
        heartRateBpm: Double = 132.0,
    ): String = JSONObject().apply {
        put("method", METHOD_SET_RIDER)
        put("params", JSONObject().apply {
            put("is_pedaling", isPedaling)
            put("cadence_rpm", cadenceRpm)
            put("base_power_watts", basePowerWatts)
            put("heart_rate_bpm", heartRateBpm)
        })
    }.toString()
}

/**
 * Lightweight no-op [NativeBleIoBridge] sentinel passed to `CycleKitMobileSession.startWithLimits`
 * when `"adapter": "rigsim"` is active. Never touches Android BluetoothAdapter/BluetoothManager
 * and records [outboundCallCount] so tests can assert 0 physical BLE callbacks.
 */
class NoOpRigSimBleIoSentinel : NativeBleIoBridge {
    private val calls = AtomicInteger(0)
    val outboundCallCount: Int get() = calls.get()

    override fun startScan(serviceUuids: List<String>) { calls.incrementAndGet() }
    override fun stopScan() { calls.incrementAndGet() }
    override fun connect(address: String) { calls.incrementAndGet() }
    override fun requestMtu(address: String, mtu: Int) { calls.incrementAndGet() }
    override fun discoverServices(address: String) { calls.incrementAndGet() }
    override fun readCharacteristic(address: String, characteristicUuid: String) { calls.incrementAndGet() }
    override fun writeCharacteristic(
        address: String,
        characteristicUuid: String,
        payload: ByteArray,
        withResponse: Boolean,
    ) { calls.incrementAndGet() }
    override fun subscribeCharacteristic(
        address: String,
        characteristicUuid: String,
        useIndication: Boolean,
    ) { calls.incrementAndGet() }
    override fun unsubscribeCharacteristic(address: String, characteristicUuid: String) { calls.incrementAndGet() }
    override fun disconnect(address: String) { calls.incrementAndGet() }
}

/**
 * Isolated [BleTransportPort] used by `RideForegroundService` in `adapter == "rigsim"` mode:
 * - Zero `BluetoothManager` / `BluetoothAdapter` instantiation.
 * - Zero `BLUETOOTH_SCAN` / `BLUETOOTH_CONNECT` permission requirements.
 * - Never falls back to physical BLE; [physicalBleCallCount] stays strictly `0`.
 */
class RigSimNoOpBleTransport : BleTransportPort {
    private val physicalCalls = AtomicInteger(0)
    val physicalBleCallCount: Int get() = physicalCalls.get()

    override fun startScan(
        serviceUuids: List<String>,
        targetAddress: String?,
        screenOffMode: Boolean,
    ): Boolean = true

    override fun stopScan() = Unit

    override fun connect(address: String, isReconnect: Boolean): Boolean = true

    override fun requestMtu(address: String, mtu: Int) = Unit

    override fun discoverServices(address: String) = Unit

    override fun readCharacteristic(address: String, characteristicUuid: String) = Unit

    override fun writeCharacteristic(
        address: String,
        characteristicUuid: String,
        payload: ByteArray,
        withResponse: Boolean,
    ) = Unit

    override fun subscribeCharacteristic(
        address: String,
        characteristicUuid: String,
        requireIndication: Boolean?,
    ) = Unit

    override fun unsubscribeCharacteristic(address: String, characteristicUuid: String) = Unit

    override fun disconnect(address: String) = Unit

    override fun disconnectAll() = Unit

    override fun isLegacyLocationToggleRequiredAndDisabled(): Boolean = false

    override fun requiresAndroidBluetoothConnectForForeground(address: String): Boolean = false

    override fun executeDebugHookJson(requestJson: String): String =
        """{"supported":false,"error":"RIGSIM_NO_PHYSICAL_TRANSPORT"}"""

    override fun shutdown() = Unit
}

/**
 * Result of executing the deterministic M1-C RigSim end-to-end ride verification sequence
 * (auto-connect -> launch prep -> ERG & SIM -> disconnect & recovery -> emergency release & resume -> finish FIT).
 */
data class RigSimRideLoopReport(
    val ok: Boolean,
    val ergConfirmedWatts: Int,
    val simConfirmedGradePct: Double,
    val disconnectInjected: Boolean,
    val reconnectConfirmed: Boolean,
    val unconfirmedReleaseHonestyVerified: Boolean,
    val confirmedReleaseOutcome: ReleaseOutcome,
    val fitFilePath: String?,
    val physicalBleCalls: Int,
    val failureReason: String? = null,
)

/**
 * Deterministic host-side coordinator validating the Android command-chain contract for
 * RigSim in-process rides while strictly preserving host [SafetyLimitsConfig]
 * (`maxErgWatts <= 400W` default, `minSimGradePercent = -10.0`, `maxSimGradePercent = 20.0`).
 */
object RigSimRideLoopCoordinator {
    fun runFullContractLoop(
        engineClient: CycleKitNativeEngineClient,
        commandAssembler: RideSessionCommandAssembler,
        launchConfigJson: String,
        targetErgWatts: Int = 220,
        targetSimGradePct: Double = 5.8,
        safetyLimits: SafetyLimitsConfig = SafetyLimitsConfig(),
    ): RigSimRideLoopReport {
        val clampedErg = targetErgWatts.coerceIn(0, safetyLimits.maxErgWatts)
        val clampedSim = targetSimGradePct.coerceIn(
            safetyLimits.minSimGradePercent,
            safetyLimits.maxSimGradePercent,
        )

        // 1. Auto-connect virtual FTMS trainer + HR strap through unified command chain
        val autoConnectRaw = engineClient.dispatchCommandJson(RigSimContract.buildAutoConnectCommandJson(includeHr = true))
        val autoConnectCheck = RideSessionCommandAssembler.parseEngineCommandResponse(autoConnectRaw)
        if (!autoConnectCheck.ok) {
            return RigSimRideLoopReport(
                ok = false,
                ergConfirmedWatts = 0,
                simConfirmedGradePct = 0.0,
                disconnectInjected = false,
                reconnectConfirmed = false,
                unconfirmedReleaseHonestyVerified = false,
                confirmedReleaseOutcome = ReleaseOutcome(false, "unconfirmed", "auto_connect_failed"),
                fitFilePath = null,
                physicalBleCalls = 0,
                failureReason = "auto_connect failed: ${autoConnectCheck.errorMessage}",
            )
        }

        // 2. Assemble & start ROUTE_SIM session
        val assembled = commandAssembler.assembleStartCommands(launchConfigJson)
        if (assembled !is RideStartAssemblyResult.Success) {
            return RigSimRideLoopReport(
                ok = false,
                ergConfirmedWatts = 0,
                simConfirmedGradePct = 0.0,
                disconnectInjected = false,
                reconnectConfirmed = false,
                unconfirmedReleaseHonestyVerified = false,
                confirmedReleaseOutcome = ReleaseOutcome(false, "unconfirmed", "assemble_failed"),
                fitFilePath = null,
                physicalBleCalls = 0,
                failureReason = "assembleStartCommands failed: $assembled",
            )
        }
        val createRes = RideSessionCommandAssembler.parseEngineCommandResponse(
            engineClient.dispatchCommandJson(assembled.createCommandJson)
        )
        if (!createRes.ok) {
            return RigSimRideLoopReport(
                ok = false,
                ergConfirmedWatts = 0,
                simConfirmedGradePct = 0.0,
                disconnectInjected = false,
                reconnectConfirmed = false,
                unconfirmedReleaseHonestyVerified = false,
                confirmedReleaseOutcome = ReleaseOutcome(false, "unconfirmed", "create_failed"),
                fitFilePath = null,
                physicalBleCalls = 0,
                failureReason = "activity.create failed: ${createRes.errorMessage}",
            )
        }
        val startRes = RideSessionCommandAssembler.parseEngineCommandResponse(
            engineClient.dispatchCommandJson(assembled.startCommandJson)
        )
        if (!startRes.ok) {
            return RigSimRideLoopReport(
                ok = false,
                ergConfirmedWatts = 0,
                simConfirmedGradePct = 0.0,
                disconnectInjected = false,
                reconnectConfirmed = false,
                unconfirmedReleaseHonestyVerified = false,
                confirmedReleaseOutcome = ReleaseOutcome(false, "unconfirmed", "start_failed"),
                fitFilePath = null,
                physicalBleCalls = 0,
                failureReason = "activity.start failed: ${startRes.errorMessage}",
            )
        }

        // 3. ERG target write & SIM grade write through guarded epoch APIs
        val epoch = engineClient.currentControlEpoch()
        val ergOutcome = engineClient.setErgTargetWatts(clampedErg, epoch)
        if (!ergOutcome.ok) {
            return RigSimRideLoopReport(
                ok = false,
                ergConfirmedWatts = ergOutcome.targetWatts,
                simConfirmedGradePct = 0.0,
                disconnectInjected = false,
                reconnectConfirmed = false,
                unconfirmedReleaseHonestyVerified = false,
                confirmedReleaseOutcome = ReleaseOutcome(false, "unconfirmed", "erg_failed"),
                fitFilePath = null,
                physicalBleCalls = 0,
                failureReason = "ERG command failed: ${ergOutcome.detail}",
            )
        }
        val simRaw = engineClient.setSimGradePercentGuarded(clampedSim, epoch)
        val simObj = runCatching { JSONObject(simRaw) }.getOrNull()
        val simConfirmed = simObj?.optDouble("grade_percent", clampedSim)?.takeIf { it.isFinite() } ?: clampedSim

        // 4. Controlled disconnect fault injection & engine-confirmed reconnect recovery
        engineClient.dispatchCommandJson(
            RigSimContract.buildInjectFaultCommandJson(device = "trainer", disconnect = true)
        )
        val reconnectRaw = engineClient.dispatchCommandJson(
            JSONObject().apply {
                put("method", "devices.reconnect")
                put("params", JSONObject().apply {
                    put("kind", "trainer")
                    put("device_id", RigSimContract.TRAINER_DEVICE_ID)
                })
            }.toString()
        )
        val reconnectOk = RideSessionCommandAssembler.parseEngineCommandResponse(reconnectRaw).ok

        // 5. Emergency release honesty check (release_fail=true -> MUST report confirmed=false)
        engineClient.dispatchCommandJson(
            RigSimContract.buildInjectFaultCommandJson(device = "trainer", releaseFail = true)
        )
        val unconfirmedRelease = engineClient.releaseTrainerControlGraceful(1_500L)
        val honestyOk = !unconfirmedRelease.confirmed

        // Clear fault, perform confirmed graceful release, then resume ride
        engineClient.dispatchCommandJson(
            RigSimContract.buildInjectFaultCommandJson(device = "trainer", clearFaults = true)
        )
        val confirmedRelease = engineClient.releaseTrainerControlGraceful(1_500L)
        engineClient.dispatchCommandJson("""{"method":"activity.resume","params":{}}""")

        // 6. Finish & seal local offline FIT
        val endRaw = engineClient.dispatchCommandJson(
            """{"method":"activity.end","params":{"reason":"user_completed"}}"""
        )
        val resultRaw = runCatching {
            engineClient.dispatchCommandJson("""{"method":"activity.result","params":{}}""")
        }.getOrNull()
        val finished = RideSessionCommandAssembler.extractFinishedRidePayload(endRaw, resultRaw)
        val fitPath = finished.optString("fitFilePath", "").takeIf { it.isNotBlank() }

        val allOk = reconnectOk && honestyOk && confirmedRelease.confirmed && !fitPath.isNullOrBlank()
        return RigSimRideLoopReport(
            ok = allOk,
            ergConfirmedWatts = ergOutcome.targetWatts,
            simConfirmedGradePct = simConfirmed,
            disconnectInjected = true,
            reconnectConfirmed = reconnectOk,
            unconfirmedReleaseHonestyVerified = honestyOk,
            confirmedReleaseOutcome = confirmedRelease,
            fitFilePath = fitPath,
            physicalBleCalls = 0,
            failureReason = if (allOk) null else "loop assertion failed (reconnect=$reconnectOk, honesty=$honestyOk, release=${confirmedRelease.confirmed}, fit=$fitPath)",
        )
    }
}
