package cn.cyclestop.cyclekit.ui

import cn.cyclestop.cyclekit.packs.OpenPackValidator
import cn.cyclestop.cyclekit.ride.RideUiSnapshot
import cn.cyclestop.cyclekit.ui.components.DeclarativeHudViewportMath
import cn.cyclestop.cyclekit.ui.components.HudRectDp
import cn.cyclestop.cyclekit.ui.components.HudTelemetryProjector
import cn.cyclestop.cyclekit.ui.components.TelemetryFieldState
import cn.cyclestop.cyclekit.ui.theme.InRideSettingsDrawerLayoutMath
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.nio.charset.StandardCharsets

class DeclarativeCockpitHudAndSafetyTest {

    private fun resolveAppDir(): File {
        val cwd = File(System.getProperty("user.dir") ?: ".").canonicalFile
        return when {
            File(cwd, "src/main/java").isDirectory -> cwd
            File(cwd, "app/src/main/java").isDirectory -> File(cwd, "app")
            else -> File(cwd, "apps/android/app")
        }
    }

    @Test
    fun telemetryProjectionDistinguishesDisconnectedMissingStaleZeroAndLiveWithoutMutatingUpstream() {
        // 1. Disconnected (no trainer, no HR, seq == 0)
        val disconnected = RideUiSnapshot()
        val pDisconnected = HudTelemetryProjector.projectImmutable(disconnected, progressFraction01 = null, nowMonoMs = 1_000L)
        assertEquals(TelemetryFieldState.DISCONNECTED, pDisconnected.powerW.state)
        assertEquals("--", pDisconnected.powerW.formattedText)
        assertEquals(TelemetryFieldState.DISCONNECTED, pDisconnected.heartRateBpm.state)
        assertEquals(TelemetryFieldState.DISCONNECTED, pDisconnected.cadenceRpm.state)
        assertEquals(TelemetryFieldState.DISCONNECTED, pDisconnected.speedKmh.state)
        assertEquals(TelemetryFieldState.MISSING, pDisconnected.progress01.state)
        assertEquals(TelemetryFieldState.ZERO, pDisconnected.elapsedSec.state)
        assertEquals("00:00", pDisconnected.elapsedSec.formattedText)

        // 2. True zero values (connected, current, 0W / 0rpm / 0.0 km/h / 0.0% / 0%)
        val zeroSnap = RideUiSnapshot(
            seq = 5L,
            trainerAddress = "AA:BB:CC:DD:EE:01",
            hrAddress = "AA:BB:CC:DD:EE:02",
            powerW = 0,
            powerCurrent = true,
            powerAgeSec = 0.2,
            cadenceRpm = 0,
            cadenceCurrent = true,
            cadenceAgeSec = 0.2,
            heartRateBpm = 0,
            hrCurrent = true,
            hrAgeSec = 0.5,
            speedMps = 0.0,
            speedCurrent = true,
            gradePct = 0.0,
            elapsedSeconds = 0.0,
        )
        val pZero = HudTelemetryProjector.projectImmutable(zeroSnap, progressFraction01 = 0.0, nowMonoMs = 2_000L)
        assertEquals(TelemetryFieldState.ZERO, pZero.powerW.state)
        assertEquals("0", pZero.powerW.formattedText)
        assertEquals(TelemetryFieldState.ZERO, pZero.cadenceRpm.state)
        assertEquals("0", pZero.cadenceRpm.formattedText)
        assertEquals(TelemetryFieldState.ZERO, pZero.speedKmh.state)
        assertEquals("0.0", pZero.speedKmh.formattedText)
        assertEquals(TelemetryFieldState.ZERO, pZero.gradePct.state)
        assertEquals("0.0%", pZero.gradePct.formattedText)
        assertEquals(TelemetryFieldState.ZERO, pZero.progress01.state)
        assertEquals("0%", pZero.progress01.formattedText)

        // 3. Stale / expired values (power/cadence > 2.5s, HR > 5.0s)
        val staleSnap = zeroSnap.copy(
            seq = 8L,
            powerW = 240,
            powerAgeSec = 3.2,
            cadenceRpm = 88,
            cadenceAgeSec = 2.9,
            heartRateBpm = 152,
            hrAgeSec = 6.1,
            speedCurrent = false,
            powerCurrent = false,
        )
        val pStale = HudTelemetryProjector.projectImmutable(staleSnap, progressFraction01 = 0.42, nowMonoMs = 3_000L)
        assertEquals(TelemetryFieldState.STALE, pStale.powerW.state)
        assertEquals("--", pStale.powerW.formattedText)
        assertEquals(TelemetryFieldState.STALE, pStale.cadenceRpm.state)
        assertEquals(TelemetryFieldState.STALE, pStale.heartRateBpm.state)
        assertEquals(TelemetryFieldState.STALE, pStale.speedKmh.state)

        // 4. Live values including required elapsedSec and optional speedKmh
        val liveSnap = RideUiSnapshot(
            seq = 12L,
            trainerAddress = "AA:BB:CC:DD:EE:01",
            hrAddress = "AA:BB:CC:DD:EE:02",
            powerW = 265,
            powerCurrent = true,
            powerAgeSec = 0.1,
            cadenceRpm = 92,
            cadenceCurrent = true,
            cadenceAgeSec = 0.1,
            heartRateBpm = 158,
            hrCurrent = true,
            hrAgeSec = 0.4,
            speedMps = 10.0,
            speedCurrent = true,
            gradePct = 5.8,
            elapsedSeconds = 125.0,
        )
        val pLive = HudTelemetryProjector.projectImmutable(liveSnap, progressFraction01 = 0.65, nowMonoMs = 4_000L)
        assertEquals(TelemetryFieldState.LIVE, pLive.elapsedSec.state)
        assertEquals("02:05", pLive.elapsedSec.formattedText)
        assertEquals(TelemetryFieldState.LIVE, pLive.powerW.state)
        assertEquals("265", pLive.powerW.formattedText)
        assertEquals(TelemetryFieldState.LIVE, pLive.heartRateBpm.state)
        assertEquals("158", pLive.heartRateBpm.formattedText)
        assertEquals(TelemetryFieldState.LIVE, pLive.cadenceRpm.state)
        assertEquals("92", pLive.cadenceRpm.formattedText)
        assertEquals(TelemetryFieldState.LIVE, pLive.speedKmh.state)
        assertEquals("36.0", pLive.speedKmh.formattedText)
        assertEquals(TelemetryFieldState.LIVE, pLive.gradePct.state)
        assertEquals("+5.8%", pLive.gradePct.formattedText)
        assertEquals(TelemetryFieldState.LIVE, pLive.progress01.state)
        assertEquals("65%", pLive.progress01.formattedText)

        // Upstream snapshot remains untouched
        assertEquals(265, liveSnap.powerW)
        assertEquals(12L, liveSnap.seq)
    }

    @Test
    fun hudProjectorEnforcesMax10HzThrottleAndMonotonicGuard() {
        // Even if caller requests 60Hz, projector clamps strictly to <= 10Hz (>= 100ms interval)
        val projector = HudTelemetryProjector(requestedRefreshHz = 60.0)
        assertEquals(10.0, projector.effectiveRefreshHz, 0.001)
        assertTrue(projector.minIntervalMs >= 100L)

        val base = RideUiSnapshot(
            seq = 10L,
            trainerAddress = "AA:BB:CC:DD:EE:01",
            powerW = 200,
            powerCurrent = true,
            powerAgeSec = 0.1,
            elapsedSeconds = 10.0,
        )
        val p0 = projector.offer(base, 0.1, nowMonoMs = 1_000L)
        assertEquals("200", p0.powerW.formattedText)

        // 50ms later (20Hz tick) -> throttled and buffered as trailing frame (never lost!)
        val pThrottled = projector.offer(base.copy(seq = 11L, powerW = 230), 0.12, nowMonoMs = 1_050L)
        assertEquals("200", pThrottled.powerW.formattedText)
        assertEquals(10L, pThrottled.seq)
        assertTrue(projector.hasPendingTrailingFrame())

        // Trailing frame flushes cleanly on periodic tick once minIntervalMs (>=100ms) elapses
        val pFlushed = projector.tick(nowMonoMs = 1_110L)
        assertNotNull(pFlushed)
        assertEquals("230", pFlushed!!.powerW.formattedText)
        assertEquals(11L, pFlushed.seq)
        assertFalse(projector.hasPendingTrailingFrame())

        // Backward monotonic timestamp or backward sequence -> rejected cleanly
        val pBackwardTs = projector.offer(base.copy(seq = 13L, powerW = 300), 0.2, nowMonoMs = 1_080L)
        assertEquals("230", pBackwardTs.powerW.formattedText)
        val pBackwardSeq = projector.offer(base.copy(seq = 9L, powerW = 310), 0.2, nowMonoMs = 1_300L)
        assertEquals("230", pBackwardSeq.powerW.formattedText)

        // Disconnect / frozen-seq test: seq completely stops advancing; periodic tick transitions
        // power/cadence/speed to STALE after >2.5s and HR to STALE after >5.0s!
        val hrLive = base.copy(
            seq = 14L,
            hrAddress = "AA:BB:CC:DD:EE:02",
            powerW = 250,
            powerCurrent = true,
            powerAgeSec = 0.0,
            cadenceRpm = 90,
            cadenceCurrent = true,
            cadenceAgeSec = 0.0,
            heartRateBpm = 155,
            hrCurrent = true,
            hrAgeSec = 0.0,
            speedMps = 9.0,
            speedCurrent = true,
        )
        val pFresh = projector.offer(hrLive, 0.25, nowMonoMs = 2_000L)
        assertEquals(TelemetryFieldState.LIVE, pFresh.powerW.state)
        assertEquals(TelemetryFieldState.LIVE, pFresh.heartRateBpm.state)
        assertEquals(TelemetryFieldState.LIVE, pFresh.speedKmh.state)

        // 2.7s later with ZERO new upstream snapshots -> power/cadence/speed become STALE, HR stays LIVE
        val pAfter2700 = projector.tick(nowMonoMs = 4_700L)
        assertNotNull(pAfter2700)
        assertEquals(TelemetryFieldState.STALE, pAfter2700!!.powerW.state)
        assertEquals("--", pAfter2700.powerW.formattedText)
        assertEquals(TelemetryFieldState.STALE, pAfter2700.cadenceRpm.state)
        assertEquals(TelemetryFieldState.STALE, pAfter2700.speedKmh.state)
        assertEquals(TelemetryFieldState.LIVE, pAfter2700.heartRateBpm.state)

        // 5.2s after last live tick with ZERO new upstream snapshots -> HR also becomes STALE
        val pAfter5200 = projector.tick(nowMonoMs = 7_200L)
        assertNotNull(pAfter5200)
        assertEquals(TelemetryFieldState.STALE, pAfter5200!!.heartRateBpm.state)
        assertEquals("--", pAfter5200.heartRateBpm.formattedText)
    }

    @Test
    fun declarativeHudViewportMathGuaranteesZeroCollisionWithToolbarDrawerFpsAndSafetyDock() {
        val scenarios = listOf(
            // Wide tablet, drawer closed
            Triple(1280.0, 800.0, false),
            // Standard 960dp tablet, A2+A1 drawer OPEN + FPS pill + safety alert
            Triple(960.0, 600.0, true),
            // Narrow split/phone screen, drawer OPEN -> compact fallback
            Triple(420.0, 700.0, true),
            // Compact landscape screen
            Triple(560.0, 380.0, false),
        )
        for ((w, h, drawerOpen) in scenarios) {
            val drawerLayout = InRideSettingsDrawerLayoutMath.resolve(
                viewportWidthDp = w,
                viewportHeightDp = h,
                topToolbarBottomDp = 60.0,
                topToolbarHeightDp = 56.0,
                middleBandHeightDp = maxOf(240.0, h - 120.0),
                gaugeWidthDp = 196.0,
                gaugeTotalHeightDp = 242.0,
                sideInsetDp = 12.0,
                isSegmentMode = true,
                isMinimalMode = false,
                bottomDockReservedHeightDp = 124.0,
            )
            val plan = DeclarativeHudViewportMath.resolve(
                viewportWidthDp = w,
                viewportHeightDp = h,
                settingsDrawerOpen = drawerOpen,
                drawerWidthDp = drawerLayout.widthDp,
                drawerTrailingOffsetDp = drawerLayout.trailingOffsetDp,
                drawerTopOffsetDp = drawerLayout.topOffsetDp,
                drawerHeightDp = drawerLayout.maxHeightDp,
                showFpsPill = true,
                bottomSafetyDockHeightDp = 124.0,
                safetyAlertOrPausedVisible = true,
            )
            val hudRect = plan.hudRect
            val topRightToolbarRect = HudRectDp(
                left = w - DeclarativeHudViewportMath.TOP_TOOLBAR_WIDTH_DP - 12.0,
                top = 0.0,
                right = w,
                bottom = DeclarativeHudViewportMath.TOP_TOOLBAR_HEIGHT_DP,
            )
            val bottomSafetyDockRect = HudRectDp(
                left = 0.0,
                top = h - 124.0,
                right = w,
                bottom = h,
            )
            val fpsPillRect = HudRectDp(
                left = 12.0,
                top = h - 124.0 - DeclarativeHudViewportMath.FPS_PILL_HEIGHT_DP - 8.0,
                right = 150.0,
                bottom = h - 124.0 - 8.0,
            )
            assertFalse("HUD collided with top-right toolbar at ${w}x${h}", hudRect.overlaps(topRightToolbarRect))
            assertFalse("HUD collided with bottom safety dock at ${w}x${h}", hudRect.overlaps(bottomSafetyDockRect))
            assertFalse("HUD collided with FPS pill at ${w}x${h}", hudRect.overlaps(fpsPillRect))
            if (drawerOpen) {
                val drawerRect = HudRectDp(
                    left = w - drawerLayout.trailingOffsetDp - drawerLayout.widthDp,
                    top = drawerLayout.topOffsetDp,
                    right = w - drawerLayout.trailingOffsetDp,
                    bottom = drawerLayout.topOffsetDp + drawerLayout.maxHeightDp,
                )
                assertFalse("HUD collided with A2+A1 settings drawer at ${w}x${h}", hudRect.overlaps(drawerRect))
            }
            if (w < 600.0) {
                assertTrue("Narrow screen ${w}x${h} must enter compactFallback", plan.compactFallback)
            }
        }
    }

    @Test
    fun ringWidgetNormalizationAndCanvasArcRenderingAreWired() {
        val livePower = HudTelemetryProjector.projectImmutable(
            RideUiSnapshot(seq = 1L, trainerAddress = "AA:BB", powerW = 200, powerCurrent = true, powerAgeSec = 0.1),
            progressFraction01 = 0.5,
            nowMonoMs = 1_000L,
        )
        assertEquals(0.5f, HudTelemetryProjector.normalizeRingFraction("powerW", livePower.powerW), 0.01f)
        assertEquals(0.5f, HudTelemetryProjector.normalizeRingFraction("progress01", livePower.progress01), 0.01f)
        assertEquals(0f, HudTelemetryProjector.normalizeRingFraction("heartRateBpm", livePower.heartRateBpm), 0.001f)
    }

    @Test
    fun hudValidatorRejectsBlurHighHzLowContrastMissingElapsedSecForbiddenTermsAndSafetyOverlap() {
        val validHudFile = File(resolveAppDir(), "../../../spec/asset-packs/v0.1/vectors/valid/hud-minimal/hud.json").canonicalFile
        val baseJson = validHudFile.readText(StandardCharsets.UTF_8)

        // Valid baseline passes
        val validOutcome = OpenPackValidator.validateHudEntry(JSONObject(baseJson))
        assertTrue("Expected valid HUD vector to pass", validOutcome is OpenPackValidator.ValidationOutcome.Valid)

        // 1. Non-zero blur rejected
        val blurObj = JSONObject(baseJson).apply {
            getJSONObject("effects").put("blurPx", 4)
        }
        assertTrue(OpenPackValidator.validateHudEntry(blurObj) is OpenPackValidator.ValidationOutcome.Invalid)

        // 2. Refresh rate > 10Hz rejected
        val fastObj = JSONObject(baseJson).apply {
            getJSONObject("performance").put("refreshHz", 20)
        }
        assertTrue(OpenPackValidator.validateHudEntry(fastObj) is OpenPackValidator.ValidationOutcome.Invalid)

        // 3. Missing elapsedSec rejected
        val noElapsedObj = JSONObject(baseJson).apply {
            getJSONObject("telemetryContract").put("requiredFields", JSONArray(listOf("powerW")))
        }
        assertTrue(OpenPackValidator.validateHudEntry(noElapsedObj) is OpenPackValidator.ValidationOutcome.Invalid)

        // 4. Safety top layer overlap / hide / rebind rejected
        val unsafeTopLayer = JSONObject(baseJson).apply {
            getJSONObject("viewportCoordination").getJSONObject("safetyTopLayer").put("allowOverlap", true)
        }
        assertTrue(OpenPackValidator.validateHudEntry(unsafeTopLayer) is OpenPackValidator.ValidationOutcome.Invalid)

        // 5. Low contrast text rejected (< 4.5:1)
        val lowContrast = JSONObject(baseJson).apply {
            getJSONObject("typography").put("textColor", "#1E293B")
        }
        assertTrue(OpenPackValidator.validateHudEntry(lowContrast) is OpenPackValidator.ValidationOutcome.Invalid)

        // 6. Legacy forbidden abbreviation in label rejected
        val legacyTerm = JSONObject(baseJson).apply {
            val widgets = getJSONArray("widgets")
            for (i in 0 until widgets.length()) {
                val w = widgets.getJSONObject(i)
                if (w.optString("kind") == "label") {
                    w.put("text", "T" + "S" + "S 85")
                }
            }
        }
        val legacyOutcome = OpenPackValidator.validateHudEntry(legacyTerm)
        assertTrue(legacyOutcome is OpenPackValidator.ValidationOutcome.Invalid)
        assertEquals("HUD_FORBIDDEN_TERMINOLOGY", (legacyOutcome as OpenPackValidator.ValidationOutcome.Invalid).code)
    }

    @Test
    fun declarativeHudHasZeroBleWriteAccessAndCockpitLocksHostSafetyTopLayer() {
        val appDir = resolveAppDir()
        val hudSrc = File(
            appDir,
            "src/main/java/cn/cyclestop/cyclekit/ui/components/DeclarativeCockpitHud.kt"
        ).readText(StandardCharsets.UTF_8)

        // Declarative HUD MUST NOT touch any BLE write or resistance control interface
        val forbiddenBleTokens = listOf(
            "BleTransportPort",
            "setErgTargetWatts",
            "setSimGradePercent",
            "releaseTrainerControl",
            "RideServiceConnection",
            "Modifier.blur",
            "RenderEffect",
        )
        for (token in forbiddenBleTokens) {
            assertFalse("DeclarativeCockpitHud must not reference $token", hudSrc.contains(token))
        }
        // Must use monotonic SystemClock.elapsedRealtime() (never wall clock System.currentTimeMillis())
        // and draw real Canvas arc geometry for kind == "ring".
        assertTrue(hudSrc.contains("SystemClock.elapsedRealtime()"))
        assertFalse(hudSrc.contains("System.currentTimeMillis()"))
        assertTrue(hudSrc.contains("drawArc("))

        // RideCockpitScreen makes activeHudPack MUTUALLY EXCLUSIVE with legacy 3D HUD instruments,
        // locks host safety top layer at zIndex(10f), preserves >=12dp pause/end gap,
        // 48dp touch targets, A2+A1 settings drawer, and zero-blur CockpitFpsPill.
        val cockpitSrc = File(
            appDir,
            "src/main/java/cn/cyclestop/cyclekit/ui/RideCockpitScreen.kt"
        ).readText(StandardCharsets.UTF_8)
        assertTrue(cockpitSrc.contains("if (activeHudPack != null)"))
        assertTrue(cockpitSrc.contains("Cockpit3dDeclarativeHudHost("))
        assertTrue(cockpitSrc.contains("DeclarativeHudViewportMath.resolve("))
        assertTrue(cockpitSrc.contains("zIndex(10f)"))
        assertTrue(cockpitSrc.contains("DeclarativeHudOverlay"))
        assertTrue(cockpitSrc.contains("InRideSettingsDrawerLayoutMath"))
        assertTrue(cockpitSrc.contains("CockpitFpsPill"))
        assertTrue(cockpitSrc.contains("HoldToEndButton"))
        assertTrue(cockpitSrc.contains("min = 48.dp"))

        val fpsPillSrc = File(
            appDir,
            "src/main/java/cn/cyclestop/cyclekit/ui/components/CockpitFpsPill.kt"
        ).readText(StandardCharsets.UTF_8)
        val fpsPillCodeOnly = fpsPillSrc
            .replace(Regex("/\\*[\\s\\S]*?\\*/"), "")
            .replace(Regex("//.*"), "")
        assertFalse(fpsPillCodeOnly.contains("Modifier.blur"))
        assertFalse(fpsPillCodeOnly.contains("RenderEffect"))
        assertFalse(fpsPillCodeOnly.contains(".clickable"))
    }
}
