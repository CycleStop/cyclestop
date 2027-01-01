import CycleStopCore
import Foundation
import Security

private final class MemoryVault: OAuthTokenVault, @unchecked Sendable {
    private let lock = NSLock()
    private var bytes: Data?

    init(_ bytes: Data? = nil) { self.bytes = bytes }

    func readResult() -> VaultReadResult {
        lock.withLock {
            guard let bytes else { return .notFound }
            return .found(try! JSONDecoder().decode(StoredOAuthSession.self, from: bytes))
        }
    }
    func write(_ session: StoredOAuthSession) -> OSStatus {
        lock.withLock { bytes = try! JSONEncoder().encode(session) }
        return errSecSuccess
    }
    func clear() -> OSStatus {
        lock.withLock { bytes = nil }
        return errSecSuccess
    }
}

private final class MockProtocol: URLProtocol, @unchecked Sendable {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var paths: [String] = []
    static var history: [String] { lock.withLock { paths } }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        let url = request.url!
        let path = url.path
        Self.lock.withLock { Self.paths.append(path) }
        var json: [String: Any] = [:]
        var status = 200
        let c = CycleKitAuthConstants.self
        switch path {
        case "/oauth/token":
            let attempt = Self.history.filter { $0 == path }.count
            let rotating = attempt > 1
            json = ["access_token": rotating ? "next-access" : "mock-access",
                    "refresh_token": rotating ? "next-refresh-\(attempt)" : "mock-refresh", "expires_in": 3600]
        case "/v1/me/admission":
            if Self.history.filter({ $0 == path }).count == 1 { status = 401 }
            json = ["status": "ACTIVE", "mainAccess": true, "userId": "1001", "displayName": "Rider",
                    "authKind": "community_oauth", "clientId": c.iosStaticClientId, "clientCategory": "community",
                    "effectivePlanKey": "free", "features": ["mcp.personal_data.read": true]]
        case "/v1/me/profile":
            json = ["athleteId": "2002", "version": "18446744073709551615", "timezone": "Asia/Shanghai",
                    "birthDate": NSNull(), "heightCm": NSNull(), "weightKg": 65, "sex": NSNull(), "ftp": 210,
                    "ftpSource": "manual", "restingHr": NSNull(), "maxHr": NSNull(), "lthr": NSNull(),
                    "powerZoneModel": NSNull(), "powerZones": [], "heartRateZoneModel": NSNull(), "heartRateZones": [],
                    "createdAt": "2026-01-01T00:00:00Z", "updatedAt": "2026-01-01T00:00:00Z"]
        case "/platform/api/v1/main/day-training":
            status = Self.history.filter { $0 == path }.count == 1 ? 401 : 200
        case "/platform/api/v1/main/athlete": status = 403
        case "/platform/api/v1/main/planned-workouts": status = 429
        case PendingFitUploadContract.uploadPath:
            precondition(request.httpMethod == "POST")
            precondition(request.value(forHTTPHeaderField: "Content-Type")?.hasPrefix("multipart/form-data;") == true)
            json = ["activityId": "3003"]
        case "/oauth/revoke": break
        default: fatalError("Unexpected request")
        }
        let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: ["Retry-After": "30"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: try! JSONSerialization.data(withJSONObject: json))
        client?.urlProtocolDidFinishLoading(self)
    }
}

@main struct SessionProbe {
    @MainActor static func main() async throws {
        let c = CycleKitAuthConstants.self
        let suite = UUID().uuidString
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }
        defaults.set(268, forKey: "cs.pref.ftpWatts")
        defaults.set(72.5, forKey: "cs.pref.riderWeightKg")
        let history = LocalRideRecord(id: "local", title: "Ride", startedAtIso: "2026-01-01T00:00:00Z",
            durationSeconds: 60, distanceMeters: 320, avgPowerW: 160, maxPowerW: 220, avgHrBpm: 130, loadPoints: 2)
        defaults.set(try JSONEncoder().encode([history]), forKey: "cs.pref.localRecords")
        let prefs = CycleKitPreferencesStore(defaults: defaults)
        precondition(prefs.ftpWatts == 268 && prefs.riderWeightKg == 72.5 && prefs.localRecords == [history])
        precondition(!prefs.sceneRoamEnabled)
        prefs.sceneRoamEnabled = true
        precondition(CycleKitPreferencesStore(defaults: defaults).sceneRoamEnabled)
        prefs.sceneRoamEnabled = false
        precondition(!CycleKitPreferencesStore(defaults: defaults).sceneRoamEnabled)
        let base = FileManager.default.temporaryDirectory.appendingPathComponent(suite)
        let rides = base.appendingPathComponent("Documents/rides")
        try FileManager.default.createDirectory(at: rides, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: base) }
        let url = rides.appendingPathComponent("pending-uploads.json")
        var item = PendingFitUploadItem(id: "1", activityId: "1", title: "test", fitFilePath: "/old/ride.fit",
                                       fitByteSize: 4, endedAtIso: "2026-01-01T00:00:00Z")
        try Data("test".utf8).write(to: rides.appendingPathComponent("ride.fit"))
        try JSONEncoder().encode([item]).write(to: url)
        let store = PendingFitUploadStore(storeURL: base.appendingPathComponent("Documents").appendingPathComponent(c.storage.rides).appendingPathComponent(url.lastPathComponent))
        precondition(store.items == [item] && store.resolveValidatedFitFileURL(item.fitFilePath) != nil)
        #if UPGRADE_PROBE
        let legacy = try legacyFixture()
        #else
        let legacy: [String: Any] = ["clientId": c.iosStaticClientId, "redirectUri": c.fallbackRedirectUri,
            "accessToken": "mock-access", "refreshToken": "mock-refresh", "expiresAtEpochMs": 4102444800000,
            "scopes": c.defaultOAuthScopes, "issuer": c.issuer, "displayName": "Rider"]
        #endif
        let vault = MemoryVault(try JSONSerialization.data(withJSONObject: legacy))
        let cfg = URLSessionConfiguration.ephemeral
        cfg.protocolClasses = [MockProtocol.self]
        let session = URLSession(configuration: cfg)
        let auth = OAuthSessionManager(vault: vault, httpSession: session, browser: { url in
            let parts = URLComponents(url: url, resolvingAgainstBaseURL: false)!
            let state = parts.queryItems!.first(where: { $0.name == "state" })!.value!
            return URL(string: c.fallbackRedirectUri + "?state=" + state + "&code=sample")!
        })
        if !c.community {
            precondition(auth.isAuthenticated && auth.displayName == "Rider" && MockProtocol.history.isEmpty)
            print("PASS upgraded synthetic vault, preferences, local records, migrated FIT path")
            return
        }
        precondition(!auth.hasActiveSessionSync && !auth.isCloudConfigured)
        let initialToken = try await auth.tokenRefresher.getValidAccessToken(forceRefresh: false)
        precondition(initialToken == nil && MockProtocol.history.isEmpty)
        auth.requestFitUpload = true
        await auth.signIn()
        precondition(auth.isAuthenticated && auth.canUpload && auth.owner == c.issuer + "|1001")
        let epoch = auth.authSessionEpoch
        item.uploadOwner = "other"
        try JSONEncoder().encode([item]).write(to: url)
        let other = PendingFitUploadStore(session: session, storeURL: url)
        await other.uploadExplicitly(activityId: "1", tokenRefresher: auth.tokenRefresher, apiOrigin: c.defaultApiOrigin, owner: auth.owner)
        precondition(other.items.first?.status == .failed)
        let ownedURL = rides.appendingPathComponent("owned.json")
        item.uploadOwner = auth.owner
        try JSONEncoder().encode([item]).write(to: ownedURL)
        let owned = PendingFitUploadStore(session: session, storeURL: ownedURL)
        await owned.uploadExplicitly(activityId: "1", tokenRefresher: auth.tokenRefresher, apiOrigin: c.defaultApiOrigin,
                                     owner: auth.owner, isCurrent: { !MockProtocol.history.contains(PendingFitUploadContract.uploadPath) })
        precondition(owned.items.first?.status == .pendingLocal && owned.items.first?.cloudActivityId == nil)
        await owned.uploadExplicitly(activityId: "1", tokenRefresher: auth.tokenRefresher, apiOrigin: c.defaultApiOrigin,
                                     owner: auth.owner, isCurrent: { auth.matches(epoch) && auth.canUpload }, syncToIntervalsIcu: true)
        precondition(owned.items.first?.status == .uploaded && owned.items.first?.cloudActivityId == "3003")
        let stale = try await auth.tokenRefresher.refreshAfterUnauthorized(failedToken: "unrelated")
        precondition(stale == nil)
        for path in ["day-training", "athlete", "planned-workouts"] {
            let request = URLRequest(url: URL(string: c.defaultApiOrigin + "/platform/api/v1/main/" + path)!)
            _ = try await auth.tokenRefresher.read(request, token: vault.read()!.accessToken, session: session)
            if path == "planned-workouts" {
                do {
                    _ = try await CloudTransport.shared.send(request, session: session)
                    fatalError("Backoff missing")
                } catch URLError.resourceUnavailable {}
            }
        }
        precondition(vault.read()?.refreshToken == "next-refresh-3")
        await auth.logout()
        precondition(!auth.matches(epoch) && !auth.hasActiveSessionSync && !auth.isCloudConfigured && vault.read() == nil)
        precondition(MockProtocol.history == ["/oauth/token", "/v1/me/admission", "/oauth/token", "/v1/me/admission", "/v1/me/profile", PendingFitUploadContract.uploadPath, PendingFitUploadContract.uploadPath, "/platform/api/v1/main/day-training",
            "/oauth/token", "/platform/api/v1/main/day-training", "/platform/api/v1/main/athlete", "/platform/api/v1/main/planned-workouts", "/oauth/revoke"])
        print("PASS offline, login, owner, cross-account FIT, stale completion, explicit upload, 401 rotation, 403 denial, 429 backoff, logout, stale epoch")
    }
}
