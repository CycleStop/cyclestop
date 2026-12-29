import Foundation

public enum TokenRedactor {
    private static let privateKeyBlockRegex: NSRegularExpression = {
        try! NSRegularExpression(
            pattern: #"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----"#,
            options: []
        )
    }()

    private static let headerLineSecretRegex: NSRegularExpression = {
        try! NSRegularExpression(
            pattern: #"(?i)\b(authorization|(?:set-)?cookie)\s*:\s*[^\r\n]+"#,
            options: []
        )
    }()

    private static let sensitiveTokenRegex: NSRegularExpression = {
        try! NSRegularExpression(
            pattern: #"(?i)(Bearer\s+[A-Za-z0-9._~+/-]+=*|Basic\s+[A-Za-z0-9+/=]{6,}|cs_(?:oat|ort|pat|oac|ocs)_[A-Za-z0-9._~+/-]+|CSRC-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4})"#,
            options: []
        )
    }()

    private static let quotedKeyValueRegex: NSRegularExpression = {
        try! NSRegularExpression(
            pattern: #"(["'])([A-Za-z_][A-Za-z0-9_ -]*)\1\s*:\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^,\s\}\]]+)"#,
            options: []
        )
    }()

    private static let inlineKeyValueRegex: NSRegularExpression = {
        try! NSRegularExpression(
            pattern: #"(?i)\b(authorization|authorization[-_ ]?code|code[-_ ]?verifier|cookie|set[-_ ]?cookie|password|current[-_ ]?password|new[-_ ]?password|old[-_ ]?password|passcode|otp|access[-_ ]?token|refresh[-_ ]?token|id[-_ ]?token|session[-_ ]?(?:token|secret|material|key)|auth[-_ ]?token|api[-_ ]?token|bearer[-_ ]?token|oauth[-_ ]?token|personal[-_ ]?token|sudo[-_ ]?token|token|secret|client[-_ ]?secret|app[-_ ]?secret|webhook[-_ ]?secret|private[-_ ]?key|api[-_ ]?key|credential|credentials)\s*([=:])\s*("[^"]*"|'[^']*'|[^\s,;&\}]+)"#,
            options: []
        )
    }()

    private static let sensitiveKeyRegex: NSRegularExpression = {
        try! NSRegularExpression(
            pattern: #"^(?:authorization|authorization[-_ ]?code|code[-_ ]?verifier|cookie|set[-_ ]?cookie|x[-_ ]?cloudbase[-_ ]?context|password|current[-_ ]?password|new[-_ ]?password|old[-_ ]?password|passcode|otp|one[-_ ]?time[-_ ]?password|verification[-_ ]?(?:code|token|secret)|sudo[-_ ]?token|js[-_ ]?code|access[-_ ]?token|refresh[-_ ]?token|id[-_ ]?token|session[-_ ]?(?:token|secret|material|key)|plain[-_ ]?(?:token|code)|redeem[-_ ]?code|personal[-_ ]?token|token|auth[-_ ]?token|api[-_ ]?token|bearer[-_ ]?token|oauth[-_ ]?token|credential[-_ ]?token|ticket|custom[-_ ]?ticket|login[-_ ]?ticket|secret|client[-_ ]?secret|app[-_ ]?secret|webhook[-_ ]?secret|private[-_ ]?key|api[-_ ]?key|credential|credentials|db[-_ ]?(?:password|credential)|database[-_ ]?(?:password|credential))$"#,
            options: [.caseInsensitive]
        )
    }()

    private static let macAddressRegex: NSRegularExpression = {
        try! NSRegularExpression(
            pattern: #"\b(?:[0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}\b"#,
            options: []
        )
    }()

    private static let httpUrlRegex: NSRegularExpression = {
        try! NSRegularExpression(
            pattern: #"(?i)https?://[^\s"'<>]+"#,
            options: []
        )
    }()

    private static let sensitiveQueryKeyFragments: [String] = [
        "token", "auth", "code", "verifier", "secret", "password", "passcode",
        "cookie", "ticket", "session", "credential", "sig", "signature", "key"
    ]

    public static func isSafeHeaderToken(_ token: String?) -> Bool {
        guard let token, !token.isEmpty else { return false }
        return !token.unicodeScalars.contains { scalar in
            scalar.value == 0 || scalar.value == 0x0A || scalar.value == 0x0D
        }
    }

    public static func formatTokenHint(_ token: String) -> String {
        if token.hasPrefix("cs_oat_") { return "cs_oat_•••• (redacted)" }
        if token.hasPrefix("cs_ort_") { return "cs_ort_•••• (redacted)" }
        return "token_•••• (redacted)"
    }

    public static func isSensitiveKey(_ key: String) -> Bool {
        let trimmed = key.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return false }
        let normalized = normalizeKeyForSensitivityCheck(trimmed)
        let normRange = NSRange(normalized.startIndex..<normalized.endIndex, in: normalized)
        if sensitiveKeyRegex.firstMatch(in: normalized, options: [], range: normRange) != nil {
            return true
        }
        let rawRange = NSRange(trimmed.startIndex..<trimmed.endIndex, in: trimmed)
        return sensitiveKeyRegex.firstMatch(in: trimmed, options: [], range: rawRange) != nil
    }

    private static func normalizeKeyForSensitivityCheck(_ key: String) -> String {
        var out = ""
        for scalar in key.unicodeScalars {
            if CharacterSet.uppercaseLetters.contains(scalar) {
                out.append("_")
                out.append(Character(scalar).lowercased())
            } else if CharacterSet.alphanumerics.contains(scalar) {
                out.append(Character(scalar))
            } else {
                out.append("_")
            }
        }
        while out.contains("__") {
            out = out.replacingOccurrences(of: "__", with: "_")
        }
        return out.trimmingCharacters(in: CharacterSet(charactersIn: "_"))
    }

    public static func redactMacAddresses(_ input: String) -> String {
        let range = NSRange(input.startIndex..<input.endIndex, in: input)
        return macAddressRegex.stringByReplacingMatches(in: input, options: [], range: range, withTemplate: "[REDACTED_MAC]")
    }

    public static func redactLogText(_ input: String) -> String {
        var result = input.replacingOccurrences(of: "\u{0000}", with: "")
        result = replaceAll(privateKeyBlockRegex, in: result, with: "[REDACTED_TOKEN]")

        // Quoted JSON-like key/value pairs for sensitive keys
        let quotedMatches = quotedKeyValueRegex.matches(
            in: result,
            options: [],
            range: NSRange(result.startIndex..<result.endIndex, in: result)
        )
        for match in quotedMatches.reversed() {
            guard match.numberOfRanges >= 3,
                  let fullRange = Range(match.range(at: 0), in: result),
                  let quoteRange = Range(match.range(at: 1), in: result),
                  let keyRange = Range(match.range(at: 2), in: result) else {
                continue
            }
            let key = String(result[keyRange])
            if isSensitiveKey(key) {
                let quote = String(result[quoteRange])
                result.replaceSubrange(fullRange, with: "\(quote)\(key)\(quote):\"[REDACTED_TOKEN]\"")
            }
        }

        // Authorization / Cookie / Set-Cookie header lines
        let headerMatches = headerLineSecretRegex.matches(
            in: result,
            options: [],
            range: NSRange(result.startIndex..<result.endIndex, in: result)
        )
        for match in headerMatches.reversed() {
            guard match.numberOfRanges >= 2,
                  let fullRange = Range(match.range(at: 0), in: result),
                  let keyRange = Range(match.range(at: 1), in: result) else {
                continue
            }
            let key = String(result[keyRange])
            result.replaceSubrange(fullRange, with: "\(key): [REDACTED_TOKEN]")
        }

        result = replaceAll(sensitiveTokenRegex, in: result, with: "[REDACTED_TOKEN]")

        // Inline key=value / key:value secrets
        let inlineMatches = inlineKeyValueRegex.matches(
            in: result,
            options: [],
            range: NSRange(result.startIndex..<result.endIndex, in: result)
        )
        for match in inlineMatches.reversed() {
            guard match.numberOfRanges >= 3,
                  let fullRange = Range(match.range(at: 0), in: result),
                  let keyRange = Range(match.range(at: 1), in: result),
                  let sepRange = Range(match.range(at: 2), in: result) else {
                continue
            }
            let key = String(result[keyRange])
            let sep = String(result[sepRange])
            result.replaceSubrange(fullRange, with: "\(key)\(sep)[REDACTED_TOKEN]")
        }

        // Strip arbitrary http(s):// URLs from free-form log/diagnostic text
        result = replaceAll(httpUrlRegex, in: result, with: "[REDACTED_URL]")

        return result
    }

    private static let uuidSegmentRegex: NSRegularExpression = {
        try! NSRegularExpression(
            pattern: #"^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$"#,
            options: []
        )
    }()

    private static let numericIdSegmentRegex: NSRegularExpression = {
        try! NSRegularExpression(pattern: #"^\d{3,}$"#, options: [])
    }()

    private static let idBearingResourceParents: Set<String> = [
        "activities", "activity", "activity-records", "rides", "users", "athletes", "feedback", "support-feedback"
    ]

    private static let knownStaticSubpaths: Set<String> = [
        "summary", "list", "push", "intervals", "fit", "upload", "uploads", "sync", "ping",
        "bootstrap", "profile", "basic", "data-sources", "calendar", "activitys", "athlete-profile"
    ]

    /// Scrubs path segments that look like UUIDs, numeric IDs, or resource IDs (such as activity IDs)
    /// into `:id` so diagnostic logs never expose activity/user identifiers.
    public static func redactPathIdentifiers(_ rawPath: String) -> String {
        let clean = redactMacAddresses(redactLogText(rawPath))
        guard !clean.isEmpty else { return "/" }
        let hadLeadingSlash = clean.hasPrefix("/")
        let parts = clean.split(separator: "/", omittingEmptySubsequences: true).map(String.init)
        var out: [String] = []
        out.reserveCapacity(parts.count)
        for (idx, seg) in parts.enumerated() {
            let range = NSRange(seg.startIndex..<seg.endIndex, in: seg)
            let isUuid = uuidSegmentRegex.firstMatch(in: seg, options: [], range: range) != nil
            let isNumericId = numericIdSegmentRegex.firstMatch(in: seg, options: [], range: range) != nil
            let prevLower = idx > 0 ? parts[idx - 1].lowercased() : ""
            let isResourceChildId = idBearingResourceParents.contains(prevLower)
                && !knownStaticSubpaths.contains(seg.lowercased())
                && (seg.rangeOfCharacter(from: .decimalDigits) != nil || seg.count >= 16)
            if isUuid || isNumericId || isResourceChildId {
                out.append(":id")
            } else {
                out.append(seg)
            }
        }
        let joined = out.joined(separator: "/")
        return hadLeadingSlash ? "/\(joined)" : joined
    }

    /// Redacts a URL down to its sanitized path (no scheme/host/activity IDs) and non-sensitive query parameter key names ONLY.
    /// All query values are dropped, and any query key matching sensitive fragments (token/code/secret/etc.) is stripped.
    public static func redactUrlPathAndQueryKeys(_ rawUrl: String?) -> String {
        guard let rawUrl else { return "" }
        let trimmed = rawUrl.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return "" }
        guard let components = URLComponents(string: trimmed) else {
            let pathOnly = String(trimmed.split(separator: "?", maxSplits: 1).first ?? Substring(trimmed))
            return redactPathIdentifiers(pathOnly)
        }
        let rawPath = components.path.isEmpty ? "/" : components.path
        let safePath = redactPathIdentifiers(rawPath)
        let safeKeys: [String] = (components.queryItems ?? []).compactMap { item in
            let name = item.name.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !name.isEmpty else { return nil }
            let lower = name.lowercased()
            if isSensitiveKey(name) || sensitiveQueryKeyFragments.contains(where: { lower.contains($0) }) {
                return nil
            }
            return redactLogText(name)
        }
        var uniqueKeys: [String] = []
        var seen: Set<String> = []
        for k in safeKeys where !seen.contains(k) {
            seen.insert(k)
            uniqueKeys.append(k)
        }
        guard !uniqueKeys.isEmpty else { return safePath }
        return "\(safePath)?\(uniqueKeys.joined(separator: "&"))"
    }

    private static func replaceAll(_ regex: NSRegularExpression, in text: String, with template: String) -> String {
        let range = NSRange(text.startIndex..<text.endIndex, in: text)
        return regex.stringByReplacingMatches(in: text, options: [], range: range, withTemplate: template)
    }
}

/// Pure Swift origin & path allowlist for M-Auth-B native `fetch` proxy and `WKWebView` navigation.
/// 1:1 security parity with Android `EmbeddedFetchAllowlist.kt` and desktop `embeddedWebSession.ts`.
public enum EmbeddedFetchAllowlist {
    private static let maxUrlLength = 4096
    private static let maxExternalUrlLength = 2048
    private static let maxSubRouteLength = 512

    public static let defaultWebOrigins: Set<String> = [CycleKitAuthConstants.defaultPlatformOrigin]
    private static let loopbackHosts: Set<String> = ["127.0.0.1", "localhost"]
    private static let intervalsOAuthOrigins: Set<String> = []
    private static let allowedThemes: Set<String> = ["light", "dark"]
    private static let allowedEmbedModes: Set<String> = ["ipad", "desktop", "mobile"]

    private static let allowedRequestHeaders: Set<String> = [
        "accept",
        "content-type",
        "if-none-match",
        "if-match"
    ]
    private static let allowedRequestHeaderPrefix = "x-cs-"
    private static let strippedResponseHeaders: Set<String> = [
        "set-cookie",
        "authorization",
        "proxy-authenticate"
    ]

    private static let protocolPrefixRegex = try! NSRegularExpression(pattern: #"^[A-Za-z][A-Za-z0-9+.-]*:"#)
    private static let rawDotSegmentRegex = try! NSRegularExpression(pattern: #"(?:^|/)\.{1,2}(?:/|$)"#)
    private static let matrixParamTraversalRegex = try! NSRegularExpression(pattern: #"(?:^|/)(?:\.{1,2};|;\.{1,2})|;"#)
    private static let encodedTraversalRegex = try! NSRegularExpression(pattern: #"(?i)%(?:2e|2f|5c|3b)"#)
    private static let webApiPathRegex = try! NSRegularExpression(
        pattern: #"^/(?:platform/api/v1(?:/.*)?|agent(?:/.*)?|platform/auth/v1(?:/.*)?|dashboard/api/v1/snapshot)$"#
    )
    private static let bearerInjectionPathRegex = try! NSRegularExpression(
        pattern: #"^/(?:platform/api/v1(?:/.*)?|agent(?:/.*)?)$"#
    )
    private static let safeSubRoutePathRegex = try! NSRegularExpression(
        pattern: #"^/(?:me(?:/[A-Za-z0-9_-]+)*|performance(?:/[A-Za-z0-9_-]+)*)$"#
    )
    private static let headerNameRegex = try! NSRegularExpression(pattern: #"^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,128}$"#)

    private static func containsControlChars(_ s: String) -> Bool {
        s.unicodeScalars.contains { $0.value <= 0x1F || $0.value == 0x7F }
    }

    private static func matches(_ regex: NSRegularExpression, in text: String) -> Bool {
        let range = NSRange(text.startIndex..<text.endIndex, in: text)
        return regex.firstMatch(in: text, options: [], range: range) != nil
    }

    private static func fullMatch(_ regex: NSRegularExpression, in text: String) -> Bool {
        let range = NSRange(text.startIndex..<text.endIndex, in: text)
        guard let m = regex.firstMatch(in: text, options: [], range: range) else { return false }
        return m.range.location == 0 && m.range.length == range.length
    }

    private static func isLoopbackOrAllowedLocalHost(_ host: String, allowLanDebugHost: Bool) -> Bool {
        if loopbackHosts.contains(host) { return true }
        guard allowLanDebugHost else { return false }
        // Permit RFC1918 private IPv4 literals only when explicitly enabled in Debug builds
        if host.hasPrefix("192.168.") || host.hasPrefix("10.") { return true }
        if host.hasPrefix("172.") {
            let parts = host.split(separator: ".")
            if parts.count == 4, let second = Int(parts[1]), (16...31).contains(second) {
                return true
            }
        }
        return false
    }

    /// Validates and normalizes an allowed origin string (strictly HTTPS unless `allowLoopbackHttp`
    /// is explicitly enabled by Debug builds for `127.0.0.1` / `localhost` / optional LAN dev server).
    public static func normalizeAllowedOrigin(
        _ raw: String,
        allowLoopbackHttp: Bool = false,
        allowLanDebugHost: Bool = false
    ) -> String? {
        guard !raw.isEmpty, raw.count <= maxExternalUrlLength else { return nil }
        guard !containsControlChars(raw), !raw.contains("\\"), !raw.contains("#") else { return nil }
        guard let components = URLComponents(string: raw),
              let scheme = components.scheme?.lowercased(),
              let host = components.host?.lowercased(), !host.isEmpty else {
            return nil
        }
        let isHttps = scheme == "https"
        let isAllowedLoopback = allowLoopbackHttp && scheme == "http" &&
            isLoopbackOrAllowedLocalHost(host, allowLanDebugHost: allowLanDebugHost)
        guard isHttps || isAllowedLoopback else { return nil }
        guard components.user == nil, components.password == nil else { return nil }
        let rawPath = components.percentEncodedPath
        guard rawPath.isEmpty || rawPath == "/" else { return nil }
        guard components.percentEncodedQuery == nil, components.percentEncodedFragment == nil else { return nil }
        let portPart: String
        if let port = components.port {
            if (isHttps && port == 443) || (!isHttps && port == 80) {
                portPart = ""
            } else {
                portPart = ":\(port)"
            }
        } else {
            portPart = ""
        }
        return "\(scheme)://\(host)\(portPart)"
    }

    public static func isAllowedWebMessageOrigin(
        sourceOrigin: String?,
        allowedOrigins: Set<String> = defaultWebOrigins,
        allowLoopbackHttp: Bool = false,
        allowLanDebugHost: Bool = false
    ) -> Bool {
        guard let sourceOrigin, !sourceOrigin.isEmpty else { return false }
        guard let normalized = normalizeAllowedOrigin(
            sourceOrigin,
            allowLoopbackHttp: allowLoopbackHttp,
            allowLanDebugHost: allowLanDebugHost
        ) else {
            return false
        }
        let normalizedAllowed = Set(allowedOrigins.compactMap {
            normalizeAllowedOrigin($0, allowLoopbackHttp: allowLoopbackHttp, allowLanDebugHost: allowLanDebugHost)
        })
        return normalizedAllowed.contains(normalized)
    }

    /// Resolves a relative or absolute fetch target URL against `baseOrigin` and enforces the
    /// exact M-Auth-B origin + path allowlist.
    public static func resolveAllowedFetchUrl(
        rawUrl: String?,
        baseOrigin: String = CycleKitAuthConstants.defaultPlatformOrigin,
        allowedOrigins: Set<String> = defaultWebOrigins,
        allowLoopbackHttp: Bool = false,
        allowLanDebugHost: Bool = false
    ) -> String? {
        guard let rawUrl, !rawUrl.isEmpty, rawUrl.count <= maxUrlLength else { return nil }
        guard !containsControlChars(rawUrl), !rawUrl.contains("\\"), !rawUrl.contains("#") else { return nil }
        guard !rawUrl.hasPrefix("//") else { return nil }

        // API upstream baseOrigin is ALWAYS strictly HTTPS.
        guard let normalizedBase = normalizeAllowedOrigin(baseOrigin, allowLoopbackHttp: false) else { return nil }
        let normalizedAllowed = Set(allowedOrigins.compactMap {
            normalizeAllowedOrigin($0, allowLoopbackHttp: allowLoopbackHttp, allowLanDebugHost: allowLanDebugHost)
        })
        if !normalizedAllowed.contains(normalizedBase) && !allowLoopbackHttp {
            return nil
        }

        let candidateRaw: String
        if rawUrl.hasPrefix("/") {
            candidateRaw = "\(normalizedBase)\(rawUrl)"
        } else if matches(protocolPrefixRegex, in: rawUrl) {
            candidateRaw = rawUrl
        } else {
            return nil
        }

        guard let components = URLComponents(string: candidateRaw),
              let scheme = components.scheme?.lowercased(),
              let host = components.host?.lowercased(), !host.isEmpty else {
            return nil
        }
        let isHttps = scheme == "https"
        let isAllowedLoopback = allowLoopbackHttp && scheme == "http" &&
            isLoopbackOrAllowedLocalHost(host, allowLanDebugHost: allowLanDebugHost)
        guard isHttps || isAllowedLoopback else { return nil }
        guard components.user == nil, components.password == nil, components.percentEncodedFragment == nil else {
            return nil
        }

        let portPart: String
        if let port = components.port {
            if (isHttps && port == 443) || (!isHttps && port == 80) {
                portPart = ""
            } else {
                portPart = ":\(port)"
            }
        } else {
            portPart = ""
        }
        let requestOrigin = "\(scheme)://\(host)\(portPart)"
        let originPermitted = normalizedAllowed.contains(requestOrigin) ||
            (allowLoopbackHttp && requestOrigin == normalizedBase)
        guard originPermitted else { return nil }

        let rawPath = components.percentEncodedPath
        guard !rawPath.isEmpty, rawPath.hasPrefix("/") else { return nil }
        guard !rawPath.contains("//") else { return nil }
        guard !matches(rawDotSegmentRegex, in: rawPath) else { return nil }
        guard !matches(matrixParamTraversalRegex, in: rawPath) else { return nil }
        guard !matches(encodedTraversalRegex, in: rawPath) else { return nil }
        guard fullMatch(webApiPathRegex, in: rawPath) else { return nil }

        // Route loopback-origin API fetches onto the HTTPS upstream baseOrigin (real account auth).
        let upstreamOrigin = isAllowedLoopback ? normalizedBase : requestOrigin
        let queryPart = components.percentEncodedQuery.map { "?\($0)" } ?? ""
        return "\(upstreamOrigin)\(rawPath)\(queryPart)"
    }

    /// Returns `true` iff `rawUrl` resolves to an allowed HTTPS origin AND a path eligible for
    /// automatic native `Authorization: Bearer cs_oat_*` injection (`/platform/api/v1/...` or `/agent/...`).
    public static func shouldInjectBearerToken(
        rawUrl: String?,
        baseOrigin: String = CycleKitAuthConstants.defaultPlatformOrigin,
        allowedOrigins: Set<String> = defaultWebOrigins,
        allowLoopbackHttp: Bool = false,
        allowLanDebugHost: Bool = false
    ) -> Bool {
        guard let resolved = resolveAllowedFetchUrl(
            rawUrl: rawUrl,
            baseOrigin: baseOrigin,
            allowedOrigins: allowedOrigins,
            allowLoopbackHttp: allowLoopbackHttp,
            allowLanDebugHost: allowLanDebugHost
        ) else {
            return false
        }
        guard let components = URLComponents(string: resolved),
              components.scheme?.lowercased() == "https" else {
            return false
        }
        return fullMatch(bearerInjectionPathRegex, in: components.percentEncodedPath)
    }

    public static func isSamePlatformOrigin(
        candidateUrl: String?,
        platformOrigin: String = CycleKitAuthConstants.defaultPlatformOrigin,
        allowLoopbackHttp: Bool = false,
        allowLanDebugHost: Bool = false
    ) -> Bool {
        guard let candidateUrl, !candidateUrl.isEmpty, candidateUrl.count <= maxUrlLength else { return false }
        guard !containsControlChars(candidateUrl), !candidateUrl.contains("\\") else { return false }
        guard let base = normalizeAllowedOrigin(
            platformOrigin,
            allowLoopbackHttp: allowLoopbackHttp,
            allowLanDebugHost: allowLanDebugHost
        ) else {
            return false
        }
        guard let components = URLComponents(string: candidateUrl),
              let scheme = components.scheme?.lowercased(),
              let host = components.host?.lowercased(), !host.isEmpty else {
            return false
        }
        let isHttps = scheme == "https"
        let isAllowedLoopback = allowLoopbackHttp && scheme == "http" &&
            isLoopbackOrAllowedLocalHost(host, allowLanDebugHost: allowLanDebugHost)
        guard isHttps || isAllowedLoopback else { return false }
        guard components.user == nil, components.password == nil else { return nil != nil }
        let portPart: String
        if let port = components.port {
            if (isHttps && port == 443) || (!isHttps && port == 80) {
                portPart = ""
            } else {
                portPart = ":\(port)"
            }
        } else {
            portPart = ""
        }
        return "\(scheme)://\(host)\(portPart)" == base
    }

    public static func isSafeEmbeddedSubRoute(_ subRoute: String?) -> Bool {
        guard let subRoute, !subRoute.isEmpty, subRoute.count <= maxSubRouteLength else { return false }
        guard !containsControlChars(subRoute),
              !subRoute.contains("\\"),
              !subRoute.contains("#"),
              !subRoute.contains("//"),
              !subRoute.hasPrefix("//"),
              !matches(protocolPrefixRegex, in: subRoute) else {
            return false
        }
        let pathPart = String(subRoute.split(separator: "?", maxSplits: 1).first ?? "")
        guard !matches(rawDotSegmentRegex, in: pathPart),
              !matches(matrixParamTraversalRegex, in: pathPart),
              !matches(encodedTraversalRegex, in: pathPart) else {
            return false
        }
        return fullMatch(safeSubRoutePathRegex, in: pathPart)
    }

    public static func isAllowedHttpsExternalUrl(_ candidateUrl: String?) -> Bool {
        guard let candidateUrl, !candidateUrl.isEmpty, candidateUrl.count <= maxExternalUrlLength else { return false }
        guard !containsControlChars(candidateUrl), !candidateUrl.contains("\\") else { return false }
        guard let components = URLComponents(string: candidateUrl) else { return false }
        return components.scheme?.lowercased() == "https" &&
            !(components.host ?? "").isEmpty &&
            components.user == nil &&
            components.password == nil
    }

    public static func isIntervalsAuthorizeUrl(_ candidateUrl: String?) -> Bool {
        guard isAllowedHttpsExternalUrl(candidateUrl),
              let candidateUrl,
              let components = URLComponents(string: candidateUrl),
              let host = components.host?.lowercased() else {
            return false
        }
        let portPart = (components.port == nil || components.port == 443) ? "" : ":\(components.port!)"
        return intervalsOAuthOrigins.contains("https://\(host)\(portPart)")
    }

    public static func isIntervalsCallbackUrl(
        _ candidateUrl: String?,
        platformOrigin: String = CycleKitAuthConstants.defaultPlatformOrigin
    ) -> Bool {
        guard isSamePlatformOrigin(candidateUrl: candidateUrl, platformOrigin: platformOrigin, allowLoopbackHttp: false),
              let candidateUrl,
              let components = URLComponents(string: candidateUrl) else {
            return false
        }
        let rawPath = components.percentEncodedPath
        guard !matches(rawDotSegmentRegex, in: rawPath),
              !matches(matrixParamTraversalRegex, in: rawPath),
              !matches(encodedTraversalRegex, in: rawPath) else {
            return false
        }
        return rawPath == CycleKitAuthConstants.intervalsCallbackPath ||
            rawPath == "\(CycleKitAuthConstants.intervalsCallbackPath)/"
    }

    public static func buildIntervalsCallbackHandoffUrl(
        callbackUrl: String,
        platformOrigin: String = CycleKitAuthConstants.defaultPlatformOrigin,
        embedMode: String = "ipad",
        theme: String = "dark"
    ) -> String? {
        guard isIntervalsCallbackUrl(callbackUrl, platformOrigin: platformOrigin),
              let normalizedOrigin = normalizeAllowedOrigin(platformOrigin, allowLoopbackHttp: false),
              let components = URLComponents(string: callbackUrl) else {
            return nil
        }
        let resolvedEmbed = allowedEmbedModes.contains(embedMode) ? embedMode : "ipad"
        let resolvedTheme = allowedThemes.contains(theme) ? theme : "dark"
        var items = components.queryItems ?? []
        items.removeAll { $0.name == "embed" || $0.name == "theme" }
        items.append(URLQueryItem(name: "embed", value: resolvedEmbed))
        items.append(URLQueryItem(name: "theme", value: resolvedTheme))
        var out = URLComponents(string: "\(normalizedOrigin)\(CycleKitAuthConstants.intervalsCallbackPath)")
        out?.queryItems = items
        return out?.string
    }

    /// Strict request header allowlist (1:1 parity with Android `NativeFetchProxyBridge`).
    public static func sanitizeRequestHeaders(_ rawHeaders: [String: String]) -> [String: String] {
        var result: [String: String] = [:]
        for (rawName, value) in rawHeaders {
            let name = rawName.trimmingCharacters(in: .whitespacesAndNewlines)
            let lower = name.lowercased()
            guard !name.isEmpty else { continue }
            let permitted = allowedRequestHeaders.contains(lower) ||
                (lower.hasPrefix(allowedRequestHeaderPrefix) && lower.count > allowedRequestHeaderPrefix.count)
            guard permitted, fullMatch(headerNameRegex, in: name) else { continue }
            guard !value.unicodeScalars.contains(where: { $0.value == 0 || $0.value == 0x0A || $0.value == 0x0D }) else {
                continue
            }
            result[name] = value
        }
        return result
    }

    public static func isStrippedResponseHeader(_ headerName: String) -> Bool {
        strippedResponseHeaders.contains(headerName.lowercased())
    }
}

/// Authoritative URL builder for M-Auth-B / Bridge v2 embedded CycleStop Platform channels.
public enum EmbeddedPlatformUrls {
    public static let embedParam = "ipad"
    private static let isoDayRegex = try! NSRegularExpression(pattern: #"^\d{4}-\d{2}-\d{2}$"#)
    private static let strictQueryValueAllowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-._~"))

    public static func themeValue(darkTheme: Bool) -> String {
        darkTheme ? "dark" : "light"
    }

    /// Strict RFC 3986 query value percent-encoding (rejects unencoded `&`, `=`, `#`, `?`, `/`, `+`, `%`).
    public static func encodeQueryValue(_ value: String) -> String {
        value.addingPercentEncoding(withAllowedCharacters: strictQueryValueAllowed) ?? ""
    }

    public static func calendarUrl(
        darkTheme: Bool,
        origin: String = CycleKitAuthConstants.defaultPlatformOrigin,
        focusDateIso: String? = nil,
        openCourseStudio: Bool = false
    ) -> String {
        let base = origin.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        var url = "\(base)/performance/calendar?embed=\(embedParam)&theme=\(themeValue(darkTheme: darkTheme))"
        if let focus = focusDateIso?.trimmingCharacters(in: .whitespacesAndNewlines),
           isoDayRegex.firstMatch(in: focus, range: NSRange(focus.startIndex..<focus.endIndex, in: focus)) != nil {
            url += "&date=\(focus)"
        }
        if openCourseStudio {
            url += "&panel=course-studio"
        }
        return url
    }

    public static func activitiesUrl(
        darkTheme: Bool,
        origin: String = CycleKitAuthConstants.defaultPlatformOrigin
    ) -> String {
        let base = origin.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        return "\(base)/performance/activitys?embed=\(embedParam)&theme=\(themeValue(darkTheme: darkTheme))"
    }

    public static func performanceUrl(
        darkTheme: Bool,
        origin: String = CycleKitAuthConstants.defaultPlatformOrigin
    ) -> String {
        let base = origin.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        return "\(base)/performance/athlete-profile?embed=\(embedParam)&theme=\(themeValue(darkTheme: darkTheme))"
    }

    public static func meSubpageUrl(
        subRoute: String,
        darkTheme: Bool,
        origin: String = CycleKitAuthConstants.defaultPlatformOrigin
    ) -> String {
        let base = origin.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let trimmed = subRoute.trimmingCharacters(in: .whitespacesAndNewlines)
        let safeRoute = (trimmed.hasPrefix("/me") && EmbeddedFetchAllowlist.isSafeEmbeddedSubRoute(trimmed))
            ? trimmed
            : "/me/data-sources"
        let sep = safeRoute.contains("?") ? "&" : "?"
        return "\(base)\(safeRoute)\(sep)embed=\(embedParam)&theme=\(themeValue(darkTheme: darkTheme))"
    }

    public static func activityDetailUrl(
        activityId: String,
        darkTheme: Bool,
        origin: String = CycleKitAuthConstants.defaultPlatformOrigin,
        from: String? = nil
    ) -> String {
        let base = origin.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let trimmedId = activityId.trimmingCharacters(in: .whitespacesAndNewlines)
        let encodedId = encodeQueryValue(trimmedId)
        var url = "\(base)/performance/activity?activityId=\(encodedId)"
        if let from = from?.trimmingCharacters(in: .whitespacesAndNewlines),
           ["calendar", "activitys", "power-curve"].contains(from) {
            url += "&from=\(from)"
        }
        url += "&embed=\(embedParam)&theme=\(themeValue(darkTheme: darkTheme))"
        return url
    }

    /// Canonicalizes any same-origin embedded URL (or leading-slash relative route) so it ALWAYS
    /// preserves business query parameters (`activityId`, `from`, `date`, `panel`, etc.) while
    /// enforcing `embed=ipad` and the active `theme=<light|dark>`.
    /// Falls back safely to `calendarUrl` if `rawUrl` is invalid or outside `origin`.
    public static func canonicalizeEmbeddedUrl(
        _ rawUrl: String,
        darkTheme: Bool,
        origin: String = CycleKitAuthConstants.defaultPlatformOrigin,
        allowLoopbackHttp: Bool = false,
        allowLanDebugHost: Bool = false
    ) -> String {
        let base = origin.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let trimmed = rawUrl.trimmingCharacters(in: .whitespacesAndNewlines)
        let candidate: String
        if trimmed.hasPrefix("/") && !trimmed.hasPrefix("//") {
            candidate = "\(base)\(trimmed)"
        } else {
            candidate = trimmed
        }

        guard EmbeddedFetchAllowlist.isSamePlatformOrigin(
            candidateUrl: candidate,
            platformOrigin: origin,
            allowLoopbackHttp: allowLoopbackHttp,
            allowLanDebugHost: allowLanDebugHost
        ), var components = URLComponents(string: candidate) else {
            return calendarUrl(darkTheme: darkTheme, origin: origin)
        }

        if components.percentEncodedPath.isEmpty {
            components.percentEncodedPath = "/"
        }

        var preservedItems = (components.queryItems ?? []).filter { item in
            let lower = item.name.lowercased()
            return lower != "embed" && lower != "theme"
        }
        preservedItems.append(URLQueryItem(name: "embed", value: embedParam))
        preservedItems.append(URLQueryItem(name: "theme", value: themeValue(darkTheme: darkTheme)))
        components.queryItems = preservedItems
        return components.string ?? calendarUrl(darkTheme: darkTheme, origin: origin)
    }

    /// Computes a semantic route key (`pathname` + sorted non-shell query items, ignoring `embed` and `theme`)
    /// so SPA navigation deduplication is immune to React Router stripping `embed`/`theme` or parameter order.
    public static func normalizedRouteKey(_ rawUrl: String) -> String? {
        let trimmed = rawUrl.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, let components = URLComponents(string: trimmed) else {
            return nil
        }
        var path = components.path
        if path.isEmpty {
            path = "/"
        } else if path.count > 1 && path.hasSuffix("/") {
            path.removeLast()
        }
        let businessItems = (components.queryItems ?? [])
            .filter {
                let lower = $0.name.lowercased()
                return lower != "embed" && lower != "theme"
            }
            .sorted { lhs, rhs in
                if lhs.name != rhs.name { return lhs.name < rhs.name }
                return (lhs.value ?? "") < (rhs.value ?? "")
            }
        guard !businessItems.isEmpty else {
            return path
        }
        let query = businessItems
            .map { "\(encodeQueryValue($0.name))=\(encodeQueryValue($0.value ?? ""))" }
            .joined(separator: "&")
        return "\(path)?\(query)"
    }

    public static func routesMatchSemantically(_ lhs: String, _ rhs: String) -> Bool {
        guard let leftKey = normalizedRouteKey(lhs),
              let rightKey = normalizedRouteKey(rhs) else {
            return false
        }
        return leftKey == rightKey
    }
}

/// Real-time event payload for `window.dispatchEvent(new CustomEvent('cyclestop:native-data-changed', { detail }))`
/// locked 1:1 with `cyclestop-platform` dual-channel cache invalidation contract (Item 263).
public struct NativeDataChangedEventPayload: Sendable, Equatable {
    public let revision: Int
    public let sessionEpoch: Int
    public let scopes: [String]
    public let activityId: String?
    public let source: String

    public init(
        revision: Int,
        sessionEpoch: Int,
        scopes: [String],
        activityId: String?,
        source: String
    ) {
        self.revision = revision
        self.sessionEpoch = sessionEpoch
        self.scopes = scopes
        self.activityId = activityId
        self.source = source
    }

    public func toDictionary() -> [String: Any] {
        [
            "revision": revision,
            "sessionEpoch": sessionEpoch,
            "scopes": scopes,
            "activityId": activityId ?? NSNull(),
            "source": source
        ]
    }

    public func toJsonString() -> String? {
        guard let data = try? JSONSerialization.data(withJSONObject: toDictionary(), options: [.sortedKeys]) else {
            return nil
        }
        return String(data: data, encoding: .utf8)
    }
}

/// Session-scoped monotonic native data invalidation state guarding against cross-account bleed
/// and stale session-epoch upload callbacks.
public struct NativeDataInvalidationState: Sendable, Equatable {
    public static let defaultUploadScopes: [String] = [
        "activities",
        "calendar",
        "day-training",
        "activity-detail"
    ]
    public static let fitUploadSource = "native_fit_upload"

    public private(set) var revision: Int = 0
    public private(set) var sessionEpoch: Int = 0
    public private(set) var lastUploadedActivityId: String?

    public init(sessionEpoch: Int = 0) {
        self.sessionEpoch = sessionEpoch
    }

    /// Accepts a confirmed cloud `.fit` upload ONLY when authenticated and `capturedSessionEpoch == currentSessionEpoch`.
    @discardableResult
    public mutating func recordFitUploadSucceeded(
        cloudActivityId: String?,
        capturedSessionEpoch: Int,
        currentSessionEpoch: Int,
        isAuthenticated: Bool
    ) -> NativeDataChangedEventPayload? {
        guard isAuthenticated, capturedSessionEpoch == currentSessionEpoch else {
            return nil
        }
        if sessionEpoch != currentSessionEpoch {
            sessionEpoch = currentSessionEpoch
            revision = 0
            lastUploadedActivityId = nil
        }
        revision += 1
        let trimmed = cloudActivityId?.trimmingCharacters(in: .whitespacesAndNewlines)
        let normalizedId = (trimmed?.isEmpty == false) ? trimmed : nil
        lastUploadedActivityId = normalizedId
        return NativeDataChangedEventPayload(
            revision: revision,
            sessionEpoch: sessionEpoch,
            scopes: Self.defaultUploadScopes,
            activityId: normalizedId,
            source: Self.fitUploadSource
        )
    }

    /// Hard-resets revision and `lastUploadedActivityId` on logout, revocation, account switch, or origin switch.
    public mutating func reset(forSessionEpoch nextSessionEpoch: Int) {
        revision = 0
        sessionEpoch = nextSessionEpoch
        lastUploadedActivityId = nil
    }
}

/// Pure Bridge v2 `cyclestop:shell-context` payload builder matching
/// `cyclestop-platform/apps/main/src/shell/desktop-bridge.ts` (`parseEmbeddedShellContext`).
public enum EmbeddedShellContextBuilder {
    public static func mapUploadStatus(_ status: FitUploadStatus) -> String {
        switch status {
        case .pendingLocal: return "pending"
        case .uploading: return "uploading"
        case .failed: return "failed"
        case .uploaded: return "pending"
        }
    }

    public static func mapActiveOverlayChannel(
        activeChannel: CycleKitChannel,
        isMeSubpageOpen: Bool,
        fallbackEmbeddedChannel: CycleKitChannel = .activities
    ) -> String {
        if isMeSubpageOpen { return "me" }
        switch activeChannel {
        case .calendar: return "calendar"
        case .activities: return "activities"
        case .performance: return "performance"
        case .today, .courses, .segments:
            switch fallbackEmbeddedChannel {
            case .calendar: return "calendar"
            case .performance: return "performance"
            default: return "activities"
            }
        }
    }

    public static func buildLocalPendingRides(
        items: [PendingFitUploadItem],
        localRecords: [LocalRideRecord] = [],
        fitAvailabilityCheck: (String) -> Bool = { !$0.isEmpty }
    ) -> [[String: Any]] {
        let recordsById = Dictionary(uniqueKeysWithValues: localRecords.map { ($0.id, $0) })
        return items
            .filter { $0.status != .uploaded }
            .prefix(50)
            .map { item in
                var entry: [String: Any] = [
                    "activityId": item.activityId,
                    "title": item.title,
                    "endedAt": item.endedAtIso,
                    "isWalFallback": false,
                    "fitAvailable": fitAvailabilityCheck(item.fitFilePath),
                    "uploadStatus": mapUploadStatus(item.status)
                ]
                if let rec = recordsById[item.activityId] {
                    entry["durationSeconds"] = rec.durationSeconds
                    entry["distanceM"] = rec.distanceMeters
                    entry["avgPowerW"] = rec.avgPowerW
                    entry["loadValue"] = rec.loadPoints
                }
                if item.status == .failed,
                   let msg = item.statusMessage?.trimmingCharacters(in: .whitespacesAndNewlines),
                   !msg.isEmpty {
                    entry["uploadError"] = String(msg.prefix(160))
                }
                return entry
            }
    }

    public static func buildContextPayload(
        activeChannel: CycleKitChannel,
        isMeSubpageOpen: Bool,
        fallbackEmbeddedChannel: CycleKitChannel = .activities,
        trainerConnectedName: String?,
        trainerSimSupported: Bool,
        bleReady: Bool,
        hrConnectedName: String?,
        todaySnapshot: TodayStatusSnapshot?,
        localPendingRides: [[String: Any]],
        nativeDataRevision: Int = 0,
        nativeDataSessionEpoch: Int = 0,
        lastUploadedActivityId: String? = nil
    ) -> [String: Any] {
        let trainerState: String
        if trainerConnectedName != nil {
            trainerState = "ok"
        } else {
            trainerState = bleReady ? "off" : "warn"
        }
        let hrState = hrConnectedName != nil ? "ok" : "off"

        var devices: [String: Any] = [
            "trainerState": trainerState,
            "trainerSimSupported": trainerSimSupported,
            "hrState": hrState
        ]
        if let trainerName = trainerConnectedName, !trainerName.isEmpty {
            devices["trainerName"] = trainerName
        }
        if let hrName = hrConnectedName, !hrName.isEmpty {
            devices["hrName"] = hrName
        }

        let safeLastUploaded: Any
        if let trimmed = lastUploadedActivityId?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty {
            safeLastUploaded = trimmed
        } else {
            safeLastUploaded = NSNull()
        }

        var payload: [String: Any] = [
            "version": CycleKitAuthConstants.bridgeVersion,
            "activeChannel": mapActiveOverlayChannel(
                activeChannel: activeChannel,
                isMeSubpageOpen: isMeSubpageOpen,
                fallbackEmbeddedChannel: fallbackEmbeddedChannel
            ),
            "devices": devices,
            "localPendingRides": localPendingRides,
            "nativeDataRevision": max(0, nativeDataRevision),
            "nativeDataSessionEpoch": nativeDataSessionEpoch,
            "lastUploadedActivityId": safeLastUploaded
        ]

        if let snap = todaySnapshot {
            let tone = ["ok", "warn", "neutral"].contains(snap.statusTone) ? snap.statusTone : "neutral"
            payload["todayPulse"] = [
                "statusLabel": snap.statusLabel,
                "statusTone": tone,
                "tsbText": snap.formatTsbValue(),
                "riddenLoad": max(0, snap.todayRiddenLoad),
                "plannedRemainingLoad": max(0, snap.todayPlannedRemainingLoad)
            ] as [String: Any]
        }

        return payload
    }

    /// Recursively sanitizes string fields BEFORE JSON serialization so sensitive tokens, headers
    /// (`Cookie: ...`, `Authorization: Bearer ...`), or MAC addresses inside values such as BLE device names
    /// are cleanly redacted without ever corrupting surrounding JSON structural quotes or braces.
    public static func sanitizeJsonValue(_ value: Any) -> Any {
        if let str = value as? String {
            return TokenRedactor.redactMacAddresses(TokenRedactor.redactLogText(str))
        }
        if let dict = value as? [String: Any] {
            var clean: [String: Any] = Dictionary(minimumCapacity: dict.count)
            for (k, v) in dict {
                clean[k] = sanitizeJsonValue(v)
            }
            return clean
        }
        if let array = value as? [Any] {
            return array.map { sanitizeJsonValue($0) }
        }
        return value
    }

    /// Field-sanitizes a JSON dictionary payload and serializes it into a verified valid UTF-8 JSON string.
    public static func serializeSanitizedContextJson(_ payload: [String: Any]) -> String? {
        guard let sanitized = sanitizeJsonValue(payload) as? [String: Any],
              JSONSerialization.isValidJSONObject(sanitized),
              let data = try? JSONSerialization.data(withJSONObject: sanitized, options: []),
              let jsonStr = String(data: data, encoding: .utf8),
              !jsonStr.isEmpty else {
            return nil
        }
        return jsonStr
    }

    /// Parses an arbitrary JSON object string, sanitizes every nested string field, and re-serializes
    /// into a guaranteed valid JSON string (returns `nil` if input is malformed JSON).
    public static func sanitizeSerializedContextJson(_ rawJson: String) -> String? {
        guard let data = rawJson.data(using: .utf8),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            return nil
        }
        return serializeSanitizedContextJson(obj)
    }
}
