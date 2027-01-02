import Foundation
import Testing
@testable import CycleStopCore

@Suite("Build 904 iPadOS 3D Loading Foundation")
struct LoadingFoundationTests {
    @Test("Rider appearance URL query suffix encodes all 7 garage attributes")
    func riderAppearanceQuerySuffixEncodesAllFields() {
        let custom = RiderAppearanceState(
            bodyProfileId: "f1-climber",
            kitId: "terracotta-red",
            helmetId: "black",
            shoeId: "black",
            lensId: "amber-gold",
            sockTone: "dark",
            bikeModelId: "climbing-feather-sl"
        )
        let suffix = CycleKit3dProtocolBuilder.buildRiderAppearanceQuerySuffix(appearance: custom)
        #expect(suffix.contains("raBody=f1-climber"))
        #expect(suffix.contains("raKit=terracotta-red"))
        #expect(suffix.contains("raHelmet=black"))
        #expect(suffix.contains("raShoe=black"))
        #expect(suffix.contains("raLens=amber-gold"))
        #expect(suffix.contains("raSock=dark"))
        #expect(suffix.contains("raBike=climbing-feather-sl"))
    }

    @Test("Cache-Control policy keeps index.html no-cache and static assets immutable")
    func cacheControlPolicyForOffline3dAssets() {
        #expect(CycleKit3dProtocolBuilder.cacheControlHeader(forAssetPath: "index.html") == "no-cache")
        #expect(CycleKit3dProtocolBuilder.cacheControlHeader(forAssetPath: "sub/index.html") == "no-cache")
        #expect(CycleKit3dProtocolBuilder.cacheControlHeader(forAssetPath: "assets/main.js") == "public, max-age=31536000, immutable")
        #expect(CycleKit3dProtocolBuilder.cacheControlHeader(forAssetPath: "models/rider.glb") == "public, max-age=31536000, immutable")
        #expect(CycleKit3dProtocolBuilder.cacheControlHeader(forAssetPath: "textures/foliage.webp") == "public, max-age=31536000, immutable")
    }

    @Test("loading_status parses all 7 stages and enforces monotonic overallProgress per generation")
    func loadingStatusParsingAndMonotonicity() {
        let first = CycleKit3dLoadingStatus.parse(from: [
            "type": "loading_status",
            "generation": 1,
            "stage": "pipeline_compile",
            "stageProgress": 0.5,
            "overallProgress": 0.68,
            "labelZh": "正在预编译沿途光影 · 50%",
            "elapsedMs": 3100
        ])
        #expect(first != nil)
        #expect(first?.stage == .pipelineCompile)
        #expect(first?.overallProgress == 0.68)

        let regressed = CycleKit3dLoadingStatus.parse(from: [
            "type": "loading_status",
            "generation": 1,
            "stage": "world_and_rider",
            "stageProgress": 0.2,
            "overallProgress": 0.20,
            "labelZh": "迟到消息",
            "elapsedMs": 3200
        ])!.mergedMonotonically(withPrevious: first)
        #expect(regressed.overallProgress == 0.68)

        // New generation resets cleanly
        let gen2 = CycleKit3dLoadingStatus.parse(from: [
            "type": "loading_status",
            "generation": 2,
            "stage": "boot",
            "stageProgress": 0.3,
            "overallProgress": 0.03,
            "labelZh": "正在切换轻量画质重试…",
            "elapsedMs": 120
        ])!.mergedMonotonically(withPrevious: regressed)
        #expect(gen2.generation == 2)
        #expect(gen2.overallProgress == 0.03)
    }

    @Test("expectedLoadTier and 4-stage state machine enforce 15s escape hatch without premature reveal")
    func expectedLoadTierAndStateMachine() {
        let coldHeavy = CycleKit3dLoadingFoundation.predictExpectation(
            sceneComplexity: .heavy,
            cacheWarmth: .cold,
            isLowRamDevice: false,
            isMobile: true,
            hasHeavyVisuals: true
        )
        #expect(coldHeavy.expectedLoadTier == .coldHeavy)

        let warmLight = CycleKit3dLoadingFoundation.predictExpectation(
            sceneComplexity: .light,
            cacheWarmth: .warm,
            isLowRamDevice: false,
            isMobile: true,
            hasHeavyVisuals: false
        )
        #expect(warmLight.expectedLoadTier == .fast)

        let at3600Cold = CycleKit3dLoadingFoundation.resolveStateMachine(
            elapsedMs: 3600,
            expectedLoadTier: .coldHeavy,
            isReady: false
        )
        #expect(at3600Cold.phase == .phase3Briefing)
        #expect(at3600Cold.showRouteBriefing == true)
        #expect(at3600Cold.showMinimalEscape == false)
        #expect(at3600Cold.canRevealNow == false)

        let at15000 = CycleKit3dLoadingFoundation.resolveStateMachine(
            elapsedMs: 15_000,
            expectedLoadTier: .standard,
            isReady: false
        )
        #expect(at15000.showMinimalEscape == true)
        #expect(at15000.canRevealNow == false)
    }
}
