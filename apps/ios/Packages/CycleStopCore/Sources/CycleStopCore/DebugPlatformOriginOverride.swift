import Foundation

/// Split-origin configuration resolved for the embedded Platform WKWebView.
/// - `documentOrigin`: origin loaded in `WKWebView` (production ``, or
///   Debug-only `http://127.0.0.1:5173` / LAN IP).
/// - `apiUpstreamOrigin`: ALWAYS strictly `` so M-Auth-B `NativeFetchProxyBridge`
///   continues injecting real OAuth `Bearer cs_oat_*` tokens against production APIs during local UI preview.
public struct PlatformOriginConfiguration: Sendable, Equatable {
    public let documentOrigin: String
    public let apiUpstreamOrigin: String
    public let allowLoopbackHttp: Bool
    public let allowLanDebugHost: Bool
    public let isLocalOverrideActive: Bool

    public init(
        documentOrigin: String,
        apiUpstreamOrigin: String = CycleKitAuthConstants.defaultPlatformOrigin,
        allowLoopbackHttp: Bool = false,
        allowLanDebugHost: Bool = false,
        isLocalOverrideActive: Bool = false
    ) {
        self.documentOrigin = documentOrigin
        self.apiUpstreamOrigin = apiUpstreamOrigin
        self.allowLoopbackHttp = allowLoopbackHttp
        self.allowLanDebugHost = allowLanDebugHost
        self.isLocalOverrideActive = isLocalOverrideActive
    }

    public var allowedMessageOrigins: Set<String> {
        var set: Set<String> = [apiUpstreamOrigin, documentOrigin]
        if isLocalOverrideActive {
            set.insert(documentOrigin)
        }
        return set
    }
}

/// Strictly `#if DEBUG`-isolated local Platform 5173 document origin override.
/// Release builds compile out all loopback / LAN branches so zero debug networking can leak to production.
public enum DebugPlatformOriginOverride {
    public static let defaultLocal5173Origin = "http://127.0.0.1:5173"

    public static func resolve(
        requestedOverride: String?,
        allowLanDebugHost: Bool = false
    ) -> PlatformOriginConfiguration {
        #if DEBUG
        if let raw = requestedOverride?.trimmingCharacters(in: .whitespacesAndNewlines),
           !raw.isEmpty,
           let normalized = EmbeddedFetchAllowlist.normalizeAllowedOrigin(
               raw,
               allowLoopbackHttp: true,
               allowLanDebugHost: allowLanDebugHost
           ) {
            let isLocal = normalized.hasPrefix("http://")
            return PlatformOriginConfiguration(
                documentOrigin: normalized,
                apiUpstreamOrigin: CycleKitAuthConstants.defaultPlatformOrigin,
                allowLoopbackHttp: isLocal,
                allowLanDebugHost: isLocal && allowLanDebugHost,
                isLocalOverrideActive: isLocal
            )
        }
        #endif
        return PlatformOriginConfiguration(
            documentOrigin: CycleKitAuthConstants.defaultPlatformOrigin,
            apiUpstreamOrigin: CycleKitAuthConstants.defaultPlatformOrigin,
            allowLoopbackHttp: false,
            allowLanDebugHost: false,
            isLocalOverrideActive: false
        )
    }
}
