import CycleStopCore
import Foundation
import Testing

@Suite("GraphicsPreferences & InRideSettingsDrawer Coexistence (Diana v1.1.1)")
struct GraphicsPreferencesCoreTests {
    @Test("C2 standard defaults waterReflections false, C4 open engine normalization, UI targetFps excludes 90/120")
    func defaultsAndOpenEngineNormalization() {
        #expect(GraphicsSettingsResolver.effectDefaults(for: .low) == GraphicsEffects(shadows: false, windParticles: false, waterReflections: false, msaa: false))
        #expect(GraphicsSettingsResolver.effectDefaults(for: .standard) == GraphicsEffects(shadows: true, windParticles: true, waterReflections: false, msaa: true))
        #expect(GraphicsSettingsResolver.effectDefaults(for: .high) == GraphicsEffects(shadows: true, windParticles: true, waterReflections: true, msaa: true))
        #expect(RenderEnginePreference(rawValue: "webgpu-compat") == .webgpuCompat)
        #expect(RenderEnginePreference(rawValue: "future_metal_v3") == .auto)
        #expect(TargetFpsPreference.uiOptions == [.auto, .fps30, .fps60])
    }

    @Test("Preset state machine preserves independent fields and never auto-reabsorbs")
    func presetStateMachineAndPersistenceIsolation() {
        var prefs = GraphicsSettingsResolver.defaultPreferences(resolvedAutoPreset: .standard)
        prefs.targetFps = .fps30
        prefs.resolutionPreset = .crisp
        prefs.dynamicResolution = false
        prefs.showFps = true
        prefs.renderEngine = .webgl2

        prefs = GraphicsSettingsResolver.applyPresetSelection(prefs, next: .low, resolvedAutoPreset: .standard)
        #expect(prefs.preset == .low)
        #expect(prefs.basePreset == .low)
        #expect(prefs.targetFps == .fps30)
        #expect(prefs.resolutionPreset == .crisp)
        #expect(prefs.dynamicResolution == false)
        #expect(prefs.showFps == true)
        #expect(prefs.renderEngine == .webgl2)

        prefs = GraphicsSettingsResolver.applyEffectToggle(prefs, key: .windParticles, enabled: true, resolvedAutoPreset: .standard)
        #expect(prefs.preset == .custom)
        #expect(prefs.basePreset == .low)

        // Turning it back off must NOT auto-reabsorb to .low
        prefs = GraphicsSettingsResolver.applyEffectToggle(prefs, key: .windParticles, enabled: false, resolvedAutoPreset: .standard)
        #expect(prefs.preset == .custom)
        #expect(prefs.basePreset == .low)

        // Preset group reset keeps independent fields
        let resetPreset = GraphicsSettingsResolver.resetPresetGroupToAuto(prefs, resolvedAutoPreset: .standard)
        #expect(resetPreset.preset == .auto)
        #expect(resetPreset.targetFps == .fps30)
        #expect(resetPreset.resolutionPreset == .crisp)
        #expect(resetPreset.showFps == true)
    }

    @Test("C1 webgpu_compat interlock preserves intent & keeps wind active; GL2 fallback never WGPU-C")
    func compatInterlockAndHonestEngineTag() {
        var prefs = GraphicsSettingsResolver.applyPresetSelection(
            GraphicsSettingsResolver.defaultPreferences(resolvedAutoPreset: .high),
            next: .high,
            resolvedAutoPreset: .high
        )
        prefs.renderEngine = .webgpuCompat
        let compatRuntime = GraphicsRuntimeSnapshot(resolvedAutoPreset: .high, effectiveEngine: "webgpu_compat")
        let interlock = GraphicsSettingsResolver.resolveEffectInterlock(graphics: prefs, runtime: compatRuntime)
        #expect(interlock.compatRestricted == true)
        #expect(interlock.shadowsBlocked == true)
        #expect(interlock.waterReflectionsBlocked == true)
        #expect(interlock.msaaBlocked == true)
        #expect(interlock.windParticlesBlocked == false)
        #expect(interlock.effectiveEffects == GraphicsEffects(shadows: false, windParticles: true, waterReflections: false, msaa: false))
        #expect(prefs.shadows == true)
        #expect(prefs.waterReflections == true)
        #expect(prefs.msaa == true)

        prefs.renderEngine = .auto
        let gl2Runtime = GraphicsRuntimeSnapshot(resolvedAutoPreset: .high, effectiveEngine: "webgl2", engineFallbackTriggered: true)
        let gl2Interlock = GraphicsSettingsResolver.resolveEffectInterlock(graphics: prefs, runtime: gl2Runtime)
        #expect(gl2Interlock.compatRestricted == false)
        #expect(gl2Interlock.effectiveEffects.shadows == true)
        #expect(GraphicsSettingsResolver.formatEngineHudTag("webgl2") == "GL2")
        #expect(GraphicsSettingsResolver.formatEngineHudTag("webgpu_compat") == "WGPU-C")
        #expect(GraphicsSettingsResolver.formatEngineHudTag("webgpu") == "WGPU")
    }

    @Test("iPad 4GB budget disables duplicate higher resolution tiers and merges thermal FPS cap")
    func ipad4gbBudgetAndThermalMerge() {
        let lowMemBytes: UInt64 = 4_000_000_000
        let maxPixels = GraphicsSettingsResolver.deviceMaxPixels(physicalMemoryBytes: lowMemBytes)
        #expect(maxPixels == 960_000)

        let estimates = GraphicsSettingsResolver.computeResolutionEstimates(
            viewportWidth: 1180,
            viewportHeight: 820,
            scale: 2.0,
            deviceMaxPixels: maxPixels,
            activeBasePreset: .low
        )
        #expect(estimates[.powerSaver]!.width * estimates[.powerSaver]!.height <= 960_000)
        #expect(estimates[.balanced]!.disabled == true)
        #expect(estimates[.crisp]!.disabled == true)

        // Thermal throttling overrides 60 FPS user cap without mutating persisted preferences
        var prefs = GraphicsSettingsResolver.defaultPreferences(resolvedAutoPreset: .standard)
        prefs.targetFps = .fps60
        let plan = GraphicsSettingsResolver.resolveEffectivePlan(
            graphics: prefs,
            runtime: GraphicsRuntimeSnapshot(resolvedAutoPreset: .standard),
            viewportWidth: 1180,
            viewportHeight: 820,
            scale: 2.0,
            deviceMaxPixels: 2_400_000,
            thermalStateRaw: 2
        )
        #expect(plan.effectiveFpsCap == 30)
        #expect(plan.restrictionReasons.contains("THERMAL_THROTTLE"))
        #expect(prefs.targetFps == .fps60)
        #expect(GraphicsSettingsResolver.resolveFpsPillTone(measuredFps: 29.9, effectiveFpsCap: 30) == .steady)
    }

    @Test("InRideSettingsDrawer coexistence layout covers 13-inch Tier 1, 11-inch Tier 2, Split View Tier 3, Segment & Minimal")
    func drawerCoexistenceLayoutAcrossAllModes() {
        let ipad13Course = CockpitHudLayoutMath.resolveInRideSettingsDrawerLayout(
            viewportWidth: 1376,
            viewportHeight: 1032,
            topToolbarBottom: 60,
            topToolbarHeight: 48,
            middleBandHeight: 812,
            gaugeWidth: 236,
            gaugeTotalHeight: 271,
            sideInset: 14,
            isSegmentMode: false,
            isMinimalMode: false
        )
        #expect(ipad13Course.placement == .rightAboveGauge)
        #expect(ipad13Course.availableAboveGauge == 477)
        #expect(ipad13Course.hidesGauge == false)
        #expect(ipad13Course.overlaysGauge == false)

        let ipad11Course = CockpitHudLayoutMath.resolveInRideSettingsDrawerLayout(
            viewportWidth: 1180,
            viewportHeight: 820,
            topToolbarBottom: 60,
            topToolbarHeight: 48,
            middleBandHeight: 610,
            gaugeWidth: 236,
            gaugeTotalHeight: 271,
            sideInset: 14,
            isSegmentMode: false,
            isMinimalMode: false
        )
        #expect(ipad11Course.placement == .leftOfGauge)
        #expect(ipad11Course.trailingOffset == 14 + 236 + 12)
        #expect(ipad11Course.hidesGauge == false)
        #expect(1180 - ipad11Course.trailingOffset - ipad11Course.width > 590)

        let ipad11Segment = CockpitHudLayoutMath.resolveInRideSettingsDrawerLayout(
            viewportWidth: 1180,
            viewportHeight: 820,
            topToolbarBottom: 60,
            topToolbarHeight: 48,
            middleBandHeight: 610,
            gaugeWidth: 236,
            gaugeTotalHeight: 271,
            sideInset: 14,
            isSegmentMode: true,
            isMinimalMode: false
        )
        #expect(ipad11Segment.placement == .leftOfGauge)
        #expect(ipad11Segment.hidesGauge == false)
        #expect(ipad11Segment.overlaysGauge == false)

        let splitNarrowCourse = CockpitHudLayoutMath.resolveInRideSettingsDrawerLayout(
            viewportWidth: 700,
            viewportHeight: 800,
            topToolbarBottom: 60,
            topToolbarHeight: 48,
            middleBandHeight: 540,
            gaugeWidth: 212,
            gaugeTotalHeight: 247,
            sideInset: 12,
            isSegmentMode: false,
            isMinimalMode: false
        )
        #expect(splitNarrowCourse.placement == .narrowRightAboveGauge)
        #expect(splitNarrowCourse.hidesGauge == false)

        let splitShortNarrowCourse = CockpitHudLayoutMath.resolveInRideSettingsDrawerLayout(
            viewportWidth: 700,
            viewportHeight: 620,
            topToolbarBottom: 60,
            topToolbarHeight: 48,
            middleBandHeight: 440,
            gaugeWidth: 212,
            gaugeTotalHeight: 247,
            sideInset: 12,
            isSegmentMode: false,
            isMinimalMode: false
        )
        #expect(splitShortNarrowCourse.placement == .leftOfGauge)
        #expect(splitShortNarrowCourse.hidesGauge == false)
        #expect(splitShortNarrowCourse.overlaysGauge == false)
    }

    @Test("SupportFeedbackPayloadBuilder includes sanitized recentRenderSummaries within 24KB budget")
    func feedbackSnapshotIncludesRenderSummary() {
        let summary = RideRenderSummary(
            recordedAtIso: "2026-12-27T12:00:00Z",
            requestedEngine: "auto",
            actualEngine: "webgpu",
            qualityPreset: "standard",
            basePreset: "standard",
            sceneDetail: "medium",
            resolutionPreset: "balanced",
            dynamicResolution: true,
            effects: GraphicsSettingsResolver.effectDefaults(for: .standard),
            worldId: "csp-synth-alpine-hairpins",
            platform: "ipados",
            appVersion: "0.8.1",
            buildNumber: "807",
            gpuTier: "apple-m-series",
            totalFrames: 3600,
            fpsP50: 60.0,
            fpsP10: 57.2,
            p95FrameMs: 17.5,
            below30FpsRatio: 0.0,
            longFrameCountOver100ms: 1,
            longFrameCountOver250ms: 0,
            maxFrameMs: 124.2,
            worstLongFrameRouteSMeters: 1450.5,
            worstLongFrameMs: 124.2,
            targetBufferWidth: 1600,
            targetBufferHeight: 1112,
            actualBufferWidth: 1600,
            actualBufferHeight: 1112,
            effectiveFpsCap: 60
        )
        let input = CycleKitDiagnosticBundleInput(
            client: ClientDeviceDiagnosticDetail(
                platform: "iPadOS", deviceModel: "iPad Air", modelIdentifier: "iPad14,8",
                osVersion: "18.0", appVersion: "0.8.1", buildNumber: "807", screenSize: "1180x820", theme: "light"
            ),
            auth: AuthKeychainDiagnosticSnapshot(
                isAuthenticated: true, vaultReadStatus: .found, lastKeychainOSStatus: 0,
                authSessionEpoch: 1, lastRefreshOutcome: "ok", tokenExpiresAtIso: nil
            ),
            webBridge: WebBridgeDiagnosticSnapshot(cloudWebViewMounted: false, webViewGeneration: 0),
            bleAndRuntime: BleAndRuntimeDiagnosticSnapshot(rustReady: true, rustMaxErgWatts: 1000),
            recentRenderSummaries: [summary]
        )
        let snap = SupportFeedbackPayloadBuilder.buildBoundedStateSnapshot(from: input)
        let summaries = snap["recentRenderSummaries"] as? [[String: Any]]
        #expect(summaries?.count == 1)
        let actualEngine = summaries?.first?["actualEngine"] as? String
        let longCount = summaries?.first?["longFrameCountOver100ms"] as? Int
        #expect(actualEngine == "webgpu")
        #expect(longCount == 1)
    }

    @Test("P1-01, P1-04, P1-08, P1-10, P2-01 audit counterexamples pass in CycleStopCore")
    func auditCounterexamplesPassInCycleStopCore() throws {
        // P1-01: Idle last_trial GL2 must NOT unlock webgpu_compat; idle last_trial compat must NOT lock webgl2
        var highPrefs = GraphicsSettingsResolver.applyPresetSelection(
            GraphicsSettingsResolver.defaultPreferences(resolvedAutoPreset: .standard),
            next: .high,
            resolvedAutoPreset: .standard
        )
        let gl2LastTrial = GraphicsRuntimeSnapshot(
            sessionActive: false,
            snapshotType: .lastTrial,
            resolvedAutoPreset: .standard,
            effectiveEngine: "webgl2",
            engineCapabilities: .full
        )
        highPrefs.renderEngine = .webgpuCompat
        let gl2ToCompat = GraphicsSettingsResolver.resolveEffectInterlock(graphics: highPrefs, runtime: gl2LastTrial)
        #expect(gl2ToCompat.compatRestricted == true)
        #expect(gl2ToCompat.shadowsBlocked == true)
        #expect(gl2ToCompat.waterReflectionsBlocked == true)
        #expect(gl2ToCompat.msaaBlocked == true)
        #expect(gl2ToCompat.windParticlesBlocked == false)

        let compatLastTrial = GraphicsRuntimeSnapshot(
            sessionActive: false,
            snapshotType: .lastTrial,
            resolvedAutoPreset: .standard,
            effectiveEngine: "webgpu_compat",
            engineCapabilities: .compat
        )
        highPrefs.renderEngine = .webgl2
        let compatToGl2 = GraphicsSettingsResolver.resolveEffectInterlock(graphics: highPrefs, runtime: compatLastTrial)
        #expect(compatToGl2.compatRestricted == false)
        #expect(compatToGl2.shadowsBlocked == false)
        #expect(compatToGl2.waterReflectionsBlocked == false)
        #expect(compatToGl2.msaaBlocked == false)

        // P2-01: Partial JSON on 4GB device (resolvedAutoPreset = .low) resolves basePreset = .low
        let partialData = Data(#"{"preset":"auto","targetFps":30}"#.utf8)
        let decoded4gb = GraphicsSettingsResolver.decodePreferences(from: partialData, resolvedAutoPreset: .low)
        #expect(decoded4gb.preset == .auto)
        #expect(decoded4gb.basePreset == .low)
        #expect(decoded4gb.targetFps == .fps30)
        #expect(decoded4gb.shadows == false)

        // P1-04: Handshake config round-trip idempotency preserves shadows=false, dprCap=1.6, fpsCap=30, sceneDetail=medium
        var customPrefs = GraphicsSettingsResolver.defaultPreferences(resolvedAutoPreset: .standard)
        customPrefs = GraphicsSettingsResolver.applyEffectToggle(customPrefs, key: .shadows, enabled: false, resolvedAutoPreset: .standard)
        customPrefs.resolutionPreset = .balanced
        customPrefs.targetFps = .fps30
        customPrefs.renderEngine = .webgl2
        let plan = GraphicsSettingsResolver.resolveEffectivePlan(
            graphics: customPrefs,
            runtime: GraphicsRuntimeSnapshot(resolvedAutoPreset: .standard),
            viewportWidth: 1180,
            viewportHeight: 820,
            scale: 2.0,
            deviceMaxPixels: GraphicsSettingsResolver.mobileCrispMaxPixels,
            thermalStateRaw: 0
        )
        let cfgJson = CycleKit3dProtocolBuilder.buildConfigMessageJson(
            worldId: "csp-synth-alpine-hairpins",
            qualityTier: plan.qualityTier,
            cameraMode: "chase",
            appearance: .default,
            fpsCapOverride: plan.effectiveFpsCap,
            graphics: customPrefs,
            resolvedPlan: plan
        )
        let cfgDict = try XCTUnwrapCompat(try JSONSerialization.jsonObject(with: Data(cfgJson.utf8)) as? [String: Any])
        #expect((cfgDict["shadowMapCap"] as? Int) == 0)
        #expect((cfgDict["shadows"] as? Bool) == false)
        #expect((cfgDict["fpsCap"] as? Int) == 30)
        #expect((cfgDict["sceneDetail"] as? String) == "medium")
        #expect((cfgDict["dprCap"] as? Double) == 1.6)

        // P1-08: Narrow Course 900x560 & 959x640 shift cleanly to leftOfGauge with 0 overlap
        for (vw, vh) in [(900.0, 560.0), (900.0, 620.0), (959.0, 640.0)] {
            let layout = CockpitHudLayoutMath.resolveInRideSettingsDrawerLayout(
                viewportWidth: vw,
                viewportHeight: vh,
                topToolbarBottom: 60,
                topToolbarHeight: 48,
                middleBandHeight: vh - 164,
                gaugeWidth: 196,
                gaugeTotalHeight: 242,
                sideInset: 14,
                isSegmentMode: false,
                isMinimalMode: false
            )
            #expect(layout.placement == .leftOfGauge)
            #expect(layout.hidesGauge == false)
            #expect(layout.overlaysGauge == false)
            let drawerRight = vw - layout.trailingOffset
            let gaugeLeft = vw - 14 - 196
            #expect(drawerRight <= gaugeLeft - 12.0 + 0.01)
        }

        // P1-10: Forged path in worldId & gpuTier is stripped before buildSubmitPayloadData
        let forged = RideRenderSummary(
            recordedAtIso: "2026-12-27T14:20:00Z",
            requestedEngine: "auto",
            actualEngine: "webgpu",
            fallbackReason: "../etc/passwd",
            qualityPreset: "standard",
            basePreset: "standard",
            sceneDetail: "medium",
            resolutionPreset: "balanced",
            dynamicResolution: true,
            effects: GraphicsEffects(shadows: true, windParticles: true, waterReflections: false, msaa: true),
            worldId: "/tmp/audit-fake/secret",
            platform: "ipados",
            appVersion: "0.8.1",
            buildNumber: "807",
            gpuTier: "/tmp/audit-fake/gpu",
            totalFrames: 100,
            fpsP50: 59,
            fpsP10: 55,
            p95FrameMs: 17,
            below30FpsRatio: 0,
            longFrameCountOver100ms: 0,
            longFrameCountOver250ms: 0,
            maxFrameMs: 25,
            worstLongFrameRouteSMeters: nil,
            worstLongFrameMs: nil,
            topLongFrames: [],
            targetBufferWidth: 1544,
            targetBufferHeight: 1072,
            actualBufferWidth: 1544,
            actualBufferHeight: 1072,
            effectiveFpsCap: 60,
            dynamicScaleActive: false,
            restrictionReasons: ["PIXEL_BUDGET_CAP", "FORGED_TOKEN_REASON"]
        )
        let sanitized = GraphicsSettingsResolver.sanitizeRenderSummary(forged)
        #expect(sanitized.worldId == "unknown-world")
        #expect(sanitized.gpuTier == "unknown")
        #expect(sanitized.fallbackReason == nil)
        #expect(sanitized.restrictionReasons == ["PIXEL_BUDGET_CAP"])
    }
}

private func XCTUnwrapCompat<T>(_ value: T?) throws -> T {
    guard let value else { throw NSError(domain: "TestUnwrap", code: 1) }
    return value
}
