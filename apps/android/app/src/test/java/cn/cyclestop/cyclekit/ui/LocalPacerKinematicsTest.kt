package cn.cyclestop.cyclekit.ui

import cn.cyclestop.cyclekit.catalog.CatalogRoute
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LocalPacerKinematicsTest {

    private fun sampleClimbRoute(): CatalogRoute = CatalogRoute(
        id = "csp-synth-short-climb",
        title = "精选短坡东向西",
        worldId = "synthetic-short-climb",
        segmentId = "csp-synth-short-climb",
        region = "杭州",
        distanceMeters = 1000.0,
        elevationGainMeters = 60.0,
        avgGradePct = 6.0,
        maxGradePct = 8.0,
        hasTurnaround = false,
        featured = true,
        description = "测试爬坡赛段",
        totalTrackMeters = 1200.0,
        segmentStartMeters = 200.0,
        segmentEndMeters = 1200.0,
        stepMeters = 100.0,
        profileGrade = floatArrayOf(0f, 0f, 6f, 6f, 6f, 6f, 6f, 6f, 6f, 6f, 6f, 6f, 6f),
    )

    @Test
    fun steadySpeedSolverIsMonotonicInPowerAndSlope() {
        val vLowPower = LocalPacerPhysics.solveSteadySpeedMps(watts = 150.0, gradePct = 6.0, riderWeightKg = 70.0)
        val vHighPower = LocalPacerPhysics.solveSteadySpeedMps(watts = 300.0, gradePct = 6.0, riderWeightKg = 70.0)
        assertTrue("Higher power must climb faster", vHighPower > vLowPower)

        val vFlat = LocalPacerPhysics.solveSteadySpeedMps(watts = 250.0, gradePct = 0.0, riderWeightKg = 70.0)
        val vSteep = LocalPacerPhysics.solveSteadySpeedMps(watts = 250.0, gradePct = 10.0, riderWeightKg = 70.0)
        assertTrue("Flat road must be faster than 10% climb at equal watts", vFlat > vSteep)
        assertTrue("Realistic flat speed at 250W ~9-11 m/s", vFlat in 8.0..12.5)
        assertTrue("Realistic 10% climb speed at 250W ~2.5-4.5 m/s", vSteep in 2.0..5.0)
    }

    @Test
    fun pacerDefaultsEnforceMaxFiveCountAndWkgBounds() {
        val list = mutableListOf<LocalPacerSpec>()
        repeat(5) {
            val next = LocalPacerDefaults.nextDefaultPacer(list)
            assertNotNull(next)
            list.add(next!!)
        }
        assertEquals(5, list.size)
        assertNull("6th pacer must be rejected", LocalPacerDefaults.nextDefaultPacer(list))
        assertEquals(LocalPacerDefaults.MIN_WKG, LocalPacerDefaults.clampWkg(0.5), 0.001)
        assertEquals(LocalPacerDefaults.MAX_WKG, LocalPacerDefaults.clampWkg(9.9), 0.001)
        assertEquals(3.3, LocalPacerDefaults.clampWkg(3.26), 0.001)
    }

    @Test
    fun engineHoldsDuringWarmupAdvancesDifferentiallyAndStopsAtFinishGate() {
        val route = sampleClimbRoute()
        val p1 = LocalPacerSpec(id = "p1", slot = 1, targetWkg = 2.5, colorHex = "#06B6D4")
        val p2 = LocalPacerSpec(id = "p2", slot = 2, targetWkg = 4.5, colorHex = "#F59E0B")
        val engine = LocalPacerKinematicsEngine(
            specs = listOf(p1, p2),
            route = route,
            riderWeightKg = 70.0,
        )

        // Inactive (warmup or paused) holds exactly at segmentStartMeters (200m)
        engine.step(dtSeconds = 0.5, active = false)
        assertEquals(200.0, engine.snapshotStates()[0].sMeters, 0.001)
        assertEquals(200.0, engine.snapshotStates()[1].sMeters, 0.001)

        // Advance 20 seconds -> faster pacer (4.5 W/kg) clearly pulls ahead of slower pacer (2.5 W/kg)
        repeat(100) { engine.step(dtSeconds = 0.2, active = true) }
        val mid = engine.snapshotStates()
        assertTrue(mid[0].sMeters > 200.0)
        assertTrue("4.5 W/kg pacer must lead 2.5 W/kg pacer", mid[1].sMeters > mid[0].sMeters)
        assertFalse(mid[1].completed)

        // Project to SquadPeer3d for 3D + Elevation dock reuse
        val peers = engine.toPeers3d(nowMs = 123456L)
        assertEquals(2, peers.size)
        assertTrue(peers.all { it.isLocalPacer })
        assertEquals("csp-synth-short-climb", peers[0].activeSegmentId)

        // Run until finish gate (1200m) -> stops cleanly and records finalSegmentSec
        repeat(2000) { engine.step(dtSeconds = 0.5, active = true) }
        val done = engine.snapshotStates()
        assertTrue(done[0].completed)
        assertTrue(done[1].completed)
        assertEquals(1200.0, done[0].sMeters, 0.1)
        assertEquals(1200.0, done[1].sMeters, 0.1)
        assertNotNull(done[0].finalSegmentSec)
        assertNotNull(done[1].finalSegmentSec)
        assertTrue(done[1].finalSegmentSec!! < done[0].finalSegmentSec!!)
    }
}
