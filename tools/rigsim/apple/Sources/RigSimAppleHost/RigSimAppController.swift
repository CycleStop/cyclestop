import Combine
import Foundation
import RigSimCoreSwift
#if os(iOS)
import UIKit
#endif

/// Filter mode for the collapsible protocol log viewer.
public enum ProtocolLogFilter: String, CaseIterable, Equatable, Sendable {
    case all = "全部"
    case controlOnly = "仅控制"
}

/// Shared `@MainActor` controller driving the macOS and iOS/iPadOS SwiftUI engineering consoles.
///
/// Uses `ObservableObject` + `@Published` for macOS 13+ / iOS 16+ compatibility.
/// Supports an offline mock mode (`useMockBluetooth: true`) so unit tests and previews can
/// exercise every state transition without touching the host Bluetooth radio.
@MainActor
public final class RigSimAppController: ObservableObject {
    public static let maxBufferedLogs = 300
    public static let iosBackgroundWarningText = "iOS 切后台广播仅对 iOS 主机可见，跨端联调请保持前台常亮"

    @Published public private(set) var snapshot: SimUiSnapshot
    @Published public private(set) var displayState: HostDisplayState
    @Published public private(set) var isBroadcastRequested: Bool
    @Published public private(set) var logs: [ProtocolLogEntry] = []
    @Published public var logFilter: ProtocolLogFilter = .all
    @Published public var isLogPaused: Bool = false
    @Published public var advertisingNameInput: String

    @Published public var targetCadenceRpm: Double
    @Published public var targetBasePowerWatts: Double
    @Published public var targetHeartRateBpm: Double

    #if os(iOS)
    @Published public var keepScreenAwake: Bool = true {
        didSet {
            applyIdleTimerPolicy()
        }
    }
    @Published public var dimOverlayEnabled: Bool = false
    @Published public private(set) var isInBackground: Bool = false
    #endif

    private let session: RigSimSession
    private let host: CoreBluetoothPeripheralHost?
    private let useMockBluetooth: Bool
    private var mockAdvertising: Bool = false
    private var mockSubscribedCentrals: [String: Set<UUID>] = [:]
    private var lastSeenLogSeq: UInt64 = 0

    /// Creates a live CoreBluetooth or offline mock controller.
    public init(
        config: EngineConfig = RigSimAppController.defaultConfig(),
        useMockBluetooth: Bool = false,
        autoStartAdvertising: Bool = false
    ) {
        self.useMockBluetooth = useMockBluetooth
        let createdSession = RigSimSession(config: config)
        self.session = createdSession

        let initialSnap = (try? createdSession.snapshot()) ?? RigSimAppController.fallbackSnapshot(from: config)
        self.snapshot = initialSnap
        self.isBroadcastRequested = autoStartAdvertising
        self.advertisingNameInput = initialSnap.advertisingName
        self.targetCadenceRpm = config.cadenceRpm
        self.targetBasePowerWatts = config.basePowerWatts
        self.targetHeartRateBpm = Double(config.heartRateBpm)

        if useMockBluetooth {
            self.host = nil
            self.mockAdvertising = autoStartAdvertising
            self.displayState = HostDisplayState(
                bluetoothStateText: "离线模拟模式",
                isAuthorized: true,
                isPoweredOn: true,
                isAdvertising: autoStartAdvertising,
                servicesReady: autoStartAdvertising,
                broadcastName: initialSnap.advertisingName,
                connectedCentralCount: Int(initialSnap.connectedCentralCount),
                queueDepth: 0,
                lastWarning: nil
            )
            drainOfflineLogs()
        } else {
            let liveHost = CoreBluetoothPeripheralHost(
                session: createdSession,
                onLog: { _ in }
            )
            self.host = liveHost
            self.displayState = HostDisplayState.initial(broadcastName: initialSnap.advertisingName)
            liveHost.stateDidChange = { [weak self] newSnapshot, newDisplay, newLogs in
                Task { @MainActor [weak self] in
                    self?.receiveLiveUpdate(snapshot: newSnapshot, displayState: newDisplay, newLogs: newLogs)
                }
            }
            liveHost.start(autoAdvertise: autoStartAdvertising)
        }

        #if os(iOS)
        applyIdleTimerPolicy()
        #endif
    }

    public static func defaultConfig() -> EngineConfig {
        EngineConfig(
            role: .trainerOnly,
            profile: .standard,
            advertisingName: nil,
            isPedaling: true,
            cadenceRpm: 85.0,
            basePowerWatts: 180.0,
            heartRateBpm: 135,
            batteryLevel: 95,
            includeDis: true,
            includeBas: true
        )
    }

    /// Cleanly stops advertising and releases idle-timer locks on app termination.
    public func shutdown() {
        #if os(iOS)
        UIApplication.shared.isIdleTimerDisabled = false
        #endif
        host?.stop()
    }

    // MARK: - Derived Read-Only Properties

    public var isResetUnsupportedActive: Bool {
        snapshot.activeFaults.opcodeOverrides[0x01] == 0x02
    }

    public var hasAnyActiveFault: Bool {
        let f = snapshot.activeFaults
        return f.timeout
            || f.zombieSilent
            || f.guard4NotifyOnly
            || f.responseDelayMs > 0
            || !f.opcodeOverrides.isEmpty
            || f.powerSpikeWatts != nil
            || f.hrContactLost
            || f.hr16bitFormat
            || f.hrIncludeRr
            || f.counterRolloverTest
            || f.negativePowerDriftWatts != nil
    }

    public var ergTargetWatts: Int16? {
        if case let .erg(targetWatts) = snapshot.controlMode {
            return targetWatts
        }
        return nil
    }

    public var simGradePercent: Double? {
        if case let .sim(_, gradePercent, _, _) = snapshot.controlMode {
            return gradePercent
        }
        return nil
    }

    public var resistanceLevel: Int16? {
        if case let .resistance(level) = snapshot.controlMode {
            return level
        }
        return nil
    }

    public var filteredLogs: [ProtocolLogEntry] {
        switch logFilter {
        case .all:
            return logs
        case .controlOnly:
            return logs.filter { entry in
                let short = rigsimShortUuid(uuid: entry.characteristic)
                return short != AppleBleUuid.ftmsIndoorBikeData
                    && short != AppleBleUuid.hrMeasurement
                    && short != AppleBleUuid.cpsMeasurement
                    && short != AppleBleUuid.cscMeasurement
            }
        }
    }

    // MARK: - Primary Console Actions

    public func toggleAdvertising() {
        setAdvertisingEnabled(!isBroadcastRequested)
    }

    public func setAdvertisingEnabled(_ enabled: Bool) {
        isBroadcastRequested = enabled
        if useMockBluetooth {
            mockAdvertising = enabled
            if !enabled {
                CoreBluetoothPeripheralHost.disconnectTrackedCentrals(
                    session: session,
                    knownCentralIds: [],
                    subscribedCentralsByUuid: mockSubscribedCentrals
                )
                mockSubscribedCentrals.removeAll()
            }
            refreshOfflineState()
        } else {
            host?.setAdvertisingEnabled(enabled)
        }
        #if os(iOS)
        applyIdleTimerPolicy()
        #endif
    }

    public func selectRole(_ role: DeviceRole) {
        apply(.setRole(role: role))
        advertisingNameInput = snapshot.advertisingName
    }

    public func selectScriptPreset(_ preset: ScriptPreset) {
        apply(.setScriptPreset(preset: preset))
    }

    public func loadCustomScriptJson(_ json: String) {
        apply(.loadCustomScriptJson(json: json))
    }

    public func setHrSpeedMultiplier(_ multiplier: Double) {
        let clamped = min(max(multiplier, 1.0), 20.0)
        apply(.setHrSpeedMultiplier(multiplier: clamped))
    }

    public func selectProfile(_ profile: SimProfile) {
        apply(.setProfile(profile: profile))
        advertisingNameInput = snapshot.advertisingName
    }

    public func setAdvertisingName(_ name: String) {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        apply(.setAdvertisingName(name: trimmed))
        advertisingNameInput = snapshot.advertisingName
    }

    public func setPedaling(_ enabled: Bool) {
        apply(.setPedaling(enabled: enabled))
    }

    public func togglePedaling() {
        setPedaling(!snapshot.isPedaling)
    }

    public func setCadence(_ rpm: Double) {
        let clamped = min(max(rpm, 0.0), 200.0)
        targetCadenceRpm = clamped
        apply(.setCadence(rpm: clamped))
    }

    public func setBasePower(_ watts: Double) {
        let clamped = min(max(watts, 0.0), 2000.0)
        targetBasePowerWatts = clamped
        apply(.setBasePower(watts: clamped))
    }

    public func setHeartRate(_ bpm: UInt16) {
        let clamped = min(max(bpm, 30), 240)
        targetHeartRateBpm = Double(clamped)
        apply(.setHeartRateManual(bpm: clamped))
    }

    public func setHeartRatePowerLinked(_ enabled: Bool) {
        if enabled {
            let currentSpeed = min(max(snapshot.hrSpeedMultiplier, 1.0), 20.0)
            apply(.setHeartRatePowerLinked(
                hrRest: 60.0,
                hrMax: 190.0,
                pRef: 220.0,
                speedMultiplier: currentSpeed
            ))
        } else {
            let clamped = UInt16(min(max(Int(targetHeartRateBpm.rounded()), 30), 240))
            apply(.setHeartRateManual(bpm: clamped))
        }
    }

    public func toggleTimeoutFault() {
        apply(.setFaultTimeout(enabled: !snapshot.activeFaults.timeout))
    }

    public func toggleZombieFault() {
        apply(.setFaultZombie(enabled: !snapshot.activeFaults.zombieSilent))
    }

    public func toggleGuard4Fault() {
        apply(.setFaultGuard4(enabled: !snapshot.activeFaults.guard4NotifyOnly))
    }

    public func toggleResetUnsupportedFault() {
        apply(.setFaultResetUnsupported(enabled: !isResetUnsupportedActive))
    }

    public func toggleCounterRollover() {
        apply(.setFaultCounterRollover(enabled: !snapshot.activeFaults.counterRolloverTest))
    }

    public func toggleNegativePowerDrift(watts: Int16 = -8) {
        let nextWatts: Int16? = snapshot.activeFaults.negativePowerDriftWatts == nil ? watts : nil
        apply(.setFaultNegativePowerDrift(watts: nextWatts))
    }

    public func toggleHrContactLost() {
        apply(.setFaultHrContactLost(enabled: !snapshot.activeFaults.hrContactLost))
    }

    public func toggleHr16Bit() {
        apply(.setFaultHr16Bit(enabled: !snapshot.activeFaults.hr16bitFormat))
    }

    public func toggleHrIncludeRr() {
        apply(.setFaultHrIncludeRr(enabled: !snapshot.activeFaults.hrIncludeRr))
    }

    public func emitControlLost() {
        apply(.emitControlPermissionLost)
    }

    public func triggerDrop(resumeAfterMs: UInt64? = 2000) {
        apply(.dropConnection(resumeAfterMs: resumeAfterMs))
    }

    public func clearAllFaults() {
        apply(.clearFaults)
    }

    public func clearLogs() {
        logs.removeAll()
    }

    public func exportLogsText() -> String {
        filteredLogs.map { RigSimFormatting.formatLogEntry($0) }.joined(separator: "\n")
    }

    /// Advances the simulation engine in offline mock mode (useful for deterministic tests).
    public func stepOfflineTick(dtMs: UInt32 = 250) {
        guard useMockBluetooth else { return }
        _ = try? session.onTick(dtMs: dtMs)
        refreshOfflineState()
    }

    /// Offline unit-test hook to record a subscribed central in mock Bluetooth mode.
    internal func simulateSubscribedCentralForTesting(centralId: UUID, charUuid: String) throws {
        guard useMockBluetooth else { return }
        let short = rigsimShortUuid(uuid: charUuid)
        var subs = mockSubscribedCentrals[short] ?? []
        subs.insert(centralId)
        mockSubscribedCentrals[short] = subs
        try session.onSubscriptionChanged(
            centralId: centralId.uuidString,
            charUuid: short,
            subscribed: true
        )
        refreshOfflineState()
    }

    #if os(iOS)
    /// Updates background warning visibility and screen idle-timer lock from `scenePhase`.
    public func handleScenePhaseChange(isBackground: Bool) {
        isInBackground = isBackground
        applyIdleTimerPolicy()
    }

    private func applyIdleTimerPolicy() {
        if isInBackground {
            UIApplication.shared.isIdleTimerDisabled = false
        } else {
            UIApplication.shared.isIdleTimerDisabled = keepScreenAwake
        }
    }
    #endif

    // MARK: - Internal Synchronization

    private func apply(_ command: SimCommand) {
        if useMockBluetooth {
            _ = try? session.applyCommand(command: command)
            refreshOfflineState()
        } else if let host {
            _ = try? host.applyCommand(command)
            if let snap = try? host.snapshot() {
                snapshot = snap
                displayState = host.displayState()
            }
        }
    }

    private func refreshOfflineState() {
        if let snap = try? session.snapshot() {
            snapshot = snap
            syncScriptControlledTargets(from: snap)
            displayState = HostDisplayState(
                bluetoothStateText: "离线模拟模式",
                isAuthorized: true,
                isPoweredOn: true,
                isAdvertising: mockAdvertising,
                servicesReady: mockAdvertising,
                broadcastName: snap.advertisingName,
                connectedCentralCount: Int(snap.connectedCentralCount),
                queueDepth: 0,
                lastWarning: nil
            )
        }
        drainOfflineLogs()
    }

    private func drainOfflineLogs() {
        guard let newEntries = try? session.logsSince(sinceSeq: lastSeenLogSeq), !newEntries.isEmpty else {
            return
        }
        if let last = newEntries.last {
            lastSeenLogSeq = max(lastSeenLogSeq, last.seq)
        }
        appendLogs(newEntries)
    }

    private func receiveLiveUpdate(
        snapshot newSnapshot: SimUiSnapshot,
        displayState newDisplay: HostDisplayState,
        newLogs: [ProtocolLogEntry]
    ) {
        snapshot = newSnapshot
        displayState = newDisplay
        syncScriptControlledTargets(from: newSnapshot)
        if newSnapshot.heartRatePowerLinked {
            targetHeartRateBpm = Double(newSnapshot.heartRateBpm)
        }
        if !newLogs.isEmpty {
            if let last = newLogs.last {
                lastSeenLogSeq = max(lastSeenLogSeq, last.seq)
            }
            appendLogs(newLogs)
        }
    }

    private func syncScriptControlledTargets(from snap: SimUiSnapshot) {
        guard snap.activeScript != .none else { return }
        targetCadenceRpm = min(max(snap.instantCadenceRpm, 0.0), 200.0)
        targetBasePowerWatts = min(max(Double(snap.instantPowerWatts), 0.0), 2000.0)
    }

    private func appendLogs(_ newEntries: [ProtocolLogEntry]) {
        guard !isLogPaused, !newEntries.isEmpty else { return }
        logs.append(contentsOf: newEntries)
        if logs.count > Self.maxBufferedLogs {
            logs.removeFirst(logs.count - Self.maxBufferedLogs)
        }
    }

    private static func fallbackSnapshot(from config: EngineConfig) -> SimUiSnapshot {
        SimUiSnapshot(
            role: config.role,
            profile: config.profile,
            advertisingName: config.advertisingName ?? "CS-RigSim",
            advertisingNameTruncated: false,
            controlPointIndicate: true,
            hasControl: false,
            isRunning: false,
            isPedaling: config.isPedaling,
            controlModeLabel: "FREE",
            controlMode: .freeRide,
            powerRange: SimPowerRange(minimum: 0, maximum: 2000, increment: 1),
            resistanceRange: SimResistanceRange(minimum: 0, maximum: 1000, increment: 10),
            instantPowerWatts: 0,
            instantCadenceRpm: 0,
            instantSpeedKmh: 0,
            totalDistanceMeters: 0,
            heartRateBpm: config.heartRateBpm,
            heartRatePowerLinked: false,
            batteryLevel: config.batteryLevel,
            subscribedCounts: [:],
            connectedCentralCount: 0,
            activeFaults: FaultConfig(
                timeout: false,
                zombieSilent: false,
                guard4NotifyOnly: false,
                responseDelayMs: 0,
                opcodeOverrides: [:],
                powerSpikeWatts: nil,
                hrContactLost: false,
                hr16bitFormat: false,
                hrIncludeRr: false,
                counterRolloverTest: false,
                negativePowerDriftWatts: nil
            ),
            monotonicMs: 0,
            latestLogSeq: 0,
            activeScript: .none,
            scriptName: "",
            scriptSteps: [],
            scriptStepIndex: 0,
            scriptStepTotal: 0,
            scriptStepElapsedMs: 0,
            scriptTotalElapsedMs: 0,
            scriptTotalDurationMs: 0,
            hrSpeedMultiplier: 1.0,
            cpsCrankRevs: 0,
            cscWheelRevs: 0
        )
    }
}
