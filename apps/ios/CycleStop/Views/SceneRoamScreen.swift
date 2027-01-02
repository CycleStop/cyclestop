import CycleStopCore
import SwiftUI

/// Productized trainer-free 3D Scene Roam for iPadOS (0 Material / 0 blur HUD).
/// Reuses `CycleKit3dViewportController` & `CycleKit3dViewportWebView` with a smooth 20Hz cruise ticker,
/// preserving station `s` across live atmosphere switches and writing preferences back to `CycleKitPreferencesStore`.
struct SceneRoamSessionConfig: Equatable {
    let group: SceneGroup
    let route: CatalogRoute
    let worldId: String
    let initialAtmosphereId: String?
}

struct SceneRoamScreen: View {
    let config: SceneRoamSessionConfig
    @ObservedObject var preferences: CycleKitPreferencesStore
    let activeRiderPackBinding: RiderPackRuntimeBinding?
    var packMode: PackBuildMode = .official
    let onLaunchSegment: (SceneGroup, String) -> Void
    let onExit: () -> Void

    @Environment(\.displayScale) private var displayScale
    @State private var viewportController = CycleKit3dViewportController()
    @State private var isPlaying: Bool = true
    @State private var speedMultiplierIndex: Int = 1 // 0: 1x (25km/h), 1: 2x (50km/h), 2: 4x (100km/h)
    @State private var cameraIndex: Int = 0
    @State private var routeSMeters: Double = 200.0
    @State private var roamSeq: Int64 = 0
    @State private var activeAtmosphereId: String?
    @State private var switchingBanner: String?

    private static let speedModes: [(label: String, speedKmh: Double)] = [
        ("1×", 25.0),
        ("2×", 50.0),
        ("4×", 100.0)
    ]

    private static let cameraModes: [(id: String, label: String)] = [
        ("chase", "跟车"),
        ("cockpit", "第一视角"),
        ("scenic", "环景")
    ]

    private var atmosphereSpec: WorldWeatherSpec? {
        SceneWeatherCatalog.spec(forWorldId: config.worldId)
    }

    private var totalTrackMeters: Double {
        max(1000.0, config.route.totalTrackMeters > 0 ? config.route.totalTrackMeters : config.route.distanceMeters)
    }

    private var currentGradePct: Double {
        let profile = config.route.profileGrade
        guard !profile.isEmpty else { return config.route.avgGradePct }
        let ratio = min(1.0, max(0.0, routeSMeters / totalTrackMeters))
        let idx = min(profile.count - 1, max(0, Int((ratio * Double(profile.count - 1)).rounded())))
        return profile[idx]
    }

    var body: some View {
        GeometryReader { geo in
            ZStack {
                Color(csHex: 0x0D121A).ignoresSafeArea()

                CycleKit3dWebViewHost(controller: viewportController)
                    .ignoresSafeArea()

                if !viewportController.hudOnly && viewportController.loadState.showsCoverOverlay {
                    CycleKit3dLoadingCoverView(
                        sceneId: config.group.sceneId,
                        sceneName: config.route.title,
                        routeBriefLine: String(
                            format: "%.1f km · 爬升 %.0f m · 均坡 %.1f%%",
                            config.route.distanceMeters / 1000.0,
                            config.route.elevationGainMeters,
                            config.route.avgGradePct
                        ),
                        loadState: viewportController.loadState,
                        loadingStatus: viewportController.loadingStatus,
                        loadExpectation: viewportController.loadExpectation,
                        loadStartedAt: viewportController.loadStartedAt,
                        trainerConnected: true,
                        hasRuntimeWarning: false,
                        escapeLabel: "返回赛段详情",
                        onEscapeAction: onExit,
                        packMode: packMode,
                        isOutdoorMode: true
                    )
                    .transition(.opacity)
                    .zIndex(1)
                }

                // Strictly 0-blur charcoal top bar + bottom centered roam control dock
                VStack(spacing: 0) {
                    topBar
                        .padding(.horizontal, 20)
                        .padding(.top, max(16, geo.safeAreaInsets.top + 8))

                    Spacer()

                    bottomDock
                        .frame(maxWidth: min(1040, max(320, geo.size.width - 32)))
                        .padding(.bottom, max(16, geo.safeAreaInsets.bottom + 10))
                }
                .zIndex(2)
            }
            .onAppear {
                let resolved = SceneWeatherCatalog.resolvedOption(
                    forWorldId: config.worldId,
                    selectedWeatherId: config.initialAtmosphereId,
                    preferences: preferences.sceneAtmospherePreferences
                )?.id
                activeAtmosphereId = resolved
                routeSMeters = max(0, config.route.segmentStartMeters)
                viewportController.load(
                    worldId: config.worldId,
                    qualityTier: RideCockpitQualityPolicy.defaultQualityTier(),
                    cameraMode: Self.cameraModes[cameraIndex].id,
                    distanceScenery: false,
                    appearance: preferences.riderAppearance,
                    riderPack: activeRiderPackBinding,
                    hudBottomInsetFraction: 0.14,
                    graphics: preferences.graphics,
                    viewportSize: geo.size,
                    displayScale: Double(displayScale),
                    sceneWeatherId: resolved
                )
            }
            .onDisappear {
                viewportController.teardown()
            }
            .task {
                // Smooth 20Hz cruise telemetry feed (zero trainer connection, zero FIT persistence)
                while !Task.isCancelled {
                    try? await Task.sleep(for: .milliseconds(50))
                    guard !Task.isCancelled else { break }
                    let speedKmh = isPlaying ? Self.speedModes[speedMultiplierIndex].speedKmh : 0.0
                    let speedMps = speedKmh / 3.6
                    if isPlaying {
                        routeSMeters += speedMps * 0.05
                        if routeSMeters >= totalTrackMeters {
                            routeSMeters = max(0, config.route.segmentStartMeters)
                        }
                    }
                    roamSeq += 1
                    let delta = ParsedTelemetryDelta(
                        seq: roamSeq,
                        powerW: isPlaying ? 220 : 0,
                        cadenceRpm: isPlaying ? 86 : 0,
                        speedMps: speedMps,
                        gradePct: currentGradePct,
                        distanceM: routeSMeters,
                        routeSMeters: routeSMeters,
                        activityState: "running",
                        activeRouteId: config.route.segmentId
                    )
                    viewportController.sendPose(delta, useRouteS: true)
                }
            }
        }
    }

    private var topBar: some View {
        HStack(spacing: 10) {
            Button(action: onExit) {
                HStack(spacing: 6) {
                    CycleStopIcon(.chevronLeft, size: 14, color: CycleStopCockpitColors.ink)
                    Text("返回赛段详情")
                        .csFont(.ui(13, weight: .bold))
                        .foregroundStyle(CycleStopCockpitColors.ink)
                }
                .padding(.horizontal, 14)
                .frame(minHeight: CSSpacing.minTouchTarget)
                .background(Color(red: 13 / 255, green: 18 / 255, blue: 26 / 255).opacity(0.86))
                .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.md))
                .overlay(
                    RoundedRectangle(cornerRadius: CycleStopRadii.md)
                        .stroke(Color.white.opacity(0.14), lineWidth: 1)
                )
            }
            .buttonStyle(CSPressableButtonStyle())

            HStack(spacing: 10) {
                Text(config.route.title)
                    .csFont(.ui(13, weight: .bold))
                    .foregroundStyle(CycleStopCockpitColors.ink)
                    .lineLimit(1)
                Text(String(format: "桩号 %.2f km · 坡度 %+.1f%%", routeSMeters / 1000.0, currentGradePct))
                    .csFont(.metric(12, weight: .semibold))
                    .foregroundStyle(CycleStopCockpitColors.muted)
                    .lineLimit(1)
            }
            .padding(.horizontal, 14)
            .frame(minHeight: CSSpacing.minTouchTarget)
            .background(Color(red: 13 / 255, green: 18 / 255, blue: 26 / 255).opacity(0.86))
            .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.md))
            .overlay(
                RoundedRectangle(cornerRadius: CycleStopRadii.md)
                    .stroke(Color.white.opacity(0.14), lineWidth: 1)
            )

            if let banner = switchingBanner {
                Text(banner)
                    .csFont(.ui(12, weight: .bold))
                    .foregroundStyle(CockpitVisualTokens.goldActive)
                    .padding(.horizontal, 12)
                    .frame(height: 34)
                    .background(Color(red: 13 / 255, green: 18 / 255, blue: 26 / 255).opacity(0.92))
                    .clipShape(Capsule())
                    .overlay(Capsule().stroke(CockpitVisualTokens.goldActiveBorder, lineWidth: 1))
            }

            Spacer()

            Button {
                onExit()
                onLaunchSegment(config.group, config.route.segmentId)
            } label: {
                HStack(spacing: 6) {
                    Text("发车准备")
                        .csFont(.ui(13, weight: .bold))
                    CycleStopIcon(.arrowRight, size: 13, color: .white)
                }
                .foregroundStyle(Color.white)
                .padding(.horizontal, 16)
                .frame(minHeight: CSSpacing.minTouchTarget)
                .background(Color(csHex: 0xE03A2D))
                .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.md))
            }
            .buttonStyle(CSPressableButtonStyle())
        }
    }

    private var bottomDock: some View {
        HStack(spacing: 12) {
            HStack(spacing: 8) {
                Button {
                    isPlaying.toggle()
                } label: {
                    Text(isPlaying ? "暂停巡航" : "继续巡航")
                        .csFont(.ui(12.5, weight: .bold))
                        .foregroundStyle(isPlaying ? CockpitVisualTokens.goldActive : CycleStopCockpitColors.ink)
                        .padding(.horizontal, 14)
                        .frame(minHeight: CSSpacing.minTouchTarget)
                        .background(isPlaying ? CockpitVisualTokens.goldActiveBg : Color.white.opacity(0.08))
                        .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.sm))
                        .overlay(
                            RoundedRectangle(cornerRadius: CycleStopRadii.sm)
                                .stroke(isPlaying ? CockpitVisualTokens.goldActiveBorder : Color.white.opacity(0.14), lineWidth: 1)
                        )
                }
                .buttonStyle(.plain)

                Button {
                    speedMultiplierIndex = (speedMultiplierIndex + 1) % Self.speedModes.count
                } label: {
                    Text("速度 \(Self.speedModes[speedMultiplierIndex].label)")
                        .csFont(.metric(12.5, weight: .bold))
                        .foregroundStyle(CycleStopCockpitColors.ink)
                        .padding(.horizontal, 12)
                        .frame(minHeight: CSSpacing.minTouchTarget)
                        .background(Color.white.opacity(0.08))
                        .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.sm))
                        .overlay(
                            RoundedRectangle(cornerRadius: CycleStopRadii.sm)
                                .stroke(Color.white.opacity(0.14), lineWidth: 1)
                        )
                }
                .buttonStyle(.plain)

                Button {
                    cameraIndex = (cameraIndex + 1) % Self.cameraModes.count
                    viewportController.setCameraMode(Self.cameraModes[cameraIndex].id)
                } label: {
                    Text("机位 · \(Self.cameraModes[cameraIndex].label)")
                        .csFont(.ui(12.5, weight: .bold))
                        .foregroundStyle(CycleStopCockpitColors.ink)
                        .padding(.horizontal, 12)
                        .frame(minHeight: CSSpacing.minTouchTarget)
                        .background(Color.white.opacity(0.08))
                        .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.sm))
                        .overlay(
                            RoundedRectangle(cornerRadius: CycleStopRadii.sm)
                                .stroke(Color.white.opacity(0.14), lineWidth: 1)
                        )
                }
                .buttonStyle(.plain)
            }

            if let spec = atmosphereSpec, spec.options.count >= 2 {
                Rectangle()
                    .fill(Color.white.opacity(0.14))
                    .frame(width: 1, height: 28)

                SceneAtmospherePicker(
                    spec: spec,
                    selectedId: activeAtmosphereId,
                    variant: .cockpitPill
                ) { option in
                    guard option.id != activeAtmosphereId else { return }
                    activeAtmosphereId = option.id
                    preferences.setAtmosphereId(option.id, forWorldId: config.worldId)
                    viewportController.setSceneWeather(option.id)
                    switchingBanner = "正在切换为「\(option.labelZh)」…"
                    Task { @MainActor in
                        try? await Task.sleep(for: .milliseconds(900))
                        if switchingBanner == "正在切换为「\(option.labelZh)」…" {
                            switchingBanner = nil
                        }
                    }
                }
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
        .background(Color(red: 13 / 255, green: 18 / 255, blue: 26 / 255).opacity(0.88))
        .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.lg))
        .overlay(
            RoundedRectangle(cornerRadius: CycleStopRadii.lg)
                .stroke(Color.white.opacity(0.14), lineWidth: 1)
        )
    }
}
