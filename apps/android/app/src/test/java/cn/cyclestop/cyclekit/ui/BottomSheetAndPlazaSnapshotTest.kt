package cn.cyclestop.cyclekit.ui

import cn.cyclestop.cyclekit.catalog.CatalogWorkout
import cn.cyclestop.cyclekit.catalog.CatalogWorkoutStep
import cn.cyclestop.cyclekit.ui.components.SheetViewportMath
import cn.cyclestop.cyclekit.ui.plaza.CoursePlazaModel
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class BottomSheetAndPlazaSnapshotTest {

    @Test
    fun sheetViewportMathAdaptsProportionallyAcrossAllTabletSizesAndSplitScreen() {
        // 1. 8" compact tablet (safeH = 480dp, gesture bar = 23dp -> boxMaxH = 503dp)
        val b480 = SheetViewportMath.resolveBottomSheetBudgetDp(
            availableHeightDp = 480f + 23f,
            navBarBottomDp = 23f,
            maxHeightFraction = 0.88f,
        )
        assertEquals(480f, b480.safeContentHeightDp, 0.01f)
        assertEquals(422.4f, b480.contentMaxHeightDp, 0.1f)
        assertEquals(445.4f, b480.surfaceMaxHeightDp, 0.1f)
        assertTrue(b480.contentMaxHeightDp <= 480f - 24f)

        // Verify 3-button nav bar (48dp) yields identical contentMaxHeight for the same safeContentH
        val b480ThreeBtn = SheetViewportMath.resolveBottomSheetBudgetDp(
            availableHeightDp = 480f + 48f,
            navBarBottomDp = 48f,
            maxHeightFraction = 0.88f,
        )
        assertEquals(b480.contentMaxHeightDp, b480ThreeBtn.contentMaxHeightDp, 0.01f)
        assertEquals(b480.contentMaxHeightDp + 48f, b480ThreeBtn.surfaceMaxHeightDp, 0.01f)

        // 2. OPPO Pad Mini (safeH = 593dp, gesture bar = 23dp)
        val b593 = SheetViewportMath.resolveBottomSheetBudgetDp(
            availableHeightDp = 593f + 23f,
            navBarBottomDp = 23f,
            maxHeightFraction = 0.88f,
        )
        assertEquals(521.84f, b593.contentMaxHeightDp, 0.1f)
        val b593Secondary = SheetViewportMath.resolveBottomSheetBudgetDp(
            availableHeightDp = 593f + 23f,
            navBarBottomDp = 23f,
            maxHeightFraction = 0.86f,
        )
        assertEquals(509.98f, b593Secondary.contentMaxHeightDp, 0.1f)

        // 3. 11" mainstream tablet (safeH = 720dp)
        val b720 = SheetViewportMath.resolveBottomSheetBudgetDp(
            availableHeightDp = 720f + 23f,
            navBarBottomDp = 23f,
            maxHeightFraction = 0.86f,
        )
        assertEquals(619.2f, b720.contentMaxHeightDp, 0.1f)

        // 4. 13" large tablet (safeH = 880dp -> clamps cleanly to 740dp ceiling)
        val b880 = SheetViewportMath.resolveBottomSheetBudgetDp(
            availableHeightDp = 880f + 23f,
            navBarBottomDp = 23f,
            maxHeightFraction = 0.88f,
        )
        assertEquals(740f, b880.contentMaxHeightDp, 0.01f)
        assertEquals(763f, b880.surfaceMaxHeightDp, 0.01f)

        // 5. Extreme split-screen (safeH = 360dp -> clamps cleanly at minHeight 320dp <= 336dp ceiling)
        val b360 = SheetViewportMath.resolveBottomSheetBudgetDp(
            availableHeightDp = 360f + 23f,
            navBarBottomDp = 23f,
            maxHeightFraction = 0.88f,
        )
        assertEquals(320f, b360.contentMaxHeightDp, 0.01f)
        assertTrue(b360.contentMaxHeightDp <= 360f - 24f)

        // Centered Modal (Settings / History: 0.84f, coerceIn 340..720, verticalMargin 24dp)
        assertEquals(336f, SheetViewportMath.resolveCenteredModalMaxHeightDp(360f), 0.1f)
        assertEquals(403.2f, SheetViewportMath.resolveCenteredModalMaxHeightDp(480f), 0.1f)
        assertEquals(498.12f, SheetViewportMath.resolveCenteredModalMaxHeightDp(593f), 0.1f)
        assertEquals(604.8f, SheetViewportMath.resolveCenteredModalMaxHeightDp(720f), 0.1f)
        assertEquals(720f, SheetViewportMath.resolveCenteredModalMaxHeightDp(880f), 0.01f)

        // Top Pull-Down Sheet (0.80f, coerceIn 300..660, bottomMargin 24dp)
        assertEquals(300f, SheetViewportMath.resolveTopSheetMaxHeightDp(360f), 0.1f)
        assertEquals(384f, SheetViewportMath.resolveTopSheetMaxHeightDp(480f), 0.1f)
        assertEquals(474.4f, SheetViewportMath.resolveTopSheetMaxHeightDp(593f), 0.1f)
        assertEquals(576f, SheetViewportMath.resolveTopSheetMaxHeightDp(720f), 0.1f)
        assertEquals(660f, SheetViewportMath.resolveTopSheetMaxHeightDp(880f), 0.01f)

        // Segment Explore row-snapped 38% peek across all 5 heights:
        // - 360dp split-screen: clamped strictly below contentMaxHeight - 76dp (320 - 76 = 244dp)
        val grid360 = SheetViewportMath.resolveSegmentExploreGridHeightDp(
            safeContentHeightDp = 360f,
            contentMaxHeightDp = b360.contentMaxHeightDp,
        )
        assertEquals(244f, grid360, 0.1f)

        // - 480dp (8") & 593dp (Pad Mini): 2 full rows + 38% row 3 peek = 314.08dp
        val b480Explore = SheetViewportMath.resolveBottomSheetBudgetDp(480f + 23f, 23f, 0.86f)
        val grid480 = SheetViewportMath.resolveSegmentExploreGridHeightDp(
            safeContentHeightDp = 480f,
            contentMaxHeightDp = b480Explore.contentMaxHeightDp,
        )
        assertEquals(314.08f, grid480, 0.1f)

        val grid593 = SheetViewportMath.resolveSegmentExploreGridHeightDp(
            safeContentHeightDp = 593f,
            contentMaxHeightDp = b593Secondary.contentMaxHeightDp,
        )
        assertEquals(314.08f, grid593, 0.1f)

        // - 720dp (11"): 3 full rows + 38% row 4 peek = 442.08dp
        val grid720 = SheetViewportMath.resolveSegmentExploreGridHeightDp(
            safeContentHeightDp = 720f,
            contentMaxHeightDp = b720.contentMaxHeightDp,
        )
        assertEquals(442.08f, grid720, 0.1f)

        // - 880dp (13"): 4 full rows + 38% row 5 peek = 570.08dp
        val grid880 = SheetViewportMath.resolveSegmentExploreGridHeightDp(
            safeContentHeightDp = 880f,
            contentMaxHeightDp = b880.contentMaxHeightDp,
        )
        assertEquals(570.08f, grid880, 0.1f)

        // Drag-to-dismiss thresholds
        assertFalse(SheetViewportMath.shouldDismissOnDragRelease(offsetPx = 80f, sheetHeightPx = 500f, velocityPxPerSec = 100f, velocityThresholdPxPerSec = 880f))
        assertTrue(SheetViewportMath.shouldDismissOnDragRelease(offsetPx = 130f, sheetHeightPx = 500f, velocityPxPerSec = 0f, velocityThresholdPxPerSec = 880f))
        assertTrue(SheetViewportMath.shouldDismissOnDragRelease(offsetPx = 20f, sheetHeightPx = 500f, velocityPxPerSec = 950f, velocityThresholdPxPerSec = 880f))
    }

    @Test
    fun plazaCatalogSnapshotPrecomputes245WorkoutsFastWithPrecompiledRegexes() {
        val categories = listOf("ENDURANCE", "TEMPO", "SWEET_SPOT", "THRESHOLD", "VO2_MAX", "ANAEROBIC", "CLIMBING", "TECHNIQUE", "RECOVERY")
        val workouts = List(245) { idx ->
            val cat = categories[idx % categories.size]
            val steps = List(14) { sIdx ->
                CatalogWorkoutStep(
                    id = "wk-$idx-s-$sIdx",
                    name = if (sIdx % 3 == 0) "Z3-Z4 间歇主段 ${sIdx + 1}" else "稳定输出 ${sIdx + 1}",
                    durationSeconds = 240,
                    targetPowerFraction = 0.65 + (sIdx % 4) * 0.10,
                    phase = when (sIdx) {
                        0 -> "WARMUP"
                        13 -> "COOLDOWN"
                        else -> if (sIdx % 2 == 0) "WORK" else "RECOVERY"
                    },
                )
            }
            CatalogWorkout(
                id = "wk-$idx",
                title = "训练课程 #$idx (SST Z4)",
                category = cat,
                description = "结构化课程 $idx",
                durationSeconds = 3360,
                estimatedLoadPoints = 55 + (idx % 40),
                primaryZone = (idx % 6) + 1,
                intensityFactor = 0.72 + (idx % 5) * 0.06,
                steps = steps,
                rawJson = "{}",
                keyStructure = "3 × 10min · 88% FTP",
                workoutFocus = listOf(cat),
                catalogRank = idx + 1,
            )
        }

        val startNs = System.nanoTime()
        val snapshot = CoursePlazaModel.buildCatalogSnapshot(workouts)
        val elapsedMs = (System.nanoTime() - startNs) / 1_000_000L

        assertEquals(245, snapshot.plazaWorkouts.size)
        assertEquals(245, snapshot.modeById.size)
        assertEquals(6, snapshot.coreItems.size)
        assertEquals(4, snapshot.leftBounceItems.size)
        assertEquals(5, snapshot.rightBounceItems.size)
        assertTrue(snapshot.categories.first() == "全部")
        assertTrue(snapshot.ladderByThemeId.size == CoursePlazaModel.PLAZA_THEMES.size)

        // Verify regex sanitization stripped raw zone tokens & legacy abbreviations
        val first = snapshot.plazaWorkouts.first()
        assertFalse(first.displayName.contains("SST"))
        assertFalse(first.displayName.contains("Z4"))
        assertTrue(first.displayName.contains("甜区"))

        // Precompiled regex + single-pass snapshot on 245 workouts should complete comfortably under 1500ms even on slow CI JVMs
        assertTrue("Expected fast snapshot build (<1500ms), took ${elapsedMs}ms", elapsedMs < 1500L)
    }
}
