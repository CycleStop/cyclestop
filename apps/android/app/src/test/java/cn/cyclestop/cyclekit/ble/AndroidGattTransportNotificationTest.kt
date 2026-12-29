package cn.cyclestop.cyclekit.ble

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

class AndroidGattTransportNotificationTest {

    private class RecordingGattListener : AndroidGattEventListener {
        val writeCallbacks = mutableListOf<Triple<String, Boolean, Int>>()
        val disconnectCallbacks = mutableListOf<Triple<String, Int, String>>()
        val servicesDiscoveredCallbacks = mutableListOf<Triple<String, Boolean, Int>>()
        val warnings = mutableListOf<Pair<String, String>>()

        override fun onScanResult(address: String, name: String?, rssi: Int, serviceUuids: List<String>) = Unit
        override fun onConnected(address: String) = Unit
        override fun onMtuChanged(address: String, mtu: Int, ok: Boolean) = Unit
        override fun onServicesDiscovered(
            address: String,
            characteristics: List<DiscoveredGattCharacteristic>,
            ok: Boolean,
            status: Int
        ) {
            servicesDiscoveredCallbacks.add(Triple(address, ok, status))
        }
        override fun onCharacteristicRead(address: String, characteristicUuid: String, value: ByteArray, ok: Boolean) = Unit
        override fun onCharacteristicWrite(address: String, characteristicUuid: String, ok: Boolean, status: Int) {
            writeCallbacks.add(Triple(characteristicUuid, ok, status))
        }
        override fun onCharacteristicChanged(address: String, characteristicUuid: String, value: ByteArray) = Unit
        override fun onSubscribeResult(address: String, characteristicUuid: String, ok: Boolean, status: Int) = Unit
        override fun onDisconnected(address: String, status: Int, cooldownApplied: Boolean, reason: String) {
            disconnectCallbacks.add(Triple(address, status, reason))
        }
        override fun onTransportWarning(code: String, message: String) {
            warnings.add(code to message)
        }
    }

    private class ManualScheduler : GattQueueScheduler {
        val scheduled = mutableListOf<Pair<Long, Runnable>>()
        override fun postDelayed(delayMs: Long, runnable: Runnable): CancellableToken {
            val entry = delayMs to runnable
            scheduled.add(entry)
            return object : CancellableToken {
                override fun cancel() {
                    scheduled.remove(entry)
                }
            }
        }
    }

    private class FakeGattHandle(val id: String) {
        var closed: Boolean = false
    }

    @Test
    fun failedAndCancelledWriteQueueOutcomesNotifyListenerWithExplicitStatus() {
        val listener = RecordingGattListener()
        val charUuid = BleUuidConstants.FTMS_CONTROL_POINT_UUID.toString()

        AndroidGattTransport.dispatchWriteQueueOutcome(
            address = "AA:BB:CC:DD:EE:FF",
            characteristicUuid = charUuid,
            outcome = GattOpOutcome.Failed(statusCode = 133, reason = "gatt_error", attempts = 1),
            listener = listener
        )
        AndroidGattTransport.dispatchWriteQueueOutcome(
            address = "AA:BB:CC:DD:EE:FF",
            characteristicUuid = charUuid,
            outcome = GattOpOutcome.Cancelled(reason = "local_disconnect"),
            listener = listener
        )

        assertEquals(2, listener.writeCallbacks.size)
        assertEquals(Triple(charUuid, false, 133), listener.writeCallbacks[0])
        assertEquals(Triple(charUuid, false, -1), listener.writeCallbacks[1])
    }

    @Test
    fun cancellingSerialQueueNotifiesBothInFlightAndQueuedWrites() {
        val listener = RecordingGattListener()
        val queue = GattSerialQueue(scheduler = ManualScheduler())
        val charUuid = BleUuidConstants.FTMS_CONTROL_POINT_UUID.toString()

        queue.enqueue(
            label = "write:$charUuid",
            execute = { GattSubmitResult.Accepted },
            onOutcome = { outcome ->
                AndroidGattTransport.dispatchWriteQueueOutcome("AA:BB", charUuid, outcome, listener)
            }
        )
        queue.enqueue(
            label = "write:$charUuid",
            execute = { GattSubmitResult.Accepted },
            onOutcome = { outcome ->
                AndroidGattTransport.dispatchWriteQueueOutcome("AA:BB", charUuid, outcome, listener)
            }
        )

        // Local disconnect cancels both the in-flight op and the queued op
        queue.cancelAll("local_disconnect", markClosed = true)

        assertEquals(2, listener.writeCallbacks.size)
        assertFalse(listener.writeCallbacks[0].second)
        assertEquals(-1, listener.writeCallbacks[0].third)
        assertFalse(listener.writeCallbacks[1].second)
        assertEquals(-1, listener.writeCallbacks[1].third)
    }

    @Test
    fun silentReconnectDisconnectDoesNotEmitLocalDisconnectOrKillPendingHandshake() {
        val listener = RecordingGattListener()
        val table = GattConnectionTable<FakeGattHandle>()
        val address = "AA:BB:CC:DD:EE:FF"
        val oldGatt = FakeGattHandle("old-gatt")
        val oldQueue = GattSerialQueue(scheduler = ManualScheduler())
        table.put(address, GattConnectionTable.Entry(address, oldGatt, oldQueue))

        // P1-2: Reconnect cleans up old connection with notifyListener = false
        val removed = AndroidGattTransport.disconnectEntry(
            table = table,
            address = address,
            notifyListener = false,
            listener = listener,
            onCloseGatt = { it.closed = true }
        )

        assertTrue(removed)
        assertTrue(oldGatt.closed)
        assertTrue(listener.disconnectCallbacks.isEmpty())
    }

    @Test
    fun staleOldGattDisconnectCallbackDoesNotEvictNewConnectionOrEmitOnDisconnected() {
        val listener = RecordingGattListener()
        val table = GattConnectionTable<FakeGattHandle>()
        val address = "AA:BB:CC:DD:EE:FF"
        val oldGatt = FakeGattHandle("old-gatt")
        val newGatt = FakeGattHandle("new-gatt")
        val newQueue = GattSerialQueue(scheduler = ManualScheduler())
        table.put(address, GattConnectionTable.Entry(address, newGatt, newQueue))

        // Late disconnect callback arrives for oldGatt after newGatt is already registered
        val isCurrent = AndroidGattTransport.guardConnectionStateChange(
            table = table,
            address = address,
            gatt = oldGatt,
            isDisconnectedOrFatal = true,
            onStaleClose = { it.closed = true }
        )

        assertFalse(isCurrent)
        assertTrue(oldGatt.closed)
        assertFalse(newGatt.closed)
        assertSame(newGatt, table[address]?.gatt)
        assertTrue(listener.disconnectCallbacks.isEmpty())
    }

    @Test
    fun lateWriteCallbackAfterQueueTimeoutIsDroppedWithoutDuplicateListenerNotification() {
        val listener = RecordingGattListener()
        val scheduler = ManualScheduler()
        val queue = GattSerialQueue(scheduler = scheduler)
        val charUuid = BleUuidConstants.FTMS_CONTROL_POINT_UUID.toString()

        queue.enqueue(
            label = "write:$charUuid",
            timeoutMs = 500L,
            execute = { GattSubmitResult.Accepted },
            onOutcome = { outcome ->
                AndroidGattTransport.dispatchWriteQueueOutcome("AA:BB", charUuid, outcome, listener)
            }
        )

        // Fire the watchdog timeout so queue evicts the timed-out write and notifies failure once
        assertEquals(1, scheduler.scheduled.size)
        scheduler.scheduled.first().second.run()
        assertEquals(1, listener.writeCallbacks.size)
        assertEquals(Triple(charUuid, false, -3), listener.writeCallbacks[0])

        // P2-3: Late GATT write callback arrives after timeout — onCallbackCompleted returns false,
        // so listener MUST NOT receive a bogus second onCharacteristicWrite(ok=true) callback.
        val delivered = AndroidGattTransport.dispatchCharacteristicWriteCallback(
            queue = queue,
            address = "AA:BB",
            characteristicUuid = charUuid,
            status = 0,
            gattSuccessStatus = 0,
            listener = listener
        )

        assertFalse(delivered)
        assertEquals(1, listener.writeCallbacks.size)
    }

    @Test
    fun servicesDiscoveredFailureImmediatelyNotifiesListenerWithOkFalseAndStatus() {
        val listener = RecordingGattListener()
        val queue = GattSerialQueue(scheduler = ManualScheduler())
        queue.enqueue(
            label = "discoverServices",
            execute = { GattSubmitResult.Accepted },
            onOutcome = { }
        )

        // P2-3: Non-zero GATT status fails handshake immediately instead of hanging 10s
        AndroidGattTransport.dispatchServicesDiscoveredCallback(
            queue = queue,
            address = "AA:BB:CC:DD:EE:FF",
            status = 129,
            gattSuccessStatus = 0,
            characteristics = emptyList(),
            listener = listener
        )

        assertEquals(1, listener.warnings.size)
        assertEquals("SERVICES_DISCOVERY_ERROR", listener.warnings[0].first)
        assertEquals(1, listener.servicesDiscoveredCallbacks.size)
        assertEquals(Triple("AA:BB:CC:DD:EE:FF", false, 129), listener.servicesDiscoveredCallbacks[0])
    }
}
