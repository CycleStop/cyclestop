package cn.cyclestop.cyclekit.viewport

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

class ViewportPoseTest {
    @Test
    fun onlyDistanceSceneryAsksTheRendererToProjectDistance() {
        val tier = CycleKit3dQualityTier.TIER_1_LIGHT
        val segment = CycleKit3dProtocol.buildEntryUrl("synthetic-short-climb", tier)
        assertFalse(segment.contains("projection"))
        assertEquals("$segment&projection=distance",
            CycleKit3dProtocol.buildEntryUrl("synthetic-short-climb", tier, distanceScenery = true))
    }

    @Test
    fun poseRetainsActiveClimbAndZeroTurnProgress() {
        val pose = CycleKit3dPoseFrame(11, 8.1, 243, 80, 3.4, 12000.0, 340.0, 123L, 5280.0)
        assertFalse(JSONObject(pose.toJsonString()).has("segmentId"))
        val south = pose.copy(segmentId = "csp-synth-short-climb", turnaroundProgress = 0.0)
        val json = JSONObject(south.toJsonString())
        assertFalse(JSONObject(pose.copy(routeSMeters = 0.0).toJsonString()).has("routeSMeters"))
        assertEquals(0.0, JSONObject(south.copy(routeSMeters = 0.0).toJsonString()).getDouble("routeSMeters"), 0.0)
        assertFalse(JSONObject(south.copy(routeSMeters = Double.POSITIVE_INFINITY).toJsonString()).has("routeSMeters"))
        assertEquals("csp-synth-short-climb", json.getString("segmentId"))
        assertEquals(0.0, json.getDouble("turnaroundProgress"), 0.0)
        assertFalse(JSONObject(south.copy(turnaroundProgress = Double.NaN).toJsonString()).has("turnaroundProgress"))
    }

    @Test
    fun onlyCurrentSceneCanRequestLightThenHud() {
        val world = "synthetic-alpine-hairpins"
        val high = CycleKit3dQualityTier.TIER_3_HIGH
        val low = CycleKit3dQualityTier.TIER_1_LIGHT
        val hud = CycleKit3dQualityTier.TIER_0_2D_HUD
        val failure = CycleKit3dProtocol.parseInboundMessage(
            """{"type":"error","code":"VIEWPORT_MOUNT_ERROR","message":"unavailable","worldId":"$world","tier":3}"""
        ) as CycleKit3dInboundMessage.Error
        assertEquals(low, failure.recovery(world, high))
        assertEquals(null, failure.recovery("synthetic-short-climb", high))
        assertEquals(null, failure.recovery(world, low))
        assertEquals(hud, failure.copy(tier = 1).recovery(world, low))
        assertEquals(null, failure.copy(code = "GLSL_ERROR").recovery(world, high))
        assertEquals(hud, failure.copy(code = "WEB_MESSAGE_UNSUPPORTED").recovery(world, high))
        assertEquals(hud, failure.copy(code = "CONTEXT_LOST_LIMIT").recovery(world, high))
    }
}
