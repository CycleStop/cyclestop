package org.cyclestop.rigsim.ble

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AndroidBackpressureQueueTest {

    @Test
    fun enforcesSeparate64CriticalAnd16NonCriticalCaps() {
        val queue = AndroidBackpressureQueue()
        assertEquals(16, queue.maxNonCriticalDepth)
        assertEquals(64, queue.maxCriticalDepth)

        // Enqueue 64 critical items — zero evictions
        for (i in 0 until 64) {
            val res = queue.enqueue(
                QueuedBleNotification(
                    characteristicUuid = "2AD9",
                    payload = byteArrayOf(0x80.toByte(), i.toByte()),
                    confirmIndication = true,
                    isControlCritical = true,
                    targetCentralIds = listOf("AA:BB:CC:00:00:01"),
                    logLabel = "cp-$i",
                ),
            )
            assertNull(res.droppedOldestCritical)
            assertNull(res.droppedOldestNonCritical)
        }

        // Enqueue 16 non-critical telemetry items — zero evictions
        for (i in 0 until 16) {
            val res = queue.enqueue(
                QueuedBleNotification(
                    characteristicUuid = "2AD2",
                    payload = byteArrayOf(i.toByte()),
                    confirmIndication = false,
                    isControlCritical = false,
                    targetCentralIds = null,
                    logLabel = "ibd-$i",
                ),
            )
            assertNull(res.droppedOldestCritical)
            assertNull(res.droppedOldestNonCritical)
        }
        assertEquals(80, queue.size)

        // 17th non-critical evicts oldest non-critical (ibd-0), never critical
        val overflowTelemetry = queue.enqueue(
            QueuedBleNotification(
                characteristicUuid = "2AD2",
                payload = byteArrayOf(99),
                confirmIndication = false,
                isControlCritical = false,
                targetCentralIds = null,
                logLabel = "ibd-16",
            ),
        )
        assertNull(overflowTelemetry.droppedOldestCritical)
        assertEquals("ibd-0", overflowTelemetry.droppedOldestNonCritical?.logLabel)
        assertEquals(80, queue.size)

        // 65th critical evicts oldest critical (cp-0), never non-critical
        val overflowCritical = queue.enqueue(
            QueuedBleNotification(
                characteristicUuid = "2AD9",
                payload = byteArrayOf(0x80.toByte(), 64),
                confirmIndication = true,
                isControlCritical = true,
                targetCentralIds = listOf("AA:BB:CC:00:00:01"),
                logLabel = "cp-64",
            ),
        )
        assertNull(overflowCritical.droppedOldestNonCritical)
        assertEquals("cp-0", overflowCritical.droppedOldestCritical?.logLabel)
        assertEquals(80, queue.size)
    }

    @Test
    fun pacesNotificationsSeriallyUsingOnNotificationSentGate() {
        val queue = AndroidBackpressureQueue()
        queue.enqueue(
            QueuedBleNotification(
                characteristicUuid = "2AD2",
                payload = byteArrayOf(1, 2),
                confirmIndication = false,
                isControlCritical = false,
                targetCentralIds = null,
                logLabel = "ibd-1",
            ),
        )
        queue.enqueue(
            QueuedBleNotification(
                characteristicUuid = "2AD9",
                payload = byteArrayOf(0x80.toByte(), 0x05, 0x01),
                confirmIndication = true,
                isControlCritical = true,
                targetCentralIds = listOf("DEV-A"),
                logLabel = "cp-ack",
            ),
        )

        val subs: (String) -> Set<String> = { ch ->
            when (ch) {
                "2AD2" -> setOf("DEV-A", "DEV-B")
                "2AD9" -> setOf("DEV-A")
                else -> emptySet()
            }
        }

        // First fan-out target dispatched
        val d1 = queue.pollNextForSend(subs)
        assertNotNull(d1)
        assertEquals("DEV-A", d1!!.deviceId)
        assertEquals("2AD2", d1.characteristicUuid)
        assertFalse(d1.confirmIndication)
        assertTrue(queue.isInFlight())

        // While in-flight, pollNextForSend returns null (serial backpressure)
        assertNull(queue.pollNextForSend(subs))

        // Mismatched device callback does not prematurely clear in-flight
        queue.onNotificationSent("DEV-B")
        assertTrue(queue.isInFlight())
        assertNull(queue.pollNextForSend(subs))

        // Matching device callback clears in-flight -> dispatches fan-out DEV-B
        queue.onNotificationSent("DEV-A")
        assertFalse(queue.isInFlight())
        val d2 = queue.pollNextForSend(subs)
        assertNotNull(d2)
        assertEquals("DEV-B", d2!!.deviceId)
        assertEquals("2AD2", d2.characteristicUuid)

        // Complete DEV-B -> dispatches 0x2AD9 indication to DEV-A
        queue.onNotificationSent("DEV-B")
        val d3 = queue.pollNextForSend(subs)
        assertNotNull(d3)
        assertEquals("DEV-A", d3!!.deviceId)
        assertEquals("2AD9", d3.characteristicUuid)
        assertTrue(d3.confirmIndication)
        assertArrayEquals(byteArrayOf(0x80.toByte(), 0x05, 0x01), d3.payload)

        // Synchronous failure releases in-flight gate immediately
        queue.markSendFailedImmediately()
        assertFalse(queue.isInFlight())
        assertNull(queue.pollNextForSend(subs))
    }

    @Test
    fun gatesControlPointIndicationByActiveSubscription() {
        val subscribers = setOf("DEV-1")
        assertTrue(AndroidBackpressureQueue.shouldEnqueueControlPointIndication("DEV-1", subscribers))
        assertFalse(AndroidBackpressureQueue.shouldEnqueueControlPointIndication("DEV-2", subscribers))
        assertFalse(AndroidBackpressureQueue.shouldEnqueueControlPointIndication("DEV-1", emptySet()))
    }

    @Test
    fun prunesUnsubscribedTargetsAndReportsHeadChangeAccurately() {
        val queue = AndroidBackpressureQueue()
        queue.enqueue(
            QueuedBleNotification(
                characteristicUuid = "00002ad9-0000-1000-8000-00805f9b34fb",
                payload = byteArrayOf(0x80.toByte(), 0x00, 0x01),
                confirmIndication = true,
                isControlCritical = true,
                targetCentralIds = listOf("C1"),
                logLabel = "cp-c1",
            ),
        )
        queue.enqueue(
            QueuedBleNotification(
                characteristicUuid = "2AD2",
                payload = byteArrayOf(0x54, 0x00),
                confirmIndication = false,
                isControlCritical = false,
                targetCentralIds = null,
                logLabel = "ibd-broadcast",
            ),
        )

        // Unsubscribing C1 from 2AD9 removes head entry -> headChanged = true
        val res1 = queue.pruneUnsubscribed("2AD9", "C1", remainingSubscribers = 0)
        assertEquals(1, res1.removedEntries)
        assertEquals(1, res1.prunedTargets)
        assertTrue(res1.headChanged)
        assertEquals(1, queue.size)
        assertEquals("2AD2", queue.peek()?.characteristicUuid)

        // Broadcast stays while another subscriber remains -> headChanged = false
        val res2 = queue.pruneUnsubscribed("2AD2", "C1", remainingSubscribers = 1)
        assertEquals(0, res2.removedEntries)
        assertFalse(res2.headChanged)
        assertEquals(1, queue.size)

        // Last subscriber unsubscribes -> broadcast head entry dropped -> headChanged = true
        val res3 = queue.pruneUnsubscribed("2AD2", "C2", remainingSubscribers = 0)
        assertEquals(1, res3.removedEntries)
        assertTrue(res3.headChanged)
        assertTrue(queue.isEmpty())
    }

    @Test
    fun disconnectClearsInFlightForDisconnectedDevice() {
        val queue = AndroidBackpressureQueue()
        queue.enqueue(
            QueuedBleNotification(
                characteristicUuid = "2AD2",
                payload = byteArrayOf(1),
                confirmIndication = false,
                isControlCritical = false,
                targetCentralIds = null,
                logLabel = "ibd",
            ),
        )
        val first = queue.pollNextForSend { setOf("DEV-1", "DEV-2") }
        assertEquals("DEV-1", first?.deviceId)
        assertTrue(queue.isInFlight())

        // DEV-1 disconnects before onNotificationSent arrives -> queue unlocks for DEV-2
        queue.onDeviceDisconnected("DEV-1")
        assertFalse(queue.isInFlight())

        val second = queue.pollNextForSend { setOf("DEV-2") }
        assertEquals("DEV-2", second?.deviceId)
    }

    @Test
    fun retriesControlCriticalIndicationUpToThreeTimesAndDropsNonCriticalImmediately() {
        val queue = AndroidBackpressureQueue()
        val subs: (String) -> Set<String> = { setOf("DEV-1") }

        queue.enqueue(
            QueuedBleNotification(
                characteristicUuid = "2AD9",
                payload = byteArrayOf(0x80.toByte(), 0x05, 0x01),
                confirmIndication = true,
                isControlCritical = true,
                targetCentralIds = listOf("DEV-1"),
                logLabel = "cp-erg-ack",
            ),
        )
        queue.enqueue(
            QueuedBleNotification(
                characteristicUuid = "2AD2",
                payload = byteArrayOf(0x54, 0x00),
                confirmIndication = false,
                isControlCritical = false,
                targetCentralIds = null,
                logLabel = "ibd-telemetry",
            ),
        )

        // Initial attempt (retryCount = 0) + 3 retries (retryCount = 1, 2, 3)
        var current = queue.pollNextForSend(subs)
        assertNotNull(current)
        assertEquals("2AD9", current!!.characteristicUuid)
        assertEquals(0, current.retryCount)
        assertTrue(queue.isInFlight())

        for (expectedRetry in 1..3) {
            assertTrue(
                "Critical 0x2AD9 should be requeued for retry #$expectedRetry",
                queue.requeueFailedCriticalOrDrop(current!!, maxRetries = 3),
            )
            assertFalse(queue.isInFlight())

            // Requeued critical frame stays at the front ahead of trailing 0x2AD2 telemetry
            current = queue.pollNextForSend(subs)
            assertNotNull(current)
            assertEquals("2AD9", current!!.characteristicUuid)
            assertEquals(expectedRetry, current.retryCount)
            assertArrayEquals(byteArrayOf(0x80.toByte(), 0x05, 0x01), current.payload)
        }

        // After 3 retries are exhausted, immediate failure drops the critical frame cleanly
        assertFalse(
            "Critical 0x2AD9 should drop after maxRetries=3 exhausted",
            queue.requeueFailedCriticalOrDrop(current!!, maxRetries = 3),
        )
        assertFalse(queue.isInFlight())

        // Queue advances to trailing non-critical 0x2AD2 telemetry frame
        val telemetry = queue.pollNextForSend(subs)
        assertNotNull(telemetry)
        assertEquals("2AD2", telemetry!!.characteristicUuid)
        assertFalse(telemetry.isControlCritical)
        assertEquals(0, telemetry.retryCount)

        // Non-critical 0x2AD2 drops immediately on first failure (zero retries)
        assertFalse(
            "Non-critical 0x2AD2 must drop immediately without retry",
            queue.requeueFailedCriticalOrDrop(telemetry, maxRetries = 3),
        )
        assertFalse(queue.isInFlight())
        assertNull(queue.pollNextForSend(subs))
    }
}
