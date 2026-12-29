package cn.cyclestop.cyclekit.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RideCockpitSafetyAlertTest {

    @Test
    fun mapsRawFtmsStoppedByUserToFriendlyChineseWithoutProtocolCodes() {
        val raw = "FTMS_STOPPED_BY_USER: FTMS trainer stopped or paused by user (0x2ADA: 0x02)"
        val mapped = formatFriendlySafetyAlert(raw)
        assertTrue(mapped.contains("骑行台已停止或暂停控阻"))
        assertFalse(mapped.contains("FTMS_STOPPED_BY_USER"))
        assertFalse(mapped.contains("0x2ADA"))
        assertFalse(mapped.contains("0x02"))
    }

    @Test
    fun mapsCommonRuntimeCodesAndStripsHexNoise() {
        assertTrue(formatFriendlySafetyAlert("RELEASE_UNCONFIRMED: timeout").contains("阻力释放未完全确认"))
        assertTrue(formatFriendlySafetyAlert("COMMAND_FAILED: write error").contains("控阻指令未获骑行台确认"))
        assertTrue(formatFriendlySafetyAlert("CONNECT_TRAINER_FAILED: gatt 133").contains("蓝牙连接异常"))
        assertEquals("设备响应超时", formatFriendlySafetyAlert("CUSTOM_CODE: 设备响应超时 (0x2ADA: 0x05)"))
    }
}
