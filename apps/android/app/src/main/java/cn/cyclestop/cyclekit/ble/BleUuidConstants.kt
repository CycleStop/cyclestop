package cn.cyclestop.cyclekit.ble

import java.util.UUID

/**
 * Standard BLE GATT UUIDs, characteristic property flags, and hardware safeguard constants
 * used by CycleStop Android :ride transport.
 */
object BleUuidConstants {
    // Fitness Machine Service (FTMS)
    val FTMS_SERVICE_UUID: UUID = UUID.fromString("00001826-0000-1000-8000-00805f9b34fb")
    val FTMS_FEATURE_UUID: UUID = UUID.fromString("00002acc-0000-1000-8000-00805f9b34fb")
    val FTMS_INDOOR_BIKE_DATA_UUID: UUID = UUID.fromString("00002ad2-0000-1000-8000-00805f9b34fb")
    val FTMS_SUPPORTED_RESISTANCE_RANGE_UUID: UUID = UUID.fromString("00002ad6-0000-1000-8000-00805f9b34fb")
    val FTMS_SUPPORTED_POWER_RANGE_UUID: UUID = UUID.fromString("00002ad8-0000-1000-8000-00805f9b34fb")
    val FTMS_CONTROL_POINT_UUID: UUID = UUID.fromString("00002ad9-0000-1000-8000-00805f9b34fb")
    val FTMS_STATUS_UUID: UUID = UUID.fromString("00002ada-0000-1000-8000-00805f9b34fb")

    // Device Information Service (DIS)
    val DIS_SERVICE_UUID: UUID = UUID.fromString("0000180a-0000-1000-8000-00805f9b34fb")
    val DIS_MANUFACTURER_NAME_UUID: UUID = UUID.fromString("00002a29-0000-1000-8000-00805f9b34fb")
    val DIS_MODEL_NUMBER_UUID: UUID = UUID.fromString("00002a24-0000-1000-8000-00805f9b34fb")
    val DIS_FIRMWARE_REVISION_UUID: UUID = UUID.fromString("00002a26-0000-1000-8000-00805f9b34fb")

    // Heart Rate Service (HRS)
    val HEART_RATE_SERVICE_UUID: UUID = UUID.fromString("0000180d-0000-1000-8000-00805f9b34fb")
    val HEART_RATE_MEASUREMENT_UUID: UUID = UUID.fromString("00002a37-0000-1000-8000-00805f9b34fb")

    // ANT+ FE-C over BLE (Tacx / Magene / ThinkRider)
    val FEC_SERVICE_UUID: UUID = UUID.fromString("6e40fec1-b5a3-f393-e0a9-e50e24dcca9e")
    val FEC_TX_UUID: UUID = UUID.fromString("6e40fec2-b5a3-f393-e0a9-e50e24dcca9e")
    val FEC_RX_UUID: UUID = UUID.fromString("6e40fec3-b5a3-f393-e0a9-e50e24dcca9e")

    // Cycling Power Service (CPS, read-only)
    val CPS_SERVICE_UUID: UUID = UUID.fromString("00001818-0000-1000-8000-00805f9b34fb")
    val CPS_MEASUREMENT_UUID: UUID = UUID.fromString("00002a63-0000-1000-8000-00805f9b34fb")
    val CPS_FEATURE_UUID: UUID = UUID.fromString("00002a65-0000-1000-8000-00805f9b34fb")

    // Cycling Speed and Cadence Service (CSC, read-only)
    val CSC_SERVICE_UUID: UUID = UUID.fromString("00001816-0000-1000-8000-00805f9b34fb")
    val CSC_MEASUREMENT_UUID: UUID = UUID.fromString("00002a5b-0000-1000-8000-00805f9b34fb")
    val CSC_FEATURE_UUID: UUID = UUID.fromString("00002a5c-0000-1000-8000-00805f9b34fb")

    // Client Characteristic Configuration Descriptor (CCCD)
    val CCCD_UUID: UUID = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb")

    // Mirror of BluetoothGattCharacteristic property bitmasks (pure JVM safe)
    const val PROPERTY_READ: Int = 0x02
    const val PROPERTY_WRITE_NO_RESPONSE: Int = 0x04
    const val PROPERTY_WRITE: Int = 0x08
    const val PROPERTY_NOTIFY: Int = 0x10
    const val PROPERTY_INDICATE: Int = 0x20

    // Mirror of BluetoothGattDescriptor CCCD values (pure JVM safe)
    val ENABLE_NOTIFICATION_VALUE: ByteArray = byteArrayOf(0x01, 0x00)
    val ENABLE_INDICATION_VALUE: ByteArray = byteArrayOf(0x02, 0x00)
    val DISABLE_NOTIFICATION_VALUE: ByteArray = byteArrayOf(0x00, 0x00)

    // Mirror of Android BluetoothStatusCodes (API 33+)
    const val STATUS_CODE_SUCCESS: Int = 0
    const val STATUS_CODE_ERROR_GATT_WRITE_REQUEST_BUSY: Int = 201

    // Fatal/stale GATT status codes that require immediate disconnect -> close -> cooldown
    val FATAL_COOLDOWN_GATT_STATUSES: Set<Int> = setOf(133, 8, 19, 22)

    const val DEFAULT_REQUEST_MTU: Int = 247
    const val GATT_ERROR_COOLDOWN_MS: Long = 800L
    const val DEFAULT_OP_TIMEOUT_MS: Long = 5_000L

    fun normalizeUuid(uuid: String): String = uuid.trim().lowercase()
}
