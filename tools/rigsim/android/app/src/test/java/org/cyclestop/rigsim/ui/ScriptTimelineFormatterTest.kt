package org.cyclestop.rigsim.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import uniffi.rigsim_core.ScriptStep
import uniffi.rigsim_core.TrainerControlMode

class ScriptTimelineFormatterTest {

    @Test
    fun extractsErgOverrideWattsOnlyInErgMode() {
        assertEquals(210, ScriptTimelineFormatter.extractErgOverrideWatts(TrainerControlMode.Erg(210)))
        assertNull(ScriptTimelineFormatter.extractErgOverrideWatts(TrainerControlMode.FreeRide))
        assertNull(ScriptTimelineFormatter.extractErgOverrideWatts(TrainerControlMode.Resistance(5)))
        assertNull(
            ScriptTimelineFormatter.extractErgOverrideWatts(
                TrainerControlMode.Sim(windMps = 0.0, gradePercent = 4.5, crr = 0.004, cw = 0.51),
            ),
        )
        assertNull(ScriptTimelineFormatter.extractErgOverrideWatts(null))
    }

    @Test
    fun formatsTimersAndRemainingSeconds() {
        assertEquals("0:00", ScriptTimelineFormatter.formatMmSs(0L))
        assertEquals("0:25", ScriptTimelineFormatter.formatMmSs(25_000L))
        assertEquals("1:20", ScriptTimelineFormatter.formatMmSs(80_000L))
        assertEquals("0:00", ScriptTimelineFormatter.formatMmSs(-500L))

        assertEquals(15L, ScriptTimelineFormatter.remainingStepSeconds(20_000L, 5_000L))
        assertEquals(20L, ScriptTimelineFormatter.remainingStepSeconds(20_000L, 250L))
        assertEquals(1L, ScriptTimelineFormatter.remainingStepSeconds(20_000L, 19_750L))
        assertEquals(0L, ScriptTimelineFormatter.remainingStepSeconds(20_000L, 20_000L))
        assertEquals(0L, ScriptTimelineFormatter.remainingStepSeconds(20_000L, 25_000L))

        assertEquals(
            "已播 0:25 / 1:20 · 本段剩 15s",
            ScriptTimelineFormatter.formatLiveTimer(
                totalElapsedMs = 25_000L,
                totalDurationMs = 80_000L,
                stepElapsedMs = 5_000L,
                stepDurationMs = 20_000L,
            ),
        )
    }

    @Test
    fun formatsStageSummaryAndSegmentCaptions() {
        val pedaling = ScriptStep(
            durationMs = 20_000u,
            isPedaling = true,
            cadenceRpm = 85.0,
            basePowerWatts = 150.0,
        )
        val coasting = ScriptStep(
            durationMs = 10_000u,
            isPedaling = false,
            cadenceRpm = 0.0,
            basePowerWatts = 0.0,
        )

        assertEquals("第 2/4 段 · 150W / 85rpm", ScriptTimelineFormatter.formatStageSummary(1, 4, pedaling))
        assertEquals("第 2/3 段 · 停脚滑行 0W", ScriptTimelineFormatter.formatStageSummary(1, 3, coasting))
        assertEquals("150W 20s", ScriptTimelineFormatter.formatSegmentCaption(pedaling))
        assertEquals("停脚 10s", ScriptTimelineFormatter.formatSegmentCaption(coasting))
    }

    @Test
    fun computesProportionalBarHeightsAndClampedProgress() {
        val steps = listOf(
            ScriptStep(20_000u, true, 80.0, 100.0),
            ScriptStep(10_000u, false, 0.0, 0.0),
            ScriptStep(20_000u, true, 95.0, 250.0),
        )
        val maxPower = ScriptTimelineFormatter.maxPedalingPowerWatts(steps)
        assertEquals(250.0, maxPower, 1e-6)

        assertEquals(0.4f, ScriptTimelineFormatter.stepBarHeightFraction(steps[0], maxPower), 1e-4f)
        assertEquals(
            ScriptTimelineFormatter.COASTING_BAR_HEIGHT_FRACTION,
            ScriptTimelineFormatter.stepBarHeightFraction(steps[1], maxPower),
            1e-4f,
        )
        assertEquals(1.0f, ScriptTimelineFormatter.stepBarHeightFraction(steps[2], maxPower), 1e-4f)

        assertEquals(0.25f, ScriptTimelineFormatter.stepProgressFraction(5_000L, 20_000L), 1e-4f)
        assertEquals(0.0f, ScriptTimelineFormatter.stepProgressFraction(-100L, 20_000L), 1e-4f)
        assertEquals(1.0f, ScriptTimelineFormatter.stepProgressFraction(30_000L, 20_000L), 1e-4f)
        assertEquals(0.0f, ScriptTimelineFormatter.stepProgressFraction(5_000L, 0L), 1e-4f)
    }
}
