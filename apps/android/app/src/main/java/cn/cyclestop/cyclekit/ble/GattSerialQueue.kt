package cn.cyclestop.cyclekit.ble

import java.util.ArrayDeque

/**
 * Unified result returned when submitting a GATT operation to the underlying Android API
 * (abstracting API >= 33 Int status codes and API < 33 Boolean return values).
 */
sealed class GattSubmitResult {
    /** Operation accepted by Android BLE stack; wait for async BluetoothGattCallback. */
    data object Accepted : GattSubmitResult()

    /**
     * API >= 33 BluetoothStatusCodes.ERROR_GATT_WRITE_REQUEST_BUSY (201).
     * Queue should back off and retry up to maxBusyRetries before failing.
     */
    data class Busy(val statusCode: Int = BleUuidConstants.STATUS_CODE_ERROR_GATT_WRITE_REQUEST_BUSY) :
        GattSubmitResult()

    /** Non-retryable synchronous failure from Android BLE stack. */
    data class ImmediateFailure(val statusCode: Int, val reason: String) : GattSubmitResult()
}

/**
 * Helper converting Android API >= 33 Int return codes and API < 33 Boolean return values
 * into [GattSubmitResult].
 */
object GattStatusCodeMapper {
    fun fromApi33Result(statusCode: Int, opLabel: String): GattSubmitResult = when (statusCode) {
        BleUuidConstants.STATUS_CODE_SUCCESS -> GattSubmitResult.Accepted
        BleUuidConstants.STATUS_CODE_ERROR_GATT_WRITE_REQUEST_BUSY -> GattSubmitResult.Busy(statusCode)
        else -> GattSubmitResult.ImmediateFailure(
            statusCode = statusCode,
            reason = "$opLabel failed synchronously with BluetoothStatusCode=$statusCode"
        )
    }

    fun fromLegacyBoolean(accepted: Boolean, opLabel: String): GattSubmitResult = if (accepted) {
        GattSubmitResult.Accepted
    } else {
        GattSubmitResult.ImmediateFailure(
            statusCode = -1,
            reason = "$opLabel returned false on legacy GATT API (<33)"
        )
    }
}

/**
 * Outcome delivered to an enqueued operation when completed or failed.
 */
sealed class GattOpOutcome {
    data class Completed(val status: Int, val payload: ByteArray? = null) : GattOpOutcome()
    data class Failed(val statusCode: Int, val reason: String, val attempts: Int) : GattOpOutcome()
    data class Cancelled(val reason: String) : GattOpOutcome()
}

/**
 * Scheduler abstraction so [GattSerialQueue] runs on Android HandlerThread in production
 * and deterministic virtual clocks in pure JVM unit tests.
 */
interface GattQueueScheduler {
    fun postDelayed(delayMs: Long, runnable: Runnable): CancellableToken
}

interface CancellableToken {
    fun cancel()
}

data class GattQueuedOp(
    val id: Long,
    val label: String,
    val timeoutMs: Long = BleUuidConstants.DEFAULT_OP_TIMEOUT_MS,
    val execute: () -> GattSubmitResult,
    val onOutcome: (GattOpOutcome) -> Unit
)

/**
 * Strict single-flight serial GATT operation queue.
 *
 * Invariants:
 * 1. At most ONE GATT operation is in-flight at any moment.
 * 2. API >= 33 ERROR_GATT_WRITE_REQUEST_BUSY triggers bounded backoff retry without leaking concurrency.
 * 3. Synchronous non-busy failures immediately complete the active op and advance to the next queued op.
 * 4. Every in-flight op has a bounded watchdog timeout to avoid permanent queue wedging.
 * 5. All methods are synchronized so callers may enqueue from any thread while callbacks run on HandlerThread.
 */
class GattSerialQueue(
    private val scheduler: GattQueueScheduler,
    private val maxBusyRetries: Int = 4,
    private val busyBackoffBaseMs: Long = 40L
) {
    private val lock = Any()
    private val pending = ArrayDeque<GattQueuedOp>()
    private var nextOpId: Long = 1L
    private var activeOp: GattQueuedOp? = null
    private var activeAttempts: Int = 0
    private var activeTimeoutToken: CancellableToken? = null
    private var activeRetryToken: CancellableToken? = null
    private var closed: Boolean = false

    fun enqueue(
        label: String,
        timeoutMs: Long = BleUuidConstants.DEFAULT_OP_TIMEOUT_MS,
        execute: () -> GattSubmitResult,
        onOutcome: (GattOpOutcome) -> Unit
    ): Long {
        val op: GattQueuedOp
        val shouldStart: Boolean
        synchronized(lock) {
            if (closed) {
                onOutcome(GattOpOutcome.Cancelled("GATT queue is closed"))
                return -1L
            }
            op = GattQueuedOp(
                id = nextOpId++,
                label = label,
                timeoutMs = timeoutMs,
                execute = execute,
                onOutcome = onOutcome
            )
            pending.addLast(op)
            shouldStart = (activeOp == null)
        }
        if (shouldStart) {
            drainNext()
        }
        return op.id
    }

    /**
     * Signals that the Android BluetoothGattCallback for the currently active operation arrived.
     */
    fun onCallbackCompleted(status: Int, payload: ByteArray? = null, expectedLabelPrefix: String? = null): Boolean {
        val completed: GattQueuedOp?
        synchronized(lock) {
            val current = activeOp ?: return false
            if (expectedLabelPrefix != null && !current.label.startsWith(expectedLabelPrefix)) {
                return false
            }
            clearTimersLocked()
            activeOp = null
            activeAttempts = 0
            completed = current
        }
        completed?.onOutcome(GattOpOutcome.Completed(status, payload?.copyOf()))
        drainNext()
        return true
    }

    /**
     * Cancels the currently active operation and all queued operations (e.g., on disconnect / status 133).
     */
    fun cancelAll(reason: String, markClosed: Boolean = false) {
        val cancelled = mutableListOf<GattQueuedOp>()
        synchronized(lock) {
            if (markClosed) {
                closed = true
            }
            clearTimersLocked()
            activeOp?.let { cancelled.add(it) }
            activeOp = null
            activeAttempts = 0
            while (pending.isNotEmpty()) {
                cancelled.add(pending.removeFirst())
            }
        }
        for (op in cancelled) {
            op.onOutcome(GattOpOutcome.Cancelled(reason))
        }
    }

    fun isBusy(): Boolean = synchronized(lock) { activeOp != null }

    fun pendingCount(): Int = synchronized(lock) { pending.size }

    fun activeOpLabel(): String? = synchronized(lock) { activeOp?.label }

    private fun drainNext() {
        while (true) {
            val op: GattQueuedOp
            val attemptNumber: Int
            synchronized(lock) {
                if (closed || activeOp != null) return
                val next = pending.pollFirst() ?: return
                activeOp = next
                activeAttempts = 1
                op = next
                attemptNumber = activeAttempts
            }
            if (!submitActive(op, attemptNumber)) {
                // Failed synchronously; loop to immediately drain the next op
                continue
            }
            return
        }
    }

    /**
     * Returns true if the active op remains in-flight (accepted or scheduled for retry),
     * or false if it failed synchronously and has already been cleared.
     */
    private fun submitActive(op: GattQueuedOp, attemptNumber: Int): Boolean {
        val result = try {
            op.execute()
        } catch (t: Throwable) {
            GattSubmitResult.ImmediateFailure(-2, "Exception executing ${op.label}: ${t.message}")
        }

        when (result) {
            is GattSubmitResult.Accepted -> {
                synchronized(lock) {
                    if (activeOp?.id != op.id) return true
                    activeTimeoutToken?.cancel()
                    activeTimeoutToken = scheduler.postDelayed(op.timeoutMs) {
                        handleTimeout(op.id)
                    }
                }
                return true
            }

            is GattSubmitResult.Busy -> {
                val retryExceeded: Boolean
                val delayMs: Long
                synchronized(lock) {
                    if (activeOp?.id != op.id) return true
                    if (attemptNumber > maxBusyRetries) {
                        clearTimersLocked()
                        activeOp = null
                        activeAttempts = 0
                        retryExceeded = true
                        delayMs = 0L
                    } else {
                        retryExceeded = false
                        // Exponential backoff capped cleanly
                        val factor = 1L shl (attemptNumber - 1).coerceAtMost(4)
                        delayMs = busyBackoffBaseMs * factor
                        val nextAttempt = attemptNumber + 1
                        activeAttempts = nextAttempt
                        activeRetryToken?.cancel()
                        activeRetryToken = scheduler.postDelayed(delayMs) {
                            retryBusyOp(op.id, nextAttempt)
                        }
                    }
                }
                if (retryExceeded) {
                    op.onOutcome(
                        GattOpOutcome.Failed(
                            statusCode = result.statusCode,
                            reason = "${op.label} exceeded BUSY retry limit ($maxBusyRetries)",
                            attempts = attemptNumber
                        )
                    )
                    return false
                }
                return true
            }

            is GattSubmitResult.ImmediateFailure -> {
                val cleared: Boolean
                synchronized(lock) {
                    if (activeOp?.id == op.id) {
                        clearTimersLocked()
                        activeOp = null
                        activeAttempts = 0
                        cleared = true
                    } else {
                        cleared = false
                    }
                }
                if (cleared) {
                    op.onOutcome(
                        GattOpOutcome.Failed(
                            statusCode = result.statusCode,
                            reason = result.reason,
                            attempts = attemptNumber
                        )
                    )
                }
                return false
            }
        }
    }

    private fun retryBusyOp(opId: Long, attemptNumber: Int) {
        val op = synchronized(lock) {
            val current = activeOp
            if (closed || current == null || current.id != opId) return
            activeRetryToken = null
            current
        }
        if (!submitActive(op, attemptNumber)) {
            drainNext()
        }
    }

    private fun handleTimeout(opId: Long) {
        val timedOut: GattQueuedOp?
        val attempts: Int
        synchronized(lock) {
            val current = activeOp
            if (current == null || current.id != opId) return
            clearTimersLocked()
            activeOp = null
            attempts = activeAttempts
            activeAttempts = 0
            timedOut = current
        }
        timedOut?.onOutcome(
            GattOpOutcome.Failed(
                statusCode = -3,
                reason = "${timedOut.label} timed out after ${timedOut.timeoutMs}ms",
                attempts = attempts
            )
        )
        drainNext()
    }

    private fun clearTimersLocked() {
        activeTimeoutToken?.cancel()
        activeTimeoutToken = null
        activeRetryToken?.cancel()
        activeRetryToken = null
    }
}
