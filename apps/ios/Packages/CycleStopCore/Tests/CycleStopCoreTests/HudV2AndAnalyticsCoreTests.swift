import CryptoKit
import Foundation
import Testing
@testable import CycleStopCore

@Suite("Build 904 Phase 1: HUD v0.2 Primitives, Skin v0.2 Loader & Zero-PII Analytics")
struct HudV2AndAnalyticsCoreTests {

    private func sha256Hex(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    private func makeMinimalWebP(width: Int, height: Int) -> Data {
        var bytes: [UInt8] = Array("RIFF".utf8)
        let wM1 = width - 1
        let hM1 = height - 1
        let vp8xPayload: [UInt8] = [
            0, 0, 0, 0,
            UInt8(wM1 & 0xFF), UInt8((wM1 >> 8) & 0xFF), UInt8((wM1 >> 16) & 0xFF),
            UInt8(hM1 & 0xFF), UInt8((hM1 >> 8) & 0xFF), UInt8((hM1 >> 16) & 0xFF)
        ]
        var body: [UInt8] = Array("WEBP".utf8)
        body.append(contentsOf: Array("VP8X".utf8))
        let pLen = UInt32(vp8xPayload.count)
        body.append(contentsOf: [UInt8(pLen & 0xFF), UInt8((pLen >> 8) & 0xFF), UInt8((pLen >> 16) & 0xFF), UInt8((pLen >> 24) & 0xFF)])
        body.append(contentsOf: vp8xPayload)
        let bLen = UInt32(body.count)
        bytes.append(contentsOf: [UInt8(bLen & 0xFF), UInt8((bLen >> 8) & 0xFF), UInt8((bLen >> 16) & 0xFF), UInt8((bLen >> 24) & 0xFF)])
        bytes.append(contentsOf: body)
        return Data(bytes)
    }

    @Test("HUD v0.2 authoritative color scales, inclinometer saturation, and stale/disconnected extinguishing")
    func hudV2ColorScalesAndGeometry() {
        #expect(HudV2ColorScales.powerZone(for: 110, ftpW: 260).code == "Z1")
        #expect(HudV2ColorScales.powerZone(for: 255, ftpW: 260).code == "Z4")
        #expect(HudV2ColorScales.powerZone(for: 450, ftpW: 260).code == "Z7")

        #expect(HudV2ColorScales.hrZone(for: 98, maxHrBpm: 190).code == "HR0")
        #expect(HudV2ColorScales.hrZone(for: 168, maxHrBpm: 190).code == "HR4")
        #expect(HudV2ColorScales.hrZone(for: 185, maxHrBpm: 190).code == "HR5")

        #expect(HudV2ColorScales.climbProColorHex(for: -3) == 0x38BDF8)
        #expect(HudV2ColorScales.climbProColorHex(for: 6.4) == 0xF97316)
        #expect(HudV2ColorScales.climbProColorHex(for: 14.0) == 0xC026D3)

        #expect(abs(HudV2ColorScales.inclinometerAngleDeg(for: 6.2) - 3.55) < 0.05)
        #expect(HudV2ColorScales.inclinometerAngleDeg(for: 60) == 20.0)
        #expect(HudV2ColorScales.inclinometerAngleDeg(for: -60) == -20.0)

        // Diagonal bar and sparkline extinguish completely on disconnected/stale
        #expect(HudV2ColorScales.litDiagonalSegments(state: .value(27.5), scaleMax: 55, segments: 16) == 8)
        #expect(HudV2ColorScales.litDiagonalSegments(state: .value(0), scaleMax: 55, segments: 16) == 0)
        #expect(HudV2ColorScales.litDiagonalSegments(state: .disconnected, scaleMax: 55, segments: 16) == 0)
        #expect(HudV2ColorScales.litDiagonalSegments(state: .stale, scaleMax: 55, segments: 16) == 0)

        let livePts = HudV2ColorScales.normalizedSparklinePoints(
            state: .value(160),
            history: [140, 148, 155, 160],
            maxSamples: 16
        )
        #expect(livePts.count == 4)
        #expect(HudV2ColorScales.normalizedSparklinePoints(state: .disconnected, history: [140, 150, 160], maxSamples: 16).isEmpty)
        #expect(HudV2ColorScales.normalizedSparklinePoints(state: .stale, history: [140, 150, 160], maxSamples: 16).isEmpty)
    }

    @Test("OpenAssetPackLoader validates Skin v0.2 heroArtworkRef & scrimStops and rejects oversized/escaped artwork")
    func skinV2LoaderAndResolver() throws {
        let tmpDir = FileManager.default.temporaryDirectory.appendingPathComponent("cs-skin-v2-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: tmpDir.appendingPathComponent("assets"), withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tmpDir) }

        let heroData = makeMinimalWebP(width: 1440, height: 810)
        let heroURL = tmpDir.appendingPathComponent("assets/hero.webp")
        try heroData.write(to: heroURL)

        let skinJson = """
        {
          "schemaVersion": "0.2.0",
          "heroArtworkRef": "assets/hero.webp",
          "scrimStops": {
            "angleDeg": 94,
            "stops": [
              { "position": 0.0, "color": "rgba(246, 245, 240, 0.92)" },
              { "position": 0.5, "color": "rgba(246, 245, 240, 0.25)" },
              { "position": 0.8, "color": "rgba(246, 245, 240, 0)" }
            ]
          },
          "modes": {
            "light": {
              "window.background": "#F6F5F0",
              "surface.primary": "#FFFFFF",
              "text.primary": "#12151B",
              "text.secondary": "#4E5664",
              "accent.primary": "#D43326",
              "border.subtle": "#DFDBD0"
            },
            "dark": {
              "window.background": "#0B0F16",
              "surface.primary": "#151C28",
              "text.primary": "#F2F1EC",
              "text.secondary": "#A6B2C6",
              "accent.primary": "#F0C36D",
              "border.subtle": "#263245"
            }
          },
          "typography": {
            "systemFontRole": "system-sans",
            "bodyFontSizePx": 15,
            "headingFontSizePx": 22,
            "captionFontSizePx": 12,
            "supportsTextScale": true
          },
          "metrics": { "radiusSmPx": 6, "radiusMdPx": 12, "radiusLgPx": 16, "spacingUnitPx": 8 },
          "touchTargets": { "desktopMinPx": 36, "ipadosMinPt": 44, "androidMinDp": 48, "pauseEndSpacingDp": 14 },
          "protectedSurfaces": {
            "respectEmergencyUnloadZone": true,
            "respectLegalAndConsentZones": true,
            "respectBrandAndSystemAlerts": true,
            "respectRidingHudIsolation": true
          }
        }
        """
        let skinData = Data(skinJson.utf8)
        try skinData.write(to: tmpDir.appendingPathComponent("skin.json"))

        let manifestJson = """
        {
          "schemaVersion": "0.2.0",
          "type": "skin",
          "id": "cn.cyclestop.test.skin-v2",
          "version": "0.2.0",
          "engineApi": ">=1.0.0 <2.0.0",
          "name": { "zh-CN": "测试 v0.2 皮肤", "en": "Test v0.2 Skin" },
          "entry": "skin.json",
          "targetZone": "community",
          "capabilities": ["skin.tokens.v1", "skin.artwork.v2"],
          "license": "Apache-2.0",
          "author": { "name": "CycleStop Contributors" },
          "contributors": [],
          "files": [
            { "path": "assets/hero.webp", "mediaType": "image/webp", "bytes": \(heroData.count), "sha256": "\(sha256Hex(heroData))", "rights": "r1" },
            { "path": "skin.json", "mediaType": "application/json", "bytes": \(skinData.count), "sha256": "\(sha256Hex(skinData))", "rights": "r1" }
          ],
          "rights": [
            { "id": "r1", "source": "original", "holder": "CycleStop Contributors", "license": "Apache-2.0", "redistributionScope": "community-distribution" }
          ]
        }
        """
        try Data(manifestJson.utf8).write(to: tmpDir.appendingPathComponent("manifest.json"))

        let result = OpenAssetPackLoader.validatePackDirectory(
            packDirURL: tmpDir,
            relativePath: "skin/test-v2",
            source: .local,
            expectedDigest: nil,
            segmentId: nil,
            officialWhitelist: []
        )
        switch result {
        case .success(let pack):
            let resolved = ResolvedSkinV2Presentation.resolve(from: pack)
            #expect(resolved?.heroArtworkRelativeRef == "assets/hero.webp")
            #expect(resolved?.heroArtworkURL?.lastPathComponent == "hero.webp")
            #expect(resolved?.scrimAngleDeg == 94)
            #expect(resolved?.scrimStops.count == 3)
        case .failure(let diag):
            Issue.record("Expected valid v0.2 skin pack, got \(diag.code): \(diag.messageZh)")
        }

        // Oversized WebP dimensions (2560x1440 > 2048px) must be rejected
        let bigHero = makeMinimalWebP(width: 2560, height: 1440)
        try bigHero.write(to: heroURL)
        let badManifest = manifestJson
            .replacingOccurrences(of: "\(heroData.count)", with: "\(bigHero.count)")
            .replacingOccurrences(of: sha256Hex(heroData), with: sha256Hex(bigHero))
        try Data(badManifest.utf8).write(to: tmpDir.appendingPathComponent("manifest.json"))
        let badResult = OpenAssetPackLoader.validatePackDirectory(
            packDirURL: tmpDir,
            relativePath: "skin/test-v2",
            source: .local,
            expectedDigest: nil,
            segmentId: nil,
            officialWhitelist: []
        )
        if case .failure(let diag) = badResult {
            #expect(diag.code == "SKIN_HERO_ARTWORK_EDGE_EXCEEDED")
        } else {
            Issue.record("Expected oversized hero artwork to be rejected")
        }
    }

    @Test("OpenAssetPackLoader validates HUD v0.2 all 5 primitives and rejects missing fallbackKind")
    func hudV2LoaderValidation() throws {
        let tmpDir = FileManager.default.temporaryDirectory.appendingPathComponent("cs-hud-v2-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: tmpDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tmpDir) }

        let hudJson = """
        {
          "schemaVersion": "0.2.0",
          "layout": { "name": "v2-test", "columns": 12, "rows": 8 },
          "telemetryContract": {
            "readOnly": true,
            "requiredFields": ["elapsedSec", "powerW", "heartRateBpm", "cadenceRpm", "gradePct", "progress01"],
            "optionalFields": ["speedKmh"],
            "staleValuePolicy": "show-missing-placeholder",
            "zeroValueDisplay": "show-zero"
          },
          "typography": { "tabularNums": true, "textColor": "#F8FAFC", "accentColor": "#FFE39A", "trackColor": "#94A3B8" },
          "scrim": { "enabled": true, "color": "#0A0E14", "opacity": 0.78, "blurPx": 0 },
          "effects": { "blurPx": 0, "backdropFilter": "none", "shadowBlurPx": 0, "offscreenFilter": "none" },
          "performance": { "refreshHz": 10, "estimatedMainThreadP95Ms": 0.6 },
          "viewportCoordination": {
            "inputPassthrough": true,
            "respectsTopRightToolbar": true,
            "settingsDrawerMode": "A2+A1",
            "respectsFpsCapsule": true,
            "fpsCapsuleBlurPx": 0,
            "safetyTopLayer": { "reserved": true, "allowHide": false, "allowRebind": false, "allowOverlap": false }
          },
          "widgets": [
            { "id": "elapsed", "kind": "display-number", "bind": "elapsedSec", "fallbackKind": "number", "slot": "upper", "grid": { "col": 0, "row": 0, "colSpan": 3, "rowSpan": 1 }, "face": "upright", "size": "M" },
            { "id": "arc", "kind": "arc-gauge", "bind": "powerW", "fallbackKind": "ring", "slot": "right", "grid": { "col": 8, "row": 0, "colSpan": 4, "rowSpan": 4 }, "sweepDeg": 224, "tickCount": 28, "zoneSegmented": true, "targetBracket": true, "needleStyle": "wing" },
            { "id": "diag", "kind": "diagonal-bar", "bind": "speedKmh", "fallbackKind": "bar", "slot": "lower", "grid": { "col": 0, "row": 5, "colSpan": 6, "rowSpan": 2 }, "skewDeg": -18, "segments": 16, "scaleMax": 55 },
            { "id": "inc", "kind": "inclinometer", "bind": "gradePct", "fallbackKind": "number", "slot": "left", "grid": { "col": 0, "row": 1, "colSpan": 3, "rowSpan": 2 }, "minGrade": -12, "maxGrade": 16, "colorScale": "climbpro6", "showHorizonBike": true },
            { "id": "spk", "kind": "sparkline", "bind": "heartRateBpm", "fallbackKind": "bar", "slot": "left", "grid": { "col": 0, "row": 3, "colSpan": 5, "rowSpan": 2 }, "samples": 24, "windowSec": 60, "strokeWidthPx": 2.0, "fillAlpha": 0.22 }
          ]
        }
        """
        let hudData = Data(hudJson.utf8)
        try hudData.write(to: tmpDir.appendingPathComponent("hud.json"))

        let manifestJson = """
        {
          "schemaVersion": "0.2.0",
          "type": "hud",
          "id": "cn.cyclestop.test.hud-v2",
          "version": "0.2.0",
          "engineApi": ">=1.0.0 <2.0.0",
          "name": { "zh-CN": "测试 v0.2 HUD", "en": "Test v0.2 HUD" },
          "entry": "hud.json",
          "targetZone": "community",
          "capabilities": ["hud.read.v1", "hud.primitives.v2"],
          "license": "Apache-2.0",
          "author": { "name": "CycleStop Contributors" },
          "contributors": [],
          "files": [
            { "path": "hud.json", "mediaType": "application/json", "bytes": \(hudData.count), "sha256": "\(sha256Hex(hudData))", "rights": "r1" }
          ],
          "rights": [
            { "id": "r1", "source": "original", "holder": "CycleStop Contributors", "license": "Apache-2.0", "redistributionScope": "community-distribution" }
          ]
        }
        """
        try Data(manifestJson.utf8).write(to: tmpDir.appendingPathComponent("manifest.json"))

        let okRes = OpenAssetPackLoader.validatePackDirectory(
            packDirURL: tmpDir,
            relativePath: "hud/test-v2",
            source: .local,
            expectedDigest: nil,
            segmentId: nil,
            officialWhitelist: []
        )
        if case .success(let pack) = okRes {
            #expect(pack.hudEntry?.widgets.count == 5)
        } else if case .failure(let diag) = okRes {
            Issue.record("Expected valid v0.2 HUD pack, got \(diag.code): \(diag.messageZh)")
        }

        // Missing fallbackKind on arc-gauge must be rejected
        let badHudJson = hudJson.replacingOccurrences(of: "\"fallbackKind\": \"ring\", ", with: "")
        let badHudData = Data(badHudJson.utf8)
        try badHudData.write(to: tmpDir.appendingPathComponent("hud.json"))
        let badManifestJson = manifestJson
            .replacingOccurrences(of: "\(hudData.count)", with: "\(badHudData.count)")
            .replacingOccurrences(of: sha256Hex(hudData), with: sha256Hex(badHudData))
        try Data(badManifestJson.utf8).write(to: tmpDir.appendingPathComponent("manifest.json"))
        let badHudRes = OpenAssetPackLoader.validatePackDirectory(
            packDirURL: tmpDir,
            relativePath: "hud/test-v2",
            source: .local,
            expectedDigest: nil,
            segmentId: nil,
            officialWhitelist: []
        )
        if case .failure(let diag) = badHudRes {
            #expect(diag.code == "HUD_V2_FALLBACK_INVALID")
        } else {
            Issue.record("Expected missing fallbackKind to be rejected")
        }
    }

    @Test("Zero-PII ui_skin_id and cockpit_hud_id analytics whitelist normalization")
    func zeroPiiAnalyticsNormalization() {
        let officialSkins = [
            "official.skin.daylight-studio",
            "official.skin.daylight-sprint",
            "official.skin.obsidian-dusk",
            "official.skin.night-pavilion",
            "official.skin.fresh-terrace",
            "official.skin.fresh-road"
        ]
        for id in officialSkins {
            #expect(PackTelemetryAnalytics.normalizeUiSkinId(id, source: .official) == id)
            #expect(PackTelemetryAnalytics.normalizeUiSkinId(id, source: .local) == "community_custom")
        }

        let officialHuds = [
            "official.hud.sport-precision",
            "official.hud.sport-chrono",
            "official.hud.digits-stealth",
            "official.hud.digits-problock",
            "official.hud.action-wing",
            "official.hud.action-aero"
        ]
        for id in officialHuds {
            #expect(PackTelemetryAnalytics.normalizeCockpitHudId(id, source: .official) == id)
            #expect(PackTelemetryAnalytics.normalizeCockpitHudId(id, source: .local) == "community_custom")
        }

        #expect(PackTelemetryAnalytics.normalizeUiSkinId("cn.cyclestop.demo.skin.slate", source: .demo) == "cn.cyclestop.demo.skin.slate")
        #expect(PackTelemetryAnalytics.normalizeCockpitHudId("cn.cyclestop.demo.hud.minimal", source: .demo) == "cn.cyclestop.demo.hud.minimal")

        #expect(PackTelemetryAnalytics.normalizeUiSkinId("/var/tmp/example-pack/downloads/my-skin.zip") == "community_custom")
        #expect(PackTelemetryAnalytics.normalizeCockpitHudId("com.community.bob-hud") == "community_custom")

        // Empty / nil fall back to default
        #expect(PackTelemetryAnalytics.normalizeUiSkinId(nil) == "default")
        #expect(PackTelemetryAnalytics.normalizeCockpitHudId("   ") == "default")

        let payload = PackTelemetryAnalytics.buildPayload(
            skinId: "official.skin.obsidian-dusk",
            skinSource: .official,
            hudId: "com.thirdparty.custom-hud",
            hudSource: .local
        )
        #expect(payload.uiSkinId == "official.skin.obsidian-dusk")
        #expect(payload.cockpitHudId == "community_custom")
    }

    @Test("FIT upload multipart body carries whitelisted ui_skin_id and cockpit_hud_id with zero PII")
    func fitUploadMultipartCarriesPackSelection() {
        let fitBytes = Data([0x0E, 0x10, 0x43, 0x08, 0x00, 0x00, 0x00, 0x00, 0x2E, 0x46, 0x49, 0x54])
        let officialPayload = PackTelemetryAnalytics.buildPayload(
            skinId: "official.skin.daylight-studio",
            skinSource: .official,
            hudId: "official.hud.sport-precision",
            hudSource: .official
        )
        let body = PendingFitUploadContract.buildMultipartBody(
            boundary: "TestBoundary",
            fitData: fitBytes,
            title: "Morning Climb",
            clientActivityId: "123e4567-e89b-12d3-a456-426614174000",
            packSelection: officialPayload
        )
        let text = String(decoding: body, as: UTF8.self)
        #expect(text.contains("name=\"ui_skin_id\"\r\n\r\nofficial.skin.daylight-studio\r\n"))
        #expect(text.contains("name=\"cockpit_hud_id\"\r\n\r\nofficial.hud.sport-precision\r\n"))

        // Local/unsafe IDs are normalized to community_custom
        let customPayload = PackTelemetryAnalytics.SelectionPayload(
            uiSkinId: "local.skin.custom-amber-v1",
            cockpitHudId: "com.thirdparty.custom"
        )
        let customBody = PendingFitUploadContract.buildMultipartBody(
            boundary: "TestBoundary",
            fitData: fitBytes,
            title: nil,
            clientActivityId: nil,
            packSelection: customPayload
        )
        let customText = String(decoding: customBody, as: UTF8.self)
        #expect(customText.contains("name=\"ui_skin_id\"\r\n\r\ncommunity_custom\r\n"))
        #expect(customText.contains("name=\"cockpit_hud_id\"\r\n\r\ncommunity_custom\r\n"))
        #expect(!customText.contains("custom-amber-v1"))
    }

    @Test("CockpitHudGridProjection strips descriptive top-strip labels and deduplicates repeated fields")
    func hudGridProjectionStripsLabelsAndDeduplicates() {
        let hud = HudPackEntry(
            schemaVersion: "0.2.0",
            layout: HudLayoutSpec(name: "sport-precision", columns: 12, rows: 8),
            telemetryContract: HudTelemetryContractSpec(
                readOnly: true,
                requiredFields: ["powerW", "heartRateBpm", "cadenceRpm", "gradePct"],
                optionalFields: ["speedKmh"],
                staleValuePolicy: "show-missing-placeholder",
                zeroValueDisplay: "show-zero"
            ),
            typography: HudTypographySpec(tabularNums: true, textColor: "#F3F2ED", accentColor: "#FFE39A", trackColor: "#98A4B8"),
            scrim: HudScrimSpec(enabled: true, color: "#0A0E14", opacity: 0.78, blurPx: 0),
            effects: HudEffectsSpec(blurPx: 0, backdropFilter: "none", shadowBlurPx: 0, offscreenFilter: "none"),
            performance: HudPerformanceSpec(refreshHz: 10, estimatedMainThreadP95Ms: 0.5),
            viewportCoordination: HudViewportCoordinationSpec(
                inputPassthrough: true,
                respectsTopRightToolbar: true,
                settingsDrawerMode: "A2+A1",
                respectsFpsCapsule: true,
                fpsCapsuleBlurPx: 0,
                safetyTopLayer: HudSafetyTopLayerSpec(reserved: true, allowHide: false, allowRebind: false, allowOverlap: false)
            ),
            widgets: [
                HudWidgetSpec(id: "top-elapsed", kind: "number", bind: "elapsedSec", slot: "upper", grid: .init(col: 0, row: 0, colSpan: 3, rowSpan: 1)),
                HudWidgetSpec(id: "top-label", kind: "label", text: "赛段 / 课程统一顶栏", slot: "upper", grid: .init(col: 3, row: 0, colSpan: 6, rowSpan: 1)),
                HudWidgetSpec(id: "top-prog", kind: "bar", bind: "progress01", slot: "track", grid: .init(col: 3, row: 1, colSpan: 6, rowSpan: 1)),
                HudWidgetSpec(id: "power-arc", kind: "arc-gauge", bind: "powerW", slot: "primary", grid: .init(col: 9, row: 1, colSpan: 3, rowSpan: 2)),
                HudWidgetSpec(id: "power-dup", kind: "display-number", bind: "powerW", slot: "primary", grid: .init(col: 9, row: 3, colSpan: 3, rowSpan: 1)),
                HudWidgetSpec(id: "cad-arc", kind: "arc-gauge", bind: "cadenceRpm", slot: "secondary", grid: .init(col: 9, row: 4, colSpan: 2, rowSpan: 1)),
                HudWidgetSpec(id: "hr-val", kind: "number", bind: "heartRateBpm", slot: "left", grid: .init(col: 11, row: 4, colSpan: 1, rowSpan: 1)),
                HudWidgetSpec(id: "spd-val", kind: "number", bind: "speedKmh", slot: "right", grid: .init(col: 9, row: 5, colSpan: 2, rowSpan: 1)),
                HudWidgetSpec(id: "grd-val", kind: "number", bind: "gradePct", slot: "lower", grid: .init(col: 11, row: 5, colSpan: 1, rowSpan: 1))
            ]
        )
        let rows = CockpitHudGridProjection.resolveRows(for: hud)
        let flat = rows.flatMap(\.widgets)
        #expect(!flat.contains { $0.kind == "label" })
        #expect(!flat.contains { $0.id == "top-elapsed" || $0.id == "top-prog" })
        #expect(flat.filter { $0.bind == "powerW" }.count == 1)
        #expect(flat.first { $0.bind == "powerW" }?.kind == "arc-gauge")
        #expect(flat.count == 5)
    }

    @Test("Pure-declarative HudV2CompositionMode resolves all 6 structural HUD archetypes plus generic fallback")
    func hudV2CompositionModeResolution() {
        func makeHud(
            schema: String = "0.2.0",
            layoutName: String = "test",
            accent: String = "#FFE39A",
            scrimEnabled: Bool = true,
            widgets: [HudWidgetSpec]
        ) -> HudPackEntry {
            HudPackEntry(
                schemaVersion: schema,
                layout: HudLayoutSpec(name: layoutName, columns: 12, rows: 8),
                telemetryContract: HudTelemetryContractSpec(
                    readOnly: true,
                    requiredFields: ["powerW", "heartRateBpm", "cadenceRpm", "gradePct"],
                    optionalFields: ["speedKmh"],
                    staleValuePolicy: "show-missing-placeholder",
                    zeroValueDisplay: "show-zero"
                ),
                typography: HudTypographySpec(tabularNums: true, textColor: "#F3F2ED", accentColor: accent, trackColor: "#98A4B8"),
                scrim: HudScrimSpec(enabled: scrimEnabled, color: "#0A0E14", opacity: scrimEnabled ? 0.78 : 0.0, blurPx: 0),
                effects: HudEffectsSpec(blurPx: 0, backdropFilter: "none", shadowBlurPx: 0, offscreenFilter: "none"),
                performance: HudPerformanceSpec(refreshHz: 10, estimatedMainThreadP95Ms: 0.5),
                viewportCoordination: HudViewportCoordinationSpec(
                    inputPassthrough: true,
                    respectsTopRightToolbar: true,
                    settingsDrawerMode: "A2+A1",
                    respectsFpsCapsule: true,
                    fpsCapsuleBlurPx: 0,
                    safetyTopLayer: HudSafetyTopLayerSpec(reserved: true, allowHide: false, allowRebind: false, allowOverlap: false)
                ),
                widgets: widgets
            )
        }

        let watchmaker = makeHud(accent: "#FFE39A", widgets: [
            HudWidgetSpec(id: "a1", kind: "arc-gauge", bind: "powerW", slot: "right", grid: .init(col: 9, row: 1, colSpan: 3, rowSpan: 2), tickStyle: "watchmaker-fine", needleStyle: "wedge"),
            HudWidgetSpec(id: "a2", kind: "arc-gauge", bind: "cadenceRpm", slot: "right", grid: .init(col: 9, row: 3, colSpan: 3, rowSpan: 2))
        ])
        #expect(HudV2CompositionMode.resolve(for: watchmaker) == .watchmakerDualRing)

        let chrono = makeHud(accent: "#F5C451", widgets: [
            HudWidgetSpec(id: "a1", kind: "arc-gauge", bind: "powerW", slot: "right", grid: .init(col: 9, row: 1, colSpan: 3, rowSpan: 2), tickStyle: "zone-radial", needleStyle: "pointer"),
            HudWidgetSpec(id: "a2", kind: "arc-gauge", bind: "cadenceRpm", slot: "right", grid: .init(col: 9, row: 3, colSpan: 3, rowSpan: 2))
        ])
        #expect(HudV2CompositionMode.resolve(for: chrono) == .chronoDualRing)

        let stealth = makeHud(scrimEnabled: false, widgets: [
            HudWidgetSpec(id: "p", kind: "display-number", bind: "powerW", slot: "right", grid: .init(col: 9, row: 1, colSpan: 3, rowSpan: 2), face: "race", powerCardStyle: "standard"),
            HudWidgetSpec(id: "g", kind: "display-number", bind: "gradePct", slot: "right", grid: .init(col: 9, row: 3, colSpan: 3, rowSpan: 1), face: "race")
        ])
        #expect(HudV2CompositionMode.resolve(for: stealth) == .digitsStealth)

        let problock = makeHud(scrimEnabled: true, widgets: [
            HudWidgetSpec(id: "p", kind: "display-number", bind: "powerW", slot: "right", grid: .init(col: 9, row: 1, colSpan: 3, rowSpan: 2), face: "race", powerCardStyle: "zone-fill-block"),
            HudWidgetSpec(id: "g", kind: "display-number", bind: "gradePct", slot: "right", grid: .init(col: 9, row: 3, colSpan: 3, rowSpan: 1), face: "race")
        ])
        #expect(HudV2CompositionMode.resolve(for: problock) == .digitsProblock)

        let actionWing = makeHud(scrimEnabled: false, widgets: [
            HudWidgetSpec(id: "a1", kind: "arc-gauge", bind: "powerW", slot: "right", grid: .init(col: 9, row: 1, colSpan: 3, rowSpan: 3), needleStyle: "wing"),
            HudWidgetSpec(id: "i1", kind: "inclinometer", bind: "gradePct", slot: "left", grid: .init(col: 0, row: 2, colSpan: 3, rowSpan: 1), inclinometerStyle: "wing-ramp"),
            HudWidgetSpec(id: "s1", kind: "sparkline", bind: "heartRateBpm", slot: "left", grid: .init(col: 0, row: 3, colSpan: 3, rowSpan: 1))
        ])
        #expect(HudV2CompositionMode.resolve(for: actionWing) == .actionWing)

        let actionAero = makeHud(scrimEnabled: false, widgets: [
            HudWidgetSpec(id: "a1", kind: "arc-gauge", bind: "powerW", slot: "right", grid: .init(col: 9, row: 1, colSpan: 3, rowSpan: 3), needleStyle: "pointer"),
            HudWidgetSpec(id: "i1", kind: "inclinometer", bind: "gradePct", slot: "left", grid: .init(col: 0, row: 4, colSpan: 3, rowSpan: 1), inclinometerStyle: "aero-horizon")
        ])
        #expect(HudV2CompositionMode.resolve(for: actionAero) == .actionAero)

        let v1Fallback = makeHud(schema: "0.1.0", widgets: [
            HudWidgetSpec(id: "n1", kind: "number", bind: "powerW", slot: "right", grid: .init(col: 0, row: 0, colSpan: 2, rowSpan: 1))
        ])
        #expect(HudV2CompositionMode.resolve(for: v1Fallback) == .genericGrid)
    }

    @Test("AppThemeMode and dual-slot light/dark skin binding preserve backward compat and polarity switching")
    func dualSlotSkinBindingAndThemeMode() {
        #expect(AppThemeMode.system.resolveIsDark(systemIsDark: false) == false)
        #expect(AppThemeMode.system.resolveIsDark(systemIsDark: true) == true)
        #expect(AppThemeMode.light.resolveIsDark(systemIsDark: true) == false)
        #expect(AppThemeMode.dark.resolveIsDark(systemIsDark: false) == true)

        func makeSkinPack(id: String, scrimHex: String?, lightBg: String = "#F6F5F0", darkBg: String = "#0B0F16") -> ValidatedOpenPack {
            let manifest = OpenPackManifest(
                schemaVersion: "0.2.0",
                type: .skin,
                id: id,
                version: "0.2.0",
                engineApi: ">=1.0.0 <2.0.0",
                name: LocalizedPackText(zhCN: id, en: id),
                entry: "skin.json",
                targetZone: "community",
                capabilities: ["skin.tokens.v1"],
                license: "Apache-2.0",
                author: PackAuthorRecord(name: "Test Author"),
                contributors: [],
                files: [],
                rights: []
            )
            let scrim = scrimHex.map { SkinScrimStopsSpec(angleDeg: 94, stops: [SkinScrimStopSpec(position: 0, color: $0)]) }
            let skinEntry = SkinPackEntry(
                schemaVersion: "0.2.0",
                designReference: nil,
                heroArtworkRef: scrimHex == nil ? nil : "artwork/hero.webp",
                scrimStops: scrim,
                modes: [
                    "light": ["window.background": lightBg],
                    "dark": ["window.background": darkBg]
                ],
                typography: SkinTypographySpec(systemFontRole: "system-sans", bodyFontSizePx: 14, headingFontSizePx: 24, captionFontSizePx: 12, supportsTextScale: true),
                metrics: SkinMetricsSpec(radiusSmPx: 8, radiusMdPx: 12, radiusLgPx: 18, spacingUnitPx: 4),
                touchTargets: SkinTouchTargetsSpec(desktopMinPx: 36, ipadosMinPt: 44, androidMinDp: 48, pauseEndSpacingDp: 16),
                protectedSurfaces: SkinProtectedSurfacesSpec(respectEmergencyUnloadZone: true, respectLegalAndConsentZones: true, respectBrandAndSystemAlerts: true, respectRidingHudIsolation: true)
            )
            let key = OpenPackSelectionKey(source: .demo, type: .skin, id: id, version: "0.2.0", digest: "sha256:\(id)")
            return ValidatedOpenPack(
                selectionKey: key,
                relativePath: "skin/\(id)",
                manifest: manifest,
                entry: .skin(skinEntry),
                segmentId: nil,
                rootDirectoryURL: URL(fileURLWithPath: "/tmp/\(id)")
            )
        }

        let lightOne = makeSkinPack(id: "test.skin.light-one", scrimHex: "rgba(246, 245, 240, 0.92)")
        let lightTwo = makeSkinPack(id: "test.skin.light-two", scrimHex: "rgba(239, 246, 237, 0.92)")
        let darkOne = makeSkinPack(id: "test.skin.dark-one", scrimHex: "rgba(11, 15, 22, 0.92)")
        let darkTwo = makeSkinPack(id: "test.skin.dark-two", scrimHex: "#111A2BF5")
        let dualOne = makeSkinPack(id: "test.skin.dual-one", scrimHex: nil)

        #expect(SkinPackPolarity.infer(for: lightOne) == .light)
        #expect(SkinPackPolarity.infer(for: darkOne) == .dark)
        #expect(SkinPackPolarity.infer(for: darkTwo) == .dark)
        #expect(SkinPackPolarity.infer(for: dualOne) == .dual)

        // Legacy single-key migration: persisted lightTwo should bind light slot while dark defaults to darkOne
        var mgr = OpenPackRegistryManager(
            buildMode: .demo,
            bundledPacks: [lightOne, lightTwo, darkOne, darkTwo],
            persistedSelections: [.skin: lightTwo.selectionKey]
        )
        #expect(mgr.boundSkinPack(forDarkMode: false)?.packId == "test.skin.light-two")
        #expect(mgr.boundSkinPack(forDarkMode: true)?.packId == "test.skin.dark-one")

        // Binding dark slot independently preserves light slot
        let diag = mgr.selectSkinForSlot(isDarkSlot: true, key: darkTwo.selectionKey)
        #expect(diag == nil)
        #expect(mgr.boundSkinPack(forDarkMode: false)?.packId == "test.skin.light-two")
        #expect(mgr.boundSkinPack(forDarkMode: true)?.packId == "test.skin.dark-two")
    }
}
