package cn.cyclestop.cyclekit.ble

/**
 * Structured failure metadata recorded by a [BleTransportPort] when a synchronous
 * `startScan()` or `connect()` call returns `false` (P1-4).
 */
data class BleTransportFailure(
    val code: String,
    val detail: String
)

/**
 * Abstract BLE GATT transport boundary consumed by [cn.cyclestop.cyclekit.ride.RideForegroundService].
 *
 * Production release builds bind this directly to [AndroidGattTransport] via `src/release`
 * `BleTransportFactory`. Debug builds may wrap [AndroidGattTransport] with an in-process
 * byte-level simulator via `src/debug` `BleTransportFactory` while keeping release binaries
 * physically free of simulator code.
 */
interface BleTransportPort {
    fun startScan(
        serviceUuids: List<String> = listOf(
            BleUuidConstants.FTMS_SERVICE_UUID.toString(),
            BleUuidConstants.HEART_RATE_SERVICE_UUID.toString()
        ),
        targetAddress: String? = null,
        screenOffMode: Boolean = false
    ): Boolean

    fun stopScan()

    fun connect(address: String, isReconnect: Boolean = false): Boolean

    fun requestMtu(address: String, mtu: Int = BleUuidConstants.DEFAULT_REQUEST_MTU)

    fun discoverServices(address: String)

    fun readCharacteristic(address: String, characteristicUuid: String)

    fun writeCharacteristic(
        address: String,
        characteristicUuid: String,
        payload: ByteArray,
        withResponse: Boolean = true
    )

    fun subscribeCharacteristic(
        address: String,
        characteristicUuid: String,
        requireIndication: Boolean? = null
    )

    fun unsubscribeCharacteristic(address: String, characteristicUuid: String)

    fun disconnect(address: String)

    fun disconnectAll()

    fun shutdown()

    fun isLegacyLocationToggleRequiredAndDisabled(): Boolean

    /**
     * Returns the most recent synchronous failure recorded by `startScan()` or `connect()`,
     * allowing the BLE I/O bridge to throw a typed `MobileBleIoException` immediately (P1-4).
     */
    fun lastFailureReason(): BleTransportFailure? = null

    /**
     * Returns whether connecting to [address] requires Android `BLUETOOTH_CONNECT` permission
     * before promoting the service to `FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE`.
     * Always `true` for real hardware transports.
     */
    fun requiresAndroidBluetoothConnectForForeground(address: String): Boolean = true

    /**
     * Executes a debug-only JSON hook command. Production transports always return
     * `{"supported":false,"error":"NOT_SUPPORTED"}`.
     */
    fun executeDebugHookJson(requestJson: String): String
}
