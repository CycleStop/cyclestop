import Foundation
import RigSimAppleHost
import RigSimCoreSwift

private struct CliOptions {
    var name: String? = nil
    var role: DeviceRole? = nil
    var profile: SimProfile = .standard
    var isPedaling: Bool = true
    var cadenceRpm: Double = 85.0
    var heartRateBpm: UInt16 = 135
    var httpPort: UInt16 = LocalHttpControlServer.defaultPort
    var enableHttp: Bool = true
    var showHelp: Bool = false
}

private struct CliParseError: Error {
    let message: String
}

private func printUsage() {
    let usage = """
    CycleStop RigSim macOS 真无线 BLE 外设模拟器（Rust Core + CoreBluetooth）

    用法:
      rigsim-macos-cli [选项]

    选项:
      --name <name>           BLE 广播名称（默认跟随档案；UTF-8 上限 16 字节，超长自动按边界安全截断）
      --role <role>           外设角色拓扑: trainer | hr | cps | csc | fec | composite（默认跟随档案）
      --profile <profile>     预设档案（默认: standard）:
                                standard       标准 FTMS 1.0（0..2000W 步进 1W）
                                magene-strict  Magene 严格档（50..1500W 步进 5W，控阻前需 0x07 Start）
                                wahoo-rollr    Wahoo KICKR ROLLR 档（已运行时重复 0x07 返回 0x04）
                                tacx-neo       Tacx NEO 2T 档（控制点响应延迟 200ms）
                                polar-h10      Polar H10 心率带档（默认独立心率带 + 接触检测 + RR 间期）
                                guard4-bad     护栏 #4 异常档（0x2AD9 仅 Notify 不含 Indicate）
                                timeout        控制点超时档（静默丢弃 0x2AD9 Indication）
                                zombie-silent  僵尸静默档（保持连接但停止 0x2AD2 / 0x2A37 推流）
      --no-pedal              启动时默认停脚（0W / 0rpm）
      --cadence <rpm>         初始目标踏频（0..200，默认: 85）
      --hr <bpm>              初始手动心率（30..240，默认: 135）
      --http-port <port>      本地回环 HTTP 控制端口（默认: 17826，仅绑定 127.0.0.1）
      --no-http               禁用本地 HTTP 控制桥
      --help, -h              显示本帮助信息

    \(RigSimFormatting.interactiveHelpText)
    """
    print(usage)
}

private func parseArgs(_ args: [String]) -> Result<CliOptions, CliParseError> {
    var options = CliOptions()
    var i = 1
    while i < args.count {
        let arg = args[i]
        switch arg {
        case "--help", "-h":
            options.showHelp = true
            return .success(options)

        case "--no-pedal":
            options.isPedaling = false
            i += 1

        case "--no-http":
            options.enableHttp = false
            i += 1

        case "--name":
            guard i + 1 < args.count else {
                return .failure(CliParseError(message: "参数 --name 缺少值"))
            }
            let value = args[i + 1]
            guard !value.isEmpty else {
                return .failure(CliParseError(message: "参数 --name 不能为空"))
            }
            let sanitized = rigsimSanitizeAdvertisingName(
                raw: value,
                maxBytes: RigSimCoreBridge.maxAdvertisingNameBytes
            )
            guard !sanitized.name.isEmpty else {
                return .failure(CliParseError(message: "参数 --name 按 UTF-8 16 字节上限截断后为空"))
            }
            if sanitized.wasTruncated {
                fputs(
                    "警告: 参数 --name '\(value)' 的 UTF-8 长度为 \(sanitized.originalUtf8Bytes) 字节，超过 16 字节上限，已按 UTF-8 边界安全截断为 '\(sanitized.name)'（\(sanitized.name.utf8.count) 字节）。\n",
                    stderr
                )
            }
            options.name = sanitized.name
            i += 2

        case "--role":
            guard i + 1 < args.count else {
                return .failure(CliParseError(message: "参数 --role 缺少值"))
            }
            let raw = args[i + 1]
            guard let parsed = RigSimFormatting.parseRole(raw) else {
                return .failure(CliParseError(message: "无效角色 '\(raw)'，可选值: trainer, hr, cps, csc, fec, composite"))
            }
            options.role = parsed
            i += 2

        case "--profile":
            guard i + 1 < args.count else {
                return .failure(CliParseError(message: "参数 --profile 缺少值"))
            }
            let raw = args[i + 1]
            guard let parsed = RigSimFormatting.parseProfile(raw) else {
                return .failure(
                    CliParseError(
                        message: "无效档案 '\(raw)'，可选值: standard, magene-strict, wahoo-rollr, tacx-neo, polar-h10, guard4-bad, timeout, zombie-silent"
                    )
                )
            }
            options.profile = parsed
            i += 2

        case "--cadence":
            guard i + 1 < args.count else {
                return .failure(CliParseError(message: "参数 --cadence 缺少值"))
            }
            guard let rpm = Double(args[i + 1]), rpm.isFinite, (0.0...200.0).contains(rpm) else {
                return .failure(CliParseError(message: "无效踏频 '\(args[i + 1])'（有效范围 0..200）"))
            }
            options.cadenceRpm = rpm
            i += 2

        case "--hr":
            guard i + 1 < args.count else {
                return .failure(CliParseError(message: "参数 --hr 缺少值"))
            }
            guard let bpm = UInt16(args[i + 1]), (30...240).contains(bpm) else {
                return .failure(CliParseError(message: "无效心率 '\(args[i + 1])'（有效范围 30..240）"))
            }
            options.heartRateBpm = bpm
            i += 2

        case "--http-port":
            guard i + 1 < args.count else {
                return .failure(CliParseError(message: "参数 --http-port 缺少值"))
            }
            guard let port = UInt16(args[i + 1]), port > 0 else {
                return .failure(CliParseError(message: "无效端口号 '\(args[i + 1])'（有效范围 1..65535）"))
            }
            options.httpPort = port
            i += 2

        default:
            return .failure(CliParseError(message: "未知参数: \(arg)（使用 --help 查看用法）"))
        }
    }
    return .success(options)
}

private func printStatus(host: CoreBluetoothPeripheralHost, httpPort: UInt16?) {
    do {
        let snap = try host.snapshot()
        let runtime = host.runtimeState()
        for line in RigSimFormatting.formatStatus(
            snapshot: snap,
            isAdvertising: runtime.isAdvertising,
            servicesReady: runtime.servicesReady,
            queueDepth: runtime.queueDepth,
            httpPort: httpPort
        ) {
            print(line)
        }
        fflush(stdout)
    } catch {
        print("[CLI] [ERR] 获取状态失败: \(error.localizedDescription)")
        fflush(stdout)
    }
}

private final class ShutdownCoordinator: @unchecked Sendable {
    private let lock = NSLock()
    private var hasShutDown = false
    private let host: CoreBluetoothPeripheralHost
    private let httpServer: LocalHttpControlServer?

    init(host: CoreBluetoothPeripheralHost, httpServer: LocalHttpControlServer?) {
        self.host = host
        self.httpServer = httpServer
    }

    func shutdown(reason: String) {
        let shouldRun = lock.withLock { () -> Bool in
            if hasShutDown { return false }
            hasShutDown = true
            return true
        }
        guard shouldRun else { return }
        if !reason.isEmpty {
            print("\n\(reason)")
            fflush(stdout)
        }
        httpServer?.stop()
        host.stop()
    }
}

// MARK: - Entrypoint

switch parseArgs(CommandLine.arguments) {
case .failure(let error):
    fputs("错误: \(error.message)\n", stderr)
    exit(2)

case .success(let options):
    if options.showHelp {
        printUsage()
        exit(0)
    }

    let resolvedRole = options.role ?? RigSimFormatting.defaultRole(for: options.profile)
    let config = EngineConfig(
        role: resolvedRole,
        profile: options.profile,
        advertisingName: options.name,
        isPedaling: options.isPedaling,
        cadenceRpm: options.cadenceRpm,
        basePowerWatts: 180.0,
        heartRateBpm: options.heartRateBpm,
        batteryLevel: 95,
        includeDis: true,
        includeBas: true
    )

    let host = CoreBluetoothPeripheralHost(config: config)
    var httpServer: LocalHttpControlServer? = nil
    var activeHttpPort: UInt16? = nil

    if options.enableHttp {
        let server = LocalHttpControlServer(
            host: host,
            port: options.httpPort,
            onLog: { line in
                print(line)
                fflush(stdout)
            }
        )
        do {
            let bound = try server.start()
            httpServer = server
            activeHttpPort = bound
        } catch {
            fputs("警告: 启动本地 HTTP 控制桥失败（\(error.localizedDescription)），将继续仅以 BLE + CLI 模式运行。\n", stderr)
        }
    }

    let shutdownCoordinator = ShutdownCoordinator(host: host, httpServer: httpServer)

    // Graceful SIGINT / SIGTERM handling
    signal(SIGINT, SIG_IGN)
    signal(SIGTERM, SIG_IGN)
    let sigintSource = DispatchSource.makeSignalSource(signal: SIGINT, queue: .main)
    sigintSource.setEventHandler {
        shutdownCoordinator.shutdown(reason: "收到中断信号，正在停止广播并退出...")
        exit(0)
    }
    sigintSource.resume()

    let sigtermSource = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
    sigtermSource.setEventHandler {
        shutdownCoordinator.shutdown(reason: "收到终止信号，正在停止广播并退出...")
        exit(0)
    }
    sigtermSource.resume()

    host.start()

    let boundPortForThread = activeHttpPort
    let stdinThread = Thread {
        while let rawLine = readLine(strippingNewline: true) {
            let trimmed = rawLine.trimmingCharacters(in: .whitespacesAndNewlines)
            if trimmed.isEmpty { continue }
            let cmd = trimmed.split(whereSeparator: { $0.isWhitespace }).first?.lowercased() ?? ""

            switch cmd {
            case "quit", "exit", "q":
                shutdownCoordinator.shutdown(reason: "正在退出 CycleStop RigSim...")
                exit(0)
            case "help", "h", "?":
                print(RigSimFormatting.interactiveHelpText)
                fflush(stdout)
            case "status", "st":
                printStatus(host: host, httpPort: boundPortForThread)
            default:
                do {
                    _ = try host.applyCliLine(trimmed)
                } catch {
                    print("[CLI] [ERR] \(error.localizedDescription)")
                    fflush(stdout)
                }
            }
        }
    }
    stdinThread.name = "rigsim-macos-cli.stdin"
    stdinThread.start()

    dispatchMain()
}
