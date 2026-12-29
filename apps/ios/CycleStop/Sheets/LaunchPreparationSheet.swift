import CycleStopCore
import SwiftUI

enum LaunchTarget: Equatable {
    case workout(CatalogWorkout, initialSceneId: String?)
    case segment(SceneGroup, initialSegmentId: String?)
}

struct ActiveRideLaunchDraft: Equatable {
    let title: String
    let subtitle: String
    let isSegmentSim: Bool
    let controlModeLabel: String
    let estimatedLoad: Int
    let ftpWatts: Int
    let intensityOrDifficultyPct: Int
    let companionSceneId: String
    let companionSceneName: String
    let workout: CatalogWorkout?
    let route: CatalogRoute?
    let isSquad: Bool
    let sceneWeatherId: String?

    init(
        title: String,
        subtitle: String,
        isSegmentSim: Bool,
        controlModeLabel: String,
        estimatedLoad: Int,
        ftpWatts: Int,
        intensityOrDifficultyPct: Int,
        companionSceneId: String,
        companionSceneName: String,
        workout: CatalogWorkout?,
        route: CatalogRoute?,
        isSquad: Bool,
        sceneWeatherId: String? = nil
    ) {
        self.title = title
        self.subtitle = subtitle
        self.isSegmentSim = isSegmentSim
        self.controlModeLabel = controlModeLabel
        self.estimatedLoad = estimatedLoad
        self.ftpWatts = ftpWatts
        self.intensityOrDifficultyPct = intensityOrDifficultyPct
        self.companionSceneId = companionSceneId
        self.companionSceneName = companionSceneName
        self.workout = workout
        self.route = route
        self.isSquad = isSquad
        self.sceneWeatherId = sceneWeatherId
    }
}

/// Site-wide unified Launch Preparation Bottom Sheet reassembled on `CSSheetHeader`,
/// `CSWorkoutWaveformCard`, `CSSegmentTelemetryStage`, `CSSegmentedControl`, `CSStepper`, and `CSButton`.
///
/// Split into dedicated private child `View` structs so each section evaluates in its own
/// lightweight SwiftUI frame (preventing Release `-O wholemodule` stack bloat on the 1MB iOS main thread).
struct LaunchPreparationSheet: View {
    let target: LaunchTarget
    let sceneGroups: [SceneGroup]
    let defaultFtpWatts: Int
    let trainerConnected: Bool
    let hrConnected: Bool
    let isFakeTrainerActive: Bool
    let onOpenDevices: () -> Void
    let onStartSoloRide: (ActiveRideLaunchDraft) -> Void
    let onCreateSquadRoom: (String, String, SquadRideKind) -> Void
    let onJoinSquadRoomCode: (String, String, String, SquadRideKind) -> Void
    let onSelectSquadWeather: ((String?) -> Void)?
    let onDismiss: () -> Void

    @State private var ftpWatts: Int
    @State private var intensityPercent: Int = 100
    @State private var difficultyPercent: Int = 100
    @State private var controlMode: String = "erg"
    @State private var selectedCompanionSceneId: String
    @State private var selectedSegmentId: String?
    @State private var selectedWeatherId: String
    @State private var joinCodeExpanded: Bool = false
    @State private var roomCodeInput: String = ""

    init(
        target: LaunchTarget,
        sceneGroups: [SceneGroup],
        defaultFtpWatts: Int,
        trainerConnected: Bool,
        hrConnected: Bool,
        isFakeTrainerActive: Bool,
        onOpenDevices: @escaping () -> Void,
        onStartSoloRide: @escaping (ActiveRideLaunchDraft) -> Void,
        onCreateSquadRoom: @escaping (String, String, SquadRideKind) -> Void,
        onJoinSquadRoomCode: @escaping (String, String, String, SquadRideKind) -> Void,
        onSelectSquadWeather: ((String?) -> Void)? = nil,
        onDismiss: @escaping () -> Void
    ) {
        self.target = target
        self.sceneGroups = sceneGroups
        self.defaultFtpWatts = defaultFtpWatts
        self.trainerConnected = trainerConnected
        self.hrConnected = hrConnected
        self.isFakeTrainerActive = isFakeTrainerActive
        self.onOpenDevices = onOpenDevices
        self.onStartSoloRide = onStartSoloRide
        self.onCreateSquadRoom = onCreateSquadRoom
        self.onJoinSquadRoomCode = onJoinSquadRoomCode
        self.onSelectSquadWeather = onSelectSquadWeather
        self.onDismiss = onDismiss

        _ftpWatts = State(initialValue: LaunchPreparationMath.clampFtpWatts(defaultFtpWatts))
        switch target {
        case .workout(let wk, let initScene):
            let rec = wk.recommendedTrainerMode?.lowercased()
            let preferredScene = initScene.flatMap { s in sceneGroups.contains(where: { $0.sceneId == s }) ? s : nil }
            let initialScene = preferredScene ?? sceneGroups.first?.sceneId ?? initScene ?? "longjing"
            _controlMode = State(initialValue: (rec == "free_ride" || rec == "resistance") ? "free_ride" : "erg")
            _selectedCompanionSceneId = State(initialValue: initialScene)
            _selectedSegmentId = State(initialValue: nil)
            _selectedWeatherId = State(initialValue: SceneWeatherCatalog.defaultWeatherId(forWorldId: initialScene) ?? "")
        case .segment(let group, let initSeg):
            _selectedCompanionSceneId = State(initialValue: group.sceneId)
            _selectedSegmentId = State(initialValue: initSeg ?? group.defaultSegment.segmentId)
            _selectedWeatherId = State(initialValue: SceneWeatherCatalog.defaultWeatherId(forWorldId: group.sceneId) ?? "")
        }
    }

    var body: some View {
        CycleStopBottomSheet(
            maxWidth: 800,
            widthFraction: 0.92,
            maxHeightFraction: 0.90,
            onDismiss: onDismiss
        ) { _, requestDismiss in
            switch target {
            case .workout(let wk, _):
                LaunchWorkoutBodyView(
                    workout: wk,
                    sceneGroups: sceneGroups,
                    trainerConnected: trainerConnected,
                    hrConnected: hrConnected,
                    isFakeTrainerActive: isFakeTrainerActive,
                    ftpWatts: $ftpWatts,
                    intensityPercent: $intensityPercent,
                    controlMode: $controlMode,
                    selectedCompanionSceneId: $selectedCompanionSceneId,
                    selectedWeatherId: $selectedWeatherId,
                    joinCodeExpanded: $joinCodeExpanded,
                    roomCodeInput: $roomCodeInput,
                    onOpenDevices: onOpenDevices,
                    onStartSoloRide: onStartSoloRide,
                    onCreateSquadRoom: { routeId, routeLabel, rideKind in
                        onSelectSquadWeather?(SceneWeatherCatalog.resolvedWeatherId(forWorldId: routeId, selectedWeatherId: selectedWeatherId))
                        onCreateSquadRoom(routeId, routeLabel, rideKind)
                    },
                    onJoinSquadRoomCode: { code, routeId, routeLabel, rideKind in
                        onSelectSquadWeather?(SceneWeatherCatalog.resolvedWeatherId(forWorldId: routeId, selectedWeatherId: selectedWeatherId))
                        onJoinSquadRoomCode(code, routeId, routeLabel, rideKind)
                    },
                    requestDismiss: requestDismiss
                )
            case .segment(let group, _):
                LaunchSegmentBodyView(
                    group: group,
                    ftpWatts: ftpWatts,
                    trainerConnected: trainerConnected,
                    hrConnected: hrConnected,
                    isFakeTrainerActive: isFakeTrainerActive,
                    difficultyPercent: $difficultyPercent,
                    selectedSegmentId: $selectedSegmentId,
                    selectedWeatherId: $selectedWeatherId,
                    joinCodeExpanded: $joinCodeExpanded,
                    roomCodeInput: $roomCodeInput,
                    onOpenDevices: onOpenDevices,
                    onStartSoloRide: onStartSoloRide,
                    onCreateSquadRoom: { routeId, routeLabel, rideKind in
                        onSelectSquadWeather?(SceneWeatherCatalog.resolvedWeatherId(forWorldId: routeId, selectedWeatherId: selectedWeatherId))
                        onCreateSquadRoom(routeId, routeLabel, rideKind)
                    },
                    onJoinSquadRoomCode: { code, routeId, routeLabel, rideKind in
                        onSelectSquadWeather?(SceneWeatherCatalog.resolvedWeatherId(forWorldId: routeId, selectedWeatherId: selectedWeatherId))
                        onJoinSquadRoomCode(code, routeId, routeLabel, rideKind)
                    },
                    requestDismiss: requestDismiss
                )
            }
        }
    }
}

// MARK: - Workout Launch Body

private struct LaunchWorkoutBodyView: View {
    let workout: CatalogWorkout
    let sceneGroups: [SceneGroup]
    let trainerConnected: Bool
    let hrConnected: Bool
    let isFakeTrainerActive: Bool
    @Binding var ftpWatts: Int
    @Binding var intensityPercent: Int
    @Binding var controlMode: String
    @Binding var selectedCompanionSceneId: String
    @Binding var selectedWeatherId: String
    @Binding var joinCodeExpanded: Bool
    @Binding var roomCodeInput: String
    let onOpenDevices: () -> Void
    let onStartSoloRide: (ActiveRideLaunchDraft) -> Void
    let onCreateSquadRoom: (String, String, SquadRideKind) -> Void
    let onJoinSquadRoomCode: (String, String, String, SquadRideKind) -> Void
    let requestDismiss: () -> Void

    private var companionGroup: SceneGroup? {
        sceneGroups.first { $0.sceneId == selectedCompanionSceneId }
            ?? sceneGroups.first { $0.sceneId == "longjing" }
            ?? sceneGroups.first
    }

    var body: some View {
        let mins = max(1, workout.durationSeconds / 60)
        let scaledLoad = LaunchPreparationMath.computeScaledLoad(
            baseEstimatedLoad: workout.loadPoints,
            intensityPercent: intensityPercent
        )
        let avgWatts = LaunchPreparationMath.computeTargetAvgWatts(
            workout: workout,
            ftpWatts: ftpWatts,
            intensityPercent: intensityPercent
        )
        let activeCompanion = companionGroup

        VStack(alignment: .leading, spacing: 10) {
            CSSheetHeader(
                title: workout.title,
                subtitle: "\(mins) 分 · 负荷 \(scaledLoad) · 均功 \(avgWatts)W · \(controlMode == "erg" ? "ERG" : "FreeRide")",
                eyebrow: "发车准备 · 结构化课程",
                useEditorialTitle: true,
                onDismiss: requestDismiss
            )

            VStack(alignment: .leading, spacing: 10) {
                CSWorkoutWaveformCard(
                    steps: workout.steps,
                    ftpWatts: ftpWatts,
                    intensityPercent: intensityPercent,
                    companionSceneId: activeCompanion?.sceneId ?? "longjing",
                    companionSceneName: activeCompanion?.fullName ?? "杭州 · 西湖龙井",
                    waveformHeight: 96
                )

                LaunchWorkoutControlsRow(
                    controlMode: $controlMode,
                    intensityPercent: $intensityPercent,
                    ftpWatts: $ftpWatts
                )

                LaunchCompanionScenePickerRail(
                    sceneGroups: sceneGroups,
                    selectedSceneId: activeCompanion?.sceneId ?? selectedCompanionSceneId,
                    selectedWeatherId: $selectedWeatherId,
                    onSelectScene: { nextSceneId in
                        selectedCompanionSceneId = nextSceneId
                        selectedWeatherId = SceneWeatherCatalog.defaultWeatherId(forWorldId: nextSceneId) ?? ""
                    }
                )

                LaunchHardwareStatusStrip(
                    trainerConnected: trainerConnected,
                    hrConnected: hrConnected,
                    isFakeTrainerActive: isFakeTrainerActive,
                    onOpenDevices: onOpenDevices
                )

                HStack(spacing: 10) {
                    CSButton(
                        title: "单人发车",
                        icon: .play,
                        variant: .primary,
                        size: .prominent,
                        fullWidth: true
                    ) {
                        let resolvedSceneId = activeCompanion?.sceneId ?? "longjing"
                        let resolvedWeather = SceneWeatherCatalog.resolvedWeatherId(
                            forWorldId: resolvedSceneId,
                            selectedWeatherId: selectedWeatherId
                        )
                        let draft = ActiveRideLaunchDraft(
                            title: workout.title,
                            subtitle: "\(mins) 分 · 均功 \(avgWatts)W · \(activeCompanion?.fullName ?? "杭州 · 西湖龙井")",
                            isSegmentSim: false,
                            controlModeLabel: controlMode == "erg" ? "ERG" : "FreeRide",
                            estimatedLoad: scaledLoad,
                            ftpWatts: ftpWatts,
                            intensityOrDifficultyPct: intensityPercent,
                            companionSceneId: resolvedSceneId,
                            companionSceneName: activeCompanion?.fullName ?? "杭州 · 西湖龙井",
                            workout: workout,
                            route: nil,
                            isSquad: false,
                            sceneWeatherId: resolvedWeather
                        )
                        onStartSoloRide(draft)
                    }

                    CSButton(
                        title: "创建 6 席小队房",
                        icon: .flagCheckered,
                        variant: .secondary,
                        size: .prominent,
                        fullWidth: true
                    ) {
                        let routeId = activeCompanion?.defaultSegment.segmentId ?? "cn-hz-longjing2"
                        let routeLabel = activeCompanion?.fullName ?? "杭州 · 西湖龙井"
                        onCreateSquadRoom(routeId, routeLabel, .workout)
                    }
                }

                LaunchCollapsibleJoinCodeRow(
                    routeId: activeCompanion?.defaultSegment.segmentId ?? "cn-hz-longjing2",
                    routeLabel: activeCompanion?.fullName ?? "杭州 · 西湖龙井",
                    rideKind: .workout,
                    joinCodeExpanded: $joinCodeExpanded,
                    roomCodeInput: $roomCodeInput,
                    onJoinSquadRoomCode: onJoinSquadRoomCode
                )
            }
            .padding(.horizontal, 20)
            .padding(.bottom, 14)
        }
    }
}

// MARK: - Segment Launch Body

private struct LaunchSegmentBodyView: View {
    let group: SceneGroup
    let ftpWatts: Int
    let trainerConnected: Bool
    let hrConnected: Bool
    let isFakeTrainerActive: Bool
    @Binding var difficultyPercent: Int
    @Binding var selectedSegmentId: String?
    @Binding var selectedWeatherId: String
    @Binding var joinCodeExpanded: Bool
    @Binding var roomCodeInput: String
    let onOpenDevices: () -> Void
    let onStartSoloRide: (ActiveRideLaunchDraft) -> Void
    let onCreateSquadRoom: (String, String, SquadRideKind) -> Void
    let onJoinSquadRoomCode: (String, String, String, SquadRideKind) -> Void
    let requestDismiss: () -> Void

    @Environment(\.cycleStopPalette) private var palette
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass

    var body: some View {
        let route = group.segments.first { $0.segmentId == selectedSegmentId } ?? group.defaultSegment

        VStack(alignment: .leading, spacing: 14) {
            CSSheetHeader(
                title: route.title,
                subtitle: String(format: "%.1f km · +%dm 爬升 · 均坡 %.1f%% · %@", route.distanceMeters / 1000.0, Int(route.elevationGainMeters.rounded()), route.avgGradePct, SegmentsCatalogModel.formatEstimatedLoad(route.estimatedLoad)),
                eyebrow: "发车准备 · 赛段挑战 · \(group.climbCategoryLabel)",
                useEditorialTitle: true,
                onDismiss: requestDismiss
            )

            VStack(alignment: .leading, spacing: 14) {
                if group.segments.count > 1 || SceneWeatherCatalog.spec(forWorldId: group.sceneId) != nil {
                    LaunchSegmentRouteAndWeatherRow(
                        group: group,
                        activeSegmentId: route.segmentId,
                        selectedWeatherId: $selectedWeatherId,
                        onSelectSegment: { seg in
                            selectedSegmentId = seg.segmentId
                            selectedWeatherId = SceneWeatherCatalog.defaultWeatherId(forWorldId: seg.worldId) ?? ""
                        }
                    )
                }

                CSSegmentTelemetryStage(route: route, stageHeight: 164)

                if horizontalSizeClass == .compact {
                    VStack(spacing: 10) {
                        difficultyCard
                        LaunchHardwareStatusStrip(
                            trainerConnected: trainerConnected,
                            hrConnected: hrConnected,
                            isFakeTrainerActive: isFakeTrainerActive,
                            onOpenDevices: onOpenDevices
                        )
                    }
                } else {
                    HStack(spacing: 12) {
                        difficultyCard
                        LaunchHardwareStatusStrip(
                            trainerConnected: trainerConnected,
                            hrConnected: hrConnected,
                            isFakeTrainerActive: isFakeTrainerActive,
                            onOpenDevices: onOpenDevices
                        )
                    }
                }

                if horizontalSizeClass == .compact {
                    VStack(spacing: 10) {
                        startSegmentButton(route: route)
                        HStack(spacing: 10) {
                            rideAgainSegmentButton(route: route)
                            createSquadSegmentButton(route: route)
                        }
                    }
                } else {
                    HStack(spacing: 10) {
                        startSegmentButton(route: route)
                        rideAgainSegmentButton(route: route)
                        createSquadSegmentButton(route: route)
                    }
                }

                LaunchCollapsibleJoinCodeRow(
                    routeId: route.segmentId,
                    routeLabel: group.fullName,
                    rideKind: .segmentSim,
                    joinCodeExpanded: $joinCodeExpanded,
                    roomCodeInput: $roomCodeInput,
                    onJoinSquadRoomCode: onJoinSquadRoomCode
                )
            }
            .padding(.horizontal, 20)
            .padding(.bottom, 18)
        }
    }

    private var difficultyCard: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("坡度仿真难度")
                .csFont(.ui(11, weight: .bold))
                .foregroundStyle(palette.ink3)
            CSStepper(
                valueText: "\(difficultyPercent)%",
                style: .workbenchCard,
                canDecrement: difficultyPercent > 30,
                canIncrement: difficultyPercent < 100,
                onStep: { dir in
                    difficultyPercent = LaunchPreparationMath.clampDifficultyPercent(difficultyPercent + dir * 5)
                }
            )
        }
        .padding(10)
        .frame(maxWidth: horizontalSizeClass == .compact ? .infinity : nil, alignment: .leading)
        .csCardSurface(.subtle, radius: CycleStopRadii.md)
    }

    private func startSegmentButton(route: CatalogRoute) -> some View {
        CSButton(
            title: "开始赛段",
            icon: .play,
            variant: .primary,
            size: .prominent,
            fullWidth: true
        ) {
            let resolvedWeather = SceneWeatherCatalog.resolvedWeatherId(
                forWorldId: route.worldId,
                selectedWeatherId: selectedWeatherId
            )
            let draft = ActiveRideLaunchDraft(
                title: route.title,
                subtitle: String(format: "%.1f km · +%dm · 坡度难度 %d%%", route.distanceMeters / 1000.0, Int(route.elevationGainMeters.rounded()), difficultyPercent),
                isSegmentSim: true,
                controlModeLabel: "SIM",
                estimatedLoad: route.estimatedLoad,
                ftpWatts: ftpWatts,
                intensityOrDifficultyPct: difficultyPercent,
                companionSceneId: group.sceneId,
                companionSceneName: group.fullName,
                workout: nil,
                route: route,
                isSquad: false,
                sceneWeatherId: resolvedWeather
            )
            onStartSoloRide(draft)
        }
    }

    private func rideAgainSegmentButton(route: CatalogRoute) -> some View {
        CSButton(
            title: "再次重温",
            icon: .clock,
            variant: .secondary,
            size: .prominent
        ) {
            let resolvedWeather = SceneWeatherCatalog.resolvedWeatherId(
                forWorldId: route.worldId,
                selectedWeatherId: selectedWeatherId
            )
            let draft = ActiveRideLaunchDraft(
                title: "\(route.title) · 再次重温",
                subtitle: "沿上次个人配速基线挑战 · 难度 \(difficultyPercent)%",
                isSegmentSim: true,
                controlModeLabel: "SIM",
                estimatedLoad: route.estimatedLoad,
                ftpWatts: ftpWatts,
                intensityOrDifficultyPct: difficultyPercent,
                companionSceneId: group.sceneId,
                companionSceneName: group.fullName,
                workout: nil,
                route: route,
                isSquad: false,
                sceneWeatherId: resolvedWeather
            )
            onStartSoloRide(draft)
        }
    }

    private func createSquadSegmentButton(route: CatalogRoute) -> some View {
        CSButton(
            title: "创建 6 席小队房",
            icon: .flagCheckered,
            variant: .secondary,
            size: .prominent,
            fullWidth: true
        ) {
            onCreateSquadRoom(route.segmentId, group.fullName, .segmentSim)
        }
    }
}

// MARK: - Modular Subviews (Explicit Width Branching, Zero ViewThatFits)

private struct LaunchWorkoutControlsRow: View {
    @Binding var controlMode: String
    @Binding var intensityPercent: Int
    @Binding var ftpWatts: Int

    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @State private var measuredWidth: CGFloat?

    private var useStackedLayout: Bool {
        if let width = measuredWidth {
            return width < 560
        }
        return horizontalSizeClass == .compact
    }

    var body: some View {
        Group {
            if useStackedLayout {
                VStack(spacing: 10) {
                    LaunchModeControlCard(controlMode: $controlMode)
                    HStack(spacing: 10) {
                        LaunchIntensityStepperCard(intensityPercent: $intensityPercent)
                        LaunchFtpStepperCard(ftpWatts: $ftpWatts)
                    }
                }
            } else {
                HStack(spacing: 10) {
                    LaunchModeControlCard(controlMode: $controlMode)
                    LaunchIntensityStepperCard(intensityPercent: $intensityPercent)
                    LaunchFtpStepperCard(ftpWatts: $ftpWatts)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .onGeometryChange(for: CGFloat.self) { proxy in
            proxy.size.width
        } action: { newWidth in
            if newWidth > 1, abs(newWidth - (measuredWidth ?? 0)) > 1 {
                measuredWidth = newWidth
            }
        }
    }
}

private struct LaunchModeControlCard: View {
    @Binding var controlMode: String
    @Environment(\.cycleStopPalette) private var palette
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("控阻模式")
                .csFont(.ui(11, weight: .bold))
                .foregroundStyle(palette.ink3)
            CSSegmentedControl(
                options: [
                    CSSegmentedOption(value: "erg", title: "ERG"),
                    CSSegmentedOption(value: "free_ride", title: "FreeRide")
                ],
                selection: $controlMode,
                style: .workbenchBox
            )
        }
        .padding(10)
        .csCardSurface(.subtle, radius: CycleStopRadii.md)
    }
}

private struct LaunchIntensityStepperCard: View {
    @Binding var intensityPercent: Int
    @Environment(\.cycleStopPalette) private var palette
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("课程强度")
                .csFont(.ui(11, weight: .bold))
                .foregroundStyle(palette.ink3)
            CSStepper(
                valueText: "\(intensityPercent)%",
                style: .workbenchCard,
                canDecrement: intensityPercent > 50,
                canIncrement: intensityPercent < 125,
                onStep: { dir in
                    intensityPercent = LaunchPreparationMath.clampIntensityPercent(intensityPercent + dir * 5)
                }
            )
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .csCardSurface(.subtle, radius: CycleStopRadii.md)
    }
}

private struct LaunchFtpStepperCard: View {
    @Binding var ftpWatts: Int
    @Environment(\.cycleStopPalette) private var palette
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("基准 FTP")
                .csFont(.ui(11, weight: .bold))
                .foregroundStyle(palette.ink3)
            CSStepper(
                valueText: "\(ftpWatts) W",
                style: .workbenchCard,
                canDecrement: ftpWatts > 80,
                canIncrement: ftpWatts < 500,
                valueMinWidth: 56,
                onStep: { dir in
                    ftpWatts = LaunchPreparationMath.clampFtpWatts(ftpWatts + dir * 5)
                }
            )
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .csCardSurface(.subtle, radius: CycleStopRadii.md)
    }
}

private struct LaunchWeatherSegmentedPills: View {
    let spec: WorldWeatherSpec
    @Binding var selectedWeatherId: String

    @Environment(\.cycleStopPalette) private var palette

    private var effectiveId: String {
        SceneWeatherCatalog.resolvedWeatherId(forWorldId: spec.worldId, selectedWeatherId: selectedWeatherId)
            ?? spec.defaultOptionId
    }

    var body: some View {
        HStack(spacing: 8) {
            Text("天气")
                .csFont(.ui(11.5, weight: .bold))
                .foregroundStyle(palette.ink3)
            HStack(spacing: 3) {
                ForEach(spec.options) { opt in
                    let isSelected = effectiveId == opt.id
                    Button {
                        if selectedWeatherId != opt.id {
                            withAnimation(.easeInOut(duration: 0.14)) {
                                selectedWeatherId = opt.id
                            }
                        }
                    } label: {
                        Text(opt.labelZh)
                            .csFont(.ui(12, weight: .bold))
                            .foregroundStyle(isSelected ? palette.ink : palette.ink2)
                            .lineLimit(1)
                            .padding(.horizontal, 12)
                            .frame(minWidth: 54, minHeight: CSSpacing.minTouchTarget)
                            .background(isSelected ? palette.card : Color.clear)
                            .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.sm))
                            .overlay(
                                RoundedRectangle(cornerRadius: CycleStopRadii.sm)
                                    .stroke(isSelected ? palette.borderStrong : Color.clear, lineWidth: isSelected ? 1 : 0)
                            )
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(isSelected ? .isSelected : [])
                }
            }
            .padding(2)
            .background(palette.subtle)
            .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.md))
            .overlay(RoundedRectangle(cornerRadius: CycleStopRadii.md).stroke(palette.border, lineWidth: 1))
        }
    }
}

private struct LaunchSegmentRouteAndWeatherRow: View {
    let group: SceneGroup
    let activeSegmentId: String
    @Binding var selectedWeatherId: String
    let onSelectSegment: (CatalogRoute) -> Void

    @Environment(\.horizontalSizeClass) private var horizontalSizeClass

    private var weatherSpec: WorldWeatherSpec? {
        SceneWeatherCatalog.spec(forWorldId: group.sceneId)
    }

    var body: some View {
        if horizontalSizeClass == .compact {
            VStack(alignment: .leading, spacing: 8) {
                if group.segments.count > 1 {
                    routeChipsScroll
                }
                if let spec = weatherSpec {
                    LaunchWeatherSegmentedPills(spec: spec, selectedWeatherId: $selectedWeatherId)
                }
            }
        } else {
            HStack(alignment: .center, spacing: 10) {
                if group.segments.count > 1 {
                    routeChipsScroll
                } else {
                    Spacer(minLength: 0)
                }
                if let spec = weatherSpec {
                    LaunchWeatherSegmentedPills(spec: spec, selectedWeatherId: $selectedWeatherId)
                        .fixedSize(horizontal: true, vertical: false)
                }
            }
        }
    }

    private var routeChipsScroll: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(group.segments) { seg in
                    CSFilterChip(
                        title: seg.title,
                        isSelected: seg.segmentId == activeSegmentId
                    ) {
                        onSelectSegment(seg)
                    }
                }
            }
        }
        .fixedSize(horizontal: false, vertical: true)
    }
}

private struct LaunchCompanionScenePickerRail: View {
    let sceneGroups: [SceneGroup]
    let selectedSceneId: String
    @Binding var selectedWeatherId: String
    let onSelectScene: (String) -> Void

    @Environment(\.cycleStopPalette) private var palette
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if horizontalSizeClass == .compact {
                Text("伴随骑行场景")
                    .csFont(.ui(11.5, weight: .bold))
                    .foregroundStyle(palette.ink2)
            } else {
                HStack(alignment: .center, spacing: 8) {
                    Text("伴随骑行场景")
                        .csFont(.ui(11.5, weight: .bold))
                        .foregroundStyle(palette.ink2)
                    Spacer(minLength: 8)
                    if let spec = SceneWeatherCatalog.spec(forWorldId: selectedSceneId) {
                        LaunchWeatherSegmentedPills(spec: spec, selectedWeatherId: $selectedWeatherId)
                            .fixedSize(horizontal: true, vertical: false)
                    }
                }
            }
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(sceneGroups) { g in
                        let selected = g.sceneId == selectedSceneId
                        Button {
                            onSelectScene(g.sceneId)
                        } label: {
                            HStack(spacing: 6) {
                                DesignV2AssetImage(subpath: SceneVisualRegistry.sceneArtSubpath(for: g.sceneId))
                                    .frame(width: 34, height: 24)
                                    .clipShape(RoundedRectangle(cornerRadius: 5))
                                Text(g.fullName)
                                    .csFont(.ui(12, weight: selected ? .bold : .medium))
                                    .foregroundStyle(selected ? palette.red : palette.ink)
                                    .lineLimit(1)
                            }
                            .padding(.horizontal, 9)
                            .padding(.vertical, 6)
                            .background(selected ? palette.redSoft : palette.bg)
                            .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.sm))
                            .overlay(
                                RoundedRectangle(cornerRadius: CycleStopRadii.sm)
                                    .stroke(selected ? palette.redBorder : palette.border, lineWidth: selected ? 1.4 : 1)
                            )
                        }
                        .buttonStyle(CSPressableButtonStyle())
                    }
                }
            }
            .fixedSize(horizontal: false, vertical: true)
            if horizontalSizeClass == .compact, let spec = SceneWeatherCatalog.spec(forWorldId: selectedSceneId) {
                LaunchWeatherSegmentedPills(spec: spec, selectedWeatherId: $selectedWeatherId)
            }
        }
    }
}

private struct LaunchHardwareStatusStrip: View {
    let trainerConnected: Bool
    let hrConnected: Bool
    let isFakeTrainerActive: Bool
    let onOpenDevices: () -> Void

    @Environment(\.cycleStopPalette) private var palette
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass

    var body: some View {
        Button(action: onOpenDevices) {
            HStack(spacing: 10) {
                Circle()
                    .fill(trainerConnected ? (isFakeTrainerActive ? palette.warnDot : palette.okDot) : palette.off)
                    .frame(width: 8, height: 8)
                Text(trainerConnected ? (isFakeTrainerActive ? "模拟骑行台已连接（Debug）" : "智能骑行台已就绪") : "尚未连接骑行台（可先预览或点击配对）")
                    .csFont(.ui(12.5, weight: .semibold))
                    .foregroundStyle(palette.ink)
                Spacer()
                if hrConnected {
                    CSBadge(text: "心率已连", icon: .heartFilled, tone: .ok, fontSize: 10.5)
                }
                HStack(spacing: 3) {
                    Text("管理设备")
                        .csFont(.ui(12, weight: .bold))
                    CycleStopIcon(.chevronRight, size: 12, color: palette.red)
                }
                .foregroundStyle(palette.red)
            }
            .padding(.horizontal, 12)
            .frame(minHeight: CSSpacing.minTouchTarget)
            .background(palette.subtle)
            .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.md))
            .overlay(RoundedRectangle(cornerRadius: CycleStopRadii.md).stroke(palette.border, lineWidth: 1))
        }
        .buttonStyle(CSPressableButtonStyle())
    }
}

private struct LaunchCollapsibleJoinCodeRow: View {
    let routeId: String
    let routeLabel: String
    let rideKind: SquadRideKind
    @Binding var joinCodeExpanded: Bool
    @Binding var roomCodeInput: String
    let onJoinSquadRoomCode: (String, String, String, SquadRideKind) -> Void

    @Environment(\.cycleStopPalette) private var palette
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button {
                withAnimation(.easeInOut(duration: 0.2)) { joinCodeExpanded.toggle() }
            } label: {
                HStack(spacing: 6) {
                    Text("6 位口令加入好友小队房")
                        .csFont(.ui(12, weight: .bold))
                        .foregroundStyle(palette.ink2)
                    CycleStopIcon(joinCodeExpanded ? .chevronDown : .chevronRight, size: 11, color: palette.ink3)
                    Spacer()
                }
                .frame(maxWidth: .infinity, minHeight: CSSpacing.minTouchTarget, alignment: .leading)
                .background(Color.black.opacity(0.001))
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("6 位口令加入好友小队房")

            if joinCodeExpanded {
                HStack(spacing: 8) {
                    TextField("输入 6 位房间口令（如 482910）", text: $roomCodeInput)
                        .keyboardType(.numberPad)
                        .csFont(.metric(14, weight: .bold))
                        .padding(.horizontal, 12)
                        .frame(height: 42)
                        .background(palette.inputBg)
                        .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.sm))
                        .overlay(RoundedRectangle(cornerRadius: CycleStopRadii.sm).stroke(palette.borderStrong, lineWidth: 1))

                    let valid = SquadStagingMath.isValidRoomCode(roomCodeInput)
                    CSButton(
                        title: "加入小队",
                        variant: .primary,
                        size: .regular,
                        isDisabled: !valid
                    ) {
                        onJoinSquadRoomCode(SquadStagingMath.normalizeRoomCode(roomCodeInput), routeId, routeLabel, rideKind)
                    }
                }
            }
        }
    }
}
