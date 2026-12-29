package cn.cyclestop.cyclekit.ui.overlay

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class FloatingBikeComputerOverlayTest {

    @Test
    fun permissionDecisionShowsDialogWhenDeniedAndEntersWhenGranted() {
        assertEquals(
            FloatingOverlayPermissionDecision.SHOW_PERMISSION_DIALOG,
            FloatingOverlayDecisionEngine.resolveClick(canDrawOverlays = false)
        )
        assertEquals(
            FloatingOverlayPermissionDecision.ENTER_OVERLAY,
            FloatingOverlayDecisionEngine.resolveClick(canDrawOverlays = true)
        )
    }

    @Test
    fun lifecycleStateMachineEnforcesCreateResumeDestroyGuards() {
        val sm = OverlayLifecycleStateMachine()
        assertEquals(OverlayHostPhase.INITIALIZED, sm.phase)
        assertTrue(sm.markCreated())
        assertEquals(OverlayHostPhase.CREATED, sm.phase)
        assertFalse(sm.markCreated())

        assertTrue(sm.markResumed())
        assertEquals(OverlayHostPhase.RESUMED, sm.phase)
        assertFalse(sm.markResumed())

        assertTrue(sm.markDestroyed())
        assertEquals(OverlayHostPhase.DESTROYED, sm.phase)
        assertFalse(sm.markDestroyed())
        assertFalse(sm.markResumed())
        assertFalse(sm.markCreated())
    }

    @Test
    fun launchConfigRoundTripsStepsAndClampsValues() {
        val cfg = FloatingOverlayLaunchConfig(
            title = "甜蜜点进阶",
            isSimMode = false,
            isFreeRide = false,
            ftpWatts = 260,
            intensityPercent = 105,
            trainerDifficultyPercent = 85,
            workoutTotalSeconds = 2700,
            segmentLengthMeters = 0.0,
            workoutSteps = listOf(
                FloatingWorkoutStepSpec(300, 0.50, 0.65),
                FloatingWorkoutStepSpec(600, 0.88, 0.88),
                FloatingWorkoutStepSpec(180, null, null)
            )
        )
        val restored = FloatingOverlayLaunchConfig.fromJsonString(cfg.toJsonString())
        assertEquals("甜蜜点进阶", restored.title)
        assertFalse(restored.isSimMode)
        assertEquals(260, restored.ftpWatts)
        assertEquals(105, restored.intensityPercent)
        assertEquals(85, restored.trainerDifficultyPercent)
        assertEquals(2700, restored.workoutTotalSeconds)
        assertEquals(3, restored.workoutSteps.size)
        assertEquals(0.50, restored.workoutSteps[0].startFtpRatio!!, 1e-6)
        assertEquals(0.65, restored.workoutSteps[0].endFtpRatio!!, 1e-6)
        assertNull(restored.workoutSteps[2].startFtpRatio)
        assertNull(restored.workoutSteps[2].endFtpRatio)
    }

    @Test
    fun boundsCalculatorClampsAndSnapsToNearestSafeEdge() {
        val landscapeBounds = FloatingOverlaySafeBounds(
            screenWidthPx = 2400,
            screenHeightPx = 1600,
            safeLeftPx = 80,
            safeTopPx = 48,
            safeRightPx = 24,
            safeBottomPx = 140
        )
        val w = 680
        val h = 130
        val margin = 24

        // Default anchors top-right inside safe area
        val defPos = FloatingOverlayBoundsCalculator.defaultPosition(landscapeBounds, w, h, margin)
        assertEquals(2400 - 24 - 680 - 24, defPos.x)
        assertEquals(48 + 24, defPos.y)

        // Extreme negative / overflow drag clamps inside safe cutout and bottom subtitle guard
        val clampedLow = FloatingOverlayBoundsCalculator.clamp(-500, -100, landscapeBounds, w, h, margin)
        assertEquals(80 + 24, clampedLow.x)
        assertEquals(48 + 24, clampedLow.y)

        val clampedHigh = FloatingOverlayBoundsCalculator.clamp(5000, 3000, landscapeBounds, w, h, margin)
        assertEquals(2400 - 24 - 680 - 24, clampedHigh.x)
        assertEquals(1600 - 140 - 130 - 24, clampedHigh.y)

        // Snap left when released on left half
        val snapLeft = FloatingOverlayBoundsCalculator.snapToNearestHorizontalEdge(420, 400, landscapeBounds, w, h, margin)
        assertEquals(80 + 24, snapLeft.x)
        assertEquals(400, snapLeft.y)

        // Snap right when released on right half
        val snapRight = FloatingOverlayBoundsCalculator.snapToNearestHorizontalEdge(1350, 400, landscapeBounds, w, h, margin)
        assertEquals(2400 - 24 - 680 - 24, snapRight.x)
        assertEquals(400, snapRight.y)

        // Rotation to portrait re-clamps previously right-anchored X cleanly inside narrower width
        val portraitBounds = FloatingOverlaySafeBounds(
            screenWidthPx = 1600,
            screenHeightPx = 2400,
            safeLeftPx = 0,
            safeTopPx = 80,
            safeRightPx = 0,
            safeBottomPx = 140
        )
        val rotated = FloatingOverlayBoundsCalculator.clamp(snapRight.x, snapRight.y, portraitBounds, w, h, margin)
        assertEquals(1600 - 680 - 24, rotated.x)
        assertEquals(400, rotated.y)
    }

    @Test
    fun formatsRideDurationForMinutesAndHours() {
        assertEquals("00:00", FloatingOverlayBoundsCalculator.formatDurationMmSs(-5.0))
        assertEquals("14:20", FloatingOverlayBoundsCalculator.formatDurationMmSs(860.0))
        assertEquals("1:05:09", FloatingOverlayBoundsCalculator.formatDurationMmSs(3909.0))
    }
}
