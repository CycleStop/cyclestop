package cn.cyclestop.cyclekit.ble

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class FtmsFeatureParserTest {

    @Test
    fun parseDetectsErgAndSimTargetSettingBitsFromLittleEndianPayload() {
        // Octets 0..3: machine features = 0x0000_5687
        // Octets 4..7: target setting features = bit 3 (0x08 ERG) | bit 13 (0x2000 SIM) = 0x0000_2008
        val payload = byteArrayOf(
            0x87.toByte(), 0x56, 0x00, 0x00,
            0x08, 0x20, 0x00, 0x00,
        )

        val caps = FtmsFeatureParser.parse(payload)
        assertNotNull(caps)
        assertEquals(0x0000_5687L, caps!!.machineFeaturesBits)
        assertEquals(0x0000_2008L, caps.targetSettingFeaturesBits)
        assertTrue(caps.ergTargetSupported)
        assertTrue(caps.simParametersSupported)
    }

    @Test
    fun parseDetectsErgOnlyTrainerWithoutSimSupport() {
        // Octets 4..7: bit 3 set (ERG), bit 13 clear (no SIM) -> 0x0000_0008
        val payload = byteArrayOf(
            0x02, 0x40, 0x00, 0x00,
            0x08, 0x00, 0x00, 0x00,
        )

        val caps = FtmsFeatureParser.parse(payload)
        assertNotNull(caps)
        assertTrue(caps!!.ergTargetSupported)
        assertFalse(caps.simParametersSupported)
    }

    @Test
    fun parseReturnsNullForTruncatedPayload() {
        assertNull(FtmsFeatureParser.parse(byteArrayOf()))
        assertNull(FtmsFeatureParser.parse(byteArrayOf(0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07)))
    }

    @Test
    fun fallbackSimSupportFlagsKnownErgOnlyTrainersAndDefaultsModernDirectDriveToTrue() {
        assertFalse(FtmsFeatureParser.fallbackSimSupportForDeviceName("Tacx Flow Smart 1234"))
        assertFalse(FtmsFeatureParser.fallbackSimSupportForDeviceName("T2240"))
        assertFalse(FtmsFeatureParser.fallbackSimSupportForDeviceName("Tacx Vortex Smart"))

        assertTrue(FtmsFeatureParser.fallbackSimSupportForDeviceName("Wahoo KICKR CORE 7A8B"))
        assertTrue(FtmsFeatureParser.fallbackSimSupportForDeviceName("Magene T300 Plus"))
        assertTrue(FtmsFeatureParser.fallbackSimSupportForDeviceName("ThinkRider X7 Pro"))
        assertTrue(FtmsFeatureParser.fallbackSimSupportForDeviceName(null))
        assertTrue(FtmsFeatureParser.fallbackSimSupportForDeviceName("   "))
    }
}
