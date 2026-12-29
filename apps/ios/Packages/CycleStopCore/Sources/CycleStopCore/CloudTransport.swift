import Foundation

/// One backoff window for the API. A request already on the wire cannot be recalled.
public actor CloudTransport {
    public static let shared = CloudTransport()
    private var retryAt = Date.distantPast

    public static func allowed(_ request: URLRequest) -> Bool {
        guard let url = request.url, let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              parts.scheme == "https", parts.host == URL(string: CycleKitAuthConstants.defaultApiOrigin)?.host,
              parts.user == nil, parts.password == nil, parts.port == nil, parts.fragment == nil else { return false }
        let path = parts.percentEncodedPath
        switch request.httpMethod {
        case "POST":
            return ["/oauth/token", "/oauth/revoke", "/v1/me/admission", PendingFitUploadContract.uploadPath].contains(path)
        case "GET":
            let catalog = "/platform/api/v1/workouts/official"
            if path.hasPrefix(catalog + "/") {
                let id = String(path.dropFirst(catalog.count + 1))
                return id.wholeMatch(of: /[a-zA-Z0-9_-]+/) != nil
            }
            return ["/v1/me/profile", "/platform/api/v1/main/athlete", "/platform/api/v1/main/day-training",
                    "/platform/api/v1/main/planned-workouts", catalog].contains(path)
        default: return false
        }
    }

    public func send(_ request: URLRequest, session: URLSession) async throws -> (Data, URLResponse) {
        guard CycleKitAuthConstants.community else { return try await session.data(for: request) }
        guard Self.allowed(request) else { throw URLError(.unsupportedURL) }
        guard Date() >= retryAt || request.url?.path == "/oauth/revoke" else { throw URLError(.resourceUnavailable) }
        let (data, response) = try await session.data(for: request)
        if let http = response as? HTTPURLResponse, http.statusCode == 429 {
            let value = http.value(forHTTPHeaderField: "Retry-After") ?? ""
            let formatter = DateFormatter()
            formatter.locale = Locale(identifier: "en_US_POSIX")
            formatter.dateFormat = "EEE, dd MMM yyyy HH:mm:ss z"
            let until = formatter.date(from: value) ?? Date().addingTimeInterval(max(1, Double(value) ?? 60))
            retryAt = max(retryAt, until)
        }
        return (data, response)
    }
}
