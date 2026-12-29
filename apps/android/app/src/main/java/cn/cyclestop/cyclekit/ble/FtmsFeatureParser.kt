package cn.cyclestop.cyclekit.ble

import java.util.Locale

/**
 * Parsed Bluetooth SIG Fitness Machine Feature (`0x2ACC`) capability flags.
 *
 * Per FTMS v1.0 §4.3.1:
 * - Octets 0..3 (UINT32 LE): Fitness Machine Features
 * - Octets 4..7 (UINT32 LE): Target Setting Features
 *   - Bit 3  (0x0000_0008): Power Target Setting Supported (ERG)
 *   - Bit 13 (0x0000_2000): Indoor Bike Simulation Parameters Supported (SIM grade control)
 */
data class FtmsFeatureCapabilities(
    val machineFeaturesBits: Long,
    val targetSettingFeaturesBits: Long,
    val ergTargetSupported: Boolean,
    val simParametersSupported: Boolean,
)

object FtmsFeatureParser {
    const val TARGET_SETTING_ERG_BIT_MASK: Long = 1L shl 3
    const val TARGET_SETTING_SIM_BIT_MASK: Long = 1L shl 13

    private val KNOWN_ERG_ONLY_NO_SIM_MODEL_TOKENS = listOf(
        "flow smart",
        "tacx flow",
        "t2240",
        "vortex smart",
    )

    /**
     * Parses a raw FTMS Feature (`0x2ACC`) GATT payload. Returns `null` if shorter than 8 bytes.
     */
    fun parse(payload: ByteArray): FtmsFeatureCapabilities? {
        if (payload.size < 8) return null
        val machineBits = readUInt32Le(payload, 0)
        val targetBits = readUInt32Le(payload, 4)
        return FtmsFeatureCapabilities(
            machineFeaturesBits = machineBits,
            targetSettingFeaturesBits = targetBits,
            ergTargetSupported = (targetBits and TARGET_SETTING_ERG_BIT_MASK) != 0L,
            simParametersSupported = (targetBits and TARGET_SETTING_SIM_BIT_MASK) != 0L,
        )
    }

    /**
     * Compatibility fallback when a trainer has not exposed `0x2ACC` (e.g. legacy ANT+ FE-C over BLE
     * or before feature read completes). Known ERG-only models (such as Tacx Flow Smart) return
     * `false`; modern direct-drive FTMS / FE-C trainers default to `true`.
     */
    fun fallbackSimSupportForDeviceName(modelOrName: String?): Boolean {
        val lower = modelOrName?.trim()?.lowercase(Locale.ROOT).orEmpty()
        if (lower.isEmpty()) return true
        return KNOWN_ERG_ONLY_NO_SIM_MODEL_TOKENS.none { token -> lower.contains(token) }
    }

    private fun readUInt32Le(bytes: ByteArray, offset: Int): Long {
        val b0 = bytes[offset].toLong() and 0xFFL
        val b1 = bytes[offset + 1].toLong() and 0xFFL
        val b2 = bytes[offset + 2].toLong() and 0xFFL
        val b3 = bytes[offset + 3].toLong() and 0xFFL
        return b0 or (b1 shl 8) or (b2 shl 16) or (b3 shl 24)
    }
}
