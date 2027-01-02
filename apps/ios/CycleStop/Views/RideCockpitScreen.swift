import CycleStopCore
import SwiftUI
import UIKit

/// Active ride session configuration passed into `RideCockpitScreen` from Today, Courses, Segments, or 6-Seat Squad.
struct ActiveRideSessionConfig: Equatable {
    let title: String
    let isSegmentSim: Bool
    let workout: CatalogWorkout?
    let route: CatalogRoute?
    let sceneId: String
    let sceneName: String
    let worldId: String
    let ftpWatts: Int
    let intensityPercent: Int
    let trainerDifficultyPercent: Int
    let initialControlMode: String // "erg" | "sim" | "free_ride"
    let isSquad: Bool
    let squadRoomCode: String
    let squadMembers: [SquadMemberSpec]
    let squadPacers: [SquadPacerSpec]
    let riderWeightKg: Double
    let startWithSquadCountdown: Bool
    let sceneWeatherId: String?

    init(
        title: String,
        isSegmentSim: Bool,
        workout: CatalogWorkout?,
        route: CatalogRoute?,
        sceneId: String,
        sceneName: String,
        worldId: String,
        ftpWatts: Int,
        intensityPercent: Int,
        trainerDifficultyPercent: Int,
        initialControlMode: String,
        isSquad: Bool,
        squadRoomCode: String = "",
        squadMembers: [SquadMemberSpec],
        squadPacers: [SquadPacerSpec],
        riderWeightKg: Double,
        startWithSquadCountdown: Bool = false,
        sceneWeatherId: String? = nil
    ) {
        self.title = title
        self.isSegmentSim = isSegmentSim
        self.workout = workout
        self.route = route
        self.sceneId = sceneId
        self.sceneName = sceneName
        self.worldId = worldId
        self.ftpWatts = ftpWatts
        self.intensityPercent = intensityPercent
        self.trainerDifficultyPercent = trainerDifficultyPercent
        self.initialControlMode = initialControlMode
        self.isSquad = isSquad
        self.squadRoomCode = squadRoomCode
        self.squadMembers = squadMembers
        self.squadPacers = squadPacers
        self.riderWeightKg = riderWeightKg
        self.startWithSquadCountdown = startWithSquadCountdown
        self.sceneWeatherId = sceneWeatherId
    }
}

/// Complete telemetry & effort payload collected during the active session for FIT settlement.
struct RideFinishPayload: Equatable {
    let peakPowerW: Int
    let powerSamples: [Int]
    let hrSamples: [Int]
    let cadenceSamples: [Int]
    let peakCadenceRpm: Int
    let completedEfforts: [SegmentCompletedEffortSummary]
    let cleanEffort: Bool
    let fallbackDurationS: Int
    let fallbackDistM: Double
    let fallbackAscentM: Double
}

/// Memory-aware 3D quality tier default so 4GB RAM iPads (e.g. iPad Pro 12.9" 2018 A12X)
/// preserve WebContent headroom alongside native HUD composition.
enum RideCockpitQualityPolicy {
    static let lowMemoryThresholdBytes: UInt64 = 4_500_000_000

    static func defaultQualityTier(
        physicalMemoryBytes: UInt64 = ProcessInfo.processInfo.physicalMemory
    ) -> Int {
        physicalMemoryBytes <= lowMemoryThresholdBytes ? 1 : 2
    }
}

private struct CockpitCoexistenceFrames: Equatable {
    var gauge: CGRect? = nil
    var drawer: CGRect? = nil
}

private struct CockpitCoexistenceFramesKey: PreferenceKey {
    static let defaultValue = CockpitCoexistenceFrames()
    static func reduce(value: inout CockpitCoexistenceFrames, nextValue: () -> CockpitCoexistenceFrames) {
        let next = nextValue()
        if let g = next.gauge { value.gauge = g }
        if let d = next.drawer { value.drawer = d }
    }
}

/// Non-observable tracker for workout step, segment sector, and finish-gate transitions so
/// 20Hz telemetry checks never trigger SwiftUI `@State` diffing unless a real boundary is crossed.
@MainActor
private final class RideTransitionTracker {
    var trackedStepIndex: Int = 0
    var trackedSectorIndex: Int? = nil
    var gateSessionEpoch: String = UUID().uuidString
    private var gatePlanSeq: Int = 0
    private var gateStepSeq: Int = 0
    private var lastGateRouteKey: String? = nil
    private var lastGateEffort: Int = 0
    private var lastGateStepIndex: Int? = nil
    private var lastGateStepRunning: Bool? = nil
    private var lastGateStepSentMs: Int64 = 0

    func reset() {
        trackedStepIndex = 0
        trackedSectorIndex = nil
        gateSessionEpoch = UUID().uuidString
        gatePlanSeq = 0
        gateStepSeq = 0
        lastGateRouteKey = nil
        lastGateEffort = 0
        lastGateStepIndex = nil
        lastGateStepRunning = nil
        lastGateStepSentMs = 0
    }

    func nextGatePlanSeq() -> Int {
        gatePlanSeq += 1
        return gatePlanSeq
    }

    func shouldSendGatePlan(routeKey: String, effort: Int) -> Bool {
        if lastGateRouteKey == routeKey && lastGateEffort == effort {
            return false
        }
        lastGateRouteKey = routeKey
        lastGateEffort = effort
        return true
    }

    func shouldSendGateStep(
        stepIndex: Int,
        running: Bool,
        nowMs: Int64
    ) -> (seq: Int, transitionId: String?, cause: CycleKit3dGateTransitionCause?)? {
        let stepChanged = lastGateStepIndex != nil && lastGateStepIndex != stepIndex
        let runningChanged = lastGateStepRunning != nil && lastGateStepRunning != running
        let dueByCadence = lastGateStepSentMs == 0 || (nowMs - lastGateStepSentMs) >= 180
        guard stepChanged || runningChanged || dueByCadence else { return nil }

        let prevIndex = lastGateStepIndex
        lastGateStepIndex = stepIndex
        lastGateStepRunning = running
        lastGateStepSentMs = nowMs
        gateStepSeq += 1

        if stepChanged, let prev = prevIndex {
            let cause: CycleKit3dGateTransitionCause = stepIndex == prev + 1 ? .advance : .skip
            return (gateStepSeq, "\(gateSessionEpoch):\(stepIndex):\(gateStepSeq)", cause)
        }
        return (gateStepSeq, nil, nil)
    }
}

/// Fullscreen Always-Dark (`#0A0E14`) Desktop-isomorphic 3D Ride Cockpit aligned to Diana Delta Spec v2 (2026-12-23):
/// - Dual-layer Safe Area: 3D `CycleKit3dWebViewHost` stays 100% full-bleed & never re-evaluates on telemetry ticks.
/// - Stratified `@Observable` `CycleKitTelemetryHub`: 20Hz zero-UI fast pose -> 4–5Hz deduplicated DualRingGauge -> 1Hz HUD chrome.
/// - Zero blur / zero Material inside 3D viewport; frameless circular radial vignette `DualRingPowerCadenceGauge`.
/// - D4 Non-blocking Pause + `2000ms` `CSHoldToEndButton` with haptics.
/// - D5 Left-anchored responsive step/sector rail matching `CourseHeaderCapsule` width (`236pt` / `252pt`).
struct RideCockpitScreen: View {
    let config: ActiveRideSessionConfig
    let telemetryHub: CycleKitTelemetryHub
    @ObservedObject var preferences: CycleKitPreferencesStore
    let riderAppearance: RiderAppearanceState
    let trainerConnected: Bool
    let trainerName: String?
    let hrConnected: Bool
    let hrName: String?
    let simSupported: Bool
    let runtimeWarning: String?
    let rideEngineState: RideEngineLaunchState
    let activeHudPack: ValidatedOpenPack?
    let activeRiderPackBinding: RiderPackRuntimeBinding?
    let packMode: PackBuildMode
    let hudPacks: [ValidatedOpenPack]
    let onSelectHudPack: ((OpenPackSelectionKey) -> Void)?
    let isScanningHr: Bool
    let hrCandidates: [InRideHrScanCandidate]
    let isReconnectingTrainer: Bool
    let deviceActionNotice: String?
    let onReconnectTrainer: (() async -> Bool)?
    let onStartHrScan: (() -> Void)?
    let onHotConnectHr: ((InRideHrScanCandidate) async -> Bool)?
    let initialPausedOverlay: Bool
    let initial2dMode: Bool
    let initialSettingsOpen: Bool
    let initialSettingsTab: InRideSettingsTab
    let initialHoldLoadingCover: Bool
    let previewSuppressLoadingCover: Bool
    let onRetryStartRide: (() -> Void)?
    let onRecordRenderSummary: ((RideRenderSummary) -> Void)?
    let onMeasuredCoexistenceFrames: ((CGRect?, CGRect?) -> Void)?
    let onSetMode: (String) -> Void
    let onSetIntensityPercent: (Int) -> Void
    let onSetTrainerDifficulty: (Int) -> Void
    let onSkipStep: () -> Void
    let onEnterSegment: () -> Void
    let onReleaseGraceful: () async -> Bool
    let onPauseRide: () -> Void
    let onResumeRide: () -> Void
    let onLeaveSquad: () -> Void
    let onFinishRide: (RideFinishPayload) -> Void

    @State private var viewportController = CycleKit3dViewportController()
    @State private var transitionTracker = RideTransitionTracker()

    // View & Control State (mutated only by user interaction, never by 20Hz telemetry)
    @State private var viewMode: CockpitViewMode
    @State private var qualityTier: Int = RideCockpitQualityPolicy.defaultQualityTier()
    @State private var cameraModeIndex: Int = 0
    @State private var activeSceneWeatherId: String?
    @State private var isFreeRide: Bool
    @State private var intensityPercent: Int
    @State private var difficultyPercent: Int
    @State private var isPaused: Bool
    @State private var isFinishing: Bool = false
    @State private var showSettingsDrawer: Bool
    @State private var showSquadCard: Bool
    @State private var squadCardCollapsed: Bool = false
    @State private var leftRailExpanded: Bool = true
    @State private var userToggledRail: Bool = false
    @State private var skipCoolingDown: Bool = false
    @State private var highlightEndButton: Bool = false
    @State private var hudToastText: String?
    @State private var hudToastTask: Task<Void, Never>?
    @State private var squadStartGate: SquadStartGateState?
    @State private var squadCountdownTask: Task<Void, Never>?
    @State private var hasLoadedViewport: Bool = false

    init(
        config: ActiveRideSessionConfig,
        telemetryHub: CycleKitTelemetryHub,
        preferences: CycleKitPreferencesStore = CycleKitPreferencesStore(),
        riderAppearance: RiderAppearanceState,
        trainerConnected: Bool = true,
        trainerName: String? = nil,
        hrConnected: Bool = true,
        hrName: String? = nil,
        simSupported: Bool = true,
        runtimeWarning: String? = nil,
        rideEngineState: RideEngineLaunchState = .running,
        activeHudPack: ValidatedOpenPack? = nil,
        activeRiderPackBinding: RiderPackRuntimeBinding? = nil,
        packMode: PackBuildMode = .official,
        hudPacks: [ValidatedOpenPack] = [],
        onSelectHudPack: ((OpenPackSelectionKey) -> Void)? = nil,
        isScanningHr: Bool = false,
        hrCandidates: [InRideHrScanCandidate] = [],
        isReconnectingTrainer: Bool = false,
        deviceActionNotice: String? = nil,
        onReconnectTrainer: (() async -> Bool)? = nil,
        onStartHrScan: (() -> Void)? = nil,
        onHotConnectHr: ((InRideHrScanCandidate) async -> Bool)? = nil,
        initialPausedOverlay: Bool = false,
        initial2dMode: Bool = false,
        initialSettingsOpen: Bool = false,
        initialSettingsTab: InRideSettingsTab = .cockpit,
        initialHoldLoadingCover: Bool = false,
        previewSuppressLoadingCover: Bool = false,
        onRetryStartRide: (() -> Void)? = nil,
        onRecordRenderSummary: ((RideRenderSummary) -> Void)? = nil,
        onMeasuredCoexistenceFrames: ((CGRect?, CGRect?) -> Void)? = nil,
        onSetMode: @escaping (String) -> Void,
        onSetIntensityPercent: @escaping (Int) -> Void,
        onSetTrainerDifficulty: @escaping (Int) -> Void,
        onSkipStep: @escaping () -> Void,
        onEnterSegment: @escaping () -> Void,
        onReleaseGraceful: @escaping () async -> Bool,
        onPauseRide: @escaping () -> Void,
        onResumeRide: @escaping () -> Void,
        onLeaveSquad: @escaping () -> Void,
        onFinishRide: @escaping (RideFinishPayload) -> Void
    ) {
        self.config = config
        self.telemetryHub = telemetryHub
        self._preferences = ObservedObject(wrappedValue: preferences)
        self.riderAppearance = riderAppearance
        self.trainerConnected = trainerConnected
        self.trainerName = trainerName
        self.hrConnected = hrConnected
        self.hrName = hrName
        self.simSupported = simSupported
        self.runtimeWarning = runtimeWarning
        self.rideEngineState = rideEngineState
        self.activeHudPack = activeHudPack
        self.activeRiderPackBinding = activeRiderPackBinding
        self.packMode = packMode
        self.hudPacks = hudPacks
        self.onSelectHudPack = onSelectHudPack
        self.isScanningHr = isScanningHr
        self.hrCandidates = hrCandidates
        self.isReconnectingTrainer = isReconnectingTrainer
        self.deviceActionNotice = deviceActionNotice
        self.onReconnectTrainer = onReconnectTrainer
        self.onStartHrScan = onStartHrScan
        self.onHotConnectHr = onHotConnectHr
        self.initialPausedOverlay = initialPausedOverlay
        self.initial2dMode = initial2dMode
        self.initialSettingsOpen = initialSettingsOpen
        self.initialSettingsTab = initialSettingsTab
        self.initialHoldLoadingCover = initialHoldLoadingCover
        self.previewSuppressLoadingCover = previewSuppressLoadingCover
        self.onRetryStartRide = onRetryStartRide
        self.onRecordRenderSummary = onRecordRenderSummary
        self.onMeasuredCoexistenceFrames = onMeasuredCoexistenceFrames
        self.onSetMode = onSetMode
        self.onSetIntensityPercent = onSetIntensityPercent
        self.onSetTrainerDifficulty = onSetTrainerDifficulty
        self.onSkipStep = onSkipStep
        self.onEnterSegment = onEnterSegment
        self.onReleaseGraceful = onReleaseGraceful
        self.onPauseRide = onPauseRide
        self.onResumeRide = onResumeRide
        self.onLeaveSquad = onLeaveSquad
        self.onFinishRide = onFinishRide

        let normMode = config.initialControlMode.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        _activeSceneWeatherId = State(
            initialValue: SceneWeatherCatalog.resolvedWeatherId(
                forWorldId: config.worldId,
                selectedWeatherId: config.sceneWeatherId
            )
        )
        _isFreeRide = State(initialValue: normMode == "free_ride")
        _intensityPercent = State(initialValue: LaunchPreparationMath.clampIntensityPercent(config.intensityPercent))
        _difficultyPercent = State(initialValue: max(30, min(100, config.trainerDifficultyPercent)))
        _isPaused = State(initialValue: initialPausedOverlay)
        _viewMode = State(initialValue: initial2dMode ? .minimal : .standard)
        _showSettingsDrawer = State(initialValue: initialSettingsOpen)
        _showSquadCard = State(initialValue: config.isSquad)
        _squadStartGate = State(initialValue: config.startWithSquadCountdown ? .countdown(secondsRemaining: 8) : nil)
    }

    private var leftRailBinding: Binding<Bool> {
        Binding(
            get: { leftRailExpanded },
            set: { next in
                userToggledRail = true
                leftRailExpanded = next
            }
        )
    }

    private var cameraModes: [CameraModeOption] {
        CameraModeCatalog.modes(forWorldId: config.worldId, segmentId: config.route?.segmentId)
    }

    private var activeCameraMode: CameraModeOption {
        cameraModes[cameraModeIndex % max(1, cameraModes.count)]
    }

    private var workoutSteps: [CatalogWorkoutStep] {
        config.workout?.steps ?? []
    }

    var body: some View {
        GeometryReader { geo in
            let workoutHudLayout = CockpitHudLayoutMath.resolveWorkoutHudLayout(
                viewportWidth: Double(geo.size.width),
                viewportHeight: Double(geo.size.height),
                topSafeInset: Double(geo.safeAreaInsets.top),
                bottomSafeInset: Double(geo.safeAreaInsets.bottom),
                hasSquadCard: showSquadCard && (!config.squadPacers.isEmpty || config.isSquad),
                stepCount: max(1, workoutSteps.count)
            )
            let autoMinimal = SplitScreenCockpitPolicy.shouldAutoDowngradeToMinimal(widthPt: Double(geo.size.width))
                || workoutHudLayout.shouldForceMinimalForHeight
            let effectiveMode: CockpitViewMode = autoMinimal ? .minimal : viewMode
            let topInset = max(12.0, geo.safeAreaInsets.top + 6.0)
            let sideInset = max(14.0, max(geo.safeAreaInsets.leading, geo.safeAreaInsets.trailing) + 12.0)
            let bottomClearance = CGFloat(workoutHudLayout.bottomClearance)
            let cameraBottomInset = CockpitHudLayoutMath.resolveCameraBottomInsetFraction(
                isMinimalMode: effectiveMode == .minimal,
                isSegmentSim: config.isSegmentSim,
                workoutLayout: workoutHudLayout
            )
            // P1-3: While 3D scene is loading (Option A cover active) and rider has not escaped to
            // minimal mode, Option A cleanly owns the foreground so HUD/ClimbPro/68pt timeline
            // never collide with Option A typography. Curtain lifts smoothly (350ms) once 3D is ready.
            let isLoadingCoverActive = !previewSuppressLoadingCover
                && !viewportController.hudOnly
                && viewportController.loadState.showsCoverOverlay
                && effectiveMode == .standard

            ZStack {
                CycleStopCockpitColors.bg.ignoresSafeArea()

                // 3D 不可用时，原生仪表、训练和控制保持工作。切换画质可重新加载。
                if viewportController.hudOnly {
                    Text("3D 暂不可用 · 已保留骑行仪表")
                        .font(.callout)
                        .foregroundStyle(.secondary)
                        .allowsHitTesting(false)
                } else {
                    CycleKit3dWebViewHost(controller: viewportController)
                        .ignoresSafeArea()
                }

                // Layer 0.5 (Build 904): Local Scene Cover BEFORE first 3D frame renders.
                // Temporarily fades out when settings drawer is open so Tier 2 drawer never overlaps the cover card.
                if previewSuppressLoadingCover {
                    GeometryReader { bgGeo in
                        DesignV2AssetImage(
                            subpath: SceneVisualRegistry.sceneArtSubpath(for: config.sceneId),
                            contentMode: .fill
                        )
                        .frame(width: bgGeo.size.width, height: bgGeo.size.height)
                        .clipped()
                    }
                    .ignoresSafeArea()
                    .allowsHitTesting(false)
                } else if isLoadingCoverActive {
                    CycleKit3dLoadingCoverView(
                        sceneId: config.sceneId,
                        sceneName: config.sceneName,
                        routeBriefLine: config.route.map { r in
                            String(format: "%.1f km · 爬升 %.0f m · 均坡 %.1f%%", r.distanceMeters / 1000.0, r.elevationGainMeters, r.avgGradePct)
                        },
                        loadState: viewportController.loadState,
                        loadingStatus: viewportController.loadingStatus,
                        loadExpectation: viewportController.loadExpectation,
                        loadStartedAt: viewportController.loadStartedAt,
                        trainerConnected: trainerConnected,
                        hasRuntimeWarning: runtimeWarning != nil,
                        escapeLabel: "切换极简视图",
                        onEscapeAction: {
                            switchViewMode(.minimal)
                        },
                        packMode: packMode,
                        isOutdoorMode: config.isSegmentSim,
                        settingsOpen: showSettingsDrawer
                    )
                    .allowsHitTesting(!showSettingsDrawer)
                    .transition(.opacity)
                    .zIndex(1)
                }

                // Layer 1: Stratified Always-Dark Zero-Blur HUD Overlay
                // Suppressed while Option A 3D loading cover owns the foreground (except when settings drawer is explicitly opened).
                if !isLoadingCoverActive || showSettingsDrawer {
                ZStack {
                    CockpitLiveHudContainer(
                        config: config,
                        telemetryHub: telemetryHub,
                        viewportController: viewportController,
                        size: geo.size,
                        topInset: topInset,
                        sideInset: sideInset,
                        bottomClearance: bottomClearance,
                        workoutHudLayout: workoutHudLayout,
                        effectiveMode: effectiveMode,
                        isAutoMinimalNarrow: autoMinimal,
                        graphics: preferences.graphics,
                        resolvedAutoPreset: preferences.resolvedAutoPreset,
                        qualityTier: qualityTier,
                        activeCameraLabelZh: activeCameraMode.labelZh,
                        trainerConnected: trainerConnected,
                        trainerName: trainerName,
                        hrConnected: hrConnected,
                        hrName: hrName,
                        simSupported: simSupported,
                        runtimeWarning: runtimeWarning,
                        rideEngineState: rideEngineState,
                        activeHudPack: activeHudPack,
                        hudPacks: hudPacks,
                        onSelectHudPack: onSelectHudPack,
                        isScanningHr: isScanningHr,
                        hrCandidates: hrCandidates,
                        isReconnectingTrainer: isReconnectingTrainer,
                        deviceActionNotice: deviceActionNotice,
                        onReconnectTrainer: onReconnectTrainer,
                        onStartHrScan: onStartHrScan,
                        onHotConnectHr: onHotConnectHr,
                        isFreeRide: isFreeRide,
                        intensityPercent: intensityPercent,
                        difficultyPercent: difficultyPercent,
                        isPaused: isPaused,
                        isFinishing: isFinishing,
                        showSettingsDrawer: showSettingsDrawer,
                        initialSettingsTab: initialSettingsTab,
                        showSquadCard: showSquadCard,
                        squadCardCollapsed: $squadCardCollapsed,
                        skipCoolingDown: skipCoolingDown,
                        isPreStartGate: squadStartGate != nil,
                        highlightEndButton: highlightEndButton,
                        leftRailExpanded: leftRailBinding,
                        onSelectViewMode: { nextMode in
                            switchViewMode(nextMode)
                        },
                        onCycleCamera: { cycleCameraMode() },
                        onToggleSettingsDrawer: {
                            withAnimation(.easeInOut(duration: 0.16)) {
                                showSettingsDrawer.toggle()
                            }
                        },
                        onSelectPreset: { nextPreset in
                            // P1-03: Persist next-ride preset intent without destroying/rebuilding the live 3D context.
                            let updated = GraphicsSettingsResolver.applyPresetSelection(
                                preferences.graphics,
                                next: nextPreset,
                                resolvedAutoPreset: preferences.resolvedAutoPreset
                            )
                            preferences.graphics = updated
                            if viewportController.hudOnly {
                                viewportController.updateGraphics(updated, viewportSize: geo.size)
                            } else {
                                showHudToast("已保存「\(nextPreset.labelZh)」，下次骑行生效")
                            }
                        },
                        weatherSpec: effectiveMode == .standard ? SceneWeatherCatalog.spec(forWorldId: config.worldId) : nil,
                        selectedWeatherId: activeSceneWeatherId,
                        onSelectWeather: { nextWeatherId in
                            activeSceneWeatherId = nextWeatherId
                            preferences.setAtmosphereId(nextWeatherId, forWorldId: config.worldId)
                            viewportController.setSceneWeather(nextWeatherId)
                        },
                        onToggleShowFps: { enabled in
                            var updated = preferences.graphics
                            updated.showFps = enabled
                            preferences.graphics = updated
                        },
                        onEmergencyRelease: onReleaseGraceful,
                        onFocusEndButton: { pulseHighlightEndButton() },
                        onDismissSettings: {
                            withAnimation(.easeInOut(duration: 0.15)) {
                                showSettingsDrawer = false
                            }
                        },
                        onLeaveSquad: {
                            showSquadCard = false
                            onLeaveSquad()
                        },
                        onEnterSegment: onEnterSegment,
                        onAdjustIntensity: { adjustIntensity(by: $0) },
                        onAdjustDifficulty: { adjustDifficulty(by: $0) },
                        onSelectMode: { handleModeSelection(freeRide: $0) },
                        onTogglePause: { togglePause() },
                        onSkipStep: { triggerSkipStep() },
                        onCancelPreStartGate: { cancelSquadStartGate() },
                        onEndConfirmed: { triggerFinishRide() },
                        onOpenSettingsFromAlert: { showSettingsDrawer = true },
                        onRetryStartRide: onRetryStartRide,
                        onMeasuredCoexistenceFrames: onMeasuredCoexistenceFrames
                    )

                    // Mode / Camera Switch Toast (centered below top chrome)
                    if let toast = hudToastText {
                        VStack {
                            Text(toast)
                                .csFont(.ui(12, weight: .bold))
                                .foregroundStyle(CycleStopCockpitColors.ink)
                                .padding(.horizontal, 14)
                                .padding(.vertical, 7)
                                .csCockpitSurface(.controlDock, radius: CycleStopRadii.pill)
                                .padding(.top, (config.isSegmentSim && effectiveMode == .standard) ? topInset + 120 : topInset + 56)
                            Spacer()
                        }
                        .allowsHitTesting(false)
                        .transition(.opacity)
                    }

                    // Pre-Start Squad Gate / 8->1->GO! Countdown Overlay
                    if let gate = squadStartGate {
                        SquadStartCountdownOverlay(gate: gate) {
                            cancelSquadStartGate()
                        }
                    }
                }
                .transition(.opacity)
                .zIndex(2)
                }
            }
            .animation(.easeOut(duration: 0.35), value: isLoadingCoverActive)
            .onAppear {
                viewportController.onRuntimeSnapshotUpdate = { snap in
                    preferences.graphicsRuntime = snap
                }
                viewportController.onRenderSummary = { summary in
                    onRecordRenderSummary?(summary)
                }
                if !hasLoadedViewport {
                    hasLoadedViewport = true
                    let scale = Double(
                        UIApplication.shared.connectedScenes
                            .compactMap { $0 as? UIWindowScene }
                            .first?.screen.scale ?? 2.0
                    )
                    viewportController.load(
                        worldId: config.worldId,
                        qualityTier: qualityTier,
                        cameraMode: activeCameraMode.id,
                        distanceScenery: !config.isSegmentSim,
                        appearance: riderAppearance,
                        riderPack: activeRiderPackBinding,
                        hudBottomInsetFraction: cameraBottomInset,
                        holdLoadingCover: initialHoldLoadingCover,
                        graphics: preferences.graphics,
                        viewportSize: geo.size,
                        displayScale: scale,
                        sceneWeatherId: activeSceneWeatherId
                    )
                } else {
                    viewportController.setHudBottomInsetFraction(cameraBottomInset)
                }
                if !userToggledRail {
                    leftRailExpanded = !workoutHudLayout.shouldCollapseSideRailsForHeight
                        && SplitScreenCockpitPolicy.shouldDefaultExpandRail(
                            widthPt: Double(geo.size.width),
                            heightPt: Double(geo.size.height)
                        )
                }
            }
            .onChange(of: cameraBottomInset) { _, nextInset in
                viewportController.setHudBottomInsetFraction(nextInset)
            }
            .onChange(of: geo.size) { _, newSize in
                viewportController.updateViewportSize(newSize)
                if !userToggledRail {
                    leftRailExpanded = Double(newSize.height) >= CockpitHudLayoutMath.minExpandedSideRailHeightPt
                        && SplitScreenCockpitPolicy.shouldDefaultExpandRail(
                            widthPt: Double(newSize.width),
                            heightPt: Double(newSize.height)
                        )
                }
            }
        }
        .statusBarHidden(true)
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didReceiveMemoryWarningNotification)) { _ in
            viewportController.receiveMemoryWarning()
        }
        .onChange(of: viewportController.activeTier) { _, tier in
            qualityTier = tier
        }
        .onAppear {
            UIApplication.shared.isIdleTimerDisabled = true
            transitionTracker.reset()
            wireTelemetryHubCallbacks()
            telemetryHub.setRideActive(true)
            telemetryHub.setPaused(isPaused)

            rebuildSquadRanks(from: telemetryHub.latestDelta)
            if squadStartGate != nil {
                startSquadCountdownIfNeeded()
            }
            if initialPausedOverlay {
                onPauseRide()
                viewportController.setPaused(true)
            }
        }
        .onDisappear {
            UIApplication.shared.isIdleTimerDisabled = false
            hudToastTask?.cancel()
            squadCountdownTask?.cancel()
            telemetryHub.setRideActive(false)
            viewportController.teardown()
        }
        .onChange(of: initialPausedOverlay) { _, paused in
            isPaused = paused
            telemetryHub.setPaused(paused)
            viewportController.setPaused(paused)
        }
        .onChange(of: initial2dMode) { _, modeMinimal in
            viewMode = modeMinimal ? .minimal : .standard
        }
        .onChange(of: initialSettingsOpen) { _, open in
            showSettingsDrawer = open
        }
        .task {
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(1))
                if !isPaused && !isFinishing {
                    telemetryHub.advanceLocalClockIfRunning()
                    if config.isSquad && showSquadCard {
                        rebuildSquadRanks(from: telemetryHub.latestDelta)
                    }
                }
            }
        }
    }

    // MARK: - Stratified Telemetry Wiring (Zero SwiftUI @State Churn at 20Hz)

    private func wireTelemetryHubCallbacks() {
        let useRouteS = config.isSegmentSim
        if useRouteS, let route = config.route {
            let plan = CycleKit3dGateProtocolBuilder.buildGatePlan(
                sessionEpoch: transitionTracker.gateSessionEpoch,
                seq: transitionTracker.nextGatePlanSeq(),
                route: route,
                leg: 0,
                effort: 1
            )
            viewportController.sendGatePlan(plan)
        }
        telemetryHub.onFastPose = { delta in
            viewportController.sendPose(delta, useRouteS: useRouteS)
            if useRouteS, let route = config.route {
                let activeEffort = max(1, delta.lapIndex)
                let routeKey = delta.activeRouteId ?? route.segmentId
                if transitionTracker.shouldSendGatePlan(routeKey: routeKey, effort: activeEffort) {
                    let plan = CycleKit3dGateProtocolBuilder.buildGatePlan(
                        sessionEpoch: transitionTracker.gateSessionEpoch,
                        seq: transitionTracker.nextGatePlanSeq(),
                        route: route,
                        leg: 0,
                        effort: activeEffort
                    )
                    viewportController.sendGatePlan(plan)
                }
            }
            if !workoutSteps.isEmpty {
                let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
                let stepIdx = resolveActiveStepIndex(for: delta)
                let running = !isPaused && delta.activityState.lowercased() == "running"
                if let event = transitionTracker.shouldSendGateStep(
                    stepIndex: stepIdx,
                    running: running,
                    nowMs: nowMs
                ) {
                    let step = workoutSteps[min(stepIdx, workoutSteps.count - 1)]
                    let remainingS = delta.stepRemainingS ?? max(0.0, Double(step.durationSeconds) - (delta.stepElapsedS ?? 0.0))
                    if let msg = CycleKit3dGateProtocolBuilder.buildGateStep(
                        sessionEpoch: transitionTracker.gateSessionEpoch,
                        seq: event.seq,
                        poseSeq: max(1, delta.seq),
                        workoutId: config.workout?.id ?? "workout",
                        steps: workoutSteps,
                        stepIndex: stepIdx,
                        remainingS: remainingS,
                        running: running,
                        intensityPercent: intensityPercent,
                        ageMs: 0,
                        transitionId: event.transitionId,
                        transitionRideM: event.transitionId != nil ? max(0, delta.distanceM) : nil,
                        cause: event.cause
                    ) {
                        viewportController.sendGateStep(msg)
                    }
                }
            }
        }
        telemetryHub.onRideTransitionSample = { previous, next in
            handleRideBoundaryTransitions(previous: previous, next: next)
        }
        telemetryHub.onSquadSyncTick = { delta in
            guard config.isSquad, showSquadCard else { return }
            rebuildSquadRanks(from: delta)
            viewportController.updateSquadPeers(
                telemetryHub.clock.squadRanks,
                selfSlot: 0,
                active: true,
                segmentId: config.route?.segmentId
            )
        }
    }

    private func resolveActiveStepIndex(for delta: ParsedTelemetryDelta) -> Int {
        if let idx = delta.activeStepIndex, idx >= 0, idx < max(1, workoutSteps.count) {
            return idx
        }
        guard !workoutSteps.isEmpty else { return 0 }
        let elapsed = max(Int(delta.elapsedS.rounded()), telemetryHub.clock.localElapsedSec)
        let t = max(delta.timelineS, Double(elapsed))
        var acc = 0.0
        for (i, st) in workoutSteps.enumerated() {
            let d = Double(max(1, st.durationSeconds))
            if t < acc + d || i == workoutSteps.count - 1 { return i }
            acc += d
        }
        return 0
    }

    private func handleRideBoundaryTransitions(previous: ParsedTelemetryDelta, next: ParsedTelemetryDelta) {
        let curStep = resolveActiveStepIndex(for: next)
        if curStep != transitionTracker.trackedStepIndex {
            if curStep > transitionTracker.trackedStepIndex {
                telemetryHub.finalizeActiveStepAverages(forStepIndex: transitionTracker.trackedStepIndex)
            } else {
                telemetryHub.resetActiveStepCounters()
            }
            transitionTracker.trackedStepIndex = curStep
        }

        if let prevSec = transitionTracker.trackedSectorIndex, prevSec != next.activeSectorIndex {
            telemetryHub.clock.completedSectors[prevSec] = CompletedSectorRecord(
                timerSeconds: previous.activeSectorTimerS,
                avgPowerW: previous.activeSectorAvgPowerW.map { Int($0.rounded()) },
                avgHrBpm: previous.activeSectorAvgHrBpm.map { Int($0.rounded()) },
                avgCadenceRpm: previous.activeSectorAvgCadenceRpm.map { Int($0.rounded()) },
                vamMPerH: previous.activeSectorVam
            )
        }
        transitionTracker.trackedSectorIndex = next.activeSectorIndex

        if config.isSegmentSim {
            let prevPhase = previous.lapPhase.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            let nextPhase = next.lapPhase.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            let phaseLocked = prevPhase == "in_segment" && (nextPhase == "descent" || nextPhase == "cooldown")
            let crossedFinishGate: Bool = {
                guard prevPhase.isEmpty, nextPhase.isEmpty, let route = config.route, route.segmentEndMeters > 0 else {
                    return false
                }
                let prevS = previous.routeSMeters > 0 ? previous.routeSMeters : previous.distanceM
                let nextS = next.routeSMeters > 0 ? next.routeSMeters : next.distanceM
                return prevS < route.segmentEndMeters && nextS >= route.segmentEndMeters
            }()
            if phaseLocked || crossedFinishGate {
                let elapsed = max(Int(next.elapsedS.rounded()), telemetryHub.clock.localElapsedSec)
                let lockedTimer = previous.segmentTimerS > 0
                    ? previous.segmentTimerS
                    : (previous.lapTimerS > 0 ? previous.lapTimerS : Double(elapsed))
                if lockedTimer > 0 {
                    let avgPowerFallback = telemetryHub.accumulator.averagePowerWatts ?? previous.livePowerW.map(Double.init)
                    let avgHrFallback = telemetryHub.accumulator.averageHeartRateBpm ?? previous.liveHeartRateBpm.map(Double.init)
                    let nextIdx = telemetryHub.clock.completedEfforts.count + 1
                    let effort = SegmentCompletedEffortSummary(
                        effortIndex: nextIdx,
                        segmentName: config.route?.title ?? config.title,
                        timerSeconds: lockedTimer,
                        avgPowerWatts: (previous.segmentAvgPowerW ?? previous.lapAvgPowerW ?? avgPowerFallback).map { Int($0.rounded()) },
                        avgHeartRateBpm: (previous.segmentAvgHrBpm ?? previous.lapAvgHrBpm ?? avgHrFallback).map { Int($0.rounded()) },
                        avgCadenceRpm: previous.activeSectorAvgCadenceRpm.map { Int($0.rounded()) } ?? previous.liveCadenceRpm,
                        vamMPerH: previous.vamMPerH,
                        cleanEffort: telemetryHub.clock.cleanEffortMaintained && previous.cleanEffort
                    )
                    telemetryHub.clock.completedEfforts.append(effort)
                }
            }
        }
    }

    // MARK: - User Actions

    private func handleModeSelection(freeRide: Bool) {
        guard !isFinishing else { return }
        if !freeRide {
            if config.isSegmentSim && !simSupported { return }
            isFreeRide = false
            onSetMode(config.isSegmentSim ? "sim" : "erg")
        } else {
            isFreeRide = true
            let latest = telemetryHub.latestDelta
            let isClimbing: Bool = {
                guard config.isSegmentSim else { return false }
                let p = latest.lapPhase.lowercased()
                if !p.isEmpty { return p == "in_segment" }
                guard let route = config.route else { return true }
                let s = latest.routeSMeters > 0 ? latest.routeSMeters : latest.distanceM
                return s >= route.segmentStartMeters && s <= route.segmentEndMeters
            }()
            if config.isSegmentSim && isClimbing {
                telemetryHub.clock.cleanEffortMaintained = false
            }
            onSetMode("free_ride")
        }
    }

    private func adjustIntensity(by delta: Int) {
        let next = min(max(intensityPercent + delta, 50), 125)
        guard next != intensityPercent else { return }
        intensityPercent = next
        onSetIntensityPercent(next)
    }

    private func adjustDifficulty(by delta: Int) {
        let next = min(max(difficultyPercent + delta, 30), 100)
        guard next != difficultyPercent else { return }
        difficultyPercent = next
        onSetTrainerDifficulty(next)
    }

    private func togglePause() {
        guard !isFinishing else { return }
        withAnimation(.easeInOut(duration: 0.16)) {
            isPaused.toggle()
        }
        telemetryHub.setPaused(isPaused)
        if isPaused {
            onPauseRide()
            viewportController.setPaused(true)
        } else {
            onResumeRide()
            viewportController.setPaused(false)
        }
    }

    private func triggerSkipStep() {
        let curIdx = resolveActiveStepIndex(for: telemetryHub.latestDelta)
        let onLast = workoutSteps.isEmpty || curIdx >= workoutSteps.count - 1
        guard !skipCoolingDown, !onLast else { return }
        skipCoolingDown = true
        onSkipStep()
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(1))
            skipCoolingDown = false
        }
    }

    private func switchViewMode(_ next: CockpitViewMode) {
        guard viewMode != next else { return }
        withAnimation(.easeInOut(duration: 0.18)) {
            viewMode = next
        }
        showHudToast(next == .standard ? "标准视图" : "极简视图")
    }

    private func cycleCameraMode() {
        let modes = cameraModes
        guard !modes.isEmpty else { return }
        cameraModeIndex = (cameraModeIndex + 1) % modes.count
        let next = modes[cameraModeIndex]
        viewportController.setCameraMode(next.id)
        showHudToast(next.labelZh)
    }

    private func showHudToast(_ text: String) {
        hudToastTask?.cancel()
        withAnimation(.easeOut(duration: 0.12)) {
            hudToastText = text
        }
        hudToastTask = Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(1500))
            guard !Task.isCancelled else { return }
            withAnimation(.easeIn(duration: 0.16)) {
                hudToastText = nil
            }
        }
    }

    private func pulseHighlightEndButton() {
        highlightEndButton = true
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(2))
            highlightEndButton = false
        }
    }

    private func startSquadCountdownIfNeeded() {
        squadCountdownTask?.cancel()
        squadCountdownTask = Task { @MainActor in
            for sec in stride(from: 8, through: 0, by: -1) {
                guard !Task.isCancelled, squadStartGate != nil else { return }
                squadStartGate = .countdown(secondsRemaining: sec)
                try? await Task.sleep(for: .milliseconds(sec == 0 ? 800 : 1000))
            }
            guard !Task.isCancelled else { return }
            withAnimation(.easeOut(duration: 0.2)) {
                squadStartGate = nil
            }
        }
    }

    private func cancelSquadStartGate() {
        squadCountdownTask?.cancel()
        squadCountdownTask = nil
        squadStartGate = nil
        onLeaveSquad()
    }

    private func triggerFinishRide() {
        guard !isFinishing else { return }
        isFinishing = true
        viewportController.flushRenderSummary()
        var lastTrial = viewportController.runtimeSnapshot
        if lastTrial.snapshotType == .live {
            lastTrial.sessionActive = false
            lastTrial.snapshotType = .lastTrial
            preferences.graphicsRuntime = lastTrial
        }
        telemetryHub.setPaused(true)
        viewportController.setPaused(true)

        let latest = telemetryHub.latestDelta
        let acc = telemetryHub.accumulator
        let elapsed = max(Int(latest.elapsedS.rounded()), telemetryHub.clock.localElapsedSec)
        let payload = RideFinishPayload(
            peakPowerW: max(acc.peakPowerW, latest.powerW),
            powerSamples: acc.powerSamples1Hz.isEmpty && latest.powerW > 0 ? [latest.powerW] : acc.powerSamples1Hz,
            hrSamples: acc.hrSamples1Hz.isEmpty && latest.heartRateBpm > 0 ? [latest.heartRateBpm] : acc.hrSamples1Hz,
            cadenceSamples: acc.cadenceSamples1Hz.isEmpty && latest.cadenceRpm > 0 ? [latest.cadenceRpm] : acc.cadenceSamples1Hz,
            peakCadenceRpm: max(acc.peakCadenceRpm, latest.cadenceRpm),
            completedEfforts: telemetryHub.clock.completedEfforts,
            cleanEffort: telemetryHub.clock.cleanEffortMaintained,
            fallbackDurationS: elapsed,
            fallbackDistM: latest.distanceM,
            fallbackAscentM: latest.totalAscentM
        )
        onFinishRide(payload)
    }

    private func rebuildSquadRanks(from delta: ParsedTelemetryDelta) {
        guard config.isSquad else { return }
        let safeW = max(35.0, config.riderWeightKg)
        let selfS = delta.routeSMeters > 0 ? delta.routeSMeters : delta.distanceM
        let selfWkg = Double(delta.powerW) / safeW
        let selfSpeed = max(delta.speedMps, 1.0)
        var entries: [SquadLiveRankEntry] = [
            SquadLiveRankEntry(
                id: "self",
                displayName: config.squadMembers.first?.displayName ?? "我",
                slot: 0,
                isSelf: true,
                isPacer: false,
                powerWatts: delta.powerW,
                wkg: selfWkg,
                speedMps: delta.speedMps,
                sMeters: selfS,
                gapMeters: 0,
                colorHex: SquadStagingMath.slotColorHexes[0],
                rideKindLabel: config.isSegmentSim ? nil : "课程"
            )
        ]

        let elapsed = Double(max(1, max(Int(delta.elapsedS.rounded()), telemetryHub.clock.localElapsedSec)))
        for pacer in config.squadPacers {
            let pWatts = SquadStagingMath.computePacerWatts(targetWkg: pacer.targetWkg, riderWeightKg: safeW)
            let pSpeed = max(5.5, min(14.5, 4.8 + pacer.targetWkg * 1.65))
            let pDist = pSpeed * elapsed
            let gapM = pDist - selfS
            entries.append(
                SquadLiveRankEntry(
                    id: pacer.id,
                    displayName: pacer.name,
                    slot: pacer.slot,
                    isSelf: false,
                    isPacer: true,
                    powerWatts: pWatts,
                    wkg: pacer.targetWkg,
                    speedMps: pSpeed,
                    sMeters: pDist,
                    gapMeters: gapM,
                    colorHex: SquadStagingMath.slotColorHexes[pacer.slot % SquadStagingMath.slotColorHexes.count],
                    rideKindLabel: "配速",
                    gapSeconds: gapM / max(selfSpeed, 3.0)
                )
            )
        }
        entries.sort { $0.sMeters > $1.sMeters }
        if telemetryHub.clock.squadRanks != entries {
            telemetryHub.clock.squadRanks = entries
        }
    }
}

// MARK: - Isolated 4–5Hz Leaf View (Only DualRingPowerCadenceGauge subscribes to `hub.gauge`)

private struct CockpitLiveDualRingGauge: View {
    let gauge: CockpitGaugeTelemetry
    let config: ActiveRideSessionConfig
    let trainerConnected: Bool
    let rideEngineState: RideEngineLaunchState
    let isFreeRide: Bool
    let intensityPercent: Int
    let difficultyPercent: Int
    let activeWorkoutStep: CatalogWorkoutStep?
    let gaugeWidth: CGFloat

    private var resolvedTargetWatts: Int? {
        // Never fabricate local ERG target watts unless the Rust engine is actually `.running`!
        guard !config.isSegmentSim, !isFreeRide, rideEngineState.isRunning else { return nil }
        if gauge.targetWatts > 0 { return gauge.targetWatts }
        guard let st = activeWorkoutStep else { return nil }
        if st.modePreset == "free_ride" && st.targetPowerFraction <= 0 { return nil }
        let scale = Double(intensityPercent) / 100.0
        if let watts = st.targetPowerWatts, watts.isFinite, watts > 0 {
            return max(50, Int((watts * scale).rounded()))
        }
        let ratio = st.rampStartFraction != nil && st.rampEndFraction != nil
            ? ((st.rampStartFraction! + st.rampEndFraction!) / 2.0)
            : st.targetPowerFraction
        return max(50, Int((ratio * Double(config.ftpWatts) * scale).rounded()))
    }

    private var activeCadenceTargetRange: ClosedRange<Int>? {
        guard let lo = activeWorkoutStep?.cadenceMinRpm,
              let hi = activeWorkoutStep?.cadenceMaxRpm,
              lo > 0, hi >= lo else { return nil }
        return lo...hi
    }

    private var isActiveStepRamp: Bool {
        guard let st = activeWorkoutStep else { return false }
        return st.rampStartFraction != nil && st.rampEndFraction != nil
    }

    var body: some View {
        DualRingPowerCadenceGauge(
            ftpWatts: config.ftpWatts,
            livePowerW: trainerConnected ? gauge.livePowerW : nil,
            liveCadenceRpm: trainerConnected ? gauge.liveCadenceRpm : nil,
            liveHeartRateBpm: gauge.liveHeartRateBpm,
            speedKmh: trainerConnected ? gauge.liveSpeedKmh : nil,
            targetWatts: resolvedTargetWatts,
            cadenceTargetRange: activeCadenceTargetRange,
            isRampStep: isActiveStepRamp,
            isFreeRide: isFreeRide || (activeWorkoutStep?.modePreset == "free_ride"),
            segment: config.isSegmentSim
                ? .init(
                    gradePercent: (trainerConnected && gauge.powerIsFresh) ? gauge.gradePct : nil,
                    altitudeMeters: gauge.altitudeM,
                    difficultyPercent: difficultyPercent,
                    isFreeRide: isFreeRide
                )
                : nil,
            gaugeWidth: gaugeWidth
        )
    }
}

// MARK: - Isolated Settings Drawer Host (Only subscribes to FPS/renderer while drawer is open)

private struct CockpitSettingsDrawerBridge: View {
    let viewportController: CycleKit3dViewportController
    let gauge: CockpitGaugeTelemetry
    let graphics: GraphicsPreferences
    let resolvedAutoPreset: BaseGraphicsPreset
    let qualityTier: Int
    let trainerConnected: Bool
    let trainerName: String?
    let hrConnected: Bool
    let hrName: String?
    let ftpWatts: Int
    let riderWeightKg: Double
    let drawerWidth: CGFloat
    let maxHeight: CGFloat
    let weatherSpec: WorldWeatherSpec?
    let selectedWeatherId: String?
    let onSelectWeather: ((String) -> Void)?
    let hudPacks: [ValidatedOpenPack]
    let activeHudPackId: String?
    let onSelectHudPack: ((OpenPackSelectionKey) -> Void)?
    let squadPeerCount: Int
    let isScanningHr: Bool
    let hrCandidates: [InRideHrScanCandidate]
    let isReconnectingTrainer: Bool
    let deviceActionNotice: String?
    let initialSettingsTab: InRideSettingsTab
    let onReconnectTrainer: (() async -> Bool)?
    let onStartHrScan: (() -> Void)?
    let onHotConnectHr: ((InRideHrScanCandidate) async -> Bool)?
    let onSelectPreset: (GraphicsPreset) -> Void
    let onToggleShowFps: (Bool) -> Void
    let onEmergencyRelease: () async -> Bool
    let onFocusEndButton: () -> Void
    let onDismiss: () -> Void

    var body: some View {
        InRideSettingsDrawer(
            graphics: graphics,
            resolvedAutoPreset: resolvedAutoPreset,
            runtimeSnapshot: viewportController.runtimeSnapshot,
            qualityTier: qualityTier,
            trainerConnected: trainerConnected,
            trainerName: trainerName,
            trainerFresh: gauge.seq == 0 || gauge.powerIsFresh,
            hrConnected: hrConnected,
            hrName: hrName,
            hrFresh: gauge.seq == 0 || gauge.hrIsFresh,
            ftpWatts: ftpWatts,
            riderWeightKg: riderWeightKg,
            currentFps: viewportController.currentFps,
            rendererName: viewportController.rendererName,
            drawerWidth: drawerWidth,
            maxHeight: maxHeight,
            weatherSpec: weatherSpec,
            selectedWeatherId: selectedWeatherId,
            onSelectWeather: onSelectWeather,
            hudPacks: hudPacks,
            activeHudPackId: activeHudPackId,
            onSelectHudPack: onSelectHudPack,
            squadPeerCount: squadPeerCount,
            livePowerW: gauge.livePowerW,
            liveCadenceRpm: gauge.liveCadenceRpm,
            liveHeartRateBpm: gauge.liveHeartRateBpm,
            isScanningHr: isScanningHr,
            hrCandidates: hrCandidates,
            isReconnectingTrainer: isReconnectingTrainer,
            deviceActionNotice: deviceActionNotice,
            initialTab: initialSettingsTab,
            onReconnectTrainer: onReconnectTrainer,
            onStartHrScan: onStartHrScan,
            onHotConnectHr: onHotConnectHr,
            onSelectPreset: onSelectPreset,
            onToggleShowFps: onToggleShowFps,
            onEmergencyRelease: onEmergencyRelease,
            onFocusEndButton: onFocusEndButton,
            onDismiss: onDismiss
        )
    }
}

private struct CockpitFpsPillBridge: View {
    let viewportController: CycleKit3dViewportController

    var body: some View {
        let snap = viewportController.runtimeSnapshot
        let fps = snap.measuredFps ?? (viewportController.currentFps > 0.5 ? viewportController.currentFps : nil)
        let engine = snap.effectiveEngine ?? (viewportController.rendererName.isEmpty ? nil : viewportController.rendererName)
        CockpitFpsPillView(
            measuredFps: fps,
            effectiveFpsCap: snap.effectiveFpsCap,
            effectiveEngine: engine
        )
    }
}

// MARK: - Isolated 1Hz HUD Overlay Container (Subscribes to `hub.clock` only)

private struct CockpitLiveHudContainer: View {
    let config: ActiveRideSessionConfig
    let telemetryHub: CycleKitTelemetryHub
    let viewportController: CycleKit3dViewportController
    let size: CGSize
    let topInset: CGFloat
    let sideInset: CGFloat
    let bottomClearance: CGFloat
    let workoutHudLayout: CockpitWorkoutHudLayout
    let effectiveMode: CockpitViewMode
    let isAutoMinimalNarrow: Bool
    let graphics: GraphicsPreferences
    let resolvedAutoPreset: BaseGraphicsPreset
    let qualityTier: Int
    let activeCameraLabelZh: String
    let trainerConnected: Bool
    let trainerName: String?
    let hrConnected: Bool
    let hrName: String?
    let simSupported: Bool
    let runtimeWarning: String?
    let rideEngineState: RideEngineLaunchState
    let activeHudPack: ValidatedOpenPack?
    let hudPacks: [ValidatedOpenPack]
    let onSelectHudPack: ((OpenPackSelectionKey) -> Void)?
    let isScanningHr: Bool
    let hrCandidates: [InRideHrScanCandidate]
    let isReconnectingTrainer: Bool
    let deviceActionNotice: String?
    let onReconnectTrainer: (() async -> Bool)?
    let onStartHrScan: (() -> Void)?
    let onHotConnectHr: ((InRideHrScanCandidate) async -> Bool)?
    let isFreeRide: Bool
    let intensityPercent: Int
    let difficultyPercent: Int
    let isPaused: Bool
    let isFinishing: Bool
    let showSettingsDrawer: Bool
    let initialSettingsTab: InRideSettingsTab
    let showSquadCard: Bool
    @Binding var squadCardCollapsed: Bool
    let skipCoolingDown: Bool
    let isPreStartGate: Bool
    let highlightEndButton: Bool
    @Binding var leftRailExpanded: Bool
    let onSelectViewMode: (CockpitViewMode) -> Void
    let onCycleCamera: () -> Void
    let onToggleSettingsDrawer: () -> Void
    let onSelectPreset: (GraphicsPreset) -> Void
    let weatherSpec: WorldWeatherSpec?
    let selectedWeatherId: String?
    let onSelectWeather: ((String) -> Void)?
    let onToggleShowFps: (Bool) -> Void
    let onEmergencyRelease: () async -> Bool
    let onFocusEndButton: () -> Void
    let onDismissSettings: () -> Void
    let onLeaveSquad: () -> Void
    let onEnterSegment: () -> Void
    let onAdjustIntensity: (Int) -> Void
    let onAdjustDifficulty: (Int) -> Void
    let onSelectMode: (Bool) -> Void
    let onTogglePause: () -> Void
    let onSkipStep: () -> Void
    let onCancelPreStartGate: () -> Void
    let onEndConfirmed: () -> Void
    let onOpenSettingsFromAlert: () -> Void
    let onRetryStartRide: (() -> Void)?
    let onMeasuredCoexistenceFrames: ((CGRect?, CGRect?) -> Void)?

    private var clock: CockpitClockTelemetry { telemetryHub.clock }
    private var telemetry: ParsedTelemetryDelta { clock.delta }

    private var displayedElapsedSeconds: Int {
        max(Int(telemetry.elapsedS.rounded()), clock.localElapsedSec)
    }

    private var workoutSteps: [CatalogWorkoutStep] {
        config.workout?.steps ?? []
    }

    private var totalWorkoutSeconds: Int {
        max(60, config.workout?.durationSeconds ?? workoutSteps.reduce(0) { $0 + max(1, $1.durationSeconds) })
    }

    private var activeStepIndex: Int {
        if let idx = telemetry.activeStepIndex, idx >= 0, idx < max(1, workoutSteps.count) {
            return idx
        }
        guard !workoutSteps.isEmpty else { return 0 }
        let t = max(telemetry.timelineS, Double(displayedElapsedSeconds))
        var acc = 0.0
        for (i, st) in workoutSteps.enumerated() {
            let d = Double(max(1, st.durationSeconds))
            if t < acc + d || i == workoutSteps.count - 1 { return i }
            acc += d
        }
        return 0
    }

    private var activeWorkoutStep: CatalogWorkoutStep? {
        guard activeStepIndex >= 0, activeStepIndex < workoutSteps.count else { return nil }
        return workoutSteps[activeStepIndex]
    }

    private var activeStepRemainingSeconds: Int? {
        if let rem = telemetry.stepRemainingS { return max(0, Int(rem.rounded())) }
        guard !workoutSteps.isEmpty else { return nil }
        let t = max(telemetry.timelineS, Double(displayedElapsedSeconds))
        var acc = 0.0
        for (i, st) in workoutSteps.enumerated() {
            let d = Double(max(1, st.durationSeconds))
            if i == activeStepIndex {
                return max(0, Int((acc + d - t).rounded()))
            }
            acc += d
        }
        return nil
    }

    private var isOnLastWorkoutStep: Bool {
        workoutSteps.isEmpty || activeStepIndex >= workoutSteps.count - 1
    }

    private var isSegmentClimbing: Bool {
        guard config.isSegmentSim else { return false }
        let p = telemetry.lapPhase.lowercased()
        if !p.isEmpty { return p == "in_segment" }
        guard let route = config.route else { return true }
        let s = telemetry.routeSMeters > 0 ? telemetry.routeSMeters : telemetry.distanceM
        return s >= route.segmentStartMeters && s <= route.segmentEndMeters
    }

    private var sensorsHealthyForGearDot: Bool {
        let trainerOk = trainerConnected && (telemetry.seq == 0 || telemetry.powerIsFresh)
        let hrOk = !hrConnected || telemetry.seq == 0 || telemetry.hrIsFresh
        return trainerOk && hrOk && runtimeWarning == nil && !rideEngineState.isFailed
    }

    private var activeSafetyAlertMessage: String? {
        if let failMsg = rideEngineState.failureMessageZh, !failMsg.isEmpty {
            return SplitScreenCockpitPolicy.mapFriendlyCockpitAlert(failMsg)
        }
        if let warn = runtimeWarning, !warn.isEmpty {
            return SplitScreenCockpitPolicy.mapFriendlyCockpitAlert(warn)
        }
        if !trainerConnected {
            return "骑行台连接已断开，训练控阻暂不可用。"
        }
        if config.isSegmentSim && !simSupported && !isFreeRide {
            return "当前骑行台不支持坡度模拟，请切换为自由骑模式。"
        }
        return nil
    }

    private var minimalSegmentDistanceText: String? {
        guard config.isSegmentSim else { return nil }
        let phase = telemetry.lapPhase.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if phase == "lead_in" {
            let dist = Int(ceil(max(0, telemetry.distanceToStartM ?? max(0, (config.route?.segmentStartMeters ?? 200) - telemetry.routeSMeters))))
            return "距起点 \(dist) m"
        }
        let rem = Int(ceil(max(0, telemetry.segmentRemainingM ?? max(0, (config.route?.segmentEndMeters ?? 0) - telemetry.routeSMeters))))
        return rem >= 1000 ? String(format: "距终点 %.2f km", Double(rem) / 1000.0) : "距终点 \(rem) m"
    }

    private var useOpenHudPackTopRight: Bool {
        activeHudPack?.hudEntry != nil && effectiveMode != .minimal
    }

    private var activeHudCompositionMode: HudV2CompositionMode? {
        activeHudPack?.hudEntry.map { HudV2CompositionMode.resolve(for: $0) }
    }

    private var openHudPackTopRightWidth: CGFloat {
        let wide = size.width >= 1080
        switch activeHudCompositionMode {
        case .watchmakerDualRing, .chronoDualRing:
            return wide ? 256 : 232
        case .digitsStealth, .digitsProblock:
            return wide ? 296 : 264
        case .actionWing:
            return wide ? 276 : 244
        case .actionAero:
            return wide ? 248 : 220
        case .genericGrid, .none:
            return wide ? 324 : 272
        }
    }

    private var resolvedDrawerLayout: InRideSettingsDrawerLayout {
        let isMinimal = effectiveMode == .minimal
        let isSegment = config.isSegmentSim && !isMinimal
        let gaugeW: Double = {
            if useOpenHudPackTopRight { return Double(openHudPackTopRightWidth) }
            if isMinimal { return size.width >= 1080 ? 236 : 204 }
            if isSegment { return size.width >= 1080 ? 232 : 200 }
            return workoutHudLayout.gaugeWidth
        }()
        let gaugeTotalH = gaugeW + 46.0
        let bottomReserved: Double = {
            if isMinimal { return Double(bottomClearance) + 74.0 }
            if isSegment { return Double(bottomClearance) + (size.height >= 800 ? 168.0 : 152.0) }
            return Double(bottomClearance) + workoutHudLayout.timelineCanvasHeight + 114.0
        }()
        let topAnchorBottom: Double = (isSegment || useOpenHudPackTopRight) ? (Double(topInset) + 84.0) : (Double(topInset) + 48.0)
        let middleBandH = max(240.0, Double(size.height) - Double(topInset) - bottomReserved)
        return CockpitHudLayoutMath.resolveInRideSettingsDrawerLayout(
            viewportWidth: Double(size.width),
            viewportHeight: Double(size.height),
            topToolbarBottom: topAnchorBottom,
            topToolbarHeight: 48.0,
            middleBandHeight: middleBandH,
            gaugeWidth: gaugeW,
            gaugeTotalHeight: gaugeTotalH,
            sideInset: Double(sideInset),
            isSegmentMode: isSegment,
            isMinimalMode: isMinimal,
            bottomDockReservedHeight: bottomReserved,
            unifiedTopRightHud: useOpenHudPackTopRight
        )
    }

    var body: some View {
        ZStack(alignment: .topTrailing) {
            if effectiveMode == .minimal {
                minimalModeHud
            } else if config.isSegmentSim {
                segmentFiveZoneHud
            } else {
                workoutFiveZoneHud
            }

            if showSettingsDrawer {
                let layout = resolvedDrawerLayout
                settingsDrawerView(layout: layout)
                    .background(
                        GeometryReader { g in
                            Color.clear.preference(
                                key: CockpitCoexistenceFramesKey.self,
                                value: CockpitCoexistenceFrames(drawer: g.frame(in: .named("cockpit-hud-root")))
                            )
                        }
                    )
                    .accessibilityIdentifier("cockpit-settings-drawer")
                    .padding(.top, CGFloat(layout.topOffset))
                    .padding(.trailing, CGFloat(layout.trailingOffset))
                    .zIndex(35)
            }
        }
        .coordinateSpace(name: "cockpit-hud-root")
        .onPreferenceChange(CockpitCoexistenceFramesKey.self) { frames in
            onMeasuredCoexistenceFrames?(frames.gauge, frames.drawer)
        }
    }

    // MARK: - Minimal Mode HUD

    private var minimalModeHud: some View {
        let gaugeSize: CGFloat = size.width >= 1080 ? 236 : 204
        let totalS = Double(totalWorkoutSeconds)
        let currentS = max(telemetry.timelineS, Double(displayedElapsedSeconds))
        let progress = min(max(currentS / totalS, 0), 1)
        let segTimer = isSegmentClimbing
            ? (telemetry.segmentTimerS > 0 ? telemetry.segmentTimerS : Double(displayedElapsedSeconds))
            : (telemetry.lapTimerS > 0 ? telemetry.lapTimerS : Double(displayedElapsedSeconds))
        let forceMinimalExpanded = isPaused || activeSafetyAlertMessage != nil || isPreStartGate

        return ZStack(alignment: .top) {
            VStack(spacing: 8) {
                MinimalCockpitStatusCapsule(
                    isSegmentSim: config.isSegmentSim,
                    title: config.route?.title ?? config.title,
                    elapsedSeconds: displayedElapsedSeconds,
                    totalDurationSeconds: totalWorkoutSeconds,
                    stepRemainingSeconds: activeStepRemainingSeconds,
                    segmentDistanceText: minimalSegmentDistanceText,
                    segmentTimerSeconds: segTimer,
                    isAutoMinimalNarrow: isAutoMinimalNarrow
                )

                if let alertText = activeSafetyAlertMessage {
                    safetyAlertStrip(message: alertText)
                }

                if isPaused {
                    nonBlockingPausePill
                }
            }
            .padding(.top, topInset)
            .zIndex(25)

            VStack(spacing: 0) {
                HStack(alignment: .top) {
                    if let hudPack = activeHudPack, let hudEntry = hudPack.hudEntry {
                        declarativeHudOverlay(pack: hudPack, hud: hudEntry, compact: true)
                            .frame(maxWidth: min(320, max(220, size.width - gaugeSize - sideInset * 2 - 24)), alignment: .leading)
                    }
                    Spacer()
                    VStack(alignment: .trailing, spacing: 8) {
                        topRightToolbar
                        // Diana v1.1.1 §1.5.2: DualRingGauge stays permanently mounted (never hidden on drawer open)
                        liveGauge(width: gaugeSize)
                            .background(
                                GeometryReader { g in
                                    Color.clear.preference(
                                        key: CockpitCoexistenceFramesKey.self,
                                        value: CockpitCoexistenceFrames(gauge: g.frame(in: .named("cockpit-hud-root")))
                                    )
                                }
                            )
                            .accessibilityIdentifier("cockpit-dual-ring-gauge")
                    }
                }

                Spacer(minLength: 8)

                if !config.isSegmentSim && !workoutSteps.isEmpty {
                    MinimalWorkoutProgressStrip(steps: workoutSteps, progressFraction: progress)
                        .padding(.bottom, 8)
                }

                HStack(alignment: .center) {
                    CSCockpitMinimalControlHost(
                        forceExpanded: forceMinimalExpanded,
                        isSegmentSim: config.isSegmentSim,
                        isSegmentClimbing: isSegmentClimbing,
                        isFreeRide: isFreeRide,
                        simSupported: simSupported,
                        intensityPercent: intensityPercent,
                        difficultyPercent: difficultyPercent,
                        isPaused: isPaused,
                        isFinishing: isFinishing,
                        skipCoolingDown: skipCoolingDown,
                        isOnLastWorkoutStep: isOnLastWorkoutStep,
                        isPreStartGate: isPreStartGate,
                        highlightEndButton: highlightEndButton,
                        availableWidth: size.width - sideInset * 2,
                        onAdjustIntensity: onAdjustIntensity,
                        onAdjustDifficulty: onAdjustDifficulty,
                        onSelectMode: onSelectMode,
                        onTogglePause: onTogglePause,
                        onSkipStep: onSkipStep,
                        onCancelPreStartGate: onCancelPreStartGate,
                        onEndConfirmed: onEndConfirmed
                    )
                    Spacer(minLength: 0)
                    if graphics.showFps && !(size.width < 500 && forceMinimalExpanded) {
                        CockpitFpsPillBridge(viewportController: viewportController)
                    }
                }
            }
            .padding(.top, topInset)
            .padding(.horizontal, sideInset)
            .padding(.bottom, bottomClearance)
        }
    }

    // MARK: - Standard Workout 5-Zone HUD (Locked Bottom Clearance >= 22pt, Independent Left/Right Middle Band)

    private var workoutFiveZoneHud: some View {
        let gaugeSize = CGFloat(workoutHudLayout.gaugeWidth)
        let leftColumnWidth = CGFloat(workoutHudLayout.leftColumnWidth)
        let timelineHeight = CGFloat(workoutHudLayout.timelineCanvasHeight)
        let maxStepListH = CGFloat(workoutHudLayout.maxStepListHeight)
        let maxSquadListH = CGFloat(workoutHudLayout.maxSquadListHeight)
        let avgP = telemetry.lapAvgPowerW ?? telemetryHub.accumulator.averagePowerWatts ?? telemetry.livePowerW.map(Double.init)
        let avgH = telemetry.lapAvgHrBpm ?? telemetryHub.accumulator.averageHeartRateBpm ?? telemetry.liveHeartRateBpm.map(Double.init)

        return ZStack {
            if activeSafetyAlertMessage != nil || isPaused {
                VStack(spacing: 8) {
                    if let alertText = activeSafetyAlertMessage {
                        safetyAlertStrip(message: alertText)
                    }
                    if isPaused {
                        nonBlockingPausePill
                    }
                    Spacer()
                }
                .padding(.top, topInset)
            }

            VStack(spacing: 8) {
                HStack(alignment: .top, spacing: 12) {
                    VStack(alignment: .leading, spacing: 8) {
                        CourseHeaderCapsule(
                            title: config.title,
                            elapsedSeconds: displayedElapsedSeconds,
                            totalDurationSeconds: totalWorkoutSeconds,
                            stepRemainingSeconds: activeStepRemainingSeconds,
                            lapIndex: telemetry.lapIndex,
                            lapAvgPowerW: avgP,
                            lapAvgHrBpm: avgH,
                            loadPoints: telemetry.loadPoints,
                            isWaitingForMotion: telemetry.activityState == "waiting_for_motion",
                            capsuleWidth: leftColumnWidth
                        )

                        if activeHudCompositionMode == .actionWing {
                            ActionWingLeftStackView(
                                snapshot: buildHudSnapshot(),
                                ctx: buildHudRenderContext()
                            )
                        }

                        if !workoutSteps.isEmpty {
                            CollapsibleWorkoutStepRail(
                                steps: workoutSteps,
                                activeStepIndex: activeStepIndex,
                                activeStepRemainingS: activeStepRemainingSeconds,
                                ftpWatts: config.ftpWatts,
                                intensityPercent: intensityPercent,
                                completedAverages: clock.completedStepAverages,
                                railWidth: leftColumnWidth,
                                maxListHeight: maxStepListH,
                                isExpanded: $leftRailExpanded
                            )
                        }

                        if activeHudCompositionMode == .actionAero {
                            ActionAeroLeftWingView(
                                snapshot: buildHudSnapshot(),
                                ctx: buildHudRenderContext()
                            )
                        }

                        Spacer(minLength: 0)
                    }

                    Spacer(minLength: 12)

                    VStack(alignment: .trailing, spacing: 8) {
                        topRightToolbar

                        // Build 904 Owner Lock: ALL 6 HUDs anchor uniformly at TOP-RIGHT in BOTH course & segment modes
                        if let hudPack = activeHudPack, let hudEntry = hudPack.hudEntry {
                            declarativeHudOverlay(pack: hudPack, hud: hudEntry, compact: size.width < 1080)
                                .frame(width: openHudPackTopRightWidth, alignment: .trailing)
                                .background(
                                    GeometryReader { g in
                                        Color.clear.preference(
                                            key: CockpitCoexistenceFramesKey.self,
                                            value: CockpitCoexistenceFrames(gauge: g.frame(in: .named("cockpit-hud-root")))
                                        )
                                    }
                                )
                                .accessibilityIdentifier("cockpit-dual-ring-gauge")
                        }

                        // Diana v1.1.1 §1.5.2 + P1-09: SquadCard hides while drawer is open and restores collapsed state losslessly on close
                        if !showSettingsDrawer && showSquadCard && !clock.squadRanks.isEmpty {
                            SquadCard(
                                roomCode: config.squadRoomCode,
                                isConnected: true,
                                entries: clock.squadRanks,
                                maxListHeight: maxSquadListH,
                                isCollapsed: $squadCardCollapsed,
                                onLeaveRoom: onLeaveSquad
                            )
                        }

                        Spacer(minLength: 4)

                        if activeHudPack?.hudEntry == nil {
                            liveGauge(width: gaugeSize)
                                .background(
                                    GeometryReader { g in
                                        Color.clear.preference(
                                            key: CockpitCoexistenceFramesKey.self,
                                            value: CockpitCoexistenceFrames(gauge: g.frame(in: .named("cockpit-hud-root")))
                                        )
                                    }
                                )
                                .accessibilityIdentifier("cockpit-dual-ring-gauge")
                        }
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)

                // Optional Action-Wing velocity bar sits cleanly above the 68pt course dock
                if activeHudCompositionMode == .actionWing {
                    HStack {
                        Spacer(minLength: 0)
                        ActionWingVelocityBarView(
                            snapshot: buildHudSnapshot()
                        )
                    }
                }

                // Locked Bottom Band (Timeline + Control Dock + Strict >= 22pt Bottom Safe Clearance)
                fullWidthWorkoutTimeline(height: timelineHeight)

                HStack(alignment: .center) {
                    controlDock(availableWidth: size.width - sideInset * 2 - (graphics.showFps ? 140 : 0))
                    Spacer(minLength: 0)
                    if graphics.showFps {
                        CockpitFpsPillBridge(viewportController: viewportController)
                    }
                }
            }
            .padding(.top, topInset)
            .padding(.horizontal, sideInset)
            .padding(.bottom, bottomClearance)
        }
    }

    // MARK: - Standard Segment 5-Zone HUD

    private var segmentFiveZoneHud: some View {
        let gaugeSize: CGFloat = size.width >= 1080 ? 232 : 200
        let leftColumnWidth: CGFloat = size.width >= 1080 ? 252 : 236
        let dockWidth = min(max(360, size.width * 0.41), 472)
        let dockHeight: CGFloat = size.height >= 800 ? 164 : 148
        let headerMaxW = min(max(380, size.width - 500), 620)
        let riderM = telemetry.routeSMeters > 0 ? telemetry.routeSMeters : telemetry.distanceM

        return ZStack(alignment: .top) {
            VStack(spacing: 8) {
                SegmentHeaderCapsule(
                    segmentName: config.route?.title ?? config.title,
                    route: config.route,
                    telemetry: telemetry,
                    elapsedSeconds: displayedElapsedSeconds,
                    completedEfforts: clock.completedEfforts,
                    nextSegmentName: config.route?.title,
                    controlsBlocked: !trainerConnected || isFinishing,
                    onEnterSegment: onEnterSegment
                )
                .frame(maxWidth: headerMaxW)

                if let alertText = activeSafetyAlertMessage {
                    safetyAlertStrip(message: alertText)
                }

                if isPaused {
                    nonBlockingPausePill
                }
            }
            .padding(.top, topInset)

            VStack(spacing: 0) {
                HStack(alignment: .top, spacing: 12) {
                    VStack(alignment: .leading, spacing: 8) {
                        if let sectors = config.route?.sectors, !sectors.isEmpty {
                            CollapsibleSectorRail(
                                sectors: sectors,
                                routeSMeters: riderM,
                                activeSectorIndex: telemetry.activeSectorIndex,
                                activeSectorTimerS: telemetry.activeSectorTimerS,
                                activeSectorVam: telemetry.activeSectorVam,
                                activeSectorAvgPowerW: telemetry.activeSectorAvgPowerW,
                                activeSectorAvgHrBpm: telemetry.activeSectorAvgHrBpm,
                                activeSectorAvgCadenceRpm: telemetry.activeSectorAvgCadenceRpm,
                                completedSectors: clock.completedSectors,
                                railWidth: leftColumnWidth,
                                isExpanded: $leftRailExpanded
                            )
                        }

                        if activeHudCompositionMode == .actionWing {
                            ActionWingLeftStackView(
                                snapshot: buildHudSnapshot(),
                                ctx: buildHudRenderContext()
                            )
                        }

                        if activeHudCompositionMode == .actionAero {
                            ActionAeroLeftWingView(
                                snapshot: buildHudSnapshot(),
                                ctx: buildHudRenderContext()
                            )
                        }
                    }

                    Spacer(minLength: 12)

                    VStack(alignment: .trailing, spacing: 8) {
                        topRightToolbar

                        // Build 904 Owner Lock: ALL 6 HUDs anchor uniformly at TOP-RIGHT
                        if let hudPack = activeHudPack, let hudEntry = hudPack.hudEntry {
                            declarativeHudOverlay(pack: hudPack, hud: hudEntry, compact: size.width < 1080)
                                .frame(width: openHudPackTopRightWidth, alignment: .trailing)
                                .background(
                                    GeometryReader { g in
                                        Color.clear.preference(
                                            key: CockpitCoexistenceFramesKey.self,
                                            value: CockpitCoexistenceFrames(gauge: g.frame(in: .named("cockpit-hud-root")))
                                        )
                                    }
                                )
                                .accessibilityIdentifier("cockpit-dual-ring-gauge")
                        } else {
                            liveGauge(width: gaugeSize)
                                .background(
                                    GeometryReader { g in
                                        Color.clear.preference(
                                            key: CockpitCoexistenceFramesKey.self,
                                            value: CockpitCoexistenceFrames(gauge: g.frame(in: .named("cockpit-hud-root")))
                                        )
                                    }
                                )
                                .accessibilityIdentifier("cockpit-dual-ring-gauge")
                        }

                        if !showSettingsDrawer && showSquadCard && !clock.squadRanks.isEmpty {
                            SquadCard(
                                roomCode: config.squadRoomCode,
                                isConnected: true,
                                entries: clock.squadRanks,
                                isCollapsed: $squadCardCollapsed,
                                onLeaveRoom: onLeaveSquad
                            )
                        }
                    }
                }

                Spacer(minLength: 8)

                HStack(alignment: .bottom, spacing: 12) {
                    VStack(alignment: .leading, spacing: 8) {
                        if graphics.showFps {
                            CockpitFpsPillBridge(viewportController: viewportController)
                        }
                        controlDock(availableWidth: max(300, size.width - sideInset * 2 - dockWidth - 16))
                    }
                    Spacer(minLength: 4)
                    VStack(alignment: .trailing, spacing: 6) {
                        if activeHudCompositionMode == .actionWing {
                            ActionWingVelocityBarView(
                                snapshot: buildHudSnapshot()
                            )
                        }
                        if let route = config.route {
                            SegmentElevationDockView(
                                route: route,
                                riderMeters: riderM,
                                currentGradePct: telemetry.seq > 0 ? telemetry.gradePct : nil,
                                peers: clock.squadRanks,
                                mode: .local800m
                            )
                            .frame(width: dockWidth, height: dockHeight)
                        }
                    }
                }
            }
            .padding(.top, topInset)
            .padding(.horizontal, sideInset)
            .padding(.bottom, bottomClearance)
        }
    }

    // MARK: - Shared HUD Building Blocks

    private var resolvedTargetWattsForHud: Double? {
        if config.isSegmentSim || isFreeRide { return nil }
        if let step = activeWorkoutStep, step.modePreset != "free_ride" {
            let scaled = Double(config.ftpWatts) * step.targetPowerFraction * (Double(intensityPercent) / 100.0)
            return scaled > 0 ? scaled.rounded() : nil
        }
        return nil
    }

    private var resolvedCadenceTargetForHud: ClosedRange<Double>? {
        guard let lo = activeWorkoutStep?.cadenceMinRpm,
              let hi = activeWorkoutStep?.cadenceMaxRpm,
              lo > 0, hi >= lo else { return nil }
        return Double(lo)...Double(hi)
    }

    private func buildHudSnapshot() -> HudTelemetrySnapshot {
        let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
        return HudTelemetryProjector.buildSnapshot(
            delta: telemetry,
            sampleTimestampMs: nowMs,
            localElapsedSec: displayedElapsedSeconds,
            totalDurationSec: totalWorkoutSeconds,
            segmentTotalMeters: config.route?.distanceMeters,
            trainerConnected: trainerConnected,
            hrConnected: hrConnected,
            isSegmentSim: config.isSegmentSim
        )
    }

    private func buildHudRenderContext() -> HudV2RenderContext {
        let hrSeries: [Double] = {
            if !telemetryHub.recentHrBpm.isEmpty { return telemetryHub.recentHrBpm }
            if let hr = telemetry.liveHeartRateBpm, hr > 0 { return [Double(hr)] }
            return []
        }()
        return HudV2RenderContext(
            ftpW: Double(config.ftpWatts),
            weightKg: config.riderWeightKg,
            targetWatts: resolvedTargetWattsForHud,
            cadenceTarget: resolvedCadenceTargetForHud,
            isFreeRide: isFreeRide || (activeWorkoutStep?.modePreset == "free_ride"),
            isCourseMode: !config.isSegmentSim,
            altitudeMeters: telemetry.altitudeM,
            totalAscentMeters: telemetry.totalAscentM,
            difficultyPercent: difficultyPercent,
            intensityPercent: intensityPercent,
            historyByField: hrSeries.isEmpty ? [:] : ["heartRateBpm": hrSeries]
        )
    }

    private func declarativeHudOverlay(
        pack: ValidatedOpenPack,
        hud: HudPackEntry,
        compact: Bool
    ) -> some View {
        let hrSeries: [Double] = {
            if !telemetryHub.recentHrBpm.isEmpty { return telemetryHub.recentHrBpm }
            if let hr = telemetry.liveHeartRateBpm, hr > 0 { return [Double(hr)] }
            return []
        }()
        return DeclarativeCockpitHudView(
            pack: pack,
            hud: hud,
            snapshot: buildHudSnapshot(),
            compact: compact,
            ftpWatts: Double(config.ftpWatts),
            weightKg: config.riderWeightKg,
            targetWatts: resolvedTargetWattsForHud,
            cadenceTarget: resolvedCadenceTargetForHud,
            isFreeRide: isFreeRide || (activeWorkoutStep?.modePreset == "free_ride"),
            isCourseMode: !config.isSegmentSim,
            altitudeMeters: telemetry.altitudeM,
            totalAscentMeters: telemetry.totalAscentM,
            difficultyPercent: difficultyPercent,
            intensityPercent: intensityPercent,
            historyByField: hrSeries.isEmpty ? [:] : ["heartRateBpm": hrSeries]
        )
        .accessibilityIdentifier("cockpit-declarative-hud")
    }

    private func liveGauge(width: CGFloat) -> some View {
        CockpitLiveDualRingGauge(
            gauge: telemetryHub.gauge,
            config: config,
            trainerConnected: trainerConnected,
            rideEngineState: rideEngineState,
            isFreeRide: isFreeRide,
            intensityPercent: intensityPercent,
            difficultyPercent: difficultyPercent,
            activeWorkoutStep: activeWorkoutStep,
            gaugeWidth: width
        )
    }

    private var topRightToolbar: some View {
        HStack(spacing: 8) {
            // Diana Delta Spec v2: Standard / Minimal Dual-Icon View Switch (>= 44x44pt per segment)
            if !isAutoMinimalNarrow {
                HStack(spacing: 2) {
                    viewModeToggleSegment(
                        mode: .standard,
                        icon: .viewStandard,
                        label: "标准视图"
                    )
                    viewModeToggleSegment(
                        mode: .minimal,
                        icon: .viewMinimal,
                        label: "极简视图"
                    )
                }
                .padding(2)
                .background(CockpitVisualTokens.glassStrong)
                .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.md))
                .overlay(
                    RoundedRectangle(cornerRadius: CycleStopRadii.md)
                        .stroke(CockpitVisualTokens.border, lineWidth: 1)
                )
            }

            if effectiveMode == .standard {
                CSIconButton(
                    icon: .camera,
                    accessibilityLabel: "切换机位：\(activeCameraLabelZh)",
                    iconSize: 17,
                    visualSize: 44,
                    surface: .cockpitGlass,
                    isCircular: false,
                    cornerRadius: CycleStopRadii.md,
                    action: onCycleCamera
                )
            }

            Button(action: onToggleSettingsDrawer) {
                ZStack(alignment: .topTrailing) {
                    CycleStopIcon(
                        .settings,
                        size: 17,
                        color: showSettingsDrawer ? CockpitVisualTokens.goldActive : CycleStopCockpitColors.ink
                    )
                    .frame(width: CSSpacing.minTouchTarget, height: CSSpacing.minTouchTarget)
                    .background(showSettingsDrawer ? CockpitVisualTokens.goldActiveBg : CockpitVisualTokens.glassStrong)
                    .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.md))
                    .overlay(
                        RoundedRectangle(cornerRadius: CycleStopRadii.md)
                            .stroke(showSettingsDrawer ? CockpitVisualTokens.goldActiveBorder : CockpitVisualTokens.border, lineWidth: 1)
                    )

                    Circle()
                        .fill(sensorsHealthyForGearDot ? CycleStopCockpitColors.green : CycleStopCockpitColors.red)
                        .frame(width: 8, height: 8)
                        .overlay(Circle().stroke(CycleStopCockpitColors.bg, lineWidth: 1.5))
                        .offset(x: -6, y: 6)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(CSPressableButtonStyle(pressedScale: 0.94))
            .accessibilityLabel("骑行设置")
        }
    }

    private func viewModeToggleSegment(mode: CockpitViewMode, icon: CSIconName, label: String) -> some View {
        let selected = effectiveMode == mode
        return Button {
            onSelectViewMode(mode)
        } label: {
            CycleStopIcon(
                icon,
                size: 16,
                color: selected ? CockpitVisualTokens.goldActive : CycleStopCockpitColors.muted
            )
            .frame(width: CSSpacing.minTouchTarget, height: CSSpacing.minTouchTarget)
            .background(selected ? CockpitVisualTokens.goldActiveBg : Color.clear)
            .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.sm))
            .overlay(
                RoundedRectangle(cornerRadius: CycleStopRadii.sm)
                    .stroke(selected ? CockpitVisualTokens.goldActiveBorder : Color.clear, lineWidth: 1)
            )
            .background(Color.white.opacity(0.001))
            .contentShape(Rectangle())
        }
        .buttonStyle(CSPressableButtonStyle(pressedScale: 0.94))
        .accessibilityLabel(label)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    private func settingsDrawerView(layout: InRideSettingsDrawerLayout) -> some View {
        CockpitSettingsDrawerBridge(
            viewportController: viewportController,
            gauge: telemetryHub.gauge,
            graphics: graphics,
            resolvedAutoPreset: resolvedAutoPreset,
            qualityTier: qualityTier,
            trainerConnected: trainerConnected,
            trainerName: trainerName,
            hrConnected: hrConnected,
            hrName: hrName,
            ftpWatts: config.ftpWatts,
            riderWeightKg: config.riderWeightKg,
            drawerWidth: CGFloat(layout.width),
            maxHeight: CGFloat(layout.maxHeight),
            weatherSpec: weatherSpec,
            selectedWeatherId: selectedWeatherId,
            onSelectWeather: onSelectWeather,
            hudPacks: hudPacks,
            activeHudPackId: activeHudPack?.packId,
            onSelectHudPack: onSelectHudPack,
            squadPeerCount: config.isSquad ? max(clock.squadRanks.count, max(1, config.squadMembers.count)) : 0,
            isScanningHr: isScanningHr,
            hrCandidates: hrCandidates,
            isReconnectingTrainer: isReconnectingTrainer,
            deviceActionNotice: deviceActionNotice,
            initialSettingsTab: initialSettingsTab,
            onReconnectTrainer: onReconnectTrainer,
            onStartHrScan: onStartHrScan,
            onHotConnectHr: onHotConnectHr,
            onSelectPreset: onSelectPreset,
            onToggleShowFps: onToggleShowFps,
            onEmergencyRelease: onEmergencyRelease,
            onFocusEndButton: onFocusEndButton,
            onDismiss: onDismissSettings
        )
    }

    private func fullWidthWorkoutTimeline(height: CGFloat) -> some View {
        let totalS = Double(totalWorkoutSeconds)
        let currentS = max(telemetry.timelineS, Double(displayedElapsedSeconds))
        let progress = min(max(currentS / totalS, 0), 1)

        return VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text("WORKOUT / PROFILE")
                    .csFont(.ui(10, weight: .heavy))
                    .tracking(0.8)
                    .foregroundStyle(CycleStopCockpitColors.muted)
                Spacer()
                Text("\(SegmentsCatalogModel.formatDurationClock(Int(currentS.rounded()))) / \(SegmentsCatalogModel.formatDurationClock(totalWorkoutSeconds))")
                    .csFont(.metric(11, weight: .bold))
                    .foregroundStyle(CockpitVisualTokens.goldActive)
            }

            WorkoutProfileCanvas(
                steps: workoutSteps,
                ftpWatts: config.ftpWatts,
                intensityPercent: intensityPercent,
                interactive: false,
                showFtpLine: true,
                cockpitMode: true,
                progressFraction: progress,
                activeStepIndex: activeStepIndex,
                timelineSeconds: currentS
            )
            .frame(height: height)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .csCockpitSurface(.lightGlass, radius: CycleStopRadii.md)
    }

    private func controlDock(availableWidth: CGFloat) -> some View {
        CSCockpitControlDock(
            isSegmentSim: config.isSegmentSim,
            isSegmentClimbing: isSegmentClimbing,
            isFreeRide: isFreeRide,
            simSupported: simSupported,
            intensityPercent: intensityPercent,
            difficultyPercent: difficultyPercent,
            isPaused: isPaused,
            isFinishing: isFinishing,
            skipCoolingDown: skipCoolingDown,
            isOnLastWorkoutStep: isOnLastWorkoutStep,
            isPreStartGate: isPreStartGate,
            highlightEndButton: highlightEndButton,
            availableWidth: availableWidth,
            onAdjustIntensity: onAdjustIntensity,
            onAdjustDifficulty: onAdjustDifficulty,
            onSelectMode: onSelectMode,
            onTogglePause: onTogglePause,
            onSkipStep: onSkipStep,
            onCancelPreStartGate: onCancelPreStartGate,
            onEndConfirmed: onEndConfirmed
        )
    }

    private func safetyAlertStrip(message: String) -> some View {
        let label: String
        let action: () -> Void
        if rideEngineState.isFailed, let retry = onRetryStartRide {
            label = "重试启动"
            action = retry
        } else if !trainerConnected {
            label = "定位到结束按钮"
            action = onFocusEndButton
        } else {
            label = "打开骑行设置"
            action = onOpenSettingsFromAlert
        }
        return CSCockpitAlertStrip(
            rawMessage: message,
            actionLabel: label,
            onAction: action
        )
    }

    private var nonBlockingPausePill: some View {
        Button(action: onTogglePause) {
            HStack(spacing: 6) {
                CycleStopIcon(.pause, size: 13, color: CockpitVisualTokens.goldActive)
                Text("已暂停 · 随时点击继续")
                    .csFont(.ui(12.5, weight: .bold))
            }
            .foregroundStyle(CockpitVisualTokens.goldActive)
            .padding(.horizontal, 18)
            .frame(minHeight: CSSpacing.minTouchTarget)
            .csCockpitSurface(.controlDock, radius: CycleStopRadii.pill, borderColor: CockpitVisualTokens.goldActiveBorder)
        }
        .buttonStyle(CSPressableButtonStyle())
        .transition(.opacity)
    }
}
