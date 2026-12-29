import Foundation

public enum CommunitySession {
    public static var configuration: CloudRuntimeConfiguration {
        .init(buildMode: .demo, platformOrigin: CycleKitAuthConstants.defaultPlatformOrigin,
              apiOrigin: CycleKitAuthConstants.defaultApiOrigin, oauthClientId: CycleKitAuthConstants.iosStaticClientId,
              oauthResource: CycleKitAuthConstants.defaultOAuthResource)
    }

    public static func scopes(upload: Bool) -> [String] {
        CycleKitAuthConstants.defaultOAuthScopes + (CycleKitAuthConstants.community && upload ? ["write:activities"] : [])
    }

    public static func consume(_ uri: String, pending: inout PendingOAuthRequest?) throws -> (String, PendingOAuthRequest) {
        guard let request = pending else { throw OAuthErrorCode.noPendingLogin }
        pending = nil
        return (try OAuthPkceHelper.parseCallbackUri(uri, pending: request).code, request)
    }

    public static func admittedProfile(token: String, session: URLSession) async throws -> CloudAccountBootstrapInfo {
        func send(_ method: String, _ path: String) async throws -> Data {
            guard let url = URL(string: CycleKitAuthConstants.defaultApiOrigin + path) else { throw OAuthErrorCode.invalidUri }
            var request = URLRequest(url: url)
            request.httpMethod = method
            request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
            if method == "POST" {
                request.setValue("application/json", forHTTPHeaderField: "Content-Type")
                request.httpBody = Data("{}".utf8)
            }
            let (data, response) = try await CloudTransport.shared.send(request, session: session)
            if (response as? HTTPURLResponse)?.statusCode == 401 { throw URLError(.userAuthenticationRequired) }
            guard let http = response as? HTTPURLResponse, (200...299).contains(http.statusCode),
                  data.count <= 65536, http.url == url else { throw OAuthErrorCode.tokenExchangeFailed }
            return data
        }
        let result = try await send("POST", "/v1/me/admission")
        let owner = try validateAdmission(result)
        let data = try await send("GET", "/v1/me/profile")
        try validateProfile(data)
        return owner
    }

    static func positiveId(_ value: Any?) -> Bool {
        guard let text = value as? String, let number = UInt64(text) else { return false }
        return number > 0 && String(number) == text
    }

    public static func validateProfile(_ data: Data) throws {
        guard let root = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              positiveId(root["athleteId"]), positiveId(root["version"]) else { throw OAuthErrorCode.sessionRevoked }
    }

    public static func validateAdmission(_ result: Data) throws -> CloudAccountBootstrapInfo {
        guard let root = try JSONSerialization.jsonObject(with: result) as? [String: Any],
              root["status"] as? String == "ACTIVE",
              let access = root["mainAccess"] as? NSNumber, CFGetTypeID(access) == CFBooleanGetTypeID(), access.boolValue,
              root["authKind"] as? String == "community_oauth",
              root["clientCategory"] as? String == "community",
              root["clientId"] as? String == CycleKitAuthConstants.iosStaticClientId,
              let id = root["userId"] as? String, positiveId(id)
        else { throw OAuthErrorCode.sessionRevoked }
        return CloudAccountBootstrapInfo(userId: id, displayName: root["displayName"] as? String)
    }
}
