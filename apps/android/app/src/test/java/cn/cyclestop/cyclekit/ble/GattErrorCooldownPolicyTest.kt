package cn.cyclestop.cyclekit.ble

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class GattErrorCooldownPolicyTest {

    @Test
    fun fatalStatusesTriggerDisconnectCloseAnd800msCooldown() {
        val fatalCodes = listOf(133, 8, 19, 22)
        for (status in fatalCodes) {
            val scheduler = FakeGattScheduler()
            val policy = GattErrorCooldownPolicy(
                scheduler = scheduler,
                nowMs = { scheduler.nowMs },
                cooldownMs = 800L
            )
            val steps = mutableListOf<String>()
            val mac = "AA:BB:CC:DD:EE:01"

            val handled = policy.onGattError(
                address = mac,
                status = status,
                disconnectClient = { steps.add("disconnect") },
                closeClient = { steps.add("close") },
                onCooldownElapsed = { ev -> steps.add("cooldown_done:${ev.status}") }
            )

            assertTrue("Status $status must be handled", handled)
            assertEquals(listOf("disconnect", "close"), steps)
            assertEquals(GattErrorCooldownPolicy.State.COOLING_DOWN, policy.stateOf(mac))
            assertFalse(policy.canConnectNow(mac))
            assertEquals(800L, policy.remainingCooldownMs(mac))

            scheduler.advanceBy(799L)
            assertFalse(policy.canConnectNow(mac))
            assertEquals(1L, policy.remainingCooldownMs(mac))
            assertEquals(listOf("disconnect", "close"), steps)

            scheduler.advanceBy(1L)
            assertTrue(policy.canConnectNow(mac))
            assertEquals(GattErrorCooldownPolicy.State.IDLE, policy.stateOf(mac))
            assertEquals(listOf("disconnect", "close", "cooldown_done:$status"), steps)
        }
    }

    @Test
    fun nonFatalStatusDoesNotEnterCooldown() {
        val scheduler = FakeGattScheduler()
        val policy = GattErrorCooldownPolicy(scheduler = scheduler, nowMs = { scheduler.nowMs })
        var called = false

        val handled = policy.onGattError(
            address = "AA:BB:CC:DD:EE:02",
            status = 0,
            disconnectClient = { called = true },
            closeClient = { called = true },
            onCooldownElapsed = { called = true }
        )

        assertFalse(handled)
        assertFalse(called)
        assertTrue(policy.canConnectNow("AA:BB:CC:DD:EE:02"))
    }
}
