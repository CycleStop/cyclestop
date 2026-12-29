import CoreBluetooth
import Darwin
import Foundation
@testable import RigSimAppleHost
import RigSimCoreSwift
import Testing

private func makeConfig(
    role: DeviceRole = .trainerOnly,
    profile: SimProfile = .standard,
    advertisingName: String? = nil,
    isPedaling: Bool = true,
    cadenceRpm: Double = 85.0,
    basePowerWatts: Double = 180.0,
    heartRateBpm: UInt16 = 135
) -> EngineConfig {
    EngineConfig(
        role: role,
        profile: profile,
        advertisingName: advertisingName,
        isPedaling: isPedaling,
        cadenceRpm: cadenceRpm,
        basePowerWatts: basePowerWatts,
        heartRateBpm: heartRateBpm,
        batteryLevel: 95,
        includeDis: true,
        includeBas: true
    )
}

private final class EffectRecorder: @unchecked Sendable {
    private let lock = NSLock()
    private var effects: [PeripheralEffect] = []

    func append(_ newEffects: [PeripheralEffect]) {
        lock.withLock { effects.append(contentsOf: newEffects) }
    }

    func containsRebuild() -> Bool {
        lock.withLock {
            effects.contains { effect in
                if case .rebuildGattAndAdvertise = effect { return true }
                return false
            }
        }
    }
}

private final class StateSnapshotRecorder: @unchecked Sendable {
    private let lock = NSLock()
    private var latestSnapshot: SimUiSnapshot?
    private var latestDisplay: HostDisplayState?

    func record(snapshot: SimUiSnapshot, display: HostDisplayState) {
        lock.withLock {
            latestSnapshot = snapshot
            latestDisplay = display
        }
    }

    func latest() -> (SimUiSnapshot?, HostDisplayState?) {
        lock.withLock { (latestSnapshot, latestDisplay) }
    }
}

private func sendRawLoopbackHttpRequest(port: UInt16, raw: Data) throws -> String {
    let fd = Darwin.socket(AF_INET, SOCK_STREAM, IPPROTO_TCP)
    guard fd >= 0 else {
        throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)
    }
    defer { Darwin.close(fd) }

    var timeout = timeval(tv_sec: 3, tv_usec: 0)
    _ = setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
    _ = setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))

    var addr = sockaddr_in()
    addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
    addr.sin_family = sa_family_t(AF_INET)
    addr.sin_port = port.bigEndian
    addr.sin_addr = in_addr(s_addr: UInt32(0x7F00_0001).bigEndian)

    let connectRes = withUnsafePointer(to: &addr) { ptr in
        ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
            Darwin.connect(fd, sockPtr, socklen_t(MemoryLayout<sockaddr_in>.size))
        }
    }
    guard connectRes == 0 else {
        throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .ECONNREFUSED)
    }

    try raw.withUnsafeBytes { rawBuffer in
        guard let base = rawBuffer.baseAddress else { return }
        var totalSent = 0
        while totalSent < raw.count {
            let sent = Darwin.send(fd, base.advanced(by: totalSent), raw.count - totalSent, 0)
            if sent <= 0 {
                throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EPIPE)
            }
            totalSent += sent
        }
    }

    // Half-close write side so truncated bodies trigger immediate EOF on the server.
    _ = Darwin.shutdown(fd, SHUT_WR)

    var response = Data()
    var buffer = [UInt8](repeating: 0, count: 4096)
    while true {
        let n = Darwin.recv(fd, &buffer, buffer.count, 0)
        if n <= 0 {
            break
        }
        response.append(buffer, count: n)
    }
    return String(decoding: response, as: UTF8.self)
}

@Suite("RigSim Apple UniFFI & Host Tests")
struct RigSimAppleHostTests {
    @Test("GATT spec generation covers TrainerOnly, HrOnly, and Composite roles")
    func gattSpecForAllRoles() throws {
        let trainer = RigSimSession(config: makeConfig(role: .trainerOnly))
        let trainerSpec = try trainer.gattSpec()
        #expect(trainerSpec.advertisedServiceUuids == ["1826"])
        #expect(trainerSpec.services.map(\.shortUuid).contains("1826"))
        #expect(!trainerSpec.services.map(\.shortUuid).contains("180D"))
        #expect(trainerSpec.services.map(\.shortUuid).contains("180A"))
        #expect(trainerSpec.services.map(\.shortUuid).contains("180F"))

        let hr = RigSimSession(config: makeConfig(role: .hrOnly, profile: .polarH10))
        let hrSpec = try hr.gattSpec()
        #expect(hrSpec.advertisedServiceUuids == ["180D"])
        #expect(hrSpec.services.map(\.shortUuid).contains("180D"))
        #expect(!hrSpec.services.map(\.shortUuid).contains("1826"))

        let composite = RigSimSession(config: makeConfig(role: .composite))
        let compositeSpec = try composite.gattSpec()
        #expect(compositeSpec.advertisedServiceUuids == ["1826", "180D"])
        #expect(compositeSpec.services.map(\.shortUuid).contains("1826"))
        #expect(compositeSpec.services.map(\.shortUuid).contains("180D"))
    }

    @Test("Apple GATT topology filter pre-skips 0x180A & 0x180F on macOS while keeping 0x180F optional on iOS")
    func appleGattTopologyFilterSkipsDisAndBasOnMacOSAndKeepsBasOptionalOnIOS() throws {
        let session = RigSimSession(config: makeConfig(role: .composite))
        let spec = try session.gattSpec()

        let macPlan = AppleGattTopologyFilter.makeRegistrationPlan(from: spec, skipDisOnMacOS: true)
        #expect(macPlan.skippedServiceUuids == ["180A", "180F"])
        #expect(!macPlan.servicesToRegister.map(\.shortUuid).contains("180A"))
        #expect(!macPlan.servicesToRegister.map(\.shortUuid).contains("180F"))
        #expect(macPlan.servicesToRegister.map(\.shortUuid).contains("1826"))
        #expect(macPlan.servicesToRegister.map(\.shortUuid).contains("180D"))
        #expect(macPlan.requiredServiceUuids == Set(["1826", "180D"]))
        #expect(!macPlan.optionalServiceUuids.contains("180F"))
        #expect(macPlan.advertisedServiceUuids == ["1826", "180D"])

        let iosPlan = AppleGattTopologyFilter.makeRegistrationPlan(from: spec, skipDisOnMacOS: false)
        #expect(iosPlan.skippedServiceUuids.isEmpty)
        #expect(iosPlan.servicesToRegister.map(\.shortUuid).contains("180F"))
        #expect(iosPlan.optionalServiceUuids.contains("180F"))
        #expect(iosPlan.requiredServiceUuids == Set(["1826", "180D"]))

        // Verify characteristic attribute mapping for 0x2AD9 (write + indicate, no manual CCCD)
        let ftmsSvc = try #require(macPlan.servicesToRegister.first(where: { $0.shortUuid == "1826" }))
        let cpChar = try #require(ftmsSvc.characteristics.first(where: { $0.shortUuid == "2AD9" }))
        let (props, perms) = AppleGattTopologyFilter.mapCharacteristicAttributes(cpChar.properties)
        #expect(props.contains(.write))
        #expect(props.contains(.indicate))
        #expect(!props.contains(.notify))
        #expect(perms == [.writeable])
    }

    @Test("Magene Strict profile enforces 0x07 StartOrResume before SetTargetPower and validates 5W steps")
    func mageneStrictEnforcesStartAndPowerSteps() throws {
        let session = RigSimSession(config: makeConfig(role: .trainerOnly, profile: .mageneStrict))
        let centralId = UUID().uuidString

        // 1. Request Control (0x00) -> 0x80 0x00 0x01 (Success)
        let reqEffects = try session.onWriteRequest(
            centralId: centralId,
            charUuid: "2AD9",
            payload: Data([0x00])
        )
        #expect(reqEffects.count == 1)
        if case let .notifyOrIndicate(charUuid, payload, isIndication, isControlCritical, targetId, _) = reqEffects[0] {
            #expect(rigsimShortUuid(uuid: charUuid) == "2AD9")
            #expect(payload == Data([0x80, 0x00, 0x01]))
            #expect(isIndication)
            #expect(isControlCritical)
            #expect(targetId == centralId)
        } else {
            Issue.record("Expected NotifyOrIndicate for RequestControl")
        }

        // 2. Set Target Power 200W (0x05, 0xC8, 0x00) BEFORE 0x07 Start -> 0x05 ControlNotPermitted
        let beforeStartEffects = try session.onWriteRequest(
            centralId: centralId,
            charUuid: "2AD9",
            payload: Data([0x05, 0xC8, 0x00])
        )
        #expect(beforeStartEffects.count == 1)
        if case let .notifyOrIndicate(_, payload, _, _, _, _) = beforeStartEffects[0] {
            #expect(payload == Data([0x80, 0x05, 0x05]))
        } else {
            Issue.record("Expected ControlNotPermitted indication before 0x07 Start")
        }

        // 3. Send 0x07 StartOrResume -> 0x80 0x07 0x01 + Status 0x04
        let startEffects = try session.onWriteRequest(
            centralId: centralId,
            charUuid: "2AD9",
            payload: Data([0x07])
        )
        #expect(startEffects.count == 2)
        if case let .notifyOrIndicate(_, payload, _, _, _, _) = startEffects[0] {
            #expect(payload == Data([0x80, 0x07, 0x01]))
        } else {
            Issue.record("Expected Success indication for 0x07 Start")
        }

        // 4. Invalid step 203W (not multiple of 5W) -> 0x03 InvalidParameter
        let invalidStepEffects = try session.onWriteRequest(
            centralId: centralId,
            charUuid: "2AD9",
            payload: Data([0x05, 0xCB, 0x00])
        )
        #expect(invalidStepEffects.count == 1)
        if case let .notifyOrIndicate(_, payload, _, _, _, _) = invalidStepEffects[0] {
            #expect(payload == Data([0x80, 0x05, 0x03]))
        } else {
            Issue.record("Expected InvalidParameter for 203W on Magene Strict")
        }

        // 5. Valid target 200W -> 0x80 0x05 0x01 + 0x2ADA TargetPowerChanged
        let validEffects = try session.onWriteRequest(
            centralId: centralId,
            charUuid: "2AD9",
            payload: Data([0x05, 0xC8, 0x00])
        )
        #expect(validEffects.count == 2)
        if case let .notifyOrIndicate(_, payload, _, _, _, _) = validEffects[0] {
            #expect(payload == Data([0x80, 0x05, 0x01]))
        } else {
            Issue.record("Expected Success indication for 200W after 0x07 Start")
        }
        if case let .notifyOrIndicate(charUuid, payload, _, _, _, _) = validEffects[1] {
            #expect(rigsimShortUuid(uuid: charUuid) == "2ADA")
            #expect(payload == Data([0x08, 0xC8, 0x00]))
        } else {
            Issue.record("Expected 0x2ADA TargetPowerChanged status notification")
        }
    }

    @Test("Switching to guard4-bad emits RebuildGattAndAdvertise and strips Indicate from 0x2AD9")
    func guard4BadDynamicRebuildEffect() throws {
        let session = RigSimSession(config: makeConfig(role: .trainerOnly, profile: .standard))
        let initialSpec = try session.gattSpec()
        let initialCp = try #require(
            initialSpec.services.first(where: { $0.shortUuid == "1826" })?
                .characteristics.first(where: { $0.shortUuid == "2AD9" })
        )
        #expect(initialCp.properties.indicate)
        #expect(!initialCp.properties.notify)

        let effects = try session.applyCliLine(line: "profile guard4-bad")
        let hasRebuild = effects.contains { effect in
            if case .rebuildGattAndAdvertise = effect { return true }
            return false
        }
        #expect(hasRebuild)

        let rebuiltSpec = try session.gattSpec()
        let rebuiltCp = try #require(
            rebuiltSpec.services.first(where: { $0.shortUuid == "1826" })?
                .characteristics.first(where: { $0.shortUuid == "2AD9" })
        )
        #expect(!rebuiltCp.properties.indicate)
        #expect(rebuiltCp.properties.notify)
    }

    @Test("rigsimSanitizeAdvertisingName truncates cleanly on UTF-8 character boundaries")
    func sanitizeAdvertisingNameUtf8Boundaries() {
        let ok = rigsimSanitizeAdvertisingName(raw: "CS-RigSim", maxBytes: 16)
        #expect(ok.name == "CS-RigSim")
        #expect(!ok.wasTruncated)
        #expect(ok.originalUtf8Bytes == 9)

        let ascii = rigsimSanitizeAdvertisingName(raw: "CycleStop-RigSim-TooLong", maxBytes: 16)
        #expect(ascii.name == "CycleStop-RigSim")
        #expect(ascii.name.utf8.count == 16)
        #expect(ascii.wasTruncated)

        // 5 CJK chars = 15 bytes <= 16; 6th would be 18 > 16
        let cjk = rigsimSanitizeAdvertisingName(raw: "智能蓝牙功率骑行台模拟器", maxBytes: 16)
        #expect(cjk.name == "智能蓝牙功")
        #expect(cjk.name.utf8.count == 15)
        #expect(cjk.wasTruncated)

        // 4-byte emoji boundary check
        let emoji = rigsimSanitizeAdvertisingName(raw: "🚴🚴🚴🚴🚴", maxBytes: 16)
        #expect(emoji.name == "🚴🚴🚴🚴")
        #expect(emoji.name.utf8.count == 16)
        #expect(emoji.wasTruncated)
    }

    @Test("BleBackpressureQueue enforces separate 64/16 caps and prunes unsubscribed head entries")
    func backpressureQueueCapsAndPruning() {
        var queue = BleBackpressureQueue<String, UUID>(maxNonCriticalDepth: 2, maxCriticalDepth: 3)
        let central1 = UUID()
        let central2 = UUID()

        #expect(!BleBackpressureQueue<String, UUID>.shouldEnqueueControlPointIndication(
            for: central1,
            subscribedCentrals: []
        ))
        #expect(BleBackpressureQueue<String, UUID>.shouldEnqueueControlPointIndication(
            for: central1,
            subscribedCentrals: [central1]
        ))

        queue.enqueue(QueuedBleUpdate(
            characteristicUuid: "2AD2",
            data: Data([1]),
            characteristic: "2AD2",
            centrals: nil,
            isControlCritical: false,
            logLabel: "ibd1"
        ))
        queue.enqueue(QueuedBleUpdate(
            characteristicUuid: "2AD9",
            data: Data([0x80, 0x00, 0x01]),
            characteristic: "2AD9",
            centrals: [central1],
            isControlCritical: true,
            logLabel: "cp1"
        ))
        queue.enqueue(QueuedBleUpdate(
            characteristicUuid: "2AD2",
            data: Data([2]),
            characteristic: "2AD2",
            centrals: nil,
            isControlCritical: false,
            logLabel: "ibd2"
        ))

        // 3rd non-critical evicts ibd1, keeping cp1 intact
        let evict = queue.enqueue(QueuedBleUpdate(
            characteristicUuid: "2AD2",
            data: Data([3]),
            characteristic: "2AD2",
            centrals: nil,
            isControlCritical: false,
            logLabel: "ibd3"
        ))
        #expect(evict.droppedOldestNonCritical?.data == Data([1]))
        #expect(evict.droppedOldestCritical == nil)
        #expect(queue.first?.characteristicUuid == "2AD9")

        // Unsubscribing central1 from 2AD9 prunes head entry and reports headChanged = true
        let prune = queue.pruneUnsubscribed(
            characteristicUuid: "00002ad9-0000-1000-8000-00805f9b34fb",
            centralId: central1,
            remainingSubscribersForCharacteristic: 0,
            idOf: { $0 }
        )
        #expect(prune.removedEntries == 1)
        #expect(prune.prunedTargets == 1)
        #expect(prune.headChanged)
        #expect(queue.first?.characteristicUuid == "2AD2")

        // Broadcast entries stay while another subscriber remains
        let keep = queue.pruneUnsubscribed(
            characteristicUuid: "2AD2",
            centralId: central2,
            remainingSubscribersForCharacteristic: 1,
            idOf: { $0 }
        )
        #expect(keep.removedEntries == 0)
        #expect(!keep.headChanged)
    }

    @Test("LocalHttpControlServer loopback /api/v1/health, /state, /cli, and /logs smoke test")
    func localHttpControlServerSmoke() async throws {
        let session = RigSimSession(config: makeConfig(role: .composite, profile: .standard))
        let recorder = EffectRecorder()

        let server = LocalHttpControlServer(
            session: session,
            port: 0,
            applyCliLineHandler: { line in
                let effects = try session.applyCliLine(line: line)
                recorder.append(effects)
                return effects
            }
        )
        let port = try server.start()
        defer { server.stop() }
        #expect(port > 0)

        let urlSession = URLSession(configuration: .ephemeral)
        defer { urlSession.invalidateAndCancel() }

        // 1. GET /api/v1/health
        let (healthData, healthResp) = try await urlSession.data(
            from: URL(string: "http://127.0.0.1:\(port)/api/v1/health")!
        )
        let healthHttp = try #require(healthResp as? HTTPURLResponse)
        #expect(healthHttp.statusCode == 200)
        let healthJson = try #require(JSONSerialization.jsonObject(with: healthData) as? [String: Any])
        #expect(healthJson["status"] as? String == "ok")
        #expect(healthJson["port"] as? Int == Int(port))

        // 2. GET /api/v1/state
        let (stateData, stateResp) = try await urlSession.data(
            from: URL(string: "http://127.0.0.1:\(port)/api/v1/state")!
        )
        let stateHttp = try #require(stateResp as? HTTPURLResponse)
        #expect(stateHttp.statusCode == 200)
        let stateJson = try #require(JSONSerialization.jsonObject(with: stateData) as? [String: Any])
        #expect(stateJson["role"] as? String == "composite")
        #expect(stateJson["profile"] as? String == "standard")

        // 3. POST /api/v1/cli with JSON payload -> profile guard4-bad
        var cliReq = URLRequest(url: URL(string: "http://127.0.0.1:\(port)/api/v1/cli")!)
        cliReq.httpMethod = "POST"
        cliReq.setValue("application/json", forHTTPHeaderField: "Content-Type")
        cliReq.httpBody = Data("{\"line\":\"profile guard4-bad\"}".utf8)
        let (cliData, cliResp) = try await urlSession.data(for: cliReq)
        let cliHttp = try #require(cliResp as? HTTPURLResponse)
        #expect(cliHttp.statusCode == 200)
        let cliJson = try #require(JSONSerialization.jsonObject(with: cliData) as? [String: Any])
        #expect(cliJson["ok"] as? Bool == true)
        #expect((cliJson["effects_count"] as? Int ?? 0) >= 1)
        let updatedState = try #require(cliJson["state"] as? [String: Any])
        #expect(updatedState["profile"] as? String == "guard4-bad")
        #expect(updatedState["control_point_indicate"] as? Bool == false)

        #expect(recorder.containsRebuild())

        // 4. POST /api/v1/cli invalid command -> 400
        var badReq = URLRequest(url: URL(string: "http://127.0.0.1:\(port)/api/v1/cli")!)
        badReq.httpMethod = "POST"
        badReq.setValue("application/json", forHTTPHeaderField: "Content-Type")
        badReq.httpBody = Data("{\"line\":\"nonexistent-command\"}".utf8)
        let (_, badResp) = try await urlSession.data(for: badReq)
        let badHttp = try #require(badResp as? HTTPURLResponse)
        #expect(badHttp.statusCode == 400)

        // 5. GET /api/v1/logs?since=0
        let (logsData, logsResp) = try await urlSession.data(
            from: URL(string: "http://127.0.0.1:\(port)/api/v1/logs?since=0")!
        )
        let logsHttp = try #require(logsResp as? HTTPURLResponse)
        #expect(logsHttp.statusCode == 200)
        let logsArray = try #require(JSONSerialization.jsonObject(with: logsData) as? [[String: Any]])
        #expect(logsArray.count >= 2)
    }

    @Test("Session read requests, 250ms tick telemetry, and drop resume effect work end-to-end")
    func readTickAndDropEffects() throws {
        let session = RigSimSession(config: makeConfig(role: .composite, profile: .standard))
        let centralId = UUID().uuidString

        // Read 0x2ACC FTMS Feature (8 bytes)
        let featureRead = try session.onReadRequest(charUuid: "2ACC")
        if case let .value(data) = featureRead {
            #expect(data == Data([0x86, 0x40, 0x00, 0x00, 0x0C, 0x20, 0x00, 0x00]))
        } else {
            Issue.record("Expected 8-byte FTMS Feature payload")
        }

        // Read non-readable 0x2AD9 -> ATT readNotPermitted (0x02)
        let cpRead = try session.onReadRequest(charUuid: "2AD9")
        if case let .attError(code, _) = cpRead {
            #expect(AppleGattTopologyFilter.mapAttErrorCode(code) == .readNotPermitted)
        } else {
            Issue.record("Expected ATT error when reading 0x2AD9")
        }

        // Subscribe to 2AD2 and 2A37; 4 ticks of 250ms produce 4x IBD + 1x HR
        try session.onSubscriptionChanged(centralId: centralId, charUuid: "2AD2", subscribed: true)
        try session.onSubscriptionChanged(centralId: centralId, charUuid: "2A37", subscribed: true)
        var ibdCount = 0
        var hrCount = 0
        for _ in 0..<4 {
            let tickEffects = try session.onTick(dtMs: 250)
            for effect in tickEffects {
                if case let .notifyOrIndicate(charUuid, _, isIndication, isControlCritical, _, _) = effect {
                    #expect(!isIndication)
                    #expect(!isControlCritical)
                    let short = rigsimShortUuid(uuid: charUuid)
                    if short == "2AD2" { ibdCount += 1 }
                    if short == "2A37" { hrCount += 1 }
                }
            }
        }
        #expect(ibdCount == 4)
        #expect(hrCount == 1)

        // drop 1500 emits DisconnectAll with resumeAfterMs = 1500
        let dropEffects = try session.applyCliLine(line: "drop 1500")
        #expect(dropEffects.count == 1)
        if case let .disconnectAll(_, resumeAfterMs) = dropEffects[0] {
            #expect(resumeAfterMs == 1500)
        } else {
            Issue.record("Expected DisconnectAll effect with resumeAfterMs=1500")
        }
    }

    @Test("RigSimAppController offline transitions: advertising, roles, profiles, sliders, and power-linked HR")
    @MainActor
    func appControllerOfflineRoleProfileAndRiderTransitions() {
        let controller = RigSimAppController(
            config: makeConfig(role: .trainerOnly, profile: .standard),
            useMockBluetooth: true,
            autoStartAdvertising: false
        )

        #expect(!controller.displayState.isAdvertising)
        #expect(!controller.isBroadcastRequested)
        #expect(controller.snapshot.role == .trainerOnly)
        #expect(controller.snapshot.profile == .standard)

        // Toggle broadcast on and off
        controller.toggleAdvertising()
        #expect(controller.displayState.isAdvertising)
        #expect(controller.isBroadcastRequested)
        controller.toggleAdvertising()
        #expect(!controller.displayState.isAdvertising)
        #expect(!controller.isBroadcastRequested)

        // Role switching
        controller.selectRole(.hrOnly)
        #expect(controller.snapshot.role == .hrOnly)
        controller.selectRole(.composite)
        #expect(controller.snapshot.role == .composite)
        controller.selectRole(.trainerOnly)
        #expect(controller.snapshot.role == .trainerOnly)

        // Profile switching
        controller.selectProfile(.mageneStrict)
        #expect(controller.snapshot.profile == .mageneStrict)
        #expect(controller.snapshot.powerRange == SimPowerRange(minimum: 50, maximum: 1500, increment: 5))
        #expect(controller.snapshot.advertisingName == "Magene-T300Sim")

        controller.selectProfile(.polarH10)
        #expect(controller.snapshot.profile == .polarH10)
        #expect(controller.snapshot.role == .hrOnly)

        controller.selectProfile(.standard)
        #expect(controller.snapshot.profile == .standard)
        #expect(controller.snapshot.role == .trainerOnly)

        // Advertising name and rider controls
        controller.setAdvertisingName("RigSim-Lab")
        #expect(controller.snapshot.advertisingName == "RigSim-Lab")
        #expect(controller.displayState.broadcastName == "RigSim-Lab")

        controller.setCadence(102)
        controller.setBasePower(265)
        controller.setHeartRate(158)
        #expect(controller.targetCadenceRpm == 102)
        #expect(controller.targetBasePowerWatts == 265)
        #expect(controller.snapshot.heartRateBpm == 158)
        #expect(!controller.snapshot.heartRatePowerLinked)

        // Power-linked HR toggle
        controller.setHeartRatePowerLinked(true)
        #expect(controller.snapshot.heartRatePowerLinked)
        controller.setHeartRatePowerLinked(false)
        #expect(!controller.snapshot.heartRatePowerLinked)

        // Stop & resume pedaling
        controller.setPedaling(false)
        #expect(!controller.snapshot.isPedaling)
        controller.setPedaling(true)
        #expect(controller.snapshot.isPedaling)
    }

    @Test("RigSimAppController offline fault toggles, log filtering, pause, and export text")
    @MainActor
    func appControllerOfflineFaultsAndLogs() {
        let controller = RigSimAppController(
            config: makeConfig(role: .composite, profile: .standard),
            useMockBluetooth: true,
            autoStartAdvertising: true
        )

        #expect(!controller.hasAnyActiveFault)

        controller.toggleTimeoutFault()
        #expect(controller.snapshot.activeFaults.timeout)
        #expect(controller.hasAnyActiveFault)

        controller.toggleZombieFault()
        #expect(controller.snapshot.activeFaults.zombieSilent)

        controller.toggleGuard4Fault()
        #expect(controller.snapshot.activeFaults.guard4NotifyOnly)
        #expect(!controller.snapshot.controlPointIndicate)

        controller.toggleResetUnsupportedFault()
        #expect(controller.isResetUnsupportedActive)

        controller.emitControlLost()
        controller.triggerDrop(resumeAfterMs: 1500)

        controller.clearAllFaults()
        #expect(!controller.hasAnyActiveFault)
        #expect(!controller.snapshot.activeFaults.timeout)
        #expect(!controller.snapshot.activeFaults.zombieSilent)
        #expect(!controller.snapshot.activeFaults.guard4NotifyOnly)
        #expect(!controller.isResetUnsupportedActive)
        #expect(controller.snapshot.controlPointIndicate)

        // Verify logs captured and export works across both filter modes
        #expect(!controller.logs.isEmpty)
        controller.logFilter = .all
        let allExport = controller.exportLogsText()
        #expect(!allExport.isEmpty)

        controller.logFilter = .controlOnly
        let controlOnlyEntries = controller.filteredLogs
        #expect(controlOnlyEntries.allSatisfy {
            let short = rigsimShortUuid(uuid: $0.characteristic)
            return short != AppleBleUuid.ftmsIndoorBikeData && short != AppleBleUuid.hrMeasurement
        })
        let controlExport = controller.exportLogsText()
        #expect(!controlExport.isEmpty)

        // Pause prevents new logs from appending
        let countBeforePause = controller.logs.count
        controller.isLogPaused = true
        controller.toggleTimeoutFault()
        #expect(controller.logs.count == countBeforePause)

        controller.isLogPaused = false
        controller.clearLogs()
        #expect(controller.logs.isEmpty)
        #expect(controller.exportLogsText().isEmpty)
    }

    @Test("GATT spec and AppleGattTopologyFilter cover CPS (0x1818), CSC (0x1816), and FE-C (6E40FEC1)")
    func gattSpecAndFilterForCpsCscAndFecRoles() throws {
        // 1. PowerMeterOnly (CPS 0x1818 / 0x2A63 / 0x2A65)
        let cpsSession = RigSimSession(config: makeConfig(role: .powerMeterOnly))
        let cpsSpec = try cpsSession.gattSpec()
        #expect(cpsSpec.advertisedServiceUuids == [AppleBleUuid.cpsService])
        let cpsPlan = AppleGattTopologyFilter.makeRegistrationPlan(from: cpsSpec, skipDisOnMacOS: true)
        #expect(cpsPlan.skippedServiceUuids == ["180A", "180F"])
        #expect(cpsPlan.requiredServiceUuids == Set([AppleBleUuid.cpsService]))
        #expect(cpsPlan.advertisedServiceUuids == [AppleBleUuid.cpsService])
        #expect(CBUUID(string: cpsPlan.advertisedServiceUuids[0]).uuidString == "1818")
        #expect(AppleGattTopologyFilter.subscribableCharacteristicUuids(in: cpsPlan) == Set([AppleBleUuid.cpsMeasurement]))
        #expect(AppleGattTopologyFilter.writableCharacteristicUuids(in: cpsPlan).isEmpty)

        // 2. CscOnly (CSC 0x1816 / 0x2A5B / 0x2A5C)
        let cscSession = RigSimSession(config: makeConfig(role: .cscOnly))
        let cscSpec = try cscSession.gattSpec()
        #expect(cscSpec.advertisedServiceUuids == [AppleBleUuid.cscService])
        let cscPlan = AppleGattTopologyFilter.makeRegistrationPlan(from: cscSpec, skipDisOnMacOS: true)
        #expect(cscPlan.skippedServiceUuids == ["180A", "180F"])
        #expect(cscPlan.requiredServiceUuids == Set([AppleBleUuid.cscService]))
        #expect(cscPlan.advertisedServiceUuids == [AppleBleUuid.cscService])
        #expect(CBUUID(string: cscPlan.advertisedServiceUuids[0]).uuidString == "1816")
        #expect(AppleGattTopologyFilter.subscribableCharacteristicUuids(in: cscPlan) == Set([AppleBleUuid.cscMeasurement]))
        #expect(AppleGattTopologyFilter.writableCharacteristicUuids(in: cscPlan).isEmpty)

        // 3. FecTrainerOnly (128-bit FE-C 6E40FEC1 / TX 6E40FEC2 / RX 6E40FEC3)
        let fecSession = RigSimSession(config: makeConfig(role: .fecTrainerOnly))
        let fecSpec = try fecSession.gattSpec()
        #expect(fecSpec.advertisedServiceUuids == [AppleBleUuid.fecService])
        let fecPlan = AppleGattTopologyFilter.makeRegistrationPlan(from: fecSpec, skipDisOnMacOS: true)
        #expect(fecPlan.skippedServiceUuids == ["180A", "180F"])
        #expect(fecPlan.requiredServiceUuids == Set([AppleBleUuid.fecService]))
        #expect(fecPlan.advertisedServiceUuids == [AppleBleUuid.fecService])
        #expect(CBUUID(string: fecPlan.advertisedServiceUuids[0]).uuidString == AppleBleUuid.fecService)
        #expect(AppleGattTopologyFilter.subscribableCharacteristicUuids(in: fecPlan) == Set([AppleBleUuid.fecTx]))
        #expect(AppleGattTopologyFilter.writableCharacteristicUuids(in: fecPlan) == Set([AppleBleUuid.fecRx]))

        let fecSvc = try #require(fecPlan.servicesToRegister.first(where: { $0.shortUuid == AppleBleUuid.fecService }))
        let fecTxChar = try #require(fecSvc.characteristics.first(where: { $0.shortUuid == AppleBleUuid.fecTx }))
        let fecRxChar = try #require(fecSvc.characteristics.first(where: { $0.shortUuid == AppleBleUuid.fecRx }))
        let (txProps, txPerms) = AppleGattTopologyFilter.mapCharacteristicAttributes(fecTxChar.properties)
        #expect(txProps == [.notify])
        #expect(txPerms.isEmpty)
        let (rxProps, rxPerms) = AppleGattTopologyFilter.mapCharacteristicAttributes(fecRxChar.properties)
        #expect(rxProps.contains(.write))
        #expect(rxProps.contains(.writeWithoutResponse))
        #expect(rxPerms == [.writeable])

        // 4. Role parsing & formatting cover all 6 roles
        #expect(RigSimFormatting.parseRole("trainer") == .trainerOnly)
        #expect(RigSimFormatting.parseRole("hr") == .hrOnly)
        #expect(RigSimFormatting.parseRole("cps") == .powerMeterOnly)
        #expect(RigSimFormatting.parseRole("csc") == .cscOnly)
        #expect(RigSimFormatting.parseRole("fec") == .fecTrainerOnly)
        #expect(RigSimFormatting.parseRole("composite") == .composite)
        #expect(RigSimFormatting.formatRole(.powerMeterOnly) == "cps")
        #expect(RigSimFormatting.formatRole(.cscOnly) == "csc")
        #expect(RigSimFormatting.formatRole(.fecTrainerOnly) == "fec")
    }

    @Test("didReceiveWrite allowlist accepts 0x2AD9 and 6E40FEC3 while rejecting read/notify-only UUIDs")
    func didReceiveWriteAllowlistAndFecCpsCscSubscriptions() throws {
        let fecSession = RigSimSession(config: makeConfig(role: .fecTrainerOnly))
        let fecPlan = AppleGattTopologyFilter.makeRegistrationPlan(from: try fecSession.gattSpec(), skipDisOnMacOS: true)
        let fecWritable = AppleGattTopologyFilter.writableCharacteristicUuids(in: fecPlan)

        // Default allowlist accepts both FTMS 0x2AD9 and FE-C RX 6E40FEC3 (any casing / 128-bit form)
        #expect(CoreBluetoothPeripheralHost.isWriteAllowed(for: "2AD9"))
        #expect(CoreBluetoothPeripheralHost.isWriteAllowed(for: "00002ad9-0000-1000-8000-00805f9b34fb"))
        #expect(CoreBluetoothPeripheralHost.isWriteAllowed(for: "6e40fec3-b5a3-f393-e0a9-e50e24dcca9e"))
        #expect(CoreBluetoothPeripheralHost.isWriteAllowed(for: AppleBleUuid.fecRx))
        #expect(!CoreBluetoothPeripheralHost.isWriteAllowed(for: AppleBleUuid.fecTx))
        #expect(!CoreBluetoothPeripheralHost.isWriteAllowed(for: AppleBleUuid.cpsMeasurement))
        #expect(!CoreBluetoothPeripheralHost.isWriteAllowed(for: AppleBleUuid.cscMeasurement))

        // Active FE-C plan allowlist specifically accepts 6E40FEC3 and rejects 2AD9
        #expect(CoreBluetoothPeripheralHost.isWriteAllowed(for: "6e40fec3-b5a3-f393-e0a9-e50e24dcca9e", activeWritableUuids: fecWritable))
        #expect(!CoreBluetoothPeripheralHost.isWriteAllowed(for: "2AD9", activeWritableUuids: fecWritable))

        // Verify FE-C RX write (Page 0x31 Target Power = 200W) and FE-C TX subscription notifications
        let centralId = UUID().uuidString
        try fecSession.onSubscriptionChanged(centralId: centralId, charUuid: AppleBleUuid.fecTx, subscribed: true)
        var page49: [UInt8] = [0xA4, 0x09, 0x4F, 0x05, 0x31, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0x20, 0x03]
        let checksum = page49.reduce(UInt8(0), ^)
        page49.append(checksum)
        let fecWriteEffects = try fecSession.onWriteRequest(
            centralId: centralId,
            charUuid: AppleBleUuid.fecRx,
            payload: Data(page49)
        )
        #expect(fecWriteEffects.contains { effect in
            if case let .notifyOrIndicate(charUuid, _, _, _, _, _) = effect {
                return rigsimShortUuid(uuid: charUuid) == AppleBleUuid.fecTx
            }
            return false
        })
        let fecSnap = try fecSession.snapshot()
        #expect(fecSnap.controlMode == .erg(targetWatts: 200))

        let fecTickEffects = try fecSession.onTick(dtMs: 250)
        #expect(fecTickEffects.contains { effect in
            if case let .notifyOrIndicate(charUuid, _, _, _, _, _) = effect {
                return rigsimShortUuid(uuid: charUuid) == AppleBleUuid.fecTx
            }
            return false
        })

        // Verify CPS 2A63 & CSC 2A5B subscriptions emit 1Hz notifications across 4x250ms ticks
        let cpsSession = RigSimSession(config: makeConfig(role: .powerMeterOnly))
        try cpsSession.onSubscriptionChanged(centralId: centralId, charUuid: AppleBleUuid.cpsMeasurement, subscribed: true)
        var sawCps = false
        for _ in 0..<4 {
            let effects = try cpsSession.onTick(dtMs: 250)
            if effects.contains(where: { effect in
                if case let .notifyOrIndicate(charUuid, _, _, _, _, _) = effect {
                    return rigsimShortUuid(uuid: charUuid) == AppleBleUuid.cpsMeasurement
                }
                return false
            }) {
                sawCps = true
            }
        }
        #expect(sawCps)

        let cscSession = RigSimSession(config: makeConfig(role: .cscOnly))
        try cscSession.onSubscriptionChanged(centralId: centralId, charUuid: AppleBleUuid.cscMeasurement, subscribed: true)
        var sawCsc = false
        for _ in 0..<4 {
            let effects = try cscSession.onTick(dtMs: 250)
            if effects.contains(where: { effect in
                if case let .notifyOrIndicate(charUuid, _, _, _, _, _) = effect {
                    return rigsimShortUuid(uuid: charUuid) == AppleBleUuid.cscMeasurement
                }
                return false
            }) {
                sawCsc = true
            }
        }
        #expect(sawCsc)
    }

    @Test("RigSimAppController offline M2 actions: 6 roles, ScriptPreset, hrSpeedMultiplier, rollover, and neg-drift")
    @MainActor
    func appControllerOfflineM2Actions() {
        let controller = RigSimAppController(
            config: makeConfig(role: .trainerOnly, profile: .standard),
            useMockBluetooth: true,
            autoStartAdvertising: true
        )

        // All 6 roles switch cleanly
        for role in [
            DeviceRole.powerMeterOnly,
            DeviceRole.cscOnly,
            DeviceRole.fecTrainerOnly,
            DeviceRole.hrOnly,
            DeviceRole.composite,
            DeviceRole.trainerOnly,
        ] {
            controller.selectRole(role)
            #expect(controller.snapshot.role == role)
        }

        // ScriptPreset transitions & offline ticking with rich script timeline fields
        #expect(controller.snapshot.activeScript == .none)
        #expect(controller.snapshot.scriptSteps.isEmpty)
        #expect(controller.snapshot.scriptTotalDurationMs == 0)

        controller.selectScriptPreset(.rampStep)
        #expect(controller.snapshot.activeScript == .rampStep)
        #expect(!controller.snapshot.scriptName.isEmpty)
        #expect(!controller.snapshot.scriptSteps.isEmpty)
        #expect(controller.snapshot.scriptStepTotal == UInt32(controller.snapshot.scriptSteps.count))
        let expectedRampTotalMs = controller.snapshot.scriptSteps.reduce(UInt32(0)) { $0 + $1.durationMs }
        #expect(controller.snapshot.scriptTotalDurationMs == expectedRampTotalMs)
        #expect(controller.snapshot.scriptTotalDurationMs > 0)
        #expect(controller.snapshot.scriptStepElapsedMs == 0)
        #expect(controller.snapshot.scriptTotalElapsedMs == 0)

        controller.stepOfflineTick(dtMs: 250)
        #expect(controller.snapshot.scriptStepElapsedMs == 250)
        #expect(controller.snapshot.scriptTotalElapsedMs == 250)
        controller.stepOfflineTick(dtMs: 750)
        #expect(controller.snapshot.scriptStepElapsedMs == 1000)
        #expect(controller.snapshot.scriptTotalElapsedMs == 1000)

        controller.selectScriptPreset(.sprintIntervals)
        #expect(controller.snapshot.activeScript == .sprintIntervals)
        #expect(!controller.snapshot.scriptName.isEmpty)
        #expect(!controller.snapshot.scriptSteps.isEmpty)
        #expect(controller.snapshot.scriptStepTotal == UInt32(controller.snapshot.scriptSteps.count))
        #expect(controller.snapshot.scriptTotalDurationMs > 0)

        controller.selectScriptPreset(.coastPauseResume)
        #expect(controller.snapshot.activeScript == .coastPauseResume)
        #expect(!controller.snapshot.scriptName.isEmpty)
        #expect(controller.snapshot.scriptSteps.contains(where: { !$0.isPedaling }))
        #expect(controller.snapshot.scriptStepTotal > 0)

        controller.selectScriptPreset(.none)
        #expect(controller.snapshot.activeScript == .none)
        #expect(controller.snapshot.scriptSteps.isEmpty)
        #expect(controller.snapshot.scriptStepTotal == 0)
        #expect(controller.snapshot.scriptTotalDurationMs == 0)
        #expect(controller.snapshot.scriptStepElapsedMs == 0)

        // HR speed multiplier (1x / 5x / 10x)
        controller.setHeartRatePowerLinked(true)
        #expect(controller.snapshot.heartRatePowerLinked)
        controller.setHrSpeedMultiplier(5.0)
        #expect(abs(controller.snapshot.hrSpeedMultiplier - 5.0) < 0.01)
        controller.setHrSpeedMultiplier(10.0)
        #expect(abs(controller.snapshot.hrSpeedMultiplier - 10.0) < 0.01)
        controller.setHrSpeedMultiplier(1.0)
        #expect(abs(controller.snapshot.hrSpeedMultiplier - 1.0) < 0.01)

        // M2 Fault switches: counterRollover, negativePowerDrift, HR contact/16bit/RR
        controller.selectRole(.powerMeterOnly)
        controller.toggleCounterRollover()
        #expect(controller.snapshot.activeFaults.counterRolloverTest)
        #expect(controller.snapshot.cpsCrankRevs >= 65500)
        #expect(controller.hasAnyActiveFault)

        controller.toggleNegativePowerDrift()
        #expect(controller.snapshot.activeFaults.negativePowerDriftWatts == -8)
        controller.toggleNegativePowerDrift()
        #expect(controller.snapshot.activeFaults.negativePowerDriftWatts == nil)

        controller.toggleHrContactLost()
        #expect(controller.snapshot.activeFaults.hrContactLost)
        controller.toggleHr16Bit()
        #expect(controller.snapshot.activeFaults.hr16bitFormat)
        controller.toggleHrIncludeRr()
        #expect(controller.snapshot.activeFaults.hrIncludeRr)

        controller.clearAllFaults()
        #expect(!controller.hasAnyActiveFault)
        #expect(!controller.snapshot.activeFaults.counterRolloverTest)
        #expect(controller.snapshot.activeFaults.negativePowerDriftWatts == nil)
        #expect(!controller.snapshot.activeFaults.hrContactLost)
        #expect(!controller.snapshot.activeFaults.hr16bitFormat)
        #expect(!controller.snapshot.activeFaults.hrIncludeRr)
    }

    @Test("LocalHttpControlServer rejects invalid Content-Length & truncated bodies with 400 and supports ?since_seq=")
    func localHttpControlServerStrictContentLengthAndSinceSeq() async throws {
        let session = RigSimSession(config: makeConfig(role: .trainerOnly, profile: .standard))
        let server = LocalHttpControlServer(session: session, port: 0)
        let port = try server.start()
        defer { server.stop() }

        // 1. Non-numeric Content-Length ("abc") -> 400 Bad Request
        let invalidLengthStr = "POST /api/v1/cli HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: abc\r\n\r\n{\"line\":\"cadence 90\"}"
        let invalidLengthRaw = Data(invalidLengthStr.utf8)
        let invalidLengthResp = try sendRawLoopbackHttpRequest(port: port, raw: invalidLengthRaw)
        #expect(invalidLengthResp.hasPrefix("HTTP/1.1 400 Bad Request"))

        // 2. Negative Content-Length ("-5") -> 400 Bad Request
        let negativeLengthStr = "POST /api/v1/cli HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: -5\r\n\r\n"
        let negativeLengthRaw = Data(negativeLengthStr.utf8)
        let negativeLengthResp = try sendRawLoopbackHttpRequest(port: port, raw: negativeLengthRaw)
        #expect(negativeLengthResp.hasPrefix("HTTP/1.1 400 Bad Request"))

        // 3. Truncated body (EOF before Content-Length bytes received) -> 400 Bad Request
        let truncatedStr = "POST /api/v1/cli HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: 40\r\n\r\n{\"lin"
        let truncatedRaw = Data(truncatedStr.utf8)
        let truncatedResp = try sendRawLoopbackHttpRequest(port: port, raw: truncatedRaw)
        #expect(truncatedResp.hasPrefix("HTTP/1.1 400 Bad Request"))

        // 4. GET /api/v1/logs supports ?since_seq=<N> (as well as ?since=<N>)
        let urlSession = URLSession(configuration: .ephemeral)
        defer { urlSession.invalidateAndCancel() }

        _ = try session.applyCliLine(line: "cadence 95")
        _ = try session.applyCliLine(line: "power 210")

        let (allLogsData, allLogsResp) = try await urlSession.data(
            from: URL(string: "http://127.0.0.1:\(port)/api/v1/logs?since_seq=0")!
        )
        let allLogsHttp = try #require(allLogsResp as? HTTPURLResponse)
        #expect(allLogsHttp.statusCode == 200)
        let allLogs = try #require(JSONSerialization.jsonObject(with: allLogsData) as? [[String: Any]])
        #expect(allLogs.count >= 2)

        let firstSeq = try #require(allLogs.first?["seq"] as? Int)
        let (filteredData, filteredResp) = try await urlSession.data(
            from: URL(string: "http://127.0.0.1:\(port)/api/v1/logs?since_seq=\(firstSeq)")!
        )
        let filteredHttp = try #require(filteredResp as? HTTPURLResponse)
        #expect(filteredHttp.statusCode == 200)
        let filteredLogs = try #require(JSONSerialization.jsonObject(with: filteredData) as? [[String: Any]])
        #expect(!filteredLogs.isEmpty)
        #expect(filteredLogs.allSatisfy { ($0["seq"] as? Int ?? 0) > firstSeq })

        let (_, badSinceSeqResp) = try await urlSession.data(
            from: URL(string: "http://127.0.0.1:\(port)/api/v1/logs?since_seq=notanumber")!
        )
        let badSinceSeqHttp = try #require(badSinceSeqResp as? HTTPURLResponse)
        #expect(badSinceSeqHttp.statusCode == 400)
    }

    @Test("CoreBluetoothPeripheralHost & RigSimAppController clear connectedCentralCount on broadcast stop")
    @MainActor
    func hostAndControllerDisconnectCleanupOnBroadcastStop() throws {
        // 1. Pure helper disconnects all tracked centrals from both knownCentrals and subscribedCentralsByUuid
        let helperSession = RigSimSession(config: makeConfig(role: .composite, profile: .standard))
        let centralA = UUID()
        let centralB = UUID()
        let centralC = UUID()
        try helperSession.onSubscriptionChanged(centralId: centralA.uuidString, charUuid: "2AD2", subscribed: true)
        try helperSession.onSubscriptionChanged(centralId: centralB.uuidString, charUuid: "2A37", subscribed: true)
        _ = try helperSession.onWriteRequest(centralId: centralC.uuidString, charUuid: "2AD9", payload: Data([0x00]))
        #expect(try helperSession.snapshot().connectedCentralCount == 3)
        #expect(try helperSession.snapshot().hasControl)

        let disconnected = CoreBluetoothPeripheralHost.disconnectTrackedCentrals(
            session: helperSession,
            knownCentralIds: [centralA, centralC],
            subscribedCentralsByUuid: ["2AD2": [centralA], "2A37": [centralB]]
        )
        #expect(Set(disconnected) == Set([centralA.uuidString, centralB.uuidString, centralC.uuidString]))
        #expect(try helperSession.snapshot().connectedCentralCount == 0)
        #expect(try !helperSession.snapshot().hasControl)

        // 2. CoreBluetoothPeripheralHost setAdvertisingEnabled(false) and stop() clear centrals and publish state
        let hostSession = RigSimSession(config: makeConfig(role: .trainerOnly, profile: .standard))
        let recorder = StateSnapshotRecorder()
        let host = CoreBluetoothPeripheralHost(
            session: hostSession,
            onLog: { _ in },
            stateDidChange: { snap, display, _ in
                recorder.record(snapshot: snap, display: display)
            }
        )

        let c1 = UUID()
        try host.simulateSubscribedCentralForTesting(centralId: c1, charUuid: "2AD2")
        #expect(try host.snapshot().connectedCentralCount == 1)
        #expect(host.displayState().connectedCentralCount == 1)

        host.setAdvertisingEnabled(false)
        let displayAfterDisable = host.displayState()
        #expect(displayAfterDisable.connectedCentralCount == 0)
        #expect(try host.snapshot().connectedCentralCount == 0)
        #expect(recorder.latest().0?.connectedCentralCount == 0)
        #expect(recorder.latest().1?.connectedCentralCount == 0)

        let c2 = UUID()
        try host.simulateSubscribedCentralForTesting(centralId: c2, charUuid: "2AD2")
        #expect(try host.snapshot().connectedCentralCount == 1)

        host.stop()
        let displayAfterStop = host.displayState()
        #expect(displayAfterStop.connectedCentralCount == 0)
        #expect(try host.snapshot().connectedCentralCount == 0)
        #expect(recorder.latest().0?.connectedCentralCount == 0)
        #expect(recorder.latest().1?.connectedCentralCount == 0)

        // 3. RigSimAppController offline broadcast stop clears connectedCentralCount
        let controller = RigSimAppController(
            config: makeConfig(role: .trainerOnly, profile: .standard),
            useMockBluetooth: true,
            autoStartAdvertising: true
        )
        let c3 = UUID()
        try controller.simulateSubscribedCentralForTesting(centralId: c3, charUuid: "2AD2")
        #expect(controller.snapshot.connectedCentralCount == 1)
        #expect(controller.displayState.connectedCentralCount == 1)

        controller.setAdvertisingEnabled(false)
        #expect(controller.snapshot.connectedCentralCount == 0)
        #expect(controller.displayState.connectedCentralCount == 0)
    }
}
