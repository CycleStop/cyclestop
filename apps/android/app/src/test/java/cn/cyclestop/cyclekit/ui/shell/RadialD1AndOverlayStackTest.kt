package cn.cyclestop.cyclekit.ui.shell

import cn.cyclestop.cyclekit.auth.AccountSessionState
import cn.cyclestop.cyclekit.ride.RideUiSnapshot
import cn.cyclestop.cyclekit.ui.DeviceDotState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin

class RadialD1AndOverlayStackTest {

    @Test
    fun quarterPieHitTest_acceptsArcInteriorAndRejectsTransparentUpperLeftTriangle() {
        val box = 64f
        val radius = 64f

        // Bottom-right corner & interior of quarter-pie are hits
        assertTrue(RadialD1Geometry.isInsideQuarterPie(64f, 64f, box, box, radius))
        assertTrue(RadialD1Geometry.isInsideQuarterPie(38f, 38f, box, box, radius))
        assertTrue(RadialD1Geometry.isInsideQuarterPie(0f, 64f, box, box, radius))
        assertTrue(RadialD1Geometry.isInsideQuarterPie(64f, 0f, box, box, radius))

        // Upper-left transparent triangle must NEVER be hit (passes clicks to WebView / cards)
        assertFalse(RadialD1Geometry.isInsideQuarterPie(0f, 0f, box, box, radius))
        assertFalse(RadialD1Geometry.isInsideQuarterPie(10f, 10f, box, box, radius))
        assertFalse(RadialD1Geometry.isInsideQuarterPie(18f, 18f, box, box, radius))

        // Out-of-bounds points are rejected
        assertFalse(RadialD1Geometry.isInsideQuarterPie(-1f, 60f, box, box, radius))
        assertFalse(RadialD1Geometry.isInsideQuarterPie(65f, 60f, box, box, radius))
    }

    @Test
    fun polarSectorHitTest_mapsAllSixChannelsAndRespectsCancelRadius() {
        val originX = 906f - RadialD1Geometry.EXPANDED_ORIGIN_INSET_DP
        val originY = 640f - RadialD1Geometry.EXPANDED_ORIGIN_INSET_DP
        val cancelR = RadialD1Geometry.CANCEL_RADIUS_DP

        // Inside cancel radius (62dp) -> null (cancel, do not switch channel)
        assertNull(RadialD1Geometry.resolveHoveredChannel(originX - 20f, originY - 20f, originX, originY, cancelR))
        assertNull(RadialD1Geometry.resolveHoveredChannel(originX - 61f, originY, originX, originY, cancelR))
        assertEquals(62f, cancelR, 0.01f)

        // Each canonical node center resolves cleanly to its exact channel
        for (spec in RadialD1Geometry.NODE_SPECS) {
            val rad = spec.angleDeg * PI / 180.0
            val px = originX + (cos(rad) * RadialD1Geometry.EXPANDED_RADIUS_DP).toFloat()
            val py = originY - (sin(rad) * RadialD1Geometry.EXPANDED_RADIUS_DP).toFloat()
            assertEquals(
                "Expected angle ${spec.angleDeg}° to resolve to ${spec.channel}",
                spec.channel,
                RadialD1Geometry.resolveHoveredChannel(px, py, originX, originY, cancelR),
            )
        }
    }

    @Test
    fun expandedNodes_guaranteeZeroOverlapAndZeroClippingIn906x640Stage() {
        val minSpacing = RadialD1Geometry.minAdjacentNodeDistanceDp()
        assertTrue(
            "Adjacent D1 nodes must be >= 50dp apart for wet-hand touch (actual=$minSpacing)",
            minSpacing >= 50f,
        )

        val stageW = 906f
        val stageH = 640f
        val originX = stageW - RadialD1Geometry.EXPANDED_ORIGIN_INSET_DP
        val originY = stageH - RadialD1Geometry.EXPANDED_ORIGIN_INSET_DP
        val halfNode = RadialD1Geometry.NODE_SIZE_DP / 2f

        for (spec in RadialD1Geometry.NODE_SPECS) {
            val (dx, dy) = RadialD1Geometry.nodeCenterOffsetFromOrigin(spec.angleDeg, RadialD1Geometry.EXPANDED_RADIUS_DP)
            val cx = originX + dx
            val cy = originY + dy
            assertTrue("${spec.channel} left edge clipped: ${cx - halfNode}", cx - halfNode >= 0f)
            assertTrue("${spec.channel} right edge clipped: ${cx + halfNode}", cx + halfNode <= stageW)
            assertTrue("${spec.channel} top edge clipped: ${cy - halfNode}", cy - halfNode >= 0f)
            assertTrue("${spec.channel} bottom edge clipped: ${cy + halfNode}", cy + halfNode <= stageH)
        }
    }

    @Test
    fun bezelSegments_mapToComposeAnglesInUpperLeftQuadrant() {
        assertEquals(6, RadialD1Geometry.BEZEL_SEGMENTS.size)
        for (seg in RadialD1Geometry.BEZEL_SEGMENTS) {
            assertTrue(seg.composeStartAngleDeg in 180f..270f)
            assertEquals(11.2f, seg.composeSweepAngleDeg, 0.05f)
        }
    }

    @Test
    fun overlayStackState_enforcesPerChannelIsolationAndOcclusionRules() {
        var stack = OverlayStackState()
        assertFalse(stack.isD1Hidden(CycleKitChannel.TODAY))
        assertFalse(stack.isD1Hidden(CycleKitChannel.CALENDAR))
        assertFalse(stack.isWebViewOccluded())

        // Rule 1: Inactive channel overlay (CALENDAR) must NOT hide D1 while on TODAY or ACTIVITIES
        stack = stack.withChannelOverlay(CycleKitChannel.CALENDAR, open = true)
        assertTrue(stack.isD1Hidden(CycleKitChannel.CALENDAR))
        assertFalse(stack.isD1Hidden(CycleKitChannel.TODAY))
        assertFalse(stack.isD1Hidden(CycleKitChannel.ACTIVITIES))

        // Rule 2: Repeat-selecting active channel returns NoOpSameChannel and keeps channel overlay intact
        assertEquals(
            ChannelSwitchResolution.NoOpSameChannel,
            stack.resolveChannelSwitch(CycleKitChannel.CALENDAR, CycleKitChannel.CALENDAR),
        )
        assertTrue(stack.isD1Hidden(CycleKitChannel.CALENDAR))

        // ME_SUBPAGE hides D1 but does NOT occlude WebView focus because WebView renders /me/*
        val meStack = OverlayStackState().withShellOverlay(ShellOverlayId.ME_SUBPAGE, open = true)
        assertTrue(meStack.isD1Hidden(CycleKitChannel.TODAY))
        assertFalse(meStack.isWebViewOccluded(isRadialExpanded = false))

        // Native sheets/modals hide D1 AND occlude WebView focus
        val topSheetStack = OverlayStackState().withShellOverlay(ShellOverlayId.TOP_SHEET, open = true)
        assertTrue(topSheetStack.isD1Hidden(CycleKitChannel.CALENDAR))
        assertTrue(topSheetStack.isWebViewOccluded(isRadialExpanded = false))

        // Expanded D1 occludes WebView focus even with empty shellOverlays
        assertTrue(OverlayStackState().isWebViewOccluded(isRadialExpanded = true))

        // Rule 4: STAGING_ROOM / COUNTDOWN guards channel switches
        val stagingStack = OverlayStackState().withShellOverlay(ShellOverlayId.STAGING_ROOM, open = true)
        assertTrue(stagingStack.isSquadExitGuarded())
        assertEquals(
            ChannelSwitchResolution.RequireSquadExitConfirm(CycleKitChannel.PERFORMANCE),
            stagingStack.resolveChannelSwitch(CycleKitChannel.COURSES, CycleKitChannel.PERFORMANCE),
        )
        assertEquals(
            ChannelSwitchResolution.SwitchImmediately(CycleKitChannel.PERFORMANCE),
            OverlayStackState().resolveChannelSwitch(CycleKitChannel.COURSES, CycleKitChannel.PERFORMANCE),
        )
    }

    @Test
    fun appUpdateBadgePolicy_hidesDotDuringRidingAndCountdown() {
        assertTrue(
            AppUpdateBadgePolicy.shouldShowUpdateDot(
                hasUpdate = true,
                dismissed = false,
                isEngineActivityActive = false,
                isSquadCountdownActive = false,
            ),
        )
        assertFalse(
            AppUpdateBadgePolicy.shouldShowUpdateDot(
                hasUpdate = true,
                dismissed = false,
                isEngineActivityActive = true,
                isSquadCountdownActive = false,
            ),
        )
        assertFalse(
            AppUpdateBadgePolicy.shouldShowUpdateDot(
                hasUpdate = true,
                dismissed = false,
                isEngineActivityActive = false,
                isSquadCountdownActive = true,
            ),
        )
        assertFalse(
            AppUpdateBadgePolicy.shouldShowUpdateDot(
                hasUpdate = true,
                dismissed = true,
                isEngineActivityActive = false,
                isSquadCountdownActive = false,
            ),
        )
    }

    @Test
    fun railHelpers_resolveInitialsAndBluetoothDotState() {
        assertEquals("登", resolveRailAvatarInitials(AccountSessionState(isAuthenticated = false)))
        assertEquals("QY", resolveRailAvatarInitials(AccountSessionState(isAuthenticated = true, displayName = "Qiang Yang")))
        assertEquals("AL", resolveRailAvatarInitials(AccountSessionState(isAuthenticated = true, displayName = "alice")))
        assertEquals("骑", resolveRailAvatarInitials(AccountSessionState(isAuthenticated = true, displayName = "骑行者")))

        assertEquals(DeviceDotState.OFF, resolveRailBluetoothDotState(RideUiSnapshot()))
        assertEquals(DeviceDotState.OK, resolveRailBluetoothDotState(RideUiSnapshot(hrAddress = "AA:BB")))
        assertEquals(
            DeviceDotState.WARN,
            resolveRailBluetoothDotState(RideUiSnapshot(trainerAddress = "AA:BB", controlDisabledReason = "safety")),
        )
    }

    @Test
    fun radialReleaseOutcome_supportsImmediate0msDragCommitDeadzoneCancelAndTapToggle() {
        // Immediate 0ms drag -> commits hovered channel cleanly on release and collapses to IDLE
        val commit = RadialD1Geometry.resolveReleaseOutcome(
            wasOpenTap = false,
            elapsedMs = 110L,
            movedPx = 128f,
            dragThresholdPx = 12f,
            hoveredChannel = CycleKitChannel.SEGMENTS,
        )
        assertEquals(RadialD1State.IDLE to CycleKitChannel.SEGMENTS, commit)

        // Drag back inside cancel deadzone -> collapses to IDLE with null commit
        val cancel = RadialD1Geometry.resolveReleaseOutcome(
            wasOpenTap = false,
            elapsedMs = 180L,
            movedPx = 88f,
            dragThresholdPx = 12f,
            hoveredChannel = null,
        )
        assertEquals(RadialD1State.IDLE to null, cancel)

        // Short tap (<= 240ms && <= 12dp) from IDLE -> stays OPEN_TAP
        val tapOpen = RadialD1Geometry.resolveReleaseOutcome(
            wasOpenTap = false,
            elapsedMs = 140L,
            movedPx = 5f,
            dragThresholdPx = 12f,
            hoveredChannel = null,
        )
        assertEquals(RadialD1State.OPEN_TAP to null, tapOpen)

        // Short tap while already OPEN_TAP -> closes cleanly to IDLE
        val tapClose = RadialD1Geometry.resolveReleaseOutcome(
            wasOpenTap = true,
            elapsedMs = 120L,
            movedPx = 4f,
            dragThresholdPx = 12f,
            hoveredChannel = null,
        )
        assertEquals(RadialD1State.IDLE to null, tapClose)
    }

    @Test
    fun railCutoutLayout_avoidsOppoPadMiniCenterHoleWithSplitStrategyAndFallsBackForTallNotch() {
        // No cutout -> standard 54dp rail
        val none = CycleKitRailCutoutLayout.resolve(
            screenHeightDp = 640f,
            topInsetDp = 0f,
            bottomInsetDp = 0f,
            cutout = PhysicalDisplayCutoutInfo.NONE,
        )
        assertEquals(CycleKitRailCutoutStrategy.NONE, none.strategy)
        assertEquals(54f, none.totalRailWidthDp, 0.01f)
        assertEquals(0f, none.railStartPaddingDp, 0.01f)

        // OPPO Pad Mini 960x640dp landscape: centered left punch-hole y = 307.4..332.6dp
        val oppoCutout = PhysicalDisplayCutoutInfo(
            leftInsetDp = 28f,
            leftHoleTopDp = 307.4f,
            leftHoleBottomDp = 332.6f,
            rightInsetDp = 0f,
        )
        val split = CycleKitRailCutoutLayout.resolve(
            screenHeightDp = 640f,
            topInsetDp = 0f,
            bottomInsetDp = 0f,
            cutout = oppoCutout,
        )
        assertEquals(CycleKitRailCutoutStrategy.SPLIT_AROUND_CENTER_HOLE, split.strategy)
        assertEquals(54f, split.totalRailWidthDp, 0.01f)
        val totalGap = split.groupSplitGapTopDp + split.groupSplitGapBottomDp
        assertTrue("Split gap must clear hole height + clearance (actual=$totalGap)", totalGap >= 40f)

        // Wide/off-center notch overlapping top channels -> Strategy A widen rail fallback
        val offCenter = PhysicalDisplayCutoutInfo(
            leftInsetDp = 32f,
            leftHoleTopDp = 48f,
            leftHoleBottomDp = 180f,
            rightInsetDp = 0f,
        )
        val widened = CycleKitRailCutoutLayout.resolve(
            screenHeightDp = 640f,
            topInsetDp = 0f,
            bottomInsetDp = 0f,
            cutout = offCenter,
        )
        assertEquals(CycleKitRailCutoutStrategy.WIDEN_RAIL_LEFT, widened.strategy)
        assertEquals(54f + 32f, widened.totalRailWidthDp, 0.01f)
        assertEquals(32f, widened.railStartPaddingDp, 0.01f)

        // Reverse landscape right cutout -> symmetric rightSafePaddingDp
        val rightHole = PhysicalDisplayCutoutInfo(rightInsetDp = 28f)
        val rightPlan = CycleKitRailCutoutLayout.resolve(
            screenHeightDp = 640f,
            topInsetDp = 0f,
            bottomInsetDp = 0f,
            cutout = rightHole,
        )
        assertEquals(CycleKitRailCutoutStrategy.NONE, rightPlan.strategy)
        assertEquals(28f, rightPlan.rightSafePaddingDp, 0.01f)
    }
}
