import CycleStopCore
import Foundation
import Testing

@Suite("Public CycleKit Contract: metrics.trainingLoad, Positive HUD Safety Policy, and Demo Mode Defaults")
struct CycleKitPublicContractTests {

    private func makeTempDir(_ label: String) throws -> URL {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("cyclekit-public-contract-\(label)-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    private func writeHudPack(
        into dir: URL,
        id: String,
        labelText: String?,
        hostTruncate: Bool? = true,
        emptyFallback: String? = "--"
    ) throws -> String {
        let fm = FileManager.default
        try fm.createDirectory(at: dir, withIntermediateDirectories: true)

        var labelWidget: [String: Any] = [
            "id": "mode-label",
            "kind": "label",
            "slot": "secondary",
            "grid": ["col": 7, "row": 1, "colSpan": 2, "rowSpan": 1]
        ]
        if let labelText {
            labelWidget["text"] = labelText
        }
        if let hostTruncate {
            labelWidget["hostTruncate"] = hostTruncate
        }
        if let emptyFallback {
            labelWidget["emptyFallback"] = emptyFallback
        }

        let hudObj: [String: Any] = [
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
            "scrim": ["enabled": true, "color": "#0F172A", "opacity": 0.80, "blurPx": 0],
            "effects": ["blurPx": 0, "backdropFilter": "none", "shadowBlurPx": 0, "offscreenFilter": "none"],
            "performance": ["refreshHz": 10, "estimatedMainThreadP95Ms": 0.42],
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
                labelWidget
            ]
        ]

        let hudData = try JSONSerialization.data(withJSONObject: hudObj, options: [.sortedKeys])
        try hudData.write(to: dir.appendingPathComponent("hud.json"))
        let hudSha = OpenAssetPackLoader.sha256Hex(hudData)

        let manifest: [String: Any] = [
            "schemaVersion": "0.1.0",
            "type": "hud",
            "id": id,
            "version": "1.0.0",
            "engineApi": ">=1.0.0 <2.0.0",
            "name": ["zh-CN": "极简座舱仪表", "en": id],
            "entry": "hud.json",
            "targetZone": "community",
            "capabilities": ["hud.read.v1"],
            "license": "Apache-2.0",
            "author": [
                "name": "CycleStop Open Contributors",
                "role": "creator",
                "homepage": "https://cyclestop.cn"
            ],
            "contributors": [],
            "homepage": "https://cyclestop.cn",
            "repository": "https://github.com/CycleStop/cyclestop",
            "contributionNote": "Public contract test fixture.",
            "rights": [[
                "id": "original",
                "source": "original",
                "holder": "CycleStop Open Contributors",
                "license": "Apache-2.0",
                "redistributionScope": "open-source-tree",
                "attributionText": "Copyright 2026 CycleStop Open Contributors"
            ]],
            "files": [[
                "path": "hud.json",
                "mediaType": "application/json",
                "bytes": hudData.count,
                "sha256": hudSha,
                "rights": "original"
            ]]
        ]

        let manifestData = try JSONSerialization.data(
            withJSONObject: manifest,
            options: [.sortedKeys, .withoutEscapingSlashes]
        )
        try manifestData.write(to: dir.appendingPathComponent("manifest.json"))
        return try #require(
            OpenAssetPackLoader.computeCanonicalPackDigest(
                manifestJSONData: manifestData,
                fileDigests: ["hud.json": hudSha]
            )
        )
    }

    @Test("Public workouts read and emit metrics.trainingLoad end-to-end across parser, engine builder, FreeRide, settlement, and cloud status")
    func publicWorkoutReadWriteUsesTrainingLoad() throws {
        // 1. Parse public workout JSON with metrics.trainingLoad
        let publicWorkoutJson = """
        {
          "schemaVersion": 1,
          "id": "csp-demo-tempo-20",
          "revision": 1,
          "name": "公开节奏测试 20'",
          "category": "TEMPO",
          "metrics": {
            "durationSeconds": 1200,
            "stepCount": 2,
            "trainingLoad": 42,
            "intensityFactor": 0.82
          },
          "steps": [
            {
              "id": "s1",
              "name": "热身",
              "phase": "WARMUP",
              "durationSeconds": 300,
              "controlModePreset": "ERG",
              "powerTarget": { "basis": "FTP_RATIO", "shape": "steady", "value": 0.60 },
              "cadenceTarget": null,
              "cues": []
            },
            {
              "id": "s2",
              "name": "节奏",
              "phase": "WORK",
              "durationSeconds": 900,
              "controlModePreset": "ERG",
              "powerTarget": { "basis": "FTP_RATIO", "shape": "steady", "value": 0.85 },
              "cadenceTarget": null,
              "cues": []
            }
          ]
        }
        """
        let parsed = try #require(CatalogJsonParser.parseWorkout(jsonData: Data(publicWorkoutJson.utf8)))
        #expect(parsed.id == "csp-demo-tempo-20")
        #expect(parsed.loadPoints == 42)
        #expect(parsed.durationSeconds == 1200)

        // 2. Engine validator accepts public metrics.trainingLoad and rejects missing trainingLoad
        let rawObj = try #require(JSONSerialization.jsonObject(with: Data(publicWorkoutJson.utf8)) as? [String: Any])
        #expect(RideSessionCommandBuilder.normalizeCatalogWorkoutObjectForEngine(rawObj, fallbackId: "csp-demo-tempo-20") != nil)

        var missingLoadObj = rawObj
        missingLoadObj["metrics"] = [
            "durationSeconds": 1200,
            "stepCount": 2,
            "intensityFactor": 0.82
        ]
        #expect(RideSessionCommandBuilder.normalizeCatalogWorkoutObjectForEngine(missingLoadObj, fallbackId: "csp-demo-tempo-20") == nil)

        var unknownMetricKeyObj = rawObj
        unknownMetricKeyObj["metrics"] = [
            "durationSeconds": 1200,
            "stepCount": 2,
            "legacyLoadKey": 42,
            "intensityFactor": 0.82
        ]
        #expect(RideSessionCommandBuilder.normalizeCatalogWorkoutObjectForEngine(unknownMetricKeyObj, fallbackId: "csp-demo-tempo-20") == nil)

        // 3. Inline workout builder emits metrics.trainingLoad and passes engine readiness
        let inlineObj = try #require(RideSessionCommandBuilder.buildInlineCatalogWorkoutObject(from: parsed))
        let inlineMetrics = try #require(inlineObj["metrics"] as? [String: Any])
        #expect(inlineMetrics["trainingLoad"] as? Int == 42)
        #expect(inlineMetrics["durationSeconds"] as? Int == 1200)
        #expect(inlineMetrics["stepCount"] as? Int == 2)
        #expect(RideSessionCommandBuilder.normalizeCatalogWorkoutObjectForEngine(inlineObj, fallbackId: parsed.id) != nil)

        // 4. FreeRide create params emits metrics.trainingLoad == 0
        let freeRideJson = RideSessionCommandBuilder.buildFreeRideCreateParamsJson(
            ownerScope: "guest:demo",
            title: "自由骑行",
            ftpWatts: 220,
            riderWeightKg: 68
        )
        let freeRideObj = try #require(JSONSerialization.jsonObject(with: Data(freeRideJson.utf8)) as? [String: Any])
        let freeRideWorkout = try #require(freeRideObj["workout"] as? [String: Any])
        let freeRideMetrics = try #require(freeRideWorkout["metrics"] as? [String: Any])
        #expect(freeRideMetrics["trainingLoad"] as? Int == 0)
        #expect(RideSessionCommandBuilder.normalizeCatalogWorkoutObjectForEngine(freeRideWorkout, fallbackId: "free-ride") != nil)

        // 5. Settlement extractor reads trainingLoad and standardPowerWatts cleanly
        let resultJson = """
        {
          "result": {
            "activityId": "act-demo-01",
            "fitFilePath": "/tmp/demo.fit",
            "summary": {
              "durationSeconds": 1200,
              "distanceMeters": 10200,
              "totalAscentMeters": 87,
              "avgPowerWatts": 210,
              "peakPowerWatts": 320,
              "standardPowerWatts": 224,
              "trainingLoad": 46,
              "avgHeartRateBpm": 152,
              "avgCadenceRpm": 88,
              "peakCadenceRpm": 102
            }
          }
        }
        """
        let receipt = RideSessionCommandBuilder.extractFitReceipt(endResponseJson: nil, resultResponseJson: resultJson)
        #expect(receipt.load == 46)
        #expect(receipt.normalizedPowerW == 224)
        #expect(receipt.avgPowerW == 210)

        // 6. Optional cloud parsers map trainingLoad cleanly
        let dayTrainingJson = """
        {
          "days": [
            {
              "day": "2026-12-28",
              "activitySummary": { "trainingLoad": 58 }
            }
          ]
        }
        """
        let dayParsed = TodayStatusParser.parseDayTraining(jsonData: Data(dayTrainingJson.utf8), todayIso: "2026-12-28")
        #expect(dayParsed.todayRiddenLoad == 58)

        let plannedJson = """
        {
          "items": [
            {
              "id": "plan-1",
              "day": "2026-12-28",
              "title": "节奏爬坡",
              "status": "scheduled",
              "durationSeconds": 1800,
              "trainingLoad": 51
            }
          ]
        }
        """
        let plannedParsed = TodayStatusParser.parsePlannedWorkouts14d(jsonData: Data(plannedJson.utf8), todayIso: "2026-12-28")
        #expect(plannedParsed.schedule14d.first?.estimatedLoad == 51)
        #expect(plannedParsed.todayPlannedRemainingLoad == 51)
    }

    @Test("Positive HUD label safety policy enforces neutral allowlist, host localized labels, truncation, length, and DEMO fallback")
    func hudPositiveLabelSafetyPolicy() throws {
        // 1. Known telemetry fields map to deterministic host localized labels
        #expect(HudTelemetrySnapshot.unitLabel(forField: "elapsedSec") == "用时")
        #expect(HudTelemetrySnapshot.unitLabel(forField: "powerW") == "W")
        #expect(HudTelemetrySnapshot.unitLabel(forField: "heartRateBpm") == "BPM")
        #expect(HudTelemetrySnapshot.unitLabel(forField: "cadenceRpm") == "RPM")
        #expect(HudTelemetrySnapshot.unitLabel(forField: "gradePct") == "坡度")
        #expect(HudTelemetrySnapshot.unitLabel(forField: "progress01") == "进度")
        #expect(HudTelemetrySnapshot.unitLabel(forField: "speedKmh") == "km/h")

        let root = try makeTempDir("hud-policy")
        defer { try? FileManager.default.removeItem(at: root) }

        // 2. Neutral/localized static labels & empty-with-DEMO fallback pass positive policy
        let allowedCases: [(String, String?, String)] = [
            ("demo-tag", "DEMO", "--"),
            ("zh-erg", "训练负荷 · ERG", "--"),
            ("brand-mode", "CycleStop · ERG / FreeRide", "DEMO"),
            ("empty-fallback", "", "DEMO")
        ]
        for (slug, text, fallback) in allowedCases {
            let dir = root.appendingPathComponent("ok-\(slug)")
            let digest = try writeHudPack(into: dir, id: "cn.cyclestop.test.hud-\(slug)", labelText: text, hostTruncate: true, emptyFallback: fallback)
            let res = OpenAssetPackLoader.validatePackDirectory(
                packDirURL: dir,
                relativePath: "hud/\(slug)",
                source: .local,
                expectedDigest: digest,
                segmentId: nil,
                officialWhitelist: []
            )
            switch res {
            case .success(let pack):
                #expect(pack.hudEntry != nil)
            case .failure(let diag):
                Issue.record("Expected positive-policy HUD '\(slug)' to pass, failed with \(diag.code): \(diag.messageZh)")
            }
        }

        // 3. Unlisted words, oversized text, control/HTML chars, missing hostTruncate, and empty fallback are rejected
        let rejectedCases: [(String, String?, Bool?, String?)] = [
            ("unlisted-marketing", "Custom Promo Text", true, "--"),
            ("oversized", "DEMO DEMO DEMO DEMO DEMO DEMO DEMO DEMO", true, "--"),
            ("control-char", "DEMO\u{0007}", true, "--"),
            ("markup", "<script>DEMO</script>", true, "--"),
            ("no-truncate", "DEMO", false, "--"),
            ("empty-fallback", "DEMO", true, ""),
            ("unsafe-fallback", "DEMO", true, "<bad>")
        ]
        for (slug, text, truncate, fallback) in rejectedCases {
            let dir = root.appendingPathComponent("bad-\(slug)")
            _ = try writeHudPack(into: dir, id: "cn.cyclestop.test.bad-\(slug)", labelText: text, hostTruncate: truncate, emptyFallback: fallback)
            let res = OpenAssetPackLoader.validatePackDirectory(
                packDirURL: dir,
                relativePath: "hud/bad-\(slug)",
                source: .local,
                expectedDigest: nil,
                segmentId: nil,
                officialWhitelist: []
            )
            if case .failure(let diag) = res {
                #expect(diag.code == "HUD_LABEL_POLICY_FAILED")
            } else {
                Issue.record("Expected unsafe HUD '\(slug)' to fail HUD_LABEL_POLICY_FAILED")
            }
        }

        // 4. Runtime formatWidgetLabel safely falls back to emptyFallback or DEMO for untrusted/empty text
        func decodeLabelWidget(id: String, text: String, emptyFallback: String) throws -> HudWidgetSpec {
            let obj: [String: Any] = [
                "id": id,
                "kind": "label",
                "text": text,
                "hostTruncate": true,
                "emptyFallback": emptyFallback,
                "slot": "secondary",
                "grid": ["col": 0, "row": 0, "colSpan": 2, "rowSpan": 1]
            ]
            let data = try JSONSerialization.data(withJSONObject: obj)
            return try JSONDecoder().decode(HudWidgetSpec.self, from: data)
        }

        let okWidget = try decodeLabelWidget(id: "l1", text: "DEMO", emptyFallback: "--")
        #expect(HudTelemetryProjector.formatWidgetLabel(okWidget, maxLength: 16) == "DEMO")

        let longSafeWidget = try decodeLabelWidget(id: "l2", text: "CycleStop · ERG / FreeRide", emptyFallback: "DEMO")
        let truncated = HudTelemetryProjector.formatWidgetLabel(longSafeWidget, maxLength: 12)
        #expect(truncated.count == 12)
        #expect(truncated.hasSuffix("…"))

        let untrustedWidget = try decodeLabelWidget(id: "l3", text: "Untrusted Banner", emptyFallback: "DEMO")
        #expect(HudTelemetryProjector.formatWidgetLabel(untrustedWidget, maxLength: 16) == "DEMO")

        let untrustedNoFallback = try decodeLabelWidget(id: "l4", text: "Untrusted Banner", emptyFallback: "")
        #expect(HudTelemetryProjector.formatWidgetLabel(untrustedNoFallback, maxLength: 16) == "DEMO")
    }

    @Test("Public PackBuildMode defaults to .demo when Info.plist omits CycleStopPackMode")
    func publicPackBuildModeDefaultsToDemo() {
        #expect(PackBuildMode.parse(nil) == .demo)
        #expect(PackBuildMode.parse("") == .demo)
        #expect(PackBuildMode.parse("demo") == .demo)
    }
}
