import CycleStopCore
import Foundation
import WebKit

/// Weak wrapper preventing `WKUserContentController` from retaining the bridge controller.
final class WeakScriptMessageHandler: NSObject, WKScriptMessageHandler {
    private weak var delegate: WKScriptMessageHandler?

    init(delegate: WKScriptMessageHandler) {
        self.delegate = delegate
    }

    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage
    ) {
        delegate?.userContentController(userContentController, didReceive: message)
    }
}

/// M-Auth-B controlled native `fetch` proxy bridge for iPadOS `WKWebView`.
///
/// Security invariants:
/// - Validates `message.frameInfo.isMainFrame == true` and `securityOrigin` against allowlist.
/// - Enforces exact path allowlist via `EmbeddedFetchAllowlist` (`/platform/api/v1/*`, `/agent/*`,
///   `/platform/auth/v1/*`, `/dashboard/api/v1/snapshot`).
/// - Strips untrusted JS headers (`Authorization`, `Cookie`, `Host`, `Origin`) and injects
///   `Bearer cs_oat_*` from `SingleFlightTokenRefresher` exclusively in native Swift code.
/// - Raw access/refresh tokens never enter WKWebView JS, cookies, or DOM storage.
/// - Supports JSON, `FormData` multipart uploads (`.fit` files), `AbortSignal` task cancellation,
///   and ETag / `If-None-Match` / `304`.
@MainActor
final class NativeFetchProxyBridge: NSObject, WKScriptMessageHandler {
    private let tokenRefresher: SingleFlightTokenRefresher
    private let hasSessionProvider: () -> Bool
    private var originConfig: PlatformOriginConfiguration
    private let session: URLSession
    private let noRedirectDelegate = NoRedirectSessionDelegate()

    private var inFlightTasks: [String: URLSessionDataTask] = [:]
    private var abortedIds: Set<String> = []
    private let maxResponseBodyBytes = 25 * 1024 * 1024
    /// Fixed-capacity O(1) diagnostic ring buffer storing sanitized fetch summaries (path/status/errorCode/durationMs, zero tokens).
    private var fetchDiagnosticsRing = BoundedRingBuffer<BridgeFetchDiagnosticEntry>(
        capacity: SupportFeedbackConstants.defaultDiagnosticRingCapacity
    )
    private(set) var lastBootstrapStatus: String?

    weak var replyWebView: WKWebView?
    /// Optional reply sink for unit tests so bridge responses can be asserted without a live `WKWebView`.
    var testReplySink: (([String: Any]) -> Void)?

    // Bridge v2 host callbacks
    var onSyncTheme: ((String) -> Void)?
    var onOverlayState: ((String, Bool) -> Void)?
    var onNavigateChannel: ((String, String?) -> Void)?
    var onOpenActivityReview: ((String) -> Void)?
    var onOpenTopSheet: ((String) -> Void)?
    var onOpenExternal: ((String) -> Void)?
    var onRequestReauth: (() -> Void)?
    var onSessionRevoked: (() -> Void)?
    var onRequestLogout: (() -> Void)?
    var onLocalRideActionAsync: ((String, String) async -> LocalRideActionBridgeOutcome)?

    init(
        tokenRefresher: SingleFlightTokenRefresher,
        hasSessionProvider: @escaping () -> Bool,
        originConfig: PlatformOriginConfiguration,
        session: URLSession? = nil
    ) {
        self.tokenRefresher = tokenRefresher
        self.hasSessionProvider = hasSessionProvider
        self.originConfig = originConfig

        if let session {
            self.session = session
        } else {
            let cfg = URLSessionConfiguration.ephemeral
            cfg.httpShouldSetCookies = false
            cfg.httpCookieAcceptPolicy = .never
            cfg.requestCachePolicy = .reloadIgnoringLocalCacheData
            cfg.timeoutIntervalForRequest = 15
            cfg.timeoutIntervalForResource = 90
            self.session = URLSession(configuration: cfg, delegate: noRedirectDelegate, delegateQueue: nil)
        }
        super.init()
    }

    func updateOriginConfig(_ config: PlatformOriginConfiguration) {
        cancelAll()
        originConfig = config
    }

    func cancelAll() {
        for (id, task) in inFlightTasks {
            abortedIds.insert(id)
            task.cancel()
        }
        inFlightTasks.removeAll()
    }

    // MARK: - WKScriptMessageHandler

    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage
    ) {
        let isMainFrame = message.frameInfo.isMainFrame
        let origin = message.frameInfo.securityOrigin
        let portSuffix: String
        if (origin.protocol == "https" && (origin.port == 0 || origin.port == 443)) ||
            (origin.protocol == "http" && (origin.port == 0 || origin.port == 80)) {
            portSuffix = ""
        } else {
            portSuffix = ":\(origin.port)"
        }
        let sourceOrigin = "\(origin.protocol)://\(origin.host)\(portSuffix)"
        guard let rawBody = message.body as? String else { return }
        handleWebMessage(rawMessage: rawBody, sourceOrigin: sourceOrigin, isMainFrame: isMainFrame)
    }

    private func handleWebMessage(rawMessage: String, sourceOrigin: String, isMainFrame: Bool) {
        guard let data = rawMessage.data(using: .utf8),
              let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
            return
        }
        let requestId = (json["id"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let type = (json["type"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""

        let originAllowed = isMainFrame && EmbeddedFetchAllowlist.isAllowedWebMessageOrigin(
            sourceOrigin: sourceOrigin,
            allowedOrigins: originConfig.allowedMessageOrigins,
            allowLoopbackHttp: originConfig.allowLoopbackHttp,
            allowLanDebugHost: originConfig.allowLanDebugHost
        )
        guard originAllowed else {
            if !requestId.isEmpty {
                sendReply(["type": "fetch_error", "id": requestId, "code": "FORBIDDEN_ORIGIN", "message": "Untrusted origin or frame"])
            }
            return
        }

        switch type {
        case "ping":
            sendReply([
                "type": "pong",
                "id": requestId,
                "bridgeVersion": CycleKitAuthConstants.bridgeVersion,
                "authMode": "M-Auth-B",
                "platform": "ios",
                "hasSession": hasSessionProvider()
            ])
        case "abort":
            guard !requestId.isEmpty else { return }
            abortedIds.insert(requestId)
            inFlightTasks.removeValue(forKey: requestId)?.cancel()
        case "fetch":
            Task { await handleFetch(requestId: requestId, payload: json) }
        case "bridge_action":
            handleBridgeAction(requestId: requestId, json: json)
        default:
            if !requestId.isEmpty {
                sendReply(["type": "fetch_error", "id": requestId, "code": "INVALID_REQUEST", "message": "Unsupported message type"])
            }
        }
    }

    func processFetchForTesting(requestId: String, payload: [String: Any]) async {
        await handleFetch(requestId: requestId, payload: payload)
    }

    func processBridgeActionForTesting(requestId: String, json: [String: Any]) {
        handleBridgeAction(requestId: requestId, json: json)
    }

    private func sendUnauthenticatedFetchResponse(requestId: String) {
        sendReply([
            "type": "fetch_response",
            "id": requestId,
            "ok": false,
            "status": 401,
            "statusText": HTTPURLResponse.localizedString(forStatusCode: 401),
            "headers": ["content-type": "application/json; charset=utf-8"],
            "isBinary": false,
            "bodyText": #"{"error":{"code":"UNAUTHENTICATED","message":"OAuth session revoked or unavailable"}}"#
        ])
    }

    func recentFetchDiagnostics() -> [BridgeFetchDiagnosticEntry] {
        fetchDiagnosticsRing.snapshot()
    }

    /// Clears all buffered bridge fetch summaries and bootstrap status on logout/revocation
    /// so cross-account records never bleed into subsequent sessions or diagnostic bundles.
    func clearDiagnostics() {
        fetchDiagnosticsRing.clear()
        lastBootstrapStatus = nil
    }

    private func recordFetchDiagnostic(
        method: String,
        path: String,
        status: Int?,
        startUptimeNs: UInt64,
        errorCode: String? = nil
    ) {
        let elapsedNs = DispatchTime.now().uptimeNanoseconds &- startUptimeNs
        let durationMs = Int(elapsedNs / 1_000_000)
        let cleanPath = TokenRedactor.redactPathIdentifiers(path)
        let cleanMethod = method.isEmpty ? "GET" : method.uppercased()
        let entry = BridgeFetchDiagnosticEntry(
            timestampIso: ISO8601DateFormatter().string(from: Date()),
            method: cleanMethod,
            path: cleanPath,
            status: status,
            durationMs: durationMs,
            errorCode: errorCode
        )
        fetchDiagnosticsRing.append(entry)
        if cleanPath == "/platform/api/v1/session/bootstrap" {
            if let status {
                lastBootstrapStatus = "HTTP \(status)"
            } else if let errorCode {
                lastBootstrapStatus = errorCode
            }
        }
    }

    private static func sanitizedPathOnly(from rawUrl: String?) -> String {
        guard let rawUrl, !rawUrl.isEmpty else { return "/" }
        if let components = URLComponents(string: rawUrl), !components.path.isEmpty {
            return TokenRedactor.redactPathIdentifiers(components.path)
        }
        let withoutQuery = String(rawUrl.split(separator: "?", maxSplits: 1).first ?? Substring(rawUrl))
        return TokenRedactor.redactPathIdentifiers(withoutQuery)
    }

    private func handleFetch(requestId: String, payload: [String: Any]) async {
        guard !requestId.isEmpty, requestId.count <= 128 else { return }
        let startUptimeNs = DispatchTime.now().uptimeNanoseconds
        let rawUrl = payload["url"] as? String
        let rawMethod = ((payload["method"] as? String) ?? "GET").trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        guard let resolvedUrl = EmbeddedFetchAllowlist.resolveAllowedFetchUrl(
            rawUrl: rawUrl,
            baseOrigin: originConfig.apiUpstreamOrigin,
            allowedOrigins: originConfig.allowedMessageOrigins,
            allowLoopbackHttp: originConfig.allowLoopbackHttp,
            allowLanDebugHost: originConfig.allowLanDebugHost
        ), let url = URL(string: resolvedUrl) else {
            recordFetchDiagnostic(
                method: rawMethod,
                path: Self.sanitizedPathOnly(from: rawUrl),
                status: nil,
                startUptimeNs: startUptimeNs,
                errorCode: "FORBIDDEN_TARGET"
            )
            sendReply(["type": "fetch_error", "id": requestId, "code": "FORBIDDEN_TARGET", "message": "Target URL is outside M-Auth-B allowlist"])
            return
        }

        let sanitizedPath = Self.sanitizedPathOnly(from: resolvedUrl)
        let method = rawMethod
        guard ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"].contains(method) else {
            recordFetchDiagnostic(method: method, path: sanitizedPath, status: nil, startUptimeNs: startUptimeNs, errorCode: "INVALID_REQUEST")
            sendReply(["type": "fetch_error", "id": requestId, "code": "INVALID_REQUEST", "message": "Method not allowed"])
            return
        }

        let rawHeaders = payload["headers"] as? [String: String] ?? [:]
        var safeHeaders = EmbeddedFetchAllowlist.sanitizeRequestHeaders(rawHeaders)

        let bodyData: Data?
        do {
            let built = try buildRequestBody(method: method, payload: payload, headers: &safeHeaders)
            bodyData = built
        } catch {
            recordFetchDiagnostic(method: method, path: sanitizedPath, status: nil, startUptimeNs: startUptimeNs, errorCode: "INVALID_REQUEST")
            sendReply(["type": "fetch_error", "id": requestId, "code": "INVALID_REQUEST", "message": error.localizedDescription])
            return
        }

        let shouldInjectBearer = EmbeddedFetchAllowlist.shouldInjectBearerToken(
            rawUrl: resolvedUrl,
            baseOrigin: originConfig.apiUpstreamOrigin,
            allowedOrigins: originConfig.allowedMessageOrigins,
            allowLoopbackHttp: originConfig.allowLoopbackHttp,
            allowLanDebugHost: originConfig.allowLanDebugHost
        )

        var accessToken: String?
        if shouldInjectBearer {
            do {
                accessToken = try await tokenRefresher.getValidAccessToken(
                    forceRefresh: false,
                    trigger: "native_fetch_bridge"
                )
            } catch let failure as OAuthFailure where failure.code == .sessionRevoked {
                onSessionRevoked?()
                recordFetchDiagnostic(method: method, path: sanitizedPath, status: 401, startUptimeNs: startUptimeNs, errorCode: "SESSION_REVOKED")
                sendUnauthenticatedFetchResponse(requestId: requestId)
                return
            } catch {
                // Never issue a headless unauthenticated request when token refresh fails transiently
                // (URLError / 5xx / .refreshUnavailable). Surface NETWORK_ERROR so the SPA shows a retryable state.
                recordFetchDiagnostic(method: method, path: sanitizedPath, status: nil, startUptimeNs: startUptimeNs, errorCode: "NETWORK_ERROR")
                sendReply([
                    "type": "fetch_error",
                    "id": requestId,
                    "code": "NETWORK_ERROR",
                    "message": TokenRedactor.redactLogText(error.localizedDescription)
                ])
                return
            }
            guard let token = accessToken, !token.isEmpty else {
                recordFetchDiagnostic(method: method, path: sanitizedPath, status: 401, startUptimeNs: startUptimeNs, errorCode: "UNAUTHENTICATED")
                sendUnauthenticatedFetchResponse(requestId: requestId)
                return
            }
        }

        if abortedIds.remove(requestId) != nil {
            recordFetchDiagnostic(method: method, path: sanitizedPath, status: nil, startUptimeNs: startUptimeNs, errorCode: "ABORTED")
            sendReply(["type": "fetch_error", "id": requestId, "code": "ABORTED", "message": "Request aborted"])
            return
        }

        do {
            var (data, httpRes) = try await executeCall(
                requestId: requestId,
                url: url,
                method: method,
                headers: safeHeaders,
                body: bodyData,
                accessToken: accessToken
            )

            // Single-flight transparent retry on HTTP 401 (never swallow `.sessionRevoked` or transient errors)
            if shouldInjectBearer, httpRes.statusCode == 401, let failed = accessToken, !abortedIds.contains(requestId) {
                do {
                    guard let rotated = try await tokenRefresher.refreshAfterUnauthorized(
                        failedToken: failed,
                        trigger: "native_fetch_bridge_401"
                    ), !rotated.isEmpty else {
                        onSessionRevoked?()
                        recordFetchDiagnostic(method: method, path: sanitizedPath, status: 401, startUptimeNs: startUptimeNs, errorCode: "SESSION_REVOKED")
                        sendUnauthenticatedFetchResponse(requestId: requestId)
                        return
                    }
                    if abortedIds.remove(requestId) != nil {
                        recordFetchDiagnostic(method: method, path: sanitizedPath, status: nil, startUptimeNs: startUptimeNs, errorCode: "ABORTED")
                        sendReply(["type": "fetch_error", "id": requestId, "code": "ABORTED", "message": "Request aborted"])
                        return
                    }
                    (data, httpRes) = try await executeCall(
                        requestId: requestId,
                        url: url,
                        method: method,
                        headers: safeHeaders,
                        body: bodyData,
                        accessToken: rotated
                    )
                } catch let failure as OAuthFailure where failure.code == .sessionRevoked {
                    onSessionRevoked?()
                    recordFetchDiagnostic(method: method, path: sanitizedPath, status: 401, startUptimeNs: startUptimeNs, errorCode: "SESSION_REVOKED")
                    sendUnauthenticatedFetchResponse(requestId: requestId)
                    return
                } catch let urlErr as URLError where urlErr.code == .cancelled {
                    recordFetchDiagnostic(method: method, path: sanitizedPath, status: nil, startUptimeNs: startUptimeNs, errorCode: "ABORTED")
                    sendReply(["type": "fetch_error", "id": requestId, "code": "ABORTED", "message": "The operation was aborted"])
                    return
                } catch {
                    recordFetchDiagnostic(method: method, path: sanitizedPath, status: nil, startUptimeNs: startUptimeNs, errorCode: "NETWORK_ERROR")
                    sendReply([
                        "type": "fetch_error",
                        "id": requestId,
                        "code": "NETWORK_ERROR",
                        "message": TokenRedactor.redactLogText(error.localizedDescription)
                    ])
                    return
                }
            }

            if (300...399).contains(httpRes.statusCode) && httpRes.statusCode != 304 {
                recordFetchDiagnostic(method: method, path: sanitizedPath, status: httpRes.statusCode, startUptimeNs: startUptimeNs, errorCode: "REDIRECT_REFUSED")
                sendReply(["type": "fetch_error", "id": requestId, "code": "REDIRECT_REFUSED", "message": "Redirects are not permitted"])
                return
            }
            if data.count > maxResponseBodyBytes {
                recordFetchDiagnostic(method: method, path: sanitizedPath, status: httpRes.statusCode, startUptimeNs: startUptimeNs, errorCode: "RESPONSE_TOO_LARGE")
                sendReply(["type": "fetch_error", "id": requestId, "code": "RESPONSE_TOO_LARGE", "message": "Response exceeds bridge limit"])
                return
            }

            var outHeaders: [String: String] = [:]
            for (k, v) in httpRes.allHeaderFields {
                let name = String(describing: k).lowercased()
                if EmbeddedFetchAllowlist.isStrippedResponseHeader(name) { continue }
                outHeaders[name] = String(describing: v)
            }

            let status = httpRes.statusCode
            recordFetchDiagnostic(
                method: method,
                path: sanitizedPath,
                status: status,
                startUptimeNs: startUptimeNs,
                errorCode: (200...399).contains(status) ? nil : "HTTP_\(status)"
            )
            let noBody = (status == 204 || status == 205 || status == 304)
            let contentType = (outHeaders["content-type"] ?? "").lowercased()
            let isTextual = contentType.isEmpty ||
                contentType.hasPrefix("text/") ||
                contentType.contains("json") ||
                contentType.contains("xml") ||
                contentType.contains("javascript")

            var reply: [String: Any] = [
                "type": "fetch_response",
                "id": requestId,
                "ok": (200...299).contains(status),
                "status": status,
                "statusText": HTTPURLResponse.localizedString(forStatusCode: status),
                "headers": outHeaders
            ]
            if noBody {
                reply["isBinary"] = false
                reply["bodyText"] = ""
            } else if isTextual {
                reply["isBinary"] = false
                reply["bodyText"] = String(data: data, encoding: .utf8) ?? ""
            } else {
                reply["isBinary"] = true
                reply["bodyBase64"] = data.base64EncodedString()
            }
            sendReply(reply)
        } catch let urlErr as URLError where urlErr.code == .cancelled {
            recordFetchDiagnostic(method: method, path: sanitizedPath, status: nil, startUptimeNs: startUptimeNs, errorCode: "ABORTED")
            sendReply(["type": "fetch_error", "id": requestId, "code": "ABORTED", "message": "The operation was aborted"])
        } catch {
            recordFetchDiagnostic(method: method, path: sanitizedPath, status: nil, startUptimeNs: startUptimeNs, errorCode: "NETWORK_ERROR")
            sendReply(["type": "fetch_error", "id": requestId, "code": "NETWORK_ERROR", "message": TokenRedactor.redactLogText(error.localizedDescription)])
        }

        inFlightTasks.removeValue(forKey: requestId)
        abortedIds.remove(requestId)
    }

    private func executeCall(
        requestId: String,
        url: URL,
        method: String,
        headers: [String: String],
        body: Data?,
        accessToken: String?
    ) async throws -> (Data, HTTPURLResponse) {
        var req = URLRequest(url: url)
        req.httpMethod = method
        req.httpBody = body
        req.httpShouldHandleCookies = false
        for (k, v) in headers {
            req.setValue(v, forHTTPHeaderField: k)
        }
        if TokenRedactor.isSafeHeaderToken(accessToken), let token = accessToken {
            req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }

        return try await withCheckedThrowingContinuation { cont in
            let task = session.dataTask(with: req) { [weak self] data, response, error in
                Task { @MainActor in
                    self?.inFlightTasks.removeValue(forKey: requestId)
                }
                if let error {
                    cont.resume(throwing: error)
                    return
                }
                guard let httpRes = response as? HTTPURLResponse else {
                    cont.resume(throwing: URLError(.badServerResponse))
                    return
                }
                cont.resume(returning: (data ?? Data(), httpRes))
            }
            inFlightTasks[requestId] = task
            if abortedIds.contains(requestId) {
                inFlightTasks.removeValue(forKey: requestId)
                task.cancel()
            } else {
                task.resume()
            }
        }
    }

    private func buildRequestBody(
        method: String,
        payload: [String: Any],
        headers: inout [String: String]
    ) throws -> Data? {
        if method == "GET" || method == "HEAD" { return nil }
        let bodyType = ((payload["bodyType"] as? String) ?? "none").lowercased()
        switch bodyType {
        case "", "none":
            return nil
        case "text":
            let text = (payload["body"] as? String) ?? ""
            return Data(text.utf8)
        case "base64":
            let b64 = (payload["body"] as? String) ?? ""
            guard let decoded = Data(base64Encoded: b64) else {
                throw NSError(domain: "NativeFetchProxyBridge", code: 1, userInfo: [NSLocalizedDescriptionKey: "Invalid base64 body"])
            }
            return decoded
        case "multipart":
            guard let parts = payload["multipart"] as? [[String: Any]], !parts.isEmpty else {
                throw NSError(domain: "NativeFetchProxyBridge", code: 2, userInfo: [NSLocalizedDescriptionKey: "Empty multipart body"])
            }
            let boundary = "CycleStopBoundary-\(UUID().uuidString)"
            var out = Data()
            for part in parts {
                let name = ((part["name"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                let kind = ((part["kind"] as? String) ?? "text").lowercased()
                out.append(Data("--\(boundary)\r\n".utf8))
                if kind == "file" {
                    let filename = ((part["filename"] as? String) ?? "upload.bin")
                        .replacingOccurrences(of: "\"", with: "_")
                    let contentType = (part["contentType"] as? String) ?? "application/octet-stream"
                    out.append(Data("Content-Disposition: form-data; name=\"\(name)\"; filename=\"\(filename)\"\r\n".utf8))
                    out.append(Data("Content-Type: \(contentType)\r\n\r\n".utf8))
                    if let chunks = part["chunks"] as? [String] {
                        for chunk in chunks {
                            guard let decoded = Data(base64Encoded: chunk) else {
                                throw NSError(domain: "NativeFetchProxyBridge", code: 3, userInfo: [NSLocalizedDescriptionKey: "Invalid multipart base64 chunk"])
                            }
                            out.append(decoded)
                        }
                    } else if let b64 = part["base64"] as? String, let decoded = Data(base64Encoded: b64) {
                        out.append(decoded)
                    }
                    out.append(Data("\r\n".utf8))
                } else {
                    let value = (part["value"] as? String) ?? ""
                    out.append(Data("Content-Disposition: form-data; name=\"\(name)\"\r\n\r\n\(value)\r\n".utf8))
                }
            }
            out.append(Data("--\(boundary)--\r\n".utf8))
            headers = headers.filter { $0.key.lowercased() != "content-type" }
            headers["Content-Type"] = "multipart/form-data; boundary=\(boundary)"
            return out
        default:
            throw NSError(domain: "NativeFetchProxyBridge", code: 4, userInfo: [NSLocalizedDescriptionKey: "Unsupported bodyType"])
        }
    }

    private func handleBridgeAction(requestId: String, json: [String: Any]) {
        let action = ((json["action"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let payload = json["payload"] as? [String: Any] ?? [:]
        switch action {
        case "syncTheme":
            if let theme = payload["theme"] as? String, theme == "light" || theme == "dark" {
                onSyncTheme?(theme)
            }
        case "notifyOverlayState":
            if let channel = payload["channel"] as? String, let open = payload["open"] as? Bool {
                onOverlayState?(channel, open)
            }
        case "navigateChannel":
            if let channel = payload["channel"] as? String {
                let subRoute = payload["subRoute"] as? String
                onNavigateChannel?(channel, subRoute)
            }
        case "openActivityReview":
            let activityId = ((payload["activityId"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            guard PendingFitUploadContract.isValidCloudActivityId(activityId) || PendingFitUploadStore.isSafeActivityId(activityId) else {
                if !requestId.isEmpty {
                    sendReply(["type": "bridge_action_result", "id": requestId, "ok": false, "error": "INVALID_ACTIVITY_ID"])
                }
                return
            }
            onOpenActivityReview?(activityId)
        case "openTopSheet":
            let tab = (payload["tab"] as? String) ?? "pulse"
            onOpenTopSheet?(tab)
        case "openExternal":
            if let url = payload["url"] as? String, EmbeddedFetchAllowlist.isAllowedHttpsExternalUrl(url) {
                onOpenExternal?(url)
            }
        case "localRideAction":
            let rideAction = ((payload["action"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            let allowedActions: Set<String> = ["upload", "delete", "export"]
            guard allowedActions.contains(rideAction) else {
                if !requestId.isEmpty {
                    sendReply(["type": "bridge_action_result", "id": requestId, "ok": false, "error": "INVALID_LOCAL_RIDE_ACTION"])
                }
                return
            }
            let activityId = ((payload["activityId"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            guard PendingFitUploadStore.isSafeActivityId(activityId) else {
                if !requestId.isEmpty {
                    sendReply(["type": "bridge_action_result", "id": requestId, "ok": false, "error": "INVALID_ACTIVITY_ID"])
                }
                return
            }
            Task { @MainActor [weak self] in
                guard let self else { return }
                let outcome: LocalRideActionBridgeOutcome
                if let handler = self.onLocalRideActionAsync {
                    outcome = await handler(rideAction, activityId)
                } else {
                    outcome = .failed(code: "LOCAL_RIDE_ACTION_UNAVAILABLE", message: "本地活动操作处理器未就绪")
                }
                guard !requestId.isEmpty else { return }
                if outcome.ok {
                    var reply: [String: Any] = ["type": "bridge_action_result", "id": requestId, "ok": true]
                    if let status = outcome.status {
                        reply["result"] = ["ok": true, "status": status, "activityId": activityId]
                    }
                    self.sendReply(reply)
                } else {
                    var reply: [String: Any] = [
                        "type": "bridge_action_result",
                        "id": requestId,
                        "ok": false,
                        "error": outcome.errorCode ?? "LOCAL_RIDE_ACTION_FAILED"
                    ]
                    if let msg = outcome.message, !msg.isEmpty {
                        reply["message"] = msg
                    }
                    self.sendReply(reply)
                }
            }
            return
        case "requestReauth":
            onRequestReauth?()
        case "requestLogout":
            onRequestLogout?()
        default:
            break
        }
        if !requestId.isEmpty {
            sendReply(["type": "bridge_action_result", "id": requestId, "ok": true])
        }
    }

    private func sendReply(_ payload: [String: Any]) {
        if let testReplySink {
            testReplySink(payload)
        }
        guard let webView = replyWebView,
              let data = try? JSONSerialization.data(withJSONObject: payload),
              let jsonStr = String(data: data, encoding: .utf8),
              let quoted = Self.jsStringLiteral(jsonStr) else {
            return
        }
        webView.evaluateJavaScript("window.\(CycleKitAuthConstants.javaScriptSymbolPrefix)AuthBridgeReceive && window.\(CycleKitAuthConstants.javaScriptSymbolPrefix)AuthBridgeReceive(\(quoted));")
    }

    static func jsStringLiteral(_ raw: String) -> String? {
        guard let data = try? JSONSerialization.data(withJSONObject: [raw]),
              let arr = String(data: data, encoding: .utf8),
              arr.count >= 2 else {
            return nil
        }
        return String(arr.dropFirst().dropLast())
    }

    /// Document-start JavaScript injected via `WKUserScript(.atDocumentStart, forMainFrameOnly: true)`
    /// exposing frozen `window.cyclestopDesktop` (Bridge v2, `platform: 'ios'`, `authMode: 'M-Auth-B'`)
    /// and a distribution-specific native fetch function. Zero tokens ever touch JavaScript.
    static func buildDocumentStartScript(handlerName: String = CycleKitAuthConstants.webMessageBridgeName) -> String {
        """
        (function() {
          'use strict';
          if (window.\(CycleKitAuthConstants.javaScriptSymbolPrefix)AuthBridgeInitialized) return;
          if (!window.webkit || !window.webkit.messageHandlers || !window.webkit.messageHandlers['\(handlerName)']) return;
          window.\(CycleKitAuthConstants.javaScriptSymbolPrefix)AuthBridgeInitialized = true;

          var handler = window.webkit.messageHandlers['\(handlerName)'];
          var nextSeq = 1;
          var pending = new Map();

          function makeAbortError() {
            try { return new DOMException('The operation was aborted.', 'AbortError'); }
            catch (_) {
              var err = new Error('The operation was aborted.');
              err.name = 'AbortError';
              return err;
            }
          }

          function arrayBufferToBase64Chunks(buffer) {
            var bytes = new Uint8Array(buffer);
            var chunkSize = 24576;
            var chunks = [];
            for (var offset = 0; offset < bytes.length; offset += chunkSize) {
              var slice = bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length));
              var binary = '';
              for (var i = 0; i < slice.length; i++) binary += String.fromCharCode(slice[i]);
              chunks.push(btoa(binary));
            }
            return chunks;
          }

          function base64ToUint8Array(base64) {
            if (!base64) return new Uint8Array(0);
            var binary = atob(base64);
            var bytes = new Uint8Array(binary.length);
            for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
            return bytes;
          }

          function normalizeHeaders(inputHeaders) {
            var out = {};
            if (!inputHeaders) return out;
            if (typeof Headers !== 'undefined' && inputHeaders instanceof Headers) {
              inputHeaders.forEach(function(v, k) { out[k] = String(v); });
            } else if (Array.isArray(inputHeaders)) {
              for (var i = 0; i < inputHeaders.length; i++) {
                var pair = inputHeaders[i];
                if (pair && pair.length >= 2) out[String(pair[0])] = String(pair[1]);
              }
            } else if (typeof inputHeaders === 'object') {
              Object.keys(inputHeaders).forEach(function(key) {
                if (inputHeaders[key] !== undefined && inputHeaders[key] !== null) {
                  out[key] = String(inputHeaders[key]);
                }
              });
            }
            return out;
          }

          function serializeBody(body) {
            if (body === undefined || body === null) return Promise.resolve({ bodyType: 'none' });
            if (typeof body === 'string') return Promise.resolve({ bodyType: 'text', body: body });
            if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) {
              return Promise.resolve({ bodyType: 'text', body: body.toString() });
            }
            if (typeof FormData !== 'undefined' && body instanceof FormData) {
              var tasks = [];
              body.forEach(function(value, name) {
                if (typeof Blob !== 'undefined' && value instanceof Blob) {
                  tasks.push(value.arrayBuffer().then(function(buf) {
                    return {
                      name: String(name),
                      kind: 'file',
                      filename: typeof value.name === 'string' && value.name ? value.name : 'upload.bin',
                      contentType: value.type || 'application/octet-stream',
                      chunks: arrayBufferToBase64Chunks(buf)
                    };
                  }));
                } else {
                  tasks.push(Promise.resolve({ name: String(name), kind: 'text', value: String(value) }));
                }
              });
              return Promise.all(tasks).then(function(parts) { return { bodyType: 'multipart', multipart: parts }; });
            }
            if (typeof Blob !== 'undefined' && body instanceof Blob) {
              return body.arrayBuffer().then(function(buf) {
                return { bodyType: 'base64', body: arrayBufferToBase64Chunks(buf).join('') };
              });
            }
            if (body instanceof ArrayBuffer) {
              return Promise.resolve({ bodyType: 'base64', body: arrayBufferToBase64Chunks(body).join('') });
            }
            if (ArrayBuffer.isView(body)) {
              var sliced = body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength);
              return Promise.resolve({ bodyType: 'base64', body: arrayBufferToBase64Chunks(sliced).join('') });
            }
            return Promise.resolve({ bodyType: 'text', body: String(body) });
          }

          window.\(CycleKitAuthConstants.javaScriptSymbolPrefix)AuthBridgeReceive = function(rawJson) {
            var msg;
            try { msg = JSON.parse(rawJson); } catch (_) { return; }
            if (!msg || !msg.id) return;
            var entry = pending.get(msg.id);
            if (!entry) return;
            pending.delete(msg.id);
            if (entry.cleanup) entry.cleanup();

            if (msg.type === 'fetch_response') {
              var status = typeof msg.status === 'number' ? msg.status : 200;
              var noBody = status === 204 || status === 205 || status === 304;
              var responseBody = noBody ? null : (msg.isBinary ? base64ToUint8Array(msg.bodyBase64 || '') : (msg.bodyText || ''));
              entry.resolve(new Response(responseBody, {
                status: status,
                statusText: msg.statusText || '',
                headers: new Headers(msg.headers || {})
              }));
              return;
            }
            if (msg.type === 'fetch_error') {
              if (msg.code === 'ABORTED') entry.reject(makeAbortError());
              else {
                var err = new TypeError(msg.message || msg.code || 'Native fetch failed');
                err.code = msg.code || 'NETWORK_ERROR';
                entry.reject(err);
              }
              return;
            }
            if (msg.type === 'pong') { entry.resolve(msg); return; }
            if (msg.type === 'bridge_action_result') {
              if (msg.ok) entry.resolve(msg.result);
              else {
                var actionErr = new Error(msg.error || 'BRIDGE_ACTION_FAILED');
                actionErr.code = msg.error || 'BRIDGE_ACTION_FAILED';
                if (msg.message) actionErr.detail = msg.message;
                entry.reject(actionErr);
              }
            }
          };

          function postBridgeRequest(payload, signal) {
            var id = 'req_' + (nextSeq++) + '_' + Date.now();
            payload.id = id;
            return new Promise(function(resolve, reject) {
              if (signal && signal.aborted) { reject(makeAbortError()); return; }
              var onAbort = null;
              var cleanup = function() { if (signal && onAbort) signal.removeEventListener('abort', onAbort); };
              if (signal) {
                onAbort = function() {
                  if (pending.has(id)) {
                    pending.delete(id);
                    cleanup();
                    try { handler.postMessage(JSON.stringify({ type: 'abort', id: id })); } catch (_) {}
                    reject(makeAbortError());
                  }
                };
                signal.addEventListener('abort', onAbort, { once: true });
              }
              pending.set(id, { resolve: resolve, reject: reject, cleanup: cleanup });
              try { handler.postMessage(JSON.stringify(payload)); }
              catch (e) { pending.delete(id); cleanup(); reject(e); }
            });
          }

          function nativeFetch(input, init) {
            var url = (typeof Request !== 'undefined' && input instanceof Request) ? input.url
              : (typeof URL !== 'undefined' && input instanceof URL) ? input.href : String(input);
            var method = (init && init.method) ? String(init.method) : ((input instanceof Request && input.method) ? input.method : 'GET');
            var headersObj = (input instanceof Request) ? normalizeHeaders(input.headers) : {};
            if (init && init.headers) Object.assign(headersObj, normalizeHeaders(init.headers));
            var signal = (init && init.signal) || ((input instanceof Request) ? input.signal : undefined);
            var body = (init && init.body !== undefined) ? init.body : undefined;
            if (signal && signal.aborted) return Promise.reject(makeAbortError());
            return serializeBody(body).then(function(serialized) {
              var req = { type: 'fetch', url: url, method: method.toUpperCase(), headers: headersObj, bodyType: serialized.bodyType };
              if (serialized.body !== undefined) req.body = serialized.body;
              if (serialized.multipart !== undefined) req.multipart = serialized.multipart;
              return postBridgeRequest(req, signal);
            });
          }

          function callBridgeAction(action, payload) {
            return postBridgeRequest({ type: 'bridge_action', action: action, payload: payload || {} });
          }

          var capabilities = Object.freeze({
            nativeFetch: true,
            formDataUpload: true,
            abortSignal: true,
            etag: true,
            intervalsAppLinkHandoff: true,
            topSheetHandoff: true,
            overlayStateSync: true,
            channelNavigation: true,
            localRideBridge: true,
            shellContextEvents: true
          });

          var desktopBridge = Object.freeze({
            platform: 'ios',
            authMode: 'M-Auth-B',
            bridgeVersion: \(CycleKitAuthConstants.bridgeVersion),
            capabilities: capabilities,
            nativeFetch: nativeFetch,
            pingBridge: function() { return postBridgeRequest({ type: 'ping' }); },
            launchWorkout: function(payload) { return callBridgeAction('launchWorkout', payload); },
            openActivityReview: function(activityId) { return callBridgeAction('openActivityReview', { activityId: activityId }); },
            syncTheme: function(theme) { return callBridgeAction('syncTheme', { theme: theme }); },
            notifyDataChanged: function(kind) { return callBridgeAction('notifyDataChanged', { kind: kind }); },
            openTopSheet: function(tab) {
              var payload = (typeof tab === 'string') ? { tab: tab } : (tab || {});
              return callBridgeAction('openTopSheet', payload);
            },
            notifyOverlayState: function(payload) { return callBridgeAction('notifyOverlayState', payload || {}); },
            navigateChannel: function(payload) { return callBridgeAction('navigateChannel', payload || {}); },
            localRideAction: function(payload) { return callBridgeAction('localRideAction', payload || {}); },
            openExternal: function(url) { return callBridgeAction('openExternal', { url: url }); },
            requestReauth: function() { return callBridgeAction('requestReauth', {}); },
            requestLogout: function() { return callBridgeAction('requestLogout', {}); }
          });

          try {
            Object.defineProperty(window, 'cyclestopDesktop', { value: desktopBridge, writable: false, configurable: false, enumerable: true });
            Object.defineProperty(window, '\(CycleKitAuthConstants.javaScriptSymbolPrefix)NativeFetch', { value: nativeFetch, writable: false, configurable: false, enumerable: false });
          } catch (_) {}
        })();
        """
    }
}
