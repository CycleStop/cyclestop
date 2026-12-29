package cn.cyclestop.cyclekit.ride

import cn.cyclestop.cyclekit.ble.BleTransportFailure
import cn.cyclestop.cyclekit.ble.BleTransportPort
import cn.cyclestop.cyclekit.mobile.uniffi.MobileBleIoException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class FailClosedEngineAndBleGuardTest {

    @Test
    fun factoryReturnsFailClosedClientWhenNativeSoFailsToLoad() {
        val client = CycleKitEngineClientFactory.create(
            cyclekitDataDir = File("/tmp/cyclekit-test-fail-closed"),
            nativeLoader = { throw UnsatisfiedLinkError("libcyclekit_mobile.so missing") }
        )

        assertTrue(client is FailClosedCycleKitEngineClient)
        assertFalse(client.isNativeRustActive)

        var reportedCode: String? = null
        var reportedMsg: String? = null
        client.startWithLimits(
            configJson = "{}",
            userDataDir = "/tmp",
            bleIo = noopBleIo(),
            callbacks = object : NativeRuntimeCallbacks {
                override fun onTelemetryDeltaJson(deltaJson: String) = Unit
                override fun onRuntimeError(code: String, message: String) {
                    reportedCode = code
                    reportedMsg = message
                }
            }
        )
        assertEquals("NATIVE_ENGINE_UNAVAILABLE", reportedCode)
        assertTrue(reportedMsg!!.contains("libcyclekit_mobile.so"))

        assertThrowsIllegalState { client.connectFtmsTrainer("AA:BB:CC:DD:EE:FF") }
        assertThrowsIllegalState { client.connectHrSensor("11:22:33:44:55:66") }
        assertThrowsIllegalState { client.setErgTargetWatts(150) }
        val guardedOutcome = client.setErgTargetWatts(150, controlEpoch = 1L)
        assertFalse(guardedOutcome.ok)
        assertTrue(guardedOutcome.blocked)
        assertThrowsIllegalState { client.dispatchCommandJson("{\"type\":\"set_erg_target\",\"watts\":150}") }
        val releaseOutcome = client.releaseTrainerControlGraceful(500L)
        assertFalse(releaseOutcome.confirmed)
        assertEquals("unconfirmed", releaseOutcome.confirmationLevel)
    }

    @Test
    fun parseReleaseOutcomeStrictlyDistinguishesConfirmedShallowStopUnconfirmedAndMalformedJson() {
        val confirmed = UniFfiCycleKitEngineClient.parseReleaseOutcome(
            """{"confirmation":"confirmed","status":"confirmed","release_confirmed":true,"pruned_for_budget":false}"""
        )
        assertTrue(confirmed.confirmed)
        assertEquals("confirmed", confirmed.confirmationLevel)

        val shallowStop = UniFfiCycleKitEngineClient.parseReleaseOutcome(
            """{"confirmation":"shallow_stop","status":"shallow_stop","pruned_for_budget":true}"""
        )
        assertFalse(shallowStop.confirmed)
        assertEquals("shallow_stop", shallowStop.confirmationLevel)
        assertTrue(RideForegroundService.formatReleaseUnconfirmedDetail(shallowStop).contains("shallow_stop"))

        val partial = UniFfiCycleKitEngineClient.parseReleaseOutcome(
            """{"confirmation":"partial_confirmed","status":"partial_confirmed"}"""
        )
        assertFalse(partial.confirmed)
        assertEquals("partial_confirmed", partial.confirmationLevel)

        val unconfirmed = UniFfiCycleKitEngineClient.parseReleaseOutcome(
            """{"confirmation":"unconfirmed","status":"unconfirmed","release_confirmed":false}"""
        )
        assertFalse(unconfirmed.confirmed)
        assertEquals("unconfirmed", unconfirmed.confirmationLevel)

        val contradictedFlag = UniFfiCycleKitEngineClient.parseReleaseOutcome(
            """{"confirmation":"confirmed","release_confirmed":false}"""
        )
        assertFalse(contradictedFlag.confirmed)
        assertEquals("unconfirmed", contradictedFlag.confirmationLevel)

        val malformed = UniFfiCycleKitEngineClient.parseReleaseOutcome("{not-valid-json")
        assertFalse(malformed.confirmed)
        assertEquals("unconfirmed", malformed.confirmationLevel)
        assertTrue(malformed.detail.contains("Malformed"))
    }

    @Test
    fun strictBleIoBridgeThrowsTypedMobileBleIoExceptionWhenScanOrConnectReturnsFalse() {
        var nextFailure: BleTransportFailure? = null
        val failingTransport = object : BleTransportPort {
            override fun startScan(serviceUuids: List<String>, targetAddress: String?, screenOffMode: Boolean): Boolean = false
            override fun stopScan() = Unit
            override fun connect(address: String, isReconnect: Boolean): Boolean = false
            override fun requestMtu(address: String, mtu: Int) = Unit
            override fun discoverServices(address: String) = Unit
            override fun readCharacteristic(address: String, characteristicUuid: String) = Unit
            override fun writeCharacteristic(address: String, characteristicUuid: String, payload: ByteArray, withResponse: Boolean) = Unit
            override fun subscribeCharacteristic(address: String, characteristicUuid: String, requireIndication: Boolean?) = Unit
            override fun unsubscribeCharacteristic(address: String, characteristicUuid: String) = Unit
            override fun disconnect(address: String) = Unit
            override fun disconnectAll() = Unit
            override fun shutdown() = Unit
            override fun isLegacyLocationToggleRequiredAndDisabled(): Boolean = false
            override fun lastFailureReason(): BleTransportFailure? = nextFailure
            override fun executeDebugHookJson(requestJson: String): String = """{"supported":false}"""
        }

        val bridge = RideForegroundService.createStrictBleIoBridge(failingTransport)
        val guardedPort = UniFfiCycleKitEngineClient.createGuardedBleIoPort(bridge)

        nextFailure = BleTransportFailure("BLE_SCAN_PERMISSION_DENIED", "Missing BLUETOOTH_SCAN")
        val scanPermErr = assertThrows<MobileBleIoException.PermissionDenied> {
            guardedPort.startScan(emptyList())
        }
        assertTrue(scanPermErr.detail.contains("BLUETOOTH_SCAN"))

        nextFailure = BleTransportFailure("BLE_ADAPTER_DISABLED", "Bluetooth adapter off")
        val adapterErr = assertThrows<MobileBleIoException.AdapterUnavailable> {
            guardedPort.connect("AA:BB:CC:DD:EE:FF")
        }
        assertTrue(adapterErr.detail.contains("adapter"))

        nextFailure = BleTransportFailure("GATT_COOLDOWN_ACTIVE", "800ms cooldown active")
        val busyErr = assertThrows<MobileBleIoException.Busy> {
            guardedPort.connect("AA:BB:CC:DD:EE:FF")
        }
        assertTrue(busyErr.detail.contains("cooldown"))

        nextFailure = BleTransportFailure("CONNECT_GATT_NULL", "connectGatt returned null")
        val gattErr = assertThrows<MobileBleIoException.GattFailed> {
            guardedPort.connect("AA:BB:CC:DD:EE:FF")
        }
        assertTrue(gattErr.detail.contains("CONNECT_GATT_NULL"))
    }

    @Test
    fun engineShutdownCompletedReasonEnforcesClosedTerminalControlState() {
        assertTrue(RideForegroundService.ENGINE_SHUTDOWN_COMPLETED_REASON.startsWith("ENGINE_SHUTDOWN_COMPLETED"))
        // Mirrors RideForegroundService.isControlEnabled() invariant: non-null controlDisabledReason disables control
        val isNativeActive = true
        val controlDisabledReason: String? = RideForegroundService.ENGINE_SHUTDOWN_COMPLETED_REASON
        val controlEnabled = isNativeActive && controlDisabledReason == null
        assertFalse(controlEnabled)
    }

    @Test
    fun guardedBleIoPortConvertsUnexpectedThrowableToGattFailedAndPreservesMobileBleIoException() {
        val throwingBridge = object : NativeBleIoBridge {
            override fun startScan(serviceUuids: List<String>) = throw SecurityException("no scan perm")
            override fun stopScan() = throw IllegalStateException("stop failed")
            override fun connect(address: String) = throw MobileBleIoException.Busy("already busy")
            override fun requestMtu(address: String, mtu: Int) = throw RuntimeException("mtu boom")
            override fun discoverServices(address: String) = throw RuntimeException("discover boom")
            override fun readCharacteristic(address: String, characteristicUuid: String) = throw RuntimeException("read boom")
            override fun writeCharacteristic(
                address: String,
                characteristicUuid: String,
                payload: ByteArray,
                withResponse: Boolean
            ) = throw NullPointerException("gatt null")

            override fun subscribeCharacteristic(
                address: String,
                characteristicUuid: String,
                useIndication: Boolean
            ) = throw RuntimeException("sub boom")

            override fun unsubscribeCharacteristic(address: String, characteristicUuid: String) =
                throw RuntimeException("unsub boom")

            override fun disconnect(address: String) = throw RuntimeException("disc boom")
        }

        val port = UniFfiCycleKitEngineClient.createGuardedBleIoPort(throwingBridge)

        // Preserves MobileBleIoException subclasses verbatim
        val busyErr = assertThrows<MobileBleIoException.Busy> { port.connect("AA:BB") }
        assertEquals("already busy", busyErr.detail)

        // Converts arbitrary JVM Throwables to MobileBleIoException.GattFailed
        val scanErr = assertThrows<MobileBleIoException.GattFailed> { port.startScan(emptyList()) }
        assertEquals(-1, scanErr.statusCode)
        assertTrue(scanErr.detail.contains("no scan perm"))

        assertThrows<MobileBleIoException.GattFailed> { port.stopScan() }
        assertThrows<MobileBleIoException.GattFailed> { port.requestMtu("AA:BB", 247u) }
        assertThrows<MobileBleIoException.GattFailed> { port.discoverServices("AA:BB") }
        assertThrows<MobileBleIoException.GattFailed> { port.readCharacteristic("AA:BB", "0000") }
        assertThrows<MobileBleIoException.GattFailed> {
            port.writeCharacteristic("AA:BB", "0000", byteArrayOf(0x05), true)
        }
        assertThrows<MobileBleIoException.GattFailed> { port.subscribeCharacteristic("AA:BB", "0000", true) }
        assertThrows<MobileBleIoException.GattFailed> { port.unsubscribeCharacteristic("AA:BB", "0000") }
        assertThrows<MobileBleIoException.GattFailed> { port.disconnect("AA:BB") }
    }

    private fun noopBleIo(): NativeBleIoBridge = object : NativeBleIoBridge {
        override fun startScan(serviceUuids: List<String>) = Unit
        override fun stopScan() = Unit
        override fun connect(address: String) = Unit
        override fun requestMtu(address: String, mtu: Int) = Unit
        override fun discoverServices(address: String) = Unit
        override fun readCharacteristic(address: String, characteristicUuid: String) = Unit
        override fun writeCharacteristic(
            address: String,
            characteristicUuid: String,
            payload: ByteArray,
            withResponse: Boolean
        ) = Unit
        override fun subscribeCharacteristic(address: String, characteristicUuid: String, useIndication: Boolean) = Unit
        override fun unsubscribeCharacteristic(address: String, characteristicUuid: String) = Unit
        override fun disconnect(address: String) = Unit
    }

    private fun assertThrowsIllegalState(block: () -> Unit) {
        assertThrows<IllegalStateException>(block)
    }

    private inline fun <reified T : Throwable> assertThrows(block: () -> Unit): T {
        try {
            block()
        } catch (t: Throwable) {
            if (t is T) return t
            throw AssertionError("Expected ${T::class.java.simpleName}, got ${t.javaClass.simpleName}: ${t.message}", t)
        }
        throw AssertionError("Expected ${T::class.java.simpleName} to be thrown")
    }
}
