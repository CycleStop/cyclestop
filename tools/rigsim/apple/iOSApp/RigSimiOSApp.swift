import RigSimAppleHost
import RigSimSharedUI
import SwiftUI

@main
struct RigSimiOSApp: App {
    @Environment(\.scenePhase) private var scenePhase
    @StateObject private var controller = RigSimAppController(
        config: RigSimAppController.defaultConfig(),
        useMockBluetooth: false,
        autoStartAdvertising: false
    )

    var body: some Scene {
        WindowGroup {
            RigSimConsoleView(controller: controller)
                .onChange(of: scenePhase) { newPhase in
                    controller.handleScenePhaseChange(isBackground: newPhase == .background)
                }
        }
    }
}
