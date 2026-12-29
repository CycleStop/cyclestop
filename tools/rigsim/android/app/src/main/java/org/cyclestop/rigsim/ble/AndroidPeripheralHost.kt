package org.cyclestop.rigsim.ble

import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothGatt
import android.bluetooth.BluetoothGattCharacteristic
import android.bluetooth.BluetoothGattDescriptor
import android.bluetooth.BluetoothGattServer
import android.bluetooth.BluetoothGattServerCallback
import android.bluetooth.BluetoothGattService
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothProfile
import android.bluetooth.BluetoothStatusCodes
import android.bluetooth.le.AdvertiseCallback
import android.bluetooth.le.AdvertiseData
import android.bluetooth.le.AdvertiseSettings
import android.bluetooth.le.BluetoothLeAdvertiser
import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.ParcelUuid
import android.util.Log
import uniffi.rigsim_core.PeripheralEffect
import uniffi.rigsim_core.ReadOutcome
import uniffi.rigsim_core.RigSimSession
import java.util.UUID

data class BleHostStatus(
    val bluetoothAvailable: Boolean = false,
    val bluetoothEnabled: Boolean = false,
    val multipleAdvertisementSupported: Boolean = false,
    val isBroadcastingRequested: Boolean = false,
    val isAdvertisingActive: Boolean = false,
    val effectiveAdvertisingName: String = "",
    val connectedDeviceCount: Int = 0,
    val statusMessage: String = "未启动广播",
    val errorMessage: String? = null,
)

/**
 * Thin Android BLE Peripheral host backed by a single [BluetoothGattServer] instance,
 * 31-byte Legacy [BluetoothLeAdvertiser] (Service UUIDs in primary packet + Local Name in
 * Scan Response), manual `0x2902` CCCD descriptors, full `0x180A` DIS & `0x180F` BAS
 * registration, and serial `onNotificationSent` backpressure pacing.
 */
@SuppressLint("MissingPermission")
class AndroidPeripheralHost(
    private val context: Context,
    private val session: RigSimSession,
    private val onStatusChanged: (BleHostStatus) -> Unit,
    private val onSessionEvent: () -> Unit,
) {
    companion object {
        private const val TAG = "RigSimBleHost"
        private const val CRITICAL_RETRY_DELAY_MS = 25L
        private val CCCD_JAVA_UUID: UUID = UUID.fromString(AndroidGattSpecPlanner.CCCD_UUID)
    }

    private val bluetoothManager: BluetoothManager? =
        context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager
    private val mainHandler = Handler(Looper.getMainLooper())

    private val lock = Any()
    private val backpressureQueue = AndroidBackpressureQueue()
    private val serviceRegistrationTracker = ServiceRegistrationTracker()
    private val connectedDevices = LinkedHashMap<String, BluetoothDevice>()
    private val subscriptions = HashMap<String, MutableSet<String>>() // shortCharUuid -> deviceAddresses
    private val cccdValues = HashMap<Pair<String, String>, ByteArray>() // (addr, shortCharUuid) -> 2B CCCD
    private val characteristicByShortUuid = HashMap<String, BluetoothGattCharacteristic>()
    private val pendingServicesToAdd = ArrayDeque<PlannedService>()

    private var gattServer: BluetoothGattServer? = null
    private var advertiser: BluetoothLeAdvertiser? = null
    private var currentPlan: AndroidGattServerPlan? = null
    private var isBroadcastingRequested: Boolean = false
    private var isAdvertisingActive: Boolean = false
    private var pendingResumeRunnable: Runnable? = null
    private var pendingRetryRunnable: Runnable? = null
    private var isCriticalRetryScheduled: Boolean = false
    private var statusMessage: String = "未启动广播"
    private var errorMessage: String? = null

    private val advertiseCallback = object : AdvertiseCallback() {
        override fun onStartSuccess(settingsInEffect: AdvertiseSettings?) {
            synchronized(lock) {
                isAdvertisingActive = true
                errorMessage = null
                val name = resolveEffectiveNameLocked()
                statusMessage = "广播中 · $name"
            }
            emitStatus()
        }

        override fun onStartFailure(errorCode: Int) {
            synchronized(lock) {
                isAdvertisingActive = false
                errorMessage = "BLE 广播启动失败 (code=$errorCode: ${describeAdvertiseError(errorCode)})"
                statusMessage = "广播启动失败"
            }
            Log.e(TAG, "onStartFailure: code=$errorCode")
            emitStatus()
        }
    }

    private val gattCallback = object : BluetoothGattServerCallback() {
        override fun onConnectionStateChange(device: BluetoothDevice, status: Int, newState: Int) {
            val addr = device.address ?: return
            var notifySessionDisconnect = false

            synchronized(lock) {
                when (newState) {
                    BluetoothProfile.STATE_CONNECTED -> {
                        connectedDevices[addr] = device
                        statusMessage = "已连接 ${connectedDevices.size} 台主机"
                    }
                    BluetoothProfile.STATE_DISCONNECTED -> {
                        connectedDevices.remove(addr)
                        backpressureQueue.onDeviceDisconnected(addr)

                        val affectedChars = mutableListOf<Pair<String, Int>>()
                        for ((shortChar, set) in subscriptions) {
                            if (set.remove(addr)) {
                                affectedChars.add(shortChar to set.size)
                            }
                        }
                        cccdValues.keys.removeAll { it.first == addr }

                        for ((shortChar, remaining) in affectedChars) {
                            backpressureQueue.pruneUnsubscribed(shortChar, addr, remaining)
                        }
                        notifySessionDisconnect = true
                        statusMessage = if (isAdvertisingActive) {
                            "广播中 · ${resolveEffectiveNameLocked()}"
                        } else {
                            "主机已断开"
                        }
                        cancelPendingRetryLocked()
                        drainQueueLocked()
                    }
                }
            }

            if (notifySessionDisconnect) {
                runCatching { session.onCentralDisconnected(addr) }
                    .onFailure { Log.w(TAG, "session.onCentralDisconnected failed", it) }
            }
            emitStatus()
            onSessionEvent()
        }

        override fun onServiceAdded(status: Int, service: BluetoothGattService) {
            val shortUuid = AndroidGattSpecPlanner.shortUuid(service.uuid.toString())
            synchronized(lock) {
                val gen = serviceRegistrationTracker.generation
                if (!isBroadcastingRequested) return

                val expectedShort = serviceRegistrationTracker.inFlightServiceShortUuid
                if (!serviceRegistrationTracker.consumeServiceAdded(service.uuid.toString())) {
                    Log.d(
                        TAG,
                        "Ignoring stale onServiceAdded for $shortUuid (expected=${expectedShort ?: "none"}, gen=$gen)",
                    )
                    return
                }

                if (status != BluetoothGatt.GATT_SUCCESS) {
                    val displayId = AndroidGattSpecPlanner.formatUuidForDisplay(shortUuid)
                    if (AndroidGattSpecPlanner.isOptionalService(shortUuid)) {
                        Log.w(TAG, "Optional service $displayId failed to register (status=$status), continuing")
                    } else {
                        errorMessage = "核心 GATT 服务 $displayId 注册失败 (status=$status)"
                        statusMessage = "GATT 注册失败"
                        emitStatusLockedCopy()
                        return
                    }
                }
                registerNextServiceOrAdvertiseLocked(gen)
            }
        }

        override fun onCharacteristicReadRequest(
            device: BluetoothDevice,
            requestId: Int,
            offset: Int,
            characteristic: BluetoothGattCharacteristic,
        ) {
            val server = synchronized(lock) { gattServer } ?: return
            val outcome = runCatching {
                session.onReadRequest(characteristic.uuid.toString())
            }.getOrElse { err ->
                Log.w(TAG, "onReadRequest failed", err)
                ReadOutcome.AttError(code = 0x0Eu.toUByte(), reason = err.message ?: "read error")
            }

            try {
                when (outcome) {
                    is ReadOutcome.Value -> {
                        val data = outcome.data
                        val slice = if (offset <= 0) {
                            data
                        } else if (offset >= data.size) {
                            ByteArray(0)
                        } else {
                            data.copyOfRange(offset, data.size)
                        }
                        server.sendResponse(device, requestId, BluetoothGatt.GATT_SUCCESS, offset, slice)
                    }
                    is ReadOutcome.AttError -> {
                        val attStatus = outcome.code.toInt() and 0xFF
                        server.sendResponse(device, requestId, attStatus, offset, null)
                    }
                }
            } catch (e: SecurityException) {
                Log.e(TAG, "Missing permission on sendResponse(read)", e)
            }
            onSessionEvent()
        }

        override fun onCharacteristicWriteRequest(
            device: BluetoothDevice,
            requestId: Int,
            characteristic: BluetoothGattCharacteristic,
            preparedWrite: Boolean,
            responseNeeded: Boolean,
            offset: Int,
            value: ByteArray?,
        ) {
            val server = synchronized(lock) { gattServer } ?: return
            val payload = value ?: ByteArray(0)

            // Respond to ATT Write Request first so Indication follows in BT SIG order.
            if (responseNeeded) {
                try {
                    server.sendResponse(device, requestId, BluetoothGatt.GATT_SUCCESS, offset, payload)
                } catch (e: SecurityException) {
                    Log.e(TAG, "Missing permission on sendResponse(write)", e)
                }
            }

            val addr = device.address ?: "unknown"
            val effects = runCatching {
                session.onWriteRequest(addr, characteristic.uuid.toString(), payload)
            }.getOrElse { err ->
                Log.w(TAG, "session.onWriteRequest failed", err)
                emptyList()
            }

            applyEffects(effects)
            onSessionEvent()
        }

        override fun onDescriptorReadRequest(
            device: BluetoothDevice,
            requestId: Int,
            offset: Int,
            descriptor: BluetoothGattDescriptor,
        ) {
            val server = synchronized(lock) { gattServer } ?: return
            val addr = device.address ?: "unknown"
            try {
                if (descriptor.uuid == CCCD_JAVA_UUID) {
                    val shortChar = AndroidGattSpecPlanner.shortUuid(descriptor.characteristic.uuid.toString())
                    val value = synchronized(lock) {
                        cccdValues[addr to shortChar] ?: BluetoothGattDescriptor.DISABLE_NOTIFICATION_VALUE
                    }
                    server.sendResponse(device, requestId, BluetoothGatt.GATT_SUCCESS, offset, value)
                } else {
                    server.sendResponse(device, requestId, BluetoothGatt.GATT_READ_NOT_PERMITTED, offset, null)
                }
            } catch (e: SecurityException) {
                Log.e(TAG, "Missing permission on sendResponse(descriptor read)", e)
            }
        }

        override fun onDescriptorWriteRequest(
            device: BluetoothDevice,
            requestId: Int,
            descriptor: BluetoothGattDescriptor,
            preparedWrite: Boolean,
            responseNeeded: Boolean,
            offset: Int,
            value: ByteArray?,
        ) {
            val server = synchronized(lock) { gattServer } ?: return
            val addr = device.address ?: "unknown"
            val raw = value ?: ByteArray(0)

            if (descriptor.uuid != CCCD_JAVA_UUID) {
                if (responseNeeded) {
                    runCatching {
                        server.sendResponse(device, requestId, BluetoothGatt.GATT_WRITE_NOT_PERMITTED, offset, null)
                    }
                }
                return
            }

            val charUuid = descriptor.characteristic.uuid.toString()
            val shortChar = AndroidGattSpecPlanner.shortUuid(charUuid)
            val subscribed = raw.contentEquals(BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE) ||
                raw.contentEquals(BluetoothGattDescriptor.ENABLE_INDICATION_VALUE)

            synchronized(lock) {
                val subs = subscriptions.getOrPut(shortChar) { LinkedHashSet() }
                if (subscribed) {
                    subs.add(addr)
                    cccdValues[addr to shortChar] = raw.copyOf()
                } else {
                    subs.remove(addr)
                    cccdValues[addr to shortChar] = BluetoothGattDescriptor.DISABLE_NOTIFICATION_VALUE
                    backpressureQueue.pruneUnsubscribed(shortChar, addr, subs.size)
                }
            }

            if (responseNeeded) {
                try {
                    server.sendResponse(device, requestId, BluetoothGatt.GATT_SUCCESS, offset, raw)
                } catch (e: SecurityException) {
                    Log.e(TAG, "Missing permission on sendResponse(CCCD write)", e)
                }
            }

            runCatching {
                session.onSubscriptionChanged(addr, charUuid, subscribed)
            }.onFailure { Log.w(TAG, "session.onSubscriptionChanged failed", it) }

            synchronized(lock) {
                drainQueueLocked()
            }
            emitStatus()
            onSessionEvent()
        }

        override fun onNotificationSent(device: BluetoothDevice?, status: Int) {
            synchronized(lock) {
                backpressureQueue.onNotificationSent(device?.address)
                cancelPendingRetryLocked()
                drainQueueLocked()
            }
        }
    }

    fun currentStatus(): BleHostStatus = synchronized(lock) { buildStatusLocked() }

    fun startBroadcasting(): Boolean {
        val disconnectedAddrs: List<String>
        synchronized(lock) {
            cancelPendingResumeLocked()
            cancelPendingRetryLocked()
            val adapter = bluetoothManager?.adapter
            if (adapter == null) {
                errorMessage = "当前设备不支持蓝牙硬件"
                statusMessage = "无蓝牙适配器"
                isBroadcastingRequested = false
                emitStatusLockedCopy()
                return false
            }
            if (!adapter.isEnabled) {
                errorMessage = "请先在系统设置中开启蓝牙"
                statusMessage = "蓝牙未开启"
                isBroadcastingRequested = false
                emitStatusLockedCopy()
                return false
            }
            if (!adapter.isMultipleAdvertisementSupported) {
                errorMessage = "当前设备蓝牙芯片不支持 BLE 外设广播"
                statusMessage = "不支持外设角色"
                isBroadcastingRequested = false
                emitStatusLockedCopy()
                return false
            }

            isBroadcastingRequested = true
            errorMessage = null
            statusMessage = "正在注册 GATT 服务..."
            disconnectedAddrs = rebuildGattAndAdvertiseLocked()
        }
        notifyCentralsDisconnected(disconnectedAddrs)
        emitStatus()
        if (disconnectedAddrs.isNotEmpty()) {
            onSessionEvent()
        }
        return true
    }

    fun stopBroadcasting(
        reasonStatus: String = "已停止广播",
        failureError: String? = null,
    ) {
        val disconnectedAddrs = mutableListOf<String>()
        synchronized(lock) {
            cancelPendingResumeLocked()
            cancelPendingRetryLocked()
            serviceRegistrationTracker.clear()
            isBroadcastingRequested = false
            stopAdvertisingLocked()
            disconnectedAddrs.addAll(connectedDevices.keys)
            disconnectAllLocked()
            closeGattServerLocked()
            statusMessage = reasonStatus
            errorMessage = failureError
        }
        notifyCentralsDisconnected(disconnectedAddrs)
        emitStatus()
        onSessionEvent()
    }

    fun applyEffects(effects: List<PeripheralEffect>) {
        if (effects.isEmpty()) return
        for (effect in effects) {
            when (effect) {
                is PeripheralEffect.NotifyOrIndicate -> handleNotifyEffect(effect)
                is PeripheralEffect.RebuildGattAndAdvertise -> {
                    val disconnectedAddrs = synchronized(lock) {
                        if (isBroadcastingRequested) {
                            statusMessage = "重建 GATT: ${effect.reason}"
                            rebuildGattAndAdvertiseLocked()
                        } else {
                            emptyList()
                        }
                    }
                    notifyCentralsDisconnected(disconnectedAddrs)
                    emitStatus()
                    if (disconnectedAddrs.isNotEmpty()) {
                        onSessionEvent()
                    }
                }
                is PeripheralEffect.DisconnectAll -> handleDisconnectAll(effect.reason, effect.resumeAfterMs)
            }
        }
    }

    fun shutdown() {
        stopBroadcasting()
    }

    private fun handleNotifyEffect(effect: PeripheralEffect.NotifyOrIndicate) {
        synchronized(lock) {
            if (!isBroadcastingRequested || gattServer == null) return
            val shortChar = AndroidGattSpecPlanner.shortUuid(effect.charUuid)
            val currentSubs = subscriptions[shortChar] ?: emptySet()

            // Gate targeted 0x2AD9 Control Point indications by active subscription
            val targetId = effect.targetCentralId
            if (targetId != null && shortChar == AndroidGattSpecPlanner.FTMS_CONTROL_POINT_SHORT) {
                if (!AndroidBackpressureQueue.shouldEnqueueControlPointIndication(targetId, currentSubs)) {
                    return
                }
            }
            if (targetId == null && currentSubs.isEmpty()) {
                return
            }

            backpressureQueue.enqueue(
                QueuedBleNotification(
                    characteristicUuid = shortChar,
                    payload = effect.payload,
                    confirmIndication = effect.isIndication,
                    isControlCritical = effect.isControlCritical,
                    targetCentralIds = targetId?.let { listOf(it) },
                    logLabel = effect.logLabel,
                ),
            )
            drainQueueLocked()
        }
    }

    private fun handleDisconnectAll(reason: String, resumeAfterMs: ULong?) {
        val disconnectedAddrs = mutableListOf<String>()
        synchronized(lock) {
            cancelPendingResumeLocked()
            stopAdvertisingLocked()
            disconnectedAddrs.addAll(connectedDevices.keys)
            disconnectAllLocked()
            statusMessage = if (resumeAfterMs != null && isBroadcastingRequested) {
                "已闪断 ($reason)，${resumeAfterMs}ms 后恢复广播"
            } else {
                "已断开全部连接 ($reason)"
            }

            if (resumeAfterMs != null && isBroadcastingRequested) {
                val gen = serviceRegistrationTracker.generation
                val delayMs = resumeAfterMs.toLong().coerceIn(200L, 30_000L)
                val runnable = Runnable {
                    val rebuiltDisconnectedAddrs = synchronized(lock) {
                        if (isBroadcastingRequested && serviceRegistrationTracker.generation == gen) {
                            rebuildGattAndAdvertiseLocked()
                        } else {
                            emptyList()
                        }
                    }
                    notifyCentralsDisconnected(rebuiltDisconnectedAddrs)
                    emitStatus()
                    if (rebuiltDisconnectedAddrs.isNotEmpty()) {
                        onSessionEvent()
                    }
                }
                pendingResumeRunnable = runnable
                mainHandler.postDelayed(runnable, delayMs)
            }
        }
        notifyCentralsDisconnected(disconnectedAddrs)
        emitStatus()
        onSessionEvent()
    }

    private fun rebuildGattAndAdvertiseLocked(): List<String> {
        val gen = serviceRegistrationTracker.beginRebuild()
        cancelPendingRetryLocked()

        stopAdvertisingLocked()

        // Snapshot and clear connected devices & subscriptions BEFORE calling server.clearServices()
        // so no phantom connected centrals survive a GATT rebuild.
        val previouslyConnected = connectedDevices.entries.toList()
        val disconnectedAddrs = previouslyConnected.map { it.key }
        connectedDevices.clear()
        backpressureQueue.clear()
        subscriptions.clear()
        cccdValues.clear()
        characteristicByShortUuid.clear()
        pendingServicesToAdd.clear()

        val existingServer = gattServer
        if (existingServer != null) {
            for ((addr, device) in previouslyConnected) {
                runCatching { existingServer.cancelConnection(device) }
                    .onFailure { Log.w(TAG, "cancelConnection failed during GATT rebuild for $addr", it) }
            }
        }

        val spec = runCatching { session.gattSpec() }.getOrElse { err ->
            errorMessage = "读取 GATT 规格失败: ${err.message}"
            statusMessage = "规格错误"
            return disconnectedAddrs
        }
        val plan = AndroidGattSpecPlanner.planFromUniFFI(spec)
        currentPlan = plan

        val manager = bluetoothManager
        if (manager == null) {
            errorMessage = "BluetoothManager 不可用"
            return disconnectedAddrs
        }

        // Reuse single BluetoothGattServer instance; clear existing services before re-adding
        var server = gattServer
        if (server == null) {
            try {
                server = manager.openGattServer(context, gattCallback)
            } catch (e: SecurityException) {
                errorMessage = "缺少 BLUETOOTH_CONNECT 权限，无法打开 GATT Server"
                statusMessage = "权限不足"
                isBroadcastingRequested = false
                return disconnectedAddrs
            }
            if (server == null) {
                errorMessage = "系统拒绝创建 BluetoothGattServer"
                statusMessage = "GATT Server 创建失败"
                isBroadcastingRequested = false
                return disconnectedAddrs
            }
            gattServer = server
        } else {
            runCatching { server.clearServices() }
                .onFailure { Log.w(TAG, "clearServices failed", it) }
        }

        // Best-effort set local adapter name for Scan Response Local Name
        try {
            val adapter = manager.adapter
            val desiredName = plan.advertising.scanResponseLocalName
            if (adapter != null && desiredName.isNotBlank() && adapter.name != desiredName) {
                adapter.setName(desiredName)
            }
        } catch (e: SecurityException) {
            Log.w(TAG, "Could not update adapter local name", e)
        }

        pendingServicesToAdd.addAll(plan.services)
        registerNextServiceOrAdvertiseLocked(gen)
        return disconnectedAddrs
    }

    private fun registerNextServiceOrAdvertiseLocked(expectedGeneration: Long) {
        if (expectedGeneration != serviceRegistrationTracker.generation || !isBroadcastingRequested) return
        val server = gattServer ?: return

        while (pendingServicesToAdd.isNotEmpty()) {
            val nextPlanned = pendingServicesToAdd.removeFirst()
            val androidService = buildAndroidService(nextPlanned)
            val displayId = AndroidGattSpecPlanner.formatUuidForDisplay(nextPlanned.shortUuid)
            serviceRegistrationTracker.markInFlight(nextPlanned.shortUuid)
            val accepted = try {
                server.addService(androidService)
            } catch (e: SecurityException) {
                serviceRegistrationTracker.clear()
                errorMessage = "缺少蓝牙权限，无法注册服务 $displayId"
                statusMessage = "权限不足"
                return
            }
            if (accepted) {
                // Wait for async onServiceAdded callback before adding next service
                return
            } else {
                serviceRegistrationTracker.clear()
                if (!AndroidGattSpecPlanner.isOptionalService(nextPlanned.shortUuid)) {
                    errorMessage = "无法注册核心 GATT 服务 $displayId"
                    statusMessage = "GATT 注册失败"
                    return
                } else {
                    Log.w(TAG, "Optional service $displayId rejected synchronously, skipping")
                }
            }
        }

        // All services registered; start 31-byte Legacy Advertising
        startLegacyAdvertisingLocked()
    }

    private fun buildAndroidService(planned: PlannedService): BluetoothGattService {
        val serviceType = if (planned.primary) {
            BluetoothGattService.SERVICE_TYPE_PRIMARY
        } else {
            BluetoothGattService.SERVICE_TYPE_SECONDARY
        }
        val service = BluetoothGattService(UUID.fromString(planned.uuid), serviceType)

        for (charPlan in planned.characteristics) {
            val characteristic = BluetoothGattCharacteristic(
                UUID.fromString(charPlan.uuid),
                charPlan.propertiesMask,
                charPlan.permissionsMask,
            )
            for (descPlan in charPlan.descriptors) {
                val descriptor = BluetoothGattDescriptor(
                    UUID.fromString(descPlan.uuid),
                    descPlan.permissionsMask,
                )
                characteristic.addDescriptor(descriptor)
            }
            service.addCharacteristic(characteristic)
            characteristicByShortUuid[charPlan.shortUuid] = characteristic
        }

        return service
    }

    private fun startLegacyAdvertisingLocked() {
        val adapter = bluetoothManager?.adapter ?: return
        val adv = adapter.bluetoothLeAdvertiser
        if (adv == null) {
            errorMessage = "BluetoothLeAdvertiser 不可用"
            statusMessage = "广播不可用"
            return
        }
        advertiser = adv

        val plan = currentPlan ?: return
        val settings = AdvertiseSettings.Builder()
            .setAdvertiseMode(AdvertiseSettings.ADVERTISE_MODE_LOW_LATENCY)
            .setTxPowerLevel(AdvertiseSettings.ADVERTISE_TX_POWER_HIGH)
            .setConnectable(true)
            .setTimeout(0)
            .build()

        // Primary 31B legacy packet: Service UUIDs ONLY (16-bit SIG or 128-bit FE-C;
        // Local Name stays in Scan Response so 3B Flags + 18B 128-bit UUID = 21B <= 31B).
        val primaryBuilder = AdvertiseData.Builder()
            .setIncludeDeviceName(false)
            .setIncludeTxPowerLevel(false)
        for (uuidStr in plan.advertising.primaryServiceUuids) {
            primaryBuilder.addServiceUuid(ParcelUuid(UUID.fromString(uuidStr)))
        }

        // Scan Response 31B packet: Local Name ONLY
        val scanResponse = AdvertiseData.Builder()
            .setIncludeDeviceName(true)
            .setIncludeTxPowerLevel(false)
            .build()

        try {
            adv.startAdvertising(settings, primaryBuilder.build(), scanResponse, advertiseCallback)
        } catch (e: SecurityException) {
            errorMessage = "缺少 BLUETOOTH_ADVERTISE 权限"
            statusMessage = "权限不足"
            isAdvertisingActive = false
        }
    }

    private fun stopAdvertisingLocked() {
        val adv = advertiser
        if (adv != null) {
            runCatching { adv.stopAdvertising(advertiseCallback) }
                .onFailure { Log.w(TAG, "stopAdvertising failed", it) }
        }
        isAdvertisingActive = false
    }

    private fun disconnectAllLocked() {
        cancelPendingRetryLocked()
        val server = gattServer
        if (server != null) {
            for (device in connectedDevices.values.toList()) {
                runCatching { server.cancelConnection(device) }
                    .onFailure { Log.w(TAG, "cancelConnection failed for ${device.address}", it) }
            }
        }
        connectedDevices.clear()
        subscriptions.clear()
        cccdValues.clear()
        backpressureQueue.clear()
    }

    private fun closeGattServerLocked() {
        cancelPendingRetryLocked()
        serviceRegistrationTracker.clear()
        val server = gattServer
        gattServer = null
        characteristicByShortUuid.clear()
        pendingServicesToAdd.clear()
        if (server != null) {
            runCatching { server.clearServices() }
            runCatching { server.close() }
        }
    }

    private fun cancelPendingResumeLocked() {
        pendingResumeRunnable?.let { mainHandler.removeCallbacks(it) }
        pendingResumeRunnable = null
    }

    private fun cancelPendingRetryLocked() {
        pendingRetryRunnable?.let { mainHandler.removeCallbacks(it) }
        pendingRetryRunnable = null
        isCriticalRetryScheduled = false
    }

    private fun scheduleCriticalRetryLocked() {
        cancelPendingRetryLocked()
        val gen = serviceRegistrationTracker.generation
        isCriticalRetryScheduled = true
        val runnable = Runnable {
            synchronized(lock) {
                pendingRetryRunnable = null
                isCriticalRetryScheduled = false
                if (isBroadcastingRequested && serviceRegistrationTracker.generation == gen) {
                    drainQueueLocked()
                }
            }
        }
        pendingRetryRunnable = runnable
        mainHandler.postDelayed(runnable, CRITICAL_RETRY_DELAY_MS)
    }

    private fun notifyCentralsDisconnected(addrs: List<String>) {
        for (addr in addrs) {
            runCatching { session.onCentralDisconnected(addr) }
                .onFailure { Log.w(TAG, "session.onCentralDisconnected failed for $addr", it) }
        }
    }

    private fun drainQueueLocked() {
        if (isCriticalRetryScheduled) return
        val server = gattServer ?: return
        while (true) {
            val next = backpressureQueue.pollNextForSend { shortChar ->
                subscriptions[shortChar]?.toSet() ?: emptySet()
            } ?: return

            val device = connectedDevices[next.deviceId]
            val characteristic = characteristicByShortUuid[next.characteristicUuid]
            if (device == null || characteristic == null) {
                backpressureQueue.markSendFailedImmediately()
                continue
            }

            var isSecurityFailure = false
            val sent = try {
                sendNotificationCompat(
                    server = server,
                    device = device,
                    characteristic = characteristic,
                    confirm = next.confirmIndication,
                    payload = next.payload,
                )
            } catch (e: SecurityException) {
                Log.w(TAG, "Missing permission while sending notification", e)
                isSecurityFailure = true
                false
            } catch (e: Throwable) {
                Log.w(TAG, "notifyCharacteristicChanged threw", e)
                false
            }

            if (sent) {
                // Wait serially for onNotificationSent before dispatching the next packet
                return
            } else if (isSecurityFailure) {
                backpressureQueue.markSendFailedImmediately()
            } else if (backpressureQueue.requeueFailedCriticalOrDrop(next)) {
                Log.d(
                    TAG,
                    "Scheduling ${CRITICAL_RETRY_DELAY_MS}ms retry (${next.retryCount + 1}/${AndroidBackpressureQueue.DEFAULT_MAX_CRITICAL_RETRIES}) for critical ${next.characteristicUuid} to ${next.deviceId}",
                )
                scheduleCriticalRetryLocked()
                return
            }
        }
    }

    @Suppress("DEPRECATION")
    private fun sendNotificationCompat(
        server: BluetoothGattServer,
        device: BluetoothDevice,
        characteristic: BluetoothGattCharacteristic,
        confirm: Boolean,
        payload: ByteArray,
    ): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val code = server.notifyCharacteristicChanged(device, characteristic, confirm, payload)
            code == BluetoothStatusCodes.SUCCESS
        } else {
            characteristic.value = payload
            server.notifyCharacteristicChanged(device, characteristic, confirm)
        }
    }

    private fun resolveEffectiveNameLocked(): String {
        val adapterName = runCatching { bluetoothManager?.adapter?.name }.getOrNull()
        if (!adapterName.isNullOrBlank()) return adapterName
        return currentPlan?.advertising?.scanResponseLocalName ?: "CS-RigSim"
    }

    private fun buildStatusLocked(): BleHostStatus {
        val adapter: BluetoothAdapter? = bluetoothManager?.adapter
        return BleHostStatus(
            bluetoothAvailable = adapter != null,
            bluetoothEnabled = adapter?.isEnabled == true,
            multipleAdvertisementSupported = adapter?.isMultipleAdvertisementSupported == true,
            isBroadcastingRequested = isBroadcastingRequested,
            isAdvertisingActive = isAdvertisingActive,
            effectiveAdvertisingName = resolveEffectiveNameLocked(),
            connectedDeviceCount = connectedDevices.size,
            statusMessage = statusMessage,
            errorMessage = errorMessage,
        )
    }

    private fun emitStatusLockedCopy() {
        val snap = buildStatusLocked()
        mainHandler.post { onStatusChanged(snap) }
    }

    private fun emitStatus() {
        val snap = synchronized(lock) { buildStatusLocked() }
        mainHandler.post { onStatusChanged(snap) }
    }

    private fun describeAdvertiseError(code: Int): String = when (code) {
        AdvertiseCallback.ADVERTISE_FAILED_DATA_TOO_LARGE -> "DATA_TOO_LARGE (>31B)"
        AdvertiseCallback.ADVERTISE_FAILED_TOO_MANY_ADVERTISERS -> "TOO_MANY_ADVERTISERS"
        AdvertiseCallback.ADVERTISE_FAILED_ALREADY_STARTED -> "ALREADY_STARTED"
        AdvertiseCallback.ADVERTISE_FAILED_INTERNAL_ERROR -> "INTERNAL_ERROR"
        AdvertiseCallback.ADVERTISE_FAILED_FEATURE_UNSUPPORTED -> "FEATURE_UNSUPPORTED"
        else -> "UNKNOWN"
    }
}
