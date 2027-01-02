import CycleStopCore
import Foundation
import UIKit

/// Host-owned observable manager for the 4 Open Asset Pack registries (`SceneRegistry`,
/// `RiderRegistry`, `ThemeRegistry`, `HudRegistry`) with UserDefaults persistence by
/// `(source, type, id, version, digest)`, dual-slot light/dark skin bindings, per-domain
/// fallback, ride selection freeze, and built-in `open-packs/` + sandboxed local pack validation.
@MainActor
final class OpenPackStore: ObservableObject {
    private static let selectionsDefaultsKey = "cs.openpack.selections.v1"
    private static let skinSlotsDefaultsKey = "cs.openpack.skinSlots.v2"

    private struct PersistedSkinSlots: Codable {
        var light: OpenPackSelectionKey?
        var dark: OpenPackSelectionKey?
    }

    let buildMode: PackBuildMode
    let openPacksRootURL: URL?
    let localPacksRootURL: URL
    private let defaults: UserDefaults
    private let officialWhitelist: Set<OfficialPackWhitelistEntry>

    @Published private(set) var manager: OpenPackRegistryManager
    @Published private(set) var resolvedDarkTheme: Bool = false
    @Published var lastSelectionNotice: String?

    var sceneRegistry: SceneRegistry { manager.sceneRegistry }
    var riderRegistry: RiderRegistry { manager.riderRegistry }
    var themeRegistry: ThemeRegistry { manager.themeRegistry }
    var hudRegistry: HudRegistry { manager.hudRegistry }

    var activeScenePack: ValidatedOpenPack? { manager.sceneRegistry.activePack }
    var activeRiderPack: ValidatedOpenPack? { manager.riderRegistry.activePack }
    var boundLightSkinPack: ValidatedOpenPack? { manager.boundSkinPack(forDarkMode: false) }
    var boundDarkSkinPack: ValidatedOpenPack? { manager.boundSkinPack(forDarkMode: true) }
    var activeSkinPack: ValidatedOpenPack? { manager.boundSkinPack(forDarkMode: resolvedDarkTheme) }
    var activeHudPack: ValidatedOpenPack? { manager.hudRegistry.activePack }

    var activeSkinPresentation: ResolvedSkinV2Presentation? {
        guard let skin = activeSkinPack else { return nil }
        return ResolvedSkinV2Presentation.resolve(from: skin)
    }

    var packSelectionAnalyticsPayload: PackTelemetryAnalytics.SelectionPayload {
        PackTelemetryAnalytics.buildPayload(
            skinId: activeSkinPack?.packId,
            skinSource: activeSkinPack?.source,
            hudId: activeHudPack?.packId,
            hudSource: activeHudPack?.source
        )
    }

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
        let persistedSlots = loadPersistedSkinSlots()
        var bundledPacks: [ValidatedOpenPack] = []
        var allDiagnostics: [OpenPackDiagnostic] = []
        var noticesText: String?

        if let root = openPacksRootURL, FileManager.default.fileExists(atPath: root.path) {
            let trustedDigests: Set<String> = buildMode == .official
                ? OpenAssetPackLoader.loadTrustedOfficialDigests(openPacksRootURL: root)
                : []
            let bundledResult = OpenAssetPackLoader.loadBundledOpenPacks(
                openPacksRootURL: root,
                officialWhitelist: officialWhitelist,
                trustedOfficialDigests: trustedDigests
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
            persistedLightSkin: persistedSlots?.light,
            persistedDarkSkin: persistedSlots?.dark,
            thirdPartyNoticesText: noticesText
        )
        manager = nextManager
        savePersistedSelections(nextManager.persistedSelectionsMap)
        savePersistedSkinSlots(light: nextManager.lightSkinKey, dark: nextManager.darkSkinKey)
        syncTypographyPolicy()
        return true
    }

    func setResolvedDarkTheme(_ isDark: Bool) {
        guard resolvedDarkTheme != isDark else { return }
        resolvedDarkTheme = isDark
        syncTypographyPolicy()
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
        savePersistedSkinSlots(light: next.lightSkinKey, dark: next.darkSkinKey)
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
        savePersistedSkinSlots(light: next.lightSkinKey, dark: next.darkSkinKey)
        syncTypographyPolicy()
        return true
    }

    @discardableResult
    func selectSkinForSlot(isDarkSlot: Bool, key: OpenPackSelectionKey) -> Bool {
        var next = manager
        if let diag = next.selectSkinForSlot(isDarkSlot: isDarkSlot, key: key) {
            manager = next
            lastSelectionNotice = diag.messageZh
            return false
        }
        manager = next
        lastSelectionNotice = nil
        savePersistedSelections(next.persistedSelectionsMap)
        savePersistedSkinSlots(light: next.lightSkinKey, dark: next.darkSkinKey)
        syncTypographyPolicy()
        return true
    }

    @discardableResult
    func selectPackById(_ packId: String, domain: OpenPackType, isDarkSlot: Bool? = nil) -> Bool {
        guard let pack = manager.registry(for: domain).packs.first(where: { $0.packId == packId }) else {
            return false
        }
        if domain == .skin {
            let polarity = SkinPackPolarity.infer(for: pack)
            let targetDark = isDarkSlot ?? (polarity == .dark ? true : (polarity == .light ? false : resolvedDarkTheme))
            return selectSkinForSlot(isDarkSlot: targetDark, key: pack.selectionKey)
        }
        return selectPack(pack.selectionKey)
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
        let skin = manager.boundSkinPack(forDarkMode: isDark)
        if buildMode == .official, skin == nil {
            return CycleStopPalette.resolve(isDark: isDark)
        }
        return CycleStopPalette.resolve(isDark: isDark, skinPack: skin)
    }

    /// Resolves the solid UIKit window background color for the active skin under `isDark` polarity,
    /// ensuring `WKWebView` backing, scroll view, and native host chrome stay 100% flush with zero white flash.
    func activeSkinWindowUIColor(isDark: Bool) -> UIColor {
        if let skin = manager.boundSkinPack(forDarkMode: isDark)?.skinEntry,
           let hex = skin.tokens(forDarkMode: isDark)["window.background"],
           let rgba = PackRgbaColor.parse(hex) {
            return UIColor(red: rgba.r, green: rgba.g, blue: rgba.b, alpha: 1.0)
        }
        return isDark
            ? UIColor(red: 15.0 / 255.0, green: 18.0 / 255.0, blue: 24.0 / 255.0, alpha: 1.0) // #0F1218
            : UIColor(red: 246.0 / 255.0, green: 245.0 / 255.0, blue: 240.0 / 255.0, alpha: 1.0) // #F6F5F0
    }

    private func syncTypographyPolicy() {
        let hasBundledInter = (Bundle.main.infoDictionary?["UIAppFonts"] as? [String])?.isEmpty == false
        if buildMode == .demo || !hasBundledInter {
            let role = activeSkinPack?.skinEntry?.typography.systemFontRole ?? "system-sans"
            CSFont.configureSystemFontPolicy(useSystemFontsOnly: true, systemFontRole: role)
        } else if let pack = activeSkinPack, pack.source != .official, let skin = pack.skinEntry {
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

    private func loadPersistedSkinSlots() -> PersistedSkinSlots? {
        guard let data = defaults.data(forKey: Self.skinSlotsDefaultsKey),
              let slots = try? JSONDecoder().decode(PersistedSkinSlots.self, from: data) else {
            return nil
        }
        return slots
    }

    private func savePersistedSkinSlots(light: OpenPackSelectionKey?, dark: OpenPackSelectionKey?) {
        let slots = PersistedSkinSlots(light: light, dark: dark)
        if let data = try? JSONEncoder().encode(slots) {
            defaults.set(data, forKey: Self.skinSlotsDefaultsKey)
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
