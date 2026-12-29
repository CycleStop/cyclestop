#if DEBUG
import Foundation

/// Debug-only in-process byte-level FTMS (`0x1826`) + Heart Rate (`0x180D`) virtual BLE peripheral.
/// Compiled strictly under `#if DEBUG` so Release builds contain zero simulation code.
/// Speaks authentic binary FTMS Indoor Bike Data (`0x2AD2`), Control Point (`0x2AD9` with `canIndicate: true`),
/// and Heart Rate Measurement (`0x2A37`) straight into Rust `CycleKitMobileSession`.
final class VirtualFtmsBleEmulator: @unchecked Sendable {
    static let trainerDeviceId = "F7:00:00:00:00:01"
    static let hrDeviceId = "F7:00:00:00:00:02"
    static let trainerName = "CycleStop Virtual FTMS Trainer"
    static let hrName = "CycleStop Virtual HR"

    private static let ftmsService = "00001826-0000-1000-8000-00805f9b34fb"
    private static let hrService = "0000180d-0000-1000-8000-00805f9b34fb"
    private static let disService = "0000180a-0000-1000-8000-00805f9b34fb"

    private static let charFtmsFeature = "00002acc-0000-1000-8000-00805f9b34fb"
    private static let charIndoorBikeData = "00002ad2-0000-1000-8000-00805f9b34fb"
    private static let charFtmsPowerRange = "00002ad8-0000-1000-8000-00805f9b34fb"
    private static let charFtmsControlPoint = "00002ad9-0000-1000-8000-00805f9b34fb"
    private static let charFtmsStatus = "00002ada-0000-1000-8000-00805f9b34fb"
    private static let charHrMeasurement = "00002a37-0000-1000-8000-00805f9b34fb"
    private static let charDisManufacturer = "00002a29-0000-1000-8000-00805f9b34fb"
    private static let charDisModel = "00002a24-0000-1000-8000-00805f9b34fb"
    private static let charDisFirmware = "00002a26-0000-1000-8000-00805f9b34fb"

    private let queue = DispatchQueue(label: "cn.cyclestop.cyclekit.virtual-ftms", qos: .userInitiated)
    private weak var session: CycleKitMobileSessionProtocol?

    private var trainerConnected = false
    private var hrConnected = false
    private var hasControl = false
    private var subscribedTrainer: Set<String> = []
    private var subscribedHr: Set<String> = []

    // Closed-loop rider physics
    private var controlMode: String = "FREE"
    private var ergTargetWatts: Double = 215.0
    private var simGradePercent: Double = 0.0
    private var currentPowerW: Double = 215.0
    private var currentCadenceRpm: Double = 88.0
    private var currentSpeedMps: Double = 9.2
    private var totalDistanceM: Double = 0.0
    private var currentHrBpm: Double = 142.0
    private var tickCount: Int = 0
    private var pedaling: Bool = true

    private var ftmsTimer: DispatchSourceTimer?
    private var hrTimer: DispatchSourceTimer?

    func attachSession(_ session: CycleKitMobileSessionProtocol) {
        queue.async { [weak self] in
            self?.session = session
        }
    }

    func isVirtualDevice(_ deviceId: String) -> Bool {
        let up = deviceId.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        return up == Self.trainerDeviceId || up == Self.hrDeviceId
    }

    func setPedaling(_ active: Bool) {
        queue.async { [weak self] in
            self?.pedaling = active
        }
    }

    func setOverrideTargetWatts(_ watts: Int) {
        queue.async { [weak self] in
            guard let self else { return }
            self.controlMode = "ERG"
            self.ergTargetWatts = Double(min(max(watts, 50), 1500))
        }
    }

    func setOverrideSimGrade(_ gradePct: Double) {
        queue.async { [weak self] in
            guard let self else { return }
            self.controlMode = "SIM"
            self.simGradePercent = min(max(gradePct, -10.0), 20.0)
        }
    }

    func setControlMode(_ mode: String) {
        queue.async { [weak self] in
            self?.controlMode = mode
        }
    }

    func connect(deviceId: String) {
        let up = deviceId.uppercased()
        queue.async { [weak self] in
            guard let self else { return }
            if up == Self.trainerDeviceId {
                self.trainerConnected = true
                self.subscribedTrainer.removeAll()
                self.hasControl = false
                self.totalDistanceM = 0
                self.currentPowerW = 215
                self.currentSpeedMps = 9.2
            } else if up == Self.hrDeviceId {
                self.hrConnected = true
                self.subscribedHr.removeAll()
            }
            self.session?.onConnected(deviceId: up)
        }
    }

    func requestMtu(deviceId: String, mtu: UInt32) {
        let up = deviceId.uppercased()
        queue.async { [weak self] in
            self?.session?.onMtuChanged(deviceId: up, mtu: max(23, mtu), ok: true)
        }
    }

    func discoverServices(deviceId: String) {
        let up = deviceId.uppercased()
        queue.async { [weak self] in
            guard let self else { return }
            let chars: [MobileDiscoveredCharacteristic]
            if up == Self.trainerDeviceId {
                chars = [
                    MobileDiscoveredCharacteristic(
                        serviceUuid: Self.ftmsService,
                        characteristicUuid: Self.charFtmsFeature,
                        canRead: true, canWrite: false, canWriteWithoutResponse: false, canNotify: false, canIndicate: false
                    ),
                    MobileDiscoveredCharacteristic(
                        serviceUuid: Self.ftmsService,
                        characteristicUuid: Self.charIndoorBikeData,
                        canRead: false, canWrite: false, canWriteWithoutResponse: false, canNotify: true, canIndicate: false
                    ),
                    MobileDiscoveredCharacteristic(
                        serviceUuid: Self.ftmsService,
                        characteristicUuid: Self.charFtmsPowerRange,
                        canRead: true, canWrite: false, canWriteWithoutResponse: false, canNotify: false, canIndicate: false
                    ),
                    MobileDiscoveredCharacteristic(
                        serviceUuid: Self.ftmsService,
                        characteristicUuid: Self.charFtmsControlPoint,
                        canRead: false, canWrite: true, canWriteWithoutResponse: false, canNotify: false, canIndicate: true
                    ),
                    MobileDiscoveredCharacteristic(
                        serviceUuid: Self.ftmsService,
                        characteristicUuid: Self.charFtmsStatus,
                        canRead: false, canWrite: false, canWriteWithoutResponse: false, canNotify: true, canIndicate: false
                    ),
                    MobileDiscoveredCharacteristic(
                        serviceUuid: Self.disService,
                        characteristicUuid: Self.charDisManufacturer,
                        canRead: true, canWrite: false, canWriteWithoutResponse: false, canNotify: false, canIndicate: false
                    ),
                    MobileDiscoveredCharacteristic(
                        serviceUuid: Self.disService,
                        characteristicUuid: Self.charDisModel,
                        canRead: true, canWrite: false, canWriteWithoutResponse: false, canNotify: false, canIndicate: false
                    ),
                    MobileDiscoveredCharacteristic(
                        serviceUuid: Self.disService,
                        characteristicUuid: Self.charDisFirmware,
                        canRead: true, canWrite: false, canWriteWithoutResponse: false, canNotify: false, canIndicate: false
                    )
                ]
            } else {
                chars = [
                    MobileDiscoveredCharacteristic(
                        serviceUuid: Self.hrService,
                        characteristicUuid: Self.charHrMeasurement,
                        canRead: false, canWrite: false, canWriteWithoutResponse: false, canNotify: true, canIndicate: false
                    )
                ]
            }
            self.session?.onServicesDiscovered(deviceId: up, characteristics: chars)
        }
    }

    func readCharacteristic(deviceId: String, characteristicUuid: String) {
        let up = deviceId.uppercased()
        let normUuid = characteristicUuid.lowercased()
        queue.async { [weak self] in
            guard let self else { return }
            let data: Data?
            switch normUuid {
            case Self.charFtmsFeature:
                // Fitness Machine Features (4B) + Target Setting Features (4B: ERG + Resistance + SIM)
                data = Data([0x06, 0x40, 0x00, 0x00, 0x0C, 0x20, 0x00, 0x00])
            case Self.charFtmsPowerRange:
                // Min 0W (0x0000), Max 2000W (0x07D0), Increment 1W (0x0001)
                data = Data([0x00, 0x00, 0xD0, 0x07, 0x01, 0x00])
            case Self.charDisManufacturer:
                data = Data("CycleStop Virtual".utf8)
            case Self.charDisModel:
                data = Data(Self.trainerName.utf8)
            case Self.charDisFirmware:
                data = Data("1.0.0-debug".utf8)
            default:
                data = nil
            }
            if let data {
                self.session?.onCharacteristicRead(deviceId: up, characteristicUuid: characteristicUuid, value: data, ok: true, error: nil)
            } else {
                self.session?.onCharacteristicRead(deviceId: up, characteristicUuid: characteristicUuid, value: Data(), ok: false, error: "Unsupported read")
            }
        }
    }

    func writeCharacteristic(deviceId: String, characteristicUuid: String, payload: Data) {
        let up = deviceId.uppercased()
        queue.async { [weak self] in
            guard let self else { return }
            self.session?.onCharacteristicWrite(deviceId: up, characteristicUuid: characteristicUuid, ok: true, error: nil)
            guard !payload.isEmpty else { return }
            let op = payload[0]
            switch op {
            case 0x00: // Request Control
                self.hasControl = true
            case 0x05: // Set Target Power (i16 LE)
                if payload.count >= 3 {
                    let lo = Int(payload[1])
                    let hi = Int(Int8(bitPattern: payload[2]))
                    self.ergTargetWatts = Double(max(0, (hi << 8) | lo))
                    self.controlMode = "ERG"
                }
            case 0x11: // Set Indoor Bike Simulation Parameters
                if payload.count >= 5 {
                    let lo = Int(payload[3])
                    let hi = Int(Int8(bitPattern: payload[4]))
                    self.simGradePercent = Double((hi << 8) | lo) / 100.0
                    self.controlMode = "SIM"
                }
            case 0x07: // Start or Resume
                self.pedaling = true
            case 0x08: // Stop or Pause
                self.controlMode = "FREE"
            default:
                break
            }
            if self.subscribedTrainer.contains(Self.charFtmsControlPoint) {
                let response = Data([0x80, op, 0x01]) // Response Code, Request OpCode, Success
                self.session?.onCharacteristicChanged(
                    deviceId: up,
                    characteristicUuid: Self.charFtmsControlPoint,
                    value: response
                )
            }
        }
    }

    func subscribeCharacteristic(deviceId: String, characteristicUuid: String) {
        let up = deviceId.uppercased()
        let normUuid = characteristicUuid.lowercased()
        queue.async { [weak self] in
            guard let self else { return }
            if up == Self.trainerDeviceId {
                self.subscribedTrainer.insert(normUuid)
                if normUuid == Self.charIndoorBikeData {
                    self.startFtmsTimerLocked()
                }
            } else if up == Self.hrDeviceId {
                self.subscribedHr.insert(normUuid)
                if normUuid == Self.charHrMeasurement {
                    self.startHrTimerLocked()
                }
            }
            self.session?.onSubscribeResult(deviceId: up, characteristicUuid: characteristicUuid, ok: true, error: nil)
        }
    }

    func unsubscribeCharacteristic(deviceId: String, characteristicUuid: String) {
        let up = deviceId.uppercased()
        let normUuid = characteristicUuid.lowercased()
        queue.async { [weak self] in
            guard let self else { return }
            if up == Self.trainerDeviceId {
                self.subscribedTrainer.remove(normUuid)
                if normUuid == Self.charIndoorBikeData {
                    self.ftmsTimer?.cancel()
                    self.ftmsTimer = nil
                }
            } else if up == Self.hrDeviceId {
                self.subscribedHr.remove(normUuid)
                if normUuid == Self.charHrMeasurement {
                    self.hrTimer?.cancel()
                    self.hrTimer = nil
                }
            }
        }
    }

    func disconnect(deviceId: String) {
        let up = deviceId.uppercased()
        queue.async { [weak self] in
            guard let self else { return }
            if up == Self.trainerDeviceId {
                self.trainerConnected = false
                self.subscribedTrainer.removeAll()
                self.ftmsTimer?.cancel()
                self.ftmsTimer = nil
            } else if up == Self.hrDeviceId {
                self.hrConnected = false
                self.subscribedHr.removeAll()
                self.hrTimer?.cancel()
                self.hrTimer = nil
            }
            self.session?.onDisconnected(deviceId: up, statusCode: 0)
        }
    }

    private func startFtmsTimerLocked() {
        ftmsTimer?.cancel()
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now() + .milliseconds(100), repeating: .milliseconds(200))
        timer.setEventHandler { [weak self] in
            self?.emitFtmsTickLocked(dt: 0.2)
        }
        ftmsTimer = timer
        timer.resume()
    }

    private func startHrTimerLocked() {
        hrTimer?.cancel()
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now() + .milliseconds(200), repeating: .milliseconds(1000))
        timer.setEventHandler { [weak self] in
            self?.emitHrTickLocked()
        }
        hrTimer = timer
        timer.resume()
    }

    private func emitFtmsTickLocked(dt: Double) {
        guard trainerConnected, subscribedTrainer.contains(Self.charIndoorBikeData) else { return }
        tickCount += 1

        if pedaling {
            let target: Double
            switch controlMode {
            case "ERG": target = ergTargetWatts
            case "SIM": target = min(max(210.0 + simGradePercent * 14.0, 120.0), 380.0)
            default: target = 215.0
            }
            let alpha = 1.0 - exp(-dt / 0.45)
            currentPowerW += (target - currentPowerW) * alpha
            let wave = sin(Double(tickCount) * 0.25) * 3.0
            let powerOut = max(0, Int((currentPowerW + wave).rounded()))
            currentCadenceRpm = 88.0 + sin(Double(tickCount) * 0.3) * 2.0
            let grade = controlMode == "SIM" ? simGradePercent : 0.0
            let speedTarget = Self.solveSpeedMps(powerWatts: Double(powerOut), gradePercent: grade)
            currentSpeedMps += (speedTarget - currentSpeedMps) * (1.0 - exp(-dt / 0.7))
            totalDistanceM += currentSpeedMps * dt

            let pkt = Self.encodeIndoorBikeData(
                speedKmh: currentSpeedMps * 3.6,
                cadenceRpm: currentCadenceRpm,
                totalDistanceMeters: Int64(totalDistanceM.rounded()),
                instantPowerWatts: powerOut
            )
            session?.onCharacteristicChanged(deviceId: Self.trainerDeviceId, characteristicUuid: Self.charIndoorBikeData, value: pkt)
        } else {
            let pkt = Self.encodeIndoorBikeData(
                speedKmh: 0,
                cadenceRpm: 0,
                totalDistanceMeters: Int64(totalDistanceM.rounded()),
                instantPowerWatts: 0
            )
            session?.onCharacteristicChanged(deviceId: Self.trainerDeviceId, characteristicUuid: Self.charIndoorBikeData, value: pkt)
        }
    }

    private func emitHrTickLocked() {
        guard hrConnected, subscribedHr.contains(Self.charHrMeasurement) else { return }
        let targetHr = pedaling ? min(182.0, 118.0 + currentPowerW * 0.14) : 102.0
        currentHrBpm += (targetHr - currentHrBpm) * 0.15
        let bpm = UInt8(min(max(Int(currentHrBpm.rounded()), 55), 210))
        session?.onCharacteristicChanged(deviceId: Self.hrDeviceId, characteristicUuid: Self.charHrMeasurement, value: Data([0x00, bpm]))
    }

    private static func encodeIndoorBikeData(
        speedKmh: Double,
        cadenceRpm: Double,
        totalDistanceMeters: Int64,
        instantPowerWatts: Int
    ) -> Data {
        let speedRaw = UInt16(min(max(Int((speedKmh * 100.0).rounded()), 0), 0xFFFF))
        let cadenceRaw = UInt16(min(max(Int((cadenceRpm * 2.0).rounded()), 0), 0xFFFF))
        let distRaw = UInt32(min(max(totalDistanceMeters, 0), 0xFFFFFF))
        let powerRaw = Int16(min(max(instantPowerWatts, Int(Int16.min)), Int(Int16.max)))
        let pBits = UInt16(bitPattern: powerRaw)
        return Data([
            0x54, 0x00,
            UInt8(speedRaw & 0xFF), UInt8((speedRaw >> 8) & 0xFF),
            UInt8(cadenceRaw & 0xFF), UInt8((cadenceRaw >> 8) & 0xFF),
            UInt8(distRaw & 0xFF), UInt8((distRaw >> 8) & 0xFF), UInt8((distRaw >> 16) & 0xFF),
            UInt8(pBits & 0xFF), UInt8((pBits >> 8) & 0xFF)
        ])
    }

    private static func solveSpeedMps(powerWatts: Double, gradePercent: Double) -> Double {
        guard powerWatts > 1.0 else { return 0.0 }
        let massKg = 75.0
        let g = 9.81
        let grade = min(max(gradePercent / 100.0, -0.15), 0.25)
        let theta = atan(grade)
        let fRollGrav = massKg * g * (sin(theta) + 0.004 * cos(theta))
        let aero = 0.5 * 1.225 * 0.32
        var v = 7.0
        for _ in 0..<8 {
            let f = v * (fRollGrav + aero * v * v) - powerWatts
            let df = fRollGrav + 3.0 * aero * v * v
            if df > 1e-6 {
                v = min(max(v - f / df, 1.0), 22.0)
            }
        }
        return v
    }
}
#endif
