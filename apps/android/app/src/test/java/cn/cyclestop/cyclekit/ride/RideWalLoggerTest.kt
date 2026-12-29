package cn.cyclestop.cyclekit.ride

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.file.Files

class RideWalLoggerTest {

    @Test
    fun persistsWalNdjsonAndComputesTickPercentiles() {
        val tempDir = Files.createTempDirectory("cyclekit-wal-test").toFile()
        tempDir.deleteOnExit()

        val wal = RideWalLogger(tempDir)
        val walFile = wal.startNewSessionWal("session-m0-test")

        for (i in 1..100) {
            wal.recordTickDurationUs(i * 10L)
        }
        val fsyncUs = wal.appendWalRecord(
            JSONObject().put("seq", 1).put("powerW", 210).put("loadPoints", 12.5),
            syncToDisk = true
        )

        val metrics = wal.snapshotMetrics()
        assertEquals(100L, metrics.sampleCount)
        assertTrue(metrics.p50Us in 490L..510L)
        assertTrue(metrics.p95Us in 940L..960L)
        assertTrue(metrics.p99Us in 980L..1000L)
        assertEquals(1000L, metrics.maxUs)
        assertTrue(fsyncUs >= 0L)
        assertTrue(walFile.exists())

        val lines = walFile.readLines().filter { it.isNotBlank() }
        assertEquals(1, lines.size)
        val parsed = JSONObject(lines[0])
        assertEquals(210, parsed.getInt("powerW"))
        assertEquals(12.5, parsed.getDouble("loadPoints"), 0.001)
    }
}
