package cn.cyclestop.cyclekit.ui

import cn.cyclestop.cyclekit.ride.RideUiSnapshot
import cn.cyclestop.cyclekit.ui.components.FeedbackCategory
import cn.cyclestop.cyclekit.ui.components.FeedbackDiagnosticsBuilder
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test

class VersionFormattingAndDiagnosticsTest {

    @Test
    fun `formatCycleStopVersion supports full compact and copyable with valid build`() {
        assertEquals(
            "CycleStop v0.9.0 (903)",
            formatCycleStopVersion("0.9.0", 903, CycleStopVersionFormat.FULL, "Android"),
        )
        assertEquals(
            "v0.9.0 (903)",
            formatCycleStopVersion("0.9.0", 903, CycleStopVersionFormat.COMPACT, "Android"),
        )
        assertEquals(
            "CycleStop v0.9.0 (903) · Android",
            formatCycleStopVersion("0.9.0", 903, CycleStopVersionFormat.COPYABLE, "Android"),
        )
        assertEquals(
            "CycleStop v0.1.0-oss (100)",
            formatCycleStopVersion("v0.1.0-oss", " 100 ", CycleStopVersionFormat.FULL, "Android"),
        )
    }

    @Test
    fun `formatCycleStopVersion degrades gracefully on empty zero or invalid build`() {
        val invalids = listOf<Any?>(null, "", "   ", "0", 0, -5, "903 bad", "a".repeat(33), "903/beta")
        for (raw in invalids) {
            assertNull(normalizeCycleStopBuildNumber(raw))
            val full = formatCycleStopVersion("0.9.0", raw, CycleStopVersionFormat.FULL, "Android")
            val compact = formatCycleStopVersion("0.9.0", raw, CycleStopVersionFormat.COMPACT, "Android")
            val copyable = formatCycleStopVersion("0.9.0", raw, CycleStopVersionFormat.COPYABLE, "Android")
            assertEquals("CycleStop v0.9.0", full)
            assertEquals("v0.9.0", compact)
            assertEquals("CycleStop v0.9.0 · Android", copyable)
            assertFalse(full.contains("()"))
            assertFalse(full.contains("(0)"))
        }

        assertEquals(
            "CycleStop v0.9.0",
            formatCycleStopVersion("0.9.0", 903, CycleStopVersionFormat.FULL, "Android", showBuild = false),
        )
    }

    @Test
    fun `feedback diagnostics payload includes formatted appVersion and structured buildNumber`() {
        val snap = FeedbackDiagnosticsBuilder.buildStateSnapshot(
            rideState = RideUiSnapshot(),
            appVersion = "0.9.0",
            buildNumber = 903,
            deviceSummary = "Test Tablet (API 34)",
        )
        assertEquals("0.9.0", snap.getString("appVersion"))
        assertEquals("903", snap.getString("buildNumber"))

        val payloadJson = FeedbackDiagnosticsBuilder.buildSubmitPayloadJson(
            category = FeedbackCategory.HARDWARE_CONTROL,
            summary = "测试版本载荷",
            description = "",
            includeDiagnostics = true,
            stateSnapshot = snap,
            appVersion = "0.9.0",
            buildNumber = 903,
            osRelease = "Android 14",
            deviceSummary = "Test Tablet",
        )
        val root = JSONObject(payloadJson)
        val clientContext = root.getJSONObject("clientContext")
        assertEquals("0.9.0 (903)", clientContext.getString("appVersion"))
        assertEquals("903", clientContext.getString("buildNumber"))

        val noBuildPayload = FeedbackDiagnosticsBuilder.buildSubmitPayloadJson(
            category = FeedbackCategory.OTHER,
            summary = "无 build 降级",
            description = "",
            includeDiagnostics = false,
            stateSnapshot = snap,
            appVersion = "0.1.0-oss",
            buildNumber = 0,
            osRelease = "Android 14",
            deviceSummary = "Test Tablet",
        )
        val noBuildClient = JSONObject(noBuildPayload).getJSONObject("clientContext")
        assertEquals("0.1.0-oss", noBuildClient.getString("appVersion"))
        assertFalse(noBuildClient.has("buildNumber"))
    }
}
