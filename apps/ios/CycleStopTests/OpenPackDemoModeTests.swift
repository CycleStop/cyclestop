import CycleStopCore
import SwiftUI
import UIKit
import XCTest
@testable import CycleStop

@MainActor
final class OpenPackDemoModeTests: XCTestCase {
    /// Optional screenshot export directory injected via `CYCLESTOP_M1B_CAPTURE_DIR`
    /// (zero hardcoded personal paths). Screenshots are always attached as `XCTAttachment`
    /// so evidence remains reproducible even when no external directory is injected.
    private var captureDir: String? {
        if let env = ProcessInfo.processInfo.environment["CYCLESTOP_M1B_CAPTURE_DIR"], !env.isEmpty {
            return env
        }
        return nil
    }

    private func renderHostedView<V: View>(
        _ view: V,
        palette: CycleStopPalette = .light,
        size: CGSize = CGSize(width: 1180, height: 820),
        settleIterations: Int = 6,
        settleInterval: TimeInterval = 0.06,
        captureFilename: String? = nil
    ) -> UIWindow {
        let activeScene = UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .first
        let window: UIWindow
        if let activeScene {
            window = UIWindow(windowScene: activeScene)
        } else {
            window = UIWindow(frame: CGRect(origin: .zero, size: size))
        }
        window.frame = CGRect(origin: .zero, size: size)
        window.windowLevel = .alert + 1
        let rootView = view
            .frame(width: size.width, height: size.height)
            .clipped()
            .environment(\.cycleStopPalette, palette)
        let host = UIHostingController(rootView: rootView)
        host.view.frame = CGRect(origin: .zero, size: size)
        host.view.backgroundColor = UIColor(red: 0.04, green: 0.055, blue: 0.08, alpha: 1.0)
        window.rootViewController = host
        window.makeKeyAndVisible()
        for _ in 0..<settleIterations {
            window.frame = CGRect(origin: .zero, size: size)
            host.view.frame = CGRect(origin: .zero, size: size)
            host.view.setNeedsLayout()
            host.view.layoutIfNeeded()
            RunLoop.main.run(until: Date().addingTimeInterval(settleInterval))
        }

        if let filename = captureFilename {
            let format = UIGraphicsImageRendererFormat()
            format.scale = 1.0
            let renderer = UIGraphicsImageRenderer(size: size, format: format)
            let image = renderer.image { ctx in
                if !host.view.drawHierarchy(in: CGRect(origin: .zero, size: size), afterScreenUpdates: true) {
                    host.view.layer.render(in: ctx.cgContext)
                }
            }
            let attachment = XCTAttachment(image: image)
            attachment.name = filename
            attachment.lifetime = .keepAlways
            add(attachment)

            if let dir = captureDir, let png = image.pngData() {
                let fm = FileManager.default
                try? fm.createDirectory(atPath: dir, withIntermediateDirectories: true)
                try? png.write(to: URL(fileURLWithPath: "\(dir)/\(filename)"))
            }
        }
        return window
    }

    private func installLocalCommunityCreativeSkin(into localRoot: URL) throws {
        let packDir = localRoot.appendingPathComponent("skin/cn.cyclestop.community.amber-teal/1.0.0", isDirectory: true)
        try FileManager.default.createDirectory(at: packDir, withIntermediateDirectories: true)
        let skinObj: [String: Any] = [
            "schemaVersion": "0.1.0",
            "designReference": [
                "followsOfficialWorkbenchLightDark": false,
                "followsOfficialCockpitDarkBase": false,
                "followsOfficialZoneSemantics": false
            ],
            "modes": [
                "light": [
                    "window.background": "#FFF8EC",
                    "surface.primary": "#FFFFFF",
                    "text.primary": "#1A1815",
                    "text.secondary": "#4D463D",
                    "accent.primary": "#006B5E",
                    "border.subtle": "#D9CEBE",
                    "zone.endurance": "#0B6E4F",
                    "zone.threshold": "#B45309"
                ],
                "dark": [
                    "window.background": "#14111A",
                    "surface.primary": "#1E1928",
                    "text.primary": "#F7F3FF",
                    "text.secondary": "#CBBFE0",
                    "accent.primary": "#4CE0B3",
                    "border.subtle": "#3A314D",
                    "zone.endurance": "#34D399",
                    "zone.threshold": "#FBBF24"
                ]
            ],
            "typography": [
                "systemFontRole": "system-rounded",
                "bodyFontSizePx": 15,
                "headingFontSizePx": 22,
                "captionFontSizePx": 12,
                "supportsTextScale": true
            ],
            "metrics": ["radiusSmPx": 6, "radiusMdPx": 12, "radiusLgPx": 18, "spacingUnitPx": 8],
            "touchTargets": [
                "desktopMinPx": 36,
                "ipadosMinPt": 44,
                "androidMinDp": 48,
                "pauseEndSpacingDp": 16
            ],
            "protectedSurfaces": [
                "respectEmergencyUnloadZone": true,
                "respectLegalAndConsentZones": true,
                "respectBrandAndSystemAlerts": true,
                "respectRidingHudIsolation": true
            ]
        ]
        let skinData = try JSONSerialization.data(withJSONObject: skinObj, options: [.sortedKeys, .withoutEscapingSlashes])
        try skinData.write(to: packDir.appendingPathComponent("skin.json"))
        let skinSha = OpenAssetPackLoader.sha256Hex(skinData)

        let manifestObj: [String: Any] = [
            "schemaVersion": "0.1.0",
            "type": "skin",
            "id": "cn.cyclestop.community.amber-teal",
            "version": "1.0.0",
            "engineApi": ">=1.0.0 <2.0.0",
            "name": ["zh-CN": "暖琥珀青绿（社区创意）", "en": "Amber Teal Community Skin"],
            "entry": "skin.json",
            "targetZone": "community",
            "capabilities": ["skin.tokens.v1"],
            "license": "CC-BY-4.0",
            "author": [
                "name": "Community Palette Lab",
                "role": "creator",
                "homepage": "https://example.invalid/community-palette-lab"
            ],
            "contributors": [
                [
                    "name": "Accessibility Reviewer",
                    "role": "contrast-qa",
                    "contributionNote": "Verified WCAG 4.5:1 text and 3:1 accent contrast ratios."
                ]
            ],
            "homepage": "https://example.invalid/community-palette-lab",
            "contributionNote": "Warm amber & teal community skin demonstrating free palette expression with host safety guardrails.",
            "files": [[
                "path": "skin.json",
                "mediaType": "application/json",
                "bytes": skinData.count,
                "sha256": skinSha,
                "rights": "original"
            ]],
            "rights": [[
                "id": "original",
                "source": "original",
                "holder": "Community Palette Lab",
                "license": "CC-BY-4.0",
                "redistributionScope": "community-distribution",
                "attributionText": "Attribution: Community Palette Lab (CC-BY-4.0)"
            ]]
        ]
        let manifestData = try JSONSerialization.data(withJSONObject: manifestObj, options: [.sortedKeys, .withoutEscapingSlashes])
        try manifestData.write(to: packDir.appendingPathComponent("manifest.json"))
    }

    func testDemoBundleExcludesFontsDesignV2OfficialCatalogAndVideos() throws {
        let mode = OpenPackStore.detectBundlePackMode()
        guard mode == .demo else {
            // In official mode, verify official assets are intact and open-packs can coexist cleanly
            XCTAssertNotNil(Bundle.main.resourceURL?.appendingPathComponent("cyclekit-catalog/manifest.json"))
            return
        }

        let resRoot = try XCTUnwrap(Bundle.main.resourceURL)
        let fm = FileManager.default

        // 1. UIAppFonts must be stripped from Info.plist in demo mode
        let uiAppFonts = Bundle.main.infoDictionary?["UIAppFonts"] as? [String]
        XCTAssertTrue(uiAppFonts == nil || uiAppFonts?.isEmpty == true, "Demo mode must NOT register UIAppFonts")
        XCTAssertTrue(CSFont.isUsingSystemFontsOnly, "Demo mode must enforce system fonts only")

        // 2. design-v2 and cyclekit-catalog must NOT exist in demo bundle
        XCTAssertFalse(fm.fileExists(atPath: resRoot.appendingPathComponent("design-v2").path), "Demo mode must exclude design-v2")
        XCTAssertFalse(fm.fileExists(atPath: resRoot.appendingPathComponent("cyclekit-catalog").path), "Demo mode must exclude official cyclekit-catalog")

        // 3. open-packs/index.json, licenses/{LICENSE,NOTICE,THIRD_PARTY_NOTICES.generated.txt} byte-for-byte, and cyclekit-3d/index.html must exist
        let indexURL = resRoot.appendingPathComponent("open-packs/index.json")
        let noticesURL = resRoot.appendingPathComponent("open-packs/THIRD_PARTY_NOTICES.generated.txt")
        let licenseURL = resRoot.appendingPathComponent("licenses/LICENSE")
        let noticeURL = resRoot.appendingPathComponent("licenses/NOTICE")
        let licNoticesURL = resRoot.appendingPathComponent("licenses/THIRD_PARTY_NOTICES.generated.txt")
        XCTAssertTrue(fm.fileExists(atPath: indexURL.path))
        XCTAssertTrue(fm.fileExists(atPath: noticesURL.path))
        XCTAssertTrue(fm.fileExists(atPath: licenseURL.path), "Demo bundle must include licenses/LICENSE")
        XCTAssertTrue(fm.fileExists(atPath: noticeURL.path), "Demo bundle must include licenses/NOTICE")
        XCTAssertTrue(fm.fileExists(atPath: licNoticesURL.path), "Demo bundle must include licenses/THIRD_PARTY_NOTICES.generated.txt")
        let noticesData = try Data(contentsOf: noticesURL)
        let licNoticesData = try Data(contentsOf: licNoticesURL)
        XCTAssertFalse(noticesData.isEmpty)
        XCTAssertEqual(noticesData, licNoticesData, "open-packs/THIRD_PARTY_NOTICES.generated.txt must match licenses/THIRD_PARTY_NOTICES.generated.txt byte-for-byte")
        let licenseText = try String(contentsOf: licenseURL, encoding: .utf8)
        let noticeText = try String(contentsOf: noticeURL, encoding: .utf8)
        XCTAssertTrue(licenseText.contains("Apache License"), "licenses/LICENSE must contain Apache License 2.0 text")
        XCTAssertTrue(noticeText.contains("CycleStop"), "licenses/NOTICE must contain CycleStop notice")
        XCTAssertTrue(fm.fileExists(atPath: resRoot.appendingPathComponent("cyclekit-3d/index.html").path))

        // 4. Exhaustively scan bundle resources for forbidden extensions (.ttf/.otf/.woff/.mp4/.mov/.webm/.hdr)
        let forbiddenExts: Set<String> = ["ttf", "otf", "woff", "woff2", "mp4", "mov", "webm", "m4v", "hdr"]
        if let enumerator = fm.enumerator(at: resRoot, includingPropertiesForKeys: [.isRegularFileKey]) {
            for case let url as URL in enumerator {
                let ext = url.pathExtension.lowercased()
                XCTAssertFalse(
                    forbiddenExts.contains(ext),
                    "Demo bundle must NOT contain forbidden font/video/HDR asset: \(url.lastPathComponent)"
                )
            }
        }
    }

    func testFourRegistriesSelectionPersistenceFallbackFreezeAndVisualEvidence() async throws {
        let suiteName = "cn.cyclestop.test.openpack.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let localSandbox = FileManager.default.temporaryDirectory
            .appendingPathComponent("cyclestop-sim-local-packs-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: localSandbox) }
        try installLocalCommunityCreativeSkin(into: localSandbox)

        let mode = OpenPackStore.detectBundlePackMode()
        let store = OpenPackStore(
            buildMode: mode,
            localPacksRootURL: localSandbox,
            defaults: defaults
        )

        // Verify scene groups loaded from repository respect build mode
        let groups = await OfflineCatalogRepository.shared.loadSceneGroups(
            buildMode: mode,
            openPacksRootURL: store.openPacksRootURL,
            scenePacks: store.sceneRegistry.packs,
            forceReload: true
        )
        if mode == .demo {
            let errorDiags = store.diagnostics.filter { $0.severity == .error }
            XCTAssertTrue(errorDiags.isEmpty, "Real bundled 5 demo packs must validate with zero error diagnostics: \(errorDiags)")
            XCTAssertEqual(store.sceneRegistry.packs.filter { $0.source == .demo }.count, 2, "Expected 2 real demo scenes (short-climb + hairpins)")
            XCTAssertTrue(store.sceneRegistry.packs.contains { $0.relativePath == "scene/short-climb" && $0.segmentId == "csp-synth-short-climb" })
            XCTAssertTrue(store.sceneRegistry.packs.contains { $0.relativePath == "scene/hairpins" && $0.segmentId == "csp-synth-alpine-hairpins" })
            XCTAssertTrue(store.riderRegistry.packs.contains { $0.relativePath == "rider/basic" })
            XCTAssertTrue(store.themeRegistry.packs.contains { $0.relativePath == "skin/slate" })
            XCTAssertTrue(store.hudRegistry.packs.contains { $0.relativePath == "hud/minimal" })
            XCTAssertEqual(groups.count, 2, "Demo mode must expose exactly the 2 validated demo scenes")
            XCTAssertTrue(groups.contains { $0.sceneId == "csp-synth-short-climb" })
            XCTAssertTrue(groups.contains { $0.sceneId == "csp-synth-alpine-hairpins" })
            XCTAssertTrue(groups.allSatisfy { $0.attribution != nil })
        } else {
            let allSegmentIds = Set(groups.flatMap { $0.segments.map(\.segmentId) })
            XCTAssertFalse(allSegmentIds.contains("csp-synth-short-climb"), "Official mode must exclude csp-synth-short-climb")
            XCTAssertFalse(allSegmentIds.contains("csp-synth-alpine-hairpins"), "Official mode must exclude csp-synth-alpine-hairpins")
            XCTAssertEqual(groups.count, 11, "Official mode must expose 11 official worlds")
            XCTAssertEqual(allSegmentIds.count, 21, "Official mode must expose 21 official segments")
            return
        }
        XCTAssertFalse(store.thirdPartyNoticesText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, "Loaded notices text must be non-empty")

        // Verify scene + skin selection persistence by (source, type, id, version, digest) BEFORE ride freeze
        let hairpinsPack = try XCTUnwrap(store.sceneRegistry.packs.first { $0.segmentId == "csp-synth-alpine-hairpins" })
        let shortClimbPack = try XCTUnwrap(store.sceneRegistry.packs.first { $0.segmentId == "csp-synth-short-climb" })
        let demoSlate = try XCTUnwrap(store.themeRegistry.packs.first(where: { $0.source == .demo }))
        let communitySkin = try XCTUnwrap(
            store.themeRegistry.packs.first(where: { $0.packId == "cn.cyclestop.community.amber-teal" })
        )
        XCTAssertTrue(store.selectPack(hairpinsPack.selectionKey))
        XCTAssertTrue(store.selectPack(communitySkin.selectionKey))
        XCTAssertEqual(store.activeScenePack?.selectionKey, hairpinsPack.selectionKey)
        XCTAssertEqual(store.activeSkinPack?.selectionKey, communitySkin.selectionKey)

        // Reload in new store instance and verify both scene & skin selections persist by (source, type, id, version, digest)
        let reloadedStore = OpenPackStore(
            buildMode: mode,
            localPacksRootURL: localSandbox,
            defaults: defaults
        )
        XCTAssertEqual(reloadedStore.activeScenePack?.selectionKey, hairpinsPack.selectionKey)
        XCTAssertEqual(reloadedStore.activeSkinPack?.selectionKey, communitySkin.selectionKey)

        // Verify ride-active selection freeze on an isolated store so normal selection screenshots stay clean
        reloadedStore.setRideSelectionFrozen(true)
        XCTAssertFalse(reloadedStore.selectPack(shortClimbPack.selectionKey), "Switching scene during active ride must be frozen")
        XCTAssertFalse(reloadedStore.selectPack(demoSlate.selectionKey), "Switching skin during active ride must be frozen")
        XCTAssertEqual(reloadedStore.activeScenePack?.selectionKey, hairpinsPack.selectionKey)
        XCTAssertEqual(reloadedStore.activeSkinPack?.selectionKey, communitySkin.selectionKey)
        reloadedStore.setRideSelectionFrozen(false)

        // Verify riderPack config wire transmission on launch AND recovery (and official default omission)
        let riderBinding = store.activeRiderPackRuntimeBinding
        if mode == .demo {
            let binding = try XCTUnwrap(riderBinding, "Demo mode must provide activeRiderPackRuntimeBinding for rider/basic")
            XCTAssertTrue(binding.isViewportAssemblySupported)
            XCTAssertEqual(binding.source, .demo)
            XCTAssertEqual(binding.relativePath, "rider/basic")
            XCTAssertEqual(binding.skeletonVersion, "rider-skel-v1")

            let ctrl = CycleKit3dViewportController()
            ctrl.load(
                worldId: "csp-synth-short-climb",
                qualityTier: 2,
                cameraMode: "chase",
                appearance: .default,
                riderPack: binding,
                holdLoadingCover: true
            )
            let launchCfg = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(ctrl.buildActiveConfigMessageJson().utf8)) as? [String: Any])
            let launchRp = try XCTUnwrap(launchCfg["riderPack"] as? [String: Any])
            XCTAssertEqual(launchRp["id"] as? String, binding.id)
            XCTAssertEqual(launchRp["digest"] as? String, binding.digest)
            XCTAssertEqual(launchRp["path"] as? String, "rider/basic")
            XCTAssertEqual(launchRp["skeletonVersion"] as? String, binding.skeletonVersion)
            XCTAssertEqual(launchRp["skeletonTier"] as? String, binding.skeletonTier)

            // Verify recovery preserves exact riderPack binding
            ctrl.updateQualityTier(1)
            let recoveryCfg = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(ctrl.buildActiveConfigMessageJson().utf8)) as? [String: Any])
            let recoveryRp = try XCTUnwrap(recoveryCfg["riderPack"] as? [String: Any])
            XCTAssertEqual(recoveryRp["digest"] as? String, binding.digest)
            ctrl.teardown()
        } else {
            XCTAssertNil(riderBinding, "Official default must omit riderPack override to keep official models unchanged")
        }

        // Capture real simulator UI screenshots when in demo mode (or when CYCLESTOP_M1B_CAPTURE_DIR is set)
        guard mode == .demo || captureDir != nil else { return }

        let slatePalette = {
            _ = store.selectPack(demoSlate.selectionKey)
            return store.resolvedPalette(isDark: false)
        }()

        // 1. Scene Gallery Cards + Attribution (allow initial iPad landscape transition to settle)
        try? await Task.sleep(for: .milliseconds(450))
        let galleryScreen = SegmentsScreen(
            sceneGroups: groups,
            earnedSceneIds: [],
            localRecords: [],
            effectiveFtpWatts: 250,
            isAuthenticated: false,
            trainerConnected: true,
            hrConnected: true,
            isFakeTrainerActive: false,
            todaySnapshot: nil,
            focusedSceneId: nil,
            onConsumeFocusedScene: {},
            onOpenMedalsWall: {},
            onLaunchSegment: { _, _ in },
            onOpenPulseSheet: {},
            onOpenDevicesSheet: {},
            onDetailOverlayChanged: { _ in }
        )
        let w1 = renderHostedView(
            galleryScreen,
            palette: slatePalette,
            size: CGSize(width: 1180, height: 820),
            captureFilename: "01-demo-scenes-gallery-attribution.png"
        )
        w1.isHidden = true; w1.rootViewController = nil

        // Verify P2-2 updated DEMO label and P2-3 dynamic 20-bone rider + neutral demo garage naming
        let demoHudPack = try XCTUnwrap(store.hudRegistry.packs.first(where: { $0.relativePath == "hud/minimal" }))
        let demoHudLabels = demoHudPack.hudEntry?.widgets.filter { $0.kind == "label" }.compactMap(\.text) ?? []
        XCTAssertTrue(demoHudLabels.contains("DEMO"), "Demo HUD label must be updated to concise DEMO")
        let demoRiderPack = try XCTUnwrap(store.riderRegistry.packs.first(where: { $0.relativePath == "rider/basic" }))
        XCTAssertEqual(demoRiderPack.riderEntry?.bones.count, 20, "Demo rider pack must dynamically report 20 bones")
        let forbiddenDemoNames = ["流云极白", "曜石电光青", "破风", "轻羽", "6-DC"]
        for label in RiderGarageCatalogSpec.kits(for: .demo).map(\.label) + RiderGarageCatalogSpec.bikes(for: .demo).map(\.label) {
            for bad in forbiddenDemoNames {
                XCTAssertFalse(label.contains(bad), "Demo garage must not contain official/internal name \(bad): \(label)")
            }
        }
        XCTAssertEqual(RiderGarageCatalogSpec.bike(for: "aero-ssr-lite", buildMode: .official).label, "CycleStop 破风")

        // 2. Scene L2 Detail — Collapsed Attribution (First screen must show full bottom bar + Launch CTA inside 1180x820)
        let detailSceneId = groups.first?.sceneId ?? "csp-synth-short-climb"
        var detailBarCollapsed: CGRect = .zero
        var detailContainerCollapsed: CGRect = .zero
        let detailScreen = SegmentsScreen(
            sceneGroups: groups,
            earnedSceneIds: [],
            localRecords: [],
            effectiveFtpWatts: 250,
            isAuthenticated: false,
            trainerConnected: true,
            hrConnected: true,
            isFakeTrainerActive: false,
            todaySnapshot: nil,
            focusedSceneId: detailSceneId,
            onConsumeFocusedScene: {},
            onOpenMedalsWall: {},
            onLaunchSegment: { _, _ in },
            onOpenPulseSheet: {},
            onOpenDevicesSheet: {},
            onDetailOverlayChanged: { _ in },
            initialAttributionExpanded: false,
            onMeasuredDetailLaunchBar: { bar, container in
                if bar.height > 0 { detailBarCollapsed = bar }
                if container.height > 0 { detailContainerCollapsed = container }
            }
        )
        let w2 = renderHostedView(
            detailScreen,
            palette: slatePalette,
            size: CGSize(width: 1180, height: 820),
            captureFilename: "02-demo-scene-detail-attribution.png"
        )
        if detailBarCollapsed.height > 0 && detailContainerCollapsed.height > 0 {
            XCTAssertLessThanOrEqual(
                detailBarCollapsed.maxY,
                detailContainerCollapsed.maxY + 1.0,
                "P1-1: L2 detail bottom bar & launch CTA must stay completely inside 1180x820 when attribution is collapsed (bar.maxY=\(detailBarCollapsed.maxY), container.maxY=\(detailContainerCollapsed.maxY))"
            )
        }
        w2.isHidden = true; w2.rootViewController = nil

        // 2b. Scene L2 Detail — Expanded Attribution (Full author/rights/links/contributionNote viewable without clipping bottom bar)
        var detailBarExpanded: CGRect = .zero
        var detailContainerExpanded: CGRect = .zero
        let detailScreenExpanded = SegmentsScreen(
            sceneGroups: groups,
            earnedSceneIds: [],
            localRecords: [],
            effectiveFtpWatts: 250,
            isAuthenticated: false,
            trainerConnected: true,
            hrConnected: true,
            isFakeTrainerActive: false,
            todaySnapshot: nil,
            focusedSceneId: detailSceneId,
            onConsumeFocusedScene: {},
            onOpenMedalsWall: {},
            onLaunchSegment: { _, _ in },
            onOpenPulseSheet: {},
            onOpenDevicesSheet: {},
            onDetailOverlayChanged: { _ in },
            initialAttributionExpanded: true,
            onMeasuredDetailLaunchBar: { bar, container in
                if bar.height > 0 { detailBarExpanded = bar }
                if container.height > 0 { detailContainerExpanded = container }
            }
        )
        let w2b = renderHostedView(
            detailScreenExpanded,
            palette: slatePalette,
            size: CGSize(width: 1180, height: 820),
            captureFilename: "02b-demo-scene-detail-attribution-expanded.png"
        )
        if detailBarExpanded.height > 0 && detailContainerExpanded.height > 0 {
            XCTAssertLessThanOrEqual(
                detailBarExpanded.maxY,
                detailContainerExpanded.maxY + 1.0,
                "P1-1: L2 detail bottom bar & launch CTA must stay completely inside 1180x820 even when attribution is expanded (bar.maxY=\(detailBarExpanded.maxY), container.maxY=\(detailContainerExpanded.maxY))"
            )
        }
        w2b.isHidden = true; w2b.rootViewController = nil

        // 3. Rider Garage with RiderRegistry Pack Attribution
        let riderGarage = RiderGarageSheet(
            currentAppearance: .default,
            openPackStore: store,
            onSave: { _ in },
            onDismiss: {}
        )
        let w3 = renderHostedView(
            riderGarage,
            palette: slatePalette,
            size: CGSize(width: 1180, height: 820),
            captureFilename: "03-demo-rider-garage-attribution.png"
        )
        w3.isHidden = true; w3.rootViewController = nil

        // 4. Skin Selection & Live Creative Theme Effect (Amber Teal Community Skin Active!)
        XCTAssertTrue(store.selectPack(communitySkin.selectionKey))
        let creativePalette = store.resolvedPalette(isDark: false)
        let skinSheet = OpenPackManagerSheet(
            openPackStore: store,
            isDarkTheme: false,
            initialDomain: .skin,
            onOpenAbout: {},
            onDismiss: {}
        )
        let w4 = renderHostedView(
            skinSheet,
            palette: creativePalette,
            size: CGSize(width: 1180, height: 820),
            captureFilename: "04-demo-skin-theme-effect-attribution.png"
        )
        w4.isHidden = true; w4.rootViewController = nil

        // 5. HUD Selection Card, Attribution & Live Mini Preview
        _ = store.selectPack(demoSlate.selectionKey)
        let hudSheet = OpenPackManagerSheet(
            openPackStore: store,
            isDarkTheme: false,
            initialDomain: .hud,
            onOpenAbout: {},
            onDismiss: {}
        )
        let w5 = renderHostedView(
            hudSheet,
            palette: slatePalette,
            size: CGSize(width: 1180, height: 820),
            captureFilename: "05-demo-hud-selection-preview-attribution.png"
        )
        w5.isHidden = true; w5.rootViewController = nil

        // 6. Standalone About / Acknowledgements + Expanded Readable THIRD_PARTY_NOTICES
        let aboutSheet = AboutAcknowledgementsSheet(
            openPackStore: store,
            initialShowThirdPartyNotices: true,
            onDismiss: {}
        )
        let w6 = renderHostedView(
            aboutSheet,
            palette: slatePalette,
            size: CGSize(width: 1180, height: 820),
            captureFilename: "06-demo-about-acknowledgements-notices.png"
        )
        w6.isHidden = true; w6.rootViewController = nil

        // 7-9. Active Ride Cockpit with Declarative HUD + Safety Bottom Dock + 3-Tier A2+A1 Settings Drawer + FPS Pill
        let demoRoute = try XCTUnwrap(groups.first?.defaultSegment)
        let demoWorkouts = await OfflineCatalogRepository.shared.loadAllWorkouts(forceReload: true)
        let demoWorkout = try XCTUnwrap(demoWorkouts.first)
        let activeHud = try XCTUnwrap(store.activeHudPack)
        let prefs = CycleKitPreferencesStore(defaults: defaults)
        var gfx = prefs.graphics
        gfx.showFps = true
        prefs.graphics = gfx
        prefs.graphicsRuntime = GraphicsRuntimeSnapshot(
            sessionActive: true,
            snapshotType: .live,
            sampledAt: "2026-12-28T08:00:00Z",
            resolvedAutoPreset: .standard,
            requestedEngine: .auto,
            effectiveEngine: "webgpu",
            engineFallbackTriggered: false,
            engineCapabilities: .full,
            targetBufferWidth: 1544,
            targetBufferHeight: 1072,
            actualBufferWidth: 1544,
            actualBufferHeight: 1072,
            effectiveFpsCap: 60,
            measuredFps: 59.4,
            p95FrameMs: 16,
            longFrameCountOver100ms: 0,
            restrictionReasons: [],
            dynamicScaleActive: false
        )

        let segmentRideCfg = ActiveRideSessionConfig(
            title: demoRoute.title,
            isSegmentSim: true,
            workout: nil,
            route: demoRoute,
            sceneId: demoRoute.segmentId,
            sceneName: demoRoute.title,
            worldId: CycleKit3dProtocolBuilder.canonicalWorldId(for: demoRoute.segmentId),
            ftpWatts: 250,
            intensityPercent: 100,
            trainerDifficultyPercent: 100,
            initialControlMode: "sim",
            isSquad: false,
            squadRoomCode: "",
            squadMembers: [],
            squadPacers: [],
            riderWeightKg: 70.0
        )
        let workoutRideCfg = ActiveRideSessionConfig(
            title: demoWorkout.title,
            isSegmentSim: false,
            workout: demoWorkout,
            route: nil,
            sceneId: demoRoute.segmentId,
            sceneName: demoRoute.title,
            worldId: CycleKit3dProtocolBuilder.canonicalWorldId(for: demoRoute.segmentId),
            ftpWatts: 250,
            intensityPercent: 100,
            trainerDifficultyPercent: 100,
            initialControlMode: "erg",
            isSquad: false,
            squadRoomCode: "",
            squadMembers: [],
            squadPacers: [],
            riderWeightKg: 70.0
        )

        let tiers: [(name: String, size: CGSize, config: ActiveRideSessionConfig, file: String)] = [
            ("tier2_11inch_segment", CGSize(width: 1180, height: 820), segmentRideCfg, "07-demo-cockpit-hud-11inch-drawer-tier2.png"),
            ("tier1_13inch_course", CGSize(width: 1376, height: 1032), workoutRideCfg, "08-demo-cockpit-hud-13inch-drawer-tier1.png"),
            ("tier3_splitview_course", CGSize(width: 900, height: 620), workoutRideCfg, "09-demo-cockpit-hud-splitview-tier3.png")
        ]

        for tier in tiers {
            let hub = CycleKitTelemetryHub()
            hub.resetForNewRide()
            hub.setRideActive(true)
            hub.ingestFromRuntime(
                ParsedTelemetryDelta(
                    seq: 88,
                    powerW: 236,
                    cadenceRpm: 89,
                    heartRateBpm: 156,
                    speedMps: 7.4,
                    gradePct: tier.config.isSegmentSim ? 5.8 : 0.0,
                    distanceM: 640.0,
                    routeSMeters: 640.0,
                    elapsedS: 194.0,
                    powerIsFresh: true,
                    cadenceIsFresh: true,
                    hrIsFresh: true
                )
            )
            var measuredGauge: CGRect?
            var measuredDrawer: CGRect?
            let cockpit = RideCockpitScreen(
                config: tier.config,
                telemetryHub: hub,
                preferences: prefs,
                riderAppearance: .default,
                trainerConnected: true,
                trainerName: "CycleStop Sim Trainer",
                hrConnected: true,
                hrName: "CycleStop HR",
                simSupported: true,
                activeHudPack: activeHud,
                activeRiderPackBinding: store.activeRiderPackRuntimeBinding,
                initialSettingsOpen: true,
                initialHoldLoadingCover: false,
                onMeasuredCoexistenceFrames: { g, d in
                    if let g { measuredGauge = g }
                    if let d { measuredDrawer = d }
                },
                onSetMode: { _ in },
                onSetIntensityPercent: { _ in },
                onSetTrainerDifficulty: { _ in },
                onSkipStep: {},
                onEnterSegment: {},
                onReleaseGraceful: { true },
                onPauseRide: {},
                onResumeRide: {},
                onLeaveSquad: {},
                onFinishRide: { _ in }
            )
            let w = renderHostedView(
                cockpit,
                palette: slatePalette,
                size: tier.size,
                settleIterations: 15,
                settleInterval: 0.12,
                captureFilename: tier.file
            )
            XCTAssertNotNil(measuredGauge, "\(tier.name): DualRingGauge must stay mounted")
            XCTAssertNotNil(measuredDrawer, "\(tier.name): InRideSettingsDrawer must stay visible")
            if let g = measuredGauge, let d = measuredDrawer {
                let inter = g.intersection(d)
                let area = inter.isNull ? 0 : (inter.width * inter.height)
                XCTAssertEqual(area, 0, accuracy: 0.01, "\(tier.name): Drawer must NOT overlap DualRingGauge")
            }
            w.isHidden = true; w.rootViewController = nil
        }

        // 10. HUD Disconnected / Stale / Zero-Value State Verification & Screenshot
        let rideCfg = segmentRideCfg
        let disconnectedHub = CycleKitTelemetryHub()
        disconnectedHub.resetForNewRide()
        disconnectedHub.setRideActive(true)
        disconnectedHub.ingestFromRuntime(
            ParsedTelemetryDelta(
                seq: 120,
                powerW: 0,
                cadenceRpm: 0,
                heartRateBpm: 0,
                speedMps: 0.0,
                gradePct: 0.0,
                distanceM: 640.0,
                routeSMeters: 640.0,
                elapsedS: 215.0,
                powerIsFresh: false,
                cadenceIsFresh: false,
                hrIsFresh: false
            )
        )
        let disconnectedSnapshot = HudTelemetryProjector.buildSnapshot(
            delta: disconnectedHub.latestDelta,
            sampleTimestampMs: 2_000,
            localElapsedSec: 215,
            totalDurationSec: 600,
            segmentTotalMeters: demoRoute.distanceMeters,
            trainerConnected: false,
            hrConnected: false,
            isSegmentSim: true
        )
        XCTAssertEqual(disconnectedSnapshot.powerW, .disconnected)
        XCTAssertEqual(disconnectedSnapshot.heartRateBpm, .disconnected)
        XCTAssertEqual(disconnectedSnapshot.formattedDisplayValue(forField: "powerW"), "--")
        XCTAssertEqual(disconnectedSnapshot.formattedDisplayValue(forField: "elapsedSec"), "03:35")

        let disconnectedCockpit = RideCockpitScreen(
            config: rideCfg,
            telemetryHub: disconnectedHub,
            preferences: prefs,
            riderAppearance: .default,
            trainerConnected: false,
            trainerName: nil,
            hrConnected: false,
            hrName: nil,
            simSupported: true,
            activeHudPack: activeHud,
            activeRiderPackBinding: store.activeRiderPackRuntimeBinding,
            initialPausedOverlay: true,
            initialSettingsOpen: false,
            initialHoldLoadingCover: false,
            onSetMode: { _ in },
            onSetIntensityPercent: { _ in },
            onSetTrainerDifficulty: { _ in },
            onSkipStep: {},
            onEnterSegment: {},
            onReleaseGraceful: { true },
            onPauseRide: {},
            onResumeRide: {},
            onLeaveSquad: {},
            onFinishRide: { _ in }
        )
        let w10 = renderHostedView(
            disconnectedCockpit,
            palette: slatePalette,
            size: CGSize(width: 1180, height: 820),
            settleIterations: 18,
            settleInterval: 0.15,
            captureFilename: "10-demo-cockpit-hud-disconnected-paused.png"
        )
        w10.isHidden = true; w10.rootViewController = nil
    }

    func testAuditRemediationsReloadFreezeOfficialDefaultsLocalIsolationAndFourPackLaunch() async throws {
        let suiteName = "cn.cyclestop.test.audit.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let tempRoot = FileManager.default.temporaryDirectory
            .appendingPathComponent("cyclestop-audit-remediation-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: tempRoot, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempRoot) }

        let localSandbox = tempRoot.appendingPathComponent("local-sandbox", isDirectory: true)
        try installLocalCommunityCreativeSkin(into: localSandbox)
        try installLocalUnsupportedRiderPack(into: localSandbox)
        try installLocalSameIdScenePack(into: localSandbox)

        // 1. Official mode default protection: NEVER auto-selects demo skin, HUD, or rider
        let officialSuite = "cn.cyclestop.test.official-defaults.\(UUID().uuidString)"
        let officialDefaults = UserDefaults(suiteName: officialSuite)!
        defer { officialDefaults.removePersistentDomain(forName: officialSuite) }

        let officialStore = OpenPackStore(
            buildMode: .official,
            localPacksRootURL: localSandbox,
            defaults: officialDefaults
        )
        let hasBundledOfficialSkins = officialStore.themeRegistry.packs.contains(where: { $0.source == .official })
        let hasBundledOfficialHuds = officialStore.hudRegistry.packs.contains(where: { $0.source == .official })
        if hasBundledOfficialSkins {
            XCTAssertEqual(officialStore.activeSkinPack?.source, .official, "Official bundle must default to an official skin (never demo)")
        } else {
            XCTAssertNil(officialStore.activeSkinPack, "Official mode without official skins must NOT auto-select demo skin")
        }
        if hasBundledOfficialHuds {
            XCTAssertEqual(officialStore.activeHudPack?.source, .official, "Official bundle must default to an official HUD (never demo)")
        } else {
            XCTAssertNil(officialStore.activeHudPack, "Official mode without official HUDs must NOT auto-select demo HUD")
        }
        XCTAssertNil(officialStore.activeRiderPack, "Official mode must NOT auto-select demo rider")
        XCTAssertNil(officialStore.activeRiderPackRuntimeBinding, "Official default must emit nil riderPack binding")
        if (Bundle.main.infoDictionary?["UIAppFonts"] as? [String])?.isEmpty == false {
            XCTAssertFalse(CSFont.isUsingSystemFontsOnly, "Official mode default must preserve bundled Inter/Noto fonts")
        }

        // Unsupported local rider pack is visible for attribution, but selection is honestly refused
        let localRider = try XCTUnwrap(officialStore.riderRegistry.packs.first(where: { $0.source == .local }))
        XCTAssertFalse(officialStore.selectPack(localRider.selectionKey), "Unsupported local rider model must be blocked from selection")
        XCTAssertNil(officialStore.activeRiderPack)
        XCTAssertNil(officialStore.activeRiderPackRuntimeBinding)

        // Explicit selection in official mode works, and clearSelection restores official defaults
        let communitySkin = try XCTUnwrap(officialStore.themeRegistry.packs.first(where: { $0.packId == "cn.cyclestop.community.amber-teal" }))
        XCTAssertTrue(officialStore.selectPack(communitySkin.selectionKey))
        XCTAssertEqual(officialStore.activeSkinPack?.selectionKey, communitySkin.selectionKey)
        XCTAssertTrue(officialStore.clearSelection(for: .skin))
        if hasBundledOfficialSkins {
            XCTAssertEqual(officialStore.activeSkinPack?.source, .official)
        } else {
            XCTAssertNil(officialStore.activeSkinPack)
        }

        // 2. OpenPackStore.reload() MUST be refused while riding (isSelectionFrozenForRide == true)
        let bundledOpenPacks = Bundle.main.resourceURL?.appendingPathComponent("open-packs", isDirectory: true)
        let demoStore = OpenPackStore(
            buildMode: .demo,
            openPacksRootURL: bundledOpenPacks,
            localPacksRootURL: localSandbox,
            defaults: defaults
        )
        let beforeSceneKey = demoStore.activeScenePack?.selectionKey
        demoStore.setRideSelectionFrozen(true)
        XCTAssertFalse(demoStore.reload(), "OpenPackStore.reload() must be refused during an active ride")
        XCTAssertEqual(demoStore.activeScenePack?.selectionKey, beforeSceneKey)
        demoStore.setRideSelectionFrozen(false)
        XCTAssertTrue(demoStore.reload(), "OpenPackStore.reload() must succeed after ride ends")

        // 3. OfflineCatalogRepository.loadOpenPackRoutes & end-to-end launch isolation:
        //    (a) Local scene pack sharing segmentId `csp-synth-short-climb` MUST NOT borrow bundled open-packs/segments JSON,
        //        MUST remain previewable with attribution without shadowing built-in demo scenes,
        //        AND MUST be blocked at pre-launch AND engine launch/recovery without borrowing bundled 1500m v2 data.
        let localScenePack = try XCTUnwrap(
            OpenAssetPackLoader.loadLocalSandboxPacks(localPacksRootURL: localSandbox).packs.first(where: { $0.type == .scene })
        )
        let localRoutes = await OfflineCatalogRepository.shared.loadOpenPackRoutes(
            openPacksRootURL: bundledOpenPacks,
            scenePacks: [localScenePack]
        )
        let localRoute = try XCTUnwrap(localRoutes.first)
        XCTAssertEqual(localRoute.packSource, .local)
        XCTAssertEqual(localRoute.distanceMeters, 2200.0, accuracy: 1.0, "Local scene pack must use its own 2200m scene.json, NEVER borrowed 1500m bundled segment")

        let localLaunchReadiness = demoStore.validateRideLaunchReadiness(targetRoute: localRoute, isSegmentSim: true)
        XCTAssertFalse(localLaunchReadiness.canStartRide, "Local scene without independent v2 segment must be blocked before launch")
        XCTAssertTrue(localLaunchReadiness.blockingDiagnostics.contains { $0.code == "LOCAL_SCENE_V2_SEGMENT_UNAVAILABLE" })

        // Verify engine resolveCreateParams (used by BOTH initial launch and retryActiveRideEngineStart recovery)
        // refuses local same-ID and distinct-ID routes WITHOUT touching bundled open-packs or official segments
        for localSegId in ["csp-synth-short-climb", "cn-hz-longjing2", "local-distinct-climb"] {
            var bundledLookupHit = false
            let blockedRes = RideSessionCommandBuilder.resolveCreateParams(
                isSegmentSim: true,
                workout: nil,
                workoutId: nil,
                segmentId: localSegId,
                routePackSource: .local,
                title: "Local Scene",
                ftpWatts: 250,
                intensityPercent: 100,
                trainerDifficultyPercent: 100,
                controlMode: "sim",
                riderWeightKg: 70,
                loadBundledJson: { subpath in
                    bundledLookupHit = true
                    guard let res = Bundle.main.resourceURL else { return nil }
                    let url = res.appendingPathComponent(subpath)
                    guard let data = try? Data(contentsOf: url) else { return nil }
                    return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
                },
                loadManifestWorkoutFiles: { [] },
                loadOfficialCacheData: { nil }
            )
            XCTAssertFalse(blockedRes.ok, "Engine launch/recovery must refuse local scene \(localSegId)")
            XCTAssertEqual(blockedRes.errorCode, "LOCAL_SCENE_V2_SEGMENT_UNAVAILABLE")
            XCTAssertFalse(bundledLookupHit, "Local scene launch must NEVER look up bundled v2 segment for \(localSegId)")
        }

        // Verify same-ID local scene coexists with built-in demo scenes in loadSceneGroups without shadowing
        let hasBundledDemoScenes = demoStore.sceneRegistry.packs.contains { $0.source == .demo }
        if hasBundledDemoScenes, let src = bundledOpenPacks, FileManager.default.fileExists(atPath: src.path) {
            let combinedGroups = await OfflineCatalogRepository.shared.loadSceneGroups(
                buildMode: .demo,
                openPacksRootURL: src,
                scenePacks: demoStore.sceneRegistry.packs,
                forceReload: true
            )
            XCTAssertEqual(combinedGroups.count, 3, "2 built-in demo scenes + 1 same-ID local scene must coexist without shadowing")
            XCTAssertEqual(Set(combinedGroups.map(\.sceneId)).count, 3)
            let demoShortGroup = try XCTUnwrap(combinedGroups.first(where: { $0.sceneId == "csp-synth-short-climb" && $0.packSource == .demo }))
            XCTAssertEqual(demoShortGroup.defaultSegment.distanceMeters, 1500.0, accuracy: 1.0)
            let localPreviewGroup = try XCTUnwrap(combinedGroups.first(where: { $0.packSource == .local }))
            XCTAssertEqual(localPreviewGroup.defaultSegment.distanceMeters, 2200.0, accuracy: 1.0)
            XCTAssertNotNil(localPreviewGroup.attribution)
        } else {
            XCTAssertEqual(
                PackBuildMode.parse(Bundle.main.infoDictionary?["CycleStopPackMode"] as? String),
                .official,
                "Only official mode may omit bundled synthetic demo scenes"
            )
            XCTAssertEqual(demoStore.sceneRegistry.packs.filter { $0.source == .demo }.count, 0)
        }

        //    (b) Demo scene pack with missing generated segments/<id>.json MUST NOT silently downgrade
        let brokenOpenPacks = tempRoot.appendingPathComponent("broken-open-packs", isDirectory: true)
        if hasBundledDemoScenes, let src = bundledOpenPacks, FileManager.default.fileExists(atPath: src.path) {
            try FileManager.default.copyItem(at: src, to: brokenOpenPacks)
            let shortSegURL = brokenOpenPacks.appendingPathComponent("segments/csp-synth-short-climb.json")
            try? FileManager.default.removeItem(at: shortSegURL)
            let loadedBroken = OpenAssetPackLoader.loadBundledOpenPacks(openPacksRootURL: brokenOpenPacks)
            let demoScenes = loadedBroken.packs.filter { $0.type == .scene }
            let routesWhenMissing = await OfflineCatalogRepository.shared.loadOpenPackRoutes(
                openPacksRootURL: brokenOpenPacks,
                scenePacks: demoScenes
            )
            XCTAssertFalse(
                routesWhenMissing.contains { $0.segmentId == "csp-synth-short-climb" },
                "Demo scene with missing generated segment JSON must NOT silently downgrade"
            )
            let groupsWhenMissing = await OfflineCatalogRepository.shared.loadSceneGroups(
                buildMode: .demo,
                openPacksRootURL: brokenOpenPacks,
                scenePacks: demoScenes,
                forceReload: true
            )
            XCTAssertFalse(
                groupsWhenMissing.contains { $0.sceneId == "csp-synth-short-climb" },
                "Scene groups must NOT silently synthesize a demo route when generated segment JSON is missing"
            )

            // 4. Real launch path verification for both short-climb & hairpins (sceneId, 3D config, Rust create params)
            let groups = await OfflineCatalogRepository.shared.loadSceneGroups(
                buildMode: .demo,
                openPacksRootURL: src,
                scenePacks: demoStore.sceneRegistry.packs,
                forceReload: true
            )
            for segId in ["csp-synth-short-climb", "csp-synth-alpine-hairpins"] {
                let group = try XCTUnwrap(groups.first(where: { $0.sceneId == segId }), "Missing demo scene group \(segId)")
                XCTAssertEqual(group.defaultSegment.segmentId, segId)
                XCTAssertTrue(
                    demoStore.validateRideLaunchReadiness(targetRoute: group.defaultSegment, isSegmentSim: true).canStartRide,
                    "\(segId) must pass launch safety readiness"
                )
                XCTAssertEqual(CycleKit3dProtocolBuilder.canonicalWorldId(for: group.sceneId), segId)

                let resolution = RideSessionCommandBuilder.resolveCreateParams(
                    isSegmentSim: true,
                    workout: nil,
                    workoutId: nil,
                    segmentId: group.defaultSegment.segmentId,
                    routePackSource: group.defaultSegment.packSource ?? .demo,
                    title: group.fullName,
                    ftpWatts: 250,
                    intensityPercent: 100,
                    trainerDifficultyPercent: 100,
                    controlMode: "sim",
                    riderWeightKg: 70,
                    loadBundledJson: { subpath in
                        guard let res = Bundle.main.resourceURL else { return nil }
                        let url = res.appendingPathComponent(subpath)
                        guard let data = try? Data(contentsOf: url) else { return nil }
                        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
                    },
                    loadManifestWorkoutFiles: { [] },
                    loadOfficialCacheData: { nil }
                )
                XCTAssertTrue(resolution.ok, "\(segId) must resolve real open-packs/segments/\(segId).json for Rust engine")
                XCTAssertEqual(resolution.launchKind, "segment")

                let ctrl = CycleKit3dViewportController()
                ctrl.load(
                    worldId: group.sceneId,
                    qualityTier: 2,
                    cameraMode: "chase",
                    appearance: .default,
                    riderPack: demoStore.activeRiderPackRuntimeBinding,
                    holdLoadingCover: true
                )
                let cfgObj = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(ctrl.buildActiveConfigMessageJson().utf8)) as? [String: Any])
                XCTAssertEqual(cfgObj["worldId"] as? String, segId)
                XCTAssertNotNil(cfgObj["riderPack"])
                ctrl.teardown()
            }

            // 5. Four-pack mode (delete scene/hairpins independently): short-climb stays valid, stale hairpins blocked
            let fourPackRoot = tempRoot.appendingPathComponent("four-pack-open-packs", isDirectory: true)
            try FileManager.default.copyItem(at: src, to: fourPackRoot)
            try FileManager.default.removeItem(at: fourPackRoot.appendingPathComponent("packs/scene/hairpins"))
            let rawIdxData = try Data(contentsOf: fourPackRoot.appendingPathComponent("index.json"))
            var idxObj = try XCTUnwrap(JSONSerialization.jsonObject(with: rawIdxData) as? [String: Any])
            let rawPacks = try XCTUnwrap(idxObj["packs"] as? [[String: Any]])
            idxObj["packs"] = rawPacks.filter { ($0["path"] as? String) != "scene/hairpins" }
            try JSONSerialization.data(withJSONObject: idxObj, options: [.sortedKeys])
                .write(to: fourPackRoot.appendingPathComponent("index.json"))

            let hairpinsRoute = try XCTUnwrap(groups.first(where: { $0.sceneId == "csp-synth-alpine-hairpins" })?.defaultSegment)
            let fourPackSuite = "cn.cyclestop.test.fourpack.\(UUID().uuidString)"
            let fourPackDefaults = UserDefaults(suiteName: fourPackSuite)!
            defer { fourPackDefaults.removePersistentDomain(forName: fourPackSuite) }

            let fourPackStore = OpenPackStore(
                buildMode: .demo,
                openPacksRootURL: fourPackRoot,
                localPacksRootURL: tempRoot.appendingPathComponent("empty-local", isDirectory: true),
                defaults: fourPackDefaults
            )
            XCTAssertEqual(fourPackStore.allValidatedPacks.count, 4, "Deleting hairpins must leave 4 valid packs")
            XCTAssertEqual(fourPackStore.sceneRegistry.activePack?.segmentId, "csp-synth-short-climb")
            let staleHairpinsReadiness = fourPackStore.validateRideLaunchReadiness(
                targetRoute: hairpinsRoute,
                isSegmentSim: true
            )
            XCTAssertFalse(staleHairpinsReadiness.canStartRide, "Stale hairpins route must be blocked after hairpins deletion")
            XCTAssertTrue(staleHairpinsReadiness.blockingDiagnostics.contains { $0.code == "SAFETY_ROUTE_NOT_IN_REGISTRY" })
        }
    }

    private func installLocalUnsupportedRiderPack(into localRoot: URL) throws {
        let packDir = localRoot.appendingPathComponent("rider/cn.cyclestop.community.local-rider/1.0.0", isDirectory: true)
        try FileManager.default.createDirectory(at: packDir, withIntermediateDirectories: true)
        let boneSpecs: [(String, Int)] = [
            ("pelvis", -1), ("spine", 0), ("head", 1),
            ("leftArm", 1), ("leftHand", 3), ("rightArm", 1), ("rightHand", 5),
            ("leftLeg", 0), ("leftFoot", 7), ("rightLeg", 0), ("rightFoot", 9)
        ]
        let bones: [[String: Any]] = boneSpecs.map { id, parent in
            [
                "id": id,
                "parentIndex": parent,
                "localPositionM": [0.0, 0.2, 0.0],
                "localRotationQuat": [0.0, 0.0, 0.0, 1.0],
                "maxInfluenceWeight": 1.0
            ]
        }
        let riderObj: [String: Any] = [
            "schemaVersion": "0.1.0",
            "units": ["lengthUnit": "meter", "upAxis": "Y", "forwardAxis": "+Z"],
            "skeletonVersion": "rider-skel-v1",
            "skeletonTier": "standard",
            "restPose": "neutral-seated",
            "bones": bones,
            "bodyProfiles": [["id": "neutral-adult", "heightRangeM": [1.55, 1.95], "shoulderWidthRangeM": [0.36, 0.52]]],
            "frameAnchors": [
                "saddle": [0.0, 0.96, -0.18],
                "stem": [0.0, 0.92, 0.42],
                "frontAxle": [0.0, 0.34, 0.58],
                "rearAxle": [0.0, 0.34, -0.44],
                "crank": [0.0, 0.28, 0.0],
                "leftPedal": [-0.14, 0.14, 0.08],
                "rightPedal": [0.14, 0.42, -0.08],
                "visualWheelRadiusM": 0.34,
                "drivetrainOwnedByHost": true
            ],
            "meshes": [["id": "rider-body", "meshPath": "rider.json", "slot": "body", "triangles": 24, "drawCalls": 2]],
            "slots": [["slot": "body", "anchor": "pelvis", "compatibleBodyProfiles": ["neutral-adult"], "allowColorTint": true]],
            "concurrency": ["sixRiderSupported": true, "lodCount": 1, "allowHostNonSelfDowngrade": true],
            "budget": ["singleRiderDrawCalls": 2, "boneCount": 11, "maxTextureEdgePx": 64]
        ]
        let riderData = try JSONSerialization.data(withJSONObject: riderObj, options: [.sortedKeys, .withoutEscapingSlashes])
        try riderData.write(to: packDir.appendingPathComponent("rider.json"))
        let manifestObj: [String: Any] = [
            "schemaVersion": "0.1.0",
            "type": "rider",
            "id": "cn.cyclestop.community.local-rider",
            "version": "1.0.0",
            "engineApi": ">=1.0.0 <2.0.0",
            "name": ["zh-CN": "本地实验车手（未支持 3D 装配）", "en": "Local Experimental Rider"],
            "entry": "rider.json",
            "targetZone": "community",
            "capabilities": ["rider.render.v1", "rider.avatar.v1"],
            "license": "CC-BY-4.0",
            "author": ["name": "Local Rider Lab", "role": "creator"],
            "contributors": [],
            "files": [[
                "path": "rider.json",
                "mediaType": "application/json",
                "bytes": riderData.count,
                "sha256": OpenAssetPackLoader.sha256Hex(riderData),
                "rights": "original"
            ]],
            "rights": [[
                "id": "original",
                "source": "original",
                "holder": "Local Rider Lab",
                "license": "CC-BY-4.0",
                "redistributionScope": "community-distribution"
            ]]
        ]
        let manifestData = try JSONSerialization.data(withJSONObject: manifestObj, options: [.sortedKeys, .withoutEscapingSlashes])
        try manifestData.write(to: packDir.appendingPathComponent("manifest.json"))
    }

    private func installLocalSameIdScenePack(into localRoot: URL) throws {
        let packDir = localRoot.appendingPathComponent("scene/cn.cyclestop.community.same-id-climb/1.0.0", isDirectory: true)
        try FileManager.default.createDirectory(at: packDir, withIntermediateDirectories: true)
        let sceneObj: [String: Any] = [
            "schemaVersion": "0.1.0",
            "coordinateSystem": [
                "mode": "local-relative",
                "handedness": "right-handed",
                "upAxis": "Y",
                "originZeroed": true,
                "distanceUnit": "mm",
                "elevationUnit": "mm",
                "headingUnit": "urad",
                "gradeUnit": "bps"
            ],
            "geoCompliance": [
                "relativeCoordinatesOnly": true,
                "containsNoBordersOrAdminDivisions": true,
                "containsNoSensitiveLocations": true,
                "containsNoUnredactedAerialImagery": true,
                "fitPositionlessOutput": true
            ],
            "world": [
                "id": "community-same-id-world",
                "name": ["zh-CN": "本地同名赛段测试", "en": "Local Same-ID Climb"],
                "boundsMeters": ["width": 1200.0, "length": 2400.0, "height": 260.0],
                "defaultWeatherId": "clear-morning",
                "syntheticDemoOnly": true
            ],
            "segments": [[
                "id": "csp-synth-short-climb",
                "name": ["zh-CN": "本地 2.2km 爬坡", "en": "Local 2.2km Climb"],
                "topology": "one-way",
                "startDistanceMm": 0,
                "endDistanceMm": 2_200_000,
                "totalAscentMm": 132_000,
                "maxGradeBps": 700,
                "interpolation": "linear",
                "samples": [
                    ["distanceMm": 0, "elevationMm": 100_000, "headingUrad": 0, "gradeBps": 600],
                    ["distanceMm": 1_100_000, "elevationMm": 166_000, "headingUrad": 0, "gradeBps": 600],
                    ["distanceMm": 2_200_000, "elevationMm": 232_000, "headingUrad": 0, "gradeBps": 600]
                ]
            ]],
            "weatherVariants": [["id": "clear-morning", "preset": "clear-day", "modifiesPhysics": false]]
        ]
        let sceneData = try JSONSerialization.data(withJSONObject: sceneObj, options: [.sortedKeys, .withoutEscapingSlashes])
        try sceneData.write(to: packDir.appendingPathComponent("scene.json"))
        let manifestObj: [String: Any] = [
            "schemaVersion": "0.1.0",
            "type": "scene",
            "id": "cn.cyclestop.community.same-id-climb",
            "version": "1.0.0",
            "engineApi": ">=1.0.0 <2.0.0",
            "name": ["zh-CN": "本地同名赛段测试", "en": "Local Same-ID Climb"],
            "entry": "scene.json",
            "targetZone": "community",
            "capabilities": ["scene.render.v1", "scene.route.v1"],
            "license": "CC-BY-4.0",
            "author": ["name": "Local Scene Lab", "role": "creator"],
            "contributors": [],
            "files": [[
                "path": "scene.json",
                "mediaType": "application/json",
                "bytes": sceneData.count,
                "sha256": OpenAssetPackLoader.sha256Hex(sceneData),
                "rights": "original"
            ]],
            "rights": [[
                "id": "original",
                "source": "original",
                "holder": "Local Scene Lab",
                "license": "CC-BY-4.0",
                "redistributionScope": "community-distribution"
            ]]
        ]
        let manifestData = try JSONSerialization.data(withJSONObject: manifestObj, options: [.sortedKeys, .withoutEscapingSlashes])
        try manifestData.write(to: packDir.appendingPathComponent("manifest.json"))
    }

    func testOfflineGuestZeroNetworkZeroBleAndRigSimAdapterContract() async throws {
        let counter = ObservableNetworkActivityCounter()
        ObservableNetworkActivityCounter.shared.reset()

        // 1. Demo / public default cloud config is strictly offline guest (0 endpoints, 0 outbound calls)
        let demoCloud = CloudRuntimeConfiguration.resolve(buildMode: .demo)
        XCTAssertFalse(demoCloud.isCloudEnabled)
        XCTAssertNil(demoCloud.platformOrigin)
        XCTAssertNil(demoCloud.apiOrigin)

        let offlineAuth = OAuthSessionManager(
            cloudConfig: demoCloud,
            networkCounter: counter
        )
        XCTAssertFalse(offlineAuth.isCloudConfigured)
        XCTAssertFalse(offlineAuth.isAuthenticated)
        await offlineAuth.signIn()
        await offlineAuth.logout()
        XCTAssertEqual(counter.totalCalls, 0, "Offline guest signIn/logout must issue 0 network requests")

        let catalogClient = OfficialCatalogSyncClient(tokenRefresher: offlineAuth.tokenRefresher)
        let syncStatus = await catalogClient.syncOfficialWorkouts(apiOrigin: demoCloud.apiOrigin ?? "")
        XCTAssertEqual(syncStatus, .unauthenticated)
        let todayClient = TodayStatusAndScheduleClient(tokenRefresher: offlineAuth.tokenRefresher)
        let liveSnap = await todayClient.fetchLiveSnapshot(apiOrigin: demoCloud.apiOrigin ?? "", baselineFtpWatts: 250)
        XCTAssertNil(liveSnap)
        XCTAssertEqual(ObservableNetworkActivityCounter.shared.totalCalls, 0, "Offline demo sync/today fetch must issue 0 network requests")

        // 2. Opt-in custom cloud origin preserves standard OAuth 2.1 PKCE S256 contract
        let optInCloud = CloudRuntimeConfiguration.resolve(
            buildMode: .demo,
            customPlatformOrigin: "https://example.invalid",
            customApiOrigin: "https://api.example.invalid"
        )
        XCTAssertTrue(optInCloud.isCloudEnabled)
        XCTAssertEqual(optInCloud.platformOrigin, "https://example.invalid")
        XCTAssertEqual(optInCloud.apiOrigin, "https://api.example.invalid")
        let pkce = try OAuthPkceHelper.beginLogin(
            platformOrigin: optInCloud.platformOrigin!,
            clientId: optInCloud.oauthClientId ?? CycleKitAuthConstants.iosStaticClientId,
            useUniversalLinkRedirect: false,
            resource: optInCloud.oauthResource ?? "https://api.example.invalid/community"
        )
        XCTAssertTrue(pkce.authorizeUrl.hasPrefix("https://example.invalid/oauth/authorize?"))
        XCTAssertTrue(pkce.authorizeUrl.contains("code_challenge_method=S256"))

        // 3. RigSim adapter bridge never instantiates CoreBluetooth and preserves host safety limits (-10..+20%)
        let rigsimBridge = CycleKitMobileRuntimeBridge(adapterMode: .rigsim)
        XCTAssertEqual(rigsimBridge.adapterMode, .rigsim)
        XCTAssertFalse(rigsimBridge.realCoreBluetoothInstantiated, "rigsim mode MUST NEVER instantiate CoreBluetoothTransport / CBCentralManager")
        XCTAssertEqual(rigsimBridge.sentinelBleIoCallCount, 0)

        // Real BLE mode strictly refuses rigsim commands & fault injection
        let bleBridge = CycleKitMobileRuntimeBridge(adapterMode: .ble)
        let autoRes = await bleBridge.rigsimAutoConnectAsync(includeHr: true)
        XCTAssertFalse(autoRes.ok)
        XCTAssertEqual(autoRes.errorCode, "RIGSIM_NOT_ACTIVE")
        let faultRes = await bleBridge.rigsimInjectFaultForTestingAsync(paramsJson: #"{"disconnect":true}"#)
        XCTAssertFalse(faultRes.ok)
        XCTAssertEqual(faultRes.errorCode, "RIGSIM_NOT_ACTIVE")
    }

    /// Real Simulator Host + UniFFI + Rust `rigsim-core` end-to-end integration test:
    /// exercises actual compiled `CycleKitMobileSession` (`CycleKitMobileFFI.xcframework`) with
    /// zero account, zero outbound network calls, zero physical BLE / sentinel callbacks,
    /// one-tap `rigsim.auto_connect` (trainer + HR), live Rust telemetry frames, fault-injected
    /// disconnect & controlled reconnect, honest emergency unload (failure + confirmed success),
    /// pause/resume, real sealed `.fit` file on disk, and real Rust `.ble` fail-closed isolation.
    func testRealRustRigSimEndToEndRideLifecycleAndFitSealing() async throws {
        final class TelemetryRecorder: @unchecked Sendable {
            private let lock = NSLock()
            private var _deltas: [ParsedTelemetryDelta] = []
            func record(_ d: ParsedTelemetryDelta) {
                lock.lock()
                _deltas.append(d)
                lock.unlock()
            }
            var snapshot: [ParsedTelemetryDelta] {
                lock.lock()
                defer { lock.unlock() }
                return _deltas
            }
        }

        let fm = FileManager.default
        let tempRoot = fm.temporaryDirectory.appendingPathComponent("cyclestop-rigsim-e2e-\(UUID().uuidString)", isDirectory: true)
        try fm.createDirectory(at: tempRoot, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: tempRoot) }

        let netCounter = ObservableNetworkActivityCounter()
        ObservableNetworkActivityCounter.shared.reset()

        // 1. Cold start guest offline demo config (0 endpoints, 0 network requests)
        let demoCloud = CloudRuntimeConfiguration.resolve(buildMode: .demo)
        XCTAssertFalse(demoCloud.isCloudEnabled)
        let guestAuth = OAuthSessionManager(cloudConfig: demoCloud, networkCounter: netCounter)
        XCTAssertFalse(guestAuth.isAuthenticated)
        XCTAssertEqual(netCounter.totalCalls, 0)

        // 2. Start REAL Rust CycleKitMobileSession via UniFFI with adapter="rigsim" & NoOp sentinel
        let rigsimDataDir = tempRoot.appendingPathComponent("rigsim-data", isDirectory: true)
        try fm.createDirectory(at: rigsimDataDir, withIntermediateDirectories: true)

        let bridge = CycleKitMobileRuntimeBridge(adapterMode: .rigsim)
        XCTAssertFalse(bridge.realCoreBluetoothInstantiated, "rigsim mode must NEVER instantiate CoreBluetoothTransport")
        XCTAssertEqual(bridge.sentinelBleIoCallCount, 0)

        let recorder = TelemetryRecorder()
        bridge.setCallbacks(
            onTelemetry: { delta in recorder.record(delta) },
            onError: { _, _ in }
        )

        let health = await bridge.startAndProbeAsync(userDataDirOverride: rigsimDataDir.path)
        XCTAssertTrue(health.isReady, "Real Rust CycleKitMobileSession must start cleanly with adapter=rigsim: \(health.statusSummary)")
        XCTAssertEqual(health.maxErgWatts, 400)
        XCTAssertEqual(health.minSimGradePercent, -10.0, accuracy: 0.001)
        XCTAssertEqual(health.maxSimGradePercent, 20.0, accuracy: 0.001)
        XCTAssertEqual(bridge.sentinelBleIoCallCount, 0, "Rust rigsim adapter must make 0 calls into external MobileBleIoPort sentinel")

        // 3. One-tap auto-connect virtual FTMS trainer + HR strap via real Rust GATT
        let autoConn = await bridge.rigsimAutoConnectAsync(includeHr: true)
        XCTAssertTrue(autoConn.ok, "rigsim.auto_connect must succeed against real Rust rigsim-core (err=\(autoConn.errorCode ?? "nil"))")

        let statusAfterConn = await bridge.rigsimStatusAsync()
        XCTAssertTrue(statusAfterConn.ok)
        let statusObj = try XCTUnwrap(
            statusAfterConn.rawJson.flatMap { (try? JSONSerialization.jsonObject(with: Data($0.utf8))) as? [String: Any] }
        )
        XCTAssertEqual(statusObj["adapter"] as? String, "rigsim")
        let trainerStatus = try XCTUnwrap(statusObj["trainer"] as? [String: Any])
        let hrStatus = try XCTUnwrap(statusObj["heart_rate"] as? [String: Any])
        XCTAssertEqual(trainerStatus["connected"] as? Bool, true, "RigSim FTMS trainer must be connected in Rust")
        XCTAssertEqual(hrStatus["connected"] as? Bool, true, "RigSim HR strap must be connected in Rust")
        XCTAssertEqual(bridge.sentinelBleIoCallCount, 0)

        // 4. Start real ride on Rust engine:
        //    - In demo bundle mode, launch the real bundled open-packs/segments/csp-synth-short-climb.json (SIM)
        //    - In official mode (where open-packs may not be active), launch a real inline synthetic ERG workout
        let bundleMode = OpenPackStore.detectBundlePackMode()
        let startOutcome: RideStartOutcome
        let rideTitle: String
        let rideSceneId: String
        let isSegRide: Bool
        if bundleMode == .demo {
            rideTitle = "合成短坡示范"
            rideSceneId = "csp-synth-short-climb"
            isSegRide = true
            startOutcome = await bridge.startRideSessionAsync(
                isSegmentSim: true,
                workout: nil,
                workoutId: nil,
                segmentId: "csp-synth-short-climb",
                routePackSource: .demo,
                title: rideTitle,
                ftpWatts: 220,
                intensityPercent: 100,
                trainerDifficultyPercent: 100,
                controlMode: "sim",
                riderWeightKg: 70
            )
        } else {
            let demoWorkout = CatalogWorkout(
                id: "csp-rigsim-erg-check",
                title: "RigSim ERG 集成检查",
                category: "ENDURANCE",
                description: "Synthetic ERG workout for real Rust RigSim integration test.",
                durationSeconds: 600,
                loadPoints: 12,
                intensityFactor: 0.75,
                primaryZone: 2,
                primarySectionId: "endurance",
                recommendedTrainerMode: "erg",
                difficultyLevel: 2,
                keyStructure: "10' ERG",
                catalogRank: 1,
                steps: [
                    CatalogWorkoutStep(id: "s1", name: "稳态", durationSeconds: 600, targetPowerFraction: 0.75, phase: "WORK")
                ],
                executionSource: .plannedCustomSteps
            )
            rideTitle = demoWorkout.title
            rideSceneId = "csp-synth-short-climb"
            isSegRide = false
            startOutcome = await bridge.startRideSessionAsync(
                isSegmentSim: false,
                workout: demoWorkout,
                workoutId: demoWorkout.id,
                segmentId: nil,
                routePackSource: nil,
                title: rideTitle,
                ftpWatts: 220,
                intensityPercent: 100,
                trainerDifficultyPercent: 100,
                controlMode: "erg",
                riderWeightKg: 70
            )
        }
        XCTAssertTrue(
            startOutcome.ok,
            "Real Rust activity.create + activity.start must succeed (stage=\(startOutcome.stage), err=\(startOutcome.errorCode ?? "nil"), detail=\(startOutcome.errorDetail ?? "nil"))"
        )

        // Advance virtual clock to pump real GATT 0x2AD2/0x2A37 frames into Rust 20Hz TelemetryDelta listener
        let adv1 = await bridge.rigsimAdvanceClockForTestingAsync(deltaMs: 4000)
        XCTAssertTrue(adv1.ok, "rigsim.advance_clock must succeed")
        try? await Task.sleep(for: .milliseconds(250))

        let liveFrames = recorder.snapshot
        XCTAssertFalse(liveFrames.isEmpty, "Real Rust UniFFI listener must receive live TelemetryDelta frames")
        let hasNonZeroPower = liveFrames.contains { ($0.livePowerW ?? 0) > 0 }
        let hasNonZeroHr = liveFrames.contains { ($0.liveHeartRateBpm ?? 0) > 0 }
        XCTAssertTrue(hasNonZeroPower, "Real RigSim trainer must emit live power via FTMS 0x2AD2")
        XCTAssertTrue(hasNonZeroHr, "Real RigSim HR strap must emit live HR via HRS 0x2A37")

        // Verify live Rust telemetry projects cleanly through read-only HudTelemetryProjector
        if let latest = liveFrames.last {
            var projector = HudTelemetryProjector(maxRefreshHz: 10.0)
            let projected = projector.project(
                delta: latest,
                sampleTimestampMs: 4_000,
                localElapsedSec: 4,
                totalDurationSec: 600,
                segmentTotalMeters: isSegRide ? 1500 : nil,
                trainerConnected: true,
                hrConnected: true,
                isSegmentSim: isSegRide
            )
            XCTAssertTrue(projected)
            XCTAssertNotEqual(projector.currentSnapshot.formattedDisplayValue(forField: "powerW"), "--")
        }

        // 5. Controlled fault injection: disconnect trainer -> verify engine sees disconnected -> clear & reconnect
        let discFault = await bridge.rigsimInjectFaultForTestingAsync(
            paramsJson: #"{"device":"trainer","disconnect":true,"block_connect":true}"#
        )
        XCTAssertTrue(discFault.ok, "rigsim.inject_fault disconnect must succeed")
        _ = await bridge.rigsimAdvanceClockForTestingAsync(deltaMs: 1500)

        let discStatusRes = await bridge.rigsimStatusAsync()
        XCTAssertTrue(discStatusRes.ok)
        let discStatusObj = try XCTUnwrap(
            discStatusRes.rawJson.flatMap { (try? JSONSerialization.jsonObject(with: Data($0.utf8))) as? [String: Any] }
        )
        let discTrainer = try XCTUnwrap(discStatusObj["trainer"] as? [String: Any])
        XCTAssertEqual(discTrainer["connected"] as? Bool, false, "RigSim trainer must report disconnected after fault injection")

        // Clear fault and reconnect via unified devices.reconnect command
        let clearFault = await bridge.rigsimInjectFaultForTestingAsync(
            paramsJson: #"{"device":"trainer","clear_faults":true}"#
        )
        XCTAssertTrue(clearFault.ok)
        let reconnRes = await bridge.devicesReconnectAsync(
            kind: "trainer",
            deviceId: RigSimDeviceConstants.trainerDeviceId
        )
        XCTAssertTrue(reconnRes.ok, "devices.reconnect must succeed after clearing block_connect (err=\(reconnRes.errorCode ?? "nil"))")

        let reconnStatusRes = await bridge.rigsimStatusAsync()
        let reconnStatusObj = try XCTUnwrap(
            reconnStatusRes.rawJson.flatMap { (try? JSONSerialization.jsonObject(with: Data($0.utf8))) as? [String: Any] }
        )
        let reconnTrainer = try XCTUnwrap(reconnStatusObj["trainer"] as? [String: Any])
        XCTAssertEqual(reconnTrainer["connected"] as? Bool, true, "RigSim trainer must report connected after controlled reconnect")

        // 6. Emergency unload: verify honest false on release_fail, then true when cleared, then pause & resume
        let releaseFailFault = await bridge.rigsimInjectFaultForTestingAsync(
            paramsJson: #"{"device":"trainer","release_fail":true}"#
        )
        XCTAssertTrue(releaseFailFault.ok)
        let failedRelease = await bridge.releaseTrainerControlGracefulAsync(budgetMs: 2500)
        XCTAssertFalse(failedRelease, "Emergency unload MUST report false when FTMS release is rejected (never fake safe)")

        let clearReleaseFault = await bridge.rigsimInjectFaultForTestingAsync(
            paramsJson: #"{"device":"trainer","clear_faults":true}"#
        )
        XCTAssertTrue(clearReleaseFault.ok)
        let confirmedRelease = await bridge.releaseTrainerControlGracefulAsync(budgetMs: 2500)
        XCTAssertTrue(confirmedRelease, "Emergency unload must succeed with engine-confirmed FTMS 3-step release")

        // Pause -> advance -> resume -> advance
        bridge.pauseRide()
        _ = await bridge.rigsimAdvanceClockForTestingAsync(deltaMs: 1000)
        bridge.resumeRide()
        _ = await bridge.rigsimAdvanceClockForTestingAsync(deltaMs: 3000)

        // 7. End ride and verify REAL sealed .fit binary written to disk
        let powerSamples = recorder.snapshot.compactMap(\.livePowerW)
        let hrSamples = recorder.snapshot.compactMap(\.liveHeartRateBpm)
        let cadSamples = recorder.snapshot.compactMap(\.liveCadenceRpm)
        let summary = await bridge.finishRideAndSealFitAsync(
            title: rideTitle,
            sceneId: rideSceneId,
            isSegmentRide: isSegRide,
            segmentTotalMeters: isSegRide ? 1500 : 0,
            ftpWatts: 220,
            fallbackDurationSec: 8,
            fallbackDistanceM: 80,
            fallbackAscentM: 4,
            powerSamples: powerSamples,
            hrSamples: hrSamples,
            cadenceSamples: cadSamples,
            peakPowerW: powerSamples.max() ?? 0,
            peakCadenceRpm: cadSamples.max() ?? 0
        )
        let sealed = try XCTUnwrap(summary, "finishRideAndSealFitAsync must return RideResultSummary for active Rust session")
        defer {
            if !sealed.fitFilePath.isEmpty {
                try? fm.removeItem(atPath: sealed.fitFilePath)
            }
        }
        XCTAssertTrue(sealed.trainerSafelyReleased, "Finish closeout must confirm graceful trainer release")
        XCTAssertFalse(sealed.fitFilePath.isEmpty, "Real Rust engine must output a sealed .fit file path")
        XCTAssertGreaterThan(sealed.fitByteSize, 14, "Sealed .fit file must be larger than FIT header")
        XCTAssertTrue(fm.fileExists(atPath: sealed.fitFilePath), "Sealed .fit file must exist on disk at \(sealed.fitFilePath)")

        let fitData = try Data(contentsOf: URL(fileURLWithPath: sealed.fitFilePath))
        XCTAssertGreaterThan(fitData.count, 14)
        let fitMagic = String(data: fitData.subdata(in: 8..<12), encoding: .ascii)
        XCTAssertEqual(fitMagic, ".FIT", "Sealed file must have valid .FIT header magic bytes")

        // Zero physical BLE & zero outbound network throughout the entire real Rust lifecycle
        XCTAssertEqual(bridge.sentinelBleIoCallCount, 0, "Zero calls into external MobileBleIoPort sentinel across full lifecycle")
        XCTAssertEqual(netCounter.totalCalls, 0)
        XCTAssertEqual(ObservableNetworkActivityCounter.shared.totalCalls, 0)

        let shutOk = await bridge.shutdownAsync(budgetMs: 2500)
        XCTAssertTrue(shutOk)

        // 8. Real Rust `.ble` mode negative fail-closed proof (using isolated sentinel so 0 CoreBluetooth calls occur)
        let bleDataDir = tempRoot.appendingPathComponent("ble-neg-data", isDirectory: true)
        try fm.createDirectory(at: bleDataDir, withIntermediateDirectories: true)
        let bleBridge = CycleKitMobileRuntimeBridge(adapterMode: .ble)
        let bleCountingSentinel = NoOpRigSimBleIoSentinel()
        bleBridge.installTestBleIo(bleCountingSentinel)
        let bleHealth = await bleBridge.startAndProbeAsync(userDataDirOverride: bleDataDir.path)
        XCTAssertTrue(bleHealth.isReady, "Real Rust .ble session with test sentinel must start cleanly")

        let rawRigsimOnBle = await bleBridge.dispatchRawCommandForTestingAsync(method: "rigsim.status")
        XCTAssertFalse(rawRigsimOnBle.ok, "Real Rust .ble session MUST reject rigsim.status")
        XCTAssertTrue(
            rawRigsimOnBle.errorText?.contains("RIGSIM_NOT_ACTIVE") == true,
            "Expected RIGSIM_NOT_ACTIVE from Rust on .ble adapter, got: \(rawRigsimOnBle.errorText ?? "nil")"
        )

        let rawRigsimIdOnBle = await bleBridge.dispatchRawCommandForTestingAsync(
            method: "devices.connect",
            paramsJson: #"{"kind":"trainer","device_id":"rigsim:ftms-trainer-01"}"#
        )
        XCTAssertFalse(rawRigsimIdOnBle.ok, "Real Rust .ble session MUST reject rigsim:* device_id")
        XCTAssertTrue(
            rawRigsimIdOnBle.errorText?.contains("RIGSIM_DEVICE_ID_FORBIDDEN_ON_BLE") == true,
            "Expected RIGSIM_DEVICE_ID_FORBIDDEN_ON_BLE from Rust on .ble adapter, got: \(rawRigsimIdOnBle.errorText ?? "nil")"
        )
        XCTAssertEqual(bleCountingSentinel.callCount, 0, "Rejecting rigsim:* on .ble MUST occur before invoking bleIo")
        _ = await bleBridge.shutdownAsync(budgetMs: 2500)
    }

    /// Build 904 HD Visual Evidence Capture on iPad Simulator (env-gated via `CYCLESTOP_B904_CAPTURE_DIR`).
    /// Dynamically enumerates all bundled skins & HUDs for the active `PackBuildMode` (`demo` or `official`),
    /// so zero official pack identifiers or private paths live in the public test source.
    func testBuild904VisualEvidenceCapture() async throws {
        guard let outDir = ProcessInfo.processInfo.environment["CYCLESTOP_B904_CAPTURE_DIR"], !outDir.isEmpty else {
            return
        }
        let fm = FileManager.default
        try fm.createDirectory(atPath: outDir, withIntermediateDirectories: true)

        func captureView<V: View>(
            _ view: V,
            palette: CycleStopPalette,
            size: CGSize,
            filename: String,
            settleIterations: Int = 8,
            settleInterval: TimeInterval = 0.08
        ) {
            let activeScene = UIApplication.shared.connectedScenes
                .compactMap { $0 as? UIWindowScene }
                .first
            let window = activeScene.map { UIWindow(windowScene: $0) } ?? UIWindow(frame: CGRect(origin: .zero, size: size))
            window.frame = CGRect(origin: .zero, size: size)
            window.windowLevel = .alert + 2
            let rootView = view
                .frame(width: size.width, height: size.height)
                .clipped()
                .environment(\.cycleStopPalette, palette)
            let host = UIHostingController(rootView: rootView)
            host.view.frame = CGRect(origin: .zero, size: size)
            host.view.backgroundColor = UIColor(red: 0.04, green: 0.055, blue: 0.08, alpha: 1.0)
            window.rootViewController = host
            window.makeKeyAndVisible()
            for _ in 0..<settleIterations {
                window.frame = CGRect(origin: .zero, size: size)
                host.view.frame = CGRect(origin: .zero, size: size)
                host.view.setNeedsLayout()
                host.view.layoutIfNeeded()
                RunLoop.main.run(until: Date().addingTimeInterval(settleInterval))
            }
            let format = UIGraphicsImageRendererFormat()
            format.scale = 1.0
            let renderer = UIGraphicsImageRenderer(size: size, format: format)
            let image = renderer.image { ctx in
                if !host.view.drawHierarchy(in: CGRect(origin: .zero, size: size), afterScreenUpdates: true) {
                    host.view.layer.render(in: ctx.cgContext)
                }
            }
            if let png = image.pngData() {
                try? png.write(to: URL(fileURLWithPath: "\(outDir)/\(filename)"))
            }
            window.isHidden = true
            window.rootViewController = nil
        }

        let mode = OpenPackStore.detectBundlePackMode()
        let suiteName = "cn.cyclestop.test.b904capture.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let emptyLocal = FileManager.default.temporaryDirectory
            .appendingPathComponent("cyclestop-b904-empty-\(UUID().uuidString)", isDirectory: true)
        try fm.createDirectory(at: emptyLocal, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: emptyLocal) }

        let store = OpenPackStore(buildMode: mode, localPacksRootURL: emptyLocal, defaults: defaults)
        let groups = await OfflineCatalogRepository.shared.loadSceneGroups(
            buildMode: mode,
            openPacksRootURL: store.openPacksRootURL,
            scenePacks: store.sceneRegistry.packs,
            forceReload: true
        )
        let workouts = await OfflineCatalogRepository.shared.loadAllWorkouts(forceReload: true)
        let sampleRoute = try XCTUnwrap(groups.first?.defaultSegment)
        let sampleWorkout = try XCTUnwrap(workouts.first)

        let size13 = CGSize(width: 1366, height: 1024)
        let size11 = CGSize(width: 1194, height: 834)
        let sizeSplit = CGSize(width: 900, height: 680)

        if mode == .demo {
            // Public / Demo track: pure procedural East Asian ink-wash Loading Option A
            let stdExp = CycleKit3dLoadingFoundation.predictExpectation(
                sceneComplexity: .medium,
                cacheWarmth: .warm,
                isMobile: true
            )
            let pubLoading = CycleKit3dLoadingCoverView(
                sceneId: sampleRoute.worldId,
                sceneName: "山谷短坡 · 开放示范赛道",
                routeBriefLine: "2.1 km · 累计爬升 +138 m · 平均坡度 5.8% · 清晨薄雾 14°C",
                loadState: .loading,
                loadingStatus: CycleKit3dLoadingStatus(
                    generation: 1,
                    stage: .materialsAndBatch,
                    stageProgress: 0.52,
                    overallProgress: 0.46,
                    labelZh: "正在装配沿途植被与静态场景",
                    elapsedMs: 3400
                ),
                loadExpectation: stdExp,
                loadStartedAt: Date().addingTimeInterval(-3.4),
                trainerConnected: true,
                hasRuntimeWarning: false,
                escapeLabel: "切换极简视图",
                onEscapeAction: {},
                packMode: .demo,
                isOutdoorMode: true,
                coordinateSeal: "30.21°N · 120.11°E",
                previewElapsedMsOverride: 3400,
                previewProgressOverride: 0.46
            )
            captureView(pubLoading, palette: .dark, size: size13, filename: "19-ipad-loading-option-a-public-ink.png")
            return
        }

        // Official mode: capture all bundled skins, all bundled HUDs, 13"/11"/SplitView 2-Tab drawers, and Loading Option A
        let skins = store.themeRegistry.packs
        XCTAssertGreaterThanOrEqual(skins.count, 6, "Official bundle must include all 6 official skins")
        for (idx, skinPack) in skins.enumerated() {
            let slug = skinPack.packId.replacingOccurrences(of: ".", with: "-")
            _ = store.selectPack(skinPack.selectionKey)
            let pres = ResolvedSkinV2Presentation.resolve(from: skinPack)
            let darkOnly = skinPack.skinEntry?.modes["dark"] != nil && skinPack.skinEntry?.modes["light"] == nil
            let isDark = darkOnly || skinPack.packId.contains("obsidian") || skinPack.packId.contains("night")
            let palette = store.resolvedPalette(isDark: isDark)
            let todayView = TodayScreen(
                workouts: workouts,
                sceneGroups: groups,
                todaySnapshot: nil,
                localRecords: [],
                heroArt: .studio,
                activeSkinPresentation: pres,
                activeSkinAttribution: "\(skinPack.displayName) · \(skinPack.manifest.author.name)",
                effectiveFtpWatts: 260,
                selectedCompanionSceneId: sampleRoute.worldId,
                isAuthenticated: false,
                trainerConnected: true,
                hrConnected: true,
                isFakeTrainerActive: false,
                onOpenPulseSheet: {},
                onOpenDevicesSheet: {},
                onStartWorkoutLaunch: { _, _ in },
                onOpenSegmentExplore: {},
                onOpenRideAgain: {},
                onOpenCompanionScenePicker: {},
                onNavigateToCourses: {},
                onNavigateToCalendar: {}
            )
            let num = String(format: "%02d", idx + 1)
            captureView(todayView, palette: palette, size: size13, filename: "\(num)-ipad-skin-\(slug).png")
        }

        let segCfg = ActiveRideSessionConfig(
            title: sampleRoute.title,
            isSegmentSim: true,
            workout: nil,
            route: sampleRoute,
            sceneId: sampleRoute.worldId,
            sceneName: sampleRoute.title,
            worldId: sampleRoute.worldId,
            ftpWatts: 260,
            intensityPercent: 100,
            trainerDifficultyPercent: 100,
            initialControlMode: "sim",
            isSquad: false,
            squadMembers: [],
            squadPacers: [],
            riderWeightKg: 68.0
        )
        let courseCfg = ActiveRideSessionConfig(
            title: sampleWorkout.title,
            isSegmentSim: false,
            workout: sampleWorkout,
            route: nil,
            sceneId: sampleRoute.worldId,
            sceneName: sampleRoute.title,
            worldId: sampleRoute.worldId,
            ftpWatts: 260,
            intensityPercent: 100,
            trainerDifficultyPercent: 100,
            initialControlMode: "erg",
            isSquad: false,
            squadMembers: [],
            squadPacers: [],
            riderWeightKg: 68.0
        )
        let squadSegCfg = ActiveRideSessionConfig(
            title: sampleRoute.title,
            isSegmentSim: true,
            workout: nil,
            route: sampleRoute,
            sceneId: sampleRoute.worldId,
            sceneName: sampleRoute.title,
            worldId: sampleRoute.worldId,
            ftpWatts: 260,
            intensityPercent: 100,
            trainerDifficultyPercent: 100,
            initialControlMode: "sim",
            isSquad: true,
            squadRoomCode: "LJ-904",
            squadMembers: (1...6).map { i in
                SquadMemberSpec(
                    userId: "u\(i)",
                    displayName: "车手 \(i)",
                    slot: i,
                    isHost: i == 1,
                    isReady: true,
                    trainerReady: true,
                    rideKind: .segmentSim,
                    colorHex: 0xFFE39A
                )
            },
            squadPacers: [],
            riderWeightKg: 68.0
        )

        func makeLiveHub(isSegment: Bool) -> CycleKitTelemetryHub {
            let hub = CycleKitTelemetryHub()
            hub.resetForNewRide()
            hub.setRideActive(true)
            let hrSeries = [138, 141, 144, 146, 148, 150, 151, 152, 153, 152]
            for (stepIdx, hrVal) in hrSeries.enumerated() {
                hub.ingestFromRuntime(
                    ParsedTelemetryDelta(
                        seq: Int64(100 + stepIdx),
                        powerW: 248,
                        cadenceRpm: 91,
                        heartRateBpm: hrVal,
                        speedMps: 24.6 / 3.6,
                        gradePct: isSegment ? 6.2 : 0.0,
                        distanceM: 1480.0,
                        totalAscentM: 176.0,
                        routeSMeters: 1480.0,
                        elapsedS: 1344.0,
                        timelineS: 1344.0,
                        activeSectorIndex: 1,
                        lapPhase: isSegment ? "in_segment" : "",
                        segmentTimerS: 384.2,
                        segmentCoveredM: 1480.0,
                        segmentRemainingM: 920.0,
                        segmentAvgPowerW: 238.0,
                        segmentAvgHrBpm: 152.0,
                        activeSectorTimerS: 146.8,
                        activeSectorAvgPowerW: 248.0,
                        activeSectorAvgHrBpm: 154.0,
                        activeSectorAvgCadenceRpm: 91.0,
                        powerIsFresh: true,
                        cadenceIsFresh: true,
                        hrIsFresh: true
                    )
                )
            }
            hub.clock.delta = hub.latestDelta
            return hub
        }

        let huds = store.hudRegistry.packs
        XCTAssertGreaterThanOrEqual(huds.count, 6, "Official bundle must include all 6 official HUDs")
        let prefs = CycleKitPreferencesStore(defaults: defaults)
        var gfx = prefs.graphics
        gfx.showFps = true
        prefs.graphics = gfx

        for (idx, hudPack) in huds.enumerated() {
            let isSeg = (idx % 2 == 0)
            let slug = hudPack.packId.replacingOccurrences(of: ".", with: "-")
            let modeSuffix = isSeg ? "segment" : "course"
            let cockpit = RideCockpitScreen(
                config: isSeg ? segCfg : courseCfg,
                telemetryHub: makeLiveHub(isSegment: isSeg),
                preferences: prefs,
                riderAppearance: .default,
                trainerConnected: true,
                trainerName: "KICKR CORE 4A2F",
                hrConnected: true,
                hrName: "Polar H10",
                simSupported: true,
                activeHudPack: hudPack,
                activeRiderPackBinding: store.activeRiderPackRuntimeBinding,
                packMode: .official,
                hudPacks: huds,
                onSelectHudPack: { _ in },
                initialSettingsOpen: false,
                initialHoldLoadingCover: false,
                previewSuppressLoadingCover: true,
                onSetMode: { _ in },
                onSetIntensityPercent: { _ in },
                onSetTrainerDifficulty: { _ in },
                onSkipStep: {},
                onEnterSegment: {},
                onReleaseGraceful: { true },
                onPauseRide: {},
                onResumeRide: {},
                onLeaveSquad: {},
                onFinishRide: { _ in }
            )
            let num = String(format: "%02d", idx + 7)
            captureView(cockpit, palette: .dark, size: size13, filename: "\(num)-ipad-hud-\(slug)-\(modeSuffix).png")
        }

        // 13-16: 13"/11"/SplitView 2-Tab Settings Drawers (Tab 1 Cockpit 6-HUD + Tab 2 Devices HR Hot-Connect)
        let hrCandidates = [
            InRideHrScanCandidate(id: "ble:polar-h10", name: "Polar H10 · 8C1D", rssi: -52, isLastUsed: true),
            InRideHrScanCandidate(id: "ble:garmin-hrm", name: "Garmin HRM-Pro · 3F90", rssi: -64, isLastUsed: false)
        ]
        let defaultHud = store.hudRegistry.activePack ?? huds.first
        let drawerShots: [(String, CGSize, ActiveRideSessionConfig, InRideSettingsTab, Bool)] = [
            ("13-ipad-13in-drawer-tab1-cockpit-6hud.png", size13, courseCfg, .cockpit, true),
            ("14-ipad-13in-drawer-tab2-devices-hr-hotconnect.png", size13, squadSegCfg, .devices, false),
            ("15-ipad-11in-drawer-tab2-devices-hr-hotconnect.png", size11, squadSegCfg, .devices, false),
            ("16-ipad-splitview-drawer-tab2-devices-hr-hotconnect.png", sizeSplit, squadSegCfg, .devices, false)
        ]
        for (fname, sz, cfg, tab, hrConn) in drawerShots {
            var measuredG: CGRect?
            var measuredD: CGRect?
            let cockpit = RideCockpitScreen(
                config: cfg,
                telemetryHub: makeLiveHub(isSegment: cfg.isSegmentSim),
                preferences: prefs,
                riderAppearance: .default,
                trainerConnected: true,
                trainerName: "KICKR CORE 4A2F",
                hrConnected: hrConn,
                hrName: hrConn ? "Polar H10" : nil,
                simSupported: true,
                activeHudPack: defaultHud,
                activeRiderPackBinding: store.activeRiderPackRuntimeBinding,
                packMode: .official,
                hudPacks: huds,
                onSelectHudPack: { _ in },
                isScanningHr: !hrConn,
                hrCandidates: hrConn ? [] : hrCandidates,
                onReconnectTrainer: { true },
                onStartHrScan: {},
                onHotConnectHr: { _ in true },
                initialSettingsOpen: true,
                initialSettingsTab: tab,
                initialHoldLoadingCover: false,
                previewSuppressLoadingCover: true,
                onMeasuredCoexistenceFrames: { g, d in
                    if let g { measuredG = g }
                    if let d { measuredD = d }
                },
                onSetMode: { _ in },
                onSetIntensityPercent: { _ in },
                onSetTrainerDifficulty: { _ in },
                onSkipStep: {},
                onEnterSegment: {},
                onReleaseGraceful: { true },
                onPauseRide: {},
                onResumeRide: {},
                onLeaveSquad: {},
                onFinishRide: { _ in }
            )
            captureView(cockpit, palette: .dark, size: sz, filename: fname, settleIterations: 12, settleInterval: 0.08)
            if let g = measuredG, let d = measuredD {
                let inter = g.intersection(d)
                let area = inter.isNull ? 0 : (inter.width * inter.height)
                XCTAssertEqual(area, 0, accuracy: 0.01, "\(fname): Drawer must NOT overlap top-right HUD")
            }
        }

        // 17-18: Loading Option A Official 5.5s & >8s cold filmstrip + >=15s escape hatch
        let stdExp = CycleKit3dLoadingFoundation.predictExpectation(
            sceneComplexity: .medium,
            cacheWarmth: .warm,
            isMobile: true
        )
        let coldExp = CycleKit3dLoadingFoundation.predictExpectation(
            sceneComplexity: .heavy,
            cacheWarmth: .cold,
            isMobile: true,
            hasHeavyVisuals: true
        )
        let official5s = CycleKit3dLoadingCoverView(
            sceneId: sampleRoute.worldId,
            sceneName: "西湖龙井 · 晨雾北坡",
            routeBriefLine: "2.4 km · 累计爬升 +245 m · 平均坡度 6.2% · 清晨薄雾 14°C",
            loadState: .loading,
            loadingStatus: CycleKit3dLoadingStatus(
                generation: 1,
                stage: .pipelineCompile,
                stageProgress: 0.64,
                overallProgress: 0.72,
                labelZh: "正在预编译沿途光影 · 64%",
                elapsedMs: 5500
            ),
            loadExpectation: stdExp,
            loadStartedAt: Date().addingTimeInterval(-5.5),
            trainerConnected: true,
            hasRuntimeWarning: false,
            escapeLabel: "切换极简视图",
            onEscapeAction: {},
            packMode: .official,
            isOutdoorMode: true,
            coordinateSeal: "30.21°N · 120.11°E",
            previewElapsedMsOverride: 5500,
            previewProgressOverride: 0.72
        )
        captureView(official5s, palette: .dark, size: size13, filename: "17-ipad-loading-option-a-official-5s.png")

        let officialCold = CycleKit3dLoadingCoverView(
            sceneId: sampleRoute.worldId,
            sceneName: "西湖龙井 · 晨雾北坡",
            routeBriefLine: "2.4 km · 累计爬升 +245 m · 平均坡度 6.2% · 清晨薄雾 14°C",
            loadState: .loading,
            loadingStatus: CycleKit3dLoadingStatus(
                generation: 1,
                stage: .shadowReflection,
                stageProgress: 0.45,
                overallProgress: 0.88,
                labelZh: "正在预热日照阴影与水面反射",
                elapsedMs: 15600
            ),
            loadExpectation: coldExp,
            loadStartedAt: Date().addingTimeInterval(-15.6),
            trainerConnected: true,
            hasRuntimeWarning: false,
            escapeLabel: "切换极简视图",
            onEscapeAction: {},
            packMode: .official,
            isOutdoorMode: true,
            coordinateSeal: "30.21°N · 120.11°E",
            onReturnToPrep: {},
            previewElapsedMsOverride: 15600,
            previewProgressOverride: 0.88
        )
        captureView(officialCold, palette: .dark, size: size13, filename: "18-ipad-loading-option-a-official-cold-filmstrip-15s.png")
    }
}
