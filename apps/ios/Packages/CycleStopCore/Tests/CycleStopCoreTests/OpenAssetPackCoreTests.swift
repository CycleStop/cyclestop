import CycleStopCore
import Foundation
import Testing

@Suite("M1-B Open Asset Pack Loader, Four Registries, and Read-Only HUD Projection")
struct OpenAssetPackCoreTests {

    private func makeTempDir(_ label: String) throws -> URL {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("cyclestop-openpack-test-\(label)-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    private func writePack(
        into dir: URL,
        manifestBase: [String: Any],
        extraFiles: [(path: String, mediaType: String, data: Data)]
    ) throws -> String {
        let fm = FileManager.default
        try fm.createDirectory(at: dir, withIntermediateDirectories: true)

        var fileRecords: [[String: Any]] = []
        var fileDigests: [String: String] = [:]
        for item in extraFiles.sorted(by: { $0.path < $1.path }) {
            let dest = dir.appendingPathComponent(item.path)
            try fm.createDirectory(at: dest.deletingLastPathComponent(), withIntermediateDirectories: true)
            try item.data.write(to: dest)
            let sha = OpenAssetPackLoader.sha256Hex(item.data)
            fileDigests[item.path] = sha
            fileRecords.append([
                "path": item.path,
                "mediaType": item.mediaType,
                "bytes": item.data.count,
                "sha256": sha,
                "rights": "original"
            ])
        }

        var manifest = manifestBase
        manifest["files"] = fileRecords
        let manifestData = try JSONSerialization.data(
            withJSONObject: manifest,
            options: [.sortedKeys, .withoutEscapingSlashes]
        )
        try manifestData.write(to: dir.appendingPathComponent("manifest.json"))
        return try #require(
            OpenAssetPackLoader.computeCanonicalPackDigest(
                manifestJSONData: manifestData,
                fileDigests: fileDigests
            )
        )
    }

    private func baseManifest(
        type: String,
        id: String,
        version: String = "1.0.0",
        nameZh: String,
        entry: String,
        capabilities: [String],
        authorName: String = "CycleStop Open Contributors",
        contributionNote: String = "Synthetic test fixture under Apache-2.0."
    ) -> [String: Any] {
        [
            "schemaVersion": "0.1.0",
            "type": type,
            "id": id,
            "version": version,
            "engineApi": ">=1.0.0 <2.0.0",
            "name": ["zh-CN": nameZh, "en": id],
            "entry": entry,
            "targetZone": "community",
            "capabilities": capabilities,
            "license": "Apache-2.0",
            "author": [
                "name": authorName,
                "role": "creator",
                "homepage": "https://cyclestop.cn"
            ],
            "contributors": [
                [
                    "name": "Co-Author A",
                    "role": "designer",
                    "contributionNote": "Designed synthetic test layout."
                ]
            ],
            "homepage": "https://cyclestop.cn",
            "repository": "https://github.com/CycleStop/cyclestop",
            "contributionNote": contributionNote,
            "rights": [
                [
                    "id": "original",
                    "source": "original",
                    "holder": authorName,
                    "license": "Apache-2.0",
                    "redistributionScope": "open-source-tree",
                    "attributionText": "Copyright 2026 \(authorName)"
                ]
            ]
        ]
    }

    private func makeSceneEntryData(worldId: String, segId: String, nameZh: String) throws -> Data {
        let obj: [String: Any] = [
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
                "id": worldId,
                "name": ["zh-CN": nameZh, "en": worldId],
                "boundsMeters": ["width": 1200.0, "length": 2400.0, "height": 220.0],
                "defaultWeatherId": "clear-morning",
                "syntheticDemoOnly": true
            ],
            "segments": [[
                "id": segId,
                "name": ["zh-CN": nameZh, "en": segId],
                "topology": "one-way",
                "startDistanceMm": 0,
                "endDistanceMm": 1_500_000,
                "totalAscentMm": 87_000,
                "maxGradeBps": 780,
                "interpolation": "linear",
                "samples": [
                    ["distanceMm": 0, "elevationMm": 0, "headingUrad": 0, "gradeBps": 350],
                    ["distanceMm": 750_000, "elevationMm": 42_000, "headingUrad": 0, "gradeBps": 580],
                    ["distanceMm": 1_500_000, "elevationMm": 87_000, "headingUrad": 12000, "gradeBps": 780]
                ]
            ]],
            "weatherVariants": [[
                "id": "clear-morning",
                "preset": "clear-day",
                "modifiesPhysics": false
            ]]
        ]
        return try JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys])
    }

    private func makeRiderEntryData() throws -> Data {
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
        let obj: [String: Any] = [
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
        return try JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys])
    }

    private func makeSkinEntryData(
        lightBg: String = "#F4F6F9",
        lightText: String = "#0F172A",
        accent: String = "#0F5E59",
        ipadosMinPt: Double = 44
    ) throws -> Data {
        let obj: [String: Any] = [
            "schemaVersion": "0.1.0",
            "modes": [
                "light": [
                    "window.background": lightBg,
                    "surface.primary": "#FFFFFF",
                    "text.primary": lightText,
                    "text.secondary": "#334155",
                    "accent.primary": accent,
                    "border.subtle": "#CBD5E1"
                ],
                "dark": [
                    "window.background": "#0F172A",
                    "surface.primary": "#1E293B",
                    "text.primary": "#F8FAFC",
                    "text.secondary": "#CBD5E1",
                    "accent.primary": "#38BDF8",
                    "border.subtle": "#334155"
                ]
            ],
            "typography": [
                "systemFontRole": "system-sans",
                "bodyFontSizePx": 15,
                "headingFontSizePx": 22,
                "captionFontSizePx": 12,
                "supportsTextScale": true
            ],
            "metrics": ["radiusSmPx": 6, "radiusMdPx": 12, "radiusLgPx": 18, "spacingUnitPx": 8],
            "touchTargets": [
                "desktopMinPx": 36,
                "ipadosMinPt": ipadosMinPt,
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
        return try JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys])
    }

    private func makeHudEntryData(refreshHz: Double = 10, blurPx: Double = 0) throws -> Data {
        let obj: [String: Any] = [
            "schemaVersion": "0.1.0",
            "layout": ["name": "minimal-cockpit", "columns": 12, "rows": 4],
            "telemetryContract": [
                "readOnly": true,
                "requiredFields": ["elapsedSec", "powerW", "heartRateBpm", "cadenceRpm", "gradePct", "progress01"],
                "optionalFields": ["speedKmh"],
                "staleValuePolicy": "show-missing-placeholder",
                "zeroValueDisplay": "show-zero"
            ],
            "typography": [
                "tabularNums": true,
                "textColor": "#F8FAFC",
                "accentColor": "#38BDF8",
                "trackColor": "#94A3B8"
            ],
            "scrim": ["enabled": true, "color": "#0F172A", "opacity": 0.80, "blurPx": blurPx],
            "effects": ["blurPx": blurPx, "backdropFilter": "none", "shadowBlurPx": 0, "offscreenFilter": "none"],
            "performance": ["refreshHz": refreshHz, "estimatedMainThreadP95Ms": 0.45],
            "viewportCoordination": [
                "inputPassthrough": true,
                "respectsTopRightToolbar": true,
                "settingsDrawerMode": "A2+A1",
                "respectsFpsCapsule": true,
                "fpsCapsuleBlurPx": 0,
                "safetyTopLayer": [
                    "reserved": true,
                    "allowHide": false,
                    "allowRebind": false,
                    "allowOverlap": false
                ]
            ],
            "widgets": [
                ["id": "w-power", "kind": "number", "bind": "powerW", "slot": "primary", "grid": ["col": 0, "row": 0, "colSpan": 3, "rowSpan": 2]],
                ["id": "w-hr", "kind": "number", "bind": "heartRateBpm", "slot": "left", "grid": ["col": 3, "row": 0, "colSpan": 2, "rowSpan": 1]],
                ["id": "w-cad", "kind": "number", "bind": "cadenceRpm", "slot": "right", "grid": ["col": 5, "row": 0, "colSpan": 2, "rowSpan": 1]],
                ["id": "w-grade", "kind": "number", "bind": "gradePct", "slot": "lower", "grid": ["col": 3, "row": 1, "colSpan": 2, "rowSpan": 1]],
                ["id": "w-elapsed", "kind": "number", "bind": "elapsedSec", "slot": "upper", "grid": ["col": 5, "row": 1, "colSpan": 2, "rowSpan": 1]],
                ["id": "w-speed", "kind": "number", "bind": "speedKmh", "slot": "aux", "grid": ["col": 7, "row": 0, "colSpan": 2, "rowSpan": 1]],
                ["id": "w-prog", "kind": "bar", "bind": "progress01", "slot": "track", "grid": ["col": 0, "row": 2, "colSpan": 9, "rowSpan": 1]],
                ["id": "w-lbl", "kind": "label", "text": "训练负荷 · ERG", "hostTruncate": true, "emptyFallback": "--", "slot": "secondary", "grid": ["col": 7, "row": 1, "colSpan": 2, "rowSpan": 1]]
            ]
        ]
        return try JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys])
    }

    @Test("Four domains five demo packs load, persist, fallback per domain, freeze in ride, and support deleting second scene")
    func fourDomainsFivePacksLifecycle() throws {
        let root = try makeTempDir("bundle")
        defer { try? FileManager.default.removeItem(at: root) }

        let packsRoot = root.appendingPathComponent("packs", isDirectory: true)
        let dShort = try writePack(
            into: packsRoot.appendingPathComponent("scene/short-climb"),
            manifestBase: baseManifest(type: "scene", id: "cn.cyclestop.demo.scene-short-climb", nameZh: "合成短坡示范", entry: "scene.json", capabilities: ["scene.render.v1", "scene.route.v1"]),
            extraFiles: [("scene.json", "application/json", try makeSceneEntryData(worldId: "csp-synth-short-climb", segId: "csp-synth-short-climb", nameZh: "合成短坡示范"))]
        )
        let dHairpins = try writePack(
            into: packsRoot.appendingPathComponent("scene/hairpins"),
            manifestBase: baseManifest(type: "scene", id: "cn.cyclestop.demo.scene-hairpins", nameZh: "高山九道弯示范", entry: "scene.json", capabilities: ["scene.render.v1", "scene.route.v1"]),
            extraFiles: [("scene.json", "application/json", try makeSceneEntryData(worldId: "csp-synth-alpine-hairpins", segId: "csp-synth-alpine-hairpins", nameZh: "高山九道弯示范"))]
        )
        let dRider = try writePack(
            into: packsRoot.appendingPathComponent("rider/basic"),
            manifestBase: baseManifest(type: "rider", id: "cn.cyclestop.demo.rider-basic", nameZh: "基础程序化车手", entry: "rider.json", capabilities: ["rider.render.v1", "rider.avatar.v1"]),
            extraFiles: [("rider.json", "application/json", try makeRiderEntryData())]
        )
        let dSkin = try writePack(
            into: packsRoot.appendingPathComponent("skin/slate"),
            manifestBase: baseManifest(type: "skin", id: "cn.cyclestop.demo.skin-slate", nameZh: "石板系统主题", entry: "skin.json", capabilities: ["skin.tokens.v1"]),
            extraFiles: [("skin.json", "application/json", try makeSkinEntryData())]
        )
        let dHud = try writePack(
            into: packsRoot.appendingPathComponent("hud/minimal"),
            manifestBase: baseManifest(type: "hud", id: "cn.cyclestop.demo.hud-minimal", nameZh: "极简座舱仪表", entry: "hud.json", capabilities: ["hud.read.v1"]),
            extraFiles: [("hud.json", "application/json", try makeHudEntryData())]
        )

        let indexObj: [String: Any] = [
            "schemaVersion": "0.1.0",
            "packs": [
                ["source": "demo", "path": "scene/short-climb", "digest": dShort, "segmentId": "csp-synth-short-climb"],
                ["source": "demo", "path": "scene/hairpins", "digest": dHairpins, "segmentId": "csp-synth-alpine-hairpins"],
                ["source": "demo", "path": "rider/basic", "digest": dRider],
                ["source": "demo", "path": "skin/slate", "digest": dSkin],
                ["source": "demo", "path": "hud/minimal", "digest": dHud]
            ]
        ]
        try JSONSerialization.data(withJSONObject: indexObj, options: [.sortedKeys])
            .write(to: root.appendingPathComponent("index.json"))
        try Data("CycleStop Third Party Notices\nApache-2.0\n".utf8)
            .write(to: root.appendingPathComponent("THIRD_PARTY_NOTICES.generated.txt"))

        let loaded = OpenAssetPackLoader.loadBundledOpenPacks(openPacksRootURL: root)
        #expect(loaded.packs.count == 5)
        #expect(loaded.diagnostics.isEmpty)
        #expect(loaded.thirdPartyNoticesText?.contains("Apache-2.0") == true)

        // Add local creative skin + illegal attempt to override built-in demo skin ID
        let localRoot = try makeTempDir("local")
        defer { try? FileManager.default.removeItem(at: localRoot) }
        _ = try writePack(
            into: localRoot.appendingPathComponent("skin/cn.cyclestop.community.skin-amber/1.0.0"),
            manifestBase: baseManifest(type: "skin", id: "cn.cyclestop.community.skin-amber", nameZh: "社区琥珀主题", entry: "skin.json", capabilities: ["skin.tokens.v1"], authorName: "Community Artist"),
            extraFiles: [("skin.json", "application/json", try makeSkinEntryData(lightBg: "#FFF8EC", lightText: "#1A1815", accent: "#006B5E"))]
        )
        _ = try writePack(
            into: localRoot.appendingPathComponent("skin/cn.cyclestop.demo.skin-slate/1.0.0"),
            manifestBase: baseManifest(type: "skin", id: "cn.cyclestop.demo.skin-slate", nameZh: "伪造覆盖皮肤", entry: "skin.json", capabilities: ["skin.tokens.v1"], authorName: "Spoofer"),
            extraFiles: [("skin.json", "application/json", try makeSkinEntryData())]
        )

        let localLoaded = OpenAssetPackLoader.loadLocalSandboxPacks(localPacksRootURL: localRoot)
        #expect(localLoaded.packs.count == 2)

        let brokenSkinKey = OpenPackSelectionKey(
            source: .local,
            type: .skin,
            id: "cn.cyclestop.missing.skin",
            version: "1.0.0",
            digest: "sha256:deadbeef"
        )
        let hairpinsKey = try #require(loaded.packs.first(where: { $0.segmentId == "csp-synth-alpine-hairpins" })?.selectionKey)
        var manager = OpenPackRegistryManager(
            buildMode: .demo,
            bundledPacks: loaded.packs,
            localPacks: localLoaded.packs,
            persistedSelections: [
                .scene: hairpinsKey,
                .skin: brokenSkinKey
            ],
            thirdPartyNoticesText: loaded.thirdPartyNoticesText
        )

        // Built-in demo skin override was blocked; broken skin fell back independently while scene kept hairpins
        #expect(manager.diagnostics.contains { $0.code == "BUILTIN_DEMO_OVERRIDE_BLOCKED" })
        #expect(manager.diagnostics.contains { $0.code == "SELECTION_FALLBACK" && $0.domain == .skin })
        #expect(manager.sceneRegistry.activePack?.segmentId == "csp-synth-alpine-hairpins")
        #expect(manager.themeRegistry.activePack?.packId == "cn.cyclestop.demo.skin-slate")
        #expect(manager.themeRegistry.packs.count == 2) // demo slate + community amber

        // Ride selection freeze blocks switching while active
        let amberKey = try #require(manager.themeRegistry.packs.first(where: { $0.packId == "cn.cyclestop.community.skin-amber" })?.selectionKey)
        manager.setRideSelectionFrozen(true)
        let freezeDiag = manager.selectPack(amberKey)
        #expect(freezeDiag?.code == "SELECTION_FROZEN_DURING_RIDE")
        #expect(manager.themeRegistry.activePack?.packId == "cn.cyclestop.demo.skin-slate")

        manager.setRideSelectionFrozen(false)
        #expect(manager.selectPack(amberKey) == nil)
        #expect(manager.themeRegistry.activePack?.packId == "cn.cyclestop.community.skin-amber")

        // Launch safety check passes with valid route, blocks when route missing
        let groups = SegmentsCatalogModel.groupRoutesByScene([], scenePacks: manager.sceneRegistry.packs)
        #expect(groups.count == 2)
        #expect(groups.first?.attribution?.author.name == "CycleStop Open Contributors")
        #expect(manager.validateRideLaunchReadiness(targetRoute: groups.first?.defaultSegment, isSegmentSim: true).canStartRide == true)
        #expect(manager.validateRideLaunchReadiness(targetRoute: nil, isSegmentSim: true).canStartRide == false)

        // Second scene can be deleted independently without breaking short-climb fallback
        try FileManager.default.removeItem(at: packsRoot.appendingPathComponent("scene/hairpins"))
        let reducedIndex: [String: Any] = [
            "schemaVersion": "0.1.0",
            "packs": [
                ["source": "demo", "path": "scene/short-climb", "digest": dShort, "segmentId": "csp-synth-short-climb"],
                ["source": "demo", "path": "rider/basic", "digest": dRider],
                ["source": "demo", "path": "skin/slate", "digest": dSkin],
                ["source": "demo", "path": "hud/minimal", "digest": dHud]
            ]
        ]
        try JSONSerialization.data(withJSONObject: reducedIndex, options: [.sortedKeys])
            .write(to: root.appendingPathComponent("index.json"))
        let reloaded = OpenAssetPackLoader.loadBundledOpenPacks(openPacksRootURL: root)
        #expect(reloaded.packs.count == 4)
        let mgrAfterDelete = OpenPackRegistryManager(
            buildMode: .demo,
            bundledPacks: reloaded.packs,
            persistedSelections: [.scene: hairpinsKey]
        )
        #expect(mgrAfterDelete.sceneRegistry.activePack?.segmentId == "csp-synth-short-climb")
    }

    @Test("Security rejections: self-attestation, official without whitelist, bad contrast, HUD blur/rate, and synthetic segment unfiltered")
    func securityAndGuardrailRejections() throws {
        let root = try makeTempDir("sec")
        defer { try? FileManager.default.removeItem(at: root) }

        // 1. Self-attested official flag in manifest is rejected
        var selfAttested = baseManifest(type: "skin", id: "cn.example.spoof-skin", nameZh: "冒充官方", entry: "skin.json", capabilities: ["skin.tokens.v1"])
        selfAttested["isOfficial"] = true
        let spoofDir = root.appendingPathComponent("spoof")
        _ = try writePack(into: spoofDir, manifestBase: selfAttested, extraFiles: [("skin.json", "application/json", try makeSkinEntryData())])
        let spoofRes = OpenAssetPackLoader.validatePackDirectory(
            packDirURL: spoofDir,
            relativePath: "skin/spoof",
            source: .local,
            expectedDigest: nil,
            segmentId: nil,
            officialWhitelist: []
        )
        if case .failure(let diag) = spoofRes {
            #expect(diag.code == "SELF_ATTESTATION_FORBIDDEN")
        } else {
            Issue.record("Expected self-attestation rejection")
        }

        // 2. Official source without whitelist pin is rejected; with exact whitelist pin succeeds
        let officialDir = root.appendingPathComponent("official-skin")
        let officialDigest = try writePack(
            into: officialDir,
            manifestBase: baseManifest(type: "skin", id: "cn.cyclestop.official.skin-t1", nameZh: "官方精选皮肤", entry: "skin.json", capabilities: ["skin.tokens.v1"]),
            extraFiles: [("skin.json", "application/json", try makeSkinEntryData())]
        )
        let unpinned = OpenAssetPackLoader.validatePackDirectory(
            packDirURL: officialDir,
            relativePath: "skin/t1",
            source: .official,
            expectedDigest: officialDigest,
            segmentId: nil,
            officialWhitelist: []
        )
        if case .failure(let diag) = unpinned {
            #expect(diag.code == "OFFICIAL_WHITELIST_REJECTED")
        } else {
            Issue.record("Expected unpinned official pack rejection")
        }
        let pinned = OpenAssetPackLoader.validatePackDirectory(
            packDirURL: officialDir,
            relativePath: "skin/t1",
            source: .official,
            expectedDigest: officialDigest,
            segmentId: nil,
            officialWhitelist: [
                OfficialPackWhitelistEntry(type: .skin, id: "cn.cyclestop.official.skin-t1", version: "1.0.0", digest: officialDigest)
            ]
        )
        if case .success(let okPack) = pinned {
            #expect(okPack.source == .official)
        } else {
            Issue.record("Expected whitelisted official pack to validate")
        }

        // 3. Low-contrast skin rejected
        let lowContrastDir = root.appendingPathComponent("low-contrast")
        _ = try writePack(
            into: lowContrastDir,
            manifestBase: baseManifest(type: "skin", id: "cn.example.low-contrast", nameZh: "低对比度皮肤", entry: "skin.json", capabilities: ["skin.tokens.v1"]),
            extraFiles: [("skin.json", "application/json", try makeSkinEntryData(lightBg: "#EEEEEE", lightText: "#CCCCCC"))]
        )
        if case .failure(let diag) = OpenAssetPackLoader.validatePackDirectory(
            packDirURL: lowContrastDir, relativePath: "skin/lc", source: .local, expectedDigest: nil, segmentId: nil, officialWhitelist: []
        ) {
            #expect(diag.code == "SKIN_CONTRAST_FAILED")
        } else {
            Issue.record("Expected low contrast rejection")
        }

        // 4. HUD with blur > 0 or refreshHz > 10 rejected
        let blurHudDir = root.appendingPathComponent("blur-hud")
        _ = try writePack(
            into: blurHudDir,
            manifestBase: baseManifest(type: "hud", id: "cn.example.blur-hud", nameZh: "模糊HUD", entry: "hud.json", capabilities: ["hud.read.v1"]),
            extraFiles: [("hud.json", "application/json", try makeHudEntryData(refreshHz: 10, blurPx: 8))]
        )
        if case .failure(let diag) = OpenAssetPackLoader.validatePackDirectory(
            packDirURL: blurHudDir, relativePath: "hud/blur", source: .local, expectedDigest: nil, segmentId: nil, officialWhitelist: []
        ) {
            #expect(diag.code == "HUD_SAFETY_GUARDRAIL_FAILED")
        } else {
            Issue.record("Expected HUD blur rejection")
        }

        // 5. CatalogJsonParser no longer suppresses csp-synth-* by prefix
        let synthSegmentJson = """
        {
          "id": "csp-synth-short-climb",
          "name": "合成短坡",
          "metrics": { "distanceMeters": 1500, "totalAscentMeters": 87, "avgGradePercent": 5.8, "maxGradePercent": 7.8 },
          "profileGrid": { "stepMeters": 100, "yAltitudeMeters": [0, 20, 50, 87], "gradePercent": [3.5, 5.8, 6.5, 7.8] }
        }
        """
        let parsedRoute = CatalogJsonParser.parseSegmentRoute(jsonData: Data(synthSegmentJson.utf8))
        #expect(parsedRoute?.segmentId == "csp-synth-short-climb")
        #expect(CycleKit3dProtocolBuilder.canonicalWorldId(for: "csp-synth-short-climb") == "csp-synth-short-climb")
    }

    @Test("HudTelemetryProjector enforces <=10Hz throttle, monotonic timestamps, and zero vs missing vs stale vs disconnected")
    func hudTelemetryProjectionRules() {
        var projector = HudTelemetryProjector(maxRefreshHz: 10.0)
        #expect(projector.minIntervalMs >= 100)

        let zeroDelta = ParsedTelemetryDelta(
            seq: 1,
            powerW: 0,
            cadenceRpm: 0,
            heartRateBpm: 0,
            speedMps: 0.0,
            gradePct: 0.0,
            distanceM: 0.0,
            elapsedS: 12.0,
            powerIsFresh: true,
            cadenceIsFresh: true,
            hrIsFresh: true
        )
        let firstUpdated = projector.project(
            delta: zeroDelta,
            sampleTimestampMs: 1000,
            localElapsedSec: 12,
            totalDurationSec: 600,
            segmentTotalMeters: 1500,
            trainerConnected: true,
            hrConnected: true,
            isSegmentSim: true
        )
        #expect(firstUpdated == true)
        #expect(projector.currentSnapshot.formattedDisplayValue(forField: "powerW") == "0")
        #expect(projector.currentSnapshot.formattedDisplayValue(forField: "cadenceRpm") == "0")
        #expect(projector.currentSnapshot.formattedDisplayValue(forField: "elapsedSec") == "00:12")
        #expect(projector.currentSnapshot.formattedDisplayValue(forField: "speedKmh") == "0.0")

        // Out-of-order timestamp regression dropped cleanly
        let regressed = projector.project(
            delta: ParsedTelemetryDelta(seq: 2, powerW: 300, elapsedS: 10, powerIsFresh: true),
            sampleTimestampMs: 900,
            localElapsedSec: 10,
            totalDurationSec: 600,
            segmentTotalMeters: 1500,
            trainerConnected: true,
            hrConnected: true,
            isSegmentSim: true
        )
        #expect(regressed == false)
        #expect(projector.currentSnapshot.formattedDisplayValue(forField: "powerW") == "0")

        // Within 100ms (20Hz tick at +50ms) throttled cleanly
        let throttled = projector.project(
            delta: ParsedTelemetryDelta(seq: 3, powerW: 250, elapsedS: 13, powerIsFresh: true, cadenceIsFresh: true, hrIsFresh: true),
            sampleTimestampMs: 1050,
            localElapsedSec: 13,
            totalDurationSec: 600,
            segmentTotalMeters: 1500,
            trainerConnected: true,
            hrConnected: true,
            isSegmentSim: true
        )
        #expect(throttled == false)

        // At +120ms stale power & disconnected HR show missing placeholder `--`
        let staleUpdated = projector.project(
            delta: ParsedTelemetryDelta(seq: 4, powerW: 250, heartRateBpm: 0, speedMps: 8.5, elapsedS: 14, powerIsFresh: false, cadenceIsFresh: true, hrIsFresh: false),
            sampleTimestampMs: 1120,
            localElapsedSec: 14,
            totalDurationSec: 600,
            segmentTotalMeters: 1500,
            trainerConnected: true,
            hrConnected: false,
            isSegmentSim: true
        )
        #expect(staleUpdated == true)
        #expect(projector.currentSnapshot.powerW == .stale)
        #expect(projector.currentSnapshot.heartRateBpm == .disconnected)
        #expect(projector.currentSnapshot.formattedDisplayValue(forField: "powerW") == "--")
        #expect(projector.currentSnapshot.formattedDisplayValue(forField: "heartRateBpm") == "--")
    }

    @Test("Canonical packDigest matches packctl byte-for-byte across all 4 official spec valid vectors")
    func canonicalPackDigestMatchesPackctlValidVectors() throws {
        // Resolve repo root from #filePath -> apps/ios/Packages/CycleStopCore/Tests/CycleStopCoreTests/...
        let testFileURL = URL(fileURLWithPath: #filePath)
        let repoRoot = testFileURL
            .deletingLastPathComponent() // CycleStopCoreTests
            .deletingLastPathComponent() // Tests
            .deletingLastPathComponent() // CycleStopCore
            .deletingLastPathComponent() // Packages
            .deletingLastPathComponent() // ios
            .deletingLastPathComponent() // apps
            .deletingLastPathComponent() // repo root
        let vectorsRoot = repoRoot.appendingPathComponent("spec/asset-packs/v0.1/vectors/valid", isDirectory: true)
        guard FileManager.default.fileExists(atPath: vectorsRoot.path) else {
            return
        }

        let expected: [(dir: String, digest: String)] = [
            ("scene-minimal", "sha256:29739e36ab399dbe27bcbf09849d39043485d2b8d328d44e268d95c6c32e0542"),
            ("rider-minimal", "sha256:e3b7e1a6d7f40d1e289c2a8e36a5332436ff5d37926a16be498dbb6f7f2bf05d"),
            ("skin-community-creative", "sha256:b8539c6607f4a63d4e8a3525ba15ce26db37cdf724d27157c1d2aeaf79c24c18"),
            ("hud-minimal", "sha256:464ebd11a95c66fbd1c78e0b094f5d3251ad536be633a5aa458e86e41254c615")
        ]

        for item in expected {
            let dirURL = vectorsRoot.appendingPathComponent(item.dir, isDirectory: true)
            let result = OpenAssetPackLoader.validatePackDirectory(
                packDirURL: dirURL,
                relativePath: item.dir,
                source: .demo,
                expectedDigest: item.digest,
                segmentId: item.dir == "scene-minimal" ? "short-climb-01" : nil,
                officialWhitelist: []
            )
            switch result {
            case .success(let validated):
                #expect(validated.digest == item.digest)
            case .failure(let diag):
                Issue.record("Vector \(item.dir) failed validation: \(diag.code) — \(diag.messageZh)")
            }
        }
    }

    @Test("RiderPackRuntimeBinding emits mobile-3d config.riderPack for supported packs and omits unsupported local disk models")
    func riderPackRuntimeBindingProtocolContract() throws {
        let root = try makeTempDir("rider-wire")
        defer { try? FileManager.default.removeItem(at: root) }

        let demoDir = root.appendingPathComponent("demo-rider")
        let demoDigest = try writePack(
            into: demoDir,
            manifestBase: baseManifest(type: "rider", id: "cn.cyclestop.demo.rider.basic", nameZh: "基础几何骑手", entry: "rider.json", capabilities: ["rider.render.v1", "rider.avatar.v1"]),
            extraFiles: [("rider.json", "application/json", try makeRiderEntryData())]
        )
        let localDir = root.appendingPathComponent("local-rider")
        _ = try writePack(
            into: localDir,
            manifestBase: baseManifest(type: "rider", id: "cn.example.local.rider.custom", nameZh: "本地实验车手", entry: "rider.json", capabilities: ["rider.render.v1", "rider.avatar.v1"]),
            extraFiles: [("rider.json", "application/json", try makeRiderEntryData())]
        )

        let demoPack = try OpenAssetPackLoader.validatePackDirectory(
            packDirURL: demoDir, relativePath: "rider/basic", source: .demo, expectedDigest: demoDigest, segmentId: nil, officialWhitelist: []
        ).get()
        let localPack = try OpenAssetPackLoader.validatePackDirectory(
            packDirURL: localDir, relativePath: "rider/cn.example.local.rider.custom/1.0.0", source: .local, expectedDigest: nil, segmentId: nil, officialWhitelist: []
        ).get()

        let demoBinding = try #require(RiderPackRuntimeBinding.from(pack: demoPack))
        #expect(demoBinding.isViewportAssemblySupported == true)
        #expect(demoBinding.unsupportedReason == nil)

        let demoConfigJson = CycleKit3dProtocolBuilder.buildConfigMessageJson(
            worldId: "csp-synth-short-climb",
            qualityTier: 2,
            cameraMode: "chase",
            appearance: .default,
            riderPack: demoBinding
        )
        let demoCfgObj = try #require(JSONSerialization.jsonObject(with: Data(demoConfigJson.utf8)) as? [String: Any])
        let rpObj = try #require(demoCfgObj["riderPack"] as? [String: Any])
        #expect(rpObj["source"] as? String == "demo")
        #expect(rpObj["id"] as? String == "cn.cyclestop.demo.rider.basic")
        #expect(rpObj["version"] as? String == "1.0.0")
        #expect(rpObj["digest"] as? String == demoDigest)
        #expect(rpObj["path"] as? String == "rider/basic")
        #expect(rpObj["skeletonVersion"] as? String == "rider-skel-v1")
        #expect(rpObj["skeletonTier"] as? String == "standard")

        // Unsupported local disk rider pack must NOT falsely claim viewport assembly support or emit config.riderPack
        let localBinding = try #require(RiderPackRuntimeBinding.from(pack: localPack))
        #expect(localBinding.isViewportAssemblySupported == false)
        #expect(localBinding.unsupportedReason?.isEmpty == false)
        let localConfigJson = CycleKit3dProtocolBuilder.buildConfigMessageJson(
            worldId: "csp-synth-short-climb",
            qualityTier: 2,
            cameraMode: "chase",
            appearance: .default,
            riderPack: localBinding
        )
        let localCfgObj = try #require(JSONSerialization.jsonObject(with: Data(localConfigJson.utf8)) as? [String: Any])
        #expect(localCfgObj["riderPack"] == nil)

        // Official default (nil) must omit config.riderPack
        let officialConfigJson = CycleKit3dProtocolBuilder.buildConfigMessageJson(
            worldId: "csp-synth-short-climb",
            qualityTier: 2,
            cameraMode: "chase",
            appearance: .default,
            riderPack: nil
        )
        let officialCfgObj = try #require(JSONSerialization.jsonObject(with: Data(officialConfigJson.utf8)) as? [String: Any])
        #expect(officialCfgObj["riderPack"] == nil)
    }

    @Test("Hardening: duplicate JSON keys, pre-read size/count limits, and sandbox root symlink rejection")
    func loaderHardeningLimitsDuplicateKeysAndRootSymlink() throws {
        let root = try makeTempDir("loader-hardening")
        defer { try? FileManager.default.removeItem(at: root) }

        // 1. Duplicate JSON keys (including unicode-escaped duplicate key)
        #expect(OpenAssetPackLoader.hasDuplicateJsonKeys(in: Data(#"{"id":"a","id":"b"}"#.utf8)) == true)
        #expect(OpenAssetPackLoader.hasDuplicateJsonKeys(in: Data(#"{"id":"a","\u0069d":"b"}"#.utf8)) == true)
        #expect(OpenAssetPackLoader.hasDuplicateJsonKeys(in: Data(#"{"a":{"x":1,"y":2},"b":{"x":1,"y":2}}"#.utf8)) == false)

        // Duplicate key inside manifest.json must be rejected
        let dupPackDir = root.appendingPathComponent("dup-manifest", isDirectory: true)
        try FileManager.default.createDirectory(at: dupPackDir, withIntermediateDirectories: true)
        let dupManifestJson = #"{"schemaVersion":"0.1.0","type":"skin","id":"cn.test.dup","id":"cn.test.dup2"}"#
        try Data(dupManifestJson.utf8).write(to: dupPackDir.appendingPathComponent("manifest.json"))
        let dupRes = OpenAssetPackLoader.validatePackDirectory(
            packDirURL: dupPackDir,
            relativePath: "skin/dup",
            source: .local,
            expectedDigest: nil,
            segmentId: nil,
            officialWhitelist: []
        )
        if case .failure(let diag) = dupRes {
            #expect(diag.code == "DUPLICATE_JSON_KEY")
        } else {
            Issue.record("Expected DUPLICATE_JSON_KEY failure")
        }

        // 2. Oversized manifest (> 512 KiB) rejected before parsing
        let bigManifestDir = root.appendingPathComponent("big-manifest", isDirectory: true)
        try FileManager.default.createDirectory(at: bigManifestDir, withIntermediateDirectories: true)
        let bigData = Data(repeating: 0x20, count: OpenAssetPackLoader.maxManifestFileBytes + 64)
        try bigData.write(to: bigManifestDir.appendingPathComponent("manifest.json"))
        let bigRes = OpenAssetPackLoader.validatePackDirectory(
            packDirURL: bigManifestDir,
            relativePath: "skin/big",
            source: .local,
            expectedDigest: nil,
            segmentId: nil,
            officialWhitelist: []
        )
        if case .failure(let diag) = bigRes {
            #expect(diag.code == "MANIFEST_SIZE_EXCEEDED")
        } else {
            Issue.record("Expected MANIFEST_SIZE_EXCEEDED failure")
        }

        // 3. Oversized skin asset (> 1 MiB domain budget) rejected before reading payload
        let bigSkinDir = root.appendingPathComponent("big-skin-asset", isDirectory: true)
        try FileManager.default.createDirectory(at: bigSkinDir, withIntermediateDirectories: true)
        let skinData = try makeSkinEntryData()
        let bigBlob = Data(repeating: 0x41, count: OpenAssetPackLoader.maxUncompressedPackBytes(for: .skin) + 1024)
        _ = try writePack(
            into: bigSkinDir,
            manifestBase: baseManifest(type: "skin", id: "cn.test.bigskin", nameZh: "超限皮肤", entry: "skin.json", capabilities: ["skin.tokens.v1"]),
            extraFiles: [
                ("skin.json", "application/json", skinData),
                ("notes.txt", "text/plain", bigBlob)
            ]
        )
        let bigSkinRes = OpenAssetPackLoader.validatePackDirectory(
            packDirURL: bigSkinDir,
            relativePath: "skin/bigskin",
            source: .local,
            expectedDigest: nil,
            segmentId: nil,
            officialWhitelist: []
        )
        if case .failure(let diag) = bigSkinRes {
            #expect(diag.code == "PACK_SIZE_LIMIT_EXCEEDED")
        } else {
            Issue.record("Expected PACK_SIZE_LIMIT_EXCEEDED failure")
        }

        // 4. Sandbox root symlink itself MUST be rejected
        let realSandbox = root.appendingPathComponent("real-sandbox", isDirectory: true)
        try FileManager.default.createDirectory(at: realSandbox, withIntermediateDirectories: true)
        let symlinkSandbox = root.appendingPathComponent("symlink-sandbox", isDirectory: true)
        try FileManager.default.createSymbolicLink(at: symlinkSandbox, withDestinationURL: realSandbox)
        let symLocal = OpenAssetPackLoader.loadLocalSandboxPacks(localPacksRootURL: symlinkSandbox)
        #expect(symLocal.packs.isEmpty)
        #expect(symLocal.diagnostics.contains { $0.code == "SYMLINK_REJECTED" })

        let symBundled = OpenAssetPackLoader.loadBundledOpenPacks(openPacksRootURL: symlinkSandbox)
        #expect(symBundled.packs.isEmpty)
        #expect(symBundled.diagnostics.contains { $0.code == "SYMLINK_REJECTED" })
    }

    @Test("Official mode keeps defaults unselected, blocks unsupported local rider selection, and launch gate rejects non-finite or unregistered routes")
    func officialDefaultsUnsupportedRiderAndLaunchSafetyGate() throws {
        let root = try makeTempDir("official-and-launch-gate")
        defer { try? FileManager.default.removeItem(at: root) }

        let packsRoot = root.appendingPathComponent("packs", isDirectory: true)
        let dShort = try writePack(
            into: packsRoot.appendingPathComponent("scene/short-climb"),
            manifestBase: baseManifest(type: "scene", id: "cn.cyclestop.demo.scene.short-climb", nameZh: "示范短坡", entry: "scene.json", capabilities: ["scene.render.v1", "scene.route.v1"]),
            extraFiles: [("scene.json", "application/json", try makeSceneEntryData(worldId: "synthetic-short-climb", segId: "csp-synth-short-climb", nameZh: "示范短坡"))]
        )
        let dHairpins = try writePack(
            into: packsRoot.appendingPathComponent("scene/hairpins"),
            manifestBase: baseManifest(type: "scene", id: "cn.cyclestop.demo.scene.hairpins", nameZh: "高山发卡弯", entry: "scene.json", capabilities: ["scene.render.v1", "scene.route.v1"]),
            extraFiles: [("scene.json", "application/json", try makeSceneEntryData(worldId: "synthetic-alpine-hairpins", segId: "csp-synth-alpine-hairpins", nameZh: "高山发卡弯"))]
        )
        let dRider = try writePack(
            into: packsRoot.appendingPathComponent("rider/basic"),
            manifestBase: baseManifest(type: "rider", id: "cn.cyclestop.demo.rider.basic", nameZh: "基础几何骑手", entry: "rider.json", capabilities: ["rider.render.v1", "rider.avatar.v1"]),
            extraFiles: [("rider.json", "application/json", try makeRiderEntryData())]
        )
        let dSkin = try writePack(
            into: packsRoot.appendingPathComponent("skin/slate"),
            manifestBase: baseManifest(type: "skin", id: "cn.cyclestop.demo.skin.slate", nameZh: "深石板", entry: "skin.json", capabilities: ["skin.tokens.v1"]),
            extraFiles: [("skin.json", "application/json", try makeSkinEntryData())]
        )
        let dHud = try writePack(
            into: packsRoot.appendingPathComponent("hud/minimal"),
            manifestBase: baseManifest(type: "hud", id: "cn.cyclestop.demo.hud.minimal", nameZh: "极简 HUD", entry: "hud.json", capabilities: ["hud.layout.v1", "hud.telemetry.readonly.v1"]),
            extraFiles: [("hud.json", "application/json", try makeHudEntryData())]
        )
        let indexObj: [String: Any] = [
            "schemaVersion": "0.1.0",
            "packs": [
                ["source": "demo", "path": "scene/short-climb", "digest": dShort, "segmentId": "csp-synth-short-climb"],
                ["source": "demo", "path": "scene/hairpins", "digest": dHairpins, "segmentId": "csp-synth-alpine-hairpins"],
                ["source": "demo", "path": "rider/basic", "digest": dRider],
                ["source": "demo", "path": "skin/slate", "digest": dSkin],
                ["source": "demo", "path": "hud/minimal", "digest": dHud]
            ]
        ]
        try JSONSerialization.data(withJSONObject: indexObj, options: [.sortedKeys])
            .write(to: root.appendingPathComponent("index.json"))

        // Local unsupported rider pack
        let localRoot = root.appendingPathComponent("local", isDirectory: true)
        _ = try writePack(
            into: localRoot.appendingPathComponent("rider/cn.community.local.rider/1.0.0"),
            manifestBase: baseManifest(type: "rider", id: "cn.community.local.rider", nameZh: "本地实验车手", entry: "rider.json", capabilities: ["rider.render.v1", "rider.avatar.v1"]),
            extraFiles: [("rider.json", "application/json", try makeRiderEntryData())]
        )

        let bundled = OpenAssetPackLoader.loadBundledOpenPacks(openPacksRootURL: root)
        let local = OpenAssetPackLoader.loadLocalSandboxPacks(localPacksRootURL: localRoot)
        let localRider = try #require(local.packs.first(where: { $0.type == .rider }))

        // 1. Official mode does NOT auto-select demo skin / HUD / rider / scene
        var officialMgr = OpenPackRegistryManager(
            buildMode: .official,
            bundledPacks: bundled.packs,
            localPacks: local.packs
        )
        #expect(officialMgr.sceneRegistry.activePack == nil)
        #expect(officialMgr.riderRegistry.activePack == nil)
        #expect(officialMgr.themeRegistry.activePack == nil)
        #expect(officialMgr.hudRegistry.activePack == nil)
        #expect(officialMgr.activeRiderPackRuntimeBinding == nil)

        // Unsupported local rider pack MUST be rejected when selected
        let unsupportedDiag = officialMgr.selectPack(localRider.selectionKey)
        #expect(unsupportedDiag?.code == "RIDER_VIEWPORT_UNSUPPORTED")
        #expect(officialMgr.riderRegistry.activePack == nil)

        // Explicit selection of supported demo skin works and clearSelection restores official default
        let demoSkin = try #require(officialMgr.themeRegistry.packs.first(where: { $0.source == .demo }))
        #expect(officialMgr.selectPack(demoSkin.selectionKey) == nil)
        #expect(officialMgr.themeRegistry.activePack?.selectionKey == demoSkin.selectionKey)
        #expect(officialMgr.clearSelection(for: .skin) == nil)
        #expect(officialMgr.themeRegistry.activePack == nil)

        // 2. Demo mode launch gate rejects non-finite geometry and unregistered/deleted routes
        let demoMgr = OpenPackRegistryManager(
            buildMode: .demo,
            bundledPacks: bundled.packs.filter { $0.segmentId != "csp-synth-alpine-hairpins" }
        )
        #expect(demoMgr.sceneRegistry.packs.count == 1)

        // Non-finite elevation / distance route must be blocked
        let shortPack = try #require(demoMgr.sceneRegistry.packs.first)
        let nanRoute = CatalogRoute(
            id: "csp-synth-short-climb",
            worldId: "csp-synth-short-climb",
            segmentId: "csp-synth-short-climb",
            title: "NaN Route",
            region: "demo",
            distanceMeters: 1500,
            elevationGainMeters: 87,
            avgGradePct: Double.nan,
            maxGradePct: 5.8,
            profileElevation: [100.0, Double.infinity],
            packSource: .demo,
            packSelectionKey: shortPack.selectionKey
        )
        let nanReadiness = demoMgr.validateRideLaunchReadiness(targetRoute: nanRoute, isSegmentSim: true)
        #expect(nanReadiness.canStartRide == false)
        #expect(nanReadiness.blockingDiagnostics.contains { $0.code == "SAFETY_ROUTE_GEOMETRY_INVALID" })

        // Deleted hairpins route is NOT in current sceneRegistry -> must be blocked
        let staleHairpinsRoute = CatalogRoute(
            id: "csp-synth-alpine-hairpins",
            worldId: "csp-synth-alpine-hairpins",
            segmentId: "csp-synth-alpine-hairpins",
            title: "Stale Hairpins",
            region: "demo",
            distanceMeters: 4500,
            elevationGainMeters: 351,
            avgGradePct: 7.8,
            maxGradePct: 7.9,
            profileElevation: [300.0, 651.0],
            packSource: .demo
        )
        let staleReadiness = demoMgr.validateRideLaunchReadiness(targetRoute: staleHairpinsRoute, isSegmentSim: true)
        #expect(staleReadiness.canStartRide == false)
        #expect(staleReadiness.blockingDiagnostics.contains { $0.code == "SAFETY_ROUTE_NOT_IN_REGISTRY" })

        // allowDemoSceneEntryFallback: false must NOT fabricate a demo group when generated segment JSON is missing
        let strictGroups = SegmentsCatalogModel.groupRoutesByScene(
            [],
            scenePacks: demoMgr.sceneRegistry.packs,
            allowDemoSceneEntryFallback: false
        )
        #expect(strictGroups.isEmpty)

        // 3. RideSessionCommandBuilder resolves open-packs/segments/<id>.json and checks embedded ID
        let resOk = RideSessionCommandBuilder.resolveCreateParams(
            isSegmentSim: true,
            workout: nil,
            workoutId: nil,
            segmentId: "csp-synth-short-climb",
            title: "Short Climb",
            ftpWatts: 250,
            intensityPercent: 100,
            trainerDifficultyPercent: 100,
            controlMode: "sim",
            riderWeightKg: 70,
            loadBundledJson: { path in
                guard path == "open-packs/segments/csp-synth-short-climb.json" else { return nil }
                return ["schemaVersion": 2, "id": "csp-synth-short-climb", "name": "Short Climb"]
            },
            loadManifestWorkoutFiles: { [] },
            loadOfficialCacheData: { nil }
        )
        #expect(resOk.ok == true)
        #expect(resOk.launchKind == "segment")

        let resMismatch = RideSessionCommandBuilder.resolveCreateParams(
            isSegmentSim: true,
            workout: nil,
            workoutId: nil,
            segmentId: "csp-synth-short-climb",
            routePackSource: .demo,
            title: "Short Climb",
            ftpWatts: 250,
            intensityPercent: 100,
            trainerDifficultyPercent: 100,
            controlMode: "sim",
            riderWeightKg: 70,
            loadBundledJson: { _ in ["schemaVersion": 2, "id": "wrong-id"] },
            loadManifestWorkoutFiles: { [] },
            loadOfficialCacheData: { nil }
        )
        #expect(resMismatch.ok == false)
        #expect(resMismatch.errorCode == "SEGMENT_ID_MISMATCH")
    }

    @Test("Local scene isolation from catalog preview through launch & recovery: same-ID and distinct-ID local scenes never borrow bundled v2 or shadow built-ins")
    func localSceneLaunchIsolationSameIdDistinctIdAndBuiltInDemoSuccess() throws {
        let root = try makeTempDir("local-launch-isolation")
        defer { try? FileManager.default.removeItem(at: root) }

        let packsRoot = root.appendingPathComponent("packs", isDirectory: true)
        let dShort = try writePack(
            into: packsRoot.appendingPathComponent("scene/short-climb"),
            manifestBase: baseManifest(type: "scene", id: "cn.cyclestop.demo.scene.short-climb", nameZh: "示范短坡", entry: "scene.json", capabilities: ["scene.render.v1", "scene.route.v1"]),
            extraFiles: [("scene.json", "application/json", try makeSceneEntryData(worldId: "synthetic-short-climb", segId: "csp-synth-short-climb", nameZh: "示范短坡"))]
        )
        let dHairpins = try writePack(
            into: packsRoot.appendingPathComponent("scene/hairpins"),
            manifestBase: baseManifest(type: "scene", id: "cn.cyclestop.demo.scene.hairpins", nameZh: "高山发卡弯", entry: "scene.json", capabilities: ["scene.render.v1", "scene.route.v1"]),
            extraFiles: [("scene.json", "application/json", try makeSceneEntryData(worldId: "synthetic-alpine-hairpins", segId: "csp-synth-alpine-hairpins", nameZh: "高山发卡弯"))]
        )
        let dHud = try writePack(
            into: packsRoot.appendingPathComponent("hud/minimal"),
            manifestBase: baseManifest(type: "hud", id: "cn.cyclestop.demo.hud.minimal", nameZh: "极简 HUD", entry: "hud.json", capabilities: ["hud.layout.v1", "hud.telemetry.readonly.v1"]),
            extraFiles: [("hud.json", "application/json", try makeHudEntryData())]
        )
        let idxObj: [String: Any] = [
            "schemaVersion": "0.1.0",
            "packs": [
                ["source": "demo", "path": "scene/short-climb", "digest": dShort, "segmentId": "csp-synth-short-climb"],
                ["source": "demo", "path": "scene/hairpins", "digest": dHairpins, "segmentId": "csp-synth-alpine-hairpins"],
                ["source": "demo", "path": "hud/minimal", "digest": dHud]
            ]
        ]
        try JSONSerialization.data(withJSONObject: idxObj, options: [.sortedKeys])
            .write(to: root.appendingPathComponent("index.json"))

        // Three local sandbox scenes: colliding with demo short-climb, colliding with official longjing, and distinct ID
        let localRoot = root.appendingPathComponent("local", isDirectory: true)
        _ = try writePack(
            into: localRoot.appendingPathComponent("scene/cn.local.collide.short-climb/1.0.0"),
            manifestBase: baseManifest(type: "scene", id: "cn.local.collide.short-climb", nameZh: "本地同名短坡", entry: "scene.json", capabilities: ["scene.render.v1", "scene.route.v1"]),
            extraFiles: [("scene.json", "application/json", try makeSceneEntryData(worldId: "csp-synth-short-climb", segId: "csp-synth-short-climb", nameZh: "本地同名短坡"))]
        )
        _ = try writePack(
            into: localRoot.appendingPathComponent("scene/cn.local.collide.longjing/1.0.0"),
            manifestBase: baseManifest(type: "scene", id: "cn.local.collide.longjing", nameZh: "本地同名龙井", entry: "scene.json", capabilities: ["scene.render.v1", "scene.route.v1"]),
            extraFiles: [("scene.json", "application/json", try makeSceneEntryData(worldId: "longjing", segId: "csp-synth-short-climb", nameZh: "本地同名龙井"))]
        )
        _ = try writePack(
            into: localRoot.appendingPathComponent("scene/cn.local.custom.climb/1.0.0"),
            manifestBase: baseManifest(type: "scene", id: "cn.local.custom.climb", nameZh: "本地独立爬坡", entry: "scene.json", capabilities: ["scene.render.v1", "scene.route.v1"]),
            extraFiles: [("scene.json", "application/json", try makeSceneEntryData(worldId: "local-custom-world", segId: "local-custom-climb", nameZh: "本地独立爬坡"))]
        )

        let bundled = OpenAssetPackLoader.loadBundledOpenPacks(openPacksRootURL: root)
        let local = OpenAssetPackLoader.loadLocalSandboxPacks(localPacksRootURL: localRoot)
        let mgr = OpenPackRegistryManager(buildMode: .demo, bundledPacks: bundled.packs, localPacks: local.packs)

        // Built-in official + demo routes coexist with local routes without shadowing
        let demoShortPack = try #require(mgr.sceneRegistry.packs.first { $0.source == .demo && $0.segmentId == "csp-synth-short-climb" })
        let demoHairpinsPack = try #require(mgr.sceneRegistry.packs.first { $0.source == .demo && $0.segmentId == "csp-synth-alpine-hairpins" })
        let demoShortRoute = CatalogRoute(
            id: "csp-synth-short-climb",
            worldId: "csp-synth-short-climb",
            segmentId: "csp-synth-short-climb",
            title: "合成·短坡",
            region: "示范内置",
            distanceMeters: 1500,
            elevationGainMeters: 87,
            avgGradePct: 5.8,
            maxGradePct: 5.9,
            profileElevation: [100, 187],
            packSource: .demo,
            attribution: demoShortPack.attribution,
            packSelectionKey: demoShortPack.selectionKey
        )
        let demoHairpinsRoute = CatalogRoute(
            id: "csp-synth-alpine-hairpins",
            worldId: "csp-synth-alpine-hairpins",
            segmentId: "csp-synth-alpine-hairpins",
            title: "合成·高山九道弯",
            region: "示范内置",
            distanceMeters: 4500,
            elevationGainMeters: 351,
            avgGradePct: 7.8,
            maxGradePct: 7.9,
            profileElevation: [300, 651],
            packSource: .demo,
            attribution: demoHairpinsPack.attribution,
            packSelectionKey: demoHairpinsPack.selectionKey
        )
        let localRoutes = local.packs.flatMap { CatalogJsonParser.buildRoutesFromScenePack($0) }
        let groups = SegmentsCatalogModel.groupRoutesByScene(
            [demoShortRoute, demoHairpinsRoute] + localRoutes,
            scenePacks: mgr.sceneRegistry.packs,
            allowDemoSceneEntryFallback: false
        )
        // 2 built-in demo scenes + 3 local previewable scenes = 5 distinct groups, zero shadowing!
        #expect(groups.count == 5)
        #expect(Set(groups.map(\.sceneId)).count == 5)
        #expect(groups.contains { $0.sceneId == "csp-synth-short-climb" && $0.packSource == .demo })
        #expect(groups.contains { $0.sceneId == "csp-synth-alpine-hairpins" && $0.packSource == .demo })
        let localGroups = groups.filter { $0.packSource == .local }
        #expect(localGroups.count == 3)
        #expect(localGroups.allSatisfy { $0.attribution != nil })

        // Pre-launch safety gate blocks ALL local scenes (same-ID and distinct-ID) with LOCAL_SCENE_V2_SEGMENT_UNAVAILABLE
        for lg in localGroups {
            let r = mgr.validateRideLaunchReadiness(targetRoute: lg.defaultSegment, isSegmentSim: true)
            #expect(r.canStartRide == false)
            #expect(r.blockingDiagnostics.contains { $0.code == "LOCAL_SCENE_V2_SEGMENT_UNAVAILABLE" })
        }

        // Engine resolveCreateParams blocks ALL local scenes (same-ID demo, same-ID official, distinct-ID) WITHOUT ever loading bundled JSON!
        for segId in ["csp-synth-short-climb", "csp-synth-short-climb", "local-custom-climb"] {
            var bundledLookupCount = 0
            let res = RideSessionCommandBuilder.resolveCreateParams(
                isSegmentSim: true,
                workout: nil,
                workoutId: nil,
                segmentId: segId,
                routePackSource: .local,
                title: "Local Scene",
                ftpWatts: 250,
                intensityPercent: 100,
                trainerDifficultyPercent: 100,
                controlMode: "sim",
                riderWeightKg: 70,
                loadBundledJson: { _ in
                    bundledLookupCount += 1
                    return ["schemaVersion": 2, "id": segId, "name": "Bundled"]
                },
                loadManifestWorkoutFiles: { [] },
                loadOfficialCacheData: { nil }
            )
            #expect(res.ok == false)
            #expect(res.errorCode == "LOCAL_SCENE_V2_SEGMENT_UNAVAILABLE")
            #expect(bundledLookupCount == 0)
        }

        // Built-in demo short-climb & hairpins succeed normally and strictly resolve open-packs/segments/<id>.json
        for segId in ["csp-synth-short-climb", "csp-synth-alpine-hairpins"] {
            var requestedPaths: [String] = []
            let res = RideSessionCommandBuilder.resolveCreateParams(
                isSegmentSim: true,
                workout: nil,
                workoutId: nil,
                segmentId: segId,
                routePackSource: .demo,
                title: segId,
                ftpWatts: 250,
                intensityPercent: 100,
                trainerDifficultyPercent: 100,
                controlMode: "sim",
                riderWeightKg: 70,
                loadBundledJson: { path in
                    requestedPaths.append(path)
                    guard path == "open-packs/segments/\(segId).json" else { return nil }
                    return ["schemaVersion": 2, "id": segId, "name": segId]
                },
                loadManifestWorkoutFiles: { [] },
                loadOfficialCacheData: { nil }
            )
            #expect(res.ok == true)
            #expect(requestedPaths == ["open-packs/segments/\(segId).json"])
        }
    }

    @Test("M1-C: RigSim config builder, offline guest cloud defaults, opt-in cloud contract, and neutral demo garage naming")
    func m1cRigSimConfigOfflineCloudAndNeutralDemoGarage() throws {
        // 1. Adapter defaults: demo -> rigsim, official -> ble
        #expect(CycleKitBleAdapterMode.defaultMode(for: .demo) == .rigsim)
        #expect(CycleKitBleAdapterMode.defaultMode(for: .official) == .ble)
        #expect(RigSimDeviceConstants.trainerDeviceId == "rigsim:ftms-trainer-01")
        #expect(RigSimDeviceConstants.hrDeviceId == "rigsim:hr-strap-01")
        #expect(RigSimDeviceConstants.isRigSimDeviceId("rigsim:ftms-trainer-01") == true)
        #expect(RigSimDeviceConstants.isRigSimDeviceId("AA:BB:CC:DD:EE:FF") == false)

        // 2. Host safety limits remain strictly -10.0..=+20.0 (never widened to ±25)
        #expect(CycleKitRuntimeConfigBuilder.defaultMaxErgWatts == 400)
        #expect(CycleKitRuntimeConfigBuilder.defaultMinSimGradePercent == -10.0)
        #expect(CycleKitRuntimeConfigBuilder.defaultMaxSimGradePercent == 20.0)

        let rigsimJson = CycleKitRuntimeConfigBuilder.buildRuntimeConfigJson(adapter: .rigsim, rigsimAutoConnect: true)
        let rigsimObj = try #require(JSONSerialization.jsonObject(with: Data(rigsimJson.utf8)) as? [String: Any])
        #expect(rigsimObj["schemaVersion"] as? Int == 2)
        #expect(rigsimObj["adapter"] as? String == "rigsim")
        #expect((rigsimObj["rigsim"] as? [String: Any])?["autoConnect"] as? Bool == true)

        let bleJson = CycleKitRuntimeConfigBuilder.buildRuntimeConfigJson(adapter: .ble)
        let bleObj = try #require(JSONSerialization.jsonObject(with: Data(bleJson.utf8)) as? [String: Any])
        #expect(bleObj["adapter"] == nil)

        // 3. Offline guest cloud config defaults empty in demo; opt-in enables standard endpoints; official stays intact
        let demoDefault = CloudRuntimeConfiguration.resolve(buildMode: .demo)
        #expect(demoDefault.isCloudEnabled == false)
        #expect(demoDefault.platformOrigin == nil)
        #expect(demoDefault.apiOrigin == nil)

        let demoOptIn = CloudRuntimeConfiguration.resolve(
            buildMode: .demo,
            customPlatformOrigin: "https://community.example.invalid",
            customApiOrigin: "https://api.community.example.invalid"
        )
        #expect(demoOptIn.isCloudEnabled == true)
        #expect(demoOptIn.platformOrigin == "https://community.example.invalid")
        #expect(demoOptIn.apiOrigin == "https://api.community.example.invalid")

        let officialDefault = CloudRuntimeConfiguration.resolve(buildMode: .official)
        #expect(officialDefault.isCloudEnabled == !CycleKitAuthConstants.defaultPlatformOrigin.isEmpty)

        // 4. ObservableNetworkActivityCounter tracks calls cleanly
        let counter = ObservableNetworkActivityCounter()
        #expect(counter.totalCalls == 0)
        counter.record(.oauth)
        counter.record(.fitUpload)
        #expect(counter.count(for: .oauth) == 1)
        #expect(counter.count(for: .fitUpload) == 1)
        #expect(counter.totalCalls == 2)
        counter.reset()
        #expect(counter.totalCalls == 0)

        // 5. Demo garage neutral naming vs official naming preservation
        let forbiddenDemoTokens = ["流云极白", "曜石电光青", "破风", "轻羽", "6-DC"]
        for name in RiderGarageCatalogSpec.kits(for: .demo).map(\.label) + RiderGarageCatalogSpec.bikes(for: .demo).map(\.label) {
            for tok in forbiddenDemoTokens {
                #expect(!name.contains(tok))
            }
        }
        #expect(RiderGarageCatalogSpec.bike(for: "aero-ssr-lite", buildMode: .official).label == "CycleStop 破风")
    }
}
