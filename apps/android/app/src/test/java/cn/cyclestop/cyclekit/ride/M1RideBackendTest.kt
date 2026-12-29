package cn.cyclestop.cyclekit.ride

import cn.cyclestop.cyclekit.Distribution

import cn.cyclestop.cyclekit.ble.BleUuidConstants
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class M1RideBackendTest {

    @get:Rule
    val tempFolder = TemporaryFolder()

    @Test
    fun scansPendingWalCountAndLastFinishedFitWithReadyMarker() {
        val root = tempFolder.newFolder(Distribution.DATA)
        val guestDir = File(root, "guest/recordings").apply { mkdirs() }

        assertEquals(0, RideForegroundService.scanPendingWalCount(root))
        assertNull(RideForegroundService.scanLastFinishedRideJson(root))

        File(guestDir, "ride-1.recording.ndjson").writeText("{}\n")
        File(guestDir, "ride-2.recording.ndjson").writeText("{}\n")
        assertEquals(2, RideForegroundService.scanPendingWalCount(root))

        val olderFit = File(guestDir, "2026-12-18-old.fit").apply {
            writeBytes(ByteArray(128))
            setLastModified(1_700_000_000_000L)
        }
        val newerFit = File(guestDir, "2026-12-19-fixture.fit").apply {
            writeBytes(ByteArray(512))
            setLastModified(1_700_000_050_000L)
        }
        val readyMarker = File("${newerFit.absolutePath}.ready").apply {
            writeText("ready")
        }

        val summaryRaw = RideForegroundService.scanLastFinishedRideJson(root)
        assertNotNull(summaryRaw)
        val obj = JSONObject(summaryRaw!!)
        assertEquals(newerFit.absolutePath, obj.getString("fitPath"))
        assertEquals(newerFit.absolutePath, obj.getString("fitFilePath"))
        assertEquals("2026-12-19-fixture", obj.getString("activityId"))
        assertEquals("2026-12-19-fixture.fit", obj.getString("fileName"))
        assertEquals(512L, obj.getLong("sizeBytes"))
        assertTrue(obj.getBoolean("hasReadyMarker"))
        assertEquals(readyMarker.absolutePath, obj.getString("readyMarkerPath"))
        assertTrue(olderFit.exists())
    }

    @Test
    fun failClosedClientBlocksAllNewM1ControlAndAuxConnects() {
        val client = FailClosedCycleKitEngineClient("test_unavailable")
        assertFalse(client.isNativeRustActive)
        assertFalse(client.isControllableEnabled())
        assertFalse(client.setControllableEnabled(true))
        assertNull(client.trainerQuirkProfile())

        var threwCps = false
        try {
            client.connectCpsSensor("AA:BB:CC:DD:EE:01")
        } catch (_: IllegalStateException) {
            threwCps = true
        }
        assertTrue(threwCps)

        var threwCsc = false
        try {
            client.connectCscSensor("AA:BB:CC:DD:EE:02")
        } catch (_: IllegalStateException) {
            threwCsc = true
        }
        assertTrue(threwCsc)

        var threwSim = false
        try {
            client.setSimGradePercent(5.0)
        } catch (_: IllegalStateException) {
            threwSim = true
        }
        assertTrue(threwSim)

        var threwSimGuarded = false
        try {
            client.setSimGradePercentGuarded(5.0, controlEpoch = 1L)
        } catch (_: IllegalStateException) {
            threwSimGuarded = true
        }
        assertTrue(threwSimGuarded)

        var threwManual = false
        try {
            client.setManualLevel(3)
        } catch (_: IllegalStateException) {
            threwManual = true
        }
        assertTrue(threwManual)

        var threwManualGuarded = false
        try {
            client.setManualLevelGuarded(3, controlEpoch = 1L)
        } catch (_: IllegalStateException) {
            threwManualGuarded = true
        }
        assertTrue(threwManualGuarded)

        val snap = JSONObject(client.getEngineSnapshotJson())
        assertTrue(snap.getBoolean("failClosed"))
        val wal = JSONObject(client.recoverPendingWalJson())
        assertTrue(wal.getBoolean("failClosed"))
    }

    @Test
    fun bleUuidConstantsIncludeFecCpsAndCscUuids() {
        assertEquals("6e40fec1-b5a3-f393-e0a9-e50e24dcca9e", BleUuidConstants.FEC_SERVICE_UUID.toString())
        assertEquals("6e40fec2-b5a3-f393-e0a9-e50e24dcca9e", BleUuidConstants.FEC_TX_UUID.toString())
        assertEquals("6e40fec3-b5a3-f393-e0a9-e50e24dcca9e", BleUuidConstants.FEC_RX_UUID.toString())
        assertEquals("00001818-0000-1000-8000-00805f9b34fb", BleUuidConstants.CPS_SERVICE_UUID.toString())
        assertEquals("00002a63-0000-1000-8000-00805f9b34fb", BleUuidConstants.CPS_MEASUREMENT_UUID.toString())
        assertEquals("00001816-0000-1000-8000-00805f9b34fb", BleUuidConstants.CSC_SERVICE_UUID.toString())
        assertEquals("00002a5b-0000-1000-8000-00805f9b34fb", BleUuidConstants.CSC_MEASUREMENT_UUID.toString())
    }
}
