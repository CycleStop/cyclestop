import Foundation

// MARK: - Four Independent Domain Registries + Unified Manager

public struct DomainPackRegistry: Sendable, Equatable {
    public let domain: OpenPackType
    public let autoSelectDefault: Bool
    public private(set) var packs: [ValidatedOpenPack]
    public private(set) var selectedKey: OpenPackSelectionKey?
    public private(set) var lastFallbackDiagnostic: OpenPackDiagnostic?

    public init(
        domain: OpenPackType,
        packs: [ValidatedOpenPack] = [],
        selectedKey: OpenPackSelectionKey? = nil,
        lastFallbackDiagnostic: OpenPackDiagnostic? = nil,
        autoSelectDefault: Bool = true
    ) {
        self.domain = domain
        self.autoSelectDefault = autoSelectDefault
        self.packs = packs
        self.selectedKey = selectedKey
        self.lastFallbackDiagnostic = lastFallbackDiagnostic
    }

    public var activePack: ValidatedOpenPack? {
        if let key = selectedKey,
           let exact = packs.first(where: { $0.selectionKey == key }) {
            if domain == .rider,
               RiderPackRuntimeBinding.from(pack: exact)?.isViewportAssemblySupported == false {
                return autoSelectDefault ? defaultFallbackPack : nil
            }
            return exact
        }
        return autoSelectDefault ? defaultFallbackPack : nil
    }

    /// Built-in demo fallback is immutable and always prioritized as safe fallback when present.
    /// For `.rider`, only viewport-supported rider packs are eligible as default fallback.
    public var defaultFallbackPack: ValidatedOpenPack? {
        let candidates: [ValidatedOpenPack]
        if domain == .rider {
            candidates = packs.filter { RiderPackRuntimeBinding.from(pack: $0)?.isViewportAssemblySupported == true }
        } else {
            candidates = packs
        }

        if domain == .scene {
            if let shortClimb = candidates.first(where: {
                $0.source == .demo && ($0.segmentId == "csp-synth-short-climb" || $0.relativePath == "scene/short-climb")
            }) {
                return shortClimb
            }
        }
        if domain == .skin {
            if let defaultOfficialSkin = candidates.first(where: {
                $0.source == .official && $0.packId == "official.skin.daylight-studio"
            }) {
                return defaultOfficialSkin
            }
        }
        if domain == .hud {
            if let defaultOfficialHud = candidates.first(where: {
                $0.source == .official && $0.packId == "official.hud.sport-precision"
            }) {
                return defaultOfficialHud
            }
        }
        if let demo = candidates.first(where: { $0.source == .demo }) {
            return demo
        }
        if let official = candidates.first(where: { $0.source == .official }) {
            return official
        }
        return candidates.first
    }

    /// Selects default skin pack matching requested light/dark polarity (zero hardcoded dark IDs).
    public func defaultSkinPack(forDarkMode isDark: Bool) -> ValidatedOpenPack? {
        guard domain == .skin else { return defaultFallbackPack }
        let target: SkinPackPolarity = isDark ? .dark : .light
        if let fb = defaultFallbackPack, SkinPackPolarity.infer(for: fb) == target {
            return fb
        }
        if let exactOfficial = packs.first(where: {
            $0.source == .official && SkinPackPolarity.infer(for: $0) == target
        }) {
            return exactOfficial
        }
        if let exactAny = packs.first(where: { SkinPackPolarity.infer(for: $0) == target }) {
            return exactAny
        }
        if let dual = packs.first(where: { SkinPackPolarity.infer(for: $0) == .dual }) {
            return dual
        }
        return defaultFallbackPack
    }

    public mutating func resolvePersistedSelection(_ persisted: OpenPackSelectionKey?) {
        lastFallbackDiagnostic = nil
        let fallbackKey = autoSelectDefault ? defaultFallbackPack?.selectionKey : nil
        let fallbackLabel = autoSelectDefault ? (defaultFallbackPack?.displayName ?? "宿主默认") : "官方默认"

        guard let persisted else {
            selectedKey = fallbackKey
            return
        }
        guard persisted.type == domain else {
            selectedKey = fallbackKey
            lastFallbackDiagnostic = OpenPackDiagnostic(
                domain: domain,
                source: persisted.source,
                packRef: persisted.id,
                code: "SELECTION_DOMAIN_MISMATCH",
                messageZh: "\(domain.labelZh)域已保存选择类型不匹配，已安全回退至\(fallbackLabel)",
                severity: .warning
            )
            return
        }
        if let match = packs.first(where: { $0.selectionKey == persisted }) {
            if domain == .rider,
               RiderPackRuntimeBinding.from(pack: match)?.isViewportAssemblySupported == false {
                selectedKey = fallbackKey
                lastFallbackDiagnostic = OpenPackDiagnostic(
                    domain: domain,
                    source: match.source,
                    packRef: "\(match.packId)@\(match.version)",
                    code: "RIDER_VIEWPORT_UNSUPPORTED",
                    messageZh: "已保存的本地车手模型暂不支持 3D 视口装配，已安全回退至\(fallbackLabel)",
                    severity: .warning
                )
            } else {
                selectedKey = match.selectionKey
            }
        } else {
            selectedKey = fallbackKey
            lastFallbackDiagnostic = OpenPackDiagnostic(
                domain: domain,
                source: persisted.source,
                packRef: "\(persisted.id)@\(persisted.version)",
                code: "SELECTION_FALLBACK",
                messageZh: "\(domain.labelZh)域已保存资产包不可用或摘要已变更，已自动回退至 \(fallbackLabel)",
                severity: .warning
            )
        }
    }

    public mutating func select(key: OpenPackSelectionKey) -> Bool {
        guard key.type == domain,
              let match = packs.first(where: { $0.selectionKey == key }) else {
            return false
        }
        if domain == .rider,
           RiderPackRuntimeBinding.from(pack: match)?.isViewportAssemblySupported == false {
            return false
        }
        selectedKey = key
        lastFallbackDiagnostic = nil
        return true
    }

    public mutating func clearSelection() {
        selectedKey = nil
        lastFallbackDiagnostic = nil
    }
}

public typealias SceneRegistry = DomainPackRegistry
public typealias RiderRegistry = DomainPackRegistry
public typealias ThemeRegistry = DomainPackRegistry
public typealias HudRegistry = DomainPackRegistry

/// Runtime binding describing how the active `rider` pack is passed to the 3D viewport (`config.riderPack`).
/// Explicitly reports `isViewportAssemblySupported` so unsupported local disk GLB models
/// NEVER falsely report as active in 3D rendering.
public struct RiderPackRuntimeBinding: Sendable, Equatable, Hashable {
    public let source: OpenPackSource
    public let id: String
    public let version: String
    public let digest: String
    public let relativePath: String
    public let skeletonVersion: String
    public let skeletonTier: String
    public let visualWheelRadiusM: Double?
    public let isViewportAssemblySupported: Bool
    public let unsupportedReason: String?

    public init(
        source: OpenPackSource,
        id: String,
        version: String,
        digest: String,
        relativePath: String,
        skeletonVersion: String,
        skeletonTier: String,
        visualWheelRadiusM: Double? = nil,
        isViewportAssemblySupported: Bool,
        unsupportedReason: String? = nil
    ) {
        self.source = source
        self.id = id
        self.version = version
        self.digest = digest
        self.relativePath = relativePath
        self.skeletonVersion = skeletonVersion
        self.skeletonTier = skeletonTier
        self.visualWheelRadiusM = visualWheelRadiusM
        self.isViewportAssemblySupported = isViewportAssemblySupported
        self.unsupportedReason = unsupportedReason
    }

    /// Serializes to the exact `mobile-3d/protocol.ts` `RiderPackSelection` wire dictionary.
    public func toWireDictionary() -> [String: Any] {
        var dict: [String: Any] = [
            "source": source.rawValue,
            "id": id,
            "version": version,
            "digest": digest,
            "path": relativePath,
            "skeletonVersion": skeletonVersion,
            "skeletonTier": skeletonTier
        ]
        if let radius = visualWheelRadiusM, radius.isFinite, radius > 0 {
            dict["visualWheelRadiusM"] = radius
        }
        return dict
    }

    public static func from(pack: ValidatedOpenPack) -> RiderPackRuntimeBinding? {
        guard pack.type == .rider, let rider = pack.riderEntry else { return nil }
        let supported = pack.source != .local
        let reason: String? = supported
            ? nil
            : "当前 3D 视口暂不支持直接装配本地沙盒车手 GLB 模型，仅保留署名展示；骑行时将安全回退至受支持车手模型"
        return RiderPackRuntimeBinding(
            source: pack.source,
            id: pack.packId,
            version: pack.version,
            digest: pack.digest,
            relativePath: pack.relativePath,
            skeletonVersion: rider.skeletonVersion,
            skeletonTier: rider.skeletonTier,
            visualWheelRadiusM: rider.frameAnchors.visualWheelRadiusM,
            isViewportAssemblySupported: supported,
            unsupportedReason: reason
        )
    }
}

/// Launch readiness check result: blocks ride start when essential safety data is missing.
public struct RideLaunchSafetyReadiness: Sendable, Equatable {
    public let canStartRide: Bool
    public let blockingDiagnostics: [OpenPackDiagnostic]

    public static let ready = RideLaunchSafetyReadiness(canStartRide: true, blockingDiagnostics: [])

    public init(canStartRide: Bool, blockingDiagnostics: [OpenPackDiagnostic]) {
        self.canStartRide = canStartRide
        self.blockingDiagnostics = blockingDiagnostics
    }
}

/// Unified host manager coordinating `SceneRegistry`, `RiderRegistry`, `ThemeRegistry`, `HudRegistry`,
/// enforcing built-in demo immutability, per-domain fallback, ride-active selection freeze,
/// and launch-time basic safety data checks.
public struct OpenPackRegistryManager: Sendable, Equatable {
    public let buildMode: PackBuildMode
    public private(set) var sceneRegistry: SceneRegistry
    public private(set) var riderRegistry: RiderRegistry
    public private(set) var themeRegistry: ThemeRegistry
    public private(set) var hudRegistry: HudRegistry
    public private(set) var lightSkinKey: OpenPackSelectionKey?
    public private(set) var darkSkinKey: OpenPackSelectionKey?
    public private(set) var diagnostics: [OpenPackDiagnostic]
    public private(set) var isSelectionFrozenForRide: Bool
    public private(set) var thirdPartyNoticesText: String?

    public init(
        buildMode: PackBuildMode,
        bundledPacks: [ValidatedOpenPack] = [],
        localPacks: [ValidatedOpenPack] = [],
        initialDiagnostics: [OpenPackDiagnostic] = [],
        persistedSelections: [OpenPackType: OpenPackSelectionKey] = [:],
        persistedLightSkin: OpenPackSelectionKey? = nil,
        persistedDarkSkin: OpenPackSelectionKey? = nil,
        thirdPartyNoticesText: String? = nil
    ) {
        self.buildMode = buildMode
        self.isSelectionFrozenForRide = false
        self.thirdPartyNoticesText = thirdPartyNoticesText

        var mergedDiagnostics = initialDiagnostics
        var byDomain: [OpenPackType: [ValidatedOpenPack]] = [
            .scene: [], .rider: [], .skin: [], .hud: []
        ]
        var builtInDemoIdsByDomain: [OpenPackType: Set<String>] = [
            .scene: [], .rider: [], .skin: [], .hud: []
        ]

        // 1. Register built-in demo & whitelisted official packs first (demo packs are immutable!)
        for pack in bundledPacks {
            if buildMode == .demo && pack.source == .official {
                mergedDiagnostics.append(
                    OpenPackDiagnostic(
                        domain: pack.type,
                        source: pack.source,
                        packRef: pack.packId,
                        code: "OFFICIAL_EXCLUDED_IN_DEMO",
                        messageZh: "公开示范模式不加载官方私有资产包：\(pack.packId)",
                        severity: .info
                    )
                )
                continue
            }
            byDomain[pack.type, default: []].append(pack)
            if pack.source == .demo {
                builtInDemoIdsByDomain[pack.type, default: []].insert(pack.packId)
            }
        }

        // 2. Register validated local sandbox packs; built-in demo IDs CANNOT be overridden!
        for pack in localPacks {
            if builtInDemoIdsByDomain[pack.type, default: []].contains(pack.packId) {
                mergedDiagnostics.append(
                    OpenPackDiagnostic(
                        domain: pack.type,
                        source: .local,
                        packRef: pack.packId,
                        code: "BUILTIN_DEMO_OVERRIDE_BLOCKED",
                        messageZh: "内置示范包不可被本地包覆盖，已拦截：\(pack.packId)",
                        severity: .warning
                    )
                )
                continue
            }
            byDomain[pack.type, default: []].append(pack)
        }

        let autoSelect = (buildMode == .demo)
        let hasOfficialSkins = (byDomain[.skin] ?? []).contains(where: { $0.source == .official })
        let hasOfficialHuds = (byDomain[.hud] ?? []).contains(where: { $0.source == .official })
        var sReg = SceneRegistry(domain: .scene, packs: byDomain[.scene] ?? [], autoSelectDefault: autoSelect)
        var rReg = RiderRegistry(domain: .rider, packs: byDomain[.rider] ?? [], autoSelectDefault: autoSelect)
        var tReg = ThemeRegistry(domain: .skin, packs: byDomain[.skin] ?? [], autoSelectDefault: autoSelect || hasOfficialSkins)
        var hReg = HudRegistry(domain: .hud, packs: byDomain[.hud] ?? [], autoSelectDefault: autoSelect || hasOfficialHuds)

        sReg.resolvePersistedSelection(persistedSelections[.scene])
        rReg.resolvePersistedSelection(persistedSelections[.rider])
        tReg.resolvePersistedSelection(persistedSelections[.skin])
        hReg.resolvePersistedSelection(persistedSelections[.hud])

        for fb in [
            sReg.lastFallbackDiagnostic,
            rReg.lastFallbackDiagnostic,
            tReg.lastFallbackDiagnostic,
            hReg.lastFallbackDiagnostic
        ].compactMap({ $0 }) {
            mergedDiagnostics.append(fb)
        }

        self.sceneRegistry = sReg
        self.riderRegistry = rReg
        self.themeRegistry = tReg
        self.hudRegistry = hReg
        self.diagnostics = mergedDiagnostics

        // Dual-slot skin binding resolution (with backward-compat for legacy single `persistedSelections[.skin]`)
        let legacySkin = tReg.selectedKey.flatMap { key in tReg.packs.first(where: { $0.selectionKey == key }) }
        let legacyPol = legacySkin.map(SkinPackPolarity.infer(for:))
        let resolvedLight: ValidatedOpenPack? = {
            if let k = persistedLightSkin, let exact = tReg.packs.first(where: { $0.selectionKey == k }) {
                return exact
            }
            if let legacy = legacySkin, legacyPol == .light || legacyPol == .dual {
                return legacy
            }
            return tReg.autoSelectDefault ? tReg.defaultSkinPack(forDarkMode: false) : nil
        }()
        let resolvedDark: ValidatedOpenPack? = {
            if let k = persistedDarkSkin, let exact = tReg.packs.first(where: { $0.selectionKey == k }) {
                return exact
            }
            if let legacy = legacySkin, legacyPol == .dark || legacyPol == .dual {
                return legacy
            }
            return tReg.autoSelectDefault ? tReg.defaultSkinPack(forDarkMode: true) : nil
        }()
        self.lightSkinKey = resolvedLight?.selectionKey
        self.darkSkinKey = resolvedDark?.selectionKey
    }

    public func boundSkinPack(forDarkMode isDark: Bool) -> ValidatedOpenPack? {
        let key = isDark ? darkSkinKey : lightSkinKey
        if let key, let exact = themeRegistry.packs.first(where: { $0.selectionKey == key }) {
            return exact
        }
        return themeRegistry.autoSelectDefault ? themeRegistry.defaultSkinPack(forDarkMode: isDark) : nil
    }

    @discardableResult
    public mutating func selectSkinForSlot(isDarkSlot: Bool, key: OpenPackSelectionKey) -> OpenPackDiagnostic? {
        if isSelectionFrozenForRide {
            let diag = OpenPackDiagnostic(
                domain: .skin,
                source: key.source,
                packRef: key.id,
                code: "SELECTION_FROZEN_DURING_RIDE",
                messageZh: "骑行进行中已冻结资产包切换，结束骑行后可更换皮肤",
                severity: .warning
            )
            diagnostics.append(diag)
            return diag
        }
        guard key.type == .skin,
              themeRegistry.packs.contains(where: { $0.selectionKey == key }) else {
            let diag = OpenPackDiagnostic(
                domain: .skin,
                source: key.source,
                packRef: key.id,
                code: "SELECTION_NOT_FOUND",
                messageZh: "所选皮肤包未通过校验或不存在：\(key.id)",
                severity: .error
            )
            diagnostics.append(diag)
            return diag
        }
        if isDarkSlot {
            darkSkinKey = key
        } else {
            lightSkinKey = key
        }
        _ = themeRegistry.select(key: key)
        return nil
    }

    public func registry(for domain: OpenPackType) -> DomainPackRegistry {
        switch domain {
        case .scene: return sceneRegistry
        case .rider: return riderRegistry
        case .skin: return themeRegistry
        case .hud: return hudRegistry
        }
    }

    public var allValidatedPacks: [ValidatedOpenPack] {
        sceneRegistry.packs + riderRegistry.packs + themeRegistry.packs + hudRegistry.packs
    }

    public func resolveRiderPackRuntimeBinding(for pack: ValidatedOpenPack?) -> RiderPackRuntimeBinding? {
        guard let pack else { return nil }
        return RiderPackRuntimeBinding.from(pack: pack)
    }

    public var activeRiderPackRuntimeBinding: RiderPackRuntimeBinding? {
        guard let active = riderRegistry.activePack,
              let binding = resolveRiderPackRuntimeBinding(for: active),
              binding.isViewportAssemblySupported else {
            return nil
        }
        return binding
    }

    public var persistedSelectionsMap: [OpenPackType: OpenPackSelectionKey] {
        var map: [OpenPackType: OpenPackSelectionKey] = [:]
        if let k = sceneRegistry.selectedKey { map[.scene] = k }
        if let k = riderRegistry.selectedKey { map[.rider] = k }
        if let k = themeRegistry.selectedKey { map[.skin] = k }
        if let k = hudRegistry.selectedKey { map[.hud] = k }
        return map
    }

    public mutating func setRideSelectionFrozen(_ frozen: Bool) {
        isSelectionFrozenForRide = frozen
    }

    @discardableResult
    public mutating func clearSelection(for domain: OpenPackType) -> OpenPackDiagnostic? {
        if isSelectionFrozenForRide {
            let diag = OpenPackDiagnostic(
                domain: domain,
                packRef: domain.rawValue,
                code: "SELECTION_FROZEN_DURING_RIDE",
                messageZh: "骑行进行中已冻结资产包切换，结束骑行后可更换\(domain.labelZh)",
                severity: .warning
            )
            if !diagnostics.contains(where: { $0.code == diag.code && $0.domain == diag.domain }) {
                diagnostics.append(diag)
            }
            return diag
        }
        guard buildMode == .official else {
            return OpenPackDiagnostic(
                domain: domain,
                packRef: domain.rawValue,
                code: "DEMO_DEFAULT_REQUIRED",
                messageZh: "公开示范模式需保留已校验示范资产包，不可清空\(domain.labelZh)选择",
                severity: .warning
            )
        }
        switch domain {
        case .scene: sceneRegistry.clearSelection()
        case .rider: riderRegistry.clearSelection()
        case .skin:
            themeRegistry.clearSelection()
            let hasOfficialSkins = themeRegistry.packs.contains { $0.source == .official }
            if hasOfficialSkins {
                lightSkinKey = themeRegistry.defaultSkinPack(forDarkMode: false)?.selectionKey
                darkSkinKey = themeRegistry.defaultSkinPack(forDarkMode: true)?.selectionKey
            } else {
                lightSkinKey = nil
                darkSkinKey = nil
            }
        case .hud: hudRegistry.clearSelection()
        }
        return nil
    }

    @discardableResult
    public mutating func selectPack(_ key: OpenPackSelectionKey) -> OpenPackDiagnostic? {
        // Build 904: allow live in-ride 6-HUD hot-switching without restarting 3D or interrupting BLE control;
        // scene / rider / skin remain strictly frozen during an active ride.
        if isSelectionFrozenForRide && key.type != .hud {
            let diag = OpenPackDiagnostic(
                domain: key.type,
                source: key.source,
                packRef: key.id,
                code: "SELECTION_FROZEN_DURING_RIDE",
                messageZh: "骑行进行中已冻结资产包切换，结束骑行后可更换\(key.type.labelZh)",
                severity: .warning
            )
            if !diagnostics.contains(where: { $0.code == diag.code && $0.domain == diag.domain }) {
                diagnostics.append(diag)
            }
            return diag
        }
        if key.type == .rider,
           let candidate = riderRegistry.packs.first(where: { $0.selectionKey == key }),
           let binding = RiderPackRuntimeBinding.from(pack: candidate),
           !binding.isViewportAssemblySupported {
            let diag = OpenPackDiagnostic(
                domain: .rider,
                source: candidate.source,
                packRef: candidate.packId,
                code: "RIDER_VIEWPORT_UNSUPPORTED",
                messageZh: binding.unsupportedReason ?? "当前 3D 视口暂不支持装配该车手模型，已禁止选用",
                severity: .warning
            )
            if !diagnostics.contains(where: { $0.code == diag.code && $0.packRef == diag.packRef }) {
                diagnostics.append(diag)
            }
            return diag
        }
        let ok: Bool
        switch key.type {
        case .scene: ok = sceneRegistry.select(key: key)
        case .rider: ok = riderRegistry.select(key: key)
        case .skin:
            ok = themeRegistry.select(key: key)
            if ok, let pack = themeRegistry.packs.first(where: { $0.selectionKey == key }) {
                switch SkinPackPolarity.infer(for: pack) {
                case .light:
                    lightSkinKey = key
                case .dark:
                    darkSkinKey = key
                case .dual:
                    lightSkinKey = key
                    darkSkinKey = key
                }
            }
        case .hud: ok = hudRegistry.select(key: key)
        }
        if !ok {
            let diag = OpenPackDiagnostic(
                domain: key.type,
                source: key.source,
                packRef: key.id,
                code: "SELECTION_NOT_FOUND",
                messageZh: "所选资产包未通过校验或不存在：\(key.id)",
                severity: .error
            )
            diagnostics.append(diag)
            return diag
        }
        return nil
    }

    public static func isRouteGeometryFiniteAndValid(_ route: CatalogRoute) -> Bool {
        guard route.distanceMeters.isFinite,
              route.distanceMeters > 0,
              route.elevationGainMeters.isFinite,
              route.elevationGainMeters >= 0,
              route.avgGradePct.isFinite,
              route.maxGradePct.isFinite,
              route.segmentStartMeters.isFinite,
              route.segmentEndMeters.isFinite,
              route.totalTrackMeters.isFinite,
              route.stepMeters.isFinite,
              route.stepMeters > 0 else {
            return false
        }
        guard route.profileElevation.allSatisfy(\.isFinite),
              route.profileGrade.allSatisfy(\.isFinite),
              route.trackElevation.allSatisfy(\.isFinite),
              route.trackGrade.allSatisfy(\.isFinite),
              route.trackX.allSatisfy(\.isFinite),
              route.trackZ.allSatisfy(\.isFinite) else {
            return false
        }
        return route.profileElevation.count >= 2 || route.trackElevation.count >= 2
    }

    private func isRouteRegisteredInCurrentSceneRegistry(_ route: CatalogRoute) -> Bool {
        if let key = route.packSelectionKey {
            return sceneRegistry.packs.contains { $0.selectionKey == key }
        }
        return sceneRegistry.packs.contains { pack in
            if let routeSrc = route.packSource, pack.source != routeSrc {
                return false
            }
            if let segId = pack.segmentId, segId == route.segmentId {
                return true
            }
            if let entry = pack.sceneEntry {
                if entry.world.id == route.worldId || entry.segments.contains(where: { $0.id == route.segmentId }) {
                    return true
                }
            }
            return false
        }
    }

    /// Validates basic safety data before launching a ride.
    /// In demo mode (or when riding a scene pack), missing/non-finite route geometry,
    /// stale/unregistered routes, or missing safety HUD data block ride start with actionable diagnostics.
    public func validateRideLaunchReadiness(
        targetRoute: CatalogRoute?,
        isSegmentSim: Bool
    ) -> RideLaunchSafetyReadiness {
        var blockers: [OpenPackDiagnostic] = []

        if isSegmentSim {
            if let route = targetRoute {
                if route.packSource == .local || route.packSelectionKey?.source == .local {
                    blockers.append(
                        OpenPackDiagnostic(
                            domain: .scene,
                            source: .local,
                            packRef: route.segmentId,
                            code: "LOCAL_SCENE_V2_SEGMENT_UNAVAILABLE",
                            messageZh: "本地沙盒场景包当前仅支持目录预览与署名展示，尚未提供独立校验的 v2 路谱数据；已阻断发车，严禁按同名借用内置或官方赛段",
                            severity: .error
                        )
                    )
                }
                if !Self.isRouteGeometryFiniteAndValid(route) {
                    blockers.append(
                        OpenPackDiagnostic(
                            domain: .scene,
                            source: route.packSource,
                            packRef: route.segmentId,
                            code: "SAFETY_ROUTE_GEOMETRY_INVALID",
                            messageZh: "赛段基础安全路线数据缺失或包含非有限数值（NaN/Infinity），已阻断发车",
                            severity: .error
                        )
                    )
                }
                if buildMode == .demo && route.packSource == .official {
                    blockers.append(
                        OpenPackDiagnostic(
                            domain: .scene,
                            source: .official,
                            packRef: route.segmentId,
                            code: "SAFETY_OFFICIAL_ROUTE_IN_DEMO",
                            messageZh: "公开示范模式禁止发车官方私有赛段路线，已阻断发车",
                            severity: .error
                        )
                    )
                } else if buildMode == .demo
                            || route.packSource == .demo
                            || route.packSource == .local
                            || route.packSelectionKey != nil {
                    if !isRouteRegisteredInCurrentSceneRegistry(route) {
                        blockers.append(
                            OpenPackDiagnostic(
                                domain: .scene,
                                source: route.packSource,
                                packRef: route.segmentId,
                                code: "SAFETY_ROUTE_NOT_IN_REGISTRY",
                                messageZh: "所选赛段路线不在当前已校验的场景注册表内（可能已被移除或版本失效），已阻断发车",
                                severity: .error
                            )
                        )
                    }
                }
            } else {
                blockers.append(
                    OpenPackDiagnostic(
                        domain: .scene,
                        packRef: "route",
                        code: "SAFETY_ROUTE_MISSING",
                        messageZh: "未加载有效的赛段路线数据，无法安全发车",
                        severity: .error
                    )
                )
            }
        }

        if buildMode == .demo {
            if sceneRegistry.activePack == nil {
                blockers.append(
                    OpenPackDiagnostic(
                        domain: .scene,
                        packRef: "scene-registry",
                        code: "SAFETY_DEMO_SCENE_MISSING",
                        messageZh: "公开示范模式缺少已校验的可用场景包，已阻断发车",
                        severity: .error
                    )
                )
            }
            if hudRegistry.activePack == nil {
                blockers.append(
                    OpenPackDiagnostic(
                        domain: .hud,
                        packRef: "hud-registry",
                        code: "SAFETY_DEMO_HUD_MISSING",
                        messageZh: "公开示范模式缺少已校验的座舱 HUD 安全描述包，已阻断发车",
                        severity: .error
                    )
                )
            }
        }

        return RideLaunchSafetyReadiness(canStartRide: blockers.isEmpty, blockingDiagnostics: blockers)
    }
}
