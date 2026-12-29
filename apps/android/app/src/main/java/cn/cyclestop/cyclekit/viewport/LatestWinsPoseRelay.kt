package cn.cyclestop.cyclekit.viewport

/**
 * Latest-wins 20Hz pose frame coalescer for WebMessagePort delivery.
 * Ensures bursts of telemetry never build up stale frames in the WebView IPC channel.
 */
class LatestWinsPoseRelay(
    private val minIntervalMs: Long = 50L,
    private val nowMs: () -> Long = { System.currentTimeMillis() },
    private val emit: (CycleKit3dPoseFrame) -> Unit
) {
    private val lock = Any()
    private var lastEmitMs: Long = -minIntervalMs
    private var pendingLatest: CycleKit3dPoseFrame? = null
    private var emittedCount: Long = 0L
    private var coalescedCount: Long = 0L

    /**
     * Offers a new pose frame. If minIntervalMs has elapsed, emits immediately; otherwise
     * overwrites the single latest-wins slot (counting coalesced frames).
     */
    fun offer(frame: CycleKit3dPoseFrame): Boolean {
        val toEmit: CycleKit3dPoseFrame?
        synchronized(lock) {
            val now = nowMs()
            if (now - lastEmitMs >= minIntervalMs) {
                lastEmitMs = now
                if (pendingLatest != null) {
                    coalescedCount++
                    pendingLatest = null
                }
                emittedCount++
                toEmit = frame
            } else {
                if (pendingLatest != null) {
                    coalescedCount++
                }
                pendingLatest = frame
                toEmit = null
            }
        }
        if (toEmit != null) {
            emit(toEmit)
            return true
        }
        return false
    }

    /**
     * Flushes the latest pending frame if the 50ms pacing window has elapsed.
     */
    fun flushIfReady(): Boolean {
        val toEmit: CycleKit3dPoseFrame?
        synchronized(lock) {
            val pending = pendingLatest ?: return false
            val now = nowMs()
            if (now - lastEmitMs < minIntervalMs) return false
            lastEmitMs = now
            pendingLatest = null
            emittedCount++
            toEmit = pending
        }
        if (toEmit != null) {
            emit(toEmit)
            return true
        }
        return false
    }

    /** Deadline belongs to the last emission. A newer pending pose must not postpone it. */
    internal fun pendingDelayMs(): Long? = synchronized(lock) {
        if (pendingLatest == null) null else (minIntervalMs - (nowMs() - lastEmitMs)).coerceAtLeast(0L)
    }

    fun emittedFrames(): Long = synchronized(lock) { emittedCount }
    fun coalescedFrames(): Long = synchronized(lock) { coalescedCount }
}
