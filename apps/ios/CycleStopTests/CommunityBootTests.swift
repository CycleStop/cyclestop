import CycleStopCore
import XCTest
@testable import CycleStop

@MainActor final class CommunityBootTests: XCTestCase {
    func testColdGuestHasNoCloudOrRealTransport() async throws {
        guard CycleKitAuthConstants.community else { throw XCTSkip("Community configuration required") }
        let counter = ObservableNetworkActivityCounter()
        let auth = OAuthSessionManager(networkCounter: counter)
        XCTAssertFalse(auth.isCloudConfigured)
        XCTAssertFalse(auth.hasActiveSessionSync)
        let token = try await auth.tokenRefresher.getValidAccessToken(forceRefresh: true)
        XCTAssertNil(token)
        XCTAssertEqual(counter.totalCalls, 0)
        XCTAssertEqual(ObservableNetworkActivityCounter.shared.totalCalls, 0)
        XCTAssertEqual(OpenPackStore.detectBundlePackMode(), .demo)
        let bridge = CycleKitMobileRuntimeBridge()
        XCTAssertEqual(bridge.adapterMode, .rigsim)
        XCTAssertFalse(bridge.realCoreBluetoothInstantiated)
        let schemes = try XCTUnwrap(Bundle.main.infoDictionary?["CFBundleURLTypes"] as? [[String: Any]])
        XCTAssertEqual(schemes.first?["CFBundleURLSchemes"] as? [String], [CycleKitAuthConstants.callbackURLScheme])
    }
}
