package org.cyclestop.rigsim.ble

/**
 * Bounded FIFO notification/indication backpressure queue with serial `onNotificationSent`
 * pacing for Android `BluetoothGattServer`.
 *
 * Pure JVM (zero Android framework imports) so caps, serial pacing, subscription filtering,
 * and unsubscribe head-change pruning are fully unit-tested offline.
 */
data class QueuedBleNotification(
    val characteristicUuid: String,
    val payload: ByteArray,
    val confirmIndication: Boolean,
    val isControlCritical: Boolean,
    val targetCentralIds: List<String>?,
    val logLabel: String,
)

data class PendingBleDispatch(
    val deviceId: String,
    val characteristicUuid: String,
    val payload: ByteArray,
    val confirmIndication: Boolean,
    val isControlCritical: Boolean,
    val logLabel: String,
    val retryCount: Int = 0,
)

data class BackpressureEnqueueResult(
    val droppedOldestCritical: QueuedBleNotification? = null,
    val droppedOldestNonCritical: QueuedBleNotification? = null,
)

data class BackpressurePruneResult(
    val removedEntries: Int,
    val prunedTargets: Int,
    val headChanged: Boolean,
)

class AndroidBackpressureQueue(
    val maxNonCriticalDepth: Int = DEFAULT_MAX_NON_CRITICAL_DEPTH,
    val maxCriticalDepth: Int = DEFAULT_MAX_CRITICAL_DEPTH,
) {
    companion object {
        const val DEFAULT_MAX_NON_CRITICAL_DEPTH: Int = 16
        const val DEFAULT_MAX_CRITICAL_DEPTH: Int = 64
        const val DEFAULT_MAX_CRITICAL_RETRIES: Int = 3

        /**
         * Returns true only when `centralId` is actively subscribed to `0x2AD9` Control Point.
         */
        fun shouldEnqueueControlPointIndication(
            centralId: String,
            subscribedCentrals: Set<String>,
        ): Boolean = subscribedCentrals.contains(centralId)
    }

    private val items: ArrayDeque<QueuedBleNotification> = ArrayDeque()
    private val activeFanout: ArrayDeque<PendingBleDispatch> = ArrayDeque()
    private var inFlight: PendingBleDispatch? = null

    val size: Int
        get() = items.size

    fun isEmpty(): Boolean = items.isEmpty()

    fun isInFlight(): Boolean = inFlight != null

    fun currentInFlight(): PendingBleDispatch? = inFlight

    fun peek(): QueuedBleNotification? = items.firstOrNull()

    fun clear() {
        items.clear()
        activeFanout.clear()
        inFlight = null
    }

    /**
     * Enqueues a notification/indication, enforcing separate depth limits for control-critical
     * frames (64) and non-critical telemetry frames (16).
     */
    fun enqueue(item: QueuedBleNotification): BackpressureEnqueueResult {
        val normalized = item.copy(
            characteristicUuid = AndroidGattSpecPlanner.shortUuid(item.characteristicUuid),
            payload = item.payload.copyOf(),
        )
        var droppedCritical: QueuedBleNotification? = null
        var droppedNonCritical: QueuedBleNotification? = null

        if (normalized.isControlCritical) {
            val count = items.count { it.isControlCritical }
            if (count >= maxCriticalDepth) {
                val idx = items.indexOfFirst { it.isControlCritical }
                if (idx >= 0) {
                    droppedCritical = items.removeAt(idx)
                }
            }
        } else {
            val count = items.count { !it.isControlCritical }
            if (count >= maxNonCriticalDepth) {
                val idx = items.indexOfFirst { !it.isControlCritical }
                if (idx >= 0) {
                    droppedNonCritical = items.removeAt(idx)
                }
            }
        }

        items.addLast(normalized)
        return BackpressureEnqueueResult(
            droppedOldestCritical = droppedCritical,
            droppedOldestNonCritical = droppedNonCritical,
        )
    }

    /**
     * Returns the next single-device dispatch when no GATT notification/indication is currently
     * in flight. Callers MUST invoke [onNotificationSent] when Android fires `onNotificationSent`
     * (or [markSendFailedImmediately] if `notifyCharacteristicChanged` synchronously fails).
     */
    fun pollNextForSend(subscribersForChar: (String) -> Set<String>): PendingBleDispatch? {
        if (inFlight != null) {
            return null
        }

        if (activeFanout.isNotEmpty()) {
            val next = activeFanout.removeFirst()
            inFlight = next
            return next
        }

        while (items.isNotEmpty()) {
            val nextItem = items.removeFirst()
            val subscribed = subscribersForChar(nextItem.characteristicUuid)
            val targets = if (nextItem.targetCentralIds != null) {
                nextItem.targetCentralIds.filter { subscribed.contains(it) }.distinct()
            } else {
                subscribed.sorted()
            }

            if (targets.isEmpty()) {
                continue
            }

            val dispatches = targets.map { deviceId ->
                PendingBleDispatch(
                    deviceId = deviceId,
                    characteristicUuid = nextItem.characteristicUuid,
                    payload = nextItem.payload.copyOf(),
                    confirmIndication = nextItem.confirmIndication,
                    isControlCritical = nextItem.isControlCritical,
                    logLabel = nextItem.logLabel,
                )
            }

            val first = dispatches.first()
            for (i in 1 until dispatches.size) {
                activeFanout.addLast(dispatches[i])
            }
            inFlight = first
            return first
        }

        return null
    }

    /**
     * Clears the serial in-flight gate when `BluetoothGattServerCallback.onNotificationSent` arrives.
     */
    fun onNotificationSent(deviceId: String? = null) {
        val current = inFlight ?: return
        if (deviceId == null || current.deviceId == deviceId) {
            inFlight = null
        }
    }

    /**
     * Clears the in-flight slot if `notifyCharacteristicChanged` failed synchronously and therefore
     * will not invoke `onNotificationSent`.
     */
    fun markSendFailedImmediately() {
        inFlight = null
    }

    /**
     * Handles an immediate `notifyCharacteristicChanged` failure (such as transient
     * `ERROR_GATT_WRITE_REQUEST_BUSY` on Android 13+).
     *
     * Clears `inFlight`. When `dispatch.isControlCritical` and `dispatch.retryCount < maxRetries`,
     * re-inserts the dispatch at the front of `activeFanout` with `retryCount + 1` and returns
     * `true` so the caller can schedule a short delayed retry. Otherwise drops the frame cleanly
     * and returns `false`.
     */
    fun requeueFailedCriticalOrDrop(
        dispatch: PendingBleDispatch,
        maxRetries: Int = DEFAULT_MAX_CRITICAL_RETRIES,
    ): Boolean {
        inFlight = null
        if (dispatch.isControlCritical && dispatch.retryCount < maxRetries) {
            activeFanout.addFirst(dispatch.copy(retryCount = dispatch.retryCount + 1))
            return true
        }
        return false
    }

    /**
     * Releases an in-flight slot and any pending fan-out entries for a disconnected central so
     * disconnect never wedges the serial queue.
     */
    fun onDeviceDisconnected(deviceId: String) {
        if (inFlight?.deviceId == deviceId) {
            inFlight = null
        }
        activeFanout.removeAll { it.deviceId == deviceId }
    }

    /**
     * Prunes entries or targets matching an unsubscribed central for `characteristicUuid`.
     * Reports `headChanged = true` when queue index 0 was dropped or had targets removed.
     */
    fun pruneUnsubscribed(
        characteristicUuid: String,
        centralId: String,
        remainingSubscribers: Int,
    ): BackpressurePruneResult {
        val normalized = AndroidGattSpecPlanner.shortUuid(characteristicUuid)

        activeFanout.removeAll {
            it.characteristicUuid == normalized && it.deviceId == centralId
        }

        var removedEntries = 0
        var prunedTargets = 0
        var headChanged = false

        val oldItems = items.toList()
        items.clear()

        for ((index, item) in oldItems.withIndex()) {
            if (item.characteristicUuid != normalized) {
                items.addLast(item)
                continue
            }

            val targets = item.targetCentralIds
            if (targets != null) {
                val kept = targets.filter { it != centralId }
                val removedHere = targets.size - kept.size
                prunedTargets += removedHere
                if (kept.isEmpty()) {
                    removedEntries += 1
                    if (index == 0) headChanged = true
                    continue
                }
                if (removedHere > 0 && index == 0) {
                    headChanged = true
                }
                items.addLast(item.copy(targetCentralIds = kept))
            } else if (remainingSubscribers <= 0) {
                removedEntries += 1
                if (index == 0) headChanged = true
            } else {
                items.addLast(item)
            }
        }

        return BackpressurePruneResult(
            removedEntries = removedEntries,
            prunedTargets = prunedTargets,
            headChanged = headChanged,
        )
    }
}
