package cn.cyclestop.cyclekit.ble

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class ScreenOffObserverLoggerTest {

    @Test
    fun tracksScreenOffPacketsMaxGapsTaskRemovedAndPersistsJsonl() {
        var clock = 1_000L
        val tempFile = File.createTempFile("cyclekit-screen-off-", ".jsonl")
        tempFile.deleteOnExit()

        val logger = ScreenOffObserverLogger(logFile = tempFile, nowMs = { clock })

        // Screen turns off at t=1000
        logger.recordScreenState(isScreenOn = false, note = "start_15m_test")

        // Packets arrive at t=2000 (gap 1000), t=3200 (gap 1200)
        clock = 2_000L
        logger.recordFtmsPacket(powerWatts = 180, cadenceRpm = 88)
        clock = 2_500L
        logger.recordHrPacket(bpm = 142)

        clock = 3_200L
        logger.recordFtmsPacket(powerWatts = 182, cadenceRpm = 90)
        clock = 4_800L
        logger.recordHrPacket(bpm = 144)

        // Simulate disconnect + reconnect + task swipe (stopWithTask=false)
        clock = 5_000L
        logger.recordDisconnect("AA:BB:CC:DD:EE:FF", status = 133)
        clock = 5_900L
        logger.recordReconnect("AA:BB:CC:DD:EE:FF", mode = "direct_getRemoteDevice")
        clock = 6_000L
        logger.recordTaskRemoved(stillRiding = true)

        // Screen turns back on at t=901_000 (900s = 15 min)
        clock = 901_000L
        logger.recordScreenState(isScreenOn = true, note = "end_15m_test")

        val snap = logger.snapshot()
        assertTrue(snap.screenOn)
        assertEquals(900_000L, snap.totalScreenOffMs)
        assertEquals(2L, snap.ftmsPacketsWhileScreenOff)
        assertEquals(2L, snap.hrPacketsWhileScreenOff)
        assertEquals(1_200L, snap.maxFtmsGapMsWhileScreenOff)
        assertEquals(2_300L, snap.maxHrGapMsWhileScreenOff)
        assertEquals(1, snap.disconnectsWhileScreenOff)
        assertEquals(1, snap.reconnectsWhileScreenOff)
        assertEquals(1, snap.taskRemovedCount)

        // Verify persisted JSONL lines are valid JSON and MAC address is redacted
        val lines = tempFile.readLines().filter { it.isNotBlank() }
        assertTrue(lines.size >= 5)
        for (line in lines) {
            val parsed = JSONObject(line)
            assertTrue(parsed.has("tsMs"))
            assertTrue(parsed.has("event"))
            assertFalse("Full MAC should be redacted", line.contains("AA:BB:CC:DD:EE:FF"))
        }
    }
}
