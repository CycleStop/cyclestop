import CycleStopCore
import Foundation

/// Health snapshot reported by the real Rust `CycleKitMobileSession` (`CycleKitMobileFFI.xcframework`).
struct RustRuntimeHealthSnapshot: Sendable, Equatable {
    let isReady: Bool
    let maxErgWatts: Int32
    let minSimGradePercent: Double
    let maxSimGradePercent: Double
    let statusSummary: String
}

/// Composite BLE I/O port routing real CoreBluetooth devices to `CoreBluetoothTransport` and
/// Debug virtual FTMS/HR devices (`#if DEBUG`) to `VirtualFtmsBleEmulator`.
final class CompositeBleIoPort: @unchecked Sendable, MobileBleIoPort {
    let realTransport: CoreBluetoothTransport
    #if DEBUG
    let virtualEmulator: VirtualFtmsBleEmulator
    #endif
    private let overrideLock = NSLock()
    private var overrideBleIo: (any MobileBleIoPort)?
    private var onOverrideAttachSession: ((CycleKitMobileSessionProtocol) -> Void)?

    init(realTransport: CoreBluetoothTransport = CoreBluetoothTransport()) {
        self.realTransport = realTransport
        #if DEBUG
        self.virtualEmulator = VirtualFtmsBleEmulator()
        #endif
    }

    func installTestBleIo(
        _ port: (any MobileBleIoPort)?,
        onAttach: ((CycleKitMobileSessionProtocol) -> Void)? = nil
    ) {
        overrideLock.lock()
        overrideBleIo = port
        onOverrideAttachSession = onAttach
        overrideLock.unlock()
    }

    private func currentOverride() -> (any MobileBleIoPort)? {
        overrideLock.lock()
        defer { overrideLock.unlock() }
        return overrideBleIo
    }

    func attachSession(_ session: CycleKitMobileSessionProtocol) {
        overrideLock.lock()
        let onAttach = onOverrideAttachSession
        overrideLock.unlock()
        onAttach?(session)
        realTransport.attachSession(session)
        #if DEBUG
        virtualEmulator.attachSession(session)
        #endif
    }

    func startScan(serviceUuids: [String]) throws {
        if let custom = currentOverride() {
            try custom.startScan(serviceUuids: serviceUuids)
            return
        }
        try realTransport.startScan(serviceUuids: serviceUuids)
    }

    func stopScan() throws {
        if let custom = currentOverride() {
            try custom.stopScan()
            return
        }
        try realTransport.stopScan()
    }

    func connect(deviceId: String) throws {
        if let custom = currentOverride() {
            try custom.connect(deviceId: deviceId)
            return
        }
        #if DEBUG
        if virtualEmulator.isVirtualDevice(deviceId) {
            virtualEmulator.connect(deviceId: deviceId)
            return
        }
        #endif
        try realTransport.connect(deviceId: deviceId)
    }

    func requestMtu(deviceId: String, mtu: UInt32) throws {
        if let custom = currentOverride() {
            try custom.requestMtu(deviceId: deviceId, mtu: mtu)
            return
        }
        #if DEBUG
        if virtualEmulator.isVirtualDevice(deviceId) {
            virtualEmulator.requestMtu(deviceId: deviceId, mtu: mtu)
            return
        }
        #endif
        try realTransport.requestMtu(deviceId: deviceId, mtu: mtu)
    }

    func discoverServices(deviceId: String) throws {
        if let custom = currentOverride() {
            try custom.discoverServices(deviceId: deviceId)
            return
        }
        #if DEBUG
        if virtualEmulator.isVirtualDevice(deviceId) {
            virtualEmulator.discoverServices(deviceId: deviceId)
            return
        }
        #endif
        try realTransport.discoverServices(deviceId: deviceId)
    }

    func readCharacteristic(deviceId: String, characteristicUuid: String) throws {
        if let custom = currentOverride() {
            try custom.readCharacteristic(deviceId: deviceId, characteristicUuid: characteristicUuid)
            return
        }
        #if DEBUG
        if virtualEmulator.isVirtualDevice(deviceId) {
            virtualEmulator.readCharacteristic(deviceId: deviceId, characteristicUuid: characteristicUuid)
            return
        }
        #endif
        try realTransport.readCharacteristic(deviceId: deviceId, characteristicUuid: characteristicUuid)
    }

    func writeCharacteristic(deviceId: String, characteristicUuid: String, payload: Data, withResponse: Bool) throws {
        if let custom = currentOverride() {
            try custom.writeCharacteristic(deviceId: deviceId, characteristicUuid: characteristicUuid, payload: payload, withResponse: withResponse)
            return
        }
        #if DEBUG
        if virtualEmulator.isVirtualDevice(deviceId) {
            virtualEmulator.writeCharacteristic(deviceId: deviceId, characteristicUuid: characteristicUuid, payload: payload)
            return
        }
        #endif
        try realTransport.writeCharacteristic(deviceId: deviceId, characteristicUuid: characteristicUuid, payload: payload, withResponse: withResponse)
    }

    func subscribeCharacteristic(deviceId: String, characteristicUuid: String, useIndication: Bool) throws {
        if let custom = currentOverride() {
            try custom.subscribeCharacteristic(deviceId: deviceId, characteristicUuid: characteristicUuid, useIndication: useIndication)
            return
        }
        #if DEBUG
        if virtualEmulator.isVirtualDevice(deviceId) {
            virtualEmulator.subscribeCharacteristic(deviceId: deviceId, characteristicUuid: characteristicUuid)
            return
        }
        #endif
        try realTransport.subscribeCharacteristic(deviceId: deviceId, characteristicUuid: characteristicUuid, useIndication: useIndication)
    }

    func unsubscribeCharacteristic(deviceId: String, characteristicUuid: String) throws {
        if let custom = currentOverride() {
            try custom.unsubscribeCharacteristic(deviceId: deviceId, characteristicUuid: characteristicUuid)
            return
        }
        #if DEBUG
        if virtualEmulator.isVirtualDevice(deviceId) {
            virtualEmulator.unsubscribeCharacteristic(deviceId: deviceId, characteristicUuid: characteristicUuid)
            return
        }
        #endif
        try realTransport.unsubscribeCharacteristic(deviceId: deviceId, characteristicUuid: characteristicUuid)
    }

    func disconnect(deviceId: String) throws {
        if let custom = currentOverride() {
            try custom.disconnect(deviceId: deviceId)
            return
        }
        #if DEBUG
        if virtualEmulator.isVirtualDevice(deviceId) {
            virtualEmulator.disconnect(deviceId: deviceId)
            return
        }
        #endif
        try realTransport.disconnect(deviceId: deviceId)
    }
}

/// Zero-BLE sentinel `MobileBleIoPort` passed to `CycleKitMobileSession.startWithLimits`
/// whenever `adapter == "rigsim"`. Never instantiates `CBCentralManager` or touches CoreBluetooth,
/// and exposes an atomic `callCount` so automated tests can prove 0 physical BLE I/O calls.
final class NoOpRigSimBleIoSentinel: @unchecked Sendable, MobileBleIoPort {
    private let lock = NSLock()
    private var _callCount: Int = 0

    var callCount: Int {
        lock.lock()
        defer { lock.unlock() }
        return _callCount
    }

    private func recordCall() {
        lock.lock()
        _callCount += 1
        lock.unlock()
    }

    func startScan(serviceUuids: [String]) throws { recordCall() }
    func stopScan() throws { recordCall() }
    func connect(deviceId: String) throws { recordCall() }
    func requestMtu(deviceId: String, mtu: UInt32) throws { recordCall() }
    func discoverServices(deviceId: String) throws { recordCall() }
    func readCharacteristic(deviceId: String, characteristicUuid: String) throws { recordCall() }
    func writeCharacteristic(deviceId: String, characteristicUuid: String, payload: Data, withResponse: Bool) throws { recordCall() }
    func subscribeCharacteristic(deviceId: String, characteristicUuid: String, useIndication: Bool) throws { recordCall() }
    func unsubscribeCharacteristic(deviceId: String, characteristicUuid: String) throws { recordCall() }
    func disconnect(deviceId: String) throws { recordCall() }
}

/// Authoritative Swift runtime bridge connecting SwiftUI to Rust `CycleKitMobileSession`
/// (`CycleKitMobileFFI.xcframework`), 20Hz `TelemetryDelta` stream, ERG/SIM control, and real `.fit` sealing.
///
/// Concurrency invariant: EVERY blocking UniFFI call (`start`, `connect*`, `dispatchCommandJson`,
/// `releaseTrainerControlGraceful`, FIT sealing & file I/O) executes exclusively on dedicated
/// `ffiQueue` — never blocking `@MainActor`.
final class CycleKitMobileRuntimeBridge: @unchecked Sendable, MobileRuntimeListener {
    let adapterMode: CycleKitBleAdapterMode
    let rigsimSentinel = NoOpRigSimBleIoSentinel()
    private let blePort: CompositeBleIoPort?
    private let ffiQueue = DispatchQueue(label: "cn.cyclestop.cyclekit.ffi", qos: .userInitiated)
    private let stateLock = NSLock()
    private struct ActiveEngineSessionContext {
        let engineActivityId: String?
        let started: Bool
    }

    private var session: CycleKitMobileSession?
    private var lastTelemetry = ParsedTelemetryDelta()
    private var onTelemetryHandler: (@Sendable (ParsedTelemetryDelta) -> Void)?
    private var onRuntimeErrorHandler: (@Sendable (String, String) -> Void)?
    private var onTrainerHandshakeHandler: (@Sendable (BleTrainerHandshakeOutcome) -> Void)?
    private var onDiagnosticEventHandler: (@Sendable (String, String) -> Void)?
    private var cyclekitDataDirPath: String?
    private var activeEngineSession: ActiveEngineSessionContext?
    private var trainerConnectionEpoch: UInt64 = 0
    private var trainerCapabilities: TrainerCapabilityState?

    /// True ONLY when real CoreBluetooth transport was instantiated (strictly `false` in `.rigsim` mode).
    var realCoreBluetoothInstantiated: Bool {
        blePort != nil
    }

    /// Observable count of calls made into the No-Op sentinel port in `.rigsim` mode (expected `0`).
    var sentinelBleIoCallCount: Int {
        rigsimSentinel.callCount
    }

    init(
        adapterMode: CycleKitBleAdapterMode? = nil,
        blePort: CompositeBleIoPort? = nil
    ) {
        let resolvedMode = adapterMode ?? CycleKitBleAdapterMode.defaultMode(for: OpenPackStore.detectBundlePackMode())
        self.adapterMode = resolvedMode
        if resolvedMode == .rigsim {
            // Strict isolation: NEVER instantiate CoreBluetoothTransport / CBCentralManager in rigsim mode.
            self.blePort = nil
        } else {
            self.blePort = blePort ?? CompositeBleIoPort()
        }
    }

    func setCallbacks(
        onTelemetry: @escaping @Sendable (ParsedTelemetryDelta) -> Void,
        onError: @escaping @Sendable (String, String) -> Void,
        onTrainerHandshake: (@Sendable (BleTrainerHandshakeOutcome) -> Void)? = nil,
        onDiagnosticEvent: (@Sendable (String, String) -> Void)? = nil
    ) {
        stateLock.lock()
        onTelemetryHandler = onTelemetry
        onRuntimeErrorHandler = onError
        onTrainerHandshakeHandler = onTrainerHandshake
        onDiagnosticEventHandler = onDiagnosticEvent
        stateLock.unlock()
    }

    /// Runs `CycleKitMobileSession.start` + health probe off the main thread on `ffiQueue`.
    func startAndProbeAsync(userDataDirOverride: String? = nil) async -> RustRuntimeHealthSnapshot {
        await runOnFfiQueue { [self] in
            self.startAndProbeOnFfiQueue(userDataDirOverride: userDataDirOverride)
        }
    }

    private func startAndProbeOnFfiQueue(userDataDirOverride: String? = nil) -> RustRuntimeHealthSnapshot {
        do {
            let configJson = CycleKitRuntimeConfigBuilder.buildRuntimeConfigJson(adapter: adapterMode)
            let userDataDir = userDataDirOverride ?? Self.resolveUserDataDir()
            let limits = MobileSafetyLimits(
                maxErgWatts: CycleKitRuntimeConfigBuilder.defaultMaxErgWatts,
                minSimGradePercent: CycleKitRuntimeConfigBuilder.defaultMinSimGradePercent,
                maxSimGradePercent: CycleKitRuntimeConfigBuilder.defaultMaxSimGradePercent
            )
            let activeBleIo: any MobileBleIoPort
            if adapterMode == .rigsim {
                activeBleIo = rigsimSentinel
            } else if let port = blePort {
                activeBleIo = port
            } else {
                activeBleIo = rigsimSentinel
            }
            let session = try CycleKitMobileSession.startWithLimits(
                configJson: configJson,
                userDataDir: userDataDir,
                safetyLimits: limits,
                bleIo: activeBleIo,
                listener: self
            )
            stateLock.lock()
            self.session = session
            self.cyclekitDataDirPath = userDataDir
            stateLock.unlock()
            if adapterMode == .ble {
                blePort?.attachSession(session)
            }

            let activeLimits = session.safetyLimits()
            let healthJson = try session.healthSummaryJson()
            return RustRuntimeHealthSnapshot(
                isReady: true,
                maxErgWatts: activeLimits.maxErgWatts,
                minSimGradePercent: activeLimits.minSimGradePercent,
                maxSimGradePercent: activeLimits.maxSimGradePercent,
                statusSummary: "Rust UniFFI 已就绪（adapter=\(adapterMode.rawValue) · ERG 上限 \(activeLimits.maxErgWatts)W · 坡度 \(Int(activeLimits.minSimGradePercent))%~\(Int(activeLimits.maxSimGradePercent))% · \(healthJson.count)B）"
            )
        } catch {
            // Fail-closed: NEVER fall back to real CoreBluetooth when rigsim initialization fails.
            return RustRuntimeHealthSnapshot(
                isReady: false,
                maxErgWatts: 0,
                minSimGradePercent: 0,
                maxSimGradePercent: 0,
                statusSummary: "Rust 运行时初始化失败（adapter=\(adapterMode.rawValue)）：\(Self.classifyBridgeErrorCode(error))"
            )
        }
    }

    /// Unified in-process RigSim auto-connect command (`rigsim.auto_connect` with `include_hr`).
    /// Strictly rejected when `adapterMode != .rigsim`.
    func rigsimAutoConnectAsync(includeHr: Bool = true) async -> (ok: Bool, rawJson: String?, errorCode: String?) {
        guard adapterMode == .rigsim else {
            return (false, nil, "RIGSIM_NOT_ACTIVE")
        }
        return await runOnFfiQueue { [self] in
            guard let session = self.currentSession() else {
                return (false, nil, "ENGINE_NOT_READY")
            }
            let params = includeHr ? #"{"include_hr":true}"# : #"{"include_hr":false}"#
            do {
                let reply = try session.dispatchCommandJson(
                    method: "rigsim.auto_connect",
                    paramsJson: params,
                    requestId: "rigsim-auto-\(Int(Date().timeIntervalSince1970))"
                )
                return (true, reply, nil)
            } catch {
                return (false, nil, Self.classifyBridgeErrorCode(error))
            }
        }
    }

    /// Queries in-process RigSim status (`rigsim.status`). Rejected when `adapterMode != .rigsim`.
    func rigsimStatusAsync() async -> (ok: Bool, rawJson: String?, errorCode: String?) {
        guard adapterMode == .rigsim else {
            return (false, nil, "RIGSIM_NOT_ACTIVE")
        }
        return await runOnFfiQueue { [self] in
            guard let session = self.currentSession() else {
                return (false, nil, "ENGINE_NOT_READY")
            }
            do {
                let reply = try session.dispatchCommandJson(
                    method: "rigsim.status",
                    paramsJson: "{}",
                    requestId: "rigsim-status-\(Int(Date().timeIntervalSince1970))"
                )
                return (true, reply, nil)
            } catch {
                return (false, nil, Self.classifyBridgeErrorCode(error))
            }
        }
    }

    /// Isolated simulation-test fault injection (`rigsim.inject_fault`).
    /// Strictly refused on real BLE paths (`adapterMode != .rigsim`), never exposed to WebView or HUD.
    internal func rigsimInjectFaultForTestingAsync(paramsJson: String) async -> (ok: Bool, rawJson: String?, errorCode: String?) {
        guard adapterMode == .rigsim else {
            return (false, nil, "RIGSIM_NOT_ACTIVE")
        }
        return await runOnFfiQueue { [self] in
            guard let session = self.currentSession() else {
                return (false, nil, "ENGINE_NOT_READY")
            }
            do {
                let reply = try session.dispatchCommandJson(
                    method: "rigsim.inject_fault",
                    paramsJson: paramsJson,
                    requestId: "rigsim-fault-\(Int(Date().timeIntervalSince1970))"
                )
                return (true, reply, nil)
            } catch {
                return (false, nil, Self.classifyBridgeErrorCode(error))
            }
        }
    }

    /// Advances virtual RigSim + engine clock monotonically for isolated simulation testing (`rigsim.advance_clock`).
    /// Strictly refused on real BLE paths (`adapterMode != .rigsim`).
    internal func rigsimAdvanceClockForTestingAsync(deltaMs: UInt64) async -> (ok: Bool, rawJson: String?, errorCode: String?) {
        guard adapterMode == .rigsim else {
            return (false, nil, "RIGSIM_NOT_ACTIVE")
        }
        return await runOnFfiQueue { [self] in
            guard let session = self.currentSession() else {
                return (false, nil, "ENGINE_NOT_READY")
            }
            do {
                let reply = try session.dispatchCommandJson(
                    method: "rigsim.advance_clock",
                    paramsJson: "{\"delta_ms\":\(deltaMs)}",
                    requestId: "rigsim-clock-\(Int(Date().timeIntervalSince1970 * 1000))"
                )
                return (true, reply, nil)
            } catch {
                return (false, nil, Self.classifyBridgeErrorCode(error))
            }
        }
    }

    /// Controlled reconnect through unified engine command (`devices.reconnect`).
    internal func devicesReconnectAsync(kind: String, deviceId: String) async -> (ok: Bool, rawJson: String?, errorCode: String?) {
        await runOnFfiQueue { [self] in
            guard let session = self.currentSession() else {
                return (false, nil, "ENGINE_NOT_READY")
            }
            let paramsObj: [String: Any] = ["kind": kind, "device_id": deviceId]
            let paramsData = (try? JSONSerialization.data(withJSONObject: paramsObj)) ?? Data("{}".utf8)
            let paramsJson = String(data: paramsData, encoding: .utf8) ?? "{}"
            do {
                let reply = try session.dispatchCommandJson(
                    method: "devices.reconnect",
                    paramsJson: paramsJson,
                    requestId: "reconnect-\(Int(Date().timeIntervalSince1970 * 1000))"
                )
                return (true, reply, nil)
            } catch {
                return (false, nil, Self.classifyBridgeErrorCode(error))
            }
        }
    }

    /// Raw engine command dispatch helper restricted to isolated tests (e.g. verifying Rust fail-closed errors in `.ble` mode).
    internal func dispatchRawCommandForTestingAsync(method: String, paramsJson: String = "{}") async -> (ok: Bool, rawJson: String?, errorText: String?) {
        await runOnFfiQueue { [self] in
            guard let session = self.currentSession() else {
                return (false, nil, "ENGINE_NOT_READY")
            }
            do {
                let reply = try session.dispatchCommandJson(
                    method: method,
                    paramsJson: paramsJson,
                    requestId: "test-\(Int(Date().timeIntervalSince1970 * 1000))"
                )
                return (true, reply, nil)
            } catch {
                return (false, nil, TokenRedactor.redactLogText(String(describing: error)))
            }
        }
    }

    #if DEBUG
    func connectVirtualTrainerAndHr() {
        ffiQueue.async { [weak self] in
            guard let self, let session = self.currentSession() else { return }
            let epoch = self.nextTrainerConnectionEpoch()
            _ = session.setControllableEnabled(enabled: true)
            if let rawJson = try? session.connectFtmsTrainer(
                deviceId: VirtualFtmsBleEmulator.trainerDeviceId,
                label: VirtualFtmsBleEmulator.trainerName
            ), let outcome = RideSessionCommandBuilder.parseTrainerConnectReplyJson(
                rawJson,
                fallbackDeviceId: VirtualFtmsBleEmulator.trainerDeviceId,
                connectionEpoch: epoch
            ) {
                self.setTrainerCapabilities(outcome.capabilityState)
                self.emitDiagnosticEvent(kind: "ble_handshake", detail: outcome.diagnosticDetail)
                self.notifyTrainerHandshake(outcome)
            }
            _ = try? session.connectHrSensor(
                deviceId: VirtualFtmsBleEmulator.hrDeviceId,
                label: VirtualFtmsBleEmulator.hrName
            )
        }
    }

    func disconnectVirtualDevices() {
        ffiQueue.async { [weak self] in
            guard let self else { return }
            self.clearTrainerCapabilities(matchingDeviceId: VirtualFtmsBleEmulator.trainerDeviceId)
            self.blePort?.virtualEmulator.disconnect(deviceId: VirtualFtmsBleEmulator.trainerDeviceId)
            self.blePort?.virtualEmulator.disconnect(deviceId: VirtualFtmsBleEmulator.hrDeviceId)
        }
    }
    #endif

    /// Synchronizes bound trainer capabilities when CoreBluetooth notifies disconnect.
    func notifyTrainerDisconnected(deviceId: String) {
        clearTrainerCapabilities(matchingDeviceId: deviceId)
    }

    /// Test helper allowing XCTest to bind deterministic trainer capability snapshots (e.g. `ergSupported == false`).
    func setTrainerCapabilitiesForTesting(_ state: TrainerCapabilityState?) {
        setTrainerCapabilities(state)
    }

    /// Test helper allowing XCTest (including Release builds) to inject a deterministic `MobileBleIoPort`.
    func installTestBleIo(
        _ port: (any MobileBleIoPort)?,
        onAttach: ((CycleKitMobileSessionProtocol) -> Void)? = nil
    ) {
        blePort?.installTestBleIo(port, onAttach: onAttach)
    }

    func setBleObservers(
        onAdapterState: @escaping @Sendable (BleAdapterStatus) -> Void,
        onDiscovered: @escaping @Sendable (RealBleDiscoveredEvent) -> Void,
        onConnectionChanged: @escaping @Sendable (RealBleConnectionEvent) -> Void,
        onFtmsStatus: @escaping @Sendable (String, FtmsStatusEvent) -> Void,
        onDiagnosticEvent: (@Sendable (String, String) -> Void)? = nil
    ) {
        blePort?.realTransport.setObserverCallbacks(
            onAdapterState: onAdapterState,
            onDiscovered: onDiscovered,
            onConnectionChanged: onConnectionChanged,
            onFtmsStatus: onFtmsStatus,
            onDiagnosticEvent: onDiagnosticEvent
        )
    }

    func startBleScan() {
        ffiQueue.async { [weak self] in
            guard let self else { return }
            self.currentSession()?.setScanActive(active: true)
            if self.adapterMode == .ble {
                try? self.blePort?.startScan(serviceUuids: BleGattUuids.scanServiceShortUuids)
            }
        }
    }

    func stopBleScan() {
        ffiQueue.async { [weak self] in
            guard let self else { return }
            self.currentSession()?.setScanActive(active: false)
            if self.adapterMode == .ble {
                try? self.blePort?.stopScan()
            }
        }
    }

    /// Connects a peripheral through Rust's BLE orchestrator off the main thread.
    func connectBleDevice(deviceId: String, label: String? = nil, roles: [BleDeviceRole] = [.trainer]) {
        ffiQueue.async { [weak self] in
            guard let self else { return }
            self.connectBleDeviceOnFfiQueue(deviceId: deviceId, label: label, roles: roles)
        }
    }

    func connectBleDeviceAsync(deviceId: String, label: String? = nil, roles: [BleDeviceRole] = [.trainer]) async {
        await runOnFfiQueue { [self] in
            self.connectBleDeviceOnFfiQueue(deviceId: deviceId, label: label, roles: roles)
        }
    }

    private func connectBleDeviceOnFfiQueue(deviceId: String, label: String?, roles: [BleDeviceRole]) {
        guard let session = currentSession() else {
            if adapterMode == .ble {
                try? blePort?.connect(deviceId: deviceId)
            }
            return
        }
        _ = session.setControllableEnabled(enabled: true)
        let resolvedRoles = roles.isEmpty ? [.trainer] : roles
        var invokedRole = false
        if resolvedRoles.contains(.trainer) {
            let epoch = nextTrainerConnectionEpoch()
            setTrainerCapabilities(nil)
            do {
                let rawJson = try session.connectFtmsTrainer(deviceId: deviceId, label: label)
                if let outcome = RideSessionCommandBuilder.parseTrainerConnectReplyJson(
                    rawJson,
                    fallbackDeviceId: deviceId,
                    connectionEpoch: epoch
                ) {
                    setTrainerCapabilities(outcome.capabilityState)
                    emitDiagnosticEvent(kind: "ble_handshake", detail: outcome.diagnosticDetail)
                    notifyTrainerHandshake(outcome)
                } else {
                    // NEVER assume erg=true/sim=true on empty or malformed handshake replies!
                    let outcome = BleTrainerHandshakeOutcome(
                        ok: false,
                        deviceId: deviceId,
                        connectionEpoch: epoch,
                        protocolName: "ftms",
                        supportsErg: nil,
                        supportsSim: nil,
                        supportsManual: nil,
                        errorCode: "MALFORMED_HANDSHAKE_REPLY",
                        errorDetail: "Trainer handshake reply missing capabilities"
                    )
                    emitDiagnosticEvent(kind: "ble_handshake", detail: outcome.diagnosticDetail)
                    notifyTrainerHandshake(outcome)
                }
            } catch {
                let errCode = Self.classifyBridgeErrorCode(error)
                let outcome = BleTrainerHandshakeOutcome(
                    ok: false,
                    deviceId: deviceId,
                    connectionEpoch: epoch,
                    protocolName: "ftms",
                    supportsErg: nil,
                    supportsSim: nil,
                    supportsManual: nil,
                    errorCode: errCode,
                    errorDetail: TokenRedactor.redactLogText(error.localizedDescription)
                )
                emitDiagnosticEvent(kind: "ble_handshake", detail: outcome.diagnosticDetail)
                notifyTrainerHandshake(outcome)
            }
            invokedRole = true
        }
        if resolvedRoles.contains(.heartRate) {
            _ = try? session.connectHrSensor(deviceId: deviceId, label: label)
            invokedRole = true
        }
        if resolvedRoles.contains(.powerMeter) && !resolvedRoles.contains(.trainer) {
            _ = try? session.connectCpsSensor(deviceId: deviceId, label: label)
            invokedRole = true
        }
        if resolvedRoles.contains(.speedCadence) && !resolvedRoles.contains(.trainer) {
            _ = try? session.connectCscSensor(deviceId: deviceId, label: label)
            invokedRole = true
        }
        if !invokedRole, adapterMode == .ble {
            try? blePort?.connect(deviceId: deviceId)
        }
    }

    func disconnectBleDevice(deviceId: String) {
        clearTrainerCapabilities(matchingDeviceId: deviceId)
        ffiQueue.async { [weak self] in
            guard let self else { return }
            if self.adapterMode == .rigsim {
                let kind = deviceId.contains("hr") ? "heart_rate" : "trainer"
                _ = try? self.currentSession()?.dispatchCommandJson(
                    method: "devices.disconnect",
                    paramsJson: "{\"kind\":\"\(kind)\"}",
                    requestId: "rigsim-disc-\(Int(Date().timeIntervalSince1970))"
                )
            } else {
                try? self.blePort?.disconnect(deviceId: deviceId)
            }
        }
    }

    func setSafetyMaxErgWatts(_ watts: Int) {
        let clamped = Int32(min(max(watts, 100), 2000))
        ffiQueue.async { [weak self] in
            guard let session = self?.currentSession() else { return }
            _ = try? session.setSafetyMaxErgWatts(watts: clamped)
        }
    }

    // MARK: - Ride Lifecycle Commands (Non-blocking `ffiQueue` dispatch)

    @discardableResult
    func startRideSessionAsync(
        isSegmentSim: Bool,
        workout: CatalogWorkout? = nil,
        workoutId: String?,
        segmentId: String?,
        routePackSource: OpenPackSource? = nil,
        title: String,
        ftpWatts: Int,
        intensityPercent: Int,
        trainerDifficultyPercent: Int,
        controlMode: String,
        riderWeightKg: Double
    ) async -> RideStartOutcome {
        await runOnFfiQueue { [self] in
            self.startRideSessionOnFfiQueue(
                isSegmentSim: isSegmentSim,
                workout: workout,
                workoutId: workoutId,
                segmentId: segmentId,
                routePackSource: routePackSource,
                title: title,
                ftpWatts: ftpWatts,
                intensityPercent: intensityPercent,
                trainerDifficultyPercent: trainerDifficultyPercent,
                controlMode: controlMode,
                riderWeightKg: riderWeightKg
            )
        }
    }

    private func startRideSessionOnFfiQueue(
        isSegmentSim: Bool,
        workout: CatalogWorkout?,
        workoutId: String?,
        segmentId: String?,
        routePackSource: OpenPackSource?,
        title: String,
        ftpWatts: Int,
        intensityPercent: Int,
        trainerDifficultyPercent: Int,
        controlMode: String,
        riderWeightKg: Double
    ) -> RideStartOutcome {
        let requestedKind = isSegmentSim ? "segment" : ((workout != nil || !(workoutId?.isEmpty ?? true)) ? "workout" : "free_ride")
        guard let session = currentSession() else {
            let outcome = RideStartOutcome(
                ok: false,
                launchKind: requestedKind,
                source: .unresolved,
                controlMode: controlMode,
                stage: "session_unavailable",
                errorCode: "ENGINE_NOT_READY",
                errorDetail: "Rust runtime session is not initialized",
                userFacingMessageZh: "训练引擎尚未初始化，请稍候重试"
            )
            emitDiagnosticEvent(
                kind: "ride_start",
                detail: "ok=0 kind=\(outcome.launchKind) src=unresolved mode=\(outcome.controlMode) stage=session_unavailable err=ENGINE_NOT_READY"
            )
            return outcome
        }
        _ = session.setControllableEnabled(enabled: true)

        // Clear any stale active session marker immediately so a failed start can NEVER inherit a prior ride.
        setActiveEngineSession(nil)

        // Ensure clean idle state if a prior activity was left unended
        do {
            _ = try session.dispatchCommandJson(
                method: "activity.end",
                paramsJson: "{\"reason\":\"cleanup_before_start\"}",
                requestId: "cleanup-\(Int(Date().timeIntervalSince1970))"
            )
        } catch {
            // Expected when no prior activity is active
        }

        let resolution = RideSessionCommandBuilder.resolveCreateParams(
            ownerScope: "guest",
            isSegmentSim: isSegmentSim,
            workout: workout,
            workoutId: workoutId,
            segmentId: segmentId,
            routePackSource: routePackSource,
            title: title,
            ftpWatts: ftpWatts,
            intensityPercent: intensityPercent,
            trainerDifficultyPercent: trainerDifficultyPercent,
            controlMode: controlMode,
            riderWeightKg: riderWeightKg,
            loadBundledJson: { Self.loadBundledJsonObject(subpath: $0) },
            loadManifestWorkoutFiles: { Self.loadBundledManifestWorkoutFiles() },
            loadOfficialCacheData: { self.loadOfficialWorkoutsCacheData() }
        )

        guard resolution.ok, let createParamsJson = resolution.createParamsJson else {
            let errCode = resolution.errorCode ?? "WORKOUT_ASSET_NOT_FOUND"
            let outcome = RideStartOutcome(
                ok: false,
                launchKind: resolution.launchKind,
                source: resolution.source,
                controlMode: resolution.controlMode,
                stage: "resolve",
                errorCode: errCode,
                errorDetail: resolution.errorDetail,
                userFacingMessageZh: resolution.errorDetail ?? "课程数据加载失败，请重新同步课程后再试"
            )
            emitDiagnosticEvent(
                kind: "ride_start",
                detail: "ok=0 kind=\(outcome.launchKind) src=\(outcome.source.rawValue) mode=\(outcome.controlMode) stage=resolve err=\(errCode)"
            )
            return outcome
        }

        // Enforce real GATT trainer capabilities before creating/starting an engine activity (P1-1):
        // Never report ERG/SIM success when the connected trainer explicitly declared unsupported.
        if let caps = currentTrainerCapabilities() {
            if resolution.controlMode == "erg" && caps.ergSupported == false {
                let outcome = RideStartOutcome(
                    ok: false,
                    launchKind: resolution.launchKind,
                    source: resolution.source,
                    controlMode: resolution.controlMode,
                    stage: "capability_check",
                    errorCode: "TRAINER_ERG_UNSUPPORTED",
                    errorDetail: "Connected trainer reported ergSupported=false",
                    userFacingMessageZh: "当前骑行台不支持 ERG 功率控阻，已阻止启动控阻；请切换为自由骑模式或更换支持 ERG 的骑行台"
                )
                emitDiagnosticEvent(
                    kind: "ride_start",
                    detail: "ok=0 kind=\(outcome.launchKind) src=\(outcome.source.rawValue) mode=\(outcome.controlMode) stage=capability_check err=TRAINER_ERG_UNSUPPORTED"
                )
                return outcome
            }
            if resolution.controlMode == "sim" && caps.simSupported == false {
                let outcome = RideStartOutcome(
                    ok: false,
                    launchKind: resolution.launchKind,
                    source: resolution.source,
                    controlMode: resolution.controlMode,
                    stage: "capability_check",
                    errorCode: "TRAINER_SIM_UNSUPPORTED",
                    errorDetail: "Connected trainer reported simSupported=false",
                    userFacingMessageZh: "当前骑行台不支持坡度模拟控阻，已阻止启动控阻；请切换为自由骑模式"
                )
                emitDiagnosticEvent(
                    kind: "ride_start",
                    detail: "ok=0 kind=\(outcome.launchKind) src=\(outcome.source.rawValue) mode=\(outcome.controlMode) stage=capability_check err=TRAINER_SIM_UNSUPPORTED"
                )
                return outcome
            }
        }

        let createdActivityId: String?
        do {
            let createResp = try session.dispatchCommandJson(
                method: "activity.create",
                paramsJson: createParamsJson,
                requestId: "create-\(Int(Date().timeIntervalSince1970 * 1000))"
            )
            createdActivityId = RideSessionCommandBuilder.extractCreatedActivityId(from: createResp)
        } catch {
            let errCode = Self.classifyBridgeErrorCode(error)
            let safeDetail = TokenRedactor.redactLogText(error.localizedDescription)
            let outcome = RideStartOutcome(
                ok: false,
                launchKind: resolution.launchKind,
                source: resolution.source,
                controlMode: resolution.controlMode,
                stage: "activity.create",
                errorCode: errCode,
                errorDetail: safeDetail,
                userFacingMessageZh: "创建训练会话失败（\(errCode)），骑行台控阻未开启，请返回重试"
            )
            emitDiagnosticEvent(
                kind: "ride_start",
                detail: "ok=0 kind=\(outcome.launchKind) src=\(outcome.source.rawValue) mode=\(outcome.controlMode) stage=activity.create err=\(errCode)"
            )
            return outcome
        }

        do {
            _ = try session.dispatchCommandJson(
                method: "activity.start",
                paramsJson: "{}",
                requestId: "start-\(Int(Date().timeIntervalSince1970 * 1000))"
            )
            setActiveEngineSession(ActiveEngineSessionContext(engineActivityId: createdActivityId, started: true))
            #if DEBUG
            blePort?.virtualEmulator.setPedaling(true)
            #endif
            emitDiagnosticEvent(
                kind: "ride_start",
                detail: "ok=1 kind=\(resolution.launchKind) src=\(resolution.source.rawValue) mode=\(resolution.controlMode) stage=ready"
            )
            return RideStartOutcome(
                ok: true,
                launchKind: resolution.launchKind,
                source: resolution.source,
                controlMode: resolution.controlMode,
                stage: "ready"
            )
        } catch {
            let safeDetail = TokenRedactor.redactLogText(error.localizedDescription)
            let isTrainerDisconnected = safeDetail.localizedCaseInsensitiveContains("trainer is not connected")
            let errCode = isTrainerDisconnected ? "TRAINER_NOT_CONNECTED" : Self.classifyBridgeErrorCode(error)
            // Roll back the orphaned `Created` activity atomically (aligned with Android RideStartOrchestrator)
            let rollbackReqId = "rollback-\(Int(Date().timeIntervalSince1970 * 1000))"
            let rolledBack = (try? session.dispatchCommandJson(
                method: "activity.end",
                paramsJson: "{\"request_id\":\"\(rollbackReqId)\",\"reason\":\"start_failed_rollback\"}",
                requestId: rollbackReqId
            )) != nil
            setActiveEngineSession(nil)

            let messageZh = isTrainerDisconnected
                ? "骑行台尚未完成连接，控阻未开启；请连接骑行台后重试启动"
                : "启动训练控阻失败（\(errCode)），请检查骑行台连接后重试"
            let outcome = RideStartOutcome(
                ok: false,
                launchKind: resolution.launchKind,
                source: resolution.source,
                controlMode: resolution.controlMode,
                stage: "activity.start",
                errorCode: errCode,
                errorDetail: safeDetail,
                rolledBack: rolledBack,
                userFacingMessageZh: messageZh
            )
            emitDiagnosticEvent(
                kind: "ride_start",
                detail: "ok=0 kind=\(outcome.launchKind) src=\(outcome.source.rawValue) mode=\(outcome.controlMode) stage=activity.start err=\(errCode) rb=\(rolledBack ? 1 : 0)"
            )
            return outcome
        }
    }

    func setErgTargetWatts(_ watts: Int) {
        let clamped = min(max(watts, 50), 2000)
        ffiQueue.async { [weak self] in
            guard let self else { return }
            if let session = self.currentSession() {
                _ = try? session.setErgTargetWatts(watts: Int32(clamped))
            }
            #if DEBUG
            self.blePort?.virtualEmulator.setOverrideTargetWatts(clamped)
            #endif
        }
    }

    func setSimGradePercent(_ gradePct: Double) {
        let clamped = min(max(gradePct, -10.0), 20.0)
        ffiQueue.async { [weak self] in
            guard let self else { return }
            if let session = self.currentSession() {
                _ = try? session.setSimGradePercent(gradePercent: clamped)
            }
            #if DEBUG
            self.blePort?.virtualEmulator.setOverrideSimGrade(clamped)
            #endif
        }
    }

    func setActivityIntensity(percent: Int) {
        let clamped = LaunchPreparationMath.clampIntensityPercent(percent)
        ffiQueue.async { [weak self] in
            guard let self, let session = self.currentSession() else { return }
            do {
                _ = try session.dispatchCommandJson(
                    method: "activity.intensity",
                    paramsJson: "{\"percent\":\(clamped)}",
                    requestId: "int-\(Int(Date().timeIntervalSince1970 * 1000))"
                )
            } catch {
                self.emitDiagnosticEvent(
                    kind: "ride_cmd_err",
                    detail: "method=activity.intensity err=\(Self.classifyBridgeErrorCode(error))"
                )
            }
        }
    }

    func setTrainerDifficulty(percent: Int) {
        let clamped = LaunchPreparationMath.clampDifficultyPercent(percent)
        ffiQueue.async { [weak self] in
            guard let self, let session = self.currentSession() else { return }
            do {
                _ = try session.dispatchCommandJson(
                    method: "activity.trainer_difficulty",
                    paramsJson: "{\"percent\":\(clamped)}",
                    requestId: "diff-\(Int(Date().timeIntervalSince1970 * 1000))"
                )
            } catch {
                self.emitDiagnosticEvent(
                    kind: "ride_cmd_err",
                    detail: "method=activity.trainer_difficulty err=\(Self.classifyBridgeErrorCode(error))"
                )
            }
        }
    }

    func setActivityMode(mode: String) {
        let normalized = mode.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let safeMode: String
        switch normalized {
        case "erg": safeMode = "erg"
        case "sim": safeMode = "sim"
        default: safeMode = "free_ride"
        }
        ffiQueue.async { [weak self] in
            guard let self else { return }
            if let session = self.currentSession() {
                do {
                    _ = try session.dispatchCommandJson(
                        method: "activity.mode",
                        paramsJson: "{\"mode\":\"\(safeMode)\"}",
                        requestId: "mode-\(Int(Date().timeIntervalSince1970 * 1000))"
                    )
                } catch {
                    self.emitDiagnosticEvent(
                        kind: "ride_cmd_err",
                        detail: "method=activity.mode err=\(Self.classifyBridgeErrorCode(error))"
                    )
                }
            }
            #if DEBUG
            self.blePort?.virtualEmulator.setControlMode(safeMode == "erg" ? "ERG" : (safeMode == "sim" ? "SIM" : "FREE"))
            #endif
        }
    }

    func skipWorkoutStep() {
        ffiQueue.async { [weak self] in
            guard let self, let session = self.currentSession() else { return }
            do {
                _ = try session.dispatchCommandJson(
                    method: "activity.skip",
                    paramsJson: "{}",
                    requestId: "skip-\(Int(Date().timeIntervalSince1970 * 1000))"
                )
            } catch {
                self.emitDiagnosticEvent(
                    kind: "ride_cmd_err",
                    detail: "method=activity.skip err=\(Self.classifyBridgeErrorCode(error))"
                )
            }
        }
    }

    func enterSegment() {
        ffiQueue.async { [weak self] in
            guard let self, let session = self.currentSession() else { return }
            do {
                _ = try session.dispatchCommandJson(
                    method: "activity.segment_enter",
                    paramsJson: "{}",
                    requestId: "seg-enter-\(Int(Date().timeIntervalSince1970 * 1000))"
                )
            } catch {
                self.emitDiagnosticEvent(
                    kind: "ride_cmd_err",
                    detail: "method=activity.segment_enter err=\(Self.classifyBridgeErrorCode(error))"
                )
            }
        }
    }

    func releaseTrainerControlGracefulAsync(budgetMs: UInt64 = 2500) async -> Bool {
        await runOnFfiQueue { [self] in
            guard let session = self.currentSession() else { return false }
            let rawJson = try? session.releaseTrainerControlGraceful(budgetMs: budgetMs)
            let conf = RideSessionCommandBuilder.releaseConfirmationLabel(responseJson: rawJson)
            self.emitDiagnosticEvent(kind: "trainer_release", detail: "src=emergency conf=\(conf)")
            return conf == "confirmed"
        }
    }

    func fetchEngineSnapshotJsonAsync() async -> String? {
        await runOnFfiQueue { [self] in
            guard let session = self.currentSession() else { return nil }
            return try? session.getEngineSnapshotJson()
        }
    }

    func pauseRide() {
        ffiQueue.async { [weak self] in
            guard let self else { return }
            if let session = self.currentSession() {
                do {
                    _ = try session.dispatchCommandJson(
                        method: "activity.pause",
                        paramsJson: "{}",
                        requestId: "pause-\(Int(Date().timeIntervalSince1970 * 1000))"
                    )
                } catch {
                    self.emitDiagnosticEvent(
                        kind: "ride_cmd_err",
                        detail: "method=activity.pause err=\(Self.classifyBridgeErrorCode(error))"
                    )
                }
            }
            #if DEBUG
            self.blePort?.virtualEmulator.setPedaling(false)
            #endif
        }
    }

    func resumeRide() {
        ffiQueue.async { [weak self] in
            guard let self else { return }
            if let session = self.currentSession() {
                do {
                    _ = try session.dispatchCommandJson(
                        method: "activity.resume",
                        paramsJson: "{}",
                        requestId: "resume-\(Int(Date().timeIntervalSince1970 * 1000))"
                    )
                } catch {
                    self.emitDiagnosticEvent(
                        kind: "ride_cmd_err",
                        detail: "method=activity.resume err=\(Self.classifyBridgeErrorCode(error))"
                    )
                }
            }
            #if DEBUG
            self.blePort?.virtualEmulator.setPedaling(true)
            #endif
        }
    }

    /// Ends the active ride on Rust `cyclekit-core`, seals the real `.fit` file, copies it into
    /// `Documents/rides/<activityId>.fit`, gracefully releases trainer control, and returns the receipt —
    /// executing all blocking UniFFI, BLE release, and disk I/O strictly on `ffiQueue`.
    ///
    /// P1-2 invariant: returns `nil` when the current ride session never successfully started an engine
    /// activity, guaranteeing a failed launch exit can NEVER reuse a prior ride's `activity.result` or `.fit`.
    func finishRideAndSealFitAsync(
        title: String,
        sceneId: String,
        isSegmentRide: Bool,
        segmentTotalMeters: Double,
        ftpWatts: Int,
        fallbackDurationSec: Int,
        fallbackDistanceM: Double,
        fallbackAscentM: Double,
        powerSamples: [Int],
        hrSamples: [Int],
        cadenceSamples: [Int] = [],
        peakPowerW: Int,
        peakCadenceRpm: Int = 0,
        fallbackEfforts: [SegmentCompletedEffortSummary] = [],
        cleanEffort: Bool = true
    ) async -> RideResultSummary? {
        await runOnFfiQueue { [self] in
            self.finishRideAndSealFitOnFfiQueue(
                title: title,
                sceneId: sceneId,
                isSegmentRide: isSegmentRide,
                segmentTotalMeters: segmentTotalMeters,
                ftpWatts: ftpWatts,
                fallbackDurationSec: fallbackDurationSec,
                fallbackDistanceM: fallbackDistanceM,
                fallbackAscentM: fallbackAscentM,
                powerSamples: powerSamples,
                hrSamples: hrSamples,
                cadenceSamples: cadenceSamples,
                peakPowerW: peakPowerW,
                peakCadenceRpm: peakCadenceRpm,
                fallbackEfforts: fallbackEfforts,
                cleanEffort: cleanEffort
            )
        }
    }

    private func finishRideAndSealFitOnFfiQueue(
        title: String,
        sceneId: String,
        isSegmentRide: Bool,
        segmentTotalMeters: Double,
        ftpWatts: Int,
        fallbackDurationSec: Int,
        fallbackDistanceM: Double,
        fallbackAscentM: Double,
        powerSamples: [Int],
        hrSamples: [Int],
        cadenceSamples: [Int],
        peakPowerW: Int,
        peakCadenceRpm: Int,
        fallbackEfforts: [SegmentCompletedEffortSummary],
        cleanEffort: Bool
    ) -> RideResultSummary? {
        #if DEBUG
        blePort?.virtualEmulator.setPedaling(false)
        #endif

        // P1-2: If this session never started an engine activity, exit cleanly with ZERO settlement,
        // ZERO `activity.result` reads, ZERO disk FIT fallback, and ZERO blind 3-step trainer release.
        guard let activeCtx = consumeActiveEngineSession(), activeCtx.started else {
            emitDiagnosticEvent(kind: "trainer_release", detail: "src=finish conf=\(TrainerReleaseOutcomeKind.skippedNoActivity.rawValue)")
            return nil
        }

        var endResp: String?
        var resultResp: String?
        var releaseOk = false

        if let session = currentSession() {
            let reqId = "end-\(Int(Date().timeIntervalSince1970 * 1000))"
            do {
                endResp = try session.dispatchCommandJson(
                    method: "activity.end",
                    paramsJson: "{\"request_id\":\"\(reqId)\",\"reason\":\"user_finished\"}",
                    requestId: reqId
                )
            } catch {
                emitDiagnosticEvent(
                    kind: "ride_cmd_err",
                    detail: "method=activity.end err=\(Self.classifyBridgeErrorCode(error))"
                )
            }
            if endResp != nil {
                resultResp = try? session.dispatchCommandJson(
                    method: "activity.result",
                    paramsJson: "{}",
                    requestId: "res-\(Int(Date().timeIntervalSince1970 * 1000))"
                )
            } else {
                // P1-A: When a workout naturally completes before the user taps End, Rust has already
                // transitioned the session to `ended` and frozen `activity_result`, so a duplicate
                // `activity.end` returns `INVALID_STATE`. Verify the snapshot confirms THIS session_id
                // ended cleanly before reading `activity.result` so natural completion NEVER loses its FIT!
                let snapJson = try? session.getEngineSnapshotJson()
                if RideSessionCommandBuilder.isEngineSessionEndedAndMatches(
                    snapshotJson: snapJson,
                    expectedSessionId: activeCtx.engineActivityId
                ) {
                    resultResp = try? session.dispatchCommandJson(
                        method: "activity.result",
                        paramsJson: "{}",
                        requestId: "res-\(Int(Date().timeIntervalSince1970 * 1000))"
                    )
                }
            }
            let releaseJson = try? session.releaseTrainerControlGraceful(budgetMs: 2500)
            let conf = RideSessionCommandBuilder.releaseConfirmationLabel(responseJson: releaseJson)
            emitDiagnosticEvent(kind: "trainer_release", detail: "src=finish conf=\(conf)")
            releaseOk = (conf == TrainerReleaseOutcomeKind.confirmed.rawValue)
        }

        let rawReceipt = RideSessionCommandBuilder.extractFitReceipt(
            endResponseJson: endResp,
            resultResponseJson: resultResp
        )

        // Verify activity identity matches this session if `activity.create` reported an ID.
        let receiptMatchesCurrentSession: Bool = {
            guard let expectedId = activeCtx.engineActivityId, !expectedId.isEmpty else { return true }
            return rawReceipt.activityId.isEmpty || rawReceipt.activityId == expectedId
        }()
        let receipt = receiptMatchesCurrentSession ? rawReceipt : ExtractedFitReceipt(
            activityId: activeCtx.engineActivityId ?? "",
            fitFilePath: "",
            durationSec: 0,
            distanceM: 0,
            ascentM: 0,
            avgPowerW: 0,
            peakPowerW: 0,
            normalizedPowerW: 0,
            load: 0,
            avgHr: 0,
            avgCadenceRpm: 0,
            peakCadenceRpm: 0,
            completedEfforts: [],
            cleanEffort: cleanEffort
        )

        let activityId = receipt.activityId.isEmpty
            ? (activeCtx.engineActivityId ?? "ride-\(Int(Date().timeIntervalSince1970))")
            : receipt.activityId

        let (finalFitPath, fitByteSize) = persistSealedFitToDocuments(
            reportedFitPath: receipt.fitFilePath,
            activityId: activityId
        )

        let durationSec = max(receipt.durationSec, max(1, fallbackDurationSec))
        let distanceM = max(receipt.distanceM, fallbackDistanceM)
        let ascentM = max(receipt.ascentM, fallbackAscentM)
        let validPowers = powerSamples.filter { $0 > 0 }
        let sampleAvgPower = validPowers.isEmpty ? 0 : Int((Double(validPowers.reduce(0, +)) / Double(validPowers.count)).rounded())
        let avgPower = receipt.avgPowerW > 0 ? receipt.avgPowerW : sampleAvgPower
        let sampleNp = RideSessionCommandBuilder.computeNormalizedPower(powerSamples: validPowers)
        let npPower = receipt.normalizedPowerW > 0 ? receipt.normalizedPowerW : max(avgPower, sampleNp)
        let computedLoad = RideSessionCommandBuilder.computeRideLoad(
            durationSeconds: durationSec,
            normalizedPowerW: npPower,
            ftpWatts: ftpWatts
        )
        let finalLoad = receipt.load > 0 ? receipt.load : computedLoad
        let validHrs = hrSamples.filter { $0 > 0 }
        let sampleAvgHr = validHrs.isEmpty ? 0 : Int((Double(validHrs.reduce(0, +)) / Double(validHrs.count)).rounded())
        let avgHr = receipt.avgHr > 0 ? receipt.avgHr : sampleAvgHr
        let validCad = cadenceSamples.filter { $0 > 0 }
        let sampleAvgCad = validCad.isEmpty ? 0 : Int((Double(validCad.reduce(0, +)) / Double(validCad.count)).rounded())
        let avgCad = receipt.avgCadenceRpm > 0 ? receipt.avgCadenceRpm : sampleAvgCad
        let finalPeakCad = max(receipt.peakCadenceRpm, max(peakCadenceRpm, avgCad))
        let finalEfforts = receipt.completedEfforts.isEmpty ? fallbackEfforts : receipt.completedEfforts
        let finalClean = receipt.completedEfforts.isEmpty ? cleanEffort : receipt.cleanEffort
        let segmentCompleted = isSegmentRide && (!finalEfforts.isEmpty || (segmentTotalMeters > 0 && distanceM >= segmentTotalMeters * 0.95))

        return RideResultSummary(
            id: UUID().uuidString,
            activityId: activityId,
            title: title,
            sceneId: sceneId,
            isSegmentRide: isSegmentRide,
            segmentCompleted: segmentCompleted,
            medalUnlocked: segmentCompleted,
            durationSeconds: durationSec,
            distanceMeters: distanceM,
            totalAscentMeters: ascentM,
            avgPowerWatts: avgPower,
            normalizedPowerWatts: npPower,
            peakPowerWatts: max(receipt.peakPowerW, max(peakPowerW, avgPower)),
            estimatedLoad: finalLoad,
            avgHeartRateBpm: avgHr,
            fitFilePath: finalFitPath,
            fitByteSize: fitByteSize,
            endedAtIso: ISO8601DateFormatter().string(from: Date()),
            trainerSafelyReleased: releaseOk,
            avgCadenceRpm: avgCad,
            peakCadenceRpm: finalPeakCad,
            completedEfforts: finalEfforts,
            cleanEffort: finalClean
        )
    }

    func shutdown() {
        ffiQueue.async { [weak self] in
            guard let self else { return }
            _ = self.shutdownOnFfiQueue(budgetMs: 1500)
        }
    }

    @discardableResult
    func shutdownAsync(budgetMs: UInt64 = 1500) async -> Bool {
        await runOnFfiQueue { [self] in
            self.shutdownOnFfiQueue(budgetMs: budgetMs)
        }
    }

    private func shutdownOnFfiQueue(budgetMs: UInt64) -> Bool {
        guard let active = self.currentSession() else { return true }
        let ok = (try? active.shutdown(budgetMs: budgetMs)) != nil
        self.stateLock.lock()
        self.session = nil
        self.activeEngineSession = nil
        self.trainerCapabilities = nil
        self.stateLock.unlock()
        return ok
    }

    // MARK: - MobileRuntimeListener

    func onTelemetryDeltaJson(deltaJson: String) {
        stateLock.lock()
        let next = TelemetryDeltaParser.parse(deltaJson: deltaJson, previous: lastTelemetry)
        lastTelemetry = next
        let handler = onTelemetryHandler
        stateLock.unlock()
        handler?(next)
    }

    func onRuntimeError(code: String, message: String) {
        stateLock.lock()
        let handler = onRuntimeErrorHandler
        stateLock.unlock()
        handler?(code, TokenRedactor.redactLogText(message))
    }

    // MARK: - Private Helpers

    private func runOnFfiQueue<T: Sendable>(_ work: @escaping @Sendable () -> T) async -> T {
        await withCheckedContinuation { cont in
            ffiQueue.async {
                cont.resume(returning: work())
            }
        }
    }

    private func currentSession() -> CycleKitMobileSession? {
        stateLock.lock()
        defer { stateLock.unlock() }
        return session
    }

    private func setActiveEngineSession(_ ctx: ActiveEngineSessionContext?) {
        stateLock.lock()
        activeEngineSession = ctx
        stateLock.unlock()
    }

    private func consumeActiveEngineSession() -> ActiveEngineSessionContext? {
        stateLock.lock()
        let current = activeEngineSession
        activeEngineSession = nil
        stateLock.unlock()
        return current
    }

    private func nextTrainerConnectionEpoch() -> UInt64 {
        stateLock.lock()
        trainerConnectionEpoch &+= 1
        let next = trainerConnectionEpoch
        stateLock.unlock()
        return next
    }

    private func setTrainerCapabilities(_ state: TrainerCapabilityState?) {
        stateLock.lock()
        trainerCapabilities = state
        stateLock.unlock()
    }

    private func clearTrainerCapabilities(matchingDeviceId: String) {
        stateLock.lock()
        if trainerCapabilities?.deviceId == matchingDeviceId {
            trainerCapabilities = nil
        }
        stateLock.unlock()
    }

    private func currentTrainerCapabilities() -> TrainerCapabilityState? {
        stateLock.lock()
        defer { stateLock.unlock() }
        return trainerCapabilities
    }

    private func emitDiagnosticEvent(kind: String, detail: String) {
        stateLock.lock()
        let handler = onDiagnosticEventHandler
        stateLock.unlock()
        handler?(kind, detail)
    }

    private func notifyTrainerHandshake(_ outcome: BleTrainerHandshakeOutcome) {
        stateLock.lock()
        let handler = onTrainerHandshakeHandler
        stateLock.unlock()
        handler?(outcome)
    }

    private func loadOfficialWorkoutsCacheData() -> Data? {
        stateLock.lock()
        let baseDir = cyclekitDataDirPath
        stateLock.unlock()
        let rootPath = baseDir ?? Self.resolveUserDataDir()
        guard let rootPath else { return nil }
        let cacheURL = URL(fileURLWithPath: rootPath)
            .appendingPathComponent("catalog", isDirectory: true)
            .appendingPathComponent("official-workouts.json")
        return try? Data(contentsOf: cacheURL)
    }

    private static func loadBundledManifestWorkoutFiles() -> [String] {
        guard let manifest = loadBundledJsonObject(subpath: "cyclekit-catalog/manifest.json"),
              let workouts = manifest["workouts"] as? [String] else {
            return []
        }
        return workouts
    }

    /// Maps bridge/FFI errors strictly to an explicit allowlist of diagnostic codes (never leaks raw error text).
    static func classifyBridgeErrorCode(_ error: Error) -> String {
        let raw = TokenRedactor.redactLogText(String(describing: error))
        let lower = raw.lowercased()
        if lower.contains("trainer is not connected") { return "TRAINER_NOT_CONNECTED" }
        if lower.contains("no activity") { return "NO_ACTIVITY" }
        if lower.contains("schemaversion") || lower.contains("metrics") { return "INVALID_WORKOUT_SCHEMA" }
        if lower.contains("timeout") { return "TIMEOUT" }
        if lower.contains("property_indicate") { return "MISSING_INDICATE" }
        if lower.contains("disconnected") { return "BLE_DISCONNECTED" }
        if lower.contains("not found") { return "NOT_FOUND" }
        if lower.contains("in_flight") || lower.contains("in flight") { return "COMMAND_IN_FLIGHT" }
        if lower.contains("invalid state") || lower.contains("invalidstate") { return "INVALID_STATE" }
        if lower.contains("cancel") { return "CANCELLED" }
        if lower.contains("permission") || lower.contains("unauthorized") { return "PERMISSION_DENIED" }
        return "UNKNOWN"
    }

    private func persistSealedFitToDocuments(
        reportedFitPath: String,
        activityId: String
    ) -> (path: String, bytes: Int) {
        let fm = FileManager.default
        var candidateURL: URL?

        if !reportedFitPath.isEmpty, fm.fileExists(atPath: reportedFitPath) {
            candidateURL = URL(fileURLWithPath: reportedFitPath)
        } else if !activityId.isEmpty, let baseDir = cyclekitDataDirPath {
            let guestDir = URL(fileURLWithPath: baseDir).appendingPathComponent("guest/activity-results", isDirectory: true)
            if let files = try? fm.contentsOfDirectory(
                at: guestDir,
                includingPropertiesForKeys: [.contentModificationDateKey],
                options: [.skipsHiddenFiles]
            ) {
                let fits = files
                    .filter { $0.pathExtension.lowercased() == "fit" }
                    .sorted { a, b in
                        let da = (try? a.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
                        let db = (try? b.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
                        return da > db
                    }
                // P1-2: Strictly match THIS session's `activityId` — NEVER fall back to `fits.first`!
                candidateURL = fits.first { $0.lastPathComponent.contains(activityId) }
            }
        }

        guard let docs = fm.urls(for: .documentDirectory, in: .userDomainMask).first else {
            let size = candidateURL.flatMap { (try? $0.resourceValues(forKeys: [.fileSizeKey]).fileSize) } ?? 0
            return (candidateURL?.path ?? reportedFitPath, size)
        }

        let ridesDir = docs.appendingPathComponent(CycleKitAuthConstants.storage.rides, isDirectory: true)
        try? fm.createDirectory(at: ridesDir, withIntermediateDirectories: true)
        let safeName = activityId.replacingOccurrences(of: "/", with: "_")
        let destURL = ridesDir.appendingPathComponent("\(safeName).fit")

        if let src = candidateURL, let data = try? Data(contentsOf: src), !data.isEmpty {
            try? data.write(to: destURL, options: .atomic)
            return (destURL.path, data.count)
        }
        return (reportedFitPath, 0)
    }

    private static func loadBundledJsonObject(subpath: String) -> [String: Any]? {
        let clean = subpath.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard !clean.isEmpty, !clean.contains(".."), !clean.contains("\\") else { return nil }
        if OpenPackStore.detectBundlePackMode() == .demo, clean.hasPrefix("cyclekit-catalog/") {
            return nil
        }
        if let root = Bundle.main.resourceURL {
            let url = root.appendingPathComponent(clean).standardizedFileURL
            let rootStd = root.standardizedFileURL
            guard url.path.hasPrefix(rootStd.path + "/"),
                  let data = try? Data(contentsOf: url),
                  let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
                return nil
            }
            return obj
        }
        return nil
    }

    private static func resolveUserDataDir() -> String? {
        guard let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else {
            return nil
        }
        let dir = appSupport.appendingPathComponent(CycleKitAuthConstants.storage.dataDirectory, isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir.path
    }

    private static func defaultMinimalRuntimeConfigJson() -> String {
        """
        {
          "schemaVersion": 2,
          "session": {"startTimeoutSeconds": 3600, "endOperationTimeoutSeconds": 5},
          "telemetry": {"powerFreshnessSeconds": 2.5, "cadenceFreshnessSeconds": 2.5, "heartRateFreshnessSeconds": 5},
          "commands": {"responseTimeoutSeconds": 2.5, "rampUpdateIntervalSeconds": 1},
          "devices": {"scanWindowSeconds": 15},
          "diagnostics": {"dashboardEnabled": false},
          "safetyPolicies": {"enabled": ["disable_automatic_control_retry", "block_new_control_when_uncertain"]}
        }
        """
    }
}
