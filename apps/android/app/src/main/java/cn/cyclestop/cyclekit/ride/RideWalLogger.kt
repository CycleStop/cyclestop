package cn.cyclestop.cyclekit.ride

import cn.cyclestop.cyclekit.Distribution

import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.nio.charset.StandardCharsets

/**
 * Manages 1Hz NDJSON WAL persistence under filesDir/${Distribution.DATA}/recordings/
 * and microsecond-precision tick + f2fs fsync latency tracking (p50/p95/p99/max).
 */
class RideWalLogger(
    private val cyclekitDataDir: File,
    private val maxLatencySamples: Int = 600
) {
    private val lock = Any()
    private val tickLatenciesUs = LongArray(maxLatencySamples)
    private var tickWriteIndex = 0
    private var tickTotalSamples = 0L

    private var lastWalFsyncUs = 0L
    private var maxWalFsyncUs = 0L
    private var activeWalFile: File? = null

    fun ensureDirectories() {
        File(cyclekitDataDir, "recordings").mkdirs()
        File(cyclekitDataDir, "logs").mkdirs()
    }

    fun startNewSessionWal(sessionId: String): File {
        ensureDirectories()
        val file = File(File(cyclekitDataDir, "recordings"), "$sessionId.wal.ndjson")
        synchronized(lock) {
            activeWalFile = file
        }
        return file
    }

    fun appendWalRecord(recordJson: JSONObject, syncToDisk: Boolean = true): Long {
        val file = synchronized(lock) {
            activeWalFile ?: startNewSessionWal("m0-session-${System.currentTimeMillis()}")
        }
        val startNs = System.nanoTime()
        runCatching {
            file.parentFile?.mkdirs()
            FileOutputStream(file, true).use { fos ->
                fos.write((recordJson.toString() + "\n").toByteArray(StandardCharsets.UTF_8))
                fos.flush()
                if (syncToDisk) {
                    fos.fd.sync()
                }
            }
        }
        val elapsedUs = ((System.nanoTime() - startNs) / 1_000L).coerceAtLeast(0L)
        synchronized(lock) {
            lastWalFsyncUs = elapsedUs
            if (elapsedUs > maxWalFsyncUs) {
                maxWalFsyncUs = elapsedUs
            }
        }
        return elapsedUs
    }

    fun recordTickDurationUs(durationUs: Long) {
        synchronized(lock) {
            tickLatenciesUs[tickWriteIndex] = durationUs.coerceAtLeast(0L)
            tickWriteIndex = (tickWriteIndex + 1) % maxLatencySamples
            tickTotalSamples++
        }
    }

    fun snapshotMetrics(): NativeTickMetrics {
        synchronized(lock) {
            val count = tickTotalSamples.coerceAtMost(maxLatencySamples.toLong()).toInt()
            if (count == 0) {
                return NativeTickMetrics(
                    sampleCount = 0L,
                    lastWalFsyncUs = lastWalFsyncUs,
                    maxWalFsyncUs = maxWalFsyncUs
                )
            }
            val copy = tickLatenciesUs.copyOf(count)
            copy.sort()
            return NativeTickMetrics(
                sampleCount = tickTotalSamples,
                p50Us = percentile(copy, 0.50),
                p95Us = percentile(copy, 0.95),
                p99Us = percentile(copy, 0.99),
                maxUs = copy[count - 1],
                lastWalFsyncUs = lastWalFsyncUs,
                maxWalFsyncUs = maxWalFsyncUs
            )
        }
    }

    private fun percentile(sorted: LongArray, p: Double): Long {
        if (sorted.isEmpty()) return 0L
        val idx = ((sorted.size - 1) * p).toInt().coerceIn(0, sorted.lastIndex)
        return sorted[idx]
    }
}
