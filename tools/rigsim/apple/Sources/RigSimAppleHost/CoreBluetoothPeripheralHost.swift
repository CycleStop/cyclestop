import CoreBluetooth
import Foundation
import RigSimCoreSwift

/// Snapshot of runtime Apple CoreBluetooth host state for CLI and HTTP observers.
public struct HostRuntimeState: Equatable, Sendable {
    public let bluetoothStateRaw: Int
    public let isAdvertising: Bool
    public let servicesReady: Bool
    public let queueDepth: Int
    public let registeredServiceUuids: [String]

    public init(
        bluetoothStateRaw: Int,
        isAdvertising: Bool,
        servicesReady: Bool,
        queueDepth: Int,
        registeredServiceUuids: [String]
    ) {
        self.bluetoothStateRaw = bluetoothStateRaw
        self.isAdvertising = isAdvertising
        self.servicesReady = servicesReady
        self.queueDepth = queueDepth
        self.registeredServiceUuids = registeredServiceUuids
    }
}

/// UI-ready snapshot of Apple CoreBluetooth host radio, authorization, and broadcast status.
public struct HostDisplayState: Equatable, Sendable {
    public let bluetoothStateText: String
    public let isAuthorized: Bool
    public let isPoweredOn: Bool
    public let isAdvertising: Bool
    public let servicesReady: Bool
    public let broadcastName: String
    public let connectedCentralCount: Int
    public let queueDepth: Int
    public let lastWarning: String?

    public init(
        bluetoothStateText: String,
        isAuthorized: Bool,
        isPoweredOn: Bool,
        isAdvertising: Bool,
        servicesReady: Bool,
        broadcastName: String,
        connectedCentralCount: Int,
        queueDepth: Int,
        lastWarning: String? = nil
    ) {
        self.bluetoothStateText = bluetoothStateText
        self.isAuthorized = isAuthorized
        self.isPoweredOn = isPoweredOn
        self.isAdvertising = isAdvertising
        self.servicesReady = servicesReady
        self.broadcastName = broadcastName
        self.connectedCentralCount = connectedCentralCount
        self.queueDepth = queueDepth
        self.lastWarning = lastWarning
    }

    public static func initial(broadcastName: String = "CS-RigSim") -> HostDisplayState {
        HostDisplayState(
            bluetoothStateText: "初始化中",
            isAuthorized: true,
            isPoweredOn: false,
            isAdvertising: false,
            servicesReady: false,
            broadcastName: broadcastName,
            connectedCentralCount: 0,
            queueDepth: 0,
            lastWarning: nil
        )
    }
}

/// Real Apple `CBPeripheralManager` host driving the Rust `RigSimSession` core.
///
/// Designed as a reusable library component shared by the macOS headless CLI
/// and the shared macOS + iOS/iPadOS SwiftUI console apps.
public final class CoreBluetoothPeripheralHost: NSObject, @unchecked Sendable {
    /// Callback delivering live `(SimUiSnapshot, HostDisplayState, [ProtocolLogEntry])`
    /// updates on every 4Hz tick and host state transition so SwiftUI stays live without polling.
    public typealias StateDidChangeHandler = @Sendable (SimUiSnapshot, HostDisplayState, [ProtocolLogEntry]) -> Void

    public let session: RigSimSession

    private let queue = DispatchQueue(label: "org.cyclestop.rigsim.apple-host", qos: .userInitiated)
    private let callbackLock = NSLock()
    private let skipDisOnMacOS: Bool
    private let skipBasOnMacOS: Bool
    private let onLog: @Sendable (String) -> Void
    private let onStateChange: (@Sendable (HostRuntimeState) -> Void)?
    private var _stateDidChange: StateDidChangeHandler?

    /// Live snapshot publisher for SwiftUI controllers (`(SimUiSnapshot, HostDisplayState, [ProtocolLogEntry])`).
    public var stateDidChange: StateDidChangeHandler? {
        get { callbackLock.withLock { _stateDidChange } }
        set { callbackLock.withLock { _stateDidChange = newValue } }
    }

    private var peripheralManager: CBPeripheralManager?
    private var tickTimer: DispatchSourceTimer?

    private var currentPlan: AppleGattRegistrationPlan?
    private var characteristicsByShortUuid: [String: CBMutableCharacteristic] = [:]
    private var writableShortUuids: Set<String> = []
    private var charShortUuidsByService: [String: [String]] = [:]

    private var pendingServiceUuids: Set<String> = []
    private var requiredServiceUuids: Set<String> = []
    private var optionalServiceUuids: Set<String> = []
    private var failedRequiredServices: Set<String> = []
    private var registeredServiceUuids: Set<String> = []

    private var advertisingEnabled = false
    private var servicesReady = false
    private var isAdvertising = false
    private var rebuildGeneration: UInt64 = 0
    private var lastFlushedLogSeq: UInt64 = 0
    private var lastPublishedLogSeq: UInt64 = 0
    private var lastWarning: String?

    private var subscribedCentrals: [String: Set<UUID>] = [:]
    private var knownCentrals: [UUID: CBCentral] = [:]

    private var updateQueue = BleBackpressureQueue<CBMutableCharacteristic, CBCentral>(
        maxNonCriticalDepth: BleBackpressureQueue<CBMutableCharacteristic, CBCentral>.defaultMaxNonCriticalDepth,
        maxCriticalDepth: BleBackpressureQueue<CBMutableCharacteristic, CBCentral>.defaultMaxCriticalDepth
    )

    private static var platformLabel: String {
        #if os(macOS)
        return "macOS"
        #else
        return "iOS"
        #endif
    }

    public init(
        config: EngineConfig,
        skipDisOnMacOS: Bool = AppleGattTopologyFilter.isMacOSPlatform,
        skipBasOnMacOS: Bool? = nil,
        onLog: (@Sendable (String) -> Void)? = nil,
        onStateChange: (@Sendable (HostRuntimeState) -> Void)? = nil,
        stateDidChange: StateDidChangeHandler? = nil
    ) {
        self.session = RigSimSession(config: config)
        self.skipDisOnMacOS = skipDisOnMacOS
        self.skipBasOnMacOS = skipBasOnMacOS ?? skipDisOnMacOS
        self.onLog = onLog ?? { line in
            Swift.print(line)
            fflush(stdout)
        }
        self.onStateChange = onStateChange
        self._stateDidChange = stateDidChange
        super.init()
    }

    public init(
        session: RigSimSession,
        skipDisOnMacOS: Bool = AppleGattTopologyFilter.isMacOSPlatform,
        skipBasOnMacOS: Bool? = nil,
        onLog: (@Sendable (String) -> Void)? = nil,
        onStateChange: (@Sendable (HostRuntimeState) -> Void)? = nil,
        stateDidChange: StateDidChangeHandler? = nil
    ) {
        self.session = session
        self.skipDisOnMacOS = skipDisOnMacOS
        self.skipBasOnMacOS = skipBasOnMacOS ?? skipDisOnMacOS
        self.onLog = onLog ?? { line in
            Swift.print(line)
            fflush(stdout)
        }
        self.onStateChange = onStateChange
        self._stateDidChange = stateDidChange
        super.init()
    }

    /// Starts the CoreBluetooth peripheral host.
    ///
    /// - Parameter autoAdvertise: Defaults to `true` (keeping `rigsim-macos-cli` 100% compatible).
    ///   GUI apps may pass `false` to initialize Bluetooth state inspection first and let the user
    ///   flip the Broadcast switch via `setAdvertisingEnabled(_:)`.
    public func start(autoAdvertise: Bool = true) {
        queue.async { [weak self] in
            guard let self else { return }
            self.advertisingEnabled = autoAdvertise
            self.flushSessionLogsOnQueue()
            let snap = try? self.session.snapshot()
            let advName = snap?.advertisingName ?? "CS-RigSim"
            let roleName = snap.map { RigSimFormatting.formatRole($0.role) } ?? "trainer"
            let profileName = snap.map { RigSimFormatting.formatProfile($0.profile) } ?? "standard"
            self.logSystem(
                "正在初始化 \(Self.platformLabel) CoreBluetooth 外设管理器（广播名: \(advName)，角色: \(roleName)，档位: \(profileName)）..."
            )
            if self.peripheralManager == nil {
                self.peripheralManager = CBPeripheralManager(delegate: self, queue: self.queue)
            } else if autoAdvertise, let pm = self.peripheralManager, pm.state == .poweredOn {
                self.registerGattServicesOnQueue(on: pm)
            }
            if autoAdvertise {
                self.startTickTimerOnQueue()
            } else {
                self.stopTickTimerOnQueue()
            }
            self.emitStateChangeOnQueue()
        }
    }

    public func stop() {
        queue.sync {
            self.advertisingEnabled = false
            self.rebuildGeneration &+= 1
            self.stopTickTimerOnQueue()
            if let pm = self.peripheralManager {
                if pm.isAdvertising {
                    pm.stopAdvertising()
                }
                pm.removeAllServices()
            }
            self.resetHostGattStateOnQueue()
            self.emitStateChangeOnQueue()
        }
    }

    /// Cleanly enables or disables BLE advertising and the 4Hz simulation tick timer.
    public func setAdvertisingEnabled(_ enabled: Bool) {
        queue.async { [weak self] in
            guard let self else { return }
            self.advertisingEnabled = enabled

            if !enabled {
                self.rebuildGeneration &+= 1
                self.stopTickTimerOnQueue()
                if let pm = self.peripheralManager {
                    if pm.isAdvertising {
                        pm.stopAdvertising()
                    }
                    pm.removeAllServices()
                }
                self.resetHostGattStateOnQueue()
                self.logSystem("已关闭 BLE 广播并停止仿真定时器。")
                self.emitStateChangeOnQueue()
                return
            }

            if self.peripheralManager == nil {
                self.logSystem("正在启动 \(Self.platformLabel) CoreBluetooth 外设管理器以开启广播...")
                self.peripheralManager = CBPeripheralManager(delegate: self, queue: self.queue)
                self.startTickTimerOnQueue()
                self.emitStateChangeOnQueue()
                return
            }

            guard let pm = self.peripheralManager else { return }
            switch pm.state {
            case .poweredOn:
                self.lastWarning = nil
                self.startTickTimerOnQueue()
                self.registerGattServicesOnQueue(on: pm)
            case .unauthorized:
                self.lastWarning = "未获得蓝牙外设权限，请在系统隐私设置中允许蓝牙访问。"
                self.logSystem("告警：\(self.lastWarning!)")
            case .poweredOff:
                self.lastWarning = "系统蓝牙已关闭，请开启蓝牙后重试。"
                self.logSystem("告警：\(self.lastWarning!)")
            case .unsupported:
                self.lastWarning = "当前设备不支持 BLE 外设广播。"
                self.logSystem("告警：\(self.lastWarning!)")
            default:
                self.startTickTimerOnQueue()
            }
            self.emitStateChangeOnQueue()
        }
    }

    /// Manually triggers GATT re-registration and advertising restart (e.g. after `drop` without auto-resume).
    public func restartAdvertising() {
        queue.async { [weak self] in
            guard let self else { return }
            self.advertisingEnabled = true
            self.startTickTimerOnQueue()
            self.rebuildServicesAndRestartAdvertisingOnQueue(delaySeconds: 0.2)
        }
    }

    /// Collects every unique tracked central UUID from `knownCentralIds` and
    /// `subscribedCentralsByUuid`, notifies `session.onCentralDisconnected(centralId:)`
    /// for each, and returns the sorted disconnected central ID strings.
    @discardableResult
    public static func disconnectTrackedCentrals(
        session: RigSimSession,
        knownCentralIds: Set<UUID>,
        subscribedCentralsByUuid: [String: Set<UUID>]
    ) -> [String] {
        var trackedIds = knownCentralIds
        for ids in subscribedCentralsByUuid.values {
            trackedIds.formUnion(ids)
        }
        let sortedIds = trackedIds.map(\.uuidString).sorted()
        for id in sortedIds {
            try? session.onCentralDisconnected(centralId: id)
        }
        return sortedIds
    }

    /// Evaluates whether a `didReceiveWrite` request targeting `uuidString` is allowed.
    ///
    /// Accepts both FTMS Control Point (`0x2AD9`) and FE-C RX (`6E40FEC3-B5A3-F393-E0A9-E50E24DCCA9E`)
    /// whenever registered in the active GATT topology, normalizing both 16-bit and 128-bit UUIDs.
    public static func isWriteAllowed(
        for uuidString: String,
        activeWritableUuids: Set<String> = AppleGattTopologyFilter.knownWritableCharacteristicUuids
    ) -> Bool {
        AppleGattTopologyFilter.isWriteAllowed(
            for: uuidString,
            registeredWritableUuids: activeWritableUuids
        )
    }

    /// Returns the current host BLE runtime state snapshot.
    public func runtimeState() -> HostRuntimeState {
        queue.sync {
            self.makeRuntimeStateOnQueue()
        }
    }

    /// Returns the current UI-ready display state snapshot.
    public func displayState() -> HostDisplayState {
        queue.sync {
            let snap = try? self.session.snapshot()
            return self.makeDisplayStateOnQueue(snapshot: snap)
        }
    }

    /// Applies a CLI command line via `RigSimSession.applyCliLine` and executes any emitted effects.
    @discardableResult
    public func applyCliLine(_ line: String) throws -> [PeripheralEffect] {
        try queue.sync {
            let effects = try self.session.applyCliLine(line: line)
            self.flushSessionLogsOnQueue()
            self.executeEffectsOnQueue(effects)
            self.emitStateChangeOnQueue()
            return effects
        }
    }

    /// Applies a typed `SimCommand` via `RigSimSession.applyCommand` and executes any emitted effects.
    @discardableResult
    public func applyCommand(_ command: SimCommand) throws -> [PeripheralEffect] {
        try queue.sync {
            let effects = try self.session.applyCommand(command: command)
            self.flushSessionLogsOnQueue()
            self.executeEffectsOnQueue(effects)
            self.emitStateChangeOnQueue()
            return effects
        }
    }

    public func snapshot() throws -> SimUiSnapshot {
        try session.snapshot()
    }

    public func snapshotJson() throws -> String {
        try session.snapshotJson()
    }

    public func logsSince(_ sinceSeq: UInt64) throws -> [ProtocolLogEntry] {
        try session.logsSince(sinceSeq: sinceSeq)
    }

    public func logsSinceJson(_ sinceSeq: UInt64) throws -> String {
        try session.logsSinceJson(sinceSeq: sinceSeq)
    }

    // MARK: - 250ms Tick Timer

    private func startTickTimerOnQueue() {
        guard tickTimer == nil else { return }
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now() + .milliseconds(250), repeating: .milliseconds(250))
        timer.setEventHandler { [weak self] in
            self?.onTickOnQueue()
        }
        timer.resume()
        tickTimer = timer
    }

    private func stopTickTimerOnQueue() {
        tickTimer?.cancel()
        tickTimer = nil
    }

    private func onTickOnQueue() {
        do {
            let effects = try session.onTick(dtMs: 250)
            flushSessionLogsOnQueue()
            if !effects.isEmpty {
                executeEffectsOnQueue(effects)
            }
            emitStateChangeOnQueue()
        } catch {
            logSystem("Tick 执行异常: \(error.localizedDescription)")
        }
    }

    // MARK: - Effect Execution

    private func executeEffectsOnQueue(_ effects: [PeripheralEffect]) {
        for effect in effects {
            switch effect {
            case let .notifyOrIndicate(charUuid, payload, isIndication, isControlCritical, targetCentralId, logLabel):
                handleNotifyOrIndicateOnQueue(
                    charUuid: charUuid,
                    payload: payload,
                    isIndication: isIndication,
                    isControlCritical: isControlCritical,
                    targetCentralId: targetCentralId,
                    logLabel: logLabel
                )

            case let .rebuildGattAndAdvertise(reason):
                if advertisingEnabled {
                    logSystem("触发动态 GATT 重建与重广播（原因: \(reason)）...")
                    rebuildServicesAndRestartAdvertisingOnQueue(delaySeconds: 0.4)
                } else {
                    logSystem("已记录 GATT 拓扑变更（原因: \(reason)），开启广播后生效。")
                }

            case let .disconnectAll(reason, resumeAfterMs):
                handleDisconnectAllOnQueue(reason: reason, resumeAfterMs: resumeAfterMs)
            }
        }
    }

    private func handleNotifyOrIndicateOnQueue(
        charUuid: String,
        payload: Data,
        isIndication: Bool,
        isControlCritical: Bool,
        targetCentralId: String?,
        logLabel: String
    ) {
        let short = rigsimShortUuid(uuid: charUuid)
        guard servicesReady, let characteristic = characteristicsByShortUuid[short] else {
            return
        }

        let subscribedForChar = subscribedCentrals[short] ?? []
        let targetCentrals: [CBCentral]?

        if let targetIdStr = targetCentralId {
            guard let targetUuid = UUID(uuidString: targetIdStr) else {
                logSystem("告警：无法解析目标主机 UUID '\(targetIdStr)'，已跳过 [\(short)] 发送")
                return
            }

            if short == AppleBleUuid.ftmsControlPoint && isIndication {
                guard BleBackpressureQueue<CBMutableCharacteristic, CBCentral>.shouldEnqueueControlPointIndication(
                    for: targetUuid,
                    subscribedCentrals: subscribedForChar
                ) else {
                    logSystem("告警：主机 \(targetUuid.uuidString.prefix(8)) 未订阅 0x2AD9，已跳过 Indication 入队以避免阻塞队首")
                    return
                }
            } else if !subscribedForChar.contains(targetUuid) {
                return
            }

            guard let central = knownCentrals[targetUuid] else {
                return
            }
            targetCentrals = [central]
        } else {
            guard !subscribedForChar.isEmpty else {
                return
            }
            targetCentrals = nil
        }

        enqueueUpdateOnQueue(
            data: payload,
            characteristic: characteristic,
            characteristicUuid: short,
            centrals: targetCentrals,
            isControlCritical: isControlCritical,
            logLabel: logLabel
        )
    }

    private func handleDisconnectAllOnQueue(reason: String, resumeAfterMs: UInt64?) {
        rebuildGeneration &+= 1
        let generation = rebuildGeneration

        if let pm = peripheralManager {
            if pm.isAdvertising {
                pm.stopAdvertising()
            }
            pm.removeAllServices()
        }
        resetHostGattStateOnQueue()
        emitStateChangeOnQueue()

        if let ms = resumeAfterMs {
            guard advertisingEnabled else {
                logSystem("当前未开启广播，已跳过闪断自动恢复。")
                return
            }
            logSystem("已断开全部主机并停止广播（原因: \(reason)），将在 \(ms)ms 后自动重建 GATT 并恢复广播...")
            let delaySeconds = Double(ms) / 1000.0
            queue.asyncAfter(deadline: .now() + delaySeconds) { [weak self] in
                guard let self else { return }
                guard self.advertisingEnabled, generation == self.rebuildGeneration else {
                    self.logSystem("忽略过期重连回调（generation=\(generation)，当前=\(self.rebuildGeneration)）")
                    return
                }
                guard let pm = self.peripheralManager, pm.state == .poweredOn else { return }
                self.registerGattServicesOnQueue(on: pm)
            }
        } else {
            advertisingEnabled = false
            stopTickTimerOnQueue()
            logSystem("已断开全部主机并停止广播（原因: \(reason)）；重新打开广播开关即可恢复。")
            emitStateChangeOnQueue()
        }
    }

    // MARK: - GATT Registration & Advertising

    private func rebuildServicesAndRestartAdvertisingOnQueue(delaySeconds: Double) {
        guard advertisingEnabled, let pm = peripheralManager, pm.state == .poweredOn else {
            return
        }
        rebuildGeneration &+= 1
        let generation = rebuildGeneration

        if pm.isAdvertising {
            pm.stopAdvertising()
        }
        pm.removeAllServices()
        resetHostGattStateOnQueue()
        emitStateChangeOnQueue()

        queue.asyncAfter(deadline: .now() + delaySeconds) { [weak self] in
            guard let self else { return }
            guard self.advertisingEnabled, generation == self.rebuildGeneration else {
                self.logSystem("忽略过期 GATT 重建回调（generation=\(generation)，当前=\(self.rebuildGeneration)）")
                return
            }
            guard let pm = self.peripheralManager, pm.state == .poweredOn else { return }
            self.registerGattServicesOnQueue(on: pm)
        }
    }

    private func registerGattServicesOnQueue(on pm: CBPeripheralManager) {
        guard advertisingEnabled else { return }

        pm.removeAllServices()
        resetHostGattStateOnQueue()

        let spec: GattServerSpec
        do {
            spec = try session.gattSpec()
        } catch {
            lastWarning = "获取 GATT 拓扑规格失败: \(error.localizedDescription)"
            logSystem(lastWarning!)
            emitStateChangeOnQueue()
            return
        }

        let plan = AppleGattTopologyFilter.makeRegistrationPlan(
            from: spec,
            skipDisOnMacOS: skipDisOnMacOS,
            skipBasOnMacOS: skipBasOnMacOS
        )
        currentPlan = plan
        requiredServiceUuids = plan.requiredServiceUuids
        optionalServiceUuids = plan.optionalServiceUuids

        if !plan.skippedServiceUuids.isEmpty {
            logSystem("\(Self.platformLabel) bluetoothd 保留服务已预先跳过: \(plan.skippedServiceUuids.joined(separator: ", "))")
        }

        var cbServices: [CBMutableService] = []
        for svcSpec in plan.servicesToRegister {
            let svcShort = rigsimShortUuid(uuid: svcSpec.shortUuid.isEmpty ? svcSpec.uuid : svcSpec.shortUuid)
            let cbService = CBMutableService(type: CBUUID(string: svcShort), primary: svcSpec.primary)
            var cbChars: [CBMutableCharacteristic] = []
            var svcCharShorts: [String] = []

            for charSpec in svcSpec.characteristics {
                let charShort = rigsimShortUuid(uuid: charSpec.shortUuid.isEmpty ? charSpec.uuid : charSpec.shortUuid)
                let (cbProps, cbPerms) = AppleGattTopologyFilter.mapCharacteristicAttributes(charSpec.properties)
                // Never manually attach 0x2902 CCCD; CoreBluetooth auto-manages it for notify/indicate.
                // Pass value: nil so all reads route dynamically through didReceiveRead -> RigSimSession.
                let cbChar = CBMutableCharacteristic(
                    type: CBUUID(string: charShort),
                    properties: cbProps,
                    value: nil,
                    permissions: cbPerms
                )
                cbChars.append(cbChar)
                svcCharShorts.append(charShort)
                characteristicsByShortUuid[charShort] = cbChar
                if charSpec.properties.write || charSpec.properties.writeWithoutResponse {
                    writableShortUuids.insert(charShort)
                }
            }

            cbService.characteristics = cbChars
            charShortUuidsByService[svcShort] = svcCharShorts
            pendingServiceUuids.insert(svcShort)
            cbServices.append(cbService)
        }

        guard !cbServices.isEmpty else {
            lastWarning = "当前 GATT 拓扑无任何可注册服务。"
            logSystem("告警：\(lastWarning!)")
            emitStateChangeOnQueue()
            return
        }

        for service in cbServices {
            pm.add(service)
        }
    }

    private func startAdvertisingOnQueue(on pm: CBPeripheralManager, plan: AppleGattRegistrationPlan) {
        guard advertisingEnabled else { return }
        let serviceUuids = plan.advertisedServiceUuids.map { CBUUID(string: $0) }
        let adData: [String: Any] = [
            CBAdvertisementDataLocalNameKey: plan.advertisingName,
            CBAdvertisementDataServiceUUIDsKey: serviceUuids,
        ]
        pm.startAdvertising(adData)
    }

    private func resetHostGattStateOnQueue() {
        let disconnectedIds = Self.disconnectTrackedCentrals(
            session: session,
            knownCentralIds: Set(knownCentrals.keys),
            subscribedCentralsByUuid: subscribedCentrals
        )
        if !disconnectedIds.isEmpty {
            flushSessionLogsOnQueue()
        }
        servicesReady = false
        isAdvertising = false
        currentPlan = nil
        characteristicsByShortUuid.removeAll()
        writableShortUuids.removeAll()
        charShortUuidsByService.removeAll()
        pendingServiceUuids.removeAll()
        requiredServiceUuids.removeAll()
        optionalServiceUuids.removeAll()
        failedRequiredServices.removeAll()
        registeredServiceUuids.removeAll()
        subscribedCentrals.removeAll()
        knownCentrals.removeAll()
        updateQueue.removeAll()
    }

    /// Offline unit-test hook to record a subscribed central without touching CoreBluetooth hardware.
    internal func simulateSubscribedCentralForTesting(centralId: UUID, charUuid: String) throws {
        try queue.sync {
            let short = rigsimShortUuid(uuid: charUuid)
            var subs = self.subscribedCentrals[short] ?? []
            subs.insert(centralId)
            self.subscribedCentrals[short] = subs
            try self.session.onSubscriptionChanged(
                centralId: centralId.uuidString,
                charUuid: short,
                subscribed: true
            )
            self.flushSessionLogsOnQueue()
            self.emitStateChangeOnQueue()
        }
    }

    // MARK: - Backpressure Queue

    private func enqueueUpdateOnQueue(
        data: Data,
        characteristic: CBMutableCharacteristic,
        characteristicUuid: String,
        centrals: [CBCentral]?,
        isControlCritical: Bool,
        logLabel: String
    ) {
        let item = QueuedBleUpdate(
            characteristicUuid: characteristicUuid,
            data: data,
            characteristic: characteristic,
            centrals: centrals,
            isControlCritical: isControlCritical,
            logLabel: logLabel
        )
        let result = updateQueue.enqueue(item)
        if let dropped = result.droppedOldestCritical {
            let warn = "关键帧背压队列达到硬上限（\(updateQueue.maxCriticalDepth)），已丢弃最旧关键帧 [\(dropped.logLabel)]（\(RigSimFormatting.formatHex(dropped.data))）"
            lastWarning = warn
            logSystem("告警：\(warn)")
        }
        drainUpdateQueueOnQueue()
    }

    private func drainUpdateQueueOnQueue() {
        guard let pm = peripheralManager, pm.state == .poweredOn else {
            return
        }
        while let next = updateQueue.first {
            let sent = pm.updateValue(
                next.data,
                for: next.characteristic,
                onSubscribedCentrals: next.centrals
            )
            if sent {
                updateQueue.removeFirst()
            } else {
                if next.isControlCritical {
                    logSystem("BLE 发送队列暂满，关键帧 [\(next.logLabel)] 已保留在 FIFO 队首等待续发")
                }
                break
            }
        }
    }

    // MARK: - Helpers & Logging

    private func makeRuntimeStateOnQueue() -> HostRuntimeState {
        HostRuntimeState(
            bluetoothStateRaw: peripheralManager?.state.rawValue ?? CBManagerState.unknown.rawValue,
            isAdvertising: isAdvertising,
            servicesReady: servicesReady,
            queueDepth: updateQueue.count,
            registeredServiceUuids: registeredServiceUuids.sorted()
        )
    }

    private func makeDisplayStateOnQueue(snapshot: SimUiSnapshot?) -> HostDisplayState {
        let cbState = peripheralManager?.state ?? .unknown
        let stateText: String
        switch cbState {
        case .poweredOn: stateText = "蓝牙就绪"
        case .poweredOff: stateText = "蓝牙已关闭"
        case .unauthorized: stateText = "未获蓝牙权限"
        case .unsupported: stateText = "不支持 BLE 外设"
        case .resetting: stateText = "蓝牙重置中"
        case .unknown: stateText = "初始化中"
        @unknown default: stateText = "未知状态(\(cbState.rawValue))"
        }

        let authStatus = CBManager.authorization
        let isAuthorized: Bool
        if cbState == .unauthorized {
            isAuthorized = false
        } else {
            isAuthorized = (authStatus == .allowedAlways) || (cbState == .poweredOn)
        }

        let broadcastName = currentPlan?.advertisingName ?? snapshot?.advertisingName ?? "CS-RigSim"
        let connectedCount = Int(snapshot?.connectedCentralCount ?? UInt32(knownCentrals.count))

        return HostDisplayState(
            bluetoothStateText: stateText,
            isAuthorized: isAuthorized,
            isPoweredOn: cbState == .poweredOn,
            isAdvertising: isAdvertising,
            servicesReady: servicesReady,
            broadcastName: broadcastName,
            connectedCentralCount: connectedCount,
            queueDepth: updateQueue.count,
            lastWarning: lastWarning
        )
    }

    private func emitStateChangeOnQueue() {
        if let onStateChange {
            onStateChange(makeRuntimeStateOnQueue())
        }

        if let handler = stateDidChange {
            if let snap = try? session.snapshot() {
                let newLogs = (try? session.logsSince(sinceSeq: lastPublishedLogSeq)) ?? []
                if let maxSeq = newLogs.last?.seq {
                    lastPublishedLogSeq = max(lastPublishedLogSeq, maxSeq)
                }
                let display = makeDisplayStateOnQueue(snapshot: snap)
                handler(snap, display, newLogs)
            }
        }
    }

    private func flushSessionLogsOnQueue() {
        guard let entries = try? session.logsSince(sinceSeq: lastFlushedLogSeq), !entries.isEmpty else {
            return
        }
        for entry in entries {
            lastFlushedLogSeq = max(lastFlushedLogSeq, entry.seq)
            onLog(RigSimFormatting.formatLogEntry(entry))
        }
    }

    private func logSystem(_ message: String) {
        onLog("[HOST] [SYS] \(message)")
    }
}

// MARK: - CBPeripheralManagerDelegate

extension CoreBluetoothPeripheralHost: CBPeripheralManagerDelegate {
    public func peripheralManagerDidUpdateState(_ peripheral: CBPeripheralManager) {
        switch peripheral.state {
        case .poweredOn:
            rebuildGeneration &+= 1
            lastWarning = nil
            if advertisingEnabled {
                logSystem("\(Self.platformLabel) 蓝牙已就绪（poweredOn），正在根据 Rust Core GATT 规格注册服务...")
                startTickTimerOnQueue()
                registerGattServicesOnQueue(on: peripheral)
            } else {
                logSystem("\(Self.platformLabel) 蓝牙已就绪（poweredOn），等待开启广播开关。")
            }

        case .unauthorized:
            lastWarning = "当前应用未获得 \(Self.platformLabel) 蓝牙外设权限，请在系统隐私设置中开启蓝牙权限。"
            logSystem("错误：\(lastWarning!)")

        case .poweredOff:
            rebuildGeneration &+= 1
            lastWarning = "\(Self.platformLabel) 系统蓝牙已关闭，请在系统设置中开启蓝牙。"
            logSystem("提示：\(lastWarning!)")
            stopTickTimerOnQueue()
            resetHostGattStateOnQueue()

        case .unsupported:
            lastWarning = "当前设备不支持 BLE 外设模式（CBManagerState.unsupported）。"
            logSystem("错误：\(lastWarning!)")

        case .resetting:
            rebuildGeneration &+= 1
            lastWarning = "\(Self.platformLabel) 蓝牙子系统正在重置..."
            logSystem(lastWarning!)
            resetHostGattStateOnQueue()

        case .unknown:
            logSystem("等待 \(Self.platformLabel) 蓝牙状态初始化（unknown）...")

        @unknown default:
            logSystem("收到未知蓝牙状态码: \(peripheral.state.rawValue)")
        }
        emitStateChangeOnQueue()
    }

    public func peripheralManager(
        _ peripheral: CBPeripheralManager,
        didAdd service: CBService,
        error: Error?
    ) {
        let short = rigsimShortUuid(uuid: service.uuid.uuidString)
        guard pendingServiceUuids.contains(short) else {
            return
        }
        pendingServiceUuids.remove(short)

        if let error {
            let label = AppleGattTopologyFilter.formatUuidLabel(short)
            if optionalServiceUuids.contains(short) {
                logSystem("提示：可选 GATT 服务 \(label) 被 CoreBluetooth 拒绝（\(error.localizedDescription)），已优雅跳过且不阻断主服务。")
                if let charShorts = charShortUuidsByService[short] {
                    for charShort in charShorts {
                        characteristicsByShortUuid.removeValue(forKey: charShort)
                        writableShortUuids.remove(charShort)
                    }
                }
            } else {
                failedRequiredServices.insert(short)
                lastWarning = "必需 GATT 服务 \(label) 注册失败: \(error.localizedDescription)"
                logSystem("错误：\(lastWarning!)")
            }
        } else {
            registeredServiceUuids.insert(short)
            logSystem("GATT 服务 \(AppleGattTopologyFilter.formatUuidLabel(short)) 注册成功")
        }

        if pendingServiceUuids.isEmpty {
            if failedRequiredServices.isEmpty, let plan = currentPlan, advertisingEnabled {
                servicesReady = true
                let registeredList = registeredServiceUuids.sorted().joined(separator: ", ")
                logSystem("全部必需 GATT 服务已就绪（已注册: [\(registeredList)]），开始广播...")
                startAdvertisingOnQueue(on: peripheral, plan: plan)
            } else if !failedRequiredServices.isEmpty {
                servicesReady = false
                let failedList = failedRequiredServices.sorted().joined(separator: ", ")
                lastWarning = "必需 GATT 服务注册未完成（失败: [\(failedList)]），暂不启动广播。"
                logSystem(lastWarning!)
            }
            emitStateChangeOnQueue()
        }
    }

    public func peripheralManagerDidStartAdvertising(
        _ peripheral: CBPeripheralManager,
        error: Error?
    ) {
        if let error {
            lastWarning = "启动 BLE 广播失败: \(error.localizedDescription)"
            logSystem(lastWarning!)
            isAdvertising = false
            emitStateChangeOnQueue()
            return
        }
        guard advertisingEnabled else {
            peripheral.stopAdvertising()
            isAdvertising = false
            emitStateChangeOnQueue()
            return
        }
        lastWarning = nil
        isAdvertising = true
        let advName = currentPlan?.advertisingName ?? "CS-RigSim"
        let advServices = currentPlan?.advertisedServiceUuids.joined(separator: ", ") ?? ""
        logSystem("BLE 广播已启动！广播名: \"\(advName)\" | Services: [\(advServices)]")
        emitStateChangeOnQueue()
    }

    public func peripheralManager(
        _ peripheral: CBPeripheralManager,
        didReceiveRead request: CBATTRequest
    ) {
        let short = rigsimShortUuid(uuid: request.characteristic.uuid.uuidString)
        do {
            let outcome = try session.onReadRequest(charUuid: short)
            flushSessionLogsOnQueue()
            switch outcome {
            case let .value(data):
                guard request.offset <= data.count else {
                    peripheral.respond(to: request, withResult: .invalidOffset)
                    return
                }
                request.value = data.subdata(in: request.offset..<data.count)
                peripheral.respond(to: request, withResult: .success)

            case let .attError(code, _):
                peripheral.respond(to: request, withResult: AppleGattTopologyFilter.mapAttErrorCode(code))
            }
        } catch {
            logSystem("处理读取请求 [\(short)] 异常: \(error.localizedDescription)")
            peripheral.respond(to: request, withResult: .unlikelyError)
        }
    }

    public func peripheralManager(
        _ peripheral: CBPeripheralManager,
        didReceiveWrite requests: [CBATTRequest]
    ) {
        guard !requests.isEmpty else {
            return
        }

        // CoreBluetooth contract: validate all requests and invoke respond(to: requests[0], ...) once.
        // Supports both FTMS Control Point (`0x2AD9`) and FE-C RX (`6E40FEC3-...`) writes.
        var finalResult: CBATTError.Code = .success
        for request in requests {
            if !Self.isWriteAllowed(
                for: request.characteristic.uuid.uuidString,
                activeWritableUuids: writableShortUuids
            ) {
                finalResult = .writeNotPermitted
                break
            }
        }

        peripheral.respond(to: requests[0], withResult: finalResult)
        guard finalResult == .success else {
            return
        }

        for request in requests {
            let short = rigsimShortUuid(uuid: request.characteristic.uuid.uuidString)
            let central = request.central
            knownCentrals[central.identifier] = central
            let payload = request.value ?? Data()
            do {
                let effects = try session.onWriteRequest(
                    centralId: central.identifier.uuidString,
                    charUuid: short,
                    payload: payload
                )
                flushSessionLogsOnQueue()
                executeEffectsOnQueue(effects)
            } catch {
                logSystem("处理写入请求 [\(short)] 异常: \(error.localizedDescription)")
            }
        }
        emitStateChangeOnQueue()
    }

    public func peripheralManager(
        _ peripheral: CBPeripheralManager,
        central: CBCentral,
        didSubscribeTo characteristic: CBCharacteristic
    ) {
        let short = rigsimShortUuid(uuid: characteristic.uuid.uuidString)
        knownCentrals[central.identifier] = central
        var subs = subscribedCentrals[short] ?? []
        subs.insert(central.identifier)
        subscribedCentrals[short] = subs

        do {
            try session.onSubscriptionChanged(
                centralId: central.identifier.uuidString,
                charUuid: short,
                subscribed: true
            )
            flushSessionLogsOnQueue()
        } catch {
            logSystem("记录订阅变更 [\(short)] 异常: \(error.localizedDescription)")
        }
        emitStateChangeOnQueue()
    }

    public func peripheralManager(
        _ peripheral: CBPeripheralManager,
        central: CBCentral,
        didUnsubscribeFrom characteristic: CBCharacteristic
    ) {
        let short = rigsimShortUuid(uuid: characteristic.uuid.uuidString)
        var subs = subscribedCentrals[short] ?? []
        subs.remove(central.identifier)
        if subs.isEmpty {
            subscribedCentrals.removeValue(forKey: short)
        } else {
            subscribedCentrals[short] = subs
        }
        let remaining = subs.count

        do {
            try session.onSubscriptionChanged(
                centralId: central.identifier.uuidString,
                charUuid: short,
                subscribed: false
            )
        } catch {
            logSystem("记录退订变更 [\(short)] 异常: \(error.localizedDescription)")
        }

        let pruneResult = updateQueue.pruneUnsubscribed(
            characteristicUuid: short,
            centralId: central.identifier,
            remainingSubscribersForCharacteristic: remaining,
            idOf: \.identifier
        )
        if pruneResult.removedEntries > 0 || pruneResult.prunedTargets > 0 {
            logSystem(
                "已清理退订主机（\(central.identifier.uuidString.prefix(8))）在 [\(short)] 的积压发送条目（移除=\(pruneResult.removedEntries)，剔除目标=\(pruneResult.prunedTargets)）"
            )
        }

        if pruneResult.headChanged {
            drainUpdateQueueOnQueue()
        }

        let stillSubscribedAnywhere = subscribedCentrals.values.contains { $0.contains(central.identifier) }
        if !stillSubscribedAnywhere {
            knownCentrals.removeValue(forKey: central.identifier)
            try? session.onCentralDisconnected(centralId: central.identifier.uuidString)
        }

        flushSessionLogsOnQueue()
        emitStateChangeOnQueue()
    }

    public func peripheralManagerIsReady(toUpdateSubscribers peripheral: CBPeripheralManager) {
        drainUpdateQueueOnQueue()
        emitStateChangeOnQueue()
    }
}
