package cn.cyclestop.cyclekit.ui

import cn.cyclestop.cyclekit.ui.theme.BaseGraphicsPreset
import cn.cyclestop.cyclekit.ui.theme.CycleKitPreferencesStore
import cn.cyclestop.cyclekit.ui.theme.EffectiveSceneDetail
import cn.cyclestop.cyclekit.ui.theme.GraphicsPreset
import cn.cyclestop.cyclekit.ui.theme.GraphicsRuntimeSnapshot
import cn.cyclestop.cyclekit.ui.theme.GraphicsSettingsResolver
import cn.cyclestop.cyclekit.ui.theme.InMemoryPreferencesBackend
import cn.cyclestop.cyclekit.viewport.CycleKit3dConfigMessage
import cn.cyclestop.cyclekit.viewport.CycleKit3dProtocol
import cn.cyclestop.cyclekit.viewport.CycleKit3dQualityTier
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SceneRoamControllerTest {

    @Test
    fun cruiseStepIncrementsSeqMonotonicallyAndWrapsAtTrackEnd() {
        val start = RoamCruiseState(seq = 1L, routeSMeters = 1900.0, elapsedSeconds = 0.0)
        // 72 km/h = 20 m/s; 5 s -> +100 m -> reaches 2000 m track end and wraps to 200 m start
        val stepped = stepRoamCruiseState(
            current = start,
            isPlaying = true,
            speedKmh = 72.0,
            dtSeconds = 5.0,
            segmentStartMeters = 200.0,
            totalTrackMeters = 2000.0,
        )
        assertEquals(2L, stepped.seq)
        assertEquals(200.0, stepped.routeSMeters, 1e-6)
        assertEquals(5.0, stepped.elapsedSeconds, 1e-6)

        val paused = stepRoamCruiseState(
            current = stepped,
            isPlaying = false,
            speedKmh = 72.0,
            dtSeconds = 0.05,
            segmentStartMeters = 200.0,
            totalTrackMeters = 2000.0,
        )
        assertEquals(3L, paused.seq)
        assertEquals(200.0, paused.routeSMeters, 1e-6)
        assertEquals(5.0, paused.elapsedSeconds, 1e-6)
    }

    @Test
    fun roamGraphicsPlanPromotesAutoToHighOnFlagshipTabletAndEmitsResolvedBasePreset() {
        val autoPrefs = GraphicsSettingsResolver.defaultPreferences(BaseGraphicsPreset.STANDARD)
        assertEquals(GraphicsPreset.AUTO, autoPrefs.preset)
        assertEquals(BaseGraphicsPreset.STANDARD, autoPrefs.basePreset)

        val (plan, tier) = resolveRoamGraphicsPlan(
            graphics = autoPrefs,
            graphicsRuntime = GraphicsRuntimeSnapshot(),
            viewportWidthDp = 1080.0,
            viewportHeightDp = 720.0,
            density = 2.625f,
            deviceMaxPixels = GraphicsSettingsResolver.MOBILE_CRISP_MAX_PIXELS,
            thermalDowngradeActive = false,
        )
        assertEquals(BaseGraphicsPreset.HIGH, plan.basePreset)
        assertEquals(EffectiveSceneDetail.HIGH, plan.effectiveSceneDetail)
        assertEquals(3, plan.qualityTier)
        assertEquals(CycleKit3dQualityTier.TIER_3_HIGH, tier)

        val entryUrl = CycleKit3dProtocol.buildEntryUrl(
            worldId = "demo-world",
            tier = tier,
            cameraMode = "chase",
            distanceScenery = false,
            graphics = autoPrefs,
            resolvedPlan = plan,
        )
        assertTrue(entryUrl.contains("tier=3"))
        assertTrue(entryUrl.contains("basePreset=high"))
        assertTrue(entryUrl.contains("sceneDetail=high"))
        assertTrue(entryUrl.contains("maxPixels=2400000"))

        val configJson = JSONObject(
            CycleKit3dConfigMessage(
                worldId = "demo-world",
                tier = tier,
                graphics = autoPrefs,
                resolvedPlan = plan,
            ).toJsonString(),
        )
        assertEquals("high", configJson.getString("basePreset"))
        assertEquals("high", configJson.getString("sceneDetail"))
        assertEquals(3, configJson.getInt("qualityTier"))
        assertEquals(2_400_000, configJson.getInt("deviceMaxPixels"))
    }

    @Test
    fun roamGraphicsPlanHonorsManualLowAndBalancedDeviceCeiling() {
        val lowPrefs = GraphicsSettingsResolver.applyPresetSelection(
            current = GraphicsSettingsResolver.defaultPreferences(),
            next = GraphicsPreset.LOW,
            resolvedAutoPreset = BaseGraphicsPreset.STANDARD,
        )
        val (lowPlan, lowTier) = resolveRoamGraphicsPlan(
            graphics = lowPrefs,
            graphicsRuntime = GraphicsRuntimeSnapshot(),
            viewportWidthDp = 1137.0,
            viewportHeightDp = 711.0,
            density = 2.25f,
            deviceMaxPixels = GraphicsSettingsResolver.MOBILE_CRISP_MAX_PIXELS,
            thermalDowngradeActive = false,
        )
        assertEquals(1, lowPlan.qualityTier)
        assertEquals(CycleKit3dQualityTier.TIER_1_LIGHT, lowTier)

        val autoPrefs = GraphicsSettingsResolver.defaultPreferences(BaseGraphicsPreset.STANDARD)
        val (midPlan, midTier) = resolveRoamGraphicsPlan(
            graphics = autoPrefs,
            graphicsRuntime = GraphicsRuntimeSnapshot(),
            viewportWidthDp = 1137.0,
            viewportHeightDp = 711.0,
            density = 2.25f,
            deviceMaxPixels = GraphicsSettingsResolver.MOBILE_BALANCED_MAX_PIXELS,
            thermalDowngradeActive = false,
        )
        assertEquals(BaseGraphicsPreset.STANDARD, midPlan.basePreset)
        assertEquals(2, midPlan.qualityTier)
        assertEquals(CycleKit3dQualityTier.TIER_2_STANDARD, midTier)
    }

    @Test
    fun sceneRoamDiagnosticToggleDefaultsOffAndPersistsAcrossReloads() {
        val backend = InMemoryPreferencesBackend()
        val store = CycleKitPreferencesStore(backend = backend)
        assertFalse(store.state.value.sceneRoamEnabled)

        store.setSceneRoamEnabled(true)
        assertTrue(store.state.value.sceneRoamEnabled)
        assertTrue(CycleKitPreferencesStore(backend = backend).state.value.sceneRoamEnabled)

        store.setSceneRoamEnabled(false)
        assertFalse(store.state.value.sceneRoamEnabled)
        assertFalse(CycleKitPreferencesStore(backend = backend).state.value.sceneRoamEnabled)
    }
}
