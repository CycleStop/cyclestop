package cn.cyclestop.cyclekit.viewport

import cn.cyclestop.cyclekit.catalog.CatalogRoute
import cn.cyclestop.cyclekit.catalog.CatalogSegmentSector
import cn.cyclestop.cyclekit.catalog.CatalogWorkoutStep
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class GateProtocolTest {

    @Test
    fun `gatePlan encodes START, real SPLIT sectorEndsM, and FINISH`() {
        val route = CatalogRoute(
            id = "test-climb",
            worldId = "test-world",
            segmentId = "test-climb-short",
            title = "Test Climb",
            region = "Test",
            distanceMeters = 2585.0,
            elevationGainMeters = 150.0,
            avgGradePct = 5.8,
            maxGradePct = 9.2,
            hasTurnaround = false,
            featured = false,
            description = "",
            segmentStartMeters = 200.0,
            segmentEndMeters = 2785.0,
            totalTrackMeters = 5340.0,
            sectors = listOf(
                CatalogSegmentSector("s1", 0, "S1", 200.0, 1100.0, 900.0, 40.0, 4.4, 7.0),
                CatalogSegmentSector("s2", 1, "S2", 1100.0, 2050.0, 950.0, 60.0, 6.3, 8.5),
                CatalogSegmentSector("s3", 2, "S3", 2050.0, 2785.0, 735.0, 50.0, 6.8, 9.2)
            ),
            revision = 3
        )

        val plan = CycleKit3dGateProtocolBuilder.buildGatePlan(
            sessionEpoch = "epoch-1",
            seq = 1,
            route = route,
            leg = 0,
            effort = 2
        )
        val json = JSONObject(plan.toJsonString())
        assertEquals(1, json.getInt("v"))
        assertEquals("gatePlan", json.getString("type"))
        assertEquals("test-climb-short", json.getString("routeId"))
        assertEquals(200.0, json.getDouble("startM"), 1e-6)
        assertEquals(2785.0, json.getDouble("endM"), 1e-6)
        val sectors = json.getJSONArray("sectorEndsM")
        assertEquals(3, sectors.length())
        assertEquals(1100.0, sectors.getDouble(0), 1e-6)
        assertEquals(2050.0, sectors.getDouble(1), 1e-6)
        assertEquals(2785.0, sectors.getDouble(2), 1e-6)
    }

    @Test
    fun `gateStep encodes RAMP, FREE_RIDE, and final COMPLETE steps`() {
        val steps = listOf(
            CatalogWorkoutStep("w1", "Warmup", 60, 0.60, phase = "WARMUP"),
            CatalogWorkoutStep("w2", "Ramp", 90, 1.00, rampStartFraction = 0.85, rampEndFraction = 1.15, phase = "WORK"),
            CatalogWorkoutStep("w3", "Free", 60, 0.0, modePreset = "free_ride", phase = "FREE_RIDE")
        )

        val toRamp = CycleKit3dGateProtocolBuilder.buildGateStep(
            sessionEpoch = "wk-1",
            seq = 2,
            poseSeq = 40L,
            workoutId = "wk-alpha",
            steps = steps,
            stepIndex = 0,
            remainingS = 9.5,
            running = true,
            intensityPercent = 100
        )
        assertNotNull(toRamp)
        assertEquals("target", toRamp!!.nextKind)
        assertEquals("work", toRamp.phase)
        assertEquals(0.85, toRamp.targetRatio!!, 1e-6)
        assertEquals(1.15, toRamp.rampEndRatio!!, 1e-6)
        assertEquals(9500, toRamp.remainingMs)

        val toFree = CycleKit3dGateProtocolBuilder.buildGateStep(
            sessionEpoch = "wk-1",
            seq = 3,
            poseSeq = 50L,
            workoutId = "wk-alpha",
            steps = steps,
            stepIndex = 1,
            remainingS = 5.0,
            running = true
        )
        assertNotNull(toFree)
        assertEquals("free", toFree!!.nextKind)
        assertEquals("free", toFree.phase)
        assertNull(toFree.targetRatio)

        val toEnd = CycleKit3dGateProtocolBuilder.buildGateStep(
            sessionEpoch = "wk-1",
            seq = 4,
            poseSeq = 60L,
            workoutId = "wk-alpha",
            steps = steps,
            stepIndex = 2,
            remainingS = 3.0,
            running = true,
            transitionId = "tr-1",
            transitionRideM = 950.0,
            cause = "advance"
        )
        assertNotNull(toEnd)
        val endJson = JSONObject(toEnd!!.toJsonString())
        assertEquals("gateStep", endJson.getString("type"))
        assertEquals("end", endJson.getString("nextKind"))
        assertEquals("complete", endJson.getString("phase"))
        assertEquals("advance", endJson.getString("cause"))
        assertTrue(endJson.isNull("targetRatio"))
    }

    @Test
    fun `parses gatesV1 capability from boot_ready and ready inbound messages`() {
        val boot = CycleKit3dProtocol.parseInboundMessage("""{"type":"boot_ready","gatesV1":true}""")
        assertTrue(boot is CycleKit3dInboundMessage.BootReady)
        assertTrue((boot as CycleKit3dInboundMessage.BootReady).supportsGatesV1)

        val readyWithGates = CycleKit3dProtocol.parseInboundMessage(
            """{"type":"ready","worldId":"csp-synth-short-climb","tier":2,"renderer":"WebGL2","availableWorlds":[],"gatesV1":true}"""
        )
        assertTrue(readyWithGates is CycleKit3dInboundMessage.Ready)
        assertTrue((readyWithGates as CycleKit3dInboundMessage.Ready).supportsGatesV1)

        val legacyReady = CycleKit3dProtocol.parseInboundMessage(
            """{"type":"ready","worldId":"csp-synth-short-climb","tier":2,"renderer":"WebGL2","availableWorlds":[]}"""
        )
        assertTrue(legacyReady is CycleKit3dInboundMessage.Ready)
        assertFalse((legacyReady as CycleKit3dInboundMessage.Ready).supportsGatesV1)
    }
}
