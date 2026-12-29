import CycleStopCore
import Foundation
import UIKit

/// Collects a strictly sanitized diagnostic snapshot across Client, Auth/Keychain,
/// WKWebView/Bridge, BLE/Rust runtime, and pending `.fit` upload queue.
/// Zero raw tokens, cookies, passwords, or BLE MAC addresses ever enter the output.
@MainActor
enum SanitizedDiagnosticsCollector {
    static func collect(
        authManager: OAuthSessionManager?,
        shellStore: AppShellStore,
        uploadStore: PendingFitUploadStore?,
        webDiagnostics: WebBridgeDiagnosticSnapshot?
    ) -> CycleKitDiagnosticBundleInput {
        let client = collectClientDeviceDetail(isDarkTheme: shellStore.isDarkTheme)
        let auth = authManager?.buildAuthDiagnosticSnapshot() ?? AuthKeychainDiagnosticSnapshot(
            isAuthenticated: false,
            vaultReadStatus: .notFound,
            lastKeychainOSStatus: errSecItemNotFound,
            authSessionEpoch: 0,
            lastRefreshOutcome: "unavailable",
            tokenExpiresAtIso: nil
        )
        let web = webDiagnostics ?? WebBridgeDiagnosticSnapshot()
        let bleRuntime = collectBleAndRuntimeSnapshot(shellStore: shellStore, uploadStore: uploadStore)
        return CycleKitDiagnosticBundleInput(
            client: client,
            auth: auth,
            webBridge: web,
            bleAndRuntime: bleRuntime,
            recentRenderSummaries: shellStore.recentRenderSummaries()
        )
    }

    static func collectClientDeviceDetail(isDarkTheme: Bool) -> ClientDeviceDiagnosticDetail {
        let device = UIDevice.current
        let isPad = device.userInterfaceIdiom == .pad
        let platform = isPad ? "ipados" : "ios"
        let osPrefix = isPad ? "iPadOS" : "iOS"
        let osVersion = "\(osPrefix) \(device.systemVersion)"
        let modelIdentifier = hardwareModelIdentifier()

        let info = Bundle.main.infoDictionary
        let appVersion = (info?["CFBundleShortVersionString"] as? String) ?? "0.9.0"
        let buildNumber = (info?["CFBundleVersion"] as? String) ?? "0"

        let screenBounds: CGRect
        if let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first {
            screenBounds = scene.screen.bounds
        } else {
            screenBounds = CGRect.zero
        }
        let screenSize = screenBounds.width > 0
            ? "\(Int(screenBounds.width.rounded()))x\(Int(screenBounds.height.rounded()))"
            : "unknown"

        #if arch(arm64)
        let arch = "arm64"
        #elseif arch(x86_64)
        let arch = "x86_64"
        #else
        let arch = "unknown"
        #endif

        return ClientDeviceDiagnosticDetail(
            platform: platform,
            arch: arch,
            deviceModel: device.model,
            modelIdentifier: modelIdentifier,
            osVersion: osVersion,
            appVersion: appVersion,
            buildNumber: buildNumber,
            screenSize: screenSize,
            theme: isDarkTheme ? "dark" : "light"
        )
    }

    private static func collectBleAndRuntimeSnapshot(
        shellStore: AppShellStore,
        uploadStore: PendingFitUploadStore?
    ) -> BleAndRuntimeDiagnosticSnapshot {
        var connected: [SanitizedBleDeviceSummary] = []
        if let trainerName = shellStore.trainerConnectedName, !trainerName.isEmpty {
            connected.append(
                SanitizedBleDeviceSummary(
                    name: TokenRedactor.redactMacAddresses(TokenRedactor.redactLogText(trainerName)),
                    role: "trainer",
                    status: "connected",
                    simSupported: shellStore.simSupported
                )
            )
        }
        if let hrName = shellStore.hrConnectedName, !hrName.isEmpty {
            connected.append(
                SanitizedBleDeviceSummary(
                    name: TokenRedactor.redactMacAddresses(TokenRedactor.redactLogText(hrName)),
                    role: "heart_rate",
                    status: "connected",
                    simSupported: nil
                )
            )
        }
        let fitQueue = PendingFitQueueDiagnosticSummary.from(items: uploadStore?.items ?? [])
        return BleAndRuntimeDiagnosticSnapshot(
            rustReady: shellStore.rustHealth?.isReady ?? false,
            rustMaxErgWatts: shellStore.rustHealth?.maxErgWatts ?? 0,
            bleAdapterStatus: shellStore.bleAdapterStatus.rawValue,
            connectedDevices: connected,
            recentBleRuntimeEvents: shellStore.recentBleRuntimeEvents(),
            pendingFitQueue: fitQueue
        )
    }

    private static func hardwareModelIdentifier() -> String {
        var systemInfo = utsname()
        uname(&systemInfo)
        let mirror = Mirror(reflecting: systemInfo.machine)
        let identifier = mirror.children.reduce(into: "") { acc, element in
            guard let value = element.value as? Int8, value != 0 else { return }
            acc.append(Character(UnicodeScalar(UInt8(value))))
        }
        return identifier.isEmpty ? UIDevice.current.model : identifier
    }
}

/// Real cloud support feedback submission client aligned 1:1 with
/// `POST /platform/api/v1/main/support/feedback` (`tcb-run-core/src/http/support-feedback.ts`),
/// including single-flight 401 refresh retry (max 1 retry) and no-redirect Bearer protection.
actor SupportFeedbackClient {
    private let tokenRefresher: SingleFlightTokenRefresher
    private let endpointUrl: URL
    private let session: URLSession
    private let onSessionRevoked: (@Sendable () -> Void)?

    init(
        tokenRefresher: SingleFlightTokenRefresher,
        platformOrigin: String = CycleKitAuthConstants.defaultPlatformOrigin,
        session: URLSession? = nil,
        onSessionRevoked: (@Sendable () -> Void)? = nil
    ) {
        self.tokenRefresher = tokenRefresher
        let normalizedOrigin = EmbeddedFetchAllowlist.normalizeAllowedOrigin(platformOrigin)
            ?? CycleKitAuthConstants.defaultPlatformOrigin
        self.endpointUrl = URL(string: "\(normalizedOrigin)\(SupportFeedbackConstants.endpointPath)")!
        self.onSessionRevoked = onSessionRevoked
        if let session {
            self.session = session
        } else {
            let cfg = URLSessionConfiguration.ephemeral
            cfg.httpShouldSetCookies = false
            cfg.httpCookieAcceptPolicy = .never
            cfg.timeoutIntervalForRequest = 15
            cfg.timeoutIntervalForResource = 25
            self.session = URLSession(configuration: cfg, delegate: NoRedirectSessionDelegate(), delegateQueue: nil)
        }
    }

    func submit(payloadData: Data, hasDiagnostics: Bool) async -> SupportFeedbackSubmitOutcome {
        if payloadData.count > SupportFeedbackConstants.maxUploadBytes {
            return .failed(
                code: .payloadTooLarge,
                message: SupportFeedbackPayloadBuilder.formatErrorMessage(code: .payloadTooLarge)
            )
        }

        var activeToken: String
        do {
            guard let token = try await tokenRefresher.getValidAccessToken(
                forceRefresh: false,
                trigger: "support_feedback_submit"
            ), !token.isEmpty else {
                return .failed(
                    code: .unauthenticated,
                    message: SupportFeedbackPayloadBuilder.formatErrorMessage(code: .unauthenticated)
                )
            }
            activeToken = token
        } catch let failure as OAuthFailure where failure.code == .sessionRevoked {
            onSessionRevoked?()
            return .failed(
                code: .unauthenticated,
                message: SupportFeedbackPayloadBuilder.formatErrorMessage(code: .unauthenticated)
            )
        } catch {
            return .failed(
                code: .unavailable,
                message: SupportFeedbackPayloadBuilder.formatErrorMessage(code: .unavailable)
            )
        }

        for attempt in 0..<2 {
            guard TokenRedactor.isSafeHeaderToken(activeToken) else {
                return .failed(
                    code: .unauthenticated,
                    message: SupportFeedbackPayloadBuilder.formatErrorMessage(code: .unauthenticated)
                )
            }

            var req = URLRequest(url: endpointUrl)
            req.httpMethod = "POST"
            req.httpShouldHandleCookies = false
            req.setValue("Bearer \(activeToken)", forHTTPHeaderField: "Authorization")
            req.setValue("application/json; charset=utf-8", forHTTPHeaderField: "Content-Type")
            req.setValue("application/json", forHTTPHeaderField: "Accept")
            req.httpBody = payloadData

            let data: Data
            let http: HTTPURLResponse
            do {
                let (respData, response) = try await session.data(for: req)
                guard let httpResp = response as? HTTPURLResponse else {
                    return .failed(
                        code: .unavailable,
                        message: SupportFeedbackPayloadBuilder.formatErrorMessage(code: .unavailable)
                    )
                }
                data = respData
                http = httpResp
            } catch {
                return .failed(
                    code: .unavailable,
                    message: SupportFeedbackPayloadBuilder.formatErrorMessage(code: .unavailable)
                )
            }

            // Refuse HTTP 3xx redirects to protect Authorization header
            if (300...399).contains(http.statusCode) {
                return .failed(
                    code: .unavailable,
                    message: SupportFeedbackPayloadBuilder.formatErrorMessage(code: .unavailable, httpStatus: http.statusCode)
                )
            }

            if http.statusCode == 401 && attempt == 0 {
                do {
                    guard let rotated = try await tokenRefresher.refreshAfterUnauthorized(
                        failedToken: activeToken,
                        trigger: "support_feedback_401"
                    ), !rotated.isEmpty else {
                        onSessionRevoked?()
                        return .failed(
                            code: .unauthenticated,
                            message: SupportFeedbackPayloadBuilder.formatErrorMessage(code: .unauthenticated)
                        )
                    }
                    activeToken = rotated
                    continue
                } catch let failure as OAuthFailure where failure.code == .sessionRevoked {
                    onSessionRevoked?()
                    return .failed(
                        code: .unauthenticated,
                        message: SupportFeedbackPayloadBuilder.formatErrorMessage(code: .unauthenticated)
                    )
                } catch {
                    return .failed(
                        code: .unavailable,
                        message: SupportFeedbackPayloadBuilder.formatErrorMessage(code: .unavailable)
                    )
                }
            }

            if http.statusCode == 201 || http.statusCode == 200 {
                if let receipt = SupportFeedbackPayloadBuilder.parseCreateResponse(
                    data: data,
                    fallbackHasDiagnostics: hasDiagnostics
                ) {
                    return .submitted(
                        feedbackId: receipt.feedbackId,
                        reportCode: receipt.reportCode,
                        createdAt: receipt.createdAt,
                        hasDiagnostics: receipt.hasDiagnostics
                    )
                }
                return .failed(
                    code: .unavailable,
                    message: SupportFeedbackPayloadBuilder.formatErrorMessage(code: .unavailable, httpStatus: http.statusCode)
                )
            }

            switch http.statusCode {
            case 400:
                return .failed(
                    code: .invalidRequest,
                    message: SupportFeedbackPayloadBuilder.formatErrorMessage(code: .invalidRequest)
                )
            case 401:
                onSessionRevoked?()
                return .failed(
                    code: .unauthenticated,
                    message: SupportFeedbackPayloadBuilder.formatErrorMessage(code: .unauthenticated)
                )
            case 403:
                return .failed(
                    code: .accessDenied,
                    message: SupportFeedbackPayloadBuilder.formatErrorMessage(code: .accessDenied)
                )
            case 413:
                return .failed(
                    code: .payloadTooLarge,
                    message: SupportFeedbackPayloadBuilder.formatErrorMessage(code: .payloadTooLarge)
                )
            case 429:
                let retryAfter = SupportFeedbackPayloadBuilder.extractRetryAfterSeconds(
                    headerValue: http.value(forHTTPHeaderField: "Retry-After"),
                    responseData: data
                )
                return .failed(
                    code: .rateLimited,
                    message: SupportFeedbackPayloadBuilder.formatErrorMessage(code: .rateLimited, retryAfterSec: retryAfter),
                    retryAfterSec: retryAfter
                )
            default:
                return .failed(
                    code: .unavailable,
                    message: SupportFeedbackPayloadBuilder.formatErrorMessage(code: .unavailable, httpStatus: http.statusCode)
                )
            }
        }

        return .failed(
            code: .unavailable,
            message: SupportFeedbackPayloadBuilder.formatErrorMessage(code: .unavailable)
        )
    }
}
