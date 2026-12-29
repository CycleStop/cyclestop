package cn.cyclestop.cyclekit.ble

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.PriorityQueue

internal class FakeGattScheduler : GattQueueScheduler {
    private data class ScheduledTask(
        val runAtMs: Long,
        val seq: Long,
        val runnable: Runnable,
        var cancelled: Boolean = false
    ) : Comparable<ScheduledTask> {
        override fun compareTo(other: ScheduledTask): Int {
            val cmp = runAtMs.compareTo(other.runAtMs)
            return if (cmp != 0) cmp else seq.compareTo(other.seq)
        }
    }

    var nowMs: Long = 0L
        private set
    private var seqGen: Long = 0L
    private val queue = PriorityQueue<ScheduledTask>()

    override fun postDelayed(delayMs: Long, runnable: Runnable): CancellableToken {
        val task = ScheduledTask(nowMs + delayMs.coerceAtLeast(0L), seqGen++, runnable)
        queue.add(task)
        return object : CancellableToken {
            override fun cancel() {
                task.cancelled = true
            }
        }
    }

    fun advanceBy(deltaMs: Long) {
        val target = nowMs + deltaMs
        while (queue.isNotEmpty()) {
            val head = queue.peek() ?: break
            if (head.cancelled) {
                queue.poll()
                continue
            }
            if (head.runAtMs > target) break
            queue.poll()
            nowMs = head.runAtMs
            head.runnable.run()
        }
        nowMs = target
    }
}

class GattSerialQueueTest {

    @Test
    fun enforcesStrictSingleFlightSerialization() {
        val scheduler = FakeGattScheduler()
        val queue = GattSerialQueue(scheduler)
        val events = mutableListOf<String>()

        queue.enqueue(
            label = "write:op1",
            execute = {
                events.add("exec1")
                GattSubmitResult.Accepted
            },
            onOutcome = { outcome ->
                events.add("done1:${outcome is GattOpOutcome.Completed}")
            }
        )
        queue.enqueue(
            label = "write:op2",
            execute = {
                events.add("exec2")
                GattSubmitResult.Accepted
            },
            onOutcome = { outcome ->
                events.add("done2:${outcome is GattOpOutcome.Completed}")
            }
        )

        // op2 MUST NOT start while op1 is in-flight
        assertEquals(listOf("exec1"), events)
        assertTrue(queue.isBusy())
        assertEquals(1, queue.pendingCount())

        // Complete op1 -> op2 starts immediately
        assertTrue(queue.onCallbackCompleted(status = 0, expectedLabelPrefix = "write:"))
        assertEquals(listOf("exec1", "done1:true", "exec2"), events)
        assertTrue(queue.isBusy())
        assertEquals(0, queue.pendingCount())

        // Complete op2 -> queue idle
        assertTrue(queue.onCallbackCompleted(status = 0, expectedLabelPrefix = "write:"))
        assertEquals(listOf("exec1", "done1:true", "exec2", "done2:true"), events)
        assertFalse(queue.isBusy())
    }

    @Test
    fun api33BusyRetriesWithBackoffThenSucceeds() {
        val scheduler = FakeGattScheduler()
        val queue = GattSerialQueue(scheduler, maxBusyRetries = 3, busyBackoffBaseMs = 50L)
        var attempts = 0
        var finalOutcome: GattOpOutcome? = null

        queue.enqueue(
            label = "write:2ad9",
            execute = {
                attempts++
                if (attempts < 3) {
                    GattStatusCodeMapper.fromApi33Result(
                        BleUuidConstants.STATUS_CODE_ERROR_GATT_WRITE_REQUEST_BUSY,
                        "writeCharacteristic"
                    )
                } else {
                    GattStatusCodeMapper.fromApi33Result(
                        BleUuidConstants.STATUS_CODE_SUCCESS,
                        "writeCharacteristic"
                    )
                }
            },
            onOutcome = { finalOutcome = it }
        )

        assertEquals(1, attempts)
        // First retry scheduled at +50ms
        scheduler.advanceBy(49L)
        assertEquals(1, attempts)
        scheduler.advanceBy(1L)
        assertEquals(2, attempts)
        // Second retry scheduled at +100ms
        scheduler.advanceBy(100L)
        assertEquals(3, attempts)

        // Now accepted -> awaiting async callback
        assertTrue(queue.isBusy())
        queue.onCallbackCompleted(status = 0)
        assertTrue(finalOutcome is GattOpOutcome.Completed)
        assertFalse(queue.isBusy())
    }

    @Test
    fun api33BusyExhaustsRetriesAndAdvancesQueue() {
        val scheduler = FakeGattScheduler()
        val queue = GattSerialQueue(scheduler, maxBusyRetries = 2, busyBackoffBaseMs = 40L)
        val outcomes = mutableListOf<GattOpOutcome>()
        var op2Executed = false

        queue.enqueue(
            label = "write:always-busy",
            execute = { GattSubmitResult.Busy() },
            onOutcome = { outcomes.add(it) }
        )
        queue.enqueue(
            label = "write:next",
            execute = {
                op2Executed = true
                GattSubmitResult.Accepted
            },
            onOutcome = { outcomes.add(it) }
        )

        // Retry 1 at 40ms, Retry 2 at +80ms -> exhausts maxBusyRetries=2
        scheduler.advanceBy(40L)
        assertFalse(op2Executed)
        scheduler.advanceBy(80L)

        assertEquals(1, outcomes.size)
        val failed = outcomes[0] as GattOpOutcome.Failed
        assertEquals(BleUuidConstants.STATUS_CODE_ERROR_GATT_WRITE_REQUEST_BUSY, failed.statusCode)
        assertTrue(op2Executed)
    }

    @Test
    fun api33ImmediateFailureDoesNotRetryAndAdvancesNextOp() {
        val scheduler = FakeGattScheduler()
        val queue = GattSerialQueue(scheduler)
        val events = mutableListOf<String>()

        queue.enqueue(
            label = "write:denied",
            execute = {
                events.add("exec-denied")
                GattStatusCodeMapper.fromApi33Result(200, "writeCharacteristic")
            },
            onOutcome = { outcome ->
                events.add("fail:${(outcome as GattOpOutcome.Failed).statusCode}")
            }
        )
        queue.enqueue(
            label = "write:ok",
            execute = {
                events.add("exec-ok")
                GattSubmitResult.Accepted
            },
            onOutcome = { events.add("ok") }
        )

        // Immediate failure advances synchronously without waiting for any retry timer
        assertEquals(listOf("exec-denied", "fail:200", "exec-ok"), events)
        queue.onCallbackCompleted(0)
        assertEquals(listOf("exec-denied", "fail:200", "exec-ok", "ok"), events)
    }

    @Test
    fun timeoutWatchdogFailsWedgedOpAndAdvances() {
        val scheduler = FakeGattScheduler()
        val queue = GattSerialQueue(scheduler)
        var op1Outcome: GattOpOutcome? = null
        var op2Started = false

        queue.enqueue(
            label = "mtu:247",
            timeoutMs = 1_500L,
            execute = { GattSubmitResult.Accepted },
            onOutcome = { op1Outcome = it }
        )
        queue.enqueue(
            label = "discoverServices",
            execute = {
                op2Started = true
                GattSubmitResult.Accepted
            },
            onOutcome = {}
        )

        scheduler.advanceBy(1_499L)
        assertFalse(op2Started)
        scheduler.advanceBy(1L)
        assertTrue(op1Outcome is GattOpOutcome.Failed)
        assertTrue(op2Started)
    }

    @Test
    fun cancelAllClearsActiveAndPendingOps() {
        val scheduler = FakeGattScheduler()
        val queue = GattSerialQueue(scheduler)
        val cancelled = mutableListOf<String>()

        queue.enqueue("op1", execute = { GattSubmitResult.Accepted }) {
            if (it is GattOpOutcome.Cancelled) cancelled.add("op1")
        }
        queue.enqueue("op2", execute = { GattSubmitResult.Accepted }) {
            if (it is GattOpOutcome.Cancelled) cancelled.add("op2")
        }

        queue.cancelAll("gatt 133", markClosed = true)
        assertEquals(listOf("op1", "op2"), cancelled)
        assertFalse(queue.isBusy())
        assertEquals(0, queue.pendingCount())
    }
}
