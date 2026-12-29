import CoreBluetooth
import Foundation
import RigSimCoreSwift

/// Well-known Bluetooth SIG 16-bit and vendor 128-bit UUIDs used by Apple CoreBluetooth host policies.
public enum AppleBleUuid {
    public static let disService = "180A"
    public static let basService = "180F"
    public static let ftmsService = "1826"
    public static let hrsService = "180D"
    public static let cpsService = "1818"
    public static let cscService = "1816"
    public static let fecService = "6E40FEC1-B5A3-F393-E0A9-E50E24DCCA9E"

    public static let ftmsControlPoint = "2AD9"
    public static let ftmsStatus = "2ADA"
    public static let ftmsIndoorBikeData = "2AD2"
    public static let hrMeasurement = "2A37"
    public static let cpsMeasurement = "2A63"
    public static let cpsFeature = "2A65"
    public static let cscMeasurement = "2A5B"
    public static let cscFeature = "2A5C"
    public static let fecTx = "6E40FEC2-B5A3-F393-E0A9-E50E24DCCA9E"
    public static let fecRx = "6E40FEC3-B5A3-F393-E0A9-E50E24DCCA9E"

    /// Standard CCCD descriptor UUID (`0x2902`); CoreBluetooth manages it automatically
    /// and forbids manually adding it to `CBMutableCharacteristic.descriptors`.
    public static let cccdDescriptor = "2902"
}

/// Platform-filtered GATT registration plan derived from Rust `GattServerSpec`.
public struct AppleGattRegistrationPlan: Equatable, Sendable {
    public let servicesToRegister: [GattServiceSpec]
    public let skippedServiceUuids: [String]
    public let optionalServiceUuids: Set<String>
    public let requiredServiceUuids: Set<String>
    public let advertisedServiceUuids: [String]
    public let advertisingName: String
    public let advertisingNameTruncated: Bool
}

/// Pure, testable helper translating `GattServerSpec` into Apple CoreBluetooth registration policy.
public enum AppleGattTopologyFilter {
    /// Compile-time default indicating whether the current target is macOS.
    #if os(macOS)
    public static let isMacOSPlatform = true
    #else
    public static let isMacOSPlatform = false
    #endif

    /// Builds a CoreBluetooth-safe registration plan from a platform-neutral `GattServerSpec`.
    ///
    /// - On macOS (`skipDisOnMacOS = true`, default `skipBasOnMacOS = nil` inherits `skipDisOnMacOS`),
    ///   BOTH `0x180A` (Device Information Service) AND `0x180F` (Battery Service) are pre-skipped
    ///   because real macOS `bluetoothd` rejects both with "The specified UUID is not allowed for
    ///   this operation.", ensuring macOS starts silently and cleanly.
    /// - On iOS (`skipDisOnMacOS = false`), `0x180F` (Battery Service) is kept as an optional
    ///   best-effort service so any OS rejection in `didAdd` is logged and skipped without blocking
    ///   required FTMS (`0x1826`) / HRS (`0x180D`) readiness.
    public static func makeRegistrationPlan(
        from spec: GattServerSpec,
        skipDisOnMacOS: Bool = true,
        skipBasOnMacOS: Bool? = nil
    ) -> AppleGattRegistrationPlan {
        let shouldSkipBas = skipBasOnMacOS ?? skipDisOnMacOS

        var servicesToRegister: [GattServiceSpec] = []
        var skippedServiceUuids: [String] = []
        var optionalServiceUuids: Set<String> = []
        var requiredServiceUuids: Set<String> = []

        for service in spec.services {
            let short = rigsimShortUuid(uuid: service.shortUuid.isEmpty ? service.uuid : service.shortUuid)
            if skipDisOnMacOS && short == AppleBleUuid.disService {
                skippedServiceUuids.append(short)
                continue
            }
            if shouldSkipBas && short == AppleBleUuid.basService {
                skippedServiceUuids.append(short)
                continue
            }

            servicesToRegister.append(service)
            if short == AppleBleUuid.basService || short == AppleBleUuid.disService || !service.advertise {
                optionalServiceUuids.insert(short)
            } else {
                requiredServiceUuids.insert(short)
            }
        }

        let advertised = spec.advertisedServiceUuids
            .map { rigsimShortUuid(uuid: $0) }
            .filter { !skippedServiceUuids.contains($0) }

        return AppleGattRegistrationPlan(
            servicesToRegister: servicesToRegister,
            skippedServiceUuids: skippedServiceUuids,
            optionalServiceUuids: optionalServiceUuids,
            requiredServiceUuids: requiredServiceUuids,
            advertisedServiceUuids: advertised,
            advertisingName: spec.advertisingName,
            advertisingNameTruncated: spec.advertisingNameTruncated
        )
    }

    /// Maps Rust `GattCharProperties` into CoreBluetooth properties and ATT permissions.
    ///
    /// Always leaves `descriptors` untouched so CoreBluetooth auto-creates `0x2902` CCCD.
    public static func mapCharacteristicAttributes(
        _ props: GattCharProperties
    ) -> (properties: CBCharacteristicProperties, permissions: CBAttributePermissions) {
        var cbProps: CBCharacteristicProperties = []
        var cbPerms: CBAttributePermissions = []

        if props.read {
            cbProps.insert(.read)
            cbPerms.insert(.readable)
        }
        if props.write {
            cbProps.insert(.write)
            cbPerms.insert(.writeable)
        }
        if props.writeWithoutResponse {
            cbProps.insert(.writeWithoutResponse)
            cbPerms.insert(.writeable)
        }
        if props.notify {
            cbProps.insert(.notify)
        }
        if props.indicate {
            cbProps.insert(.indicate)
        }

        return (cbProps, cbPerms)
    }

    /// Known GATT characteristics that accept central writes (`0x2AD9` FTMS Control Point and
    /// `6E40FEC3-...` FE-C RX).
    public static let knownWritableCharacteristicUuids: Set<String> = [
        AppleBleUuid.ftmsControlPoint,
        AppleBleUuid.fecRx,
    ]

    /// Known GATT characteristics whose CCCD subscriptions are tracked by the Apple host.
    public static let knownSubscribableCharacteristicUuids: Set<String> = [
        AppleBleUuid.ftmsIndoorBikeData,
        AppleBleUuid.ftmsControlPoint,
        AppleBleUuid.ftmsStatus,
        AppleBleUuid.hrMeasurement,
        AppleBleUuid.cpsMeasurement,
        AppleBleUuid.cscMeasurement,
        AppleBleUuid.fecTx,
    ]

    /// Extracts normalized writable characteristic UUIDs (`2AD9`, `6E40FEC3-...`) from a registration plan.
    public static func writableCharacteristicUuids(in plan: AppleGattRegistrationPlan) -> Set<String> {
        var result: Set<String> = []
        for service in plan.servicesToRegister {
            for charSpec in service.characteristics
            where charSpec.properties.write || charSpec.properties.writeWithoutResponse {
                let normalized = rigsimShortUuid(uuid: charSpec.shortUuid.isEmpty ? charSpec.uuid : charSpec.shortUuid)
                result.insert(normalized)
            }
        }
        return result
    }

    /// Extracts normalized subscribable (Notify / Indicate) characteristic UUIDs
    /// (`2AD2`, `2AD9`, `2ADA`, `2A37`, `2A63`, `2A5B`, `6E40FEC2-...`) from a registration plan.
    public static func subscribableCharacteristicUuids(in plan: AppleGattRegistrationPlan) -> Set<String> {
        var result: Set<String> = []
        for service in plan.servicesToRegister {
            for charSpec in service.characteristics
            where charSpec.properties.notify || charSpec.properties.indicate {
                let normalized = rigsimShortUuid(uuid: charSpec.shortUuid.isEmpty ? charSpec.uuid : charSpec.shortUuid)
                result.insert(normalized)
            }
        }
        return result
    }

    /// Returns `true` when `charUuid` (16-bit or 128-bit, any casing) is allowed by `registeredWritableUuids`.
    public static func isWriteAllowed(
        for charUuid: String,
        registeredWritableUuids: Set<String> = knownWritableCharacteristicUuids
    ) -> Bool {
        let normalized = rigsimShortUuid(uuid: charUuid)
        return registeredWritableUuids.contains(normalized)
    }

    /// Formats a normalized UUID for human-readable logs (`0x1826` for 16-bit SIG, full 128-bit otherwise).
    public static func formatUuidLabel(_ normalizedUuid: String) -> String {
        normalizedUuid.count == 4 ? "0x\(normalizedUuid)" : normalizedUuid
    }

    /// Maps an ATT error byte returned by `RigSimSession.onReadRequest` into `CBATTError.Code`.
    public static func mapAttErrorCode(_ code: UInt8) -> CBATTError.Code {
        switch code {
        case 0x02:
            return .readNotPermitted
        case 0x03:
            return .writeNotPermitted
        case 0x07:
            return .invalidOffset
        case 0x0A:
            return .attributeNotFound
        case 0x0D:
            return .invalidAttributeValueLength
        default:
            return CBATTError.Code(rawValue: Int(code)) ?? .unlikelyError
        }
    }
}

/// Formatting and parsing utilities shared across macOS CLI and Apple SwiftUI hosts.
public enum RigSimFormatting {
    public static func formatHex(_ data: Data) -> String {
        data.map { String(format: "%02X", $0) }.joined(separator: " ")
    }

    public static func formatRole(_ role: DeviceRole) -> String {
        switch role {
        case .trainerOnly: return "trainer"
        case .hrOnly: return "hr"
        case .powerMeterOnly: return "cps"
        case .cscOnly: return "csc"
        case .fecTrainerOnly: return "fec"
        case .composite: return "composite"
        }
    }

    public static func parseRole(_ raw: String) -> DeviceRole? {
        switch raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
        case "trainer", "trainer-only", "trainer_only", "ftms":
            return .trainerOnly
        case "hr", "hr-only", "hr_only", "hrs", "strap":
            return .hrOnly
        case "cps", "power", "power-meter", "power_meter", "power-meter-only", "power_meter_only", "pm":
            return .powerMeterOnly
        case "csc", "csc-only", "csc_only", "speed-cadence", "speed_cadence":
            return .cscOnly
        case "fec", "fe-c", "fec-trainer", "fec_trainer", "fec-trainer-only", "fec_trainer_only":
            return .fecTrainerOnly
        case "composite", "combo", "all":
            return .composite
        default:
            return nil
        }
    }

    public static func formatScriptPreset(_ preset: ScriptPreset) -> String {
        switch preset {
        case .none: return "关"
        case .rampStep: return "阶梯"
        case .sprintIntervals: return "冲刺"
        case .coastPauseResume: return "停脚测试"
        case .custom: return "自定义"
        }
    }

    public static func formatProfile(_ profile: SimProfile) -> String {
        switch profile {
        case .standard: return "standard"
        case .mageneStrict: return "magene-strict"
        case .wahooRollr: return "wahoo-rollr"
        case .tacxNeo: return "tacx-neo"
        case .polarH10: return "polar-h10"
        case .guard4Bad: return "guard4-bad"
        case .timeout: return "timeout"
        case .zombieSilent: return "zombie-silent"
        }
    }

    public static func defaultRole(for profile: SimProfile) -> DeviceRole {
        switch profile {
        case .polarH10:
            return .hrOnly
        default:
            return .trainerOnly
        }
    }

    public static func parseProfile(_ raw: String) -> SimProfile? {
        switch raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
        case "standard", "std", "ftms":
            return .standard
        case "magene-strict", "magene_strict", "magene":
            return .mageneStrict
        case "wahoo-rollr", "wahoo_rollr", "wahoo", "rollr":
            return .wahooRollr
        case "tacx-neo", "tacx_neo", "tacx", "neo":
            return .tacxNeo
        case "polar-h10", "polar_h10", "polar", "h10":
            return .polarH10
        case "guard4-bad", "guard4_bad", "guard4":
            return .guard4Bad
        case "timeout", "to":
            return .timeout
        case "zombie-silent", "zombie_silent", "zombie":
            return .zombieSilent
        default:
            return nil
        }
    }

    public static func formatLogEntry(_ entry: ProtocolLogEntry) -> String {
        let dir: String
        switch entry.direction {
        case .rx: dir = "RX"
        case .tx: dir = "TX"
        case .sys: dir = "SYS"
        }
        if entry.hex.isEmpty {
            return "[#\(entry.seq) +\(entry.timestampMs)ms] [\(dir)] [\(entry.characteristic)] \(entry.decoded)"
        } else {
            return "[#\(entry.seq) +\(entry.timestampMs)ms] [\(dir)] [\(entry.characteristic)] \(entry.hex) | \(entry.decoded)"
        }
    }

    public static func formatActiveFaults(_ faults: FaultConfig) -> String {
        var tags: [String] = []
        if faults.timeout { tags.append("timeout") }
        if faults.zombieSilent { tags.append("zombie") }
        if faults.guard4NotifyOnly { tags.append("guard4") }
        if faults.responseDelayMs > 0 { tags.append("delay=\(faults.responseDelayMs)ms") }
        if !faults.opcodeOverrides.isEmpty {
            for op in faults.opcodeOverrides.keys.sorted() {
                if let res = faults.opcodeOverrides[op] {
                    tags.append(String(format: "op(0x%02X->0x%02X)", op, res))
                }
            }
        }
        if let spike = faults.powerSpikeWatts { tags.append("spike=\(spike)W") }
        if faults.hrContactLost { tags.append("hr-contact-lost") }
        if faults.hr16bitFormat { tags.append("hr-16bit") }
        if faults.hrIncludeRr { tags.append("hr-rr") }
        if faults.counterRolloverTest { tags.append("rollover") }
        if let drift = faults.negativePowerDriftWatts { tags.append("neg-drift=\(drift)W") }
        return tags.isEmpty ? "无" : tags.joined(separator: ", ")
    }

    public static func formatStatus(
        snapshot s: SimUiSnapshot,
        isAdvertising: Bool,
        servicesReady: Bool,
        queueDepth: Int,
        httpPort: UInt16?
    ) -> [String] {
        let subsSummary = s.subscribedCounts.keys.sorted().map { key in
            "\(key)=\(s.subscribedCounts[key] ?? 0)"
        }.joined(separator: ", ")
        let subsText = subsSummary.isEmpty ? "无" : subsSummary
        let httpText = httpPort.map { "http://127.0.0.1:\($0)" } ?? "已禁用"
        let hrMode = s.heartRatePowerLinked
            ? String(format: "功率联动 %.0fx", s.hrSpeedMultiplier)
            : "手动"
        let scriptText: String
        if s.activeScript != .none, s.scriptStepTotal > 0 {
            let stepNum = min(s.scriptStepIndex + 1, s.scriptStepTotal)
            scriptText = "\(formatScriptPreset(s.activeScript)) (\(stepNum)/\(s.scriptStepTotal))"
        } else {
            scriptText = formatScriptPreset(s.activeScript)
        }
        var lines = [
            "========== CycleStop RigSim 状态 ==========",
            "广播名称: \(s.advertisingName)\(s.advertisingNameTruncated ? " (已截断)" : "") | 角色: \(formatRole(s.role)) | 档位: \(formatProfile(s.profile))",
            "广播中: \(isAdvertising ? "是" : "否") | GATT 就绪: \(servicesReady ? "是" : "否") | 0x2AD9 Indicate: \(s.controlPointIndicate ? "开启" : "关闭(仅Notify)")",
            "HTTP 控制桥: \(httpText) | 踩踏剧本: \(scriptText) | 运行期故障: \(formatActiveFaults(s.activeFaults))",
            "控制权: \(s.hasControl ? "已获取" : "未获取") | 运行中: \(s.isRunning ? "是" : "否") | 控制模式: \(s.controlModeLabel)",
            "功率范围(0x2AD8): \(s.powerRange.minimum)..\(s.powerRange.maximum)W (步进 \(s.powerRange.increment)W) | 电量: \(s.batteryLevel)%",
            String(
                format: "实时遥测: 功率=%dW | 踏频=%.1frpm(%@) | 速度=%.2fkm/h | 里程=%um | 心率=%ubpm(%@)",
                s.instantPowerWatts,
                s.instantCadenceRpm,
                s.isPedaling ? "踩踏中" : "停脚",
                s.instantSpeedKmh,
                s.totalDistanceMeters,
                s.heartRateBpm,
                hrMode
            ),
        ]
        if s.role == .powerMeterOnly || s.role == .cscOnly {
            lines.append("传感器累计: 曲柄转数=\(s.cpsCrankRevs) | 轮转数=\(s.cscWheelRevs)")
        }
        lines.append("已连主机: \(s.connectedCentralCount) | 订阅: \(subsText) | 发送队列积压: \(queueDepth)")
        lines.append("===========================================")
        return lines
    }

    public static let interactiveHelpText: String = """
    CycleStop RigSim 交互命令:
      status                                    查看当前角色、档案、功率/踏频/心率与订阅状态
      role <trainer|hr|cps|csc|fec|composite>   切换外设角色拓扑并重建 GATT
      profile <name>                            切换品牌/故障档案 (standard|magene-strict|wahoo-rollr|tacx-neo|polar-h10|guard4-bad|timeout|zombie-silent)
      script <none|ramp|sprint|coast>           切换内置踩踏剧本（或 script custom <json>）
      pedal <on|off>                            启停虚拟踩踏
      cadence <rpm>                             设定目标踏频 (0..200)
      power <watts>                             设定自由骑行基础功率 (0..2000)
      hr <bpm|auto>                             设定手动心率 (30..240) 或开启功率联动 (auto)
      hr-speed <1..20>                          设定心率功率联动生理滞后倍速 (如 1 / 5 / 10)
      fault timeout [on|off]                    静默丢弃 0x2AD9 Indication 响应
      fault zombie [on|off]                     保持连接但停止遥测推流
      fault guard4 [on|off]                     将 0x2AD9 降级为仅 Notify（去除 Indicate）
      fault reset-unsupported                   强制 0x01 Reset 返回 0x02 NOT_SUPPORTED
      fault delay <ms>                          设定 0x2AD9 控制点响应延迟毫秒数
      fault spike <watts|off>                   注入或关闭功率尖峰/漂移
      fault rollover [on|off]                   置位 CPS/CSC 16-bit 计数器近溢出测试
      fault neg-drift <watts|off>               注入或关闭 CPS 停脚负功率零漂
      fault contact-lost [on|off]               模拟心率带皮肤接触丢失
      fault hr16 [on|off]                       强制 16-bit 心率帧格式
      fault rr [on|off]                         强制在 0x2A37 中包含 RR 间期
      fault clear                               清除全部运行期故障开关
      emit-lost                                 向 0x2ADA 推送 0xFF 控制权丢失事件
      drop [resume_ms]                          模拟无线断连，可选延迟毫秒数后恢复广播
      help / quit                               显示帮助或退出
    """
}
