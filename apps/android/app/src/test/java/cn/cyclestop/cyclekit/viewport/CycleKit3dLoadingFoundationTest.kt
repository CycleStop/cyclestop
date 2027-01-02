package cn.cyclestop.cyclekit.viewport

import cn.cyclestop.cyclekit.ui.theme.RiderAppearanceState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CycleKit3dLoadingFoundationTest {

    @Test
    fun entryUrlEncodesCustomRiderAppearanceToPreventSecondColdRebuild() {
        val custom = RiderAppearanceState(
            bodyProfileId = "f1-climber",
            kitId = "terracotta-red",
            helmetId = "black",
            shoeId = "black",
            lensId = "amber-gold",
            sockTone = "dark",
            bikeModelId = "climbing-feather-sl",
        )
        val url = CycleKit3dProtocol.buildEntryUrl(
            worldId = "csp-synth-short-climb",
            tier = CycleKit3dQualityTier.TIER_3_HIGH,
            cameraMode = "chase",
            riderAppearance = custom,
        )
        assertTrue(url.contains("raBody=f1-climber"))
        assertTrue(url.contains("raKit=terracotta-red"))
        assertTrue(url.contains("raHelmet=black"))
        assertTrue(url.contains("raShoe=black"))
        assertTrue(url.contains("raLens=amber-gold"))
        assertTrue(url.contains("raSock=dark"))
        assertTrue(url.contains("raBike=climbing-feather-sl"))
    }

    @Test
    fun parseInboundLoadingStatusRebuildingAndReadyStageTimings() {
        val statusMsg = CycleKit3dProtocol.parseInboundMessage(
            """{"type":"loading_status","generation":1,"stage":"shadow_reflection","stageProgress":0.6,"overallProgress":0.90,"labelZh":"正在预热反射与太阳阴影…","elapsedMs":4200}"""
        ) as? CycleKit3dInboundMessage.LoadingStatus
        assertNotNull(statusMsg)
        assertEquals(1, statusMsg!!.status.generation)
        assertEquals(CycleKit3dLoadingStageId.SHADOW_REFLECTION, statusMsg.status.stage)
        assertEquals(0.90, statusMsg.status.overallProgress, 1e-6)
        assertEquals("正在预热反射与太阳阴影…", statusMsg.status.labelZh)

        // Monotonicity guard within same generation
        val regressed = CycleKit3dLoadingStatus(
            generation = 1,
            stage = CycleKit3dLoadingStageId.WORLD_AND_RIDER,
            stageProgress = 0.2,
            overallProgress = 0.20,
            labelZh = "迟到状态",
            elapsedMs = 4300L,
        ).mergedMonotonically(statusMsg.status)
        assertEquals(0.90, regressed.overallProgress, 1e-6)

        val rebuildMsg = CycleKit3dProtocol.parseInboundMessage(
            """{"type":"rebuilding","generation":2,"reason":"config_change"}"""
        ) as? CycleKit3dInboundMessage.Rebuilding
        assertNotNull(rebuildMsg)
        assertEquals(2, rebuildMsg!!.generation)

        val readyMsg = CycleKit3dProtocol.parseInboundMessage(
            """{"type":"ready","worldId":"csp-synth-short-climb","tier":3,"renderer":"WebGPU","startupMs":3120,"stageTimingsMs":{"gpu_init":180,"pipeline_compile":1420}}"""
        ) as? CycleKit3dInboundMessage.Ready
        assertNotNull(readyMsg)
        assertEquals(3120L, readyMsg!!.startupMs)
        assertEquals(1420L, readyMsg.stageTimingsMs["pipeline_compile"])
    }

    @Test
    fun expectedLoadTierAndFourStageStateMachineFollowBudgetRules() {
        val coldHeavy = CycleKit3dLoadingFoundation.predictExpectation(
            sceneComplexity = CycleKit3dSceneComplexity.HEAVY,
            cacheWarmth = CycleKit3dCacheWarmth.COLD,
            isMobile = true,
            hasHeavyVisuals = true,
        )
        assertEquals(CycleKit3dExpectedLoadTier.COLD_HEAVY, coldHeavy.expectedLoadTier)

        val fast = CycleKit3dLoadingFoundation.predictExpectation(
            sceneComplexity = CycleKit3dSceneComplexity.LIGHT,
            cacheWarmth = CycleKit3dCacheWarmth.WARM,
            isMobile = true,
            hasHeavyVisuals = false,
        )
        assertEquals(CycleKit3dExpectedLoadTier.FAST, fast.expectedLoadTier)

        val earlyColdPhase3 = CycleKit3dLoadingFoundation.resolveStateMachine(
            elapsedMs = 3_600L,
            expectedLoadTier = CycleKit3dExpectedLoadTier.COLD_HEAVY,
            isReady = false,
        )
        assertEquals(CycleKit3dLoadingPhase.PHASE3_BRIEFING, earlyColdPhase3.phase)
        assertTrue(earlyColdPhase3.showRouteBriefing)
        assertFalse(earlyColdPhase3.showMinimalEscape)
        assertFalse(earlyColdPhase3.canRevealNow)

        val escapeAt15s = CycleKit3dLoadingFoundation.resolveStateMachine(
            elapsedMs = 15_000L,
            expectedLoadTier = CycleKit3dExpectedLoadTier.STANDARD,
            isReady = false,
        )
        assertTrue(escapeAt15s.showMinimalEscape)
        assertFalse(escapeAt15s.canRevealNow)
    }
}
