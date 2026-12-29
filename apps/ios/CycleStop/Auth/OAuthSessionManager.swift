import AuthenticationServices
import CycleStopCore
import Foundation
import Security
import Combine
#if canImport(UIKit)
import UIKit
#else
import AppKit
#endif

/// URLSession delegate strictly refusing HTTP 3xx redirects (except 304 Not Modified) so
/// Authorization Bearer headers can NEVER leak across redirects.
final class NoRedirectSessionDelegate: NSObject, URLSessionTaskDelegate, Sendable {
    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}

struct StoredOAuthSession: Codable, Sendable, Equatable {
    let clientId: String
    let redirectUri: String
    let accessToken: String
    let refreshToken: String
    let expiresAtEpochMs: Int64
    let scopes: [String]
    let issuer: String
    let displayName: String?

    var matchesDistribution: Bool {
        clientId == CycleKitAuthConstants.iosStaticClientId &&
            issuer == CycleKitAuthConstants.issuer &&
            OAuthPkceHelper.supportedRedirectUris.contains(redirectUri) &&
            TokenRedactor.isSafeHeaderToken(accessToken) && TokenRedactor.isSafeHeaderToken(refreshToken)
    }
}

enum VaultReadResult: Sendable, Equatable {
    case found(StoredOAuthSession)
    case notFound
    case transientFailure(OSStatus)
    case corrupted(String)

    var session: StoredOAuthSession? {
        if case .found(let stored) = self { return stored }
        return nil
    }

    var statusKind: VaultReadStatusKind {
        switch self {
        case .found: return .found
        case .notFound: return .notFound
        case .transientFailure: return .transientError
        case .corrupted: return .corrupted
        }
    }

    var osStatus: OSStatus {
        switch self {
        case .found: return errSecSuccess
        case .notFound: return errSecItemNotFound
        case .transientFailure(let code): return code
        case .corrupted: return errSecDecode
        }
    }
}

protocol OAuthTokenVault: Sendable {
    func readResult() -> VaultReadResult
    @discardableResult
    func write(_ session: StoredOAuthSession) -> OSStatus
    @discardableResult
    func clear() -> OSStatus
    var lastKeychainOSStatus: OSStatus { get }
}

extension OAuthTokenVault {
    func read() -> StoredOAuthSession? {
        readResult().session
    }

    var lastKeychainOSStatus: OSStatus {
        errSecSuccess
    }
}

/// Hardware-backed Keychain storage using `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`
/// so background BLE / FIT uploads can refresh tokens while never migrating tokens to iCloud.
/// Uses atomic `SecItemUpdate` (falling back to `SecItemAdd` only on `errSecItemNotFound`)
/// to eliminate the transient empty-window race caused by delete-then-add writes.
final class KeychainTokenVault: OAuthTokenVault, @unchecked Sendable {
    private let service = CycleKitAuthConstants.storage.service
    private let account = CycleKitAuthConstants.storage.account
    private let statusLock = NSLock()
    private var lastStatus: OSStatus = errSecSuccess

    var lastKeychainOSStatus: OSStatus {
        statusLock.lock()
        defer { statusLock.unlock() }
        return lastStatus
    }

    private func recordStatus(_ status: OSStatus) {
        statusLock.lock()
        lastStatus = status
        statusLock.unlock()
    }

    func readResult() -> VaultReadResult {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        recordStatus(status)
        if status == errSecItemNotFound {
            return .notFound
        }
        guard status == errSecSuccess else {
            return .transientFailure(status)
        }
        guard let data = item as? Data else {
            return .corrupted("unexpected_keychain_item_type")
        }
        do {
            let decoded = try JSONDecoder().decode(StoredOAuthSession.self, from: data)
            return .found(decoded)
        } catch {
            return .corrupted("json_decode_failed")
        }
    }

    @discardableResult
    func write(_ session: StoredOAuthSession) -> OSStatus {
        guard let data = try? JSONEncoder().encode(session) else {
            recordStatus(errSecParam)
            return errSecParam
        }
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account
        ]
        let updateAttrs: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        ]
        let updateStatus = SecItemUpdate(query as CFDictionary, updateAttrs as CFDictionary)
        if updateStatus == errSecSuccess {
            recordStatus(updateStatus)
            return updateStatus
        }
        if updateStatus == errSecItemNotFound {
            var addAttrs = query
            addAttrs[kSecValueData as String] = data
            addAttrs[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            let addStatus = SecItemAdd(addAttrs as CFDictionary, nil)
            recordStatus(addStatus)
            return addStatus
        }
        recordStatus(updateStatus)
        return updateStatus
    }

    @discardableResult
    func clear() -> OSStatus {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account
        ]
        let status = SecItemDelete(query as CFDictionary)
        recordStatus(status)
        return status
    }
}

/// Actor-serialized single-flight OAuth token refresher preventing concurrent refresh token rotation races,
/// guarded by a monotonic `sessionGeneration` fence so logout / account replacement never suffers stale writebacks.
actor SingleFlightTokenRefresher {
    private let vault: any OAuthTokenVault
    private let apiOrigin: String
    private let resource: String
    private let session: URLSession
    private let clockMs: @Sendable () -> Int64

    private var inFlightRefresh: Task<String, Error>?
    private var previousAccessToken: String?
    private var enabled: Bool
    private var currentFlightId: UInt64 = 0
    private var sessionGeneration: UInt64 = 0
    private var onSessionRevoked: (@Sendable () -> Void)?
    private var onValidSessionObserved: (@Sendable (String, Int64, String) -> Void)?
    private var onRefreshOutcomeUpdated: (@Sendable (String, OSStatus?) -> Void)?

    init(
        vault: any OAuthTokenVault,
        apiOrigin: String = CycleKitAuthConstants.defaultApiOrigin,
        resource: String = CycleKitAuthConstants.defaultOAuthResource,
        session: URLSession? = nil,
        enabled: Bool = true,
        clockMs: (@Sendable () -> Int64)? = nil
    ) {
        self.vault = vault
        self.apiOrigin = apiOrigin
        self.resource = resource
        self.enabled = enabled
        self.clockMs = clockMs ?? { Int64(Date().timeIntervalSince1970 * 1000) }
        if let session {
            self.session = session
        } else {
            let cfg = URLSessionConfiguration.ephemeral
            cfg.httpShouldSetCookies = false
            cfg.timeoutIntervalForRequest = 15
            self.session = URLSession(configuration: cfg, delegate: NoRedirectSessionDelegate(), delegateQueue: nil)
        }
    }

    func setOnSessionRevoked(_ handler: (@Sendable () -> Void)?) {
        self.onSessionRevoked = handler
    }

    func setOnValidSessionObserved(_ handler: (@Sendable (String, Int64, String) -> Void)?) {
        self.onValidSessionObserved = handler
    }

    func setOnRefreshOutcomeUpdated(_ handler: (@Sendable (String, OSStatus?) -> Void)?) {
        self.onRefreshOutcomeUpdated = handler
    }

    /// Advances the session generation fence and cancels any in-flight refresh so a logout
    /// or fresh login can never be overwritten by an older in-flight token rotation.
    func invalidateSession(enabled: Bool = false) {
        self.enabled = enabled
        previousAccessToken = nil
        sessionGeneration &+= 1
        inFlightRefresh?.cancel()
        inFlightRefresh = nil
    }

    func getValidAccessToken(forceRefresh: Bool, trigger: String = "token_read") async throws -> String? {
        guard enabled else { return nil }
        if forceRefresh, let existing = inFlightRefresh {
            return try await existing.value
        }
        let capturedGeneration = sessionGeneration
        let readRes = vault.readResult()
        let current: StoredOAuthSession
        switch readRes {
        case .found(let stored):
            guard stored.matchesDistribution else { return nil }
            current = stored
        case .notFound:
            onRefreshOutcomeUpdated?("no_session", errSecItemNotFound)
            return nil
        case .corrupted:
            onRefreshOutcomeUpdated?("vault_corrupted", errSecDecode)
            return nil
        case .transientFailure(let status):
            onRefreshOutcomeUpdated?("vault_transient_error", status)
            throw OAuthFailure(code: .refreshUnavailable, detail: "Keychain transient OSStatus \(status)")
        }

        let nowMs = clockMs()
        let skewMs = Int64(CycleKitAuthConstants.defaultRefreshSkewSeconds * 1000)
        if !forceRefresh && (current.expiresAtEpochMs - nowMs) > skewMs {
            if capturedGeneration == self.sessionGeneration {
                onValidSessionObserved?(trigger, current.expiresAtEpochMs, "fresh_cache")
            }
            return current.accessToken
        }
        return try await runSingleFlightRefresh(using: current, trigger: trigger)
    }

    func refreshAfterUnauthorized(failedToken: String, trigger: String = "refresh_401") async throws -> String? {
        guard enabled else { return nil }
        if let existing = inFlightRefresh {
            return try await existing.value
        }
        let capturedGeneration = sessionGeneration
        let readRes = vault.readResult()
        let current: StoredOAuthSession
        switch readRes {
        case .found(let stored):
            guard stored.matchesDistribution else { return nil }
            current = stored
        case .notFound:
            onRefreshOutcomeUpdated?("no_session", errSecItemNotFound)
            return nil
        case .corrupted:
            onRefreshOutcomeUpdated?("vault_corrupted", errSecDecode)
            return nil
        case .transientFailure(let status):
            onRefreshOutcomeUpdated?("vault_transient_error", status)
            throw OAuthFailure(code: .refreshUnavailable, detail: "Keychain transient OSStatus \(status)")
        }

        if current.accessToken != failedToken {
            guard previousAccessToken == failedToken else { return nil }
            if capturedGeneration == self.sessionGeneration {
                onValidSessionObserved?(trigger, current.expiresAtEpochMs, "already_rotated")
            }
            return current.accessToken
        }
        return try await runSingleFlightRefresh(using: current, trigger: trigger)
    }

    func read(_ request: URLRequest, token: String, session: URLSession) async throws -> (Data, URLResponse) {
        guard enabled, vault.read()?.accessToken == token || previousAccessToken == token else { throw OAuthErrorCode.sessionRevoked }
        let generation = sessionGeneration
        let result = try await CloudTransport.shared.send(request, session: session)
        guard generation == sessionGeneration else { throw OAuthErrorCode.sessionRevoked }
        guard (result.1 as? HTTPURLResponse)?.statusCode == 401,
              let rotated = try await refreshAfterUnauthorized(failedToken: token),
              generation == sessionGeneration else { return result }
        var retry = request
        retry.setValue("Bearer " + rotated, forHTTPHeaderField: "Authorization")
        let retried = try await CloudTransport.shared.send(retry, session: session)
        guard generation == sessionGeneration else { throw OAuthErrorCode.sessionRevoked }
        return retried
    }

    // Admission can rotate a pending token without publishing it to the vault.
    func rotate(_ current: StoredOAuthSession, published: Bool) async throws -> StoredOAuthSession {
        let capturedGeneration = sessionGeneration
        guard let url = URL(string: "\(apiOrigin)/oauth/token") else {
            throw OAuthFailure(code: .invalidUri, detail: "Invalid token endpoint")
        }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.httpBody = formEncode([
            ("grant_type", "refresh_token"),
            ("refresh_token", current.refreshToken),
            ("client_id", current.clientId),
            ("resource", resource)
        ])

        let (data, res) = try await CloudTransport.shared.send(req, session: session)
        if Task.isCancelled || capturedGeneration != self.sessionGeneration || (published && vault.read()?.refreshToken != current.refreshToken) {
            throw OAuthFailure(code: .sessionRevoked, detail: "Session invalidated while token refresh was in flight")
        }
        guard let http = res as? HTTPURLResponse else {
            self.onRefreshOutcomeUpdated?("invalid_http_response", nil)
            throw OAuthFailure(code: .refreshUnavailable, detail: "Invalid HTTP response")
        }
        if (300...399).contains(http.statusCode) {
            self.onRefreshOutcomeUpdated?("redirect_refused", nil)
            throw OAuthFailure(code: .redirectRefused, detail: "Token refresh redirected")
        }
        if http.statusCode == 400 || http.statusCode == 401 {
            if published && capturedGeneration == self.sessionGeneration {
                let clearStatus = vault.clear()
                self.sessionGeneration &+= 1
                self.onRefreshOutcomeUpdated?("revoked", clearStatus)
                let callback = self.onSessionRevoked
                callback?()
            }
            throw OAuthFailure(code: .sessionRevoked, detail: "OAuth refresh session revoked")
        }
        guard (200...299).contains(http.statusCode),
              let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let access = obj["access_token"] as? String,
              TokenRedactor.isSafeHeaderToken(access) else {
            self.onRefreshOutcomeUpdated?("http_\(http.statusCode)", nil)
            throw OAuthFailure(code: .refreshUnavailable, detail: "HTTP \(http.statusCode)")
        }
        let nextRefresh = (obj["refresh_token"] as? String).flatMap {
            TokenRedactor.isSafeHeaderToken($0) ? $0 : nil
        } ?? current.refreshToken
        let expiresSec = (obj["expires_in"] as? NSNumber)?.doubleValue ?? CycleKitAuthConstants.defaultAccessTokenTtlSeconds
        guard (0...31536000).contains(expiresSec), !CycleKitAuthConstants.community || nextRefresh != current.refreshToken else {
            throw OAuthFailure(code: .refreshUnavailable, detail: "Invalid token rotation")
        }
        return StoredOAuthSession(
            clientId: current.clientId,
            redirectUri: current.redirectUri,
            accessToken: access,
            refreshToken: nextRefresh,
            expiresAtEpochMs: clockMs() + Int64(expiresSec * 1000),
            scopes: current.scopes,
            issuer: current.issuer,
            displayName: current.displayName
        )
    }

    private func runSingleFlightRefresh(using current: StoredOAuthSession, trigger: String) async throws -> String {
        if let existing = inFlightRefresh {
            return try await existing.value
        }
        let capturedGeneration = sessionGeneration
        currentFlightId &+= 1
        let flightId = currentFlightId

        let task = Task<String, Error> { [self] in
            defer {
                if self.currentFlightId == flightId {
                    self.inFlightRefresh = nil
                }
            }
            let updated = try await rotate(current, published: true)
            guard capturedGeneration == self.sessionGeneration else {
                throw OAuthFailure(code: .sessionRevoked, detail: "Session invalidated before token writeback")
            }
            switch vault.readResult() {
            case .found(let saved):
                guard saved.refreshToken == current.refreshToken else { throw OAuthErrorCode.sessionRevoked }
            case .notFound, .corrupted:
                throw OAuthFailure(code: .sessionRevoked, detail: "Session cleared before token writeback")
            case .transientFailure(let status):
                self.onRefreshOutcomeUpdated?("vault_transient_error", status)
                throw OAuthFailure(code: .refreshUnavailable, detail: "Keychain transient OSStatus \(status)")
            }
            let writeStatus = vault.write(updated)
            previousAccessToken = current.accessToken
            self.onRefreshOutcomeUpdated?(writeStatus == errSecSuccess ? "refreshed" : "refreshed_write_err_\(writeStatus)", writeStatus)
            guard writeStatus == errSecSuccess else { throw OAuthErrorCode.refreshUnavailable }
            if capturedGeneration == self.sessionGeneration {
                self.onValidSessionObserved?(trigger, updated.expiresAtEpochMs, "refreshed")
            }
            return updated.accessToken
        }
        inFlightRefresh = task
        return try await task.value
    }

    private func formEncode(_ pairs: [(String, String)]) -> Data {
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-._~"))
        let body = pairs.map { k, v in
            let ek = k.addingPercentEncoding(withAllowedCharacters: allowed) ?? k
            let ev = v.addingPercentEncoding(withAllowedCharacters: allowed) ?? v
            return "\(ek)=\(ev)"
        }.joined(separator: "&")
        return Data(body.utf8)
    }
}

/// First-party iPadOS OAuth 2.1 PKCE manager backed by `ASWebAuthenticationSession` and Keychain.
/// Serves as the Single Source of Truth for native authentication state with automatic Keychain
/// reconciliation (`reconcileSessionFromVault`) guarded by fail-closed logout/revocation fencing.
@MainActor
final class OAuthSessionManager: NSObject, ObservableObject, ASWebAuthenticationPresentationContextProviding {
    let vault: any OAuthTokenVault
    let tokenRefresher: SingleFlightTokenRefresher
    @Published private(set) var cloudConfig: CloudRuntimeConfiguration
    @Published var requestFitUpload = false
    private(set) var owner: String?
    private var loginScopes: [String] = []
    private let allowsCommunityLogin: Bool
    var canUpload: Bool { isAuthenticated && (!CycleKitAuthConstants.community || (owner != nil && loginScopes.contains("write:activities"))) }
    func matches(_ epoch: Int) -> Bool { isAuthenticated && authSessionEpoch == epoch }
    let networkCounter: ObservableNetworkActivityCounter

    var isCloudConfigured: Bool {
        cloudConfig.isCloudEnabled
    }

    @Published private(set) var isAuthenticated: Bool = false
    @Published private(set) var displayName: String = ""
    @Published private(set) var lastErrorMessage: String?
    @Published private(set) var isSigningIn: Bool = false
    /// Monotonically increments on every login completion, vault recovery reconciliation,
    /// explicit logout, or remote token revocation.
    /// Serves as the single authoritative driver for `WKWebView` mount/reload/teardown in `MainShellView`.
    @Published private(set) var authSessionEpoch: Int = 0

    // Sanitized diagnostic telemetry (never stores raw tokens or Keychain payload)
    private(set) var lastVaultReadStatus: VaultReadStatusKind = .notFound
    private(set) var lastKeychainOSStatus: OSStatus = errSecSuccess
    private(set) var lastRefreshOutcome: String = "none"
    private(set) var tokenExpiresAtEpochMs: Int64?
    private(set) var lastReconcileTrigger: String?

    /// Monotonic local generation + fail-closed fence preventing stale async vault reads from
    /// resurrecting a session after explicit `logout()` or remote `.sessionRevoked`.
    private var sessionGeneration: UInt64 = 0
    private var explicitLogoutGeneration: UInt64 = 0
    private var isFailClosedAfterLogoutOrRevoke: Bool = false

    private var pendingRequest: PendingOAuthRequest?
    private let browser: (@MainActor (URL) async throws -> URL)?
    private var activeAuthSession: ASWebAuthenticationSession?
    private var clearingVault = false
    private var activeSignInTask: Task<Void, Never>?
    private let httpSession: URLSession

    /// Single Source of Truth check: returns current authenticated state and reconciles with Keychain
    /// if a prior transient Keychain error left `isAuthenticated == false` (respecting fail-closed logout fence).
    var hasActiveSessionSync: Bool {
        if isAuthenticated { return true }
        return reconcileSessionFromVault(trigger: "has_active_session_sync")
    }

    var avatarInitials: String {
        guard isAuthenticated else { return "登" }
        let trimmed = displayName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let first = trimmed.first else { return "CS" }
        return String(first).uppercased()
    }

    init(
        vault: any OAuthTokenVault = KeychainTokenVault(),
        tokenRefresher: SingleFlightTokenRefresher? = nil,
        httpSession: URLSession? = nil,
        cloudConfig: CloudRuntimeConfiguration? = nil,
        browser: (@MainActor (URL) async throws -> URL)? = nil,
        networkCounter: ObservableNetworkActivityCounter = .shared
    ) {
        let resolvedCloud = cloudConfig ?? CloudRuntimeConfiguration.resolve(
            buildMode: CycleKitAuthConstants.community ? .demo : .official
        )
        self.browser = browser
        self.allowsCommunityLogin = cloudConfig == nil && CycleKitAuthConstants.community
        self.cloudConfig = resolvedCloud
        self.networkCounter = networkCounter
        self.vault = vault
        self.tokenRefresher = tokenRefresher ?? SingleFlightTokenRefresher(
            vault: vault,
            apiOrigin: resolvedCloud.apiOrigin ?? CycleKitAuthConstants.defaultApiOrigin,
            resource: resolvedCloud.oauthResource ?? CycleKitAuthConstants.defaultOAuthResource,
            session: httpSession,
            enabled: resolvedCloud.isCloudEnabled
        )
        if let httpSession {
            self.httpSession = httpSession
        } else {
            let cfg = URLSessionConfiguration.ephemeral
            cfg.httpShouldSetCookies = false
            cfg.timeoutIntervalForRequest = 15
            self.httpSession = URLSession(configuration: cfg, delegate: NoRedirectSessionDelegate(), delegateQueue: nil)
        }
        super.init()
        if resolvedCloud.isCloudEnabled {
            _ = reconcileSessionFromVaultInternal(trigger: "init", incrementEpochOnRecover: false)
        }
        let refresher = self.tokenRefresher
        Task { [weak self] in
            await refresher.setOnSessionRevoked { [weak self] in
                Task { @MainActor [weak self] in
                    guard let self, self.vault.read() == nil else { return }
                    self.handleSessionRevoked()
                }
            }
            await refresher.setOnValidSessionObserved { [weak self] trigger, expiresAtMs, outcome in
                Task { @MainActor [weak self] in
                    self?.handleValidSessionObservedFromRefresher(
                        trigger: trigger,
                        expiresAtEpochMs: expiresAtMs,
                        outcome: outcome
                    )
                }
            }
            await refresher.setOnRefreshOutcomeUpdated { [weak self] outcome, osStatus in
                Task { @MainActor [weak self] in
                    guard let self else { return }
                    self.lastRefreshOutcome = outcome
                    if let osStatus {
                        self.lastKeychainOSStatus = osStatus
                    }
                }
            }
        }
    }

    /// Reconciles published `isAuthenticated` state against Keychain (`vault.readResult()`).
    ///
    /// - Strictly fail-closed after explicit `logout()` or `.sessionRevoked` until a fresh login completes.
    /// - When a transient Keychain error at cold start prevented reading the session, subsequent foreground,
    ///   cloud-channel navigation, FIT upload, or bridge reads automatically restore `isAuthenticated = true`
    ///   and increment `authSessionEpoch` to drive `WKWebView` mount/reload.
    @discardableResult
    func reconcileSessionFromVault(trigger: String) -> Bool {
        reconcileSessionFromVaultInternal(trigger: trigger, incrementEpochOnRecover: true)
    }

    private func reconcileSessionFromVaultInternal(trigger: String, incrementEpochOnRecover: Bool) -> Bool {
        guard isCloudConfigured, !CycleKitAuthConstants.community || isAuthenticated else { return false }
        lastReconcileTrigger = trigger

        // Fail-closed fence: explicit logout or server-side revocation can NEVER be undone by vault reads.
        if isFailClosedAfterLogoutOrRevoke || (explicitLogoutGeneration > 0 && explicitLogoutGeneration == sessionGeneration) {
            return false
        }

        let result = vault.readResult()
        lastVaultReadStatus = result.statusKind
        lastKeychainOSStatus = result.osStatus

        switch result {
        case .found(let stored):
            guard stored.matchesDistribution else { return false }
            tokenExpiresAtEpochMs = stored.expiresAtEpochMs
            if displayName.isEmpty || displayName == "骑手", let storedName = stored.displayName, !storedName.isEmpty {
                displayName = storedName
            } else if displayName.isEmpty {
                displayName = stored.displayName ?? "骑手"
            }
            if !isAuthenticated {
                isAuthenticated = true
                lastErrorMessage = nil
                if incrementEpochOnRecover {
                    authSessionEpoch += 1
                }
            }
            return true

        case .notFound:
            tokenExpiresAtEpochMs = nil
            return isAuthenticated

        case .transientFailure(let status):
            lastKeychainOSStatus = status
            return isAuthenticated

        case .corrupted:
            tokenExpiresAtEpochMs = nil
            return isAuthenticated
        }
    }

    private func handleValidSessionObservedFromRefresher(
        trigger: String,
        expiresAtEpochMs: Int64,
        outcome: String
    ) {
        guard !isFailClosedAfterLogoutOrRevoke,
              !(explicitLogoutGeneration > 0 && explicitLogoutGeneration == sessionGeneration) else {
            return
        }
        lastRefreshOutcome = outcome
        tokenExpiresAtEpochMs = expiresAtEpochMs
        if !isAuthenticated {
            _ = reconcileSessionFromVault(trigger: "refresher:\(trigger)")
        } else {
            lastVaultReadStatus = .found
            lastKeychainOSStatus = vault.lastKeychainOSStatus
        }
    }

    /// Produces a strictly sanitized auth & Keychain diagnostic snapshot (zero tokens or secrets).
    func buildAuthDiagnosticSnapshot() -> AuthKeychainDiagnosticSnapshot {
        let expiresIso: String? = tokenExpiresAtEpochMs.map { ms in
            ISO8601DateFormatter().string(from: Date(timeIntervalSince1970: Double(ms) / 1000.0))
        }
        return AuthKeychainDiagnosticSnapshot(
            isAuthenticated: isAuthenticated,
            vaultReadStatus: lastVaultReadStatus,
            lastKeychainOSStatus: lastKeychainOSStatus,
            authSessionEpoch: authSessionEpoch,
            lastRefreshOutcome: lastRefreshOutcome,
            tokenExpiresAtIso: expiresIso
        )
    }

    /// Synchronizes Native shell state immediately when `SingleFlightTokenRefresher` or a bridge/upload
    /// request observes a revoked refresh session (idempotent across concurrent callers, strictly fail-closed).
    func handleSessionRevoked() {
        isFailClosedAfterLogoutOrRevoke = true
        sessionGeneration &+= 1
        explicitLogoutGeneration = sessionGeneration
        let clearStatus = vault.clear()
        lastKeychainOSStatus = clearStatus
        lastVaultReadStatus = .notFound
        lastRefreshOutcome = "revoked"
        tokenExpiresAtEpochMs = nil
        pendingRequest = nil
        let wasAuthenticated = isAuthenticated
        isAuthenticated = false
        owner = nil
        requestFitUpload = false
        if CycleKitAuthConstants.community { cloudConfig = .offlineGuest }
        displayName = ""
        lastErrorMessage = "登录状态已失效，请重新登录 CycleStop。"
        if wasAuthenticated {
            authSessionEpoch += 1
        }
        let refresher = self.tokenRefresher
        Task {
            await refresher.invalidateSession()
        }
    }

    func signIn() async {
        if let existing = activeSignInTask {
            await existing.value
            return
        }
        guard !isSigningIn, !isAuthenticated, !clearingVault else { return }
        if allowsCommunityLogin { cloudConfig = CommunitySession.configuration }
        loginScopes = CommunitySession.scopes(upload: requestFitUpload)
        isSigningIn = true
        let task = Task { @MainActor [weak self] in
            guard let self else { return }
            defer {
                self.isSigningIn = false
                self.activeSignInTask = nil
            }
            await self.performSignIn()
        }
        activeSignInTask = task
        await task.value
    }

    private func performSignIn() async {
        defer {
            if CycleKitAuthConstants.community && !isAuthenticated { cloudConfig = .offlineGuest }
        }
        lastErrorMessage = nil
        guard cloudConfig.isCloudEnabled, let platformOrigin = cloudConfig.platformOrigin else {
            lastErrorMessage = "当前为离线访客模式，未配置云端服务端点"
            return
        }
        do {
            let pending = try OAuthPkceHelper.beginLogin(
                platformOrigin: platformOrigin,
                clientId: cloudConfig.oauthClientId ?? CycleKitAuthConstants.iosStaticClientId,
                useUniversalLinkRedirect: false,
                scopes: loginScopes,
                resource: cloudConfig.oauthResource ?? CycleKitAuthConstants.defaultOAuthResource
            )
            pendingRequest = pending
            guard let authorizeUrl = URL(string: pending.authorizeUrl) else {
                throw OAuthFailure(code: .invalidUri, detail: "Invalid authorize URL")
            }
            networkCounter.record(.oauth)

            let callbackUrl: URL
            if let browser {
                callbackUrl = try await browser(authorizeUrl)
            } else {
                callbackUrl = try await withCheckedThrowingContinuation { cont in
                    let session = ASWebAuthenticationSession(
                        url: authorizeUrl,
                        callbackURLScheme: CycleKitAuthConstants.callbackURLScheme
                    ) { url, error in
                        if let error {
                            cont.resume(throwing: error)
                        } else if let url {
                            cont.resume(returning: url)
                        } else {
                            cont.resume(throwing: OAuthFailure(code: .callbackMissingCode, detail: "Missing callback URL"))
                        }
                    }
                    session.presentationContextProvider = self
                    session.prefersEphemeralWebBrowserSession = CycleKitAuthConstants.community
                    self.activeAuthSession = session
                    if !session.start() { cont.resume(throwing: OAuthErrorCode.callbackError) }
                }
            }
            activeAuthSession = nil
            try await completeLogin(with: callbackUrl.absoluteString)
        } catch let authErr as ASWebAuthenticationSessionError where authErr.code == .canceledLogin {
            activeAuthSession = nil
            pendingRequest = nil
            lastErrorMessage = nil
        } catch {
            activeAuthSession = nil
            pendingRequest = nil
            lastErrorMessage = Self.mapFriendlyAuthError(error)
        }
    }

    func handleIncomingUniversalOrSchemeURL(_ url: URL) async {
        guard !CycleKitAuthConstants.community, pendingRequest != nil else { return }
        do {
            try await completeLogin(with: url.absoluteString)
        } catch {
            lastErrorMessage = Self.mapFriendlyAuthError(error)
        }
    }

    func updateDisplayNameIfPresent(_ name: String?) {
        guard let trimmed = name?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else { return }
        displayName = trimmed
        if case .found(let existing) = vault.readResult(), existing.displayName != trimmed {
            let writeStatus = vault.write(StoredOAuthSession(
                clientId: existing.clientId,
                redirectUri: existing.redirectUri,
                accessToken: existing.accessToken,
                refreshToken: existing.refreshToken,
                expiresAtEpochMs: existing.expiresAtEpochMs,
                scopes: existing.scopes,
                issuer: existing.issuer,
                displayName: trimmed
            ))
            lastKeychainOSStatus = writeStatus
        }
    }

    private static func mapFriendlyAuthError(_ error: Error) -> String {
        if let oauthErr = error as? OAuthFailure {
            switch oauthErr.code {
            case .sessionRevoked:
                return "登录状态已失效，请重新登录 CycleStop。"
            case .refreshUnavailable, .tokenExchangeFailed:
                return "云端认证服务暂不可达，请检查网络后重试。"
            case .callbackMissingCode, .stateMismatch:
                return "授权回调校验未通过，请重新发起登录。"
            default:
                return "登录未完成，请稍后重试。"
            }
        }
        if let urlErr = error as? URLError {
            switch urlErr.code {
            case .notConnectedToInternet, .networkConnectionLost, .dataNotAllowed:
                return "当前无网络连接，请检查网络后重试（离线模式下仍可骑行）。"
            case .timedOut:
                return "连接云端超时，请稍后重试。"
            default:
                return "网络请求异常，请稍后重试。"
            }
        }
        return "登录未完成，请检查网络或稍后重试。"
    }

    func logout() async {
        // Engage fail-closed fence BEFORE any await so concurrent vault reads/reconciles cannot resurrect the session.
        isFailClosedAfterLogoutOrRevoke = true
        sessionGeneration &+= 1
        explicitLogoutGeneration = sessionGeneration
        let wasAuthenticated = isAuthenticated
        let previous = cloudConfig
        activeAuthSession?.cancel()
        clearingVault = true
        lastVaultReadStatus = .notFound
        lastRefreshOutcome = "logged_out"
        tokenExpiresAtEpochMs = nil
        isAuthenticated = false
        owner = nil
        requestFitUpload = false
        if CycleKitAuthConstants.community { cloudConfig = .offlineGuest }
        displayName = ""
        pendingRequest = nil
        lastErrorMessage = nil
        authSessionEpoch += 1
        await tokenRefresher.invalidateSession()
        let existing = wasAuthenticated ? vault.read() : nil
        lastKeychainOSStatus = vault.clear()
        clearingVault = false
        guard previous.isCloudEnabled,
              let apiOrigin = previous.apiOrigin,
              let existing, existing.matchesDistribution,
              let revokeUrl = URL(string: "\(apiOrigin)/oauth/revoke") else {
            return
        }
        var req = URLRequest(url: revokeUrl)
        req.httpMethod = "POST"
        req.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-._~"))
        let pairs = [
            ("token", existing.refreshToken),
            ("token_type_hint", "refresh_token"),
            ("client_id", existing.clientId)
        ]
        let body = pairs.map { "\($0.0)=\($0.1.addingPercentEncoding(withAllowedCharacters: allowed) ?? $0.1)" }.joined(separator: "&")
        req.httpBody = Data(body.utf8)
        networkCounter.record(.oauth)
        _ = try? await CloudTransport.shared.send(req, session: httpSession)
    }

    private func completeLogin(with callbackUri: String) async throws {
        let generation = sessionGeneration
        let (code, pending) = try CommunitySession.consume(callbackUri, pending: &pendingRequest)
        var record = try await exchangeAuthorizationCode(
            code: code, redirectUri: pending.redirectUri, codeVerifier: pending.pkce.codeVerifier
        )
        guard generation == sessionGeneration else { throw OAuthErrorCode.sessionRevoked }
        var profile: CloudAccountBootstrapInfo?
        if CycleKitAuthConstants.community {
            do {
                profile = try await CommunitySession.admittedProfile(token: record.accessToken, session: httpSession)
            } catch URLError.userAuthenticationRequired {
                guard generation == sessionGeneration else { throw OAuthErrorCode.sessionRevoked }
                record = try await tokenRefresher.rotate(record, published: false)
                guard generation == sessionGeneration else { throw OAuthErrorCode.sessionRevoked }
                profile = try await CommunitySession.admittedProfile(token: record.accessToken, session: httpSession)
            }
        }
        guard generation == sessionGeneration else { throw OAuthErrorCode.sessionRevoked }
        await tokenRefresher.invalidateSession()
        guard generation == sessionGeneration else { throw OAuthErrorCode.sessionRevoked }
        let writeStatus = vault.write(record)
        guard writeStatus == errSecSuccess else {
            await tokenRefresher.invalidateSession()
            throw OAuthErrorCode.tokenExchangeFailed
        }
        await tokenRefresher.invalidateSession(enabled: true)
        guard generation == sessionGeneration else { throw OAuthErrorCode.sessionRevoked }
        owner = profile?.userId.map { CycleKitAuthConstants.issuer + "|" + $0 }
        sessionGeneration &+= 1
        isFailClosedAfterLogoutOrRevoke = false
        lastKeychainOSStatus = writeStatus
        lastVaultReadStatus = .found
        lastRefreshOutcome = "login_completed"
        tokenExpiresAtEpochMs = record.expiresAtEpochMs
        isAuthenticated = true
        displayName = profile?.displayName ?? record.displayName ?? "骑手"
        lastErrorMessage = nil
        authSessionEpoch += 1
    }

    private func exchangeAuthorizationCode(
        code: String,
        redirectUri: String,
        codeVerifier: String
    ) async throws -> StoredOAuthSession {
        guard cloudConfig.isCloudEnabled,
              let apiOrigin = cloudConfig.apiOrigin,
              let tokenUrl = URL(string: "\(apiOrigin)/oauth/token") else {
            throw OAuthFailure(code: .invalidUri, detail: "Invalid token endpoint")
        }
        networkCounter.record(.oauth)
        var req = URLRequest(url: tokenUrl)
        req.httpMethod = "POST"
        req.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-._~"))
        let pairs = [
            ("grant_type", "authorization_code"),
            ("code", code),
            ("redirect_uri", redirectUri),
            ("client_id", CycleKitAuthConstants.iosStaticClientId),
            ("code_verifier", codeVerifier),
            ("resource", CycleKitAuthConstants.defaultOAuthResource)
        ]
        let body = pairs.map { "\($0.0)=\($0.1.addingPercentEncoding(withAllowedCharacters: allowed) ?? $0.1)" }.joined(separator: "&")
        req.httpBody = Data(body.utf8)

        let (data, response) = try await CloudTransport.shared.send(req, session: httpSession)
        guard let http = response as? HTTPURLResponse else {
            throw OAuthFailure(code: .tokenExchangeFailed, detail: "Invalid HTTP response")
        }
        if (300...399).contains(http.statusCode) {
            throw OAuthFailure(code: .redirectRefused, detail: "Token endpoint redirected")
        }
        guard (200...299).contains(http.statusCode),
              let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let accessToken = obj["access_token"] as? String,
              let refreshToken = obj["refresh_token"] as? String,
              TokenRedactor.isSafeHeaderToken(accessToken),
              TokenRedactor.isSafeHeaderToken(refreshToken) else {
            throw OAuthFailure(code: .tokenExchangeFailed, detail: "HTTP \(http.statusCode)")
        }
        let expiresIn = (obj["expires_in"] as? NSNumber)?.doubleValue ?? CycleKitAuthConstants.defaultAccessTokenTtlSeconds
        guard (0...31536000).contains(expiresIn) else { throw OAuthErrorCode.tokenExchangeFailed }
        if let scope = obj["scope"] as? String {
            loginScopes = loginScopes.filter(Set(scope.split(separator: " ").map(String.init)).contains)
        }
        return StoredOAuthSession(
            clientId: CycleKitAuthConstants.iosStaticClientId,
            redirectUri: redirectUri,
            accessToken: accessToken,
            refreshToken: refreshToken,
            expiresAtEpochMs: Int64(Date().timeIntervalSince1970 * 1000) + Int64(expiresIn * 1000),
            scopes: loginScopes,
            issuer: CycleKitAuthConstants.issuer,
            displayName: (obj["user"] as? [String: Any])?["displayName"] as? String
        )
    }

    // MARK: - ASWebAuthenticationPresentationContextProviding

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        #if canImport(UIKit)
        UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .flatMap(\.windows)
            .first(where: \.isKeyWindow) ?? ASPresentationAnchor()
        #else
        ASPresentationAnchor()
        #endif
    }
}

/// Authenticated cloud account bootstrap & athlete physiological profile client
/// (`POST /platform/api/v1/session/bootstrap` & `GET /platform/api/v1/main/athlete`)
/// with single-flight 401 refresh retry.
actor CloudAccountAndAthleteClient {
    private let tokenRefresher: SingleFlightTokenRefresher
    private let session: URLSession

    init(tokenRefresher: SingleFlightTokenRefresher) {
        self.tokenRefresher = tokenRefresher
        let cfg = URLSessionConfiguration.ephemeral
        cfg.httpShouldSetCookies = false
        cfg.timeoutIntervalForRequest = 10
        self.session = URLSession(configuration: cfg, delegate: NoRedirectSessionDelegate(), delegateQueue: nil)
    }

    func fetchBootstrapAndAthlete(apiOrigin: String) async -> (CloudAccountBootstrapInfo?, CloudAthleteProfileInfo?) {
        guard let base = EmbeddedFetchAllowlist.normalizeAllowedOrigin(apiOrigin),
              let token = try? await tokenRefresher.getValidAccessToken(forceRefresh: false),
              !token.isEmpty else {
            return (nil, nil)
        }

        async let bootstrapData: Data? = CycleKitAuthConstants.community ? nil : authedRequest(
            urlString: "\(base)/platform/api/v1/session/bootstrap",
            method: "POST",
            token: token
        )
        async let athleteData = authedRequest(
            urlString: "\(base)/platform/api/v1/main/athlete",
            method: "GET",
            token: token
        )

        let (bData, aData) = await (bootstrapData, athleteData)
        let bootstrap = bData.flatMap { CloudProfileParser.parseSessionBootstrap(jsonData: $0) }
        let athlete = aData.flatMap { CloudProfileParser.parseAthleteProfile(jsonData: $0) }
        return (bootstrap, athlete)
    }

    private func authedRequest(urlString: String, method: String, token: String) async -> Data? {
        guard let url = URL(string: urlString) else { return nil }
        var activeToken = token
        for attempt in 0..<2 {
            var req = URLRequest(url: url)
            req.httpMethod = method
            req.setValue("Bearer \(activeToken)", forHTTPHeaderField: "Authorization")
            req.setValue("application/json", forHTTPHeaderField: "Accept")
            if method == "POST" {
                req.setValue("application/json", forHTTPHeaderField: "Content-Type")
                req.httpBody = Data("{}".utf8)
            }
            guard let (data, response) = try? await CloudTransport.shared.send(req, session: session),
                  let http = response as? HTTPURLResponse else {
                return nil
            }
            if http.statusCode == 401 && attempt == 0 {
                guard let rotated = try? await tokenRefresher.refreshAfterUnauthorized(failedToken: activeToken),
                      !rotated.isEmpty else {
                    return nil
                }
                activeToken = rotated
                continue
            }
            guard (200...299).contains(http.statusCode), data.count <= 65_536 else {
                return nil
            }
            return data
        }
        return nil
    }
}
