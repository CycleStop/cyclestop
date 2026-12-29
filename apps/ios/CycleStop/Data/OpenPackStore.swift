import CycleStopCore
import Foundation

/// Host-owned observable manager for the 4 Open Asset Pack registries (`SceneRegistry`,
/// `RiderRegistry`, `ThemeRegistry`, `HudRegistry`) with UserDefaults persistence by
/// `(source, type, id, version, digest)`, per-domain fallback, ride selection freeze,
/// and built-in `open-packs/` + sandboxed local pack validation (zero Python dependency).
@MainActor
final class OpenPackStore: ObservableObject {
    private static let selectionsDefaultsKey = "cs.openpack.selections.v1"

    let buildMode: PackBuildMode
    let openPacksRootURL: URL?
    let localPacksRootURL: URL
    private let defaults: UserDefaults
    private let officialWhitelist: Set<OfficialPackWhitelistEntry>

    @Published private(set) var manager: OpenPackRegistryManager
    @Published var lastSelectionNotice: String?

    var sceneRegistry: SceneRegistry { manager.sceneRegistry }
    var riderRegistry: RiderRegistry { manager.riderRegistry }
    var themeRegistry: ThemeRegistry { manager.themeRegistry }
    var hudRegistry: HudRegistry { manager.hudRegistry }

    var activeScenePack: ValidatedOpenPack? { manager.sceneRegistry.activePack }
    var activeRiderPack: ValidatedOpenPack? { manager.riderRegistry.activePack }
    var activeSkinPack: ValidatedOpenPack? { manager.themeRegistry.activePack }
    var activeHudPack: ValidatedOpenPack? { manager.hudRegistry.activePack }

    /// Runtime `riderPack` binding passed to mobile-3d `config`:
    /// - In `.demo` mode: binds the active validated & viewport-supported rider pack.
    /// - In `.official` mode: `activeRiderPack` is `nil` by default (keeping official 3D cyclist untouched),
    ///   and only returns a binding if the user explicitly selects a viewport-supported rider pack.
    /// - Unsupported local disk GLB rider packs are never selectable and always return `nil`.
    var activeRiderPackRuntimeBinding: RiderPackRuntimeBinding? {
        manager.activeRiderPackRuntimeBinding
    }

    var allValidatedPacks: [ValidatedOpenPack] { manager.allValidatedPacks }
    var diagnostics: [OpenPackDiagnostic] { manager.diagnostics }
    var isSelectionFrozenForRide: Bool { manager.isSelectionFrozenForRide }
    var thirdPartyNoticesText: String {
        if let loaded = manager.thirdPartyNoticesText,
           !loaded.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return loaded
        }
        return Self.synthesizeFallbackNotices(from: allValidatedPacks)
    }

    init(
        buildMode: PackBuildMode? = nil,
        openPacksRootURL: URL? = nil,
        localPacksRootURL: URL? = nil,
        defaults: UserDefaults = .standard,
        officialWhitelist: Set<OfficialPackWhitelistEntry> = []
    ) {
        let resolvedMode = buildMode ?? Self.detectBundlePackMode()
        let resolvedBundled = openPacksRootURL
            ?? Bundle.main.resourceURL?.appendingPathComponent("open-packs", isDirectory: true)
        let resolvedLocal = localPacksRootURL ?? Self.defaultLocalPacksDir()

        self.buildMode = resolvedMode
        self.openPacksRootURL = resolvedBundled
        self.localPacksRootURL = resolvedLocal
        self.defaults = defaults
        self.officialWhitelist = officialWhitelist
        self.manager = OpenPackRegistryManager(buildMode: resolvedMode)

        reload()
    }

    nonisolated static func detectBundlePackMode(bundle: Bundle = .main) -> PackBuildMode {
        let raw = bundle.infoDictionary?["CycleStopPackMode"] as? String
        return PackBuildMode.parse(raw)
    }

    private static func defaultLocalPacksDir() -> URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        return base
            .appendingPathComponent(CycleKitAuthConstants.storage.dataDirectory, isDirectory: true)
            .appendingPathComponent("packs", isDirectory: true)
            .appendingPathComponent("local", isDirectory: true)
    }

    @discardableResult
    func reload() -> Bool {
        if manager.isSelectionFrozenForRide {
            lastSelectionNotice = "骑行进行中已冻结资产包重载与切换，结束骑行后可操作"
            return false
        }
        let persisted = loadPersistedSelections()
        var bundledPacks: [ValidatedOpenPack] = []
        var allDiagnostics: [OpenPackDiagnostic] = []
        var noticesText: String?

        if let root = openPacksRootURL, FileManager.default.fileExists(atPath: root.path) {
            let bundledResult = OpenAssetPackLoader.loadBundledOpenPacks(
                openPacksRootURL: root,
                officialWhitelist: officialWhitelist
            )
            bundledPacks = bundledResult.packs
            allDiagnostics.append(contentsOf: bundledResult.diagnostics)
            noticesText = bundledResult.thirdPartyNoticesText
        }

        let localResult = OpenAssetPackLoader.loadLocalSandboxPacks(localPacksRootURL: localPacksRootURL)
        allDiagnostics.append(contentsOf: localResult.diagnostics)

        let nextManager = OpenPackRegistryManager(
            buildMode: buildMode,
            bundledPacks: bundledPacks,
            localPacks: localResult.packs,
            initialDiagnostics: allDiagnostics,
            persistedSelections: persisted,
            thirdPartyNoticesText: noticesText
        )
        manager = nextManager
        savePersistedSelections(nextManager.persistedSelectionsMap)
        syncTypographyPolicy()
        return true
    }

    @discardableResult
    func clearSelection(for domain: OpenPackType) -> Bool {
        var next = manager
        if let diag = next.clearSelection(for: domain) {
            manager = next
            lastSelectionNotice = diag.messageZh
            return false
        }
        manager = next
        lastSelectionNotice = nil
        savePersistedSelections(next.persistedSelectionsMap)
        syncTypographyPolicy()
        return true
    }

    @discardableResult
    func selectPack(_ key: OpenPackSelectionKey) -> Bool {
        var next = manager
        if let diag = next.selectPack(key) {
            manager = next
            lastSelectionNotice = diag.messageZh
            return false
        }
        manager = next
        lastSelectionNotice = nil
        savePersistedSelections(next.persistedSelectionsMap)
        syncTypographyPolicy()
        return true
    }

    func setRideSelectionFrozen(_ frozen: Bool) {
        var next = manager
        next.setRideSelectionFrozen(frozen)
        manager = next
    }

    func validateRideLaunchReadiness(
        targetRoute: CatalogRoute?,
        isSegmentSim: Bool
    ) -> RideLaunchSafetyReadiness {
        manager.validateRideLaunchReadiness(targetRoute: targetRoute, isSegmentSim: isSegmentSim)
    }

    func resolvedPalette(isDark: Bool) -> CycleStopPalette {
        if buildMode == .official, activeSkinPack == nil {
            return CycleStopPalette.resolve(isDark: isDark)
        }
        return CycleStopPalette.resolve(isDark: isDark, skinPack: activeSkinPack)
    }

    private func syncTypographyPolicy() {
        let hasBundledInter = (Bundle.main.infoDictionary?["UIAppFonts"] as? [String])?.isEmpty == false
        if buildMode == .demo || !hasBundledInter {
            let role = activeSkinPack?.skinEntry?.typography.systemFontRole ?? "system-sans"
            CSFont.configureSystemFontPolicy(useSystemFontsOnly: true, systemFontRole: role)
        } else if let skin = activeSkinPack?.skinEntry {
            CSFont.configureSystemFontPolicy(useSystemFontsOnly: true, systemFontRole: skin.typography.systemFontRole)
        } else {
            CSFont.configureSystemFontPolicy(useSystemFontsOnly: false, systemFontRole: "system-sans")
        }
    }

    private func loadPersistedSelections() -> [OpenPackType: OpenPackSelectionKey] {
        guard let data = defaults.data(forKey: Self.selectionsDefaultsKey),
              let rawMap = try? JSONDecoder().decode([String: OpenPackSelectionKey].self, from: data) else {
            return [:]
        }
        var out: [OpenPackType: OpenPackSelectionKey] = [:]
        for (k, v) in rawMap {
            if let domain = OpenPackType(rawValue: k) {
                out[domain] = v
            }
        }
        return out
    }

    private func savePersistedSelections(_ selections: [OpenPackType: OpenPackSelectionKey]) {
        var rawMap: [String: OpenPackSelectionKey] = [:]
        for (k, v) in selections {
            rawMap[k.rawValue] = v
        }
        if let data = try? JSONEncoder().encode(rawMap) {
            defaults.set(data, forKey: Self.selectionsDefaultsKey)
        }
    }

    private static func synthesizeFallbackNotices(from packs: [ValidatedOpenPack]) -> String {
        var lines: [String] = [
            "CycleStop Third-Party & Open Asset Pack Notices",
            "Contact: support@cyclestop.cn",
            ""
        ]
        if packs.isEmpty {
            lines.append("当前未加载额外第三方开放资产包。")
        } else {
            for pack in packs {
                lines.append("[\(pack.type.rawValue)] \(pack.displayName) (\(pack.packId)@\(pack.version))")
                lines.append("  Author: \(pack.manifest.author.name)")
                lines.append("  License: \(pack.manifest.license)")
                for r in pack.manifest.rights {
                    lines.append("  Rights [\(r.id)]: \(r.holder) — \(r.license) (\(r.redistributionScope))")
                    if let attr = r.attributionText {
                        lines.append("    \(attr)")
                    }
                }
                lines.append("")
            }
        }
        return lines.joined(separator: "\n")
    }
}
