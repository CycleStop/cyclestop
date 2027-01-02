package cn.cyclestop.cyclekit.viewport

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CycleKit3dMessagePortBridgeTest {

    private class FakeMessagePortChannel : CycleKit3dMessagePortChannel {
        val sentMessages = mutableListOf<String>()
        var closeCount = 0

        override fun postMessage(json: String) {
            check(closeCount == 0) { "Attempted to postMessage on a closed WebMessagePort" }
            sentMessages.add(json)
        }

        override fun close() {
            closeCount++
        }
    }

    private class PoseTimeline(intervalMs: Long = 50L) {
        private var now = 0L
        private val channel = FakeMessagePortChannel()
        private val scheduled = mutableListOf<Pair<Long, () -> Unit>>()
        private val bridge = CycleKit3dMessagePortBridge(
            poseMinIntervalMs = intervalMs,
            nowMs = { now },
            scheduleTailFlush = { delay, block -> scheduled.add(now + delay to block) },
            cancelTailFlush = { scheduled.clear() }
        ).apply { attachChannel(channel) }

        val remainingMs get() = scheduled.single().first - now
        val sentSeqs get() = channel.sentMessages.map { JSONObject(it).getLong("seq") }

        fun offerAt(ms: Long, seq: Long) {
            now = ms
            bridge.offerPose(CycleKit3dPoseFrame(seq, 8.4, 215, 88, 4.6, 1500.0, ms / 1000.0, ms))
        }

        fun fireAt(ms: Long) {
            now = ms
            scheduled.removeAt(0).second.invoke()
        }
    }

    @Test
    fun poseOneMillisecondBeforeDeadlineWaitsOnlyOneMillisecond() {
        val timeline = PoseTimeline()
        timeline.offerAt(0L, 1L)
        assertEquals(listOf(1L), timeline.sentSeqs)
        timeline.offerAt(49L, 2L)
        assertEquals(1L, timeline.remainingMs)
        assertEquals(listOf(1L), timeline.sentSeqs)
        timeline.fireAt(50L)
        assertEquals(listOf(1L, 2L), timeline.sentSeqs)
    }

    @Test
    fun newerPosesKeepTheOriginalDeadlineForCustomInterval() {
        val timeline = PoseTimeline(intervalMs = 35L)
        timeline.offerAt(100L, 1L)
        timeline.offerAt(105L, 2L)
        assertEquals(30L, timeline.remainingMs)
        timeline.offerAt(125L, 3L)
        assertEquals(10L, timeline.remainingMs)
        timeline.offerAt(134L, 4L)
        assertEquals(1L, timeline.remainingMs)
        timeline.fireAt(135L)
        assertEquals(listOf(1L, 4L), timeline.sentSeqs)
    }

    @Test
    fun earlyTailCallbackReschedulesOnlyTheRemainingTime() {
        val timeline = PoseTimeline()
        timeline.offerAt(0L, 1L)
        timeline.offerAt(20L, 2L)
        assertEquals(30L, timeline.remainingMs)
        timeline.fireAt(49L)
        assertEquals(listOf(1L), timeline.sentSeqs)
        assertEquals(1L, timeline.remainingMs)
        timeline.fireAt(50L)
        assertEquals(listOf(1L, 2L), timeline.sentSeqs)
    }

    @Test
    fun qualityTierDowngradeKeepsPortConnectedAndDeliversConfigAndPose() {
        var now = 1_000L
        var tailFlushBlock: (() -> Unit)? = null
        val bridge = CycleKit3dMessagePortBridge(
            poseMinIntervalMs = 50L,
            nowMs = { now },
            dispatchToMain = { it() },
            scheduleTailFlush = { _, block -> tailFlushBlock = block },
            cancelTailFlush = { tailFlushBlock = null }
        )
        val channel = FakeMessagePortChannel()
        bridge.attachChannel(channel)
        assertTrue(bridge.isAttached)

        // Initial Tier 2 config
        assertTrue(bridge.sendQualityConfig("synthetic-short-climb", CycleKit3dQualityTier.TIER_2_STANDARD, "chase"))
        // Thermal downgrade: TIER_2_STANDARD -> TIER_1_LIGHT must NOT close/detach the port (P0-6)
        assertTrue(bridge.sendQualityConfig("synthetic-short-climb", CycleKit3dQualityTier.TIER_1_LIGHT, "chase"))
        assertTrue(bridge.isAttached)
        assertEquals(0, channel.closeCount)

        // Subsequent 20Hz pose frames must continue flowing through the live channel
        bridge.offerPose(
            CycleKit3dPoseFrame(
                seq = 42L,
                speedMps = 8.4,
                powerW = 215,
                cadenceRpm = 88,
                gradePct = 4.6,
                distanceM = 1500.0,
                elapsedS = 180.0,
                tsMs = now,
                routeSMeters = 1500.0
            )
        )
        now += 20L
        bridge.offerPose(
            CycleKit3dPoseFrame(
                seq = 43L,
                speedMps = 8.6,
                powerW = 225,
                cadenceRpm = 90,
                gradePct = 4.8,
                distanceM = 1504.0,
                elapsedS = 180.5,
                tsMs = now,
                routeSMeters = 1504.0
            )
        )
        now += 35L
        tailFlushBlock?.invoke()

        assertEquals(4, channel.sentMessages.size)
        val tier2Json = JSONObject(channel.sentMessages[0])
        assertEquals("config", tier2Json.getString("type"))
        assertEquals(2, tier2Json.getInt("qualityTier"))
        assertEquals(60, tier2Json.getInt("fpsCap"))

        val tier1Json = JSONObject(channel.sentMessages[1])
        assertEquals("config", tier1Json.getString("type"))
        assertEquals("synthetic-short-climb", tier1Json.getString("worldId"))
        assertEquals(1, tier1Json.getInt("qualityTier"))
        assertEquals(30, tier1Json.getInt("fpsCap"))
        assertEquals(0, tier1Json.getInt("shadowMapCap"))

        val pose1Json = JSONObject(channel.sentMessages[2])
        assertEquals("pose", pose1Json.getString("type"))
        assertEquals(42L, pose1Json.getLong("seq"))

        val pose2Json = JSONObject(channel.sentMessages[3])
        assertEquals("pose", pose2Json.getString("type"))
        assertEquals(43L, pose2Json.getLong("seq"))
    }

    @Test
    fun detachClosesChannelOnlyOnceAndDropsSubsequentMessages() {
        val bridge = CycleKit3dMessagePortBridge(dispatchToMain = { it() })
        val first = FakeMessagePortChannel()
        val second = FakeMessagePortChannel()

        bridge.attachChannel(first)
        assertTrue(bridge.isAttached)
        assertEquals(0, first.closeCount)

        // Re-attaching closes previous channel cleanly
        bridge.attachChannel(second)
        assertEquals(1, first.closeCount)
        assertEquals(0, second.closeCount)
        assertTrue(bridge.sendQualityConfig("synthetic-short-climb", CycleKit3dQualityTier.TIER_3_HIGH))
        assertEquals(1, second.sentMessages.size)

        // Explicit detach closes active channel and rejects subsequent sends
        bridge.detach()
        assertFalse(bridge.isAttached)
        assertEquals(1, second.closeCount)
        assertFalse(bridge.sendQualityConfig("synthetic-short-climb", CycleKit3dQualityTier.TIER_1_LIGHT))
        assertFalse(bridge.postJson("""{"type":"control","action":"pause"}"""))
        assertEquals(1, second.sentMessages.size)
    }

    @Test
    fun preReadyPoseTrafficIsPausedAndFlushesOnlyLatestFrameOnReady() {
        var now = 1_000L
        val bridge = CycleKit3dMessagePortBridge(
            poseMinIntervalMs = 50L,
            nowMs = { now },
            dispatchToMain = { it() },
        )
        val channel = FakeMessagePortChannel()
        bridge.attachChannel(channel)
        bridge.setViewportReady(false)

        for (seq in 1L..10L) {
            now += 50L
            bridge.offerPose(CycleKit3dPoseFrame(seq, 8.0, 200, 85, 3.0, seq * 5.0, seq * 0.05, now))
        }
        assertEquals("Zero 20Hz poses should cross WebMessagePort before ready", 0, channel.sentMessages.size)

        bridge.setViewportReady(true)
        assertEquals("Exactly 1 freshest pose should flush on ready", 1, channel.sentMessages.size)
        assertEquals(10L, JSONObject(channel.sentMessages.single()).getLong("seq"))
    }
}
