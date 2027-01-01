import Foundation

public enum CycleStopVersionFormat: String, Sendable, Equatable, CaseIterable {
    case full
    case compact
    case copyable
}

public enum CycleStopVersionFormatter {
    private static func isValidBuildScalar(_ scalar: Unicode.Scalar) -> Bool {
        let v = scalar.value
        return (v >= 0x30 && v <= 0x39) // 0-9
            || (v >= 0x41 && v <= 0x5A) // A-Z
            || (v >= 0x61 && v <= 0x7A) // a-z
            || v == 0x2E || v == 0x5F || v == 0x2D // . _ -
    }

    public static func normalizeBuildNumber(_ raw: String?) -> String? {
        guard let raw else { return nil }
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty,
              trimmed != "0",
              trimmed.count <= 32,
              trimmed.unicodeScalars.allSatisfy(isValidBuildScalar) else {
            return nil
        }
        return trimmed
    }

    public static func normalizeVersionCore(_ raw: String?) -> String {
        guard let raw else { return "0.9.0" }
        var trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        while trimmed.hasPrefix("v") || trimmed.hasPrefix("V") {
            trimmed.removeFirst()
        }
        return trimmed.isEmpty ? "0.9.0" : trimmed
    }

    /// Cross-platform CycleStop version formatter (Diana spec CS-VERSION-BUILD-2026-12-31):
    /// - `.full`: `CycleStop v0.9.0 (903)` (or `CycleStop v0.9.0` without valid build)
    /// - `.compact`: `v0.9.0 (903)` (or `v0.9.0`)
    /// - `.copyable`: `CycleStop v0.9.0 (903) · iPadOS`
    /// Never renders empty parentheses `()` or `(0)`.
    public static func format(
        version: String,
        build: String?,
        format: CycleStopVersionFormat = .full,
        platform: String = "iPadOS",
        showBuild: Bool = true
    ) -> String {
        let cleanVersion = normalizeVersionCore(version)
        let validBuild = showBuild ? normalizeBuildNumber(build) : nil
        let buildSuffix = validBuild.map { " (\($0))" } ?? ""

        switch format {
        case .compact:
            return "v\(cleanVersion)\(buildSuffix)"
        case .full:
            return "CycleStop v\(cleanVersion)\(buildSuffix)"
        case .copyable:
            let cleanPlatform = platform.trimmingCharacters(in: .whitespacesAndNewlines)
            let base = "CycleStop v\(cleanVersion)\(buildSuffix)"
            return cleanPlatform.isEmpty ? base : "\(base) · \(cleanPlatform)"
        }
    }

    public static func bundleVersionInfo(bundle: Bundle = .main) -> (version: String, build: String?) {
        let ver = (bundle.infoDictionary?["CFBundleShortVersionString"] as? String) ?? "0.9.0"
        let build = normalizeBuildNumber(bundle.infoDictionary?["CFBundleVersion"] as? String)
        return (normalizeVersionCore(ver), build)
    }
}

public func formatCycleStopVersion(
    _ version: String,
    build: String? = nil,
    format: CycleStopVersionFormat = .full,
    platform: String = "iPadOS",
    showBuild: Bool = true
) -> String {
    CycleStopVersionFormatter.format(
        version: version,
        build: build,
        format: format,
        platform: platform,
        showBuild: showBuild
    )
}
