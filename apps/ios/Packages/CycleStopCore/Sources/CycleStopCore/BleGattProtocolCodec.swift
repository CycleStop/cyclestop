import Foundation

// MARK: - Canonical Bluetooth SIG GATT UUIDs

public enum BleGattUuids {
    public static let ftmsService = "00001826-0000-1000-8000-00805f9b34fb"
    public static let hrsService = "0000180d-0000-1000-8000-00805f9b34fb"
    public static let cpsService = "00001818-0000-1000-8000-00805f9b34fb"
    public static let cscService = "00001816-0000-1000-8000-00805f9b34fb"

    public static let ftmsFeature = "00002acc-0000-1000-8000-00805f9b34fb"
    public static let ftmsIndoorBikeData = "00002ad2-0000-1000-8000-00805f9b34fb"
    public static let ftmsPowerRange = "00002ad8-0000-1000-8000-00805f9b34fb"
    public static let ftmsControlPoint = "00002ad9-0000-1000-8000-00805f9b34fb"
    public static let ftmsStatus = "00002ada-0000-1000-8000-00805f9b34fb"

    public static let hrMeasurement = "00002a37-0000-1000-8000-00805f9b34fb"
    public static let cpsMeasurement = "00002a63-0000-1000-8000-00805f9b34fb"
    public static let cscMeasurement = "00002a5b-0000-1000-8000-00805f9b34fb"

    public static let scanServiceShortUuids: [String] = ["1826", "180D", "1818", "1816"]
}

// MARK: - CoreBluetooth Adapter Status & Reconnect Backoff Policy

public enum BleAdapterStatus: String, Sendable, Equatable {
    case unknown
    case resetting
    case unsupported
    case unauthorized
    case poweredOff
    case poweredOn

    public var isReady: Bool { self == .poweredOn }

    public var userFriendlyWarningZh: String? {
        switch self {
        case .poweredOn, .unknown:
            return nil
        case .poweredOff:
            return "系统蓝牙已关闭，请前往「设置」开启蓝牙后再连接骑行台与传感器。"
        case .unauthorized:
            return "尚未授予蓝牙访问权限，请前往「设置 → CycleStop」开启蓝牙权限。"
        case .unsupported:
            return "当前设备不支持低功耗蓝牙（BLE）。"
        case .resetting:
            return "系统蓝牙正在重置，请稍候片刻。"
        }
    }
}

public enum BleReconnectBackoffPolicy {
    public static let maxAttempts: Int = 5
    public static let scheduleSeconds: [Double] = [1.0, 2.0, 4.0, 8.0, 15.0]

    /// Returns delay in seconds for 1-indexed attempt (`1...maxAttempts`), or `nil` when attempts are exhausted.
    public static func delaySeconds(forAttempt attempt: Int) -> Double? {
        guard attempt >= 1, attempt <= maxAttempts else { return nil }
        return scheduleSeconds[min(attempt - 1, scheduleSeconds.count - 1)]
    }
}

// MARK: - Decoded GATT Sensor Frames

public struct FtmsIndoorBikeFrame: Sendable, Equatable {
    public let speedKmh: Double?
    public let cadenceRpm: Double?
    public let totalDistanceMeters: Int?
    public let resistanceLevel: Int?
    public let instantPowerWatts: Int?
    public let heartRateBpm: Int?
}

public struct FtmsStatusEvent: Sendable, Equatable {
    public let opCode: UInt8
    public let parameterByte: UInt8?
    public let isStoppedByUser: Bool
    public let isSafetyKeyStop: Bool
    public let isControlPermissionLost: Bool
    public let friendlyAlertZh: String?
}

public struct CpsPowerFrame: Sendable, Equatable {
    public let instantPowerWatts: Int
    public let pedalBalancePercent: Double?
    public let cumulativeCrankRevolutions: UInt16?
    public let lastCrankEventTime1024: UInt16?
}

public struct HrsHeartRateFrame: Sendable, Equatable {
    public let heartRateBpm: Int
    public let sensorContactDetected: Bool?
    public let rrIntervalsSeconds: [Double]
}

public struct CscSensorFrame: Sendable, Equatable {
    public let cumulativeWheelRevolutions: UInt32?
    public let lastWheelEventTime1024: UInt16?
    public let cumulativeCrankRevolutions: UInt16?
    public let lastCrankEventTime1024: UInt16?
}

// MARK: - 3-Step Graceful Trainer Release State Machine

public enum GracefulReleaseStepKind: String, Sendable, Equatable, CaseIterable {
    case zeroLoadOrGrade
    case stopOrPause
    case releaseControl
}

public struct GracefulReleaseStepCommand: Sendable, Equatable {
    public let step: GracefulReleaseStepKind
    public let payload: Data
}

public struct GracefulReleaseStateMachine: Sendable, Equatable {
    public private(set) var completedSteps: Set<GracefulReleaseStepKind> = []
    public private(set) var failedStep: GracefulReleaseStepKind?

    public init() {}

    public var isConfirmed: Bool {
        failedStep == nil && completedSteps.count == GracefulReleaseStepKind.allCases.count
    }

    public mutating func markStep(_ step: GracefulReleaseStepKind, confirmed: Bool) {
        if confirmed {
            completedSteps.insert(step)
        } else {
            failedStep = step
        }
    }
}

// MARK: - Pure Swift GATT Codec (FTMS / CPS / HRS / CSC)

public enum BleGattProtocolCodec {
    // MARK: FTMS Control Point (`0x2AD9`) Encoders

    /// OpCode `0x00`: Request Control.
    public static func encodeFtmsRequestControl() -> Data {
        Data([0x00])
    }

    /// OpCode `0x07`: Start or Resume.
    public static func encodeFtmsStartOrResume() -> Data {
        Data([0x07])
    }

    /// OpCode `0x05`: Set Target Power (`sint16 LE`, clamped to `0...2000 W`).
    public static func encodeFtmsSetTargetPower(watts: Int) -> Data {
        let clamped = Int16(min(max(watts, 0), 2000))
        let bits = UInt16(bitPattern: clamped)
        return Data([0x05, UInt8(bits & 0xFF), UInt8((bits >> 8) & 0xFF)])
    }

    /// OpCode `0x11`: Set Indoor Bike Simulation Parameters.
    /// Wire layout: `[0x11, wind(s16 LE 0.001 m/s), grade(s16 LE 0.01%), crr(u8 0.0001), cw(u8 0.01 kg/m)]`.
    public static func encodeFtmsSetIndoorBikeSimulation(
        windSpeedMps: Double = 0.0,
        gradePercent: Double,
        crr: Double = 0.004,
        cw: Double = 0.51
    ) -> Data {
        let windRaw = Int16(min(max(Int((windSpeedMps * 1000.0).rounded()), Int(Int16.min)), Int(Int16.max)))
        let windBits = UInt16(bitPattern: windRaw)
        let clampedGrade = min(max(gradePercent, -10.0), 20.0)
        let gradeRaw = Int16((clampedGrade * 100.0).rounded())
        let gradeBits = UInt16(bitPattern: gradeRaw)
        let crrByte = UInt8(min(max(Int((crr * 10000.0).rounded()), 0), 255))
        let cwByte = UInt8(min(max(Int((cw * 100.0).rounded()), 0), 255))
        return Data([
            0x11,
            UInt8(windBits & 0xFF), UInt8((windBits >> 8) & 0xFF),
            UInt8(gradeBits & 0xFF), UInt8((gradeBits >> 8) & 0xFF),
            crrByte,
            cwByte
        ])
    }

    /// OpCode `0x08`: Stop (`0x01`) or Pause (`0x02`).
    public static func encodeFtmsStopOrPause(stop: Bool = true) -> Data {
        Data([0x08, stop ? 0x01 : 0x02])
    }

    /// OpCode `0x01`: Reset (releases active control state).
    public static func encodeFtmsReset() -> Data {
        Data([0x01])
    }

    /// Canonical 3-step graceful trainer release sequence:
    /// 1) Zero ERG target power (or 0% SIM grade), 2) Stop (`0x08 0x01`), 3) Reset/Release (`0x01`).
    public static func buildGracefulReleaseSequence(isSimMode: Bool) -> [GracefulReleaseStepCommand] {
        let zeroPayload = isSimMode
            ? encodeFtmsSetIndoorBikeSimulation(gradePercent: 0.0)
            : encodeFtmsSetTargetPower(watts: 0)
        return [
            GracefulReleaseStepCommand(step: .zeroLoadOrGrade, payload: zeroPayload),
            GracefulReleaseStepCommand(step: .stopOrPause, payload: encodeFtmsStopOrPause(stop: true)),
            GracefulReleaseStepCommand(step: .releaseControl, payload: encodeFtmsReset())
        ]
    }

    // MARK: FTMS Indoor Bike Data (`0x2AD2`) Decoder

    public static func decodeFtmsIndoorBikeData(_ data: Data) -> FtmsIndoorBikeFrame? {
        guard data.count >= 2 else { return nil }
        let bytes = [UInt8](data)
        let flags = UInt16(bytes[0]) | (UInt16(bytes[1]) << 8)
        var offset = 2

        var speedKmh: Double?
        var cadenceRpm: Double?
        var totalDistanceM: Int?
        var resistance: Int?
        var powerW: Int?
        var hrBpm: Int?

        // Bit 0 == 0 means Instantaneous Speed is present (`uint16`, 0.01 km/h)
        if (flags & 0x0001) == 0 {
            guard offset + 2 <= bytes.count else { return nil }
            let raw = UInt16(bytes[offset]) | (UInt16(bytes[offset + 1]) << 8)
            speedKmh = Double(raw) * 0.01
            offset += 2
        }
        // Bit 1: Average Speed (`uint16`)
        if (flags & 0x0002) != 0 {
            guard offset + 2 <= bytes.count else { return nil }
            offset += 2
        }
        // Bit 2: Instantaneous Cadence (`uint16`, 0.5 rpm)
        if (flags & 0x0004) != 0 {
            guard offset + 2 <= bytes.count else { return nil }
            let raw = UInt16(bytes[offset]) | (UInt16(bytes[offset + 1]) << 8)
            cadenceRpm = Double(raw) * 0.5
            offset += 2
        }
        // Bit 3: Average Cadence (`uint16`)
        if (flags & 0x0008) != 0 {
            guard offset + 2 <= bytes.count else { return nil }
            offset += 2
        }
        // Bit 4: Total Distance (`uint24`, meters)
        if (flags & 0x0010) != 0 {
            guard offset + 3 <= bytes.count else { return nil }
            let raw = Int(bytes[offset]) | (Int(bytes[offset + 1]) << 8) | (Int(bytes[offset + 2]) << 16)
            totalDistanceM = raw
            offset += 3
        }
        // Bit 5: Resistance Level (`sint16`)
        if (flags & 0x0020) != 0 {
            guard offset + 2 <= bytes.count else { return nil }
            let raw = Int16(bitPattern: UInt16(bytes[offset]) | (UInt16(bytes[offset + 1]) << 8))
            resistance = Int(raw)
            offset += 2
        }
        // Bit 6: Instantaneous Power (`sint16`, Watts)
        if (flags & 0x0040) != 0 {
            guard offset + 2 <= bytes.count else { return nil }
            let raw = Int16(bitPattern: UInt16(bytes[offset]) | (UInt16(bytes[offset + 1]) << 8))
            powerW = max(0, Int(raw))
            offset += 2
        }
        // Bit 7: Average Power (`sint16`)
        if (flags & 0x0080) != 0 {
            guard offset + 2 <= bytes.count else { return nil }
            offset += 2
        }
        // Bit 8: Expended Energy (`uint16 + uint16 + uint8` = 5 bytes)
        if (flags & 0x0100) != 0 {
            guard offset + 5 <= bytes.count else { return nil }
            offset += 5
        }
        // Bit 9: Heart Rate (`uint8`)
        if (flags & 0x0200) != 0 {
            guard offset + 1 <= bytes.count else { return nil }
            hrBpm = Int(bytes[offset])
            offset += 1
        }

        return FtmsIndoorBikeFrame(
            speedKmh: speedKmh,
            cadenceRpm: cadenceRpm,
            totalDistanceMeters: totalDistanceM,
            resistanceLevel: resistance,
            instantPowerWatts: powerW,
            heartRateBpm: hrBpm
        )
    }

    // MARK: FTMS Fitness Machine Status (`0x2ADA`) Decoder

    public static func decodeFtmsStatus(_ data: Data) -> FtmsStatusEvent? {
        guard let opCode = data.first else { return nil }
        let param: UInt8? = data.count >= 2 ? data[1] : nil
        let stoppedByUser = (opCode == 0x02)
        let safetyKeyStop = (opCode == 0x03)
        let permissionLost = (opCode == 0xFF)

        let alert: String?
        if stoppedByUser {
            alert = SplitScreenCockpitPolicy.mapFriendlyCockpitAlert("FTMS_STOPPED_BY_USER (0x2ADA: 0x02)")
        } else if safetyKeyStop {
            alert = "骑行台安全开关已触发停机，请检查设备后恢复踩踏或点右侧紧急卸阻"
        } else if permissionLost {
            alert = "骑行台控阻权限被其他设备接管，请重新连接或点右侧紧急卸阻"
        } else {
            alert = nil
        }

        return FtmsStatusEvent(
            opCode: opCode,
            parameterByte: param,
            isStoppedByUser: stoppedByUser,
            isSafetyKeyStop: safetyKeyStop,
            isControlPermissionLost: permissionLost,
            friendlyAlertZh: alert
        )
    }

    // MARK: Sanitized FTMS Control Point (`0x2AD9`) Diagnostic Formatters (Zero PII / Zero MAC)

    /// Formats an outbound `0x2AD9` Control Point write into a compact sanitized summary (e.g. `op=0x05 w=185`, `op=0x11 g=0.0`).
    public static func formatSanitizedFtmsControlWriteSummary(_ payload: Data) -> (opCode: UInt8, detail: String)? {
        guard let op = payload.first else { return nil }
        let bytes = [UInt8](payload)
        switch op {
        case 0x05 where bytes.count >= 3:
            let watts = Int(Int16(bitPattern: UInt16(bytes[1]) | (UInt16(bytes[2]) << 8)))
            return (op, String(format: "op=0x05 w=%d", watts))
        case 0x11 where bytes.count >= 5:
            let gradeRaw = Int16(bitPattern: UInt16(bytes[3]) | (UInt16(bytes[4]) << 8))
            let gradePct = Double(gradeRaw) * 0.01
            return (op, String(format: "op=0x11 g=%.1f", gradePct))
        case 0x04 where bytes.count >= 3:
            let level = Int(Int16(bitPattern: UInt16(bytes[1]) | (UInt16(bytes[2]) << 8)))
            return (op, String(format: "op=0x04 lvl=%d", level))
        case 0x08 where bytes.count >= 2:
            return (op, String(format: "op=0x08 p=%u", bytes[1]))
        default:
            return (op, String(format: "op=0x%02X len=%d", op, bytes.count))
        }
    }

    /// Formats an inbound `0x2AD9` Control Point Response Indication (`[0x80, reqOp, resultCode]`) into a compact summary.
    public static func formatSanitizedFtmsControlResponseSummary(_ payload: Data) -> (requestOpCode: UInt8, resultCode: UInt8, detail: String)? {
        let bytes = [UInt8](payload)
        guard bytes.count >= 3, bytes[0] == 0x80 else { return nil }
        let reqOp = bytes[1]
        let resCode = bytes[2]
        return (reqOp, resCode, String(format: "req=0x%02X res=0x%02X", reqOp, resCode))
    }

    /// Extracts a 4-char lowercase short UUID for Bluetooth SIG base UUIDs (for compact sanitized logs).
    public static func shortUuidTag(_ canonicalUuid: String) -> String {
        let lower = canonicalUuid.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if lower.hasPrefix("0000"), lower.hasSuffix("-0000-1000-8000-00805f9b34fb"), lower.count == 36 {
            let start = lower.index(lower.startIndex, offsetBy: 4)
            let end = lower.index(lower.startIndex, offsetBy: 8)
            return "0x" + String(lower[start..<end]).uppercased()
        }
        return String(lower.prefix(8))
    }

    // MARK: CPS Cycling Power Measurement (`0x2A63`) Decoder

    public static func decodeCpsMeasurement(_ data: Data) -> CpsPowerFrame? {
        guard data.count >= 4 else { return nil }
        let bytes = [UInt8](data)
        let flags = UInt16(bytes[0]) | (UInt16(bytes[1]) << 8)
        let powerRaw = Int16(bitPattern: UInt16(bytes[2]) | (UInt16(bytes[3]) << 8))
        var offset = 4

        var pedalBalance: Double?
        var crankRevs: UInt16?
        var crankTime: UInt16?

        // Bit 0: Pedal Power Balance Present (`uint8`, 0.5%)
        if (flags & 0x0001) != 0 {
            guard offset + 1 <= bytes.count else { return nil }
            pedalBalance = Double(bytes[offset]) * 0.5
            offset += 1
        }
        // Bit 2: Accumulated Torque Present (`uint16`)
        if (flags & 0x0004) != 0 {
            guard offset + 2 <= bytes.count else { return nil }
            offset += 2
        }
        // Bit 4: Wheel Revolution Data Present (`uint32 + uint16` = 6 bytes)
        if (flags & 0x0010) != 0 {
            guard offset + 6 <= bytes.count else { return nil }
            offset += 6
        }
        // Bit 5: Crank Revolution Data Present (`uint16 + uint16` = 4 bytes)
        if (flags & 0x0020) != 0 {
            guard offset + 4 <= bytes.count else { return nil }
            crankRevs = UInt16(bytes[offset]) | (UInt16(bytes[offset + 1]) << 8)
            crankTime = UInt16(bytes[offset + 2]) | (UInt16(bytes[offset + 3]) << 8)
            offset += 4
        }

        return CpsPowerFrame(
            instantPowerWatts: max(0, Int(powerRaw)),
            pedalBalancePercent: pedalBalance,
            cumulativeCrankRevolutions: crankRevs,
            lastCrankEventTime1024: crankTime
        )
    }

    // MARK: HRS Heart Rate Measurement (`0x2A37`) Decoder

    public static func decodeHrsMeasurement(_ data: Data) -> HrsHeartRateFrame? {
        guard data.count >= 2 else { return nil }
        let bytes = [UInt8](data)
        let flags = bytes[0]
        let is16Bit = (flags & 0x01) != 0
        let contactSupported = (flags & 0x04) != 0
        let contactDetected: Bool? = contactSupported ? ((flags & 0x02) != 0) : nil
        let energyPresent = (flags & 0x08) != 0
        let rrPresent = (flags & 0x10) != 0

        var offset = 1
        let bpm: Int
        if is16Bit {
            guard offset + 2 <= bytes.count else { return nil }
            bpm = Int(UInt16(bytes[offset]) | (UInt16(bytes[offset + 1]) << 8))
            offset += 2
        } else {
            bpm = Int(bytes[offset])
            offset += 1
        }

        if energyPresent {
            guard offset + 2 <= bytes.count else { return nil }
            offset += 2
        }

        var rrIntervals: [Double] = []
        if rrPresent {
            while offset + 2 <= bytes.count {
                let raw = UInt16(bytes[offset]) | (UInt16(bytes[offset + 1]) << 8)
                rrIntervals.append(Double(raw) / 1024.0)
                offset += 2
            }
        }

        return HrsHeartRateFrame(
            heartRateBpm: bpm,
            sensorContactDetected: contactDetected,
            rrIntervalsSeconds: rrIntervals
        )
    }

    // MARK: CSC Cycling Speed & Cadence (`0x2A5B`) Decoder & Delta Math

    public static func decodeCscMeasurement(_ data: Data) -> CscSensorFrame? {
        guard data.count >= 1 else { return nil }
        let bytes = [UInt8](data)
        let flags = bytes[0]
        var offset = 1

        var wheelRevs: UInt32?
        var wheelTime: UInt16?
        var crankRevs: UInt16?
        var crankTime: UInt16?

        if (flags & 0x01) != 0 {
            guard offset + 6 <= bytes.count else { return nil }
            wheelRevs = UInt32(bytes[offset])
                | (UInt32(bytes[offset + 1]) << 8)
                | (UInt32(bytes[offset + 2]) << 16)
                | (UInt32(bytes[offset + 3]) << 24)
            wheelTime = UInt16(bytes[offset + 4]) | (UInt16(bytes[offset + 5]) << 8)
            offset += 6
        }

        if (flags & 0x02) != 0 {
            guard offset + 4 <= bytes.count else { return nil }
            crankRevs = UInt16(bytes[offset]) | (UInt16(bytes[offset + 1]) << 8)
            crankTime = UInt16(bytes[offset + 2]) | (UInt16(bytes[offset + 3]) << 8)
            offset += 4
        }

        return CscSensorFrame(
            cumulativeWheelRevolutions: wheelRevs,
            lastWheelEventTime1024: wheelTime,
            cumulativeCrankRevolutions: crankRevs,
            lastCrankEventTime1024: crankTime
        )
    }

    /// Computes instantaneous cadence (RPM) from consecutive `uint16` crank revolution / 1/1024s ticks (wraparound-safe).
    public static func computeCadenceRpm(
        prevRevs: UInt16,
        prevTime1024: UInt16,
        nextRevs: UInt16,
        nextTime1024: UInt16
    ) -> Double? {
        let deltaRevs = nextRevs &- prevRevs
        let deltaTime = nextTime1024 &- prevTime1024
        guard deltaRevs > 0, deltaTime > 0 else { return nil }
        let dtSeconds = Double(deltaTime) / 1024.0
        guard dtSeconds >= 0.05 && dtSeconds <= 10.0 else { return nil }
        let rpm = (Double(deltaRevs) / dtSeconds) * 60.0
        return (rpm >= 10.0 && rpm <= 220.0) ? rpm : nil
    }

    /// Computes instantaneous speed (km/h) from consecutive `uint32` wheel revolutions and `uint16` 1/1024s ticks.
    public static func computeSpeedKmh(
        prevRevs: UInt32,
        prevTime1024: UInt16,
        nextRevs: UInt32,
        nextTime1024: UInt16,
        wheelCircumferenceMeters: Double = 2.105
    ) -> Double? {
        let deltaRevs = nextRevs &- prevRevs
        let deltaTime = nextTime1024 &- prevTime1024
        guard deltaRevs > 0, deltaTime > 0 else { return nil }
        let dtSeconds = Double(deltaTime) / 1024.0
        guard dtSeconds >= 0.05 && dtSeconds <= 10.0 else { return nil }
        let speedMps = (Double(deltaRevs) * wheelCircumferenceMeters) / dtSeconds
        let kmh = speedMps * 3.6
        return (kmh >= 0.5 && kmh <= 120.0) ? kmh : nil
    }
}
