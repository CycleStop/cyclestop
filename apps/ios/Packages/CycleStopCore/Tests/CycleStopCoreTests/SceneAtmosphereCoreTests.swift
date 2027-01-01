import CycleStopCore
import Testing

@Suite("Scene Atmosphere Model, Persistence & Non-Jargon Quality Hints")
struct SceneAtmosphereCoreTests {
    @Test("WorldWeatherSpec exposes dynamic dimension title, L1 summary, and non-jargon quality hints")
    func dynamicDimensionsAndQualityHints() {
        let winter = SceneWeatherOption(
            id: "winter",
            labelZh: "冬日蓝冰",
            shortLabelZh: "冬日蓝冰",
            captionZh: "冰封澄澈蓝冰湖岸，雪原光影凛冽",
            iconId: .snowflake,
            accentTone: .sky,
            highlightTagZh: "冬日特色",
            qualityRecommendation: .highRecommended
        )
        let spring = SceneWeatherOption(
            id: "spring",
            labelZh: "春日草甸",
            shortLabelZh: "春日",
            captionZh: "雪峰映湛蓝湖面，岸畔野花初绽",
            iconId: .sprout,
            accentTone: .jade,
            qualityRecommendation: .any
        )
        let spec = WorldWeatherSpec(
            worldId: "demo-season-world",
            wireKey: "sayramSeason",
            defaultOptionId: "spring",
            kind: .season,
            options: [spring, winter]
        )

        #expect(spec.dimensionTitleZh == "场景季节")
        #expect(spec.l1BadgeSummaryZh == "春日 · 冬日蓝冰")
        #expect(SceneWeatherCatalog.qualityHint(for: spring, isLowQuality: true) == nil)
        let lowHint = SceneWeatherCatalog.qualityHint(for: winter, isLowQuality: true)
        #expect(lowHint != nil)
        #expect(lowHint?.localizedCaseInsensitiveContains("webgpu") == false)
        #expect(SceneWeatherCatalog.qualityHint(for: winter, isLowQuality: false) == nil)
    }

    @Test("SquadViewSnapshot carries optional sceneAtmosphereId cleanly")
    func squadAtmosphereField() {
        let snap = SquadViewSnapshot(
            phase: .staging,
            roomCode: "849201",
            routeId: "csp-synth-short-climb",
            routeLabel: "Demo Route",
            selfUserId: "host-1",
            hostUserId: "host-1",
            members: [],
            pacers: [],
            sceneAtmosphereId: "winter"
        )
        #expect(snap.sceneAtmosphereId == "winter")
        #expect(SquadViewSnapshot.idle.sceneAtmosphereId == nil)
    }
}
