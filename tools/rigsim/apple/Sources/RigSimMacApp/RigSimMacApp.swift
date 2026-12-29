#if os(macOS)
import AppKit
import RigSimAppleHost
import RigSimCoreSwift
import RigSimSharedUI
import SwiftUI

@MainActor
private final class RigSimMacAppDelegate: NSObject, NSApplicationDelegate {
    weak var controller: RigSimAppController?

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApplication.shared.setActivationPolicy(.regular)
        NSApplication.shared.activate(ignoringOtherApps: true)
    }

    func applicationWillTerminate(_ notification: Notification) {
        controller?.shutdown()
    }
}

@main
struct RigSimMacApp: App {
    @NSApplicationDelegateAdaptor(RigSimMacAppDelegate.self) private var appDelegate
    @StateObject private var controller = RigSimAppController(
        config: RigSimAppController.defaultConfig(),
        useMockBluetooth: false,
        autoStartAdvertising: false
    )

    var body: some Scene {
        WindowGroup("CycleStop RigSim") {
            RigSimConsoleView(controller: controller)
                .frame(minWidth: 480, idealWidth: 560, minHeight: 680, idealHeight: 860)
                .onAppear {
                    appDelegate.controller = controller
                }
        }
        .defaultSize(width: 560, height: 860)

        MenuBarExtra {
            menuBarContent
        } label: {
            HStack(spacing: 4) {
                Image(
                    systemName: controller.displayState.isAdvertising
                        ? "antenna.radiowaves.left.and.right"
                        : "antenna.radiowaves.left.and.right.slash"
                )
                Text(menuBarSummaryText)
                    .monospacedDigit()
            }
        }
    }

    private var menuBarSummaryText: String {
        if controller.displayState.isAdvertising {
            return "\(controller.snapshot.instantPowerWatts)W · \(controller.snapshot.heartRateBpm)♥"
        }
        return "RigSim"
    }

    @ViewBuilder
    private var menuBarContent: some View {
        Text("广播名: \(controller.displayState.broadcastName)")
        Text(
            "状态: \(controller.displayState.isAdvertising ? "广播中" : "未广播") · \(controller.displayState.bluetoothStateText)"
        )
        Text(
            String(
                format: "遥测: %dW · %.0frpm · %ubpm",
                controller.snapshot.instantPowerWatts,
                controller.snapshot.instantCadenceRpm,
                controller.snapshot.heartRateBpm
            )
        )

        Divider()

        Button(controller.isBroadcastRequested ? "停止蓝牙广播" : "开始蓝牙广播") {
            controller.toggleAdvertising()
        }

        Button(controller.snapshot.isPedaling ? "停脚 (0W / 0rpm)" : "恢复蹬踏") {
            controller.togglePedaling()
        }

        Divider()

        Button("打开主控制台") {
            NSApplication.shared.activate(ignoringOtherApps: true)
            for window in NSApplication.shared.windows where window.canBecomeMain {
                window.makeKeyAndOrderFront(nil)
            }
        }

        Button("退出 CycleStop RigSim") {
            controller.shutdown()
            NSApplication.shared.terminate(nil)
        }
    }
}
#endif
