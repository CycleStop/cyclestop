import CoreBluetooth
import CycleStopCore
import Foundation

/// Live peripheral discovery record emitted from real `CoreBluetoothTransport` to SwiftUI device lists.
struct RealBleDiscoveredEvent: Sendable, Equatable {
    let deviceId: String
    let name: String
    let rssi: Int
    let serviceUuids: [String]
}

/// Real CoreBluetooth connection lifecycle event emitted to `CycleKitMobileRuntimeBridge` / `AppShellStore`.
struct RealBleConnectionEvent: Sendable, Equatable {
    let deviceId: String
    let name: String?
    let connected: Bool
    let isUnexpectedDisconnect: Bool
    let errorDetail: String?
}

/// Thin CoreBluetooth transport implementing UniFFI `MobileBleIoPort` on a dedicated serial queue.
///
/// Key iOS-specific invariants:
/// - All `CBCentralManager` and `CBPeripheral` callbacks execute on `bleQueue` and forward
///   strictly non-blocking events (`session.on*`) into Rust's MPSC channel (never blocking `@MainActor`).
/// - **Zero-change Rust handshake adapter (`requestMtu`)**: iOS automatically negotiates ATT MTU
///   and exposes no explicit `requestMtu` API. `requestMtu(deviceId:mtu:)` reads
///   `peripheral.maximumWriteValueLength(for: .withoutResponse) + 3` (clamped `>= 23`) and
///   immediately posts `session.onMtuChanged(deviceId:mtu:ok:true)` on `bleQueue`, allowing
///   `native/cyclekit-mobile/src/ble_orchestrator.rs` to advance to `discoverServices` untouched.
/// - Queues `startScan` requests issued before `.poweredOn` and resumes automatically once ready.
/// - Decodes `0x2ADA` (FTMS Machine Status) in addition to forwarding raw bytes to Rust so
///   `FTMS_STOPPED_BY_USER (0x02)` surfaces immediate Chinese safety alerts.
/// - Distinguishes user-initiated disconnects from unexpected mid-ride drops to power
///   exponential-backoff auto-reconnect (`BleReconnectBackoffPolicy`).
/// - Registers `CBCentralManagerOptionRestoreIdentifierKey` for background state preservation.
final class CoreBluetoothTransport: NSObject, @unchecked Sendable, MobileBleIoPort {
    private static let restoreIdentifier = CycleKitAuthConstants.storage.bleRestoreIdentifier

    private let bleQueue = DispatchQueue(label: "cn.cyclestop.cyclekit.ble", qos: .userInitiated)
    private var central: CBCentralManager!
    private weak var session: CycleKitMobileSessionProtocol?

    private var discoveredPeripherals: [String: CBPeripheral] = [:]
    private var characteristicMap: [String: [String: CBCharacteristic]] = [:]
    private var pendingServiceDiscoveryCounts: [String: Int] = [:]
    private var pendingScanServiceUuids: [String]?
    private var userInitiatedDisconnectIds: Set<String> = []

    // UI/Bridge observation callbacks (invoked from bleQueue; receivers hop to @MainActor)
    private var onAdapterStateChanged: (@Sendable (BleAdapterStatus) -> Void)?
    private var onDeviceDiscovered: (@Sendable (RealBleDiscoveredEvent) -> Void)?
    private var onConnectionStateChanged: (@Sendable (RealBleConnectionEvent) -> Void)?
    private var onFtmsStatusEvent: (@Sendable (String, FtmsStatusEvent) -> Void)?
    private var onDiagnosticEvent: (@Sendable (String, String) -> Void)?

    // Sampling state on bleQueue to prevent high-frequency ERG/SIM writes from flooding the diagnostic ring
    private var lastCpTxOpCode: UInt8?
    private var lastCpTxTimestamp: TimeInterval = 0
    private var lastCpRxOkOpCode: UInt8?
    private var lastCpRxOkTimestamp: TimeInterval = 0
    private static let highFreqCpSampleIntervalSec: TimeInterval = 5.0

    override init() {
        super.init()
        self.central = CBCentralManager(
            delegate: self,
            queue: bleQueue,
            options: [
                CBCentralManagerOptionRestoreIdentifierKey: Self.restoreIdentifier,
                CBCentralManagerOptionShowPowerAlertKey: true
            ]
        )
    }

    func attachSession(_ session: CycleKitMobileSessionProtocol) {
        bleQueue.async { [weak self] in
            self?.session = session
        }
    }

    func setObserverCallbacks(
        onAdapterState: @escaping @Sendable (BleAdapterStatus) -> Void,
        onDiscovered: @escaping @Sendable (RealBleDiscoveredEvent) -> Void,
        onConnectionChanged: @escaping @Sendable (RealBleConnectionEvent) -> Void,
        onFtmsStatus: @escaping @Sendable (String, FtmsStatusEvent) -> Void,
        onDiagnosticEvent: (@Sendable (String, String) -> Void)? = nil
    ) {
        bleQueue.async { [weak self] in
            guard let self else { return }
            self.onAdapterStateChanged = onAdapterState
            self.onDeviceDiscovered = onDiscovered
            self.onConnectionStateChanged = onConnectionChanged
            self.onFtmsStatusEvent = onFtmsStatus
            self.onDiagnosticEvent = onDiagnosticEvent
            onAdapterState(Self.mapAdapterStatus(self.central.state))
        }
    }

    // MARK: - MobileBleIoPort (invoked by Rust BLE orchestrator thread)

    func startScan(serviceUuids: [String]) throws {
        bleQueue.async { [weak self] in
            guard let self else { return }
            guard self.central.state == .poweredOn else {
                self.pendingScanServiceUuids = serviceUuids
                self.onAdapterStateChanged?(Self.mapAdapterStatus(self.central.state))
                return
            }
            self.pendingScanServiceUuids = nil
            let filters = serviceUuids.compactMap { CBUUID(string: $0) }
            self.central.scanForPeripherals(
                withServices: filters.isEmpty ? nil : filters,
                options: [CBCentralManagerScanOptionAllowDuplicatesKey: false]
            )
        }
    }

    func stopScan() throws {
        bleQueue.async { [weak self] in
            guard let self else { return }
            self.pendingScanServiceUuids = nil
            if self.central.state == .poweredOn {
                self.central.stopScan()
            }
        }
    }

    func connect(deviceId: String) throws {
        // Never synchronously block the main thread on `bleQueue.sync`.
        if Thread.isMainThread {
            bleQueue.async { [weak self] in
                guard let self, self.central.state == .poweredOn else { return }
                self.userInitiatedDisconnectIds.remove(deviceId)
                if let peripheral = self.resolvePeripheralLocked(deviceId: deviceId) {
                    peripheral.delegate = self
                    self.central.connect(peripheral, options: [
                        CBConnectPeripheralOptionNotifyOnDisconnectionKey: true
                    ])
                }
            }
            return
        }
        var missingError: MobileBleIoError?
        bleQueue.sync {
            guard self.central.state == .poweredOn else {
                missingError = .AdapterUnavailable(detail: "CoreBluetooth state=\(self.central.state.rawValue)")
                return
            }
            self.userInitiatedDisconnectIds.remove(deviceId)
            if let peripheral = self.resolvePeripheralLocked(deviceId: deviceId) {
                peripheral.delegate = self
                self.central.connect(peripheral, options: [
                    CBConnectPeripheralOptionNotifyOnDisconnectionKey: true
                ])
            } else {
                missingError = .DeviceNotFound(deviceId: deviceId)
            }
        }
        if let err = missingError { throw err }
    }

    /// iOS negotiates ATT MTU automatically; immediately report effective negotiated MTU back to Rust.
    func requestMtu(deviceId: String, mtu: UInt32) throws {
        bleQueue.async { [weak self] in
            guard let self else { return }
            guard let peripheral = self.resolvePeripheralLocked(deviceId: deviceId) else {
                self.session?.onMtuChanged(deviceId: deviceId, mtu: 23, ok: false)
                return
            }
            let maxWrite = peripheral.maximumWriteValueLength(for: .withoutResponse)
            let effectiveMtu = UInt32(max(23, maxWrite + 3))
            self.session?.onMtuChanged(deviceId: deviceId, mtu: effectiveMtu, ok: true)
        }
    }

    func discoverServices(deviceId: String) throws {
        bleQueue.async { [weak self] in
            guard let self, let peripheral = self.resolvePeripheralLocked(deviceId: deviceId) else { return }
            self.characteristicMap[deviceId] = [:]
            peripheral.discoverServices(nil)
        }
    }

    func readCharacteristic(deviceId: String, characteristicUuid: String) throws {
        bleQueue.async { [weak self] in
            guard let self,
                  let peripheral = self.resolvePeripheralLocked(deviceId: deviceId),
                  let ch = self.findCharacteristicLocked(deviceId: deviceId, uuid: characteristicUuid) else {
                self?.session?.onCharacteristicRead(
                    deviceId: deviceId,
                    characteristicUuid: characteristicUuid,
                    value: Data(),
                    ok: false,
                    error: "Characteristic not found"
                )
                return
            }
            peripheral.readValue(for: ch)
        }
    }

    func writeCharacteristic(
        deviceId: String,
        characteristicUuid: String,
        payload: Data,
        withResponse: Bool
    ) throws {
        bleQueue.async { [weak self] in
            guard let self,
                  let peripheral = self.resolvePeripheralLocked(deviceId: deviceId),
                  let ch = self.findCharacteristicLocked(deviceId: deviceId, uuid: characteristicUuid) else {
                self?.session?.onCharacteristicWrite(
                    deviceId: deviceId,
                    characteristicUuid: characteristicUuid,
                    ok: false,
                    error: "Characteristic not found"
                )
                return
            }
            let canonical = Self.canonicalUuid(ch.uuid)
            if canonical == BleGattUuids.ftmsControlPoint,
               let summary = BleGattProtocolCodec.formatSanitizedFtmsControlWriteSummary(payload) {
                let now = ProcessInfo.processInfo.systemUptime
                let isHighFreqTarget = (summary.opCode == 0x05 || summary.opCode == 0x11)
                let shouldEmit = !isHighFreqTarget
                    || self.lastCpTxOpCode != summary.opCode
                    || (now - self.lastCpTxTimestamp) >= Self.highFreqCpSampleIntervalSec
                if shouldEmit {
                    self.lastCpTxOpCode = summary.opCode
                    self.lastCpTxTimestamp = now
                    self.onDiagnosticEvent?("ftms_cp_tx", summary.detail)
                }
            }
            let writeType: CBCharacteristicWriteType = withResponse ? .withResponse : .withoutResponse
            peripheral.writeValue(payload, for: ch, type: writeType)
            if !withResponse {
                self.session?.onCharacteristicWrite(
                    deviceId: deviceId,
                    characteristicUuid: canonical,
                    ok: true,
                    error: nil
                )
            }
        }
    }

    func subscribeCharacteristic(
        deviceId: String,
        characteristicUuid: String,
        useIndication: Bool
    ) throws {
        bleQueue.async { [weak self] in
            guard let self,
                  let peripheral = self.resolvePeripheralLocked(deviceId: deviceId),
                  let ch = self.findCharacteristicLocked(deviceId: deviceId, uuid: characteristicUuid) else {
                self?.session?.onSubscribeResult(
                    deviceId: deviceId,
                    characteristicUuid: characteristicUuid,
                    ok: false,
                    error: "Characteristic not found"
                )
                return
            }
            if useIndication && !ch.properties.contains(.indicate) {
                self.session?.onSubscribeResult(
                    deviceId: deviceId,
                    characteristicUuid: Self.canonicalUuid(ch.uuid),
                    ok: false,
                    error: "Missing PROPERTY_INDICATE capability"
                )
                return
            }
            peripheral.setNotifyValue(true, for: ch)
        }
    }

    func unsubscribeCharacteristic(deviceId: String, characteristicUuid: String) throws {
        bleQueue.async { [weak self] in
            guard let self,
                  let peripheral = self.resolvePeripheralLocked(deviceId: deviceId),
                  let ch = self.findCharacteristicLocked(deviceId: deviceId, uuid: characteristicUuid) else {
                return
            }
            peripheral.setNotifyValue(false, for: ch)
        }
    }

    func disconnect(deviceId: String) throws {
        bleQueue.async { [weak self] in
            guard let self else { return }
            self.userInitiatedDisconnectIds.insert(deviceId)
            guard let peripheral = self.resolvePeripheralLocked(deviceId: deviceId) else { return }
            self.central.cancelPeripheralConnection(peripheral)
        }
    }

    // MARK: - Private helpers (bleQueue only)

    private func resolvePeripheralLocked(deviceId: String) -> CBPeripheral? {
        if let cached = discoveredPeripherals[deviceId] { return cached }
        guard let uuid = UUID(uuidString: deviceId) else { return nil }
        if let retrieved = central.retrievePeripherals(withIdentifiers: [uuid]).first {
            discoveredPeripherals[deviceId] = retrieved
            return retrieved
        }
        return nil
    }

    private func findCharacteristicLocked(deviceId: String, uuid: String) -> CBCharacteristic? {
        characteristicMap[deviceId]?[uuid.lowercased()]
    }

    private static func mapAdapterStatus(_ state: CBManagerState) -> BleAdapterStatus {
        switch state {
        case .poweredOn: return .poweredOn
        case .poweredOff: return .poweredOff
        case .unauthorized: return .unauthorized
        case .unsupported: return .unsupported
        case .resetting: return .resetting
        case .unknown: return .unknown
        @unknown default: return .unknown
        }
    }

    /// Expands 16-bit / 32-bit Bluetooth SIG UUIDs to canonical lowercase 128-bit UUID strings
    /// matching `cyclekit-core` protocol constants (e.g. `0x2AD9` -> `00002ad9-0000-1000-8000-00805f9b34fb`).
    static func canonicalUuid(_ uuid: CBUUID) -> String {
        let raw = uuid.uuidString.lowercased()
        switch raw.count {
        case 4:
            return "0000\(raw)-0000-1000-8000-00805f9b34fb"
        case 8:
            return "\(raw)-0000-1000-8000-00805f9b34fb"
        default:
            return raw
        }
    }
}

extension CoreBluetoothTransport: CBCentralManagerDelegate {
    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        let status = Self.mapAdapterStatus(central.state)
        onAdapterStateChanged?(status)
        if status == .poweredOn, let queuedServices = pendingScanServiceUuids {
            pendingScanServiceUuids = nil
            let filters = queuedServices.compactMap { CBUUID(string: $0) }
            central.scanForPeripherals(
                withServices: filters.isEmpty ? nil : filters,
                options: [CBCentralManagerScanOptionAllowDuplicatesKey: false]
            )
        }
    }

    func centralManager(_ central: CBCentralManager, willRestoreState dict: [String: Any]) {
        guard let restored = dict[CBCentralManagerRestoredStatePeripheralsKey] as? [CBPeripheral] else { return }
        for peripheral in restored {
            let id = peripheral.identifier.uuidString
            peripheral.delegate = self
            discoveredPeripherals[id] = peripheral
            if peripheral.state == .connected {
                session?.onConnected(deviceId: id)
                onConnectionStateChanged?(RealBleConnectionEvent(
                    deviceId: id,
                    name: peripheral.name,
                    connected: true,
                    isUnexpectedDisconnect: false,
                    errorDetail: nil
                ))
            }
        }
    }

    func centralManager(
        _ central: CBCentralManager,
        didDiscover peripheral: CBPeripheral,
        advertisementData: [String: Any],
        rssi RSSI: NSNumber
    ) {
        let id = peripheral.identifier.uuidString
        discoveredPeripherals[id] = peripheral
        let services = (advertisementData[CBAdvertisementDataServiceUUIDsKey] as? [CBUUID] ?? [])
            .map(Self.canonicalUuid)
        let name = ((advertisementData[CBAdvertisementDataLocalNameKey] as? String) ?? peripheral.name)?
            .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        session?.onScanResult(deviceId: id, name: name.isEmpty ? nil : name, rssi: RSSI.int32Value, serviceUuids: services)
        onDeviceDiscovered?(RealBleDiscoveredEvent(
            deviceId: id,
            name: name.isEmpty ? "蓝牙传感器 \(id.prefix(6))" : name,
            rssi: RSSI.intValue,
            serviceUuids: services
        ))
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        let id = peripheral.identifier.uuidString
        peripheral.delegate = self
        session?.onConnected(deviceId: id)
        onConnectionStateChanged?(RealBleConnectionEvent(
            deviceId: id,
            name: peripheral.name,
            connected: true,
            isUnexpectedDisconnect: false,
            errorDetail: nil
        ))
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
        let id = peripheral.identifier.uuidString
        let code = Int32((error as NSError?)?.code ?? -1)
        session?.onDisconnected(deviceId: id, statusCode: code)
        onConnectionStateChanged?(RealBleConnectionEvent(
            deviceId: id,
            name: peripheral.name,
            connected: false,
            isUnexpectedDisconnect: false,
            errorDetail: error?.localizedDescription
        ))
    }

    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) {
        let id = peripheral.identifier.uuidString
        let wasUserDisconnect = userInitiatedDisconnectIds.remove(id) != nil
        characteristicMap.removeValue(forKey: id)
        pendingServiceDiscoveryCounts.removeValue(forKey: id)
        let code = Int32((error as NSError?)?.code ?? 0)
        session?.onDisconnected(deviceId: id, statusCode: code)
        onConnectionStateChanged?(RealBleConnectionEvent(
            deviceId: id,
            name: peripheral.name,
            connected: false,
            isUnexpectedDisconnect: !wasUserDisconnect,
            errorDetail: error?.localizedDescription
        ))
    }
}

extension CoreBluetoothTransport: CBPeripheralDelegate {
    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        let id = peripheral.identifier.uuidString
        guard error == nil, let services = peripheral.services, !services.isEmpty else {
            session?.onServicesDiscovered(deviceId: id, characteristics: [])
            return
        }
        pendingServiceDiscoveryCounts[id] = services.count
        for service in services {
            peripheral.discoverCharacteristics(nil, for: service)
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        let id = peripheral.identifier.uuidString
        if let chars = service.characteristics {
            var table = characteristicMap[id] ?? [:]
            for ch in chars {
                table[Self.canonicalUuid(ch.uuid)] = ch
            }
            characteristicMap[id] = table
        }
        let remaining = (pendingServiceDiscoveryCounts[id] ?? 1) - 1
        if remaining > 0 {
            pendingServiceDiscoveryCounts[id] = remaining
            return
        }
        pendingServiceDiscoveryCounts.removeValue(forKey: id)
        let allDiscovered: [MobileDiscoveredCharacteristic] = (peripheral.services ?? []).flatMap { svc in
            let svcUuid = Self.canonicalUuid(svc.uuid)
            return (svc.characteristics ?? []).map { ch in
                MobileDiscoveredCharacteristic(
                    serviceUuid: svcUuid,
                    characteristicUuid: Self.canonicalUuid(ch.uuid),
                    canRead: ch.properties.contains(.read),
                    canWrite: ch.properties.contains(.write),
                    canWriteWithoutResponse: ch.properties.contains(.writeWithoutResponse),
                    canNotify: ch.properties.contains(.notify),
                    canIndicate: ch.properties.contains(.indicate)
                )
            }
        }
        session?.onServicesDiscovered(deviceId: id, characteristics: allDiscovered)
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateNotificationStateFor characteristic: CBCharacteristic, error: Error?) {
        session?.onSubscribeResult(
            deviceId: peripheral.identifier.uuidString,
            characteristicUuid: Self.canonicalUuid(characteristic.uuid),
            ok: error == nil && characteristic.isNotifying,
            error: error?.localizedDescription
        )
    }

    func peripheral(_ peripheral: CBPeripheral, didWriteValueFor characteristic: CBCharacteristic, error: Error?) {
        let canonical = Self.canonicalUuid(characteristic.uuid)
        if let err = error {
            let nsErr = err as NSError
            onDiagnosticEvent?(
                "ble_write_err",
                "uuid=\(BleGattProtocolCodec.shortUuidTag(canonical)) code=\(nsErr.code)"
            )
        }
        session?.onCharacteristicWrite(
            deviceId: peripheral.identifier.uuidString,
            characteristicUuid: canonical,
            ok: error == nil,
            error: error?.localizedDescription
        )
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
        let deviceId = peripheral.identifier.uuidString
        let uuid = Self.canonicalUuid(characteristic.uuid)
        let data = characteristic.value ?? Data()
        if characteristic.isNotifying && error == nil {
            session?.onCharacteristicChanged(deviceId: deviceId, characteristicUuid: uuid, value: data)
            if uuid == BleGattUuids.ftmsStatus, let statusEvent = BleGattProtocolCodec.decodeFtmsStatus(data) {
                onFtmsStatusEvent?(deviceId, statusEvent)
            } else if uuid == BleGattUuids.ftmsControlPoint,
                      let resp = BleGattProtocolCodec.formatSanitizedFtmsControlResponseSummary(data) {
                let now = ProcessInfo.processInfo.systemUptime
                let isHighFreqSuccess = resp.resultCode == 0x01 && (resp.requestOpCode == 0x05 || resp.requestOpCode == 0x11)
                let shouldEmit = !isHighFreqSuccess
                    || self.lastCpRxOkOpCode != resp.requestOpCode
                    || (now - self.lastCpRxOkTimestamp) >= Self.highFreqCpSampleIntervalSec
                if shouldEmit {
                    if isHighFreqSuccess {
                        self.lastCpRxOkOpCode = resp.requestOpCode
                        self.lastCpRxOkTimestamp = now
                    }
                    onDiagnosticEvent?("ftms_cp_rx", resp.detail)
                }
            }
        } else {
            session?.onCharacteristicRead(
                deviceId: deviceId,
                characteristicUuid: uuid,
                value: data,
                ok: error == nil,
                error: error?.localizedDescription
            )
        }
    }
}
