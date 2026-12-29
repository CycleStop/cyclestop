package cn.cyclestop.cyclekit.ble

/**
 * Pure-Kotlin state machine governing Android GATT fatal error recovery
 * for status codes 133, 8, 19, and 22.
 *
 * Contract:
 * 1. Immediately invoke disconnect() then close() to release Android's scarce client_if slot.
 * 2. Enforce an 800ms cooldown before signaling the reconnect orchestrator / Rust layer.
 * 3. Reject premature reconnect attempts while inside the cooldown window.
 */
class GattErrorCooldownPolicy(
    private val scheduler: GattQueueScheduler,
    private val nowMs: () -> Long = { System.currentTimeMillis() },
    private val cooldownMs: Long = BleUuidConstants.GATT_ERROR_COOLDOWN_MS
) {
    enum class State {
        IDLE,
        COOLING_DOWN
    }

    data class CooldownEvent(
        val address: String,
        val status: Int,
        val cooldownMs: Long,
        val readyAtMs: Long
    )

    private val lock = Any()
    private val states = mutableMapOf<String, State>()
    private val readyAtByAddress = mutableMapOf<String, Long>()
    private val pendingTokens = mutableMapOf<String, CancellableToken>()

    fun isFatalCooldownStatus(status: Int): Boolean =
        status in BleUuidConstants.FATAL_COOLDOWN_GATT_STATUSES

    fun stateOf(address: String): State = synchronized(lock) {
        states[address] ?: State.IDLE
    }

    fun remainingCooldownMs(address: String): Long = synchronized(lock) {
        val readyAt = readyAtByAddress[address] ?: return 0L
        (readyAt - nowMs()).coerceAtLeast(0L)
    }

    fun canConnectNow(address: String): Boolean = synchronized(lock) {
        val readyAt = readyAtByAddress[address] ?: return true
        nowMs() >= readyAt && states[address] != State.COOLING_DOWN
    }

    /**
     * Handles a GATT connection state error.
     * Returns true if the status matched {133, 8, 19, 22} and triggered immediate release + cooldown.
     */
    fun onGattError(
        address: String,
        status: Int,
        disconnectClient: () -> Unit,
        closeClient: () -> Unit,
        onCooldownElapsed: (CooldownEvent) -> Unit
    ): Boolean {
        if (!isFatalCooldownStatus(status)) {
            return false
        }

        val event: CooldownEvent
        synchronized(lock) {
            pendingTokens.remove(address)?.cancel()
            val readyAt = nowMs() + cooldownMs
            states[address] = State.COOLING_DOWN
            readyAtByAddress[address] = readyAt
            event = CooldownEvent(
                address = address,
                status = status,
                cooldownMs = cooldownMs,
                readyAtMs = readyAt
            )
        }

        // Release client_if immediately in strict disconnect() -> close() order
        runCatching { disconnectClient() }
        runCatching { closeClient() }

        val token = scheduler.postDelayed(cooldownMs) {
            synchronized(lock) {
                pendingTokens.remove(address)
                states[address] = State.IDLE
                readyAtByAddress.remove(address)
            }
            onCooldownElapsed(event)
        }

        synchronized(lock) {
            if (states[address] == State.COOLING_DOWN) {
                pendingTokens[address] = token
            } else {
                token.cancel()
            }
        }
        return true
    }

    fun reset(address: String? = null) {
        synchronized(lock) {
            if (address == null) {
                pendingTokens.values.forEach { it.cancel() }
                pendingTokens.clear()
                states.clear()
                readyAtByAddress.clear()
            } else {
                pendingTokens.remove(address)?.cancel()
                states.remove(address)
                readyAtByAddress.remove(address)
            }
        }
    }
}
