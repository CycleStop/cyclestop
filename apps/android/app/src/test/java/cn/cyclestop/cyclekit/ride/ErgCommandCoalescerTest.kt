package cn.cyclestop.cyclekit.ride

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

class ErgCommandCoalescerTest {

    @Test
    fun rapidBurstCoalescesToLatestTargetWithoutExecutingIntermediateValues() {
        val firstStarted = CountDownLatch(1)
        val releaseFirst = CountDownLatch(1)
        val finalExecuted = CountDownLatch(1)
        val executed = Collections.synchronizedList(mutableListOf<Int>())

        val coalescer = ErgCommandCoalescer { watts, _ ->
            executed.add(watts)
            if (watts == 100) {
                firstStarted.countDown()
                releaseFirst.await(5, TimeUnit.SECONDS)
            } else if (watts == 250) {
                finalExecuted.countDown()
            }
        }

        try {
            // First command starts executing immediately and simulates a 2.5s FTMS write
            assertTrue(coalescer.submit(100, epoch = 1L))
            assertTrue(firstStarted.await(3, TimeUnit.SECONDS))

            // Rapidly tap +10W 15 times while 100W is still in-flight
            for (w in 110..250 step 10) {
                assertTrue(coalescer.submit(w, epoch = 1L))
            }

            // Release the in-flight 100W command
            releaseFirst.countDown()

            assertTrue(finalExecuted.await(3, TimeUnit.SECONDS))
            // Only 100 (in-flight) and 250 (latest-wins) should have executed
            assertEquals(listOf(100, 250), executed)
        } finally {
            coalescer.shutdown()
        }
    }

    @Test
    fun clearDropsPendingTargetSoReleasePreemptsQueuedErgWrite() {
        val firstStarted = CountDownLatch(1)
        val releaseFirst = CountDownLatch(1)
        val executed = Collections.synchronizedList(mutableListOf<Int>())

        val coalescer = ErgCommandCoalescer { watts, _ ->
            executed.add(watts)
            if (watts == 150) {
                firstStarted.countDown()
                releaseFirst.await(5, TimeUnit.SECONDS)
            }
        }

        try {
            assertTrue(coalescer.submit(150, epoch = 1L))
            assertTrue(firstStarted.await(3, TimeUnit.SECONDS))

            assertTrue(coalescer.submit(220, epoch = 1L))
            assertTrue(coalescer.submit(240, epoch = 1L))
            // High-priority release preempts queued ERG target
            coalescer.clear()

            releaseFirst.countDown()
            Thread.sleep(100L)

            assertEquals(listOf(150), executed)
        } finally {
            coalescer.shutdown()
        }
    }

    @Test
    fun deterministicTwoThreadRaceBlocksDequeuedStaleErgAfterInvalidateBefore() {
        val dequeuedStaleErg = CountDownLatch(1)
        val allowDrainToResume = CountDownLatch(1)
        val postReleaseErgExecuted = CountDownLatch(1)
        val executedWrites = Collections.synchronizedList(mutableListOf<Pair<Int, Long>>())
        val releaseCompleted = AtomicBoolean(false)
        val trainerActiveTargetWatts = AtomicInteger(0)

        val coalescer = ErgCommandCoalescer(
            beforeExecuteHook = { pending ->
                if (pending.watts == 250 && pending.epoch == 1L) {
                    // Pause drainLoop deterministically right after dequeuing SetErg(250W, epoch=1)
                    // and right before the epoch re-check + executeErgTargetWatts().
                    dequeuedStaleErg.countDown()
                    assertTrue(allowDrainToResume.await(5, TimeUnit.SECONDS))
                }
            },
            onExecute = { watts, epoch ->
                executedWrites.add(watts to epoch)
                trainerActiveTargetWatts.set(watts)
                if (watts == 180 && epoch == 2L) {
                    postReleaseErgExecuted.countDown()
                }
            }
        )

        try {
            // Thread 1 (coalescer drain thread) dequeues SetErg(250W, epoch=1) and blocks at latch
            assertTrue(coalescer.submit(250, epoch = 1L))
            assertTrue(dequeuedStaleErg.await(3, TimeUnit.SECONDS))

            // Thread 2 executes release barrier invalidateBefore(2) + simulated trainer release
            val releaseThread = Thread {
                val updatedEpoch = coalescer.invalidateBefore(2L)
                assertEquals(2L, updatedEpoch)
                // Simulated release resets trainer target to 0W
                trainerActiveTargetWatts.set(0)
                releaseCompleted.set(true)
            }
            releaseThread.start()
            releaseThread.join(3_000L)
            assertTrue(releaseCompleted.get())

            // Submitting another stale epoch=1 command is immediately rejected
            assertFalse(coalescer.submit(300, epoch = 1L))

            // Unblock the paused drain thread — it MUST drop the already-dequeued (250W, epoch=1)
            allowDrainToResume.countDown()

            // Submit a new post-release epoch=2 command to verify drain thread finished and resumed cleanly
            assertTrue(coalescer.submit(180, epoch = 2L))
            assertTrue(postReleaseErgExecuted.await(3, TimeUnit.SECONDS))

            // Stale 250W (epoch=1) was NEVER written; only the post-release 180W (epoch=2) executed
            assertEquals(listOf(180 to 2L), executedWrites)
            assertEquals(180, trainerActiveTargetWatts.get())
        } finally {
            coalescer.shutdown()
        }
    }

    @Test
    fun syncMinEpochAdvancesFloorAndRejectsStaleSubmissions() {
        val executed = Collections.synchronizedList(mutableListOf<Pair<Int, Long>>())
        val done = CountDownLatch(1)
        val coalescer = ErgCommandCoalescer { watts, epoch ->
            executed.add(watts to epoch)
            done.countDown()
        }

        try {
            assertEquals(5L, coalescer.syncMinEpoch(5L))
            assertEquals(5L, coalescer.currentMinAcceptedEpoch())
            assertFalse(coalescer.submit(200, epoch = 4L))
            assertTrue(coalescer.submit(210, epoch = 5L))
            assertTrue(done.await(3, TimeUnit.SECONDS))
            assertEquals(listOf(210 to 5L), executed)
        } finally {
            coalescer.shutdown()
        }
    }
}
