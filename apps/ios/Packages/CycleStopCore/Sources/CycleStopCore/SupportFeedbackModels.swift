import Foundation

// MARK: - Fixed-Capacity O(1) Ring Buffer

/// Lightweight bounded ring buffer keeping at most `capacity` most-recent entries in O(1) memory.
public struct BoundedRingBuffer<Element: Sendable>: Sendable {
    public let capacity: Int
    private var storage: [Element?]
    private var writeIndex: Int = 0
    private var countValue: Int = 0

    public init(capacity: Int) {
        let safeCap = max(1, capacity)
        self.capacity = safeCap
        self.storage = Array(repeating: nil, count: safeCap)
    }

    public var count: Int { countValue }
    public var isEmpty: Bool { countValue == 0 }

    public mutating func append(_ element: Element) {
        storage[writeIndex] = element
        writeIndex = (writeIndex + 1) % capacity
        if countValue < capacity {
            countValue += 1
        }
    }

    public mutating func clear() {
        storage = Array(repeating: nil, count: capacity)
        writeIndex = 0
        countValue = 0
    }

    /// Returns buffered entries ordered from oldest to newest.
    public func snapshot() -> [Element] {
        guard countValue > 0 else { return [] }
        var result: [Element] = []
        result.reserveCapacity(countValue)
        let start = countValue == capacity ? writeIndex : 0
        for offset in 0..<countValue {
            let idx = (start + offset) % capacity
            if let item = storage[idx] {
                result.append(item)
            }
        }
        return result
    }

    /// Replaces the most recently appended element in place (used to fold consecutive duplicate status frames).
    public mutating func replaceLast(_ element: Element) {
        guard countValue > 0 else {
            append(element)
            return
        }
        let lastIndex = (writeIndex - 1 + capacity) % capacity
        storage[lastIndex] = element
    }

    public var last: Element? {
        guard countValue > 0 else { return nil }
        let lastIndex = (writeIndex - 1 + capacity) % capacity
        return storage[lastIndex]
    }
}

/// Bounded diagnostic ring specialized for BLE runtime events:
/// - Redacts tokens/credentials and BLE MAC addresses on every write.
/// - Folds consecutive identical `ftms_status` events (e.g. Magene T600 4x `opCode=0x01`)
///   into `... x4` so firmware idle bursts never evict control-point diagnostics.
public struct BleRuntimeEventRing: Sendable {
    private var ring: BoundedRingBuffer<BleRuntimeDiagnosticEvent>
    private var lastFoldBaseDetail: String?
    private var lastFoldCount: Int = 0

    public init(capacity: Int = SupportFeedbackConstants.defaultDiagnosticRingCapacity) {
        self.ring = BoundedRingBuffer<BleRuntimeDiagnosticEvent>(capacity: capacity)
    }

    public var count: Int { ring.count }
    public var isEmpty: Bool { ring.isEmpty }

    public mutating func record(kind: String, detail: String, timestampIso: String) {
        let safeKind = String(kind.trimmingCharacters(in: .whitespacesAndNewlines).prefix(48))
        let safeDetail = String(
            TokenRedactor.redactMacAddresses(TokenRedactor.redactLogText(detail))
                .trimmingCharacters(in: .whitespacesAndNewlines)
                .prefix(180)
        )
        if safeKind == "ftms_status",
           let last = ring.last,
           last.kind == "ftms_status",
           lastFoldBaseDetail == safeDetail {
            lastFoldCount += 1
            let foldedDetail = String("\(safeDetail) x\(lastFoldCount)".prefix(180))
            ring.replaceLast(
                BleRuntimeDiagnosticEvent(
                    timestampIso: timestampIso,
                    kind: safeKind,
                    detail: foldedDetail
                )
            )
            return
        }

        lastFoldBaseDetail = (safeKind == "ftms_status") ? safeDetail : nil
        lastFoldCount = (safeKind == "ftms_status") ? 1 : 0
        ring.append(
            BleRuntimeDiagnosticEvent(
                timestampIso: timestampIso,
                kind: safeKind,
                detail: safeDetail
            )
        )
    }

    public mutating func clear() {
        ring.clear()
        lastFoldBaseDetail = nil
        lastFoldCount = 0
    }

    public func snapshot() -> [BleRuntimeDiagnosticEvent] {
        ring.snapshot()
    }
}

// MARK: - Support Feedback Contract Constants & Enums

/// Backend contract constants aligned 1:1 with
/// `cyclestop-platform/packages/contracts/src/platform/support-feedback.ts` & `support-feedback-0001.sql`.
public enum SupportFeedbackConstants {
    public static let endpointPath = "/platform/api/v1/main/support/feedback"
    /// Backend DB constraint: `CHECK (source IN ('cyclekit_desktop', 'main_web'))`.
    /// Mobile/tablet CycleKit clients MUST transmit `"cyclekit_desktop"` and distinguish OS via `clientContext.platform`.
    public static let wireSource = "cyclekit_desktop"
    public static let summaryMinChars = 1
    public static let summaryMaxChars = 120
    public static let descriptionMaxChars = 2000
    /// Conservative snapshot budget well below backend `SUPPORT_FEEDBACK_STATE_SNAPSHOT_MAX_BYTES` (32,768).
    public static let maxStateSnapshotBytes = 24_000
    public static let serverStateSnapshotHardLimitBytes = 32_768
    /// Conservative total HTTP body budget below backend `SUPPORT_FEEDBACK_MAX_BYTES` (512 KiB).
    public static let maxUploadBytes = 480_000

    public static let maxAppVersionChars = 64
    public static let maxPlatformChars = 32
    public static let maxArchChars = 32
    public static let maxOsReleaseChars = 64
    public static let maxDeviceSummaryChars = 256
    public static let defaultDiagnosticRingCapacity = 40
}

public enum SupportFeedbackCategory: String, CaseIterable, Identifiable, Sendable, Codable {
    case hardwareControl = "hardware_control"
    case bleConnection = "ble_connection"
    case performanceUi = "performance_ui"
    case syncAccount = "sync_account"
    case other = "other"

    public var id: String { rawValue }

    public var labelZh: String {
        switch self {
        case .hardwareControl: return "骑行台控阻 / ERG / 坡度"
        case .bleConnection: return "蓝牙设备 / 心率带断链"
        case .performanceUi: return "3D 画面 / 卡顿 / 界面"
        case .syncAccount: return "账号 / 同步 / 课程计划"
        case .other: return "其他问题或建议"
        }
    }
}

public enum SupportFeedbackErrorCode: String, Sendable, Equatable {
    case invalidRequest = "INVALID_REQUEST"
    case unauthenticated = "UNAUTHENTICATED"
    case accessDenied = "ACCESS_DENIED"
    case rateLimited = "RATE_LIMITED"
    case payloadTooLarge = "PAYLOAD_TOO_LARGE"
    case unavailable = "UNAVAILABLE"
}

public enum SupportFeedbackSubmitOutcome: Sendable, Equatable {
    case submitted(feedbackId: String, reportCode: String, createdAt: String, hasDiagnostics: Bool)
    case failed(code: SupportFeedbackErrorCode, message: String, retryAfterSec: Int? = nil)
}

/// Pure form state machine shared by the iPadOS Privacy & Feedback modal and unit tests.
/// Guarantees inputs are cleared ONLY on confirmed cloud submission and strictly preserved on any failure.
public struct SupportFeedbackFormState: Sendable, Equatable {
    public enum NoticeKind: Sendable, Equatable {
        case ok
        case warn
        case error
    }

    public var category: SupportFeedbackCategory
    public var summary: String
    public var description: String
    public var includeDiagnostics: Bool
    public var noticeKind: NoticeKind?
    public var noticeMessage: String?

    public init(
        category: SupportFeedbackCategory = .hardwareControl,
        summary: String = "",
        description: String = "",
        includeDiagnostics: Bool = true
    ) {
        self.category = category
        self.summary = summary
        self.description = description
        self.includeDiagnostics = includeDiagnostics
    }

    public mutating func applySubmitOutcome(_ outcome: SupportFeedbackSubmitOutcome) {
        switch outcome {
        case .submitted(_, let reportCode, _, _):
            summary = ""
            description = ""
            noticeKind = .ok
            noticeMessage = "已提交至云端，反馈编号 \(reportCode)，感谢支持 CycleStop！"
        case .failed(let code, let message, _):
            // Strictly preserve `summary` and `description` so user input is never lost.
            noticeKind = (code == .unauthenticated) ? .warn : .error
            noticeMessage = message
        }
    }
}

// MARK: - Structured Sanitized Diagnostics Models

public enum VaultReadStatusKind: String, Sendable, Equatable, Codable {
    case found
    case notFound = "not_found"
    case transientError = "transient_error"
    case corrupted
}

public struct ClientDeviceDiagnosticDetail: Sendable, Equatable, Codable {
    public let platform: String
    public let arch: String
    public let deviceModel: String
    public let modelIdentifier: String
    public let osVersion: String
    public let appVersion: String
    public let buildNumber: String
    public let screenSize: String
    public let theme: String

    public init(
        platform: String = "ipados",
        arch: String = "arm64",
        deviceModel: String = "iPad",
        modelIdentifier: String = "iPad",
        osVersion: String = "iPadOS",
        appVersion: String = "0.9.0",
        buildNumber: String = "0",
        screenSize: String = "unknown",
        theme: String = "light"
    ) {
        self.platform = platform
        self.arch = arch
        self.deviceModel = deviceModel
        self.modelIdentifier = modelIdentifier
        self.osVersion = osVersion
        self.appVersion = appVersion
        self.buildNumber = buildNumber
        self.screenSize = screenSize
        self.theme = theme
    }
}

public struct AuthKeychainDiagnosticSnapshot: Sendable, Equatable, Codable {
    public let isAuthenticated: Bool
    public let vaultReadStatus: VaultReadStatusKind
    public let lastKeychainOSStatus: Int32
    public let authSessionEpoch: Int
    public let lastRefreshOutcome: String
    public let tokenExpiresAtIso: String?

    public init(
        isAuthenticated: Bool,
        vaultReadStatus: VaultReadStatusKind,
        lastKeychainOSStatus: Int32,
        authSessionEpoch: Int,
        lastRefreshOutcome: String,
        tokenExpiresAtIso: String?
    ) {
        self.isAuthenticated = isAuthenticated
        self.vaultReadStatus = vaultReadStatus
        self.lastKeychainOSStatus = lastKeychainOSStatus
        self.authSessionEpoch = authSessionEpoch
        self.lastRefreshOutcome = lastRefreshOutcome
        self.tokenExpiresAtIso = tokenExpiresAtIso
    }
}

public struct BridgeFetchDiagnosticEntry: Sendable, Equatable, Codable {
    public let timestampIso: String
    public let method: String
    public let path: String
    public let status: Int?
    public let durationMs: Int
    public let errorCode: String?

    public init(
        timestampIso: String,
        method: String,
        path: String,
        status: Int?,
        durationMs: Int,
        errorCode: String? = nil
    ) {
        self.timestampIso = timestampIso
        self.method = method
        self.path = path
        self.status = status
        self.durationMs = max(0, durationMs)
        self.errorCode = errorCode
    }
}

public struct WebBridgeDiagnosticSnapshot: Sendable, Equatable, Codable {
    public let cloudWebViewMounted: Bool
    public let webViewGeneration: Int
    public let lastLoadedUrlRedacted: String?
    public let lastEmbedMode: String?
    public let lastBootstrapStatus: String?
    public let recentBridgeFetchSummary: [BridgeFetchDiagnosticEntry]

    public init(
        cloudWebViewMounted: Bool = false,
        webViewGeneration: Int = 0,
        lastLoadedUrlRedacted: String? = nil,
        lastEmbedMode: String? = nil,
        lastBootstrapStatus: String? = nil,
        recentBridgeFetchSummary: [BridgeFetchDiagnosticEntry] = []
    ) {
        self.cloudWebViewMounted = cloudWebViewMounted
        self.webViewGeneration = webViewGeneration
        self.lastLoadedUrlRedacted = lastLoadedUrlRedacted
        self.lastEmbedMode = lastEmbedMode
        self.lastBootstrapStatus = lastBootstrapStatus
        self.recentBridgeFetchSummary = recentBridgeFetchSummary
    }
}

public struct SanitizedBleDeviceSummary: Sendable, Equatable, Codable {
    public let name: String
    public let role: String
    public let status: String
    public let simSupported: Bool?

    public init(name: String, role: String, status: String, simSupported: Bool? = nil) {
        self.name = name
        self.role = role
        self.status = status
        self.simSupported = simSupported
    }
}

public struct BleRuntimeDiagnosticEvent: Sendable, Equatable, Codable {
    public let timestampIso: String
    public let kind: String
    public let detail: String

    public init(timestampIso: String, kind: String, detail: String) {
        self.timestampIso = timestampIso
        self.kind = kind
        self.detail = detail
    }
}

public struct PendingFitQueueDiagnosticSummary: Sendable, Equatable, Codable {
    public let totalCount: Int
    public let pendingCount: Int
    public let uploadingCount: Int
    public let failedCount: Int
    public let uploadedCount: Int
    public let statusSummary: String

    public init(
        totalCount: Int,
        pendingCount: Int,
        uploadingCount: Int,
        failedCount: Int,
        uploadedCount: Int,
        statusSummary: String
    ) {
        self.totalCount = totalCount
        self.pendingCount = pendingCount
        self.uploadingCount = uploadingCount
        self.failedCount = failedCount
        self.uploadedCount = uploadedCount
        self.statusSummary = statusSummary
    }

    public static func from(items: [PendingFitUploadItem]) -> PendingFitQueueDiagnosticSummary {
        var pending = 0
        var uploading = 0
        var failed = 0
        var uploaded = 0
        for item in items {
            switch item.status {
            case .pendingLocal: pending += 1
            case .uploading: uploading += 1
            case .failed: failed += 1
            case .uploaded: uploaded += 1
            }
        }
        let summary: String
        if items.isEmpty {
            summary = "empty"
        } else {
            summary = "pending=\(pending), uploading=\(uploading), failed=\(failed), uploaded=\(uploaded)"
        }
        return PendingFitQueueDiagnosticSummary(
            totalCount: items.count,
            pendingCount: pending,
            uploadingCount: uploading,
            failedCount: failed,
            uploadedCount: uploaded,
            statusSummary: summary
        )
    }
}

public struct BleAndRuntimeDiagnosticSnapshot: Sendable, Equatable, Codable {
    public let rustReady: Bool
    public let rustMaxErgWatts: Int32
    public let bleAdapterStatus: String
    public let connectedDevices: [SanitizedBleDeviceSummary]
    public let recentBleRuntimeEvents: [BleRuntimeDiagnosticEvent]
    public let pendingFitQueue: PendingFitQueueDiagnosticSummary

    public init(
        rustReady: Bool = false,
        rustMaxErgWatts: Int32 = 0,
        bleAdapterStatus: String = "unknown",
        connectedDevices: [SanitizedBleDeviceSummary] = [],
        recentBleRuntimeEvents: [BleRuntimeDiagnosticEvent] = [],
        pendingFitQueue: PendingFitQueueDiagnosticSummary = PendingFitQueueDiagnosticSummary(
            totalCount: 0, pendingCount: 0, uploadingCount: 0, failedCount: 0, uploadedCount: 0, statusSummary: "empty"
        )
    ) {
        self.rustReady = rustReady
        self.rustMaxErgWatts = rustMaxErgWatts
        self.bleAdapterStatus = bleAdapterStatus
        self.connectedDevices = connectedDevices
        self.recentBleRuntimeEvents = recentBleRuntimeEvents
        self.pendingFitQueue = pendingFitQueue
    }
}

public struct CycleKitDiagnosticBundleInput: Sendable, Equatable {
    public let client: ClientDeviceDiagnosticDetail
    public let auth: AuthKeychainDiagnosticSnapshot
    public let webBridge: WebBridgeDiagnosticSnapshot
    public let bleAndRuntime: BleAndRuntimeDiagnosticSnapshot
    public let recentRenderSummaries: [RideRenderSummary]

    public init(
        client: ClientDeviceDiagnosticDetail,
        auth: AuthKeychainDiagnosticSnapshot,
        webBridge: WebBridgeDiagnosticSnapshot,
        bleAndRuntime: BleAndRuntimeDiagnosticSnapshot,
        recentRenderSummaries: [RideRenderSummary] = []
    ) {
        self.client = client
        self.auth = auth
        self.webBridge = webBridge
        self.bleAndRuntime = bleAndRuntime
        self.recentRenderSummaries = recentRenderSummaries
    }
}

public struct SupportFeedbackCreateReceipt: Sendable, Equatable {
    public let feedbackId: String
    public let reportCode: String
    public let createdAt: String
    public let hasDiagnostics: Bool

    public init(feedbackId: String, reportCode: String, createdAt: String, hasDiagnostics: Bool) {
        self.feedbackId = feedbackId
        self.reportCode = reportCode
        self.createdAt = createdAt
        self.hasDiagnostics = hasDiagnostics
    }
}

// MARK: - Strict Contract Builder, Redactor & Byte-Budget Trimmer

public enum SupportFeedbackBuilderError: Error, Equatable {
    case emptySummary
    case serializationFailed
    case payloadExceedsBudget
}

public enum SupportFeedbackPayloadBuilder {
    public static func truncateUnicodeScalars(_ raw: String, maxScalars: Int) -> String {
        guard maxScalars > 0 else { return "" }
        let scalars = raw.unicodeScalars
        if scalars.count <= maxScalars { return raw }
        return String(String.UnicodeScalarView(scalars.prefix(maxScalars)))
    }

    public static func sanitizeText(_ raw: String, maxScalars: Int) -> String {
        let stripped = raw.replacingOccurrences(of: "\u{0000}", with: "")
        let redacted = TokenRedactor.redactMacAddresses(TokenRedactor.redactLogText(stripped))
        return truncateUnicodeScalars(redacted, maxScalars: maxScalars)
    }

    /// Recursively sanitizes any JSON-compatible value so zero sensitive keys, tokens, or MAC addresses survive.
    public static func sanitizeJsonValue(_ value: Any, key: String? = nil, depth: Int = 0) -> Any {
        if let key, TokenRedactor.isSensitiveKey(key) {
            return "[REDACTED_TOKEN]"
        }
        if depth >= 16 {
            return "[MAX_DEPTH]"
        }
        if let str = value as? String {
            return TokenRedactor.redactMacAddresses(TokenRedactor.redactLogText(str))
        }
        if let arr = value as? [Any] {
            return arr.map { sanitizeJsonValue($0, key: nil, depth: depth + 1) }
        }
        if let dict = value as? [String: Any] {
            var out: [String: Any] = [:]
            out.reserveCapacity(dict.count)
            for (childKey, childVal) in dict {
                let safeKey = childKey.replacingOccurrences(of: "\u{0000}", with: "")
                out[safeKey] = sanitizeJsonValue(childVal, key: safeKey, depth: depth + 1)
            }
            return out
        }
        if value is Bool || value is Int || value is Int32 || value is Int64 || value is Double || value is NSNumber || value is NSNull {
            return value
        }
        return TokenRedactor.redactMacAddresses(TokenRedactor.redactLogText(String(describing: value)))
    }

    /// Builds strictly-schema-compliant `clientContext` containing ONLY the 5 backend-permitted keys.
    public static func buildClientContextDictionary(from detail: ClientDeviceDiagnosticDetail) -> [String: String] {
        let versionDisplay = detail.buildNumber.isEmpty || detail.buildNumber == "0"
            ? detail.appVersion
            : "\(detail.appVersion) (\(detail.buildNumber))"
        let deviceDesc = "\(detail.deviceModel) (\(detail.modelIdentifier)) · \(detail.screenSize) · \(detail.theme)"
        return [
            "appVersion": sanitizeText(versionDisplay, maxScalars: SupportFeedbackConstants.maxAppVersionChars),
            "platform": sanitizeText(detail.platform.lowercased(), maxScalars: SupportFeedbackConstants.maxPlatformChars),
            "arch": sanitizeText(detail.arch.lowercased(), maxScalars: SupportFeedbackConstants.maxArchChars),
            "osRelease": sanitizeText(detail.osVersion, maxScalars: SupportFeedbackConstants.maxOsReleaseChars),
            "deviceSummary": sanitizeText(deviceDesc, maxScalars: SupportFeedbackConstants.maxDeviceSummaryChars)
        ]
    }

    /// Builds a sanitized `diagnostics.stateSnapshot` dictionary guaranteed to serialize within `maxBytes`
    /// (default 24,000 B, strictly under backend 32,768 B hard limit). Drops oldest event entries first if over budget.
    public static func buildBoundedStateSnapshot(
        from input: CycleKitDiagnosticBundleInput,
        maxBytes: Int = SupportFeedbackConstants.maxStateSnapshotBytes
    ) -> [String: Any] {
        let safeBudget = max(1024, min(maxBytes, SupportFeedbackConstants.serverStateSnapshotHardLimitBytes))

        var fetchEntries = Array(input.webBridge.recentBridgeFetchSummary.suffix(SupportFeedbackConstants.defaultDiagnosticRingCapacity))
        var bleEvents = Array(input.bleAndRuntime.recentBleRuntimeEvents.suffix(SupportFeedbackConstants.defaultDiagnosticRingCapacity))
        var renderSummaries = Array(input.recentRenderSummaries.suffix(5))
        var devices = input.bleAndRuntime.connectedDevices
        var detailLimit = 180
        var truncated = false

        func assembleSnapshot() -> [String: Any] {
            let clientDict: [String: Any] = [
                "platform": sanitizeText(input.client.platform, maxScalars: 32),
                "deviceModel": sanitizeText(input.client.deviceModel, maxScalars: 64),
                "modelIdentifier": sanitizeText(input.client.modelIdentifier, maxScalars: 64),
                "osVersion": sanitizeText(input.client.osVersion, maxScalars: 64),
                "appVersion": sanitizeText(input.client.appVersion, maxScalars: 32),
                "buildNumber": sanitizeText(input.client.buildNumber, maxScalars: 32),
                "screenSize": sanitizeText(input.client.screenSize, maxScalars: 32),
                "theme": sanitizeText(input.client.theme, maxScalars: 16)
            ]

            var authDict: [String: Any] = [
                "isAuthenticated": input.auth.isAuthenticated,
                "vaultReadStatus": input.auth.vaultReadStatus.rawValue,
                "lastKeychainOSStatus": Int(input.auth.lastKeychainOSStatus),
                "authSessionEpoch": input.auth.authSessionEpoch,
                "lastRefreshOutcome": sanitizeText(input.auth.lastRefreshOutcome, maxScalars: 64)
            ]
            if let expiresIso = input.auth.tokenExpiresAtIso, !expiresIso.isEmpty {
                authDict["tokenExpiresAtIso"] = sanitizeText(expiresIso, maxScalars: 40)
            }

            let fetchList: [[String: Any]] = fetchEntries.map { entry in
                var item: [String: Any] = [
                    "timestampIso": sanitizeText(entry.timestampIso, maxScalars: 40),
                    "method": sanitizeText(entry.method.uppercased(), maxScalars: 16),
                    "path": sanitizeText(entry.path, maxScalars: detailLimit),
                    "durationMs": entry.durationMs
                ]
                if let status = entry.status {
                    item["status"] = status
                }
                if let code = entry.errorCode, !code.isEmpty {
                    item["errorCode"] = sanitizeText(code, maxScalars: 64)
                }
                return item
            }

            var webDict: [String: Any] = [
                "cloudWebViewMounted": input.webBridge.cloudWebViewMounted,
                "webViewGeneration": input.webBridge.webViewGeneration,
                "recentBridgeFetchSummary": fetchList
            ]
            if let redactedUrl = input.webBridge.lastLoadedUrlRedacted, !redactedUrl.isEmpty {
                webDict["lastLoadedUrlRedacted"] = sanitizeText(
                    TokenRedactor.redactUrlPathAndQueryKeys(redactedUrl),
                    maxScalars: detailLimit
                )
            }
            if let embedMode = input.webBridge.lastEmbedMode, !embedMode.isEmpty {
                webDict["lastEmbedMode"] = sanitizeText(embedMode, maxScalars: 24)
            }
            if let bootstrapStatus = input.webBridge.lastBootstrapStatus, !bootstrapStatus.isEmpty {
                webDict["lastBootstrapStatus"] = sanitizeText(bootstrapStatus, maxScalars: 64)
            }

            let deviceList: [[String: Any]] = devices.map { dev in
                var item: [String: Any] = [
                    "name": sanitizeText(dev.name, maxScalars: 80),
                    "role": sanitizeText(dev.role, maxScalars: 32),
                    "status": sanitizeText(dev.status, maxScalars: 24)
                ]
                if let sim = dev.simSupported {
                    item["simSupported"] = sim
                }
                return item
            }

            let bleEventList: [[String: Any]] = bleEvents.map { ev in
                [
                    "timestampIso": sanitizeText(ev.timestampIso, maxScalars: 40),
                    "kind": sanitizeText(ev.kind, maxScalars: 48),
                    "detail": sanitizeText(ev.detail, maxScalars: detailLimit)
                ]
            }

            let fitQueueDict: [String: Any] = [
                "totalCount": input.bleAndRuntime.pendingFitQueue.totalCount,
                "pendingCount": input.bleAndRuntime.pendingFitQueue.pendingCount,
                "uploadingCount": input.bleAndRuntime.pendingFitQueue.uploadingCount,
                "failedCount": input.bleAndRuntime.pendingFitQueue.failedCount,
                "uploadedCount": input.bleAndRuntime.pendingFitQueue.uploadedCount,
                "statusSummary": sanitizeText(input.bleAndRuntime.pendingFitQueue.statusSummary, maxScalars: 120)
            ]

            let bleRuntimeDict: [String: Any] = [
                "rustReady": input.bleAndRuntime.rustReady,
                "rustMaxErgWatts": Int(input.bleAndRuntime.rustMaxErgWatts),
                "bleAdapterStatus": sanitizeText(input.bleAndRuntime.bleAdapterStatus, maxScalars: 32),
                "connectedDevices": deviceList,
                "recentBleRuntimeEvents": bleEventList,
                "pendingFitQueue": fitQueueDict
            ]

            var snapshot: [String: Any] = [
                "client": clientDict,
                "auth": authDict,
                "webBridge": webDict,
                "bleAndRuntime": bleRuntimeDict
            ]
            if !renderSummaries.isEmpty {
                let encoder = JSONEncoder()
                let encodedSummaries: [[String: Any]] = renderSummaries.compactMap { rawSummary in
                    let summary = GraphicsSettingsResolver.sanitizeRenderSummary(rawSummary)
                    guard let data = try? encoder.encode(summary),
                          let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
                        return nil
                    }
                    return obj
                }
                if !encodedSummaries.isEmpty {
                    snapshot["recentRenderSummaries"] = encodedSummaries
                }
            }
            if truncated {
                snapshot["truncated"] = true
            }
            return sanitizeJsonValue(snapshot) as? [String: Any] ?? snapshot
        }

        func serializedByteCount(_ dict: [String: Any]) -> Int {
            (try? JSONSerialization.data(withJSONObject: dict, options: [.sortedKeys]).count) ?? Int.max
        }

        var candidate = assembleSnapshot()
        while serializedByteCount(candidate) > safeBudget {
            if !fetchEntries.isEmpty || !bleEvents.isEmpty {
                truncated = true
                if fetchEntries.count >= bleEvents.count && !fetchEntries.isEmpty {
                    let dropCount = max(1, fetchEntries.count / 2)
                    fetchEntries.removeFirst(min(dropCount, fetchEntries.count))
                } else if !bleEvents.isEmpty {
                    let dropCount = max(1, bleEvents.count / 2)
                    bleEvents.removeFirst(min(dropCount, bleEvents.count))
                }
                candidate = assembleSnapshot()
                continue
            }
            if !renderSummaries.isEmpty {
                truncated = true
                renderSummaries.removeFirst()
                candidate = assembleSnapshot()
                continue
            }
            if detailLimit > 48 {
                truncated = true
                detailLimit = max(48, detailLimit / 2)
                candidate = assembleSnapshot()
                continue
            }
            if !devices.isEmpty {
                truncated = true
                devices.removeLast()
                candidate = assembleSnapshot()
                continue
            }
            break
        }

        return candidate
    }

    /// Serializes the exact HTTP POST request body for `POST /platform/api/v1/main/support/feedback`.
    public static func buildSubmitPayloadData(
        category: SupportFeedbackCategory,
        summary: String,
        description: String = "",
        includeDiagnostics: Bool,
        diagnosticsInput: CycleKitDiagnosticBundleInput,
        maxStateSnapshotBytes: Int = SupportFeedbackConstants.maxStateSnapshotBytes,
        maxUploadBytes: Int = SupportFeedbackConstants.maxUploadBytes
    ) throws -> Data {
        let trimmedSummary = sanitizeText(
            summary.trimmingCharacters(in: .whitespacesAndNewlines),
            maxScalars: SupportFeedbackConstants.summaryMaxChars
        )
        guard !trimmedSummary.isEmpty else {
            throw SupportFeedbackBuilderError.emptySummary
        }

        let trimmedDescription = sanitizeText(
            description.trimmingCharacters(in: .whitespacesAndNewlines),
            maxScalars: SupportFeedbackConstants.descriptionMaxChars
        )

        var root: [String: Any] = [
            "source": SupportFeedbackConstants.wireSource,
            "category": category.rawValue,
            "summary": trimmedSummary,
            "clientContext": buildClientContextDictionary(from: diagnosticsInput.client)
        ]

        if !trimmedDescription.isEmpty {
            root["description"] = trimmedDescription
        }

        if includeDiagnostics {
            let snapshot = buildBoundedStateSnapshot(from: diagnosticsInput, maxBytes: maxStateSnapshotBytes)
            root["diagnostics"] = [
                "stateSnapshot": snapshot
            ]
        }

        let safeRoot = sanitizeJsonValue(root)
        guard JSONSerialization.isValidJSONObject(safeRoot),
              let data = try? JSONSerialization.data(withJSONObject: safeRoot, options: [.sortedKeys]) else {
            throw SupportFeedbackBuilderError.serializationFailed
        }
        guard data.count <= maxUploadBytes else {
            throw SupportFeedbackBuilderError.payloadExceedsBudget
        }
        return data
    }

    /// Builds a pretty-printed offline diagnostic bundle (`cyclestop-ios-diagnostics.json`)
    /// for native iPadOS share sheet export.
    public static func buildOfflineExportJsonData(
        category: SupportFeedbackCategory,
        summary: String,
        description: String = "",
        diagnosticsInput: CycleKitDiagnosticBundleInput,
        exportedAtIso: String = ISO8601DateFormatter().string(from: Date())
    ) throws -> Data {
        let cleanSummary = sanitizeText(
            summary.trimmingCharacters(in: .whitespacesAndNewlines),
            maxScalars: SupportFeedbackConstants.summaryMaxChars
        )
        let cleanDescription = sanitizeText(
            description.trimmingCharacters(in: .whitespacesAndNewlines),
            maxScalars: SupportFeedbackConstants.descriptionMaxChars
        )
        let bundle: [String: Any] = [
            "schemaVersion": 1,
            "exportedAt": sanitizeText(exportedAtIso, maxScalars: 40),
            "source": SupportFeedbackConstants.wireSource,
            "clientContext": buildClientContextDictionary(from: diagnosticsInput.client),
            "userNote": [
                "category": category.rawValue,
                "summary": cleanSummary,
                "description": cleanDescription
            ],
            "diagnostics": [
                "stateSnapshot": buildBoundedStateSnapshot(from: diagnosticsInput)
            ]
        ]
        let safeBundle = sanitizeJsonValue(bundle)
        guard JSONSerialization.isValidJSONObject(safeBundle),
              let data = try? JSONSerialization.data(withJSONObject: safeBundle, options: [.prettyPrinted, .sortedKeys]) else {
            throw SupportFeedbackBuilderError.serializationFailed
        }
        return data
    }

    /// Parses either `{ ok: true, data: { feedbackId, reportCode, createdAt, hasDiagnostics } }`
    /// or a flat create response JSON object.
    public static func parseCreateResponse(data: Data, fallbackHasDiagnostics: Bool = false) -> SupportFeedbackCreateReceipt? {
        guard let root = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
            return nil
        }
        let payload: [String: Any]
        if let nested = root["data"] as? [String: Any] {
            payload = nested
        } else {
            payload = root
        }
        let feedbackId = (payload["feedbackId"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let reportCode = (payload["reportCode"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        guard !reportCode.isEmpty || !feedbackId.isEmpty else { return nil }
        let createdAt = (payload["createdAt"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let hasDiagnostics = (payload["hasDiagnostics"] as? Bool) ?? fallbackHasDiagnostics
        return SupportFeedbackCreateReceipt(
            feedbackId: feedbackId.isEmpty ? reportCode : feedbackId,
            reportCode: reportCode.isEmpty ? feedbackId : reportCode,
            createdAt: createdAt,
            hasDiagnostics: hasDiagnostics
        )
    }

    public static func extractRetryAfterSeconds(headerValue: String?, responseData: Data?, now: Date = Date()) -> Int? {
        if let header = headerValue?.trimmingCharacters(in: .whitespacesAndNewlines), !header.isEmpty {
            if let numeric = Int(header), numeric > 0 {
                return numeric
            }
            let fmt = DateFormatter()
            fmt.locale = Locale(identifier: "en_US_POSIX")
            fmt.timeZone = TimeZone(secondsFromGMT: 0)
            fmt.dateFormat = "EEE, dd MMM yyyy HH:mm:ss zzz"
            if let date = fmt.date(from: header) {
                let diff = Int(ceil(date.timeIntervalSince(now)))
                if diff > 0 { return diff }
            }
        }
        if let responseData,
           let root = (try? JSONSerialization.jsonObject(with: responseData)) as? [String: Any] {
            let errObj = (root["error"] as? [String: Any]) ?? root
            if let details = errObj["details"] as? [String: Any],
               let sec = (details["retryAfterSec"] as? NSNumber)?.doubleValue,
               sec > 0 {
                return Int(ceil(sec))
            }
        }
        return nil
    }

    public static func formatErrorMessage(
        code: SupportFeedbackErrorCode,
        retryAfterSec: Int? = nil,
        httpStatus: Int? = nil
    ) -> String {
        switch code {
        case .unauthenticated:
            return "当前未登录或登录状态已过期，请先登录 CycleStop 后重试，或一键导出离线诊断包（已保留您的输入）。"
        case .rateLimited:
            if let sec = retryAfterSec, sec > 0 {
                return "提交过于频繁，请约 \(sec) 秒后再试，或先导出离线诊断包（已保留您的输入）。"
            }
            return "提交过于频繁，请稍后再试，或先导出离线诊断包（已保留您的输入）。"
        case .payloadTooLarge:
            return "诊断日志体积超出服务器限制，请改用离线导出诊断包或关闭「附带脱敏诊断日志」后重试。"
        case .accessDenied:
            return "当前账号暂无云端反馈提交权限，可先导出离线诊断包保存（已保留您的输入）。"
        case .invalidRequest:
            return "反馈内容格式未通过校验，请检查问题摘要与描述后重试（已保留您的输入）。"
        case .unavailable:
            if let status = httpStatus, status > 0 {
                return "云端反馈服务暂不可用（HTTP \(status)），已保留您的输入，可重试或导出离线诊断包。"
            }
            return "网络连接异常，上传未完成，已保留您的输入，可重试或导出离线诊断包。"
        }
    }
}
