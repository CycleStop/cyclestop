import CryptoKit
import Foundation
import Security

public enum OAuthErrorCode: String, Error, Sendable, Equatable {
    case stateMismatch = "OAUTH_STATE_MISMATCH"
    case callbackError = "OAUTH_CALLBACK_ERROR"
    case callbackMissingCode = "OAUTH_CALLBACK_MISSING_CODE"
    case noPendingLogin = "OAUTH_NO_PENDING_LOGIN"
    case redirectRefused = "OAUTH_REDIRECT_REFUSED"
    case tokenExchangeFailed = "OAUTH_TOKEN_EXCHANGE_FAILED"
    case sessionRevoked = "OAUTH_SESSION_REVOKED"
    case refreshUnavailable = "OAUTH_REFRESH_UNAVAILABLE"
    case invalidUri = "OAUTH_INVALID_URI"
}

public struct OAuthFailure: Error, Sendable, Equatable {
    public let code: OAuthErrorCode
    public let detail: String

    public init(code: OAuthErrorCode, detail: String) {
        self.code = code
        self.detail = detail
    }
}

public struct PkcePair: Sendable, Equatable, CustomStringConvertible {
    public let codeVerifier: String
    public let codeChallenge: String
    public let codeChallengeMethod: String

    public init(codeVerifier: String, codeChallenge: String, codeChallengeMethod: String = "S256") {
        self.codeVerifier = codeVerifier
        self.codeChallenge = codeChallenge
        self.codeChallengeMethod = codeChallengeMethod
    }

    public var description: String {
        "PkcePair(codeVerifier=[REDACTED], codeChallenge=\(codeChallenge), method=\(codeChallengeMethod))"
    }
}

public struct PendingOAuthRequest: Sendable, Equatable, CustomStringConvertible {
    public let state: String
    public let pkce: PkcePair
    public let redirectUri: String
    public let authorizeUrl: String
    public let createdAtEpochMs: Int64

    public init(
        state: String,
        pkce: PkcePair,
        redirectUri: String,
        authorizeUrl: String,
        createdAtEpochMs: Int64
    ) {
        self.state = state
        self.pkce = pkce
        self.redirectUri = redirectUri
        self.authorizeUrl = authorizeUrl
        self.createdAtEpochMs = createdAtEpochMs
    }

    public var description: String {
        "PendingOAuthRequest(redirectUri=\(redirectUri), stateLen=\(state.count), createdAt=\(createdAtEpochMs))"
    }
}

public struct ValidatedOAuthCallback: Sendable, Equatable {
    public let code: String
    public let state: String
}

/// Pure RFC 7636 PKCE S256 & OAuth 2.1 request/callback helper.
public enum OAuthPkceHelper {
    public static let supportedRedirectUris: Set<String> = [
        CycleKitAuthConstants.primaryRedirectUri,
        CycleKitAuthConstants.fallbackRedirectUri
    ]

    public static func base64UrlNoPadding(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    public static func randomBytes(count: Int) -> Data {
        var bytes = [UInt8](repeating: 0, count: count)
        let status = SecRandomCopyBytes(kSecRandomDefault, count, &bytes)
        if status == errSecSuccess {
            return Data(bytes)
        }
        // Deterministic-safe fallback using SystemRandomNumberGenerator if SecRandom fails in sandbox
        var rng = SystemRandomNumberGenerator()
        for i in 0..<count {
            bytes[i] = UInt8.random(in: 0...255, using: &rng)
        }
        return Data(bytes)
    }

    public static func generatePkcePair(verifierBytes: Data? = nil) -> PkcePair {
        let raw = verifierBytes ?? randomBytes(count: 32)
        let codeVerifier = base64UrlNoPadding(raw)
        let digest = Data(SHA256.hash(data: Data(codeVerifier.utf8)))
        let codeChallenge = base64UrlNoPadding(digest)
        return PkcePair(codeVerifier: codeVerifier, codeChallenge: codeChallenge, codeChallengeMethod: "S256")
    }

    public static func verifyPkceS256(codeVerifier: String, expectedCodeChallenge: String) -> Bool {
        guard (43...128).contains(codeVerifier.count) else { return false }
        let digest = Data(SHA256.hash(data: Data(codeVerifier.utf8)))
        let computed = base64UrlNoPadding(digest)
        return constantTimeEquals(computed, expectedCodeChallenge)
    }

    public static func generateState(stateBytes: Data? = nil) -> String {
        base64UrlNoPadding(stateBytes ?? randomBytes(count: 32))
    }

    public static func constantTimeEquals(_ a: String, _ b: String) -> Bool {
        let bytesA = Array(a.utf8)
        let bytesB = Array(b.utf8)
        guard bytesA.count == bytesB.count else { return false }
        var diff: UInt8 = 0
        for i in 0..<bytesA.count {
            diff |= (bytesA[i] ^ bytesB[i])
        }
        return diff == 0
    }

    /// Builds a first-party OAuth 2.1 PKCE `/oauth/authorize` request.
    /// Defaults to `cn.cyclestop.cyclekit://oauth/callback` so `ASWebAuthenticationSession` works
    /// with zero Platform changes even before Universal Links (`apple-app-site-association`) is live.
    public static func beginLogin(
        platformOrigin: String = CycleKitAuthConstants.defaultPlatformOrigin,
        clientId: String = CycleKitAuthConstants.iosStaticClientId,
        useUniversalLinkRedirect: Bool = false,
        scopes: [String] = CycleKitAuthConstants.defaultOAuthScopes,
        resource: String = CycleKitAuthConstants.defaultOAuthResource,
        nowEpochMs: Int64 = Int64(Date().timeIntervalSince1970 * 1000),
        pkceOverride: PkcePair? = nil,
        stateOverride: String? = nil
    ) throws -> PendingOAuthRequest {
        guard let normalizedOrigin = EmbeddedFetchAllowlist.normalizeAllowedOrigin(platformOrigin, allowLoopbackHttp: false) else {
            throw OAuthFailure(code: .invalidUri, detail: "platformOrigin must be a valid HTTPS origin")
        }
        let pkce = pkceOverride ?? generatePkcePair()
        let state = stateOverride ?? generateState()
        let redirectUri = useUniversalLinkRedirect
            ? CycleKitAuthConstants.primaryRedirectUri
            : CycleKitAuthConstants.fallbackRedirectUri

        var components = URLComponents(string: "\(normalizedOrigin)/oauth/authorize")!
        components.queryItems = [
            URLQueryItem(name: "response_type", value: "code"),
            URLQueryItem(name: "client_id", value: clientId),
            URLQueryItem(name: "redirect_uri", value: redirectUri),
            URLQueryItem(name: "scope", value: scopes.joined(separator: " ")),
            URLQueryItem(name: "state", value: state),
            URLQueryItem(name: "code_challenge", value: pkce.codeChallenge),
            URLQueryItem(name: "code_challenge_method", value: pkce.codeChallengeMethod),
            URLQueryItem(name: "resource", value: resource)
        ]
        guard let urlStr = components.string else {
            throw OAuthFailure(code: .invalidUri, detail: "Failed to build authorize URL")
        }
        return PendingOAuthRequest(
            state: state,
            pkce: pkce,
            redirectUri: redirectUri,
            authorizeUrl: urlStr,
            createdAtEpochMs: nowEpochMs
        )
    }

    public static func isAllowedCallbackUri(_ candidate: String, expectedRedirectUri: String) -> Bool {
        guard supportedRedirectUris.contains(expectedRedirectUri) else { return false }
        return !candidate.contains("#") && candidate.split(separator: "?", maxSplits: 1).first.map(String.init) == expectedRedirectUri
    }

    public static func parseCallbackUri(
        _ callbackUriString: String,
        pending: PendingOAuthRequest
    ) throws -> ValidatedOAuthCallback {
        guard isAllowedCallbackUri(callbackUriString, expectedRedirectUri: pending.redirectUri) else {
            throw OAuthFailure(code: .invalidUri, detail: "Callback URI does not match expected redirect_uri")
        }
        guard let components = URLComponents(string: callbackUriString) else {
            throw OAuthFailure(code: .invalidUri, detail: "Malformed callback URI")
        }
        let query = Dictionary(
            (components.queryItems ?? []).map { ($0.name, $0.value ?? "") },
            uniquingKeysWith: { _, latest in latest }
        )
        guard query.count == components.queryItems?.count else {
            throw OAuthFailure(code: .invalidUri, detail: "Duplicate callback parameter")
        }
        if let err = query["error"]?.trimmingCharacters(in: .whitespacesAndNewlines), !err.isEmpty {
            let desc = query["error_description"]?.trimmingCharacters(in: .whitespacesAndNewlines)
            let message = (desc?.isEmpty == false ? desc! : err)
            throw OAuthFailure(code: .callbackError, detail: TokenRedactor.redactLogText(message))
        }
        guard let returnedState = query["state"],
              !returnedState.isEmpty,
              constantTimeEquals(returnedState, pending.state) else {
            throw OAuthFailure(code: .stateMismatch, detail: "OAuth state verification failed")
        }
        guard let code = query["code"]?.trimmingCharacters(in: .whitespacesAndNewlines), !code.isEmpty else {
            throw OAuthFailure(code: .callbackMissingCode, detail: "Missing authorization code")
        }
        return ValidatedOAuthCallback(code: code, state: returnedState)
    }
}
