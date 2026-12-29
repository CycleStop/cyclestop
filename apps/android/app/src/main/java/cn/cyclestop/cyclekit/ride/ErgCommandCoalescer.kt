package cn.cyclestop.cyclekit.ride

import java.util.concurrent.Executor
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference

/**
 * Epoch-tagged pending ERG target power command (P0-A).
 */
data class PendingErg(
    val watts: Int,
    val epoch: Long
)

/**
 * Latest-wins coalescer for ERG target power commands (P0-5 + P0-A).
 *
 * When a user taps +/-10W rapidly, intermediate targets waiting behind an in-flight FTMS
 * control write are overwritten so only the most recent target is dispatched, preventing
 * N * 2.5s command queue pileups.
 *
 * P0-A Epoch Barrier:
 * Every submitted command carries the `controlEpoch` captured at submission time.
 * Calling [invalidateBefore] atomically raises [minAcceptedEpoch] and drops any pending
 * target. Both [submit] and [drainLoop] (right before invoking [onExecute]) reject any
 * command with `epoch < minAcceptedEpoch`, closing the TOCTOU window between dequeue
 * and execution during graceful trainer release.
 */
class ErgCommandCoalescer(
    private val executor: Executor = Executors.newSingleThreadExecutor { r ->
        Thread(r, "cyclekit-erg-coalescer").apply { isDaemon = true }
    },
    private val ownsExecutor: Boolean = true,
    internal val beforeExecuteHook: ((PendingErg) -> Unit)? = null,
    private val onExecute: (Int, Long) -> Unit
) {
    private val pendingTarget = AtomicReference<PendingErg?>(null)
    private val minAcceptedEpoch = AtomicLong(1L)
    private val scheduled = AtomicBoolean(false)
    private val shutdown = AtomicBoolean(false)

    fun currentMinAcceptedEpoch(): Long = minAcceptedEpoch.get()

    fun submit(targetWatts: Int, epoch: Long): Boolean {
        if (shutdown.get()) return false
        if (epoch < minAcceptedEpoch.get()) return false

        var accepted = false
        pendingTarget.updateAndGet { current ->
            if (epoch < minAcceptedEpoch.get()) {
                accepted = false
                current
            } else if (current != null && current.epoch > epoch) {
                accepted = false
                current
            } else {
                accepted = true
                PendingErg(targetWatts, epoch)
            }
        }
        if (!accepted) return false

        // Re-check against concurrent invalidateBefore() after storing
        if (epoch < minAcceptedEpoch.get()) {
            pendingTarget.updateAndGet { current ->
                if (current != null && current.epoch < minAcceptedEpoch.get()) null else current
            }
            return false
        }

        scheduleDrainIfNeeded()
        return true
    }

    fun submit(targetWatts: Int): Boolean = submit(targetWatts, minAcceptedEpoch.get())

    /**
     * Atomically advances [minAcceptedEpoch] to at least [minEpoch] and clears any pending
     * ERG target so pre-release commands can never execute after a release barrier begins.
     */
    fun invalidateBefore(minEpoch: Long): Long {
        val updated = minAcceptedEpoch.updateAndGet { cur -> maxOf(cur, minEpoch) }
        pendingTarget.set(null)
        return updated
    }

    /**
     * Synchronizes [minAcceptedEpoch] upward to match Rust's authoritative control epoch
     * and purges any stale queued command below that epoch.
     */
    fun syncMinEpoch(minEpoch: Long): Long {
        val updated = minAcceptedEpoch.updateAndGet { cur -> maxOf(cur, minEpoch) }
        pendingTarget.updateAndGet { current ->
            if (current != null && current.epoch < updated) null else current
        }
        return updated
    }

    fun clear() {
        pendingTarget.set(null)
    }

    fun shutdown() {
        if (!shutdown.compareAndSet(false, true)) return
        pendingTarget.set(null)
        if (ownsExecutor && executor is ExecutorService) {
            executor.shutdownNow()
        }
    }

    private fun scheduleDrainIfNeeded() {
        if (shutdown.get()) return
        if (scheduled.compareAndSet(false, true)) {
            runCatching {
                executor.execute { drainLoop() }
            }.onFailure {
                scheduled.set(false)
            }
        }
    }

    private fun drainLoop() {
        try {
            while (!shutdown.get()) {
                val next = pendingTarget.getAndSet(null) ?: break
                beforeExecuteHook?.invoke(next)
                if (next.epoch < minAcceptedEpoch.get()) {
                    continue
                }
                runCatching { onExecute(next.watts, next.epoch) }
            }
        } finally {
            scheduled.set(false)
            // Guard against race where submit() stored a value right before scheduled.set(false)
            val remaining = pendingTarget.get()
            if (!shutdown.get() && remaining != null) {
                if (remaining.epoch < minAcceptedEpoch.get()) {
                    pendingTarget.compareAndSet(remaining, null)
                } else {
                    scheduleDrainIfNeeded()
                }
            }
        }
    }
}
