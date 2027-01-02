import CycleStopCore
import SwiftUI

@main
struct CycleStopApp: App {
    @StateObject private var authManager = OAuthSessionManager()
    @StateObject private var preferences = CycleKitPreferencesStore()
    @StateObject private var uploadStore = PendingFitUploadStore()
    @StateObject private var shellStore = AppShellStore()
    @StateObject private var openPackStore = OpenPackStore()

    var body: some Scene {
        WindowGroup {
            ThemeSyncRootView(
                shellStore: shellStore,
                openPackStore: openPackStore
            ) {
                MainShellView(
                    authManager: authManager,
                    preferences: preferences,
                    uploadStore: uploadStore,
                    shellStore: shellStore,
                    openPackStore: openPackStore
                )
            }
            .onOpenURL { url in
                Task {
                    await authManager.handleIncomingUniversalOrSchemeURL(url)
                }
            }
        }
    }
}

/// Observes the OS color scheme ABOVE `.preferredColorScheme(...)` so `AppThemeMode.system`
/// faithfully tracks macOS/iPadOS dark mode changes and drives the active light/dark skin slot.
private struct ThemeSyncRootView<Content: View>: View {
    @Environment(\.colorScheme) private var osColorScheme
    @ObservedObject var shellStore: AppShellStore
    @ObservedObject var openPackStore: OpenPackStore
    let content: () -> Content

    var body: some View {
        content()
            .preferredColorScheme(shellStore.preferredColorScheme)
            .environment(\.cycleStopPalette, openPackStore.resolvedPalette(isDark: shellStore.isDarkTheme))
            .onAppear {
                shellStore.updateSystemColorScheme(osColorScheme)
                openPackStore.setResolvedDarkTheme(shellStore.isDarkTheme)
            }
            .onChange(of: osColorScheme) { _, next in
                shellStore.updateSystemColorScheme(next)
                openPackStore.setResolvedDarkTheme(shellStore.isDarkTheme)
            }
            .onChange(of: shellStore.isDarkTheme) { _, dark in
                openPackStore.setResolvedDarkTheme(dark)
            }
            .onChange(of: shellStore.themeMode) { _, _ in
                openPackStore.setResolvedDarkTheme(shellStore.isDarkTheme)
            }
    }
}

/// Root observable state coordinating the 6-channel iPadOS shell, async catalog pre-indexing,
/// cloud Today status, real Rust 20Hz telemetry & FIT sealing, BLE state, and unified overlays.
@MainActor
final class AppShellStore: ObservableObject {
    private static let themeModeDefaultsKey = "cs.shell.themeMode.v2"
    private static let legacyDarkDefaultsKey = "cs.shell.isDarkTheme.v1"

    // Channel & Shell Theme
    @Published var activeChannel: CycleKitChannel = .today
    @Published var overlayStack = OverlayStackState()
    @Published var themeMode: AppThemeMode = .system
    @Published private(set) var systemIsDark: Bool = false
    @Published var isDarkTheme: Bool = false
    @Published var isRadialExpanded: Bool = false
    @Published var initiallyExpandD1: Bool = false
    @Published var initialCoursesViewMode: PlazaViewMode = .spatial
    @Published var focusedSegmentSceneId: String?

    var preferredColorScheme: ColorScheme? {
        switch themeMode {
        case .system: return nil
        case .light: return .light
        case .dark: return .dark
        }
    }

    func setThemeMode(_ mode: AppThemeMode) {
        themeMode = mode
        UserDefaults.standard.set(mode.rawValue, forKey: Self.themeModeDefaultsKey)
        recomputeResolvedDarkTheme()
    }

    func updateSystemColorScheme(_ scheme: ColorScheme) {
        let next = (scheme == .dark)
        guard systemIsDark != next else {
            recomputeResolvedDarkTheme()
            return
        }
        systemIsDark = next
        recomputeResolvedDarkTheme()
    }

    private func recomputeResolvedDarkTheme() {
        let resolved = themeMode.resolveIsDark(systemIsDark: systemIsDark)
        if isDarkTheme != resolved {
            isDarkTheme = resolved
        }
    }

    // Catalog & Cloud Today Snapshot
    @Published var workouts: [CatalogWorkout] = []
    @Published var plazaSnapshot: PlazaCatalogSnapshot = .empty
    @Published var sceneGroups: [SceneGroup] = []
    @Published var todaySnapshot: TodayStatusSnapshot?
    @Published var isLoadingCatalog: Bool = false
    @Published var isSyncingOfficial: Bool = false
    @Published var officialSyncNote: String?

    // Unified Ordered Sheet Stack (Single Source of Truth — P0-01)
    @Published var sheetStack = SheetPresentationStack()
    @Published var topSheetTab: TopSheetTab = .pulse
    @Published var settingsModalTab: SettingsPrivacyFeedbackModal.Tab = .settings
    @Published var activeLaunchTarget: LaunchTarget?
    @Published var squadView: SquadViewSnapshot = .idle
    @Published var pendingChannelSwitchTarget: CycleKitChannel?

    // Compatibility projections backed directly by `sheetStack`
    var showTopSheet: Bool {
        get { sheetStack.contains(.topPulseAndDevices) }
        set { setSheet(.topPulseAndDevices, open: newValue) }
    }
    var showAvatarSheet: Bool {
        get { sheetStack.contains(.avatarAccount) }
        set { setSheet(.avatarAccount, open: newValue) }
    }
    var showLocalRideHistorySheet: Bool {
        get { sheetStack.contains(.localRideHistory) }
        set { setSheet(.localRideHistory, open: newValue) }
    }
    var showRiderGarageSheet: Bool {
        get { sheetStack.contains(.riderGarage) }
        set { setSheet(.riderGarage, open: newValue) }
    }
    var showSettingsModal: Bool {
        get { sheetStack.contains(.settingsModal) }
        set { setSheet(.settingsModal, open: newValue) }
    }
    var showMedalsSheet: Bool {
        get { sheetStack.contains(.medalsWall) }
        set { setSheet(.medalsWall, open: newValue) }
    }
    var showSegmentExploreSheet: Bool {
        get { sheetStack.contains(.segmentExplore) }
        set { setSheet(.segmentExplore, open: newValue) }
    }
    var showRideAgainSheet: Bool {
        get { sheetStack.contains(.rideAgain) }
        set { setSheet(.rideAgain, open: newValue) }
    }
    var showCompanionSceneSheet: Bool {
        get { sheetStack.contains(.companionScene) }
        set { setSheet(.companionScene, open: newValue) }
    }

    // Fullscreen 3D Ride Cockpit, Roam & Settlement State
    @Published var activeRideSession: ActiveRideSessionConfig?
    @Published var activeRoamSession: SceneRoamSessionConfig?
    private weak var rideAuth: OAuthSessionManager?
    private var rideOwner: String?
    var pendingSquadSceneWeatherId: String? = nil
    @Published var cockpitInitialPausedOverlay: Bool = false
    @Published var cockpitInitial2dMode: Bool = false
    @Published var cockpitInitialSettingsOpen: Bool = false
    @Published var cockpitInitialHoldLoadingCover: Bool = false
    @Published var cockpitPreviewSuppressLoadingCover: Bool = false
    private var debugForcePreviewReady: Bool = false
    @Published var rideRuntimeWarning: String?
    @Published var rideLaunchSafetyError: String?
    @Published var rideEngineState: RideEngineLaunchState = .idle
    @Published var completedRideSummary: RideResultSummary?

    var rideEngineStartFailed: Bool { rideEngineState.isFailed }

    // Stratified 20Hz -> 5Hz -> 1Hz telemetry hub (decoupled from AppShellStore @Published invalidation)
    let telemetryHub = CycleKitTelemetryHub()

    // Runtime & BLE State
    @Published var rustHealth: RustRuntimeHealthSnapshot?
    @Published var bleAdapterStatus: BleAdapterStatus = .unknown
    @Published var bleReconnectStatusNote: String?
    @Published var trainerHandshakeWarning: String?
    @Published var trainerCapabilities: TrainerCapabilityState?
    @Published var isScanningBle: Bool = false
    @Published var discoveredBleDevices: [DiscoveredBleDeviceItem] = []
    @Published var trainerConnectedName: String?
    @Published var trainerConnectedDeviceId: String?
    @Published var hrConnectedName: String?
    @Published var hrConnectedDeviceId: String?
    @Published var isReconnectingInRideTrainer: Bool = false
    @Published var inRideDeviceNotice: String?
    private var inRideHrScanTimeoutTask: Task<Void, Never>?

    var inRideHrScanCandidates: [InRideHrScanCandidate] {
        discoveredBleDevices
            .filter { $0.roles.contains(.heartRate) && $0.id != hrConnectedDeviceId }
            .map { dev in
                InRideHrScanCandidate(
                    id: dev.id,
                    name: dev.name,
                    rssi: dev.rssi,
                    isLastUsed: dev.id == hrConnectedDeviceId
                )
            }
    }
    @Published var simSupported: Bool = true
    @Published var fakeTrainerEnabled: Bool = false {
        didSet { applyFakeTrainerState() }
    }

    // Debug Local 5173 Override
    @Published var local5173Enabled: Bool = false
    @Published var customDebugOrigin: String = DebugPlatformOriginOverride.defaultLocal5173Origin

    let runtimeBridge = CycleKitMobileRuntimeBridge()
    private var runtimeBooted = false
    private var catalogLoaded = false
    private var rideLaunchSequence: UInt64 = 0
    private var latestTrainerHandshakeEpoch: UInt64 = 0
    private var reconnectTasksByDeviceId: [String: Task<Void, Never>] = [:]
    /// Fixed-capacity non-published ring buffer for BLE & Rust runtime diagnostic events (zero SwiftUI redraw cost).
    /// Folds consecutive identical `ftms_status` frames (e.g. Magene T600 4x `0x01`) so firmware bursts never evict control logs.
    private var bleRuntimeEventsRing = BleRuntimeEventRing(
        capacity: SupportFeedbackConstants.defaultDiagnosticRingCapacity
    )
    private var renderSummariesRing = BoundedRingBuffer<RideRenderSummary>(capacity: 5)
    private var pendingDebugOpenSheet: String?
    private var pendingDebugRideFlow: String?
    private var pendingDebugSkinPackId: String?
    private var pendingDebugHudPackId: String?

    func recordBleRuntimeEvent(kind: String, detail: String) {
        bleRuntimeEventsRing.record(
            kind: kind,
            detail: detail,
            timestampIso: ISO8601DateFormatter().string(from: Date())
        )
    }

    func recentBleRuntimeEvents() -> [BleRuntimeDiagnosticEvent] {
        bleRuntimeEventsRing.snapshot()
    }

    func recordRenderSummary(_ summary: RideRenderSummary) {
        renderSummariesRing.append(summary)
    }

    func recentRenderSummaries() -> [RideRenderSummary] {
        renderSummariesRing.snapshot()
    }

    init() {
        let defaults = UserDefaults.standard
        if let rawMode = defaults.string(forKey: Self.themeModeDefaultsKey),
           let parsed = AppThemeMode(rawValue: rawMode) {
            themeMode = parsed
        } else if defaults.object(forKey: Self.legacyDarkDefaultsKey) != nil {
            themeMode = defaults.bool(forKey: Self.legacyDarkDefaultsKey) ? .dark : .light
        } else {
            themeMode = .system
        }
        isDarkTheme = themeMode.resolveIsDark(systemIsDark: false)

        #if DEBUG
        let args = ProcessInfo.processInfo.arguments
        if args.contains("-local5173") {
            local5173Enabled = true
        }
        if let idx = args.firstIndex(of: "-themeMode"), idx + 1 < args.count,
           let parsed = AppThemeMode(rawValue: args[idx + 1].lowercased()) {
            themeMode = parsed
            isDarkTheme = parsed.resolveIsDark(systemIsDark: systemIsDark)
        }
        if args.contains("-dark") {
            themeMode = .dark
            isDarkTheme = true
        }
        if args.contains("-light") {
            themeMode = .light
            isDarkTheme = false
        }
        if let idx = args.firstIndex(of: "-skinPack"), idx + 1 < args.count {
            pendingDebugSkinPackId = args[idx + 1]
        }
        if let idx = args.firstIndex(of: "-hudPack"), idx + 1 < args.count {
            pendingDebugHudPackId = args[idx + 1]
        }
        if args.contains("-expandD1") {
            initiallyExpandD1 = true
            isRadialExpanded = true
        }
        if args.contains("-fakeTrainer") {
            fakeTrainerEnabled = true
        }
        if let idx = args.firstIndex(of: "-coursesMode"), idx + 1 < args.count,
           args[idx + 1].lowercased() == "list" {
            initialCoursesViewMode = .list
        }
        if let idx = args.firstIndex(of: "-channel"), idx + 1 < args.count,
           let ch = CycleKitChannel.from(id: args[idx + 1]) {
            activeChannel = ch
        }
        if let idx = args.firstIndex(of: "-openSheet"), idx + 1 < args.count {
            pendingDebugOpenSheet = args[idx + 1].lowercased()
        }
        if let idx = args.firstIndex(of: "-rideFlow"), idx + 1 < args.count {
            pendingDebugRideFlow = args[idx + 1].lowercased()
        }
        if args.contains("-previewReady") {
            debugForcePreviewReady = true
            cockpitPreviewSuppressLoadingCover = true
        }
        #endif
    }

    func bootRuntimeAndCatalogs(
        authManager: OAuthSessionManager,
        preferences: CycleKitPreferencesStore,
        uploadStore: PendingFitUploadStore,
        openPackStore: OpenPackStore? = nil
    ) {
        rideAuth = authManager
        if !runtimeBooted {
            runtimeBooted = true
            runtimeBridge.setCallbacks(
                onTelemetry: { [weak self] delta in
                    Task { @MainActor [weak self] in
                        self?.telemetryHub.ingestFromRuntime(delta)
                    }
                },
                onError: { [weak self] code, message in
                    Task { @MainActor [weak self] in
                        self?.rideRuntimeWarning = SplitScreenCockpitPolicy.mapFriendlyCockpitAlert(message)
                        self?.recordBleRuntimeEvent(kind: "runtime_error", detail: "\(code): \(message)")
                    }
                },
                onTrainerHandshake: { [weak self] outcome in
                    Task { @MainActor [weak self] in
                        self?.handleTrainerHandshakeOutcome(outcome)
                    }
                },
                onDiagnosticEvent: { [weak self] kind, detail in
                    Task { @MainActor [weak self] in
                        self?.recordBleRuntimeEvent(kind: kind, detail: detail)
                    }
                }
            )
            runtimeBridge.setBleObservers(
                onAdapterState: { [weak self] status in
                    Task { @MainActor [weak self] in
                        guard let self else { return }
                        if self.bleAdapterStatus != status {
                            self.recordBleRuntimeEvent(kind: "ble_adapter", detail: "state=\(status.rawValue)")
                        }
                        self.bleAdapterStatus = status
                        if !status.isReady {
                            self.isScanningBle = false
                        }
                    }
                },
                onDiscovered: { [weak self] event in
                    Task { @MainActor [weak self] in
                        self?.handleRealBleDiscovered(event)
                    }
                },
                onConnectionChanged: { [weak self] event in
                    Task { @MainActor [weak self] in
                        self?.handleRealBleConnectionChanged(event)
                    }
                },
                onFtmsStatus: { [weak self] _, statusEvent in
                    Task { @MainActor [weak self] in
                        guard let self else { return }
                        self.recordBleRuntimeEvent(
                            kind: "ftms_status",
                            detail: String(format: "opCode=0x%02X stoppedByUser=%d", statusEvent.opCode, statusEvent.isStoppedByUser ? 1 : 0)
                        )
                        if let alert = statusEvent.friendlyAlertZh {
                            if !self.rideEngineState.isFailed {
                                self.rideRuntimeWarning = alert
                            }
                        } else if statusEvent.opCode == 0x04 {
                            // Trainer resumed / started cleanly — clear transient stopped warning ONLY if engine launch is not failed
                            if !self.rideEngineState.isFailed {
                                self.rideRuntimeWarning = nil
                            }
                        }
                    }
                },
                onDiagnosticEvent: { [weak self] kind, detail in
                    Task { @MainActor [weak self] in
                        self?.recordBleRuntimeEvent(kind: kind, detail: detail)
                    }
                }
            )
        }
        guard !catalogLoaded else { return }
        catalogLoaded = true
        isLoadingCatalog = true

        Task {
            let repo = OfflineCatalogRepository.shared
            async let probeHealth = runtimeBridge.startAndProbeAsync()
            async let loadedWorkouts = repo.loadAllWorkouts()
            async let loadedSnapshot = repo.loadPlazaSnapshot()
            let loadedScenes: [SceneGroup]
            if let openPackStore {
                loadedScenes = await repo.loadSceneGroups(
                    buildMode: openPackStore.buildMode,
                    openPacksRootURL: openPackStore.openPacksRootURL,
                    scenePacks: openPackStore.sceneRegistry.packs
                )
            } else {
                loadedScenes = await repo.loadSceneGroups()
            }

            let (health, wk, snap, scenes) = await (probeHealth, loadedWorkouts, loadedSnapshot, loadedScenes)
            self.rustHealth = health
            self.recordBleRuntimeEvent(
                kind: "rust_probe",
                detail: "ready=\(health.isReady) maxErgW=\(health.maxErgWatts)"
            )
            self.runtimeBridge.setSafetyMaxErgWatts(preferences.safetyMaxErgWatts)
            if self.fakeTrainerEnabled {
                self.applyFakeTrainerState()
            }
            self.workouts = wk
            self.plazaSnapshot = snap
            self.sceneGroups = scenes
            self.isLoadingCatalog = false

            let todayClient = TodayStatusAndScheduleClient(tokenRefresher: authManager.tokenRefresher)
            if let cached = await todayClient.loadCachedSnapshot() {
                self.todaySnapshot = cached
            }

            #if DEBUG
            if let packStore = openPackStore {
                packStore.setResolvedDarkTheme(self.isDarkTheme)
                if let skinId = self.pendingDebugSkinPackId {
                    self.pendingDebugSkinPackId = nil
                    _ = packStore.selectPackById(skinId, domain: .skin)
                }
                if let hudId = self.pendingDebugHudPackId {
                    self.pendingDebugHudPackId = nil
                    _ = packStore.selectPackById(hudId, domain: .hud)
                }
            }
            #endif

            applyPendingDebugSheetIfNeeded()
            await applyPendingDebugRideFlowIfNeeded(preferences: preferences, uploadStore: uploadStore)

            if authManager.isAuthenticated && authManager.isCloudConfigured {
                async let todayRefresh: Void = refreshCloudTodayAndCatalog(authManager: authManager, preferences: preferences)
                async let catalogSync: Void = syncOfficialCatalog(authManager: authManager)
                _ = await (todayRefresh, catalogSync)
            }
        }
    }

    func refreshCloudTodayAndCatalog(authManager: OAuthSessionManager, preferences: CycleKitPreferencesStore) async {
        let epoch = authManager.authSessionEpoch
        guard authManager.isAuthenticated, authManager.isCloudConfigured,
              let origin = authManager.cloudConfig.apiOrigin else {
            return
        }
        let profileClient = CloudAccountAndAthleteClient(tokenRefresher: authManager.tokenRefresher)
        let (bootstrap, athlete) = await profileClient.fetchBootstrapAndAthlete(apiOrigin: origin)
        guard authManager.matches(epoch) else { return }
        if let name = bootstrap?.displayName {
            authManager.updateDisplayNameIfPresent(name)
        }
        if !CycleKitAuthConstants.community, let ftp = athlete?.ftpWatts {
            preferences.ftpWatts = LaunchPreparationMath.clampFtpWatts(ftp)
        }
        if !CycleKitAuthConstants.community, let weight = athlete?.weightKg {
            preferences.riderWeightKg = min(max(weight, 35.0), 150.0)
        }

        let todayClient = TodayStatusAndScheduleClient(tokenRefresher: authManager.tokenRefresher)
        if let live = await todayClient.fetchLiveSnapshot(apiOrigin: origin, baselineFtpWatts: preferences.ftpWatts) {
            guard authManager.matches(epoch) else { return }
            self.todaySnapshot = live
        }
    }

    func syncOfficialCatalog(authManager: OAuthSessionManager) async {
        let epoch = authManager.authSessionEpoch
        guard authManager.isAuthenticated, authManager.isCloudConfigured,
              let origin = authManager.cloudConfig.apiOrigin else {
            officialSyncNote = "当前为离线访客模式"
            return
        }
        guard !isSyncingOfficial else { return }
        isSyncingOfficial = true
        defer { isSyncingOfficial = false }
        let client = OfficialCatalogSyncClient(tokenRefresher: authManager.tokenRefresher)
        let status = await client.syncOfficialWorkouts(apiOrigin: origin)
        guard authManager.matches(epoch) else { return }
        switch status {
        case .updated(let count):
            let repo = OfflineCatalogRepository.shared
            let refreshed = await repo.loadAllWorkouts(forceReload: true)
            let snapshot = await repo.loadPlazaSnapshot(forceReload: true)
            guard authManager.matches(epoch) else { return }
            workouts = refreshed
            plazaSnapshot = snapshot
            officialSyncNote = "已同步 \(count) 门官方课程"
        case .notModified(let count):
            officialSyncNote = "官方课程已是最新（\(count) 门）"
        case .unauthenticated:
            officialSyncNote = "登录后自动同步全部 245 门云端官方课程"
        case .failed(let msg):
            officialSyncNote = msg
        }
    }

    // MARK: - Fullscreen 3D Ride Session & FIT Settlement

    func launchActiveRide(
        from draft: ActiveRideLaunchDraft,
        preferences: CycleKitPreferencesStore,
        openPackStore: OpenPackStore? = nil,
        initialPaused: Bool = false
    ) {
        if let openPackStore {
            let readiness = openPackStore.validateRideLaunchReadiness(
                targetRoute: draft.route,
                isSegmentSim: draft.isSegmentSim
            )
            if !readiness.canStartRide {
                rideLaunchSafetyError = readiness.blockingDiagnostics
                    .map(\.messageZh)
                    .joined(separator: "；")
                return
            }
            rideLaunchSafetyError = nil
        }
        var resolvedCompanionSceneId = draft.companionSceneId
        if let openPackStore, openPackStore.buildMode == .demo {
            let isInDemoRegistry = openPackStore.sceneRegistry.packs.contains { pack in
                pack.segmentId == resolvedCompanionSceneId
                    || pack.sceneEntry?.world.id == resolvedCompanionSceneId
                    || pack.packId == resolvedCompanionSceneId
            }
            if !isInDemoRegistry {
                resolvedCompanionSceneId = draft.route?.segmentId
                    ?? openPackStore.activeScenePack?.segmentId
                    ?? openPackStore.activeScenePack?.sceneEntry?.world.id
                    ?? resolvedCompanionSceneId
            }
        }
        let worldId = CycleKit3dProtocolBuilder.canonicalWorldId(for: resolvedCompanionSceneId)
        let normLabel = draft.controlModeLabel.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let resolvedMode: String
        if normLabel == "sim" || normLabel == "sim 控阻" {
            resolvedMode = "sim"
        } else if normLabel == "freeride" || normLabel == "free_ride" || normLabel == "自由骑" {
            resolvedMode = "free_ride"
        } else if draft.isSegmentSim {
            resolvedMode = "sim"
        } else {
            resolvedMode = "erg"
        }
        let sessionCfg = ActiveRideSessionConfig(
            title: draft.title,
            isSegmentSim: draft.isSegmentSim,
            workout: draft.workout,
            route: draft.route,
            sceneId: resolvedCompanionSceneId,
            sceneName: draft.companionSceneName,
            worldId: worldId,
            ftpWatts: draft.ftpWatts,
            intensityPercent: draft.isSegmentSim ? 100 : draft.intensityOrDifficultyPct,
            trainerDifficultyPercent: draft.isSegmentSim ? draft.intensityOrDifficultyPct : 100,
            initialControlMode: resolvedMode,
            isSquad: draft.isSquad,
            squadRoomCode: draft.isSquad ? squadView.roomCode : "",
            squadMembers: draft.isSquad ? squadView.members : [],
            squadPacers: draft.isSquad ? squadView.pacers : [],
            riderWeightKg: preferences.riderWeightKg,
            sceneWeatherId: draft.sceneWeatherId
        )
        startRideSessionConfig(sessionCfg, initialPaused: initialPaused)
    }

    func startRideSessionConfig(
        _ sessionCfg: ActiveRideSessionConfig,
        initialPaused: Bool = false,
        initial2dMode: Bool = false,
        initialSettingsOpen: Bool = false,
        initialHoldLoadingCover: Bool = false
    ) {
        telemetryHub.resetForNewRide()
        telemetryHub.setRideActive(true)
        completedRideSummary = nil
        rideRuntimeWarning = nil
        rideEngineState = .starting
        cockpitInitialPausedOverlay = initialPaused
        cockpitInitial2dMode = initial2dMode
        cockpitInitialSettingsOpen = initialSettingsOpen
        cockpitInitialHoldLoadingCover = initialHoldLoadingCover
        cockpitPreviewSuppressLoadingCover = debugForcePreviewReady && !initialHoldLoadingCover
        rideOwner = rideAuth?.owner
        activeRideSession = sessionCfg
        setShellOverlay(.countdown, open: true)

        startEngineForActiveRideConfig(sessionCfg)
    }

    func retryActiveRideEngineStart() {
        guard let sessionCfg = activeRideSession else { return }
        // Transition to `.starting` (NOT `.running`) so local fake target watts stay disabled while retrying.
        rideEngineState = .starting
        rideRuntimeWarning = "正在重新启动训练引擎与骑行台控阻…"
        startEngineForActiveRideConfig(sessionCfg)
    }

    private func startEngineForActiveRideConfig(_ sessionCfg: ActiveRideSessionConfig) {
        rideLaunchSequence &+= 1
        let launchToken = rideLaunchSequence
        Task { [weak self] in
            guard let self else { return }
            let outcome = await self.runtimeBridge.startRideSessionAsync(
                isSegmentSim: sessionCfg.isSegmentSim,
                workout: sessionCfg.workout,
                workoutId: sessionCfg.workout?.id,
                segmentId: sessionCfg.route?.segmentId,
                routePackSource: sessionCfg.route?.packSource ?? sessionCfg.route?.packSelectionKey?.source,
                title: sessionCfg.title,
                ftpWatts: sessionCfg.ftpWatts,
                intensityPercent: sessionCfg.intensityPercent,
                trainerDifficultyPercent: sessionCfg.trainerDifficultyPercent,
                controlMode: sessionCfg.initialControlMode,
                riderWeightKg: sessionCfg.riderWeightKg
            )
            guard self.activeRideSession == sessionCfg,
                  self.rideLaunchSequence == launchToken else {
                return
            }
            if outcome.ok {
                self.rideEngineState = .running
                self.rideRuntimeWarning = nil
            } else {
                let code = outcome.errorCode ?? "START_FAILED"
                let message = outcome.userFacingMessageZh
                    ?? "训练引擎启动失败，当前未开启骑行台控阻"
                self.rideEngineState = .failed(code: code, messageZh: message)
                self.rideRuntimeWarning = message
            }
        }
    }

    func finishActiveRide(
        peakPowerW: Int,
        powerSamples: [Int],
        hrSamples: [Int],
        cadenceSamples: [Int] = [],
        peakCadenceRpm: Int = 0,
        completedEfforts: [SegmentCompletedEffortSummary] = [],
        cleanEffort: Bool = true,
        fallbackDurationS: Int,
        fallbackDistM: Double,
        fallbackAscentM: Double,
        preferences: CycleKitPreferencesStore,
        uploadStore: PendingFitUploadStore
    ) {
        Task {
            await finishActiveRideAsync(
                peakPowerW: peakPowerW,
                powerSamples: powerSamples,
                hrSamples: hrSamples,
                cadenceSamples: cadenceSamples,
                peakCadenceRpm: peakCadenceRpm,
                completedEfforts: completedEfforts,
                cleanEffort: cleanEffort,
                fallbackDurationS: fallbackDurationS,
                fallbackDistM: fallbackDistM,
                fallbackAscentM: fallbackAscentM,
                preferences: preferences,
                uploadStore: uploadStore
            )
        }
    }

    func finishActiveRideAsync(
        peakPowerW: Int,
        powerSamples: [Int],
        hrSamples: [Int],
        cadenceSamples: [Int] = [],
        peakCadenceRpm: Int = 0,
        completedEfforts: [SegmentCompletedEffortSummary] = [],
        cleanEffort: Bool = true,
        fallbackDurationS: Int,
        fallbackDistM: Double,
        fallbackAscentM: Double,
        preferences: CycleKitPreferencesStore,
        uploadStore: PendingFitUploadStore
    ) async {
        guard let active = activeRideSession else { return }
        telemetryHub.setRideActive(false)
        let capturedOwner = rideOwner
        let summary = await runtimeBridge.finishRideAndSealFitAsync(
            title: active.title,
            sceneId: active.sceneId,
            isSegmentRide: active.isSegmentSim,
            segmentTotalMeters: active.route?.distanceMeters ?? 0,
            ftpWatts: active.ftpWatts,
            fallbackDurationSec: fallbackDurationS,
            fallbackDistanceM: fallbackDistM,
            fallbackAscentM: fallbackAscentM,
            powerSamples: powerSamples,
            hrSamples: hrSamples,
            cadenceSamples: cadenceSamples,
            peakPowerW: peakPowerW,
            peakCadenceRpm: peakCadenceRpm,
            fallbackEfforts: completedEfforts,
            cleanEffort: cleanEffort
        )

        activeRideSession = nil
        rideEngineState = .idle
        rideRuntimeWarning = nil
        cockpitInitialPausedOverlay = false
        cockpitInitial2dMode = false
        cockpitInitialSettingsOpen = false
        cockpitInitialHoldLoadingCover = false

        // P1-2: If the engine never started this session (e.g. failed launch exit), clear cockpit UI ONLY —
        // NEVER read/settle a prior ride's `.fit`, local record, medal, or pending upload queue item!
        guard let summary else {
            completedRideSummary = nil
            setShellOverlay(.countdown, open: false)
            return
        }

        // Persist local history & pending upload queue safely
        uploadStore.recordSealedRide(summary, owner: capturedOwner)
        let localRec = LocalRideRecord(
            id: summary.activityId,
            title: summary.title,
            startedAtIso: summary.endedAtIso,
            durationSeconds: summary.durationSeconds,
            distanceMeters: summary.distanceMeters,
            avgPowerW: summary.avgPowerWatts,
            maxPowerW: summary.peakPowerWatts,
            avgHrBpm: summary.avgHeartRateBpm,
            loadPoints: summary.estimatedLoad,
            workoutId: active.workout?.id ?? "",
            worldId: active.worldId
        )
        preferences.localRecords.insert(localRec, at: 0)
        if summary.medalUnlocked {
            preferences.earnedSceneIds.insert(SceneCatalogMetadata.resolveMedalSceneId(summary.sceneId))
        }
        completedRideSummary = summary
    }

    func dismissRideResult(to channel: CycleKitChannel = .today) {
        completedRideSummary = nil
        rideEngineState = .idle
        setShellOverlay(.countdown, open: false)
        activeChannel = channel
    }

    private func handleTrainerHandshakeOutcome(_ outcome: BleTrainerHandshakeOutcome) {
        if outcome.connectionEpoch > 0 && outcome.connectionEpoch < latestTrainerHandshakeEpoch {
            return
        }
        latestTrainerHandshakeEpoch = max(latestTrainerHandshakeEpoch, outcome.connectionEpoch)

        if outcome.ok {
            trainerCapabilities = outcome.capabilityState
            simSupported = outcome.supportsSim ?? false
            if trainerConnectedDeviceId == nil {
                trainerConnectedDeviceId = outcome.deviceId
            }
            if outcome.supportsErg == false {
                let warn = "当前骑行台未声明 ERG 功率控制能力，无法开启 ERG 课程控阻，请改用自由骑模式或更换骑行台"
                trainerHandshakeWarning = warn
                if activeRideSession != nil && !rideEngineState.isFailed {
                    rideRuntimeWarning = warn
                }
            } else {
                trainerHandshakeWarning = nil
            }
        } else {
            trainerCapabilities = nil
            simSupported = false
            let code = outcome.errorCode ?? "HANDSHAKE_FAILED"
            let warn = "骑行台蓝牙握手失败（\(code)），控阻暂不可用，请重新连接骑行台"
            trainerHandshakeWarning = warn
            if activeRideSession != nil && !rideEngineState.isFailed {
                rideRuntimeWarning = warn
            }
            if trainerConnectedDeviceId == outcome.deviceId {
                trainerConnectedName = nil
                trainerConnectedDeviceId = nil
                discoveredBleDevices = discoveredBleDevices.map { d in
                    guard d.id == outcome.deviceId else { return d }
                    return DiscoveredBleDeviceItem(
                        id: d.id,
                        name: d.name,
                        rssi: d.rssi,
                        roles: d.roles,
                        isConnected: false,
                        isSimulated: d.isSimulated
                    )
                }
            }
        }
    }

    // MARK: - BLE / In-Process RigSim Controls

    /// One-tap in-process RigSim connect (`rigsim.auto_connect` with `include_hr=true`).
    /// Strictly active only when `runtimeBridge.adapterMode == .rigsim`; never triggers physical BLE.
    @discardableResult
    func connectRigSimDemoDevicesAsync() async -> Bool {
        guard runtimeBridge.adapterMode == .rigsim else { return false }
        let res = await runtimeBridge.rigsimAutoConnectAsync(includeHr: true)
        guard res.ok else {
            bleReconnectStatusNote = "模拟设备连接失败（\(res.errorCode ?? "UNKNOWN")）"
            return false
        }
        bleReconnectStatusNote = nil
        trainerHandshakeWarning = nil
        let trainerItem = DiscoveredBleDeviceItem(
            id: RigSimDeviceConstants.trainerDeviceId,
            name: RigSimDeviceConstants.trainerLabel,
            rssi: -42,
            roles: [.trainer, .powerMeter],
            isConnected: true,
            isSimulated: true
        )
        let hrItem = DiscoveredBleDeviceItem(
            id: RigSimDeviceConstants.hrDeviceId,
            name: RigSimDeviceConstants.hrLabel,
            rssi: -46,
            roles: [.heartRate],
            isConnected: true,
            isSimulated: true
        )
        discoveredBleDevices = [trainerItem, hrItem]
        trainerConnectedName = trainerItem.name
        trainerConnectedDeviceId = trainerItem.id
        hrConnectedName = hrItem.name
        hrConnectedDeviceId = hrItem.id
        simSupported = true
        return true
    }

    func toggleBleScan() {
        if runtimeBridge.adapterMode == .rigsim {
            isScanningBle = false
            Task { @MainActor [weak self] in
                _ = await self?.connectRigSimDemoDevicesAsync()
            }
            return
        }
        isScanningBle.toggle()
        if isScanningBle {
            runtimeBridge.startBleScan()
            #if DEBUG
            if fakeTrainerEnabled {
                applyFakeTrainerState()
            }
            #endif
        } else {
            runtimeBridge.stopBleScan()
        }
    }

    func connectBleDevice(_ item: DiscoveredBleDeviceItem) {
        reconnectTasksByDeviceId.removeValue(forKey: item.id)?.cancel()
        bleReconnectStatusNote = nil
        trainerHandshakeWarning = nil
        if item.roles.contains(.trainer) {
            trainerCapabilities = nil
        }
        if !item.isSimulated {
            runtimeBridge.connectBleDevice(deviceId: item.id, label: item.name, roles: item.roles)
        } else {
            #if DEBUG
            runtimeBridge.connectVirtualTrainerAndHr()
            #endif
        }
        if item.roles.contains(.trainer) || item.roles.contains(.powerMeter) {
            trainerConnectedName = item.name
            trainerConnectedDeviceId = item.id
            simSupported = item.roles.contains(.trainer)
        }
        if item.roles.contains(.heartRate) {
            hrConnectedName = item.name
            hrConnectedDeviceId = item.id
        }
        discoveredBleDevices = discoveredBleDevices.map { d in
            guard d.id == item.id else { return d }
            return DiscoveredBleDeviceItem(id: d.id, name: d.name, rssi: d.rssi, roles: d.roles, isConnected: true, isSimulated: d.isSimulated)
        }
    }

    func startInRideHrScan() {
        inRideDeviceNotice = nil
        inRideHrScanTimeoutTask?.cancel()
        if runtimeBridge.adapterMode == .rigsim {
            isScanningBle = true
            Task { @MainActor [weak self] in
                guard let self else { return }
                let hrItem = DiscoveredBleDeviceItem(
                    id: RigSimDeviceConstants.hrDeviceId,
                    name: "RigSim 模拟心率带",
                    rssi: -52,
                    roles: [.heartRate],
                    isConnected: false,
                    isSimulated: true
                )
                if !self.discoveredBleDevices.contains(where: { $0.id == hrItem.id }) {
                    self.discoveredBleDevices.append(hrItem)
                }
                self.isScanningBle = false
                self.inRideDeviceNotice = "已扫描到可用心率带，点击连接即可原地热补连"
            }
            return
        }
        isScanningBle = true
        runtimeBridge.startBleScan()
        inRideHrScanTimeoutTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(12))
            guard let self, !Task.isCancelled else { return }
            if self.isScanningBle {
                self.isScanningBle = false
                self.runtimeBridge.stopBleScan()
            }
        }
    }

    func hotConnectInRideHrAsync(_ candidate: InRideHrScanCandidate) async -> Bool {
        inRideHrScanTimeoutTask?.cancel()
        if isScanningBle {
            isScanningBle = false
            runtimeBridge.stopBleScan()
        }
        inRideDeviceNotice = "正在原地热补连 \(candidate.name)…"
        await runtimeBridge.connectBleDeviceAsync(
            deviceId: candidate.id,
            label: candidate.name,
            roles: [.heartRate]
        )
        hrConnectedName = candidate.name
        hrConnectedDeviceId = candidate.id
        inRideDeviceNotice = "已补连心率带 \(candidate.name)（不中断控阻与房间）"
        return true
    }

    func reconnectInRideTrainerAsync() async -> Bool {
        guard let deviceId = trainerConnectedDeviceId, !deviceId.isEmpty else {
            inRideDeviceNotice = "未找到已绑定骑行台，请稍后重试"
            return false
        }
        isReconnectingInRideTrainer = true
        inRideDeviceNotice = "正在重连骑行台（恢复后将 3 秒软爬坡恢复阻力）…"
        defer { isReconnectingInRideTrainer = false }
        let res = await runtimeBridge.devicesReconnectAsync(kind: "trainer", deviceId: deviceId)
        if res.ok {
            inRideDeviceNotice = "骑行台已重连，正在 3 秒软爬坡恢复目标控阻"
        } else {
            inRideDeviceNotice = "骑行台重连未完成，请确认通电后重试"
        }
        return res.ok
    }

    func disconnectAllBle() {
        for task in reconnectTasksByDeviceId.values {
            task.cancel()
        }
        reconnectTasksByDeviceId.removeAll()
        bleReconnectStatusNote = nil
        trainerHandshakeWarning = nil
        trainerCapabilities = nil
        for dev in discoveredBleDevices where dev.isConnected && !dev.isSimulated {
            runtimeBridge.disconnectBleDevice(deviceId: dev.id)
        }
        trainerConnectedName = nil
        trainerConnectedDeviceId = nil
        hrConnectedName = nil
        hrConnectedDeviceId = nil
        simSupported = true
        #if DEBUG
        runtimeBridge.disconnectVirtualDevices()
        if fakeTrainerEnabled {
            fakeTrainerEnabled = false
        }
        #endif
        discoveredBleDevices = discoveredBleDevices.map { d in
            DiscoveredBleDeviceItem(id: d.id, name: d.name, rssi: d.rssi, roles: d.roles, isConnected: false, isSimulated: d.isSimulated)
        }
    }

    private func handleRealBleDiscovered(_ event: RealBleDiscoveredEvent) {
        let detected = BleRoleDetector.detectRoles(serviceUuids: event.serviceUuids, deviceName: event.name)
        let roles = detected.isEmpty ? [BleDeviceRole.trainer] : detected
        let alreadyConnected = (event.deviceId == trainerConnectedDeviceId || event.deviceId == hrConnectedDeviceId)
        let nextItem = DiscoveredBleDeviceItem(
            id: event.deviceId,
            name: event.name,
            rssi: event.rssi,
            roles: roles,
            isConnected: alreadyConnected,
            isSimulated: false
        )
        if let idx = discoveredBleDevices.firstIndex(where: { $0.id == event.deviceId }) {
            let existingConnected = discoveredBleDevices[idx].isConnected
            discoveredBleDevices[idx] = DiscoveredBleDeviceItem(
                id: nextItem.id,
                name: nextItem.name,
                rssi: nextItem.rssi,
                roles: nextItem.roles,
                isConnected: existingConnected || alreadyConnected,
                isSimulated: false
            )
        } else {
            discoveredBleDevices.append(nextItem)
        }
        discoveredBleDevices.sort { a, b in
            let aTrainer = a.roles.contains(.trainer)
            let bTrainer = b.roles.contains(.trainer)
            if aTrainer != bTrainer { return aTrainer && !bTrainer }
            if a.isConnected != b.isConnected { return a.isConnected && !b.isConnected }
            return a.rssi > b.rssi
        }
    }

    private func handleRealBleConnectionChanged(_ event: RealBleConnectionEvent) {
        let matchedDevice = discoveredBleDevices.first { $0.id == event.deviceId }
        if event.connected {
            reconnectTasksByDeviceId.removeValue(forKey: event.deviceId)?.cancel()
            bleReconnectStatusNote = nil
            recordBleRuntimeEvent(
                kind: "ble_connected",
                detail: "name=\(matchedDevice?.name ?? event.name ?? "device")"
            )
            if let dev = matchedDevice {
                if dev.roles.contains(.trainer) || dev.roles.contains(.powerMeter) {
                    trainerConnectedName = dev.name
                    trainerConnectedDeviceId = dev.id
                    if let boundCaps = trainerCapabilities, boundCaps.deviceId == dev.id {
                        simSupported = boundCaps.simSupported ?? false
                    } else {
                        simSupported = dev.roles.contains(.trainer)
                    }
                    // Never clear an unresolved ride engine launch failure banner on BLE reconnect!
                    if !rideEngineState.isFailed {
                        rideRuntimeWarning = nil
                    }
                }
                if dev.roles.contains(.heartRate) {
                    hrConnectedName = dev.name
                    hrConnectedDeviceId = dev.id
                }
            }
        } else {
            let wasTrainer = (event.deviceId == trainerConnectedDeviceId)
            let wasHr = (event.deviceId == hrConnectedDeviceId)
            recordBleRuntimeEvent(
                kind: event.isUnexpectedDisconnect ? "ble_unexpected_disconnect" : "ble_disconnected",
                detail: "name=\(matchedDevice?.name ?? event.name ?? "device")"
            )
            if wasTrainer {
                trainerConnectedName = nil
                trainerConnectedDeviceId = nil
                trainerCapabilities = nil
                trainerHandshakeWarning = nil
                runtimeBridge.notifyTrainerDisconnected(deviceId: event.deviceId)
            }
            if wasHr {
                hrConnectedName = nil
                hrConnectedDeviceId = nil
            }

            if event.isUnexpectedDisconnect, (wasTrainer || wasHr), let dev = matchedDevice, !dev.isSimulated {
                scheduleExponentialReconnect(for: dev)
            }
        }
        discoveredBleDevices = discoveredBleDevices.map { d in
            guard d.id == event.deviceId else { return d }
            return DiscoveredBleDeviceItem(
                id: d.id,
                name: d.name,
                rssi: d.rssi,
                roles: d.roles,
                isConnected: event.connected,
                isSimulated: d.isSimulated
            )
        }
    }

    private func scheduleExponentialReconnect(for device: DiscoveredBleDeviceItem) {
        reconnectTasksByDeviceId[device.id]?.cancel()
        reconnectTasksByDeviceId[device.id] = Task { @MainActor [weak self] in
            guard let self else { return }
            for attempt in 1...BleReconnectBackoffPolicy.maxAttempts {
                guard !Task.isCancelled,
                      let delay = BleReconnectBackoffPolicy.delaySeconds(forAttempt: attempt) else {
                    return
                }
                self.bleReconnectStatusNote = "\(device.name) 意外断连，将在 \(Int(delay)) 秒后第 \(attempt)/\(BleReconnectBackoffPolicy.maxAttempts) 次自动重连…"
                try? await Task.sleep(for: .milliseconds(Int64(delay * 1000)))
                guard !Task.isCancelled else { return }
                self.runtimeBridge.connectBleDevice(deviceId: device.id, label: device.name, roles: device.roles)
                try? await Task.sleep(for: .milliseconds(1600))
                if self.discoveredBleDevices.first(where: { $0.id == device.id })?.isConnected == true {
                    self.bleReconnectStatusNote = nil
                    return
                }
            }
            self.bleReconnectStatusNote = "\(device.name) 自动重连未成功，请在设备页手动重新连接。"
        }
    }

    private func applyFakeTrainerState() {
        #if DEBUG
        if fakeTrainerEnabled {
            let fakeTrainer = DiscoveredBleDeviceItem(
                id: VirtualFtmsBleEmulator.trainerDeviceId,
                name: VirtualFtmsBleEmulator.trainerName,
                rssi: -42,
                roles: [.trainer, .powerMeter],
                isConnected: true,
                isSimulated: true
            )
            let fakeHr = DiscoveredBleDeviceItem(
                id: VirtualFtmsBleEmulator.hrDeviceId,
                name: VirtualFtmsBleEmulator.hrName,
                rssi: -48,
                roles: [.heartRate],
                isConnected: true,
                isSimulated: true
            )
            discoveredBleDevices = [fakeTrainer, fakeHr]
            trainerConnectedName = fakeTrainer.name
            hrConnectedName = fakeHr.name
            simSupported = true
            runtimeBridge.connectVirtualTrainerAndHr()
        } else {
            runtimeBridge.disconnectVirtualDevices()
            discoveredBleDevices.removeAll(where: \.isSimulated)
            if trainerConnectedName?.contains("Virtual") == true { trainerConnectedName = nil }
            if hrConnectedName?.contains("Virtual") == true { hrConnectedName = nil }
        }
        #endif
    }

    // MARK: - Squad Staging Actions

    func createSquadRoom(routeId: String, routeLabel: String, rideKind: SquadRideKind, riderName: String) {
        activeLaunchTarget = nil

        let code = String(format: "%06d", Int.random(in: 100_000...999_999))
        let host = SquadMemberSpec(
            userId: "self-host",
            displayName: riderName.isEmpty ? "我（房主）" : riderName,
            slot: 0,
            isHost: true,
            isReady: true,
            trainerReady: trainerConnectedName != nil,
            rideKind: rideKind,
            colorHex: SquadStagingMath.slotColorHexes[0]
        )
        let defaultPacer = SquadPacerSpec(id: "pacer-init", name: "领骑兔 #2", slot: 1, targetWkg: 3.0)
        squadView = SquadViewSnapshot(
            phase: .staging,
            roomCode: code,
            routeId: routeId,
            routeLabel: routeLabel,
            selfUserId: host.userId,
            hostUserId: host.userId,
            members: [host],
            pacers: [defaultPacer],
            sceneAtmosphereId: pendingSquadSceneWeatherId
        )
        sheetStack.replace(.launchPreparation, with: .squadStaging)
        syncOverlayStackFromSheets()
    }

    func joinSquadRoom(code: String, routeId: String, routeLabel: String, rideKind: SquadRideKind, riderName: String) {
        activeLaunchTarget = nil

        let host = SquadMemberSpec(
            userId: "remote-host",
            displayName: "小队房主",
            slot: 0,
            isHost: true,
            isReady: true,
            trainerReady: true,
            rideKind: rideKind,
            colorHex: SquadStagingMath.slotColorHexes[0]
        )
        let selfMember = SquadMemberSpec(
            userId: "self-member",
            displayName: riderName.isEmpty ? "我" : riderName,
            slot: 1,
            isHost: false,
            isReady: trainerConnectedName != nil,
            trainerReady: trainerConnectedName != nil,
            rideKind: rideKind,
            colorHex: SquadStagingMath.slotColorHexes[1]
        )
        squadView = SquadViewSnapshot(
            phase: .staging,
            roomCode: code,
            routeId: routeId,
            routeLabel: routeLabel,
            selfUserId: selfMember.userId,
            hostUserId: host.userId,
            members: [host, selfMember],
            pacers: [],
            sceneAtmosphereId: pendingSquadSceneWeatherId
        )
        sheetStack.replace(.launchPreparation, with: .squadStaging)
        syncOverlayStackFromSheets()
    }

    func leaveSquadRoom() {
        squadView = .idle
        pendingSquadSceneWeatherId = nil
        sheetStack.dismiss(.squadStaging)
        syncOverlayStackFromSheets()
    }

    // MARK: - Overlay & Navigation Helpers

    var platformOriginConfig: PlatformOriginConfiguration {
        #if DEBUG
        let requested = local5173Enabled ? customDebugOrigin : nil
        return DebugPlatformOriginOverride.resolve(requestedOverride: requested, allowLanDebugHost: true)
        #else
        return DebugPlatformOriginOverride.resolve(requestedOverride: nil, allowLanDebugHost: false)
        #endif
    }

    func selectChannel(_ target: CycleKitChannel) {
        switch overlayStack.resolveChannelSwitch(activeChannel: activeChannel, targetChannel: target) {
        case .noOpSameChannel:
            return
        case .requireSquadExitConfirm(let next):
            pendingChannelSwitchTarget = next
        case .switchImmediately(let next):
            activeChannel = next
        }
    }

    func pushSheet(_ id: ShellSheetId) {
        sheetStack.push(id)
        if id == .topPulseAndDevices {
            telemetryHub.setDeviceSheetVisible(true)
        }
        syncOverlayStackFromSheets()
    }

    /// Normal user dismissal (backdrop tap / close button / swipe-to-dismiss):
    /// pops `id` ONLY if it is currently at the top of `sheetStack`, preventing delayed or
    /// duplicate dismiss animations from accidentally closing an underlying parent sheet.
    @discardableResult
    func dismissTopSheetIfMatching(_ id: ShellSheetId) -> Bool {
        guard sheetStack.dismissTopIfMatching(id) else { return false }
        if id == .topPulseAndDevices {
            telemetryHub.setDeviceSheetVisible(false)
        }
        if id == .launchPreparation {
            activeLaunchTarget = nil
        }
        if id == .squadStaging {
            squadView = .idle
        }
        syncOverlayStackFromSheets()
        return true
    }

    func dismissSheet(_ id: ShellSheetId) {
        sheetStack.dismiss(id)
        if id == .topPulseAndDevices {
            telemetryHub.setDeviceSheetVisible(false)
        }
        if id == .launchPreparation {
            activeLaunchTarget = nil
        }
        if id == .squadStaging {
            squadView = .idle
        }
        syncOverlayStackFromSheets()
    }

    func replaceSheet(_ existing: ShellSheetId, with next: ShellSheetId) {
        if existing == .launchPreparation && next != .launchPreparation {
            activeLaunchTarget = nil
        }
        sheetStack.replace(existing, with: next)
        if next == .topPulseAndDevices {
            telemetryHub.setDeviceSheetVisible(true)
        }
        syncOverlayStackFromSheets()
    }

    func setSheet(_ id: ShellSheetId, open: Bool) {
        if open {
            pushSheet(id)
        } else {
            dismissSheet(id)
        }
    }

    func openTopSheet(tab: TopSheetTab) {
        topSheetTab = tab
        pushSheet(.topPulseAndDevices)
    }

    func closeTopSheet() {
        dismissSheet(.topPulseAndDevices)
    }

    func openLaunchSheet(_ target: LaunchTarget) {
        activeLaunchTarget = target
        pushSheet(.launchPreparation)
    }

    func closeLaunchSheet() {
        activeLaunchTarget = nil
        dismissSheet(.launchPreparation)
    }

    func openAvatarSheet() {
        pushSheet(.avatarAccount)
    }

    func closeAvatarSheet() {
        dismissSheet(.avatarAccount)
    }

    func openLocalRideHistorySheet() {
        pushSheet(.localRideHistory)
    }

    func closeLocalRideHistorySheet() {
        dismissSheet(.localRideHistory)
    }

    func openSettingsModal(tab: SettingsPrivacyFeedbackModal.Tab) {
        settingsModalTab = tab
        pushSheet(.settingsModal)
    }

    func closeSettingsModal() {
        dismissSheet(.settingsModal)
    }

    private func syncOverlayStackFromSheets() {
        let entries = sheetStack.entries
        setShellOverlay(.topSheet, open: entries.contains(.topPulseAndDevices))
        setShellOverlay(.avatarSheet, open: entries.contains(.avatarAccount) || entries.contains(.riderGarage))
        setShellOverlay(.historyModal, open: entries.contains(.localRideHistory))
        setShellOverlay(
            .settingsModal,
            open: (entries.contains(.settingsModal) && settingsModalTab == .settings)
                || entries.contains(.aboutAcknowledgements)
                || entries.contains(.openPacks)
        )
        setShellOverlay(.feedbackModal, open: entries.contains(.settingsModal) && settingsModalTab == .privacyFeedback)
        setShellOverlay(.medalsSheet, open: entries.contains(.medalsWall))
        setShellOverlay(
            .launchSheet,
            open: entries.contains(.launchPreparation)
                || entries.contains(.segmentExplore)
                || entries.contains(.companionScene)
                || entries.contains(.rideAgain)
        )
        setShellOverlay(.stagingRoom, open: entries.contains(.squadStaging) || squadView.isInStagingOrLaunching)
    }

    func setShellOverlay(_ id: ShellOverlayId, open: Bool) {
        overlayStack = overlayStack.withShellOverlay(id, open: open)
    }

    func setChannelOverlay(_ channel: CycleKitChannel, open: Bool) {
        overlayStack = overlayStack.withChannelOverlay(channel, open: open)
    }

    func toggleTheme() {
        setThemeMode(isDarkTheme ? .light : .dark)
    }

    private func applyPendingDebugSheetIfNeeded() {
        #if DEBUG
        guard let sheet = pendingDebugOpenSheet else { return }
        pendingDebugOpenSheet = nil
        switch sheet {
        case "top", "pulse":
            openTopSheet(tab: .pulse)
        case "devices":
            fakeTrainerEnabled = true
            openTopSheet(tab: .devices)
        case "avatar":
            openAvatarSheet()
        case "localhistory":
            openAvatarSheet()
            openLocalRideHistorySheet()
        case "garage":
            pushSheet(.riderGarage)
        case "settings":
            openSettingsModal(tab: .settings)
        case "privacy", "feedback":
            openSettingsModal(tab: .privacyFeedback)
        case "medals":
            pushSheet(.medalsWall)
        case "segmentexplore":
            pushSheet(.segmentExplore)
        case "launchworkout":
            if let wk = workouts.first(where: { $0.title.contains("甜区") }) ?? workouts.first {
                openLaunchSheet(.workout(wk, initialSceneId: "longjing"))
            }
        case "launchsegment":
            if let group = sceneGroups.first(where: { $0.sceneId == "alpe-dhuez" }) ?? sceneGroups.first {
                openLaunchSheet(.segment(group, initialSegmentId: group.defaultSegment.segmentId))
            }
        case "launchlongjing":
            if let group = sceneGroups.first(where: { $0.sceneId == "longjing" }) ?? sceneGroups.first {
                activeChannel = .segments
                focusedSegmentSceneId = group.sceneId
                openLaunchSheet(.segment(group, initialSegmentId: group.defaultSegment.segmentId))
            }
        case "launchlongjingdevices":
            if let group = sceneGroups.first(where: { $0.sceneId == "longjing" }) ?? sceneGroups.first {
                activeChannel = .segments
                focusedSegmentSceneId = group.sceneId
                openLaunchSheet(.segment(group, initialSegmentId: group.defaultSegment.segmentId))
                openTopSheet(tab: .devices)
            }
        case "segmentlongjing":
            if let group = sceneGroups.first(where: { $0.sceneId == "longjing" }) ?? sceneGroups.first {
                activeChannel = .segments
                focusedSegmentSceneId = group.sceneId
            }
        case "squad":
            fakeTrainerEnabled = true
            let group = sceneGroups.first(where: { $0.sceneId == "longjing" }) ?? sceneGroups.first
            createSquadRoom(
                routeId: group?.defaultSegment.segmentId ?? "csp-synth-short-climb",
                routeLabel: group?.fullName ?? "杭州 · 西湖龙井",
                rideKind: .workout,
                riderName: "QY 骑手"
            )
        case "squaddevices":
            fakeTrainerEnabled = true
            let group = sceneGroups.first(where: { $0.sceneId == "longjing" }) ?? sceneGroups.first
            createSquadRoom(
                routeId: group?.defaultSegment.segmentId ?? "csp-synth-short-climb",
                routeLabel: group?.fullName ?? "杭州 · 西湖龙井",
                rideKind: .workout,
                riderName: "QY 骑手"
            )
            openTopSheet(tab: .devices)
        default:
            break
        }
        #endif
    }

    private func applyPendingDebugRideFlowIfNeeded(
        preferences: CycleKitPreferencesStore,
        uploadStore: PendingFitUploadStore
    ) async {
        #if DEBUG
        guard let flow = pendingDebugRideFlow else { return }
        pendingDebugRideFlow = nil
        fakeTrainerEnabled = true
        // Wait briefly for virtual FTMS handshake + subscription with Rust BLE orchestrator
        try? await Task.sleep(for: .milliseconds(900))

        switch flow {
        case "workout", "workoutsolo", "workout2d", "workoutminimal", "settings", "loadingcover":
            let wk = workouts.first(where: { $0.title.contains("甜区") }) ?? workouts.first
            let cfg = ActiveRideSessionConfig(
                title: wk?.title ?? "甜区训练 3×12′",
                isSegmentSim: false,
                workout: wk,
                route: nil,
                sceneId: "longjing",
                sceneName: "杭州 · 西湖龙井",
                worldId: "csp-synth-short-climb",
                ftpWatts: preferences.ftpWatts,
                intensityPercent: 100,
                trainerDifficultyPercent: 100,
                initialControlMode: "erg",
                isSquad: flow == "workout" || flow == "loadingcover",
                squadRoomCode: (flow == "workout" || flow == "loadingcover") ? "482916" : "",
                squadMembers: (flow == "workout" || flow == "loadingcover") ? [SquadMemberSpec(userId: "self", displayName: "QY 骑手", slot: 0, isHost: true, isReady: true, trainerReady: true)] : [],
                squadPacers: (flow == "workout" || flow == "loadingcover") ? [
                    SquadPacerSpec(id: "p1", name: "领骑兔 #2", slot: 1, targetWkg: 3.2),
                    SquadPacerSpec(id: "p2", name: "领骑兔 #3", slot: 2, targetWkg: 2.8)
                ] : [],
                riderWeightKg: preferences.riderWeightKg
            )
            startRideSessionConfig(
                cfg,
                initialPaused: false,
                initial2dMode: flow == "workout2d" || flow == "workoutminimal",
                initialSettingsOpen: flow == "settings",
                initialHoldLoadingCover: flow == "loadingcover"
            )

        case "segment", "segmentsolo", "segmentsettings", "loadingcoversegment":
            let isSquadFlow = flow == "segment"
            let group = sceneGroups.first(where: { $0.sceneId == "longjing" }) ?? sceneGroups.first
            let cfg = ActiveRideSessionConfig(
                title: group?.defaultSegment.title ?? "龙井北坡 · Longjing2",
                isSegmentSim: true,
                workout: nil,
                route: group?.defaultSegment,
                sceneId: group?.sceneId ?? "longjing",
                sceneName: group?.fullName ?? "杭州 · 西湖龙井",
                worldId: CycleKit3dProtocolBuilder.canonicalWorldId(for: group?.sceneId ?? "longjing"),
                ftpWatts: preferences.ftpWatts,
                intensityPercent: 100,
                trainerDifficultyPercent: 100,
                initialControlMode: "sim",
                isSquad: isSquadFlow,
                squadRoomCode: isSquadFlow ? "739204" : "",
                squadMembers: isSquadFlow ? [SquadMemberSpec(userId: "self", displayName: "QY 骑手", slot: 0, isHost: true, isReady: true, trainerReady: true, rideKind: .segmentSim)] : [],
                squadPacers: isSquadFlow ? [
                    SquadPacerSpec(id: "p1", name: "爬坡领骑 #2", slot: 1, targetWkg: 3.4)
                ] : [],
                riderWeightKg: preferences.riderWeightKg
            )
            startRideSessionConfig(
                cfg,
                initialPaused: false,
                initialSettingsOpen: flow == "segmentsettings",
                initialHoldLoadingCover: flow == "loadingcoversegment"
            )

        case "paused":
            let wk = workouts.first(where: { $0.title.contains("甜区") }) ?? workouts.first
            let cfg = ActiveRideSessionConfig(
                title: wk?.title ?? "甜区训练 3×12′",
                isSegmentSim: false,
                workout: wk,
                route: nil,
                sceneId: "longjing",
                sceneName: "杭州 · 西湖龙井",
                worldId: "csp-synth-short-climb",
                ftpWatts: preferences.ftpWatts,
                intensityPercent: 100,
                trainerDifficultyPercent: 100,
                initialControlMode: "erg",
                isSquad: false,
                squadRoomCode: "",
                squadMembers: [],
                squadPacers: [],
                riderWeightKg: preferences.riderWeightKg
            )
            startRideSessionConfig(cfg, initialPaused: false)
            try? await Task.sleep(for: .milliseconds(2800))
            runtimeBridge.pauseRide()
            cockpitInitialPausedOverlay = true

        case "settle", "settlesegment":
            let isSeg = flow == "settlesegment"
            let wk = workouts.first(where: { $0.title.contains("甜区") }) ?? workouts.first
            let group = sceneGroups.first(where: { $0.sceneId == "longjing" }) ?? sceneGroups.first
            let cfg = ActiveRideSessionConfig(
                title: isSeg ? (group?.defaultSegment.title ?? "龙井北坡 · Longjing2") : (wk?.title ?? "甜区训练 3×12′"),
                isSegmentSim: isSeg,
                workout: isSeg ? nil : wk,
                route: isSeg ? group?.defaultSegment : nil,
                sceneId: "longjing",
                sceneName: "杭州 · 西湖龙井",
                worldId: "csp-synth-short-climb",
                ftpWatts: preferences.ftpWatts,
                intensityPercent: 100,
                trainerDifficultyPercent: 100,
                initialControlMode: isSeg ? "sim" : "erg",
                isSquad: false,
                squadRoomCode: "",
                squadMembers: [],
                squadPacers: [],
                riderWeightKg: preferences.riderWeightKg
            )
            startRideSessionConfig(cfg, initialPaused: false)
            // Ride for 3.2 seconds collecting real Rust 20Hz FTMS telemetry before sealing .fit!
            try? await Task.sleep(for: .milliseconds(3200))
            let sampleEfforts: [SegmentCompletedEffortSummary] = isSeg ? [
                SegmentCompletedEffortSummary(
                    effortIndex: 1,
                    segmentName: group?.defaultSegment.title ?? "龙井北坡",
                    timerSeconds: 512.4,
                    avgPowerWatts: 268,
                    avgHeartRateBpm: 162,
                    vamMPerH: 1185,
                    cleanEffort: true
                )
            ] : []
            let latest = telemetryHub.latestDelta
            await finishActiveRideAsync(
                peakPowerW: max(latest.powerW, 248),
                powerSamples: [max(latest.powerW, 215)],
                hrSamples: [max(latest.heartRateBpm, 148)],
                cadenceSamples: [max(latest.cadenceRpm, 89)],
                peakCadenceRpm: max(latest.cadenceRpm, 98),
                completedEfforts: sampleEfforts,
                cleanEffort: true,
                fallbackDurationS: max(3, Int(latest.elapsedS.rounded())),
                fallbackDistM: max(latest.distanceM, isSeg ? 2585.0 : 28.0),
                fallbackAscentM: max(latest.totalAscentM, isSeg ? 136.0 : 0.0),
                preferences: preferences,
                uploadStore: uploadStore
            )
            if let summary = completedRideSummary,
               let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first {
                let probe: [String: Any] = [
                    "activityId": summary.activityId,
                    "fitFilePath": summary.fitFilePath,
                    "fitByteSize": summary.fitByteSize,
                    "fitExists": FileManager.default.fileExists(atPath: summary.fitFilePath),
                    "avgPowerWatts": summary.avgPowerWatts,
                    "normalizedPowerWatts": summary.normalizedPowerWatts,
                    "estimatedLoad": summary.estimatedLoad,
                    "trainerSafelyReleased": summary.trainerSafelyReleased,
                    "pendingUploadCount": uploadStore.pendingCount
                ]
                if let data = try? JSONSerialization.data(withJSONObject: probe, options: [.prettyPrinted, .sortedKeys]) {
                    try? data.write(to: docs.appendingPathComponent("m1b-fit-probe.json"), options: .atomic)
                }
            }
        default:
            break
        }
        #endif
    }
}
