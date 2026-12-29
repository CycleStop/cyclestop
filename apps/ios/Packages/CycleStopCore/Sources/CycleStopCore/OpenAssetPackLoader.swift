import CryptoKit
#if canImport(Darwin)
import Darwin
#endif
import Foundation

/// Pure Swift Open Asset Pack Loader & Validator (zero Python runtime dependency on mobile).
///
/// Enforces:
/// - Canonical `packDigest` identical to `tools/packctl/src/packctl/digest.py`
/// - Path traversal, symlink, case-collision, Unicode NFC/NFD collision, and undeclared-file rejection
/// - Strict `schemaVersion` (`0.1.x`), `engineApi` (`1.0.0` containment with `lower < upper`), and capability whitelist
/// - Manifest self-attestation rejection (`official` source only accepted via host-owned `OfficialPackWhitelistEntry`)
/// - Never trusts unverified user-supplied `index.json` in local sandbox; verifies every file byte size & SHA-256 on disk
/// - Domain-specific safety checks (Scene relative geo/monotonic route, Rider 11-bone DAG & host drivetrain,
///   Skin <=128 tokens / WCAG contrast 4.5 & 3.0 / wet-hand touch targets / protected surfaces / system fonts only,
///   HUD <=16 widgets / read-only whitelist with elapsedSec / zero blur / <=10Hz / safety top layer immutability).
public enum OpenAssetPackLoader {
    public static let supportedHostEngineApi = (major: 1, minor: 0, patch: 0)
    public static let supportedSchemaMajor = 0
    public static let supportedSchemaMinor = 1

    public static let maxIndexFileBytes = 4 * 1024 * 1024
    public static let maxManifestFileBytes = 512 * 1024
    public static let maxNoticesFileBytes = 2 * 1024 * 1024
    public static let maxFilesPerPack = 1024
    public static let maxLocalEntriesPerDomain = 256

    public static func maxUncompressedPackBytes(for domain: OpenPackType) -> Int {
        switch domain {
        case .scene: return 64 * 1024 * 1024
        case .rider: return 24 * 1024 * 1024
        case .skin: return 1 * 1024 * 1024
        case .hud: return 1 * 1024 * 1024
        }
    }

    private enum BoundedReadError: Error {
        case symlink
        case notRegularFile
        case sizeLimitExceeded
        case sizeMismatch
        case unreadable
    }

    private static let forbiddenSelfAttestationKeys: Set<String> = [
        "official", "isOfficial", "officialVerified", "officialBadge",
        "officialEvidence", "trustLedger", "trustSignature", "verifiedOfficial",
        "curatedOfficial", "zone"
    ]

    private static let allowedMediaTypes: Set<String> = [
        "application/json",
        "image/png",
        "image/jpeg",
        "image/webp",
        "image/ktx2",
        "model/gltf-binary",
        "text/plain",
        "audio/ogg",
        "audio/wav"
    ]

    private static let allowedSystemFontRoles: Set<String> = [
        "system-sans", "system-ui", "system-rounded", "system-serif", "system-mono"
    ]

    private static let allowedHudTelemetryFields: Set<String> = [
        "elapsedSec", "powerW", "heartRateBpm", "cadenceRpm", "gradePct", "progress01", "speedKmh"
    ]

    private static let requiredRiderCoreBones: Set<String> = [
        "pelvis", "spine", "head",
        "leftArm", "leftHand", "rightArm", "rightHand",
        "leftLeg", "leftFoot", "rightLeg", "rightFoot"
    ]

    private static let hudStaticLabelMaxLength = 32
    private static let hudEmptyFallbackMaxLength = 12
    private static let hudStaticLabelSeparators = CharacterSet.whitespacesAndNewlines
        .union(CharacterSet(charactersIn: "·•/|—–-"))
    private static let allowedHudStaticLabelTokens: Set<String> = [
        "demo", "cyclestop", "erg", "freeride", "sim", "sp", "hud",
        "power", "hr", "cadence", "speed", "grade", "time", "progress",
        "训练负荷", "标准功率", "功率", "心率", "踏频", "坡度", "速度",
        "用时", "进度", "课程", "赛段", "示范", "自由骑行", "极简仪表", "仪表"
    ]
    private static let allowedHudEmptyFallbacks: Set<String> = [
        "--", "-", "—", "DEMO", "N/A"
    ]

    public static func isSafeHudStaticLabel(_ rawText: String) -> Bool {
        let text = rawText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, text.count <= hudStaticLabelMaxLength else { return false }
        let hasUnsafeChar = text.unicodeScalars.contains { s in
            s.value <= 0x1F || s.value == 0x7F || s == "<" || s == ">"
        }
        if hasUnsafeChar || text.contains("://") { return false }
        let tokens = text
            .components(separatedBy: hudStaticLabelSeparators)
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }
            .filter { !$0.isEmpty }
        guard !tokens.isEmpty else { return false }
        return tokens.allSatisfy { allowedHudStaticLabelTokens.contains($0) }
    }

    public static func isSafeHudEmptyFallback(_ rawFallback: String) -> Bool {
        let fallback = rawFallback.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !fallback.isEmpty, fallback.count <= hudEmptyFallbackMaxLength else { return false }
        let hasUnsafeChar = fallback.unicodeScalars.contains { s in
            s.value <= 0x1F || s.value == 0x7F || s == "<" || s == ">"
        }
        if hasUnsafeChar || fallback.contains("://") { return false }
        return allowedHudEmptyFallbacks.contains(fallback) || isSafeHudStaticLabel(fallback)
    }

    public struct LoadResult: Sendable, Equatable {
        public let packs: [ValidatedOpenPack]
        public let diagnostics: [OpenPackDiagnostic]
        public let thirdPartyNoticesText: String?

        public init(
            packs: [ValidatedOpenPack],
            diagnostics: [OpenPackDiagnostic],
            thirdPartyNoticesText: String? = nil
        ) {
            self.packs = packs
            self.diagnostics = diagnostics
            self.thirdPartyNoticesText = thirdPartyNoticesText
        }
    }

    // MARK: - Canonical SHA-256 & packDigest (1:1 parity with tools/packctl/src/packctl/digest.py)

    public static func sha256Hex(_ data: Data) -> String {
        let digest = SHA256.hash(data: data)
        return digest.map { String(format: "%02x", $0) }.joined()
    }

    public static func computeCanonicalPackDigest(
        manifestJSONData: Data,
        fileDigests: [String: String]
    ) -> String? {
        guard let obj = try? JSONSerialization.jsonObject(with: manifestJSONData, options: []),
              JSONSerialization.isValidJSONObject(obj),
              let canonicalManifest = try? JSONSerialization.data(
                withJSONObject: obj,
                options: [.sortedKeys, .withoutEscapingSlashes]
              ) else {
            return nil
        }

        let manifestHash = sha256Hex(canonicalManifest)
        var payload = Data("cyclestop-asset-pack-v0.1\nmanifest:\(manifestHash)\n".utf8)
        for relPath in fileDigests.keys.sorted() {
            if let hex = fileDigests[relPath] {
                payload.append(Data("file:\(relPath):\(hex)\n".utf8))
            }
        }
        return "sha256:\(sha256Hex(payload))"
    }

    // MARK: - SemVer & Compatibility Checks

    public static func parseSemVer(_ raw: String) -> (major: Int, minor: Int, patch: Int)? {
        let core = raw.split(separator: "-", maxSplits: 1).first.map(String.init) ?? raw
        let parts = core.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 3 else { return nil }
        for p in parts {
            guard !p.isEmpty, p.allSatisfy(\.isNumber) else { return nil }
            if p.count > 1 && p.first == "0" { return nil }
        }
        guard let maj = Int(parts[0]), let min = Int(parts[1]), let pat = Int(parts[2]) else {
            return nil
        }
        return (maj, min, pat)
    }

    public static func compareSemVer(
        _ a: (major: Int, minor: Int, patch: Int),
        _ b: (major: Int, minor: Int, patch: Int)
    ) -> Int {
        if a.major != b.major { return a.major < b.major ? -1 : 1 }
        if a.minor != b.minor { return a.minor < b.minor ? -1 : 1 }
        if a.patch != b.patch { return a.patch < b.patch ? -1 : 1 }
        return 0
    }

    public static func isEngineApiCompatible(
        _ range: String,
        host: (major: Int, minor: Int, patch: Int) = supportedHostEngineApi
    ) -> Bool {
        let parts = range.trimmingCharacters(in: .whitespacesAndNewlines)
            .split(whereSeparator: \.isWhitespace)
            .map(String.init)
        guard parts.count == 2,
              parts[0].hasPrefix(">="),
              parts[1].hasPrefix("<"),
              let lower = parseSemVer(String(parts[0].dropFirst(2))),
              let upper = parseSemVer(String(parts[1].dropFirst(1))) else {
            return false
        }
        guard compareSemVer(lower, upper) < 0 else { return false }
        return compareSemVer(host, lower) >= 0 && compareSemVer(host, upper) < 0
    }

    public static func isSafeRelativePackPath(_ path: String) -> Bool {
        guard !path.isEmpty, path.count <= 240 else { return false }
        if path.hasPrefix("/") || path.hasSuffix("/") || path.contains("\\") || path.contains(":") {
            return false
        }
        for scalar in path.unicodeScalars {
            if scalar.value < 0x20 || scalar.value == 0x7F {
                return false
            }
        }
        let segments = path.split(separator: "/", omittingEmptySubsequences: false)
        for seg in segments {
            if seg.isEmpty || seg == "." || seg == ".." {
                return false
            }
            for ch in seg {
                let ok = ch.isASCII && (ch.isLetter || ch.isNumber || ch == "." || ch == "_" || ch == "-")
                if !ok { return false }
            }
        }
        return true
    }

    // MARK: - Bundled `open-packs/` Loader (Demo / Official Built-ins)

    public static func loadBundledOpenPacks(
        openPacksRootURL: URL,
        officialWhitelist: Set<OfficialPackWhitelistEntry> = []
    ) -> LoadResult {
        let fm = FileManager.default
        var packs: [ValidatedOpenPack] = []
        var diagnostics: [OpenPackDiagnostic] = []

        if isSymbolicLink(openPacksRootURL) {
            diagnostics.append(
                OpenPackDiagnostic(
                    packRef: "open-packs",
                    code: "SYMLINK_REJECTED",
                    messageZh: "内置开放资产包根目录禁止为符号链接",
                    severity: .error
                )
            )
            return LoadResult(packs: [], diagnostics: diagnostics, thirdPartyNoticesText: nil)
        }

        let noticesURL = openPacksRootURL.appendingPathComponent("THIRD_PARTY_NOTICES.generated.txt")
        let noticesText: String? = {
            switch readRegularFileBounded(at: noticesURL, maxBytes: maxNoticesFileBytes) {
            case .success(let data): return String(data: data, encoding: .utf8)
            case .failure: return nil
            }
        }()

        let indexURL = openPacksRootURL.appendingPathComponent("index.json")
        guard fm.fileExists(atPath: indexURL.path) else {
            diagnostics.append(
                OpenPackDiagnostic(
                    packRef: "open-packs/index.json",
                    code: "OPEN_PACKS_INDEX_MISSING",
                    messageZh: "未找到内置开放资产包索引 open-packs/index.json",
                    severity: .warning
                )
            )
            return LoadResult(packs: [], diagnostics: diagnostics, thirdPartyNoticesText: noticesText)
        }

        let indexData: Data
        switch readRegularFileBounded(at: indexURL, maxBytes: maxIndexFileBytes) {
        case .success(let data):
            indexData = data
        case .failure(let err):
            let code = err == .sizeLimitExceeded ? "INDEX_SIZE_EXCEEDED" : (err == .symlink ? "SYMLINK_REJECTED" : "OPEN_PACKS_INDEX_INVALID")
            diagnostics.append(
                OpenPackDiagnostic(
                    packRef: "open-packs/index.json",
                    code: code,
                    messageZh: "内置开放资产包索引超出大小限制或包含非法文件类型",
                    severity: .error
                )
            )
            return LoadResult(packs: [], diagnostics: diagnostics, thirdPartyNoticesText: noticesText)
        }

        if hasDuplicateJsonKeys(in: indexData) {
            diagnostics.append(
                OpenPackDiagnostic(
                    packRef: "open-packs/index.json",
                    code: "DUPLICATE_JSON_KEY",
                    messageZh: "内置开放资产包索引包含重复 JSON 键，已拒绝解析",
                    severity: .error
                )
            )
            return LoadResult(packs: [], diagnostics: diagnostics, thirdPartyNoticesText: noticesText)
        }

        guard let rawRoot = try? JSONSerialization.jsonObject(with: indexData) as? [String: Any],
              let schemaVer = rawRoot["schemaVersion"] as? String,
              let parsedSchema = parseSemVer(schemaVer),
              parsedSchema.major == supportedSchemaMajor && parsedSchema.minor == supportedSchemaMinor,
              let rawEntries = rawRoot["packs"] as? [[String: Any]],
              rawEntries.count <= maxLocalEntriesPerDomain else {
            diagnostics.append(
                OpenPackDiagnostic(
                    packRef: "open-packs/index.json",
                    code: "OPEN_PACKS_INDEX_INVALID",
                    messageZh: "内置开放资产包索引格式、条目数量或 schemaVersion 校验失败",
                    severity: .error
                )
            )
            return LoadResult(packs: [], diagnostics: diagnostics, thirdPartyNoticesText: noticesText)
        }

        let packsBaseURL = openPacksRootURL.appendingPathComponent("packs", isDirectory: true)
        if isSymbolicLink(packsBaseURL) {
            diagnostics.append(
                OpenPackDiagnostic(
                    packRef: "open-packs/packs",
                    code: "SYMLINK_REJECTED",
                    messageZh: "内置开放资产包目录禁止为符号链接",
                    severity: .error
                )
            )
            return LoadResult(packs: [], diagnostics: diagnostics, thirdPartyNoticesText: noticesText)
        }
        for item in rawEntries {
            guard let sourceStr = item["source"] as? String,
                  let source = OpenPackSource(rawValue: sourceStr),
                  let relPath = item["path"] as? String,
                  let expectedDigest = item["digest"] as? String,
                  isSafeRelativePackPath(relPath) else {
                diagnostics.append(
                    OpenPackDiagnostic(
                        packRef: (item["path"] as? String) ?? "unknown",
                        code: "INDEX_ENTRY_MALFORMED",
                        messageZh: "资产包索引条目字段不完整或路径非法",
                        severity: .error
                    )
                )
                continue
            }

            let segmentId = item["segmentId"] as? String
            let packDir = packsBaseURL.appendingPathComponent(relPath, isDirectory: true)
            switch validatePackDirectory(
                packDirURL: packDir,
                relativePath: relPath,
                source: source,
                expectedDigest: expectedDigest,
                segmentId: segmentId,
                officialWhitelist: officialWhitelist
            ) {
            case .success(let validated):
                packs.append(validated)
            case .failure(let diag):
                diagnostics.append(diag)
            }
        }

        return LoadResult(packs: packs, diagnostics: diagnostics, thirdPartyNoticesText: noticesText)
    }

    // MARK: - Local Sandbox Loader (NEVER trusts user index.json; scans <localRoot>/<type>/<id>/<version>/)

    public static func loadLocalSandboxPacks(localPacksRootURL: URL) -> LoadResult {
        let fm = FileManager.default
        if isSymbolicLink(localPacksRootURL) {
            return LoadResult(
                packs: [],
                diagnostics: [
                    OpenPackDiagnostic(
                        source: .local,
                        packRef: localPacksRootURL.lastPathComponent,
                        code: "SYMLINK_REJECTED",
                        messageZh: "本地沙盒资产根目录禁止为符号链接，已拒绝加载",
                        severity: .error
                    )
                ]
            )
        }
        guard fm.fileExists(atPath: localPacksRootURL.path) else {
            return LoadResult(packs: [], diagnostics: [])
        }

        var packs: [ValidatedOpenPack] = []
        var diagnostics: [OpenPackDiagnostic] = []

        for domain in OpenPackType.allCases {
            let domainDir = localPacksRootURL.appendingPathComponent(domain.rawValue, isDirectory: true)
            if isSymbolicLink(domainDir) {
                diagnostics.append(
                    OpenPackDiagnostic(
                        domain: domain,
                        source: .local,
                        packRef: domain.rawValue,
                        code: "SYMLINK_REJECTED",
                        messageZh: "本地沙盒域目录禁止为符号链接：\(domain.rawValue)",
                        severity: .error
                    )
                )
                continue
            }
            guard let idEntries = try? fm.contentsOfDirectory(
                at: domainDir,
                includingPropertiesForKeys: [.isDirectoryKey, .isSymbolicLinkKey],
                options: [.skipsHiddenFiles]
            ) else {
                continue
            }

            var scannedInDomain = 0
            var domainLimitHit = false
            for idURL in idEntries.sorted(by: { $0.lastPathComponent < $1.lastPathComponent }) {
                if domainLimitHit { break }
                if isSymbolicLink(idURL) {
                    diagnostics.append(
                        OpenPackDiagnostic(
                            domain: domain,
                            source: .local,
                            packRef: "\(domain.rawValue)/\(idURL.lastPathComponent)",
                            code: "SYMLINK_REJECTED",
                            messageZh: "本地沙盒资产目录禁止符号链接",
                            severity: .error
                        )
                    )
                    continue
                }
                guard let verEntries = try? fm.contentsOfDirectory(
                    at: idURL,
                    includingPropertiesForKeys: [.isDirectoryKey, .isSymbolicLinkKey],
                    options: [.skipsHiddenFiles]
                ) else {
                    continue
                }

                for verURL in verEntries.sorted(by: { $0.lastPathComponent < $1.lastPathComponent }) {
                    scannedInDomain += 1
                    if scannedInDomain > maxLocalEntriesPerDomain {
                        diagnostics.append(
                            OpenPackDiagnostic(
                                domain: domain,
                                source: .local,
                                packRef: domain.rawValue,
                                code: "LOCAL_PACK_COUNT_EXCEEDED",
                                messageZh: "本地沙盒 \(domain.labelZh) 域资产包数量超出上限（\(maxLocalEntriesPerDomain)），其余已忽略",
                                severity: .warning
                            )
                        )
                        domainLimitHit = true
                        break
                    }
                    let relPath = "\(domain.rawValue)/\(idURL.lastPathComponent)/\(verURL.lastPathComponent)"
                    if isSymbolicLink(verURL) {
                        diagnostics.append(
                            OpenPackDiagnostic(
                                domain: domain,
                                source: .local,
                                packRef: relPath,
                                code: "SYMLINK_REJECTED",
                                messageZh: "本地沙盒资产版本目录禁止符号链接",
                                severity: .error
                            )
                        )
                        continue
                    }

                    switch validatePackDirectory(
                        packDirURL: verURL,
                        relativePath: relPath,
                        source: .local,
                        expectedDigest: nil,
                        segmentId: nil,
                        officialWhitelist: []
                    ) {
                    case .success(let validated):
                        if validated.type != domain {
                            diagnostics.append(
                                OpenPackDiagnostic(
                                    domain: domain,
                                    source: .local,
                                    packRef: relPath,
                                    code: "LOCAL_DOMAIN_MISMATCH",
                                    messageZh: "本地资产包声明类型与所在域目录不匹配，已隔离",
                                    severity: .error
                                )
                            )
                        } else {
                            packs.append(validated)
                        }
                    case .failure(let diag):
                        diagnostics.append(diag)
                    }
                }
            }
        }

        return LoadResult(packs: packs, diagnostics: diagnostics)
    }

    // MARK: - Single Pack Directory Validator

    public static func validatePackDirectory(
        packDirURL: URL,
        relativePath: String,
        source: OpenPackSource,
        expectedDigest: String?,
        segmentId: String?,
        officialWhitelist: Set<OfficialPackWhitelistEntry>
    ) -> Result<ValidatedOpenPack, OpenPackDiagnostic> {
        let fm = FileManager.default
        let stdRoot = packDirURL.standardizedFileURL

        if isSymbolicLink(packDirURL) || !fm.fileExists(atPath: stdRoot.path) {
            return .failure(
                OpenPackDiagnostic(
                    source: source,
                    packRef: relativePath,
                    code: "PACK_DIR_INVALID",
                    messageZh: "资产包目录不存在或包含非法符号链接：\(relativePath)",
                    severity: .error
                )
            )
        }

        let manifestURL = stdRoot.appendingPathComponent("manifest.json")
        let manifestData: Data
        switch readRegularFileBounded(at: manifestURL, maxBytes: maxManifestFileBytes) {
        case .success(let data):
            manifestData = data
        case .failure(let err):
            let code = err == .sizeLimitExceeded ? "MANIFEST_SIZE_EXCEEDED" : (err == .symlink ? "SYMLINK_REJECTED" : "MANIFEST_UNREADABLE")
            return .failure(
                OpenPackDiagnostic(
                    source: source,
                    packRef: relativePath,
                    code: code,
                    messageZh: "无法安全读取 manifest.json（缺失、符号链接或超出 512 KiB 限制）：\(relativePath)",
                    severity: .error
                )
            )
        }

        if hasDuplicateJsonKeys(in: manifestData) {
            return .failure(
                OpenPackDiagnostic(
                    source: source,
                    packRef: relativePath,
                    code: "DUPLICATE_JSON_KEY",
                    messageZh: "manifest.json 包含重复 JSON 键，已拒绝加载：\(relativePath)",
                    severity: .error
                )
            )
        }

        guard let rawManifestObj = try? JSONSerialization.jsonObject(with: manifestData) as? [String: Any] else {
            return .failure(
                OpenPackDiagnostic(
                    source: source,
                    packRef: relativePath,
                    code: "MANIFEST_UNREADABLE",
                    messageZh: "无法解析 manifest.json：\(relativePath)",
                    severity: .error
                )
            )
        }

        // Forbid manifest self-attestation of official identity or embedded proof
        for badKey in forbiddenSelfAttestationKeys where rawManifestObj[badKey] != nil {
            return .failure(
                OpenPackDiagnostic(
                    source: source,
                    packRef: relativePath,
                    code: "SELF_ATTESTATION_FORBIDDEN",
                    messageZh: "禁止资产包清单自证官方身份或夹带未知信任字段（\(badKey)）",
                    severity: .error
                )
            )
        }

        guard let manifest = try? JSONDecoder().decode(OpenPackManifest.self, from: manifestData) else {
            return .failure(
                OpenPackDiagnostic(
                    source: source,
                    packRef: relativePath,
                    code: "MANIFEST_SCHEMA_INVALID",
                    messageZh: "manifest.json 缺少必填字段或类型不符合 v0.1 规范",
                    severity: .error
                )
            )
        }

        // Validate schemaVersion, version, engineApi, entry, capabilities, attribution
        guard let sv = parseSemVer(manifest.schemaVersion),
              sv.major == supportedSchemaMajor && sv.minor == supportedSchemaMinor else {
            return .failure(
                OpenPackDiagnostic(
                    domain: manifest.type,
                    source: source,
                    packRef: manifest.id,
                    code: "SCHEMA_VERSION_UNSUPPORTED",
                    messageZh: "不支持的资产包规范版本：\(manifest.schemaVersion)",
                    severity: .error
                )
            )
        }

        guard parseSemVer(manifest.version) != nil else {
            return .failure(
                OpenPackDiagnostic(
                    domain: manifest.type,
                    source: source,
                    packRef: manifest.id,
                    code: "VERSION_INVALID",
                    messageZh: "无效的语义化版本号：\(manifest.version)",
                    severity: .error
                )
            )
        }

        guard isEngineApiCompatible(manifest.engineApi) else {
            return .failure(
                OpenPackDiagnostic(
                    domain: manifest.type,
                    source: source,
                    packRef: manifest.id,
                    code: "ENGINE_API_INCOMPATIBLE",
                    messageZh: "资产包要求引擎接口 \(manifest.engineApi)，与当前宿主 1.0.0 不兼容",
                    severity: .error
                )
            )
        }

        guard manifest.entry == manifest.type.expectedEntryFilename else {
            return .failure(
                OpenPackDiagnostic(
                    domain: manifest.type,
                    source: source,
                    packRef: manifest.id,
                    code: "ENTRY_TYPE_MISMATCH",
                    messageZh: "入口文件 \(manifest.entry) 与包域 \(manifest.type.rawValue) 不匹配",
                    severity: .error
                )
            )
        }

        guard !manifest.capabilities.isEmpty,
              Set(manifest.capabilities).isSubset(of: manifest.type.allowedCapabilities) else {
            return .failure(
                OpenPackDiagnostic(
                    domain: manifest.type,
                    source: source,
                    packRef: manifest.id,
                    code: "CAPABILITY_FORBIDDEN",
                    messageZh: "资产包声明了超出只读白名单的能力请求，已拒绝",
                    severity: .error
                )
            )
        }

        guard manifest.name.isNonEmpty,
              !manifest.author.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              !manifest.license.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              !manifest.rights.isEmpty,
              manifest.rights.allSatisfy({ !$0.holder.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }),
              manifest.contributors.allSatisfy({
                  !$0.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                      && !$0.role.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
              }) else {
            return .failure(
                OpenPackDiagnostic(
                    domain: manifest.type,
                    source: source,
                    packRef: manifest.id,
                    code: "ATTRIBUTION_INCOMPLETE",
                    messageZh: "资产包署名、贡献者、许可或权利表不完整",
                    severity: .error
                )
            )
        }

        // Enforce file count & per-domain total byte budget BEFORE reading any asset files into memory
        guard manifest.files.count <= maxFilesPerPack else {
            return .failure(
                OpenPackDiagnostic(
                    domain: manifest.type,
                    source: source,
                    packRef: manifest.id,
                    code: "PACK_FILE_COUNT_EXCEEDED",
                    messageZh: "资产包声明文件数超过上限（\(maxFilesPerPack)）：\(manifest.files.count)",
                    severity: .error
                )
            )
        }

        let maxPackBytes = maxUncompressedPackBytes(for: manifest.type)
        let rightsIds = Set(manifest.rights.map(\.id))
        var declaredFileDigests: [String: String] = [:]
        var foldedPaths: Set<String> = []
        var nfcPaths: Set<String> = []
        var hasEntryFile = false
        var cumulativeBytes = 0
        var cachedEntryData: Data?

        for file in manifest.files {
            guard isSafeRelativePackPath(file.path),
                  allowedMediaTypes.contains(file.mediaType),
                  rightsIds.contains(file.rights),
                  file.bytes >= 0,
                  file.sha256.count == 64,
                  file.sha256.allSatisfy({ $0.isHexDigit && (!$0.isLetter || $0.isLowercase) }) else {
                return .failure(
                    OpenPackDiagnostic(
                        domain: manifest.type,
                        source: source,
                        packRef: manifest.id,
                        code: "FILE_RECORD_INVALID",
                        messageZh: "文件清单项校验失败：\(file.path)",
                        severity: .error
                    )
                )
            }

            guard file.bytes <= maxPackBytes - cumulativeBytes else {
                return .failure(
                    OpenPackDiagnostic(
                        domain: manifest.type,
                        source: source,
                        packRef: manifest.id,
                        code: "PACK_SIZE_LIMIT_EXCEEDED",
                        messageZh: "资产包总大小超出 \(manifest.type.labelZh) 域上限（\(maxPackBytes) 字节）",
                        severity: .error
                    )
                )
            }

            let folded = file.path.lowercased()
            let nfc = file.path.precomposedStringWithCanonicalMapping
            guard foldedPaths.insert(folded).inserted,
                  nfcPaths.insert(nfc).inserted else {
                return .failure(
                    OpenPackDiagnostic(
                        domain: manifest.type,
                        source: source,
                        packRef: manifest.id,
                        code: "PATH_COLLISION",
                        messageZh: "资产包内存在大小写或 Unicode 规范化路径冲突：\(file.path)",
                        severity: .error
                    )
                )
            }

            if file.path == manifest.entry {
                hasEntryFile = true
            }

            let fileURL = stdRoot.appendingPathComponent(file.path).standardizedFileURL
            guard fileURL.path.hasPrefix(stdRoot.path + "/"),
                  !containsSymlinkComponent(from: stdRoot, to: fileURL) else {
                return .failure(
                    OpenPackDiagnostic(
                        domain: manifest.type,
                        source: source,
                        packRef: manifest.id,
                        code: "FILE_MISSING_OR_ESCAPE",
                        messageZh: "资产文件缺失、符号链接或路径越界：\(file.path)",
                        severity: .error
                    )
                )
            }

            let remainingBudget = maxPackBytes - cumulativeBytes
            let data: Data
            switch readRegularFileBounded(at: fileURL, maxBytes: remainingBudget, expectedExactBytes: file.bytes) {
            case .success(let d):
                data = d
            case .failure(.sizeLimitExceeded):
                return .failure(
                    OpenPackDiagnostic(
                        domain: manifest.type,
                        source: source,
                        packRef: manifest.id,
                        code: "PACK_SIZE_LIMIT_EXCEEDED",
                        messageZh: "资产文件实际磁盘大小超出 \(manifest.type.labelZh) 域上限：\(file.path)",
                        severity: .error
                    )
                )
            case .failure(.sizeMismatch):
                return .failure(
                    OpenPackDiagnostic(
                        domain: manifest.type,
                        source: source,
                        packRef: manifest.id,
                        code: "FILE_SIZE_MISMATCH",
                        messageZh: "资产文件实际字节数与清单声明不一致：\(file.path)",
                        severity: .error
                    )
                )
            case .failure(.symlink), .failure(.notRegularFile), .failure(.unreadable):
                return .failure(
                    OpenPackDiagnostic(
                        domain: manifest.type,
                        source: source,
                        packRef: manifest.id,
                        code: "FILE_MISSING_OR_ESCAPE",
                        messageZh: "资产文件缺失、非普通文件或路径越界：\(file.path)",
                        severity: .error
                    )
                )
            }

            cumulativeBytes += data.count
            let actualSha = sha256Hex(data)
            guard actualSha == file.sha256 else {
                return .failure(
                    OpenPackDiagnostic(
                        domain: manifest.type,
                        source: source,
                        packRef: manifest.id,
                        code: "FILE_HASH_MISMATCH",
                        messageZh: "资产文件 SHA-256 哈希校验失败：\(file.path)",
                        severity: .error
                    )
                )
            }
            declaredFileDigests[file.path] = actualSha
            if file.path == manifest.entry {
                cachedEntryData = data
            }
        }

        guard hasEntryFile else {
            return .failure(
                OpenPackDiagnostic(
                    domain: manifest.type,
                    source: source,
                    packRef: manifest.id,
                    code: "ENTRY_NOT_IN_FILES",
                    messageZh: "入口文件 \(manifest.entry) 未列入 manifest.files",
                    severity: .error
                )
            )
        }

        // Ensure no undeclared extra files, symlinks, or directory entry explosion exist inside the pack directory
        if let undeclared = findFirstUndeclaredOrSymlinkFile(
            in: stdRoot,
            declaredPaths: Set(declaredFileDigests.keys),
            maxEnumeratedEntries: maxFilesPerPack + 256
        ) {
            let code = undeclared == "__ENTRY_COUNT_EXCEEDED__" ? "PACK_FILE_COUNT_EXCEEDED" : "UNDECLARED_FILE_FOUND"
            let msg = undeclared == "__ENTRY_COUNT_EXCEEDED__"
                ? "资产包目录内文件数量超出安全上限"
                : "资产包内存在未声明文件或符号链接：\(undeclared)"
            return .failure(
                OpenPackDiagnostic(
                    domain: manifest.type,
                    source: source,
                    packRef: manifest.id,
                    code: code,
                    messageZh: msg,
                    severity: .error
                )
            )
        }

        // Compute canonical packDigest and verify against expected digest (if indexed)
        guard let computedDigest = computeCanonicalPackDigest(
            manifestJSONData: manifestData,
            fileDigests: declaredFileDigests
        ) else {
            return .failure(
                OpenPackDiagnostic(
                    domain: manifest.type,
                    source: source,
                    packRef: manifest.id,
                    code: "DIGEST_COMPUTATION_FAILED",
                    messageZh: "无法计算资产包规范化摘要",
                    severity: .error
                )
            )
        }

        if let expectedDigest, expectedDigest != computedDigest {
            return .failure(
                OpenPackDiagnostic(
                    domain: manifest.type,
                    source: source,
                    packRef: manifest.id,
                    code: "PACK_DIGEST_MISMATCH",
                    messageZh: "资产包摘要不匹配（索引摘要与实测内容摘要不一致）",
                    severity: .error
                )
            )
        }

        // Official source MUST be pinned in host-trusted whitelist (never self-attested!)
        if source == .official {
            let entryKey = OfficialPackWhitelistEntry(
                type: manifest.type,
                id: manifest.id,
                version: manifest.version,
                digest: computedDigest
            )
            guard officialWhitelist.contains(entryKey) else {
                return .failure(
                    OpenPackDiagnostic(
                        domain: manifest.type,
                        source: source,
                        packRef: manifest.id,
                        code: "OFFICIAL_WHITELIST_REJECTED",
                        messageZh: "官方来源资产包不在受信构建白名单内，已拒绝加载",
                        severity: .error
                    )
                )
            }
        }

        // Parse & validate domain-specific entry JSON (reusing verified bytes + rejecting duplicate keys)
        guard let entryData = cachedEntryData else {
            return .failure(
                OpenPackDiagnostic(
                    domain: manifest.type,
                    source: source,
                    packRef: manifest.id,
                    code: "ENTRY_UNREADABLE",
                    messageZh: "无法读取入口文件：\(manifest.entry)",
                    severity: .error
                )
            )
        }

        if hasDuplicateJsonKeys(in: entryData) {
            return .failure(
                OpenPackDiagnostic(
                    domain: manifest.type,
                    source: source,
                    packRef: manifest.id,
                    code: "DUPLICATE_JSON_KEY",
                    messageZh: "入口文件 \(manifest.entry) 包含重复 JSON 键，已拒绝加载",
                    severity: .error
                )
            )
        }

        let validatedDomainEntry: OpenPackDomainEntry
        switch manifest.type {
        case .scene:
            switch validateSceneEntry(data: entryData, manifest: manifest, source: source) {
            case .success(let s): validatedDomainEntry = .scene(s)
            case .failure(let diag): return .failure(diag)
            }
        case .rider:
            switch validateRiderEntry(data: entryData, manifest: manifest, source: source) {
            case .success(let r): validatedDomainEntry = .rider(r)
            case .failure(let diag): return .failure(diag)
            }
        case .skin:
            switch validateSkinEntry(data: entryData, manifest: manifest, source: source) {
            case .success(let sk): validatedDomainEntry = .skin(sk)
            case .failure(let diag): return .failure(diag)
            }
        case .hud:
            switch validateHudEntry(data: entryData, manifest: manifest, source: source) {
            case .success(let h): validatedDomainEntry = .hud(h)
            case .failure(let diag): return .failure(diag)
            }
        }

        let resolvedSegId: String? = (manifest.type == .scene) ? segmentId : nil
        let key = OpenPackSelectionKey(
            source: source,
            type: manifest.type,
            id: manifest.id,
            version: manifest.version,
            digest: computedDigest
        )
        return .success(
            ValidatedOpenPack(
                selectionKey: key,
                relativePath: relativePath,
                manifest: manifest,
                entry: validatedDomainEntry,
                segmentId: resolvedSegId,
                rootDirectoryURL: stdRoot
            )
        )
    }

    // MARK: - Domain Validators

    private static func validateSceneEntry(
        data: Data,
        manifest: OpenPackManifest,
        source: OpenPackSource
    ) -> Result<ScenePackEntry, OpenPackDiagnostic> {
        guard let scene = try? JSONDecoder().decode(ScenePackEntry.self, from: data) else {
            return .failure(
                OpenPackDiagnostic(
                    domain: .scene,
                    source: source,
                    packRef: manifest.id,
                    code: "SCENE_SCHEMA_INVALID",
                    messageZh: "scene.json 结构不符合 v0.1 规范",
                    severity: .error
                )
            )
        }
        guard scene.coordinateSystem.mode == "local-relative",
              scene.coordinateSystem.handedness == "right-handed",
              scene.coordinateSystem.upAxis == "Y",
              scene.coordinateSystem.originZeroed,
              scene.geoCompliance.relativeCoordinatesOnly,
              scene.geoCompliance.containsNoBordersOrAdminDivisions,
              scene.geoCompliance.containsNoSensitiveLocations,
              scene.geoCompliance.containsNoUnredactedAerialImagery,
              scene.geoCompliance.fitPositionlessOutput else {
            return .failure(
                OpenPackDiagnostic(
                    domain: .scene,
                    source: source,
                    packRef: manifest.id,
                    code: "SCENE_GEO_COMPLIANCE_FAILED",
                    messageZh: "场景包未通过相对坐标与地理合规硬门槛校验",
                    severity: .error
                )
            )
        }
        guard !scene.segments.isEmpty,
              scene.weatherVariants.allSatisfy({ !$0.modifiesPhysics }) else {
            return .failure(
                OpenPackDiagnostic(
                    domain: .scene,
                    source: source,
                    packRef: manifest.id,
                    code: "SCENE_PHYSICS_OR_SEGMENTS_INVALID",
                    messageZh: "场景包缺少有效赛段或天气声明尝试修改物理参数",
                    severity: .error
                )
            )
        }
        for seg in scene.segments {
            guard seg.startDistanceMm == 0,
                  seg.endDistanceMm > 0,
                  seg.samples.count >= 2,
                  seg.samples.first?.distanceMm == 0 else {
                return .failure(
                    OpenPackDiagnostic(
                        domain: .scene,
                        source: source,
                        packRef: manifest.id,
                        code: "SCENE_ROUTE_SAMPLES_INVALID",
                        messageZh: "场景赛段起点未归零或采样点不足：\(seg.id)",
                        severity: .error
                    )
                )
            }
            for i in 1..<seg.samples.count {
                if seg.samples[i].distanceMm <= seg.samples[i - 1].distanceMm {
                    return .failure(
                        OpenPackDiagnostic(
                            domain: .scene,
                            source: source,
                            packRef: manifest.id,
                            code: "SCENE_ROUTE_NON_MONOTONIC",
                            messageZh: "场景赛段沿路里程未严格单调递增：\(seg.id)",
                            severity: .error
                        )
                    )
                }
            }
        }
        return .success(scene)
    }

    private static func validateRiderEntry(
        data: Data,
        manifest: OpenPackManifest,
        source: OpenPackSource
    ) -> Result<RiderPackEntry, OpenPackDiagnostic> {
        guard let rider = try? JSONDecoder().decode(RiderPackEntry.self, from: data) else {
            return .failure(
                OpenPackDiagnostic(
                    domain: .rider,
                    source: source,
                    packRef: manifest.id,
                    code: "RIDER_SCHEMA_INVALID",
                    messageZh: "rider.json 结构不符合 v0.1 规范",
                    severity: .error
                )
            )
        }
        guard rider.units.lengthUnit == "meter",
              rider.units.upAxis == "Y",
              rider.units.forwardAxis == "+Z",
              rider.frameAnchors.drivetrainOwnedByHost,
              rider.frameAnchors.visualWheelRadiusM > 0.1 else {
            return .failure(
                OpenPackDiagnostic(
                    domain: .rider,
                    source: source,
                    packRef: manifest.id,
                    code: "RIDER_HOST_DRIVETRAIN_VIOLATION",
                    messageZh: "车手包必须使用米制坐标并保持传动由宿主控制",
                    severity: .error
                )
            )
        }

        let boneIds = Set(rider.bones.map(\.id))
        guard requiredRiderCoreBones.isSubset(of: boneIds) else {
            return .failure(
                OpenPackDiagnostic(
                    domain: .rider,
                    source: source,
                    packRef: manifest.id,
                    code: "RIDER_CORE_BONES_MISSING",
                    messageZh: "车手骨架缺少必需的核心骨骼",
                    severity: .error
                )
            )
        }

        let roots = rider.bones.enumerated().filter { $0.element.parentIndex == -1 }
        guard roots.count == 1 else {
            return .failure(
                OpenPackDiagnostic(
                    domain: .rider,
                    source: source,
                    packRef: manifest.id,
                    code: "RIDER_SKELETON_ROOT_INVALID",
                    messageZh: "车手骨架必须有且仅有一个根节点",
                    severity: .error
                )
            )
        }
        for (idx, bone) in rider.bones.enumerated() {
            guard bone.parentIndex == -1 || (bone.parentIndex >= 0 && bone.parentIndex < rider.bones.count && bone.parentIndex != idx),
                  bone.localRotationQuat.count == 4,
                  bone.localRotationQuat.allSatisfy(\.isFinite),
                  (0.0...1.0).contains(bone.maxInfluenceWeight) else {
                return .failure(
                    OpenPackDiagnostic(
                        domain: .rider,
                        source: source,
                        packRef: manifest.id,
                        code: "RIDER_BONE_GRAPH_INVALID",
                        messageZh: "车手骨骼父索引、四元数或权重非法：\(bone.id)",
                        severity: .error
                    )
                )
            }
            // Cycle detection
            var cursor = bone.parentIndex
            var steps = 0
            while cursor >= 0 {
                if cursor == idx || steps > rider.bones.count {
                    return .failure(
                        OpenPackDiagnostic(
                            domain: .rider,
                            source: source,
                            packRef: manifest.id,
                            code: "RIDER_BONE_CYCLE",
                            messageZh: "车手骨架存在循环引用",
                            severity: .error
                        )
                    )
                }
                cursor = rider.bones[cursor].parentIndex
                steps += 1
            }
        }

        let hasLodOrDowngrade = ((rider.lods?.isEmpty == false) || rider.concurrency.allowHostNonSelfDowngrade)
        guard hasLodOrDowngrade, rider.budget.singleRiderDrawCalls <= 20 else {
            return .failure(
                OpenPackDiagnostic(
                    domain: .rider,
                    source: source,
                    packRef: manifest.id,
                    code: "RIDER_CONCURRENCY_BUDGET_FAILED",
                    messageZh: "车手包未满足 6 人并发 LOD/降级策略或 Draw Calls 上限",
                    severity: .error
                )
            )
        }
        return .success(rider)
    }

    private static func validateSkinEntry(
        data: Data,
        manifest: OpenPackManifest,
        source: OpenPackSource
    ) -> Result<SkinPackEntry, OpenPackDiagnostic> {
        if let rawStr = String(data: data, encoding: .utf8)?.lowercased(),
           rawStr.contains("data:") || rawStr.contains("base64") || rawStr.contains("<svg") || rawStr.contains("url(") {
            return .failure(
                OpenPackDiagnostic(
                    domain: .skin,
                    source: source,
                    packRef: manifest.id,
                    code: "SKIN_EMBEDDED_ACTIVE_CONTENT",
                    messageZh: "皮肤包禁止内嵌 Data URI、Base64、外链 URL 或 SVG",
                    severity: .error
                )
            )
        }
        guard let skin = try? JSONDecoder().decode(SkinPackEntry.self, from: data) else {
            return .failure(
                OpenPackDiagnostic(
                    domain: .skin,
                    source: source,
                    packRef: manifest.id,
                    code: "SKIN_SCHEMA_INVALID",
                    messageZh: "skin.json 结构不符合 v0.1 规范",
                    severity: .error
                )
            )
        }
        guard allowedSystemFontRoles.contains(skin.typography.systemFontRole),
              skin.typography.supportsTextScale,
              skin.touchTargets.desktopMinPx >= 36,
              skin.touchTargets.ipadosMinPt >= 44,
              skin.touchTargets.androidMinDp >= 48,
              skin.touchTargets.pauseEndSpacingDp >= 12,
              skin.protectedSurfaces.respectEmergencyUnloadZone,
              skin.protectedSurfaces.respectLegalAndConsentZones,
              skin.protectedSurfaces.respectBrandAndSystemAlerts,
              skin.protectedSurfaces.respectRidingHudIsolation,
              !skin.modes.isEmpty else {
            return .failure(
                OpenPackDiagnostic(
                    domain: .skin,
                    source: source,
                    packRef: manifest.id,
                    code: "SKIN_SAFETY_GUARDRAIL_FAILED",
                    messageZh: "皮肤包未满足系统字体、湿手热区、安全间距或受保护区域要求",
                    severity: .error
                )
            )
        }

        let requiredKeys = [
            "window.background", "surface.primary", "text.primary",
            "text.secondary", "accent.primary", "border.subtle"
        ]
        for (modeName, tokens) in skin.modes {
            guard modeName == "light" || modeName == "dark",
                  tokens.count <= 128 else {
                return .failure(
                    OpenPackDiagnostic(
                        domain: .skin,
                        source: source,
                        packRef: manifest.id,
                        code: "SKIN_TOKEN_LIMIT_EXCEEDED",
                        messageZh: "皮肤模式 \(modeName) 语义键超过 128 上限或模式名非法",
                        severity: .error
                    )
                )
            }
            for req in requiredKeys {
                guard tokens[req] != nil else {
                    return .failure(
                        OpenPackDiagnostic(
                            domain: .skin,
                            source: source,
                            packRef: manifest.id,
                            code: "SKIN_REQUIRED_TOKEN_MISSING",
                            messageZh: "皮肤模式 \(modeName) 缺少必填语义键 \(req)",
                            severity: .error
                        )
                    )
                }
            }
            var parsed: [String: PackRgbaColor] = [:]
            for (k, v) in tokens {
                guard let color = PackRgbaColor.parse(v) else {
                    return .failure(
                        OpenPackDiagnostic(
                            domain: .skin,
                            source: source,
                            packRef: manifest.id,
                            code: "SKIN_COLOR_INVALID",
                            messageZh: "皮肤语义键 \(k) 包含非法颜色值 \(v)",
                            severity: .error
                        )
                    )
                }
                parsed[k] = color
            }
            if let bg = parsed["window.background"],
               let surface = parsed["surface.primary"],
               let text1 = parsed["text.primary"],
               let text2 = parsed["text.secondary"],
               let accent = parsed["accent.primary"] {
                let c1 = PackRgbaColor.contrastRatio(text1, against: bg)
                let c2 = PackRgbaColor.contrastRatio(text1, against: surface)
                let c3 = PackRgbaColor.contrastRatio(text2, against: surface)
                let cAccent = PackRgbaColor.contrastRatio(accent, against: surface)
                if c1 < 4.5 || c2 < 4.5 || c3 < 4.5 || cAccent < 3.0 {
                    return .failure(
                        OpenPackDiagnostic(
                            domain: .skin,
                            source: source,
                            packRef: manifest.id,
                            code: "SKIN_CONTRAST_FAILED",
                            messageZh: "皮肤模式 \(modeName) 未满足 WCAG 对比度底线（文本 >=4.5:1，强调色 >=3.0:1）",
                            severity: .error
                        )
                    )
                }
            }
        }
        return .success(skin)
    }

    private static func validateHudEntry(
        data: Data,
        manifest: OpenPackManifest,
        source: OpenPackSource
    ) -> Result<HudPackEntry, OpenPackDiagnostic> {
        guard let hud = try? JSONDecoder().decode(HudPackEntry.self, from: data) else {
            return .failure(
                OpenPackDiagnostic(
                    domain: .hud,
                    source: source,
                    packRef: manifest.id,
                    code: "HUD_SCHEMA_INVALID",
                    messageZh: "hud.json 结构不符合 v0.1 规范",
                    severity: .error
                )
            )
        }
        guard hud.telemetryContract.readOnly,
              hud.telemetryContract.requiredFields.contains("elapsedSec"),
              hud.telemetryContract.staleValuePolicy == "show-missing-placeholder",
              hud.telemetryContract.zeroValueDisplay == "show-zero",
              Set(hud.telemetryContract.requiredFields).isSubset(of: allowedHudTelemetryFields),
              Set(hud.telemetryContract.optionalFields).isSubset(of: allowedHudTelemetryFields),
              hud.typography.tabularNums,
              hud.scrim.enabled,
              hud.scrim.blurPx == 0,
              (0.35...0.95).contains(hud.scrim.opacity),
              hud.effects.blurPx == 0,
              hud.effects.backdropFilter == "none",
              hud.effects.shadowBlurPx == 0,
              hud.effects.offscreenFilter == "none",
              hud.performance.refreshHz > 0 && hud.performance.refreshHz <= 10.0,
              hud.performance.estimatedMainThreadP95Ms >= 0 && hud.performance.estimatedMainThreadP95Ms <= 1.0,
              hud.viewportCoordination.inputPassthrough,
              hud.viewportCoordination.respectsTopRightToolbar,
              hud.viewportCoordination.settingsDrawerMode == "A2+A1",
              hud.viewportCoordination.respectsFpsCapsule,
              hud.viewportCoordination.fpsCapsuleBlurPx == 0,
              hud.viewportCoordination.safetyTopLayer.reserved,
              !hud.viewportCoordination.safetyTopLayer.allowHide,
              !hud.viewportCoordination.safetyTopLayer.allowRebind,
              !hud.viewportCoordination.safetyTopLayer.allowOverlap,
              !hud.widgets.isEmpty && hud.widgets.count <= 16 else {
            return .failure(
                OpenPackDiagnostic(
                    domain: .hud,
                    source: source,
                    packRef: manifest.id,
                    code: "HUD_SAFETY_GUARDRAIL_FAILED",
                    messageZh: "HUD 包未满足零模糊、<=10Hz、等宽数字、只读遥测或安全顶层护栏",
                    severity: .error
                )
            )
        }

        // Verify HUD contrast against dark scrim
        guard let scrimBase = PackRgbaColor.parse(hud.scrim.color),
              let textCol = PackRgbaColor.parse(hud.typography.textColor),
              let accentCol = PackRgbaColor.parse(hud.typography.accentColor),
              let trackCol = PackRgbaColor.parse(hud.typography.trackColor) else {
            return .failure(
                OpenPackDiagnostic(
                    domain: .hud,
                    source: source,
                    packRef: manifest.id,
                    code: "HUD_COLOR_INVALID",
                    messageZh: "HUD 色彩配置无效",
                    severity: .error
                )
            )
        }
        let scrimBg = PackRgbaColor(r: scrimBase.r, g: scrimBase.g, b: scrimBase.b, a: hud.scrim.opacity)
            .composited(over: PackRgbaColor(r: 0.04, g: 0.055, b: 0.08, a: 1.0))
        if PackRgbaColor.contrastRatio(textCol, against: scrimBg) < 4.5
            || PackRgbaColor.contrastRatio(accentCol, against: scrimBg) < 3.0
            || PackRgbaColor.contrastRatio(trackCol, against: scrimBg) < 3.0 {
            return .failure(
                OpenPackDiagnostic(
                    domain: .hud,
                    source: source,
                    packRef: manifest.id,
                    code: "HUD_CONTRAST_FAILED",
                    messageZh: "HUD 底托文字/强调/轨道对比度未达到 4.5:1 / 3:1 标准",
                    severity: .error
                )
            )
        }

        for widget in hud.widgets {
            guard widget.grid.col >= 0,
                  widget.grid.row >= 0,
                  widget.grid.col + widget.grid.colSpan <= hud.layout.columns,
                  widget.grid.row + widget.grid.rowSpan <= hud.layout.rows else {
                return .failure(
                    OpenPackDiagnostic(
                        domain: .hud,
                        source: source,
                        packRef: manifest.id,
                        code: "HUD_WIDGET_OUT_OF_BOUNDS",
                        messageZh: "HUD 图元越界：\(widget.id)",
                        severity: .error
                    )
                )
            }
            if widget.kind == "label" {
                let text = widget.text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                let fallback = widget.emptyFallback?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                let textAllowed = text.isEmpty || Self.isSafeHudStaticLabel(text)
                let fallbackAllowed = Self.isSafeHudEmptyFallback(fallback)
                guard widget.hostTruncate == true, textAllowed, fallbackAllowed else {
                    return .failure(
                        OpenPackDiagnostic(
                            domain: .hud,
                            source: source,
                            packRef: manifest.id,
                            code: "HUD_LABEL_POLICY_FAILED",
                            messageZh: "HUD 静态标签未通过正向中性词/截断/长度/空回退安全校验：\(widget.id)",
                            severity: .error
                        )
                    )
                }
            } else {
                guard let bind = widget.bind, allowedHudTelemetryFields.contains(bind) else {
                    return .failure(
                        OpenPackDiagnostic(
                            domain: .hud,
                            source: source,
                            packRef: manifest.id,
                            code: "HUD_BINDING_FORBIDDEN",
                            messageZh: "HUD 图元绑定了白名单之外的遥测字段：\(widget.id)",
                            severity: .error
                        )
                    )
                }
            }
        }

        return .success(hud)
    }

    // MARK: - Duplicate JSON Key Detection (RFC 8259)

    /// Returns `true` if any JSON object in `data` contains duplicate keys (after unescaping `\uXXXX` escapes)
    /// or exceeds nesting safety limits.
    public static func hasDuplicateJsonKeys(in data: Data) -> Bool {
        let bytes = [UInt8](data)
        var i = 0
        let n = bytes.count

        func skipWS() {
            while i < n {
                let b = bytes[i]
                if b == 0x20 || b == 0x09 || b == 0x0A || b == 0x0D {
                    i += 1
                } else {
                    break
                }
            }
        }

        func hexValue(_ b: UInt8) -> UInt32? {
            if b >= 0x30 && b <= 0x39 { return UInt32(b - 0x30) }
            if b >= 0x61 && b <= 0x66 { return UInt32(b - 0x61 + 10) }
            if b >= 0x41 && b <= 0x46 { return UInt32(b - 0x41 + 10) }
            return nil
        }

        func parseHex4() -> UInt16? {
            guard i + 4 <= n else { return nil }
            var val: UInt32 = 0
            for _ in 0..<4 {
                guard let h = hexValue(bytes[i]) else { return nil }
                val = (val << 4) | h
                i += 1
            }
            return UInt16(val)
        }

        func parseString() -> String? {
            guard i < n, bytes[i] == 0x22 else { return nil } // '"'
            i += 1
            var utf8Buf: [UInt8] = []
            while i < n {
                let b = bytes[i]
                if b == 0x22 {
                    i += 1
                    return String(bytes: utf8Buf, encoding: .utf8)
                }
                if b == 0x5C { // '\'
                    i += 1
                    guard i < n else { return nil }
                    let esc = bytes[i]
                    i += 1
                    switch esc {
                    case 0x22: utf8Buf.append(0x22) // \"
                    case 0x5C: utf8Buf.append(0x5C) // \\
                    case 0x2F: utf8Buf.append(0x2F) // \/
                    case 0x62: utf8Buf.append(0x08) // \b
                    case 0x66: utf8Buf.append(0x0C) // \f
                    case 0x6E: utf8Buf.append(0x0A) // \n
                    case 0x72: utf8Buf.append(0x0D) // \r
                    case 0x74: utf8Buf.append(0x09) // \t
                    case 0x75: // \uXXXX
                        guard let u1 = parseHex4() else { return nil }
                        var scalarValue: UInt32 = UInt32(u1)
                        if (0xD800...0xDBFF).contains(u1),
                           i + 2 <= n, bytes[i] == 0x5C, bytes[i + 1] == 0x75 {
                            i += 2
                            guard let u2 = parseHex4(), (0xDC00...0xDFFF).contains(u2) else { return nil }
                            scalarValue = 0x10000 + ((UInt32(u1) - 0xD800) << 10) + (UInt32(u2) - 0xDC00)
                        }
                        guard let scalar = UnicodeScalar(scalarValue) else { return nil }
                        utf8Buf.append(contentsOf: String(scalar).utf8)
                    default:
                        return nil
                    }
                } else {
                    utf8Buf.append(b)
                    i += 1
                }
            }
            return nil
        }

        func scanValue(depth: Int) -> Bool { // returns true if duplicate key detected
            if depth > 64 { return true }
            skipWS()
            guard i < n else { return false }
            let b = bytes[i]
            if b == 0x7B { // '{'
                i += 1
                var seenKeys: Set<String> = []
                skipWS()
                if i < n && bytes[i] == 0x7D {
                    i += 1
                    return false
                }
                while i < n {
                    skipWS()
                    guard let key = parseString() else { return false }
                    if !seenKeys.insert(key).inserted {
                        return true
                    }
                    skipWS()
                    guard i < n && bytes[i] == 0x3A else { return false } // ':'
                    i += 1
                    if scanValue(depth: depth + 1) { return true }
                    skipWS()
                    if i < n && bytes[i] == 0x2C { // ','
                        i += 1
                        continue
                    } else if i < n && bytes[i] == 0x7D { // '}'
                        i += 1
                        return false
                    } else {
                        return false
                    }
                }
                return false
            } else if b == 0x5B { // '['
                i += 1
                skipWS()
                if i < n && bytes[i] == 0x5D {
                    i += 1
                    return false
                }
                while i < n {
                    if scanValue(depth: depth + 1) { return true }
                    skipWS()
                    if i < n && bytes[i] == 0x2C {
                        i += 1
                        continue
                    } else if i < n && bytes[i] == 0x5D {
                        i += 1
                        return false
                    } else {
                        return false
                    }
                }
                return false
            } else if b == 0x22 { // string
                _ = parseString()
                return false
            } else {
                // number, true, false, null
                while i < n {
                    let c = bytes[i]
                    if c == 0x2C || c == 0x7D || c == 0x5D || c == 0x20 || c == 0x09 || c == 0x0A || c == 0x0D {
                        break
                    }
                    i += 1
                }
                return false
            }
        }

        return scanValue(depth: 0)
    }

    // MARK: - Filesystem Helpers

    private static func trimmedPOSIXPath(_ url: URL) -> String {
        var path = url.path
        while path.count > 1 && path.hasSuffix("/") {
            path.removeLast()
        }
        return path
    }

    private static func isSymbolicLink(_ url: URL) -> Bool {
        #if canImport(Darwin)
        var st = stat()
        let path = trimmedPOSIXPath(url)
        if lstat(path, &st) == 0 {
            return (st.st_mode & S_IFMT) == S_IFLNK
        }
        return false
        #else
        let vals = try? url.resourceValues(forKeys: [.isSymbolicLinkKey])
        return vals?.isSymbolicLink == true
        #endif
    }

    private static func readRegularFileBounded(
        at url: URL,
        maxBytes: Int,
        expectedExactBytes: Int? = nil
    ) -> Result<Data, BoundedReadError> {
        #if canImport(Darwin)
        var st = stat()
        let path = trimmedPOSIXPath(url)
        guard lstat(path, &st) == 0 else {
            return .failure(.unreadable)
        }
        let fileType = st.st_mode & S_IFMT
        if fileType == S_IFLNK {
            return .failure(.symlink)
        }
        guard fileType == S_IFREG else {
            return .failure(.notRegularFile)
        }
        let fileSize = st.st_size
        guard fileSize >= 0, fileSize <= Int64(maxBytes) else {
            return .failure(.sizeLimitExceeded)
        }
        if let expectedExactBytes, fileSize != Int64(expectedExactBytes) {
            return .failure(.sizeMismatch)
        }
        #else
        if isSymbolicLink(url) { return .failure(.symlink) }
        guard let vals = try? url.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey]),
              vals.isRegularFile == true,
              let fileSize = vals.fileSize else {
            return .failure(.unreadable)
        }
        guard fileSize >= 0, fileSize <= maxBytes else {
            return .failure(.sizeLimitExceeded)
        }
        if let expectedExactBytes, fileSize != expectedExactBytes {
            return .failure(.sizeMismatch)
        }
        #endif

        guard let data = try? Data(contentsOf: url) else {
            return .failure(.unreadable)
        }
        guard data.count <= maxBytes else {
            return .failure(.sizeLimitExceeded)
        }
        if let expectedExactBytes, data.count != expectedExactBytes {
            return .failure(.sizeMismatch)
        }
        return .success(data)
    }

    private static func containsSymlinkComponent(from root: URL, to file: URL) -> Bool {
        let rootComps = root.pathComponents
        let fileComps = file.pathComponents
        guard fileComps.count >= rootComps.count else { return true }
        var cur = root
        for comp in fileComps.dropFirst(rootComps.count) {
            cur = cur.appendingPathComponent(comp)
            if isSymbolicLink(cur) { return true }
        }
        return false
    }

    private static func findFirstUndeclaredOrSymlinkFile(
        in root: URL,
        declaredPaths: Set<String>,
        maxEnumeratedEntries: Int
    ) -> String? {
        let fm = FileManager.default
        guard let enumerator = fm.enumerator(
            at: root,
            includingPropertiesForKeys: [.isRegularFileKey, .isSymbolicLinkKey, .isDirectoryKey],
            options: [.skipsHiddenFiles]
        ) else {
            return nil
        }
        let rootPrefix = root.path.hasSuffix("/") ? root.path : (root.path + "/")
        var count = 0
        for case let itemURL as URL in enumerator {
            count += 1
            if count > maxEnumeratedEntries {
                return "__ENTRY_COUNT_EXCEEDED__"
            }
            let stdItem = itemURL.standardizedFileURL
            let rel = stdItem.path.hasPrefix(rootPrefix)
                ? String(stdItem.path.dropFirst(rootPrefix.count))
                : itemURL.lastPathComponent
            if isSymbolicLink(itemURL) {
                return rel
            }
            let vals = try? itemURL.resourceValues(forKeys: [.isDirectoryKey])
            if vals?.isDirectory == true { continue }
            if rel == "manifest.json" { continue }
            if !declaredPaths.contains(rel) {
                return rel
            }
        }
        return nil
    }
}
