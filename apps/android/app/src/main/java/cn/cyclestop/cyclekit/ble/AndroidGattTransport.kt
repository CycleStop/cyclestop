package cn.cyclestop.cyclekit.ble

import android.Manifest
import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothGatt
import android.bluetooth.BluetoothGattCallback
import android.bluetooth.BluetoothGattCharacteristic
import android.bluetooth.BluetoothGattDescriptor
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothProfile
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanFilter
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.Context
import android.content.pm.PackageManager
import android.location.LocationManager
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.ParcelUuid
import androidx.core.content.ContextCompat
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

data class DiscoveredGattCharacteristic(
    val serviceUuid: String,
    val characteristicUuid: String,
    val properties: Int
)

/**
 * Non-blocking callbacks emitted from AndroidGattTransport to the Rust/service orchestrator.
 * Implementations MUST be non-blocking (enqueue-only) and never take engine locks synchronously.
 */
interface AndroidGattEventListener {
    fun onScanResult(address: String, name: String?, rssi: Int, serviceUuids: List<String>)
    fun onConnected(address: String)
    fun onMtuChanged(address: String, mtu: Int, ok: Boolean)
    fun onServicesDiscovered(
        address: String,
        characteristics: List<DiscoveredGattCharacteristic>,
        ok: Boolean = true,
        status: Int = 0
    )
    fun onCharacteristicRead(address: String, characteristicUuid: String, value: ByteArray, ok: Boolean)
    fun onFtmsFeatureCapabilitiesChanged(address: String, capabilities: FtmsFeatureCapabilities) {}
    fun onCharacteristicWrite(address: String, characteristicUuid: String, ok: Boolean, status: Int)
    fun onCharacteristicChanged(address: String, characteristicUuid: String, value: ByteArray)
    fun onSubscribeResult(address: String, characteristicUuid: String, ok: Boolean, status: Int)
    fun onDisconnected(
        address: String,
        status: Int,
        cooldownApplied: Boolean,
        reason: String = "gatt_disconnect"
    )
    fun onTransportWarning(code: String, message: String)
}

/**
 * Identity-checked connection registry ensuring stale BluetoothGatt callbacks from a replaced
 * connection can never evict or disrupt a newer connection for the same MAC address (P1-2).
 */
internal class GattConnectionTable<G : Any> {
    data class Entry<G : Any>(
        val address: String,
        val gatt: G,
        val queue: GattSerialQueue
    )

    private val map = ConcurrentHashMap<String, Entry<G>>()

    operator fun get(address: String): Entry<G>? = map[address]

    fun put(address: String, entry: Entry<G>) {
        map[address] = entry
    }

    fun remove(address: String): Entry<G>? = map.remove(address)

    fun removeIfMatching(address: String, gatt: G): Entry<G>? {
        val current = map[address] ?: return null
        if (current.gatt !== gatt) return null
        return if (map.remove(address, current)) current else null
    }

    fun isCurrent(address: String, gatt: G): Boolean = map[address]?.gatt === gatt

    fun addresses(): List<String> = map.keys.toList()
}

/**
 * Production Android BluetoothGatt thin transport layer for the isolated :ride process.
 *
 * Implements all hardware safeguards mandated by WP-M0-03:
 * - Dedicated HandlerThread ("cyclekit-gatt-cb") passed to 6-arg connectGatt with TRANSPORT_LE + PHY_LE_1M_MASK.
 * - Non-blocking callback handling with immediate value.copyOf() on API < 33.
 * - Pure dumb I/O transport: handshake ordering (requestMtu -> discoverServices -> subscribe)
 *   is driven exclusively by the Rust `ble_orchestrator` (P1-3).
 * - Strict single-flight GattSerialQueue with API >= 33 BUSY retry vs immediate failure handling.
 * - Explicit `onDisconnected(..., "local_disconnect")` and `onCharacteristicWrite(..., false, -1)`
 *   callbacks on local teardown, missing connections, or failed/cancelled queue operations (P1-2).
 * - Strict 0x2AD9 PROPERTY_INDICATE validation + ENABLE_INDICATION_VALUE enforcement.
 * - Immediate disconnect() -> close() -> 800ms cooldown on GATT status 133 / 8 / 19 / 22.
 * - API 29-30 system LocationManager.isLocationEnabled detection.
 * - Screen-off reconnect via getRemoteDevice(mac) or explicit ScanFilter.
 */
class AndroidGattTransport(
    private val context: Context,
    private val listener: AndroidGattEventListener,
    private val screenOffLogger: ScreenOffObserverLogger? = null
) : BleTransportPort {
    private val bluetoothManager: BluetoothManager? =
        context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager
    private val bluetoothAdapter: BluetoothAdapter?
        get() = bluetoothManager?.adapter

    private val handlerThread = HandlerThread("cyclekit-gatt-cb").apply { start() }
    private val gattHandler = Handler(handlerThread.looper)

    private val scheduler = object : GattQueueScheduler {
        override fun postDelayed(delayMs: Long, runnable: Runnable): CancellableToken {
            gattHandler.postDelayed(runnable, delayMs)
            return object : CancellableToken {
                override fun cancel() {
                    gattHandler.removeCallbacks(runnable)
                }
            }
        }
    }

    private val cooldownPolicy = GattErrorCooldownPolicy(scheduler = scheduler)

    private val connections = GattConnectionTable<BluetoothGatt>()
    @Volatile
    private var activeScanCallback: ScanCallback? = null
    @Volatile
    private var lastFailure: BleTransportFailure? = null

    override fun lastFailureReason(): BleTransportFailure? = lastFailure

    private fun recordFailure(code: String, detail: String) {
        lastFailure = BleTransportFailure(code, detail)
        listener.onTransportWarning(code, detail)
    }

    fun hasBleConnectPermission(): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            ContextCompat.checkSelfPermission(context, Manifest.permission.BLUETOOTH_CONNECT) ==
                PackageManager.PERMISSION_GRANTED
        } else {
            true
        }
    }

    fun hasBleScanPermission(): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            ContextCompat.checkSelfPermission(context, Manifest.permission.BLUETOOTH_SCAN) ==
                PackageManager.PERMISSION_GRANTED
        } else {
            ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) ==
                PackageManager.PERMISSION_GRANTED
        }
    }

    /**
     * On Android 10-11 (API 29-30), BLE scanning silently returns empty results unless
     * the system-wide Location toggle is enabled.
     */
    override fun isLegacyLocationToggleRequiredAndDisabled(): Boolean {
        if (Build.VERSION.SDK_INT > Build.VERSION_CODES.R) return false
        val locationManager = context.getSystemService(Context.LOCATION_SERVICE) as? LocationManager
            ?: return false
        return !locationManager.isLocationEnabled
    }

    @SuppressLint("MissingPermission")
    override fun startScan(
        serviceUuids: List<String>,
        targetAddress: String?,
        screenOffMode: Boolean
    ): Boolean {
        lastFailure = null
        if (!hasBleScanPermission()) {
            recordFailure("BLE_SCAN_PERMISSION_DENIED", "Missing BLE scan permission")
            return false
        }
        if (isLegacyLocationToggleRequiredAndDisabled()) {
            recordFailure(
                "ANDROID_10_11_LOCATION_DISABLED",
                "Android 10-11 requires system Location toggle ON for BLE scan"
            )
            return false
        }

        val scanner = bluetoothAdapter?.bluetoothLeScanner
        if (scanner == null) {
            recordFailure("BLE_ADAPTER_UNAVAILABLE", "BluetoothLeScanner unavailable")
            return false
        }

        stopScan()

        val filters = mutableListOf<ScanFilter>()
        if (!targetAddress.isNullOrBlank()) {
            runCatching {
                filters.add(ScanFilter.Builder().setDeviceAddress(targetAddress.trim().uppercase()).build())
            }
        }
        for (uuidStr in serviceUuids) {
            runCatching {
                filters.add(ScanFilter.Builder().setServiceUuid(ParcelUuid(UUID.fromString(uuidStr))).build())
            }
        }
        // Android 8.1+ pauses unfiltered scans when screen is off; enforce explicit filters.
        if (filters.isEmpty()) {
            filters.add(ScanFilter.Builder().setServiceUuid(ParcelUuid(BleUuidConstants.FTMS_SERVICE_UUID)).build())
            filters.add(ScanFilter.Builder().setServiceUuid(ParcelUuid(BleUuidConstants.HEART_RATE_SERVICE_UUID)).build())
        }

        val settings = ScanSettings.Builder()
            .setScanMode(
                if (screenOffMode) ScanSettings.SCAN_MODE_BALANCED else ScanSettings.SCAN_MODE_LOW_LATENCY
            )
            .build()

        val callback = object : ScanCallback() {
            override fun onScanResult(callbackType: Int, result: ScanResult) {
                val device = result.device ?: return
                val address = device.address ?: return
                val name = runCatching {
                    result.scanRecord?.deviceName ?: if (hasBleConnectPermission()) device.name else null
                }.getOrNull()
                val uuids = result.scanRecord?.serviceUuids?.map { it.uuid.toString() }.orEmpty()
                // Enqueue non-blockingly onto dedicated handler thread
                gattHandler.post {
                    listener.onScanResult(address, name, result.rssi, uuids)
                }
            }

            override fun onScanFailed(errorCode: Int) {
                gattHandler.post {
                    listener.onTransportWarning("BLE_SCAN_FAILED", "ScanCallback failed with code=$errorCode")
                }
            }
        }

        activeScanCallback = callback
        return try {
            scanner.startScan(filters, settings, callback)
            true
        } catch (t: Throwable) {
            activeScanCallback = null
            recordFailure("BLE_SCAN_START_ERROR", "startScan failed: ${t.message}")
            false
        }
    }

    @SuppressLint("MissingPermission")
    override fun stopScan() {
        val cb = activeScanCallback ?: return
        activeScanCallback = null
        if (!hasBleScanPermission()) return
        runCatching {
            bluetoothAdapter?.bluetoothLeScanner?.stopScan(cb)
        }
    }

    /**
     * Connects to a BLE peripheral using known MAC address (preferred for screen-off reconnect)
     * with explicit TRANSPORT_LE, PHY_LE_1M_MASK, and dedicated HandlerThread.
     */
    @SuppressLint("MissingPermission")
    override fun connect(address: String, isReconnect: Boolean): Boolean {
        lastFailure = null
        val normalizedAddress = address.trim().uppercase()
        if (!hasBleConnectPermission()) {
            recordFailure("BLE_CONNECT_PERMISSION_DENIED", "Missing BLUETOOTH_CONNECT permission")
            return false
        }
        if (!cooldownPolicy.canConnectNow(normalizedAddress)) {
            val remaining = cooldownPolicy.remainingCooldownMs(normalizedAddress)
            recordFailure(
                "GATT_COOLDOWN_ACTIVE",
                "Skipping connect to $normalizedAddress while ${remaining}ms cooldown remains"
            )
            return false
        }
        val adapter = bluetoothAdapter
        if (adapter == null || !adapter.isEnabled) {
            recordFailure("BLE_ADAPTER_DISABLED", "Bluetooth adapter unavailable or disabled")
            return false
        }

        // P1-2: Silently detach and close any stale connection for this address WITHOUT
        // emitting a synchronous local_disconnect that would abort Rust's new PendingHandshake.
        disconnect(normalizedAddress, notifyListener = false)

        val device = try {
            adapter.getRemoteDevice(normalizedAddress)
        } catch (t: IllegalArgumentException) {
            recordFailure("INVALID_BLE_ADDRESS", "Invalid MAC address: $normalizedAddress")
            return false
        }

        if (isReconnect) {
            screenOffLogger?.recordReconnect(normalizedAddress, "direct_getRemoteDevice")
        }

        val queue = GattSerialQueue(scheduler = scheduler)
        val callback = createGattCallback(normalizedAddress, queue)
        val gatt = try {
            // minSdk = 29 guarantees 6-arg connectGatt with TRANSPORT_LE + PHY_LE_1M_MASK + dedicated Handler
            device.connectGatt(
                context,
                false,
                callback,
                BluetoothDevice.TRANSPORT_LE,
                BluetoothDevice.PHY_LE_1M_MASK,
                gattHandler
            )
        } catch (t: Throwable) {
            recordFailure("CONNECT_GATT_FAILED", "connectGatt threw: ${t.message}")
            return false
        }

        if (gatt == null) {
            recordFailure("CONNECT_GATT_NULL", "connectGatt returned null")
            return false
        }

        connections.put(normalizedAddress, GattConnectionTable.Entry(normalizedAddress, gatt, queue))
        return true
    }

    @SuppressLint("MissingPermission")
    override fun requestMtu(address: String, mtu: Int) {
        val normalized = address.trim().uppercase()
        val conn = connections[normalized]
        if (conn == null) {
            listener.onMtuChanged(normalized, 23, false)
            return
        }
        conn.queue.enqueue(
            label = "mtu:$mtu",
            execute = {
                GattStatusCodeMapper.fromLegacyBoolean(conn.gatt.requestMtu(mtu), "requestMtu($mtu)")
            },
            onOutcome = { outcome ->
                if (outcome is GattOpOutcome.Failed || outcome is GattOpOutcome.Cancelled) {
                    // P1-3: Never chain discoverServices() automatically; Rust ble_orchestrator owns handshake order.
                    listener.onMtuChanged(conn.address, 23, false)
                }
            }
        )
    }

    @SuppressLint("MissingPermission")
    override fun discoverServices(address: String) {
        val normalized = address.trim().uppercase()
        val conn = connections[normalized]
        if (conn == null) {
            listener.onTransportWarning("DISCOVER_SERVICES_NO_CONNECTION", "No active connection for $normalized")
            listener.onServicesDiscovered(normalized, emptyList(), ok = false, status = -1)
            return
        }
        conn.queue.enqueue(
            label = "discoverServices",
            execute = {
                GattStatusCodeMapper.fromLegacyBoolean(conn.gatt.discoverServices(), "discoverServices")
            },
            onOutcome = { outcome ->
                when (outcome) {
                    is GattOpOutcome.Failed -> {
                        listener.onTransportWarning("DISCOVER_SERVICES_FAILED", outcome.reason)
                        listener.onServicesDiscovered(conn.address, emptyList(), ok = false, status = outcome.statusCode)
                    }
                    is GattOpOutcome.Cancelled -> {
                        listener.onServicesDiscovered(conn.address, emptyList(), ok = false, status = -1)
                    }
                    else -> Unit
                }
            }
        )
    }

    @SuppressLint("MissingPermission")
    override fun readCharacteristic(address: String, characteristicUuid: String) {
        val normalized = address.trim().uppercase()
        val conn = connections[normalized]
        if (conn == null) {
            listener.onCharacteristicRead(normalized, characteristicUuid, ByteArray(0), false)
            return
        }
        val targetUuid = runCatching { UUID.fromString(characteristicUuid) }.getOrNull()
        if (targetUuid == null) {
            listener.onCharacteristicRead(conn.address, characteristicUuid, ByteArray(0), false)
            return
        }
        val char = findCharacteristic(conn.gatt, targetUuid)
        if (char == null) {
            listener.onCharacteristicRead(conn.address, characteristicUuid, ByteArray(0), false)
            return
        }
        conn.queue.enqueue(
            label = "read:$characteristicUuid",
            execute = {
                GattStatusCodeMapper.fromLegacyBoolean(
                    conn.gatt.readCharacteristic(char),
                    "readCharacteristic($characteristicUuid)"
                )
            },
            onOutcome = { outcome ->
                if (outcome is GattOpOutcome.Failed || outcome is GattOpOutcome.Cancelled) {
                    listener.onCharacteristicRead(conn.address, characteristicUuid, ByteArray(0), false)
                }
            }
        )
    }

    @SuppressLint("MissingPermission")
    override fun writeCharacteristic(
        address: String,
        characteristicUuid: String,
        payload: ByteArray,
        withResponse: Boolean
    ) {
        val normalized = address.trim().uppercase()
        val conn = connections[normalized]
        if (conn == null) {
            // P1-2: Always notify Rust when a write cannot proceed due to missing connection.
            listener.onCharacteristicWrite(normalized, characteristicUuid, false, -1)
            return
        }
        val targetUuid = runCatching { UUID.fromString(characteristicUuid) }.getOrNull()
        if (targetUuid == null) {
            listener.onCharacteristicWrite(conn.address, characteristicUuid, false, -1)
            return
        }
        val char = findCharacteristic(conn.gatt, targetUuid)
        if (char == null) {
            listener.onCharacteristicWrite(conn.address, characteristicUuid, false, -1)
            return
        }
        val payloadCopy = payload.copyOf()
        val writeType = if (withResponse) {
            BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT
        } else {
            BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE
        }

        conn.queue.enqueue(
            label = "write:$characteristicUuid",
            execute = { submitCharacteristicWrite(conn.gatt, char, payloadCopy, writeType) },
            onOutcome = { outcome ->
                dispatchWriteQueueOutcome(conn.address, characteristicUuid, outcome, listener)
            }
        )
    }

    @SuppressLint("MissingPermission")
    override fun subscribeCharacteristic(
        address: String,
        characteristicUuid: String,
        requireIndication: Boolean?
    ) {
        val normalized = address.trim().uppercase()
        val conn = connections[normalized]
        if (conn == null) {
            listener.onSubscribeResult(normalized, characteristicUuid, false, -1)
            return
        }
        val targetUuid = runCatching { UUID.fromString(characteristicUuid) }.getOrNull()
        if (targetUuid == null) {
            listener.onSubscribeResult(conn.address, characteristicUuid, false, -1)
            return
        }
        val char = findCharacteristic(conn.gatt, targetUuid)
        if (char == null) {
            listener.onSubscribeResult(conn.address, characteristicUuid, false, -1)
            return
        }

        val validation = FtmsSubscriptionValidator.validateForSubscribe(
            characteristicUuid = targetUuid,
            properties = char.properties,
            requireIndication = requireIndication
        )
        if (validation is SubscriptionValidationResult.Invalid) {
            listener.onTransportWarning(validation.code, validation.reason)
            listener.onSubscribeResult(conn.address, characteristicUuid, false, -4)
            return
        }
        val valid = validation as SubscriptionValidationResult.Valid

        val cccd = char.getDescriptor(BleUuidConstants.CCCD_UUID)
        if (cccd == null) {
            listener.onTransportWarning("MISSING_CCCD", "Descriptor 0x2902 missing on $characteristicUuid")
            listener.onSubscribeResult(conn.address, characteristicUuid, false, -5)
            return
        }

        conn.queue.enqueue(
            label = "subscribe:$characteristicUuid",
            execute = {
                val enabledLocally = conn.gatt.setCharacteristicNotification(char, true)
                if (!enabledLocally) {
                    GattSubmitResult.ImmediateFailure(
                        -6,
                        "setCharacteristicNotification(true) failed for $characteristicUuid"
                    )
                } else {
                    submitDescriptorWrite(conn.gatt, cccd, valid.cccdValue)
                }
            },
            onOutcome = { outcome ->
                when (outcome) {
                    is GattOpOutcome.Failed -> {
                        listener.onSubscribeResult(conn.address, characteristicUuid, false, outcome.statusCode)
                    }
                    is GattOpOutcome.Cancelled -> {
                        listener.onSubscribeResult(conn.address, characteristicUuid, false, -1)
                    }
                    else -> Unit
                }
            }
        )
    }

    @SuppressLint("MissingPermission")
    override fun unsubscribeCharacteristic(address: String, characteristicUuid: String) {
        val conn = connections[address.trim().uppercase()] ?: return
        val targetUuid = runCatching { UUID.fromString(characteristicUuid) }.getOrNull() ?: return
        val char = findCharacteristic(conn.gatt, targetUuid) ?: return
        val cccd = char.getDescriptor(BleUuidConstants.CCCD_UUID) ?: return

        conn.queue.enqueue(
            label = "unsubscribe:$characteristicUuid",
            execute = {
                conn.gatt.setCharacteristicNotification(char, false)
                submitDescriptorWrite(conn.gatt, cccd, BleUuidConstants.DISABLE_NOTIFICATION_VALUE)
            },
            onOutcome = { _ -> }
        )
    }

    @SuppressLint("MissingPermission")
    override fun disconnect(address: String) {
        disconnect(address, notifyListener = true)
    }

    @SuppressLint("MissingPermission")
    fun disconnect(address: String, notifyListener: Boolean = true) {
        disconnectEntry(
            table = connections,
            address = address,
            notifyListener = notifyListener,
            listener = listener,
            onCloseGatt = { gatt ->
                gattHandler.post {
                    runCatching { gatt.disconnect() }
                    runCatching { gatt.close() }
                }
            }
        )
    }

    override fun disconnectAll() {
        stopScan()
        val addresses = connections.addresses()
        for (addr in addresses) {
            disconnect(addr, notifyListener = true)
        }
    }

    override fun shutdown() {
        disconnectAll()
        cooldownPolicy.reset()
        handlerThread.quitSafely()
    }

    override fun executeDebugHookJson(requestJson: String): String {
        return """{"supported":false,"error":"NOT_SUPPORTED"}"""
    }

    @SuppressLint("MissingPermission")
    @Suppress("DEPRECATION")
    private fun submitCharacteristicWrite(
        gatt: BluetoothGatt,
        characteristic: BluetoothGattCharacteristic,
        payload: ByteArray,
        writeType: Int
    ): GattSubmitResult {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val code = gatt.writeCharacteristic(characteristic, payload, writeType)
            GattStatusCodeMapper.fromApi33Result(code, "writeCharacteristic(${characteristic.uuid})")
        } else {
            characteristic.writeType = writeType
            characteristic.value = payload
            val accepted = gatt.writeCharacteristic(characteristic)
            GattStatusCodeMapper.fromLegacyBoolean(accepted, "writeCharacteristic(${characteristic.uuid})")
        }
    }

    @SuppressLint("MissingPermission")
    @Suppress("DEPRECATION")
    private fun submitDescriptorWrite(
        gatt: BluetoothGatt,
        descriptor: BluetoothGattDescriptor,
        value: ByteArray
    ): GattSubmitResult {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val code = gatt.writeDescriptor(descriptor, value)
            GattStatusCodeMapper.fromApi33Result(code, "writeDescriptor(${descriptor.uuid})")
        } else {
            descriptor.value = value
            val accepted = gatt.writeDescriptor(descriptor)
            GattStatusCodeMapper.fromLegacyBoolean(accepted, "writeDescriptor(${descriptor.uuid})")
        }
    }

    private fun findCharacteristic(gatt: BluetoothGatt, uuid: UUID): BluetoothGattCharacteristic? {
        for (service in gatt.services.orEmpty()) {
            val found = service.getCharacteristic(uuid)
            if (found != null) return found
        }
        return null
    }

    private fun createGattCallback(
        address: String,
        queue: GattSerialQueue
    ): BluetoothGattCallback = object : BluetoothGattCallback() {

        @SuppressLint("MissingPermission")
        override fun onConnectionStateChange(gatt: BluetoothGatt, status: Int, newState: Int) {
            val isFatal = cooldownPolicy.isFatalCooldownStatus(status)
            val isCurrent = guardConnectionStateChange(
                table = connections,
                address = address,
                gatt = gatt,
                isDisconnectedOrFatal = (newState == BluetoothProfile.STATE_DISCONNECTED || isFatal),
                onStaleClose = { staleGatt -> runCatching { staleGatt.close() } }
            )
            if (!isCurrent) return

            if (isFatal) {
                connections.removeIfMatching(address, gatt)
                queue.cancelAll("Fatal GATT status=$status", markClosed = true)
                screenOffLogger?.recordDisconnect(address, status)
                cooldownPolicy.onGattError(
                    address = address,
                    status = status,
                    disconnectClient = { gatt.disconnect() },
                    closeClient = { gatt.close() },
                    onCooldownElapsed = {
                        listener.onDisconnected(address, status, cooldownApplied = true)
                    }
                )
                return
            }

            when (newState) {
                BluetoothProfile.STATE_CONNECTED -> {
                    if (status == BluetoothGatt.GATT_SUCCESS) {
                        // P1-3: Pure dumb I/O — notify Rust and let ble_orchestrator drive MTU & discovery.
                        listener.onConnected(address)
                    } else {
                        connections.removeIfMatching(address, gatt)
                        queue.cancelAll("Connect failed status=$status", markClosed = true)
                        runCatching { gatt.disconnect() }
                        runCatching { gatt.close() }
                        listener.onDisconnected(address, status, cooldownApplied = false)
                    }
                }

                BluetoothProfile.STATE_DISCONNECTED -> {
                    connections.removeIfMatching(address, gatt)
                    queue.cancelAll("Disconnected status=$status", markClosed = true)
                    runCatching { gatt.close() }
                    screenOffLogger?.recordDisconnect(address, status)
                    listener.onDisconnected(address, status, cooldownApplied = false)
                }
            }
        }

        override fun onMtuChanged(gatt: BluetoothGatt, mtu: Int, status: Int) {
            if (!connections.isCurrent(address, gatt)) return
            queue.onCallbackCompleted(status, expectedLabelPrefix = "mtu:")
            val ok = status == BluetoothGatt.GATT_SUCCESS
            // P1-3: Do NOT auto-chain discoverServices(); Rust ble_orchestrator owns the handshake.
            listener.onMtuChanged(address, mtu, ok)
        }

        override fun onServicesDiscovered(gatt: BluetoothGatt, status: Int) {
            if (!connections.isCurrent(address, gatt)) return
            val list = if (status == BluetoothGatt.GATT_SUCCESS) {
                buildList {
                    for (service in gatt.services.orEmpty()) {
                        for (char in service.characteristics.orEmpty()) {
                            add(
                                DiscoveredGattCharacteristic(
                                    serviceUuid = service.uuid.toString(),
                                    characteristicUuid = char.uuid.toString(),
                                    properties = char.properties
                                )
                            )
                        }
                    }
                }
            } else {
                emptyList()
            }
            dispatchServicesDiscoveredCallback(
                queue = queue,
                address = address,
                status = status,
                gattSuccessStatus = BluetoothGatt.GATT_SUCCESS,
                characteristics = list,
                listener = listener
            )
        }

        @Deprecated("Deprecated on API 33+")
        @Suppress("DEPRECATION")
        override fun onCharacteristicRead(
            gatt: BluetoothGatt,
            characteristic: BluetoothGattCharacteristic,
            status: Int
        ) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) return
            if (!connections.isCurrent(address, gatt)) return
            // Immediately copy bytes before Android BLE stack reuses buffer
            val copied = characteristic.value?.copyOf() ?: ByteArray(0)
            queue.onCallbackCompleted(status, copied, expectedLabelPrefix = "read:")
            val ok = status == BluetoothGatt.GATT_SUCCESS
            val uuidStr = characteristic.uuid.toString()
            if (ok && BleUuidConstants.normalizeUuid(uuidStr) ==
                BleUuidConstants.normalizeUuid(BleUuidConstants.FTMS_FEATURE_UUID.toString())
            ) {
                FtmsFeatureParser.parse(copied)?.let { caps ->
                    listener.onFtmsFeatureCapabilitiesChanged(address, caps)
                }
            }
            listener.onCharacteristicRead(
                address,
                uuidStr,
                copied,
                ok
            )
        }

        override fun onCharacteristicRead(
            gatt: BluetoothGatt,
            characteristic: BluetoothGattCharacteristic,
            value: ByteArray,
            status: Int
        ) {
            if (!connections.isCurrent(address, gatt)) return
            val copied = value.copyOf()
            queue.onCallbackCompleted(status, copied, expectedLabelPrefix = "read:")
            val ok = status == BluetoothGatt.GATT_SUCCESS
            val uuidStr = characteristic.uuid.toString()
            if (ok && BleUuidConstants.normalizeUuid(uuidStr) ==
                BleUuidConstants.normalizeUuid(BleUuidConstants.FTMS_FEATURE_UUID.toString())
            ) {
                FtmsFeatureParser.parse(copied)?.let { caps ->
                    listener.onFtmsFeatureCapabilitiesChanged(address, caps)
                }
            }
            listener.onCharacteristicRead(
                address,
                uuidStr,
                copied,
                ok
            )
        }

        override fun onCharacteristicWrite(
            gatt: BluetoothGatt,
            characteristic: BluetoothGattCharacteristic,
            status: Int
        ) {
            if (!connections.isCurrent(address, gatt)) return
            dispatchCharacteristicWriteCallback(
                queue = queue,
                address = address,
                characteristicUuid = characteristic.uuid.toString(),
                status = status,
                gattSuccessStatus = BluetoothGatt.GATT_SUCCESS,
                listener = listener
            )
        }

        @Deprecated("Deprecated on API 33+")
        @Suppress("DEPRECATION")
        override fun onCharacteristicChanged(
            gatt: BluetoothGatt,
            characteristic: BluetoothGattCharacteristic
        ) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) return
            if (!connections.isCurrent(address, gatt)) return
            // CRITICAL (API < 33): Immediately copyOf() on callback thread to prevent buffer overwrite!
            val copied = characteristic.value?.copyOf() ?: ByteArray(0)
            listener.onCharacteristicChanged(address, characteristic.uuid.toString(), copied)
        }

        override fun onCharacteristicChanged(
            gatt: BluetoothGatt,
            characteristic: BluetoothGattCharacteristic,
            value: ByteArray
        ) {
            if (!connections.isCurrent(address, gatt)) return
            val copied = value.copyOf()
            listener.onCharacteristicChanged(address, characteristic.uuid.toString(), copied)
        }

        override fun onDescriptorWrite(
            gatt: BluetoothGatt,
            descriptor: BluetoothGattDescriptor,
            status: Int
        ) {
            if (!connections.isCurrent(address, gatt)) return
            val activeLabel = queue.activeOpLabel()
            queue.onCallbackCompleted(status)
            if (activeLabel != null && activeLabel.startsWith("subscribe:")) {
                val charUuid = descriptor.characteristic?.uuid?.toString()
                    ?: activeLabel.removePrefix("subscribe:")
                listener.onSubscribeResult(
                    address = address,
                    characteristicUuid = charUuid,
                    ok = status == BluetoothGatt.GATT_SUCCESS,
                    status = status
                )
            }
        }
    }

    companion object {
        internal fun <G : Any> disconnectEntry(
            table: GattConnectionTable<G>,
            address: String,
            notifyListener: Boolean,
            listener: AndroidGattEventListener,
            onCloseGatt: (G) -> Unit
        ): Boolean {
            val normalized = address.trim().uppercase()
            val conn = table.remove(normalized) ?: return false
            conn.queue.cancelAll("local_disconnect", markClosed = true)
            onCloseGatt(conn.gatt)
            if (notifyListener) {
                // P1-2: Explicitly notify Rust/listener on local disconnect so in-flight state clears immediately.
                listener.onDisconnected(normalized, 0, cooldownApplied = false, reason = "local_disconnect")
            }
            return true
        }

        /**
         * Returns `true` iff [gatt] is still the active connection for [address].
         * When stale and disconnected/fatal, closes [gatt] and returns `false` without
         * touching the newer connection or notifying [listener] (P1-2).
         */
        internal fun <G : Any> guardConnectionStateChange(
            table: GattConnectionTable<G>,
            address: String,
            gatt: G,
            isDisconnectedOrFatal: Boolean,
            onStaleClose: (G) -> Unit
        ): Boolean {
            if (table.isCurrent(address, gatt)) return true
            if (isDisconnectedOrFatal) {
                onStaleClose(gatt)
            }
            return false
        }

        /**
         * P2-3: Drop late `onCharacteristicWrite` callbacks after the serial queue has already
         * timed out or cancelled the corresponding write operation.
         */
        internal fun dispatchCharacteristicWriteCallback(
            queue: GattSerialQueue,
            address: String,
            characteristicUuid: String,
            status: Int,
            gattSuccessStatus: Int = BluetoothGatt.GATT_SUCCESS,
            listener: AndroidGattEventListener
        ): Boolean {
            val matched = queue.onCallbackCompleted(status, expectedLabelPrefix = "write:")
            if (!matched) return false
            listener.onCharacteristicWrite(
                address,
                characteristicUuid,
                status == gattSuccessStatus,
                status
            )
            return true
        }

        /**
         * P2-3: Always report service discovery failure via `listener.onServicesDiscovered(..., ok=false)`
         * so Rust terminates the handshake immediately instead of waiting for the 10s timeout.
         */
        internal fun dispatchServicesDiscoveredCallback(
            queue: GattSerialQueue,
            address: String,
            status: Int,
            gattSuccessStatus: Int = BluetoothGatt.GATT_SUCCESS,
            characteristics: List<DiscoveredGattCharacteristic>,
            listener: AndroidGattEventListener
        ) {
            queue.onCallbackCompleted(status, expectedLabelPrefix = "discoverServices")
            if (status != gattSuccessStatus) {
                listener.onTransportWarning("SERVICES_DISCOVERY_ERROR", "onServicesDiscovered status=$status")
                listener.onServicesDiscovered(address, emptyList(), ok = false, status = status)
                return
            }
            listener.onServicesDiscovered(address, characteristics, ok = true, status = status)
        }

        internal fun dispatchWriteQueueOutcome(
            address: String,
            characteristicUuid: String,
            outcome: GattOpOutcome,
            listener: AndroidGattEventListener
        ) {
            when (outcome) {
                is GattOpOutcome.Failed -> {
                    listener.onCharacteristicWrite(address, characteristicUuid, false, outcome.statusCode)
                }
                is GattOpOutcome.Cancelled -> {
                    listener.onCharacteristicWrite(address, characteristicUuid, false, -1)
                }
                else -> Unit
            }
        }
    }
}
