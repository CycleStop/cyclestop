package org.cyclestop.rigsim.ble

import uniffi.rigsim_core.GattCharProperties
import uniffi.rigsim_core.GattCharSpec
import uniffi.rigsim_core.GattServerSpec
import uniffi.rigsim_core.GattServiceSpec

/**
 * Pure-JVM mirror of GATT characteristic properties and Android planning structs.
 *
 * Kept free of `android.*` framework imports so all GATT planning, 0x2902 CCCD
 * attachment, 31-byte legacy advertising split, and API 29-35 permission rules
 * can be exhaustively verified in fast JVM unit tests.
 */
data class PlannedCharProperties(
    val read: Boolean = false,
    val write: Boolean = false,
    val writeWithoutResponse: Boolean = false,
    val notify: Boolean = false,
    val indicate: Boolean = false,
) {
    val requiresCccd: Boolean
        get() = notify || indicate
}

data class PlannedDescriptor(
    val uuid: String,
    val shortUuid: String,
    val permissionsMask: Int,
)

data class PlannedCharacteristic(
    val uuid: String,
    val shortUuid: String,
    val properties: PlannedCharProperties,
    val propertiesMask: Int,
    val permissionsMask: Int,
    val descriptors: List<PlannedDescriptor>,
    val initialValue: ByteArray?,
)

data class PlannedService(
    val uuid: String,
    val shortUuid: String,
    val primary: Boolean,
    val advertise: Boolean,
    val characteristics: List<PlannedCharacteristic>,
)

data class LegacyAdvertisingPlan(
    val primaryServiceUuids: List<String>,
    val primaryServiceShortUuids: List<String>,
    val scanResponseLocalName: String,
    val localNameTruncated: Boolean,
    val estimatedPrimaryPayloadBytes: Int,
    val estimatedScanResponseBytes: Int,
)

data class AndroidGattServerPlan(
    val services: List<PlannedService>,
    val advertising: LegacyAdvertisingPlan,
)

/** Pure-JVM input mirror for unit tests that do not load the native JNA library. */
data class SpecCharInput(
    val uuid: String,
    val shortUuid: String,
    val properties: PlannedCharProperties,
    val initialValue: ByteArray? = null,
)

data class SpecServiceInput(
    val uuid: String,
    val shortUuid: String,
    val primary: Boolean = true,
    val advertise: Boolean = false,
    val characteristics: List<SpecCharInput>,
)

data class SpecServerInput(
    val advertisingName: String,
    val advertisingNameTruncated: Boolean = false,
    val advertisedServiceUuids: List<String>,
    val services: List<SpecServiceInput>,
)

object AndroidGattSpecPlanner {
    const val BT_SIG_BASE_UUID_SUFFIX: String = "-0000-1000-8000-00805f9b34fb"
    const val CCCD_SHORT: String = "2902"
    const val CCCD_UUID: String = "00002902-0000-1000-8000-00805f9b34fb"

    const val FTMS_SERVICE_SHORT: String = "1826"
    const val HRS_SERVICE_SHORT: String = "180D"
    const val CPS_SERVICE_SHORT: String = "1818"
    const val CSC_SERVICE_SHORT: String = "1816"
    const val DIS_SERVICE_SHORT: String = "180A"
    const val BAS_SERVICE_SHORT: String = "180F"
    const val FTMS_CONTROL_POINT_SHORT: String = "2AD9"

    const val CPS_MEASUREMENT_SHORT: String = "2A63"
    const val CPS_FEATURE_SHORT: String = "2A65"
    const val CSC_MEASUREMENT_SHORT: String = "2A5B"
    const val CSC_FEATURE_SHORT: String = "2A5C"

    const val FEC_SERVICE_UUID: String = "6e40fec1-b5a3-f393-e0a9-e50e24dcca9e"
    const val FEC_SERVICE_SHORT: String = "6E40FEC1-B5A3-F393-E0A9-E50E24DCCA9E"
    const val FEC_TX_UUID: String = "6e40fec2-b5a3-f393-e0a9-e50e24dcca9e"
    const val FEC_TX_SHORT: String = "6E40FEC2-B5A3-F393-E0A9-E50E24DCCA9E"
    const val FEC_RX_UUID: String = "6e40fec3-b5a3-f393-e0a9-e50e24dcca9e"
    const val FEC_RX_SHORT: String = "6E40FEC3-B5A3-F393-E0A9-E50E24DCCA9E"

    // Exact bit values matching android.bluetooth.BluetoothGattCharacteristic / Descriptor
    const val PROP_READ: Int = 0x02
    const val PROP_WRITE_NO_RESPONSE: Int = 0x04
    const val PROP_WRITE: Int = 0x08
    const val PROP_NOTIFY: Int = 0x10
    const val PROP_INDICATE: Int = 0x20

    const val PERM_READ: Int = 0x01
    const val PERM_WRITE: Int = 0x10

    const val LEGACY_ADV_MAX_BYTES: Int = 31
    const val MAX_LOCAL_NAME_UTF8_BYTES: Int = 16

    const val PERMISSION_BLUETOOTH_ADVERTISE: String = "android.permission.BLUETOOTH_ADVERTISE"
    const val PERMISSION_BLUETOOTH_CONNECT: String = "android.permission.BLUETOOTH_CONNECT"
    const val PERMISSION_POST_NOTIFICATIONS: String = "android.permission.POST_NOTIFICATIONS"
    const val PERMISSION_ACCESS_FINE_LOCATION: String = "android.permission.ACCESS_FINE_LOCATION"

    private val PERIODIC_TELEMETRY_SHORT_UUIDS: Set<String> = setOf(
        "2AD2",
        "2A37",
        CPS_MEASUREMENT_SHORT,
        CSC_MEASUREMENT_SHORT,
    )

    fun parseShortUuidU16(uuid: String): Int? {
        val trimmed = uuid.trim()
        val stripped = when {
            trimmed.startsWith("0x", ignoreCase = true) -> trimmed.substring(2)
            else -> trimmed
        }
        if (stripped.length == 4 && stripped.all { it.isDigit() || it.lowercaseChar() in 'a'..'f' }) {
            return stripped.toIntOrNull(16)
        }
        val lower = stripped.lowercase()
        if (lower.length == 36 && lower.startsWith("0000") && lower.endsWith(BT_SIG_BASE_UUID_SUFFIX)) {
            val hex = lower.substring(4, 8)
            if (hex.all { it.isDigit() || it in 'a'..'f' }) {
                return hex.toIntOrNull(16)
            }
        }
        return null
    }

    fun shortUuid(uuid: String): String {
        val code = parseShortUuidU16(uuid)
        return if (code != null) {
            code.toString(16).uppercase().padStart(4, '0')
        } else {
            uuid.trim().uppercase()
        }
    }

    fun canonicalUuid(uuid: String): String {
        val code = parseShortUuidU16(uuid)
        return if (code != null) {
            "0000${code.toString(16).lowercase().padStart(4, '0')}$BT_SIG_BASE_UUID_SUFFIX"
        } else {
            uuid.trim().lowercase()
        }
    }

    fun is16BitUuid(uuid: String): Boolean = parseShortUuidU16(uuid) != null

    fun formatUuidForDisplay(shortOrFullUuid: String): String {
        val norm = shortUuid(shortOrFullUuid)
        return if (is16BitUuid(norm)) "0x$norm" else norm
    }

    fun planFromUniFFI(spec: GattServerSpec): AndroidGattServerPlan {
        val input = SpecServerInput(
            advertisingName = spec.advertisingName,
            advertisingNameTruncated = spec.advertisingNameTruncated,
            advertisedServiceUuids = spec.advertisedServiceUuids,
            services = spec.services.map { svc -> svc.toInput() },
        )
        return plan(input)
    }

    /**
     * Converts a declarative GATT spec into an Android GATT Server + Legacy 31B Advertising plan:
     * - Retains `0x180A` DIS and `0x180F` BAS (Android permits full DIS/BAS registration).
     * - Attaches `0x2902` CCCD (`READ | WRITE`) to every Notify or Indicate characteristic
     *   (including CPS `0x2A63`, CSC `0x2A5B`, and 128-bit FE-C TX `6e40fec2-...`).
     * - Splits 31B Legacy Advertising: 16-bit SIG UUIDs (`1826`, `180D`, `1818`, `1816`) or
     *   128-bit vendor UUID (`6e40fec1-...`: 3B Flags + 18B UUID = 21B <= 31B) in primary packet,
     *   Local Name in Scan Response.
     */
    fun plan(spec: SpecServerInput): AndroidGattServerPlan {
        val plannedServices = spec.services.map { svc ->
            PlannedService(
                uuid = canonicalUuid(svc.uuid),
                shortUuid = shortUuid(svc.shortUuid),
                primary = svc.primary,
                advertise = svc.advertise,
                characteristics = svc.characteristics.map { ch -> planCharacteristic(ch) },
            )
        }

        val advertisedShorts = spec.advertisedServiceUuids
            .map { shortUuid(it) }
            .distinct()
        val advertisedCanonicals = advertisedShorts.map { canonicalUuid(it) }

        val (sanitizedName, truncatedNow) = truncateUtf8(spec.advertisingName, MAX_LOCAL_NAME_UTF8_BYTES)

        // Primary legacy advertising packet (<= 31B):
        // Flags AD structure (3B) +
        // 16-bit Service UUIDs (2B header + 2B * count) +
        // 128-bit Service UUIDs (2B header + 16B * count; single FE-C UUID = 3 + 18 = 21B <= 31B)
        val primaryBytes = 3 + if (advertisedShorts.isEmpty()) 0 else {
            var uuidBytes = 0
            var has16Bit = false
            var count128 = 0
            for (u in advertisedShorts) {
                if (parseShortUuidU16(u) != null) {
                    has16Bit = true
                    uuidBytes += 2
                } else {
                    count128 += 1
                }
            }
            (if (has16Bit) 2 + uuidBytes else 0) + (if (count128 > 0) 2 + 16 * count128 else 0)
        }

        // Scan response packet: Complete Local Name AD structure (2B header + UTF-8 bytes)
        val nameUtf8Bytes = sanitizedName.toByteArray(Charsets.UTF_8).size
        val scanResponseBytes = if (nameUtf8Bytes == 0) 0 else 2 + nameUtf8Bytes

        val advPlan = LegacyAdvertisingPlan(
            primaryServiceUuids = advertisedCanonicals,
            primaryServiceShortUuids = advertisedShorts,
            scanResponseLocalName = sanitizedName,
            localNameTruncated = spec.advertisingNameTruncated || truncatedNow,
            estimatedPrimaryPayloadBytes = primaryBytes,
            estimatedScanResponseBytes = scanResponseBytes,
        )

        return AndroidGattServerPlan(
            services = plannedServices,
            advertising = advPlan,
        )
    }

    private fun planCharacteristic(ch: SpecCharInput): PlannedCharacteristic {
        val p = ch.properties
        var propsMask = 0
        var permsMask = 0

        if (p.read) {
            propsMask = propsMask or PROP_READ
            permsMask = permsMask or PERM_READ
        }
        if (p.write) {
            propsMask = propsMask or PROP_WRITE
            permsMask = permsMask or PERM_WRITE
        }
        if (p.writeWithoutResponse) {
            propsMask = propsMask or PROP_WRITE_NO_RESPONSE
            permsMask = permsMask or PERM_WRITE
        }
        if (p.notify) {
            propsMask = propsMask or PROP_NOTIFY
        }
        if (p.indicate) {
            propsMask = propsMask or PROP_INDICATE
        }

        val descriptors = if (p.requiresCccd) {
            listOf(
                PlannedDescriptor(
                    uuid = CCCD_UUID,
                    shortUuid = CCCD_SHORT,
                    permissionsMask = PERM_READ or PERM_WRITE,
                ),
            )
        } else {
            emptyList()
        }

        return PlannedCharacteristic(
            uuid = canonicalUuid(ch.uuid),
            shortUuid = shortUuid(ch.shortUuid),
            properties = p,
            propertiesMask = propsMask,
            permissionsMask = permsMask,
            descriptors = descriptors,
            initialValue = ch.initialValue?.copyOf(),
        )
    }

    /**
     * Full list of runtime permissions to request from the user on a given Android API level.
     */
    fun requiredRuntimePermissions(sdkInt: Int): List<String> = when {
        sdkInt >= 33 -> listOf(
            PERMISSION_BLUETOOTH_ADVERTISE,
            PERMISSION_BLUETOOTH_CONNECT,
            PERMISSION_POST_NOTIFICATIONS,
        )
        sdkInt >= 31 -> listOf(
            PERMISSION_BLUETOOTH_ADVERTISE,
            PERMISSION_BLUETOOTH_CONNECT,
        )
        else -> listOf(
            PERMISSION_ACCESS_FINE_LOCATION,
        )
    }

    /**
     * Strict Bluetooth permissions required before opening `BluetoothGattServer` and advertising.
     */
    fun requiredBlePermissions(sdkInt: Int): List<String> = when {
        sdkInt >= 31 -> listOf(
            PERMISSION_BLUETOOTH_ADVERTISE,
            PERMISSION_BLUETOOTH_CONNECT,
        )
        else -> listOf(
            PERMISSION_ACCESS_FINE_LOCATION,
        )
    }

    /**
     * Returns whether a GATT service is optional (failure to register should warn, not abort core services).
     */
    fun isOptionalService(shortUuid: String): Boolean {
        val norm = shortUuid(shortUuid)
        return norm == DIS_SERVICE_SHORT || norm == BAS_SERVICE_SHORT
    }

    /**
     * Returns true when a protocol log characteristic should be retained in control-only mode
     * by excluding high-frequency periodic telemetry UUIDs (`2AD2`, `2A37`, `2A63`, `2A5B`).
     * Control characteristics (`2AD9`, `2ADA`, FE-C RX `6E40FEC3-...`, and FE-C TX `6E40FEC2-...`
     * Page `0x47`/`0x36` replies) remain visible.
     */
    fun isControlLogCharacteristic(characteristic: String): Boolean {
        val norm = shortUuid(characteristic)
        return norm !in PERIODIC_TELEMETRY_SHORT_UUIDS
    }

    private fun truncateUtf8(raw: String, maxBytes: Int): Pair<String, Boolean> {
        val rawBytes = raw.toByteArray(Charsets.UTF_8)
        if (rawBytes.size <= maxBytes) return raw to false
        val sb = StringBuilder()
        var used = 0
        var i = 0
        while (i < raw.length) {
            val cp = raw.codePointAt(i)
            val charCount = Character.charCount(cp)
            val piece = raw.substring(i, i + charCount)
            val pieceLen = piece.toByteArray(Charsets.UTF_8).size
            if (used + pieceLen > maxBytes) break
            sb.append(piece)
            used += pieceLen
            i += charCount
        }
        return sb.toString() to true
    }

    private fun GattServiceSpec.toInput(): SpecServiceInput = SpecServiceInput(
        uuid = uuid,
        shortUuid = shortUuid,
        primary = primary,
        advertise = advertise,
        characteristics = characteristics.map { it.toInput() },
    )

    private fun GattCharSpec.toInput(): SpecCharInput = SpecCharInput(
        uuid = uuid,
        shortUuid = shortUuid,
        properties = properties.toPlanned(),
        initialValue = initialValue,
    )

    private fun GattCharProperties.toPlanned(): PlannedCharProperties = PlannedCharProperties(
        read = read,
        write = write,
        writeWithoutResponse = writeWithoutResponse,
        notify = notify,
        indicate = indicate,
    )
}

/**
 * Pure-JVM tracker for asynchronous `BluetoothGattServer.addService` / `onServiceAdded`
 * callbacks across GATT rebuild generations so stale Binder callbacks from generation N
 * cannot advance registration during generation N+1.
 */
class ServiceRegistrationTracker {
    var generation: Long = 0L
        private set

    var inFlightServiceShortUuid: String? = null
        private set

    fun beginRebuild(): Long {
        generation += 1L
        inFlightServiceShortUuid = null
        return generation
    }

    fun clear() {
        inFlightServiceShortUuid = null
    }

    fun markInFlight(serviceShortOrFullUuid: String) {
        inFlightServiceShortUuid = AndroidGattSpecPlanner.shortUuid(serviceShortOrFullUuid)
    }

    /**
     * Validates an incoming `onServiceAdded` callback against the currently expected in-flight
     * service UUID. Returns `true` and clears `inFlightServiceShortUuid` only when an in-flight
     * service exists and its normalized UUID matches; otherwise leaves `inFlightServiceShortUuid`
     * untouched and returns `false`.
     */
    fun consumeServiceAdded(serviceUuid: String): Boolean {
        val expected = inFlightServiceShortUuid ?: return false
        val actual = AndroidGattSpecPlanner.shortUuid(serviceUuid)
        if (actual != expected) {
            return false
        }
        inFlightServiceShortUuid = null
        return true
    }
}
