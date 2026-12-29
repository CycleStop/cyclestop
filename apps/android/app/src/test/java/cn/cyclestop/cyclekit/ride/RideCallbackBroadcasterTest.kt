package cn.cyclestop.cyclekit.ride

import org.junit.Assert.assertEquals
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

class RideCallbackBroadcasterTest {

    /**
     * Mimics Android RemoteCallbackList's strict non-reentrant beginBroadcast()/finishBroadcast()
     * invariant: any overlapping call throws IllegalStateException immediately.
     */
    private class StrictOverlapDetectingRegistry<T> : RideCallbackRegistry<T> {
        private val items = mutableListOf<T>()
        private val activeBroadcast = AtomicBoolean(false)
        val overlapViolations = AtomicInteger(0)
        val beginCount = AtomicInteger(0)
        val finishCount = AtomicInteger(0)

        override fun register(callback: T): Boolean {
            items.add(callback)
            return true
        }

        override fun unregister(callback: T): Boolean = items.remove(callback)

        override fun beginBroadcast(): Int {
            if (!activeBroadcast.compareAndSet(false, true)) {
                overlapViolations.incrementAndGet()
                throw IllegalStateException("beginBroadcast() called while already in a broadcast")
            }
            beginCount.incrementAndGet()
            return items.size
        }

        override fun getBroadcastItem(index: Int): T = items[index]

        override fun finishBroadcast() {
            if (!activeBroadcast.compareAndSet(true, false)) {
                throw IllegalStateException("finishBroadcast() called without beginBroadcast()")
            }
            finishCount.incrementAndGet()
        }

        override fun kill() {
            items.clear()
        }
    }

    @Test
    fun concurrentMultiThreadBroadcastsNeverOverlapBeginBroadcastAndDeliverAllMessages() {
        val registry = StrictOverlapDetectingRegistry<(Int) -> Unit>()
        val broadcaster = RideCallbackBroadcaster(registry)

        val totalThreads = 8
        val perThread = 500
        val expectedTotal = totalThreads * perThread

        val deliveredHealthy = AtomicInteger(0)
        val doneLatch = CountDownLatch(expectedTotal)

        // Register one throwing listener and one healthy listener
        broadcaster.register({ _ -> throw RuntimeException("dead binder simulated") })
        broadcaster.register({ _ ->
            deliveredHealthy.incrementAndGet()
            doneLatch.countDown()
        })

        val startGate = CountDownLatch(1)
        val workers = Executors.newFixedThreadPool(totalThreads)
        for (t in 0 until totalThreads) {
            workers.execute {
                startGate.await()
                for (i in 0 until perThread) {
                    val seq = t * perThread + i
                    broadcaster.broadcast { listener -> listener(seq) }
                }
            }
        }
        startGate.countDown()

        val completed = doneLatch.await(15, TimeUnit.SECONDS)
        workers.shutdownNow()
        broadcaster.shutdown()

        assertEquals("All 4000 broadcasts must complete within timeout", true, completed)
        assertEquals(0, registry.overlapViolations.get())
        assertEquals(expectedTotal, deliveredHealthy.get())
        assertEquals(expectedTotal, registry.beginCount.get())
        assertEquals(expectedTotal, registry.finishCount.get())
    }
}
