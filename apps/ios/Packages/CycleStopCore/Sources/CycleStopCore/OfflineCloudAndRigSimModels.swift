import Foundation

// MARK: - In-Process RigSim Adapter & Zero-BLE Isolation Contract

/// Selects the BLE transport backing the Rust `CycleKitMobileSession`.
/// - `.ble`: Real CoreBluetooth transport (private `official` default; never falls back to rigsim).
/// - `.rigsim`: In-process `tools/rigsim/core` virtual FTMS + HR transport (public/demo default;
///   NEVER instantiates `CBCentralManager` and NEVER falls back to real BLE on failure).
public enum CycleKitBleAdapterMode: String, Sendable, Equatable, Codable, CaseIterable {
    case ble
    case rigsim

    public static func defaultMode(for buildMode: PackBuildMode) -> CycleKitBleAdapterMode {
        buildMode == .demo ? .rigsim : .ble
    }

    public static func parse(_ raw: String?) -> CycleKitBleAdapterMode? {
        guard let norm = raw?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
              !norm.isEmpty else {
            return nil
        }
        return CycleKitBleAdapterMode(rawValue: norm)
    }
}

/// Canonical virtual peripheral IDs frozen in `native/contract.md`.
public enum RigSimDeviceConstants {
    public static let trainerDeviceId = "rigsim:ftms-trainer-01"
    public static let trainerLabel = "CycleStop RigSim Trainer"
    public static let hrDeviceId = "rigsim:hr-strap-01"
    public static let hrLabel = "CycleStop RigSim HR"

    public static func isRigSimDeviceId(_ deviceId: String) -> Bool {
        deviceId.hasPrefix("rigsim:")
    }
}

/// Builds Schema v2 runtime config JSON passed to `CycleKitMobileSession.startWithLimits`.
/// Preserves existing UniFFI FFI signature by placing `"adapter": "rigsim"` at the top level
/// only when `.rigsim` is active (stripped by Rust before `RuntimeConfig::from_json_bytes`).
public enum CycleKitRuntimeConfigBuilder {
    /// Host-owned default SIM grade bounds matching `native/cyclekit-core/src/ble_limits.rs` (`-10.0..=+20.0`).
    /// Never relaxed for offline or simulated modes.
    public static let defaultMaxErgWatts: Int32 = 400
    public static let defaultMinSimGradePercent: Double = -10.0
    public static let defaultMaxSimGradePercent: Double = 20.0

    public static func buildRuntimeConfigJson(
        adapter: CycleKitBleAdapterMode,
        rigsimAutoConnect: Bool = false
    ) -> String {
        var root: [String: Any] = [
            "schemaVersion": 2,
            "session": [
                "startTimeoutSeconds": 3600,
                "endOperationTimeoutSeconds": 5
            ],
            "telemetry": [
                "powerFreshnessSeconds": 2.5,
                "cadenceFreshnessSeconds": 2.5,
                "heartRateFreshnessSeconds": 5
            ],
            "commands": [
                "responseTimeoutSeconds": 2.5,
                "rampUpdateIntervalSeconds": 1
            ],
            "devices": [
                "scanWindowSeconds": 15
            ],
            "diagnostics": [
                "dashboardEnabled": false
            ],
            "safetyPolicies": [
                "enabled": [
                    "disable_automatic_control_retry",
                    "block_new_control_when_uncertain"
                ]
            ]
        ]

        if adapter == .rigsim {
            root["adapter"] = "rigsim"
            if rigsimAutoConnect {
                root["rigsim"] = [
                    "autoConnect": true
                ]
            }
        }

        if let data = try? JSONSerialization.data(withJSONObject: root, options: [.sortedKeys]),
           let json = String(data: data, encoding: .utf8) {
            return json
        }
        return #"{"schemaVersion":2}"#
    }
}

// MARK: - Opt-In Cloud Decoupling & Observable Network Call Counter

/// Cloud endpoint configuration resolved from build mode and optional user/build opt-in overrides.
/// - In `.demo` / public offline mode: ALL cloud endpoints default to `nil` (`isCloudEnabled == false`),
///   ensuring zero external network requests during cold start, guest riding, FIT export, or retries.
/// - When custom `https://` endpoints are explicitly opted in: preserves standard OAuth 2.1 PKCE S256,
///   catalog sync, and explicit `.fit` upload contract.
/// - In `.official` mode: defaults to official endpoints to preserve existing private-repo behavior.
public struct CloudRuntimeConfiguration: Sendable, Equatable {
    public let buildMode: PackBuildMode
    public let platformOrigin: String?
    public let apiOrigin: String?
    public let oauthClientId: String?
    public let oauthResource: String?

    public var isCloudEnabled: Bool {
        guard let p = platformOrigin, !p.isEmpty,
              let a = apiOrigin, !a.isEmpty else {
            return false
        }
        return true
    }

    public init(
        buildMode: PackBuildMode,
        platformOrigin: String?,
        apiOrigin: String?,
        oauthClientId: String?,
        oauthResource: String?
    ) {
        self.buildMode = buildMode
        self.platformOrigin = platformOrigin
        self.apiOrigin = apiOrigin
        self.oauthClientId = oauthClientId
        self.oauthResource = oauthResource
    }

    public static let offlineGuest = CloudRuntimeConfiguration(
        buildMode: .demo,
        platformOrigin: nil,
        apiOrigin: nil,
        oauthClientId: nil,
        oauthResource: nil
    )

    public static func resolve(
        buildMode: PackBuildMode,
        customPlatformOrigin: String? = nil,
        customApiOrigin: String? = nil,
        customOAuthClientId: String? = nil,
        customOAuthResource: String? = nil
    ) -> CloudRuntimeConfiguration {
        let normPlatform = customPlatformOrigin.flatMap { EmbeddedFetchAllowlist.normalizeAllowedOrigin($0) }
        let normApi = customApiOrigin.flatMap { EmbeddedFetchAllowlist.normalizeAllowedOrigin($0) }
        let cleanClientId = customOAuthClientId?.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanResource = customOAuthResource?.trimmingCharacters(in: .whitespacesAndNewlines)

        if buildMode == .demo {
            // Strict offline-first default: cloud remains completely disabled unless explicitly opted in.
            guard let p = normPlatform else {
                return .offlineGuest
            }
            let a = normApi ?? p
            return CloudRuntimeConfiguration(
                buildMode: .demo,
                platformOrigin: p,
                apiOrigin: a,
                oauthClientId: (cleanClientId?.isEmpty == false) ? cleanClientId : CycleKitAuthConstants.iosStaticClientId,
                oauthResource: (cleanResource?.isEmpty == false) ? cleanResource : "\(a)/community"
            )
        }

        return CloudRuntimeConfiguration(
            buildMode: .official,
            platformOrigin: normPlatform ?? CycleKitAuthConstants.defaultPlatformOrigin,
            apiOrigin: normApi ?? CycleKitAuthConstants.defaultApiOrigin,
            oauthClientId: (cleanClientId?.isEmpty == false) ? cleanClientId : CycleKitAuthConstants.iosStaticClientId,
            oauthResource: (cleanResource?.isEmpty == false) ? cleanResource : CycleKitAuthConstants.defaultOAuthResource
        )
    }
}

public enum NetworkRequestCategory: String, Sendable, Equatable, CaseIterable {
    case oauth
    case catalogSync
    case todayStatus
    case fitUpload
    case feedback
    case embeddedWeb
}

/// Thread-safe observable network call counter allowing offline/demo tests to prove 0 outbound requests.
public final class ObservableNetworkActivityCounter: @unchecked Sendable {
    public static let shared = ObservableNetworkActivityCounter()

    private let lock = NSLock()
    private var counts: [NetworkRequestCategory: Int] = [:]

    public init() {}

    public func record(_ category: NetworkRequestCategory) {
        lock.lock()
        counts[category, default: 0] += 1
        lock.unlock()
    }

    public func count(for category: NetworkRequestCategory) -> Int {
        lock.lock()
        defer { lock.unlock() }
        return counts[category, default: 0]
    }

    public var totalCalls: Int {
        lock.lock()
        defer { lock.unlock() }
        return counts.values.reduce(0, +)
    }

    public func reset() {
        lock.lock()
        counts.removeAll()
        lock.unlock()
    }
}
